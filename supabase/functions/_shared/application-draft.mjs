function cleanInline(value, maxLength) {
  return String(value || '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

function requireText(value, label, minLength, maxLength) {
  const clean = cleanInline(value, maxLength)
  if (clean.length < minLength) throw new TypeError(`${label} insuffisant.`)
  return clean
}

// « sur un poste de administrateur », « à partir de octobre » : l'élision
// devant une voyelle. Le h est laissé de côté, muet ou aspiré selon le mot.
const VOYELLE = /^[aeiouyàâäéèêëîïôöùûüœ]/i

function lier(prefixe, mot) {
  return VOYELLE.test(mot) ? `${prefixe.slice(0, -1)}’${mot}` : `${prefixe} ${mot}`
}

// Le registre (API Recherche d'entreprises) écrit les noms en capitales :
// « rejoindre COMPTOIR ELECTRIQUE FRANCAIS (CEF) » se lisait comme une fiche
// recopiée, pas comme une lettre. nomLisible ne fait que changer la casse,
// retirer la forme juridique et l'alias final, et remettre les accents d'une
// liste fermée : rien n'est ajouté au nom. Dans le doute, un mot reste
// capitalisé sans accent plutôt que deviné (« Thevenin » et non « Thévenin »).

// Formes juridiques : un statut, pas le nom qu'on écrit à quelqu'un.
const FORMES_JURIDIQUES = new Set(['SAS', 'SARL', 'SA', 'SASU', 'EURL', 'SNC', 'SCI', 'SCOP'])

// Sigles qui contiennent une voyelle : sans eux, la règle « court et sans
// voyelle » écrirait « Edf » ou « Ehpad ». Liste fermée, comme les accents.
const SIGLES = new Set([
  'AS', 'BP', 'CEF', 'CSF', 'DSC', 'EDF', 'GDF', 'GRDF', 'RTE', 'SNCF', 'RATP', 'CIC', 'IBM', 'AXA', 'PME', 'TPE',
  'ESAT', 'EHPAD', 'IME', 'CHU', 'CCAS', 'CPAM', 'CAF', 'URSSAF', 'ADMR', 'APF', 'AFPA', 'OPH', 'GIE',
])

// Hors premier mot, ces petits mots s'écrivent en minuscules dans un nom.
// Particules étrangères comprises (« Stores di Lucca », « Van der Meer ») :
// en tête de nom, la règle du premier mot les remet en majuscule.
const PARTICULES = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'et', 'en', 'au', 'aux', 'sur', 'sous', 'di', 'da', 'del', 'della', 'van', 'von', 'der'])

// Mots fréquents des raisons sociales dont la forme sans accent n'a qu'une
// lecture possible. « COTE » (côte, coté, cote) ou « MARCHE » (marché,
// marche) n'y sont pas : un accent faux serait pire que pas d'accent.
const ACCENTS = Object.freeze({
  materiaux: 'matériaux', materiel: 'matériel', materiels: 'matériels',
  electrique: 'électrique', electriques: 'électriques', electricite: 'électricité',
  electricien: 'électricien', electriciens: 'électriciens',
  electronique: 'électronique', electroniques: 'électroniques', electromenager: 'électroménager',
  francais: 'français', francaise: 'française', francaises: 'françaises',
  general: 'général', generale: 'générale', generales: 'générales', generaux: 'généraux',
  societe: 'société', societes: 'sociétés',
  energie: 'énergie', energies: 'énergies', energetique: 'énergétique',
  securite: 'sécurité', surete: 'sûreté', prevention: 'prévention',
  equipement: 'équipement', equipements: 'équipements',
  metallurgie: 'métallurgie', metallique: 'métallique', metalliques: 'métalliques', metaux: 'métaux',
  telecommunications: 'télécommunications', telecom: 'télécom', telecoms: 'télécoms',
  systeme: 'système', systemes: 'systèmes',
  developpement: 'développement',
  regional: 'régional', regionale: 'régionale', regionaux: 'régionaux',
  mediterranee: 'méditerranée', mediterraneen: 'méditerranéen', mediterraneenne: 'méditerranéenne',
  europeen: 'européen', europeenne: 'européenne',
  ingenierie: 'ingénierie', ingenieurs: 'ingénieurs', genie: 'génie', etudes: 'études',
  cooperative: 'coopérative', federation: 'fédération',
  batiment: 'bâtiment', batiments: 'bâtiments', renovation: 'rénovation', reparation: 'réparation',
  depannage: 'dépannage', eclairage: 'éclairage', proprete: 'propreté', qualite: 'qualité', precision: 'précision',
  mecanique: 'mécanique', vehicule: 'véhicule', vehicules: 'véhicules', aeronautique: 'aéronautique',
  pieces: 'pièces', detachees: 'détachées',
  reseau: 'réseau', reseaux: 'réseaux', numerique: 'numérique',
  creation: 'création', creations: 'créations', negoce: 'négoce', immobiliere: 'immobilière',
  hotel: 'hôtel', hotellerie: 'hôtellerie', cafe: 'café', patisserie: 'pâtisserie', chateau: 'château',
  medical: 'médical', medicale: 'médicale', sante: 'santé',
  economie: 'économie', ecole: 'école', education: 'éducation',
  ile: 'île', vallee: 'vallée', region: 'région', metropole: 'métropole', departement: 'département',
  interim: 'intérim', decoration: 'décoration', elevage: 'élevage', cereales: 'céréales',
  epicerie: 'épicerie', creche: 'crèche', residence: 'résidence', medicaments: 'médicaments',
  freres: 'frères', associes: 'associés',
})

const VOYELLE_MAJUSCULE = /[AEIOUYÀÂÄÉÈÊËÎÏÔÖÙÛÜŸŒÆ]/u
// « D.S.C », « T.D », « S.A.S » : un sigle pointé reste tel quel.
const SIGLE_POINTE = /^\p{L}{1,2}(\.\p{L}{1,2})+$/u

function enTitre(mot) {
  return mot.charAt(0).toUpperCase() + mot.slice(1)
}

function motLisible(mot, premier) {
  // « 3M », « A2B », « 2000 » : un chiffre dit une marque, on ne touche à rien.
  if (!mot || /\p{N}/u.test(mot) || !/\p{L}/u.test(mot)) return mot
  if (SIGLES.has(mot)) return mot
  if (mot.length >= 2 && mot.length <= 4 && !VOYELLE_MAJUSCULE.test(mot)) return mot
  const bas = mot.toLowerCase()
  if (!premier && PARTICULES.has(bas)) return bas
  // hasOwn : « CONSTRUCTOR » ne doit pas lire une propriété héritée d'Object.
  return enTitre(Object.hasOwn(ACCENTS, bas) ? ACCENTS[bas] : bas)
}

function partieLisible(partie, premier) {
  if (SIGLE_POINTE.test(partie)) return partie
  // « D'ELECTRICITE », « L'ATELIER » : l'article élidé suit la règle des
  // particules, le mot qui suit garde sa majuscule.
  const elision = /^([DL])(['’])(\p{L}.*)$/u.exec(partie)
  if (elision) {
    return `${premier ? elision[1] : elision[1].toLowerCase()}${elision[2]}${partieLisible(elision[3], true)}`
  }
  return partie.split(/(['’.])/).map((morceau, index, morceaux) => {
    if (index % 2) return morceau
    // « MCDONALD'S » : le s du possessif reste en minuscule.
    if (morceau === 'S' && index > 0 && /['’]/.test(morceaux[index - 1]) && index === morceaux.length - 1) return 's'
    return motLisible(morceau, premier && index === 0)
  }).join('')
}

function jetonLisible(jeton, premier) {
  // Ponctuation collée (« (CEF) », « DUPONT, », « S.A.S. ») : gardée autour du mot.
  const [, avant, coeur, apres] = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u.exec(jeton)
  // « PARE-BRISE », « ILE-DE-FRANCE » : chaque partie d'un mot composé.
  const parties = coeur.split(/([-/&+])/)
  return avant + parties.map((partie, index) => (index % 2 ? partie : partieLisible(partie, premier && index === 0))).join('') + apres
}

const estForme = (jeton) => FORMES_JURIDIQUES.has(jeton.replace(/[^\p{L}]/gu, ''))

// Le registre écrit la forme après le nom (« DUPONT SAS », « CARGLASS S.A.S. ») :
// c'est là seulement qu'elle est sûrement un statut. En tête, « SAS INSTITUTE »,
// « SNC LAVALIN » ou « SA DES EAUX MINERALES D'EVIAN » : le jeton fait partie de
// la marque, et le retirer nommait une autre entreprise (« Institute ») ou un
// simple mot. En tête, seule une forme pointée (« S.A.R.L. DUPONT ») est donc
// retirée ; « SAS Dupont » reste exact, « Dupont » pour « SAS DUPONT » serait
// une supposition. Au milieu, « SA » peut être un mot du nom : jamais touché.
function sansFormeJuridique(texte) {
  const jetons = texte.split(' ').filter(Boolean)
  while (jetons.length && estForme(jetons.at(-1))) jetons.pop()
  while (jetons.length && estForme(jetons[0]) && jetons[0].includes('.')) jetons.shift()
  return jetons
}

// Il doit rester un vrai mot : deux signes au moins, ni forme juridique ni
// particule. « LA SCOP » sans sa forme donnait « La », « SCI DU MOULIN » aurait
// pu donner « Du Moulin » : compter les lettres ne suffisait pas.
const resteUnNom = (jetons) => jetons.some((jeton) => {
  if (estForme(jeton)) return false
  const coeur = jeton.replace(/[^\p{L}\p{N}]/gu, '')
  return coeur.length >= 2 && !PARTICULES.has(coeur.toLowerCase())
})

// Après une forme gardée en tête, l'article qui ouvre le nom reprend sa
// majuscule (« SARL Les Jardins »), comme s'il était le premier mot ; « du »,
// « des », « d' » restent des liaisons (« SCI du Moulin »).
const ARTICLES = new Set(['le', 'la', 'les'])
const ouvreLeNom = (jeton) => ARTICLES.has(jeton.toLowerCase()) || /^L['’]/u.test(jeton)

export function nomLisible(nom) {
  const propre = cleanInline(nom, 180).normalize('NFC')
  // Une casse mixte vient de l'entreprise elle-même (« Studio Exemple »,
  // « iRobot ») : on la garde telle quelle.
  if (/\p{Ll}/u.test(propre) || !/\p{Lu}/u.test(propre)) return propre

  // « CARGLASS S.A.S. (CARGLASS PARE-BRISE COURBEVOIE) » : l'alias final
  // (sigle, enseigne d'un établissement) alourdit la phrase. Il ne sert que si
  // le nom principal est vide, comme « SAS (DUPONT) ».
  const alias = /^(.*?)\s*\(([^()]*)\)$/u.exec(propre)
  let jetons = sansFormeJuridique(alias ? alias[1] : propre)
  if (alias && !resteUnNom(jetons)) jetons = sansFormeJuridique(alias[2])
  // Rien de lisible après retrait (« SAS », « SAS X », « LA SCOP ») : le nom
  // tel que le registre l'écrit, plutôt qu'un « Sas » ou un « La » qui
  // n'existent pas.
  if (!resteUnNom(jetons)) return propre
  // Un nom d'un seul mot de quatre lettres au plus (« LAB », « AXA », « IKEA »)
  // est presque toujours un sigle ou une marque écrite ainsi : « Lab » le
  // déformerait.
  if (jetons.length === 1 && /^\p{Lu}{2,4}$/u.test(jetons[0])) return jetons[0]
  // Une forme gardée en tête s'écrit comme le registre (« SNC », « SA ») :
  // en casse de titre, « Sa » ou « Sarl » ne seraient plus un statut.
  const formeEnTete = estForme(jetons[0])
  return jetons.map((jeton, index) => {
    if (index === 0 && formeEnTete) return jeton
    const premier = index === 0 || (index === 1 && formeEnTete && ouvreLeNom(jeton))
    return jetonLisible(jeton, premier)
  }).join(' ')
}

// « bioMérieux Website » : le nom d'un site, pas celui d'une entreprise.
export const sansMotDeSite = (nom) => String(nom ?? '').replace(/\s+(?:website|(?:site|web)\s+(?:web|internet|officiel|site)|official\s+(?:web\s?)?site)$/iu, '').trim()

/** Le nom à écrire dans la lettre : celui que l'entreprise se donne (celui de la carte), sinon celui du registre. */
export function nomPourLettre(nomUsage, nomOfficiel) {
  const usage = sansMotDeSite(nomUsage)
  return usage.length >= 2 ? usage : nomOfficiel
}

// Exportés pour redaction-ia.mjs : l'IA reçoit le même libellé que la lettre.
export const CONTRACT_LABELS = Object.freeze({
  stage: 'un stage',
  alternance: 'une alternance',
  premier_emploi: 'un premier emploi',
})

export function composeApplicationDraft(input) {
  const firstName = requireText(input.candidate?.firstName, 'Prénom', 2, 60)
  const targetRole = requireText(input.candidate?.targetRole, 'Métier visé', 2, 120)
  const profileSentence = requireText(input.candidate?.profileSentence, 'Résumé du profil', 20, 500)
  const availableFrom = requireText(input.candidate?.availableFrom, 'Disponibilité', 4, 80)
  // Le nom tel que le registre l'écrit est contrôlé, puis rendu lisible pour la lettre.
  const companyName = nomLisible(requireText(input.company?.name, 'Entreprise', 2, 180))
  // La raison de correspondance (secteur, taille, ville) reste à l'écran pour
  // la personne, mais n'entre plus dans la lettre : lue par l'entreprise, elle
  // sonnait comme une fiche de registre recopiée. Décision produit, 23/09/2026.
  const contract = Object.hasOwn(CONTRACT_LABELS, String(input.candidate?.contract)) ? CONTRACT_LABELS[input.candidate.contract] : null
  if (!contract) throw new TypeError('Type de recherche inconnu.')

  const skills = [...new Set((input.candidate?.skills || [])
    .map((skill) => cleanInline(skill, 80))
    .filter(Boolean))]
    .slice(0, 3)

  if (!skills.length) throw new TypeError('Au moins une compétence est nécessaire.')

  const contactName = cleanInline(input.contact?.name, 120)
  const greeting = contactName ? `Bonjour ${contactName},` : 'Bonjour,'
  const skillsSentence = skills.length === 1
    ? skills[0]
    : `${skills.slice(0, -1).join(', ')} et ${skills.at(-1)}`

  // Phrase sur l'activité de l'entreprise, déjà validée par
  // redaction-ia.mjs contre le texte de son site (drapeau REDACTION_IA, éteint
  // par défaut). Absente, la lettre est la lettre modèle, octet pour octet.
  const companySentence = cleanInline(input.phraseEntreprise, 240)

  // Le CV lu par lecture-cv.mjs passe avant les réponses du questionnaire : la
  // lettre s'appuie sur le vrai parcours, ligne pour ligne. Une liste, parce
  // que des intitulés recopiés ne se conjuguent pas sans risque de les fausser.
  const cv = input.cv?.experiences?.length || input.cv?.formation ? input.cv : null
  const parcours = cv && [
    ['Expérience', (cv.experiences || []).join(' ; ')],
    ['Formation', cv.formation],
    ['Compétences', (cv.competences?.length ? cv.competences : skills).join(', ')],
    ['Langues', (cv.langues || []).join(', ')],
  ].filter(([, valeur]) => valeur).map(([titre, valeur]) => `- ${titre}\u00a0: ${cleanInline(valeur, 260)}`)

  // Avec un CV lu, l'objet dit la recherche, le métier, la date et le diplôme
  // tel que le CV l'écrit (sans l'école, qui suit la virgule). Trop long ou
  // réduit à une date, le diplôme est laissé de côté.
  const diplome = cleanInline(cv?.formation, 260).split(/,| [-–—|] /)[0].trim()
  const recherche = contract.replace(/^une? /, '')
  const subject = cv
    ? `${recherche[0].toUpperCase()}${recherche.slice(1)}\u00a0: ${targetRole}, dès ${availableFrom}${/\p{L}{2}/u.test(diplome) && diplome.length <= 60 ? ` (${diplome.replace(/[()]/g, '')})` : ''}`
    : `Candidature spontanée — ${targetRole}`
  const body = [
    greeting,
    '',
    `Je me permets de vous adresser ma candidature spontanée pour rejoindre ${companyName}.${companySentence ? ` ${companySentence}` : ''}`,
    '',
    // « sur un poste de » : l'intitulé, souvent au masculin dans le
    // questionnaire, nomme le poste. « En tant que chargé de communication »
    // décrivait la personne qui écrit, au masculin pour toutes.
    `Je recherche ${contract} ${lier('sur un poste de', targetRole)}, ${lier('à partir de', availableFrom)}.${cv ? '' : ` ${profileSentence}`}`,
    '',
    // Le profil ne dit pas le genre de la personne : aucune tournure accordée
    // (« Je serais heureux » écrivait au masculin pour tout le monde).
    // Les compétences arrivent en noms nus (« rédaction », « travail en
    // équipe ») : « Je pourrais notamment mobiliser rédaction » n'était pas du
    // français. Après les deux-points, la liste se lit sans article ; une
    // espace insécable les précède, comme le veut la typographie française,
    // et les empêche de partir seuls à la ligne.
    ...(cv ? ['Mon parcours en quelques repères\u00a0:', ...parcours, ''] : []),
    `${cv ? '' : `Je peux notamment m’appuyer sur ${skills.length === 1 ? 'cette compétence' : 'ces compétences'} : ${skillsSentence}. `}J’aurais plaisir à échanger avec vous si mon profil peut répondre à un besoin actuel ou à venir.`,
    '',
    'Mon CV est joint à ce message. Merci pour votre attention.',
    '',
    `Bien cordialement,`,
    firstName,
  ].join('\n')

  return {
    subject,
    body,
    factsUsed: {
      candidate: cv
        ? ['firstName', 'targetRole', 'contract', 'availableFrom', 'cv']
        : ['firstName', 'targetRole', 'contract', 'profileSentence', 'availableFrom', 'skills'],
      company: companySentence ? ['name', 'site:activite'] : ['name'],
      contact: contactName ? ['name'] : [],
    },
  }
}

// « 2026-10-01 » devient « octobre 2026 » : la disponibilité se lit dans la
// lettre comme une personne l'écrirait. Un mois déjà passé devient
// « maintenant » : « dès novembre 2026 », écrit fin décembre, daterait la lettre.
export function moisLisible(valeur, aujourdhui = new Date()) {
  const date = new Date(`${valeur}T00:00:00Z`)
  if (Number.isNaN(date.valueOf())) throw new TypeError('availability_invalid')
  const mois = (jour) => jour.getUTCFullYear() * 12 + jour.getUTCMonth()
  if (mois(date) < mois(aujourdhui)) return 'maintenant'
  return new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date)
}
