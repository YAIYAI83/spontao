// Recherche élargie : l'adresse que le site de l'entreprise ne donne pas,
// cherchée comme une personne la cherche sur Google (« SPT MARINE mail »).
//
// Décision produit du 02/10/2026 (« Si tu vas pas chercher loin ») : quand
// le site, la recherche de site et la déduction n'ont rien donné, deux
// recherches web au plus, annuaires compris cette fois :
//   1. l'entreprise : « nom ville email contact », « nom adresse mail », son
//      sigle, son SIREN ;
//   2. le domaine au nom de l'entreprise ou d'une sœur, vu dans les premiers
//      résultats ou deviné (forme du nom en .fr/.com qui reçoit du courrier) :
//      « @domaine », « nom mail », comme une personne sur Google ; sinon la
//      première société liée, par son nom et son SIREN.
// Une adresse n'est retenue que si le MÊME extrait, ou la même page relue par
// notre robot poli, la rattache, par la mention la plus proche :
//   - à l'entreprise : son SIREN (écrit de n'importe quelle façon), son nom
//     exact avec son code postal, ou l'adresse exacte de son siège (numéro,
//     voie, code postal ; ajouté le 08/10 sur preuve : l'annuaire qui donnait
//     l'adresse du groupe de SPT MARINE écrit un sigle et l'adresse, pas le
//     SIREN) ;
//   - ou à une société sœur prouvée par le registre : même dirigeant personne
//     morale (président, gérant, directeur général — jamais un commissaire aux
//     comptes ni un fonds) ET même adresse de siège. Le dirigeant lui-même,
//     installé à la même adresse, compte comme le groupe. Un siège partagé
//     désigne chacune : le domaine de l'adresse tranche (au nom de laquelle ?).
// Puis elle passe au vérificateur SMTP : seule « valide » sur un domaine qui
// n'accepte pas tout est gardée, en « verifiee_smtp » (confirmée par le
// serveur de l'entreprise, jamais « publiée par elle »).
//
// Ce qui est toujours écarté, et compté pour la décision produit :
//   - une adresse plus proche, dans le texte, du SIREN d'une autre société que
//     du nôtre (annuaire qui liste ses voisines), ou à égale distance ;
//   - une boîte nominative ; celle d'un dirigeant personne physique inscrit au
//     registre seulement avec un accord explicite (DEDUCTION_PERSONNES,
//     option `personnes`), comme pour la déduction ;
//   - toute boîte grand public (orange.fr, gmail.com…) : dans un annuaire,
//     celle d'un artisan voisin se rattache trop facilement à nous, et rien ne
//     dit à qui elle est. Celle que l'entreprise publie sur son propre site
//     reste trouvée par la lecture du site (publiee_webmail) ;
//   - un domaine qui ne porte pas le nom légal de l'entité (cabinet d'avocats
//     d'une annonce légale, ancienne agence web, concurrent au nom de métier
//     et de ville comme « plomberie-marseille »), ou celui de l'annuaire
//     lui-même, ou un exemple de gabarit (« contact@entreprise.fr ») ;
//   - un domaine sans MX, un serveur qui accepte tout, un avis inconnu ;
//   - toute page d'archive (web.archive.org) : jamais une source.
//
// Rien de ce que rend le moteur n'est gardé (conditions de Parallel, question
// ouverte) : seule notre conclusion vérifiée va au cache commun, sans lien
// vers la page. Les comptes rendus ne portent jamais d'adresse ni de nom.
import { ficheParSiren } from './company-search.mjs'
import { deduireAdresses } from './deduction-adresses.mjs'
import { domaineEnregistrable } from './dns.mjs'
import { horsSujetV2, WEBMAILS } from './extraction-adresses.mjs'
import { creerLecteur, nettoyerHtml } from './lecture-web.mjs'
import { FORMES, motsDistinctifs, MOTS_VIDES, sirenValide } from './preuve-site.mjs'
import {
  creerRechercheExtraits,
  DOMAINES_EXCLUS,
  estPersonnePhysique,
  natureJuridiqueParSiren,
  NOMS_EXCLUS,
  sourceInterdite,
} from './recherche-web.mjs'

export const APPELS_MAX = 2
export const SESSIONS_SMTP_MAX = 2
// Sous échéance (option `echeance`) : ce qu'il faut garder pour la session
// SMTP qui confirmerait une candidate (même réserve qu'adresse-entreprise.mjs),
// et le temps minimal d'un appel au moteur. Un appel qui ne laisserait pas
// cette réserve ne part pas : il serait payé pour rien.
const SESSION_RESERVE_MS = 40_000
const APPEL_MIN_MS = 5_000
const APPEL_MAX_MS = 10_000
const PAGES_MAX_MS = 15_000
const ADRESSES_PAR_SESSION = 4
const PAGES_PAR_APPEL = 3
const ENTITES_LIEES_MAX = 4
const DIRIGEANTS_MORAUX_MAX = 2
const DOMAINES_DEVINES_MAX = 12
// Au-delà de 600 caractères, une adresse et un numéro ne parlent plus de la
// même chose sur une page d'annuaire : la rubrique suivante a commencé.
const DISTANCE_MAX = 600
const FENETRE_CODE_POSTAL = 150
const API_REGISTRE = 'https://recherche-entreprises.api.gouv.fr/search'

// Provenance notée au journal (motif), jamais l'adresse.
export const PROVENANCES = Object.freeze({ meme: 'annuaire_web', soeur: 'groupe_web', parent: 'groupe_web' })
const RANG_RELATION = { meme: 0, soeur: 1, parent: 2 }
const RANG_LIEN = { siren: 0, nom_cp: 1, adresse: 2 }
const ordreDesLiens = (a, b) => RANG_RELATION[a.relation] - RANG_RELATION[b.relation] || RANG_LIEN[a.par] - RANG_LIEN[b.par]
// Formes abrégées d'un type de voie, pour reconnaître l'adresse du siège.
const VARIANTES_VOIE = {
  chemin: ['ch', 'che', 'chem'], avenue: ['av', 'ave'], boulevard: ['bd', 'bld', 'blvd', 'bvd'], route: ['rte'],
  rue: ['r'], place: ['pl'], impasse: ['imp'], allee: ['all'], faubourg: ['fbg'], square: ['sq'], cours: ['crs'],
  quai: ['qu'], saint: ['st'], sainte: ['ste'],
}

/** RECHERCHE_ELARGIE=oui : l'étape est éteinte par défaut, à allumer après la mesure. */
export function rechercheElargieDemandee(valeur) {
  return String(valeur ?? '').trim().toLowerCase() === 'oui'
}

// ——— Texte ———

const ENTITES = { nbsp: ' ', amp: '&', apos: "'", rsquo: "'", quot: '"', laquo: ' ', raquo: ' ', ndash: '-', mdash: '-', commat: '@', period: '.' }

function decoderEntites(texte) {
  const caractere = (code) => {
    try {
      return String.fromCodePoint(code)
    } catch {
      return ' '
    }
  }
  return String(texte)
    .replace(/&#(\d{1,7});?/g, (_, n) => caractere(Number(n)))
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_, h) => caractere(parseInt(h, 16)))
    .replace(/&([a-z])(acute|grave|circ|uml|cedil|ring|tilde|slash);/gi, '$1')
    .replace(/&([a-z]+);/gi, (tout, nom) => ENTITES[nom.toLowerCase()] ?? tout)
}

/**
 * Texte de travail : minuscules sans accents, espaces ramenés à une espace
 * (les sauts de ligne gardés : ils séparent les rubriques), « [at] » et
 * « (dot) » recollés. Toutes les positions se comptent sur lui.
 */
export function texteCanonique(texte) {
  return decoderEntites(texte)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[\t\r\f\v  -​  　]+/g, ' ')
    .replace(/ ?[[(] ?(?:at|arobase) ?[\])] ?/g, '@')
    .replace(/ ?[[(] ?(?:dot|point) ?[\])] ?/g, '.')
}

const FIN_DE_BLOC = /<\/?(?:p|div|li|ul|ol|dl|dt|dd|h[1-6]|hr|br|table|thead|tbody|tr|td|th|section|article|header|footer|aside|nav|main|address|blockquote|pre|figure|figcaption|form|fieldset|legend)\b[^<>]*>/gi

// Adresse masquée par Cloudflare (« email-protection ») : la clé est le
// premier octet, chaque octet suivant lui est combiné (XOR).
function decoderCloudflare(hex) {
  if (!/^(?:[0-9a-f]{2}){2,128}$/i.test(hex)) return ''
  const cle = parseInt(hex.slice(0, 2), 16)
  let texte = ''
  for (let i = 2; i < hex.length; i += 2) texte += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ cle)
  return texte
}

/**
 * Texte visible d'une page, sans scripts ni commentaires : les adresses des
 * liens mailto et des protections Cloudflare y sont écrites à leur place,
 * pour que leur distance au SIREN se mesure comme celle du texte.
 */
export function texteDeLaPage(html) {
  const propre = nettoyerHtml(String(html || '').slice(0, 600_000))
    .replace(/<a\b[^<>]*?\bhref\s*=\s*["']?mailto:([^"'\s<>?]{3,200})[^<>]*>/gi, (_, cible) => {
      let adresse = cible
      try {
        adresse = decodeURIComponent(cible)
      } catch {
        // gardée telle quelle
      }
      return ` ${adresse} `
    })
    .replace(/<[^<>]*\bdata-cfemail\s*=\s*["']?([0-9a-f]{4,256})[^<>]*>/gi, (_, hex) => ` ${decoderCloudflare(hex)} `)
    .replace(/\/cdn-cgi\/l\/email-protection#([0-9a-f]{4,256})/gi, (_, hex) => ` ${decoderCloudflare(hex)} `)
  const titre = /<title[^<>]*>([^<]{0,300})/i.exec(propre)?.[1] || ''
  const corps = propre.replace(/\s+/g, ' ').replace(FIN_DE_BLOC, '\n').replace(/<[^<>]*>/g, ' ')
  return texteCanonique(`${titre}\n${corps}`).replace(/ *\n[\s\n]*/g, '\n').replace(/ {2,}/g, ' ')
}

function ascii(texte) {
  return String(texte ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/œ/g, 'oe').replace(/æ/g, 'ae').replace(/&/g, ' et ')
}

// Mots d'un nom d'entreprise, sigle entre parenthèses et forme juridique ôtés.
function motsDuNom(nom) {
  return ascii(String(nom || '').replace(/\([^)]*\)/g, ' '))
    .replace(/['’]/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((mot) => mot && !FORMES.has(mot))
}

const echapper = (texte) => texte.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// ——— Adresses écrites dans un texte ———

const EMAIL = /^[a-z0-9._%+-]{1,64}@(?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24}$/
const LOCAL = /[a-z0-9._%+-]/
const DOMAINE = /[a-z0-9.-]/
// Gabarits d'annuaire et exemples : « contact@entreprise.fr » existe parfois
// vraiment (MX compris) mais n'est l'adresse de personne.
const DOMAINES_GABARITS = /^(?:entreprise|entreprises|societe|company|domaine|domain|exemple|example|test|email|mail|monsite|votresite|site|nomdedomaine|votredomaine|mondomaine|masociete|votresociete|monentreprise|votreentreprise|x+|abc|nom)\.[a-z]{2,24}$/
const LOCALES_GABARITS = /^(?:prenom[._-]?nom|nom[._-]?prenom|votre[._-]?(?:nom|email|mail|adresse)|e-?mail|adresse|x{2,}|test|exemple|example|nom|prenom|vous)$/

/** Adresses écrites dans un texte canonique, avec leur position, sans les boîtes hors sujet ni les gabarits. */
export function adressesDuTexte(texte) {
  const trouvees = []
  let depuis = 0
  for (;;) {
    const arobase = texte.indexOf('@', depuis)
    if (arobase < 0) break
    depuis = arobase + 1
    let debut = arobase
    while (debut > 0 && arobase - debut < 64 && LOCAL.test(texte[debut - 1])) debut -= 1
    let fin = arobase + 1
    while (fin < texte.length && fin - arobase < 254 && DOMAINE.test(texte[fin])) fin += 1
    // Ponctuation collée à l'adresse (« .contact@x.fr. ») : hors de l'adresse.
    while (debut < arobase && /[._%+-]/.test(texte[debut])) debut += 1
    while (fin > arobase + 1 && /[.-]/.test(texte[fin - 1])) fin -= 1
    const email = texte.slice(debut, fin)
    if (!EMAIL.test(email)) continue
    const [locale, domaine] = email.split('@')
    if (locale.endsWith('.') || locale.includes('..') || domaine.split('.').some((e) => e.startsWith('-') || e.endsWith('-'))) continue
    if (horsSujetV2(email) || LOCALES_GABARITS.test(locale) || DOMAINES_GABARITS.test(domaineEnregistrable(domaine) || domaine)) continue
    trouvees.push({ email, debut, fin })
  }
  return trouvees
}

// ——— Ce qui désigne une entreprise dans un texte ———

// Neuf chiffres groupés ou non, le NIC d'un SIRET derrière, ou un numéro de
// TVA (FR + clé + SIREN) : le SIREN « écrit de n'importe quelle façon ».
const NUMERO = /(?<![0-9])(?:fr ?\d{2} ?)?(\d{3})[ .\n-]?(\d{3})[ .\n-]?(\d{3})(?:[ .\n-]?\d{5}|[ .\n-]?\d{3}[ .\n]\d{2})?(?![0-9])/g

/** SIREN valides (clé de Luhn) écrits dans le texte, avec leur position. Jamais un montant de capital. */
export function sirensDuTexte(texte) {
  const trouves = []
  for (const m of texte.matchAll(NUMERO)) {
    const siren = `${m[1]}${m[2]}${m[3]}`
    if (!sirenValide(siren)) continue
    if (/capital[^0-9]{0,25}$/.test(texte.slice(Math.max(0, m.index - 35), m.index))) continue
    trouves.push({ siren, debut: m.index, fin: m.index + m[0].length })
  }
  return trouves
}

// Mots qui peuvent suivre ou précéder le nom exact sans en faire un autre
// nom : « SPT MARINE est… », « SPT MARINE, 13015 », « la société SPT
// MARINE ». Tout autre mot (« SPT MARINE SERVICES ») désigne peut-être une
// autre entreprise : le nom ne vaut pas lien.
const AUTOUR_PERMIS = new Set([
  ...FORMES, ...MOTS_VIDES, 'a', 'est', 'sont', 'etait', 'situee', 'situe', 'sise', 'sis', 'domiciliee', 'domicilie',
  'basee', 'base', 'implantee', 'installee', 'creee', 'cree', 'fondee', 'immatriculee', 'enregistree', 'specialisee',
  'specialise', 'propose', 'offre', 'recrute', 'siren', 'siret', 'rcs', 'tva', 'naf', 'ape', 'tel', 'telephone', 'fax',
  'email', 'mail', 'courriel', 'e', 'contact', 'contacts', 'contacter', 'adresse', 'siege', 'social', 'numero', 'n', 'no',
  'site', 'web', 'www', 'http', 'https', 'cedex', 'france', 'dans', 'avec', 'qui', 'dont', 'depuis', 'vous', 'nous',
  'chiffre', 'effectif', 'activite', 'dirigeant', 'dirigeants', 'informations', 'fiche', 'annuaire', 'avis',
  'coordonnees', 'bilan', 'bilans', 'societe', 'entreprise', 'ste', 'soc', 'chez', 'recrutement', 'emploi', 'offres',
  'comment', 'ou', 'votre', 'notre', 'son', 'sa', 'ses', 'leur', 'cette', 'ce',
])

function motVoisin(texte, position, sens) {
  if (sens > 0) {
    const m = /^[^a-z0-9\n]{0,3}([a-z0-9]+)/.exec(texte.slice(position, position + 60))
    return m ? m[1] : null
  }
  const m = /([a-z0-9]+)[^a-z0-9\n]{0,3}$/.exec(texte.slice(Math.max(0, position - 60), position))
  return m ? m[1] : null
}

function voisinPermis(mot, lieux) {
  return mot === null || AUTOUR_PERMIS.has(mot) || /^\d+$/.test(mot) || lieux.has(mot)
}

function motifDuNom(nom) {
  const mots = motsDuNom(nom)
  // Un nom fait de mots génériques ou très courts (« SPT », « TRANSPORTS
  // MARTIN » si Martin est absent) ne suffit pas à désigner l'entreprise.
  if (!mots.length || !motsDistinctifs(nom).length) return null
  const corps = mots.map((mot) => (mot === 'et' ? '(?:et|&)' : echapper(mot))).join('[^a-z0-9\\n]{1,3}')
  return new RegExp(`(?<![a-z0-9])${corps}(?![a-z0-9])`, 'g')
}

/**
 * Le nom exact de l'entité, avec un de ses codes postaux à 150 caractères au
 * plus, et sans mot de plus qui en ferait un autre nom.
 */
function mentionsDuNom(texte, identite) {
  const mentions = []
  const codes = identite.codesPostaux.filter((cp) => /^\d{5}$/.test(cp))
  if (!codes.length) return mentions
  const motifCp = new RegExp(`(?<![0-9])(?:${codes.join('|')})(?![0-9])`)
  for (const nom of identite.nomsExacts) {
    const motif = motifDuNom(nom)
    if (!motif) continue
    for (const m of texte.matchAll(motif)) {
      const debut = m.index
      const fin = debut + m[0].length
      if (!voisinPermis(motVoisin(texte, fin, 1), identite.lieux) || !voisinPermis(motVoisin(texte, debut, -1), identite.lieux)) continue
      const autour = texte.slice(Math.max(0, debut - FENETRE_CODE_POSTAL), fin + FENETRE_CODE_POSTAL)
      if (!motifCp.test(autour)) continue
      mentions.push({ siren: identite.siren, debut, fin, par: 'nom_cp' })
    }
  }
  return mentions
}

/**
 * L'adresse exacte du siège de l'entité (numéro, voie, code postal), écrite
 * dans le texte avec ou sans abréviations (« 258 ch. de la Madrague-Ville,
 * 13015 »). Plusieurs entités du groupe partagent souvent ce siège : la
 * mention les désigne toutes, le domaine de l'adresse électronique tranche
 * ensuite (domaineDeLEntite). Une adresse sans numéro ou domiciliée n'a pas
 * de motif (adresseComparable rend null).
 */
function motifAdresse(adresseSiege) {
  const mots = String(adresseSiege || '').split(' ').filter(Boolean)
  const iCp = mots.findIndex((mot) => /^\d{5}$/.test(mot))
  if (iCp < 2 || !/^\d{1,4}$/.test(mots[0])) return null
  const voie = mots.slice(1, iCp)
  if (!voie.some((mot) => mot.length >= 3 && !MOTS_VIDES.has(mot))) return null
  const SEP = '[^a-z0-9\\n]{1,4}'
  const corps = voie.map((mot) => {
    if (MOTS_VIDES.has(mot)) return `(?:${echapper(mot)}${SEP})?`
    const formes = [mot, ...(VARIANTES_VOIE[mot] || [])].map(echapper).join('|')
    return `(?:${formes})${SEP}`
  }).join('')
  return new RegExp(`(?<![0-9])${echapper(mots[0])}(?: ?(?:bis|ter|[a-d]))?${SEP}${corps}${echapper(mots[iCp])}(?![0-9])`, 'g')
}

function mentionsDeLAdresse(texte, identites) {
  const mentions = []
  for (const identite of identites) {
    const motif = motifAdresse(identite.adresseSiege)
    if (!motif) continue
    for (const m of texte.matchAll(motif)) mentions.push({ siren: identite.siren, debut: m.index, fin: m.index + m[0].length, par: 'adresse' })
  }
  return mentions
}

const distance = (occurrence, mention) => (mention.fin <= occurrence.debut
  ? occurrence.debut - mention.fin
  : mention.debut >= occurrence.fin ? mention.debut - occurrence.fin : 0)

/**
 * Pour chaque adresse écrite dans un texte (extrait d'un résultat, ou page
 * relue), l'entité qui la désigne : la mention d'entreprise la plus proche
 * (SIREN, nom exact avec code postal, ou adresse exacte du siège), à 600
 * caractères au plus. Rend [{ email, lien: { siren, relation, par } | null,
 * liens, motif }] : liens, toutes nos entités à cette distance, du lien le
 * plus fort au plus faible ; motif ∈ sans_lien, autre_societe (la plus proche
 * est une autre société), ambigu (à égale distance d'une autre).
 */
export function liensDuTexte(texte, identites, { distanceMax = DISTANCE_MAX } = {}) {
  const parSiren = new Map(identites.map((identite) => [identite.siren, identite]))
  const mentions = [
    ...sirensDuTexte(texte).map((m) => ({ ...m, par: 'siren' })),
    ...identites.flatMap((identite) => mentionsDuNom(texte, identite)),
    ...mentionsDeLAdresse(texte, identites),
  ]
  return adressesDuTexte(texte).map((occurrence) => {
    let plus = Infinity
    let proches = []
    for (const mention of mentions) {
      const d = distance(occurrence, mention)
      if (d < plus) {
        plus = d
        proches = [mention]
      } else if (d === plus) {
        proches.push(mention)
      }
    }
    if (!proches.length || plus > distanceMax) return { email: occurrence.email, lien: null, liens: [], motif: 'sans_lien' }
    const connues = proches.filter((m) => parSiren.has(m.siren))
    if (connues.length < proches.length) {
      return { email: occurrence.email, lien: null, liens: [], motif: connues.length ? 'ambigu' : 'autre_societe' }
    }
    // Notre SIREN et celui d'une sœur à égale distance désignent le même
    // groupe : le lien le plus fort d'abord, les autres restent possibles
    // (un siège partagé désigne chaque société qui y siège).
    const liens = connues
      .map((m) => ({ siren: m.siren, relation: parSiren.get(m.siren).relation, par: m.par }))
      .sort(ordreDesLiens)
      .filter((l, i, tous) => tous.findIndex((x) => x.siren === l.siren && x.par === l.par) === i)
    return { email: occurrence.email, lien: liens[0], liens, motif: null }
  })
}

// ——— Le domaine et la boîte ———

// Formes sous lesquelles un nom s'écrit dans un domaine : mots collés (avec
// ou sans « et », « de »…), deux premiers mots, et pour un nom de trois mots
// ou plus, premier mot puis initiales (« SPT Maritime et Industriel » →
// sptmi) et initiales. Le premier mot seul seulement s'il est distinctif
// (« transports » ou « spt » désignent n'importe qui).
function formesDuNom(nom) {
  const tous = motsDuNom(nom)
  const mots = tous.filter((mot) => !MOTS_VIDES.has(mot))
  if (!mots.length) return []
  const formes = new Set([mots.join(''), tous.join('')])
  if (mots.length >= 2) formes.add(mots.slice(0, 2).join(''))
  if (mots.length >= 3) {
    formes.add(mots[0] + mots.slice(1).map((m) => m[0]).join(''))
    formes.add(mots.map((m) => m[0]).join(''))
  }
  if (motsDistinctifs(nom).includes(mots[0])) formes.add(mots[0])
  return [...formes].filter((forme) => forme.length >= 3)
}

function etiquetteDe(domaine) {
  const enregistrable = domaineEnregistrable(domaine) || domaine
  return enregistrable.split('.')[0].replace(/[^a-z0-9]/g, '')
}

// Ce qui peut entourer le nom dans un domaine sans en faire celui d'une autre
// entreprise : forme juridique, groupe, pays, lieu de l'entité, chiffres.
// « dupont-services » n'est pas « dupont » : un concurrent au nom voisin, cité
// près de notre SIREN, ne doit pas passer pour nous.
const AFFIXES_DOMAINE = new Set([
  ...FORMES, 'groupe', 'group', 'grp', 'france', 'fr', 'holding', 'officiel', 'officielle', 'entreprise', 'societe',
  'ste', 'ets', 'etablissements', 'contact', 'info', 'mail', 'web', 'online', 'net', 'pro', 'eu', 'europe',
])

// La commune n'entoure sans risque que le nom complet d'au moins deux mots :
// « plomberie-marseille » est le domaine de n'importe quel plombier de
// Marseille, « dupont-plomberie-marseille » celui de Dupont Plomberie.
function affixeNeutre(reste, identite, { lieux = true } = {}) {
  const seul = (mot) => AFFIXES_DOMAINE.has(mot) || (lieux && identite.lieux.has(mot)) || /^\d{1,5}$/.test(mot)
  if (!reste || seul(reste)) return true
  // Deux affixes collés : « groupefrance », « marseille13 ».
  for (let coupe = 2; coupe <= reste.length - 2; coupe += 1) {
    if (seul(reste.slice(0, coupe)) && seul(reste.slice(coupe))) return true
  }
  return false
}

// Noms de métier que la liste des mots génériques de preuve-site.mjs ne
// connaît pas : « PLOMBERIE AZUR » se distingue par « azur », pas par
// « plomberie ». Un domaine fait d'un métier (et d'une ville) désigne
// n'importe quelle entreprise de ce métier.
const METIERS = new Set([
  'plomberie', 'plombier', 'plombiers', 'menuiserie', 'menuisier', 'menuisiers', 'electricite', 'electricien',
  'electriciens', 'electrique', 'taxi', 'taxis', 'ambulance', 'ambulances', 'carrosserie', 'carrossier', 'maconnerie',
  'macon', 'macons', 'peinture', 'peintre', 'peintres', 'chauffage', 'climatisation', 'couverture', 'couvreur',
  'charpente', 'charpentier', 'serrurerie', 'serrurier', 'nettoyage', 'proprete', 'paysage', 'paysages', 'paysagiste',
  'jardin', 'jardins', 'coiffure', 'coiffeur', 'coiffeuse', 'esthetique', 'beaute', 'boucherie', 'charcuterie',
  'patisserie', 'fromagerie', 'traiteur', 'pizzeria', 'brasserie', 'demenagement', 'demenageur', 'demenageurs',
  'vitrerie', 'miroiterie', 'plaquiste', 'isolation', 'renovation', 'terrassement', 'assainissement', 'fleuriste',
  'fleurs', 'opticien', 'optique', 'dentaire', 'notaire', 'notaires', 'avocat', 'avocats', 'comptable', 'comptables',
  'comptabilite', 'assurance', 'assurances', 'courtage', 'mecanique', 'pneus', 'pneu', 'securite', 'gardiennage',
  'interim', 'recrutement', 'btp', 'marine', 'nautique', 'nautisme', 'restauration', 'boulanger', 'cuisine',
  'cuisines', 'carrelage', 'carreleur', 'sols', 'toiture', 'facade', 'facades', 'piscine', 'piscines', 'auto',
  'autos', 'moto', 'motos', 'velo', 'velos', 'nautic', 'expertise', 'diagnostic', 'diagnostics', 'imprimerie',
  'transport', 'transports', 'logistique', 'location', 'services', 'service',
])

function distinctifPourDomaine(mot, identite) {
  return !METIERS.has(mot) && !identite.lieux.has(mot) && !AFFIXES_DOMAINE.has(mot) && motsDistinctifs(mot).length > 0
}

/**
 * Les formes sous lesquelles un domaine peut porter le nom d'une entité.
 *   - Le nom légal (nomsExacts) collé, mots vides compris ou non : la forme
 *     « complète », seule à admettre un affixe neutre autour d'elle ;
 *   - pour un nom légal de trois mots ou plus, ses deux premiers mots, son
 *     premier mot suivi des initiales (« SPT Maritime et Industriel » → sptmi)
 *     et ses initiales : exactes, cinq lettres au moins pour une abréviation ;
 *   - l'enseigne, le sigle ou le nom commercial collés : exacts, cinq lettres
 *     au moins, et seulement s'ils portent un mot distinctif (« GARAGE » ne
 *     désigne personne).
 * Jamais le premier mot seul. Un nom légal fait seulement de métiers, de lieux
 * et de mots génériques ne donne aucune forme : aucun domaine ne le désigne à
 * coup sûr, hors du site prouvé.
 */
function formesDuDomaine(identite) {
  const formes = []
  const ajouter = (forme, complete, plusieursMots = true) => {
    if (forme.length >= (complete ? 4 : 5) && !formes.some((f) => f.forme === forme && f.complete === complete)) {
      formes.push({ forme, complete, plusieursMots })
    }
  }
  for (const nom of identite.nomsExacts) {
    const tous = motsDuNom(nom)
    const mots = tous.filter((mot) => !MOTS_VIDES.has(mot))
    if (!mots.some((mot) => distinctifPourDomaine(mot, identite))) continue
    ajouter(mots.join(''), true, mots.length > 1)
    ajouter(tous.join(''), true, mots.length > 1)
    if (mots.length >= 3) {
      if (mots.slice(0, 2).some((mot) => distinctifPourDomaine(mot, identite))) ajouter(mots.slice(0, 2).join(''), false)
      ajouter(mots[0] + mots.slice(1).map((m) => m[0]).join(''), false)
      ajouter(mots.map((m) => m[0]).join(''), false)
    }
  }
  for (const nom of identite.noms.filter((n) => !identite.nomsExacts.includes(n))) {
    const mots = motsDuNom(nom).filter((mot) => !MOTS_VIDES.has(mot))
    if (mots.some((mot) => distinctifPourDomaine(mot, identite))) ajouter(mots.join(''), false)
  }
  return formes
}

/**
 * Le domaine parle-t-il de l'entité ? Son étiquette est l'une de ses formes
 * (formesDuDomaine), ou son nom légal complet précédé ou suivi d'un affixe
 * neutre (« groupe-dupont-martin », « dupontmartin83 » ; la commune seulement
 * autour d'un nom de plusieurs mots). Sinon l'adresse est celle d'un tiers
 * cité sur la page (avocat d'une annonce légale, agence web, entreprise au nom
 * voisin, concurrent au nom de métier et de ville).
 */
export function domaineDeLEntite(domaine, identite) {
  const etiquette = etiquetteDe(domaine)
  if (!etiquette) return false
  if (identite.sites.some((site) => (domaineEnregistrable(site) || site) === (domaineEnregistrable(domaine) || domaine))) return true
  for (const { forme, complete, plusieursMots } of formesDuDomaine(identite)) {
    if (etiquette === forme) return true
    if (!complete) continue
    const options = { lieux: plusieursMots }
    if (etiquette.startsWith(forme) && affixeNeutre(etiquette.slice(forme.length), identite, options)) return true
    if (etiquette.endsWith(forme) && affixeNeutre(etiquette.slice(0, etiquette.length - forme.length), identite, options)) return true
  }
  return false
}

/**
 * Formes courtes d'une entité à donner aussi au moteur : sigle et noms
 * déclarés, puis, pour un nom de trois mots ou plus, premier mot et
 * initiales (SPT MARITIME ET INDUSTRIEL → sptmi). Une piste seulement : le
 * lien, le domaine et SMTP restent exigés.
 */
function aliasDe(identite) {
  const declares = identite.noms.filter((nom) => !identite.nomsExacts.includes(nom))
  const calcules = identite.nomsExacts.flatMap((nom) => {
    const mots = motsDuNom(nom).filter((mot) => !MOTS_VIDES.has(mot))
    return mots.length >= 3 ? [mots[0] + mots.slice(1).map((m) => m[0]).join('')] : []
  })
  return [...new Set([...declares, ...calcules])]
}

// Mots d'une boîte de fonction ou de lieu : l'adresse n'est celle de personne.
const MOTS_GENERIQUES = new Set([
  'recrutement', 'recrutements', 'recrute', 'rh', 'drh', 'job', 'jobs', 'career', 'careers', 'carriere', 'carrieres',
  'emploi', 'emplois', 'candidature', 'candidatures', 'talent', 'talents', 'stage', 'stages', 'alternance',
  'contact', 'contacts', 'info', 'infos', 'information', 'informations', 'accueil', 'direction', 'secretariat',
  'bonjour', 'hello', 'commercial', 'commerciale', 'commerce', 'administration', 'admin', 'administratif', 'compta',
  'comptabilite', 'gestion', 'service', 'services', 'client', 'clients', 'clientele', 'agence', 'siege', 'support',
  'sav', 'office', 'equipe', 'team', 'general', 'generale', 'ressources', 'humaines', 'communication', 'marketing',
  'presse', 'press', 'facturation', 'factures', 'devis', 'commande', 'commandes', 'boutique', 'magasin', 'atelier',
  'reservation', 'reservations', 'juridique', 'achat', 'achats', 'vente', 'ventes', 'sales', 'export', 'qualite',
  'technique', 'travaux', 'chantier', 'chantiers', 'etudes', 'be', 'production', 'logistique', 'exploitation',
  'paie', 'personnel', 'mail', 'email', 'courrier', 'reception', 'standard', 'bureau', 'bureaux', 'france', 'groupe',
  'group', 'societe', 'ste', 'sas', 'sarl', 'sa', 'cabinet', 'secretariat', 'administratif', 'adm', 'dir', 'com',
])

function nomAffiche(dirigeant) {
  const prenom = String(dirigeant?.prenoms ?? '').trim().split(/[\s,]+/)[0] || ''
  const capitales = (texte) => texte.toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (_, avant, lettre) => avant + lettre.toUpperCase())
  return `${capitales(prenom)} ${capitales(String(dirigeant?.nom || '').trim())}`.trim() || null
}

/**
 * Boîte de fonction (rien que des mots de fonction, de lieu ou du nom de
 * l'entité) ou nominative. Une nominative n'est admise que si elle s'écrit
 * avec le nom d'un dirigeant personne physique inscrit au registre de
 * l'entité : son nom et sa qualité viennent alors du registre.
 */
export function natureDeLaBoite(email, identite) {
  const [locale, domaine] = email.split('@')
  const permis = new Set([
    ...MOTS_GENERIQUES,
    ...identite.lieux,
    ...identite.noms.flatMap((nom) => [...motsDuNom(nom), ...formesDuNom(nom)]),
    etiquetteDe(domaine),
  ])
  const morceaux = locale.split(/[._+-]+/).map((m) => m.replace(/\d+/g, '')).filter(Boolean)
  if (morceaux.length && morceaux.every((m) => permis.has(m))) return { boite: 'role' }
  for (const dirigeant of identite.dirigeants) {
    try {
      const siennes = deduireAdresses({ domaine, dirigeants: [dirigeant], max: 50 })
      if (siennes.some((c) => c.email === email && String(c.motif).startsWith('personne:'))) {
        return { boite: 'personne', personName: nomAffiche(dirigeant), roleLabel: String(dirigeant?.qualite || '').trim() || null }
      }
    } catch {
      // domaine ou nom refusé par la déduction : dirigeant suivant
    }
  }
  return { boite: 'nominative' }
}

const estWebmail = (domaine) => WEBMAILS.has(domaine) || WEBMAILS.has(domaineEnregistrable(domaine) || '')
const ANNUAIRES = new Set(DOMAINES_EXCLUS)
const NOMS_ANNUAIRES = new Set(NOMS_EXCLUS)
const estAnnuaire = (enregistrable) => [...ANNUAIRES].some((d) => enregistrable === d || enregistrable.endsWith(`.${d}`))
  || NOMS_ANNUAIRES.has(String(enregistrable).split('.')[0])

/**
 * Juge une adresse liée à une entité, sans réseau : { ok: true, boite,
 * personName, roleLabel } ou { ok: false, motif }. `source` est l'URL du
 * résultat (son propre domaine n'est jamais celui de l'entreprise).
 * `personnes` : la boîte nominative d'un dirigeant inscrit au registre est
 * admise (accord écrit DEDUCTION_PERSONNES) ; sinon elle compte comme toute
 * boîte nominative.
 */
export function jugerAdresse(email, lien, { identites, source = null, domainesExclus = [], personnes = false } = {}) {
  const domaine = email.slice(email.lastIndexOf('@') + 1)
  const enregistrable = domaineEnregistrable(domaine)
  if (!enregistrable) return { ok: false, motif: 'domaine_illisible' }
  if (sourceInterdite(`https://${domaine}/`)) return { ok: false, motif: 'archive' }
  const exclus = new Set(domainesExclus.map((d) => String(d).toLowerCase().replace(/^www\./, '')))
  if ([...exclus].some((d) => domaine === d || domaine.endsWith(`.${d}`))) return { ok: false, motif: 'domaine_exclu' }
  if (estAnnuaire(enregistrable)) {
    return { ok: false, motif: 'domaine_annuaire' }
  }
  const identite = identites.find((i) => i.siren === lien.siren)
  if (!identite) return { ok: false, motif: 'sans_lien' }
  // Une boîte grand public peut être celle de n'importe qui. Dans un annuaire,
  // celle de l'artisan voisin se trouve à quelques lignes de notre SIREN, et sa
  // partie locale faite du métier et de la ville passerait pour une boîte de
  // fonction. Jamais retenue ici : celle que l'entreprise publie sur son site
  // reste trouvée par la lecture du site, et dite grand public.
  if (estWebmail(domaine)) return { ok: false, motif: 'webmail' }
  if (!domaineDeLEntite(domaine, identite)) {
    // L'adresse de l'annuaire lui-même (son pied de page) se distingue
    // d'un tiers cité : elle est au domaine de la page lue.
    let hoteSource = null
    try {
      hoteSource = source ? domaineEnregistrable(new URL(source).hostname) : null
    } catch {
      hoteSource = null
    }
    return { ok: false, motif: hoteSource === enregistrable ? 'domaine_de_la_source' : 'domaine_sans_lien' }
  }
  const nature = natureDeLaBoite(email, identite)
  if (nature.boite === 'nominative' || (nature.boite === 'personne' && personnes !== true)) return { ok: false, motif: 'nominative' }
  return { ok: true, ...nature }
}

// ——— Registre : l'entreprise et son groupe ———

const QUALITE_DIRIGEANTE = /\b(president|presidente|gerant|gerante|cogerant|cogerante|directeur general|directrice generale|dirigeant|dirigeante)\b/
const QUALITE_CONTROLE = /commissaire|comptes|audit|\bcac\b|suppleant|\bvice\b/
const FONDS = new Set(['6430Z', '6630Z'])
const ABREVIATIONS = {
  av: 'avenue', ave: 'avenue', bd: 'boulevard', bld: 'boulevard', blvd: 'boulevard', pl: 'place', r: 'rue', rte: 'route',
  ch: 'chemin', che: 'chemin', chem: 'chemin', imp: 'impasse', all: 'allee', fbg: 'faubourg', sq: 'square', crs: 'cours',
  qu: 'quai', st: 'saint', ste: 'sainte', zi: 'zone industrielle', za: 'zone artisanale', zac: 'zone activite',
}

export function qualiteDirigeante(qualite) {
  const texte = ascii(qualite).replace(/[^a-z ]+/g, ' ')
  return QUALITE_DIRIGEANTE.test(texte) && !QUALITE_CONTROLE.test(texte)
}

/**
 * Adresse de siège comparable : abréviations développées, « cedex » ôté.
 * null pour une adresse qui ne désigne pas un lieu propre (sans numéro,
 * boîte postale, domiciliation « chez ») : deux sociétés domiciliées au même
 * centre d'affaires n'en deviennent pas sœurs.
 */
export function adresseComparable(adresse) {
  const mots = ascii(adresse).split(/[^a-z0-9]+/).filter(Boolean).map((mot) => ABREVIATIONS[mot] || mot)
  const texte = mots.join(' ').replace(/\bcedex( \d+)?\b/g, ' ').replace(/\s+/g, ' ').trim()
  if (!/\b\d{1,4}\b/.test(texte) || !/\b\d{5}\b/.test(texte)) return null
  if (/\b(?:chez|c o|domicil[a-z]*|bp|cs|tsa|boite postale)\b/.test(texte)) return null
  return texte
}

function nafNormalise(naf) {
  const code = String(naf || '').toUpperCase().replace(/[^0-9A-Z]/g, '')
  return /^\d{4}[A-Z]$/.test(code) ? code : null
}

function dirigeantsPublics(liste) {
  return (Array.isArray(liste) ? liste : []).map((d) => {
    if (d?.type === 'personne' || d?.type === 'morale') return d
    if (d?.type_dirigeant === 'personne physique') return { type: 'personne', prenoms: d.prenoms || null, nom: d.nom || null, qualite: d.qualite || null, siren: null }
    if (d?.type_dirigeant === 'personne morale') return { type: 'morale', prenoms: null, nom: d.denomination || null, qualite: d.qualite || null, siren: /^\d{9}$/.test(String(d.siren || '')) ? String(d.siren) : null }
    return null
  }).filter(Boolean)
}

function lieuxDe(...valeurs) {
  return new Set(valeurs.flatMap((v) => ascii(v).split(/[^a-z0-9]+/)).filter((mot) => mot.length >= 3 && !/^\d+$/.test(mot)))
}

/** Identité de l'entreprise elle-même, depuis la cascade et sa fiche du registre. */
export function identiteDeLEntreprise(entreprise, fiche, { siteDomaine = null } = {}) {
  const siege = fiche?.siege || {}
  const noms = [fiche?.nom, entreprise?.nom, fiche?.nomCommercial, fiche?.sigle, ...(fiche?.enseignes || [])]
    .map((n) => String(n || '').trim()).filter(Boolean)
  return {
    siren: String(entreprise.siren),
    relation: 'meme',
    noms: [...new Set(noms)],
    // Le nom exact, au sens du registre : ni enseigne ni sigle, souvent
    // génériques (« BOULANGERIE », « SPT »).
    nomsExacts: [...new Set([fiche?.nom, entreprise?.nom].map((n) => String(n || '').replace(/\([^)]*\)/g, ' ').trim()).filter(Boolean))],
    codesPostaux: [...new Set([entreprise?.codePostal, siege.codePostal, fiche?.etablissement?.codePostal].filter(Boolean).map(String))],
    lieux: lieuxDe(entreprise?.ville, siege.commune, fiche?.etablissement?.commune),
    dirigeants: dirigeantsPublics(fiche?.dirigeants).filter((d) => d.type === 'personne' && d.nom),
    sites: siteDomaine ? [siteDomaine] : [],
    adresseSiege: adresseComparable(siege.adresse),
  }
}

function identiteDuRegistre(brut, relation) {
  const siege = brut?.siege || {}
  const nom = String(brut?.nom_raison_sociale || brut?.nom_complet || '').trim()
  const noms = [nom, brut?.nom_complet, brut?.sigle, siege.nom_commercial, ...(Array.isArray(siege.liste_enseignes) ? siege.liste_enseignes : [])]
    .map((n) => String(n || '').trim()).filter(Boolean)
  return {
    siren: String(brut.siren),
    relation,
    noms: [...new Set(noms)],
    nomsExacts: [...new Set([nom, brut?.nom_complet].map((n) => String(n || '').replace(/\([^)]*\)/g, ' ').trim()).filter(Boolean))],
    codesPostaux: siege.code_postal ? [String(siege.code_postal)] : [],
    lieux: lieuxDe(siege.libelle_commune),
    ville: String(siege.libelle_commune || '').trim() || null,
    dirigeants: dirigeantsPublics(brut?.dirigeants).filter((d) => d.type === 'personne' && d.nom),
    dirigeantsMoraux: dirigeantsPublics(brut?.dirigeants).filter((d) => d.type === 'morale'),
    sites: [],
    adresseSiege: adresseComparable(siege.adresse),
    naf: nafNormalise(brut?.activite_principale),
    tranche: String(brut?.tranche_effectif_salarie || '').trim() || null,
    actif: brut?.etat_administratif === 'A',
  }
}

async function lireRegistre(parametres, { fetchImplementation, timeoutMs = 8000 }) {
  const url = new URL(API_REGISTRE)
  for (const [cle, valeur] of Object.entries(parametres)) url.searchParams.set(cle, String(valeur))
  const controle = new AbortController()
  const minuterie = setTimeout(() => controle.abort(), timeoutMs)
  try {
    const reponse = await fetchImplementation(url, { headers: { Accept: 'application/json' }, signal: controle.signal })
    if (!reponse?.ok) throw Object.assign(new Error(`registre_${reponse?.status || 'inconnu'}`), { retryable: true })
    const corps = await reponse.json()
    return Array.isArray(corps?.results) ? corps.results : []
  } finally {
    clearTimeout(minuterie)
  }
}

/**
 * Sociétés sœurs prouvées par le registre, et le dirigeant lui-même quand il
 * siège à la même adresse : même dirigeant personne morale (qualité
 * dirigeante, jamais un commissaire aux comptes, jamais un fonds 64.30Z ou
 * 66.30Z) ET même adresse de siège, propre (ni domiciliation ni boîte
 * postale). Deux lectures au plus par dirigeant moral : sa fiche (nature,
 * siège) et la recherche de son nom au code postal du siège, que l'API lit
 * aussi dans les dirigeants. Une panne du registre ne rend rien.
 */
export async function entreprisesLiees(identite, fiche, { fetchImplementation = fetch, timeoutMs = 8000 } = {}) {
  const cp = String(fiche?.siege?.codePostal || '')
  if (!identite.adresseSiege || !/^\d{5}$/.test(cp)) return []
  const parents = dirigeantsPublics(fiche?.dirigeants)
    .filter((d) => d.type === 'morale' && sirenValide(d.siren) && d.siren !== identite.siren && qualiteDirigeante(d.qualite))
    .slice(0, DIRIGEANTS_MORAUX_MAX)
  const liees = new Map()
  for (const parent of parents) {
    try {
      const lui = (await lireRegistre({ q: parent.siren, page: 1, per_page: 1 }, { fetchImplementation, timeoutMs }))
        .find((r) => String(r?.siren) === parent.siren)
      if (!lui) continue
      const identiteParent = identiteDuRegistre(lui, 'parent')
      // Un fonds préside des sociétés sans lien entre elles : jamais un groupe.
      if (!identiteParent.naf || FONDS.has(identiteParent.naf)) continue
      if (identiteParent.actif && identiteParent.adresseSiege === identite.adresseSiege) liees.set(parent.siren, identiteParent)
      const nom = String(lui.nom_raison_sociale || lui.nom_complet || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()
      if (nom.length < 3) continue
      for (const brut of await lireRegistre({ q: nom.slice(0, 200), code_postal: cp, etat_administratif: 'A', page: 1, per_page: 25 }, { fetchImplementation, timeoutMs })) {
        const soeur = identiteDuRegistre(brut, 'soeur')
        if (soeur.siren === identite.siren || soeur.siren === parent.siren || liees.has(soeur.siren) || !soeur.actif) continue
        if (soeur.adresseSiege !== identite.adresseSiege) continue
        if (!soeur.dirigeantsMoraux.some((d) => d.siren === parent.siren && qualiteDirigeante(d.qualite))) continue
        liees.set(soeur.siren, soeur)
      }
    } catch {
      // registre en panne : pas de groupe pour cette fois
    }
  }
  // Les sociétés d'exploitation d'abord (une holding publie rarement une
  // adresse), les plus grandes en tête.
  return [...liees.values()]
    .sort((a, b) => Number(a.naf === '6420Z') - Number(b.naf === '6420Z') || String(b.tranche || '').localeCompare(String(a.tranche || '')))
    .slice(0, ENTITES_LIEES_MAX)
}

// ——— Formulations ———

function nomCherchable(nom) {
  return String(nom || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
}

/** Ce qu'on demande au moteur pour une entité : « nom ville email contact », « nom adresse mail », le SIREN. */
export function formulationsElargies({ nom, ville, siren, alias = [] }) {
  const propre = nomCherchable(nom)
  const lieu = String(ville || '').replace(/\s+/g, ' ').trim().slice(0, 60)
  const requetes = []
  if (propre) requetes.push(`${propre}${lieu ? ` ${lieu}` : ''} email contact`, `${propre} adresse mail`)
  // Les PME utilisent souvent un sigle non déclaré au registre comme nom de
  // domaine et comme boîte générique (SPT MARITIME ET INDUSTRIEL → SPTMI).
  // Le moteur reçoit donc aussi la forme courte calculée depuis le nom légal.
  // Ce n'est qu'une piste : le lien juridique, le domaine et SMTP restent
  // obligatoires avant de retenir quoi que ce soit.
  const court = (Array.isArray(alias) ? alias : [])
    .map((valeur) => String(valeur || '').replace(/[^a-z0-9]/gi, '').trim())
    .find((valeur) => valeur.length >= 3 && valeur.length <= 15 && valeur.toLowerCase() !== propre.toLowerCase().replace(/[^a-z0-9]/g, ''))
  if (court) requetes.push(`${court} email contact`)
  if (/^\d{9}$/.test(String(siren || ''))) requetes.push(String(siren))
  return {
    objectif: `Adresse e-mail de contact publiée de l'entreprise française ${propre}${lieu ? ` (${lieu})` : ''}`
      + `${siren ? `, SIREN ${siren}` : ''} : sur son site, dans un annuaire d'entreprises ou une page qui la cite.`,
    requetes,
  }
}

/**
 * Le second appel : le domaine au nom d'une de nos entités vu au premier
 * (« @domaine », « domaine email contact »), puis la première société liée
 * (nom et ville, SIREN, sigle). Quatre formulations au plus, un appel.
 */
export function formulationsSuite(domaines = [], soeur = null, { objectif = '', nom = '', ville = '' } = {}) {
  const tld = (d) => (/\.(?:fr|com)$/.test(d.domaine) ? 0 : 1)
  // Un domaine vu dans les résultats passe avant un domaine deviné par le DNS.
  const tri = [...domaines].sort((a, b) => Number(b.n > 0) - Number(a.n > 0)
    || (RANG_RELATION[a.relation] ?? 3) - (RANG_RELATION[b.relation] ?? 3) || b.n - a.n || tld(a) - tld(b))
  const domaine = tri[0]?.domaine || null
  const second = tri.find((d) => d.domaine !== domaine && d.domaine.split('.')[0] !== domaine?.split('.')[0])?.domaine || null
  const requetes = []
  const ajouter = (q) => { if (q && !requetes.includes(q)) requetes.push(q) }
  const propre = nomCherchable(nom)
  const lieu = String(ville || '').replace(/\s+/g, ' ').trim().slice(0, 60)
  if (domaine) {
    // Ce qu'une personne tape (« SPT MARINE mail ») et le domaine lui-même :
    // une consigne courte, centrée sur le domaine, rend les annuaires qui
    // l'écrivent.
    ajouter(`@${domaine}`)
    ajouter(second ? `@${second}` : `${domaine} email`)
    if (propre) ajouter(`${propre} mail`)
    ajouter(soeur?.siren || null)
    return {
      objectif: `Adresse e-mail de contact publiée au domaine ${domaine}${second ? ` ou ${second}` : ''}${propre ? `, entreprise ${propre}` : ''}${lieu ? ` (${lieu})` : ''}`
        + `${soeur ? `, groupe ${nomCherchable(soeur.nomsExacts?.[0])}` : ''}.`,
      requetes: requetes.slice(0, 4),
    }
  }
  if (!soeur) return { objectif, requetes: [] }
  const f = formulationsElargies({ nom: soeur.nomsExacts?.[0], ville: soeur.ville, siren: soeur.siren, alias: aliasDe(soeur) })
  const [nomVille, nomMail, ...reste] = f.requetes
  for (const q of [nomVille, ...reste.filter((r) => /^\d{9}$/.test(r)), ...reste.filter((r) => !/^\d{9}$/.test(r)), nomMail]) ajouter(q)
  return { objectif: f.objectif, requetes: requetes.slice(0, 4) }
}

// ——— L'étape ———

const RESEAUX = new Set(['linkedin.com', 'facebook.com', 'instagram.com', 'twitter.com', 'x.com', 'youtube.com', 'tiktok.com', 'pinterest.com'])

function pageALire(url) {
  if (sourceInterdite(url)) return false
  let hote
  try {
    hote = new URL(url).hostname.toLowerCase()
  } catch {
    return false
  }
  const enregistrable = domaineEnregistrable(hote) || ''
  // L'annuaire officiel n'écrit jamais d'adresse électronique.
  return !RESEAUX.has(enregistrable) && !hote.endsWith('gouv.fr')
}

function rangDeBoite(email) {
  const locale = email.slice(0, email.indexOf('@'))
  if (/(recrut|rh\b|drh|emploi|job|career|carriere|candidat|talent|stage|alternance)/.test(locale)) return 0
  if (/^(contact|info|infos|accueil|bonjour|hello|direction|secretariat|administration)\b/.test(locale)) return 1
  return 2
}

const vide = () => ({
  resultats: 0, pagesLues: 0, candidats: 0, sessions: 0, entitesLiees: 0,
  liens: { siren: 0, nom_cp: 0, adresse: 0, soeur: 0, parent: 0 },
  ecartes: {},
  smtp: { valide: 0, invalide: 0, catch_all: 0, inconnu: 0, bloque: 0, indisponible: 0 },
})
const compter = (objet, cle, n = 1) => { objet[cle] = (objet[cle] || 0) + n }

/**
 * Motif court du journal des coûts pour un résultat de l'étape : la
 * provenance d'une adresse gardée (annuaire_web, groupe_web), la raison d'un
 * non-conclu, sinon ce qui a manqué (serveur qui accepte tout, boîte
 * nominative écartée…). Jamais une adresse ni un domaine.
 */
export function motifElargie(resultat) {
  if (resultat?.trouvee?.provenance) return resultat.trouvee.provenance
  if (resultat?.raison) return String(resultat.raison)
  const c = resultat?.comptes
  if (!c) return 'elargie_vide'
  if (c.smtp.catch_all > 0) return 'elargie_catch_all'
  if (c.smtp.invalide > 0) return 'elargie_invalide'
  if (c.smtp.inconnu > 0) return 'elargie_inconnu'
  if (c.ecartes.nominative > 0) return 'elargie_nominative'
  if (c.ecartes.sans_mx > 0) return 'elargie_sans_mx'
  if (c.resultats === 0) return 'elargie_sans_resultat'
  return 'elargie_sans_lien'
}

/**
 * L'étape elle-même, pour UNE entreprise. Ne lève jamais pour une panne :
 * rend { trouvee, conclu, raison, enAttente, appels, fournisseur, comptes }.
 *   trouvee : { email, provenance, relation, lien, motif: 'valide_role'|'valide_personne', personName, roleLabel } ;
 *   conclu  : faux quand rien ne permet de dire « rien » (moteur en panne ou
 *             refusé, vérificateur indisponible, bloqué ou muet, nature
 *             juridique inconnue, tour du vérificateur à attendre : enAttente
 *             en secondes) ;
 *   raison  : code court (non-conclu, ou « personne_physique » : étape
 *             sautée, rien demandé au moteur), ou null.
 * deps : { rechercher (creerRechercheExtraits), fiche?, fetchImplementation (registre),
 *   fetchPages? (pages des résultats, polies), resolveur ({ a, aaaa?, mx }), verifier(domaine, adresses)
 *   → { reponse } | { indisponible } | { enAttente } | { exclu }, domainesExclus?, siteDomaine?, lecteur?,
 *   appelsMax? (2 au plus), personnePhysique? (true/false si l'appelant le sait déjà), lireNature?,
 *   personnes? (true : la boîte nominative d'un dirigeant inscrit est admise, accord DEDUCTION_PERSONNES),
 *   sessionsMax? (2 au plus ; 1 en préparation, sa session réservée d'avance),
 *   echeance? (instant en ms) et horloge? : aucun appel au moteur ni lecture de page qui ne laisserait
 *   plus le temps d'une session SMTP,
 *   surCandidates? (mesure seulement : candidates liées, adresses comprises, jamais en production) }
 */
export async function chercherAdresseElargie(entreprise, deps = {}) {
  const {
    rechercher,
    fetchImplementation = fetch,
    fetchPages = fetchImplementation,
    resolveur,
    verifier,
    domainesExclus = [],
    siteDomaine = null,
    pagesParAppel = PAGES_PAR_APPEL,
    lireFiche = ficheParSiren,
    lireNature = natureJuridiqueParSiren,
    surCandidates = null,
  } = deps
  // Deux appels au moteur au plus par entreprise, quoi que demande l'appelant.
  const appelsMax = Math.min(APPELS_MAX, Number.isInteger(deps.appelsMax) && deps.appelsMax >= 0 ? deps.appelsMax : APPELS_MAX)
  const sessionsMax = Math.min(SESSIONS_SMTP_MAX, Number.isInteger(deps.sessionsMax) && deps.sessionsMax >= 0 ? deps.sessionsMax : SESSIONS_SMTP_MAX)
  const personnes = deps.personnes === true
  const horloge = typeof deps.horloge === 'function' ? deps.horloge : () => Date.now()
  const echeance = Number.isFinite(deps.echeance) ? deps.echeance : null
  const resteMs = () => (echeance === null ? Infinity : echeance - horloge())
  const comptes = vide()
  const sortie = (champs) => ({ trouvee: null, conclu: true, raison: null, enAttente: null, appels, fournisseur, comptes, ...champs })
  let appels = 0
  let fournisseur = null
  const siren = String(entreprise?.siren || '')
  if (!/^\d{9}$/.test(siren) || typeof rechercher !== 'function' || typeof verifier !== 'function') {
    return sortie({ conclu: false, raison: 'etape_mal_configuree' })
  }

  // Le nom d'un entrepreneur individuel est celui d'une personne : il ne part
  // jamais chez un moteur. Nature inconnue : on s'abstient sans rien conclure.
  let physique = deps.personnePhysique === true || deps.personnePhysique === false ? deps.personnePhysique : estPersonnePhysique(entreprise)
  if (physique === null) {
    const lue = await Promise.resolve(lireNature(siren, { fetchImplementation })).catch(() => null)
    physique = estPersonnePhysique(lue)
  }
  if (physique === true) return sortie({ raison: 'personne_physique' })
  if (physique !== false) return sortie({ conclu: false, raison: 'nature_inconnue' })

  let fiche = deps.fiche
  if (fiche === undefined) fiche = await Promise.resolve(lireFiche(siren, { fetchImplementation, codePostal: entreprise?.codePostal })).catch(() => null)
  const nous = identiteDeLEntreprise({ ...entreprise, siren }, fiche, { siteDomaine })
  const liees = fiche ? await entreprisesLiees(nous, fiche, { fetchImplementation }) : []
  comptes.entitesLiees = liees.length
  const identites = [nous, ...liees]

  let lecteur = deps.lecteur || null
  const lireUnePage = async (url) => {
    // Sous échéance, une page n'est lue que s'il reste ensuite le temps de la
    // session qui confirmerait ce qu'elle porte.
    if (resteMs() - SESSION_RESERVE_MS < APPEL_MIN_MS) return null
    if (!lecteur) {
      if (!resolveur || typeof resolveur.a !== 'function') return null
      const echeanceMs = Math.floor(Math.min(PAGES_MAX_MS, resteMs() - SESSION_RESERVE_MS))
      lecteur = creerLecteur({ fetchImplementation: fetchPages, resolveur, echeanceMs, requetesMax: 12, parHoteMax: 4, domainesExclus })
    }
    try {
      const lue = await lecteur.lire(url)
      return lue?.ok ? lue : null
    } catch {
      return null
    }
  }

  // Une adresse, toutes ses occurrences : la moindre qui désigne une autre
  // société l'écarte.
  const parAdresse = new Map()
  const noter = (trouvailles, source) => {
    for (const { email, lien, liens, motif } of trouvailles) {
      const fiche = parAdresse.get(email) || { email, liens: [], refus: null, sources: new Set() }
      if (motif === 'autre_societe' || motif === 'ambigu') fiche.refus = fiche.refus || motif
      else if (lien) fiche.liens.push(...(liens?.length ? liens : [lien]))
      fiche.sources.add(source)
      parAdresse.set(email, fiche)
    }
  }
  const dejaJugees = new Set()
  const sessionsDomaines = new Set()

  async function retenir() {
    const acceptees = []
    for (const fiche of parAdresse.values()) {
      if (dejaJugees.has(fiche.email)) continue
      dejaJugees.add(fiche.email)
      if (fiche.refus) {
        compter(comptes.ecartes, fiche.refus)
        continue
      }
      if (!fiche.liens.length) {
        compter(comptes.ecartes, 'sans_lien')
        continue
      }
      // Du lien le plus fort au plus faible : le premier qui tient (domaine au
      // nom de cette entité, boîte admise) est retenu ; sinon, le refus du
      // plus fort est compté.
      const liens = fiche.liens.sort(ordreDesLiens)
        .filter((l, i, tous) => tous.findIndex((x) => x.siren === l.siren && x.par === l.par) === i)
      const source = [...fiche.sources][0] || null
      let retenu = null
      let refus = null
      for (const lien of liens) {
        const verdict = jugerAdresse(fiche.email, lien, { identites, source, domainesExclus, personnes })
        if (verdict.ok) {
          retenu = { email: fiche.email, lien, ...verdict }
          break
        }
        refus = refus || verdict.motif
      }
      if (!retenu) {
        compter(comptes.ecartes, refus || 'sans_lien')
        continue
      }
      acceptees.push(retenu)
    }
    return acceptees.sort((a, b) => RANG_RELATION[a.lien.relation] - RANG_RELATION[b.lien.relation]
      || RANG_LIEN[a.lien.par] - RANG_LIEN[b.lien.par] || rangDeBoite(a.email) - rangDeBoite(b.email))
  }

  async function mxJoignable(domaine) {
    try {
      const reponse = await resolveur.mx(domaine)
      return reponse?.statut === 'ok' && Array.isArray(reponse.valeurs) && reponse.valeurs.length > 0
    } catch {
      return false
    }
  }

  // Les candidates passent au vérificateur, un domaine par session, deux
  // sessions au plus pour l'entreprise. La première « valide » sur un serveur
  // qui refuse l'adresse aléatoire est gardée.
  // Un serveur qui ne s'est pas prononcé (muet, refus temporaire, test du
  // catch-all sans réponse) ne permet pas de conclure « rien » : comme pour
  // la déduction, l'entreprise reste à reprendre.
  let muet = false
  async function verifierCandidates(candidates) {
    const parDomaine = new Map()
    for (const candidate of candidates) {
      const domaine = candidate.email.slice(candidate.email.indexOf('@') + 1)
      if (!parDomaine.has(domaine)) parDomaine.set(domaine, [])
      parDomaine.get(domaine).push(candidate)
    }
    for (const [domaine, liste] of parDomaine) {
      if (sessionsDomaines.has(domaine)) continue
      if (comptes.sessions >= sessionsMax) {
        compter(comptes.ecartes, 'sessions_epuisees', liste.length)
        continue
      }
      if (!resolveur || typeof resolveur.mx !== 'function' || !(await mxJoignable(domaine))) {
        compter(comptes.ecartes, 'sans_mx', liste.length)
        sessionsDomaines.add(domaine)
        continue
      }
      sessionsDomaines.add(domaine)
      const essayees = liste.slice(0, ADRESSES_PAR_SESSION)
      if (liste.length > essayees.length) compter(comptes.ecartes, 'au_dela_de_la_session', liste.length - essayees.length)
      let avis
      try {
        avis = await verifier(domaine, essayees.map((c) => c.email))
      } catch {
        avis = { indisponible: true }
      }
      // Domaine qui a demandé à ne plus être interrogé : aucune session.
      if (avis?.exclu) {
        compter(comptes.ecartes, 'domaine_exclu', essayees.length)
        continue
      }
      comptes.sessions += 1
      if (avis?.enAttente) return { enAttente: avis.enAttente }
      if (!avis?.reponse) {
        comptes.smtp.indisponible += essayees.length
        return { nonConclu: 'verificateur_indisponible' }
      }
      const { reponse } = avis
      if (reponse.bloque === true) {
        comptes.smtp.bloque += essayees.length
        return { nonConclu: 'serveur_bloque' }
      }
      if (reponse.catchAll === true) {
        comptes.smtp.catch_all += essayees.length
        continue
      }
      if (reponse.joignable !== true || reponse.catchAll !== false) {
        comptes.smtp.inconnu += essayees.length
        muet = true
        continue
      }
      const conclusion = (email) => (Array.isArray(reponse.resultats) ? reponse.resultats : [])
        .find((r) => String(r?.email || '').toLowerCase() === email)?.conclusion || 'inconnu'
      let gardee = null
      for (const candidate of essayees) {
        const avisAdresse = conclusion(candidate.email)
        if (avisAdresse === 'valide') {
          comptes.smtp.valide += 1
          gardee = gardee || candidate
        } else if (avisAdresse === 'invalide') {
          comptes.smtp.invalide += 1
        } else if (avisAdresse === 'catch_all') {
          comptes.smtp.catch_all += 1
        } else {
          comptes.smtp.inconnu += 1
        }
      }
      if (gardee) return { gardee }
    }
    return {}
  }

  // Domaines au nom d'une de nos entités vus dans les résultats (adresse de
  // page, « www. », « @ ») : le second appel les cherche comme une personne
  // le ferait (« @sptmi.com »). Jamais un annuaire, un réseau, une archive ni
  // une messagerie grand public.
  const domainesVus = new Map()
  function noterDomaines(resultats) {
    for (const r of resultats) {
      const hotes = []
      try {
        hotes.push(new URL(r.url).hostname)
      } catch {
        // URL illisible : ses extraits restent lus
      }
      const texte = texteCanonique(`${r.titre || ''}\n${(r.extraits || []).join('\n')}`)
      for (const m of texte.matchAll(/(?:www\.|@)((?:[a-z0-9-]{1,63}\.){1,4}[a-z]{2,24})(?![a-z0-9-])/g)) hotes.push(m[1])
      for (const hote of hotes) {
        const domaine = domaineEnregistrable(hote)
        if (!domaine || sourceInterdite(`https://${domaine}/`) || estWebmail(domaine) || RESEAUX.has(domaine) || estAnnuaire(domaine)) continue
        const identite = identites.find((i) => domaineDeLEntite(domaine, i))
        if (!identite) continue
        const vu = domainesVus.get(domaine) || { domaine, relation: identite.relation, n: 0 }
        vu.n += 1
        domainesVus.set(domaine, vu)
      }
    }
  }

  // Le domaine du groupe n'apparaît pas toujours dans les résultats : les
  // formes longues du nom (cinq lettres au moins : « sptmi », pas « smi »)
  // sont essayées en .fr et .com, et seules celles qui reçoivent du courrier
  // (MX) sont cherchées. Une requête DNS ne coûte rien ; le domaine n'est
  // qu'une piste, le lien et SMTP restent exigés.
  async function devinerDomaines() {
    if (!resolveur || typeof resolveur.mx !== 'function') return
    const essais = []
    for (const identite of [nous, liees[0]].filter(Boolean)) {
      for (const forme of formesDuNom(identite.nomsExacts[0] || '').filter((f) => f.length >= 5)) {
        for (const tld of ['fr', 'com']) {
          const domaine = `${forme}.${tld}`
          if (!domainesVus.has(domaine) && !essais.some((e) => e.domaine === domaine)) essais.push({ domaine, relation: identite.relation })
        }
      }
    }
    const avis = await Promise.all(essais.slice(0, DOMAINES_DEVINES_MAX).map(async (e) => ({ ...e, mx: await mxJoignable(e.domaine) })))
    for (const e of avis) if (e.mx && !domainesVus.has(e.domaine)) domainesVus.set(e.domaine, { domaine: e.domaine, relation: e.relation, n: 0 })
  }

  async function unAppel({ objectif, requetes }) {
    if (appels >= appelsMax) return { fait: false }
    if (!requetes.length) return { fait: false }
    // Plus le temps d'un appel puis d'une session : rien n'est payé.
    if (resteMs() - SESSION_RESERVE_MS < APPEL_MIN_MS) return { fait: false, temps: true }
    let resultats
    try {
      resultats = await rechercher({ objectif, requetes }, {
        surConsommation: (usage) => {
          appels += Number(usage?.appels) || 0
          fournisseur = usage?.fournisseur || fournisseur
        },
        ...(echeance !== null ? { timeoutMs: Math.floor(Math.min(APPEL_MAX_MS, resteMs() - SESSION_RESERVE_MS)) } : {}),
      })
    } catch (erreur) {
      return { erreur: erreur?.definitif ? 'recherche_refusee' : 'recherche_indisponible' }
    }
    comptes.resultats += resultats.length
    noterDomaines(resultats.filter((r) => !sourceInterdite(r.url)))
    for (const resultat of resultats) {
      if (sourceInterdite(resultat.url)) {
        compter(comptes.ecartes, 'archive')
        continue
      }
      const titre = texteCanonique(resultat.titre || '')
      for (const extrait of resultat.extraits || []) {
        noter(liensDuTexte(`${titre}\n${texteCanonique(extrait)}`, identites), resultat.url)
      }
    }
    let candidates = await retenir()
    if (!candidates.length) {
      // Rien de lié dans les extraits : les pages qui parlent de l'entité
      // (son SIREN ou son nom exact dans le titre ou l'extrait) sont relues
      // par notre robot, robots.txt compris.
      const sirens = new Set(identites.map((i) => i.siren))
      const pertinentes = resultats.filter((r) => pageALire(r.url)).filter((r) => {
        const texte = texteCanonique(`${r.titre || ''}\n${(r.extraits || []).join('\n')}`)
        return sirensDuTexte(texte).some((m) => sirens.has(m.siren))
          || identites.some((i) => i.nomsExacts.some((nom) => motifDuNom(nom)?.test(texte)))
      }).slice(0, pagesParAppel)
      for (const resultat of pertinentes) {
        const page = await lireUnePage(resultat.url)
        // Une page redirigée vers une archive n'est pas lue pour autant.
        if (!page || sourceInterdite(page.url || resultat.url)) continue
        comptes.pagesLues += 1
        noter(liensDuTexte(texteDeLaPage(page.texte), identites), page.url || resultat.url)
      }
      candidates = await retenir()
    }
    comptes.candidats += candidates.length
    for (const c of candidates) compter(comptes.liens, c.lien.relation === 'meme' ? c.lien.par : c.lien.relation)
    if (typeof surCandidates === 'function' && candidates.length) {
      try {
        surCandidates(candidates.map((c) => ({ email: c.email, relation: c.lien.relation, par: c.lien.par, siren: c.lien.siren, boite: c.boite })))
      } catch {
        // l'observateur de la mesure ne change rien au résultat
      }
    }
    return { fait: true, candidates }
  }

  let raison = null
  // Premier appel : l'entreprise. Second : le domaine à son nom (ou à celui
  // d'une sœur) vu au premier, puis la première société liée.
  const premier = formulationsElargies({
    nom: fiche?.nom || entreprise?.nom, ville: entreprise?.ville || fiche?.siege?.commune, siren, alias: aliasDe(nous),
  })
  const suite = async () => {
    if (appels >= appelsMax) return { requetes: [] }
    await devinerDomaines()
    return formulationsSuite([...domainesVus.values()], liees[0] || null, {
      objectif: premier.objectif, nom: fiche?.nom || entreprise?.nom, ville: entreprise?.ville || fiche?.siege?.commune,
    })
  }
  for (const formulation of [() => premier, suite]) {
    const essai = await unAppel(await formulation())
    if (essai.erreur) {
      // Une panne après un premier appel répondu laisse ce qu'il a conclu.
      if (appels === 0) return sortie({ conclu: false, raison: essai.erreur })
      raison = raison || essai.erreur
      break
    }
    if (!essai.fait) {
      // Coupé faute de temps : rien de conclu, la suite n'a pas été cherchée.
      if (essai.temps) raison = raison || 'temps_manquant'
      break
    }
    if (!essai.candidates.length) continue
    const verdict = await verifierCandidates(essai.candidates)
    if (verdict.enAttente) return sortie({ conclu: false, raison: 'verification_en_attente', enAttente: verdict.enAttente })
    if (verdict.gardee) {
      const g = verdict.gardee
      return sortie({
        trouvee: {
          email: g.email,
          provenance: PROVENANCES[g.lien.relation],
          relation: g.lien.relation,
          lien: g.lien.par,
          motif: g.boite === 'personne' ? 'valide_personne' : 'valide_role',
          personName: g.personName || null,
          roleLabel: g.roleLabel || null,
        },
      })
    }
    if (verdict.nonConclu) {
      raison = verdict.nonConclu
      break
    }
  }
  if (raison === null && muet) raison = 'serveur_muet'
  return sortie({ conclu: raison === null, raison })
}

/**
 * Fabrique l'étape pour la cascade : (entreprise, contexte) → résultat de
 * chercherAdresseElargie. `fournisseurs` : ceux de RECHERCHE_WEB_FOURNISSEURS.
 */
export function creerRechercheElargie({ fournisseurs = [], fetchImplementation = fetch, rechercher = null } = {}) {
  const extraits = rechercher || creerRechercheExtraits({ fournisseurs, fetchImplementation })
  return (entreprise, contexte = {}) => chercherAdresseElargie(entreprise, { fetchImplementation, ...contexte, rechercher: extraits })
}
