import { createClient } from 'npm:@supabase/supabase-js@2'
import {
  exchangeAuthorizationCode,
  fetchGoogleIdentity,
  sha256Hex,
} from '../_shared/google-oauth.mjs'

function requiredEnvironment(name: string) {
  const value = Deno.env.get(name)?.trim()
  if (!value) throw new Error(`missing_environment:${name}`)
  return value
}

function safeAppUrl(path: string) {
  const base = new URL(requiredEnvironment('APP_URL'))
  if (!['http:', 'https:'].includes(base.protocol)) throw new Error('app_url_invalid')
  return new URL(path, base).toString()
}

function redirect(path: string) {
  return new Response(null, {
    status: 303,
    headers: {
      'Cache-Control': 'no-store',
      Location: safeAppUrl(path),
      'Referrer-Policy': 'no-referrer',
    },
  })
}

Deno.serve(async (request) => {
  if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405 })
  const url = new URL(request.url)
  const state = url.searchParams.get('state') || ''
  const code = url.searchParams.get('code') || ''
  if (!state) return redirect('/app/reglages?gmail=refused')

  try {
    const serviceClient = createClient(
      requiredEnvironment('SUPABASE_URL'),
      requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY'),
      { auth: { persistSession: false, autoRefreshToken: false } },
    )
    const { data: consumed, error: consumeError } = await serviceClient
      .rpc('consume_gmail_oauth_state', { _state_hash: await sha256Hex(state) })
      .single()
    if (consumeError || !consumed) throw new TypeError('oauth_state_invalid')
    if (url.searchParams.has('error') || !code) return redirect('/app/reglages?gmail=refused')

    const tokens = await exchangeAuthorizationCode({
      clientId: requiredEnvironment('GOOGLE_CLIENT_ID'),
      clientSecret: requiredEnvironment('GOOGLE_CLIENT_SECRET'),
      code,
      codeVerifier: consumed.pkce_verifier,
      redirectUri: consumed.redirect_uri,
    })
    const identity = await fetchGoogleIdentity(tokens.accessToken)
    const { error: storeError } = await serviceClient.rpc('store_gmail_connection', {
      _user_id: consumed.user_id,
      _gmail_address: identity.email,
      _refresh_token: tokens.refreshToken,
      _granted_scopes: tokens.scopes,
    })
    if (storeError) throw storeError
    return redirect('/app/reglages?gmail=connected')
  } catch (error) {
    // Google laisse décocher « Envoyer des e-mails en votre nom » : ce n'est pas
    // une panne, la personne doit recommencer en cochant la case.
    if (error?.message === 'gmail_scopes_invalid') return redirect('/app/reglages?gmail=scope')
    console.error('gmail_oauth_callback_failed', String(error?.message || 'unexpected'))
    return redirect('/app/reglages?gmail=failed')
  }
})
