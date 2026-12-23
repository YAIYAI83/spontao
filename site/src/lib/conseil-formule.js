// Avant de payer : ce que la dernière recherche dit de la zone. Une recherche
// gratuite montre 100 entreprises au plus ; en dessous, c'est toute la zone.
//
// « Environ une sur trois » est mesuré, pas promis : 69 adresses pour 210
// entreprises gardées le 14/11/2026 (supabase/rapports). À relire si la mesure
// change.
export const LIMITE_RECHERCHE = 100

export function conseilFormule(entreprises) {
  if (!Number.isInteger(entreprises) || entreprises < 1 || entreprises >= LIMITE_RECHERCHE) return ''
  const s = entreprises > 1 ? 's' : ''
  return `Ta dernière recherche a trouvé ${entreprises} entreprise${s}. Dans nos essais, environ une sur trois donne une adresse : `
    + 'Essentiel devrait suffire. Avant de prendre plus, élargis ton rayon dans ton profil.'
}
