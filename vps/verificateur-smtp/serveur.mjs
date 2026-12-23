// Service HTTP du vérificateur SMTP, sur le VPS : les fonctions Supabase ne
// peuvent pas ouvrir le port 25, elles demandent donc ici.
//
// Une demande porte un domaine et jusqu'à quatre de ses adresses. Le service
// résout les MX, refuse tout MX qui pointe vers un réseau privé, respecte le
// débit du limiteur puis dialogue avec le serveur du domaine sans jamais
// envoyer de message. Les journaux ne gardent que le domaine, des comptes et
// une durée : jamais une adresse.
import { createHash, timingSafeEqual } from 'node:crypto'
import { promises as dnsPromises } from 'node:dns'
import { createServer } from 'node:http'
import { connect as connecterTcpNode } from 'node:net'
import { resolve as resoudreChemin } from 'node:path'
import { pathToFileURL } from 'node:url'
import { classerFournisseur, conclure } from './classement.mjs'
import { creerLimiteur } from './limiteur.mjs'
import { CANDIDATS_MAX, HELO_DEFAUT, decouperAdresse, estNomDHote, ipInterdite, sonderBoites } from './smtp.mjs'

const CORPS_MAX = 2048
// Chaque MX essayé est une connexion au port 25, comptée par Hostinger
// (5 par minute) : un seul secours suffit.
const MX_ESSAYES_MAX = 2
// Aucun MX n'a répondu : le plus probable est notre propre bridage sortant.
const PAUSE_SANS_REPONSE_MS = 120_000
const PORT_SMTP = 25
// Bannière retenue jusqu’à 30 s par certains MX, puis le dialogue : 55 s au total.
const DELAI_GLOBAL_MS = 55_000
const DNS_SANS_REPONSE = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN'])

/** Empreinte du secret partagé ; refuse un secret absent ou trop court. */
export function verifierSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('VERIF_SECRET absent ou trop court : 32 caractères au moins.')
  }
  return createHash('sha256').update(secret).digest()
}

// Les deux côtés sont réduits à une empreinte de même longueur : la
// comparaison à temps constant ne trahit même pas la taille du secret.
function autorise(entete, empreinte) {
  const lu = /^Bearer (\S+)$/.exec(String(entete || ''))
  if (!lu) return false
  return timingSafeEqual(createHash('sha256').update(lu[1]).digest(), empreinte)
}

function refus(statut, erreur, entetes = {}) {
  return Object.assign(new Error(erreur), { statut, erreur, entetes })
}

function envoyer(res, statut, corps, entetes = {}) {
  if (res.headersSent) return
  const texte = typeof corps === 'string' ? corps : JSON.stringify(corps)
  res.writeHead(statut, {
    'Content-Type': typeof corps === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(texte),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...entetes,
  })
  res.end(texte)
}

function lireCorps(req) {
  if (Number(req.headers['content-length'] || 0) > CORPS_MAX) return Promise.reject(refus(413, 'corps_trop_gros'))
  return new Promise((resoudre, rejeter) => {
    const morceaux = []
    let taille = 0
    let fini = false
    const terminer = (erreur) => {
      if (fini) return
      fini = true
      req.off('data', surDonnees)
      if (erreur) rejeter(erreur)
      else resoudre(Buffer.concat(morceaux).toString('utf8'))
    }
    const surDonnees = (morceau) => {
      taille += morceau.length
      if (taille <= CORPS_MAX) morceaux.push(morceau)
      // Le reste est lu et jeté par Node après la réponse.
      else terminer(refus(413, 'corps_trop_gros'))
    }
    req.on('data', surDonnees)
    req.on('end', () => terminer())
    req.on('error', () => terminer(refus(400, 'corps_illisible')))
    // Connexion coupée avant la fin du corps : la demande se conclut quand
    // même, ligne de journal comprise.
    req.on('close', () => terminer(refus(400, 'corps_illisible')))
  })
}

function lireDemande(brut) {
  let corps
  try {
    corps = JSON.parse(brut)
  } catch {
    throw refus(400, 'json_invalide')
  }
  const domaine = typeof corps?.domaine === 'string' ? corps.domaine.trim().toLowerCase() : ''
  if (!estNomDHote(domaine)) throw refus(400, 'domaine_invalide')
  if (!Array.isArray(corps.adresses) || !corps.adresses.length || corps.adresses.length > CANDIDATS_MAX) {
    throw refus(400, 'adresses_invalides')
  }
  const adresses = []
  for (const brute of corps.adresses) {
    const email = typeof brute === 'string' ? brute.trim().toLowerCase() : ''
    const parties = decouperAdresse(email)
    if (!parties) throw refus(400, 'adresse_invalide')
    if (parties.domaine !== domaine) throw refus(400, 'adresse_hors_domaine')
    if (!adresses.includes(email)) adresses.push(email)
  }
  return { domaine, adresses }
}

// Clés du limiteur pour une session. Un hébergeur connu regroupe tous ses MX.
// Sinon, le domaine du MX (les filtres mutualisés donnent un nom par client :
// mx0a-….pphosted.com) et l'IP jointe (hébergement mutualisé où le MX porte le
// nom de l'entreprise). Deux étiquettes suffisent : regrouper trop ne fait
// que ralentir.
function clesDeDebit(fournisseur, hote, ip) {
  if (fournisseur !== 'autre') return [fournisseur]
  return [`domaine:${hote.split('.').slice(-2).join('.')}`, `ip:${ip}`]
}

function trierMx(enregistrements) {
  const vus = new Set()
  return (Array.isArray(enregistrements) ? enregistrements : [])
    .map((enregistrement) => ({
      hote: String(enregistrement?.exchange || '').trim().toLowerCase().replace(/\.$/, ''),
      priorite: Number(enregistrement?.priority ?? enregistrement?.preference ?? 0),
    }))
    // Un MX nul (« . », RFC 7505) ou une IP écrite à la place d'un nom est écarté.
    .filter((enregistrement) => estNomDHote(enregistrement.hote))
    .sort((a, b) => a.priorite - b.priorite)
    .map((enregistrement) => enregistrement.hote)
    .filter((hote) => !vus.has(hote) && vus.add(hote))
    .slice(0, MX_ESSAYES_MAX)
}

// Chaque attente est bornée par l'échéance globale de la demande. L'appel
// n'est lancé que s'il reste du temps, et sa promesse est toujours suivie :
// une résolution DNS abandonnée qui échouerait plus tard deviendrait un rejet
// non géré, Node arrêterait le processus et le limiteur, qui vit en mémoire,
// repartirait de zéro.
function avant(lancer, echeance, surDelai = () => {}) {
  const reste = echeance - Date.now()
  if (reste <= 0) {
    surDelai()
    return Promise.reject(refus(504, 'delai'))
  }
  const promesse = Promise.resolve().then(lancer)
  promesse.catch(() => {})
  let minuterie
  const delai = new Promise((_, rejeter) => {
    minuterie = setTimeout(() => { surDelai(); rejeter(refus(504, 'delai')) }, reste)
  })
  return Promise.race([promesse, delai]).finally(() => clearTimeout(minuterie))
}

/**
 * Fabrique le serveur HTTP sans l'ouvrir. Tout ce qui touche le réseau est
 * injectable pour que les tests ne résolvent ni ne joignent rien.
 */
export function createServeur(options = {}) {
  const {
    secret,
    resoudreMx = (domaine) => dnsPromises.resolveMx(domaine),
    resoudreA = (hote) => dnsPromises.resolve4(hote),
    sonder = sonderBoites,
    limiteur = creerLimiteur({ maintenant: Date.now }),
    connecterTcp = connecterTcpNode,
    heloName = HELO_DEFAUT,
    mailFrom = '',
    delaiGlobalMs = DELAI_GLOBAL_MS,
    journal = (ligne) => console.log(ligne),
  } = options
  const empreinte = verifierSecret(secret)
  if (!estNomDHote(heloName)) throw new Error('HELO_NAME invalide.')
  if (mailFrom !== '' && !decouperAdresse(mailFrom)) throw new Error('MAIL_FROM invalide.')

  async function verifier({ domaine, adresses }, echeance) {
    let enregistrements
    try {
      enregistrements = await avant(() => resoudreMx(domaine), echeance)
    } catch (erreur) {
      if (erreur?.statut) throw erreur
      throw DNS_SANS_REPONSE.has(erreur?.code) ? refus(422, 'sans_mx') : refus(503, 'dns_indisponible')
    }
    const hotes = trierMx(enregistrements)
    if (!hotes.length) throw refus(422, 'sans_mx')

    const ips = new Map()
    for (const hote of hotes) {
      let liste
      try {
        liste = await avant(() => resoudreA(hote), echeance)
      } catch (erreur) {
        if (erreur?.statut) throw erreur
        continue
      }
      if (!Array.isArray(liste)) continue
      // On se connecte ensuite à cette IP-là, pas au nom : une seconde
      // résolution pourrait pointer ailleurs (rebinding).
      if (liste.some(ipInterdite)) throw refus(400, 'mx_interdit')
      if (liste.length) ips.set(hote, liste[0])
    }
    const retenus = hotes.filter((hote) => ips.has(hote))
    if (!retenus.length) throw refus(422, 'sans_mx')

    const fournisseur = classerFournisseur(retenus[0])
    const cles = clesDeDebit(fournisseur, retenus[0], ips.get(retenus[0]))
    const permis = limiteur.autoriser(cles)
    if (!permis.ok) {
      throw refus(429, 'trop_tot', { 'Retry-After': String(Math.max(1, Math.ceil(permis.attendreMs / 1000))) })
    }
    limiteur.noter(cles)

    const controle = new AbortController()
    const bilan = await avant(
      () => sonder({
        mx: retenus,
        adresses,
        domaine,
        heloName,
        mailFrom,
        // Port 25 et IP vérifiée, quoi que demande l'appelant.
        connecter: (hote) => connecterTcp({ host: ips.get(hote), port: PORT_SMTP }),
        signal: controle.signal,
      }),
      echeance,
      () => { controle.abort(); limiteur.penaliser?.(PAUSE_SANS_REPONSE_MS) },
    )
    if (!bilan?.mx) limiteur.penaliser?.(PAUSE_SANS_REPONSE_MS)
    const parEmail = new Map((bilan?.resultats || []).map((resultat) => [resultat.email, resultat]))
    const catchAll = typeof bilan?.catchAll === 'boolean' ? bilan.catchAll : null
    return {
      domaine,
      fournisseur,
      catchAll,
      joignable: Boolean(bilan?.mx),
      resultats: adresses.map((email) => ({ email, conclusion: conclure({ catchAll, etat: parEmail.get(email)?.etat }) })),
      bloque: Boolean(bilan?.bloque),
    }
  }

  async function traiter(req, res) {
    const debut = Date.now()
    const chemin = new URL(req.url || '/', 'http://local').pathname
    if (chemin === '/sante') {
      if (req.method === 'GET' || req.method === 'HEAD') return envoyer(res, 200, 'ok')
      return envoyer(res, 405, { erreur: 'methode' }, { Allow: 'GET' })
    }
    if (chemin !== '/verifier') return envoyer(res, 404, { erreur: 'introuvable' })
    if (req.method !== 'POST') return envoyer(res, 405, { erreur: 'methode' }, { Allow: 'POST' })

    const trace = { domaine: null, adresses: 0, valides: 0, invalides: 0, catchAll: 0, inconnues: 0, bloque: false }
    let statut = 500
    try {
      if (!autorise(req.headers.authorization, empreinte)) throw refus(401, 'non_autorise', { 'WWW-Authenticate': 'Bearer' })
      const demande = lireDemande(await lireCorps(req))
      trace.domaine = demande.domaine
      trace.adresses = demande.adresses.length
      const reponse = await verifier(demande, debut + delaiGlobalMs)
      for (const { conclusion } of reponse.resultats) {
        if (conclusion === 'valide') trace.valides += 1
        else if (conclusion === 'invalide') trace.invalides += 1
        else if (conclusion === 'catch_all') trace.catchAll += 1
        else trace.inconnues += 1
      }
      trace.bloque = reponse.bloque
      statut = 200
      envoyer(res, 200, reponse)
    } catch (erreur) {
      statut = erreur?.statut || 500
      envoyer(res, statut, { erreur: erreur?.statut ? erreur.erreur : 'interne' }, erreur?.entetes)
    } finally {
      journal(JSON.stringify({ ...trace, statut, ms: Date.now() - debut }))
    }
  }

  // L'échéance de la demande court dès son arrivée : un corps de 2 Ko n'a
  // aucune raison de prendre plus de 10 s, bien avant les 25 s.
  const serveur = createServer({ headersTimeout: 10_000, requestTimeout: 10_000, connectionsCheckingInterval: 1000 }, (req, res) => {
    traiter(req, res).catch(() => envoyer(res, 500, { erreur: 'interne' }))
  })
  serveur.keepAliveTimeout = 5_000
  return serveur
}

function demarrer() {
  let serveur
  try {
    serveur = createServeur({
      secret: process.env.VERIF_SECRET,
      heloName: process.env.HELO_NAME || HELO_DEFAUT,
      mailFrom: process.env.MAIL_FROM || '',
    })
  } catch (erreur) {
    console.error(erreur.message)
    process.exit(1)
  }
  const port = Number(process.env.PORT || 8787)
  serveur.listen(port, '0.0.0.0', () => console.log(JSON.stringify({ demarre: true, port })))
  const arreter = () => serveur.close(() => process.exit(0))
  process.on('SIGTERM', arreter)
  process.on('SIGINT', arreter)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resoudreChemin(process.argv[1])).href) demarrer()
