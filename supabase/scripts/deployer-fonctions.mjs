// Déploie des fonctions Edge par l'API de gestion de Supabase, sans CLI.
//
// Usage, depuis la racine du dépôt :
//   node supabase/scripts/deployer-fonctions.mjs discover-contact prepare-application …
//
// Chaque fonction est d'abord regroupée en un seul fichier par esbuild (déjà
// installé pour le site) : l'API reçoit exactement ce que les tests ont
// éprouvé, sans recopie à la main. Les imports « npm: » restent externes,
// Supabase les résout au déploiement.
//
// Le jeton personnel est lu dans un fichier hors du dépôt (par défaut
// ~/.spontao/supabase.token, ou SUPABASE_TOKEN_FICHIER) : il ne passe jamais
// par la ligne de commande, l'historique du terminal ni la sortie du script.
// Il donne accès à tout le compte Supabase : le supprimer après usage
// (supabase.com/dashboard/account/tokens).
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const PROJET = 'votreprojetsupabasee'
const RACINE = resolve(fileURLToPath(new URL('../..', import.meta.url)))
// Les fonctions appelées par la tâche planifiée, Stripe ou Google n'ont pas
// de jeton d'utilisateur : elles vérifient elles-mêmes leur appelant.
const SANS_JWT = new Set([
  'delivery-worker',
  'preparation-worker',
  'auto-prepare',
  'stripe-webhook',
  'gmail-oauth-callback',
  'cv-purge-worker',
])

function lireJeton() {
  const chemin = process.env.SUPABASE_TOKEN_FICHIER || join(homedir(), '.spontao', 'supabase.token')
  const relatif = resolve(chemin).toLowerCase()
  if (relatif.startsWith(RACINE.toLowerCase())) throw new Error('Le jeton ne doit pas être dans le dépôt.')
  let jeton
  try {
    jeton = readFileSync(chemin, 'utf8').trim()
  } catch {
    throw new Error(`Jeton introuvable : ${chemin}`)
  }
  if (!/^sbp_[A-Za-z0-9_-]{20,}$/.test(jeton)) throw new Error('Le fichier ne contient pas un jeton personnel Supabase (sbp_…).')
  return jeton
}

async function regrouper(nom) {
  const require = createRequire(join(RACINE, 'site', 'package.json'))
  const esbuild = require('esbuild')
  const entree = join(RACINE, 'supabase', 'functions', nom, 'index.ts')
  statSync(entree)
  const resultat = await esbuild.build({
    entryPoints: [entree],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    external: ['npm:*', 'jsr:*', 'node:*'],
    minify: true,
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'warning',
    mainFields: ['module', 'main'],
  })
  return resultat.outputFiles[0].text
}

async function deployer(nom, jeton) {
  const code = await regrouper(nom)
  const formulaire = new FormData()
  formulaire.append('metadata', JSON.stringify({ name: nom, entrypoint_path: 'index.ts', verify_jwt: !SANS_JWT.has(nom) }))
  formulaire.append('file', new Blob([code], { type: 'application/typescript' }), 'index.ts')
  const reponse = await fetch(`https://api.supabase.com/v1/projects/${PROJET}/functions/deploy?slug=${encodeURIComponent(nom)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jeton}` },
    body: formulaire,
  })
  const texte = await reponse.text()
  if (!reponse.ok) throw new Error(`${nom} : HTTP ${reponse.status} ${texte.slice(0, 300)}`)
  let corps = {}
  try { corps = JSON.parse(texte) } catch { /* réponse non JSON : le statut suffit */ }
  console.log(`${nom} : version ${corps.version ?? '?'} (${Math.round(code.length / 1024)} Ko, jwt ${!SANS_JWT.has(nom) ? 'exigé' : 'non'})`)
}

const noms = process.argv.slice(2)
if (!noms.length || noms.some((nom) => !/^[a-z0-9-]{2,60}$/.test(nom))) {
  console.error('Usage : node supabase/scripts/deployer-fonctions.mjs <fonction> [<fonction> …]')
  process.exit(2)
}
const jeton = lireJeton()
for (const nom of noms) await deployer(nom, jeton)
