-- Purges planifiées, aux durées arrêtées le 22 décembre 2026 : douze mois sans
-- activité pour un CV, quatre-vingt-dix jours pour les codes d'erreur d'envoi.
-- Les états OAuth expirés (quinze minutes au plus) partent chaque heure.
--
-- Déployer cv-purge-worker AVANT cette migration : la tâche l'appelle. Un CV
-- n'est jamais effacé ici en SQL (les octets resteraient dans Storage, voir
-- 026) : la base ne fait qu'appeler le travailleur, un compte à la fois, toutes
-- les dix minutes entre 3 h et 4 h UTC.
--
-- cron.schedule sous un même nom remplace la tâche : rejouer ne double rien.
do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is null or to_regnamespace('net') is null then
    raise notice 'pg_cron ou pg_net absent : purges non planifiées';
    return;
  end if;
  if not exists (select 1 from vault.secrets where name = 'spontaneo_worker_secret') then
    raise exception 'secret_travailleur_absent : appliquer 016 d''abord';
  end if;

  perform cron.schedule('spontao-purge-oauth', '17 * * * *', $cron$
    select public.purge_expired_oauth_states();
  $cron$);

  perform cron.schedule('spontao-purge-journaux', '41 2 * * *', $cron$
    select public.scrub_delivery_errors(interval '90 days');
  $cron$);

  perform cron.schedule('spontao-purge-cv', '*/10 3 * * *', $cron$
    select net.http_post(
      url := 'https://votreprojetsupabasee.supabase.co/functions/v1/cv-purge-worker',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-worker-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'spontaneo_worker_secret')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 60000
    );
  $cron$);
end;
$$;
