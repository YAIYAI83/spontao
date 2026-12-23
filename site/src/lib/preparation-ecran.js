// L'écran de la préparation des adresses (migration 036), sans DOM : ce qui
// se dit, dans quel état est le panneau d'attente et dans quel ordre les
// cartes arrivent. Séparé de la page pour être éprouvé par node:test
// (supabase/tests/preparation-ecran.test.mjs).
//
// Aucune de ces fonctions ne reçoit ni ne rend une adresse : la préparation
// n'en expose aucune au navigateur (preparation_elements.nature ne dit que la
// provenance). L'adresse ne s'affiche qu'après « Garder », par la ligne
// contacts que RLS laisse lire.

export const pluriel = (nombre, un, plusieurs) => `${nombre} ${nombre > 1 ? plusieurs : un}`

// Le libellé de la carte, selon la provenance réelle de l'adresse prête.
// « Vérifiée » n'est écrit que pour une adresse qu'un serveur de messagerie a
// confirmée (publiee_verifiee, verifiee_smtp, verifiee_web, verifiee_groupe) ;
// une adresse seulement publiée reste « trouvée », celle du site d'un groupe
// le dit, et une boîte grand public (webmail) publiée par l'entreprise aussi.
// La boîte d'une société du groupe, trouvée par la recherche élargie, est
// dite « de son groupe » : ce n'est pas le serveur de l'entreprise qui l'a
// confirmée, mais celui du groupe.
const BADGES = {
  publiee: 'Adresse trouvée sur son site',
  publiee_webmail: 'Boîte de messagerie grand public publiée sur son site',
  publiee_groupe: 'Adresse trouvée sur le site de son groupe',
  publiee_verifiee: 'Adresse vérifiée auprès de son serveur de messagerie',
  verifiee_smtp: 'Adresse vérifiée auprès de son serveur de messagerie',
  verifiee_web: 'Adresse relevée sur le web, vérifiée auprès de son serveur de messagerie',
  verifiee_groupe: 'Adresse de son groupe, vérifiée auprès du serveur du groupe',
}

export function badgeAdresse(nature) {
  return typeof nature === 'string' && Object.hasOwn(BADGES, nature) ? BADGES[nature] : ''
}

// Examinées sans adresse envoyable, rangées sous la pile sans aucun bouton :
// rien n'y est à payer ni à relancer d'ici. Les portails à part (on peut y
// postuler, pas par e-mail) ; « sans adresse » et « erreur » ensemble (la
// personne n'a rien à faire de la différence). Les autres statuts (en
// attente, en cours, à reprendre) ne se montrent pas : ils ne sont pas finis.
export function categorieExaminee(statut) {
  if (statut === 'portail') return 'portail'
  if (statut === 'sans_adresse' || statut === 'erreur') return 'sans_adresse'
  return null
}

// L'ordre de la pile : les cartes déjà montrées gardent leur place, les
// nouvelles s'ajoutent DERRIÈRE, par rang. Trier toute la pile par rang à
// chaque sondage ferait passer une carte nouvelle devant celle que la
// personne est en train de lire, ou de glisser.
export function ordonnerPile(precedent, lignes) {
  const presentes = new Set(lignes.map((ligne) => ligne.id))
  const gardees = [...new Set(precedent)].filter((id) => presentes.has(id))
  const dejaLa = new Set(gardees)
  const nouvelles = lignes
    .filter((ligne) => !dejaLa.has(ligne.id))
    .sort((a, b) => Number(a.rank) - Number(b.rank))
    .map((ligne) => ligne.id)
  return [...gardees, ...nouvelles]
}

// Ce que montre la pile :
//   preparation — seulement les entreprises dont l'adresse est prête ;
//   ancien      — toutes les entreprises à trier, « Garder » sans adresse et
//                 « Trouver le contact » ensuite, comme avant 036.
// L'ancien tri vaut pour une base sans 036 (schema faux) et pour une
// recherche sans préparation : antérieure à 036, ou dont la préparation a été
// refusée au lancement. Une lecture qui n'a encore jamais abouti, ou une
// préparation attendue d'un instant à l'autre, ne montre RIEN plutôt qu'une
// entreprise dont l'adresse n'est peut-être pas prête.
export function modeDuTri({ schema = true, preparation = null, lectureEnSuspens = false, demarrageAttendu = false }) {
  if (!schema) return 'ancien'
  return preparation || lectureEnSuspens || demarrageAttendu ? 'preparation' : 'ancien'
}

// L'état du panneau d'attente, posé dans data-etat :
//   cache      — rien à suivre (base sans 036, recherche en brouillon ou en échec) ;
//   lancement  — search-companies cherche les entreprises (page à garder ouverte) ;
//   attente    — préparation en cours, aucune carte prête à trier ;
//   suite      — préparation en cours, des cartes sont déjà dans la pile ;
//   fini       — préparation terminée ;
//   absente    — recherche prête sans préparation : l'ancien tri, et la
//                préparation proposée ;
//   illisible  — la préparation n'a jamais pu être lue, nouvel essai au sondage.
export function etatDuPanneau({
  schema = true,
  lancement = false,
  rechercheEnCours = false,
  rechercheTerminee = false,
  preparation = null,
  lectureEnSuspens = false,
  demarrageAttendu = false,
  pileVide = true,
}) {
  if (!schema) return 'cache'
  if (lancement || rechercheEnCours) return 'lancement'
  if (!rechercheTerminee) return 'cache'
  if (!preparation) {
    if (lectureEnSuspens) return 'illisible'
    return demarrageAttendu ? 'attente' : 'absente'
  }
  if (preparation.statut === 'en_cours') return pileVide ? 'attente' : 'suite'
  return 'fini'
}

// Le trait de marqueur qui passe sous le titre : il ne bouge que pendant un
// travail qui avance, reste posé à la fin, et disparaît quand rien n'est en
// route. Une préparation en cours sans nouvelle depuis SANS_NOUVELLE_MS le
// fige, trait plein : un trait qui bouge promettrait un travail que l'écran
// ne voit pas.
export function traitDuPanneau(etat, { sansNouvelle = false } = {}) {
  if (etat === 'lancement') return 'anime'
  if (etat === 'attente' || etat === 'suite') return sansNouvelle ? 'pose' : 'anime'
  return etat === 'fini' ? 'pose' : 'aucun'
}

// Le vérificateur de messagerie passe à tour de rôle pour tout Spontao, et
// une entreprise peut attendre un nouvel essai (serveur occupé, moteur de
// recherche en panne, budget du jour) : quelques minutes sans nouvelle restent
// normales. Au-delà, l'écran le dit.
export const SANS_NOUVELLE_MS = 5 * 60 * 1000

// Ce qui, en changeant, prouve que la préparation avance : ses compteurs, son
// objectif, sa zone et le nombre d'entreprises inscrites (un élargissement en
// ajoute). Mesuré à l'horloge du navigateur, entre deux lectures : aucune
// comparaison avec une heure du serveur.
export function signaturePreparation(preparation, nombreElements = 0) {
  if (!preparation) return ''
  return [
    preparation.statut,
    preparation.objectif,
    preparation.examinees,
    preparation.pretes,
    preparation.sans_adresse,
    preparation.portails,
    preparation.rayon_km,
    preparation.elargissements,
    nombreElements,
  ].join('|')
}

// Sans nouvelle : préparation en cours et rien de changé depuis le délai. La
// durée dite est une borne basse (ce que la page a vu), jamais une estimation.
export function sansNouvelleDepuis(preparation, derniereNouvelle, maintenant) {
  if (preparation?.statut !== 'en_cours' || !Number.isFinite(derniereNouvelle)) return 0
  const ecoule = maintenant - derniereNouvelle
  return ecoule >= SANS_NOUVELLE_MS ? Math.floor(ecoule / 60_000) : 0
}

// La capacité réelle : le vérificateur de messagerie ouvre une session toutes
// les 30 s pour tout Spontao, et une préparation n'en prend au plus qu'une par
// minute (l'autre reste au clic « Garder »). L'écran le dit tel quel, sans
// promettre de durée.
export function texteSansNouvelle(minutes) {
  if (!minutes) return ''
  return `Rien de neuf depuis ${minutes} min : les vérifications de messagerie passent une à la fois pour tout Spontao, une par minute au plus pour les préparations, et certaines entreprises attendent un nouvel essai. La préparation continue, rien n’est décompté.`
}

// Les attentes qui touchent toutes les entreprises à la fois : limite du jour
// du vérificateur, budget du jour de la préparation ou de la recherche. Leur
// heure de reprise est connue (preparation_elements.prochain_essai_le) : la
// dire vaut mieux qu'une attente muette de plusieurs heures.
const ATTENTES_LONGUES = new Set(['quota_verificateur', 'quota_preparation', 'budget_du_jour_atteint'])

/**
 * La reprise annoncée quand plus rien n'avance avant longtemps : aucune
 * entreprise en attente ou en cours, et au moins une qui attend une limite du
 * jour. Rend l'instant (ms) de la plus proche de ces reprises, ou null.
 * elements : [{ statut, motif, prochain_essai_le }].
 */
export function repriseAnnoncee(elements, maintenant = Date.now()) {
  let proche = null
  for (const element of elements || []) {
    if (element?.statut === 'en_attente' || element?.statut === 'en_cours') return null
    if (element?.statut !== 'a_reprendre' || !ATTENTES_LONGUES.has(element?.motif)) continue
    const t = Date.parse(element.prochain_essai_le)
    if (Number.isFinite(t) && t > maintenant && (proche === null || t < proche)) proche = t
  }
  return proche
}

// « La limite du jour des vérifications est atteinte : la suite reprend vers
// 14 h 30. » `heure` met l'instant en forme (lots-ecran.js, fuseau du
// navigateur).
export function texteReprise(instant, heure) {
  if (!Number.isFinite(instant) || typeof heure !== 'function') return ''
  const quand = heure(instant)
  return quand
    ? `Les vérifications du jour sont toutes prises : la préparation reprend vers ${quand}. Tu peux fermer cette page, rien n’est décompté.`
    : ''
}

export const TEXTE_ATTENTE =
  'Ceci peut prendre quelques minutes. Tu peux fermer cette page : la préparation continue.'

export const RELANCER = 'Préparer d’autres entreprises'

// Une préparation terminée, pile vide : dire pourquoi elle s'est arrêtée, et
// ne proposer la relance que si elle peut servir. Une zone épuisée (plus
// aucune entreprise nouvelle, même élargie) n'a plus rien à préparer :
// relancer_preparation la refuserait à coup sûr. Les titres restent courts :
// le trait de marqueur se pose sous une seule ligne.
export function finDePreparation(preparation) {
  const pretes = Number(preparation?.pretes) || 0
  const motif = preparation?.motif_fin
  if (motif === 'zone_epuisee') {
    const jusqua = preparation?.rayon_km ? ` jusqu’à ${preparation.rayon_km} km` : ''
    return {
      titre: pretes ? 'Ta zone est passée en revue.' : 'Aucune adresse trouvée.',
      texte: `Plus aucune entreprise nouvelle à examiner${jusqua}. Pour aller plus loin, crée un nouveau dossier avec une autre ville ou un autre métier.`,
      relance: null,
    }
  }
  // Plafond atteint, reprises finies : relancer_preparation refuse
  // (preparation_epuisee) tant que le plafond ne monte pas. Pas de bouton qui
  // mène à coup sûr à un refus ; un nouveau dossier, lui, repart de zéro.
  if (motif === 'plafond_atteint') {
    return {
      titre: pretes ? 'Tout est trié.' : 'Aucune adresse trouvée.',
      texte: `Cette recherche a atteint sa limite de ${pluriel(Number(preparation?.plafond_entreprises) || 0, 'entreprise examinée', 'entreprises examinées')}. Pour aller plus loin, crée un nouveau dossier avec une autre ville ou un autre métier.`,
      relance: null,
    }
  }
  return {
    titre: pretes ? 'Tout est trié.' : 'Aucune adresse trouvée.',
    texte: pretes
      ? 'La préparation s’arrête dès qu’assez d’adresses sont prêtes. Tu peux en préparer d’autres.'
      : 'Tu peux relancer la préparation sur d’autres entreprises de ta zone.',
    relance: RELANCER,
  }
}

// Titre, texte et bouton du panneau. Le texte d'attente est celui décidé
// le 2 octobre ; pendant le lancement, la page doit rester ouverte (la
// recherche d'entreprises tourne dans l'appel de la page) : on ne promet donc
// « tu peux fermer » qu'une fois la préparation lancée côté serveur.
export function textesDuPanneau(etat, { preparation = null, pileVide = true, dejaTrie = false } = {}) {
  switch (etat) {
    case 'lancement':
      return {
        titre: 'On cherche tes entreprises…',
        texte: 'Dans le registre officiel des entreprises, autour de ta ville. Environ trente secondes : garde cette page ouverte le temps de la recherche.',
        relance: null,
      }
    case 'attente':
      return {
        titre: dejaTrie ? 'On prépare d’autres entreprises…' : 'On prépare tes entreprises…',
        texte: TEXTE_ATTENTE,
        relance: null,
      }
    case 'suite':
      return {
        titre: 'La préparation continue…',
        texte: 'De nouvelles cartes s’ajoutent derrière celle-ci. Tu peux fermer cette page : la préparation continue.',
        relance: null,
      }
    case 'absente':
      // Recherche sans préparation (antérieure à 036, ou refusée au
      // lancement). Tout déjà trié : relancer_preparation n'a plus rien à
      // examiner dans la liste, il va chercher d'autres entreprises de la zone.
      return pileVide
        ? {
            titre: 'D’autres entreprises ?',
            texte: 'Nous pouvons chercher d’autres entreprises dans ta zone et préparer leurs adresses : la pile ne montrera que celles dont l’adresse est prête, et tu pourras fermer la page pendant ce temps.',
            relance: RELANCER,
          }
        : {
            titre: 'Les adresses ne sont pas encore préparées.',
            texte: 'Tu peux trier ces entreprises et chercher chaque adresse toi-même, comme avant. Ou nous laisser les préparer : la pile ne montrera plus que les entreprises dont l’adresse est prête, et tu pourras fermer la page pendant ce temps.',
            relance: 'Préparer les adresses',
          }
    case 'illisible':
      return {
        titre: 'La préparation n’a pas pu être lue.',
        texte: 'Nouvel essai dans quelques secondes. La préparation, elle, continue sur nos serveurs.',
        relance: null,
      }
    case 'fini':
      return pileVide ? finDePreparation(preparation) : { titre: 'Préparation terminée.', texte: '', relance: null }
    default:
      return { titre: '', texte: '', relance: null }
  }
}

// « 42 entreprises examinées · 18 adresses prêtes » : deux morceaux, pour que
// la page marque celui qui monte.
export function compteursDePreparation(preparation) {
  return [
    pluriel(Number(preparation?.examinees) || 0, 'entreprise examinée', 'entreprises examinées'),
    pluriel(Number(preparation?.pretes) || 0, 'adresse prête', 'adresses prêtes'),
  ]
}

// Proportion réelle, jamais simulée : adresses prêtes sur l'objectif de la
// préparation (15 ou 60, relevé à chaque relance).
export function avancement(preparation) {
  const objectif = Number(preparation?.objectif) || 0
  const pretes = Number(preparation?.pretes) || 0
  return objectif > 0 ? Math.min(Math.max(pretes / objectif, 0), 1) : 0
}

// rayon_km reste nul tant que la zone du profil suffit ; il n'est posé que
// par un élargissement (ajouter_entreprises_preparation).
export function texteZone(preparation) {
  const rayon = Number(preparation?.rayon_km)
  return Number.isInteger(rayon) && rayon > 0 ? `Zone élargie à ${rayon} km pour trouver plus d’adresses.` : ''
}

// Les refus de demarrer_preparation (rendu par search-companies) et de
// relancer_preparation, dits à la personne. Chaîne vide : code inconnu, la
// page retombe sur son message générique.
export function messageRefusPreparation(code, preparation = null) {
  if (code === 'trop_de_preparations') {
    return 'Tu as déjà lancé trois préparations ces dernières 24 heures : c’est la limite. Réessaie demain, rien n’est perdu.'
  }
  if (code === 'preparation_epuisee') {
    return preparation?.zone_epuisee
      ? 'Plus aucune entreprise nouvelle à examiner dans ta zone : rien de plus à préparer pour cette recherche.'
      : 'Cette recherche a atteint sa limite d’entreprises examinées : rien de plus à préparer pour elle.'
  }
  if (code === 'preparation_indisponible') {
    return 'La préparation des adresses n’a pas pu démarrer. Réessaie dans quelques minutes.'
  }
  // Plus aucune adresse à payer : préparer des cartes qu'on ne pourrait pas
  // garder ne servirait à rien (036).
  if (code === 'insufficient_or_expired_credits') {
    return 'Ta formule n’a plus d’adresse disponible : rien n’est préparé, rien n’est décompté.'
  }
  return ''
}

// ——— Le clavier sur la pile ———
//
// « Garder » paie l'adresse (036) : il ne part jamais d'une touche frappée
// ailleurs dans la page. Les flèches ne valent que si le focus est dans la
// pile (#tri) ou nulle part (le corps de la page, pile visible), sans aucune
// touche de modification (Alt + flèche, c'est « Précédent » / « Suivant » du
// navigateur). En mode préparation, la flèche droite ne garde pas : elle
// amène le focus sur le bouton « Garder », que la personne valide elle-même
// (Entrée ou espace). Écarter, gratuit et sans conséquence, reste à la flèche
// gauche.
// Rend 'garder', 'ecarter', 'vers_garder' (focus sur le bouton) ou null.
export function actionClavier({ cle, alt = false, ctrl = false, meta = false, shift = false, focusDansLaPile = false, focusSurLaPage = false, mode = 'ancien' } = {}) {
  if (alt || ctrl || meta || shift) return null
  if (!focusDansLaPile && !focusSurLaPage) return null
  if (cle === 'ArrowLeft') return 'ecarter'
  if (cle === 'ArrowRight') return mode === 'preparation' ? 'vers_garder' : 'garder'
  return null
}

// ——— Ce qui se dit quand la pile se remplit ———
//
// Une pile vide qui reçoit des cartes, en mode préparation, s'annonce une
// fois : la toute première fois de la page (« les premières cartes ») ou à
// chaque retour de cartes après une pile vide. Comparer les cartes à trier
// avant et après, pas le compteur cumulatif des adresses prêtes : il compte
// aussi celles déjà gardées ou écartées.
export function annonceDeLaPile({ mode, avant = 0, apres = 0, dejaAnnonce = false } = {}) {
  if (mode !== 'preparation' || avant > 0 || apres < 1) return ''
  const nombre = pluriel(apres, 'carte prête', 'cartes prêtes')
  return dejaAnnonce
    ? `${nombre} de plus : tu peux reprendre le tri.`
    : `Les premières cartes sont prêtes (${nombre}) : tu peux commencer le tri.`
}

// Au « Garder » : le serveur de messagerie de l'entreprise a déclaré
// inexistante l'adresse préparée, et aucune autre n'a été confirmée. Rien
// n'est débité (adresse-entreprise.mjs).
export const ADRESSE_REFUSEE = 'Le serveur de l’entreprise refuse cette adresse : rien n’est décompté.'

// Ce que dit la pile après « Garder » : l'issue de discover-contact, avec le
// nom de l'entreprise, puisque la carte est déjà partie. `autre` traduit les
// échecs communs à toute la page (messages d'erreur, raisons sans réponse).
// Jamais l'adresse : elle se lit dans la liste, sous « Adresse trouvée ».
export function messageGarde(nom, { echec = null, donnees = null } = {}, autre = () => '') {
  if (!echec) {
    if (donnees?.status === 'portail') {
      return `${nom} recrute par son site carrières : pas d’envoi par e-mail, rien n’est décompté.`
    }
    // « pour » et pas « de » : aucune élision à deviner devant le nom
    // (« de Atelier… »).
    return `Adresse obtenue pour ${nom} : elle t’attend plus bas, dans « Adresse trouvée ».${donnees?.debite === true ? ' Elle compte dans ta formule.' : ''}`
  }
  if (echec.code === 'adresse_refusee') return `${nom} est gardée. ${ADRESSE_REFUSEE}`
  if (echec.code === 'insufficient_or_expired_credits') {
    return `${nom} est gardée, mais ta formule n’a plus d’adresse disponible : rien n’a été cherché ni décompté.`
  }
  return `${nom} est gardée. ${autre(echec)}`.trim()
}

// Base encore sans la migration 036 : PostgREST ne connaît pas la table.
// Seule cette erreur fait retomber l'écran sur l'ancien tri pour de bon ; une
// panne passagère, elle, ne montre jamais une entreprise dont l'adresse n'est
// pas prête.
export function tableAbsente(erreur) {
  const code = String(erreur?.code || '')
  if (code === 'PGRST205' || code === '42P01') return true
  return /could not find the table/i.test(String(erreur?.message || ''))
}
