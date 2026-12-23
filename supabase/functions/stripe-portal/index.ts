import { createClient } from 'npm:@supabase/supabase-js@2'
import { corsHeaders, jsonResponse, readBearerToken } from '../_shared/request-guards.mjs'

// Portail Stripe du candidat : résilier l'abonnement (obligation de résiliation
// simple), changer de carte, relire ses factures. Seul l'abonnement du compte
// connecté est ouvert, jamais un client passé par le navigateur.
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
    const supabaseUrl = requis('SUPABASE_URL')
    const utilisateur = createClient(supabaseUrl, requis('SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: identite, error: authError } = await utilisateur.auth.getUser(token)
    if (authError || !identite.user) return jsonResponse({ error: 'authorization_required' }, 401, cors)

    const cle = requis('STRIPE_SECRET_KEY')
    const livemode = cle.startsWith('sk_live_')
    const service = createClient(supabaseUrl, requis('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: abonnement } = await service.from('stripe_subscriptions')
      .select('customer_id')
      .eq('user_id', identite.user.id).eq('livemode', livemode)
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (!abonnement?.customer_id) return jsonResponse({ error: 'aucun_abonnement' }, 404, cors)

    const retour = new URL('/app/reglages?abonnement=retour', new URL(requis('APP_URL')))
    const reponse = await fetch('https://api.stripe.com/v1/billing_portal/sessions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${cle}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ customer: abonnement.customer_id, return_url: retour.toString() }),
      signal: AbortSignal.timeout(20000),
    })
    if (!reponse.ok) throw new Error('stripe_portal_create_failed')
    const session = await reponse.json()
    const lien = typeof session.url === 'string' ? new URL(session.url) : null
    if (lien?.protocol !== 'https:' || lien.hostname !== 'billing.stripe.com') {
      throw new Error('stripe_portal_response_invalid')
    }
    return jsonResponse({ url: session.url }, 200, cors)
  } catch (error) {
    const code = String((error as Error)?.message || 'unexpected_error')
    if (code === 'authorization_required') return jsonResponse({ error: code }, 401, cors)
    console.error('stripe_portal_failed', code)
    return jsonResponse({ error: 'portail_indisponible' }, 503, cors)
  }
})
