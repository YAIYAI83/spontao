// Les offres publiées ailleurs : des liens vers les sites d'emploi, déjà réglés
// sur le métier, la ville, le rayon et le contrat de la personne. Spontao ne
// lit, ne copie ni ne garde aucune annonce : HelloWork et Indeed l'interdisent
// sans accord. C'est la personne qui ouvre leur page.
//
// Adresses essayées une par une dans un navigateur le 23/12/2026. Welcome to
// the Jungle et LinkedIn ignoraient les filtres : absents. France Travail ne
// publie pas de stages : absent pour eux.
// Sans DOM, testé par liens-offres.test.mjs.

// Les rayons du questionnaire (10, 25, 50) dans les paliers de chaque site.
const RAYON_HELLOWORK = { 10: 10, 25: 20, 50: 50 }
const RAYON_FRANCE_TRAVAIL = { 10: 10, 25: 30, 50: 50 }
const RECENTES_JOURS = '14'

function adresse(base, parametres) {
  const url = new URL(base)
  for (const [nom, valeur] of parametres) {
    if (valeur !== null && valeur !== undefined && valeur !== '') url.searchParams.append(nom, String(valeur))
  }
  return url.href
}

function hellowork(metier, { contract, ville, rayon }) {
  const contrats = { alternance: ['Alternance'], stage: ['Stage'], premier_emploi: ['CDI', 'CDD'] }[contract]
  return adresse('https://www.hellowork.com/fr-fr/emploi/recherche.html', [
    ['k', metier],
    ['l', ville],
    ['ray', ville ? RAYON_HELLOWORK[rayon] : null],
    ...contrats.map((contrat) => ['c', contrat]),
    ['st', 'date'],
  ])
}

function indeed(metier, { contract, ville, rayon }) {
  const mot = { alternance: 'alternance', stage: 'stage', premier_emploi: '' }[contract]
  return adresse('https://fr.indeed.com/jobs', [
    ['q', [mot, metier].filter(Boolean).join(' ')],
    ['l', ville || 'France'],
    ['radius', ville ? rayon : null],
    ['fromage', RECENTES_JOURS],
    ['sort', 'date'],
  ])
}

function franceTravail(metier, { contract, ville, rayon, codeCommune }) {
  // Sans le code de la commune, le site chercherait dans toute la France.
  if (contract === 'stage' || (ville && !codeCommune)) return null
  return adresse('https://candidat.francetravail.fr/offres/recherche', [
    ['motsCles', metier],
    ['lieux', ville ? codeCommune : null],
    ['rayon', ville ? RAYON_FRANCE_TRAVAIL[rayon] : null],
    // E2 : apprentissage, FS : professionnalisation.
    contract === 'alternance' ? ['natureOffre', 'E2,FS'] : ['typeContrat', 'CDI,CDD'],
    ['tri', '1'],
    ['emission', RECENTES_JOURS],
  ])
}

const SITES = [['HelloWork', hellowork], ['Indeed', indeed], ['France Travail', franceTravail]]

/** Un groupe par métier choisi (trois au plus) : [{ metier, liens: [{ site, url }] }]. */
export function liensOffres(profil, codeCommune = null) {
  if (!['alternance', 'stage', 'premier_emploi'].includes(profil?.contract)) return []
  const ville = profil.nationwide ? null : String(profil.city ?? '').trim()
  if (ville === '') return []
  const choisis = profil.target_roles?.length ? profil.target_roles : [profil.target_role]
  const metiers = [...new Set(choisis.map((metier) => String(metier ?? '').trim()).filter(Boolean))].slice(0, 3)
  const criteres = { contract: profil.contract, ville, rayon: profil.radius_km, codeCommune }
  return metiers.map((metier) => ({
    metier,
    liens: SITES.map(([site, lien]) => ({ site, url: lien(metier, criteres) })).filter(({ url }) => url),
  }))
}

const cle = (nom) => String(nom ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Le code officiel de la commune, ou null : jamais celui d'une ville au nom voisin. */
export async function codeDeLaCommune(ville, { lire = fetch, delaiMs = 5000 } = {}) {
  try {
    const url = adresse('https://geo.api.gouv.fr/communes', [['nom', ville], ['fields', 'nom,code'], ['boost', 'population'], ['limit', '5']])
    const reponse = await lire(url, { signal: AbortSignal.timeout(delaiMs) })
    if (!reponse.ok) return null
    const communes = await reponse.json()
    const code = communes.find((commune) => cle(commune?.nom) === cle(ville))?.code
    return /^(\d{5}|2[AB]\d{3})$/.test(code ?? '') ? code : null
  } catch {
    return null
  }
}
