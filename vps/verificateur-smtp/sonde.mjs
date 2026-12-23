// Sonde de faisabilité, lancée une fois à la main sur le VPS avant d'ouvrir le
// service : les serveurs des entreprises visées répondent-ils à notre IP, et
// comment ?
//
// Pour chaque domaine, une seule adresse tirée au hasard est sondée, jamais
// celle d'une personne. Le rapport dit par hébergeur si le serveur est
// joignable, s'il accepte tout (catch-all), s'il pratique le greylisting ou
// s'il bloque notre IP. Il vérifie aussi l'identité de l'IP : PTR, résolution
// inverse confirmée (FCrDNS) et présence sur trois listes noires.
//
// Usage : node sonde.mjs domaine1.fr domaine2.fr …   ou   node sonde.mjs --fichier domaines.txt
// Variables : IP_PUBLIQUE (obligatoire), HELO_NAME, MAIL_FROM. Rapport Markdown sur la sortie standard.
import { promises as dnsPromises } from 'node:dns'
import { readFile } from 'node:fs/promises'
import { connect as connecterTcpNode, isIP } from 'node:net'
import { resolve as resoudreChemin } from 'node:path'
import { pathToFileURL } from 'node:url'
import { classerFournisseur } from './classement.mjs'
import { HELO_DEFAUT, estNomDHote, ipInterdite, sonderBoites } from './smtp.mjs'

export const LISTES_NOIRES = Object.freeze(['zen.spamhaus.org', 'b.barracudacentral.org', 'bl.spamcop.net'])
// Hostinger n'admet que 5 connexions par minute sur le port 25 : 30 s entre
// deux domaines, et une pause de deux minutes après un domaine muet.
const ESPACEMENT_MS = 30_000
const PAUSE_SANS_REPONSE_MS = 120_000
const DOMAINES_MAX = 200
const MX_ESSAYES_MAX = 2
const SANS_REPONSE = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN'])

/** Domaines lus sur la ligne de commande ou dans un fichier (un par ligne, « # » pour commenter). */
export async function lireDomaines(args, lireFichier = (chemin) => readFile(chemin, 'utf8')) {
  const bruts = []
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--fichier' || args[i] === '-f') {
      const contenu = await lireFichier(args[i + 1])
      bruts.push(...contenu.split(/\r?\n/).map((ligne) => ligne.replace(/#.*/, '')))
      i += 1
    } else {
      bruts.push(args[i])
    }
  }
  const domaines = bruts.map((domaine) => String(domaine || '').trim().toLowerCase()).filter(estNomDHote)
  return [...new Set(domaines)].slice(0, DOMAINES_MAX)
}

/** Une ligne du rapport pour un domaine. */
export async function sonderDomaine(domaine, dependances) {
  const { resoudreMx, resoudreA, sonder = sonderBoites, connecterTcp = connecterTcpNode, heloName, mailFrom = '' } = dependances
  const ligne = { domaine, fournisseur: '—', mx: null, joignable: false, catchAll: null, greylisting: false, bloque: false, etape: '', reponse: '' }
  let enregistrements = []
  try {
    enregistrements = await resoudreMx(domaine)
  } catch (erreur) {
    return { ...ligne, etape: SANS_REPONSE.has(erreur?.code) ? 'aucun MX' : 'DNS en échec' }
  }
  const hotes = [...new Set((enregistrements || [])
    .map((enregistrement) => ({
      hote: String(enregistrement?.exchange || '').trim().toLowerCase().replace(/\.$/, ''),
      priorite: Number(enregistrement?.priority ?? enregistrement?.preference ?? 0),
    }))
    .filter((enregistrement) => estNomDHote(enregistrement.hote))
    .sort((a, b) => a.priorite - b.priorite)
    .map((enregistrement) => enregistrement.hote))].slice(0, MX_ESSAYES_MAX)
  if (!hotes.length) return { ...ligne, etape: 'aucun MX' }
  ligne.mx = hotes[0]
  ligne.fournisseur = classerFournisseur(hotes[0])

  const ips = new Map()
  for (const hote of hotes) {
    try {
      const liste = await resoudreA(hote)
      if (liste.some(ipInterdite)) return { ...ligne, etape: 'MX vers une adresse privée, ignoré' }
      if (liste.length) ips.set(hote, liste[0])
    } catch {
      // MX sans IPv4 : le suivant.
    }
  }
  const retenus = hotes.filter((hote) => ips.has(hote))
  if (!retenus.length) return { ...ligne, etape: 'MX sans IPv4' }

  const bilan = await sonder({
    mx: retenus,
    adresses: [],
    domaine,
    heloName,
    mailFrom,
    connecter: (hote) => connecterTcp({ host: ips.get(hote), port: 25 }),
  })
  const derniere = bilan.temoin || bilan.refus
  return {
    ...ligne,
    joignable: Boolean(bilan.mx),
    catchAll: bilan.catchAll,
    greylisting: [450, 451].includes(derniere?.code),
    bloque: Boolean(bilan.bloque),
    etape: bilan.erreur || 'rcpt',
    reponse: derniere ? [derniere.code, derniere.enhanced, derniere.texte].filter(Boolean).join(' ') : '',
  }
}

async function consulterListe(ip, zone, resolve4) {
  const nom = `${ip.split('.').reverse().join('.')}.${zone}`
  try {
    const reponses = await resolve4(nom)
    // 127.255.255.x : la liste refuse de répondre (résolveur public, quota), ce n'est pas une inscription.
    if (reponses.every((reponse) => reponse.startsWith('127.255.255.'))) return `refus de répondre (${reponses.join(', ')})`
    return `listée (${reponses.join(', ')})`
  } catch (erreur) {
    return SANS_REPONSE.has(erreur?.code) ? 'non listée' : 'indéterminé'
  }
}

/** PTR, FCrDNS, concordance avec le nom HELO et listes noires pour l'IP du serveur. */
export async function verifierIp(ip, heloName, { reverse, resolve4, resolve4Public = resolve4 }) {
  let noms = []
  try {
    noms = (await reverse(ip)).map((nom) => String(nom).toLowerCase().replace(/\.$/, ''))
  } catch {
    noms = []
  }
  const confirmes = []
  for (const nom of noms) {
    try {
      // Résolveur public : sur le VPS, /etc/hosts fait pointer son propre nom
      // vers 127.0.1.1, ce qui ferait croire à tort à une identité cassée.
      if ((await resolve4Public(nom)).includes(ip)) confirmes.push(nom)
    } catch {
      // Nom sans retour vers l'IP : non confirmé.
    }
  }
  const listes = []
  for (const zone of LISTES_NOIRES) listes.push({ zone, resultat: await consulterListe(ip, zone, resolve4) })
  return { ptr: noms, fcrdns: confirmes.length > 0, heloConfirme: confirmes.includes(heloName), listes }
}

const cellule = (valeur) => String(valeur ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ')
const ouiNon = (valeur) => (valeur === true ? 'oui' : valeur === false ? 'non' : '?')

export function rapportMarkdown({ date, ip, heloName, verification, lignes }) {
  const sortie = [
    '# Sonde SMTP — faisabilité',
    '',
    `Date : ${date} · IP : ${ip} · HELO : ${heloName}`,
    '',
    '## Identité de l’IP',
    '',
    `- PTR : ${verification.ptr.length ? verification.ptr.join(', ') : 'aucun'}`,
    `- FCrDNS (le PTR revient vers l’IP) : ${ouiNon(verification.fcrdns)}`,
    `- Nom HELO confirmé par le PTR : ${ouiNon(verification.heloConfirme)}`,
    '',
    '| Liste noire | Résultat |',
    '|---|---|',
    ...verification.listes.map(({ zone, resultat }) => `| ${cellule(zone)} | ${cellule(resultat)} |`),
    '',
    '## Par hébergeur',
    '',
    '| Hébergeur | Domaines | Joignables | Catch-all | Greylisting | Bloqué |',
    '|---|---|---|---|---|---|',
  ]
  const groupes = new Map()
  for (const ligne of lignes) {
    if (!groupes.has(ligne.fournisseur)) groupes.set(ligne.fournisseur, [])
    groupes.get(ligne.fournisseur).push(ligne)
  }
  for (const [fournisseur, groupe] of [...groupes].sort((a, b) => b[1].length - a[1].length)) {
    const compter = (test) => groupe.filter(test).length
    sortie.push(`| ${cellule(fournisseur)} | ${groupe.length} | ${compter((l) => l.joignable)} | ${compter((l) => l.catchAll === true)} | ${compter((l) => l.greylisting)} | ${compter((l) => l.bloque)} |`)
  }
  sortie.push(
    '',
    '## Par domaine',
    '',
    '| Domaine | Hébergeur | MX | Joignable | Catch-all | Greylisting | Bloqué | Arrêt | Réponse |',
    '|---|---|---|---|---|---|---|---|---|',
    ...lignes.map((l) => `| ${[l.domaine, l.fournisseur, l.mx || '—', ouiNon(l.joignable), ouiNon(l.catchAll), ouiNon(l.greylisting), ouiNon(l.bloque), l.etape, l.reponse].map(cellule).join(' | ')} |`),
    '',
  )
  return sortie.join('\n')
}

const attendre = (ms) => new Promise((resoudre) => setTimeout(resoudre, ms))

async function principal() {
  const domaines = await lireDomaines(process.argv.slice(2))
  if (!domaines.length) {
    console.error('Usage : node sonde.mjs domaine1.fr domaine2.fr …  ou  node sonde.mjs --fichier domaines.txt')
    process.exit(2)
  }
  const ip = String(process.env.IP_PUBLIQUE || '').trim()
  if (isIP(ip) !== 4) {
    console.error('IP_PUBLIQUE manquante ou invalide (IPv4 publique du VPS).')
    process.exit(2)
  }
  const heloName = process.env.HELO_NAME || HELO_DEFAUT
  const mailFrom = process.env.MAIL_FROM || ''
  const publique = new dnsPromises.Resolver()
  publique.setServers(['1.1.1.1', '8.8.8.8'])
  const dns = {
    reverse: (adresse) => dnsPromises.reverse(adresse),
    resolve4: (nom) => dnsPromises.resolve4(nom),
    resolve4Public: (nom) => publique.resolve4(nom),
    resolveMx: (nom) => dnsPromises.resolveMx(nom),
  }
  const verification = await verifierIp(ip, heloName, dns)
  const lignes = []
  for (const [rang, domaine] of domaines.entries()) {
    // La sonde ne doit ni abîmer l'IP ni entretenir le bridage de Hostinger.
    const precedente = lignes.at(-1)
    if (rang > 0) await attendre(precedente?.mx && !precedente.joignable ? PAUSE_SANS_REPONSE_MS : ESPACEMENT_MS)
    lignes.push(await sonderDomaine(domaine, { resoudreMx: dns.resolveMx, resoudreA: dns.resolve4, heloName, mailFrom }))
    console.error(`${rang + 1}/${domaines.length}`)
  }
  process.stdout.write(rapportMarkdown({ date: new Date().toISOString(), ip, heloName, verification, lignes }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resoudreChemin(process.argv[1])).href) {
  principal().catch((erreur) => {
    console.error(erreur?.message || erreur)
    process.exit(1)
  })
}
