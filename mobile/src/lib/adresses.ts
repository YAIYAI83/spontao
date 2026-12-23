// Repris de site/src/pages/app/recherche.astro : la provenance reelle d'une
// adresse, jamais « verifiee » si la base ne le dit pas.
const RAISONS: Record<string, string> = {
  verificateur_absent: 'la vérification auprès des serveurs de messagerie n’est pas encore en service',
  verificateur_indisponible: 'notre vérificateur de messagerie est indisponible ou a atteint sa limite du jour',
  serveur_muet: 'le serveur de messagerie de l’entreprise n’a pas répondu',
  serveur_bloque: 'le serveur de messagerie de l’entreprise refuse nos vérifications',
  // Couvre l'échéance comme le budget de pages : sur un grand site, c'est
  // surtout le nombre de pages à parcourir, pas la lenteur.
  lecture_coupee: 'la lecture de son site n’a pas pu aller au bout (site lent ou trop vaste)',
  nature_inconnue: 'le registre des entreprises n’a pas répondu',
  recherche_refusee: 'la recherche de son site est indisponible',
  site_a_reprouver: 'son site n’a pas pu être relu',
}
const SANS_RELANCE = new Set(['verificateur_absent', 'serveur_bloque', 'recherche_refusee'])
export const texteSansReponse = (motif = '') =>
  `Pas de réponse cette fois : ${RAISONS[motif] || 'la recherche n’a pas pu aboutir'}. Rien n’est décompté.${SANS_RELANCE.has(motif) ? '' : ' Tu pourras réessayer plus tard.'}`

export function libelleAdresse(contact: any) {
  const fournisseur = String(contact?.verification_provider || '')
  const verifiee = contact?.verification_status === 'verified'
  const qui = [contact?.person_name, contact?.role_label].filter(Boolean).join(', ')
  const fin = `${contact?.email}${qui ? ` (${qui})` : ''}`
  // Relevée sur OpenStreetMap (ADRESSES_OSM) : saisie par un contributeur,
  // jamais « publiée par l’entreprise » ; la licence ODbL exige la mention.
  if (verifiee && fournisseur === 'smtp-spontao:valid:role:osm') {
    return `Adresse relevée sur OpenStreetMap (© les contributeurs d’OpenStreetMap), vérifiée auprès du serveur de messagerie : ${fin}`
  }
  if (fournisseur.startsWith('osm:au_domaine:')) {
    return `Adresse relevée sur OpenStreetMap (© les contributeurs d’OpenStreetMap), au domaine du site officiel, non vérifiée : ${fin}`
  }
  // La recherche élargie (cascade-adresses.mjs) : la provenance réelle,
  // jamais « déduite ». Une boîte du groupe n'est pas celle de l'entreprise.
  if (verifiee && /^smtp-spontao:valid:[a-z]+:groupe$/.test(fournisseur)) {
    return `Adresse d’une société de son groupe, relevée sur le web et vérifiée auprès du serveur de messagerie du groupe : ${fin}`
  }
  if (verifiee && /^smtp-spontao:valid:[a-z]+:web$/.test(fournisseur)) {
    return `Adresse relevée sur le web (annuaire ou page qui la cite), vérifiée auprès du serveur de messagerie de l’entreprise : ${fin}`
  }
  if (verifiee && fournisseur.startsWith('smtp-spontao:')) {
    return `Adresse vérifiée auprès du serveur de messagerie de l’entreprise (déduite, non publiée par elle) : ${fin}`
  }
  if (verifiee && fournisseur.startsWith('site-officiel:publiee_verifiee:')) {
    return `Adresse publiée par l’entreprise et vérifiée auprès de son serveur de messagerie : ${fin}`
  }
  if (verifiee && fournisseur.startsWith('hunter+smtp-spontao:')) {
    return `Adresse proposée par Hunter, vérifiée auprès du serveur de messagerie de l’entreprise (non publiée par elle) : ${fin}`
  }
  if (verifiee) return `Contact vérifié : ${fin}`
  if (fournisseur.startsWith('site-officiel:publiee_webmail:')) {
    return `Adresse publiée sur le site officiel (boîte de messagerie grand public), non vérifiée : ${fin}`
  }
  if (fournisseur.startsWith('site-officiel:publiee_groupe:')) {
    return `Adresse publiée sur le site de son groupe, non vérifiée : ${fin}`
  }
  return `Adresse publiée par l’entreprise, non vérifiée : ${fin}`
}
