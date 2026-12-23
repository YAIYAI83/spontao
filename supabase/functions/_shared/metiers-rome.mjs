// Les métiers proposés au questionnaire (site/src/donnees/questionnaire.js) et
// leurs codes officiels ROME, la clé de recherche des offres publiées.
//
// Chaque code a été relu un par un le 23/12/2026 sur le référentiel de La bonne
// alternance (/api/rome/detail/<code>) : intitulé et appellations. Aucun code
// n'est ajouté de mémoire. offres-publiees.test.mjs refuse un métier du
// questionnaire sans code.
export const METIERS_ROME = {
  'Commercial': ['D1403', 'D1402', 'D1410', 'D1416', 'D1113'],
  'Business developer': ['M1707', 'D1416', 'D1410', 'D1402'],
  'Technico-commercial': ['D1407', 'D1420'],
  'Chargé d’affaires': ['F1135', 'D1402', 'D1407', 'C1203'],
  'Conseiller de vente': ['D1214', 'D1212', 'D1211', 'D1221', 'D1219', 'D1106'],
  'Assistant commercial': ['D1401'],

  'Chargé de communication': ['E1112', 'E1103'],
  'Chargé de marketing digital': ['M1718', 'E1124'],
  'Community manager': ['E1101', 'E1124'],
  'Assistant chef de produit': ['M1703', 'M1705'],
  'Chargé d’événementiel': ['E1107'],
  'Chargé de relations presse': ['E1103'],

  'Développeur web': ['M1855', 'M1805', 'M1861'],
  'Développeur logiciel': ['M1861', 'M1805'],
  'Technicien support': ['I1404', 'I1401', 'M1810'],
  'Administrateur systèmes et réseaux': ['M1801', 'M1816', 'M1843'],
  'Data analyst': ['M1419', 'M1851'],
  'Chef de projet digital': ['M1886', 'M1825', 'M1853'],

  'Assistant comptable': ['M1213', 'M1225'],
  'Comptable': ['M1203', 'M1213'],
  'Contrôleur de gestion': ['M1204', 'M1222'],
  'Assistant de gestion': ['M1621', 'M1213', 'M1607'],
  'Chargé de clientèle bancaire': ['C1206', 'C1201'],

  'Chargé de recrutement': ['M1502'],
  'Assistant RH': ['M1501'],
  'Gestionnaire de paie': ['M1507'],
  'Chargé de formation': ['M1505', 'K2101'],

  'Assistant administratif': ['M1607', 'M1602', 'M1621'],
  'Assistant de direction': ['M1604'],
  'Office manager': ['M1604', 'M1607'],
  'Chargé d’accueil': ['M1601'],

  'Assistant logistique': ['N1303', 'N1301', 'H1403'],
  'Gestionnaire de stocks': ['N1303', 'N1110', 'H1403'],
  'Approvisionneur': ['N1303', 'M1101'],
  'Acheteur': ['M1101'],
  'Agent de transit': ['N1202', 'N1204'],

  'Technicien de maintenance': ['I1304', 'I1310', 'I1309', 'I1302'],
  'Technicien qualité': ['H1528', 'H1524'],
  'Technicien méthodes': ['H1404'],
  'Dessinateur projeteur': ['H1203', 'H1236', 'F1104'],
  'Électrotechnicien': ['I1304', 'I1309', 'H1209'],
  'Ingénieur production': ['H1402', 'H1401'],

  'Assistant juridique': ['M1612'],
  'Juriste': ['K1903'],
  'Clerc de notaire': ['K1902'],
  'Paralegal': ['M1612', 'K1903'],

  'Conducteur de travaux': ['F1201'],
  'Électricien': ['F1602', 'I1309'],
  'Plombier chauffagiste': ['F1603', 'F1620', 'I1308'],
  'Technicien bureau d’études': ['H1235', 'F1104', 'H1203'],
  'Métreur': ['F1108'],
  'Négociateur immobilier': ['C1504'],

  'Aide-soignant': ['J1501'],
  'Secrétaire médical': ['M1609'],
  'Préparateur en pharmacie': ['J1307'],
  'Accompagnant éducatif et social': ['K1302', 'K2113'],
  'Auxiliaire de puériculture': ['J1304'],
  'Assistant dentaire': ['J1312'],

  'Commis de cuisine': ['G1602', 'G1606'],
  'Serveur': ['G1803'],
  'Réceptionniste': ['G1703'],
  'Barman': ['G1801'],
  'Conseiller voyage': ['G1303'],

  'Graphiste': ['E1205', 'E1210'],
  'Designer UX/UI': ['E1206', 'E1210'],
  'Monteur vidéo': ['L1507'],
  'Assistant de production': ['L1302'],
  'Chargé de médiation culturelle': ['K1206', 'G1202'],

  'Assistant pédagogique': ['K2137'],
  'Formateur': ['K2111'],
  'Animateur': ['G1203', 'K1206', 'G1202'],
  'Conseiller en formation': ['K2101', 'M1505'],
  'Éducateur': ['K1207', 'K1202', 'K1208', 'G1204'],

  'Technicien environnement': ['H1303', 'A1313'],
  'Paysagiste': ['A1203'],
  'Ouvrier agricole': ['A1419', 'A1402'],
  'Conseiller agricole': ['A1304'],
  'Chargé d’études environnement': ['A1313'],
}

// Les métiers proposés par domaine, pour un métier écrit à la main.
const FAMILLES = {
  commerce: ['Commercial', 'Business developer', 'Technico-commercial', 'Conseiller de vente', 'Assistant commercial'],
  marketing: ['Chargé de communication', 'Chargé de marketing digital', 'Community manager', 'Assistant chef de produit', 'Chargé d’événementiel'],
  numerique: ['Développeur web', 'Développeur logiciel', 'Technicien support', 'Administrateur systèmes et réseaux', 'Data analyst', 'Chef de projet digital'],
  gestion: ['Assistant comptable', 'Comptable', 'Contrôleur de gestion', 'Assistant de gestion', 'Chargé de clientèle bancaire'],
  rh: ['Chargé de recrutement', 'Assistant RH', 'Gestionnaire de paie', 'Chargé de formation'],
  administratif: ['Assistant administratif', 'Assistant de direction', 'Chargé d’accueil'],
  logistique: ['Assistant logistique', 'Gestionnaire de stocks', 'Approvisionneur', 'Acheteur', 'Agent de transit'],
  ingenierie: ['Technicien de maintenance', 'Technicien qualité', 'Technicien méthodes', 'Dessinateur projeteur', 'Électrotechnicien', 'Ingénieur production'],
  droit: ['Assistant juridique', 'Juriste', 'Clerc de notaire'],
  btp: ['Conducteur de travaux', 'Électricien', 'Plombier chauffagiste', 'Technicien bureau d’études', 'Métreur', 'Négociateur immobilier'],
  sante: ['Aide-soignant', 'Secrétaire médical', 'Préparateur en pharmacie', 'Accompagnant éducatif et social', 'Auxiliaire de puériculture', 'Assistant dentaire'],
  hotellerie: ['Commis de cuisine', 'Serveur', 'Réceptionniste', 'Barman', 'Conseiller voyage'],
  creation: ['Graphiste', 'Designer UX/UI', 'Monteur vidéo', 'Assistant de production', 'Chargé de médiation culturelle'],
  education: ['Assistant pédagogique', 'Formateur', 'Animateur', 'Conseiller en formation', 'Éducateur'],
  environnement: ['Technicien environnement', 'Paysagiste', 'Ouvrier agricole', 'Conseiller agricole', 'Chargé d’études environnement'],
}

const cle = (texte) => String(texte ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const PAR_CLE = new Map(Object.entries(METIERS_ROME).map(([metier, codes]) => [cle(metier), codes]))

// Un métier connu donne ses codes. Un métier écrit à la main ne se devine pas :
// il passe par les domaines que la personne a choisis, et le classement par
// intitulé remonte ce qui lui ressemble.
export function romesDesMetiers(metiers = [], familles = []) {
  const connus = metiers.flatMap((metier) => PAR_CLE.get(cle(metier)) || [])
  const inconnu = metiers.some((metier) => cle(metier) && !PAR_CLE.has(cle(metier)))
  const repli = inconnu
    ? familles.flatMap((famille) => FAMILLES[famille] || []).flatMap((metier) => METIERS_ROME[metier])
    : []
  return [...new Set([...connus, ...repli])]
}
export const FAMILLES_COUVERTES = Object.keys(FAMILLES)
