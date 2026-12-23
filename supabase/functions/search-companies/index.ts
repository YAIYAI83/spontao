import { createClient } from 'npm:@supabase/supabase-js@2'

// Les modules métier restent en JavaScript standard afin d’être testés sans Deno.
import { baseSupabase, codePourJournal, dependancesDepuisEnvironnement } from '../_shared/adresse-entreprise.mjs'
import { lectureTenace } from '../_shared/company-search.mjs'
import { resolveSearchArea } from '../_shared/geography.mjs'
import {
  appelDuTravailleur,
  basePreparation,
  DEMARRAGE_MIN_MS,
  limitesPreparation,
  ordreParScore,
  reglagesTournee,
} from '../_shared/preparation.mjs'
import {
  chercherEntreprises,
  critereDepuisProfil,
  liensRecherche,
  ligneSociete,
  PAGES_PAR_APPEL,
} from '../_shared/recherche-entreprises.mjs'
import {
  corsHeaders,
  jsonResponse,
  publicError,
  readBearerToken,
  readJsonBody,
  requireUuid,
} from '../_shared/request-guards.mjs'

const sourceVersion = 'recherche-entreprises-v5'

// Temps total d'une exécution (offre Free : 150 s d'horloge, réponse et
// travail d'arrière-plan compris), marge gardée.
const DUREE_TOTALE_MS = 140_000
const CODE_REFUS = /^[a-z0-9_]{1,60}$/
// Refus de demarrer_preparation que l'écran sait dire tels quels.
const REFUS_CONNUS = new Set(['trop_de_preparations', 'insufficient_or_expired_credits'])

function requiredEnvironment(name: string) {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`missing_environment:${name}`)
  return value
}

// DNS du système d'abord ; dns.mjs passe au DNS sur HTTPS quand il échoue.
const resolutionNative = (nom: string, type: string) => Deno.resolveDns(nom, type as Deno.RecordType)

// Supabase Edge Runtime : un travail confié à waitUntil continue après la
// réponse, jusqu'à la limite d'horloge de l'exécution.
type Arriere = { waitUntil?: (travail: Promise<unknown>) => void }
const arrierePlan = (globalThis as { EdgeRuntime?: Arriere }).EdgeRuntime

Deno.serve(async (request) => {
  const debut = Date.now()
  const cors = corsHeaders(
    request.headers.get('origin'),
    Deno.env.get('ALLOWED_ORIGINS') || '',
  )

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405, cors)

  let searchId: string | undefined
  let serviceClient: ReturnType<typeof createClient> | undefined
  let authenticatedUserId: string | undefined
  // Vrai seulement si CET appel a réellement ouvert l'exécution. Le bloc
  // `catch` ne doit marquer `failed` que dans ce cas : sinon un refus de
  // relance — recherche aboutie, ou déjà en train de tourner — écraserait le
  // statut d'une recherche parfaitement saine, et la suivante effacerait ses
  // entreprises, ses contacts et ses brouillons.
  let runStarted = false

  try {
    const supabaseUrl = requiredEnvironment('SUPABASE_URL')
    const anonKey = requiredEnvironment('SUPABASE_ANON_KEY')
    const serviceKey = requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY')
    const accessToken = readBearerToken(request.headers.get('authorization'))
    const body = await readJsonBody(request)
    searchId = requireUuid(body.searchId, 'search_id')

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    serviceClient = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })

    const { data: userData, error: userError } = await userClient.auth.getUser(accessToken)
    if (userError || !userData.user) throw new TypeError('authorization_required')
    authenticatedUserId = userData.user.id

    const { data: search, error: searchError } = await userClient
      .from('searches')
      .select('id,status,candidate_profiles(target_role,target_roles,preferred_sector,city,radius_km,nationwide,job_families,sectors,company_size)')
      .eq('id', searchId)
      .single()

    if (searchError || !search) throw new Error('search_not_found')

    const profile = Array.isArray(search.candidate_profiles)
      ? search.candidate_profiles[0]
      : search.candidate_profiles
    // Secteurs, ciblage par métier ou texte libre : la même logique sert au
    // travailleur quand il élargit la recherche (_shared/recherche-entreprises.mjs).
    // Un profil dont aucun secteur n'est connu est refusé avant d'ouvrir
    // l'exécution.
    const critere = critereDepuisProfil(profile)
    const area = await resolveSearchArea({
      city: profile?.city,
      radiusKm: profile?.radius_km,
      nationwide: profile?.nationwide,
    })

    // La décision de relancer et la bascule à « running » ne font qu'une seule
    // opération verrouillée, côté base. Séparées, deux appels simultanés
    // passaient tous deux la vérification puis se heurtaient aux contraintes
    // d'unicité de `search_companies`. C'est aussi ce qui débloque une recherche
    // restée « running » après une exécution coupée net, que rien ne pouvait
    // plus relancer.
    const { error: runningError } = await userClient.rpc('begin_search_run', {
      _search_id: searchId,
      _stale_after: '10 minutes',
    })
    if (runningError) throw new TypeError(runningError.message)
    runStarted = true

    // Les 100 premières : quatre pages de 25, ou les bassins du ciblage.
    const result = await chercherEntreprises(critere, {
      postalCodes: area.postalCodes,
      pageDebut: 1,
      pages: PAGES_PAR_APPEL,
      // Le registre public a des coupures de quelques secondes : chaque page
      // est redemandée, 70 s au plus en tout, et un groupe muet ne fait pas
      // perdre les autres.
      lire: lectureTenace(),
      partiel: true,
    })
    const rows = result.entreprises.map(ligneSociete)

    const { error: deleteError } = await serviceClient
      .from('search_companies')
      .delete()
      .eq('search_id', searchId)
    if (deleteError) throw deleteError

    if (rows.length) {
      const { error: companyError } = await serviceClient
        .from('companies')
        .upsert(rows, { onConflict: 'siren' })
      if (companyError) throw companyError

      const sirens = rows.map((row: Record<string, unknown>) => row.siren)
      const { data: storedCompanies, error: storedError } = await serviceClient
        .from('companies')
        .select('id,siren')
        .in('siren', sirens)
      if (storedError) throw storedError

      // Rang dans l'ordre de l'API, raison (un fait du registre) et, avec
      // PREPARATION_ORDRE_SCORE=oui seulement, score d'adresse (039), calculé
      // des données de l'API déjà lues. Sans le drapeau, l'écriture d'avant
      // 039 : rien n'échoue si la migration n'est pas encore appliquée.
      const links = liensRecherche(searchId, result.entreprises, storedCompanies || [], { score: ordreParScore((nom: string) => Deno.env.get(nom)) })
      const { error: linkError } = await serviceClient.from('search_companies').insert(links)
      if (linkError) throw linkError
    }

    const { error: readyError } = await serviceClient
      .from('searches')
      .update({
        status: 'ready',
        source_version: sourceVersion,
        completed_at: new Date().toISOString(),
      })
      .eq('id', searchId)
      .eq('user_id', userData.user.id)
    if (readyError) throw readyError

    // Les adresses se préparent dès maintenant, avant le tri (migration 036).
    // Un refus — trois préparations en 24 h, ou plus aucune adresse à payer —
    // ne défait pas la recherche : ses entreprises sont là, et « Préparer
    // d'autres entreprises » (relancer_preparation) créera la préparation plus
    // tard.
    const preparation = { id: null as string | null, enArrierePlan: false, refus: null as string | null }
    const base = basePreparation(serviceClient)
    try {
      preparation.id = await base.demarrer(userData.user.id, searchId)
    } catch (error) {
      const code = String((error as Error)?.message || '')
      preparation.refus = REFUS_CONNUS.has(code) ? code : 'preparation_indisponible'
      console.error('search-companies preparation_refusee', CODE_REFUS.test(code) ? code : codePourJournal(error))
    }

    // Les premières entreprises tout de suite, en arrière-plan : la cron du
    // travailleur ne passe qu'une fois par minute. Restreint à CETTE
    // préparation, sans élargissement (le travailleur s'en charge), avec le
    // même budget et la même échéance par entreprise. Sans arrière-plan
    // (EdgeRuntime.waitUntil absent), rien n'est fait ici : la personne
    // attendrait la réponse, et une entreprise commencée avec moins de
    // DEMARRAGE_MIN_MS ne pourrait pas confirmer son adresse. Le travailleur
    // prend la suite dans la minute.
    if (preparation.id && typeof arrierePlan?.waitUntil === 'function') {
      const client = serviceClient
      const lire = (nom: string) => Deno.env.get(nom)
      preparation.enArrierePlan = true
      arrierePlan.waitUntil(
        appelDuTravailleur({
          base,
          preparationId: preparation.id,
          dependances: () => dependancesDepuisEnvironnement(lire, { natif: resolutionNative }).cascade,
          baseCascade: (userId: string) => baseSupabase(client).cascade(userId),
          zone: async () => ({ postalCodes: [] }),
          dureeMs: Math.max(0, debut + DUREE_TOTALE_MS - Date.now()),
          demarrageMinMs: DEMARRAGE_MIN_MS,
          ...reglagesTournee(lire),
          limites: limitesPreparation(lire),
          // Les mieux notées d'abord, seulement si PREPARATION_ORDRE_SCORE=oui.
          ordreScore: ordreParScore(lire),
        }).catch((error) => console.error('search-companies premieres_cartes', codePourJournal(error))),
      )
    }

    return jsonResponse({
      searchId,
      count: rows.length,
      totalResults: result.totalResults,
      pagesRead: result.pagesLues,
      area: {
        origin: area.origin?.name || 'France entière',
        radiusKm: profile?.radius_km,
        postalCodeCount: area.totalPostalCodes,
        truncated: area.truncated,
      },
      preparation,
    }, 200, cors)
  } catch (error) {
    if (serviceClient && searchId && authenticatedUserId && runStarted) {
      await serviceClient
        .from('searches')
        .update({ status: 'failed', failure_reason: 'search_service_unavailable' })
        .eq('id', searchId)
        .eq('user_id', authenticatedUserId)
    }
    const passagere = String((error as Error)?.message || '').startsWith('company_search_failed:')
      && (error as { retryable?: boolean }).retryable === true
    const response = publicError(passagere ? new Error('registre_indisponible') : error)
    return jsonResponse({ error: response.code }, response.status, cors)
  }
})
