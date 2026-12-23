// Offres ponctuelles configurées uniquement côté serveur. Aucune valeur par
// défaut : le site reste fermé tant que l'offre et le compte Stripe ne sont
// pas arrêtés puis configurés explicitement.
const prix = /^price_[A-Za-z0-9]+$/
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

// Formules prélevées chaque mois ; les autres se paient une fois. Même liste que
// formule_est_abonnement (migration 044). « mensuel », « saison » et « annee »
// ne sont plus vendus depuis le 23/12/2026 : ils restent lus pour les droits
// déjà achetés, et rien ne les propose sans une ligne dans la configuration.
export const ABONNEMENTS = ['essentiel', 'pro', 'premium', 'mensuel']
const FORMULES = [...ABONNEMENTS, 'saison', 'annee']

export function chargerOffresStripe(configuration) {
  let offres
  try { offres = JSON.parse(configuration) } catch { throw new Error('stripe_offers_invalid') }
  if (!Array.isArray(offres) || offres.length === 0) throw new Error('stripe_offers_invalid')
  const ids = new Set()
  const prixIds = new Set()
  for (const offre of offres) {
    const abonnement = ABONNEMENTS.includes(offre?.id)
    if (!offre || typeof offre !== 'object'
      || !FORMULES.includes(offre.id)
      || (offre.mode ?? 'payment') !== (abonnement ? 'subscription' : 'payment')
      || !prix.test(offre.priceId)
      || !Number.isInteger(offre.credits) || offre.credits < 1 || offre.credits > 10000
      || !Number.isInteger(offre.validDays) || offre.validDays < 1 || offre.validDays > 366
      || !Number.isInteger(offre.amountCents) || offre.amountCents < 1
      || offre.currency !== 'eur'
      || ids.has(offre.id) || prixIds.has(offre.priceId)) {
      throw new Error('stripe_offers_invalid')
    }
    ids.add(offre.id)
    prixIds.add(offre.priceId)
  }
  return offres.map((offre) => ({ ...offre, mode: ABONNEMENTS.includes(offre.id) ? 'subscription' : 'payment' }))
}

// Texte exact de la demande d'exécution immédiate (code de la consommation,
// L221-25), case distincte et non cochée de l'accueil et de Réglages
// (TEXTE_ACCES_IMMEDIAT de site/src/donnees/liens.js, identique mot pour mot) ;
// la base garde celui-ci avec sa date, et les CGV le citent.
export const TEXTE_EXECUTION_IMMEDIATE =
  'Je demande l’accès immédiat à mes adresses. Si je me rétracte dans les 14 jours, je paierai la part déjà utilisée.'

// Case des CGV cochée sur la page Stripe. Du 30/09/2026 au 02/10/2026, elle
// portait aussi la demande d'accès immédiat ; celle-ci est revenue sur
// Spontao, en case distincte. Les sessions créées avant la case Stripe
// (30/09/2026, case alors dans Réglages) n'avaient pas ce champ : elles sont
// reconnues par l'absence de toute collecte de consentement.
export function consentementRecueilli(session) {
  if (session?.consent_collection?.terms_of_service !== 'required') return session?.consent_collection == null
  return session?.consent?.terms_of_service === 'accepted'
}

const horodatage = (secondes) => Number.isSafeInteger(secondes) && secondes > 0
  ? new Date(secondes * 1000).toISOString() : null

// Page Checkout d'un abonnement payée : l'intention est close, sans pass.
export function verifierAbonnementCheckout({ event, session, intent, livemode }) {
  if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event?.type)
    || event.account != null
    || event.data?.object?.id !== session?.id
    || session.object !== 'checkout.session'
    || session.mode !== 'subscription'
    || session.status !== 'complete'
    || session.payment_status !== 'paid'
    || !consentementRecueilli(session)
    || !uuid.test(session.client_reference_id)
    || session.client_reference_id !== intent?.id
    || !ABONNEMENTS.includes(intent.formule)
    || typeof livemode !== 'boolean'
    || session.livemode !== livemode || event.livemode !== livemode || intent.livemode !== livemode
    || (livemode ? !session.id.startsWith('cs_live_') : !session.id.startsWith('cs_test_'))
    || (intent.stripe_session_id && intent.stripe_session_id !== session.id)
    || !/^sub_[A-Za-z0-9]+$/.test(String(session.subscription || ''))) {
    throw new Error('stripe_subscription_mismatch')
  }
  return { _intent_id: intent.id, _session_id: session.id, _event_id: event.id, _livemode: livemode }
}

// Abonnement relu chez Stripe. Les métadonnées posées au Checkout disent à qui
// il appartient ; sans elles, il ne vient pas de Spontaneo. Stripe a déplacé la
// fin de période de l'abonnement vers ses lignes : les deux formes sont lues.
export function lireAbonnement(abonnement) {
  const meta = abonnement?.metadata || {}
  if (abonnement?.object !== 'subscription'
    || !/^sub_[A-Za-z0-9]+$/.test(String(abonnement.id))
    || !uuid.test(String(meta.spontaneo_user_id || ''))
    || !uuid.test(String(meta.spontaneo_intent_id || ''))) {
    return null
  }
  const client = typeof abonnement.customer === 'string' ? abonnement.customer : abonnement.customer?.id
  if (!/^cus_[A-Za-z0-9]+$/.test(String(client || ''))) return null
  const fin = abonnement.current_period_end ?? abonnement.items?.data?.[0]?.current_period_end
  return {
    _subscription_id: abonnement.id,
    _user_id: meta.spontaneo_user_id,
    _customer_id: client,
    _intent_id: meta.spontaneo_intent_id,
    _livemode: abonnement.livemode === true,
    _status: String(abonnement.status),
    // Le portail Stripe récent programme la fin par `cancel_at` et laisse
    // `cancel_at_period_end` à faux : les deux disent « résilié, sans suite ».
    _cancel_at_period_end: abonnement.cancel_at_period_end === true
      || (Number.isSafeInteger(abonnement.cancel_at) && abonnement.cancel_at > 0),
    _current_period_end: horodatage(fin),
  }
}

// Facture payée d'un abonnement : identifiant, abonnement et fin de période.
export function lireFacture(facture) {
  const abonnement = facture?.subscription
    ?? facture?.parent?.subscription_details?.subscription
  const idAbonnement = typeof abonnement === 'string' ? abonnement : abonnement?.id
  const fin = facture?.lines?.data?.[0]?.period?.end
  if (facture?.object !== 'invoice'
    || !/^in_[A-Za-z0-9]+$/.test(String(facture.id))
    || facture.status !== 'paid'
    || !/^sub_[A-Za-z0-9]+$/.test(String(idAbonnement || ''))
    || !horodatage(fin)) {
    return null
  }
  return { factureId: facture.id, abonnementId: idAbonnement, finPeriode: horodatage(fin), livemode: facture.livemode === true }
}

// Comptes autorisés à payer en mode test, séparés par des virgules. Une valeur
// absente ou mal formée n'autorise personne.
export function comptesDeTest(configuration) {
  const ids = String(configuration || '').split(',').map((id) => id.trim()).filter(Boolean)
  return new Set(ids.every((id) => uuid.test(id)) ? ids : [])
}

export function estSessionSpontaneo(session) {
  return uuid.test(String(session?.client_reference_id || ''))
}

export function verifierAchatStripe({ event, session, items, intent, livemode }) {
  const eventSession = event?.data?.object
  const lignes = items?.data
  const ligne = lignes?.[0]
  if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event?.type)
    || event.account != null
    || eventSession?.object !== 'checkout.session'
    || !/^cs_(test_|live_)[A-Za-z0-9]+$/.test(eventSession.id)
    || eventSession.id !== session?.id
    || session.object !== 'checkout.session'
    || session.client_reference_id !== intent?.id
    || !uuid.test(session.client_reference_id)
    || session.mode !== 'payment'
    || session.status !== 'complete'
    || session.payment_status !== 'paid'
    || !consentementRecueilli(session)
    || typeof livemode !== 'boolean'
    || session.livemode !== livemode
    || event.livemode !== livemode
    || (livemode ? !session.id.startsWith('cs_live_') : !session.id.startsWith('cs_test_'))
    || intent.livemode !== livemode
    || (intent.stripe_session_id && intent.stripe_session_id !== session.id)
    || session.currency !== 'eur'
    || session.currency !== intent.currency
    || session.amount_total !== intent.amount_cents
    || !Array.isArray(lignes) || lignes.length !== 1 || items.has_more !== false
    || ligne.quantity !== 1
    || ligne.price?.id !== intent.stripe_price_id
    || ligne.price?.type !== 'one_time'
    || ligne.price?.recurring !== null
    || ligne.currency !== session.currency
    || ligne.amount_total !== session.amount_total) {
    throw new Error('stripe_purchase_mismatch')
  }
  return {
    _intent_id: intent.id,
    _session_id: session.id,
    _event_id: event.id,
    _price_id: ligne.price.id,
    _amount_cents: session.amount_total,
    _currency: session.currency,
    _livemode: livemode,
  }
}

export function verifierClotureStripe({ event, session, intent, livemode }) {
  const raison = event?.type === 'checkout.session.expired' ? 'expired'
    : event?.type === 'checkout.session.async_payment_failed' ? 'async_failed'
      : null
  const objet = event?.data?.object
  if (!raison || event.account != null
    || objet?.object !== 'checkout.session'
    || objet.id !== session?.id
    || session.object !== 'checkout.session'
    || !/^cs_(test_|live_)[A-Za-z0-9]+$/.test(session.id)
    || !uuid.test(session.client_reference_id)
    || session.client_reference_id !== intent?.id
    || !['payment', 'subscription'].includes(session.mode)
    || session.livemode !== livemode
    || event.livemode !== livemode
    || intent.livemode !== livemode
    || (intent.stripe_session_id && intent.stripe_session_id !== session.id)
    || (raison === 'expired' && (session.status !== 'expired' || session.payment_status === 'paid'))
    || (raison === 'async_failed' && (session.status !== 'complete' || session.payment_status !== 'unpaid'))) {
    throw new Error('stripe_closure_mismatch')
  }
  return { _intent_id: intent.id, _session_id: session.id, _reason: raison }
}

export function classerCheckoutAvantEffacement(session, intent, livemode) {
  if (!intent || !session || session.object !== 'checkout.session'
    || session.id !== intent.stripe_session_id
    || session.client_reference_id !== intent.id
    || !['payment', 'subscription'].includes(session.mode)
    || session.livemode !== livemode || intent.livemode !== livemode) {
    throw new Error('stripe_session_mismatch')
  }
  if (session.status === 'open' && session.payment_status === 'unpaid') return 'expirer'
  if (session.status === 'expired' && session.payment_status === 'unpaid') return 'clore'
  if (session.status === 'complete') return 'attendre_paiement'
  throw new Error('stripe_session_mismatch')
}
