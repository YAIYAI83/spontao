import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Ce que ces tests protègent : une recherche coupée net restait « running »
// pour toujours, et plus rien ne pouvait la relancer. Ils protègent aussi le
// piège inverse, qu'il aurait été facile d'introduire en réparant : écraser le
// statut d'une recherche saine parce qu'un appel de trop s'est fait refuser.
const dossier = fileURLToPath(new URL('../migrations/', import.meta.url))
const sql = readdirSync(dossier)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(dossier + f, 'utf8'))
  .join('\n')

const fonction = (() => {
  const debut = sql.lastIndexOf('create or replace function public.begin_search_run(')
  assert.notEqual(debut, -1, 'begin_search_run absente des migrations')
  return sql.slice(debut, sql.indexOf('\n$$;', debut))
})()

const edge = readFileSync(
  fileURLToPath(new URL('../functions/search-companies/index.ts', import.meta.url)),
  'utf8',
)
const gardes = readFileSync(
  fileURLToPath(new URL('../functions/_shared/request-guards.mjs', import.meta.url)),
  'utf8',
)

test('l’ouverture d’une exécution est cloisonnée et verrouillée', () => {
  assert.match(fonction, /requesting_user uuid := auth\.uid\(\)/)
  assert.match(fonction, /if requesting_user is null then raise exception 'authentication_required'/)
  assert.match(
    fonction,
    /where id = _search_id and user_id = requesting_user\s*\n\s*for update/,
    'la décision et la bascule doivent tenir sous un même verrou de ligne',
  )
})

test('le délai d’abandon est obligatoire et planchérisé', () => {
  assert.match(fonction, /_stale_after interval/)
  assert.doesNotMatch(
    fonction.slice(0, fonction.indexOf('as $$')),
    /_stale_after interval\s+default/,
    'aucune valeur par défaut : la durée reste explicite à l’appel',
  )
  assert.match(
    fonction,
    /if _stale_after is null or _stale_after < interval '5 minutes' then\s*\n\s*raise exception 'stale_delay_too_short'/,
  )
})

test('une recherche aboutie ou archivée ne se relance jamais', () => {
  assert.match(
    fonction,
    /if ligne\.status in \('ready', 'archived'\) then\s*\n\s*raise exception 'search_not_restartable'/,
    'la relance efface search_companies, donc les contacts vérifiés et les brouillons',
  )
})

test('une recherche qui tourne vraiment est protégée, une recherche abandonnée non', () => {
  assert.match(
    fonction,
    /if ligne\.status = 'running'\s*\n\s*and ligne\.started_at is not null\s*\n\s*and ligne\.started_at > now\(\) - _stale_after then\s*\n\s*raise exception 'search_already_running'/,
    'le refus doit porter sur la fraîcheur de started_at, pas sur le statut seul',
  )
})

test('un started_at absent reste récupérable', () => {
  // Bloquer sur cet état incohérent recréerait exactement le cul-de-sac qu'on
  // répare, une case plus loin.
  assert.match(
    fonction,
    /ligne\.started_at is not null/,
    'started_at nul doit rendre la recherche relançable, pas la geler',
  )
})

test('la relance repart d’un état propre', () => {
  for (const champ of ["status = 'running'", 'started_at = now()', 'completed_at = null', 'failure_reason = null']) {
    assert.ok(fonction.includes(champ), `la relance doit réinitialiser ${champ}`)
  }
})

test('l’ouverture est ouverte au candidat et révoquée de public', () => {
  const droits = sql.slice(sql.indexOf('revoke all on function public.begin_search_run'))
  assert.match(droits, /revoke all on function public\.begin_search_run\(uuid, interval\) from public/)
  assert.match(droits, /grant execute on function public\.begin_search_run\(uuid, interval\) to authenticated/)
  assert.doesNotMatch(
    droits,
    /grant execute on function public\.begin_search_run\(uuid, interval\) to (anon|service_role)/,
  )
})

test('la fonction serveur ne décide plus de la relance en TypeScript', () => {
  assert.doesNotMatch(
    edge,
    /\['draft', 'failed'\]\.includes\(search\.status\)/,
    'la règle vit dans la base, sous verrou : deux appels simultanés passaient tous deux ce test',
  )
  assert.match(edge, /rpc\('begin_search_run'/)
  assert.match(edge, /_stale_after: '10 minutes'/)
})

test('un refus de relance n’écrase jamais le statut d’une recherche saine', () => {
  // Défaut préexistant, corrigé ici : le bloc catch marquait `failed` dès que la
  // recherche appartenait à la personne — donc même quand l'échec était le refus
  // de relance. Une recherche aboutie pouvait ainsi être marquée en échec, et la
  // relance suivante effaçait ses entreprises, ses contacts et ses brouillons.
  assert.doesNotMatch(edge, /ownedSearch/, 'le drapeau d’appartenance ne doit plus commander le catch')
  assert.match(
    edge,
    /if \(serviceClient && searchId && authenticatedUserId && runStarted\) \{/,
    'seul un appel ayant réellement ouvert l’exécution peut la marquer en échec',
  )
  const ouverture = edge.indexOf('runStarted = true')
  const appel = edge.indexOf("rpc('begin_search_run'")
  assert.ok(ouverture > appel, 'runStarted doit être posé APRÈS le succès de l’ouverture, jamais avant')
})

test('les refus de relance parviennent lisibles au navigateur', () => {
  for (const code of ['search_already_running', 'stale_delay_too_short', 'authentication_required']) {
    assert.ok(
      gardes.includes(`'${code}'`),
      `${code} doit être connu de publicError, sinon il arrive en « invalid_request »`,
    )
  }
})
