// Étape gratuite de la cascade : trouver le site officiel et ses adresses
// sans IA ni moteur de recherche.
//
// On essaie les domaines tirés du nom de l'entreprise (« Arvand Thilor » →
// arvandthilor.fr…). Un domaine n'est retenu que si l'une de ses pages porte
// le SIREN de l'entreprise : la loi impose de l'écrire dans les mentions
// légales, un homonyme ne l'a donc pas. On relève ensuite les adresses du
// domaine écrites sur ces pages. Rien n'est deviné : une adresse absente des
// pages n'existe pas pour nous. Mesure du 23/09/2026 sur 56 entreprises :
// site prouvé 16 fois, au moins une adresse 9 fois.
import { domaineDe, texteReconnaissable } from './adresses-publiees.mjs'
import { rangDuContact } from './contact-discovery.mjs'
import { detecterPortail } from './portails.mjs'

const FORMES_JURIDIQUES = /\b(sas|sasu|sa|sarl|eurl|sca|snc|scop|sci|selarl|france|groupe|group|societe|soc|ste)\b/g
const LIENS_UTILES = /mention|legal|contact|cgv|cgu|conditions|a-propos|about|recrut|carriere|careers|jobs|emploi|nous-rejoindre|rejoignez|postuler|equipe/i
const PAGES_MAX = 8
const DOMAINES_MAX = 10

// Boîtes qui ne lisent pas les candidatures : données personnelles, service
// client, robots. Y écrire serait se tromper de destinataire.
const MOTS_HORS_SUJET = new Set([
  'privacy', 'protection', 'donnees', 'dpo', 'rgpd', 'gdpr', 'cnil', 'noreply', 'webmaster',
  'postmaster', 'abuse', 'unsubscribe', 'desabonnement', 'newsletter', 'presse', 'press', 'media',
  'sav', 'client', 'clients', 'reclamation', 'reclamations', 'facturation', 'billing', 'support',
])

// Les mêmes services en un seul mot : « dataprotection@ », vue le 23/12/2026
// chez une entreprise gardée, passait à côté de la liste mot à mot.
const DONNEES_COLLEES = /dataprot|protection(?:des)?donnees|donneesperso|mesdonnees|personaldata|datenschutz|privacy|rgpd|gdpr|^dpo|dpo$/

export function horsSujet(email) {
  const locale = String(email || '').split('@')[0].toLowerCase()
  if (/^(serviceclient|no-?reply|ne-?pas-?repondre)/.test(locale)) return true
  if (DONNEES_COLLEES.test(locale.replace(/[^a-z]/g, ''))) return true
  return locale.split(/[._+-]+/).some((mot) => MOTS_HORS_SUJET.has(mot))
}

function sansAccents(texte) {
  return texte.normalize('NFD').replace(/[̀-ͯ]/g, '')
}

/** Domaines plausibles d'après le nom légal et ses sigles entre parenthèses. */
export function domainesCandidats(nom) {
  const brut = sansAccents(String(nom || '').toLowerCase()).replace(/&/g, ' et ')
  const sigles = [...brut.matchAll(/\(([^)]+)\)/g)].map((m) => m[1])
  const principal = brut.replace(/\([^)]*\)/g, ' ')
  const bases = new Set()
  for (const texte of [principal, ...sigles]) {
    const propre = texte.replace(/[^a-z0-9 ]+/g, ' ')
    const mots = propre.split(/\s+/).filter(Boolean)
    const utiles = propre.replace(FORMES_JURIDIQUES, ' ').split(/\s+/).filter(Boolean)
    for (const liste of [mots, utiles]) {
      if (!liste.length || liste.join('').length < 3) continue
      bases.add(liste.join(''))
      if (liste.length > 1) bases.add(liste.join('-'))
    }
  }
  const domaines = []
  for (const base of bases) for (const extension of ['fr', 'com']) domaines.push(`${base}.${extension}`)
  return domaines.slice(0, DOMAINES_MAX)
}

/** Le SIREN est-il écrit sur la page, groupé ou non (« 999 000 003 »), seul ou en tête d'un SIRET ? */
export function porteLeSiren(html, siren) {
  if (!/^\d{9}$/.test(String(siren || ''))) return false
  const texte = String(html || '').replace(/&nbsp;|&#160;| | /g, ' ')
  const motif = new RegExp(`(^|\\D)${siren.slice(0, 3)}[\\s.]?${siren.slice(3, 6)}[\\s.]?${siren.slice(6)}(?=\\D|$|[\\s.]?\\d{5}(?:\\D|$))`)
  return motif.test(texte)
}

/** Liens internes vers les pages où l'on écrit ses adresses. */
export function liensUtiles(html, base) {
  const domaine = domaineDe(base)
  const liens = new Set()
  for (const m of String(html || '').matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)) {
    if (!LIENS_UTILES.test(m[1])) continue
    try {
      const url = new URL(m[1], base)
      if (domaineDe(url.href) === domaine) liens.add(url.href)
    } catch {
      // lien illisible : ignoré
    }
  }
  return [...liens].slice(0, PAGES_MAX - 1)
}

/** Adresses du domaine écrites sur la page, sans les boîtes hors sujet. */
export function adressesDuDomaine(html, domaine) {
  const texte = texteReconnaissable(html)
  const trouvees = new Set()
  for (const m of texte.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g)) {
    const email = m[0].replace(/^[._-]+/, '')
    const domaineAdresse = email.split('@')[1]
    if (domaineAdresse !== domaine && !domaineAdresse.endsWith(`.${domaine}`)) continue
    if (horsSujet(email)) continue
    trouvees.add(email)
  }
  return [...trouvees]
}

async function lire(url, fetchImplementation, timeoutMs) {
  const controle = new AbortController()
  const minuterie = setTimeout(() => controle.abort(), timeoutMs)
  try {
    const reponse = await fetchImplementation(url, {
      redirect: 'follow',
      signal: controle.signal,
      headers: { Accept: 'text/html,application/xhtml+xml' },
    })
    if (!reponse.ok) return null
    const type = String(reponse.headers?.get?.('content-type') || '')
    if (type && !/html|text/i.test(type)) return null
    const html = await reponse.text()
    return { url: reponse.url || url, html: html.slice(0, 1_500_000) }
  } catch {
    return null
  } finally {
    clearTimeout(minuterie)
  }
}

const GENERIQUE = /^(recrutement|recrutements|rh|drh|jobs?|careers?|carrieres?|emploi|emplois|candidatures?|talents?|stages?|alternance|contact|info|infos|accueil|direction|secretariat|bonjour|hello|commercial|administration|compta|comptabilite)@/

/**
 * Cherche sans rien payer. Renvoie { site, email, sourceUrl, rang } pour la
 * meilleure adresse (cf. rangDuContact), { site } si le site est prouvé mais
 * sans adresse, ou null si aucun site n'est prouvé.
 */
export async function chercherSurLeSite({ nom, siren }, options = {}) {
  const { fetchImplementation = fetch, resoudreMx, service = null, timeoutMs = 8000 } = options
  if (typeof resoudreMx !== 'function') throw new TypeError('Résolveur MX absent.')
  if (!/^\d{9}$/.test(String(siren || ''))) return null

  for (const candidat of domainesCandidats(nom)) {
    const accueil = (await lire(`https://www.${candidat}/`, fetchImplementation, timeoutMs))
      || (await lire(`https://${candidat}/`, fetchImplementation, timeoutMs))
    if (!accueil) continue
    // Une redirection peut mener ailleurs : c'est le domaine final qui compte.
    const site = domaineDe(accueil.url)
    if (!site) continue
    const pages = [accueil]
    for (const lien of liensUtiles(accueil.html, accueil.url)) {
      const page = await lire(lien, fetchImplementation, timeoutMs)
      if (page && domaineDe(page.url) === site) pages.push(page)
    }
    if (!pages.some((page) => porteLeSiren(page.html, siren))) continue
    // Lu sur les mêmes pages, sans requête de plus : un portail de recrutement
    // classe l'entreprise à part s'il n'y a pas d'adresse.
    const portail = pages.map((page) => detecterPortail(page.html, page.url, site)).find(Boolean) || null

    const candidates = []
    const vues = new Set()
    for (const page of pages) {
      for (const email of adressesDuDomaine(page.html, site)) {
        if (vues.has(email)) continue
        vues.add(email)
        candidates.push({
          email,
          sourceUrl: page.url,
          rang: rangDuContact({ email, type: GENERIQUE.test(email) ? 'generic' : 'personal', position: '' }, service),
        })
      }
    }
    candidates.sort((a, b) => a.rang - b.rang)
    for (const candidate of candidates) {
      let joignable = false
      try {
        const mx = await resoudreMx(candidate.email.split('@')[1])
        joignable = Array.isArray(mx) && mx.length > 0
      } catch {
        joignable = false
      }
      if (joignable) return { site, portail, ...candidate }
    }
    return { site, portail }
  }
  return null
}
