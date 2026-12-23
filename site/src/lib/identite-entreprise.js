// Ce qu'une carte dit d'une entreprise : le nom qu'elle se donne, ce qu'elle
// fait, et son nom officiel quand il diffère. Tout vient de la base ; sans
// présentation lue, la carte garde le nom du registre.
const reduit = (texte) => String(texte || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '')

export function nomAffiche(ligne, societe) {
  return ligne?.nom_usage || societe?.name || 'Entreprise sans nom'
}

export function identiteEntreprise(ligne, societe) {
  const nom = nomAffiche(ligne, societe)
  const officiel = String(societe?.name || '')
  return {
    nom,
    activite: ligne?.activite || '',
    presentation: ligne?.presentation ? `D’après son site : « ${ligne.presentation} »` : '',
    officiel: officiel && reduit(officiel) !== reduit(nom) ? `Nom officiel : ${officiel}` : '',
  }
}

/** L'adresse une seule fois : le registre y met souvent déjà le code postal et la ville. */
export function adresseAffichee(societe) {
  const rue = String(societe?.address_line || '')
  const reste = [societe?.postal_code, societe?.city].filter((part) => part && !reduit(rue).includes(reduit(part)))
  return [rue, ...reste].filter(Boolean).join(' · ')
}
