import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')
const migration = readFileSync(new URL('../migrations/202609300027_safe_cv_retention.sql', import.meta.url), 'utf8')
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

async function preparerBase() {
  const db = new PGlite()
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema storage;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create function auth.role() returns text language sql stable as $$
      select current_setting('request.jwt.claim.role', true)
    $$;
    create function storage.foldername(text) returns text[] language sql immutable as $$
      select string_to_array($1, '/')
    $$;
    create table auth.users (id uuid primary key, last_sign_in_at timestamptz);
    create table storage.objects (bucket_id text, name text);
    create table public.candidate_profiles (
      id uuid primary key, user_id uuid references auth.users(id), cv_path text,
      cv_original_name text, updated_at timestamptz
    );
    create table public.searches (
      id uuid primary key, candidate_profile_id uuid, user_id uuid,
      updated_at timestamptz default now()
    );
    create table public.search_companies (id uuid primary key, search_id uuid);
    create table public.applications (
      id uuid primary key, user_id uuid, search_company_id uuid,
      updated_at timestamptz default now()
    );
    create table public.delivery_jobs (
      id uuid primary key, user_id uuid, application_id uuid, status text,
      locked_at timestamptz
    );
    create table public.pack_entitlements (
      user_id uuid, expires_at timestamptz, credits_used integer, credits_total integer
    );
    create table public.stripe_checkout_intents (
      user_id uuid, paid_at timestamptz, closed_at timestamptz
    );
    create table public.send_batches (user_id uuid, status text);
    create table public.auto_send_settings (user_id uuid, actif boolean, vu_le timestamptz);
  `)
  await db.exec(migration)
  return db
}

test('un dossier récent protège tous les CV du compte ; seul un compte entièrement dormant est revendiqué', async () => {
  const db = await preparerBase()
  try {
    await db.query('insert into auth.users(id) values ($1), ($2), ($3)', [id(1), id(2), id(3)])
    await db.query(`
      insert into candidate_profiles values
        ($1, $2, $3, 'ancien.pdf', now() - interval '500 days'),
        ($4, $2, $5, 'récent.pdf', now() - interval '2 days'),
        ($6, $7, $8, 'dormant.pdf', now() - interval '500 days'),
        ($9, $10, $11, 'pack.pdf', now() - interval '500 days')
    `, [id(11), id(1), `${id(1)}/ancien.pdf`, id(12), `${id(1)}/recent.pdf`,
      id(13), id(2), `${id(2)}/cv.pdf`, id(14), id(3), `${id(3)}/cv.pdf`])
    await db.query(`insert into pack_entitlements values ($1, now() + interval '20 days', 0, 10)`, [id(3)])
    await db.query("insert into storage.objects values ('cvs', $1), ('cvs', $2), ('cvs', $3)",
      [`${id(1)}/ancien.pdf`, `${id(1)}/recent.pdf`, `${id(2)}/cv.pdf`])

    const claim = await db.query("select public.claim_dormant_cv_purge(interval '12 months') as uid")
    assert.equal(claim.rows[0].uid, id(2))
    const bail = await db.query('select * from public.lease_cv_purge()')
    assert.equal(bail.rows[0].user_id, id(2))
    const args = [id(2), bail.rows[0].lease_token]
    const chemins = await db.query('select public.cv_purge_paths($1, $2) as paths', args)
    assert.deepEqual(chemins.rows[0].paths, [`${id(2)}/cv.pdf`])

    await assert.rejects(db.query('select public.finish_cv_purge($1, $2)', args), /cv_files_remain/)
    await assert.rejects(db.query('update candidate_profiles set cv_path = $2 where id = $1',
      [id(13), `${id(2)}/nouveau.pdf`]), /cv_purge_in_progress/)
    await db.query('select set_config($1, $2, false)', ['request.jwt.claim.sub', id(2)])
    const actif = await db.query('select public.my_cv_purge_in_progress() as actif')
    assert.equal(actif.rows[0].actif, true)
    await assert.rejects(db.query('select public.check_my_account_deletion()'), /suppression automatique du CV/)

    // L'API Storage est remplacée ici par son effet sur les métadonnées.
    await db.query('delete from storage.objects where bucket_id = $1 and name = $2',
      ['cvs', `${id(2)}/cv.pdf`])
    await db.query('select set_config($1, $2, false)', ['request.jwt.claim.role', 'service_role'])
    const fin = await db.query('select public.finish_cv_purge($1, $2) as n', args)
    assert.equal(fin.rows[0].n, 1)
    const apres = await db.query('select cv_path, cv_original_name from candidate_profiles where id = $1', [id(13)])
    assert.deepEqual(apres.rows[0], { cv_path: '', cv_original_name: '' })
    const recentes = await db.query('select cv_path from candidate_profiles where user_id = $1 order by id', [id(1)])
    assert.deepEqual(recentes.rows.map((r) => r.cv_path), [`${id(1)}/ancien.pdf`, `${id(1)}/recent.pdf`])
  } finally {
    await db.close()
  }
})

test('une revendication bloque nouvel envoi et nouveau pass ; un bail expiré se reprend', async () => {
  const db = await preparerBase()
  try {
    await db.query('insert into auth.users(id) values ($1)', [id(1)])
    await db.query("insert into candidate_profiles values ($1, $2, $3, 'cv.pdf', now() - interval '500 days')",
      [id(11), id(1), `${id(1)}/cv.pdf`])
    await db.query("insert into storage.objects values ('cvs', $1)", [`${id(1)}/cv.pdf`])
    await db.query('insert into searches(id, candidate_profile_id, user_id, updated_at) values ($1, $2, $3, now() - interval \'500 days\')', [id(12), id(11), id(1)])
    await db.query('insert into search_companies values ($1, $2)', [id(13), id(12)])
    await db.query('insert into applications(id, user_id, search_company_id, updated_at) values ($1, $2, $3, now() - interval \'500 days\')', [id(14), id(1), id(13)])

    const claim = await db.query("select public.claim_dormant_cv_purge(interval '12 months') as uid")
    assert.equal(claim.rows[0].uid, id(1))
    await assert.rejects(db.query("insert into delivery_jobs values ($1, $2, $3, 'queued', null)",
      [id(15), id(1), id(14)]), /cv_required/)
    await assert.rejects(db.query("insert into pack_entitlements values ($1, now() + interval '10 days', 0, 10)",
      [id(1)]), /cv_purge_in_progress/)
    await assert.rejects(db.query("insert into stripe_checkout_intents values ($1, null, null)",
      [id(1)]), /cv_purge_in_progress/)

    const bail1 = await db.query('select * from public.lease_cv_purge()')
    await db.query("update cv_purge_claims set lease_until = now() - interval '1 second' where user_id = $1", [id(1)])
    const bail2 = await db.query('select * from public.lease_cv_purge()')
    assert.notEqual(bail1.rows[0].lease_token, bail2.rows[0].lease_token)
    await assert.rejects(db.query('select public.cv_purge_paths($1, $2)',
      [id(1), bail1.rows[0].lease_token]), /cv_purge_lease_invalid/)
    const release = await db.query('select public.release_cv_purge($1, $2) as released',
      [id(1), bail2.rows[0].lease_token])
    assert.equal(release.rows[0].released, true)
  } finally {
    await db.close()
  }
})

test('la politique Storage refuse un dépôt utilisateur pendant une purge', async () => {
  const db = await preparerBase()
  try {
    await db.exec(`
      alter table storage.objects enable row level security;
      create policy cvs_insert_own on storage.objects for insert to authenticated
        with check (bucket_id = 'cvs' and (storage.foldername(name))[1] = auth.uid()::text);
      grant usage on schema public, auth, storage to authenticated;
      grant insert on storage.objects to authenticated;
    `)
    await db.query('insert into auth.users(id) values ($1), ($2)', [id(1), id(2)])
    await db.query("insert into candidate_profiles values ($1, $2, $3, 'cv.pdf', now() - interval '500 days')",
      [id(11), id(1), `${id(1)}/cv.pdf`])
    await db.query("select public.claim_dormant_cv_purge(interval '12 months')")

    await db.exec('set role authenticated')
    await db.query('select set_config($1, $2, false)', ['request.jwt.claim.sub', id(1)])
    await assert.rejects(db.query("insert into storage.objects values ('cvs', $1)",
      [`${id(1)}/nouveau.pdf`]), /row-level security/)
    await db.query('select set_config($1, $2, false)', ['request.jwt.claim.sub', id(2)])
    await db.query("insert into storage.objects values ('cvs', $1)", [`${id(2)}/cv.pdf`])
    await db.exec('reset role')
  } finally {
    await db.close()
  }
})

test('une connexion, une recherche ou un brouillon récent protègent un CV inchangé', async () => {
  const db = await preparerBase()
  try {
    await db.query(`
      insert into auth.users(id, last_sign_in_at) values
        ($1, now() - interval '2 days'), ($2, null), ($3, null)
    `, [id(1), id(2), id(3)])
    await db.query(`
      insert into candidate_profiles values
        ($1, $2, $3, 'cv.pdf', now() - interval '500 days'),
        ($4, $5, $6, 'cv.pdf', now() - interval '500 days'),
        ($7, $8, $9, 'cv.pdf', now() - interval '500 days')
    `, [id(11), id(1), `${id(1)}/cv.pdf`, id(12), id(2), `${id(2)}/cv.pdf`,
      id(13), id(3), `${id(3)}/cv.pdf`])
    await db.query('insert into searches(id, candidate_profile_id, user_id) values ($1, $2, $3)',
      [id(21), id(12), id(2)])
    await db.query('insert into applications(id, user_id, search_company_id) values ($1, $2, $3)',
      [id(22), id(3), id(23)])
    const claim = await db.query("select public.claim_dormant_cv_purge(interval '12 months') as uid")
    assert.equal(claim.rows[0].uid, null)
  } finally {
    await db.close()
  }
})
