-- Une déconnexion ne doit pas laisser des travaux queued orphelins :
-- claim_delivery_job exige une connexion Gmail encore active. La première
-- phase ferme atomiquement la connexion aux nouveaux lots et refuse tout
-- travail queued/sending. Le jeton reste dans Vault jusqu'à révocation Google ;
-- si celle-ci échoue, le candidat peut réessayer sans recréer une autorisation.

create or replace function public.begin_gmail_disconnect(_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, vault
as $$
declare
  secret_id uuid;
  refresh_token text;
begin
  if _user_id is null then raise exception 'authentication_required'; end if;

  select refresh_token_secret_id into secret_id
    from public.gmail_connections
   where user_id = _user_id
   for update;
  if secret_id is null then return jsonb_build_object('alreadyDisconnected', true); end if;

  if exists (
    select 1 from public.delivery_jobs
     where user_id = _user_id and status in ('queued', 'sending')
  ) then raise exception 'gmail_jobs_active'; end if;

  select decrypted_secret into refresh_token
    from vault.decrypted_secrets where id = secret_id;
  if refresh_token is null then raise exception 'gmail_token_missing'; end if;

  update public.gmail_connections
     set revoked_at = coalesce(revoked_at, now())
   where user_id = _user_id;
  perform public.arreter_auto_send(_user_id, 'gmail_deconnecte');

  return jsonb_build_object('secretId', secret_id, 'refreshToken', refresh_token);
end;
$$;

create or replace function public.finish_gmail_disconnect(_user_id uuid, _secret_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  current_secret uuid;
  disconnected_at timestamptz;
begin
  if _user_id is null or _secret_id is null then
    raise exception 'gmail_connection_changed';
  end if;
  select refresh_token_secret_id, revoked_at into current_secret, disconnected_at
    from public.gmail_connections
   where user_id = _user_id
   for update;
  if current_secret is null then return false; end if;
  if current_secret <> _secret_id or disconnected_at is null then
    raise exception 'gmail_connection_changed';
  end if;
  perform public.forget_gmail_connection(_user_id);
  return true;
end;
$$;

-- Toute nouvelle tâche prend un verrou partagé sur la connexion jusqu'au
-- commit. begin_gmail_disconnect prend le verrou exclusif : un lot approuvé
-- en parallèle est donc soit visible dans son contrôle, soit refusé ici.
create or replace function public.require_gmail_for_queued_job()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'queued' then
    perform 1 from public.gmail_connections
     where user_id = new.user_id and revoked_at is null
     for share;
    if not found then raise exception 'gmail_connection_required'; end if;
  end if;
  return new;
end;
$$;

create trigger delivery_jobs_require_gmail
before insert on public.delivery_jobs
for each row execute function public.require_gmail_for_queued_job();

-- Une reconnexion ne remplace pas le secret encore en attente de révocation.
-- Elle redevient possible dès que finish_gmail_disconnect a supprimé la ligne.
create or replace function public.prevent_reconnect_during_disconnect()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.revoked_at is not null and new.revoked_at is null then
    raise exception 'gmail_disconnect_pending';
  end if;
  return new;
end;
$$;

create trigger gmail_connections_pending_disconnect
before update on public.gmail_connections
for each row execute function public.prevent_reconnect_during_disconnect();

revoke all on function public.begin_gmail_disconnect(uuid) from public, anon, authenticated;
revoke all on function public.finish_gmail_disconnect(uuid, uuid) from public, anon, authenticated;
revoke all on function public.require_gmail_for_queued_job() from public, anon, authenticated;
revoke all on function public.prevent_reconnect_during_disconnect() from public, anon, authenticated;
grant execute on function public.begin_gmail_disconnect(uuid) to service_role;
grant execute on function public.finish_gmail_disconnect(uuid, uuid) to service_role;
