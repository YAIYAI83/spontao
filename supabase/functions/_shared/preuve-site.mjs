// Preuve qu'un site appartient bien à l'entreprise. Sans elle, une adresse
// relevée chez un homonyme partirait chez un inconnu.
//
// La preuve forte reste le SIREN de l'entreprise écrit sur le site : la loi
// l'impose dans les mentions légales, un homonyme ne l'a donc pas. Les autres
// preuves rattrapent les sites qui ne l'écrivent pas (filiale présentée sur le
// site de son groupe, domaine déposé au nom de l'entreprise, site déclaré dans
// Wikidata, adresse postale du registre écrite avec le nom) ; chacune garde un
// risque de faux positif, noté à côté de sa règle.
// Un site qui cite un autre SIREN que le nôtre ou celui d'un parent appartient
// sans doute à quelqu'un d'autre : ce veto l'emporte sur toute preuve faible,
// sauf le site déclaré dans Wikidata pour notre SIREN avec la réponse complète
// de declarationsWikidata (décision du 09/10/2026) : c'est alors le site du
// groupe, et ses adresses se disent « sur le site de son groupe ».
// Le site renseigné dans OpenStreetMap n'est pas une preuve à lui seul
// (n'importe qui modifie la carte) ; il n'en devient une (osm_siret, décision
// du 09/10/2026, seulement sur `options.osm_siret === true`) que si l'objet
// porte le SIRET complet d'un établissement du registre, avec le nom et
// l'adresse de cet établissement, et il ne lève jamais le veto. Rien n'est lu
// sur le réseau : l'appelant fournit les pages déjà relues, la fiche, les
// parents, le titulaire RDAP, les objets de la carte.
import { domaineDe } from './adresses-publiees.mjs'
import { chezUnHebergeur } from './dns.mjs'
import { estPlateforme } from './domaines-candidats.mjs'
import { WEBMAILS } from './extraction-adresses.mjs'
import { urlRetenue } from './recherche-web.mjs'
import { porteLeSiren } from './site-officiel.mjs'

const DRAPEAUX = Object.freeze({ siren_parent: true, rdap_afnic: true, wikidata: true, tiers_hors_veto: true })
// Preuves qui ne s'allument que sur un `true` explicite : un site prouvé à
// tort fait écrire, et facturer, à une autre entreprise.
const DRAPEAUX_EXPLICITES = Object.freeze(['adresse_postale', 'osm_siret'])

// Formes juridiques et mots vides retirés avant de comparer deux noms.
export const FORMES = new Set([
  'sa', 'sas', 'sasu', 'sarl', 'sarlu', 'eurl', 'sca', 'scs', 'snc', 'scop', 'scic', 'sci', 'scp', 'scm',
  'selarl', 'selas', 'selafa', 'selca', 'gie', 'gaec', 'earl', 'scea', 'sem', 'spl', 'eirl', 'ste', 'soc',
  'societe', 'cie', 'ets', 'etablissement', 'etablissements', 'ltd', 'llc', 'inc', 'gmbh', 'bv', 'ag', 'spa',
  'srl', 'plc', 'corp',
])
export const MOTS_VIDES = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'l', 'd', 'et', 'en', 'au', 'aux', 'a', 'sur', 'sous', 'par', 'pour', 'the', 'of', 'and'])
// Un nom réduit à ces mots désigne un métier, pas une entreprise : il ne
// suffit pas à reconnaître un titulaire ou une filiale.
const GENERIQUES = new Set([
  'transport', 'transports', 'garage', 'pharmacie', 'boulangerie', 'restaurant', 'hotel', 'agence', 'cabinet',
  'service', 'services', 'conseil', 'conseils', 'consulting', 'immobilier', 'immobiliere', 'batiment',
  'construction', 'constructions', 'france', 'europe', 'groupe', 'group', 'holding', 'international',
  'industrie', 'industries', 'distribution', 'solutions', 'systemes', 'systems', 'technologies', 'technology',
  'entreprise', 'entreprises', 'association', 'commerce', 'auto', 'automobile', 'automobiles', 'informatique',
  'communication', 'formation', 'sante', 'clinique', 'centre', 'compagnie', 'nouvelle', 'generale', 'general',
  'travaux', 'location', 'management', 'partners', 'partenaires', 'participations', 'investissements',
  'gestion', 'developpement', 'expertise', 'ingenierie', 'energie', 'environnement', 'logistique', 'finance',
  'capital', 'media', 'digital', 'design', 'studio', 'atelier', 'maison', 'boutique', 'online',
])

const ABREVIATIONS = {
  av: 'avenue', ave: 'avenue', bd: 'boulevard', bld: 'boulevard', blvd: 'boulevard', bvd: 'boulevard',
  boul: 'boulevard', pl: 'place', r: 'rue', rte: 'route', ch: 'chemin', che: 'chemin', chem: 'chemin',
  imp: 'impasse', all: 'allee', fbg: 'faubourg', fg: 'faubourg', sq: 'square', crs: 'cours', qu: 'quai',
  prom: 'promenade', esp: 'esplanade', st: 'saint', ste: 'sainte', gal: 'general', gen: 'general',
  mal: 'marechal', pdt: 'president', dr: 'docteur', zi: 'zone industrielle', za: 'zone artisanale',
}
const TYPES_VOIE = new Set([
  'rue', 'avenue', 'boulevard', 'place', 'chemin', 'route', 'impasse', 'allee', 'quai', 'cours', 'square',
  'faubourg', 'passage', 'voie', 'sentier', 'promenade', 'esplanade', 'rond', 'hameau', 'quartier',
  'traverse', 'montee', 'carrefour', 'lieu',
])

// Suffixes publics à deux niveaux les plus courants : sans eux, « foo.co.uk »
// et « bar.co.uk » passeraient pour le même domaine. Les hébergeurs qui
// donnent un sous-domaine à chaque client (dupont.wixsite.com) en sont aussi :
// deux clients n'y partagent rien.
const HEBERGEURS_DE_SITES = new Set([
  'wixsite.com', 'e-monsite.com', 'jimdofree.com', 'jimdosite.com', 'business.site', 'blogspot.com',
  'blogspot.fr', 'github.io', 'webnode.fr', 'webnode.page', 'over-blog.com', 'wordpress.com', 'weebly.com',
  'webflow.io', 'myshopify.com', 'netlify.app', 'vercel.app', 'hostingersite.com', 'square.site',
  'godaddysites.com', 'free.fr',
])
const SUFFIXES_DOUBLES = new Set([
  'asso.fr', 'com.fr', 'tm.fr', 'nom.fr', 'prd.fr', 'presse.fr', 'gouv.fr', 'co.uk', 'org.uk', 'ac.uk',
  'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'com.br', 'com.mx', 'co.za', 'com.cn', 'com.tr',
  'co.in', 'com.sg', 'com.hk', 'com.es', 'com.pt', 'co.il', 'com.ar',
  ...HEBERGEURS_DE_SITES,
])
// Hébergeurs qui distinguent leurs clients par le chemin, pas par l'hôte :
// aucun domaine propre à comparer.
const HOTES_PARTAGES = new Set(['sites.google.com'])

const ENTITES = {
  nbsp: ' ', amp: '&', apos: "'", rsquo: "'", lsquo: "'", quot: '"', laquo: ' ', raquo: ' ', deg: '°',
  euro: '€', oelig: 'oe', aelig: 'ae', szlig: 'ss', ndash: '-', mdash: '-', middot: ' ', bull: ' ',
}

function caractere(code) {
  try {
    return String.fromCodePoint(code)
  } catch {
    return ' '
  }
}

function decoderEntites(texte) {
  return texte
    .replace(/&#(\d{1,7});/g, (_, n) => caractere(Number(n)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h) => caractere(parseInt(h, 16)))
    // Les accents sont retirés ensuite : « &eacute; » vaut « e ».
    .replace(/&([a-z])(acute|grave|circ|uml|cedil|ring|tilde|slash);/gi, '$1')
    .replace(/&([a-z]+);/gi, (tout, nom) => ENTITES[nom.toLowerCase()] ?? tout)
}

function sansAccents(texte) {
  return texte.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/œ/g, 'oe').replace(/æ/g, 'ae')
}

// Fins de bloc : une rubrique ne déborde pas d'un paragraphe, d'une cellule
// ou d'un élément de liste sur le suivant. <br> n'en est pas une : l'adresse
// d'un hébergeur s'écrit souvent ligne à ligne dans le même paragraphe.
const FIN_DE_BLOC = /<\/?(?:p|div|li|ul|ol|dl|dt|dd|h[1-6]|hr|table|thead|tbody|tr|td|th|section|article|header|footer|aside|nav|main|address|blockquote|pre|figure|figcaption|form|fieldset|legend)\b[^<>]*>/gi

// Texte lisible pour chercher des numéros : balises retirées, ponctuation
// gardée, un saut de ligne à chaque fin de bloc. « [^<>] » et non « [^>] » :
// une page semée de « < » sans « > » ferait sinon relire toute la suite du
// texte à chaque « < », en temps quadratique.
function texteLegal(texte) {
  const brut = String(texte || '')
  // Dans du HTML, un saut de ligne du source ne sépare rien ; dans un texte
  // déjà rendu, il marque la fin d'une ligne ou d'un bloc.
  const html = /<[a-z!/][^<>]*>/i.test(brut)
  return sansAccents(decoderEntites((html ? brut.replace(/\s+/g, ' ') : brut)
    .replace(FIN_DE_BLOC, '\n')
    .replace(/<[^<>]*>/g, ' ')))
    .toLowerCase()
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n\s*/g, '\n')
}

// Mots d'un texte déjà décodé et mis en minuscules.
function motsDe(texte) {
  return texte.replace(/&/g, ' et ').replace(/[^a-z0-9]+/g, ' ').trim()
}

// Texte réduit à des mots, pour comparer des noms et des adresses.
function normaliser(texte) {
  return motsDe(sansAccents(decoderEntites(String(texte || '').replace(/<[^<>]*>/g, ' '))).toLowerCase())
}

function motsAdresse(texte) {
  return normaliser(texte).split(' ').filter(Boolean).map((mot) => ABREVIATIONS[mot] || mot).join(' ')
}

function contient(texte, expression) {
  return Boolean(expression) && ` ${texte} `.includes(` ${expression} `)
}

/**
 * SIREN plausible : neuf chiffres qui passent la clé de Luhn. La Poste
 * (356 000 000) fait exception à Luhn pour ses SIRET, pas pour son SIREN :
 * on ne contrôle que les neuf premiers chiffres, ses établissements restent lus.
 */
export function sirenValide(siren) {
  const s = String(siren ?? '')
  if (!/^\d{9}$/.test(s) || s === '000000000') return false
  let somme = 0
  for (let i = 0; i < 9; i += 1) {
    let chiffre = Number(s[i])
    if (i % 2 === 1) {
      chiffre *= 2
      if (chiffre > 9) chiffre -= 9
    }
    somme += chiffre
  }
  return somme % 10 === 0
}

function cleTvaValide(cle, siren) {
  return Number(cle) === (12 + 3 * (Number(siren) % 97)) % 97
}

// Neuf chiffres groupés ou non, éventuellement suivis du NIC d'un SIRET. Le
// saut de ligne d'une fin de bloc sépare les groupes comme une espace.
const NUMERO = String.raw`(\d{3})[ .\n]?(\d{3})[ .\n]?(\d{3})(?:[ .\n]?\d{5}|[ .\n]?\d{3}[ .\n]\d{2})?(?!\d)`
// Mot légal puis, sans aucun chiffre entre les deux, le numéro : le premier
// nombre rencontré est forcément le sien. Un montant de capital ne passe pas.
const APRES_MOT = new RegExp(
  String.raw`(?:\br\.? ?c\.? ?s\b\.?|\bsiren\b|\bsiret\b|registre du commerce|repertoire des metiers|\bimmatricul[a-z]*)`
  + String.raw`(?:(?!capital)[^\d€<>]){0,50}?` + NUMERO,
  'dg',
)
// « 999 000 003 RCS Paris » : le numéro avant le registre.
const AVANT_RCS = new RegExp(
  String.raw`(?<!\d[ .\n]?)` + NUMERO + String.raw`(?:(?!eur|€)[^\d]){0,20}?(?:\br\.? ?c\.? ?s\b|registre du commerce)`,
  'dg',
)
const TVA = /(?<![a-z0-9])fr[ .\n-]?(\d{2})[ .\n-]?(\d{3})[ .\n]?(\d{3})[ .\n]?(\d{3})(?!\d)/dg

// Hébergeur et agence web citent leur propre SIREN dans les mentions légales
// d'un site qui n'est pas le leur. Une rubrique ne vaut que pour la phrase ou
// le bloc où elle est écrite : « édité par Durand et hébergé par OVH. Durand
// SARL, RCS… » donne le numéro à Durand, pas à OVH. Seuls les déclencheurs
// sans ambiguïté restent : « création : » seul est souvent la date de création
// de la société, « webmaster » ou « créé par » désignent souvent l'éditeur.
const RUBRIQUE = new RegExp([
  String.raw`(hebergeur|heberg(?:e|ee|es|ees) (?:par|chez)|hebergement(?: du site| web| internet)? ?:|hosting ?:|hosted by`,
  String.raw`|infogere(?:e)?s? par|infogerance ?:|agence web ?:`,
  String.raw`|(?:realise|concu|developpe)e?s? par|(?:designed|made|built|powered) by`,
  String.raw`|(?<!date de )(?:conception|realisation|creation|developpement|design)(?: et (?:conception|realisation|developpement))?`,
  String.raw`(?: du site(?: web| internet)?| de ce site| web| graphique| technique) ?:`,
  String.raw`|(?:conception|realisation) et (?:conception|realisation|developpement) ?:)`,
  String.raw`|(edite(?:e)? par|editeur|editrice|publication|proprietaire|propriete|raison sociale|denomination)`,
].join(''), 'g')
// Rubrique écrite en titre, seule sur sa ligne : elle vaut pour le bloc qui
// suit, pas au-delà.
const TITRE_TIERS = /^(?:hebergeur|hebergement|hosting|(?:conception|realisation|creation|developpement)(?: et (?:realisation|developpement))? du site)(?: du site| web| internet)? ?:?$/
// Fin de phrase ou de bloc. Le point ne coupe qu'après un mot d'au moins trois
// caractères : « R.C.S. », « S.A.S. » ou « av. » ne coupent pas.
const FIN_DE_SEGMENT = /\n|[;!?]|(?<=[a-z0-9]{3})\.(?=\s|$)/g

function chezUnTiers(texte, debut) {
  const depart = Math.max(0, debut - 300)
  const fenetre = texte.slice(depart, debut)
  const coupures = [...fenetre.matchAll(FIN_DE_SEGMENT)].map((m) => m.index + 1)
  let tiers = false
  for (const m of fenetre.slice(coupures.at(-1) ?? 0).matchAll(RUBRIQUE)) {
    // L'éditeur nommé dans la même phrase : le numéro peut être le sien.
    if (m[2] !== undefined) return false
    tiers = true
  }
  if (tiers || !coupures.length) return tiers
  // Le segment précédent doit être entier pour passer pour un titre.
  if (coupures.length < 2 && depart > 0) return false
  return TITRE_TIERS.test(fenetre.slice(coupures.at(-2) ?? 0, coupures.at(-1) - 1).trim())
}

// Citations d'un texte déjà passé par texteLegal, avec leur position.
function citer(propre) {
  const trouvees = []
  const ajouter = (siren, debut) => {
    if (!sirenValide(siren)) return
    // « Capital de 125 000 000 » passe Luhn une fois sur dix : jamais un SIREN.
    if (/capital[^\d]{0,20}$/.test(propre.slice(Math.max(0, debut - 30), debut))) return
    trouvees.push({ siren, debut, tiers: chezUnTiers(propre, debut) })
  }
  for (const motif of [APRES_MOT, AVANT_RCS]) {
    for (const m of propre.matchAll(motif)) ajouter(`${m[1]}${m[2]}${m[3]}`, m.indices[1][0])
  }
  for (const m of propre.matchAll(TVA)) {
    const siren = `${m[2]}${m[3]}${m[4]}`
    // Sans le mot « TVA » à côté, seule une clé exacte distingue un numéro
    // de TVA d'une suite de chiffres quelconque.
    const annonce = /tva|vat|intracom/.test(propre.slice(Math.max(0, m.index - 60), m.index))
    if (annonce || cleTvaValide(m[1], siren)) ajouter(siren, m.indices[2][0])
  }
  trouvees.sort((a, b) => a.debut - b.debut)
  const vues = new Set()
  const citations = []
  for (const citation of trouvees) {
    if (vues.has(`${citation.siren}:${citation.debut}`)) continue
    vues.add(`${citation.siren}:${citation.debut}`)
    citations.push(citation)
  }
  return citations
}

/**
 * Chaque SIREN cité dans un contexte légal (RCS, SIREN, SIRET, TVA
 * intracommunautaire), dans l'ordre du texte, avec `tiers` vrai s'il est cité
 * dans la rubrique de l'hébergeur ou du réalisateur du site.
 */
export function citationsDeSiren(texte) {
  return citer(texteLegal(texte)).map(({ siren, tiers }) => ({ siren, tiers }))
}

/** SIREN valides cités dans un contexte légal, sans doublon, dans l'ordre du texte. */
export function sirensCites(texte) {
  return [...new Set(citationsDeSiren(texte).map((citation) => citation.siren))]
}

/** Domaine enregistrable (« www.shop.foo.fr » → « foo.fr ») d'une URL ou d'un hôte. */
export function domaineEnregistrable(valeur) {
  const brut = String(valeur || '').trim()
  if (!brut) return null
  const hote = domaineDe(/^[a-z][a-z0-9+.-]*:\/\//i.test(brut) ? brut : `https://${brut}`)
  if (!hote || HOTES_PARTAGES.has(hote)) return null
  const etiquettes = hote.replace(/\.$/, '').split('.').filter(Boolean)
  // Une adresse IP ou un nom sans point n'est pas un domaine.
  if (etiquettes.length < 2 || /^\d+$/.test(etiquettes.at(-1))) return null
  const deux = etiquettes.slice(-2).join('.')
  return SUFFIXES_DOUBLES.has(deux) && etiquettes.length >= 3 ? etiquettes.slice(-3).join('.') : deux
}

function sigles(nom) {
  return [...String(nom || '').matchAll(/\(([^)]+)\)/g)].map((m) => m[1])
}

function nomPrincipal(nom) {
  return String(nom || '').replace(/\([^)]*\)/g, ' ')
}

// Nom tel qu'il s'écrit, formes juridiques retirées, mots vides gardés : pour
// le chercher mot pour mot sur une page.
function expression(nom) {
  return normaliser(nom).split(' ').filter((mot) => mot && !FORMES.has(mot)).join(' ')
}

function motsSignificatifs(nom) {
  return normaliser(nom).split(' ').filter((mot) => mot && !FORMES.has(mot) && !MOTS_VIDES.has(mot))
}

function distinctif(mot) {
  return mot.length >= 4 && !GENERIQUES.has(mot) && !/^\d+$/.test(mot)
}

function lettres(texte) {
  return String(texte || '').replace(/[^a-z]/g, '').length
}

/**
 * Mots qui distinguent un nom d'entreprise (« DUPONT ET FILS SARL » →
 * ['dupont', 'fils']) : ni forme juridique, ni mot vide, ni nom de métier,
 * quatre lettres au moins. En minuscules, sans accents.
 */
export function motsDistinctifs(nom) {
  return [...new Set(motsSignificatifs(nom).filter(distinctif))]
}

/**
 * Deux noms désignent-ils la même entreprise ? Tous les mots significatifs du
 * plus court figurent dans le plus long (ou les deux s'écrivent pareil une fois
 * collés), et le plus court porte au moins un mot distinctif de 4 lettres.
 */
export function nomsProches(a, b) {
  const motsA = motsSignificatifs(a)
  const motsB = motsSignificatifs(b)
  if (!motsA.length || !motsB.length) return false
  const [court, long] = motsA.length <= motsB.length ? [motsA, motsB] : [motsB, motsA]
  if (!court.some(distinctif)) return false
  return court.every((mot) => long.includes(mot)) || court.join('') === long.join('')
}

function listeDe(valeur) {
  if (Array.isArray(valeur)) return valeur
  return valeur ? [valeur] : []
}

// Noms sous lesquels l'entreprise peut se présenter, par nature.
function nomsDeLEntreprise(entreprise, fiche) {
  const noms = []
  for (const nom of [entreprise?.nom, fiche?.nom]) {
    if (!nom) continue
    noms.push({ nature: 'nom', nom: nomPrincipal(nom) })
    for (const sigle of sigles(nom)) noms.push({ nature: 'sigle', nom: sigle })
  }
  for (const sigle of listeDe(fiche?.sigle)) noms.push({ nature: 'sigle', nom: sigle })
  for (const nom of listeDe(fiche?.nomCommercial)) noms.push({ nature: 'nom_commercial', nom })
  for (const nom of listeDe(fiche?.enseignes)) noms.push({ nature: 'enseigne', nom })
  return noms.filter((entree) => String(entree.nom || '').trim())
}

// Expressions du nom légal à chercher sur une page ; « Leroy Merlin France »
// s'écrit souvent sans « France » sur son propre site.
function expressionsDuNomLegal(entreprise, fiche) {
  const expressions = new Set()
  for (const { nature, nom } of nomsDeLEntreprise(entreprise, fiche)) {
    if (nature !== 'nom') continue
    const entiere = expression(nom)
    expressions.add(entiere)
    expressions.add(entiere.replace(/ france$/, ''))
  }
  return [...expressions].filter(Boolean)
}

function codePostal(valeur) {
  const chiffres = String(valeur ?? '').replace(/\D/g, '')
  return /^\d{5}$/.test(chiffres) ? chiffres : null
}

function lieuDe(source) {
  const cp = codePostal(source?.codePostal ?? source?.code_postal)
  if (!cp) return null
  const communeBrute = source.ville ?? source.commune ?? source.libelleCommune ?? source.libelle_commune ?? ''
  // « PARIS 8 », « LYON 3EME ARRONDISSEMENT » : la commune seule.
  const commune = motsAdresse(communeBrute).split(' ')
    .filter((mot) => mot && !/^\d+(e|er|eme)?$/.test(mot) && mot !== 'arrondissement' && mot !== 'cedex')
    .join(' ')
  let mots = motsAdresse(source.adresse ?? '').replace(/\b(bp|cs|tsa|cedex)( \d+)?\b/g, ' ').split(' ').filter(Boolean)
  const fin = mots.indexOf(cp)
  if (fin >= 0) mots = mots.slice(0, fin)
  const debut = mots.findIndex((mot) => TYPES_VOIE.has(mot))
  if (debut >= 0) mots = mots.slice(debut)
  else while (mots.length && /^(\d+[a-z]?|bis|ter|quater)$/.test(mots[0])) mots.shift()
  let rue = mots.join(' ')
  if (commune && rue.endsWith(` ${commune}`)) rue = rue.slice(0, -commune.length - 1)
  return {
    cp,
    // « Y », « Eu » : trop courts pour être reconnus sans ambiguïté.
    commune: lettres(commune) >= 3 ? commune : null,
    rue: rue.split(' ').length >= 2 && lettres(rue) >= 6 ? rue : null,
  }
}

// Le code postal de l'établissement écrit sur une page, avec sa commune ou sa
// rue à moins de 150 caractères (sa rue seulement si `rueExigee`). Un code
// postal à moins de 200 caractères d'un SIREN cité est celui du bloc
// d'identité d'une autre société — parent, société sœur, hébergeur — : le
// nôtre, cité, aurait déjà prouvé le site.
function pageAvecAdresse(pages, lieux, rueExigee) {
  for (const page of pages) {
    for (const lieu of lieux) {
      const attendus = (rueExigee ? [lieu.rue] : [lieu.commune, lieu.rue]).filter(Boolean)
      if (!attendus.length) continue
      // Citations et codes postaux vont dans l'ordre du texte : un seul curseur suffit.
      let suivante = 0
      for (const m of page.legal.matchAll(new RegExp(`(?<!\\d)${lieu.cp}(?!\\d)`, 'g'))) {
        while (suivante < page.citations.length && page.citations[suivante].debut < m.index - 200) suivante += 1
        if (suivante < page.citations.length && page.citations[suivante].debut <= m.index + 200) continue
        const fenetre = motsAdresse(page.legal.slice(Math.max(0, m.index - 150), m.index + lieu.cp.length + 150))
        if (attendus.some((attendu) => contient(fenetre, attendu))) return page
      }
    }
  }
  return null
}

const PAGE_LEGALE = /mention|legal|contact|cgv|cgu|conditions|imprint|impressum|a-propos|apropos|about|qui-sommes|informations/i

function pageLegale(url) {
  try {
    const adresse = new URL(String(url))
    return PAGE_LEGALE.test(`${adresse.pathname}${adresse.search}`)
  } catch {
    return false
  }
}

function nafNormalise(naf) {
  const code = String(naf || '').toUpperCase().replace(/[^0-9A-Z]/g, '')
  return /^\d{4}[A-Z]$/.test(code) ? code : null
}

const FONDS = new Set(['6430Z', '6630Z'])
const HOLDING = '6420Z'
const QUALITE_DIRIGEANTE = /\b(president|presidente|gerant|gerante|cogerant|cogerante|directeur general|directrice generale|dirigeant|dirigeante)\b/
const QUALITE_CONTROLE = /commissaire|comptes|audit|\bcac\b|suppleant/

function qualiteDe(parent, fiche) {
  if (parent?.qualite) return parent.qualite
  const dirigeant = listeDe(fiche?.dirigeants).find((d) => d?.type === 'morale' && String(d.siren) === String(parent?.siren))
  return dirigeant?.qualite || ''
}

function controleur(qualite) {
  return QUALITE_CONTROLE.test(normaliser(qualite))
}

function eligibilite(parent, fiche) {
  if (!sirenValide(parent?.siren)) return 'siren_parent_invalide'
  const qualite = normaliser(qualiteDe(parent, fiche))
  if (!qualite) return 'qualite_inconnue'
  if (QUALITE_CONTROLE.test(qualite)) return 'commissaire_aux_comptes'
  if (!QUALITE_DIRIGEANTE.test(qualite) || /\bvice\b/.test(qualite)) return 'qualite_non_dirigeante'
  const naf = nafNormalise(parent.naf)
  // NAF inconnu : on ne peut pas écarter un fonds, donc on s'abstient.
  if (!naf) return 'naf_inconnu'
  if (FONDS.has(naf)) return 'fonds'
  return null
}

// Risque : un groupe dont le site présente ses implantations prouve le site de
// chaque filiale dont il écrit l'adresse — voulu, le groupe y reçoit les
// candidatures de ses établissements. Mais un code postal et une commune ne
// désignent pas un établissement : le parent lui-même ou une société sœur
// installés dans la même commune les écrivent aussi. D'où trois gardes : le
// code postal d'un bloc d'identité (à côté d'un SIREN cité) ne compte pas ; une
// holding (64.20Z), qui préside souvent des sociétés sans lien entre elles, et
// un site qui s'identifie par le SIREN d'une autre société (une sœur présidée
// par le même parent) n'admettent que la rue de l'établissement, jamais la
// commune ni le nom. Reste une société sœur installée dans la même rue.
// Un fonds (64.30Z, 66.30Z) qui préside une société de son portefeuille liste
// aussi ses villes : il est exclu. Un commissaire aux comptes n'est pas un
// parent : son SIREN ne prouve rien. Le nom seul ne vaut que s'il ne se
// confond pas avec celui du parent (une filiale « Dupont » sur le site de
// « Dupont Holding » ne dit rien de plus).
function preuveParParent({ parents, fiche, pages, lieux, entreprise, etrangers }) {
  if (!parents.length) return { raison: 'pas_de_parent' }
  let raison = 'pas_de_parent'
  for (const parent of parents) {
    const refus = eligibilite(parent, fiche)
    if (refus) {
      raison = refus
      continue
    }
    const siren = String(parent.siren)
    const page = pages.find((p) => porteLeSiren(p.brut, siren))
    if (!page) {
      raison = 'siren_parent_absent'
      continue
    }
    const holding = nafNormalise(parent.naf) === HOLDING
    const avecAdresse = pageAvecAdresse(pages, lieux, holding || etrangers.length > 0)
    if (avecAdresse) return { detail: { parent: siren, url: page.url, condition: 'adresse', preuveUrl: avecAdresse.url } }
    if (holding) {
      raison = 'holding_sans_adresse'
      continue
    }
    if (etrangers.length) {
      raison = 'autre_societe_citee'
      continue
    }
    const nomParent = expression(nomPrincipal(parent.nom))
    const expressions = nomParent
      ? expressionsDuNomLegal(entreprise, fiche).filter((e) => lettres(e) >= 4
        && e.split(' ').some(distinctif) && !contient(nomParent, e))
      : []
    const avecNom = pages.find((p) => pageLegale(p.url) && expressions.some((e) => contient(p.mots, e)))
    if (avecNom) return { detail: { parent: siren, url: page.url, condition: 'nom', preuveUrl: avecNom.url } }
    raison = 'ni_adresse_ni_nom'
  }
  return { raison }
}

// Risque : une agence web qui dépose le domaine à son nom est écartée par le
// nom ; un homonyme installé dans le même code postal passerait, cas rare.
// Un groupe qui dépose le domaine d'une filiale (« Groupe Dupont » pour
// « Dupont Transports ») passe si le code postal concorde.
function preuveParRdap({ titulaire, entreprise, fiche }) {
  if (!String(titulaire?.organisation || '').trim()) return { raison: 'titulaire_absent' }
  const correspondance = nomsDeLEntreprise(entreprise, fiche).find(({ nom }) => nomsProches(titulaire.organisation, nom))
  if (!correspondance) return { raison: 'nom_different' }
  const cp = codePostal(titulaire.codePostal ?? titulaire.code_postal)
  if (!cp) return { raison: 'code_postal_absent' }
  const attendus = new Set([fiche?.siege, fiche?.etablissement, entreprise]
    .map((lieu) => codePostal(lieu?.codePostal ?? lieu?.code_postal))
    .filter(Boolean))
  if (!attendus.has(cp)) return { raison: 'code_postal_different' }
  return { detail: { correspondance: correspondance.nature } }
}

// Places de marché et services où une entreprise loge sa boutique ou sa fiche :
// le domaine est à la plateforme, jamais à elle (sous toutes les extensions).
const MARCHES = new Set([
  'amazon', 'ebay', 'etsy', 'cdiscount', 'rakuten', 'aliexpress', 'alibaba', 'vinted', 'manomano', 'wish', 'fruugo',
  'ubereats', 'deliveroo', 'airbnb', 'abritel', 'europages', 'malt', 'ankorstore', 'faire', 'shopify',
])
const ANNUAIRE_DANS_LE_NOM = /annuaire|directory|pages-?jaunes|yellowpages/

function marcheOuAnnuaire(site) {
  if (MARCHES.has(String(site).split('.')[0])) return 'domaine_marche'
  if (ANNUAIRE_DANS_LE_NOM.test(String(site))) return 'domaine_annuaire'
  return null
}

/**
 * Le domaine d'une URL n'appartient-il à personne en propre ? Plateforme,
 * hébergeur partagé, messagerie ou fournisseur d'accès, annuaire, place de
 * marché : la raison ('domaine_plateforme', 'domaine_hebergeur',
 * 'domaine_messagerie', 'domaine_annuaire', 'domaine_marche', 'domaine_absent'),
 * sinon null.
 */
export function siteSansProprietaire(valeur) {
  const site = domaineEnregistrable(valeur)
  if (!site) return 'domaine_absent'
  return domaineSansProprietaire(valeur, site) || marcheOuAnnuaire(site)
}

// Au-delà, Wikidata range sous notre SIREN des entités trop diverses (marques,
// filiales, ancien nom) pour que le site de l'une soit celui du groupe.
const DOMAINES_WIKIDATA_GROUPE_MAX = 2

// Risque : un élément Wikidata confondu avec un homonyme ou vandalisé.
// L'appelant doit le retrouver par le SIREN (P1616), jamais par le nom, et le
// site doit porter le nom légal, le sigle, le nom commercial ou une enseigne
// distinctive de l'entreprise.
// Avec la réponse complète de declarationsWikidata (`complet`, jeton
// `wikidata` d'ADRESSES_PREUVES), trois gardes de plus : jamais un annuaire,
// une place de marché, une messagerie ou un hébergeur partagé ; jamais un site
// que Wikidata déclare aussi pour une autre société française (un SIREN) qui
// n'est ni parent, ni propriétaire, ni filiale, ni sœur de la nôtre (un
// réseau de franchisés, une fusion, une erreur de saisie) ; jamais une réponse
// tronquée.
function preuveParWikidata({ wikidata, site, domaine, pages, entreprise, fiche }) {
  if (!wikidata?.url) return { raison: 'absent' }
  if (domaineEnregistrable(wikidata.url) !== site) return { raison: 'autre_domaine' }
  const complet = wikidata.complet === true
  if (wikidata.tronque === true) return { raison: 'reponse_tronquee' }
  if (complet) {
    const refus = domaineSansProprietaire(domaine, site) || marcheOuAnnuaire(site)
    if (refus) return { raison: refus }
    const partage = (Array.isArray(wikidata.autres) ? wikidata.autres : [])
      .some((autre) => autre && !autre.lie && listeDe(autre.sirens).length > 0 && domaineEnregistrable(autre.site) === site)
    if (partage) return { raison: 'site_partage' }
  }
  const expressions = [
    ...expressionsDuNomLegal(entreprise, fiche),
    ...nomsDeLEntreprise(entreprise, fiche).filter((n) => n.nature === 'sigle').map((n) => expression(n.nom)),
  ].filter((e) => lettres(e) >= 3)
  // Le nom commercial ou une enseigne, s'ils distinguent l'entreprise : une
  // filiale s'écrit souvent sous la marque sur le site de son groupe.
  if (complet) {
    for (const { nature, nom } of nomsDeLEntreprise(entreprise, fiche)) {
      if (nature !== 'nom_commercial' && nature !== 'enseigne') continue
      const e = expression(nom)
      if (lettres(e) >= 4 && e.split(' ').some(distinctif)) expressions.push(e)
    }
  }
  const page = pages.find((p) => expressions.some((e) => contient(p.mots, e)))
  if (!page) return { raison: 'nom_absent' }
  return { detail: { url: page.url } }
}

// « https://www.groupe.com/fr-fr/ », « …/fr/ » : la section d'un pays ou d'une
// langue d'un site plus large, pas un site à part.
function sectionDePays(url) {
  try {
    const premier = new URL(String(url)).pathname.split('/').filter(Boolean)[0] || ''
    return /^[a-z]{2}(?:[-_][a-z]{2})?$/i.test(premier)
  } catch {
    return false
  }
}

// Le lien Wikidata lève le veto : le site cite d'autres SIREN que le nôtre,
// c'est celui du groupe. `groupeDansWikidata` dit si Wikidata range lui-même
// chacun de ces SIREN dans notre groupe (pour la mesure ; ce n'est pas exigé).
function lienDeGroupeWikidata(contexte) {
  const { wikidata, etrangers } = contexte
  if (wikidata?.complet !== true) return { raison: 'reponse_incomplete' }
  const domaines = new Set(listeDe(wikidata.sites).map((s) => domaineEnregistrable(s?.url)).filter(Boolean))
  if (domaines.size > DOMAINES_WIKIDATA_GROUPE_MAX) return { raison: 'trop_de_sites' }
  const resultat = preuveParWikidata(contexte)
  if (!resultat.detail) return resultat
  const connus = new Set(listeDe(wikidata.groupe).map(String))
  return { detail: { ...resultat.detail, groupe: true, groupeDansWikidata: etrangers.every((s) => connus.has(s)) } }
}

// ——— Preuve par un objet OpenStreetMap qui porte le SIRET ———
//
// Décision produit du 09/10/2026 : un objet de la carte (extrait local,
// osm-local.mjs) qui porte ref:FR:SIRET est un lien vers son site, et une
// preuve quand il porte le SIRET. Risque : la carte se modifie par n'importe
// qui, et un contributeur peut coller le SIRET d'un autre ou le site d'un
// voisin. Gardes : le SIRET complet doit être celui d'un établissement que le
// registre nous a rendu (siège ou établissement local, fiche), l'objet doit
// porter le nom de l'entreprise (nom légal, sigle, nom commercial ou enseigne,
// nomsProches) et l'adresse de cet établissement (code postal et voie, le
// numéro quand les deux en ont un) ; jamais une plateforme, un hébergeur
// partagé, un annuaire ou une place de marché. Elle ne lève jamais le veto.

// Numéro de la voie dans une adresse du registre (« 110 RUE AMPERE … » → 110).
function numeroDeVoie(adresse) {
  const mots = motsAdresse(adresse ?? '').split(' ').filter(Boolean)
  const debut = mots.findIndex((mot) => TYPES_VOIE.has(mot))
  const avant = debut > 0 ? mots[debut - 1] : null
  return avant && /^\d+[a-z]?$/.test(avant) ? avant : null
}

function nomDeLObjet(objet, entreprise, fiche) {
  const nomsObjet = [objet?.nom, objet?.marque].filter((n) => String(n || '').trim())
  for (const { nature, nom } of nomsDeLEntreprise(entreprise, fiche)) {
    for (const surLaCarte of nomsObjet) {
      if (nature === 'sigle') {
        const e = expression(nom)
        if (lettres(e) >= 3 && expression(surLaCarte) === e) return true
      } else if (nomsProches(nomPrincipal(nom), surLaCarte)) return true
    }
  }
  return false
}

function adresseDeLObjet(objet, etablissement) {
  const lieu = lieuDe(etablissement)
  if (!lieu?.rue || codePostal(objet?.cp) !== lieu.cp) return false
  const voie = motsAdresse(objet?.voie ?? '')
  if (voie.split(' ').length < 2 || lettres(voie) < 6) return false
  if (!contient(lieu.rue, voie) && !contient(voie, lieu.rue)) return false
  const numero = String(objet?.num ?? '').toLowerCase().replace(/\s+/g, '')
  const attendu = numeroDeVoie(etablissement?.adresse)
  return !(numero && attendu && numero !== attendu)
}

function preuveParOsm({ osm, site, domaine, entreprise, fiche }) {
  const objets = listeDe(osm?.objets)
  if (!objets.length) return { raison: 'absent' }
  const refus = domaineSansProprietaire(domaine, site) || marcheOuAnnuaire(site)
  if (refus) return { raison: refus }
  const siren = String(entreprise?.siren || '')
  const etablissements = [fiche?.etablissement, fiche?.siege].filter((e) => /^\d{14}$/.test(String(e?.siret || '')))
  let raison = 'autre_domaine'
  for (const objet of objets) {
    if (domaineEnregistrable(objet?.site) !== site) continue
    const siret = String(objet?.siret || '')
    if (!/^\d{14}$/.test(siret) || !siret.startsWith(siren)) {
      raison = 'sans_siret'
      continue
    }
    const etablissement = etablissements.find((e) => String(e.siret) === siret)
    if (!etablissement) {
      raison = 'siret_hors_fiche'
      continue
    }
    if (!nomDeLObjet(objet, entreprise, fiche)) {
      raison = 'nom_absent'
      continue
    }
    if (!adresseDeLObjet(objet, etablissement)) {
      raison = 'adresse_differente'
      continue
    }
    return { detail: { objet: typeof objet.url === 'string' ? objet.url : null, siret } }
  }
  return { raison }
}

// ——— Preuve par l'adresse postale du registre ———
//
// Beaucoup de petites entreprises n'écrivent pas leur SIREN sur leur site, mais
// y écrivent leur adresse et leur nom. L'adresse du registre (numéro, voie et
// code postal du siège ou de l'établissement cherché), écrite sur une page de
// contact ou de mentions légales ou en pied de page, avec le nom collé à elle,
// désigne alors le site. Risques, et leurs gardes :
// — une autre société à la même adresse (centre d'affaires, domiciliation,
//   pépinière, centre commercial, maison de santé, coworking, boîte postale) :
//   une telle adresse du registre est refusée, une adresse sans numéro aussi
//   (toute la rue la partage), et ces mêmes mots écrits autour de l'adresse
//   sur la page la refusent aussi ;
// — une société sœur ou un homonyme à la même adresse (holding, SCI et
//   société d'exploitation d'une même famille ; deux « Martin » dans un même
//   immeuble) : le nom entier est exigé, mots de métier compris (« Dupont
//   Immobilier » n'est pas « Dupont Transactions »), d'un seul tenant, ni
//   prolongé (« Dupont Plomberie » n'est pas « SCI Dupont »), dans le bloc de
//   l'adresse et non ailleurs sur la page ; un nom légal d'un seul mot exige
//   sa forme juridique écrite à côté (« SCI Dupont ») ; et une rubrique
//   d'identité (« édité par », « raison sociale : ») qui nomme une autre
//   entité refuse la preuve ;
// — une page qui recopie des adresses de tiers (clients, références,
//   revendeurs, annuaire, actualités, entreprises hébergées, praticiens) :
//   refusée par son chemin, son titre, les mots qui précèdent l'adresse, ou
//   plus de trois codes postaux distincts ;
// — la même voie dans une autre ville, ou une autre voie qui commence pareil
//   (« rue du Port » et « rue du Port-Neuf ») : numéro, voie entière d'un seul
//   tenant, puis le bon code postal comme premier code postal qui suit, et la
//   commune du registre si une commune le suit (un code postal couvre souvent
//   plusieurs villages, chacun sa « Grande Rue ») ;
// — un site qui cite un autre SIREN que le nôtre : il est à cette société-là ;
// — une plateforme, un hébergeur partagé, une messagerie ou un fournisseur
//   d'accès, un annuaire : leur domaine n'appartient à personne en propre.
// Reste une société liée installée à la même adresse et qui se présente sous
// notre nom exact : la preuve reste éteinte par défaut.

// Abréviations unifiées dans les deux sens : le registre écrit « AV », le site
// « avenue », ou l'inverse. Chaque forme devient un seul mot, pour comparer mot
// à mot ; les zones (ZA, ZAC, ZI) deviennent « zone », leur qualificatif tombe.
const VOIES = {
  ...ABREVIATIONS,
  ave: 'avenue', avn: 'avenue', r: 'rue', rle: 'ruelle', all: 'allee', alle: 'allee', qu: 'quai', qua: 'quartier',
  lot: 'lotissement', res: 'residence', resid: 'residence', chs: 'chaussee', pas: 'passage', pass: 'passage',
  ham: 'hameau', sen: 'sentier', tra: 'traverse', mte: 'montee', car: 'carrefour', vla: 'villa', vlge: 'village',
  dom: 'domaine', prc: 'parc', rpt: 'rondpoint', ld: 'lieudit', bat: 'batiment', bt: 'batiment', imm: 'immeuble',
  esc: 'escalier', za: 'zone', zac: 'zone', zae: 'zone', zi: 'zone', zones: 'zone',
}
const TYPES_ADRESSE = new Set([
  ...TYPES_VOIE, 'zone', 'lotissement', 'residence', 'ruelle', 'villa', 'chaussee', 'cite', 'clos', 'domaine',
  'parc', 'village', 'lieudit', 'rondpoint', 'mail', 'parvis', 'corniche', 'rocade', 'allees',
])
// Indice de répétition du registre (B, T, Q, C) et ses formes écrites.
const INDICES = Object.freeze({ b: 'bis', t: 'ter', q: 'quater', c: 'quinquies' })
const MOTS_INDICES = new Set(['bis', 'ter', 'quater', 'quinquies'])
// « 12 Grande Rue » : un adjectif entre le numéro et le type de voie.
const ADJECTIFS = new Set(['grande', 'grand', 'petite', 'petit', 'haute', 'haut', 'basse', 'bas', 'vieille', 'vieux', 'ancienne', 'ancien', 'nouvelle', 'nouveau'])
const QUALIFICATIFS_ZONE = new Set([
  'industrielle', 'industrielles', 'industriel', 'industriels', 'artisanale', 'artisanales', 'artisanal',
  'commerciale', 'commerciales', 'commercial', 'activite', 'activites', 'amenagement', 'concerte', 'concertee',
  'economique', 'economiques',
])
const NUMERO_VOIE = /^\d{1,4}$/
// Ce qui peut suivre la voie sans en faire une autre : complément, commune,
// distribution. Tout autre mot collé (« rue du Port Neuf ») la prolonge.
const COMPLEMENTS = new Set([
  'batiment', 'immeuble', 'etage', 'escalier', 'bureau', 'bureaux', 'appartement', 'appt', 'porte', 'entree',
  'hall', 'residence', 'zone', 'parc', 'lotissement', 'lieudit', 'cedex', 'bp', 'cs', 'tsa', 'france', 'tel',
  'telephone', 'fax', 'email', 'mail', 'courriel', 'cp', 'tour', 'centre', 'espace', 'pole', 'campus', 'technopole',
])
// Mots suivis de leur propre numéro : « Bâtiment 5 », « Lot 12 ». Ce numéro
// n'est pas celui de la voie qui suit.
const COMPLEMENTS_NUMEROTES = new Set([
  'batiment', 'immeuble', 'escalier', 'etage', 'appartement', 'appt', 'porte', 'bureau', 'hall', 'entree', 'cellule',
  'local', 'box', 'lot', 'lotissement', 'bloc', 'tour', 'case', 'module', 'unite',
])
// Adresses partagées par nature : une autre société y écrit la même adresse.
// Un centre commercial, une maison de santé ou un coworking dont le registre
// porte le nom n'abrite pas qu'un occupant ; leur site écrit l'adresse commune.
const BOITE_POSTALE = /\b(?:bp|cs|tsa|boite postale|case postale)\b/
const LIEUX_PARTAGES = [
  'pepinieres?', 'hotels? (?:d |des )?entreprises?', 'villages? (?:d |des )?entreprises?', 'centres? (?:d |des )?affaires',
  'espaces? (?:d |des )?affaires', 'business (?:center|centre)', 'centres? commerci(?:al|aux)', '(?:c|ctre|centre) c?cial', 'ccial',
  'galeries? (?:marchandes?|commerciales?)', 'maisons? (?:de )?sante', 'maisons? medicales?', 'poles? (?:de )?sante',
  'poles? medica(?:l|ux)', 'centres? (?:medica(?:l|ux)|de sante)', 'cabinets? medica(?:l|ux)', 'co ?working', 'incubateurs?',
  'tiers lieux?',
].join('|')
const DOMICILIATION = new RegExp(String.raw`\b(?:${LIEUX_PARTAGES}|domicili[a-z]*|chez|c o)\b`)
// Les mêmes, écrits autour de l'adresse sur la page. Ni « chez » (« Bienvenue
// chez Martin et Fils ») ni « domiciliée » (une société écrit ainsi son propre
// siège) : seulement le nom du service.
const LIEU_PARTAGE_ECRIT = new RegExp(String.raw`\b(?:${LIEUX_PARTAGES}|domiciliation|domiciliataire|c o)\b`)
// Pages et blocs qui recopient les adresses d'autres sociétés.
// Les chantiers d'un artisan, les projets d'une agence, l'agenda d'une salle
// portent l'adresse de leurs clients ; la fiche d'un guide local, celle des
// commerces qu'il recense ; l'accueil d'une pépinière, d'une galerie ou d'une
// maison de santé, ses occupants.
const LISTE_CHEMIN = /(?:^|[^a-z])(?:clients?|references?|realisations?|portfolio|projets?|chantiers?|travaux|galerie|cas-clients?|etudes?-de-cas|partenaires?|distributeurs?|revendeurs?|points?-de-vente|annuaires?|repertoire|guide|fiches?|annonces|adresses|commerces|commercants|artisans|entreprises|professionnels|actualites?|actus?|news|blog|agenda|evenements?|temoignages?|presse|magasins|boutiques|agences|implantations|franchises?|adherents?|membres|store-?locator|reseau)(?:[^a-z]|$)/
const LISTE_TEXTE = /\b(?:nos clients|ils nous (?:font|ont fait) confiance|references?|realisations?|portfolio|nos projets|nos chantiers|nos travaux|partenaires?|distributeurs?|revendeurs?|points? de vente|annuaires?|actualites?|agenda|evenements?|temoignages?|nos agences|nos magasins|nos boutiques|nos implantations|franchises?|adherents?|entreprises (?:hebergees|accueillies|residentes|installees)|nos (?:residents|praticiens|enseignes|commercants|exposants)|start[ -]?ups?|a la une)\b/
// Contexte où une entreprise écrit sa propre adresse. Le mot doit précéder
// l'adresse de près : une fin de bloc au plus (texteLegal réunit les fins de
// bloc qui se suivent), pas le « Contact » d'un menu suivi d'un titre.
const ADRESSE_CHEMIN = /(?:^|[^a-z])(?:mentions?(?:-?legales?)?|legal(?:es)?|legal-notice|juridique|informations-legales|imprint|impressum|cgv|cgu|conditions-generales[a-z-]*|contact(?:s|er|ez|ez-nous)?|nous-contacter|coordonnees|nous-trouver|ou-nous-trouver|nous-situer|plan-d-?acces|acces|comment-venir|nous-rendre-visite)(?:[^a-z]|$)/
const MARQUES_CONTACT = /\b(?:mentions? legales?|informations? legales?|contact(?:s|ez|er)?|coordonnees|nous trouver|nous situer|plan d.?acces|siege(?: social)?|edite(?:e)? par|editeur|raison sociale|adresse postale|nous rendre visite)\b/g
const BLOCS_APRES_MARQUE = 1
const CODE_POSTAL_PAGE = /(?<!\d)(?<!\d[.,])(?:0[1-9]|[1-8]\d|9[0-8])\d{3}(?!\d|[.,]\d)/g
const CODES_POSTAUX_MAX = 3
const FENETRE_CODE_POSTAL = 120
const FENETRE_CONTEXTE = 300
const FENETRE_LISTE = 400
// Le nom collé à l'adresse : au plus 200 caractères avant elle, ou 60 après
// son code postal (« 83000 Toulon – Martin et Fils »).
const FENETRE_NOM_AVANT = 200
const FENETRE_NOM_APRES = 60
// Texte relu autour de l'adresse pour un lieu partagé (« Centre commercial – »).
const FENETRE_PARTAGE = 150
// Commune collée au code postal : « 83000 Toulon », « 83160 La Valette ».
const FENETRE_COMMUNE = 8
// Mots qui peuvent suivre un code postal sans être une commune.
const APRES_CODE_POSTAL = new Set([
  'cedex', 'france', 'tel', 'telephone', 'fax', 'email', 'mail', 'courriel', 'portable', 'mobile', 'gsm', 'standard',
  'accueil', 'contact', 'horaires', 'siret', 'siren', 'rcs', 'tva', 'bp', 'cs', 'tsa',
])
// Formes juridiques écrites de plusieurs façons.
const SYNONYMES_FORME = Object.freeze({ ets: 'etablissements', etablissement: 'etablissements', ste: 'societe', soc: 'societe' })
// Mots qui annoncent un nom sans le prolonger : « Entreprise Dupont ».
const INTRODUCTIONS = new Set(['entreprise', 'chez'])
// Garde de calcul : une page qui répète mille fois l'adresse n'en dit pas plus
// qu'avec cinquante.
const OCCURRENCES_MAX = 50
// Marques posées autour du pied de page avant la mise en texte.
const PIED_DEBUT = '\u0001'
const PIED_FIN = '\u0002'
const PIED_CLASSE = /^(?:footer|colophon|pied|pied-de-page|pied_de_page|piedpage|pieddepage|(?:site|main|page|global|wp|elementor-location)[-_]footer|footer[-_](?:main|wrapper|container|content|inner|bottom|top|widgets?|area|section|block|infos?|contact|coordonnees|adresse|address|legal|copyright))$/
const PIED_CLASSE_TAILLE = 30_000
const NIVEAU_ADRESSE = Object.freeze({
  adresse_absente_du_site: 0, voie_coupee: 1, voie_differente: 1, code_postal_absent: 2, code_postal_different: 2,
  commune_differente: 2, page_de_liste: 3, trop_de_codes_postaux: 3, bloc_de_liste: 3, hors_contexte: 3, nom_absent: 4,
  adresse_partagee: 5,
})

// « Z.A.C. », « Z.I » : un seul mot ; « lieu-dit », « rond-point » aussi.
function preparerAdresse(texte) {
  return texte
    .replace(/\b([a-z])\.\s?([a-z])(?:\.\s?([a-z]))?\b\.?/g, (_, a, b, c = '') => `${a}${b}${c}`)
    .replace(/\blieu[\s-]+dit\b/g, 'lieudit')
    .replace(/\brond[\s-]+point\b/g, 'rondpoint')
}

// Mots d'une adresse, unifiés, avec leur position dans le texte : mots vides
// retirés, « 12b » coupé en « 12 bis », qualificatif d'une zone retiré.
function jetonsAdresse(texte) {
  const jetons = []
  let precedent = ''
  for (const m of texte.matchAll(/[a-z0-9]+/g)) {
    const coupe = /^(\d+)([a-z]+)$/.exec(m[0])
    let position = m.index
    for (const morceau of coupe ? [coupe[1], coupe[2]] : [m[0]]) {
      const debut = position
      position += morceau.length
      const apresNumero = /^\d+$/.test(precedent)
      precedent = morceau
      let valeur
      if (apresNumero && (INDICES[morceau] || MOTS_INDICES.has(morceau))) valeur = INDICES[morceau] || morceau
      else if (MOTS_VIDES.has(morceau)) continue
      else valeur = VOIES[morceau] || morceau
      if (QUALIFICATIFS_ZONE.has(valeur) && jetons.at(-1)?.v === 'zone') continue
      jetons.push({ v: valeur, debut, fin: position })
    }
  }
  return jetons
}

/**
 * Voie de l'adresse du registre ({ adresse, codePostal, ville|commune }) : la
 * suite de mots à retrouver d'un seul tenant (numéro, indice, type, nom), son
 * code postal et les mots de sa commune ; { refus } sans numéro, sans nom de
 * voie, ou pour une adresse partagée par nature.
 */
function voieDuRegistre(source) {
  const cp = codePostal(source?.codePostal ?? source?.code_postal)
  const adresse = String(source?.adresse ?? '').trim()
  if (!cp || !adresse) return { refus: 'adresse_absente' }
  const mots = normaliser(adresse)
  if (BOITE_POSTALE.test(mots)) return { refus: 'adresse_boite_postale' }
  if (DOMICILIATION.test(mots)) return { refus: 'adresse_domiciliation' }
  const tous = jetonsAdresse(preparerAdresse(texteLegal(adresse))).map((jeton) => jeton.v)
  const fin = tous.indexOf(cp)
  const jetons = fin >= 0 ? tous.slice(0, fin) : tous
  const commune = source.ville ?? source.commune ?? source.libelleCommune ?? source.libelle_commune ?? ''
  // Avec leur forme unifiée : le registre écrit « ST TROPEZ », la page
  // « Saint-Tropez », que jetonsAdresse lit « saint ».
  const communes = new Set([...(fin >= 0 ? tous.slice(fin + 1) : []), ...normaliser(commune).split(' ')]
    .flatMap((mot) => [mot, VOIES[mot]])
    .filter((mot) => /^[a-z]{2,}$/.test(mot ?? '')))
  // Le numéro est celui qui précède le type de voie (« BAT 3 12 RUE … » : 12).
  // Le registre colle le complément au numéro : « BATIMENT 3 RUE … » n'a pas
  // de numéro de voie, le nombre qui suit un mot de complément est le sien.
  let debut = -1
  for (let i = 0; i < jetons.length && debut < 0; i += 1) {
    if (!TYPES_ADRESSE.has(jetons[i])) continue
    let k = i - 1
    if (k >= 0 && ADJECTIFS.has(jetons[k])) k -= 1
    if (k >= 0 && MOTS_INDICES.has(jetons[k])) k -= 1
    if (k >= 0 && NUMERO_VOIE.test(jetons[k]) && !COMPLEMENTS_NUMEROTES.has(jetons[k - 1])) debut = k
  }
  // Sans type de voie connu (« 12 LES HAUTS DU ROCHER ») : le numéro en tête seulement.
  if (debut < 0 && !jetons.some((jeton) => TYPES_ADRESSE.has(jeton)) && NUMERO_VOIE.test(jetons[0] ?? '')) debut = 0
  if (debut < 0) return { refus: 'adresse_sans_numero' }
  const sequence = jetons.slice(debut)
  const noms = sequence.slice(1).filter((jeton) => /^[a-z]{3,}$/.test(jeton) && !TYPES_ADRESSE.has(jeton) && !MOTS_INDICES.has(jeton))
  if (!noms.length) return { refus: 'adresse_sans_voie' }
  // Mot de la voie tel qu'il s'écrit sur toute page qui la porte, pour ne pas
  // relire les autres.
  const repere = noms.reduce((long, mot) => (mot.length > long.length ? mot : long))
  return { cp, sequence, communes, repere }
}

function domaineSansProprietaire(valeur, site) {
  const brut = String(valeur || '').trim()
  const hote = domaineDe(/^[a-z][a-z0-9+.-]*:\/\//i.test(brut) ? brut : `https://${brut}`)
  if (!hote) return 'domaine_absent'
  if (estPlateforme(hote)) return 'domaine_plateforme'
  const etiquettes = site.split('.')
  if (chezUnHebergeur(hote) || HOTES_PARTAGES.has(hote) || (etiquettes.length > 2 && HEBERGEURS_DE_SITES.has(etiquettes.slice(-2).join('.')))) {
    return 'domaine_hebergeur'
  }
  const parties = hote.split('.')
  for (let i = 0; i < parties.length - 1; i += 1) {
    if (WEBMAILS.has(parties.slice(i).join('.'))) return 'domaine_messagerie'
  }
  if (!urlRetenue(`https://${hote}/`)) return 'domaine_annuaire'
  return null
}

function cheminLisible(url) {
  try {
    const adresse = new URL(String(url))
    let chemin = `${adresse.pathname}${adresse.search}`
    try {
      chemin = decodeURIComponent(chemin)
    } catch {
      // chemin mal encodé : lu tel quel
    }
    return sansAccents(chemin.toLowerCase())
  } catch {
    return ''
  }
}

// Le pied de page du site : le dernier <footer> (les précédents sont souvent
// ceux d'un article ou d'une citation), ou un bloc nommé « footer » dans la
// seconde moitié du document. Marqué pour que le texte garde sa place.
function marquerPied(brut) {
  let debut = -1
  let fin = -1
  for (const m of brut.matchAll(/<footer\b/gi)) debut = m.index
  if (debut >= 0) {
    const fermeture = brut.slice(debut).search(/<\/footer\s*>/i)
    fin = fermeture < 0 ? brut.length : debut + fermeture
  }
  // Balises d'ouverture relevées par un motif linéaire, le mot cherché
  // ensuite dans chacune : « [^<>]*?(?:footer|pied…)[^<>]*> » relisait la
  // suite d'une balise restée ouverte à chaque « pied » du texte, en temps
  // quadratique (5 s pour 600 Ko).
  const balises = /<[a-z][a-z0-9]*\s[^<>]*>/gi
  balises.lastIndex = Math.ceil(brut.length / 2)
  for (let m = balises.exec(brut); m !== null; m = balises.exec(brut)) {
    if (!/footer|pied|colophon/i.test(m[0])) continue
    const nomme = [...m[0].matchAll(/\b(?:id|class)\s*=\s*["']([^"'<>]*)["']/gi)]
      .some((attribut) => attribut[1].toLowerCase().split(/\s+/).some((mot) => PIED_CLASSE.test(mot)))
    if (!nomme) continue
    if (debut < 0 || m.index < debut) debut = m.index
    fin = Math.max(fin, Math.min(brut.length, m.index + PIED_CLASSE_TAILLE))
    break
  }
  if (debut < 0) return brut
  return `${brut.slice(0, debut)}${PIED_DEBUT}${brut.slice(debut, fin)}${PIED_FIN}${brut.slice(fin)}`
}

function marqueProche(texte, position) {
  const fenetre = texte.slice(Math.max(0, position - FENETRE_CONTEXTE), position)
  let fin = -1
  for (const m of fenetre.matchAll(MARQUES_CONTACT)) fin = m.index + m[0].length
  return fin >= 0 && (fenetre.slice(fin).match(/\n/g) || []).length <= BLOCS_APRES_MARQUE
}

function dansLePied(texte, position) {
  const ouvert = texte.lastIndexOf(PIED_DEBUT, position)
  return ouvert >= 0 && texte.lastIndexOf(PIED_FIN, position) < ouvert
}

// Un vrai code postal, pas le NIC d'un SIRET, un montant ou une boîte postale.
function estCodePostal(texte, debut, fin) {
  const avant = texte.slice(Math.max(0, debut - 14), debut)
  if (/(?:\d{3}[ .]\d{3}[ .]\d{3}[ .]?|\d)$/.test(avant)) return false
  if (/\b(?:bp|cs|tsa|case|capital|ref|n|no|num|numero|art|article|lot|sku|id|siret|siren|rcs|tva)\W*$/.test(avant)) return false
  return !/^\s?(?:€|%|eur\b|euros?\b|ht\b|ttc\b|km\b|kg\b|m2\b|m²|habitants?\b|exemplaires?\b|salaries?\b|clients?\b|visiteurs?\b|personnes?\b)/
    .test(texte.slice(fin, fin + 14))
}

function codesPostaux(texte) {
  const codes = new Set()
  for (const m of texte.matchAll(CODE_POSTAL_PAGE)) {
    if (estCodePostal(texte, m.index, m.index + 5)) codes.add(m[0])
  }
  return codes
}

// Ponctuation, fin de bloc ou pied entre deux mots : ils ne se suivent pas
// dans un même nom. Un trait d'union collé (« Port-Neuf », « Port-de-Bouc »)
// les lie ; entouré d'espaces, il les sépare.
function separes(intervalle) {
  return /[,;:.!?|/()\n–—·•«»"\u0001\u0002]|\s-|-\s/.test(intervalle)
}

// Premier code postal après la voie, à moins de 120 caractères et de deux fins
// de bloc : le seul qui puisse être le sien. Rend son rang parmi les jetons.
function codePostalSuivant(texte, jetons, depuis, fin) {
  for (let j = depuis; j < jetons.length; j += 1) {
    const jeton = jetons[j]
    if (jeton.debut - fin > FENETRE_CODE_POSTAL) return null
    if ((texte.slice(fin, jeton.debut).match(/\n/g) || []).length > 2) return null
    if (/^\d{5}$/.test(jeton.v) && /^(?:0[1-9]|[1-8]\d|9[0-8])/.test(jeton.v) && estCodePostal(texte, jeton.debut, jeton.fin)) return j
  }
  return null
}

// La commune écrite juste après le code postal, s'il y en a une, doit être
// celle du registre : un même code postal couvre souvent plusieurs villages,
// et chacun a sa « Grande Rue » ou sa « place de l'Église ».
function communeDifferente(texte, jetons, j, communes) {
  const suivant = jetons[j + 1]
  if (!communes.size || !suivant || !/^[a-z]{2,}$/.test(suivant.v) || APRES_CODE_POSTAL.has(suivant.v)) return false
  const intervalle = texte.slice(jetons[j].fin, suivant.debut)
  if (intervalle.length > FENETRE_COMMUNE || intervalle.includes('\n')) return false
  return !communes.has(suivant.v)
}

// Mots écrits sur la page avec leur position, sans les mots vides ni ceux des
// adresses web et e-mail : le nom doit y être écrit, pas seulement porté par
// le domaine (« www.martin-fils.fr » n'écrit pas « Martin Fils »).
function jetonsNom(texte) {
  const jetons = []
  for (const morceau of texte.matchAll(/\S+/g)) {
    if (/@|^(?:https?:|www\.)|[a-z0-9]\.[a-z]{2,}/.test(morceau[0])) continue
    for (const m of morceau[0].matchAll(/[a-z0-9]+/g)) {
      if (MOTS_VIDES.has(m[0])) continue
      const debut = morceau.index + m.index
      jetons.push({ v: m[0], debut, fin: debut + m[0].length })
    }
  }
  return jetons
}

function motsDuNom(nom) {
  return [...preparerAdresse(texteLegal(nom)).matchAll(/[a-z0-9]+/g)].map((m) => m[0]).filter((mot) => !MOTS_VIDES.has(mot))
}

const forme = (mot) => SYNONYMES_FORME[mot] || mot

/**
 * Noms à retrouver collés à l'adresse : chacun en entier, mots de métier
 * compris (« Dupont Immobilier » n'est pas « Dupont Transactions »), formes
 * juridiques et mots vides retirés. Un nom légal d'un seul mot exige sa forme
 * juridique à côté de lui (« SCI Dupont ») : sans elle, le site de « Dupont
 * Plomberie » qui signe « Dupont » prouverait la SCI familiale installée à la
 * même adresse. Une enseigne, un nom commercial ou un sigle doit être dans le
 * même bloc que l'adresse : une galerie marchande les écrit partout ailleurs.
 */
function exigencesDuNom(entreprise, fiche, horsNom) {
  const noms = nomsDeLEntreprise(entreprise, fiche).map(({ nature, nom }) => {
    const mots = motsDuNom(nom)
    return { nature, mots, sequence: mots.filter((mot) => !FORMES.has(mot)) }
  })
  // Une variante du nom légal sans sa forme (« DUPONT » à côté de « SCI
  // DUPONT ») n'en dispense pas, ni une forme écrite entre parenthèses
  // (« DUPONT (SCI) »), que nomsDeLEntreprise range parmi les sigles.
  const formes = new Map()
  for (const brut of [entreprise?.nom, fiche?.nom]) {
    const sequence = motsDuNom(nomPrincipal(brut)).filter((mot) => !FORMES.has(mot))
    if (sequence.length !== 1) continue
    for (const mot of motsDuNom(brut)) {
      if (!FORMES.has(mot)) continue
      if (!formes.has(sequence[0])) formes.set(sequence[0], new Set())
      formes.get(sequence[0]).add(forme(mot))
    }
  }
  const exigences = []
  const vues = new Set()
  for (const { nature, sequence } of noms) {
    if (!sequence.some((mot) => distinctif(mot) && !horsNom.has(mot))) continue
    const memeBloc = nature !== 'nom'
    const cle = `${memeBloc}:${sequence.join(' ')}`
    if (vues.has(cle)) continue
    vues.add(cle)
    exigences.push({ sequence, formes: sequence.length === 1 ? formes.get(sequence[0]) ?? null : null, memeBloc })
  }
  return exigences
}

// Rang du premier jeton qui commence à `position` ou après.
function premierJeton(jetons, position) {
  let bas = 0
  let haut = jetons.length
  while (bas < haut) {
    const milieu = (bas + haut) >> 1
    if (jetons[milieu].debut < position) bas = milieu + 1
    else haut = milieu
  }
  return bas
}

// Le nom trouvé de i à b n'est ni prolongé d'un autre mot (« Dupont
// Plomberie », « Plomberie Dupont » ne sont pas « Dupont »), ni privé de la
// forme juridique qu'il exige. Une ponctuation, une forme juridique, un mot
// vide (« édité par Dupont ») ou l'adresse elle-même le bornent.
function nomEntier(texte, jn, i, b, exigence, debutAdresse) {
  const avant = jn[i - 1]
  const entreAvant = avant ? texte.slice(avant.fin, jn[i].debut) : ''
  if (avant && !(separes(entreAvant) || /[a-z0-9]/.test(entreAvant) || FORMES.has(avant.v) || INTRODUCTIONS.has(avant.v))) return false
  const apres = jn[b + 1]
  const entreApres = apres ? texte.slice(jn[b].fin, apres.debut) : ''
  if (apres && !(separes(entreApres) || FORMES.has(apres.v) || apres.debut === debutAdresse)) return false
  if (!exigence.formes?.size) return true
  return Boolean((avant && !separes(entreAvant) && exigence.formes.has(forme(avant.v)))
    || (apres && !separes(entreApres) && exigence.formes.has(forme(apres.v))))
}

/**
 * Le nom collé à l'adresse : d'un seul tenant, entier, à 200 caractères au
 * plus avant elle avec une fin de bloc au plus entre eux (aucune pour une
 * enseigne, un nom commercial ou un sigle), sans franchir le bord du pied de
 * page ; ou juste après son code postal, dans le même bloc. Un nom écrit
 * ailleurs sur la page (liste des entreprises hébergées, « nouvelle collection
 * chez Jules ») ne dit pas à qui est l'adresse.
 */
function nomColle(texte, jn, exigences, debut, cpFin) {
  for (const exigence of exigences) {
    const n = exigence.sequence.length
    // Un nom peut commencer bien avant sa fin : marge de 200 caractères.
    const depart = premierJeton(jn, debut - FENETRE_NOM_AVANT - 200)
    for (let i = depart; i + n <= jn.length && jn[i].debut <= cpFin + FENETRE_NOM_APRES; i += 1) {
      if (jn[i].v !== exigence.sequence[0]) continue
      let k = 1
      while (k < n && jn[i + k].v === exigence.sequence[k] && !separes(texte.slice(jn[i + k - 1].fin, jn[i + k].debut))) k += 1
      if (k < n) continue
      const b = i + n - 1
      let avant
      if (jn[b].fin <= debut) {
        const entre = texte.slice(jn[b].fin, debut)
        const fins = (entre.match(/\n/g) || []).length
        if (entre.length > FENETRE_NOM_AVANT || fins > (exigence.memeBloc ? 0 : 1) || /[\u0001\u0002]/.test(entre)) continue
        avant = true
      } else if (jn[i].debut >= cpFin) {
        const entre = texte.slice(cpFin, jn[i].debut)
        if (entre.length > FENETRE_NOM_APRES || /[\n\u0001\u0002]/.test(entre)) continue
        avant = false
      } else {
        continue
      }
      if (nomEntier(texte, jn, i, b, exigence, debut)) return { debut: jn[i].debut, fin: jn[b].fin, avant }
    }
  }
  return null
}

// Mentions légales en fiche : « Raison sociale : Martin et Fils », puis forme,
// capital, et plus bas « Siège social : 5 rue du Port ». Le nom et l'adresse y
// sont dans deux blocs, mais la rubrique dit que ce siège est celui de ce nom.
const ANNONCE_NOM = /\b(?:raison sociale|denomination(?: sociale)?|editeur(?: du (?:present )?site(?: internet| web)?)?|editrice|nom de l.?(?:entreprise|societe))\b ?:?|\bedite(?:e)?s? par\b/g
const MARQUE_SIEGE = /\b(?:siege(?: social)?|adresse(?: postale| du siege(?: social)?)?|situee?s?|sise?|domiciliee?|etablie?)\b/
// Une autre rubrique entre le nom et l'adresse : l'adresse peut être celle de
// l'hébergeur, du réalisateur ou d'un second éditeur.
const AUTRE_RUBRIQUE = /\b(?:raison sociale|denomination|editeur|editrice|edite(?:e)?s? par|heberg[a-z]*|hosting|hosted|realise[a-z]* par|concu[a-z]* par|developpe[a-z]* par|conception|realisation|prestataire)\b/
const FENETRE_IDENTITE = 500
const FENETRE_SIEGE = 60

/**
 * Le nom légal annoncé par une rubrique d'identité (« Raison sociale : »,
 * « Éditeur : », « édité par »), suivi à 500 caractères au plus de l'adresse
 * annoncée comme siège ou adresse, sans autre rubrique d'identité entre eux.
 * Les enseignes et noms commerciaux n'y entrent pas.
 */
function nomAnnonce(texte, jn, exigences, debut) {
  const lignes = texte.slice(Math.max(0, debut - FENETRE_SIEGE), debut).split('\n')
  if (!MARQUE_SIEGE.test(lignes.slice(-2).join('\n'))) return null
  const depart = Math.max(0, debut - FENETRE_IDENTITE - 200)
  let trouve = null
  for (const m of texte.slice(depart, debut).matchAll(ANNONCE_NOM)) {
    const finRubrique = depart + m.index + m[0].length
    // « édité par la société Martin et Fils », « Raison sociale : SARL Martin et Fils ».
    let i = premierJeton(jn, finRubrique)
    while (i < jn.length && FORMES.has(jn[i].v) && jn[i].debut < debut) i += 1
    if (i >= jn.length || jn[i].debut >= debut) continue
    const entre = texte.slice(finRubrique, jn[i].debut)
    if (/[,;.!?|/()–—·•«»"\u0001\u0002]/.test(entre) || (entre.match(/\n/g) || []).length > 1) continue
    for (const exigence of exigences) {
      if (exigence.memeBloc) continue
      const n = exigence.sequence.length
      if (i + n > jn.length) continue
      let k = 0
      while (k < n && jn[i + k].v === exigence.sequence[k] && (k === 0 || !separes(texte.slice(jn[i + k - 1].fin, jn[i + k].debut)))) k += 1
      if (k < n) continue
      const b = i + n - 1
      if (jn[b].fin > debut || debut - jn[b].fin > FENETRE_IDENTITE) continue
      const suite = texte.slice(jn[b].fin, debut)
      if (/[\u0001\u0002]/.test(suite) || AUTRE_RUBRIQUE.test(suite) || LISTE_TEXTE.test(suite)) continue
      if (nomEntier(texte, jn, i, b, exigence, debut)) trouve = { debut: jn[i].debut, fin: jn[b].fin, avant: true }
    }
  }
  return trouve
}

// Le bloc de l'adresse, nom retiré : « Centre commercial », « Pépinière du
// Port », « c/o » écrits autour d'elle disent une adresse partagée.
function lieuPartage(texte, nom, debut, cpFin) {
  const tete = Math.min(nom.debut, debut)
  const bloc = Math.max(tete - FENETRE_PARTAGE, texte.lastIndexOf('\n', tete - 1) + 1)
  const bout = Math.max(nom.fin, cpFin)
  const finLigne = texte.indexOf('\n', bout)
  const queue = Math.min(bout + FENETRE_NOM_APRES, finLigne < 0 ? texte.length : finLigne)
  const zone = `${texte.slice(bloc, nom.debut)} ${texte.slice(nom.fin, queue)}`
  return LIEU_PARTAGE_ECRIT.test(motsDe(zone))
}

function refusDeLaPage(page, texte) {
  if (LISTE_CHEMIN.test(cheminLisible(page.url))) return 'page_de_liste'
  const titre = /<h1\b[^<>]*>([\s\S]{0,300}?)<\/h1/i.exec(page.brut)
  if (titre && LISTE_TEXTE.test(normaliser(titre[1]))) return 'page_de_liste'
  if (codesPostaux(texte).size > CODES_POSTAUX_MAX) return 'trop_de_codes_postaux'
  return null
}

function adresseSurLaPage(page, voies, exigences) {
  const meilleur = { niveau: 0, raison: 'adresse_absente_du_site' }
  const noter = (raison) => {
    if (NIVEAU_ADRESSE[raison] > meilleur.niveau) Object.assign(meilleur, { niveau: NIVEAU_ADRESSE[raison], raison })
  }
  // Ni le code postal ni le plus long mot de la voie : inutile de relire la
  // page. Le mot seul suffit à la relire, pour dire « autre code postal ».
  if (!voies.some((voie) => page.legal.includes(voie.cp) || page.legal.includes(voie.repere))) return meilleur
  const texte = preparerAdresse(texteLegal(marquerPied(page.brut)))
  const jetons = jetonsAdresse(texte)
  let refusPage
  let jn
  for (const voie of voies) {
    const n = voie.sequence.length
    let examinees = 0
    for (let i = 0; i + n <= jetons.length && examinees < OCCURRENCES_MAX; i += 1) {
      if (jetons[i].v !== voie.sequence[0]) continue
      let k = 1
      while (k < n && jetons[i + k].v === voie.sequence[k]) k += 1
      if (k < n) continue
      examinees += 1
      const debut = jetons[i].debut
      const fin = jetons[i + n - 1].fin
      // « Bâtiment 5, rue du Port » : le 5 est celui du bâtiment, pas de la voie.
      const avant = jetons[i - 1]
      if (avant && COMPLEMENTS_NUMEROTES.has(avant.v) && !separes(texte.slice(avant.fin, debut))) continue
      if (texte.slice(debut, fin).includes('\n')) {
        noter('voie_coupee')
        continue
      }
      const suivant = jetons[i + n]
      if (suivant && !separes(texte.slice(fin, suivant.debut)) && /^[a-z]/.test(suivant.v)
        && !COMPLEMENTS.has(suivant.v) && !voie.communes.has(suivant.v)) {
        noter('voie_differente')
        continue
      }
      const j = codePostalSuivant(texte, jetons, i + n, fin)
      if (j === null || jetons[j].v !== voie.cp) {
        noter(j === null ? 'code_postal_absent' : 'code_postal_different')
        continue
      }
      if (communeDifferente(texte, jetons, j, voie.communes)) {
        noter('commune_differente')
        continue
      }
      const cpFin = jetons[j].fin
      if (refusPage === undefined) refusPage = refusDeLaPage(page, texte)
      if (refusPage) {
        noter(refusPage)
        continue
      }
      if (LISTE_TEXTE.test(texte.slice(Math.max(0, debut - FENETRE_LISTE), debut))) {
        noter('bloc_de_liste')
        continue
      }
      const contexte = ADRESSE_CHEMIN.test(cheminLisible(page.url)) || dansLePied(texte, debut) || marqueProche(texte, debut)
      if (!contexte) {
        noter('hors_contexte')
        continue
      }
      jn ??= jetonsNom(texte)
      const nom = nomColle(texte, jn, exigences, debut, cpFin) ?? nomAnnonce(texte, jn, exigences, debut)
      if (!nom) {
        noter('nom_absent')
        continue
      }
      // Nom écrit après l'adresse : ce qui les sépare peut annoncer une liste.
      if (!nom.avant && LISTE_TEXTE.test(texte.slice(cpFin, nom.fin))) {
        noter('bloc_de_liste')
        continue
      }
      if (lieuPartage(texte, nom, debut, cpFin)) {
        noter('adresse_partagee')
        continue
      }
      return { ok: true }
    }
  }
  return meilleur
}

// Rubrique où un site dit qui l'édite ou le possède. « Éditeur » et
// « propriétaire » seulement suivis de deux-points : « éditeur de logiciels »
// décrit un métier, pas le site. « Raison sociale » et « dénomination »,
// étiquettes de champ, aussi en tableau (la valeur dans la cellule suivante).
const RUBRIQUE_IDENTITE = /\bedite(?:e)?s? par\b|\b(?:editeur|editrice|proprietaire)(?: du (?:present )?site(?: internet| web)?)? ?:|\b(?:raison sociale|denomination(?: sociale)?)(?: ?:|\n)|\bla propriete (?:exclusive )?de\b/g
// Ce qui suit le nom dans une rubrique d'identité : ponctuation, chiffre,
// capital, immatriculation, siège, représentant, hébergeur.
const FIN_ENTITE = /[\n,;:()|"«»–—•·]|\s-\s|\d|(?<=[a-z]{3})\.(?=\s|$)|\b(?:au capital|capital|immatricul[a-z]*|inscrite?|enregistree?|dont|situee?s?|sise?|domicili[a-z]*|represente[a-z]*|siege|ayant|heberge[a-z]*|hebergeur|rcs|siren|siret|tva|numero|tel|telephone|adresse|en la personne)\b/
const ENTITE_MAX = 120

// Les étiquettes d'un formulaire (« Raison sociale : », « Dénomination : »)
// attendent la réponse du visiteur : elles ne disent rien du site. Un
// formulaire jamais fermé est gardé : mieux vaut un refus de trop.
function sansFormulaires(brut) {
  const morceaux = []
  const balises = /<form\b|<\/form\s*>/gi
  let curseur = 0
  let ouvert = -1
  for (let m = balises.exec(brut); m !== null; m = balises.exec(brut)) {
    const ouvrante = m[0][1] !== '/'
    if (ouvrante && ouvert < 0) {
      morceaux.push(brut.slice(curseur, m.index))
      ouvert = m.index
    } else if (!ouvrante && ouvert >= 0) {
      curseur = m.index + m[0].length
      ouvert = -1
    }
  }
  morceaux.push(brut.slice(ouvert >= 0 ? ouvert : curseur))
  return morceaux.join(' ')
}

/**
 * Une rubrique d'identité du site nomme-t-elle une autre entité que la nôtre ?
 * « Ce site est édité par Dupont Plâtrerie SARL » : le site est à elle, même
 * s'il écrit notre adresse et, plus loin, nos mots. Nos dirigeants comptent
 * parmi nos noms (« édité par Jean Martin, gérant »).
 */
function autreEditeur(pages, entreprise, fiche) {
  const noms = [
    ...nomsDeLEntreprise(entreprise, fiche).map(({ nom }) => nom),
    ...listeDe(fiche?.dirigeants)
      .filter((d) => d && !String(d.type || '').includes('morale') && !d.siren)
      .map((d) => `${d.prenoms ?? ''} ${d.nom ?? ''}`),
  ].filter((nom) => String(nom).trim())
  for (const page of pages) {
    const legal = /<form\b/i.test(page.brut) ? texteLegal(sansFormulaires(page.brut)) : page.legal
    for (const m of legal.matchAll(RUBRIQUE_IDENTITE)) {
      const depart = m.index + m[0].length
      const suite = legal.slice(depart, depart + ENTITE_MAX).replace(/^[\s:]+/, '')
      const coupe = suite.search(FIN_ENTITE)
      const entite = coupe >= 0 ? suite.slice(0, coupe) : suite
      if (!motsSignificatifs(entite).some(distinctif)) continue
      if (!noms.some((nom) => nomsProches(entite, nom))) return true
    }
  }
  return false
}

// Ordre de priorité des refus d'une adresse du registre, pour la mesure.
const REFUS_REGISTRE = ['adresse_domiciliation', 'adresse_boite_postale', 'adresse_sans_numero', 'adresse_sans_voie', 'adresse_absente']

function preuveParAdressePostale({ pages, entreprise, fiche, domaine, site, cites }) {
  const refusDomaine = domaineSansProprietaire(domaine, site)
  if (refusDomaine) return { raison: refusDomaine }
  // Plus strict que le veto : un seul autre SIREN cité hors de la rubrique de
  // l'hébergeur ou du réalisateur (un parent compris) suffit à refuser une
  // preuve qui n'en porte aucun. Le site d'un groupe relève de siren_parent.
  if ([...cites].some((cite) => cite !== String(entreprise.siren))) return { raison: 'autre_siren_cite' }

  const voies = []
  const refus = []
  for (const source of [entreprise, fiche?.etablissement, fiche?.siege]) {
    if (!source) continue
    const voie = voieDuRegistre(source)
    if (voie.refus) refus.push(voie.refus)
    else if (!voies.some((v) => v.cp === voie.cp && v.sequence.join(' ') === voie.sequence.join(' '))) voies.push(voie)
  }
  if (!voies.length) return { raison: REFUS_REGISTRE.find((raison) => refus.includes(raison)) || 'adresse_absente' }

  // Un mot du nom qui est aussi celui de l'adresse (« Boulangerie du Port »,
  // rue du Port ; « Dupont Toulon ») serait trouvé dans l'adresse elle-même.
  const horsNom = new Set()
  for (const source of [entreprise, fiche?.etablissement, fiche?.siege]) {
    for (const mot of normaliser(`${source?.adresse ?? ''} ${source?.ville ?? ''} ${source?.commune ?? ''}`).split(' ')) {
      if (!mot) continue
      horsNom.add(mot)
      if (VOIES[mot]) horsNom.add(VOIES[mot])
    }
  }
  for (const voie of voies) for (const mot of [...voie.sequence, ...voie.communes]) horsNom.add(mot)
  const exigences = exigencesDuNom(entreprise, fiche, horsNom)
  if (!exigences.length) return { raison: 'nom_non_distinctif' }

  let meilleur = { niveau: -1, raison: 'adresse_absente_du_site' }
  for (const page of pages) {
    const resultat = adresseSurLaPage(page, voies, exigences)
    if (resultat.ok) {
      // Lue seulement quand tout le reste concorde : c'est le dernier mot.
      if (autreEditeur(pages, entreprise, fiche)) return { raison: 'autre_editeur' }
      return { detail: { url: page.url } }
    }
    if (resultat.niveau > meilleur.niveau) meilleur = resultat
  }
  return { raison: meilleur.raison }
}

// Chaque page n'est décodée qu'une fois : elle peut peser 1,5 Mo.
function pagesDuSite(pages, site) {
  const retenues = []
  for (const page of Array.isArray(pages) ? pages : []) {
    // Une page hors du domaine (annuaire, registre) ne prouve rien sur lui.
    if (domaineEnregistrable(page?.url) !== site) continue
    const brut = String(page?.texte ?? page?.html ?? '')
    const legal = texteLegal(brut)
    retenues.push({ url: page.url, brut, legal, citations: citer(legal), mots: motsDe(legal) })
  }
  return retenues
}

/**
 * Le site appartient-il à l'entreprise ? Renvoie { type, detail } avec type
 * 'siren', 'adresse_postale', 'siren_parent', 'rdap_afnic', 'wikidata' ou
 * 'osm_siret' (dans cet ordre de priorité), sinon { type: null, raison, veto?,
 * bloquee?, detail } — `detail` donne alors la raison de chaque preuve faible
 * écartée, pour la mesure. 'adresse_postale' et 'osm_siret' ne s'essaient
 * qu'avec `options.<preuve> === true` ; les autres preuves faibles, sauf
 * `false` explicite. `osm` : { objets } de la carte locale dont le site est
 * cet hôte (site-officiel-v2.mjs).
 */
export function preuveDuSite({
  pages = [],
  entreprise = {},
  fiche = null,
  parents = [],
  titulaire = null,
  wikidata = null,
  osm = null,
  domaine = null,
  options = {},
} = {}) {
  // Seul un `false` explicite coupe une preuve : une option laissée vide
  // (`{ rdap_afnic: config.rdap }` sans valeur) garde celle par défaut.
  const drapeaux = Object.fromEntries([
    ...Object.entries(DRAPEAUX).map(([cle, defaut]) => [cle, (options?.[cle] ?? defaut) !== false]),
    ...DRAPEAUX_EXPLICITES.map((cle) => [cle, options?.[cle] === true]),
  ])
  const siren = String(entreprise?.siren || '')
  if (!/^\d{9}$/.test(siren)) return { type: null, raison: 'siren_invalide' }
  // Sans domaine, rien ne distingue le site d'un annuaire qui recopie le SIREN.
  const site = domaineEnregistrable(domaine)
  if (!site) return { type: null, raison: 'domaine_absent' }
  const lues = pagesDuSite(pages, site)

  const avecSiren = lues.find((page) => porteLeSiren(page.brut, siren))
  if (avecSiren) return { type: 'siren', detail: { url: avecSiren.url } }
  // Le numéro de TVA contient le SIREN, collé à sa clé : porteLeSiren ne l'y voit pas.
  const avecTva = lues.find((page) => page.citations.some((citation) => citation.siren === siren))
  if (avecTva) return { type: 'siren', detail: { url: avecTva.url } }

  const listeParents = Array.isArray(parents) ? parents.filter(Boolean) : []
  // SIREN qui ne trahissent pas un autre propriétaire : le nôtre et ceux des
  // parents, sauf un commissaire aux comptes.
  const nos = new Set([siren])
  for (const parent of [...listeParents, ...listeDe(fiche?.dirigeants).filter((d) => d?.type === 'morale')]) {
    if (sirenValide(parent?.siren) && !controleur(qualiteDe(parent, fiche))) nos.add(String(parent.siren))
  }
  const cites = new Set()
  for (const page of lues) {
    for (const { siren: cite, tiers } of page.citations) {
      if (!(tiers && drapeaux.tiers_hors_veto)) cites.add(cite)
    }
  }
  const etrangers = [...cites].filter((cite) => !nos.has(cite))

  const contexte = {
    pages: lues,
    entreprise,
    fiche,
    parents: listeParents,
    titulaire,
    wikidata,
    osm,
    domaine,
    site,
    cites,
    etrangers,
    lieux: [entreprise, fiche?.etablissement].map(lieuDe).filter(Boolean),
  }
  const essais = {}
  let preuve = null
  for (const [type, essai] of [
    ['adresse_postale', preuveParAdressePostale],
    ['siren_parent', preuveParParent],
    ['rdap_afnic', preuveParRdap],
    ['wikidata', preuveParWikidata],
    ['osm_siret', preuveParOsm],
  ]) {
    if (!drapeaux[type]) {
      essais[type] = 'desactivee'
      continue
    }
    const resultat = essai(contexte)
    if (resultat.detail) {
      preuve = { type, detail: resultat.detail }
      break
    }
    essais[type] = resultat.raison
  }

  // Veto : le site cite des SIREN, aucun n'est le nôtre ni celui d'un parent.
  // Risque inverse : un site qui ne cite que son hébergeur serait refusé à
  // tort, d'où l'exclusion des SIREN cités dans la rubrique d'un tiers.
  // Seul le lien déclaré dans Wikidata pour notre SIREN le lève (réponse
  // complète, jeton `wikidata`) : le site est alors celui du groupe.
  if (cites.size && etrangers.length === cites.size) {
    if (drapeaux.wikidata && wikidata?.complet === true) {
      const lien = lienDeGroupeWikidata(contexte)
      if (lien.detail) return { type: 'wikidata', detail: lien.detail }
      essais.groupe_wikidata = lien.raison
    }
    return { type: null, raison: 'siren_conflit', veto: 'siren_conflit', ...(preuve ? { bloquee: preuve.type } : {}), detail: essais }
  }
  // Sans veto, un site déclaré dans Wikidata qui cite le SIREN d'un parent et
  // pas le nôtre est édité par le groupe : ses adresses sont celles du groupe.
  if (preuve?.type === 'wikidata' && wikidata?.complet === true && cites.size > 0) {
    return { type: 'wikidata', detail: { ...preuve.detail, groupe: true, groupeDansWikidata: [...cites].every((s) => listeDe(wikidata.groupe).map(String).includes(s)) } }
  }
  // Site déclaré dans Wikidata qui ne porte pas notre SIREN (sinon la preuve
  // serait 'siren'), alors que Wikidata nous range sous un parent ou un
  // propriétaire, ou déclare la section d'un pays d'un site plus large
  // (« groupe.com/fr-fr ») : c'est le site du groupe, ses adresses aussi (une
  // boîte RH mondiale n'est pas « publiée par l'entreprise »).
  if (preuve?.type === 'wikidata' && wikidata?.complet === true && (wikidata.parente === true || sectionDePays(wikidata.url))) {
    return { type: 'wikidata', detail: { ...preuve.detail, groupe: true, groupeDansWikidata: wikidata.parente === true } }
  }
  return preuve || { type: null, raison: 'aucune_preuve', detail: essais }
}
