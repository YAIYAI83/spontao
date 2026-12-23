// Les offres publiées, ciblées sur la personne : métier (codes ROME), ville,
// rayon et niveau d'études. Module pur, testé par offres-publiees.test.mjs.
//
// Source : La bonne alternance, API du service public lue le 23/12/2026
// (https://api.apprentissage.beta.gouv.fr/api/documentation/json,
// GET /job/v1/search). Elle rassemble ses offres, celles de France Travail et
// celles de ses partenaires. Elle ne porte que l'alternance : un stage ou un
// premier emploi n'a pas d'offre ici, et l'écran n'en montre aucune.
//
// NE PAS OUVRIR : cette API est réservée aux services entièrement gratuits pour
// les candidats. Une fonction payante, même optionnelle, l'interdit (lu le
// 23/12/2026 sur /fr/explorer/recherche-offre). LBA_API_KEY reste vide tant que
// Spontao vend des abonnements. Aucune IA ne lit les offres.
import { romesDesMetiers } from './metiers-rome.mjs'
import { distanceKm } from './geography.mjs'

export const SOURCE = 'la_bonne_alternance'
export const URL_RECHERCHE = 'https://api.apprentissage.beta.gouv.fr/api/job/v1/search'
export const OFFRES_MAX = 40

export function criteresOffres(profil) {
  if (profil?.contract !== 'alternance') return null
  const metiers = profil.target_roles?.length ? profil.target_roles : [profil.target_role]
  const romes = romesDesMetiers(metiers, profil.job_families || [])
  if (!romes.length) return null
  return {
    romes,
    metiers: metiers.filter(Boolean),
    ville: profil.nationwide ? null : profil.city,
    rayonKm: profil.nationwide ? null : profil.radius_km,
    niveau: profil.education_level || null,
  }
}

export function urlRecherche({ romes, rayonKm }, origine) {
  const url = new URL(URL_RECHERCHE)
  url.searchParams.set('romes', romes.join(','))
  if (origine) {
    url.searchParams.set('latitude', String(origine.latitude))
    url.searchParams.set('longitude', String(origine.longitude))
    url.searchParams.set('radius', String(rayonKm))
  }
  return url
}

export async function lireOffres(url, cle, { lire = fetch, delaiMs = 20_000 } = {}) {
  const reponse = await lire(url, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${cle}` },
    signal: AbortSignal.timeout(delaiMs),
  })
  if (!reponse.ok) throw new Error(`offres_source_${reponse.status}`)
  const corps = await reponse.json()
  if (!Array.isArray(corps?.jobs)) throw new Error('offres_reponse_invalide')
  return corps.jobs
}

// Balises et entités retirées : l'écran n'écrit que du texte, et une balise
// lue telle quelle dans une annonce est illisible.
const ENTITES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
function texteSimple(valeur) {
  return String(valeur ?? '')
    .replace(/<[^<>]{0,500}>/g, ' ')
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, nom) => ENTITES[nom])
    .replace(/&#(\d{1,6});/g, (_, n) => (Number(n) > 31 && Number(n) < 0xD800 ? String.fromCodePoint(Number(n)) : ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function couper(texte, max) {
  if (texte.length <= max) return texte
  const debut = texte.slice(0, max - 1)
  const espace = debut.lastIndexOf(' ')
  return `${(espace > max * 0.6 ? debut.slice(0, espace) : debut).replace(/[\s,;:.]+$/, '')}…`
}

const nul = (texte) => texte || null

const cleDe = (texte) => String(texte ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

// « 20 AVENUE DE SEGUR 75007 PARIS » → « Paris (75007) ». Le numéro et la rue
// ne servent pas à choisir ; sans code postal, l'adresse est gardée telle quelle.
const LIAISONS = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'en', 'et', 'sur', 'sous', 'aux', 'lès', 'd', 'l'])
export function lieuLisible(adresse) {
  const texte = texteSimple(adresse)
  const trouve = /(?:^|\s)(\d{5})\s+([^\d]{2,80})$/.exec(texte)
  if (!trouve) return couper(texte, 200)
  const ville = trouve[2].trim().toLowerCase()
    .replace(/(^|[\s'’-])(\p{L}+)/gu, (_, avant, mot) =>
      avant + (avant && LIAISONS.has(mot) ? mot : mot[0].toUpperCase() + mot.slice(1)))
  return `${ville} (${trouve[1]})`
}

const date = (valeur) => {
  const temps = Date.parse(valeur ?? '')
  return Number.isFinite(temps) ? new Date(temps).toISOString() : null
}

// Niveau européen déjà atteint. Une offre qui prépare un diplôme inférieur, ou
// plus de deux niveaux au-dessus, n'est pas pour cette personne. Sans diplôme
// annoncé, l'offre reste.
const NIVEAU_ATTEINT = { '3e_cap': 3, bac: 4, bac1: 4, bac2: 5, bac3: 6, bac4: 6, bac5: 7 }
export function niveauConvient(diplome, niveau) {
  const vise = Number(diplome?.european)
  const atteint = NIVEAU_ATTEINT[niveau]
  if (!vise || !atteint) return true
  return vise >= atteint && vise <= atteint + 2
}

function normaliser(job, origine) {
  const id = nul(texteSimple(job?.identifier?.id))
    || [job?.identifier?.partner_label, job?.identifier?.partner_job_id].map(texteSimple).filter(Boolean).join(':')
  const intitule = couper(texteSimple(job?.offer?.title), 200)
  const url = String(job?.apply?.url ?? '')
  if (!id || id.length > 200 || intitule.length < 3 || !/^https:\/\//.test(url) || url.length > 1000) return null
  const coordonnees = job.workplace?.location?.geopoint?.coordinates
  const point = Array.isArray(coordonnees) && coordonnees.every(Number.isFinite)
    ? { longitude: coordonnees[0], latitude: coordonnees[1] } : null
  const diffuseur = texteSimple(job.identifier?.partner_label)
  return {
    source: SOURCE,
    source_id: id,
    // « offres_emploi_lba » est le nom technique des offres propres à la source.
    diffuseur: /^[a-z_]+$/.test(diffuseur) ? null : nul(couper(diffuseur, 80)),
    intitule,
    entreprise: nul(couper(texteSimple(job.workplace?.name || job.workplace?.brand || job.workplace?.legal_name), 200)),
    par_une_ecole: job.is_delegated === true,
    lieu: nul(lieuLisible(job.workplace?.location?.address)),
    distance_km: origine && point ? Math.round(distanceKm(origine, point)) : null,
    extrait: nul(couper(texteSimple(job.offer?.description), 240)),
    diplome: nul(couper(texteSimple(job.offer?.target_diploma?.label), 120)),
    contrat: nul((job.contract?.type || []).map(texteSimple).filter(Boolean).join(' ou ').slice(0, 80)),
    debut_le: date(job.contract?.start)?.slice(0, 10) ?? null,
    url,
    publiee_le: date(job.offer?.publication?.creation),
    expire_le: date(job.offer?.publication?.expiration),
  }
}

// Les mots qui ne disent rien du métier.
const VIDES = new Set(['de', 'des', 'du', 'la', 'le', 'les', 'en', 'et', 'charge', 'assistant', 'technicien', 'agent', 'conseiller'])
// Une annonce s'écrit au masculin, au féminin ou au pluriel.
const racine = (mot) => {
  const seul = mot.replace(/s$/, '')
  const court = seul.replace(/(euse|eure|eur|rice|iere|ier|ienne|ien|e)$/, '')
  return court.length >= 3 ? court : seul
}
export function ressembleAuMetier(intitule, metiers) {
  const titre = cleDe(intitule).split(' ').map(racine)
  return metiers.some((metier) => {
    const mots = cleDe(metier).split(' ').filter((mot) => mot.length > 1)
    const utiles = mots.filter((mot) => !VIDES.has(mot))
    return (utiles.length ? utiles : mots).every((mot) => titre.includes(racine(mot)))
  })
}

/**
 * Les offres à montrer, dans l'ordre : l'intitulé dit le métier demandé, puis
 * l'employeur est connu, puis la plus proche, puis la plus récente.
 */
export function offresPourProfil(jobs, criteres, { origine = null, maintenant = Date.now() } = {}) {
  const vues = new Set()
  const lignes = []
  for (const job of jobs) {
    if (job?.offer?.status && job.offer.status !== 'Active') continue
    if (!niveauConvient(job?.offer?.target_diploma, criteres.niveau)) continue
    const ligne = normaliser(job, origine)
    if (!ligne) continue
    if (ligne.expire_le && Date.parse(ligne.expire_le) <= maintenant) continue
    // Le rayon est celui de la personne, pas une approximation de la source.
    if (criteres.rayonKm && ligne.distance_km !== null && ligne.distance_km > criteres.rayonKm) continue
    // La même annonce passe souvent par plusieurs diffuseurs.
    const cles = [`id ${ligne.source_id}`]
    if (ligne.entreprise) cles.push(`texte ${cleDe(ligne.intitule)}|${cleDe(ligne.entreprise)}|${cleDe(ligne.lieu)}`)
    if (cles.some((cle) => vues.has(cle))) continue
    cles.forEach((cle) => vues.add(cle))
    lignes.push(ligne)
  }
  const poids = (ligne) => [
    ressembleAuMetier(ligne.intitule, criteres.metiers) ? 0 : 1,
    ligne.entreprise && !ligne.par_une_ecole ? 0 : 1,
    ligne.distance_km ?? 0,
    -(Date.parse(ligne.publiee_le ?? '') || 0),
  ]
  return lignes
    .map((ligne) => ({ ligne, poids: poids(ligne) }))
    .sort((a, b) => {
      const i = a.poids.findIndex((valeur, rang) => valeur !== b.poids[rang])
      return i === -1 ? 0 : a.poids[i] - b.poids[i]
    })
    .slice(0, OFFRES_MAX)
    .map(({ ligne }, index) => ({ ...ligne, rang: index + 1 }))
}
