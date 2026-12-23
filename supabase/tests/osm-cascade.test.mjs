import assert from 'node:assert/strict'
import test from 'node:test'
import {
  adresseDeFonction,
  adressesOsm,
  ATTRIBUTION_OSM,
  enregistrementDepuisLigne,
  enregistrementOsm,
  estSourceOsm,
  ligneOsmContacts,
  pistesDepuisEnregistrements,
  urlObjetOsm,
} from '../functions/_shared/osm-local.mjs'
import { preuveDuSite } from '../functions/_shared/preuve-site.mjs'
import { chercherSurLeSiteV2 } from '../functions/_shared/site-officiel-v2.mjs'
import { chercherAdresse, provenanceDuContact } from '../functions/_shared/cascade-adresses.mjs'
import { dependancesDepuisEnvironnement, reglagesDepuisEnvironnement } from '../functions/_shared/adresse-entreprise.mjs'

// La carte OpenStreetMap par extrait local (décision du 09/10/2026, drapeau
// ADRESSES_OSM). Données et SIREN fictifs (Luhn valide, cf. preuve-site.test.mjs).
const SIREN = '999000003'
const SIRET = `${SIREN}00017`
const AUTRE = '812345676'
const SITE = 'https://www.dupontetfils.fr'
const OBJET = Object.freeze({
  t: 'n', i: 101, siret: SIRET, siren: SIREN, nom: 'Dupont et Fils', marque: null,
  num: '5', voie: 'Rue du Port', cp: '83000', ville: 'Toulon', site: SITE, email: null,
})

test('boîtes de fonction seulement : ni personne, ni messagerie grand public, ni boîte technique', () => {
  assert.ok(adresseDeFonction('contact@dupontetfils.fr'))
  assert.ok(adresseDeFonction('recrutement.toulon@dupontetfils.fr', { ville: 'Toulon' }))
  assert.ok(adresseDeFonction('contact.dupont@dupontetfils.fr', { nom: 'Dupont et Fils' }), 'un mot du nom de l’objet')
  assert.ok(!adresseDeFonction('jean.dupont@dupontetfils.fr'), 'une personne')
  assert.ok(!adresseDeFonction('rh.marie@dupontetfils.fr'), 'un mot inconnu à côté du mot de fonction')
  assert.ok(!adresseDeFonction('contact@gmail.com'))
  assert.ok(!adresseDeFonction('contact@orange.fr'))
  assert.ok(!adresseDeFonction('postmaster@dupontetfils.fr'), 'boîte technique')
  assert.ok(!adresseDeFonction('contact@'))
})

test('enregistrement : un SIREN unique, un site sans plateforme, la ligne de table relue à l’identique', () => {
  assert.equal(enregistrementOsm('n', 1, { 'ref:FR:SIRET': '12345678900011', website: SITE }), null, 'SIREN qui ne passe pas Luhn')
  assert.equal(enregistrementOsm('n', 1, { 'ref:FR:SIRET': SIRET, website: 'https://dupont.wixsite.com/x' }), null, 'plateforme : aucun site, rien à garder')
  assert.equal(enregistrementOsm('x', 1, { 'ref:FR:SIRET': SIRET, website: SITE }), null)
  // Relevé sur l'extrait de France du 13/11/2026 : des noms d'hôte avec guillemet ou souligné.
  assert.equal(enregistrementOsm('n', 1, { 'ref:FR:SIRET': SIRET, website: "https://'dupontetfils.fr" }), null)
  assert.equal(enregistrementOsm('n', 1, { 'ref:FR:SIRET': SIRET, website: 'https://dupont_et_fils.fr' }), null)
  const e = enregistrementOsm('w', 5, { 'ref:FR:SIREN': SIREN, 'contact:website': 'dupontetfils.fr/accueil', 'contact:email': 'mailto:Contact@DupontEtFils.fr' })
  assert.equal(e.site, 'https://dupontetfils.fr')
  assert.equal(e.email, 'contact@dupontetfils.fr')
  assert.equal(e.siret, null)
  assert.deepEqual(enregistrementDepuisLigne(ligneOsmContacts(e, '2026-11-13T00:00:00Z')), e)
  // Une ligne trafiquée ne passe pas : SIRET d'un autre SIREN, adresse illisible.
  const relue = enregistrementDepuisLigne({ ...ligneOsmContacts(e, null), siret: `${AUTRE}00012`, email: 'pas une adresse' })
  assert.equal(relue.siret, null)
  assert.equal(relue.email, null)
  assert.equal(urlObjetOsm('w', 5), 'https://www.openstreetmap.org/way/5')
  assert.ok(estSourceOsm('https://www.openstreetmap.org/node/101'))
  assert.ok(!estSourceOsm('https://www.openstreetmap.org.exemple.fr/node/1'))
  assert.ok(!estSourceOsm('https://www.dupontetfils.fr/contact'))
  assert.equal(ATTRIBUTION_OSM, '© les contributeurs d’OpenStreetMap')
})

test('pistes : seuls les objets de ce SIREN, adresses rangées au domaine prouvé ou ailleurs', () => {
  const objets = [
    OBJET,
    { ...OBJET, i: 102, siret: `${SIREN}00025`, site: null, email: 'rh@dupontetfils.fr' },
    { ...OBJET, i: 103, siret: `${SIREN}00033`, site: null, email: 'contact@boulangeries-du-var.fr' },
    { ...OBJET, i: 104, siret: `${AUTRE}00012`, siren: AUTRE, email: 'contact@autre.fr' },
  ]
  const pistes = pistesDepuisEnregistrements(objets, SIREN)
  assert.equal(pistes.nb, 3)
  assert.deepEqual(pistes.sites, [SITE])
  assert.equal(pistes.objets[0].url, 'https://www.openstreetmap.org/node/101')
  const { auDomaine, ailleurs } = adressesOsm(pistes, { hote: 'dupontetfils.fr' })
  assert.deepEqual(auDomaine, [{ email: 'rh@dupontetfils.fr', sourceUrl: 'https://www.openstreetmap.org/node/102' }])
  assert.deepEqual(ailleurs.map((a) => a.email), ['contact@boulangeries-du-var.fr'])
  assert.deepEqual(adressesOsm(pistes, { hote: null }).auDomaine, [], 'sans site prouvé, rien n’est « au domaine »')
  assert.deepEqual(adressesOsm(pistes, { hote: 'dupontetfils.fr', refusees: new Set(['rh@dupontetfils.fr']) }).auDomaine, [])
  assert.equal(pistesDepuisEnregistrements(objets, '12'), null)
})

// ——— Preuve osm_siret ———

const ENTREPRISE = { siren: SIREN, nom: 'DUPONT ET FILS', ville: 'TOULON', codePostal: '83000', adresse: '5 RUE DU PORT 83000 TOULON' }
const ETABLISSEMENT = { siret: SIRET, codePostal: '83000', commune: 'TOULON', adresse: '5 RUE DU PORT 83000 TOULON' }
const FICHE = { siren: SIREN, nom: 'DUPONT ET FILS', sigle: null, nomCommercial: null, enseignes: [], dirigeants: [], siege: null, etablissement: ETABLISSEMENT, naf: '10.71C', tranche: '03' }
const ACCUEIL = '<html><body><h1>Dupont et Fils</h1><p>Boulangerie à Toulon : pains et viennoiseries.</p></body></html>'
const pages = (html = ACCUEIL) => [{ url: `${SITE}/`, html }]
const juger = (surcharge = {}, objet = OBJET, options = { osm_siret: true }) => preuveDuSite({
  pages: pages(), entreprise: ENTREPRISE, fiche: FICHE, domaine: 'www.dupontetfils.fr', options,
  osm: { objets: [{ ...objet, url: 'https://www.openstreetmap.org/node/101', ...surcharge }] },
})

test('osm_siret : SIRET d’un établissement du registre, son nom et son adresse → preuve', () => {
  assert.deepEqual(juger(), { type: 'osm_siret', detail: { objet: 'https://www.openstreetmap.org/node/101', siret: SIRET } })
  // Sans le drapeau explicite : jamais essayée.
  assert.equal(juger({}, OBJET, {}).detail.osm_siret, 'desactivee')
  // Le siège du registre vaut aussi.
  const parSiege = preuveDuSite({
    pages: pages(), entreprise: ENTREPRISE, fiche: { ...FICHE, etablissement: null, siege: ETABLISSEMENT }, domaine: 'www.dupontetfils.fr',
    options: { osm_siret: true }, osm: { objets: [{ ...OBJET, url: 'https://www.openstreetmap.org/node/101' }] },
  })
  assert.equal(parSiege.type, 'osm_siret')
  // Le numéro absent de la carte n'empêche rien ; une voie abrégée non plus.
  assert.equal(juger({ num: null, voie: 'R. du Port' }).type, 'osm_siret', '« R. » se lit « rue »')
  assert.equal(juger({ num: null }).type, 'osm_siret')
  assert.equal(juger({ voie: 'Port' }).detail.osm_siret, 'adresse_differente', 'un seul mot ne désigne pas une voie')
})

test('osm_siret : refusée sans SIRET, SIRET hors registre, autre nom, autre adresse, autre domaine ou plateforme', () => {
  const raison = (surcharge) => juger(surcharge).detail.osm_siret
  assert.equal(raison({ siret: null }), 'sans_siret')
  assert.equal(raison({ siret: `${SIREN}00099` }), 'siret_hors_fiche')
  assert.equal(raison({ nom: 'Boulangerie Martin' }), 'nom_absent')
  assert.equal(raison({ cp: '83100' }), 'adresse_differente')
  assert.equal(raison({ voie: 'Avenue de la République' }), 'adresse_differente')
  assert.equal(raison({ num: '12' }), 'adresse_differente')
  assert.equal(raison({ site: 'https://www.autre-boulangerie.fr' }), 'autre_domaine')
  const plateforme = preuveDuSite({
    pages: [{ url: 'https://dupont.wixsite.com/', html: ACCUEIL }], entreprise: ENTREPRISE, fiche: FICHE, domaine: 'dupont.wixsite.com',
    options: { osm_siret: true }, osm: { objets: [{ ...OBJET, site: 'https://dupont.wixsite.com' }] },
  })
  assert.equal(plateforme.type, null)
})

test('osm_siret ne lève jamais le veto d’un site qui cite le SIREN d’un autre', () => {
  const r = preuveDuSite({
    pages: pages('<p>Dupont et Fils</p><p>Mentions : SAS Martin, RCS Paris 812 345 676</p>'),
    entreprise: ENTREPRISE, fiche: FICHE, domaine: 'www.dupontetfils.fr', options: { osm_siret: true },
    osm: { objets: [{ ...OBJET, url: 'https://www.openstreetmap.org/node/101' }] },
  })
  assert.equal(r.type, null)
  assert.equal(r.veto, 'siren_conflit')
  assert.equal(r.bloquee, 'osm_siret')
})

// ——— v2 : la carte locale, piste et preuve ———

function toile(routes) {
  const appels = []
  return {
    appels,
    fetchImplementation: async (url) => {
      appels.push(String(url))
      const route = routes[String(url)]
      if (typeof route === 'string') return new Response(route, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
      return new Response('introuvable', { status: 404, headers: { 'content-type': 'text/html' } })
    },
  }
}
const annuaire = (domaines) => ({
  a: async (hote) => (domaines.some((d) => hote === d || hote === `www.${d}`) ? { statut: 'ok', valeurs: ['93.184.216.34'] } : { statut: 'nxdomain', valeurs: [] }),
  aaaa: async () => ({ statut: 'vide', valeurs: [] }),
  mx: async (domaine) => ({ statut: 'ok', valeurs: [{ exchange: `mx.${domaine}`, priority: 10 }] }),
})
function horloge() {
  let t = 0
  return { maintenant: () => t, attendre: async (ms) => { t += ms } }
}
// Un site que rien ne relie à l'entreprise : ni SIREN, ni nom de domaine deviné.
const ENTREPRISE_V2 = { ...ENTREPRISE, nom: 'DUPONT ET FILS' }
const SITE_CARTE = 'https://www.pains-du-port.fr'

test('v2 : la carte locale remplace l’Overpass public ; son site prouvé par osm_siret, jamais sans le drapeau', async () => {
  const routes = { [`${SITE_CARTE}/`]: ACCUEIL, [`${SITE_CARTE}/contact`]: '<p>Écrivez-nous : contact@pains-du-port.fr</p>' }
  const objet = { ...OBJET, site: SITE_CARTE }
  const lues = []
  const pistesOsm = async (siren) => {
    lues.push(siren)
    return pistesDepuisEnregistrements([objet], siren)
  }
  const commun = () => {
    const temps = horloge()
    return { resolveur: annuaire(['pains-du-port.fr']), maintenant: temps.maintenant, attendre: temps.attendre, fiche: FICHE, sources: { wikidata: false, osm: false, rdap: false }, pistesOsm }
  }
  const web = toile(routes)
  const r = await chercherSurLeSiteV2(ENTREPRISE_V2, { ...commun(), fetchImplementation: web.fetchImplementation, preuves: { osm_siret: true, siren_parent: false } })
  assert.deepEqual(lues, [SIREN])
  assert.equal(r.origineSite, 'osm')
  assert.equal(r.preuve?.type, 'osm_siret')
  assert.equal(r.email, 'contact@pains-du-port.fr')
  assert.ok(!web.appels.some((u) => u.includes('overpass')), 'jamais l’Overpass public')

  // Sans le drapeau de preuve : une piste relue, rien de prouvé.
  const sans = await chercherSurLeSiteV2(ENTREPRISE_V2, { ...commun(), fetchImplementation: toile(routes).fetchImplementation, preuves: { siren_parent: false } })
  assert.equal(sans.preuve, null)
  assert.equal(sans.email, null)
})

// ——— Cascade : drapeau, adresses de la carte, provenance ———

const maintenant = new Date('2026-11-14T10:00:00Z')
const URL_101 = 'https://www.openstreetmap.org/node/101'

function fausseBase(objets = [OBJET]) {
  const etat = { cache: new Map(), journal: [], lectures: 0 }
  return {
    etat,
    base: {
      lireCache: async (siren) => etat.cache.get(siren) || null,
      ecrireCache: async (ligne) => { etat.cache.set(ligne.siren, ligne) },
      journaliser: async (ligne) => { etat.journal.push(ligne) },
      depenseDuJour: async () => 0,
      appelsGratuitsDuJour: async () => 0,
      recherchesGratuitesRestantes: async () => 0,
      reserverSessionSmtp: async () => 'ok',
      lireOsm: async () => {
        etat.lectures += 1
        return objets
      },
    },
  }
}
const SANS_SITE = Object.freeze({
  site: null, domaine: null, hebergeur: false, preuve: null, origineSite: null, portail: null, email: null, sourceUrl: null,
  rang: null, horsDomaine: false, webmail: false, nature: null, observees: [], mx: null, dirigeants: [], cause: 'site_non_prouve',
})
const PROUVE_SANS_ADRESSE = Object.freeze({
  ...SANS_SITE, site: SITE, domaine: 'dupontetfils.fr', preuve: { type: 'siren', detail: {} }, origineSite: 'raison_sociale',
  mx: { joignable: true, fournisseur: 'autre' }, cause: null,
})
function fauxV2(resultat) {
  const appels = []
  return { appels, siteV2: async (entreprise, deps) => { appels.push(deps); return resultat } }
}
function fauxSmtp(conclusion, autres = {}) {
  const appels = []
  return {
    appels,
    smtp: {
      verifier: async (demande) => {
        appels.push(demande)
        if (conclusion instanceof Error) throw conclusion
        return { domaine: demande.domaine, fournisseur: 'autre', catchAll: false, joignable: true, bloque: false, resultats: demande.adresses.map((email) => ({ email, conclusion })), ...autres }
      },
      attendre: async () => {},
    },
  }
}
const deps = (base, surcharge = {}) => ({
  base,
  maintenant,
  versionSite: 2,
  osm: true,
  resolveur: { a: async () => ({}), mx: async () => ({}) },
  optionsV2: { fiche: FICHE, preuves: { siren_parent: false } },
  fetchImplementation: async () => { throw new Error('aucun réseau dans ces essais') },
  natureJuridique: async () => ({ natureJuridique: '5499', entrepreneurIndividuel: false }),
  ...surcharge,
})
const sansAdresseDansLeJournal = (etat) => assert.ok(!JSON.stringify(etat.journal).includes('@'), 'jamais d’adresse dans le journal')

test('cascade : drapeau éteint (défaut), la carte n’est ni lue ni passée à la v2', async () => {
  const { base, etat } = fausseBase([{ ...OBJET, email: 'contact@dupontetfils.fr' }])
  const v2 = fauxV2(PROUVE_SANS_ADRESSE)
  const r = await chercherAdresse(ENTREPRISE, deps(base, { osm: false, siteV2: v2.siteV2 }))
  assert.equal(r, null)
  assert.equal(etat.lectures, 0)
  assert.equal(v2.appels[0].pistesOsm, undefined)
  assert.equal(v2.appels[0].preuves.osm_siret, undefined)
})

test('cascade : allumé, la v2 reçoit la carte locale et la preuve osm_siret ; une lecture par entreprise', async () => {
  const { base, etat } = fausseBase()
  const v2 = fauxV2(SANS_SITE)
  await chercherAdresse(ENTREPRISE, deps(base, { siteV2: v2.siteV2 }))
  assert.equal(typeof v2.appels[0].pistesOsm, 'function')
  assert.deepEqual(v2.appels[0].preuves, { siren_parent: false, osm_siret: true })
  const pistes = await v2.appels[0].pistesOsm(SIREN)
  assert.deepEqual(pistes.sites, [SITE])
  await v2.appels[0].pistesOsm(SIREN)
  assert.equal(etat.lectures, 1)
})

test('cascade : boîte de la carte au domaine prouvé, valide sans catch-all → vérifiée, provenance OpenStreetMap', async () => {
  const { base, etat } = fausseBase([{ ...OBJET, email: 'rh@dupontetfils.fr' }])
  const verif = fauxSmtp('valide')
  const r = await chercherAdresse(ENTREPRISE, deps(base, { siteV2: fauxV2(PROUVE_SANS_ADRESSE).siteV2, smtp: verif.smtp }))
  assert.equal(r.email, 'rh@dupontetfils.fr')
  assert.equal(r.nature, 'verifiee_web')
  assert.equal(r.sourceUrl, URL_101)
  assert.equal(r.preuveSite, 'siren')
  assert.deepEqual(verif.appels, [{ domaine: 'dupontetfils.fr', adresses: ['rh@dupontetfils.fr'] }])
  assert.deepEqual(provenanceDuContact(r), { statut: 'verified', fournisseur: 'smtp-spontao:valid:role:osm', verifieLe: maintenant.toISOString() })
  assert.equal(etat.cache.get(SIREN).source_url, URL_101, 'la provenance reste avec l’adresse au cache')
  sansAdresseDansLeJournal(etat)
  // Relue au cache : même provenance.
  const relue = await chercherAdresse(ENTREPRISE, deps(base, { siteV2: fauxV2(PROUVE_SANS_ADRESSE).siteV2, smtp: verif.smtp }))
  assert.equal(provenanceDuContact(relue).fournisseur, 'smtp-spontao:valid:role:osm')
})

test('cascade : au domaine prouvé, un doute (catch-all) la garde non vérifiée ; « invalide » l’écarte', async () => {
  const doute = fausseBase([{ ...OBJET, email: 'rh@dupontetfils.fr' }])
  const r = await chercherAdresse(ENTREPRISE, deps(doute.base, { siteV2: fauxV2(PROUVE_SANS_ADRESSE).siteV2, smtp: fauxSmtp('catch_all', { catchAll: true }).smtp }))
  assert.equal(r.nature, 'publiee')
  assert.deepEqual(provenanceDuContact(r), { statut: 'published', fournisseur: 'osm:au_domaine:site', verifieLe: null })

  const refus = fausseBase([{ ...OBJET, email: 'rh@dupontetfils.fr' }])
  const verif = fauxSmtp('invalide')
  const rien = await chercherAdresse(ENTREPRISE, deps(refus.base, { siteV2: fauxV2(PROUVE_SANS_ADRESSE).siteV2, smtp: verif.smtp }))
  assert.equal(rien?.email ?? null, null)
})

test('cascade : en préparation, la boîte au domaine prouvé est prête sans session SMTP (contrôlée au clic)', async () => {
  const { base } = fausseBase([{ ...OBJET, email: 'rh@dupontetfils.fr' }])
  const verif = fauxSmtp('valide')
  const r = await chercherAdresse(ENTREPRISE, deps(base, { siteV2: fauxV2(PROUVE_SANS_ADRESSE).siteV2, smtp: verif.smtp, preparation: true }))
  assert.equal(r.prete, true)
  assert.equal(r.nature, 'publiee')
  assert.equal(verif.appels.length, 0)
})

test('cascade : boîte de la carte hors du domaine prouvé (ou sans site) gardée seulement si le vérificateur la dit valide', async () => {
  const objets = [{ ...OBJET, site: null, email: 'contact@boulangeries-du-var.fr' }]
  // Sans site prouvé, valide sans catch-all : gardée, provenance la carte.
  const valide = fausseBase(objets)
  const r = await chercherAdresse(ENTREPRISE, deps(valide.base, { siteV2: fauxV2(SANS_SITE).siteV2, smtp: fauxSmtp('valide').smtp }))
  assert.equal(r.email, 'contact@boulangeries-du-var.fr')
  assert.equal(r.nature, 'verifiee_web')
  assert.equal(provenanceDuContact(r).fournisseur, 'smtp-spontao:valid:role:osm')
  sansAdresseDansLeJournal(valide.etat)

  // Catch-all : jamais gardée, l'entreprise est conclue sans adresse.
  const toutAccepte = fausseBase(objets)
  assert.equal(await chercherAdresse(ENTREPRISE, deps(toutAccepte.base, { siteV2: fauxV2(SANS_SITE).siteV2, smtp: fauxSmtp('catch_all', { catchAll: true }).smtp })), null)
  assert.equal(toutAccepte.etat.cache.get(SIREN).statut, 'introuvable')

  // Vérificateur en panne : rien de gardé, rien de conclu (la carte reste à essayer).
  const panne = fausseBase(objets)
  const erreur = Object.assign(new Error('panne'), { status: 500 })
  assert.equal(await chercherAdresse(ENTREPRISE, deps(panne.base, { siteV2: fauxV2(SANS_SITE).siteV2, smtp: fauxSmtp(erreur).smtp })), null)
  assert.notEqual(panne.etat.cache.get(SIREN)?.statut, 'introuvable')

  // Sans vérificateur : l'étape n'existe pas, aucune adresse.
  const sansVerif = fausseBase(objets)
  assert.equal(await chercherAdresse(ENTREPRISE, deps(sansVerif.base, { siteV2: fauxV2(SANS_SITE).siteV2 })), null)
})

test('réglages : ADRESSES_OSM éteint par défaut, « oui » seulement l’allume', () => {
  assert.equal(reglagesDepuisEnvironnement({}).osm, false)
  assert.equal(reglagesDepuisEnvironnement({ ADRESSES_OSM: 'true' }).osm, false)
  assert.equal(reglagesDepuisEnvironnement({ ADRESSES_OSM: 'oui' }).osm, true)
  assert.equal(dependancesDepuisEnvironnement({ ADRESSES_OSM: 'oui' }, { fetchImplementation: async () => { throw new Error('réseau') } }).cascade.osm, true)
  assert.equal(dependancesDepuisEnvironnement({}, { fetchImplementation: async () => { throw new Error('réseau') } }).cascade.osm, false)
  // La carte publique reste hors des sources par défaut.
  assert.equal(reglagesDepuisEnvironnement({ ADRESSES_OSM: 'oui' }).sources.osm, false)
})
