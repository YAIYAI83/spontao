// Visite de developpement : un faux client en memoire. Tout y est invente et
// annonce « Donnees fictives » dans l'en-tete ; rien ne sort de l'appareil.
const attendre = (ms: number) => new Promise((suite) => setTimeout(suite, ms))
const ID = 'visite-fictive'
export const sessionFictive: any = { user: { id: ID, email: 'visite@exemple.invalid', app_metadata: {} } }

const SOCIETES = [
  ['Exemple Menuiserie', 'SARL EXEMPLE MENUISERIE', 'Travaux de menuiserie bois et PVC', 'pose de fenêtres, portes et escaliers sur mesure', 'publiee_verifiee'],
  ['Exemple Literie', 'EXEMPLE LITERIE SAS', 'Commerce de détail de meubles', '', 'publiee'],
  ['Exemple Ingénierie', 'BUREAU EXEMPLE', 'Ingénierie, études techniques', 'études de structure pour le bâtiment', 'verifiee_smtp'],
  ['Exemple Paysage', 'EXEMPLE JARDINS', 'Services d’aménagement paysager', '', 'publiee'],
  ['Exemple Traiteur', 'SAS EXEMPLE SAVEURS', 'Services des traiteurs', 'réceptions et repas d’entreprise', 'verifiee_web'],
  ['Exemple Informatique', 'EXEMPLE SYSTEMES', 'Conseil en systèmes informatiques', '', 'publiee'],
]
// La provenance affichee apres « Garder » suit le badge de la carte.
const contact = (n: number) => ({ email: `contact${n}@exemple.invalid`, ...(SOCIETES[n][4] === 'publiee' ? { verification_status: 'published', verification_provider: 'site-officiel:publiee:' } : { verification_status: 'verified', verification_provider: SOCIETES[n][4] === 'verifiee_web' ? 'smtp-spontao:valid:role:web' : 'smtp-spontao:valid:role' }), person_name: null, role_label: null })
const lettre = (nom: string) => ({ subject: 'Candidature spontanée, alternance commerciale', body: `Bonjour,\n\nJe m’appelle Alex et je cherche une alternance commerciale. Votre activité m’intéresse et je souhaite vous proposer ma candidature chez ${nom}.\n\nCeci est un texte fictif, préparé pour la visite.\n\nAlex` })

export function clientFictif(): any {
  const liens: any[] = SOCIETES.map(([nom, officiel, activite, presentation], i) => ({
    id: `lien-${i}`, search_id: 'recherche', rank: i + 1, decision: 'pending', relevance_reason: `Entreprise fictive à ${4 + i * 3} km de ta ville, choisie pour ton métier.`,
    activite, nom_usage: nom, presentation: presentation || null, portail_url: null, sans_adresse_le: null,
    companies: { name: officiel, address_line: `${i + 2} rue de l’Exemple`, postal_code: '00000', city: 'Ville fictive', source_url: null }, contacts: null, applications: null,
  }))
  const candidature = (i: number, status: string, suivi: string | null = null) => {
    const l = liens[i]
    l.decision = 'kept'
    l.contacts = contact(i)
    l.applications = { id: `cand-${i}`, ...lettre(l.nom_usage), status, suivi, sent_at: status === 'sent' ? new Date(Date.now() - 86400000 * 2).toISOString() : null, updated_at: new Date().toISOString(), uncertain_send_at: null, delivery_jobs: null }
  }
  candidature(4, 'sent', 'entretien')
  candidature(5, 'draft')
  const profils = [{ id: 'profil', first_name: 'Alex', profile_summary: 'Personne fictive en BTS commerce, avec deux étés de vente en boutique.', skills: ['négociation', 'Excel', 'anglais'], cv_path: 'x', cv_original_name: 'cv-fictif.pdf', contract: 'alternance', target_role: 'commercial', target_roles: ['commercial'], city: 'Toulon', radius_km: 25, nationwide: false, company_size: 'toutes', available_from: '2027-09-01' }]
  let lots: any[] = []
  let gmail: any = { user_id: ID, gmail_address: 'visite@exemple.invalid', revoked_at: null }

  const candidatures = () => liens.filter((l) => l.applications).map((l) => ({ ...l.applications, search_companies: l, contacts: l.contacts }))
  const tables: Record<string, () => any[]> = {
    search_companies: () => liens,
    searches: () => [{ id: 'recherche', status: 'ready', started_at: null, created_at: '', candidate_profiles: profils[0] }],
    preparations_adresses: () => [{ id: 'prepa', search_id: 'recherche', statut: 'en_cours', objectif: 15, plafond_entreprises: 200, examinees: 31, pretes: 6, rayon_km: null, zone_epuisee: false, motif_fin: null }],
    preparation_elements: () => liens.map((l, i) => ({ preparation_id: 'prepa', search_company_id: l.id, statut: 'prete', nature: SOCIETES[i][4] })),
    applications: candidatures,
    candidate_profiles: () => profils,
    gmail_connections: () => (gmail ? [gmail] : []),
    pack_entitlements: () => [{ formule: 'gratuit', credits_total: 10, credits_used: liens.filter((l) => l.contacts).length, starts_at: '2020-01-01', expires_at: '2100-01-01' }],
    delivery_jobs: () => [],
    send_batches: () => [],
    auto_send_settings: () => [],
  }
  const requete = (table: string) => {
    let lignes = (tables[table]?.() ?? []).slice()
    let mode = 'liste'
    const chaine: any = new Proxy({}, {
      get: (_, nom: string) => {
        if (nom === 'then') {
          const data = mode === 'liste' ? lignes : lignes[0] ?? null
          return (ok: any) => attendre(120).then(() => ok({ data, error: null, count: lignes.length }))
        }
        return (cle: any, valeur: any) => {
          if (nom === 'eq') lignes = lignes.filter((l) => !(cle in l) || l[cle] === valeur)
          if (nom === 'in') lignes = lignes.filter((l) => !(cle in l) || valeur.includes(l[cle]))
          if (nom === 'limit') lignes = lignes.slice(0, cle)
          if (nom === 'single' || nom === 'maybeSingle') mode = 'une'
          if (nom === 'update') lignes.forEach((l) => Object.assign(l, cle))
          if (nom === 'insert') lignes = [{ id: 'recherche' }]
          return chaine
        }
      },
    })
    return chaine
  }
  const parCandidature = (id: string) => liens.find((l) => l.applications?.id === id)?.applications
  const rpc = async (nom: string, a: any = {}) => {
    await attendre(250)
    if (nom === 'decide_company') liens.find((l) => l.id === a._search_company_id).decision = a._decision
    if (nom === 'update_application_draft') Object.assign(parCandidature(a._application_id), { subject: a._subject, body: a._body })
    if (nom === 'set_application_followup') parCandidature(a._application_id).suivi = a._suivi
    if (nom === 'resume_applications') a._application_ids.forEach((id: string) => { parCandidature(id).status = 'draft' })
    if (nom === 'approve_send_batch') {
      a._application_ids.forEach((id: string) => { parCandidature(id).status = 'queued' })
      lots = [{ id: `lot-${lots.length}`, ids: a._application_ids, statut: 'approved', origine: 'manuel', total: a._application_ids.length, envoyes: 0, en_attente: a._application_ids.length, en_cours: 0, echecs: 0, annules: 0, a_relancer: 0, approuve_le: new Date().toISOString(), prochain_envoi: new Date(Date.now() + 60000).toISOString() }, ...lots]
    }
    if (nom === 'interrupt_send_batch') {
      const lot = lots.find((l) => l.id === a._batch_id)
      Object.assign(lot, { statut: 'interrupted', interrompu_le: new Date().toISOString(), annules: lot.total, en_attente: 0 })
      lot.ids.forEach((id: string) => { parCandidature(id).status = 'cancelled' })
    }
    if (nom === 'mes_lots_recents') return { data: lots.map((l) => ({ ...l })), error: null }
    if (nom === 'export_my_data' || nom === 'check_my_account_deletion') return { data: null, error: { message: 'visite' } }
    return { data: null, error: null }
  }
  const invoke = async (nom: string, { body }: any = {}) => {
    await attendre(900)
    if (nom === 'gmail-disconnect') gmail = null
    if (nom === 'gmail-oauth-start' || nom === 'stripe-cancel-open-checkouts') return { data: null, error: { message: 'visite' } }
    const lien = liens.find((l) => l.id === body?.searchCompanyId)
    if (nom === 'discover-contact' && lien) lien.contacts = contact(lien.rank)
    if (nom === 'prepare-application' && lien) lien.applications = { id: `cand-${lien.id}`, ...lettre(lien.nom_usage), status: 'draft', suivi: null, sent_at: null, updated_at: new Date().toISOString() }
    return { data: { status: 'ok', debite: true }, error: null }
  }
  const auth = { getUser: async () => ({ data: { user: sessionFictive.user }, error: null }), signOut: async () => ({ error: null }) }
  const storage = { from: () => ({ upload: async () => ({ error: null }), remove: async () => ({ error: null }) }) }
  return { from: requete, rpc, functions: { invoke }, auth, storage }
}
