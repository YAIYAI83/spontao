// Le fichier compact des contacts OpenStreetMap (construire-osm-contacts.mjs),
// rangé par SIREN pour le harnais de mesure : il remplace la table
// osm_contacts (base.lireOsm) sans aucune base. Lecture seule, hors dépôt.
import { readFile } from 'node:fs/promises'
import { OBJETS_PAR_SIREN_MAX } from '../../../supabase/functions/_shared/osm-local.mjs'
import { lireContacts } from './charger-osm-contacts.mjs'

/** { parSiren: Map(siren → enregistrements), objets, illisibles }. */
export function indexerContacts(texte) {
  const { enregistrements, illisibles } = lireContacts(texte)
  const parSiren = new Map()
  for (const e of enregistrements) {
    const liste = parSiren.get(e.siren) || []
    if (liste.length < OBJETS_PAR_SIREN_MAX) liste.push(e)
    parSiren.set(e.siren, liste)
  }
  return { parSiren, objets: enregistrements.length, illisibles }
}

export async function chargerIndexOsm(chemin) {
  return indexerContacts(await readFile(chemin, 'utf8'))
}
