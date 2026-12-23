// Durées de conservation arrêtées le 22 décembre 2026, écrites aussi dans la
// politique de confidentialité et dans la migration 041 : un test vérifie que
// les trois disent la même chose.
//
// CV : douze mois sans aucune activité (un cycle scolaire complet,
// sous le plafond de deux ans que la CNIL retient pour un dossier de candidat).
// Codes d'erreur des envois : quatre-vingt-dix jours.
export const JOURS_CV = 365
export const JOURS_JOURNAUX = 90

/**
 * La durée appliquée par cv-purge-worker. CV_RETENTION_DAYS peut la remplacer
 * (1 à 730 jours) ; posée mais illisible, elle bloque la purge au lieu de
 * retomber sur la valeur par défaut : on n'efface pas sur un réglage douteux.
 */
export function joursConservationCv(texte) {
  const valeur = String(texte ?? '').trim()
  if (!valeur) return JOURS_CV
  const jours = Number(valeur)
  return /^\d+$/.test(valeur) && jours >= 1 && jours <= 730 ? jours : null
}
