import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

// Migration 039 éprouvée dans PostgreSQL (PGlite) : search_companies garde le
// score d'adresse de chaque entreprise ; la réservation de la préparation suit
// l'ordre d'aujourd'hui (rang) par défaut, et le score du plus haut au plus bas
// quand le travailleur le demande (PREPARATION_ORDRE_SCORE=oui) ; les
// entreprises de l'élargissement portent leur score. Appliquée sur la chaîne
// réelle sans 035, juste après 036 (sans 037 ni 038), puis sur toute la chaîne
// avec et sans 035.
//
// PGlite n'a qu'une connexion : deux travailleurs simultanés n'y sont pas
// rejouables. Le partage par skip locked est éprouvé par ses effets observables
// (aucun élément pris deux fois tant que son bail court, bail expiré repris,
// comptes servis à tour de rôle), et le texte de la fonction est épinglé.
const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')

const dossier = new URL('../migrations/', import.meta.url)
const NOM_035 = '202610020035_preuve_adresse_postale.sql'
const NOM_036 = '202610020036_preparation_adresses.sql'
const NOM_039 = '202611140039_score_adresse.sql'
const fichiers = readdirSync(dossier).filter((f) => f.endsWith('.sql')).sort()
const lire = (nom) => readFileSync(new URL(nom, dossier), 'utf8')
  // pgcrypto, Vault, pg_cron et pg_net sont simulés dans le préambule.
  .replace(/create extension if not exists [^;]*;/g, '')
const m039 = lire(NOM_039)

// Le préambule de preparation-adresses.pg.test.mjs : ce que Supabase fournit
// et que PGlite n'a pas.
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

// chaine : 'juste_apres_036' (001 à 034, 036, 039), 'complete' (toutes, sans
// 035), 'avec_035' (toutes).
async function base(chaine = 'complete') {
  const db = new PGlite()
  await db.exec(PREAMBULE)
  const retenus = fichiers.filter((f) => {
    if (f === NOM_039) return false
    if (f === NOM_035) return chaine === 'avec_035'
    return chaine === 'juste_apres_036' ? f <= NOM_036 : true
  })
  for (const nom of retenus) await db.exec(lire(nom))
  await db.exec(m039)
  return db
}

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const val = async (db, sql, params = []) => Object.values((await db.query(sql, params)).rows[0] || {})[0]
const lignes = async (db, sql, params = []) => (await db.query(sql, params)).rows

async function compte(db, uid) {
  await db.query('insert into auth.users(id) values ($1)', [uid])
  return uid
}

let sirenSuivant = 300000000
// Une recherche prête ; scores[i] : score de l'entreprise de rang i + 1
// (undefined : nul, comme une entreprise écrite avant 039).
async function recherche(db, uid, scores) {
  const profil = await val(db, `
    insert into candidate_profiles(user_id, cv_path, cv_original_name, contract, target_role, city,
                                   radius_km, nationwide, available_from, adult_confirmed)
    values ($1, $2, 'cv.pdf', 'alternance', 'Assistant comptable', 'Lyon', 25, false, current_date, true)
    returning id`, [uid, `${uid}/cv.pdf`])
  const rid = await val(db,
    "insert into searches(user_id, candidate_profile_id, status) values ($1, $2, 'ready') returning id", [uid, profil])
  const liens = []
  for (const [i, score] of scores.entries()) {
    sirenSuivant += 1
    const entreprise = await val(db, `
      insert into companies(siren, name, source_url, source_checked_at)
      values ($1, $2, 'https://annuaire-entreprises.data.gouv.fr/entreprise/', now()) returning id`,
    [String(sirenSuivant), `Entreprise ${sirenSuivant}`])
    liens.push(await val(db, `
      insert into search_companies(search_id, company_id, relevance_reason, rank, score_adresse)
      values ($1, $2, 'Entreprise employeuse de ta zone, à Lyon.', $3, $4) returning id`,
    [rid, entreprise, i + 1, score ?? null]))
  }
  return { rid, liens }
}

const demarrer = (db, uid, rid) => val(db, 'select public.demarrer_preparation($1, $2)', [uid, rid])
const reserver = (db, max, pid = null) => lignes(db, 'select * from public.reserver_elements_preparation($1, $2)', [max, pid])
const reserverParScore = (db, max, pid = null) =>
  lignes(db, 'select * from public.reserver_elements_preparation($1, $2, true)', [max, pid])
const terminer = (db, eid, statut) => db.query('select public.terminer_element_preparation($1, $2)', [eid, statut])

// L'ordre dans lequel une préparation donne ses entreprises, une à la fois
// comme le travailleur (_max 1).
async function ordreDeReservation(db, pid, prendre) {
  const ordre = []
  for (;;) {
    const [pris] = await prendre(db, 1, pid)
    if (!pris) return ordre
    ordre.push(pris.search_company_id)
  }
}

//           rang :  1  2  3          4  5   6
const SCORES = [0, 5, undefined, 5, -2, 8]

test('039 s’applique juste après 036, sur toute la chaîne sans 035, et avec elle', async () => {
  for (const chaine of ['juste_apres_036', 'complete', 'avec_035']) {
    const db = await base(chaine)
    try {
      const [colonne] = await lignes(db, `
        select data_type, is_nullable from information_schema.columns
         where table_name = 'search_companies' and column_name = 'score_adresse'`)
      assert.deepEqual(colonne, { data_type: 'smallint', is_nullable: 'YES' }, chaine)
      // Une seule signature : l'ancienne est retirée, l'appel à deux arguments n'est pas ambigu.
      assert.deepEqual(
        (await lignes(db, "select pg_get_function_identity_arguments(oid) as a from pg_proc where proname = 'reserver_elements_preparation'")).map((r) => r.a),
        ['_max integer, _preparation_id uuid, _ordre_score boolean'],
        chaine,
      )
      const A = await compte(db, id(1))
      const { rid } = await recherche(db, A, [1, 2])
      await demarrer(db, A, rid)
      assert.equal((await lignes(db, 'select * from public.reserver_elements_preparation(1)')).length, 1, chaine)
      assert.equal((await reserver(db, 1)).length, 1, chaine)
      // Bornes de la colonne : une règle revue ne fait pas échouer l'écriture, un chiffre absurde si.
      await assert.rejects(db.query('update search_companies set score_adresse = 21 where search_id = $1', [rid]), /score_adresse_check/)
    } finally {
      await db.close()
    }
  }
})

test('sans le drapeau : l’ordre d’aujourd’hui, rang après rang, quels que soient les scores', async () => {
  const db = await base()
  try {
    const A = await compte(db, id(1))
    const { rid, liens } = await recherche(db, A, SCORES)
    const pid = await demarrer(db, A, rid)
    assert.deepEqual(await ordreDeReservation(db, pid, reserver), liens)
    // Explicitement faux, ou nul : pareil.
    const B = await compte(db, id(2))
    const rb = await recherche(db, B, SCORES)
    const pb = await demarrer(db, B, rb.rid)
    assert.deepEqual(
      await ordreDeReservation(db, pb, (d, max, p) => lignes(d, 'select * from public.reserver_elements_preparation($1, $2, null)', [max, p])),
      rb.liens,
    )
  } finally {
    await db.close()
  }
})

test('avec le drapeau : le plus haut score d’abord, le rang départage, les entreprises sans score en dernier', async () => {
  const db = await base()
  try {
    const A = await compte(db, id(1))
    const { rid, liens } = await recherche(db, A, SCORES)
    const pid = await demarrer(db, A, rid)
    // 8 (rang 6), 5 (rang 2), 5 (rang 4), 0 (rang 1), −2 (rang 5), nul (rang 3).
    assert.deepEqual(await ordreDeReservation(db, pid, reserverParScore), [liens[5], liens[1], liens[3], liens[0], liens[4], liens[2]])
  } finally {
    await db.close()
  }
})

test('avec le drapeau : bail, reprise et tour de rôle tiennent ; rien n’est pris deux fois', async () => {
  const db = await base()
  try {
    const [A, B] = [await compte(db, id(1)), await compte(db, id(2))]
    const ra = await recherche(db, A, SCORES)
    const rb = await recherche(db, B, [1, 9, 3])
    const pa = await demarrer(db, A, ra.rid)
    const pb = await demarrer(db, B, rb.rid)

    // Deux comptes : une entreprise de chacun, la mieux notée de chacun.
    const premiers = await reserverParScore(db, 2)
    assert.deepEqual(premiers.map((e) => e.search_company_id).sort(), [ra.liens[5], rb.liens[1]].sort())
    const deA = premiers.find((e) => e.preparation_id === pa)
    const [pris] = await lignes(db, 'select * from preparation_elements where id = $1', [deA.element_id])
    assert.equal(pris.statut, 'en_cours')
    assert.equal(pris.essais, 1)
    const bail = (new Date(pris.bail_jusqua) - Date.now()) / 1000
    assert.ok(bail > 170 && bail <= 181, `bail de ${bail} s`)

    // Tout le reste de A, une à la fois : jamais l'élément dont le bail court.
    const resteA = await ordreDeReservation(db, pa, reserverParScore)
    assert.deepEqual(resteA, [ra.liens[1], ra.liens[3], ra.liens[0], ra.liens[4], ra.liens[2]])
    assert.ok(!resteA.includes(deA.search_company_id))
    assert.equal((await reserverParScore(db, 5, pa)).length, 0)

    // Travailleur tombé : le bail expire, l'élément est repris, un essai de plus.
    await db.query("update preparation_elements set bail_jusqua = now() - interval '1 second' where id = $1", [deA.element_id])
    const repris = await reserverParScore(db, 5, pa)
    assert.deepEqual(repris.map((e) => e.element_id), [deA.element_id])
    assert.equal(await val(db, 'select essais from preparation_elements where id = $1', [deA.element_id]), 2)

    // Sixième essai épuisé : erreur, plus jamais réservé.
    await db.query("update preparation_elements set essais = 6, bail_jusqua = now() - interval '1 second' where id = $1", [deA.element_id])
    assert.equal((await reserverParScore(db, 5, pa)).length, 0)
    assert.equal(await val(db, 'select statut from preparation_elements where id = $1', [deA.element_id]), 'erreur')

    // Une reprise datée attend son heure, même mieux notée : l'heure passe avant le score.
    await terminer(db, premiers.find((e) => e.preparation_id === pb).element_id, 'a_reprendre')
    const suivantB = await reserverParScore(db, 1, pb)
    assert.deepEqual(suivantB.map((e) => e.search_company_id), [rb.liens[2]])

    // Le partage entre travailleurs passe toujours par skip locked, sur l'état relu au verrou.
    const corps = m039.slice(m039.indexOf('function public.reserver_elements_preparation('), m039.indexOf('-- ── 3.'))
    assert.match(corps, /for update of e skip locked[\s\S]*for update of e skip locked/)
    assert.match(corps, /bail_jusqua = now\(\) \+ interval '3 minutes'/)
    assert.match(corps, /partition by p\.user_id/)
  } finally {
    await db.close()
  }
})

test('élargir : chaque entreprise ajoutée garde son score, illisible il est nul ; l’ordre par score les sert à leur tour', async () => {
  const db = await base()
  try {
    const A = await compte(db, id(1))
    const { rid } = await recherche(db, A, [4])
    const pid = await demarrer(db, A, rid)
    for (const e of await reserver(db, 5, pid)) await terminer(db, e.element_id, 'sans_adresse')

    const entree = (siren, extra = {}) => ({
      siren: String(siren),
      nom: `Société ${siren}`,
      code_naf: '69.20Z',
      source_url: `https://annuaire-entreprises.data.gouv.fr/entreprise/${siren}`,
      raison: 'Entreprise employeuse de ta zone, à Lyon.',
      ...extra,
    })
    const ajoutees = await val(db, 'select public.ajouter_entreprises_preparation($1, $2::jsonb, $3, $4, $5)', [pid, JSON.stringify([
      entree(777000001, { score_adresse: 2 }),
      entree(777000002, { score_adresse: 7 }),
      entree(777000003),
      entree(777000004, { score_adresse: '9' }),
      entree(777000005, { score_adresse: 3.5 }),
      entree(777000006, { score_adresse: 99 }),
      entree(777000007, { score_adresse: -4 }),
    ]), 5, 25, false])
    assert.equal(ajoutees, 7, 'un score illisible ne fait refuser aucune entreprise')
    const ecrites = await lignes(db, `
      select c.siren, sc.rank, sc.score_adresse, sc.id
        from search_companies sc join companies c on c.id = sc.company_id
       where sc.search_id = $1 and sc.rank > 1 order by sc.rank`, [rid])
    assert.deepEqual(ecrites.map((e) => [e.siren, e.rank, e.score_adresse]), [
      ['777000001', 2, 2],
      ['777000002', 3, 7],
      ['777000003', 4, null],
      ['777000004', 5, null],
      ['777000005', 6, null],
      ['777000006', 7, null],
      ['777000007', 8, -4],
    ])
    const parSiren = Object.fromEntries(ecrites.map((e) => [e.siren, e.id]))
    assert.deepEqual(await ordreDeReservation(db, pid, reserverParScore),
      ['777000002', '777000001', '777000007', '777000003', '777000004', '777000005', '777000006'].map((s) => parSiren[s]))
  } finally {
    await db.close()
  }
})

test('droits : la réservation et l’ajout restent au seul rôle serveur', async () => {
  const db = await base()
  try {
    const privilege = (role, signature) => val(db, 'select has_function_privilege($1, $2, \'execute\')', [role, signature])
    for (const signature of [
      'public.reserver_elements_preparation(integer, uuid, boolean)',
      'public.ajouter_entreprises_preparation(uuid, jsonb, integer, integer, boolean)',
    ]) {
      assert.equal(await privilege('service_role', signature), true, signature)
      assert.equal(await privilege('authenticated', signature), false, signature)
      assert.equal(await privilege('anon', signature), false, signature)
    }
    // Le navigateur lit le score de ses entreprises (RLS de 001), il ne l'écrit pas.
    const A = await compte(db, id(1))
    const { rid } = await recherche(db, A, [3])
    await db.exec('set role authenticated')
    try {
      await db.query("select set_config('spontaneo.test_uid', $1, false)", [A])
      assert.equal(await val(db, 'select score_adresse from search_companies where search_id = $1', [rid]), 3)
      // Refusée ou sans effet (aucune politique d'écriture) : le score ne bouge pas.
      await db.query('update search_companies set score_adresse = 20').catch(() => {})
      await assert.rejects(db.query('select * from public.reserver_elements_preparation(5, null, true)'), /permission denied/)
    } finally {
      await db.exec('reset role')
      await db.query("select set_config('spontaneo.test_uid', '', false)")
    }
    assert.equal(await val(db, 'select score_adresse from search_companies where search_id = $1', [rid]), 3)
  } finally {
    await db.close()
  }
})
