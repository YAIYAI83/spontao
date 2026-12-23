import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

// Migration 031 éprouvée dans PostgreSQL (PGlite) : cache des adresses v2,
// journal des coûts, script d'activation et débit unique d'une entreprise
// gardée dans deux dossiers d'un même compte.
//
// La recherche d'adresse se fait entreprise par entreprise (discover-contact) :
// 031 ne crée ni table de lot, ni file, ni fonction ouverte au navigateur, et
// reste applicable sans pg_cron, pg_net ni Vault — PGlite n'en a aucun.
const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')

const lire = (nom) => readFileSync(new URL(`../migrations/${nom}`, import.meta.url), 'utf8')
const migration = lire('202610010031_adresses_v2_smtp.sql')
const cache013 = lire('202609230013_address_cache_and_costs.sql')

function fonction(texte, nom) {
  const debut = texte.indexOf(`create or replace function public.${nom}(`)
  assert.notEqual(debut, -1, `${nom} absente`)
  const fin = texte.indexOf('\n$$;', debut)
  return texte.slice(debut, fin + 4)
}

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const PROPRIETAIRE = id(1)
const AUTRE = id(2)

async function preparerBase() {
  const db = new PGlite()
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key);

    -- Ce que fait Supabase : tout droit de table à anon et authenticated ; et
    -- 011 : les fonctions naissent fermées.
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

    create type public.company_decision as enum ('pending', 'kept', 'removed');
    create type public.contact_status as enum ('unverified', 'verified', 'risky', 'invalid', 'published');
    create table public.searches (
      id uuid primary key,
      user_id uuid not null references auth.users(id) on delete cascade
    );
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
    -- enregistrer_adresse_trouvee déclare un pack_entitlements%rowtype :
    -- PL/pgSQL le résout dès la création de la fonction.
    create table public.pack_entitlements (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references auth.users(id) on delete cascade,
      credits_total integer not null,
      credits_used integer not null default 0,
      starts_at timestamptz not null default now() - interval '1 day',
      expires_at timestamptz not null
    );
  `)
  await db.exec(cache013)
  await db.exec(`alter table public.adresses_entreprises
    add column portail_url text check (portail_url is null or portail_url ~ '^https?://');`)
  await db.query('insert into auth.users values ($1), ($2)', [PROPRIETAIRE, AUTRE])
  return db
}

const appliquer = (db) => db.exec(migration)

async function recherche(db, numero, proprietaire, entreprises) {
  await db.query('insert into searches values ($1, $2)', [id(numero), proprietaire])
  for (const [rang, e] of entreprises.entries()) {
    const sc = id(numero * 100 + rang + 1)
    await db.query(`insert into search_companies(id, search_id, decision, rank, portail_url, sans_adresse_le)
                    values ($1, $2, $3, $4, $5, $6)`,
    [sc, id(numero), e.decision || 'kept', rang + 1, e.portail || null, e.sansAdresse ? new Date() : null])
    if (e.contact) {
      await db.query('insert into contacts(search_company_id, email, verification_status) values ($1, $2, $3)',
        [sc, `contact${rang}@exemple.fr`, e.contact])
    }
  }
}

test('031 garde la ligne de cache existante et refuse ce que le contrat interdit', async () => {
  const db = await preparerBase()
  try {
    // Les trois lignes de production sont de cette forme : trouvée, étape site.
    await db.query(`insert into adresses_entreprises(siren, statut, email, source_url, site, etape, expire_le)
                    values ('111111111', 'trouvee', 'recrutement@ancien.fr', 'https://ancien.fr/contact',
                            'ancien.fr', 'site', now() + interval '90 days')`)
    await db.query("insert into recherches_adresses(siren, etape, trouvee) values ('111111111', 'site', true)")
    await appliquer(db)

    const ancienne = await db.query("select nature, version_site, preuve_site, verifie_le from adresses_entreprises where siren = '111111111'")
    assert.deepEqual(ancienne.rows[0], { nature: null, version_site: 1, preuve_site: null, verifie_le: null })

    const cache = (siren, champs) => db.query(`
      insert into adresses_entreprises(siren, statut, email, etape, nature, version_site, preuve_site, verifie_le, expire_le)
      values ($1, $2, $3, $4, $5, $6, $7, $8, now() + interval '30 days')`,
    [siren, champs.statut || 'trouvee', 'email' in champs ? champs.email : 'rh@exemple.fr', champs.etape || 'site',
      champs.nature ?? null, champs.version ?? 2, champs.preuve ?? null, champs.verifieLe ?? null])

    await cache('222222222', { etape: 'deduction_smtp', nature: 'verifiee_smtp', preuve: 'siren', verifieLe: new Date() })
    await cache('222222223', { etape: 'recherche_web', nature: 'publiee_verifiee', preuve: 'recherche', verifieLe: new Date() })
    await cache('222222224', { nature: 'publiee_groupe', preuve: 'siren_parent' })
    await cache('222222225', { statut: 'introuvable', email: null, etape: 'site' })

    await assert.rejects(cache('333333331', { statut: 'introuvable', email: null, nature: 'publiee' }),
      /adresses_entreprises_introuvable_sans_nature/)
    await assert.rejects(cache('333333332', { etape: 'deduction_smtp', nature: 'verifiee_smtp' }),
      /adresses_entreprises_confirmation_datee/)
    await assert.rejects(cache('333333333', { nature: 'publiee_verifiee' }), /adresses_entreprises_confirmation_datee/)
    await assert.rejects(cache('333333334', { nature: 'devinee' }), /adresses_entreprises_nature_check/)
    await assert.rejects(cache('333333335', { version: 3 }), /adresses_entreprises_version_site_check/)
    // OpenStreetMap n'est jamais une preuve : n'importe qui le modifie.
    await assert.rejects(cache('333333336', { preuve: 'osm' }), /adresses_entreprises_preuve_site_check/)
    await assert.rejects(cache('333333337', { etape: 'smtp' }), /adresses_entreprises_etape_check/)

    const journal = (etape, motif) =>
      db.query("insert into recherches_adresses(siren, etape, trouvee, motif) values ('222222222', $1, false, $2)", [etape, motif])
    for (const etape of ['deduction_smtp', 'aiguillage', 'recherche_web', 'smtp']) await journal(etape, null)
    await journal('smtp', 'catch_all')
    await journal('smtp', 'smtp:429')
    await assert.rejects(journal('inventee', null), /recherches_adresses_etape_check/)
    // Le journal ne reçoit jamais une adresse, ni même un domaine.
    await assert.rejects(journal('smtp', 'rh@exemple.fr'), /recherches_adresses_motif_check/)
    await assert.rejects(journal('smtp', 'exemple.fr'), /recherches_adresses_motif_check/)
    await assert.rejects(journal('smtp', 'Catch_All'), /recherches_adresses_motif_check/)

    const noms = await db.query(`
      select conname from pg_constraint
       where conrelid in ('public.adresses_entreprises'::regclass, 'public.recherches_adresses'::regclass)
         and contype = 'c' and conname in (
           'adresses_entreprises_nature_check', 'adresses_entreprises_version_site_check',
           'adresses_entreprises_preuve_site_check', 'adresses_entreprises_introuvable_sans_nature',
           'adresses_entreprises_confirmation_datee', 'adresses_entreprises_etape_check',
           'recherches_adresses_etape_check', 'recherches_adresses_motif_check')`)
    assert.equal(noms.rows.length, 8, 'les contraintes portent les noms du contrat')
  } finally {
    await db.close()
  }
})

test('031 refuse de s’appliquer si une contrainte inattendue garde encore l’étape', async () => {
  const db = await preparerBase()
  try {
    await db.exec(`alter table adresses_entreprises add constraint etape_ancienne check (etape <> 'hunter')`)
    await assert.rejects(appliquer(db), /contrainte_etape_inattendue_sur_adresses_entreprises/)
  } finally {
    await db.close()
  }
})

test('031 refuse de s’appliquer si une contrainte inattendue garde encore le statut du cache', async () => {
  const db = await preparerBase()
  try {
    await db.exec(`alter table adresses_entreprises add constraint statut_ancien check (statut <> 'hunter')`)
    await assert.rejects(appliquer(db), /contrainte_statut_inattendue_sur_adresses_entreprises/)
  } finally {
    await db.close()
  }
})

test('cache : « en_suspens » garde un site prouvé un jour, jamais une adresse', async () => {
  const db = await preparerBase()
  try {
    await appliquer(db)
    const suspens = (siren, champs = {}) => db.query(`
      insert into adresses_entreprises(siren, statut, email, site, etape, nature, version_site, preuve_site, controle_smtp_le, expire_le)
      values ($1, 'en_suspens', $2, $3, $4, $5, 2, 'recherche', $6, now() + interval '1 day')`,
    [siren, champs.email ?? null, 'site' in champs ? champs.site : 'https://www.exemple.fr', champs.etape || 'recherche_web',
      champs.nature ?? null, champs.controle ?? null])
    await suspens('555555551')
    await suspens('555555552', { controle: new Date() })
    await assert.rejects(suspens('555555553', { site: null }), /adresses_entreprises_suspens_site/)
    await assert.rejects(suspens('555555554', { email: 'rh@exemple.fr' }), /check constraint/)
    await assert.rejects(suspens('555555555', { nature: 'publiee' }), /adresses_entreprises_suspens_site/)
    await assert.rejects(db.query(`insert into adresses_entreprises(siren, statut, email, etape, expire_le)
                                   values ('555555556', 'devine', null, 'site', now() + interval '1 day')`),
    /adresses_entreprises_statut_check/)
    // La conclusion de la reprise remplace la ligne en suspens.
    await db.query(`insert into adresses_entreprises(siren, statut, email, etape, nature, version_site, verifie_le, controle_smtp_le, expire_le)
                    values ('555555551', 'trouvee', 'rh@exemple.fr', 'recherche_web', 'publiee_verifiee', 2, now(), now(), now() + interval '30 days')
                    on conflict (siren) do update set statut = excluded.statut, email = excluded.email, site = null,
                      nature = excluded.nature, verifie_le = excluded.verifie_le, controle_smtp_le = excluded.controle_smtp_le,
                      expire_le = excluded.expire_le`)
    assert.equal((await db.query("select statut from adresses_entreprises where siren = '555555551'")).rows[0].statut, 'trouvee')
  } finally {
    await db.close()
  }
})

test('031 n’ouvre rien au navigateur et ne demande ni pg_cron, ni pg_net, ni Vault', async () => {
  // La recherche d'adresse passe par discover-contact, au rôle serveur : 031
  // n'a aucune raison de créer une table ni d'ouvrir une fonction au client.
  assert.doesNotMatch(migration, /create table/i, '031 ne crée aucune table')
  assert.doesNotMatch(migration, /to (anon|authenticated)\b/, '031 n’ouvre rien à anon ni à authenticated')
  assert.doesNotMatch(migration, /cron\.schedule|net\.http_post|vault\./, '031 reste applicable sans pg_cron, pg_net ni Vault')

  const db = await preparerBase()
  try {
    await appliquer(db)
    const droits = await db.query(`
      select has_function_privilege('anon', f, 'EXECUTE') as anon,
             has_function_privilege('authenticated', f, 'EXECUTE') as navigateur,
             has_function_privilege('service_role', f, 'EXECUTE') as serveur
        from (values ('public.enregistrer_adresse_trouvee(uuid,uuid,text,text,text,public.contact_status,text,text,timestamptz)'::regprocedure),
                     ('public.adresse_deja_payee(uuid,uuid)'::regprocedure)) x(f)`)
    assert.deepEqual(droits.rows, [
      { anon: false, navigateur: false, serveur: true },
      { anon: false, navigateur: false, serveur: true },
    ])
    const definer = await db.query(`select proname, prosecdef, proconfig from pg_proc
                                     where proname in ('enregistrer_adresse_trouvee', 'adresse_deja_payee') order by proname`)
    assert.deepEqual(definer.rows, [
      { proname: 'adresse_deja_payee', prosecdef: true, proconfig: ['search_path=public'] },
      { proname: 'enregistrer_adresse_trouvee', prosecdef: true, proconfig: ['search_path=public'] },
    ])
  } finally {
    await db.close()
  }
})

test('le script d’activation ne remet que les entreprises gardées sans aucun contact, et exige 031', async () => {
  const activation = readFileSync(new URL('../rapports/activation-adresses-v2.sql', import.meta.url), 'utf8')
  const db = await preparerBase()
  try {
    await recherche(db, 8, PROPRIETAIRE, [
      { sansAdresse: true }, // remise
      { sansAdresse: true, contact: 'unverified' }, // gardée pour mémoire : inchangée
      { sansAdresse: true, decision: 'removed' }, // écartée : inchangée
      {},
    ])
    await assert.rejects(db.exec(activation), /migration_031_absente/)
    await db.exec('rollback')
    await appliquer(db)
    // Cache commun : un échec v2 conclu au site sans vérificateur (retiré), un
    // échec v1 (gardé, la v2 l'ignore), un portail (gardé), une adresse jamais
    // jugée par le vérificateur (gardée : contrôlée à sa prochaine lecture) et
    // une adresse déjà jugée.
    const ligne = (siren, statut, etape, version, champs = {}) => db.query(`
      insert into adresses_entreprises(siren, statut, email, etape, version_site, portail_url, controle_smtp_le, expire_le)
      values ($1, $2, $3, $4, $5, $6, $7, now() + interval '30 days')`,
    [siren, statut, champs.email ?? null, etape, version, champs.portail ?? null, champs.controle ?? null])
    await ligne('444444441', 'introuvable', 'site', 2)
    await ligne('444444442', 'introuvable', 'site', 1)
    await ligne('444444443', 'introuvable', 'site', 2, { portail: 'https://jobs.exemple.fr' })
    await ligne('444444444', 'trouvee', 'site', 1, { email: 'rh@ancien.fr' })
    await ligne('444444445', 'trouvee', 'site', 2, { email: 'rh@juge.fr', controle: new Date() })
    const resultats = await db.exec(activation)
    const comptes = resultats.filter((r) => r.rows?.length).map((r) => r.rows[0])
    assert.deepEqual(comptes, [
      { a_remettre: 1, gardees_avec_contact_inchangees: 1, non_gardees_inchangees: 1 },
      { echecs_v2_site_a_retirer: 1, publiees_a_soumettre_au_verificateur: 1 },
      { restantes_a_remettre: 0, echecs_v2_site_restants: 0 },
    ])
    const restantes = await db.query('select siren from adresses_entreprises order by siren')
    assert.deepEqual(restantes.rows.map((r) => r.siren), ['444444442', '444444443', '444444444', '444444445'])
    const apres = await db.query('select id, sans_adresse_le is not null as rangee from search_companies where search_id = $1 order by rank', [id(8)])
    assert.deepEqual(apres.rows.map((r) => r.rangee), [false, true, true, false])
  } finally {
    await db.close()
  }
})

// ——— Une entreprise payée une fois par compte (enregistrer_adresse_trouvee) ———

async function baseDuDebit() {
  const db = new PGlite()
  await db.exec(`
    create schema auth;
    create table auth.users (id uuid primary key);
    create type public.company_decision as enum ('pending', 'kept', 'removed');
    create type public.contact_status as enum ('unverified', 'verified', 'risky', 'invalid', 'published');
    create table public.companies (id uuid primary key, siren text unique);
    create table public.searches (id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade);
    create table public.search_companies (
      id uuid primary key,
      search_id uuid not null references public.searches(id) on delete cascade,
      company_id uuid not null references public.companies(id),
      decision public.company_decision not null default 'kept',
      rank integer not null default 1
    );
    create table public.pack_entitlements (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references auth.users(id) on delete cascade,
      credits_total integer not null,
      credits_used integer not null default 0,
      starts_at timestamptz not null default now() - interval '1 day',
      expires_at timestamptz not null,
      created_at timestamptz not null default now()
    );
    create table public.contacts (
      id uuid primary key default gen_random_uuid(),
      search_company_id uuid not null unique references public.search_companies(id) on delete cascade,
      email text not null check (email = lower(email)),
      person_name text,
      role_label text,
      verification_status public.contact_status not null default 'unverified',
      verification_provider text,
      source_url text,
      verified_at timestamptz,
      pack_entitlement_id uuid references public.pack_entitlements(id) on delete set null,
      debite_le timestamptz
    );
  `)
  // Les définitions de 031, les dernières : celles qui tourneront.
  await db.exec(fonction(migration, 'adresse_deja_payee'))
  await db.exec(fonction(migration, 'enregistrer_adresse_trouvee'))
  return db
}

test('une même entreprise gardée dans deux dossiers du même compte n’est payée qu’une fois', async () => {
  const db = await baseDuDebit()
  try {
    const entreprise = id(70)
    await db.query('insert into auth.users values ($1), ($2)', [PROPRIETAIRE, AUTRE])
    await db.query("insert into companies values ($1, '999000003'), ($2, '552100554')", [entreprise, id(71)])
    await db.query('insert into searches values ($1, $2), ($3, $2), ($4, $5)', [id(81), PROPRIETAIRE, id(82), id(83), AUTRE])
    // Dossiers 1 et 2 du même compte, même entreprise ; une autre entreprise
    // dans le dossier 2 ; la même entreprise chez un autre compte.
    await db.query(`insert into search_companies(id, search_id, company_id) values
      ($1, $2, $3), ($4, $5, $3), ($6, $5, $7), ($8, $9, $3)`,
    [id(811), id(81), entreprise, id(821), id(82), id(822), id(71), id(831), id(83)])
    await db.query(`insert into pack_entitlements(id, user_id, credits_total, expires_at) values
      ($1, $2, 10, now() + interval '30 days'), ($3, $4, 10, now() + interval '30 days')`,
    [id(91), PROPRIETAIRE, id(92), AUTRE])

    const enregistrer = (utilisateur, lien, email, statut = 'published') => db.query(
      'select public.enregistrer_adresse_trouvee($1, $2, $3, null, null, $4, $5, null, null) as id',
      [utilisateur, lien, email, statut, 'site-officiel:publiee:site'])
    const credits = async (droit) => (await db.query('select credits_used from pack_entitlements where id = $1', [droit])).rows[0].credits_used

    await enregistrer(PROPRIETAIRE, id(811), 'RH@Exemple.fr')
    assert.equal(await credits(id(91)), 1)
    const premier = (await db.query('select debite_le, pack_entitlement_id from contacts where search_company_id = $1', [id(811)])).rows[0]

    // « Trouver le contact » dans le second dossier : la même entreprise sort
    // du cache commun ; elle n'est pas redébitée, et reste envoyable.
    await enregistrer(PROPRIETAIRE, id(821), 'recrutement@exemple.fr', 'verified')
    assert.equal(await credits(id(91)), 1, 'aucun second débit pour la même entreprise')
    const second = (await db.query(`select email, verification_status, debite_le, pack_entitlement_id
                                      from contacts where search_company_id = $1`, [id(821)])).rows[0]
    assert.equal(second.email, 'recrutement@exemple.fr')
    assert.equal(second.verification_status, 'verified')
    assert.deepEqual([second.debite_le, second.pack_entitlement_id], [premier.debite_le, premier.pack_entitlement_id],
      'rattachée au débit d’origine : engager_lot la laisse partir')
    // Rejouée, rien ne change.
    await enregistrer(PROPRIETAIRE, id(821), 'recrutement@exemple.fr', 'verified')
    assert.equal(await credits(id(91)), 1)

    // Une autre entreprise se paie normalement ; un autre compte paie la sienne.
    await enregistrer(PROPRIETAIRE, id(822), 'contact@autre.fr')
    assert.equal(await credits(id(91)), 2)
    await enregistrer(AUTRE, id(831), 'rh@exemple.fr')
    assert.equal(await credits(id(92)), 1, 'le paiement d’un autre compte ne vaut pas pour celui-ci')

    // Le lien d'un autre compte reste refusé.
    await assert.rejects(enregistrer(AUTRE, id(811), 'rh@exemple.fr'), /search_company_not_found/)
  } finally {
    await db.close()
  }
})

test('formule vide : l’entreprise déjà payée dans un autre dossier reste trouvable, sans crédit consommé', async () => {
  // Défaut du 02/10 : le crédit était exigé avant de savoir que l'adresse
  // était déjà payée. Gratuit, 10 adresses sur 10 : l'entreprise X payée dans
  // le dossier « stage » doit se rattacher dans le dossier « alternance ».
  const db = await baseDuDebit()
  try {
    const entreprise = id(70)
    await db.query('insert into auth.users values ($1), ($2)', [PROPRIETAIRE, AUTRE])
    await db.query("insert into companies values ($1, '999000003'), ($2, '552100554'), ($3, '732829320')",
      [entreprise, id(71), id(72)])
    await db.query('insert into searches values ($1, $2), ($3, $2), ($4, $5)', [id(81), PROPRIETAIRE, id(82), id(83), AUTRE])
    // Dossier « stage » (81) : X et une entreprise jamais payée (72, contact
    // douteux non débité). Dossier « alternance » (82) : X, 71 et 72. Un autre
    // compte (83) garde X.
    await db.query(`insert into search_companies(id, search_id, company_id) values
      ($1, $2, $3), ($4, $2, $5), ($6, $7, $3), ($8, $7, $9), ($10, $7, $5), ($11, $12, $3)`,
    [id(811), id(81), entreprise, id(812), id(72), id(821), id(82), id(822), id(71), id(823), id(831), id(83)])
    await db.query(`insert into pack_entitlements(id, user_id, credits_total, credits_used, expires_at) values
      ($1, $2, 10, 9, now() + interval '30 days'), ($3, $4, 10, 0, now() + interval '30 days')`,
    [id(91), PROPRIETAIRE, id(92), AUTRE])
    await db.query(`insert into contacts(search_company_id, email, verification_status) values ($1, 'doute@ailleurs.fr', 'unverified')`,
      [id(812)])

    const enregistrer = (utilisateur, lien, email, statut = 'published') => db.query(
      'select public.enregistrer_adresse_trouvee($1, $2, $3, null, null, $4, $5, null, null) as id',
      [utilisateur, lien, email, statut, 'site-officiel:publiee:site'])
    const dejaPayee = async (utilisateur, lien) =>
      (await db.query('select email, debite_le, pack_entitlement_id from public.adresse_deja_payee($1, $2)', [utilisateur, lien])).rows
    const credits = async () => (await db.query('select credits_used from pack_entitlements where id = $1', [id(91)])).rows[0].credits_used

    // Avant tout paiement : rien à rattacher.
    assert.deepEqual(await dejaPayee(PROPRIETAIRE, id(821)), [])

    // Le dixième crédit paie X dans « stage » : formule vide.
    await enregistrer(PROPRIETAIRE, id(811), 'rh@exemple.fr')
    assert.equal(await credits(), 10)
    const origine = (await db.query('select debite_le, pack_entitlement_id from contacts where search_company_id = $1', [id(811)])).rows[0]

    // Ce que lit discover-contact AVANT d'exiger un crédit.
    const lue = await dejaPayee(PROPRIETAIRE, id(821))
    assert.equal(lue.length, 1)
    assert.equal(lue[0].email, 'rh@exemple.fr')
    assert.deepEqual([lue[0].debite_le, lue[0].pack_entitlement_id], [origine.debite_le, origine.pack_entitlement_id])

    // « Trouver le contact » sur X dans « alternance » : accepté sans crédit.
    await enregistrer(PROPRIETAIRE, id(821), 'rh@exemple.fr')
    assert.equal(await credits(), 10, 'aucun crédit consommé, aucun refus')
    const rattachee = (await db.query(`select verification_status, debite_le, pack_entitlement_id
                                         from contacts where search_company_id = $1`, [id(821)])).rows[0]
    assert.equal(rattachee.verification_status, 'published')
    assert.deepEqual([rattachee.debite_le, rattachee.pack_entitlement_id], [origine.debite_le, origine.pack_entitlement_id])

    // Une entreprise jamais payée reste refusée : la formule est vide. Un
    // contact non débité ailleurs (72) ne vaut pas paiement.
    assert.deepEqual(await dejaPayee(PROPRIETAIRE, id(822)), [])
    assert.deepEqual(await dejaPayee(PROPRIETAIRE, id(823)), [])
    await assert.rejects(enregistrer(PROPRIETAIRE, id(822), 'contact@autre.fr'), /insufficient_or_expired_credits/)
    await assert.rejects(enregistrer(PROPRIETAIRE, id(823), 'contact@troisieme.fr'), /insufficient_or_expired_credits/)

    // Le paiement d'un compte ne se lit jamais depuis un autre : ni par le
    // lien de l'autre compte, ni en se faisant passer pour lui.
    assert.deepEqual(await dejaPayee(AUTRE, id(831)), [])
    assert.deepEqual(await dejaPayee(AUTRE, id(821)), [])
    assert.deepEqual(await dejaPayee(PROPRIETAIRE, id(831)), [])
    assert.deepEqual(await dejaPayee(null, id(821)), [])

    // Formule échue, plus aucun droit en cours : l'adresse payée se rattache
    // encore dans un troisième dossier.
    await db.query("update pack_entitlements set expires_at = now() - interval '1 hour' where id = $1", [id(91)])
    await db.query('insert into searches values ($1, $2)', [id(84), PROPRIETAIRE])
    await db.query('insert into search_companies(id, search_id, company_id) values ($1, $2, $3)', [id(841), id(84), entreprise])
    await enregistrer(PROPRIETAIRE, id(841), 'rh@exemple.fr')
    assert.equal(await credits(), 10)
  } finally {
    await db.close()
  }
})
