import { createClient } from 'npm:@supabase/supabase-js@2'
import { revokeGoogleToken } from '../_shared/google-oauth.mjs'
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
    const token = readBearerToken(request.headers.get('authorization'))
    const url = requiredEnvironment('SUPABASE_URL')
    const userClient = createClient(url, requiredEnvironment('SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const serviceClient = createClient(url, requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data, error } = await userClient.auth.getUser(token)
    if (error || !data.user) throw new TypeError('authorization_required')

    const { data: pending, error: beginError } = await serviceClient
      .rpc('begin_gmail_disconnect', { _user_id: data.user.id })
    if (beginError) throw beginError
    if (!pending?.alreadyDisconnected) {
      if (!pending?.refreshToken || !pending?.secretId) throw new Error('gmail_disconnect_state_invalid')
      await revokeGoogleToken(pending.refreshToken)
      const { error: finishError } = await serviceClient
        .rpc('finish_gmail_disconnect', {
          _user_id: data.user.id,
          _secret_id: pending.secretId,
        })
      if (finishError) throw finishError
    }
    return jsonResponse({ disconnected: true }, 200, cors)
  } catch (error) {
    const response = publicError(error)
    return jsonResponse({ error: response.code }, response.status, cors)
  }
})
