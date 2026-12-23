// Une sauvegarde en cours n'est pas encore une correction enregistrée.
export function correctionsNonEnregistrees(courant, enregistre, enCours = false) {
  return enCours || courant.subject !== enregistre.subject || courant.body !== enregistre.body
}
