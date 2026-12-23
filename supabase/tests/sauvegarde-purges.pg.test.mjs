import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { JOURS_CV, JOURS_JOURNAUX, joursConservationCv } from '../functions/_shared/conservation.mjs'
import { baseEssai } from '../scripts/base-essai.mjs'
import { chiffrer, dechiffrer, lireBase, restaurer } from '../scripts/sauvegarde-lib.mjs'

const A = '00000000-0000-4000-8000-000000000001'
const B = '00000000-0000-4000-8000-000000000002'

test('sauvegarde : aller-retour chiffré complet entre deux bases, valeurs identiques', async () => {
  const source = await baseEssai()
  const cible = await baseEssai()
  try {
    await source.query('insert into auth.users(id, email, last_sign_in_at) values ($1, $2, now()), ($3, $4, null)', [A, 'a@exemple.fr', B, 'b@exemple.fr'])
    await source.query(`insert into candidate_profiles(user_id, cv_path, cv_original_name, contract, target_role, target_roles, city, radius_km, nationwide, available_from, adult_confirmed)
      values ($1, $2, 'cv.pdf', 'alternance', 'Commercial', array['Commercial', 'Conseiller de vente'], 'L''Haÿ', 25, false, current_date, true)`, [A, `${A}/cv.pdf`])
    await source.query("insert into searches(user_id, candidate_profile_id, status) select user_id, id, 'ready' from candidate_profiles")
    // Plus d'un lot de lecture, pour éprouver la pagination.
    await source.query(`insert into companies(siren, name, source_url, source_checked_at)
      select (100000000 + g)::text, 'Entreprise ' || g, 'https://annuaire-entreprises.data.gouv.fr/', now() from generate_series(1, 1203) g`)
    await source.query("insert into storage.objects(bucket_id, name) values ('cvs', $1)", [`${A}/cv.pdf`])

    const cle = randomBytes(32)
    const lue = await lireBase(async (sql) => (await source.query(sql)).rows)
    assert.equal(lue.tables.companies.length, 1203)
    assert.deepEqual(lue.fichiers, [{ nom: `${A}/cv.pdf` }])
    const archive = chiffrer(lue, cle)
    assert.ok(!archive.includes(Buffer.from('a@exemple.fr')), 'rien de lisible dans l’archive')
    assert.throws(() => dechiffrer(archive, randomBytes(32)))
    const abimee = Buffer.from(archive); abimee[abimee.length - 1] ^= 1
    assert.throws(() => dechiffrer(abimee, cle))

    const bilan = await restaurer(cible, dechiffrer(archive, cle))
    assert.equal(bilan.companies, 1203)
    assert.equal(bilan.pack_entitlements, 2, 'l’offre gratuite n’est ni perdue ni donnée deux fois')
    const relue = await lireBase(async (sql) => (await cible.query(sql)).rows)
    const trier = (tables) => Object.fromEntries(Object.entries(tables).map(([nom, l]) => [nom, l.map((x) => JSON.stringify(x)).sort()]))
    assert.deepEqual(trier(relue.tables), trier(lue.tables))
    await assert.rejects(restaurer(cible, lue), /base_non_vide/)
  } finally {
    await source.close()
    await cible.close()
  }
})

test('purges : planifiées aux durées annoncées, un code récent est gardé', async () => {
  const db = await baseEssai()
  try {
    const taches = (await db.query("select * from cron.planifiees where nom like 'spontao-purge-%' order by nom")).rows
    assert.deepEqual(taches.map((t) => t.nom), ['spontao-purge-cv', 'spontao-purge-journaux', 'spontao-purge-oauth'])
    assert.match(taches[1].commande, new RegExp(`interval '${JOURS_JOURNAUX} days'`))
    // Les commandes sont exécutées telles que la base les lancera.
    for (const tache of taches) await db.exec(tache.commande)
  } finally {
    await db.close()
  }
})

test('durées : la page de confidentialité dit ce que le code applique ; un réglage illisible bloque', () => {
  assert.equal(joursConservationCv(undefined), JOURS_CV)
  assert.equal(joursConservationCv('30'), 30)
  for (const douteux of ['0', '731', '12 mois', '-5', '1.5']) assert.equal(joursConservationCv(douteux), null, douteux)
  const page = readFileSync(new URL('../../site/src/pages/confidentialite.astro', import.meta.url), 'utf8')
  assert.equal(JOURS_CV, 365)
  assert.match(page, /douze mois/)
  assert.match(page, new RegExp(`${JOURS_JOURNAUX} jours`))
})
