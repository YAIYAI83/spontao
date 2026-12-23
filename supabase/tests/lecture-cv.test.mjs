import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { composeApplicationDraft } from '../functions/_shared/application-draft.mjs'
import { faitsDuCv, lignesDesMorceaux, lignesDuCv, lignesDuWord } from '../functions/_shared/lecture-cv.mjs'

const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { getDocumentProxy } = await import(pathToFileURL(require.resolve('unpdf')))
const { unzipSync, zipSync, strToU8 } = require('fflate')
const LECTEURS = { ouvrirPdf: getDocumentProxy, dezipper: unzipSync }

// Personne fictive.
const CV = [
  'Camille Exemple', 'camille@exemple.test', '06 00 00 00 00', '12 rue Fictive 83000 Toulon',
  'PROFIL', 'Une personne motivée et vraiment ouf',
  'EXPÉRIENCES PROFESSIONNELLES',
  'Vente en boutique, Magasin Fictif', 'juin 2025 - août 2025', '• Accueil et encaissement',
  'Stage technicien réseaux, Société Fictive', 'janv. 2025 – févr. 2025', '• Câblage de 12 postes',
  'FORMATION', 'BTS SIO option SISR, Lycée Fictif', '2024 - 2026',
  'COMPÉTENCES', 'Systèmes : Windows Server, Linux', 'Active Directory', 'Excel : avancé',
  'LANGUES', 'Anglais B2, Espagnol scolaire',
  "CENTRES D'INTÉRÊT", 'Escalade',
]

test('tire du CV les faits utiles, le métier visé en premier', () => {
  assert.deepEqual(faitsDuCv(CV, { metier: 'administrateur systèmes et réseaux' }), {
    experiences: ['Stage technicien réseaux, Société Fictive', 'Vente en boutique, Magasin Fictif'],
    formation: 'BTS SIO option SISR, Lycée Fictif',
    competences: ['Windows Server', 'Linux', 'Active Directory', 'Excel'],
    langues: ['Anglais B2', 'Espagnol scolaire'],
  })
})

test('comprend une date placée avant l’intitulé, ou sur la même ligne', () => {
  const faits = faitsDuCv([
    'E X P É R I E N C E S', '09/2024 - 06/2025', 'Assistant commercial', 'Société Fictive',
    '2023 - 2024', 'Vente à domicile', 'Diplômes', '2024 : Bac STMG, Lycée Fictif',
  ])
  assert.deepEqual(faits.experiences, ['Assistant commercial', 'Vente à domicile'])
  assert.equal(faits.formation, 'Bac STMG, Lycée Fictif')
})

test('n’écrit que des lignes présentes dans le CV, jamais une coordonnée', () => {
  const faits = faitsDuCv(CV)
  const source = CV.join('\n')
  for (const valeur of [...faits.experiences, faits.formation, ...faits.competences, ...faits.langues]) {
    assert.ok(source.includes(valeur), valeur)
    assert.doesNotMatch(valeur, /@|06 00|83000/)
  }
})

test('écarte une ligne coupée et refuse un CV sans rubrique lisible', () => {
  assert.equal(faitsDuCv(['Expérience', 'Stage dans le service de', '2024']), null)
  assert.equal(faitsDuCv(['Camille Exemple', 'Vente en boutique 2024']), null)
  assert.equal(faitsDuCv([]), null)
})

test('titres aux lettres espacées, date en tête collée, saison, date au milieu d’une mission', () => {
  const faits = faitsDuCv([
    'E X P É R I E N C E S P R O F E S S I O N N E L L E S',
    '2023 – juil. 2025VENTE EN MAGASIN', '- Conseil', '2022', 'Stage en agence', 'Tri de 40 dossiers en 2022 et archivage',
    'Été 2021 : Aide en cuisine', 'L A N G U E S', 'Anglais : B2',
  ])
  assert.deepEqual(faits.experiences, ['Vente en Magasin', 'Stage en agence'])
  assert.deepEqual(faits.langues, ['Anglais B2'])
  assert.deepEqual(faitsDuCv(['Expériences', 'Été 2021 : Aide en cuisine']).experiences, ['Aide en cuisine'])
})

test('sépare la date alignée à droite et recolle les morceaux d’un mot', () => {
  const m = (str, x, y, width) => ({ str, transform: [10, 0, 0, 10, x, y], width, height: 10, hasEOL: false })
  assert.deepEqual(
    lignesDesMorceaux([m('Ven', 50, 700, 18), m('deur', 68, 700, 22), m('2024', 480, 700, 20), m('Magasin', 50, 685, 40)]),
    ['Vendeur', '2024', 'Magasin'],
  )
})

test('lit un PDF et un Word, rien d’un ancien .doc', async () => {
  const pdf = new Uint8Array(readFileSync(new URL('../../site/tests/fixtures/cv-test.pdf', import.meta.url)))
  assert.ok(Array.isArray(await lignesDuCv(pdf, LECTEURS)))
  const xml = `<w:document>${CV.map((l) => `<w:p><w:r><w:t>${l}</w:t></w:r></w:p>`).join('')}</w:document>`
  const lignes = await lignesDuCv(zipSync({ 'word/document.xml': strToU8(xml) }), LECTEURS)
  assert.deepEqual(lignes, CV)
  assert.deepEqual(await lignesDuCv(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), LECTEURS), [])
  assert.deepEqual(lignesDuWord('<w:p><w:t>R&amp;D</w:t><w:tab/><w:t>2024</w:t></w:p>'), ['R&D', '2024'])
})

const PROFIL = {
  candidate: {
    firstName: 'Camille', targetRole: 'administrateur systèmes et réseaux', contract: 'alternance',
    profileSentence: 'serveur capacité vraiment ouf et voilà', availableFrom: 'décembre 2026', skills: ['anglais négocier parler'],
  },
  company: { name: 'Studio Exemple' },
}

test('la lettre suit le CV et laisse de côté le texte du questionnaire', () => {
  const { body, factsUsed } = composeApplicationDraft({ ...PROFIL, cv: faitsDuCv(CV, { metier: 'réseaux' }) })
  assert.match(body, /- Expérience\s: Stage technicien réseaux, Société Fictive ; Vente en boutique/)
  assert.match(body, /- Formation\s: BTS SIO option SISR/)
  assert.doesNotMatch(body, /vraiment ouf|négocier parler|undefined|null/)
  assert.ok(factsUsed.candidate.includes('cv'))
})

test('l’objet suit le CV : recherche, métier, date et diplôme, jamais l’école', () => {
  const objet = (formation, contract = 'alternance') => composeApplicationDraft({
    candidate: { firstName: 'Camille', targetRole: 'assistant comptable', contract, profileSentence: 'Je cherche une première expérience.', availableFrom: 'février 2027', skills: ['Excel'] },
    company: { name: 'Exemple' }, contact: {}, cv: { experiences: ['Stage'], formation, competences: [], langues: [] },
  }).subject
  assert.equal(objet('BTS Comptabilité et gestion, Lycée Fictif'), 'Alternance\u00a0: assistant comptable, dès février 2027 (BTS Comptabilité et gestion)')
  assert.equal(objet('', 'premier_emploi'), 'Premier emploi\u00a0: assistant comptable, dès février 2027')
  assert.equal(objet('D'.repeat(61), 'stage'), 'Stage\u00a0: assistant comptable, dès février 2027')
})

test('sans CV lisible, la lettre du questionnaire est inchangée', () => {
  assert.equal(composeApplicationDraft({ ...PROFIL, cv: null }).body, composeApplicationDraft(PROFIL).body)
  assert.match(composeApplicationDraft(PROFIL).body, /vraiment ouf/)
})
