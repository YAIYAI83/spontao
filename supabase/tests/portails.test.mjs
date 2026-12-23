import assert from 'node:assert/strict'
import test from 'node:test'
import { detecterPortail, estUnPortail } from '../functions/_shared/portails.mjs'
import { chercherSurLeSite } from '../functions/_shared/site-officiel.mjs'
import { chercherAdresse } from '../functions/_shared/cascade-adresses.mjs'
import { lireReponseOpenAI } from '../functions/_shared/adresses-publiees.mjs'

// Un portail classe l'entreprise à part, sans envoi ni facturation. Ce qui
// compte : ne jamais prendre une page ordinaire pour un portail (on perdrait une
// entreprise joignable), et ne jamais payer d'IA pour une entreprise qui a
// déjà dit « postulez sur notre portail ».

const SIREN = '999000003'
const mx = async () => [{ exchange: 'mx', preference: 10 }]
const page = (html, url) => ({ ok: true, status: 200, url, headers: { get: () => 'text/html' }, text: async () => html })
function web(pages) {
  const appels = []
  return {
    appels,
    fetchImplementation: async (url) => {
      appels.push(String(url))
      return pages[url] !== undefined
        ? page(pages[url], String(url))
        : { ok: false, status: 404, headers: { get: () => '' }, text: async () => '' }
    },
  }
}

test('les trois signes d’un portail, du plus sûr au moins sûr', () => {
  const base = 'https://www.exemple.fr/'
  assert.equal(
    detecterPortail('<a href="https://exemple.wd3.myworkdayjobs.com/fr">Offres</a>', base, 'exemple.fr'),
    'https://exemple.wd3.myworkdayjobs.com/fr',
  )
  assert.equal(
    detecterPortail('<a href="https://recrutement.exemple.fr/">Nous rejoindre</a>', base, 'exemple.fr'),
    'https://recrutement.exemple.fr/',
  )
  assert.equal(
    detecterPortail('<a href="/candidature">Postuler en ligne</a>', base, 'exemple.fr'),
    'https://www.exemple.fr/candidature',
  )
})

test('une page ordinaire n’est jamais un portail', () => {
  const base = 'https://www.exemple.fr/'
  assert.equal(detecterPortail('<a href="/contact">Contact</a> <a href="/carrieres">Carrières</a>', base, 'exemple.fr'), null)
  assert.equal(detecterPortail('<a href="https://www.linkedin.com/company/x">LinkedIn</a>', base, 'exemple.fr'), null)
  // Un sous-domaine de recrutement d'une AUTRE entreprise ne compte pas.
  assert.equal(detecterPortail('<a href="https://jobs.autre.fr/">Emplois</a>', base, 'exemple.fr'), null)
  assert.ok(!estUnPortail('https://www.exemple.fr/carrieres', 'exemple.fr'))
  assert.ok(!estUnPortail('javascript:void(0)', 'exemple.fr'))
  assert.ok(estUnPortail('https://careers.smartrecruiters.com/Exemple', 'exemple.fr'))
})

test('l’IA ne peut pas faire classer une entreprise avec une URL quelconque', () => {
  const reponse = (portail) => ({
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ site: 'https://exemple.fr', adresses: [], candidature_en_ligne: portail }) }] }],
  })
  assert.equal(lireReponseOpenAI(reponse('https://exemple.fr/nous-rejoindre')).portail, null)
  assert.equal(lireReponseOpenAI(reponse('https://exemple.teamtailor.com/jobs')).portail, 'https://exemple.teamtailor.com/jobs')
  assert.equal(lireReponseOpenAI(reponse(null)).portail, null)
})

test('le site officiel rend le portail avec ou sans adresse', async () => {
  const sansAdresse = web({
    'https://www.arvandthilor.fr/': 'RCS 999000003 <a href="https://arvandthilor.teamtailor.com/">Rejoignez-nous</a>',
  })
  assert.deepEqual(
    await chercherSurLeSite({ nom: 'ARVAND THILOR', siren: SIREN }, { fetchImplementation: sansAdresse.fetchImplementation, resoudreMx: mx }),
    { site: 'arvandthilor.fr', portail: 'https://arvandthilor.teamtailor.com/' },
  )
})

test('un portail sans adresse arrête la cascade : aucun essai compté, aucune IA payée', async () => {
  const cache = new Map()
  let essais = 0
  const base = {
    lireCache: async (s) => cache.get(s) || null,
    ecrireCache: async (ligne) => { cache.set(ligne.siren, ligne) },
    journaliser: async () => {},
    depenseDuJour: async () => 0,
    appelsGratuitsDuJour: async () => 0,
    recherchesGratuitesRestantes: async () => 0,
    noterEssai: async () => { essais += 1 },
  }
  const { fetchImplementation, appels } = web({
    'https://www.arvandthilor.fr/': 'RCS 999000003 <a href="https://arvandthilor.teamtailor.com/">Rejoignez-nous</a>',
  })
  const deps = {
    base, resoudreMx: mx, fetchImplementation, maintenant: new Date('2026-09-23T22:00:00Z'),
    ia: [{ fournisseur: 'openai', cle: 'k', modele: 'gpt-5-nano', gratuit: false }],
  }
  assert.deepEqual(await chercherAdresse({ nom: 'ARVAND THILOR', siren: SIREN }, deps), { portail: 'https://arvandthilor.teamtailor.com/' })
  assert.equal(essais, 0)
  assert.ok(!appels.some((a) => a.includes('openai')))
  // Le cache retient le portail : la fois suivante, rien n'est relu.
  assert.equal(cache.get(SIREN).portail_url, 'https://arvandthilor.teamtailor.com/')
  appels.length = 0
  assert.deepEqual(await chercherAdresse({ nom: 'ARVAND THILOR', siren: SIREN }, deps), { portail: 'https://arvandthilor.teamtailor.com/' })
  assert.deepEqual(appels, [])
})

test('un essai est compté avant l’IA, un seul par recherche, et son refus arrête tout', async () => {
  let essais = 0
  const base = {
    lireCache: async () => null, ecrireCache: async () => {}, journaliser: async () => {},
    depenseDuJour: async () => 0, appelsGratuitsDuJour: async () => 0, recherchesGratuitesRestantes: async () => 0,
    noterEssai: async () => { essais += 1; if (essais > 1) throw new Error('essais_epuises') },
  }
  const reponseVide = {
    ok: true, status: 200,
    json: async () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"site":null,"adresses":[]}' }] }], usage: {} }),
  }
  const { fetchImplementation } = web({})
  const fetchIa = async (url) => (String(url).includes('openai') ? reponseVide : fetchImplementation(url))
  const deps = {
    base, resoudreMx: mx, fetchImplementation: fetchIa, maintenant: new Date('2026-09-23T22:00:00Z'),
    ia: [{ fournisseur: 'openai', cle: 'k', modele: 'gpt-5-nano', gratuit: false }],
  }
  assert.equal(await chercherAdresse({ nom: 'INCONNUE', siren: '111111111' }, deps), null)
  assert.equal(essais, 1)
  await assert.rejects(chercherAdresse({ nom: 'AUTRE', siren: '222222222' }, deps), /essais_epuises/)
})

test('un fournisseur qui refuse (402) ne compte pas d’essai et ne conclut rien', async () => {
  let essais = 0
  let verifications = 0
  const cache = new Map()
  const base = {
    lireCache: async () => null, ecrireCache: async (l) => { cache.set(l.siren, l) }, journaliser: async () => {},
    depenseDuJour: async () => 0, appelsGratuitsDuJour: async () => 0, recherchesGratuitesRestantes: async () => 0,
    peutEssayer: async () => { verifications += 1 },
    noterEssai: async () => { essais += 1 },
  }
  const { fetchImplementation } = web({})
  const refus = { ok: false, status: 402, json: async () => ({}) }
  const deps = {
    base, resoudreMx: mx, maintenant: new Date('2026-09-23T22:00:00Z'),
    fetchImplementation: async (url) => (String(url).includes('googleapis') ? refus : fetchImplementation(url)),
    ia: [{ fournisseur: 'gemini', cle: 'k', modele: 'gemini-3.1-flash-lite', gratuit: false }],
  }
  await assert.rejects(chercherAdresse({ nom: 'INCONNUE', siren: '333333333' }, deps), /recherche_indisponible/)
  assert.equal(verifications, 1, 'le plafond est vérifié avant l’appel')
  assert.equal(essais, 0, 'aucun essai compté sans réponse')
  assert.equal(cache.size, 0, 'rien au cache négatif : l’entreprise n’a pas eu sa chance')
})
