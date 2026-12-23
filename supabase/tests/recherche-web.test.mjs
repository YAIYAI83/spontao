import assert from 'node:assert/strict'
import test from 'node:test'
import {
  creerRechercheWeb,
  DOMAINES_EXCLUS,
  estPersonnePhysique,
  filtrerPistes,
  formulations,
  natureJuridiqueParSiren,
  NOMS_EXCLUS,
  TARIFS_RECHERCHE_USD,
  urlRetenue,
} from '../functions/_shared/recherche-web.mjs'

const SIREN = '999000003'
const REQUETE = { nom: 'DUPONT ET FILS (DF)', ville: 'TOULON', codePostal: '83000', siren: SIREN }
const CLE_P = 'cle-parallel-de-test-0123456789'
const CLE_S = 'cle-staan-de-test-0123456789'
const CLE_X = 'cle-perplexity-de-test-0123456789'

// Faux fournisseurs : `routes[hôte]` rend { statut, corps } ou une fonction
// (corps reçu, numéro d'appel) qui le fabrique. Chaque appel est noté.
function fauxReseau(routes) {
  const appels = []
  const fetchImplementation = async (url, init = {}) => {
    const hote = new URL(String(url)).hostname
    const corps = init.body ? JSON.parse(init.body) : null
    appels.push({ url: String(url), hote, init, corps })
    const route = routes[hote]
    const reponse = typeof route === 'function' ? await route(corps, appels.filter((a) => a.hote === hote).length, init) : route
    if (!reponse) throw new Error('hôte inattendu')
    return new Response(reponse.corps === undefined ? '{}' : JSON.stringify(reponse.corps), {
      status: reponse.statut ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  return { fetchImplementation, appels }
}

const resultats = (...urls) => urls.map((url) => ({ url, title: 't' }))

test('formulations : nom et ville, mentions légales, SIREN ; le sigle entre parenthèses retiré', () => {
  assert.deepEqual(formulations(REQUETE), ['DUPONT ET FILS TOULON', 'DUPONT ET FILS mentions légales', SIREN])
  assert.deepEqual(formulations({ nom: 'ALPHA', siren: 'x' }), ['ALPHA', 'ALPHA mentions légales'])
})

test('pistes : annuaires, réseaux et moteurs écartés, une URL par domaine, dix au plus', () => {
  assert.ok(DOMAINES_EXCLUS.length + NOMS_EXCLUS.length >= 30)
  for (const exclue of [
    'https://www.societe.com/societe/dupont-999000003.html', 'https://www.pappers.fr/entreprise/dupont',
    'https://annuaire-entreprises.data.gouv.fr/entreprise/999000003', 'https://fr.linkedin.com/company/dupont',
    'https://fr.indeed.com/cmp/dupont', 'https://www.google.fr/maps/place/dupont', 'https://fr.wikipedia.org/wiki/Dupont',
    'https://www.glassdoor.fr/Avis/dupont', 'https://www.pagesjaunes.fr/pros/123', 'https://www.infogreffe.fr/x',
    'https://www.welcometothejungle.com/fr/companies/dupont', 'https://www.facebook.com/dupont', 'ftp://dupont.fr/',
    'https://93.184.216.34/', 'mailto:contact@dupont.fr', 'pas une url',
  ]) assert.equal(urlRetenue(exclue), false, exclue)
  assert.equal(urlRetenue('https://www.dupontetfils.fr/mentions-legales'), true)

  const pistes = filtrerPistes([
    'https://www.societe.com/x', 'https://www.dupontetfils.fr/contact#haut', { url: 'https://dupontetfils.fr/' },
    'http://boulangerie-dupont.com/', ...Array.from({ length: 20 }, (_, i) => `https://site${i}.fr/`),
  ])
  assert.equal(pistes.length, 10)
  assert.deepEqual(pistes.slice(0, 2), [{ url: 'https://www.dupontetfils.fr/contact' }, { url: 'http://boulangerie-dupont.com/' }])
})

test('Parallel : un appel, clé en en-tête, mode fast, France, aucune redirection suivie', async () => {
  const reseau = fauxReseau({
    'api.parallel.ai': (corps) => ({ corps: { search_id: 's1', results: resultats('https://www.societe.com/x', 'https://www.dupontetfils.fr/'), echo: corps } }),
  })
  const usages = []
  const rechercher = creerRechercheWeb({ fournisseurs: [{ nom: 'parallel', cle: CLE_P }], fetchImplementation: reseau.fetchImplementation, refus: new Set() })
  const pistes = await rechercher(REQUETE, { surConsommation: (u) => usages.push(u) })
  assert.deepEqual(pistes, [{ url: 'https://www.dupontetfils.fr/' }])
  assert.equal(reseau.appels.length, 1)
  const [appel] = reseau.appels
  assert.equal(appel.url, 'https://api.parallel.ai/v1/search')
  assert.equal(appel.init.method, 'POST')
  assert.equal(appel.init.headers['x-api-key'], CLE_P)
  assert.equal(appel.init.redirect, 'manual')
  assert.ok(!appel.url.includes(CLE_P) && !appel.url.includes('DUPONT'), 'ni clé ni requête dans l’URL')
  assert.deepEqual(appel.corps.search_queries, formulations(REQUETE))
  assert.equal(appel.corps.mode, 'fast')
  assert.equal(appel.corps.advanced_settings.location, 'fr')
  assert.equal(appel.corps.advanced_settings.max_results, 10)
  assert.ok(appel.corps.advanced_settings.source_policy.exclude_domains.includes('societe.com'))
  assert.match(appel.corps.objective, /site web officiel/)
  assert.deepEqual(usages, [{ fournisseur: 'parallel', appels: 1, essais: 1 }])
  const turbo = creerRechercheWeb({ fournisseurs: [{ nom: 'parallel', cle: CLE_P }], fetchImplementation: reseau.fetchImplementation, modeParallel: 'turbo', refus: new Set() })
  await turbo(REQUETE)
  assert.equal(reseau.appels[1].corps.mode, 'turbo')
})

test('Staan : une formulation par requête, arrêt dès qu’une piste reste après filtrage', async () => {
  const reseau = fauxReseau({
    'api.staan.ai': (corps, n) => ({ corps: { web: { results: n === 1 ? resultats('https://www.pappers.fr/x') : resultats('https://www.dupontetfils.fr/legal') } } }),
  })
  const usages = []
  const rechercher = creerRechercheWeb({ fournisseurs: [{ nom: 'staan', cle: CLE_S }], fetchImplementation: reseau.fetchImplementation, refus: new Set() })
  const pistes = await rechercher(REQUETE, { surConsommation: (u) => usages.push(u) })
  assert.deepEqual(pistes, [{ url: 'https://www.dupontetfils.fr/legal' }])
  assert.equal(reseau.appels.length, 2, 'la troisième formulation n’est pas payée')
  assert.equal(reseau.appels[0].url, 'https://api.staan.ai/v2/search/web')
  assert.equal(reseau.appels[0].init.headers.Authorization, `Bearer ${CLE_S}`)
  assert.deepEqual([reseau.appels[0].corps.q, reseau.appels[0].corps.market], ['DUPONT ET FILS TOULON', 'fr-fr'])
  assert.equal(reseau.appels[1].corps.q, 'DUPONT ET FILS mentions légales')
  assert.ok(reseau.appels[0].corps.exclude_domains.length <= 10)
  assert.deepEqual(usages, [{ fournisseur: 'staan', appels: 2, essais: 2 }])
})

test('Perplexity : les formulations en un appel « fast » facturé une fois, résultats plats ou par requête', async () => {
  const reseau = fauxReseau({
    'api.perplexity.ai': () => ({ corps: { id: 'r', results: [resultats('https://www.dupontetfils.fr/'), resultats('https://dupont-recrute.fr/', 'https://www.dupontetfils.fr/contact')] } }),
  })
  const rechercher = creerRechercheWeb({ fournisseurs: [{ nom: 'perplexity', cle: CLE_X }], fetchImplementation: reseau.fetchImplementation, refus: new Set() })
  const pistes = await rechercher(REQUETE)
  assert.deepEqual(pistes.map((p) => p.url), ['https://www.dupontetfils.fr/', 'https://dupont-recrute.fr/'])
  const [appel] = reseau.appels
  assert.equal(appel.url, 'https://api.perplexity.ai/search')
  assert.equal(appel.init.headers.Authorization, `Bearer ${CLE_X}`)
  assert.deepEqual(appel.corps.query, formulations(REQUETE))
  assert.equal(appel.corps.search_type, 'fast')
  assert.equal(appel.corps.country, 'FR')
})

test('pannes : 429 et délai passent au suivant ; 402 écarte le fournisseur pour le processus', async () => {
  let parallel = 429
  const reseau = fauxReseau({
    'api.parallel.ai': () => ({ statut: parallel, corps: { erreur: 'x' } }),
    'api.staan.ai': () => ({ corps: { web: { results: resultats('https://www.dupontetfils.fr/') } } }),
    'api.perplexity.ai': () => ({ corps: { results: [] } }),
  })
  const refus = new Set()
  const usages = []
  const rechercher = creerRechercheWeb({
    fournisseurs: [{ nom: 'parallel', cle: CLE_P }, { nom: 'staan', cle: CLE_S }],
    fetchImplementation: reseau.fetchImplementation,
    surConsommation: (u) => usages.push(u),
    refus,
  })
  assert.equal((await rechercher(REQUETE)).length, 1)
  assert.deepEqual(reseau.appels.map((a) => a.hote), ['api.parallel.ai', 'api.staan.ai'])
  assert.deepEqual(usages.at(-1), { fournisseur: 'staan', appels: 1, essais: 2 })

  parallel = 402
  await rechercher(REQUETE)
  const avant = reseau.appels.length
  await rechercher(REQUETE)
  assert.deepEqual(reseau.appels.slice(avant).map((a) => a.hote), ['api.staan.ai'], 'Parallel refusé n’est plus appelé')

  // Une autre fabrique du même processus partage le refus.
  const autre = creerRechercheWeb({ fournisseurs: [{ nom: 'parallel', cle: CLE_P }], fetchImplementation: reseau.fetchImplementation, refus })
  await assert.rejects(autre(REQUETE), (erreur) => erreur.message === 'recherche_web_indisponible'
    && erreur.retryable === true && erreur.definitif === true)

  // Délai dépassé : le fournisseur suivant répond ; une réponse vide est une
  // réponse, le troisième n'est pas payé.
  const lent = fauxReseau({
    'api.parallel.ai': (corps, n, init) => new Promise((_, rejeter) => init.signal.addEventListener('abort', () => rejeter(new Error('abort')))),
    'api.perplexity.ai': () => ({ corps: { results: [] } }),
    'api.staan.ai': () => { throw new Error('ne doit pas être appelé') },
  })
  const avecDelai = creerRechercheWeb({
    fournisseurs: [{ nom: 'parallel', cle: CLE_P }, { nom: 'perplexity', cle: CLE_X }, { nom: 'staan', cle: CLE_S }],
    fetchImplementation: lent.fetchImplementation,
    timeoutMs: 20,
    refus: new Set(),
  })
  assert.deepEqual(await avecDelai(REQUETE), [])
  assert.deepEqual(lent.appels.map((a) => a.hote), ['api.parallel.ai', 'api.perplexity.ai'])
})

test('tous en panne passagère : indisponible, à réessayer, sans clé dans l’erreur', async () => {
  const reseau = fauxReseau({ 'api.parallel.ai': { statut: 503 }, 'api.perplexity.ai': { statut: 500 } })
  const rechercher = creerRechercheWeb({
    fournisseurs: [{ nom: 'parallel', cle: CLE_P }, { nom: 'perplexity', cle: CLE_X }, { nom: 'inconnu', cle: 'x' }],
    fetchImplementation: reseau.fetchImplementation,
    refus: new Set(),
  })
  await assert.rejects(rechercher(REQUETE), (erreur) => {
    assert.equal(erreur.message, 'recherche_web_indisponible')
    assert.equal(erreur.retryable, true)
    assert.equal(erreur.definitif, false)
    assert.deepEqual(erreur.causes, [{ fournisseur: 'parallel', cause: 'http_503' }, { fournisseur: 'perplexity', cause: 'http_500' }])
    assert.ok(!JSON.stringify(erreur.causes).includes('cle-'))
    return true
  })
  await assert.rejects(rechercher({ nom: '', siren: SIREN }), TypeError)
  // Une redirection n'est pas suivie : elle compte comme un échec du fournisseur.
  const redirige = fauxReseau({ 'api.parallel.ai': { statut: 307 } })
  await assert.rejects(creerRechercheWeb({ fournisseurs: [{ nom: 'parallel', cle: CLE_P }], fetchImplementation: redirige.fetchImplementation, refus: new Set() })(REQUETE),
    (erreur) => erreur.causes[0].cause === 'http_307')
})

test('personne physique : catégorie 1xxx ou drapeau de l’API ; inconnu sans indice', async () => {
  assert.equal(estPersonnePhysique({ natureJuridique: '1000' }), true)
  assert.equal(estPersonnePhysique({ nature_juridique: '5710' }), false)
  assert.equal(estPersonnePhysique(null, { categorieJuridique: '1300' }), true)
  assert.equal(estPersonnePhysique({ complements: { est_entrepreneur_individuel: true } }), true)
  assert.equal(estPersonnePhysique({ nom: 'X' }, undefined), null)
  assert.equal(estPersonnePhysique({ natureJuridique: null, entrepreneurIndividuel: false }), null)

  const reseau = fauxReseau({
    'recherche-entreprises.api.gouv.fr': () => ({ corps: { results: [{ siren: SIREN, nature_juridique: '1000', complements: { est_entrepreneur_individuel: true } }] } }),
  })
  assert.deepEqual(await natureJuridiqueParSiren(SIREN, { fetchImplementation: reseau.fetchImplementation }), { natureJuridique: '1000', entrepreneurIndividuel: true })
  const panne = fauxReseau({ 'recherche-entreprises.api.gouv.fr': { statut: 429 } })
  assert.equal(await natureJuridiqueParSiren(SIREN, { fetchImplementation: panne.fetchImplementation }), null)
  assert.equal(await natureJuridiqueParSiren('abc'), null)
})

test('tarifs : un dollar les mille chez Parallel et Perplexity, 2 € les mille chez Staan', () => {
  assert.deepEqual({ ...TARIFS_RECHERCHE_USD }, { parallel: 0.001, staan: 0.0022, perplexity: 0.001 })
})
