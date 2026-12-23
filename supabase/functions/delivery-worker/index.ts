import { createClient } from 'npm:@supabase/supabase-js@2'
import { buildMimeMessage, sendGmailMessage } from '../_shared/gmail-message.mjs'
import { refreshGoogleAccessToken } from '../_shared/google-oauth.mjs'
import { jsonResponse } from '../_shared/request-guards.mjs'

function requiredEnvironment(name: string) {
  const value = Deno.env.get(name)?.trim()
  if (!value) throw new Error(`missing_environment:${name}`)
  return value
}

function constantTimeEqual(first: string, second: string) {
  const left = new TextEncoder().encode(first)
  const right = new TextEncoder().encode(second)
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index]
  return difference === 0
}

function attachmentType(filename: string) {
  const lower = filename.toLowerCase()
  if (lower.endsWith('.pdf')) return 'application/pdf'
  if (lower.endsWith('.doc')) return 'application/msword'
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  throw new TypeError('cv_type_invalid')
}

// Dix messages au plus par passage, et aucun nouveau après 40 secondes : un
// passage coupé en plein envoi laisserait un message dont personne ne sait s'il
// est parti. La base espace les messages d'une même personne (migration 047).
const MESSAGES_PAR_PASSAGE = 10
const DERNIER_DEPART_MS = 40_000

async function traiter(serviceClient: any, job: any) {
  try {
    const { data: refreshToken, error: tokenError } = await serviceClient
      .rpc('read_gmail_refresh_token', { _user_id: job.user_id })
    if (tokenError || !refreshToken) throw new TypeError('gmail_connection_missing')
    const accessToken = await refreshGoogleAccessToken({
      clientId: requiredEnvironment('GOOGLE_CLIENT_ID'),
      clientSecret: requiredEnvironment('GOOGLE_CLIENT_SECRET'),
      refreshToken,
    })
    const { data: cv, error: cvError } = await serviceClient.storage.from('cvs').download(job.cv_path)
    if (cvError || !cv) throw new TypeError('cv_unavailable')
    const bytes = new Uint8Array(await cv.arrayBuffer())
    const mime = buildMimeMessage({
      from: job.gmail_address,
      to: job.recipient_email,
      subject: job.subject,
      text: job.body,
      attachment: {
        bytes,
        filename: job.cv_original_name,
        mimeType: attachmentType(job.cv_original_name),
      },
    })
    const sent = await sendGmailMessage(accessToken, mime)
    const { error: completionError } = await serviceClient.rpc('complete_delivery_job', {
      _job_id: job.job_id,
      _gmail_message_id: sent.id,
    })
    if (completionError) {
      // Le message est déjà parti : ne jamais le remettre en file au risque d'un
      // doublon. L'identifiant Gmail est tracé ici parce que c'est la SEULE
      // preuve qu'il reste : `record_confirmed_send(job_id, gmail_message_id)`
      // en a besoin pour clore le travail sans deviner. Sans cette trace, le
      // travail resterait figé et la personne devrait témoigner à notre place.
      console.error(
        'delivery_completion_record_failed',
        job.job_id,
        sent.id,
        completionError.message,
        'appeler record_confirmed_send avec cet identifiant Gmail',
      )
      return { status: 'reconciliation', jobId: job.job_id, gmailMessageId: sent.id }
    }
    return { status: 'sent', jobId: job.job_id }
  } catch (error) {
    const retryable = error?.retryable === true
    console.error('delivery_job_failed', job.job_id, String(error?.message || 'unexpected'))
    const { error: failureError } = await serviceClient.rpc('fail_delivery_job', {
      _job_id: job.job_id,
      _error_code: retryable ? 'temporary_delivery_failure' : 'delivery_failure',
      _retryable: retryable,
    })
    if (failureError) console.error('delivery_failure_record_failed', failureError.message)
    return { status: retryable ? 'retry_scheduled' : 'failed', jobId: job.job_id }
  }
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405)
  const supplied = request.headers.get('x-worker-secret') || ''
  // Un appel sans secret s'arrête ici, sans toucher la base.
  if (!supplied) return jsonResponse({ error: 'authorization_required' }, 401)

  const serviceClient = createClient(
    requiredEnvironment('SUPABASE_URL'),
    requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { persistSession: false, autoRefreshToken: false } },
  )

  // Le secret vit dans Vault (migration 016), tiré par la base et jamais
  // affiché. WORKER_SECRET, s'il est posé, reste accepté pour un appel manuel.
  const secretEnvironnement = Deno.env.get('WORKER_SECRET')?.trim() || ''
  let autorise = Boolean(secretEnvironnement) && constantTimeEqual(supplied, secretEnvironnement)
  if (!autorise) {
    const { data, error } = await serviceClient.rpc('worker_secret_matches', { _candidate: supplied })
    autorise = !error && data === true
  }
  if (!autorise) return jsonResponse({ error: 'authorization_required' }, 401)
  const debut = Date.now()
  const traites = []
  while (traites.length < MESSAGES_PAR_PASSAGE && Date.now() - debut < DERNIER_DEPART_MS) {
    const { data: job, error: claimError } = await serviceClient.rpc('claim_delivery_job').maybeSingle()
    if (claimError) {
      console.error('delivery_claim_failed', claimError.message)
      return jsonResponse({ error: 'worker_unavailable', processed: traites.length }, 500)
    }
    if (!job) break
    const resultat = await traiter(serviceClient, job)
    // Gmail a confirmé mais la base n'a pas pu l'écrire : ne rien envoyer
    // d'autre tant que l'écriture échoue.
    if (resultat.status === 'reconciliation') {
      return jsonResponse({ error: 'delivery_reconciliation_required', ...resultat }, 500)
    }
    traites.push(resultat)
  }
  return jsonResponse({ processed: traites.length, results: traites }, 200)
})
