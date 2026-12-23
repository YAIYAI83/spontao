// Client du vérificateur SMTP hébergé sur le VPS (vps/verificateur-smtp).
//
// Les fonctions Supabase ne peuvent pas ouvrir le port 25 : elles demandent au
// VPS de dialoguer avec le serveur du domaine. Le secret part dans un en-tête,
// jamais dans l'adresse, et seulement en HTTPS. Aucune adresse n'est écrite
// dans un journal ni dans un message d'erreur : l'erreur ne porte qu'un code.
const CONCLUSIONS = new Set(['valide', 'invalide', 'catch_all', 'inconnu'])
const ADRESSES_MAX = 4

function indisponible(retryable, details = {}) {
  const erreur = new Error('smtp_indisponible')
  erreur.retryable = retryable
  Object.assign(erreur, details)
  return erreur
}

function urlDuService(url) {
  let base
  try {
    base = new URL(String(url || ''))
  } catch {
    throw new TypeError('URL du vérificateur SMTP invalide.')
  }
  if (base.protocol !== 'https:') throw new TypeError('Le vérificateur SMTP se joint en HTTPS uniquement.')
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  return new URL('verifier', base)
}

/**
 * Demande au VPS l'avis SMTP sur jusqu'à quatre adresses d'un domaine.
 * Renvoie { domaine, fournisseur, catchAll, joignable, resultats: [{ email, conclusion }], bloque }
 * ou lève Error('smtp_indisponible') avec retryable.
 */
export async function verifierParSmtp({ domaine, adresses } = {}, options = {}) {
  const { url, secret, fetchImplementation = fetch, timeoutMs = 65_000 } = options
  const point = urlDuService(url)
  if (typeof secret !== 'string' || secret.length < 32) throw new TypeError('Secret du vérificateur SMTP absent.')
  const domaineDemande = String(domaine || '').trim().toLowerCase()
  const demandees = Array.isArray(adresses) ? [...new Set(adresses.map((adresse) => String(adresse || '').trim().toLowerCase()))] : []
  if (!domaineDemande || !demandees.length || demandees.length > ADRESSES_MAX) {
    throw new TypeError('Demande de vérification SMTP invalide.')
  }

  const controle = new AbortController()
  const minuterie = setTimeout(() => controle.abort(), timeoutMs)
  try {
    let reponse
    try {
      reponse = await fetchImplementation(point, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${secret}`,
        },
        body: JSON.stringify({ domaine: domaineDemande, adresses: demandees }),
        signal: controle.signal,
      })
    } catch {
      // Réseau coupé ou délai dépassé : on pourra réessayer.
      throw indisponible(true)
    }

    if (!reponse.ok) {
      let raison = null
      try {
        const corps = await reponse.json()
        // Le serveur ne renvoie qu'un code court ; tout autre texte est ignoré.
        if (/^[a-z_]{1,40}$/.test(String(corps?.erreur || ''))) raison = corps.erreur
      } catch {
        raison = null
      }
      const attente = Number(reponse.headers?.get?.('retry-after'))
      throw indisponible(reponse.status === 429 || reponse.status >= 500, {
        status: reponse.status,
        raison,
        retryAfterS: Number.isFinite(attente) && attente > 0 ? attente : null,
      })
    }

    let corps
    try {
      corps = await reponse.json()
    } catch {
      throw indisponible(true, { status: reponse.status, raison: 'reponse_illisible' })
    }
    if (corps?.domaine !== domaineDemande || !Array.isArray(corps?.resultats)) {
      throw indisponible(false, { status: reponse.status, raison: 'reponse_incoherente' })
    }
    const parEmail = new Map(corps.resultats.map((resultat) => [String(resultat?.email || '').toLowerCase(), resultat?.conclusion]))
    return {
      domaine: domaineDemande,
      fournisseur: /^[a-z]{1,20}$/.test(String(corps.fournisseur || '')) ? corps.fournisseur : 'autre',
      catchAll: typeof corps.catchAll === 'boolean' ? corps.catchAll : null,
      joignable: corps.joignable === true,
      resultats: demandees.map((email) => {
        const conclusion = parEmail.get(email)
        return { email, conclusion: CONCLUSIONS.has(conclusion) ? conclusion : 'inconnu' }
      }),
      bloque: corps.bloque === true,
    }
  } finally {
    clearTimeout(minuterie)
  }
}
