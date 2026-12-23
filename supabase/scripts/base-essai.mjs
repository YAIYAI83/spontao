// Un PostgreSQL isolé, en mémoire, avec la chaîne réelle des migrations. Seuls
// les morceaux de Supabase absents de PGlite sont simulés : auth, storage,
// Vault, pg_cron et pg_net. Sert à l'essai de restauration et à son test.
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const DOSSIER = new URL('../migrations/', import.meta.url)

const PREAMBULE = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create schema auth; create schema storage; create schema vault;
  create schema cron; create schema net; create schema extensions;
  grant usage on schema public, auth to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  create table auth.users (id uuid primary key, email text, last_sign_in_at timestamptz, created_at timestamptz not null default now());
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('spontaneo.test_uid', true), '')::uuid $$;
  create function auth.role() returns text language sql stable as $$ select 'authenticated' $$;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz not null default now());
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as $$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  create table vault.secrets (id uuid primary key default gen_random_uuid(), name text, secret text, description text);
  create view vault.decrypted_secrets as select id, name, secret as decrypted_secret from vault.secrets;
  create function vault.create_secret(s text, n text default null, d text default null) returns uuid
    language sql as $$ insert into vault.secrets(name, secret, description) values (n, s, d) returning id $$;
  create function extensions.gen_random_bytes(n integer) returns bytea
    language sql as $$ select decode(md5(random()::text) || md5(random()::text), 'hex') $$;
  create table cron.planifiees (nom text, quand text, commande text);
  create function cron.schedule(a text, b text, c text) returns bigint language sql as $$
    insert into cron.planifiees values (a, b, c); select 1::bigint $$;
  create function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds integer default 5000)
    returns bigint language sql as $$ select 1::bigint $$;
`

/** `sauf` : morceaux de noms de migrations à ne pas appliquer. */
export async function baseEssai({ sauf = [] } = {}) {
  const { PGlite } = createRequire(new URL('../../site/package.json', import.meta.url))('@electric-sql/pglite')
  const db = new PGlite()
  await db.exec(PREAMBULE)
  for (const nom of readdirSync(DOSSIER).filter((f) => f.endsWith('.sql')).sort()) {
    if (sauf.some((morceau) => nom.includes(morceau))) continue
    await db.exec(readFileSync(new URL(nom, DOSSIER), 'utf8').replace(/create extension if not exists [^;]*;/g, ''))
  }
  return db
}
