import { createClient } from 'npm:@supabase/supabase-js@2'
import { classerCheckoutAvantEffacement } from '../_shared/stripe-purchase.mjs'
import { corsHeaders, jsonResponse, readBearerToken } from '../_shared/request-guards.mjs'

function requis(nom: string) {
  const valeur = Deno.env.get(nom)?.trim()
  if (!valeur) throw new Error(`missing_environment:${nom}`)
  return valeur
}

Deno.serve(async (request) => {
  const cors = corsHeaders(request.headers.get('origin'), Deno.env.get('ALLOWED_ORIGINS') || '')
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405, cors)
  try {
    const token = readBearerToken(request.headers.get('authorization'))
    const url = requis('SUPABASE_URL')
    const utilisateur = createClient(url, requis('SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: identite, error: authError } = await utilisateur.auth.getUser(token)
    if (authError || !identite.user) return jsonResponse({ error: 'authorization_required' }, 401, cors)
    const service = createClient(url, requis('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: intentions, error: listError } = await service.from('stripe_checkout_intents')
      .select('id,stripe_session_id,livemode')
      .eq('user_id', identite.user.id)
      .is('paid_at', null).is('closed_at', null)
      .not('stripe_session_id', 'is', null)
      .limit(101)
    if (listError || !intentions || intentions.length > 100) throw new Error('stripe_intents_unavailable')
    if (!intentions.length) return jsonResponse({ cancelled: 0 }, 200, cors)

    const cle = requis('STRIPE_SECRET_KEY')
    const livemode = cle.startsWith('sk_live_')
    if (!livemode && !cle.startsWith('sk_test_')) throw new Error('stripe_key_invalid')
    let annulees = 0
    for (const intention of intentions) {
      if (intention.livemode !== livemode
        || !/^cs_(test_|live_)[A-Za-z0-9]+$/.test(intention.stripe_session_id)) {
        throw new Error('stripe_session_mismatch')
      }
      const endpoint = `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(intention.stripe_session_id)}`
      const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${cle}` } })
      if (!response.ok) throw new Error('stripe_api_unavailable')
      let session = await response.json()
      const etat = classerCheckoutAvantEffacement(session, intention, livemode)
      if (etat === 'attendre_paiement') {
        return jsonResponse({ error: 'paiement_en_cours' }, 409, cors)
      }
      if (etat === 'expirer') {
        const expiration = await fetch(`${endpoint}/expire`, {
          method: 'POST', headers: { Authorization: `Bearer ${cle}` },
        })
        if (!expiration.ok) return jsonResponse({ error: 'paiement_en_cours' }, 409, cors)
        session = await expiration.json()
        if (classerCheckoutAvantEffacement(session, intention, livemode) !== 'clore') {
          throw new Error('stripe_expiration_unconfirmed')
        }
      }
      const { data: closeResult, error: closeError } = await service.rpc('close_stripe_checkout_intent', {
        _intent_id: intention.id,
        _session_id: intention.stripe_session_id,
        _reason: 'expired',
      })
      if (closeError) throw new Error('stripe_close_failed')
      if (closeResult !== true) return jsonResponse({ error: 'paiement_en_cours' }, 409, cors)
      annulees += 1
    }
    return jsonResponse({ cancelled: annulees }, 200, cors)
  } catch (error) {
    const code = String((error as Error)?.message || 'unexpected_error')
    if (code === 'authorization_required') return jsonResponse({ error: code }, 401, cors)
    console.error('stripe_cancel_checkouts_failed', code)
    return jsonResponse({ error: 'verification_paiement_indisponible' }, 503, cors)
  }
})
