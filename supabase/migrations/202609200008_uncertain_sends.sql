-- Sortie de l'état d'envoi incertain.
--
-- Le défaut réparé ici. `claim_delivery_job` met le travail à `sending`, puis le
-- worker appelle Gmail. Si le worker meurt entre les deux, le travail reste
-- `sending` pour toujours, et c'est voulu : le remettre en file risquerait
-- d'envoyer deux fois la même candidature à la même entreprise. Sauf que rien
-- n'en sortait ensuite :
--   — `claim_delivery_job` ne reprend que `queued` ;
--   — `interrupt_send_batch` n'annule que `queued` ;
--   — `resume_applications` exige `cancelled` ou `failed` ;
--   — `complete_delivery_job` ne conclut le lot que si plus aucun travail n'est
--     `queued` ou `sending` : un seul travail figé gelait donc le lot entier ;
--   — le plafond quotidien compte `sending` : le créneau du jour était perdu ;
--   — `delete_my_account` refuse tant qu'un envoi est `sending`, en conseillant
--     d'interrompre le lot. Or interrompre ne déverrouille pas ce travail. Le
--     droit à l'effacement était donc bloqué en boucle par ce seul état.
--
-- Pourquoi la base ne peut pas décider seule. La portée accordée est
-- `gmail.send` uniquement, et le produit ne lit jamais la boîte Gmail. Personne
-- ici ne peut donc vérifier si le message est parti. Deux autorités le peuvent,
-- et ce sont les deux seules portes ouvertes ci-dessous :
--
--   1. le journal du worker, quand Gmail avait confirmé l'envoi et renvoyé un
--      identifiant mais que l'écriture en base a échoué juste après. Le worker
--      répond alors `delivery_reconciliation_required` avec l'identifiant du
--      travail, et l'identifiant Gmail est dans ses traces. C'est une preuve,
--      pas une supposition : `record_confirmed_send` l'inscrit, réservée au rôle
--      serveur ;
--
--   2. la personne elle-même, qui ouvre ses messages envoyés dans son propre
--      Gmail. Ce n'est pas une lecture de boîte par le produit : c'est elle qui
--      regarde, chez elle. `resolve_uncertain_send` enregistre ce qu'elle a vu.
--
-- Le compromis assumé. Si elle déclare n'avoir rien trouvé alors que le message
-- était bien parti, un second envoi devient possible — après une nouvelle
-- approbation explicite, jamais automatiquement. C'est pourquoi
-- `applications.uncertain_send_at` reste inscrit même après la reprise : au
-- moment de réapprouver, l'écran doit pouvoir le redire.

alter table public.delivery_jobs
  add column if not exists reconciled_at timestamptz,
  add column if not exists reconciliation text;

alter table public.delivery_jobs
  drop constraint if exists delivery_jobs_reconciliation_known;

-- Trois origines possibles, et aucune autre. La distinction compte : un envoi
-- prouvé par Gmail et un envoi déclaré de mémoire ne valent pas la même chose,
-- et l'écran ne doit pas les présenter de la même façon.
alter table public.delivery_jobs
  add constraint delivery_jobs_reconciliation_known check (
    reconciliation is null or reconciliation in (
      'operator_confirmed',
      'candidate_found',
      'candidate_not_found'
    )
  );

comment on column public.delivery_jobs.reconciliation is
  'Comment un envoi incertain a été tranché : operator_confirmed (identifiant Gmail retrouvé dans les traces du worker), candidate_found ou candidate_not_found (la personne a regardé ses messages envoyés). Nul tant que le travail a suivi son cours normal.';

-- Marque durable, volontairement non effacée par `resume_applications` : elle
-- survit à la reprise parce que c'est au moment de réapprouver qu'elle sert.
alter table public.applications
  add column if not exists uncertain_send_at timestamptz;

comment on column public.applications.uncertain_send_at is
  'Horodatage du moment où la personne a déclaré ne pas avoir retrouvé cet envoi. Un renvoi reste possible, mais l''écran doit prévenir que l''entreprise pourrait recevoir deux fois le message.';

-- ────────────────────────────────────────────────────────────────────────────
-- 1. La preuve : Gmail avait confirmé, l'écriture en base avait échoué.
-- ────────────────────────────────────────────────────────────────────────────

create or replace function public.record_confirmed_send(
  _job_id uuid,
  _gmail_message_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  job_row public.delivery_jobs%rowtype;
  current_batch uuid;
begin
  if _gmail_message_id is null or char_length(btrim(_gmail_message_id)) < 1 then
    raise exception 'gmail_message_id_required';
  end if;

  select * into job_row from public.delivery_jobs
   where id = _job_id and status = 'sending' for update;
  if job_row.id is null then raise exception 'delivery_job_not_sending'; end if;

  update public.delivery_jobs
     set status = 'sent', locked_at = null, last_error = null,
         reconciled_at = now(), reconciliation = 'operator_confirmed'
   where id = _job_id;

  -- `locked_at` est l'instant où le worker a réclamé le travail, donc le plus
  -- proche du départ réel du message. `now()` daterait l'envoi du jour où
  -- quelqu'un a lu les traces.
  update public.applications
     set status = 'sent',
         sent_at = coalesce(job_row.locked_at, now()),
         gmail_message_id = _gmail_message_id,
         last_error = null
   where id = job_row.application_id;

  select batch_id into current_batch
    from public.batch_items where application_id = job_row.application_id;
  if current_batch is not null and not exists (
    select 1 from public.batch_items item
    join public.delivery_jobs job on job.application_id = item.application_id
    where item.batch_id = current_batch and job.status in ('queued', 'sending')
  ) then
    update public.send_batches set status = 'completed'
     where id = current_batch and status <> 'interrupted';
  end if;
end;
$$;

comment on function public.record_confirmed_send(uuid, text) is
  'Inscrit un envoi que Gmail avait confirmé alors que l''écriture en base avait échoué. Exige l''identifiant du message : réservée au rôle serveur, jamais au navigateur.';

-- ────────────────────────────────────────────────────────────────────────────
-- 2. Le témoignage : la personne a ouvert ses messages envoyés.
-- ────────────────────────────────────────────────────────────────────────────

create or replace function public.resolve_uncertain_send(
  _job_id uuid,
  _found_in_sent boolean,
  _stuck_for interval
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
  job_row public.delivery_jobs%rowtype;
  current_batch public.send_batches%rowtype;
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;
  if _found_in_sent is null then raise exception 'resolution_required'; end if;

  -- Aucune valeur par défaut, et un plancher. Un envoi Gmail se joue en
  -- secondes ; un quart d'heure dépasse toute tentative légitime, reprises
  -- réseau comprises. Sans ce plancher, on pourrait trancher le sort d'un
  -- travail qu'un worker est en train de mener à bien.
  if _stuck_for is null or _stuck_for < interval '15 minutes' then
    raise exception 'stuck_delay_too_short';
  end if;

  select * into job_row from public.delivery_jobs
   where id = _job_id
     and user_id = requesting_user
     and status = 'sending'
   for update;
  if job_row.id is null then raise exception 'delivery_job_not_uncertain'; end if;

  if job_row.locked_at is null or job_row.locked_at > now() - _stuck_for then
    raise exception 'delivery_job_still_recent';
  end if;

  select batch.* into current_batch
    from public.send_batches batch
    join public.batch_items item on item.batch_id = batch.id
   where item.application_id = job_row.application_id
   for update of batch;

  if _found_in_sent then
    -- Le message est parti. Le crédit a donc servi : aucun remboursement.
    update public.delivery_jobs
       set status = 'sent', locked_at = null, last_error = null,
           reconciled_at = now(), reconciliation = 'candidate_found'
     where id = _job_id;

    -- `gmail_message_id` reste nul : nous n'avons jamais reçu d'accusé. Ne
    -- jamais fabriquer un identifiant pour faire joli dans l'export.
    update public.applications
       set status = 'sent',
           sent_at = coalesce(job_row.locked_at, now()),
           last_error = null
     where id = job_row.application_id;
  else
    update public.delivery_jobs
       set status = 'failed', locked_at = null,
           last_error = 'envoi_incertain_non_retrouve',
           credit_refunded_at = coalesce(credit_refunded_at, now()),
           reconciled_at = now(), reconciliation = 'candidate_not_found'
     where id = _job_id;

    update public.applications
       set status = 'failed',
           last_error = 'envoi_incertain_non_retrouve',
           uncertain_send_at = now()
     where id = job_row.application_id;

    -- Le crédit revient, sinon la reprise offrirait un envoi sur un crédit
    -- consommé — c'est exactement la condition que `resume_applications` exige.
    if job_row.credit_refunded_at is null and current_batch.pack_entitlement_id is not null then
      update public.pack_entitlements
         set credits_used = greatest(0, credits_used - 1)
       where id = current_batch.pack_entitlement_id;
    end if;
  end if;

  -- Sans cette reprise du décompte, le lot resterait `sending` indéfiniment :
  -- c'est ce travail figé qui empêchait sa conclusion.
  if current_batch.id is not null and not exists (
    select 1 from public.batch_items item
    join public.delivery_jobs job on job.application_id = item.application_id
    where item.batch_id = current_batch.id and job.status in ('queued', 'sending')
  ) then
    update public.send_batches set status = 'completed'
     where id = current_batch.id and status <> 'interrupted';
  end if;

  return case when _found_in_sent then 'sent' else 'failed' end;
end;
$$;

comment on function public.resolve_uncertain_send(uuid, boolean, interval) is
  'Tranche un envoi resté incertain à partir de ce que la personne a vu dans ses propres messages envoyés. Refuse avant un quart d''heure de blocage. Retrouvé : envoi acté sans accusé Gmail et sans remboursement. Non retrouvé : échec, crédit rendu, candidature reprenable et marquée.';

revoke all on function public.record_confirmed_send(uuid, text) from public;
revoke all on function public.resolve_uncertain_send(uuid, boolean, interval) from public;

grant execute on function public.record_confirmed_send(uuid, text) to service_role;
grant execute on function public.resolve_uncertain_send(uuid, boolean, interval) to authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 3. Le refus de suppression ne doit plus conseiller une manœuvre inopérante.
-- ────────────────────────────────────────────────────────────────────────────
-- L'ancien message disait « interrompre le lot avant de supprimer le compte ».
-- Pour un travail figé, interrompre ne change rien : la personne refaisait le
-- geste et se voyait opposer le même refus, sans issue. Le nouveau message
-- distingue l'envoi réellement en vol de l'envoi figé, et nomme la sortie.

create or replace function public.delete_my_account()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  envois_en_cours integer;
  envois_figes integer;
  cv_supprimes integer := 0;
  gmail_oublie boolean := false;
begin
  if uid is null then
    raise exception 'suppression impossible sans compte connecté' using errcode = '28000';
  end if;

  -- Un seul compte à la fois sur cette opération : elle touche Vault, le
  -- stockage et auth.users, et elle n'est pas rejouable à moitié.
  perform pg_advisory_xact_lock(hashtextextended('delete_account:' || uid::text, 0));

  select count(*) into envois_en_cours
    from public.delivery_jobs
   where user_id = uid
     and status = 'sending';

  select count(*) into envois_figes
    from public.delivery_jobs
   where user_id = uid
     and status = 'sending'
     and locked_at < now() - interval '15 minutes';

  if envois_figes > 0 then
    raise exception
      'un envoi est resté incertain : indiquer dans « Mes données » si tu l''as retrouvé dans tes messages envoyés, puis relancer la suppression'
      using errcode = '55006';
  end if;

  if envois_en_cours > 0 then
    raise exception
      'un envoi est en cours : attendre sa fin ou interrompre le lot avant de supprimer le compte'
      using errcode = '55006';
  end if;

  -- 1. Vault d'abord. Après la suppression du compte, gmail_connections aura
  --    cascadé et refresh_token_secret_id sera introuvable.
  if exists (select 1 from public.gmail_connections where user_id = uid) then
    perform public.forget_gmail_connection(uid);
    gmail_oublie := true;
  end if;

  -- 2. Le fichier CV. storage.objects ne cascade pas depuis auth.users.
  with efface as (
    delete from storage.objects
     where bucket_id = 'cvs'
       and (storage.foldername(name))[1] = uid::text
    returning 1
  )
  select count(*) into cv_supprimes from efface;

  -- 3. Le compte. Tout le schéma public cascade depuis auth.users.
  delete from auth.users where id = uid;

  return jsonb_build_object(
    'compte_supprime', true,
    'fichiers_cv_supprimes', cv_supprimes,
    'connexion_gmail_oubliee', gmail_oublie,
    'supprime_le', now()
  );
end;
$$;

comment on function public.delete_my_account() is
  'Effacement : oublie la connexion Gmail (donc le secret Vault) AVANT de supprimer le compte, sinon l''identifiant du secret est perdu par cascade et le jeton reste dans Vault. Refuse si un envoi est en cours, et renvoie vers la résolution si un envoi est resté incertain.';

revoke all on function public.delete_my_account() from public;
grant execute on function public.delete_my_account() to authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 4. La purge du CV ne doit pas être bloquable indéfiniment.
-- ────────────────────────────────────────────────────────────────────────────
-- Dernière conséquence du même travail figé, et la plus gênante :
-- `purge_dormant_cvs` épargne tout compte ayant un travail `queued` ou
-- `sending`, parce qu'un envoi en vol a besoin du fichier en pièce jointe. Un
-- travail figé n'étant jamais ni `sent` ni `failed`, le CV devenait
-- inpurgeable — pour toujours. Sur un compte actif, la personne peut
-- désormais trancher. Sur un compte abandonné, personne ne le fera jamais : la
-- limitation de conservation serait alors impossible à respecter, et c'est une
-- obligation, pas une préférence.
--
-- Un verrou vieux d'un jour n'est plus un envoi en vol. La borne est
-- volontairement large : cette purge raisonne sur des mois, attendre un jour ne
-- coûte rien, et l'erreur inverse — effacer le CV sous un envoi réellement en
-- cours — ferait échouer l'envoi.

create or replace function public.purge_dormant_cvs(_cv_retention interval)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer := 0;
  compte record;
begin
  if _cv_retention is null then
    raise exception 'durée de conservation du CV non fournie';
  end if;

  for compte in
    select distinct p.user_id
      from public.candidate_profiles p
     where p.updated_at < now() - _cv_retention
       and not exists (
         select 1 from public.pack_entitlements e
          where e.user_id = p.user_id
            and e.expires_at > now()
            and e.credits_used < e.credits_total
       )
       and not exists (
         select 1 from public.delivery_jobs j
          where j.user_id = p.user_id
            and j.status in ('queued', 'sending')
            -- Un travail figé depuis plus d'un jour ne protège plus rien.
            and (
              j.status = 'queued'
              or j.locked_at is null
              or j.locked_at > now() - interval '1 day'
            )
       )
  loop
    with efface as (
      delete from storage.objects
       where bucket_id = 'cvs'
         and (storage.foldername(name))[1] = compte.user_id::text
      returning 1
    )
    select n + count(*) into n from efface;
  end loop;

  return n;
end;
$$;

comment on function public.purge_dormant_cvs(interval) is
  'Efface le CV des comptes dormants au-delà de la durée fournie, en épargnant un pack encore utilisable et un envoi réellement en cours. Un travail figé depuis plus d''un jour ne bloque pas la purge : sur un compte abandonné, personne ne viendrait le débloquer.';

revoke all on function public.purge_dormant_cvs(interval) from public;
grant execute on function public.purge_dormant_cvs(interval) to service_role;
