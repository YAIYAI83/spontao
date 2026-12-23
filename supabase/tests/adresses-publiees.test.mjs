import assert from 'node:assert/strict'
import test from 'node:test'
import {
  adresseEcriteSurLaPage,
  construireDemandeGemini,
  construireDemandeOpenAI,
  lireReponseGemini,
  lireReponseOpenAI,
  surLeSite,
  texteReconnaissable,
  trouverAdressePubliee,
} from '../functions/_shared/adresses-publiees.mjs'
import { SERVICES_PAR_CIBLAGE } from '../functions/_shared/contact-discovery.mjs'

const reponseGemini = (objet) => ({
  ok: true,
  status: 200,
  json: async () => ({ candidates: [{ content: { parts: [{ text: `Voici :\n${JSON.stringify(objet)}` }] } }] }),
})
const page = (html, url) => ({
  ok: true,
  status: 200,
  url,
  headers: { get: () => 'text/html; charset=utf-8' },
  text: async () => html,
})

function faux({ gemini, pages = {} }) {
  const appels = []
  const fetchImplementation = async (url, init) => {
    const adresse = String(url)
    appels.push({ adresse, init })
    if (adresse.startsWith('https://generativelanguage.googleapis.com/')) return reponseGemini(gemini)
    if (pages[adresse] !== undefined) return page(pages[adresse], adresse)
    return { ok: false, status: 404, headers: { get: () => '' }, text: async () => '' }
  }
  return { fetchImplementation, appels }
}

const mxPartout = async () => [{ exchange: 'mx.exemple.fr', preference: 10 }]

test('la clé part dans un en-tête, jamais dans l’adresse, et la recherche Google est demandée', () => {
  const { url, init } = construireDemandeGemini({ nom: 'Atelier Exemple', ville: 'Toulon' }, { cle: 'secret', modele: 'gemini-3.1-flash-lite' })
  assert.equal(url.searchParams.has('key'), false)
  assert.ok(!String(url).includes('secret'))
  assert.equal(init.headers['x-goog-api-key'], 'secret')
  const corps = JSON.parse(init.body)
  assert.deepEqual(corps.tools, [{ google_search: {} }])
  assert.match(corps.contents[0].parts[0].text, /N’invente/)
  assert.throws(() => construireDemandeGemini({ nom: 'X' }, { cle: 'secret', modele: 'm' }))
  assert.throws(() => construireDemandeGemini({ nom: 'Atelier' }, { cle: '', modele: 'm' }))
})

test('la réponse de l’IA est lue avec méfiance', () => {
  assert.deepEqual(lireReponseGemini({}), { site: null, adresses: [], portail: null })
  assert.deepEqual(lireReponseGemini({ candidates: [{ content: { parts: [{ text: 'pas de JSON' }] } }] }), { site: null, adresses: [], portail: null })
  const lu = lireReponseGemini({ candidates: [{ content: { parts: [{ text: JSON.stringify({
    site: 'https://www.exemple.fr/',
    adresses: [
      { email: 'Contact@Exemple.fr', page: 'https://www.exemple.fr/contact' },
      { email: 'contact@exemple.fr', page: 'https://www.exemple.fr/autre' }, // doublon
      { email: 'pas une adresse', page: 'https://www.exemple.fr/' },
      { email: 'rh@exemple.fr', page: 'javascript:alert(1)' },
    ],
  }) }] } }] })
  assert.equal(lu.site, 'exemple.fr')
  assert.deepEqual(lu.adresses.map((a) => a.email), ['contact@exemple.fr'])
})

test('une page n’est « sur le site » que sous le domaine officiel', () => {
  assert.ok(surLeSite('https://www.exemple.fr/contact', 'exemple.fr'))
  assert.ok(surLeSite('https://recrutement.exemple.fr/', 'exemple.fr'))
  assert.ok(!surLeSite('https://www.societe.com/exemple', 'exemple.fr'))
  assert.ok(!surLeSite('https://exemple.fr.pirate.com/', 'exemple.fr'))
  assert.ok(!surLeSite('https://faux-exemple.fr/', 'exemple.fr'))
})

test('les écritures masquées courantes sont reconnues, sans rien reconstruire', () => {
  assert.ok(adresseEcriteSurLaPage('rh@exemple.fr', '<a href="mailto:rh@exemple.fr">RH</a>'))
  assert.ok(adresseEcriteSurLaPage('rh@exemple.fr', 'rh [at] exemple.fr'))
  assert.ok(adresseEcriteSurLaPage('rh@exemple.fr', 'rh&#64;exemple&#46;fr'))
  // Cloudflare : « rh@exemple.fr » chiffré avec la clé 0x42.
  const cle = 0x42
  const hex = cle.toString(16) + [...'rh@exemple.fr'].map((c) => (c.charCodeAt(0) ^ cle).toString(16).padStart(2, '0')).join('')
  assert.ok(texteReconnaissable(`<span data-cfemail="${hex}">[email protected]</span>`).includes('rh@exemple.fr'))
  // Entière seulement : « xrh@exemple.fr » ne vaut pas « rh@exemple.fr ».
  assert.ok(!adresseEcriteSurLaPage('rh@exemple.fr', 'xrh@exemple.fr'))
  assert.ok(!adresseEcriteSurLaPage('rh@exemple.fr', 'rh@exemple.fra'))
  assert.ok(!adresseEcriteSurLaPage('rh@exemple.fr', 'Écrivez aux RH d’Exemple.'))
})

test('une adresse inventée par l’IA est rejetée : elle n’est pas sur la page', async () => {
  const { fetchImplementation } = faux({
    gemini: { site: 'https://exemple.fr', adresses: [{ email: 'jean.dupont@exemple.fr', page: 'https://exemple.fr/equipe', fonction: 'Directeur général' }] },
    pages: { 'https://exemple.fr/equipe': '<h1>Équipe</h1><p>Jean Dupont, directeur général.</p>' },
  })
  const trouvee = await trouverAdressePubliee({ nom: 'Exemple' }, { cle: 'k', fetchImplementation, resoudreMx: mxPartout })
  assert.equal(trouvee, null)
})

test('une page hors du site officiel ne compte pas, même si l’adresse y figure', async () => {
  const { fetchImplementation, appels } = faux({
    gemini: { site: 'https://exemple.fr', adresses: [{ email: 'direction@exemple.fr', page: 'https://annuaire.com/exemple' }] },
    pages: { 'https://annuaire.com/exemple': 'direction@exemple.fr' },
  })
  const trouvee = await trouverAdressePubliee({ nom: 'Exemple' }, { cle: 'k', fetchImplementation, resoudreMx: mxPartout })
  assert.equal(trouvee, null)
  assert.ok(!appels.some((appel) => appel.adresse.includes('annuaire.com')), 'la page tierce n’est même pas lue')
})

test('un domaine qui n’accepte pas le courrier est écarté', async () => {
  const { fetchImplementation } = faux({
    gemini: { site: 'https://exemple.fr', adresses: [{ email: 'contact@exemple.fr', page: 'https://exemple.fr/contact' }] },
    pages: { 'https://exemple.fr/contact': 'contact@exemple.fr' },
  })
  const sansMx = async () => []
  assert.equal(await trouverAdressePubliee({ nom: 'Exemple' }, { cle: 'k', fetchImplementation, resoudreMx: sansMx }), null)
  const enPanne = async () => { throw new Error('NXDOMAIN') }
  assert.equal(await trouverAdressePubliee({ nom: 'Exemple' }, { cle: 'k', fetchImplementation, resoudreMx: enPanne }), null)
})

test('du plus haut poste à l’adresse générale, selon le métier', async () => {
  const { fetchImplementation } = faux({
    gemini: {
      site: 'https://www.exemple.fr',
      adresses: [
        { email: 'contact@exemple.fr', page: 'https://www.exemple.fr/contact' },
        { email: 'recrutement@exemple.fr', page: 'https://www.exemple.fr/carrieres' },
        { email: 'dsi@exemple.fr', page: 'https://www.exemple.fr/equipe', fonction: 'Directeur des systèmes d’information', nom: 'Marc Martin' },
      ],
    },
    pages: {
      'https://www.exemple.fr/contact': 'Écrivez-nous : contact@exemple.fr',
      'https://www.exemple.fr/carrieres': 'Candidatures : recrutement&#64;exemple.fr',
      'https://www.exemple.fr/equipe': 'Marc Martin, DSI — dsi [at] exemple.fr',
    },
  })
  const trouvee = await trouverAdressePubliee({ nom: 'Exemple' }, {
    cle: 'k', fetchImplementation, resoudreMx: mxPartout, service: SERVICES_PAR_CIBLAGE.systemes,
  })
  assert.equal(trouvee.email, 'dsi@exemple.fr')
  assert.equal(trouvee.personName, 'Marc Martin')
  assert.equal(trouvee.sourceUrl, 'https://www.exemple.fr/equipe')
  assert.equal('status' in trouvee, false, 'jamais présentée comme vérifiée')
})

test('une redirection qui sort du site officiel invalide la page', async () => {
  const fetchImplementation = async (url) => {
    const adresse = String(url)
    if (adresse.startsWith('https://generativelanguage')) {
      return reponseGemini({ site: 'https://exemple.fr', adresses: [{ email: 'contact@exemple.fr', page: 'https://exemple.fr/contact' }] })
    }
    return page('contact@exemple.fr', 'https://ailleurs.com/contact')
  }
  assert.equal(await trouverAdressePubliee({ nom: 'Exemple' }, { cle: 'k', fetchImplementation, resoudreMx: mxPartout }), null)
})

test('une panne de l’IA remonte comme réessayable quand elle l’est', async () => {
  const fetchImplementation = async () => ({ ok: false, status: 429 })
  await assert.rejects(
    trouverAdressePubliee({ nom: 'Exemple' }, { cle: 'k', fetchImplementation, resoudreMx: mxPartout }),
    (erreur) => erreur.retryable === true,
  )
})

test('OpenAI : clé en en-tête, recherche web demandée, rien de conservé, même relecture', async () => {
  const { url, init } = construireDemandeOpenAI({ nom: 'Atelier Exemple', ville: 'Toulon' }, { cle: 'secret', modele: 'gpt-5-nano' })
  assert.ok(!String(url).includes('secret'))
  assert.equal(init.headers.Authorization, 'Bearer secret')
  const corps = JSON.parse(init.body)
  assert.deepEqual(corps.tools, [{ type: 'web_search' }])
  assert.equal(corps.store, false)
  assert.throws(() => construireDemandeOpenAI({ nom: 'Atelier' }, { cle: '', modele: 'm' }))

  const sortie = (objet) => ({ output: [
    { type: 'web_search_call', status: 'completed' },
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(objet) }] },
  ] })
  assert.deepEqual(lireReponseOpenAI({}), { site: null, adresses: [], portail: null })
  const fetchImplementation = async (adresse) => {
    const cible = String(adresse)
    if (cible === 'https://api.openai.com/v1/responses') {
      return { ok: true, status: 200, json: async () => sortie({
        site: 'https://exemple.fr',
        adresses: [
          { email: 'invente@exemple.fr', page: 'https://exemple.fr/contact', fonction: 'Directeur général' },
          { email: 'contact@exemple.fr', page: 'https://exemple.fr/contact' },
        ],
      }) }
    }
    if (cible === 'https://exemple.fr/contact') return page('Écrivez à contact@exemple.fr', cible)
    return { ok: false, status: 404, headers: { get: () => '' }, text: async () => '' }
  }
  const trouvee = await trouverAdressePubliee({ nom: 'Exemple' }, {
    fournisseur: 'openai', cle: 'k', fetchImplementation, resoudreMx: mxPartout,
  })
  // L'adresse inventée, pourtant mieux classée, n'est pas sur la page.
  assert.equal(trouvee.email, 'contact@exemple.fr')
})
