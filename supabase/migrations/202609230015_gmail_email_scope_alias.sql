-- Google renvoie la portée d'identité « email » aussi sous son nom long
-- (https://www.googleapis.com/auth/userinfo.email). Observé le 23/09/2026 au
-- premier vrai consentement : la connexion Gmail était refusée à tort.
-- C'est la même permission d'identité, pas un accès de plus : la liste reste
-- fermée, gmail.send reste exigé, toute portée de lecture reste refusée.

alter table public.gmail_connections
  drop constraint gmail_connections_scopes_allowed,
  add constraint gmail_connections_scopes_allowed check (
    granted_scopes <@ array[
      'openid',
      'email',
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/gmail.send'
    ]::text[]
  );

create or replace function public.store_gmail_connection(
  _user_id uuid,
  _gmail_address text,
  _refresh_token text,
  _granted_scopes text[]
)
returns void
language plpgsql
security definer
set search_path = public, vault
as $$
declare
  old_secret_id uuid;
  new_secret_id uuid;
begin
  if _gmail_address <> lower(_gmail_address)
     or _gmail_address !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     or char_length(_refresh_token) < 20 then
    raise exception 'gmail_connection_invalid';
  end if;

  if not (_granted_scopes @> array['https://www.googleapis.com/auth/gmail.send']::text[])
     or not (_granted_scopes <@ array[
       'openid', 'email', 'https://www.googleapis.com/auth/userinfo.email',
       'https://www.googleapis.com/auth/gmail.send'
     ]::text[]) then
    raise exception 'gmail_scopes_invalid';
  end if;

  select refresh_token_secret_id into old_secret_id
    from public.gmail_connections
   where user_id = _user_id
   for update;

  select vault.create_secret(
    _refresh_token,
    'gmail-refresh-' || _user_id::text || '-' || gen_random_uuid()::text,
    'Jeton de renouvellement Gmail Spontaneo'
  ) into new_secret_id;

  insert into public.gmail_connections(
    user_id, gmail_address, refresh_token_secret_id, granted_scopes,
    connected_at, revoked_at
  ) values (
    _user_id, lower(_gmail_address), new_secret_id, _granted_scopes,
    now(), null
  )
  on conflict (user_id) do update set
    gmail_address = excluded.gmail_address,
    refresh_token_secret_id = excluded.refresh_token_secret_id,
    granted_scopes = excluded.granted_scopes,
    connected_at = now(),
    revoked_at = null;

  if old_secret_id is not null then
    delete from vault.secrets where id = old_secret_id;
  end if;
end;
$$;

-- « create or replace » garde les droits : réservée au rôle serveur.
