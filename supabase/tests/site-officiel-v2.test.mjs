import assert from 'node:assert/strict'
import test from 'node:test'
import { chronometreAsync, chronometreLineaireAsync, jusquAReussite } from './aide-duree.mjs'
import { chercherSurLeSiteV2 } from '../functions/_shared/site-officiel-v2.mjs'
import { creerLecteur } from '../functions/_shared/lecture-web.mjs'

// SIREN fictifs, valides selon Luhn (cf. preuve-site.test.mjs).
const SIREN = '999000003'
const PARENT = '812345676'
const AUTRE = '900111220'
const HTML = { 'content-type': 'text/html; charset=utf-8' }
const JSON_TYPE = { 'content-type': 'application/json' }
const XML = { 'content-type': 'application/xml' }
const SANS_SOURCES = Object.freeze({ wikidata: false, osm: false, rdap: false })

// Faux web, comme dans lecture-web.test.mjs : une chaîne est une page HTML
// 200, un objet { statut, corps, entetes } une réponse, une fonction la
// fabrique ; `autres(url, init)` répond aux adresses calculées (API). Chaque
// appel note l'heure de l'horloge factice, que `pas` fait avancer.
function toile(routes, { autres = () => null, temps = null, pas = 0 } = {}) {
  const appels = []
  const fetchImplementation = async (url, init = {}) => {
    const adresse = String(url)
    appels.push({ url: adresse, methode: init.method || 'GET', t: temps ? temps.maintenant() : 0 })
    if (temps && pas) temps.avancer(pas)
    const route = routes[adresse] ?? autres(adresse, init)
    if (typeof route === 'function') return route(init)
    if (typeof route === 'string') return new Response(route, { status: 200, headers: HTML })
    if (route) return new Response(route.corps ?? null, { status: route.statut ?? 200, headers: route.entetes ?? HTML })
    return new Response('introuvable', { status: 404, headers: HTML })
  }
  // Pages demandées, sans robots.txt ni API.
  const pages = () => appels.map((appel) => appel.url).filter((url) => !url.endsWith('/robots.txt') && !/api|wikidata|overpass|rdap/.test(url))
  return { fetchImplementation, appels, pages }
}

// Faux DNS : `domaines` et leur www. répondent, les autres n'existent pas ;
// `sansMx` n'accepte aucun courrier.
function annuaire(domaines, { hotes = [], sansMx = [] } = {}) {
  const connu = (hote) => domaines.includes(hote) || (hote.startsWith('www.') && domaines.includes(hote.slice(4))) || hotes.includes(hote)
  return {
    a: async (hote) => (connu(hote) ? { statut: 'ok', valeurs: ['93.184.216.34'] } : { statut: 'nxdomain', valeurs: [] }),
    aaaa: async () => ({ statut: 'vide', valeurs: [] }),
    mx: async (domaine) => (sansMx.includes(domaine)
      ? { statut: 'vide', valeurs: [] }
      : { statut: 'ok', valeurs: [{ exchange: `mx.${domaine}`, priority: 10 }] }),
  }
}

// Horloge factice : le temps n'avance que par `attendre` ou `avancer`.
function horloge() {
  let t = 0
  return {
    maintenant: () => t,
    attendre: async (ms) => {
      t += ms
    },
    avancer: (ms) => {
      t += ms
    },
  }
}

const entreprise = { siren: SIREN, nom: 'DUPONT ET FILS', ville: 'TOULON', codePostal: '83000', adresse: '5 RUE DU PORT 83000 TOULON' }
const fiche = (surcharge = {}) => ({
  siren: SIREN,
  nom: 'DUPONT ET FILS',
  sigle: null,
  nomCommercial: null,
  enseignes: [],
  dirigeants: [],
  siege: null,
  etablissement: null,
  naf: '10.71C',
  tranche: '03',
  ...surcharge,
})

function deps(web, resolveur, surcharge = {}) {
  const temps = surcharge.temps || horloge()
  return {
    fetchImplementation: web.fetchImplementation,
    resolveur,
    maintenant: temps.maintenant,
    attendre: temps.attendre,
    sources: SANS_SOURCES,
    fiche: fiche(),
    ...surcharge,
  }
}

const SITE = 'https://www.dupontetfils.fr'
const ACCUEIL = '<html><body><h1>Dupont et Fils</h1><p>Boulangerie à Toulon depuis 1950 : pains, viennoiseries et pâtisseries maison.</p></body></html>'
const MENTIONS = '<h1>Mentions légales</h1><p>Dupont et Fils SARL, RCS Toulon 999 000 003.</p>'

test('site prouvé par le SIREN des mentions légales, trouvées par le chemin usuel', async () => {
  const web = toile({
    [`${SITE}/`]: ACCUEIL,
    [`${SITE}/mentions-legales`]: MENTIONS,
    [`${SITE}/contact`]: '<h1>Contact</h1><p>Écrivez-nous : contact@dupontetfils.fr</p>',
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'])))
  assert.equal(r.site, SITE)
  assert.equal(r.domaine, 'dupontetfils.fr')
  assert.deepEqual(r.preuve, { type: 'siren', detail: { url: `${SITE}/mentions-legales` } })
  assert.equal(r.origineSite, 'raison_sociale')
  assert.equal(r.email, 'contact@dupontetfils.fr')
  assert.equal(r.sourceUrl, `${SITE}/contact`)
  assert.equal(r.rang, 5)
  assert.equal(r.nature, 'publiee')
  assert.equal(r.horsDomaine, false)
  assert.equal(r.webmail, false)
  assert.deepEqual(r.mx, { joignable: true, fournisseur: 'autre' })
  assert.equal(r.cause, null)
  assert.equal(r.portail, null)
  assert.deepEqual(r.trace.domainesEssayes, ['dupontetfils.fr'])
  assert.ok(r.trace.pages >= 3)
  assert.ok(r.trace.requetes >= r.trace.pages)
  // Le premier chemin usuel a répondu : les suivants du groupe ne sont pas demandés.
  assert.ok(!web.pages().includes(`${SITE}/mentions-legales/`))
  assert.ok(!web.pages().includes(`${SITE}/legal`))
})

test('l’enseigne est essayée avant le nom légal', async () => {
  const web = toile({
    'https://www.boulangeriesoleil.fr/': '<h1>Boulangerie Soleil</h1><footer>Dupont et Fils, RCS Toulon 999 000 003 — Candidatures : recrutement@boulangeriesoleil.fr</footer>',
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}`,
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['boulangeriesoleil.fr', 'dupontetfils.fr']), {
    fiche: fiche({ enseignes: ['Boulangerie Soleil'] }),
  }))
  assert.equal(r.domaine, 'boulangeriesoleil.fr')
  assert.equal(r.origineSite, 'enseigne')
  assert.equal(r.email, 'recrutement@boulangeriesoleil.fr')
  assert.equal(web.pages()[0], 'https://www.boulangeriesoleil.fr/')
  assert.ok(!web.pages().some((url) => url.includes('dupontetfils')))
})

test('piste Wikidata : le site déclaré est prouvé par le nom légal', async () => {
  const wikidata = { results: { bindings: [{ item: { value: 'http://www.wikidata.org/entity/Q42' }, site: { value: 'https://www.maison-lumiere-paris.fr/' } }] } }
  const web = toile({
    'https://www.maison-lumiere-paris.fr/': '<h1>Maison Lumière</h1><p>Luminaires dessinés à Paris.</p><p>Écrire : contact@maison-lumiere-paris.fr</p>',
  }, {
    autres: (url) => (url.startsWith('https://query.wikidata.org/sparql') ? { corps: JSON.stringify(wikidata), entetes: JSON_TYPE } : null),
  })
  const societe = { siren: SIREN, nom: 'MAISON LUMIERE', ville: 'PARIS', codePostal: '75011', adresse: '3 RUE OBERKAMPF 75011 PARIS' }
  const r = await chercherSurLeSiteV2(societe, deps(web, annuaire(['maison-lumiere-paris.fr']), {
    sources: { wikidata: true, osm: false, rdap: false },
    fiche: fiche({ nom: 'MAISON LUMIERE' }),
  }))
  assert.equal(r.domaine, 'maison-lumiere-paris.fr')
  assert.equal(r.origineSite, 'wikidata')
  assert.equal(r.preuve.type, 'wikidata')
  assert.equal(r.email, 'contact@maison-lumiere-paris.fr')
  assert.equal(r.nature, 'publiee')
  assert.equal(r.trace.domainesEssayes[0], 'maison-lumiere-paris.fr')
})

test('piste OpenStreetMap sans preuve : écartée, le domaine suivant est essayé', async () => {
  const carte = { elements: [{ type: 'node', tags: { 'ref:FR:SIRET': `${SIREN}00017`, website: 'https://www.carte-dupont.fr' } }] }
  const web = toile({
    'https://www.carte-dupont.fr/': '<h1>Bienvenue</h1><p>Une boulangerie comme les autres, ouverte du mardi au dimanche.</p><a href="/mentions-legales">Mentions</a>',
    'https://www.carte-dupont.fr/mentions-legales': '<h1>Mentions légales</h1><p>Site personnel.</p>',
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<p>recrutement@dupontetfils.fr</p>`,
  }, {
    autres: (url, init) => (url === 'https://overpass-api.de/api/interpreter' && init.method === 'POST' ? { corps: JSON.stringify(carte), entetes: JSON_TYPE } : null),
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['carte-dupont.fr', 'dupontetfils.fr']), {
    sources: { wikidata: false, osm: true, rdap: false },
  }))
  assert.deepEqual(r.trace.domainesEssayes, ['carte-dupont.fr', 'dupontetfils.fr'])
  assert.equal(r.trace.causes['carte-dupont.fr'], 'siren_absent')
  assert.equal(r.domaine, 'dupontetfils.fr')
  assert.equal(r.origineSite, 'raison_sociale')
  assert.equal(r.email, 'recrutement@dupontetfils.fr')
})

test('un site qui ne cite que le SIREN d’un autre est écarté par veto', async () => {
  const web = toile({
    [`${SITE}/`]: `${ACCUEIL}<a href="/mentions-legales">Mentions légales</a>`,
    [`${SITE}/mentions-legales`]: `<h1>Mentions légales</h1><p>Édité par Dupont Traiteur SAS, RCS Paris ${AUTRE}. contact@dupontetfils.fr</p>`,
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'])))
  assert.equal(r.site, null)
  assert.equal(r.email, null)
  assert.equal(r.trace.causes['dupontetfils.fr'], 'veto')
  assert.equal(r.cause, 'site_non_prouve')
  // Rejeté dès les mentions : pas de page de contact lue pour rien.
  assert.ok(!web.pages().includes(`${SITE}/contact`))
})

test('une page de parking est sautée', async () => {
  const web = toile({
    'https://www.boulangeriesoleil.fr/': '<html><head><title>boulangeriesoleil.fr</title></head><body><p>This domain is for sale!</p><a href="https://sedo.com/search/details/?domain=boulangeriesoleil.fr">Buy</a></body></html>',
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<p>recrutement@dupontetfils.fr</p>`,
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['boulangeriesoleil.fr', 'dupontetfils.fr']), {
    fiche: fiche({ enseignes: ['Boulangerie Soleil'] }),
  }))
  assert.equal(r.trace.causes['boulangeriesoleil.fr'], 'parking')
  assert.equal(r.domaine, 'dupontetfils.fr')
  assert.deepEqual(web.pages().filter((url) => url.includes('boulangeriesoleil')), ['https://www.boulangeriesoleil.fr/'])
})

test('un pare-feu (403) arrête la lecture du domaine, cause « waf »', async () => {
  const web = toile({
    [`${SITE}/`]: { statut: 403, corps: 'Forbidden' },
    'https://dupontetfils.fr/': { statut: 403, corps: 'Forbidden' },
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'])))
  assert.equal(r.site, null)
  assert.equal(r.cause, 'waf')
  assert.equal(r.trace.causes['dupontetfils.fr'], 'waf')
  // Rien de plus n'est demandé à l'origine qui nous a refusés.
  assert.deepEqual(web.appels.filter((appel) => appel.url.startsWith(SITE)).map((appel) => appel.url), [`${SITE}/robots.txt`, `${SITE}/`])
})

test('une boîte de messagerie sur la page de contact : « publiee_webmail »', async () => {
  const web = toile({
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<a href="/contact">Contact</a>`,
    [`${SITE}/contact`]: '<h1>Contact</h1><p>Écrivez-nous : boulangerie.dupont@orange.fr</p>',
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'])))
  assert.equal(r.email, 'boulangerie.dupont@orange.fr')
  assert.equal(r.webmail, true)
  assert.equal(r.horsDomaine, true)
  assert.equal(r.nature, 'publiee_webmail')
  assert.equal(r.sourceUrl, `${SITE}/contact`)
})

test('site du groupe prouvé par le SIREN du parent : « publiee_groupe »', async () => {
  const api = []
  const web = toile({
    'https://www.dupontlyon.fr/': '<h1>Groupe Dupont</h1><a href="/mentions-legales">Mentions légales</a><a href="/contact">Nous contacter</a>',
    'https://www.dupontlyon.fr/mentions-legales': '<h1>Mentions légales</h1><p>Ce site est édité par Dupont Groupe SAS, RCS Paris 812 345 676.</p>',
    'https://www.dupontlyon.fr/contact': '<h1>Nos agences</h1><p>Agence de Lyon : 12, av. Félix-Faure &ndash; 69003 Lyon</p><p>Candidatures : recrutement@dupontlyon.fr</p>',
  }, {
    autres: (url) => {
      if (!url.startsWith('https://recherche-entreprises.api.gouv.fr/search')) return null
      const q = new URL(url).searchParams.get('q')
      api.push(q)
      if (q !== PARENT) return { corps: JSON.stringify({ results: [] }), entetes: JSON_TYPE }
      return { corps: JSON.stringify({ results: [{ siren: PARENT, nom_complet: 'DUPONT GROUPE', activite_principale: '70.10Z', siege: {}, dirigeants: [] }] }), entetes: JSON_TYPE }
    },
  })
  const societe = { siren: SIREN, nom: 'DUPONT LYON SAS', ville: 'LYON', codePostal: '69003', adresse: '12 AV FELIX FAURE 69003 LYON 3EME' }
  const r = await chercherSurLeSiteV2(societe, deps(web, annuaire(['dupontlyon.fr']), {
    fiche: fiche({
      nom: 'DUPONT LYON SAS',
      dirigeants: [
        { type: 'morale', prenoms: null, nom: 'DUPONT GROUPE', qualite: 'Président', siren: PARENT },
        { type: 'morale', prenoms: null, nom: 'CABINET AUDIT', qualite: 'Commissaire aux comptes titulaire', siren: '777888991' },
      ],
    }),
  }))
  assert.equal(r.preuve.type, 'siren_parent')
  assert.equal(r.preuve.detail.parent, PARENT)
  assert.equal(r.email, 'recrutement@dupontlyon.fr')
  assert.equal(r.nature, 'publiee_groupe')
  // Seul le parent dirigeant est cherché, jamais le commissaire aux comptes.
  assert.deepEqual(api, [PARENT])
  assert.equal(r.dirigeants.length, 2)
})

test('une adresse dont le domaine ne reçoit pas de courrier cède la place à la suivante', async () => {
  const web = toile({
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<p>Candidatures : recrutement@rh.dupontetfils.fr — Accueil : contact@dupontetfils.fr</p>`,
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'], { sansMx: ['rh.dupontetfils.fr'] })))
  assert.equal(r.email, 'contact@dupontetfils.fr')
  assert.equal(r.rang, 5)
  assert.deepEqual(r.observees.map((adresse) => adresse.email).sort(), ['contact@dupontetfils.fr', 'recrutement@rh.dupontetfils.fr'])
})

test('arrêt anticipé : site prouvé et recrutement@ trouvé, aucune autre page lue', async () => {
  const web = toile({
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<p>Candidatures : recrutement@dupontetfils.fr</p>`
      + '<a href="/mentions-legales">Mentions</a><a href="/contact">Contact</a><a href="/carrieres">Carrières</a>',
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'])))
  assert.equal(r.email, 'recrutement@dupontetfils.fr')
  assert.equal(r.rang, 4)
  assert.deepEqual(web.pages(), [`${SITE}/`])
  assert.equal(r.trace.requetes, 2)
})

test('jamais plus de pagesMax pages par domaine', async () => {
  const liens = Array.from({ length: 6 }, (_, i) => `<a href="/mentions-legales-${i}">M</a><a href="/contact-${i}">C</a><a href="/recrutement-${i}">R</a>`).join('')
  const web = toile({ [`${SITE}/`]: `${ACCUEIL}${MENTIONS}${liens}` }, {
    autres: (url) => (url.startsWith(SITE) && !url.endsWith('robots.txt') ? '<p>Page sans adresse, mais bien remplie de texte ordinaire.</p>' : null),
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr']), { pagesMax: 4 }))
  assert.equal(r.domaine, 'dupontetfils.fr')
  assert.equal(r.email, null)
  assert.equal(r.cause, 'aucune_adresse')
  assert.equal(web.pages().filter((url) => url.startsWith(SITE)).length, 4)
})

test('l’échéance est tenue avec une horloge factice', async () => {
  const temps = horloge()
  const liens = '<a href="/mentions-legales">M</a><a href="/contact">C</a><a href="/recrutement">R</a>'
  const web = toile({ [`${SITE}/`]: `${ACCUEIL}${liens}` }, { temps, pas: 3000 })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr', 'dupont-fils.fr']), { temps, echeanceMs: 10000 }))
  assert.equal(r.site, null)
  assert.equal(r.cause, 'echeance')
  assert.ok(web.appels.length >= 2)
  assert.ok(web.appels.every((appel) => appel.t < 10000), JSON.stringify(web.appels.map((appel) => appel.t)))
  assert.ok(r.trace.dureeMs <= 13000)
})

test('réseau et DNS muets : tout s’arrête à l’échéance, sans lever', async () => {
  // Un fetch qui ne répond jamais, sauf à être interrompu ; un DNS qui ne répond jamais.
  const muet = async (_url, init = {}) => new Promise((_, rejeter) => {
    init.signal?.addEventListener('abort', () => rejeter(new Error('abort')))
  })
  const jamais = () => new Promise(() => {})
  const depart = Date.now()
  const reseau = await chercherSurLeSiteV2(entreprise, {
    fetchImplementation: muet,
    resolveur: annuaire(['dupontetfils.fr']),
    sources: { wikidata: true, osm: true, rdap: true },
    echeanceMs: 300,
  })
  const dnsMuet = await chercherSurLeSiteV2(entreprise, {
    fetchImplementation: muet,
    resolveur: { a: jamais, aaaa: jamais, mx: jamais },
    fiche: fiche(),
    echeanceMs: 300,
  })
  assert.ok(Date.now() - depart < 3000, `${Date.now() - depart} ms`)
  for (const r of [reseau, dnsMuet]) {
    assert.equal(r.site, null)
    assert.equal(r.cause, 'echeance')
  }
})

test('accueil déjà prouvé : le recrutement avant les mentions légales', async () => {
  const web = toile({
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<a href="/mentions-legales">Mentions</a><a href="/nous-rejoindre">Nous rejoindre</a>`,
    [`${SITE}/nous-rejoindre`]: '<p>Candidatures : recrutement@dupontetfils.fr</p>',
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'])))
  assert.equal(r.email, 'recrutement@dupontetfils.fr')
  assert.deepEqual(web.pages(), [`${SITE}/`, `${SITE}/nous-rejoindre`])
})

test('portail de recrutement repéré sur la page carrières', async () => {
  const web = toile({
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<a href="/recrutement">Recrutement</a>`,
    [`${SITE}/recrutement`]: '<h1>Nous rejoindre</h1><p>Toutes nos offres : <a href="https://dupont.softy.pro/offres">voir les offres</a></p>',
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'])))
  assert.equal(r.domaine, 'dupontetfils.fr')
  assert.equal(r.portail, 'https://dupont.softy.pro/offres')
  assert.equal(r.email, null)
  assert.equal(r.nature, null)
  assert.equal(r.cause, 'portail')
})

test('adresses observées : toutes celles du site prouvé, sans les boîtes hors sujet', async () => {
  const web = toile({
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<p>contact@dupontetfils.fr</p><a href="/contact">Contact</a>`,
    [`${SITE}/contact`]: '<h1>Contact</h1><p>Candidatures : recrutement@dupontetfils.fr</p><p>Données personnelles : privacy@dupontetfils.fr</p><p>Boutique : boulangerie.dupont@orange.fr</p>',
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'])))
  assert.equal(r.email, 'recrutement@dupontetfils.fr')
  assert.deepEqual(r.observees.map((adresse) => adresse.email).sort(), [
    'boulangerie.dupont@orange.fr',
    'contact@dupontetfils.fr',
    'recrutement@dupontetfils.fr',
  ])
  const recrutement = r.observees.find((adresse) => adresse.email === 'recrutement@dupontetfils.fr')
  assert.deepEqual(Object.keys(recrutement).sort(), ['contexte', 'email', 'horsDomaine', 'source', 'url', 'webmail'])
  assert.equal(recrutement.url, `${SITE}/contact`)
  assert.equal(recrutement.horsDomaine, false)
  assert.equal(r.observees.find((adresse) => adresse.webmail).horsDomaine, true)
})

test('plan du site : les mentions légales introuvables autrement y sont prises', async () => {
  const web = toile({
    [`${SITE}/robots.txt`]: { corps: `User-agent: *\nDisallow:\nSitemap: ${SITE}/sitemap.xml`, entetes: { 'content-type': 'text/plain' } },
    [`${SITE}/`]: ACCUEIL,
    [`${SITE}/sitemap.xml`]: {
      corps: `<?xml version="1.0"?><urlset><url><loc>${SITE}/produits/pain</loc></url><url><loc>${SITE}/informations-juridiques</loc></url><url><loc>${SITE}/nous-rejoindre</loc></url></urlset>`,
      entetes: XML,
    },
    [`${SITE}/informations-juridiques`]: MENTIONS,
    [`${SITE}/nous-rejoindre`]: '<p>Envoyez votre candidature : emploi@dupontetfils.fr</p>',
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'])))
  assert.deepEqual(r.preuve, { type: 'siren', detail: { url: `${SITE}/informations-juridiques` } })
  assert.equal(r.email, 'emploi@dupontetfils.fr')
  assert.ok(!web.pages().includes(`${SITE}/produits/pain`))
})

test('sous-domaine de recrutement lu seulement s’il existe dans le DNS', async () => {
  const web = toile({
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}`,
    'https://recrutement.dupontetfils.fr/': '<h1>Rejoignez-nous</h1><p>Candidatures : candidatures@dupontetfils.fr</p>',
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'], { hotes: ['recrutement.dupontetfils.fr'] })))
  assert.equal(r.email, 'candidatures@dupontetfils.fr')
  assert.equal(r.sourceUrl, 'https://recrutement.dupontetfils.fr/')
  assert.ok(!web.pages().some((url) => url.startsWith('https://jobs.') || url.startsWith('https://carrieres.')))
})

test('fiche lue à l’API quand elle n’est pas fournie ; journal sans adresse', async () => {
  const evenements = []
  const web = toile({ [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<p>recrutement@dupontetfils.fr</p>` }, {
    autres: (url) => (url.startsWith('https://recherche-entreprises.api.gouv.fr/search')
      ? { corps: JSON.stringify({ results: [{ siren: SIREN, nom_complet: 'DUPONT ET FILS', siege: { code_postal: '83000', siret: `${SIREN}00017` }, dirigeants: [{ type_dirigeant: 'personne physique', prenoms: 'Jean', nom: 'DUPONT', qualite: 'Gérant' }] }] }), entetes: JSON_TYPE }
      : null),
  })
  const sansFiche = deps(web, annuaire(['dupontetfils.fr']), { journal: (evenement) => evenements.push(evenement) })
  delete sansFiche.fiche
  const r = await chercherSurLeSiteV2(entreprise, sansFiche)
  assert.equal(r.email, 'recrutement@dupontetfils.fr')
  assert.deepEqual(r.dirigeants.map((d) => d.nom), ['DUPONT'])
  assert.ok(evenements.some((evenement) => evenement.evenement === 'site_prouve'))
  const journal = JSON.stringify(evenements)
  assert.ok(!journal.includes('@'), journal)
  assert.ok(!journal.includes('DUPONT') && !journal.includes('Jean'), journal)
})

test('aucun domaine : ni piste ni nom qui résolve', async () => {
  const web = toile({})
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire([]), { sources: { wikidata: true, osm: true, rdap: true } }))
  assert.equal(r.site, null)
  assert.equal(r.cause, 'aucun_domaine')
  assert.deepEqual(r.trace.domainesEssayes, [])
  assert.deepEqual(web.pages(), [])
})

test('un SIREN mal formé lève siren_invalid', async () => {
  const web = toile({})
  for (const siren of ['12345', '', null, 'abcdefghi', '9990000031']) {
    await assert.rejects(
      chercherSurLeSiteV2({ ...entreprise, siren }, deps(web, annuaire([]))),
      { name: 'TypeError', message: 'siren_invalid' },
    )
  }
  assert.deepEqual(web.appels, [])
})

// — Corrections de la relecture (vague 2) —

const RESEAU = 'https://lyon.reseau-immo.fr'
const carteVers = (site) => ({ elements: [{ type: 'node', tags: { 'ref:FR:SIRET': `${SIREN}00017`, website: site } }] })
const overpass = (site) => (url, init) => (url === 'https://overpass-api.de/api/interpreter' && init.method === 'POST'
  ? { corps: JSON.stringify(carteVers(site)), entetes: JSON_TYPE } : null)
const AVEC_CARTE = Object.freeze({ wikidata: false, osm: true, rdap: false })

test('franchisé sur un sous-domaine du réseau : la preuve vaut pour l’hôte, l’adresse du réseau est « publiee_groupe »', async () => {
  const web = toile({
    [`${RESEAU}/`]: '<h1>Agence de Lyon</h1><p>Dupont et Fils SARL, agence indépendante, RCS Lyon 999 000 003.</p>'
      + '<p>Écrivez-nous : lyon@reseau-immo.fr — Agence de Marseille : marseille@marseille.reseau-immo.fr</p>'
      + '<a href="https://www.reseau-immo.fr/recrutement">Recrutement</a><a href="https://marseille.reseau-immo.fr/contact">Marseille</a>'
      + '<a href="https://recrutement.reseau-immo.fr/">Postuler</a>',
    'https://www.reseau-immo.fr/recrutement': '<h1>Rejoindre le réseau</h1><p>Candidatures : recrutement@reseau-immo.fr</p>',
    'https://marseille.reseau-immo.fr/contact': '<p>Contact : recrutement@marseille.reseau-immo.fr</p>',
    'https://recrutement.reseau-immo.fr/': '<p>Candidatures : jobs@reseau-immo.fr</p>',
  }, { autres: overpass(RESEAU) })
  // DNS joker : tout nom sous reseau-immo.fr existe ; l'hôte du franchisé ne reçoit pas de courrier.
  const resolveur = annuaire(['reseau-immo.fr'], {
    hotes: ['lyon.reseau-immo.fr', 'marseille.reseau-immo.fr', 'recrutement.reseau-immo.fr', 'recrutement.lyon.reseau-immo.fr', 'jobs.lyon.reseau-immo.fr'],
    sansMx: ['lyon.reseau-immo.fr'],
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, resolveur, { sources: AVEC_CARTE }))
  assert.equal(r.origineSite, 'osm')
  assert.equal(r.preuve.type, 'siren')
  assert.equal(r.domaine, 'lyon.reseau-immo.fr', 'l’hôte prouvé, pas le domaine du franchiseur')
  assert.equal(r.email, 'lyon@reseau-immo.fr', 'jamais recrutement@ du franchiseur, ni l’agence sœur')
  assert.equal(r.nature, 'publiee_groupe')
  assert.equal(r.horsDomaine, true)
  assert.equal(r.portail, null, 'le sous-domaine de recrutement du réseau n’est pas le portail du franchisé')
  assert.deepEqual(r.mx, { joignable: false, fournisseur: 'aucun' }, 'MX de l’hôte prouvé')
  const lues = web.pages().filter((url) => !url.includes('overpass'))
  assert.ok(lues.every((url) => url.startsWith(`${RESEAU}/`)), lues.join(' '))
  assert.equal(r.observees.find((o) => o.email === 'marseille@marseille.reseau-immo.fr').horsDomaine, true)
})

test('client d’un hébergeur partagé sous DNS joker : ni sous-domaine sondé, ni page ni adresse d’un autre client', async () => {
  const joker = (racine) => ({
    a: async (hote) => (hote === racine || hote.endsWith(`.${racine}`) ? { statut: 'ok', valeurs: ['93.184.216.34'] } : { statut: 'nxdomain', valeurs: [] }),
    aaaa: async () => ({ statut: 'vide', valeurs: [] }),
    mx: async (domaine) => ({ statut: 'ok', valeurs: [{ exchange: `mx.${domaine}`, priority: 10 }] }),
  })
  // Odoo est un hébergeur connu : sa piste n'est pas même suivie.
  const odoo = toile({
    'https://dupont.odoo.com/': '<p>Dupont et Fils, RCS Toulon 999 000 003. boulangerie.dupont@orange.fr</p>',
    'https://recrutement.odoo.com/': '<p>Candidatures : recrutement.martin@gmail.com</p>',
  }, { autres: overpass('https://dupont.odoo.com') })
  const r = await chercherSurLeSiteV2(entreprise, deps(odoo, joker('odoo.com'), { sources: AVEC_CARTE }))
  assert.equal(r.site, null)
  assert.equal(r.cause, 'aucun_domaine')
  assert.ok(!odoo.appels.some((appel) => appel.url.includes('odoo.com')), odoo.appels.map((a) => a.url).join(' '))

  // Hébergeur inconnu des listes : la frontière de l'hôte suffit.
  const inconnu = toile({
    'https://dupont.hebergeur-inconnu.fr/': '<p>Dupont et Fils, RCS Toulon 999 000 003.</p><a href="https://recrutement.hebergeur-inconnu.fr/">Recrutement</a>'
      + '<a href="https://www.hebergeur-inconnu.fr/contact">Contact</a><footer>Propulsé par Hébergeur Inconnu – bonjour@hebergeur-inconnu.fr</footer>',
    'https://recrutement.hebergeur-inconnu.fr/': '<p>Candidatures : recrutement.martin@gmail.com</p>',
    'https://www.hebergeur-inconnu.fr/contact': '<p>Contact : contact@hebergeur-inconnu.fr</p>',
  }, { autres: overpass('https://dupont.hebergeur-inconnu.fr') })
  const resolveur = joker('hebergeur-inconnu.fr')
  const questions = []
  const espion = {
    ...resolveur,
    a: async (hote) => {
      questions.push(hote)
      return resolveur.a(hote)
    },
  }
  const client = await chercherSurLeSiteV2(entreprise, deps(inconnu, espion, { sources: AVEC_CARTE }))
  assert.equal(client.domaine, 'dupont.hebergeur-inconnu.fr')
  assert.equal(client.email, null, 'ni la boîte d’un autre client, ni l’adresse signée de l’hébergeur')
  assert.equal(client.nature, null)
  assert.equal(client.cause, 'aucune_adresse')
  const lues = inconnu.pages().filter((url) => !url.includes('overpass'))
  assert.ok(lues.every((url) => url.startsWith('https://dupont.hebergeur-inconnu.fr/')), lues.join(' '))
  assert.ok(!questions.some((hote) => /^(recrutement|carrieres|jobs|emploi)\.dupont\./.test(hote)), 'aucun sous-domaine sondé sous un hôte délégué')
})

test('boîte de messagerie d’un tiers sur une page prouvée : photographe, prestataire, médiateur, partenaire refusés', async () => {
  // Une boîte nominative (« paul.martin.web ») est écartée avant même la
  // question du rattachement : la cause le dit.
  const cas = [
    ['mentions-legales', 'Photographies : Studio Lumière – studio.lumiere@gmail.com', 'webmail_non_rattachee'],
    ['contact', 'Maintenance et référencement : Paul Martin, paul.martin.web@gmail.com', 'boite_nominative'],
    ['mentions-legales', 'Médiateur de la consommation : CM2C – mediateur.conso@gmail.com', 'webmail_non_rattachee'],
    ['contact', 'Pour vos livraisons, contactez notre partenaire Transports Rapides : transports.rapides@orange.fr', 'webmail_non_rattachee'],
  ]
  for (const [page, phrase, cause] of cas) {
    const email = phrase.match(/\S+@\S+/)[0]
    const web = toile({
      [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<a href="/${page}">Lien</a>`,
      [`${SITE}/${page}`]: `<h1>Page</h1><p>${phrase}</p>`,
    })
    const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'])))
    assert.equal(r.preuve.type, 'siren', phrase)
    assert.equal(r.email, null, phrase)
    assert.equal(r.nature, null, phrase)
    assert.equal(r.cause, cause, phrase)
    assert.ok(r.observees.some((o) => o.email === email), 'gardée pour la mesure')
  }
})

test('boîte de messagerie rattachée : nom de l’entreprise, enseigne ou bloc de l’éditeur ; jamais le nom d’un dirigeant', async () => {
  const cas = [
    ['contact', '<p>Écrivez-nous : boulangerie.dupont83@orange.fr</p>', fiche(), 'boulangerie.dupont83@orange.fr'],
    ['contact', '<p>Écrivez-nous : lesdelicesdesophie@gmail.com</p>', fiche({ enseignes: ['LES DELICES DE SOPHIE'] }), 'lesdelicesdesophie@gmail.com'],
    ['mentions-legales', '<h2>Éditeur du site</h2><p>Dupont et Fils SARL, 5 rue du Port, 83000 Toulon</p><p>E-mail : contact.boulangerie83@orange.fr</p>', fiche(), 'contact.boulangerie83@orange.fr'],
  ]
  for (const [page, contenu, laFiche, attendu] of cas) {
    const web = toile({ [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<a href="/${page}">Lien</a>`, [`${SITE}/${page}`]: contenu })
    const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr']), { fiche: laFiche }))
    assert.equal(r.email, attendu, contenu)
    assert.equal(r.nature, 'publiee_webmail', contenu)
  }
  // La boîte du gérant à son nom (initiale et nom du registre) est rattachée
  // à l'entreprise, mais nominative : jamais retenue par la lecture du site
  // (celle d'un dirigeant ne passe que par la déduction, avec l'accord écrit).
  const contenu = '<p>Écrivez-nous : p.martinez83@gmail.com</p>'
  const web = toile({ [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<a href="/contact">Lien</a>`, [`${SITE}/contact`]: contenu })
  const gerant = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr']), {
    fiche: fiche({ dirigeants: [{ type: 'personne', prenoms: 'Paul', nom: 'MARTINEZ', qualite: 'Gérant' }] }),
  }))
  assert.equal(gerant.email, null)
  assert.equal(gerant.nature, null)
  assert.equal(gerant.cause, 'boite_nominative')
  assert.ok(gerant.observees.some((o) => o.email === 'p.martinez83@gmail.com'), 'gardée pour la mesure')
})

test('site d’un groupe prouvé par le parent : une boîte de messagerie n’y est jamais retenue', async () => {
  const web = toile({
    'https://www.dupontlyon.fr/': '<h1>Groupe Dupont</h1><a href="/mentions-legales">Mentions légales</a><a href="/contact">Nos agences</a>',
    'https://www.dupontlyon.fr/mentions-legales': '<h1>Mentions légales</h1><p>Ce site est édité par Dupont Groupe SAS, RCS Paris 812 345 676.</p>',
    'https://www.dupontlyon.fr/contact': '<h1>Nos agences</h1><p>Agence de Marseille : contact : dupont.marseille@gmail.com</p>'
      + '<p>Agence de Lyon : 12, av. Félix-Faure &ndash; 69003 Lyon</p>',
  }, {
    autres: (url) => {
      if (!url.startsWith('https://recherche-entreprises.api.gouv.fr/search')) return null
      const q = new URL(url).searchParams.get('q')
      if (q !== PARENT) return { corps: JSON.stringify({ results: [] }), entetes: JSON_TYPE }
      return { corps: JSON.stringify({ results: [{ siren: PARENT, nom_complet: 'DUPONT GROUPE', activite_principale: '70.10Z', siege: {}, dirigeants: [] }] }), entetes: JSON_TYPE }
    },
  })
  const societe = { siren: SIREN, nom: 'DUPONT LYON SAS', ville: 'LYON', codePostal: '69003', adresse: '12 AV FELIX FAURE 69003 LYON 3EME' }
  const r = await chercherSurLeSiteV2(societe, deps(web, annuaire(['dupontlyon.fr']), {
    fiche: fiche({ nom: 'DUPONT LYON SAS', dirigeants: [{ type: 'morale', prenoms: null, nom: 'DUPONT GROUPE', qualite: 'Président', siren: PARENT }] }),
  }))
  assert.equal(r.preuve.type, 'siren_parent')
  assert.equal(r.email, null, 'la boîte de l’agence de Marseille ne part pas pour Lyon')
  assert.equal(r.nature, null)
  assert.equal(r.cause, 'webmail_groupe')
})

test('page hostile : de longues suites de blancs ne coûtent pas de calcul quadratique', async () => {
  // Avant correction : 1,1 s pour 30 000 sauts de ligne, 5,4 s pour 60 000.
  for (const blancs of ['\n'.repeat(60_000), '\n\t'.repeat(100_000), `${' '.repeat(5000)}x`.repeat(40)]) {
    const web = toile({ [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<p>${blancs}</p><p>Candidatures : recrutement@dupontetfils.fr</p>` })
    // Meilleur de trois essais au plus (aide-duree.mjs) : la charge de la
    // suite parallèle ne fait pas échouer un calcul linéaire.
    const { resultat: r, duree } = await chronometreAsync(() => chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr']))), 250)
    assert.equal(r.email, 'recrutement@dupontetfils.fr')
    assert.ok(duree < 250, `${Math.round(duree)} ms`)
  }
  // Le SIREN écrit sur plusieurs lignes du source reste reconnu.
  const web = toile({ [`${SITE}/`]: `${ACCUEIL}<p>RCS Toulon\n999\n000\n003</p><p>recrutement@dupontetfils.fr</p>` })
  assert.equal((await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'])))).preuve.type, 'siren')
})

test('plan du site piégé : « <loc> » suivi de blancs se lit en temps linéaire', async () => {
  // Avant correction : 1,6 s pour 60 000 espaces, deux minutes pour 600 Ko.
  const plan = `<?xml version="1.0"?><urlset><loc>${' '.repeat(100_000)}</urlset>`
  const web = toile({
    [`${SITE}/robots.txt`]: { corps: `User-agent: *\nDisallow:\nSitemap: ${SITE}/sitemap.xml`, entetes: { 'content-type': 'text/plain' } },
    [`${SITE}/`]: ACCUEIL,
    [`${SITE}/sitemap.xml`]: { corps: plan, entetes: XML },
  })
  const { resultat: r, duree } = await chronometreAsync(() => chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr']))), 250)
  assert.ok(web.pages().includes(`${SITE}/sitemap.xml`), 'le plan a bien été lu')
  assert.equal(r.site, null)
  assert.ok(duree < 250, `${Math.round(duree)} ms`)
})

test('accueil à méga-menu : le pied de page (mentions légales, recrutement) est encore lu', async () => {
  for (const nombre of [700, 6000]) {
    const menu = Array.from({ length: nombre }, (_, i) => `<li><a href="/rayon/produit-${i}">Produit ${i}</a></li>`).join('')
    const web = toile({
      [`${SITE}/`]: `${ACCUEIL}<nav><ul>${menu}</ul></nav><footer><a href="/fr/informations-legales">Informations légales</a><a href="/fr/nous-rejoindre">Nous rejoindre</a></footer>`,
      [`${SITE}/fr/informations-legales`]: MENTIONS,
      [`${SITE}/fr/nous-rejoindre`]: '<p>Candidatures : recrutement@dupontetfils.fr</p>',
    })
    const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'])))
    assert.deepEqual(r.preuve, { type: 'siren', detail: { url: `${SITE}/fr/informations-legales` } }, `${nombre} liens`)
    assert.equal(r.email, 'recrutement@dupontetfils.fr', `${nombre} liens`)
  }
})

test('robots.txt en panne (5xx) : rien n’est lu, cause « robots »', async () => {
  const web = toile({
    [`${SITE}/robots.txt`]: { statut: 503, corps: 'maintenance' },
    'https://dupontetfils.fr/robots.txt': { statut: 503, corps: 'maintenance' },
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<p>recrutement@dupontetfils.fr</p>`,
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr'])))
  assert.equal(r.site, null)
  assert.equal(r.cause, 'robots')
  assert.equal(r.trace.causes['dupontetfils.fr'], 'robots')
  assert.deepEqual(web.appels.map((appel) => appel.url), [`${SITE}/robots.txt`, 'https://dupontetfils.fr/robots.txt'])
})

test('hôte qui résout mais ne répond pas : un seul délai, le bon domaine est essayé ensuite', async () => {
  const muet = (init) => new Promise((_, rejeter) => init.signal.addEventListener('abort', () => rejeter(new Error('abort'))))
  const routes = {
    'https://www.boulangeriesoleil.fr/robots.txt': muet,
    'https://www.boulangeriesoleil.fr/': muet,
    'https://boulangeriesoleil.fr/robots.txt': muet,
    'https://boulangeriesoleil.fr/': muet,
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<p>recrutement@dupontetfils.fr</p>`,
  }
  // Domaine nu sur la même IP que www. : pas réessayé ; sur une autre : son robots.txt seul.
  for (const [ipNu, attendues] of [['93.184.216.34', 1], ['93.184.216.99', 2]]) {
    const web = toile(routes)
    const base = annuaire(['boulangeriesoleil.fr', 'dupontetfils.fr'])
    const resolveur = { ...base, a: async (hote) => (hote === 'boulangeriesoleil.fr' ? { statut: 'ok', valeurs: [ipNu] } : base.a(hote)) }
    const temps = horloge()
    const lecteur = creerLecteur({ fetchImplementation: web.fetchImplementation, resolveur, maintenant: temps.maintenant, attendre: temps.attendre, timeoutMs: 30 })
    const r = await chercherSurLeSiteV2(entreprise, deps(web, resolveur, { temps, lecteur, fiche: fiche({ enseignes: ['Boulangerie Soleil'] }) }))
    assert.equal(r.domaine, 'dupontetfils.fr')
    assert.equal(r.email, 'recrutement@dupontetfils.fr')
    const soleil = web.appels.map((appel) => appel.url).filter((url) => url.includes('boulangeriesoleil'))
    assert.equal(soleil.length, attendues, soleil.join(' '))
    assert.ok(soleil.every((url) => url.endsWith('/robots.txt')), 'jamais la page après un robots.txt muet')
  }
})

test('sources : la piste Wikidata n’attend pas la carte, et les deux attentes courent ensemble', async () => {
  const enAttente = []
  const pendre = () => new Promise((resoudre) => enAttente.push(() => resoudre(new Response('{}', { status: 504 }))))
  const departs = []
  const wikidata = { results: { bindings: [{ item: { value: 'http://www.wikidata.org/entity/Q42' }, site: { value: `${SITE}/` } }] } }
  const fabriquer = (wikidataRepond) => {
    const debut = performance.now()
    return async (url) => {
      const adresse = String(url)
      if (adresse.startsWith('https://query.wikidata.org/')) {
        return wikidataRepond ? new Response(JSON.stringify(wikidata), { headers: JSON_TYPE }) : pendre()
      }
      if (adresse.startsWith('https://overpass-api.de/')) return pendre()
      if (adresse.startsWith(SITE)) departs.push(performance.now() - debut)
      if (adresse === `${SITE}/`) return new Response(`${ACCUEIL}${MENTIONS}<p>recrutement@dupontetfils.fr</p>`, { headers: HTML })
      return new Response('introuvable', { status: 404, headers: HTML })
    }
  }
  try {
    // Chaque scénario est rejoué (trois fois au plus, aide-duree.mjs) si la
    // charge de la suite parallèle retarde son premier départ : une attente
    // mal faite (carte attendue, attentes additionnées) échoue à chaque fois,
    // et aucun minuteur ne part en avance (borne basse).
    // Wikidata répond tout de suite : la carte muette n'est pas attendue (1,5 s ici).
    const vite = await jusquAReussite(async () => {
      departs.length = 0
      const r = await chercherSurLeSiteV2(entreprise, {
        fetchImplementation: fabriquer(true), resolveur: annuaire(['dupontetfils.fr']), fiche: fiche(),
        sources: { wikidata: true, osm: true, rdap: false }, attenteOsmMs: 1500, echeanceMs: 5000,
      })
      return { r, depart: departs[0] }
    }, ({ depart }) => depart < 750)
    assert.equal(vite.r.origineSite, 'wikidata')
    assert.ok(vite.depart < 750, `première requête au site à ${Math.round(vite.depart)} ms`)
    // Les deux muettes : une seule attente, la plus longue (0,6 s), ni leur
    // somme ni le délai propre de Wikidata (5 s ici).
    const muettes = await jusquAReussite(async () => {
      departs.length = 0
      const r = await chercherSurLeSiteV2(entreprise, {
        fetchImplementation: fabriquer(false), resolveur: annuaire(['dupontetfils.fr']), fiche: fiche(),
        sources: { wikidata: true, osm: true, rdap: false }, attenteWikidataMs: 400, attenteOsmMs: 600, echeanceMs: 5000,
      })
      return { r, depart: departs[0] }
    }, ({ depart }) => depart >= 550 && depart < 900)
    assert.equal(muettes.r.domaine, 'dupontetfils.fr')
    assert.ok(muettes.depart >= 550 && muettes.depart < 900, `première requête au site à ${Math.round(muettes.depart)} ms`)
  } finally {
    for (const liberer of enAttente) liberer()
  }
})

test('preuves faibles demandées dès l’accueil non prouvé : leur attente recouvre la lecture des mentions', async () => {
  const web = toile({
    [`${SITE}/`]: `${ACCUEIL}<a href="/mentions-legales">Mentions</a>`,
    [`${SITE}/mentions-legales`]: '<h1>Mentions légales</h1><p>Site édité par Dupont et Fils.</p>',
  }, {
    autres: (url) => {
      if (url.startsWith('https://rdap.nic.fr/')) return { corps: '{}', entetes: JSON_TYPE }
      if (url.startsWith('https://recherche-entreprises.api.gouv.fr/')) return { corps: JSON.stringify({ results: [] }), entetes: JSON_TYPE }
      return null
    },
  })
  await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr']), {
    sources: { wikidata: false, osm: false, rdap: true },
    fiche: fiche({ dirigeants: [{ type: 'morale', prenoms: null, nom: 'DUPONT HOLDING', qualite: 'Président', siren: PARENT }] }),
  }))
  const urls = web.appels.map((appel) => appel.url)
  const mentions = urls.indexOf(`${SITE}/mentions-legales`)
  const rdap = urls.findIndex((url) => url.startsWith('https://rdap.nic.fr/'))
  const parent = urls.findIndex((url) => url.startsWith('https://recherche-entreprises.api.gouv.fr/'))
  assert.ok(mentions > 0 && rdap >= 0 && parent >= 0, urls.join(' '))
  assert.ok(rdap < mentions, 'RDAP demandé avant les mentions légales')
  assert.ok(parent < mentions, 'fiche du parent demandée avant les mentions légales')
})

test('page prouvée piégée de « <a » jamais fermés : le portail se cherche en temps linéaire', async () => {
  // Sous 500 ms au meilleur de trois essais ; sur une machine chargée,
  // linéaire et sous 2 s (aide-duree.mjs, chronometreLineaireAsync).
  const page = (k) => toile({
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}<a href="/recrutement">Recrutement</a>`,
    [`${SITE}/recrutement`]: `<p>Nos offres : <a href="https://dupont.softy.pro/offres">voir</a></p>${'<a '.repeat(Math.round(150_000 * k))}`,
  })
  const mesure = await chronometreLineaireAsync(page, (web) => chercherSurLeSiteV2(entreprise, deps(web, annuaire(['dupontetfils.fr']))), { plafondMs: 500 })
  assert.equal(mesure.resultat.portail, 'https://dupont.softy.pro/offres')
  assert.ok(mesure.ok, mesure.detail)
})

// ——— Pistes d'une recherche web ———

const VRAI_SITE = 'https://www.boulangerie-du-port.fr'

test('pistes de la recherche : essayées avant les noms devinés, prouvées comme les autres', async () => {
  const web = toile({
    [`${VRAI_SITE}/`]: '<h1>Boulangerie du port</h1><p>Pains au levain.</p><a href="/mentions-legales">Mentions</a>',
    [`${VRAI_SITE}/mentions-legales`]: `${MENTIONS}<p>Candidatures : recrutement@boulangerie-du-port.fr</p>`,
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}`,
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['boulangerie-du-port.fr', 'dupontetfils.fr']), {
    pistes: [
      // Une plateforme n'est jamais le site : ignorée sans être lue.
      'https://www.facebook.com/boulangerieduport',
      { url: `${VRAI_SITE}/nos-pains` },
      // Même domaine enregistrable que la précédente : une seule piste.
      'https://boulangerie-du-port.fr/contact',
    ],
  }))
  assert.equal(r.domaine, 'boulangerie-du-port.fr')
  assert.equal(r.origineSite, 'recherche')
  assert.equal(r.email, 'recrutement@boulangerie-du-port.fr')
  assert.equal(r.preuve.type, 'siren')
  assert.equal(web.pages()[0], `${VRAI_SITE}/`, 'la piste passe avant dupontetfils.fr, pourtant deviné et prouvable')
  assert.ok(!web.pages().some((url) => url.includes('facebook')))
  assert.ok(!web.pages().some((url) => url.includes('dupontetfils')))
})

test('pistes seules : ni carte ni noms devinés, et une piste sans preuve n’est pas retenue', async () => {
  const web = toile({
    'https://www.annuaire-local.fr/': '<h1>Annuaire local</h1><p>Toutes les boulangeries de Toulon.</p>',
    [`${SITE}/`]: `${ACCUEIL}${MENTIONS}`,
  }, { autres: overpass(SITE) })
  const r = await chercherSurLeSiteV2(entreprise, deps(web, annuaire(['annuaire-local.fr', 'dupontetfils.fr']), {
    sources: AVEC_CARTE,
    pistes: ['https://www.annuaire-local.fr/boulangeries/toulon'],
    pistesSeules: true,
  }))
  assert.equal(r.site, null)
  assert.equal(r.email, null)
  assert.deepEqual(r.trace.domainesEssayes, ['annuaire-local.fr'])
  assert.ok(!web.appels.some((appel) => appel.url.includes('overpass')), 'la carte n’est pas interrogée')
  assert.ok(!web.pages().some((url) => url.includes('dupontetfils')), 'aucun nom deviné')

  const vide = await chercherSurLeSiteV2(entreprise, deps(toile({}), annuaire(['dupontetfils.fr']), { pistes: [], pistesSeules: true }))
  assert.equal(vide.cause, 'aucun_domaine')
  assert.deepEqual(vide.trace.domainesEssayes, [])
})

// ——— Boîtes lues (boites.mjs), mesure du 14/11 ———

test('accueil qui publie la boîte d’un salarié à son prénom : jamais retenue, la boîte de fonction l’est', async () => {
  const accueil = '<html><body><h1>Dupont et Fils</h1><p>Boulangerie à Toulon. Une question ? Demandez à Camille : camille@dupontetfils.fr</p></body></html>'
  const seule = toile({ [`${SITE}/`]: accueil, [`${SITE}/mentions-legales`]: MENTIONS })
  const r = await chercherSurLeSiteV2(entreprise, deps(seule, annuaire(['dupontetfils.fr'])))
  assert.equal(r.preuve.type, 'siren')
  assert.equal(r.email, null)
  assert.equal(r.nature, null)
  assert.equal(r.cause, 'boite_nominative')
  assert.ok(r.observees.some((o) => o.email === 'camille@dupontetfils.fr'), 'gardée pour la mesure seulement')

  const avecRecrutement = toile({
    [`${SITE}/`]: `${accueil.replace('</body>', '<a href="/recrutement">Recrutement</a></body>')}`,
    [`${SITE}/mentions-legales`]: MENTIONS,
    [`${SITE}/recrutement`]: '<h1>Recrutement</h1><p>Candidatures : recrutement@dupontetfils.fr</p>',
  })
  const r2 = await chercherSurLeSiteV2(entreprise, deps(avecRecrutement, annuaire(['dupontetfils.fr'])))
  assert.equal(r2.email, 'recrutement@dupontetfils.fr')
  assert.equal(r2.nature, 'publiee')
})

test('agence d’une autre région et filiale étrangère : refusées ; boîte du groupe entier : « publiee_groupe »', async () => {
  const agences = toile({
    [`${SITE}/`]: `${ACCUEIL}<a href="/nos-agences">Nos agences</a><a href="/en-gb/careers">UK careers</a>`,
    [`${SITE}/mentions-legales`]: MENTIONS,
    [`${SITE}/nos-agences`]: '<h1>Nos agences</h1><p>Agence de Lyon : lyon@dupontetfils.fr</p>',
    [`${SITE}/en-gb/careers`]: '<h1>Careers</h1><p>Apply : recrutement@dupontetfils.fr</p>',
  })
  const r = await chercherSurLeSiteV2(entreprise, deps(agences, annuaire(['dupontetfils.fr'])))
  assert.equal(r.preuve.type, 'siren')
  assert.equal(r.email, null, 'ni Lyon pour Toulon, ni la filiale britannique')
  assert.ok(['boite_autre_region', 'boite_entite_etrangere'].includes(r.cause), r.cause)

  const groupe = toile({
    [`${SITE}/`]: `${ACCUEIL}<a href="/carrieres">Carrières</a>`,
    [`${SITE}/mentions-legales`]: MENTIONS,
    [`${SITE}/carrieres`]: '<h1>Carrières</h1><p>Toutes les candidatures du groupe : global.hr@dupontetfils.fr</p>',
  })
  const g = await chercherSurLeSiteV2(entreprise, deps(groupe, annuaire(['dupontetfils.fr'])))
  assert.equal(g.email, 'global.hr@dupontetfils.fr')
  assert.equal(g.nature, 'publiee_groupe')
})
