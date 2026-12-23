// Pistes gratuites vers le site officiel d'une entreprise, tirées de bases
// ouvertes : Wikidata, OpenStreetMap et le registre des noms en .fr (AFNIC).
//
// Ce ne sont que des pistes. Un site trouvé ici ne devient officiel que si
// l'une de ses pages porte le SIREN ; une adresse relevée sur OpenStreetMap a
// été saisie par un contributeur, pas publiée par l'entreprise : elle doit
// être retrouvée sur le site officiel avant d'être dite « publiée ».
//
// Chaque service est interrogé une fois, avec un délai borné. Toute panne
// rend null : une piste manquante ne doit jamais bloquer la recherche.
import { domaineEnregistrable } from './dns.mjs'
import { estPlateforme } from './domaines-candidats.mjs'

export const AGENT = 'Mozilla/5.0 (compatible; SpontaoBot/1.0; +https://spontao.example/robot/)'
// Mesure du 01/10/2026 : overpass-api.de répond 406 à tout agent qui commence
// par « Mozilla/5.0 », et 200 à ce même robot nommé sans ce préfixe.
export const AGENT_OSM = 'SpontaoBot/1.0 (+https://spontao.example/robot/)'

const WIKIDATA = 'https://query.wikidata.org/sparql'
const OVERPASS = 'https://overpass-api.de/api/interpreter'
const RDAP_AFNIC = 'https://rdap.nic.fr/domain/'
const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/
const TAILLE_MAX = 2_000_000
const PISTES_MAX = 10

const sirenValide = (siren) => /^\d{9}$/.test(String(siren || ''))

// Un corps laissé ouvert garde sa connexion sous Deno jusqu'au ramasse-miettes :
// un refus d'Overpass (429, 504) répété sur cent entreprises les accumulerait.
function abandonner(reponse) {
  try {
    reponse?.body?.cancel?.()?.catch?.(() => {})
  } catch {
    // corps déjà consommé ou absent
  }
}

// Texte du corps, ou null dès que TAILLE_MAX octets sont dépassés : une
// réponse démesurée est coupée pendant la lecture, pas après.
async function texteBorne(reponse) {
  if (Number(reponse.headers?.get?.('content-length')) > TAILLE_MAX) {
    abandonner(reponse)
    return null
  }
  const flux = reponse.body
  if (!flux || typeof flux.getReader !== 'function') {
    // Réponse sans flux (implémentations simplifiées) : même borne, après coup.
    const texte = String((await reponse.text?.()) ?? '')
    return new TextEncoder().encode(texte).byteLength > TAILLE_MAX ? null : texte
  }
  const lecteur = flux.getReader()
  const morceaux = []
  let total = 0
  for (;;) {
    const { done, value } = await lecteur.read()
    if (done) break
    const morceau = value instanceof Uint8Array ? value : new Uint8Array(value)
    total += morceau.byteLength
    if (total > TAILLE_MAX) {
      lecteur.cancel().catch(() => {})
      return null
    }
    morceaux.push(morceau)
  }
  const octets = new Uint8Array(total)
  let position = 0
  for (const morceau of morceaux) {
    octets.set(morceau, position)
    position += morceau.byteLength
  }
  return new TextDecoder().decode(octets)
}

async function lireJson(url, init, { fetchImplementation, timeoutMs }) {
  const controle = new AbortController()
  const minuterie = setTimeout(() => controle.abort(), timeoutMs)
  try {
    const reponse = await fetchImplementation(url, { ...init, redirect: 'follow', signal: controle.signal })
    if (!reponse?.ok) {
      abandonner(reponse)
      return null
    }
    const texte = await texteBorne(reponse)
    return texte === null ? null : JSON.parse(texte)
  } catch {
    return null
  } finally {
    clearTimeout(minuterie)
  }
}

/** Origine https d'une URL saisie à la main (« www.x.fr », « http://x.fr/page ») ; null si ce n'est pas un site à soi. */
export function origineDuSite(valeur) {
  const brut = String(valeur || '').trim()
  if (!brut || /\s/.test(brut)) return null
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(brut) ? brut : `https://${brut}`)
    // « mailto:a@b.fr » se lirait comme https://mailto:a@b.fr : un identifiant
    // dans l'URL n'est jamais un site.
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    const hote = url.hostname.toLowerCase().replace(/\.$/, '')
    if (!hote.includes('.') || /^[\d.]+$/.test(hote) || estPlateforme(hote)) return null
    return `https://${hote}`
  } catch {
    return null
  }
}

/** Site officiel déclaré sur Wikidata (P856) pour l'élément qui porte ce SIREN (P1616). */
export async function siteWikidata(siren, { fetchImplementation = fetch, userAgent = AGENT, timeoutMs = 6000 } = {}) {
  // Le SIREN est vérifié avant d'entrer dans la requête : rien d'autre que
  // neuf chiffres ne peut s'y glisser.
  if (!sirenValide(siren)) return null
  const requete = `SELECT ?item ?site WHERE { ?item wdt:P1616 "${siren}" . ?item wdt:P856 ?site } LIMIT 3`
  const url = `${WIKIDATA}?format=json&query=${encodeURIComponent(requete)}`
  const charge = await lireJson(url, {
    headers: { Accept: 'application/sparql-results+json', 'User-Agent': userAgent },
  }, { fetchImplementation, timeoutMs })
  const lignes = Array.isArray(charge?.results?.bindings) ? charge.results.bindings : []
  for (const ligne of lignes) {
    const qid = String(ligne?.item?.value || '').match(/\/entity\/(Q\d+)$/)?.[1]
    const site = String(ligne?.site?.value || '')
    if (!qid || !origineDuSite(site)) continue
    try {
      return { url: new URL(site).href, qid }
    } catch {
      // URL illisible : ligne suivante
    }
  }
  return null
}

// ——— Wikidata comme preuve du site (décision produit du 09/10/2026) ———
//
// Avec le jeton `wikidata` d'ADRESSES_PREUVES, le site que Wikidata déclare
// (P856) pour l'élément qui porte notre SIREN (P1616) vaut preuve du site,
// même quand ce site est celui du groupe (preuve-site.mjs). Pour juger ce
// lien, une seule requête par entreprise rapporte, en plus du site :
//   - les autres SIREN portés par nos éléments, ceux des parents (P749, et
//     P355 lu à l'envers) et des propriétaires directs (P127, et P1830 lu à
//     l'envers) : les sociétés que Wikidata range dans notre groupe ;
//   - les autres éléments qui déclarent exactement la même URL, avec leur
//     SIREN et leur parent : un site déclaré pour plusieurs sociétés sans
//     lien entre elles n'est la preuve d'aucune.
// Chaque branche part de notre SIREN, puis ne suit que des triplets dont un
// bout est déjà connu : le moteur les lit par index, sans parcourir les
// millions de sites de Wikidata. Un même site écrit autrement chez l'autre
// élément (http, www, barre finale) n'est pas vu : limite assumée, les
// variantes calculées dans la requête la faisaient tomber en délai dépassé
// (mesure du 09/10/2026).
//
// Données en CC0 : rien n'interdit de les garder ni de les montrer. Politique
// de Wikimedia sur les agents : le robot se nomme, donne sa version et un moyen
// de le joindre (la page /robot porte une adresse), sans se dire navigateur.
export const AGENT_WIKIMEDIA = 'SpontaoBot/1.0 (+https://spontao.example/robot/)'
// Au-delà, la réponse est tronquée : quelque chose d'inhabituel (un site
// déclaré par des dizaines d'éléments), et le lien ne prouve rien.
export const LIGNES_WIKIDATA_MAX = 200
// Sites déclarés gardés pour un même SIREN (pistes et preuve).
const SITES_WIKIDATA_MAX = 3
const QID = /^https?:\/\/www\.wikidata\.org\/entity\/(Q\d+)$/

/** La requête SPARQL, pour un SIREN déjà contrôlé (neuf chiffres, rien d'autre). */
export function requeteDeclarationsWikidata(siren) {
  if (!sirenValide(siren)) throw new TypeError('siren_invalid')
  const nous = `?item wdt:P1616 "${siren}"`
  return [
    'SELECT ?genre ?item ?site ?autre ?siren ?racine WHERE {',
    `  { ${nous} ; wdt:P856 ?site . BIND("site" AS ?genre) }`,
    `  UNION { ${nous} ; wdt:P1616 ?siren . FILTER(?siren != "${siren}") BIND("siren" AS ?genre) }`,
    `  UNION { ${nous} ; wdt:P749 ?autre . OPTIONAL { ?autre wdt:P1616 ?siren } OPTIONAL { ?autre wdt:P749 ?racine } BIND("parent" AS ?genre) }`,
    `  UNION { ${nous} . ?autre wdt:P355 ?item . OPTIONAL { ?autre wdt:P1616 ?siren } OPTIONAL { ?autre wdt:P749 ?racine } BIND("parent" AS ?genre) }`,
    `  UNION { ${nous} ; wdt:P127 ?autre . OPTIONAL { ?autre wdt:P1616 ?siren } BIND("proprietaire" AS ?genre) }`,
    `  UNION { ${nous} . ?autre wdt:P1830 ?item . OPTIONAL { ?autre wdt:P1616 ?siren } BIND("proprietaire" AS ?genre) }`,
    `  UNION { ${nous} ; wdt:P856 ?site . ?autre wdt:P856 ?site . FILTER(?autre != ?item) FILTER NOT EXISTS { ?autre wdt:P1616 "${siren}" }`
      + ' OPTIONAL { ?autre wdt:P1616 ?siren } OPTIONAL { ?autre wdt:P749 ?racine } BIND("autre" AS ?genre) }',
    `} LIMIT ${LIGNES_WIKIDATA_MAX}`,
  ].join('\n')
}

const qidDe = (valeur) => String(valeur ?? '').match(QID)?.[1] ?? null

/**
 * Lit la réponse de requeteDeclarationsWikidata. null si la réponse est
 * illisible (une panne) ou si aucun site n'est déclaré ; sinon
 * { url, qid, sites: [{ url, qid }], groupe: [SIREN], parente, autres: [{ qid, site,
 * sirens, lie }], complet, tronque }. `parente` : Wikidata nous donne un parent
 * ou un propriétaire (avec ou sans SIREN). `lie` : l'autre élément est notre
 * parent, grand-parent, propriétaire, filiale ou société sœur selon Wikidata.
 */
export function lireDeclarationsWikidata(siren, charge) {
  const lignes = charge?.results?.bindings
  if (!Array.isArray(lignes)) return undefined
  const nous = String(siren)
  const items = new Set()
  const sites = []
  const groupe = new Set()
  // qid → parents du parent (P749) : nos grands-parents.
  const parents = new Map()
  const proprietaires = new Set()
  const autres = new Map()
  for (const ligne of lignes) {
    const genre = String(ligne?.genre?.value || '')
    const item = qidDe(ligne?.item?.value)
    if (!item) continue
    items.add(item)
    const autre = qidDe(ligne?.autre?.value)
    const brut = String(ligne?.siren?.value || '').replace(/\s+/g, '')
    const sirenLu = sirenValide(brut) && brut !== nous ? brut : null
    const racine = qidDe(ligne?.racine?.value)
    if (genre === 'site') {
      const valeur = String(ligne?.site?.value || '')
      if (!origineDuSite(valeur) || sites.length >= SITES_WIKIDATA_MAX) continue
      let url
      try {
        url = new URL(valeur).href
      } catch {
        continue
      }
      if (!sites.some((s) => s.url === url)) sites.push({ url, qid: item })
    } else if (genre === 'siren') {
      if (sirenLu) groupe.add(sirenLu)
    } else if (genre === 'parent' && autre) {
      if (!parents.has(autre)) parents.set(autre, new Set())
      if (racine) parents.get(autre).add(racine)
      if (sirenLu) groupe.add(sirenLu)
    } else if (genre === 'proprietaire' && autre) {
      proprietaires.add(autre)
      if (sirenLu) groupe.add(sirenLu)
    } else if (genre === 'autre' && autre && !items.has(autre)) {
      if (!autres.has(autre)) autres.set(autre, { qid: autre, sites: new Set(), sirens: new Set(), racines: new Set() })
      const entree = autres.get(autre)
      if (ligne?.site?.value) entree.sites.add(String(ligne.site.value))
      if (sirenLu) entree.sirens.add(sirenLu)
      if (racine) entree.racines.add(racine)
    }
  }
  if (!sites.length) return null
  // Notre famille selon Wikidata : nos éléments, leurs parents et
  // grands-parents. Un autre élément y est lié s'il en fait partie, s'il est
  // notre propriétaire ou notre possession directe, ou si son parent en fait
  // partie (filiale de l'un de nos éléments, société sœur, oncle).
  const famille = new Set([...items, ...parents.keys(), ...[...parents.values()].flatMap((racines) => [...racines])])
  const liste = []
  for (const entree of autres.values()) {
    if (items.has(entree.qid)) continue
    const lie = famille.has(entree.qid) || proprietaires.has(entree.qid) || [...entree.racines].some((r) => famille.has(r))
    if (lie) for (const s of entree.sirens) groupe.add(s)
    for (const site of entree.sites) liste.push({ qid: entree.qid, site, sirens: [...entree.sirens], lie })
  }
  const tronque = lignes.length >= LIGNES_WIKIDATA_MAX
  return {
    url: sites[0].url,
    qid: sites[0].qid,
    sites,
    groupe: [...groupe],
    // Wikidata range notre élément sous un parent ou un propriétaire, avec
    // ou sans SIREN (une maison mère étrangère n'en a pas) : le site déclaré
    // qui ne porte pas notre SIREN est alors probablement celui du groupe.
    parente: parents.size > 0 || proprietaires.size > 0,
    autres: liste,
    complet: !tronque,
    tronque,
  }
}

// ——— Mémoire par SIREN ———
// Une entreprise est lue plusieurs fois (premier passage, pistes de la
// recherche web, reprise) : la réponse est gardée pour qu'elle ne coûte
// qu'une requête. Un « rien de déclaré » se garde un jour ; une panne, dix
// minutes. Un refus de débit (429, 503 avec Retry-After) suspend toute
// requête jusqu'à l'heure dite, dix minutes au plus.
const MEMOIRE_WIKIDATA = Object.freeze({ dureeMs: 24 * 3600_000, dureePanneMs: 10 * 60_000, tailleMax: 5000, pauseMaxMs: 10 * 60_000 })

/** Mémoire des réponses de Wikidata, par SIREN. */
export function creerMemoireWikidata({
  dureeMs = MEMOIRE_WIKIDATA.dureeMs,
  dureePanneMs = MEMOIRE_WIKIDATA.dureePanneMs,
  tailleMax = MEMOIRE_WIKIDATA.tailleMax,
  maintenant = () => Date.now(),
} = {}) {
  const entrees = new Map()
  let pauseJusqua = 0
  return {
    lire(siren) {
      const entree = entrees.get(siren)
      if (!entree) return undefined
      if (entree.expire !== null && entree.expire <= maintenant()) {
        entrees.delete(siren)
        return undefined
      }
      return entree.promesse
    },
    // Posée dès l'envoi : deux lectures simultanées partagent la même requête.
    poser(siren, promesse) {
      entrees.delete(siren)
      entrees.set(siren, { promesse, expire: null })
      while (entrees.size > tailleMax) entrees.delete(entrees.keys().next().value)
    },
    conclure(siren, panne) {
      const entree = entrees.get(siren)
      if (entree) entree.expire = maintenant() + (panne ? dureePanneMs : dureeMs)
    },
    suspendre(ms) {
      pauseJusqua = Math.max(pauseJusqua, maintenant() + Math.min(Math.max(0, ms), MEMOIRE_WIKIDATA.pauseMaxMs))
    },
    enPause: () => maintenant() < pauseJusqua,
    taille: () => entrees.size,
  }
}

// Une mémoire par fonction réseau : en production, la même pour toutes les
// lectures d'une entreprise (et du processus quand le fetch est global) ; dans
// un test, chaque faux réseau garde la sienne.
const MEMOIRES = new WeakMap()
export function memoireWikidataPour(cle) {
  if ((typeof cle !== 'function' && typeof cle !== 'object') || cle === null) return creerMemoireWikidata()
  if (!MEMOIRES.has(cle)) MEMOIRES.set(cle, creerMemoireWikidata())
  return MEMOIRES.get(cle)
}

function retryAfterMs(reponse) {
  const valeur = String(reponse?.headers?.get?.('retry-after') ?? '').trim()
  if (/^\d+$/.test(valeur)) return Number(valeur) * 1000
  const date = Date.parse(valeur)
  return Number.isFinite(date) ? date - Date.now() : 60_000
}

async function interrogerWikidata(siren, { fetchImplementation, userAgent, timeoutMs, memoire }) {
  const url = `${WIKIDATA}?format=json&query=${encodeURIComponent(requeteDeclarationsWikidata(siren))}`
  const controle = new AbortController()
  const minuterie = setTimeout(() => controle.abort(), timeoutMs)
  try {
    const reponse = await fetchImplementation(url, {
      headers: { Accept: 'application/sparql-results+json', 'User-Agent': userAgent },
      redirect: 'follow',
      signal: controle.signal,
    })
    if (!reponse?.ok) {
      if (reponse?.status === 429 || reponse?.status === 503) memoire?.suspendre(retryAfterMs(reponse))
      abandonner(reponse)
      return { panne: true }
    }
    const texte = await texteBorne(reponse)
    if (texte === null) return { panne: true }
    const lu = lireDeclarationsWikidata(siren, JSON.parse(texte))
    return lu === undefined ? { panne: true } : { panne: false, valeur: lu }
  } catch {
    return { panne: true }
  } finally {
    clearTimeout(minuterie)
  }
}

/**
 * Le site déclaré sur Wikidata pour ce SIREN et de quoi juger le lien (voir
 * lireDeclarationsWikidata) ; null si rien n'est déclaré, en cas de panne ou
 * pendant une suspension demandée par le service. Une requête au plus par
 * SIREN tant que la mémoire la garde.
 * `memoire` : celle de creerMemoireWikidata ; par défaut, celle de la fonction
 * réseau reçue (memoireWikidataPour) ; null : aucune.
 */
export async function declarationsWikidata(siren, {
  fetchImplementation = fetch,
  userAgent = AGENT_WIKIMEDIA,
  timeoutMs = 6000,
  memoire,
} = {}) {
  if (!sirenValide(siren)) return null
  const cle = String(siren)
  const retenue = memoire === undefined ? memoireWikidataPour(fetchImplementation) : memoire
  const connue = retenue?.lire(cle)
  if (connue) return connue
  if (retenue?.enPause()) return null
  const promesse = interrogerWikidata(cle, { fetchImplementation, userAgent, timeoutMs, memoire: retenue }).then((issue) => {
    retenue?.conclure(cle, issue.panne)
    return issue.panne ? null : issue.valeur
  })
  retenue?.poser(cle, promesse)
  return promesse
}

function valeurs(etiquette) {
  return String(etiquette || '').split(';').map((valeur) => valeur.trim()).filter(Boolean)
}

/**
 * Sites et adresses saisis sur OpenStreetMap pour les lieux qui portent ce
 * SIREN ou l'un de ses SIRET. { sites: [], emails: [], nb: 0 } veut dire
 * « rien sur la carte » ; null, que la carte n'a pas répondu.
 */
export async function pistesOsm(siren, { fetchImplementation = fetch, userAgent = AGENT_OSM, timeoutMs = 12000 } = {}) {
  if (!sirenValide(siren)) return null
  const requete = `[out:json][timeout:10];(nwr["ref:FR:SIRET"~"^${siren}"];nwr["ref:FR:SIREN"="${siren}"];);out tags 20;`
  const charge = await lireJson(OVERPASS, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': userAgent,
    },
    body: `data=${encodeURIComponent(requete)}`,
  }, { fetchImplementation, timeoutMs })
  if (!charge || !Array.isArray(charge.elements)) return null
  // Délai dépassé côté serveur : la réponse est tronquée, donc muette.
  if (/error/i.test(String(charge.remark || ''))) return null

  const sites = new Set()
  const emails = new Set()
  const noms = new Set()
  let nb = 0
  for (const element of charge.elements) {
    const tags = element?.tags || {}
    const siret = String(tags['ref:FR:SIRET'] || '').replace(/\s+/g, '')
    if (!siret.startsWith(siren) && String(tags['ref:FR:SIREN'] || '').replace(/\s+/g, '') !== siren) continue
    nb += 1
    for (const cle of ['website', 'contact:website', 'url']) {
      for (const valeur of valeurs(tags[cle])) {
        const origine = origineDuSite(valeur)
        if (origine) sites.add(origine)
      }
    }
    for (const cle of ['email', 'contact:email']) {
      for (const valeur of valeurs(tags[cle])) {
        const email = valeur.toLowerCase().replace(/^mailto:/, '')
        if (EMAIL.test(email)) emails.add(email)
      }
    }
    // Enseigne du lieu, utile pour deviner des domaines (« Riu Paris »).
    for (const cle of ['brand', 'name']) {
      const nom = String(tags[cle] || '').replace(/\s+/g, ' ').trim()
      if (nom) noms.add(nom)
    }
  }
  return {
    sites: [...sites].slice(0, PISTES_MAX),
    emails: [...emails].slice(0, PISTES_MAX),
    noms: [...noms].slice(0, PISTES_MAX),
    nb,
  }
}

// Domaine déposé à l'AFNIC. Les suffixes professionnels (avocat.fr,
// notaires.fr…) viennent de dns.mjs : « cabinet-martin.avocat.fr » est déposé
// par le cabinet, et avocat.fr a pour titulaire la profession, pas lui.
function domaineEnFr(domaine) {
  const nom = String(domaine || '').trim().toLowerCase().replace(/\.$/, '')
  if (!/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+fr$/.test(nom)) return null
  const depose = domaineEnregistrable(nom)
  return depose && depose.endsWith('.fr') ? depose : null
}

function remarque(entite, type) {
  const trouvee = (Array.isArray(entite?.remarks) ? entite.remarks : [])
    .find((r) => String(r?.type || '').toLowerCase() === type)
  return String(trouvee?.description?.[0] || '').trim().toUpperCase()
}

const MASQUE = /redacted|non publi|restricted|diffusion restreinte|confidential|data protected|privacy/i

/**
 * Titulaire d'un domaine en .fr d'après l'AFNIC, seulement s'il s'agit d'une
 * organisation : un particulier n'est jamais lu, et un titulaire masqué rend null.
 */
export async function titulaireAfnic(domaine, { fetchImplementation = fetch, userAgent = AGENT, timeoutMs = 6000 } = {}) {
  const nom = domaineEnFr(domaine)
  if (!nom) return null
  const charge = await lireJson(`${RDAP_AFNIC}${encodeURIComponent(nom)}`, {
    headers: { Accept: 'application/rdap+json', 'User-Agent': userAgent },
  }, { fetchImplementation, timeoutMs })
  const entites = Array.isArray(charge?.entities) ? charge.entities : []
  const titulaire = entites.find((entite) => Array.isArray(entite?.roles) && entite.roles.includes('registrant'))
  const vcard = Array.isArray(titulaire?.vcardArray?.[1]) ? titulaire.vcardArray[1] : []
  const champ = (nomChamp) => vcard.find((ligne) => Array.isArray(ligne) && ligne[0] === nomChamp)
  const texte = (nomChamp) => (typeof champ(nomChamp)?.[3] === 'string' ? champ(nomChamp)[3].trim() : '')

  // L'AFNIC ne pose pas toujours « kind » : sa remarque « contact type » dit
  // alors ORGANIZATION ou non. Sans l'un ou l'autre, on ne sait pas : null.
  const genre = texte('kind').toLowerCase()
  const typeContact = remarque(titulaire, 'contact type')
  if (genre === 'individual' || (typeContact && typeContact !== 'ORGANIZATION')) return null
  if (genre !== 'org' && typeContact !== 'ORGANIZATION') return null
  if (remarque(titulaire, 'contact restricted publication') === 'YES') return null

  const organisation = (texte('org') || texte('fn')).replace(/\s+/g, ' ')
  if (!organisation || MASQUE.test(organisation)) return null
  const adresse = champ('adr')
  const morceaux = Array.isArray(adresse?.[3]) ? adresse[3] : []
  const codePostal = String(morceaux[5] || '').trim() || null
  const pays = String(adresse?.[1]?.cc || morceaux[6] || '').trim().toUpperCase() || null
  return { organisation, codePostal, pays }
}
