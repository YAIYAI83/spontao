import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifierSignatureStripe } from '../functions/_shared/stripe-signature.mjs'

const secret = 'whsec_test_local_sans_compte'
const maintenant = 1_800_000_000_000
const date = String(maintenant / 1000)
const corps = '{"id":"evt_test_1","type":"checkout.session.completed","data":{"object":{"id":"cs_test_1"}}}'
const encodeur = new TextEncoder()

async function signer(contenu = corps, horodatage = date, cleSecrete = secret) {
  const cle = await crypto.subtle.importKey('raw', encodeur.encode(cleSecrete), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', cle, encodeur.encode(`${horodatage}.${contenu}`)))
  return [...signature].map((octet) => octet.toString(16).padStart(2, '0')).join('')
}

test('accepte le corps brut signé et retourne l’événement', async () => {
  const signature = await signer()
  const evenement = await verifierSignatureStripe(corps, `t=${date},v1=${signature}`, secret, maintenant)
  assert.equal(evenement.id, 'evt_test_1')
})

test('refuse le corps modifié, même si le JSON reste équivalent', async () => {
  const signature = await signer()
  await assert.rejects(verifierSignatureStripe(` ${corps}`, `t=${date},v1=${signature}`, secret, maintenant), /stripe_signature_invalide/)
})

test('ignore v0 et accepte l’une de plusieurs signatures v1 lors d’une rotation', async () => {
  const signature = await signer()
  const entete = `t=${date},v0=${signature},v1=${'0'.repeat(64)},v1=${signature}`
  assert.equal((await verifierSignatureStripe(corps, entete, secret, maintenant)).id, 'evt_test_1')
  await assert.rejects(verifierSignatureStripe(corps, `t=${date},v0=${signature}`, secret, maintenant), /stripe_signature_invalide/)
})

test('refuse une autre clé, un horodatage changé ou doublé', async () => {
  const signature = await signer()
  await assert.rejects(verifierSignatureStripe(corps, `t=${date},v1=${signature}`, 'whsec_autre', maintenant), /stripe_signature_invalide/)
  await assert.rejects(verifierSignatureStripe(corps, `t=${Number(date) + 1},v1=${signature}`, secret, maintenant), /stripe_signature_invalide/)
  await assert.rejects(verifierSignatureStripe(corps, `t=${date},t=${date},v1=${signature}`, secret, maintenant), /stripe_signature_invalide/)
})

test('refuse une livraison trop ancienne ou datée de plus de cinq minutes dans le futur', async () => {
  const ancienne = String(Number(date) - 301)
  const future = String(Number(date) + 301)
  await assert.rejects(verifierSignatureStripe(corps, `t=${ancienne},v1=${await signer(corps, ancienne)}`, secret, maintenant), /stripe_signature_expiree/)
  await assert.rejects(verifierSignatureStripe(corps, `t=${future},v1=${await signer(corps, future)}`, secret, maintenant), /stripe_signature_expiree/)
})

test('refuse un JSON invalide même si son corps est correctement signé', async () => {
  const mauvaisCorps = '{'
  await assert.rejects(verifierSignatureStripe(mauvaisCorps, `t=${date},v1=${await signer(mauvaisCorps)}`, secret, maintenant), /stripe_evenement_invalide/)
})
