// Déduction d'adresses : des candidates à faire vérifier, jamais des adresses
// publiées.
//
// Quand le site officiel n'écrit aucune adresse utile, on peut encore
// proposer celles que l'entreprise a de bonnes chances d'avoir : ses boîtes de
// fonction (recrutement@, rh@, contact@) et celles de ses dirigeants inscrits
// au registre, écrites selon le modèle que le domaine emploie (prenom.nom@…).
// Aucune n'est crue : chacune doit passer par un vérificateur SMTP avant tout
// envoi, et une adresse déduite ne prend jamais le statut « publiée »
//. Fonctions pures : ni réseau, ni journal, aucune donnée
// personnelle écrite nulle part.
//
// Les ordres ci-dessous sont des hypothèses de départ, pas des mesures :
// evaluerDeduction() sert à les confronter aux adresses réellement publiées.
import { SERVICES_PAR_CIBLAGE } from './contact-discovery.mjs'

/** Modèles de partie locale reconnus, dans l'ordre qui départage deux modèles à égalité. */
export const MODELES = Object.freeze([
  'prenom.nom', 'p.nom', 'pnom', 'prenomnom', 'prenom', 'nom', 'prenom-nom', 'prenom_nom', 'nom.prenom', 'p-nom',
])
// Un mot seul (lyon@, paris@) ressemble autant à une boîte de lieu qu'à un
// prénom : il ne se lit comme tel que pour un nom sûr, venu du registre.
const DEUX_PARTIES = Object.freeze(MODELES.filter((modele) => modele !== 'prenom' && modele !== 'nom'))

const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/
const LOCALE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/
const DOMAINE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

// Tranches INSEE « NN » (non déclarée), « 00 » (aucun salarié), puis de 1 à
// 9 salariés : pas de service du personnel, la boîte de contact est lue par
// le patron lui-même et un recrutement@ existe rarement.
const MOINS_DE_DIX = new Set(['NN', '00', '01', '02', '03'])
// Jusqu'à cinq salariés, chacun a souvent son seul prénom pour adresse.
const JUSQU_A_CINQ = new Set(['NN', '00', '01', '02'])
// À partir de cinquante salariés, une boîte « emploi » dédiée devient plausible.
const CINQUANTE_ET_PLUS = new Set(['21', '22', '31', '32', '41', '42', '51', '52', '53'])

const MODELES_PAR_DEFAUT = ['prenom.nom', 'p.nom', 'prenom', 'pnom']
const MODELES_TRES_PETITES = ['prenom', 'prenom.nom', 'p.nom', 'pnom']

// Particules qui peuvent tomber dans l'usage (« de la Fontaine » → Fontaine).
// « le » et « la » seuls font partie du nom (Le Goff, La Fontaine) : ils ne
// tombent qu'à la suite d'un « de ».
const PARTICULES = new Set(['de', 'du', 'des', 'd'])
const ARTICLES = new Set(['la', 'le', 'les', 'l'])
const CIVILITES = new Set(['m', 'mr', 'mme', 'mlle', 'monsieur', 'madame', 'mademoiselle', 'dr', 'docteur', 'me', 'maitre', 'pr', 'professeur'])

// Mots d'une boîte de fonction : une adresse qui en contient un n'est pas
// celle d'une personne et ne dit rien du modèle du domaine.
export const MOTS_DE_FONCTION = new Set([
  'recrutement', 'recrutements', 'rh', 'drh', 'job', 'jobs', 'career', 'careers', 'carriere', 'carrieres',
  'emploi', 'emplois', 'candidature', 'candidatures', 'talent', 'talents', 'stage', 'stages', 'alternance',
  'contact', 'contacts', 'info', 'infos', 'information', 'informations', 'accueil', 'direction', 'secretariat',
  'bonjour', 'hello', 'commercial', 'commerciale', 'administration', 'admin', 'compta', 'comptabilite',
  'service', 'services', 'client', 'clients', 'agence', 'siege', 'support', 'sav', 'office', 'equipe', 'team',
  'general', 'generale', 'ressources', 'humaines', 'communication', 'marketing', 'presse', 'press', 'noreply',
  'reply', 'repondre', 'webmaster', 'postmaster', 'facturation', 'factures', 'devis', 'commande', 'commandes',
  'boutique', 'magasin', 'atelier', 'reservation', 'reservations', 'rgpd', 'dpo', 'privacy', 'donnees',
  'juridique', 'legal', 'achats', 'vente', 'ventes', 'sales',
])
// Mots de lieu ou d'intitulé écrits près d'une adresse (« Agence de Lyon »,
// « Directeur Jean Dupont ») : jamais lus comme un prénom ou un nom.
const MOTS_DE_LIEU_OU_DE_TITRE = new Set([
  'bureau', 'bureaux', 'antenne', 'site', 'etablissement', 'usine', 'entrepot', 'depot', 'succursale', 'filiale',
  'groupe', 'pole', 'departement', 'cabinet', 'responsable', 'directeur', 'directrice', 'president', 'presidente',
  'gerant', 'gerante', 'assistant', 'assistante', 'charge', 'chargee', 'chef', 'adjoint', 'adjointe', 'fondateur',
  'fondatrice', 'associe', 'associee', 'manager',
])

// Boîtes qu'une candidature peut viser, reprises des adresses génériques de
// site-officiel.mjs : ce sont elles que la mesure compare aux rôles déduits.
const ROLE_VISE = /^(recrutement|recrutements|rh|drh|jobs?|careers?|carrieres?|emploi|emplois|candidatures?|talents?|stages?|alternance|contact|info|infos|accueil|direction|secretariat|bonjour|hello|commercial|administration|compta|comptabilite)$/

function ascii(texte) {
  return String(texte ?? '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/ß/g, 'ss')
    .replace(/ø/g, 'o')
    .replace(/ł/g, 'l')
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    // L'apostrophe colle : « d'Alembert » s'écrit dalembert dans une adresse.
    .replace(/['’ʼ‘`´]/g, '')
}

/**
 * Morceau de partie locale en ASCII minuscule : accents et ligatures
 * retirés, apostrophes collées (« d'Alembert » → dalembert), tout autre
 * caractère (espace, trait d'union, point) remplacé par `separateur` — rien
 * par défaut (« de la Fontaine » → delafontaine, « Jean-Pierre » →
 * jeanpierre), « - » pour garder un prénom composé (jean-pierre). Les
 * particules restent collées ici ; la variante sans particule
 * (« fontaine ») est décidée à la lecture du nom, pas dans ce morceau.
 */
export function normaliserPartie(texte, separateur = '') {
  const lien = ['', '-', '.', '_'].includes(separateur) ? separateur : ''
  return ascii(texte).split(/[^a-z0-9]+/).filter(Boolean).join(lien)
}

const colle = (texte) => texte.replace(/-/g, '')

// Mots d'un nom propre : l'espace et l'apostrophe séparent, le trait d'union lie.
function motsDe(texte) {
  return String(texte ?? '').split(/[\s'’ʼ,]+/).map((mot) => normaliserPartie(mot, '-')).filter(Boolean)
}

/**
 * Lit une personne, au format du registre ({ prenoms, nom }) ou d'usage
 * ({ prenom, nom }). Décisions :
 * - `prenoms` (état civil) sépare les prénoms par des espaces : seul le
 *   premier sert (« Jean Paul Marie » → jean), trait d'union gardé
 *   (« Jean-Pierre Louis » → jean-pierre) ;
 * - `prenom` (d'usage, écrit sur une page) est pris entier : une espace y lie
 *   un prénom composé (« Marie Claire » → marie-claire) ;
 * - le nom colle ses mots (« de la Fontaine » → delafontaine, « Le Goff » →
 *   legoff) et garde son trait d'union dans les modèles séparés
 *   (jean.martin-dupont) ; une particule de tête qui peut tomber donne une
 *   variante (fontaine), jamais « le » ou « la » seuls.
 */
function lirePersonne(source) {
  if (!source || typeof source !== 'object') return null
  const civils = Array.isArray(source.prenoms) ? source.prenoms.map(String) : String(source.prenoms ?? '').split(/[\s,]+/)
  const donnes = civils.map((prenom) => normaliserPartie(prenom, '-')).filter(Boolean)
  const prenom = normaliserPartie(source.prenom, '-') || donnes[0] || ''
  const motsDuNom = motsDe(source.nom)
  if (!prenom && !motsDuNom.length) return null

  let debut = 0
  while (debut < motsDuNom.length - 1 && PARTICULES.has(motsDuNom[debut])) debut += 1
  if (debut > 0 && debut < motsDuNom.length - 1 && ARTICLES.has(motsDuNom[debut])) debut += 1
  const nom = motsDuNom.join('')
  const nomSansParticule = debut > 0 ? motsDuNom.slice(debut).join('') : null

  // Pour reconnaître une adresse déjà écrite, on accepte toutes les graphies ;
  // pour en déduire une, seules les formes principales ci-dessus servent.
  const prenomsConnus = new Set()
  for (const variante of [prenom, ...donnes]) {
    prenomsConnus.add(variante)
    prenomsConnus.add(colle(variante))
  }
  const nomsConnus = new Set([nom, colle(nom), motsDuNom.join('-')])
  if (nomSansParticule) nomsConnus.add(nomSansParticule)
  return {
    prenom,
    nom,
    nomSansParticule,
    motsSignificatifs: motsDuNom.slice(debut),
    prenomsConnus: [...prenomsConnus].filter(Boolean),
    nomsConnus: [...nomsConnus].filter(Boolean),
  }
}

function initialesDe(prenom) {
  if (!prenom) return ['']
  const composees = prenom.split('-').map((morceau) => morceau[0]).join('')
  return [...new Set([prenom[0], composees])]
}

const ECRITURES = Object.freeze({
  'prenom.nom': (p, i, n) => (p && n ? `${p}.${n}` : ''),
  'p.nom': (p, i, n) => (i && n ? `${i}.${n}` : ''),
  pnom: (p, i, n) => (i && n ? `${i}${colle(n)}` : ''),
  prenomnom: (p, i, n) => (p && n ? `${colle(p)}${colle(n)}` : ''),
  prenom: (p) => p,
  nom: (p, i, n) => n,
  'prenom-nom': (p, i, n) => (p && n ? `${p}-${n}` : ''),
  prenom_nom: (p, i, n) => (p && n ? `${p}_${n}` : ''),
  'nom.prenom': (p, i, n) => (p && n ? `${n}.${p}` : ''),
  'p-nom': (p, i, n) => (i && n ? `${i}-${n}` : ''),
})

function ecrire(modele, prenom, nom) {
  const locale = ECRITURES[modele](prenom, prenom ? prenom[0] : '', nom)
  return locale && locale.length <= 64 && LOCALE.test(locale) ? locale : null
}

/** Le modèle, parmi `modeles`, selon lequel `locale` écrit le nom de cette personne, ou null. */
function modeleDe(locale, personne, modeles = MODELES) {
  const prenoms = personne.prenomsConnus.length ? personne.prenomsConnus : ['']
  const noms = personne.nomsConnus.length ? personne.nomsConnus : ['']
  for (const modele of modeles) {
    for (const p of prenoms) {
      for (const i of initialesDe(p)) {
        for (const n of noms) if (ECRITURES[modele](p, i, n) === locale) return modele
      }
    }
  }
  return null
}

function jetonsDuNom(texte) {
  return String(texte ?? '')
    .split(/[^\p{L}'’-]+/u)
    .filter((jeton) => jeton && !CIVILITES.has(normaliserPartie(jeton)))
}

const PETITS_MOTS = new Set([...PARTICULES, ...ARTICLES])

// Le nom écrit à côté d'une adresse (« Mme Marie MARTIN, DRH ») : les mots de
// fonction, de lieu et d'intitulé retirés, toutes les coupes de deux ou trois
// mots voisins restants sont essayées, dans les deux ordres. Un prénom ne
// contient ni particule ni article, un nom n'en finit pas. Ces lectures ne
// servent qu'aux modèles à deux parties (DEUX_PARTIES) : une fausse coupe
// n'écrit alors aucune adresse existante.
function personnesDuNom(nomProche) {
  const jetons = jetonsDuNom(nomProche)
    .filter((jeton) => {
      const mot = normaliserPartie(jeton)
      return !MOTS_DE_FONCTION.has(mot) && !MOTS_DE_LIEU_OU_DE_TITRE.has(mot)
    })
    .slice(0, 5)
  const lisible = (prenom, nom) => !prenom.some((mot) => PETITS_MOTS.has(normaliserPartie(mot)))
    && !PETITS_MOTS.has(normaliserPartie(nom[nom.length - 1]))
  const personnes = []
  for (let debut = 0; debut < jetons.length; debut += 1) {
    for (let fin = debut + 2; fin <= Math.min(jetons.length, debut + 3); fin += 1) {
      const fenetre = jetons.slice(debut, fin)
      for (let coupe = 1; coupe < fenetre.length; coupe += 1) {
        const avant = fenetre.slice(0, coupe)
        const apres = fenetre.slice(coupe)
        if (lisible(avant, apres)) personnes.push(lirePersonne({ prenom: avant.join(' '), nom: apres.join(' ') }))
        if (lisible(apres, avant)) personnes.push(lirePersonne({ prenom: apres.join(' '), nom: avant.join(' ') }))
      }
    }
  }
  return personnes.filter(Boolean)
}

function nommeLaPersonne(nomProche, personne) {
  const jetons = new Set(jetonsDuNom(nomProche).map((jeton) => normaliserPartie(jeton, '-')))
  return personne.motsSignificatifs.length > 0
    && personne.motsSignificatifs.every((mot) => jetons.has(mot))
    && personne.prenomsConnus.some((prenom) => jetons.has(prenom))
}

function estUneFonction(locale) {
  return locale.split(/[._+-]+/).some((mot) => MOTS_DE_FONCTION.has(mot))
}

// Forme d'une adresse sans nom connu. « x.y » ne distingue pas prenom.nom de
// nom.prenom : c'est la famille « point », tranchée ensuite par les adresses
// dont le nom est connu. Un mot seul, ou deux mots liés par un trait d'union
// (jean-pierre ou jean-dupont ?), ne se lit pas sans nom : on s'abstient.
function formeSeule(locale) {
  if (/\d/.test(locale)) return null
  const point = /^([a-z]+(?:-[a-z]+)*)\.([a-z]{2,}(?:-[a-z]+)*)$/.exec(locale)
  // de.bordeaux@ nomme un lieu : un prénom n'est jamais une particule.
  if (point && PETITS_MOTS.has(point[1])) return null
  if (point) {
    const initiale = point[1].length === 1 || (point[1].length === 2 && !/[aeiouy]/.test(point[1]))
    return initiale ? 'p.nom' : 'point'
  }
  if (/^[a-z]-[a-z]{2,}(?:-[a-z]+)*$/.test(locale)) return 'p-nom'
  if (/^[a-z]{2,}(?:-[a-z]+)*_[a-z]{2,}(?:-[a-z]+)*$/.test(locale)) return 'prenom_nom'
  return null
}

function lireObservees(liste) {
  const vues = new Map()
  for (const element of Array.isArray(liste) ? liste : []) {
    const brut = typeof element === 'string' ? element : element?.email
    const email = String(brut ?? '').trim().toLowerCase()
    if (!EMAIL.test(email) || vues.has(email)) continue
    const nomProche = typeof element === 'object' && element?.nomProche ? String(element.nomProche) : null
    vues.set(email, { email, nomProche })
  }
  return [...vues.values()]
}

function domaineValide(domaine) {
  const propre = String(domaine ?? '').trim().toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
  if (!DOMAINE.test(propre)) throw new TypeError('Domaine invalide.')
  return propre
}

function surLeDomaine(email, site) {
  const domaine = email.split('@')[1] || ''
  return domaine === site || domaine.endsWith(`.${site}`)
}

/**
 * Modèle d'adresse du domaine, lu sur les adresses personnelles écrites sur
 * son site. `observees` : [{ email, nomProche? }] ou des chaînes ;
 * `personnes` : [{ prenom | prenoms, nom }] connues par ailleurs (registre).
 * Une adresse rapprochée d'un nom compte pour son modèle exact ; sinon sa
 * seule forme parle (x.y → prenom.nom, ou nom.prenom si les noms connus le
 * montrent ; p.nom, p-nom, prenom_nom). Les modèles d'un seul mot (prenom,
 * nom) ne se lisent que sur un nom de `personnes` : près d'un simple texte,
 * lyon@ à côté de « Agence Lyon » voterait sinon pour eux. Les boîtes de
 * fonction ne comptent pas. Renvoie { modele, confiance, votes } :
 * `confiance` est le nombre d'adresses qui appuient le modèle retenu, 0 et
 * modele null sans indice.
 */
export function inferModele(observees, personnes = []) {
  const connues = (Array.isArray(personnes) ? personnes : []).map(lirePersonne).filter(Boolean)
  const nommes = {}
  const formes = {}
  for (const observee of lireObservees(observees)) {
    const locale = observee.email.split('@')[0]
    if (estUneFonction(locale)) continue
    const voisines = observee.nomProche ? personnesDuNom(observee.nomProche) : []
    const modele = voisines.map((personne) => modeleDe(locale, personne, DEUX_PARTIES)).find(Boolean)
      || connues.map((personne) => modeleDe(locale, personne)).find(Boolean)
    if (modele) {
      nommes[modele] = (nommes[modele] || 0) + 1
      continue
    }
    const forme = formeSeule(locale)
    if (forme) formes[forme] = (formes[forme] || 0) + 1
  }

  const votes = { ...nommes }
  const pointInverse = (nommes['nom.prenom'] || 0) > (nommes['prenom.nom'] || 0)
  for (const [forme, nombre] of Object.entries(formes)) {
    const modele = forme === 'point' ? (pointInverse ? 'nom.prenom' : 'prenom.nom') : forme
    votes[modele] = (votes[modele] || 0) + nombre
  }
  let modele = null
  let confiance = 0
  for (const candidat of MODELES) {
    if ((votes[candidat] || 0) > confiance) {
      modele = candidat
      confiance = votes[candidat]
    }
  }
  return { modele, confiance, votes }
}

function familleDuService(service) {
  const fiche = typeof service === 'string'
    ? (Object.hasOwn(SERVICES_PAR_CIBLAGE, service) ? SERVICES_PAR_CIBLAGE[service] : null)
    : service
  const departements = Array.isArray(fiche?.departements) ? fiche.departements : []
  if (departements.includes('hr')) return 'rh'
  if (departements.includes('it')) return 'informatique'
  return null
}

// recrutement@ d'abord, contact@ en dernier : ailleurs il sert surtout aux
// clients. Un métier des RH écrit d'abord au service RH lui-même ; les
// entreprises du numérique ont souvent un jobs@. Sous dix salariés, contact@
// passe devant : c'est la seule boîte que le patron lit à coup sûr.
function ordreDesRoles(service, tranche) {
  const famille = familleDuService(service)
  const roles = famille === 'rh'
    ? ['rh', 'recrutement', 'contact']
    : famille === 'informatique'
      ? ['recrutement', 'jobs', 'rh', 'contact']
      : ['recrutement', 'rh', 'contact']
  if (MOINS_DE_DIX.has(tranche)) return ['contact', ...roles.filter((role) => role !== 'contact')]
  if (CINQUANTE_ET_PLUS.has(tranche)) roles.splice(roles.indexOf('contact'), 0, 'emploi')
  return roles
}

function estPersonnePhysique(dirigeant) {
  if (!dirigeant || typeof dirigeant !== 'object') return false
  const type = ascii(dirigeant.type_dirigeant ?? dirigeant.type ?? '')
  if (type.includes('morale')) return false
  return !dirigeant.denomination && !dirigeant.siren
}

// Président, gérant, directeur général : ceux qui décident d'ouvrir une place.
// Un commissaire aux comptes contrôle sans diriger, un conseil de
// surveillance ne gère pas, un liquidateur n'embauche pas ; un administrateur
// n'est pas retenu non plus. Les délégués et vice-présidents viennent après.
function rangDeQualite(qualite) {
  const texte = ascii(qualite).replace(/[^a-z]+/g, ' ')
  if (!texte.trim() || /commissaire|surveillance|liquidat|judiciaire/.test(texte)) return null
  const second = /\b(delegue|deleguee|vice)\b/.test(texte)
  if (/\b(president|presidente|pdg|gerant|gerante|cogerant|cogerante|dirigeant|dirigeante)\b/.test(texte)) return second ? 2 : 0
  if (/\b(directeur|directrice) (general|generale)\b/.test(texte)) return second ? 2 : 1
  return null
}

function executifsDe(dirigeants) {
  return (Array.isArray(dirigeants) ? dirigeants : [])
    .map((source, index) => {
      const physique = estPersonnePhysique(source)
      return { index, rang: physique ? rangDeQualite(source.qualite) : null, personne: physique ? lirePersonne(source) : null }
    })
    .filter((executif) => executif.rang !== null && executif.personne)
    .sort((a, b) => a.rang - b.rang || a.index - b.index)
}

// Toutes les candidates, sans plafond, avec l'indice du dirigeant visé :
// deduireAdresses() les coupe, evaluerDeduction() les classe par personne.
function candidates({ domaine, observees = [], dirigeants = [], service = null, tranche = null }) {
  const site = domaineValide(domaine)
  const vues = lireObservees(observees)
  const dejaVues = new Set(vues.map((observee) => observee.email))
  const physiques = (Array.isArray(dirigeants) ? dirigeants : []).filter(estPersonnePhysique)
  const { modele } = inferModele(vues.filter((observee) => surLeDomaine(observee.email, site)), physiques)
  const code = tranche == null ? '' : String(tranche).trim().toUpperCase()

  const sortie = []
  const produites = new Set()
  const ajouter = (locale, motif, dirigeant = null) => {
    if (!locale) return
    const email = `${locale}@${site}`
    // Une adresse écrite sur le site est publiée, pas déduite : jamais reproposée.
    if (!EMAIL.test(email) || dejaVues.has(email) || produites.has(email)) return
    produites.add(email)
    sortie.push({ email, motif, dirigeant })
  }

  for (const role of ordreDesRoles(service, code)) ajouter(role, `role:${role}`)

  const parDefaut = JUSQU_A_CINQ.has(code) ? MODELES_TRES_PETITES : MODELES_PAR_DEFAUT
  const ordre = modele ? [modele, ...parDefaut.filter((autre) => autre !== modele)] : parDefaut
  // La variante sans particule ne suit que le premier modèle qui écrit le nom.
  const modeleDeLaVariante = ordre.find((autre) => autre !== 'prenom')
  // Le modèle du domaine d'abord pour chaque dirigeant, puis les modèles par
  // défaut, dirigeant après dirigeant, du plus haut poste au plus bas.
  const tours = modele ? [[modele], ordre.slice(1)] : [ordre]
  const executifs = executifsDe(dirigeants)
  for (const tour of tours) {
    for (const { index, personne } of executifs) {
      for (const choisi of tour) {
        ajouter(ecrire(choisi, personne.prenom, personne.nom), `personne:${choisi}`, index)
        if (choisi === modeleDeLaVariante && personne.nomSansParticule) {
          ajouter(ecrire(choisi, personne.prenom, personne.nomSansParticule), `personne:${choisi}`, index)
        }
      }
    }
  }
  return sortie
}

/**
 * Adresses à faire vérifier, de la plus probable à la moins probable :
 * [{ email, motif }], uniques, en minuscules, sur `domaine`. Les boîtes de
 * fonction d'abord (motif « role:… »), puis celles des dirigeants personnes
 * physiques (motif « personne:<modele> »). `observees` : adresses écrites
 * sur le site, jamais reproposées et lues pour le modèle du domaine ;
 * `dirigeants` : format de l'API Recherche d'entreprises ({ nom, prenoms,
 * qualite, type_dirigeant }) ; `service` : clé ou fiche de
 * SERVICES_PAR_CIBLAGE ; `tranche` : tranche d'effectif INSEE.
 */
export function deduireAdresses({ domaine, observees = [], dirigeants = [], service = null, tranche = null, max = 6 } = {}) {
  return candidates({ domaine, observees, dirigeants, service, tranche })
    .slice(0, plafondDe(max))
    .map(({ email, motif }) => ({ email, motif }))
}

// Une option absente transmise telle quelle (null, '', false) garde le
// plafond par défaut : Number(null) vaut 0 et ne proposerait rien.
function plafondDe(max) {
  if (max == null || max === '' || typeof max === 'boolean') return 6
  const nombre = Number(max)
  return Number.isFinite(nombre) ? Math.max(0, Math.floor(nombre)) : 6
}

/**
 * Mesure hors échantillon, une cible à la fois : chaque adresse publiée
 * (`publiees`) est cachée seule, et l'on regarde si la déduction, nourrie de
 * tout le reste du site (`observeesSansCible` et les autres publiées), l'aurait
 * proposée au premier rang ou parmi les trois premiers de sa catégorie. Un
 * rôle publié (recrutement@, contact@, info@…) est classé parmi les rôles
 * déduits ; une adresse personnelle rattachée à un dirigeant — par son
 * écriture, ou par le nom écrit à côté si ce n'est pas une boîte de fonction —
 * parmi les candidates de ce seul dirigeant. Les autres adresses ne sont pas
 * des cibles mais restent des indices.
 * Chaque détail porte aussi `rangGlobal`, la place dans la liste entière, et
 * `dansLePlafond` : les « Hit » ne comptent que les cibles que
 * deduireAdresses() renverrait avec ce `max`, `…DansLePlafond` toutes celles
 * qu'elle renverrait. `details` ne contient ni adresse personnelle ni nom : il
 * peut figurer dans un rapport.
 */
export function evaluerDeduction({ publiees = [], domaine, dirigeants = [], observeesSansCible = [], service = null, tranche = null, max = 6 } = {}) {
  const site = domaineValide(domaine)
  const plafond = plafondDe(max)
  const cibles = lireObservees(publiees)
  const indices = lireObservees([...cibles, ...lireObservees(observeesSansCible)])
  const executifs = executifsDe(dirigeants)
  // Cacher toutes les cibles à la fois priverait chacune des autres, qui
  // montrent pourtant le modèle du domaine : seule la cible évaluée disparaît.
  const placeDe = (email, garder) => {
    const liste = candidates({ domaine: site, observees: indices.filter((indice) => indice.email !== email), dirigeants, service, tranche })
    const rangGlobal = liste.findIndex((candidate) => candidate.email === email) + 1 || null
    return {
      rang: liste.filter(garder).map((candidate) => candidate.email).indexOf(email) + 1 || null,
      rangGlobal,
      dansLePlafond: rangGlobal !== null && rangGlobal <= plafond,
    }
  }

  const details = []
  for (const cible of cibles) {
    if (!surLeDomaine(cible.email, site)) {
      details.push({ type: 'hors_domaine' })
      continue
    }
    const locale = cible.email.split('@')[0]
    if (ROLE_VISE.test(locale)) {
      details.push({ type: 'role', role: locale, ...placeDe(cible.email, (candidate) => candidate.motif.startsWith('role:')) })
      continue
    }
    // direction.generale@ près de « Jean Dupont, Président » cite le dirigeant
    // sans être son adresse : une boîte de fonction ne se rattache que par
    // l'écriture de son nom.
    const executif = executifs.find(({ personne }) => modeleDe(locale, personne))
      ?? (cible.nomProche && !estUneFonction(locale)
        ? executifs.find(({ personne }) => nommeLaPersonne(cible.nomProche, personne))
        : undefined)
    if (!executif) {
      details.push({ type: estUneFonction(locale) ? 'fonction' : 'autre' })
      continue
    }
    details.push({
      type: 'personne',
      dirigeant: executif.index,
      modele: modeleDe(locale, executif.personne),
      ...placeDe(cible.email, (candidate) => candidate.dirigeant === executif.index),
    })
  }

  const compter = (type, rangMax) => details.filter((detail) => detail.type === type
    && (rangMax === undefined || (detail.dansLePlafond && detail.rang !== null && detail.rang <= rangMax))).length
  return {
    rolesCibles: compter('role'),
    rolesHit1: compter('role', 1),
    rolesHit3: compter('role', 3),
    rolesDansLePlafond: compter('role', Infinity),
    personnesCibles: compter('personne'),
    personnesHit1: compter('personne', 1),
    personnesHit3: compter('personne', 3),
    personnesDansLePlafond: compter('personne', Infinity),
    details,
  }
}
