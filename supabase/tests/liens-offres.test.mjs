import assert from 'node:assert/strict'
import test from 'node:test'
import { codeDeLaCommune, liensOffres } from '../../site/src/lib/liens-offres.js'

const profil = { contract: 'alternance', target_role: 'Commercial', target_roles: [], city: 'Toulon', radius_km: 25, nationwide: false }
const lire = (groupe) => Object.fromEntries(groupe.liens.map(({ site, url }) => [site, new URL(url)]))

test('alternance : trois sites réglés sur le métier, la ville et le rayon', () => {
  const [groupe, ...autres] = liensOffres(profil, '83137')
  assert.equal(autres.length, 0)
  const sites = lire(groupe)
  assert.deepEqual(Object.keys(sites), ['HelloWork', 'Indeed', 'France Travail'])
  assert.equal(sites.HelloWork.search, '?k=Commercial&l=Toulon&ray=20&c=Alternance&st=date')
  assert.equal(sites.Indeed.search, '?q=alternance+Commercial&l=Toulon&radius=25&fromage=14&sort=date')
  assert.equal(sites['France Travail'].searchParams.get('lieux'), '83137')
  assert.equal(sites['France Travail'].searchParams.get('rayon'), '30')
  assert.equal(sites['France Travail'].searchParams.get('natureOffre'), 'E2,FS')
})

test('stage : pas de France Travail, qui n’en publie pas', () => {
  const sites = lire(liensOffres({ ...profil, contract: 'stage' }, '83137')[0])
  assert.deepEqual(Object.keys(sites), ['HelloWork', 'Indeed'])
  assert.equal(sites.HelloWork.searchParams.get('c'), 'Stage')
  assert.equal(sites.Indeed.searchParams.get('q'), 'stage Commercial')
})

test('premier emploi : CDI et CDD', () => {
  const sites = lire(liensOffres({ ...profil, contract: 'premier_emploi' }, '83137')[0])
  assert.deepEqual(sites.HelloWork.searchParams.getAll('c'), ['CDI', 'CDD'])
  assert.equal(sites.Indeed.searchParams.get('q'), 'Commercial')
  assert.equal(sites['France Travail'].searchParams.get('typeContrat'), 'CDI,CDD')
})

test('commune inconnue : pas de lien France Travail, qui chercherait partout', () => {
  assert.deepEqual(liensOffres(profil, null)[0].liens.map(({ site }) => site), ['HelloWork', 'Indeed'])
})

test('toute la France : ni ville ni rayon', () => {
  const sites = lire(liensOffres({ ...profil, nationwide: true, radius_km: null, city: 'Toulon' })[0])
  assert.equal(sites.HelloWork.searchParams.has('l'), false)
  assert.equal(sites.HelloWork.searchParams.has('ray'), false)
  assert.equal(sites.Indeed.searchParams.get('l'), 'France')
  assert.equal(sites['France Travail'].searchParams.has('lieux'), false)
})

test('un groupe par métier, trois au plus, sans doublon ni vide', () => {
  const groupes = liensOffres({ ...profil, target_roles: ['Vendeur', 'Vendeur', ' ', 'Comptable', 'Acheteur', 'Livreur'] }, '83137')
  assert.deepEqual(groupes.map(({ metier }) => metier), ['Vendeur', 'Comptable', 'Acheteur'])
})

test('une saisie étrange reste une valeur, jamais un paramètre ni un autre site', () => {
  const sites = lire(liensOffres({ ...profil, target_role: 'R&D #1&l=Paris', city: "L'Haÿ-les-Roses" }, '94038')[0])
  assert.equal(sites.HelloWork.hostname, 'www.hellowork.com')
  assert.equal(sites.HelloWork.searchParams.get('k'), 'R&D #1&l=Paris')
  assert.deepEqual(sites.HelloWork.searchParams.getAll('l'), ["L'Haÿ-les-Roses"])
})

test('profil incomplet : aucun lien', () => {
  assert.deepEqual(liensOffres(null), [])
  assert.deepEqual(liensOffres({ ...profil, contract: 'autre' }), [])
  assert.deepEqual(liensOffres({ ...profil, city: ' ' }), [])
  assert.deepEqual(liensOffres({ ...profil, target_role: '' }), [])
})

test('code de commune : le nom exact seulement, null en cas de panne', async () => {
  const rend = (communes, ok = true) => ({ lire: async () => ({ ok, json: async () => communes }) })
  assert.equal(await codeDeLaCommune('Saint Étienne', rend([{ nom: 'Saint-Étienne-du-Rouvray', code: '76575' }, { nom: 'Saint-Étienne', code: '42218' }])), '42218')
  assert.equal(await codeDeLaCommune('Toul', rend([{ nom: 'Toulon', code: '83137' }])), null)
  assert.equal(await codeDeLaCommune('Ajaccio', rend([{ nom: 'Ajaccio', code: '2A004' }])), '2A004')
  assert.equal(await codeDeLaCommune('Toulon', rend([], false)), null)
  assert.equal(await codeDeLaCommune('Toulon', { lire: async () => { throw new Error('réseau') } }), null)
})
