// Sauvegarde chiffrée de la base et des CV, puis essai de restauration dans un
// PostgreSQL isolé. Usage depuis la racine du dépôt :
//   node supabase/scripts/sauvegarder.mjs
//   node supabase/scripts/sauvegarder.mjs --verifier <archive>
//
// Le jeton est lu comme dans deployer-fonctions.mjs. La clé service_role, dont
// Storage a besoin pour rendre les CV, est demandée à l'API le temps du passage
// et n'est ni écrite ni affichée. La clé de chiffrement est créée au premier
// passage dans ~/.spontao/sauvegarde.cle : SANS ELLE, AUCUNE ARCHIVE N'EST
// LISIBLE. En garder une copie ailleurs que sur ce poste.
//
// Les jetons Gmail (Vault) ne sont pas sauvés : après une restauration, chacun
// reconnecte Gmail. Les archives de plus de trente jours sont effacées, comme
// la politique de confidentialité l'annonce, une fois la nouvelle relue.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { baseEssai } from './base-essai.mjs'
import { chiffrer, dechiffrer, empreinte, lireBase, restaurer } from './sauvegarde-lib.mjs'

const PROJET = 'votreprojetsupabasee'
const RACINE = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DOSSIER = process.env.SAUVEGARDE_DOSSIER || join(homedir(), 'Documents', 'Spontaneo-sauvegardes')
const JOURS = 30
const NOM = /^spontao-(\d{4}-\d{2}-\d{2})T[\d-]+Z\.sauvegarde$/

if (resolve(DOSSIER).toLowerCase().startsWith(RACINE.toLowerCase())) throw new Error('sauvegarde_dans_depot')

function lireCle(creer) {
  const chemin = join(homedir(), '.spontao', 'sauvegarde.cle')
  if (!existsSync(chemin)) {
    if (!creer) throw new Error(`cle_absente:${chemin}`)
    mkdirSync(join(homedir(), '.spontao'), { recursive: true })
    writeFileSync(chemin, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
    console.log(`Clé de chiffrement créée : ${chemin}. Garde-en une copie ailleurs.`)
  }
  const cle = Buffer.from(readFileSync(chemin, 'utf8').trim(), 'hex')
  if (cle.length !== 32) throw new Error('cle_invalide')
  return cle
}

async function verifier(archive, cle) {
  const contenu = dechiffrer(archive, cle)
  for (const f of contenu.fichiers) {
    if (empreinte(Buffer.from(f.octets, 'base64')) !== f.sha256) throw new Error('cv_abime')
  }
  const db = await baseEssai({ sauf: contenu.migrationsAbsentes })
  try {
    const bilan = await restaurer(db, contenu)
    const lignes = Object.values(bilan).reduce((a, b) => a + b, 0)
    console.log(`Restauration d'essai réussie : ${contenu.comptes.length} comptes, ${lignes} lignes dans ${Object.keys(bilan).length} tables, ${contenu.fichiers.length} CV intacts.`)
  } finally {
    await db.close()
  }
}

if (process.argv[2] === '--verifier') {
  await verifier(readFileSync(resolve(process.argv[3])), lireCle(false))
  process.exit(0)
}

const jeton = readFileSync(process.env.SUPABASE_TOKEN_FICHIER || join(homedir(), '.spontao', 'supabase.token'), 'utf8').trim()
if (!/^sbp_[A-Za-z0-9_-]{20,}$/.test(jeton)) throw new Error('jeton_invalide')
const api = async (chemin, options = {}) => {
  const reponse = await fetch(`https://api.supabase.com/v1/projects/${PROJET}${chemin}`, {
    ...options, headers: { Authorization: `Bearer ${jeton}`, 'Content-Type': 'application/json' },
  })
  if (!reponse.ok) throw new Error(`HTTP ${reponse.status} sur ${chemin.split('?')[0]}`)
  return reponse.json()
}
// Lecture seule imposée par l'API : ce script ne peut rien modifier en base.
const requete = (sql) => api('/database/query', { method: 'POST', body: JSON.stringify({ query: sql, read_only: true }) })

const contenu = await lireBase(requete)
// Une migration pas encore passée en ligne ne doit pas l'être non plus à l'essai.
const [presence] = await requete(`select
  to_regclass('public.preparation_elements') is not null as a036,
  to_regprocedure('public.relancer_lot(uuid)') is not null as a037,
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'adresses_entreprises' and column_name = 'reserve_au_compte') as a038,
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'search_companies' and column_name = 'score_adresse') as a039,
  to_regclass('public.osm_contacts') is not null as a040,
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'candidate_profiles' and column_name = 'company_size') as a042`)
contenu.migrationsAbsentes = ['0041_', ...Object.entries(presence).filter(([, la]) => !la).map(([nom]) => `0${nom.slice(1)}_`)]

const cles = await api('/api-keys?reveal=true')
const service = cles.find((c) => c.name === 'service_role')?.api_key || cles.find((c) => c.type === 'secret')?.api_key
if (!service) throw new Error('cle_storage_absente')
for (const fichier of contenu.fichiers) {
  const chemin = fichier.nom.split('/').map(encodeURIComponent).join('/')
  const reponse = await fetch(`https://${PROJET}.supabase.co/storage/v1/object/cvs/${chemin}`, { headers: { apikey: service, Authorization: `Bearer ${service}` } })
  if (!reponse.ok) throw new Error(`cv_illisible:HTTP ${reponse.status}`)
  const octets = Buffer.from(await reponse.arrayBuffer())
  fichier.octets = octets.toString('base64')
  fichier.sha256 = empreinte(octets)
}

const cle = lireCle(true)
mkdirSync(DOSSIER, { recursive: true })
const chemin = join(DOSSIER, `spontao-${contenu.date.replace(/[:.]/g, '-')}.sauvegarde`)
writeFileSync(chemin, chiffrer(contenu, cle), { flag: 'wx', mode: 0o600 })
await verifier(readFileSync(chemin), cle)
console.log(`Archive : ${chemin}`)

const limite = Date.now() - JOURS * 86400000
for (const nom of readdirSync(DOSSIER)) {
  const date = NOM.exec(nom)?.[1]
  if (date && Date.parse(date) < limite) {
    unlinkSync(join(DOSSIER, nom))
    console.log(`Effacée (plus de ${JOURS} jours) : ${nom}`)
  }
}
