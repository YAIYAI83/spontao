const COMMUNES_URL = 'https://geo.api.gouv.fr/communes'
const EARTH_RADIUS_KM = 6371.0088
const MAX_POSTAL_CODES = 600

let communesCache = null

function normalizeName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function coordinates(commune) {
  const values = commune?.centre?.coordinates
  if (!Array.isArray(values) || values.length < 2) return null
  const longitude = Number(values[0])
  const latitude = Number(values[1])
  return Number.isFinite(latitude) && Number.isFinite(longitude)
    ? { latitude, longitude }
    : null
}

export function distanceKm(first, second) {
  const radians = (degrees) => degrees * Math.PI / 180
  const latitudeDelta = radians(second.latitude - first.latitude)
  const longitudeDelta = radians(second.longitude - first.longitude)
  const firstLatitude = radians(first.latitude)
  const secondLatitude = radians(second.latitude)
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(firstLatitude) * Math.cos(secondLatitude) * Math.sin(longitudeDelta / 2) ** 2
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(haversine))
}

export function buildCityLookupUrl(city) {
  const cleanCity = String(city || '').trim()
  if (cleanCity.length < 2 || cleanCity.length > 120) throw new TypeError('Ville invalide.')
  const url = new URL(COMMUNES_URL)
  url.searchParams.set('nom', cleanCity)
  url.searchParams.set('fields', 'nom,code,codesPostaux,centre')
  url.searchParams.set('boost', 'population')
  url.searchParams.set('limit', '5')
  return url
}

export function selectCity(rows, requestedCity) {
  const communes = Array.isArray(rows) ? rows : []
  const requested = normalizeName(requestedCity)
  return communes.find((commune) => normalizeName(commune?.nom) === requested)
    || communes[0]
    || null
}

export function filterPostalCodesInRadius(communes, origin, radiusKm, maxCodes = MAX_POSTAL_CODES) {
  const radius = Number(radiusKm)
  if (![10, 25, 50].includes(radius)) throw new TypeError('Rayon invalide.')
  const matches = []

  for (const commune of Array.isArray(communes) ? communes : []) {
    const point = coordinates(commune)
    if (!point) continue
    const distance = distanceKm(origin, point)
    if (distance > radius) continue
    for (const postalCode of Array.isArray(commune.codesPostaux) ? commune.codesPostaux : []) {
      const code = String(postalCode)
      if (/^\d{5}$/.test(code)) matches.push({ code, distance })
    }
  }

  matches.sort((first, second) => first.distance - second.distance)
  const allCodes = [...new Set(matches.map((match) => match.code))]
  return {
    postalCodes: allCodes.slice(0, maxCodes),
    truncated: allCodes.length > maxCodes,
    totalPostalCodes: allCodes.length,
  }
}

async function fetchJson(url, fetchImplementation, timeoutMs) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImplementation(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!response.ok) {
      const error = new Error(`geography_service_failed:${response.status}`)
      error.retryable = response.status === 429 || response.status >= 500
      throw error
    }
    return response.json()
  } finally {
    clearTimeout(timeout)
  }
}

async function loadCommunes(fetchImplementation, timeoutMs) {
  if (communesCache) return communesCache
  const url = new URL(COMMUNES_URL)
  url.searchParams.set('fields', 'code,codesPostaux,centre')
  url.searchParams.set('format', 'json')
  const rows = await fetchJson(url, fetchImplementation, timeoutMs)
  if (!Array.isArray(rows)) throw new Error('geography_payload_invalid')
  communesCache = rows
  return rows
}

// La ville seule, pour une source qui calcule elle-même le rayon.
export async function resolveCityOrigin(city, options = {}) {
  const rows = await fetchJson(buildCityLookupUrl(city), options.fetchImplementation || fetch, options.timeoutMs || 12000)
  const commune = selectCity(rows, city)
  const origin = coordinates(commune)
  if (!commune || !origin) throw new TypeError('Ville introuvable.')
  return { name: String(commune.nom), ...origin }
}

export async function resolveSearchArea(input, options = {}) {
  if (input.nationwide) {
    return { postalCodes: [], truncated: false, totalPostalCodes: 0, origin: null }
  }
  const fetchImplementation = options.fetchImplementation || fetch
  const timeoutMs = options.timeoutMs || 12000
  const origin = await resolveCityOrigin(input.city, { fetchImplementation, timeoutMs })

  const communes = options.communes || await loadCommunes(fetchImplementation, timeoutMs)
  return {
    ...filterPostalCodesInRadius(communes, origin, input.radiusKm, options.maxPostalCodes),
    origin,
  }
}
