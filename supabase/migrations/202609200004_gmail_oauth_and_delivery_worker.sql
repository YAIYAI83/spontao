-- OAuth Gmail côté serveur, secrets Vault et file d'envoi interrompable.

create extension if not exists supabase_vault with schema vault;

alter table public.gmail_connections
  drop constraint if exists gmail_connections_granted_scopes_check,
  drop constraint if exists gmail_connections_granted_scopes_check1;

alter table public.gmail_connections
  add constraint gmail_connections_scopes_allowed check (
    granted_scopes <@ array[
      'openid',
      'email',
      'https://www.googleapis.com/auth/gmail.send'
    ]::text[]
  ),
  add constraint gmail_connections_send_scope_required check (
    granted_scopes @> array['https://www.googleapis.com/auth/gmail.send']::text[]
  );

create table public.gmail_oauth_states (
  id uuid primary key default gen_random_uuid(),
  state_hash text not null unique check (state_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  pkce_verifier_secret_id uuid not null,
  redirect_uri text not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at > created_at)
);

create index gmail_oauth_states_expiry_idx
  on public.gmail_oauth_states(expires_at)
  where consumed_at is null;

alter table public.gmail_oauth_states enable row level security;
-- Aucune policy : seul le rôle serveur peut atteindre ces lignes.

alter table public.send_batches
  add column pack_entitlement_id uuid references public.pack_entitlements(id) on delete restrict;

alter table public.delivery_jobs
  add column credit_refunded_at timestamptz;

create or replace function public.create_gmail_oauth_state(
  _state_hash text,
  _user_id uuid,
  _pkce_verifier text,
  _redirect_uri text,
  _expires_at timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = public, vault
as $$
declare
  secret_id uuid;
  state_id uuid;
begin
  if _state_hash !~ '^[0-9a-f]{64}$'
     or char_length(_pkce_verifier) not between 43 and 128
     or _expires_at <= now()
     or _expires_at > now() + interval '15 minutes' then
    raise exception 'oauth_state_invalid';
  end if;

  delete from public.gmail_oauth_states
   where expires_at < now() - interval '1 day';

  select vault.create_secret(
    _pkce_verifier,
    'gmail-pkce-' || gen_random_uuid()::text,
    'Vérificateur PKCE temporaire Spontaneo'
  ) into secret_id;

  insert into public.gmail_oauth_states(
    state_hash, user_id, pkce_verifier_secret_id, redirect_uri, expires_at
  ) values (
    _state_hash, _user_id, secret_id, _redirect_uri, _expires_at
  ) returning id into state_id;

  return state_id;
end;
$$;

create or replace function public.consume_gmail_oauth_state(_state_hash text)
returns table(user_id uuid, pkce_verifier text, redirect_uri text)
language plpgsql
security definer
set search_path = public, vault
as $$
declare
  state_row public.gmail_oauth_states%rowtype;
begin
  select * into state_row
    from public.gmail_oauth_states
   where state_hash = _state_hash
     and consumed_at is null
     and expires_at > now()
   for update;

  if state_row.id is null then raise exception 'oauth_state_invalid'; end if;

  update public.gmail_oauth_states
     set consumed_at = now()
   where id = state_row.id;

  return query
  select state_row.user_id, decrypted.decrypted_secret, state_row.redirect_uri
    from vault.decrypted_secrets decrypted
   where decrypted.id = state_row.pkce_verifier_secret_id;

  delete from vault.secrets where id = state_row.pkce_verifier_secret_id;
end;
$$;

create or replace function public.store_gmail_connection(
  _user_id uuid,
  _gmail_address text,
  _refresh_token text,
  _granted_scopes text[]
)
returns void
language plpgsql
security definer
set search_path = public, vault
as $$
declare
  old_secret_id uuid;
  new_secret_id uuid;
begin
  if _gmail_address <> lower(_gmail_address)
     or _gmail_address !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     or char_length(_refresh_token) < 20 then
    raise exception 'gmail_connection_invalid';
  end if;

  if not (_granted_scopes @> array['https://www.googleapis.com/auth/gmail.send']::text[])
     or not (_granted_scopes <@ array[
       'openid', 'email', 'https://www.googleapis.com/auth/gmail.send'
     ]::text[]) then
    raise exception 'gmail_scopes_invalid';
  end if;

  select refresh_token_secret_id into old_secret_id
    from public.gmail_connections
   where user_id = _user_id
   for update;

  select vault.create_secret(
    _refresh_token,
    'gmail-refresh-' || _user_id::text || '-' || gen_random_uuid()::text,
    'Jeton de renouvellement Gmail Spontaneo'
  ) into new_secret_id;

  insert into public.gmail_connections(
    user_id, gmail_address, refresh_token_secret_id, granted_scopes,
    connected_at, revoked_at
  ) values (
    _user_id, lower(_gmail_address), new_secret_id, _granted_scopes,
    now(), null
  )
  on conflict (user_id) do update set
    gmail_address = excluded.gmail_address,
    refresh_token_secret_id = excluded.refresh_token_secret_id,
    granted_scopes = excluded.granted_scopes,
    connected_at = now(),
    revoked_at = null;

  if old_secret_id is not null then
    delete from vault.secrets where id = old_secret_id;
  end if;
end;
$$;

create or replace function public.read_gmail_refresh_token(_user_id uuid)
returns text
language sql
security definer
set search_path = public, vault
as $$
  select decrypted.decrypted_secret
    from public.gmail_connections connection
    join vault.decrypted_secrets decrypted
      on decrypted.id = connection.refresh_token_secret_id
   where connection.user_id = _user_id
     and connection.revoked_at is null
$$;

create or replace function public.forget_gmail_connection(_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, vault
as $$
declare
  secret_id uuid;
begin
  select refresh_token_secret_id into secret_id
    from public.gmail_connections
   where user_id = _user_id
   for update;

  delete from public.gmail_connections where user_id = _user_id;
  if secret_id is not null then delete from vault.secrets where id = secret_id; end if;
end;
$$;

create or replace function public.approve_send_batch(_application_ids uuid[])
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
  requested_count integer;
  valid_count integer;
  entitlement public.pack_entitlements%rowtype;
  new_batch_id uuid;
  send_date date := timezone('Europe/Paris', now())::date;
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;
  requested_count := coalesce(cardinality(_application_ids), 0);
  if requested_count < 1 or requested_count > 10 then raise exception 'batch_size_invalid'; end if;

  if not exists (
    select 1 from public.gmail_connections g
     where g.user_id = requesting_user and g.revoked_at is null
  ) then raise exception 'gmail_connection_required'; end if;

  if (select count(distinct item) from unnest(_application_ids) item) <> requested_count
     or array_position(_application_ids, null) is not null then
    raise exception 'batch_items_invalid';
  end if;

  perform 1 from public.applications a where a.id = any(_application_ids) for update;

  select count(*) into valid_count
    from public.applications a
    join public.search_companies sc on sc.id = a.search_company_id
    join public.contacts c on c.id = a.contact_id
   where a.id = any(_application_ids)
     and a.user_id = requesting_user
     and a.status = 'draft'
     and sc.decision = 'kept'
     and c.search_company_id = sc.id
     and c.verification_status = 'verified';
  if valid_count <> requested_count then raise exception 'applications_not_approvable'; end if;

  select * into entitlement
    from public.pack_entitlements p
   where p.user_id = requesting_user
     and p.starts_at <= now() and p.expires_at > now()
     and p.credits_total - p.credits_used >= requested_count
   order by p.expires_at, p.created_at
   limit 1 for update;
  if entitlement.id is null then raise exception 'insufficient_or_expired_credits'; end if;

  insert into public.send_batches(user_id, status, approved_at, pack_entitlement_id)
  values (requesting_user, 'approved', now(), entitlement.id)
  returning id into new_batch_id;

  insert into public.batch_items(batch_id, application_id, position)
  select new_batch_id, item, position::integer
    from unnest(_application_ids) with ordinality requested(item, position);

  update public.applications set status = 'queued', approved_at = now()
   where id = any(_application_ids);

  insert into public.delivery_jobs(user_id, application_id, status, send_day, scheduled_for)
  select requesting_user, item, 'queued', send_date,
         now() + ((position - 1) * interval '2 minutes')
    from unnest(_application_ids) with ordinality requested(item, position);

  update public.pack_entitlements
     set credits_used = credits_used + requested_count
   where id = entitlement.id;
  return new_batch_id;
end;
$$;

create or replace function public.claim_delivery_job()
returns table(
  job_id uuid, user_id uuid, application_id uuid, batch_id uuid,
  gmail_address text, recipient_email text, subject text, body text,
  cv_path text, cv_original_name text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed_job uuid;
begin
  select j.id into claimed_job
    from public.delivery_jobs j
    join public.batch_items item on item.application_id = j.application_id
    join public.send_batches batch on batch.id = item.batch_id
    join public.gmail_connections gmail on gmail.user_id = j.user_id
   where j.status = 'queued'
     and j.scheduled_for <= now()
     and j.attempt_count < 5
     and batch.status in ('approved', 'sending')
     and gmail.revoked_at is null
   order by j.scheduled_for, j.created_at
   limit 1
   for update of j skip locked;

  if claimed_job is null then return; end if;

  update public.delivery_jobs
     set status = 'sending', locked_at = now(), attempt_count = attempt_count + 1
   where id = claimed_job;

  update public.send_batches batch set status = 'sending'
   where batch.id = (
     select item.batch_id from public.batch_items item
      join public.delivery_jobs job on job.application_id = item.application_id
     where job.id = claimed_job
   ) and batch.status = 'approved';

  return query
  select job.id, job.user_id, app.id, item.batch_id,
         gmail.gmail_address, contact.email, app.subject, app.body,
         profile.cv_path, profile.cv_original_name
    from public.delivery_jobs job
    join public.applications app on app.id = job.application_id
    join public.batch_items item on item.application_id = app.id
    join public.gmail_connections gmail on gmail.user_id = job.user_id
    join public.search_companies sc on sc.id = app.search_company_id
    join public.searches search on search.id = sc.search_id
    join public.candidate_profiles profile on profile.id = search.candidate_profile_id
    join public.contacts contact on contact.id = app.contact_id
   where job.id = claimed_job;
end;
$$;

create or replace function public.complete_delivery_job(_job_id uuid, _gmail_message_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  app_id uuid;
  current_batch uuid;
begin
  update public.delivery_jobs
     set status = 'sent', last_error = null, locked_at = null
   where id = _job_id and status = 'sending'
  returning application_id into app_id;
  if app_id is null then raise exception 'delivery_job_not_sending'; end if;

  update public.applications
     set status = 'sent', sent_at = now(), gmail_message_id = _gmail_message_id,
         last_error = null
   where id = app_id;

  select batch_id into current_batch from public.batch_items where application_id = app_id;
  if not exists (
    select 1 from public.batch_items item
    join public.delivery_jobs job on job.application_id = item.application_id
    where item.batch_id = current_batch and job.status in ('queued', 'sending')
  ) then
    update public.send_batches set status = 'completed'
     where id = current_batch and status <> 'interrupted';
  end if;
end;
$$;

create or replace function public.fail_delivery_job(
  _job_id uuid,
  _error_code text,
  _retryable boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  job_row public.delivery_jobs%rowtype;
  current_batch public.send_batches%rowtype;
begin
  select * into job_row from public.delivery_jobs
   where id = _job_id and status = 'sending' for update;
  if job_row.id is null then raise exception 'delivery_job_not_sending'; end if;

  select batch.* into current_batch
    from public.send_batches batch
    join public.batch_items item on item.batch_id = batch.id
   where item.application_id = job_row.application_id
   for update of batch;

  if _retryable and job_row.attempt_count < 5 and current_batch.status <> 'interrupted' then
    update public.delivery_jobs
       set status = 'queued', locked_at = null, last_error = left(_error_code, 200),
           scheduled_for = now() + (power(2, attempt_count)::text || ' minutes')::interval
     where id = _job_id;
    return;
  end if;

  update public.delivery_jobs
     set status = 'failed', locked_at = null, last_error = left(_error_code, 200),
         credit_refunded_at = coalesce(credit_refunded_at, now())
   where id = _job_id;
  update public.applications
     set status = 'failed', last_error = left(_error_code, 200)
   where id = job_row.application_id;

  if job_row.credit_refunded_at is null then
    update public.pack_entitlements
       set credits_used = greatest(0, credits_used - 1)
     where id = current_batch.pack_entitlement_id;
  end if;

  if not exists (
    select 1 from public.batch_items item
    join public.delivery_jobs job on job.application_id = item.application_id
    where item.batch_id = current_batch.id and job.status in ('queued', 'sending')
  ) then
    update public.send_batches set status = 'completed'
     where id = current_batch.id and status <> 'interrupted';
  end if;
end;
$$;

create or replace function public.interrupt_send_batch(_batch_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
  entitlement_id uuid;
  refund_count integer := 0;
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;

  select pack_entitlement_id into entitlement_id
    from public.send_batches
   where id = _batch_id and user_id = requesting_user
     and status in ('approved', 'sending')
   for update;
  if entitlement_id is null then raise exception 'batch_not_interruptible'; end if;

  select count(*) into refund_count
    from public.delivery_jobs job
    join public.batch_items item on item.application_id = job.application_id
   where item.batch_id = _batch_id
     and job.status = 'queued'
     and job.credit_refunded_at is null;

  update public.delivery_jobs job
     set status = 'cancelled', locked_at = null,
         credit_refunded_at = coalesce(job.credit_refunded_at, now())
    from public.batch_items item
   where item.batch_id = _batch_id
     and item.application_id = job.application_id
     and job.status = 'queued';

  update public.applications app set status = 'cancelled'
    from public.batch_items item
    join public.delivery_jobs job on job.application_id = item.application_id
   where item.batch_id = _batch_id
     and item.application_id = app.id
     and job.status = 'cancelled';

  update public.pack_entitlements
     set credits_used = greatest(0, credits_used - refund_count)
   where id = entitlement_id;

  update public.send_batches
     set status = 'interrupted', interrupted_at = now()
   where id = _batch_id;
  return refund_count;
end;
$$;

revoke all on function public.create_gmail_oauth_state(text, uuid, text, text, timestamptz) from public;
revoke all on function public.consume_gmail_oauth_state(text) from public;
revoke all on function public.store_gmail_connection(uuid, text, text, text[]) from public;
revoke all on function public.read_gmail_refresh_token(uuid) from public;
revoke all on function public.forget_gmail_connection(uuid) from public;
revoke all on function public.claim_delivery_job() from public;
revoke all on function public.complete_delivery_job(uuid, text) from public;
revoke all on function public.fail_delivery_job(uuid, text, boolean) from public;
revoke all on function public.interrupt_send_batch(uuid) from public;

grant execute on function public.create_gmail_oauth_state(text, uuid, text, text, timestamptz) to service_role;
grant execute on function public.consume_gmail_oauth_state(text) to service_role;
grant execute on function public.store_gmail_connection(uuid, text, text, text[]) to service_role;
grant execute on function public.read_gmail_refresh_token(uuid) to service_role;
grant execute on function public.forget_gmail_connection(uuid) to service_role;
grant execute on function public.claim_delivery_job() to service_role;
grant execute on function public.complete_delivery_job(uuid, text) to service_role;
grant execute on function public.fail_delivery_job(uuid, text, boolean) to service_role;
grant execute on function public.interrupt_send_batch(uuid) to authenticated;

-- Les données déchiffrées ne doivent jamais être lisibles via l'API cliente.
revoke all on table vault.decrypted_secrets from anon, authenticated;
