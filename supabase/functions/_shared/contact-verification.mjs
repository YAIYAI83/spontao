const HUNTER_VERIFIER_URL = 'https://api.hunter.io/v2/email-verifier'

export function buildHunterVerifierRequest(email, apiKey) {
  const normalizedEmail = String(email || '').trim().toLowerCase()
  const normalizedKey = String(apiKey || '').trim()

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new TypeError('Adresse e-mail invalide.')
  }
  if (!normalizedKey) {
    throw new TypeError('Clé Hunter absente.')
  }

  const url = new URL(HUNTER_VERIFIER_URL)
  url.searchParams.set('email', normalizedEmail)

  return {
    url,
    init: {
      headers: {
        Accept: 'application/json',
        'X-API-KEY': normalizedKey,
      },
    },
  }
}

export function normalizeHunterVerification(payload) {
  const data = payload?.data || {}
  const providerStatus = String(data.status || 'unknown')
  const status = providerStatus === 'valid'
    ? 'verified'
    : providerStatus === 'invalid'
      ? 'invalid'
      : 'risky'

  return {
    email: String(data.email || '').trim().toLowerCase() || null,
    status,
    providerStatus,
    score: Number.isFinite(Number(data.score)) ? Number(data.score) : null,
    checkedAt: new Date().toISOString(),
    sources: Array.isArray(data.sources)
      ? data.sources
        .map((source) => String(source?.uri || '').trim())
        .filter((source) => /^https?:\/\//.test(source))
        .slice(0, 20)
      : [],
  }
}

export async function verifyProfessionalEmail(email, apiKey, options = {}) {
  const fetchImplementation = options.fetchImplementation || fetch
  const timeoutMs = options.timeoutMs || 25000
  const { url, init } = buildHunterVerifierRequest(email, apiKey)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetchImplementation(url, {
      ...init,
      signal: controller.signal,
    })

    if (response.status === 202) {
      return {
        email: String(email).trim().toLowerCase(),
        status: 'unverified',
        providerStatus: 'pending',
        score: null,
        checkedAt: null,
        sources: [],
        pending: true,
      }
    }

    if (!response.ok) {
      const error = new Error(`email_verification_failed:${response.status}`)
      error.retryable = response.status === 222 || response.status === 429 || response.status >= 500
      error.mustForget = response.status === 451
      throw error
    }

    return normalizeHunterVerification(await response.json())
  } finally {
    clearTimeout(timeout)
  }
}

