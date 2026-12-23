// Cascade de recherche d'adresse, du gratuit au payant : on s'arrête dès
// qu'une adresse est trouvée.
//   a) cache par SIREN (90 jours, 30 pour une adresse confirmée par SMTP)  0 $
//      — une adresse publiée que notre vérificateur n'a jamais jugée y repasse
//        avant d'être rendue, dès qu'il est en service ;
//   b) cache négatif (30 jours)                                            0 $
//   c) site officiel lu sans IA (v1, ou v2 avec ADRESSES_VERSION_SITE=2)   0 $
//   d) v2 seulement, sans site prouvé : une recherche web donne des pistes
//      de site, relues et prouvées par la v2 comme les autres       ≈ 0,001 $
//   e) toute adresse publiée (au domaine du site, du groupe ou d'une
//      messagerie grand public) passe par notre vérificateur SMTP : « valide »
//      la confirme, « invalide » l'écarte, un doute (catch-all, inconnu,
//      vérificateur absent) la laisse publiée ;
//   e bis/ter) ADRESSES_OSM=oui seulement : la carte OpenStreetMap lue dans un
//      extrait local (osm-local.mjs, table osm_contacts) donne des pistes de
//      site à la v2, une preuve osm_siret, et ses boîtes de fonction : au
//      domaine prouvé, gardées comme une adresse publiée ; ailleurs, seulement
//      confirmées par SMTP sans catch-all. Provenance : l'objet de la carte ;
//   f) site prouvé sans adresse utilisable : les boîtes de fonction (et, sur
//      option, celles des dirigeants) déduites, gardées seulement si le
//      serveur de l'entreprise les accepte sans tout accepter ;
//   g) recherche élargie dans les annuaires et extraits du moteur, puis SMTP,
//      pour le cas où une recherche humaine trouve une adresse que le site ne
//      publie pas directement ;
//   h) l'IA avec recherche web, seulement si l'appelant en fournit une. Par
//      défaut il n'en passe aucune : les conditions de « Grounding with Google
//      Search » interdisent de suivre ses liens pour lire les pages, ce que
//      fait adresses-publiees.mjs (décision du 01/10/2026).
// Un domaine qui a demandé à être exclu (page /robot) n'est ni lu, ni soumis
// au vérificateur, ni déduit.
// Chaque étape tentée laisse une ligne dans le journal des coûts, sans adresse.
//
// Mode préparation (décision produit du 02/10/2026, preparation-worker) :
// les adresses sont cherchées en arrière-plan dès qu'une recherche rend ses
// entreprises, avant que la personne ne trie. Même cascade, même cache, mais :
//   - aucun essai demandé ni compté (peutEssayer/noterEssai) : le coût est
//     borné par la préparation (crédits restants, plafond d'entreprises, trois
//     lancements par jour et par compte) et par un budget propre, plus petit
//     que celui du clic : sessions SMTP réservées une à une
//     (base.reserverSessionSmtp : par jour, par compte, une par minute au
//     plus, pour que « Garder » trouve son tour) et dollars de recherche web
//     (base.budgetPreparationEpuise) ;
//   - une adresse publiée ne passe pas au vérificateur : elle y passera à la
//     lecture du cache qui la fera payer, au clic « Garder » (depuisLeCache).
//     Une session SMTP par entreprise préparée userait le quota du VPS
//     (300 par jour pour tout le produit) pour des cartes jamais gardées ;
//   - une étape payante n'est lancée que s'il reste le temps de confirmer ce
//     qu'elle trouverait (une session SMTP) avant l'échéance de l'entreprise ;
//   - ce qui a été payé ou conclu est gardé au cache (en_suspens, un jour) :
//     une reprise ne repaie ni la recherche du site, ni la déduction, ni la
//     recherche élargie, qui ne se fait qu'une fois par entreprise ;
//   - le résultat ne dit que { prete, nature, portail, motif, raison,
//     reessayerDansS }, jamais l'adresse : l'appelant écrit en base, l'adresse
//     ne vit qu'au cache (commun, ou réservé au compte : 038), et seul le clic
//     « Garder » crée un contact.
// Une adresse déduite, elle, n'est gardée que confirmée, comme toujours.
//
// Cache commun ou réservé à un compte (038, conditions de Parallel §2(b)(i) :
// le résultat d'une requête sert un seul client final, sans être gardé ni
// rendu à un autre). Une ligne qui porte ce qu'un résultat de moteur a fait
// trouver — un site atteint par une piste de la recherche web, ce qu'on a
// conclu sur ce site (adresse publiée ou déduite, portail, échec, mémoire de
// reprise), toute adresse de la recherche élargie — est écrite réservée au
// compte qui a payé la requête : base.ecrireCache(ligne, { reservee: true }).
// Les autres comptes ne la voient pas et refont leur propre recherche, à leurs
// frais. Ce que nous concluons sans moteur (site trouvé par nos domaines
// candidats, Wikidata, le registre ; échec sans site tiré du moteur) reste
// commun : un « rien » ne garde aucune sortie du moteur. base.lireCache rend
// la ligne commune et celle du compte ; ligneVisible choisit.
import { trouverAdressePubliee } from './adresses-publiees.mjs'
import { ficheParSiren } from './company-search.mjs'
import { deduireAdresses } from './deduction-adresses.mjs'
import { creerResolveurDns } from './dns.mjs'
import { boiteNominative } from './boites.mjs'
import { choisirAdresse, WEBMAILS } from './extraction-adresses.mjs'
import { motifElargie } from './recherche-elargie.mjs'
import { estPersonnePhysique, natureJuridiqueParSiren, TARIFS_RECHERCHE_USD } from './recherche-web.mjs'
import { chercherSurLeSite } from './site-officiel.mjs'
import { chercherSurLeSiteV2 } from './site-officiel-v2.mjs'
import { memoireWikidataPour } from './sources-ouvertes.mjs'
import { adressesOsm, estSourceOsm, pistesDepuisEnregistrements } from './osm-local.mjs'

export const JOURS_CACHE = 90
// Une boîte acceptée aujourd'hui peut fermer : la confirmation se refait.
export const JOURS_CACHE_VERIFIEE = 30
export const JOURS_CACHE_NEGATIF = 30
// Une adresse publiée gardée sans avis du vérificateur (en panne, plafond du
// jour, serveur muet) ne vaut qu'un jour : elle doit passer par lui avant
// d'être payée par d'autres comptes pendant des semaines.
export const JOURS_CACHE_NON_CONTROLEE = 1
// La recherche web payée a conclu mais le premier passage gratuit avait été
// coupé : on ne repaie pas avant une semaine, sans fermer la porte un mois.
export const JOURS_CACHE_NEGATIF_RECHERCHE = 7
// Site prouvé en attente du vérificateur : gardé un jour, pour que la reprise
// reparte de lui sans repayer la recherche web ni recompter un essai.
export const JOURS_SUSPENS = 1
// Confirmées par notre vérificateur SMTP sans avoir été publiées par
// l'entreprise : déduite sur son domaine (verifiee_smtp), relevée sur le web
// par la recherche élargie à son propre domaine (verifiee_web), ou boîte d'une
// société de son groupe (verifiee_groupe, sœur ou mère prouvée par le
// registre). Leur libellé dit chacune de ces provenances, jamais « déduite »
// pour les deux dernières.
export const NATURES_SMTP = Object.freeze(['verifiee_smtp', 'verifiee_web', 'verifiee_groupe'])
export const NATURES_VERIFIEES = Object.freeze([...NATURES_SMTP, 'publiee_verifiee'])
export const NATURES_PUBLIEES = Object.freeze(['publiee', 'publiee_webmail', 'publiee_groupe'])
const NATURES = new Set([...NATURES_VERIFIEES, ...NATURES_PUBLIEES])
// La provenance d'une adresse de la recherche élargie, selon l'entité qui la
// porte (relation de recherche-elargie.mjs).
const NATURE_DE_L_ELARGIE = Object.freeze({ meme: 'verifiee_web', soeur: 'verifiee_groupe', parent: 'verifiee_groupe' })

// Le vérificateur ouvre une session toutes les 30 s pour tout le service
// (5 connexions au port 25 par minute chez Hostinger) : on attend son tour
// jusqu'à 45 s. Au-delà de 10 min d'attente annoncée, c'est le plafond de
// 300 sessions par jour : il compte alors comme absent.
const SMTP_ATTENTE_MAX_MS = 45_000
const SMTP_ATTENTE_LONGUE_S = 600
const SMTP_PAS_S = 30
const SMTP_ADRESSES_MAX = 4
const SMTP_FOURNISSEUR = 'smtp-spontao'
// Préparation : une session réservée moins d'une minute après la précédente
// (base.reserverSessionSmtp → 'cadence') se reprend à la minute suivante.
const CADENCE_PREPARATION_S = 60
// Préparation, sous l'échéance de l'entreprise (dependances.echeance) : la
// même réserve qu'adresse-entreprise.mjs garde pour une session SMTP, le
// temps minimal d'un passage de lecture du site, et ce qu'il faut à la
// recherche élargie (deux appels au moteur, quelques pages) avant sa session.
// En deçà, l'étape payante ne part pas : ce qu'elle trouverait ne pourrait
// pas être confirmé, et la reprise la repaierait.
const SESSION_SMTP_RESERVE_MS = 40_000
const LECTURE_MIN_MS = 8_000
const RECHERCHE_WEB_APPEL_MS = 8_000
const RELECTURE_PISTES_MS = 20_000
const RECHERCHE_WEB_MIN_MS = SESSION_SMTP_RESERVE_MS + RELECTURE_PISTES_MS + RECHERCHE_WEB_APPEL_MS
// Un appel au moteur (10 s au plus) et une lecture de pages (15 s), plus de
// quoi souffler, avant la session. La recherche élargie se borne ensuite
// elle-même : aucun second appel, aucune page, qui ne laisserait plus le
// temps de la session (recherche-elargie.mjs, option echeance).
const ELARGIE_MIN_MS = SESSION_SMTP_RESERVE_MS + 30_000
// La carte OpenStreetMap publique interdit l'usage commercial.
const SOURCES_PAR_DEFAUT = Object.freeze({ wikidata: true, osm: false, rdap: true })
// Causes de la v2 qui ne concluent rien sur l'entreprise : le temps ou le
// budget de lecture a manqué.
const CAUSES_INACHEVEES = new Set(['echeance', 'budget', 'erreur_interne'])
// Preuves que le cache sait noter : les mêmes que la contrainte
// adresses_entreprises_preuve_site_check (031, élargie par 035 pour
// adresse_postale, par 040 pour osm_siret). Une preuve absente d'ici
// s'écrirait null : ses adresses ne pourraient plus être retrouvées ni purgées
// après un faux positif.
export const PREUVES_DU_CACHE = Object.freeze(['siren', 'siren_parent', 'rdap_afnic', 'wikidata', 'recherche', 'adresse_postale', 'osm_siret'])
const PREUVES = new Set(PREUVES_DU_CACHE)
const MOTIF = /^[a-z0-9_:]{1,60}$/
const NOM_DE_DOMAINE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

// Prix officiels relevés le 23/09/2026, en dollars par million de jetons et
// par recherche. Le quota gratuit de recherches de Gemini payant (5 000 par
// mois pour le projet) est déduit par l'appelant (recherchesGratuitesRestantes).
export const TARIFS = {
  'gemini-3.1-flash-lite': { entree: 0.25, sortie: 1.5, recherche: 0.014 },
  'gpt-5-nano': { entree: 0.05, sortie: 0.4, recherche: 0.01 },
}

export function coutEstime({ modele, gratuit, recherches, jetonsEntree, jetonsSortie, recherchesGratuitesRestantes = 0 }) {
  if (gratuit) return 0
  const tarif = TARIFS[modele]
  // Un modèle sans tarif connu ne doit pas passer pour gratuit.
  if (!tarif) throw new Error(`tarif_inconnu:${modele}`)
  const recherchesPayees = Math.max(0, recherches - recherchesGratuitesRestantes)
  const total = (jetonsEntree * tarif.entree + jetonsSortie * tarif.sortie) / 1_000_000
    + recherchesPayees * tarif.recherche
  return Math.round(total * 100_000) / 100_000
}

function plusJours(date, jours) {
  return new Date(date.getTime() + jours * 86_400_000).toISOString()
}

const domaineDe = (email) => String(email || '').slice(String(email || '').lastIndexOf('@') + 1).toLowerCase()
const siteProuve = (r) => Boolean(r?.site && r?.preuve?.type)
const motifPropre = (motif) => (motif == null ? null : MOTIF.test(String(motif)) ? String(motif) : 'motif_illisible')

function erreurRetryable(message, details = {}) {
  return Object.assign(new Error(message), { retryable: true }, details)
}

/**
 * Domaines exclus à la demande de l'entreprise (« exemple.fr », une URL ou
 * « *.exemple.fr »), réduits à des noms de domaine valides. Un nom illisible
 * est ignoré plutôt que d'exclure par erreur tout un suffixe.
 */
export function domainesExclusDepuis(valeur) {
  const entrees = Array.isArray(valeur) ? valeur : String(valeur || '').split(/[\s,;]+/)
  const noms = new Set()
  for (const entree of entrees) {
    let nom = String(entree || '').trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, '')
    if (nom.includes('://')) {
      try {
        nom = new URL(nom).hostname
      } catch {
        continue
      }
    }
    nom = nom.replace(/^www\./, '')
    if (NOM_DE_DOMAINE.test(nom)) noms.add(nom)
  }
  return [...noms]
}

/** Le domaine (ou l'un de ses parents) est-il exclu ? */
export function domaineExclu(hote, exclus) {
  if (!exclus || !exclus.size) return false
  const etiquettes = String(hote || '').toLowerCase().replace(/\.$/, '').split('.').filter(Boolean)
  return etiquettes.some((_, rang) => exclus.has(etiquettes.slice(rang).join('.')))
}

// « Jean Paul » « DUPONT » → « Jean Dupont » : le premier prénom d'état civil,
// écrit comme sur un courrier.
function nomAffiche(dirigeant) {
  const prenom = String(dirigeant?.prenoms ?? dirigeant?.prenom ?? '').trim().split(/[\s,]+/)[0] || ''
  const capitales = (texte) => texte.toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (_, avant, lettre) => avant + lettre.toUpperCase())
  const complet = `${capitales(prenom)} ${capitales(String(dirigeant?.nom || '').trim())}`.trim()
  return complet || null
}

/**
 * La ligne du cache que voit un compte (038). base.lireCache rend, pour un
 * SIREN, la ligne commune et, s'il en a une, celle réservée à ce compte
 * (reserve_au_compte non nul) ; une base d'avant 038 rend une ligne seule ou
 * null. Les lignes expirées sont ignorées. Une adresse trouvée passe avant
 * tout ; sinon la ligne réservée, la plus complète (le compte a payé le moteur
 * par-dessus les étapes gratuites) ; puis la plus récente.
 */
export function ligneVisible(lues, maintenant = new Date()) {
  const lignes = (Array.isArray(lues) ? lues : lues ? [lues] : [])
    .filter((ligne) => ligne && typeof ligne === 'object' && new Date(ligne.expire_le) > maintenant)
  const rang = (ligne) => [ligne.statut === 'trouvee' ? 1 : 0, ligne.reserve_au_compte ? 1 : 0, Date.parse(ligne.trouvee_le) || 0]
  const avant = (a, b) => {
    const [ra, rb] = [rang(a), rang(b)]
    for (let i = 0; i < ra.length; i += 1) if (ra[i] !== rb[i]) return ra[i] > rb[i]
    return false
  }
  return lignes.reduce((meilleure, ligne) => (meilleure === null || avant(ligne, meilleure) ? ligne : meilleure), null)
}

/**
 * Statut et fournisseur du contact (contrat C3) pour une adresse rendue par
 * chercherAdresse : seule une confirmation SMTP vaut « verified ».
 */
export function provenanceDuContact(trouvee) {
  const nature = trouvee?.nature || 'publiee'
  const etape = trouvee?.etapeOrigine || trouvee?.etape || 'site'
  // Relevée sur un objet de la carte (ADRESSES_OSM) : sa provenance réelle,
  // jamais « publiée par l'entreprise » ni « déduite ». L'écran y ajoute
  // l'attribution « © les contributeurs d'OpenStreetMap » (licence ODbL).
  if (estSourceOsm(trouvee?.sourceUrl)) {
    if (NATURES_VERIFIEES.includes(nature)) {
      return { statut: 'verified', fournisseur: `${SMTP_FOURNISSEUR}:valid:role:osm`, verifieLe: trouvee?.verifieLe || null }
    }
    return { statut: 'published', fournisseur: `osm:au_domaine:${etape}`, verifieLe: null }
  }
  if (NATURES_SMTP.includes(nature)) {
    const qui = String(trouvee?.motif || '').endsWith('personne') ? 'personne' : 'role'
    // Le suffixe porte la provenance réelle jusqu'à l'écran : relevée sur le
    // web (« :web ») ou boîte du groupe (« :groupe ») ; sans suffixe, déduite.
    const suffixe = nature === 'verifiee_web' ? ':web' : nature === 'verifiee_groupe' ? ':groupe' : ''
    return { statut: 'verified', fournisseur: `${SMTP_FOURNISSEUR}:valid:${qui}${suffixe}`, verifieLe: trouvee?.verifieLe || null }
  }
  if (nature === 'publiee_verifiee') {
    return { statut: 'verified', fournisseur: `site-officiel:publiee_verifiee:${etape}`, verifieLe: trouvee?.verifieLe || null }
  }
  return { statut: 'published', fournisseur: `site-officiel:${nature}:${etape}`, verifieLe: null }
}

/**
 * @param entreprise { nom, ville, siren, codePostal?, adresse?, tranche?, natureJuridique?, nafLibelle? }
 * @param dependances
 *   base: { lireCache, ecrireCache, journaliser, depenseDuJour, appelsGratuitsDuJour, recherchesGratuitesRestantes,
 *           peutEssayer?, noterEssai? } — essai vérifié avant toute étape payante, compté une fois qu'elle a répondu ;
 *           lireCache(siren) → ligne, null ou [ligne commune, ligne du compte] ; ecrireCache(ligne, { reservee })
 *           — reservee : la ligne ne sert que le compte de cette base (038, voir plus haut)
 *   ia: [{ fournisseur, cle, modele, gratuit, quotaJour? }] dans l'ordre d'essai ; vide par défaut
 *   plafondUsdJour, service (SERVICES_PAR_CIBLAGE), serviceId (son nom), resoudreMx, fetchImplementation, maintenant
 *   versionSite: 1 | 2 (1 par défaut) ; siteV2 (chercherSurLeSiteV2) ; resolveur (creerResolveurDns) ;
 *   optionsV2 (sources, preuves, fiche, echeanceMs…, OSM coupé par défaut)
 *   rechercheWeb: null | (requete, { surConsommation }) → [{ url }] (recherche-web.mjs)
 *   rechercheElargie: null | (entreprise, { siteDomaine, fiche?, personnePhysique, verifier, domainesExclus })
 *     → résultat de chercherAdresseElargie (recherche-elargie.mjs) ; le vérificateur passé est celui de la
 *     cascade (son rythme, son échéance), il remplace celui que l'appelant aurait câblé
 *   smtp: null | { verifier({ domaine, adresses }) → avis, personnes = false, attenteMaxMs = 45 000, attendre? }
 *   domainesExclus: domaines jamais lus, vérifiés ni déduits (ADRESSES_DOMAINES_EXCLUS)
 *   surNonConclu?: (motif) → appelé quand rien n'est trouvé SANS rien conclure (aucun cache négatif)
 *   natureJuridique?: (siren) → { natureJuridique, entrepreneurIndividuel } ; attendre?
 *   preparation?: true → mode préparation (voir plus haut et enPreparation), avec :
 *     echeance? (instant en ms au-delà duquel l'entreprise doit être finie) et horloge? (() → ms) ;
 *     base.reserverSessionSmtp?() → 'ok' | 'cadence' | 'quota' (avant chaque session) ;
 *     base.budgetPreparationEpuise?() → booléen (avant chaque étape payante)
 * @returns trouvée : { email, nature, etape, sourceUrl, site, portail, personName, roleLabel, motif?, verifieLe?,
 *   preuveSite, versionSite, etapeOrigine? } ; portail seul : { portail } ; rien : null.
 *   Lève, sans rien mettre au cache ni débiter : 'recherche_indisponible', 'budget_du_jour_atteint',
 *   'verification_en_attente' (retryAfterS), toutes retryable. Avant 'verification_en_attente', la v2
 *   garde le site prouvé (statut 'en_suspens', un jour) : la reprise repart de lui.
 *   En mode préparation : toujours { prete, nature, portail, motif, raison, reessayerDansS }
 *   (resultatPreparation) ; ne lève que les erreurs qui ne sont pas des reprises (base, siren).
 */
export async function chercherAdresse(entreprise, dependances) {
  if (dependances?.preparation === true) return enPreparation(entreprise, dependances)
  return chercherDansLaCascade(entreprise, dependances, false)
}

// ——— Mode préparation ———

// Reprises possibles d'une entreprise préparée. Le budget de recherche se
// compte par jour UTC (depenseDuJour) : réessayer avant minuit serait refusé
// de même.
export const MOTIFS_A_REPRENDRE = Object.freeze([
  'verification_en_attente',
  'recherche_non_conclue',
  'recherche_indisponible',
  'budget_du_jour_atteint',
  // Le vérificateur a atteint sa limite du jour (Retry-After de plus de
  // 10 min) : reprise à l'heure qu'il annonce, sans rejouer d'étape payante.
  'quota_verificateur',
  // Le budget propre de la préparation (sessions SMTP, par jour ou par
  // compte) est épuisé : le reste va au clic « Garder ».
  'quota_preparation',
  // L'échéance de l'entreprise ne laisse plus le temps d'une étape payante
  // et de la session qui la confirmerait : rien n'est payé, reprise bientôt.
  'temps_manquant',
])
const REPRISE_NON_CONCLUE_S = 1800
const REPRISE_INDISPONIBLE_S = 600
const MARGE_APRES_MINUIT_S = 300
const REPRISE_QUOTA_PREPARATION_S = 3600
// Les entreprises arrêtées par le même budget ou le même quota ne se
// réveillent pas toutes à la même seconde : chacune décale sa reprise d'une
// part fixe de cet étalement, tirée de son SIREN.
const ETALEMENT_MINUIT_S = 3600
const ETALEMENT_QUOTA_S = 1800
// Rien de conclu, mais rien ne changera d'ici la fin de la préparation : le
// vérificateur n'est pas configuré, le moteur refuse durablement (clé,
// facturation), ou le site payé hier ne se prouve plus et ne sera pas repayé
// avant un jour. Les reprendre toutes les 30 min laisserait l'écran d'attente
// « en cours » des heures pour rien ; aucun cache négatif n'est écrit, le
// clic « Garder » d'une autre préparation leur laissera leur chance.
const NON_CONCLUS_DURABLES = new Set(['verificateur_absent', 'recherche_refusee', 'site_a_reprouver'])
// En préparation, s'y ajoutent ce qu'une reprise ne ferait que repayer : le
// vérificateur en panne (une panne longue n'attend pas ici chaque demi-heure,
// la préparation est spéculative) et un serveur qui refuse nos vérifications.
// La recherche élargie déjà payée sans conclusion aussi : elle ne se refait
// pas pour cette entreprise (voir aussi enPreparation : tout non-conclu après
// une étape payée est durable).
const NON_CONCLUS_DURABLES_PREPARATION = new Set([
  ...NON_CONCLUS_DURABLES,
  'verificateur_indisponible',
  'serveur_bloque',
  'elargie_deja_payee',
])

function secondesAvantMinuitUtc(date) {
  const minuit = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1)
  return Math.max(0, Math.ceil((minuit - date.getTime()) / 1000))
}

// Part fixe d'un étalement, tirée du SIREN : la même entreprise reprend
// toujours au même décalage, deux entreprises rarement au même.
function etalement(siren, plage) {
  const n = Number(String(siren || '').replace(/\D/g, '').slice(-6)) || 0
  return plage > 0 ? n % plage : 0
}

// Le seul objet que rend le mode préparation : une liste blanche de champs,
// jamais l'adresse, sa page source ou le nom d'une personne. Le portail est une
// page publique de candidature (search_companies.portail_url l'affiche déjà).
function resultatPreparation({ prete = false, nature = null, portail = null, motif = null, raison = null, reessayerDansS = null } = {}) {
  const lien = typeof portail === 'string' && /^https?:\/\/[^\s@]+$/i.test(portail) ? portail : null
  return {
    prete: prete === true,
    nature: prete === true ? (NATURES.has(nature) ? nature : 'publiee') : null,
    portail: lien,
    motif: motif == null ? null : motifPropre(motif),
    raison: raison == null ? null : motifPropre(raison),
    reessayerDansS: Number.isFinite(reessayerDansS) && reessayerDansS > 0 ? Math.ceil(reessayerDansS) : null,
  }
}

/**
 * chercherAdresse(entreprise, { ...dependances, preparation: true }).
 * Rend toujours, sans jamais l'adresse :
 *   { prete: true, nature, portail|null, motif: null } : adresse au cache (commun, ou réservé à ce compte : 038),
 *     que « Garder » du même compte retrouvera ;
 *   { prete: false, portail, motif: 'portail' } : candidature par un portail, sans adresse ;
 *   { prete: false, motif: 'sans_adresse' } : conclu (cache négatif écrit ou lu ; v1 : tout « rien ») ;
 *   { prete: false, motif: 'recherche_non_conclue', raison, reessayerDansS } : rien de conclu, aucun cache
 *     négatif ; reessayerDansS nul quand une reprise ne changerait rien pendant la préparation ;
 *   { prete: false, motif: 'verification_en_attente' | 'recherche_indisponible' | 'budget_du_jour_atteint',
 *     reessayerDansS } : les erreurs retryable du mode ordinaire, rendues au lieu d'être levées.
 * Lève seulement le reste (base, siren invalide).
 */
async function enPreparation(entreprise, dependances) {
  const maintenant = dependances.maintenant instanceof Date ? dependances.maintenant : new Date()
  const siren = String(entreprise?.siren || '')
  let raison = null
  const surNonConclu = (motif) => {
    raison = motif || 'non_conclu'
    if (typeof dependances.surNonConclu === 'function') dependances.surNonConclu(motif)
  }
  // Ce que la cascade a payé pendant ce passage (recherche du site, recherche
  // élargie).
  const suivi = { payee: false }
  let trouvee
  try {
    trouvee = await chercherDansLaCascade(entreprise, { ...dependances, surNonConclu }, true, suivi)
  } catch (erreur) {
    if (erreur?.retryable !== true) throw erreur
    const code = erreur?.message
    const apres = Number(erreur?.retryAfterS)
    if (code === 'verification_en_attente') {
      return resultatPreparation({ motif: code, reessayerDansS: Math.max(SMTP_PAS_S, Number.isFinite(apres) ? apres : 60) })
    }
    if (code === 'recherche_indisponible') return resultatPreparation({ motif: code, reessayerDansS: REPRISE_INDISPONIBLE_S })
    if (code === 'budget_du_jour_atteint') {
      return resultatPreparation({
        motif: code,
        reessayerDansS: secondesAvantMinuitUtc(maintenant) + MARGE_APRES_MINUIT_S + etalement(siren, ETALEMENT_MINUIT_S),
      })
    }
    if (code === 'quota_verificateur') {
      return resultatPreparation({
        motif: code,
        reessayerDansS: Math.max(SMTP_ATTENTE_LONGUE_S, Number.isFinite(apres) ? apres : 0) + etalement(siren, ETALEMENT_QUOTA_S),
      })
    }
    if (code === 'quota_preparation') {
      return resultatPreparation({ motif: code, reessayerDansS: REPRISE_QUOTA_PREPARATION_S + etalement(siren, ETALEMENT_QUOTA_S) })
    }
    if (code === 'temps_manquant') return resultatPreparation({ motif: code, reessayerDansS: SMTP_PAS_S })
    throw erreur
  }
  if (trouvee?.email) return resultatPreparation({ prete: true, nature: trouvee.nature, portail: trouvee.portail })
  if (trouvee?.portail) return resultatPreparation({ portail: trouvee.portail, motif: 'portail' })
  // v2 : un « rien » sans motif de non-conclusion a écrit ou lu son cache
  // négatif. v1 : un « rien » vaut conclusion, comme au clic (trouverEtEnregistrer).
  if (Number(dependances.versionSite) !== 2 || raison === null) return resultatPreparation({ motif: 'sans_adresse' })
  // Rien de conclu après avoir payé (recherche du site, recherche élargie) :
  // la reprise repaierait la même question pour une carte que personne n'a
  // encore gardée. Elle ne se fait pas ; ce qui a été payé reste au cache
  // (en_suspens), et le clic « Garder » ou « Trouver le contact » d'un autre
  // dossier repartira de là.
  const durable = suivi.payee || NON_CONCLUS_DURABLES_PREPARATION.has(raison)
  return resultatPreparation({
    motif: 'recherche_non_conclue',
    raison,
    reessayerDansS: durable ? null : REPRISE_NON_CONCLUE_S,
  })
}

/**
 * Traduit un résultat du mode préparation (ou l'erreur levée) en arguments de
 * terminer_element_preparation : { statut, nature, motif, prochainEssai,
 * portail }. statut ∈ prete, portail, sans_adresse, a_reprendre, erreur ;
 * motif court, jamais une adresse ; portail, l'URL http(s) du site carrières
 * d'une entreprise qui recrute par lui (statut 'portail'), que la base écrit
 * sur sa fiche pour que la personne puisse y postuler. Une reprise inutile
 * pendant la préparation range l'entreprise « sans adresse » pour cette
 * préparation seulement : le cache commun, lui, n'a rien conclu.
 */
export function issueDePreparation(resultat, erreur = null, instant = Date.now()) {
  const issue = (statut, { nature = null, motif = null, apresS = null, portail = null } = {}) => ({
    statut,
    nature,
    motif: motif == null ? null : motifPropre(motif),
    prochainEssai: apresS == null ? null : new Date(instant + apresS * 1000).toISOString(),
    portail: typeof portail === 'string' && /^https?:\/\/[^\s@]+$/i.test(portail) ? portail : null,
  })
  if (erreur) {
    // Un SIREN illisible ne guérira pas ; une panne de base ou de réseau peut
    // passer (fetch lève aussi des TypeError) : courte reprise, le plafond de
    // six essais de l'élément arrête celle qui dure.
    if (erreur?.message === 'siren_invalid') return issue('erreur', { motif: 'siren_invalid' })
    return issue('a_reprendre', { motif: MOTIF.test(String(erreur?.message)) ? erreur.message : 'panne_passagere', apresS: 120 })
  }
  if (resultat?.prete === true && NATURES.has(resultat.nature)) return issue('prete', { nature: resultat.nature })
  if (resultat?.motif === 'portail') return issue('portail', { motif: 'portail', portail: resultat.portail })
  if (resultat?.motif === 'sans_adresse') return issue('sans_adresse', { motif: 'sans_adresse' })
  if (MOTIFS_A_REPRENDRE.includes(resultat?.motif)) {
    const motif = resultat.raison || resultat.motif
    const apresS = Number(resultat.reessayerDansS)
    return Number.isFinite(apresS) && apresS > 0 ? issue('a_reprendre', { motif, apresS }) : issue('sans_adresse', { motif })
  }
  return issue('erreur', { motif: 'resultat_inconnu' })
}

async function chercherDansLaCascade(entreprise, dependances, preparation, suivi = {}) {
  const {
    base,
    ia = [],
    plafondUsdJour = 1,
    service = null,
    serviceId = null,
    resoudreMx,
    fetchImplementation = fetch,
    maintenant = new Date(),
    versionSite = 1,
    siteV2 = chercherSurLeSiteV2,
    resolveur = null,
    optionsV2 = {},
    rechercheWeb = null,
    rechercheElargie = null,
    smtp = null,
    natureJuridique = null,
    domainesExclus = [],
    surNonConclu = null,
    osm = false,
    apresPortail = false,
  } = dependances
  const siren = String(entreprise?.siren || '')
  if (!/^\d{9}$/.test(siren)) throw new TypeError('siren_invalid')
  const version = Number(versionSite) === 2 ? 2 : 1
  // OpenStreetMap par extrait local (ADRESSES_OSM=oui, v2 seulement) :
  // base.lireOsm(siren) rend les objets de la carte qui portent ce SIREN
  // (table osm_contacts, ou fichier du harnais de mesure). Lus une fois.
  const osmActif = osm === true && version === 2 && typeof base?.lireOsm === 'function'
  let osmLu
  const pistesOsmLocales = () => {
    if (osmLu === undefined) {
      osmLu = Promise.resolve()
        .then(() => base.lireOsm(siren))
        .then((objets) => pistesDepuisEnregistrements(objets, siren))
        .catch(() => {
          console.error('cascade-adresses osm_illisible')
          return null
        })
    }
    return osmLu
  }
  const attendre = smtp?.attendre || dependances.attendre || ((ms) => new Promise((resoudre) => setTimeout(resoudre, ms)))
  const attenteMaxMs = Number.isFinite(smtp?.attenteMaxMs) ? smtp.attenteMaxMs : SMTP_ATTENTE_MAX_MS
  const iso = maintenant.toISOString()
  const exclus = new Set(domainesExclusDepuis(domainesExclus))
  const estExclu = (hote) => domaineExclu(hote, exclus)
  // Ce qui juge une boîte (boites.mjs) : noms de l'entreprise, dirigeants du
  // registre (si la fiche est lue), lieu de l'établissement. Une boîte
  // nominative n'est jamais gardée, quelle que soit l'étape qui l'a trouvée.
  const contexteBoites = (fiche) => ({
    noms: [entreprise?.nom, fiche?.nom, fiche?.sigle, fiche?.nomCommercial, ...(Array.isArray(fiche?.enseignes) ? fiche.enseignes : [])].filter(Boolean),
    dirigeants: Array.isArray(fiche?.dirigeants) ? fiche.dirigeants : [],
    codePostal: entreprise?.codePostal || null,
    ville: entreprise?.ville || null,
  })
  const nominative = (email, fiche) => boiteNominative(String(email || '').toLowerCase(), contexteBoites(fiche))
  // En préparation : l'échéance de l'entreprise. Une étape payante ne part que
  // s'il reste ensuite le temps d'une session SMTP pour confirmer ce qu'elle
  // trouverait.
  const horloge = typeof dependances.horloge === 'function' ? dependances.horloge : () => Date.now()
  const echeance = preparation && Number.isFinite(dependances.echeance) ? dependances.echeance : null
  const resteMs = () => (echeance === null ? Infinity : echeance - horloge())
  // Jamais d'adresse dans le journal : des étapes, des fournisseurs, des
  // comptes et des motifs courts.
  const journal = (ligne) => {
    const { motif, ...reste } = ligne
    return base.journaliser({ siren, recherches_web: 0, jetons: 0, cout_usd: 0, ...reste, ...(motif !== undefined ? { motif: motifPropre(motif) } : {}) })
  }
  // Aucune requête vers un domaine exclu, quel que soit le lecteur (v1, v2,
  // pages citées par l'IA) : refusée avant tout appel réseau.
  const fetchFiltre = exclus.size
    ? (cible, init) => {
        let hote = ''
        try {
          hote = new URL(String(cible?.url ?? cible)).hostname
        } catch {
          hote = ''
        }
        if (hote && estExclu(hote)) return Promise.reject(Object.assign(new TypeError('domaine_exclu'), { domaineExclu: true }))
        return fetchImplementation(cible, init)
      }
    : fetchImplementation

  const ligneCache = (champs) => ({
    siren,
    person_name: null,
    role_label: null,
    source_url: null,
    site: null,
    portail_url: null,
    service: serviceId || '',
    trouvee_le: iso,
    nature: null,
    version_site: version,
    preuve_site: null,
    verifie_le: null,
    controle_smtp_le: null,
    ...champs,
  })
  // Portée d'une écriture (038) : réservée au compte de cette base quand la
  // ligne porte ce qu'un résultat de moteur a fait trouver, commune sinon.
  const ecrire = (ligne, reservee = false) => base.ecrireCache(ligne, { reservee: reservee === true })
  // Le site gardé en mémoire vient-il d'une piste du moteur ?
  const siteDuMoteur = (memorise) => Boolean(memorise?.site && memorise.etape === 'recherche_web')
  // Une ligne lue au cache porte-t-elle un site tiré du moteur ? Réservée à ce
  // compte, ou (ligne d'avant 038) site conclu à l'étape de la recherche web.
  const venueDuMoteur = (ligne) => Boolean(ligne?.reserve_au_compte) || Boolean(ligne?.site && ligne?.etape === 'recherche_web')

  // Le plafond en dollars du jour, commun à tout le produit ; en préparation,
  // aussi le budget propre de la préparation (par jour et par compte), plus
  // petit : le clic « Garder » garde le reste.
  const budgetEpuise = async () => {
    if (typeof base.depenseDuJour === 'function' && (await base.depenseDuJour()) >= plafondUsdJour) return true
    return Boolean(preparation && typeof base.budgetPreparationEpuise === 'function' && (await base.budgetPreparationEpuise()))
  }

  // ——— Ce qui ne doit pas être repayé ———

  // Mémoire de reprise, écrite au cache (en_suspens, un jour) quand rien n'est
  // conclu : le site prouvé, la recherche web déjà payée sans site, le verdict
  // de la déduction sur ce site, la recherche élargie payée sans conclusion.
  const memoire = { rechercheWeb: null, deduction: null, elargie: null }
  let siteMemorise = null
  let expireMemoire = null
  // Adresses publiées que notre vérificateur a déclarées inexistantes pendant
  // ce passage, et le site dont les adresses publiées ont été refusées : ni
  // l'une ni l'autre ne se rendent (ni ne se paient) ensuite, même si le
  // vérificateur tombe en panne entre-temps.
  const refusees = new Set()
  let siteAuxPublieesRefusees = null

  async function ecrireMemoire() {
    if (version !== 2) return
    const reprise = {}
    if (memoire.rechercheWeb) reprise.recherche_web = memoire.rechercheWeb
    if (memoire.deduction && siteMemorise) reprise.deduction = memoire.deduction
    if (memoire.elargie) reprise.elargie = memoire.elargie
    const vide = Object.keys(reprise).length === 0
    if (!siteMemorise && vide) return
    const expire = expireMemoire && new Date(expireMemoire) > maintenant
      ? new Date(expireMemoire).toISOString()
      : plusJours(maintenant, JOURS_SUSPENS)
    try {
      // Un site tiré d'une piste du moteur, et ce qu'on sait de lui, ne
      // servent que le compte qui l'a payée. La recherche web ou élargie
      // payée sans rien trouver ne garde aucune sortie du moteur : commune.
      await ecrire(ligneCache({
        statut: 'en_suspens',
        email: null,
        site: siteMemorise?.site || null,
        etape: siteMemorise?.etape || (memoire.rechercheWeb ? 'recherche_web' : 'site'),
        preuve_site: PREUVES.has(siteMemorise?.preuve) ? siteMemorise.preuve : null,
        controle_smtp_le: siteMemorise && siteAuxPublieesRefusees === siteMemorise.site ? iso : null,
        ...(vide ? {} : { reprise }),
        expire_le: expire,
      }), siteDuMoteur(siteMemorise))
    } catch (erreur) {
      // Son échec ne change rien à la réponse (rien de trouvé, rien de débité).
      console.error(`cascade-adresses suspens_non_ecrit:${motifPropre(erreur?.code || 'base')}`)
    }
  }

  // Une erreur « à reprendre » laisse d'abord sa mémoire : la reprise ne
  // repaiera rien de ce qui a déjà été payé ou conclu.
  async function lever(erreur) {
    await ecrireMemoire()
    throw erreur
  }

  // Durée de vie d'une adresse trouvée, selon ce que le vérificateur en a dit.
  const joursDe = (trouvee) => {
    if (NATURES_VERIFIEES.includes(trouvee.nature) || trouvee.avisSmtp === 'valide') return JOURS_CACHE_VERIFIEE
    if (trouvee.controleLe) return JOURS_CACHE
    // Ni confirmée, ni jugée : un jour si le vérificateur pourra la juger
    // bientôt, le délai ordinaire s'il n'existe pas (elle sera contrôlée à sa
    // prochaine lecture dès qu'il sera en service). En préparation, elle n'a
    // pas été soumise exprès : elle le sera à la lecture qui la fera payer.
    // Un jour la ferait rechercher, à nos frais, avant que la personne n'ait
    // trié ses cartes.
    return smtp && !preparation && !estExclu(domaineDe(trouvee.email)) ? JOURS_CACHE_NON_CONTROLEE : JOURS_CACHE
  }

  // reservee : l'adresse a été trouvée grâce au moteur (site tiré d'une de ses
  // pistes, recherche élargie) ; elle ne sert que le compte qui l'a payé.
  const retenir = async (trouvee, etape, { versionLigne = version, reservee = false } = {}) => {
    const confirmee = NATURES_VERIFIEES.includes(trouvee.nature)
    const nature = trouvee.nature || 'publiee'
    const preuveSite = PREUVES.has(trouvee.preuveSite) ? trouvee.preuveSite : null
    const verifieLe = confirmee ? trouvee.verifieLe || iso : null
    await ecrire(ligneCache({
      statut: 'trouvee',
      email: trouvee.email,
      person_name: trouvee.personName || null,
      role_label: trouvee.roleLabel || null,
      source_url: trouvee.sourceUrl || null,
      site: trouvee.site || null,
      portail_url: trouvee.portail || null,
      etape,
      nature,
      version_site: versionLigne,
      preuve_site: preuveSite,
      verifie_le: verifieLe,
      // Une confirmation est aussi un avis : la ligne n'a plus à repasser.
      controle_smtp_le: trouvee.controleLe || verifieLe || null,
      expire_le: plusJours(maintenant, joursDe({ ...trouvee, nature })),
    }), reservee)
    return {
      email: trouvee.email,
      nature,
      etape,
      sourceUrl: trouvee.sourceUrl || null,
      site: trouvee.site || null,
      portail: trouvee.portail || null,
      personName: trouvee.personName || null,
      roleLabel: trouvee.roleLabel || null,
      ...(trouvee.motif ? { motif: trouvee.motif } : {}),
      verifieLe,
      preuveSite,
      versionSite: versionLigne,
    }
  }

  // Sans adresse, le portail est la réponse : il vaut autant qu'une adresse
  // trouvée pour le cache, et épargne toute recherche payante ensuite. Lu sur
  // un site tiré d'une piste du moteur (reservee), il ne sert que ce compte.
  const retenirPortail = async (portail, site, etape, preuveSite = null, reservee = false) => {
    await ecrire(ligneCache({
      statut: 'introuvable',
      email: null,
      site: site || null,
      portail_url: portail,
      etape,
      preuve_site: PREUVES.has(preuveSite) ? preuveSite : null,
      expire_le: plusJours(maintenant, JOURS_CACHE),
    }), reservee)
    return { portail }
  }

  // ——— Vérificateur SMTP ———

  const reserverSession = async () => (typeof base.reserverSessionSmtp === 'function' ? base.reserverSessionSmtp() : 'ok')

  // Avis du vérificateur, à son rythme : { reponse }, { indisponible }, ou
  // { enAttente: secondes } quand son tour tomberait au-delà de notre attente.
  // En préparation, une seule demande, réservée d'abord sur le budget de la
  // préparation (base.reserverSessionSmtp) : jamais d'attente sur place, qui
  // tiendrait un créneau du clic « Garder ». Une attente annoncée de plus de
  // 10 min (limite du jour du vérificateur) y rend { quota: secondes } ; le
  // budget de la préparation épuisé lève quota_preparation.
  async function demanderAvis(demande, { dejaReservee = false } = {}) {
    if (preparation) {
      if (!dejaReservee) {
        const permis = await reserverSession()
        if (permis === 'cadence') return { enAttente: CADENCE_PREPARATION_S }
        if (permis !== 'ok') throw erreurRetryable('quota_preparation')
      }
      try {
        const reponse = await smtp.verifier(demande)
        return Array.isArray(reponse?.resultats) ? { reponse } : { indisponible: true }
      } catch (erreur) {
        const retryAfterS = Number(erreur?.retryAfterS)
        const occupe = erreur?.status === 429 || (erreur?.retryable === true && retryAfterS > 0)
        if (!occupe) {
          console.error(`cascade-adresses smtp_indisponible:${Number.isInteger(erreur?.status) ? erreur.status : 'reseau'}`)
          return { indisponible: true }
        }
        const apresS = retryAfterS > 0 ? retryAfterS : SMTP_PAS_S
        return apresS > SMTP_ATTENTE_LONGUE_S ? { quota: apresS } : { enAttente: apresS }
      }
    }
    let attendu = 0
    for (let tour = 0; tour < 10; tour += 1) {
      try {
        const reponse = await smtp.verifier(demande)
        return Array.isArray(reponse?.resultats) ? { reponse } : { indisponible: true }
      } catch (erreur) {
        const retryAfterS = Number(erreur?.retryAfterS)
        const occupe = erreur?.status === 429 || (erreur?.retryable === true && retryAfterS > 0)
        if (!occupe) {
          // Le code seul : ni adresse, ni secret, ni réponse du serveur.
          console.error(`cascade-adresses smtp_indisponible:${Number.isInteger(erreur?.status) ? erreur.status : 'reseau'}`)
          return { indisponible: true }
        }
        const apresS = retryAfterS > 0 ? retryAfterS : SMTP_PAS_S
        if (apresS > SMTP_ATTENTE_LONGUE_S) return { indisponible: true }
        if (attendu + apresS * 1000 > attenteMaxMs) return { enAttente: apresS }
        await attendre(apresS * 1000)
        attendu += apresS * 1000
      }
    }
    return { indisponible: true }
  }
  const conclusionDe = (reponse, email) => reponse.resultats.find((r) => String(r?.email || '').toLowerCase() === email)?.conclusion || 'inconnu'
  const enAttente = (apresS) => erreurRetryable('verification_en_attente', { retryAfterS: apresS })

  // Adresses publiées d'un même domaine de courrier : la retenue d'abord, puis
  // d'autres de la page, quatre au plus, en une seule session du vérificateur.
  // La première qui n'est pas refusée est gardée. Rend aussi l'avis
  // (avisSmtp) et la date d'un avis définitif (controleLe) : « valide » sans
  // catch-all, serveur qui accepte tout, ou serveur qui nous refuse. Un serveur
  // muet ou un vérificateur absent ne jugent rien : controleLe reste nul.
  async function controlerPubliees(candidats) {
    const domaine = domaineDe(candidats[0].email)
    if (estExclu(domaine)) {
      // Le domaine a demandé qu'on n'interroge plus son serveur.
      await journal({ etape: 'smtp', fournisseur: SMTP_FOURNISSEUR, trouvee: true, motif: 'domaine_exclu' })
      return { retenue: candidats[0], confirmee: false, avisSmtp: 'exclu', controleLe: null }
    }
    const avis = await demanderAvis({ domaine, adresses: candidats.map((c) => c.email) })
    if (avis.enAttente) {
      await journal({ etape: 'smtp', fournisseur: SMTP_FOURNISSEUR, trouvee: false, motif: 'en_attente' })
      throw enAttente(avis.enAttente)
    }
    if (avis.indisponible || avis.quota) {
      await journal({ etape: 'smtp', fournisseur: SMTP_FOURNISSEUR, trouvee: true, motif: 'indisponible' })
      return { retenue: candidats[0], confirmee: false, avisSmtp: 'indisponible', controleLe: null }
    }
    const { reponse } = avis
    if (reponse.bloque === true) {
      await journal({ etape: 'smtp', fournisseur: SMTP_FOURNISSEUR, trouvee: true, motif: 'bloque' })
      return { retenue: candidats[0], confirmee: false, avisSmtp: 'bloque', controleLe: iso }
    }
    for (const candidat of candidats) {
      const conclusion = conclusionDe(reponse, candidat.email)
      if (conclusion === 'invalide') {
        refusees.add(candidat.email)
        continue
      }
      const confirmee = conclusion === 'valide' && reponse.catchAll === false && reponse.joignable !== false
      const toutAccepte = reponse.catchAll === true || conclusion === 'catch_all'
      const avisSmtp = confirmee ? 'valide' : toutAccepte ? 'catch_all' : 'inconnu'
      await journal({ etape: 'smtp', fournisseur: SMTP_FOURNISSEUR, trouvee: true, motif: avisSmtp })
      return { retenue: candidat, confirmee, avisSmtp, controleLe: confirmee || toutAccepte ? iso : null }
    }
    await journal({ etape: 'smtp', fournisseur: SMTP_FOURNISSEUR, trouvee: false, motif: 'invalide' })
    return { retenue: null, confirmee: false, avisSmtp: 'invalide', controleLe: iso }
  }

  // Une adresse publiée et son avis : « publiee » confirmée devient
  // « publiee_verifiee » ; une boîte du groupe ou grand public garde sa
  // nature (elle n'est pas celle de l'entreprise elle-même) et reste publiée.
  const avecAvis = (trouvee, natureLue, controle) => ({
    ...trouvee,
    email: controle.retenue.email,
    sourceUrl: controle.retenue.sourceUrl ?? trouvee.sourceUrl ?? null,
    nature: controle.confirmee && natureLue === 'publiee' ? 'publiee_verifiee' : natureLue,
    verifieLe: controle.confirmee && natureLue === 'publiee' ? iso : null,
    avisSmtp: controle.avisSmtp,
    controleLe: controle.controleLe,
  })

  function autresPubliees(r) {
    const retenue = String(r.email).toLowerCase()
    const domaine = domaineDe(retenue)
    let restants = (Array.isArray(r.observees) ? r.observees : []).filter((o) => o && !o.webmail && o.horsDomaine === false
      && typeof o.email === 'string' && o.email.toLowerCase() !== retenue && domaineDe(o.email) === domaine
      && !refusees.has(o.email.toLowerCase()))
    const choisies = []
    while (restants.length && choisies.length < SMTP_ADRESSES_MAX - 1) {
      const choix = choisirAdresse(restants, { service, contexte: contexteBoites(ficheLue) })
      if (!choix) break
      choisies.push({ email: choix.email, sourceUrl: choix.url || null })
      restants = restants.filter((o) => o.email.toLowerCase() !== choix.email)
    }
    return choisies
  }

  // Un domaine du vérificateur qui vient de répondre « indisponible » pour
  // cette entreprise : la recherche élargie ne sera pas payée pour des
  // candidates qu'il ne pourrait pas confirmer.
  let verificateurIndisponible = false

  // f) Les boîtes déduites, sur l'hôte prouvé seulement : jamais chez un
  // hébergeur partagé (la boîte serait la sienne), ni sans courrier, ni quand
  // l'entreprise recrute par un portail (sauf ADRESSES_APRES_PORTAIL), ni pour
  // un domaine exclu.
  // Rend null (rien à déduire), { tentee } (conclu), { tentee, trouvee } ou
  // { nonConcluant, motif } : rien ne se conclut sans un avis du serveur.
  // Un verdict déjà rendu sur ce site (mémoire de reprise) n'est pas redemandé.
  async function deduireEtVerifier(r, tranche) {
    if (r.mx?.joignable !== true || r.hebergeur === true || (r.portail && !continuerApresPortail) || !r.domaine) return null
    // Un domaine de messagerie grand public (free.fr, orange.fr…) peut être
    // prouvé comme site de l'opérateur lui-même, ou à tort : « recrutement@ »
    // y serait la boîte d'un particulier. Jamais de déduction dessus.
    const racine = String(r.domaine).toLowerCase().replace(/^www\./, '')
    if ([...WEBMAILS].some((webmail) => racine === webmail || racine.endsWith(`.${webmail}`))) return null
    const noter = (motif, trouvee = false) => journal({ etape: 'deduction_smtp', fournisseur: SMTP_FOURNISSEUR, trouvee, motif })
    if (estExclu(r.domaine)) {
      await noter('domaine_exclu')
      return { tentee: true }
    }
    if (memoire.deduction) {
      // Conclu au passage précédent (aucune valide, ou serveur qui accepte
      // tout) : la même session donnerait la même réponse.
      await noter(`deja_conclue:${memoire.deduction}`)
      return { tentee: true }
    }
    // Sans vérificateur, aucune adresse déduite ne peut être gardée : l'étape
    // manque, rien n'est conclu. Un cache négatif ici fermerait l'entreprise
    // un mois au vérificateur qui arrive ensuite.
    if (!smtp) return { nonConcluant: true, motif: 'verificateur_absent' }
    const commun = {
      domaine: r.domaine,
      observees: (Array.isArray(r.observees) ? r.observees : []).map((o) => o?.email).filter((e) => typeof e === 'string'),
      service,
      tranche,
    }
    const dirigeants = Array.isArray(r.dirigeants) ? r.dirigeants : []
    let candidats
    try {
      const toutes = deduireAdresses({ ...commun, dirigeants: smtp.personnes === true ? dirigeants : [], max: 12 })
      const roles = toutes.filter((c) => c.motif.startsWith('role:'))
      const personnes = smtp.personnes === true ? toutes.filter((c) => c.motif.startsWith('personne:')) : []
      // Quatre adresses par session : deux boîtes de fonction et deux écritures
      // du nom du dirigeant quand les personnes sont permises, sinon les seules
      // boîtes de fonction. L'ordre reste celui de la préférence.
      candidats = (personnes.length
        ? [...roles.slice(0, 2), ...personnes.slice(0, 2), ...roles.slice(2), ...personnes.slice(2)]
        : roles).slice(0, SMTP_ADRESSES_MAX)
    } catch {
      return null
    }
    if (!candidats.length) return null
    const avis = await demanderAvis({ domaine: r.domaine, adresses: candidats.map((c) => c.email) })
    if (avis.quota) {
      // Limite du jour du vérificateur, en préparation : reprise à l'heure
      // qu'il annonce, sans rien rejouer de payé.
      await noter('quota')
      throw erreurRetryable('quota_verificateur', { retryAfterS: avis.quota })
    }
    if (avis.enAttente) {
      await noter('en_attente')
      throw enAttente(avis.enAttente)
    }
    // Une adresse déduite n'est jamais gardée sur un doute.
    if (avis.indisponible) {
      await noter('indisponible')
      verificateurIndisponible = true
      return { nonConcluant: true, motif: 'verificateur_indisponible' }
    }
    if (avis.reponse.bloque === true) {
      await noter('bloque')
      return { nonConcluant: true, motif: 'serveur_bloque' }
    }
    if (avis.reponse.catchAll === true) {
      await noter('catch_all')
      memoire.deduction = 'catch_all'
      return { tentee: true }
    }
    // Serveur muet (le VPS dit joignable: false), refus temporaire
    // (greylisting) ou test du catch-all sans réponse : le serveur n'a rien
    // dit. Le vérificateur ne réessaie jamais de lui-même ; conclure ici
    // rangerait l'entreprise « sans adresse » pour un silence.
    if (avis.reponse.joignable !== true || avis.reponse.catchAll !== false) {
      await noter('non_concluant')
      return { nonConcluant: true, motif: 'serveur_muet' }
    }
    const valide = candidats.find((c) => conclusionDe(avis.reponse, c.email) === 'valide')
    if (!valide) {
      await noter('aucune_valide')
      memoire.deduction = 'aucune_valide'
      return { tentee: true }
    }
    const personne = valide.motif.startsWith('personne:')
    const motif = personne ? 'valide_personne' : 'valide_role'
    await noter(motif, true)
    let qui = { personName: null, roleLabel: null }
    if (personne) {
      // Le dirigeant dont le nom écrit cette adresse : son nom et sa qualité
      // viennent du registre, rien n'est inventé.
      for (const dirigeant of dirigeants) {
        try {
          const siennes = deduireAdresses({ ...commun, dirigeants: [dirigeant], max: 50 })
          if (siennes.some((c) => c.email === valide.email && c.motif.startsWith('personne:'))) {
            qui = { personName: nomAffiche(dirigeant), roleLabel: String(dirigeant?.qualite || '').trim() || null }
            break
          }
        } catch {
          // dirigeant illisible : suivant
        }
      }
    }
    return {
      tentee: true,
      trouvee: { email: valide.email, nature: 'verifiee_smtp', motif, verifieLe: iso, controleLe: iso, avisSmtp: 'valide', sourceUrl: null, ...qui },
    }
  }

  // e bis) Les boîtes de fonction saisies sur la carte (ADRESSES_OSM), pour
  // les objets qui portent ce SIREN. Saisies par un contributeur, jamais
  // publiées par l'entreprise : sur le domaine du site prouvé (`hote`), elles
  // sont gardées comme une adresse publiée (soumises au vérificateur, sauf en
  // préparation : au clic) ; ailleurs, seulement si notre vérificateur les dit
  // valides sur un serveur qui n'accepte pas tout. Leur provenance (sourceUrl)
  // est l'objet de la carte. Rend une trouvée ou null ; un doute qui empêche
  // de conclure est noté (nePasConclure, défini plus bas, avant tout appel).
  async function adresseDeLaCarte(partie, hote) {
    const pistes = await pistesOsmLocales()
    const { auDomaine, ailleurs } = adressesOsm(pistes, { hote, refusees })
    const candidats = partie === 'domaine' ? auDomaine : ailleurs
    const noter = (motif, trouvee = false) => journal({ etape: 'site', fournisseur: 'osm', trouvee, motif: `osm:${partie}:${motif}` })
    if (!candidats.length) return null
    if (partie === 'domaine') {
      if (!smtp || preparation) {
        await noter('non_controlee', true)
        return { ...candidats[0], nature: 'publiee' }
      }
      const controle = await controlerPubliees(candidats.slice(0, SMTP_ADRESSES_MAX))
      if (!controle.retenue) {
        await noter('refusee')
        return null
      }
      await noter(controle.avisSmtp, true)
      return {
        email: controle.retenue.email,
        sourceUrl: controle.retenue.sourceUrl,
        // Confirmée : relevée hors du site et vérifiée ; sinon gardée sur le
        // seul domaine prouvé, non vérifiée.
        nature: controle.confirmee ? 'verifiee_web' : 'publiee',
        verifieLe: controle.confirmee ? iso : null,
        avisSmtp: controle.avisSmtp,
        controleLe: controle.controleLe,
      }
    }
    // Ailleurs : le vérificateur seul en décide. Sans lui, l'étape n'existe
    // pas. Une session, sur le domaine de la première candidate.
    if (!smtp) return null
    const domaine = domaineDe(candidats[0].email)
    const memeDomaine = candidats.filter((c) => domaineDe(c.email) === domaine).slice(0, SMTP_ADRESSES_MAX)
    const controle = await controlerPubliees(memeDomaine)
    if (controle.confirmee && controle.retenue) {
      await noter('valide', true)
      return {
        email: controle.retenue.email,
        sourceUrl: controle.retenue.sourceUrl,
        nature: 'verifiee_web',
        motif: 'valide_role',
        verifieLe: iso,
        avisSmtp: 'valide',
        controleLe: controle.controleLe || iso,
      }
    }
    await noter(controle.avisSmtp)
    // Un serveur qui n'a rien dit ne conclut rien : la carte reste à essayer.
    if (controle.avisSmtp === 'indisponible') nePasConclure('verificateur_indisponible')
    else if (controle.avisSmtp === 'bloque') nePasConclure('serveur_bloque')
    else if (controle.avisSmtp === 'inconnu') nePasConclure('serveur_muet')
    return null
  }

  // ——— a) et b) : le cache, trouvé ou non ———

  // La ligne commune ou celle de ce compte (038), jamais celle d'un autre.
  const enCache = ligneVisible(await base.lireCache(siren), maintenant)
  let suspens = null
  if (enCache && new Date(enCache.expire_le) > maintenant) {
    if (enCache.statut === 'trouvee') {
      const lue = await depuisLeCache(enCache)
      if (lue) return lue
      // Adresse refusée par le vérificateur ou déduite chez un domaine
      // exclu : on cherche de nouveau, comme sans cache.
    } else if (enCache.statut === 'en_suspens') {
      if (version === 2) suspens = enCache
    } else {
      // Un échec conclu par une version plus faible ne vaut rien pour celle-ci ;
      // un échec conclu sans site et sans recherche web non plus, quand elle
      // est possible.
      const perime = (Number(enCache.version_site) || 1) < version
        || (version === 2 && rechercheWeb && enCache.etape === 'site' && !enCache.portail_url && !enCache.site)
      if (!perime) {
        await journal({ etape: 'cache_negatif', trouvee: false })
        return enCache.portail_url ? { portail: enCache.portail_url } : null
      }
    }
  }

  // La mémoire d'une recherche en suspens : ce qu'elle a déjà payé ou conclu.
  if (suspens) {
    const reprise = suspens.reprise && typeof suspens.reprise === 'object' ? suspens.reprise : {}
    if (reprise.recherche_web === 'sans_site') memoire.rechercheWeb = 'sans_site'
    if (reprise.elargie === 'non_conclue') memoire.elargie = 'non_conclue'
    expireMemoire = suspens.expire_le || null
    if (suspens.site) {
      siteMemorise = { site: suspens.site, etape: venueDuMoteur(suspens) ? 'recherche_web' : 'site', preuve: suspens.preuve_site }
      if (suspens.controle_smtp_le) siteAuxPublieesRefusees = suspens.site
    }
  }
  // Le verdict de la déduction ne vaut que pour le site qu'elle a interrogé.
  const deductionMemorisee = suspens?.site && ['aucune_valide', 'catch_all'].includes(suspens?.reprise?.deduction)
    ? suspens.reprise.deduction
    : null

  // Une adresse publiée que notre vérificateur vient de déclarer inexistante
  // ne reste pas au cache : sinon une préparation la rendrait « prête » à un
  // autre compte, et un clic pendant une panne du vérificateur la ferait payer.
  // Le site est gardé en suspens, ses adresses publiées notées refusées : la
  // reprise passe directement à la déduction. Une ligne réservée à ce compte
  // le reste (038).
  async function oublierAdresseRefusee(ligne) {
    const duMoteur = venueDuMoteur(ligne)
    try {
      await ecrire(ligneCache({
        statut: 'en_suspens',
        email: null,
        site: ligne.site || null,
        etape: duMoteur || ligne.etape === 'recherche_web' ? 'recherche_web' : 'site',
        version_site: Number(ligne.version_site) === 2 ? 2 : 1,
        preuve_site: PREUVES.has(ligne.preuve_site) ? ligne.preuve_site : null,
        controle_smtp_le: iso,
        // Sans site, la ligne n'est qu'une mémoire vide : elle remplace
        // l'adresse refusée, et ne retient rien d'autre.
        ...(ligne.site ? {} : { reprise: {} }),
        expire_le: plusJours(maintenant, JOURS_SUSPENS),
      }), duMoteur)
    } catch (erreur) {
      console.error(`cascade-adresses refusee_non_oubliee:${motifPropre(erreur?.code || 'base')}`)
    }
  }

  async function depuisLeCache(ligne) {
    const nature = ligne.nature || 'publiee'
    const email = String(ligne.email || '').toLowerCase()
    // Une adresse déduite ou confirmée chez un domaine qui a demandé
    // l'exclusion n'est plus proposée, même déjà connue.
    if (NATURES_SMTP.includes(nature) && estExclu(domaineDe(email))) return null
    // Une boîte nominative gardée avant la règle (lecture du site d'avant le
    // 14/11) n'est plus rendue ; seule celle d'un dirigeant du registre, avec
    // son nom (accord DEDUCTION_PERSONNES), l'est encore.
    if (!ligne.person_name && nominative(email)) {
      await journal({ etape: 'cache', trouvee: false, motif: 'nominative' })
      return null
    }
    const rendue = {
      email: ligne.email,
      nature,
      personName: ligne.person_name,
      roleLabel: ligne.role_label,
      sourceUrl: ligne.source_url,
      site: ligne.site || null,
      portail: ligne.portail_url || null,
      etape: 'cache',
      etapeOrigine: ligne.etape || null,
      verifieLe: ligne.verifie_le || null,
      preuveSite: ligne.preuve_site || null,
      versionSite: Number(ligne.version_site) || 1,
      ...(NATURES_SMTP.includes(nature) ? { motif: ligne.person_name ? 'valide_personne' : 'valide_role' } : {}),
    }
    // Une adresse publiée que le vérificateur n'a jamais jugée (ligne d'avant
    // lui, ou écrite pendant une panne, au-delà de son plafond du jour, ou par
    // une préparation) y passe avant d'être rendue : chaque adresse payée doit
    // l'avoir vu. La préparation ne paie rien : elle la laisse au clic.
    const aControler = smtp && !preparation && NATURES_PUBLIEES.includes(nature) && !ligne.controle_smtp_le && !estExclu(domaineDe(email))
    if (!aControler) {
      await journal({ etape: 'cache', trouvee: true })
      return rendue
    }
    const controle = await controlerPubliees([{ email, sourceUrl: ligne.source_url || null }])
    if (!controle.retenue) {
      refusees.add(email)
      if (ligne.site) {
        siteAuxPublieesRefusees = ligne.site
        siteMemorise = { site: ligne.site, etape: venueDuMoteur(ligne) ? 'recherche_web' : 'site', preuve: ligne.preuve_site }
      }
      await journal({ etape: 'cache', trouvee: false, motif: 'refusee_smtp' })
      await oublierAdresseRefusee(ligne)
      return null
    }
    await journal({ etape: 'cache', trouvee: true, motif: `controle:${controle.avisSmtp}` })
    if (!controle.controleLe) return rendue
    // L'avis est noté au cache, la ligne garde son étape et sa version.
    const reecrite = await retenir(
      avecAvis({
        email,
        sourceUrl: ligne.source_url || null,
        personName: ligne.person_name || null,
        roleLabel: ligne.role_label || null,
        site: ligne.site || null,
        portail: ligne.portail_url || null,
        preuveSite: ligne.preuve_site || null,
      }, nature, controle),
      ligne.etape || 'site',
      // Même portée que la ligne lue : réservée à ce compte, elle le reste ;
      // d'avant 038 et tirée du moteur, elle le devient.
      { versionLigne: Number(ligne.version_site) === 2 ? 2 : 1, reservee: venueDuMoteur(ligne) },
    )
    return { ...reecrite, etape: 'cache', etapeOrigine: ligne.etape || null }
  }

  let plafondAtteint = false
  let essaiNote = false
  // En préparation, aucun essai de la personne : le coût est borné par la
  // préparation elle-même (plafond d'entreprises, trois par jour, budget).
  const noterEssaiUneFois = async () => {
    if (!preparation && !essaiNote && base.noterEssai) {
      await base.noterEssai()
      essaiNote = true
    }
  }
  const verifierEssai = async () => {
    if (!preparation && !essaiNote && base.peutEssayer) await base.peutEssayer()
  }
  // Rien n'est conclu : pas de cache négatif, et l'entreprise n'est pas dite
  // « sans adresse » pour de bon. Le motif dit pourquoi, à l'écran.
  let nonConcluant = false
  let motifNonConclu = null
  const nePasConclure = (motif) => {
    nonConcluant = true
    motifNonConclu = motifNonConclu || motif
  }
  let aReessayer = false
  let derniereEtape = 'site'
  let siteRetenu = null
  // ADRESSES_APRES_PORTAIL=oui (v2) : le portail de candidature lu sur le
  // site prouvé ne clôt plus la recherche. Il est gardé ici, rendu en plus de
  // l'adresse trouvée ensuite, ou seul à la fin si aucune ne l'est.
  const continuerApresPortail = apresPortail === true && version === 2
  let portailDuSite = null
  // L'hôte prouvé (sans « www. ») : une adresse de la carte à ce domaine n'a
  // pas besoin du vérificateur pour être gardée (e bis).
  let domaineRetenu = null
  // Le site retenu a-t-il été tiré d'une piste du moteur ? Tout ce qui est
  // conclu sur lui est alors réservé au compte qui a payé la piste (038).
  let siteRetenuDuMoteur = false
  let preuveRetenue = null
  // v2 : premier passage gratuit coupé (délai, budget) et recherche web qui a
  // pourtant conclu ; ils décident ensemble du cache négatif.
  let coupePremier = false
  let rechercheConclue = false
  // Fiche du registre lue par la v2, reprise par la recherche élargie.
  let ficheLue
  // L'entreprise est-elle une personne physique ? Lu une fois pour les deux
  // étapes qui interrogent un moteur : true, false, ou null (inconnu).
  let physiqueLue
  const personnePhysique = async () => {
    if (physiqueLue !== undefined) return physiqueLue
    const connue = estPersonnePhysique(entreprise, ficheLue)
    if (connue !== null) {
      physiqueLue = connue
      return connue
    }
    try {
      const lue = typeof natureJuridique === 'function'
        ? await natureJuridique(siren)
        : await natureJuridiqueParSiren(siren, { fetchImplementation })
      physiqueLue = estPersonnePhysique(lue)
    } catch {
      physiqueLue = null
    }
    return physiqueLue
  }

  if (version === 1) {
    // c) Le site officiel, lu par nous (v1).
    const surLeSite = await chercherSurLeSite(
      { nom: entreprise.nom, siren },
      { fetchImplementation: fetchFiltre, resoudreMx, service },
    )
    await journal({ etape: 'site', trouvee: Boolean(surLeSite?.email) })
    siteRetenu = surLeSite?.site || null
    if (surLeSite?.email && !refusees.has(String(surLeSite.email).toLowerCase()) && !nominative(surLeSite.email)) {
      let trouvee = { email: surLeSite.email, sourceUrl: surLeSite.sourceUrl, nature: 'publiee' }
      if (smtp && !preparation) {
        const controle = await controlerPubliees([{ email: String(surLeSite.email).toLowerCase(), sourceUrl: surLeSite.sourceUrl }])
        trouvee = controle.retenue ? avecAvis(trouvee, 'publiee', controle) : null
      }
      if (trouvee) {
        return retenir({ ...trouvee, site: surLeSite.site, portail: surLeSite.portail, preuveSite: 'siren' }, 'site')
      }
    }
    if (surLeSite?.portail) return retenirPortail(surLeSite.portail, surLeSite.site, 'site', 'siren')
  } else {
    // c) Le site officiel, lu par nous (v2), fiche lue une fois pour les deux passages.
    let fiche = optionsV2?.fiche
    if (fiche === undefined) {
      fiche = await ficheParSiren(siren, { fetchImplementation, codePostal: entreprise?.codePostal }).catch(() => undefined)
    }
    ficheLue = fiche
    const resolveurV2 = resolveur || optionsV2?.resolveur || creerResolveurDns({ fetchImplementation })
    const tranche = entreprise?.tranche ?? fiche?.tranche ?? null
    // En préparation, chaque passage de lecture laisse derrière lui le temps
    // d'une session SMTP ; s'il ne reste même pas un court passage, rien n'est
    // lu et l'entreprise reprend bientôt.
    const appelV2 = async (supplement = {}) => {
      let borne = {}
      if (echeance !== null) {
        const dispo = resteMs() - SESSION_SMTP_RESERVE_MS
        if (dispo < LECTURE_MIN_MS) return lever(erreurRetryable('temps_manquant'))
        const prevu = Number(optionsV2?.echeanceMs)
        borne = { echeanceMs: Math.floor(Math.min(Number.isFinite(prevu) && prevu > 0 ? prevu : 30_000, dispo)) }
      }
      return siteV2(
        {
          siren,
          nom: entreprise?.nom,
          ville: entreprise?.ville || null,
          codePostal: entreprise?.codePostal || null,
          adresse: entreprise?.adresse || null,
          tranche,
        },
        {
          fetchImplementation: fetchFiltre,
          service,
          // Une requête Wikidata par entreprise, reprise comprise : la mémoire
          // suit le réseau reçu, pas le filtre des domaines exclus, refait à
          // chaque appel (il la viderait d'une entreprise à l'autre).
          memoireWikidata: memoireWikidataPour(fetchImplementation),
          ...optionsV2,
          sources: optionsV2?.sources ?? SOURCES_PAR_DEFAUT,
          // La carte locale : ses sites sont des pistes, et un objet qui porte
          // le SIRET, le nom et l'adresse d'un établissement prouve le sien.
          ...(osmActif ? { pistesOsm: () => pistesOsmLocales(), preuves: { ...(optionsV2?.preuves || {}), osm_siret: true } } : {}),
          resolveur: resolveurV2,
          ...(exclus.size ? { domainesExclus: [...exclus] } : {}),
          ...(fiche !== undefined ? { fiche } : {}),
          ...supplement,
          ...borne,
        },
      )
    }

    let r = null
    let etapeSite = 'site'

    // Reprise d'un site prouvé qui attendait le vérificateur : relu par ses
    // seules pistes, sans premier passage ni recherche web à repayer.
    // Le site relu est celui de la mémoire : ce qu'elle sait de lui (adresses
    // publiées refusées, verdict de la déduction) vaut encore.
    let memeSiteQueLaMemoire = false
    if (suspens?.site) {
      r = await appelV2({ pistes: [{ url: suspens.site }], pistesSeules: true })
      await journal({ etape: 'site', trouvee: Boolean(r?.email), motif: siteProuve(r) ? 'reprise' : 'reprise_sans_preuve' })
      if (siteProuve(r)) {
        etapeSite = venueDuMoteur(suspens) ? 'recherche_web' : 'site'
        memeSiteQueLaMemoire = true
        if (suspens.controle_smtp_le) siteAuxPublieesRefusees = r.site
      } else {
        r = null
      }
    }

    if (!r) {
      r = await appelV2()
      await journal({ etape: 'site', trouvee: Boolean(r?.email), motif: r?.cause ?? null })
      if (!siteProuve(r) && CAUSES_INACHEVEES.has(r?.cause)) coupePremier = true

      // d) Aucun site prouvé : la recherche web propose des pistes. Avec
      //    ADRESSES_APRES_PORTAIL, aussi quand le site prouvé n'a montré qu'un
      //    portail : ses pistes mènent parfois à la page qui porte l'adresse
      //    (mesure du 14/11 : Wikidata menait à l'accueil, le moteur à la page
      //    de contact). Le site déjà prouvé reste acquis quoi qu'il arrive.
      const seulementUnPortail = continuerApresPortail && siteProuve(r) && Boolean(r?.portail) && !r?.email
      if ((!siteProuve(r) || seulementUnPortail) && typeof rechercheWeb === 'function') {
        derniereEtape = 'recherche_web'
        let motif = null
        let fournisseur = null
        let appels = 0
        let second = null
        const physique = await personnePhysique()
        if (seulementUnPortail && (physique !== false || memoire.rechercheWeb === 'sans_site' || suspens?.etape === 'recherche_web'
          || resteMs() < RECHERCHE_WEB_MIN_MS || (await budgetEpuise()))) {
          // Le portail est déjà une réponse : rien ne se reprend ni ne se
          // repaie pour chercher mieux, et rien n'est laissé non conclu.
          motif = 'portail_sans_pistes'
        } else if (physique === true) {
          // Le nom d'un entrepreneur individuel est celui d'une personne : il ne
          // part jamais chez un moteur de recherche. Rien n'a été payé : un
          // premier passage coupé reste à reprendre.
          motif = 'personne_physique'
        } else if (physique === null) {
          motif = 'nature_inconnue'
          nePasConclure('nature_inconnue')
        } else if (memoire.rechercheWeb === 'sans_site') {
          // Payée au passage précédent, et ses pistes n'ont prouvé aucun
          // site : c'est une réponse, qu'on ne repaie pas.
          motif = 'deja_payee'
          rechercheConclue = true
        } else if (suspens?.etape === 'recherche_web') {
          // Le site payé hier ne se prouve plus aujourd'hui : on ne repaie pas
          // le moteur avant que cette mémoire n'expire.
          motif = 'deja_payee'
          nePasConclure('site_a_reprouver')
        } else if (await budgetEpuise()) {
          plafondAtteint = true
          motif = 'plafond'
          await journal({ etape: 'plafond', fournisseur: 'recherche_web', trouvee: false })
        } else if (resteMs() < RECHERCHE_WEB_MIN_MS) {
          // Plus le temps de lire ses pistes puis de confirmer une adresse :
          // rien n'est payé, l'entreprise reprend bientôt.
          await journal({ etape: 'recherche_web', fournisseur: null, trouvee: false, motif: 'temps_manquant' })
          return lever(erreurRetryable('temps_manquant'))
        } else {
          await verifierEssai()
          let pistes = []
          let repondu = false
          try {
            pistes = await rechercheWeb(
              {
                nom: entreprise?.nom,
                ville: entreprise?.ville || null,
                codePostal: entreprise?.codePostal || null,
                siren,
                ...(entreprise?.nafLibelle ? { nafLibelle: entreprise.nafLibelle } : {}),
              },
              {
                surConsommation: (usage) => { fournisseur = usage?.fournisseur || null; appels = Number(usage?.appels) || 0 },
                // Le moteur a ce qui reste après la relecture des pistes et la
                // session SMTP : jamais plus que son délai ordinaire.
                ...(echeance !== null
                  ? { timeoutMs: Math.max(1000, Math.min(RECHERCHE_WEB_APPEL_MS, resteMs() - SESSION_SMTP_RESERVE_MS - RELECTURE_PISTES_MS)) }
                  : {}),
              },
            )
            repondu = true
            motif = pistes.length ? 'ok' : 'vide'
          } catch (erreur) {
            motif = 'indisponible'
            // Panne passagère : on réessaiera. Refus durable (clé, facturation) :
            // l'étape manque, sans rien conclure sur l'entreprise.
            if (erreur?.definitif) nePasConclure('recherche_refusee')
            else aReessayer = true
          }
          if (appels > 0) {
            suivi.payee = true
            await noterEssaiUneFois()
          }
          if (repondu && !pistes.length) rechercheConclue = true
          if (pistes.length) {
            second = await appelV2({ pistes, pistesSeules: true })
            if (seulementUnPortail) {
              // Seule une adresse trouvée par ses pistes remplace le site du
              // premier passage ; son portail est gardé.
              if (siteProuve(second) && second.email) {
                portailDuSite = r.portail
                r = second
                etapeSite = 'recherche_web'
              }
              rechercheConclue = true
            } else if (siteProuve(second)) {
              r = second
              etapeSite = 'recherche_web'
              rechercheConclue = true
            } else if (CAUSES_INACHEVEES.has(second?.cause)) {
              nePasConclure('lecture_coupee')
            } else {
              // Le moteur a répondu et ses pistes ne prouvent rien : c'est une
              // réponse, payée, qu'on ne doit pas repayer demain.
              rechercheConclue = true
            }
          }
          if (repondu && rechercheConclue && !siteProuve(r)) memoire.rechercheWeb = 'sans_site'
        }
        await journal({
          etape: 'recherche_web',
          fournisseur,
          recherches_web: appels,
          cout_usd: Math.round(appels * (TARIFS_RECHERCHE_USD[fournisseur] || 0) * 100_000) / 100_000,
          trouvee: Boolean(second?.email && siteProuve(second)),
          motif,
        })
      }
      if (coupePremier && !siteProuve(r) && !rechercheConclue) nePasConclure('lecture_coupee')
    }

    if (siteProuve(r)) {
      siteRetenu = r.site
      domaineRetenu = r.domaine || null
      siteRetenuDuMoteur = etapeSite === 'recherche_web'
      preuveRetenue = r.preuve.type
      derniereEtape = etapeSite
      // Le site prouvé est gardé, avec ce qu'on sait déjà de ses adresses
      // publiées, si la recherche ne conclut pas : la reprise ne repaie ni la
      // recherche web, ni un essai, ni la session SMTP qui les a refusées.
      siteMemorise = { site: r.site, etape: etapeSite, preuve: r.preuve.type }
      if (deductionMemorisee && (memeSiteQueLaMemoire || suspens?.site === r.site)) memoire.deduction = deductionMemorisee
      let publieesRefusees = Boolean(siteAuxPublieesRefusees && r.site === siteAuxPublieesRefusees)
      const portail = r.portail || portailDuSite || null
      // Sans ADRESSES_APRES_PORTAIL, un portail arrête la recherche d'adresse.
      const portailArrete = Boolean(portail) && !continuerApresPortail
      let trouvee = null
      let etape = etapeSite
      try {
        if (r.email && r.nature && !publieesRefusees && !refusees.has(String(r.email).toLowerCase())) {
          const email = String(r.email).toLowerCase()
          if (smtp && !preparation && NATURES_PUBLIEES.includes(r.nature)) {
            // e) Une adresse au domaine du site se vérifie avec les autres du
            // même domaine ; celle du groupe ou une boîte grand public, seule,
            // sur son propre domaine. En préparation, plus tard : au clic.
            const candidats = r.nature === 'publiee'
              ? [{ email, sourceUrl: r.sourceUrl }, ...autresPubliees(r)]
              : [{ email, sourceUrl: r.sourceUrl }]
            const controle = await controlerPubliees(candidats)
            if (controle.retenue) trouvee = avecAvis({ email, sourceUrl: r.sourceUrl }, r.nature, controle)
            else {
              publieesRefusees = true
              siteAuxPublieesRefusees = r.site
            }
          } else {
            trouvee = { email: r.email, sourceUrl: r.sourceUrl, nature: r.nature }
          }
        }
        if (!trouvee && !portailArrete && osmActif) {
          // e bis) Une boîte de fonction saisie sur la carte, au domaine prouvé.
          trouvee = await adresseDeLaCarte('domaine', r.domaine)
        }
        if (!trouvee && !portailArrete) {
          // f) Site prouvé sans adresse utilisable.
          const deduite = await deduireEtVerifier(r, tranche)
          if (deduite?.tentee) derniereEtape = 'deduction_smtp'
          if (deduite?.nonConcluant) nePasConclure(deduite.motif || 'deduction_non_conclue')
          if (deduite?.trouvee) {
            trouvee = deduite.trouvee
            etape = 'deduction_smtp'
          }
        }
      } catch (erreur) {
        if (erreur?.retryable === true) return lever(erreur)
        throw erreur
      }
      if (trouvee) {
        return retenir({ personName: null, roleLabel: null, ...trouvee, site: r.site, portail, preuveSite: r.preuve.type }, etape, { reservee: siteRetenuDuMoteur })
      }
      if (portailArrete) return retenirPortail(portail, r.site, etapeSite, r.preuve.type, siteRetenuDuMoteur)
      // ADRESSES_APRES_PORTAIL : la carte hors domaine et la recherche élargie
      // cherchent encore une boîte de fonction ; le portail reste la réponse
      // si elles ne trouvent rien.
      if (portail) portailDuSite = portail
    }
  }

  // e ter) Les boîtes de fonction de la carte hors du domaine prouvé (ou sans
  //    site prouvé) : gardées seulement si notre vérificateur les dit valides
  //    sur un serveur qui n'accepte pas tout. Gratuites, avant le moteur.
  if (osmActif) {
    try {
      const carte = await adresseDeLaCarte('ailleurs', domaineRetenu)
      if (carte) {
        return retenir(
          { personName: null, roleLabel: null, ...carte, site: siteRetenu, portail: portailDuSite, preuveSite: preuveRetenue },
          siteRetenuDuMoteur ? 'recherche_web' : 'site',
          { reservee: siteRetenuDuMoteur },
        )
      }
    } catch (erreur) {
      if (erreur?.retryable === true) return lever(erreur)
      throw erreur
    }
  }

  // g) Le dernier passage sans IA reproduit la recherche qu'une personne fait
  //    dans un moteur (« nom + email »). Les extraits et annuaires ne sont que
  //    des pistes : le registre doit rattacher l'adresse à l'entreprise (ou à
  //    une société sœur prouvée), puis SMTP doit la confirmer sans catch-all.
  //    Sautée pour un entrepreneur individuel (son nom est celui d'une
  //    personne), quand la nature juridique est inconnue (rien de conclu), et
  //    quand le vérificateur vient de se dire indisponible pour cette
  //    entreprise (elle ne pourrait rien confirmer). En préparation, elle ne
  //    se paie qu'une fois par entreprise.
  if (typeof rechercheElargie === 'function') {
    const physique = await personnePhysique()
    if (physique !== false) {
      await journal({ etape: 'recherche_web', fournisseur: 'recherche_elargie', trouvee: false, motif: physique ? 'personne_physique' : 'nature_inconnue' })
      if (physique === null) nePasConclure('nature_inconnue')
    } else if (preparation && memoire.elargie === 'non_conclue') {
      await journal({ etape: 'recherche_web', fournisseur: 'recherche_elargie', trouvee: false, motif: 'elargie_deja_payee' })
      nePasConclure('elargie_deja_payee')
    } else if (verificateurIndisponible) {
      await journal({ etape: 'recherche_web', fournisseur: 'recherche_elargie', trouvee: false, motif: 'verificateur_indisponible' })
      nePasConclure('verificateur_indisponible')
    } else if (await budgetEpuise()) {
      plafondAtteint = true
      await journal({ etape: 'plafond', fournisseur: 'recherche_elargie', trouvee: false })
    } else if (resteMs() < ELARGIE_MIN_MS) {
      // Plus le temps de chercher puis de confirmer : rien n'est payé. Si
      // c'était la dernière question ouverte, l'entreprise reprend bientôt,
      // directement à cette étape (la mémoire garde le reste) ; si une autre
      // reste ouverte (serveur muet…), le passage se termine sans conclure.
      await journal({ etape: 'recherche_web', fournisseur: 'recherche_elargie', trouvee: false, motif: 'temps_manquant' })
      // Un portail déjà lu est une réponse : rien à reprendre pour lui.
      if (!nonConcluant && !aReessayer && !plafondAtteint && !portailDuSite) return lever(erreurRetryable('temps_manquant'))
      nePasConclure('temps_manquant')
    } else {
      // En préparation, sa session SMTP est réservée AVANT de payer le
      // moteur : une limite déjà atteinte n'est pas découverte après coup.
      let reservee = false
      if (preparation && smtp) {
        const permis = await reserverSession()
        if (permis === 'cadence') return lever(enAttente(CADENCE_PREPARATION_S))
        if (permis !== 'ok') return lever(erreurRetryable('quota_preparation'))
        reservee = true
      }
      derniereEtape = 'recherche_web'
      await verifierEssai()
      // Le vérificateur de la cascade, à son rythme et sous l'échéance de
      // l'appelant (smtpBorne) : un tour trop lointain rend « en attente ».
      // Une session par domaine, notée au journal sans adresse.
      const verifier = async (domaine, adresses) => {
        if (estExclu(domaine)) return { exclu: true }
        if (!smtp) return { indisponible: true }
        const dejaReservee = reservee
        reservee = false
        const avis = await demanderAvis({ domaine, adresses }, { dejaReservee })
        const r = avis.reponse
        const motif = avis.quota || avis.enAttente ? 'en_attente' : avis.indisponible ? 'indisponible' : r.bloque === true ? 'bloque'
          : r.catchAll === true ? 'catch_all' : r.joignable !== true || r.catchAll !== false ? 'non_concluant'
            : adresses.some((a) => conclusionDe(r, a) === 'valide') ? 'valide' : 'aucune_valide'
        await journal({ etape: 'smtp', fournisseur: SMTP_FOURNISSEUR, trouvee: motif === 'valide', motif: `elargie:${motif}` })
        return avis.quota ? { enAttente: avis.quota } : avis
      }
      let elargie
      try {
        elargie = await rechercheElargie(entreprise, {
          siteDomaine: siteRetenu,
          personnePhysique: false,
          ...(ficheLue !== undefined ? { fiche: ficheLue } : {}),
          verifier,
          domainesExclus: [...exclus],
          // Une boîte nominative n'est gardée qu'avec l'accord écrit de
          // (DEDUCTION_PERSONNES), comme pour la déduction.
          personnes: smtp?.personnes === true,
          // En préparation : une seule session, déjà réservée, et l'échéance.
          ...(preparation ? { sessionsMax: 1 } : {}),
          ...(echeance !== null ? { echeance, horloge } : {}),
        })
      } catch {
        elargie = { conclu: false, raison: 'recherche_indisponible', appels: 0, fournisseur: null }
      }
      const appels = Number(elargie?.appels) || 0
      const fournisseur = elargie?.fournisseur || null
      if (appels > 0) {
        suivi.payee = true
        await noterEssaiUneFois()
      }
      await journal({
        etape: 'recherche_web',
        fournisseur,
        recherches_web: appels,
        cout_usd: Math.round(appels * (TARIFS_RECHERCHE_USD[fournisseur] || 0) * 100_000) / 100_000,
        trouvee: Boolean(elargie?.trouvee),
        motif: motifElargie(elargie),
      })
      // Payée sans rien trouver ni conclure : notée, pour qu'aucune
      // préparation ne la repaie demain.
      if (appels > 0 && !elargie?.trouvee?.email && elargie?.conclu === false) memoire.elargie = 'non_conclue'
      if (elargie?.enAttente) {
        const apres = Number(elargie.enAttente)
        return lever(erreurRetryable(apres > SMTP_ATTENTE_LONGUE_S ? 'quota_verificateur' : 'verification_en_attente', { retryAfterS: apres }))
      }
      if (elargie?.trouvee?.email) {
        const trouvee = elargie.trouvee
        return retenir({
          email: trouvee.email,
          // Sa provenance réelle : relevée sur le web à son domaine, ou boîte
          // de son groupe ; jamais « déduite ».
          nature: NATURE_DE_L_ELARGIE[trouvee.relation] || 'verifiee_web',
          motif: trouvee.motif,
          personName: trouvee.personName || null,
          roleLabel: trouvee.roleLabel || null,
          verifieLe: iso,
          controleLe: iso,
          avisSmtp: 'valide',
          sourceUrl: null,
          site: siteRetenu,
          portail: portailDuSite,
          preuveSite: preuveRetenue,
          // Tirée des extraits du moteur : elle ne sert que le compte qui a
          // payé la requête (038), quel que soit le site.
        }, 'recherche_web', { reservee: true })
      }
      if (elargie?.conclu === false) {
        // Panne passagère du moteur : on réessaiera. Refus durable (clé,
        // facturation) : l'étape manque, sans rien conclure ni bloquer les
        // autres réponses, comme pour la recherche de site.
        if (elargie?.raison === 'recherche_indisponible') aReessayer = true
        else nePasConclure(elargie?.raison || 'recherche_elargie_non_conclue')
      }
    }
  }

  // h) L'IA, gratuite d'abord, si l'appelant en a fourni une.
  let iaTentee = false
  let portailIa = null
  let indisponible = false
  for (const fournisseur of ia) {
    const etape = fournisseur.gratuit ? 'ia_gratuite' : 'ia_payante'
    if (fournisseur.gratuit && fournisseur.quotaJour
        && (await base.appelsGratuitsDuJour()) >= fournisseur.quotaJour) continue
    if (!fournisseur.gratuit && (await budgetEpuise())) {
      plafondAtteint = true
      await journal({ etape: 'plafond', fournisseur: fournisseur.fournisseur, trouvee: false })
      continue
    }
    // Le plafond d'essais est vérifié avant de payer quoi que ce soit ; l'essai
    // n'est compté qu'une fois que le fournisseur a vraiment répondu.
    await verifierEssai()
    let usage = { recherches: 0, jetonsEntree: 0, jetonsSortie: 0 }
    let trouvee = null
    try {
      trouvee = await trouverAdressePubliee(entreprise, {
        fournisseur: fournisseur.fournisseur,
        cle: fournisseur.cle,
        modele: fournisseur.modele,
        service,
        resoudreMx,
        fetchImplementation: fetchFiltre,
        surConsommation: (lu) => { usage = lu },
      })
    } catch (erreur) {
      // Quota gratuit épuisé ou panne passagère : on passe au suivant. Une
      // panne ne prouve rien sur l'entreprise, elle n'entre pas au cache négatif.
      if (erreur?.retryable || erreur?.indisponible) {
        indisponible = true
        console.error(`cascade-adresses fournisseur_indisponible:${fournisseur.fournisseur}:${erreur?.message || ''}`)
        continue
      }
      throw erreur
    }
    await noterEssaiUneFois()
    iaTentee = true
    derniereEtape = etape
    const recherchesGratuitesRestantes = fournisseur.gratuit ? 0 : await base.recherchesGratuitesRestantes(fournisseur)
    await journal({
      etape,
      fournisseur: `${fournisseur.fournisseur}:${fournisseur.modele}`,
      recherches_web: usage.recherches,
      jetons: usage.jetonsEntree + usage.jetonsSortie,
      cout_usd: coutEstime({ modele: fournisseur.modele, gratuit: fournisseur.gratuit, ...usage, recherchesGratuitesRestantes }),
      trouvee: Boolean(trouvee?.email),
    })
    if (trouvee?.email && !refusees.has(String(trouvee.email).toLowerCase()) && !nominative(trouvee.email, ficheLue)) {
      const natureLue = WEBMAILS.has(domaineDe(trouvee.email)) ? 'publiee_webmail' : 'publiee'
      let retenue = { ...trouvee, nature: natureLue }
      if (smtp && !preparation) {
        const controle = await controlerPubliees([{ email: String(trouvee.email).toLowerCase(), sourceUrl: trouvee.sourceUrl }])
        retenue = controle.retenue ? avecAvis(trouvee, natureLue, controle) : null
      }
      if (retenue) return retenir(retenue, etape)
    }
    portailIa = trouvee?.portail || null
    // Une recherche aboutie mais vaine est une réponse : la repayer chez un
    // autre fournisseur coûterait sans raison de trouver mieux. Les suivants
    // ne servent que si celui-ci est indisponible.
    break
  }

  // ADRESSES_APRES_PORTAIL : aucune boîte de fonction après le portail du
  // site prouvé. Il reste la réponse, comme sans le drapeau : gardé au cache,
  // ni reprise ni cache négatif.
  if (portailDuSite) {
    return retenirPortail(portailDuSite, siteRetenu, siteRetenuDuMoteur ? 'recherche_web' : 'site', preuveRetenue, siteRetenuDuMoteur)
  }
  // Aucun fournisseur n'a pu répondre : rien n'est conclu sur l'entreprise, qui
  // ne doit pas passer pour « sans adresse ».
  if ((aReessayer || indisponible) && !iaTentee && !plafondAtteint) {
    return lever(erreurRetryable('recherche_indisponible'))
  }
  if (plafondAtteint && !iaTentee) {
    // Rien n'est conclu : la recherche attendra le budget du lendemain.
    return lever(erreurRetryable('budget_du_jour_atteint'))
  }
  if (portailIa) return retenirPortail(portailIa, siteRetenu, derniereEtape, preuveRetenue, siteRetenuDuMoteur)
  // v1 : un échec n'est mis en cache que si l'IA a vraiment cherché. v2 : dès
  // que chaque étape possible a conclu ; une étape coupée (délai, panne,
  // vérificateur absent ou muet) laisse l'entreprise à réessayer.
  if (iaTentee || (version === 2 && !nonConcluant)) {
    // Premier passage coupé, mais recherche payée qui a conclu : une semaine.
    const jours = version === 2 && coupePremier && !siteRetenu && !iaTentee ? JOURS_CACHE_NEGATIF_RECHERCHE : JOURS_CACHE_NEGATIF
    // Un « rien » ne garde aucune sortie du moteur : commun, sauf s'il porte
    // un site tiré d'une de ses pistes (038).
    await ecrire(ligneCache({
      statut: 'introuvable',
      email: null,
      site: siteRetenu,
      portail_url: null,
      etape: derniereEtape,
      preuve_site: PREUVES.has(preuveRetenue) ? preuveRetenue : null,
      expire_le: plusJours(maintenant, jours),
    }), siteRetenuDuMoteur)
  } else {
    // Rien de conclu : ce qui a été payé ou conclu reste en mémoire un jour.
    await ecrireMemoire()
    if (typeof surNonConclu === 'function') {
      try {
        surNonConclu(motifNonConclu || 'non_conclu')
      } catch {
        // l'observateur ne change pas la réponse
      }
    }
  }
  return null
}
