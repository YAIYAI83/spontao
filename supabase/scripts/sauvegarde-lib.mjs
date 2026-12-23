// Sauvegarde logique de la base : lecture table par table, archive chiffrée,
// restauration d'essai. `requete(sql)` rend les lignes ; elle est injectée pour
// que le test fasse l'aller-retour complet sur deux PostgreSQL isolés.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'

// Rechargeable depuis l'extrait public OpenStreetMap : inutile à sauver.
const TABLES_EXCLUES = new Set(['osm_contacts'])
const PAR_LOT = 500
const NOM = /^[a-z_][a-z0-9_]*$/

const nomSur = (nom) => {
  if (!NOM.test(nom)) throw new Error(`nom_inattendu:${nom}`)
  return `"${nom}"`
}

async function lireTable(requete, source, colonnes) {
  const lignes = []
  // ctid est stable tant que la ligne n'est pas réécrite ; un nombre de lignes
  // différent à la fin fait échouer la sauvegarde plutôt que d'en perdre.
  for (;;) {
    const lot = await requete(`select to_jsonb(t) as ligne from (select ${colonnes} from ${source} order by ctid limit ${PAR_LOT} offset ${lignes.length}) t`)
    lignes.push(...lot.map((l) => (typeof l.ligne === 'string' ? JSON.parse(l.ligne) : l.ligne)))
    if (lot.length < PAR_LOT) break
  }
  const [{ n }] = await requete(`select count(*)::int as n from ${source}`)
  if (Number(n) !== lignes.length) throw new Error(`table_modifiee_pendant_la_lecture:${source}`)
  return lignes
}

/** Toutes les tables de `public`, les comptes (sans mot de passe) et la liste des CV. */
export async function lireBase(requete) {
  const noms = (await requete(`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`))
    .map((t) => t.table_name).filter((nom) => !TABLES_EXCLUES.has(nom))
  const tables = {}
  for (const nom of noms) tables[nom] = await lireTable(requete, `public.${nomSur(nom)}`, '*')
  const comptes = await lireTable(requete, 'auth.users', 'id, email, created_at, last_sign_in_at')
  const fichiers = await requete(`select name from storage.objects where bucket_id = 'cvs' order by name`)
  return { version: 1, date: new Date().toISOString(), tables, comptes, fichiers: fichiers.map((f) => ({ nom: f.name })) }
}

/** AES-256-GCM : une archive modifiée ou une mauvaise clé est refusée. */
export function chiffrer(contenu, cle) {
  const iv = randomBytes(12)
  const chiffre = createCipheriv('aes-256-gcm', cle, iv)
  const corps = Buffer.concat([chiffre.update(gzipSync(JSON.stringify(contenu))), chiffre.final()])
  return Buffer.concat([Buffer.from('SPTO1'), iv, chiffre.getAuthTag(), corps])
}

export function dechiffrer(archive, cle) {
  if (archive.subarray(0, 5).toString() !== 'SPTO1') throw new Error('archive_inconnue')
  const lecture = createDecipheriv('aes-256-gcm', cle, archive.subarray(5, 17))
  lecture.setAuthTag(archive.subarray(17, 33))
  return JSON.parse(gunzipSync(Buffer.concat([lecture.update(archive.subarray(33)), lecture.final()])).toString('utf8'))
}

export const empreinte = (octets) => createHash('sha256').update(octets).digest('hex')

/**
 * Remet une sauvegarde dans une base vide dont les migrations sont passées.
 * Refuse une base qui a déjà des comptes. Rend le nombre de lignes par table,
 * relu en base, et échoue à la première différence.
 */
export async function restaurer(db, sauvegarde) {
  const { rows: [{ n }] } = await db.query('select count(*)::int as n from auth.users')
  if (n > 0) throw new Error('base_non_vide')
  const bilan = {}
  await db.exec('begin; set local session_replication_role = replica;')
  try {
    for (const compte of sauvegarde.comptes) {
      await db.query('insert into auth.users(id, last_sign_in_at, created_at) values ($1, $2, $3)', [compte.id, compte.last_sign_in_at, compte.created_at])
    }
    for (const [nom, lignes] of Object.entries(sauvegarde.tables)) {
      const table = `public.${nomSur(nom)}`
      const { rows } = await db.query(`select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER' order by ordinal_position`, [nom])
      if (!rows.length) throw new Error(`table_absente:${nom}`)
      const connues = new Set(rows.map((r) => r.column_name))
      const inconnue = Object.keys(lignes[0] || {}).find((c) => !connues.has(c))
      if (inconnue) {
        const { rows: calculee } = await db.query(`select 1 from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = $2`, [nom, inconnue])
        if (!calculee.length) throw new Error(`colonne_absente:${nom}.${inconnue}`)
      }
      await db.exec(`delete from ${table}`)
      const colonnes = rows.map((r) => nomSur(r.column_name)).join(', ')
      for (let i = 0; i < lignes.length; i += PAR_LOT) {
        await db.query(`insert into ${table}(${colonnes}) overriding system value select ${colonnes} from jsonb_populate_recordset(null::${table}, $1::jsonb)`, [JSON.stringify(lignes.slice(i, i + PAR_LOT))])
      }
      const { rows: [compte] } = await db.query(`select count(*)::int as n from ${table}`)
      if (compte.n !== lignes.length) throw new Error(`restauration_incomplete:${nom}`)
      bilan[nom] = compte.n
    }
    await db.exec('commit')
  } catch (erreur) {
    await db.exec('rollback')
    throw erreur
  }
  return bilan
}
