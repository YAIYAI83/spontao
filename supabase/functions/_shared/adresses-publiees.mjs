// Adresses publiées par l'entreprise elle-même, trouvées par une IA qui
// cherche sur le web, puis relues par notre serveur.
//
// L'IA ne sert qu'à chercher : trouver le site officiel et les pages où une
// adresse est écrite (contact, mentions légales, recrutement, équipe). Rien de
// ce qu'elle répond n'est cru sur parole. Une adresse n'est retenue que si :
//   1. la page citée est sur le site officiel de l'entreprise ;
//   2. notre serveur relit cette page et y trouve l'adresse écrite ;
//   3. le domaine de l'adresse accepte le courrier (enregistrement MX).
// Une adresse inventée ou reconstruite par l'IA échoue donc à l'étape 2.
// Le résultat reste « publiée », jamais « vérifiée » : seul un vérificateur
// dédié porte ce mot.
import { rangDuContact } from './contact-discovery.mjs'
import { estUnPortail } from './portails.mjs'

const GEMINI_RACINE = 'https://generativelanguage.googleapis.com/v1beta/models/'
const OPENAI_REPONSES = 'https://api.openai.com/v1/responses'
const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/
const TAILLE_PAGE_MAX = 1_500_000
const PAGES_RELUES_MAX = 4

function propre(valeur, max = 200) {
  return String(valeur || '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

/** Domaine d'une URL http(s), sans « www. » ; null sinon. */
export function domaineDe(url) {
  try {
    const adresse = new URL(String(url))
    if (!['http:', 'https:'].includes(adresse.protocol)) return null
    return adresse.hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return null
  }
}

/** La page est-elle sur le site officiel (le domaine ou l'un de ses sous-domaines) ? */
export function surLeSite(url, domaineSite) {
  const domaine = domaineDe(url)
  return Boolean(domaine && domaineSite) && (domaine === domaineSite || domaine.endsWith(`.${domaineSite}`))
}

// Consigne commune aux deux fournisseurs.
function consigneDeRecherche({ nom, ville, siren }) {
  const entreprise = propre(nom, 120)
  if (entreprise.length < 2) throw new TypeError('Nom d’entreprise insuffisant.')
  return [
    `Entreprise : « ${entreprise} »${siren ? `, SIREN ${propre(siren, 9)}` : ''}${ville ? `, établissement à ${propre(ville, 80)}` : ''}.`,
    'Trouve son site web officiel, puis relève les adresses e-mail écrites telles quelles sur des pages de ce site',
    '(contact, mentions légales, recrutement, carrières, équipe, direction).',
    'N’invente, ne devine et ne reconstruis aucune adresse : une adresse absente d’une page ne doit pas figurer.',
    'N’utilise pas les annuaires ni les sites tiers.',
    'Pour chaque adresse, donne l’URL exacte de la page où elle est écrite, et la fonction et le nom écrits à côté s’il y en a.',
    'Si l’entreprise demande de postuler par un portail de recrutement en ligne, donne l’URL de ce portail dans candidature_en_ligne, sinon null.',
    'Réponds uniquement par ce JSON, sans autre texte :',
    '{"site":"https://…","adresses":[{"email":"…","page":"https://…","fonction":"…","nom":"…"}],"candidature_en_ligne":null}',
    'Si tu ne trouves pas de site officiel ou aucune adresse : {"site":null,"adresses":[],"candidature_en_ligne":null}',
  ].join(' ')
}

export function construireDemandeGemini(entreprise, { cle, modele }) {
  const consigne = consigneDeRecherche(entreprise)
  if (!String(cle || '').trim()) throw new TypeError('Clé Gemini absente.')
  return {
    url: new URL(`${GEMINI_RACINE}${encodeURIComponent(modele)}:generateContent`),
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // La clé part dans un en-tête, jamais dans l'adresse.
        'x-goog-api-key': String(cle).trim(),
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: consigne }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0, maxOutputTokens: 1024 },
      }),
    },
  }
}

// OpenAI, API Responses avec l'outil de recherche web. Le modèle raisonne :
// son budget de sortie couvre aussi ce raisonnement, d'où la marge.
export function construireDemandeOpenAI(entreprise, { cle, modele }) {
  const consigne = consigneDeRecherche(entreprise)
  if (!String(cle || '').trim()) throw new TypeError('Clé OpenAI absente.')
  return {
    url: new URL(OPENAI_REPONSES),
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${String(cle).trim()}`,
      },
      body: JSON.stringify({
        model: modele,
        input: consigne,
        tools: [{ type: 'web_search' }],
        // Chaque recherche web se paie : deux au plus.
        max_tool_calls: 2,
        reasoning: { effort: 'low' },
        max_output_tokens: 6000,
        // Rien n'est conservé chez OpenAI au-delà de la réponse.
        store: false,
      }),
    },
  }
}

/** Lit la réponse de Gemini : le premier objet JSON du texte, nettoyé. */
export function lireReponseGemini(charge) {
  const parties = charge?.candidates?.[0]?.content?.parts
  return lireJsonDeRecherche(Array.isArray(parties) ? parties.map((partie) => String(partie?.text || '')).join('\n') : '')
}

/** Lit la réponse d'OpenAI : le texte de ses messages, puis le même JSON. */
export function lireReponseOpenAI(charge) {
  const textes = []
  for (const element of Array.isArray(charge?.output) ? charge.output : []) {
    if (element?.type !== 'message' || !Array.isArray(element.content)) continue
    for (const partie of element.content) if (partie?.type === 'output_text') textes.push(String(partie.text || ''))
  }
  return lireJsonDeRecherche(textes.join('\n'))
}

/**
 * Ce que l'appel a consommé, lu dans la réponse du fournisseur : recherches
 * web lancées et jetons d'entrée et de sortie (raisonnement compris).
 */
export function consommation(charge, fournisseur) {
  if (fournisseur === 'openai') {
    const sorties = Array.isArray(charge?.output) ? charge.output : []
    return {
      recherches: sorties.filter((element) => element?.type === 'web_search_call').length,
      jetonsEntree: Number(charge?.usage?.input_tokens) || 0,
      jetonsSortie: Number(charge?.usage?.output_tokens) || 0,
    }
  }
  const usage = charge?.usageMetadata || {}
  const requetes = charge?.candidates?.[0]?.groundingMetadata?.webSearchQueries
  return {
    recherches: Array.isArray(requetes) ? requetes.length : 0,
    jetonsEntree: Number(usage.promptTokenCount) || 0,
    jetonsSortie: (Number(usage.candidatesTokenCount) || 0) + (Number(usage.thoughtsTokenCount) || 0),
  }
}

function lireJsonDeRecherche(texte) {
  const debut = texte.indexOf('{')
  const fin = texte.lastIndexOf('}')
  if (debut < 0 || fin <= debut) return { site: null, adresses: [], portail: null }
  let brut
  try {
    brut = JSON.parse(texte.slice(debut, fin + 1))
  } catch {
    return { site: null, adresses: [], portail: null }
  }
  const site = domaineDe(brut?.site)
  const vues = new Set()
  const adresses = []
  for (const element of Array.isArray(brut?.adresses) ? brut.adresses.slice(0, 20) : []) {
    const email = propre(element?.email, 254).toLowerCase()
    const page = propre(element?.page, 2000)
    if (!EMAIL.test(email) || !domaineDe(page) || vues.has(email)) continue
    vues.add(email)
    adresses.push({ email, page, fonction: propre(element?.fonction, 120) || null, nom: propre(element?.nom, 120) || null })
  }
  // Un portail n'est retenu que si son hôte se reconnaît comme tel : l'IA ne
  // peut pas faire classer une entreprise à part avec une page quelconque.
  const portailBrut = propre(brut?.candidature_en_ligne, 2000)
  const portail = portailBrut && estUnPortail(portailBrut, site) ? portailBrut : null
  return { site, adresses, portail }
}

function decoderCloudflare(hex) {
  // Protection d'adresse de Cloudflare : premier octet = clé XOR.
  const cle = parseInt(hex.slice(0, 2), 16)
  let resultat = ''
  for (let i = 2; i < hex.length; i += 2) resultat += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ cle)
  return resultat
}

/**
 * Remet en clair les écritures courantes d'une adresse sur une page : entités
 * HTML, protection Cloudflare, « [at] », « (at) », « arobase ». Le but n'est
 * pas de reconstruire une adresse, seulement de la reconnaître là où elle est
 * réellement écrite.
 */
export function texteReconnaissable(html) {
  let texte = String(html || '')
  texte = texte.replace(/data-cfemail="([0-9a-f]+)"/gi, (_, hex) => ` ${decoderCloudflare(hex)} `)
  texte = texte.replace(/\/cdn-cgi\/l\/email-protection#([0-9a-f]+)/gi, (_, hex) => ` ${decoderCloudflare(hex)} `)
  texte = texte
    .replace(/&#0*64;|&#x0*40;|&commat;/gi, '@')
    .replace(/&#0*46;|&#x0*2e;|&period;/gi, '.')
    .replace(/&amp;/gi, '&')
  texte = texte
    .replace(/\s*[[(]\s*(at|arobase)\s*[\])]\s*/gi, '@')
    .replace(/\s+arobase\s+/gi, '@')
    .replace(/\s*[[(]\s*(dot|point)\s*[\])]\s*/gi, '.')
  return texte.toLowerCase()
}

/** L'adresse figure-t-elle, entière, dans le texte de la page ? */
export function adresseEcriteSurLaPage(email, html) {
  const texte = texteReconnaissable(html)
  const cherche = email.toLowerCase()
  let depart = texte.indexOf(cherche)
  while (depart >= 0) {
    // Entière : pas collée à d'autres caractères d'adresse de part et d'autre.
    const avant = texte[depart - 1] || ' '
    const apres = texte[depart + cherche.length] || ' '
    if (!/[a-z0-9._%+-]/.test(avant) && !/[a-z0-9-]/.test(apres)) return true
    depart = texte.indexOf(cherche, depart + 1)
  }
  return false
}

async function lirePage(url, domaineSite, fetchImplementation, timeoutMs) {
  const controle = new AbortController()
  const minuterie = setTimeout(() => controle.abort(), timeoutMs)
  try {
    const reponse = await fetchImplementation(url, {
      headers: { Accept: 'text/html,application/xhtml+xml,text/plain' },
      redirect: 'follow',
      signal: controle.signal,
    })
    if (!reponse.ok) return null
    // Après redirection, la page doit toujours être sur le site officiel.
    if (reponse.url && !surLeSite(reponse.url, domaineSite)) return null
    const type = String(reponse.headers?.get?.('content-type') || '')
    if (type && !/text\/html|application\/xhtml|text\/plain/i.test(type)) return null
    const texte = await reponse.text()
    return texte.length > TAILLE_PAGE_MAX ? texte.slice(0, TAILLE_PAGE_MAX) : texte
  } catch {
    return null
  } finally {
    clearTimeout(minuterie)
  }
}

const GENERIQUE = /^(recrutement|recrutements|rh|drh|jobs?|careers?|carrieres?|emploi|emplois|candidatures?|talents?|stages?|alternance|contact|info|infos|accueil|direction|secretariat|bonjour|hello|commercial|administration|compta|comptabilite)@/

/**
 * Cherche, relit et classe. Renvoie la meilleure adresse retenue (du plus haut
 * poste à l'adresse de recrutement, cf. rangDuContact), ou null.
 */
export async function trouverAdressePubliee(entreprise, options) {
  const {
    cle,
    fournisseur = 'gemini',
    modele = fournisseur === 'openai' ? 'gpt-5-nano' : 'gemini-3.1-flash-lite',
    service = null,
    fetchImplementation = fetch,
    resoudreMx,
    // Une recherche web par un modèle qui raisonne dépasse parfois 20 s.
    timeoutMs = 45000,
    // Reçoit la consommation de l'appel, même quand rien n'est trouvé : le
    // journal des coûts compte aussi les recherches vaines.
    surConsommation = () => {},
  } = options
  if (typeof resoudreMx !== 'function') throw new TypeError('Résolveur MX absent.')

  const openai = fournisseur === 'openai'
  const { url, init } = (openai ? construireDemandeOpenAI : construireDemandeGemini)(entreprise, { cle, modele })
  const controle = new AbortController()
  const minuterie = setTimeout(() => controle.abort(), timeoutMs)
  let reponse
  try {
    reponse = await fetchImplementation(url, { ...init, signal: controle.signal })
  } finally {
    clearTimeout(minuterie)
  }
  if (!reponse.ok) {
    const erreur = new Error(`published_address_search_failed:${reponse.status}`)
    erreur.retryable = reponse.status === 429 || reponse.status >= 500
    // Clé refusée, facturation absente ou accès interdit : le fournisseur ne
    // peut pas répondre, ce n'est pas une réponse sur l'entreprise.
    erreur.indisponible = [401, 402, 403].includes(reponse.status)
    throw erreur
  }
  const charge = await reponse.json()
  surConsommation(consommation(charge, fournisseur))
  const { site, adresses, portail } = (openai ? lireReponseOpenAI : lireReponseGemini)(charge)
  if (!site) return portail ? { portail } : null

  const candidates = adresses
    .filter((adresse) => surLeSite(adresse.page, site))
    .map((adresse) => ({
      ...adresse,
      rang: rangDuContact({
        email: adresse.email,
        type: GENERIQUE.test(adresse.email) ? 'generic' : 'personal',
        position: adresse.fonction || '',
      }, service),
    }))
    .sort((a, b) => a.rang - b.rang)

  const pagesLues = new Map()
  const domainesJoignables = new Map()
  for (const candidate of candidates) {
    if (!pagesLues.has(candidate.page)) {
      if (pagesLues.size >= PAGES_RELUES_MAX) continue
      pagesLues.set(candidate.page, await lirePage(candidate.page, site, fetchImplementation, 8000))
    }
    const html = pagesLues.get(candidate.page)
    if (!html || !adresseEcriteSurLaPage(candidate.email, html)) continue

    const domaine = candidate.email.split('@')[1]
    if (!domainesJoignables.has(domaine)) {
      let joignable = false
      try {
        const mx = await resoudreMx(domaine)
        joignable = Array.isArray(mx) && mx.length > 0
      } catch {
        joignable = false
      }
      domainesJoignables.set(domaine, joignable)
    }
    if (!domainesJoignables.get(domaine)) continue

    return {
      email: candidate.email,
      personName: candidate.nom,
      roleLabel: candidate.fonction,
      sourceUrl: candidate.page,
      site,
      portail,
      rang: candidate.rang,
    }
  }
  return portail ? { site, portail } : null
}
