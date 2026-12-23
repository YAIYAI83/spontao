-- 028 : trois compléments au paiement Stripe, avant toute vente réelle.
--
-- 1. La demande d'exécution immédiate (code de la consommation, L221-25) est
--    gardée en base, avec son texte exact et sa date : sans elle, aucune page
--    de paiement ne s'ouvre.
-- 2. Un remboursement ou un litige retire les adresses restantes du pass
--    concerné. Les adresses déjà trouvées restent envoyables : elles ont été
--    fournies.
-- 3. Le mensuel : abonnement Stripe, 150 adresses par période payée, qui
--    expirent avec la période. La résiliation passe par le portail Stripe.

-- — 1. Demande d'exécution immédiate —

alter table public.stripe_checkout_intents
  add column execution_immediate_at timestamptz,
  add column execution_immediate_texte text;

comment on column public.stripe_checkout_intents.execution_immediate_texte is
  'Texte exact coché par la personne avant le paiement (L221-25). Les intentions antérieures au 30/09/2026 n''ont pas cette trace : la case n''était vérifiée qu''à l''écran.';

alter table public.stripe_checkout_intents
  drop constraint stripe_checkout_intents_formule_check,
  add constraint stripe_checkout_intents_formule_check
    check (formule in ('saison', 'annee', 'mensuel'));

drop function public.reserve_stripe_checkout_intent(uuid, text, text, integer, integer, integer, text, boolean);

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
  if _formule = 'mensuel' and exists (
    select 1 from public.stripe_subscriptions
     where user_id = _user_id
       and status in ('active', 'trialing', 'past_due', 'incomplete', 'unpaid')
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

revoke all on function public.reserve_stripe_checkout_intent(uuid,text,text,integer,integer,integer,text,boolean,text)
  from public, anon, authenticated;
grant execute on function public.reserve_stripe_checkout_intent(uuid,text,text,integer,integer,integer,text,boolean,text)
  to service_role;

-- — 3. Abonnements (créés avant le reste : la réservation ci-dessus les lit) —

create table public.stripe_subscriptions (
  subscription_id text primary key check (subscription_id ~ '^sub_[A-Za-z0-9]+$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  customer_id text not null check (customer_id ~ '^cus_[A-Za-z0-9]+$'),
  intent_id uuid references public.stripe_checkout_intents(id) on delete set null,
  livemode boolean not null,
  status text not null check (status in (
    'incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due',
    'canceled', 'unpaid', 'paused')),
  cancel_at_period_end boolean not null default false,
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Un seul abonnement vivant par compte : deux mensuels payés en double
-- n'auraient aucun sens.
create unique index stripe_subscriptions_one_live_per_user
  on public.stripe_subscriptions (user_id)
  where status in ('active', 'trialing', 'past_due', 'incomplete', 'unpaid');

alter table public.stripe_subscriptions enable row level security;
revoke all on public.stripe_subscriptions from public, anon, authenticated;
grant select, insert, update on public.stripe_subscriptions to service_role;
grant select on public.stripe_subscriptions to authenticated;

create policy stripe_subscriptions_select_own on public.stripe_subscriptions
  for select to authenticated using (user_id = auth.uid());

-- Le webhook relit l'abonnement chez Stripe puis l'écrit ici. L'intention
-- d'origine (métadonnée posée au Checkout) doit appartenir au même compte, être
-- un mensuel et être dans le même mode (test ou réel).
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
  if not found or intention.user_id <> _user_id or intention.formule <> 'mensuel'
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

-- La page Checkout d'un abonnement est payée : l'intention est close comme
-- payée, sans pass. Les adresses arrivent avec chaque facture payée.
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
  if intention.formule <> 'mensuel' or intention.livemode <> _livemode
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

-- Une facture payée = une période = un droit. La référence de la facture est
-- unique dans pack_entitlements : une relivraison ne crée rien de plus.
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
  insert into public.pack_entitlements (
    user_id, payment_reference, credits_total, starts_at, expires_at, formule
  ) values (
    _user_id, _invoice_id, _credits_total, now(), _period_end, 'mensuel'
  ) returning id into droit_id;
  return jsonb_build_object('granted', true, 'packId', droit_id);
end;
$$;

revoke all on function public.upsert_stripe_subscription(text,uuid,text,uuid,boolean,text,boolean,timestamptz)
  from public, anon, authenticated;
revoke all on function public.complete_stripe_subscription_checkout(uuid,text,text,boolean)
  from public, anon, authenticated;
revoke all on function public.grant_stripe_subscription_period(text,text,uuid,boolean,integer,timestamptz)
  from public, anon, authenticated;
grant execute on function public.upsert_stripe_subscription(text,uuid,text,uuid,boolean,text,boolean,timestamptz)
  to service_role;
grant execute on function public.complete_stripe_subscription_checkout(uuid,text,text,boolean)
  to service_role;
grant execute on function public.grant_stripe_subscription_period(text,text,uuid,boolean,integer,timestamptz)
  to service_role;

-- Supprimer le compte laisserait l'abonnement prélever : il faut le résilier
-- d'abord, depuis Réglages.
create or replace function public.prevent_delete_with_live_subscription()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (
    select 1 from public.stripe_subscriptions s
     where s.user_id = old.id
       and s.status in ('active', 'trialing', 'past_due', 'incomplete', 'unpaid')
       and not s.cancel_at_period_end
  ) then
    raise exception 'Ton abonnement mensuel est encore actif : résilie-le d’abord dans Réglages, puis supprime ton compte.'
      using errcode = '55006';
  end if;
  return old;
end;
$$;

create trigger auth_users_block_delete_with_live_subscription
before delete on auth.users
for each row execute function public.prevent_delete_with_live_subscription();

revoke all on function public.prevent_delete_with_live_subscription() from public, anon, authenticated;

-- — 2. Remboursements et litiges —

alter table public.pack_entitlements
  add column revoked_at timestamptz,
  add column revoked_reason text check (revoked_reason in ('refund', 'dispute'));

create table public.stripe_payment_reversals (
  event_id text primary key check (event_id ~ '^evt_[A-Za-z0-9]+$'),
  payment_reference text not null,
  pack_entitlement_id uuid references public.pack_entitlements(id) on delete set null,
  reason text not null check (reason in ('refund', 'dispute')),
  created_at timestamptz not null default now()
);

alter table public.stripe_payment_reversals enable row level security;
revoke all on public.stripe_payment_reversals from public, anon, authenticated;
grant select, insert on public.stripe_payment_reversals to service_role;

-- Retire les adresses restantes : le droit expire maintenant. Un même
-- événement rejoué ne fait rien de plus.
create or replace function public.revoke_stripe_pack(
  _payment_reference text, _event_id text, _reason text, _livemode boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  droit public.pack_entitlements%rowtype;
begin
  if _event_id !~ '^evt_[A-Za-z0-9]+$' or _reason not in ('refund', 'dispute')
     or _payment_reference !~ '^(cs_(test_|live_)|in_)[A-Za-z0-9]+$'
     or (_payment_reference ~ '^cs_' and _livemode and _payment_reference !~ '^cs_live_')
     or (_payment_reference ~ '^cs_' and not _livemode and _payment_reference !~ '^cs_test_') then
    raise exception 'stripe_reference_invalid';
  end if;
  if exists (select 1 from public.stripe_payment_reversals where event_id = _event_id) then
    return jsonb_build_object('revoked', false, 'reason', 'deja_traite');
  end if;
  select * into droit from public.pack_entitlements
   where payment_reference = _payment_reference for update;
  if not found then raise exception 'stripe_pack_not_found'; end if;
  update public.pack_entitlements
     set expires_at = least(expires_at, greatest(now(), starts_at + interval '1 millisecond')),
         revoked_at = coalesce(revoked_at, now()),
         revoked_reason = coalesce(revoked_reason, _reason)
   where id = droit.id;
  insert into public.stripe_payment_reversals (event_id, payment_reference, pack_entitlement_id, reason)
  values (_event_id, _payment_reference, droit.id, _reason);
  return jsonb_build_object('revoked', true, 'packId', droit.id,
    'adressesRetirees', greatest(droit.credits_total - droit.credits_used, 0));
end;
$$;

revoke all on function public.revoke_stripe_pack(text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.revoke_stripe_pack(text, text, text, boolean) to service_role;

-- — Export : abonnements et retraits s'ajoutent aux rubriques existantes —

alter function public.export_my_data() rename to export_my_data_before_subscriptions;
revoke all on function public.export_my_data_before_subscriptions() from public, anon, authenticated;

create function public.export_my_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'export impossible sans compte connecté' using errcode = '28000';
  end if;
  return public.export_my_data_before_subscriptions() || jsonb_build_object(
    'abonnements_stripe', coalesce((
      select jsonb_agg(to_jsonb(s) - 'user_id' order by s.created_at)
        from public.stripe_subscriptions s where s.user_id = uid
    ), '[]'::jsonb),
    'retraits_stripe', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at)
        from public.stripe_payment_reversals r
        join public.pack_entitlements p on p.id = r.pack_entitlement_id
       where p.user_id = uid
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.export_my_data() from public, anon;
grant execute on function public.export_my_data() to authenticated;
