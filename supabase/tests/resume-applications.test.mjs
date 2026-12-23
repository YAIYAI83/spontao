import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Ce que ces tests protègent : la reprise ne doit jamais devenir une seconde
// porte d'envoi, ni rendre un envoi possible sur un crédit déjà consommé. Les
// deux défauts seraient invisibles à la compilation.
const dossier = fileURLToPath(new URL('../migrations/', import.meta.url))
const toutes = readdirSync(dossier)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(dossier + f, 'utf8'))
  .join('\n')

const corps = (() => {
  const debut = toutes.indexOf('create or replace function public.resume_applications(')
  assert.notEqual(debut, -1, 'resume_applications absente des migrations')
  const fin = toutes.indexOf('\n$$;', debut)
  assert.notEqual(fin, -1)
  return toutes.slice(debut, fin)
})()

test('la reprise exige un compte et une taille de lot bornée', () => {
  assert.match(corps, /requesting_user uuid := auth\.uid\(\)/)
  assert.match(corps, /if requesting_user is null then raise exception 'authentication_required'/)
  assert.match(corps, /requested_count < 1 or requested_count > 10/)
})

test('la reprise n’accepte que ses deux états de départ', () => {
  assert.match(
    corps,
    /a\.status in \('cancelled', 'failed'\)/,
    'seules une candidature annulée ou définitivement échouée se reprennent',
  )
  assert.match(
    corps,
    /job\.status in \('cancelled', 'failed'\)/,
    'une tâche encore en file ou en cours d’envoi ne se reprend pas',
  )
  assert.doesNotMatch(
    corps,
    /'sent'/,
    'une candidature déjà envoyée ne se reprend jamais : le message est parti',
  )
})

test('la reprise refuse tant que le crédit n’a pas été rendu', () => {
  assert.match(
    corps,
    /job\.credit_refunded_at is not null/,
    'sans cette condition, la reprise offrirait un second envoi sur un crédit déjà consommé',
  )
})

test('la reprise vérifie l’appartenance et compte avant d’agir', () => {
  assert.match(corps, /a\.user_id = requesting_user/)
  assert.match(
    corps,
    /if eligible_count <> requested_count then\s*\n\s*raise exception 'applications_not_resumable'/,
    'un seul élément non éligible doit faire échouer tout le lot, pas en reprendre une partie en silence',
  )
  assert.match(corps, /for update/, 'les lignes doivent être verrouillées avant décision')
})

test('la reprise libère les deux contraintes d’unicité qui bloquaient', () => {
  const batch = corps.indexOf('delete from public.batch_items')
  const jobs = corps.indexOf('delete from public.delivery_jobs')
  const miseAJour = corps.indexOf('update public.applications')
  assert.notEqual(batch, -1, 'batch_items.application_id est unique : la ligne doit partir')
  assert.notEqual(jobs, -1, 'delivery_jobs.application_id est unique : la tâche doit partir')
  assert.ok(batch < miseAJour && jobs < miseAJour, 'libérer les contraintes avant de rouvrir le brouillon')
})

test('la reprise remet un brouillon propre, sans trace d’envoi', () => {
  for (const champ of ['approved_at = null', 'sent_at = null', 'gmail_message_id = null', 'last_error = null']) {
    assert.ok(corps.includes(champ), `la reprise doit effacer ${champ}`)
  }
  assert.match(corps, /set status = 'draft'/)
})

test('la reprise n’approuve rien et ne touche pas aux crédits', () => {
  assert.doesNotMatch(
    corps,
    /insert into public\.send_batches/,
    'une seule fonction crée un lot, et c’est approve_send_batch',
  )
  assert.doesNotMatch(
    corps,
    /credits_used/,
    'la reprise ne recompte aucun crédit : le remboursement a déjà eu lieu',
  )
  assert.doesNotMatch(corps, /status = 'queued'/, 'la reprise ne met rien en file')
})

test('la reprise est ouverte au candidat et révoquée de public', () => {
  const droits = toutes.slice(toutes.indexOf('comment on function public.resume_applications'))
  assert.match(droits, /revoke all on function public\.resume_applications\(uuid\[\]\) from public/)
  assert.match(droits, /grant execute on function public\.resume_applications\(uuid\[\]\) to authenticated/)
  assert.doesNotMatch(
    droits,
    /grant execute on function public\.resume_applications\(uuid\[\]\) to (anon|service_role)/,
  )
})

test('le cul-de-sac d’origine est bien celui qu’on répare', () => {
  // Si approve_send_batch cessait d'exiger « draft », cette fonction perdrait sa
  // raison d'être — et ce test le dirait, au lieu de laisser deux chemins
  // concurrents s'installer.
  const approbation = toutes.slice(
    toutes.indexOf('create or replace function public.approve_send_batch('),
  )
  assert.match(
    approbation.slice(0, approbation.indexOf('\n$$;')),
    /a\.status = 'draft'/,
    'approve_send_batch n’exige plus draft : revoir si resume_applications sert encore',
  )
  const interruption = toutes.slice(
    toutes.indexOf('create or replace function public.interrupt_send_batch('),
  )
  assert.match(
    interruption.slice(0, interruption.indexOf('\n$$;')),
    /set status = 'cancelled'/,
    'l’interruption n’annule plus les candidatures : revoir les états repris',
  )
})
