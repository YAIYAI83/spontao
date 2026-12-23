// Les lignes de l'attestation d'envois : seulement ce qui est parti, dans
// l'ordre des dates. L'adresse du destinataire n'y figure pas : l'école ou
// France Travail n'ont pas à recevoir les coordonnées des contacts.
const un = (valeur) => (Array.isArray(valeur) ? valeur[0] : valeur) || null

const jourParis = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' })

/** `du` et `au` : AAAA-MM-JJ, bornes comprises, à l'heure de Paris. */
export function lignesAttestation(candidatures, { du = '', au = '' } = {}) {
  return (candidatures || [])
    .filter((c) => c.status === 'sent' && c.sent_at && !Number.isNaN(Date.parse(c.sent_at)))
    .map((c) => {
      const societe = un(un(c.search_companies)?.companies)
      return {
        jour: jourParis.format(new Date(c.sent_at)),
        envoyeLe: c.sent_at,
        entreprise: societe?.name || 'Entreprise',
        siren: societe?.siren || '',
        ville: societe?.city || '',
      }
    })
    .filter((ligne) => (!du || ligne.jour >= du) && (!au || ligne.jour <= au))
    .sort((a, b) => Date.parse(a.envoyeLe) - Date.parse(b.envoyeLe))
}
