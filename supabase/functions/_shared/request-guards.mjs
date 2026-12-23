const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function normalizeAllowedOrigins(value = '') {
  return [...new Set(String(value)
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean))]
}

export function corsHeaders(requestOrigin, allowedOrigins) {
  const origin = String(requestOrigin || '').replace(/\/$/, '')
  const allowed = normalizeAllowedOrigins(allowedOrigins)

  if (!origin || !allowed.includes(origin)) return {}

  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  }
}

export function readBearerToken(value) {
  const match = /^Bearer\s+([^\s]+)$/i.exec(String(value || '').trim())
  if (!match) throw new TypeError('authorization_required')
  return match[1]
}

export function requireUuid(value, label = 'id') {
  const candidate = String(value || '').trim()
  if (!UUID_PATTERN.test(candidate)) throw new TypeError(`${label}_invalid`)
  return candidate.toLowerCase()
}

export async function readJsonBody(request, maxBytes = 64 * 1024) {
  const declaredLength = Number(request.headers.get('content-length') || 0)
  if (declaredLength > maxBytes) throw new RangeError('request_too_large')

  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new RangeError('request_too_large')
  }

  try {
    return JSON.parse(text)
  } catch {
    throw new TypeError('invalid_json')
  }
}

export function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  })
}

export function publicError(error) {
  const code = String(error?.message || 'unexpected_error')
  const known = new Set([
    'authorization_required',
    'invalid_json',
    'request_too_large',
    'search_id_invalid',
    'search_not_found',
    'search_not_restartable',
    // Levés par begin_search_run : sans eux, un refus de relance arriverait au
    // navigateur en « invalid_request » et l'écran ne pourrait rien en dire.
    'search_already_running',
    'stale_delay_too_short',
    'authentication_required',
    // Profil du questionnaire dont aucun secteur n'est connu du serveur.
    'sectors_unknown',
    'postal_codes_invalid',
    'search_company_id_invalid',
    'search_company_not_found',
    'company_not_kept',
    'contact_not_found',
    // Plafond de dépense d'IA du service atteint : la recherche reprendra.
    'budget_du_jour_atteint',
    'insufficient_or_expired_credits',
    'essais_epuises',
    // Registre public des entreprises muet malgré les nouvelles tentatives.
    'registre_indisponible',
    // Aucun fournisseur d'IA n'a pu répondre (clé, facturation) : réessayer plus tard.
    'recherche_indisponible',
    'search_company_not_ready',
    'application_already_locked',
    'gmail_jobs_active',
    'gmail_disconnect_pending',
    // Le vérificateur SMTP ne peut pas nous prendre à temps : rien n'est
    // décompté, l'écran relance seul après le délai annoncé (retryAfterS).
    'verification_en_attente',
    // Rien trouvé sans rien conclure (vérificateur absent ou muet, site trop
    // lent) : rien n'est décompté, l'entreprise reste à chercher.
    'recherche_non_conclue',
    // Carte gardée dont l'adresse publiée, contrôlée avant le débit, a été
    // déclarée inexistante par le serveur de l'entreprise, sans autre adresse
    // trouvée : « Adresse refusée par le serveur de l'entreprise : rien n'est
    // décompté ».
    'adresse_refusee',
  ])

  if (code === 'authorization_required') return { status: 401, code }
  if (code === 'search_not_found') return { status: 404, code }
  if (code === 'search_company_not_found' || code === 'contact_not_found') return { status: 404, code }
  if (known.has(code)) {
    return { status: 400, code }
  }
  if (error instanceof TypeError || error instanceof RangeError) return { status: 400, code: 'invalid_request' }
  return { status: 500, code: 'unexpected_error' }
}
