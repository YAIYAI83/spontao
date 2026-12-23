import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coderBrouillon, decoderBrouillon, lireBrouillon, DUREE_BROUILLON } from '../../site/src/lib/dossier-transfert.js'

const maintenant = 1_800_000_000_000
const dossier = {
  creeLe: maintenant,
  contrat: 'alternance',
  niveau: 'bac3',
  familles: ['marketing'],
  metiers: ['Chargé de communication'],
  metiersEcrits: [],
  secteurs: [],
  peuImporte: true,
  ville: 'Lyon',
  rayon: '25',
  taille: 'pme',
  disponibilite: '2026-10',
}

test('le code transporte les réponses accentuées sans CV ni donnée libre', () => {
  const code = coderBrouillon({ ...dossier, cv_path: 'prive.pdf', email: 'test@example.com' }, maintenant)
  assert.ok(code?.startsWith('SP1-'))
  assert.deepEqual(decoderBrouillon(code, maintenant), dossier)
  assert.equal(code.includes('prive.pdf'), false)
})

test('la durée originale ne se renouvelle pas lors du copier-coller', () => {
  const code = coderBrouillon(dossier, maintenant)
  assert.deepEqual(decoderBrouillon(code, maintenant + DUREE_BROUILLON), dossier)
  assert.equal(decoderBrouillon(code, maintenant + DUREE_BROUILLON + 1), null)
})

test('un brouillon expiré, incomplet ou trop grand ne passe pas', () => {
  assert.equal(coderBrouillon({ ...dossier, creeLe: maintenant - DUREE_BROUILLON - 1 }, maintenant), null)
  assert.equal(lireBrouillon(JSON.stringify({ ...dossier, metiers: [] }), maintenant), null)
  assert.equal(lireBrouillon('x'.repeat(4097), maintenant), null)
  assert.equal(decoderBrouillon('SP1-!!!', maintenant), null)
})

test('un code trafiqué ou daté trop loin dans le futur est rejeté', () => {
  assert.equal(decoderBrouillon(`${coderBrouillon(dossier, maintenant)}x`, maintenant), null)
  const futur = coderBrouillon({ ...dossier, creeLe: maintenant + 60_000 }, maintenant)
  assert.ok(futur)
  assert.equal(decoderBrouillon(futur, maintenant - 180_000), null)
})

test('un code fait avant la question de la taille reste lisible, une taille inconnue est refusée', () => {
  const { taille, ...ancien } = dossier
  assert.equal(lireBrouillon(JSON.stringify(ancien), maintenant).taille, 'toutes')
  assert.equal(lireBrouillon(JSON.stringify({ ...dossier, taille: 'geantes' }), maintenant), null)
})
