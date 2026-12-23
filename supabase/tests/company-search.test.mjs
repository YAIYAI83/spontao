import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCompanySearchUrl,
  normalizeCompanySearchResponse,
  searchCompanyPages,
  lectureTenace,
  searchCompanies,
} from '../functions/_shared/company-search.mjs'

const FIXTURE = {
  page: 1,
  per_page: 1,
  total_results: 1,
  results: [
    {
      siren: '387660848',
      nom_complet: 'REGIE COMMUNICATION MARKETING (RCM)',
      activite_principale: '73.12Z',
      tranche_effectif_salarie: '03',
      siege: {
        siret: '38766084800020',
        code_postal: '06000',
        libelle_commune: 'NICE',
        etat_administratif: 'A',
      },
      matching_etablissements: [
        {
          siret: '38766084800129',
          activite_principale: '73.12Z',
          adresse: '21 RUE ROYALE 69001 LYON',
          code_postal: '69001',
          libelle_commune: 'LYON',
          latitude: '45.770805301',
          longitude: '4.8373064037',
          tranche_effectif_salarie: '01',
          caractere_employeur: 'N',
          etat_administratif: 'A',
        },
      ],
    },
  ],
}

test('construit une requête active, bornée et correctement encodée', () => {
  const url = buildCompanySearchUrl({
    query: 'communication culturelle',
    postalCodes: ['69001', '69002', '69001'],
    nafCodes: ['73.11Z'],
    page: 2,
    perPage: 20,
  })

  assert.equal(url.origin, 'https://recherche-entreprises.api.gouv.fr')
  assert.equal(url.searchParams.get('q'), 'communication culturelle')
  assert.equal(url.searchParams.get('code_postal'), '69001,69002')
  assert.equal(url.searchParams.get('activite_principale'), '73.11Z')
  assert.equal(url.searchParams.get('etat_administratif'), 'A')
  assert.equal(url.searchParams.get('page'), '2')
  assert.equal(url.searchParams.get('per_page'), '20')
})

test('refuse une recherche vide et une page trop grande', () => {
  assert.throws(() => buildCompanySearchUrl({ query: ' ' }), /au moins un filtre/)
  assert.throws(() => buildCompanySearchUrl({ query: 'ab' }), /entre 3 et 200/)
  assert.throws(
    () => buildCompanySearchUrl({ query: 'culture', perPage: 100 }),
    /entre 1 et 25/,
  )
})

test('préfère l’établissement correspondant à la zone plutôt que le siège', () => {
  const result = normalizeCompanySearchResponse(FIXTURE)
  assert.equal(result.companies.length, 1)
  assert.equal(result.companies[0].siret, '38766084800129')
  assert.equal(result.companies[0].city, 'LYON')
  assert.equal(result.companies[0].postalCode, '69001')
  assert.equal(result.companies[0].latitude, 45.770805301)
  assert.match(result.companies[0].sourceUrl, /387660848$/)
})

test('expose les erreurs temporaires comme réessayables', async () => {
  await assert.rejects(
    searchCompanies(
      { query: 'culture' },
      {
        fetchImplementation: async () => ({ ok: false, status: 429 }),
      },
    ),
    (error) => error.message === 'company_search_failed:429' && error.retryable === true,
  )
})

test('rassemble jusqu’à quatre pages sans dupliquer une entreprise', async () => {
  const requestedPages = []
  const result = await searchCompanyPages({ query: 'communication', perPage: 25 }, {
    pages: 4,
    fetchImplementation: async (url) => {
      const page = Number(url.searchParams.get('page'))
      requestedPages.push(page)
      return {
        ok: true,
        json: async () => ({
          page,
          per_page: 25,
          total_results: 70,
          results: [
            { siren: String(page).padStart(9, '0'), nom_complet: `Entreprise ${page}` },
            ...(page === 2 ? [{ siren: '000000001', nom_complet: 'Doublon' }] : []),
          ],
        }),
      }
    },
  })

  assert.deepEqual(requestedPages.sort(), [1, 2, 3])
  assert.equal(result.pageCount, 3)
  assert.equal(result.companies.length, 3)
})

test('un délai dépassé est rejouable, comme un 502', async () => {
  const muette = (_url, { signal }) => new Promise((_, rejeter) => {
    signal.addEventListener('abort', () => rejeter(new DOMException('This operation was aborted', 'AbortError')))
  })
  await assert.rejects(
    searchCompanies({ query: 'comptable' }, { fetchImplementation: muette, timeoutMs: 10 }),
    (error) => error.message === 'company_search_failed:timeout' && error.retryable === true,
  )
})

const passagere = () => Object.assign(new Error('company_search_failed:502'), { retryable: true })

test('la lecture tenace redemande une page, mais pas une erreur définitive', async () => {
  let appels = 0
  const lire = lectureTenace({
    lire: async () => { appels += 1; if (appels < 4) throw passagere(); return { companies: [] } },
    attendre: async () => {},
  })
  await lire({})
  assert.equal(appels, 4)

  let refus = 0
  const definitive = lectureTenace({
    lire: async () => { refus += 1; throw Object.assign(new Error('company_search_failed:400'), { retryable: false }) },
    attendre: async () => {},
  })
  await assert.rejects(definitive({}), /400/)
  assert.equal(refus, 1)
})

test('la lecture tenace s’arrête à l’échéance commune à toutes les pages', async () => {
  let horloge = 0
  let appels = 0
  const lire = lectureTenace({
    lire: async (_, { timeoutMs }) => { appels += 1; horloge += timeoutMs; throw passagere() },
    echeanceMs: 12_000,
    maintenant: () => horloge,
    attendre: async (ms) => { horloge += ms },
  })
  await assert.rejects(lire({}), (erreur) => erreur.retryable === true)
  assert.ok(horloge <= 12_000)
  const avant = appels
  await assert.rejects(lire({}), /timeout/)
  assert.equal(appels, avant)
})
