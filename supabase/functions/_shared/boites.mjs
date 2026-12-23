// Ce que dit la partie locale d'une adresse lue (site, carte, cache) :
// boîte nominative, boîte d'une entité étrangère du groupe, d'une agence
// d'une autre région, ou boîte du groupe entier.
//
// Règle du produit : une boîte nominative de salarié n'est jamais gardée,
// quelle que soit la source ; seules les boîtes de fonction (contact,
// recrutement, rh, accueil, info, jobs…) et de lieu le sont. La boîte d'un
// dirigeant inscrit au registre ne passe que par la déduction ou la recherche
// élargie, avec l'accord écrit (DEDUCTION_PERSONNES) : jamais par ici.
//
// Reconnaître un nom sans liste de noms de famille est impossible à coup sûr.
// On reconnaît, dans cet ordre, ce qui ne désigne PERSONNE (mots de fonction,
// mots du nom de l'entreprise ou de son domaine, lieux, pays, groupe), puis
// ce qui désigne quelqu'un : un prénom courant, le prénom ou le nom d'un
// dirigeant du registre, une initiale collée à un mot inconnu (« j.dupont »),
// deux mots inconnus en forme prénom.nom (« maelys.kerbrat »), des initiales
// seules (« jmd »), un prénom collé à un nom (« christophedupont »).
// Un mot inconnu seul (« lagarde@ ») n'est pas jugé : il peut être une marque.
// Un prénom qui est aussi un mot courant (« rose », « marine », « claire »)
// ne compte que s'il accompagne un mot inconnu.
//
// Rien ici n'écrit, ne journalise ni n'envoie l'adresse.

const sansAccents = (texte) => String(texte ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const ensemble = (texte) => new Set(texte.trim().split(/\s+/))

// ——— Mots de fonction ———
// Tout mot d'une boîte de service, de fonction ou d'organisation. Un mot de
// cette liste n'est jamais un nom.
const MOTS_FONCTION = ensemble(`
  recrutement recrutements recrute recruter recruitment recruiting recruit rh drh rrh hr humaines ressources humanresources
  job jobs career careers carriere carrieres emploi emplois candidature candidatures candidat candidats talent talents
  stage stages stagiaire stagiaires alternance alternant alternants apprentissage apprenti apprentis spontanee spontanees
  contact contacts contactez info infos information informations accueil reception standard direction directeur directrice
  generale general secretariat secretaire bonjour hello hi welcome commercial commerciale commerciaux commerce administration
  admin administratif administrative compta comptabilite comptable gestion service services client clients clientele
  agence agences siege support sav office equipe equipes team communication marketing presse press media medias
  facturation factures facture devis commande commandes boutique magasin atelier ateliers reservation reservations
  juridique achat achats vente ventes sales export qualite technique travaux chantier chantiers etudes production
  logistique exploitation paie personnel mail email emails courrier bureau bureaux societe ste sas sarl sa sasu eurl
  cabinet adm dir com noreply nepasrepondre repondre webmaster web site internet newsletter partenaires partenariat
  partenariats fournisseurs fournisseur achats rgpd dpo donnees privacy cnil legal mentions compliance ethique
  formation formations ecole campus etudiant etudiants relations relation entreprise entreprises pro professionnel
  professionnels particuliers expedition livraison livraisons transport transports planning operations ops
  accounting finance financier finances tresorerie paiement paiements payment billing invoices invoice
  hotline helpdesk aide assistance depannage maintenance urgence urgences securite projet projets ingenierie
  design studio creation creations evenement evenements event events boutiques shop store france
  hrinfo talentacquisition acquisition sourcing onboarding mobilite interne
  recrutementrh rhrecrutement candidaturespontanee stagealternance
  nous vous votre notre contactez
  usine depot depots entrepot plateforme magasins point points
  immobilier immo batiment btp peinture menuiserie plomberie electricite garage auto autos hotel hotels restaurant
  resto cuisine boulangerie patisserie pharmacie notaire notaires avocat avocats architecte architecture conseil
  consulting expertise expert audit assurance assurances banque credit nettoyage proprete jardin jardins paysage
  espaces verts location voyages voyage tourisme sante medical clinique dentaire optique coiffure beaute institut
  sport sports fitness club association asso mutuelle college lycee creche imprimerie print digital numerique
  informatique telecom energie solaire environnement recyclage dechets eau metal metallerie bois beton carrelage
  toiture couverture charpente isolation chauffage climatisation froid cave vins vin traiteur epicerie primeur
  fleurs fleuriste animalerie veterinaire moto cycles velo taxi ambulance ambulances demenagement stockage
  emballage industrie industriel mecanique usinage electronique automatisme robotique pneus carrosserie
  agency centre center lab labo laboratoire hopital pole cellule antenne
  reply donotreply report reports mailer daemon dev developpeur freelance theme themes mediateur mediation conso
  consommateur consommation hebergeur hebergement gite gites chambres camping
`)
// Sigles de fonction de deux ou trois lettres : jamais des initiales.
const ACRONYMES = ensemble(`
  rh hr drh rrh dg dga daf dsi dcg pdg ceo cfo cto coo cmo sav adv cse ce chsct qse qhse hse rse be bet it si
  com dir adm ste sec pao rdv sg ag pr rp cfa iut bts cv job web crm erp log fac cpt mkg mkt biz ops hq rgpd dpo
  rgp eu sas sa sarl eurl gie scop scp ae se ca am pm bd ads rd ri ra dp tic tec rrh dsn sst inf irp cpf vae
  app api www ftp smtp pro fr`)
// Mots qui lient (« agence-de-lyon », « st-jean-de-luz »).
const LIAISONS = ensemble('de du des la le les et en sur sous aux au a d l lez les')
// Mots du groupe entier : la boîte n'est pas celle de la filiale seule.
const MOTS_GROUPE = ensemble('global globale worldwide world international internationale intl corporate corp groupe group holding emea europe monde mondial')

// ——— Prénoms ———
// Prénoms courants en France, sans accents. Ceux qui sont aussi un mot
// courant, une fonction ou un lieu sont dans AMBIGUS.
const PRENOMS = ensemble(`
  jean pierre michel philippe alain patrick nicolas christophe christian daniel david eric frederic stephane olivier
  sebastien thierry julien francois jerome gilles didier bruno thomas vincent jacques bernard andre rene claude marcel
  robert roger paul louis georges henri jacky yves joel guy gerard franck fabrice cedric arnaud guillaume antoine
  alexandre maxime romain mathieu matthieu kevin anthony jeremy jonathan benjamin florian adrien damien sylvain
  ludovic mickael michael yann yannick loic gael erwan ronan herve xavier emmanuel raphael gabriel lucas hugo arthur
  jules theo enzo nathan ethan noah adam mael sacha nolan victor samuel axel baptiste quentin valentin dylan corentin
  alexis bastien jordan tristan simon lucien emile gaspard augustin timothee aurelien benoit bertrand charles cyril
  cyrille dimitri edouard fabien fernand florent gregory gregoire hubert hugues jacob joseph justin kylian leon
  lionel marc marius mathis matteo mehdi mohamed mohammed karim rachid said youssef nabil samir sofiane yassine
  bilal hamza amine ali ahmed omar ibrahim moussa mamadou nordine farid djamel kamel malik patrice raymond regis remi
  remy renaud richard rodolphe roland stanislas steve steven thibault thibaut tony vianney william yoann johan
  joachim jocelyn lilian loris luc manuel martin laurent denis etienne maurice norbert octave pablo pedro jose juan carlos miguel antonio
  francisco luis mario marco giovanni luca stefan ivan igor alex marvin mathias matthias morgan noam owen ryan sami
  teddy titouan ugo warren yohan aymeric amaury anatole armand blaise brice come constant dorian elie eliott elliot
  eloi evan ezra felix gauthier gautier geoffrey gilbert gustave hector ismael jeremie joris killian kilian lorenzo
  marceau martial maxence melvin milo nael nathanael nils oscar pacome pierrick rafael raoul romeo ruben sandro
  tanguy theodore thiago timothe tommy valere wilfried yanis yannis yohann gaetan alfred alphonse antonin auguste
  basile boris cesar christopher clovis cyprien elian emilien erik eugene fabio firmin francis gwenael jason jessy
  jimmy joan jonas josue julian kenzo leandre leonard louison malo mathys mike mikael romuald sylvestre tiago
  urbain vivien wilson yvan yvon jeanpierre jeanmarc jeanluc jeanclaude jeanfrancois jeanmichel jeanpaul
  jeanlouis jeanjacques jeanphilippe jeanbaptiste jeanchristophe jeanyves jeannoel jeanmarie jeanguy pierreyves
  pierrealain pierreemmanuel pierrelouis marcantoine paulemile john james mark peter andrew george brian
  marie sophie nathalie isabelle sylvie catherine christine valerie sandrine veronique celine stephanie caroline
  laurence aurelie emilie julie virginie sabrina sandra patricia martine francoise monique nicole brigitte chantal
  danielle dominique michele corinne muriel pascale beatrice helene agnes anne annie evelyne elisabeth jacqueline
  josiane odile genevieve colette jeanne marguerite madeleine suzanne simone yvette paulette lucienne denise
  germaine huguette therese andree mireille liliane claudine josette marion laura audrey melanie elodie amandine
  jessica pauline justine charlene morgane oceane laetitia delphine cecile karine severine vanessa fanny alexandra
  emmanuelle geraldine gaelle solene clemence elise ophelie estelle coralie cindy jennifer melissa emeline alicia
  angelique christelle magali nadia fatima samia leila yasmine sonia myriam sofia salome eloise rachel noemie lisa
  lena maelle margot maeva elsa alexia amelie axelle blandine bernadette berangere carole cecilia charline
  clementine diane edith eleonore emma fabienne flavie gwenaelle gwendoline hortense ingrid irene isaure jocelyne
  joelle johanna juliane ludivine lydie maryse mathilde maud maude nadege nelly ninon oriane perrine priscilla
  rebecca regine roxane sabine segolene sidonie sylviane tiphaine vinciane violaine yolande zelie marjorie lucile
  lucille aude anouk cassandra clotilde daphne doriane eugenie faustine helena heloise jeanine laure lorene louna
  loane maya naima nora olga paola raphaelle romy tatiana vera yasmina yaelle anaelle anais louise alice chloe
  lina manon anna ines camille lola julia juliette zoe agathe romane mila eva charlotte clara margaux sarah lucie
  nina victoria elena alix adele apolline gabrielle olivia maelys josephine lea mae emy nadine ghislaine
  annemarie annesophie annelaure annecharlotte mariepierre marieclaire marieanne marielaure mariehelene
  mariechristine marieline mariefrance mariejo mariecaroline lise laurine
`)
// Prénoms qui sont aussi un mot courant ou un lieu : un nom seulement à côté
// d'un mot inconnu (« marine.dupont »), jamais seuls (« marine@ » d'un chantier
// naval, « rose@ » d'un fleuriste).
const AMBIGUS = ensemble(`
  rose marine claire olive ange aurore victoire constance iris jade ambre flore capucine violette perle celeste
  blanche reine prosper fortune desire modeste honore clement serge noel pascal max leo sam tom eve line sky
  eden marin gaston prudence esperance florence charity grace joy hope amber angel august june may april
`)

// ——— Lieux ———
// Départements : code → noms (sans accents ni séparateurs).
const DEPARTEMENTS = {
  '01': ['ain'], '02': ['aisne'], '03': ['allier'], '04': ['alpesdehauteprovence'], '05': ['hautesalpes'],
  '06': ['alpesmaritimes'], '07': ['ardeche'], '08': ['ardennes'], '09': ['ariege'], 10: ['aube'], 11: ['aude'],
  12: ['aveyron'], 13: ['bouchesdurhone'], 14: ['calvados'], 15: ['cantal'], 16: ['charente'], 17: ['charentemaritime'],
  18: ['cher'], 19: ['correze'], 21: ['cotedor'], 22: ['cotesdarmor'], 23: ['creuse'], 24: ['dordogne'], 25: ['doubs'],
  26: ['drome'], 27: ['eure'], 28: ['eureetloir'], 29: ['finistere'], '2A': ['corsedusud'], '2B': ['hautecorse'],
  30: ['gard'], 31: ['hautegaronne'], 32: ['gers'], 33: ['gironde'], 34: ['herault'], 35: ['illeetvilaine'], 36: ['indre'],
  37: ['indreetloire'], 38: ['isere'], 39: ['jura'], 40: ['landes'], 41: ['loiretcher'], 42: ['loire'], 43: ['hauteloire'],
  44: ['loireatlantique'], 45: ['loiret'], 46: ['lot'], 47: ['lotetgaronne'], 48: ['lozere'], 49: ['maineetloire'],
  50: ['manche'], 51: ['marne'], 52: ['hautemarne'], 53: ['mayenne'], 54: ['meurtheetmoselle'], 55: ['meuse'],
  56: ['morbihan'], 57: ['moselle'], 58: ['nievre'], 59: ['nord'], 60: ['oise'], 61: ['orne'], 62: ['pasdecalais'],
  63: ['puydedome'], 64: ['pyreneesatlantiques'], 65: ['hautespyrenees'], 66: ['pyreneesorientales'], 67: ['basrhin'],
  68: ['hautrhin'], 69: ['rhone'], 70: ['hautesaone'], 71: ['saoneetloire'], 72: ['sarthe'], 73: ['savoie'],
  74: ['hautesavoie'], 75: ['paris'], 76: ['seinemaritime'], 77: ['seineetmarne'], 78: ['yvelines'], 79: ['deuxsevres'],
  80: ['somme'], 81: ['tarn'], 82: ['tarnetgaronne'], 83: ['var'], 84: ['vaucluse'], 85: ['vendee'], 86: ['vienne'],
  87: ['hautevienne'], 88: ['vosges'], 89: ['yonne'], 90: ['territoiredebelfort'], 91: ['essonne'], 92: ['hautsdeseine'],
  93: ['seinesaintdenis'], 94: ['valdemarne'], 95: ['valdoise'], 971: ['guadeloupe'], 972: ['martinique'],
  973: ['guyane'], 974: ['lareunion'], 976: ['mayotte'],
}
// Noms de département trop courants comme mots pour valoir un lieu seuls.
const DEPARTEMENTS_TROP_COURANTS = new Set(['nord', 'cher', 'lot', 'manche', 'somme', 'ain', 'loire', 'marne', 'vienne'])

// Régions (code INSEE) → départements, et leurs noms usuels.
const REGIONS = {
  84: { departements: ['01', '03', '07', '15', '26', '38', '42', '43', '63', '69', '73', '74'], noms: ['auvergnerhonealpes', 'aura', 'rhonealpes', 'auvergne'] },
  27: { departements: ['21', '25', '39', '58', '70', '71', '89', '90'], noms: ['bourgognefranchecomte', 'bourgogne', 'franchecomte'] },
  53: { departements: ['22', '29', '35', '56'], noms: ['bretagne'] },
  24: { departements: ['18', '28', '36', '37', '41', '45'], noms: ['centrevaldeloire', 'valdeloire'] },
  94: { departements: ['2A', '2B'], noms: ['corse'] },
  44: { departements: ['08', '10', '51', '52', '54', '55', '57', '67', '68', '88'], noms: ['grandest', 'alsace', 'lorraine', 'champagne', 'champagneardenne'] },
  32: { departements: ['02', '59', '60', '62', '80'], noms: ['hautsdefrance', 'picardie', 'nordpasdecalais'] },
  11: { departements: ['75', '77', '78', '91', '92', '93', '94', '95'], noms: ['iledefrance', 'idf'] },
  28: { departements: ['14', '27', '50', '61', '76'], noms: ['normandie'] },
  75: { departements: ['16', '17', '19', '23', '24', '33', '40', '47', '64', '79', '86', '87'], noms: ['nouvelleaquitaine', 'aquitaine', 'limousin', 'poitoucharentes', 'poitou'] },
  76: { departements: ['09', '11', '12', '30', '31', '32', '34', '46', '48', '65', '66', '81', '82'], noms: ['occitanie', 'languedoc', 'languedocroussillon', 'roussillon', 'midipyrenees'] },
  52: { departements: ['44', '49', '53', '72', '85'], noms: ['paysdelaloire'] },
  93: { departements: ['04', '05', '06', '13', '83', '84'], noms: ['provencealpescotedazur', 'paca', 'provence', 'cotedazur', 'riviera', 'regionsud'] },
  1: { departements: ['971'], noms: [] },
  2: { departements: ['972'], noms: [] },
  3: { departements: ['973'], noms: [] },
  4: { departements: ['974'], noms: [] },
  6: { departements: ['976'], noms: [] },
}

// Villes : nom → département. Les préfectures et les villes où les
// entreprises ont le plus souvent une agence.
const VILLES = {
  paris: '75', marseille: '13', lyon: '69', toulouse: '31', nice: '06', nantes: '44', montpellier: '34', strasbourg: '67',
  bordeaux: '33', lille: '59', rennes: '35', reims: '51', toulon: '83', saintetienne: '42', lehavre: '76', grenoble: '38',
  dijon: '21', angers: '49', nimes: '30', villeurbanne: '69', clermontferrand: '63', clermont: '63', lemans: '72',
  aixenprovence: '13', aix: '13', brest: '29', tours: '37', amiens: '80', limoges: '87', annecy: '74', perpignan: '66',
  boulognebillancourt: '92', metz: '57', besancon: '25', orleans: '45', rouen: '76', mulhouse: '68', caen: '14',
  nancy: '54', argenteuil: '95', montreuil: '93', saintdenis: '93', roubaix: '59', tourcoing: '59', avignon: '84',
  nanterre: '92', creteil: '94', dunkerque: '59', poitiers: '86', versailles: '78', pau: '64', larochelle: '17',
  calais: '62', cannes: '06', antibes: '06', beziers: '34', saintnazaire: '44', colmar: '68', bourges: '18',
  quimper: '29', valence: '26', lorient: '56', vannes: '56', troyes: '10', chambery: '73', niort: '79', lens: '62',
  arras: '62', laval: '53', cherbourg: '50', saintmalo: '35', bayonne: '64', biarritz: '64', ajaccio: '2A', bastia: '2B',
  frejus: '83', hyeres: '83', laseyne: '83', laseynesurmer: '83', draguignan: '83', sixfours: '83', bandol: '83',
  sanary: '83', brignoles: '83', sainttropez: '83', saintraphael: '83', lavalette: '83', aubagne: '13', martigues: '13',
  arles: '13', istres: '13', salondeprovence: '13', vitrolles: '13', marignane: '13', laciotat: '13', gap: '05',
  digne: '04', manosque: '04', grasse: '06', menton: '06', sophiaantipolis: '06', montauban: '82', albi: '81',
  castres: '81', rodez: '12', cahors: '46', agen: '47', montdemarsan: '40', dax: '40', perigueux: '24', bergerac: '24',
  angouleme: '16', brive: '19', tulle: '19', gueret: '23', aurillac: '15', lepuy: '43', lepuyenvelay: '43', moulins: '03',
  vichy: '03', montlucon: '03', nevers: '58', auxerre: '89', macon: '71', chalonsursaone: '71', lonslesaunier: '39',
  bourgenbresse: '01', annemasse: '74', thonon: '74', roanne: '42', privas: '07', mende: '48', ales: '30',
  carcassonne: '11', narbonne: '11', foix: '09', tarbes: '65', lourdes: '65', auch: '32', evreux: '27', alencon: '61',
  saintlo: '50', dieppe: '76', beauvais: '60', compiegne: '60', creil: '60', laon: '02', soissons: '02',
  saintquentin: '02', charlevillemezieres: '08', charleville: '08', sedan: '08', chalonsenchampagne: '51',
  epernay: '51', chaumont: '52', barleduc: '55', verdun: '55', epinal: '88', belfort: '90', montbeliard: '25',
  vesoul: '70', thionville: '57', forbach: '57', haguenau: '67', melun: '77', meaux: '77', evry: '91', massy: '91',
  bobigny: '93', cergy: '95', pontoise: '95', blois: '41', chartres: '28', chateauroux: '36', vierzon: '18',
  saintbrieuc: '22', lannion: '22', larochesuryon: '85', cholet: '49', saumur: '49', douai: '59', valenciennes: '59',
  maubeuge: '59', cambrai: '59', boulognesurmer: '62', bethune: '62', saintomer: '62', abbeville: '80',
  villeneuvedascq: '59', courbevoie: '92', ladefense: '92', puteaux: '92', issylesmoulineaux: '92', montrouge: '92',
  vincennes: '94', rungis: '94', roissy: '95', marnelavallee: '77', saintgermainenlaye: '78',
  saintquentinenyvelines: '78', velizy: '78', guyancourt: '78', labege: '31', blagnac: '31', merignac: '33',
  pessac: '33', reze: '44', saintherblain: '44', bron: '69', venissieux: '69', sete: '34', agde: '34',
  pointeapitre: '971', fortdefrance: '972', cayenne: '973', saintpierre: '974',
}

// Pays étrangers, en toutes lettres : la boîte d'une filiale d'un autre pays.
const PAYS = ensemble(`
  allemagne germany deutschland espagne spain espana italie italy italia belgique belgium belgie suisse
  switzerland schweiz svizzera luxembourg portugal paysbas netherlands nederland holland hollande unitedkingdom
  royaumeuni england angleterre scotland ecosse ireland irlande unitedstates etatsunis america usa canada quebec
  maroc morocco algerie algeria tunisie tunisia senegal cotedivoire ivorycoast cameroun cameroon pologne poland
  polska roumanie romania hongrie hungary autriche austria osterreich danemark denmark suede sweden norvege norway
  finlande finland grece greece turquie turkey chine china japon japan inde india bresil brazil brasil mexique
  mexico singapour singapore australie australia dubai emirats uae monaco andorre andorra israel liban lebanon
  russie russia ukraine tchequie czech slovaquie slovakia croatie croatia serbie serbia bulgarie bulgaria latam
  apac asia asie africa afrique nordics benelux iberia dach uk
`)
// Codes de pays de deux lettres, lus seulement au bord d'une boîte de plusieurs
// mots dont un mot de fonction (« jobs.de », « recruitment-uk ») : « it »,
// « be », « ca », « us », « ch »… sont trop souvent autre chose (service
// informatique, bureau d'études, « contact-us », centre hospitalier).
const CODES_PAYS = ensemble('uk gb de es nl pt ie dk fi cz ro hu gr lu tn dz mx br cn jp')

// Segments de chemin d'une page de filiale étrangère : « /en-gb/ »,
// « /fr-be/ », « /uk/ », « /deutschland/ ».
const SEGMENTS_PAYS = ensemble('uk gb us usa ch be ca lu ma tn dz sn ae cn jp br mx au')

const LIEUX = new Map()
for (const [code, noms] of Object.entries(DEPARTEMENTS)) {
  for (const nom of noms) if (!DEPARTEMENTS_TROP_COURANTS.has(nom)) LIEUX.set(nom, { departement: String(code).padStart(2, '0') })
}
for (const [code, { noms }] of Object.entries(REGIONS)) for (const nom of noms) LIEUX.set(nom, { region: String(code) })
for (const [nom, departement] of Object.entries(VILLES)) LIEUX.set(nom, { departement })

const REGION_DU_DEPARTEMENT = new Map()
for (const [code, { departements }] of Object.entries(REGIONS)) for (const d of departements) REGION_DU_DEPARTEMENT.set(d, String(code))

/** Département d'un code postal (« 83000 » → « 83 », « 20100 » → « 2A », « 97400 » → « 974 »), ou null. */
export function departementDuCodePostal(codePostal) {
  const cp = String(codePostal ?? '').replace(/\s+/g, '')
  if (!/^\d{5}$/.test(cp)) return null
  if (cp.startsWith('97')) return cp.slice(0, 3)
  if (cp.startsWith('20')) return Number(cp) < 20200 ? '2A' : '2B'
  return cp.slice(0, 2)
}

const regionDe = (lieu) => lieu?.region || (lieu?.departement ? REGION_DU_DEPARTEMENT.get(lieu.departement) : null) || null

// ——— Mots de l'entreprise ———

// mots : chaque mot des noms de l'entreprise et de son domaine ; entiers : le
// nom ou l'étiquette de domaine en entier (« martin » de martin.fr). Un
// prénom n'est le nom de l'entreprise que s'il en est un entier : dans
// « jean.dupont@jeandupont.fr », « jean » reste un prénom.
function motsDe(textes, { mots = new Set(), entiers = new Set() } = {}) {
  for (const texte of textes) {
    const morceaux = sansAccents(texte).split(/[^a-z0-9]+/).filter(Boolean)
    for (const m of morceaux) if (m.length >= 2 && !/^\d+$/.test(m)) mots.add(m)
    const colle = morceaux.join('')
    const sansLiaisons = morceaux.filter((m) => !LIAISONS.has(m)).join('')
    for (const entier of [colle, sansLiaisons]) {
      if (entier.length >= 3) {
        mots.add(entier)
        entiers.add(entier)
      }
    }
    if (morceaux.length === 1 && colle.length >= 2) entiers.add(colle)
    // Initiales d'un nom de deux mots ou plus : « Dupont Logistique Méditerranée » → dlm.
    const pleins = morceaux.filter((m) => !LIAISONS.has(m) && /^[a-z]/.test(m))
    if (pleins.length >= 2) mots.add(pleins.map((m) => m[0]).join(''))
  }
  return { mots, entiers }
}

const etiquettesDuDomaine = (domaine) => {
  const etiquettes = String(domaine || '').toLowerCase().split('.').filter(Boolean)
  return etiquettes.slice(0, -1).filter((e) => e !== 'www')
}

// Prénoms et noms des dirigeants personnes physiques du registre.
function motsDesDirigeants(dirigeants) {
  const prenoms = new Set()
  const noms = new Set()
  for (const d of Array.isArray(dirigeants) ? dirigeants : []) {
    if (!d || String(d.type || '').includes('morale') || d.siren) continue
    for (const [texte, cible] of [[d.prenoms, prenoms], [d.prenom, prenoms], [d.nom, noms]]) {
      for (const m of sansAccents(texte).split(/[^a-z]+/)) if (m.length >= 3) cible.add(m)
    }
  }
  return { prenoms, noms, tous: new Set([...prenoms, ...noms]) }
}

// « jdupont », « dupontj », « jeandupont » : un nom de dirigeant collé à une
// initiale, ou son prénom collé à un autre mot.
function colleAUnDirigeant(mot, { prenoms, noms }) {
  for (const nom of noms) {
    if (mot !== nom && ((mot.endsWith(nom) && mot.length - nom.length <= 2) || (mot.startsWith(nom) && mot.length - nom.length <= 2))) return true
  }
  for (const prenom of prenoms) if (mot.startsWith(prenom) && mot.length - prenom.length >= 3) return true
  return false
}

// ——— Analyse ———

const estFonction = (mot) => MOTS_FONCTION.has(mot) || ACRONYMES.has(mot)

// « contactlyon », « rhparis », « jobsuk », « globalhr » : un mot de fonction
// collé à un mot que `reconnu` accepte (lieu, pays, groupe, nom de
// l'entreprise, autre fonction). Rend ce reste, ou null.
function collageDeFonction(mot, reconnu) {
  for (let i = 2; i <= mot.length - 2; i += 1) {
    const [a, b] = [mot.slice(0, i), mot.slice(i)]
    if (estFonction(a) && reconnu(b)) return b
    if (estFonction(b) && reconnu(a)) return a
  }
  return null
}

/**
 * Analyse la partie locale d'une adresse.
 * contexte : { noms: [nom légal, sigle, nom commercial, enseignes…],
 *   dirigeants: fiche.dirigeants, codePostal, domaineSite }.
 * Rend { nominative, motif, groupe, etranger, lieux: [{ departement?, region? }],
 *   autreRegion, memeLieu } ; motif dit pourquoi elle est nominative (pour les
 *   tests et la mesure), jamais l'adresse.
 */
export function analyserBoite(email, contexte = {}) {
  const adresse = String(email || '').trim().toLowerCase()
  const arobase = adresse.lastIndexOf('@')
  const locale = arobase > 0 ? adresse.slice(0, arobase) : adresse
  const domaine = arobase > 0 ? adresse.slice(arobase + 1) : ''
  const noms = motsDe((Array.isArray(contexte.noms) ? contexte.noms : [contexte.noms]).filter(Boolean))
  for (const d of [domaine, contexte.domaineSite]) motsDe(etiquettesDuDomaine(d), noms)
  const entreprise = noms.mots
  const dirigeants = motsDesDirigeants(contexte.dirigeants)

  const bruts = locale.split(/[._+\-]+/).map((m) => m.replace(/\d+/g, '')).filter(Boolean)
  const jetons = bruts.map((m) => (m === 'st' ? 'saint' : m === 'ste' ? 'sainte' : m))
  const types = jetons.map(() => null)
  const lieux = []
  let groupe = false
  let etranger = false

  // Lieux de plusieurs mots (« saint-etienne », « la-seyne-sur-mer », « aix-en-provence »).
  for (let i = 0; i < jetons.length; i += 1) {
    for (let n = Math.min(5, jetons.length - i); n >= 2; n -= 1) {
      const joint = jetons.slice(i, i + n).join('')
      const lieu = LIEUX.get(joint) || (PAYS.has(joint) ? 'pays' : null)
      if (!lieu) continue
      for (let k = i; k < i + n; k += 1) types[k] = lieu === 'pays' ? 'pays' : 'lieu'
      if (lieu === 'pays') etranger = true
      else lieux.push(lieu)
      i += n - 1
      break
    }
  }
  // « saint-X », « sainte-X » : un lieu, même si X est un prénom.
  for (let i = 0; i < jetons.length - 1; i += 1) {
    if ((jetons[i] === 'saint' || jetons[i] === 'sainte') && !types[i + 1]) {
      types[i] = 'lieu'
      types[i + 1] = 'lieu'
    }
  }

  const fonctionPresente = jetons.some((m, i) => !types[i] && estFonction(m))
  jetons.forEach((mot, i) => {
    if (types[i]) return
    if (CODES_PAYS.has(mot) && jetons.length > 1 && fonctionPresente && (i === 0 || i === jetons.length - 1)) {
      types[i] = 'pays'
      etranger = true
    } else if (LIAISONS.has(mot) && jetons.length > 1) types[i] = 'liaison'
    else if (estFonction(mot)) types[i] = 'fonction'
    // Un prénom courant reste un prénom, sauf s'il est le nom entier de
    // l'entreprise ou de son domaine (« martin@martin.fr »).
    else if (PRENOMS.has(mot) && !noms.entiers.has(mot)) types[i] = 'prenom'
    else if (entreprise.has(mot)) types[i] = 'entreprise'
    else if (dirigeants.tous.has(mot)) types[i] = 'personne'
    else if (LIEUX.has(mot)) {
      types[i] = AMBIGUS.has(mot) ? 'lieu_prenom' : 'lieu'
      lieux.push(LIEUX.get(mot))
    } else if (PAYS.has(mot)) {
      types[i] = 'pays'
      etranger = true
    } else if (MOTS_GROUPE.has(mot)) {
      types[i] = 'groupe'
      groupe = true
    } else if (mot.length === 1) types[i] = 'initiale'
    else if (AMBIGUS.has(mot)) types[i] = 'ambigu'
    else {
      const reste = collageDeFonction(mot, (m) => LIEUX.has(m) || PAYS.has(m) || MOTS_GROUPE.has(m) || entreprise.has(m) || estFonction(m))
      if (reste) {
        types[i] = 'fonction'
        if (LIEUX.has(reste)) lieux.push(LIEUX.get(reste))
        if (PAYS.has(reste)) etranger = true
        if (MOTS_GROUPE.has(reste)) groupe = true
        return
      }
      // Initiale(s) collée(s) au nom d'un dirigeant (« jdupont »), ou son
      // prénom collé à autre chose (« jeandupont »).
      if (colleAUnDirigeant(mot, dirigeants)) {
        types[i] = 'personne'
        return
      }
      // Un prénom d'au moins cinq lettres collé à un mot d'au moins quatre
      // (« christophedupont ») ; « annonces » ou « marches » ne commencent pas
      // par un prénom aussi long.
      for (let k = mot.length - 4; k >= 5; k -= 1) {
        const debut = mot.slice(0, k)
        const fin = mot.slice(k)
        if (PRENOMS.has(debut) && !estFonction(fin) && !LIEUX.has(fin)) {
          types[i] = 'prenom'
          return
        }
      }
      types[i] = 'inconnu'
    }
  })

  const significatifs = types.filter((t) => t !== 'liaison')
  const NOMMABLES = new Set(['inconnu', 'ambigu', 'initiale', 'lieu_prenom', 'prenom'])
  // Un nom de famille peut être celui de l'entreprise familiale : « j.dupont »
  // ou « marine.dupont » chez Dupont et Fils restent des personnes.
  const voisins = (i) => [types[i - 1], types[i + 1]]
  let motif = null
  // Le nom entier de l'entreprise, même coupé (« dupont.et.fils », « e.leclerc ») : sa boîte.
  if (noms.entiers.has(jetons.join(''))) motif = null
  else if (types.includes('personne')) motif = 'dirigeant'
  else if (types.includes('prenom')) motif = 'prenom'
  else if (types.some((t, i) => t === 'initiale' && voisins(i).some((v) => ['inconnu', 'ambigu', 'lieu_prenom', 'entreprise'].includes(v)))) {
    motif = 'initiale_nom'
  } else if (types.some((t, i) => (t === 'ambigu' || t === 'lieu_prenom') && voisins(i).includes('entreprise'))) {
    motif = 'prenom_nom'
  } else if (significatifs.length >= 2 && significatifs.length <= 3 && significatifs.every((t) => NOMMABLES.has(t))
    && (significatifs.length === 2 || significatifs.some((t) => t !== 'inconnu'))) {
    motif = 'prenom_nom'
  } else if (significatifs.length === 1 && significatifs[0] === 'initiale') {
    motif = 'initiales'
  } else if (significatifs.length === 1 && significatifs[0] === 'inconnu' && /^(?:[a-z]{2}|[bcdfghjklmnpqrstvwxz]{3})$/.test(jetons[types.indexOf('inconnu')])) {
    // « jd@ », « jmd@ » : des initiales, sauf sigle de fonction ou de
    // l'entreprise. Trois lettres avec une voyelle forment souvent un mot
    // (« art@ », « bio@ », « spa@ ») : non jugées.
    motif = 'initiales'
  }

  const departement = departementDuCodePostal(contexte.codePostal)
  const region = departement ? REGION_DU_DEPARTEMENT.get(departement) || null : null
  const villeEtablissement = sansAccents(contexte.ville).replace(/[^a-z]/g, '')
  const lieuxConnus = lieux.filter((l) => regionDe(l))
  const memeLieu = lieux.some((l) => (departement && l.departement === departement)) || (villeEtablissement && jetons.join('').includes(villeEtablissement) && villeEtablissement.length >= 3)
  const autreRegion = Boolean(region) && lieuxConnus.length > 0 && !memeLieu && lieuxConnus.every((l) => regionDe(l) !== region)

  return {
    nominative: motif !== null,
    motif,
    groupe,
    etranger,
    lieux,
    autreRegion,
    memeLieu: Boolean(memeLieu),
  }
}

/** La boîte est-elle nominative (celle d'une personne) ? */
export function boiteNominative(email, contexte = {}) {
  return analyserBoite(email, contexte).nominative
}

/**
 * La page est-elle celle d'une entité d'un autre pays (« /en-gb/ »,
 * « /fr-be/ », « /uk/ », « /deutschland/ ») ? Une simple version en langue
 * étrangère (« /en/ », « /de/ ») ne l'est pas.
 */
export function pageEtrangere(url) {
  let chemin
  try {
    chemin = new URL(String(url)).pathname
  } catch {
    return false
  }
  for (const segment of sansAccents(decodeURIComponent(chemin)).split('/').filter(Boolean).slice(0, 4)) {
    const locale = segment.match(/^([a-z]{2})[-_]([a-z]{2})$/)
    if (locale) {
      if (locale[2] !== 'fr') return true
      continue
    }
    const mot = segment.replace(/[^a-z]/g, '')
    if (SEGMENTS_PAYS.has(segment) || (mot.length >= 4 && PAYS.has(mot))) return true
  }
  return false
}

/**
 * La boîte peut-elle être gardée pour cette entreprise ? Jamais nominative,
 * jamais d'une filiale d'un autre pays (partie locale ou page), jamais d'une
 * agence d'une autre région que l'établissement.
 */
export function boiteRecevable(email, { url = null, ...contexte } = {}) {
  const analyse = analyserBoite(email, contexte)
  if (analyse.nominative) return { ok: false, motif: 'nominative', analyse }
  if (analyse.etranger || (url && pageEtrangere(url))) return { ok: false, motif: 'entite_etrangere', analyse }
  if (analyse.autreRegion) return { ok: false, motif: 'autre_region', analyse }
  return { ok: true, motif: null, analyse }
}
