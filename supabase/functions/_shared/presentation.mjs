// Ce que fait vraiment une entreprise, dit sur sa carte (demande produit du
// 22/12/2026) : « LABEL HABITAT » ne dit rien, « Mister Menuiserie » et ce
// qu'elle vend, si.
//
// Trois faits, tous sourcés, aucun rédigé par nous :
//   — son activité déclarée, au libellé officiel de l'INSEE (naf-libelles.json) ;
//   — le nom qu'elle se donne sur son site (og:site_name, application-name ou titre), retenu seulement
//     s'il recoupe son domaine ou son nom officiel ;
//   — la phrase par laquelle son site la présente (balise description).
// Un doute laisse le champ vide : la carte garde alors le nom du registre.
//
// Module pur (ni node:, ni Deno.*) : la lecture de la page est injectée.
import { nomLisible, sansMotDeSite } from './application-draft.mjs'
import libellesOfficiels from './naf-libelles.json' with { type: 'json' }

export const PHRASE_MAX = 220
export const ACTIVITE_MAX = 160
export const NOM_MAX = 60

// Ces codes disent comment un groupe est monté, pas ce qu'il fait : le code de
// l'établissement est alors plus parlant.
const CODES_DE_STRUCTURE = new Set(['70.10Z', '64.20Z', '68.20A', '68.20B', '68.32B', '82.11Z', '82.99Z'])

const majuscule = (texte) => texte.charAt(0).toLocaleUpperCase('fr') + texte.slice(1)

/** Le libellé officiel de l'activité, sans ses précisions de surface de vente. */
export function activiteEnClair(codeEntreprise, codeSite = null) {
  const codes = [codeEntreprise, codeSite].map((code) => String(code || '').trim()).filter((code) => Object.hasOwn(libellesOfficiels.libelles, code))
  const code = codes.find((candidat) => !CODES_DE_STRUCTURE.has(candidat)) || codes[0]
  if (!code) return null
  const libelle = libellesOfficiels.libelles[code]
    .replace(/\s*\((?:commerce interentreprises|moins de [^)]*|[^)]*m2[^)]*)\)/gi, '')
    .replace(/\s+en magasin spécialisé$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  return libelle ? majuscule(libelle).slice(0, ACTIVITE_MAX) : null
}

const ENTITES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', laquo: '«', raquo: '»', ldquo: '“', rdquo: '”',
  hellip: '…', ndash: '–', mdash: '–', eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', agrave: 'à', acirc: 'â', ccedil: 'ç', ocirc: 'ô',
  ucirc: 'û', ugrave: 'ù', icirc: 'î', iuml: 'ï', oelig: 'œ', Eacute: 'É', Egrave: 'È', Agrave: 'À', Ccedil: 'Ç', euro: '€', reg: '', trade: '', copy: '',
}

function decoder(texte) {
  return String(texte ?? '').replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (tout, code) => {
    if (code[0] === '#') {
      const valeur = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1))
      return valeur > 31 && valeur <= 0x10ffff && !(valeur >= 0xd800 && valeur <= 0xdfff) ? String.fromCodePoint(valeur) : ' '
    }
    return ENTITES[code] ?? tout
  })
}

function propre(texte) {
  // Deux passages : beaucoup de sites codent « &amp;eacute; ».
  return decoder(decoder(texte))
    .replace(/<[^<>]*>/g, ' ')
    .replace(/[\p{Extended_Pictographic}\u{fe0f}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2066}-\u{2069}\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function attribut(balise, nom) {
  const trouve = new RegExp(`\\s${nom}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(balise)
  return trouve ? trouve[1] ?? trouve[2] ?? '' : ''
}

function metas(html) {
  const lues = new Map()
  // L'en-tête suffit, et borne le travail sur une très longue page.
  for (const [balise] of String(html ?? '').slice(0, 300_000).matchAll(/<meta\s[^>]{0,3000}>/gi)) {
    const nom = (attribut(balise, 'name') || attribut(balise, 'property')).toLowerCase()
    const contenu = propre(attribut(balise, 'content'))
    if (nom && contenu && !lues.has(nom)) lues.set(nom, contenu)
  }
  return lues
}

const reduit = (texte) => String(texte ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '')

function domaineReduit(site) {
  try {
    const parties = new URL(site).hostname.toLowerCase().replace(/^www\./, '').split('.')
    return reduit(parties.slice(0, -1).join(''))
  } catch {
    return ''
  }
}

const recoupe = (premier, second) => premier.length >= 3 && second.length >= 3 && (premier.includes(second) || second.includes(premier))

/** Le nom que l'entreprise se donne, s'il est sûr. */
export function nomDuSite(html, { site, nomOfficiel } = {}) {
  const lues = metas(html)
  const domaine = domaineReduit(site)
  for (const source of ['og:site_name', 'application-name']) {
    // « Bexley.fr », « Valège | Lingerie » : le nom seul.
    const nom = sansMotDeSite((lues.get(source) || '').split(/\s+[|–—-]\s+|\s*[|:]\s*/)[0].replace(/^www\./i, '').replace(/\.(?:fr|com|eu|net|org|bio)$/i, '').trim())
    if (nom.length < 2 || nom.length > NOM_MAX || nom.split(' ').length > 6 || /[@/]/.test(nom)) continue
    const cle = reduit(nom)
    if (recoupe(cle, domaine) || recoupe(cle, reduit(nomLisible(nomOfficiel || '')))) return /\p{Lu}/u.test(nom) ? nom : majuscule(nom)
  }
  // À défaut, le morceau du titre qui est exactement le nom du domaine.
  const titre = propre(/<title[^>]{0,200}>([^<]{0,300})</i.exec(String(html ?? '').slice(0, 300_000))?.[1])
  for (const morceau of titre.split(/\s+[|–—-]\s+|\s*[|:•·,]\s*/)) {
    const nom = morceau.trim()
    if (nom.length >= 3 && nom.length <= NOM_MAX && !/[@/.]/.test(nom) && domaine.length >= 3 && reduit(nom) === domaine) return nom
  }
  return null
}

const FRANCAIS = /(?:^|[\s'’])(?:de|des|du|et|le|la|les|une?|pour|votre|vos|notre|nos|dans|avec|sur)(?=\s)/giu
const VIDE = /just another|wordpress|lorem ipsum|en construction|coming soon|domaine? (?:est )?(?:à vendre|expiré)|page d.accueil|hello world|cookies?\b/i
const COORDONNEES = /\S+@\S+|https?:\/\/\S+|www\.\S+|(?:\+33|\b0)\s?[1-9](?:[\s.-]?\d{2}){4}\b/gi

/** La phrase par laquelle le site présente l'entreprise, ou null. */
export function phraseDuSite(html) {
  const lues = metas(html)
  for (const source of ['description', 'og:description']) {
    const brute = lues.get(source) || ''
    if (VIDE.test(brute)) continue
    // Ni adresse ni téléphone : l'adresse trouvée ne se montre qu'une fois gardée.
    let phrase = brute
      .replace(COORDONNEES, ' ')
      .replace(/^\s*\S{0,3}[➤►▷➜]\s*/u, '')
      .replace(/\s*[✓✔☑➤►▷➜★☆●■]+\s*/gu, ' · ')
      .replace(/\s+/g, ' ')
      .replace(/\s+([,.])/g, '$1')
      .replace(/^[\s·,;:–-]+|[\s·,;:–-]+$/g, '')
    // Un site en langue étrangère, une liste de mots-clés : l'activité
    // officielle en dira plus.
    if (phrase.length < 40 || (phrase.match(FRANCAIS) || []).length < 2) continue
    if (phrase.length > PHRASE_MAX) {
      const coupe = phrase.slice(0, PHRASE_MAX)
      const fin = Math.max(coupe.lastIndexOf('. '), coupe.lastIndexOf('! '), coupe.lastIndexOf('? '))
      phrase = fin >= 60 ? coupe.slice(0, fin + 1) : `${coupe.slice(0, coupe.lastIndexOf(' ', PHRASE_MAX - 1)).replace(/[\s,;:–-]+$/, '')}…`
    }
    return phrase
  }
  return null
}

/**
 * La présentation lue sur la page d'accueil du site prouvé : { nomUsage, phrase }.
 * Ne lève jamais : sans elle, la carte garde le nom et l'activité du registre.
 */
export async function lirePresentation({ site, nomOfficiel, lire }) {
  try {
    const accueil = new URL('/', site).href
    const page = await lire(accueil)
    if (!page?.ok) return null
    const nomUsage = nomDuSite(page.texte, { site: page.url || accueil, nomOfficiel })
    const phrase = phraseDuSite(page.texte)
    return nomUsage || phrase ? { nomUsage, phrase } : null
  } catch {
    return null
  }
}
