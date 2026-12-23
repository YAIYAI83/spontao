// Applique des migrations SQL par l'API de gestion Supabase, sans CLI et sans
// exposer le jeton. Usage depuis la racine :
//   node supabase/scripts/appliquer-migrations.mjs <fichier.sql> [...]
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const PROJET = 'votreprojetsupabasee'
const RACINE = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DOSSIER = join(RACINE, 'supabase', 'migrations')

function jeton() {
  const chemin = process.env.SUPABASE_TOKEN_FICHIER || join(homedir(), '.spontao', 'supabase.token')
  if (resolve(chemin).toLowerCase().startsWith(RACINE.toLowerCase())) throw new Error('jeton_dans_depot')
  const valeur = readFileSync(chemin, 'utf8').trim()
  if (!/^sbp_[A-Za-z0-9_-]{20,}$/.test(valeur)) throw new Error('jeton_invalide')
  return valeur
}

async function requete(sql, token, readOnly = false) {
  const reponse = await fetch(`https://api.supabase.com/v1/projects/${PROJET}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql, read_only: readOnly }),
  })
  const texte = await reponse.text()
  if (!reponse.ok) throw new Error(`HTTP ${reponse.status} ${texte.slice(0, 500)}`)
  try { return JSON.parse(texte) } catch { return null }
}

const fichiers = process.argv.slice(2)
if (!fichiers.length) throw new Error('migration_manquante')
const token = jeton()
for (const valeur of fichiers) {
  const chemin = resolve(RACINE, valeur)
  const rel = relative(DOSSIER, chemin)
  if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || !/\.sql$/i.test(chemin)) throw new Error('migration_hors_dossier')
  const nom = basename(chemin)
  const numero = /^([0-9]{12,})_/.exec(nom)?.[1]
  if (!numero) throw new Error(`nom_migration_invalide:${nom}`)
  const deja = await requete(`select to_regclass('public.preparations_adresses') is not null as m036, to_regprocedure('public.relancer_lot(uuid)') is not null as m037`, token, true)
  const ligne = Array.isArray(deja) ? deja[0] : null
  if ((numero.endsWith('036') && ligne?.m036) || (numero.endsWith('037') && ligne?.m037)) {
    console.log(`${nom} : déjà présente`)
    continue
  }
  await requete(readFileSync(chemin, 'utf8'), token, false)
  console.log(`${nom} : appliquée`)
}
