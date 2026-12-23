const HUNTER_DOMAIN_SEARCH_URL = 'https://api.hunter.io/v2/domain-search'

function cleanInline(value, maxLength = 180) {
  return String(value || '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength)
}

export function buildHunterCompanySearchRequest(companyName, apiKey) {
  const company = cleanInline(companyName, 100)
  const key = String(apiKey || '').trim()
  if (company.length < 3) throw new TypeError('Nom d’entreprise insuffisant.')
  if (!key) throw new TypeError('Clé Hunter absente.')

  const url = new URL(HUNTER_DOMAIN_SEARCH_URL)
  url.searchParams.set('company', company)
  url.searchParams.set('limit', '10')
  return {
    url,
    init: {
      headers: {
        Accept: 'application/json',
        'X-API-KEY': key,
      },
    },
  }
}

// L'ordre voulu : le plus haut poste d'abord, puis on descend jusqu'à
// l'adresse de recrutement. C'est un dirigeant ou le directeur du service
// concerné qui décide d'ouvrir une alternance ; l'adresse générique ne vient
// qu'en dernier recours. Le service « concerné » dépend du métier visé : un
// administrateur systèmes écrit au DSI, un commercial au directeur commercial.
const DIRIGEANT = /\b(ceo|pdg|p\.?d\.?g|pr[ée]sident(e)?|directeur g[ée]n[ée]ral|directrice g[ée]n[ée]rale|dg|g[ée]rant(e)?|fondat(eur|rice)|co-?fondat(eur|rice)|dirigeant(e)?|managing director|general manager|owner|founder)\b/i
const DIRECTEUR = /\b(directeur|directrice|director|head|chef|responsable|manager|dsi|daf|drh|cto|cio|cfo|coo|vp)\b/i
const RH = /(human_resources|\bhr\b|\brh\b|ressources humaines|recrut|talent|people)/i
const GENERIQUE_RECRUTEMENT = /^(recrutement|recrutements|rh|drh|jobs?|careers?|carrieres?|emploi|emplois|candidatures?|talents?|stages?|alternance)@/i
const GENERIQUE_CONTACT = /^(contact|info|infos|accueil|direction|secretariat|bonjour|hello)@/i

// Services Hunter et mots du poste qui désignent le service du métier.
export const SERVICES_PAR_CIBLAGE = Object.freeze({
  systemes: { departements: ['it'], mots: /(informati|\bsi\b|\bdsi\b|syst[èe]me|r[ée]seau|infra|cto|cio|technique|cyber|s[ée]curit)/i },
  developpement: { departements: ['it'], mots: /(informati|\bdsi\b|cto|technique|d[ée]velopp|engineering|produit|product)/i },
  donnees: { departements: ['it', 'finance'], mots: /(donn[ée]es|data|\bbi\b|informati|\bdsi\b|cto)/i },
  projet_digital: { departements: ['it', 'marketing'], mots: /(digital|num[ée]rique|marketing|\bdsi\b|produit|product)/i },
  vente_entreprises: { departements: ['sales'], mots: /(commercial|vente|sales|business|d[ée]veloppement commercial)/i },
  vente_boutique: { departements: ['sales', 'management'], mots: /(magasin|boutique|store|vente|commercial|concession)/i },
  communication: { departements: ['marketing', 'communication'], mots: /(communication|marketing|marque|brand|digital)/i },
  produit: { departements: ['marketing'], mots: /(marketing|produit|product|marque)/i },
  comptabilite: { departements: ['finance'], mots: /(financ|comptab|\bdaf\b|\bcfo\b|gestion)/i },
  controle_gestion: { departements: ['finance'], mots: /(financ|contr[ôo]le de gestion|\bdaf\b|\bcfo\b)/i },
  banque: { departements: ['sales', 'management', 'finance'], mots: /(agence|client|commercial|conseil)/i },
  recrutement: { departements: ['hr'], mots: RH },
  ressources_humaines: { departements: ['hr'], mots: RH },
  formation: { departements: ['hr', 'education'], mots: /(formation|p[ée]dagog|\brh\b|ressources humaines)/i },
  logistique: { departements: ['operations'], mots: /(logisti|supply|entrep[ôo]t|transport|op[ée]rations|exploitation)/i },
  achats: { departements: ['operations', 'finance'], mots: /(achat|purchas|procurement|supply)/i },
  industrie: { departements: ['operations'], mots: /(production|usine|site|maintenance|technique|industriel|m[ée]thodes|qualit[ée])/i },
  juridique: { departements: ['legal'], mots: /(juridique|legal|affaires juridiques|compliance)/i },
  cabinet_juridique: { departements: ['legal', 'executive'], mots: /(associ[ée]|notaire|avocat|juridique)/i },
  administratif: { departements: ['management', 'executive'], mots: /(administrati|direction|office|g[ée]n[ée]ral)/i },
})

/**
 * Rang d'un contact, du plus haut poste (0) à l'adresse générique (7).
 * `service` vient de SERVICES_PAR_CIBLAGE ; sans lui, seuls le dirigeant et
 * la hiérarchie générale comptent.
 */
export function rangDuContact(contact, service = null) {
  const email = String(contact.email || '')
  const department = String(contact.department || '').toLowerCase()
  const position = String(contact.position || '')
  const seniority = String(contact.seniority || '').toLowerCase()
  const type = String(contact.type || '').toLowerCase()
  const personnel = type !== 'generic'
  const dansLeService = Boolean(service) && (service.departements.includes(department) || service.mots.test(position))
  const haut = seniority === 'executive' || seniority === 'senior' || DIRECTEUR.test(position)

  if (personnel && (DIRIGEANT.test(position) || (department === 'executive' && seniority === 'executive'))) return 0
  if (personnel && haut && dansLeService) return 1
  if (personnel && (seniority === 'executive' || DIRECTEUR.test(position))) return 2
  if (personnel && (department === 'hr' || RH.test(`${department} ${position}`))) return 3
  if (GENERIQUE_RECRUTEMENT.test(email)) return 4
  if (GENERIQUE_CONTACT.test(email)) return 5
  if (personnel) return 6
  return 7
}

export function normalizeHunterCompanySearch(payload, service = null) {
  const data = payload?.data || {}
  const emails = Array.isArray(data.emails) ? data.emails : []
  const contacts = []
  const seen = new Set()

  for (const item of emails) {
    const email = String(item?.value || '').trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || seen.has(email)) continue
    seen.add(email)
    contacts.push({
      email,
      type: cleanInline(item.type, 40) || null,
      firstName: cleanInline(item.first_name, 80) || null,
      lastName: cleanInline(item.last_name, 80) || null,
      position: cleanInline(item.position, 120) || null,
      department: cleanInline(item.department, 80) || null,
      seniority: cleanInline(item.seniority, 40) || null,
      confidence: Number.isFinite(Number(item.confidence)) ? Number(item.confidence) : null,
      sources: Array.isArray(item.sources)
        ? item.sources.map((source) => String(source?.uri || '').trim()).filter((source) => /^https?:\/\//.test(source)).slice(0, 10)
        : [],
    })
  }

  contacts.sort((left, right) => {
    const priorityDifference = rangDuContact(left, service) - rangDuContact(right, service)
    if (priorityDifference) return priorityDifference
    return Number(right.confidence || 0) - Number(left.confidence || 0)
  })

  return {
    domain: cleanInline(data.domain, 253).toLowerCase() || null,
    organization: cleanInline(data.organization, 180) || null,
    contacts,
  }
}

export async function discoverCompanyEmails(companyName, apiKey, options = {}) {
  const service = options.service || null
  const fetchImplementation = options.fetchImplementation || fetch
  const timeoutMs = options.timeoutMs || 15000
  const { url, init } = buildHunterCompanySearchRequest(companyName, apiKey)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetchImplementation(url, { ...init, signal: controller.signal })
    if (!response.ok) {
      const error = new Error(`contact_discovery_failed:${response.status}`)
      error.retryable = response.status === 429 || response.status >= 500
      throw error
    }
    return normalizeHunterCompanySearch(await response.json(), service)
  } finally {
    clearTimeout(timeout)
  }
}
