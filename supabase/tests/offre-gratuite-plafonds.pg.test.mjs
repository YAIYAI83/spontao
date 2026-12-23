import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

// Migration 033 éprouvée dans PostgreSQL (PGlite), sur la chaîne réelle : toutes
// les migrations jusqu'à 033 sont appliquées, avec les vrais déclencheurs
// d'envoi (plafond, CV, destinataire, Gmail), les vraies fonctions de débit
// (019, 021, 031), l'export, l'effacement, le remboursement Stripe (028) et la
// purge des CV (027). Seuls les morceaux de Supabase absents de PGlite sont
// simulés : auth, storage, Vault, pg_cron et pg_net.
//
// PGlite n'a qu'une connexion : la concurrence réelle n'y est pas rejouable.
// Le dernier test épingle donc que le plafond est lu sous le même verrou
// qu'en 001, avant le comptage.
const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')

const dossier = new URL('../migrations/', import.meta.url)
const NOM_033 = '202610020033_offre_gratuite_plafonds.sql'
const fichiers = readdirSync(dossier).filter((f) => f.endsWith('.sql')).sort()
const lire = (nom) => readFileSync(new URL(nom, dossier), 'utf8')
  // pgcrypto, Vault, pg_cron et pg_net sont simulés dans le préambule.
  .replace(/create extension if not exists [^;]*;/g, '')
const avant033 = fichiers.filter((f) => f < NOM_033)
const m033 = lire(NOM_033)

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

// avantMigration : écrit des comptes et des droits AVANT 033, pour éprouver
// le rattrapage sur des données qui existaient déjà.
async function base(avantMigration) {
  const db = new PGlite()
  await db.exec(PREAMBULE)
  for (const nom of avant033) await db.exec(lire(nom))
  if (avantMigration) await avantMigration(db)
  await db.exec(m033)
  return db
}

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const en = (db, uid) => db.query("select set_config('spontaneo.test_uid', $1, false)", [uid || ''])
const val = async (db, sql, params = []) => Object.values((await db.query(sql, params)).rows[0])[0]

async function compte(db, uid) {
  await db.query('insert into auth.users(id) values ($1)', [uid])
  return uid
}

const gratuites = (db, uid) => db.query(
  "select * from pack_entitlements where user_id = $1 and formule = 'gratuit'", [uid])

// Un droit payé tel que l'écrivent les webhooks (024, 028).
async function pass(db, uid, formule, { reference, jours = 92, debut = "now() - interval '1 hour'", utilisees = 0 } = {}) {
  const total = { mensuel: 150, saison: 450, annee: 1000 }[formule] ?? 5
  return val(db, `
    insert into pack_entitlements(user_id, payment_reference, credits_total, credits_used, starts_at, expires_at, formule)
    values ($1, $2, $3, $4, ${debut}, ${debut} + make_interval(days => $5), $6) returning id`,
  [uid, reference ?? null, total, utilisees, jours, formule])
}

// Dossier complet : profil avec CV déposé, recherche, entreprises gardées.
// avecAdresses : adresses déjà payées (comme le rattrapage de 019) et
// brouillons prêts à partir ; sinon les entreprises attendent leur adresse.
async function dossierDe(db, uid, n, { avecAdresses = true, avecCv = true, decalage = 0 } = {}) {
  const profil = await val(db, `
    insert into candidate_profiles(user_id, cv_path, cv_original_name, contract, target_role, city,
                                   radius_km, available_from, adult_confirmed)
    values ($1, $2, 'cv.pdf', 'alternance', 'Assistant comptable', 'Lyon', 25, current_date, true)
    returning id`, [uid, `${uid}/cv.pdf`])
  if (avecCv) await db.query("insert into storage.objects(bucket_id, name, owner) values ('cvs', $1, $2)", [`${uid}/cv.pdf`, uid])
  const recherche = await val(db,
    "insert into searches(user_id, candidate_profile_id, status) values ($1, $2, 'ready') returning id", [uid, profil])
  const lignes = []
  for (let i = 1; i <= n; i++) {
    const entreprise = await val(db, `
      insert into companies(name, source_url, source_checked_at)
      values ($1, 'https://recherche-entreprises.api.gouv.fr/', now()) returning id`, [`Entreprise ${decalage + i}`])
    const sc = await val(db, `
      insert into search_companies(search_id, company_id, relevance_reason, decision, rank)
      values ($1, $2, 'Métier exercé sur place', 'kept', $3) returning id`, [recherche, entreprise, i])
    if (!avecAdresses) { lignes.push(sc); continue }
    const contact = await val(db, `
      insert into contacts(search_company_id, email, verification_status, debite_le)
      values ($1, $2, 'published', now()) returning id`, [sc, `rh${decalage + i}@exemple.fr`])
    lignes.push(await val(db, `
      insert into applications(user_id, search_company_id, contact_id, subject, body)
      values ($1, $2, $3, 'Candidature spontanée', 'Bonjour, je cherche une alternance chez vous dès septembre.')
      returning id`, [uid, sc, contact]))
  }
  return lignes
}

const gmail = (db, uid) => db.query(`
  insert into gmail_connections(user_id, gmail_address, refresh_token_secret_id, granted_scopes)
  values ($1, 'candidat@gmail.com', gen_random_uuid(), array['https://www.googleapis.com/auth/gmail.send'])`, [uid])

async function valider(db, uid, candidatures) {
  await en(db, uid)
  try {
    return await val(db, 'select public.approve_send_batch($1::uuid[])', [candidatures])
  } finally {
    await en(db, null)
  }
}

const envoisDuJour = (db, uid) => val(db, `
  select count(*)::int from delivery_jobs
   where user_id = $1 and send_day = timezone('Europe/Paris', now())::date
     and status in ('queued', 'sending', 'sent')`, [uid])

const plafond = (db, uid) => val(db, 'select public.plafond_envois_du_jour($1)', [uid])

test('le rattrapage donne une seule offre gratuite à chaque compte existant, et le rejouer ne change rien', async () => {
  const [SANS_RIEN, AVEC_PASS, DEJA_SERVI, EN_PURGE] = [id(1), id(2), id(3), id(4)]
  const db = await base(async (db) => {
    for (const uid of [SANS_RIEN, AVEC_PASS, DEJA_SERVI, EN_PURGE]) await compte(db, uid)
    await pass(db, AVEC_PASS, 'saison', { reference: 'cs_test_Avant033' })
    // La formule « gratuit » est permise depuis 017 : une ligne écrite à la main
    // avant 033 ne doit être ni doublée ni remise à zéro.
    await db.query(`insert into pack_entitlements(user_id, credits_total, credits_used, expires_at, formule)
                    values ($1, 10, 3, now() + interval '1 year', 'gratuit')`, [DEJA_SERVI])
    // Un compte dont le CV est en cours de retrait : la garde de 027 aurait
    // fait échouer toute la migration.
    await db.query('insert into cv_purge_claims(user_id) values ($1)', [EN_PURGE])
  })
  try {
    for (const uid of [SANS_RIEN, AVEC_PASS, EN_PURGE]) {
      const { rows } = await gratuites(db, uid)
      assert.equal(rows.length, 1, `${uid} : une offre et une seule`)
      assert.equal(rows[0].credits_total, 10)
      assert.equal(rows[0].credits_used, 0)
      assert.equal(rows[0].payment_reference, null)
      assert.equal(rows[0].revoked_at, null)
      assert.equal(new Date(rows[0].expires_at).toISOString(), '2100-01-01T00:00:00.000Z')
    }
    const servi = (await gratuites(db, DEJA_SERVI)).rows
    assert.equal(servi.length, 1)
    assert.equal(servi[0].credits_used, 3)
    assert.equal(await val(db, "select count(*)::int from pack_entitlements where user_id = $1 and formule = 'saison'", [AVEC_PASS]), 1)

    // Le bloc de rattrapage, rejoué tel qu'il est écrit dans 033.
    const rattrapage = m033.match(/\ndo \$\$[\s\S]*?\n\$\$;/)[0]
    assert.match(rattrapage, /accorder_offre_gratuite/)
    await db.exec(rattrapage)
    await db.exec(rattrapage)
    const parCompte = await db.query(`
      select u.id, count(p.id)::int as offres from auth.users u
      left join pack_entitlements p on p.user_id = u.id and p.formule = 'gratuit'
      group by u.id order by u.id`)
    assert.deepEqual(parCompte.rows.map((r) => r.offres), [1, 1, 1, 1])

    // La purge en cours ne laisse toujours entrer aucun droit payé.
    await assert.rejects(pass(db, EN_PURGE, 'saison', { reference: 'cs_test_PendantPurge' }), /cv_purge_in_progress/)
  } finally {
    await db.close()
  }
})

test('un compte créé après 033 reçoit dix adresses, une seule fois, même après les avoir toutes utilisées', async () => {
  const db = await base()
  const NOUVEAU = id(10)
  try {
    await compte(db, NOUVEAU)
    const offre = (await gratuites(db, NOUVEAU)).rows
    assert.equal(offre.length, 1, 'le déclencheur d’inscription accorde l’offre')
    assert.equal(offre[0].credits_total, 10)
    assert.equal(await val(db, 'select public.accorder_offre_gratuite($1)', [NOUVEAU]), false)
    await assert.rejects(db.query('select public.accorder_offre_gratuite(null)'), /authentication_required/)

    // Les dix adresses passent par la vraie fonction de débit (031).
    const lignes = await dossierDe(db, NOUVEAU, 11, { avecAdresses: false })
    const trouver = (sc, n) => db.query(
      "select public.enregistrer_adresse_trouvee($1, $2, $3, null, null, 'published', 'site', 'https://exemple.fr/contact', null)",
      [NOUVEAU, sc, `rh${n}@exemple.fr`])
    for (const [n, sc] of lignes.slice(0, 10).entries()) await trouver(sc, n)
    assert.equal(await val(db, 'select credits_used from pack_entitlements where id = $1', [offre[0].id]), 10)
    assert.equal(await val(db, 'select count(*)::int from contacts where pack_entitlement_id = $1', [offre[0].id]), 10)
    await assert.rejects(trouver(lignes[10], 10), /insufficient_or_expired_credits/)
    await assert.rejects(db.query('select public.droit_de_recherche($1)', [NOUVEAU]), /insufficient_or_expired_credits/)

    // Épuisée, elle ne se renouvelle pas : ni par la fonction, ni par le
    // rattrapage, ni par une écriture directe.
    assert.equal(await val(db, 'select public.accorder_offre_gratuite($1)', [NOUVEAU]), false)
    await db.exec(m033.match(/\ndo \$\$[\s\S]*?\n\$\$;/)[0])
    const apres = (await gratuites(db, NOUVEAU)).rows
    assert.equal(apres.length, 1)
    assert.equal(apres[0].credits_used, 10)
    await assert.rejects(db.query(`insert into pack_entitlements(user_id, credits_total, expires_at, formule)
                                   values ($1, 10, now() + interval '1 day', 'gratuit')`, [NOUVEAU]),
    /pack_entitlements_une_offre_gratuite/)
    // Sans paiement, jamais de référence Stripe : un remboursement ne peut pas la viser.
    await assert.rejects(db.query("update pack_entitlements set payment_reference = 'cs_test_Gratuit' where id = $1", [offre[0].id]),
      /pack_entitlements_gratuit_sans_paiement/)
  } finally {
    await db.close()
  }
})

test('l’offre gratuite ouvre la recherche et deux essais payants par adresse, pas plus', async () => {
  const db = await base()
  const U = id(20)
  try {
    await compte(db, U)
    await db.query('select public.droit_de_recherche($1)', [U])
    await db.query('select public.peut_essayer($1)', [U])
    for (let i = 0; i < 20; i++) await db.query('select public.noter_essai($1)', [U])
    await assert.rejects(db.query('select public.peut_essayer($1)', [U]), /essais_epuises/)
    await assert.rejects(db.query('select public.noter_essai($1)', [U]), /essais_epuises/)
    assert.equal(await val(db, "select essais_utilises from pack_entitlements where user_id = $1 and formule = 'gratuit'", [U]), 20)
  } finally {
    await db.close()
  }
})

test('un pass payé est débité avant l’offre gratuite, et son remboursement ne la touche pas', async () => {
  const db = await base()
  const U = id(30)
  try {
    await compte(db, U)
    const saison = await pass(db, U, 'saison', { reference: 'cs_test_Saison30' })
    const [sc] = await dossierDe(db, U, 1, { avecAdresses: false })
    await db.query(
      "select public.enregistrer_adresse_trouvee($1, $2, 'rh@exemple.fr', null, null, 'published', 'site', 'https://exemple.fr', null)",
      [U, sc])
    assert.equal(await val(db, 'select credits_used from pack_entitlements where id = $1', [saison]), 1)
    assert.equal(await val(db, "select credits_used from pack_entitlements where user_id = $1 and formule = 'gratuit'", [U]), 0)
    assert.equal(await plafond(db, U), 35)

    const retrait = await val(db, "select public.revoke_stripe_pack('cs_test_Saison30', 'evt_Rembourse30', 'refund', false)")
    assert.equal(retrait.revoked, true)
    const gratuite = (await gratuites(db, U)).rows[0]
    assert.equal(gratuite.revoked_at, null)
    assert.equal(new Date(gratuite.expires_at).toISOString(), '2100-01-01T00:00:00.000Z')
    assert.equal(await plafond(db, U), 10, 'le pass remboursé ne compte plus ; l’offre gratuite reste')
    await db.query('select public.droit_de_recherche($1)', [U])
  } finally {
    await db.close()
  }
})

test('le plafond du jour suit le meilleur droit en cours de la personne', async () => {
  const db = await base()
  try {
    const cas = []
    const nouveau = async (n, preparer, attendu, libelle) => {
      const uid = await compte(db, id(100 + n))
      await preparer(uid)
      cas.push([uid, attendu, libelle])
    }
    const sansGratuite = (uid) => db.query("delete from pack_entitlements where user_id = $1 and formule = 'gratuit'", [uid])

    await nouveau(1, async (uid) => sansGratuite(uid), 0, 'aucun droit : refusé')
    await nouveau(2, async () => {}, 10, 'gratuit')
    await nouveau(3, (uid) => pass(db, uid, 'mensuel', { reference: 'in_Mensuel3', jours: 31 }), 25, 'mensuel')
    await nouveau(4, (uid) => pass(db, uid, 'saison', { reference: 'cs_test_Saison4' }), 35, 'saison')
    await nouveau(5, (uid) => pass(db, uid, 'annee', { reference: 'cs_test_Annee5', jours: 366 }), 50, 'année')
    await nouveau(6, async (uid) => {
      await pass(db, uid, 'saison', { reference: 'cs_test_Saison6' })
      await pass(db, uid, 'mensuel', { reference: 'in_Mensuel6', jours: 31 })
    }, 35, 'deux droits : le plus haut')
    await nouveau(7, (uid) => pass(db, uid, 'annee', { reference: 'cs_test_Annee7', jours: 366, debut: "now() - interval '400 days'" }),
      10, 'année expirée : ignorée')
    await nouveau(8, (uid) => pass(db, uid, 'annee', { reference: 'cs_test_Annee8', jours: 366, debut: "now() + interval '1 day'" }),
      10, 'année pas encore commencée : ignorée')
    await nouveau(9, async (uid) => {
      await pass(db, uid, 'saison', { reference: 'cs_test_Saison9' })
      await db.query("select public.revoke_stripe_pack('cs_test_Saison9', 'evt_Litige9', 'dispute', false)")
    }, 10, 'saison retirée par litige : ignorée')
    await nouveau(10, (uid) => pass(db, uid, 'saison', { reference: 'cs_test_Saison10', utilisees: 450 }),
      35, 'saison épuisée mais en cours : ses adresses payées partent encore à son rythme')
    await nouveau(11, async (uid) => {
      await sansGratuite(uid)
      await pass(db, uid, null, { reference: 'pack-test-11' })
    }, 10, 'droit technique sans formule : le plafond gratuit')

    for (const [uid, attendu, libelle] of cas) assert.equal(await plafond(db, uid), attendu, libelle)

    // Lecture du compte connecté seulement, à la règle du serveur.
    await en(db, id(105))
    const lu = await val(db, 'select public.mon_plafond_envois_du_jour()')
    assert.equal(lu.plafond, 50)
    assert.equal(lu.engages, 0)
    await en(db, null)
    await assert.rejects(db.query('select public.mon_plafond_envois_du_jour()'), /authentication_required/)
  } finally {
    await db.close()
  }
})

test('les lots validés respectent le plafond de la formule, sans envoi partiel', async () => {
  const db = await base()
  const [GRATUIT, SAISON, SANS_DROIT] = [id(40), id(41), id(42)]
  try {
    // Gratuit : dix envois, le onzième est refusé.
    await compte(db, GRATUIT)
    await gmail(db, GRATUIT)
    const g = await dossierDe(db, GRATUIT, 11)
    await valider(db, GRATUIT, g.slice(0, 10))
    assert.equal(await envoisDuJour(db, GRATUIT), 10)
    await assert.rejects(valider(db, GRATUIT, [g[10]]), /daily_send_limit_exceeded/)
    assert.equal(await val(db, 'select status::text from applications where id = $1', [g[10]]), 'draft')
    await assert.rejects(valider(db, GRATUIT, g.slice(0, 11)), /batch_size_invalid/, 'un lot reste de 1 à 10')

    // Saison : 35. Un lot qui dépasserait est refusé en entier, rien ne part à moitié.
    await compte(db, SAISON)
    await pass(db, SAISON, 'saison', { reference: 'cs_test_Saison41' })
    await gmail(db, SAISON)
    const s = await dossierDe(db, SAISON, 41, { decalage: 100 })
    for (const debut of [0, 10, 20]) await valider(db, SAISON, s.slice(debut, debut + 10))
    assert.equal(await envoisDuJour(db, SAISON), 30)
    await assert.rejects(valider(db, SAISON, s.slice(30, 40)), /daily_send_limit_exceeded/)
    assert.equal(await envoisDuJour(db, SAISON), 30)
    assert.equal(await val(db, "select count(*)::int from applications where id = any($1) and status = 'draft'", [s.slice(30, 40)]), 10)
    await valider(db, SAISON, s.slice(30, 35))
    assert.equal(await envoisDuJour(db, SAISON), 35)
    await assert.rejects(valider(db, SAISON, [s[35]]), /daily_send_limit_exceeded/)

    // Un envoi parti compte ; un envoi échoué libère sa place, comme avant 033.
    await db.query("update delivery_jobs set status = 'sent' where application_id = $1", [s[0]])
    await assert.rejects(valider(db, SAISON, [s[35]]), /daily_send_limit_exceeded/)
    await db.query("update delivery_jobs set status = 'failed' where application_id = $1", [s[1]])
    await valider(db, SAISON, [s[35]])
    assert.equal(await envoisDuJour(db, SAISON), 35)

    // Le pass expire dans la journée : dès l'envoi suivant, on retombe au gratuit.
    await db.query("update pack_entitlements set expires_at = now() - interval '1 second' where user_id = $1 and formule = 'saison'", [SAISON])
    await assert.rejects(valider(db, SAISON, [s[36]]), /daily_send_limit_exceeded/)

    // Sans aucun droit : rien ne part.
    await compte(db, SANS_DROIT)
    await db.query('delete from pack_entitlements where user_id = $1', [SANS_DROIT])
    await gmail(db, SANS_DROIT)
    const r = await dossierDe(db, SANS_DROIT, 1, { decalage: 200 })
    await assert.rejects(valider(db, SANS_DROIT, r), /daily_send_limit_exceeded/)
    assert.equal(await envoisDuJour(db, SANS_DROIT), 0)
  } finally {
    await db.close()
  }
})

test('le mode automatique prend son lot dans le plafond de la formule', async () => {
  const db = await base()
  const [SOIR, MATIN_PLEIN, MATIN_RESTE] = [id(50), id(51), id(52)]
  const activer = (uid) => db.query(`
    insert into auto_send_settings(user_id, actif, consenti_le, texte_consentement, vu_le)
    values ($1, true, now(), 'accord de test', now())`, [uid])
  try {
    // Le soir : 30 envois déjà engagés, pass Saison (35) : 5 des 10 partent.
    await compte(db, SOIR)
    await pass(db, SOIR, 'saison', { reference: 'cs_test_Saison50' })
    await gmail(db, SOIR)
    const a = await dossierDe(db, SOIR, 40)
    for (const debut of [0, 10, 20]) await valider(db, SOIR, a.slice(debut, debut + 10))
    await activer(SOIR)
    const lot = await val(db, `
      insert into send_batches(user_id, status, origine, part_le)
      values ($1, 'draft', 'auto', now() - interval '1 minute') returning id`, [SOIR])
    for (const [i, candidature] of a.slice(30, 40).entries()) {
      await db.query('insert into batch_items(batch_id, application_id, position) values ($1, $2, $3)', [lot, candidature, i + 1])
    }
    assert.equal(await val(db, 'select public.release_auto_batches()'), 1)
    assert.equal(await envoisDuJour(db, SOIR), 35)
    assert.deepEqual(
      (await db.query('select status::text from applications where id = any($1) order by created_at', [a.slice(30, 40)])).rows
        .map((r) => r.status),
      [...Array(5).fill('queued'), ...Array(5).fill('draft')],
    )

    // Le matin, à une heure fixe : la fonction réelle de 033, horloge seule
    // remplacée (elle ne fait rien hors de 7 h – 18 h, heure de Paris).
    await db.exec(`create function public.horloge_test() returns timestamptz language sql stable as $$
      select timezone('Europe/Paris', timezone('Europe/Paris', now())::date + time '10:00')
    $$;`)
    const debut = m033.indexOf('create or replace function public.prepare_auto_batches(')
    const preparation = m033.slice(debut, m033.indexOf('\n$$;', debut) + 4).replaceAll('now()', 'public.horloge_test()')
    assert.match(preparation, /plafond_envois_du_jour\(reglage\.user_id\)/)
    await db.exec(preparation)

    // Pass Année (50) avec 45 envois engagés : un lot de 5.
    await compte(db, MATIN_RESTE)
    await pass(db, MATIN_RESTE, 'annee', { reference: 'cs_test_Annee52', jours: 366 })
    await gmail(db, MATIN_RESTE)
    const b = await dossierDe(db, MATIN_RESTE, 57, { decalage: 300 })
    for (const debut of [0, 10, 20, 30]) await valider(db, MATIN_RESTE, b.slice(debut, debut + 10))
    await valider(db, MATIN_RESTE, b.slice(40, 45))
    await activer(MATIN_RESTE)

    // Pass Année sans envoi du jour : le lot reste borné à dix.
    await compte(db, MATIN_PLEIN)
    await pass(db, MATIN_PLEIN, 'annee', { reference: 'cs_test_Annee51', jours: 366 })
    await gmail(db, MATIN_PLEIN)
    await dossierDe(db, MATIN_PLEIN, 12, { decalage: 400 })
    await activer(MATIN_PLEIN)

    assert.equal(await val(db, 'select public.prepare_auto_batches()'), 2)
    const taille = (uid) => val(db, `
      select count(*)::int from batch_items bi join send_batches b on b.id = bi.batch_id
       where b.user_id = $1 and b.origine = 'auto' and b.status = 'draft'`, [uid])
    assert.equal(await taille(MATIN_RESTE), 5)
    assert.equal(await taille(MATIN_PLEIN), 10)
  } finally {
    await db.close()
  }
})

test('l’offre gratuite suit le compte : exportée, effacée avec lui', async () => {
  const db = await base()
  const U = id(60)
  try {
    await compte(db, U)
    const [sc] = await dossierDe(db, U, 1, { avecAdresses: false, avecCv: false })
    await db.query(
      "select public.enregistrer_adresse_trouvee($1, $2, 'rh@exemple.fr', null, null, 'published', 'site', 'https://exemple.fr', null)",
      [U, sc])

    await en(db, U)
    const exportees = await val(db, 'select public.export_my_data()')
    const packs = exportees.packs
    assert.equal(packs.length, 1)
    assert.equal(packs[0].formule, 'gratuit')
    assert.equal(packs[0].credits_total, 10)
    assert.equal(packs[0].credits_used, 1)
    assert.equal('user_id' in packs[0], false)

    // Le contact payé référence l'offre : l'effacement passe quand même.
    const efface = await val(db, 'select public.delete_my_account()')
    assert.equal(efface.compte_supprime, true)
    await en(db, null)
    assert.equal(await val(db, 'select count(*)::int from pack_entitlements where user_id = $1', [U]), 0)
    assert.equal(await val(db, 'select count(*)::int from auth.users where id = $1', [U]), 0)
  } finally {
    await db.close()
  }
})

test('la purge des CV dormants ignore l’offre gratuite, pas un pass payé non consommé', async () => {
  const db = await base()
  const [GRATUIT_SEUL, PASS_EN_COURS] = [id(70), id(71)]
  try {
    for (const [uid, jours] of [[GRATUIT_SEUL, 400], [PASS_EN_COURS, 500]]) {
      await compte(db, uid)
      await db.query(`
        insert into candidate_profiles(user_id, cv_path, cv_original_name, contract, target_role, city,
                                       radius_km, available_from, adult_confirmed, created_at, updated_at)
        values ($1, $2, 'cv.pdf', 'alternance', 'Assistant comptable', 'Lyon', 25, current_date, true,
                now() - make_interval(days => $3), now() - make_interval(days => $3))`, [uid, `${uid}/cv.pdf`, jours])
    }
    await pass(db, PASS_EN_COURS, 'annee', { reference: 'cs_test_Annee71', jours: 366 })

    // Le plus ancien passerait en premier : il est protégé par son pass payé.
    assert.equal(await val(db, "select public.claim_dormant_cv_purge(interval '365 days')"), GRATUIT_SEUL)
    assert.equal(await val(db, "select public.claim_dormant_cv_purge(interval '365 days')"), null)
  } finally {
    await db.close()
  }
})

test('le plafond est lu en un seul endroit, sous le verrou de 001', () => {
  const tout = fichiers.filter((f) => f <= NOM_033).map(lire).join('\n')
  const derniere = (nom) => {
    const debut = tout.lastIndexOf(`create or replace function public.${nom}(`)
    return tout.slice(debut, tout.indexOf('\n$$;', debut))
  }
  const verrou = 'perform pg_advisory_xact_lock(hashtextextended(new.user_id::text || new.send_day::text, 0));'
  const initial = lire('202609200001_initial.sql')
  assert.ok(initial.includes(verrou), 'la clé du verrou de 001 a changé : relire ce test')

  const declencheur = derniere('enforce_daily_send_limit')
  assert.ok(declencheur.includes(verrou), 'même verrou, même clé que 001')
  assert.ok(declencheur.indexOf(verrou) < declencheur.indexOf('plafond_envois_du_jour'), 'le plafond se lit sous le verrou')
  assert.ok(declencheur.indexOf(verrou) < declencheur.indexOf('count(*)'), 'le comptage se fait sous le verrou')
  assert.doesNotMatch(declencheur, />=\s*10\b/)
  assert.doesNotMatch(declencheur, /\n\s*stable\b/, 'volatile : chaque ligne d’un lot voit les précédentes')
  for (const nom of ['prepare_auto_batches', 'release_auto_batches']) {
    assert.match(derniere(nom), /plafond_envois_du_jour/, `${nom} lit le plafond de la formule`)
    assert.doesNotMatch(derniere(nom), /\b10 - deja_du_jour/, `${nom} ne garde aucun 10 en dur`)
  }
})
