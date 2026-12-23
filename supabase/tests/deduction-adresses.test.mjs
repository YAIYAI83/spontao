import assert from 'node:assert/strict'
import test from 'node:test'
import { SERVICES_PAR_CIBLAGE } from '../functions/_shared/contact-discovery.mjs'
import {
  deduireAdresses,
  evaluerDeduction,
  inferModele,
  normaliserPartie,
} from '../functions/_shared/deduction-adresses.mjs'

// Noms fictifs : aucune personne réelle dans ces essais.
const DOMAINE = 'exemple.fr'
const sur = (locale) => `${locale}@${DOMAINE}`
const dirigeant = (prenoms, nom, qualite = 'Président de SAS') => ({ nom, prenoms, qualite, type_dirigeant: 'personne physique' })
const emails = (liste) => liste.map((adresse) => adresse.email)
const roles = (liste) => liste.filter((adresse) => adresse.motif.startsWith('role:')).map((adresse) => adresse.motif.slice(5))
const personnes = (liste) => liste.filter((adresse) => adresse.motif.startsWith('personne:'))
const pour = (d, tranche = '11') => emails(personnes(deduireAdresses({ domaine: DOMAINE, dirigeants: [d], tranche, max: 50 })))
const retenu = ({ modele, confiance }) => ({ modele, confiance })

test('normaliserPartie : ASCII minuscule, accents, ligatures et apostrophes, séparateur au choix', () => {
  assert.equal(normaliserPartie('Éloïse'), 'eloise')
  assert.equal(normaliserPartie('FRANÇOIS'), 'francois')
  assert.equal(normaliserPartie('Lætitia'), 'laetitia')
  assert.equal(normaliserPartie('Œillet'), 'oeillet')
  assert.equal(normaliserPartie("d'Alembert"), 'dalembert')
  assert.equal(normaliserPartie('O’Neill'), 'oneill')
  assert.equal(normaliserPartie('de la Fontaine'), 'delafontaine')
  assert.equal(normaliserPartie('Jean-Pierre'), 'jeanpierre')
  assert.equal(normaliserPartie('Jean-Pierre', '-'), 'jean-pierre')
  assert.equal(normaliserPartie('  Marie  Claire ', '-'), 'marie-claire')
  assert.equal(normaliserPartie('Marie Claire', '/'), 'marieclaire', 'séparateur inconnu : rien')
  assert.equal(normaliserPartie(null), '')
  assert.equal(normaliserPartie('李'), '')
})

test('rôles : recrutement@ d’abord, contact@ en tête sous dix salariés, adaptés au service', () => {
  const base = { domaine: DOMAINE, max: 50 }
  assert.deepEqual(roles(deduireAdresses(base)), ['recrutement', 'rh', 'contact'])
  assert.deepEqual(deduireAdresses(base)[0], { email: 'recrutement@exemple.fr', motif: 'role:recrutement' })
  for (const tranche of ['NN', '00', '01', '02', '03', 'nn']) {
    assert.deepEqual(roles(deduireAdresses({ ...base, tranche })), ['contact', 'recrutement', 'rh'], tranche)
  }
  assert.deepEqual(roles(deduireAdresses({ ...base, tranche: '11' })), ['recrutement', 'rh', 'contact'])
  assert.deepEqual(roles(deduireAdresses({ ...base, tranche: '32' })), ['recrutement', 'rh', 'emploi', 'contact'])
  assert.deepEqual(roles(deduireAdresses({ ...base, service: SERVICES_PAR_CIBLAGE.systemes })), ['recrutement', 'jobs', 'rh', 'contact'])
  assert.deepEqual(roles(deduireAdresses({ ...base, service: 'developpement', tranche: '01' })), ['contact', 'recrutement', 'jobs', 'rh'])
  assert.deepEqual(roles(deduireAdresses({ ...base, service: 'ressources_humaines' })), ['rh', 'recrutement', 'contact'])
  assert.deepEqual(roles(deduireAdresses({ ...base, service: SERVICES_PAR_CIBLAGE.comptabilite })), ['recrutement', 'rh', 'contact'])
  assert.deepEqual(roles(deduireAdresses({ ...base, service: 'constructor' })), ['recrutement', 'rh', 'contact'], 'clé inconnue ignorée')
})

test('dirigeants : personnes physiques qui dirigent seulement, du plus haut poste au plus bas', () => {
  const dirigeants = [
    { siren: '123456789', denomination: 'HOLDING DURAND', qualite: 'Président', type_dirigeant: 'personne morale' },
    dirigeant('Luc', 'MARTIN', 'Commissaire aux comptes titulaire'),
    dirigeant('Anne', 'PETIT', 'Administrateur'),
    dirigeant('Rémi', 'GARNIER', 'Président du conseil de surveillance'),
    dirigeant('Paul', 'DURAND', 'Directeur général'),
    dirigeant('Nina', 'ROUX', 'Directeur général délégué'),
    dirigeant('Sophie', 'LEROY', 'Présidente'),
  ]
  const adresses = deduireAdresses({ domaine: DOMAINE, dirigeants, tranche: '11', max: 50 })
  assert.ok(!emails(adresses).some((email) => /luc|martin|anne|petit|remi|garnier|holding/.test(email)))
  assert.deepEqual(emails(personnes(adresses)), [
    'sophie.leroy', 's.leroy', 'sophie', 'sleroy',
    'paul.durand', 'p.durand', 'paul', 'pdurand',
    'nina.roux', 'n.roux', 'nina', 'nroux',
  ].map(sur))
  assert.equal(personnes(adresses)[0].motif, 'personne:prenom.nom')
  assert.deepEqual(pour({ nom: 'SANSQUALITE', prenoms: 'Eve', type_dirigeant: 'personne physique' }), [])
  assert.deepEqual(pour({ nom: 'HOLDING', prenoms: 'Groupe', qualite: 'Président', type_dirigeant: 'Personne morale' }), [])
  assert.deepEqual(pour({ nom: 'MOREL', prenoms: 'Ines', qualite: 'Gérante' }).slice(0, 1), [sur('ines.morel')], 'type absent : personne physique')
})

test('dirigeants au format de company-search (dirigeantPublic) : la personne morale sans SIREN reste écartée', () => {
  const publics = [
    { type: 'morale', prenoms: null, nom: 'HOLDING X', qualite: 'Président', siren: null },
    { type: 'personne', prenoms: 'Jean', nom: 'DUPONT', qualite: 'Gérant', siren: null },
    // Administratrice : ne reçoit aucune adresse, mais son nom connu lit le modèle du site.
    { type: 'personne', prenoms: 'Claire', nom: 'MOREAU', qualite: 'Administrateur', siren: null },
  ]
  const adresses = deduireAdresses({ domaine: DOMAINE, observees: ['moreau@exemple.fr'], dirigeants: publics, tranche: '11', max: 50 })
  assert.deepEqual(personnes(adresses)[0], { email: sur('dupont'), motif: 'personne:nom' })
  assert.ok(!emails(adresses).some((email) => /holding|claire/.test(email)), 'ni la holding, ni l’administratrice')
  assert.deepEqual(emails(personnes(adresses)), ['dupont', 'jean.dupont', 'j.dupont', 'jean', 'jdupont'].map(sur))
})

test('modèles par défaut : le prénom seul d’abord jusqu’à cinq salariés', () => {
  const gerant = dirigeant('Hugo', 'BLANC', 'Gérant')
  assert.deepEqual(pour(gerant, '11'), ['hugo.blanc', 'h.blanc', 'hugo', 'hblanc'].map(sur))
  assert.deepEqual(pour(gerant, '03'), ['hugo.blanc', 'h.blanc', 'hugo', 'hblanc'].map(sur))
  for (const tranche of ['NN', '00', '01', '02']) {
    assert.deepEqual(pour(gerant, tranche), ['hugo', 'hugo.blanc', 'h.blanc', 'hblanc'].map(sur), tranche)
  }
})

test('noms : accents, prénoms composés ou multiples, particules', () => {
  assert.deepEqual(pour(dirigeant('Jean-Pierre', 'LEFÈVRE')), ['jean-pierre.lefevre', 'j.lefevre', 'jean-pierre', 'jlefevre'].map(sur))
  assert.equal(pour(dirigeant('Jean Paul Marie', 'DUPONT'))[0], sur('jean.dupont'), 'état civil : premier prénom')
  assert.equal(pour(dirigeant('Marie-Claire Louise', 'DUPONT'))[0], sur('marie-claire.dupont'))
  assert.equal(pour({ prenom: 'Marie Claire', nom: 'Dupont', qualite: 'Gérante' })[0], sur('marie-claire.dupont'), 'prénom d’usage : composé')
  assert.deepEqual(pour(dirigeant('Jean', 'DE LA FONTAINE')).slice(0, 3), ['jean.delafontaine', 'jean.fontaine', 'j.delafontaine'].map(sur))
  assert.deepEqual(pour(dirigeant('Anne', "D'ALEMBERT")).slice(0, 2), ['anne.dalembert', 'anne.alembert'].map(sur))
  const legoff = pour(dirigeant('Yann', 'LE GOFF'))
  assert.equal(legoff[0], sur('yann.legoff'))
  assert.ok(!legoff.includes(sur('yann.goff')), '« le » seul fait partie du nom')
  const compose = pour(dirigeant('Hélène', 'MARTIN-DUPONT'))
  assert.equal(compose[0], sur('helene.martin-dupont'))
  assert.ok(compose.includes(sur('hmartindupont')))
  assert.deepEqual(pour(dirigeant('Zoé', 'ÆLIG')).slice(0, 1), [sur('zoe.aelig')])
  assert.deepEqual(pour(dirigeant('明', '李')), [], 'aucune écriture ASCII : aucune adresse')
})

test('modèle du domaine : lu sur des noms connus ou écrits à côté', () => {
  assert.deepEqual(retenu(inferModele(['dupont.jean@x.fr'], [{ prenom: 'Jean', nom: 'Dupont' }])), { modele: 'nom.prenom', confiance: 1 })
  assert.deepEqual(retenu(inferModele([{ email: 'mmartin@x.fr', nomProche: 'Mme Marie MARTIN, responsable RH' }])), { modele: 'pnom', confiance: 1 })
  assert.equal(inferModele([{ email: 'mmartin@x.fr', nomProche: 'Directrice Marie MARTIN' }]).modele, 'pnom', 'intitulé ignoré')
  // Un mot seul ne se lit que sur un nom du registre : près d'un texte, il vaut lyon@ près de « Agence Lyon ».
  assert.equal(inferModele([{ email: 'lucas@x.fr', nomProche: 'Lucas Bernard' }]).modele, null)
  assert.equal(inferModele(['lucas@x.fr'], [{ prenom: 'Lucas', nom: 'Bernard' }]).modele, 'prenom')
  assert.equal(inferModele(['moreau@x.fr'], [dirigeant('Claire', 'MOREAU')]).modele, 'nom')
  assert.equal(inferModele([{ email: 'jeanpierre.lefevre@x.fr', nomProche: 'Jean-Pierre Lefèvre' }]).modele, 'prenom.nom')
  assert.equal(inferModele(['jp.lefevre@x.fr'], [dirigeant('Jean-Pierre', 'LEFÈVRE')]).modele, 'p.nom')
  assert.equal(inferModele(['paul.dupont@x.fr'], [dirigeant('Jean Paul', 'DUPONT')]).modele, 'prenom.nom', 'second prénom reconnu')
  // Un seul nom connu suffit à lire toutes les formes « x.y » à l'envers.
  assert.deepEqual(
    retenu(inferModele(['dupont.jean@x.fr', 'moreau.claire@x.fr', 'petit.luc@x.fr'], [{ prenom: 'Jean', nom: 'Dupont' }])),
    { modele: 'nom.prenom', confiance: 3 },
  )
})

test('modèle du domaine : lu sur la seule forme, boîtes de fonction et cas ambigus ignorés', () => {
  assert.deepEqual(retenu(inferModele(['a.durand@x.fr', 'b.petit@x.fr', 'claire.moreau@x.fr'])), { modele: 'p.nom', confiance: 2 })
  assert.equal(inferModele(['claire.moreau@x.fr']).modele, 'prenom.nom')
  assert.equal(inferModele(['c-moreau@x.fr']).modele, 'p-nom')
  assert.equal(inferModele(['claire_moreau@x.fr']).modele, 'prenom_nom')
  assert.equal(inferModele(['a.durand@x.fr', 'claire.moreau@x.fr']).modele, 'prenom.nom', 'égalité : ordre de priorité')
  assert.deepEqual(inferModele([
    'service.client@x.fr', 'contact@x.fr', 'direction.generale@x.fr', 'rh.lyon@x.fr',
    'claire@x.fr', 'jean-pierre@x.fr', 'j.dupont2@x.fr', 'pas une adresse', null,
  ]), { modele: null, confiance: 0, votes: {} })
  assert.deepEqual(inferModele(), { modele: null, confiance: 0, votes: {} })
})

test('modèle du domaine : les boîtes d’agence ou de lieu ne passent pas pour des personnes', () => {
  const agences = [
    { email: 'paris@exemple.fr', nomProche: 'Agence Paris' },
    { email: 'lyon@exemple.fr', nomProche: 'Agence Lyon' },
    { email: 'nantes@exemple.fr', nomProche: 'Bureau de Nantes' },
    { email: 'lille@exemple.fr', nomProche: 'Lille Centre' },
    { email: 'de.bordeaux@exemple.fr', nomProche: 'Antenne de Bordeaux' },
  ]
  assert.deepEqual(inferModele(agences), { modele: null, confiance: 0, votes: {} })
  assert.deepEqual(retenu(inferModele([...agences, 'claire.moreau@exemple.fr'])), { modele: 'prenom.nom', confiance: 1 })

  const jean = dirigeant('Jean', 'DUPONT')
  const adresses = deduireAdresses({ domaine: DOMAINE, observees: agences, dirigeants: [jean], tranche: '32' })
  assert.deepEqual(personnes(adresses)[0], { email: sur('jean.dupont'), motif: 'personne:prenom.nom' })
  assert.ok(!emails(adresses).includes(sur('dupont')))

  const mesure = evaluerDeduction({ domaine: DOMAINE, publiees: [...agences, 'jean.dupont@exemple.fr'], dirigeants: [jean], tranche: '32' })
  assert.deepEqual(mesure.details.at(-1), { type: 'personne', dirigeant: 0, modele: 'prenom.nom', rang: 1, rangGlobal: 5, dansLePlafond: true })
  assert.equal(mesure.personnesHit1, 1)
})

test('déduction : le modèle du domaine passe devant les modèles par défaut', () => {
  const dirigeants = [dirigeant('Jean', 'DUPONT'), dirigeant('Claire', 'MOREAU', 'Directrice générale')]
  const adresses = deduireAdresses({
    domaine: DOMAINE,
    observees: ['a.durand@exemple.fr', 'recrutement@exemple.fr', 'b.petit@lyon.exemple.fr'],
    dirigeants,
    tranche: '11',
    max: 50,
  })
  assert.deepEqual(personnes(adresses).slice(0, 3), [
    { email: sur('j.dupont'), motif: 'personne:p.nom' },
    { email: sur('c.moreau'), motif: 'personne:p.nom' },
    { email: sur('jean.dupont'), motif: 'personne:prenom.nom' },
  ])
  assert.deepEqual(roles(adresses), ['rh', 'contact'])
  // Une adresse d'un autre domaine ne dit rien du modèle de celui-ci.
  const ailleurs = deduireAdresses({ domaine: DOMAINE, observees: ['a.durand@autre.fr'], dirigeants, max: 50 })
  assert.equal(personnes(ailleurs)[0].email, sur('jean.dupont'))
})

test('déduction : jamais une adresse déjà écrite sur le site', () => {
  const observees = ['jean.dupont@exemple.fr', 'Contact@Exemple.FR', { email: 'j.dupont@exemple.fr', nomProche: 'Jean Dupont' }]
  const adresses = deduireAdresses({ domaine: DOMAINE, observees, dirigeants: [dirigeant('Jean', 'DUPONT')], max: 50 })
  for (const vue of ['jean.dupont', 'contact', 'j.dupont'].map(sur)) assert.ok(!emails(adresses).includes(vue), vue)
  assert.ok(emails(adresses).includes(sur('recrutement')))
  assert.ok(emails(adresses).includes(sur('jean')))
})

test('déduction : plafond, unicité, syntaxe et domaine', () => {
  const dirigeants = [dirigeant('Émile', 'ZOLA'), dirigeant('Émile', 'ZOLA', 'Gérant')]
  const toutes = deduireAdresses({ domaine: 'WWW.Exemple.FR.', dirigeants, max: 50 })
  assert.ok(toutes.every(({ email }) => /^[a-z0-9]+(?:[._-][a-z0-9]+)*@exemple\.fr$/.test(email)))
  assert.equal(new Set(emails(toutes)).size, toutes.length, 'deux fois le même dirigeant, une seule fois chaque adresse')
  assert.ok(toutes.every((adresse) => Object.keys(adresse).join() === 'email,motif'))
  assert.equal(deduireAdresses({ domaine: DOMAINE, dirigeants }).length, 6, 'plafond par défaut')
  assert.deepEqual(emails(deduireAdresses({ domaine: DOMAINE, max: 2 })), ['recrutement', 'rh'].map(sur))
  assert.deepEqual(deduireAdresses({ domaine: DOMAINE, max: 0 }), [])
  assert.deepEqual(deduireAdresses({ domaine: DOMAINE, max: -3 }), [])
  for (const absent of [null, undefined, '', false, 'beaucoup']) {
    assert.equal(deduireAdresses({ domaine: DOMAINE, dirigeants, max: absent }).length, 6, `max ${absent} : plafond par défaut`)
  }
  assert.throws(() => deduireAdresses({ domaine: 'pas un domaine' }), TypeError)
  assert.throws(() => deduireAdresses({ domaine: 'https://exemple.fr/' }), TypeError)
  assert.throws(() => deduireAdresses(), TypeError)
})

test('mesure hors échantillon : rangs des rôles et des dirigeants, sans donnée personnelle', () => {
  const jean = dirigeant('Jean', 'DUPONT')
  // Site d'une PME : le modèle se lit sur un collègue, la cible est cachée.
  const pme = evaluerDeduction({
    domaine: DOMAINE,
    publiees: ['recrutement@exemple.fr', 'info@exemple.fr', 'jean.dupont@exemple.fr', 'l.bernard@exemple.fr', 'sav@exemple.fr', 'rh@groupe.fr'],
    dirigeants: [jean],
    // La cible laissée par erreur parmi les observées est retirée d'office.
    observeesSansCible: ['claire.moreau@exemple.fr', 'jean.dupont@exemple.fr'],
    tranche: '11',
  })
  assert.deepEqual(
    { ...pme, details: undefined },
    {
      rolesCibles: 2, rolesHit1: 1, rolesHit3: 1, rolesDansLePlafond: 1,
      personnesCibles: 1, personnesHit1: 1, personnesHit3: 1, personnesDansLePlafond: 1, details: undefined,
    },
  )
  assert.deepEqual(pme.details.map((detail) => detail.type), ['role', 'role', 'personne', 'autre', 'fonction', 'hors_domaine'])
  assert.deepEqual(pme.details[0], { type: 'role', role: 'recrutement', rang: 1, rangGlobal: 1, dansLePlafond: true })
  // recrutement@, publiée, reste visible pendant qu'on cache la cible : elle n'est pas reproposée.
  assert.deepEqual(pme.details[2], { type: 'personne', dirigeant: 0, modele: 'prenom.nom', rang: 1, rangGlobal: 3, dansLePlafond: true })
  assert.ok(!/@|jean|dupont|bernard/.test(JSON.stringify(pme.details)), 'rien de personnel dans le détail')

  // Sans autre adresse sur le site : le modèle p.nom n'arrive qu'au second rang.
  const sansIndice = evaluerDeduction({
    domaine: DOMAINE,
    publiees: ['j.dupont@exemple.fr', 'contact@exemple.fr', 'rh@exemple.fr', { email: 'jdupont75@exemple.fr', nomProche: 'M. Jean DUPONT' }],
    dirigeants: [{ siren: '123456789', denomination: 'HOLDING', qualite: 'Président', type_dirigeant: 'personne morale' }, jean],
    tranche: '11',
  })
  assert.equal(sansIndice.rolesCibles, 2)
  assert.equal(sansIndice.rolesHit1, 0)
  assert.equal(sansIndice.rolesHit3, 2)
  assert.equal(sansIndice.personnesCibles, 2, 'rattachée par le nom écrit à côté')
  assert.equal(sansIndice.personnesHit1, 0)
  assert.equal(sansIndice.personnesHit3, 1)
  assert.deepEqual(sansIndice.details[0], { type: 'personne', dirigeant: 1, modele: 'p.nom', rang: 2, rangGlobal: 3, dansLePlafond: true })
  assert.deepEqual(sansIndice.details[3], { type: 'personne', dirigeant: 1, modele: null, rang: null, rangGlobal: null, dansLePlafond: false })

  // Très petite entreprise : contact@ au premier rang.
  const tpe = evaluerDeduction({ domaine: DOMAINE, publiees: ['contact@exemple.fr'], dirigeants: [], tranche: '01' })
  assert.equal(tpe.rolesHit1, 1)

  const total = [pme, sansIndice, tpe].reduce((somme, r) => ({
    rolesHit1: somme.rolesHit1 + r.rolesHit1, personnesHit3: somme.personnesHit3 + r.personnesHit3,
  }), { rolesHit1: 0, personnesHit3: 0 })
  assert.deepEqual(total, { rolesHit1: 2, personnesHit3: 2 })
  assert.throws(() => evaluerDeduction({ domaine: '', publiees: [] }), TypeError)
})

test('mesure : une seule cible cachée à la fois, les autres adresses du site restent des indices', () => {
  const jean = dirigeant('Jean', 'DUPONT')
  const claire = dirigeant('Claire', 'MOREAU', 'Directrice générale')
  // Appel naturel : tout le site dans publiees et dans observeesSansCible.
  const deux = ['j.dupont@exemple.fr', 'c.moreau@exemple.fr']
  const ensemble = evaluerDeduction({ domaine: DOMAINE, publiees: deux, observeesSansCible: deux, dirigeants: [jean, claire], tranche: '11' })
  assert.deepEqual(ensemble.details.map(({ dirigeant: d, rang }) => [d, rang]), [[0, 1], [1, 1]], 'chacune lue sur l’autre')
  assert.equal(ensemble.personnesHit1, 2)

  // Des collègues non dirigeants ne sont pas des cibles, mais montrent le modèle.
  const collegues = ['j.dupont@exemple.fr', 'l.bernard@exemple.fr', 'm.petit@exemple.fr']
  const pme = evaluerDeduction({ domaine: DOMAINE, publiees: collegues, observeesSansCible: collegues, dirigeants: [jean], tranche: '11' })
  assert.deepEqual(pme.details.map((detail) => detail.type), ['personne', 'autre', 'autre'])
  assert.equal(pme.details[0].rang, 1)
})

test('mesure : seules comptent les cibles que le plafond laisserait passer', () => {
  const jean = dirigeant('Jean', 'DUPONT')
  const claire = dirigeant('Claire', 'MOREAU', 'Directrice générale')
  // Sans indice, Jean prend les trois places après les rôles : Claire est coupée.
  const coupee = evaluerDeduction({ domaine: DOMAINE, publiees: ['claire.moreau@exemple.fr'], dirigeants: [jean, claire], tranche: '11' })
  assert.deepEqual(coupee.details[0], { type: 'personne', dirigeant: 1, modele: 'prenom.nom', rang: 1, rangGlobal: 8, dansLePlafond: false })
  assert.deepEqual([coupee.personnesHit1, coupee.personnesHit3, coupee.personnesDansLePlafond], [0, 0, 0])
  const large = evaluerDeduction({ domaine: DOMAINE, publiees: ['claire.moreau@exemple.fr'], dirigeants: [jean, claire], tranche: '11', max: 8 })
  assert.deepEqual([large.personnesHit1, large.personnesDansLePlafond], [1, 1])

  // Quatre rôles à partir de cinquante salariés : le troisième modèle tombe en septième place.
  const grande = evaluerDeduction({ domaine: DOMAINE, publiees: ['jean@exemple.fr'], dirigeants: [jean], tranche: '32' })
  assert.deepEqual(grande.details[0], { type: 'personne', dirigeant: 0, modele: 'prenom', rang: 3, rangGlobal: 7, dansLePlafond: false })
  assert.equal(grande.personnesHit3, 0)
  assert.equal(evaluerDeduction({ domaine: DOMAINE, publiees: ['jean@exemple.fr'], dirigeants: [jean], tranche: '32', max: null }).personnesHit3, 0)
  assert.deepEqual(
    emails(deduireAdresses({ domaine: DOMAINE, dirigeants: [jean], tranche: '32' })),
    ['recrutement', 'rh', 'emploi', 'contact', 'jean.dupont', 'j.dupont'].map(sur),
    'même liste que celle mesurée',
  )
})

test('mesure : une boîte de fonction qui cite un dirigeant n’est pas son adresse', () => {
  const mesure = evaluerDeduction({
    domaine: DOMAINE,
    publiees: [
      { email: 'direction.generale@exemple.fr', nomProche: 'Jean Dupont, Président' },
      { email: 'assistante.direction@exemple.fr', nomProche: 'Assistante de M. Jean DUPONT' },
      { email: 'jdupont75@exemple.fr', nomProche: 'M. Jean DUPONT' },
    ],
    dirigeants: [dirigeant('Jean', 'DUPONT')],
  })
  assert.deepEqual(mesure.details.map((detail) => detail.type), ['fonction', 'fonction', 'personne'])
  assert.equal(mesure.personnesCibles, 1)
})
