// Recherche gratuite du site officiel, version 2 : trouver le site de
// l'entreprise, prouver qu'il est le sien, puis relever les adresses qu'elle
// y publie.
//
// La v1 (site-officiel.mjs) reste la base de mesure et n'est pas touchée :
// elle ne partait que du nom légal, lisait huit pages sans robots.txt et
// n'acceptait que le SIREN pour preuve. Celle-ci part aussi des pistes
// ouvertes (Wikidata, carte OpenStreetMap) et des enseignes, lit tout par le
// lecteur poli (robots.txt, budget, échéance) et admet les preuves plus
// faibles de preuve-site.mjs. Rien n'est deviné : une adresse n'est retenue
// que si elle est écrite sur le site prouvé et que son domaine reçoit du
// courrier. Une piste de la carte n'est qu'une piste : son site doit être
// prouvé comme les autres.
//
// La preuve vaut pour un hôte, pas pour tout son domaine enregistrable : la
// page d'un franchisé sur « lyon.reseau.fr » ne prouve rien du site du
// franchiseur « www.reseau.fr », ni un client « dupont.hebergeur.com » de ceux
// des autres clients. Seul un site à la racine de son domaine s'étend à ses
// sous-domaines de recrutement.
//
// Le temps de calcul est compté (fonction Edge, environ 2 s de CPU) : chaque
// page n'est nettoyée qu'une fois, ses adresses ne sont relevées qu'une fois
// le site prouvé, et la preuve complète ne se juge qu'à quelques étapes.
import { texteReconnaissable } from './adresses-publiees.mjs'
import { ficheParSiren } from './company-search.mjs'
import { chezUnHebergeur, domaineEnregistrable, fournisseurMessagerie } from './dns.mjs'
import { domainesCandidatsV2, estPlateforme, filtrerParDns } from './domaines-candidats.mjs'
import { adressesDeLaPage, choisirAdresse, jugerBoite } from './extraction-adresses.mjs'
import { creerLecteur, nettoyerHtml } from './lecture-web.mjs'
import { detecterPortail, estUnPortail } from './portails.mjs'
import { motsDistinctifs, preuveDuSite, siteSansProprietaire } from './preuve-site.mjs'
import { porteLeSiren } from './site-officiel.mjs'
import { declarationsWikidata, memoireWikidataPour, origineDuSite, pistesOsm, siteWikidata, titulaireAfnic } from './sources-ouvertes.mjs'

// recrutement@ ou mieux (cf. rangDuContact) : lire plus loin ne trouverait
// qu'une adresse moins bonne.
const RANG_SUFFISANT = 4
const PARENTS_MAX = 2
const LIENS_PAR_GROUPE = Object.freeze({ legal: 2, contact: 2, recrutement: 2, autre: 1 })
// Chemins usuels, essayés seulement quand l'accueil ne mène à aucune page du
// groupe ; un groupe s'arrête à la première qui répond.
const CHEMINS = Object.freeze({
  legal: ['/mentions-legales', '/mentions-legales/', '/legal'],
  contact: ['/contact', '/nous-contacter', '/contactez-nous'],
  recrutement: ['/recrutement', '/carrieres', '/emploi'],
})
const SITEMAPS_MAX = 2
const URLS_SITEMAP_MAX = 4
const REBONDS_MAX = 3
const SOUS_DOMAINES = Object.freeze(['recrutement', 'carrieres', 'jobs', 'emploi'])
// Sous-domaines qui font partie du site d'un domaine prouvé à sa racine,
// qu'on les atteigne par un lien ou par le sondage ci-dessus.
const PREFIXES_RECRUTEMENT = new Set([
  'recrutement', 'recrutements', 'carrieres', 'carriere', 'careers', 'career', 'jobs', 'job', 'emploi', 'emplois',
  'talents', 'rejoindre',
])
const SOUS_DOMAINES_LUS_MAX = 2
// Garde de calcul seulement : 5 000 liens s'examinent en une dizaine de
// millisecondes. Au-delà (méga-menu), le pied de page, où sont les mentions
// légales et le recrutement, est relu à part.
const LIENS_EXAMINES_MAX = 5000
const QUEUE_DU_DOCUMENT = 60_000
const LIENS_RETENUS_PAR_GROUPE = 50
const LOCS_MAX = 5000
// Candidats dont on résout le DNS d'avance, pendant qu'on lit le précédent :
// le parallélisme de filtrerParDns sans payer les 36 noms quand le premier est
// le bon.
const FENETRE_DNS = 10
// Les sources répondent d'ordinaire en une seconde, mais peuvent traîner : on
// ne les attend pas plus longtemps avant les noms devinés, et leurs pistes
// passent devant ceux qui restent dès qu'elles arrivent. Les deux attentes
// courent ensemble.
const ATTENTE_WIKIDATA_MS = 2000
const ATTENTE_OSM_MS = 4000
// Tant que le site n'est pas prouvé, on n'y use pas tout le budget : les
// domaines suivants en ont besoin.
const PAGES_AVANT_PREUVE = 8
// Le registre de l'AFNIC répond en moins d'une seconde : au-delà, il ne
// répondra pas, et chaque seconde manque aux domaines suivants.
const DELAIS = Object.freeze({ fiche: 8000, wikidata: 6000, osm: 12000, rdap: 3000 })
// Pistes données par une recherche web (recherche-web.mjs), déjà dédoublonnées
// par domaine : dix au plus, comme ce que rend la recherche.
const PISTES_RECHERCHE_MAX = 10

// Groupes de pages utiles, lus sur le chemin décodé, sans accents.
// L'ordre compte : « /candidature-contact » est une page de recrutement.
const GROUPES = [
  ['legal', /mention|legal|juridique|cgv|cgu|conditions|confidentialite|donnees-personnelles|privacy|imprint|impressum/],
  ['recrutement', /recrut|carriere|career|(?:^|[^a-z])jobs?(?![a-z])|emploi|rejoindre|rejoignez|postuler|candidature|(?:^|[^a-z])stages?(?![a-z])|alternance/],
  ['contact', /contact|coordonnees/],
  ['autre', /a-propos|apropos|about|qui-sommes|equipe/],
]
const FICHIERS = /\.(?:pdf|jpe?g|png|gif|svg|webp|avif|ico|zip|rar|7z|docx?|xlsx?|pptx?|odt|ods|mp[34]|webm|mov|css|js|mjs|json|xml|txt|woff2?|ttf)$/
const HREF = /href\s*=\s*["']([^"'#<>]+)["']/gi

// Pages de parking : marques des régies dans le source, formules de vente ou
// d'attente dans le texte. Seulement sur une page courte : un vrai site peut
// citer Sedo dans un article.
const PARKING_SOURCE = /sedoparking|\bsedo\.com|bodis\.com|parkingcrew|domainparking|parking-?page/i
const PARKING_TEXTE = /\bsedo\b|\bbodis\b|parkingcrew|this domain|domain (?:is )?for sale|buy this domain|(?:nom de )?domaine (?:est )?(?:a vendre|disponible a la vente)|achetez ce (?:nom de )?domaine|nom de domaine (?:a ete|vient d.etre) (?:reserve|enregistre)|votre (?:nom de )?domaine a bien ete (?:cree|enregistre)/
// « En construction » n'est un parking que sur une page qui n'a rien d'autre.
const CONSTRUCTION = /site en construction|en cours de construction|under construction|coming soon|bientot en ligne|site en maintenance/
const PAGE_COURTE = 2500
const PAGE_VIDE = 400
const COQUILLE_JS = 200

// Personne morale qui dirige l'entreprise : son SIREN peut prouver le site
// d'un groupe. Un commissaire aux comptes n'en est jamais une.
const QUALITE_PARENT = /\b(president|presidente|gerant|gerante|cogerant|cogerante|directeur general|directrice generale|dirigeant|dirigeante)\b/
const QUALITE_EXCLUE = /commissaire|comptes|suppleant|\bvice\b/

const SAUTEE = Object.freeze({ ok: false, cause: 'sautee' })

function sansAccents(texte) {
  return String(texte || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
}

function hoteDe(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase().replace(/\.$/, '')
  } catch {
    return null
  }
}

function sansWww(hote) {
  return hote ? String(hote).toLowerCase().replace(/\.$/, '').replace(/^www\./, '') : null
}

// L'hôte (ou le domaine d'une adresse) est-il `racine` ou l'un de ses sous-domaines ?
function sous(nom, racine) {
  return Boolean(nom && racine) && (nom === racine || nom.endsWith(`.${racine}`))
}

function cheminLisible(url) {
  let chemin = `${url.pathname}${url.search}`
  try {
    chemin = decodeURIComponent(chemin)
  } catch {
    // chemin mal encodé : lu tel quel
  }
  return sansAccents(chemin.toLowerCase())
}

function groupeDe(url) {
  const chemin = cheminLisible(url)
  const trouve = GROUPES.find(([, motif]) => motif.test(chemin))
  return trouve ? trouve[0] : null
}

// Les mentions légales d'abord : c'est là que la loi met le SIREN.
function rangLegal(url) {
  const chemin = cheminLisible(new URL(url))
  if (/mention/.test(chemin)) return 0
  if (/legal|juridique|imprint|impressum/.test(chemin)) return 1
  if (/cgv|cgu|conditions/.test(chemin)) return 2
  return 3
}

/** Liens internes (`dansLeSite(hôte)`) vers les pages utiles, par groupe. */
function liensUtiles(html, base, dansLeSite) {
  const groupes = { legal: [], recrutement: [], contact: [], autre: [] }
  const vus = new Set()
  const examiner = (texte) => {
    let examines = 0
    for (const m of texte.matchAll(HREF)) {
      examines += 1
      if (examines > LIENS_EXAMINES_MAX) return false
      let url
      try {
        url = new URL(m[1].trim().replace(/&amp;/gi, '&'), base)
      } catch {
        continue
      }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
      url.hash = ''
      if (vus.has(url.href)) continue
      vus.add(url.href)
      if (!dansLeSite(url.hostname) || FICHIERS.test(url.pathname.toLowerCase())) continue
      const groupe = groupeDe(url)
      if (groupe) groupes[groupe].push(url.href)
    }
    return true
  }
  const source = String(html || '')
  if (!examiner(source)) examiner(source.slice(-QUEUE_DU_DOCUMENT))
  groupes.legal.sort((a, b) => rangLegal(a) - rangLegal(b))
  for (const nom of Object.keys(groupes)) groupes[nom] = groupes[nom].slice(0, LIENS_RETENUS_PAR_GROUPE)
  return groupes
}

/** Adresses d'un plan de site : balises <loc>, ou une URL par ligne pour un plan en texte. */
function lirePlan(texte) {
  const brut = String(texte || '')
  const index = /<sitemapindex[\s>]/i.test(brut)
  const locs = []
  // Un seul « \s* » avant le groupe facultatif : deux, de part et d'autre,
  // revenaient en arrière en temps quadratique sur « <loc> » suivi de blancs.
  for (const m of brut.matchAll(/<loc>\s*(?:<!\[CDATA\[\s*)?([^<\]\s]+)/gi)) {
    locs.push(m[1].replace(/&amp;/gi, '&'))
    if (locs.length >= LOCS_MAX) break
  }
  if (!locs.length && !/^\s*</.test(brut)) {
    for (const ligne of brut.split(/\r?\n/)) {
      if (/^https?:\/\/\S+$/i.test(ligne.trim())) locs.push(ligne.trim())
      if (locs.length >= LOCS_MAX) break
    }
  }
  return { index, locs }
}

// Dans un index, les pages avant les produits, articles et images : c'est là
// que sont les mentions légales et le recrutement.
function ordonnerSousPlans(locs) {
  const note = (url) => (/page/i.test(url) ? 0 : /product|produit|post|article|blog|actu|news|image|video|categor|tag|author/i.test(url) ? 2 : 1)
  return locs.filter((url) => !/\.gz(?:$|[?#])/i.test(url)).sort((a, b) => note(a) - note(b))
}

function texteVisible(texte) {
  return sansAccents(String(texte || '').replace(/<[^<>]*>/g, ' ').replace(/&[a-z0-9#]+;/gi, ' ').replace(/\s+/g, ' ').trim())
}

function estParking(page, visible, aDesLiens) {
  if (visible.length > PAGE_COURTE) return false
  if (PARKING_SOURCE.test(page.html.slice(0, 50_000)) || PARKING_TEXTE.test(visible)) return true
  return visible.length < PAGE_VIDE && !aDesLiens && CONSTRUCTION.test(visible)
}

// Application montée par JavaScript : presque aucun texte sans les scripts,
// que notre robot n'exécute pas.
function estCoquille(page, visible = texteVisible(page.texte)) {
  return visible.length < COQUILLE_JS && /<script\b/i.test(page.html)
}

function qualiteDeParent(qualite) {
  const texte = sansAccents(String(qualite || '').toLowerCase())
  return QUALITE_PARENT.test(texte) && !QUALITE_EXCLUE.test(texte)
}

function listeDe(valeur) {
  if (Array.isArray(valeur)) return valeur
  return valeur ? [valeur] : []
}

// Mots qui rattachent une boîte de messagerie à l'entreprise : ceux de ses
// noms et du nom de famille de ses dirigeants.
function motsDeRattachement(entreprise, fiche) {
  const noms = [
    entreprise?.nom, fiche?.nom, ...listeDe(fiche?.sigle), ...listeDe(fiche?.nomCommercial), ...listeDe(fiche?.enseignes),
    ...listeDe(fiche?.dirigeants).filter((d) => d && !String(d.type || '').includes('morale') && !d.siren).map((d) => d.nom),
  ]
  return [...new Set(noms.flatMap((nom) => motsDistinctifs(String(nom || ''))))]
}

// Une boîte Gmail ou Orange n'est celle de l'entreprise que si quelque chose
// l'y rattache : un mot de son nom ou de celui d'un dirigeant dans la partie
// locale (« boulangerie.dupont@ »), ou le bloc de l'éditeur des mentions
// légales. Sinon c'est peut-être le photographe, le médiateur ou un
// partenaire cité sur la page.
function webmailRattachee(adresse, mots) {
  if (adresse.editeur) return true
  const email = String(adresse.email || '')
  const jetons = sansAccents(email.slice(0, email.lastIndexOf('@'))).split(/[^a-z]+/).filter(Boolean)
  const colle = jetons.join('')
  return mots.some((mot) => jetons.includes(mot) || (mot.length >= 5 && colle.includes(mot)))
}

// Le plus parlant des refus de lecture d'un accueil.
const FORCE_CAUSE = { waf: 0, robots: 1, budget: 2, echeance: 2 }
function causeDeLecture(cause) {
  return cause in FORCE_CAUSE ? cause : 'injoignable'
}

function borne(promesse, ms, repli) {
  let minuterie
  const limite = new Promise((resoudre) => {
    minuterie = setTimeout(() => resoudre(repli), Math.max(0, ms))
  })
  // Une promesse déjà tenue gagne même à échéance passée : un MX déjà résolu
  // reste utilisable.
  return Promise.race([Promise.resolve(promesse).then((valeur) => valeur, () => repli), limite])
    .finally(() => clearTimeout(minuterie))
}

// Mémoire DNS de la recherche : filtrerParDns, le lecteur et le contrôle MX
// posent souvent la même question, même si le résolveur reçu n'a pas de mémoire.
function memoriser(resolveur) {
  const memoire = new Map()
  const demander = (type) => (nom) => {
    const cle = `${type} ${String(nom || '').toLowerCase()}`
    if (!memoire.has(cle)) {
      memoire.set(cle, Promise.resolve()
        .then(() => resolveur[type](nom))
        .catch(() => ({ statut: 'echec', valeurs: [] })))
    }
    return memoire.get(cle)
  }
  return {
    a: demander('a'),
    aaaa: typeof resolveur.aaaa === 'function' ? demander('aaaa') : async () => ({ statut: 'vide', valeurs: [] }),
    mx: demander('mx'),
  }
}

/**
 * Cherche le site officiel de l'entreprise et l'adresse qu'elle y publie.
 *
 * entreprise : { siren, nom, ville, codePostal, adresse, tranche? }.
 * deps : { fetchImplementation, resolveur (creerResolveurDns), fiche?, sources,
 *   preuves, service, echeanceMs, requetesMax, pagesMax, pagesAvantPreuve,
 *   attenteOsmMs, attenteWikidataMs, maintenant, attendre, lecteur?, journal?,
 *   pistes?, pistesSeules?, domainesExclus?, memoireWikidata?, pistesOsm? }.
 *
 * `pistesOsm` : (siren) → { sites, emails, noms, nb, objets } lu dans
 * l'extrait local de la carte (osm-local.mjs), à la place de l'Overpass
 * public ; avec `preuves.osm_siret === true`, un objet qui porte le SIRET, le
 * nom et l'adresse d'un établissement du registre prouve son site.
 *
 * `preuves.wikidata === true` (jeton 'wikidata' d'ADRESSES_PREUVES) : le site
 * déclaré dans Wikidata pour ce SIREN prouve le site, même édité par une autre
 * société du groupe (preuve-site.mjs) ; une requête Wikidata au plus par SIREN
 * tant que `memoireWikidata` (par défaut, celle du réseau reçu) la garde.
 *
 * `pistes` : URL (ou { url }) trouvées par une recherche web, essayées avant
 * tout le reste, origine 'recherche'. Ce ne sont que des pistes : leur site
 * doit être prouvé comme les autres, et une plateforme n'en est jamais un.
 * `pistesSeules` : elles seules, ni carte ni noms devinés — pour le second
 * passage, quand le premier a déjà essayé tout cela en vain.
 *
 * Renvoie { site, domaine, hebergeur, preuve: { type, detail }, origineSite,
 * portail, email, sourceUrl, rang, horsDomaine, webmail, nature, observees,
 * mx, dirigeants, cause, trace }. `domaine` est l'hôte prouvé, sans « www. »
 * (« lyon.reseau.fr » pour un franchisé) : MX, déduction et vérification se
 * calculent sur lui. `hebergeur` dit qu'il est le sous-domaine d'un client chez
 * un hébergeur partagé. nature vaut 'publiee' (adresse à l'hôte prouvé),
 * 'publiee_groupe' (site prouvé par le parent, site du groupe déclaré dans
 * Wikidata pour ce SIREN, ou adresse au domaine parent de l'hôte : réseau,
 * franchiseur), 'publiee_webmail' (boîte de messagerie
 * rattachée à l'entreprise) ou null. Sans site prouvé : site, preuve et email
 * null, cause globale ('aucun_domaine', 'site_non_prouve', 'budget',
 * 'echeance', 'waf', 'robots'…). Ne lève jamais pour une panne réseau ;
 * seulement TypeError('siren_invalid') pour un SIREN mal formé. `journal`
 * reçoit des événements sans adresse ni nom de personne.
 */
export async function chercherSurLeSiteV2(entreprise, deps = {}) {
  const siren = String(entreprise?.siren ?? '').replace(/\s+/g, '')
  if (!/^\d{9}$/.test(siren)) throw new TypeError('siren_invalid')
  const {
    fetchImplementation = fetch,
    resolveur,
    sources = {},
    preuves = {},
    service = null,
    echeanceMs = 20000,
    requetesMax = 25,
    pagesMax = 12,
    pagesAvantPreuve = PAGES_AVANT_PREUVE,
    attenteOsmMs = ATTENTE_OSM_MS,
    attenteWikidataMs = ATTENTE_WIKIDATA_MS,
    maintenant = () => Date.now(),
    attendre,
    journal = null,
    pistesSeules = false,
    domainesExclus = [],
  } = deps
  if (!resolveur || typeof resolveur.a !== 'function' || typeof resolveur.mx !== 'function') {
    throw new TypeError('resolveur_absent')
  }
  // La carte ne donne que des pistes : inutile quand seules comptent celles de
  // la recherche. Wikidata et le registre restent des preuves.
  // `deps.pistesOsm` (siren → pistes, osm-local.mjs) : la carte lue dans un
  // extrait local (ADRESSES_OSM=oui), jamais l'Overpass public. Ses objets
  // restent lus au second passage : ils peuvent prouver le site (osm_siret).
  const osmLocal = typeof deps.pistesOsm === 'function'
  const avec = {
    wikidata: sources?.wikidata !== false,
    osm: (sources?.osm !== false || osmLocal) && !pistesSeules,
    rdap: sources?.rdap !== false,
  }
  const optionsPreuve = { ...preuves }
  // Jeton `wikidata` d'ADRESSES_PREUVES (décision du 09/10/2026) : la requête
  // rapporte aussi de quoi juger le lien (groupe, autres déclarants), et le
  // site déclaré vaut preuve même quand il est celui du groupe. Sans lui, la
  // requête d'avant, qui ne donne qu'une piste.
  const wikidataPreuve = preuves?.wikidata === true
  const fiche0 = { ...entreprise, siren }

  const debut = maintenant()
  const restant = () => echeanceMs - (maintenant() - debut)
  const delai = (ms) => Math.max(1, Math.min(ms, restant()))
  const avantEcheance = (promesse, repli) => borne(promesse, restant(), repli)
  const noter = (evenement) => {
    if (typeof journal !== 'function') return
    try {
      journal(evenement)
    } catch {
      // un journal en panne n'arrête pas la recherche
    }
  }

  let requetesSources = 0
  const fetchCompte = (url, init) => {
    requetesSources += 1
    return fetchImplementation(url, init)
  }
  const dns = memoriser(resolveur)
  const lecteur = deps.lecteur || creerLecteur({
    fetchImplementation,
    resolveur: dns,
    maintenant,
    attendre,
    echeanceMs,
    requetesMax,
    journaliser: noter,
    // Un domaine qui a demandé l'exclusion (page /robot) n'est ni résolu ni
    // lu : le lecteur le refuse avant toute requête.
    domainesExclus,
  })
  const requetesLecteur = () => {
    try {
      return Number(lecteur.stats?.().requetes) || 0
    } catch {
      return 0
    }
  }

  // ——— Sources, lancées ensemble ———
  // Une requête au plus par entreprise : la mémoire, par SIREN, est celle du
  // réseau reçu (ou `deps.memoireWikidata`), pas celle de ce passage — le
  // second passage, sur les pistes de la recherche web, la retrouve.
  const wikidataP = !avec.wikidata
    ? Promise.resolve(null)
    : wikidataPreuve
      ? declarationsWikidata(siren, {
        fetchImplementation: fetchCompte,
        timeoutMs: delai(DELAIS.wikidata),
        memoire: deps.memoireWikidata !== undefined ? deps.memoireWikidata : memoireWikidataPour(fetchImplementation),
      }).catch(() => null)
      : siteWikidata(siren, { fetchImplementation: fetchCompte, timeoutMs: delai(DELAIS.wikidata) }).catch(() => null)
  const osmP = osmLocal
    ? Promise.resolve().then(() => deps.pistesOsm(siren)).catch(() => null)
    : avec.osm
      ? pistesOsm(siren, { fetchImplementation: fetchCompte, timeoutMs: delai(DELAIS.osm) }).catch(() => null)
      : Promise.resolve(null)
  // Réponses gardées dès leur arrivée : la boucle les intègre sans les attendre.
  let wikidataResultat
  wikidataP.then((resultat) => {
    wikidataResultat = resultat ?? null
  })
  let osmResultat
  osmP.then((resultat) => {
    osmResultat = resultat ?? null
  })
  const ficheP = deps.fiche !== undefined
    ? Promise.resolve(deps.fiche)
    : ficheParSiren(siren, { fetchImplementation: fetchCompte, timeoutMs: delai(DELAIS.fiche), codePostal: entreprise?.codePostal })
      .catch(() => null)
  let ficheLue
  const lireFiche = async () => {
    if (ficheLue === undefined) ficheLue = (await avantEcheance(ficheP, null)) ?? null
    return ficheLue
  }
  const candidatsP = ficheP.then((fiche) => domainesCandidatsV2({
    nom: entreprise?.nom || fiche?.nom,
    sigle: fiche?.sigle,
    enseignes: fiche?.enseignes ?? [],
    nomCommercial: fiche?.nomCommercial,
    ville: entreprise?.ville || fiche?.etablissement?.commune || fiche?.siege?.commune,
    tranche: entreprise?.tranche ?? fiche?.tranche,
  })).catch(() => [])
  let motsEntreprise = null
  const lireMotsEntreprise = async () => {
    if (!motsEntreprise) motsEntreprise = motsDeRattachement(entreprise, await lireFiche())
    return motsEntreprise
  }
  // Ce qui juge une boîte lue (boites.mjs) : les noms de l'entreprise, ses
  // dirigeants (leur nom fait une boîte nominative) et le lieu de
  // l'établissement (la boîte d'une agence d'une autre région n'est pas la sienne).
  let contexteBoites = null
  const lireContexteBoites = async () => {
    if (!contexteBoites) {
      const fiche = await lireFiche()
      contexteBoites = {
        noms: [entreprise?.nom, fiche?.nom, ...listeDe(fiche?.sigle), ...listeDe(fiche?.nomCommercial), ...listeDe(fiche?.enseignes)].filter(Boolean),
        dirigeants: listeDe(fiche?.dirigeants),
        codePostal: entreprise?.codePostal || fiche?.etablissement?.codePostal || null,
        ville: entreprise?.ville || fiche?.etablissement?.commune || null,
      }
    }
    return contexteBoites
  }

  // Parents cherchés seulement quand une preuve faible peut en avoir besoin :
  // l'API des entreprises limite le débit, et le SIREN suffit le plus souvent.
  let parentsP = null
  let parentsRecus
  const lancerParents = () => {
    if (optionsPreuve.siren_parent === false) return Promise.resolve([])
    if (!parentsP) {
      parentsP = (async () => {
        const fiche = await lireFiche()
        const vus = new Set()
        const choisis = []
        for (const dirigeant of Array.isArray(fiche?.dirigeants) ? fiche.dirigeants : []) {
          const numero = String(dirigeant?.siren || '')
          if (dirigeant?.type !== 'morale' || !/^\d{9}$/.test(numero) || numero === siren || vus.has(numero)) continue
          if (!qualiteDeParent(dirigeant.qualite)) continue
          vus.add(numero)
          choisis.push(dirigeant)
          if (choisis.length >= PARENTS_MAX) break
        }
        // Le code NAF du parent écarte les fonds et restreint les holdings
        // (cf. preuve-site.mjs) ; inconnu, la preuve par le parent s'abstient.
        return Promise.all(choisis.map(async (dirigeant) => {
          const ficheParent = await avantEcheance(
            ficheParSiren(dirigeant.siren, { fetchImplementation: fetchCompte, timeoutMs: delai(DELAIS.fiche) }).catch(() => null),
            null,
          )
          return { siren: String(dirigeant.siren), nom: dirigeant.nom || ficheParent?.nom || null, qualite: dirigeant.qualite, naf: ficheParent?.naf ?? null }
        }))
      })().then((parents) => {
        parentsRecus = parents
        return parents
      }, () => {
        parentsRecus = []
        return []
      })
    }
    return parentsP
  }
  const lireParents = () => avantEcheance(lancerParents(), [])

  const titulaires = new Map()
  const titulairesRecus = new Map()
  const lancerTitulaire = (domaine) => {
    if (!avec.rdap || optionsPreuve.rdap_afnic === false || !/\.fr$/.test(domaine)) return Promise.resolve(null)
    if (!titulaires.has(domaine)) {
      titulaires.set(domaine, titulaireAfnic(domaine, { fetchImplementation: fetchCompte, timeoutMs: delai(DELAIS.rdap) })
        .catch(() => null)
        .then((titulaire) => {
          titulairesRecus.set(domaine, titulaire)
          return titulaire
        }))
    }
    return titulaires.get(domaine)
  }
  const lireTitulaire = (domaine) => avantEcheance(lancerTitulaire(domaine), null)

  // ——— Domaines à essayer, dans l'ordre ———
  const vus = new Set()
  const pistes = []
  let sourcesAttendues = false
  let wikidataIntegre = false
  let osmIntegre = false
  let listeDns = null
  let indexDns = 0

  function ajouterPiste(valeur, origine, { enTete = false, file = pistes } = {}) {
    const site = origineDuSite(valeur)
    const hote = site && hoteDe(site)
    const domaine = hote && domaineEnregistrable(hote)
    if (!domaine || estPlateforme(hote) || vus.has(domaine) || file.some((piste) => piste.domaine === domaine)) return
    // Une piste qui désigne un sous-domaine (« lyon.reseau.fr ») ne vaut que
    // pour lui : la racine de son domaine est peut-être à un autre, le franchiseur.
    const accueils = sansWww(hote) === domaine
      ? [...new Set([`${site}/`, `https://www.${domaine}/`, `https://${domaine}/`])]
      : [`${site}/`]
    const piste = { domaine, origine, accueils }
    if (enTete) file.unshift(piste)
    else file.push(piste)
  }

  // File à part : Wikidata, mis en tête de l'autre, ne doit pas leur passer devant.
  const pistesRecherche = []
  for (const piste of (Array.isArray(deps.pistes) ? deps.pistes : []).slice(0, PISTES_RECHERCHE_MAX)) {
    ajouterPiste(typeof piste === 'string' ? piste : piste?.url, 'recherche', { file: pistesRecherche })
  }

  // Wikidata passe devant la carte, même arrivée après elle.
  function integrerSources() {
    if (!wikidataIntegre && wikidataResultat !== undefined) {
      wikidataIntegre = true
      // Le premier site déclaré en tête ; un annuaire, une place de marché ou
      // une messagerie déclarés ne sont pas lus quand Wikidata prouve.
      const declares = (Array.isArray(wikidataResultat?.sites) ? wikidataResultat.sites.map((s) => s?.url) : [wikidataResultat?.url])
        .filter((url) => url && !(wikidataPreuve && siteSansProprietaire(url)))
      for (const url of declares.reverse()) ajouterPiste(url, 'wikidata', { enTete: true })
    }
    if (!osmIntegre && osmResultat !== undefined) {
      osmIntegre = true
      // Lue pour la preuve seule au second passage : pas de pistes alors.
      if (avec.osm) for (const site of Array.isArray(osmResultat?.sites) ? osmResultat.sites : []) ajouterPiste(site, 'osm')
    }
  }

  // Les deux sources sont attendues ensemble, chacune bornée. Une piste
  // Wikidata passe de toute façon en premier : la carte n'est alors plus
  // attendue, ses pistes s'ajoutent à leur arrivée.
  async function attendreSources() {
    sourcesAttendues = true
    const finCarte = maintenant() + Math.min(restant(), attenteOsmMs)
    await borne(wikidataP, Math.min(restant(), attenteWikidataMs), null)
    integrerSources()
    if (!pistes.length) await borne(osmP, finCarte - maintenant(), null)
  }

  async function prochainDomaine() {
    // Les pistes de la recherche web d'abord, sans attendre les sources : on
    // ne les a payées que parce que tout le reste avait échoué.
    while (pistesRecherche.length) {
      const piste = pistesRecherche.shift()
      if (vus.has(piste.domaine)) continue
      vus.add(piste.domaine)
      return piste
    }
    if (pistesSeules) return null
    if (!sourcesAttendues) await attendreSources()
    integrerSources()
    for (;;) {
      const piste = pistes.shift()
      if (piste) {
        if (vus.has(piste.domaine)) continue
        vus.add(piste.domaine)
        return piste
      }
      if (restant() <= 0) return null
      if (listeDns === null) listeDns = await avantEcheance(candidatsP, [])
      if (indexDns >= listeDns.length) {
        if (osmIntegre && wikidataIntegre) return null
        // Plus aucun nom à essayer : les sources sont la dernière chance.
        await Promise.all([avantEcheance(osmP, null), avantEcheance(wikidataP, null)])
        integrerSources()
        if (!pistes.length) return null
        continue
      }
      const candidat = listeDns[indexDns]
      indexDns += 1
      const domaine = domaineEnregistrable(candidat.domaine)
      if (!domaine || vus.has(domaine) || estPlateforme(candidat.domaine)) continue
      for (const suivant of listeDns.slice(indexDns, indexDns + FENETRE_DNS)) filtrerParDns([suivant], dns).catch(() => [])
      const garde = await avantEcheance(filtrerParDns([candidat], dns), [])
      integrerSources()
      if (pistes.length) {
        // Une source a répondu pendant ce temps : ses pistes d'abord, ce nom ensuite.
        indexDns -= 1
        continue
      }
      if (!garde.length) continue
      vus.add(domaine)
      return { domaine, origine: candidat.origine, accueils: [`https://www.${candidat.domaine}/`, `https://${candidat.domaine}/`] }
    }
  }

  // Un hôte qui n'a pas répondu ne répondra pas mieux sous un autre nom qui
  // mène aux mêmes adresses IP (www. et le domaine nu, le plus souvent).
  async function memesAdresses(a, b) {
    const [x, y] = await Promise.all([avantEcheance(dns.a(a), null), avantEcheance(dns.a(b), null)])
    if (x?.statut !== 'ok' || y?.statut !== 'ok') return false
    const ips = (reponse) => [...new Set(reponse.valeurs.map(String))].sort().join(' ')
    return ips(x) === ips(y)
  }

  // ——— Exploration d'un domaine ———
  let pagesLues = 0

  async function explorer(candidat) {
    const essai = {
      domaine: null,
      // Hôte prouvé, sans « www. », et les hôtes qui font partie du même site.
      hote: null,
      hotes: new Set(),
      apex: false,
      hebergeur: false,
      origineSite: null,
      accueil: null,
      pages: [],
      liens: { legal: [], recrutement: [], contact: [], autre: [] },
      demandees: new Set(),
      lues: new Set(),
      tentatives: 0,
      groupes: new Map(),
      sitemap: null,
      sitemapUtilisees: 0,
      prouveRapide: false,
      preuve: null,
      jugement: null,
      jugementComplet: false,
      pagesJugees: -1,
      veto: false,
      choix: null,
      sansMx: false,
      webmailRefusee: null,
      boiteRefusee: null,
      contexteBoites: null,
      suffisant: false,
      portail: null,
      coquilleJs: false,
      refus: { waf: false, robots: false },
      arret: null,
      arretDomaine: null,
    }
    const estProuve = () => essai.prouveRapide || Boolean(essai.preuve)
    const plafond = () => (estProuve() ? pagesMax : Math.min(pagesMax, pagesAvantPreuve))
    const peutLire = () => {
      if (!essai.arret && restant() <= 0) essai.arret = 'echeance'
      return !essai.arret && !essai.arretDomaine && !essai.suffisant && essai.tentatives < plafond()
    }

    // Frontière du site : l'hôte prouvé et ses alias. Un site à la racine de
    // son domaine (hors hébergeur partagé) y ajoute ses sous-domaines de
    // recrutement ; un hôte délégué (franchisé, client) reste seul.
    function dansLeSite(hostname) {
      const nom = sansWww(hostname)
      if (!nom || !essai.hote) return false
      if (essai.hotes.has(nom)) return true
      if (!essai.apex || essai.hebergeur || !nom.endsWith(`.${essai.hote}`)) return false
      return PREFIXES_RECRUTEMENT.has(nom.slice(0, -essai.hote.length - 1))
    }

    // 'site' : au domaine de l'hôte prouvé ; 'groupe' : au domaine parent de
    // l'hôte, dans le même domaine enregistrable (le réseau d'un franchisé) ;
    // 'webmail' ; null pour toute autre adresse, d'un autre client ou d'une
    // autre entreprise.
    function niveauDe(adresse) {
      const email = String(adresse?.email || '').toLowerCase()
      const domaine = email.slice(email.lastIndexOf('@') + 1)
      if (!domaine) return null
      if (adresse.webmail) return 'webmail'
      if ([...essai.hotes].some((hote) => sous(domaine, hote))) return 'site'
      if (!essai.apex && essai.hote.endsWith(`.${domaine}`) && domaineEnregistrable(domaine) === essai.domaine) return 'groupe'
      return null
    }

    async function lire(url, types = ['html']) {
      if (!peutLire() || essai.demandees.has(url) || essai.lues.has(url)) return SAUTEE
      essai.demandees.add(url)
      essai.tentatives += 1
      let lue
      try {
        lue = await lecteur.lire(url, { types })
      } catch {
        lue = { ok: false, cause: 'reseau' }
      }
      if (!lue?.ok) {
        const cause = lue?.cause || 'reseau'
        if (cause === 'waf' || cause === 'robots') essai.refus[cause] = true
        if (cause === 'echeance' || restant() <= 0) essai.arret = 'echeance'
        // Budget de la recherche épuisé, ou seulement celui de cet hôte.
        else if (cause === 'budget') {
          if (requetesLecteur() >= requetesMax) essai.arret = 'budget'
          else essai.arretDomaine = 'budget'
        }
        return { ok: false, cause }
      }
      // Une redirection vers une page déjà lue (souvent l'accueil) n'apprend rien.
      if (essai.lues.has(lue.url)) return { ok: false, cause: 'deja_lue' }
      essai.lues.add(lue.url)
      return lue
    }

    function ajouterPage(lue, groupe = null) {
      const hote = hoteDe(lue.url)
      if (!hote || !dansLeSite(hote)) {
        // Hors du site : seul un portail de recrutement nous y intéresse.
        if (!essai.portail && estUnPortail(lue.url, essai.hote)) essai.portail = lue.url
        return null
      }
      const html = String(lue.texte || '')
      // Blancs réduits d'abord : sur une longue suite d'espaces, les motifs
      // « \s*[(]\s* » de texteReconnaissable reviennent en arrière en temps
      // quadratique (6 s de calcul pour 60 000 sauts de ligne). Aucun usage du
      // texte n'a besoin des sauts de ligne du source.
      const page = { url: lue.url, html, texte: texteReconnaissable(nettoyerHtml(html).replace(/\s+/g, ' ')), groupe, adresses: null }
      essai.pages.push(page)
      pagesLues += 1
      // Même règle que la première de preuveDuSite, sans relire les autres pages.
      if (!essai.prouveRapide && porteLeSiren(page.texte, siren)) essai.prouveRapide = true
      return page
    }

    // Une adresse par niveau, dans l'ordre : au site, au groupe, puis une
    // boîte de messagerie. Chacune doit recevoir du courrier.
    async function choisirJoignable(niveaux, contexte) {
      let sansMx = false
      for (const { niveau, candidats } of niveaux) {
        let restants = candidats
        for (let tour = 0; tour < 50; tour += 1) {
          const choix = choisirAdresse(restants, { service, contexte })
          if (!choix) break
          const domaine = choix.email.slice(choix.email.lastIndexOf('@') + 1)
          const mx = await avantEcheance(dns.mx(domaine), null)
          if (mx?.statut === 'ok') return { choix: { ...choix, niveau }, sansMx }
          sansMx = true
          restants = restants.filter((candidat) => String(candidat?.email || '').toLowerCase() !== choix.email)
        }
      }
      return { choix: null, sansMx }
    }

    async function evaluerAdresses() {
      for (const page of essai.pages) {
        if (!page.adresses) page.adresses = adressesDeLaPage(page.html, { url: page.url, domaineSite: essai.hote })
      }
      const mots = await lireMotsEntreprise()
      // Le même objet d'une page à l'autre : le jugement des boîtes y est
      // gardé (jugerBoite).
      if (!essai.contexteBoites) essai.contexteBoites = { ...(await lireContexteBoites()), domaineSite: essai.hote }
      const contexte = essai.contexteBoites
      const typePreuve = essai.preuve?.type || (essai.prouveRapide ? 'siren' : null)
      // Site du groupe : prouvé par le parent, ou déclaré dans Wikidata pour
      // notre SIREN alors qu'il est édité par une autre société.
      const siteDuGroupe = typePreuve === 'siren_parent' || essai.preuve?.detail?.groupe === true
      const niveaux = { site: [], groupe: [], webmail: [] }
      let webmailRefusee = null
      for (const adresse of essai.pages.flatMap((page) => page.adresses)) {
        const niveau = niveauDe(adresse)
        if (niveau === 'site') niveaux.site.push({ ...adresse, horsDomaine: false })
        // Au domaine du réseau : jamais un crédit (l'hébergeur qui signe) ni
        // une chaîne de script.
        else if (niveau === 'groupe' && !adresse.credit && !adresse.dansUnScript) niveaux.groupe.push({ ...adresse, horsDomaine: false })
        else if (niveau === 'webmail') {
          // Seules comptent les boîtes que choisirAdresse aurait prises, lieu
          // de l'établissement mis à part (la cause dit d'abord le groupe).
          const recevable = Boolean(choisirAdresse([adresse], { service }))
          // Sur le site d'un groupe, rien ne relie une boîte personnelle à la
          // filiale : celle de l'agence de Marseille partirait pour Lyon.
          if (siteDuGroupe) webmailRefusee = recevable ? 'webmail_groupe' : webmailRefusee
          else if (webmailRattachee(adresse, mots)) niveaux.webmail.push(adresse)
          else if (recevable) webmailRefusee ||= 'webmail_non_rattachee'
        }
      }
      // Boîtes écartées pour ce qu'elles sont (boites.mjs) : la cause le dit
      // quand rien d'autre n'est retenu, sans l'adresse.
      let boiteRefusee = null
      for (const adresse of essai.pages.flatMap((page) => page.adresses)) {
        if (!niveauDe(adresse)) continue
        const jugee = jugerBoite(adresse.email, adresse.url, contexte)
        if (!jugee.ok && (!boiteRefusee || jugee.motif === 'nominative')) boiteRefusee = `boite_${jugee.motif}`
      }
      const { choix, sansMx } = await choisirJoignable([
        { niveau: 'site', candidats: niveaux.site },
        { niveau: 'groupe', candidats: niveaux.groupe },
        { niveau: 'webmail', candidats: niveaux.webmail },
      ], contexte)
      essai.choix = choix
      essai.sansMx = sansMx
      essai.webmailRefusee = webmailRefusee
      essai.boiteRefusee = boiteRefusee
      // Une adresse du groupe (domaine parent, ou boîte du groupe entier) ou
      // une boîte de messagerie n'arrête pas la lecture : une adresse au site
      // peut suivre.
      essai.suffisant = Boolean(choix && choix.niveau === 'site' && !choix.groupe && choix.rang <= RANG_SUFFISANT)
    }

    async function apresPage(page) {
      if (essai.coquilleJs && page !== essai.accueil) {
        // Deux coquilles de suite : les autres pages du site le seront aussi.
        if (!estProuve() && estCoquille(page)) {
          essai.arretDomaine = 'site_js'
          return
        }
        essai.coquilleJs = false
      }
      if (estProuve()) await evaluerAdresses()
    }

    // Le site déclaré dans Wikidata ne prouve que l'hôte déclaré ou ses
    // sous-domaines.
    function wikidataDuSite() {
      if (!wikidataResultat) return null
      const declares = Array.isArray(wikidataResultat.sites) ? wikidataResultat.sites : [wikidataResultat]
      const retenu = declares.find((declaration) => {
        const declare = declaration?.url ? sansWww(hoteDe(declaration.url)) : null
        return declare && [...essai.hotes].some((hote) => sous(hote, declare))
      })
      return retenu ? { ...wikidataResultat, url: retenu.url, qid: retenu.qid ?? wikidataResultat.qid } : null
    }

    // Les objets de la carte locale dont le site est cet hôte ou l'un de ses
    // parents : eux seuls peuvent le prouver (osm_siret, preuve-site.mjs).
    function osmDuSite() {
      if (!osmLocal || !osmResultat) return null
      const objets = (Array.isArray(osmResultat.objets) ? osmResultat.objets : []).filter((objet) => {
        const declare = objet?.site ? sansWww(hoteDe(objet.site)) : null
        return declare && [...essai.hotes].some((hote) => sous(hote, declare))
      })
      return objets.length ? { objets } : null
    }

    // `attendre` faux : jugée avec les preuves faibles déjà reçues, sans les
    // attendre ; la lecture des pages suivantes recouvre leur attente.
    async function jugerPreuve({ attendre: attendrePreuves = true } = {}) {
      const complet = attendrePreuves || essai.prouveRapide
      if (essai.pagesJugees === essai.pages.length && essai.jugement && (essai.jugementComplet || !complet)) return essai.jugement
      let fiche
      let parents = []
      let titulaire = null
      if (essai.prouveRapide) fiche = await lireFiche()
      else if (attendrePreuves) {
        ;[fiche, parents, titulaire] = await Promise.all([
          lireFiche(),
          lireParents(),
          lireTitulaire(essai.domaine),
          avec.wikidata ? avantEcheance(wikidataP, null) : null,
          osmLocal ? avantEcheance(osmP, null) : null,
        ])
      } else {
        fiche = await lireFiche()
        parents = parentsRecus ?? []
        titulaire = titulairesRecus.get(essai.domaine) ?? null
      }
      const jugement = preuveDuSite({
        pages: essai.pages,
        entreprise: fiche0,
        fiche,
        parents,
        titulaire,
        wikidata: wikidataDuSite(),
        osm: osmDuSite(),
        domaine: essai.hote,
        options: optionsPreuve,
      })
      essai.pagesJugees = essai.pages.length
      essai.jugement = jugement
      essai.jugementComplet = complet
      essai.veto = !jugement.type && Boolean(jugement.veto)
      const etaitProuve = estProuve()
      essai.preuve = jugement.type ? { type: jugement.type, detail: jugement.detail } : null
      if (!jugement.type) essai.prouveRapide = false
      if (jugement.type && !etaitProuve) await evaluerAdresses()
      return jugement
    }

    async function lireListe(urls, { max = Infinity, jusquAuPremier = false, jusquAPreuve = false, groupe = null } = {}) {
      let tentees = 0
      let trouvee = false
      for (const url of urls) {
        if (tentees >= max || !peutLire()) break
        const lue = await lire(url)
        if (lue === SAUTEE) continue
        tentees += 1
        if (!lue.ok) continue
        const page = ajouterPage(lue, groupe)
        if (page) {
          trouvee = true
          await apresPage(page)
        }
        if (jusquAuPremier || (jusquAPreuve && estProuve())) break
      }
      return { trouvee, tentees }
    }

    // Liens de l'accueil, puis pages déclarées dans le plan du site s'il est
    // déjà lu, puis chemins usuels : une page déclarée vaut mieux qu'un chemin
    // deviné, qui use le plafond de pages pour trois 404.
    async function lireGroupe(nom, { usuels = true, max = LIENS_PAR_GROUPE[nom], jusquAPreuve = false } = {}) {
      if (essai.groupes.has(nom)) return essai.groupes.get(nom)
      essai.groupes.set(nom, false)
      let { trouvee } = await lireListe(essai.liens[nom] || [], { max, jusquAPreuve, groupe: nom })
      if (!trouvee && essai.sitemap?.length && essai.sitemapUtilisees < URLS_SITEMAP_MAX && peutLire()) {
        const declarees = essai.sitemap.filter((entree) => entree.groupe === nom).map((entree) => entree.url)
        const lues = await lireListe(declarees, {
          max: Math.min(max, URLS_SITEMAP_MAX - essai.sitemapUtilisees),
          jusquAPreuve,
          groupe: nom,
        })
        essai.sitemapUtilisees += lues.tentees
        trouvee = lues.trouvee
      }
      if (!trouvee && usuels && CHEMINS[nom] && peutLire()) {
        const usuels = CHEMINS[nom].map((chemin) => new URL(chemin, essai.origineSite).href)
        trouvee = (await lireListe(usuels, { jusquAuPremier: true, groupe: nom })).trouvee
      }
      essai.groupes.set(nom, trouvee)
      return trouvee
    }

    async function urlsDuSitemap() {
      if (essai.sitemap) return essai.sitemap
      essai.sitemap = []
      let declares = []
      try {
        declares = await avantEcheance(lecteur.sitemaps(essai.origineSite), [])
      } catch {
        declares = []
      }
      const file = ordonnerSousPlans(Array.isArray(declares) ? declares : [])
      const locs = []
      let lus = 0
      while (file.length && lus < SITEMAPS_MAX && peutLire()) {
        const lue = await lire(file.shift(), ['xml', 'texte'])
        if (lue === SAUTEE) continue
        lus += 1
        if (!lue.ok) continue
        const plan = lirePlan(lue.texte)
        if (plan.index) file.unshift(...ordonnerSousPlans(plan.locs))
        else locs.push(...plan.locs)
      }
      const vues = new Set()
      for (const loc of locs) {
        let url
        try {
          url = new URL(loc)
        } catch {
          continue
        }
        if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !dansLeSite(url.hostname)) continue
        url.hash = ''
        if (vues.has(url.href) || FICHIERS.test(url.pathname.toLowerCase())) continue
        vues.add(url.href)
        const groupe = groupeDe(url)
        if (groupe && groupe !== 'autre') essai.sitemap.push({ url: url.href, groupe })
      }
      return essai.sitemap
    }

    async function lireSitemap(ordre) {
      if (essai.sitemapUtilisees >= URLS_SITEMAP_MAX) return
      const urls = await urlsDuSitemap()
      const choisies = []
      for (const groupe of ordre) {
        const duGroupe = urls.filter((entree) => entree.groupe === groupe).map((entree) => entree.url)
        if (groupe === 'legal') duGroupe.sort((a, b) => rangLegal(a) - rangLegal(b))
        for (const url of duGroupe) if (!essai.demandees.has(url) && !essai.lues.has(url)) choisies.push(url)
      }
      const { tentees } = await lireListe(choisies, {
        max: URLS_SITEMAP_MAX - essai.sitemapUtilisees,
        jusquAPreuve: !estProuve(),
        groupe: 'sitemap',
      })
      essai.sitemapUtilisees += tentees
    }

    // Un seul saut depuis les pages de contact et de recrutement :
    // « Recrutement » mène souvent à « Candidature spontanée ».
    async function rebondir() {
      const liens = { recrutement: [], contact: [] }
      for (const page of essai.pages) {
        if (page.groupe !== 'contact' && page.groupe !== 'recrutement') continue
        const trouves = liensUtiles(page.html, page.url, dansLeSite)
        liens.recrutement.push(...trouves.recrutement)
        liens.contact.push(...trouves.contact)
      }
      const nouveaux = [...new Set([...liens.recrutement, ...liens.contact])]
        .filter((url) => !essai.demandees.has(url) && !essai.lues.has(url))
      await lireListe(nouveaux, { max: REBONDS_MAX, groupe: 'rebond' })
    }

    async function sousDomaines() {
      // Seulement pour un site à la racine de son domaine : sous un hôte
      // délégué ou chez un hébergeur partagé, « recrutement. » est à un autre,
      // et un DNS joker le fait toujours exister.
      if (!essai.apex || essai.hebergeur) return
      let lus = 0
      for (const prefixe of SOUS_DOMAINES) {
        if (lus >= SOUS_DOMAINES_LUS_MAX || !peutLire()) break
        const hote = `${prefixe}.${essai.hote}`
        if (essai.hotes.has(hote)) continue
        const reponse = await avantEcheance(dns.a(hote), null)
        if (reponse?.statut !== 'ok') continue
        lus += (await lireListe([`https://${hote}/`], { groupe: 'sous_domaine' })).tentees
      }
    }

    const rejet = (cause) => ({ prouve: false, cause, arret: essai.arret })
    function causeDuRejet() {
      if (essai.arret) return essai.arret
      if (essai.veto) return 'veto'
      if (essai.arretDomaine) return essai.arretDomaine
      if (essai.refus.waf) return 'waf'
      if (essai.refus.robots && essai.pages.length <= 1) return 'robots'
      return 'siren_absent'
    }

    // Accueil : l'hôte de la piste, puis www., puis le domaine nu. Après un
    // délai dépassé, un nom qui mène aux mêmes adresses IP n'est pas réessayé :
    // ce serait un second délai pour rien.
    let accueil = null
    let accueilDemande = null
    let causeAccueil = 'injoignable'
    let muet = null
    for (const url of candidat.accueils) {
      if (muet && await memesAdresses(muet, hoteDe(url))) continue
      const lue = await lire(url)
      if (lue.ok) {
        accueil = lue
        accueilDemande = url
        break
      }
      if (lue !== SAUTEE) {
        const cause = causeDeLecture(lue.cause)
        if ((FORCE_CAUSE[cause] ?? 9) < (FORCE_CAUSE[causeAccueil] ?? 9)) causeAccueil = cause
        if (lue.cause === 'timeout') muet = hoteDe(url)
      }
      if (essai.arret || essai.arretDomaine) break
    }
    if (!accueil) return rejet(essai.arret || essai.arretDomaine || causeAccueil)

    // Une redirection peut mener ailleurs : c'est le domaine final qui compte.
    const hote = hoteDe(accueil.url)
    const domaine = hote && domaineEnregistrable(hote)
    if (!domaine) return rejet('injoignable')
    if (estPlateforme(hote)) return rejet('plateforme')
    if (domaine !== candidat.domaine) {
      if (vus.has(domaine)) return rejet('doublon')
      vus.add(domaine)
    }
    // L'hôte demandé reste la frontière quand il redirige vers l'un de ses
    // sous-domaines (« dupont.fr » → « fr.dupont.fr ») ; ailleurs, c'est
    // l'hôte d'arrivée.
    const depart = sansWww(hoteDe(accueilDemande))
    const arrivee = sansWww(hote)
    essai.hote = sous(arrivee, depart) ? depart : arrivee
    essai.hotes = new Set([essai.hote, arrivee])
    essai.domaine = domaine
    essai.apex = essai.hote === domaine
    essai.hebergeur = chezUnHebergeur(domaine)
    essai.origineSite = new URL(accueil.url).origin
    const pageAccueil = ajouterPage(accueil, 'accueil')
    if (!pageAccueil) return rejet('injoignable')
    essai.accueil = pageAccueil
    essai.liens = liensUtiles(pageAccueil.html, pageAccueil.url, dansLeSite)
    const visible = texteVisible(pageAccueil.texte)
    if (estParking(pageAccueil, visible, Object.values(essai.liens).some((liste) => liste.length))) return rejet('parking')
    essai.coquilleJs = estCoquille(pageAccueil, visible)
    // L'accueil ne porte pas le SIREN : les preuves faibles sont demandées
    // dès maintenant, leur attente recouvre la lecture des mentions légales.
    if (!estProuve()) {
      lancerTitulaire(essai.domaine)
      lancerParents()
    }
    await apresPage(pageAccueil)

    // 1. La preuve, d'abord par les mentions légales ; l'accueil qui porte
    // déjà le SIREN n'en a pas besoin, elles viendront après le recrutement.
    const legalTrouve = estProuve() ? false : await lireGroupe('legal', { jusquAPreuve: true })
    if (!estProuve()) {
      await jugerPreuve({ attendre: false })
      // Wikidata pas encore arrivé : son lien peut lever ce veto. On
      // l'attend (borné) plutôt que d'écarter un domaine qui ne serait plus
      // jamais réessayé.
      if (essai.veto && wikidataPreuve && avec.wikidata && wikidataResultat === undefined) await jugerPreuve()
      if (essai.veto) return rejet('veto')
    }
    // 2. Pas encore prouvé : quelques pages de plus, dans la limite d'avant preuve.
    if (!estProuve()) {
      if (!legalTrouve) await lireSitemap(['legal', 'contact'])
      if (!estProuve()) await lireGroupe('contact')
      if (!legalTrouve && !estProuve()) await lireListe(essai.liens.autre, { max: LIENS_PAR_GROUPE.autre, jusquAPreuve: true, groupe: 'autre' })
      if (!estProuve()) await jugerPreuve()
      if (!estProuve()) return rejet(causeDuRejet())
    }
    noter({ evenement: 'site_prouve', domaine: essai.domaine, preuve: essai.preuve?.type || 'siren' })

    // 3. Site prouvé : les adresses, jusqu'à recrutement@ ou mieux. Le
    // recrutement d'abord : c'est là que l'arrêt anticipé a le plus de chances.
    await lireGroupe('recrutement')
    await lireGroupe('contact')
    // Les mentions légales donnent parfois l'adresse générale ; on ne devine
    // pas leur chemin pour si peu.
    await lireGroupe('legal', { max: 1, usuels: false })
    if (peutLire()) await rebondir()
    if (peutLire()) await lireSitemap(['recrutement', 'contact', 'legal'])
    if (peutLire()) await sousDomaines()
    if (peutLire() && !essai.choix) await lireListe(essai.liens.autre, { max: LIENS_PAR_GROUPE.autre, groupe: 'autre' })

    // Rejugée sur toutes les pages : une page lue après une preuve faible peut
    // citer le SIREN d'un autre propriétaire.
    const jugement = await jugerPreuve()
    if (!jugement.type) return rejet(causeDuRejet())
    await evaluerAdresses()
    if (!essai.portail) {
      for (const page of essai.pages) {
        // `detecterPortail` parcourt lui-même la page en temps linéaire, même
        // lorsqu'elle contient des milliers de fausses balises non fermées.
        const portail = detecterPortail(page.html, page.url, essai.hote)
        if (portail) {
          essai.portail = portail
          break
        }
      }
    }
    const observees = []
    const adressesVues = new Set()
    for (const page of essai.pages) {
      for (const adresse of page.adresses || []) {
        if (adressesVues.has(adresse.email)) continue
        adressesVues.add(adresse.email)
        observees.push({
          email: adresse.email,
          horsDomaine: niveauDe(adresse) !== 'site',
          webmail: adresse.webmail,
          contexte: adresse.contexte,
          source: adresse.source,
          url: adresse.url,
        })
      }
    }
    const mx = await avantEcheance(dns.mx(essai.hote), null)
    const joignable = mx?.statut === 'ok' ? true : mx?.statut === 'nxdomain' || mx?.statut === 'vide' ? false : null
    const { choix } = essai
    const resultat = {
      site: essai.origineSite,
      domaine: essai.hote,
      hebergeur: essai.hebergeur,
      preuve: { type: jugement.type, detail: jugement.detail },
      origineSite: candidat.origine,
      portail: essai.portail,
      email: choix?.email ?? null,
      sourceUrl: choix?.url ?? null,
      rang: choix?.rang ?? null,
      horsDomaine: Boolean(choix && choix.niveau !== 'site'),
      webmail: choix?.niveau === 'webmail',
      // Boîte du groupe entier (« global.hr@ », « rh.groupe@ ») : celle du
      // groupe, même lue sur le site de l'entreprise.
      nature: !choix ? null
        : choix.niveau === 'webmail' ? 'publiee_webmail'
          : choix.niveau === 'groupe' || choix.groupe === true || jugement.type === 'siren_parent' || jugement.detail?.groupe === true ? 'publiee_groupe'
            : 'publiee',
      observees,
      mx: { joignable, fournisseur: joignable === null ? null : fournisseurMessagerie(joignable ? mx.valeurs : []) },
      cause: choix ? null : essai.portail ? 'portail' : essai.sansMx ? 'sans_mx' : essai.arret || essai.webmailRefusee || essai.boiteRefusee || 'aucune_adresse',
    }
    return { prouve: true, arret: essai.arret, resultat }
  }

  // ——— Boucle des domaines ———
  const domainesEssayes = []
  const causes = {}
  let arret = null
  let trouve = null
  for (;;) {
    if (restant() <= 0) arret = 'echeance'
    // Un domaine demande au moins robots.txt et son accueil.
    else if (requetesLecteur() >= requetesMax - 1) arret = 'budget'
    if (arret) break
    const candidat = await prochainDomaine()
    if (!candidat) {
      if (restant() <= 0) arret = 'echeance'
      break
    }
    domainesEssayes.push(candidat.domaine)
    noter({ evenement: 'domaine', domaine: candidat.domaine, origine: candidat.origine })
    let resultat
    try {
      resultat = await explorer(candidat)
    } catch (erreur) {
      // Une page imprévue ne doit pas faire tomber tout le lot.
      noter({ evenement: 'erreur', domaine: candidat.domaine, detail: String(erreur?.name || 'Error') })
      resultat = { prouve: false, cause: 'erreur_interne', arret: null }
    }
    if (resultat.prouve) {
      trouve = resultat
      break
    }
    causes[candidat.domaine] = resultat.cause
    noter({ evenement: 'domaine_ecarte', domaine: candidat.domaine, cause: resultat.cause })
    if (resultat.arret) {
      arret = resultat.arret
      break
    }
  }

  const fiche = await lireFiche()
  const trace = {
    requetes: requetesSources + requetesLecteur(),
    dureeMs: maintenant() - debut,
    domainesEssayes,
    causes,
    pages: pagesLues,
  }
  const dirigeants = Array.isArray(fiche?.dirigeants) ? fiche.dirigeants : []
  if (trouve) {
    return { ...trouve.resultat, dirigeants, trace }
  }

  let cause = arret
  if (!cause) {
    const vues = new Set(Object.values(causes).filter((valeur) => valeur !== 'doublon'))
    const [seule] = vues
    if (!domainesEssayes.length) cause = 'aucun_domaine'
    else if (vues.size === 1 && seule !== 'siren_absent' && seule !== 'veto') cause = seule
    else cause = 'site_non_prouve'
  }
  noter({ evenement: 'arret', cause })
  return {
    site: null,
    domaine: null,
    hebergeur: false,
    preuve: null,
    origineSite: null,
    portail: null,
    email: null,
    sourceUrl: null,
    rang: null,
    horsDomaine: false,
    webmail: false,
    nature: null,
    observees: [],
    mx: null,
    dirigeants,
    cause,
    trace,
  }
}
