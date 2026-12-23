import assert from 'node:assert/strict'
import test from 'node:test'
import { domainesCandidatsV2, estPlateforme, filtrerParDns } from '../functions/_shared/domaines-candidats.mjs'

const noms = (candidats) => candidats.map((c) => c.domaine)
const origineDe = (candidats, domaine) => candidats.find((c) => c.domaine === domaine)?.origine

test('candidats : formes juridiques retirées, sigles entre parenthèses et sigle déclaré', () => {
  const armand = domainesCandidatsV2({ nom: 'ARVAND THILOR SAS (AT SAS)', sigle: 'AT SAS', tranche: '42' })
  assert.equal(armand[0].domaine, 'arvandthilor.fr')
  assert.equal(armand[0].origine, 'raison_sociale')
  assert.ok(noms(armand).includes('arvand-thilor.com'))
  assert.ok(noms(armand).indexOf('arvandthilorsas.fr') > noms(armand).indexOf('arvand-thilor.com'), 'la forme juridique en dernier')
  assert.ok(!noms(armand).includes('at.fr'), 'moins de trois caractères')

  const edf = domainesCandidatsV2({ nom: 'ÉLECTRICITÉ DE FRANCE (EDF)' })
  assert.equal(origineDe(edf, 'edf.fr'), 'sigle')
  assert.ok(noms(edf).includes('electricitedefrance.fr'))

  const sigle = domainesCandidatsV2({ nom: 'SOCIETE MEDITERRANEENNE DE JARDINAGE', sigle: 'SOMEJA' })
  assert.equal(origineDe(sigle, 'someja.fr'), 'sigle')
  assert.ok(noms(sigle).includes('mediterraneennedejardinage.fr'))
  assert.ok(noms(sigle).includes('mediterraneennejardinage.fr'), 'variante sans mots vides')
  assert.ok(noms(sigle).indexOf('societemediterraneennedejardinage.fr') > noms(sigle).indexOf('mediterraneenne-jardinage.com'), 'la forme juridique en dernier')
})

test('candidats : « & » écrit « et » ou omis, mots vides retirés', () => {
  const jm = noms(domainesCandidatsV2({ nom: 'J&M SCOOTER (JM MOTORS)' }))
  assert.ok(jm.includes('jmscooter.fr'))
  assert.ok(jm.includes('jetmscooter.fr'))
  assert.ok(jm.includes('jmmotors.fr'))
  assert.ok(jm.indexOf('jmscooter.fr') < jm.indexOf('jetmscooter.fr'))
  const port = noms(domainesCandidatsV2({ nom: "L'ATELIER DU PORT & DES QUAIS" }))
  assert.ok(port.includes('latelierduportdesquais.fr'))
  assert.ok(port.includes('atelierportquais.fr'))
  assert.ok(port.includes('atelier-port-quais.com'))
  // Ligatures : NFD ne les décompose pas.
  const coeur = noms(domainesCandidatsV2({ nom: 'SARL LES SŒURS', enseignes: ['CŒUR DE LION'], nomCommercial: 'Æther' }))
  assert.ok(coeur.includes('coeurdelion.fr'))
  assert.ok(coeur.includes('lessoeurs.fr') && coeur.includes('soeurs.fr'))
  assert.ok(coeur.includes('aether.fr'))
  assert.ok(!coeur.some((d) => d.startsWith('cur') || d.startsWith('surs') || d.startsWith('ther')))
})

test('candidats : enseignes bornées, le nom légal et le sigle gardent leur place', () => {
  const enseignes = Array.from({ length: 20 }, (_, i) => `MAGASIN NUMERO ${i + 1}`)
  const armand = domainesCandidatsV2({ nom: 'ARVAND THILOR SAS', enseignes, nomCommercial: 'AT FEMME', tranche: '42' })
  assert.ok(armand.length <= 36)
  assert.ok(noms(armand).indexOf('arvandthilor.fr') >= 0 && noms(armand).indexOf('arvandthilor.fr') < 12, 'parmi les six bases prioritaires')
  assert.ok(noms(armand).includes('arvandthilor.com'))
  assert.ok(noms(armand).includes('magasinnumero4.fr'))
  assert.ok(!noms(armand).includes('magasinnumero5.fr'), 'quatre enseignes au plus')

  const reunis = noms(domainesCandidatsV2({ nom: 'SOCIETE DES MAGASINS REUNIS SAS', sigle: 'SMR', enseignes }))
  assert.ok(reunis.includes('smr.fr'))
  assert.ok(reunis.includes('magasinsreunis.fr'))
  assert.ok(reunis.includes('desmagasinsreunis.com'))

  // Doublons et enseignes inutilisables ne prennent pas de place.
  const tries = noms(domainesCandidatsV2({ nom: 'DUPONT', enseignes: ['AB', '---', 'Chez Paul', 'CHEZ PAUL', 'Le Fournil', 'Pain Doré', 'Mie Câline'] }))
  assert.ok(tries.includes('miecaline.fr'), 'quatrième enseigne utile')
})

test('candidats : enseignes et nom commercial avant le nom légal', () => {
  const candidats = domainesCandidatsV2({
    nom: 'DUPONT ET FILS SARL',
    nomCommercial: 'Maison Dupont',
    enseignes: ['BOULANGERIE DU PORT', 'Boulangerie du Port'],
    tranche: '42',
  })
  assert.deepEqual(noms(candidats).slice(0, 6), [
    'boulangerieduport.fr', 'boulangerieduport.com',
    'maisondupont.fr', 'maisondupont.com',
    'dupontetfils.fr', 'dupontetfils.com',
  ])
  assert.equal(candidats[0].origine, 'enseigne')
  assert.equal(candidats[2].origine, 'nom_commercial')
  assert.equal(candidats[4].origine, 'raison_sociale')
  // Même base venue de deux sources : la première garde son origine.
  assert.equal(origineDe(domainesCandidatsV2({ nom: 'ARVAND THILOR SAS', enseignes: ['ARVAND THILOR'] }), 'arvandthilor.fr'), 'enseigne')
})

test('candidats : ville accolée seulement pour une petite entreprise et une base courte', () => {
  const petite = domainesCandidatsV2({ nom: 'DUPONT', ville: 'Toulon', tranche: '02' })
  assert.equal(origineDe(petite, 'dupont-toulon.fr'), 'ville')
  assert.ok(noms(petite).includes('duponttoulon.com'))
  const inconnue = noms(domainesCandidatsV2({ nom: 'DUPONT', ville: 'LEVALLOIS-PERRET', tranche: null }))
  assert.ok(inconnue.includes('dupont-levallois-perret.fr'))
  assert.ok(inconnue.includes('dupontlevalloisperret.fr'))
  const arrondissement = noms(domainesCandidatsV2({ nom: 'DUPONT', ville: 'PARIS 15', tranche: 'NN' }))
  assert.ok(arrondissement.includes('dupont-paris.fr'))
  // Libellés réels de la DINUM : suffixe ordinal, « arrondissement », « cedex ».
  for (const [ville, attendus] of [
    ['LYON 4EME', ['dupont-lyon.fr', 'dupontlyon.com']],
    ['LYON 3E ARRONDISSEMENT', ['dupont-lyon.fr']],
    ['MARSEILLE 8EME', ['dupont-marseille.fr']],
    ['PARIS 1ER ARRONDISSEMENT', ['dupont-paris.fr']],
    ['LEVALLOIS PERRET CEDEX 9', ['dupont-levallois-perret.fr']],
  ]) {
    const candidats = domainesCandidatsV2({ nom: 'DUPONT', ville, tranche: '01' })
    for (const attendu of attendus) assert.ok(noms(candidats).includes(attendu), `${ville} → ${attendu}`)
    assert.ok(!noms(candidats).some((d) => /arrondissement|cedex|-eme|-e\.|er\./.test(d)), ville)
  }
  for (const tranche of ['21', '42', '53']) {
    assert.ok(!domainesCandidatsV2({ nom: 'DUPONT', ville: 'Toulon', tranche }).some((c) => c.origine === 'ville'), tranche)
  }
  const longue = domainesCandidatsV2({ nom: 'ETABLISSEMENTS MENUISERIE GENERALE', ville: 'Toulon', tranche: '01' })
  assert.ok(!longue.some((c) => c.origine === 'ville'))
})

test('candidats : .fr et .com partout, .net .eu .org pour les trois premières bases', () => {
  const candidats = domainesCandidatsV2({
    nom: 'ALPHA BETA', enseignes: ['GAMMA DELTA', 'EPSILON'], nomCommercial: 'ZETA ETA', sigle: 'THETA',
  })
  const bases = [...new Set(noms(candidats).map((d) => d.replace(/\.[a-z]+$/, '')))]
  const rares = new Set(noms(candidats).filter((d) => /\.(net|eu|org)$/.test(d)).map((d) => d.replace(/\.[a-z]+$/, '')))
  assert.deepEqual([...rares], bases.slice(0, 3))
  for (const base of bases.slice(0, -1)) {
    assert.ok(noms(candidats).includes(`${base}.fr`) && noms(candidats).includes(`${base}.com`), base)
  }
})

test('candidats : 36 au plus, uniques, triés par priorité, labels valides', () => {
  const candidats = domainesCandidatsV2({
    nom: 'LES JARDINS DE LA MEDITERRANEE SARL (LJM)',
    nomCommercial: "Les Jardins d'Azur",
    enseignes: ['JARDINS AZUR', 'PEPINIERE DU LITTORAL', 'SERRES DU SUD', 'AB', 'x'.repeat(70), '---', 'Été à Hyères'],
    sigle: 'SJM',
    ville: 'Hyères',
    tranche: '11',
  })
  assert.equal(candidats.length, 36)
  assert.equal(new Set(noms(candidats)).size, 36)
  assert.deepEqual(candidats.map((c) => c.priorite), Array.from({ length: 36 }, (_, i) => i + 1))
  for (const { domaine, origine } of candidats) {
    const label = domaine.split('.')[0]
    assert.match(label, /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/, domaine)
    assert.ok(['enseigne', 'nom_commercial', 'raison_sociale', 'sigle', 'ville'].includes(origine))
  }
  assert.ok(!noms(candidats).includes('ab.fr'))
  assert.ok(!noms(candidats).some((d) => d.startsWith('xxx')))
  assert.ok(noms(candidats).includes('eteahyeres.fr'))
})

test('candidats : rien à tirer, liste vide', () => {
  assert.deepEqual(domainesCandidatsV2({}), [])
  assert.deepEqual(domainesCandidatsV2(), [])
  assert.deepEqual(domainesCandidatsV2({ nom: 'SAS', sigle: 'AB' }).filter((c) => c.domaine === 'sas.fr'), [])
})

test('plateformes : hébergeurs, réseaux, annuaires ; jamais un vrai domaine', () => {
  for (const hote of [
    'monsite.wixsite.com', 'www.facebook.com', 'https://fr-fr.facebook.com/boulangerie', 'dupont.business.site',
    'dupont.jimdofree.com', 'dupont.jimdo.com', 'dupont.webnode.fr', 'sites.google.com/view/dupont',
    'www.pagesjaunes.fr/pros/123', 'fr.linkedin.com', 'instagram.com', 'dupont.blogspot.com', 'dupont.blogspot.fr',
    'dupont.wordpress.com', 'dupont.e-monsite.com', 'dupont.over-blog.com', 'dupont.site123.me', 'WWW.SOCIETE.COM.',
    // Registres et annuaires : une fiche porte par construction le SIREN d'un tiers.
    'avis-situation-sirene.insee.fr', 'www.sirene.fr', 'www.bodacc.fr', 'data.inpi.fr', 'procedures.inpi.fr',
    'https://www.infonet.fr/entreprises/999000003-arvand-thilor/', 'entreprises.lefigaro.fr', 'www.societe.ninja',
    'www.corporama.com', 'www.score3.fr', 'www.lagazettefrance.fr', 'labonneboite.francetravail.fr',
    'entreprise.data.gouv.fr', 'annuaire-entreprises.data.gouv.fr', 'recherche-entreprises.api.gouv.fr',
    'dirigeants.bfmtv.com',
    // Liens courts, cartes, réservations, pages personnelles.
    'www.google.com', 'maps.google.fr', 'https://www.google.fr/maps/place/x', 'lnkd.in', 'youtu.be', 'www.booking.com',
    'monsite.pagesperso-orange.fr', 'monsite.free.fr',
  ]) assert.equal(estPlateforme(hote), true, hote)
  for (const hote of [
    'arvandthilor.fr', 'www.arvandthilor.fr', 'box.com', 'facebook-fans.fr', 'wordpress-dupont.fr', '', null,
    // La racine reste le site de l'organisme, qui recrute lui aussi.
    'free.fr', 'www.free.fr', 'insee.fr', 'www.insee.fr', 'www.inpi.fr', 'francetravail.fr', 'www.lefigaro.fr',
    'googleplex-dupont.fr', 'freelance-dupont.fr',
  ]) {
    assert.equal(estPlateforme(hote), false, String(hote))
  }
})

function fauxResolveur(reponses, delai = 0) {
  const etat = { enCours: 0, max: 0, appels: [] }
  const repondre = (type) => async (domaine) => {
    etat.appels.push(`${type}:${domaine}`)
    etat.enCours += 1
    etat.max = Math.max(etat.max, etat.enCours)
    await new Promise((resolve) => setTimeout(resolve, delai))
    etat.enCours -= 1
    const reponse = reponses[`${type}:${domaine}`]
    if (reponse instanceof Error) throw reponse
    return reponse || { statut: 'vide', valeurs: [] }
  }
  return { etat, resolveur: { a: repondre('a'), aaaa: repondre('aaaa'), mx: repondre('mx') } }
}

test('DNS : garde l’ordre, A ou AAAA ou www, rien sur nxdomain ni erreur', async () => {
  const ok = { statut: 'ok', valeurs: ['192.0.2.1'] }
  const { resolveur, etat } = fauxResolveur({
    'a:un.fr': ok,
    'aaaa:deux.fr': ok,
    'a:trois.fr': { statut: 'nxdomain', valeurs: [] },
    'a:www.quatre.fr': ok,
    'a:cinq.fr': new Error('panne'),
    'a:six.com': ok,
    'a:www.sept.fr': ok,
  })
  // sept.fr est inexistant : son www n'est même pas demandé.
  resolveur.a = ((a) => async (d) => (d === 'sept.fr' ? { statut: 'nxdomain', valeurs: [] } : a(d)))(resolveur.a)
  const candidats = ['six.com', 'un.fr', 'deux.fr', 'trois.fr', 'quatre.fr', 'cinq.fr', 'sept.fr'].map((domaine, i) => ({ domaine, origine: 'enseigne', priorite: i + 1 }))
  const gardes = await filtrerParDns(candidats, resolveur)
  assert.deepEqual(gardes.map((c) => c.domaine), ['six.com', 'un.fr', 'deux.fr', 'quatre.fr'])
  assert.equal(gardes[0], candidats[0], 'les objets reçus sont rendus tels quels')
  assert.ok(!etat.appels.includes('a:www.trois.fr'))
  assert.ok(!etat.appels.includes('a:www.sept.fr'))
  // Un domaine inexistant ne coûte qu'une requête.
  assert.ok(!etat.appels.includes('aaaa:trois.fr'))
  assert.ok(!etat.appels.includes('aaaa:sept.fr'))
  assert.ok(etat.appels.includes('aaaa:cinq.fr'), 'une panne n’est pas une inexistence')
  assert.ok(!etat.appels.includes('aaaa:un.fr'), 'A suffit')
  assert.deepEqual(await filtrerParDns(['un.fr', 'trois.fr'], resolveur), ['un.fr'])
  assert.deepEqual(await filtrerParDns([], resolveur), [])
  await assert.rejects(filtrerParDns(candidats, {}), TypeError)
})

test('DNS : concurrence bornée', async () => {
  const reponses = {}
  const candidats = Array.from({ length: 25 }, (_, i) => `d${i}.fr`)
  for (const domaine of candidats) reponses[`a:${domaine}`] = { statut: 'ok', valeurs: [] }
  const { resolveur, etat } = fauxResolveur(reponses, 5)
  assert.deepEqual(await filtrerParDns(candidats, resolveur, { concurrence: 4 }), candidats)
  assert.equal(etat.max, 4)
  const seul = fauxResolveur(reponses, 1)
  await filtrerParDns(candidats.slice(0, 5), seul.resolveur, { concurrence: 1 })
  assert.equal(seul.etat.max, 1)
  const defaut = fauxResolveur(reponses, 2)
  await filtrerParDns(candidats, defaut.resolveur)
  assert.equal(defaut.etat.max, 10)
})

test('plateformes relevées par la relecture : constructeurs multi-clients sous DNS joker', () => {
  for (const hote of ['dupont.odoo.com', 'recrutement.odoo.com', 'dupont.sitew.fr', 'dupont.sitew.com', 'dupont.wifeo.com',
    'dupont.webador.fr', 'dupont.hs-sites.com', 'dupont.systeme.io', 'dupont.tilda.ws', 'dupont.123siteweb.fr', 'dupont.eklablog.com']) {
    assert.equal(estPlateforme(hote), true, hote)
  }
  for (const hote of ['odoofleurs.fr', 'sitewatch.fr', 'tildas.fr', 'systemeio-dupont.fr']) assert.equal(estPlateforme(hote), false, hote)
})
