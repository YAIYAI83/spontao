import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

// Migration 036 éprouvée dans PostgreSQL (PGlite), sur la chaîne réelle des
// migrations 001 à 034 — sans 035, qui n'est pas appliquée en production et
// dont 036 ne doit pas dépendre. Seuls les morceaux de Supabase absents de
// PGlite sont simulés : auth, storage, Vault, pg_cron et pg_net, ainsi que les
// droits par défaut que Supabase accorde à anon et authenticated sur tout objet
// de public (c'est contre eux que 011 et 036 ferment les portes).
//
// PGlite n'a qu'une connexion : deux travailleurs simultanés n'y sont pas
// rejouables. Le partage par skip locked est donc éprouvé par ses effets
// observables (bail, reprise d'un bail expiré, aucun élément pris deux fois
// tant que son bail court), et le texte de la fonction est épinglé.
const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')

const dossier = new URL('../migrations/', import.meta.url)
const NOM_035 = '202610020035_preuve_adresse_postale.sql'
const NOM_036 = '202610020036_preparation_adresses.sql'
const fichiers = readdirSync(dossier).filter((f) => f.endsWith('.sql')).sort()
const lire = (nom) => readFileSync(new URL(nom, dossier), 'utf8')
  // pgcrypto, Vault, pg_cron et pg_net sont simulés dans le préambule.
  .replace(/create extension if not exists [^;]*;/g, '')
const m036 = lire(NOM_036)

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
  -- Les droits que Supabase donne d'office : 011 et 036 les retirent.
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

async function base({ avec035 = false } = {}) {
  const db = new PGlite()
  await db.exec(PREAMBULE)
  for (const nom of fichiers.filter((f) => f < NOM_036 && (avec035 || f !== NOM_035))) await db.exec(lire(nom))
  await db.exec(m036)
  return db
}

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const val = async (db, sql, params = []) => Object.values((await db.query(sql, params)).rows[0] || {})[0]
const lignes = async (db, sql, params = []) => (await db.query(sql, params)).rows

// L'inscription accorde l'offre gratuite (033) : un compte sans rien d'autre
// est un compte « gratuit ».
async function compte(db, uid) {
  await db.query('insert into auth.users(id) values ($1)', [uid])
  return uid
}

async function pass(db, uid, formule = 'saison', { utilisees = 0, total = 450 } = {}) {
  await db.query(`
    insert into pack_entitlements(user_id, payment_reference, credits_total, credits_used, starts_at, expires_at, formule)
    values ($1, $2, $3, $4, now() - interval '1 hour', now() + interval '92 days', $5)`,
  [uid, `cs_test_${uid.slice(-6)}_${Math.random().toString(36).slice(2, 8)}`, total, utilisees, formule])
}

let sirenSuivant = 100000000
// Une recherche prête et ses entreprises, en attente de tri sauf indication.
async function recherche(db, uid, n, { rayon = 25, nationale = false, decisions = {} } = {}) {
  const profil = await val(db, `
    insert into candidate_profiles(user_id, cv_path, cv_original_name, contract, target_role, city,
                                   radius_km, nationwide, available_from, adult_confirmed)
    values ($1, $2, 'cv.pdf', 'alternance', 'Assistant comptable', 'Lyon', $3, $4, current_date, true)
    returning id`, [uid, `${uid}/cv.pdf`, nationale ? null : rayon, nationale])
  const rid = await val(db,
    "insert into searches(user_id, candidate_profile_id, status) values ($1, $2, 'ready') returning id", [uid, profil])
  const liens = []
  for (let i = 1; i <= n; i++) {
    sirenSuivant += 1
    const entreprise = await val(db, `
      insert into companies(siren, name, source_url, source_checked_at)
      values ($1, $2, 'https://annuaire-entreprises.data.gouv.fr/entreprise/', now()) returning id`,
    [String(sirenSuivant), `Entreprise ${sirenSuivant}`])
    liens.push(await val(db, `
      insert into search_companies(search_id, company_id, relevance_reason, decision, rank)
      values ($1, $2, 'Entreprise employeuse de ta zone, à Lyon.', $3, $4) returning id`,
    [rid, entreprise, decisions[i] || 'pending', i]))
  }
  return { rid, liens }
}

const demarrer = (db, uid, rid) => val(db, 'select public.demarrer_preparation($1, $2)', [uid, rid])
const prep = async (db, pid) => (await lignes(db, 'select * from preparations_adresses where id = $1', [pid]))[0]
const elements = (db, pid) => lignes(db, 'select * from preparation_elements where preparation_id = $1 order by id', [pid])
const reserver = (db, max, pid = null) => lignes(db, 'select * from public.reserver_elements_preparation($1, $2)', [max, pid])
const terminer = (db, eid, statut, { nature = null, motif = null, prochain = null } = {}) => db.query(
  'select public.terminer_element_preparation($1, $2, $3, $4, $5)', [eid, statut, nature, motif, prochain])
const ajouter = (db, pid, entreprises, page, rayon, epuisee = false) => val(db,
  'select public.ajouter_entreprises_preparation($1, $2::jsonb, $3, $4, $5)', [pid, JSON.stringify(entreprises), page, rayon, epuisee])

async function enTantQue(db, uid, travail) {
  await db.query("select set_config('spontaneo.test_uid', $1, false)", [uid || ''])
  try {
    return await travail()
  } finally {
    await db.query("select set_config('spontaneo.test_uid', '', false)")
  }
}

// Conclut tout ce qui est réservable, avec le même statut.
async function toutConclure(db, pid, statut, options = {}) {
  for (;;) {
    const pris = await reserver(db, 20, pid)
    if (!pris.length) return
    for (const e of pris) await terminer(db, e.element_id, statut, options)
  }
}

const entreprise = (siren, extra = {}) => ({
  siren: String(siren),
  nom: `Société ${siren}`,
  code_naf: '69.20Z',
  adresse: '1 rue de la République 69002 Lyon',
  code_postal: '69002',
  ville: 'Lyon',
  source_url: `https://annuaire-entreprises.data.gouv.fr/entreprise/${siren}`,
  raison: 'Cabinets d’expertise comptable, 10 à 19 salariés, à Lyon.',
  ...extra,
})

test('036 s’applique sans 035, et après elle', async () => {
  for (const avec035 of [false, true]) {
    const db = await base({ avec035 })
    try {
      assert.equal(await val(db, "select count(*)::int from information_schema.tables where table_name in ('preparations_adresses', 'preparation_elements')"), 2)
      // La tâche planifiée vise le travailleur avec le secret de Vault, jamais en clair.
      const [tache] = await lignes(db, "select * from cron.planifiees where nom = 'spontao-preparation'")
      assert.equal(tache.quand, '* * * * *')
      assert.match(tache.commande, /functions\/v1\/preparation-worker/)
      assert.match(tache.commande, /'x-worker-secret', \(select decrypted_secret from vault\.decrypted_secrets where name = 'spontaneo_worker_secret'\)/)
      assert.match(tache.commande, /timeout_milliseconds := 120000/)
    } finally {
      await db.close()
    }
  }
})

test('démarrer : idempotent, une ligne par entreprise en attente, 15/100 en gratuit et 60/400 avec un pass', async () => {
  const db = await base()
  try {
    const [GRATUIT, PAYANT, EPUISE] = [id(1), id(2), id(3)]
    for (const uid of [GRATUIT, PAYANT, EPUISE]) await compte(db, uid)
    await pass(db, PAYANT, 'saison')
    // Un pass dont toutes les adresses sont prises ne vaut pas plus que l'offre gratuite.
    await pass(db, EPUISE, 'mensuel', { total: 150, utilisees: 150 })

    // Deux entreprises déjà triées : pas de carte à préparer pour elles.
    const { rid, liens } = await recherche(db, GRATUIT, 6, { decisions: { 2: 'kept', 5: 'removed' } })
    const pid = await demarrer(db, GRATUIT, rid)
    let p = await prep(db, pid)
    assert.equal(p.statut, 'en_cours')
    assert.equal(p.objectif, 15)
    assert.equal(p.plafond_entreprises, 100)
    assert.equal(p.page_suivante, 5)
    assert.equal(p.rayon_km, null, 'zone du profil, pas encore élargie')
    assert.equal(p.a_elargir, false)
    assert.deepEqual((await elements(db, pid)).map((e) => e.search_company_id), [liens[0], liens[2], liens[3], liens[5]])
    assert.ok((await elements(db, pid)).every((e) => e.statut === 'en_attente' && e.essais === 0 && e.nature === null))

    // Rejouée : même préparation, rien de doublé, aucun lancement compté.
    assert.equal(await demarrer(db, GRATUIT, rid), pid)
    assert.equal((await elements(db, pid)).length, 4)
    assert.equal(await val(db, 'select public.lancements_du_jour($1)', [GRATUIT]), 1)

    // Recherche relancée après un échec : ses entreprises sont recréées, la
    // préparation les reprend sans compter de lancement.
    await db.query('delete from search_companies where search_id = $1', [rid])
    assert.equal((await elements(db, pid)).length, 0)
    const c = await val(db, "insert into companies(siren, name, source_url, source_checked_at) values ('987654321', 'Reprise', 'https://x.fr', now()) returning id")
    await db.query("insert into search_companies(search_id, company_id, relevance_reason, rank) values ($1, $2, 'Raison', 1)", [rid, c])
    assert.equal(await demarrer(db, GRATUIT, rid), pid)
    assert.equal((await elements(db, pid)).length, 1)
    assert.equal(await val(db, 'select public.lancements_du_jour($1)', [GRATUIT]), 1)

    const payee = await recherche(db, PAYANT, 2)
    p = await prep(db, await demarrer(db, PAYANT, payee.rid))
    assert.equal(p.objectif, 60)
    assert.equal(p.plafond_entreprises, 400)

    const epuisee = await recherche(db, EPUISE, 2)
    p = await prep(db, await demarrer(db, EPUISE, epuisee.rid))
    assert.equal(p.objectif, 15)
    assert.equal(p.plafond_entreprises, 100)

    // La recherche d'un autre compte n'est jamais préparée pour soi.
    await assert.rejects(demarrer(db, PAYANT, rid), /search_not_found/)
    await assert.rejects(demarrer(db, null, rid), /authentication_required/)
  } finally {
    await db.close()
  }
})

test('trois lancements par compte et par 24 h, relances comprises', async () => {
  const db = await base()
  try {
    const [A, B] = [id(1), id(2)]
    await compte(db, A)
    await compte(db, B)
    const recherches = []
    for (let i = 0; i < 4; i++) recherches.push(await recherche(db, A, 1))
    const pids = []
    for (const r of recherches.slice(0, 3)) pids.push(await demarrer(db, A, r.rid))
    await assert.rejects(demarrer(db, A, recherches[3].rid), /trop_de_preparations/)
    // Rien n'a été créé pour la recherche refusée.
    assert.equal(await val(db, 'select count(*)::int from preparations_adresses where search_id = $1', [recherches[3].rid]), 0)
    // L'autre compte n'en pâtit pas.
    await demarrer(db, B, (await recherche(db, B, 1)).rid)

    // 25 h plus tard, le premier lancement ne compte plus : la recherche
    // refusée reçoit sa préparation par « Préparer d'autres entreprises ».
    await db.query("update preparation_lancements set lance_le = now() - interval '25 hours' where id = (select min(id) from preparation_lancements where user_id = $1)", [A])
    const quatrieme = await enTantQue(db, A, () => val(db, 'select public.relancer_preparation($1)', [recherches[3].rid]))
    assert.equal((await prep(db, quatrieme)).search_id, recherches[3].rid)
    assert.equal(await val(db, 'select public.lancements_du_jour($1)', [A]), 3)

    // Une relance compte aussi : la préparation 2, terminée, ne repart pas.
    await toutConclure(db, pids[1], 'prete', { nature: 'publiee' })
    await db.query("update preparations_adresses set objectif = 1 where id = $1", [pids[1]])
    await db.query('select public.recompter_preparation($1)', [pids[1]])
    assert.equal((await prep(db, pids[1])).statut, 'terminee')
    const c = await val(db, "insert into companies(siren, name, source_url, source_checked_at) values ('912345678', 'Reste', 'https://x.fr', now()) returning id")
    const sc = await val(db, "insert into search_companies(search_id, company_id, relevance_reason, rank) values ($1, $2, 'Raison', 9) returning id", [recherches[1].rid, c])
    await db.query('insert into preparation_elements(preparation_id, search_company_id) values ($1, $2)', [pids[1], sc])
    await assert.rejects(enTantQue(db, A, () => db.query('select public.relancer_preparation($1)', [recherches[1].rid])), /trop_de_preparations/)
    assert.equal((await prep(db, pids[1])).statut, 'terminee')
  } finally {
    await db.close()
  }
})

test('réserver : bail de 3 minutes, tour de rôle entre préparations, bail expiré repris, six essais puis erreur', async () => {
  const db = await base()
  try {
    const [A, B] = [id(1), id(2)]
    await compte(db, A)
    await compte(db, B)
    const ra = await recherche(db, A, 4)
    const rb = await recherche(db, B, 4)
    const pa = await demarrer(db, A, ra.rid)
    const pb = await demarrer(db, B, rb.rid)

    await assert.rejects(reserver(db, 0), /reservation_size_invalid/)
    await assert.rejects(reserver(db, 21), /reservation_size_invalid/)

    // Deux préparations : une entreprise de chacune, dans l'ordre de pertinence.
    const premiers = await reserver(db, 2)
    assert.deepEqual(premiers.map((e) => e.preparation_id).sort(), [pa, pb].sort())
    assert.deepEqual(premiers.map((e) => e.search_company_id).sort(), [ra.liens[0], rb.liens[0]].sort())
    const deA = premiers.find((e) => e.preparation_id === pa)
    assert.equal(deA.user_id, A)
    assert.match(deA.siren, /^\d{9}$/)
    const [pris] = await lignes(db, 'select * from preparation_elements where id = $1', [deA.element_id])
    assert.equal(pris.statut, 'en_cours')
    assert.equal(pris.essais, 1)
    const bail = (new Date(pris.bail_jusqua) - Date.now()) / 1000
    assert.ok(bail > 170 && bail <= 181, `bail de ${bail} s`)

    // Restreinte à une préparation : le premier passage de search-companies.
    const seulA = await reserver(db, 5, pa)
    assert.equal(seulA.length, 3)
    assert.ok(seulA.every((e) => e.preparation_id === pa))
    // Plus rien de libre pour A : son bail court, rien n'est pris deux fois.
    assert.equal((await reserver(db, 5, pa)).length, 0)

    // Travailleur tombé : le bail expire, l'élément est repris, un essai de plus.
    await db.query("update preparation_elements set bail_jusqua = now() - interval '1 second' where id = $1", [deA.element_id])
    const repris = await reserver(db, 5, pa)
    assert.deepEqual(repris.map((e) => e.element_id), [deA.element_id])
    assert.equal(await val(db, 'select essais from preparation_elements where id = $1', [deA.element_id]), 2)

    // Sixième essai épuisé : erreur, plus jamais réservé.
    await db.query("update preparation_elements set essais = 6, bail_jusqua = now() - interval '1 second' where id = $1", [deA.element_id])
    assert.equal((await reserver(db, 5, pa)).length, 0)
    const [clos] = await lignes(db, 'select * from preparation_elements where id = $1', [deA.element_id])
    assert.equal(clos.statut, 'erreur')
    assert.equal(clos.motif, 'essais_max')
    assert.equal(clos.bail_jusqua, null)
    assert.equal((await prep(db, pa)).examinees, 1)

    // Une préparation terminée ne donne plus de travail.
    await db.query("update preparations_adresses set statut = 'terminee', termine_le = now(), motif_fin = 'objectif_atteint' where id = $1", [pb])
    assert.equal((await reserver(db, 20)).filter((e) => e.preparation_id === pb).length, 0)

    // Le partage entre travailleurs passe par skip locked, sur l'état relu au verrou.
    const corps = m036.slice(m036.indexOf('function public.reserver_elements_preparation('), m036.indexOf('-- ── 7.'))
    assert.match(corps, /for update of e skip locked[\s\S]*for update of e skip locked/)
    assert.match(corps, /bail_jusqua = now\(\) \+ interval '3 minutes'/)
  } finally {
    await db.close()
  }
})

test('terminer : compteurs recalculés, provenance exigée, reprise bornée, résultat tardif sans effet, objectif atteint', async () => {
  const db = await base()
  try {
    const A = await compte(db, id(1))
    const { rid } = await recherche(db, A, 8)
    const pid = await demarrer(db, A, rid)
    const [e1, e2, e3, e4, e5] = await reserver(db, 5, pid)

    await assert.rejects(terminer(db, e1.element_id, 'trouvee'), /element_status_invalid/)
    await assert.rejects(terminer(db, e1.element_id, 'prete'), /nature_invalid/)
    await assert.rejects(terminer(db, e1.element_id, 'prete', { nature: 'deduite' }), /nature_invalid/)
    await assert.rejects(terminer(db, e1.element_id, 'sans_adresse', { nature: 'publiee' }), /nature_invalid/)

    await terminer(db, e1.element_id, 'prete', { nature: 'publiee', motif: 'site' })
    await terminer(db, e2.element_id, 'prete', { nature: 'verifiee_smtp' })
    // Une adresse n'entre jamais dans un motif : un texte qui n'est pas un code est oublié.
    await terminer(db, e3.element_id, 'sans_adresse', { motif: 'rh@exemple.fr' })
    await terminer(db, e4.element_id, 'portail')
    const dans = new Date(Date.now() + 15 * 60_000).toISOString()
    await terminer(db, e5.element_id, 'a_reprendre', { motif: 'verification_en_attente', prochain: dans })

    const [l1, l2, l3, l4, l5] = await elements(db, pid)
    assert.deepEqual([l1.statut, l1.nature, l1.motif, l1.bail_jusqua], ['prete', 'publiee', 'site', null])
    assert.equal(l2.nature, 'verifiee_smtp')
    assert.deepEqual([l3.statut, l3.motif, l3.nature], ['sans_adresse', null, null])
    assert.equal(l4.statut, 'portail')
    assert.equal(l5.statut, 'a_reprendre')
    assert.equal(l5.motif, 'verification_en_attente')
    assert.ok(Math.abs(new Date(l5.prochain_essai_le) - new Date(dans)) < 2000)

    let p = await prep(db, pid)
    assert.deepEqual([p.examinees, p.pretes, p.sans_adresse, p.portails], [4, 2, 1, 1])
    assert.equal(p.statut, 'en_cours')

    // À reprendre : pas avant l'heure dite. Restent les trois en attente.
    const suivants = await reserver(db, 20, pid)
    assert.equal(suivants.length, 3)
    assert.ok(!suivants.some((e) => e.element_id === e5.element_id))
    const [e6, e7, e8] = suivants
    // L'heure demandée est bornée : jamais moins de 30 s, jamais plus de deux jours.
    await terminer(db, e6.element_id, 'a_reprendre', { prochain: new Date(Date.now() - 3600_000).toISOString() })
    await terminer(db, e7.element_id, 'a_reprendre', { prochain: new Date(Date.now() + 30 * 86400_000).toISOString() })
    const bornes = await lignes(db, `select extract(epoch from prochain_essai_le - now())::int as s from preparation_elements
                                      where id in ($1, $2) order by id`, [e6.element_id, e7.element_id])
    assert.ok(bornes[0].s >= 25 && bornes[0].s <= 31, `reprise dans ${bornes[0].s} s`)
    assert.ok(bornes[1].s <= 2 * 86400 && bornes[1].s > 2 * 86400 - 10)

    // Résultat tardif : l'élément n'est plus en cours, rien ne change.
    await terminer(db, e3.element_id, 'prete', { nature: 'publiee' })
    assert.equal((await elements(db, pid))[2].statut, 'sans_adresse')
    // Élément disparu (recherche relancée) : sans erreur.
    await terminer(db, 999999, 'prete', { nature: 'publiee' })

    // Le sixième essai ne se reprend pas : erreur tout de suite.
    await db.query('update preparation_elements set essais = 6 where id = $1', [e8.element_id])
    await terminer(db, e8.element_id, 'a_reprendre', { motif: 'panne_passagere' })
    assert.deepEqual(Object.values((await lignes(db, 'select statut, motif from preparation_elements where id = $1', [e8.element_id]))[0]), ['erreur', 'essais_max'])

    // Objectif atteint : la préparation s'arrête, même avec des entreprises en
    // attente — elles attendent une relance.
    await db.query('update preparations_adresses set objectif = 3 where id = $1', [pid])
    await db.query("update preparation_elements set prochain_essai_le = now() - interval '1 second' where id = $1", [e5.element_id])
    const [encore] = await reserver(db, 1, pid)
    await terminer(db, encore.element_id, 'prete', { nature: 'publiee_groupe' })
    p = await prep(db, pid)
    assert.equal(p.statut, 'terminee')
    assert.equal(p.motif_fin, 'objectif_atteint')
    assert.ok(p.termine_le)
    assert.equal(p.a_elargir, false)
    assert.equal(p.pretes, 3)
    assert.equal((await reserver(db, 20, pid)).length, 0, 'une préparation terminée ne donne plus de travail')
  } finally {
    await db.close()
  }
})

test('plus rien à examiner : élargir sous le plafond, sans attendre les reprises propres à une entreprise ; terminer au plafond', async () => {
  const db = await base()
  try {
    const A = await compte(db, id(1))
    const { rid } = await recherche(db, A, 3)
    const pid = await demarrer(db, A, rid)
    const [e1, e2, e3] = await reserver(db, 3, pid)
    await terminer(db, e1.element_id, 'sans_adresse')
    await terminer(db, e2.element_id, 'prete', { nature: 'publiee' })
    let p = await prep(db, pid)
    assert.equal(p.a_elargir, false, 'un élément est encore en cours')
    // Une cause propre à cette entreprise (son serveur ne répond pas).
    await terminer(db, e3.element_id, 'a_reprendre', { motif: 'serveur_muet' })
    p = await prep(db, pid)
    assert.equal(p.statut, 'en_cours')
    assert.equal(p.a_elargir, true, 'les reprises attendent leur heure : on va chercher d’autres entreprises')

    // Recherche vide dès le départ : à élargir tout de suite.
    const vide = await recherche(db, A, 0)
    const pv = await prep(db, await demarrer(db, A, vide.rid))
    assert.equal(pv.a_elargir, true)
    assert.equal(pv.statut, 'en_cours')

    // Plafond atteint : on attend la reprise, puis c'est fini.
    await db.query('update preparations_adresses set plafond_entreprises = 3, objectif = 3 where id = $1', [pid])
    await db.query('select public.recompter_preparation($1)', [pid])
    p = await prep(db, pid)
    assert.equal(p.a_elargir, false)
    assert.equal(p.statut, 'en_cours')
    await db.query("update preparation_elements set prochain_essai_le = now() - interval '1 second' where id = $1", [e3.element_id])
    const [repris] = await reserver(db, 1, pid)
    await terminer(db, repris.element_id, 'sans_adresse')
    p = await prep(db, pid)
    assert.equal(p.statut, 'terminee')
    assert.equal(p.motif_fin, 'plafond_atteint')
  } finally {
    await db.close()
  }
})

test('ajouter : doublons et entrées douteuses ignorés, rangs suivants, plafond, rayon jamais plus étroit, zone épuisée', async () => {
  const db = await base()
  try {
    const A = await compte(db, id(1))
    const { rid } = await recherche(db, A, 2)
    const pid = await demarrer(db, A, rid)
    await toutConclure(db, pid, 'sans_adresse')
    assert.equal((await prep(db, pid)).a_elargir, true)

    const dejaLa = await val(db, `select c.siren from search_companies sc join companies c on c.id = sc.company_id
                                   where sc.search_id = $1 order by sc.rank limit 1`, [rid])
    const ajoutees = await ajouter(db, pid, [
      entreprise(dejaLa),
      entreprise(555000001),
      entreprise(555000001, { nom: 'Doublon dans la page' }),
      entreprise('12345', {}),
      entreprise(555000002, { source_url: 'javascript:alert(1)' }),
      entreprise(555000003, { raison: '' }),
      entreprise(555000004),
    ], 6, 25)
    assert.equal(ajoutees, 2)
    const nouvelles = await lignes(db, `
      select c.siren, c.name, c.city, sc.rank, sc.relevance_reason, sc.decision, e.statut
        from search_companies sc join companies c on c.id = sc.company_id
        join preparation_elements e on e.search_company_id = sc.id
       where sc.search_id = $1 and sc.rank > 2 order by sc.rank`, [rid])
    assert.deepEqual(nouvelles.map((n) => [n.siren, n.rank, n.decision, n.statut]), [
      ['555000001', 3, 'pending', 'en_attente'],
      ['555000004', 4, 'pending', 'en_attente'],
    ])
    assert.equal(nouvelles[0].name, 'Société 555000001', 'la première occurrence fait foi')
    assert.equal(nouvelles[0].relevance_reason, 'Cabinets d’expertise comptable, 10 à 19 salariés, à Lyon.')
    let p = await prep(db, pid)
    assert.equal(p.a_elargir, false)
    assert.equal(p.page_suivante, 6)
    assert.equal(p.rayon_km, null, 'même rayon que le profil : rien d’élargi')
    assert.equal(p.elargissements, 0)

    // Jamais plus étroit que le profil, jamais un rayon inconnu.
    await toutConclure(db, pid, 'sans_adresse')
    await assert.rejects(ajouter(db, pid, [], 1, 10), /rayon_invalide/)
    await assert.rejects(ajouter(db, pid, [], 1, 100), /rayon_invalide/)
    await assert.rejects(ajouter(db, pid, [], 1, null), /rayon_invalide/)
    await assert.rejects(ajouter(db, pid, { siren: '1' }, 1, 25), /entreprises_invalides/)
    await assert.rejects(ajouter(db, pid, [], 0, 25), /page_invalide/)

    // Rien de nouveau à 50 km pour l'instant, zone non épuisée : on continue.
    assert.equal(await ajouter(db, pid, [entreprise(dejaLa)], 5, 50), 0)
    p = await prep(db, pid)
    assert.equal(p.rayon_km, 50)
    assert.equal(p.elargissements, 1)
    assert.equal(p.page_suivante, 5)
    assert.equal(p.a_elargir, true)
    assert.equal(p.statut, 'en_cours')

    // Le plafond n'est jamais dépassé.
    await db.query('update preparations_adresses set plafond_entreprises = 5, objectif = 5 where id = $1', [pid])
    assert.equal(await ajouter(db, pid, [entreprise(555000010), entreprise(555000011), entreprise(555000012)], 6, 50), 1)
    assert.equal((await elements(db, pid)).length, 5)

    // Plafond atteint et plus rien à examiner : terminée. La relance de la
    // personne rouvre au plafond de son offre (100 en gratuit).
    await toutConclure(db, pid, 'sans_adresse')
    p = await prep(db, pid)
    assert.equal(p.statut, 'terminee')
    assert.equal(p.motif_fin, 'plafond_atteint')
    await enTantQue(db, A, () => db.query('select public.relancer_preparation($1)', [rid]))
    p = await prep(db, pid)
    assert.equal(p.plafond_entreprises, 100)
    assert.equal(p.a_elargir, true)

    // Zone épuisée et plus rien à examiner : terminée.
    assert.equal(await ajouter(db, pid, [], 9, 50, true), 0)
    p = await prep(db, pid)
    assert.equal(p.statut, 'terminee')
    assert.equal(p.motif_fin, 'zone_epuisee')
    assert.equal(p.zone_epuisee, true)
    // Une préparation close n'ajoute plus rien.
    assert.equal(await ajouter(db, pid, [entreprise(555000020)], 10, 50), 0)

    // Recherche France entière : jamais de rayon.
    const nat = await recherche(db, A, 0, { nationale: true })
    const pn = await demarrer(db, A, nat.rid)
    await assert.rejects(ajouter(db, pn, [], 5, 10), /rayon_invalide/)
    assert.equal(await ajouter(db, pn, [entreprise(555000030)], 6, null), 1)
  } finally {
    await db.close()
  }
})

test('relancer : objectif relevé d’un pas dans le plafond, plafond suivant l’offre, refus lisibles', async () => {
  const db = await base()
  try {
    const A = await compte(db, id(1))
    const { rid } = await recherche(db, A, 20)
    const pid = await demarrer(db, A, rid)
    const relancer = () => enTantQue(db, A, () => val(db, 'select public.relancer_preparation($1)', [rid]))

    // En cours : rien à relever, rien de compté.
    assert.equal(await relancer(), pid)
    assert.equal(await val(db, 'select public.lancements_du_jour($1)', [A]), 1)

    // Objectif atteint avec des entreprises encore en attente.
    await db.query('update preparations_adresses set objectif = 2 where id = $1', [pid])
    const [e1, e2] = await reserver(db, 2, pid)
    await terminer(db, e1.element_id, 'prete', { nature: 'publiee' })
    await terminer(db, e2.element_id, 'prete', { nature: 'publiee' })
    assert.equal((await prep(db, pid)).statut, 'terminee')

    assert.equal(await relancer(), pid)
    let p = await prep(db, pid)
    assert.equal(p.statut, 'en_cours')
    assert.equal(p.termine_le, null)
    assert.equal(p.motif_fin, null)
    assert.equal(p.objectif, 17, 'deux prêtes, plus un pas de 15')
    assert.equal(p.plafond_entreprises, 100)
    assert.equal(await val(db, 'select public.lancements_du_jour($1)', [A]), 2)

    // Un pass acheté depuis : le pas et le plafond suivent l'offre du moment.
    await db.query("update preparations_adresses set statut = 'terminee', termine_le = now(), motif_fin = 'objectif_atteint' where id = $1", [pid])
    await pass(db, A, 'annee', { total: 1000 })
    await relancer()
    p = await prep(db, pid)
    assert.equal(p.plafond_entreprises, 400)
    assert.equal(p.objectif, 77)

    // Plus rien à examiner et la zone est épuisée : refusé, sans compter.
    await toutConclure(db, pid, 'sans_adresse')
    assert.equal((await prep(db, pid)).a_elargir, true)
    await ajouter(db, pid, [], 5, 25, true)
    assert.equal((await prep(db, pid)).motif_fin, 'zone_epuisee')
    await assert.rejects(relancer(), /preparation_epuisee/)
    assert.equal(await val(db, 'select public.lancements_du_jour($1)', [A]), 3)

    // Sans compte connecté, ou pour une recherche qui n'est pas prête : refusé.
    await assert.rejects(db.query('select public.relancer_preparation($1)', [rid]), /authentication_required/)
    await db.query("update searches set status = 'running' where id = $1", [rid])
    await assert.rejects(relancer(), /search_not_found/)
  } finally {
    await db.close()
  }
})

test('droits : lecture cloisonnée par compte, aucune écriture cliente, fonctions serveur fermées au navigateur', async () => {
  const db = await base()
  try {
    const [A, B] = [id(1), id(2)]
    await compte(db, A)
    await compte(db, B)
    const ra = await recherche(db, A, 2)
    const rb = await recherche(db, B, 3)
    const pa = await demarrer(db, A, ra.rid)
    const pb = await demarrer(db, B, rb.rid)

    const privilege = (role, signature) => val(db, 'select has_function_privilege($1, $2, \'execute\')', [role, signature])
    for (const signature of [
      'public.demarrer_preparation(uuid, uuid)',
      'public.reserver_elements_preparation(integer, uuid)',
      'public.terminer_element_preparation(bigint, text, text, text, timestamptz, text)',
      'public.prendre_preparations_a_elargir(integer)',
      'public.clore_zone_preparation(uuid)',
      'public.reserver_session_smtp_preparation(uuid, integer, integer, integer)',
      'public.noter_depense_preparation(uuid, numeric)',
      'public.depense_preparation_du_jour(uuid)',
      'public.ajouter_entreprises_preparation(uuid, jsonb, integer, integer, boolean)',
    ]) {
      assert.equal(await privilege('service_role', signature), true, signature)
      assert.equal(await privilege('authenticated', signature), false, signature)
      assert.equal(await privilege('anon', signature), false, signature)
    }
    for (const signature of ['public.recompter_preparation(uuid)', 'public.preparation_payante(uuid)', 'public.lancements_du_jour(uuid)',
      'public.adresses_restantes(uuid)', 'public.entreprise_retenue_ailleurs(uuid, uuid, uuid)', 'public.attente_imposee(text)']) {
      assert.equal(await privilege('authenticated', signature), false, signature)
      assert.equal(await privilege('anon', signature), false, signature)
    }
    assert.equal(await privilege('authenticated', 'public.relancer_preparation(uuid)'), true)
    assert.equal(await privilege('anon', 'public.relancer_preparation(uuid)'), false)

    await db.exec('set role authenticated')
    try {
      await db.query("select set_config('spontaneo.test_uid', $1, false)", [A])
      assert.deepEqual((await lignes(db, 'select id from preparations_adresses')).map((r) => r.id), [pa])
      assert.equal((await lignes(db, 'select id from preparation_elements')).length, 2)
      assert.equal((await lignes(db, 'select id from preparation_elements where preparation_id = $1', [pb])).length, 0)

      // Aucune écriture : ni compteur, ni statut, ni élément, ni suppression.
      await assert.rejects(db.query('update preparations_adresses set objectif = 400 where id = $1', [pa]), /permission denied/)
      await assert.rejects(db.query("update preparation_elements set statut = 'prete', nature = 'publiee'"), /permission denied/)
      await assert.rejects(db.query('delete from preparation_elements'), /permission denied/)
      await assert.rejects(db.query(`insert into preparations_adresses(user_id, search_id, objectif, plafond_entreprises)
                                     values ($1, $2, 1, 1)`, [A, rb.rid]), /permission denied/)
      // Les fonctions serveur restent hors de portée, même connecté.
      await assert.rejects(db.query('select public.demarrer_preparation($1, $2)', [A, ra.rid]), /permission denied/)
      await assert.rejects(db.query('select * from public.reserver_elements_preparation(5)'), /permission denied/)
      // La recherche d'un autre compte ne se relance pas.
      await assert.rejects(db.query('select public.relancer_preparation($1)', [rb.rid]), /search_not_found/)
      assert.equal(await val(db, 'select public.relancer_preparation($1)', [ra.rid]), pa)

      await db.query("select set_config('spontaneo.test_uid', $1, false)", [B])
      assert.deepEqual((await lignes(db, 'select id from preparations_adresses')).map((r) => r.id), [pb])
      assert.equal((await lignes(db, 'select id from preparation_elements')).length, 3)
    } finally {
      await db.exec('reset role')
      await db.query("select set_config('spontaneo.test_uid', '', false)")
    }

    await db.exec('set role anon')
    try {
      await assert.rejects(db.query('select id from preparations_adresses'), /permission denied/)
      await assert.rejects(db.query('select public.relancer_preparation($1)', [ra.rid]), /permission denied/)
    } finally {
      await db.exec('reset role')
    }

    // Le compte effacé emporte sa préparation et ses éléments.
    await db.query('delete from searches where user_id = $1', [A])
    assert.equal(await val(db, 'select count(*)::int from preparations_adresses where user_id = $1', [A]), 0)
    assert.equal(await val(db, 'select count(*)::int from preparation_elements where preparation_id = $1', [pa]), 0)
  } finally {
    await db.close()
  }
})

// ——— Défauts relevés en revue (08/10) ———

test('supprimer son profil ne rend aucun lancement ; sans adresse à payer, rien ne se prépare', async () => {
  const db = await base()
  try {
    const A = await compte(db, id(1))
    for (let i = 0; i < 3; i++) await demarrer(db, A, (await recherche(db, A, 2)).rid)
    assert.equal(await val(db, 'select public.lancements_du_jour($1)', [A]), 3)

    // La personne supprime ses profils (politique candidate_profiles_delete_own) :
    // recherches et préparations partent avec eux, pas les lancements.
    await db.exec('set role authenticated')
    try {
      await db.query("select set_config('spontaneo.test_uid', $1, false)", [A])
      await db.query('delete from candidate_profiles where user_id = $1', [A])
    } finally {
      await db.exec('reset role')
      await db.query("select set_config('spontaneo.test_uid', '', false)")
    }
    assert.equal(await val(db, 'select count(*)::int from preparations_adresses where user_id = $1', [A]), 0)
    assert.equal(await val(db, 'select public.lancements_du_jour($1)', [A]), 3, 'le journal ne dépend que du compte')
    const nouvelle = await recherche(db, A, 2)
    await assert.rejects(demarrer(db, A, nouvelle.rid), /trop_de_preparations/)
    await assert.rejects(enTantQue(db, A, () => db.query('select public.relancer_preparation($1)', [nouvelle.rid])), /trop_de_preparations/)

    // Compte gratuit dont les dix adresses sont prises : aucune préparation,
    // ni à la création ni à la relance, et aucun lancement compté.
    const B = await compte(db, id(2))
    await db.query('update pack_entitlements set credits_used = credits_total where user_id = $1', [B])
    const rb = await recherche(db, B, 3)
    await assert.rejects(demarrer(db, B, rb.rid), /insufficient_or_expired_credits/)
    await assert.rejects(enTantQue(db, B, () => db.query('select public.relancer_preparation($1)', [rb.rid])), /insufficient_or_expired_credits/)
    assert.equal(await val(db, 'select public.lancements_du_jour($1)', [B]), 0)

    // Une adresse restante : l'objectif ne prépare que de quoi choisir (trois
    // cartes), pas quinze ; quatre restantes : huit.
    await db.query('update pack_entitlements set credits_used = credits_total - 1 where user_id = $1', [B])
    assert.equal((await prep(db, await demarrer(db, B, rb.rid))).objectif, 3)
    const C = await compte(db, id(3))
    await db.query('update pack_entitlements set credits_used = credits_total - 4 where user_id = $1', [C])
    assert.equal((await prep(db, await demarrer(db, C, (await recherche(db, C, 2)).rid))).objectif, 8)

    // Les lancements d'un compte effacé partent avec lui.
    await db.query('delete from auth.users where id = $1', [C])
    assert.equal(await val(db, 'select count(*)::int from preparation_lancements where user_id = $1', [C]), 0)
  } finally {
    await db.close()
  }
})

test('une attente imposée ne coûte pas d’essai ; cinquante au plus ; la relance redonne leur chance aux sorties en erreur', async () => {
  const db = await base()
  try {
    const A = await compte(db, id(1))
    const { rid } = await recherche(db, A, 2)
    const pid = await demarrer(db, A, rid)
    const echeoir = (eid) => db.query("update preparation_elements set prochain_essai_le = now() - interval '1 second' where id = $1", [eid])
    const [premier] = await reserver(db, 1, pid)
    const eid = premier.element_id
    // Dix passages qui attendent le vérificateur : aucun essai perdu.
    for (let i = 0; i < 10; i++) {
      await terminer(db, eid, 'a_reprendre', { motif: 'verification_en_attente' })
      await echeoir(eid)
      const [repris] = await reserver(db, 1, pid)
      assert.equal(repris.element_id, eid)
    }
    let [ligne] = await lignes(db, 'select * from preparation_elements where id = $1', [eid])
    assert.deepEqual([ligne.statut, ligne.essais, ligne.attentes], ['en_cours', 1, 10])
    for (const motif of ['quota_verificateur', 'quota_preparation', 'budget_du_jour_atteint', 'recherche_indisponible', 'temps_manquant']) {
      await terminer(db, eid, 'a_reprendre', { motif })
      await echeoir(eid)
      await reserver(db, 1, pid)
    }
    ;[ligne] = await lignes(db, 'select * from preparation_elements where id = $1', [eid])
    assert.equal(ligne.essais, 1, 'quota, budget, moteur en panne, temps : des attentes, pas des échecs')
    // Une vraie panne, elle, use un essai.
    await terminer(db, eid, 'a_reprendre', { motif: 'panne_passagere' })
    ;[ligne] = await lignes(db, 'select * from preparation_elements where id = $1', [eid])
    assert.equal(ligne.essais, 1)
    await echeoir(eid)
    await reserver(db, 1, pid)
    ;[ligne] = await lignes(db, 'select * from preparation_elements where id = $1', [eid])
    assert.equal(ligne.essais, 2)

    // Cinquante attentes : l'attente qui ne finit jamais finit quand même.
    await db.query('update preparation_elements set attentes = 49 where id = $1', [eid])
    await terminer(db, eid, 'a_reprendre', { motif: 'verification_en_attente' })
    ;[ligne] = await lignes(db, 'select * from preparation_elements where id = $1', [eid])
    assert.deepEqual([ligne.statut, ligne.motif], ['erreur', 'attentes_max'])

    // L'autre entreprise : six vrais essais, erreur. La préparation se termine.
    const [second] = await reserver(db, 1, pid)
    await db.query('update preparation_elements set essais = 6 where id = $1', [second.element_id])
    await terminer(db, second.element_id, 'a_reprendre', { motif: 'panne_passagere' })
    await db.query('update preparations_adresses set zone_epuisee = true where id = $1', [pid])
    await db.query('select public.recompter_preparation($1)', [pid])
    assert.equal((await prep(db, pid)).statut, 'terminee')

    // La personne relance : ses deux entreprises repartent, compteurs à zéro.
    await enTantQue(db, A, () => db.query('select public.relancer_preparation($1)', [rid]))
    const apres = await elements(db, pid)
    assert.deepEqual(apres.map((e) => [e.statut, e.essais, e.attentes, e.motif]), [['en_attente', 0, 0, null], ['en_attente', 0, 0, null]])
    assert.equal((await prep(db, pid)).statut, 'en_cours')
  } finally {
    await db.close()
  }
})

test('une attente commune à tous ne fait pas élargir la zone', async () => {
  const db = await base()
  try {
    const A = await compte(db, id(1))
    const { rid } = await recherche(db, A, 3)
    const pid = await demarrer(db, A, rid)
    const pris = await reserver(db, 3, pid)
    await terminer(db, pris[0].element_id, 'sans_adresse')
    await terminer(db, pris[1].element_id, 'prete', { nature: 'publiee' })
    const motifs = ['verification_en_attente', 'quota_verificateur', 'quota_preparation', 'budget_du_jour_atteint',
      'recherche_indisponible', 'panne_passagere', 'temps_manquant']
    for (const motif of motifs) {
      const [etat] = await lignes(db, 'select statut from preparation_elements where id = $1', [pris[2].element_id])
      if (etat.statut !== 'en_cours') {
        await db.query("update preparation_elements set prochain_essai_le = now() - interval '1 second' where id = $1", [pris[2].element_id])
        await reserver(db, 1, pid)
      }
      await terminer(db, pris[2].element_id, 'a_reprendre', { motif })
      const p = await prep(db, pid)
      assert.equal(p.a_elargir, false, `${motif} : les entreprises nouvelles y buteraient de même`)
      assert.equal(p.statut, 'en_cours')
    }
  } finally {
    await db.close()
  }
})

test('élargir : le mode de la préparation tient même si le profil change ; un bail fait tourner la file ; une zone se clôt', async () => {
  const db = await base()
  try {
    const A = await compte(db, id(1))
    const { rid } = await recherche(db, A, 1, { rayon: 10 })
    const pid = await demarrer(db, A, rid)
    assert.equal((await prep(db, pid)).rayon_depart_km, 10)
    await toutConclure(db, pid, 'sans_adresse')
    assert.equal(await ajouter(db, pid, [entreprise(555100001)], 1, 25), 1)
    assert.equal((await prep(db, pid)).rayon_km, 25)

    // La personne passe son profil en France entière : l'élargissement
    // continue au rayon de la préparation, sans rayon_invalide.
    await db.query('update candidate_profiles set nationwide = true, radius_km = null where user_id = $1', [A])
    await toutConclure(db, pid, 'sans_adresse')
    assert.equal(await ajouter(db, pid, [entreprise(555100002)], 1, 50), 1)
    assert.equal((await prep(db, pid)).rayon_km, 50)
    await assert.rejects(ajouter(db, pid, [], 1, null), /rayon_invalide/, 'jamais la France entière d’office')

    // La file : deux préparations à élargir, chacune prise comme un bail.
    await toutConclure(db, pid, 'sans_adresse')
    const autre = await demarrer(db, A, (await recherche(db, A, 0)).rid)
    const prendre = (n) => lignes(db, 'select * from public.prendre_preparations_a_elargir($1)', [n])
    const premiere = await prendre(1)
    assert.equal(premiere.length, 1)
    const seconde = await prendre(1)
    assert.equal(seconde.length, 1)
    assert.notEqual(seconde[0].id, premiere[0].id, 'une préparation en échec laisse passer la suivante')
    assert.equal((await prendre(5)).length, 0, 'baux en cours : rien à reprendre avant trois minutes')
    assert.deepEqual([premiere[0].id, seconde[0].id].sort(), [pid, autre].sort())
    assert.ok(Object.hasOwn(premiere[0], 'rayon_depart_km'))
    await assert.rejects(prendre(0), /limite_invalide/)

    // Élargissement impossible pour de bon : la zone est dite épuisée.
    await db.query('select public.clore_zone_preparation($1)', [pid])
    const close = await prep(db, pid)
    assert.deepEqual([close.statut, close.motif_fin, close.zone_epuisee, close.a_elargir], ['terminee', 'zone_epuisee', true, false])
  } finally {
    await db.close()
  }
})

test('le budget de la préparation : sessions SMTP par jour, par compte et une par minute ; dollars par jour et par compte', async () => {
  const db = await base()
  try {
    const [A, B] = [id(1), id(2)]
    await compte(db, A)
    await compte(db, B)
    const reserverSession = (uid, produit = 3, compteMax = 2, intervalle = 60) => val(db,
      'select public.reserver_session_smtp_preparation($1, $2, $3, $4)', [uid, produit, compteMax, intervalle])
    const vieillir = () => db.query("update preparation_consommation set cree_le = cree_le - interval '2 minutes'")
    assert.equal(await reserverSession(A), 'ok')
    assert.equal(await reserverSession(B), 'cadence', 'une session de préparation par minute, pour tout le produit')
    await vieillir()
    assert.equal(await reserverSession(A), 'ok')
    await vieillir()
    assert.equal(await reserverSession(A), 'quota', 'deux par compte')
    assert.equal(await reserverSession(B), 'ok')
    await vieillir()
    assert.equal(await reserverSession(B), 'quota', 'trois pour tout le produit')
    // Vingt-quatre heures glissantes : la place revient.
    await db.query("update preparation_consommation set cree_le = cree_le - interval '25 hours'")
    assert.equal(await reserverSession(A), 'ok')
    await assert.rejects(reserverSession(A, 1000), /limite_invalide/)
    await assert.rejects(reserverSession(null), /authentication_required/)

    await db.query('select public.noter_depense_preparation($1, $2)', [A, 0.003])
    await db.query('select public.noter_depense_preparation($1, $2)', [B, 0.001])
    await db.query('select public.noter_depense_preparation($1, 0)', [B])
    const [depense] = await lignes(db, 'select * from public.depense_preparation_du_jour($1)', [A])
    assert.deepEqual([Number(depense.produit), Number(depense.compte)], [0.004, 0.003])
    await assert.rejects(db.query('select public.noter_depense_preparation($1, $2)', [A, -1]), /cout_invalide/)

    // Un compte effacé : sa consommation compte encore pour la journée du produit.
    await db.query('delete from auth.users where id = $1', [B])
    const [apres] = await lignes(db, 'select * from public.depense_preparation_du_jour($1)', [A])
    assert.equal(Number(apres.produit), 0.004)
  } finally {
    await db.close()
  }
})

test('tour de rôle par compte : trois recherches d’un compte ne valent pas trois parts', async () => {
  const db = await base()
  try {
    const [A, B] = [id(1), id(2)]
    await compte(db, A)
    await compte(db, B)
    for (let i = 0; i < 3; i++) await demarrer(db, A, (await recherche(db, A, 3)).rid)
    await demarrer(db, B, (await recherche(db, B, 3)).rid)
    const pris = await reserver(db, 4)
    const parCompte = {}
    for (const e of pris) parCompte[e.user_id] = (parCompte[e.user_id] || 0) + 1
    assert.deepEqual(parCompte, { [A]: 2, [B]: 2 })
  } finally {
    await db.close()
  }
})

test('portail : le site carrières est écrit sur la fiche ; une entreprise déjà retenue ailleurs n’est pas préparée', async () => {
  const db = await base()
  try {
    const A = await compte(db, id(1))
    const { rid, liens } = await recherche(db, A, 3)
    const pid = await demarrer(db, A, rid)
    const [e1, e2] = await reserver(db, 2, pid)
    const conclurePortail = (eid, lien) => db.query(
      'select public.terminer_element_preparation($1, $2, null, $3, null, $4)', [eid, 'portail', 'portail', lien])
    await conclurePortail(e1.element_id, 'https://emplois.exemple.fr/offres')
    await conclurePortail(e2.element_id, 'rh@exemple.fr')
    const portails = await lignes(db, 'select portail_url from search_companies where id = any($1::uuid[]) order by rank',
      [[e1.search_company_id, e2.search_company_id]])
    assert.deepEqual(portails.map((l) => l.portail_url), ['https://emplois.exemple.fr/offres', null], 'jamais une adresse à la place d’un lien')

    // Un second dossier sur les mêmes entreprises : celle gardée dans le
    // premier ne revient pas en carte, et l'élargissement ne la rajoute pas.
    await db.query("update search_companies set decision = 'kept' where id = $1", [liens[2]])
    const siren = await val(db, 'select c.siren from search_companies sc join companies c on c.id = sc.company_id where sc.id = $1', [liens[2]])
    const dossierBis = async () => {
      const autre = await val(db, `
        insert into searches(user_id, candidate_profile_id, status)
        select user_id, candidate_profile_id, 'ready' from searches where id = $1 returning id`, [rid])
      await db.query(`insert into search_companies(search_id, company_id, relevance_reason, rank)
                      select $1, company_id, relevance_reason, rank from search_companies
                       where search_id = $2 and company_id <> (select company_id from search_companies where id = $3)`,
      [autre, rid, liens[2]])
      return autre
    }
    const second = await dossierBis()
    await db.query(`insert into search_companies(search_id, company_id, relevance_reason, rank)
                    select $1, company_id, relevance_reason, 99 from search_companies where id = $2`, [second, liens[2]])
    const p2 = await demarrer(db, A, second)
    assert.equal((await elements(db, p2)).length, 2, 'l’entreprise gardée ailleurs n’est pas préparée')
    const troisieme = await dossierBis()
    const p3 = await demarrer(db, A, troisieme)
    await toutConclure(db, p3, 'sans_adresse')
    assert.equal(await ajouter(db, p3, [entreprise(siren), entreprise(555200001)], 5, 25), 1)
  } finally {
    await db.close()
  }
})

test('le cache commun : provenances de la recherche élargie datées, mémoire de reprise sans adresse', async () => {
  const db = await base()
  try {
    const ligne = (champs) => db.query(`
      insert into adresses_entreprises(siren, statut, email, site, etape, nature, verifie_le, reprise, expire_le)
      values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, now() + interval '1 day')`,
    [champs.siren, champs.statut, champs.email ?? null, champs.site ?? null, champs.etape ?? 'recherche_web', champs.nature ?? null,
      champs.verifie_le ?? null, champs.reprise === undefined ? null : JSON.stringify(champs.reprise)])
    const maintenant = new Date().toISOString()
    await ligne({ siren: '100000001', statut: 'trouvee', email: 'contact@exemple.fr', nature: 'verifiee_web', verifie_le: maintenant })
    await ligne({ siren: '100000002', statut: 'trouvee', email: 'contact@groupe.fr', nature: 'verifiee_groupe', verifie_le: maintenant })
    await assert.rejects(ligne({ siren: '100000003', statut: 'trouvee', email: 'contact@exemple.fr', nature: 'verifiee_web' }), /confirmation_datee/)
    await ligne({ siren: '100000004', statut: 'en_suspens', reprise: { recherche_web: 'sans_site', elargie: 'non_conclue' } })
    await ligne({ siren: '100000005', statut: 'en_suspens', site: 'https://www.exemple.fr', etape: 'site', reprise: { deduction: 'aucune_valide' } })
    await assert.rejects(ligne({ siren: '100000006', statut: 'en_suspens' }), /suspens_site/, 'ni site ni mémoire : rien à garder')
    await assert.rejects(ligne({ siren: '100000007', statut: 'en_suspens', reprise: { adresse: 'rh@exemple.fr' } }), /reprise_check/)
    await assert.rejects(ligne({ siren: '100000008', statut: 'en_suspens', reprise: { deduction: 'rh@exemple.fr' } }), /reprise_check/)
    await assert.rejects(ligne({ siren: '100000009', statut: 'introuvable', reprise: { elargie: 'non_conclue' } }), /reprise_check/)
  } finally {
    await db.close()
  }
})
