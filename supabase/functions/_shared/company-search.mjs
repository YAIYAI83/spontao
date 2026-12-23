const API_ROOT = 'https://recherche-entreprises.api.gouv.fr/search'
const DIRECTORY_ROOT = 'https://annuaire-entreprises.data.gouv.fr/entreprise/'

function cleanList(values = []) {
  return [...new Set(values.map((value) => String(value).trim()).filter(Boolean))]
}

export function buildCompanySearchUrl(input) {
  const query = String(input.query || '').trim()
  const page = Number(input.page || 1)
  const perPage = Number(input.perPage || 25)
  const postalCodes = cleanList(input.postalCodes)
  const nafCodes = cleanList(input.nafCodes)
  const employeeRanges = cleanList(input.employeeRanges)

  // Le texte est facultatif dès qu'un filtre est présent : c'est la règle de
  // l'API (« 3 caractères minimum, ou utilisez au moins un filtre »). Le
  // questionnaire cherche par secteur et par zone, sans mot-clé — un métier
  // tapé en texte ne ferait que chercher ce mot dans les noms d'entreprises.
  const hasFilter = postalCodes.length > 0 || nafCodes.length > 0 || employeeRanges.length > 0
  if (query && (query.length < 3 || query.length > 200)) {
    throw new TypeError('La recherche doit contenir entre 3 et 200 caractères.')
  }
  if (!query && !hasFilter) {
    throw new TypeError('La recherche demande un texte ou au moins un filtre.')
  }
  if (!Number.isInteger(page) || page < 1) {
    throw new TypeError('La page doit être un entier positif.')
  }
  if (!Number.isInteger(perPage) || perPage < 1 || perPage > 25) {
    throw new TypeError('Le nombre de résultats doit être compris entre 1 et 25.')
  }

  const url = new URL(API_ROOT)
  if (query) url.searchParams.set('q', query)
  url.searchParams.set('etat_administratif', 'A')
  url.searchParams.set('page', String(page))
  url.searchParams.set('per_page', String(perPage))
  if (postalCodes.length) url.searchParams.set('code_postal', postalCodes.join(','))
  if (nafCodes.length) url.searchParams.set('activite_principale', nafCodes.join(','))
  if (employeeRanges.length) url.searchParams.set('tranche_effectif_salarie', employeeRanges.join(','))
  return url
}

function activeMatchingEstablishment(company) {
  const matching = Array.isArray(company.matching_etablissements)
    ? company.matching_etablissements
    : []
  return matching.find((establishment) => establishment?.etat_administratif === 'A')
    || matching[0]
    || company.siege
    || {}
}

function nullableNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

export function normalizeCompanySearchResponse(payload) {
  const rows = Array.isArray(payload?.results) ? payload.results : []
  const companies = []
  const seen = new Set()

  for (const company of rows) {
    const siren = String(company?.siren || '')
    if (!/^\d{9}$/.test(siren) || seen.has(siren)) continue
    seen.add(siren)

    const establishment = activeMatchingEstablishment(company)
    companies.push({
      siren,
      siret: String(establishment.siret || company?.siege?.siret || ''),
      name: String(company.nom_complet || company.nom_raison_sociale || '').trim(),
      activityCode: String(establishment.activite_principale || company.activite_principale || '').trim() || null,
      address: String(establishment.adresse || '').trim() || null,
      postalCode: String(establishment.code_postal || '').trim() || null,
      city: String(establishment.libelle_commune || '').trim() || null,
      latitude: nullableNumber(establishment.latitude),
      longitude: nullableNumber(establishment.longitude),
      employeeBand: String(establishment.tranche_effectif_salarie || company.tranche_effectif_salarie || '').trim() || null,
      // Taille de l'entreprise entière, celle que filtre l'API : c'est elle que
      // l'explication du résultat peut affirmer.
      companyEmployeeBand: String(company.tranche_effectif_salarie || '').trim() || null,
      companyActivityCode: String(company.activite_principale || '').trim() || null,
      // Taille du site trouvé dans la zone, et lieu du siège : ce qui permet de
      // distinguer une vraie équipe locale d'une agence d'un grand groupe.
      siteEmployeeBand: String(establishment.tranche_effectif_salarie || '').trim() || null,
      siegePostalCode: String(company?.siege?.code_postal || '').trim() || null,
      employer: establishment.caractere_employeur === 'O',
      sourceUrl: `${DIRECTORY_ROOT}${siren}`,
      sourceCheckedAt: new Date().toISOString(),
    })
  }

  return {
    companies,
    page: Number(payload?.page || 1),
    perPage: Number(payload?.per_page || companies.length),
    totalResults: Number(payload?.total_results || companies.length),
  }
}

export async function searchCompanies(input, options = {}) {
  const fetchImplementation = options.fetchImplementation || fetch
  const timeoutMs = options.timeoutMs || 8000
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetchImplementation(buildCompanySearchUrl(input), {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })

    if (!response.ok) {
      const retryable = response.status === 429 || response.status >= 500
      const error = new Error(`company_search_failed:${response.status}`)
      error.retryable = retryable
      throw error
    }

    return normalizeCompanySearchResponse(await response.json())
  } catch (error) {
    // Un délai dépassé est une panne passagère, comme un 502 : l'appelant peut
    // réessayer une fois au lieu de faire échouer toute la recherche.
    if (error?.name !== 'AbortError') throw error
    const depasse = new Error('company_search_failed:timeout')
    depasse.retryable = true
    throw depasse
  } finally {
    clearTimeout(timeout)
  }
}

/**
 * La même lecture, mais qui insiste. Mesure du 22/12/2026 : l'API répond en
 * une seconde, puis se tait ou rend des 502 pendant quelques secondes. Une
 * recherche lit une vingtaine de pages : sans insister page par page, une
 * seule coupure la faisait échouer. L'échéance vaut pour TOUTES les lectures
 * d'une même recherche : une vraie panne se dit au lieu de faire attendre.
 */
export function lectureTenace({
  lire = searchCompanies,
  essais = 5,
  timeoutMs = 5000,
  echeanceMs = 70_000,
  pauseMs = 1000,
  maintenant = () => Date.now(),
  attendre = (ms) => new Promise((fin) => setTimeout(fin, ms)),
} = {}) {
  const fin = maintenant() + echeanceMs
  return async (entree, options = {}) => {
    for (let essai = 1; ; essai += 1) {
      const reste = fin - maintenant()
      if (reste <= 0) {
        throw Object.assign(new Error('company_search_failed:timeout'), { retryable: true })
      }
      try {
        return await lire(entree, { ...options, timeoutMs: Math.min(timeoutMs, reste) })
      } catch (erreur) {
        if (!erreur?.retryable || essai >= essais) throw erreur
        await attendre(Math.min(pauseMs * essai, Math.max(0, fin - maintenant())))
      }
    }
  }
}

export async function searchCompanyPages(input, options = {}) {
  const requestedPages = Number(options.pages || 4)
  if (!Number.isInteger(requestedPages) || requestedPages < 1 || requestedPages > 4) {
    throw new TypeError('Le nombre de pages doit être compris entre 1 et 4.')
  }

  const perPage = Number(input.perPage || 25)
  const first = await searchCompanies({ ...input, page: 1, perPage }, options)
  const availablePages = Math.max(1, Math.ceil(first.totalResults / perPage))
  const pageCount = Math.min(requestedPages, availablePages)
  const following = pageCount > 1
    ? await Promise.all(
      Array.from({ length: pageCount - 1 }, (_, index) => (
        searchCompanies({ ...input, page: index + 2, perPage }, options)
      )),
    )
    : []

  const companies = []
  const seen = new Set()
  for (const page of [first, ...following]) {
    for (const company of page.companies) {
      if (seen.has(company.siren)) continue
      seen.add(company.siren)
      companies.push(company)
    }
  }

  return {
    companies,
    pageCount,
    perPage,
    totalResults: first.totalResults,
  }
}

// Fiche d'une seule entreprise, pour chercher son site officiel : noms sous
// lesquels elle se montre (enseignes, nom commercial, sigle), dirigeants et
// établissement proche du candidat.
//
// Mesure du 01/10/2026 : une recherche par SIREN renvoie toujours
// matching_etablissements vide, même avec code_postal. L'établissement se
// retrouve donc par une seconde recherche, sur le nom et le code postal.
function etablissementPublic(etablissement) {
  if (!etablissement?.siret) return null
  return {
    siret: String(etablissement.siret),
    codePostal: String(etablissement.code_postal || '').trim() || null,
    commune: String(etablissement.libelle_commune || '').trim() || null,
    adresse: String(etablissement.adresse || '').trim() || null,
  }
}

// Seuls le nom et la qualité servent : ni date de naissance ni nationalité.
function dirigeantPublic(dirigeant) {
  const texte = (valeur) => String(valeur || '').trim() || null
  if (dirigeant?.type_dirigeant === 'personne physique') {
    return { type: 'personne', prenoms: texte(dirigeant.prenoms), nom: texte(dirigeant.nom), qualite: texte(dirigeant.qualite), siren: null }
  }
  if (dirigeant?.type_dirigeant === 'personne morale') {
    const siren = String(dirigeant.siren || '')
    return { type: 'morale', prenoms: null, nom: texte(dirigeant.denomination), qualite: texte(dirigeant.qualite), siren: /^\d{9}$/.test(siren) ? siren : null }
  }
  return null
}

async function lireRecherche(url, fetchImplementation, timeoutMs) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImplementation(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!response.ok) {
      const error = new Error(`company_search_failed:${response.status}`)
      error.retryable = response.status === 429 || response.status >= 500
      throw error
    }
    return await response.json()
  } finally {
    clearTimeout(timeout)
  }
}

// Un établissement fermé n'accueille personne : seul un établissement ouvert
// du code postal demandé est retenu.
function etablissementOuvertDu(etablissements, codePostal) {
  const ouvert = etablissements.find((e) => e?.code_postal === codePostal && e?.etat_administratif !== 'F')
  return etablissementPublic(ouvert)
}

export async function ficheParSiren(siren, { fetchImplementation = fetch, timeoutMs = 8000, codePostal = null } = {}) {
  const numero = String(siren || '').replace(/\s+/g, '')
  if (!/^\d{9}$/.test(numero)) return null
  const code = /^\d{5}$/.test(String(codePostal || '')) ? String(codePostal) : null

  const url = new URL(API_ROOT)
  url.searchParams.set('q', numero)
  url.searchParams.set('page', '1')
  url.searchParams.set('per_page', '1')
  const charge = await lireRecherche(url, fetchImplementation, timeoutMs)
  const entreprise = (Array.isArray(charge?.results) ? charge.results : []).find((r) => String(r?.siren) === numero)
  if (!entreprise) return null

  const siege = entreprise.siege || {}
  const proches = Array.isArray(entreprise.matching_etablissements) ? [...entreprise.matching_etablissements] : []
  let etablissement = null
  // Vrai quand la seconde recherche n'a pas pu se faire ou a échoué (429 en
  // rafale) : l'absence d'établissement local n'est alors pas prouvée, et
  // l'appelant ne doit ni la garder en mémoire ni en conclure quoi que ce soit.
  let etablissementIncertain = false
  if (code) {
    etablissement = siege.code_postal === code ? etablissementOuvertDu([siege], code) : etablissementOuvertDu(proches, code)
    const nomRecherche = String(entreprise.nom_raison_sociale || entreprise.nom_complet || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()
    const nomCherchable = nomRecherche.length >= 3 && nomRecherche.length <= 200
    if (!etablissement && !nomCherchable) etablissementIncertain = true
    if (!etablissement && nomCherchable) {
      const parNom = new URL(API_ROOT)
      parNom.searchParams.set('q', nomRecherche)
      parNom.searchParams.set('code_postal', code)
      parNom.searchParams.set('page', '1')
      parNom.searchParams.set('per_page', '10')
      try {
        const reponse = await lireRecherche(parNom, fetchImplementation, timeoutMs)
        const meme = (Array.isArray(reponse?.results) ? reponse.results : []).find((r) => String(r?.siren) === numero)
        const trouves = Array.isArray(meme?.matching_etablissements) ? meme.matching_etablissements : []
        proches.push(...trouves)
        etablissement = etablissementOuvertDu(trouves, code)
      } catch {
        // La fiche reste utile sans établissement local : le siège suffit à
        // chercher le site.
        etablissementIncertain = true
      }
    }
  }

  const enseignes = []
  const vues = new Set()
  for (const source of [siege, ...proches]) {
    for (const enseigne of Array.isArray(source?.liste_enseignes) ? source.liste_enseignes : []) {
      const propre = String(enseigne || '').replace(/\s+/g, ' ').trim()
      if (!propre || vues.has(propre.toUpperCase())) continue
      vues.add(propre.toUpperCase())
      enseignes.push(propre)
    }
  }

  return {
    siren: numero,
    nom: String(entreprise.nom_complet || entreprise.nom_raison_sociale || '').trim() || null,
    sigle: String(entreprise.sigle || '').trim() || null,
    nomCommercial: String(siege.nom_commercial || '').trim() || null,
    enseignes,
    dirigeants: (Array.isArray(entreprise.dirigeants) ? entreprise.dirigeants : []).map(dirigeantPublic).filter(Boolean),
    siege: etablissementPublic(siege),
    etablissement,
    etablissementIncertain,
    naf: String(entreprise.activite_principale || '').trim() || null,
    tranche: String(entreprise.tranche_effectif_salarie || '').trim() || null,
    categorie: String(entreprise.categorie_entreprise || '').trim() || null,
    actif: entreprise.etat_administratif === 'A',
    sourceUrl: `${DIRECTORY_ROOT}${numero}`,
  }
}
