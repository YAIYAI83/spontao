-- 044 : trois abonnements, Essentiel, Pro et Premium, à la place du mensuel et
-- des deux pass.
--
-- Demande produit du 23/12/2026 : 9,90 € pour 50 adresses, 19,90 € pour 150,
-- 29,90 € pour 300, chaque mois, sans engagement. Les dix adresses offertes à
-- l'inscription (033) ne changent pas.
--
-- Ce qui a déjà été acheté garde ses règles : 'mensuel', 'saison' et 'annee'
-- restent valables en base et dans les plafonds. Ils ne sont simplement plus
-- vendus (le choix se fait dans STRIPE_ONE_TIME_OFFERS_JSON et sur le site).
--
-- Trois changements de fond :
--   1. la formule et le nombre d'adresses d'une facture viennent de l'intention
--      d'achat d'origine, plus d'une offre unique appelée « mensuel » ;
--   2. on peut changer de formule sans attendre : une fois l'abonnement en
--      cours résilié, un nouveau peut commencer. Les adresses du mois déjà payé
--      restent utilisables jusqu'à leur terme (les droits s'ajoutent) ;
--   3. l'index « un seul abonnement vivant » disparaît. Il jouait après le
--      paiement : s'il refusait une écriture, la personne était prélevée sans
--      recevoir ses adresses. Le refus se fait avant, dans
--      reserve_stripe_checkout_intent, sous le verrou du compte.

alter table public.pack_entitlements
  drop constraint pack_entitlements_formule_check,
  add constraint pack_entitlements_formule_check check (formule in (
    'gratuit', 'essentiel', 'pro', 'premium', 'mensuel', 'saison', 'annee'));

alter table public.stripe_checkout_intents
  drop constraint stripe_checkout_intents_formule_check,
  add constraint stripe_checkout_intents_formule_check check (formule in (
    'essentiel', 'pro', 'premium', 'mensuel', 'saison', 'annee'));

-- Les formules prélevées chaque mois. Même liste que ABONNEMENTS dans
-- supabase/functions/_shared/stripe-purchase.mjs.
create or replace function public.formule_est_abonnement(_formule text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(_formule in ('essentiel', 'pro', 'premium', 'mensuel'), false);
$$;

revoke all on function public.formule_est_abonnement(text) from public, anon, authenticated;

drop index public.stripe_subscriptions_one_live_per_user_mode;
create index stripe_subscriptions_user_mode
  on public.stripe_subscriptions (user_id, livemode);

create or replace function public.reserve_stripe_checkout_intent(
  _user_id uuid, _formule text, _stripe_price_id text, _credits_total integer,
  _valid_days integer, _amount_cents integer, _currency text, _livemode boolean,
  _consentement text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  nouveau_id uuid;
begin
  if length(trim(coalesce(_consentement, ''))) < 20 then
    raise exception 'stripe_consent_required';
  end if;
  perform 1 from auth.users where id = _user_id for update;
  if not found then raise exception 'stripe_user_missing'; end if;
  -- Un abonnement résilié ne sera plus prélevé : il n'empêche pas d'en prendre
  -- un autre. Un abonnement qui peut encore prélever, si.
  if public.formule_est_abonnement(_formule) and exists (
    select 1 from public.stripe_subscriptions
     where user_id = _user_id and livemode = _livemode
       and status in ('active', 'trialing', 'past_due', 'incomplete', 'unpaid')
       and not cancel_at_period_end
  ) then
    raise exception 'stripe_subscription_already_active';
  end if;
  update public.stripe_checkout_intents
     set closed_at = now(), closed_reason = 'abandoned'
   where user_id = _user_id and paid_at is null and closed_at is null
     and stripe_session_id is null and created_at < now() - interval '90 seconds';
  if exists (
    select 1 from public.stripe_checkout_intents
     where user_id = _user_id and paid_at is null and closed_at is null
  ) then
    raise exception 'stripe_checkout_already_open';
  end if;
  insert into public.stripe_checkout_intents (
    user_id, formule, stripe_price_id, credits_total, valid_days,
    amount_cents, currency, livemode, execution_immediate_at, execution_immediate_texte
  ) values (
    _user_id, _formule, _stripe_price_id, _credits_total, _valid_days,
    _amount_cents, _currency, _livemode, now(), trim(_consentement)
  ) returning id into nouveau_id;
  return nouveau_id;
end;
$$;

create or replace function public.upsert_stripe_subscription(
  _subscription_id text, _user_id uuid, _customer_id text, _intent_id uuid,
  _livemode boolean, _status text, _cancel_at_period_end boolean,
  _current_period_end timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  intention public.stripe_checkout_intents%rowtype;
begin
  select * into intention from public.stripe_checkout_intents where id = _intent_id;
  if not found or intention.user_id <> _user_id
     or not public.formule_est_abonnement(intention.formule)
     or intention.livemode <> _livemode then
    raise exception 'stripe_subscription_mismatch';
  end if;
  insert into public.stripe_subscriptions as s (
    subscription_id, user_id, customer_id, intent_id, livemode, status,
    cancel_at_period_end, current_period_end
  ) values (
    _subscription_id, _user_id, _customer_id, _intent_id, _livemode, _status,
    _cancel_at_period_end, _current_period_end
  )
  on conflict (subscription_id) do update
     set status = excluded.status,
         cancel_at_period_end = excluded.cancel_at_period_end,
         current_period_end = excluded.current_period_end,
         updated_at = now()
   where s.user_id = excluded.user_id and s.customer_id = excluded.customer_id;
  return found;
end;
$$;

create or replace function public.complete_stripe_subscription_checkout(
  _intent_id uuid, _session_id text, _event_id text, _livemode boolean
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  intention public.stripe_checkout_intents%rowtype;
begin
  if _session_id !~ '^cs_(test_|live_)[A-Za-z0-9]+$' or _event_id !~ '^evt_[A-Za-z0-9]+$'
     or (_livemode and _session_id !~ '^cs_live_') or (not _livemode and _session_id !~ '^cs_test_') then
    raise exception 'stripe_reference_invalid';
  end if;
  select * into intention from public.stripe_checkout_intents where id = _intent_id for update;
  if not found then raise exception 'stripe_intent_not_found'; end if;
  if not public.formule_est_abonnement(intention.formule) or intention.livemode <> _livemode
     or (intention.stripe_session_id is not null and intention.stripe_session_id <> _session_id) then
    raise exception 'stripe_purchase_mismatch';
  end if;
  if intention.paid_at is not null then return false; end if;
  if intention.closed_at is not null then raise exception 'stripe_intent_closed'; end if;
  update public.stripe_checkout_intents
     set stripe_session_id = _session_id, stripe_event_id = _event_id, paid_at = now()
   where id = _intent_id;
  return true;
end;
$$;

-- Une facture payée = un mois = un droit, à la formule et au nombre d'adresses
-- de l'achat d'origine. Un nombre différent de cet achat est refusé.
create or replace function public.grant_stripe_subscription_period(
  _invoice_id text, _subscription_id text, _user_id uuid, _livemode boolean,
  _credits_total integer, _period_end timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  abonnement public.stripe_subscriptions%rowtype;
  intention public.stripe_checkout_intents%rowtype;
  droit_id uuid;
begin
  if _invoice_id !~ '^in_[A-Za-z0-9]+$' then raise exception 'stripe_reference_invalid'; end if;
  if _credits_total not between 1 and 10000
     or _period_end <= now() or _period_end > now() + interval '40 days' then
    raise exception 'stripe_period_invalid';
  end if;
  select * into abonnement from public.stripe_subscriptions
   where subscription_id = _subscription_id for update;
  if not found or abonnement.user_id <> _user_id or abonnement.livemode <> _livemode then
    raise exception 'stripe_subscription_mismatch';
  end if;
  select id into droit_id from public.pack_entitlements where payment_reference = _invoice_id;
  if found then return jsonb_build_object('granted', false, 'packId', droit_id); end if;
  select * into intention from public.stripe_checkout_intents where id = abonnement.intent_id;
  if not found or not public.formule_est_abonnement(intention.formule)
     or intention.credits_total <> _credits_total then
    raise exception 'stripe_subscription_mismatch';
  end if;
  insert into public.pack_entitlements (
    user_id, payment_reference, credits_total, starts_at, expires_at, formule
  ) values (
    _user_id, _invoice_id, _credits_total, now(), _period_end, intention.formule
  ) returning id into droit_id;
  return jsonb_build_object('granted', true, 'packId', droit_id);
end;
$$;

-- Le mode automatique : Pro et Premium, et les pass déjà achetés.
create or replace function public.auto_send_blocage(_user uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when not exists (
      select 1 from public.gmail_connections g
       where g.user_id = _user and g.revoked_at is null
    ) then 'gmail_deconnecte'
    when not exists (
      select 1 from public.pack_entitlements p
       where p.user_id = _user
         and p.formule in ('pro', 'premium', 'saison', 'annee')
         and p.starts_at <= now() and p.expires_at > now()
    ) then 'sans_pass'
    else null
  end;
$$;

create or replace function public.plafond_envois_du_jour(_user uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(max(case p.formule
                        when 'annee' then 50
                        when 'premium' then 35
                        when 'saison' then 35
                        when 'pro' then 25
                        when 'mensuel' then 25
                        when 'essentiel' then 10
                        else 10
                      end), 0)
    from public.pack_entitlements p
   where p.user_id = _user
     and p.revoked_at is null
     and p.starts_at <= now() and p.expires_at > now();
$$;

-- « create or replace » garde les droits ; ils sont redits pour la garde des
-- migrations et pour une base reconstruite dans un autre ordre.
revoke all on function public.reserve_stripe_checkout_intent(uuid,text,text,integer,integer,integer,text,boolean,text)
  from public, anon, authenticated;
revoke all on function public.upsert_stripe_subscription(text,uuid,text,uuid,boolean,text,boolean,timestamptz)
  from public, anon, authenticated;
revoke all on function public.complete_stripe_subscription_checkout(uuid,text,text,boolean)
  from public, anon, authenticated;
revoke all on function public.grant_stripe_subscription_period(text,text,uuid,boolean,integer,timestamptz)
  from public, anon, authenticated;
grant execute on function public.reserve_stripe_checkout_intent(uuid,text,text,integer,integer,integer,text,boolean,text)
  to service_role;
grant execute on function public.upsert_stripe_subscription(text,uuid,text,uuid,boolean,text,boolean,timestamptz)
  to service_role;
grant execute on function public.complete_stripe_subscription_checkout(uuid,text,text,boolean)
  to service_role;
grant execute on function public.grant_stripe_subscription_period(text,text,uuid,boolean,integer,timestamptz)
  to service_role;
