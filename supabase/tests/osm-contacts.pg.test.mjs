import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { PREUVES_DU_CACHE } from '../functions/_shared/cascade-adresses.mjs'
import { enregistrementDepuisLigne } from '../functions/_shared/osm-local.mjs'
import { chargerDans } from '../../site/scripts/osm/charger-osm-contacts.mjs'

// Migration 040 éprouvée dans PostgreSQL (PGlite) : la table osm_contacts,
// fermée au navigateur, ses contraintes, la preuve osm_siret du cache (sans
// dépendre de 035), et le chargeur, qui refuse toute base ayant des comptes.
const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')

const DOSSIER = new URL('../migrations/', import.meta.url)
const lire = (nom) => readFileSync(new URL(nom, DOSSIER), 'utf8')
const migration = lire('202611140040_osm_contacts.sql')
const SIREN = '999000003'
const MAJ = '2026-11-13T00:00:00.000Z'

async function preparerBase({ avec035 = false, sans040 = false } = {}) {
  const db = new PGlite()
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key);
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
    -- Le strict nécessaire pour appliquer 013 puis 031 (cf. preuve-adresse-postale.pg.test.mjs).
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
  if (avec035) await db.exec(lire('202610020035_preuve_adresse_postale.sql'))
  if (!sans040) await db.exec(migration)
  return db
}

const garder = (db, siren, preuve) => db.query(`
  insert into adresses_entreprises(siren, statut, email, site, etape, nature, version_site, preuve_site, expire_le)
  values ($1, 'trouvee', 'rh@exemple.fr', 'exemple.fr', 'site', 'publiee', 2, $2, now() + interval '30 days')`, [siren, preuve])

const OBJETS = [
  { t: 'n', i: 101, siret: `${SIREN}00017`, siren: SIREN, nom: 'Dupont et Fils', marque: null, num: '5', voie: 'Rue du Port', cp: '83000', ville: 'Toulon', site: 'https://www.dupontetfils.fr', email: 'contact@dupontetfils.fr' },
  { t: 'w', i: 7, siret: null, siren: SIREN, nom: "L'Atelier", marque: null, num: null, voie: null, cp: null, ville: null, site: 'https://www.atelier.fr', email: null },
]

test('040 : osm_contacts sous RLS sans politique, contraintes tenues ; le chargeur la remplace et refuse une base qui a des comptes', async () => {
  const db = await preparerBase()
  try {
    // Rejouée sans erreur, comme toute migration de ce dossier.
    await db.exec(migration)
    const rls = await db.query("select relrowsecurity from pg_class where oid = 'public.osm_contacts'::regclass")
    assert.equal(rls.rows[0].relrowsecurity, true)
    const politiques = await db.query("select count(*)::int as n from pg_policies where tablename = 'osm_contacts'")
    assert.equal(politiques.rows[0].n, 0)
    const droits = await db.query(`select grantee, privilege_type from information_schema.role_table_grants
      where table_name = 'osm_contacts' and grantee in ('anon', 'authenticated', 'PUBLIC')`)
    assert.deepEqual(droits.rows, [], 'aucun droit pour les rôles du navigateur')

    const inserer = (valeurs) => db.query(`insert into osm_contacts (osm_type, osm_id, siret, siren, website, email, maj_le)
      values ($1, $2, $3, $4, $5, $6, now())`, valeurs)
    await inserer(['n', 1, `${SIREN}00017`, SIREN, 'https://www.dupontetfils.fr', null])
    await assert.rejects(inserer(['n', 2, '81234567600012', SIREN, 'https://www.x.fr', null]), /osm_contacts_siret_du_siren/)
    await assert.rejects(inserer(['n', 3, null, SIREN, null, null]), /osm_contacts_utile/)
    await assert.rejects(inserer(['n', 4, null, SIREN, 'http://www.x.fr/page', null]), /osm_contacts_website_check/)
    await assert.rejects(inserer(['x', 5, null, SIREN, 'https://www.x.fr', null]), /osm_contacts_osm_type_check/)
    await assert.rejects(inserer(['n', 1, null, SIREN, 'https://www.y.fr', null]), /osm_contacts_pkey/)

    // Chargeur : la table est remplacée (la ligne d'essai part), pas doublée.
    assert.equal(await chargerDans(db, OBJETS, { majLe: MAJ }), 2)
    await chargerDans(db, OBJETS.slice(0, 1), { majLe: MAJ })
    const lues = await db.query('select * from osm_contacts order by osm_type, osm_id')
    assert.equal(lues.rows.length, 1)
    assert.deepEqual(enregistrementDepuisLigne(lues.rows[0]), OBJETS[0])
    assert.equal(new Date(lues.rows[0].maj_le).toISOString(), MAJ)

    // Une base qui a des comptes (la production en a) : rien n'est touché.
    await db.query("insert into auth.users (id) values ('00000000-0000-0000-0000-000000000001')")
    await assert.rejects(chargerDans(db, OBJETS, { majLe: MAJ }), /osm_contacts_chargement_refuse/)
    assert.equal((await db.query('select count(*)::int as n from osm_contacts')).rows[0].n, 1)
  } finally {
    await db.close()
  }
})

test('040 : le cache accepte osm_siret et toutes les preuves connues, avec ou sans 035 ; « osm » seul reste refusé ; sans 040, le chargeur refuse', async () => {
  for (const avec035 of [false, true]) {
    const db = await preparerBase({ avec035, sans040: !avec035 })
    try {
      if (!avec035) {
        // Sans la migration 040, le chargeur refuse explicitement.
        await assert.rejects(chargerDans(db, OBJETS, { majLe: MAJ }), /osm_contacts_absente/)
        await db.exec(migration)
      }
      for (const [n, preuve] of PREUVES_DU_CACHE.entries()) await garder(db, `22222222${n}`, preuve)
      const lignes = await db.query("select preuve_site from adresses_entreprises where siren like '2%' order by siren")
      assert.deepEqual(lignes.rows.map((l) => l.preuve_site), [...PREUVES_DU_CACHE])
      await assert.rejects(garder(db, '444444441', 'osm'), /adresses_entreprises_preuve_site_check/)
    } finally {
      await db.close()
    }
  }
})
