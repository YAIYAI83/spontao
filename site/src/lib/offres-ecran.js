// Les offres publiées dans la pile « Pour toi » : ce qu'elles disent et leur
// place parmi les entreprises. Sans DOM, testé par offres-publiees.test.mjs.

const jour = (date, fuseau) => new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: fuseau }).format(new Date(date))

// Une offre expirée depuis la dernière lecture ne se montre plus.
export function offreAMontrer(offre, maintenant = Date.now()) {
  return !offre.expire_le || Date.parse(offre.expire_le) > maintenant
}

// Deux entreprises, puis une offre. Les trois cartes visibles ne bougent pas :
// la personne est peut-être en train de les lire. Derrière elles, des
// entreprises dont l'adresse vient d'être prête passent devant les offres
// arrivées toutes ensemble, sinon elles attendraient trente cartes.
export function melangerPile(ordre, { precedent = [], offres = [] } = {}) {
  if (!offres.length) return ordre
  const deja = new Set(precedent)
  const sontOffres = new Set(offres.map((ligne) => ligne.id))
  const tete = []
  for (const id of ordre) {
    if (tete.length === 3 || !deja.has(id)) break
    tete.push(id)
  }
  const reste = ordre.slice(tete.length)
  const entreprises = reste.filter((id) => !sontOffres.has(id))
  const annonces = reste.filter((id) => sontOffres.has(id))
  const melange = [...tete]
  // Le rythme reprend là où la tête l'a laissé.
  let depuis = 0
  for (const id of tete) depuis = sontOffres.has(id) ? 0 : depuis + 1
  while (entreprises.length || annonces.length) {
    if (annonces.length && (depuis >= 2 || !entreprises.length)) {
      melange.push(annonces.shift())
      depuis = 0
    } else {
      melange.push(entreprises.shift())
      depuis += 1
    }
  }
  return melange
}

const employeur = (offre) => {
  if (!offre.entreprise) return 'Employeur non précisé dans l’annonce'
  return offre.par_une_ecole ? `Annonce gérée par une école : ${offre.entreprise}` : offre.entreprise
}

const lieu = (offre) => {
  const distance = Number.isInteger(offre.distance_km)
    ? offre.distance_km < 1 ? 'à moins de 1 km' : `à ${offre.distance_km} km` : ''
  // L'adresse d'une annonce gérée par une école est celle de l'école.
  const texte = [offre.lieu, distance].filter(Boolean).join(', ')
  return offre.par_une_ecole && texte ? `École : ${texte}` : texte
}

const provenance = (offre) => {
  const par = offre.diffuseur ? `${offre.diffuseur}, via La bonne alternance` : 'La bonne alternance'
  return offre.publiee_le ? `Publiée le ${jour(offre.publiee_le, 'Europe/Paris')} · ${par}` : par
}

// Clés : les zones de la carte (.carte__rang, .carte__nom…).
export function carteOffre(offre) {
  return {
    rang: 'Offre publiée',
    nom: offre.intitule,
    activite: employeur(offre),
    presentation: offre.extrait || '',
    badge: [offre.contrat, offre.debut_le ? `début le ${jour(offre.debut_le, 'UTC')}` : ''].filter(Boolean).join(' · '),
    raison: offre.diplome ? `Diplôme visé : ${offre.diplome}` : '',
    adresse: lieu(offre),
    officiel: provenance(offre),
  }
}

export function offreGardee(offre) {
  return {
    titre: offre.intitule,
    employeur: employeur(offre),
    lieu: [lieu(offre), provenance(offre)].filter(Boolean).join(' · '),
    postulee: offre.postulee_le ? `Postulé le ${jour(offre.postulee_le, 'Europe/Paris')}` : '',
  }
}
