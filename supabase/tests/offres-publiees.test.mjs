import assert from 'node:assert/strict'
import test from 'node:test'
import { FAMILLES } from '../../site/src/donnees/questionnaire.js'
import { carteOffre, melangerPile, offreAMontrer, offreGardee } from '../../site/src/lib/offres-ecran.js'
import { FAMILLES_COUVERTES, METIERS_ROME, romesDesMetiers } from '../functions/_shared/metiers-rome.mjs'
import {
  criteresOffres, lieuLisible, lireOffres, niveauConvient, offresPourProfil, OFFRES_MAX, ressembleAuMetier, urlRecherche,
} from '../functions/_shared/offres-publiees.mjs'

const PROFIL = {
  contract: 'alternance', target_role: 'Commercial', target_roles: ['Commercial'], job_families: ['commerce'],
  education_level: 'bac2', city: 'Toulon', radius_km: 25, nationwide: false,
}
const TOULON = { name: 'Toulon', latitude: 43.1258, longitude: 5.9306 }
const MAINTENANT = Date.parse('2026-12-23T12:00:00Z')

const job = (n, plus = {}) => ({
  identifier: { id: `lba${n}`, partner_job_id: `p${n}`, partner_label: 'France Travail' },
  workplace: {
    name: `Entreprise ${n}`, brand: null, legal_name: null,
    location: { address: '12 RUE DES TESTS 83000 TOULON', geopoint: { type: 'Point', coordinates: [5.93, 43.12] } },
  },
  apply: { url: `https://exemple.test/offre/${n}`, recipient_id: null },
  contract: { start: '2027-01-15T00:00:00Z', type: ['Apprentissage'] },
  offer: {
    title: 'Commercial en alternance', description: '<p>Vendre &amp; conseiller</p>', status: 'Active',
    publication: { creation: '2026-12-20T08:00:00Z', expiration: '2027-02-01T00:00:00Z' },
    target_diploma: { european: '6', label: 'Licence, autres formations niveau 6 (Bac+3)' },
  },
  is_delegated: false,
  ...plus,
})
const criteres = criteresOffres(PROFIL)
const trouver = (jobs, c = criteres) => offresPourProfil(jobs, c, { origine: TOULON, maintenant: MAINTENANT })

test('chaque métier proposé au questionnaire a ses codes officiels', () => {
  const metiers = [...new Set(FAMILLES.flatMap((f) => f.metiers))]
  assert.deepEqual(FAMILLES.map((f) => f.id).filter((id) => !FAMILLES_COUVERTES.includes(id)), [])
  assert.deepEqual(metiers.filter((m) => !METIERS_ROME[m]?.length), [])
  assert.deepEqual(Object.keys(METIERS_ROME).filter((m) => !metiers.includes(m)), [], 'métier retiré du questionnaire')
  for (const [metier, codes] of Object.entries(METIERS_ROME)) {
    for (const code of codes) assert.match(code, /^[A-N]\d{4}$/, metier)
    assert.equal(new Set(codes).size, codes.length, metier)
  }
})

test('un métier écrit à la main passe par ses domaines, jamais par une devinette', () => {
  assert.deepEqual(romesDesMetiers(['Commercial']), METIERS_ROME.Commercial)
  const libres = romesDesMetiers(['Vendeur de voiliers'], ['commerce'])
  assert.ok(libres.includes(METIERS_ROME.Commercial[0]))
  assert.deepEqual(romesDesMetiers(['Vendeur de voiliers'], []), [])
})

test('la source ne porte que l’alternance : rien n’est demandé pour un stage ou un premier emploi', () => {
  assert.equal(criteresOffres({ ...PROFIL, contract: 'stage' }), null)
  assert.equal(criteresOffres({ ...PROFIL, contract: 'premier_emploi' }), null)
  assert.equal(criteresOffres(null), null)
})

test('la demande porte le métier, la ville et le rayon, jamais la clé ni la personne', () => {
  const url = urlRecherche(criteres, TOULON)
  assert.equal(url.searchParams.get('romes'), METIERS_ROME.Commercial.join(','))
  assert.equal(url.searchParams.get('radius'), '25')
  assert.deepEqual([...url.searchParams.keys()].sort(), ['latitude', 'longitude', 'radius', 'romes'])
  const partout = criteresOffres({ ...PROFIL, nationwide: true, radius_km: null })
  assert.deepEqual([...urlRecherche(partout, null).searchParams.keys()], ['romes'])
})

test('une annonce devient une ligne lisible, sans balise ni adresse complète', () => {
  const [ligne] = trouver([job(1)])
  assert.equal(ligne.extrait, 'Vendre & conseiller')
  assert.equal(ligne.lieu, 'Toulon (83000)')
  assert.equal(ligne.distance_km, 1)
  assert.equal(ligne.debut_le, '2027-01-15')
  assert.equal(ligne.url, 'https://exemple.test/offre/1')
  assert.equal(ligne.rang, 1)
  assert.equal(lieuLisible('5 PLACE DU MARCHE 13100 AIX-EN-PROVENCE'), 'Aix-en-Provence (13100)')
  assert.equal(lieuLisible('Var'), 'Var')
})

test('écartées : expirées, pourvues, hors rayon, sans lien sûr, hors niveau, en double', () => {
  const offre = (plus) => ({ ...job(1).offer, ...plus })
  const lignes = trouver([
    job(1),
    job(2, { offer: offre({ publication: { creation: null, expiration: '2026-12-01T00:00:00Z' } }) }),
    job(3, { offer: offre({ status: 'Filled' }) }),
    job(4, { workplace: { ...job(4).workplace, location: { address: '1 RUE X 13001 MARSEILLE', geopoint: { coordinates: [5.37, 43.30] } } } }),
    job(5, { apply: { url: 'http://exemple.test/5' } }),
    job(6, { offer: offre({ target_diploma: { european: '3', label: 'CAP' } }) }),
    job(7, { workplace: { ...job(1).workplace } }),
    job(8, { offer: offre({ title: 'x' }) }),
  ])
  assert.deepEqual(lignes.map((l) => l.source_id), ['lba1'])
})

test('niveau : du diplôme atteint à deux niveaux au-dessus ; sans diplôme annoncé, l’offre reste', () => {
  assert.equal(niveauConvient({ european: '5' }, 'bac2'), true)
  assert.equal(niveauConvient({ european: '7' }, 'bac2'), true)
  assert.equal(niveauConvient({ european: '4' }, 'bac2'), false)
  assert.equal(niveauConvient({ european: '7' }, 'bac'), false)
  assert.equal(niveauConvient(null, 'bac'), true)
  assert.equal(niveauConvient({ european: '3' }, null), true)
})

test('ordre : le métier demandé d’abord, puis un employeur connu, puis le plus proche', () => {
  const loin = { address: '1 RUE Y 83400 HYERES', geopoint: { coordinates: [6.13, 43.12] } }
  const lignes = trouver([
    job(1, { offer: { ...job(1).offer, title: 'Conseiller clientèle' } }),
    job(2, { is_delegated: true }),
    job(3, { workplace: { ...job(3).workplace, location: loin } }),
    job(4),
  ])
  assert.deepEqual(lignes.map((l) => l.source_id), ['lba4', 'lba3', 'lba2', 'lba1'])
  assert.ok(ressembleAuMetier('Alternance - Développeuse web H/F', ['Développeur web']))
  assert.ok(ressembleAuMetier('Monteuse vidéo', ['Monteur vidéo']))
  assert.ok(ressembleAuMetier('Assistant(e) commercial(e)', ['Assistant commercial']))
  assert.ok(!ressembleAuMetier('Comptable', ['Commercial']))
  assert.ok(!ressembleAuMetier('Chargé d’accueil', ['Chargé de communication']))
  assert.equal(trouver(Array.from({ length: 90 }, (_, i) => job(i + 1))).length, OFFRES_MAX)
})

test('une source en panne ne passe jamais pour « aucune offre »', async () => {
  const repond = (statut, corps) => async () => new Response(JSON.stringify(corps), { status: statut })
  await assert.rejects(lireOffres('https://x.test', 'cle', { lire: repond(429, {}) }), /offres_source_429/)
  await assert.rejects(lireOffres('https://x.test', 'cle', { lire: repond(200, { erreur: 1 }) }), /offres_reponse_invalide/)
  assert.deepEqual(await lireOffres('https://x.test', 'cle', { lire: repond(200, { jobs: [] }) }), [])
})

test('la pile : deux entreprises puis une offre, sans bouger les trois cartes visibles', () => {
  const offres = [{ id: 'o1' }, { id: 'o2' }, { id: 'o3' }]
  assert.deepEqual(melangerPile(['e1', 'e2', 'e3', 'e4', 'e5', 'o1', 'o2', 'o3'], { offres }),
    ['e1', 'e2', 'o1', 'e3', 'e4', 'o2', 'e5', 'o3'])
  // Les offres étaient seules ; des entreprises deviennent prêtes ensuite.
  assert.deepEqual(melangerPile(['o1', 'o2', 'o3', 'o4', 'o5', 'e1', 'e2', 'e3'], {
    precedent: ['o1', 'o2', 'o3', 'o4', 'o5'], offres: [...offres, { id: 'o4' }, { id: 'o5' }],
  }), ['o1', 'o2', 'o3', 'e1', 'e2', 'o4', 'e3', 'o5'])
  assert.deepEqual(melangerPile(['e1', 'e2'], { offres: [] }), ['e1', 'e2'])
})

test('la carte dit que l’offre est publiée, par qui, et quand une école la gère', () => {
  const [ligne] = trouver([job(1)])
  const carte = carteOffre(ligne)
  assert.equal(carte.rang, 'Offre publiée')
  assert.equal(carte.badge, 'Apprentissage · début le 15 janvier 2027')
  assert.match(carte.officiel, /Publiée le 20 décembre 2026 · France Travail, via La bonne alternance/)
  const ecole = carteOffre({ ...ligne, par_une_ecole: true })
  assert.match(ecole.activite, /^Annonce gérée par une école : /)
  assert.match(ecole.adresse, /^École : /)
  assert.match(carteOffre({ ...ligne, entreprise: null }).activite, /non précisé/)
  assert.equal(offreGardee({ ...ligne, postulee_le: '2026-12-23T10:00:00Z' }).postulee, 'Postulé le 23 décembre 2026')
  assert.equal(offreAMontrer({ expire_le: '2026-12-01T00:00:00Z' }, MAINTENANT), false)
})
