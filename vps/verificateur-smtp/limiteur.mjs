// Débit du vérificateur. Une IP qui ouvre trop de sessions SMTP finit sur les
// listes noires, et c'est la seule que nous ayons : on reste très en dessous
// de ce que tolèrent les serveurs de messagerie.
//
// Trois bornes : un écart minimal entre deux sessions, quel que soit le
// serveur ; un écart plus long vers une même infrastructure (hébergeur, domaine
// du MX ou IP : une session peut porter plusieurs clés) ; un total sur
// 24 heures glissantes. Tout vit en mémoire : un redémarrage remet les
// compteurs à zéro, ce qui reste acceptable à ce volume.
//
// L'écart entre sessions est de 30 s : Hostinger n'admet que 5 connexions
// sortantes par minute sur le port 25 et ignore en silence les suivantes
// (mesuré le 01/10 : 5 domaines joints, puis plus rien pendant des minutes ;
// à 20 s d'écart, tous répondent). Une session ouvre au plus deux connexions
// (MX de secours), soit quatre par minute au pire. Une session restée sans
// réponse fait suspendre toutes les autres (penaliser) : insister
// entretiendrait le blocage.

const JOUR_MS = 86_400_000

export function creerLimiteur({ maintenant = Date.now, parSessionMs = 30_000, parMxMs = 30_000, parJour = 300 } = {}) {
  let derniereSession = -Infinity
  let pauseJusqua = -Infinity
  const derniereParHote = new Map()
  const sessionsDuJour = []

  function purger(instant) {
    while (sessionsDuJour.length && sessionsDuJour[0] <= instant - JOUR_MS) sessionsDuJour.shift()
    for (const [hote, dernier] of derniereParHote) if (dernier <= instant - parMxMs) derniereParHote.delete(hote)
  }

  const cles = (hotes) => [...new Set((Array.isArray(hotes) ? hotes : [hotes]).map((hote) => String(hote || '').trim().toLowerCase()))]

  return {
    /**
     * Une session vers ce serveur (une clé ou une liste de clés) est-elle
     * permise maintenant ? En cas de refus, attendreMs donne l'attente la
     * plus longue parmi les bornes atteintes. À appeler juste avant noter(),
     * sans await entre les deux.
     */
    autoriser(hote) {
      const instant = maintenant()
      purger(instant)
      const attentes = []
      if (sessionsDuJour.length >= parJour) attentes.push({ raison: 'jour', attendreMs: sessionsDuJour[0] + JOUR_MS - instant })
      for (const nom of cles(hote)) {
        const dernier = derniereParHote.get(nom)
        if (dernier !== undefined && instant - dernier < parMxMs) attentes.push({ raison: 'mx', attendreMs: dernier + parMxMs - instant })
      }
      if (instant - derniereSession < parSessionMs) attentes.push({ raison: 'session', attendreMs: derniereSession + parSessionMs - instant })
      if (instant < pauseJusqua) attentes.push({ raison: 'pause', attendreMs: pauseJusqua - instant })
      if (!attentes.length) return { ok: true, attendreMs: 0, raison: null }
      const plusLongue = attentes.reduce((a, b) => (b.attendreMs > a.attendreMs ? b : a))
      return { ok: false, ...plusLongue }
    },

    /** Suspend toute session pendant dureeMs ; une pause plus longue en cours est gardée. */
    penaliser(dureeMs) {
      pauseJusqua = Math.max(pauseJusqua, maintenant() + dureeMs)
    },

    noter(hote) {
      const instant = maintenant()
      derniereSession = instant
      for (const nom of cles(hote)) derniereParHote.set(nom, instant)
      sessionsDuJour.push(instant)
    },
  }
}
