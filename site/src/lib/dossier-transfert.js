// Les six réponses de cadrage peuvent être reprises sur le même appareil,
// même si le lien de connexion s'ouvre dans un autre navigateur. Le code est
// copié volontairement : il ne va ni dans l'URL ni sur un serveur.
export const CLE_BROUILLON = 'spontaneo:dossier-avant-connexion:v1'
export const DUREE_BROUILLON = 30 * 60 * 1000

const PREFIXE = 'SP1-'
const TAILLE_MAX = 4096

function chaine(value, longueur) {
  return typeof value === 'string' && value.length <= longueur
}

function liste(value, maximum, longueur) {
  return Array.isArray(value) && value.length <= maximum && value.every((item) => chaine(item, longueur))
}

export function lireBrouillon(brut, maintenant = Date.now()) {
  if (typeof brut !== 'string' || brut.length > TAILLE_MAX) return null
  let dossier
  try { dossier = JSON.parse(brut) } catch { return null }
  if (!dossier || typeof dossier !== 'object' || Array.isArray(dossier)) return null
  if (!Number.isSafeInteger(dossier.creeLe)
    || maintenant - dossier.creeLe > DUREE_BROUILLON
    || dossier.creeLe - maintenant > 2 * 60 * 1000) return null
  if (!['stage', 'alternance', 'premier_emploi'].includes(dossier.contrat)
    || !chaine(dossier.niveau, 20)
    || !liste(dossier.familles, 3, 80)
    || !liste(dossier.metiers, 3, 120)
    || !liste(dossier.metiersEcrits, 3, 120)
    || !liste(dossier.secteurs, 4, 80)
    || typeof dossier.peuImporte !== 'boolean'
    || !chaine(dossier.ville, 120)
    || !['10', '25', '50', 'nationwide'].includes(dossier.rayon)
    // Absente d'un code fait avant cette question : « peu importe ».
    || !['toutes', 'pme', 'grandes'].includes(dossier.taille ?? 'toutes')
    || !/^\d{4}-\d{2}$/.test(dossier.disponibilite)
    || dossier.familles.length === 0 || dossier.metiers.length === 0 || !dossier.ville.trim()) return null
  return {
    creeLe: dossier.creeLe,
    contrat: dossier.contrat,
    niveau: dossier.niveau,
    familles: dossier.familles,
    metiers: dossier.metiers,
    metiersEcrits: dossier.metiersEcrits,
    secteurs: dossier.secteurs,
    peuImporte: dossier.peuImporte,
    ville: dossier.ville,
    rayon: dossier.rayon,
    taille: dossier.taille ?? 'toutes',
    disponibilite: dossier.disponibilite,
  }
}

export function coderBrouillon(dossier, maintenant = Date.now()) {
  const valide = lireBrouillon(JSON.stringify(dossier), maintenant)
  if (!valide) return null
  const octets = new TextEncoder().encode(JSON.stringify(valide))
  const base64 = btoa(String.fromCharCode(...octets))
  return PREFIXE + base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function decoderBrouillon(code, maintenant = Date.now()) {
  if (typeof code !== 'string') return null
  const propre = code.trim().replace(/\s+/g, '')
  if (propre.length > TAILLE_MAX || !/^SP1-[A-Za-z0-9_-]+$/.test(propre)) return null
  try {
    const base64 = propre.slice(PREFIXE.length).replace(/-/g, '+').replace(/_/g, '/')
    const octets = Uint8Array.from(atob(base64), (caractere) => caractere.charCodeAt(0))
    return lireBrouillon(new TextDecoder('utf-8', { fatal: true }).decode(octets), maintenant)
  } catch {
    return null
  }
}
