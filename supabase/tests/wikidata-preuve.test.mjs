// Wikidata comme preuve du site (décision produit du 09/10/2026, jeton
// `wikidata` d'ADRESSES_PREUVES, éteint par défaut) : le site déclaré (P856)
// pour l'élément qui porte notre SIREN (P1616) prouve le site, même quand il
// est celui du groupe et cite un autre SIREN — l'adresse est alors
// « publiee_groupe » —, jamais quand Wikidata le déclare aussi pour une
// société sans lien, ni pour un annuaire, une place de marché ou une
// messagerie. Une requête Wikidata au plus par entreprise.
import assert from 'node:assert/strict'
import test from 'node:test'
import { texteReconnaissable } from '../functions/_shared/adresses-publiees.mjs'
import { badgeAdresse } from '../../site/src/lib/preparation-ecran.js'
import { dependancesDepuisEnvironnement, reglagesDepuisEnvironnement } from '../functions/_shared/adresse-entreprise.mjs'
import { chercherAdresse, provenanceDuContact } from '../functions/_shared/cascade-adresses.mjs'
import { preuveDuSite, siteSansProprietaire } from '../functions/_shared/preuve-site.mjs'
import { chercherSurLeSiteV2 } from '../functions/_shared/site-officiel-v2.mjs'
import {
  AGENT_WIKIMEDIA,
  creerMemoireWikidata,
  declarationsWikidata,
  LIGNES_WIKIDATA_MAX,
  lireDeclarationsWikidata,
  requeteDeclarationsWikidata,
} from '../functions/_shared/sources-ouvertes.mjs'

// SIREN fictifs, valides selon Luhn (cf. preuve-site.test.mjs).
const SIREN = '999000003'
const GROUPE = '900111220'
const PARENT = '812345676'
const ETRANGER = '444555668'
const OVH = '424761419'

const ENTITE = (qid) => `http://www.wikidata.org/entity/${qid}`
const ligne = (champs) => Object.fromEntries(Object.entries(champs).map(([cle, valeur]) => [
  cle,
  { type: cle === 'item' || cle === 'autre' || cle === 'racine' || cle === 'site' ? 'uri' : 'literal', value: cle === 'item' || cle === 'autre' || cle === 'racine' ? ENTITE(valeur) : valeur },
]))
const reponseWikidata = (lignes) => ({ head: { vars: ['genre', 'item', 'site', 'autre', 'siren', 'racine'] }, results: { bindings: lignes.map(ligne) } })

// ——— La requête et sa lecture ———

test('requête : le SIREN seul y entre, chaque branche part de lui', () => {
  const requete = requeteDeclarationsWikidata(SIREN)
  assert.ok(requete.includes(`?item wdt:P1616 "${SIREN}"`))
  // Sept branches, toutes ancrées sur notre SIREN : rien ne parcourt Wikidata entier.
  assert.equal(requete.match(/\?item wdt:P1616 "999000003"/g).length, 7)
  assert.ok(!/VALUES|REPLACE|IRI\(|SERVICE/.test(requete), 'aucune URL calculée dans la requête')
  assert.ok(requete.endsWith(`LIMIT ${LIGNES_WIKIDATA_MAX}`))
  for (const mauvais of ['', '38062233', `${SIREN}" } #`, null, 999000003.5]) {
    assert.throws(() => requeteDeclarationsWikidata(mauvais), /siren_invalid/)
  }
})

test('lecture : sites, SIREN du groupe, autres déclarants liés ou non', () => {
  const lu = lireDeclarationsWikidata(SIREN, reponseWikidata([
    { genre: 'site', item: 'Q1', site: 'https://www.groupe-dupont.com/' },
    { genre: 'site', item: 'Q1', site: 'https://www.facebook.com/dupont' },
    { genre: 'siren', item: 'Q1', siren: '111111118' },
    { genre: 'parent', item: 'Q1', autre: 'Q10', siren: PARENT, racine: 'Q100' },
    { genre: 'proprietaire', item: 'Q1', autre: 'Q20', siren: '222222226' },
    // Même site : le parent, une sœur (même parent), une filiale de notre parent
    // déclarée par sa propre maison mère (grand-parent commun), une société sans lien.
    { genre: 'autre', item: 'Q1', site: 'https://www.groupe-dupont.com/', autre: 'Q10', siren: PARENT },
    { genre: 'autre', item: 'Q1', site: 'https://www.groupe-dupont.com/', autre: 'Q11', siren: GROUPE, racine: 'Q10' },
    { genre: 'autre', item: 'Q1', site: 'https://www.groupe-dupont.com/', autre: 'Q12', siren: '333333334', racine: 'Q100' },
    { genre: 'autre', item: 'Q1', site: 'https://www.groupe-dupont.com/', autre: 'Q13', siren: ETRANGER },
    { genre: 'autre', item: 'Q1', site: 'https://www.groupe-dupont.com/', autre: 'Q14' },
    // Une ligne étrangère au service : ignorée.
    { genre: 'site', item: 'pas-un-qid', site: 'https://ailleurs.fr/' },
  ]))
  assert.equal(lu.url, 'https://www.groupe-dupont.com/')
  assert.equal(lu.qid, 'Q1')
  assert.deepEqual(lu.sites, [{ url: 'https://www.groupe-dupont.com/', qid: 'Q1' }])
  assert.equal(lu.complet, true)
  assert.equal(lu.tronque, false)
  assert.deepEqual(new Set(lu.groupe), new Set(['111111118', PARENT, '222222226', GROUPE, '333333334']))
  const lie = Object.fromEntries(lu.autres.map((a) => [a.qid, a.lie]))
  assert.deepEqual(lie, { Q10: true, Q11: true, Q12: true, Q13: false, Q14: false })
  assert.deepEqual(lu.autres.find((a) => a.qid === 'Q13').sirens, [ETRANGER])
})

test('lecture : rien de déclaré → null ; réponse illisible → panne ; réponse au plafond → tronquée', () => {
  assert.equal(lireDeclarationsWikidata(SIREN, reponseWikidata([])), null)
  assert.equal(lireDeclarationsWikidata(SIREN, reponseWikidata([{ genre: 'site', item: 'Q1', site: 'https://www.linkedin.com/company/x' }])), null)
  assert.equal(lireDeclarationsWikidata(SIREN, { erreur: 'x' }), undefined)
  const pleine = Array.from({ length: LIGNES_WIKIDATA_MAX }, (_, i) => (i === 0
    ? { genre: 'site', item: 'Q1', site: 'https://www.groupe-dupont.com/' }
    : { genre: 'autre', item: 'Q1', site: 'https://www.groupe-dupont.com/', autre: `Q${1000 + i}` }))
  const tronquee = lireDeclarationsWikidata(SIREN, reponseWikidata(pleine))
  assert.equal(tronquee.tronque, true)
  assert.equal(tronquee.complet, false)
})

// ——— Une requête par SIREN, polie ———

function serviceWikidata(repondre) {
  const appels = []
  const fetchImplementation = async (url, init = {}) => {
    appels.push({ url: String(url), init })
    const r = await repondre(String(url), init)
    if (r instanceof Error) throw r
    return r
  }
  return { fetchImplementation, appels }
}
const json = (charge, status = 200, entetes = {}) => new Response(JSON.stringify(charge), { status, headers: { 'content-type': 'application/json', ...entetes } })
const GROUPE_SEUL = reponseWikidata([{ genre: 'site', item: 'Q1', site: 'https://www.groupe-dupont.com/' }])

test('agent : se nomme, donne un contact, ne se dit pas navigateur ; aucune adresse envoyée', async () => {
  const { fetchImplementation, appels } = serviceWikidata(() => json(GROUPE_SEUL))
  const lu = await declarationsWikidata(SIREN, { fetchImplementation, memoire: null })
  assert.equal(lu.url, 'https://www.groupe-dupont.com/')
  const url = new URL(appels[0].url)
  assert.equal(url.origin + url.pathname, 'https://query.wikidata.org/sparql')
  assert.equal(url.searchParams.get('query'), requeteDeclarationsWikidata(SIREN))
  assert.equal(appels[0].init.headers['User-Agent'], AGENT_WIKIMEDIA)
  assert.ok(/^SpontaoBot\/\d/.test(AGENT_WIKIMEDIA) && !AGENT_WIKIMEDIA.includes('Mozilla'))
  assert.ok(/\+https:\/\/\S+\/robot\//.test(AGENT_WIKIMEDIA), 'un moyen de joindre le robot')
  assert.ok(!appels[0].url.includes('@'))
})

test('mémoire : une seule requête par SIREN, même lue en même temps ou deux fois', async () => {
  const { fetchImplementation, appels } = serviceWikidata(() => json(GROUPE_SEUL))
  const memoire = creerMemoireWikidata()
  const [a, b] = await Promise.all([
    declarationsWikidata(SIREN, { fetchImplementation, memoire }),
    declarationsWikidata(SIREN, { fetchImplementation, memoire }),
  ])
  const c = await declarationsWikidata(SIREN, { fetchImplementation, memoire })
  assert.equal(appels.length, 1)
  assert.deepEqual(a, b)
  assert.deepEqual(a, c)
  // Rien de déclaré se garde aussi : c'est une réponse.
  const vide = serviceWikidata(() => json(reponseWikidata([])))
  const memoireVide = creerMemoireWikidata()
  assert.equal(await declarationsWikidata(SIREN, { fetchImplementation: vide.fetchImplementation, memoire: memoireVide }), null)
  assert.equal(await declarationsWikidata(SIREN, { fetchImplementation: vide.fetchImplementation, memoire: memoireVide }), null)
  assert.equal(vide.appels.length, 1)
  // Sans mémoire donnée : celle du réseau reçu, la même d'un appel à l'autre.
  const parDefaut = serviceWikidata(() => json(GROUPE_SEUL))
  await declarationsWikidata(SIREN, { fetchImplementation: parDefaut.fetchImplementation })
  await declarationsWikidata(SIREN, { fetchImplementation: parDefaut.fetchImplementation })
  assert.equal(parDefaut.appels.length, 1)
})

test('mémoire : une panne se garde dix minutes, une réponse un jour', async () => {
  let t = 0
  let panne = true
  const { fetchImplementation, appels } = serviceWikidata(() => (panne ? json({}, 500) : json(GROUPE_SEUL)))
  const memoire = creerMemoireWikidata({ maintenant: () => t })
  assert.equal(await declarationsWikidata(SIREN, { fetchImplementation, memoire }), null)
  t += 9 * 60_000
  assert.equal(await declarationsWikidata(SIREN, { fetchImplementation, memoire }), null)
  assert.equal(appels.length, 1)
  panne = false
  t += 2 * 60_000
  assert.equal((await declarationsWikidata(SIREN, { fetchImplementation, memoire })).url, 'https://www.groupe-dupont.com/')
  assert.equal(appels.length, 2)
  t += 23 * 3600_000
  await declarationsWikidata(SIREN, { fetchImplementation, memoire })
  assert.equal(appels.length, 2)
  t += 2 * 3600_000
  await declarationsWikidata(SIREN, { fetchImplementation, memoire })
  assert.equal(appels.length, 3)
})

test('refus de débit : Retry-After suspend toute requête, dix minutes au plus', async () => {
  let t = 0
  const { fetchImplementation, appels } = serviceWikidata(() => json({}, 429, { 'retry-after': '120' }))
  const memoire = creerMemoireWikidata({ maintenant: () => t })
  assert.equal(await declarationsWikidata(SIREN, { fetchImplementation, memoire }), null)
  // Un autre SIREN pendant la pause : aucune requête.
  assert.equal(await declarationsWikidata(GROUPE, { fetchImplementation, memoire }), null)
  t += 119_000
  assert.equal(await declarationsWikidata(GROUPE, { fetchImplementation, memoire }), null)
  assert.equal(appels.length, 1)
  t += 2_000
  await declarationsWikidata(GROUPE, { fetchImplementation, memoire })
  assert.equal(appels.length, 2)
  // Une pause démesurée est ramenée à dix minutes.
  const long = serviceWikidata(() => json({}, 503, { 'retry-after': '86400' }))
  const m2 = creerMemoireWikidata({ maintenant: () => t })
  await declarationsWikidata(SIREN, { fetchImplementation: long.fetchImplementation, memoire: m2 })
  assert.equal(m2.enPause(), true)
  t += 10 * 60_000 + 1
  assert.equal(m2.enPause(), false)
})

test('SIREN invalide, panne, délai : null sans lever', async () => {
  const { fetchImplementation, appels } = serviceWikidata(() => json(GROUPE_SEUL))
  for (const siren of ['', '38062233', `${SIREN}" } #`, null]) assert.equal(await declarationsWikidata(siren, { fetchImplementation, memoire: null }), null)
  assert.equal(appels.length, 0)
  for (const repondre of [() => new Error('réseau'), () => new Response('pas du json', { status: 200 }), () => json({}, 406)]) {
    assert.equal(await declarationsWikidata(SIREN, { ...serviceWikidata(repondre), memoire: null }), null)
  }
  const pendu = (url, init) => new Promise((_, rejeter) => init.signal.addEventListener('abort', () => rejeter(new Error('abandon'))))
  assert.equal(await declarationsWikidata(SIREN, { fetchImplementation: pendu, timeoutMs: 20, memoire: null }), null)
})

// ——— La preuve ———

const DOMAINE = 'groupe-dupont.com'
const url = (chemin) => `https://www.${DOMAINE}${chemin}`
const entreprise = { siren: SIREN, nom: 'DUPONT FRANCE', codePostal: '83000', ville: 'TOULON', adresse: '5 RUE DU PORT 83000 TOULON' }
function pages(parUrl) {
  return Object.entries(parUrl).map(([adresse, html]) => ({ url: adresse, texte: texteReconnaissable(html) }))
}
const mentionsDu = (siren, nom = 'Groupe Dupont SA') => `<h1>Mentions légales</h1><p>Ce site est édité par ${nom}, RCS Paris ${siren.slice(0, 3)} ${siren.slice(3, 6)} ${siren.slice(6)}.</p>`
const SITE_DU_GROUPE = pages({ [url('/')]: '<h1>Groupe Dupont</h1><p>Nos métiers en France.</p>', [url('/mentions-legales')]: mentionsDu(GROUPE) })
const declaration = (surcharge = {}) => ({
  url: url('/'),
  qid: 'Q1',
  sites: [{ url: url('/'), qid: 'Q1' }],
  groupe: [],
  autres: [],
  complet: true,
  tronque: false,
  ...surcharge,
})
const prouver = (surcharge = {}) => preuveDuSite({ pages: SITE_DU_GROUPE, entreprise, wikidata: declaration(), domaine: `www.${DOMAINE}`, ...surcharge })

test('site du groupe qui cite un autre SIREN : le lien Wikidata lève le veto, adresse du groupe', () => {
  const r = prouver()
  assert.equal(r.type, 'wikidata')
  assert.deepEqual(r.detail, { url: url('/'), groupe: true, groupeDansWikidata: false })
  // Wikidata range lui-même ce SIREN dans notre groupe : noté pour la mesure.
  assert.equal(prouver({ wikidata: declaration({ groupe: [GROUPE] }) }).detail.groupeDansWikidata, true)
})

test('le veto reste sans le jeton, sans la réponse complète ou pour une autre preuve', () => {
  const eteint = prouver({ options: { wikidata: false } })
  assert.equal(eteint.type, null)
  assert.equal(eteint.veto, 'siren_conflit')
  // La réponse de l'ancienne requête (piste seule) ne dit rien des autres déclarants.
  const ancienne = prouver({ wikidata: { url: url('/'), qid: 'Q1' } })
  assert.equal(ancienne.veto, 'siren_conflit')
  assert.equal(ancienne.bloquee, 'wikidata')
  // Le registre .fr ou un parent ne lèvent jamais le veto.
  const rdap = prouver({ wikidata: null, titulaire: { organisation: 'Dupont France', codePostal: '83000' } })
  assert.equal(rdap.veto, 'siren_conflit')
})

test('site déclaré aussi pour une société sans lien : jamais une preuve', () => {
  const partage = declaration({ autres: [{ qid: 'Q9', site: url('/'), sirens: [ETRANGER], lie: false }] })
  const veto = prouver({ wikidata: partage })
  assert.equal(veto.type, null)
  assert.equal(veto.veto, 'siren_conflit')
  assert.equal(veto.detail.groupe_wikidata, 'site_partage')
  // Même sans SIREN cité sur le site : un site de réseau n'est à aucun franchisé.
  const reseau = preuveDuSite({ pages: pages({ [url('/')]: '<h1>Dupont</h1>' }), entreprise, wikidata: partage, domaine: DOMAINE })
  assert.equal(reseau.type, null)
  assert.equal(reseau.detail.wikidata, 'site_partage')
  // Une société liée (parent, sœur) ou un élément sans SIREN (une marque) ne gênent pas.
  assert.equal(prouver({ wikidata: declaration({ autres: [{ qid: 'Q9', site: url('/'), sirens: [GROUPE], lie: true }] }) }).type, 'wikidata')
  assert.equal(prouver({ wikidata: declaration({ autres: [{ qid: 'Q9', site: url('/'), sirens: [], lie: false }] }) }).type, 'wikidata')
})

test('annuaire, place de marché, messagerie, hébergeur partagé : jamais une preuve', () => {
  const cas = [
    ['annuaire-des-entreprises-du-var.fr', 'domaine_annuaire'],
    ['amazon.fr', 'domaine_marche'],
    ['etsy.com', 'domaine_marche'],
    ['orange.fr', 'domaine_messagerie'],
    ['laposte.net', 'domaine_messagerie'],
    ['pagesjaunes.fr', 'domaine_plateforme'],
    ['societe.com', 'domaine_plateforme'],
  ]
  for (const [domaine, raison] of cas) {
    const lues = pages({ [`https://www.${domaine}/`]: '<h1>Dupont France</h1>', [`https://www.${domaine}/mentions`]: mentionsDu(GROUPE, 'Une Plateforme SA') })
    const r = preuveDuSite({ pages: lues, entreprise, wikidata: declaration({ url: `https://www.${domaine}/`, sites: [{ url: `https://www.${domaine}/`, qid: 'Q1' }] }), domaine: `www.${domaine}` })
    assert.equal(r.type, null, domaine)
    assert.equal(r.detail.groupe_wikidata, raison, domaine)
    assert.equal(siteSansProprietaire(`https://www.${domaine}/x`), raison, domaine)
  }
  assert.equal(siteSansProprietaire('https://dupont.wixsite.com/site'), 'domaine_plateforme')
  assert.equal(siteSansProprietaire(url('/')), null)
})

test('le nom de l’entreprise doit figurer sur le site ; un nom de métier ne suffit pas', () => {
  // Un élément Wikidata qui porterait notre SIREN par erreur, son site édité par une autre société.
  const muet = prouver({ pages: pages({ [url('/')]: '<h1>Bienvenue</h1>', [url('/mentions-legales')]: mentionsDu(GROUPE, 'Martin Négoce SA') }) })
  assert.equal(muet.type, null)
  assert.equal(muet.veto, 'siren_conflit')
  assert.equal(muet.detail.groupe_wikidata, 'nom_absent')
  // Le nom du groupe qui contient le nôtre (« Groupe Dupont » pour « Dupont France ») suffit.
  assert.equal(prouver({ pages: pages({ [url('/')]: '<h1>Bienvenue</h1>', [url('/mentions-legales')]: mentionsDu(GROUPE) }) }).type, 'wikidata')
  // Une filiale écrite sous sa marque : le nom commercial distinctif suffit.
  const marque = { siren: SIREN, nom: 'SOCIETE NOUVELLE DE DISTRIBUTION DU SUD', codePostal: '83000', ville: 'TOULON' }
  const siteMarque = pages({ [url('/')]: '<h1>Bricomax, votre magasin</h1>', [url('/mentions-legales')]: mentionsDu(GROUPE) })
  const parMarque = preuveDuSite({ pages: siteMarque, entreprise: marque, fiche: { nomCommercial: 'BRICOMAX' }, wikidata: declaration(), domaine: DOMAINE })
  assert.equal(parMarque.type, 'wikidata')
  assert.equal(parMarque.detail.groupe, true)
  // « Transports » n'est pas un nom.
  const metier = preuveDuSite({ pages: pages({ [url('/')]: '<h1>Transports et logistique</h1>', [url('/mentions-legales')]: mentionsDu(GROUPE) }), entreprise: marque, fiche: { enseignes: ['TRANSPORTS'] }, wikidata: declaration(), domaine: DOMAINE })
  assert.equal(metier.type, null)
})

test('un autre domaine, une réponse tronquée, trop de sites déclarés : rien', () => {
  const ailleurs = prouver({ wikidata: declaration({ url: 'https://www.dupont.com/', sites: [{ url: 'https://www.dupont.com/', qid: 'Q1' }] }) })
  assert.equal(ailleurs.detail.groupe_wikidata, 'autre_domaine')
  const tronquee = prouver({ wikidata: declaration({ complet: false, tronque: true }) })
  assert.equal(tronquee.type, null)
  assert.equal(tronquee.veto, 'siren_conflit')
  const sites = ['groupe-dupont.com', 'dupont-marque.fr', 'dupont-autre.fr'].map((d, i) => ({ url: `https://www.${d}/`, qid: `Q${i + 1}` }))
  const trois = prouver({ wikidata: declaration({ sites }) })
  assert.equal(trois.type, null)
  assert.equal(trois.detail.groupe_wikidata, 'trop_de_sites')
  // Deux sites (la société et sa marque) restent admis.
  assert.equal(prouver({ wikidata: declaration({ sites: sites.slice(0, 2) }) }).type, 'wikidata')
})

test('sans veto : site sans SIREN cité → preuve simple ; SIREN d’un parent cité → site du groupe', () => {
  const simple = preuveDuSite({ pages: pages({ [url('/')]: '<h1>Dupont France</h1>' }), entreprise, wikidata: declaration(), domaine: DOMAINE })
  assert.deepEqual(simple, { type: 'wikidata', detail: { url: url('/') } })
  // L'hébergeur ne fait pas du site celui d'un groupe.
  const heberge = preuveDuSite({
    pages: pages({ [url('/')]: '<h1>Dupont France</h1>', [url('/mentions-legales')]: `Hébergeur : OVH SAS, RCS Lille Métropole ${OVH.slice(0, 3)} ${OVH.slice(3, 6)} ${OVH.slice(6)}` }),
    entreprise,
    wikidata: declaration(),
    domaine: DOMAINE,
  })
  assert.deepEqual(heberge, { type: 'wikidata', detail: { url: url('/') } })
  // Site édité par notre président (personne morale, inscrit au registre) : pas de veto, adresse du groupe.
  const parent = preuveDuSite({
    pages: pages({ [url('/')]: '<h1>Dupont France</h1>', [url('/mentions-legales')]: mentionsDu(PARENT, 'Dupont Holding') }),
    entreprise,
    fiche: { dirigeants: [{ type: 'morale', siren: PARENT, qualite: 'Président', nom: 'DUPONT HOLDING' }] },
    wikidata: declaration({ groupe: [PARENT] }),
    domaine: DOMAINE,
    options: { siren_parent: false },
  })
  assert.equal(parent.type, 'wikidata')
  assert.deepEqual(parent.detail, { url: url('/'), groupe: true, groupeDansWikidata: true })
})

// ——— Bout à bout dans la v2 ———

const HTML = { 'content-type': 'text/html; charset=utf-8' }
function toile(routes, { wikidata = null, simple = null, retard = 0 } = {}) {
  const appels = []
  const fetchImplementation = async (adresse, init = {}) => {
    const cible = String(adresse)
    appels.push({ url: cible, init })
    if (cible.startsWith('https://query.wikidata.org/sparql')) {
      if (retard) await new Promise((r) => setTimeout(r, retard))
      const complete = new URL(cible).searchParams.get('query').includes('?genre')
      const charge = complete ? wikidata : simple
      return charge ? json(charge) : json({ results: { bindings: [] } })
    }
    const route = routes[cible]
    if (typeof route === 'string') return new Response(route, { status: 200, headers: HTML })
    return new Response('introuvable', { status: 404, headers: HTML })
  }
  return { fetchImplementation, appels, wikidata: () => appels.filter((a) => a.url.startsWith('https://query.wikidata.org/')) }
}
function annuaire(domaines) {
  const connu = (hote) => domaines.some((d) => hote === d || hote === `www.${d}`)
  return {
    a: async (hote) => (connu(hote) ? { statut: 'ok', valeurs: ['93.184.216.34'] } : { statut: 'nxdomain', valeurs: [] }),
    aaaa: async () => ({ statut: 'vide', valeurs: [] }),
    mx: async (domaine) => ({ statut: 'ok', valeurs: [{ exchange: `mx.${domaine}`, priority: 10 }] }),
  }
}
function horloge() {
  let t = 0
  return { maintenant: () => t, attendre: async (ms) => { t += ms } }
}
const ficheDupont = { siren: SIREN, nom: 'DUPONT FRANCE', sigle: null, nomCommercial: null, enseignes: [], dirigeants: [], siege: null, etablissement: null, naf: '46.73A', tranche: '21' }
const ROUTES_GROUPE = {
  [url('/')]: '<html><body><h1>Groupe Dupont</h1><p>Distribution de matériaux en France depuis 1950, quarante agences.</p><a href="/mentions-legales">Mentions légales</a> <a href="/recrutement">Recrutement</a></body></html>',
  [url('/mentions-legales')]: mentionsDu(GROUPE),
  [url('/recrutement')]: '<h1>Recrutement</h1><p>Candidatures : recrutement@groupe-dupont.com — ou par courrier.</p>',
}
const WIKIDATA_GROUPE = reponseWikidata([
  { genre: 'site', item: 'Q1', site: url('/') },
  { genre: 'parent', item: 'Q1', autre: 'Q10', siren: GROUPE },
])
const optionsV2 = (web, surcharge = {}) => {
  const temps = horloge()
  return {
    fetchImplementation: web.fetchImplementation,
    resolveur: annuaire([DOMAINE]),
    maintenant: temps.maintenant,
    attendre: temps.attendre,
    sources: { wikidata: true, osm: false, rdap: false },
    preuves: { siren_parent: false, rdap_afnic: false, wikidata: true, adresse_postale: false },
    fiche: ficheDupont,
    ...surcharge,
  }
}

test('v2, jeton allumé : le site du groupe déclaré dans Wikidata est prouvé, l’adresse est « publiee_groupe »', async () => {
  const web = toile(ROUTES_GROUPE, { wikidata: WIKIDATA_GROUPE })
  const r = await chercherSurLeSiteV2(entreprise, optionsV2(web))
  assert.equal(r.domaine, DOMAINE)
  assert.equal(r.origineSite, 'wikidata')
  assert.equal(r.preuve.type, 'wikidata')
  assert.equal(r.preuve.detail.groupe, true)
  assert.equal(r.preuve.detail.groupeDansWikidata, true)
  assert.equal(r.email, 'recrutement@groupe-dupont.com')
  assert.equal(r.nature, 'publiee_groupe')
  assert.equal(r.horsDomaine, false)
  // Une requête Wikidata, polie, même relue au second passage sur les pistes du moteur.
  assert.equal(web.wikidata().length, 1)
  assert.equal(web.wikidata()[0].init.headers['User-Agent'], AGENT_WIKIMEDIA)
  const second = await chercherSurLeSiteV2(entreprise, optionsV2(web, { pistes: [url('/')], pistesSeules: true }))
  assert.equal(second.preuve.type, 'wikidata')
  assert.equal(web.wikidata().length, 1)
})

test('v2, jeton éteint (production par défaut) : ancienne requête, veto inchangé', async () => {
  const simple = { results: { bindings: [{ item: { value: ENTITE('Q1') }, site: { value: url('/') } }] } }
  const web = toile(ROUTES_GROUPE, { wikidata: WIKIDATA_GROUPE, simple })
  const r = await chercherSurLeSiteV2(entreprise, optionsV2(web, { preuves: { siren_parent: false, rdap_afnic: false, wikidata: false, adresse_postale: false } }))
  assert.equal(r.site, null)
  assert.equal(r.email, null)
  assert.equal(r.trace.causes[DOMAINE], 'veto')
  assert.equal(web.wikidata().length, 1)
  assert.ok(!new URL(web.wikidata()[0].url).searchParams.get('query').includes('?genre'), 'la requête d’avant')
})

test('v2, jeton allumé : site partagé avec une société sans lien, ou place de marché déclarée → rien', async () => {
  const partage = reponseWikidata([
    { genre: 'site', item: 'Q1', site: url('/') },
    { genre: 'autre', item: 'Q1', site: url('/'), autre: 'Q9', siren: ETRANGER },
  ])
  const web = toile(ROUTES_GROUPE, { wikidata: partage })
  const r = await chercherSurLeSiteV2(entreprise, optionsV2(web))
  assert.equal(r.site, null)
  assert.equal(r.email, null)

  // Une boutique sur une place de marché déclarée comme site : pas même lue.
  const marche = reponseWikidata([{ genre: 'site', item: 'Q1', site: 'https://www.amazon.fr/stores/dupont' }])
  const web2 = toile({ 'https://www.amazon.fr/': '<h1>Dupont France</h1>' }, { wikidata: marche })
  const r2 = await chercherSurLeSiteV2(entreprise, optionsV2(web2, { resolveur: annuaire(['amazon.fr']) }))
  assert.equal(r2.site, null)
  assert.ok(!web2.appels.some((a) => a.url.includes('amazon.fr')), 'la place de marché n’est pas lue')
})

test('v2, site du groupe : une boîte de messagerie grand public n’y est jamais rattachée à la filiale', async () => {
  const routes = { ...ROUTES_GROUPE, [url('/recrutement')]: '<h1>Recrutement</h1><p>Agence de Toulon : dupont.toulon@gmail.com</p>' }
  const web = toile(routes, { wikidata: WIKIDATA_GROUPE })
  const r = await chercherSurLeSiteV2(entreprise, optionsV2(web))
  assert.equal(r.preuve.type, 'wikidata')
  assert.equal(r.email, null)
  assert.equal(r.cause, 'webmail_groupe')
})

test('v2 : Wikidata arrivé après le premier jugement d’un nom deviné lève quand même le veto', async () => {
  // dupont.com est deviné depuis « DUPONT FRANCE » et lu avant que Wikidata ne réponde.
  const site = 'https://www.dupont.com'
  const routes = {
    [`${site}/`]: '<html><body><h1>Dupont</h1><p>Distribution de matériaux en France depuis 1950.</p><a href="/mentions-legales">Mentions légales</a> <a href="/recrutement">Recrutement</a></body></html>',
    [`${site}/mentions-legales`]: mentionsDu(GROUPE),
    [`${site}/recrutement`]: '<p>Postuler : recrutement@dupont.com</p>',
  }
  const wikidata = reponseWikidata([{ genre: 'site', item: 'Q1', site: `${site}/` }])
  const web = toile(routes, { wikidata, retard: 300 })
  const r = await chercherSurLeSiteV2(entreprise, optionsV2(web, { resolveur: annuaire(['dupont.com']), attenteWikidataMs: 20 }))
  assert.equal(r.domaine, 'dupont.com')
  assert.equal(r.origineSite, 'raison_sociale')
  assert.equal(r.preuve.type, 'wikidata')
  assert.equal(r.nature, 'publiee_groupe')
  assert.equal(web.wikidata().length, 1)
})

test('réglages : le jeton wikidata d’ADRESSES_PREUVES allume la preuve, éteinte par défaut', () => {
  assert.equal(reglagesDepuisEnvironnement({}).preuves.wikidata, false)
  assert.equal(reglagesDepuisEnvironnement({ ADRESSES_PREUVES: 'wikidata' }).preuves.wikidata, true)
  const { cascade } = dependancesDepuisEnvironnement({ ADRESSES_PREUVES: 'wikidata', ADRESSES_VERSION_SITE: '2' }, { fetchImplementation: async () => new Response('') })
  assert.equal(cascade.optionsV2.preuves.wikidata, true)
  assert.equal(cascade.optionsV2.sources.wikidata, true)
})

// ——— Dans la cascade de production ———

function baseMuette() {
  const ecrites = []
  return {
    ecrites,
    base: {
      // Rien au cache : chaque appel relit le site, comme une reprise après panne.
      lireCache: async () => null,
      ecrireCache: async (ligne) => { ecrites.push(ligne) },
      journaliser: async () => {},
      depenseDuJour: async () => 0,
      appelsGratuitsDuJour: async () => 0,
      recherchesGratuitesRestantes: async () => 0,
    },
  }
}
const depsCascade = (web, base, preuves) => {
  const temps = horloge()
  return {
    base,
    maintenant: new Date('2026-10-09T10:00:00Z'),
    versionSite: 2,
    fetchImplementation: web.fetchImplementation,
    resolveur: annuaire([DOMAINE]),
    natureJuridique: async () => ({ natureJuridique: '5710', entrepreneurIndividuel: false }),
    // Un domaine exclu fait passer la cascade par son filtre, refait à chaque appel.
    domainesExclus: ['exclu-par-courrier.fr'],
    optionsV2: {
      fiche: ficheDupont,
      sources: { wikidata: true, osm: false, rdap: false },
      preuves,
      maintenant: temps.maintenant,
      attendre: temps.attendre,
    },
  }
}

test('cascade, jeton allumé : adresse « sur le site de son groupe », une requête Wikidata par entreprise même reprise', async () => {
  const web = toile(ROUTES_GROUPE, { wikidata: WIKIDATA_GROUPE })
  const { base, ecrites } = baseMuette()
  const preuves = reglagesDepuisEnvironnement({ ADRESSES_PREUVES: 'wikidata' }).preuves
  const r = await chercherAdresse(entreprise, depsCascade(web, base, preuves))
  assert.equal(r.email, 'recrutement@groupe-dupont.com')
  assert.equal(r.nature, 'publiee_groupe')
  assert.equal(ecrites.at(-1).preuve_site, 'wikidata')
  assert.equal(ecrites.at(-1).nature, 'publiee_groupe')
  // Jamais dite vérifiée : « publiée », au fournisseur du site du groupe.
  const provenance = provenanceDuContact(r)
  assert.equal(provenance.statut, 'published')
  assert.ok(provenance.fournisseur.startsWith('site-officiel:publiee_groupe:'))
  assert.equal(badgeAdresse(r.nature), 'Adresse trouvée sur le site de son groupe')
  assert.equal(web.wikidata().length, 1)
  assert.equal(web.wikidata()[0].init.headers['User-Agent'], AGENT_WIKIMEDIA)

  // Reprise de la même entreprise : la mémoire par SIREN tient malgré le filtre.
  const reprise = await chercherAdresse(entreprise, depsCascade(web, base, preuves))
  assert.equal(reprise.nature, 'publiee_groupe')
  assert.equal(web.wikidata().length, 1)
})

test('cascade, réglages par défaut (jeton absent) : le site du groupe reste sous le veto', async () => {
  const simple = { results: { bindings: [{ item: { value: ENTITE('Q1') }, site: { value: url('/') } }] } }
  const web = toile(ROUTES_GROUPE, { wikidata: WIKIDATA_GROUPE, simple })
  const { base, ecrites } = baseMuette()
  const r = await chercherAdresse(entreprise, depsCascade(web, base, reglagesDepuisEnvironnement({}).preuves))
  assert.equal(r, null)
  assert.ok(!ecrites.some((ligne) => ligne.email), 'aucune adresse retenue')
  assert.ok(web.wikidata().every((a) => !new URL(a.url).searchParams.get('query').includes('?genre')), 'la requête d’avant seulement')
})

test('cascade, jeton allumé : site que Wikidata déclare aussi pour une société sans lien → aucune adresse', async () => {
  const partage = reponseWikidata([
    { genre: 'site', item: 'Q1', site: url('/') },
    { genre: 'parent', item: 'Q1', autre: 'Q10', siren: GROUPE },
    { genre: 'autre', item: 'Q1', site: url('/'), autre: 'Q9', siren: ETRANGER },
  ])
  const web = toile(ROUTES_GROUPE, { wikidata: partage })
  const { base, ecrites } = baseMuette()
  const r = await chercherAdresse(entreprise, depsCascade(web, base, reglagesDepuisEnvironnement({ ADRESSES_PREUVES: 'wikidata' }).preuves))
  assert.equal(r, null)
  assert.ok(!ecrites.some((ligne) => ligne.email), 'aucune adresse retenue')
  assert.equal(web.wikidata().length, 1)
})

// ——— Mesure du 14/11 : la boîte RH mondiale d'un groupe dite « publiée » ———
// Le site déclaré dans Wikidata pour la filiale française ne porte aucun
// SIREN : sans parent cité, il passait pour le site de l'entreprise elle-même,
// et la boîte de recrutement mondiale du groupe pour « publiée par elle ».

test('lecture : « parente » dit que Wikidata nous donne un parent ou un propriétaire, même sans SIREN', () => {
  const avecParent = lireDeclarationsWikidata(SIREN, reponseWikidata([
    { genre: 'site', item: 'Q1', site: url('/') },
    { genre: 'parent', item: 'Q1', autre: 'Q10' },
  ]))
  assert.equal(avecParent.parente, true)
  assert.deepEqual(avecParent.groupe, [], 'la maison mère étrangère n’a pas de SIREN')
  const avecProprietaire = lireDeclarationsWikidata(SIREN, reponseWikidata([
    { genre: 'site', item: 'Q1', site: url('/') },
    { genre: 'proprietaire', item: 'Q1', autre: 'Q20' },
  ]))
  assert.equal(avecProprietaire.parente, true)
  assert.equal(lireDeclarationsWikidata(SIREN, reponseWikidata([{ genre: 'site', item: 'Q1', site: url('/') }])).parente, false)
})

test('site sans SIREN cité, déclaré pour une filiale que Wikidata range sous un parent : site du groupe', () => {
  const sansSiren = pages({ [url('/')]: '<h1>Dupont France</h1><p>Nos métiers.</p>' })
  const parent = preuveDuSite({ pages: sansSiren, entreprise, wikidata: declaration({ parente: true }), domaine: DOMAINE })
  assert.equal(parent.type, 'wikidata')
  assert.deepEqual(parent.detail, { url: url('/'), groupe: true, groupeDansWikidata: true })
  // La section d'un pays d'un site plus large (« /fr-fr/ ») : celui du groupe.
  const section = preuveDuSite({
    pages: pages({ [url('/fr-fr/')]: '<h1>Dupont France</h1>' }),
    entreprise,
    wikidata: declaration({ url: url('/fr-fr/'), sites: [{ url: url('/fr-fr/'), qid: 'Q1' }] }),
    domaine: DOMAINE,
  })
  assert.equal(section.detail.groupe, true)
  // Sans parent ni section : preuve simple, inchangée.
  assert.deepEqual(preuveDuSite({ pages: sansSiren, entreprise, wikidata: declaration(), domaine: DOMAINE }), { type: 'wikidata', detail: { url: url('/') } })
  // Le site qui porte notre SIREN reste le nôtre, même avec un parent.
  const notre = preuveDuSite({ pages: pages({ [url('/')]: '<h1>Dupont France</h1>', [url('/mentions-legales')]: mentionsDu(SIREN, 'Dupont France') }), entreprise, wikidata: declaration({ parente: true }), domaine: DOMAINE })
  assert.equal(notre.type, 'siren')
})

test('v2 et cascade, jeton allumé : la boîte RH mondiale du site déclaré pour la filiale est « publiee_groupe »', async () => {
  const routes = {
    [url('/')]: '<html><body><h1>Dupont France</h1><p>Distribution de matériaux, quarante agences.</p><a href="/recrutement">Recrutement</a></body></html>',
    [url('/recrutement')]: '<h1>Recrutement</h1><p>Candidatures : recrutement@groupe-dupont.com</p>',
  }
  const wikidata = reponseWikidata([
    { genre: 'site', item: 'Q1', site: url('/') },
    { genre: 'parent', item: 'Q1', autre: 'Q10' },
  ])
  const r = await chercherSurLeSiteV2(entreprise, optionsV2(toile(routes, { wikidata })))
  assert.equal(r.preuve.type, 'wikidata')
  assert.equal(r.email, 'recrutement@groupe-dupont.com')
  assert.equal(r.nature, 'publiee_groupe')
  // Au serveur qui accepte tout, elle reste « publiee_groupe », jamais « publiée par l'entreprise ».
  const { base, ecrites } = baseMuette()
  const deps = depsCascade(toile(routes, { wikidata }), base, reglagesDepuisEnvironnement({ ADRESSES_PREUVES: 'wikidata' }).preuves)
  deps.smtp = { verifier: async ({ domaine, adresses }) => ({ domaine, fournisseur: 'autre', catchAll: true, joignable: true, bloque: false, resultats: adresses.map((email) => ({ email, conclusion: 'catch_all' })) }) }
  const cascade = await chercherAdresse(entreprise, deps)
  assert.equal(cascade.nature, 'publiee_groupe')
  assert.equal(ecrites.at(-1).nature, 'publiee_groupe')
  assert.ok(provenanceDuContact(cascade).fournisseur.startsWith('site-officiel:publiee_groupe:'))
})
