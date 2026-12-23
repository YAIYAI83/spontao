// Trouver l'adresse d'une entreprise gardée, l'enregistrer et la faire payer,
// au clic « Garder » d'une carte préparée ou « Trouver le contact »
// (discover-contact). La logique vit ici et non dans la fonction : c'est ici
// que se décident le débit et le statut affiché, et ils doivent s'éprouver
// sans Supabase ni Deno.
//
// Toute la base passe par un objet injecté (`base`), comme le cache de la
// cascade : les tests n'ont besoin d'aucun Supabase, et ce module reste
// importable par Node et par Deno (ni `node:`, ni `Deno.*` ; le réseau et le
// DNS natif sont injectés).
//
// Règles tenues ici (décision produit, 23/09 et 01/10/2026) :
//   - on paie l'adresse TROUVÉE, jamais l'envoi, par la seule fonction SQL
//     enregistrer_adresse_trouvee, et seulement pour `verified` ou `published` ;
//   - une recherche vaine est gratuite ; une adresse déjà envoyable n'est pas
//     recherchée une seconde fois (ce serait la payer deux fois) ;
//   - une entreprise dont ce compte a déjà payé l'adresse dans un autre
//     dossier ne demande ni crédit, ni étape payante : le débit d'origine vaut
//     (031), même quand la formule est vide ;
//   - une attente du vérificateur SMTP n'écrit RIEN : ni contact, ni débit, ni
//     « sans adresse », ni portail ;
//   - une adresse publiée préparée en arrière-plan n'a vu aucun vérificateur
//     (cascade-adresses.mjs, mode préparation) : la lecture du cache l'y
//     soumet avant le débit ; refusée par le serveur de l'entreprise et rien
//     d'autre trouvé, c'est 'adresse_refusee', sans rien débiter (02/10) ;
//   - Hunter reste facultatif, éteint sans HUNTER_RECHERCHE=oui, et ne
//     déclasse jamais une adresse confirmée par notre vérificateur SMTP ; une
//     adresse tirée de sa base n'est payée que si notre vérificateur la
//     confirme (les CGV ne connaissent que l'adresse publiée et l'adresse
//     confirmée par le serveur de l'entreprise) ;
//   - aucune adresse électronique dans un journal : des codes seulement ;
//   - le cache des adresses est lu et écrit au nom du compte (baseSupabase,
//     cascade(userId)) : ce qu'un résultat de moteur payé par ce compte a fait
//     trouver lui reste réservé, le reste est commun (038, conditions de
//     Parallel ; cascade-adresses.mjs).
import {
  chercherAdresse,
  domaineExclu,
  domainesExclusDepuis,
  NATURES_VERIFIEES,
  provenanceDuContact,
} from './cascade-adresses.mjs'
import { ciblagePour } from './ciblage.mjs'
import { discoverCompanyEmails, SERVICES_PAR_CIBLAGE } from './contact-discovery.mjs'
import { verifyProfessionalEmail } from './contact-verification.mjs'
import { creerResolveurDns, resoudreMxDepuis } from './dns.mjs'
import { enregistrementDepuisLigne, OBJETS_PAR_SIREN_MAX } from './osm-local.mjs'
import { chercherAdresseElargie, rechercheElargieDemandee } from './recherche-elargie.mjs'
import { creerRechercheExtraits, creerRechercheWeb, FOURNISSEURS_RECHERCHE } from './recherche-web.mjs'
import { verifierParSmtp } from './verification-smtp.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ENVOYABLES = Object.freeze(['verified', 'published'])

// Une entreprise ne doit pas tenir une fonction plus de 100 s : la personne
// attend la réponse devant l'écran. Au-delà, mieux vaut rendre
// verification_en_attente (rien d'écrit, rien de débité) et laisser l'écran
// relancer après le délai annoncé.
export const DUREE_PAR_ENTREPRISE_MS = 100_000
// Temps qu'on laisse à une session SMTP pour commencer : le VPS coupe la
// sienne à 55 s, une session ordinaire dure quelques secondes. En deçà, on ne
// l'ouvre pas : une session coupée de notre côté est quand même comptée par
// le VPS (300 par jour pour tout le produit), sans que nous en lisions l'avis.
const SESSION_SMTP_MS = 40_000
const SMTP_DELAI_MAX_MS = 65_000
// Mêmes bornes que la cascade (cascade-adresses.mjs) : elle attend son tour
// 45 s au plus, et prend une attente annoncée de plus de 600 s pour un
// vérificateur absent.
const SMTP_ATTENTE_MAX_MS = 45_000
const SMTP_REPRISE_MAX_S = 600

// Refus posé à la cascade quand l'adresse est déjà payée ailleurs : elle
// s'arrête devant toute étape payante (recherche web, IA), sans rien dépenser
// ni compter d'essai. Ne sort jamais de trouverEtEnregistrer.
const ETAPE_PAYANTE_EVITEE = 'etape_payante_evitee'
// Ce qui arrête la cascade avant qu'elle ne paie : notre refus, ou le budget
// du jour, qu'on n'aurait de toute façon pas dépensé pour cette adresse.
const ARRETS_AVANT_PAIEMENT = new Set([ETAPE_PAYANTE_EVITEE, 'budget_du_jour_atteint'])

const MOTIF_JOURNAL = /^[a-z0-9_:]{1,60}$/
const ADRESSE_DANS_UN_TEXTE = /[^\s@<>"'()]+@[^\s@<>"'()]+/g

const un = (valeur) => (Array.isArray(valeur) ? valeur[0] : valeur) || null
const liste = (valeur) => (Array.isArray(valeur) ? valeur : valeur ? [valeur] : [])

/**
 * Ce qu'une erreur peut laisser dans un journal : son code s'il est court et
 * propre, sinon le message tronqué d'où toute adresse électronique est ôtée.
 */
export function codePourJournal(erreur) {
  const message = String(erreur?.message ?? erreur ?? '')
  if (MOTIF_JOURNAL.test(message)) return message
  return message.replace(ADRESSE_DANS_UN_TEXTE, '[adresse]').slice(0, 200) || 'erreur_inattendue'
}

// ——— Réglages de production (contrat C4) ———

const SOURCES_CONNUES = Object.freeze(['wikidata', 'osm', 'rdap'])
// Chacune doit aussi figurer dans PREUVES_DU_CACHE (cascade-adresses.mjs) et
// dans la contrainte du cache (migration 035) : sinon une adresse qu'elle a
// fait garder ne pourrait plus être retrouvée. Un test le vérifie.
export const PREUVES_CONNUES = Object.freeze(['siren_parent', 'rdap_afnic', 'wikidata', 'adresse_postale'])
const CLES_RECHERCHE = Object.freeze({ parallel: 'PARALLEL_API_KEY', staan: 'STAAN_API_KEY', perplexity: 'PERPLEXITY_API_KEY' })

const listeDe = (texte) => String(texte || '').split(',').map((mot) => mot.trim().toLowerCase()).filter(Boolean)

function fournisseursIa(env) {
  const fournisseurs = []
  const cleGemini = env('GEMINI_API_KEY')
  if (cleGemini && env('GEMINI_GRATUIT') === 'oui') {
    // L'offre gratuite ne permet la recherche Google qu'avec les modèles 2.5,
    // 500 requêtes par jour pour tout le projet : on garde une marge.
    fournisseurs.push({ fournisseur: 'gemini', cle: cleGemini, modele: 'gemini-2.5-flash-lite', gratuit: true, quotaJour: 480 })
  } else if (cleGemini) {
    fournisseurs.push({ fournisseur: 'gemini', cle: cleGemini, modele: env('GEMINI_MODEL') || 'gemini-3.1-flash-lite', gratuit: false })
  }
  const cleOpenAI = env('OPENAI_API_KEY')
  if (cleOpenAI) fournisseurs.push({ fournisseur: 'openai', cle: cleOpenAI, modele: env('OPENAI_MODEL') || 'gpt-5-nano', gratuit: false })
  return fournisseurs
}

function reglagesSmtp(env) {
  // Les trois ensemble : SMTP_VAUT_VERIFICATION=oui est l'accord écrit
  // qu'un « valide » du vérificateur vaut « vérifié ». Sans lui, aucune
  // session n'est ouverte et rien ne s'affiche comme vérifié.
  if (env('SMTP_VAUT_VERIFICATION') !== 'oui') return null
  const url = env('SMTP_VERIF_URL')
  const secret = env('SMTP_VERIF_SECRET')
  if (!url || !secret) return null
  let https = false
  try {
    https = new URL(url).protocol === 'https:'
  } catch {
    https = false
  }
  if (!https || secret.length < 32) {
    // Le nom du défaut seulement : ni l'URL, ni le secret.
    console.error('adresse-entreprise smtp_mal_configure')
    return null
  }
  return { url, secret }
}

/**
 * Lit les drapeaux de production (tous éteints par défaut) : `lire(nom)` rend
 * la variable d'environnement ou undefined. Pur, sans réseau.
 */
export function reglagesDepuisEnvironnement(lire) {
  const env = (nom) => String((typeof lire === 'function' ? lire(nom) : lire?.[nom]) ?? '').trim()

  // OpenStreetMap public interdit l'usage commercial : absent par défaut.
  const demandees = listeDe(env('ADRESSES_SOURCES'))
  const sourcesActives = demandees.length ? demandees : ['wikidata', 'rdap']
  const sources = Object.fromEntries(SOURCES_CONNUES.map((nom) => [nom, sourcesActives.includes(nom)]))

  // Seul le SIREN écrit sur le site prouve le site, sauf preuve plus faible
  // décidée une à une. preuveDuSite tient les trois premières pour vraies si
  // on ne dit rien (adresse_postale, elle, n'existe que sur un vrai) : elles
  // sont donc toutes écrites, à faux par défaut.
  const preuvesActives = listeDe(env('ADRESSES_PREUVES'))
  const preuves = Object.fromEntries(PREUVES_CONNUES.map((nom) => [nom, preuvesActives.includes(nom)]))

  const fournisseursRecherche = []
  for (const nom of listeDe(env('RECHERCHE_WEB_FOURNISSEURS'))) {
    if (!FOURNISSEURS_RECHERCHE.includes(nom) || fournisseursRecherche.some((f) => f.nom === nom)) continue
    const cle = env(CLES_RECHERCHE[nom])
    if (cle) fournisseursRecherche.push({ nom, cle })
  }

  // Domaines qui ont demandé, par courrier, à ne plus être lus ni interrogés
  // (page /robot) : ajoutés à la main, sans redéploiement.
  const domainesExclus = domainesExclusDepuis(env('ADRESSES_DOMAINES_EXCLUS'))

  const plafond = Number(env('IA_PLAFOND_USD_JOUR') || 1)
  const verifications = Number(env('MAX_CONTACT_VERIFICATIONS_PER_COMPANY') || 3)
  return {
    versionSite: env('ADRESSES_VERSION_SITE') === '2' ? 2 : 1,
    sources,
    // OpenStreetMap par extrait LOCAL (table osm_contacts, migration 040),
    // jamais l'Overpass public : décision du 09/10/2026, éteint par défaut.
    osm: env('ADRESSES_OSM') === 'oui',
    // Un portail de candidature lu sur le site prouvé n'arrête plus la
    // recherche d'une boîte de fonction (mesure du 14/11) : carte, pistes du
    // moteur relues, déduction et recherche élargie suivent ; l'adresse passe
    // avant le portail, gardé en plus. Éteint par défaut : coûte des appels.
    apresPortail: env('ADRESSES_APRES_PORTAIL') === 'oui',
    preuves,
    fournisseursRecherche,
    rechercheElargie: rechercheElargieDemandee(env('RECHERCHE_ELARGIE')),
    smtp: reglagesSmtp(env),
    personnes: env('DEDUCTION_PERSONNES') === 'oui',
    // Aucune IA par défaut : les conditions de « Grounding with Google Search »
    // interdisent « using Links to identify destination pages for crawling or
    // scraping », ce que fait adresses-publiees.mjs en relisant les pages
    // citées. Le code reste, éteint ; le drapeau couvre aussi OpenAI.
    ia: env('IA_RECHERCHE_GEMINI') === 'oui' ? fournisseursIa(env) : [],
    plafondUsdJour: Number.isFinite(plafond) && plafond >= 0 ? plafond : 1,
    domainesExclus,
    // Hunter seulement sur décision : sa clé seule ne suffit plus. L'allumer
    // demande d'ajouter, le même jour, le cas « adresse proposée par un
    // service tiers puis confirmée » aux CGV et Hunter aux destinataires de la
    // politique de confidentialité.
    hunterCle: env('HUNTER_RECHERCHE') === 'oui' ? env('EMAIL_VERIFICATION_API_KEY') : '',
    hunterVerifications: Number.isInteger(verifications) ? Math.min(Math.max(verifications, 1), 3) : 3,
  }
}

/**
 * Dépendances de trouverEtEnregistrer pour UNE entreprise : le résolveur DNS
 * garde sa mémoire le temps d'une recherche, pas d'un processus.
 * `natif` : (nom, type) → enregistrements, par ex. Deno.resolveDns.
 */
export function dependancesDepuisEnvironnement(lire, { fetchImplementation = fetch, natif = null } = {}) {
  const reglages = reglagesDepuisEnvironnement(lire)
  const resolveur = creerResolveurDns({ fetchImplementation, natif: typeof natif === 'function' ? natif : null })

  let smtp = null
  if (reglages.smtp) {
    const { url, secret } = reglages.smtp
    // Jamais de redirection suivie vers le vérificateur : le secret et les
    // adresses partiraient vers l'hôte désigné par la réponse.
    const sansRedirection = (cible, init = {}) => fetchImplementation(cible, { ...init, redirect: 'manual' })
    smtp = {
      verifier: (demande, options = {}) => verifierParSmtp(demande, {
        url,
        secret,
        fetchImplementation: sansRedirection,
        timeoutMs: Number.isFinite(options?.timeoutMs) ? options.timeoutMs : SMTP_DELAI_MAX_MS,
      }),
      personnes: reglages.personnes,
      attenteMaxMs: SMTP_ATTENTE_MAX_MS,
    }
  }

  const rechercheWeb = reglages.fournisseursRecherche.length
    ? creerRechercheWeb({ fournisseurs: reglages.fournisseursRecherche, fetchImplementation })
    : null

  const rechercheExtraits = reglages.rechercheElargie && reglages.fournisseursRecherche.length
    ? creerRechercheExtraits({ fournisseurs: reglages.fournisseursRecherche, fetchImplementation })
    : null
  // La recherche élargie ne peut produire une adresse que lorsque notre
  // serveur SMTP la confirme. Sans moteur, sans vérificateur ou sans le
  // drapeau explicite, l'étape n'existe tout simplement pas.
  const rechercheElargie = rechercheExtraits && smtp
    ? (entreprise, options = {}) => chercherAdresseElargie(entreprise, {
        rechercher: rechercheExtraits,
        resolveur,
        verifier: async (domaine, adresses) => {
          try {
            return { reponse: await smtp.verifier({ domaine, adresses }) }
          } catch (erreur) {
            const apres = Number(erreur?.retryAfterS)
            if ((erreur?.status === 429 || erreur?.retryable === true) && apres > 0) return { enAttente: apres }
            return { indisponible: true }
          }
        },
        fetchImplementation,
        fetchPages: fetchImplementation,
        domainesExclus: reglages.domainesExclus,
        // La boîte nominative d'un dirigeant, seulement avec l'accord écrit
        // DEDUCTION_PERSONNES ; la cascade le redit de son vérificateur.
        personnes: reglages.personnes,
        ...options,
      })
    : null

  return {
    cascade: {
      versionSite: reglages.versionSite,
      resolveur,
      resoudreMx: resoudreMxDepuis(resolveur),
      // Recette du 02/10 : 6 échecs sur 21 venaient du budget de pages (grands
      // sites, plusieurs domaines à écarter avant le bon). 30 s et 40 requêtes
      // restent sous l'échéance de la fonction : smtpBorne rend « en attente »
      // si le temps manque ensuite pour le vérificateur.
      optionsV2: { sources: reglages.sources, preuves: reglages.preuves, echeanceMs: 30_000, requetesMax: 40, pagesMax: 16 },
      rechercheWeb,
      rechercheElargie,
      smtp,
      domainesExclus: reglages.domainesExclus,
      osm: reglages.osm,
      apresPortail: reglages.apresPortail,
      ia: reglages.ia,
      plafondUsdJour: reglages.plafondUsdJour,
      fetchImplementation,
    },
    hunter: reglages.hunterCle ? { cle: reglages.hunterCle, limite: reglages.hunterVerifications } : null,
  }
}

// ——— Le vérificateur SMTP sous échéance ———

/**
 * Enveloppe le vérificateur pour qu'une entreprise tienne dans son échéance.
 * Quand il ne reste plus le temps d'une session, ou que le tour annoncé
 * tomberait trop tard, on rend un « occupé » au-delà de l'attente de la
 * cascade : elle lève alors verification_en_attente, sans rien mettre au
 * cache ni débiter, et l'entreprise sera reprise plus tard.
 */
export function smtpBorne(smtp, { echeance, maintenant = () => Date.now() } = {}) {
  if (!smtp || typeof smtp.verifier !== 'function' || !Number.isFinite(echeance)) return smtp
  const attenteMaxMs = Number.isFinite(smtp.attenteMaxMs) ? smtp.attenteMaxMs : SMTP_ATTENTE_MAX_MS
  const dormir = typeof smtp.attendre === 'function' ? smtp.attendre : (ms) => new Promise((resoudre) => setTimeout(resoudre, ms))
  let annonceS = 0
  let renonce = false
  const tourManque = () => Object.assign(new Error('smtp_indisponible'), {
    status: 429,
    retryable: true,
    raison: 'echeance',
    // Plus long que l'attente de la cascade (elle cède), jamais plus de 600 s
    // (elle croirait le vérificateur absent et conclurait sans lui).
    retryAfterS: Math.min(SMTP_REPRISE_MAX_S, Math.max(annonceS, Math.floor(attenteMaxMs / 1000) + 1)),
  })
  return {
    ...smtp,
    attenteMaxMs,
    attendre: async (ms) => {
      if (maintenant() + ms + SESSION_SMTP_MS > echeance) {
        renonce = true
        annonceS = Math.ceil(ms / 1000)
        return
      }
      await dormir(ms)
    },
    verifier: async (demande, options = {}) => {
      const reste = echeance - maintenant()
      if (renonce || reste < SESSION_SMTP_MS) throw tourManque()
      return smtp.verifier(demande, { ...options, timeoutMs: Math.min(SMTP_DELAI_MAX_MS, reste) })
    },
  }
}

const domaineDeLAdresse = (email) => String(email || '').slice(String(email || '').lastIndexOf('@') + 1).toLowerCase()

/**
 * Une adresse proposée par la base de Hunter n'est payée que si NOTRE
 * vérificateur la confirme : « valide » sur un serveur joignable qui n'accepte
 * pas tout et ne nous refuse pas. Une seule demande, sans attente : un tour
 * manqué, une panne ou un doute la laissent non confirmée (ni envoyable, ni
 * payée). Un domaine exclu n'est jamais interrogé.
 */
export async function confirmeeParNotreServeur(email, smtp, exclus = new Set()) {
  if (!smtp || typeof smtp.verifier !== 'function') return false
  const adresse = String(email || '').trim().toLowerCase()
  const domaine = domaineDeLAdresse(adresse)
  if (!adresse.includes('@') || !domaine || domaineExclu(domaine, exclus)) return false
  try {
    const avis = await smtp.verifier({ domaine, adresses: [adresse] })
    const conclusion = (Array.isArray(avis?.resultats) ? avis.resultats : [])
      .find((r) => String(r?.email || '').toLowerCase() === adresse)?.conclusion
    return conclusion === 'valide' && avis.catchAll === false && avis.joignable === true && avis.bloque !== true
  } catch {
    return false
  }
}

// La cascade ne met un échec au cache négatif que lorsqu'elle a conclu
// (cascade-adresses.mjs : pas de cache négatif quand une étape a été coupée).
// C'est ce qui distingue un vrai « rien » d'un « on ne sait pas encore ».
// Le journal dit aussi si notre vérificateur a déclaré une adresse publiée
// inexistante (au cache ou sur le site) : sans autre adresse ensuite, la
// personne doit l'apprendre, plutôt qu'un « rien trouvé » qui contredirait la
// carte « Adresse trouvée » qu'elle vient de garder.
function observerCascade(baseCascade) {
  const vu = { negatifEcrit: false, negatifLu: false, refusee: false }
  return {
    vu,
    base: {
      ...baseCascade,
      // La portée (commune ou réservée au compte, 038) passe telle quelle.
      ecrireCache: async (ligne, options) => {
        await baseCascade.ecrireCache(ligne, options)
        if (ligne?.statut === 'introuvable' && !ligne?.portail_url) vu.negatifEcrit = true
      },
      journaliser: async (ligne) => {
        await baseCascade.journaliser(ligne)
        if (ligne?.etape === 'cache_negatif') vu.negatifLu = true
        if ((ligne?.etape === 'cache' && ligne?.motif === 'refusee_smtp') || (ligne?.etape === 'smtp' && ligne?.motif === 'invalide')) {
          vu.refusee = true
        }
      },
    },
  }
}

// La cascade d'une adresse déjà payée : cache, site et vérificateur restent
// permis (gratuits pour nous), toute étape payante est refusée avant de
// partir. Rien à facturer pour elle, donc rien à dépenser.
function sansEtapePayante(baseCascade) {
  const refuser = async () => { throw new Error(ETAPE_PAYANTE_EVITEE) }
  return { ...baseCascade, peutEssayer: refuser, noterEssai: refuser }
}

// Le contact déjà payé dans un autre dossier, tel qu'il a été trouvé : son
// statut, son fournisseur et sa date d'origine, jamais rajeunis.
const ligneDuContactPaye = (searchCompanyId, contact) => ({
  search_company_id: searchCompanyId,
  email: String(contact.email).toLowerCase(),
  person_name: contact.person_name || null,
  role_label: contact.role_label || null,
  verification_status: contact.verification_status,
  verification_provider: contact.verification_provider || null,
  source_url: contact.source_url || null,
  verified_at: contact.verified_at || null,
})

/**
 * Cherche, enregistre et fait payer l'adresse d'une entreprise gardée.
 *
 * deps :
 *   base : { lireLien, adresseDejaPayee, droitDeRecherche, cascade(userId), ecrirePortail,
 *            marquerSansAdresse, enregistrerAdresseTrouvee, garderAdresseDouteuse } (baseSupabase)
 *   cascade : dépendances de chercherAdresse hors base et service (dependancesDepuisEnvironnement)
 *   hunter : null | { cle, limite = 3, verifier?, decouvrir? }
 *   echeance : instant (ms) au-delà duquel aucune session SMTP n'est ouverte
 *   chercher, maintenant : pour les tests
 *
 * Rend { statut } parmi :
 *   'deja_trouvee' (rien cherché, rien débité), 'trouvee' (débitée, sauf adresse
 *   déjà payée dans un autre dossier : `debite` faux, débit d'origine), 'portail',
 *   'sans_adresse' (conclu : vrai « rien », rangé ; sinon à reprendre, avec
 *   `raison` quand la cascade la donne : verificateur_absent, serveur_muet…),
 *   'douteuse' (adresse Hunter non confirmée par notre vérificateur, gardée
 *   pour mémoire, ni envoyable ni débitée), 'attente_smtp' (retryAfterS ; rien
 *   écrit, hormis le site prouvé gardé un jour par la cascade).
 * Lève : search_company_not_found, company_not_kept, insufficient_or_expired_credits,
 *   essais_epuises, recherche_indisponible, budget_du_jour_atteint, erreurs de base,
 *   adresse_refusee (notre vérificateur a déclaré l'adresse publiée inexistante et
 *   rien d'autre n'a été trouvé : rien débité ; `conclu` et `raison` comme pour
 *   'sans_adresse', l'entreprise rangée à part seulement si conclu).
 */
export async function trouverEtEnregistrer({ searchCompanyId, userId } = {}, deps = {}) {
  const {
    base,
    cascade = {},
    hunter = null,
    chercher = chercherAdresse,
    maintenant = () => Date.now(),
  } = deps
  if (!UUID.test(String(searchCompanyId || ''))) throw new TypeError('search_company_id_invalid')
  if (!userId) throw new TypeError('authorization_required')
  const echeance = Number.isFinite(deps.echeance) ? deps.echeance : maintenant() + DUREE_PAR_ENTREPRISE_MS

  const lien = await base.lireLien(searchCompanyId)
  const recherche = un(lien?.searches)
  // Le propriétaire est vérifié ici même quand la lecture passe par RLS : une
  // lecture au rôle serveur (baseSupabase sans `lecture`) voit tout.
  if (!lien || !recherche || recherche.user_id !== userId) throw new Error('search_company_not_found')
  if (lien.decision !== 'kept') throw new TypeError('company_not_kept')

  // Une adresse déjà envoyable n'est pas recherchée une seconde fois : ce
  // serait payer deux fois la même réponse.
  const dejaLa = liste(lien.contacts).find((contact) => ENVOYABLES.includes(contact?.verification_status))
  if (dejaLa) {
    return { statut: 'deja_trouvee', statutContact: dejaLa.verification_status, email: dejaLa.email, verifieLe: dejaLa.verified_at || null }
  }

  const entreprise = un(lien.companies)
  const nom = String(entreprise?.name || '')
  const siren = String(entreprise?.siren || '')
  // Le métier visé choisit le service à privilégier : on écrit au DSI pour un
  // poste d'administrateur systèmes, au directeur commercial pour un
  // commercial. Sans métier reconnu, seule la hiérarchie compte.
  const profil = un(recherche.candidate_profiles)
  const ciblage = ciblagePour({ metiers: profil?.target_roles || [], familles: profil?.job_families || [] })
  const service = ciblage ? SERVICES_PAR_CIBLAGE[ciblage.id] || null : null

  // Une entreprise se paie une fois par compte (031). Si ce compte a déjà payé
  // son adresse dans un autre dossier, le débit d'origine vaut : aucun crédit
  // n'est exigé. Contrôler le crédit d'abord refusait à une formule vide
  // l'adresse qu'elle avait déjà payée (« Plus d'adresse disponible »).
  const lue = await base.adresseDejaPayee(userId, searchCompanyId)
  const payeeAilleurs = lue?.email && ENVOYABLES.includes(lue.verification_status) ? lue : null
  // Sinon, on paie l'adresse trouvée (migration 019) : sans crédit en cours,
  // aucune recherche ne part, pour ne rien dépenser qu'on ne pourrait facturer.
  if (!payeeAilleurs) await base.droitDeRecherche(userId)
  // Rien ne sera facturé pour une adresse déjà payée : ni étape payante de la
  // cascade, ni Hunter (notre quota), quel que soit le crédit restant.
  const hunterActif = payeeAilleurs ? null : hunter

  let row = null
  let conclu = true
  let raison = null
  let portailVu = null
  let arreteeAvantPaiement = false
  let refusee = false
  // Un seul vérificateur borné pour la cascade et pour Hunter : la même
  // échéance, le même renoncement quand le temps manque.
  const smtp = smtpBorne(cascade.smtp || null, { echeance, maintenant })
  const exclus = new Set(domainesExclusDepuis(cascade.domainesExclus))

  // 1. L'adresse de l'entreprise : cache commun, site officiel lu par nous,
  //    recherche web, vérificateur SMTP, IA seulement si on en fournit une.
  if (/^\d{9}$/.test(siren)) {
    const baseCascade = base.cascade(userId)
    const observee = observerCascade(payeeAilleurs ? sansEtapePayante(baseCascade) : baseCascade)
    let trouvee = null
    try {
      trouvee = await chercher(
        {
          nom,
          ville: entreprise?.city || null,
          siren,
          codePostal: entreprise?.postal_code || null,
          adresse: entreprise?.address_line || null,
          ...(entreprise?.activity_label ? { nafLibelle: entreprise.activity_label } : {}),
        },
        {
          ...cascade,
          smtp,
          base: observee.base,
          service,
          serviceId: ciblage?.id || null,
          surNonConclu: (motif) => { raison = motif },
        },
      )
    } catch (erreur) {
      // Le vérificateur ne peut pas nous prendre à temps : rien n'est écrit,
      // rien n'est débité, l'entreprise reste à chercher.
      if (erreur?.message === 'verification_en_attente') {
        const apres = Number(erreur?.retryAfterS)
        return { statut: 'attente_smtp', retryAfterS: Number.isFinite(apres) && apres > 0 ? Math.ceil(apres) : 60 }
      }
      // Adresse déjà payée : la cascade s'est arrêtée devant une étape qu'on
      // ne paie pas pour la retrouver. La question reste ouverte faute d'avoir
      // payé, pas tranchée : c'est l'adresse déjà payée qu'on rattache.
      if (!(payeeAilleurs && ARRETS_AVANT_PAIEMENT.has(erreur?.message))) throw erreur
      arreteeAvantPaiement = true
    }
    refusee = observee.vu.refusee

    if (trouvee?.portail) {
      // Lien gardé dans tous les cas : avec une adresse, c'est une
      // information ; sans adresse, c'est la seule façon de postuler.
      portailVu = trouvee.portail
      await base.ecrirePortail(searchCompanyId, trouvee.portail)
      if (!trouvee.email) return { statut: 'portail', portail: trouvee.portail }
    }

    if (trouvee?.email) {
      const provenance = provenanceDuContact(trouvee)
      let statut = provenance.statut
      let fournisseur = provenance.fournisseur
      let verifieLe = provenance.verifieLe
      let rejetee = false
      // Une adresse confirmée par notre vérificateur ne repasse pas chez
      // Hunter : son « invalid » ou son doute ne la déclassent jamais.
      const confirmeeSmtp = NATURES_VERIFIEES.includes(trouvee.nature)
      // Le vérificateur de Hunter interroge lui aussi le serveur du domaine :
      // jamais pour un domaine qui a demandé l'exclusion.
      if (hunterActif?.cle && !confirmeeSmtp && !domaineExclu(domaineDeLAdresse(trouvee.email), exclus)) {
        // Hunter facultatif : « invalid » écarte l'adresse publiée, « valid »
        // la rend vérifiée ; un doute (accept_all, inconnu) la laisse publiée.
        try {
          const verification = await (hunterActif.verifier || verifyProfessionalEmail)(trouvee.email, hunterActif.cle)
          if (verification.status === 'invalid') rejetee = true
          else if (verification.status === 'verified') {
            statut = 'verified'
            fournisseur = `site-officiel+hunter:${verification.providerStatus}`
            verifieLe = verification.checkedAt
          }
        } catch (erreur) {
          if (!erreur?.mustForget) throw erreur
        }
      }
      if (!rejetee) {
        row = {
          search_company_id: searchCompanyId,
          email: trouvee.email,
          person_name: trouvee.personName || null,
          role_label: trouvee.roleLabel || null,
          verification_status: statut,
          verification_provider: fournisseur,
          source_url: trouvee.sourceUrl || null,
          verified_at: verifieLe || null,
        }
      }
    } else if (!trouvee && Number(cascade.versionSite) === 2) {
      // v2 : un « rien » n'est conclu que s'il est au cache négatif.
      conclu = observee.vu.negatifEcrit || observee.vu.negatifLu
    }
  }

  // 1 bis. Arrêtée avant de payer : l'adresse déjà payée dans l'autre dossier,
  //    rattachée à son débit d'origine par enregistrer_adresse_trouvee.
  if (!row && arreteeAvantPaiement) row = ligneDuContactPaye(searchCompanyId, payeeAilleurs)

  // 2. Sinon, la base de Hunter, si sa clé est là. Inchangé.
  if (!row && hunterActif?.cle) {
    const decouverte = await (hunterActif.decouvrir || discoverCompanyEmails)(nom, hunterActif.cle, { service })
    const verifier = hunterActif.verifier || verifyProfessionalEmail
    const limite = Number.isInteger(hunterActif.limite) ? Math.min(Math.max(hunterActif.limite, 1), 3) : 3
    let retenu = null
    let verification = null
    const candidats = liste(decouverte?.contacts).filter((candidat) => !domaineExclu(domaineDeLAdresse(candidat?.email), exclus))
    for (const candidat of candidats.slice(0, limite)) {
      try {
        const resultat = await verifier(candidat.email, hunterActif.cle)
        retenu = candidat
        verification = resultat
        if (resultat.status === 'verified') break
      } catch (erreur) {
        if (erreur?.mustForget) continue
        throw erreur
      }
    }
    if (retenu && verification) {
      // Ni publiée par l'entreprise, ni déduite par nous : seul notre
      // vérificateur peut la rendre payable. Sans son « valide », elle reste
      // douteuse, même jugée « valid » par Hunter.
      const confirmee = verification.status !== 'invalid'
        && await confirmeeParNotreServeur(retenu.email, smtp, exclus)
      row = {
        search_company_id: searchCompanyId,
        email: String(retenu.email).toLowerCase(),
        person_name: [retenu.firstName, retenu.lastName].filter(Boolean).join(' ') || null,
        role_label: retenu.position || retenu.department || null,
        verification_status: confirmee ? 'verified' : verification.status === 'verified' ? 'unverified' : verification.status,
        verification_provider: confirmee ? 'hunter+smtp-spontao:valid' : `hunter:${verification.providerStatus}`,
        source_url: verification.sources?.[0] || retenu.sources?.[0] || null,
        verified_at: confirmee ? new Date(maintenant()).toISOString() : null,
      }
    }
  }

  // Adresse publiée écartée par Hunter, mais un portail : c'est la façon de
  // postuler, pas une entreprise « sans adresse ».
  if (!row && portailVu) return { statut: 'portail', portail: portailVu }

  // Rien trouvé : rien n'est débité. Un vrai « rien » range l'entreprise à
  // part ; un « rien » non conclu (délai, vérificateur absent) la laisse à
  // chercher : son bouton reste proposé.
  if (!row) {
    if (conclu) await base.marquerSansAdresse(searchCompanyId, new Date(maintenant()).toISOString())
    // Levée plutôt que rendue : discover-contact la renvoie telle quelle
    // (publicError), et un statut inconnu de son switch partirait en succès.
    if (refusee) throw Object.assign(new Error('adresse_refusee'), { conclu, ...(!conclu && raison ? { raison } : {}) })
    return { statut: 'sans_adresse', conclu, ...(!conclu && raison ? { raison } : {}) }
  }

  if (ENVOYABLES.includes(row.verification_status)) {
    // L'écriture du contact et le débit du crédit, ensemble ou pas du tout.
    // Adresse déjà payée ailleurs : la fonction prend la branche deja_payee
    // de 031 et ne consomme aucun crédit.
    await base.enregistrerAdresseTrouvee({
      userId,
      searchCompanyId,
      email: row.email,
      personName: row.person_name,
      roleLabel: row.role_label,
      statut: row.verification_status,
      fournisseur: row.verification_provider,
      sourceUrl: row.source_url,
      verifieLe: row.verified_at,
    })
    return {
      statut: 'trouvee',
      statutContact: row.verification_status,
      email: row.email,
      verifieLe: row.verified_at,
      fournisseur: row.verification_provider,
      portail: portailVu,
      debite: !payeeAilleurs,
    }
  }

  // Une adresse douteuse (Hunter) est gardée pour mémoire, jamais envoyée,
  // jamais facturée, et n'écrase jamais une adresse déjà envoyable.
  await base.garderAdresseDouteuse(row)
  return {
    statut: 'douteuse',
    statutContact: row.verification_status,
    email: row.email,
    verifieLe: row.verified_at,
    fournisseur: row.verification_provider,
    portail: portailVu,
    debite: false,
  }
}

// ——— La base Supabase ———

function debutDuJour() {
  const maintenant = new Date()
  return new Date(Date.UTC(maintenant.getUTCFullYear(), maintenant.getUTCMonth(), maintenant.getUTCDate())).toISOString()
}

function debutDuMois() {
  const maintenant = new Date()
  return new Date(Date.UTC(maintenant.getUTCFullYear(), maintenant.getUTCMonth(), 1)).toISOString()
}

/**
 * La base de trouverEtEnregistrer sur un client Supabase au rôle serveur.
 * `lecture` : client qui lit le lien. discover-contact passe celui de la
 * personne, pour que RLS s'applique en plus du contrôle du propriétaire.
 */
export function baseSupabase(serviceClient, { lecture = serviceClient } = {}) {
  const verifier = ({ error }) => { if (error) throw error }
  return {
    async lireLien(searchCompanyId) {
      const { data, error } = await lecture
        .from('search_companies')
        .select('id,decision,companies(name,city,siren,postal_code,address_line,activity_label),contacts(email,verification_status,verified_at),searches(user_id,candidate_profiles(target_roles,job_families))')
        .eq('id', searchCompanyId)
        .maybeSingle()
      if (error) throw new Error('search_company_not_found')
      return data
    },
    // Au rôle serveur : l'adresse payée vit dans un AUTRE dossier, et la même
    // définition sert au débit (enregistrer_adresse_trouvee). La fonction ne
    // rend rien si l'un des deux dossiers n'est pas à ce compte.
    async adresseDejaPayee(userId, searchCompanyId) {
      const { data, error } = await serviceClient.rpc('adresse_deja_payee', {
        _user: userId,
        _search_company_id: searchCompanyId,
      })
      if (error) throw new Error(error.message)
      return un(data)
    },
    async droitDeRecherche(userId) {
      const { error } = await serviceClient.rpc('droit_de_recherche', { _user: userId })
      if (error) throw new Error(error.message)
    },
    // Accès de la cascade à son cache, à son journal et au compteur d'essais.
    cascade(userId) {
      return {
        // Plafond vérifié avant toute étape payante, essai compté une fois
        // qu'elle a répondu.
        peutEssayer: async () => {
          const { error } = await serviceClient.rpc('peut_essayer', { _user: userId })
          if (error) throw new Error(error.message)
        },
        noterEssai: async () => {
          const { error } = await serviceClient.rpc('noter_essai', { _user: userId })
          if (error) throw new Error(error.message)
        },
        // Le cache commun et la part réservée à CE compte (038) : une ligne
        // tirée d'un résultat de moteur payé par un autre compte n'est jamais
        // lue ici. La cascade choisit entre les deux (ligneVisible). Un
        // identifiant illisible ne lit que la part commune ; il n'entre jamais
        // dans le filtre.
        lireCache: async (siren) => {
          const requete = serviceClient.from('adresses_entreprises').select('*').eq('siren', siren)
          const { data, error } = await (UUID.test(String(userId || ''))
            ? requete.or(`reserve_au_compte.is.null,reserve_au_compte.eq.${userId}`)
            : requete.is('reserve_au_compte', null))
          if (error) throw error
          return Array.isArray(data) ? data : []
        },
        // reservee : la ligne porte ce qu'un résultat de moteur payé par ce
        // compte a fait trouver ; elle n'est écrite que pour lui. Sans compte
        // lisible, rien n'est écrit plutôt que de la rendre commune.
        ecrireCache: async (ligne, { reservee = false } = {}) => {
          if (reservee === true && !UUID.test(String(userId || ''))) throw new Error('cache_reserve_sans_compte')
          // La portée ne vient que d'ici ; l'identifiant (038) est celui de la base.
          const { reserve_au_compte: _portee, id: _id, ...champs } = ligne || {}
          verifier(await serviceClient.from('adresses_entreprises').upsert(
            { ...champs, reserve_au_compte: reservee === true ? userId : null },
            { onConflict: 'siren,reserve_au_compte' },
          ))
        },
        // Les objets OpenStreetMap qui portent ce SIREN (040), relus et
        // contrôlés ligne à ligne ; lue seulement avec ADRESSES_OSM=oui.
        lireOsm: async (siren) => {
          if (!/^\d{9}$/.test(String(siren || ''))) return []
          const { data, error } = await serviceClient.from('osm_contacts').select('*').eq('siren', siren).limit(OBJETS_PAR_SIREN_MAX)
          if (error) throw error
          return (Array.isArray(data) ? data : []).map(enregistrementDepuisLigne).filter(Boolean)
        },
        journaliser: async (ligne) =>
          verifier(await serviceClient.from('recherches_adresses').insert(ligne)),
        depenseDuJour: async () => {
          const { data, error } = await serviceClient.from('recherches_adresses')
            .select('cout_usd').gte('cree_le', debutDuJour()).gt('cout_usd', 0).limit(10000)
          if (error) throw error
          return (data || []).reduce((total, ligne) => total + Number(ligne.cout_usd), 0)
        },
        appelsGratuitsDuJour: async () => {
          const { count, error } = await serviceClient.from('recherches_adresses')
            .select('id', { count: 'exact', head: true }).eq('etape', 'ia_gratuite').gte('cree_le', debutDuJour())
          if (error) throw error
          return count || 0
        },
        // Gemini payant offre 5 000 recherches par mois au projet ; OpenAI aucune.
        recherchesGratuitesRestantes: async (fournisseur) => {
          if (fournisseur?.fournisseur !== 'gemini') return 0
          const { data, error } = await serviceClient.from('recherches_adresses')
            .select('recherches_web').eq('etape', 'ia_payante').like('fournisseur', 'gemini:%')
            .gte('cree_le', debutDuMois()).limit(10000)
          if (error) throw error
          const utilisees = (data || []).reduce((total, ligne) => total + ligne.recherches_web, 0)
          return Math.max(0, 5000 - utilisees)
        },
      }
    },
    async ecrirePortail(searchCompanyId, portail) {
      verifier(await serviceClient.from('search_companies').update({ portail_url: portail }).eq('id', searchCompanyId))
    },
    async marquerSansAdresse(searchCompanyId, iso) {
      // Rangement de l'écran seulement : son échec ne doit pas changer la
      // réponse (rien trouvé, rien débité).
      const { error } = await serviceClient.from('search_companies').update({ sans_adresse_le: iso }).eq('id', searchCompanyId)
      if (error) console.error('adresse-entreprise sans_adresse_non_ecrit', codePourJournal(error))
    },
    async enregistrerAdresseTrouvee(p) {
      const { error } = await serviceClient.rpc('enregistrer_adresse_trouvee', {
        _user: p.userId,
        _search_company_id: p.searchCompanyId,
        _email: p.email,
        _person_name: p.personName ?? null,
        _role_label: p.roleLabel ?? null,
        _statut: p.statut,
        _fournisseur: p.fournisseur ?? null,
        _source_url: p.sourceUrl ?? null,
        _verifie_le: p.verifieLe ?? null,
      })
      if (error) throw new Error(error.message)
    },
    async garderAdresseDouteuse(row) {
      // Une autre recherche peut avoir trouvé une adresse envoyable entre la
      // lecture initiale et cette écriture : ne jamais l'écraser avec un
      // résultat tardif non vérifié.
      const { error: saveError } = await serviceClient
        .from('contacts')
        .upsert(row, { onConflict: 'search_company_id', ignoreDuplicates: true })
      if (saveError) throw saveError
    },
  }
}
