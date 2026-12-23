// Construit le fichier local des contacts OpenStreetMap rattachés à un SIREN
// (décision produit du 09/10/2026 : la carte par extrait LOCAL, jamais
// l'Overpass public). Deux temps :
//
//   1. téléchargement d'extraits Geofabrik (France entière par défaut, ou les
//      anciennes régions des six profils de mesure), 6 Go au plus en tout,
//      chacun dans son propre dossier sous ~/.spontao/osm (hors du dépôt),
//      contrôlé par l'empreinte MD5 publiée à côté. Un extrait déjà présent
//      et intègre n'est pas retéléchargé ;
//   2. lecture hors ligne (lecteur PBF en JavaScript pur, pbf.mjs, réparti sur
//      plusieurs fils) : chaque objet qui porte ref:FR:SIRET ou ref:FR:SIREN
//      et un site ou une boîte de fonction devient une ligne du fichier
//      compact (osm-local.mjs, enregistrementOsm). Jamais l'adresse d'une
//      personne ni une messagerie grand public.
//
//   node site/scripts/osm/construire-osm-contacts.mjs
//     [--zones france | provence-alpes-cote-d-azur,rhone-alpes,...] [--profils]
//     [--dossier <dir>] [--sortie <fichier.jsonl>] [--fils N]
//     [--sans-telechargement] [--pbf <fichier.osm.pbf>]...
//
// Données © les contributeurs d'OpenStreetMap, sous licence ODbL 1.0. Le
// fichier produit est une base dérivée : elle reste privée (hors dépôt), et
// toute adresse qui en vient s'affiche avec l'attribution.
// La console ne montre que des comptes et des durées : ni adresse, ni nom.
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { availableParallelism, homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { ATTRIBUTION_OSM, LICENCE_OSM } from '../../../supabase/functions/_shared/osm-local.mjs'
import { parcourirBlobs } from './pbf.mjs'

export const HOTE_GEOFABRIK = 'download.geofabrik.de'
export const DOSSIER_OSM = resolve(process.env.SPONTAO_OSM_DIR || join(homedir(), '.spontao', 'osm'))
export const FICHIER_CONTACTS = join(DOSSIER_OSM, 'osm-contacts.jsonl')
// « 6 Go au plus » : en octets décimaux, au plus juste.
export const PLAFOND_OCTETS = 6_000_000_000
// Geofabrik découpe encore la France selon les anciennes régions.
export const ZONES = Object.freeze({
  france: 'europe/france',
  'provence-alpes-cote-d-azur': 'europe/france/provence-alpes-cote-d-azur',
  'rhone-alpes': 'europe/france/rhone-alpes',
  auvergne: 'europe/france/auvergne',
  'pays-de-la-loire': 'europe/france/pays-de-la-loire',
  'ile-de-france': 'europe/france/ile-de-france',
  'nord-pas-de-calais': 'europe/france/nord-pas-de-calais',
  picardie: 'europe/france/picardie',
})
// Toulon et Marseille, Lyon, Nantes, Paris, Lille (reference-moitie.mjs).
export const ZONES_DES_PROFILS = Object.freeze(['provence-alpes-cote-d-azur', 'rhone-alpes', 'pays-de-la-loire', 'ile-de-france', 'nord-pas-de-calais'])
// Agent neutre : rien qui désigne une personne.
const AGENT = 'spontao-osm-extract/1.0'

const enMo = (octets) => Math.round(octets / 1e6)
const secondes = (debut) => Math.round((Date.now() - debut) / 100) / 10

function argument(argv, nom, defaut = null) {
  const i = argv.indexOf(nom)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : defaut
}

function tous(argv, nom) {
  const valeurs = []
  argv.forEach((a, i) => {
    if (a === nom && argv[i + 1] && !argv[i + 1].startsWith('--')) valeurs.push(argv[i + 1])
  })
  return valeurs
}

/** L'URL datée vers laquelle « -latest » redirige, contrôlée (même hôte, même zone). */
export function urlDatee(chemin, location) {
  let url
  try {
    url = new URL(location, `https://${HOTE_GEOFABRIK}/`)
  } catch {
    return null
  }
  const motif = new RegExp(`^/${chemin.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')}-\\d{6}\\.osm\\.pbf$`)
  if (url.protocol !== 'https:' || url.hostname !== HOTE_GEOFABRIK || url.search || !motif.test(url.pathname)) return null
  return url.href
}

/** « hash  nom » : l'empreinte MD5, ou null. */
export function empreinteMd5(texte) {
  const m = /^([0-9a-f]{32})\s/i.exec(String(texte || '').trim() + ' ')
  return m ? m[1].toLowerCase() : null
}

async function decrireZone(zone, fetchImplementation) {
  const chemin = ZONES[zone]
  if (!chemin) throw new Error(`zone_inconnue:${zone}`)
  const derniere = await fetchImplementation(`https://${HOTE_GEOFABRIK}/${chemin}-latest.osm.pbf`, {
    method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': AGENT },
  })
  const datee = urlDatee(chemin, derniere.headers.get('location'))
  if (![301, 302, 303, 307, 308].includes(derniere.status) || !datee) throw new Error(`redirection_inattendue:${zone}:${derniere.status}`)
  const tete = await fetchImplementation(datee, { method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': AGENT } })
  const taille = Number(tete.headers.get('content-length'))
  if (tete.status !== 200 || !Number.isSafeInteger(taille) || taille <= 0) throw new Error(`taille_inconnue:${zone}`)
  const md5 = await fetchImplementation(`${datee}.md5`, { redirect: 'manual', headers: { 'User-Agent': AGENT } })
  const empreinte = md5.status === 200 ? empreinteMd5(await md5.text()) : null
  if (!empreinte) throw new Error(`md5_absent:${zone}`)
  return { zone, url: datee, nom: basename(new URL(datee).pathname), taille, md5: empreinte }
}

async function md5DuFichier(chemin) {
  const { createReadStream } = await import('node:fs')
  const hash = createHash('md5')
  await pipeline(createReadStream(chemin), hash)
  return hash.digest('hex')
}

/**
 * Télécharge les zones demandées, chacune dans son dossier. Refuse avant
 * toute écriture si leur total dépasse PLAFOND_OCTETS. Rend les fichiers.
 */
export async function telechargerZones(zones, { dossier = DOSSIER_OSM, fetchImplementation = fetch, journal = console.log } = {}) {
  const descriptions = []
  for (const zone of zones) descriptions.push(await decrireZone(zone, fetchImplementation))
  const total = descriptions.reduce((s, d) => s + d.taille, 0)
  if (total > PLAFOND_OCTETS) throw new Error(`plafond_depasse:${enMo(total)}Mo`)
  journal(`osm: ${descriptions.length} extrait(s), ${enMo(total)} Mo annoncés`)
  const fichiers = []
  for (const d of descriptions) {
    const sousDossier = join(dossier, d.zone)
    await mkdir(sousDossier, { recursive: true })
    const final = join(sousDossier, d.nom)
    const temoin = `${final}.md5`
    if (existsSync(final) && (await stat(final)).size === d.taille && (await readFile(temoin, 'utf8').catch(() => '')).trim() === d.md5) {
      journal(`osm: ${d.zone} déjà présent (${enMo(d.taille)} Mo)`)
      fichiers.push({ ...d, chemin: final })
      continue
    }
    const partiel = `${final}.partiel`
    const debut = Date.now()
    const reponse = await fetchImplementation(d.url, { redirect: 'manual', headers: { 'User-Agent': AGENT } })
    if (reponse.status !== 200 || !reponse.body) throw new Error(`telechargement_refuse:${d.zone}:${reponse.status}`)
    const hash = createHash('md5')
    let recus = 0
    const compteur = new TransformStream({
      transform(morceau, controleur) {
        recus += morceau.byteLength
        if (recus > d.taille) throw new Error(`taille_depassee:${d.zone}`)
        hash.update(morceau)
        controleur.enqueue(morceau)
      },
    })
    await pipeline(Readable.fromWeb(reponse.body.pipeThrough(compteur)), createWriteStream(partiel, { mode: 0o600 }))
    const obtenue = hash.digest('hex')
    if (recus !== d.taille || obtenue !== d.md5) {
      await rm(partiel, { force: true })
      throw new Error(`md5_different:${d.zone}`)
    }
    await rename(partiel, final)
    await writeFile(temoin, `${d.md5}\n`, { mode: 0o600 })
    // Les extraits plus anciens de la même zone : remplacés, pas accumulés.
    const motif = new RegExp(`^${d.zone}-\\d{6}\\.osm\\.pbf(\\.md5|\\.partiel)?$`)
    for (const nom of await readdir(sousDossier)) {
      if (motif.test(nom) && !nom.startsWith(d.nom)) await rm(join(sousDossier, nom), { force: true })
    }
    journal(`osm: ${d.zone} téléchargé, ${enMo(recus)} Mo en ${secondes(debut)} s, MD5 conforme`)
    fichiers.push({ ...d, chemin: final })
  }
  return fichiers
}

/**
 * Lit un extrait PBF sur `fils` fils de travail et rend ses enregistrements
 * (Map « t:i » → enregistrement, complétée si elle est fournie).
 */
export async function extraireContacts(chemin, { fils = Math.max(1, availableParallelism() - 1), enregistrements = new Map() } = {}) {
  const ouvriers = Array.from({ length: fils }, () => new Worker(new URL('./pbf-ouvrier.mjs', import.meta.url)))
  const enVol = new Map()
  let suivant = 0
  let liberation = null
  let erreur = null
  let cibles = 0
  const attendus = []
  for (const ouvrier of ouvriers) {
    ouvrier.on('message', (message) => {
      const fin = enVol.get(message.n)
      enVol.delete(message.n)
      if (message.erreur) erreur ||= new Error(message.erreur)
      else {
        cibles += message.cibles
        for (const e of message.enregistrements) enregistrements.set(`${e.t}:${e.i}`, e)
      }
      fin?.()
      liberation?.()
    })
    ouvrier.on('error', (e) => {
      erreur ||= e
      // Un fil tombé ne répondra plus : ses blobs en vol ne sont plus attendus.
      for (const fin of enVol.values()) fin()
      enVol.clear()
      liberation?.()
    })
  }
  try {
    const parcours = await parcourirBlobs(chemin, async ({ type, octets }) => {
      while (enVol.size >= fils * 2 && !erreur) await new Promise((r) => { liberation = r })
      if (erreur) throw erreur
      const n = suivant++
      const ouvrier = ouvriers[n % fils]
      attendus.push(new Promise((r) => enVol.set(n, r)))
      const tampon = octets.buffer.slice(octets.byteOffset, octets.byteOffset + octets.byteLength)
      ouvrier.postMessage({ n, type, tampon }, [tampon])
    })
    await Promise.all(attendus)
    if (erreur) throw erreur
    return { ...parcours, cibles, enregistrements }
  } finally {
    await Promise.all(ouvriers.map((o) => o.terminate()))
  }
}

/** Écrit le fichier compact (une ligne par objet) et sa notice, sans adresse en console. */
export async function ecrireContacts(enregistrements, sortie, meta) {
  const lignes = [...enregistrements.values()].sort((a, b) => (a.siren < b.siren ? -1 : a.siren > b.siren ? 1 : a.i - b.i))
  const partiel = `${sortie}.partiel`
  await writeFile(partiel, lignes.map((e) => JSON.stringify(e)).join('\n') + (lignes.length ? '\n' : ''), { mode: 0o600 })
  await rename(partiel, sortie)
  const comptes = {
    objets: lignes.length,
    avecSiret: lignes.filter((e) => e.siret).length,
    avecSite: lignes.filter((e) => e.site).length,
    avecAdresse: lignes.filter((e) => e.email).length,
    sirens: new Set(lignes.map((e) => e.siren)).size,
  }
  await writeFile(`${sortie}.meta.json`, `${JSON.stringify({ ...meta, comptes, attribution: ATTRIBUTION_OSM, licence: LICENCE_OSM }, null, 2)}\n`, { mode: 0o600 })
  return comptes
}

async function principal(argv) {
  const dossier = resolve(argument(argv, '--dossier', DOSSIER_OSM))
  const sortie = resolve(argument(argv, '--sortie', join(dossier, 'osm-contacts.jsonl')))
  const fils = Math.min(Math.max(1, Number(argument(argv, '--fils', 0)) || Math.max(1, availableParallelism() - 1)), 32)
  const zones = argv.includes('--profils') ? [...ZONES_DES_PROFILS] : String(argument(argv, '--zones', 'france')).split(',').map((z) => z.trim()).filter(Boolean)
  for (const zone of zones) if (!ZONES[zone]) throw new Error(`zone_inconnue:${zone}`)
  // Le dépôt ne reçoit jamais un extrait ni le fichier produit.
  const depot = fileURLToPath(new URL('../../../', import.meta.url)).toLowerCase()
  for (const chemin of [dossier, sortie]) {
    if (chemin.toLowerCase().startsWith(depot.replace(/[\\/]$/, ''))) throw new Error('dossier_dans_le_depot')
  }
  await mkdir(dossier, { recursive: true })

  let fichiers
  if (tous(argv, '--pbf').length) {
    fichiers = tous(argv, '--pbf').map((chemin) => ({ zone: basename(chemin), chemin: resolve(chemin), url: null, md5: null }))
  } else if (argv.includes('--sans-telechargement')) {
    fichiers = []
    for (const zone of zones) {
      const sous = join(dossier, zone)
      const noms = existsSync(sous) ? (await readdir(sous)).filter((n) => /^[a-z-]+-\d{6}\.osm\.pbf$/.test(n)).sort() : []
      if (!noms.length) throw new Error(`extrait_absent:${zone}`)
      fichiers.push({ zone, chemin: join(sous, noms.at(-1)), url: null, md5: null })
    }
  } else {
    fichiers = await telechargerZones(zones, { dossier })
  }

  const enregistrements = new Map()
  const lectures = []
  for (const f of fichiers) {
    const debut = Date.now()
    const { blobs, octets, cibles } = await extraireContacts(f.chemin, { fils, enregistrements })
    const duree = secondes(debut)
    lectures.push({ zone: f.zone, fichier: basename(f.chemin), url: f.url, md5: f.md5, octets, blobs, objetsCibles: cibles, dureeS: duree })
    console.log(`osm: ${f.zone} lu en ${duree} s (${enMo(octets)} Mo, ${blobs} blocs, ${fils} fils), ${cibles} objets avec SIRET/SIREN`)
  }
  const comptes = await ecrireContacts(enregistrements, sortie, { construitLe: new Date().toISOString(), lectures })
  const taille = (await stat(sortie)).size
  console.log(`osm: ${comptes.objets} objets gardés (${comptes.avecSiret} avec SIRET, ${comptes.avecSite} avec site, ${comptes.avecAdresse} avec boîte de fonction, ${comptes.sirens} SIREN), fichier ${Math.round(taille / 1e3)} ko`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  principal(process.argv.slice(2)).catch((erreur) => {
    console.error(`osm: échec ${String(erreur?.message || erreur).slice(0, 200)}`)
    process.exitCode = 1
  })
}
