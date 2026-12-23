import assert from 'node:assert/strict'
import test from 'node:test'
import { chronometre } from './aide-duree.mjs'
import {
  USER_AGENT,
  analyserRobots,
  creerLecteur,
  nettoyerHtml,
  robotsAutorise,
} from '../functions/_shared/lecture-web.mjs'

const HTML = { 'content-type': 'text/html; charset=utf-8' }
const TEXTE = { 'content-type': 'text/plain' }

// Faux web : chaque route est une chaîne (page HTML 200), une description
// { statut, corps, entetes } ou une fonction qui fabrique la réponse. Une
// réponse neuve à chaque appel : un corps ne se lit qu'une fois.
function toile(routes, { ips = {} } = {}) {
  const appels = []
  const fetchImplementation = async (url, init) => {
    const adresse = String(url)
    appels.push({ url: adresse, init })
    const route = routes[adresse]
    if (typeof route === 'function') return route(init)
    if (typeof route === 'string') return new Response(route, { status: 200, headers: HTML })
    if (route) return new Response(route.corps ?? null, { status: route.statut ?? 200, headers: route.entetes ?? HTML })
    return new Response('introuvable', { status: 404, headers: HTML })
  }
  const questionsDns = []
  const resolveur = {
    a: async (hote) => {
      questionsDns.push(hote)
      if (hote in ips) return ips[hote] ? { statut: 'ok', valeurs: ips[hote] } : { statut: 'nxdomain', valeurs: [] }
      return { statut: 'ok', valeurs: ['93.184.216.34'] }
    },
    aaaa: async () => ({ statut: 'vide', valeurs: [] }),
  }
  const pages = () => appels.map((appel) => appel.url)
  return { fetchImplementation, resolveur, appels, pages, questionsDns }
}

// Horloge factice : le temps n'avance que par `attendre` ou `avancer`.
function horloge() {
  let t = 0
  const attentes = []
  return {
    maintenant: () => t,
    attendre: async (ms) => {
      attentes.push(ms)
      t += ms
    },
    avancer: (ms) => {
      t += ms
    },
    attentes,
  }
}

function lecteur(web, options = {}) {
  const temps = horloge()
  return {
    temps,
    lecteur: creerLecteur({
      fetchImplementation: web.fetchImplementation,
      resolveur: web.resolveur,
      maintenant: temps.maintenant,
      attendre: temps.attendre,
      ...options,
    }),
  }
}

const redirection = (vers, statut = 301) => ({ statut, corps: null, entetes: { location: vers } })

test('robots.txt : le groupe SpontaoBot l’emporte sur « * », délai et plans de site relevés', () => {
  const texte = [
    '# commentaire',
    'User-agent: *',
    'Disallow: /',
    '',
    'User-agent: Googlebot',
    'User-agent: SpontaoBot/1.0',
    'Disallow: /prive/',
    'Allow: /prive/recrutement',
    'Crawl-delay: 1.5',
    'Sitemap: https://exemple.fr/sitemap.xml',
    'Sitemap: /relatif.xml',
    'Sitemap: https://exemple.fr/sitemap.xml',
  ].join('\r\n')
  const regles = analyserRobots(texte)
  assert.deepEqual(regles.sitemaps, ['https://exemple.fr/sitemap.xml'])
  assert.equal(regles.delaiMs, 1500)
  assert.equal(regles.limite, false)
  assert.ok(robotsAutorise(regles.regles, '/contact'), 'notre groupe ne ferme pas la racine')
  assert.ok(!robotsAutorise(regles.regles, '/prive/compta'))
  assert.ok(robotsAutorise(regles.regles, '/prive/recrutement?poste=1'), 'la règle la plus longue gagne')

  const generique = analyserRobots('User-agent: *\nDisallow: /\nUser-agent: AutreBot\nDisallow:')
  assert.ok(!robotsAutorise(generique.regles, '/contact'), 'sans groupe à notre nom, « * » s’applique')
  assert.ok(robotsAutorise(generique.regles, '/robots.txt'))
})

test('robots.txt : jokers, ancre « $ », égalité en faveur d’Allow, Disallow vide', () => {
  const { regles } = analyserRobots([
    'User-agent: *',
    'Disallow: /*.pdf$',
    'Disallow: /recherche*?q=',
    'Disallow: /page',
    'Allow: /page',
    'Disallow:',
  ].join('\n'))
  assert.ok(!robotsAutorise(regles, '/docs/plaquette.pdf'))
  assert.ok(robotsAutorise(regles, '/docs/plaquette.pdf?v=2'), '« $ » ancre la fin')
  assert.ok(!robotsAutorise(regles, '/recherche/avancee?q=stage'))
  assert.ok(robotsAutorise(regles, '/page-contact'), 'à longueur égale, Allow gagne')
  assert.ok(robotsAutorise(analyserRobots('User-agent: *\nDisallow:').regles, '/tout'))
  assert.ok(!robotsAutorise(analyserRobots('User-agent: *\nDisallow: /r%c3%a9seau').regles, '/r%C3%A9seau/x'), 'encodage normalisé')
  // Un motif piégé reste linéaire.
  const piege = analyserRobots(`User-agent: *\nDisallow: /${'*a'.repeat(40)}b`).regles
  assert.ok(robotsAutorise(piege, `/${'a'.repeat(5000)}`))
})

test('robots.txt : Crawl-delay plafonné à 2 s, au-delà de 5 s l’origine est limitée', () => {
  const lent = analyserRobots('User-agent: *\nCrawl-delay: 10')
  assert.equal(lent.delaiMs, 2000)
  assert.equal(lent.limite, true)
  assert.equal(analyserRobots('User-agent: *\nCrawl-delay: 5').limite, false)
})

test('lecture : robots.txt lu une fois par origine, chemins interdits jamais demandés, en-têtes honnêtes', async () => {
  const web = toile({
    'https://exemple.fr/robots.txt': { corps: 'User-agent: *\nDisallow: /prive', entetes: TEXTE },
    'https://exemple.fr/contact': '<p>recrutement@exemple.fr</p>',
    'https://exemple.fr/mentions': '<p>SIREN 999 000 003</p>',
  })
  const { lecteur: l } = lecteur(web)
  const contact = await l.lire('https://exemple.fr/contact#formulaire')
  assert.deepEqual(contact, { ok: true, url: 'https://exemple.fr/contact', statut: 200, type: 'html', texte: '<p>recrutement@exemple.fr</p>' })
  assert.equal((await l.lire('https://exemple.fr/mentions')).ok, true)
  assert.deepEqual(await l.lire('https://exemple.fr/prive/rh'), { ok: false, cause: 'robots' })
  assert.deepEqual(web.pages(), ['https://exemple.fr/robots.txt', 'https://exemple.fr/contact', 'https://exemple.fr/mentions'])
  for (const { init } of web.appels) {
    assert.equal(init.headers['User-Agent'], USER_AGENT)
    assert.ok(init.headers.Accept)
    assert.equal(init.redirect, 'manual')
    assert.ok(init.signal instanceof AbortSignal)
    assert.ok(!JSON.stringify(init.headers).includes('@'), 'aucune adresse dans les en-têtes')
  }
  assert.match(USER_AGENT, /SpontaoBot\/1\.0; \+https:\/\/.+\/robot\//)
  const octets = ['User-agent: *\nDisallow: /prive', '<p>recrutement@exemple.fr</p>', '<p>SIREN 999 000 003</p>']
    .reduce((total, corps) => total + new TextEncoder().encode(corps).byteLength, 0)
  assert.deepEqual(l.stats(), { requetes: 3, octets, causes: { robots: 1 }, hotes: 1, robotsInjoignables: 0 })
})

test('robots.txt absent (4xx) : tout est permis ; en panne (5xx) : tout est interdit (RFC 9309 §2.3.1.4)', async () => {
  const journal = []
  const web = toile({
    'https://absent.fr/contact': 'ok',
    'https://panne.fr/robots.txt': { statut: 503, corps: 'maintenance' },
    'https://panne.fr/contact': 'ok',
    'https://erreur.fr/robots.txt': { statut: 500, corps: 'boom' },
    'https://erreur.fr/contact': 'ok',
  })
  const { lecteur: l } = lecteur(web, { journaliser: (ligne) => journal.push(ligne) })
  assert.equal((await l.lire('https://absent.fr/contact')).ok, true)
  assert.deepEqual(await l.lire('https://panne.fr/contact'), { ok: false, cause: 'robots' })
  assert.deepEqual(await l.lire('https://erreur.fr/contact'), { ok: false, cause: 'robots' })
  assert.deepEqual(await l.lire('https://panne.fr/mentions-legales'), { ok: false, cause: 'robots' })
  assert.ok(!web.pages().some((url) => /(panne|erreur)\.fr\/(?!robots\.txt)/.test(url)), 'aucune page d’une origine en panne')
  assert.equal((await l.robots('https://absent.fr')).statut, 'absent')
  const panne = await l.robots('https://panne.fr/une/page')
  assert.equal(panne.statut, 'injoignable')
  assert.equal(panne.autorise('/contact'), false)
  assert.deepEqual(journal, [
    { evenement: 'robots_injoignable', origine: 'https://panne.fr', detail: 'http_503' },
    { evenement: 'robots_injoignable', origine: 'https://erreur.fr', detail: 'http_500' },
  ])
  assert.equal(l.stats().robotsInjoignables, 2)
})

test('robots.txt sans réponse ou réseau coupé : la page n’est pas demandée, pas de second délai', async () => {
  const muet = (init) => new Promise((_, rejeter) => init.signal.addEventListener('abort', () => rejeter(new Error('abort'))))
  const web = toile({
    'https://muet.fr/robots.txt': muet,
    'https://muet.fr/': 'accueil',
    'https://coupe.fr/robots.txt': () => {
      throw new TypeError('fetch failed')
    },
    'https://coupe.fr/': 'accueil',
  })
  const { lecteur: l } = lecteur(web, { timeoutMs: 15 })
  assert.deepEqual(await l.lire('https://muet.fr/'), { ok: false, cause: 'timeout' })
  assert.deepEqual(await l.lire('https://muet.fr/contact'), { ok: false, cause: 'timeout' })
  assert.deepEqual(await l.lire('https://coupe.fr/'), { ok: false, cause: 'reseau' })
  assert.deepEqual(web.pages(), ['https://muet.fr/robots.txt', 'https://coupe.fr/robots.txt'], 'robots.txt seul, une fois par origine')
  assert.equal(l.stats().requetes, 2)
  assert.equal((await l.robots('https://muet.fr')).autorise('/'), false)
})

test('sitemaps : seulement ceux que robots.txt déclare', async () => {
  const web = toile({
    'https://exemple.fr/robots.txt': { corps: 'Sitemap: https://exemple.fr/plan.xml\nUser-agent: *\nDisallow:', entetes: TEXTE },
    'https://exemple.fr/plan.xml': { corps: '<?xml version="1.0"?><urlset></urlset>', entetes: { 'content-type': 'application/xml' } },
  })
  const { lecteur: l } = lecteur(web)
  assert.deepEqual(await l.sitemaps('https://exemple.fr'), ['https://exemple.fr/plan.xml'])
  assert.deepEqual(await l.sitemaps('https://autre.fr'), [])
  assert.equal((await l.lire('https://exemple.fr/plan.xml')).cause, 'non_html', 'un plan n’est pas une page')
  const plan = await l.lire('https://exemple.fr/plan.xml', { types: ['xml'] })
  assert.equal(plan.type, 'xml')
  const regles = await l.robots('https://exemple.fr')
  assert.equal(regles.autorise('/contact'), true)
})

test('Crawl-delay honoré par hôte ; au-delà de 5 s, trois pages au plus', async () => {
  const web = toile({
    'https://lent.fr/robots.txt': { corps: 'User-agent: *\nCrawl-delay: 1', entetes: TEXTE },
    'https://lent.fr/a': 'a',
    'https://lent.fr/b': 'b',
    'https://tres-lent.fr/robots.txt': { corps: 'User-agent: SpontaoBot\nCrawl-delay: 30', entetes: TEXTE },
    ...Object.fromEntries(['a', 'b', 'c', 'd'].map((page) => [`https://tres-lent.fr/${page}`, page])),
  })
  const { temps, lecteur: l } = lecteur(web)
  await l.lire('https://lent.fr/a')
  await l.lire('https://lent.fr/b')
  assert.deepEqual(temps.attentes, [1000, 1000])
  temps.attentes.length = 0
  const lues = []
  for (const page of ['a', 'b', 'c', 'd']) lues.push(await l.lire(`https://tres-lent.fr/${page}`))
  assert.deepEqual(lues.map((lue) => lue.ok || lue.cause), [true, true, true, 'budget'])
  assert.deepEqual(temps.attentes, [2000, 2000, 2000], 'plafonné à 2 s')
  assert.ok(!web.pages().includes('https://tres-lent.fr/d'), 'la quatrième page n’est pas demandée')
})

test('politesse : une pause entre deux requêtes au même hôte, aucune entre hôtes différents', async () => {
  const web = toile({ 'https://a.fr/1': 'un', 'https://a.fr/2': 'deux', 'https://b.fr/1': 'trois' })
  const { temps, lecteur: l } = lecteur(web)
  await l.lire('https://a.fr/1')
  await l.lire('https://b.fr/1')
  await l.lire('https://a.fr/2')
  // robots.txt puis page : 250 ms sur a.fr, autant sur b.fr ; a.fr/2 n'attend
  // pas, le temps passé sur b.fr l'a déjà espacé.
  assert.deepEqual(temps.attentes, [250, 250])
  assert.equal(l.stats().hotes, 2)
})

test('politesse : les lectures parallèles d’un même hôte passent une à une', async () => {
  let enCours = 0
  let auPlus = 0
  const web = toile({})
  const { lecteur: l } = lecteur({
    ...web,
    fetchImplementation: async (url) => {
      enCours += 1
      auPlus = Math.max(auPlus, enCours)
      await new Promise((resoudre) => setTimeout(resoudre, 2))
      enCours -= 1
      return String(url).endsWith('robots.txt') ? new Response(null, { status: 404 }) : new Response('p', { headers: HTML })
    },
  })
  const lues = await Promise.all(['1', '2', '3', '4'].map((n) => l.lire(`https://a.fr/${n}`)))
  assert.ok(lues.every((lue) => lue.ok))
  assert.equal(auPlus, 1)
  assert.equal(l.stats().requetes, 5, 'robots.txt demandé une seule fois')
})

test('redirections : suivies à la main, boucle et chaîne trop longue refusées', async () => {
  const web = toile({
    'https://exemple.fr/ancien': redirection('/nouveau'),
    'https://exemple.fr/nouveau': redirection('https://www.exemple.fr/contact', 302),
    'https://www.exemple.fr/contact': 'contact',
    'https://exemple.fr/a': redirection('/b'),
    'https://exemple.fr/b': redirection('/a'),
    ...Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((n) => [`https://exemple.fr/c${n}`, redirection(`/c${n + 1}`)])),
  })
  const { lecteur: l } = lecteur(web)
  const suivie = await l.lire('https://exemple.fr/ancien')
  assert.equal(suivie.url, 'https://www.exemple.fr/contact')
  assert.ok(web.pages().includes('https://www.exemple.fr/robots.txt'), 'robots.txt de chaque origine traversée')
  assert.deepEqual(await l.lire('https://exemple.fr/a'), { ok: false, cause: 'redirections' })
  assert.deepEqual(await l.lire('https://exemple.fr/c0'), { ok: false, cause: 'redirections' })
  assert.ok(web.pages().includes('https://exemple.fr/c5'))
  assert.ok(!web.pages().includes('https://exemple.fr/c6'), 'cinq redirections au plus')
})

test('hôte privé : IP écrite, port, schéma, nom interne ou résolu vers le privé', async () => {
  const web = toile({
    'https://exemple.fr/vers-boucle': redirection('http://127.0.0.1/admin'),
    'https://exemple.fr/vers-interne': redirection('https://intranet.exemple.fr/'),
    'https://exemple.fr/vers-decimal': redirection('http://2130706433/'),
  }, { ips: { 'intranet.exemple.fr': ['10.0.0.5'], 'mixte.fr': ['93.184.216.34', '192.168.0.2'] } })
  const { lecteur: l } = lecteur(web)
  for (const url of [
    'http://127.0.0.1/',
    'http://[::1]/',
    'http://169.254.169.254/latest/meta-data/',
    'https://exemple.fr:8443/',
    'ftp://exemple.fr/',
    'file:///etc/passwd',
    'https://user:motdepasse@exemple.fr/',
    'http://localhost/',
    'http://serveur.local/',
    'pas une url',
    'https://mixte.fr/',
  ]) {
    assert.deepEqual(await l.lire(url), { ok: false, cause: 'hote_prive' }, url)
  }
  assert.equal(web.appels.length, 0, 'rien n’est parti')
  assert.deepEqual(await l.lire('https://exemple.fr/vers-boucle'), { ok: false, cause: 'hote_prive' })
  assert.deepEqual(await l.lire('https://exemple.fr/vers-interne'), { ok: false, cause: 'hote_prive' })
  assert.deepEqual(await l.lire('https://exemple.fr/vers-decimal'), { ok: false, cause: 'hote_prive' })
  assert.ok(!web.pages().some((url) => /intranet|127\.0\.0\.1/.test(url)))
  assert.ok(web.questionsDns.includes('intranet.exemple.fr'))
})

test('hôte inconnu du DNS : « reseau », sans requête', async () => {
  const web = toile({}, { ips: { 'disparu.fr': null } })
  const { lecteur: l } = lecteur(web)
  assert.deepEqual(await l.lire('https://disparu.fr/'), { ok: false, cause: 'reseau' })
  assert.equal(web.appels.length, 0)
})

test('403 ou 429 : « waf », et l’origine n’est plus jamais demandée', async () => {
  const web = toile({
    'https://garde.fr/contact': { statut: 403, corps: 'Forbidden' },
    'https://limite.fr/contact': { statut: 429, corps: 'Too Many Requests' },
    'https://ouvert.fr/contact': 'ok',
  })
  const { lecteur: l } = lecteur(web)
  assert.deepEqual(await l.lire('https://garde.fr/contact'), { ok: false, cause: 'waf' })
  const avant = web.appels.length
  assert.deepEqual(await l.lire('https://garde.fr/mentions-legales'), { ok: false, cause: 'waf' })
  assert.equal(web.appels.length, avant, 'pas de nouvelle tentative')
  assert.deepEqual(await l.lire('https://limite.fr/contact'), { ok: false, cause: 'waf' })
  assert.equal((await l.lire('https://ouvert.fr/contact')).ok, true)
  assert.equal(l.stats().causes.waf, 3)
})

test('lectures parallèles d’une origine qui refuse : une seule page demandée', async () => {
  const chemins = ['contact', 'mentions-legales', 'recrutement', 'nous-rejoindre']
  const web = toile(Object.fromEntries(chemins.map((chemin) => [`https://garde.fr/${chemin}`, { statut: 403, corps: 'Forbidden' }])))
  const { lecteur: l } = lecteur(web)
  const lues = await Promise.all(chemins.map((chemin) => l.lire(`https://garde.fr/${chemin}`)))
  assert.ok(lues.every((lue) => lue.cause === 'waf'))
  assert.deepEqual(web.pages(), ['https://garde.fr/robots.txt', 'https://garde.fr/contact'], 'les lectures en file ne partent plus')
})

test('lectures parallèles : le budget global est revérifié après la pause', async () => {
  const hotes = ['a.fr', 'b.fr', 'c.fr']
  const web = toile(Object.fromEntries(hotes.flatMap((hote) => [[`https://${hote}/1`, 'un'], [`https://${hote}/2`, 'deux']])))
  // Horloge figée et pause qui rend la main à la boucle : les trois lectures
  // passent le premier contrôle avant qu'aucune n'envoie.
  const l = creerLecteur({
    fetchImplementation: web.fetchImplementation,
    resolveur: web.resolveur,
    maintenant: () => 0,
    attendre: () => new Promise((resoudre) => setTimeout(resoudre, 1)),
    requetesMax: 7,
  })
  await Promise.all(hotes.map((hote) => l.lire(`https://${hote}/1`)))
  assert.equal(l.stats().requetes, 6)
  const secondes = await Promise.all(hotes.map((hote) => l.lire(`https://${hote}/2`)))
  assert.equal(l.stats().requetes, 7)
  assert.deepEqual(secondes.map((lue) => lue.ok || lue.cause).sort(), ['budget', 'budget', true].sort())
})

test('403 sur robots.txt : le site refuse les robots, rien d’autre n’est demandé', async () => {
  const web = toile({
    'https://pare-feu.fr/robots.txt': { statut: 403, corps: 'Forbidden' },
    'https://pare-feu.fr/contact': 'contact@pare-feu.fr',
  })
  const { lecteur: l } = lecteur(web)
  assert.deepEqual(await l.lire('https://pare-feu.fr/contact'), { ok: false, cause: 'waf' })
  assert.deepEqual(web.pages(), ['https://pare-feu.fr/robots.txt'])
  assert.equal((await l.robots('https://pare-feu.fr')).autorise('/contact'), false)
})

test('robots.txt démesuré : ses 500 premiers Kio sont lus et appliqués', async () => {
  const web = toile({
    'https://grand-site.fr/robots.txt': () => new Response('User-agent: *\nDisallow: /', {
      headers: { ...TEXTE, 'content-length': String(3 * 1024 * 1024) },
    }),
    'https://grand-site.fr/contact': 'contact',
  })
  const { lecteur: l } = lecteur(web)
  assert.deepEqual(await l.lire('https://grand-site.fr/contact'), { ok: false, cause: 'robots' })
  assert.ok(!web.pages().includes('https://grand-site.fr/contact'))
})

test('domaines exclus à leur demande : ni DNS ni requête, même au bout d’une redirection', async () => {
  const web = toile({
    'https://ailleurs.fr/vers-exclu': redirection('https://www.exclu.fr/contact'),
    'https://pas-exclu.fr/contact': 'ok',
  })
  const { lecteur: l } = lecteur(web, { domainesExclus: ['Exclu.FR.', 'https://www.autre-exclu.fr/'] })
  for (const url of ['https://exclu.fr/contact', 'http://recrutement.exclu.fr/', 'https://autre-exclu.fr/mentions']) {
    assert.deepEqual(await l.lire(url), { ok: false, cause: 'robots' }, url)
  }
  assert.deepEqual(await l.lire('https://ailleurs.fr/vers-exclu'), { ok: false, cause: 'robots' })
  assert.equal((await l.lire('https://pas-exclu.fr/contact')).ok, true, 'un suffixe de nom n’est pas un sous-domaine')
  assert.equal((await l.robots('https://exclu.fr')).autorise('/'), false)
  const touches = [...web.pages().map((url) => new URL(url).hostname), ...web.questionsDns]
  assert.ok(!touches.some((hote) => /(^|\.)(autre-)?exclu\.fr$/.test(hote)), touches.join(' '))
})

test('refus mémorisés d’une recherche à l’autre : refusConnus et surRefus', async () => {
  const web = toile({
    'https://garde.fr/contact': { statut: 403, corps: 'Forbidden' },
    'https://defi.fr/contact': '<html><head><title>Just a moment...</title></head></html>',
    'https://ouvert.fr/contact': 'ok',
  })
  const consultees = []
  const notes = []
  const { lecteur: l } = lecteur(web, {
    refusConnus: async (origine) => {
      consultees.push(origine)
      return origine === 'https://deja-refuse.fr'
    },
    surRefus: (refus) => notes.push(refus),
  })
  assert.deepEqual(await l.lire('https://deja-refuse.fr/contact'), { ok: false, cause: 'waf' })
  assert.deepEqual(await l.lire('https://deja-refuse.fr/mentions'), { ok: false, cause: 'waf' })
  assert.equal((await l.robots('https://deja-refuse.fr')).autorise('/'), false)
  assert.equal(web.appels.length, 0, 'un refus connu n’est pas redemandé, pas même robots.txt')
  assert.equal(web.questionsDns.length, 0)
  assert.equal((await l.lire('https://garde.fr/contact')).cause, 'waf')
  assert.equal((await l.lire('https://garde.fr/mentions')).cause, 'waf')
  assert.equal((await l.lire('https://defi.fr/contact')).cause, 'waf')
  assert.equal((await l.lire('https://ouvert.fr/contact')).ok, true)
  assert.deepEqual(notes, [
    { origine: 'https://garde.fr', cause: 'waf', detail: 'http_403' },
    { origine: 'https://defi.fr', cause: 'waf', detail: 'defi' },
  ], 'un seul signalement par origine, aucun pour un refus déjà connu')
  assert.deepEqual(consultees, ['https://deja-refuse.fr', 'https://garde.fr', 'https://defi.fr', 'https://ouvert.fr'], 'une question par origine')

  // Une mémoire en panne ne bloque pas la lecture et ne laisse aucune promesse rejetée.
  const panne = toile({ 'https://ouvert.fr/contact': 'ok', 'https://garde.fr/contact': { statut: 403, corps: 'x' } })
  const { lecteur: l2 } = lecteur(panne, {
    refusConnus: async () => {
      throw new Error('base indisponible')
    },
    surRefus: async () => {
      throw new Error('base indisponible')
    },
  })
  assert.equal((await l2.lire('https://ouvert.fr/contact')).ok, true)
  assert.equal((await l2.lire('https://garde.fr/contact')).cause, 'waf')
})

test('échéance : une résolution DNS lente ne la repousse pas', async () => {
  const jamais = () => new Promise(() => {})
  const l = creerLecteur({
    fetchImplementation: async () => {
      throw new Error('aucune requête ne doit partir')
    },
    resolveur: { a: jamais, aaaa: jamais },
    echeanceMs: 30,
  })
  const debut = Date.now()
  assert.deepEqual(await l.lire('https://lent.fr/contact'), { ok: false, cause: 'echeance' })
  assert.ok(Date.now() - debut < 1000)
  assert.equal(l.stats().requetes, 0)
})

test('pages de défi : « waf » ; un simple reCAPTCHA de formulaire ne l’est pas', async () => {
  const web = toile({
    'https://cf.fr/contact': '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>',
    'https://entete.fr/contact': { statut: 403, corps: 'x', entetes: { ...HTML, 'cf-mitigated': 'challenge' } },
    'https://sg.fr/contact': { statut: 202, corps: '<meta http-equiv="refresh" content="0;/.well-known/sgcaptcha/?r=%2F">' },
    'https://formulaire.fr/contact': '<title>Contact</title><form><div class="g-recaptcha"></div></form> contact@formulaire.fr',
    'https://attente.fr/contact': '<html><head><title>Un instant…</title></head><body></body></html>',
    'https://fleuriste.fr/contact': '<title>Un instant de bonheur</title> contact@fleuriste.fr',
    'https://imperva.fr/contact': '<title>Contact</title><script src="/_Incapsula_Resource?SWJIYLWA=x"></script>',
  })
  const { lecteur: l } = lecteur(web)
  assert.equal((await l.lire('https://cf.fr/contact')).cause, 'waf')
  assert.equal((await l.lire('https://entete.fr/contact')).cause, 'waf')
  assert.equal((await l.lire('https://sg.fr/contact')).cause, 'waf')
  assert.equal((await l.lire('https://formulaire.fr/contact')).ok, true)
  assert.equal((await l.lire('https://attente.fr/contact')).cause, 'waf')
  assert.equal((await l.lire('https://fleuriste.fr/contact')).ok, true, 'un titre qui commence pareil n’est pas un défi')
  assert.equal((await l.lire('https://imperva.fr/contact')).ok, true, 'le script injecté dans une page ordinaire n’est pas un défi')
})

test('taille : flux coupé au plafond, Content-Length démesuré jamais lu', async () => {
  let tire = 0
  const web = toile({
    'https://exemple.fr/infini': () => new Response(new ReadableStream({
      pull(controle) {
        controle.enqueue(new TextEncoder().encode('a'.repeat(100)))
      },
    }), { headers: HTML }),
    'https://exemple.fr/geant': () => new Response(new ReadableStream({
      pull(controle) {
        tire += 1
        controle.enqueue(new Uint8Array(100))
      },
    }, { highWaterMark: 0 }), { headers: { ...HTML, 'content-length': '2501' } }),
  })
  const { lecteur: l } = lecteur(web, { tailleMax: 500 })
  const coupee = await l.lire('https://exemple.fr/infini')
  assert.equal(coupee.ok, true)
  assert.equal(coupee.texte.length, 500)
  assert.equal(coupee.tronque, true)
  const octetsAvant = l.stats().octets
  assert.deepEqual(await l.lire('https://exemple.fr/geant'), { ok: false, cause: 'trop_gros' })
  assert.equal(l.stats().octets, octetsAvant)
  assert.equal(tire, 0)
})

test('types : PDF refusé, texte brut sur demande, type absent reniflé, jeu de caractères respecté', async () => {
  const latin1 = Uint8Array.from([...'<p>Société Générale</p>'].map((c) => c.charCodeAt(0)))
  const web = toile({
    'https://exemple.fr/plaquette': { corps: '%PDF-1.7', entetes: { 'content-type': 'application/pdf' } },
    'https://exemple.fr/humains.txt': { corps: 'Équipe : contact@exemple.fr', entetes: TEXTE },
    'https://exemple.fr/sans-type': () => new Response(new TextEncoder().encode('<!DOCTYPE html><html><p>ok</p></html>')),
    'https://exemple.fr/latin1': () => new Response(latin1, { headers: { 'content-type': 'text/html; charset=ISO-8859-1' } }),
    'https://exemple.fr/meta': () => new Response(Uint8Array.from([...'<meta charset="windows-1252"><p>\xe9t\xe9</p>'].map((c) => c.charCodeAt(0)))),
  })
  const { lecteur: l } = lecteur(web)
  assert.deepEqual(await l.lire('https://exemple.fr/plaquette'), { ok: false, cause: 'non_html' })
  assert.equal((await l.lire('https://exemple.fr/humains.txt')).cause, 'non_html')
  assert.equal((await l.lire('https://exemple.fr/humains.txt', { types: ['html', 'texte'] })).type, 'texte')
  assert.equal((await l.lire('https://exemple.fr/sans-type')).type, 'html')
  assert.equal((await l.lire('https://exemple.fr/latin1')).texte, '<p>Société Générale</p>')
  assert.match((await l.lire('https://exemple.fr/meta')).texte, /été<\/p>$/)
})

test('erreur HTTP : « http » ; délai dépassé : « timeout » ; panne : « reseau »', async () => {
  const web = toile({
    'https://exemple.fr/erreur': { statut: 500, corps: 'boom' },
    'https://exemple.fr/sans-location': { statut: 302, corps: null, entetes: {} },
    'https://exemple.fr/lente': (init) => new Promise((_, rejeter) => init.signal.addEventListener('abort', () => rejeter(new Error('abort')))),
    'https://exemple.fr/coupee': () => {
      throw new TypeError('fetch failed')
    },
  })
  const { lecteur: l } = lecteur(web, { timeoutMs: 15 })
  assert.equal((await l.lire('https://exemple.fr/erreur')).cause, 'http')
  assert.equal((await l.lire('https://exemple.fr/sans-location')).cause, 'http')
  assert.equal((await l.lire('https://exemple.fr/lente')).cause, 'timeout')
  assert.equal((await l.lire('https://exemple.fr/coupee')).cause, 'reseau')
  assert.deepEqual(l.stats().causes, { http: 2, timeout: 1, reseau: 1 })
})

test('budget global, plafond par hôte et échéance, sur une horloge factice', async () => {
  const pages = (hote) => ['1', '2', '3'].map((n) => `https://${hote}/${n}`)
  const rapide = toile(Object.fromEntries([...pages('a.fr'), ...pages('b.fr')].map((url) => [url, 'ok'])))
  const { lecteur: budget } = lecteur(rapide, { requetesMax: 3 })
  assert.equal((await budget.lire('https://a.fr/1')).ok, true)
  assert.equal((await budget.lire('https://a.fr/2')).ok, true)
  assert.deepEqual(await budget.lire('https://a.fr/3'), { ok: false, cause: 'budget' })
  assert.deepEqual(await budget.lire('https://b.fr/1'), { ok: false, cause: 'budget' })
  assert.equal(budget.stats().requetes, 3)

  const parHote = toile(Object.fromEntries([...pages('a.fr'), ...pages('b.fr')].map((url) => [url, 'ok'])))
  const { lecteur: hote } = lecteur(parHote, { parHoteMax: 2 })
  assert.equal((await hote.lire('https://a.fr/1')).ok, true)
  assert.equal((await hote.lire('https://a.fr/2')).cause, 'budget')
  assert.equal((await hote.lire('https://b.fr/1')).ok, true, 'un autre hôte a son propre plafond')

  const { temps, lecteur: echeance } = lecteur(toile({ 'https://a.fr/1': 'ok', 'https://a.fr/2': 'ok' }), { echeanceMs: 1000 })
  assert.equal((await echeance.lire('https://a.fr/1')).ok, true)
  temps.avancer(1000)
  assert.deepEqual(await echeance.lire('https://a.fr/2'), { ok: false, cause: 'echeance' })

  // Une pause qui dépasserait l'échéance n'est pas faite.
  const { temps: court, lecteur: serre } = lecteur(toile({ 'https://a.fr/1': 'ok', 'https://a.fr/2': 'ok' }), { echeanceMs: 300 })
  assert.equal((await serre.lire('https://a.fr/1')).ok, true)
  assert.deepEqual(await serre.lire('https://a.fr/2'), { ok: false, cause: 'echeance' })
  assert.deepEqual(court.attentes, [250])
})

test('le lecteur exige un résolveur DNS', () => {
  assert.throws(() => creerLecteur({ fetchImplementation: async () => null }), /Résolveur DNS absent/)
})

test('nettoyerHtml : scripts, styles et commentaires retirés, JSON-LD gardé', () => {
  const html = [
    '<head><STYLE>.a{}</STYLE><script src="x.js"></script>',
    '<script type="application/ld+json">{"email":"contact@exemple.fr"}</script>',
    '<script>var faux = "piege@exemple.fr"</script></head>',
    '<!-- ancien : vieux@exemple.fr --><p>rh@exemple.fr</p>',
    '<span data-cfemail="abc">[email protected]</span>',
    '<noscript>visible@exemple.fr</noscript>',
    '<script>jamais fermé ancien@exemple.fr',
  ].join('')
  const propre = nettoyerHtml(html)
  assert.ok(propre.includes('<script type="application/ld+json">{"email":"contact@exemple.fr"}</script>'))
  assert.ok(propre.includes('<p>rh@exemple.fr</p>'))
  assert.ok(propre.includes('data-cfemail="abc"'))
  assert.ok(propre.includes('visible@exemple.fr'))
  for (const absent of ['piege@', 'vieux@', 'ancien@', '.a{}', 'x.js']) assert.ok(!propre.includes(absent), absent)
  assert.equal(nettoyerHtml('<scripts>garde</scripts>'), '<scripts>garde</scripts>')
  assert.equal(nettoyerHtml(''), '')
  assert.equal(nettoyerHtml(null), '')
})

test('nettoyerHtml : linéaire sur une page piégée', () => {
  const pieges = [
    '<script> '.repeat(20_000) + '<style '.repeat(20_000) + '<!--'.repeat(20_000),
    // Fermetures sans chevron : chacune relançait une recherche jusqu'au bout du texte.
    '<script>' + '</script'.repeat(40_000),
    '<style>' + '</style'.repeat(50_000),
    '<script>' + '</script '.repeat(40_000),
  ]
  for (const piege of pieges) {
    // Meilleur de trois essais au plus (aide-duree.mjs) : robuste à la charge.
    const { duree } = chronometre(() => nettoyerHtml(piege), 300)
    assert.ok(duree < 300, piege.slice(0, 20))
  }
  assert.equal(nettoyerHtml('a<script>x</script\n>b<style>y</STYLE >c'), 'a b c')
  assert.equal(nettoyerHtml('a<script>x</scripts>y</script>b'), 'a b', '« </scripts> » ne ferme pas')
})
