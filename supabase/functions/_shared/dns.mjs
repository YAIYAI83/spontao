// Résolution DNS de la recherche d'adresses : MX (le domaine accepte-t-il du
// courrier ?) et A/AAAA (l'hôte d'une page pointe-t-il vers Internet, et pas
// vers notre propre réseau ?).
//
// Même code sous Node et sous Deno : le résolveur natif est injecté quand il
// existe (Deno.resolveDns, dns.promises), sinon on passe par DNS sur HTTPS,
// Cloudflare puis Google. Une réponse DoH ne sort jamais de fetch, donc les
// tests n'ont besoin que d'un faux fetch.

const CLOUDFLARE = 'https://cloudflare-dns.com/dns-query'
const GOOGLE = 'https://dns.google/resolve'
const TYPES = Object.freeze({ MX: 15, A: 1, AAAA: 28 })
const NOM_DNS = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** Nom de domaine en minuscules, ASCII (punycode), sans point final ; null s'il ne peut pas exister. */
function nomNormalise(domaine) {
  let nom = String(domaine || '').trim().toLowerCase().replace(/\.$/, '')
  if (!nom || /[\s/@:[\]]/.test(nom)) return null
  if (/[^\x00-\x7f]/.test(nom)) {
    // Un nom accentué (« café.fr ») s'interroge sous sa forme punycode.
    try {
      nom = new URL(`http://${nom}/`).hostname
    } catch {
      return null
    }
  }
  return NOM_DNS.test(nom) && !/^[\d.]+$/.test(nom) ? nom : null
}

function sansPointFinal(nom) {
  return String(nom || '').trim().toLowerCase().replace(/\.$/, '')
}

// « 10 mx.exemple.fr. » ; un MX nul (RFC 7505) vaut « 0 . » : le domaine
// déclare n'accepter aucun courrier.
function lireMx(donnee) {
  const [priorite, hote] = String(donnee || '').trim().split(/\s+/)
  const priority = Number(priorite)
  if (!Number.isInteger(priority) || priority < 0) return null
  return { exchange: sansPointFinal(hote), priority }
}

function finirMx(lignes) {
  const utiles = lignes.filter((ligne) => ligne && ligne.exchange && ligne.exchange !== '.')
  utiles.sort((a, b) => a.priority - b.priority || a.exchange.localeCompare(b.exchange))
  return utiles.length ? { statut: 'ok', valeurs: utiles } : { statut: 'vide', valeurs: [] }
}

function finirIps(valeurs, type) {
  const forme = type === 'A' ? /^\d{1,3}(\.\d{1,3}){3}$/ : /^[0-9a-f:.]+$/i
  const ips = [...new Set(valeurs.map((ip) => String(ip || '').trim().toLowerCase()).filter((ip) => forme.test(ip) && (type === 'A' || ip.includes(':'))))]
  return ips.length ? { statut: 'ok', valeurs: ips } : { statut: 'vide', valeurs: [] }
}

function avecDelai(promesse, timeoutMs) {
  let minuterie
  const delai = new Promise((_, rejeter) => {
    minuterie = setTimeout(() => rejeter(new Error('dns_timeout')), timeoutMs)
  })
  return Promise.race([promesse, delai]).finally(() => clearTimeout(minuterie))
}

// Node distingue ENOTFOUND (le nom n'existe pas) de ENODATA (il existe, sans
// enregistrement de ce type). Deno lève NotFound (« no record found ») dans
// les deux cas : « introuvable » ne dit rien du nom, le DoH tranchera. Le
// prendre pour un NXDOMAIN écarterait un domaine sans A à l'apex, dont le
// site est sur www.
function erreurNative(erreur) {
  const code = String(erreur?.code || '')
  const message = String(erreur?.message || '')
  if (code === 'ENODATA') return 'vide'
  if (code === 'ENOTFOUND' || /\bnxdomain\b/i.test(message)) return 'nxdomain'
  if (erreur?.name === 'NotFound' || /not ?found|no records? found/i.test(message)) return 'introuvable'
  return null
}

async function parNatif(natif, nom, type, timeoutMs) {
  let brut
  try {
    brut = await avecDelai(Promise.resolve().then(() => natif(nom, type)), timeoutMs)
  } catch (erreur) {
    const statut = erreurNative(erreur)
    return statut ? { statut, valeurs: [] } : null
  }
  const lignes = Array.isArray(brut) ? brut : []
  if (type === 'MX') {
    return finirMx(lignes.map((ligne) => {
      const priority = Number(ligne?.priority ?? ligne?.preference)
      return Number.isInteger(priority) ? { exchange: sansPointFinal(ligne?.exchange), priority } : null
    }))
  }
  return finirIps(lignes, type)
}

async function parHttps(racine, nom, type, fetchImplementation, timeoutMs) {
  const url = new URL(racine)
  url.searchParams.set('name', nom)
  url.searchParams.set('type', type)
  const controle = new AbortController()
  const minuterie = setTimeout(() => controle.abort(), timeoutMs)
  try {
    const reponse = await fetchImplementation(url, {
      headers: { Accept: 'application/dns-json' },
      signal: controle.signal,
    })
    if (!reponse.ok) return null
    const charge = await reponse.json()
    // 3 = NXDOMAIN ; tout autre code non nul (SERVFAIL, REFUSED) ne dit rien du
    // domaine : on demande au fournisseur suivant.
    if (charge?.Status === 3) return { statut: 'nxdomain', valeurs: [] }
    if (charge?.Status !== 0) return null
    // La réponse peut contenir la chaîne de CNAME : on ne garde que le type demandé.
    const lignes = (Array.isArray(charge.Answer) ? charge.Answer : []).filter((ligne) => ligne?.type === TYPES[type])
    if (type === 'MX') return finirMx(lignes.map((ligne) => lireMx(ligne.data)))
    return finirIps(lignes.map((ligne) => ligne.data), type)
  } catch {
    return null
  } finally {
    clearTimeout(minuterie)
  }
}

/**
 * Résolveur à mémoire : le même nom demandé deux fois, même en parallèle, ne
 * part qu'une fois. Il vit le temps d'une recherche ; un échec y reste aussi,
 * pour ne pas relancer trois fournisseurs à chaque page.
 */
export function creerResolveurDns({ fetchImplementation = fetch, natif = null, timeoutMs = 2500 } = {}) {
  const memoire = new Map()

  async function resoudre(nom, type) {
    let introuvable = false
    if (typeof natif === 'function') {
      const reponse = await parNatif(natif, nom, type, timeoutMs)
      if (reponse?.statut === 'introuvable') introuvable = true
      else if (reponse) return reponse
    }
    for (const racine of [CLOUDFLARE, GOOGLE]) {
      const reponse = await parHttps(racine, nom, type, fetchImplementation, timeoutMs)
      if (reponse) return reponse
    }
    // Sans DoH pour trancher, « aucun enregistrement de ce type » reste vrai,
    // que le nom existe ou non.
    return { statut: introuvable ? 'vide' : 'echec', valeurs: [] }
  }

  function demander(domaine, type) {
    const nom = nomNormalise(domaine)
    if (!nom) return Promise.resolve({ statut: 'nxdomain', valeurs: [] })
    const cle = `${type} ${nom}`
    if (!memoire.has(cle)) memoire.set(cle, resoudre(nom, type))
    return memoire.get(cle)
  }

  return {
    mx: (domaine) => demander(domaine, 'MX'),
    a: (domaine) => demander(domaine, 'A'),
    aaaa: (domaine) => demander(domaine, 'AAAA'),
  }
}

/**
 * Compatibilité avec le code v1 (`resoudreMx`) : la liste des MX, vide si le
 * domaine n'existe pas ou refuse le courrier ; une erreur si le DNS n'a pas
 * répondu, pour ne pas confondre « pas de courrier » et « on ne sait pas ».
 */
export function resoudreMxDepuis(resolveur) {
  return async (domaine) => {
    const reponse = await resolveur.mx(domaine)
    if (reponse.statut === 'ok') return reponse.valeurs.map(({ exchange, priority }) => ({ exchange, priority }))
    if (reponse.statut === 'nxdomain' || reponse.statut === 'vide') return []
    throw new Error('dns_echec')
  }
}

function octetsIpv4(ip) {
  const parties = String(ip).split('.')
  if (parties.length !== 4) return null
  // Pas de zéro en tête : « 010 » se lit en octal chez certains, on refuse.
  if (!parties.every((partie) => /^(0|[1-9]\d{0,2})$/.test(partie))) return null
  const octets = parties.map(Number)
  return octets.every((octet) => octet <= 255) ? octets : null
}

function ipv4Publique([a, b, c]) {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false // local, privé, boucle, multidiffusion, réservé, diffusion
  if (a === 100 && b >= 64 && b <= 127) return false // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return false // lien local, dont les métadonnées des clouds
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false // IETF, documentation
  if (a === 192 && b === 88 && c === 99) return false // relais 6to4
  if (a === 198 && (b === 18 || b === 19)) return false // bancs d'essai
  if (a === 198 && b === 51 && c === 100) return false
  if (a === 203 && b === 0 && c === 113) return false
  return true
}

// Huit groupes de 16 bits, IPv4 finale admise (« ::ffff:10.0.0.1 ») ; null si
// illisible. Un identifiant de zone (« %eth0 ») n'existe que sur le lien local.
function groupesIpv6(ip) {
  let texte = String(ip).trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!texte.includes(':') || texte.includes('%')) return null
  let fin = []
  const v4 = texte.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/)
  if (v4) {
    const octets = octetsIpv4(v4[2])
    if (!octets) return null
    fin = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]]
    texte = v4[1].endsWith('::') ? v4[1] : v4[1].slice(0, -1)
  }
  const morceaux = texte.split('::')
  if (morceaux.length > 2) return null
  const lire = (morceau) => (morceau ? morceau.split(':') : [])
  const gauche = lire(morceaux[0])
  const droite = morceaux.length === 2 ? lire(morceaux[1]) : []
  if (![...gauche, ...droite].every((groupe) => /^[0-9a-f]{1,4}$/.test(groupe))) return null
  const connus = gauche.length + droite.length + fin.length
  if (morceaux.length === 1 ? connus !== 8 : connus > 7) return null
  const zeros = Array(8 - connus).fill(0)
  return [...gauche.map((g) => parseInt(g, 16)), ...zeros, ...droite.map((g) => parseInt(g, 16)), ...fin]
}

/**
 * L'adresse IP est-elle joignable sur Internet ? Faux pour tout ce qui mène à
 * un réseau privé, local ou réservé, et pour tout ce qui ne se lit pas : dans
 * le doute, on ne va pas y lire de page.
 */
export function ipPublique(ip) {
  const v4 = octetsIpv4(String(ip || '').trim())
  if (v4) return ipv4Publique(v4)
  const g = groupesIpv6(ip)
  if (!g) return false
  const v4Final = [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]
  // IPv4 déguisée : ::ffff:a.b.c.d (mappée) et 64:ff9b::a.b.c.d (NAT64).
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return ipv4Publique(v4Final)
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return ipv4Publique(v4Final)
  if (g[0] === 0x2002) return ipv4Publique([g[1] >> 8, g[1] & 0xff, g[2] >> 8, g[2] & 0xff]) // 6to4
  // Seul 2000::/3 est routé sur Internet ; ::1, fc00::/7, fe80::/10, ff00::/8
  // et le reste en sortent d'office.
  if (g[0] < 0x2000 || g[0] > 0x3fff) return false
  if (g[0] === 0x2001 && (g[1] === 0x0db8 || g[1] === 0)) return false // documentation, Teredo
  if (g[0] === 0x3fff && g[1] < 0x1000) return false // documentation (RFC 9637)
  return true
}

// Du plus spécifique au plus générique ; testés sur l'hôte MX principal.
const MESSAGERIES = [
  ['google', /(^|\.)(google|googlemail)\.com$/],
  ['microsoft', /(^|\.)(outlook\.com|hotmail\.com|office365\.com|microsoft\.com)$|\.mx\.microsoft$/],
  ['ovh', /(^|\.)ovh\.(net|com|ca)$/],
  ['ionos', /(^|\.)(ionos\.[a-z.]+|1and1\.[a-z.]+|kundenserver\.de|perfora\.net)$/],
  ['gandi', /(^|\.)gandi\.net$/],
  ['orange', /(^|\.)(orange\.fr|wanadoo\.fr|orange-business\.com)$/],
  ['o2switch', /(^|\.)o2switch\.(net|fr)$/],
  ['hostinger', /(^|\.)hostinger\.(com|fr|net|io)$/],
  ['passerelle', /(^|\.)(mimecast\.com|pphosted\.com|ppe-hosted\.com|proofpoint\.com|barracudanetworks\.com|vadesecure\.com|vade\.com|mailinblack\.com|trendmicro\.(com|eu)|sophos\.com|iphmx\.com|messagelabs\.com|mailcontrol\.com|hornetsecurity\.com|antispamcloud\.com|spamexperts\.com|altospam\.com|fireeyecloud\.com|cloud-sec-av\.com|mailspamprotection\.com)$/],
]

/**
 * Qui reçoit le courrier du domaine, d'après son MX principal. « passerelle »
 * désigne un filtre posé devant la vraie messagerie, qui ne dit rien de ce
 * qu'il y a derrière.
 */
export function fournisseurMessagerie(mxHosts) {
  const hotes = (Array.isArray(mxHosts) ? mxHosts : [])
    .map((mx, rang) => (typeof mx === 'string'
      ? { exchange: sansPointFinal(mx), priority: rang }
      : { exchange: sansPointFinal(mx?.exchange), priority: Number(mx?.priority ?? mx?.preference ?? rang) }))
    .filter((mx) => mx.exchange && mx.exchange !== '.')
    .sort((a, b) => a.priority - b.priority)
  if (!hotes.length) return 'aucun'
  const principal = hotes[0].exchange
  const connu = MESSAGERIES.find(([, motif]) => motif.test(principal))
  return connu ? connu[0] : 'autre'
}

// Suffixes publics à plus d'un niveau. Tout domaine de premier niveau absent de
// cette liste (fr, com, bzh, paris…) est un suffixe à lui seul : c'est la règle
// par défaut de la Public Suffix List.
const SUFFIXES_PUBLICS = [
  'asso.fr', 'com.fr', 'gouv.fr', 'tm.fr', 'nom.fr', 'presse.fr', 'prd.fr', 'cci.fr', 'greta.fr',
  'notaires.fr', 'avocat.fr', 'medecin.fr', 'pharmacien.fr', 'veterinaire.fr', 'experts-comptables.fr',
  'chirurgiens-dentistes.fr', 'huissier-justice.fr', 'geometre-expert.fr', 'port.fr', 'aeroport.fr',
  'asso.mc', 'tm.mc', 'asso.re', 'com.re', 'nom.re', 'asso.nc',
  'co.uk', 'org.uk', 'me.uk', 'ltd.uk', 'plc.uk', 'ac.uk', 'gov.uk',
  'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'co.za', 'co.in', 'co.il', 'co.kr',
  'com.br', 'com.cn', 'com.mx', 'com.tr', 'com.sg', 'com.hk', 'com.tw', 'com.ar',
]
// Hébergeurs où chaque client a son sous-domaine : un site « x.odoo.com » ne
// vaut pas pour « y.odoo.com », ni pour odoo.com. Leur DNS répond souvent à
// tout nom (joker) : « recrutement.odoo.com » existe, et c'est un autre client.
const HEBERGEURS = new Set([
  'github.io', 'wixsite.com', 'jimdofree.com', 'jimdosite.com', 'jimdo.com', 'e-monsite.com', 'over-blog.com',
  'webnode.fr', 'webnode.com', 'webnode.page', 'business.site', 'wordpress.com', 'wpcomstaging.com',
  'blogspot.com', 'blogspot.fr', 'myshopify.com', 'netlify.app', 'vercel.app', 'pages.dev', 'herokuapp.com',
  'webflow.io', 'square.site', 'godaddysites.com', 'hostingersite.com', 'weebly.com', 'site123.me',
  'squarespace.com', 'mystrikingly.com', 'webself.net', 'simplesite.com', 'yolasite.com', 'ueniweb.com',
  'my.canva.site', 'carrd.co', 'notion.site', 'editorx.io', 'pagesperso-orange.fr',
  'odoo.com', 'sitew.fr', 'sitew.com', 'sitew.org', 'sitew.eu', 'wifeo.com', 'webador.fr', 'webador.com',
  'hs-sites.com', 'hs-sites-eu1.com', 'systeme.io', 'tilda.ws', '123siteweb.fr', 'eklablog.com', 'eklablog.fr',
])
const SUFFIXES = new Set([...SUFFIXES_PUBLICS, ...HEBERGEURS])

/**
 * Domaine enregistrable (eTLD+1) : « www.toulon.marque.fr » → « marque.fr »,
 * « club.asso.fr » reste « club.asso.fr ». null pour une IP, un nom invalide
 * ou un suffixe seul.
 */
export function domaineEnregistrable(host) {
  let brut = String(host || '').trim()
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(brut)) {
    try {
      brut = new URL(brut).hostname
    } catch {
      return null
    }
  }
  const nom = nomNormalise(brut.replace(/^\[.*\]$/, ''))
  if (!nom) return null
  const etiquettes = nom.replace(/^www\./, '').split('.')
  for (let taille = Math.min(3, etiquettes.length - 1); taille >= 2; taille -= 1) {
    if (SUFFIXES.has(etiquettes.slice(-taille).join('.'))) return etiquettes.slice(-(taille + 1)).join('.')
  }
  if (SUFFIXES.has(etiquettes.join('.')) || etiquettes.length < 2) return null
  return etiquettes.slice(-2).join('.')
}

/**
 * Le domaine est-il celui d'un client chez un hébergeur partagé
 * (« dupont.webflow.io ») ? Ses sous-domaines ne se sondent pas : le DNS joker
 * de l'hébergeur les ferait tous exister.
 */
export function chezUnHebergeur(host) {
  const domaine = domaineEnregistrable(host)
  return Boolean(domaine) && HEBERGEURS.has(domaine.slice(domaine.indexOf('.') + 1))
}
