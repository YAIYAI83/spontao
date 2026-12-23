-- Lecture seule avant ET après la migration 025, dans l'éditeur SQL privé.
-- Aucun identifiant, adresse ou texte de candidature n'est renvoyé.
-- Avant : travaux_actifs doit être 0. Après : les trois preuves doivent être vraies.

select count(*) filter (where status = 'queued') as travaux_en_file,
       count(*) filter (where status = 'sending') as travaux_en_cours,
       count(*) filter (where status in ('queued', 'sending')) as travaux_actifs
from public.delivery_jobs;

select exists (
         select 1 from pg_attribute
         where attrelid = 'public.delivery_jobs'::regclass
           and attname = 'recipient_email' and not attisdropped
       ) as colonne_destinataire,
       exists (
         select 1 from pg_constraint
         where conrelid = 'public.delivery_jobs'::regclass
           and conname = 'delivery_jobs_active_recipient' and convalidated
       ) as contrainte_active,
       exists (
         select 1 from pg_trigger
         where tgrelid = 'public.delivery_jobs'::regclass
           and tgname = 'delivery_jobs_snapshot_recipient' and tgenabled = 'O'
       ) as capture_active,
       exists (
         select 1 from pg_trigger
         where tgrelid = 'public.delivery_jobs'::regclass
           and tgname = 'delivery_jobs_keep_recipient' and tgenabled = 'O'
       ) as verrou_active,
       coalesce(position('job.recipient_email' in pg_get_functiondef(
         to_regprocedure('public.claim_delivery_job()')
       )) > 0, false) as travailleur_lit_copie;
