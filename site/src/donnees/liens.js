// Un seul endroit pour les liens sortants. Tant qu'une adresse n'est pas
// fournie, elle reste un ancrage interne et le libellé du manque est explicite :
// aucune page du site ne doit contenir un lien inventé.
export const liens = {
  // Entrée de l'essai gratuit : l'espace candidat, où l'on dépose son CV. Ce
  // n'est plus une ancre interne — Utm.astro recopie les paramètres de campagne.
  // Un clic ici n'est jamais compté comme une inscription.
  inscription: '/app',
  inscriptionAFournir: false,

  mentionsLegales: '/mentions-legales',
  cgv: '/cgv',
  confidentialite: '/confidentialite',
  cookies: '/cookies',
  contact: '/contact',
}

// Chiffres d'usage partagés par l'accueil, Réglages et les CGV.
//
// Trois abonnements demandés le 23/12/2026, à la
// place du mensuel et des deux pass du 23/09/2026. L'unité vendue est
// l'adresse trouvée (publiée sur le site officiel, jamais dite « vérifiée ») :
// une recherche vaine ne coûte rien, l'envoi est inclus.
//
// `details` ne dit que ce que le code fait aujourd'hui. Chaque nombre recopie
// les migrations 033 et 044, qui ne partent pas sans ces textes :
//   — l'offre gratuite (accorder_offre_gratuite) : 10 adresses données une
//     fois à l'inscription, sans échéance réelle, jamais renouvelées ;
//   — le plafond d'envois du jour (plafond_envois_du_jour) : 10, 25 ou 35
//     selon la meilleure formule en cours ;
//   — le lot automatique, borné à 10 candidatures (prepare_auto_batches) quel
//     que soit le plafond : le reste se valide à la main.
// Le mode automatique existe (migration 017), réservé à Pro et Premium.
//
// Relance J+7, alertes du matin, recherche prioritaire et lettre adaptée à une
// offre publiée sont prévues par l'offre mais ne sont pas codées. Elles ne sont
// plus affichées à côté d'un prix : rangées sous une formule, elles se
// lisaient comme comprises dans l'achat, alors que les CGV les excluent. Une
// fonction n'entre dans `details` que le jour où elle marche.
export const offre = {
  // Taille maximale d'un lot automatique (prepare_auto_batches, 033).
  lotAutomatique: 10,
}

// Formule gratuite : pas de carte de prix, elle est donnée à l'inscription.
export const offreGratuite = {
  adresses: 10,
  envoisParJour: 10,
}

// Texte exact de la case d'accès immédiat (code de la consommation, L221-25),
// cochée sur Spontao avant l'ouverture de la page Stripe. Mot pour mot
// TEXTE_EXECUTION_IMMEDIATE de supabase/functions/_shared/stripe-purchase.mjs,
// que la base garde avec sa date (stripe-purchase.test.mjs le vérifie).
export const TEXTE_ACCES_IMMEDIAT =
  'Je demande l’accès immédiat à mes adresses. Si je me rétracte dans les 14 jours, je paierai la part déjà utilisée.'

// Le même nombre sert au plafond affiché et à la ligne « inclus » de la carte.
const envoi = (parJour) => `Envoi inclus, jusqu’à ${parJour} par jour`

export const formules = [
  {
    id: 'essentiel',
    nom: 'Essentiel',
    prix: '9,90 €',
    periode: 'par mois',
    parAdresse: 'soit 0,20 € par adresse',
    envoisParJour: 10,
    adresses: '50 adresses trouvées par mois',
    autres: ['Sans engagement, résiliable à tout moment'],
  },
  {
    id: 'pro',
    nom: 'Pro',
    prix: '19,90 €',
    periode: 'par mois',
    parAdresse: 'soit 0,13 € par adresse',
    envoisParJour: 25,
    recommande: true,
    adresses: '150 adresses trouvées par mois',
    autres: ['Mode automatique annulable (départ à 18 h)', 'Sans engagement, résiliable à tout moment'],
  },
  {
    id: 'premium',
    nom: 'Premium',
    prix: '29,90 €',
    periode: 'par mois',
    parAdresse: 'soit 0,10 € par adresse',
    envoisParJour: 35,
    adresses: '300 adresses trouvées par mois',
    autres: ['Mode automatique annulable (départ à 18 h)', 'Pour une grande ville ou un rayon large', 'Sans engagement, résiliable à tout moment'],
  },
].map(({ adresses, autres, ...formule }) => ({
  ...formule,
  details: [adresses, envoi(formule.envoisParJour), ...autres],
}))

// Plafonds extrêmes, pour les textes qui parlent de toutes les formules à la fois.
export const envoisParJourMin = Math.min(offreGratuite.envoisParJour, ...formules.map((f) => f.envoisParJour))
export const envoisParJourMax = Math.max(offreGratuite.envoisParJour, ...formules.map((f) => f.envoisParJour))
