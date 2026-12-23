-- La purge des CV est une opération Storage API, pas un DELETE SQL.
-- Une revendication persistante permet de reprendre après une panne de l'API.
-- Aucune durée n'est fixée ici ; le travailleur refuse de tourner sans elle.

create table public.cv_purge_claims (
  user_id uuid primary key references auth.users(id) on delete cascade,
  claimed_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz
);

alter table public.cv_purge_claims enable row level security;
revoke all on table public.cv_purge_claims from public, anon, authenticated;
grant select, insert, update, delete on table public.cv_purge_claims to service_role;

create or replace function public.my_cv_purge_in_progress()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and exists (
    select 1 from public.cv_purge_claims where user_id = auth.uid()
  );
$$;

-- Le dépôt via l'API Storage est refusé pendant le retrait du compte. Le
-- navigateur ne peut pas ajouter un fichier entre la liste et sa suppression.
create policy cvs_no_upload_during_purge on storage.objects
as restrictive for insert to authenticated
with check (bucket_id <> 'cvs' or not public.my_cv_purge_in_progress());

create policy cvs_no_delete_during_purge on storage.objects
as restrictive for delete to authenticated
using (bucket_id <> 'cvs' or not public.my_cv_purge_in_progress());

create or replace function public.guard_profile_during_cv_purge()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.cv_purge_claims where user_id = new.user_id) then
    -- Seule la clôture par le travailleur peut vider les champs CV. Un retour
    -- de la personne pendant ce court retrait doit réessayer ensuite, pas
    -- rafraîchir updated_at puis perdre un CV réputé encore actif.
    if tg_op = 'UPDATE' and auth.role() = 'service_role'
       and new.cv_path = '' and new.cv_original_name = '' then
      return new;
    end if;
    raise exception 'cv_purge_in_progress' using errcode = '55006';
  end if;
  return new;
end;
$$;

create trigger candidate_profiles_cv_purge_guard
before insert or update on public.candidate_profiles
for each row execute function public.guard_profile_during_cv_purge();

-- L'insertion d'une tâche prend un verrou sur le profil. Une revendication de
-- purge prend le verrou opposé, ce qui sérialise approbation et retrait du CV.
create or replace function public.require_cv_for_delivery()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  chemin text;
begin
  select p.cv_path into chemin
    from public.applications a
    join public.search_companies sc on sc.id = a.search_company_id
    join public.searches s on s.id = sc.search_id
    join public.candidate_profiles p on p.id = s.candidate_profile_id
   where a.id = new.application_id and a.user_id = new.user_id
     and p.user_id = new.user_id
   for share of p;

  if chemin is null or chemin = ''
     or exists (select 1 from public.cv_purge_claims where user_id = new.user_id)
     or not exists (
       select 1 from storage.objects
        where bucket_id = 'cvs' and name = chemin
     ) then
    raise exception 'cv_required' using errcode = '55006';
  end if;
  return new;
end;
$$;

create trigger delivery_jobs_cv_guard
before insert on public.delivery_jobs
for each row execute function public.require_cv_for_delivery();

-- Les autres portes susceptibles de remettre un compte en activité attendent
-- la fin d'une purge déjà revendiquée. Un Checkout ouvert protège aussi le
-- compte avant la revendication, pour ne jamais purger après un paiement.
create or replace function public.reject_new_activity_during_cv_purge()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.cv_purge_claims where user_id = new.user_id) then
    raise exception 'cv_purge_in_progress' using errcode = '55006';
  end if;
  return new;
end;
$$;

create trigger pack_entitlements_cv_purge_guard
before insert on public.pack_entitlements
for each row execute function public.reject_new_activity_during_cv_purge();

create trigger stripe_checkout_cv_purge_guard
before insert on public.stripe_checkout_intents
for each row execute function public.reject_new_activity_during_cv_purge();

create or replace function public.reject_auto_activation_during_cv_purge()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.actif and exists (
    select 1 from public.cv_purge_claims where user_id = new.user_id
  ) then
    raise exception 'cv_purge_in_progress' using errcode = '55006';
  end if;
  return new;
end;
$$;

create trigger auto_send_settings_cv_purge_guard
before insert or update on public.auto_send_settings
for each row execute function public.reject_auto_activation_during_cv_purge();

create or replace function public.check_my_account_deletion()
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'authentication_required' using errcode = '28000'; end if;

  if exists (select 1 from public.cv_purge_claims where user_id = uid) then
    raise exception 'la suppression automatique du CV est en cours : réessaie dans quelques minutes'
      using errcode = '55006';
  end if;

  if exists (
    select 1 from public.delivery_jobs
     where user_id = uid and status = 'sending'
       and locked_at < now() - interval '15 minutes'
  ) then
    raise exception
      'un envoi est resté incertain : indiquer dans « Mes données » si tu l''as retrouvé dans tes messages envoyés, puis relancer la suppression'
      using errcode = '55006';
  end if;

  if exists (
    select 1 from public.delivery_jobs
     where user_id = uid and status in ('queued', 'sending')
  ) then
    raise exception
      'un lot est en attente ou en cours : attendre sa fin ou interrompre le lot avant de supprimer le compte'
      using errcode = '55006';
  end if;
  return true;
end;
$$;

-- Une seule personne par appel ; auth.users verrouillé avant la relecture.
-- Cela sérialise les nouveaux profils (leur FK prend KEY SHARE) et les
-- nouvelles sessions Stripe avec la décision de purger.
create or replace function public.claim_dormant_cv_purge(_cv_retention interval)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  candidat record;
  dernier_changement timestamptz;
  a_un_cv boolean;
  coupe timestamptz;
begin
  if _cv_retention is null or _cv_retention <= interval '0 days' then
    raise exception 'cv_retention_required';
  end if;
  coupe := now() - _cv_retention;

  for candidat in
    select p.user_id
      from public.candidate_profiles p
     where not exists (select 1 from public.cv_purge_claims q where q.user_id = p.user_id)
       and not exists (
         select 1 from auth.users u
          where u.id = p.user_id and u.last_sign_in_at >= now() - _cv_retention
       )
       and not exists (
         select 1 from public.searches s
          where s.user_id = p.user_id and s.updated_at >= now() - _cv_retention
       )
       and not exists (
         select 1 from public.applications a
          where a.user_id = p.user_id and a.updated_at >= now() - _cv_retention
       )
       and not exists (
         select 1 from public.auto_send_settings a
          where a.user_id = p.user_id and a.vu_le >= now() - _cv_retention
       )
       and not exists (
         select 1 from public.pack_entitlements e
          where e.user_id = p.user_id and e.expires_at > now()
            and e.credits_used < e.credits_total
       )
       and not exists (
         select 1 from public.stripe_checkout_intents i
          where i.user_id = p.user_id and i.paid_at is null and i.closed_at is null
       )
       and not exists (
         select 1 from public.delivery_jobs j
          where j.user_id = p.user_id and j.status in ('queued', 'sending')
            and (j.status = 'queued' or j.locked_at is null
              or j.locked_at > now() - interval '1 day')
       )
       and not exists (
         select 1 from public.send_batches b
          where b.user_id = p.user_id and b.status in ('draft', 'approved', 'sending')
       )
       and not exists (
         select 1 from public.auto_send_settings a
          where a.user_id = p.user_id and a.actif
       )
     group by p.user_id
    having max(p.updated_at) < coupe and bool_or(p.cv_path <> '')
     order by max(p.updated_at), p.user_id
     limit 20
  loop
    perform 1 from auth.users where id = candidat.user_id for update;
    if not found then continue; end if;
    perform 1 from public.candidate_profiles
     where user_id = candidat.user_id for update;

    select max(updated_at), bool_or(cv_path <> '')
      into dernier_changement, a_un_cv
      from public.candidate_profiles where user_id = candidat.user_id;
    if dernier_changement >= coupe or not coalesce(a_un_cv, false) then continue; end if;
    if exists (
         select 1 from auth.users u
          where u.id = candidat.user_id and u.last_sign_in_at >= coupe
       )
       or exists (
         select 1 from public.searches s
          where s.user_id = candidat.user_id and s.updated_at >= coupe
       )
       or exists (
         select 1 from public.applications a
          where a.user_id = candidat.user_id and a.updated_at >= coupe
       )
       or exists (
         select 1 from public.auto_send_settings a
          where a.user_id = candidat.user_id and a.vu_le >= coupe
       )
       or exists (select 1 from public.cv_purge_claims where user_id = candidat.user_id)
       or exists (
         select 1 from public.pack_entitlements e
          where e.user_id = candidat.user_id and e.expires_at > now()
            and e.credits_used < e.credits_total
       )
       or exists (
         select 1 from public.stripe_checkout_intents i
          where i.user_id = candidat.user_id and i.paid_at is null
            and i.closed_at is null
       )
       or exists (
         select 1 from public.delivery_jobs j
          where j.user_id = candidat.user_id
            and j.status in ('queued', 'sending')
            and (j.status = 'queued' or j.locked_at is null
              or j.locked_at > now() - interval '1 day')
       )
       or exists (
         select 1 from public.send_batches b
          where b.user_id = candidat.user_id and b.status in ('draft', 'approved', 'sending')
       )
       or exists (
         select 1 from public.auto_send_settings a
          where a.user_id = candidat.user_id and a.actif
       ) then continue; end if;

    insert into public.cv_purge_claims(user_id) values (candidat.user_id);
    return candidat.user_id;
  end loop;
  return null;
end;
$$;

create or replace function public.lease_cv_purge()
returns table(user_id uuid, lease_token uuid)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update public.cv_purge_claims c
     set lease_token = gen_random_uuid(),
         lease_until = now() + interval '10 minutes'
   where c.user_id = (
     select p.user_id from public.cv_purge_claims p
      where p.lease_until is null or p.lease_until < now()
      order by p.claimed_at, p.user_id
      limit 1 for update skip locked
   )
  returning c.user_id, c.lease_token;
end;
$$;

create or replace function public.cv_purge_paths(_user_id uuid, _lease_token uuid)
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  chemins text[];
begin
  if not exists (
    select 1 from public.cv_purge_claims
     where user_id = _user_id and lease_token = _lease_token
       and lease_until > now()
  ) then raise exception 'cv_purge_lease_invalid'; end if;

  select coalesce(array_agg(name order by name), array[]::text[])
    into chemins from (
      select name from storage.objects
       where bucket_id = 'cvs' and (storage.foldername(name))[1] = _user_id::text
       order by name limit 100
    ) objets;
  return chemins;
end;
$$;

create or replace function public.finish_cv_purge(_user_id uuid, _lease_token uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  perform 1 from public.cv_purge_claims
   where user_id = _user_id and lease_token = _lease_token
     and lease_until > now() for update;
  if not found then raise exception 'cv_purge_lease_invalid'; end if;
  if exists (
    select 1 from storage.objects
     where bucket_id = 'cvs' and (storage.foldername(name))[1] = _user_id::text
  ) then raise exception 'cv_files_remain'; end if;

  update public.candidate_profiles
     set cv_path = '', cv_original_name = ''
   where user_id = _user_id and cv_path <> '';
  get diagnostics n = row_count;
  delete from public.cv_purge_claims where user_id = _user_id;
  return n;
end;
$$;

create or replace function public.release_cv_purge(_user_id uuid, _lease_token uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.cv_purge_claims
     set lease_token = null, lease_until = null
   where user_id = _user_id and lease_token = _lease_token;
  return found;
end;
$$;

revoke all on function public.my_cv_purge_in_progress() from public, anon;
revoke all on function public.guard_profile_during_cv_purge() from public, anon, authenticated;
revoke all on function public.require_cv_for_delivery() from public, anon, authenticated;
revoke all on function public.reject_new_activity_during_cv_purge() from public, anon, authenticated;
revoke all on function public.reject_auto_activation_during_cv_purge() from public, anon, authenticated;
revoke all on function public.check_my_account_deletion() from public, anon;
revoke all on function public.claim_dormant_cv_purge(interval) from public, anon, authenticated;
revoke all on function public.lease_cv_purge() from public, anon, authenticated;
revoke all on function public.cv_purge_paths(uuid, uuid) from public, anon, authenticated;
revoke all on function public.finish_cv_purge(uuid, uuid) from public, anon, authenticated;
revoke all on function public.release_cv_purge(uuid, uuid) from public, anon, authenticated;

grant execute on function public.my_cv_purge_in_progress() to authenticated;
grant execute on function public.check_my_account_deletion() to authenticated;
grant execute on function public.claim_dormant_cv_purge(interval) to service_role;
grant execute on function public.lease_cv_purge() to service_role;
grant execute on function public.cv_purge_paths(uuid, uuid) to service_role;
grant execute on function public.finish_cv_purge(uuid, uuid) to service_role;
grant execute on function public.release_cv_purge(uuid, uuid) to service_role;
