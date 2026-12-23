export const GOOGLE_AUTHORIZATION_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo'
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send'
export const REQUIRED_GOOGLE_SCOPES = ['openid', 'email', GMAIL_SEND_SCOPE]

function base64Url(bytes) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function randomUrlSafe(byteLength = 32, cryptoImplementation = crypto) {
  const bytes = new Uint8Array(byteLength)
  cryptoImplementation.getRandomValues(bytes)
  return base64Url(bytes)
}

export async function sha256Hex(value, cryptoImplementation = crypto) {
  const digest = await cryptoImplementation.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(String(value)),
  )
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function pkceChallenge(verifier, cryptoImplementation = crypto) {
  const candidate = String(verifier || '')
  if (candidate.length < 43 || candidate.length > 128) throw new TypeError('pkce_verifier_invalid')
  const digest = await cryptoImplementation.subtle.digest('SHA-256', new TextEncoder().encode(candidate))
  return base64Url(new Uint8Array(digest))
}

export function normalizeScopes(value) {
  const scopes = Array.isArray(value) ? value : String(value || '').split(/\s+/)
  return [...new Set(scopes.map(String).map((scope) => scope.trim()).filter(Boolean))].sort()
}

// Google renvoie la portée « email » aussi sous son nom long : c'est la même
// permission d'identité, pas un accès de plus. Observé le 23/09/2026 au
// premier vrai consentement.
const ALIAS_EMAIL = 'https://www.googleapis.com/auth/userinfo.email'

export function requireAllowedScopes(value) {
  const scopes = normalizeScopes(value)
  const allowed = new Set([...REQUIRED_GOOGLE_SCOPES, ALIAS_EMAIL])
  if (!scopes.includes(GMAIL_SEND_SCOPE) || scopes.some((scope) => !allowed.has(scope))) {
    throw new TypeError('gmail_scopes_invalid')
  }
  return scopes
}

export function buildGoogleAuthorizationUrl({ clientId, redirectUri, state, codeChallenge }) {
  for (const [name, value] of Object.entries({ clientId, redirectUri, state, codeChallenge })) {
    if (!String(value || '').trim()) throw new TypeError(`${name}_required`)
  }
  const url = new URL(GOOGLE_AUTHORIZATION_URL)
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: REQUIRED_GOOGLE_SCOPES.join(' '),
    access_type: 'offline',
    include_granted_scopes: 'false',
    prompt: 'consent',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  }).toString()
  return url.toString()
}

async function postForm(url, values, fetchImplementation = fetch) {
  const response = await fetchImplementation(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(values),
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(`google_oauth_failed:${response.status}`)
    error.retryable = response.status === 429 || response.status >= 500
    throw error
  }
  return result
}

export async function exchangeAuthorizationCode(input, options = {}) {
  const result = await postForm(GOOGLE_TOKEN_URL, {
    client_id: input.clientId,
    client_secret: input.clientSecret,
    code: input.code,
    code_verifier: input.codeVerifier,
    grant_type: 'authorization_code',
    redirect_uri: input.redirectUri,
  }, options.fetchImplementation)
  const scopes = requireAllowedScopes(result.scope)
  if (!result.access_token || !result.refresh_token) throw new TypeError('gmail_reconsent_required')
  return { accessToken: String(result.access_token), refreshToken: String(result.refresh_token), scopes }
}

export async function refreshGoogleAccessToken(input, options = {}) {
  const result = await postForm(GOOGLE_TOKEN_URL, {
    client_id: input.clientId,
    client_secret: input.clientSecret,
    refresh_token: input.refreshToken,
    grant_type: 'refresh_token',
  }, options.fetchImplementation)
  if (!result.access_token) throw new Error('google_refresh_failed')
  return String(result.access_token)
}

export async function fetchGoogleIdentity(accessToken, options = {}) {
  const response = await (options.fetchImplementation || fetch)(GOOGLE_USERINFO_URL, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}` },
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok || !result.email || result.email_verified !== true) {
    throw new TypeError('google_identity_invalid')
  }
  return { email: String(result.email).trim().toLowerCase() }
}

export async function revokeGoogleToken(token, options = {}) {
  const response = await (options.fetchImplementation || fetch)(GOOGLE_REVOKE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: String(token || '') }),
  })
  if (!response.ok && response.status !== 400) throw new Error(`google_revoke_failed:${response.status}`)
}

