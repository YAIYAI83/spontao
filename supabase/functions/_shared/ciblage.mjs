// Ciblage par métier : quelles entreprises viser quand la personne n'a pas
// choisi de secteur (« Peu importe »).
//
// Pourquoi ce fichier existe. Sans secteur, la recherche prenait toutes les
// entreprises employeuses de la zone : un administrateur systèmes recevait un
// Lidl et des pompes funèbres. Or le métier dit où chercher. La méthode est
// celle qui a réellement servi à trouver une alternance en septembre 2026 (201
// candidatures relues) : viser d'une part les entreprises dont c'est le métier
// (sociétés de services informatiques pour un administrateur systèmes), d'autre
// part les structures qui emploient ce métier en interne et ont la taille pour
// le faire (hôpitaux, industrie, recherche, énergie… à partir de 50 salariés).
//
// Chaque cible est un groupe de codes NAF officiels avec un libellé : c'est ce
// libellé, et la taille déclarée au registre, qui expliquent le résultat.
// Rien n'est deviné sur l'entreprise. Les codes sont vérifiés contre
// naf-rev2.json par supabase/tests/ciblage.test.mjs.
import officiel from './naf-rev2.json' with { type: 'json' }

const NAF = officiel.codes

// Tranches INSEE dans l'ordre croissant. « 00 » (aucun salarié) et « NN »
// (non déclaré) ne sont jamais visés.
const TRANCHES = ['01', '02', '03', '11', '12', '21', '22', '31', '32', '41', '42', '51', '52', '53']

/** Tranches à partir d'un seuil : « 21 » = 50 salariés et plus. */
export function tranchesDes(seuil = '01') {
  const debut = TRANCHES.indexOf(seuil)
  if (debut < 0) throw new TypeError(`tranche_inconnue:${seuil}`)
  return TRANCHES.slice(debut)
}

export const LIBELLES_TRANCHES = Object.freeze({
  '01': '1 à 2 salariés',
  '02': '3 à 5 salariés',
  '03': '6 à 9 salariés',
  '11': '10 à 19 salariés',
  '12': '20 à 49 salariés',
  '21': '50 à 99 salariés',
  '22': '100 à 199 salariés',
  '31': '200 à 249 salariés',
  '32': '250 à 499 salariés',
  '41': '500 à 999 salariés',
  '42': '1 000 à 1 999 salariés',
  '51': '2 000 à 4 999 salariés',
  '52': '5 000 à 9 999 salariés',
  '53': '10 000 salariés et plus',
})

const divisions = (...ids) => NAF.filter((code) => ids.some((id) => code.startsWith(`${id}.`)))
const plage = (debut, fin) =>
  divisions(...Array.from({ length: fin - debut + 1 }, (_, i) => String(debut + i).padStart(2, '0')))

// — Les groupes de cibles, réutilisés d'un métier à l'autre. —
export const GROUPES = Object.freeze({
  services_informatiques: {
    libelle: 'Services informatiques et infogérance',
    codes: ['62.02A', '62.02B', '62.03Z', '62.09Z', '63.11Z'],
  },
  telecoms: { libelle: 'Opérateurs télécoms et réseaux', codes: divisions('61') },
  editeurs_logiciels: { libelle: 'Éditeurs de logiciels', codes: ['58.21Z', '58.29A', '58.29B', '58.29C'] },
  developpement: { libelle: 'Développement informatique', codes: ['62.01Z', '63.12Z'] },
  hopitaux: { libelle: 'Hôpitaux, cliniques et laboratoires', codes: ['86.10Z', '86.90B'] },
  recherche: {
    libelle: 'Recherche et enseignement supérieur',
    codes: ['72.11Z', '72.19Z', '72.20Z', '85.42Z'],
  },
  // L'industrie en familles : d'un seul bloc, l'API ne rendait que les réseaux
  // nationaux et un sous-traitant aéronautique local restait introuvable.
  agroalimentaire: { libelle: 'Industrie agroalimentaire', codes: plage(10, 11) },
  industrie_legere: { libelle: 'Textile, bois, papier et imprimerie', codes: plage(13, 18) },
  chimie: { libelle: 'Chimie, pharmacie, plasturgie et matériaux', codes: plage(19, 23) },
  metallurgie: { libelle: 'Métallurgie et travail des métaux', codes: plage(24, 25) },
  electronique: { libelle: 'Électronique et équipements électriques', codes: plage(26, 27) },
  machines: { libelle: 'Fabrication de machines', codes: divisions('28') },
  construction_transport: { libelle: 'Automobile, naval, ferroviaire et aéronautique', codes: plage(29, 30) },
  industrie_autre: { libelle: 'Autres industries et maintenance industrielle', codes: plage(31, 33) },
  energie_eau: { libelle: 'Énergie, eau et environnement', codes: [...plage(35, 36), ...divisions('38')] },
  logistique: {
    libelle: 'Transport et logistique',
    codes: ['49.10Z', '49.41A', '49.41B', '52.10A', '52.10B', '52.24A', '52.24B', '52.29A', '52.29B'],
  },
  banque_assurance: {
    libelle: 'Banque et assurance',
    // Sociétés holding (64.20Z) écartées : ni activité bancaire, ni équipe.
    codes: ['64.19Z', '64.92Z', '65.11Z', '65.12Z', '65.20Z', '66.12Z', '66.19B', '66.22Z'],
  },
  logement: { libelle: 'Bailleurs et gestion immobilière', codes: ['68.20A', '68.32A'] },
  ingenierie: { libelle: 'Ingénierie et bureaux d’études', codes: ['71.11Z', '71.12A', '71.12B', '71.20B'] },
  grossistes: {
    libelle: 'Commerce de gros (vente aux entreprises)',
    // Les intermédiaires du commerce (46.1x) sont surtout des agents seuls.
    codes: divisions('46').filter((code) => !code.startsWith('46.1')),
  },
  automobile: { libelle: 'Automobile (concessions et équipement)', codes: ['45.11Z', '45.19Z', '45.31Z', '45.32Z'] },
  // Pour vendre en boutique : les concessions seulement. Les centres
  // d'entretien et de pièces (45.32Z : Norauto, Carglass) sont des ateliers.
  concessions: { libelle: 'Concessions automobiles', codes: ['45.11Z', '45.19Z'] },
  // 77.40Z (gestion de marques et de franchises) écarté : ce sont des têtes de
  // réseau, pas des loueurs.
  location: { libelle: 'Location de matériel et de véhicules', codes: divisions('77').filter((code) => code !== '77.40Z') },
  services_entreprises: {
    libelle: 'Services aux entreprises',
    codes: ['70.22Z', '74.90B', '80.10Z', '81.21Z', '82.11Z', '82.19Z', '82.20Z', '82.30Z', '82.99Z'],
  },
  commerce_detail: {
    libelle: 'Commerce de détail',
    // Marchés et vente à distance écartés : pas de boutique où vendre.
    codes: divisions('47').filter((code) => !['47.81Z', '47.82Z', '47.89Z', '47.91A', '47.91B'].includes(code)),
  },
  comptabilite: { libelle: 'Cabinets d’expertise comptable', codes: ['69.20Z'] },
  agences_communication: {
    libelle: 'Agences de communication, publicité et études',
    codes: ['70.21Z', '73.11Z', '73.12Z', '73.20Z'],
  },
  medias: { libelle: 'Médias, édition et audiovisuel', codes: [...divisions('59', '60'), '58.11Z', '58.13Z', '58.14Z', '58.19Z'] },
  tourisme: { libelle: 'Tourisme, hôtellerie et loisirs', codes: [...divisions('55', '79'), '93.21Z', '93.29Z'] },
  emploi: { libelle: 'Agences d’emploi, d’intérim et de recrutement', codes: divisions('78') },
  formation: { libelle: 'Organismes de formation', codes: ['85.59A', '85.59B', '85.60Z'] },
  btp: { libelle: 'Bâtiment et travaux publics', codes: divisions('41', '42', '43') },
  juridique: { libelle: 'Cabinets d’avocats et études notariales', codes: ['69.10Z'] },
  entreposage: {
    libelle: 'Entreposage, transport de fret et commission',
    codes: ['49.41A', '49.41B', '52.10A', '52.10B', '52.24A', '52.24B', '52.29A', '52.29B'],
  },
})

// Un « bassin » : des groupes, un seuil de taille et un nombre de pages de 25.
// Un bassin « local » exige la preuve d'un site sur place (voir
// retenirSiteLocal) : ses pages sont donc filtrées, et on en lit davantage.
const bassin = (groupes, seuil, pages, local = false) => ({ groupes, seuil, pages, local })

// Les structures qui emploient ce métier en interne : assez grandes pour avoir
// le service, dans des secteurs où il existe sur place — pas une supérette
// d'une grande enseigne dont le siège est à 800 km.
const INDUSTRIE = ['chimie', 'metallurgie', 'electronique', 'machines', 'construction_transport']
const INDUSTRIE_LARGE = ['agroalimentaire', 'industrie_legere', ...INDUSTRIE, 'industrie_autre']
const INTERNES_SI = ['hopitaux', 'recherche', ...INDUSTRIE, 'energie_eau', 'logistique', 'banque_assurance', 'logement']
const GRANDES_STRUCTURES = [...INDUSTRIE_LARGE, 'logistique', 'energie_eau', 'banque_assurance', 'hopitaux', 'grossistes']

export const CIBLAGES = Object.freeze({
  systemes: {
    libelle: 'Systèmes, réseaux et support',
    bassins: [
      // Dès 10 salariés quand l'informatique est le métier : le tuteur existe.
      bassin(['services_informatiques'], '11', 2),
      // Ailleurs, dès 50 salariés sur le site : seuil où un service
      // informatique interne devient probable. Les télécoms y sont aussi :
      // sans preuve de site, on ne récolte que leurs boutiques.
      bassin(['telecoms', ...INTERNES_SI], '21', 2, true),
    ],
    seuilSecteurs: '21',
  },
  developpement: {
    libelle: 'Développement',
    bassins: [
      bassin(['developpement', 'services_informatiques', 'editeurs_logiciels'], '11', 3),
      bassin([...INDUSTRIE, 'banque_assurance', 'energie_eau', 'logistique'], '22', 4, true),
    ],
    seuilSecteurs: '12',
  },
  donnees: {
    libelle: 'Données',
    bassins: [
      bassin(['services_informatiques', 'editeurs_logiciels', 'developpement'], '11', 2),
      bassin(['banque_assurance', ...INDUSTRIE, 'logistique', 'energie_eau', 'hopitaux'], '22', 4, true),
    ],
    seuilSecteurs: '22',
  },
  projet_digital: {
    libelle: 'Projets numériques',
    bassins: [
      bassin(['agences_communication', 'developpement', 'services_informatiques'], '03', 3),
      bassin(['banque_assurance', ...INDUSTRIE_LARGE, 'tourisme'], '22', 4, true),
    ],
    seuilSecteurs: '21',
  },
  vente_entreprises: {
    libelle: 'Vente aux entreprises',
    bassins: [
      bassin(['grossistes'], '11', 2),
      bassin([...INDUSTRIE_LARGE, 'services_entreprises', 'location', 'automobile'], '11', 2),
    ],
    seuilSecteurs: '11',
  },
  vente_boutique: {
    libelle: 'Vente en boutique',
    bassins: [
      bassin(['commerce_detail'], '02', 3),
      bassin(['concessions'], '03', 1),
    ],
    seuilSecteurs: '02',
  },
  communication: {
    libelle: 'Communication et marketing',
    bassins: [
      bassin(['agences_communication', 'medias'], '01', 2),
      bassin([...INDUSTRIE_LARGE, 'grossistes', 'tourisme'], '21', 4, true),
    ],
    seuilSecteurs: '12',
  },
  produit: {
    libelle: 'Marketing produit',
    bassins: [bassin([...INDUSTRIE_LARGE, 'grossistes'], '21', 4, true)],
    seuilSecteurs: '21',
  },
  comptabilite: {
    libelle: 'Comptabilité',
    bassins: [
      bassin(['comptabilite'], '03', 2),
      bassin([...INDUSTRIE_LARGE, 'grossistes', 'btp', 'logistique', 'services_entreprises'], '12', 2),
    ],
    seuilSecteurs: '12',
  },
  controle_gestion: {
    libelle: 'Contrôle de gestion',
    bassins: [bassin(GRANDES_STRUCTURES, '22', 4, true)],
    seuilSecteurs: '22',
  },
  banque: {
    libelle: 'Banque et assurance',
    bassins: [bassin(['banque_assurance'], '03', 4)],
    seuilSecteurs: '03',
  },
  recrutement: {
    libelle: 'Recrutement',
    bassins: [
      bassin(['emploi'], '01', 2),
      bassin(GRANDES_STRUCTURES, '22', 4, true),
    ],
    seuilSecteurs: '22',
  },
  ressources_humaines: {
    libelle: 'Ressources humaines',
    bassins: [
      bassin(['emploi', 'comptabilite'], '03', 1),
      bassin([...GRANDES_STRUCTURES, 'btp'], '22', 4, true),
    ],
    seuilSecteurs: '22',
  },
  formation: {
    libelle: 'Formation',
    bassins: [
      bassin(['formation'], '01', 2),
      bassin(GRANDES_STRUCTURES, '22', 4, true),
    ],
    seuilSecteurs: '22',
  },
  logistique: {
    libelle: 'Logistique',
    bassins: [
      bassin(['entreposage'], '11', 2),
      bassin([...INDUSTRIE_LARGE, 'grossistes', 'hopitaux'], '21', 2, true),
    ],
    seuilSecteurs: '12',
  },
  achats: {
    libelle: 'Achats',
    bassins: [bassin([...INDUSTRIE_LARGE, 'grossistes', 'btp', 'energie_eau', 'hopitaux'], '21', 2, true)],
    seuilSecteurs: '21',
  },
  industrie: {
    libelle: 'Technique et production',
    bassins: [
      bassin([...INDUSTRIE_LARGE, 'energie_eau'], '12', 2, true),
      bassin(['ingenierie'], '11', 2),
    ],
    seuilSecteurs: '12',
  },
  juridique: {
    libelle: 'Juridique',
    bassins: [
      bassin(['juridique'], '03', 2),
      bassin(['banque_assurance', ...INDUSTRIE_LARGE, 'logement', 'emploi'], '22', 2, true),
    ],
    seuilSecteurs: '22',
  },
  cabinet_juridique: {
    libelle: 'Études et cabinets',
    bassins: [bassin(['juridique'], '02', 4)],
    seuilSecteurs: '02',
  },
  administratif: {
    libelle: 'Administratif',
    bassins: [
      bassin(['services_entreprises', 'comptabilite', 'ingenierie', 'btp'], '11', 2),
      bassin([...INDUSTRIE_LARGE, 'logistique', 'grossistes', 'hopitaux'], '12', 2),
    ],
    seuilSecteurs: '11',
  },
})

// — Du métier au ciblage. Les métiers sont ceux du questionnaire ; un métier
//   tapé librement retombe sur le ciblage de son domaine. —
const PAR_METIER = {
  'developpeur web': 'developpement',
  'developpeur logiciel': 'developpement',
  'technicien support': 'systemes',
  'administrateur systemes et reseaux': 'systemes',
  'data analyst': 'donnees',
  'chef de projet digital': 'projet_digital',
  commercial: 'vente_entreprises',
  'business developer': 'vente_entreprises',
  'technico-commercial': 'vente_entreprises',
  "charge d'affaires": 'vente_entreprises',
  'conseiller de vente': 'vente_boutique',
  'assistant commercial': 'vente_entreprises',
  'charge de communication': 'communication',
  'charge de marketing digital': 'communication',
  'community manager': 'communication',
  'assistant chef de produit': 'produit',
  "charge d'evenementiel": 'communication',
  'charge de relations presse': 'communication',
  'assistant comptable': 'comptabilite',
  comptable: 'comptabilite',
  'controleur de gestion': 'controle_gestion',
  'assistant de gestion': 'comptabilite',
  'charge de clientele bancaire': 'banque',
  'charge de recrutement': 'recrutement',
  'assistant rh': 'ressources_humaines',
  'gestionnaire de paie': 'ressources_humaines',
  'charge de formation': 'formation',
  'assistant administratif': 'administratif',
  'assistant de direction': 'administratif',
  'office manager': 'administratif',
  "charge d'accueil": 'administratif',
  'assistant logistique': 'logistique',
  'gestionnaire de stocks': 'logistique',
  approvisionneur: 'logistique',
  acheteur: 'achats',
  'agent de transit': 'logistique',
  'technicien de maintenance': 'industrie',
  'technicien qualite': 'industrie',
  'technicien methodes': 'industrie',
  'dessinateur projeteur': 'industrie',
  electrotechnicien: 'industrie',
  'ingenieur production': 'industrie',
  'assistant juridique': 'juridique',
  juriste: 'juridique',
  'clerc de notaire': 'cabinet_juridique',
  paralegal: 'cabinet_juridique',
}

const PAR_FAMILLE = {
  numerique: 'systemes',
  commerce: 'vente_entreprises',
  marketing: 'communication',
  gestion: 'comptabilite',
  rh: 'ressources_humaines',
  administratif: 'administratif',
  logistique: 'logistique',
  ingenierie: 'industrie',
  droit: 'juridique',
}

export function normaliserMetier(valeur) {
  return String(valeur || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/** Le ciblage du premier métier reconnu, sinon celui du premier domaine. */
export function ciblagePour({ metiers = [], familles = [] } = {}) {
  for (const metier of metiers) {
    const id = PAR_METIER[normaliserMetier(metier)]
    if (id) return { id, ...CIBLAGES[id] }
  }
  for (const famille of familles) {
    const id = typeof famille === 'string' && Object.hasOwn(PAR_FAMILLE, famille) ? PAR_FAMILLE[famille] : null
    if (id) return { id, ...CIBLAGES[id] }
  }
  return null
}

/**
 * Le ciblage de TOUS les métiers reconnus (trois au plus au questionnaire).
 * `ciblagePour` ne garde que le premier : il sert à choisir un service à qui
 * écrire. Pour chercher des entreprises, ignorer les suivants rendait à un
 * « commercial, conseiller de vente » dix boutiques sur cent (mesure du
 * 09/10/2026). Ici les bassins de chaque métier alternent. Un groupe déjà lu,
 * avec des conditions au moins aussi larges, n'est pas redemandé à l'API.
 */
export function ciblageDesMetiers({ metiers = [], familles = [] } = {}) {
  const ids = [...new Set(metiers.map((metier) => PAR_METIER[normaliserMetier(metier)]).filter(Boolean))]
  if (ids.length < 2) return ciblagePour({ metiers, familles })
  const bassins = []
  const lus = []
  const profondeur = Math.max(...ids.map((id) => CIBLAGES[id].bassins.length))
  for (let rang = 0; rang < profondeur; rang += 1) {
    for (const id of ids) {
      const source = CIBLAGES[id].bassins[rang]
      if (!source) continue
      const seuil = TRANCHES.indexOf(source.seuil)
      const groupes = source.groupes.filter((groupe) => !lus.some((lu) => (
        lu.groupe === groupe && lu.seuil <= seuil && (!lu.local || source.local)
      )))
      if (!groupes.length) continue
      for (const groupe of groupes) lus.push({ groupe, seuil, local: source.local })
      bassins.push({ ...source, groupes })
    }
  }
  const seuilSecteurs = ids
    .map((id) => CIBLAGES[id].seuilSecteurs)
    .sort((a, b) => TRANCHES.indexOf(a) - TRANCHES.indexOf(b))[0]
  return { id: ids[0], ids, libelle: ids.map((id) => CIBLAGES[id].libelle).join(', '), bassins, seuilSecteurs }
}

// Jusqu'à 249 salariés dans l'entreprise entière (code INSEE 31 compris).
const TRANCHES_PME = new Set(TRANCHES.slice(0, TRANCHES.indexOf('32')))

/**
 * Une PME, une grande entreprise, une PME… en gardant l'ordre reçu dans chaque
 * famille. L'API classe d'abord les entreprises aux nombreux établissements :
 * 76 sur 100 avaient 250 salariés ou plus. Rien n'est écarté ici. Une taille
 * non déclarée n'est pas supposée petite : elle reste avec les grandes.
 */
export function alternerTailles(elements, trancheDe = (element) => element.companyEmployeeBand) {
  const pme = []
  const autres = []
  for (const element of elements) (TRANCHES_PME.has(trancheDe(element)) ? pme : autres).push(element)
  const resultat = []
  for (let i = 0; i < Math.max(pme.length, autres.length); i += 1) {
    if (i < pme.length) resultat.push(pme[i])
    if (i < autres.length) resultat.push(autres[i])
  }
  return resultat
}

/**
 * Les tranches lues par l'API : assez de salariés pour employer ce métier, et
 * la taille que la personne préfère. Une valeur inconnue ne filtre rien.
 */
export function tranchesPour(seuil = '01', taille = 'toutes') {
  const tranches = tranchesDes(seuil)
  if (taille === 'pme') return tranches.filter((tranche) => TRANCHES_PME.has(tranche))
  if (taille === 'grandes') return tranches.filter((tranche) => !TRANCHES_PME.has(tranche))
  return tranches
}

/** Codes NAF d'un bassin, sans doublon, triés. */
export function codesDuBassin(unBassin) {
  return [...new Set(unBassin.groupes.flatMap((id) => GROUPES[id].codes))].sort()
}

/** Le libellé du groupe qui contient ce code, dans l'ordre du bassin. */
export function groupeDuCode(code, unBassin) {
  for (const id of unBassin.groupes) {
    if (GROUPES[id].codes.includes(code)) return GROUPES[id].libelle
  }
  return null
}

/** Répartit les résultats des bassins en alternance, sans doublon. */
export function entrelacer(listes) {
  const vus = new Set()
  const resultat = []
  const plusLongue = Math.max(0, ...listes.map((liste) => liste.length))
  for (let i = 0; i < plusLongue; i += 1) {
    for (const liste of listes) {
      const element = liste[i]
      if (!element || vus.has(element.siren)) continue
      vus.add(element.siren)
      resultat.push(element)
    }
  }
  return resultat
}

const trancheConnue = (tranche) => typeof tranche === 'string' && Object.hasOwn(LIBELLES_TRANCHES, tranche)

/**
 * Un grand groupe n'embauche pas au siège d'une agence de quatre personnes.
 * Le filtre de l'API porte sur la taille de l'entreprise entière : on vérifie
 * ici le site local. Taille du site déclarée : elle doit atteindre le seuil.
 * Non déclarée : on garde seulement si le siège est dans la zone — le site
 * local est alors le cœur de l'entreprise. Sinon, rien ne prouve qu'une
 * équipe existe sur place.
 */
export function retenirSiteLocal(entreprise, seuil, codesPostauxZone = []) {
  const site = entreprise.siteEmployeeBand
  if (trancheConnue(site)) return tranchesDes(seuil).includes(site) ? 'site' : null
  const zone = new Set(codesPostauxZone)
  // Recherche nationale : pas de zone, donc pas de preuve de site local.
  if (zone.size && entreprise.siegePostalCode && zone.has(entreprise.siegePostalCode)) return 'siege'
  return null
}

/** Explication vérifiable : le groupe d'activité, la taille déclarée, la ville. */
export function raisonCiblage({ groupe, tranche, trancheSite, preuve, ville }) {
  const morceaux = [groupe || 'Entreprise employeuse']
  if (preuve === 'site' && trancheConnue(trancheSite)) {
    morceaux.push(`site de ${LIBELLES_TRANCHES[trancheSite]}`)
  } else if (trancheConnue(tranche)) {
    morceaux.push(LIBELLES_TRANCHES[tranche])
    if (preuve === 'siege') morceaux.push('siège dans ta zone')
  }
  return `${morceaux.join(', ')}${ville ? `, à ${ville}` : ''}.`
}

/**
 * Un site trop petit n'accueille pas d'alternant, quel que soit le bassin : si
 * la taille du site trouvé est déclarée et sous le seuil, on l'écarte. Une
 * taille non déclarée n'est pas une raison d'écarter (elle reste « à
 * vérifier ») — sauf dans un bassin local, où la preuve est exigée.
 */
function siteTropPetit(entreprise, seuil) {
  const site = entreprise.siteEmployeeBand
  return trancheConnue(site) && !tranchesDes(seuil).includes(site)
}

const pause = (ms) => new Promise((fin) => setTimeout(fin, ms))

/**
 * Interroge chaque groupe de chaque bassin à part — l'API classe d'abord les
 * entreprises aux nombreux établissements, et un acteur local resterait
 * enfoui derrière les réseaux nationaux —, garde les sites crédibles, puis
 * entrelace les résultats (100 au plus). `chercher` est la fonction de
 * pagination de l'API, passée en paramètre pour être testable.
 *
 * `partiel` : un groupe que l'API refuse encore après les nouvelles tentatives
 * est laissé de côté (compté dans groupesManquants) au lieu de perdre tous les
 * autres. Si aucun groupe n'a répondu, l'erreur remonte : une panne ne se
 * présente jamais comme « aucune entreprise ».
 */
export async function chercherParCiblage({ ciblage, postalCodes, chercher, taille = 'toutes', attente = 1200, partiel = false }) {
  const groupeParSiren = new Map()
  const preuveParSiren = new Map()

  // Une saturation passagère de l'API (429, 5xx) ne doit pas faire échouer
  // toute la recherche : une seule nouvelle tentative, après une pause.
  const interroger = async (entree, options) => {
    try {
      return await chercher(entree, options)
    } catch (erreur) {
      if (!erreur?.retryable) throw erreur
      await pause(attente)
      return chercher(entree, options)
    }
  }

  let groupesManquants = 0
  let derniereErreur = null
  const bassins = []
  for (const unBassin of ciblage.bassins) {
    const tranches = tranchesPour(unBassin.seuil, taille)
    // Beaucoup de groupes : une page chacun, pour rester sous la limite de
    // l'API (7 requêtes par seconde). Trois requêtes à la fois au plus.
    const pagesParGroupe = unBassin.groupes.length > 4 ? 1 : unBassin.pages
    const parGroupe = []
    for (let i = 0; i < unBassin.groupes.length; i += 3) {
      const lot = unBassin.groupes.slice(i, i + 3)
      parGroupe.push(...await Promise.all(lot.map(async (id) => {
        const page = await interroger(
          { query: '', postalCodes, nafCodes: GROUPES[id].codes, employeeRanges: tranches, perPage: 25 },
          { pages: pagesParGroupe },
        ).catch((erreur) => {
          if (!partiel || !erreur?.retryable) throw erreur
          groupesManquants += 1
          derniereErreur = erreur
          return null
        })
        if (!page) return { companies: [], totalResults: 0, pageCount: 0, retenues: [], manquant: true }
        const retenues = []
        for (const entreprise of page.companies) {
          if (siteTropPetit(entreprise, unBassin.seuil)) continue
          const preuve = unBassin.local ? retenirSiteLocal(entreprise, unBassin.seuil, postalCodes) : null
          if (unBassin.local && !preuve) continue
          retenues.push({ entreprise, preuve, groupe: GROUPES[id].libelle })
        }
        return { ...page, retenues }
      })))
    }
    bassins.push(parGroupe)
  }

  if (derniereErreur && bassins.flat().every((page) => page.manquant)) throw derniereErreur

  // Entrelacement à deux niveaux : les groupes d'un bassin, puis les bassins.
  const listes = bassins.map((parGroupe) => entrelacer(
    parGroupe.map((page) => page.retenues.map((trouvee) => ({ ...trouvee, siren: trouvee.entreprise.siren }))),
  ))
  const retenues = alternerTailles(entrelacer(listes), (trouvee) => trouvee.entreprise.companyEmployeeBand).slice(0, 100)
  for (const { siren, groupe, preuve } of retenues) {
    groupeParSiren.set(siren, groupe)
    if (preuve) preuveParSiren.set(siren, preuve)
  }
  const pages = bassins.flat()
  return {
    companies: retenues.map((trouvee) => trouvee.entreprise),
    totalResults: pages.reduce((total, page) => total + page.totalResults, 0),
    pageCount: pages.reduce((total, page) => total + page.pageCount, 0),
    groupeParSiren,
    preuveParSiren,
    groupesManquants,
  }
}
