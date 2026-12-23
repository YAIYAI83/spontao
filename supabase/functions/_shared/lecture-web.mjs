// Lecture polie des sites d'entreprises : ce que notre robot a le droit de
// lire, à quel rythme, et quand il s'arrête.
//
// Tout passe par ici pour qu'aucune page ne soit lue sans ces garanties :
//   - on se présente (SpontaoBot, avec la page qui explique le robot) ;
//   - on respecte robots.txt, relu à chaque changement d'origine ; en panne
//     (5xx) ou sans réponse, il interdit tout (RFC 9309 §2.3.1.4) ;
//   - on ne va jamais vers notre propre réseau : IP écrite, port exotique ou
//     nom qui ne résout que vers du privé sont refusés, à chaque redirection ;
//   - un refus (403, 429, page de défi) arrête la lecture de l'origine : on ne
//     contourne ni pare-feu ni captcha, et on ne réessaie pas. Le lecteur ne
//     vit qu'une recherche : `refusConnus` et `surRefus` laissent l'appelant
//     garder ces refus d'une recherche à l'autre ;
//   - un domaine qui a demandé à être exclu (`domainesExclus`) n'est ni résolu
//     ni lu ;
//   - peu de requêtes, une à la fois par hôte, espacées, dans un budget et une
//     échéance fixés à la création.
// Le contrôle DNS précède fetch, qui résout à nouveau de son côté : il écarte
// les erreurs et les pages piégées ordinaires, pas un DNS qui changerait de
// réponse entre les deux.
import { ipPublique } from './dns.mjs'

export const USER_AGENT = 'Mozilla/5.0 (compatible; SpontaoBot/1.0; +https://spontao.example/robot/)'

const JETON_ROBOT = 'spontaobot'
const SAUTS_MAX = 5
const REDIRECTIONS = new Set([301, 302, 303, 307, 308])
const DELAI_CRAWL_MAX_MS = 2000
// Au-delà, le site demande à être lu très lentement : on se contente de peu.
const DELAI_CRAWL_LIMITANT_MS = 5000
const PAGES_ORIGINE_LIMITEE = 3
// RFC 9309 : au moins 500 Kio lus ; au-delà, on ignore la fin.
const TAILLE_ROBOTS_MAX = 500 * 1024
const REGLES_MAX = 2000
const TAILLE_ERREUR_MAX = 32 * 1024
const ACCEPT = Object.freeze({ html: 'text/html,application/xhtml+xml', xml: 'application/xml,text/xml', texte: 'text/plain' })
const TOUT_PERMIS = Object.freeze({ regles: [], delaiMs: 0, limite: false, sitemaps: [] })
const HOTES_INTERNES = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|home\.arpa|in-addr\.arpa|ip6\.arpa)$/
// Motifs littéraux, sans quantificateur : chercher « </script » sans « > »
// derrière ne doit jamais relire la fin du texte à chaque occurrence.
const FERMETURES = { script: /<\/script(?=[\s/>])/gi, style: /<\/style(?=[\s/>])/gi }

// Pages d'attente des pare-feu : défi Cloudflare, DataDome, Imperva,
// PerimeterX, SiteGround, Sucuri, DDoS-Guard. Seulement des marques propres à
// la page de blocage : ces services injectent aussi des scripts dans les pages
// ordinaires, et un widget reCAPTCHA dans un formulaire de contact est
// justement la page que l'on cherche. Les titres se comparent entiers : un
// fleuriste peut s'appeler « Un instant de bonheur ».
const DEFI = /_cf_chl_opt|cf-chl-widget|\/cdn-cgi\/challenge-platform\/h\/[a-z]\/orchestrate\/|captcha-delivery\.com|incapsula incident id|px-captcha|sgcaptcha|sucuri website firewall|\/\.well-known\/ddos-guard\//i
const TITRE_DEFI = /<title>\s*(?:(?:just a moment|un instant|verifying you are human)\s*(?:\.\.\.|…)?|attention required! \| cloudflare|(?:access denied|acc[èe]s refus[ée])\b[^<]{0,80})\s*<\/title>/i
const TITRE_CAPTCHA = /<title[^>]*>[^<]{0,200}(captcha|security check|are you (a )?human|[êe]tes-vous (un )?humain|v[ée]rification de s[ée]curit[ée]|bot protection)/i

/** URL qu'on accepte de demander ; null pour tout ce qui ne mène pas à un site public. */
function urlAutorisee(adresse, base) {
  let url
  try {
    url = base ? new URL(String(adresse), base) : new URL(String(adresse))
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (!['', '80', '443'].includes(url.port)) return null
  if (url.username || url.password) return null
  const hote = url.hostname.replace(/\.$/, '')
  // URL écrit toute IPv4 en décimal pointé (0x7f.1, 2130706433…) : un seul test suffit.
  if (!hote.includes('.') || hote.startsWith('[') || /^[\d.]+$/.test(hote) || HOTES_INTERNES.test(hote)) return null
  url.hash = ''
  return url
}

// « Exemple.FR. », « www.exemple.fr » ou « https://www.exemple.fr/ » : le
// domaine s'écrit comme on le reçoit par courrier, il vaut aussi pour ses
// sous-domaines.
function nomExclu(entree) {
  let nom = String(entree || '').trim().toLowerCase()
  if (nom.includes('://')) {
    try {
      nom = new URL(nom).hostname
    } catch {
      return null
    }
  }
  nom = nom.replace(/\.$/, '').replace(/^www\./, '')
  return nom.includes('.') ? nom : null
}

function typeDeContenu(entete) {
  const type = String(entete || '').split(';')[0].trim().toLowerCase()
  if (!type) return null
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html'
  if (type === 'text/xml' || type === 'application/xml' || type.endsWith('+xml')) return 'xml'
  if (type === 'text/plain') return 'texte'
  return 'autre'
}

// Sans Content-Type, on regarde le début du document.
function renifler(texte) {
  const debut = texte.slice(0, 1024).replace(/^﻿/, '').trimStart()
  if (/<!doctype html|<html[\s>]/i.test(debut)) return 'html'
  if (/^<\?xml|^<(urlset|sitemapindex|rss|feed)\b/i.test(debut)) return 'xml'
  return debut.startsWith('<') ? 'html' : 'texte'
}

function jeuDeCaracteres(contentType, octets) {
  const entete = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)
  if (entete) return entete[1]
  const debut = String.fromCharCode(...octets.subarray(0, 1024))
  const declare = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)|<\?xml[^>]+encoding\s*=\s*["']([\w.:-]+)/i.exec(debut)
  return declare ? declare[1] || declare[2] : 'utf-8'
}

function decoder(octets, etiquette) {
  try {
    return new TextDecoder(etiquette).decode(octets)
  } catch {
    // Étiquette inconnue : l'UTF-8 lit toujours les adresses, qui sont en ASCII.
    return new TextDecoder().decode(octets)
  }
}

function abandonner(reponse) {
  try {
    reponse.body?.cancel?.()?.catch?.(() => {})
  } catch {
    // corps déjà consommé ou absent
  }
}

// Lit au plus `plafond` octets et coupe le flux au-delà : une page géante ne
// coûte ni mémoire ni temps de calcul.
async function lireCorps(reponse, plafond) {
  const flux = reponse.body
  if (flux && typeof flux.getReader === 'function') {
    const lecteur = flux.getReader()
    const morceaux = []
    let total = 0
    let tronque = false
    try {
      for (;;) {
        const { done, value } = await lecteur.read()
        if (done) break
        const morceau = value instanceof Uint8Array ? value : new Uint8Array(value)
        const reste = plafond - total
        if (morceau.byteLength > reste) {
          morceaux.push(morceau.subarray(0, reste))
          total = plafond
          tronque = true
          break
        }
        morceaux.push(morceau)
        total += morceau.byteLength
      }
    } finally {
      if (tronque) lecteur.cancel().catch(() => {})
    }
    const octets = new Uint8Array(total)
    let position = 0
    for (const morceau of morceaux) {
      octets.set(morceau, position)
      position += morceau.byteLength
    }
    return { octets, tronque, dejaDecode: null }
  }
  // Réponse sans flux (implémentations simplifiées) : même plafond, en octets.
  if (typeof reponse.arrayBuffer === 'function') {
    const octets = new Uint8Array(await reponse.arrayBuffer())
    return { octets: octets.subarray(0, plafond), tronque: octets.byteLength > plafond, dejaDecode: null }
  }
  const texte = String((await reponse.text?.()) ?? '')
  const octets = new TextEncoder().encode(texte)
  if (octets.byteLength <= plafond) return { octets, tronque: false, dejaDecode: texte }
  return { octets: octets.subarray(0, plafond), tronque: true, dejaDecode: new TextDecoder().decode(octets.subarray(0, plafond)) }
}

function pageDeDefi(texte) {
  const debut = texte.slice(0, 50_000)
  return DEFI.test(debut) || TITRE_DEFI.test(debut) || (texte.length < 15_000 && TITRE_CAPTCHA.test(debut))
}

function normaliserChemin(chemin) {
  return String(chemin)
    .replace(/%[0-9a-f]{2}/gi, (code) => code.toUpperCase())
    .replace(/[^\x21-\x7e]/gu, (caractere) => encodeURIComponent(caractere))
}

// « * » vaut n'importe quelle suite de caractères. Parcours glouton avec
// retour à la dernière étoile : linéaire en pratique, jamais exponentiel
// comme une expression régulière tirée d'un robots.txt pourrait l'être.
function correspond(motif, texte) {
  let m = 0
  let t = 0
  let etoile = -1
  let reprise = 0
  while (t < texte.length) {
    if (m < motif.length && motif[m] === '*') {
      etoile = m
      m += 1
      reprise = t
    } else if (m < motif.length && motif[m] === texte[t]) {
      m += 1
      t += 1
    } else if (etoile >= 0) {
      m = etoile + 1
      reprise += 1
      t = reprise
    } else {
      return false
    }
  }
  while (m < motif.length && motif[m] === '*') m += 1
  return m === motif.length
}

function motifCorrespond(motif, chemin) {
  // Sans « $ » final, un motif est un préfixe.
  return motif.endsWith('$') ? correspond(motif.slice(0, -1), chemin) : correspond(`${motif}*`, chemin)
}

/**
 * Lit un robots.txt (RFC 9309) pour notre robot : le groupe « SpontaoBot »
 * s'il existe, sinon le groupe « * ». Crawl-delay n'est pas dans la RFC mais
 * on l'honore : plafonné à 2 s, et au-delà de 5 s l'origine est « limitée ».
 */
export function analyserRobots(texte, jeton = JETON_ROBOT) {
  const groupes = []
  const sitemaps = []
  let courant = null
  let agentPrecedent = false
  for (const brute of String(texte || '').split(/\r\n|\r|\n/)) {
    const ligne = brute.replace(/#.*$/, '').trim()
    const separateur = ligne.indexOf(':')
    if (separateur < 1) continue
    const cle = ligne.slice(0, separateur).trim().toLowerCase().replace(/[\s_-]+/g, '')
    const valeur = ligne.slice(separateur + 1).trim()
    if (cle === 'useragent') {
      // Des User-agent qui se suivent partagent le même groupe.
      if (!courant || !agentPrecedent) {
        courant = { agents: [], regles: [], delai: null }
        groupes.push(courant)
      }
      courant.agents.push(valeur.toLowerCase().split(/[/\s]/)[0])
      agentPrecedent = true
      continue
    }
    if (cle === 'sitemap') {
      if (/^https?:\/\//i.test(valeur)) sitemaps.push(valeur)
      continue
    }
    agentPrecedent = false
    if (!courant) continue
    if (cle === 'allow' || cle === 'disallow' || cle === 'dissallow' || cle === 'disalow') {
      // « Disallow: » vide ne ferme rien.
      if (valeur && courant.regles.length < REGLES_MAX) courant.regles.push({ permis: cle === 'allow', motif: normaliserChemin(valeur) })
    } else if (cle === 'crawldelay') {
      const secondes = Number(valeur)
      if (Number.isFinite(secondes) && secondes >= 0) courant.delai = Math.max(courant.delai ?? 0, secondes)
    }
  }
  const nous = groupes.filter((groupe) => groupe.agents.includes(jeton))
  const choisis = nous.length ? nous : groupes.filter((groupe) => groupe.agents.includes('*'))
  const delais = choisis.map((groupe) => groupe.delai).filter((delai) => delai !== null)
  const delaiMs = delais.length ? Math.max(...delais) * 1000 : 0
  return {
    regles: choisis.flatMap((groupe) => groupe.regles),
    delaiMs: Math.min(delaiMs, DELAI_CRAWL_MAX_MS),
    limite: delaiMs > DELAI_CRAWL_LIMITANT_MS,
    sitemaps: [...new Set(sitemaps)],
  }
}

/** Le chemin (avec sa requête) est-il permis ? La règle la plus longue gagne, Allow à égalité. */
export function robotsAutorise(regles, chemin) {
  const cible = normaliserChemin(chemin || '/')
  if (cible === '/robots.txt') return true
  let retenue = null
  for (const regle of regles || []) {
    if (!motifCorrespond(regle.motif, cible)) continue
    if (!retenue || regle.motif.length > retenue.motif.length || (regle.motif.length === retenue.motif.length && regle.permis)) retenue = regle
  }
  return !retenue || retenue.permis
}

/**
 * Retire scripts, styles et commentaires avant l'extraction, sauf les blocs
 * JSON-LD (coordonnées structurées de l'entreprise). Un seul passage, sans
 * expression régulière qui revienne en arrière : le temps de calcul d'une
 * fonction Edge est compté.
 */
export function nettoyerHtml(html) {
  const source = String(html || '')
  const ouverture = /<!--|<(script|style)(?=[\s>/])/gi
  const morceaux = []
  let curseur = 0
  let trouve
  while ((trouve = ouverture.exec(source)) !== null) {
    const debut = trouve.index
    let fin
    if (trouve[0] === '<!--') {
      const ferme = source.indexOf('-->', debut + 4)
      fin = ferme < 0 ? source.length : ferme + 3
    } else {
      const balise = trouve[1].toLowerCase()
      const finOuverture = source.indexOf('>', debut)
      let chevron = -1
      if (finOuverture >= 0) {
        const fermeture = FERMETURES[balise]
        fermeture.lastIndex = finOuverture + 1
        const ferme = fermeture.exec(source)
        if (ferme) chevron = source.indexOf('>', ferme.index)
      }
      fin = chevron < 0 ? source.length : chevron + 1
      if (balise === 'script' && finOuverture > 0 && /type\s*=\s*["']?application\/ld\+json/i.test(source.slice(debut, finOuverture))) {
        ouverture.lastIndex = fin
        continue
      }
    }
    morceaux.push(source.slice(curseur, debut), ' ')
    curseur = fin
    ouverture.lastIndex = fin
  }
  morceaux.push(source.slice(curseur))
  return morceaux.join('')
}

/**
 * Lecteur à usage unique, pour une recherche : budget, échéance et politesse
 * courent de sa création à sa fin.
 *
 * lire(url) → { ok: true, url, statut, type, texte[, tronque] } ou { ok: false, cause }.
 * Causes : robots (dont un domaine exclu et un robots.txt en 5xx), budget,
 * echeance, timeout, waf, http, non_html, hote_prive (destination refusée :
 * schéma, port, IP écrite, nom interne, ou nom qui résout vers du privé),
 * redirections, trop_gros, reseau. Un robots.txt sans réponse (timeout,
 * reseau) ferme l'origine pour la recherche : ses pages rendent la même cause
 * sans être demandées.
 *
 * Mémoire d'une recherche à l'autre, fournie par l'appelant :
 *   domainesExclus : domaines (et leurs sous-domaines) à ne jamais lire ;
 *   refusConnus(origine) → booléen : l'origine nous a refusés récemment ;
 *   surRefus({ origine, cause, detail }) : appelé une fois par origine qui
 *     nous refuse, sans être attendu, pour que l'appelant le garde.
 */
export function creerLecteur({
  fetchImplementation = fetch,
  resolveur,
  userAgent = USER_AGENT,
  maintenant = () => Date.now(),
  attendre = (ms) => new Promise((resoudre) => setTimeout(resoudre, ms)),
  echeanceMs = 20000,
  requetesMax = 25,
  parHoteMax = 12,
  delaiParHoteMs = 250,
  tailleMax = 600_000,
  timeoutMs = 6000,
  // Reçoit { evenement, origine, detail } : jamais d'adresse ni de nom.
  journaliser = () => {},
  domainesExclus = [],
  refusConnus = null,
  surRefus = null,
} = {}) {
  if (!resolveur || typeof resolveur.a !== 'function') throw new TypeError('Résolveur DNS absent.')
  const exclus = new Set([...(domainesExclus || [])].map(nomExclu).filter(Boolean))
  const debut = maintenant()
  const compteurs = { requetes: 0, octets: 0, causes: {}, robotsInjoignables: 0 }
  const hotesContactes = new Set()
  const requetesParHote = new Map()
  const derniereParHote = new Map()
  const filesParHote = new Map()
  const verdictsHote = new Map()
  const robotsParOrigine = new Map()
  const pagesParOrigine = new Map()
  const originesBloquees = new Set()
  const refusConsultes = new Map()
  const restant = () => echeanceMs - (maintenant() - debut)

  function estExclu(hote) {
    if (!exclus.size) return false
    const etiquettes = hote.toLowerCase().replace(/\.$/, '').split('.')
    return etiquettes.some((_, rang) => exclus.has(etiquettes.slice(rang).join('.')))
  }

  function bloquer(origine, detail) {
    if (originesBloquees.has(origine)) return
    originesBloquees.add(origine)
    if (typeof surRefus !== 'function') return
    try {
      Promise.resolve(surRefus({ origine, cause: 'waf', detail })).catch(() => {})
    } catch {
      // la mémoire de l'appelant est en panne : le refus vaut quand même ici
    }
  }

  // Une mémoire injoignable ne bloque pas la lecture : le refus reste appliqué
  // dans la recherche en cours, qui est ce que la page publique promet.
  function dejaRefusee(origine) {
    if (!refusConsultes.has(origine)) {
      refusConsultes.set(origine, (async () => {
        try {
          return Boolean(await refusConnus(origine))
        } catch {
          return false
        }
      })())
    }
    return refusConsultes.get(origine)
  }

  // La résolution DNS et la mémoire des refus comptent dans l'échéance : un
  // service lent ne la repousse pas.
  function avantEcheance(promesse) {
    const reste = restant()
    if (reste <= 0) return Promise.resolve('echeance')
    let minuterie
    const borne = new Promise((resoudre) => {
      minuterie = setTimeout(() => resoudre('echeance'), reste)
    })
    return Promise.race([promesse, borne]).finally(() => clearTimeout(minuterie))
  }

  // Toutes les adresses du nom doivent être publiques : une réponse qui mêle
  // public et privé laisserait fetch choisir la mauvaise.
  function verifierHote(hote) {
    if (!verdictsHote.has(hote)) {
      verdictsHote.set(hote, (async () => {
        try {
          const reponses = await Promise.all([
            resolveur.a(hote),
            typeof resolveur.aaaa === 'function' ? resolveur.aaaa(hote) : null,
          ])
          const ips = reponses.flatMap((reponse) => (reponse?.statut === 'ok' ? reponse.valeurs : []))
          if (!ips.length) return 'reseau'
          return ips.every(ipPublique) ? null : 'hote_prive'
        } catch {
          return 'reseau'
        }
      })())
    }
    return verdictsHote.get(hote)
  }

  async function examiner(reponse, { types, pourRobots }) {
    const statut = Number(reponse.status) || 0
    const entete = (nom) => String(reponse.headers?.get?.(nom) ?? '')
    if (REDIRECTIONS.has(statut)) {
      abandonner(reponse)
      return { statut, location: entete('location') }
    }
    if (entete('cf-mitigated').toLowerCase() === 'challenge') {
      abandonner(reponse)
      return { statut, defi: true }
    }
    const succes = statut >= 200 && statut < 300
    // Un 503 peut être une page de défi : on en lit le début pour le savoir.
    if (!succes && statut !== 503) {
      abandonner(reponse)
      return { statut }
    }
    const longueur = Number(entete('content-length'))
    const plafond = pourRobots ? Math.min(tailleMax, TAILLE_ROBOTS_MAX) : succes ? tailleMax : TAILLE_ERREUR_MAX
    // Un robots.txt démesuré se lit quand même sur ses 500 premiers Kio (RFC
    // 9309) : l'écarter reviendrait à ignorer ses interdictions.
    if (succes && !pourRobots && longueur > 5 * plafond) {
      abandonner(reponse)
      return { cause: 'trop_gros' }
    }
    const contentType = entete('content-type')
    let type = typeDeContenu(contentType)
    if (succes && !pourRobots && type && !types.includes(type)) {
      abandonner(reponse)
      return { cause: 'non_html' }
    }
    const corps = await lireCorps(reponse, plafond)
    compteurs.octets += corps.octets.byteLength
    const texte = corps.dejaDecode ?? decoder(corps.octets, jeuDeCaracteres(contentType, corps.octets))
    if (pageDeDefi(texte)) return { statut, defi: true }
    if (!succes) return { statut }
    if (!type) type = renifler(texte)
    if (!pourRobots && !types.includes(type)) return { cause: 'non_html' }
    return { statut, type, texte, tronque: corps.tronque }
  }

  function refusAvantEnvoi(url, hote) {
    if (restant() <= 0) return 'echeance'
    if (originesBloquees.has(url.origin)) return 'waf'
    if (compteurs.requetes >= requetesMax || (requetesParHote.get(hote) || 0) >= parHoteMax) return 'budget'
    return null
  }

  async function envoyer(url, hote, { types, delaiMs, pourRobots }) {
    const refus = refusAvantEnvoi(url, hote)
    if (refus) return { cause: refus, avantEnvoi: true }
    const derniere = derniereParHote.get(hote)
    if (derniere !== undefined) {
      const attente = derniere + Math.max(delaiParHoteMs, delaiMs) - maintenant()
      if (attente > 0) {
        if (attente >= restant()) return { cause: 'echeance', avantEnvoi: true }
        await attendre(attente)
        // Pendant la pause, des lectures parallèles ont pu épuiser le budget
        // ou se faire refuser par cette origine : on revérifie avant d'envoyer.
        const tardif = refusAvantEnvoi(url, hote)
        if (tardif) return { cause: tardif, avantEnvoi: true }
      }
    }
    const duree = Math.min(timeoutMs, restant())
    if (duree <= 0) return { cause: 'echeance', avantEnvoi: true }
    compteurs.requetes += 1
    requetesParHote.set(hote, (requetesParHote.get(hote) || 0) + 1)
    hotesContactes.add(hote)
    const accept = pourRobots ? 'text/plain,*/*;q=0.5' : [...types.map((type) => ACCEPT[type]).filter(Boolean), '*/*;q=0.1'].join(',')
    const controle = new AbortController()
    const minuterie = setTimeout(() => controle.abort(), duree)
    try {
      const reponse = await fetchImplementation(url.href, {
        method: 'GET',
        redirect: 'manual',
        signal: controle.signal,
        headers: { 'User-Agent': userAgent, Accept: accept, 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.5' },
      })
      const resultat = await examiner(reponse, { types, pourRobots })
      // Bloqué ici, avant de rendre son tour à la file de l'hôte : les
      // lectures qui attendent derrière ne partiront pas. Un 403 sur
      // robots.txt vient presque toujours d'un pare-feu qui écarte les
      // robots ; la RFC 9309 permettrait de tout lire, on s'arrête.
      if (resultat.defi || resultat.statut === 403 || resultat.statut === 429) {
        bloquer(url.origin, resultat.defi ? 'defi' : `http_${resultat.statut}`)
      }
      return resultat
    } catch {
      if (!controle.signal.aborted) return { cause: 'reseau' }
      return { cause: duree < timeoutMs ? 'echeance' : 'timeout' }
    } finally {
      clearTimeout(minuterie)
      // L'écart se compte depuis la fin de la requête précédente : un serveur
      // lent n'en reçoit pas davantage.
      derniereParHote.set(hote, maintenant())
    }
  }

  // Une requête à la fois par hôte : la suivante attend son tour, puis l'écart.
  async function requete(url, options) {
    const hote = url.hostname
    // Avant toute question DNS : un domaine exclu ne voit passer aucune trace de nous.
    if (estExclu(hote)) return { cause: 'robots', avantEnvoi: true }
    if (typeof refusConnus === 'function' && !originesBloquees.has(url.origin)) {
      const connu = await avantEcheance(dejaRefusee(url.origin))
      if (connu === 'echeance') return { cause: 'echeance', avantEnvoi: true }
      if (connu) originesBloquees.add(url.origin)
    }
    if (originesBloquees.has(url.origin)) return { cause: 'waf', avantEnvoi: true }
    const refus = await avantEcheance(verifierHote(hote))
    if (refus) return { cause: refus, avantEnvoi: true }
    const precedente = filesParHote.get(hote) || Promise.resolve()
    let liberer
    const tour = new Promise((resoudre) => {
      liberer = resoudre
    })
    filesParHote.set(hote, precedente.then(() => tour))
    await precedente
    try {
      return await envoyer(url, hote, { types: ['html'], delaiMs: 0, pourRobots: false, ...options })
    } finally {
      liberer()
    }
  }

  // Avec une cause, l'origine est fermée pour la recherche (RFC 9309
  // §2.3.1.4 : robots.txt injoignable par panne du serveur ou du réseau, tout
  // est interdit). Sans cause, robots.txt est seulement indisponible (chaîne
  // de redirections refusée) et tout reste permis, comme pour un 4xx.
  function injoignable(origine, detail, cause = null) {
    compteurs.robotsInjoignables += 1
    journaliser({ evenement: 'robots_injoignable', origine, detail })
    return cause ? { statut: 'injoignable', cause, ...TOUT_PERMIS } : { statut: 'indisponible', ...TOUT_PERMIS }
  }

  async function chargerRobots(origine) {
    let url = new URL('/robots.txt', origine)
    const vues = new Set([url.href])
    for (let saut = 0; saut <= SAUTS_MAX; saut += 1) {
      const reponse = await requete(url, { pourRobots: true })
      if (reponse.cause === 'waf' && saut === 0) return { statut: 'waf', ...TOUT_PERMIS }
      if (reponse.cause) {
        // Rien n'a pu être demandé à l'origine elle-même : on ne sait rien de
        // ses règles, donc on ne lit pas. L'échéance n'est pas la faute du site.
        if (reponse.cause === 'echeance' || (reponse.avantEnvoi && (saut === 0 || reponse.cause === 'budget'))) {
          return { statut: 'refuse', cause: reponse.cause, ...TOUT_PERMIS }
        }
        // Délai dépassé ou réseau coupé : la page ne répondrait pas mieux, et
        // la demander coûterait un second délai.
        if (reponse.cause === 'timeout' || reponse.cause === 'reseau') return injoignable(origine, reponse.cause, reponse.cause)
        return injoignable(origine, reponse.cause)
      }
      if (REDIRECTIONS.has(reponse.statut)) {
        const suivante = reponse.location ? urlAutorisee(reponse.location, url) : null
        if (!suivante || vues.has(suivante.href)) return injoignable(origine, 'redirections')
        vues.add(suivante.href)
        url = suivante
        continue
      }
      if (reponse.defi || reponse.statut === 403 || reponse.statut === 429) {
        // robots.txt redirigé vers une origine qui nous refuse : ses pages y
        // mèneront aussi.
        bloquer(origine, reponse.defi ? 'defi' : `http_${reponse.statut}`)
        return { statut: 'waf', ...TOUT_PERMIS }
      }
      if (reponse.statut >= 200 && reponse.statut < 300) return { statut: 'lu', ...analyserRobots(reponse.texte) }
      // RFC 9309 : un robots.txt absent (4xx) permet tout ; un serveur en
      // panne (5xx) interdit tout.
      if (reponse.statut >= 400 && reponse.statut < 500) return { statut: 'absent', ...TOUT_PERMIS }
      return injoignable(origine, `http_${reponse.statut}`, 'robots')
    }
    return injoignable(origine, 'redirections')
  }

  function robotsDe(origine) {
    if (!robotsParOrigine.has(origine)) robotsParOrigine.set(origine, chargerRobots(origine))
    return robotsParOrigine.get(origine)
  }

  async function lireSansCompter(adresse, types) {
    let url = urlAutorisee(adresse)
    if (!url) return { ok: false, cause: 'hote_prive' }
    const vues = new Set()
    for (let saut = 0; ; saut += 1) {
      if (saut > SAUTS_MAX || vues.has(url.href)) return { ok: false, cause: 'redirections' }
      vues.add(url.href)
      const origine = url.origin
      if (originesBloquees.has(origine)) return { ok: false, cause: 'waf' }
      if (restant() <= 0) return { ok: false, cause: 'echeance' }
      const regles = await robotsDe(origine)
      if (regles.statut === 'refuse' || regles.statut === 'injoignable') return { ok: false, cause: regles.cause }
      if (regles.statut === 'waf' || originesBloquees.has(origine)) return { ok: false, cause: 'waf' }
      if (!robotsAutorise(regles.regles, url.pathname + url.search)) return { ok: false, cause: 'robots' }
      const pages = pagesParOrigine.get(origine) || 0
      if (regles.limite && pages >= PAGES_ORIGINE_LIMITEE) return { ok: false, cause: 'budget' }
      pagesParOrigine.set(origine, pages + 1)
      const reponse = await requete(url, { types, delaiMs: regles.delaiMs })
      if (reponse.avantEnvoi) pagesParOrigine.set(origine, (pagesParOrigine.get(origine) || 1) - 1)
      if (reponse.cause) return { ok: false, cause: reponse.cause }
      if (REDIRECTIONS.has(reponse.statut)) {
        if (!reponse.location) return { ok: false, cause: 'http' }
        const suivante = urlAutorisee(reponse.location, url)
        if (!suivante) return { ok: false, cause: 'hote_prive' }
        url = suivante
        continue
      }
      // Déjà bloquée par `envoyer`, avant que la file de l'hôte n'avance.
      if (reponse.defi || reponse.statut === 403 || reponse.statut === 429) return { ok: false, cause: 'waf' }
      if (reponse.statut < 200 || reponse.statut >= 300) return { ok: false, cause: 'http' }
      const lue = { ok: true, url: url.href, statut: reponse.statut, type: reponse.type, texte: reponse.texte }
      return reponse.tronque ? { ...lue, tronque: true } : lue
    }
  }

  async function lire(adresse, { types = ['html'] } = {}) {
    const resultat = await lireSansCompter(adresse, Array.isArray(types) && types.length ? types : ['html'])
    if (!resultat.ok) compteurs.causes[resultat.cause] = (compteurs.causes[resultat.cause] || 0) + 1
    return resultat
  }

  /** Règles de l'origine pour notre robot ; `autorise(chemin)` les applique. */
  async function robots(origine) {
    const url = urlAutorisee(origine)
    if (!url) return { statut: 'refuse', cause: 'hote_prive', ...TOUT_PERMIS, autorise: () => false }
    const regles = await robotsDe(url.origin)
    const lisible = !['refuse', 'waf', 'injoignable'].includes(regles.statut)
    return {
      statut: regles.statut,
      cause: regles.cause || null,
      delaiMs: regles.delaiMs,
      limite: regles.limite,
      sitemaps: [...regles.sitemaps],
      autorise: (chemin) => lisible && robotsAutorise(regles.regles, chemin),
    }
  }

  /** Plans de site déclarés dans robots.txt (lignes « Sitemap: »), rien de deviné. */
  async function sitemaps(origine) {
    return (await robots(origine)).sitemaps
  }

  function stats() {
    return {
      requetes: compteurs.requetes,
      octets: compteurs.octets,
      causes: { ...compteurs.causes },
      hotes: hotesContactes.size,
      robotsInjoignables: compteurs.robotsInjoignables,
    }
  }

  return { lire, robots, sitemaps, stats }
}
