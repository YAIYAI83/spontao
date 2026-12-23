-- 047 : plusieurs envois par passage du travailleur.
--
-- Jusqu'ici, un passage par minute et un message par passage : 1 440 envois par
-- jour au plus, pour tous les comptes réunis. delivery-worker en traite désormais
-- jusqu'à dix par passage. La base garantit l'espacement d'une même personne ;
-- le reste de claim_delivery_job est celui de 046 (limite par entreprise,
-- report, plafond quotidien).
--
-- À appliquer AVANT le nouveau delivery-worker : sans elle, un lot en retard
-- partirait d'un coup.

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
       -- Une minute au moins entre deux messages d'une même personne : après une
       -- panne, son retard s'écoule un à un, jamais en rafale depuis son Gmail.
       and not exists (
         select 1 from public.delivery_jobs recent
           join public.applications partie on partie.id = recent.application_id
          where recent.user_id = j.user_id and recent.id <> j.id
            and ((recent.status = 'sending' and recent.locked_at > now() - interval '60 seconds')
                 or partie.sent_at > now() - interval '60 seconds')
       )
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

-- Même tâche, même minute, même secret. pg_net coupait l'appel après cinq
-- secondes : un passage de dix messages dure plus longtemps. Le même nom
-- remplace la tâche existante.
select cron.schedule(
  'spontaneo-envoi',
  '* * * * *',
  $cron$
    select net.http_post(
      url := 'https://votreprojetsupabasee.supabase.co/functions/v1/delivery-worker',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-worker-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'spontaneo_worker_secret')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 120000
    );
  $cron$
);
