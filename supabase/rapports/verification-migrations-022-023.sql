-- Lecture seule dans l'éditeur SQL privé du projet Supabase.
-- Aucune donnée nominative n'est renvoyée. Ce rapport vérifie la présence et
-- les droits, pas le comportement réel : jouer séparément les scénarios du
-- plan public avec un compte de test autorisé.

with attendues(signature) as (
  values
    ('public.interrupt_send_batch(uuid)'),
    ('public.begin_gmail_disconnect(uuid)'),
    ('public.finish_gmail_disconnect(uuid,uuid)'),
    ('public.require_gmail_for_queued_job()'),
    ('public.prevent_reconnect_during_disconnect()')
)
select signature,
       to_regprocedure(signature) is not null as presente,
       coalesce(p.prosecdef, false) as security_definer,
       case when p.oid is null then null
            else has_function_privilege('anon', p.oid, 'EXECUTE') end as anon_peut_executer,
       case when p.oid is null then null
            else has_function_privilege('authenticated', p.oid, 'EXECUTE') end as candidat_peut_executer,
       case when p.oid is null then null
            else has_function_privilege('service_role', p.oid, 'EXECUTE') end as serveur_peut_executer
from attendues
left join pg_proc p on p.oid = to_regprocedure(signature)
order by signature;

select t.tgname as declencheur,
       t.tgrelid::regclass::text as table_cible,
       t.tgenabled = 'O' as actif
from pg_trigger t
where not t.tgisinternal
  and t.tgname in (
    'delivery_jobs_require_gmail',
    'gmail_connections_pending_disconnect'
  )
order by t.tgname;

select count(*) as travaux_en_file_sans_gmail_actif
from public.delivery_jobs j
left join public.gmail_connections g on g.user_id = j.user_id
where j.status = 'queued'
  and (g.user_id is null or g.revoked_at is not null);
