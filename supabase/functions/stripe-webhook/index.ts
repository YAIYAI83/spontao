import { createClient } from 'npm:@supabase/supabase-js@2'
import { verifierSignatureStripe } from '../_shared/stripe-signature.mjs'
import {
  estSessionSpontaneo,
  lireAbonnement,
  lireFacture,
  verifierAbonnementCheckout,
  verifierAchatStripe,
  verifierClotureStripe,
} from '../_shared/stripe-purchase.mjs'
import { jsonResponse, requireUuid } from '../_shared/request-guards.mjs'

function requis(nom: string) {
  const valeur = Deno.env.get(nom)?.trim()
  if (!valeur) throw new Error(`missing_environment:${nom}`)
  return valeur
}

async function lireStripe(chemin: string, cle: string) {
  const reponse = await fetch(`https://api.stripe.com/v1/${chemin}`, {
    headers: { Authorization: `Bearer ${cle}` },
  })
  if (!reponse.ok) throw new Error('stripe_api_unavailable')
  return reponse.json()
}

const CHECKOUT_PAYE = ['checkout.session.completed', 'checkout.session.async_payment_succeeded']
const CHECKOUT_CLOS = ['checkout.session.expired', 'checkout.session.async_payment_failed']
const ABONNEMENT = ['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted']
const RETRAIT: Record<string, 'refund' | 'dispute'> = { 'charge.refunded': 'refund', 'charge.dispute.created': 'dispute' }

// Retrouve le paiement Spontaneo derrière un PaymentIntent : la page Checkout
// d'un pass, sinon la facture d'un abonnement. Rien trouvé : pas à nous.
async function referenceDuPaiement(paymentIntent: string, cle: string, factureDirecte?: string) {
  const sessions = await lireStripe(
    `checkout/sessions?payment_intent=${encodeURIComponent(paymentIntent)}&limit=1`, cle)
  const session = sessions?.data?.[0]
  if (session && session.mode === 'payment' && estSessionSpontaneo(session)) return session.id as string
  if (/^in_[A-Za-z0-9]+$/.test(String(factureDirecte || ''))) return factureDirecte as string
  try {
    const paiements = await lireStripe(
      `invoice_payments?payment[type]=payment_intent&payment[payment_intent]=${encodeURIComponent(paymentIntent)}&limit=1`, cle)
    const facture = paiements?.data?.[0]?.invoice
    const id = typeof facture === 'string' ? facture : facture?.id
    if (/^in_[A-Za-z0-9]+$/.test(String(id || ''))) return id as string
  } catch { /* Version d'API sans invoice_payments : la facture directe suffisait. */ }
  return null
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405)
  const tailleDeclaree = Number(request.headers.get('content-length') || 0)
  if (tailleDeclaree > 128 * 1024) return jsonResponse({ error: 'request_too_large' }, 413)
  const corps = await request.text()
  if (new TextEncoder().encode(corps).byteLength > 128 * 1024) {
    return jsonResponse({ error: 'request_too_large' }, 413)
  }

  let evenement
  const secretSignature = Deno.env.get('STRIPE_WEBHOOK_SECRET')?.trim()
  if (!secretSignature) return jsonResponse({ error: 'paiement_indisponible' }, 503)
  try {
    evenement = await verifierSignatureStripe(corps, request.headers.get('stripe-signature') || '', secretSignature)
  } catch {
    return jsonResponse({ error: 'signature_invalide' }, 400)
  }
  const type = String(evenement.type)
  const objet = evenement.data?.object
  const paye = CHECKOUT_PAYE.includes(type)
  const clos = CHECKOUT_CLOS.includes(type)
  if (!paye && !clos && !ABONNEMENT.includes(type) && type !== 'invoice.paid' && !RETRAIT[type]) {
    return jsonResponse({ received: true }, 200)
  }
  // Le compte Stripe sert aussi à d'autres activités : une session sans notre
  // référence n'est pas à nous, la refuser la ferait relivrer sans fin.
  if ((paye || clos) && !estSessionSpontaneo(objet)) return jsonResponse({ received: true }, 200)
  // Une session complète mais encore impayée sera traitée au succès différé.
  if (paye && objet?.payment_status !== 'paid') return jsonResponse({ received: true }, 200)

  try {
    const cle = requis('STRIPE_SECRET_KEY')
    const livemode = cle.startsWith('sk_live_')
    if (!livemode && !cle.startsWith('sk_test_')) throw new Error('stripe_key_invalid')
    const service = createClient(requis('SUPABASE_URL'), requis('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const rpc = async (nom: string, args: Record<string, unknown>) => {
      const { data, error } = await service.rpc(nom, args)
      if (error) throw new Error(`${nom}_failed:${error.message}`)
      return data
    }
    const enregistrerAbonnement = async (id: string) => {
      const abonnement = lireAbonnement(await lireStripe(`subscriptions/${encodeURIComponent(id)}`, cle))
      if (!abonnement) return null
      if (abonnement._livemode !== livemode) throw new Error('stripe_livemode_mismatch')
      await rpc('upsert_stripe_subscription', abonnement)
      return abonnement
    }

    if (paye || clos) {
      const identifiant = objet?.id
      if (!/^cs_(test_|live_)[A-Za-z0-9]+$/.test(identifiant)) throw new Error('stripe_session_invalid')
      const session = await lireStripe(`checkout/sessions/${encodeURIComponent(identifiant)}`, cle)
      const intentId = requireUuid(session.client_reference_id, 'stripe_intent')
      const { data: intention, error: selectError } = await service.from('stripe_checkout_intents')
        .select('id,formule,stripe_price_id,amount_cents,currency,livemode,stripe_session_id')
        .eq('id', intentId).single()
      if (selectError || !intention) throw new Error('stripe_intent_not_found')
      if (clos) {
        await rpc('close_stripe_checkout_intent', verifierClotureStripe({ event: evenement, session, intent: intention, livemode }))
        return jsonResponse({ received: true }, 200)
      }
      if (session.mode === 'subscription') {
        const args = verifierAbonnementCheckout({ event: evenement, session, intent: intention, livemode })
        await enregistrerAbonnement(String(session.subscription))
        await rpc('complete_stripe_subscription_checkout', args)
        return jsonResponse({ received: true }, 200)
      }
      const lignes = await lireStripe(`checkout/sessions/${encodeURIComponent(identifiant)}/line_items?limit=2`, cle)
      await rpc('grant_stripe_one_time_purchase',
        verifierAchatStripe({ event: evenement, session, items: lignes, intent: intention, livemode }))
      return jsonResponse({ received: true }, 200)
    }

    if (ABONNEMENT.includes(type)) {
      if (!/^sub_[A-Za-z0-9]+$/.test(String(objet?.id))) throw new Error('stripe_subscription_invalid')
      await enregistrerAbonnement(objet.id)
      return jsonResponse({ received: true }, 200)
    }

    if (type === 'invoice.paid') {
      if (!/^in_[A-Za-z0-9]+$/.test(String(objet?.id))) throw new Error('stripe_invoice_invalid')
      const facture = lireFacture(await lireStripe(`invoices/${encodeURIComponent(objet.id)}`, cle))
      if (!facture) return jsonResponse({ received: true }, 200)
      if (facture.livemode !== livemode) throw new Error('stripe_livemode_mismatch')
      const abonnement = await enregistrerAbonnement(facture.abonnementId)
      if (!abonnement) return jsonResponse({ received: true }, 200)
      // Le nombre d'adresses est celui de l'achat d'origine : changer l'offre
      // en vente ne change jamais un abonnement déjà souscrit.
      const { data: achat, error: achatError } = await service.from('stripe_checkout_intents')
        .select('credits_total').eq('id', abonnement._intent_id).single()
      if (achatError || !achat) throw new Error('stripe_intent_not_found')
      await rpc('grant_stripe_subscription_period', {
        _invoice_id: facture.factureId,
        _subscription_id: facture.abonnementId,
        _user_id: abonnement._user_id,
        _livemode: livemode,
        _credits_total: achat.credits_total,
        _period_end: facture.finPeriode,
      })
      return jsonResponse({ received: true }, 200)
    }

    // Remboursement ou litige : les adresses restantes du paiement sont retirées.
    const paymentIntent = typeof objet?.payment_intent === 'string' ? objet.payment_intent : objet?.payment_intent?.id
    if (!/^pi_[A-Za-z0-9]+$/.test(String(paymentIntent || ''))) return jsonResponse({ received: true }, 200)
    if (objet?.livemode !== livemode) throw new Error('stripe_livemode_mismatch')
    const reference = await referenceDuPaiement(paymentIntent, cle, typeof objet?.invoice === 'string' ? objet.invoice : undefined)
    if (!reference) return jsonResponse({ received: true }, 200)
    const { error: retraitError } = await service.rpc('revoke_stripe_pack', {
      _payment_reference: reference, _event_id: evenement.id, _reason: RETRAIT[type], _livemode: livemode,
    })
    // Une facture d'une autre activité du compte n'a pas de pass ici.
    if (retraitError && !/stripe_pack_not_found/.test(retraitError.message)) {
      throw new Error(`revoke_stripe_pack_failed:${retraitError.message}`)
    }
    return jsonResponse({ received: true }, 200)
  } catch (error) {
    // Réponse non-2xx pour permettre la relivraison et une réconciliation.
    // Aucun contenu de session, adresse ou secret n'est journalisé.
    console.error('stripe_webhook_failed', type, (error as Error)?.message || 'unexpected_error', evenement.id)
    return jsonResponse({ error: 'traitement_indisponible' }, 500)
  }
})
