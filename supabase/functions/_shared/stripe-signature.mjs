// Vérification d'un événement Stripe *avant* toute lecture JSON ou écriture.
// Le corps doit être exactement celui reçu sur HTTP, sans re-sérialisation.
// Cette fonction ne crédite aucun compte : l'idempotence et la livraison
// restent à assurer dans la transaction serveur du futur webhook.

const encodeur = new TextEncoder()

function octetsHexadecimaux(texte) {
  if (!/^[a-fA-F0-9]{64}$/.test(texte)) return null
  const octets = new Uint8Array(32)
  for (let i = 0; i < 32; i += 1) octets[i] = Number.parseInt(texte.slice(i * 2, i * 2 + 2), 16)
  return octets
}

export async function verifierSignatureStripe(corps, entete, secret, maintenant = Date.now()) {
  if (typeof corps !== 'string' || typeof entete !== 'string' || typeof secret !== 'string' || !secret || !Number.isFinite(maintenant)) {
    throw new Error('stripe_signature_invalide')
  }

  let horodatage = null
  const signatures = []
  for (const partie of entete.split(',')) {
    const [nom, valeur, reste] = partie.trim().split('=')
    if (reste !== undefined || !valeur) continue
    if (nom === 't') {
      if (horodatage !== null || !/^[0-9]+$/.test(valeur)) throw new Error('stripe_signature_invalide')
      horodatage = valeur
    } else if (nom === 'v1') {
      const signature = octetsHexadecimaux(valeur)
      if (signature) signatures.push(signature)
    }
  }

  if (horodatage === null || signatures.length === 0) throw new Error('stripe_signature_invalide')
  const secondes = Number(horodatage)
  // Même tolérance de cinq minutes que le SDK Stripe ; le futur est rejeté aussi.
  if (!Number.isSafeInteger(secondes) || Math.abs(maintenant / 1000 - secondes) > 300) {
    throw new Error('stripe_signature_expiree')
  }

  const cle = await crypto.subtle.importKey('raw', encodeur.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  const message = encodeur.encode(`${horodatage}.${corps}`)
  let valide = false
  for (const signature of signatures) {
    // WebCrypto vérifie le MAC sans comparaison de chaînes dépendante du temps.
    if (await crypto.subtle.verify('HMAC', cle, signature, message)) valide = true
  }
  if (!valide) throw new Error('stripe_signature_invalide')

  let evenement
  try {
    evenement = JSON.parse(corps)
  } catch {
    throw new Error('stripe_evenement_invalide')
  }
  if (!evenement || typeof evenement !== 'object' || typeof evenement.id !== 'string' || typeof evenement.type !== 'string') {
    throw new Error('stripe_evenement_invalide')
  }
  return evenement
}
