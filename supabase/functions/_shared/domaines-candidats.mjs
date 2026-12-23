// Domaines où chercher le site officiel d'une entreprise, avant toute IA.
//
// La v1 (site-officiel.mjs) ne partait que du nom légal. Or une entreprise se
// montre surtout sous son enseigne ou son nom commercial : « ARVAND THILOR SAS »
// est arvandthilor.fr, une SARL « DUPONT ET FILS » peut être boulangerie-dupont.fr.
// Ces noms passent donc en premier. Aucun domaine n'est cru pour autant : il ne
// devient le site officiel que si l'une de ses pages porte le SIREN.

const FORMES_JURIDIQUES = new Set([
  'sas', 'sasu', 'sa', 'sarl', 'eurl', 'sca', 'snc', 'scop', 'sci', 'scp', 'scm', 'selarl', 'selas',
  'selafa', 'selca', 'gie', 'ei', 'eirl', 'cie', 'france', 'groupe', 'group', 'societe', 'soc', 'ste',
])
const MOTS_VIDES = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'et', 'l', 'd'])
// Tranches INSEE de 0 à 19 salariés, ou inconnue : seules ces entreprises
// prennent souvent leur ville dans leur domaine (dupont-toulon.fr).
const PETITES_TRANCHES = new Set(['NN', '00', '01', '02', '03', '11', '12'])
const DOMAINES_MAX = 36
const BASES_AVEC_EXTENSIONS_RARES = 3
const BASES_PRIORITAIRES = 6
const BASE_COURTE_MAX = 20
// Quatre enseignes au plus, les premières reçues : avec le nom commercial, le
// nom légal reste ainsi parmi les six bases prioritaires, même quand
// l'appelant réunit les enseignes de la fiche et les noms relevés sur la carte.
const ENSEIGNES_MAX = 4
// « PARIS 15 », « LYON 3EME ARRONDISSEMENT », « LEVALLOIS PERRET CEDEX » : la
// commune seule, comme lieuDe dans preuve-site.mjs.
const MOT_HORS_COMMUNE = /^(\d+(e|er|re|eme|ieme)?|arrondissement|cedex|&)$/
const LABEL = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/

function sansAccents(texte) {
  return texte.normalize('NFD').replace(/[̀-ͯ]/g, '')
}

// Mots d'un nom : « & » gardé comme mot à part pour produire « et » ou rien.
// NFD ne décompose pas les ligatures : « cœur » donnerait « cur ».
function mots(texte) {
  return sansAccents(String(texte || '').toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae'))
    .replace(/&/g, ' & ')
    .replace(/[^a-z0-9& ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

// Variantes d'un nom, de la plus probable à la moins probable, par rang :
// 0 collé (« & » omis : j&m → jm), 1 collé sans mots vides, 2 avec tirets,
// 3 tirets sans mots vides, 4 « & » écrit « et », 5 collé avec la forme
// juridique (« arvandthilorsas », rare).
function variantes(texte) {
  const tous = mots(texte)
  const utiles = tous.filter((mot) => !FORMES_JURIDIQUES.has(mot))
  const sansEsperluette = utiles.filter((mot) => mot !== '&')
  const essentiels = sansEsperluette.filter((mot) => !MOTS_VIDES.has(mot))
  const avecEt = utiles.map((mot) => (mot === '&' ? 'et' : mot))
  const complets = tous.map((mot) => (mot === '&' ? 'et' : mot))
  return [
    [0, sansEsperluette.join('')],
    [1, essentiels.join('')],
    [2, sansEsperluette.length > 1 ? sansEsperluette.join('-') : ''],
    [3, essentiels.length > 1 ? essentiels.join('-') : ''],
    [4, avecEt.join('')],
    [5, sansEsperluette.length ? complets.join('') : ''],
  ].filter(([, base]) => LABEL.test(base))
}

function sigles(nom) {
  return [...String(nom || '').matchAll(/\(([^)]+)\)/g)].map((m) => m[1])
}

function petiteEntreprise(tranche) {
  const code = String(tranche || '').trim().toUpperCase()
  return !code || PETITES_TRANCHES.has(code)
}

/**
 * Domaines plausibles, du plus probable au moins probable : enseignes et nom
 * commercial, puis nom légal et sigles ; ville accolée pour les petites
 * entreprises. .fr et .com pour tous, .net .eu .org pour les trois premiers.
 */
export function domainesCandidatsV2({ nom, sigle, enseignes = [], nomCommercial, ville, tranche } = {}) {
  // Une enseigne sans variante valable (« AB », « --- ») ne prend pas de place.
  const enseignesUtiles = []
  const enseignesVues = new Set()
  for (const texte of Array.isArray(enseignes) ? enseignes : []) {
    const cle = mots(texte).join(' ')
    if (!variantes(texte).length || enseignesVues.has(cle)) continue
    enseignesVues.add(cle)
    enseignesUtiles.push(texte)
  }
  const sources = [
    ...enseignesUtiles.slice(0, ENSEIGNES_MAX).map((texte) => ['enseigne', texte]),
    ['nom_commercial', nomCommercial],
    ['raison_sociale', String(nom || '').replace(/\([^)]*\)/g, ' ')],
    ...sigles(nom).map((texte) => ['sigle', texte]),
    ['sigle', sigle],
  ].filter(([, texte]) => String(texte || '').trim())

  // Rang de variante d'abord, source ensuite : l'enseigne collée passe avant
  // l'enseigne à tirets, mais le nom légal collé aussi.
  const trouvees = []
  sources.forEach(([origine, texte], ordre) => {
    for (const [rang, base] of variantes(texte)) trouvees.push({ base, origine, rang, ordre })
  })

  const parRang = (a, b) => a.rang - b.rang || a.ordre - b.ordre
  const villeMots = mots(ville).filter((mot) => !MOT_HORS_COMMUNE.test(mot))
  if (villeMots.length && petiteEntreprise(tranche)) {
    const principales = [...trouvees].sort(parRang)
      .filter((t, i, liste) => t.rang <= 1 && t.base.length <= BASE_COURTE_MAX && liste.findIndex((u) => u.base === t.base) === i)
      .slice(0, 2)
    for (const { base, ordre } of principales) {
      for (const combinee of [`${base}-${villeMots.join('-')}`, `${base}${villeMots.join('')}`]) {
        if (LABEL.test(combinee)) trouvees.push({ base: combinee, origine: 'ville', rang: 2.5, ordre })
      }
    }
  }

  trouvees.sort(parRang)
  const bases = []
  const vues = new Set()
  for (const trouvee of trouvees) {
    if (vues.has(trouvee.base)) continue
    vues.add(trouvee.base)
    bases.push(trouvee)
  }

  const domaines = []
  const ajouter = ({ base, origine }, extension) => domaines.push({ domaine: `${base}.${extension}`, origine })
  for (const base of bases.slice(0, BASES_PRIORITAIRES)) for (const extension of ['fr', 'com']) ajouter(base, extension)
  for (const base of bases.slice(0, BASES_AVEC_EXTENSIONS_RARES)) for (const extension of ['net', 'eu', 'org']) ajouter(base, extension)
  for (const base of bases.slice(BASES_PRIORITAIRES)) for (const extension of ['fr', 'com']) ajouter(base, extension)
  return domaines.slice(0, DOMAINES_MAX).map((domaine, index) => ({ ...domaine, priorite: index + 1 }))
}

// Hébergeurs de pages, réseaux sociaux, registres et annuaires : un site qui y
// est logé n'appartient pas à l'entreprise, et une page d'annuaire porte le
// SIREN de n'importe qui. Leur domaine ne prouve donc rien.
const SUFFIXES_PLATEFORMES = [
  'wixsite.com', 'wix.com', 'editorx.io', 'business.site', 'sites.google.com', 'business.google.com',
  'g.page', 'goo.gl', 'maps.app.goo.gl', 'wordpress.com', 'wpcomstaging.com', 'myshopify.com',
  'squarespace.com', 'godaddysites.com', 'mystrikingly.com', 'strikingly.com', 'webself.net',
  'simplesite.com', 'yolasite.com', 'ueniweb.com', 'tumblr.com', 'canva.site', 'my.canva.site',
  'carrd.co', 'notion.site', 'linktr.ee', 'fb.com', 'fb.me', 'twitter.com', 'x.com', 'youtube.com',
  'tiktok.com', 'wa.me', 'bit.ly', 'annuaire-entreprises.data.gouv.fr', 'societe.com', 'pappers.fr',
  'verif.com', 'infogreffe.fr', 'manageo.fr', 'kompass.com', '118712.fr', 'mappy.com',
  'justacote.com', 'hoodspot.fr', 'doctolib.fr', 'planity.com', 'leboncoin.fr', 'indeed.com',
  'indeed.fr', 'hellowork.com', 'welcometothejungle.com', 'lnkd.in', 'youtu.be', 'booking.com',
  'pagesperso-orange.fr',
  // Constructeurs de sites où chaque client a son sous-domaine, souvent sous
  // un DNS joker : « recrutement.odoo.com » répond, et c'est un autre client.
  'odoo.com', 'hs-sites.com', 'hs-sites-eu1.com', 'systeme.io', 'tilda.ws', '123siteweb.fr',
  // Registres et annuaires : chaque fiche imprime le SIREN d'une entreprise.
  'sirene.fr', 'bodacc.fr', 'data.gouv.fr', 'api.gouv.fr', 'infonet.fr', 'societe.ninja',
  'corporama.com', 'score3.fr', 'lagazettefrance.fr', 'entreprises.lefigaro.fr',
  'dirigeants.bfmtv.com', 'labonneboite.francetravail.fr', 'labonneboite.pole-emploi.fr',
]
// Domaines dont la racine est le site de l'organisme lui-même (Free, l'INSEE et
// l'INPI recrutent aussi), mais dont les sous-domaines publient les fiches de
// tout le monde (avis-situation-sirene.insee.fr, data.inpi.fr) ou hébergent
// des pages personnelles (monsite.free.fr).
const RACINES_SEULES = ['free.fr', 'insee.fr', 'inpi.fr']
// Plateformes présentes sous plusieurs extensions (blogspot.fr, webnode.fr…).
// google.* : liens Maps ou Sites saisis comme site web ; le site de Google
// France lui-même en pâtit, c'est le prix d'une règle simple.
const NOMS_PLATEFORMES = new Set([
  'wixsite', 'jimdo', 'jimdofree', 'jimdosite', 'webnode', 'facebook', 'instagram', 'linkedin',
  'blogspot', 'over-blog', 'e-monsite', 'site123', 'weebly', 'pagesjaunes', 'tripadvisor', 'yelp',
  'cylex', 'infobel', 'thefork', 'lafourchette', 'treatwell', 'societeinfo', 'google',
  'sitew', 'webador', 'wifeo', 'eklablog',
])

export function estPlateforme(hote) {
  let nom = String(hote || '').trim().toLowerCase()
  if (!nom) return false
  if (nom.includes('/')) {
    try {
      nom = new URL(nom.includes('://') ? nom : `https://${nom}`).hostname
    } catch {
      return false
    }
  }
  nom = nom.replace(/\.$/, '').replace(/^www\./, '')
  if (SUFFIXES_PLATEFORMES.some((suffixe) => nom === suffixe || nom.endsWith(`.${suffixe}`))) return true
  if (RACINES_SEULES.some((racine) => nom.endsWith(`.${racine}`))) return true
  const labels = nom.split('.')
  return labels.length >= 2 && NOMS_PLATEFORMES.has(labels[labels.length - 2])
}

// Une réponse « nxdomain » sur le domaine dit qu'aucun nom n'existe dessous
// (RFC 8020) : inutile alors de demander l'AAAA ou www. C'est le cas de la
// plupart des candidats.
async function resout(domaine, resolveur) {
  const statut = async (type, nom) => {
    try {
      return (await resolveur[type](nom))?.statut || 'erreur'
    } catch {
      return 'erreur'
    }
  }
  const a = await statut('a', domaine)
  if (a === 'ok') return true
  if (/^nx/i.test(a)) return false
  if ((await statut('aaaa', domaine)) === 'ok') return true
  return (await statut('a', `www.${domaine}`)) === 'ok'
}

/**
 * Garde les candidats dont le domaine (ou son www.) répond en A ou AAAA, dans
 * l'ordre reçu. Le résolveur est injecté : { a(d), aaaa(d), mx(d) } →
 * Promise<{ statut, valeurs }>.
 */
export async function filtrerParDns(candidats, resolveur, { concurrence = 10 } = {}) {
  const liste = Array.isArray(candidats) ? candidats : []
  if (typeof resolveur?.a !== 'function' || typeof resolveur?.aaaa !== 'function') {
    throw new TypeError('Résolveur DNS absent.')
  }
  const garde = new Array(liste.length).fill(false)
  let suivant = 0
  const ouvrier = async () => {
    while (suivant < liste.length) {
      const index = suivant
      suivant += 1
      const candidat = liste[index]
      const domaine = typeof candidat === 'string' ? candidat : candidat?.domaine
      garde[index] = Boolean(domaine) && await resout(String(domaine).toLowerCase(), resolveur)
    }
  }
  const largeur = Math.max(1, Math.min(Number(concurrence) || 1, liste.length))
  await Promise.all(Array.from({ length: largeur }, ouvrier))
  return liste.filter((_, index) => garde[index])
}
