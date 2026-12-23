import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

// Migration 037 éprouvée dans PostgreSQL (PGlite), sur la chaîne réelle des
// migrations : les vraies portes d'envoi (approve_send_batch, engager_lot), le
// vrai travailleur côté base (claim, complete, fail), l'interruption (022), la
// reprise (007), l'envoi incertain (008), le plafond du jour (033) et les
// déclencheurs (plafond, CV, destinataire, Gmail). 037 ne dépend pas de 035 :
// le premier test applique la chaîne AVEC 035, les autres SANS. Seuls les
// morceaux de Supabase absents de PGlite sont simulés : auth, storage, Vault,
// pg_cron, pg_net et les droits par défaut donnés à anon et authenticated.
//
// PGlite n'a qu'une connexion : deux clics simultanés n'y sont pas rejouables.
// Le double clic est donc éprouvé par son effet (second appel après le
// premier), et le verrou du lot est épinglé par la garde state-exits.
const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')

const dossierMigrations = new URL('../migrations/', import.meta.url)
const NOM_035 = '202610020035_preuve_adresse_postale.sql'
const NOM_037 = '202610020037_relance_lots.sql'
const fichiers = readdirSync(dossierMigrations).filter((f) => f.endsWith('.sql')).sort()
const lire = (nom) => readFileSync(new URL(nom, dossierMigrations), 'utf8')
  // pgcrypto, Vault, pg_cron et pg_net sont simulés dans le préambule.
  .replace(/create extension if not exists [^;]*;/g, '')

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
  -- Les droits que Supabase donne d'office : 011 et 037 les retirent.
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
  for (const nom of fichiers.filter((f) => f < NOM_037 && (avec035 || f !== NOM_035))) await db.exec(lire(nom))
  await db.exec(lire(NOM_037))
  return db
}

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const val = async (db, sql, params = []) => Object.values((await db.query(sql, params)).rows[0] || {})[0]
const lignes = async (db, sql, params = []) => (await db.query(sql, params)).rows
const en = (db, uid) => db.query("select set_config('spontaneo.test_uid', $1, false)", [uid || ''])

// Appel fait par la personne connectée, comme depuis le navigateur.
async function comme(db, uid, sql, params = []) {
  await en(db, uid)
  try {
    return await val(db, sql, params)
  } finally {
    await en(db, null)
  }
}
async function lignesComme(db, uid, sql, params = []) {
  await en(db, uid)
  try {
    return await lignes(db, sql, params)
  } finally {
    await en(db, null)
  }
}
// Le refus attendu, avec son DETAIL quand il en porte un.
async function refus(promesse, motif) {
  try {
    await promesse
  } catch (erreur) {
    assert.match(String(erreur.message), motif)
    return erreur
  }
  assert.fail(`aucun refus, alors que ${motif} était attendu`)
}

// L'inscription accorde l'offre gratuite (033) : plafond de 10 envois par jour.
const compte = (db, uid) => db.query('insert into auth.users(id) values ($1)', [uid])

const gmail = (db, uid) => db.query(`
  insert into gmail_connections(user_id, gmail_address, refresh_token_secret_id, granted_scopes)
  values ($1, 'candidat@exemple.fr', gen_random_uuid(), array['https://www.googleapis.com/auth/gmail.send'])`, [uid])

let sirenSuivant = 300000000
// Dossier prêt à partir : CV déposé, recherche prête, entreprises gardées,
// adresses déjà payées (debite_le), brouillons relus. Rend les candidatures.
async function dossier(db, uid, n) {
  const profil = await val(db, `
    insert into candidate_profiles(user_id, cv_path, cv_original_name, contract, target_role, city,
                                   radius_km, available_from, adult_confirmed)
    values ($1, $2, 'cv.pdf', 'alternance', 'Assistant comptable', 'Lyon', 25, current_date, true)
    returning id`, [uid, `${uid}/cv.pdf`])
  await db.query("insert into storage.objects(bucket_id, name, owner) values ('cvs', $1, $2)", [`${uid}/cv.pdf`, uid])
  const recherche = await val(db,
    "insert into searches(user_id, candidate_profile_id, status) values ($1, $2, 'ready') returning id", [uid, profil])
  const candidatures = []
  for (let i = 1; i <= n; i++) {
    sirenSuivant += 1
    const entreprise = await val(db, `
      insert into companies(siren, name, source_url, source_checked_at)
      values ($1, $2, 'https://recherche-entreprises.api.gouv.fr/', now()) returning id`,
    [String(sirenSuivant), `Entreprise ${sirenSuivant}`])
    const sc = await val(db, `
      insert into search_companies(search_id, company_id, relevance_reason, decision, rank)
      values ($1, $2, 'Métier exercé sur place', 'kept', $3) returning id`, [recherche, entreprise, i])
    const contact = await val(db, `
      insert into contacts(search_company_id, email, verification_status, debite_le)
      values ($1, $2, 'published', now()) returning id`, [sc, `rh${sirenSuivant}@exemple.fr`])
    candidatures.push(await val(db, `
      insert into applications(user_id, search_company_id, contact_id, subject, body)
      values ($1, $2, $3, 'Candidature spontanée', 'Bonjour, je cherche une alternance chez vous dès septembre.')
      returning id`, [uid, sc, contact]))
  }
  return candidatures
}

const valider = (db, uid, candidatures) =>
  comme(db, uid, 'select public.approve_send_batch($1::uuid[])', [candidatures])
const interrompre = (db, uid, lot) => comme(db, uid, 'select public.interrupt_send_batch($1)', [lot])
const relancer = (db, uid, lot) => comme(db, uid, 'select public.relancer_lot($1)', [lot])
const mesLots = (db, uid, limite) => lignesComme(db, uid,
  limite === undefined ? 'select * from public.mes_lots_recents()' : 'select * from public.mes_lots_recents($1)',
  limite === undefined ? [] : [limite])

const travailDe = (db, candidature) => val(db, 'select id from delivery_jobs where application_id = $1', [candidature])
const etat = async (db, candidature) => (await lignes(db, `
  select a.status as candidature, j.status as travail, i.batch_id as lot, j.attempt_count as essais
    from applications a
    left join delivery_jobs j on j.application_id = a.id
    left join batch_items i on i.application_id = a.id
   where a.id = $1`, [candidature]))[0]

// Le travailleur côté base : rend la tâche échue la plus ancienne en « sending ».
async function reclamer(db, candidature) {
  // Rendre échue la tâche visée : les suivantes d'un lot attendent 2 minutes.
  if (candidature) await db.query("update delivery_jobs set scheduled_for = now() - interval '1 second' where application_id = $1", [candidature])
  const [tache] = await lignes(db, 'select * from public.claim_delivery_job()')
  assert.ok(tache, 'aucune tâche réclamée')
  if (candidature) assert.equal(tache.application_id, candidature)
  return tache.job_id
}

const parisDemainMinuit = (db) => val(db,
  "select timezone('Europe/Paris', (timezone('Europe/Paris', now())::date + 1)::timestamp)")

test('interrompre puis relancer : un appel remet en file ce qui n’est jamais parti, rien d’autre, sans débit (chaîne avec 035)', async () => {
  const db = await base({ avec035: true })
  try {
    const A = id(1)
    await compte(db, A)
    await gmail(db, A)
    const [c1, c2, c3, c4, c5, c6] = await dossier(db, A, 6)
    const debits = () => val(db, 'select sum(credits_used)::int from pack_entitlements where user_id = $1', [A])

    // c6 : un envoi précédent resté incertain, déclaré introuvable par la
    // personne, puis repris. Il a pu partir : jamais relancé en un clic.
    await valider(db, A, [c6])
    const t6 = await reclamer(db, c6)
    await db.query("update delivery_jobs set locked_at = now() - interval '20 minutes' where id = $1", [t6])
    assert.equal(await comme(db, A, "select public.resolve_uncertain_send($1, false, '15 minutes')", [t6]), 'failed')
    assert.equal(await comme(db, A, 'select public.resume_applications($1::uuid[])', [[c6]]), 1)

    const avant = await debits()
    const lot = await valider(db, A, [c1, c2, c3, c4, c5, c6])
    // c1 part ; c2 est en vol ; c3 a reçu un 503 de Gmail et attend sa reprise.
    await db.query('select public.complete_delivery_job($1, $2)', [await reclamer(db, c1), 'gmail-1'])
    await reclamer(db, c2)
    await db.query("select public.fail_delivery_job($1, 'temporary_delivery_failure', true)", [await reclamer(db, c3)])
    assert.deepEqual(await etat(db, c3), { candidature: 'queued', travail: 'queued', lot, essais: 1 })

    await interrompre(db, A, lot)
    const avantRelance = (await mesLots(db, A)).find((l) => l.id === lot)
    assert.equal(avantRelance.statut, 'interrupted')
    assert.equal(avantRelance.origine, 'manuel')
    assert.ok(avantRelance.interrompu_le)
    assert.ok(avantRelance.dernier_envoi, 'le message parti est daté')
    assert.deepEqual(
      [avantRelance.total, avantRelance.envoyes, avantRelance.en_cours, avantRelance.annules, avantRelance.en_attente, avantRelance.a_relancer],
      [6, 1, 1, 4, 0, 2],
    )
    assert.equal(avantRelance.prochain_envoi, null)
    assert.equal(avantRelance.relance_par, null)

    const nouveau = await relancer(db, A, lot)
    assert.notEqual(nouveau, lot)
    const [lotNeuf] = await lignes(db, 'select status, origine, relance_de, approved_at from send_batches where id = $1', [nouveau])
    assert.equal(lotNeuf.status, 'approved')
    assert.equal(lotNeuf.origine, 'manuel')
    assert.equal(lotNeuf.relance_de, lot)
    assert.ok(lotNeuf.approved_at)
    // Seules c4 et c5 repartent, dans l'ordre de l'ancien lot, de deux en deux
    // minutes, avec leur destinataire figé à la validation (025).
    assert.deepEqual(
      (await lignes(db, 'select application_id from batch_items where batch_id = $1 order by position', [nouveau])).map((l) => l.application_id),
      [c4, c5],
    )
    const file = await lignes(db, `
      select j.application_id, j.status, j.attempt_count, j.recipient_email is not null as destinataire, j.scheduled_for
        from delivery_jobs j where j.application_id in ($1, $2) order by j.scheduled_for`, [c4, c5])
    assert.deepEqual(file.map((t) => [t.application_id, t.status, t.attempt_count, t.destinataire]),
      [[c4, 'queued', 0, true], [c5, 'queued', 0, true]])
    assert.equal(new Date(file[1].scheduled_for) - new Date(file[0].scheduled_for), 2 * 60 * 1000)

    // Rien de parti, en vol ou douteux n'est remis en file.
    assert.deepEqual(await etat(db, c1), { candidature: 'sent', travail: 'sent', lot, essais: 1 })
    assert.deepEqual(await etat(db, c2), { candidature: 'queued', travail: 'sending', lot, essais: 1 })
    assert.deepEqual(await etat(db, c3), { candidature: 'cancelled', travail: 'cancelled', lot, essais: 1 })
    assert.deepEqual(await etat(db, c6), { candidature: 'cancelled', travail: 'cancelled', lot, essais: 0 })
    assert.equal(await val(db, 'select count(*)::int from delivery_jobs where application_id = $1', [c1]), 1)
    // L'envoi est inclus : la relance ne débite rien.
    assert.equal(await debits(), avant)

    // Double clic : le second appel rend la même relance, sans second lot.
    const tachesAvant = await val(db, 'select count(*)::int from delivery_jobs where user_id = $1', [A])
    assert.equal(await relancer(db, A, lot), nouveau)
    assert.equal(await val(db, 'select count(*)::int from send_batches where relance_de = $1', [lot]), 1)
    assert.equal(await val(db, 'select count(*)::int from delivery_jobs where user_id = $1', [A]), tachesAvant)

    const apres = await mesLots(db, A)
    const ancien = apres.find((l) => l.id === lot)
    const neuf = apres.find((l) => l.id === nouveau)
    assert.equal(apres[0].id, nouveau, 'le plus récent d’abord')
    assert.deepEqual([ancien.total, ancien.a_relancer, ancien.relance_par], [4, 0, nouveau])
    assert.deepEqual([neuf.statut, neuf.total, neuf.en_attente, neuf.envoyes, neuf.relance_de, neuf.depart_prevu],
      ['approved', 2, 2, 0, lot, null])
    assert.equal(new Date(neuf.prochain_envoi).getTime(), new Date(file[0].scheduled_for).getTime())
    assert.equal(new Date(neuf.dernier_prevu).getTime(), new Date(file[1].scheduled_for).getTime())
    assert.doesNotMatch(JSON.stringify(apres), /@/, 'aucune adresse dans la lecture des lots')

    // Une relance interrompue se relance à son tour.
    await interrompre(db, A, nouveau)
    const troisieme = await relancer(db, A, nouveau)
    assert.equal(await val(db, 'select relance_de from send_batches where id = $1', [troisieme]), nouveau)

    // L'effacement du compte emporte la chaîne des relances sans erreur.
    await db.query('delete from auth.users where id = $1', [A])
    assert.equal(await val(db, 'select count(*)::int from send_batches where user_id = $1', [A]), 0)
  } finally {
    await db.close()
  }
})

test('le plafond du jour est respecté : refus clair avec la place et le prochain créneau, et rien ne bouge', async () => {
  const db = await base()
  try {
    const A = id(1)
    await compte(db, A)
    await gmail(db, A)
    const c = await dossier(db, A, 22)
    const lotA = await valider(db, A, c.slice(0, 4))
    await interrompre(db, A, lotA)

    // L'offre gratuite : 10 par jour. Un autre lot a pris toute la journée.
    const lotB = await valider(db, A, c.slice(4, 14))
    const plein = await refus(relancer(db, A, lotA), /plafond_du_jour_atteint/)
    const detail = JSON.parse(plein.detail)
    assert.deepEqual([detail.place, detail.a_relancer, detail.plafond, detail.engages], [0, 4, 10, 10])
    assert.equal(new Date(detail.prochain_creneau).getTime(), new Date(await parisDemainMinuit(db)).getTime())
    // Rien n'a bougé : toujours annulées, toujours dans le lot interrompu.
    for (const candidature of c.slice(0, 4)) {
      assert.deepEqual(await etat(db, candidature), { candidature: 'cancelled', travail: 'cancelled', lot: lotA, essais: 0 })
    }
    assert.equal(await val(db, 'select count(*)::int from send_batches where relance_de = $1', [lotA]), 0)

    // De la place pour 2 sur 4 : pas de lot partiel décidé à sa place.
    await interrompre(db, A, lotB)
    await valider(db, A, c.slice(14, 22))
    const partiel = await refus(relancer(db, A, lotA), /plafond_du_jour_insuffisant/)
    const detailPartiel = JSON.parse(partiel.detail)
    assert.deepEqual([detailPartiel.place, detailPartiel.a_relancer, detailPartiel.plafond, detailPartiel.engages], [2, 4, 10, 8])
    assert.equal(await val(db, 'select count(*)::int from delivery_jobs where application_id = any($1::uuid[]) and status = $2', [c.slice(0, 4), 'cancelled']), 4)

    // Un pass Saison relève le plafond à 35 : la relance passe, en entier.
    await db.query(`
      insert into pack_entitlements(user_id, payment_reference, credits_total, credits_used, starts_at, expires_at, formule)
      values ($1, 'cs_test_relance', 450, 0, now() - interval '1 hour', now() + interval '92 days', 'saison')`, [A])
    const relance = await relancer(db, A, lotA)
    assert.equal(await val(db, 'select count(*)::int from batch_items where batch_id = $1', [relance]), 4)
    assert.equal(await val(db, `
      select count(*)::int from delivery_jobs
       where user_id = $1 and send_day = timezone('Europe/Paris', now())::date
         and status in ('queued', 'sending', 'sent')`, [A]), 12)
  } finally {
    await db.close()
  }
})

test('refus : autre compte, lot non interrompu, rien à relancer, entreprise écartée, Gmail absent ; droits du navigateur', async () => {
  const db = await base()
  try {
    const [A, B] = [id(1), id(2)]
    await compte(db, A)
    await compte(db, B)
    await gmail(db, A)
    await gmail(db, B)
    const c = await dossier(db, A, 9)
    await dossier(db, B, 1)

    // Un lot encore programmé ne se « relance » pas : il part déjà.
    const programme = await valider(db, A, [c[0]])
    await refus(relancer(db, A, programme), /lot_non_interrompu/)

    // Le lot interrompu d'un autre compte n'existe pas pour lui.
    const interrompu = await valider(db, A, [c[1], c[2]])
    await interrompre(db, A, interrompu)
    await refus(relancer(db, B, interrompu), /lot_introuvable/)
    await refus(relancer(db, A, id(999)), /lot_introuvable/)
    await refus(relancer(db, null, interrompu), /authentication_required/)
    assert.deepEqual(await etat(db, c[1]), { candidature: 'cancelled', travail: 'cancelled', lot: interrompu, essais: 0 })

    // Interrompu après le départ de tout ce qui pouvait partir : rien à relancer.
    await db.query('select public.complete_delivery_job($1, $2)', [await reclamer(db, c[0]), 'gmail-0'])
    const vide = await valider(db, A, [c[3], c[4]])
    await db.query('select public.complete_delivery_job($1, $2)', [await reclamer(db, c[3]), 'gmail-3'])
    await reclamer(db, c[4])
    await interrompre(db, A, vide)
    await refus(relancer(db, A, vide), /lot_rien_a_relancer/)

    // Droits : seules relancer_lot et mes_lots_recents s'ouvrent au navigateur
    // connecté ; ce que la relance reprendrait reste interne.
    const privilege = (role, signature) => val(db, "select has_function_privilege($1, $2, 'execute')", [role, signature])
    assert.equal(await privilege('authenticated', 'public.relancer_lot(uuid)'), true)
    assert.equal(await privilege('authenticated', 'public.mes_lots_recents(integer)'), true)
    for (const role of ['anon', 'authenticated']) {
      assert.equal(await privilege(role, 'public.candidatures_relancables(uuid, uuid)'), false, role)
    }
    assert.equal(await privilege('anon', 'public.relancer_lot(uuid)'), false)
    assert.equal(await privilege('anon', 'public.mes_lots_recents(integer)'), false)

    // Une entreprise écartée après l'interruption reste où elle est ; les
    // autres repartent. Appel fait avec le seul rôle du navigateur.
    const ecarte = await valider(db, A, [c[5], c[6], c[7]])
    await interrompre(db, A, ecarte)
    const scEcartee = await val(db, 'select search_company_id from applications where id = $1', [c[6]])
    assert.equal(await comme(db, A, "select public.decide_company($1, 'removed')", [scEcartee]), 'removed')
    await db.exec('set role authenticated')
    let relance
    try {
      relance = await relancer(db, A, ecarte)
      await en(db, A)
      await refus(db.query('select * from public.candidatures_relancables($1, $2)', [ecarte, A]), /permission denied/)
      // Lecture cloisonnée : B ne voit aucun lot de A.
      assert.deepEqual(await mesLots(db, B), [])
    } finally {
      await en(db, null)
      await db.exec('reset role')
    }
    assert.deepEqual(
      (await lignes(db, 'select application_id from batch_items where batch_id = $1 order by position', [relance])).map((l) => l.application_id),
      [c[5], c[7]],
    )
    assert.deepEqual(await etat(db, c[6]), { candidature: 'cancelled', travail: 'cancelled', lot: ecarte, essais: 0 })
    await db.exec('set role anon')
    try {
      await refus(db.query('select public.relancer_lot($1)', [ecarte]), /permission denied/)
      await refus(db.query('select * from public.mes_lots_recents()'), /permission denied/)
    } finally {
      await db.exec('reset role')
    }

    // Gmail retiré : approve_send_batch refuse, et la reprise faite juste avant
    // dans la même transaction est défaite. Rien n'est laissé en brouillon.
    const sansGmail = await valider(db, A, [c[8]])
    await interrompre(db, A, sansGmail)
    await db.query('delete from gmail_connections where user_id = $1', [A])
    await refus(relancer(db, A, sansGmail), /gmail_connection_required/)
    assert.deepEqual(await etat(db, c[8]), { candidature: 'cancelled', travail: 'cancelled', lot: sansGmail, essais: 0 })
    await gmail(db, A)
    const reconnecte = await relancer(db, A, sansGmail)
    assert.equal(await val(db, 'select relance_de from send_batches where id = $1', [reconnecte]), sansGmail)
  } finally {
    await db.close()
  }
})

test('mes_lots_recents : départ de 18 h d’un lot automatique, heures d’un lot manuel, limite et connexion exigée', async () => {
  const db = await base()
  try {
    const A = id(1)
    await compte(db, A)
    await gmail(db, A)
    const c = await dossier(db, A, 3)

    // Le lot du matin, tel que prepare_auto_batches l'écrit : brouillon,
    // départ annoncé à 18 h (Paris), aucune tâche avant le départ.
    const auto = await val(db, `
      insert into send_batches(user_id, status, origine, part_le, created_at)
      values ($1, 'draft', 'auto', timezone('Europe/Paris', timezone('Europe/Paris', now())::date + time '18:00'),
              now() - interval '1 hour')
      returning id`, [A])
    await db.query('insert into batch_items(batch_id, application_id, position) values ($1, $2, 1), ($1, $3, 2)', [auto, c[0], c[1]])
    const manuel = await valider(db, A, [c[2]])
    const prevu = await val(db, 'select scheduled_for from delivery_jobs where application_id = $1', [c[2]])

    const lots = await mesLots(db, A)
    assert.deepEqual(lots.map((l) => l.id), [manuel, auto])
    const [m, a] = lots
    assert.deepEqual([a.statut, a.origine, a.total, a.en_attente, a.envoyes, a.a_relancer, a.prochain_envoi, a.approuve_le],
      ['draft', 'auto', 2, 2, 0, 0, null, null])
    const dixHuitHeures = await val(db, "select timezone('Europe/Paris', timezone('Europe/Paris', now())::date + time '18:00')")
    assert.equal(new Date(a.depart_prevu).getTime(), new Date(dixHuitHeures).getTime())
    assert.equal(new Date(dixHuitHeures).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' }), '18:00')
    assert.deepEqual([m.statut, m.origine, m.total, m.en_attente, m.depart_prevu, m.dernier_envoi],
      ['approved', 'manuel', 1, 1, null, null])
    assert.equal(new Date(m.prochain_envoi).getTime(), new Date(prevu).getTime())
    assert.ok(m.approuve_le)

    // Parti : l'heure réelle remplace l'heure prévue.
    await db.query('select public.complete_delivery_job($1, $2)', [await reclamer(db, c[2]), 'gmail-2'])
    const [parti] = await mesLots(db, A, 1)
    assert.equal(parti.id, manuel)
    assert.deepEqual([parti.statut, parti.envoyes, parti.en_attente, parti.prochain_envoi], ['completed', 1, 0, null])
    assert.ok(parti.dernier_envoi)
    assert.equal((await mesLots(db, A, 0)).length, 1, 'la limite vaut au moins 1')
    assert.doesNotMatch(JSON.stringify(await mesLots(db, A)), /@/)

    await refus(mesLots(db, null), /authentication_required/)
  } finally {
    await db.close()
  }
})

// ——— Défauts relevés en revue (08/10) ———

// prepare_auto_batches de 037, horloge figée à 10 h (Paris) : elle ne fait
// rien hors de 7 h – 18 h. Seule l'horloge est remplacée.
async function matinA10h(db) {
  await db.exec(`create or replace function public.horloge_test() returns timestamptz language sql stable as $$
    select timezone('Europe/Paris', timezone('Europe/Paris', now())::date + time '10:00')
  $$;`)
  const m037 = lire(NOM_037)
  const debut = m037.indexOf('create or replace function public.prepare_auto_batches(')
  const corps = m037.slice(debut, m037.indexOf('\n$$;', debut) + 4).replaceAll('now()', 'public.horloge_test()')
  await db.exec(corps)
}

async function modeAutomatique(db, uid) {
  await db.query(`
    insert into pack_entitlements(user_id, payment_reference, credits_total, credits_used, starts_at, expires_at, formule)
    values ($1, $2, 450, 0, now() - interval '1 hour', now() + interval '92 days', 'saison')`, [uid, `cs_test_${uid.slice(-6)}`])
  await db.query(`
    insert into auto_send_settings(user_id, actif, consenti_le, texte_consentement, vu_le)
    values ($1, true, now(), 'accord de test', now())`, [uid])
}

test('« Annuler ce soir » tient toute la journée : le lot n’est pas recréé à l’heure suivante, rien ne part à 18 h', async () => {
  const db = await base()
  try {
    const A = id(1)
    await compte(db, A)
    await gmail(db, A)
    await modeAutomatique(db, A)
    const c = await dossier(db, A, 3)
    await matinA10h(db)

    // 7 h 07 : le lot du soir est préparé.
    assert.equal(await val(db, 'select public.prepare_auto_batches()'), 1)
    const lot = await val(db, "select id from send_batches where user_id = $1 and origine = 'auto'", [A])
    assert.equal(await val(db, 'select count(*)::int from batch_items where batch_id = $1', [lot]), 3)

    // 10 h 30 : la personne l'annule.
    await comme(db, A, 'select public.cancel_auto_batch($1)', [lot])
    const [annule] = await lignes(db, 'select status::text, interrupted_at from send_batches where id = $1', [lot])
    assert.equal(annule.status, 'interrupted')
    assert.ok(annule.interrupted_at)
    assert.equal(await val(db, 'select count(*)::int from batch_items where batch_id = $1', [lot]), 0, 'ses brouillons sont libérés')

    // 11 h 07, puis chaque heure : rien n'est recréé ce jour-là.
    assert.equal(await val(db, 'select public.prepare_auto_batches()'), 0)
    assert.equal(await val(db, 'select public.prepare_auto_batches()'), 0)
    assert.equal(await val(db, "select count(*)::int from send_batches where user_id = $1 and origine = 'auto'", [A]), 1)

    // 18 h : rien ne part.
    assert.equal(await val(db, 'select public.release_auto_batches()'), 0)
    assert.equal(await val(db, 'select count(*)::int from delivery_jobs where user_id = $1', [A]), 0)
    assert.deepEqual((await lignes(db, 'select status::text as s from applications where id = any($1::uuid[])', [c])).map((l) => l.s),
      ['draft', 'draft', 'draft'])

    // La liste des lots dit l'annulation, sans rien à relancer.
    const [vu] = await mesLots(db, A)
    assert.deepEqual([vu.id, vu.statut, vu.origine, vu.total, vu.a_relancer], [lot, 'interrupted', 'auto', 0, 0])
    await refus(comme(db, A, 'select public.cancel_auto_batch($1)', [lot]), /auto_batch_not_cancellable/)
    await refus(relancer(db, A, lot), /lot_rien_a_relancer/)

    // Les brouillons libérés se valident encore à la main, s'il le veut.
    assert.ok(await valider(db, A, [c[0]]))
  } finally {
    await db.close()
  }
})

test('une seule candidature par entreprise : un second dossier ne réécrit ni à la même entreprise ni au même destinataire', async () => {
  const db = await base()
  try {
    const A = id(1)
    await compte(db, A)
    await gmail(db, A)
    const [premiere] = await dossier(db, A, 1)
    const { company_id: entreprise, email } = (await lignes(db, `
      select sc.company_id, c.email from applications a
        join search_companies sc on sc.id = a.search_company_id
        join contacts c on c.id = a.contact_id
       where a.id = $1`, [premiere]))[0]

    // Un second dossier (autre ville, autre métier) où revient la même
    // entreprise, son adresse déjà payée, une lettre prête.
    const secondeCandidature = async (companyId, adresse) => {
      const profil = await val(db, `
        insert into candidate_profiles(user_id, cv_path, cv_original_name, contract, target_role, city,
                                       radius_km, available_from, adult_confirmed)
        values ($1, $2, 'cv.pdf', 'alternance', 'Vendeur', 'Toulon', 25, current_date, true) returning id`, [A, `${A}/cv.pdf`])
      const recherche = await val(db,
        "insert into searches(user_id, candidate_profile_id, status) values ($1, $2, 'ready') returning id", [A, profil])
      const sc = await val(db, `
        insert into search_companies(search_id, company_id, relevance_reason, decision, rank)
        values ($1, $2, 'Métier exercé sur place', 'kept', 1) returning id`, [recherche, companyId])
      const contact = await val(db, `
        insert into contacts(search_company_id, email, verification_status, debite_le)
        values ($1, $2, 'published', now()) returning id`, [sc, adresse])
      return val(db, `
        insert into applications(user_id, search_company_id, contact_id, subject, body)
        values ($1, $2, $3, 'Candidature spontanée', 'Bonjour, je cherche une alternance chez vous dès septembre.')
        returning id`, [A, sc, contact])
    }
    const seconde = await secondeCandidature(entreprise, email)

    // La première est en file : la seconde est refusée, rien ne bouge.
    await valider(db, A, [premiere])
    const erreur = await refus(valider(db, A, [seconde]), /deja_ecrit/)
    assert.ok(JSON.parse(erreur.detail).le, 'le refus porte la date du premier envoi')
    assert.equal((await etat(db, seconde)).candidature, 'draft')
    assert.equal(await val(db, 'select count(*)::int from delivery_jobs where application_id = $1', [seconde]), 0)

    // Partie : toujours refusée.
    await db.query('select public.complete_delivery_job($1, $2)', [await reclamer(db, premiere), 'gmail-1'])
    await refus(valider(db, A, [seconde]), /deja_ecrit/)

    // Une autre entreprise, mais le même destinataire (boîte commune d'un
    // groupe) : refusée aussi.
    const autreEntreprise = await val(db, `
      insert into companies(siren, name, source_url, source_checked_at)
      values ('732829320', 'Autre filiale', 'https://recherche-entreprises.api.gouv.fr/', now()) returning id`)
    const memeBoite = await secondeCandidature(autreEntreprise, email)
    await refus(valider(db, A, [memeBoite]), /deja_ecrit/)

    // Le matin, le lot automatique les écarte d'avance : rien à préparer.
    await modeAutomatique(db, A)
    await matinA10h(db)
    assert.equal(await val(db, 'select public.prepare_auto_batches()'), 0)

    // Un autre compte, lui, peut écrire à cette entreprise.
    const B = id(2)
    await compte(db, B)
    await gmail(db, B)
    const [deB] = await dossier(db, B, 1)
    assert.ok(await valider(db, B, [deB]))
  } finally {
    await db.close()
  }
})
