import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TAILLES } from '../../site/src/donnees/questionnaire.js'
import { tranchesPour } from '../functions/_shared/ciblage.mjs'
import { chercherEntreprises, critereDepuisProfil } from '../functions/_shared/recherche-entreprises.mjs'
import { baseEssai } from '../scripts/base-essai.mjs'

const profil = (plus) => ({ job_families: ['commerce'], target_roles: ['Commercial', 'Conseiller de vente'], sectors: [], ...plus })

test('tranches : PME et grandes se partagent tout, le minimum du métier reste', () => {
  assert.deepEqual([...tranchesPour('12', 'pme'), ...tranchesPour('12', 'grandes')], tranchesPour('12'))
  assert.deepEqual(tranchesPour('12', 'pme'), ['12', '21', '22', '31'])
  assert.equal(tranchesPour('22', 'grandes')[0], '32')
  assert.deepEqual(tranchesPour('01', 'inconnue'), tranchesPour('01'))
})

test('la taille choisie part dans chaque requête, avec ou sans secteur, jamais vide', async () => {
  for (const sectors of [[], ['commerce']]) {
    for (const taille of ['pme', 'grandes']) {
      let critere
      try { critere = critereDepuisProfil(profil({ sectors, company_size: taille })) } catch (e) { if (e.message === 'sectors_unknown') continue; throw e }
      const demandes = []
      await chercherEntreprises(critere, {
        postalCodes: ['83000'],
        lire: async (entree) => { demandes.push(entree.employeeRanges); return { companies: [], totalResults: 0 } },
      })
      assert.ok(demandes.length > 0)
      for (const tranches of demandes) {
        assert.ok(tranches.length > 0, 'une liste vide ne filtrerait plus rien')
        assert.ok(tranches.every((t) => (Number(t) < 32) === (taille === 'pme')))
      }
    }
  }
})

test('base : trois valeurs, celles du questionnaire, « toutes » par défaut', async () => {
  const db = await baseEssai()
  try {
    const uid = '00000000-0000-4000-8000-000000000001'
    await db.query('insert into auth.users(id) values ($1)', [uid])
    const creer = (colonnes = '', valeurs = '') => db.query(`insert into candidate_profiles(user_id, cv_path, cv_original_name, contract, target_role, city, radius_km, nationwide, available_from, adult_confirmed${colonnes})
      values ($1, 'a/cv.pdf', 'cv.pdf', 'alternance', 'Commercial', 'Toulon', 25, false, current_date, true${valeurs}) returning company_size`, [uid])
    assert.equal((await creer()).rows[0].company_size, 'toutes')
    for (const { id } of TAILLES) assert.equal((await creer(', company_size', `, '${id}'`)).rows[0].company_size, id)
    await assert.rejects(creer(', company_size', ", 'geantes'"), /company_size_known/)
  } finally { await db.close() }
})
