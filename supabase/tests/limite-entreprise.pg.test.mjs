import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { baseEssai } from '../scripts/base-essai.mjs'

// Migration 046 sur la chaîne réelle des migrations : une entreprise reçoit au
// plus cinq candidatures par période de sept jours, tous candidats confondus.
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const lignes = async (db, sql, params = []) => (await db.query(sql, params)).rows
const val = async (db, sql, params = []) => Object.values((await lignes(db, sql, params))[0] || {})[0]

async function entreprise(db, siren) {
  return val(db, `insert into companies(siren, name, source_url, source_checked_at)
    values ($1, 'Entreprise', 'https://recherche-entreprises.api.gouv.fr/', now()) returning id`, [String(siren)])
}

async function candidat(db, n) {
  const uid = id(n)
  await db.query('insert into auth.users(id) values ($1)', [uid])
  await db.query(`insert into gmail_connections(user_id, gmail_address, refresh_token_secret_id, granted_scopes)
    values ($1, 'candidat@exemple.fr', gen_random_uuid(), array['https://www.googleapis.com/auth/gmail.send'])`, [uid])
  const profil = await val(db, `insert into candidate_profiles(user_id, cv_path, cv_original_name, contract,
      target_role, city, radius_km, available_from, adult_confirmed)
    values ($1, $2, 'cv.pdf', 'alternance', 'Comptable', 'Lyon', 25, current_date, true) returning id`, [uid, `${uid}/cv.pdf`])
  await db.query("insert into storage.objects(bucket_id, name, owner) values ('cvs', $1, $2)", [`${uid}/cv.pdf`, uid])
  const recherche = await val(db,
    "insert into searches(user_id, candidate_profile_id, status) values ($1, $2, 'ready') returning id", [uid, profil])
  return { uid, recherche, rang: 0 }
}

async function candidature(db, qui, societe, email) {
  qui.rang += 1
  const sc = await val(db, `insert into search_companies(search_id, company_id, relevance_reason, decision, rank)
    values ($1, $2, 'Métier exercé sur place', 'kept', $3) returning id`, [qui.recherche, societe, qui.rang])
  const contact = await val(db, `insert into contacts(search_company_id, email, verification_status, debite_le)
    values ($1, $2, 'published', now()) returning id`, [sc, email])
  return val(db, `insert into applications(user_id, search_company_id, contact_id, subject, body)
    values ($1, $2, $3, 'Candidature spontanée', 'Bonjour, je cherche une alternance chez vous dès septembre.')
    returning id`, [qui.uid, sc, contact])
}

const valider = async (db, qui, ids) => {
  await db.query("select set_config('spontaneo.test_uid', $1, false)", [qui.uid])
  const lot = await val(db, 'select public.approve_send_batch($1::uuid[])', [ids])
  await db.query("update delivery_jobs set scheduled_for = now() - interval '1 second' where status = 'queued' and scheduled_for < now() + interval '1 hour'")
  return lot
}
const prendre = async (db) => (await lignes(db, 'select * from public.claim_delivery_job()'))[0]
const envoyer = async (db) => {
  const tache = await prendre(db)
  if (tache) await db.query('select public.complete_delivery_job($1, $2)', [tache.job_id, `gmail-${tache.job_id}`])
  return tache
}
// La cadence d'une même personne (047) : une minute entre deux messages.
const minutePassee = (db, qui) => db.query(
  "update applications set sent_at = sent_at - interval '61 seconds' where user_id = $1 and sent_at > now() - interval '60 seconds'", [qui.uid])
const travail = (db, app) => lignes(db, `select status, attempt_count, send_day::text as jour,
  timezone('Europe/Paris', scheduled_for)::date::text as depart,
  extract(epoch from scheduled_for - now()) / 86400 as jours from delivery_jobs where application_id = $1`, [app]).then((r) => r[0])

test('la sixième candidature d’une entreprise attend, puis part quand une place se libère', async () => {
  const db = await baseEssai({ sauf: ['0035_'] })
  try {
    const societe = await entreprise(db, 300000001)
    const autre = await entreprise(db, 300000002)
    for (let n = 1; n <= 5; n++) {
      const qui = await candidat(db, n)
      await valider(db, qui, [await candidature(db, qui, societe, `rh${n}@exemple.fr`)])
      assert.ok(await envoyer(db), `envoi ${n}`)
    }
    // Le premier des cinq date d'il y a six jours : une place dans un jour.
    await db.query("update applications set sent_at = now() - interval '6 days' where user_id = $1", [id(1)])

    const six = await candidat(db, 6)
    const visee = await candidature(db, six, societe, 'rh6@exemple.fr')
    const libre = await candidature(db, six, autre, 'rh@autre.fr')
    const lot = await valider(db, six, [visee, libre])

    // Le report ne bloque pas le reste du lot.
    assert.equal((await envoyer(db)).application_id, libre)
    await minutePassee(db, six)
    assert.equal(await prendre(db), undefined)
    const attente = await travail(db, visee)
    assert.equal(attente.status, 'queued')
    assert.equal(attente.attempt_count, 0)
    assert.ok(Math.abs(Number(attente.jours) - 1) < 0.01, `départ dans ${attente.jours} jour`)
    assert.equal(attente.jour, attente.depart)
    assert.equal(await val(db, 'select status::text from send_batches where id = $1', [lot]), 'sending')

    // Une place se libère : le message part.
    await db.query("update applications set sent_at = now() - interval '8 days' where user_id = $1", [id(1)])
    await db.query("update delivery_jobs set scheduled_for = now() - interval '1 second' where application_id = $1", [visee])
    assert.equal((await envoyer(db)).application_id, visee)
    assert.equal(await val(db, 'select status::text from send_batches where id = $1', [lot]), 'completed')
  } finally {
    await db.close()
  }
})

test('même adresse pour des sociétés différentes : la limite est commune, et un départ repoussé s’annule', async () => {
  const db = await baseEssai({ sauf: ['0035_'] })
  try {
    for (let n = 1; n <= 5; n++) {
      const qui = await candidat(db, n)
      await valider(db, qui, [await candidature(db, qui, await entreprise(db, 300000010 + n), 'siege@groupe.fr')])
      assert.ok(await envoyer(db))
    }
    const six = await candidat(db, 6)
    const app = await candidature(db, six, await entreprise(db, 300000099), 'siege@groupe.fr')
    const lot = await valider(db, six, [app])
    assert.equal(await prendre(db), undefined)
    assert.ok(Number((await travail(db, app)).jours) > 6.9)
    await db.query('select public.interrupt_send_batch($1)', [lot])
    assert.equal((await travail(db, app)).status, 'cancelled')
  } finally {
    await db.close()
  }
})

test('un départ repoussé sur un jour déjà plein passe au jour suivant : le plafond quotidien tient', async () => {
  const db = await baseEssai({ sauf: ['0035_'] })
  try {
    const societe = await entreprise(db, 300000001)
    for (let n = 1; n <= 5; n++) {
      const qui = await candidat(db, n)
      await valider(db, qui, [await candidature(db, qui, societe, `rh${n}@exemple.fr`)])
      await envoyer(db)
    }
    const six = await candidat(db, 6)
    const pleines = []
    for (let i = 0; i < 9; i++) pleines.push(await candidature(db, six, await entreprise(db, 300000200 + i), `rh${i}@plein.fr`))
    pleines.push(await candidature(db, six, await entreprise(db, 300000300), 'rh@plein-dix.fr'))
    await valider(db, six, pleines)
    // Dix messages déjà prévus le jour où la place se libère.
    await db.query(`update delivery_jobs set send_day = timezone('Europe/Paris', now() + interval '7 days')::date,
      scheduled_for = now() + interval '7 days' where user_id = $1`, [six.uid])
    const app = await candidature(db, six, societe, 'rh6@exemple.fr')
    await valider(db, six, [app])
    assert.equal(await prendre(db), undefined)
    const attente = await travail(db, app)
    assert.ok(Number(attente.jours) > 7.9 && Number(attente.jours) < 8.1, `départ dans ${attente.jours} jours`)
    assert.equal(attente.jour, attente.depart)
  } finally {
    await db.close()
  }
})

test('le calcul du créneau n’est pas ouvert au navigateur', async () => {
  const db = await baseEssai({ sauf: ['0035_'] })
  try {
    for (const role of ['anon', 'authenticated']) {
      assert.equal(await val(db, `select has_function_privilege('${role}', 'public.creneau_entreprise(uuid)', 'execute')`), false)
      assert.equal(await val(db, `select has_function_privilege('${role}', 'public.claim_delivery_job()', 'execute')`), false)
    }
    assert.equal(await val(db, "select has_function_privilege('service_role', 'public.claim_delivery_job()', 'execute')"), true)
  } finally {
    await db.close()
  }
})

test('un passage sert plusieurs personnes, mais jamais deux messages rapprochés d’une même personne', async () => {
  const db = await baseEssai({ sauf: ['0035_'] })
  try {
    const [un, deux] = [await candidat(db, 1), await candidat(db, 2)]
    const lots = [[], []]
    for (let i = 0; i < 3; i++) lots[0].push(await candidature(db, un, await entreprise(db, 300000400 + i), `rh${i}@un.fr`))
    for (let i = 0; i < 2; i++) lots[1].push(await candidature(db, deux, await entreprise(db, 300000500 + i), `rh${i}@deux.fr`))
    await valider(db, un, lots[0])
    await valider(db, deux, lots[1])

    // Cinq messages en retard : un seul par personne à ce passage.
    const premier = await prendre(db)
    // Encore en cours d'envoi, il bloque déjà le suivant de la même personne.
    const second = await envoyer(db)
    assert.notEqual(premier.user_id, second.user_id)
    assert.equal(await prendre(db), undefined)
    await db.query('select public.complete_delivery_job($1, $2)', [premier.job_id, 'gmail-premier'])
    assert.equal(await prendre(db), undefined)

    // Une minute plus tard, un de plus chacun ; rien n'a été repoussé ni perdu.
    await minutePassee(db, un)
    await minutePassee(db, deux)
    assert.notEqual((await envoyer(db)).user_id, (await envoyer(db)).user_id)
    assert.equal(await prendre(db), undefined)
    await minutePassee(db, un)
    assert.equal((await envoyer(db)).user_id, un.uid)
    assert.equal(await val(db, "select count(*)::int from delivery_jobs where status = 'sent'"), 5)
    assert.equal(await val(db, "select count(*)::int from send_batches where status = 'completed'"), 2)
  } finally {
    await db.close()
  }
})

test('un envoi figé ne bloque pas la personne plus d’une minute', async () => {
  const db = await baseEssai({ sauf: ['0035_'] })
  try {
    const qui = await candidat(db, 1)
    const apps = [await candidature(db, qui, await entreprise(db, 300000601), 'rh@a.fr'), await candidature(db, qui, await entreprise(db, 300000602), 'rh@b.fr')]
    await valider(db, qui, apps)
    const fige = await prendre(db)
    assert.equal(await prendre(db), undefined)
    await db.query("update delivery_jobs set locked_at = now() - interval '2 minutes' where id = $1", [fige.job_id])
    assert.notEqual((await prendre(db)).job_id, fige.job_id)
  } finally {
    await db.close()
  }
})

test('le travailleur traite une file bornée et la tâche planifiée lui laisse le temps', () => {
  const travailleur = readFileSync(new URL('../functions/delivery-worker/index.ts', import.meta.url), 'utf8')
  assert.match(travailleur, /MESSAGES_PAR_PASSAGE = 10/)
  assert.match(travailleur, /DERNIER_DEPART_MS = 40_000/)
  assert.match(travailleur, /resultat\.status === 'reconciliation'[\s\S]{0,40}return/, 'une écriture perdue arrête le passage')
  const migration = readFileSync(new URL('../migrations/202612230047_cadence_envois.sql', import.meta.url), 'utf8')
  assert.match(migration, /'spontaneo-envoi'[\s\S]*timeout_milliseconds := 120000/)
})
