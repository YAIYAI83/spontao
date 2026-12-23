// Les entreprises d'un profil, page après page et rayon après rayon.
//
// Une seule logique pour deux appelants : search-companies lit les 100
// premières (pages 1 à 4), preparation-worker lit les suivantes quand trop peu
// d'adresses sont prêtes (pages 5 et plus, puis rayon élargi). Recopiée dans
// le travailleur, elle aurait divergé au premier changement de ciblage : une
// recherche « élargie » aurait rendu d'autres métiers, d'autres tailles, ou des
// structures sans salarié.
//
// Trois façons de chercher, selon le profil (décisions du 22 et 23/09/2026) :
//   — questionnaire avec secteurs : les codes NAF officiels des secteurs, à la
//     taille qu'exige le métier ;
//   — questionnaire « Peu importe » avec un métier reconnu : les bassins du
//     ciblage (_shared/ciblage.mjs), chaque groupe interrogé à part ;
//   — ancien profil : le texte libre du métier, sur les entreprises employeuses.
// Jamais d'entreprise sans salarié : sans tuteur, ni stage ni alternance.
//
// Module pur, importable par Node et par Deno (ni `node:`, ni `Deno.*`) : la
// lecture d'une page de l'API est injectée (`lire`).
import { alternerTailles, chercherParCiblage, ciblageDesMetiers, raisonCiblage, tranchesPour } from './ciblage.mjs'
import { searchCompanies } from './company-search.mjs'
import { activiteEnClair } from './presentation.mjs'
import { scoreAdresse } from './score-adresse.mjs'
import { codesNafPourSecteurs, secteurDuCode } from './secteurs.mjs'

export const PAR_PAGE = 25
// Pages lues par search-companies, puis par appel du travailleur.
export const PAGES_PAR_APPEL = 4
// L'API ne sert pas au-delà de 10 000 résultats : 400 pages de 25.
export const PAGE_MAX = 400
// Les rayons du questionnaire, dans l'ordre d'élargissement. Jamais au-delà de
// 50 km, jamais la France entière d'office : la personne a dit où elle peut
// aller travailler.
export const RAYONS_KM = Object.freeze([10, 25, 50])
// Première page des lectures suivantes : les pages 1 à 4 sont celles de
// search-companies (preparations_adresses.page_suivante, 5 par défaut).
export const PAGE_DE_REPRISE = PAGES_PAR_APPEL + 1

/** Le rayon suivant (10 → 25 → 50), ou null au-delà. */
export function rayonSuivant(rayonKm) {
  const rang = RAYONS_KM.indexOf(Number(rayonKm))
  return rang >= 0 && rang < RAYONS_KM.length - 1 ? RAYONS_KM[rang + 1] : null
}

/**
 * Ce que cherche un profil. Lève TypeError('sectors_unknown') pour un profil du
 * questionnaire dont aucun secteur n'est connu du serveur.
 */
export function critereDepuisProfil(profil) {
  // Deux générations de profils. Celui du questionnaire (domaines cochés)
  // cherche par filtres : secteurs traduits en codes NAF, zone, effectif. Le
  // texte n'y sert pas — un métier tapé en mot-clé ne ferait que chercher ce
  // mot dans les noms d'entreprises. L'ancien profil garde son texte libre.
  const issuDuQuestionnaire = Array.isArray(profil?.job_families) && profil.job_families.length > 0
  const secteursChoisis = Array.isArray(profil?.sectors) ? profil.sectors : []
  const nafCodes = issuDuQuestionnaire ? codesNafPourSecteurs(secteursChoisis) : []
  if (issuDuQuestionnaire && secteursChoisis.length > 0 && nafCodes.length === 0) {
    throw new TypeError('sectors_unknown')
  }
  const query = issuDuQuestionnaire
    ? ''
    : [profil?.target_role, profil?.preferred_sector].filter(Boolean).join(' ')
  // Trois cas. Des secteurs choisis : on les garde, à la taille qu'exige le
  // métier. « Peu importe » avec un métier reconnu : les bassins du ciblage
  // (les entreprises dont c'est le métier, et celles qui l'emploient en
  // interne). Sinon : toutes les entreprises employeuses de la zone.
  const ciblage = issuDuQuestionnaire
    ? ciblageDesMetiers({ metiers: profil?.target_roles || [], familles: profil?.job_families || [] })
    : null
  const taille = profil?.company_size || 'toutes'
  return {
    issuDuQuestionnaire,
    secteursChoisis,
    nafCodes,
    query,
    ciblage,
    parBassins: Boolean(ciblage) && nafCodes.length === 0,
    taille,
    employeeRanges: tranchesPour(ciblage?.seuilSecteurs, taille),
  }
}

const lieu = (ville) => (ville ? ` à ${ville}` : '')

/**
 * La raison affichée est un fait vérifiable : le secteur réel de l'entreprise,
 * tel que le registre le déclare, sa taille et sa ville. Rien d'autre.
 */
export function raisonEntreprise(critere, entreprise, { groupe = null, preuve = null } = {}) {
  if (!critere.issuDuQuestionnaire) {
    return `Établissement actif repéré pour « ${critere.query} »${lieu(entreprise.city)}.`
  }
  if (critere.parBassins) {
    return raisonCiblage({
      groupe,
      tranche: entreprise.companyEmployeeBand || null,
      trancheSite: entreprise.siteEmployeeBand || null,
      preuve,
      ville: entreprise.city,
    })
  }
  const secteur = secteurDuCode(String(entreprise.activityCode || ''), critere.secteursChoisis)
  return secteur
    ? `Entreprise employeuse du secteur « ${secteur.libelle} »${lieu(entreprise.city)}.`
    : `Entreprise employeuse de ta zone${lieu(entreprise.city)}.`
}

/**
 * Pages pageDebut à pageDebut + pages - 1 d'une requête, sans dépasser la
 * dernière. La première lue donne le total ; les suivantes partent ensemble,
 * trois au plus (l'API tolère 7 requêtes par seconde).
 */
export async function lirePages(entree, { pageDebut = 1, pages = PAGES_PAR_APPEL, lire = searchCompanies, options = {} } = {}) {
  const debut = Number(pageDebut)
  const nombre = Number(pages)
  if (!Number.isInteger(debut) || debut < 1) throw new TypeError('page_invalide')
  if (!Number.isInteger(nombre) || nombre < 1 || nombre > PAGES_PAR_APPEL) throw new TypeError('pages_invalides')
  if (debut > PAGE_MAX) {
    return { companies: [], totalResults: 0, pagesLues: 0, pageSuivante: debut, epuise: true }
  }
  const premiere = await lire({ ...entree, page: debut, perPage: PAR_PAGE }, options)
  const disponibles = Math.min(PAGE_MAX, Math.ceil(Number(premiere.totalResults || 0) / PAR_PAGE))
  const derniere = Math.min(debut + nombre - 1, Math.max(debut, disponibles))
  const suivantes = derniere > debut
    ? await Promise.all(
      Array.from({ length: derniere - debut }, (_, rang) => lire({ ...entree, page: debut + rang + 1, perPage: PAR_PAGE }, options)),
    )
    : []
  const companies = []
  const vus = new Set()
  for (const page of [premiere, ...suivantes]) {
    for (const entreprise of page.companies || []) {
      if (vus.has(entreprise.siren)) continue
      vus.add(entreprise.siren)
      companies.push(entreprise)
    }
  }
  return {
    companies,
    totalResults: Number(premiere.totalResults || 0),
    pagesLues: 1 + suivantes.length,
    pageSuivante: derniere + 1,
    epuise: derniere >= disponibles,
  }
}

/**
 * Les entreprises d'un critère, à partir de la page pageDebut.
 *
 * Ciblage par bassins : pageDebut 1 lit chaque groupe comme search-companies
 * l'a toujours fait (2 à 4 pages par groupe selon le bassin, une seule quand
 * le bassin a plus de quatre groupes). Une lecture suivante (pageDebut ≥ 5)
 * est un « tour » : la page d'après de CHAQUE groupe, filtrée et entrelacée
 * par la même fonction (chercherParCiblage). Un tour vaut tout un appel : il
 * compte déjà une requête par groupe. La zone est épuisée quand chaque groupe
 * a rendu sa dernière page.
 *
 * Rend { entreprises: [entreprise + raison], totalResults, pagesLues,
 * pageSuivante, epuise, groupeParSiren, preuveParSiren }. Les erreurs de l'API
 * remontent telles quelles (retryable pour 429 et 5xx) ; `partiel` laisse de
 * côté un groupe du ciblage resté muet (voir chercherParCiblage).
 */
export async function chercherEntreprises(critere, {
  postalCodes = [],
  pageDebut = 1,
  pages = PAGES_PAR_APPEL,
  lire = searchCompanies,
  attente,
  partiel = false,
} = {}) {
  if (!critere.parBassins || !critere.ciblage) {
    const lu = await lirePages(
      {
        query: critere.query,
        postalCodes,
        nafCodes: critere.nafCodes,
        employeeRanges: critere.employeeRanges,
      },
      { pageDebut, pages, lire },
    )
    return {
      // Un ancien profil (texte libre) garde l'ordre de pertinence de l'API.
      entreprises: (critere.issuDuQuestionnaire ? alternerTailles(lu.companies) : lu.companies).map((entreprise) => ({ ...entreprise, raison: raisonEntreprise(critere, entreprise) })),
      totalResults: lu.totalResults,
      pagesLues: lu.pagesLues,
      pageSuivante: lu.pageSuivante,
      epuise: lu.epuise,
      groupeParSiren: new Map(),
      preuveParSiren: new Map(),
    }
  }

  const premierTour = Number(pageDebut) <= 1
  const tour = premierTour ? 0 : Math.max(1, Number(pageDebut) - PAGES_PAR_APPEL)
  // Par groupe interrogé : sa dernière page est-elle atteinte ?
  const groupesEpuises = []
  let pagesLues = 0
  const chercher = async (entree, options) => {
    const pagesDuGroupe = Number(options?.pages) || 1
    if (premierTour) {
      const lu = await lirePages(entree, { pageDebut: 1, pages: pagesDuGroupe, lire })
      pagesLues += lu.pagesLues
      groupesEpuises.push(lu.epuise)
      return { companies: lu.companies, totalResults: lu.totalResults, pageCount: lu.pagesLues }
    }
    const lu = await lirePages(entree, { pageDebut: pagesDuGroupe + tour, pages: 1, lire })
    pagesLues += lu.pagesLues
    groupesEpuises.push(lu.epuise)
    return { companies: lu.companies, totalResults: lu.totalResults, pageCount: lu.pagesLues }
  }
  const trouve = await chercherParCiblage({
    ciblage: critere.ciblage,
    taille: critere.taille,
    postalCodes,
    chercher,
    partiel,
    ...(attente !== undefined ? { attente } : {}),
  })
  return {
    entreprises: trouve.companies.map((entreprise) => ({
      ...entreprise,
      raison: raisonEntreprise(critere, entreprise, {
        groupe: trouve.groupeParSiren.get(entreprise.siren) || null,
        preuve: trouve.preuveParSiren.get(entreprise.siren) || null,
      }),
    })),
    totalResults: trouve.totalResults,
    pagesLues,
    pageSuivante: premierTour ? PAGE_DE_REPRISE : Number(pageDebut) + 1,
    epuise: !trouve.groupesManquants && groupesEpuises.length > 0 && groupesEpuises.every(Boolean),
    groupeParSiren: trouve.groupeParSiren,
    preuveParSiren: trouve.preuveParSiren,
  }
}

/** Ligne de `companies`, comme search-companies l'a toujours écrite. */
export function ligneSociete(entreprise) {
  return {
    siren: entreprise.siren,
    name: entreprise.name,
    activity_code: entreprise.activityCode,
    address_line: entreprise.address,
    postal_code: entreprise.postalCode,
    city: entreprise.city,
    source_url: entreprise.sourceUrl,
    source_checked_at: entreprise.sourceCheckedAt,
  }
}

/**
 * Le score d'ordre d'examen d'une entreprise lue de l'API (score-adresse.mjs),
 * tel que search_companies.score_adresse le garde (039) : un entier de −20 à
 * 20, ou null s'il n'est pas lisible. Il ne fait que classer : la préparation
 * ne s'en sert que si PREPARATION_ORDRE_SCORE=oui.
 */
export function scoreDeLEntreprise(entreprise) {
  let points
  try {
    points = scoreAdresse(entreprise).points
  } catch {
    return null
  }
  return Number.isInteger(points) && points >= -20 && points <= 20 ? points : null
}

/**
 * Les lignes de search_companies écrites par search-companies : le rang dans
 * l'ordre de l'API, la raison (un fait du registre) et, avec `score` (drapeau
 * PREPARATION_ORDRE_SCORE, migration 039 appliquée), le score d'adresse, pour
 * les seules entreprises relues en base (stockees : [{ id, siren }]).
 */
export function liensRecherche(searchId, entreprises, stockees, { score = false } = {}) {
  const parSiren = new Map()
  for (const [rang, entreprise] of (entreprises || []).entries()) {
    if (!parSiren.has(entreprise.siren)) parSiren.set(entreprise.siren, { rang: rang + 1, entreprise })
  }
  return (stockees || [])
    .filter((societe) => parSiren.has(societe.siren))
    .map((societe) => {
      const { rang, entreprise } = parSiren.get(societe.siren)
      return {
        search_id: searchId,
        company_id: societe.id,
        rank: rang,
        // Un fait vérifiable : secteur déclaré, taille, ville (raisonEntreprise).
        relevance_reason: entreprise.raison,
        activite: activiteEnClair(entreprise.companyActivityCode, entreprise.activityCode),
        // Écrit seulement avec PREPARATION_ORDRE_SCORE=oui (`score`) : sans
        // lui, l'écriture est celle d'avant 039, et search-companies déployée
        // avant la migration n'échoue pas sur une colonne absente.
        ...(score === true ? { score_adresse: scoreDeLEntreprise(entreprise) } : {}),
      }
    })
    .sort((premier, second) => premier.rank - second.rank)
}

/** Entrée de ajouter_entreprises_preparation (migrations 036 et 039). */
export function entreeAjout(entreprise) {
  return {
    siren: entreprise.siren,
    nom: entreprise.name,
    code_naf: entreprise.activityCode || null,
    adresse: entreprise.address || null,
    code_postal: entreprise.postalCode || null,
    ville: entreprise.city || null,
    source_url: entreprise.sourceUrl,
    raison: entreprise.raison,
    score_adresse: scoreDeLEntreprise(entreprise),
  }
}
