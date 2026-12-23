import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

// Migration 034 éprouvée dans PostgreSQL (PGlite), sur la chaîne réelle : toutes
// les migrations jusqu'à 034 sont appliquées. Seuls les morceaux de Supabase
// absents de PGlite sont simulés : auth, storage, Vault, pg_cron et pg_net.
//
// Le défaut corrigé : un mensuel actif n'était refusé qu'au dernier appel
// (delete_my_account), après que la page eut déjà révoqué Gmail et effacé les
// CV. check_my_account_deletion, appelé avant tout geste destructeur, doit
// maintenant refuser le premier.
const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')

const dossier = new URL('../migrations/', import.meta.url)
const NOM_034 = '202610020034_suppression_mensuel_actif.sql'
const fichiers = readdirSync(dossier).filter((f) => f.endsWith('.sql') && f <= NOM_034).sort()
const lire = (nom) => readFileSync(new URL(nom, dossier), 'utf8')
  // pgcrypto, Vault, pg_cron et pg_net sont simulés dans le préambule.
  .replace(/create extension if not exists [^;]*;/g, '')

const PREAMBULE = `
  create role anon;
  create role authenticated;
  create role service_role;
  create schema auth;
  create schema storage;
  create schema vault;
  create schema cron;
  create schema net;
  create schema extensions;
  create table auth.users (
    id uuid primary key,
    last_sign_in_at timestamptz,
    created_at timestamptz not null default now()
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('spontaneo.test_uid', true), '')::uuid
  $$;
  create function auth.role() returns text language sql stable as $$ select 'authenticated' $$;
  create table storage.buckets (
    id text primary key, name text, public boolean,
    file_size_limit bigint, allowed_mime_types text[]
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text, name text, owner uuid,
    created_at timestamptz not null default now()
  );
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as $$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
  $$;
  create table vault.secrets (id uuid primary key default gen_random_uuid(), name text, secret text, description text);
  create view vault.decrypted_secrets as select id, name, secret as decrypted_secret from vault.secrets;
  create function vault.create_secret(s text, n text default null, d text default null) returns uuid
    language sql as $$ insert into vault.secrets(name, secret, description) values (n, s, d) returning id $$;
  create function extensions.gen_random_bytes(n integer) returns bytea
    language sql as $$ select decode(md5(random()::text) || md5(random()::text), 'hex') $$;
  create function cron.schedule(a text, b text, c text) returns bigint language sql as $$ select 1::bigint $$;
  create function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}') returns bigint
    language sql as $$ select 1::bigint $$;
`

async function base() {
  const db = new PGlite()
  await db.exec(PREAMBULE)
  for (const nom of fichiers) await db.exec(lire(nom))
  return db
}

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const en = (db, uid) => db.query("select set_config('spontaneo.test_uid', $1, false)", [uid || ''])

async function abonne(db, uid, { statut = 'active', resilie = false } = {}) {
  await db.query('insert into auth.users(id) values ($1)', [uid])
  await db.query(`
    insert into stripe_subscriptions(subscription_id, user_id, customer_id, livemode, status,
                                     cancel_at_period_end, current_period_end)
    values ($1, $2, 'cus_Client1', false, $3, $4, now() + interval '20 days')`,
  [`sub_${uid.slice(-4)}`, uid, statut, resilie])
}

const refusAvecCode = async (promesse, motif) => {
  const erreur = await promesse.then(() => null, (e) => e)
  assert.ok(erreur, 'la suppression aurait dû être refusée')
  assert.match(erreur.message, motif)
  assert.equal(erreur.code, '55006')
}

test('un mensuel actif est refusé au contrôle, avant toute étape destructrice', async () => {
  const db = await base()
  try {
    const uid = id(1)
    await abonne(db, uid)
    // Un CV présent : il ne doit pas être touché par le refus.
    await db.query("insert into storage.objects(bucket_id, name, owner) values ('cvs', $1, $2)", [`${uid}/cv.pdf`, uid])
    await en(db, uid)
    await refusAvecCode(db.query('select public.check_my_account_deletion()'), /abonnement mensuel est encore actif[\s\S]*Réglages/)
    // Même refus par delete_my_account, avant même la vérification des CV.
    await refusAvecCode(db.query('select public.delete_my_account()'), /abonnement mensuel est encore actif/)
    assert.equal((await db.query('select count(*)::int as n from auth.users')).rows[0].n, 1)
    assert.equal((await db.query('select count(*)::int as n from storage.objects')).rows[0].n, 1)
  } finally {
    await db.close()
  }
})

test('tous les statuts encore prélevables refusent ; un statut clos laisse passer', async () => {
  const db = await base()
  try {
    let n = 10
    for (const statut of ['active', 'trialing', 'past_due', 'incomplete', 'unpaid']) {
      const uid = id(n++)
      await abonne(db, uid, { statut })
      await en(db, uid)
      await refusAvecCode(db.query('select public.check_my_account_deletion()'), /abonnement mensuel/)
    }
    for (const statut of ['canceled', 'incomplete_expired']) {
      const uid = id(n++)
      await abonne(db, uid, { statut })
      await en(db, uid)
      assert.equal((await db.query('select public.check_my_account_deletion() as ok')).rows[0].ok, true, statut)
    }
  } finally {
    await db.close()
  }
})

test('la sortie existe : une fois la résiliation demandée, le compte se supprime', async () => {
  const db = await base()
  try {
    const uid = id(30)
    await abonne(db, uid)
    await en(db, uid)
    await refusAvecCode(db.query('select public.check_my_account_deletion()'), /abonnement mensuel/)
    // Ce que le webhook écrit après la résiliation par le portail Stripe.
    await db.query('update stripe_subscriptions set cancel_at_period_end = true where user_id = $1', [uid])
    assert.equal((await db.query('select public.check_my_account_deletion() as ok')).rows[0].ok, true)
    const r = (await db.query('select public.delete_my_account() as r')).rows[0].r
    assert.equal(r.compte_supprime, true)
    assert.equal((await db.query('select count(*)::int as n from auth.users')).rows[0].n, 0)
    assert.equal((await db.query('select count(*)::int as n from stripe_subscriptions')).rows[0].n, 0)
  } finally {
    await db.close()
  }
})

test('le déclencheur de dernier recours lit la même condition', async () => {
  const db = await base()
  try {
    const uid = id(40)
    await abonne(db, uid)
    // Suppression par un autre chemin que la page : toujours refusée.
    await refusAvecCode(db.query('delete from auth.users where id = $1', [uid]), /résilie-le/)
    await db.query('update stripe_subscriptions set cancel_at_period_end = true where user_id = $1', [uid])
    await db.query('delete from auth.users where id = $1', [uid])
    assert.equal((await db.query('select count(*)::int as n from auth.users')).rows[0].n, 0)
  } finally {
    await db.close()
  }
})

test('un compte sans abonnement garde les refus existants, dans le même ordre', async () => {
  const db = await base()
  try {
    const uid = id(50)
    await db.query('insert into auth.users(id) values ($1)', [uid])
    await en(db, uid)
    assert.equal((await db.query('select public.check_my_account_deletion() as ok')).rows[0].ok, true)
    await en(db, null)
    const anonyme = await db.query('select public.check_my_account_deletion()').then(() => null, (e) => e)
    assert.equal(anonyme?.code, '28000')
  } finally {
    await db.close()
  }
})
