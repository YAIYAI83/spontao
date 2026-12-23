// Le suivi publicitaire, et rien d'autre. Ce module n'est chargé QU'APRÈS un
// consentement explicite : il n'est jamais importé au niveau de la page, il est
// importé dynamiquement par Consentement.astro.
//
// Aucun identifiant n'a été fourni — les comptes Meta et TikTok ne sont pas
// connectés. Les constantes ci-dessous sont donc des
// emplacements, et le module REFUSE de charger un pixel dont l'identifiant est
// resté un emplacement : mieux vaut aucun événement qu'un événement adressé à
// nulle part, ou un script tiers chargé pour rien.

export const PIXELS = {
  meta: '[PIXEL_META_A_FOURNIR]',
  tiktok: '[PIXEL_TIKTOK_A_FOURNIR]',
}

const fourni = (id) => typeof id === 'string' && id.length > 0 && !id.startsWith('[')

// — Meta —
// À NOTER : le brief demande « Pixel Meta + API Conversions ». L'API Conversions
// est un appel SERVEUR à serveur : un site statique ne peut pas la mettre en
// œuvre depuis le navigateur sans exposer le jeton d'accès. Elle demande une
// fonction côté hébergeur (Vercel ou Netlify), qui reste à écrire. Le pixel
// navigateur ci-dessous en est la moitié visible, pas le tout. [À CONFIRMER]
const chargerMeta = (id) =>
  new Promise((resoudre) => {
    if (window.fbq) return resoudre(window.fbq)
    const f = (...args) => {
      f.callMethod ? f.callMethod(...args) : f.queue.push(args)
    }
    f.queue = []
    f.loaded = true
    f.version = '2.0'
    window.fbq = f
    const s = document.createElement('script')
    s.async = true
    s.src = 'https://connect.facebook.net/en_US/fbevents.js'
    s.onload = () => resoudre(window.fbq)
    s.onerror = () => resoudre(null)
    document.head.appendChild(s)
    f('init', id)
  })

// — TikTok —
const chargerTikTok = (id) =>
  new Promise((resoudre) => {
    if (window.ttq) return resoudre(window.ttq)
    const q = []
    const ttq = {
      push: (...a) => q.push(a),
      track: (...a) => q.push(['track', ...a]),
      page: () => q.push(['page']),
      _queue: q,
    }
    window.ttq = ttq
    const s = document.createElement('script')
    s.async = true
    s.src = `https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(id)}&lib=ttq`
    s.onload = () => resoudre(window.ttq)
    s.onerror = () => resoudre(null)
    document.head.appendChild(s)
  })

let charges = false

/** Charge les pixels dont l'identifiant est réellement fourni, puis PageView. */
export async function activer() {
  if (charges) return
  charges = true
  const attentes = []
  if (fourni(PIXELS.meta)) attentes.push(chargerMeta(PIXELS.meta))
  if (fourni(PIXELS.tiktok)) attentes.push(chargerTikTok(PIXELS.tiktok))
  if (attentes.length === 0) return
  await Promise.all(attentes)
  evenement('PageView')
}

/**
 * PageView est le seul événement actif aujourd'hui. Lead est réservé à une
 * inscription confirmée par le serveur, Subscribe à un achat Stripe confirmé
 * par webhook : aucun des deux n'est déclenché depuis un simple clic.
 */
export function evenement(nom, valeur) {
  const meta = { PageView: 'PageView', Lead: 'Lead', Subscribe: 'Subscribe' }[nom]
  const tiktok = { PageView: 'Pageview', Lead: 'SubmitForm', Subscribe: 'Subscribe' }[nom]
  if (!meta) return

  const charge = valeur ? { value: valeur, currency: 'EUR' } : undefined
  if (window.fbq) window.fbq('track', meta, charge)
  if (window.ttq && tiktok) {
    if (tiktok === 'Pageview') window.ttq.page()
    else window.ttq.track(tiktok, charge)
  }
}
