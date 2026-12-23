import assert from 'node:assert/strict'
import test from 'node:test'

import {
  corsHeaders,
  normalizeAllowedOrigins,
  publicError,
  readBearerToken,
  readJsonBody,
  requireUuid,
} from '../functions/_shared/request-guards.mjs'

test('normalise une liste blanche d’origines sans joker', () => {
  assert.deepEqual(
    normalizeAllowedOrigins('https://spontaneo.fr/, http://localhost:4321,https://spontaneo.fr'),
    ['https://spontaneo.fr', 'http://localhost:4321'],
  )
  assert.equal(corsHeaders('https://inconnu.fr', 'https://spontaneo.fr')['Access-Control-Allow-Origin'], undefined)
  assert.equal(
    corsHeaders('https://spontaneo.fr/', 'https://spontaneo.fr')['Access-Control-Allow-Origin'],
    'https://spontaneo.fr',
  )
})

test('refuse les en-têtes d’autorisation ambigus', () => {
  assert.equal(readBearerToken('Bearer jeton-test'), 'jeton-test')
  assert.throws(() => readBearerToken('Basic abc'), /authorization_required/)
  assert.throws(() => readBearerToken('Bearer deux jetons'), /authorization_required/)
})

test('valide les UUID avant toute requête de base', () => {
  assert.equal(
    requireUuid('019be5b0-69e9-7fa4-ae0a-b38ef172f1f7', 'search_id'),
    '019be5b0-69e9-7fa4-ae0a-b38ef172f1f7',
  )
  assert.throws(() => requireUuid('../secret', 'search_id'), /search_id_invalid/)
})

test('limite et décode le corps JSON', async () => {
  const request = new Request('https://example.test', {
    method: 'POST',
    body: JSON.stringify({ recherche: 'communication' }),
  })
  assert.deepEqual(await readJsonBody(request), { recherche: 'communication' })

  const tooLarge = new Request('https://example.test', {
    method: 'POST',
    body: 'x'.repeat(33),
  })
  await assert.rejects(() => readJsonBody(tooLarge, 32), /request_too_large/)
})

test('une adresse refusée par le serveur de l’entreprise a son code, sans débit à expliquer', () => {
  // L'écran dit « Adresse refusée par le serveur de l'entreprise : rien n'est
  // décompté » : sans ce code, il recevrait « invalid_request » ou une 500.
  assert.deepEqual(publicError(new Error('adresse_refusee')), { status: 400, code: 'adresse_refusee' })
  assert.deepEqual(publicError(Object.assign(new Error('adresse_refusee'), { conclu: false, raison: 'serveur_muet' })), {
    status: 400,
    code: 'adresse_refusee',
  })
})

test('ne révèle pas les erreurs internes', () => {
  assert.deepEqual(publicError(new Error('postgres_password=secret')), {
    status: 500,
    code: 'unexpected_error',
  })
  assert.deepEqual(publicError(new TypeError('Clé privée absente : abc')), {
    status: 400,
    code: 'invalid_request',
  })
})
