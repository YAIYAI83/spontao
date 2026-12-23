import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { normalizeCompanySearchResponse } from '../functions/_shared/company-search.mjs'
import {
  caracteristiquesAdresse,
  ordonnerParScore,
  POINTS,
  scoreAdresse,
} from '../functions/_shared/score-adresse.mjs'

// Score d'ordre d'examen (mesure du 08/10/2026) : il note, il n'écarte rien,
// et donne le même résultat quelle que soit la forme sous laquelle
// l'entreprise arrive (résultat brut de l'API, entreprise normalisée, fiche).

// Résultat brut fictif de l'API Recherche d'entreprises, aux seuls champs lus.
const brut = (extra = {}) => ({
  siren: '123456789',
  nom_complet: 'ATELIERS DU SUD',
  nom_raison_sociale: 'ATELIERS DU SUD',
  sigle: null,
  tranche_effectif_salarie: '11',
  activite_principale: '46.69B',
  section_activite_principale: 'G',
  siege: { nom_commercial: null, code_postal: '83000', etat_administratif: 'A' },
  matching_etablissements: [],
  ...extra,
})

test('la taille seule : un niveau par classe, rien quand elle est inconnue', () => {
  const niveau = (tranche) => scoreAdresse(brut({ tranche_effectif_salarie: tranche })).points
  assert.deepEqual(['NN', '00', null, '02', '12', '22', '41', '52'].map(niveau), [0, 0, 0, 1, 2, 3, 4, 5])
})

test('chaque critère rapporte ses points et le détail les explique', () => {
  const r = scoreAdresse(brut({
    nom_complet: 'ATELIERS DU SUD (ADS)',
    sigle: 'ADS',
    tranche_effectif_salarie: '32',
  }))
  // taille 4, marque 2, nom d'usage « ADS » en un mot 1
  assert.equal(r.points, 7)
  assert.deepEqual(r.detail, [
    { critere: 'taille', points: 4 },
    { critere: 'marque', points: POINTS.marque },
    { critere: 'nomCourt', points: POINTS.nomCourt },
  ])
  assert.equal(r.detail.reduce((t, d) => t + d.points, 0), r.points)
})

test('« FRANCE » dans la raison sociale et transport/restauration retirent des points', () => {
  const filiale = caracteristiquesAdresse(brut({ nom_complet: 'NORDWERK FRANCE', nom_raison_sociale: 'NORDWERK FRANCE' }))
  assert.equal(filiale.nomFrance, true)
  assert.equal(caracteristiquesAdresse(brut({ nom_raison_sociale: 'FRANCE-NORDWERK' })).nomFrance, true)
  assert.equal(caracteristiquesAdresse(brut({ nom_raison_sociale: 'FRANCELINE' })).nomFrance, false, 'un mot qui commence par FRANCE ne compte pas')
  assert.equal(scoreAdresse(brut({ nom_raison_sociale: 'NORDWERK FRANCE' })).points, 2 + POINTS.nomFrance)
  for (const [section, attendu] of [['H', true], ['I', true], ['G', false], ['Q', false]]) {
    assert.equal(caracteristiquesAdresse(brut({ section_activite_principale: section })).secteurDifficile, attendu, section)
  }
})

test('sans section, la division NAF décide : 49 à 53, 55 et 56', () => {
  const parNaf = (naf) => caracteristiquesAdresse({ name: 'X', companyActivityCode: naf, companyEmployeeBand: '11' }).secteurDifficile
  assert.deepEqual(['49.41A', '52.29B', '55.10Z', '56.10A', '47.11B', '54.00Z', '62.01Z'].map(parNaf), [true, true, true, true, false, false, false])
})

test('le nom commercial passe avant le sigle, comme dans nom_complet', () => {
  const avecLesDeux = brut({
    nom_complet: 'SOCIETE MEDITERRANEENNE DE NEGOCE (LA MAISON DU CARRELAGE) (SMN)',
    sigle: 'SMN',
    siege: { nom_commercial: 'LA MAISON DU CARRELAGE', code_postal: '83000' },
  })
  const c = caracteristiquesAdresse(avecLesDeux)
  assert.equal(c.marque, true)
  assert.equal(c.nomCourt, false, 'le nom d’usage est le nom commercial, en quatre mots')
})

test('même score pour le brut, l’entreprise normalisée et la fiche par SIREN', () => {
  const cas = [
    brut(),
    brut({ nom_complet: 'ATELIERS DU SUD (ADS)', sigle: 'ADS', tranche_effectif_salarie: '42' }),
    brut({
      nom_complet: 'NORDWERK FRANCE (NORDWERK) (NWF)',
      nom_raison_sociale: 'NORDWERK FRANCE',
      sigle: 'NWF',
      siege: { nom_commercial: 'NORDWERK', code_postal: '83000' },
      activite_principale: '49.41A',
      section_activite_principale: 'H',
    }),
  ]
  for (const resultat of cas) {
    const normalise = normalizeCompanySearchResponse({ results: [resultat] }).companies[0]
    const fiche = {
      siren: resultat.siren,
      nom: resultat.nom_complet,
      sigle: resultat.sigle,
      nomCommercial: resultat.siege?.nom_commercial ?? null,
      naf: resultat.activite_principale,
      tranche: resultat.tranche_effectif_salarie,
    }
    const attendu = scoreAdresse(resultat).points
    assert.equal(scoreAdresse(normalise).points, attendu)
    assert.equal(scoreAdresse(fiche).points, attendu)
  }
})

test('une entrée vide ou illisible vaut zéro, sans erreur', () => {
  for (const vide of [null, undefined, {}, 'texte', 42]) {
    assert.deepEqual(scoreAdresse(vide), { points: 0, detail: [] })
  }
})

test('ordonner ne retire rien, ne modifie pas la liste et garde l’ordre reçu à égalité', () => {
  const liste = [
    { siren: '1', name: 'PETITE SOCIETE DE TRANSPORT', companyEmployeeBand: '11', companyActivityCode: '49.41A' },
    { siren: '2', name: 'ALPHA', companyEmployeeBand: '11', companyActivityCode: '46.69B' },
    { siren: '3', name: 'BETA SERVICES', companyEmployeeBand: '32', companyActivityCode: '46.69B' },
    { siren: '4', name: 'GAMMA', companyEmployeeBand: '11', companyActivityCode: '46.69B' },
  ]
  const copie = structuredClone(liste)
  const ordre = ordonnerParScore(liste).map((e) => e.siren)
  assert.deepEqual(liste, copie)
  // 3 : taille 4 ; 2 et 4 : taille 2 + nom court, à égalité dans l'ordre reçu ;
  // 1 : taille 2 − transport.
  assert.deepEqual(ordre, ['3', '2', '4', '1'])
  assert.deepEqual(ordonnerParScore(null), [])
  assert.deepEqual(ordonnerParScore(liste, { noter: () => 0 }).map((e) => e.siren), ['1', '2', '3', '4'])
})

test('les points sont figés et le module reste pur (Node et Deno)', () => {
  assert.equal(Object.isFrozen(POINTS), true)
  const source = readFileSync(fileURLToPath(new URL('../functions/_shared/score-adresse.mjs', import.meta.url)), 'utf8')
  assert.doesNotMatch(source, /from ['"]node:|\bDeno\.[A-Za-z]/)
  assert.doesNotMatch(source, /\bfetch\(/, 'le score ne lit rien sur le réseau')
})
