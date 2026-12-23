import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AGENT,
  AGENT_OSM,
  origineDuSite,
  pistesOsm,
  siteWikidata,
  titulaireAfnic,
} from '../functions/_shared/sources-ouvertes.mjs'

const SIREN = '999000003'

function reponse(charge, status = 200) {
  const texte = typeof charge === 'string' ? charge : JSON.stringify(charge)
  return { ok: status >= 200 && status < 300, status, text: async () => texte }
}
function service(repondre) {
  const appels = []
  const fetchImplementation = async (url, init = {}) => {
    appels.push({ url: String(url), init })
    const resultat = await repondre(String(url), init)
    if (resultat instanceof Error) throw resultat
    return resultat
  }
  return { fetchImplementation, appels }
}
// Aucune adresse, jamais, dans ce qu'on envoie à un service tiers.
function sansAdresseEnvoyee(appels) {
  for (const { url, init } of appels) {
    assert.ok(!url.includes('@'), url)
    for (const valeur of Object.values(init.headers || {})) assert.ok(!String(valeur).includes('@'), valeur)
  }
}
const pannes = [
  () => reponse({}, 500),
  () => reponse({}, 429),
  () => reponse('<html>406</html>', 406),
  () => reponse('pas du json'),
  () => new Error('réseau coupé'),
]

// Réponse relevée le 01/10/2026 sur query.wikidata.org.
const WIKIDATA = {
  head: { vars: ['item', 'site'] },
  results: {
    bindings: [{
      item: { type: 'uri', value: 'http://www.wikidata.org/entity/Q2861975' },
      site: { type: 'uri', value: 'https://www.arvandthilor.fr/' },
    }],
  },
}

test('Wikidata : site officiel et élément, agent honnête, SIREN seul dans la requête', async () => {
  const { fetchImplementation, appels } = service(() => reponse(WIKIDATA))
  assert.deepEqual(await siteWikidata(SIREN, { fetchImplementation }), { url: 'https://www.arvandthilor.fr/', qid: 'Q2861975' })
  const url = new URL(appels[0].url)
  assert.equal(url.origin + url.pathname, 'https://query.wikidata.org/sparql')
  assert.equal(url.searchParams.get('format'), 'json')
  assert.equal(url.searchParams.get('query'), `SELECT ?item ?site WHERE { ?item wdt:P1616 "${SIREN}" . ?item wdt:P856 ?site } LIMIT 3`)
  assert.equal(appels[0].init.headers['User-Agent'], AGENT)
  sansAdresseEnvoyee(appels)
})

test('Wikidata : SIREN invalide refusé avant la requête', async () => {
  const { fetchImplementation, appels } = service(() => reponse(WIKIDATA))
  for (const siren of ['', '38062233', '9990000030', `${SIREN}" } #`, null, 999000003.5]) {
    assert.equal(await siteWikidata(siren, { fetchImplementation }), null)
  }
  assert.equal(appels.length, 0)
})

test('Wikidata : rien, plateforme ou panne → null', async () => {
  assert.equal(await siteWikidata(SIREN, service(() => reponse({ results: { bindings: [] } }))), null)
  const facebook = structuredClone(WIKIDATA)
  facebook.results.bindings[0].site.value = 'https://www.facebook.com/arvandthilor'
  assert.equal(await siteWikidata(SIREN, service(() => reponse(facebook))), null)
  const deux = structuredClone(WIKIDATA)
  deux.results.bindings.unshift({ item: { value: 'http://www.wikidata.org/entity/Q1' }, site: { value: 'ftp://x.fr' } })
  assert.equal((await siteWikidata(SIREN, service(() => reponse(deux)))).qid, 'Q2861975')
  for (const panne of pannes) assert.equal(await siteWikidata(SIREN, service(panne)), null)
})

test('Wikidata : délai borné', async () => {
  const fetchImplementation = (url, init) => new Promise((_, rejeter) => {
    init.signal.addEventListener('abort', () => rejeter(new Error('abandon')))
  })
  assert.equal(await siteWikidata(SIREN, { fetchImplementation, timeoutMs: 20 }), null)
})

// Forme relevée le 01/10/2026 sur overpass-api.de, réduite ; l'adresse est fictive.
const OVERPASS = {
  version: 0.6,
  generator: 'Overpass API',
  elements: [
    { type: 'node', id: 587027601, tags: { brand: 'Arvand Thilor', name: 'Arvand Thilor', 'ref:FR:SIRET': '99900000304573', shop: 'clothes', website: 'https://www.arvandthilor.fr/' } },
    { type: 'node', id: 590450984, tags: { brand: 'Arvand Thilor', name: 'Arvand Thilor', 'ref:FR:SIRET': '99900000300399', website: 'https://www.arvandthilor.fr/fr/magasins/gard-30/nimes-946.htm' } },
    { type: 'node', id: 1540755545, tags: { name: 'Arvand Thilor', 'ref:FR:SIRET': '99900000300522', website: 'www.armand-thierry.fr' } },
    { type: 'node', id: 1856824580, tags: { brand: 'Riu Paris', name: 'Riu Paris', 'ref:FR:SIRET': '99900000308640', 'contact:website': 'http://www.jacquelineriu.fr/', email: 'Magasin.Exemple@arvandthilor.fr;contact@arvandthilor.fr', 'contact:email': 'pas-une-adresse' } },
    { type: 'node', id: 2166900485, tags: { name: 'Arvand Thilor', 'ref:FR:SIREN': SIREN, url: 'https://www.facebook.com/arvandthilor', 'contact:email': 'mailto:contact@arvandthilor.fr' } },
    { type: 'node', id: 3, tags: { name: 'Autre', 'ref:FR:SIRET': '99999900000300', website: 'https://autre.fr' } },
  ],
}

test('OSM : sites ramenés à leur origine https, adresses et enseignes, sans plateforme ni intrus', async () => {
  const { fetchImplementation, appels } = service(() => reponse(OVERPASS))
  const pistes = await pistesOsm(SIREN, { fetchImplementation })
  assert.deepEqual(pistes.sites, ['https://www.arvandthilor.fr', 'https://www.armand-thierry.fr', 'https://www.jacquelineriu.fr'])
  assert.deepEqual(pistes.emails, ['magasin.exemple@arvandthilor.fr', 'contact@arvandthilor.fr'])
  assert.deepEqual(pistes.noms, ['Arvand Thilor', 'Riu Paris'])
  assert.equal(pistes.nb, 5)

  assert.equal(appels[0].url, 'https://overpass-api.de/api/interpreter')
  assert.equal(appels[0].init.method, 'POST')
  const requete = new URLSearchParams(appels[0].init.body).get('data')
  assert.equal(requete, `[out:json][timeout:10];(nwr["ref:FR:SIRET"~"^${SIREN}"];nwr["ref:FR:SIREN"="${SIREN}"];);out tags 20;`)
  // overpass-api.de refuse (406) les agents qui se disent « Mozilla/5.0 ».
  assert.equal(appels[0].init.headers['User-Agent'], AGENT_OSM)
  assert.ok(!AGENT_OSM.startsWith('Mozilla') && AGENT_OSM.includes('SpontaoBot'))
  sansAdresseEnvoyee(appels)
})

test('OSM : rien sur la carte n’est pas une panne', async () => {
  assert.deepEqual(await pistesOsm(SIREN, service(() => reponse({ elements: [] }))), { sites: [], emails: [], noms: [], nb: 0 })
})

test('OSM : SIREN invalide, réponse tronquée ou panne → null', async () => {
  const { fetchImplementation, appels } = service(() => reponse(OVERPASS))
  assert.equal(await pistesOsm('38062233"];out;', { fetchImplementation }), null)
  assert.equal(appels.length, 0)
  const tronquee = { ...OVERPASS, remark: 'runtime error: Query timed out in "query" at line 1 after 10 seconds.' }
  assert.equal(await pistesOsm(SIREN, service(() => reponse(tronquee))), null)
  assert.equal(await pistesOsm(SIREN, service(() => reponse({ remark: 'ok' }))), null)
  for (const panne of pannes) assert.equal(await pistesOsm(SIREN, service(panne)), null)
})

test('origine d’un site saisi à la main', () => {
  assert.equal(origineDuSite('www.Exemple.fr/contact'), 'https://www.exemple.fr')
  assert.equal(origineDuSite('http://exemple.fr:8080/x'), 'https://exemple.fr')
  for (const valeur of ['', 'mailto:a@b.fr', 'ftp://exemple.fr', 'exemple', 'https://192.168.0.1/', 'https://monsite.wixsite.com/x', 'deux mots.fr']) {
    assert.equal(origineDuSite(valeur), null, valeur)
  }
})

// Réponse relevée le 01/10/2026 sur rdap.nic.fr, réduite, sans courriel ni téléphone.
const RDAP = {
  objectClassName: 'domain',
  ldhName: 'arvandthilor.fr',
  entities: [
    {
      objectClassName: 'entity',
      roles: ['sponsor', 'registrar'],
      vcardArray: ['vcard', [['version', {}, 'text', '4.0'], ['fn', {}, 'text', 'SOLIDNAMES']]],
    },
    {
      objectClassName: 'entity',
      handle: 'CTC3059219-FRNIC',
      roles: ['registrant'],
      vcardArray: ['vcard', [
        ['version', {}, 'text', '4.0'],
        ['fn', {}, 'text', 'ARVAND THILOR'],
        ['org', {}, 'text', 'ARVAND THILOR SAS'],
        ['adr', { cc: 'FR' }, 'text', ['', '', '2 bis, rue de Villiers', 'Levallois Perret Cedex', 'Île-de-France', '92309', '']],
      ]],
      remarks: [
        { type: 'contact restricted publication', description: ['NO'] },
        { type: 'contact type', description: ['ORGANIZATION'] },
      ],
    },
    {
      objectClassName: 'entity',
      roles: ['administrative'],
      vcardArray: ['vcard', [['fn', {}, 'text', 'SOLIDNAMES'], ['org', {}, 'text', 'SOLIDNAMES']]],
    },
  ],
}

function titulaireModifie(modifier) {
  const copie = structuredClone(RDAP)
  modifier(copie.entities[1])
  return copie
}

test('AFNIC : organisation titulaire, code postal et pays', async () => {
  const { fetchImplementation, appels } = service(() => reponse(RDAP))
  assert.deepEqual(await titulaireAfnic('arvandthilor.fr', { fetchImplementation }), {
    organisation: 'ARVAND THILOR SAS', codePostal: '92309', pays: 'FR',
  })
  assert.equal(appels[0].url, 'https://rdap.nic.fr/domain/arvandthilor.fr')
  assert.equal(appels[0].init.headers['User-Agent'], AGENT)
  sansAdresseEnvoyee(appels)
  // Sous-domaine : on interroge le domaine déposé.
  const sous = service(() => reponse(RDAP))
  await titulaireAfnic('WWW.Lyon.ArvandThilor.fr.', sous)
  assert.equal(sous.appels[0].url, 'https://rdap.nic.fr/domain/arvandthilor.fr')
  const secteur = service(() => reponse(RDAP))
  await titulaireAfnic('club.asso.fr', secteur)
  assert.equal(secteur.appels[0].url, 'https://rdap.nic.fr/domain/club.asso.fr')
})

test('AFNIC : un cabinet sous avocat.fr ou notaires.fr n’hérite pas du titulaire de la profession', async () => {
  for (const [domaine, depose] of [
    ['cabinet-martin.avocat.fr', 'cabinet-martin.avocat.fr'],
    ['www.cabinet-martin.avocat.fr', 'cabinet-martin.avocat.fr'],
    ['dupont.notaires.fr', 'dupont.notaires.fr'],
    ['cabinet.experts-comptables.fr', 'cabinet.experts-comptables.fr'],
  ]) {
    const { fetchImplementation, appels } = service(() => reponse(RDAP))
    await titulaireAfnic(domaine, { fetchImplementation })
    assert.equal(appels[0].url, `https://rdap.nic.fr/domain/${depose}`, domaine)
  }
  // Le suffixe seul n'est le domaine de personne.
  const { fetchImplementation, appels } = service(() => reponse(RDAP))
  for (const domaine of ['avocat.fr', 'www.notaires.fr', 'asso.fr']) assert.equal(await titulaireAfnic(domaine, { fetchImplementation }), null, domaine)
  assert.equal(appels.length, 0)
})

// Corps en flux, comme sous Deno et Node : on compte ce qui est réellement lu.
function reponseEnFlux({ status = 200, taille, entetes = {} }) {
  const etat = { lus: 0, annule: false }
  const morceau = new Uint8Array(64 * 1024).fill(0x20)
  const body = new ReadableStream({
    pull(controleur) {
      if (etat.lus >= taille) return controleur.close()
      etat.lus += morceau.byteLength
      controleur.enqueue(morceau)
    },
    cancel() {
      etat.annule = true
    },
  }, { highWaterMark: 0 })
  return {
    etat,
    reponse: {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(entetes),
      body,
      text: async () => { throw new Error('le corps doit être lu en flux') },
    },
  }
}

test('lecture : refus annulé sans lecture, corps démesuré coupé en cours de route', async () => {
  // 429 d'Overpass : le corps est libéré, pas laissé ouvert.
  const refus = reponseEnFlux({ status: 429, taille: 1024 })
  assert.equal(await pistesOsm(SIREN, service(() => refus.reponse)), null)
  assert.equal(refus.etat.annule, true)
  assert.equal(refus.etat.lus, 0)

  const geant = reponseEnFlux({ taille: 30 * 1024 * 1024 })
  assert.equal(await siteWikidata(SIREN, service(() => geant.reponse)), null)
  assert.equal(geant.etat.annule, true)
  assert.ok(geant.etat.lus <= 2_000_000 + 64 * 1024, `${geant.etat.lus} octets lus`)

  const annonce = reponseEnFlux({ taille: 3_000_000, entetes: { 'content-length': '3000000' } })
  assert.equal(await titulaireAfnic('arvandthilor.fr', service(() => annonce.reponse)), null)
  assert.equal(annonce.etat.lus, 0, 'la taille annoncée suffit à refuser')
  assert.equal(annonce.etat.annule, true)
})

test('lecture : une vraie réponse en flux est lue et décodée', async () => {
  const { fetchImplementation } = service(() => new Response(JSON.stringify(RDAP), { status: 200, headers: { 'content-type': 'application/rdap+json' } }))
  assert.deepEqual(await titulaireAfnic('arvandthilor.fr', { fetchImplementation }), {
    organisation: 'ARVAND THILOR SAS', codePostal: '92309', pays: 'FR',
  })
})

test('AFNIC : « kind » org sans remarque, fn faute d’org', async () => {
  const kindOrg = titulaireModifie((entite) => {
    entite.remarks = []
    entite.vcardArray[1] = entite.vcardArray[1].filter((l) => l[0] !== 'org')
    entite.vcardArray[1].push(['kind', {}, 'text', 'org'])
  })
  assert.equal((await titulaireAfnic('arvandthilor.fr', service(() => reponse(kindOrg)))).organisation, 'ARVAND THILOR')
})

test('AFNIC : particulier, titulaire masqué ou genre inconnu → null', async () => {
  const cas = [
    titulaireModifie((e) => { e.vcardArray[1].push(['kind', {}, 'text', 'individual']) }),
    titulaireModifie((e) => { e.remarks[1].description = ['PRIVATE'] }),
    titulaireModifie((e) => { e.remarks[0].description = ['YES'] }),
    titulaireModifie((e) => { e.vcardArray[1][2][3] = 'REDACTED FOR PRIVACY' }),
    titulaireModifie((e) => { e.remarks = [] }),
    titulaireModifie((e) => { e.roles = ['technical'] }),
    titulaireModifie((e) => { e.vcardArray = null }),
  ]
  for (const charge of cas) assert.equal(await titulaireAfnic('arvandthilor.fr', service(() => reponse(charge))), null)
})

test('AFNIC : seulement le .fr, pannes → null', async () => {
  const { fetchImplementation, appels } = service(() => reponse(RDAP))
  for (const domaine of ['arvandthilor.com', 'fr', '', 'arm and.fr', '-x.fr', 'https://arvandthilor.fr/', null]) {
    assert.equal(await titulaireAfnic(domaine, { fetchImplementation }), null, String(domaine))
  }
  assert.equal(appels.length, 0)
  assert.equal(await titulaireAfnic('inconnu-exemple.fr', service(() => reponse({ errorCode: 404 }, 404))), null)
  for (const panne of pannes) assert.equal(await titulaireAfnic('arvandthilor.fr', service(panne)), null)
})
