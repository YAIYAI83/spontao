// Recherche web : des pistes vers le site officiel, jamais une preuve.
//
// Quand la v2 n'a prouvé aucun site (ni nom deviné, ni Wikidata), un moteur de
// recherche donne les adresses de pages qui parlent de l'entreprise. Ces
// adresses ne servent qu'à proposer des domaines à chercherSurLeSiteV2 : le
// site doit ensuite porter le SIREN (ou une preuve admise par preuve-site.mjs),
// relu par notre robot. Rien de ce que rend le fournisseur n'est conservé
// (conditions des fournisseurs) : seulement ce que notre robot a prouvé.
//
// Fournisseurs, dans l'ordre donné par l'appelant, documentation relue le
// 01/10/2026 :
// — parallel : POST https://api.parallel.ai/v1/search, en-tête x-api-key,
//   { objective, search_queries[], mode: 'fast'|'turbo', advanced_settings:
//   { max_results, location, source_policy: { exclude_domains } } } →
//   { search_id, results: [{ url, title, publish_date, excerpts }] }.
//   https://docs.parallel.ai/api-reference/search-api/search ; 1 $ les 1 000
//   appels en fast ou turbo (https://docs.parallel.ai/getting-started/pricing).
// — staan (moteur de Qwant, hébergé en Europe) : POST
//   https://api.staan.ai/v2/search/web, Authorization: Bearer, { q, market:
//   'fr-fr', exclude_domains (10 au plus) } → { web: { results: [{ url, title,
//   snippet }] } }. Une seule requête par appel : les formulations partent une
//   à une, et l'on s'arrête dès qu'une piste reste après filtrage.
//   https://docs.staan.ai/docs/web-search ; 1 000 requêtes offertes par mois,
//   puis 2 € les 1 000.
// — perplexity : POST https://api.perplexity.ai/search, Authorization: Bearer,
//   { query: [jusqu'à 5], search_type: 'fast', country: 'FR', max_results } →
//   { id, results: [{ title, url, snippet, date }] } (liste plate, ou une liste
//   par requête : les deux sont lues). Plusieurs requêtes dans un appel sont
//   facturées une fois ; fast : 1 $ les 1 000.
//   https://docs.perplexity.ai/api-reference/search-post et
//   https://docs.perplexity.ai/guides/search-quickstart
//
// La clé ne part que dans un en-tête, la requête que dans le corps : aucune
// URL ne porte ni l'une ni l'autre, et aucune redirection n'est suivie (un
// en-tête x-api-key suivrait la redirection vers un autre hôte). Rien n'est
// écrit dans un journal ici.
import { domaineEnregistrable } from './dns.mjs'

export const FOURNISSEURS_RECHERCHE = Object.freeze(['parallel', 'staan', 'perplexity'])

// Dollars par requête facturée, prix plein relevé le 01/10/2026 (quotas
// offerts non déduits : c'est le coût réel au-delà). Staan facture en euros :
// 2 € les 1 000, comptés 2,2 $.
export const TARIFS_RECHERCHE_USD = Object.freeze({ parallel: 0.001, staan: 0.0022, perplexity: 0.001 })

export const PISTES_MAX = 10
const FORMULATIONS_MAX = 3
const NOM_MAX = 120

// Annuaires, agrégateurs, réseaux sociaux, emploi, presse et moteurs : jamais
// le site d'une entreprise. Domaine enregistrable exact (et ses sous-domaines).
export const DOMAINES_EXCLUS = Object.freeze([
  'societe.com', 'pappers.fr', 'verif.com', 'manageo.fr', 'pagesjaunes.fr', 'infogreffe.fr', 'infogreffe.com',
  'societeinfo.com', 'corporama.com', 'kompass.com', 'infonet.fr', 'score3.fr', 'b-reputation.com',
  'ellisphere.com', 'bilansgratuits.fr', 'societe.ninja', 'entreprise.pro', 'annuaire-mairie.fr', 'sirene.fr',
  'insee.fr', 'inpi.fr', 'bodacc.fr', 'gouv.fr', '118712.fr', '118000.fr', 'hoodspot.fr', 'trustpilot.com',
  'linkedin.com', 'facebook.com', 'instagram.com', 'twitter.com', 'x.com', 'tiktok.com', 'youtube.com',
  'pinterest.com', 'welcometothejungle.com', 'hellowork.com', 'francetravail.fr', 'pole-emploi.fr',
  'jobteaser.com', 'apec.fr', 'cadremploi.fr', 'meteojob.com', 'jobijoba.com', 'optioncarriere.com',
  'regionsjob.com', 'leboncoin.fr', 'wikipedia.org', 'wikidata.org', 'mappy.com', 'apple.com', 'bing.com',
  'qwant.com', 'duckduckgo.com', 'yahoo.com', 'lefigaro.fr', 'bfmtv.com', 'ouest-france.fr', 'leparisien.fr',
  'lemonde.fr',
])
// Les mêmes sous toutes les extensions (indeed.fr, indeed.com, google.fr…).
export const NOMS_EXCLUS = Object.freeze([
  'indeed', 'glassdoor', 'google', 'yelp', 'tripadvisor', 'cylex', 'monster', 'stepstone', 'kompass', 'pappers',
  'societe', 'wikipedia', 'facebook', 'linkedin',
])
// Ceux qu'on demande au fournisseur d'écarter lui-même : autant de résultats
// gardés pour de vrais sites. Staan en accepte dix.
const EXCLUS_STAAN = Object.freeze([
  'societe.com', 'pappers.fr', 'pagesjaunes.fr', 'verif.com', 'manageo.fr', 'infogreffe.fr', 'linkedin.com',
  'facebook.com', 'annuaire-entreprises.data.gouv.fr', 'indeed.com',
])

const SET_DOMAINES = new Set(DOMAINES_EXCLUS)
const SET_NOMS = new Set(NOMS_EXCLUS)

function sous(nom, racine) {
  return nom === racine || nom.endsWith(`.${racine}`)
}

/** L'URL peut-elle mener au site d'une entreprise ? http(s), un nom, ni annuaire ni réseau social. */
export function urlRetenue(valeur) {
  let url
  try {
    url = new URL(String(valeur || '').trim())
  } catch {
    return false
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
  if (url.username || url.password) return false
  const hote = url.hostname.toLowerCase().replace(/\.$/, '')
  if (!hote.includes('.') || /^[\d.]+$/.test(hote) || hote.startsWith('[')) return false
  const domaine = domaineEnregistrable(hote)
  if (!domaine) return false
  if ([...SET_DOMAINES].some((exclu) => sous(hote, exclu))) return false
  return !SET_NOMS.has(domaine.split('.')[0])
}

/** URL gardées, une par domaine enregistrable, dans l'ordre reçu, dix au plus. */
export function filtrerPistes(urls, max = PISTES_MAX) {
  const vus = new Set()
  const pistes = []
  for (const brute of Array.isArray(urls) ? urls : []) {
    const valeur = typeof brute === 'string' ? brute : brute?.url
    if (!urlRetenue(valeur)) continue
    const url = new URL(String(valeur).trim())
    url.hash = ''
    const domaine = domaineEnregistrable(url.hostname)
    if (vus.has(domaine)) continue
    vus.add(domaine)
    pistes.push({ url: url.href })
    if (pistes.length >= max) break
  }
  return pistes
}

function nomCherchable(nom) {
  // Le sigle entre parenthèses (« ARVAND THILOR SAS (AT SAS) ») brouille la
  // recherche plus qu'il ne l'aide.
  return String(nom || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NOM_MAX)
}

/** Les formulations envoyées : « nom ville », « nom mentions légales », « siren ». */
export function formulations(requete = {}) {
  const nom = nomCherchable(requete.nom)
  const ville = String(requete.ville || '').replace(/\s+/g, ' ').trim().slice(0, 60)
  const siren = String(requete.siren || '').replace(/\s+/g, '')
  const liste = []
  if (nom) liste.push(ville ? `${nom} ${ville}` : nom)
  if (nom) liste.push(`${nom} mentions légales`)
  if (/^\d{9}$/.test(siren)) liste.push(siren)
  return [...new Set(liste)].slice(0, FORMULATIONS_MAX)
}

// ——— Fournisseurs ———

function objectif(requete) {
  const nom = nomCherchable(requete.nom)
  const lieu = requete.ville ? ` à ${String(requete.ville).trim()}` : ''
  return `Trouver le site web officiel de l'entreprise française ${nom}${lieu} (SIREN ${requete.siren}), pas un annuaire.`
}

const FOURNISSEURS = {
  parallel: {
    // Une seule requête porte toutes les formulations.
    requetes: (requete, { modeParallel }) => [{
      url: 'https://api.parallel.ai/v1/search',
      entetes: (cle) => ({ 'x-api-key': cle }),
      corps: {
        objective: objectif(requete),
        search_queries: formulations(requete),
        mode: modeParallel,
        advanced_settings: {
          max_results: PISTES_MAX,
          location: 'fr',
          source_policy: { exclude_domains: [...DOMAINES_EXCLUS] },
        },
      },
    }],
    lire: (json) => (Array.isArray(json?.results) ? json.results : []),
  },
  staan: {
    requetes: (requete) => formulations(requete).map((q) => ({
      url: 'https://api.staan.ai/v2/search/web',
      entetes: (cle) => ({ Authorization: `Bearer ${cle}` }),
      corps: { q: q.slice(0, 400), market: 'fr-fr', exclude_domains: [...EXCLUS_STAAN] },
    })),
    lire: (json) => (Array.isArray(json?.web?.results) ? json.web.results : []),
    // Une requête par formulation : la suivante ne part que si les
    // précédentes n'ont rien laissé après filtrage.
    sequentiel: true,
  },
  perplexity: {
    requetes: (requete) => [{
      url: 'https://api.perplexity.ai/search',
      entetes: (cle) => ({ Authorization: `Bearer ${cle}` }),
      corps: { query: formulations(requete), search_type: 'fast', country: 'FR', max_results: PISTES_MAX },
    }],
    // Liste plate, ou une liste par requête du tableau : les deux sont lues.
    lire: (json) => (Array.isArray(json?.results) ? json.results.flat(1) : []),
  },
}

// Fournisseurs refusés (clé, facturation, droits) le temps du processus :
// inutile de leur reposer la question à chaque entreprise. La clé n'y est
// gardée qu'en mémoire, jamais écrite.
const REFUS_DU_PROCESSUS = new Set()

function erreurDeFournisseur(cause, details = {}) {
  return Object.assign(new Error(cause), details)
}

// Délai d'un appel : celui de la fabrique, ou moins quand l'appelant a une
// échéance (préparation : le temps qui reste avant la session SMTP qui devra
// confirmer le résultat). Jamais plus long que celui de la fabrique.
function delaiDeLAppel(timeoutMs, options) {
  const demande = Number(options?.timeoutMs)
  return Number.isFinite(demande) && demande > 0 ? Math.max(500, Math.min(timeoutMs, demande)) : timeoutMs
}

async function appeler(demande, { cle, fetchImplementation, timeoutMs }) {
  const controle = new AbortController()
  const minuterie = setTimeout(() => controle.abort(), timeoutMs)
  let reponse
  try {
    reponse = await fetchImplementation(demande.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...demande.entetes(cle) },
      body: JSON.stringify(demande.corps),
      // Jamais suivie : la clé partirait vers l'hôte désigné par la réponse.
      redirect: 'manual',
      signal: controle.signal,
    })
  } catch {
    throw erreurDeFournisseur('reseau', { retryable: true })
  } finally {
    clearTimeout(minuterie)
  }
  const statut = Number(reponse?.status) || 0
  if (statut === 401 || statut === 402 || statut === 403) throw erreurDeFournisseur(`http_${statut}`, { refus: true })
  if (statut === 408 || statut === 429 || statut >= 500) throw erreurDeFournisseur(`http_${statut}`, { retryable: true })
  if (!reponse.ok) throw erreurDeFournisseur(`http_${statut || 'inconnu'}`)
  try {
    return await reponse.json()
  } catch {
    throw erreurDeFournisseur('reponse_illisible', { retryable: true })
  }
}

/**
 * Fabrique la recherche : async (requete, { surConsommation }?) → [{ url }].
 *
 * fournisseurs : [{ nom: 'parallel'|'staan'|'perplexity', cle }] dans l'ordre
 * d'essai. requete : { nom, ville, codePostal, siren, nafLibelle? }. Rend dix
 * URL au plus, une par domaine, annuaires et réseaux écartés. Un fournisseur en
 * panne passagère (429, 5xx, délai) cède la place au suivant ; un refus
 * (401/402/403) l'écarte pour la durée du processus. Une réponse vide est une
 * réponse : le suivant n'est pas payé pour la même question. Si aucun ne
 * répond : Error('recherche_web_indisponible'), retryable, `definitif` quand
 * plus aucun fournisseur n'est utilisable, `causes` [{ fournisseur, cause }].
 * options.timeoutMs raccourcit le délai de chaque requête (jamais au-delà de
 * celui de la fabrique). surConsommation({ fournisseur, appels, essais }) reçoit les requêtes
 * facturées (réponses reçues) et tentées, pour le journal des coûts.
 */
export function creerRechercheWeb({
  fournisseurs = [],
  fetchImplementation = fetch,
  timeoutMs = 8000,
  modeParallel = 'fast',
  surConsommation = null,
  refus = REFUS_DU_PROCESSUS,
} = {}) {
  const liste = (Array.isArray(fournisseurs) ? fournisseurs : [])
    .filter((f) => FOURNISSEURS[f?.nom] && typeof f.cle === 'string' && f.cle.trim())
    .map((f) => ({ nom: f.nom, cle: f.cle.trim() }))
  const mode = modeParallel === 'turbo' ? 'turbo' : 'fast'
  const cleDeRefus = (f) => `${f.nom}\u0000${f.cle}`

  return async function rechercherSite(requete = {}, options = {}) {
    const rapporter = (usage) => {
      for (const rappel of [surConsommation, options?.surConsommation]) {
        if (typeof rappel !== 'function') continue
        try {
          rappel(usage)
        } catch {
          // un compteur en panne n'arrête pas la recherche
        }
      }
    }
    if (!/^\d{9}$/.test(String(requete?.siren || '')) || !nomCherchable(requete?.nom)) {
      throw new TypeError('requete_invalide')
    }
    const causes = []
    let essais = 0
    for (const fournisseur of liste) {
      if (refus.has(cleDeRefus(fournisseur))) {
        causes.push({ fournisseur: fournisseur.nom, cause: 'refuse' })
        continue
      }
      const definition = FOURNISSEURS[fournisseur.nom]
      const demandes = definition.requetes(requete, { modeParallel: mode })
      const urls = []
      let appels = 0
      let echec = null
      for (const demande of demandes) {
        essais += 1
        try {
          const json = await appeler(demande, { cle: fournisseur.cle, fetchImplementation, timeoutMs: delaiDeLAppel(timeoutMs, options) })
          appels += 1
          urls.push(...definition.lire(json).map((resultat) => resultat?.url))
        } catch (erreur) {
          echec = erreur
          if (erreur?.refus) refus.add(cleDeRefus(fournisseur))
          break
        }
        if (definition.sequentiel && filtrerPistes(urls).length) break
      }
      // Une requête au moins a répondu : c'est la réponse, même partielle.
      if (appels > 0) {
        rapporter({ fournisseur: fournisseur.nom, appels, essais })
        return filtrerPistes(urls)
      }
      causes.push({ fournisseur: fournisseur.nom, cause: echec?.message || 'erreur' })
    }
    rapporter({ fournisseur: null, appels: 0, essais })
    const erreur = new Error('recherche_web_indisponible')
    erreur.retryable = true
    erreur.definitif = liste.length === 0 || liste.every((f) => refus.has(cleDeRefus(f)))
    erreur.causes = causes
    throw erreur
  }
}

// ——— Extraits, pour la recherche élargie ———
//
// recherche-elargie.mjs cherche l'adresse là où une personne la trouve sur
// Google : dans les annuaires et les pages qui citent l'entreprise. Il lui
// faut le texte des résultats (extraits), pas seulement leurs URL, et les
// annuaires ne sont plus écartés. Une seule source est toujours refusée :
// les copies d'archives (web.archive.org et consorts), qui montrent un site
// tel qu'il était, jamais tel qu'il est.

export const SOURCES_JAMAIS_LUES = Object.freeze(['archive.org', 'archive.ph', 'archive.today', 'archive.is', 'archive.li', 'archive.md'])
const REQUETES_EXTRAITS_MAX = 4
const REQUETE_MAX = 200
export const EXTRAITS_PAR_RESULTAT = 2500
const EXTRAIT_MAX = 6000

/** L'URL vient-elle d'une archive du web ? Jamais une source, quoi qu'elle montre. */
export function sourceInterdite(valeur) {
  let hote = ''
  try {
    hote = new URL(String(valeur || '').trim()).hostname.toLowerCase().replace(/\.$/, '')
  } catch {
    return true
  }
  return SOURCES_JAMAIS_LUES.some((archive) => sous(hote, archive))
}

function resultatLisible(brut, champExtraits) {
  const url = typeof brut?.url === 'string' ? brut.url.trim() : ''
  if (!/^https?:\/\//i.test(url) || sourceInterdite(url)) return null
  const titre = typeof brut?.title === 'string' ? brut.title.slice(0, 500) : ''
  const valeurs = champExtraits === 'excerpts' ? brut?.excerpts : [brut?.snippet]
  const extraits = (Array.isArray(valeurs) ? valeurs : [])
    .filter((texte) => typeof texte === 'string' && texte.trim())
    .map((texte) => texte.slice(0, EXTRAIT_MAX))
    .slice(0, 6)
  return { url, titre, extraits }
}

const FOURNISSEURS_EXTRAITS = {
  parallel: {
    requetes: ({ objectif, requetes }) => [{
      url: 'https://api.parallel.ai/v1/search',
      entetes: (cle) => ({ 'x-api-key': cle }),
      corps: {
        objective: objectif,
        search_queries: requetes,
        // fast : 1 $ les 1 000 appels pour dix résultats (tarif relu le
        // 02/10/2026) ; au-delà de dix, chaque résultat se paie en plus.
        mode: 'fast',
        advanced_settings: {
          max_results: PISTES_MAX,
          location: 'fr',
          source_policy: { exclude_domains: [...SOURCES_JAMAIS_LUES, 'web.archive.org'] },
          excerpt_settings: { max_chars_per_result: EXTRAITS_PAR_RESULTAT },
        },
      },
    }],
    lire: (json) => (Array.isArray(json?.results) ? json.results : []).map((r) => resultatLisible(r, 'excerpts')),
  },
  staan: {
    // Une requête par appel, chacune payée : seule la première formulation
    // part, pour qu'un appel reste un appel facturé chez chaque fournisseur.
    requetes: ({ requetes }) => [{
      url: 'https://api.staan.ai/v2/search/web',
      entetes: (cle) => ({ Authorization: `Bearer ${cle}` }),
      corps: { q: requetes[0].slice(0, 400), market: 'fr-fr', exclude_domains: [...SOURCES_JAMAIS_LUES] },
    }],
    lire: (json) => (Array.isArray(json?.web?.results) ? json.web.results : []).map((r) => resultatLisible(r, 'snippet')),
  },
  perplexity: {
    requetes: ({ requetes }) => [{
      url: 'https://api.perplexity.ai/search',
      entetes: (cle) => ({ Authorization: `Bearer ${cle}` }),
      corps: { query: requetes, search_type: 'fast', country: 'FR', max_results: PISTES_MAX },
    }],
    lire: (json) => (Array.isArray(json?.results) ? json.results.flat(1) : []).map((r) => resultatLisible(r, 'snippet')),
  },
}

/**
 * Fabrique la recherche d'extraits : async ({ objectif, requetes }, { surConsommation }?)
 * → [{ url, titre, extraits: [texte] }], dix résultats au plus, sans archive.
 *
 * Mêmes fournisseurs, mêmes clés et mêmes règles que creerRechercheWeb : une
 * panne passagère cède la place au suivant, un refus (401/402/403) l'écarte
 * pour la durée du processus, une réponse vide est une réponse. Les
 * annuaires ne sont pas écartés : c'est là que l'adresse se trouve. Un appel
 * est une requête facturée chez chacun (Staan ne reçoit que la première
 * formulation). Rien n'est gardé ici : l'appelant n'en tire que ce qu'il a
 * prouvé.
 */
export function creerRechercheExtraits({
  fournisseurs = [],
  fetchImplementation = fetch,
  timeoutMs = 10_000,
  surConsommation = null,
  refus = REFUS_DU_PROCESSUS,
} = {}) {
  const liste = (Array.isArray(fournisseurs) ? fournisseurs : [])
    .filter((f) => FOURNISSEURS_EXTRAITS[f?.nom] && typeof f.cle === 'string' && f.cle.trim())
    .map((f) => ({ nom: f.nom, cle: f.cle.trim() }))
  const cleDeRefus = (f) => `${f.nom}\u0000${f.cle}`

  return async function rechercherExtraits(demande = {}, options = {}) {
    const rapporter = (usage) => {
      for (const rappel of [surConsommation, options?.surConsommation]) {
        if (typeof rappel !== 'function') continue
        try {
          rappel(usage)
        } catch {
          // un compteur en panne n'arrête pas la recherche
        }
      }
    }
    const requetes = [...new Set((Array.isArray(demande?.requetes) ? demande.requetes : [])
      .map((q) => String(q || '').replace(/\s+/g, ' ').trim().slice(0, REQUETE_MAX))
      .filter(Boolean))].slice(0, REQUETES_EXTRAITS_MAX)
    const objectif = String(demande?.objectif || '').replace(/\s+/g, ' ').trim().slice(0, 1000)
    if (!requetes.length) throw new TypeError('requete_invalide')

    const causes = []
    let essais = 0
    for (const fournisseur of liste) {
      if (refus.has(cleDeRefus(fournisseur))) {
        causes.push({ fournisseur: fournisseur.nom, cause: 'refuse' })
        continue
      }
      const definition = FOURNISSEURS_EXTRAITS[fournisseur.nom]
      const resultats = []
      let appels = 0
      let echec = null
      for (const appel of definition.requetes({ objectif: objectif || requetes[0], requetes })) {
        essais += 1
        try {
          const json = await appeler(appel, { cle: fournisseur.cle, fetchImplementation, timeoutMs: delaiDeLAppel(timeoutMs, options) })
          appels += 1
          resultats.push(...definition.lire(json).filter(Boolean))
        } catch (erreur) {
          echec = erreur
          if (erreur?.refus) refus.add(cleDeRefus(fournisseur))
          break
        }
      }
      if (appels > 0) {
        rapporter({ fournisseur: fournisseur.nom, appels, essais })
        const vues = new Set()
        return resultats.filter((r) => !vues.has(r.url) && vues.add(r.url)).slice(0, PISTES_MAX * REQUETES_EXTRAITS_MAX)
      }
      causes.push({ fournisseur: fournisseur.nom, cause: echec?.message || 'erreur' })
    }
    rapporter({ fournisseur: null, appels: 0, essais })
    const erreur = new Error('recherche_web_indisponible')
    erreur.retryable = true
    erreur.definitif = liste.length === 0 || liste.every((f) => refus.has(cleDeRefus(f)))
    erreur.causes = causes
    throw erreur
  }
}

// ——— Personne physique ———

// Catégories juridiques INSEE : 1xxx = personne physique (entrepreneur
// individuel). Son nom est celui d'une personne : il ne part jamais chez un
// moteur de recherche.
function categorieDe(valeur) {
  const texte = String(valeur ?? '').trim()
  return /^\d{4}$/.test(texte) ? texte : null
}

/**
 * L'entreprise est-elle une personne physique ? true, false, ou null quand rien
 * ne permet de le dire. Lit natureJuridique / nature_juridique /
 * categorieJuridique et les drapeaux entrepreneurIndividuel /
 * est_entrepreneur_individuel / personnePhysique, sur l'entreprise puis sur
 * la fiche.
 */
export function estPersonnePhysique(...sources) {
  let connue = false
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue
    for (const drapeau of [source.entrepreneurIndividuel, source.est_entrepreneur_individuel, source.personnePhysique,
      source.complements?.est_entrepreneur_individuel]) {
      if (drapeau === true) return true
    }
    const categorie = categorieDe(source.natureJuridique ?? source.nature_juridique ?? source.categorieJuridique)
    if (categorie) {
      if (categorie.startsWith('1')) return true
      connue = true
    }
  }
  return connue ? false : null
}

/**
 * Catégorie juridique lue dans l'API Recherche d'entreprises :
 * { natureJuridique, entrepreneurIndividuel } ou null (inconnue, panne).
 */
export async function natureJuridiqueParSiren(siren, { fetchImplementation = fetch, timeoutMs = 8000 } = {}) {
  const numero = String(siren || '').replace(/\s+/g, '')
  if (!/^\d{9}$/.test(numero)) return null
  const url = new URL('https://recherche-entreprises.api.gouv.fr/search')
  url.searchParams.set('q', numero)
  url.searchParams.set('page', '1')
  url.searchParams.set('per_page', '1')
  const controle = new AbortController()
  const minuterie = setTimeout(() => controle.abort(), timeoutMs)
  try {
    const reponse = await fetchImplementation(url, { headers: { Accept: 'application/json' }, signal: controle.signal })
    if (!reponse?.ok) return null
    const corps = await reponse.json()
    const fiche = (Array.isArray(corps?.results) ? corps.results : []).find((r) => String(r?.siren) === numero)
    if (!fiche) return null
    return {
      natureJuridique: categorieDe(fiche.nature_juridique),
      entrepreneurIndividuel: fiche.complements?.est_entrepreneur_individuel === true,
    }
  } catch {
    return null
  } finally {
    clearTimeout(minuterie)
  }
}
