import { createClient } from 'npm:@supabase/supabase-js@2'

import { baseSupabase, codePourJournal, dependancesDepuisEnvironnement } from '../_shared/adresse-entreprise.mjs'
import { resolveSearchArea } from '../_shared/geography.mjs'
import {
  appelDuTravailleur,
  basePreparation,
  DUREE_APPEL_MS,
  limitesPreparation,
  ordreParScore,
  reglagesTournee,
} from '../_shared/preparation.mjs'
import { jsonResponse } from '../_shared/request-guards.mjs'

// Travailleur de la préparation des adresses (migration 036), appelé chaque
// minute par pg_cron avec le secret Vault dans x-worker-secret. Il élargit
// d'abord les préparations qui manquent d'entreprises (pages suivantes de
// l'API, puis rayon 10 → 25 → 50 km), puis prend au plus six entreprises, trois
// à la fois, pendant environ 110 s, et conclut chacune par
// terminer_element_preparation. Chaque session SMTP et chaque dépense de
// recherche web passe par le budget de la préparation, plus petit que celui
// du clic « Garder ». Toute la logique vit dans _shared/preparation.mjs,
// éprouvée sans Deno.
//
// Rien n'est payé ici : la cascade tourne en mode préparation, l'adresse reste
// au cache (commun, ou réservé au compte : 038), et seul le clic « Garder »
// crée un contact et un débit.
// Jamais d'adresse dans un journal : des codes et des identifiants.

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

// DNS du système d'abord ; dns.mjs passe au DNS sur HTTPS quand il échoue.
const resolutionNative = (nom: string, type: string) => Deno.resolveDns(nom, type as Deno.RecordType)

// Zone d'un profil à un rayon donné. Le référentiel des communes est gardé en
// mémoire par geography.mjs le temps de l'instance. Le rayon vient de la
// préparation (fixé à sa création, 036) : nul, c'est une recherche France
// entière ; sinon, la ville du profil à ce rayon, même si le profil est passé
// depuis en France entière.
type Profil = { city?: string; nationwide?: boolean } | null
const zone = (profil: Profil, rayonKm: number | null) => resolveSearchArea({
  city: profil?.city,
  radiusKm: rayonKm,
  nationwide: rayonKm === null,
})

Deno.serve(async (request) => {
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405)
  const supplied = request.headers.get('x-worker-secret') || ''
  // Un appel sans secret s'arrête ici, sans toucher la base.
  if (!supplied) return jsonResponse({ error: 'authorization_required' }, 401)

  let serviceClient: ReturnType<typeof createClient>
  try {
    serviceClient = createClient(
      requiredEnvironment('SUPABASE_URL'),
      requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY'),
      { auth: { persistSession: false, autoRefreshToken: false } },
    )
  } catch (error) {
    console.error('preparation-worker configuration', codePourJournal(error))
    return jsonResponse({ error: 'worker_unavailable' }, 500)
  }

  // Même secret que le travailleur d'envoi : tiré par la base dans Vault (016),
  // comparé par worker_secret_matches. WORKER_SECRET, s'il est posé, reste
  // accepté pour un appel manuel, comparé en temps constant.
  const secretEnvironnement = Deno.env.get('WORKER_SECRET')?.trim() || ''
  let autorise = Boolean(secretEnvironnement) && constantTimeEqual(supplied, secretEnvironnement)
  if (!autorise) {
    const { data, error } = await serviceClient.rpc('worker_secret_matches', { _candidate: supplied })
    autorise = !error && data === true
  }
  if (!autorise) return jsonResponse({ error: 'authorization_required' }, 401)

  const lire = (nom: string) => Deno.env.get(nom)
  const client = serviceClient
  try {
    const bilan = await appelDuTravailleur({
      base: basePreparation(client),
      // Dépendances neuves pour chaque entreprise (résolveur DNS compris).
      dependances: () => dependancesDepuisEnvironnement(lire, { natif: resolutionNative }).cascade,
      // Cache commun, journal des coûts et budget du jour de la cascade. Les
      // essais par adresse achetée en sont retirés par preparation.mjs.
      baseCascade: (userId: string) => baseSupabase(client).cascade(userId),
      zone,
      dureeMs: DUREE_APPEL_MS,
      // Six entreprises, trois à la fois, ou moins si PREPARATION_* le dit.
      ...reglagesTournee(lire),
      // Le budget propre de la préparation (sessions SMTP, dollars), sous
      // celui du clic « Garder ».
      limites: limitesPreparation(lire),
      // Ordre d'examen : le score d'adresse (039) seulement si
      // PREPARATION_ORDRE_SCORE=oui ; sinon l'ordre de l'API, comme avant.
      ordreScore: ordreParScore(lire),
    })
    const tournee = bilan.tournee
    if (tournee?.reservationEchouee && tournee.traites === 0 && bilan.elargies === 0) {
      return jsonResponse({ error: 'worker_unavailable' }, 500)
    }
    return jsonResponse({
      elargies: bilan.elargies,
      ajoutees: bilan.ajoutees,
      elargissementsEchoues: bilan.elargissementsEchoues,
      traites: tournee?.traites ?? 0,
      statuts: tournee?.statuts ?? {},
      conclusionsEchouees: tournee?.conclusionsEchouees ?? 0,
    }, 200)
  } catch (error) {
    console.error('preparation-worker', codePourJournal(error))
    return jsonResponse({ error: 'worker_unavailable' }, 500)
  }
})
