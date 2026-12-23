import assert from 'node:assert/strict'
import test from 'node:test'
import {
  chezUnHebergeur,
  creerResolveurDns,
  domaineEnregistrable,
  fournisseurMessagerie,
  ipPublique,
  resoudreMxDepuis,
} from '../functions/_shared/dns.mjs'

// Faux DNS sur HTTPS : `reponses(fournisseur, nom, type)` renvoie la charge
// JSON, 'pendre' pour ne jamais répondre, ou lève.
function doh(reponses) {
  const appels = []
  const fetchImplementation = async (url, init) => {
    const adresse = new URL(String(url))
    const fournisseur = adresse.hostname === 'cloudflare-dns.com' ? 'cloudflare' : adresse.hostname === 'dns.google' ? 'google' : 'autre'
    const nom = adresse.searchParams.get('name')
    const type = adresse.searchParams.get('type')
    appels.push({ fournisseur, nom, type, accept: init?.headers?.Accept })
    const charge = reponses(fournisseur, nom, type)
    if (charge === 'pendre') {
      return new Promise((_, rejeter) => init.signal.addEventListener('abort', () => rejeter(new Error('abort'))))
    }
    return { ok: true, status: 200, json: async () => charge }
  }
  return { fetchImplementation, appels }
}

test('DoH Cloudflare : MX triés, en minuscules, sans point final ; CNAME ignoré', async () => {
  const { fetchImplementation, appels } = doh(() => ({
    Status: 0,
    Answer: [
      { name: 'exemple.fr.', type: 5, data: 'alias.exemple.fr.' },
      { name: 'exemple.fr.', type: 15, data: '20 MX2.Exemple.fr.' },
      { name: 'exemple.fr.', type: 15, data: '10 mx1.exemple.fr.' },
    ],
  }))
  const resolveur = creerResolveurDns({ fetchImplementation })
  assert.deepEqual(await resolveur.mx('Exemple.FR.'), {
    statut: 'ok',
    valeurs: [{ exchange: 'mx1.exemple.fr', priority: 10 }, { exchange: 'mx2.exemple.fr', priority: 20 }],
  })
  assert.deepEqual(appels, [{ fournisseur: 'cloudflare', nom: 'exemple.fr', type: 'MX', accept: 'application/dns-json' }])
})

test('DoH : A et AAAA ne gardent que les lignes de leur type', async () => {
  const { fetchImplementation } = doh((_, nom, type) => (type === 'A'
    ? { Status: 0, Answer: [{ type: 5, data: 'cdn.exemple.net.' }, { type: 1, data: '93.184.216.34' }] }
    : { Status: 0, Answer: [{ type: 28, data: '2606:2800:220:1:248:1893:25c8:1946' }] }))
  const resolveur = creerResolveurDns({ fetchImplementation })
  assert.deepEqual(await resolveur.a('exemple.fr'), { statut: 'ok', valeurs: ['93.184.216.34'] })
  assert.deepEqual(await resolveur.aaaa('exemple.fr'), { statut: 'ok', valeurs: ['2606:2800:220:1:248:1893:25c8:1946'] })
})

test('NXDOMAIN, nom sans enregistrement et MX nul se distinguent', async () => {
  const { fetchImplementation, appels } = doh((_, nom) => {
    if (nom === 'inexistant.fr') return { Status: 3 }
    if (nom === 'sans-mx.fr') return { Status: 0 }
    return { Status: 0, Answer: [{ type: 15, data: '0 .' }] }
  })
  const resolveur = creerResolveurDns({ fetchImplementation })
  assert.deepEqual(await resolveur.mx('inexistant.fr'), { statut: 'nxdomain', valeurs: [] })
  assert.deepEqual(await resolveur.mx('sans-mx.fr'), { statut: 'vide', valeurs: [] })
  assert.deepEqual(await resolveur.mx('refuse-le-courrier.fr'), { statut: 'vide', valeurs: [] })
  assert.ok(appels.every((appel) => appel.fournisseur === 'cloudflare'), 'une réponse nette ne va pas chez Google')
})

test('Cloudflare en SERVFAIL : Google répond', async () => {
  const { fetchImplementation, appels } = doh((fournisseur) => (fournisseur === 'cloudflare'
    ? { Status: 2 }
    : { Status: 0, Answer: [{ type: 15, data: '1 aspmx.l.google.com.' }] }))
  const resolveur = creerResolveurDns({ fetchImplementation })
  assert.deepEqual((await resolveur.mx('exemple.fr')).valeurs, [{ exchange: 'aspmx.l.google.com', priority: 1 }])
  assert.deepEqual(appels.map((appel) => appel.fournisseur), ['cloudflare', 'google'])
})

test('délai dépassé : fournisseur suivant, puis « echec »', async () => {
  const { fetchImplementation, appels } = doh(() => 'pendre')
  const resolveur = creerResolveurDns({ fetchImplementation, timeoutMs: 10 })
  assert.deepEqual(await resolveur.mx('lent.fr'), { statut: 'echec', valeurs: [] })
  assert.deepEqual(appels.map((appel) => appel.fournisseur), ['cloudflare', 'google'])

  const { fetchImplementation: secours } = doh((fournisseur) => (fournisseur === 'cloudflare'
    ? 'pendre'
    : { Status: 0, Answer: [{ type: 1, data: '1.1.1.1' }] }))
  assert.equal((await creerResolveurDns({ fetchImplementation: secours, timeoutMs: 10 }).a('lent.fr')).statut, 'ok')
})

test('mémoire : même nom et même type, une seule requête, même en parallèle', async () => {
  const { fetchImplementation, appels } = doh(() => ({ Status: 0, Answer: [{ type: 15, data: '10 mx.exemple.fr.' }] }))
  const resolveur = creerResolveurDns({ fetchImplementation })
  const [un, deux] = await Promise.all([resolveur.mx('exemple.fr'), resolveur.mx('EXEMPLE.fr.')])
  assert.deepEqual(un, deux)
  await resolveur.mx('exemple.fr')
  assert.equal(appels.length, 1)
  await resolveur.a('exemple.fr')
  assert.equal(appels.length, 2, 'un autre type est une autre question')
})

test('résolveur natif d’abord ; ENOTFOUND de Node = nxdomain ; panne = DoH', async () => {
  const { fetchImplementation, appels } = doh(() => ({ Status: 0, Answer: [{ type: 15, data: '10 mx.doh.fr.' }] }))
  const questions = []
  const natif = async (nom, type) => {
    questions.push(`${type} ${nom}`)
    if (nom === 'natif.fr') return [{ exchange: 'MX.natif.fr.', preference: 5 }]
    if (nom === 'noeud.fr') throw Object.assign(new Error('queryMx ENOTFOUND noeud.fr'), { code: 'ENOTFOUND' })
    if (nom === 'sans-donnees.fr') throw Object.assign(new Error('queryMx ENODATA'), { code: 'ENODATA' })
    throw new Error('connexion refusée')
  }
  const resolveur = creerResolveurDns({ fetchImplementation, natif })
  assert.deepEqual(await resolveur.mx('natif.fr'), { statut: 'ok', valeurs: [{ exchange: 'mx.natif.fr', priority: 5 }] })
  assert.equal((await resolveur.mx('noeud.fr')).statut, 'nxdomain')
  assert.equal((await resolveur.mx('sans-donnees.fr')).statut, 'vide')
  assert.equal(appels.length, 0)
  assert.deepEqual((await resolveur.mx('panne.fr')).valeurs, [{ exchange: 'mx.doh.fr', priority: 10 }])
  assert.equal(appels.length, 1)
  assert.deepEqual(questions, ['MX natif.fr', 'MX noeud.fr', 'MX sans-donnees.fr', 'MX panne.fr'])
})

test('NotFound de Deno ne dit pas si le nom existe : le DoH tranche, sinon « vide »', async () => {
  const { fetchImplementation, appels } = doh((_, nom) => {
    if (nom === 'absent.fr') return { Status: 3 }
    if (nom === 'monentreprise.fr') return { Status: 0 }
    return 'pendre'
  })
  // Message de Deno.resolveDns, identique pour NXDOMAIN et pour un nom sans enregistrement.
  const natif = async (nom, type) => {
    throw Object.assign(new Error(`no record found for Query { name: Name("${nom}."), query_type: ${type}, query_class: IN }`), { name: 'NotFound' })
  }
  const resolveur = creerResolveurDns({ fetchImplementation, natif, timeoutMs: 10 })
  assert.deepEqual(await resolveur.a('absent.fr'), { statut: 'nxdomain', valeurs: [] })
  assert.deepEqual(await resolveur.a('monentreprise.fr'), { statut: 'vide', valeurs: [] }, 'sans A à l’apex, le nom existe : www reste à essayer')
  assert.deepEqual(await resolveur.mx('muet.fr'), { statut: 'vide', valeurs: [] }, 'DoH muet : aucun MX, sans rien affirmer du nom')
  assert.deepEqual(appels.map((appel) => `${appel.fournisseur} ${appel.nom}`), [
    'cloudflare absent.fr', 'cloudflare monentreprise.fr', 'cloudflare muet.fr', 'google muet.fr',
  ])
  assert.deepEqual(await resoudreMxDepuis(resolveur)('muet.fr'), [])
})

test('un natif qui ne répond pas passe la main au DoH', async () => {
  const { fetchImplementation, appels } = doh(() => ({ Status: 0, Answer: [{ type: 1, data: '8.8.8.8' }] }))
  const natif = () => new Promise(() => {})
  const resolveur = creerResolveurDns({ fetchImplementation, natif, timeoutMs: 10 })
  assert.deepEqual(await resolveur.a('exemple.fr'), { statut: 'ok', valeurs: ['8.8.8.8'] })
  assert.equal(appels.length, 1)
})

test('un nom impossible ne part pas sur le réseau', async () => {
  const { fetchImplementation, appels } = doh(() => ({ Status: 0 }))
  const resolveur = creerResolveurDns({ fetchImplementation })
  for (const nom of ['', 'localhost', '127.0.0.1', 'a b.fr', 'x@y.fr', '-debut.fr', `${'a'.repeat(64)}.fr`]) {
    assert.equal((await resolveur.mx(nom)).statut, 'nxdomain', nom)
  }
  assert.equal(appels.length, 0)
})

test('nom accentué interrogé en punycode', async () => {
  const { fetchImplementation, appels } = doh(() => ({ Status: 0, Answer: [{ type: 15, data: '10 mx.xn--caf-dma.fr.' }] }))
  await creerResolveurDns({ fetchImplementation }).mx('café.fr')
  assert.equal(appels[0].nom, 'xn--caf-dma.fr')
})

test('compatibilité v1 : liste des MX, vide sans courrier, erreur sans réponse', async () => {
  const faux = {
    mx: async (domaine) => ({
      'ok.fr': { statut: 'ok', valeurs: [{ exchange: 'mx.ok.fr', priority: 10 }] },
      'nx.fr': { statut: 'nxdomain', valeurs: [] },
      'vide.fr': { statut: 'vide', valeurs: [] },
    })[domaine] || { statut: 'echec', valeurs: [] },
  }
  const resoudreMx = resoudreMxDepuis(faux)
  assert.deepEqual(await resoudreMx('ok.fr'), [{ exchange: 'mx.ok.fr', priority: 10 }])
  assert.deepEqual(await resoudreMx('nx.fr'), [])
  assert.deepEqual(await resoudreMx('vide.fr'), [])
  await assert.rejects(resoudreMx('panne.fr'), /dns_echec/)
})

test('ipPublique : seul Internet est public, le reste et l’illisible non', () => {
  const table = {
    '8.8.8.8': true,
    '93.184.216.34': true,
    '100.63.255.255': true,
    '100.128.0.1': true,
    '172.32.0.1': true,
    '0.0.0.0': false,
    '10.0.0.5': false,
    '100.64.0.1': false,
    '100.127.255.254': false,
    '127.0.0.1': false,
    '169.254.169.254': false,
    '172.16.0.1': false,
    '172.31.255.255': false,
    '192.168.1.1': false,
    '192.0.2.10': false,
    '198.18.0.1': false,
    '224.0.0.1': false,
    '240.0.0.1': false,
    '255.255.255.255': false,
    '010.0.0.1': false,
    '1.2.3': false,
    '256.1.1.1': false,
    '2606:4700:4700::1111': true,
    '2001:4860:4860::8888': true,
    '[2a00:1450:4007:80e::200e]': true,
    '::': false,
    '::1': false,
    'fc00::1': false,
    'fd12:3456::1': false,
    'fe80::1': false,
    'fe80::1%eth0': false,
    'ff02::1': false,
    '2001:db8::1': false,
    '::ffff:10.0.0.1': false,
    '::ffff:127.0.0.1': false,
    '::ffff:8.8.8.8': true,
    '::ffff:0a00:0001': false,
    '64:ff9b::192.168.0.1': false,
    '2002:c0a8:0101::1': false,
    '1::2::3': false,
    'exemple.fr': false,
    '': false,
    'null': false,
  }
  for (const [ip, attendu] of Object.entries(table)) assert.equal(ipPublique(ip), attendu, ip)
  assert.equal(ipPublique(undefined), false)
})

test('fournisseurMessagerie : d’après le MX principal', () => {
  const cas = [
    [['aspmx.l.google.com', 'alt1.aspmx.l.google.com'], 'google'],
    [['smtp.google.com.'], 'google'],
    [['exemple-fr.mail.protection.outlook.com'], 'microsoft'],
    [['mx1.mail.ovh.net', 'mx2.mail.ovh.net'], 'ovh'],
    [['mx00.ionos.fr'], 'ionos'],
    [['mx00.kundenserver.de'], 'ionos'],
    [['spool.mail.gandi.net'], 'gandi'],
    [['smtp-in.orange.fr'], 'orange'],
    [['serveur12.o2switch.net'], 'o2switch'],
    [['mx1.hostinger.com'], 'hostinger'],
    [['eu-smtp-inbound-1.mimecast.com'], 'passerelle'],
    [['mx0a-00123.pphosted.com'], 'passerelle'],
    [['d123.ess.barracudanetworks.com'], 'passerelle'],
    [['mx.exemple.iphmx.com'], 'passerelle'],
    [['mx1.exemple.fr'], 'autre'],
    [[], 'aucun'],
    [['.'], 'aucun'],
  ]
  for (const [hotes, attendu] of cas) assert.equal(fournisseurMessagerie(hotes), attendu, hotes.join(','))
  // Objets du résolveur : la priorité décide, pas l'ordre du tableau.
  assert.equal(fournisseurMessagerie([
    { exchange: 'secours.mimecast.com', priority: 20 },
    { exchange: 'aspmx.l.google.com', priority: 1 },
  ]), 'google')
  assert.equal(fournisseurMessagerie(null), 'aucun')
})

test('domaineEnregistrable : eTLD+1 avec les suffixes français', () => {
  const cas = {
    'www.toulon.marque.fr': 'marque.fr',
    'marque.fr': 'marque.fr',
    'WWW.Marque.FR.': 'marque.fr',
    'club-de-foot.asso.fr': 'club-de-foot.asso.fr',
    'www.club.asso.fr': 'club.asso.fr',
    'recrutement.club.asso.fr': 'club.asso.fr',
    'asso.fr': null,
    'education.gouv.fr': 'education.gouv.fr',
    'www.bbc.co.uk': 'bbc.co.uk',
    'news.bbc.co.uk': 'bbc.co.uk',
    'shop.exemple.com.au': 'exemple.com.au',
    'boulangerie.bzh': 'boulangerie.bzh',
    'jobs.boutique.paris': 'boutique.paris',
    'monsite.wixsite.com': 'monsite.wixsite.com',
    'https://www.exemple.fr/contact': 'exemple.fr',
    'fr': null,
    '192.168.1.1': null,
    '[::1]': null,
    '::1': null,
    '': null,
    'pas un domaine': null,
  }
  for (const [hote, attendu] of Object.entries(cas)) assert.equal(domaineEnregistrable(hote), attendu, hote)
})

test('hébergeurs partagés : chaque client a son domaine, sans sous-domaines à sonder', () => {
  // Constructeurs relevés par la relecture : sans eux, « dupont.odoo.com » et
  // « recrutement.odoo.com » (un autre client, sous DNS joker) partageaient odoo.com.
  for (const hote of ['dupont.odoo.com', 'dupont.sitew.fr', 'dupont.sitew.com', 'dupont.wifeo.com', 'dupont.webador.fr',
    'dupont.hs-sites.com', 'dupont.systeme.io', 'dupont.tilda.ws', 'dupont.123siteweb.fr', 'dupont.eklablog.com']) {
    assert.equal(domaineEnregistrable(hote), hote, hote)
    assert.equal(domaineEnregistrable(`recrutement.${hote}`), hote, hote)
    assert.equal(chezUnHebergeur(hote), true, hote)
  }
  assert.notEqual(domaineEnregistrable('dupont.odoo.com'), domaineEnregistrable('recrutement.odoo.com'))
  assert.equal(domaineEnregistrable('odoo.com'), null)
  for (const hote of ['dupontetfils.fr', 'www.dupontetfils.fr', 'club.asso.fr', 'bbc.co.uk', 'odoo.com', '', null]) {
    assert.equal(chezUnHebergeur(hote), false, String(hote))
  }
})
