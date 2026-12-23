// Lecteur minimal du format OSM PBF (https://wiki.openstreetmap.org/wiki/PBF_Format),
// en JavaScript pur : node:zlib et un décodeur protobuf réduit aux champs lus.
//
// Le fichier téléchargé est une donnée non fiable : chaque longueur est bornée
// (en-tête 64 Kio, bloc compressé et décompressé 32 Mio, comme l'exige le
// format), toute lecture hors limites lève une erreur, rien n'est exécuté.
// On ne décode que les étiquettes : ni coordonnées, ni membres, ni historique.
// Un bloc dont la table de chaînes ne contient aucune clé cherchée est sauté
// sans être analysé (Buffer.indexOf sur l'octet brut).
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { inflateSync } from 'node:zlib'

export const TAILLE_ENTETE_MAX = 64 * 1024
export const TAILLE_BLOB_MAX = 32 * 1024 * 1024
export const TAILLE_BLOC_MAX = 32 * 1024 * 1024
// Ce que ce lecteur sait lire. « Sort.Type_then_ID » n'est qu'une promesse
// d'ordre, sans effet ici.
const FONCTIONS_CONNUES = new Set(['OsmSchema-V0.6', 'DenseNodes'])

function erreurPbf(code) {
  return Object.assign(new Error(code), { code })
}

/** Curseur protobuf sur [debut, fin) d'un Uint8Array. */
class Curseur {
  constructor(octets, debut = 0, fin = octets.length) {
    this.o = octets
    this.p = debut
    this.fin = fin
  }

  // Entier non signé jusqu'à 2^53 (les identifiants OSM y tiennent).
  varint() {
    const o = this.o
    let octet = o[this.p++]
    if (this.p > this.fin) throw erreurPbf('pbf_tronque')
    if (octet < 0x80) return octet
    let resultat = octet & 0x7f
    let facteur = 128
    for (let n = 1; n < 10; n += 1) {
      if (this.p >= this.fin) throw erreurPbf('pbf_tronque')
      octet = o[this.p++]
      resultat += (octet & 0x7f) * facteur
      if (octet < 0x80) return resultat
      facteur *= 128
    }
    throw erreurPbf('pbf_varint_trop_long')
  }

  // Champ suivant : [numéro, type de fil], ou null en fin de message.
  cle() {
    if (this.p >= this.fin) return null
    const v = this.varint()
    return [Math.floor(v / 8), v % 8]
  }

  // Bornes d'un champ de longueur (type 2), contrôlées.
  plage() {
    const longueur = this.varint()
    const debut = this.p
    const fin = debut + longueur
    if (fin > this.fin) throw erreurPbf('pbf_tronque')
    this.p = fin
    return [debut, fin]
  }

  sauter(type) {
    if (type === 0) this.varint()
    else if (type === 1) this.avancer(8)
    else if (type === 2) this.plage()
    else if (type === 5) this.avancer(4)
    else throw erreurPbf('pbf_type_inconnu')
  }

  avancer(n) {
    this.p += n
    if (this.p > this.fin) throw erreurPbf('pbf_tronque')
  }
}

const zigzag = (n) => (n % 2 === 0 ? n / 2 : -(n + 1) / 2)
const texteUtf8 = new TextDecoder('utf-8', { fatal: false })

function chaine(octets, [debut, fin]) {
  return texteUtf8.decode(octets.subarray(debut, fin))
}

// Entiers empaquetés (type 2) d'une plage, dans un tableau.
function empaquetes(octets, [debut, fin], signe = false) {
  const c = new Curseur(octets, debut, fin)
  const sortie = []
  while (c.p < c.fin) sortie.push(signe ? zigzag(c.varint()) : c.varint())
  return sortie
}

/** BlobHeader : { type, taille }. */
export function lireEnteteBlob(octets) {
  const c = new Curseur(octets)
  let type = null
  let taille = null
  for (let cle = c.cle(); cle; cle = c.cle()) {
    const [champ, fil] = cle
    if (champ === 1 && fil === 2) type = chaine(octets, c.plage())
    else if (champ === 3 && fil === 0) taille = c.varint()
    else c.sauter(fil)
  }
  if (!type || !Number.isInteger(taille) || taille < 0) throw erreurPbf('pbf_entete_illisible')
  if (taille > TAILLE_BLOB_MAX) throw erreurPbf('pbf_blob_trop_grand')
  return { type, taille }
}

/** Blob → octets décompressés (brut ou zlib seulement). */
export function decompresserBlob(octets) {
  const c = new Curseur(octets)
  let brut = null
  let zlib = null
  let tailleBrute = null
  let autre = false
  for (let cle = c.cle(); cle; cle = c.cle()) {
    const [champ, fil] = cle
    if (champ === 1 && fil === 2) brut = c.plage()
    else if (champ === 2 && fil === 0) tailleBrute = c.varint()
    else if (champ === 3 && fil === 2) zlib = c.plage()
    else if (champ >= 4 && champ <= 7 && fil === 2) {
      autre = true
      c.plage()
    } else c.sauter(fil)
  }
  if (brut) {
    if (brut[1] - brut[0] > TAILLE_BLOC_MAX) throw erreurPbf('pbf_bloc_trop_grand')
    return octets.subarray(brut[0], brut[1])
  }
  if (zlib) {
    if (tailleBrute !== null && tailleBrute > TAILLE_BLOC_MAX) throw erreurPbf('pbf_bloc_trop_grand')
    const sortie = inflateSync(octets.subarray(zlib[0], zlib[1]), { maxOutputLength: TAILLE_BLOC_MAX })
    if (tailleBrute !== null && sortie.length !== tailleBrute) throw erreurPbf('pbf_taille_brute_fausse')
    return sortie
  }
  throw erreurPbf(autre ? 'pbf_compression_non_geree' : 'pbf_blob_vide')
}

/** HeaderBlock : refuse une fonction requise que ce lecteur ne sait pas lire. */
export function verifierEnteteOsm(octets) {
  const c = new Curseur(octets)
  const requises = []
  for (let cle = c.cle(); cle; cle = c.cle()) {
    const [champ, fil] = cle
    if (champ === 4 && fil === 2) requises.push(chaine(octets, c.plage()))
    else c.sauter(fil)
  }
  const inconnues = requises.filter((f) => !FONCTIONS_CONNUES.has(f))
  if (inconnues.length) throw erreurPbf('pbf_fonction_requise_inconnue')
  return requises
}

function contientUneCle(octets, motifs) {
  for (const motif of motifs) if (octets.indexOf(motif) >= 0) return true
  return false
}

/**
 * Objets d'un PrimitiveBlock qui portent l'une des `cibles` : appelle
 * surObjet(type 'n' | 'w' | 'r', id, tags). `cibles` : clés (Set de chaînes) ;
 * `utiles` : clés gardées dans tags (toutes si null). Rend le nombre d'objets
 * retenus, 0 sans rien analyser si aucune clé cherchée n'est dans le bloc.
 */
export function objetsDuBloc(octets, { cibles, utiles = null, motifs = null }, surObjet) {
  const motifsOctets = motifs || [...cibles].map((cle) => Buffer.from(cle, 'utf8'))
  const tampon = Buffer.isBuffer(octets) ? octets : Buffer.from(octets.buffer, octets.byteOffset, octets.byteLength)
  if (!contientUneCle(tampon, motifsOctets)) return 0

  const c = new Curseur(octets)
  let table = null
  const groupes = []
  for (let cle = c.cle(); cle; cle = c.cle()) {
    const [champ, fil] = cle
    if (champ === 1 && fil === 2) table = c.plage()
    else if (champ === 2 && fil === 2) groupes.push(c.plage())
    else c.sauter(fil)
  }
  if (!table) return 0
  const chaines = []
  const t = new Curseur(octets, table[0], table[1])
  for (let cle = t.cle(); cle; cle = t.cle()) {
    const [champ, fil] = cle
    if (champ === 1 && fil === 2) chaines.push(t.plage())
    else t.sauter(fil)
  }
  // Indices des clés cherchées et utiles dans la table de chaînes.
  const decodees = new Map()
  const texteDe = (index) => {
    if (index >= chaines.length) throw erreurPbf('pbf_index_chaine')
    let v = decodees.get(index)
    if (v === undefined) {
      v = chaine(octets, chaines[index])
      decodees.set(index, v)
    }
    return v
  }
  const indicesCibles = new Set()
  const indicesUtiles = utiles ? new Set() : null
  for (let i = 0; i < chaines.length; i += 1) {
    const longueur = chaines[i][1] - chaines[i][0]
    if (longueur > 64) continue
    const s = texteDe(i)
    if (cibles.has(s)) indicesCibles.add(i)
    if (indicesUtiles && utiles.has(s)) indicesUtiles.add(i)
  }
  if (!indicesCibles.size) return 0

  let retenus = 0
  const emettre = (type, id, cles, vals) => {
    if (!cles.some((k) => indicesCibles.has(k))) return
    if (cles.length !== vals.length) throw erreurPbf('pbf_etiquettes_incoherentes')
    const tags = {}
    for (let k = 0; k < cles.length; k += 1) {
      if (indicesUtiles && !indicesUtiles.has(cles[k])) continue
      tags[texteDe(cles[k])] = texteDe(vals[k])
    }
    retenus += 1
    surObjet(type, id, tags)
  }

  for (const groupe of groupes) {
    const g = new Curseur(octets, groupe[0], groupe[1])
    for (let cle = g.cle(); cle; cle = g.cle()) {
      const [champ, fil] = cle
      if (fil !== 2) {
        g.sauter(fil)
        continue
      }
      const plage = g.plage()
      if (champ === 1) lireNoeud(octets, plage, emettre)
      else if (champ === 2) lireDenses(octets, plage, indicesCibles, emettre)
      else if (champ === 3) lireChemin(octets, plage, 'w', emettre)
      else if (champ === 4) lireChemin(octets, plage, 'r', emettre)
    }
  }
  return retenus
}

function lireNoeud(octets, [debut, fin], emettre) {
  const c = new Curseur(octets, debut, fin)
  let id = 0
  let cles = []
  let vals = []
  for (let cle = c.cle(); cle; cle = c.cle()) {
    const [champ, fil] = cle
    if (champ === 1 && fil === 0) id = zigzag(c.varint())
    else if (champ === 2 && fil === 2) cles = empaquetes(octets, c.plage())
    else if (champ === 3 && fil === 2) vals = empaquetes(octets, c.plage())
    else c.sauter(fil)
  }
  if (cles.length) emettre('n', id, cles, vals)
}

// Way et Relation partagent id (1, int64), keys (2) et vals (3).
function lireChemin(octets, [debut, fin], type, emettre) {
  const c = new Curseur(octets, debut, fin)
  let id = 0
  let cles = null
  let vals = null
  for (let cle = c.cle(); cle; cle = c.cle()) {
    const [champ, fil] = cle
    if (champ === 1 && fil === 0) id = c.varint()
    else if (champ === 2 && fil === 2) cles = c.plage()
    else if (champ === 3 && fil === 2) vals = c.plage()
    else c.sauter(fil)
  }
  if (!cles) return
  emettre(type, id, empaquetes(octets, cles), vals ? empaquetes(octets, vals) : [])
}

function lireDenses(octets, [debut, fin], indicesCibles, emettre) {
  const c = new Curseur(octets, debut, fin)
  let ids = null
  let kv = null
  for (let cle = c.cle(); cle; cle = c.cle()) {
    const [champ, fil] = cle
    if (champ === 1 && fil === 2) ids = c.plage()
    else if (champ === 10 && fil === 2) kv = c.plage()
    else c.sauter(fil)
  }
  if (!ids || !kv) return
  const k = new Curseur(octets, kv[0], kv[1])
  const i = new Curseur(octets, ids[0], ids[1])
  let id = 0
  while (k.p < k.fin) {
    if (i.p >= i.fin) throw erreurPbf('pbf_denses_incoherents')
    id += zigzag(i.varint())
    let cles = null
    let vals = null
    let cible = false
    for (;;) {
      const cleIndex = k.varint()
      if (cleIndex === 0) break
      const valIndex = k.varint()
      if (indicesCibles.has(cleIndex)) cible = true
      ;(cles ||= []).push(cleIndex)
      ;(vals ||= []).push(valIndex)
      if (k.p >= k.fin) break
    }
    if (cible) emettre('n', id, cles, vals)
  }
}

/**
 * Parcourt les blobs d'un fichier PBF, séquentiellement :
 * pour chacun, surBlob({ type, octets }) avec les octets bruts du Blob (à
 * décompresser), copiés dans un tampon à soi (transférable vers un fil).
 * Rend { blobs, octets }. Un fichier tronqué ou incohérent lève une erreur.
 */
export async function parcourirBlobs(chemin, surBlob) {
  const fd = openSync(chemin, 'r')
  try {
    const taille = fstatSync(fd).size
    let position = 0
    let blobs = 0
    const quatre = Buffer.alloc(4)
    const lireExact = (tampon, longueur) => {
      let lus = 0
      while (lus < longueur) {
        const n = readSync(fd, tampon, lus, longueur - lus, position + lus)
        if (n <= 0) throw erreurPbf('pbf_tronque')
        lus += n
      }
      position += longueur
    }
    while (position < taille) {
      lireExact(quatre, 4)
      const longueurEntete = quatre.readUInt32BE(0)
      if (longueurEntete === 0 || longueurEntete > TAILLE_ENTETE_MAX) throw erreurPbf('pbf_entete_trop_grand')
      const entete = Buffer.alloc(longueurEntete)
      lireExact(entete, longueurEntete)
      const { type, taille: tailleBlob } = lireEnteteBlob(entete)
      if (position + tailleBlob > taille) throw erreurPbf('pbf_tronque')
      const octets = Buffer.allocUnsafeSlow(tailleBlob)
      lireExact(octets, tailleBlob)
      blobs += 1
      await surBlob({ type, octets })
    }
    return { blobs, octets: position }
  } finally {
    closeSync(fd)
  }
}
