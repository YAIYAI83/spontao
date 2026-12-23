-- Le candidat valide un destinataire précis. Le travailleur ne doit pas relire
-- une adresse de contact susceptible de changer entre validation et envoi.
-- Une tâche déjà queued/sending n'a pas de destinataire historique fiable :
-- arrêter ou conclure les lots actifs AVANT cette migration, jamais deviner.
begin;

alter table public.delivery_jobs add column recipient_email text;

do $$
begin
  if exists (
    select 1 from public.delivery_jobs where status in ('queued', 'sending')
  ) then raise exception 'active_jobs_without_recipient_snapshot'; end if;
end;
$$;

alter table public.delivery_jobs add constraint delivery_jobs_active_recipient
  check (status not in ('queued', 'sending') or recipient_email is not null);

create or replace function public.snapshot_delivery_recipient()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  select c.email into new.recipient_email
    from public.applications a
    join public.search_companies sc on sc.id = a.search_company_id
    join public.searches s on s.id = sc.search_id
    join public.contacts c on c.id = a.contact_id
   where a.id = new.application_id
     and a.user_id = new.user_id
     and s.user_id = new.user_id
     and a.status = 'queued'
     and sc.decision = 'kept'
     and c.search_company_id = sc.id
     and c.verification_status in ('verified', 'published')
     and c.debite_le is not null
   for share of c;
  if new.recipient_email is null then raise exception 'recipient_not_sendable'; end if;
  return new;
end;
$$;

create trigger delivery_jobs_snapshot_recipient
before insert on public.delivery_jobs
for each row execute function public.snapshot_delivery_recipient();

create or replace function public.keep_delivery_recipient()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.recipient_email is distinct from old.recipient_email then
    raise exception 'delivery_recipient_locked';
  end if;
  return new;
end;
$$;

create trigger delivery_jobs_keep_recipient
before update on public.delivery_jobs
for each row execute function public.keep_delivery_recipient();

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
         gmail.gmail_address, job.recipient_email, app.subject, app.body,
         profile.cv_path, profile.cv_original_name
    from public.delivery_jobs job
    join public.applications app on app.id = job.application_id
    join public.batch_items item on item.application_id = app.id
    join public.gmail_connections gmail on gmail.user_id = job.user_id
    join public.search_companies sc on sc.id = app.search_company_id
    join public.searches search on search.id = sc.search_id
    join public.candidate_profiles profile on profile.id = search.candidate_profile_id
   where job.id = claimed_job;
end;
$$;

revoke all on function public.snapshot_delivery_recipient() from public, anon, authenticated;
revoke all on function public.keep_delivery_recipient() from public, anon, authenticated;
revoke all on function public.claim_delivery_job() from public, anon, authenticated;
grant execute on function public.claim_delivery_job() to service_role;

commit;
