import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildHunterVerifierRequest,
  normalizeHunterVerification,
  verifyProfessionalEmail,
} from '../functions/_shared/contact-verification.mjs'

test('garde la clé secrète hors de l’URL', () => {
  const request = buildHunterVerifierRequest(' Contact@Example.COM ', 'secret-test')
  assert.equal(request.url.searchParams.get('email'), 'contact@example.com')
  assert.equal(request.url.searchParams.has('api_key'), false)
  assert.equal(request.init.headers['X-API-KEY'], 'secret-test')
})

test('seul valid devient verified', () => {
  const valid = normalizeHunterVerification({ data: { status: 'valid', email: 'a@example.com', score: 98 } })
  const acceptAll = normalizeHunterVerification({ data: { status: 'accept_all', email: 'b@example.com', score: 70 } })
  const unknown = normalizeHunterVerification({ data: { status: 'unknown', email: 'c@example.com' } })
  const invalid = normalizeHunterVerification({ data: { status: 'invalid', email: 'd@example.com' } })

  assert.equal(valid.status, 'verified')
  assert.equal(acceptAll.status, 'risky')
  assert.equal(unknown.status, 'risky')
  assert.equal(invalid.status, 'invalid')
})

test('conserve uniquement les sources web et les borne à vingt', () => {
  const sources = Array.from({ length: 24 }, (_, index) => ({ uri: `https://example.com/${index}` }))
  sources.unshift({ uri: 'javascript:alert(1)' })
  const result = normalizeHunterVerification({ data: { status: 'valid', sources } })
  assert.equal(result.sources.length, 20)
  assert.equal(result.sources.some((source) => source.startsWith('javascript:')), false)
})

test('traite une vérification asynchrone sans la déclarer valide', async () => {
  const result = await verifyProfessionalEmail('test@example.com', 'secret', {
    fetchImplementation: async () => ({ ok: true, status: 202 }),
  })
  assert.equal(result.pending, true)
  assert.equal(result.status, 'unverified')
})

test('signale une demande de suppression comme non réessayable', async () => {
  await assert.rejects(
    verifyProfessionalEmail('test@example.com', 'secret', {
      fetchImplementation: async () => ({ ok: false, status: 451 }),
    }),
    (error) => error.mustForget === true && error.retryable === false,
  )
})

