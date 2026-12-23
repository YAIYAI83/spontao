import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Ce que ces tests protègent : un travail d'envoi resté figé ne doit jamais
// repartir tout seul. Le pire défaut possible ici n'est pas un blocage, c'est
// une candidature envoyée deux fois à la même entreprise — invisible en base,
// visible par le recruteur.
const dossier = fileURLToPath(new URL('../migrations/', import.meta.url))
const fichiers = readdirSync(dossier).filter((f) => f.endsWith('.sql')).sort()
const toutes = fichiers.map((f) => readFileSync(dossier + f, 'utf8')).join('\n')

// La DERNIÈRE définition compte : une fonction peut être remplacée par une
// migration ultérieure, et c'est le cas de delete_my_account.
function corpsDe(nom) {
  const marqueur = `create or replace function public.${nom}(`
  const debut = toutes.lastIndexOf(marqueur)
  assert.notEqual(debut, -1, `${nom} absente des migrations`)
  const fin = toutes.indexOf('\n$$;', debut)
  assert.notEqual(fin, -1, `${nom} : corps non terminé`)
  return toutes.slice(debut, fin)
}

const confirme = corpsDe('record_confirmed_send')
const resolution = corpsDe('resolve_uncertain_send')
const suppression = corpsDe('delete_my_account')

test('aucune fonction ne renvoie un travail figé dans la file', () => {
  // Le seul retour légitime de `sending` vers `queued` est la reprise décidée
  // par le worker lui-même quand Gmail a répondu 429 ou 5xx : il sait alors que
  // le message n'est pas parti. Tout autre chemin serait un doublon possible.
  const echec = corpsDe('fail_delivery_job')
  assert.match(
    echec,
    /if _retryable and job_row\.attempt_count < 5/,
    'la remise en file doit rester conditionnée au signalement du worker',
  )
  for (const [nom, corps] of [
    ['record_confirmed_send', confirme],
    ['resolve_uncertain_send', resolution],
  ]) {
    assert.doesNotMatch(
      corps,
      /status = 'queued'/,
      `${nom} ne doit jamais remettre un travail en file : ce serait un envoi en double`,
    )
  }
})

test('la preuve serveur exige un identifiant Gmail réel', () => {
  assert.match(
    confirme,
    /if _gmail_message_id is null or char_length\(btrim\(_gmail_message_id\)\) < 1 then\s*\n\s*raise exception 'gmail_message_id_required'/,
    'sans identifiant, ce n’est pas une preuve mais une supposition',
  )
  assert.match(confirme, /and status = 'sending' for update/)
  assert.match(confirme, /reconciliation = 'operator_confirmed'/)
})

test('la preuve serveur date l’envoi de la tentative, pas de sa découverte', () => {
  assert.match(
    confirme,
    /sent_at = coalesce\(job_row\.locked_at, now\(\)\)/,
    'now() daterait l’envoi du jour où quelqu’un a lu les traces du worker',
  )
})

test('la preuve serveur ne rembourse rien', () => {
  assert.doesNotMatch(
    confirme,
    /credits_used/,
    'le message est parti : le crédit a servi',
  )
})

test('le témoignage du candidat est cloisonné à son compte', () => {
  assert.match(resolution, /requesting_user uuid := auth\.uid\(\)/)
  assert.match(resolution, /if requesting_user is null then raise exception 'authentication_required'/)
  assert.match(
    resolution,
    /and user_id = requesting_user/,
    'sans ce filtre, n’importe quel compte trancherait l’envoi d’un autre',
  )
  assert.match(resolution, /for update/)
})

test('le délai de blocage est obligatoire et planchérisé', () => {
  assert.match(
    resolution,
    /_stuck_for interval/,
    'la durée est un paramètre, pas une valeur cachée dans le corps',
  )
  assert.doesNotMatch(
    resolution.slice(0, resolution.indexOf('as $$')),
    /_stuck_for interval\s+default/,
    'aucune valeur par défaut : la décision reste explicite à l’appel',
  )
  assert.match(
    resolution,
    /if _stuck_for is null or _stuck_for < interval '15 minutes' then\s*\n\s*raise exception 'stuck_delay_too_short'/,
    'sans plancher, on trancherait le sort d’un travail qu’un worker mène à bien',
  )
  assert.match(
    resolution,
    /if job_row\.locked_at is null or job_row\.locked_at > now\(\) - _stuck_for then\s*\n\s*raise exception 'delivery_job_still_recent'/,
    'le délai doit être réellement vérifié contre locked_at, pas seulement validé',
  )
})

test('une réponse vide n’est pas une réponse', () => {
  assert.match(
    resolution,
    /if _found_in_sent is null then raise exception 'resolution_required'/,
    'en plpgsql, « if null then … else … » prend la branche else en silence',
  )
})

test('un envoi déclaré retrouvé n’invente aucun accusé Gmail', () => {
  const retrouve = resolution.slice(
    resolution.indexOf('if _found_in_sent then'),
    resolution.indexOf('  else'),
  )
  assert.ok(retrouve.length > 0, 'branche « retrouvé » introuvable')
  assert.doesNotMatch(
    retrouve,
    /gmail_message_id\s*=/,
    'aucun identifiant reçu : ne rien écrire plutôt qu’écrire un faux',
  )
  assert.doesNotMatch(retrouve, /credits_used/, 'le message est parti : aucun remboursement')
  assert.match(retrouve, /reconciliation = 'candidate_found'/)
})

test('un envoi déclaré introuvable rend le crédit et reste reprenable', () => {
  const introuvable = resolution.slice(resolution.indexOf('  else'))
  assert.match(introuvable, /status = 'failed'/)
  assert.match(
    introuvable,
    /credit_refunded_at = coalesce\(credit_refunded_at, now\(\)\)/,
    'resume_applications exige credit_refunded_at : sans lui la candidature resterait morte',
  )
  assert.match(
    introuvable,
    /if job_row\.credit_refunded_at is null and current_batch\.pack_entitlement_id is not null then/,
    'le remboursement doit être protégé contre le double comptage',
  )
  assert.match(introuvable, /set credits_used = greatest\(0, credits_used - 1\)/)
})

test('la reprise d’un envoi introuvable garde sa marque d’avertissement', () => {
  assert.match(
    resolution,
    /uncertain_send_at = now\(\)/,
    'sans cette marque, un renvoi se ferait sans savoir que l’entreprise a peut-être déjà reçu le message',
  )
  const reprise = corpsDe('resume_applications')
  assert.doesNotMatch(
    reprise,
    /uncertain_send_at/,
    'la reprise ne doit pas effacer la marque : c’est au moment de réapprouver qu’elle sert',
  )
})

test('les deux issues débloquent la conclusion du lot', () => {
  // Un seul travail figé empêchait tout le lot de passer à `completed`.
  for (const [nom, corps] of [
    ['record_confirmed_send', confirme],
    ['resolve_uncertain_send', resolution],
  ]) {
    assert.match(
      corps,
      /job\.status in \('queued', 'sending'\)/,
      `${nom} doit reprendre le décompte des travaux restants`,
    )
    assert.match(
      corps,
      /update public\.send_batches set status = 'completed'/,
      `${nom} doit pouvoir conclure le lot`,
    )
    assert.match(
      corps,
      /and status <> 'interrupted'/,
      `${nom} ne doit pas ressusciter un lot interrompu`,
    )
  }
})

test('l’origine d’une résolution est contrainte à trois valeurs', () => {
  assert.match(
    toutes,
    /add constraint delivery_jobs_reconciliation_known check \(\s*\n\s*reconciliation is null or reconciliation in \(/,
    'un texte libre laisserait s’installer une quatrième origine non prévue',
  )
  for (const valeur of ['operator_confirmed', 'candidate_found', 'candidate_not_found']) {
    assert.ok(toutes.includes(`'${valeur}'`), `valeur de réconciliation manquante : ${valeur}`)
  }
})

test('la suppression de compte ne conseille plus une manœuvre inopérante', () => {
  // L'ancien message disait d'interrompre le lot. Interrompre n'annule que les
  // travaux `queued` : pour un travail figé, la personne refaisait le geste et
  // se voyait opposer le même refus. Le droit à l'effacement était bloqué.
  const controle = corpsDe('check_my_account_deletion')
  assert.match(suppression, /check_my_account_deletion/)
  assert.match(
    controle,
    /status = 'sending'\s*\n\s*and locked_at < now\(\) - interval '15 minutes'/,
    'la suppression doit distinguer l’envoi en vol de l’envoi figé',
  )
  assert.match(
    controle,
    /Mes données[\s\S]*?55006/,
    'le refus doit nommer la sortie réelle, pas une manœuvre sans effet',
  )
  assert.match(
    controle,
    /status in \('queued', 'sending'\)[\s\S]*?attendre sa fin ou interrompre le lot/,
    'un envoi réellement en vol garde son conseil d’attente',
  )
})

test('la suppression garde son contrat de retour et ses garanties', () => {
  // La réécriture de cette fonction ne doit rien perdre de ce que la page lit.
  for (const attendu of [
    "'compte_supprime', true",
    "'connexion_gmail_oubliee', gmail_oublie",
    "'supprime_le', now()",
  ]) {
    assert.ok(suppression.includes(attendu), `clé de retour perdue : ${attendu}`)
  }
  assert.match(
    suppression,
    /cv_files_remain[\s\S]*?perform public\.forget_gmail_connection\(uid\)[\s\S]*?delete from auth\.users/,
    'les fichiers physiques doivent être absents avant l’oubli Vault et du compte',
  )
  assert.match(
    suppression.slice(0, suppression.indexOf('as $$')),
    /set search_path = public\s*$/m,
    'ne pas élargir le search_path d’une fonction security definer en la réécrivant',
  )
})

test('la purge SQL ne peut pas annoncer à tort l’effacement physique du CV', () => {
  const purge = corpsDe('purge_dormant_cvs')
  assert.match(purge, /storage_api_required/)
  assert.doesNotMatch(purge, /delete from storage\.objects/)
  assert.match(purge, /if _cv_retention is null then/, 'aucune durée ne doit être inventée')
})

test('le worker trace l’identifiant Gmail quand il ne peut plus l’inscrire', () => {
  // C'est la seule preuve qui subsiste dans ce cas précis. Sans elle,
  // record_confirmed_send n'a rien à inscrire et la personne devrait témoigner
  // à la place d'un envoi que Gmail avait pourtant confirmé.
  const worker = readFileSync(
    fileURLToPath(new URL('../functions/delivery-worker/index.ts', import.meta.url)),
    'utf8',
  )
  const bloc = worker.slice(worker.indexOf('if (completionError)'))
  const fin = bloc.indexOf('\n    }')
  const echecEcriture = bloc.slice(0, fin === -1 ? undefined : fin)
  assert.match(
    echecEcriture,
    /console\.error\([\s\S]*?sent\.id/,
    'l’identifiant Gmail doit être tracé, sinon la réconciliation est impossible',
  )
  assert.match(
    echecEcriture,
    /gmailMessageId: sent\.id/,
    'la réponse doit porter l’identifiant pour l’appelant du worker',
  )
  assert.doesNotMatch(
    echecEcriture,
    /fail_delivery_job/,
    'un message déjà parti ne doit jamais repasser par l’échec : il serait remis en file',
  )
})

test('les deux portes sont fermées au navigateur sauf celle du candidat', () => {
  const droits = toutes.slice(toutes.indexOf('revoke all on function public.record_confirmed_send'))
  assert.match(droits, /revoke all on function public\.record_confirmed_send\(uuid, text\) from public/)
  assert.match(
    droits,
    /revoke all on function public\.resolve_uncertain_send\(uuid, boolean, interval\) from public/,
  )
  assert.match(
    droits,
    /grant execute on function public\.record_confirmed_send\(uuid, text\) to service_role/,
  )
  assert.doesNotMatch(
    droits,
    /grant execute on function public\.record_confirmed_send\(uuid, text\) to (anon|authenticated)/,
    'inscrire un envoi prouvé demande les traces du worker : cela n’appartient pas au navigateur',
  )
  assert.match(
    droits,
    /grant execute on function public\.resolve_uncertain_send\(uuid, boolean, interval\) to authenticated/,
  )
})
