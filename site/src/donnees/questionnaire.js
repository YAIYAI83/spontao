// Le questionnaire d'entrée : ce qu'il propose, et dans quel ordre.
//
// Les identifiants de secteur doivent exister, avec le même libellé, dans
// supabase/functions/_shared/secteurs.mjs — c'est là qu'ils deviennent des
// codes NAF. supabase/tests/questionnaire.test.mjs échoue au moindre écart.
//
// Deux sortes de domaines :
//   — transversaux : le métier existe dans tous les secteurs (un commercial
//     vend des machines, des médicaments ou des logiciels). On demande alors
//     dans quel secteur il veut travailler ;
//   — attachés à un secteur : le domaine désigne déjà les employeurs (une
//     aide-soignante travaille en santé). On propose alors les sous-secteurs.

export const CONTRATS = [
  { id: 'stage', libelle: 'Stage', detail: 'De quelques semaines à six mois' },
  { id: 'alternance', libelle: 'Alternance', detail: 'L’école et l’entreprise, en rythme' },
  { id: 'premier_emploi', libelle: 'Premier emploi', detail: 'CDI, CDD, premier poste' },
]

export const NIVEAUX = [
  { id: '3e_cap', libelle: '3e / CAP' },
  { id: 'bac', libelle: 'BAC' },
  { id: 'bac1', libelle: 'BAC+1' },
  { id: 'bac2', libelle: 'BAC+2' },
  { id: 'bac3', libelle: 'BAC+3' },
  { id: 'bac4', libelle: 'BAC+4' },
  { id: 'bac5', libelle: 'BAC+5' },
]

export const SECTEURS_GENERAUX = [
  { id: 'industrie', libelle: 'Industrie' },
  { id: 'sante_medical', libelle: 'Santé / médical' },
  { id: 'tech', libelle: 'Logiciel / numérique / télécoms' },
  { id: 'btp_immobilier', libelle: 'BTP / immobilier' },
  { id: 'agroalimentaire', libelle: 'Agroalimentaire' },
  { id: 'distribution', libelle: 'Commerce / distribution' },
  { id: 'banque_assurance', libelle: 'Banque / assurance' },
  { id: 'transport_logistique', libelle: 'Transport / logistique' },
  { id: 'energie_environnement', libelle: 'Énergie / environnement' },
  { id: 'automobile', libelle: 'Automobile / mobilité' },
  { id: 'conseil_services', libelle: 'Conseil / agences / services aux entreprises' },
  { id: 'tourisme_restauration', libelle: 'Tourisme / hôtellerie / restauration' },
  { id: 'culture_medias_sport', libelle: 'Culture / médias / sport' },
  { id: 'mode_luxe_cosmetique', libelle: 'Mode / luxe / cosmétique' },
  { id: 'associatif', libelle: 'Associations / économie sociale' },
]

export const SOUS_SECTEURS = {
  cabinets_juridiques: 'Cabinets d’avocats et études notariales',
  hopitaux_cliniques: 'Hôpitaux et cliniques',
  cabinets_sante: 'Cabinets médicaux et paramédicaux',
  pharmacies_laboratoires: 'Pharmacies et laboratoires',
  medico_social: 'Médico-social (EHPAD, handicap, aide à domicile, crèches)',
  gros_oeuvre: 'Construction et gros œuvre',
  second_oeuvre: 'Second œuvre (électricité, plomberie, finitions)',
  bureaux_etudes: 'Architecture et bureaux d’études',
  immobilier: 'Promotion et agences immobilières',
  hotels: 'Hôtels et hébergement',
  restaurants: 'Restaurants et cafés',
  traiteurs_collectivites: 'Traiteurs et restauration collective',
  voyages_loisirs: 'Agences de voyage et loisirs',
  agences_design_pub: 'Agences de design et de publicité',
  audiovisuel_jeux: 'Audiovisuel, cinéma et jeux vidéo',
  edition_presse: 'Édition et presse',
  spectacle_culture: 'Spectacle, musées et lieux culturels',
  formation_continue: 'Organismes de formation',
  enseignement: 'Écoles et enseignement',
  animation_soutien: 'Animation, loisirs et soutien scolaire',
  agriculture: 'Exploitations agricoles',
  paysage: 'Paysage et espaces verts',
  eau_dechets: 'Eau, déchets et dépollution',
  etudes_environnement: 'Bureaux d’études environnement',
}

export const FAMILLES = [
  {
    id: 'commerce',
    libelle: 'Commerce / Vente',
    transverse: true,
    metiers: ['Commercial', 'Business developer', 'Technico-commercial', 'Chargé d’affaires', 'Conseiller de vente', 'Assistant commercial'],
  },
  {
    id: 'marketing',
    libelle: 'Marketing / Communication',
    transverse: true,
    metiers: ['Chargé de communication', 'Chargé de marketing digital', 'Community manager', 'Assistant chef de produit', 'Chargé d’événementiel', 'Chargé de relations presse'],
  },
  {
    id: 'numerique',
    libelle: 'Informatique / Numérique',
    transverse: true,
    metiers: ['Développeur web', 'Développeur logiciel', 'Technicien support', 'Administrateur systèmes et réseaux', 'Data analyst', 'Chef de projet digital'],
  },
  {
    id: 'gestion',
    libelle: 'Gestion / Comptabilité / Finance',
    transverse: true,
    metiers: ['Assistant comptable', 'Comptable', 'Contrôleur de gestion', 'Assistant de gestion', 'Chargé de clientèle bancaire'],
  },
  {
    id: 'rh',
    libelle: 'Ressources humaines',
    transverse: true,
    metiers: ['Chargé de recrutement', 'Assistant RH', 'Gestionnaire de paie', 'Chargé de formation'],
  },
  {
    id: 'administratif',
    libelle: 'Administratif / Assistanat',
    transverse: true,
    metiers: ['Assistant administratif', 'Assistant de direction', 'Office manager', 'Chargé d’accueil'],
  },
  {
    id: 'logistique',
    libelle: 'Logistique / Achats',
    transverse: true,
    metiers: ['Assistant logistique', 'Gestionnaire de stocks', 'Approvisionneur', 'Acheteur', 'Agent de transit'],
  },
  {
    id: 'ingenierie',
    libelle: 'Ingénierie / Industrie / Technique',
    transverse: true,
    metiers: ['Technicien de maintenance', 'Technicien qualité', 'Technicien méthodes', 'Dessinateur projeteur', 'Électrotechnicien', 'Ingénieur production'],
  },
  {
    id: 'droit',
    libelle: 'Droit / Juridique',
    transverse: true,
    // Un juriste travaille en entreprise, dans tous les secteurs — ou en cabinet.
    extras: ['cabinets_juridiques'],
    metiers: ['Assistant juridique', 'Juriste', 'Clerc de notaire', 'Paralegal'],
  },
  {
    id: 'btp',
    libelle: 'BTP / Bâtiment',
    transverse: false,
    sousSecteurs: ['gros_oeuvre', 'second_oeuvre', 'bureaux_etudes', 'immobilier'],
    metiers: ['Conducteur de travaux', 'Électricien', 'Plombier chauffagiste', 'Technicien bureau d’études', 'Métreur', 'Négociateur immobilier'],
  },
  {
    id: 'sante',
    libelle: 'Santé / Social',
    transverse: false,
    sousSecteurs: ['hopitaux_cliniques', 'cabinets_sante', 'pharmacies_laboratoires', 'medico_social'],
    metiers: ['Aide-soignant', 'Secrétaire médical', 'Préparateur en pharmacie', 'Accompagnant éducatif et social', 'Auxiliaire de puériculture', 'Assistant dentaire'],
  },
  {
    id: 'hotellerie',
    libelle: 'Hôtellerie / Restauration / Tourisme',
    transverse: false,
    sousSecteurs: ['hotels', 'restaurants', 'traiteurs_collectivites', 'voyages_loisirs'],
    metiers: ['Commis de cuisine', 'Serveur', 'Réceptionniste', 'Barman', 'Conseiller voyage'],
  },
  {
    id: 'creation',
    libelle: 'Arts / Culture / Design',
    transverse: false,
    sousSecteurs: ['agences_design_pub', 'audiovisuel_jeux', 'edition_presse', 'spectacle_culture'],
    metiers: ['Graphiste', 'Designer UX/UI', 'Monteur vidéo', 'Assistant de production', 'Chargé de médiation culturelle'],
  },
  {
    id: 'education',
    libelle: 'Enseignement / Formation / Animation',
    transverse: false,
    sousSecteurs: ['formation_continue', 'enseignement', 'animation_soutien'],
    metiers: ['Assistant pédagogique', 'Formateur', 'Animateur', 'Conseiller en formation', 'Éducateur'],
  },
  {
    id: 'environnement',
    libelle: 'Environnement / Agriculture',
    transverse: false,
    sousSecteurs: ['agriculture', 'paysage', 'eau_dechets', 'etudes_environnement'],
    metiers: ['Technicien environnement', 'Paysagiste', 'Ouvrier agricole', 'Conseiller agricole', 'Chargé d’études environnement'],
  },
]

/** Taille de l'entreprise entière, selon sa tranche déclarée au registre. */
export const TAILLES = [
  { id: 'toutes', libelle: 'Peu importe' },
  { id: 'pme', libelle: 'Moins de 250 salariés' },
  { id: 'grandes', libelle: '250 salariés et plus' },
]

/**
 * Les secteurs à proposer pour les domaines cochés : les secteurs généraux dès
 * qu'un domaine transversal est choisi, puis les sous-secteurs propres à chaque
 * domaine. Sans doublon, dans un ordre stable.
 */
export function secteursProposes(idsFamilles = []) {
  const familles = FAMILLES.filter((f) => idsFamilles.includes(f.id))
  const proposes = []
  const ajouter = (id, libelle) => {
    if (!proposes.some((s) => s.id === id)) proposes.push({ id, libelle })
  }
  if (familles.some((f) => f.transverse)) {
    for (const f of familles) for (const id of f.extras ?? []) ajouter(id, SOUS_SECTEURS[id])
    for (const s of SECTEURS_GENERAUX) ajouter(s.id, s.libelle)
  }
  for (const f of familles) for (const id of f.sousSecteurs ?? []) ajouter(id, SOUS_SECTEURS[id])
  return proposes
}

/**
 * « Peu importe » : aucun filtre de secteur si un domaine transversal est
 * choisi (toutes les entreprises employeuses de la zone), sinon tous les
 * sous-secteurs des domaines choisis — une aide-soignante ne doit pas se voir
 * proposer un garage.
 */
export function secteursPeuImporte(idsFamilles = []) {
  const familles = FAMILLES.filter((f) => idsFamilles.includes(f.id))
  if (familles.length === 0 || familles.some((f) => f.transverse)) return []
  return [...new Set(familles.flatMap((f) => f.sousSecteurs ?? []))]
}

/** Métiers suggérés pour les domaines cochés, sans doublon. */
export function metiersProposes(idsFamilles = []) {
  return [...new Set(FAMILLES.filter((f) => idsFamilles.includes(f.id)).flatMap((f) => f.metiers))]
}
