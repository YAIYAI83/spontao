import { createClient } from 'npm:@supabase/supabase-js@2'
import { composeApplicationDraft, moisLisible, nomPourLettre } from '../_shared/application-draft.mjs'
import { jsonResponse } from '../_shared/request-guards.mjs'

// Le matin du mode automatique. Appelée chaque heure par pg_cron (migration
// 017) avec le secret du travailleur : entre 7 h et 18 h, heure de Paris, elle
// écrit les lettres des entreprises gardées dont l'adresse est envoyable, puis
// demande à la base de préparer le lot du soir. Elle n'envoie rien : le départ
// reste l'affaire de release_auto_batches, à 18 h, par engager_lot.
//
// Toujours la lettre modèle, jamais la rédaction par IA (redaction-ia.mjs),
// même drapeau REDACTION_IA allumé : ces lettres partent à 18 h sans que la
// personne les ait relues une à une. Le filtre de la phrase écrite par l'IA
// écarte ce qu'il sait reconnaître, il ne prouve pas qu'une phrase est vraie ;
// seule une relecture humaine le peut, dans le brouillon de prepare-application.

const LETTRES_PAR_PASSAGE = 10

function requiredEnvironment(name: string) {
  const value = Deno.env.get(name)?.trim()
  if (!value) throw new Error(`missing_environment:${name}`)
  return value
}

// deno-lint-ignore no-explicit-any
function enListe(valeur: any): any[] {
  return Array.isArray(valeur) ? valeur : valeur ? [valeur] : []
}

function heureDeParis() {
  return Number(new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', hour12: false, timeZone: 'Europe/Paris' }).format(new Date()))
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405)
  const supplied = request.headers.get('x-worker-secret') || ''
  if (!supplied) return jsonResponse({ error: 'authorization_required' }, 401)

  const serviceClient = createClient(
    requiredEnvironment('SUPABASE_URL'),
    requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { persistSession: false, autoRefreshToken: false } },
  )
  const { data: autorise, error: secretError } = await serviceClient.rpc('worker_secret_matches', { _candidate: supplied })
  if (secretError || autorise !== true) return jsonResponse({ error: 'authorization_required' }, 401)

  const heure = heureDeParis()
  if (heure < 7 || heure >= 18) return jsonResponse({ hors_heures: true }, 200)

  const { data: reglages, error: reglagesError } = await serviceClient
    .from('auto_send_settings').select('user_id').eq('actif', true)
  if (reglagesError) return jsonResponse({ error: 'settings_unavailable' }, 500)

  let lettres = 0
  let refusees = 0
  for (const { user_id: userId } of reglages || []) {
    const { data: liens, error } = await serviceClient
      .from('search_companies')
      .select('id,nom_usage,companies(name),contacts(id,person_name,verification_status),applications(id),searches!inner(user_id,candidate_profiles(first_name,target_role,contract,profile_summary,available_from,skills))')
      .eq('searches.user_id', userId)
      .eq('decision', 'kept')
      .limit(200)
    if (error) {
      console.error('auto-prepare lecture', userId, error.message)
      continue
    }

    let ecrites = 0
    for (const lien of liens || []) {
      if (ecrites >= LETTRES_PAR_PASSAGE) break
      if (enListe(lien.applications).length) continue
      const contact = enListe(lien.contacts).find((ligne) => ['verified', 'published'].includes(ligne.verification_status))
      if (!contact) continue
      const societe = enListe(lien.companies)[0]
      const profil = enListe(enListe(lien.searches)[0]?.candidate_profiles)[0]
      try {
        const brouillon = composeApplicationDraft({
          candidate: {
            firstName: profil?.first_name,
            targetRole: profil?.target_role,
            contract: profil?.contract,
            profileSentence: profil?.profile_summary,
            availableFrom: moisLisible(profil?.available_from),
            skills: profil?.skills,
          },
          company: { name: nomPourLettre(lien.nom_usage, societe?.name) },
          contact: { name: contact.person_name },
        })
        const { error: saveError } = await serviceClient.from('applications').upsert({
          user_id: userId,
          search_company_id: lien.id,
          contact_id: contact.id,
          subject: brouillon.subject,
          body: brouillon.body,
          status: 'draft',
        }, { onConflict: 'search_company_id', ignoreDuplicates: true })
        if (saveError) throw saveError
        ecrites += 1
      } catch (erreur) {
        // Un profil trop pauvre ne s'invente pas : la lettre attend.
        refusees += 1
        console.error('auto-prepare lettre', lien.id, String((erreur as Error)?.message || erreur).slice(0, 120))
      }
    }
    lettres += ecrites
  }

  const { data: lots, error: lotsError } = await serviceClient.rpc('prepare_auto_batches')
  if (lotsError) {
    console.error('auto-prepare lots', lotsError.message)
    return jsonResponse({ error: 'batches_unavailable' }, 500)
  }
  return jsonResponse({ lettres, refusees, lots }, 200)
})
