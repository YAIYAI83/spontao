import assert from 'node:assert/strict'
import test from 'node:test'
import { ficheParSiren } from '../functions/_shared/company-search.mjs'

const SIREN = '999000003'

// Forme relevée le 01/10/2026 sur recherche-entreprises.api.gouv.fr, réduite ;
// les dirigeants personnes physiques sont fictifs.
const FICHE = {
  results: [{
    siren: SIREN,
    nom_complet: 'ARVAND THILOR SAS (AT SAS)',
    nom_raison_sociale: 'ARVAND THILOR SAS',
    sigle: 'AT SAS',
    activite_principale: '47.71Z',
    categorie_entreprise: 'ETI',
    tranche_effectif_salarie: '42',
    etat_administratif: 'A',
    siege: {
      siret: '99900000304722',
      adresse: '2 B RUE DE VILLIERS 92300 LEVALLOIS-PERRET',
      code_postal: '92300',
      libelle_commune: 'LEVALLOIS-PERRET',
      etat_administratif: 'A',
      liste_enseignes: ['ARVAND THILOR'],
      nom_commercial: null,
    },
    dirigeants: [
      { nom: 'EXEMPLE', prenoms: 'Camille', annee_de_naissance: '1970', date_de_naissance: '1970-01', qualite: 'Président de SAS', nationalite: 'Française', type_dirigeant: 'personne physique' },
      { siren: '111111111', denomination: 'HOLDING EXEMPLE', qualite: 'Directeur Général', type_dirigeant: 'personne morale' },
    ],
    matching_etablissements: [],
  }],
  total_results: 1,
  page: 1,
  per_page: 1,
}

const PAR_NOM_TOULON = {
  results: [
    { siren: '999999999', nom_complet: 'ARVAND THILOR BIS', matching_etablissements: [{ siret: '99999999900011', code_postal: '83000', etat_administratif: 'A' }] },
    {
      siren: SIREN,
      matching_etablissements: [
        { siret: '99900000308210', adresse: 'CENTRE MAYOL 83000 TOULON', code_postal: '83000', libelle_commune: 'TOULON', etat_administratif: 'F', liste_enseignes: ['RIU PARIS'] },
        { siret: '99900000300589', adresse: '82 RUE JEAN JAURES 83000 TOULON', code_postal: '83000', libelle_commune: 'TOULON', etat_administratif: 'A', liste_enseignes: ['Arvand Thilor', 'AT FEMME'] },
      ],
    },
  ],
}

function json(charge, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => charge }
}
function api(reponses) {
  const appels = []
  const fetchImplementation = async (url, init) => {
    const adresse = new URL(String(url))
    appels.push({ adresse, init })
    const reponse = reponses(adresse)
    if (reponse instanceof Error) throw reponse
    return reponse || json({ results: [] })
  }
  return { fetchImplementation, appels }
}

test('fiche : SIREN invalide, aucune requête', async () => {
  const { fetchImplementation, appels } = api(() => json(FICHE))
  for (const siren of ['', '12345678', '1234567890', 'abcdefghi', null, '999000003" OR 1']) {
    assert.equal(await ficheParSiren(siren, { fetchImplementation }), null)
  }
  assert.equal(appels.length, 0)
  assert.equal((await ficheParSiren('999 000 003', { fetchImplementation })).siren, SIREN)
})

test('fiche : noms, dirigeants sans date de naissance, siège, taille', async () => {
  const { fetchImplementation, appels } = api(() => json(FICHE))
  const fiche = await ficheParSiren(SIREN, { fetchImplementation })
  assert.equal(appels.length, 1)
  assert.equal(appels[0].adresse.origin + appels[0].adresse.pathname, 'https://recherche-entreprises.api.gouv.fr/search')
  assert.equal(appels[0].adresse.searchParams.get('q'), SIREN)
  assert.equal(appels[0].adresse.searchParams.get('per_page'), '1')
  assert.equal(fiche.nom, 'ARVAND THILOR SAS (AT SAS)')
  assert.equal(fiche.sigle, 'AT SAS')
  assert.equal(fiche.nomCommercial, null)
  assert.deepEqual(fiche.enseignes, ['ARVAND THILOR'])
  assert.deepEqual(fiche.dirigeants, [
    { type: 'personne', prenoms: 'Camille', nom: 'EXEMPLE', qualite: 'Président de SAS', siren: null },
    { type: 'morale', prenoms: null, nom: 'HOLDING EXEMPLE', qualite: 'Directeur Général', siren: '111111111' },
  ])
  assert.deepEqual(fiche.siege, { siret: '99900000304722', codePostal: '92300', commune: 'LEVALLOIS-PERRET', adresse: '2 B RUE DE VILLIERS 92300 LEVALLOIS-PERRET' })
  assert.equal(fiche.etablissement, null)
  assert.equal(fiche.naf, '47.71Z')
  assert.equal(fiche.tranche, '42')
  assert.equal(fiche.categorie, 'ETI')
  assert.equal(fiche.sourceUrl, `https://annuaire-entreprises.data.gouv.fr/entreprise/${SIREN}`)
})

test('fiche : code postal du siège, pas de seconde requête', async () => {
  const { fetchImplementation, appels } = api(() => json(FICHE))
  const fiche = await ficheParSiren(SIREN, { fetchImplementation, codePostal: '92300' })
  assert.equal(appels.length, 1)
  assert.equal(fiche.etablissement.siret, '99900000304722')
})

test('fiche : établissement ouvert du code postal, retrouvé par le nom ; enseignes réunies sans doublon', async () => {
  const { fetchImplementation, appels } = api((adresse) => (adresse.searchParams.get('q') === SIREN ? json(FICHE) : json(PAR_NOM_TOULON)))
  const fiche = await ficheParSiren(SIREN, { fetchImplementation, codePostal: '83000' })
  assert.equal(appels.length, 2)
  // Une recherche par SIREN ne remplit jamais matching_etablissements : le
  // code postal ne part qu'avec le nom, sans le sigle entre parenthèses.
  assert.equal(appels[0].adresse.searchParams.get('code_postal'), null)
  assert.equal(appels[1].adresse.searchParams.get('q'), 'ARVAND THILOR SAS')
  assert.equal(appels[1].adresse.searchParams.get('code_postal'), '83000')
  assert.deepEqual(fiche.etablissement, { siret: '99900000300589', codePostal: '83000', commune: 'TOULON', adresse: '82 RUE JEAN JAURES 83000 TOULON' })
  assert.deepEqual(fiche.enseignes, ['ARVAND THILOR', 'RIU PARIS', 'AT FEMME'])
})

test('fiche : seul un établissement fermé dans la ville, aucun établissement retenu', async () => {
  const fermes = structuredClone(PAR_NOM_TOULON)
  fermes.results[1].matching_etablissements.pop()
  const { fetchImplementation } = api((adresse) => (adresse.searchParams.get('q') === SIREN ? json(FICHE) : json(fermes)))
  const fiche = await ficheParSiren(SIREN, { fetchImplementation, codePostal: '83000' })
  assert.equal(fiche.etablissement, null)
  assert.equal(fiche.siege.codePostal, '92300')
})

test('fiche : la seconde requête en panne laisse la fiche intacte, établissement incertain', async () => {
  for (const panne of [json({}, 503), json({}, 429), new Error('réseau coupé')]) {
    const { fetchImplementation, appels } = api((adresse) => (adresse.searchParams.get('q') === SIREN ? json(FICHE) : panne))
    const fiche = await ficheParSiren(SIREN, { fetchImplementation, codePostal: '83000' })
    assert.equal(appels.length, 2)
    assert.equal(fiche.nom, 'ARVAND THILOR SAS (AT SAS)')
    assert.equal(fiche.etablissement, null)
    // « inconnu, à réessayer », pas « aucun établissement ici ».
    assert.equal(fiche.etablissementIncertain, true)
  }
})

test('fiche : absence prouvée ou sans objet, jamais incertaine', async () => {
  const fermes = structuredClone(PAR_NOM_TOULON)
  fermes.results[1].matching_etablissements.pop()
  const reponses = (adresse) => (adresse.searchParams.get('q') === SIREN ? json(FICHE) : json(fermes))
  assert.equal((await ficheParSiren(SIREN, { ...api(reponses), codePostal: '83000' })).etablissementIncertain, false)
  assert.equal((await ficheParSiren(SIREN, { ...api(reponses), codePostal: '92300' })).etablissementIncertain, false)
  assert.equal((await ficheParSiren(SIREN, api(reponses))).etablissementIncertain, false)
  // Code postal invalide : ignoré, aucune seconde requête.
  for (const codePostal of ['8300', '830000', '83 000', 'ABCDE']) {
    const { fetchImplementation, appels } = api(reponses)
    const fiche = await ficheParSiren(SIREN, { fetchImplementation, codePostal })
    assert.equal(appels.length, 1, codePostal)
    assert.equal(fiche.etablissement, null)
    assert.equal(fiche.etablissementIncertain, false)
  }
  // Nom trop court pour une recherche : l'absence n'est pas prouvée.
  const court = structuredClone(FICHE)
  court.results[0].nom_raison_sociale = 'AB'
  court.results[0].nom_complet = 'AB'
  const { fetchImplementation, appels } = api(() => json(court))
  assert.equal((await ficheParSiren(SIREN, { fetchImplementation, codePostal: '83000' })).etablissementIncertain, true)
  assert.equal(appels.length, 1)
})

test('fiche : introuvable ou autre SIREN renvoyé, null', async () => {
  assert.equal(await ficheParSiren(SIREN, api(() => json({ results: [] }))), null)
  assert.equal(await ficheParSiren(SIREN, api(() => json({ results: [{ ...FICHE.results[0], siren: '380622333' }] }))), null)
  assert.equal(await ficheParSiren(SIREN, api(() => json({}))), null)
})

test('fiche : 429 et 5xx à réessayer, 400 non', async () => {
  for (const [status, retryable] of [[429, true], [502, true], [400, false]]) {
    await assert.rejects(
      ficheParSiren(SIREN, api(() => json({}, status))),
      (erreur) => erreur.message === `company_search_failed:${status}` && erreur.retryable === retryable,
    )
  }
})
