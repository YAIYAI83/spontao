import { createClient } from 'npm:@supabase/supabase-js@2'

import {
  baseSupabase,
  codePourJournal,
  dependancesDepuisEnvironnement,
  trouverEtEnregistrer,
} from '../_shared/adresse-entreprise.mjs'
import {
  corsHeaders,
  jsonResponse,
  publicError,
  readBearerToken,
  readJsonBody,
  requireUuid,
} from '../_shared/request-guards.mjs'

// Le clic « Trouver le contact » d'une entreprise : le seul chemin qui cherche
// une adresse. Toute la logique (lien et propriétaire, adresse déjà
// envoyable, adresse déjà payée dans un autre dossier, crédit, cascade,
// Hunter, portail, débit) vit dans
// _shared/adresse-entreprise.mjs, éprouvée sans Deno : ce fichier ne garde
// que le contrat HTTP.

function requiredEnvironment(name: string) {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`missing_environment:${name}`)
  return value
}

// DNS du système d'abord ; dns.mjs passe au DNS sur HTTPS quand il échoue.
const resolutionNative = (nom: string, type: string) => Deno.resolveDns(nom, type as Deno.RecordType)

Deno.serve(async (request) => {
  const cors = corsHeaders(
    request.headers.get('origin'),
    Deno.env.get('ALLOWED_ORIGINS') || '',
  )
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405, cors)

  try {
    const supabaseUrl = requiredEnvironment('SUPABASE_URL')
    const anonKey = requiredEnvironment('SUPABASE_ANON_KEY')
    const serviceKey = requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY')
    const accessToken = readBearerToken(request.headers.get('authorization'))
    const body = await readJsonBody(request)
    const searchCompanyId = requireUuid(body.searchCompanyId, 'search_company_id')

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const serviceClient = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })

    const { data: userData, error: userError } = await userClient.auth.getUser(accessToken)
    if (userError || !userData.user) throw new TypeError('authorization_required')

    // Drapeaux éteints par défaut : v1
    // du site officiel, ni recherche web, ni vérificateur SMTP, ni IA.
    const resultat = await trouverEtEnregistrer(
      { searchCompanyId, userId: userData.user.id },
      {
        // Le lien est lu avec le jeton de la personne : RLS s'applique en plus
        // du contrôle du propriétaire fait par le module.
        base: baseSupabase(serviceClient, { lecture: userClient }),
        ...dependancesDepuisEnvironnement((nom: string) => Deno.env.get(nom), { natif: resolutionNative }),
      },
    )

    switch (resultat.statut) {
      case 'deja_trouvee':
        return jsonResponse({
          searchCompanyId,
          status: resultat.statutContact,
          email: resultat.email,
          verifiedAt: resultat.verifieLe,
        }, 200, cors)
      case 'portail':
        return jsonResponse({ searchCompanyId, status: 'portail', portail: resultat.portail }, 200, cors)
      case 'attente_smtp':
        // Rien n'est écrit ni décompté : l'écran relance seul après le délai
        // annoncé, rendu dans le corps (retryAfterS) avec le code d'erreur.
        throw Object.assign(new Error('verification_en_attente'), { retryAfterS: resultat.retryAfterS })
      case 'sans_adresse':
        // Rien trouvé : rien n'est débité. Un vrai « rien » range l'entreprise
        // à part ; un « rien » non conclu (vérificateur absent ou muet, site
        // trop lent) le dit, avec sa raison, pour ne pas inviter à relancer
        // en boucle sans savoir pourquoi.
        if (resultat.conclu === false) {
          throw Object.assign(new Error('recherche_non_conclue'), { raison: resultat.raison || 'non_conclu' })
        }
        throw new Error('contact_not_found')
      default:
        return jsonResponse({
          searchCompanyId,
          status: resultat.statutContact,
          email: resultat.email,
          verifiedAt: resultat.verifieLe,
          debite: resultat.debite === true,
        }, 200, cors)
    }
  } catch (error) {
    // Le code d'erreur seul, jamais de clé, d'adresse ni de réponse brute d'un service.
    console.error('discover-contact', codePourJournal(error))
    const response = publicError(error)
    const retryAfterS = Number((error as { retryAfterS?: number })?.retryAfterS)
    const raison = String((error as { raison?: string })?.raison || '')
    return jsonResponse(
      {
        error: response.code,
        ...(response.code === 'verification_en_attente' && Number.isFinite(retryAfterS) ? { retryAfterS } : {}),
        ...(response.code === 'recherche_non_conclue' && /^[a-z0-9_:]{1,60}$/.test(raison) ? { raison } : {}),
      },
      response.status,
      cors,
    )
  }
})
