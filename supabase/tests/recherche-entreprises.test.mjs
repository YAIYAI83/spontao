import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { CIBLAGES, tranchesDes } from '../functions/_shared/ciblage.mjs'
import { buildCompanySearchUrl } from '../functions/_shared/company-search.mjs'
import {
  chercherEntreprises,
  critereDepuisProfil,
  entreeAjout,
  ligneSociete,
  liensRecherche,
  lirePages,
  PAGE_DE_REPRISE,
  PAGE_MAX,
  raisonEntreprise,
  rayonSuivant,
  scoreDeLEntreprise,
} from '../functions/_shared/recherche-entreprises.mjs'
import { codesNafPourSecteurs, TRANCHES_AVEC_SALARIES } from '../functions/_shared/secteurs.mjs'

// La recherche d'entreprises partagée par search-companies (les 100
// premières) et le travailleur de préparation (les suivantes) : une recherche
// élargie doit rester la même recherche — même métier, même taille, jamais une
// structure sans salarié — et ne jamais dépasser 50 km.

const ancien = { target_role: 'Assistant comptable', preferred_sector: 'BTP', city: 'Lyon', radius_km: 10 }
const parSecteurs = { job_families: ['gestion'], target_roles: ['Comptable'], sectors: ['sante_medical'], city: 'Lyon', radius_km: 25 }
const parMetier = { job_families: ['numerique'], target_roles: ['Administrateur systèmes et réseaux'], sectors: [], city: 'Toulon', radius_km: 25 }

const entreprise = (siren, extra = {}) => ({
  siren: String(siren),
  name: `Société ${siren}`,
  activityCode: '86.10Z',
  address: '1 rue de la Paix 69002 Lyon',
  postalCode: '69002',
  city: 'Lyon',
  companyEmployeeBand: '22',
  siteEmployeeBand: '22',
  siegePostalCode: '69002',
  sourceUrl: `https://annuaire-entreprises.data.gouv.fr/entreprise/${siren}`,
  sourceCheckedAt: '2026-10-02T08:00:00.000Z',
  ...extra,
})

// Une API simulée : `total` résultats par requête, pages de 25, SIREN tirés
// de la page et des codes demandés pour rester distincts d'une requête à l'autre.
function api(total, { erreur = null } = {}) {
  const appels = []
  const lire = async (entree) => {
    appels.push(entree)
    if (erreur) throw erreur
    // L'URL doit rester constructible : la même validation que l'API réelle.
    buildCompanySearchUrl(entree)
    const debut = (entree.page - 1) * 25
    const nombre = Math.max(0, Math.min(25, total - debut))
    const graine = (entree.nafCodes || []).join('').length % 90
    return {
      companies: Array.from({ length: nombre }, (_, i) => entreprise(100000000 + graine * 1_000_000 + debut + i)),
      totalResults: total,
    }
  }
  return { lire, appels }
}

test('les rayons s’élargissent 10 → 25 → 50, jamais au-delà', () => {
  assert.equal(rayonSuivant(10), 25)
  assert.equal(rayonSuivant(25), 50)
  assert.equal(rayonSuivant(50), null)
  assert.equal(rayonSuivant(null), null)
  assert.equal(rayonSuivant(100), null)
  assert.equal(PAGE_DE_REPRISE, 5, 'les pages 1 à 4 sont celles de search-companies (page_suivante par défaut en base)')
})

test('le critère d’un profil : texte libre, secteurs ou ciblage, toujours des entreprises employeuses', () => {
  const texte = critereDepuisProfil(ancien)
  assert.equal(texte.issuDuQuestionnaire, false)
  assert.equal(texte.query, 'Assistant comptable BTP')
  assert.deepEqual(texte.employeeRanges, TRANCHES_AVEC_SALARIES)
  assert.equal(texte.parBassins, false)

  const secteurs = critereDepuisProfil(parSecteurs)
  assert.equal(secteurs.query, '', 'aucun mot-clé : le secteur et la zone suffisent')
  assert.deepEqual(secteurs.nafCodes, codesNafPourSecteurs(['sante_medical']))
  assert.equal(secteurs.parBassins, false)
  assert.deepEqual(secteurs.employeeRanges, tranchesDes(secteurs.ciblage.seuilSecteurs))

  const metier = critereDepuisProfil(parMetier)
  assert.equal(metier.parBassins, true)
  assert.equal(metier.ciblage.id, 'systemes')

  for (const critere of [texte, secteurs, metier]) {
    assert.ok(!critere.employeeRanges.includes('00') && !critere.employeeRanges.includes('NN'), 'jamais sans salarié')
  }
  assert.throws(() => critereDepuisProfil({ ...parSecteurs, sectors: ['inconnu'] }), /sectors_unknown/)
})

test('la raison est un fait du registre : secteur déclaré, taille, ville', () => {
  const lyon = entreprise(123456789)
  assert.equal(raisonEntreprise(critereDepuisProfil(ancien), lyon), 'Établissement actif repéré pour « Assistant comptable BTP » à Lyon.')
  assert.equal(raisonEntreprise(critereDepuisProfil(parSecteurs), lyon), 'Entreprise employeuse du secteur « Santé / médical » à Lyon.')
  assert.equal(
    raisonEntreprise(critereDepuisProfil(parSecteurs), { ...lyon, activityCode: '01.11Z', city: null }),
    'Entreprise employeuse de ta zone.',
  )
  assert.equal(
    raisonEntreprise(critereDepuisProfil(parMetier), lyon, { groupe: 'Hôpitaux, cliniques et laboratoires', preuve: 'site' }),
    'Hôpitaux, cliniques et laboratoires, site de 100 à 199 salariés, à Lyon.',
  )
})

test('lirePages : la première lue donne le total, les suivantes ne dépassent jamais la dernière', async () => {
  const petite = api(60)
  const lu = await lirePages({ query: 'x y z', postalCodes: ['69002'] }, { pageDebut: 1, pages: 4, lire: petite.lire })
  assert.deepEqual(petite.appels.map((a) => a.page), [1, 2, 3])
  assert.ok(petite.appels.every((a) => a.perPage === 25))
  assert.equal(lu.companies.length, 60)
  assert.equal(lu.pagesLues, 3)
  assert.equal(lu.pageSuivante, 4)
  assert.equal(lu.epuise, true)

  const grande = api(1000)
  const suite = await lirePages({ query: 'x y z' }, { pageDebut: 5, pages: 4, lire: grande.lire })
  assert.deepEqual(grande.appels.map((a) => a.page), [5, 6, 7, 8])
  assert.equal(suite.pageSuivante, 9)
  assert.equal(suite.epuise, false)
  assert.equal(new Set(suite.companies.map((c) => c.siren)).size, 100)

  // Au-delà de la dernière page : une seule requête, zone épuisée à ce rayon.
  const finie = api(80)
  const vide = await lirePages({ query: 'x y z' }, { pageDebut: 5, pages: 4, lire: finie.lire })
  assert.deepEqual(finie.appels.map((a) => a.page), [5])
  assert.equal(vide.companies.length, 0)
  assert.equal(vide.epuise, true)

  // Au-delà de ce que l'API sert : aucune requête.
  const jamais = api(1_000_000)
  const hors = await lirePages({ query: 'x y z' }, { pageDebut: PAGE_MAX + 1, pages: 4, lire: jamais.lire })
  assert.equal(jamais.appels.length, 0)
  assert.equal(hors.epuise, true)

  await assert.rejects(lirePages({ query: 'x y z' }, { pageDebut: 0, lire: grande.lire }), /page_invalide/)
  await assert.rejects(lirePages({ query: 'x y z' }, { pages: 5, lire: grande.lire }), /pages_invalides/)
})

test('secteurs : les pages suivantes gardent les codes NAF, la zone et le filtre d’effectif', async () => {
  const critere = critereDepuisProfil(parSecteurs)
  const { lire, appels } = api(500)
  const premieres = await chercherEntreprises(critere, { postalCodes: ['69002', '69003'], pageDebut: 1, lire })
  assert.equal(premieres.entreprises.length, 100)
  assert.equal(premieres.pageSuivante, 5)
  assert.equal(premieres.epuise, false)
  const suivantes = await chercherEntreprises(critere, { postalCodes: ['69002', '69003', '69100'], pageDebut: premieres.pageSuivante, lire })
  assert.deepEqual(appels.map((a) => a.page), [1, 2, 3, 4, 5, 6, 7, 8])
  for (const appel of appels) {
    assert.deepEqual(appel.nafCodes, codesNafPourSecteurs(['sante_medical']))
    assert.deepEqual(appel.employeeRanges, critere.employeeRanges)
    assert.equal(appel.query, '')
  }
  assert.deepEqual(appels.at(-1).postalCodes, ['69002', '69003', '69100'], 'le rayon élargi part avec ses codes postaux')
  assert.ok(suivantes.entreprises.every((e) => e.raison === 'Entreprise employeuse du secteur « Santé / médical » à Lyon.'))
  assert.equal(suivantes.pageSuivante, 9)
})

test('ciblage : premier passage comme search-companies, puis un tour = la page suivante de chaque groupe', async () => {
  const critere = critereDepuisProfil(parMetier)
  const [esn, internes] = CIBLAGES.systemes.bassins
  const groupes = esn.groupes.length + internes.groupes.length
  const { lire, appels } = api(60)
  const premier = await chercherEntreprises(critere, { postalCodes: ['83000'], pageDebut: 1, lire, attente: 0 })
  // Bassin ESN : 2 pages par groupe (60 résultats → 3 pages disponibles) ;
  // bassin local à plus de quatre groupes : 1 page chacun.
  assert.equal(appels.length, esn.groupes.length * 2 + internes.groupes.length)
  assert.equal(premier.pageSuivante, PAGE_DE_REPRISE)
  assert.equal(premier.epuise, false)
  assert.ok(premier.entreprises.length <= 100)
  assert.ok(premier.entreprises.every((e) => typeof e.raison === 'string' && e.raison.endsWith('à Lyon.')))

  appels.length = 0
  const tour1 = await chercherEntreprises(critere, { postalCodes: ['83000'], pageDebut: 5, lire, attente: 0 })
  assert.equal(appels.length, groupes, 'une requête par groupe')
  const pagesEsn = appels.filter((a) => a.nafCodes.includes('62.02A')).map((a) => a.page)
  assert.deepEqual(pagesEsn, [3], 'groupe ESN : page 2 lue au premier passage, page 3 maintenant')
  assert.ok(appels.filter((a) => !a.nafCodes.includes('62.02A')).every((a) => a.page === 2))
  assert.deepEqual(appels.find((a) => a.nafCodes.includes('62.02A')).employeeRanges, tranchesDes(esn.seuil))
  assert.equal(tour1.pageSuivante, 6)
  // 60 résultats = 3 pages : le groupe ESN a rendu sa dernière, pas les autres.
  assert.equal(tour1.epuise, false)

  appels.length = 0
  const tour2 = await chercherEntreprises(critere, { postalCodes: ['83000'], pageDebut: 6, lire, attente: 0 })
  assert.equal(tour2.epuise, true, 'chaque groupe a rendu sa dernière page')
  assert.equal(tour2.pageSuivante, 7)
})

test('une panne de l’API remonte telle quelle : le travailleur réessaiera', async () => {
  const panne = Object.assign(new Error('company_search_failed:503'), { retryable: true })
  const { lire } = api(100, { erreur: panne })
  await assert.rejects(chercherEntreprises(critereDepuisProfil(parSecteurs), { pageDebut: 5, lire }), /company_search_failed:503/)
})

test('les lignes écrites : companies comme avant, et l’entrée attendue par ajouter_entreprises_preparation', () => {
  const brute = { ...entreprise(987654321), raison: 'Entreprise employeuse de ta zone, à Lyon.' }
  assert.deepEqual(ligneSociete(brute), {
    siren: '987654321',
    name: 'Société 987654321',
    activity_code: '86.10Z',
    address_line: '1 rue de la Paix 69002 Lyon',
    postal_code: '69002',
    city: 'Lyon',
    source_url: 'https://annuaire-entreprises.data.gouv.fr/entreprise/987654321',
    source_checked_at: '2026-10-02T08:00:00.000Z',
  })
  assert.deepEqual(entreeAjout(brute), {
    siren: '987654321',
    nom: 'Société 987654321',
    code_naf: '86.10Z',
    adresse: '1 rue de la Paix 69002 Lyon',
    code_postal: '69002',
    ville: 'Lyon',
    source_url: 'https://annuaire-entreprises.data.gouv.fr/entreprise/987654321',
    raison: 'Entreprise employeuse de ta zone, à Lyon.',
    // 50 à 99 salariés (3) ; ni marque, ni nom court, ni « FRANCE », santé.
    score_adresse: 3,
  })
})

test('search-companies écrit chaque lien avec son rang, sa raison et son score d’adresse (039)', () => {
  const lues = [
    { ...entreprise(111111111, { name: 'PETITE AFFAIRE LOCALE', companyEmployeeBand: '01', companyActivityCode: '56.10A' }), raison: 'r1' },
    { ...entreprise(222222222, { name: 'GROUPE NATIONAL (GN)', companyEmployeeBand: '53', companyActivityCode: '70.10Z' }), raison: 'r2' },
    { ...entreprise(333333333, { name: 'ACME FRANCE', companyEmployeeBand: 'NN', companyActivityCode: null }), raison: 'r3' },
  ]
  // L'ordre relu en base n'est pas celui de l'API : le rang vient de l'API.
  const stockees = [{ id: 'c3', siren: '333333333' }, { id: 'c1', siren: '111111111' }, { id: 'c2', siren: '222222222' }]
  // Un siège social ne dit pas le métier : l'activité du site le dit.
  const ACTIVITE_HOPITAL = 'Activités hospitalières'
  // Drapeau éteint (défaut) : l'écriture d'avant 039, sans la colonne du score.
  assert.deepEqual(liensRecherche('s', lues, stockees), [
    { search_id: 's', company_id: 'c1', rank: 1, relevance_reason: 'r1', activite: 'Restauration traditionnelle' },
    { search_id: 's', company_id: 'c2', rank: 2, relevance_reason: 'r2', activite: ACTIVITE_HOPITAL },
    { search_id: 's', company_id: 'c3', rank: 3, relevance_reason: 'r3', activite: ACTIVITE_HOPITAL },
  ])
  // PREPARATION_ORDRE_SCORE=oui : le score d'adresse est écrit.
  assert.deepEqual(liensRecherche('s', lues, stockees, { score: true }), [
    // 1 à 2 salariés (1) − restauration (2).
    { search_id: 's', company_id: 'c1', rank: 1, relevance_reason: 'r1', activite: 'Restauration traditionnelle', score_adresse: -1 },
    // 5 000 et plus (5) + marque (2) + « GN » en un mot (1).
    { search_id: 's', company_id: 'c2', rank: 2, relevance_reason: 'r2', activite: ACTIVITE_HOPITAL, score_adresse: 8 },
    // Tranche non diffusée (0) − « FRANCE » (3).
    { search_id: 's', company_id: 'c3', rank: 3, relevance_reason: 'r3', activite: ACTIVITE_HOPITAL, score_adresse: -3 },
  ])
  // Une société relue sans entreprise lue n'est pas liée ; rien en entrée, rien en sortie.
  assert.deepEqual(liensRecherche('s', lues.slice(0, 1), stockees).map((l) => l.company_id), ['c1'])
  assert.deepEqual(liensRecherche('s', [], []), [])

  // Le score suit la règle de score-adresse.mjs, dans les bornes de la colonne ; illisible, il est nul.
  assert.equal(scoreDeLEntreprise({}), 0)
  assert.equal(scoreDeLEntreprise(null), 0)
  assert.equal(scoreDeLEntreprise(entreprise(1, { name: 'ACME', companyEmployeeBand: '22' })), 4)

  // search-companies passe par cette fonction (le service lui-même tourne sous Deno).
  const service = readFileSync(fileURLToPath(new URL('../functions/search-companies/index.ts', import.meta.url)), 'utf8')
  assert.match(service, /const links = liensRecherche\(searchId, result\.entreprises, storedCompanies \|\| \[\], \{ score: ordreParScore\(/)
  assert.match(service, /from\('search_companies'\)\.insert\(links\)/)
})
