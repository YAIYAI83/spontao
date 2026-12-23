// Ne jamais afficher le message brut du fournisseur : il peut contenir des
// détails internes. Ces deux codes signalent des échecs fréquents au lancement.
export function messageErreurLien(code) {
  if (code === 'email_address_not_authorized') {
    return 'La connexion par e-mail n’est pas encore ouverte à cette adresse. Utilise Google si ce choix est proposé, ou réessaie plus tard.'
  }
  if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit') {
    return 'Trop de liens demandés pour le moment. Attends avant de réessayer.'
  }
  return 'Le lien n’a pas pu partir. Réessaie dans quelques instants.'
}
