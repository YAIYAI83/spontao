// Secteurs d'entreprise proposés par le questionnaire, traduits en codes
// d'activité officiels (NAF rév. 2) pour l'API Recherche d'Entreprises.
//
// Pourquoi ce fichier existe. L'ancienne recherche envoyait « métier + secteur »
// en texte libre : l'API cherche alors ces mots dans les NOMS d'entreprises, si
// bien que « commercial » trouvait les sociétés qui s'appellent « … Commercial ».
// Le métier ne dit rien de l'entreprise ; c'est le secteur qui la désigne. Un
// commercial « dans le médical » vise des laboratoires, des fabricants de
// matériel médical, des grossistes pharmaceutiques — c'est-à-dire des codes NAF.
//
// Règles de construction, vérifiées par supabase/tests/questionnaire.test.mjs :
//   — chaque code écrit ici figure dans naf-rev2.json, la liste officielle
//     renvoyée par l'API elle-même le 23 septembre 2026 ;
//   — une division (« 41 ») s'étend à tous ses codes officiels, jamais à des
//     codes devinés ;
//   — une exclusion est toujours justifiée en commentaire.
//
// Le navigateur n'envoie que des identifiants de secteur ; la traduction en
// codes se fait ici, côté serveur.
import officiel from './naf-rev2.json' with { type: 'json' }

const NAF = officiel.codes

// Entreprises qui emploient au moins une personne (tranches INSEE « 01 » à
// « 53 »). Les structures sans salarié — SCI, holdings, indépendants — ne
// peuvent pas accueillir un stagiaire ou un alternant : il faut un tuteur.
// Valeurs relevées dans le message d'erreur de l'API, le 23 septembre 2026.
export const TRANCHES_AVEC_SALARIES = Object.freeze([
  '01', '02', '03', '11', '12', '21', '22', '31', '32', '41', '42', '51', '52', '53',
])

const divisions = (debut, fin) =>
  Array.from({ length: fin - debut + 1 }, (_, i) => String(debut + i).padStart(2, '0'))

export const SECTEURS = Object.freeze({
  // — Secteurs généraux : pour les métiers qui existent partout (commercial,
  //   marketing, comptabilité, RH, informatique, logistique…). —
  industrie: {
    libelle: 'Industrie',
    // Fabrication hors alimentaire : l'agroalimentaire a son propre secteur.
    divisions: divisions(13, 33),
  },
  agroalimentaire: {
    libelle: 'Agroalimentaire',
    divisions: ['10', '11'],
    // Charcuterie, cuisson de pain, boulangerie et pâtisserie artisanales :
    // l'INSEE les range dans l'industrie, mais ce sont des commerces de
    // quartier, pas les employeurs qu'on vise sous ce nom.
    exclus: ['10.13B', '10.71B', '10.71C', '10.71D'],
  },
  sante_medical: {
    libelle: 'Santé / médical',
    codes: [
      '21.10Z', '21.20Z', // industrie pharmaceutique
      '26.60Z', // équipements d'irradiation médicale et électromédicaux
      '32.50A', // matériel médico-chirurgical et dentaire
      '46.46Z', // commerce de gros de produits pharmaceutiques
      '47.74Z', // commerce de détail d'articles médicaux et orthopédiques
      '72.11Z', // recherche en biotechnologie
      '86.10Z', // activités hospitalières
      '86.90B', // laboratoires d'analyses médicales
    ],
  },
  tech: {
    libelle: 'Logiciel / numérique / télécoms',
    divisions: ['61'],
    codes: [
      '58.21Z', '58.29A', '58.29B', '58.29C', // édition de logiciels et de jeux
      '62.01Z', '62.02A', '62.02B', '62.03Z', '62.09Z', // programmation, conseil
      '63.11Z', '63.12Z', // hébergement, portails
    ],
  },
  btp_immobilier: {
    libelle: 'BTP / immobilier',
    divisions: ['41', '42', '43', '68'],
    codes: ['71.11Z', '71.12B'], // architecture, ingénierie
  },
  banque_assurance: {
    libelle: 'Banque / assurance',
    divisions: ['64', '65', '66'],
    // Sociétés holding : aucune activité bancaire, et presque jamais de salarié.
    exclus: ['64.20Z'],
  },
  distribution: {
    libelle: 'Commerce / distribution',
    divisions: ['46', '47'],
    // Commerce sur les marchés : étals, pas d'équipe à rejoindre.
    exclus: ['47.81Z', '47.82Z', '47.89Z'],
  },
  transport_logistique: {
    libelle: 'Transport / logistique',
    divisions: divisions(49, 53),
  },
  energie_environnement: {
    libelle: 'Énergie / environnement',
    divisions: divisions(35, 39),
  },
  tourisme_restauration: {
    libelle: 'Tourisme / hôtellerie / restauration',
    divisions: ['55', '56', '79'],
  },
  culture_medias_sport: {
    libelle: 'Culture / médias / sport',
    divisions: ['59', '60', '90', '91', '93'],
    codes: ['58.11Z', '58.13Z', '58.14Z', '58.19Z'], // édition de livres et presse
  },
  conseil_services: {
    libelle: 'Conseil / agences / services aux entreprises',
    codes: [
      '69.20Z', // expertise comptable
      '70.21Z', '70.22Z', // conseil en relations publiques, conseil aux affaires
      '73.11Z', '73.12Z', '73.20Z', // publicité, régie, études de marché
      '74.10Z', // design
      '74.90B', // activités spécialisées, scientifiques et techniques diverses
      '78.10Z', // agences de placement
      '82.11Z', '82.30Z', // services administratifs, organisation de salons
    ],
  },
  automobile: {
    libelle: 'Automobile / mobilité',
    divisions: ['45'],
    codes: [
      '29.10Z', '29.20Z', '29.31Z', '29.32Z', // construction automobile, équipementiers
      '77.11A', '77.11B', // location de véhicules
    ],
  },
  mode_luxe_cosmetique: {
    libelle: 'Mode / luxe / cosmétique',
    divisions: ['14', '15'],
    codes: [
      '20.42Z', // parfums et produits de toilette
      '32.12Z', '32.13Z', // joaillerie, bijouterie fantaisie
      '46.16Z', '46.42Z', '46.45Z', '46.48Z', // commerce de gros spécialisé
      '47.71Z', '47.72A', '47.72B', '47.75Z', '47.77Z', // commerce de détail spécialisé
    ],
  },
  associatif: {
    libelle: 'Associations / économie sociale',
    codes: ['88.99A', '88.99B', '94.99Z'],
  },

  // — Sous-secteurs : pour les métiers attachés à un secteur précis. —
  cabinets_juridiques: {
    libelle: 'Cabinets d’avocats et études notariales',
    codes: ['69.10Z'],
  },
  hopitaux_cliniques: {
    libelle: 'Hôpitaux et cliniques',
    codes: ['86.10Z'],
  },
  cabinets_sante: {
    libelle: 'Cabinets médicaux et paramédicaux',
    codes: ['86.21Z', '86.22A', '86.22B', '86.22C', '86.23Z', '86.90D', '86.90E', '86.90F'],
  },
  pharmacies_laboratoires: {
    libelle: 'Pharmacies et laboratoires',
    codes: ['47.73Z', '86.90B', '21.10Z', '21.20Z', '46.46Z'],
  },
  medico_social: {
    libelle: 'Médico-social (EHPAD, handicap, aide à domicile, crèches)',
    divisions: ['87', '88'],
  },
  gros_oeuvre: {
    libelle: 'Construction et gros œuvre',
    divisions: ['42'],
    codes: [
      '41.20A', '41.20B', '43.11Z', '43.12A', '43.12B', '43.13Z',
      '43.91A', '43.91B', '43.99A', '43.99B', '43.99C', '43.99D', '43.99E',
    ],
  },
  second_oeuvre: {
    libelle: 'Second œuvre (électricité, plomberie, finitions)',
    codes: [
      '43.21A', '43.21B', '43.22A', '43.22B', '43.29A', '43.29B',
      '43.31Z', '43.32A', '43.32B', '43.32C', '43.33Z', '43.34Z', '43.39Z',
    ],
  },
  bureaux_etudes: {
    libelle: 'Architecture et bureaux d’études',
    codes: ['71.11Z', '71.12A', '71.12B'],
  },
  immobilier: {
    libelle: 'Promotion et agences immobilières',
    divisions: ['68'],
    codes: ['41.10A', '41.10B', '41.10C', '41.10D'],
  },
  hotels: {
    libelle: 'Hôtels et hébergement',
    divisions: ['55'],
  },
  restaurants: {
    libelle: 'Restaurants et cafés',
    codes: ['56.10A', '56.10B', '56.10C', '56.30Z'],
  },
  traiteurs_collectivites: {
    libelle: 'Traiteurs et restauration collective',
    codes: ['56.21Z', '56.29A', '56.29B'],
  },
  voyages_loisirs: {
    libelle: 'Agences de voyage et loisirs',
    divisions: ['79'],
    codes: ['93.21Z', '93.29Z'],
  },
  agences_design_pub: {
    libelle: 'Agences de design et de publicité',
    codes: ['73.11Z', '73.12Z', '74.10Z', '74.20Z'],
  },
  audiovisuel_jeux: {
    libelle: 'Audiovisuel, cinéma et jeux vidéo',
    divisions: ['59', '60'],
    codes: ['58.21Z'],
  },
  edition_presse: {
    libelle: 'Édition et presse',
    codes: ['58.11Z', '58.13Z', '58.14Z', '58.19Z'],
  },
  spectacle_culture: {
    libelle: 'Spectacle, musées et lieux culturels',
    divisions: ['90', '91'],
  },
  formation_continue: {
    libelle: 'Organismes de formation',
    codes: ['85.53Z', '85.59A', '85.59B', '85.60Z'],
  },
  enseignement: {
    libelle: 'Écoles et enseignement',
    codes: ['85.10Z', '85.20Z', '85.31Z', '85.32Z', '85.41Z', '85.42Z'],
  },
  animation_soutien: {
    libelle: 'Animation, loisirs et soutien scolaire',
    codes: ['85.51Z', '85.52Z', '93.29Z'],
  },
  agriculture: {
    libelle: 'Exploitations agricoles',
    divisions: ['01', '02', '03'],
  },
  paysage: {
    libelle: 'Paysage et espaces verts',
    codes: ['81.30Z'],
  },
  eau_dechets: {
    libelle: 'Eau, déchets et dépollution',
    divisions: divisions(36, 39),
  },
  etudes_environnement: {
    libelle: 'Bureaux d’études environnement',
    codes: ['71.12B', '71.20B', '72.19Z', '74.90B'],
  },
})

/** Codes NAF officiels d'un seul secteur, divisions étendues, exclusions retirées. */
export function codesDuSecteur(id) {
  // hasOwn, et non une simple lecture : « __proto__ » ou « constructor »
  // viennent du navigateur et désignent sinon des propriétés héritées.
  if (typeof id !== 'string' || !Object.hasOwn(SECTEURS, id)) return []
  const secteur = SECTEURS[id]
  const codes = new Set()
  for (const division of secteur.divisions ?? []) {
    for (const code of NAF) if (code.startsWith(`${division}.`)) codes.add(code)
  }
  for (const code of secteur.codes ?? []) if (NAF.includes(code)) codes.add(code)
  for (const code of secteur.exclus ?? []) codes.delete(code)
  return [...codes].sort()
}

/**
 * Union des codes des secteurs choisis. Les identifiants inconnus sont ignorés :
 * ils viennent du navigateur, et un identifiant forgé ne doit ni planter la
 * recherche ni y introduire un code.
 */
export function codesNafPourSecteurs(ids = []) {
  const codes = new Set()
  for (const id of new Set(ids)) for (const code of codesDuSecteur(id)) codes.add(code)
  return [...codes].sort()
}

/** Le premier secteur choisi qui contient ce code : sert à expliquer le résultat. */
export function secteurDuCode(code, ids = []) {
  for (const id of ids) {
    if (codesDuSecteur(id).includes(code)) return { id, libelle: SECTEURS[id].libelle }
  }
  return null
}

export const CODES_NAF_OFFICIELS = Object.freeze([...NAF])
