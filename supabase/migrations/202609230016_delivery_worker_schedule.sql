-- Le travailleur d'envoi tourne seul, chaque minute.
--
-- Son secret naît dans Vault, tiré au hasard par la base elle-même : aucun
-- humain ni aucun outil ne le lit ni ne le recopie. La tâche planifiée le lit
-- dans Vault pour appeler la fonction ; la fonction le compare par
-- worker_secret_matches, réservée au rôle serveur. Un appel sans ce secret ne
-- déclenche rien.

create extension if not exists pg_net;
create extension if not exists pg_cron;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'spontaneo_worker_secret') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'spontaneo_worker_secret',
      'Secret du travailleur d''envoi Spontaneo : tiré par la base, jamais affiché'
    );
  end if;
end;
$$;

create or replace function public.worker_secret_matches(_candidate text)
returns boolean
language sql
stable
security definer
set search_path = public, vault
as $$
  select coalesce(
    char_length(_candidate) = 64
      and _candidate = (select decrypted_secret from vault.decrypted_secrets where name = 'spontaneo_worker_secret'),
    false
  );
$$;

revoke all on function public.worker_secret_matches(text) from public;
revoke all on function public.worker_secret_matches(text) from anon, authenticated;
grant execute on function public.worker_secret_matches(text) to service_role;

-- Une minute d'écart au plus entre la validation d'un lot et son premier
-- envoi ; chaque appel ne traite qu'un message. Sans travail en file, l'appel
-- se termine aussitôt.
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
      body := '{}'::jsonb
    );
  $cron$
);
