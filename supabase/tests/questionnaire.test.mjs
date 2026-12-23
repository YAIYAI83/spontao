import assert from 'node:assert/strict'
import { tranchesPour } from '../functions/_shared/ciblage.mjs'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  CODES_NAF_OFFICIELS,
  SECTEURS,
  TRANCHES_AVEC_SALARIES,
  codesDuSecteur,
  codesNafPourSecteurs,
  secteurDuCode,
} from '../functions/_shared/secteurs.mjs'
import {
  FAMILLES,
  NIVEAUX,
  SECTEURS_GENERAUX,
  SOUS_SECTEURS,
  metiersProposes,
  secteursPeuImporte,
  secteursProposes,
} from '../../site/src/donnees/questionnaire.js'
import { buildCompanySearchUrl } from '../functions/_shared/company-search.mjs'

// Ce que ces tests protègent : un code NAF inventé ne filtre rien — l'API le
// refuse, ou pire, il désigne un autre métier. Et un secteur proposé à l'écran
// sans équivalent côté serveur serait ignoré en silence : la personne croirait
// chercher dans le médical et chercherait partout.

const OFFICIELS = new Set(CODES_NAF_OFFICIELS)

test('la liste officielle des codes NAF est bien chargée', () => {
  assert.ok(CODES_NAF_OFFICIELS.length >= 700, `seulement ${CODES_NAF_OFFICIELS.length} codes`)
  for (const code of CODES_NAF_OFFICIELS) assert.match(code, /^\d{2}\.\d{2}[A-Z]$/)
})

test('chaque code écrit à la main est un code officiel', () => {
  for (const [id, secteur] of Object.entries(SECTEURS)) {
    for (const code of [...(secteur.codes ?? []), ...(secteur.exclus ?? [])]) {
      assert.ok(OFFICIELS.has(code), `${id} : ${code} n’existe pas dans la nomenclature officielle`)
    }
  }
})

test('chaque division annoncée existe et chaque secteur donne au moins un code', () => {
  for (const [id, secteur] of Object.entries(SECTEURS)) {
    for (const division of secteur.divisions ?? []) {
      assert.ok(
        CODES_NAF_OFFICIELS.some((code) => code.startsWith(`${division}.`)),
        `${id} : la division ${division} n’a aucun code officiel`,
      )
    }
    assert.ok(codesDuSecteur(id).length > 0, `${id} ne filtrerait rien`)
  }
})

test('une exclusion retire bien le code, et seulement dans son secteur', () => {
  assert.ok(!codesDuSecteur('agroalimentaire').includes('10.71C'), 'la boulangerie artisanale reste exclue')
  assert.ok(codesDuSecteur('agroalimentaire').includes('10.71A'), 'la boulangerie industrielle reste incluse')
  assert.ok(!codesDuSecteur('banque_assurance').includes('64.20Z'), 'les holdings restent exclues')
  assert.ok(codesDuSecteur('sante_medical').includes('46.46Z'), 'le grossiste pharmaceutique fait partie du médical')
})

test('un identifiant forgé n’introduit aucun code', () => {
  assert.deepEqual(codesNafPourSecteurs(['inconnu', '__proto__', 'constructor']), [])
  assert.deepEqual(codesNafPourSecteurs(['sante_medical', 'inconnu']), codesDuSecteur('sante_medical'))
})

test('le secteur d’un résultat se retrouve à partir de son code', () => {
  assert.deepEqual(secteurDuCode('46.46Z', ['industrie', 'sante_medical']), {
    id: 'sante_medical',
    libelle: 'Santé / médical',
  })
  assert.equal(secteurDuCode('46.46Z', ['industrie']), null)
})

test('le site et le serveur parlent des mêmes secteurs, avec les mêmes mots', () => {
  const cotesSite = new Map([
    ...SECTEURS_GENERAUX.map((s) => [s.id, s.libelle]),
    ...Object.entries(SOUS_SECTEURS),
  ])
  for (const [id, libelle] of cotesSite) {
    assert.ok(SECTEURS[id], `${id} est proposé à l’écran mais inconnu du serveur : il serait ignoré`)
    assert.equal(SECTEURS[id].libelle, libelle, `${id} : libellés différents entre écran et serveur`)
  }
  for (const id of Object.keys(SECTEURS)) {
    assert.ok(cotesSite.has(id), `${id} existe côté serveur mais n’est jamais proposé`)
  }
})

test('chaque domaine propose des métiers et des secteurs', () => {
  const ids = new Set()
  for (const famille of FAMILLES) {
    assert.ok(!ids.has(famille.id), `domaine en double : ${famille.id}`)
    ids.add(famille.id)
    assert.match(famille.id, /^[a-z_]{2,40}$/, 'identifiant compatible avec la contrainte de la base')
    assert.ok(famille.metiers.length >= 4, `${famille.id} : trop peu de métiers suggérés`)
    const proposes = secteursProposes([famille.id])
    assert.ok(proposes.length >= 3, `${famille.id} : trop peu de secteurs proposés`)
    for (const s of proposes) assert.ok(SECTEURS[s.id], `${famille.id} propose ${s.id}, inconnu du serveur`)
    if (!famille.transverse) {
      assert.ok(famille.sousSecteurs?.length >= 3, `${famille.id} doit proposer ses sous-secteurs`)
    }
  }
})

test('« commercial dans le médical » : un métier transversal ouvre les secteurs généraux', () => {
  const proposes = secteursProposes(['commerce']).map((s) => s.id)
  assert.ok(proposes.includes('sante_medical'))
  assert.ok(proposes.includes('industrie'))
  assert.ok(!proposes.includes('hopitaux_cliniques'), 'un commercial ne se voit pas proposer les sous-secteurs de la santé')
})

test('un domaine attaché à un secteur propose ses sous-secteurs, pas un garage', () => {
  const proposes = secteursProposes(['sante']).map((s) => s.id)
  assert.deepEqual(proposes, ['hopitaux_cliniques', 'cabinets_sante', 'pharmacies_laboratoires', 'medico_social'])
})

test('« peu importe » ne signifie pas la même chose pour tous les domaines', () => {
  assert.deepEqual(secteursPeuImporte(['commerce']), [], 'transversal : aucun filtre de secteur')
  assert.deepEqual(
    secteursPeuImporte(['sante']),
    ['hopitaux_cliniques', 'cabinets_sante', 'pharmacies_laboratoires', 'medico_social'],
    'propre à un secteur : tous ses sous-secteurs, jamais toute la zone',
  )
  assert.ok(secteursPeuImporte(['sante', 'btp', 'hotellerie']).length <= 12, 'borne de la base respectée')
})

test('les métiers suggérés suivent les domaines choisis', () => {
  assert.ok(metiersProposes(['commerce']).includes('Commercial'))
  assert.ok(!metiersProposes(['commerce']).includes('Aide-soignant'))
  assert.equal(metiersProposes([]).length, 0)
})

test('les niveaux d’études correspondent exactement à la contrainte de la base', () => {
  const migration = readdirSync(fileURLToPath(new URL('../migrations/', import.meta.url)))
    .filter((f) => f.endsWith('.sql'))
    .map((f) => readFileSync(fileURLToPath(new URL(`../migrations/${f}`, import.meta.url)), 'utf8'))
    .join('\n')
  const bloc = migration.slice(migration.indexOf('candidate_profiles_education_level_known check'))
  for (const n of NIVEAUX) assert.ok(bloc.includes(`'${n.id}'`), `niveau ${n.id} absent de la contrainte`)
  assert.match(migration, /cardinality\(sectors\) <= 12/)
  assert.match(migration, /cardinality\(target_roles\) <= 3/)
  assert.match(migration, /cardinality\(job_families\) <= 3/)
})

test('la recherche exclut toujours les structures sans salarié', () => {
  assert.ok(!TRANCHES_AVEC_SALARIES.includes('NN'), 'non employeur')
  assert.ok(!TRANCHES_AVEC_SALARIES.includes('00'), 'zéro salarié')
  assert.deepEqual(tranchesPour(undefined, 'toutes'), [...TRANCHES_AVEC_SALARIES], 'sans métier reconnu : toutes les tranches employeuses')
  const url = buildCompanySearchUrl({
    postalCodes: ['69003'],
    nafCodes: codesNafPourSecteurs(['sante_medical']),
    employeeRanges: TRANCHES_AVEC_SALARIES,
  })
  assert.equal(url.searchParams.get('q'), null, 'aucun mot-clé : le secteur et la zone suffisent')
  assert.equal(url.searchParams.get('tranche_effectif_salarie'), TRANCHES_AVEC_SALARIES.join(','))
  assert.ok(url.searchParams.get('activite_principale').includes('46.46Z'))

  // La logique de recherche vit dans un module partagé par search-companies
  // (les 100 premières) et preparation-worker (les suivantes, quand il élargit) :
  // les deux doivent y passer, sans quoi une recherche élargie échapperait au
  // filtre d'effectif.
  const fonction = readFileSync(
    fileURLToPath(new URL('../functions/search-companies/index.ts', import.meta.url)),
    'utf8',
  )
  const travailleur = readFileSync(
    fileURLToPath(new URL('../functions/_shared/preparation.mjs', import.meta.url)),
    'utf8',
  )
  const module = readFileSync(
    fileURLToPath(new URL('../functions/_shared/recherche-entreprises.mjs', import.meta.url)),
    'utf8',
  )
  for (const appelant of [fonction, travailleur]) {
    assert.match(appelant, /critereDepuisProfil\(/)
    assert.match(appelant, /chercherEntreprises/)
  }
  // Deux chemins, un seul filtre d'effectif possible sur chacun : les tranches
  // avec salariés, ou celles du seuil du métier (tranchesPour n'inclut jamais
  // « 00 » ni « NN », ce que vérifie ciblage.test.mjs).
  assert.match(
    module,
    /employeeRanges: tranchesPour\(ciblage\?\.seuilSecteurs, taille\)/,
    'le filtre d’effectif doit être appliqué à chaque recherche',
  )
  assert.match(module, /employeeRanges: critere\.employeeRanges/, 'le filtre d’effectif doit partir avec chaque requête')
  assert.match(module, /chercherParCiblage\(/, 'le ciblage par métier passe par le module partagé, qui filtre l’effectif')
  assert.match(module, /codesNafPourSecteurs\(secteursChoisis\)/)
})

test('même le pire cas tient dans une adresse raisonnable', () => {
  // Les quatre plus gros secteurs généraux, sur une zone large.
  const plusGros = SECTEURS_GENERAUX.map((s) => s.id)
    .sort((a, b) => codesDuSecteur(b).length - codesDuSecteur(a).length)
    .slice(0, 4)
  const url = buildCompanySearchUrl({
    postalCodes: Array.from({ length: 150 }, (_, i) => String(69000 + i)),
    nafCodes: codesNafPourSecteurs(plusGros),
    employeeRanges: TRANCHES_AVEC_SALARIES,
  })
  assert.ok(url.href.length < 8000, `adresse de ${url.href.length} caractères pour ${plusGros.join(', ')}`)
})
