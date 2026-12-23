import assert from 'node:assert/strict'
import test from 'node:test'
import {
  adressesDuDomaine,
  chercherSurLeSite,
  domainesCandidats,
  horsSujet,
  porteLeSiren,
} from '../functions/_shared/site-officiel.mjs'
import {
  chercherAdresse,
  coutEstime,
  domainesExclusDepuis,
  issueDePreparation,
  JOURS_CACHE,
  JOURS_CACHE_NEGATIF_RECHERCHE,
  JOURS_CACHE_NON_CONTROLEE,
  JOURS_CACHE_VERIFIEE,
  provenanceDuContact,
} from '../functions/_shared/cascade-adresses.mjs'
import { reglagesDepuisEnvironnement } from '../functions/_shared/adresse-entreprise.mjs'

const SIREN = '999000003'
const mxPartout = async () => [{ exchange: 'mx', preference: 10 }]

function page(html, url) {
  return { ok: true, status: 200, url, headers: { get: () => 'text/html' }, text: async () => html }
}
function web(pages, autres = () => null) {
  const appels = []
  const fetchImplementation = async (url, init) => {
    const adresse = String(url)
    appels.push(adresse)
    if (pages[adresse] !== undefined) return page(pages[adresse], adresse)
    const autre = autres(adresse, init)
    if (autre) return autre
    return { ok: false, status: 404, headers: { get: () => '' }, text: async () => '' }
  }
  return { fetchImplementation, appels }
}

test('domaines tirés du nom légal et des sigles', () => {
  const domaines = domainesCandidats('ARVAND THILOR SAS (AT SAS)')
  assert.ok(domaines.includes('arvandthilor.fr'))
  assert.ok(domaines.includes('arvand-thilor.com'))
  assert.ok(domainesCandidats('J&M SCOOTER (JM MOTORS)').includes('jmmotors.fr'))
  assert.ok(domainesCandidats('ÉLECTRICITÉ DE FRANCE (EDF)').includes('edf.fr'))
  assert.deepEqual(domainesCandidats(''), [])
})

test('le SIREN prouve le site, groupé ou non, jamais un morceau d’autre nombre', () => {
  assert.ok(porteLeSiren('RCS Toulon 999 000 003', SIREN))
  assert.ok(porteLeSiren('SIRET 999 000 003 00017', SIREN))
  assert.ok(porteLeSiren('SIRET 99900000300017', SIREN))
  assert.ok(!porteLeSiren('99900000300017999', SIREN))
  assert.ok(porteLeSiren('SIREN&nbsp;999.000.003', SIREN))
  assert.ok(!porteLeSiren('Tél. 1999000003', SIREN))
  assert.ok(!porteLeSiren('rien ici', SIREN))
  assert.ok(!porteLeSiren('999000003', 'abc'))
})

test('seules les adresses du domaine, sans les boîtes hors sujet', () => {
  const html = `recrutement@exemple.fr, contact@autre.fr, privacy@exemple.fr,
    protection_vie-privee@exemple.fr, serviceclientweb@exemple.fr, rh&#64;exemple.fr, jobs@lyon.exemple.fr`
  assert.deepEqual(adressesDuDomaine(html, 'exemple.fr').sort(), ['jobs@lyon.exemple.fr', 'recrutement@exemple.fr', 'rh@exemple.fr'])
  assert.ok(horsSujet('no-reply@x.fr'))
  assert.ok(!horsSujet('direction@x.fr'))
})

test('sans SIREN sur le site, un homonyme n’est jamais retenu', async () => {
  const { fetchImplementation } = web({
    'https://www.arvandthilor.fr/': '<a href="/contact">Contact</a> contact@arvandthilor.fr',
    'https://www.arvandthilor.fr/contact': 'Écrivez à contact@arvandthilor.fr',
  })
  assert.equal(await chercherSurLeSite({ nom: 'ARVAND THILOR', siren: SIREN }, { fetchImplementation, resoudreMx: mxPartout }), null)
})

test('site prouvé : la meilleure adresse du domaine, domaine joignable', async () => {
  const { fetchImplementation } = web({
    'https://www.arvandthilor.fr/': '<a href="/mentions-legales">Mentions</a><a href="/nous-rejoindre">Carrières</a> contact@arvandthilor.fr',
    'https://www.arvandthilor.fr/mentions-legales': 'SAS au capital… RCS 999 000 003. privacy@arvandthilor.fr',
    'https://www.arvandthilor.fr/nous-rejoindre': 'Candidatures : recrutement@arvandthilor.fr',
  })
  const trouvee = await chercherSurLeSite({ nom: 'ARVAND THILOR', siren: SIREN }, { fetchImplementation, resoudreMx: mxPartout })
  assert.equal(trouvee.site, 'arvandthilor.fr')
  assert.equal(trouvee.email, 'recrutement@arvandthilor.fr')
  assert.equal(trouvee.sourceUrl, 'https://www.arvandthilor.fr/nous-rejoindre')
  const sansMx = await chercherSurLeSite({ nom: 'ARVAND THILOR', siren: SIREN }, { fetchImplementation, resoudreMx: async () => [] })
  assert.deepEqual(sansMx, { site: 'arvandthilor.fr', portail: null })
})

function fausseBase(initial = {}) {
  const etat = { cache: new Map(Object.entries(initial)), journal: [], depense: 0, gratuits: 0, gratuitesRestantes: 0 }
  return {
    etat,
    base: {
      lireCache: async (siren) => etat.cache.get(siren) || null,
      ecrireCache: async (ligne) => { etat.cache.set(ligne.siren, ligne) },
      journaliser: async (ligne) => { etat.journal.push(ligne) },
      depenseDuJour: async () => etat.depense,
      appelsGratuitsDuJour: async () => etat.gratuits,
      recherchesGratuitesRestantes: async () => etat.gratuitesRestantes,
    },
  }
}
const maintenant = new Date('2026-09-23T22:00:00Z')
// Rien de conclu : aucun échec au cache, et jamais une adresse. Seule la
// mémoire de reprise (en_suspens, un jour) peut y être : le site prouvé et ce
// qui a déjà été payé ou conclu, pour que la reprise ne le repaie pas (036).
function pasDEchecAuCache(etat, message) {
  const ligne = etat.cache.get(SIREN)
  if (!ligne) return
  assert.equal(ligne.statut, 'en_suspens', message)
  assert.equal(ligne.email, null, message)
  assert.equal(ligne.nature, null, message)
}

test('cascade : le cache répond sans rien chercher, trouvé comme introuvable', async () => {
  const { base, etat } = fausseBase({
    [SIREN]: { statut: 'trouvee', email: 'rh@x.fr', source_url: 'https://x.fr/rh', expire_le: '2026-12-01T00:00:00Z' },
    '111111111': { statut: 'introuvable', email: null, expire_le: '2026-10-10T00:00:00Z' },
  })
  const { fetchImplementation, appels } = web({})
  const deps = { base, resoudreMx: mxPartout, fetchImplementation, maintenant }
  assert.equal((await chercherAdresse({ nom: 'X', siren: SIREN }, deps)).etape, 'cache')
  assert.equal(await chercherAdresse({ nom: 'Y', siren: '111111111' }, deps), null)
  assert.deepEqual(appels, [])
  assert.deepEqual(etat.journal.map((l) => l.etape), ['cache', 'cache_negatif'])
})

test('cascade : le site gratuit passe avant l’IA et remplit le cache 90 jours', async () => {
  const { base, etat } = fausseBase()
  const { fetchImplementation, appels } = web({
    'https://www.arvandthilor.fr/': 'RCS 999000003 — recrutement@arvandthilor.fr',
  })
  const trouvee = await chercherAdresse({ nom: 'ARVAND THILOR', siren: SIREN }, {
    base, resoudreMx: mxPartout, fetchImplementation, maintenant,
    ia: [{ fournisseur: 'openai', cle: 'k', modele: 'gpt-5-nano', gratuit: false }],
  })
  assert.equal(trouvee.etape, 'site')
  assert.ok(!appels.some((a) => a.includes('openai')))
  assert.equal(etat.cache.get(SIREN).expire_le, '2026-12-22T22:00:00.000Z')
  assert.equal(etat.journal.at(-1).cout_usd, 0)
})

const reponseOpenAI = (objet, recherches = 1) => ({
  ok: true,
  status: 200,
  json: async () => ({
    output: [
      ...Array.from({ length: recherches }, () => ({ type: 'web_search_call' })),
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(objet) }] },
    ],
    usage: { input_tokens: 10_000, output_tokens: 2_000 },
  }),
})

test('cascade : l’IA en dernier recours, coût journalisé, échec gardé 30 jours', async () => {
  const { base, etat } = fausseBase()
  const { fetchImplementation } = web({}, (adresse) => (adresse === 'https://api.openai.com/v1/responses'
    ? reponseOpenAI({ site: null, adresses: [] }, 2) : null))
  const trouvee = await chercherAdresse({ nom: 'Inconnue', siren: SIREN }, {
    base, resoudreMx: mxPartout, fetchImplementation, maintenant,
    ia: [{ fournisseur: 'openai', cle: 'k', modele: 'gpt-5-nano', gratuit: false }],
  })
  assert.equal(trouvee, null)
  const ligne = etat.journal.find((l) => l.etape === 'ia_payante')
  assert.equal(ligne.recherches_web, 2)
  assert.equal(ligne.cout_usd, coutEstime({ modele: 'gpt-5-nano', gratuit: false, recherches: 2, jetonsEntree: 10_000, jetonsSortie: 2_000 }))
  assert.equal(ligne.cout_usd, 0.0213)
  assert.equal(etat.cache.get(SIREN).statut, 'introuvable')
  assert.equal(etat.cache.get(SIREN).expire_le, '2026-10-23T22:00:00.000Z')
})

test('cascade : plafond du jour atteint, rien de payé ni de conclu', async () => {
  const { base, etat } = fausseBase()
  etat.depense = 1
  const { fetchImplementation, appels } = web({})
  await assert.rejects(
    chercherAdresse({ nom: 'Inconnue', siren: SIREN }, {
      base, resoudreMx: mxPartout, fetchImplementation, maintenant, plafondUsdJour: 1,
      ia: [{ fournisseur: 'openai', cle: 'k', modele: 'gpt-5-nano', gratuit: false }],
    }),
    (erreur) => erreur.message === 'budget_du_jour_atteint' && erreur.retryable === true,
  )
  assert.ok(!appels.some((a) => a.includes('openai')))
  assert.equal(etat.cache.has(SIREN), false, 'pas de cache négatif : l’entreprise n’a pas eu sa chance')
})

test('cascade : quota gratuit épuisé, on passe au payant ; recherche vaine, on ne repaie pas', async () => {
  const { base, etat } = fausseBase()
  etat.gratuits = 500
  let appelsIa = 0
  const { fetchImplementation } = web({}, (adresse) => {
    if (adresse.startsWith('https://api.openai.com/')) { appelsIa += 1; return reponseOpenAI({ site: null, adresses: [] }) }
    if (adresse.startsWith('https://generativelanguage')) throw new Error('le gratuit ne doit pas être appelé')
    return null
  })
  await chercherAdresse({ nom: 'Inconnue', siren: SIREN }, {
    base, resoudreMx: mxPartout, fetchImplementation, maintenant,
    ia: [
      { fournisseur: 'gemini', cle: 'g', modele: 'gemini-2.5-flash-lite', gratuit: true, quotaJour: 500 },
      { fournisseur: 'openai', cle: 'k', modele: 'gpt-5-nano', gratuit: false },
      { fournisseur: 'openai', cle: 'k', modele: 'gpt-5-nano', gratuit: false },
    ],
  })
  assert.equal(appelsIa, 1)
})

test('coût : quota gratuit de recherches déduit, modèle sans tarif refusé', () => {
  assert.equal(coutEstime({ modele: 'gemini-3.1-flash-lite', gratuit: false, recherches: 2, jetonsEntree: 0, jetonsSortie: 0, recherchesGratuitesRestantes: 5 }), 0)
  assert.equal(coutEstime({ modele: 'gemini-3.1-flash-lite', gratuit: false, recherches: 2, jetonsEntree: 0, jetonsSortie: 0 }), 0.028)
  assert.throws(() => coutEstime({ modele: 'inconnu', gratuit: false, recherches: 0, jetonsEntree: 0, jetonsSortie: 0 }))
  assert.equal(coutEstime({ modele: 'inconnu', gratuit: true, recherches: 9, jetonsEntree: 9, jetonsSortie: 9 }), 0)
})

// ——— v2 : recherche web, vérification SMTP, déduction ———

const ENTREPRISE = { nom: 'DUPONT ET FILS', ville: 'TOULON', codePostal: '83000', siren: SIREN, tranche: '11' }
const FICHE = { siren: SIREN, nom: 'DUPONT ET FILS', dirigeants: [], tranche: '11', naf: '10.71C' }
const GERANT = { type: 'personne', prenoms: 'Jean Paul', nom: 'DUPONT', qualite: 'Gérant', siren: null }

// Résultat de chercherSurLeSiteV2, au format réel.
function siteV2Prouve(surcharge = {}) {
  return {
    site: 'https://www.dupontetfils.fr',
    domaine: 'dupontetfils.fr',
    hebergeur: false,
    preuve: { type: 'siren', detail: {} },
    origineSite: 'raison_sociale',
    portail: null,
    email: 'contact@dupontetfils.fr',
    sourceUrl: 'https://www.dupontetfils.fr/contact',
    rang: 5,
    horsDomaine: false,
    webmail: false,
    nature: 'publiee',
    observees: [
      { email: 'contact@dupontetfils.fr', horsDomaine: false, webmail: false, contexte: 'contact', source: 'texte', url: 'https://www.dupontetfils.fr/contact' },
      { email: 'recrutement@dupontetfils.fr', horsDomaine: false, webmail: false, contexte: 'recrutement', source: 'texte', url: 'https://www.dupontetfils.fr/emploi' },
      { email: 'boulangerie.dupont@gmail.com', horsDomaine: true, webmail: true, contexte: 'contact', source: 'texte', url: 'https://www.dupontetfils.fr/contact' },
    ],
    mx: { joignable: true, fournisseur: 'autre' },
    dirigeants: [GERANT],
    cause: null,
    trace: { requetes: 4, dureeMs: 10, domainesEssayes: ['dupontetfils.fr'], causes: {}, pages: 3 },
    ...surcharge,
  }
}
const SANS_SITE = Object.freeze({
  site: null, domaine: null, hebergeur: false, preuve: null, origineSite: null, portail: null, email: null, sourceUrl: null,
  rang: null, horsDomaine: false, webmail: false, nature: null, observees: [], mx: null, dirigeants: [], cause: 'site_non_prouve',
})

// Faux v2 : `premier` pour le passage sans piste, `avecPistes` pour le second.
function fauxV2({ premier = siteV2Prouve(), avecPistes = SANS_SITE } = {}) {
  const appels = []
  const siteV2 = async (entreprise, deps) => {
    appels.push({ entreprise, deps })
    return deps.pistes ? avecPistes : premier
  }
  return { siteV2, appels }
}

// Faux vérificateur : `avis(domaine, adresses, n)` rend la réponse ou lève.
function fauxSmtp(avis, options = {}) {
  const appels = []
  const attentes = []
  return {
    appels,
    attentes,
    smtp: {
      verifier: async (demande) => {
        appels.push(demande)
        return avis(demande.domaine, demande.adresses, appels.length)
      },
      attendre: async (ms) => { attentes.push(ms) },
      ...options,
    },
  }
}
const reponseSmtp = (domaine, conclusions, autres = {}) => ({
  domaine,
  fournisseur: 'autre',
  catchAll: false,
  joignable: true,
  bloque: false,
  resultats: Object.entries(conclusions).map(([email, conclusion]) => ({ email, conclusion })),
  ...autres,
})
const toutes = (conclusion, autres) => (domaine, adresses) => reponseSmtp(domaine, Object.fromEntries(adresses.map((a) => [a, conclusion])), autres)
const occupe = (secondes) => Object.assign(new Error('smtp_indisponible'), { retryable: true, status: 429, retryAfterS: secondes })

function depsV2(base, surcharge = {}) {
  return {
    base,
    maintenant,
    versionSite: 2,
    resolveur: { a: async () => ({}), mx: async () => ({}) },
    optionsV2: { fiche: FICHE },
    fetchImplementation: async () => { throw new Error('aucun réseau dans ces essais') },
    natureJuridique: async () => ({ natureJuridique: '5499', entrepreneurIndividuel: false }),
    ...surcharge,
  }
}
const sansAdresseDansLeJournal = (etat) => assert.ok(!JSON.stringify(etat.journal).includes('@'), 'jamais d’adresse dans le journal')
const SANS_ADRESSE = Object.freeze(siteV2Prouve({ email: null, sourceUrl: null, nature: null, observees: [], cause: 'aucune_adresse' }))

test('v2 : adresse publiée confirmée par SMTP → « publiee_verifiee », 30 jours de cache', async () => {
  const { base, etat } = fausseBase()
  const v2 = fauxV2()
  const verif = fauxSmtp(toutes('valide'))
  const trouvee = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2, smtp: verif.smtp }))
  assert.equal(trouvee.email, 'contact@dupontetfils.fr')
  assert.equal(trouvee.nature, 'publiee_verifiee')
  assert.equal(trouvee.etape, 'site')
  assert.equal(trouvee.verifieLe, maintenant.toISOString())
  assert.equal(trouvee.preuveSite, 'siren')
  // Une seule session : l'adresse retenue d'abord, puis les autres du domaine, sans la boîte Gmail.
  assert.deepEqual(verif.appels, [{ domaine: 'dupontetfils.fr', adresses: ['contact@dupontetfils.fr', 'recrutement@dupontetfils.fr'] }])
  const ligne = etat.cache.get(SIREN)
  assert.equal(ligne.nature, 'publiee_verifiee')
  assert.equal(ligne.version_site, 2)
  assert.equal(ligne.verifie_le, maintenant.toISOString())
  assert.equal(ligne.expire_le, new Date(maintenant.getTime() + JOURS_CACHE_VERIFIEE * 86_400_000).toISOString())
  assert.deepEqual(etat.journal.map((l) => [l.etape, l.motif]), [['site', null], ['smtp', 'valide']])
  sansAdresseDansLeJournal(etat)
  assert.deepEqual(provenanceDuContact(trouvee), { statut: 'verified', fournisseur: 'site-officiel:publiee_verifiee:site', verifieLe: maintenant.toISOString() })
  // Les sources par défaut excluent la carte OpenStreetMap (usage commercial interdit).
  assert.deepEqual(v2.appels[0].deps.sources, { wikidata: true, osm: false, rdap: true })
  assert.equal(v2.appels[0].deps.fiche, FICHE)

  // Relue au cache : même nature, même provenance d'origine, aucune session de plus.
  const relue = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2, smtp: verif.smtp }))
  assert.equal(relue.etape, 'cache')
  assert.equal(provenanceDuContact(relue).fournisseur, 'site-officiel:publiee_verifiee:site')
  assert.equal(verif.appels.length, 1)
})

test('v2 : l’adresse refusée est écartée, la suivante du site prend sa place ; un doute la laisse publiée', async () => {
  const { base, etat } = fausseBase()
  const verif = fauxSmtp((domaine) => reponseSmtp(domaine, { 'contact@dupontetfils.fr': 'invalide', 'recrutement@dupontetfils.fr': 'inconnu' }))
  const trouvee = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2().siteV2, smtp: verif.smtp }))
  assert.equal(trouvee.email, 'recrutement@dupontetfils.fr')
  assert.equal(trouvee.nature, 'publiee')
  assert.equal(trouvee.sourceUrl, 'https://www.dupontetfils.fr/emploi')
  assert.equal(trouvee.verifieLe, null)
  // Non jugée (serveur sans réponse pour elle) : un jour, puis de nouveau au
  // vérificateur, plutôt que 90 jours payés par d'autres sans contrôle.
  assert.equal(etat.cache.get(SIREN).expire_le, new Date(maintenant.getTime() + JOURS_CACHE_NON_CONTROLEE * 86_400_000).toISOString())
  assert.equal(etat.cache.get(SIREN).controle_smtp_le, null)
  assert.equal(etat.journal.at(-1).motif, 'inconnu')
  assert.deepEqual(provenanceDuContact(trouvee), { statut: 'published', fournisseur: 'site-officiel:publiee:site', verifieLe: null })

  // Domaine qui accepte tout : « valide » ne prouve rien, l'adresse reste publiée.
  const { base: base2, etat: etat2 } = fausseBase()
  const tout = fauxSmtp(toutes('valide', { catchAll: true }))
  assert.equal((await chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: fauxV2().siteV2, smtp: tout.smtp }))).nature, 'publiee')
  assert.equal(etat2.journal.at(-1).motif, 'catch_all')
  // Un serveur qui accepte tout a dit tout ce qu'il dira : avis daté, 90 jours.
  assert.equal(etat2.cache.get(SIREN).controle_smtp_le, maintenant.toISOString())
  assert.equal(etat2.cache.get(SIREN).expire_le, '2026-12-22T22:00:00.000Z')

  // Vérificateur en panne : l'adresse publiée reste envoyable, publiée.
  const { base: base3, etat: etat3 } = fausseBase()
  const panne = fauxSmtp(() => { throw Object.assign(new Error('smtp_indisponible'), { retryable: true, status: 503 }) })
  assert.equal((await chercherAdresse(ENTREPRISE, depsV2(base3, { siteV2: fauxV2().siteV2, smtp: panne.smtp }))).nature, 'publiee')
  assert.equal(etat3.journal.at(-1).motif, 'indisponible')
  assert.equal(etat3.cache.get(SIREN).controle_smtp_le, null)
  assert.equal(etat3.cache.get(SIREN).expire_le, new Date(maintenant.getTime() + 86_400_000).toISOString())

  // Une boîte Gmail rattachée passe aussi au vérificateur, seule, sur son
  // propre domaine : confirmée, elle garde sa nature et reste publiée.
  const { base: base4, etat: etat4 } = fausseBase()
  const gmail = fauxSmtp(toutes('valide'))
  const webmail = await chercherAdresse(ENTREPRISE, depsV2(base4, {
    siteV2: fauxV2({ premier: siteV2Prouve({ email: 'boulangerie.dupont@gmail.com', nature: 'publiee_webmail', webmail: true, horsDomaine: true }) }).siteV2,
    smtp: gmail.smtp,
  }))
  assert.equal(webmail.nature, 'publiee_webmail')
  assert.deepEqual(gmail.appels, [{ domaine: 'gmail.com', adresses: ['boulangerie.dupont@gmail.com'] }])
  assert.deepEqual(provenanceDuContact(webmail), { statut: 'published', fournisseur: 'site-officiel:publiee_webmail:site', verifieLe: null })
  assert.equal(etat4.cache.get(SIREN).controle_smtp_le, maintenant.toISOString())
})

test('v2 : toutes les publiées refusées, les boîtes de fonction déduites et confirmées → « verifiee_smtp »', async () => {
  const { base, etat } = fausseBase()
  const verif = fauxSmtp((domaine, adresses, n) => (n === 1
    ? toutes('invalide')(domaine, adresses)
    : reponseSmtp(domaine, Object.fromEntries(adresses.map((a) => [a, a.startsWith('rh@') ? 'valide' : 'invalide'])))))
  const trouvee = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2().siteV2, smtp: verif.smtp }))
  assert.equal(trouvee.email, 'rh@dupontetfils.fr')
  assert.equal(trouvee.nature, 'verifiee_smtp')
  assert.equal(trouvee.etape, 'deduction_smtp')
  assert.equal(trouvee.motif, 'valide_role')
  assert.equal(trouvee.personName, null)
  assert.equal(trouvee.sourceUrl, null)
  // Sans l'option, aucune adresse de dirigeant n'est essayée ; jamais les adresses déjà refusées.
  assert.ok(verif.appels[1].adresses.every((a) => !a.includes('jean') && !a.startsWith('dupont@')))
  assert.ok(!verif.appels[1].adresses.includes('contact@dupontetfils.fr'))
  assert.ok(verif.appels[1].adresses.length <= 4)
  assert.deepEqual(etat.journal.map((l) => [l.etape, l.motif]), [['site', null], ['smtp', 'invalide'], ['deduction_smtp', 'valide_role']])
  assert.equal(etat.cache.get(SIREN).etape, 'deduction_smtp')
  assert.equal(etat.cache.get(SIREN).nature, 'verifiee_smtp')
  sansAdresseDansLeJournal(etat)
  assert.deepEqual(provenanceDuContact(trouvee), { statut: 'verified', fournisseur: 'smtp-spontao:valid:role', verifieLe: maintenant.toISOString() })
  assert.equal(provenanceDuContact(await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2().siteV2 }))).fournisseur, 'smtp-spontao:valid:role')
})

test('v2 : adresse d’un dirigeant déduite seulement sur option, nom et qualité du registre', async () => {
  const { base } = fausseBase()
  const verif = fauxSmtp((domaine, adresses) => reponseSmtp(domaine, Object.fromEntries(adresses.map((a) => [a, a.startsWith('jean.dupont@') ? 'valide' : 'invalide']))), { personnes: true })
  const trouvee = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2, smtp: verif.smtp }))
  assert.equal(trouvee.email, 'jean.dupont@dupontetfils.fr')
  assert.equal(trouvee.motif, 'valide_personne')
  assert.equal(trouvee.personName, 'Jean Dupont')
  assert.equal(trouvee.roleLabel, 'Gérant')
  assert.equal(provenanceDuContact(trouvee).fournisseur, 'smtp-spontao:valid:personne')
  assert.equal(verif.appels[0].adresses.length, 4)
  assert.equal(verif.appels[0].adresses.filter((a) => a.includes('dupont@') || a.includes('.dupont@')).length, 2, 'deux écritures du nom')
})

test('v2 : une adresse déduite n’est jamais gardée sur un doute, et rien n’est conclu sans vérificateur', async () => {
  const { base, etat } = fausseBase()
  const tout = fauxSmtp(toutes('valide', { catchAll: true }))
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2, smtp: tout.smtp })), null)
  assert.equal(etat.cache.get(SIREN).statut, 'introuvable', 'catch-all : conclu, cache négatif')
  assert.equal(etat.cache.get(SIREN).etape, 'deduction_smtp')
  assert.equal(etat.journal.at(-1).motif, 'catch_all')

  // Quota du jour du vérificateur épuisé (Retry-After en heures) : absent, rien de gardé ni de conclu.
  const { base: base2, etat: etat2 } = fausseBase()
  const quota = fauxSmtp(() => { throw occupe(7200) })
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2, smtp: quota.smtp })), null)
  pasDEchecAuCache(etat2, 'quota du vérificateur')
  assert.equal(quota.attentes.length, 0)
  assert.equal(etat2.journal.at(-1).motif, 'indisponible')

  // Chez un hébergeur partagé, ou sans courrier : aucune déduction.
  const { base: base3 } = fausseBase()
  const jamais = fauxSmtp(() => { throw new Error('non attendu') })
  await chercherAdresse(ENTREPRISE, depsV2(base3, { siteV2: fauxV2({ premier: { ...SANS_ADRESSE, hebergeur: true } }).siteV2, smtp: jamais.smtp }))
  await chercherAdresse({ ...ENTREPRISE, siren: '111111111' }, depsV2(base3, { siteV2: fauxV2({ premier: { ...SANS_ADRESSE, mx: { joignable: false } } }).siteV2, smtp: jamais.smtp }))
  assert.equal(jamais.appels.length, 0)
})

test('v2 : vérificateur occupé — son tour attendu, puis « verification_en_attente » sans rien garder', async () => {
  const { base, etat } = fausseBase()
  const patient = fauxSmtp((domaine, adresses, n) => {
    if (n === 1) throw occupe(30)
    return toutes('valide')(domaine, adresses)
  })
  assert.equal((await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2().siteV2, smtp: patient.smtp }))).nature, 'publiee_verifiee')
  assert.deepEqual(patient.attentes, [30_000])
  assert.equal(etat.cache.get(SIREN).nature, 'publiee_verifiee')

  const { base: base2, etat: etat2 } = fausseBase()
  const toujours = fauxSmtp(() => { throw occupe(30) })
  await assert.rejects(
    chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: fauxV2().siteV2, smtp: toujours.smtp })),
    (erreur) => erreur.message === 'verification_en_attente' && erreur.retryable === true && erreur.retryAfterS === 30,
  )
  assert.deepEqual(toujours.attentes, [30_000], 'une attente de 30 s, la suivante dépasserait 45 s')
  // Aucune adresse au cache, rien de débité : seulement le site prouvé, un
  // jour, pour que la reprise reparte de lui.
  const suspendu = etat2.cache.get(SIREN)
  assert.deepEqual([suspendu.statut, suspendu.email, suspendu.nature, suspendu.site, suspendu.etape, suspendu.controle_smtp_le],
    ['en_suspens', null, null, 'https://www.dupontetfils.fr', 'site', null])
  assert.equal(suspendu.expire_le, new Date(maintenant.getTime() + 86_400_000).toISOString())
  assert.equal(etat2.journal.at(-1).motif, 'en_attente')

  // Même règle pour la déduction.
  const { base: base3, etat: etat3 } = fausseBase()
  await assert.rejects(
    chercherAdresse(ENTREPRISE, depsV2(base3, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2, smtp: fauxSmtp(() => { throw occupe(60) }).smtp })),
    (erreur) => erreur.message === 'verification_en_attente' && erreur.retryAfterS === 60,
  )
  assert.deepEqual(etat3.journal.at(-1).etape, 'deduction_smtp')
  assert.equal(etat3.cache.get(SIREN).statut, 'en_suspens')
})

test('v2 : sans site prouvé, la recherche web donne des pistes que la v2 prouve', async () => {
  const { base, etat } = fausseBase()
  const essais = []
  base.peutEssayer = async () => { essais.push('peut') }
  base.noterEssai = async () => { essais.push('note') }
  const v2 = fauxV2({ premier: SANS_SITE, avecPistes: siteV2Prouve({ origineSite: 'recherche' }) })
  const requetes = []
  const rechercheWeb = async (requete, { surConsommation }) => {
    requetes.push(requete)
    surConsommation({ fournisseur: 'parallel', appels: 1, essais: 1 })
    return [{ url: 'https://www.dupontetfils.fr/' }]
  }
  const trouvee = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2, rechercheWeb }))
  assert.equal(trouvee.etape, 'recherche_web')
  assert.equal(trouvee.nature, 'publiee')
  assert.deepEqual(requetes, [{ nom: 'DUPONT ET FILS', ville: 'TOULON', codePostal: '83000', siren: SIREN }])
  assert.equal(v2.appels.length, 2)
  assert.deepEqual(v2.appels[1].deps.pistes, [{ url: 'https://www.dupontetfils.fr/' }])
  assert.equal(v2.appels[1].deps.pistesSeules, true)
  assert.equal(v2.appels[1].deps.fiche, FICHE, 'la fiche n’est pas relue')
  assert.deepEqual(essais, ['peut', 'note'], 'une recherche payante compte un essai')
  const ligne = etat.journal.find((l) => l.etape === 'recherche_web')
  assert.deepEqual([ligne.fournisseur, ligne.recherches_web, ligne.cout_usd, ligne.trouvee, ligne.motif], ['parallel', 1, 0.001, true, 'ok'])
  assert.equal(etat.journal[0].motif, 'site_non_prouve')
  assert.equal(etat.cache.get(SIREN).etape, 'recherche_web')
  assert.equal(provenanceDuContact(trouvee).fournisseur, 'site-officiel:publiee:recherche_web')
  sansAdresseDansLeJournal(etat)
})

test('v2 : si le site et la déduction échouent, la recherche élargie SMTP passe avant l’IA', async () => {
  const { base, etat } = fausseBase()
  const essais = []
  base.peutEssayer = async () => { essais.push('peut') }
  base.noterEssai = async () => { essais.push('note') }
  let ia = 0
  const trouvee = await chercherAdresse(ENTREPRISE, depsV2(base, {
    siteV2: fauxV2({ premier: SANS_SITE }).siteV2,
    rechercheElargie: async (_entreprise, options) => {
      assert.equal(options.siteDomaine, null)
      return {
        trouvee: {
          email: 'contact@dupontetfils.fr',
          provenance: 'annuaire_web',
          relation: 'meme',
          motif: 'valide_role',
          personName: null,
          roleLabel: null,
        },
        conclu: true,
        raison: null,
        enAttente: null,
        appels: 1,
        fournisseur: 'parallel',
      }
    },
    ia: [{ fournisseur: 'faux', cle: 'x', modele: 'inconnu', gratuit: true }],
    fetchImplementation: async () => { ia += 1; throw new Error('IA non attendue') },
  }))

  assert.equal(trouvee.email, 'contact@dupontetfils.fr')
  // Relevée sur le web, à son propre domaine, confirmée : jamais dite déduite.
  assert.equal(trouvee.nature, 'verifiee_web')
  assert.equal(trouvee.etape, 'recherche_web')
  assert.equal(trouvee.motif, 'valide_role')
  assert.deepEqual(provenanceDuContact(trouvee), { statut: 'verified', fournisseur: 'smtp-spontao:valid:role:web', verifieLe: trouvee.verifieLe })
  assert.equal(ia, 0)
  assert.deepEqual(essais, ['peut', 'note'])
  assert.equal(etat.journal.find((l) => l.motif === 'annuaire_web')?.cout_usd, 0.001)
  assert.equal(etat.cache.get(SIREN).nature, 'verifiee_web')
})

test('v2 : jamais le nom d’un entrepreneur individuel chez un moteur ; nature inconnue, rien n’est conclu', async () => {
  const { base, etat } = fausseBase()
  const jamais = async () => { throw new Error('le moteur ne doit pas être appelé') }
  const r = await chercherAdresse({ ...ENTREPRISE, natureJuridique: '1000' }, depsV2(base, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, rechercheWeb: jamais }))
  assert.equal(r, null)
  assert.equal(etat.journal.at(-1).motif, 'personne_physique')
  assert.equal(etat.cache.get(SIREN).statut, 'introuvable')
  assert.equal(etat.cache.get(SIREN).etape, 'recherche_web')
  assert.equal(etat.cache.get(SIREN).nature, null)

  // La fiche de l'API le dit aussi bien que l'entreprise.
  const { base: base2, etat: etat2 } = fausseBase()
  await chercherAdresse(ENTREPRISE, depsV2(base2, {
    siteV2: fauxV2({ premier: SANS_SITE }).siteV2,
    rechercheWeb: jamais,
    natureJuridique: async () => ({ natureJuridique: '1000', entrepreneurIndividuel: true }),
  }))
  assert.equal(etat2.journal.at(-1).motif, 'personne_physique')

  const { base: base3, etat: etat3 } = fausseBase()
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base3, {
    siteV2: fauxV2({ premier: SANS_SITE }).siteV2,
    rechercheWeb: jamais,
    natureJuridique: async () => null,
  })), null)
  assert.equal(etat3.journal.at(-1).motif, 'nature_inconnue')
  assert.equal(etat3.cache.has(SIREN), false)
})

test('v2 : moteur en panne passagère, à réessayer ; refus durable, rien de conclu ; plafond du jour respecté', async () => {
  const panne = (definitif) => async () => { throw Object.assign(new Error('recherche_web_indisponible'), { retryable: true, definitif }) }
  const { base, etat } = fausseBase()
  await assert.rejects(
    chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, rechercheWeb: panne(false) })),
    (erreur) => erreur.message === 'recherche_indisponible' && erreur.retryable === true,
  )
  assert.equal(etat.cache.has(SIREN), false)
  assert.equal(etat.journal.at(-1).motif, 'indisponible')

  const { base: base2, etat: etat2 } = fausseBase()
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, rechercheWeb: panne(true) })), null)
  assert.equal(etat2.cache.has(SIREN), false)

  const { base: base3, etat: etat3 } = fausseBase()
  etat3.depense = 1
  await assert.rejects(
    chercherAdresse(ENTREPRISE, depsV2(base3, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, rechercheWeb: panne(false), plafondUsdJour: 1 })),
    (erreur) => erreur.message === 'budget_du_jour_atteint',
  )
  assert.equal(etat3.cache.has(SIREN), false)
})

test('v2 : cache négatif d’une version plus faible ou sans recherche web ignoré ; l’IA n’est appelée que fournie', async () => {
  const { base, etat } = fausseBase({
    [SIREN]: { statut: 'introuvable', email: null, etape: 'ia_payante', expire_le: '2026-10-10T00:00:00Z' },
  })
  const v2 = fauxV2({ premier: SANS_SITE })
  let appelsWeb = 0
  const rechercheWeb = async () => { appelsWeb += 1; return [] }
  // Ancienne ligne v1 : ignorée, la v2 cherche ; aucune IA fournie, aucune appelée.
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2, rechercheWeb })), null)
  assert.equal(v2.appels.length, 1)
  assert.equal(appelsWeb, 1)
  assert.equal(etat.journal.at(-1).motif, 'vide')
  const negative = etat.cache.get(SIREN)
  assert.deepEqual([negative.statut, negative.version_site, negative.etape], ['introuvable', 2, 'recherche_web'])
  assert.equal(negative.expire_le, '2026-10-23T22:00:00.000Z')

  // La ligne v2 conclue après recherche web est respectée.
  await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2, rechercheWeb }))
  assert.equal(v2.appels.length, 1)
  assert.equal(etat.journal.at(-1).etape, 'cache_negatif')

  // Conclue sans recherche web : ignorée dès qu'un moteur est configuré.
  etat.cache.set(SIREN, { ...negative, etape: 'site' })
  await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2 }))
  assert.equal(v2.appels.length, 1, 'sans moteur, la ligne vaut toujours')
  await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2, rechercheWeb }))
  assert.equal(v2.appels.length, 2)

  // Délai de lecture dépassé : rien n'est conclu.
  const { base: base2, etat: etat2 } = fausseBase()
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: fauxV2({ premier: { ...SANS_SITE, cause: 'echeance' } }).siteV2 })), null)
  assert.equal(etat2.cache.has(SIREN), false)
  sansAdresseDansLeJournal(etat)
})

test('v2 : portail sans adresse montré à part, sans déduction', async () => {
  const { base, etat } = fausseBase()
  const jamais = fauxSmtp(() => { throw new Error('non attendu') })
  const r = await chercherAdresse(ENTREPRISE, depsV2(base, {
    siteV2: fauxV2({ premier: siteV2Prouve({ email: null, nature: null, observees: [], portail: 'https://dupont.softy.pro/offres', cause: 'portail' }) }).siteV2,
    smtp: jamais.smtp,
  }))
  assert.deepEqual(r, { portail: 'https://dupont.softy.pro/offres' })
  assert.equal(jamais.appels.length, 0)
  assert.equal(etat.cache.get(SIREN).portail_url, 'https://dupont.softy.pro/offres')
  assert.equal(etat.cache.get(SIREN).preuve_site, 'siren')
})

test('v1 inchangée sans vérificateur ; avec lui, son adresse publiée passe aussi au SMTP', async () => {
  const { base, etat } = fausseBase()
  const { fetchImplementation } = web({ 'https://www.arvandthilor.fr/': 'RCS 999000003 — recrutement@arvandthilor.fr' })
  const verif = fauxSmtp(toutes('valide'))
  const trouvee = await chercherAdresse({ nom: 'ARVAND THILOR', siren: SIREN }, { base, resoudreMx: mxPartout, fetchImplementation, maintenant, smtp: verif.smtp })
  assert.equal(trouvee.nature, 'publiee_verifiee')
  assert.deepEqual(verif.appels, [{ domaine: 'arvandthilor.fr', adresses: ['recrutement@arvandthilor.fr'] }])
  assert.equal(etat.cache.get(SIREN).version_site, 1)

  const { base: base2, etat: etat2 } = fausseBase()
  const refus = fauxSmtp(toutes('invalide'))
  assert.equal(await chercherAdresse({ nom: 'ARVAND THILOR', siren: SIREN }, { base: base2, resoudreMx: mxPartout, fetchImplementation, maintenant, smtp: refus.smtp }), null)
  assert.equal(etat2.cache.has(SIREN), false, 'v1 sans IA : rien au cache négatif, comme avant')
})

// ——— Défauts relevés le 01/10 : chaque adresse payée passe par le vérificateur ———

const LIGNE_PUBLIEE_ANCIENNE = Object.freeze({
  siren: SIREN, statut: 'trouvee', email: 'rh@dupontetfils.fr', source_url: 'https://www.dupontetfils.fr/rh',
  site: 'dupontetfils.fr', etape: 'site', nature: null, version_site: 1, controle_smtp_le: null,
  expire_le: '2026-12-01T00:00:00Z',
})

test('cache : une adresse publiée jamais jugée passe au vérificateur avant d’être rendue', async () => {
  // Sans vérificateur : rendue telle quelle, sans session.
  const { base: base0 } = fausseBase({ [SIREN]: LIGNE_PUBLIEE_ANCIENNE })
  const sans = await chercherAdresse(ENTREPRISE, depsV2(base0, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2 }))
  assert.equal(sans.etape, 'cache')
  assert.equal(provenanceDuContact(sans).statut, 'published')

  // Confirmée : vérifiée, notée au cache, plus jamais revérifiée avant 30 jours.
  const { base, etat } = fausseBase({ [SIREN]: LIGNE_PUBLIEE_ANCIENNE })
  const oui = fauxSmtp(toutes('valide'))
  const confirmee = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, smtp: oui.smtp }))
  assert.deepEqual(oui.appels, [{ domaine: 'dupontetfils.fr', adresses: ['rh@dupontetfils.fr'] }])
  assert.equal(confirmee.etape, 'cache')
  assert.deepEqual(provenanceDuContact(confirmee), { statut: 'verified', fournisseur: 'site-officiel:publiee_verifiee:site', verifieLe: maintenant.toISOString() })
  const reecrite = etat.cache.get(SIREN)
  assert.deepEqual([reecrite.nature, reecrite.version_site, reecrite.etape, reecrite.controle_smtp_le],
    ['publiee_verifiee', 1, 'site', maintenant.toISOString()])
  assert.equal(reecrite.expire_le, new Date(maintenant.getTime() + JOURS_CACHE_VERIFIEE * 86_400_000).toISOString())
  await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, smtp: oui.smtp }))
  assert.equal(oui.appels.length, 1, 'une ligne jugée ne repasse pas')

  // Déclarée inexistante : jamais rendue ni payée ; la recherche repart.
  const { base: base2, etat: etat2 } = fausseBase({ [SIREN]: LIGNE_PUBLIEE_ANCIENNE })
  const non = fauxSmtp(toutes('invalide'))
  const v2 = fauxV2({ premier: SANS_SITE })
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: v2.siteV2, smtp: non.smtp })), null)
  assert.equal(v2.appels.length, 1)
  assert.deepEqual(etat2.journal.slice(0, 2).map((l) => [l.etape, l.motif]), [['smtp', 'invalide'], ['cache', 'refusee_smtp']])
  assert.equal(etat2.cache.get(SIREN).statut, 'introuvable')
  sansAdresseDansLeJournal(etat2)

  // Vérificateur en panne : rendue publiée (décision du 01/10), ligne intacte.
  const { base: base3, etat: etat3 } = fausseBase({ [SIREN]: LIGNE_PUBLIEE_ANCIENNE })
  const panne = fauxSmtp(() => { throw Object.assign(new Error('smtp_indisponible'), { retryable: true, status: 503 }) })
  const gardee = await chercherAdresse(ENTREPRISE, depsV2(base3, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, smtp: panne.smtp }))
  assert.equal(provenanceDuContact(gardee).statut, 'published')
  assert.equal(etat3.cache.get(SIREN), LIGNE_PUBLIEE_ANCIENNE)

  // Vérificateur occupé : attente, rien de rendu donc rien de payé.
  const { base: base4 } = fausseBase({ [SIREN]: LIGNE_PUBLIEE_ANCIENNE })
  await assert.rejects(
    chercherAdresse(ENTREPRISE, depsV2(base4, { siteV2: fauxV2().siteV2, smtp: fauxSmtp(() => { throw occupe(60) }).smtp })),
    (erreur) => erreur.message === 'verification_en_attente',
  )
})

test('déduction : un serveur muet ou sans test de catch-all ne conclut rien ; un refus net conclut', async () => {
  for (const autres of [{ joignable: false, catchAll: null }, { catchAll: null }]) {
    const { base, etat } = fausseBase()
    const motifs = []
    const muet = fauxSmtp(toutes('inconnu', autres))
    const r = await chercherAdresse(ENTREPRISE, depsV2(base, {
      siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2,
      smtp: muet.smtp,
      surNonConclu: (motif) => motifs.push(motif),
    }))
    assert.equal(r, null)
    pasDEchecAuCache(etat, 'aucun cache négatif sur un silence')
    assert.deepEqual(motifs, ['serveur_muet'])
    assert.equal(etat.journal.at(-1).motif, 'non_concluant')
  }

  // Le serveur a répondu (pas de catch-all) et n'a accepté aucune boîte : conclu.
  const { base, etat } = fausseBase()
  const motifs = []
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base, {
    siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2,
    smtp: fauxSmtp(toutes('invalide')).smtp,
    surNonConclu: (motif) => motifs.push(motif),
  })), null)
  assert.equal(etat.cache.get(SIREN).statut, 'introuvable')
  assert.equal(etat.journal.at(-1).motif, 'aucune_valide')
  assert.deepEqual(motifs, [])
})

test('v2 sans vérificateur : un site prouvé sans adresse n’est pas « sans adresse » pour un mois', async () => {
  const { base, etat } = fausseBase()
  const motifs = []
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base, {
    siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2,
    surNonConclu: (motif) => motifs.push(motif),
  })), null)
  pasDEchecAuCache(etat, 'sans vérificateur')
  assert.deepEqual(motifs, ['verificateur_absent'])

  // Le vérificateur arrive : la déduction a sa chance, sans cache à périmer.
  const verif = fauxSmtp((domaine, adresses) => reponseSmtp(domaine, Object.fromEntries(adresses.map((a) => [a, a.startsWith('recrutement@') ? 'valide' : 'invalide']))))
  const trouvee = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2, smtp: verif.smtp }))
  assert.equal(trouvee.email, 'recrutement@dupontetfils.fr')
  assert.equal(trouvee.nature, 'verifiee_smtp')

  // Sans serveur de courrier, rien à déduire : c'est une conclusion.
  const { base: base2, etat: etat2 } = fausseBase()
  await chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: fauxV2({ premier: { ...SANS_ADRESSE, mx: { joignable: false } } }).siteV2 }))
  assert.equal(etat2.cache.get(SIREN).statut, 'introuvable')
})

test('adresse du groupe : vérifiée sur son domaine ; refusée, elle n’est ni gardée ni payée', async () => {
  const groupe = siteV2Prouve({
    email: 'rh@groupe-dupont.com', sourceUrl: 'https://www.dupontetfils.fr/contact', nature: 'publiee_groupe', horsDomaine: true,
    observees: [{ email: 'rh@groupe-dupont.com', horsDomaine: true, webmail: false, contexte: 'contact', source: 'texte', url: 'https://www.dupontetfils.fr/contact' }],
  })
  // Refusée : écartée, puis les boîtes de fonction du site prouvé.
  const { base, etat } = fausseBase()
  const verif = fauxSmtp((domaine, adresses) => (domaine === 'groupe-dupont.com'
    ? toutes('invalide')(domaine, adresses)
    : reponseSmtp(domaine, Object.fromEntries(adresses.map((a) => [a, a.startsWith('rh@') ? 'valide' : 'invalide'])))))
  const r = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2({ premier: groupe }).siteV2, smtp: verif.smtp }))
  assert.deepEqual(verif.appels[0], { domaine: 'groupe-dupont.com', adresses: ['rh@groupe-dupont.com'] })
  assert.equal(r.email, 'rh@dupontetfils.fr')
  assert.equal(r.nature, 'verifiee_smtp')
  assert.ok(!JSON.stringify([...etat.cache.values()]).includes('groupe-dupont'))

  // Confirmée : elle garde sa nature et reste publiée (l'adresse du groupe
  // n'est pas celle de l'entreprise), avis daté, 30 jours.
  const { base: base2, etat: etat2 } = fausseBase()
  const oui = fauxSmtp(toutes('valide'))
  const r2 = await chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: fauxV2({ premier: groupe }).siteV2, smtp: oui.smtp }))
  assert.deepEqual(provenanceDuContact(r2), { statut: 'published', fournisseur: 'site-officiel:publiee_groupe:site', verifieLe: null })
  assert.equal(etat2.cache.get(SIREN).controle_smtp_le, maintenant.toISOString())
  assert.equal(etat2.cache.get(SIREN).expire_le, new Date(maintenant.getTime() + JOURS_CACHE_VERIFIEE * 86_400_000).toISOString())
})

test('premier passage coupé, recherche payée qui conclut : cache négatif d’une semaine, jamais repayée avant', async () => {
  const coupe = { ...SANS_SITE, cause: 'echeance' }
  const { base, etat } = fausseBase()
  const essais = []
  base.peutEssayer = async () => { essais.push('peut') }
  base.noterEssai = async () => { essais.push('note') }
  let appelsMoteur = 0
  const rechercheWeb = async (_requete, { surConsommation }) => {
    appelsMoteur += 1
    surConsommation({ fournisseur: 'staan', appels: 3 })
    return [{ url: 'https://www.homonyme.fr/' }]
  }
  const v2 = fauxV2({ premier: coupe, avecPistes: SANS_SITE })
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2, rechercheWeb })), null)
  const negative = etat.cache.get(SIREN)
  assert.deepEqual([negative.statut, negative.etape, negative.version_site], ['introuvable', 'recherche_web', 2])
  assert.equal(negative.expire_le, new Date(maintenant.getTime() + JOURS_CACHE_NEGATIF_RECHERCHE * 86_400_000).toISOString())
  for (let jour = 1; jour <= 3; jour += 1) {
    const plusTard = new Date(maintenant.getTime() + jour * 86_400_000)
    assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2, rechercheWeb, maintenant: plusTard })), null)
  }
  assert.equal(appelsMoteur, 1, 'payée une fois')
  assert.deepEqual(essais, ['peut', 'note'], 'un seul essai compté')

  // Moteur sans résultat : même conclusion.
  const { base: base2, etat: etat2 } = fausseBase()
  await chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: fauxV2({ premier: coupe }).siteV2, rechercheWeb: async () => [] }))
  assert.equal(etat2.cache.get(SIREN).etape, 'recherche_web')

  // Sans moteur, ou second passage coupé lui aussi : rien de conclu.
  const { base: base3, etat: etat3 } = fausseBase()
  const motifs = []
  await chercherAdresse(ENTREPRISE, depsV2(base3, { siteV2: fauxV2({ premier: coupe }).siteV2, surNonConclu: (m) => motifs.push(m) }))
  await chercherAdresse(ENTREPRISE, depsV2(base3, {
    siteV2: fauxV2({ premier: coupe, avecPistes: coupe }).siteV2, rechercheWeb, surNonConclu: (m) => motifs.push(m),
  }))
  assert.equal(etat3.cache.has(SIREN), false)
  assert.deepEqual(motifs, ['lecture_coupee', 'lecture_coupee'])
})

test('reprise après une attente du vérificateur : ni recherche web repayée, ni essai recompté', async () => {
  const { base, etat } = fausseBase()
  const essais = []
  base.peutEssayer = async () => { essais.push('peut') }
  base.noterEssai = async () => { essais.push('note') }
  let appelsMoteur = 0
  const rechercheWeb = async (_requete, { surConsommation }) => {
    appelsMoteur += 1
    surConsommation({ fournisseur: 'parallel', appels: 1 })
    return [{ url: 'https://www.dupontetfils.fr/' }]
  }
  const v2 = fauxV2({ premier: SANS_SITE, avecPistes: siteV2Prouve({ origineSite: 'recherche' }) })
  let ouvert = false
  const verif = fauxSmtp((domaine, adresses) => {
    if (!ouvert) throw occupe(60)
    return toutes('valide')(domaine, adresses)
  })
  const deps = () => depsV2(base, { siteV2: v2.siteV2, rechercheWeb, smtp: verif.smtp })
  for (let reprise = 0; reprise < 3; reprise += 1) {
    await assert.rejects(chercherAdresse(ENTREPRISE, deps()), (erreur) => erreur.message === 'verification_en_attente')
  }
  assert.equal(appelsMoteur, 1, 'la recherche web n’est payée qu’une fois')
  assert.deepEqual(essais, ['peut', 'note'], 'un seul essai de la personne')
  assert.deepEqual([etat.cache.get(SIREN).statut, etat.cache.get(SIREN).etape], ['en_suspens', 'recherche_web'])
  // Les reprises relisent le site par sa seule piste, sans premier passage.
  assert.deepEqual(v2.appels.slice(2).map((a) => [a.deps.pistes, a.deps.pistesSeules]),
    [[[{ url: 'https://www.dupontetfils.fr' }], true], [[{ url: 'https://www.dupontetfils.fr' }], true]])

  ouvert = true
  const trouvee = await chercherAdresse(ENTREPRISE, deps())
  assert.equal(trouvee.etape, 'recherche_web')
  assert.equal(trouvee.nature, 'publiee_verifiee')
  assert.equal(appelsMoteur, 1)
  assert.deepEqual(essais, ['peut', 'note'])
  assert.equal(etat.cache.get(SIREN).statut, 'trouvee')
  sansAdresseDansLeJournal(etat)
})

test('reprise : les adresses publiées déjà refusées ne repassent pas, une seule session pour la déduction', async () => {
  const { base, etat } = fausseBase()
  let session = 0
  let ouvert = false
  const verif = fauxSmtp((domaine, adresses) => {
    session += 1
    if (session === 1) return toutes('invalide')(domaine, adresses)
    if (!ouvert) throw occupe(60)
    return reponseSmtp(domaine, Object.fromEntries(adresses.map((a) => [a, a.startsWith('rh@') ? 'valide' : 'invalide'])))
  })
  // La reprise relit le site par sa piste, comme le ferait la v2 réelle.
  const v2 = fauxV2({ avecPistes: siteV2Prouve() })
  await assert.rejects(chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2, smtp: verif.smtp })),
    (erreur) => erreur.message === 'verification_en_attente')
  assert.equal(etat.cache.get(SIREN).controle_smtp_le, maintenant.toISOString(), 'refus noté avec le site suspendu')
  ouvert = true
  const avant = verif.appels.length
  const r = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2, smtp: verif.smtp }))
  assert.equal(r.nature, 'verifiee_smtp')
  assert.equal(verif.appels.length - avant, 1, 'une seule session à la reprise')
  assert.ok(!verif.appels.at(-1).adresses.includes('contact@dupontetfils.fr'))
  assert.deepEqual(v2.appels.at(-1).deps.pistes, [{ url: 'https://www.dupontetfils.fr' }])

  // Piste qui ne se prouve plus, mais premier passage qui retrouve le même
  // site : le refus noté vaut toujours.
  const { base: base2 } = fausseBase()
  ouvert = false
  session = 0
  await assert.rejects(chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: fauxV2().siteV2, smtp: verif.smtp })),
    (erreur) => erreur.message === 'verification_en_attente')
  ouvert = true
  const avant2 = verif.appels.length
  assert.equal((await chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: fauxV2().siteV2, smtp: verif.smtp }))).nature, 'verifiee_smtp')
  assert.equal(verif.appels.length - avant2, 1)
})

test('domaines exclus : ni lus, ni soumis au vérificateur, ni déduits', async () => {
  assert.deepEqual(domainesExclusDepuis(' Exemple.FR, https://www.autre.fr/page ; *.tiers.com, pas un domaine, .fr'),
    ['exemple.fr', 'autre.fr', 'tiers.com'])

  // v2 : la liste part au lecteur ; un site prouvé exclu n'est ni déduit, ni
  // soumis au vérificateur, et c'est une conclusion.
  const { base, etat } = fausseBase()
  const v2 = fauxV2({ premier: SANS_ADRESSE })
  const jamais = fauxSmtp(() => { throw new Error('un domaine exclu ne doit pas être interrogé') })
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2, smtp: jamais.smtp, domainesExclus: ['dupontetfils.fr'] })), null)
  assert.deepEqual(v2.appels[0].deps.domainesExclus, ['dupontetfils.fr'])
  assert.equal(jamais.appels.length, 0)
  assert.equal(etat.journal.at(-1).motif, 'domaine_exclu')
  assert.equal(etat.cache.get(SIREN).statut, 'introuvable')

  // Une adresse publiée sur un domaine exclu n'est pas soumise au vérificateur.
  const { base: base2 } = fausseBase()
  const publiee = await chercherAdresse(ENTREPRISE, depsV2(base2, {
    siteV2: fauxV2().siteV2, smtp: jamais.smtp, domainesExclus: ['dupontetfils.fr'],
  }))
  assert.equal(publiee.nature, 'publiee')
  assert.equal(jamais.appels.length, 0)

  // Une adresse déduite déjà au cache n'est plus proposée.
  const { base: base3 } = fausseBase({
    [SIREN]: { statut: 'trouvee', email: 'rh@dupontetfils.fr', etape: 'deduction_smtp', nature: 'verifiee_smtp', verifie_le: maintenant.toISOString(), controle_smtp_le: maintenant.toISOString(), expire_le: '2026-12-01T00:00:00Z' },
  })
  const r = await chercherAdresse(ENTREPRISE, depsV2(base3, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, domainesExclus: ['dupontetfils.fr'] }))
  assert.equal(r, null)

  // v1 : aucune requête vers le domaine exclu, quel que soit le lecteur.
  const { base: base4 } = fausseBase()
  const { fetchImplementation, appels } = web({ 'https://www.arvandthilor.fr/': 'RCS 999000003 — recrutement@arvandthilor.fr' })
  assert.equal(await chercherAdresse({ nom: 'ARVAND THILOR', siren: SIREN }, {
    base: base4, resoudreMx: mxPartout, fetchImplementation, maintenant, domainesExclus: ['arvandthilor.fr'],
  }), null)
  assert.ok(!appels.some((a) => a.includes('arvandthilor.fr')), 'aucune page du domaine exclu')
})

test('déduction : jamais sur un domaine de messagerie grand public, même prouvé (free.fr, orange.fr)', async () => {
  for (const domaine of ['free.fr', 'www.orange.fr', 'pro.wanadoo.fr']) {
    const { base, etat } = fausseBase()
    const verif = fauxSmtp(toutes('valide'))
    const surFai = siteV2Prouve({ site: `https://${domaine}`, domaine, email: null, sourceUrl: null, nature: null, observees: [], cause: 'aucune_adresse' })
    const trouvee = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2({ premier: surFai }).siteV2, smtp: verif.smtp }))
    assert.equal(trouvee, null, `${domaine} : aucune adresse devinée`)
    assert.equal(verif.appels.length, 0, `${domaine} : le vérificateur n’est même pas sollicité`)
    assert.ok(!etat.journal.some((l) => l.etape === 'deduction_smtp'), `${domaine} : aucune déduction tentée`)
  }
})

test('preuve par l’adresse postale : notée telle quelle au cache, pour une adresse comme pour un portail', async () => {
  // La plus risquée des preuves faibles : ses lignes doivent pouvoir être
  // retrouvées, puis purgées, si un faux positif apparaît.
  const preuve = { type: 'adresse_postale', detail: { url: 'https://www.dupontetfils.fr/contact' } }
  const { base, etat } = fausseBase()
  const trouvee = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2({ premier: siteV2Prouve({ preuve }) }).siteV2 }))
  assert.equal(trouvee.email, 'contact@dupontetfils.fr')
  assert.equal(trouvee.preuveSite, 'adresse_postale')
  assert.equal(etat.cache.get(SIREN).preuve_site, 'adresse_postale')
  assert.equal(etat.cache.get(SIREN).statut, 'trouvee')
  // Relue au cache, elle garde sa preuve.
  assert.equal((await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2().siteV2 }))).preuveSite, 'adresse_postale')

  const { base: base2, etat: etat2 } = fausseBase()
  const portail = siteV2Prouve({ preuve, email: null, nature: null, observees: [], portail: 'https://dupont.softy.pro/offres', cause: 'portail' })
  assert.deepEqual(await chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: fauxV2({ premier: portail }).siteV2 })), { portail: 'https://dupont.softy.pro/offres' })
  assert.equal(etat2.cache.get(SIREN).preuve_site, 'adresse_postale')
})

// ——— Mode préparation (décision du 02/10) ———
// Les adresses sont cherchées en arrière-plan avant le tri : ni essai de la
// personne, ni session SMTP pour une adresse publiée (elle passera au
// vérificateur au clic « Garder », avant le débit), une déduction toujours
// confirmée, le cache commun écrit comme d'habitude, et un résultat qui ne
// dit jamais l'adresse.

const prep = (base, surcharge = {}) => depsV2(base, { preparation: true, ...surcharge })
const CHAMPS_PREPARATION = ['motif', 'nature', 'portail', 'prete', 'raison', 'reessayerDansS']
const PRETE = (nature) => ({ prete: true, nature, portail: null, motif: null, raison: null, reessayerDansS: null })
const PAS_PRETE = (champs) => ({ prete: false, nature: null, portail: null, motif: null, raison: null, reessayerDansS: null, ...champs })
const dansJours = (jours) => new Date(maintenant.getTime() + jours * 86_400_000).toISOString()
const sansAdresseDansLeResultat = (r) => assert.ok(!JSON.stringify(r).includes('@'), 'jamais d’adresse dans le résultat d’une préparation')

// peutEssayer/noterEssai qui refusent : la préparation ne doit jamais les appeler.
function essaisInterdits(base) {
  const appels = []
  base.peutEssayer = async () => { appels.push('peut'); throw new Error('essais_epuises') }
  base.noterEssai = async () => { appels.push('note'); throw new Error('essais_epuises') }
  return appels
}

test('préparation : adresse publiée mise au cache sans vérificateur ni essai, puis contrôlée à la lecture qui la fait payer', async () => {
  const { base, etat } = fausseBase()
  const essais = essaisInterdits(base)
  const jamais = fauxSmtp(() => { throw new Error('aucune session SMTP pour une adresse publiée en préparation') })
  let appelsMoteur = 0
  const rechercheWeb = async (_requete, { surConsommation }) => {
    appelsMoteur += 1
    surConsommation({ fournisseur: 'parallel', appels: 1 })
    return [{ url: 'https://www.dupontetfils.fr/' }]
  }
  const v2 = fauxV2({ premier: SANS_SITE, avecPistes: siteV2Prouve({ origineSite: 'recherche' }) })
  const r = await chercherAdresse(ENTREPRISE, prep(base, { siteV2: v2.siteV2, rechercheWeb, smtp: jamais.smtp }))
  assert.deepEqual(r, PRETE('publiee'))
  assert.deepEqual(Object.keys(r).sort(), CHAMPS_PREPARATION, 'ni adresse, ni page source, ni nom de personne')
  assert.equal(jamais.appels.length, 0)
  assert.equal(appelsMoteur, 1, 'la recherche web a eu lieu…')
  assert.deepEqual(essais, [], '… sans essai demandé ni compté')
  // Le cache commun, comme d'habitude, mais jamais jugé : 90 jours, il sera
  // contrôlé à la lecture qui le fera payer.
  const ligne = etat.cache.get(SIREN)
  assert.deepEqual([ligne.statut, ligne.email, ligne.nature, ligne.etape, ligne.version_site, ligne.controle_smtp_le, ligne.verifie_le],
    ['trouvee', 'contact@dupontetfils.fr', 'publiee', 'recherche_web', 2, null, null])
  assert.equal(ligne.expire_le, dansJours(JOURS_CACHE))
  assert.equal(etat.journal.find((l) => l.etape === 'recherche_web').cout_usd, 0.001, 'coût journalisé comme d’habitude')
  sansAdresseDansLeResultat(r)
  sansAdresseDansLeJournal(etat)

  // Une autre préparation la lit au cache, toujours sans session ni moteur.
  assert.deepEqual(await chercherAdresse(ENTREPRISE, prep(base, { siteV2: v2.siteV2, rechercheWeb, smtp: jamais.smtp })), PRETE('publiee'))
  assert.equal(jamais.appels.length, 0)
  assert.equal(appelsMoteur, 1)

  // Lecture ordinaire (le clic « Garder ») : soumise au vérificateur avant
  // d'être rendue, donc avant d'être payée.
  const copie = { ...ligne }
  const oui = fauxSmtp(toutes('valide'))
  const confirmee = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2, smtp: oui.smtp }))
  assert.deepEqual(oui.appels, [{ domaine: 'dupontetfils.fr', adresses: ['contact@dupontetfils.fr'] }])
  assert.equal(confirmee.etape, 'cache')
  assert.deepEqual(provenanceDuContact(confirmee),
    { statut: 'verified', fournisseur: 'site-officiel:publiee_verifiee:recherche_web', verifieLe: maintenant.toISOString() })

  // Déclarée inexistante à cette lecture : jamais rendue, donc jamais payée.
  const { base: base2, etat: etat2 } = fausseBase({ [SIREN]: copie })
  const non = fauxSmtp(toutes('invalide'))
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, smtp: non.smtp })), null)
  assert.deepEqual(non.appels[0], { domaine: 'dupontetfils.fr', adresses: ['contact@dupontetfils.fr'] })
  assert.deepEqual(etat2.journal.slice(0, 2).map((l) => [l.etape, l.motif]), [['smtp', 'invalide'], ['cache', 'refusee_smtp']])
})

test('préparation : une adresse publiée jamais jugée, lue au cache, est prête sans session ni réécriture', async () => {
  const { base, etat } = fausseBase({ [SIREN]: LIGNE_PUBLIEE_ANCIENNE })
  const jamais = fauxSmtp(() => { throw new Error('non attendu') })
  assert.deepEqual(await chercherAdresse(ENTREPRISE, prep(base, { siteV2: fauxV2().siteV2, smtp: jamais.smtp })), PRETE('publiee'))
  assert.equal(jamais.appels.length, 0)
  assert.equal(etat.cache.get(SIREN), LIGNE_PUBLIEE_ANCIENNE)
})

test('préparation v1 : l’adresse du site n’est pas soumise ; un « rien » est conclu, comme au clic', async () => {
  const { base, etat } = fausseBase()
  const { fetchImplementation } = web({ 'https://www.arvandthilor.fr/': 'RCS 999000003 — recrutement@arvandthilor.fr' })
  const jamais = fauxSmtp(() => { throw new Error('non attendu') })
  const r = await chercherAdresse({ nom: 'ARVAND THILOR', siren: SIREN }, {
    base, resoudreMx: mxPartout, fetchImplementation, maintenant, smtp: jamais.smtp, preparation: true,
  })
  assert.deepEqual(r, PRETE('publiee'))
  assert.equal(jamais.appels.length, 0)
  assert.deepEqual([etat.cache.get(SIREN).version_site, etat.cache.get(SIREN).controle_smtp_le], [1, null])

  const { base: base2 } = fausseBase()
  const vide = web({})
  assert.deepEqual(await chercherAdresse({ nom: 'INCONNUE', siren: '111111111' }, {
    base: base2, resoudreMx: mxPartout, fetchImplementation: vide.fetchImplementation, maintenant, preparation: true,
  }), PAS_PRETE({ motif: 'sans_adresse' }))
})

test('préparation : une adresse déduite n’est gardée que confirmée par le serveur ; sans vérificateur, rien n’est conclu', async () => {
  // Confirmée : prête, « verifiee_smtp », 30 jours, une seule session.
  const { base, etat } = fausseBase()
  const verif = fauxSmtp((domaine, adresses) => reponseSmtp(domaine, Object.fromEntries(adresses.map((a) => [a, a.startsWith('rh@') ? 'valide' : 'invalide']))))
  const r = await chercherAdresse(ENTREPRISE, prep(base, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2, smtp: verif.smtp }))
  assert.deepEqual(r, PRETE('verifiee_smtp'))
  assert.equal(verif.appels.length, 1)
  assert.deepEqual([etat.cache.get(SIREN).nature, etat.cache.get(SIREN).etape], ['verifiee_smtp', 'deduction_smtp'])
  assert.equal(etat.cache.get(SIREN).expire_le, dansJours(JOURS_CACHE_VERIFIEE))
  sansAdresseDansLeResultat(r)
  sansAdresseDansLeJournal(etat)

  // Serveur qui accepte tout : rien de gardé, c'est une conclusion.
  const { base: base2, etat: etat2 } = fausseBase()
  const toutAccepte = fauxSmtp(toutes('valide', { catchAll: true }))
  assert.deepEqual(await chercherAdresse(ENTREPRISE, prep(base2, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2, smtp: toutAccepte.smtp })),
    PAS_PRETE({ motif: 'sans_adresse' }))
  assert.equal(etat2.cache.get(SIREN).statut, 'introuvable')

  // Serveur muet : rien de conclu, reprise dans 30 min ; l'observateur de l'appelant est prévenu.
  const { base: base3, etat: etat3 } = fausseBase()
  const motifs = []
  const muet = fauxSmtp(toutes('inconnu', { joignable: false, catchAll: null }))
  assert.deepEqual(await chercherAdresse(ENTREPRISE, prep(base3, {
    siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2,
    smtp: muet.smtp,
    surNonConclu: (motif) => motifs.push(motif),
  })), PAS_PRETE({ motif: 'recherche_non_conclue', raison: 'serveur_muet', reessayerDansS: 1800 }))
  pasDEchecAuCache(etat3, 'serveur muet : rien de conclu')
  assert.deepEqual(motifs, ['serveur_muet'])

  // Sans vérificateur : rien de gardé ni de conclu, et rien à reprendre
  // pendant la préparation (reessayerDansS nul).
  const { base: base4, etat: etat4 } = fausseBase()
  assert.deepEqual(await chercherAdresse(ENTREPRISE, prep(base4, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2 })),
    PAS_PRETE({ motif: 'recherche_non_conclue', raison: 'verificateur_absent' }))
  pasDEchecAuCache(etat4, 'sans vérificateur : rien de conclu')

  // Vérificateur occupé : rendu au lieu d'être levé ; le site prouvé attend en suspens.
  const { base: base5, etat: etat5 } = fausseBase()
  const toujoursOccupe = fauxSmtp(() => { throw occupe(60) })
  assert.deepEqual(await chercherAdresse(ENTREPRISE, prep(base5, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2, smtp: toujoursOccupe.smtp })),
    PAS_PRETE({ motif: 'verification_en_attente', reessayerDansS: 60 }))
  assert.deepEqual([etat5.cache.get(SIREN).statut, etat5.cache.get(SIREN).email], ['en_suspens', null])
})

test('préparation : portail, cache négatif, budget du jour et moteur en panne rendus sans lever ; une panne de base remonte', async () => {
  const { base } = fausseBase()
  const portail = siteV2Prouve({ email: null, nature: null, observees: [], portail: 'https://dupont.softy.pro/offres', cause: 'portail' })
  const attendu = PAS_PRETE({ portail: 'https://dupont.softy.pro/offres', motif: 'portail' })
  assert.deepEqual(await chercherAdresse(ENTREPRISE, prep(base, { siteV2: fauxV2({ premier: portail }).siteV2 })), attendu)
  assert.deepEqual(await chercherAdresse(ENTREPRISE, prep(base, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2 })), attendu, 'relu au cache')

  const { base: base2 } = fausseBase({
    [SIREN]: { statut: 'introuvable', email: null, etape: 'recherche_web', version_site: 2, expire_le: '2026-10-10T00:00:00Z' },
  })
  assert.deepEqual(await chercherAdresse(ENTREPRISE, prep(base2, { siteV2: fauxV2().siteV2 })), PAS_PRETE({ motif: 'sans_adresse' }))

  // Budget du jour atteint à 22 h UTC : reprise après minuit UTC, cinq minutes
  // de marge, puis une part fixe d'une heure tirée du SIREN : les entreprises
  // arrêtées par le même budget ne repartent pas toutes à la même seconde.
  const { base: base3, etat: etat3 } = fausseBase()
  etat3.depense = 1
  const essais = essaisInterdits(base3)
  const moteurInterdit = async () => { throw new Error('non attendu') }
  const budget = await chercherAdresse(ENTREPRISE, prep(base3, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, rechercheWeb: moteurInterdit, plafondUsdJour: 1 }))
  assert.deepEqual({ ...budget, reessayerDansS: null }, PAS_PRETE({ motif: 'budget_du_jour_atteint' }))
  assert.ok(budget.reessayerDansS >= 2 * 3600 + 300 && budget.reessayerDansS < 2 * 3600 + 300 + 3600, `reprise dans ${budget.reessayerDansS} s`)
  const autreSiren = await chercherAdresse({ ...ENTREPRISE, siren: '552100554' }, prep(base3, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, rechercheWeb: moteurInterdit, plafondUsdJour: 1 }))
  assert.notEqual(autreSiren.reessayerDansS, budget.reessayerDansS, 'deux entreprises, deux réveils')
  assert.equal(etat3.cache.has(SIREN), false)
  assert.deepEqual(essais, [])

  // Moteur en panne passagère : dix minutes ; refus durable : rien à reprendre pendant la préparation.
  const panne = (definitif) => async () => { throw Object.assign(new Error('recherche_web_indisponible'), { retryable: true, definitif }) }
  const { base: base4, etat: etat4 } = fausseBase()
  assert.deepEqual(await chercherAdresse(ENTREPRISE, prep(base4, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, rechercheWeb: panne(false) })),
    PAS_PRETE({ motif: 'recherche_indisponible', reessayerDansS: 600 }))
  assert.deepEqual(await chercherAdresse(ENTREPRISE, prep(base4, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, rechercheWeb: panne(true) })),
    PAS_PRETE({ motif: 'recherche_non_conclue', raison: 'recherche_refusee' }))
  assert.equal(etat4.cache.has(SIREN), false)

  // Ce qui n'est pas une reprise remonte : base indisponible, SIREN illisible.
  const { base: base5 } = fausseBase()
  base5.lireCache = async () => { throw new Error('base_indisponible') }
  await assert.rejects(chercherAdresse(ENTREPRISE, prep(base5, { siteV2: fauxV2().siteV2 })), /base_indisponible/)
  await assert.rejects(chercherAdresse({ ...ENTREPRISE, siren: '12' }, prep(base5)), TypeError)
})

test('préparation : l’IA, si on en fournit une, ne demande ni ne compte d’essai', async () => {
  const { base, etat } = fausseBase()
  const essais = essaisInterdits(base)
  const { fetchImplementation } = web({}, (adresse) => (adresse === 'https://api.openai.com/v1/responses'
    ? reponseOpenAI({ site: null, adresses: [] }) : null))
  const r = await chercherAdresse({ nom: 'Inconnue', siren: SIREN }, {
    base, resoudreMx: mxPartout, fetchImplementation, maintenant, preparation: true,
    ia: [{ fournisseur: 'openai', cle: 'k', modele: 'gpt-5-nano', gratuit: false }],
  })
  assert.deepEqual(r, PAS_PRETE({ motif: 'sans_adresse' }))
  assert.deepEqual(essais, [])
  assert.ok(etat.journal.some((l) => l.etape === 'ia_payante' && l.cout_usd > 0), 'l’IA a répondu, son coût est journalisé')
  assert.equal(etat.cache.get(SIREN).statut, 'introuvable')
})

test('issue d’un élément préparé : chaque résultat a sa conclusion, jamais une adresse en motif', () => {
  const t = Date.parse('2026-10-02T10:00:00.000Z')
  const issue = (statut, champs = {}) => ({ statut, nature: null, motif: null, prochainEssai: null, portail: null, ...champs })
  assert.deepEqual(issueDePreparation(PRETE('publiee_verifiee'), null, t), issue('prete', { nature: 'publiee_verifiee' }))
  assert.deepEqual(issueDePreparation(PAS_PRETE({ portail: 'https://x.fr/emplois', motif: 'portail' }), null, t), issue('portail', { motif: 'portail', portail: 'https://x.fr/emplois' }))
  assert.deepEqual(issueDePreparation(PAS_PRETE({ motif: 'sans_adresse' }), null, t), issue('sans_adresse', { motif: 'sans_adresse' }))
  assert.deepEqual(issueDePreparation(PAS_PRETE({ motif: 'verification_en_attente', reessayerDansS: 60 }), null, t),
    issue('a_reprendre', { motif: 'verification_en_attente', prochainEssai: '2026-10-02T10:01:00.000Z' }))
  assert.deepEqual(issueDePreparation(PAS_PRETE({ motif: 'recherche_non_conclue', raison: 'serveur_muet', reessayerDansS: 1800 }), null, t),
    issue('a_reprendre', { motif: 'serveur_muet', prochainEssai: '2026-10-02T10:30:00.000Z' }))
  // Rien ne changera pendant la préparation : sans adresse pour elle seule (le cache commun n'a rien conclu).
  assert.deepEqual(issueDePreparation(PAS_PRETE({ motif: 'recherche_non_conclue', raison: 'verificateur_absent' }), null, t),
    issue('sans_adresse', { motif: 'verificateur_absent' }))
  // Une nature inconnue n'est pas « prête » ; un résultat illisible est une erreur.
  assert.deepEqual(issueDePreparation({ prete: true, nature: 'devinee' }, null, t), issue('erreur', { motif: 'resultat_inconnu' }))
  assert.equal(issueDePreparation(null, null, t).statut, 'erreur')
  // Erreurs : entrée illisible, fin ; panne, courte reprise ; jamais d'adresse en motif.
  assert.deepEqual(issueDePreparation(null, new TypeError('siren_invalid'), t), issue('erreur', { motif: 'siren_invalid' }))
  assert.deepEqual(issueDePreparation(null, new TypeError('fetch failed'), t),
    issue('a_reprendre', { motif: 'panne_passagere', prochainEssai: '2026-10-02T10:02:00.000Z' }), 'une panne réseau n’est pas définitive')
  assert.deepEqual(issueDePreparation(null, new Error('violation pour rh@exemple.fr'), t),
    issue('a_reprendre', { motif: 'panne_passagere', prochainEssai: '2026-10-02T10:02:00.000Z' }))
  const illisible = PAS_PRETE({ motif: 'recherche_non_conclue', raison: 'rh@exemple.fr', reessayerDansS: 60 })
  assert.equal(issueDePreparation(illisible, null, t).motif, 'motif_illisible')
  // Les statuts sont ceux de preparation_elements.
  const resultats = [PRETE('publiee'), PAS_PRETE({ motif: 'portail' }), PAS_PRETE({ motif: 'sans_adresse' }), PAS_PRETE({ motif: 'budget_du_jour_atteint', reessayerDansS: 1 }), null]
  for (const r of resultats) {
    assert.ok(['prete', 'sans_adresse', 'portail', 'a_reprendre', 'erreur'].includes(issueDePreparation(r, null, t).statut))
  }
})

// ——— Défauts relevés en revue (08/10) ———

test('préparation : chaque session SMTP passe par le budget de la préparation ; épuisé, aucune session ni dépense', async () => {
  // Quota du jour (produit ou compte) : rien n'est ouvert, reprise dans une heure au moins.
  const { base, etat } = fausseBase()
  base.reserverSessionSmtp = async () => 'quota'
  const jamais = fauxSmtp(() => { throw new Error('aucune session attendue') })
  const r = await chercherAdresse(ENTREPRISE, prep(base, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2, smtp: jamais.smtp }))
  assert.equal(r.motif, 'quota_preparation')
  assert.ok(r.reessayerDansS >= 3600 && r.reessayerDansS < 3600 + 1800)
  assert.equal(jamais.appels.length, 0)
  // Le site prouvé reste en suspens : la reprise ne relira que lui.
  assert.deepEqual([etat.cache.get(SIREN).statut, etat.cache.get(SIREN).site], ['en_suspens', 'https://www.dupontetfils.fr'])

  // Une session de préparation il y a moins d'une minute : le créneau va au
  // clic « Garder », l'entreprise reprend dans une minute.
  const { base: base2 } = fausseBase()
  base2.reserverSessionSmtp = async () => 'cadence'
  const r2 = await chercherAdresse(ENTREPRISE, prep(base2, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2, smtp: jamais.smtp }))
  assert.deepEqual([r2.motif, r2.reessayerDansS], ['verification_en_attente', 60])
  assert.equal(jamais.appels.length, 0)

  // Réservée : une seule demande, jamais d'attente sur place.
  const { base: base3 } = fausseBase()
  const reservations = []
  base3.reserverSessionSmtp = async () => { reservations.push(1); return 'ok' }
  const occupeTrente = fauxSmtp(() => { throw occupe(30) })
  const r3 = await chercherAdresse(ENTREPRISE, prep(base3, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2, smtp: occupeTrente.smtp }))
  assert.deepEqual([r3.motif, r3.reessayerDansS], ['verification_en_attente', 30])
  assert.deepEqual(occupeTrente.attentes, [], 'aucune attente sur place : le créneau ne se tient pas')
  assert.equal(occupeTrente.appels.length, 1)
  assert.equal(reservations.length, 1)
})

test('préparation : la limite du jour du vérificateur se reprend à l’heure annoncée ; sa panne ou un refus ne se reprennent pas', async () => {
  const { base } = fausseBase()
  const quota = fauxSmtp(() => { throw occupe(7200) })
  const r = await chercherAdresse(ENTREPRISE, prep(base, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2, smtp: quota.smtp }))
  assert.equal(r.motif, 'quota_verificateur')
  assert.ok(r.reessayerDansS >= 7200, `${r.reessayerDansS} s`)
  assert.equal(issueDePreparation(r).statut, 'a_reprendre')

  for (const [avis, raison] of [
    [() => { throw Object.assign(new Error('smtp_indisponible'), { status: 503 }) }, 'verificateur_indisponible'],
    [toutes('inconnu', { bloque: true }), 'serveur_bloque'],
  ]) {
    const { base: b } = fausseBase()
    const erreurs = console.error
    console.error = () => {}
    try {
      const rr = await chercherAdresse(ENTREPRISE, prep(b, { siteV2: fauxV2({ premier: SANS_ADRESSE }).siteV2, smtp: fauxSmtp(avis).smtp }))
      assert.deepEqual(rr, PAS_PRETE({ motif: 'recherche_non_conclue', raison }), `${raison} : rien à reprendre pendant la préparation`)
    } finally {
      console.error = erreurs
    }
  }
})

test('préparation : le budget en dollars de la préparation arrête la recherche web avant de payer', async () => {
  const { base, etat } = fausseBase()
  base.budgetPreparationEpuise = async () => true
  const moteur = []
  const r = await chercherAdresse(ENTREPRISE, prep(base, {
    siteV2: fauxV2({ premier: SANS_SITE }).siteV2,
    rechercheWeb: async () => { moteur.push(1); return [] },
  }))
  assert.equal(r.motif, 'budget_du_jour_atteint')
  assert.equal(moteur.length, 0)
  assert.ok(etat.journal.some((l) => l.etape === 'plafond' && l.fournisseur === 'recherche_web'))
  // Au clic, le budget de la préparation ne compte pas : seul celui du produit.
  const { base: clic } = fausseBase()
  clic.budgetPreparationEpuise = async () => true
  await chercherAdresse(ENTREPRISE, depsV2(clic, { siteV2: fauxV2({ premier: SANS_SITE }).siteV2, rechercheWeb: async () => { moteur.push(1); return [] } }))
  assert.equal(moteur.length, 1)
})

test('mémoire de reprise : ni la recherche web déjà payée, ni la déduction déjà conclue ne se repaient', async () => {
  // Passage 1 : recherche web payée, pistes sans site ; la recherche élargie
  // reste sans conclusion (serveur muet).
  const { base, etat } = fausseBase()
  const moteur = []
  const rechercheWeb = async (requete, { surConsommation }) => {
    moteur.push('site')
    surConsommation({ fournisseur: 'parallel', appels: 1 })
    return [{ url: 'https://www.ailleurs.fr/' }]
  }
  const elargieMuette = async () => ({ trouvee: null, conclu: false, raison: 'serveur_muet', enAttente: null, appels: 1, fournisseur: 'parallel' })
  const deps = { siteV2: fauxV2({ premier: SANS_SITE, avecPistes: SANS_SITE }).siteV2, rechercheWeb, rechercheElargie: elargieMuette }
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base, deps)), null)
  assert.deepEqual(moteur, ['site'])
  assert.deepEqual(etat.cache.get(SIREN).reprise, { recherche_web: 'sans_site', elargie: 'non_conclue' })
  // Passage 2, le lendemain matin : la recherche web n'est pas repayée.
  assert.equal(await chercherAdresse(ENTREPRISE, depsV2(base, deps)), null)
  assert.deepEqual(moteur, ['site'], 'déjà payée, sans site : on ne repaie pas la même question')
  assert.ok(etat.journal.some((l) => l.etape === 'recherche_web' && l.motif === 'deja_payee'))

  // Déduction conclue (aucune boîte valide), puis élargie en attente : la
  // reprise ne rouvre pas de session sur le même domaine.
  const { base: base2, etat: etat2 } = fausseBase()
  const sessions = fauxSmtp(toutes('invalide'))
  const enAttente = async () => ({ trouvee: null, conclu: false, raison: 'verification_en_attente', enAttente: 90, appels: 1, fournisseur: 'parallel' })
  const deps2 = { siteV2: fauxV2({ premier: SANS_ADRESSE, avecPistes: SANS_ADRESSE }).siteV2, smtp: sessions.smtp, rechercheElargie: enAttente }
  await assert.rejects(chercherAdresse(ENTREPRISE, depsV2(base2, deps2)), /verification_en_attente/)
  assert.equal(sessions.appels.length, 1)
  assert.deepEqual(etat2.cache.get(SIREN).reprise, { deduction: 'aucune_valide', elargie: 'non_conclue' })
  await assert.rejects(chercherAdresse(ENTREPRISE, depsV2(base2, deps2)), /verification_en_attente/)
  assert.equal(sessions.appels.length, 1, 'la même session donnerait la même réponse')
  assert.ok(etat2.journal.some((l) => l.etape === 'deduction_smtp' && l.motif === 'deja_conclue:aucune_valide'))
})

test('préparation : une étape payante qui n’aurait plus le temps d’une session SMTP ne part pas', async () => {
  const t = Date.parse('2026-10-08T10:00:00Z')
  const { base } = fausseBase()
  const moteur = []
  const r = await chercherAdresse(ENTREPRISE, prep(base, {
    siteV2: fauxV2({ premier: SANS_SITE }).siteV2,
    rechercheWeb: async () => { moteur.push(1); return [] },
    echeance: t + 60_000,
    horloge: () => t,
  }))
  assert.deepEqual([r.motif, r.reessayerDansS], ['temps_manquant', 30])
  assert.equal(moteur.length, 0)
  // Le passage de lecture lui-même reçoit une échéance tirée du temps restant.
  const v2 = fauxV2({ premier: SANS_ADRESSE })
  await chercherAdresse(ENTREPRISE, prep(fausseBase().base, { siteV2: v2.siteV2, echeance: t + 55_000, horloge: () => t, optionsV2: { fiche: FICHE, echeanceMs: 30_000 } }))
  assert.equal(v2.appels[0].deps.echeanceMs, 15_000, 'quinze secondes de lecture, quarante pour la session')
})

// ——— ADRESSES_APRES_PORTAIL (mesure du 14/11) ———
// Wikidata menait d'emblée au site, dont la section emploi est un portail : la
// cascade s'arrêtait au portail, avant l'adresse que les pistes du moteur
// avaient fait trouver le 08/10. Le portail ne doit plus empêcher de trouver
// une boîte de fonction sur le site prouvé ; l'adresse passe avant lui.

const PORTAIL = 'https://dupont.softy.pro/offres'
const PORTAIL_SEUL = Object.freeze(siteV2Prouve({ origineSite: 'wikidata', email: null, sourceUrl: null, nature: null, observees: [], portail: PORTAIL, cause: 'portail' }))
const moteur = (pistes = [{ url: 'https://www.dupontetfils.fr/nous-contacter' }]) => {
  const requetes = []
  return {
    requetes,
    rechercheWeb: async (requete, { surConsommation }) => {
      requetes.push(requete)
      surConsommation({ fournisseur: 'parallel', appels: 1, essais: 1 })
      return pistes
    },
  }
}

test('portail, drapeau éteint (défaut) : la cascade s’arrête au portail, ni moteur ni déduction', async () => {
  const { base, etat } = fausseBase()
  const m = moteur()
  const jamais = fauxSmtp(() => { throw new Error('non attendu') })
  const r = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2({ premier: PORTAIL_SEUL }).siteV2, rechercheWeb: m.rechercheWeb, smtp: jamais.smtp }))
  assert.deepEqual(r, { portail: PORTAIL })
  assert.equal(m.requetes.length, 0)
  assert.equal(jamais.appels.length, 0)
  assert.equal(reglagesDepuisEnvironnement({}).apresPortail, false)
  assert.equal(reglagesDepuisEnvironnement({ ADRESSES_APRES_PORTAIL: 'oui' }).apresPortail, true)
  assert.equal(etat.cache.get(SIREN).portail_url, PORTAIL)
})

test('portail, ADRESSES_APRES_PORTAIL=oui : les pistes du moteur relues trouvent l’adresse, préférée, portail gardé', async () => {
  const { base, etat } = fausseBase()
  const m = moteur()
  const v2 = fauxV2({ premier: PORTAIL_SEUL, avecPistes: siteV2Prouve({ origineSite: 'recherche', portail: PORTAIL }) })
  const r = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: v2.siteV2, rechercheWeb: m.rechercheWeb, apresPortail: true }))
  assert.equal(r.email, 'contact@dupontetfils.fr')
  assert.equal(r.nature, 'publiee')
  assert.equal(r.portail, PORTAIL, 'le portail reste une information en plus')
  assert.equal(r.etape, 'recherche_web')
  assert.equal(m.requetes.length, 1)
  assert.equal(v2.appels.length, 2)
  assert.equal(v2.appels[1].deps.pistesSeules, true)
  const ligne = etat.cache.get(SIREN)
  assert.equal(ligne.statut, 'trouvee')
  assert.equal(ligne.portail_url, PORTAIL)
  sansAdresseDansLeJournal(etat)
})

test('portail, ADRESSES_APRES_PORTAIL=oui : la déduction confirmée par SMTP trouve la boîte de fonction', async () => {
  const { base } = fausseBase()
  const verif = fauxSmtp(toutes('valide'))
  const r = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2({ premier: PORTAIL_SEUL }).siteV2, smtp: verif.smtp, apresPortail: true }))
  assert.equal(r.nature, 'verifiee_smtp')
  assert.equal(r.motif, 'valide_role')
  assert.equal(r.portail, PORTAIL)
  assert.equal(verif.appels.length, 1)
  assert.ok(verif.appels[0].adresses.every((a) => a.endsWith('@dupontetfils.fr')))
})

test('portail, ADRESSES_APRES_PORTAIL=oui : rien de mieux → le portail reste la réponse, sans reprise ni cache négatif', async () => {
  const { base, etat } = fausseBase()
  const m = moteur([])
  const aucune = fauxSmtp(toutes('invalide'))
  let elargies = 0
  const r = await chercherAdresse(ENTREPRISE, depsV2(base, {
    siteV2: fauxV2({ premier: PORTAIL_SEUL }).siteV2,
    rechercheWeb: m.rechercheWeb,
    smtp: aucune.smtp,
    rechercheElargie: async () => { elargies += 1; return { trouvee: null, conclu: false, raison: 'recherche_indisponible', appels: 0, fournisseur: null } },
    apresPortail: true,
  }))
  assert.deepEqual(r, { portail: PORTAIL })
  assert.equal(elargies, 1, 'la recherche élargie a cherché une boîte de fonction')
  const ligne = etat.cache.get(SIREN)
  assert.equal(ligne.statut, 'introuvable')
  assert.equal(ligne.portail_url, PORTAIL)
  // Une boîte trouvée par la recherche élargie garde le portail du site.
  const { base: base2 } = fausseBase()
  const trouvee = await chercherAdresse(ENTREPRISE, depsV2(base2, {
    siteV2: fauxV2({ premier: PORTAIL_SEUL }).siteV2,
    smtp: aucune.smtp,
    rechercheElargie: async () => ({
      trouvee: { email: 'recrutement@dupontetfils.fr', provenance: 'annuaire_web', relation: 'meme', motif: 'valide_role', personName: null, roleLabel: null },
      conclu: true, raison: null, enAttente: null, appels: 1, fournisseur: 'parallel',
    }),
    apresPortail: true,
  }))
  assert.equal(trouvee.email, 'recrutement@dupontetfils.fr')
  assert.equal(trouvee.portail, PORTAIL)
})

// ——— Boîtes nominatives (boites.mjs) : jamais rendues, quelle que soit l'étape ———

test('cache : une boîte nominative gardée avant la règle n’est plus rendue ; celle d’un dirigeant inscrit, avec son nom, l’est', async () => {
  const futur = '2026-12-01T00:00:00Z'
  const { base, etat } = fausseBase({ [SIREN]: { statut: 'trouvee', email: 'camille@dupontetfils.fr', nature: 'publiee', version_site: 2, controle_smtp_le: '2026-09-20T00:00:00Z', expire_le: futur } })
  const r = await chercherAdresse(ENTREPRISE, depsV2(base, { siteV2: fauxV2({ premier: siteV2Prouve() }).siteV2 }))
  assert.equal(r.email, 'contact@dupontetfils.fr', 'cherchée de nouveau, la boîte de fonction est rendue')
  assert.ok(etat.journal.some((l) => l.etape === 'cache' && l.motif === 'nominative'))
  sansAdresseDansLeJournal(etat)
  const { base: base2 } = fausseBase({ [SIREN]: { statut: 'trouvee', email: 'jean.dupont@dupontetfils.fr', nature: 'verifiee_smtp', person_name: 'Jean Dupont', role_label: 'Gérant', version_site: 2, expire_le: futur } })
  const dirigeant = await chercherAdresse(ENTREPRISE, depsV2(base2, { siteV2: fauxV2().siteV2 }))
  assert.equal(dirigeant.email, 'jean.dupont@dupontetfils.fr')
  assert.equal(dirigeant.etape, 'cache')
})

test('v1 : une boîte nominative lue sur le site n’est jamais retenue', async () => {
  const { base } = fausseBase()
  const { fetchImplementation } = web({ 'https://www.arvandthilor.fr/': 'RCS 999000003 — Contact : sophie.martin@arvandthilor.fr' })
  const r = await chercherAdresse({ nom: 'ARVAND THILOR', siren: SIREN }, { base, resoudreMx: mxPartout, fetchImplementation, maintenant })
  assert.equal(r?.email ?? null, null)
})
