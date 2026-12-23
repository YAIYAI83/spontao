import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Garde de non-régression sur les droits de la base.
//
// Une table sans RLS, une politique d'écriture ouverte au navigateur, ou une
// fonction `security definer` restée exécutable par `public` : ces trois défauts
// ne font échouer aucune compilation, ne se voient sur aucun écran, et ne se
// découvrent qu'une fois exploités. Ils sont donc épinglés ici, et toute
// ouverture nouvelle devra passer par une modification explicite de la liste
// blanche ci-dessous — ce qui est le but.
//
// Ces tests lisent les migrations. Ils ne remplacent pas la vérification des RLS
// sur un vrai projet avec deux comptes, qui reste la prochaine action dès que
// Supabase est fourni.
const dossier = fileURLToPath(new URL('../migrations/', import.meta.url))
const sql = readdirSync(dossier)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(dossier + f, 'utf8'))
  .join('\n')

const tables = [
  ...new Set([...sql.matchAll(/create table (?:if not exists )?public\.([a-z_]+)/g)].map((m) => m[1])),
]

const politiques = [
  ...sql.matchAll(
    /create policy ([a-z_]+)\s+on (public|storage)\.([a-z_]+)\s+for (\w+)(?:\s+to ([a-z_,\s]+?))?\s+(?:using|with check)\s*\(([\s\S]*?)\);/g,
  ),
].map((m) => ({
  nom: m[1],
  schema: m[2],
  table: m[3],
  action: m[4].toLowerCase(),
  roles: (m[5] || '').replace(/\s+/g, ' ').trim(),
  corps: m[6],
}))

// Chaque fonction de public, avec sa signature et le fait qu'elle soit definer.
const fonctions = sql
  .split('create or replace function public.')
  .slice(1)
  .map((bloc) => {
    const nom = bloc.slice(0, bloc.indexOf('(')).trim()
    const entete = bloc.slice(0, bloc.indexOf('\nas $$'))
    return { nom, definer: /security definer/.test(entete) }
  })

test('la lecture des migrations n’est pas vide', () => {
  // Sans cette garde, tous les tests suivants passeraient sur une chaîne vide.
  assert.ok(tables.length >= 12, `seulement ${tables.length} tables trouvées`)
  assert.ok(politiques.length >= 12, `seulement ${politiques.length} politiques trouvées`)
  assert.ok(fonctions.length >= 14, `seulement ${fonctions.length} fonctions trouvées`)
})

test('chaque table de public a RLS activé', () => {
  const avecRls = new Set(
    [...sql.matchAll(/alter table public\.([a-z_]+)\s+enable row level security/g)].map((m) => m[1]),
  )
  const sansRls = tables.filter((t) => !avecRls.has(t))
  assert.deepEqual(sansRls, [], `tables sans RLS : ${sansRls.join(', ')}`)
})

test('gmail_oauth_states refuse tout au navigateur, par conception', () => {
  const sur = politiques.filter((p) => p.table === 'gmail_oauth_states')
  assert.deepEqual(
    sur.map((p) => p.nom),
    [],
    'une politique sur gmail_oauth_states ouvrirait le vol d’état OAuth : RLS sans politique est le refus total voulu',
  )
  assert.match(
    sql,
    /comment on table public\.gmail_oauth_states/,
    'l’intention doit être écrite dans la base, sinon quelqu’un « corrigera » l’absence de politique',
  )
})

test('les caches d’adresses restent fermés au navigateur, par conception', () => {
  // Commun à tous les comptes, ou réservé à celui qui a payé le moteur (038),
  // et journal des coûts : une lecture ouverte, même « cloisonnée », exposerait
  // les adresses payées par d'autres — et une ligne réservée lue par son
  // compte lui donnerait une adresse qu'il n'a pas encore payée. RLS sans
  // politique est le refus total voulu. Le journal des
  // lancements et le budget de la préparation (036) aussi : ouverts, ils
  // laisseraient la personne voir, et donc chercher à contourner, les bornes
  // de notre coût. Les objets OpenStreetMap (040) aussi : une base dérivée
  // sous ODbL, avec des adresses, que seul le serveur lit.
  for (const table of ['adresses_entreprises', 'recherches_adresses', 'preparation_lancements', 'preparation_consommation', 'osm_contacts']) {
    assert.deepEqual(politiques.filter((p) => p.table === table).map((p) => p.nom), [], `${table} ne doit porter aucune politique`)
    assert.match(sql, new RegExp(`comment on table public\\.${table}`), `${table} : l’intention doit être écrite dans la base`)
  }
})

test('les lignes du cache réservées à un compte partent avec lui', () => {
  // Conditions de Parallel (038) : une ligne tirée d'un résultat de moteur ne
  // sert que le compte qui l'a payé. Sans cascade, elle survivrait à
  // l'effacement du compte (delete_my_account supprime auth.users) : une
  // donnée rattachée à une personne partie, que plus personne ne peut lire.
  assert.match(
    sql,
    /alter table public\.adresses_entreprises\s+add column if not exists reserve_au_compte uuid references auth\.users\(id\) on delete cascade;/,
  )
  assert.doesNotMatch(sql, /reserve_au_compte[^;]*on delete (set null|restrict|no action)/, 'la portée d’une ligne ne survit jamais à son compte')
})

// La liste blanche. Toute écriture accessible au navigateur doit figurer ici,
// avec la raison. Un ajout non listé fait échouer le test — c'est le but.
const ECRITURES_AUTORISEES = new Map([
  ['candidate_profiles:insert', 'le candidat crée son propre profil'],
  ['candidate_profiles:update', 'le candidat corrige son propre profil'],
  ['candidate_profiles:delete', 'le candidat supprime son propre profil'],
  ['searches:insert', 'le candidat lance sa propre recherche'],
  ['objects:insert', 'le candidat dépose son CV dans son dossier du bucket privé'],
  ['objects:delete', 'le candidat retire son CV'],
])

test('le navigateur n’écrit que ce que la liste blanche autorise', () => {
  const ecritures = politiques
    .filter((p) => ['insert', 'update', 'delete', 'all'].includes(p.action))
    .filter((p) => /authenticated|anon/.test(p.roles))
    .map((p) => `${p.table}:${p.action}`)

  const inattendues = ecritures.filter((cle) => !ECRITURES_AUTORISEES.has(cle))
  assert.deepEqual(
    inattendues,
    [],
    `écriture ouverte au navigateur sans justification : ${inattendues.join(', ')}. ` +
      'Un destinataire, un statut d’envoi, un contact ou un compteur de crédits ne se modifient jamais depuis le navigateur.',
  )
})

test('les tables sensibles n’ont aucune écriture ouverte au navigateur', () => {
  // Nommées explicitement : ce sont celles dont une écriture cliente casserait
  // une garantie produit — destinataire, statut, plafond, crédits.
  for (const table of [
    'contacts',
    'applications',
    'delivery_jobs',
    'send_batches',
    'batch_items',
    'pack_entitlements',
    'companies',
    'search_companies',
    'gmail_connections',
    // Cache commun à tous les comptes et journal des coûts.
    'adresses_entreprises',
    'recherches_adresses',
    // Compteurs, objectif et file de la préparation des adresses : une
    // écriture cliente relèverait l'objectif ou le plafond (notre coût) ou
    // ferait passer une entreprise pour « prête ».
    'preparations_adresses',
    'preparation_elements',
    // Lancements (trois par 24 h) et budget de la préparation : une écriture
    // cliente effacerait la limite ou le budget consommé.
    'preparation_lancements',
    'preparation_consommation',
    // Objets OpenStreetMap (040) : une écriture cliente y glisserait un site
    // ou une adresse que la cascade prendrait pour ceux de la carte.
    'osm_contacts',
    // Offres publiées (045) : une écriture cliente changerait le lien où la
    // personne postule. Elle ne fait que décider, par decider_offre.
    'offres_publiees',
  ]) {
    const ecritures = politiques.filter(
      (p) =>
        p.table === table &&
        ['insert', 'update', 'delete', 'all'].includes(p.action) &&
        /authenticated|anon/.test(p.roles),
    )
    assert.deepEqual(
      ecritures.map((p) => p.nom),
      [],
      `${table} ne doit être écrite que par une fonction serveur`,
    )
  }
})

test('chaque politique de lecture est cloisonnée par compte', () => {
  const lectures = politiques.filter((p) => p.action === 'select' && p.schema === 'public')
  for (const p of lectures) {
    assert.match(
      p.corps,
      /auth\.uid\(\)/,
      `${p.nom} lit sans référence à auth.uid() : une politique de lecture non cloisonnée expose toutes les lignes de la table`,
    )
  }
})

test('aucun droit direct n’est donné sur une table', () => {
  const grants = [...sql.matchAll(/grant [^;]*on table [^;]*;/g)].map((m) =>
    m[0].replace(/\s+/g, ' '),
  )
  const ouverts = grants.filter((g) => /authenticated|anon/.test(g))
  assert.deepEqual(
    ouverts,
    [],
    'un droit direct sur une table contourne le raisonnement des politiques',
  )
})

test('aucune fonction security definer ne reste exécutable par public', () => {
  const revoquees = new Set(
    [...sql.matchAll(/revoke all on function public\.([a-z_]+)\(/g)].map((m) => m[1]),
  )
  const oubliees = [...new Set(fonctions.filter((f) => f.definer).map((f) => f.nom))].filter(
    (nom) => !revoquees.has(nom),
  )
  assert.deepEqual(
    oubliees,
    [],
    `fonctions security definer laissées exécutables par public : ${oubliees.join(', ')}. ` +
      'PostgreSQL accorde EXECUTE à public par défaut ; une fonction qui tourne avec les privilèges du propriétaire ne doit jamais rester ouverte.',
  )
})

test('les secrets déchiffrés ne sont jamais lisibles par le navigateur', () => {
  assert.match(
    sql,
    /revoke all on table vault\.decrypted_secrets from anon, authenticated/,
    'la vue des secrets déchiffrés doit être fermée aux rôles clients',
  )
})

test('aucune fonction serveur n’est octroyée au navigateur par erreur', () => {
  // Les fonctions qui parlent à Vault, à la file d'envoi ou aux purges ne sont
  // jamais à portée du navigateur, même connecté.
  const reserveesAuServeur = [
    'create_gmail_oauth_state',
    'consume_gmail_oauth_state',
    'store_gmail_connection',
    'read_gmail_refresh_token',
    'forget_gmail_connection',
    'begin_gmail_disconnect',
    'finish_gmail_disconnect',
    'claim_delivery_job',
    'complete_delivery_job',
    'fail_delivery_job',
    'record_confirmed_send',
    'purge_expired_oauth_states',
    'scrub_delivery_errors',
    'purge_dormant_cvs',
    'claim_dormant_cv_purge',
    'lease_cv_purge',
    'cv_purge_paths',
    'finish_cv_purge',
    'release_cv_purge',
    // Compare le secret du travailleur d'envoi avec celui de Vault.
    'worker_secret_matches',
    // Tâches du matin et du soir du mode automatique.
    'prepare_auto_batches',
    'release_auto_batches',
    // Débit d'une adresse trouvée et plafond d'essais : jamais au navigateur.
    'droit_de_recherche',
    'noter_essai',
    'peut_essayer',
    'enregistrer_adresse_trouvee',
    // Rend l'adresse d'un autre dossier : jamais au navigateur.
    'adresse_deja_payee',
    // Offre gratuite (une par compte, à l'inscription) et plafond du jour selon
    // la formule : le navigateur ne lit que mon_plafond_envois_du_jour.
    'accorder_offre_gratuite',
    'plafond_envois_du_jour',
    // Préparation des adresses en arrière-plan (036) : file du travailleur et
    // entreprises ajoutées par élargissement. Le navigateur ne fait que lire
    // l'avancement et relancer.
    'demarrer_preparation',
    'reserver_elements_preparation',
    'terminer_element_preparation',
    'ajouter_entreprises_preparation',
    // File des élargissements (bail de 3 min) et clôture d'une zone.
    'prendre_preparations_a_elargir',
    'clore_zone_preparation',
    // Budget propre de la préparation : sessions SMTP et dollars, par jour et
    // par compte (paramètre _user : jamais au navigateur).
    'reserver_session_smtp_preparation',
    'noter_depense_preparation',
    'depense_preparation_du_jour',
    // Lecture et écriture des offres publiées (045).
    'reserver_lecture_offres',
    'liberer_lecture_offres',
    'enregistrer_offres',
  ]
  for (const nom of reserveesAuServeur) {
    const octrois = [
      ...sql.matchAll(new RegExp(`grant execute on function public\\.${nom}\\([^)]*\\) to ([a-z_]+)`, 'g')),
    ].map((m) => m[1])
    assert.ok(octrois.length > 0, `${nom} n’est octroyée à personne : elle serait inutilisable`)
    assert.deepEqual(
      octrois.filter((r) => r !== 'service_role'),
      [],
      `${nom} ne doit être octroyée qu’à service_role`,
    )
  }
})

test('les fonctions internes ne sont octroyées à personne', () => {
  // Appelées seulement depuis d'autres fonctions serveur, qui ont déjà vérifié
  // le compte : ouvertes, elles laisseraient choisir l'utilisateur visé
  // (paramètre _user) ou contourner la porte qui les appelle.
  for (const nom of [
    'engager_lot',
    'auto_send_blocage',
    'arreter_auto_send',
    'recompter_preparation',
    'preparation_payante',
    'lancements_du_jour',
    'adresses_restantes',
    'entreprise_retenue_ailleurs',
    'attente_imposee',
    // Ce que relancer_lot reprendrait : lu par relancer_lot et mes_lots_recents.
    'candidatures_relancables',
    // Une seule candidature par entreprise et par destinataire (037) : lue par
    // le déclencheur des tâches d'envoi et par le lot du matin.
    'premier_envoi_a_l_entreprise',
    'refuser_second_envoi',
    // Liste des formules mensuelles (044).
    'formule_est_abonnement',
  ]) {
    assert.match(sql, new RegExp(`create or replace function public\\.${nom}\\(`), `${nom} introuvable : la garde serait vidée en silence`)
    assert.doesNotMatch(
      sql,
      new RegExp(`grant execute on function public\\.${nom}\\(`),
      `${nom} est interne : aucun rôle ne doit pouvoir l’appeler directement`,
    )
  }
})

test('les rôles clients ne gardent aucun droit implicite sur les fonctions', () => {
  // Supabase accorde EXECUTE à anon et authenticated, nommément, sur toute
  // fonction de public. Un `revoke ... from public` ne les retire pas : c'est
  // ce qui a laissé les 23 fonctions ouvertes à un visiteur anonyme sur le
  // projet réel. Il faut donc fermer ces deux rôles explicitement, pour
  // l'existant et pour l'avenir.
  assert.match(
    sql,
    /alter default privileges in schema public\s+revoke execute on functions from public, anon, authenticated;/,
    'les fonctions à venir doivent naître fermées à anon et authenticated',
  )
  const fermeture = sql.lastIndexOf(
    'revoke execute on all functions in schema public from public, anon, authenticated;',
  )
  assert.ok(fermeture >= 0, 'les fonctions existantes doivent être fermées à anon et authenticated')

  assert.doesNotMatch(sql, /grant execute on function [^;]* to [^;]*\banon\b/, 'aucune fonction ne s’ouvre au visiteur anonyme')

  // Une fonction peut être redéfinie puis réautorisée dans une migration
  // ultérieure : cela ne crée pas un droit client supplémentaire.
  const rouvertes = [...new Set([
    ...sql
      .slice(fermeture)
      .matchAll(/grant execute on function public\.([a-z_]+)\([^)]*\) to authenticated;/g),
  ]
    .map((m) => m[1]))].sort()
  assert.deepEqual(
    rouvertes,
    [
      'approve_send_batch',
      'begin_search_run',
      // Annule le lot automatique du soir, encore non parti.
      'cancel_auto_batch',
      // Refuse l'effacement avant de toucher au CV si un envoi est actif.
      'check_my_account_deletion',
      'decide_company',
      // Garder ou écarter SON offre publiée (045) : ni lien, ni texte modifiables.
      'decider_offre',
      'delete_my_account',
      // Accord écrit d'envoi automatique : deux lots manuels et un pass exigés en base.
      'enable_auto_send',
      'export_my_data',
      'interrupt_send_batch',
      // Ne retourne que les chemins du compte connecté ; le retrait physique
      // passe ensuite par l'API Storage avec les mêmes droits de propriétaire.
      'list_my_cv_paths',
      // Lots du compte connecté : comptes et heures d'envoi, sans aucune
      // adresse (ni destinataire, ni contact, ni compte Gmail).
      'mes_lots_recents',
      // Plafond d'envois du jour du compte connecté et envois déjà engagés :
      // rien de plus que ce que RLS lui laisse lire, calculé par la règle du serveur.
      'mon_plafond_envois_du_jour',
      // Ne révèle que si le compte connecté est déjà en purge ; requis par la
      // politique restrictive du bucket CV.
      'my_cv_purge_in_progress',
      // Date de dernière visite : sept jours sans visite arrêtent le mode automatique.
      'note_visit',
      // Dire qu'on a postulé à une offre gardée de SON compte (045).
      'noter_offre_postulee',
      // Pause immédiate du mode automatique.
      'pause_auto_send',
      // Relance d'un lot interrompu de SON compte : ne reprend que ce qui n'est
      // jamais parti, et repasse par resume_applications puis
      // approve_send_batch (Gmail, adresse payée, plafond du jour).
      'relancer_lot',
      // « Préparer d'autres entreprises » : relève l'objectif de SA recherche
      // prête, dans le plafond de son offre, trois lancements par 24 h au plus.
      'relancer_preparation',
      'resolve_uncertain_send',
      'resume_applications',
      // Le candidat déclare la suite d'une candidature partie (réponse,
      // entretien…) : seule colonne touchée, statut d'envoi exigé.
      'set_application_followup',
      'update_application_draft',
    ],
    'la liste blanche du navigateur connecté a changé : toute ouverture doit être voulue',
  )
})
