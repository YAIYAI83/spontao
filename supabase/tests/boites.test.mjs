// Boîtes lues sur un site, une carte ou au cache (boites.mjs) : jamais une
// boîte nominative, jamais celle d'une filiale d'un autre pays ni d'une agence
// d'une autre région ; la boîte du groupe entier est dite telle. Mesure du
// 14/11 (rapport moitie-2026-10-08.md, « Sources gratuites ») : une adresse au
// prénom d'un salarié, publiée sur l'accueil, avait été gardée ; une agence
// d'une autre région et une filiale étrangère aussi. Noms et adresses fictifs.
import assert from 'node:assert/strict'
import test from 'node:test'
import { analyserBoite, boiteNominative, boiteRecevable, departementDuCodePostal, pageEtrangere } from '../functions/_shared/boites.mjs'
import { adressesDeLaPage, choisirAdresse } from '../functions/_shared/extraction-adresses.mjs'

const DOMAINE = 'dupontetfils.fr'
const CONTEXTE = Object.freeze({
  noms: ['DUPONT ET FILS', 'DF'],
  dirigeants: [{ type: 'personne', prenoms: 'Jean Paul', nom: 'DUPONT', qualite: 'Gérant' }, { type: 'personne', prenoms: 'Maelys', nom: 'KERBRAT', qualite: 'Directrice générale' }],
  codePostal: '83000',
  ville: 'TOULON',
})
const de = (locale) => `${locale}@${DOMAINE}`

test('nominative : prénom, prénom.nom, initiales, nom d’un dirigeant', () => {
  const nominatives = [
    'marie', 'christophe', 'laurent', 'jean.dupont', 'dupont.jean', 'j.dupont', 'dupont.j', 'jdupont', 'sophie-rh',
    'nathalie.recrutement', 'rh.marie', 'm.martin', 'jm', 'jmd', 'x', 'maelys.kerbrat', 'kerbrat.m', 'kerbrat',
    'marine.dupont', 'claire.martin', 'christophedupont', 'jeanpaul', 'paul.lemaire', 'yannick.le.goff', 'fx.durand',
    'p.martinez83', 'a.b', 'jean-pierre', 'annesophie.roux',
  ]
  for (const locale of nominatives) {
    assert.equal(boiteNominative(de(locale), CONTEXTE), true, locale)
  }
  // Sans aucun contexte : les prénoms et les formes restent reconnus.
  for (const locale of ['marie', 'jean.dupont', 'j.dupont', 'maelys.kerbrat', 'jmd']) {
    assert.equal(boiteNominative(de(locale)), true, locale)
  }
  assert.equal(analyserBoite(de('j.dupont'), CONTEXTE).motif, 'initiale_nom')
  assert.equal(analyserBoite(de('kerbrat'), CONTEXTE).motif, 'dirigeant')
  assert.equal(analyserBoite(de('marie'), CONTEXTE).motif, 'prenom')
})

test('boîtes de fonction et de lieu : jamais prises pour une personne (faux rejets)', () => {
  const fonctions = [
    'contact', 'recrutement', 'rh', 'drh', 'jobs', 'careers', 'info', 'infos', 'accueil', 'contact.toulon', 'agence-toulon',
    'recrutement.france', 'rh-groupe', 'candidature.spontanee', 'stage-alternance', 'hello', 'bonjour', 'commercial',
    'administration', 'sav', 'adv', 'compta', 'direction.generale', 'secretariat', 'talent.acquisition', 'service.client',
    'atelier', 'boutique', 'annonces', 'devis', 'marketing', 'dupontetfils', 'dupont.et.fils', 'df', 'martinique',
    'saint-etienne', 'st.germain', 'it-support', 'ressources.humaines', 'service-rh', 'drh.france', 'info.recrutement',
    'contactlyon', 'agencetoulon', 'rhtoulon', 'le.comptoir', 'bois.design', 'atelier.bois', 'job.dating', 'marseille',
    'art', 'bio', 'spa', 'recrutement13', 'contact-us', 'paca', 'provence', 'rose', 'marine', 'no-reply', 'noreply',
    'boulangerie.dupont83', 'contact.boulangerie83', 'webmaster', 'emploi', 'candidatures', 'recrutement.toulon',
  ]
  for (const locale of fonctions) {
    const analyse = analyserBoite(de(locale), CONTEXTE)
    assert.equal(analyse.nominative, false, `${locale} : ${analyse.motif}`)
  }
  // Le nom entier de l'entreprise ou de son domaine, même s'il est un prénom.
  assert.equal(boiteNominative('martin@martin.fr'), false)
  assert.equal(boiteNominative('lesdelicesdesophie@gmail.com', { noms: ['LES DELICES DE SOPHIE'] }), false)
})

test('filiale d’un autre pays : partie locale ou page de la filiale', () => {
  for (const locale of ['jobs.de', 'recruitment-uk', 'rh.espana', 'careers.germany', 'jobsuk', 'recrutement-belgique']) {
    const jugee = boiteRecevable(de(locale), CONTEXTE)
    assert.equal(jugee.ok, false, locale)
    assert.equal(jugee.motif, 'entite_etrangere', locale)
  }
  // « it », « be », « us » : le service informatique, le bureau d'études, « contact us ».
  for (const locale of ['it-support', 'be.etudes', 'contact-us', 'contact.it']) assert.equal(boiteRecevable(de(locale), CONTEXTE).ok, true, locale)
  for (const url of ['https://x.com/en-gb/careers', 'https://x.com/fr-be/contact', 'https://x.com/uk/jobs', 'https://x.com/deutschland/jobs', 'https://x.com/fr_CH/']) {
    assert.equal(pageEtrangere(url), true, url)
  }
  for (const url of ['https://x.com/fr-fr/contact', 'https://x.com/en/careers', 'https://x.com/de/kontakt', 'https://x.com/recrutement', 'pas une url']) {
    assert.equal(pageEtrangere(url), false, url)
  }
  assert.equal(boiteRecevable(de('recrutement'), { ...CONTEXTE, url: 'https://www.dupontetfils.fr/en-gb/careers' }).motif, 'entite_etrangere')
})

test('agence d’une autre région : refusée ; même région : gardée après l’établissement', () => {
  assert.equal(departementDuCodePostal('83000'), '83')
  assert.equal(departementDuCodePostal('20100'), '2A')
  assert.equal(departementDuCodePostal('20200'), '2B')
  assert.equal(departementDuCodePostal('97400'), '974')
  assert.equal(departementDuCodePostal('83'), null)
  for (const locale of ['lyon', 'agence.lyon', 'contact-paris', 'recrutement.bretagne', 'agence-saint-etienne', 'rh.lille']) {
    const jugee = boiteRecevable(de(locale), CONTEXTE)
    assert.equal(jugee.motif, 'autre_region', locale)
  }
  for (const locale of ['recrutement.marseille', 'contact.var', 'toulon', 'agence.hyeres', 'rh.nord']) {
    assert.equal(boiteRecevable(de(locale), CONTEXTE).ok, true, locale)
  }
  // Sans lieu de l'établissement, aucune ville n'est refusée.
  assert.equal(boiteRecevable(de('lyon'), { noms: ['DUPONT ET FILS'] }).ok, true)
  assert.equal(analyserBoite(de('toulon'), CONTEXTE).memeLieu, true)
  assert.equal(analyserBoite(de('recrutement.marseille'), CONTEXTE).memeLieu, false)
})

test('boîte du groupe entier : notée « groupe »', () => {
  for (const locale of ['global.hr', 'globalhr', 'rh.groupe', 'recrutement.europe', 'talent.worldwide', 'hr-international']) {
    assert.equal(analyserBoite(de(locale), CONTEXTE).groupe, true, locale)
  }
  for (const locale of ['recrutement', 'rh.france', 'contact']) assert.equal(analyserBoite(de(locale), CONTEXTE).groupe, false, locale)
  // Le groupe qui est l'entreprise même (« GROUPE DUPONT ») : « groupe » est
  // un mot de son nom, la boîte est la sienne.
  assert.equal(analyserBoite('rh.groupe@groupedupont.fr', { noms: ['GROUPE DUPONT'] }).groupe, false)
})

test('choisirAdresse : la boîte au prénom de l’accueil n’est jamais choisie, la boîte de fonction l’est', () => {
  const accueil = 'https://www.dupontetfils.fr/'
  const seule = adressesDeLaPage('<main><p>Une question ? Écrivez à Camille : camille@dupontetfils.fr</p></main>', { url: accueil })
  assert.deepEqual(seule.map((a) => a.email), ['camille@dupontetfils.fr'], 'relevée pour la mesure')
  assert.equal(choisirAdresse(seule), null)
  assert.equal(choisirAdresse(seule, { contexte: CONTEXTE }), null)
  const avecContact = adressesDeLaPage('<main><p>Camille : camille@dupontetfils.fr</p><p>Contact : contact@dupontetfils.fr</p></main>', { url: accueil })
  assert.equal(choisirAdresse(avecContact, { contexte: CONTEXTE }).email, 'contact@dupontetfils.fr')
})

test('choisirAdresse : l’établissement avant une autre ville de la région, jamais une autre région ni l’étranger', () => {
  const page = adressesDeLaPage([
    '<main><h1>Nos agences</h1>',
    '<p>Lyon : lyon@dupontetfils.fr</p>',
    '<p>Marseille : marseille@dupontetfils.fr</p>',
    '<p>Toulon : toulon@dupontetfils.fr</p>',
    '<p>Recruiting UK : recruitment-uk@dupontetfils.fr</p></main>',
  ].join(''), { url: 'https://www.dupontetfils.fr/agences' })
  assert.equal(choisirAdresse(page, { contexte: CONTEXTE }).email, 'toulon@dupontetfils.fr')
  const sansToulon = page.filter((a) => a.email !== 'toulon@dupontetfils.fr')
  assert.equal(choisirAdresse(sansToulon, { contexte: CONTEXTE }).email, 'marseille@dupontetfils.fr')
  const loin = page.filter((a) => ['lyon@dupontetfils.fr', 'recruitment-uk@dupontetfils.fr'].includes(a.email))
  assert.equal(choisirAdresse(loin, { contexte: CONTEXTE }), null)
  // Page de la filiale britannique : même « recrutement@ » n'y est pas celle de l'entreprise.
  const filiale = adressesDeLaPage('<p>Careers : recrutement@dupontetfils.fr</p>', { url: 'https://www.dupontetfils.fr/en-gb/careers' })
  assert.equal(choisirAdresse(filiale, { contexte: CONTEXTE }), null)
  // Boîte du groupe entier : choisie à défaut, notée « groupe ».
  const groupe = adressesDeLaPage('<p>Recrutement : global.hr@dupontetfils.fr</p>', { url: 'https://www.dupontetfils.fr/carrieres' })
  assert.deepEqual([choisirAdresse(groupe, { contexte: CONTEXTE }).email, choisirAdresse(groupe, { contexte: CONTEXTE }).groupe], ['global.hr@dupontetfils.fr', true])
})
