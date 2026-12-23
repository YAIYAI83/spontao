// Dialogue SMTP minimal pour savoir si une boîte existe, sans jamais envoyer
// de message.
//
// On se présente (EHLO), on annonce un expéditeur (MAIL FROM), puis on demande
// au serveur du domaine s'il accepterait chaque destinataire (RCPT TO). Sa
// réponse suffit : on ne va jamais jusqu'à DATA, aucun message ne part. Une
// adresse tirée au hasard passe d'abord : si le serveur l'accepte aussi, il
// accepte tout (catch-all) et son « oui » ne prouve rien.
import { randomBytes } from 'node:crypto'
import { connect as connecterTcp, isIP } from 'node:net'
import { connect as connecterTlsNode } from 'node:tls'
import { classerReponse } from './classement.mjs'

export const HELO_DEFAUT = 'verif.spontao.example'
export const CANDIDATS_MAX = 4
const PORT_SMTP = 25
// La RFC 5321 (§ 4.5.3.1.5) borne une ligne de réponse à 512 octets ; on
// tolère la limite d'une ligne de texte (1000), jamais davantage.
const LIGNE_MAX = 1000
const REPONSE_MAX = 8192
const LIGNES_MAX = 64
// Sans PIPELINING, une seule réponse est attendue à la fois.
const REPONSES_EN_ATTENTE_MAX = 8
const TEXTE_LU_MAX = 1024
const TEXTE_MAX = 120
const QUIT_MS = 3000
const ENRICHI = /^([245]\.\d{1,3}\.\d{1,3})(?=\s|$)/
const SEPARATEURS = /([\s<>"'()[\],;:]+)/
const ETIQUETTE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const LOCALE = /^[a-z0-9._%+-]{1,64}$/

// Plages qu'un MX public n'a aucune raison d'utiliser. Les joindre ferait du
// vérificateur un scanner du réseau interne.
const PLAGES_INTERDITES = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]

/** Nom d'hôte public en minuscules, au moins deux étiquettes, jamais une IP. */
export function estNomDHote(nom) {
  const texte = String(nom || '')
  if (!texte || texte.length > 253 || isIP(texte)) return false
  const etiquettes = texte.split('.')
  if (etiquettes.length < 2 || !etiquettes.every((etiquette) => ETIQUETTE.test(etiquette))) return false
  return /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(etiquettes.at(-1))
}

/** { locale, domaine } d'une adresse en minuscules, ou null si elle n'est pas sûre à écrire dans une commande. */
export function decouperAdresse(email) {
  const texte = String(email || '')
  const arobase = texte.lastIndexOf('@')
  if (arobase <= 0) return null
  const locale = texte.slice(0, arobase)
  const domaine = texte.slice(arobase + 1)
  if (!LOCALE.test(locale) || locale.startsWith('.') || locale.endsWith('.') || locale.includes('..')) return null
  return estNomDHote(domaine) ? { locale, domaine } : null
}

function versEntier(ip) {
  return ip.split('.').reduce((total, octet) => total * 256 + Number(octet), 0)
}

/** Vrai pour toute adresse qui n'est pas une IPv4 publique. */
export function ipInterdite(ip) {
  if (isIP(String(ip || '')) !== 4) return true
  const valeur = versEntier(ip)
  return PLAGES_INTERDITES.some(([base, bits]) => {
    const debut = versEntier(base)
    return valeur >= debut && valeur < debut + 2 ** (32 - bits)
  })
}

/**
 * Seul chemin d'écriture vers le serveur distant. Refuse DATA et BDAT : ce
 * vérificateur ne transmet jamais de message, même par erreur de code.
 */
export function verifierCommande(commande) {
  const texte = String(commande)
  if (/[\r\n\0]/.test(texte)) throw new Error('Commande SMTP refusée : saut de ligne injecté.')
  if (/^\s*(DATA|BDAT)\b/i.test(texte)) throw new Error('Commande SMTP refusée : DATA interdit, aucun message ne part d’ici.')
  return texte
}

function erreurDeSession(code) {
  const erreur = new Error(code)
  erreur.code = code
  erreur.session = true
  return erreur
}

function ignorer() {}

function assembler(lignes) {
  const enrichi = ENRICHI.exec(lignes[0].texte)
  return { code: lignes.at(-1).code, enhanced: enrichi ? enrichi[1] : null, lignes: lignes.map((ligne) => ligne.texte) }
}

// Au-delà de max, le dernier mot entamé part aussi : une moitié d'adresse,
// privée de son « @ », échapperait au masque.
function couper(texte, max) {
  if (texte.length <= max) return texte
  let fin = max
  while (fin > 0 && !/\s/.test(texte[fin])) fin -= 1
  return texte.slice(0, fin)
}

// Tout mot qui contient « @ » est masqué en entier. Découper sur les
// séparateurs, plutôt que chercher « x@y » par expression rationnelle, garde un
// coût linéaire : une réponse hostile ne doit pas occuper le processus, qui
// sert toutes les demandes.
function masquerAdresses(texte) {
  return texte.split(SEPARATEURS).map((morceau, rang) => (rang % 2 === 0 && morceau.includes('@') ? '[adresse]' : morceau)).join('')
}

// Texte court pour le diagnostic, sans aucune adresse : les serveurs recopient
// volontiers le destinataire dans leur refus.
function nettoyer(lignes, masquer = []) {
  let texte = masquerAdresses(couper(lignes.map((ligne) => ligne.replace(ENRICHI, '').trim()).join(' '), TEXTE_LU_MAX))
  for (const locale of masquer) {
    if (locale.length < 3) continue
    texte = texte.replace(new RegExp(locale.replace(/[.*+?^${}()|[\]\\%-]/g, '\\$&'), 'gi'), '[adresse]')
  }
  return texte.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, TEXTE_MAX)
}

class Session {
  constructor(socket, timeoutMs) {
    this.timeoutMs = timeoutMs
    this.sockets = new Set()
    this.reponses = []
    this.lignes = []
    this.taille = 0
    this.tampon = ''
    this.attente = null
    this.panne = null
    this.brancher(socket)
  }

  brancher(socket) {
    this.socket = socket
    this.sockets.add(socket)
    socket.on('error', ignorer)
    this.ecouteurs = {
      data: (morceau) => this.recevoir(morceau),
      error: () => this.echouer('reseau'),
      close: () => this.echouer('ferme'),
    }
    for (const [evenement, ecouteur] of Object.entries(this.ecouteurs)) socket.on(evenement, ecouteur)
  }

  debrancher() {
    for (const [evenement, ecouteur] of Object.entries(this.ecouteurs)) this.socket.off(evenement, ecouteur)
  }

  // Une réponse multiligne (« 250-… » puis « 250 … ») ne se termine qu'à la
  // ligne sans tiret ; elle peut arriver en plusieurs morceaux TCP. Chaque
  // ligne, et la réponse entière, sont bornées avant tout traitement.
  recevoir(morceau) {
    if (this.panne) return
    this.tampon += typeof morceau === 'string' ? morceau : morceau.toString('latin1')
    let fin
    while ((fin = this.tampon.indexOf('\n')) !== -1) {
      if (fin > LIGNE_MAX) return this.echouer('reponse_trop_longue')
      const ligne = this.tampon.slice(0, fin).replace(/\r$/, '')
      this.tampon = this.tampon.slice(fin + 1)
      const lue = /^(\d{3})(?:([ -])(.*))?$/.exec(ligne)
      if (!lue) return this.echouer('reponse_illisible')
      this.lignes.push({ code: Number(lue[1]), texte: lue[3] || '' })
      this.taille += ligne.length
      if (this.lignes.length > LIGNES_MAX || this.taille > REPONSE_MAX) return this.echouer('reponse_trop_longue')
      if (lue[2] !== '-') {
        this.reponses.push(assembler(this.lignes.splice(0)))
        this.taille = 0
        if (this.reponses.length > REPONSES_EN_ATTENTE_MAX) return this.echouer('reponse_illisible')
      }
    }
    if (this.tampon.length > LIGNE_MAX) return this.echouer('reponse_trop_longue')
    this.servir()
  }

  servir() {
    if (!this.attente || !this.reponses.length) return
    const { resoudre, minuterie } = this.attente
    this.attente = null
    clearTimeout(minuterie)
    resoudre(this.reponses.shift())
  }

  echouer(code) {
    if (!this.panne) this.panne = erreurDeSession(code)
    if (this.attente) {
      const { rejeter, minuterie } = this.attente
      this.attente = null
      clearTimeout(minuterie)
      rejeter(this.panne)
    }
    return this.panne
  }

  lire() {
    return new Promise((resoudre, rejeter) => {
      if (this.reponses.length) return resoudre(this.reponses.shift())
      if (this.panne) return rejeter(this.panne)
      const minuterie = setTimeout(() => this.echouer('delai'), this.timeoutMs)
      this.attente = { resoudre, rejeter, minuterie }
    })
  }

  commande(texte) {
    verifierCommande(texte)
    if (this.panne) return Promise.reject(this.panne)
    // Une réponse arrivée sans commande désynchroniserait tout le dialogue.
    this.reponses = []
    this.socket.write(`${texte}\r\n`)
    return this.lire()
  }

  // STARTTLS (RFC 3207) : tout ce qui a été lu avant le chiffrement est oublié.
  async chiffrer(connecterTls, hote) {
    this.debrancher()
    this.reponses = []
    this.lignes = []
    this.taille = 0
    this.tampon = ''
    let securise
    try {
      securise = await new Promise((resoudre, rejeter) => {
        const minuterie = setTimeout(() => rejeter(new Error('delai')), this.timeoutMs)
        // Entre serveurs de messagerie, TLS est opportuniste : beaucoup de MX
        // présentent un certificat qui ne porte pas leur nom. Le refuser
        // n'apporterait rien, on n'échange aucun secret.
        const options = { socket: this.socket, rejectUnauthorized: false }
        if (!isIP(hote)) options.servername = hote
        const socket = connecterTls(options)
        this.sockets.add(socket)
        socket.on('error', ignorer)
        socket.once('secureConnect', () => { clearTimeout(minuterie); resoudre(socket) })
        socket.once('error', () => { clearTimeout(minuterie); rejeter(new Error('tls')) })
        socket.once('close', () => { clearTimeout(minuterie); rejeter(new Error('ferme')) })
      })
    } catch {
      throw this.echouer('starttls')
    }
    this.brancher(securise)
  }

  async quitter() {
    if (this.panne) return
    this.timeoutMs = Math.min(this.timeoutMs, QUIT_MS)
    try {
      await this.commande('QUIT')
    } catch {
      // La session se ferme de toute façon.
    }
  }

  abandonner() {
    this.echouer('annule')
    this.fermer()
  }

  fermer() {
    if (!this.panne) this.panne = erreurDeSession('ferme')
    for (const socket of this.sockets) socket.destroy()
  }
}

function extensionsDe(reponse) {
  return reponse.lignes.slice(1).map((ligne) => ligne.trim().split(/\s+/)[0].toUpperCase())
}

function refuser(bilan, etape, reponse, masquer) {
  if (classerReponse(reponse.code, reponse.enhanced, reponse.lignes.join(' ')) === 'bloque') bilan.bloque = true
  bilan.erreur = etape
  bilan.refus = { code: reponse.code, enhanced: reponse.enhanced, texte: nettoyer(reponse.lignes, masquer) }
}

async function destinataire(session, email, masquer) {
  const reponse = await session.commande(`RCPT TO:<${email}>`)
  return {
    code: reponse.code,
    enhanced: reponse.enhanced,
    texte: nettoyer(reponse.lignes, masquer),
    etat: classerReponse(reponse.code, reponse.enhanced, reponse.lignes.join(' ')),
  }
}

async function dialoguer(session, banniere, { bilan, hote, heloName, mailFrom, temoin, tls, masquer }) {
  if (banniere.code !== 220) return refuser(bilan, 'banniere', banniere, masquer)

  let accueil = await session.commande(`EHLO ${heloName}`)
  let extensions = extensionsDe(accueil)
  if (accueil.code >= 500 && accueil.code < 600) {
    accueil = await session.commande(`HELO ${heloName}`)
    extensions = []
  }
  if (accueil.code !== 250) return refuser(bilan, 'ehlo', accueil, masquer)

  if (extensions.includes('STARTTLS')) {
    const pret = await session.commande('STARTTLS')
    if (pret.code !== 220) return refuser(bilan, 'starttls', pret, masquer)
    await session.chiffrer(tls, hote)
    accueil = await session.commande(`EHLO ${heloName}`)
    if (accueil.code !== 250) return refuser(bilan, 'ehlo', accueil, masquer)
  }

  const expediteur = await session.commande(`MAIL FROM:<${mailFrom}>`)
  if (expediteur.code !== 250) return refuser(bilan, 'mail_from', expediteur, masquer)

  bilan.temoin = await destinataire(session, temoin, masquer)
  if (bilan.temoin.etat === 'accepte') bilan.catchAll = true
  else if (bilan.temoin.etat === 'inexistant') bilan.catchAll = false
  // Bloqués, on s'arrête là : insister aggraverait la réputation de l'IP.
  if (bilan.temoin.etat === 'bloque' || bilan.temoin.code === 421) {
    bilan.bloque = bilan.temoin.etat === 'bloque'
    bilan.erreur = 'rcpt'
    return
  }

  for (const resultat of bilan.resultats) {
    Object.assign(resultat, await destinataire(session, resultat.email, masquer))
    if (resultat.etat === 'bloque' || resultat.code === 421) {
      bilan.bloque = resultat.etat === 'bloque'
      bilan.erreur = 'rcpt'
      return
    }
  }
  await session.commande('RSET')
}

/**
 * Sonde jusqu'à quatre adresses d'un même domaine. Le MX suivant n'est essayé
 * que si le précédent ne répond pas (connexion refusée, délai dépassé) :
 * une réponse SMTP, même un refus, est la réponse du domaine.
 */
export async function sonderBoites(options = {}) {
  const {
    mx,
    adresses = [],
    domaine: domaineDemande = null,
    heloName,
    mailFrom = '',
    connecter = (hote, port) => connecterTcp({ host: hote, port }),
    tls = connecterTlsNode,
    timeoutMs = 10_000,
    // Google et Proofpoint retiennent parfois leur bannière une douzaine de
    // secondes face à une IP peu connue (mesuré le 01/10 depuis le VPS) : un
    // délai d'étape ordinaire les classerait à tort injoignables.
    banniereMs = 30_000,
    aleatoire = () => randomBytes(8).toString('hex'),
    signal = null,
  } = options

  const hotes = Array.isArray(mx) ? mx.map((hote) => String(hote || '').trim().toLowerCase().replace(/\.$/, '')) : []
  if (!hotes.length || !hotes.every(estNomDHote)) throw new TypeError('Serveurs MX absents ou invalides.')
  if (!estNomDHote(heloName)) throw new TypeError('Nom HELO invalide.')
  if (mailFrom !== '' && !decouperAdresse(mailFrom)) throw new TypeError('Expéditeur MAIL FROM invalide.')
  if (!Array.isArray(adresses) || adresses.length > CANDIDATS_MAX) throw new TypeError(`Au plus ${CANDIDATS_MAX} adresses.`)
  const candidats = [...new Set(adresses.map((adresse) => String(adresse || '').trim().toLowerCase()))]
  const parties = candidats.map(decouperAdresse)
  if (parties.some((partie) => !partie)) throw new TypeError('Adresse invalide.')
  const domaine = domaineDemande ? String(domaineDemande).trim().toLowerCase() : parties[0]?.domaine
  if (!estNomDHote(domaine) || parties.some((partie) => partie.domaine !== domaine)) throw new TypeError('Adresses hors du domaine sondé.')
  const locale = String(aleatoire()).toLowerCase()
  if (!/^[a-z0-9]{8,64}$/.test(locale)) throw new TypeError('Adresse témoin invalide.')

  const bilan = {
    mx: null,
    catchAll: null,
    temoin: null,
    resultats: candidats.map((email) => ({ email, code: null, enhanced: null, texte: '', etat: 'inconnu' })),
    bloque: false,
  }
  const contexte = { bilan, heloName, mailFrom, temoin: `${locale}@${domaine}`, tls, masquer: [...parties.map((partie) => partie.locale), locale] }

  for (const hote of hotes) {
    if (signal?.aborted) break
    let session = null
    const abandon = () => session?.abandonner()
    signal?.addEventListener('abort', abandon, { once: true })
    try {
      session = new Session(connecter(hote, PORT_SMTP), Math.max(timeoutMs, banniereMs))
      const banniere = await session.lire()
      session.timeoutMs = timeoutMs
      bilan.mx = hote
      await dialoguer(session, banniere, { ...contexte, hote })
      await session.quitter()
      return bilan
    } catch (erreur) {
      // Avant la bannière, c'est une panne de connexion : le MX suivant a sa chance.
      if (bilan.mx === null) continue
      if (!erreur?.session) throw erreur
      bilan.erreur = erreur.code
      return bilan
    } finally {
      signal?.removeEventListener('abort', abandon)
      session?.fermer()
    }
  }
  bilan.erreur = signal?.aborted ? 'annule' : 'injoignable'
  return bilan
}
