import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { PREUVES_CONNUES } from '../functions/_shared/adresse-entreprise.mjs'
import { PREUVES_DU_CACHE } from '../functions/_shared/cascade-adresses.mjs'

// Migration 035 éprouvée dans PostgreSQL (PGlite) : le cache des adresses
// accepte la preuve par l'adresse postale, et rien d'autre de nouveau. Puis la
// concordance entre ce que la production peut allumer (ADRESSES_PREUVES), ce
// que la cascade écrit et ce que la base accepte : une preuve allumée mais
// inconnue du cache s'écrirait null, ou ferait échouer l'écriture.
const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')

const DOSSIER = new URL('../migrations/', import.meta.url)
const lire = (nom) => readFileSync(new URL(nom, DOSSIER), 'utf8')
const migration = lire('202610020035_preuve_adresse_postale.sql')

// Le strict nécessaire pour appliquer 013 puis 031 (cf. adresses-v2-smtp.pg.test.mjs).
async function preparerBase() {
  const db = new PGlite()
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key);
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
    create type public.company_decision as enum ('pending', 'kept', 'removed');
    create type public.contact_status as enum ('unverified', 'verified', 'risky', 'invalid', 'published');
    create table public.searches (id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade);
    create table public.search_companies (
      id uuid primary key,
      search_id uuid not null references public.searches(id) on delete cascade,
      company_id uuid,
      decision public.company_decision not null default 'pending',
      rank integer not null,
      portail_url text,
      sans_adresse_le timestamptz
    );
    create table public.contacts (
      id uuid primary key default gen_random_uuid(),
      search_company_id uuid not null unique references public.search_companies(id) on delete cascade,
      email text not null,
      verification_status public.contact_status not null default 'unverified',
      debite_le timestamptz
    );
    create table public.pack_entitlements (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references auth.users(id) on delete cascade,
      credits_total integer not null,
      credits_used integer not null default 0,
      starts_at timestamptz not null default now() - interval '1 day',
      expires_at timestamptz not null
    );
  `)
  await db.exec(lire('202609230013_address_cache_and_costs.sql'))
  await db.exec(`alter table public.adresses_entreprises
    add column portail_url text check (portail_url is null or portail_url ~ '^https?://');`)
  await db.exec(lire('202610010031_adresses_v2_smtp.sql'))
  return db
}

const garder = (db, siren, preuve) => db.query(`
  insert into adresses_entreprises(siren, statut, email, site, etape, nature, version_site, preuve_site, expire_le)
  values ($1, 'trouvee', 'rh@exemple.fr', 'exemple.fr', 'site', 'publiee', 2, $2, now() + interval '30 days')`, [siren, preuve])

test('035 : le cache garde la preuve par l’adresse postale, refusée avant elle, et rien d’autre', async () => {
  const db = await preparerBase()
  try {
    // Avant 035 : la contrainte de 031 la refuse.
    await assert.rejects(garder(db, '111111111', 'adresse_postale'), /adresses_entreprises_preuve_site_check/)
    await garder(db, '111111112', 'wikidata')

    await db.exec(migration)
    // Rejouée sans erreur, comme toute migration de ce dossier.
    await db.exec(migration)

    // Les preuves que 035 accepte : celles du cache, sauf osm_siret, arrivée
    // avec 040 (éprouvée dans osm-contacts.pg.test.mjs), qu'elle refuse encore.
    const preuves035 = PREUVES_DU_CACHE.filter((preuve) => preuve !== 'osm_siret')
    assert.equal(preuves035.length, PREUVES_DU_CACHE.length - 1)
    for (const [n, preuve] of preuves035.entries()) await garder(db, `22222222${n}`, preuve)
    await garder(db, '333333330', null)
    const lignes = await db.query("select preuve_site from adresses_entreprises where siren like '2%' order by siren")
    assert.deepEqual(lignes.rows.map((l) => l.preuve_site), preuves035)
    await assert.rejects(garder(db, '444444443', 'osm_siret'), /adresses_entreprises_preuve_site_check/)
    // OpenStreetMap seul n'est jamais une preuve ; une preuve inventée non plus.
    await assert.rejects(garder(db, '444444441', 'osm'), /adresses_entreprises_preuve_site_check/)
    await assert.rejects(garder(db, '444444442', 'adresse'), /adresses_entreprises_preuve_site_check/)
    // La ligne d'avant 035 reste lisible.
    assert.equal((await db.query("select preuve_site from adresses_entreprises where siren = '111111112'")).rows[0].preuve_site, 'wikidata')
  } finally {
    await db.close()
  }
})

test('preuves : ce que la production peut allumer, la cascade l’écrit et la base l’accepte', () => {
  // La dernière définition de la contrainte, dans l'ordre d'application des migrations.
  let derniere = null
  for (const nom of readdirSync(DOSSIER).filter((n) => /^\d+_.+\.sql$/.test(n)).sort()) {
    const texte = lire(nom)
    const debut = texte.lastIndexOf('add constraint adresses_entreprises_preuve_site_check')
    if (debut < 0) continue
    const liste = /preuve_site in \(([^)]*)\)/.exec(texte.slice(debut))
    assert.ok(liste, `${nom} : liste des preuves illisible`)
    derniere = { nom, preuves: [...liste[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]) }
  }
  assert.ok(derniere, 'aucune migration ne définit la contrainte')
  assert.deepEqual([...derniere.preuves].sort(), [...PREUVES_DU_CACHE].sort(), `${derniere.nom} et PREUVES_DU_CACHE divergent`)
  for (const preuve of ['siren', ...PREUVES_CONNUES]) {
    assert.ok(PREUVES_DU_CACHE.includes(preuve), `${preuve} peut s'allumer mais ne s'écrirait pas au cache`)
  }
})
