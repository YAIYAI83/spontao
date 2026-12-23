// Chargeur de la table osm_contacts (migration 040) depuis le fichier compact
// de construire-osm-contacts.mjs.
//
// JAMAIS CONTRE LA PRODUCTION. Ce script n'ouvre aucune connexion à une base
// distante : il écrit un fichier SQL, ou charge une base PGlite locale (un
// dossier). Le SQL produit commence par une garde qui refuse toute base où un
// compte existe déjà (auth.users non vide) : la production en a, une base de
// test neuve non. Une URL postgres:// passée en argument est refusée.
//
//   node site/scripts/osm/charger-osm-contacts.mjs --sql <sortie.sql> [--contacts <osm-contacts.jsonl>]
//   node site/scripts/osm/charger-osm-contacts.mjs --pglite <dossier> [--contacts <osm-contacts.jsonl>]
//
// La table entière est remplacée en une transaction : l'extrait du jour fait foi.
import { readFile, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { enregistrementDepuisLigne, ligneOsmContacts } from '../../../supabase/functions/_shared/osm-local.mjs'
import { DOSSIER_OSM } from './construire-osm-contacts.mjs'

const COLONNES = ['osm_type', 'osm_id', 'siret', 'siren', 'nom', 'marque', 'numero', 'voie', 'code_postal', 'ville', 'website', 'email', 'maj_le']
const PAR_INSERTION = 1000

// Une base qui a des comptes n'est pas une base d'essai.
// La lecture de auth.users passe par execute : sans ce schéma (base d'essai
// nue), PL/pgSQL refuserait de préparer la requête.
export const GARDE_SQL = `do $garde$
declare
  a_des_comptes boolean := false;
begin
  if to_regclass('public.osm_contacts') is null then
    raise exception 'osm_contacts_absente : appliquer la migration 040 d''abord';
  end if;
  if to_regclass('auth.users') is not null then
    execute 'select exists (select 1 from auth.users)' into a_des_comptes;
  end if;
  if a_des_comptes then
    raise exception 'osm_contacts_chargement_refuse : cette base a des comptes (production ?)';
  end if;
end
$garde$;`

const litteral = (valeur) => {
  if (valeur === null || valeur === undefined) return 'null'
  if (typeof valeur === 'number') {
    if (!Number.isSafeInteger(valeur)) throw new Error('nombre_illisible')
    return String(valeur)
  }
  return `'${String(valeur).replace(/\u0000/g, '').replace(/'/g, "''")}'`
}

/** Lit le fichier compact : enregistrements relus et contrôlés comme une ligne de la table. */
export function lireContacts(texte) {
  const enregistrements = []
  let illisibles = 0
  for (const ligne of String(texte || '').split(/\r?\n/)) {
    if (!ligne.trim()) continue
    let brut
    try {
      brut = JSON.parse(ligne)
    } catch {
      illisibles += 1
      continue
    }
    // Le même contrôle que pour une ligne lue en base : rien d'autre n'entre.
    const e = enregistrementDepuisLigne(ligneOsmContacts(brut, null))
    if (e && (e.site || e.email)) enregistrements.push(e)
    else illisibles += 1
  }
  return { enregistrements, illisibles }
}

/** Les instructions SQL du chargement : garde, puis remplacement en une transaction. */
export function instructionsSql(enregistrements, { majLe }) {
  if (Number.isNaN(Date.parse(majLe))) throw new Error('date_extrait_illisible')
  const instructions = [GARDE_SQL, 'begin;', 'delete from public.osm_contacts;']
  for (let i = 0; i < enregistrements.length; i += PAR_INSERTION) {
    const valeurs = enregistrements.slice(i, i + PAR_INSERTION).map((e) => {
      const ligne = ligneOsmContacts(e, majLe)
      return `(${COLONNES.map((c) => litteral(ligne[c])).join(', ')})`
    })
    instructions.push(`insert into public.osm_contacts (${COLONNES.join(', ')}) values\n${valeurs.join(',\n')}\non conflict (osm_type, osm_id) do nothing;`)
  }
  instructions.push('commit;')
  return instructions
}

/** Charge une base PGlite (ou tout objet { exec }) déjà migrée. */
export async function chargerDans(db, enregistrements, { majLe }) {
  const instructions = instructionsSql(enregistrements, { majLe })
  await db.exec(instructions[0])
  try {
    for (const instruction of instructions.slice(1)) await db.exec(instruction)
  } catch (erreur) {
    await db.exec('rollback;').catch(() => {})
    throw erreur
  }
  return enregistrements.length
}

async function dateDeLExtrait(contacts) {
  try {
    const meta = JSON.parse(await readFile(`${contacts}.meta.json`, 'utf8'))
    if (!Number.isNaN(Date.parse(meta?.construitLe))) return new Date(meta.construitLe).toISOString()
  } catch {
    // pas de notice : la date du fichier
  }
  return (await stat(contacts)).mtime.toISOString()
}

async function principal(argv) {
  if (argv.some((a) => /^postgres(ql)?:\/\//i.test(a) || a === '--url' || a === '--db-url')) {
    throw new Error('chargeur_sans_connexion_distante : écrire un fichier SQL ou charger une base PGlite locale')
  }
  const valeur = (nom) => {
    const i = argv.indexOf(nom)
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null
  }
  const contacts = resolve(valeur('--contacts') || join(DOSSIER_OSM, 'osm-contacts.jsonl'))
  const { enregistrements, illisibles } = lireContacts(await readFile(contacts, 'utf8'))
  const majLe = await dateDeLExtrait(contacts)
  if (valeur('--sql')) {
    const sortie = resolve(valeur('--sql'))
    await writeFile(sortie, `${instructionsSql(enregistrements, { majLe }).join('\n\n')}\n`, { mode: 0o600 })
    console.log(`osm: ${enregistrements.length} lignes écrites en SQL (${illisibles} écartées)`)
    return
  }
  if (valeur('--pglite')) {
    const require = createRequire(new URL('../../package.json', import.meta.url))
    const { PGlite } = require('@electric-sql/pglite')
    const db = new PGlite(resolve(valeur('--pglite')))
    try {
      const n = await chargerDans(db, enregistrements, { majLe })
      console.log(`osm: ${n} lignes chargées dans la base PGlite (${illisibles} écartées)`)
    } finally {
      await db.close()
    }
    return
  }
  throw new Error('cible_absente : --sql <fichier> ou --pglite <dossier>')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  principal(process.argv.slice(2)).catch((erreur) => {
    console.error(`osm: échec ${String(erreur?.message || erreur).slice(0, 200)}`)
    process.exitCode = 1
  })
}
