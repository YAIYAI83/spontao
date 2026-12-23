import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { deflateSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { parcourirBlobs } from '../../site/scripts/osm/pbf.mjs'
import { traiterBlob } from '../../site/scripts/osm/pbf-ouvrier.mjs'
import {
  ecrireContacts,
  empreinteMd5,
  extraireContacts,
  PLAFOND_OCTETS,
  telechargerZones,
  urlDatee,
} from '../../site/scripts/osm/construire-osm-contacts.mjs'
import { GARDE_SQL, instructionsSql, lireContacts } from '../../site/scripts/osm/charger-osm-contacts.mjs'
import { indexerContacts } from '../../site/scripts/osm/index-local.mjs'

// Extrait OpenStreetMap fabriqué ici, sans réseau : un encodeur protobuf
// réduit écrit un vrai fichier PBF (en-tête brut, blocs zlib, nœuds denses,
// nœud simple, chemin, relation). Données fictives ; SIREN fictifs valides
// selon Luhn (cf. preuve-site.test.mjs).
const SIREN = '999000003'
const AUTRE = '812345676'

const varint = (n) => {
  const sortie = []
  let v = n
  while (v >= 128) {
    sortie.push((v % 128) | 0x80)
    v = Math.floor(v / 128)
  }
  sortie.push(v)
  return sortie
}
const zz = (n) => (n >= 0 ? 2 * n : -2 * n - 1)
const octets = (num, contenu) => [...varint(num * 8 + 2), ...varint(contenu.length), ...contenu]
const entier = (num, v) => [...varint(num * 8), ...varint(v)]
const empaquete = (num, valeurs, f = (x) => x) => octets(num, valeurs.flatMap((x) => varint(f(x))))
const utf8 = (s) => [...Buffer.from(s, 'utf8')]

function bloc(objets) {
  // Table de chaînes : l'indice 0 est réservé (chaîne vide).
  const chaines = ['']
  const indice = (s) => {
    let i = chaines.indexOf(s)
    if (i < 0) i = chaines.push(s) - 1
    return i
  }
  const groupes = []
  const denses = objets.filter((o) => o.type === 'dense')
  if (denses.length) {
    let precedent = 0
    const ids = []
    const kv = []
    for (const o of denses) {
      ids.push(o.id - precedent)
      precedent = o.id
      for (const [k, v] of Object.entries(o.tags)) kv.push(indice(k), indice(v))
      kv.push(0)
    }
    const coordonnees = denses.map(() => 0)
    groupes.push(octets(2, [...empaquete(1, ids, zz), ...empaquete(8, coordonnees, zz), ...empaquete(9, coordonnees, zz), ...empaquete(10, kv)]))
  }
  for (const o of objets.filter((x) => x.type !== 'dense')) {
    const cles = Object.keys(o.tags).map(indice)
    const vals = Object.values(o.tags).map(indice)
    if (o.type === 'node') groupes.push(octets(1, [...entier(1, zz(o.id)), ...empaquete(2, cles), ...empaquete(3, vals), ...entier(8, 0), ...entier(9, 0)]))
    if (o.type === 'way') groupes.push(octets(3, [...entier(1, o.id), ...empaquete(2, cles), ...empaquete(3, vals), ...empaquete(8, [1, 1], zz)]))
    if (o.type === 'relation') groupes.push(octets(4, [...entier(1, o.id), ...empaquete(2, cles), ...empaquete(3, vals)]))
  }
  const table = octets(1, chaines.flatMap((s) => octets(1, utf8(s))))
  // Un PrimitiveGroup par sorte d'objet, comme l'exige le format.
  return Buffer.from([...table, ...groupes.flatMap((g) => octets(2, g))])
}

function blob(type, contenu, { brut = false, autre = false } = {}) {
  const corps = autre
    ? Buffer.from([...entier(2, contenu.length), ...octets(4, [...contenu])])
    : brut
      ? Buffer.from(octets(1, [...contenu]))
      : Buffer.from([...entier(2, contenu.length), ...octets(3, [...deflateSync(contenu)])])
  const entete = Buffer.from([...octets(1, utf8(type)), ...entier(3, corps.length)])
  const longueur = Buffer.alloc(4)
  longueur.writeUInt32BE(entete.length)
  return Buffer.concat([longueur, entete, corps])
}

const ENTETE_OSM = Buffer.from([...octets(4, utf8('OsmSchema-V0.6')), ...octets(4, utf8('DenseNodes'))])
const OBJETS = [
  { type: 'dense', id: 101, tags: { 'ref:FR:SIRET': `${SIREN}00017`, name: 'Dupont et Fils', website: 'www.dupontetfils.fr', email: 'contact@dupontetfils.fr', 'addr:housenumber': '5', 'addr:street': 'Rue du Port', 'addr:postcode': '83000', 'addr:city': 'Toulon' } },
  { type: 'dense', id: 102, tags: { amenity: 'bench' } },
  // Une boîte nominative seule : rien de gardé.
  { type: 'dense', id: 103, tags: { 'ref:FR:SIRET': `${AUTRE}00012`, email: 'jean.martin@exemple-sas.fr' } },
  { type: 'dense', id: 104, tags: {} },
  // Une messagerie grand public n'est pas gardée ; le site, si.
  { type: 'way', id: 201, tags: { 'ref:FR:SIREN': AUTRE, website: 'https://exemple-sas.fr/accueil', email: 'contact@gmail.com', building: 'yes' } },
  // Deux entreprises sur un objet : la carte ne départage pas.
  { type: 'relation', id: 301, tags: { 'ref:FR:SIRET': `${SIREN}00017;${AUTRE}00012`, website: 'https://deux.fr' } },
  { type: 'node', id: 401, tags: { 'ref:FR:SIRET': `${SIREN} 000 25`, email: 'rh.toulon@dupontetfils.fr', 'addr:city': 'Toulon' } },
]

function fichierPbf(dossier, { tronque = false } = {}) {
  const contenu = Buffer.concat([
    blob('OSMHeader', ENTETE_OSM, { brut: true }),
    blob('OSMData', bloc(OBJETS)),
    // Un bloc sans aucune clé cherchée : sauté sans être analysé.
    blob('OSMData', bloc([{ type: 'dense', id: 900, tags: { highway: 'residential' } }])),
  ])
  const chemin = join(dossier, 'essai.osm.pbf')
  writeFileSync(chemin, tronque ? contenu.subarray(0, contenu.length - 7) : contenu)
  return chemin
}

const dossierTemporaire = () => mkdtempSync(join(tmpdir(), 'spontao-osm-'))

test('PBF : seuls les objets à SIRET ou SIREN utiles sont gardés, réduits à leur enregistrement', async () => {
  const dossier = dossierTemporaire()
  try {
    const chemin = fichierPbf(dossier)
    const gardes = []
    let cibles = 0
    const { blobs } = await parcourirBlobs(chemin, async ({ type, octets: o }) => {
      const r = traiterBlob(type, o)
      cibles += r.cibles
      gardes.push(...r.enregistrements)
    })
    assert.equal(blobs, 3)
    assert.equal(cibles, 5, 'cinq objets portent une clé cherchée')
    assert.deepEqual(gardes.map((e) => `${e.t}${e.i}`).sort(), ['n101', 'n401', 'w201'])
    const dense = gardes.find((e) => e.i === 101)
    assert.deepEqual(dense, {
      t: 'n', i: 101, siret: `${SIREN}00017`, siren: SIREN, nom: 'Dupont et Fils', marque: null,
      num: '5', voie: 'Rue du Port', cp: '83000', ville: 'Toulon', site: 'https://www.dupontetfils.fr', email: 'contact@dupontetfils.fr',
    })
    assert.equal(gardes.find((e) => e.i === 201).email, null, 'jamais une messagerie grand public')
    assert.equal(gardes.find((e) => e.i === 201).siret, null)
    assert.equal(gardes.find((e) => e.i === 401).siret, `${SIREN}00025`, 'espaces du SIRET retirés')
    assert.equal(gardes.find((e) => e.i === 401).email, 'rh.toulon@dupontetfils.fr', 'un mot de la ville est permis')
    assert.ok(!JSON.stringify(gardes).includes('jean.martin'), 'jamais une boîte nominative')
  } finally {
    rmSync(dossier, { recursive: true, force: true })
  }
})

test('PBF : fichier tronqué, en-tête démesuré ou compression inconnue → erreur, jamais un résultat partiel muet', async () => {
  const dossier = dossierTemporaire()
  try {
    await assert.rejects(parcourirBlobs(fichierPbf(dossier, { tronque: true }), async () => {}), /pbf_tronque/)
    const demesure = join(dossier, 'demesure.osm.pbf')
    writeFileSync(demesure, Buffer.from([0x7f, 0xff, 0xff, 0xff, 1, 2, 3]))
    await assert.rejects(parcourirBlobs(demesure, async () => {}), /pbf_entete_trop_grand/)
    const lzma = blob('OSMData', bloc(OBJETS), { autre: true })
    const enTete = 4 + lzma.readUInt32BE(0)
    assert.throws(() => traiterBlob('OSMData', lzma.subarray(enTete)), /pbf_compression_non_geree/)
    // Une fonction requise inconnue (historique) : refusée.
    const historique = Buffer.from([...octets(4, utf8('OsmSchema-V0.6')), ...octets(4, utf8('HistoricalInformation'))])
    const brut = blob('OSMHeader', historique, { brut: true })
    assert.throws(() => traiterBlob('OSMHeader', brut.subarray(4 + brut.readUInt32BE(0))), /pbf_fonction_requise_inconnue/)
  } finally {
    rmSync(dossier, { recursive: true, force: true })
  }
})

test('extraction sur plusieurs fils, fichier compact, relecture et index par SIREN', async () => {
  const dossier = dossierTemporaire()
  try {
    const { enregistrements, blobs } = await extraireContacts(fichierPbf(dossier), { fils: 2 })
    assert.equal(blobs, 3)
    assert.equal(enregistrements.size, 3)
    const sortie = join(dossier, 'osm-contacts.jsonl')
    const comptes = await ecrireContacts(enregistrements, sortie, { construitLe: '2026-11-14T00:00:00.000Z', lectures: [] })
    assert.deepEqual(comptes, { objets: 3, avecSiret: 2, avecSite: 2, avecAdresse: 2, sirens: 2 })
    const meta = JSON.parse(readFileSync(`${sortie}.meta.json`, 'utf8'))
    assert.equal(meta.attribution, '© les contributeurs d’OpenStreetMap')
    assert.match(meta.licence, /ODbL/)
    assert.ok(!readFileSync(`${sortie}.meta.json`, 'utf8').includes('@'), 'la notice ne porte aucune adresse')
    const texte = readFileSync(sortie, 'utf8')
    const { enregistrements: relus, illisibles } = lireContacts(`${texte}pas du json\n{"t":"n","i":1,"siren":"123"}\n`)
    assert.equal(relus.length, 3)
    assert.equal(illisibles, 2, 'une ligne cassée ou invalide est écartée')
    const index = indexerContacts(texte)
    assert.equal(index.parSiren.get(SIREN).length, 2)
    assert.equal(index.parSiren.get(AUTRE).length, 1)
  } finally {
    rmSync(dossier, { recursive: true, force: true })
  }
})

test('chargeur : garde contre toute base qui a des comptes, remplacement en une transaction, texte échappé', () => {
  const [garde, debut, vidage, insertion, fin] = instructionsSql([
    { t: 'n', i: 7, siret: null, siren: SIREN, nom: "L'Atelier", marque: null, num: null, voie: null, cp: null, ville: null, site: 'https://www.atelier.fr', email: null },
  ], { majLe: '2026-11-13T00:00:00.000Z' })
  assert.equal(garde, GARDE_SQL)
  assert.match(garde, /exists \(select 1 from auth\.users\)/)
  assert.deepEqual([debut, vidage, fin], ['begin;', 'delete from public.osm_contacts;', 'commit;'])
  assert.match(insertion, /'L''Atelier'/)
  assert.throws(() => instructionsSql([], { majLe: 'hier' }), /date_extrait_illisible/)
})

// ——— Téléchargement, sans réseau ———

function geofabrik({ corps = Buffer.from('extrait'), md5 = null, taille = null, location = 'https://download.geofabrik.de/europe/france-261113.osm.pbf' } = {}) {
  const appels = []
  const empreinte = md5 ?? createHash('md5').update(corps).digest('hex')
  const fetchImplementation = async (url, init = {}) => {
    appels.push({ url: String(url), methode: init.method || 'GET', redirect: init.redirect })
    if (String(url).endsWith('-latest.osm.pbf')) return new Response(null, { status: 307, headers: { location } })
    if (String(url).endsWith('.md5')) return new Response(`${empreinte}  france-261113.osm.pbf\n`, { status: 200 })
    if (init.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': String(taille ?? corps.length) } })
    return new Response(corps, { status: 200, headers: { 'content-length': String(corps.length) } })
  }
  return { fetchImplementation, appels }
}

test('téléchargement : URL datée contrôlée, MD5 vérifié, dossier propre à la zone, pas de second téléchargement', async () => {
  assert.equal(urlDatee('europe/france', '/europe/france-261113.osm.pbf'), 'https://download.geofabrik.de/europe/france-261113.osm.pbf')
  assert.equal(urlDatee('europe/france', 'https://ailleurs.example/europe/france-261113.osm.pbf'), null)
  assert.equal(urlDatee('europe/france', '/europe/france-261113.osm.pbf?x=1'), null)
  assert.equal(urlDatee('europe/france', '/europe/france/../evil-261113.osm.pbf'), null)
  assert.equal(empreinteMd5('146ff2471ab0b582a48cf5ed68d10a58  france-latest.osm.pbf'), '146ff2471ab0b582a48cf5ed68d10a58')
  assert.equal(empreinteMd5('<html>'), null)

  const dossier = dossierTemporaire()
  try {
    const net = geofabrik()
    const [f] = await telechargerZones(['france'], { dossier, fetchImplementation: net.fetchImplementation, journal: () => {} })
    assert.equal(f.chemin, join(dossier, 'france', 'france-261113.osm.pbf'))
    assert.equal(readFileSync(f.chemin, 'utf8'), 'extrait')
    assert.ok(net.appels.every((a) => a.redirect === 'manual'), 'aucune redirection suivie à l’aveugle')
    const encore = geofabrik()
    await telechargerZones(['france'], { dossier, fetchImplementation: encore.fetchImplementation, journal: () => {} })
    assert.ok(!encore.appels.some((a) => a.methode === 'GET' && a.url.endsWith('.osm.pbf')), 'extrait intègre : pas retéléchargé')
  } finally {
    rmSync(dossier, { recursive: true, force: true })
  }
})

test('téléchargement : MD5 faux → fichier effacé ; plus de 6 Go → refus avant toute écriture ; redirection étrangère refusée', async () => {
  const dossier = dossierTemporaire()
  try {
    await assert.rejects(
      telechargerZones(['france'], { dossier, fetchImplementation: geofabrik({ md5: '0'.repeat(32) }).fetchImplementation, journal: () => {} }),
      /md5_different:france/,
    )
    assert.ok(!existsSync(join(dossier, 'france', 'france-261113.osm.pbf')))
    assert.ok(!existsSync(join(dossier, 'france', 'france-261113.osm.pbf.partiel')))
    const autre = dossierTemporaire()
    try {
      await assert.rejects(
        telechargerZones(['france'], { dossier: autre, fetchImplementation: geofabrik({ taille: PLAFOND_OCTETS + 1 }).fetchImplementation, journal: () => {} }),
        /plafond_depasse/,
      )
      assert.ok(!existsSync(join(autre, 'france')), 'rien n’est écrit avant le contrôle du plafond')
    } finally {
      rmSync(autre, { recursive: true, force: true })
    }
    await assert.rejects(
      telechargerZones(['france'], { dossier, fetchImplementation: geofabrik({ location: 'https://miroir.example/france-261113.osm.pbf' }).fetchImplementation, journal: () => {} }),
      /redirection_inattendue/,
    )
    await assert.rejects(telechargerZones(['atlantide'], { dossier, fetchImplementation: geofabrik().fetchImplementation }), /zone_inconnue/)
  } finally {
    rmSync(dossier, { recursive: true, force: true })
  }
})
