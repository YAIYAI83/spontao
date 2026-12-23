import test from 'node:test'
import assert from 'node:assert/strict'
import {
  GMAIL_SEND_SCOPE,
  buildGoogleAuthorizationUrl,
  exchangeAuthorizationCode,
  fetchGoogleIdentity,
  normalizeScopes,
  pkceChallenge,
  requireAllowedScopes,
  sha256Hex,
} from '../functions/_shared/google-oauth.mjs'

test('construit une autorisation hors ligne avec état et PKCE', async () => {
  const verifier = 'a'.repeat(64)
  const url = new URL(buildGoogleAuthorizationUrl({
    clientId: 'client-id', redirectUri: 'https://example.test/callback',
    state: 'etat-secret', codeChallenge: await pkceChallenge(verifier),
  }))
  assert.equal(url.searchParams.get('access_type'), 'offline')
  assert.equal(url.searchParams.get('prompt'), 'consent')
  assert.equal(url.searchParams.get('state'), 'etat-secret')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.match(url.searchParams.get('scope'), /gmail\.send/)
})

test('calcule un hash stable sans conserver l état brut', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('normalise les scopes et refuse toute permission supplémentaire', () => {
  assert.deepEqual(normalizeScopes('email openid email'), ['email', 'openid'])
  assert.deepEqual(requireAllowedScopes(`openid email ${GMAIL_SEND_SCOPE}`), ['email', GMAIL_SEND_SCOPE, 'openid'].sort())
  assert.throws(() => requireAllowedScopes(`openid email ${GMAIL_SEND_SCOPE} https://www.googleapis.com/auth/drive`), /gmail_scopes_invalid/)
  // Réponse réelle de Google : « email » accompagné de son nom long.
  assert.ok(requireAllowedScopes(`email ${GMAIL_SEND_SCOPE} https://www.googleapis.com/auth/userinfo.email openid`).includes(GMAIL_SEND_SCOPE))
  // Le nom long seul ne vaut pas permission d'envoyer.
  assert.throws(() => requireAllowedScopes('openid https://www.googleapis.com/auth/userinfo.email'), /gmail_scopes_invalid/)
  // Une portée de lecture reste refusée, quelle que soit sa compagnie.
  assert.throws(() => requireAllowedScopes(`openid email ${GMAIL_SEND_SCOPE} https://www.googleapis.com/auth/gmail.readonly`), /gmail_scopes_invalid/)
})

test('échange un code sans exposer la réponse brute', async () => {
  const result = await exchangeAuthorizationCode({
    clientId: 'id', clientSecret: 'secret', code: 'code', codeVerifier: 'v'.repeat(64),
    redirectUri: 'https://example.test/callback',
  }, { fetchImplementation: async () => new Response(JSON.stringify({
    access_token: 'access', refresh_token: 'refresh-token-value',
    scope: `openid email ${GMAIL_SEND_SCOPE}`,
  }), { status: 200 }) })
  assert.deepEqual(result, {
    accessToken: 'access', refreshToken: 'refresh-token-value',
    scopes: ['email', GMAIL_SEND_SCOPE, 'openid'].sort(),
  })
})

test('exige une adresse Google vérifiée', async () => {
  const valid = await fetchGoogleIdentity('access', {
    fetchImplementation: async () => new Response(JSON.stringify({ email: 'Moi@Example.com', email_verified: true })),
  })
  assert.equal(valid.email, 'moi@example.com')
  await assert.rejects(() => fetchGoogleIdentity('access', {
    fetchImplementation: async () => new Response(JSON.stringify({ email: 'x@example.com', email_verified: false })),
  }), /google_identity_invalid/)
})
