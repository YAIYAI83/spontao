// Une entreprise qui recrute par un portail (Workday, Taleo, site carrières…)
// ne lit pas les candidatures envoyées par e-mail : on la montre à part, avec
// son lien, sans rien envoyer ni facturer (décision produit, 23/09/2026).
//
// Trois signes, du plus sûr au moins sûr : un lien vers un éditeur de portail
// connu, un sous-domaine de recrutement du site officiel, un lien dont le texte
// dit « postuler en ligne ».

export const HOTES_PORTAIL = Object.freeze([
  'myworkdayjobs.com', 'myworkdaysite.com', 'taleo.net', 'smartrecruiters.com', 'lever.co',
  'greenhouse.io', 'welcometothejungle.com', 'jobteaser.com', 'teamtailor.com', 'flatchr.io',
  'recruitee.com', 'successfactors.com', 'successfactors.eu', 'icims.com', 'jobvite.com',
  'breezy.hr', 'workable.com', 'talent-soft.com', 'softy.pro', 'digitalrecruiters.com',
  'beetween.com', 'jobaffinity.fr', 'csod.com', 'join.com', 'personio.de', 'personio.com',
  'bamboohr.com', 'ashbyhq.com', 'altays.com', 'taleez.com', 'werecruit.io',
])

const SOUS_DOMAINES = /^(recrutement|recrutements|careers|career|jobs|job|carrieres|carriere|emploi|emplois|talents|talent|rejoindre|join)\./
const TEXTE_POSTULER = /postuler en ligne|candidater en ligne|postulez en ligne|d[ée]poser (ma|votre|ta) candidature en ligne/i

function hote(url) {
  try {
    const adresse = new URL(String(url))
    if (!['http:', 'https:'].includes(adresse.protocol)) return null
    return adresse.hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return null
  }
}

function chezUnEditeur(nomHote) {
  return HOTES_PORTAIL.some((connu) => nomHote === connu || nomHote.endsWith(`.${connu}`))
}

function sousDomaineDeRecrutement(nomHote, domaineSite) {
  if (!domaineSite || !nomHote.endsWith(`.${domaineSite}`)) return false
  return SOUS_DOMAINES.test(nomHote.slice(0, -domaineSite.length))
}

// Une URL donnée par l'IA n'est retenue que si son hôte est un portail
// reconnaissable : jamais une page quelconque du site.
export function estUnPortail(url, domaineSite = null) {
  const nomHote = hote(url)
  if (!nomHote) return false
  return chezUnEditeur(nomHote) || sousDomaineDeRecrutement(nomHote, domaineSite)
}

export function detecterPortail(html, base, domaineSite = null) {
  const liens = []
  const source = String(html || '')
  const minuscule = source.toLowerCase()
  let position = 0

  // Parcours volontairement linéaire. Une expression qui cherche `</a>`
  // depuis chaque faux « <a » relirait toute la fin d'une page piégée.
  while (position < source.length) {
    const debut = minuscule.indexOf('<a', position)
    if (debut < 0) break
    const apresNom = minuscule[debut + 2]
    if (apresNom && !/[\s/>]/.test(apresNom)) {
      position = debut + 2
      continue
    }

    const finOuverture = source.indexOf('>', debut + 2)
    if (finOuverture < 0) break
    // Une balise d'ouverture immense n'est pas un lien exploitable. Avancer
    // après son unique `>` garde également le temps de traitement linéaire.
    if (finOuverture - debut > 4096) {
      position = finOuverture + 1
      continue
    }

    const fin = minuscule.indexOf('</a>', finOuverture + 1)
    if (fin < 0) break
    if (fin - finOuverture > 301) {
      position = fin + 4
      continue
    }

    const ouverture = source.slice(debut, finOuverture + 1)
    const href = /\bhref\s*=\s*["']([^"'#]+)["']/i.exec(ouverture)?.[1]
    const corps = source.slice(finOuverture + 1, fin)
    position = fin + 4
    if (!href) continue

    let url
    try {
      url = new URL(href, base).href
    } catch {
      continue
    }
    liens.push({ url, texte: corps.replace(/<[^>]+>/g, ' ') })
  }
  const editeur = liens.find((lien) => chezUnEditeur(hote(lien.url) || ''))
  if (editeur) return editeur.url
  const sousDomaine = liens.find((lien) => sousDomaineDeRecrutement(hote(lien.url) || '', domaineSite))
  if (sousDomaine) return sousDomaine.url
  const texte = liens.find((lien) => TEXTE_POSTULER.test(lien.texte) && /^https?:/.test(lien.url))
  return texte ? texte.url : null
}
