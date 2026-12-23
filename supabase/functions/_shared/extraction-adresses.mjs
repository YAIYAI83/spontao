// Relevé des adresses écrites sur une page du site officiel (version 2).
//
// site-officiel.mjs reste la base de mesure et n'est pas touché. Ce module lit
// ce que la v1 laissait passer : liens mailto encodés, données structurées
// JSON-LD, adresses recollées en JavaScript, « contact at x dot fr ». Il ne
// devine rien : chaque adresse est écrite, sous une forme ou une autre, dans
// la page elle-même. Un commentaire (HTML ou JavaScript), l'exemple d'un champ
// de formulaire ou une chaîne que le script prolonge par une variable n'est
// pas une publication.
//
// Chaque adresse garde de quoi juger son destinataire : son domaine face au
// site, son contexte (recrutement, contact, mentions légales, pied de page)
// et le signe d'un crédit d'agence. Une boîte Orange ou Gmail n'est choisie
// que faute d'adresse au domaine, dans un contexte sûr et hors crédit : sinon
// on écrirait à l'agence qui a fait le site, pas à l'entreprise.
import { domaineDe, texteReconnaissable } from './adresses-publiees.mjs'
import { boiteRecevable } from './boites.mjs'
import { rangDuContact } from './contact-discovery.mjs'
import { domaineEnregistrable } from './dns.mjs'
import { horsSujet } from './site-officiel.mjs'

const TAILLE_MAX = 600_000
// Assez de HTML pour retrouver 160 caractères visibles malgré les attributs
// verbeux des constructeurs de sites (Wix, Elementor).
const FENETRE_BRUTE = 3000
const FENETRE = 160
const OCCURRENCES_MAX = 400
const OCCURRENCES_PAR_ADRESSE = 8
const BALISE_MAX = 4000
const EMAIL = /^[a-z0-9._%+-]{1,64}@(?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24}$/

export const WEBMAILS = new Set([
  'orange.fr', 'wanadoo.fr', 'free.fr', 'sfr.fr', 'neuf.fr', 'laposte.net', 'gmail.com', 'googlemail.com',
  'hotmail.fr', 'hotmail.com', 'outlook.fr', 'outlook.com', 'live.fr', 'live.com', 'yahoo.fr', 'yahoo.com',
  'icloud.com', 'me.com', 'aol.com', 'bbox.fr', 'numericable.fr', 'club-internet.fr', 'aliceadsl.fr',
  'protonmail.com', 'proton.me', 'gmx.fr', 'gmx.com',
])

const domaineDeLAdresse = (email) => email.slice(email.lastIndexOf('@') + 1)

// ——— Adresses à écarter ———

// Boîtes techniques : sécurité, délivrabilité, robots. Personne n'y lit une
// candidature.
const MOTS_TECHNIQUES = new Set([
  'rssi', 'securite', 'security', 'cybersecurite', 'cybersecurity', 'cert', 'csirt', 'abuse', 'dmarc',
  'bounce', 'bounces', 'hostmaster', 'postmaster', 'daemon', 'sentry', 'wixpress',
])
const DOMAINE_TECHNIQUE = /(?:^|\.)(?:sentry\.io|sentry-next\.wixpress\.com|wixpress\.com)$/
// Exemples de formulaires et de documentation, jamais une vraie boîte.
const DOMAINE_FICTIF = /^(?:example|exemple|domain|domaine|votredomaine|votre-domaine|mondomaine|mon-domaine|nomdedomaine|yourdomain|your-domain|mydomain|votresite|votre-site|monsite|mon-site|yoursite|votreentreprise|votre-entreprise|monentreprise|mon-entreprise)\.[a-z]{2,24}$/
const LOCALE_FICTIVE = /^(?:nom|prenom|test|tests|exemple|example|sample|x{2,}|votre|your|john[._-]?doe|jane[._-]?doe|prenom[._-]?nom|nom[._-]?prenom|firstname[._-]?lastname|first[._-]?last|(?:votre|vos|your|ton|mon|my)[._-]?(?:e-?mail|adresse|address|nom|name|mail|courriel|prenom|identifiant))$/
// Noms des exemples de champ. Écartés seulement chez un fournisseur de
// messagerie : c'est là qu'un exemple pris au sérieux atteindrait un inconnu,
// alors qu'un vrai Jean Dupont peut avoir sa boîte au domaine de son entreprise.
const NOM_D_EXEMPLE = /^(?:jean|marie)[._-]?(?:dupont|martin)$|^john[._-]?smith$/
// « logo@2x.png » : un nom de fichier d'image rétine, pas une adresse.
const EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'ico', 'bmp', 'tif', 'tiff', 'heic', 'css', 'scss', 'less',
  'js', 'mjs', 'cjs', 'ts', 'jsx', 'tsx', 'vue', 'json', 'xml', 'map', 'php', 'html', 'htm', 'asp', 'aspx', 'pdf',
  'txt', 'zip', 'mp4', 'webm', 'mov', 'mp3', 'woff', 'woff2', 'ttf', 'otf', 'eot',
])

/** Faut-il écarter cette adresse ? La v1 (horsSujet) plus les boîtes techniques, les exemples et les faux positifs de fichiers. */
export function horsSujetV2(email) {
  const adresse = String(email || '').trim().toLowerCase()
  const arobase = adresse.lastIndexOf('@')
  if (arobase < 1) return true
  const locale = adresse.slice(0, arobase)
  const domaine = adresse.slice(arobase + 1)
  if (horsSujet(adresse)) return true
  if (locale.split(/[._+-]+/).some((mot) => MOTS_TECHNIQUES.has(mot))) return true
  if (DOMAINE_TECHNIQUE.test(domaine)) return true
  // Clé de suivi d'erreurs (Sentry) : longue suite hexadécimale.
  if (/^[0-9a-f]{20,}$/.test(locale)) return true
  if (DOMAINE_FICTIF.test(domaine) || LOCALE_FICTIVE.test(locale)) return true
  if (WEBMAILS.has(domaine) && NOM_D_EXEMPLE.test(locale)) return true
  if (/^e?-?mail$/.test(locale) && /^(?:e-?mail|mail)\./.test(domaine)) return true
  const etiquettes = domaine.split('.')
  if (EXTENSIONS.has(etiquettes.at(-1)) || /^\d+x$/.test(etiquettes[0])) return true
  return false
}

// ——— Domaine enregistrable ———

// Celui de dns.mjs, comme le reste de la recherche : une liste à part
// divergeait (pour « dupont.webflow.io », toute adresse « @…webflow.io »
// passait pour être au domaine du site). Les hébergeurs où chaque client a son
// sous-domaine y sont des suffixes ; « @free.fr » reste une boîte de
// messagerie, jamais l'adresse du site « dupont.free.fr ».
function hoteDuSite(domaineSite, url) {
  const brut = String(domaineSite || '').trim().toLowerCase()
  if (brut) return brut.includes('/') ? domaineDe(brut) : brut.replace(/^www\./, '').replace(/\.$/, '')
  return url ? domaineDe(url) : null
}

// ——— Préparation de la page ———

const JALON = /<!--|<(script|style)\b/gi
const FERMETURES = { script: /<\/script\s*>/gi, style: /<\/style\s*>/gi }
// Seul du JavaScript a des commentaires « // » : un gabarit (text/template)
// ou du JSON garde son contenu tel quel.
const TYPE_JS = /^(?:|text\/javascript|application\/javascript|text\/ecmascript|application\/ecmascript|module|text\/babel|text\/jsx)$/

function fermeture(nom, chaine, depuis) {
  const motif = FERMETURES[nom.toLowerCase()]
  motif.lastIndex = depuis
  return motif.exec(chaine)
}

function estDuJavaScript(balise) {
  const type = balise.match(/\stype\s*=\s*["']?([^"'\s>]*)/i)
  return !type || TYPE_JS.test(type[1].toLowerCase())
}

// Une ancienne adresse laissée en commentaire JavaScript n'est pas plus
// publiée qu'en commentaire HTML. Les chaînes sont suivies pour ne couper ni
// « '/*' » ni « 'https://…' » ; une expression régulière mal lue ne fait
// qu'ôter du code, jamais recoller deux morceaux (le commentaire devient un
// espace).
function sansCommentairesJs(code) {
  let resultat = ''
  let curseur = 0
  let guillemet = null
  for (let i = 0; i < code.length; i++) {
    const c = code[i]
    if (c === '\\') {
      i++
      continue
    }
    if (guillemet) {
      if (c === guillemet || (c === '\n' && guillemet !== '`')) guillemet = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      guillemet = c
      continue
    }
    if (c !== '/') continue
    const suivant = code[i + 1]
    let fin
    if (suivant === '*') {
      const ferme = code.indexOf('*/', i + 2)
      fin = ferme < 0 ? code.length : ferme + 2
    } else if (suivant === '/' && code[i - 1] !== ':') {
      const ligne = code.indexOf('\n', i + 2)
      fin = ligne < 0 ? code.length : ligne
    } else {
      continue
    }
    resultat += `${code.slice(curseur, i)} `
    curseur = fin
    i = fin - 1
  }
  return resultat + code.slice(curseur)
}

// Une adresse mise en commentaire n'est pas publiée. Dans un script,
// « <!-- » est souvent une chaîne de code : on y retire seulement les
// commentaires JavaScript.
function sansCommentaires(html) {
  let resultat = ''
  let curseur = 0
  const jalon = new RegExp(JALON.source, 'gi')
  let m
  while ((m = jalon.exec(html))) {
    if (m[1]) {
      // Une seule recherche de « > » par balise : une page pleine de
      // « <script » jamais fermés reste lue en temps linéaire.
      const finBalise = html.indexOf('>', jalon.lastIndex)
      if (finBalise < 0) break
      const fin = fermeture(m[1], html, finBalise + 1)
      const finContenu = fin ? fin.index : html.length
      if (m[1].toLowerCase() === 'script' && estDuJavaScript(html.slice(m.index, finBalise + 1))) {
        resultat += html.slice(curseur, finBalise + 1) + sansCommentairesJs(html.slice(finBalise + 1, finContenu))
        curseur = finContenu
      }
      jalon.lastIndex = fin ? fin.index + fin[0].length : html.length
      continue
    }
    resultat += `${html.slice(curseur, m.index)} `
    const fin = html.indexOf('-->', m.index + 2)
    // Jamais fermé : le navigateur masque tout le reste, nous aussi.
    if (fin < 0) return resultat
    curseur = fin + 3
    jalon.lastIndex = curseur
  }
  return resultat + html.slice(curseur)
}

// L'exemple d'un champ (placeholder, data-placeholder…) ou sa valeur
// préremplie n'est pas une adresse publiée. Un champ caché garde la sienne :
// c'est souvent la boîte qui reçoit le formulaire.
const EXEMPLE_DE_CHAMP = /\s[\w:.-]*placeholder ?= ?(?:"[^"]*"|'[^']*'|[^\s"'>]+)/gi
const VALEUR_DE_CHAMP = /\svalue ?= ?(?:"[^"]*"|'[^']*'|[^\s"'>]+)/gi

function preparer(html) {
  let texte = String(html || '')
  if (texte.length > TAILLE_MAX) texte = texte.slice(0, TAILLE_MAX)
  // Espaces réduits d'abord : les motifs suivants restent linéaires. Puis de
  // nouveau, car une longue suite d'espaces rend quadratiques les motifs
  // « \s*[(]\s* » de texteReconnaissable.
  return sansCommentaires(texte).replace(/\s+/g, ' ')
    .replace(EXEMPLE_DE_CHAMP, ' ')
    .replace(/<input\b[^<>]*>/gi, (balise) => (/\stype ?= ?["']?hidden\b/i.test(balise) ? balise : balise.replace(VALEUR_DE_CHAMP, ' ')))
    .replace(/ {2,}/g, ' ')
}

// ——— Structure : scripts et pied de page ———

const CLASSES_PIED = new Set([
  'footer', 'site-footer', 'site_footer', 'sitefooter', 'main-footer', 'mainfooter', 'page-footer', 'global-footer',
  'footer-main', 'footer-wrapper', 'footer-container', 'footer-section', 'footer-sections', 'footer-widgets',
  'elementor-location-footer', 'colophon', 'pied', 'pied-de-page', 'piedpage', 'pied_de_page', 'pieddepage',
  'bas-de-page', 'jtpl-footer',
])

// Chaque balise est lue une fois : « > » cherché par indexOf puis sauté, sans
// motif qui relirait la suite du document à chaque « <script » ou « <footer ».
function analyser(chaine) {
  const scripts = []
  const ouverture = /<(script|style)\b/gi
  let m
  while ((m = ouverture.exec(chaine))) {
    const finOuverture = chaine.indexOf('>', ouverture.lastIndex)
    if (finOuverture < 0) break
    const debutContenu = finOuverture + 1
    const fin = fermeture(m[1], chaine, debutContenu)
    const finBalise = fin ? fin.index + fin[0].length : chaine.length
    scripts.push({
      debut: m.index,
      debutContenu,
      finContenu: fin ? fin.index : chaine.length,
      fin: finBalise,
      style: m[1].toLowerCase() === 'style',
      jsonld: /application\/ld\+json/i.test(chaine.slice(m.index, debutContenu)),
    })
    ouverture.lastIndex = finBalise
  }
  const analyse = { chaine, scripts, pieds: [] }

  let profondeur = 0
  let debutPied = -1
  const balisePied = /<(\/?)footer\b/gi
  while ((m = balisePied.exec(chaine))) {
    const finBalise = chaine.indexOf('>', balisePied.lastIndex)
    if (finBalise < 0) break
    balisePied.lastIndex = finBalise + 1
    const script = scriptEnglobant(analyse, m.index)
    if (script) {
      balisePied.lastIndex = Math.max(balisePied.lastIndex, script.fin)
      continue
    }
    if (!m[1]) {
      if (profondeur++ === 0) debutPied = m.index
    } else if (profondeur > 0 && --profondeur === 0) {
      analyse.pieds.push([debutPied, finBalise + 1])
    }
  }
  if (profondeur > 0) analyse.pieds.push([debutPied, chaine.length])
  // Pied fait de <div> : on ne sait pas où il se ferme, mais un pied de page
  // termine la page. Le premier repère suffit.
  for (const attribut of chaine.matchAll(/(?<![\w-])(?:id|class)\s?=\s?(["'])([^"']*)\1|(?<![\w-])role\s?=\s?["']contentinfo["']/gi)) {
    if (attribut[2] !== undefined && !attribut[2].toLowerCase().split(/\s+/).some((jeton) => CLASSES_PIED.has(jeton))) continue
    if (scriptEnglobant(analyse, attribut.index)) continue
    const debutBalise = chaine.lastIndexOf('<', attribut.index)
    if (debutBalise >= 0) analyse.pieds.push([debutBalise, chaine.length])
    break
  }
  return analyse
}

// Scripts triés et disjoints : recherche par dichotomie, pas un parcours par adresse.
function premierScriptFinissantApres(scripts, position, champ) {
  let bas = 0
  let haut = scripts.length
  while (bas < haut) {
    const milieu = (bas + haut) >> 1
    if (scripts[milieu][champ] <= position) bas = milieu + 1
    else haut = milieu
  }
  return bas
}

function scriptEnglobant(analyse, position) {
  const script = analyse.scripts[premierScriptFinissantApres(analyse.scripts, position, 'finContenu')]
  return script && script.debutContenu <= position ? script : null
}

function dansUnPied(analyse, position) {
  return analyse.pieds.some(([debut, fin]) => position >= debut && position < fin)
}

// Début de la balise ouverte qui contient `position`, ou -1. Recherche
// bornée : une longue page de texte sans balise ne se relit pas à chaque adresse.
function debutDeBalise(chaine, position) {
  const depuis = Math.max(0, position - BALISE_MAX)
  const zone = chaine.slice(depuis, position)
  const ouvre = zone.lastIndexOf('<')
  return ouvre >= 0 && ouvre > zone.lastIndexOf('>') ? depuis + ouvre : -1
}

// [début, fin[ de la balise qui contient `position`, ou null.
function bornesDeBalise(chaine, position) {
  const ouvre = debutDeBalise(chaine, position)
  if (ouvre < 0) return null
  const ferme = chaine.slice(position, ouvre + BALISE_MAX).indexOf('>')
  return ferme < 0 ? null : [ouvre, position + ferme + 1]
}

// ——— Texte visible autour d'une adresse ———

const ENTITES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: "'", lsquo: "'", laquo: '"', raquo: '"',
  eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', agrave: 'à', acirc: 'â', auml: 'ä', ccedil: 'ç', icirc: 'î',
  iuml: 'ï', ocirc: 'ô', ouml: 'ö', ugrave: 'ù', ucirc: 'û', uuml: 'ü', oelig: 'œ', ndash: '-', mdash: '-',
  middot: '·', bull: '·', copy: '©', commat: '@', period: '.',
}

function decoderEntites(texte) {
  return texte.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (_, corps) => {
    if (corps[0] === '#') {
      const code = /x/i.test(corps[1]) ? parseInt(corps.slice(2), 16) : parseInt(corps.slice(1), 10)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' '
    }
    return ENTITES[corps.toLowerCase()] ?? ' '
  })
}

function normaliser(texte) {
  return texte.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ')
}

// Les balises de bloc deviennent des sauts de ligne : ce qui suit une adresse
// ne la qualifie que dans son propre bloc.
const BLOCS = new Set([
  'p', 'div', 'li', 'ul', 'ol', 'tr', 'td', 'th', 'table', 'section', 'article', 'header', 'footer', 'nav', 'aside',
  'main', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'address', 'dd', 'dt', 'dl', 'form', 'fieldset', 'hr', 'blockquote',
  'figure', 'figcaption', 'body', 'head', 'title', 'br',
])
// « [^<>] » et non « [^>] » : un « < » jamais fermé ne fait pas relire la fin
// de la fenêtre à chaque balise suivante.
const BALISE = /<\/?([a-z][a-z0-9]*)\b[^<>]*>|<[^<>]*>/gi

function sansBalises(html) {
  return html.replace(BALISE, (_, nom) => (nom && BLOCS.has(nom.toLowerCase()) ? '\n' : ' '))
}

// Texte visible de [a, b[ : sans balises, scripts ni styles, en minuscules et
// sans accents. On ne commence ni ne finit au milieu d'une balise.
function texteVisible(analyse, a, b) {
  const { chaine, scripts } = analyse
  a = Math.max(0, a)
  b = Math.min(chaine.length, b)
  if (a >= b) return ''
  if (debutDeBalise(chaine, a) >= 0) {
    const ferme = chaine.slice(a, b).indexOf('>')
    a = ferme < 0 ? b : a + ferme + 1
  }
  const ouvre = debutDeBalise(chaine, b)
  if (ouvre >= 0) b = Math.max(a, ouvre)
  let morceaux = ''
  let curseur = a
  for (let i = premierScriptFinissantApres(scripts, curseur, 'fin'); i < scripts.length; i++) {
    const script = scripts[i]
    if (script.debut >= b) break
    if (script.debut > curseur) morceaux += chaine.slice(curseur, script.debut)
    curseur = Math.max(curseur, script.fin)
  }
  if (curseur < b) morceaux += chaine.slice(curseur, b)
  return decoderEntites(sansBalises(morceaux)).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n')
}

// Texte d'un lien <a> dont la balise ouvrante contient l'adresse : c'est son
// étiquette (« <a href="mailto:…">Réalisation : Julie Web</a> »).
function texteDuLien(analyse, balise, bornes) {
  if (!bornes || !/^<a\s/i.test(balise)) return ''
  const fin = analyse.chaine.slice(bornes[1], bornes[1] + 600).search(/<\/a\s?>/i)
  return fin < 0 ? '' : texteVisible(analyse, bornes[1], bornes[1] + fin)
}

// ——— Contexte et crédit ———

const RANG_CONTEXTE = { recrutement: 0, contact: 1, legal: 2, autre: 3, pied: 4 }
const RANG_SOURCE = { mailto: 0, texte: 1, cf: 2, jsonld: 3, js: 4, epele: 5 }

const PAGE_RECRUTEMENT = /(?:^|[^a-z])(?:recrut|carriere|career|emploi|jobs?(?:[^a-z]|$)|candidat|rejoindre|rejoignez|join-?us|postuler|stages?(?:[^a-z]|$)|alternance|talent)/
const PAGE_CONTACT = /(?:^|[^a-z])(?:contact|coordonnees|nous-ecrire|ecrivez|nous-joindre|nous-trouver|plan-d-acces)/
const PAGE_LEGALE = /(?:^|[^a-z])(?:mention|legal|cgv|cgu|confidentialite|donnees|privacy|imprint|rgpd|politique|conditions)/

function contexteDeLaPage(url) {
  let chemin
  try {
    chemin = new URL(String(url)).pathname
  } catch {
    return null
  }
  try {
    chemin = decodeURIComponent(chemin)
  } catch {
    // chemin mal encodé : lu tel quel
  }
  chemin = normaliser(chemin)
  if (PAGE_RECRUTEMENT.test(chemin)) return 'recrutement'
  if (PAGE_CONTACT.test(chemin)) return 'contact'
  if (PAGE_LEGALE.test(chemin)) return 'legal'
  return null
}

const INDICES = [
  ['recrutement', /recrut|candidat|postul|\bemplois?\b|\brh\b|ressources humaines|carriere|\bcv\b|rejoindre|rejoignez/g],
  ['contact', /contact|nous ecrire|ecrivez|\bjoindre\b|telephone|\btel\b|\badresse\b/g],
  ['legal', /mentions? legales?|\bediteur\b|\bdirect(?:eur|rice) de (?:la )?publication|responsable de (?:la )?publication|\bsiege\b|\brcs\b|\bsiret\b|capital social/g],
]

// L'indice le plus proche l'emporte ; en français l'étiquette précède la
// valeur (« Recrutement : … »), un indice placé après compte double et
// seulement dans le même bloc.
function contexteDuTexte(avant, suite) {
  const apres = suite.split('\n')[0]
  let meilleur = null
  let distanceMin = Infinity
  for (const [nom, motif] of INDICES) {
    let distance = Infinity
    for (const m of avant.matchAll(motif)) distance = Math.min(distance, avant.length - (m.index + m[0].length))
    const suite = apres.search(motif)
    if (suite >= 0) distance = Math.min(distance, suite * 2)
    if (distance < distanceMin) {
      distanceMin = distance
      meilleur = nom
    }
  }
  return meilleur
}

function meilleurContexte(...contextes) {
  return contextes.filter((contexte) => contexte && contexte !== 'pied' && contexte in RANG_CONTEXTE)
    .sort((a, b) => RANG_CONTEXTE[a] - RANG_CONTEXTE[b])[0] || 'autre'
}

// Signes d'un crédit d'agence ou d'hébergeur. Volontairement plus étroits
// qu'un simple « réalis » ou « héberg » : « Nos réalisations » est le menu de
// tout artisan, « Hébergement : » celui d'un gîte et « Date de création : »
// celui de toute entreprise.
const CREDIT = new RegExp([
  String.raw`\bsite (?:internet |web )?(?:realise|cree|concu|developpe|propulse|heberge)`,
  String.raw`\brealisee?s? (?:par|avec)\b`,
  String.raw`\brealisation(?: du site\b| web\b| ?:)`,
  String.raw`\bconception(?: du site| web| graphique| et realisation| ?:)`,
  String.raw`\bcreation (?:du site|de sites?|web)\b`,
  String.raw`\bcreee? (?:par|avec)\b`,
  String.raw`\bheberge(?:e)? (?:par|chez)\b`,
  String.raw`\bhebergeur\b`,
  String.raw`\bhebergement (?:du site|web)\b`,
  String.raw`\bweb ?design`,
  // « webmaster@… » écrit plus haut n'est pas un crédit pour l'adresse suivante.
  String.raw`\bwebmaster\b(?! ?@)`,
  String.raw`\b(?:developpement|integration|graphisme|infographie) ?:`,
  String.raw`\bagence (?:web|digitale|de communication)\b`,
  String.raw`\bdeveloppee? par\b`,
  String.raw`\bdesign(?:ed)? by\b`,
  String.raw`\bmade by\b`,
  String.raw`\bpowered by\b`,
  String.raw`\bpropulsee? par\b`,
  String.raw`\bcredits? photos?\b`,
  String.raw`\bcredits ?:`,
].join('|'), 'g')
// Seules les étiquettes qui ouvrent le bloc de l'éditeur rendent la parole à
// l'entreprise après un crédit, et seulement dans un bloc suivant :
// « contact », « SIRET », « siège » ou « © » s'écrivent aussi dans le bloc
// de l'agence ou de l'hébergeur.
const EDITEUR = /\bediteur\b|\bedite par\b|\bdirect(?:eur|rice) de (?:la )?publication|\bresponsable de (?:la )?publication|\braison sociale\b|\bproprietaire du site\b/
const CREDIT_BALISE = /^<(?:meta\b[^>]*\b(?:name|property)\s?=\s?["']?(?:author|designer|creator|web_author|generator|dc\.creator|dcterms\.creator|article:author)["'\s/>]|link\b[^>]*\b(?:rev\s?=\s?["']?made|rel\s?=\s?["']?author))/i
// « (ex : jean.dupont@gmail.com) » : l'exemple d'un champ, pas une adresse.
// « Format : » avec ses deux-points seulement : « CV au format PDF à rh@… »
// est une vraie consigne.
const EXEMPLE = /(?:\bex\b|\bexemples?\b|\bexample\b|\be\.g\b|\bpar ex|\bformat ?:)[^\n]{0,25}$/

// Seul un crédit placé avant l'adresse la désigne : « dupont@orange.fr ·
// Site réalisé par X » est l'adresse de l'entreprise, « Site réalisé par
// X – x@gmail.com » celle de l'agence. Même règle pour « Hébergeur » qui suit
// l'éditeur dans les mentions légales.
function estUnCredit(avant) {
  let finDuCredit = -1
  for (const m of avant.matchAll(CREDIT)) finDuCredit = m.index + m[0].length
  if (finDuCredit < 0) return false
  const blocSuivant = avant.indexOf('\n', finDuCredit)
  return blocSuivant < 0 || avant.slice(blocSuivant).search(EDITEUR) < 0
}

const EDITEUR_PARTOUT = new RegExp(EDITEUR.source, 'g')
// Ce qu'on écrit dans le bloc de l'éditeur : son identité et ses coordonnées.
// Toute autre rubrique (« Photographies : », « Médiateur de la consommation : »,
// « Maintenance et référencement : ») ouvre le bloc d'un tiers.
const ETIQUETTE_DE_L_EDITEUR = /(?:^|\s)(?:e-?mails?|courriel|mel|mail|adresse(?: (?:e-?mail|electronique|mail|postale))?|contact|tel|telephone|fax|portable|mobile|site(?: (?:internet|web))?|siege(?: social)?|capital(?: social)?|rcs|siret|siren|tva(?: intracommunautaire)?|forme juridique|raison sociale|denomination(?: sociale)?|representee? par|representant legal|gerante?|presidente?|direct(?:eur|rice) de (?:la )?publication|responsable de (?:la )?publication|editeur(?: du site)?|edite par|societe|nom|statut|immatriculation|code (?:naf|ape))$/

// L'adresse est-elle écrite dans le bloc de l'éditeur des mentions légales ?
// L'étiquette de l'éditeur la précède, sans crédit ni rubrique d'un tiers
// entre les deux : c'est alors la boîte de l'entreprise elle-même, même si
// rien dans son nom ne le dit.
function dansLeBlocEditeur(avant) {
  let fin = -1
  for (const m of avant.matchAll(EDITEUR_PARTOUT)) fin = m.index + m[0].length
  if (fin < 0) return false
  const suite = avant.slice(fin)
  if (suite.search(CREDIT) >= 0) return false
  for (const m of suite.matchAll(/:/g)) {
    const etiquette = suite.slice(Math.max(0, m.index - 40), m.index).split(/[\n,;.()|–—]/).at(-1).trim()
    if (etiquette && !ETIQUETTE_DE_L_EDITEUR.test(etiquette)) return false
  }
  return true
}

// ——— Formes d'écriture ———

const CLOUDFLARE = /data-cfemail\s?=\s?["']([0-9a-f]{4,512})["']|\/cdn-cgi\/l\/email-protection#([0-9a-f]{4,512})/gi
const MAILTO = /mailto:([^"'<>\s]{1,512})/gi
const LITTERAL = String.raw`(?:'[^'\\\n]{0,64}'|"[^"\\\n]{0,64}")`
const CONCATENATION = new RegExp(`${LITTERAL}(?:\\s?\\+\\s?${LITTERAL}){1,8}`, 'g')
const MORCEAU = /'([^'\\\n]*)'|"([^"\\\n]*)"/g
// Le regard arrière empêche de repartir du milieu d'un mot : une longue suite
// de caractères sans « @ » ne coûte qu'un passage, et « prénom.nom@ » ne
// devient pas « nom.nom@ ».
const EMAIL_TEXTE = /(?<![\p{L}\p{N}._%+-])[a-z0-9._%+-]{1,64}@(?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24}(?![\p{L}\p{N}])/gu
const EMAIL_POURCENT = /(?<![\p{L}\p{N}._%+-])([a-z0-9._+-]{1,64})%40((?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24})(?![\p{L}\p{N}])/gu
// « contact at dupont dot fr » : les deux mots sont exigés, « at » seul est
// de l'anglais courant. Le groupe 1 distingue « at » d'un « @ » écrit.
const SEPARATEUR_EPELE = /(?:(\sat\s)|\s?@\s?)(?=[a-z0-9][a-z0-9-]{0,62}\sdot\s[a-z0-9])/g
const LOCALE_EPELEE = /(?<![\p{L}\p{N}._%+-])[a-z0-9][a-z0-9._%+-]{0,63}(?:\sdot\s[a-z0-9_%+-]{1,63}){0,3}$/u
const DOMAINE_EPELE = /^[a-z0-9][a-z0-9-]{0,62}(?:(?:\sdot\s|\.)[a-z0-9][a-z0-9-]{0,62}){1,5}(?![\p{L}\p{N}])/u
const TLD_EPELES = new Set(['fr', 'com', 'net', 'org', 'eu', 'io', 'co', 'biz', 'info', 'pro', 'paris', 'bzh', 'alsace', 'corsica', 'be', 'ch', 'lu', 're', 'mc'])
// « Find us at dupont dot fr » désigne un site, pas la boîte « us@ ».
const MOTS_COURANTS = new Set(['us', 'me', 'you', 'we', 'it', 'them', 'him', 'her', 'nous', 'vous', 'moi', 'here', 'online', 'visit', 'find', 'look', 'located', 'based'])
// Étiquette d'adresse juste avant une partie locale épelée : « E-mail : marc at … ».
const ETIQUETTE_ADRESSE = /(?:\be-?mails?\b|\bcourriel|\bmel\b|\bmail\b|\bcontact|\becri|\bjoindre\b|\brecrut|\bcandidat|\bcv\b|\brh\b|\badresse)[^.!?]{0,25}$/

const BOITES = 'recrutement|recrutements|rh|drh|jobs?|careers?|carrieres?|emploi|emplois|candidatures?|talents?|stages?|alternance|contact|info|infos|accueil|direction|secretariat|bonjour|hello|commercial|administration|compta|comptabilite'
const BOITE_GENERIQUE = new RegExp(`^(?:${BOITES})$`)

// Texte du bloc qui précède `position` (80 caractères au plus), normalisé.
function blocAvant(chaine, position) {
  const texte = decoderEntites(sansBalises(chaine.slice(Math.max(0, position - 80), position)))
  return normaliser(texte.slice(Math.max(texte.lastIndexOf('\n'), texte.lastIndexOf('>')) + 1)).trim()
}

// Avec « at » seul, la partie locale est souvent le mot anglais qui précède
// la préposition (« Shop at dupont dot fr »). On ne la croit que si une
// étiquette d'adresse la précède, si elle a la forme prénom.nom, ou si c'est
// une boîte générique placée en tête de bloc (« <p>contact at … »).
function localeEpeleeRecevable(locale, prefixe) {
  if (ETIQUETTE_ADRESSE.test(prefixe)) return true
  if (/[a-z]/.test(locale) && /[._\d]/.test(locale) && !locale.startsWith('www.')) return true
  return BOITE_GENERIQUE.test(locale) && /(?:^|[:(|·,;–—-])$/.test(prefixe)
}

// 'recrutement@x.fr' précédé ou suivi de « + » dans un script : la chaîne
// réelle dépend de ce qui s'y colle, l'adresse lue seule serait inventée.
function accoleeAUnPlus(chaine, debut, fin) {
  return (/['"`]/.test(chaine[debut - 1] || '') && /\+ ?$/.test(chaine.slice(Math.max(0, debut - 3), debut - 1)))
    || (/['"`]/.test(chaine[fin] || '') && /^ ?\+/.test(chaine.slice(fin + 1, fin + 3)))
}

// Liens JSON-LD qui désignent l'auteur du site, pas l'entreprise.
const AUTEURS_JSONLD = new Set(['creator', 'author', 'contributor', 'editor', 'sdpublisher'])
const CLE_AUTEUR_JSONLD = /["'](?:creator|author|contributor|editor|sdpublisher)["'] ?:/
const TYPE_RECRUTEMENT = /recrut|human|ressources humaines|\brh\b|\bhr\b|job|career|carri|emploi|talent/i

function emailsDuJsonLd(racine) {
  const trouvees = []
  let noeuds = 0
  const parcourir = (valeur, credit, profondeur) => {
    if (profondeur > 8 || ++noeuds > 2000 || trouvees.length >= 20) return
    if (Array.isArray(valeur)) {
      for (const element of valeur.slice(0, 200)) parcourir(element, credit, profondeur + 1)
      return
    }
    if (!valeur || typeof valeur !== 'object') return
    const recrutement = TYPE_RECRUTEMENT.test(String(valeur.contactType || valeur.contacttype || ''))
    for (const [cle, contenu] of Object.entries(valeur)) {
      const nom = cle.toLowerCase()
      if (nom === 'email') {
        for (const email of [].concat(contenu)) if (typeof email === 'string') trouvees.push({ email, credit, recrutement })
      } else if (contenu && typeof contenu === 'object') {
        parcourir(contenu, credit || AUTEURS_JSONLD.has(nom), profondeur + 1)
      }
    }
  }
  parcourir(racine, false, 0)
  return trouvees
}

// JSON-LD illisible, ou adresse hors d'une clé « email » : on ne sait plus à
// qui elle appartient. Prudence : tout ce qui suit la première clé d'auteur
// compte comme crédit.
function apresUnAuteur(chaine, script, position) {
  if (script.auteur === undefined) {
    const indice = chaine.slice(script.debutContenu, script.finContenu).search(CLE_AUTEUR_JSONLD)
    script.auteur = indice < 0 ? Infinity : script.debutContenu + indice
  }
  return position > script.auteur
}

function adressesDuMailto(valeur) {
  let brute = decoderEntites(valeur).split('?')[0]
  try {
    brute = decodeURIComponent(brute)
  } catch {
    brute = brute.replace(/%40/gi, '@')
  }
  return brute.split(/[,;]/)
}

function nettoyer(brute) {
  let email = String(brute || '').trim().toLowerCase().replace(/^mailto:/, '')
  if (/%[0-9a-f]{2}/.test(email)) {
    try {
      email = decodeURIComponent(email).trim()
    } catch {
      return null
    }
  }
  email = email.replace(/^[._%+-]+/, '')
  if (!EMAIL.test(email)) return null
  const arobase = email.lastIndexOf('@')
  const locale = email.slice(0, arobase)
  if (locale.endsWith('.') || locale.includes('..')) return null
  if (email.slice(arobase + 1).split('.').some((etiquette) => etiquette.startsWith('-') || etiquette.endsWith('-'))) return null
  return email
}

/**
 * Adresses écrites sur une page, sans les boîtes hors sujet, une entrée par
 * adresse (sa meilleure occurrence), dans l'ordre de la page :
 * { email, horsDomaine, webmail, contexte, credit, editeur, source, dansUnScript, contextePage, url }.
 * source vaut 'texte', 'mailto', 'jsonld', 'js', 'cf' ou 'epele' (« x at y dot fr »,
 * la forme la moins sûre). credit est vrai si une seule occurrence est un crédit ;
 * editeur, si l'adresse est écrite dans le bloc de l'éditeur des mentions légales.
 * Les adresses d'autres domaines restent listées pour la mesure ; seul
 * choisirAdresse décide.
 */
export function adressesDeLaPage(html, { url = null, domaineSite = null } = {}) {
  const brut = preparer(html)
  const racineSite = domaineEnregistrable(hoteDuSite(domaineSite, url))
  const contextePage = url ? contexteDeLaPage(url) : null
  const occurrences = new Map()
  const duJsonLd = new Set()
  let total = 0

  const noter = (brute, analyse, debut, fin, source, options = {}) => {
    const email = nettoyer(brute)
    if (!email || horsSujetV2(email)) return
    if (options.saufJsonLd && duJsonLd.has(email)) return
    const liste = occurrences.get(email) || []
    if (liste.length >= OCCURRENCES_PAR_ADRESSE || total >= OCCURRENCES_MAX) return
    let contexte
    let credit = Boolean(options.credit)
    let editeur = false
    if (options.contexte) {
      contexte = meilleurContexte(options.contexte, contextePage)
    } else {
      const avant = texteVisible(analyse, debut - FENETRE_BRUTE, debut).slice(-FENETRE)
      // Un lien mailto ou le contenu d'un script n'est pas l'exemple d'un champ.
      if (source !== 'mailto' && !options.dansUnScript && EXEMPLE.test(avant)) return
      const apres = texteVisible(analyse, fin, fin + FENETRE_BRUTE).slice(0, FENETRE)
      const bornes = bornesDeBalise(analyse.chaine, debut)
      const balise = bornes ? analyse.chaine.slice(bornes[0], bornes[1]) : ''
      credit ||= CREDIT_BALISE.test(balise) || estUnCredit(`${avant} ${texteDuLien(analyse, balise, bornes)}`)
      contexte = dansUnPied(analyse, debut) ? 'pied' : meilleurContexte(contextePage, contexteDuTexte(avant, apres))
      editeur = !credit && !options.dansUnScript && dansLeBlocEditeur(avant)
    }
    liste.push({ source, contexte, credit, editeur, dansUnScript: Boolean(options.dansUnScript), position: debut / Math.max(1, analyse.chaine.length) })
    occurrences.set(email, liste)
    total += 1
  }

  const analyseBrute = analyser(brut)

  // Données structurées : l'adresse que l'entreprise déclare elle-même.
  for (const script of analyseBrute.scripts) {
    if (!script.jsonld) continue
    let donnees
    try {
      donnees = JSON.parse(brut.slice(script.debutContenu, Math.min(script.finContenu, script.debutContenu + 200_000)))
    } catch {
      continue
    }
    for (const trouvee of emailsDuJsonLd(donnees)) {
      const email = nettoyer(trouvee.email)
      if (email) duJsonLd.add(email)
      noter(trouvee.email, analyseBrute, script.debut, script.fin, 'jsonld', {
        contexte: trouvee.credit ? 'autre' : trouvee.recrutement ? 'recrutement' : 'contact',
        credit: trouvee.credit,
      })
    }
  }

  // Liens mailto hors scripts ; ceux des scripts sont relus plus bas avec leur origine.
  for (const m of brut.matchAll(MAILTO)) {
    if (total >= OCCURRENCES_MAX) break
    if (scriptEnglobant(analyseBrute, m.index)) continue
    for (const email of adressesDuMailto(m[1])) noter(email, analyseBrute, m.index, m.index + m[0].length, 'mailto')
  }

  // Adresses recollées en JavaScript : 'contact' + '@' + 'x.fr'. Une chaîne
  // prolongée par « + variable » ne dit pas ce que le script produit : une
  // adresse qui touche ce bord, ou dont on devrait ôter la ponctuation de
  // tête, serait inventée.
  if (/["']\s?\+\s?["']/.test(brut)) {
    for (const m of brut.matchAll(CONCATENATION)) {
      if (total >= OCCURRENCES_MAX) break
      const morceaux = [...m[0].matchAll(MORCEAU)].map((morceau) => (morceau[1] ?? morceau[2]).toLowerCase())
      const recollee = morceaux.join('')
      if (!recollee.includes('@')) continue
      const fin = m.index + m[0].length
      const variableAvant = /\+ ?$/.test(brut.slice(Math.max(0, m.index - 2), m.index))
      const variableApres = /^ ?\+/.test(brut.slice(fin, fin + 2))
      for (const trouvee of recollee.matchAll(EMAIL_TEXTE)) {
        if (/^[._%+-]/.test(trouvee[0])) continue
        if (variableAvant && trouvee.index === 0) continue
        if (variableApres && trouvee.index + trouvee[0].length === recollee.length) continue
        noter(trouvee[0], analyseBrute, m.index, fin, 'js')
      }
    }
  }

  // Protection Cloudflare, décodée par texteReconnaissable.
  for (const m of brut.matchAll(CLOUDFLARE)) {
    if (total >= OCCURRENCES_MAX) break
    const hex = (m[1] || m[2]).toLowerCase()
    noter(texteReconnaissable(`data-cfemail="${hex}"`), analyseBrute, m.index, m.index + m[0].length, 'cf')
  }

  // Texte, entités, « [at] » : texteReconnaissable, sans les marques Cloudflare déjà lues.
  const transforme = texteReconnaissable(brut.replace(CLOUDFLARE, ' ').replace(/ {2,}/g, ' '))
  const analyseTexte = analyser(transforme)
  const origine = (brute, debut, fin) => {
    const script = scriptEnglobant(analyseTexte, debut)
    if (!script) return { source: 'texte', options: {} }
    if (script.style) return null
    // Une chaîne collée à « + » est relue avec son recollage, plus haut.
    if (/^[._%+-]/.test(brute) || accoleeAUnPlus(transforme, debut, fin)) return null
    // Un JSON-LD déjà lu fait foi : son auteur marqué crédit ne doit pas
    // redevenir une adresse ordinaire.
    return script.jsonld
      ? { source: 'jsonld', options: { saufJsonLd: true, dansUnScript: true, credit: apresUnAuteur(transforme, script, debut) } }
      : { source: 'js', options: { dansUnScript: true } }
  }
  const noterTexte = (brute, debut, fin, forme = 'texte') => {
    if (total >= OCCURRENCES_MAX) return
    const lue = origine(brute, debut, fin)
    if (lue) noter(brute, analyseTexte, debut, fin, lue.source === 'texte' ? forme : lue.source, lue.options)
  }

  for (const m of transforme.matchAll(EMAIL_TEXTE)) {
    if (total >= OCCURRENCES_MAX) break
    noterTexte(m[0], m.index, m.index + m[0].length)
  }
  if (transforme.includes('%40')) {
    for (const m of transforme.matchAll(EMAIL_POURCENT)) {
      if (total >= OCCURRENCES_MAX) break
      noterTexte(`${m[1]}@${m[2]}`, m.index, m.index + m[0].length)
    }
  }
  if (transforme.includes(' dot ')) {
    for (const m of transforme.matchAll(SEPARATEUR_EPELE)) {
      if (total >= OCCURRENCES_MAX) break
      const avant = transforme.slice(Math.max(0, m.index - 120), m.index)
      const locale = avant.match(LOCALE_EPELEE)
      const suite = m.index + m[0].length
      const domaine = transforme.slice(suite, suite + 200).match(DOMAINE_EPELE)
      if (!locale || !domaine) continue
      const partieLocale = locale[0].replace(/\sdot\s/g, '.')
      const nomDeDomaine = domaine[0].replace(/\sdot\s/g, '.')
      // « www dot dupont dot fr » est l'adresse du site, pas celle d'une boîte.
      if (nomDeDomaine.startsWith('www.') || MOTS_COURANTS.has(partieLocale)) continue
      if (!TLD_EPELES.has(nomDeDomaine.split('.').at(-1))) continue
      const debut = m.index - (avant.length - locale.index)
      if (m[1] && !localeEpeleeRecevable(partieLocale, blocAvant(transforme, debut))) continue
      noterTexte(`${partieLocale}@${nomDeDomaine}`, debut, suite + domaine[0].length, 'epele')
    }
  }

  // Une adresse vue hors crédit, hors script et dans le meilleur contexte
  // garde cette occurrence ; mais une seule occurrence en crédit suffit à la
  // marquer : l'agence ne devient pas l'entreprise parce qu'elle signe deux fois.
  const comparer = (a, b) => (a.credit - b.credit) || (a.dansUnScript - b.dansUnScript)
    || (RANG_CONTEXTE[a.contexte] - RANG_CONTEXTE[b.contexte]) || (RANG_SOURCE[a.source] - RANG_SOURCE[b.source])
    || (a.position - b.position)
  const resultat = []
  for (const [email, liste] of occurrences) {
    const meilleure = liste.reduce((a, b) => (comparer(a, b) <= 0 ? a : b))
    const domaine = domaineDeLAdresse(email)
    const webmail = WEBMAILS.has(domaine)
    resultat.push({
      email,
      // Un site hébergé chez le fournisseur (perso.wanadoo.fr) ne fait pas
      // de ses boîtes des adresses du domaine.
      horsDomaine: webmail || !racineSite || domaineEnregistrable(domaine) !== racineSite,
      webmail,
      contexte: meilleure.contexte,
      credit: liste.some((occurrence) => occurrence.credit),
      // Écrite dans le bloc de l'éditeur des mentions légales, hors crédit.
      editeur: !liste.some((occurrence) => occurrence.credit) && liste.some((occurrence) => occurrence.editeur),
      source: meilleure.source,
      dansUnScript: meilleure.dansUnScript,
      contextePage,
      url: url || null,
      ordre: Math.min(...liste.map((occurrence) => occurrence.position)),
    })
  }
  return resultat.sort((a, b) => a.ordre - b.ordre).map(({ ordre, ...adresse }) => adresse)
}

// ——— Choix ———

const GENERIQUE = new RegExp(`^(?:${BOITES})@`)
// « recrutement.lyon@ » reste une boîte de recrutement : classée comme
// « recrutement@ », pas comme une personne.
const GENERIQUE_DECLINEE = new RegExp(`^(${BOITES})[._+-][^@]*@`)
const CONTEXTES_SURS = new Set(['recrutement', 'contact', 'legal'])
const PAGES_SURES_POUR_LE_PIED = new Set(['contact', 'legal'])

// Jugement d'une boîte (boites.mjs), gardé par contexte : choisirJoignable
// rappelle choisirAdresse jusqu'à 50 fois sur les mêmes candidats, page après
// page ; une page hostile en porte 400. Sans mémoire, des centaines de
// milliers d'analyses pour une entreprise.
const SANS_CONTEXTE = {}
const JUGEMENTS = new WeakMap()
/** boiteRecevable(email, { ...contexte, url }), mémorisé tant que `contexte` (le même objet) vit. */
export function jugerBoite(email, url = null, contexte = null) {
  const cle = contexte && typeof contexte === 'object' ? contexte : SANS_CONTEXTE
  let jugees = JUGEMENTS.get(cle)
  if (!jugees) {
    jugees = new Map()
    JUGEMENTS.set(cle, jugees)
  }
  const index = `${email} ${url || ''}`
  if (!jugees.has(index)) {
    // Le contexte sans contexte ne grossit pas sans fin.
    if (cle === SANS_CONTEXTE && jugees.size > 5000) jugees.clear()
    jugees.set(index, boiteRecevable(email, { ...(cle === SANS_CONTEXTE ? {} : cle), url }))
  }
  return jugees.get(index)
}

function webmailRecevable(candidat) {
  if (candidat.credit !== false || candidat.dansUnScript) return false
  return CONTEXTES_SURS.has(candidat.contexte)
    || (candidat.contexte === 'pied' && PAGES_SURES_POUR_LE_PIED.has(candidat.contextePage))
}

/**
 * Choisit l'adresse à écrire parmi les candidats de une ou plusieurs pages
 * (dans l'ordre des pages). Une adresse du domaine l'emporte toujours, une
 * adresse visible avant une adresse lue dans un script ; une boîte de
 * messagerie n'est prise qu'à défaut, en contexte sûr et hors crédit ; une
 * adresse d'une autre entreprise, jamais. Renvoie
 * { email, horsDomaine, webmail, rang, contexte, source, url, groupe } ou null.
 * Le rang vient de rangDuContact sans poste connu : le service lui est
 * transmis, mais ne change rien tant qu'une adresse n'a pas de poste.
 *
 * Jamais une boîte nominative (prénom, prénom.nom, initiales, nom d'un
 * dirigeant : boites.mjs), quelle que soit la page ; jamais celle d'une
 * filiale d'un autre pays (partie locale ou page « /en-gb/ ») ni d'une agence
 * d'une autre région que l'établissement. `contexte` : { noms, dirigeants,
 * codePostal, ville, domaineSite } de l'entreprise (boites.mjs) ; sans lui, la
 * boîte nominative et la filiale étrangère restent écartées. Une boîte de
 * l'établissement même (« toulon@ » à Toulon) passe avant celle d'une autre
 * ville de sa région. `groupe` : la boîte est celle du groupe entier
 * (« global.hr@ », « rh.groupe@ »).
 */
export function choisirAdresse(candidats, { service = null, contexte = null } = {}) {
  const retenus = []
  for (const [ordre, candidat] of (Array.isArray(candidats) ? candidats : []).entries()) {
    const email = String(candidat?.email || '').trim().toLowerCase()
    if (!EMAIL.test(email) || horsSujetV2(email)) continue
    const boite = jugerBoite(email, candidat?.url || null, contexte)
    if (!boite.ok) continue
    const declinee = email.match(GENERIQUE_DECLINEE)
    const pourLeRang = declinee ? `${declinee[1]}@${domaineDeLAdresse(email)}` : email
    const rang = rangDuContact({ email: pourLeRang, type: GENERIQUE.test(pourLeRang) ? 'generic' : 'personal', position: '' }, service)
    const webmail = WEBMAILS.has(domaineDeLAdresse(email))
    // Une autre ville de la région de l'établissement : après les autres.
    const ailleurs = boite.analyse.lieux.length > 0 && !boite.analyse.memeLieu ? 1 : 0
    retenus.push({ candidat, email, ordre, rang, ailleurs, groupe: boite.analyse.groupe, webmail, auDomaine: candidat.horsDomaine === false && !webmail })
  }
  const rangContexte = (contexte) => RANG_CONTEXTE[contexte] ?? RANG_CONTEXTE.autre
  const classer = (a, b) => Boolean(a.candidat.dansUnScript) - Boolean(b.candidat.dansUnScript)
    || a.rang - b.rang
    || a.ailleurs - b.ailleurs
    || rangContexte(a.candidat.contexte) - rangContexte(b.candidat.contexte)
    || a.ordre - b.ordre
  const choisi = retenus.filter((retenu) => retenu.auDomaine).sort(classer)[0]
    || retenus.filter((retenu) => retenu.webmail && webmailRecevable(retenu.candidat)).sort(classer)[0]
  if (!choisi) return null
  return {
    email: choisi.email,
    horsDomaine: !choisi.auDomaine,
    webmail: choisi.webmail,
    rang: choisi.rang,
    contexte: RANG_CONTEXTE[choisi.candidat.contexte] !== undefined ? choisi.candidat.contexte : 'autre',
    source: choisi.candidat.source || null,
    url: choisi.candidat.url || null,
    groupe: choisi.groupe === true,
  }
}
