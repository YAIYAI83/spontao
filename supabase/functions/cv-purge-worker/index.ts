import { createClient } from 'npm:@supabase/supabase-js@2'
import { joursConservationCv } from '../_shared/conservation.mjs'
import { traiterPurgeCv } from '../_shared/cv-purge.mjs'
import { jsonResponse } from '../_shared/request-guards.mjs'

function requis(nom: string) {
  const valeur = Deno.env.get(nom)?.trim()
  if (!valeur) throw new Error(`missing_environment:${nom}`)
  return valeur
}

Deno.serve(async (requete) => {
  if (requete.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405)
  const fourni = requete.headers.get('x-worker-secret') || ''
  if (!fourni) return jsonResponse({ error: 'authorization_required' }, 401)

  try {
    const service = createClient(requis('SUPABASE_URL'), requis('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    // Même secret que les autres travailleurs : tiré par la base dans Vault
    // (016), jamais affiché, comparé par la base. Rien n'est lu avant lui.
    const { data: autorise, error: secretErreur } = await service.rpc('worker_secret_matches', { _candidate: fourni })
    if (secretErreur || autorise !== true) return jsonResponse({ error: 'authorization_required' }, 401)

    const jours = joursConservationCv(Deno.env.get('CV_RETENTION_DAYS'))
    if (!jours) return jsonResponse({ error: 'cv_retention_not_configured' }, 503)

    const { error: revendicationErreur } = await service.rpc('claim_dormant_cv_purge', {
      _cv_retention: `${jours} days`,
    })
    if (revendicationErreur) throw new Error('cv_purge_claim_failed')

    const { data: bail, error: bailErreur } = await service.rpc('lease_cv_purge').maybeSingle()
    if (bailErreur) throw new Error('cv_purge_lease_failed')
    if (!bail) return jsonResponse({ processed: false }, 200)

    const resultat = await traiterPurgeCv(service, bail.user_id, bail.lease_token)
    return jsonResponse({ processed: true, ...resultat }, 200)
  } catch (error) {
    console.error('cv_purge_failed', String((error as Error)?.message || 'unexpected_error'))
    return jsonResponse({ error: 'cv_purge_unavailable' }, 503)
  }
})
