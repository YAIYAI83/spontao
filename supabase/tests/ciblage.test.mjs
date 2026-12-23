import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CIBLAGES,
  GROUPES,
  LIBELLES_TRANCHES,
  chercherParCiblage,
  alternerTailles,
  ciblageDesMetiers,
  ciblagePour,
  codesDuBassin,
  entrelacer,
  raisonCiblage,
  retenirSiteLocal,
  tranchesDes,
} from '../functions/_shared/ciblage.mjs'
import { CODES_NAF_OFFICIELS } from '../functions/_shared/secteurs.mjs'
import { FAMILLES } from '../../site/src/donnees/questionnaire.js'

test('chaque groupe de cibles n’utilise que des codes NAF officiels, et au moins un', () => {
  for (const [id, groupe] of Object.entries(GROUPES)) {
    assert.ok(groupe.codes.length > 0, `${id} est vide`)
    for (const code of groupe.codes) {
      assert.ok(CODES_NAF_OFFICIELS.includes(code), `${id} : ${code} n’est pas un code officiel`)
    }
  }
})

test('les boutiques, les pompes funèbres et les holdings ne sont jamais des cibles', () => {
  const toutes = new Set(Object.values(GROUPES).flatMap((groupe) => groupe.codes))
  // 96.03Z pompes funèbres, 64.20Z holdings. Le commerce de détail n'est une
  // cible que pour la vente en boutique.
  assert.ok(!toutes.has('96.03Z'))
  assert.ok(!toutes.has('64.20Z'))
  // 77.40Z : têtes de réseaux de franchise (Carrefour Proximité), pas des loueurs.
  assert.ok(!toutes.has('77.40Z'))
  for (const [id, ciblage] of Object.entries(CIBLAGES)) {
    if (id === 'vente_boutique') continue
    for (const unBassin of ciblage.bassins) {
      assert.ok(!unBassin.groupes.includes('commerce_detail'), `${id} vise le commerce de détail`)
    }
  }
})

test('chaque bassin est bien formé', () => {
  for (const [id, ciblage] of Object.entries(CIBLAGES)) {
    assert.ok(ciblage.bassins.length > 0, id)
    tranchesDes(ciblage.seuilSecteurs)
    for (const unBassin of ciblage.bassins) {
      for (const groupe of unBassin.groupes) assert.ok(Object.hasOwn(GROUPES, groupe), `${id} : ${groupe}`)
      assert.ok(Number.isInteger(unBassin.pages) && unBassin.pages >= 1 && unBassin.pages <= 4, id)
      assert.ok(tranchesDes(unBassin.seuil).length > 0, id)
      assert.ok(codesDuBassin(unBassin).length > 0, id)
    }
  }
})

test('chaque métier proposé par le questionnaire d’un domaine transversal a son ciblage', () => {
  for (const famille of FAMILLES.filter((f) => f.transverse)) {
    for (const metier of famille.metiers) {
      const ciblage = ciblagePour({ metiers: [metier], familles: [famille.id] })
      assert.ok(ciblage, `${metier} n’a pas de ciblage`)
      // Le métier lui-même doit être reconnu, pas seulement son domaine.
      assert.ok(ciblagePour({ metiers: [metier] }), `${metier} n’est reconnu que par son domaine`)
    }
    assert.ok(ciblagePour({ familles: [famille.id] }), `${famille.id} n’a pas de ciblage par défaut`)
  }
})

test('le ciblage suit le métier, et retombe sur le domaine pour un métier tapé librement', () => {
  assert.equal(ciblagePour({ metiers: ['Administrateur systèmes et réseaux'] }).id, 'systemes')
  assert.equal(ciblagePour({ metiers: ['administrateur  SYSTEMES et réseaux'] }).id, 'systemes')
  assert.equal(ciblagePour({ metiers: ['Chargé d’affaires'] }).id, 'vente_entreprises')
  assert.equal(ciblagePour({ metiers: ['Chargé de clientèle bancaire'] }).id, 'banque')
  assert.equal(ciblagePour({ metiers: ['Pentesteur'], familles: ['numerique'] }).id, 'systemes')
  assert.equal(ciblagePour({ metiers: ['Pentesteur'], familles: ['__proto__'] }), null)
  assert.equal(ciblagePour({}), null)
})

test('administrateur systèmes : les ESN dès 10 salariés, les autres dès 50 sur le site', () => {
  const [esn, internes] = CIBLAGES.systemes.bassins
  assert.equal(esn.seuil, '11')
  assert.equal(esn.local, false)
  assert.ok(esn.groupes.includes('services_informatiques'))
  assert.equal(internes.seuil, '21')
  assert.equal(internes.local, true)
  for (const groupe of ['hopitaux', 'recherche', 'construction_transport', 'electronique', 'telecoms']) {
    assert.ok(internes.groupes.includes(groupe), groupe)
  }
})

test('tranchesDes part du seuil et refuse une tranche inconnue', () => {
  assert.deepEqual(tranchesDes('42'), ['42', '51', '52', '53'])
  assert.ok(!tranchesDes('01').includes('00'))
  assert.ok(!tranchesDes('01').includes('NN'))
  assert.throws(() => tranchesDes('NN'))
  for (const tranche of tranchesDes('01')) assert.ok(LIBELLES_TRANCHES[tranche], tranche)
})

test('le site local doit être prouvé : taille du site, ou siège dans la zone', () => {
  const zone = ['83000', '83200']
  // Agence de 6 à 9 salariés d'un grand groupe : écartée.
  assert.equal(retenirSiteLocal({ siteEmployeeBand: '03', siegePostalCode: '75009' }, '21', zone), null)
  // Site de 250 à 499 salariés : gardé, par sa taille.
  assert.equal(retenirSiteLocal({ siteEmployeeBand: '32', siegePostalCode: '75009' }, '21', zone), 'site')
  // Taille du site non déclarée, siège ailleurs : rien ne prouve une équipe.
  assert.equal(retenirSiteLocal({ siteEmployeeBand: 'NN', siegePostalCode: '75009' }, '21', zone), null)
  assert.equal(retenirSiteLocal({ siteEmployeeBand: null, siegePostalCode: null }, '21', zone), null)
  // Taille non déclarée, siège dans la zone : gardé, par le siège.
  assert.equal(retenirSiteLocal({ siteEmployeeBand: 'NN', siegePostalCode: '83200' }, '21', zone), 'siege')
  // Recherche nationale : aucune zone, donc aucune preuve par le siège.
  assert.equal(retenirSiteLocal({ siteEmployeeBand: null, siegePostalCode: '83200' }, '21', []), null)
})

test('l’explication ne dit que ce que le registre déclare', () => {
  assert.equal(
    raisonCiblage({ groupe: 'Industrie', tranche: '53', trancheSite: '51', preuve: 'site', ville: 'TOULON' }),
    'Industrie, site de 2 000 à 4 999 salariés, à TOULON.',
  )
  assert.equal(
    raisonCiblage({ groupe: 'Hôpitaux, cliniques et laboratoires', tranche: '42', trancheSite: 'NN', preuve: 'siege', ville: 'HYERES' }),
    'Hôpitaux, cliniques et laboratoires, 1 000 à 1 999 salariés, siège dans ta zone, à HYERES.',
  )
  assert.equal(
    raisonCiblage({ groupe: 'Services informatiques et infogérance', tranche: '11', ville: 'TOULON' }),
    'Services informatiques et infogérance, 10 à 19 salariés, à TOULON.',
  )
  assert.equal(raisonCiblage({ groupe: null, tranche: 'NN', ville: null }), 'Entreprise employeuse.')
})

test('entrelacer alterne les bassins et retire les doublons', () => {
  const a = [{ siren: '1' }, { siren: '2' }, { siren: '3' }]
  const b = [{ siren: '9' }, { siren: '2' }]
  assert.deepEqual(entrelacer([a, b]).map((e) => e.siren), ['1', '9', '2', '3'])
  assert.deepEqual(entrelacer([]), [])
})

test('chercherParCiblage filtre les bassins locaux, interroge chaque groupe à part et plafonne à 100', async () => {
  const appels = []
  const chercher = async (entree, options) => {
    appels.push({ codes: entree.nafCodes, tranches: entree.employeeRanges, pages: options.pages })
    const hopital = entree.nafCodes.includes('86.10Z')
    const esn = entree.nafCodes.includes('62.02A')
    const entreprises = esn
      ? Array.from({ length: 50 }, (_, i) => ({ siren: `1${String(i).padStart(8, '0')}`, activityCode: '62.02A', companyEmployeeBand: '11' }))
      : hopital
        ? [
            { siren: '200000001', activityCode: '86.10Z', siteEmployeeBand: '32', siegePostalCode: '75012' },
            { siren: '200000002', activityCode: '86.10Z', siteEmployeeBand: '03', siegePostalCode: '75012' },
            { siren: '200000003', activityCode: '86.10Z', siteEmployeeBand: 'NN', siegePostalCode: '83000' },
          ]
        : []
    return { companies: entreprises, totalResults: entreprises.length, pageCount: 1 }
  }
  const resultat = await chercherParCiblage({ ciblage: CIBLAGES.systemes, postalCodes: ['83000'], chercher })

  // Le bassin ESN en une requête ; le bassin local, une requête par groupe.
  const [esn, internes] = CIBLAGES.systemes.bassins
  assert.equal(appels.length, 1 + internes.groupes.length)
  assert.ok(appels.every((appel) => appel.tranches.length > 0))
  assert.deepEqual(appels.find((appel) => appel.codes.includes('62.02A')).tranches, tranchesDes(esn.seuil))

  const sirens = resultat.companies.map((e) => e.siren)
  assert.ok(sirens.includes('200000001'), 'site de 250 à 499 salariés gardé')
  assert.ok(!sirens.includes('200000002'), 'agence de 6 à 9 salariés écartée')
  assert.ok(sirens.includes('200000003'), 'siège dans la zone gardé')
  assert.equal(resultat.preuveParSiren.get('200000001'), 'site')
  assert.equal(resultat.preuveParSiren.get('200000003'), 'siege')
  assert.equal(resultat.groupeParSiren.get('200000001'), 'Hôpitaux, cliniques et laboratoires')
  assert.equal(new Set(sirens).size, sirens.length)
  assert.ok(sirens.length <= 100)
  // Les deux bassins alternent : un hôpital arrive dès le début de la liste.
  assert.ok(sirens.indexOf('200000001') < 3)
})

test('un site déclaré trop petit est écarté, même hors bassin local', async () => {
  const chercher = async (entree) => ({
    companies: entree.nafCodes.includes('62.02A')
      ? [
          { siren: '300000001', activityCode: '62.02A', siteEmployeeBand: '02', siegePostalCode: '75008' },
          { siren: '300000002', activityCode: '62.02A', siteEmployeeBand: '12', siegePostalCode: '75008' },
          { siren: '300000003', activityCode: '62.02A', siteEmployeeBand: 'NN', siegePostalCode: '75008' },
        ]
      : [],
    totalResults: 3,
    pageCount: 1,
  })
  const { companies } = await chercherParCiblage({ ciblage: CIBLAGES.systemes, postalCodes: ['83000'], chercher })
  const sirens = companies.map((e) => e.siren)
  assert.ok(!sirens.includes('300000001'), 'agence de 3 à 5 salariés écartée')
  assert.ok(sirens.includes('300000002'), 'site de 20 à 49 salariés gardé')
  assert.ok(sirens.includes('300000003'), 'taille du site non déclarée : à vérifier, pas écartée')
})

test('une saturation passagère de l’API est retentée une fois, une vraie erreur remonte', async () => {
  let appels = 0
  const capricieuse = async () => {
    appels += 1
    if (appels === 1) throw Object.assign(new Error('company_search_failed:429'), { retryable: true })
    return { companies: [], totalResults: 0, pageCount: 1 }
  }
  const unSeul = { bassins: [{ groupes: ['services_informatiques'], seuil: '11', pages: 1, local: false }] }
  await chercherParCiblage({ ciblage: unSeul, postalCodes: [], chercher: capricieuse, attente: 0 })
  assert.equal(appels, 2)

  const cassee = async () => { throw Object.assign(new Error('company_search_failed:400'), { retryable: false }) }
  await assert.rejects(chercherParCiblage({ ciblage: unSeul, postalCodes: [], chercher: cassee, attente: 0 }))
})

test('conseiller de vente : des boutiques et des concessions, pas des ateliers', () => {
  const groupes = CIBLAGES.vente_boutique.bassins.flatMap((unBassin) => unBassin.groupes)
  assert.ok(groupes.includes('commerce_detail'))
  assert.ok(!groupes.includes('automobile'), 'Norauto, Carglass et Euromaster ne vendent pas en boutique')
  assert.ok(!GROUPES.concessions.codes.includes('45.32Z'))
})

test('tous les métiers choisis comptent, dans l’ordre donné, sans relire un groupe', () => {
  const deux = ciblageDesMetiers({ metiers: ['Commercial', 'Conseiller de vente'] })
  assert.equal(deux.id, 'vente_entreprises')
  assert.deepEqual(deux.ids, ['vente_entreprises', 'vente_boutique'])
  const groupes = deux.bassins.flatMap((unBassin) => unBassin.groupes)
  assert.ok(groupes.includes('grossistes') && groupes.includes('commerce_detail'))
  // Le détail arrive dès le deuxième bassin, pas après tous ceux du premier métier.
  assert.ok(deux.bassins[1].groupes.includes('commerce_detail'))
  assert.equal(deux.seuilSecteurs, '02')
  // Deux métiers du même ciblage, ou un seul reconnu : rien ne change.
  assert.deepEqual(ciblageDesMetiers({ metiers: ['Commercial', 'Business developer'] }), ciblagePour({ metiers: ['Commercial'] }))
  assert.deepEqual(ciblageDesMetiers({ metiers: ['Pentesteur'], familles: ['numerique'] }), ciblagePour({ familles: ['numerique'] }))
  assert.equal(ciblageDesMetiers({}), null)
})

test('un groupe n’est redemandé que si les conditions du second métier sont plus larges', () => {
  // Contrôle de gestion : industrie dès 100 salariés sur le site ; comptabilité : dès 20.
  // Approvisionneur et acheteur visent les mêmes grossistes, au même seuil.
  const { bassins } = ciblageDesMetiers({ metiers: ['Contrôleur de gestion', 'Comptable'] })
  assert.equal(bassins.filter((unBassin) => unBassin.groupes.includes('chimie')).length, 2)
  const inverse = ciblageDesMetiers({ metiers: ['Approvisionneur', 'Acheteur'] })
  assert.equal(inverse.bassins.filter((unBassin) => unBassin.groupes.includes('grossistes')).length, 1)
})

test('petites et grandes entreprises alternent, une taille inconnue n’est pas dite petite', () => {
  const liste = [['a', '53'], ['b', '42'], ['c', 'NN'], ['d', '12'], ['e', '31'], ['f', null]]
    .map(([siren, companyEmployeeBand]) => ({ siren, companyEmployeeBand }))
  assert.deepEqual(alternerTailles(liste).map((e) => e.siren), ['d', 'a', 'e', 'b', 'c', 'f'])
  assert.deepEqual(alternerTailles([]), [])
})

test('partiel : un groupe muet ne fait pas perdre les autres, une panne totale se dit', async () => {
  const deux = { bassins: [{ groupes: ['services_informatiques', 'telecoms'].filter((id) => GROUPES[id]).concat(Object.keys(GROUPES)).slice(0, 2), seuil: '11', pages: 1, local: false }] }
  const panne = () => Object.assign(new Error('company_search_failed:502'), { retryable: true })
  const muets = GROUPES[deux.bassins[0].groupes[0]].codes
  const chercher = async ({ nafCodes }) => {
    if (nafCodes === muets) throw panne()
    return { companies: [{ siren: '300000009', companyEmployeeBand: '12' }], totalResults: 1, pageCount: 1 }
  }
  const options = { ciblage: deux, postalCodes: [], attente: 0 }
  const lu = await chercherParCiblage({ ...options, chercher, partiel: true })
  assert.equal(lu.companies.length, 1)
  assert.equal(lu.groupesManquants, 1)
  await assert.rejects(chercherParCiblage({ ...options, chercher }), /502/)
  await assert.rejects(chercherParCiblage({ ...options, chercher: async () => { throw panne() }, partiel: true }), /502/)
})
