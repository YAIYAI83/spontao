import { createClient } from 'npm:@supabase/supabase-js@2'
import { resolveCityOrigin } from '../_shared/geography.mjs'
import { criteresOffres, lireOffres, offresPourProfil, urlRecherche } from '../_shared/offres-publiees.mjs'
import {
  corsHeaders,
  jsonResponse,
  publicError,
  readBearerToken,
  readJsonBody,
  requireUuid,
} from '../_shared/request-guards.mjs'

// Les offres publiées pour une recherche du compte connecté. Gratuites : aucun
// droit n'est lu ni décompté. Sans clé LBA_API_KEY, la source est fermée et la
// réponse le dit ; aucune offre n'est inventée ni montrée.
function requis(nom: string) {
  const valeur = Deno.env.get(nom)?.trim()
  if (!valeur) throw new Error(`missing_environment:${nom}`)
  return valeur
}

Deno.serve(async (request) => {
  const cors = corsHeaders(request.headers.get('origin'), Deno.env.get('ALLOWED_ORIGINS') || '')
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405, cors)

  try {
    const supabaseUrl = requis('SUPABASE_URL')
    const token = readBearerToken(request.headers.get('authorization'))
    const searchId = requireUuid((await readJsonBody(request, 4096))?.searchId, 'search_id')
    const utilisateur = createClient(supabaseUrl, requis('SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: identite, error: authError } = await utilisateur.auth.getUser(token)
    if (authError || !identite.user) throw new TypeError('authorization_required')

    const { data: recherche, error: rechercheError } = await utilisateur.from('searches')
      .select('id,candidate_profiles(contract,target_role,target_roles,job_families,education_level,city,radius_km,nationwide)')
      .eq('id', searchId).single()
    if (rechercheError || !recherche) throw new Error('search_not_found')
    const profil = Array.isArray(recherche.candidate_profiles) ? recherche.candidate_profiles[0] : recherche.candidate_profiles

    const criteres = criteresOffres(profil)
    if (!criteres) return jsonResponse({ etat: 'non_concerne' }, 200, cors)
    const cle = Deno.env.get('LBA_API_KEY')?.trim()
    if (!cle) return jsonResponse({ etat: 'non_ouvert' }, 200, cors)

    const service = createClient(supabaseUrl, requis('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const qui = { _user_id: identite.user.id, _search_id: searchId }
    const { data: reservee, error: reserveError } = await service.rpc('reserver_lecture_offres', qui)
    if (reserveError) throw new Error('offres_reservation_failed')
    if (reservee !== true) return jsonResponse({ etat: 'deja_lu' }, 200, cors)

    try {
      const origine = criteres.ville ? await resolveCityOrigin(criteres.ville) : null
      const jobs = await lireOffres(urlRecherche(criteres, origine), cle)
      const offres = offresPourProfil(jobs, criteres, { origine })
      const { error } = await service.rpc('enregistrer_offres', { ...qui, _offres: offres })
      if (error) throw new Error(`offres_write_failed:${error.message}`)
      return jsonResponse({ etat: 'ok', nombre: offres.length }, 200, cors)
    } catch (error) {
      await service.rpc('liberer_lecture_offres', qui)
      // Ni la clé ni le contenu d'une annonce : le code seul.
      console.error('search_offers_source', String((error as Error)?.message || 'inconnue').slice(0, 200))
      return jsonResponse({ etat: 'source_muette' }, 200, cors)
    }
  } catch (error) {
    const refus = publicError(error)
    if (refus.status >= 500) console.error('search_offers_failed', String((error as Error)?.message || ''))
    return jsonResponse({ error: refus.code }, refus.status, cors)
  }
})
