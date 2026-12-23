-- Socle de la bêta Spontaneo.
-- Les recherches, contacts et envois sont écrits par des fonctions serveur.
-- Le navigateur ne reçoit que les lignes appartenant à l’utilisateur connecté.

create extension if not exists pgcrypto;

create type public.contract_kind as enum ('stage', 'alternance', 'premier_emploi');
create type public.search_status as enum ('draft', 'running', 'ready', 'failed', 'archived');
create type public.contact_status as enum ('unverified', 'verified', 'risky', 'invalid');
create type public.company_decision as enum ('pending', 'kept', 'removed');
create type public.application_status as enum ('draft', 'approved', 'queued', 'sent', 'failed', 'cancelled');
create type public.batch_status as enum ('draft', 'approved', 'sending', 'completed', 'interrupted');
create type public.job_status as enum ('queued', 'sending', 'sent', 'failed', 'cancelled');

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table public.candidate_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  cv_path text not null,
  cv_original_name text not null,
  contract public.contract_kind not null,
  target_role text not null check (char_length(target_role) between 2 and 120),
  preferred_sector text,
  city text not null check (char_length(city) between 2 and 120),
  radius_km integer check (radius_km in (10, 25, 50) or radius_km is null),
  nationwide boolean not null default false,
  available_from date not null,
  adult_confirmed boolean not null check (adult_confirmed),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((nationwide and radius_km is null) or (not nationwide and radius_km is not null))
);

create table public.searches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  candidate_profile_id uuid not null references public.candidate_profiles(id) on delete cascade,
  status public.search_status not null default 'draft',
  source_version text,
  started_at timestamptz,
  completed_at timestamptz,
  failure_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.companies (
  id uuid primary key default gen_random_uuid(),
  siren text unique check (siren ~ '^[0-9]{9}$'),
  name text not null,
  activity_code text,
  activity_label text,
  address_line text,
  postal_code text,
  city text,
  website_url text,
  source_url text not null,
  source_checked_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.search_companies (
  id uuid primary key default gen_random_uuid(),
  search_id uuid not null references public.searches(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  relevance_reason text not null,
  decision public.company_decision not null default 'pending',
  rank integer not null check (rank > 0),
  created_at timestamptz not null default now(),
  unique (search_id, company_id),
  unique (search_id, rank)
);

create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  search_company_id uuid not null unique references public.search_companies(id) on delete cascade,
  email text not null check (email = lower(email)),
  person_name text,
  role_label text,
  verification_status public.contact_status not null default 'unverified',
  verification_provider text,
  source_url text,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  search_company_id uuid not null unique references public.search_companies(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete restrict,
  subject text not null check (char_length(subject) between 2 and 180),
  body text not null check (char_length(body) between 20 and 10000),
  status public.application_status not null default 'draft',
  approved_at timestamptz,
  sent_at timestamptz,
  gmail_message_id text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.send_batches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  status public.batch_status not null default 'draft',
  approved_at timestamptz,
  interrupted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.batch_items (
  batch_id uuid not null references public.send_batches(id) on delete cascade,
  application_id uuid not null unique references public.applications(id) on delete cascade,
  position integer not null check (position > 0),
  primary key (batch_id, application_id),
  unique (batch_id, position)
);

create table public.pack_entitlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  payment_reference text unique,
  credits_total integer not null check (credits_total > 0),
  credits_used integer not null default 0 check (credits_used >= 0 and credits_used <= credits_total),
  starts_at timestamptz not null default now(),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  check (expires_at > starts_at)
);

create table public.delivery_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  application_id uuid not null unique references public.applications(id) on delete cascade,
  status public.job_status not null default 'queued',
  send_day date not null,
  scheduled_for timestamptz not null,
  attempt_count integer not null default 0 check (attempt_count between 0 and 5),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index candidate_profiles_user_idx on public.candidate_profiles(user_id, created_at desc);
create index searches_user_idx on public.searches(user_id, created_at desc);
create index search_companies_search_idx on public.search_companies(search_id, rank);
create index applications_user_status_idx on public.applications(user_id, status);
create index send_batches_user_idx on public.send_batches(user_id, created_at desc);
create index delivery_jobs_queue_idx on public.delivery_jobs(status, scheduled_for);
create index delivery_jobs_user_day_idx on public.delivery_jobs(user_id, send_day);

create trigger candidate_profiles_updated_at before update on public.candidate_profiles
for each row execute function public.set_updated_at();
create trigger searches_updated_at before update on public.searches
for each row execute function public.set_updated_at();
create trigger companies_updated_at before update on public.companies
for each row execute function public.set_updated_at();
create trigger contacts_updated_at before update on public.contacts
for each row execute function public.set_updated_at();
create trigger applications_updated_at before update on public.applications
for each row execute function public.set_updated_at();
create trigger send_batches_updated_at before update on public.send_batches
for each row execute function public.set_updated_at();
create trigger delivery_jobs_updated_at before update on public.delivery_jobs
for each row execute function public.set_updated_at();

-- Le plafond est un invariant de base, pas une consigne laissée à l’interface.
create or replace function public.enforce_daily_send_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  scheduled_count integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text || new.send_day::text, 0));

  select count(*)
    into scheduled_count
    from public.delivery_jobs
   where user_id = new.user_id
     and send_day = new.send_day
     and status in ('queued', 'sending', 'sent');

  if scheduled_count >= 10 then
    raise exception 'daily_send_limit_exceeded';
  end if;

  return new;
end;
$$;

create trigger delivery_jobs_daily_limit
before insert on public.delivery_jobs
for each row execute function public.enforce_daily_send_limit();

alter table public.candidate_profiles enable row level security;
alter table public.searches enable row level security;
alter table public.companies enable row level security;
alter table public.search_companies enable row level security;
alter table public.contacts enable row level security;
alter table public.applications enable row level security;
alter table public.send_batches enable row level security;
alter table public.batch_items enable row level security;
alter table public.pack_entitlements enable row level security;
alter table public.delivery_jobs enable row level security;

create policy candidate_profiles_select_own on public.candidate_profiles
for select to authenticated using ((select auth.uid()) = user_id);
create policy candidate_profiles_insert_own on public.candidate_profiles
for insert to authenticated with check ((select auth.uid()) = user_id);
create policy candidate_profiles_update_own on public.candidate_profiles
for update to authenticated using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);
create policy candidate_profiles_delete_own on public.candidate_profiles
for delete to authenticated using ((select auth.uid()) = user_id);

create policy searches_select_own on public.searches
for select to authenticated using ((select auth.uid()) = user_id);
create policy searches_insert_own on public.searches
for insert to authenticated with check (
  (select auth.uid()) = user_id
  and exists (
    select 1 from public.candidate_profiles p
    where p.id = candidate_profile_id and p.user_id = (select auth.uid())
  )
);

create policy companies_select_linked on public.companies
for select to authenticated using (
  exists (
    select 1
      from public.search_companies sc
      join public.searches s on s.id = sc.search_id
     where sc.company_id = companies.id
       and s.user_id = (select auth.uid())
  )
);

create policy search_companies_select_own on public.search_companies
for select to authenticated using (
  exists (
    select 1 from public.searches s
    where s.id = search_id and s.user_id = (select auth.uid())
  )
);

create policy contacts_select_own on public.contacts
for select to authenticated using (
  exists (
    select 1
      from public.search_companies sc
      join public.searches s on s.id = sc.search_id
     where sc.id = search_company_id
       and s.user_id = (select auth.uid())
  )
);

create policy applications_select_own on public.applications
for select to authenticated using ((select auth.uid()) = user_id);

create policy send_batches_select_own on public.send_batches
for select to authenticated using ((select auth.uid()) = user_id);

create policy batch_items_select_own on public.batch_items
for select to authenticated using (
  exists (
    select 1 from public.send_batches b
    where b.id = batch_id and b.user_id = (select auth.uid())
  )
);

create policy pack_entitlements_select_own on public.pack_entitlements
for select to authenticated using ((select auth.uid()) = user_id);

create policy delivery_jobs_select_own on public.delivery_jobs
for select to authenticated using ((select auth.uid()) = user_id);

-- Le bucket est privé. Le premier segment du chemin est toujours l’UUID du compte.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'cvs',
  'cvs',
  false,
  5242880,
  array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy cvs_insert_own on storage.objects
for insert to authenticated with check (
  bucket_id = 'cvs'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy cvs_select_own on storage.objects
for select to authenticated using (
  bucket_id = 'cvs'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy cvs_delete_own on storage.objects
for delete to authenticated using (
  bucket_id = 'cvs'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

