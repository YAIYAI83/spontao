-- 029 : un abonnement de test ne doit pas empêcher le vrai. La règle « un seul
-- mensuel vivant par compte » vaut désormais par mode (test ou réel).

drop index public.stripe_subscriptions_one_live_per_user;
create unique index stripe_subscriptions_one_live_per_user_mode
  on public.stripe_subscriptions (user_id, livemode)
  where status in ('active', 'trialing', 'past_due', 'incomplete', 'unpaid');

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
     where user_id = _user_id and livemode = _livemode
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
