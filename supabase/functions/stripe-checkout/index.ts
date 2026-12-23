import { createClient } from 'npm:@supabase/supabase-js@2'
import { chargerOffresStripe, comptesDeTest, TEXTE_EXECUTION_IMMEDIATE } from '../_shared/stripe-purchase.mjs'
import { corsHeaders, jsonResponse, readBearerToken, readJsonBody } from '../_shared/request-guards.mjs'

function requis(nom: string) {
  const valeur = Deno.env.get(nom)?.trim()
  if (!valeur) throw new Error(`missing_environment:${nom}`)
  return valeur
}

Deno.serve(async (request) => {
  const cors = corsHeaders(request.headers.get('origin'), Deno.env.get('ALLOWED_ORIGINS') || '')
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405, cors)
  // Interrupteur explicite : configurer des prix de test ne rend pas le site achetable.
  if (Deno.env.get('STRIPE_CHECKOUT_ENABLED') !== 'true') {
    return jsonResponse({ error: 'paiement_non_ouvert' }, 503, cors)
  }

  let service: ReturnType<typeof createClient> | null = null
  let intentionId: string | null = null
  try {
    const token = readBearerToken(request.headers.get('authorization'))
    const contenu = await readJsonBody(request, 4096)
    const offres = chargerOffresStripe(requis('STRIPE_ONE_TIME_OFFERS_JSON'))
    const offre = offres.find((item) => item.id === contenu?.offre)
    if (!offre) return jsonResponse({ error: 'offre_indisponible' }, 400, cors)
    // Sans demande expresse d'exécution immédiate, les adresses ne pourraient
    // pas être fournies pendant le délai de rétractation (L221-25). L'écran
    // n'envoie true que si la personne a coché elle-même la case distincte
    // (accueil et Réglages), au texte TEXTE_EXECUTION_IMMEDIATE.
    if (contenu?.executionImmediate !== true) {
      return jsonResponse({ error: 'execution_immediate_requise' }, 400, cors)
    }

    const cle = requis('STRIPE_SECRET_KEY')
    const livemode = cle.startsWith('sk_live_')
    if (!livemode && !cle.startsWith('sk_test_')) throw new Error('stripe_key_invalid')
    const appUrl = new URL(requis('APP_URL'))
    if (appUrl.protocol !== 'https:') throw new Error('app_url_invalid')
    const supabaseUrl = requis('SUPABASE_URL')
    service = createClient(supabaseUrl, requis('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const utilisateur = createClient(supabaseUrl, requis('SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: identite, error: authError } = await utilisateur.auth.getUser(token)
    if (authError || !identite.user) return jsonResponse({ error: 'authorization_required' }, 401, cors)
    // En mode test, une fausse carte suffit à payer : sur le site réel, cela
    // donnerait de vraies adresses gratuites. Seuls les comptes listés essaient.
    // En mode réel, une liste encore remplie garde la vente fermée au public
    // (paiement de contrôle) ; la vider ouvre la vente.
    const listeAutorises = Deno.env.get('STRIPE_TEST_USER_IDS')?.trim() || ''
    const venteRestreinte = !livemode || listeAutorises !== ''
    if (venteRestreinte && !comptesDeTest(listeAutorises).has(identite.user.id)) {
      return jsonResponse({ error: 'paiement_non_ouvert' }, 503, cors)
    }

    const { data: reservation, error: insertError } = await service
      .rpc('reserve_stripe_checkout_intent', {
        _user_id: identite.user.id,
        _formule: offre.id,
        _stripe_price_id: offre.priceId,
        _credits_total: offre.credits,
        _valid_days: offre.validDays,
        _amount_cents: offre.amountCents,
        _currency: offre.currency,
        _livemode: livemode,
        _consentement: TEXTE_EXECUTION_IMMEDIATE,
      })
    if (insertError?.message?.includes('stripe_checkout_already_open')) {
      return jsonResponse({ error: 'paiement_deja_ouvert' }, 409, cors)
    }
    if (insertError?.message?.includes('stripe_subscription_already_active')) {
      return jsonResponse({ error: 'abonnement_deja_actif' }, 409, cors)
    }
    if (insertError || typeof reservation !== 'string') throw new Error('stripe_intent_create_failed')
    intentionId = reservation

    const retour = new URL('/app/reglages?paiement=retour', appUrl)
    const annulation = new URL('/app/reglages?paiement=annule', appUrl)
    const corps = new URLSearchParams({
      mode: offre.mode,
      client_reference_id: intentionId,
      'line_items[0][price]': offre.priceId,
      'line_items[0][quantity]': '1',
      // Stripe autorise 30 min à 24 h ; 35 min laisse une marge aux latences.
      expires_at: String(Math.floor(Date.now() / 1000) + 35 * 60),
      success_url: retour.toString(),
      cancel_url: annulation.toString(),
      'automatic_tax[enabled]': 'false',
      // La case de la page Stripe ne porte que sur les CGV : sans elle, le
      // bouton de paiement reste inactif, et le webhook refuse d'attribuer un
      // pass à une session où elle manque. La demande d'accès immédiat
      // (L221-25) n'y est plus fusionnée : c'est une case distincte, non
      // cochée, sur Spontao avant cet appel (executionImmediate ci-dessus),
      // dont la base garde le texte et la date.
      'consent_collection[terms_of_service]': 'required',
      'custom_text[terms_of_service_acceptance][message]':
        `J’accepte les [conditions de vente](${new URL('/cgv/', appUrl)}).`,
    })
    if (offre.mode === 'subscription') {
      // Chaque facture future retrouve son compte par ces métadonnées.
      corps.set('subscription_data[metadata][spontaneo_user_id]', identite.user.id)
      corps.set('subscription_data[metadata][spontaneo_intent_id]', intentionId)
    }
    const reponse = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cle}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': `spontaneo-${intentionId}`,
      },
      body: corps,
      signal: AbortSignal.timeout(20000),
    })
    if (!reponse.ok) {
      // Le code Stripe seul (ex. paramètre refusé), jamais le corps ni la clé.
      const detail = await reponse.json().catch(() => ({}))
      console.error('stripe_checkout_refused', reponse.status, String(detail?.error?.code || detail?.error?.param || ''))
      throw new Error('stripe_checkout_create_failed')
    }
    const session = await reponse.json()
    const lienStripe = typeof session.url === 'string' ? new URL(session.url) : null
    if (session.mode !== offre.mode || session.status !== 'open'
      || session.payment_status !== 'unpaid'
      || session.client_reference_id !== intentionId
      || session.livemode !== livemode || !/^cs_(test_|live_)[A-Za-z0-9]+$/.test(session.id)
      || lienStripe?.protocol !== 'https:'
      || lienStripe.hostname !== 'checkout.stripe.com') {
      throw new Error('stripe_checkout_response_invalid')
    }
    const { data: rattachee, error: updateError } = await service
      .rpc('attach_stripe_checkout_session', {
        _intent_id: intentionId,
        _session_id: session.id,
      })
    if (updateError || rattachee !== true) {
      // Le compte peut avoir été supprimé pendant l'appel à Stripe. Dans ce
      // cas, ne jamais rendre une URL dont le paiement serait orphelin.
      try {
        await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(session.id)}/expire`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${cle}` },
        })
      } catch { /* Aucun lien n'est remis même si Stripe est momentanément indisponible. */ }
      throw new Error('stripe_intent_update_failed')
    }
    return jsonResponse({ url: session.url }, 200, cors)
  } catch (error) {
    const code = String((error as Error)?.message || 'unexpected_error')
    if (service && intentionId) {
      // Avant rattachement, aucun lien n'a été remis. Une erreur doit libérer
      // l'intention pour qu'un nouveau clic ne reste pas bloqué 90 secondes.
      try { await service.rpc('abandon_stripe_checkout_intent', { _intent_id: intentionId }) }
      catch { /* L'expiration de la réservation reste le dernier secours. */ }
    }
    if (code === 'authorization_required') return jsonResponse({ error: code }, 401, cors)
    if (code === 'invalid_json' || code === 'request_too_large') return jsonResponse({ error: code }, 400, cors)
    // Ni secret Stripe ni détail de l'erreur fournisseur dans la réponse.
    console.error('stripe_checkout_failed', code)
    return jsonResponse({ error: 'paiement_indisponible' }, 503, cors)
  }
})
