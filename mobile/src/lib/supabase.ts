import './storage'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { AppState, Platform } from 'react-native'

import { ADRESSE_REFUSEE, messageRefusPreparation } from '../../../site/src/lib/preparation-ecran.js'
import { messageDejaEcrit } from '../../../site/src/lib/lots-ecran.js'

const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? ''
const cle = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? ''

const reel: SupabaseClient = createClient(url, cle, {
  auth: {
    storage: globalThis.localStorage,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: Platform.OS === 'web',
    flowType: 'pkce',
  },
})

/** Le client en service. En developpement, la visite fictive le remplace. */
export let supabase: SupabaseClient = reel
export function brancherClient(client: SupabaseClient | null) {
  supabase = client ?? reel
}

if (Platform.OS !== 'web') {
  AppState.addEventListener('change', (etat) => {
    if (etat === 'active') reel.auth.startAutoRefresh()
    else reel.auth.stopAutoRefresh()
  })
}

/** Le corps d'erreur d'une fonction serveur, comme sur le site. */
export async function detailsDeFonction(erreur: any): Promise<{ code: string; raison: string; retryAfterS: number | null }> {
  try {
    const corps = await erreur?.context?.clone?.().json()
    return { code: String(corps?.error || erreur?.message || ''), raison: String(corps?.raison || ''), retryAfterS: Number.isFinite(corps?.retryAfterS) ? corps.retryAfterS : null }
  } catch {
    return { code: String(erreur?.message || ''), raison: '', retryAfterS: null }
  }
}
export const codeDeFonction = async (erreur: any) => (await detailsDeFonction(erreur)).code

// Les memes messages que site/src/pages/app/recherche.astro.
const MESSAGES: Record<string, string> = {
  insufficient_or_expired_credits: 'Plus d’adresse disponible dans ta formule : rien n’a été cherché.',
  essais_epuises: 'Tu as atteint la limite de recherches de ta formule (deux essais par adresse). Les adresses déjà trouvées restent utilisables.',
  gmail_connection_required: 'Connecte Gmail avant de programmer ce lot.',
  applications_not_approvable: 'Une candidature du lot n’est plus prête. Actualise l’écran.',
  daily_send_limit_exceeded: 'Ce lot dépasserait ton plafond d’envois du jour. Retire des candidatures ou réessaie demain.',
  applications_not_resumable: 'Ce message ne peut pas encore être repris : l’envoi est peut-être encore en cours.',
  batch_not_interruptible: 'Ce lot ne peut plus être interrompu dans son état actuel.',
  delivery_job_not_uncertain: 'Cet envoi a déjà été tranché entre-temps.',
  delivery_job_still_recent: 'Cet envoi est trop récent pour être tranché : il peut encore aboutir. Réessaie dans un quart d’heure.',
  search_already_running: 'Cette recherche tourne en ce moment. Laisse-la finir.',
  search_not_restartable: 'Cette recherche est déjà aboutie. La relancer effacerait tes adresses trouvées et tes messages.',
  authentication_required: 'Ta session a expiré. Reconnecte-toi.',
  contact_not_found: 'Aucune adresse trouvée pour cette entreprise : rien n’est décompté.',
  registre_indisponible: 'Le registre public des entreprises ne répond pas. Relance la recherche dans quelques minutes : ton dossier est gardé.',
  recherche_indisponible: 'La recherche d’adresses est momentanément indisponible. Réessaie plus tard : rien n’est décompté.',
  budget_du_jour_atteint: 'La recherche d’adresses a atteint sa limite du jour. Réessaie demain : rien n’est perdu.',
  verification_en_attente: 'Le serveur de messagerie de l’entreprise est resté occupé. Réessaie dans quelques minutes : rien n’est décompté.',
  recherche_non_conclue: 'Pas de réponse cette fois : la recherche n’a pas pu aboutir. Rien n’est décompté.',
  company_not_kept: 'Garde d’abord cette entreprise pour chercher son adresse.',
  adresse_refusee: ADRESSE_REFUSEE,
  trop_de_preparations: messageRefusPreparation('trop_de_preparations'),
  preparation_epuisee: messageRefusPreparation('preparation_epuisee'),
  deja_ecrit: messageDejaEcrit(),
}
export const messageErreur = (code = '') => MESSAGES[code] ?? 'L’action n’a pas abouti. Réessaie dans quelques instants.'

/**
 * L'adresse d'une entreprise gardee : un appel, puis deux relances au plus
 * quand le serveur de messagerie fait patienter, au delai qu'il annonce.
 */
export async function obtenirAdresse(id: string, suivre: (texte: string) => void) {
  for (let relance = 0; ; relance += 1) {
    suivre(relance ? 'Vérification auprès de son serveur de messagerie…' : 'On récupère son adresse…')
    const { data, error } = await supabase.functions.invoke('discover-contact', { body: { searchCompanyId: id } })
    const echec = error ? await detailsDeFonction(error) : null
    if (echec?.code !== 'verification_en_attente' || relance >= 2) return { donnees: data, echec }
    suivre('Vérification auprès de son serveur de messagerie…')
    await new Promise((suite) => setTimeout(suite, Math.min(echec.retryAfterS ?? 60, 60) * 1000))
  }
}

export const un = (v: any): any => (Array.isArray(v) ? v[0] : v) ?? null
export const envoyable = (contact: any) => ['verified', 'published'].includes(contact?.verification_status)
const DELAI_INCERTAIN = 15 * 60 * 1000
/** Un envoi « en cours » depuis plus d'un quart d'heure : a la personne de trancher. */
export const incertain = (tache: any) => tache?.status === 'sending' && Boolean(tache.locked_at) && Date.parse(tache.locked_at) < Date.now() - DELAI_INCERTAIN

export const TYPES_CV: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}
