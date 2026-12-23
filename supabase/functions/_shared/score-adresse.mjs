// Score d'ordre d'examen : quelles entreprises ont le plus de chances d'avoir
// une adresse que la cascade trouvera, d'après le seul registre.
//
// La préparation (preparation.mjs) ne montre que les entreprises dont
// l'adresse est prête : l'ordre dans lequel elle les EXAMINE décide de la part
// trouvée parmi les examinées, donc de ce qu'on dépense pour rien. Aujourd'hui
// cet ordre est celui de l'API (sc.rank), qui classe d'abord les entreprises
// aux nombreux établissements.
//
// Ce module ne fait que noter. Il n'écarte rien, ne cherche rien : aucune
// règle d'adresse n'en dépend. Le score est écrit avec chaque entreprise d'une
// recherche (search_companies.score_adresse, 039 : recherche-entreprises.mjs)
// et n'ordonne la préparation que si PREPARATION_ORDRE_SCORE=oui.
//
// Règle (mesure du 08/10/2026, 218 entreprises mesurées du 01 au 02/10 :
// échantillon stratifié de 180 + 41 gardées par de vrais candidats ; issue =
// adresse trouvée par la cascade de production, site prouvé par le SIREN) :
//
//   points = niveau de taille                  (0 à 5)
//          + 2 si l'entreprise a une marque    (sigle ou nom commercial)
//          + 1 si son nom d'usage tient en un mot
//          − 3 si sa raison sociale contient « FRANCE »
//          − 2 si son activité est le transport ou l'hôtellerie-restauration
//
// Pourquoi, en une ligne chacun : une grande entreprise a un site qui porte
// ses mentions légales ; une marque et un nom court mènent au bon domaine ;
// « X FRANCE » est souvent la filiale d'un groupe étranger dont le site
// mondial ne porte pas le SIREN français ; transport et restauration publient
// peu d'adresse (réservation, plateforme). Coefficients d'une régression
// logistique sur ces cinq critères, arrondis (unité ≈ 0,35 en log-cote) ;
// signe stable sur 300 rééchantillonnages. Validation 70/30 répétée 500 fois,
// règle ré-estimée sur chaque 70 % : AUC 0,68 ; part trouvée dans le premier
// tiers examiné 29 %, contre 23 % dans l'ordre de l'API et 17 % au hasard ;
// dans la première moitié 23,5 % contre 21,6 %.
// Essai hors échantillon, règle figée avant, sur la recherche « commercial,
// Toulon 25 km » (cascade aux réglages de production, moteur compris) : les
// 30 premières selon le score 10 trouvées, les 30 premières d'aujourd'hui 7.
// Second contrôle hors échantillon (passe de référence du 08/10, 6 profils,
// cascade complète, 88 entreprises du haut de l'ordre actuel) : AUC 0,68
// contre 0,57 pour le rang ; 4 points ou plus : 27 sur 57 trouvées, moins de
// 4 : 4 sur 31.
// Le score classe ; il ne promet aucun taux.
//
// Module pur, importable par Node et par Deno (ni `node:`, ni `Deno.*`).

export const POINTS = Object.freeze({
  marque: 2,
  nomCourt: 1,
  nomFrance: -3,
  secteurDifficile: -2,
})

// Tranche d'effectif de l'entreprise entière (code INSEE) → niveau.
// Absente, « NN » ou « 00 » : 0, rien n'est supposé.
const NIVEAUX = Object.freeze({
  '01': 1, '02': 1, '03': 1, // TPE, 1 à 9 salariés
  11: 2, 12: 2, // 10 à 49
  21: 3, 22: 3, // 50 à 199
  31: 4, 32: 4, 41: 4, 42: 4, // 200 à 1 999
  51: 5, 52: 5, 53: 5, // 2 000 et plus
})

// Divisions NAF des sections H (transport, 49 à 53) et I (hébergement et
// restauration, 55 et 56).
const DIVISIONS_DIFFICILES = new Set(['49', '50', '51', '52', '53', '55', '56'])

const texte = (valeur) => (typeof valeur === 'string' ? valeur.replace(/\s+/g, ' ').trim() : '')
const premierTexte = (...valeurs) => valeurs.map(texte).find(Boolean) || ''

// « RAISON SOCIALE (NOM COMMERCIAL) (SIGLE) » : forme de nom_complet dans
// l'API, et donc du `name` des entreprises normalisées par company-search.mjs.
// La première parenthèse est le nom commercial s'il existe, sinon le sigle :
// le même ordre que pour un résultat brut.
function decouperNomComplet(nomComplet) {
  const complet = texte(nomComplet)
  const debut = complet.indexOf('(')
  if (debut <= 0) return { raison: complet, marque: '' }
  const fin = complet.indexOf(')', debut)
  return { raison: texte(complet.slice(0, debut)), marque: fin > debut ? texte(complet.slice(debut + 1, fin)) : '' }
}

/**
 * Les cinq critères, depuis une entreprise telle que l'une de ces sources la
 * donne :
 *   — un résultat brut de l'API Recherche d'entreprises (nom_raison_sociale,
 *     sigle, siege.nom_commercial, tranche_effectif_salarie,
 *     activite_principale) ;
 *   — une entreprise normalisée par company-search.mjs (name,
 *     companyEmployeeBand, companyActivityCode) ;
 *   — une fiche de ficheParSiren (nom, sigle, nomCommercial, tranche, naf).
 * Un champ absent ne rapporte ni n'ôte rien.
 */
export function caracteristiquesAdresse(entreprise) {
  const e = entreprise && typeof entreprise === 'object' ? entreprise : {}
  const complet = decouperNomComplet(premierTexte(e.nom_complet, e.name, e.nom))
  const raison = premierTexte(e.nom_raison_sociale, complet.raison)
  const marque = premierTexte(e.siege?.nom_commercial, e.nomCommercial, e.sigle, complet.marque)
  const nomUsage = (marque || raison).toUpperCase()
  const tranche = premierTexte(e.tranche_effectif_salarie, e.companyEmployeeBand, e.tranche)
  const naf = premierTexte(e.activite_principale, e.companyActivityCode, e.naf, e.activityCode, e.code_naf)
  const section = premierTexte(e.section_activite_principale).toUpperCase()
  return {
    niveauTaille: Object.hasOwn(NIVEAUX, tranche) ? NIVEAUX[tranche] : 0,
    marque: Boolean(marque),
    nomCourt: Boolean(nomUsage) && nomUsage.split(' ').length === 1,
    nomFrance: /(^|[^A-Z0-9])FRANCE([^A-Z0-9]|$)/.test(raison.toUpperCase()),
    secteurDifficile: section ? section === 'H' || section === 'I' : DIVISIONS_DIFFICILES.has(naf.slice(0, 2)),
  }
}

/**
 * Le score et son détail, pour qu'il s'explique : { points, detail }, detail
 * listant chaque critère qui a compté et ses points.
 */
export function scoreAdresse(entreprise) {
  const c = caracteristiquesAdresse(entreprise)
  const detail = []
  if (c.niveauTaille) detail.push({ critere: 'taille', points: c.niveauTaille })
  for (const critere of ['marque', 'nomCourt', 'nomFrance', 'secteurDifficile']) {
    if (c[critere]) detail.push({ critere, points: POINTS[critere] })
  }
  return { points: detail.reduce((total, d) => total + d.points, 0), detail }
}

/**
 * Copie de la liste, du plus haut score au plus bas ; à égalité, l'ordre
 * reçu est gardé (tri stable). Rien n'est retiré.
 */
export function ordonnerParScore(entreprises, { noter = (e) => scoreAdresse(e).points } = {}) {
  return (Array.isArray(entreprises) ? entreprises : [])
    .map((entreprise, rang) => ({ entreprise, rang, points: noter(entreprise) }))
    .sort((a, b) => b.points - a.points || a.rang - b.rang)
    .map((x) => x.entreprise)
}
