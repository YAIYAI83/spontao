import { createClient } from 'npm:@supabase/supabase-js@2'
import {
  buildGoogleAuthorizationUrl,
  pkceChallenge,
  randomUrlSafe,
  sha256Hex,
} from '../_shared/google-oauth.mjs'
import { corsHeaders, jsonResponse, publicError, readBearerToken } from '../_shared/request-guards.mjs'

function requiredEnvironment(name: string) {
  const value = Deno.env.get(name)?.trim()
  if (!value) throw new Error(`missing_environment:${name}`)
  return value
}

Deno.serve(async (request) => {
  const cors = corsHeaders(request.headers.get('origin'), Deno.env.get('ALLOWED_ORIGINS') || '')
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405, cors)

  try {
    const supabaseUrl = requiredEnvironment('SUPABASE_URL')
    const anonKey = requiredEnvironment('SUPABASE_ANON_KEY')
    const serviceKey = requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY')
    const clientId = requiredEnvironment('GOOGLE_CLIENT_ID')
    const redirectUri = requiredEnvironment('GOOGLE_REDIRECT_URI')
    const accessToken = readBearerToken(request.headers.get('authorization'))

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const serviceClient = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data, error } = await userClient.auth.getUser(accessToken)
    if (error || !data.user) throw new TypeError('authorization_required')

    const state = randomUrlSafe(32)
    const verifier = randomUrlSafe(64)
    const challenge = await pkceChallenge(verifier)
    const stateHash = await sha256Hex(state)
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString()
    const { error: storeError } = await serviceClient.rpc('create_gmail_oauth_state', {
      _state_hash: stateHash,
      _user_id: data.user.id,
      _pkce_verifier: verifier,
      _redirect_uri: redirectUri,
      _expires_at: expiresAt,
    })
    if (storeError) throw storeError

    return jsonResponse({
      authorizationUrl: buildGoogleAuthorizationUrl({
        clientId, redirectUri, state, codeChallenge: challenge,
      }),
    }, 200, cors)
  } catch (error) {
    const response = publicError(error)
    return jsonResponse({ error: response.code }, response.status, cors)
  }
})

