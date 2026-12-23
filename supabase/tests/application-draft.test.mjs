import test from 'node:test'
import assert from 'node:assert/strict'
import { composeApplicationDraft, moisLisible, nomLisible, nomPourLettre } from '../functions/_shared/application-draft.mjs'

const INPUT = {
  candidate: {
    firstName: 'Camille',
    targetRole: 'chargé de communication',
    contract: 'alternance',
    profileSentence: 'Mon parcours associe rédaction, campagnes numériques et analyse de résultats.',
    availableFrom: 'octobre 2026',
    skills: ['rédaction', 'analyse de résultats', 'travail en équipe'],
  },
  company: {
    name: 'Studio Exemple',
    relevanceReason: 'Votre activité de communication correspond au secteur choisi pour cette recherche.',
  },
  contact: {},
}

test('compose un brouillon uniquement avec les faits fournis', () => {
  const draft = composeApplicationDraft(INPUT)
  assert.equal(draft.subject, 'Candidature spontanée — chargé de communication')
  assert.match(draft.body, /Studio Exemple/)
  assert.match(draft.body, /octobre 2026/)
  assert.match(draft.body, /rédaction, analyse de résultats et travail en équipe/)
  assert.equal(draft.body.includes('undefined'), false)
  assert.deepEqual(draft.factsUsed.contact, [])
})

test('élision devant une voyelle, jamais devant une consonne', () => {
  const avec = composeApplicationDraft({
    ...INPUT,
    candidate: { ...INPUT.candidate, targetRole: 'administrateur systèmes et réseaux', availableFrom: 'octobre 2026' },
  })
  assert.match(avec.body, /sur un poste d’administrateur systèmes et réseaux, à partir d’octobre 2026\./)
  const sans = composeApplicationDraft(INPUT)
  assert.match(sans.body, /sur un poste de chargé de communication, à partir d’octobre 2026\./)
  const septembre = composeApplicationDraft({ ...INPUT, candidate: { ...INPUT.candidate, availableFrom: 'septembre 2026' } })
  assert.match(septembre.body, /à partir de septembre 2026\./)
})

test('la raison de correspondance (taille, ville) n’entre pas dans la lettre', () => {
  const draft = composeApplicationDraft({
    ...INPUT,
    company: { name: 'ALVEN', relevanceReason: 'Services informatiques et infogérance, 5 000 à 9 999 salariés, à LA SEYNE-SUR-MER.' },
  })
  // Le registre écrit « ALVEN » : la lettre l'écrit comme un nom, pas comme une fiche.
  assert.match(draft.body, /candidature spontanée pour rejoindre Alven\./)
  assert.equal(/salariés|LA SEYNE/.test(draft.body), false)
  assert.deepEqual(draft.factsUsed.company, ['name'])
  // Sans raison du tout, la lettre se compose quand même.
  assert.ok(composeApplicationDraft({ ...INPUT, company: { name: 'ALVEN' } }).body)
})

test('utilise le nom du contact seulement lorsqu’il est fourni', () => {
  const draft = composeApplicationDraft({ ...INPUT, contact: { name: 'Madame Martin' } })
  assert.match(draft.body, /^Bonjour Madame Martin,/)
  assert.deepEqual(draft.factsUsed.contact, ['name'])
})

test('refuse un profil trop pauvre au lieu d’inventer', () => {
  assert.throws(
    () => composeApplicationDraft({
      ...INPUT,
      candidate: { ...INPUT.candidate, profileSentence: 'Motivé.' },
    }),
    /Résumé du profil insuffisant/,
  )
  assert.throws(
    () => composeApplicationDraft({
      ...INPUT,
      candidate: { ...INPUT.candidate, skills: [] },
    }),
    /compétence/,
  )
})

test('neutralise les sauts de ligne provenant des champs', () => {
  const draft = composeApplicationDraft({
    ...INPUT,
    company: {
      ...INPUT.company,
      name: 'Studio\nBcc: fuite@example.com',
    },
  })
  assert.equal(draft.subject.includes('\n'), false)
  assert.equal(draft.body.includes('\nBcc:'), false)
})


test('la disponibilité se lit en mois et année, et refuse une date illisible', () => {
  const jour = new Date('2026-10-15T00:00:00Z')
  assert.equal(moisLisible('2026-10-01', jour), 'octobre 2026')
  assert.equal(moisLisible('2027-01-01', jour), 'janvier 2027')
  // Un mois passé ne se propose plus : la lettre dirait une date dépassée.
  assert.equal(moisLisible('2026-09-01', jour), 'maintenant')
  assert.throws(() => moisLisible('bientôt'), /availability_invalid/)
})

// La lettre modèle entière, octet pour octet : c'est elle qui part au
// lancement, drapeau REDACTION_IA éteint.
const LETTRE_MODELE = [
  'Bonjour,',
  '',
  'Je me permets de vous adresser ma candidature spontanée pour rejoindre Studio Exemple.',
  '',
  'Je recherche une alternance sur un poste de chargé de communication, à partir d’octobre 2026. Mon parcours associe rédaction, campagnes numériques et analyse de résultats.',
  '',
  'Je peux notamment m’appuyer sur ces compétences : rédaction, analyse de résultats et travail en équipe. J’aurais plaisir à échanger avec vous si mon profil peut répondre à un besoin actuel ou à venir.',
  '',
  'Mon CV est joint à ce message. Merci pour votre attention.',
  '',
  'Bien cordialement,',
  'Camille',
].join('\n')

test('aucune tournure accordée au genre : le profil ne le dit pas', () => {
  const draft = composeApplicationDraft(INPUT)
  assert.match(draft.body, /J’aurais plaisir à échanger avec vous si mon profil peut répondre à un besoin actuel ou à venir\./)
  assert.equal(/heureux|heureuse|ravie?\b|motivée?\b|convaincue?\b|intéressée?\b|prête?\b/i.test(draft.body), false)
})

test('l’intitulé du métier nomme le poste, jamais la personne qui écrit', () => {
  // Les intitulés du questionnaire sont au masculin : « en tant que chargé de
  // communication » écrivait au masculin pour une candidate.
  for (const [targetRole, attendu] of [
    ['chargé de communication', 'sur un poste de chargé de communication'],
    ['technicien de maintenance', 'sur un poste de technicien de maintenance'],
    ['assistant de gestion', 'sur un poste d’assistant de gestion'],
  ]) {
    const draft = composeApplicationDraft({ ...INPUT, candidate: { ...INPUT.candidate, targetRole } })
    assert.ok(draft.body.includes(`Je recherche une alternance ${attendu}, à partir d’octobre 2026.`), targetRole)
    assert.equal(/en tant qu/i.test(draft.body), false, targetRole)
  }
})

test('sans phrase sur l’entreprise, la lettre modèle est identique octet pour octet', () => {
  assert.equal(composeApplicationDraft(INPUT).body, LETTRE_MODELE)
  for (const absente of [undefined, null, '', '   ']) {
    const draft = composeApplicationDraft({ ...INPUT, phraseEntreprise: absente })
    assert.equal(draft.body, LETTRE_MODELE)
    assert.deepEqual(draft.factsUsed.company, ['name'])
  }
})

test('la phrase validée sur l’entreprise suit la première phrase, dans le même paragraphe', () => {
  const phrase = 'Votre atelier de conception graphique pour les associations culturelles rejoint directement le métier que je souhaite exercer.'
  const draft = composeApplicationDraft({ ...INPUT, phraseEntreprise: phrase })
  assert.equal(
    draft.body,
    LETTRE_MODELE.replace('rejoindre Studio Exemple.', `rejoindre Studio Exemple. ${phrase}`),
  )
  assert.deepEqual(draft.factsUsed.company, ['name', 'site:activite'])
  assert.equal(draft.subject, 'Candidature spontanée — chargé de communication')
})

test('une phrase d’entreprise ne peut pas ouvrir une ligne ni un en-tête', () => {
  const draft = composeApplicationDraft({ ...INPUT, phraseEntreprise: 'Votre atelier graphique.\nBcc: fuite@example.com' })
  assert.equal(draft.body.includes('\nBcc:'), false)
  assert.equal(draft.body.split('\n').length, LETTRE_MODELE.split('\n').length)
})

test('un type de recherche hors liste est refusé, même s’il nomme une propriété d’objet', () => {
  for (const contract of ['constructor', 'toString', '__proto__']) {
    assert.throws(() => composeApplicationDraft({ ...INPUT, candidate: { ...INPUT.candidate, contract } }), /Type de recherche inconnu/)
  }
})

test('les compétences se lisent après deux-points, accordées à leur nombre', () => {
  const une = composeApplicationDraft({ ...INPUT, candidate: { ...INPUT.candidate, skills: ['rédaction'] } })
  assert.ok(une.body.includes('Je peux notamment m’appuyer sur cette compétence : rédaction. J’aurais plaisir'))
  const deux = composeApplicationDraft({ ...INPUT, candidate: { ...INPUT.candidate, skills: ['rédaction', 'Excel'] } })
  assert.ok(deux.body.includes('Je peux notamment m’appuyer sur ces compétences : rédaction et Excel. J’aurais plaisir'))
  // « mobiliser rédaction » : un nom nu sans article n'était pas du français.
  assert.equal(/mobiliser/.test(deux.body), false)
})

test('le nom du registre, en capitales, devient un nom lisible sans rien inventer', () => {
  for (const [registre, lettre] of [
    ['CHAUSSON MATERIAUX', 'Chausson Matériaux'],
    ['COMPTOIR ELECTRIQUE FRANCAIS (CEF)', 'Comptoir Électrique Français'],
    ['DISTRIBUTION SANITAIRE CHAUFFAGE (D.S.C.)', 'Distribution Sanitaire Chauffage'],
    // Un nom propre absent du dictionnaire reste sans accent : « Thevenin », pas « Thévenin ».
    ['T.D-DISTRIBUTION THEVENIN-DUCROT-DISTRIBUTION (AVIA)', 'T.D-Distribution Thevenin-Ducrot-Distribution'],
    ['CARGLASS S.A.S. (CARGLASS PARE-BRISE COURBEVOIE)', 'Carglass'],
    // Forme non pointée en tête : elle peut appartenir au nom, elle reste.
    ['SARL LES JARDINS DE LA MEDITERRANEE', 'SARL Les Jardins de la Méditerranée'],
    ['S.A.R.L. LES JARDINS DE LA MEDITERRANEE', 'Les Jardins de la Méditerranée'],
    ["COMPAGNIE D'ELECTRICITE DE L'OUEST", "Compagnie d'Électricité de l'Ouest"],
    ["L'ATELIER DU BOIS", "L'Atelier du Bois"],
    ['ILE-DE-FRANCE ENERGIE', 'Île-de-France Énergie'],
    ['DUPONT FRERES ET ASSOCIES SAS', 'Dupont Frères et Associés'],
    ['ETS. MARTIN ET FILS', 'Ets. Martin et Fils'],
  ]) {
    assert.equal(nomLisible(registre), lettre, registre)
  }
})

test('sigles, chiffres et casse mixte restent tels quels', () => {
  // Sigles sans voyelle ou connus, d'un seul mot ou en tête de nom.
  for (const sigle of ['SNCF', 'EDF', 'CSF', 'CEF', 'DSC', 'BP', 'AS', 'D.S.C.']) assert.equal(nomLisible(sigle), sigle)
  assert.equal(nomLisible('BNP PARIBAS'), 'BNP Paribas')
  assert.equal(nomLisible('EDF RENOUVELABLES'), 'EDF Renouvelables')
  // Un mot à voyelles n'est pas un sigle : c'est un nom.
  assert.equal(nomLisible('ALVEN'), 'Alven')
  // Les chiffres disent une marque : on n'y touche pas.
  assert.equal(nomLisible('3M FRANCE'), '3M France')
  assert.equal(nomLisible('A2B SECURITE'), 'A2B Sécurité')
  assert.equal(nomLisible('BOULANGERIE 2000'), 'Boulangerie 2000')
  assert.equal(nomLisible('1001'), '1001')
  // Une casse mixte vient de l'entreprise elle-même.
  for (const nom of ['Studio Exemple', 'iRobot', 'Chausson MATERIAUX', 'La Poste SA']) assert.equal(nomLisible(nom), nom)
})

test('alias et forme juridique : retirés seulement quand il reste un nom', () => {
  // Nom principal vide : l'alias est le seul nom disponible.
  assert.equal(nomLisible('SAS (DUPONT)'), 'Dupont')
  assert.equal(nomLisible('(CEF)'), 'CEF')
  // Rien de lisible après retrait : le nom du registre, plutôt qu'un « Sas ».
  assert.equal(nomLisible('SAS'), 'SAS')
  assert.equal(nomLisible('SAS X'), 'SAS X')
  // « SA » au milieu peut être un mot du nom : seules la tête et la fin sont retirées.
  assert.equal(nomLisible('CHEZ SA MERE SARL'), 'Chez Sa Mere')
  // Un mot qui nomme une propriété d'objet ne lit rien d'hérité.
  assert.equal(nomLisible('CONSTRUCTOR TOSTRING'), 'Constructor Tostring')
})

test('une forme juridique en tête de marque n’est pas retirée : la lettre nommerait une autre entreprise', () => {
  for (const [registre, lettre] of [
    // SAS Institute France : retirer « SAS » en tête donnait « Institute ».
    ['SAS INSTITUTE S.A.S.', 'SAS Institute'],
    ['SNC LAVALIN', 'SNC Lavalin'],
    ["SA DES EAUX MINERALES D'EVIAN", "SA des Eaux Minerales d'Evian"],
    ['SCI DU MOULIN', 'SCI du Moulin'],
    // En fin de nom, comme l'écrit le registre, la forme est un statut : retirée.
    ['DUPONT SAS', 'Dupont'],
    ['DUPONT S.A.S.', 'Dupont'],
    // En tête, seule une forme pointée est retirée.
    ['S.A.R.L. DUPONT', 'Dupont'],
  ]) {
    assert.equal(nomLisible(registre), lettre, registre)
  }
  // Une particule seule n'est pas un nom : le registre tel quel, pas « La ».
  assert.equal(nomLisible('LA SCOP'), 'LA SCOP')
  assert.equal(nomLisible('SARL DE LA'), 'SARL DE LA')
})

test('la lettre de SAS Institute nomme SAS Institute', () => {
  const draft = composeApplicationDraft({ ...INPUT, company: { name: 'SAS INSTITUTE S.A.S.' } })
  assert.ok(draft.body.includes('pour rejoindre SAS Institute.'), draft.body)
  assert.equal(/rejoindre Institute/.test(draft.body), false)
})

test('la lettre écrit le nom lisible, le sujet reste inchangé', () => {
  const draft = composeApplicationDraft({ ...INPUT, company: { name: 'COMPTOIR ELECTRIQUE FRANCAIS (CEF)' } })
  assert.ok(draft.body.includes('candidature spontanée pour rejoindre Comptoir Électrique Français.\n'))
  assert.equal(/COMPTOIR|\(CEF\)/.test(draft.body), false)
  assert.equal(draft.subject, 'Candidature spontanée — chargé de communication')
  assert.deepEqual(draft.factsUsed.company, ['name'])
})

test('nomLisible : particules étrangères en minuscules, nom court d’un seul mot gardé tel quel', () => {
  assert.equal(nomLisible('STORES DI LUCCA'), 'Stores di Lucca')
  assert.equal(nomLisible('LAB'), 'LAB')
  assert.equal(nomLisible('IKEA'), 'IKEA')
  assert.equal(nomLisible('DI MARCO TRAITEUR'), 'Di Marco Traiteur')
  assert.equal(nomLisible('CHAUSSON MATERIAUX'), 'Chausson Matériaux')
})

test('la lettre écrit le nom que l’entreprise se donne, comme sa carte', () => {
  const lettre = (usage, officiel) => composeApplicationDraft({ ...INPUT, company: { ...INPUT.company, name: nomPourLettre(usage, officiel) } }).body
  assert.match(lettre('Comme Avant', 'SI-CREATIVE (COMME AVANT)'), /rejoindre Comme Avant\./)
  assert.match(lettre('bioMérieux Website', 'BIOMERIEUX SA (BIOMERIEUX)'), /rejoindre bioMérieux\./)
  // Sans nom lu sur le site, celui du registre.
  assert.match(lettre(null, 'SIXT SAS'), /rejoindre SIXT\./)
  assert.equal(nomPourLettre('Website', 'LAB'), 'Website')
  assert.equal(nomPourLettre('  ', 'LAB'), 'LAB')
})
