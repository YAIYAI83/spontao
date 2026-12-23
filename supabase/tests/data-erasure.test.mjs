import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Ces tests lisent la migration elle-même. Ils ne remplacent pas une exécution
// sur Postgres — le comportement SQL ne se prouve que sur une vraie base, et le
// projet Supabase manque encore. Ce qu'ils pinnent, en revanche, se perd
// silencieusement à la première réécriture distraite : l'ordre Vault-avant-
// compte, le nettoyage du stockage, la non-fuite du jeton dans l'export, et les
// droits d'exécution. Un défaut sur l'un de ces quatre points ne se voit ni à la
// compilation ni à l'écran.
// Toutes les migrations, et non la seule 202609200005 : `delete_my_account` et
// `purge_dormant_cvs` y sont redéfinies plus loin. Lire un seul fichier
// reviendrait à épingler une version qui n'est plus celle qui tourne — la garde
// passerait au vert en surveillant du code mort.
const dossier = fileURLToPath(new URL('../migrations/', import.meta.url))
const migration = readdirSync(dossier)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(dossier + f, 'utf8'))
  .join('\n')

const corpsDeLaFonction = (nom) => {
  const debut = migration.lastIndexOf(`create or replace function public.${nom}(`)
  assert.notEqual(debut, -1, `fonction ${nom} absente de la migration`)
  const fin = migration.indexOf('\n$$;', debut)
  assert.notEqual(fin, -1, `fin de la fonction ${nom} introuvable`)
  return migration.slice(debut, fin)
}

test('les cinq fonctions existent et sont toutes verrouillées', () => {
  for (const nom of [
    'export_my_data',
    'delete_my_account',
    'purge_expired_oauth_states',
    'scrub_delivery_errors',
    'purge_dormant_cvs',
  ]) {
    const corps = corpsDeLaFonction(nom)
    assert.match(corps, /security definer/, `${nom} doit être security definer`)
    assert.match(corps, /set search_path = public/, `${nom} doit figer son search_path`)
  }
})

test('la suppression oublie Vault AVANT de supprimer le compte', () => {
  const corps = corpsDeLaFonction('delete_my_account')
  const oubli = corps.indexOf('forget_gmail_connection')
  const suppression = corps.indexOf('delete from auth.users')
  assert.notEqual(oubli, -1, 'la connexion Gmail doit être oubliée explicitement')
  assert.notEqual(suppression, -1, 'le compte doit être supprimé')
  assert.ok(
    oubli < suppression,
    'inversé, la ligne gmail_connections cascade et le jeton de rafraîchissement reste dans Vault sans aucun moyen de le retrouver',
  )
})

test('la suppression exige que Storage ait déjà effacé les CV physiques', () => {
  const corps = corpsDeLaFonction('delete_my_account')
  assert.doesNotMatch(corps, /delete from storage\.objects/)
  assert.match(corps, /bucket_id = 'cvs'/)
  assert.match(corps, /\(storage\.foldername\(name\)\)\[1\] = uid::text/)
  assert.match(corps, /cv_files_remain/)
  const liste = corpsDeLaFonction('list_my_cv_paths')
  assert.match(liste, /\(storage\.foldername\(name\)\)\[1\] = uid::text/)
  const page = readFileSync(fileURLToPath(new URL('../../site/src/pages/app/donnees.astro', import.meta.url)), 'utf8')
  assert.match(page, /client\.storage\.from\('cvs'\)\.remove\(lot\)/)
  assert.ok(page.indexOf("client.storage.from('cvs').remove(lot)") < page.indexOf("client.rpc('delete_my_account')"))
})

test('la suppression refuse de passer sous un envoi en cours', () => {
  const corps = corpsDeLaFonction('delete_my_account')
  assert.match(corps, /check_my_account_deletion/)
  const controle = corpsDeLaFonction('check_my_account_deletion')
  assert.match(controle, /status in \('queued', 'sending'\)/)
  assert.match(controle, /raise exception/)
  assert.match(corps, /pg_advisory_xact_lock/, 'opération non rejouable à moitié : elle doit être sérialisée')
})

test('export et suppression ne lisent que le compte connecté', () => {
  for (const nom of ['export_my_data', 'delete_my_account']) {
    const corps = corpsDeLaFonction(nom)
    assert.match(corps, /uid uuid := auth\.uid\(\)/, `${nom} doit partir de auth.uid()`)
    assert.match(corps, /if uid is null then/, `${nom} doit refuser un appel anonyme`)
  }
})

test('l’export ne laisse sortir ni le jeton Gmail ni la clé qui y mène', () => {
  const corps = corpsDeLaFonction('export_my_data')
  assert.match(
    corps,
    /- 'refresh_token_secret_id'/,
    'l’identifiant du secret Vault doit être retiré de l’export',
  )
  assert.doesNotMatch(corps, /vault/i, 'aucune lecture de Vault dans un export')
  assert.doesNotMatch(
    corps,
    /read_gmail_refresh_token/,
    'un export se retrouve dans un téléchargement : le jeton n’y entre jamais',
  )
})

test('l’export couvre chaque table personnelle du schéma', () => {
  const corps = corpsDeLaFonction('export_my_data')
  // Les tables porteuses de données personnelles. public.companies en est
  // absente à dessein : ce sont des données publiques DINUM, partagées entre
  // comptes, et elles sortent malgré tout via la clé « entreprises » avec leur
  // source.
  for (const table of [
    'candidate_profiles',
    'searches',
    'search_companies',
    'contacts',
    'applications',
    'send_batches',
    'batch_items',
    'pack_entitlements',
    'delivery_jobs',
    'gmail_connections',
  ]) {
    assert.match(corps, new RegExp(`public\\.${table}\\b`), `l’export oublie ${table}`)
  }
  assert.match(corps, /storage\.objects/, 'l’export doit lister les fichiers CV déposés')
})

test('aucune durée de conservation n’est inventée dans la base', () => {
  for (const nom of ['scrub_delivery_errors', 'purge_dormant_cvs']) {
    const corps = corpsDeLaFonction(nom)
    assert.match(corps, /interval\)/, `${nom} doit recevoir la durée en paramètre`)
    assert.doesNotMatch(
      corps,
      /interval\s+default/,
      `${nom} ne doit pas porter de durée par défaut : c’est une décision produit`,
    )
    assert.match(corps, /is null then\s*\n\s*raise exception/, `${nom} doit refuser une durée absente`)
  }
})

test('la purge SQL des CV est désactivée tant que son exécution par Storage API manque', () => {
  const corps = corpsDeLaFonction('purge_dormant_cvs')
  assert.match(corps, /storage_api_required/)
  assert.doesNotMatch(corps, /delete from storage\.objects/)
})

test('les droits séparent ce qui appartient à la personne et ce qui relève de l’exploitation', () => {
  const droits = migration.slice(migration.indexOf('-- Droits.'))

  for (const nom of [
    'export_my_data()',
    'delete_my_account()',
    'purge_expired_oauth_states()',
    'scrub_delivery_errors(interval)',
    'purge_dormant_cvs(interval)',
  ]) {
    assert.match(
      droits,
      new RegExp(`revoke all on function public\\.${nom.replace(/[()]/g, '\\$&')} from public`),
      `${nom} doit être révoquée de public avant tout octroi`,
    )
  }

  assert.match(droits, /grant execute on function public\.export_my_data\(\) to authenticated/)
  assert.match(droits, /grant execute on function public\.delete_my_account\(\) to authenticated/)

  // Les purges ne sont jamais à portée du navigateur.
  for (const purge of ['purge_expired_oauth_states\\(\\)', 'purge_dormant_cvs\\(interval\\)']) {
    assert.match(droits, new RegExp(`grant execute on function public\\.${purge} to service_role`))
    assert.doesNotMatch(
      droits,
      new RegExp(`grant execute on function public\\.${purge} to authenticated`),
      'une purge exécutable depuis le navigateur est une suppression de masse à portée de clic',
    )
  }
})
