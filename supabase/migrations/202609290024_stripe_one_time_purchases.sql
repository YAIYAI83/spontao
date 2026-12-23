-- Préparation des achats ponctuels Stripe. Aucune offre n'est activée par
-- cette migration : seul le serveur crée une intention de paiement, puis
-- le webhook vérifié peut appeler la fonction ci-dessous.

create table public.stripe_checkout_intents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  formule text not null check (formule in ('saison', 'annee')),
  stripe_price_id text not null check (stripe_price_id ~ '^price_[A-Za-z0-9]+$'),
  credits_total integer not null check (credits_total between 1 and 10000),
  valid_days integer not null check (valid_days between 1 and 366),
  amount_cents integer not null check (amount_cents > 0),
  currency text not null check (currency = 'eur'),
  livemode boolean not null,
  stripe_session_id text unique,
  stripe_event_id text unique,
  pack_entitlement_id uuid unique references public.pack_entitlements(id) on delete set null,
  paid_at timestamptz,
  closed_at timestamptz,
  closed_reason text check (closed_reason in ('expired', 'async_failed', 'abandoned')),
  created_at timestamptz not null default now(),
  check ((paid_at is null and stripe_event_id is null and pack_entitlement_id is null)
      or (paid_at is not null and stripe_event_id is not null)),
  check ((closed_at is null and closed_reason is null)
      or (closed_at is not null and closed_reason is not null and paid_at is null))
);

create index stripe_checkout_intents_user_idx
  on public.stripe_checkout_intents (user_id, created_at desc);
create index stripe_checkout_intents_paid_idx
  on public.stripe_checkout_intents (paid_at) where paid_at is not null;
-- Un candidat ne peut pas ouvrir simultanément plusieurs pages de paiement.
create unique index stripe_checkout_one_active_per_user
  on public.stripe_checkout_intents (user_id)
  where paid_at is null and closed_at is null;

alter table public.stripe_checkout_intents enable row level security;
revoke all on public.stripe_checkout_intents from public, anon, authenticated;
grant select, insert, update on public.stripe_checkout_intents to service_role;

-- Réserver en une transaction, sous verrou du compte : deux clics simultanés
-- ne peuvent pas chacun créer un Checkout. Une réservation sans session Stripe
-- depuis plus de 90 s est abandonnée ; la requête HTTP vers Stripe est bornée
-- à 20 s, donc sa réponse tardive ne pourra plus être proposée au candidat.
create or replace function public.reserve_stripe_checkout_intent(
  _user_id uuid, _formule text, _stripe_price_id text, _credits_total integer,
  _valid_days integer, _amount_cents integer, _currency text, _livemode boolean
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  nouveau_id uuid;
begin
  perform 1 from auth.users where id = _user_id for update;
  if not found then raise exception 'stripe_user_missing'; end if;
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
    amount_cents, currency, livemode
  ) values (
    _user_id, _formule, _stripe_price_id, _credits_total, _valid_days,
    _amount_cents, _currency, _livemode
  ) returning id into nouveau_id;
  return nouveau_id;
end;
$$;

-- Échec avant remise de l'URL : libérer aussitôt la réservation sans session.
-- Une session Stripe créée mais dont la réponse est perdue n'a pas été montrée
-- au candidat ; elle expire chez Stripe, sans paiement possible par ce lien.
create or replace function public.abandon_stripe_checkout_intent(_intent_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.stripe_checkout_intents
     set closed_at = now(), closed_reason = 'abandoned'
   where id = _intent_id and stripe_session_id is null
     and paid_at is null and closed_at is null;
  return found;
end;
$$;

revoke all on function public.reserve_stripe_checkout_intent(uuid,text,text,integer,integer,integer,text,boolean)
  from public, anon, authenticated;
revoke all on function public.abandon_stripe_checkout_intent(uuid) from public, anon, authenticated;
grant execute on function public.reserve_stripe_checkout_intent(uuid,text,text,integer,integer,integer,text,boolean)
  to service_role;
grant execute on function public.abandon_stripe_checkout_intent(uuid) to service_role;

-- La création de Stripe se fait hors transaction SQL. Au rattachement, un
-- verrou sur auth.users sérialise cette étape avec la suppression du compte.
-- Si la suppression gagne, l'appelant expire la session Stripe et ne rend
-- jamais son URL. Si le rattachement gagne, le déclencheur plus bas refuse la
-- suppression jusqu'à la clôture du paiement.
create or replace function public.attach_stripe_checkout_session(_intent_id uuid, _session_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid;
  intention public.stripe_checkout_intents%rowtype;
begin
  if _session_id !~ '^cs_(test_|live_)[A-Za-z0-9]+$' then
    raise exception 'stripe_reference_invalid';
  end if;
  select user_id into uid from public.stripe_checkout_intents where id = _intent_id;
  if uid is null then return false; end if;
  perform 1 from auth.users where id = uid for key share;
  if not found then return false; end if;
  select * into intention from public.stripe_checkout_intents
   where id = _intent_id for update;
  if not found or intention.user_id <> uid then return false; end if;
  if intention.paid_at is not null or intention.closed_at is not null
     or (intention.stripe_session_id is not null and intention.stripe_session_id <> _session_id) then
    raise exception 'stripe_intent_not_open';
  end if;
  update public.stripe_checkout_intents set stripe_session_id = _session_id
   where id = _intent_id;
  return true;
end;
$$;

-- Une session expirée ou un paiement différé définitivement refusé n'est
-- plus facturable. Seul le webhook signé, après relecture de Stripe, appelle
-- cette fonction. Une session déjà créditée ne peut pas être clôturée.
create or replace function public.close_stripe_checkout_intent(
  _intent_id uuid, _session_id text, _reason text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  intention public.stripe_checkout_intents%rowtype;
begin
  if _session_id !~ '^cs_(test_|live_)[A-Za-z0-9]+$'
     or _reason not in ('expired', 'async_failed') then
    raise exception 'stripe_closure_invalid';
  end if;
  select * into intention from public.stripe_checkout_intents
   where id = _intent_id for update;
  if not found then raise exception 'stripe_intent_not_found'; end if;
  if intention.stripe_session_id is not null and intention.stripe_session_id <> _session_id then
    raise exception 'stripe_purchase_mismatch';
  end if;
  if intention.paid_at is not null or intention.closed_at is not null then return false; end if;
  update public.stripe_checkout_intents
     set stripe_session_id = _session_id, closed_at = now(), closed_reason = _reason
   where id = _intent_id;
  return true;
end;
$$;

create or replace function public.prevent_delete_during_stripe_checkout()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (
    select 1 from public.stripe_checkout_intents i
     where i.user_id = old.id and i.stripe_session_id is not null
       and i.paid_at is null and i.closed_at is null
  ) then
    raise exception 'Un paiement est encore en cours : attends sa confirmation ou son expiration avant de supprimer ton compte.'
      using errcode = '55006';
  end if;
  return old;
end;
$$;

create trigger auth_users_block_delete_during_stripe_checkout
before delete on auth.users
for each row execute function public.prevent_delete_during_stripe_checkout();

revoke all on function public.attach_stripe_checkout_session(uuid, text) from public, anon, authenticated;
revoke all on function public.close_stripe_checkout_intent(uuid, text, text) from public, anon, authenticated;
revoke all on function public.prevent_delete_during_stripe_checkout() from public, anon, authenticated;
grant execute on function public.attach_stripe_checkout_session(uuid, text) to service_role;
grant execute on function public.close_stripe_checkout_intent(uuid, text, text) to service_role;

-- L'intention est verrouillée : deux livraisons concurrentes d'un même
-- Checkout Session ne peuvent créer qu'un seul droit. Les conditions Stripe
-- (signature, mode payment, état paid/complete, prix, montant et mode live)
-- sont vérifiées avant cet appel dans la fonction serveur. La base revérifie
-- les valeurs qui lient le paiement à l'intention créée avant Checkout.
create or replace function public.grant_stripe_one_time_purchase(
  _intent_id uuid,
  _session_id text,
  _event_id text,
  _price_id text,
  _amount_cents integer,
  _currency text,
  _livemode boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  intention public.stripe_checkout_intents%rowtype;
  droit_id uuid;
begin
  if _session_id !~ '^cs_(test_|live_)[A-Za-z0-9]+$'
     or _event_id !~ '^evt_[A-Za-z0-9]+$' then
    raise exception 'stripe_reference_invalid';
  end if;

  select * into intention from public.stripe_checkout_intents
   where id = _intent_id for update;
  if not found then raise exception 'stripe_intent_not_found'; end if;

  if intention.stripe_price_id is distinct from _price_id
     or intention.amount_cents is distinct from _amount_cents
     or intention.currency is distinct from _currency
     or intention.livemode is distinct from _livemode
     or (intention.stripe_session_id is not null and intention.stripe_session_id <> _session_id)
     or (_livemode and _session_id !~ '^cs_live_')
     or (not _livemode and _session_id !~ '^cs_test_') then
    raise exception 'stripe_purchase_mismatch';
  end if;

  if intention.paid_at is not null then
    return jsonb_build_object('granted', false, 'packId', intention.pack_entitlement_id);
  end if;
  if intention.closed_at is not null then raise exception 'stripe_intent_closed'; end if;

  insert into public.pack_entitlements (
    user_id, payment_reference, credits_total, starts_at, expires_at, formule
  ) values (
    intention.user_id, _session_id, intention.credits_total,
    now(), now() + make_interval(days => intention.valid_days), intention.formule
  ) returning id into droit_id;

  update public.stripe_checkout_intents
     set stripe_session_id = _session_id,
         stripe_event_id = _event_id,
         pack_entitlement_id = droit_id,
         paid_at = now()
   where id = _intent_id;

  return jsonb_build_object('granted', true, 'packId', droit_id);
end;
$$;

revoke all on function public.grant_stripe_one_time_purchase(uuid, text, text, text, integer, text, boolean)
  from public, anon, authenticated;
grant execute on function public.grant_stripe_one_time_purchase(uuid, text, text, text, integer, text, boolean)
  to service_role;

-- L'export existant (migration 017) doit garder toutes ses rubriques, y
-- compris l'accord d'envoi automatique. Un habillage y ajoute les intentions
-- de paiement sans réécrire ni amputer l'export précédent.
alter function public.export_my_data() rename to export_my_data_before_stripe;
revoke all on function public.export_my_data_before_stripe() from public, anon, authenticated;

create function public.export_my_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  resultat jsonb;
begin
  if uid is null then
    raise exception 'export impossible sans compte connecté' using errcode = '28000';
  end if;
  resultat := public.export_my_data_before_stripe();
  return resultat || jsonb_build_object(
    'achats_stripe', coalesce((
      select jsonb_agg(to_jsonb(i) - 'user_id' order by i.created_at)
        from public.stripe_checkout_intents i where i.user_id = uid
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.export_my_data() from public, anon;
grant execute on function public.export_my_data() to authenticated;
