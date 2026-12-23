import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

// Migration 038 éprouvée dans PostgreSQL (PGlite) : le cache des adresses
// tient une ligne commune et une ligne par compte pour un même SIREN ; les
// lignes réservées partent avec le compte ; les lignes d'avant 038 tirées du
// moteur sont effacées, les autres gardées. Appliquée sur 031 seule (sans 035
// ni 036 : elle n'en dépend pas), puis sur 031 et 035.
const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')

const lire = (nom) => readFileSync(new URL(`../migrations/${nom}`, import.meta.url), 'utf8')
const migration = lire('202610090038_cache_reserve_au_compte.sql')

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = id(1)
const B = id(2)

// Le strict nécessaire pour appliquer 013 puis 031 (cf. adresses-v2-smtp.pg.test.mjs).
async function preparerBase({ avec035 = false } = {}) {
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
  if (avec035) await db.exec(lire('202610020035_preuve_adresse_postale.sql'))
  await db.query('insert into auth.users values ($1), ($2)', [A, B])
  return db
}

// Une ligne du cache, comme la cascade l'écrit (sans portée : 038 l'ajoute).
const ligne = (db, siren, champs = {}) => {
  const c = {
    statut: 'trouvee', email: 'rh@exemple.fr', site: null, portail_url: null, etape: 'site', nature: 'publiee',
    version_site: 2, preuve_site: 'siren', verifie_le: null, trouvee_le: '2026-10-05T10:00:00Z', expire_le: '2026-12-01T00:00:00Z', ...champs,
  }
  return db.query(`
    insert into adresses_entreprises(siren, statut, email, site, portail_url, etape, nature, version_site, preuve_site, verifie_le, trouvee_le, expire_le)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
  [siren, c.statut, c.email, c.site, c.portail_url, c.etape, c.nature, c.version_site, c.preuve_site, c.verifie_le, c.trouvee_le, c.expire_le])
}

// L'upsert que PostgREST fait pour baseSupabase.ecrireCache (on_conflict=siren,reserve_au_compte).
const ecrire = (db, siren, compte, champs = {}) => {
  const c = { statut: 'trouvee', email: 'rh@exemple.fr', site: 'exemple.fr', etape: 'recherche_web', nature: 'publiee', ...champs }
  return db.query(`
    insert into adresses_entreprises(siren, reserve_au_compte, statut, email, site, etape, nature, version_site, expire_le)
    values ($1, $2, $3, $4, $5, $6, $7, 2, now() + interval '30 days')
    on conflict (siren, reserve_au_compte) do update
      set statut = excluded.statut, email = excluded.email, site = excluded.site, etape = excluded.etape,
          nature = excluded.nature, expire_le = excluded.expire_le`,
  [siren, compte, c.statut, c.email, c.site, c.etape, c.nature])
}

// La lecture de baseSupabase.lireCache : la part commune et celle du compte.
const lireCache = async (db, siren, compte) => (await db.query(`
  select reserve_au_compte, statut, etape from adresses_entreprises
   where siren = $1 and (reserve_au_compte is null or reserve_au_compte = $2)
   order by reserve_au_compte nulls first`, [siren, compte])).rows

test('038 : les lignes d’avant 038 tirées du moteur sont effacées, les autres gardées', async () => {
  const db = await preparerBase()
  try {
    // 031 ne connaît pas les natures de la recherche élargie (036) : la
    // contrainte est retirée ici pour simuler une base où 036 est passée.
    await db.exec('alter table adresses_entreprises drop constraint adresses_entreprises_nature_check')
    await ligne(db, '100000001') // site trouvé sans moteur : gardée
    await ligne(db, '100000002', { etape: 'recherche_web', site: 'exemple.fr' }) // site tiré d'une piste : effacée
    await ligne(db, '100000003', { preuve_site: 'recherche', site: 'exemple.fr' }) // site prouvé par une piste : effacée
    await ligne(db, '100000004', { statut: 'introuvable', email: null, nature: null, etape: 'recherche_web', preuve_site: null }) // échec sans site : gardé
    await ligne(db, '100000005', { statut: 'introuvable', email: null, nature: null, etape: 'recherche_web', site: 'exemple.fr', portail_url: 'https://emplois.exemple.fr/' }) // portail sur ce site : effacé
    await ligne(db, '100000006', { nature: 'verifiee_web', etape: 'site', verifie_le: '2026-10-05T10:00:00Z' }) // recherche élargie : effacée
    // Déduction : effacée si le moteur avait été payé pour ce SIREN avant elle ou pendant le passage.
    await ligne(db, '100000007', { etape: 'deduction_smtp', nature: 'verifiee_smtp', site: 'exemple.fr', verifie_le: '2026-10-05T10:00:00Z' })
    await ligne(db, '100000008', { etape: 'deduction_smtp', nature: 'verifiee_smtp', site: 'exemple.fr', verifie_le: '2026-10-05T10:00:00Z' })
    await ligne(db, '100000009', { etape: 'deduction_smtp', nature: 'verifiee_smtp', site: 'exemple.fr', verifie_le: '2026-10-05T10:00:00Z' })
    await db.exec(`
      insert into recherches_adresses(siren, etape, fournisseur, recherches_web, trouvee, cree_le) values
        ('100000007', 'recherche_web', 'parallel', 1, true, '2026-10-05T10:00:40Z'),
        ('100000008', 'recherche_web', 'recherche_elargie', 0, false, '2026-10-05T10:00:40Z'),
        ('100000009', 'recherche_web', 'parallel', 1, false, '2026-10-07T10:00:00Z');
    `)
    await db.exec(migration)
    const restantes = (await db.query('select siren from adresses_entreprises order by siren')).rows.map((r) => r.siren)
    assert.deepEqual(restantes, ['100000001', '100000004', '100000008', '100000009'])
    assert.ok((await db.query('select bool_and(reserve_au_compte is null) as communes from adresses_entreprises')).rows[0].communes)
  } finally {
    await db.close()
  }
})

test('038 : une ligne commune et une ligne par compte ; l’upsert de la base met à jour sans doublon', async () => {
  for (const avec035 of [false, true]) {
    const db = await preparerBase({ avec035 })
    try {
      await db.exec(migration)
      const SIREN = '200000001'
      await ecrire(db, SIREN, null, { etape: 'site' })
      await ecrire(db, SIREN, A)
      await ecrire(db, SIREN, B)
      // Les mêmes clés, réécrites : mises à jour, jamais doublées (le nul compte comme une valeur).
      await ecrire(db, SIREN, null, { statut: 'introuvable', email: null, nature: null, etape: 'site', site: null })
      await ecrire(db, SIREN, A, { etape: 'deduction_smtp' })
      const lignes = (await db.query('select reserve_au_compte, statut, etape from adresses_entreprises where siren = $1 order by reserve_au_compte nulls first', [SIREN])).rows
      assert.equal(lignes.length, 3)
      assert.deepEqual(lignes.map((l) => l.reserve_au_compte), [null, A, B])
      assert.equal(lignes[0].statut, 'introuvable')
      assert.equal(lignes[1].etape, 'deduction_smtp')

      // Un second insert sans upsert est refusé : une ligne commune, une par compte.
      await assert.rejects(db.query(`insert into adresses_entreprises(siren, statut, email, etape, expire_le)
        values ($1, 'introuvable', null, 'site', now() + interval '1 day')`, [SIREN]), /adresses_entreprises_portee_key/)
      await assert.rejects(db.query(`insert into adresses_entreprises(siren, reserve_au_compte, statut, email, etape, expire_le)
        values ($1, $2, 'introuvable', null, 'site', now() + interval '1 day')`, [SIREN, A]), /adresses_entreprises_portee_key/)
      // Le reste des contraintes de 031 tient toujours, sur les lignes réservées aussi.
      await assert.rejects(db.query(`insert into adresses_entreprises(siren, reserve_au_compte, statut, email, etape, expire_le)
        values ('200000002', $1, 'trouvee', null, 'site', now() + interval '1 day')`, [A]))

      // A lit la commune et la sienne, jamais celle de B.
      assert.deepEqual((await lireCache(db, SIREN, A)).map((l) => l.reserve_au_compte), [null, A])
      assert.deepEqual((await lireCache(db, SIREN, B)).map((l) => l.reserve_au_compte), [null, B])
    } finally {
      await db.close()
    }
  }
})

test('038 : les lignes réservées partent avec le compte, la commune et celles des autres restent', async () => {
  const db = await preparerBase()
  try {
    await db.exec(migration)
    await ecrire(db, '300000001', null, { etape: 'site' })
    await ecrire(db, '300000001', A)
    await ecrire(db, '300000002', A)
    await ecrire(db, '300000001', B)
    // delete_my_account supprime auth.users : la clé étrangère efface en cascade.
    await db.query('delete from auth.users where id = $1', [A])
    const restantes = (await db.query('select siren, reserve_au_compte from adresses_entreprises order by siren, reserve_au_compte nulls first')).rows
    assert.deepEqual(restantes.map((l) => [l.siren, l.reserve_au_compte]), [['300000001', null], ['300000001', B]])
    // Un compte inconnu ne peut pas recevoir de ligne réservée.
    await assert.rejects(ecrire(db, '300000003', id(9)), /foreign key/)
  } finally {
    await db.close()
  }
})

test('038 : rejouée, rien ne change ; une autre unicité sur le seul SIREN l’arrête ; PostgreSQL 15 exigé', async () => {
  const db = await preparerBase()
  try {
    await db.exec(migration)
    await ecrire(db, '400000001', A)
    await db.exec(migration)
    assert.equal((await db.query('select count(*)::int as n from adresses_entreprises')).rows[0].n, 1)
    const index = (await db.query(`select indexname from pg_indexes where tablename = 'adresses_entreprises' order by indexname`)).rows.map((r) => r.indexname)
    assert.deepEqual(index, ['adresses_entreprises_compte_idx', 'adresses_entreprises_pkey', 'adresses_entreprises_portee_key'])
    const cle = (await db.query(`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'adresses_entreprises_portee_key'`)).rows[0].def
    assert.match(cle, /UNIQUE NULLS NOT DISTINCT \(siren, reserve_au_compte\)/)
    const fk = (await db.query(`select pg_get_constraintdef(c.oid) as def from pg_constraint c
      where c.conrelid = 'public.adresses_entreprises'::regclass and c.contype = 'f'`)).rows.map((r) => r.def)
    assert.deepEqual(fk, ['FOREIGN KEY (reserve_au_compte) REFERENCES auth.users(id) ON DELETE CASCADE'])
    // RLS toujours active, aucune politique : fermé au navigateur.
    const rls = (await db.query(`select relrowsecurity from pg_class where oid = 'public.adresses_entreprises'::regclass`)).rows[0]
    assert.equal(rls.relrowsecurity, true)
    assert.equal((await db.query(`select count(*)::int as n from pg_policies where tablename = 'adresses_entreprises'`)).rows[0].n, 0)
  } finally {
    await db.close()
  }

  const garde = await preparerBase()
  try {
    await garde.exec('create unique index autre_unicite_siren on adresses_entreprises (siren)')
    await assert.rejects(garde.exec(migration), /unicite_sur_siren_seul_inattendue_sur_adresses_entreprises/)
  } finally {
    await garde.close()
  }

  assert.match(migration, /server_version_num'\)::integer < 150000/)
})

// ——— Sur la chaîne réelle : 001 à 037 sans 035, puis 038 ———
// Les morceaux de Supabase absents de PGlite sont simulés comme dans
// preparation-adresses.pg.test.mjs. 038 passe après 036 (mémoire de reprise,
// natures de la recherche élargie) et 037, sans 035 ; delete_my_account, la
// vraie, efface les lignes réservées du compte et elles seules.
const DOSSIER = new URL('../migrations/', import.meta.url)
const NOM_035 = '202610020035_preuve_adresse_postale.sql'
const NOM_038 = '202610090038_cache_reserve_au_compte.sql'
const lireChaine = (nom) => readFileSync(new URL(nom, DOSSIER), 'utf8').replace(/create extension if not exists [^;]*;/g, '')

const PREAMBULE = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create schema auth;
  create schema storage;
  create schema vault;
  create schema cron;
  create schema net;
  create schema extensions;
  grant usage on schema public, auth to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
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
  create table cron.planifiees (nom text, quand text, commande text);
  create function cron.schedule(a text, b text, c text) returns bigint language sql as $$
    insert into cron.planifiees values (a, b, c); select 1::bigint
  $$;
  create function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}') returns bigint
    language sql as $$ select 1::bigint $$;
`

test('038 sur la chaîne réelle sans 035 : après 036 et 037, et l’effacement du compte emporte ses lignes réservées', async () => {
  const fichiers = readdirSync(DOSSIER).filter((f) => f.endsWith('.sql')).sort()
  const db = new PGlite()
  try {
    await db.exec(PREAMBULE)
    for (const nom of fichiers.filter((f) => f < NOM_038 && f !== NOM_035)) await db.exec(lireChaine(nom))
    // Une mémoire de reprise (036) commune, d'avant 038 : elle ne garde aucune sortie du moteur.
    await db.exec(`
      insert into adresses_entreprises(siren, statut, email, site, etape, version_site, reprise, expire_le)
      values ('500000001', 'en_suspens', null, null, 'recherche_web', 2, '{"recherche_web": "sans_site"}', now() + interval '1 day'),
             ('500000002', 'trouvee', 'contact@exemple.fr', 'exemple.fr', 'recherche_web', 2, null, now() + interval '30 days');
      update adresses_entreprises set nature = 'verifiee_web', verifie_le = now() where siren = '500000002';
    `)
    await db.exec(lireChaine(NOM_038))
    assert.deepEqual((await db.query('select siren from adresses_entreprises order by siren')).rows.map((r) => r.siren), ['500000001'],
      'la mémoire sans sortie du moteur reste, l’adresse de la recherche élargie part')

    await db.query('insert into auth.users(id) values ($1), ($2)', [A, B])
    for (const compte of [null, A, B]) {
      await db.query(`
        insert into adresses_entreprises(siren, reserve_au_compte, statut, email, site, etape, nature, version_site, verifie_le, expire_le)
        values ('500000003', $1, 'trouvee', 'contact@exemple.fr', 'exemple.fr', 'recherche_web', 'verifiee_web', 2, now(), now() + interval '30 days')
        on conflict (siren, reserve_au_compte) do update set expire_le = excluded.expire_le`, [compte])
    }
    await db.query("select set_config('spontaneo.test_uid', $1, false)", [A])
    const effacement = (await db.query('select public.delete_my_account() as r')).rows[0].r
    assert.equal(effacement.compte_supprime, true)
    const restantes = (await db.query("select reserve_au_compte from adresses_entreprises where siren = '500000003' order by reserve_au_compte nulls first")).rows
    assert.deepEqual(restantes.map((r) => r.reserve_au_compte), [null, B])
  } finally {
    await db.close()
  }
})
