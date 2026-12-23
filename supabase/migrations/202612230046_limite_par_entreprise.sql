-- 046 : une entreprise ne reçoit pas plus de cinq candidatures Spontao par
-- période de sept jours, tous candidats confondus.
--
-- Demande produit du 23/12/2026. Au-delà, le message n'est ni refusé ni
-- perdu : son départ est repoussé au premier créneau libre, l'adresse payée
-- reste utilisable et le lot reste interruptible.
--
-- La décision se prend au départ, dans claim_delivery_job, et non à la
-- validation du lot : seul ce qui est vraiment parti compte. « Même entreprise »
-- veut dire même fiche du registre ou même adresse de destination (un siège
-- commun à plusieurs sociétés).
--
-- Un message repoussé change de jour d'envoi (send_day) et respecte le plafond
-- quotidien de sa personne ce jour-là, sous le même verrou que
-- enforce_daily_send_limit.

create index if not exists search_companies_company_idx
  on public.search_companies (company_id);
create index if not exists delivery_jobs_recipient_idx
  on public.delivery_jobs (lower(recipient_email));

-- Premier moment où l'entreprise de ce travail peut recevoir un message, ou
-- null si elle le peut maintenant. Un envoi incertain compte : il est peut-être
-- arrivé.
create or replace function public.creneau_entreprise(_job_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  with ici as (
    select sc.company_id, lower(j.recipient_email) as destinataire
      from public.delivery_jobs j
      join public.applications a on a.id = j.application_id
      join public.search_companies sc on sc.id = a.search_company_id
     where j.id = _job_id
  ), recus as (
    select coalesce(a.sent_at, a.uncertain_send_at, j.locked_at, j.updated_at) as quand
      from ici
      join public.delivery_jobs j on j.id <> _job_id
      join public.applications a on a.id = j.application_id
      join public.search_companies sc on sc.id = a.search_company_id
     where (sc.company_id = ici.company_id or lower(j.recipient_email) = ici.destinataire)
       and (j.status in ('sent', 'sending') or a.sent_at is not null or a.uncertain_send_at is not null)
  )
  select quand + interval '7 days'
    from recus
   where quand > now() - interval '7 days'
   order by quand desc
  offset 4 limit 1;
$$;

revoke all on function public.creneau_entreprise(uuid) from public, anon, authenticated;

create or replace function public.claim_delivery_job()
returns table(
  job_id uuid, user_id uuid, application_id uuid, batch_id uuid, gmail_address text,
  recipient_email text, subject text, body text, cv_path text, cv_original_name text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  candidat public.delivery_jobs%rowtype;
  claimed_job uuid;
  creneau timestamptz;
  jour date;
  pris integer;
  plafond integer;
begin
  -- Deux passages simultanés pourraient chacun compter quatre envois et en
  -- laisser partir six : une seule prise à la fois, le temps de cet appel.
  perform pg_advisory_xact_lock(hashtextextended('spontao.claim_delivery_job', 0));

  -- Cent reports au plus par passage ; la suite attend le passage suivant.
  for tour in 1..100 loop
    select j.* into candidat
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

    if candidat.id is null then return; end if;

    creneau := public.creneau_entreprise(candidat.id);
    if creneau is null then
      claimed_job := candidat.id;
      exit;
    end if;

    jour := timezone('Europe/Paris', creneau)::date;
    if jour <> candidat.send_day then
      plafond := greatest(public.plafond_envois_du_jour(candidat.user_id), 1);
      loop
        perform pg_advisory_xact_lock(hashtextextended(candidat.user_id::text || jour::text, 0));
        select count(*) into pris
          from public.delivery_jobs j
         where j.user_id = candidat.user_id and j.send_day = jour and j.id <> candidat.id
           and j.status in ('queued', 'sending', 'sent');
        exit when pris < plafond;
        jour := jour + 1;
        creneau := creneau + interval '1 day';
      end loop;
    end if;
    update public.delivery_jobs j
       set scheduled_for = creneau, send_day = jour
     where j.id = candidat.id;
  end loop;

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

revoke all on function public.claim_delivery_job() from public, anon, authenticated;
grant execute on function public.claim_delivery_job() to service_role;
