// Fil de travail du lecteur PBF : décompresse un blob, garde les objets qui
// portent ref:FR:SIRET ou ref:FR:SIREN et les réduit à leur enregistrement
// compact (osm-local.mjs). Le fil principal lit le fichier dans l'ordre et
// répartit les blobs ; aucun fil n'écrit sur le disque.
import { parentPort } from 'node:worker_threads'
import { CLES_OSM_CIBLES, CLES_OSM_UTILES, enregistrementOsm } from '../../../supabase/functions/_shared/osm-local.mjs'
import { decompresserBlob, objetsDuBloc, verifierEnteteOsm } from './pbf.mjs'

const cibles = new Set(CLES_OSM_CIBLES)
const utiles = new Set(CLES_OSM_UTILES)
const motifs = CLES_OSM_CIBLES.map((cle) => Buffer.from(cle, 'utf8'))

export function traiterBlob(type, octets) {
  const bloc = decompresserBlob(octets)
  if (type === 'OSMHeader') {
    verifierEnteteOsm(bloc)
    return { enregistrements: [], cibles: 0 }
  }
  if (type !== 'OSMData') return { enregistrements: [], cibles: 0 }
  const enregistrements = []
  const n = objetsDuBloc(bloc, { cibles, utiles, motifs }, (t, id, tags) => {
    const e = enregistrementOsm(t, id, tags)
    if (e) enregistrements.push(e)
  })
  return { enregistrements, cibles: n }
}

if (parentPort) {
  parentPort.on('message', ({ n, type, tampon }) => {
    try {
      const resultat = traiterBlob(type, new Uint8Array(tampon))
      parentPort.postMessage({ n, ...resultat })
    } catch (erreur) {
      parentPort.postMessage({ n, erreur: String(erreur?.code || erreur?.message || 'erreur') })
    }
  })
}
