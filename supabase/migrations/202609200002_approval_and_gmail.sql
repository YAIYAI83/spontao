-- Verrouillage transactionnel de l’approbation et préparation d’OAuth Gmail.

alter table public.candidate_profiles
  add column first_name text check (char_length(first_name) between 2 and 60),
  add column profile_summary text check (char_length(profile_summary) between 20 and 500),
  add column skills text[] not null default '{}';

create table public.gmail_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  gmail_address text not null check (gmail_address = lower(gmail_address)),
  refresh_token_secret_id uuid not null,
  granted_scopes text[] not null,
  connected_at timestamptz not null default now(),
  revoked_at timestamptz,
  updated_at timestamptz not null default now(),
  check (granted_scopes <@ array['https://www.googleapis.com/auth/gmail.send']::text[]),
  check (cardinality(granted_scopes) = 1)
);

create trigger gmail_connections_updated_at before update on public.gmail_connections
for each row execute function public.set_updated_at();

alter table public.gmail_connections enable row level security;

-- Le candidat peut constater l’état de connexion, jamais écrire ni lire le secret.
create policy gmail_connections_select_own on public.gmail_connections
for select to authenticated using ((select auth.uid()) = user_id);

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
  if requesting_user is null then
    raise exception 'authentication_required';
  end if;

  requested_count := coalesce(cardinality(_application_ids), 0);
  if requested_count < 1 or requested_count > 10 then
    raise exception 'batch_size_invalid';
  end if;

  if not exists (
    select 1 from public.gmail_connections g
     where g.user_id = requesting_user
       and g.revoked_at is null
  ) then
    raise exception 'gmail_connection_required';
  end if;

  if (select count(distinct item) from unnest(_application_ids) item) <> requested_count
     or array_position(_application_ids, null) is not null then
    raise exception 'batch_items_invalid';
  end if;

  -- Les lignes sont verrouillées pour empêcher une double approbation concurrente.
  perform 1
    from public.applications a
   where a.id = any(_application_ids)
   for update;

  select count(*)
    into valid_count
    from public.applications a
    join public.search_companies sc on sc.id = a.search_company_id
    join public.contacts c on c.id = a.contact_id
   where a.id = any(_application_ids)
     and a.user_id = requesting_user
     and a.status = 'draft'
     and sc.decision = 'kept'
     and c.search_company_id = sc.id
     and c.verification_status = 'verified';

  if valid_count <> requested_count then
    raise exception 'applications_not_approvable';
  end if;

  select *
    into entitlement
    from public.pack_entitlements p
   where p.user_id = requesting_user
     and p.starts_at <= now()
     and p.expires_at > now()
     and p.credits_total - p.credits_used >= requested_count
   order by p.expires_at, p.created_at
   limit 1
   for update;

  if entitlement.id is null then
    raise exception 'insufficient_or_expired_credits';
  end if;

  insert into public.send_batches (user_id, status, approved_at)
  values (requesting_user, 'approved', now())
  returning id into new_batch_id;

  insert into public.batch_items (batch_id, application_id, position)
  select new_batch_id, item, position::integer
    from unnest(_application_ids) with ordinality as requested(item, position);

  update public.applications
     set status = 'queued', approved_at = now()
   where id = any(_application_ids);

  insert into public.delivery_jobs (
    user_id,
    application_id,
    status,
    send_day,
    scheduled_for
  )
  select
    requesting_user,
    item,
    'queued',
    send_date,
    now() + ((position - 1) * interval '2 minutes')
  from unnest(_application_ids) with ordinality as requested(item, position);

  update public.pack_entitlements
     set credits_used = credits_used + requested_count
   where id = entitlement.id;

  return new_batch_id;
end;
$$;

revoke all on function public.approve_send_batch(uuid[]) from public;
grant execute on function public.approve_send_batch(uuid[]) to authenticated;
