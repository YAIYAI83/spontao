import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')
const migration = readFileSync(new URL('../migrations/202609300026_delete_cv_via_storage_api.sql', import.meta.url), 'utf8')
const moi = '00000000-0000-4000-8000-000000000001'
const autre = '00000000-0000-4000-8000-000000000002'

test('le compte survit tant que Storage contient un CV, puis s’efface après son retrait', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create schema storage;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      create function storage.foldername(text) returns text[] language sql immutable as $$
        select string_to_array($1, '/')
      $$;
      create table auth.users (id uuid primary key);
      create table storage.objects (bucket_id text, name text);
      create table public.delivery_jobs (user_id uuid, status text, locked_at timestamptz);
      create table public.gmail_connections (user_id uuid);
      create function public.forget_gmail_connection(uuid) returns void language sql as $$ select null::void $$;
    `)
    await db.exec(migration)
    await db.query('select set_config($1, $2, false)', ['request.jwt.claim.sub', moi])
    await db.query('insert into auth.users values ($1), ($2)', [moi, autre])
    await db.query("insert into storage.objects values ('cvs', $1), ('cvs', $2)",
      [`${moi}/cv.pdf`, `${autre}/cv.pdf`])

    const chemins = await db.query('select public.list_my_cv_paths() as paths')
    assert.deepEqual(chemins.rows[0].paths, [`${moi}/cv.pdf`])
    await assert.rejects(db.query('select public.delete_my_account()'), /cv_files_remain/)
    const intact = await db.query('select count(*)::int as n from auth.users where id = $1', [moi])
    assert.equal(intact.rows[0].n, 1)

    // En production, seul Storage.remove() effectue ce retrait physique.
    // Le test PostgreSQL ne représente que l'état final des métadonnées.
    await db.query('delete from storage.objects where bucket_id = $1 and name = $2',
      ['cvs', `${moi}/cv.pdf`])
    const resultat = await db.query('select public.delete_my_account() as result')
    assert.equal(resultat.rows[0].result.compte_supprime, true)
    const comptes = await db.query('select id from auth.users')
    assert.deepEqual(comptes.rows.map((row) => row.id), [autre])
  } finally {
    await db.close()
  }
})

test('un envoi en file interdit l’effacement avant de retirer le CV', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create schema storage;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      create function storage.foldername(text) returns text[] language sql immutable as $$
        select string_to_array($1, '/')
      $$;
      create table auth.users (id uuid primary key);
      create table storage.objects (bucket_id text, name text);
      create table public.delivery_jobs (user_id uuid, status text, locked_at timestamptz);
      create table public.gmail_connections (user_id uuid);
      create function public.forget_gmail_connection(uuid) returns void language sql as $$ select null::void $$;
    `)
    await db.exec(migration)
    await db.query('select set_config($1, $2, false)', ['request.jwt.claim.sub', moi])
    await db.query("insert into public.delivery_jobs values ($1, 'queued', null)", [moi])
    await assert.rejects(db.query('select public.check_my_account_deletion()'), /un lot est en attente/)
    await assert.rejects(db.query('select public.delete_my_account()'), /un lot est en attente/)
    await assert.rejects(db.query("select public.purge_dormant_cvs(interval '1 day')"), /storage_api_required/)
  } finally {
    await db.close()
  }
})
