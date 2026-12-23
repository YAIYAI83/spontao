// OpenStreetMap par extrait LOCAL (décision produit du 09/10/2026, drapeau
// ADRESSES_OSM=oui, éteint par défaut). Jamais l'Overpass public : un extrait
// Geofabrik est lu hors ligne (site/scripts/osm/construire-osm-contacts.mjs),
// réduit aux objets qui portent ref:FR:SIRET (ou ref:FR:SIREN) et un site ou
// une adresse de fonction, puis chargé dans la table serveur osm_contacts
// (migration 040), ou lu tel quel par le harnais de mesure.
//
// Ce que vaut un objet de la carte, pour l'entreprise dont il porte le SIREN :
//   - son site est une piste, relue et prouvée par la v2 comme les autres ;
//     il devient une preuve (osm_siret, preuve-site.mjs) seulement si l'objet
//     porte le SIRET complet d'un établissement connu du registre, avec le nom
//     et l'adresse de cet établissement ;
//   - son adresse électronique, saisie par un contributeur et non publiée par
//     l'entreprise, n'est gardée que sur le domaine du site prouvé, ou si notre
//     vérificateur SMTP la dit valide sur un serveur qui n'accepte pas tout
//     (cascade-adresses.mjs). Seules les boîtes de fonction sont relevées :
//     jamais celle d'une personne, jamais une messagerie grand public.
// Sa provenance porte l'attribution exigée par la licence ODbL : l'adresse de
// l'objet sur openstreetmap.org (source_url) et la mention ATTRIBUTION_OSM à
// l'affichage. Fonctions pures : ni réseau, ni fichier, ni journal.
import { domaineEnregistrable } from './dns.mjs'
import { MOTS_DE_FONCTION } from './deduction-adresses.mjs'
import { horsSujetV2, WEBMAILS } from './extraction-adresses.mjs'
import { origineDuSite } from './sources-ouvertes.mjs'

export const ATTRIBUTION_OSM = '© les contributeurs d’OpenStreetMap'
export const LICENCE_OSM = 'ODbL 1.0 (https://www.openstreetmap.org/copyright)'

const TYPES = Object.freeze({ n: 'node', w: 'way', r: 'relation' })
const SOURCE_OSM = /^https:\/\/www\.openstreetmap\.org\/(node|way|relation)\/([1-9]\d{0,15})$/
const EMAIL = /^[a-z0-9._%+-]{1,64}@(?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24}$/
const TEXTE_MAX = 200
// Origine https d'un nom d'hôte propre : la même forme que la contrainte de
// osm_contacts.website (040). La carte porte parfois des guillemets ou des
// soulignés dans un nom d'hôte : écartés.
const SITE = /^https:\/\/[a-z0-9.-]{4,253}$/
const sitePropre = (valeur) => {
  const origine = origineDuSite(valeur)
  return origine && SITE.test(origine) ? origine : null
}
// Un lieu ne porte presque jamais plus de quelques objets : au-delà, c'est une
// chaîne entière rangée sous le même SIREN, que la carte ne départage pas.
export const OBJETS_PAR_SIREN_MAX = 50
const PISTES_MAX = 10

const CLES_SIRET = Object.freeze(['ref:FR:SIRET'])
const CLES_SIREN = Object.freeze(['ref:FR:SIREN'])
const CLES_SITE = Object.freeze(['website', 'contact:website', 'url'])
const CLES_EMAIL = Object.freeze(['email', 'contact:email'])
/** Les clés qu'un extrait doit garder pour un objet retenu. */
export const CLES_OSM_UTILES = Object.freeze([
  ...CLES_SIRET, ...CLES_SIREN, ...CLES_SITE, ...CLES_EMAIL, 'name', 'brand',
  'addr:housenumber', 'addr:street', 'addr:postcode', 'addr:city',
  'contact:housenumber', 'contact:street', 'contact:postcode', 'contact:city',
])
/** Les clés qui font retenir un objet (le lecteur PBF ne décode que les blocs qui en contiennent une). */
export const CLES_OSM_CIBLES = Object.freeze([...CLES_SIRET, ...CLES_SIREN])

/** SIREN plausible : neuf chiffres qui passent la clé de Luhn (cf. preuve-site.mjs). */
export function sirenPlausible(siren) {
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

const valeurs = (etiquette) => String(etiquette ?? '').split(';').map((v) => v.trim()).filter(Boolean)
const texte = (valeur) => {
  const propre = String(valeur ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return propre ? propre.slice(0, TEXTE_MAX) : null
}

function ascii(valeur) {
  return String(valeur ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
}

function motsDe(...textes) {
  const mots = new Set()
  for (const t of textes) for (const mot of ascii(t).split(/[^a-z0-9]+/)) if (mot.length >= 2) mots.add(mot)
  return mots
}

const estWebmail = (domaine) => WEBMAILS.has(domaine) || [...WEBMAILS].some((w) => domaine.endsWith(`.${w}`))

/**
 * Une boîte de fonction (contact@, rh@, accueil.toulon@), jamais celle d'une
 * personne : chaque mot de sa partie locale est un mot de fonction, un nombre,
 * ou un mot du nom ou de la ville de l'objet (« contact.chausson@ »), et l'un
 * au moins est un mot de fonction. Une messagerie grand public, une boîte
 * technique ou un exemple sont écartés.
 */
export function adresseDeFonction(email, { nom = null, marque = null, ville = null } = {}) {
  const adresse = String(email ?? '').trim().toLowerCase().replace(/^mailto:/, '')
  if (!EMAIL.test(adresse) || horsSujetV2(adresse)) return false
  const arobase = adresse.lastIndexOf('@')
  const domaine = adresse.slice(arobase + 1)
  if (estWebmail(domaine) || !domaineEnregistrable(domaine)) return false
  const mots = adresse.slice(0, arobase).split(/[._+-]+/).filter(Boolean)
  if (!mots.length || !mots.some((mot) => MOTS_DE_FONCTION.has(mot))) return false
  const permis = motsDe(nom, marque, ville)
  return mots.every((mot) => MOTS_DE_FONCTION.has(mot) || /^\d+$/.test(mot) || permis.has(mot))
}

function sirets(tags) {
  const vus = new Set()
  for (const cle of CLES_SIRET) {
    for (const v of valeurs(tags?.[cle])) {
      const chiffres = v.replace(/[\s.]/g, '')
      if (/^\d{14}$/.test(chiffres) && sirenPlausible(chiffres.slice(0, 9))) vus.add(chiffres)
    }
  }
  return [...vus]
}

function sirens(tags) {
  const vus = new Set()
  for (const cle of CLES_SIREN) {
    for (const v of valeurs(tags?.[cle])) {
      const chiffres = v.replace(/[\s.]/g, '')
      if (sirenPlausible(chiffres)) vus.add(chiffres)
    }
  }
  return [...vus]
}

/**
 * L'enregistrement compact d'un objet de la carte, ou null s'il ne sert à
 * rien : sans SIREN unique, ou sans site ni boîte de fonction. Un seul site et
 * une seule adresse (les premiers valables) : la table et le fichier gardent
 * la même forme. { t, i, siret, siren, nom, marque, num, voie, cp, ville, site, email }.
 */
export function enregistrementOsm(type, id, tags) {
  if (!TYPES[type] || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) return null
  const listeSirets = sirets(tags)
  const sirenDesSirets = [...new Set(listeSirets.map((s) => s.slice(0, 9)))]
  const sirenDeclares = sirens(tags)
  const tous = [...new Set([...sirenDesSirets, ...sirenDeclares])]
  // Deux entreprises sur un même objet : la carte ne dit pas laquelle a ce site.
  if (tous.length !== 1) return null
  const siren = tous[0]
  const siret = listeSirets.length === 1 ? listeSirets[0] : null
  const champ = (cle) => texte(tags?.[`addr:${cle}`]) || texte(tags?.[`contact:${cle}`])
  const nom = texte(tags?.name)
  const marque = texte(tags?.brand)
  const ville = champ('city')
  let site = null
  for (const cle of CLES_SITE) {
    for (const v of valeurs(tags?.[cle])) {
      site = sitePropre(v)
      if (site) break
    }
    if (site) break
  }
  let email = null
  for (const cle of CLES_EMAIL) {
    for (const v of valeurs(tags?.[cle])) {
      const adresse = v.toLowerCase().replace(/^mailto:/, '')
      if (adresseDeFonction(adresse, { nom, marque, ville })) {
        email = adresse
        break
      }
    }
    if (email) break
  }
  if (!site && !email) return null
  const cp = String(champ('postcode') || '').replace(/\s+/g, '')
  return {
    t: type,
    i: Number(id),
    siret,
    siren,
    nom,
    marque,
    num: champ('housenumber'),
    voie: champ('street'),
    cp: /^\d{5}$/.test(cp) ? cp : null,
    ville,
    site,
    email,
  }
}

/** Adresse de l'objet sur openstreetmap.org : la provenance gardée avec l'adresse. */
export function urlObjetOsm(type, id) {
  const nom = TYPES[type]
  return nom && Number.isSafeInteger(Number(id)) && Number(id) > 0 ? `https://www.openstreetmap.org/${nom}/${Number(id)}` : null
}

/** Cette URL de provenance désigne-t-elle un objet de la carte ? */
export function estSourceOsm(url) {
  return SOURCE_OSM.test(String(url ?? ''))
}

/** Ligne de la table osm_contacts pour un enregistrement (chargeur). */
export function ligneOsmContacts(enregistrement, majLe) {
  const e = enregistrement
  return {
    osm_type: e.t,
    osm_id: e.i,
    siret: e.siret,
    siren: e.siren,
    nom: e.nom,
    marque: e.marque,
    numero: e.num,
    voie: e.voie,
    code_postal: e.cp,
    ville: e.ville,
    website: e.site,
    email: e.email,
    maj_le: majLe,
  }
}

/** Enregistrement relu depuis une ligne de osm_contacts ; null si la ligne est illisible. */
export function enregistrementDepuisLigne(ligne) {
  if (!ligne || typeof ligne !== 'object') return null
  const siren = String(ligne.siren ?? '')
  if (!sirenPlausible(siren) || !TYPES[ligne.osm_type]) return null
  const siret = /^\d{14}$/.test(String(ligne.siret ?? '')) && String(ligne.siret).startsWith(siren) ? String(ligne.siret) : null
  const site = ligne.website ? sitePropre(ligne.website) : null
  const email = ligne.email && EMAIL.test(String(ligne.email)) ? String(ligne.email).toLowerCase() : null
  return {
    t: ligne.osm_type,
    i: Number(ligne.osm_id),
    siret,
    siren,
    nom: texte(ligne.nom),
    marque: texte(ligne.marque),
    num: texte(ligne.numero),
    voie: texte(ligne.voie),
    cp: /^\d{5}$/.test(String(ligne.code_postal ?? '')) ? String(ligne.code_postal) : null,
    ville: texte(ligne.ville),
    site,
    email,
  }
}

/**
 * Ce que la carte dit d'une entreprise : la même forme que pistesOsm
 * (sources-ouvertes.mjs) pour la v2 — { sites, emails, noms, nb } — plus les
 * objets eux-mêmes (objets), pour la preuve osm_siret et la provenance des
 * adresses. Seuls comptent les objets dont le SIRET commence par ce SIREN, ou
 * qui déclarent ce SIREN.
 */
export function pistesDepuisEnregistrements(enregistrements, siren) {
  const numero = String(siren ?? '')
  if (!sirenPlausible(numero)) return null
  const objets = []
  for (const e of Array.isArray(enregistrements) ? enregistrements : []) {
    if (!e || e.siren !== numero || (e.siret && !e.siret.startsWith(numero))) continue
    const url = urlObjetOsm(e.t, e.i)
    if (!url) continue
    objets.push({ ...e, url })
    if (objets.length >= OBJETS_PAR_SIREN_MAX) break
  }
  const sites = new Set()
  const emails = new Set()
  const noms = new Set()
  for (const o of objets) {
    if (o.site) sites.add(o.site)
    if (o.email) emails.add(o.email)
    for (const nom of [o.marque, o.nom]) if (nom) noms.add(nom)
  }
  return {
    sites: [...sites].slice(0, PISTES_MAX),
    emails: [...emails].slice(0, PISTES_MAX),
    noms: [...noms].slice(0, PISTES_MAX),
    nb: objets.length,
    objets,
  }
}

const domaineDeLAdresse = (email) => String(email ?? '').slice(String(email ?? '').lastIndexOf('@') + 1).toLowerCase()

/**
 * Les adresses de la carte pour cette entreprise, rangées selon ce qu'il faut
 * pour les garder : au domaine du site prouvé (`hote`, sans « www. ») ou à un
 * sous-domaine de lui, ou ailleurs (vérificateur SMTP obligatoire). Chacune
 * garde l'objet d'où elle vient (sourceUrl). Les refusées sont écartées.
 */
export function adressesOsm(pistes, { hote = null, refusees = new Set() } = {}) {
  const site = String(hote ?? '').toLowerCase().replace(/^www\./, '')
  const auDomaine = []
  const ailleurs = []
  const vues = new Set()
  for (const o of Array.isArray(pistes?.objets) ? pistes.objets : []) {
    const email = o?.email ? String(o.email).toLowerCase() : null
    if (!email || vues.has(email) || refusees.has(email)) continue
    vues.add(email)
    const domaine = domaineDeLAdresse(email)
    const entree = { email, sourceUrl: o.url }
    if (site && (domaine === site || domaine.endsWith(`.${site}`))) auDomaine.push(entree)
    else ailleurs.push(entree)
  }
  return { auDomaine, ailleurs }
}
