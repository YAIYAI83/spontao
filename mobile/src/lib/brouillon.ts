import './storage'
import { CLE_BROUILLON, lireBrouillon } from '../../../site/src/lib/dossier-transfert.js'

// Seules les reponses de cadrage traversent la connexion, trente minutes au
// plus, comme sur le site. Ni CV, ni prenom, ni texte libre.
export function lire() {
  const brut = globalThis.localStorage.getItem(CLE_BROUILLON)
  return brut ? lireBrouillon(brut) : null
}
export function garder(reponses: object) {
  reprise = false
  globalThis.localStorage.setItem(CLE_BROUILLON, JSON.stringify({ ...reponses, creeLe: Date.now() }))
}
export const oublier = () => globalThis.localStorage.removeItem(CLE_BROUILLON)
export const enAttente = () => Boolean(lire())

// Une seule reprise automatique par brouillon : sans cela, quitter le
// questionnaire ramenait aussitot dedans.
let reprise = false
export function aReprendre() {
  if (reprise || !enAttente()) return false
  reprise = true
  return true
}
