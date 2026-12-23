import assert from 'node:assert/strict'
import test from 'node:test'
import { texteReconnaissable } from '../functions/_shared/adresses-publiees.mjs'
import {
  citationsDeSiren,
  domaineEnregistrable,
  nomsProches,
  preuveDuSite,
  sirensCites,
  sirenValide,
} from '../functions/_shared/preuve-site.mjs'

// SIREN fictifs, tous valides selon Luhn ; 424 761 419 est celui d'OVH, cité
// comme hébergeur sur d'innombrables mentions légales.
const SIREN = '999000003'
const PARENT = '812345676'
const AUTRE = '900111220'
const CAC = '777888991'
const FONDS = '500600705'
const HOLDING = '444555668'
const OVH = '424761419'

const DOMAINE = 'dupont-lyon.fr'
const entreprise = { siren: SIREN, nom: 'DUPONT LYON SAS', codePostal: '69003', ville: 'LYON', adresse: '12 AV FELIX FAURE 69003 LYON 3EME' }

// Pages telles que l'appelant les fournit : relues puis passées par texteReconnaissable.
function pages(parUrl) {
  return Object.entries(parUrl).map(([url, html]) => ({ url, texte: texteReconnaissable(html) }))
}
const url = (chemin) => `https://www.${DOMAINE}${chemin}`
const ADRESSE = '<p>Agence de Lyon : 12, av. Félix-Faure &ndash; 69003 Lyon</p>'
const mentionsDu = (siren, nom = 'Dupont Groupe SAS') => `<h1>Mentions légales</h1><p>Ce site est édité par ${nom}, RCS Paris ${siren.slice(0, 3)} ${siren.slice(3, 6)} ${siren.slice(6)}.</p>`
const parent = (surcharge = {}) => ({ siren: PARENT, naf: '70.10Z', nom: 'DUPONT GROUPE', qualite: 'Président', ...surcharge })

test('Luhn : un SIREN plausible, La Poste comprise, jamais neuf chiffres au hasard', () => {
  assert.ok(sirenValide(SIREN))
  assert.ok(sirenValide('356000000'))
  assert.ok(!sirenValide('123456789'))
  assert.ok(!sirenValide('000000000'))
  assert.ok(!sirenValide('38062233'))
})

test('SIREN cités : RCS, SIREN, SIRET et TVA, groupés ou non', () => {
  assert.deepEqual(sirensCites('RCS Toulon 999 000 003'), [SIREN])
  assert.deepEqual(sirensCites('siren : 999.000.003'), [SIREN])
  assert.deepEqual(sirensCites('N° SIRET : 999 000 003 00017'), [SIREN])
  assert.deepEqual(sirensCites('siret 99900000300017'), [SIREN])
  assert.deepEqual(sirensCites('999 000 003 R.C.S. Paris'), [SIREN])
  assert.deepEqual(sirensCites('Immatriculée au registre du commerce et des sociétés de Lyon sous le numéro 999000003'), [SIREN])
  assert.deepEqual(sirensCites(texteReconnaissable('<p><strong>SIREN</strong>&nbsp;: <span>999&nbsp;000&nbsp;003</span></p>')), [SIREN])
  // TVA : le mot suffit ; sans lui, seule une clé exacte (42 ici) est crue.
  assert.deepEqual(sirensCites('N° TVA intracommunautaire : FR 12 999 000 003'), [SIREN])
  assert.deepEqual(sirensCites('fr42999000003'), [SIREN])
  assert.deepEqual(sirensCites('réf. FR12999000003'), [])
  // La Poste : SIRET hors Luhn, SIREN conforme, donc lu.
  assert.deepEqual(sirensCites('SIRET 356 000 000 00048'), ['356000000'])
  assert.deepEqual(sirensCites('RCS Lyon 999 000 003 — SIRET 999 000 003 00017 — TVA FR42999000003'), [SIREN])
  assert.deepEqual(sirensCites(`RCS Lyon 999 000 003. Hébergeur : OVH, RCS Lille ${OVH}`), [SIREN, OVH])
})

test('SIREN cités : Luhn et contexte légal écartent les nombres quelconques', () => {
  assert.deepEqual(sirensCites('SIREN 123 456 789'), [])
  assert.deepEqual(sirensCites('Tél. 999 000 003'), [])
  assert.deepEqual(sirensCites('Commande n° 999 000 003'), [])
  assert.deepEqual(sirensCites('RCS Lyon 1999000003'), [])
  // 125 000 000 passe Luhn : c'est pourtant un capital.
  assert.deepEqual(sirensCites('Au capital de 125 000 000 €, RCS Paris'), [])
  assert.deepEqual(sirensCites('capital social 125 000 000 - RCS Paris'), [])
  assert.deepEqual(sirensCites('SAS au capital de 1 000 €, 999 000 003 RCS Lyon'), [SIREN])
})

test('citations : le SIREN de l’hébergeur est marqué comme celui d’un tiers', () => {
  const texte = 'Ce site est édité par Dupont SAS, RCS Lyon 999 000 003. Hébergeur : OVH SAS au capital de 10 174 560 €, '
    + `RCS Lille Métropole 424 761 419 00045, TVA FR22424761419. Réalisation du site : Pixel SARL, SIRET ${AUTRE}00012`
  assert.deepEqual(citationsDeSiren(texte), [
    { siren: SIREN, tiers: false },
    { siren: OVH, tiers: true },
    { siren: OVH, tiers: true },
    { siren: AUTRE, tiers: true },
  ])
})

test('citations : une rubrique ne vaut que pour sa phrase ou son bloc, et jamais sur un déclencheur ambigu', () => {
  const lire = (html) => citationsDeSiren(texteReconnaissable(html))
  const editeur = [{ siren: AUTRE, tiers: false }]
  // « hébergé par OVH » clôt sa phrase : le numéro suivant est celui de Durand.
  assert.deepEqual(lire('Le site est édité par Durand Distribution SARL et hébergé par OVH. Durand Distribution SARL, '
    + 'au capital de 8 000 €, immatriculée au RCS de Lyon sous le numéro 900 111 220'), editeur)
  // « Date de création » est celle de la société, « webmaster » souvent l'éditeur.
  assert.deepEqual(lire('<p>Raison sociale : Durand Distribution<br>Date de création : 12/03/1998<br>SIREN : 900 111 220</p>'), editeur)
  assert.deepEqual(lire('Date de création : 12/03/1998 — SIREN : 900 111 220'), editeur)
  assert.deepEqual(lire('Webmaster : Paul Durand. SIRET 900 111 220 00012'), editeur)
  assert.deepEqual(lire('Webmaster : Paul Durand, SIRET 900 111 220 00012'), editeur)
  // L'éditeur nommé dans la même phrase que l'hébergeur : le numéro peut être le sien.
  assert.deepEqual(lire('Ce site, édité par Durand SARL et hébergé par OVH, RCS Lyon 900 111 220'), editeur)
  // Un bloc ne déborde pas sur le suivant.
  assert.deepEqual(lire('<p>Hébergeur : OVH SAS</p><p>Durand SARL, RCS Lyon 900 111 220</p>'), editeur)

  // L'hébergeur reste reconnu dans ses formes courantes : titre seul, lignes d'un même paragraphe.
  const ovh = [{ siren: OVH, tiers: true }]
  assert.deepEqual(lire('<h2>Hébergement</h2><p>OVH SAS, 2 rue Kellermann, 59100 Roubaix, RCS Lille 424 761 419</p>'), ovh)
  assert.deepEqual(lire('<p><strong>Hébergeur :</strong> OVH SAS<br>2 rue Kellermann<br>59100 Roubaix<br>RCS Lille 424 761 419</p>'), ovh)
  assert.deepEqual(lire('Hébergeur : OVH S.A.S., R.C.S. Lille 424 761 419'), ovh)
})

test('domaine enregistrable et noms proches', () => {
  assert.equal(domaineEnregistrable('https://www.shop.foo.fr/x?y=1'), 'foo.fr')
  assert.equal(domaineEnregistrable('www.foo.co.uk'), 'foo.co.uk')
  assert.equal(domaineEnregistrable('mairie.asso.fr'), 'mairie.asso.fr')
  assert.equal(domaineEnregistrable(''), null)
  assert.ok(nomsProches('Dupont Lyon', 'DUPONT LYON SAS'))
  assert.ok(nomsProches('ArvandThilor', 'ARVAND THILOR SAS'))
  assert.ok(!nomsProches('Transports', 'TRANSPORTS MARTIN'))
  assert.ok(!nomsProches('Pixel Agence Web', 'DUPONT LYON SAS'))
})

test('domaine enregistrable : deux clients d’un hébergeur de sites ne partagent rien, une IP n’est pas un domaine', () => {
  assert.equal(domaineEnregistrable('https://dupont.wixsite.com/site'), 'dupont.wixsite.com')
  assert.equal(domaineEnregistrable('https://www.dupont.e-monsite.com/'), 'dupont.e-monsite.com')
  assert.equal(domaineEnregistrable('dupont.github.io'), 'dupont.github.io')
  assert.equal(domaineEnregistrable('https://sites.google.com/view/dupont'), null)
  assert.equal(domaineEnregistrable('192.168.1.1'), null)
  assert.equal(domaineEnregistrable('localhost'), null)

  const homonyme = preuveDuSite({
    pages: pages({ 'https://homonyme-dupont.wixsite.com/': '<h1>Dupont Lyon</h1>' }),
    entreprise,
    wikidata: { url: 'https://dupontlyon.wixsite.com/officiel' },
    domaine: 'homonyme-dupont.wixsite.com',
  })
  assert.equal(homonyme.type, null)
  assert.equal(homonyme.detail.wikidata, 'autre_domaine')
})

test('preuve par le SIREN, y compris dans le seul numéro de TVA', () => {
  const simple = preuveDuSite({
    pages: pages({ [url('/')]: 'Accueil', [url('/mentions-legales')]: 'Dupont Lyon SAS, RCS Lyon 999 000 003' }),
    entreprise,
    domaine: DOMAINE,
  })
  assert.deepEqual(simple, { type: 'siren', detail: { url: url('/mentions-legales') } })
  const tva = preuveDuSite({ pages: pages({ [url('/cgv')]: 'TVA intracommunautaire : FR42999000003' }), entreprise, domaine: DOMAINE })
  assert.equal(tva.type, 'siren')
  // Tous les drapeaux éteints : le SIREN prouve toujours.
  const eteints = preuveDuSite({
    pages: pages({ [url('/mentions-legales')]: 'SIREN 999000003' }),
    entreprise,
    domaine: DOMAINE,
    options: { siren_parent: false, rdap_afnic: false, wikidata: false },
  })
  assert.equal(eteints.type, 'siren')
})

test('une page hors du domaine (annuaire) ne prouve rien', () => {
  const resultat = preuveDuSite({
    pages: [{ url: 'https://www.annuaire.example/dupont', texte: 'Dupont Lyon, SIREN 999 000 003' }],
    entreprise,
    domaine: DOMAINE,
  })
  assert.equal(resultat.type, null)
  assert.equal(resultat.raison, 'aucune_preuve')
})

test('domaine absent ou illisible : rien n’est lu, pas même une page d’annuaire', () => {
  const annuaire = [{ url: 'https://www.societe.com/societe/dupont-lyon-999000003.html', texte: 'siren 999 000 003' }]
  const titulaire = { organisation: 'Dupont Lyon', codePostal: '69003' }
  assert.deepEqual(preuveDuSite({ pages: annuaire, entreprise, titulaire }), { type: null, raison: 'domaine_absent' })
  for (const domaine of [undefined, null, '', 'localhost', 'dupont', '192.168.1.1', 'ftp://dupont-lyon.fr', 'https://sites.google.com/view/dupont']) {
    assert.deepEqual(preuveDuSite({ pages: annuaire, entreprise, titulaire, domaine }), { type: null, raison: 'domaine_absent' }, String(domaine))
  }
})

test('parent dirigeant : son SIREN et l’adresse de l’établissement prouvent le site', () => {
  const resultat = preuveDuSite({
    pages: pages({ [url('/mentions-legales')]: mentionsDu(PARENT), [url('/nos-agences')]: ADRESSE }),
    entreprise,
    parents: [parent()],
    domaine: DOMAINE,
  })
  assert.deepEqual(resultat, {
    type: 'siren_parent',
    detail: { parent: PARENT, url: url('/mentions-legales'), condition: 'adresse', preuveUrl: url('/nos-agences') },
  })
  // La qualité peut venir de la fiche ; la rue seule, sans la commune, suffit aussi.
  const parLaFiche = preuveDuSite({
    pages: pages({ [url('/mentions-legales')]: mentionsDu(PARENT), [url('/contact')]: '12 Avenue Felix Faure, 69003' }),
    entreprise,
    fiche: { dirigeants: [{ type: 'morale', siren: PARENT, qualite: 'Gérant' }] },
    parents: [parent({ qualite: undefined })],
    domaine: DOMAINE,
  })
  assert.equal(parLaFiche.type, 'siren_parent')
})

test('parent dirigeant : le nom de la filiale sur une page légale, jamais ailleurs ni confondu avec le parent', () => {
  const mentions = `${mentionsDu(PARENT)}<p>Nos filiales : Dupont Lyon, Dupont Marseille.</p>`
  const legale = preuveDuSite({ pages: pages({ [url('/mentions-legales')]: mentions }), entreprise, parents: [parent()], domaine: DOMAINE })
  assert.equal(legale.type, 'siren_parent')
  assert.equal(legale.detail.condition, 'nom')

  const ailleurs = preuveDuSite({
    pages: pages({ [url('/mentions-legales')]: mentionsDu(PARENT), [url('/blog/dupont-lyon')]: 'Dupont Lyon recrute' }),
    entreprise,
    parents: [parent()],
    domaine: DOMAINE,
  })
  assert.equal(ailleurs.type, null)
  assert.equal(ailleurs.detail.siren_parent, 'ni_adresse_ni_nom')

  const confondu = preuveDuSite({ pages: pages({ [url('/mentions-legales')]: mentions }), entreprise, parents: [parent({ nom: 'DUPONT LYON HOLDING' })], domaine: DOMAINE })
  assert.equal(confondu.type, null)
  assert.equal(confondu.detail.siren_parent, 'ni_adresse_ni_nom')

  const vice = preuveDuSite({ pages: pages({ [url('/mentions-legales')]: mentions }), entreprise, parents: [parent({ qualite: 'Vice-président' })], domaine: DOMAINE })
  assert.equal(vice.detail.siren_parent, 'qualite_non_dirigeante')
})

test('commissaire aux comptes : jamais un parent, et son SIREN n’est pas le nôtre', () => {
  const resultat = preuveDuSite({
    pages: pages({
      [url('/mentions-legales')]: `Commissaire aux comptes : Audit Conseil SA, RCS Lyon ${CAC}`,
      [url('/contact')]: ADRESSE,
    }),
    entreprise,
    parents: [parent({ siren: CAC, naf: '69.20Z', qualite: 'Commissaire aux comptes titulaire' })],
    domaine: DOMAINE,
  })
  assert.equal(resultat.type, null)
  assert.equal(resultat.detail.siren_parent, 'commissaire_aux_comptes')
  assert.equal(resultat.veto, 'siren_conflit')
})

test('fonds président : exclu même avec l’adresse de l’établissement', () => {
  for (const naf of ['66.30Z', '64.30Z']) {
    const resultat = preuveDuSite({
      pages: pages({ [url('/mentions-legales')]: mentionsDu(FONDS, 'Capital Partenaires'), [url('/portefeuille')]: ADRESSE }),
      entreprise,
      parents: [parent({ siren: FONDS, naf, nom: 'CAPITAL PARTENAIRES' })],
      domaine: DOMAINE,
    })
    assert.equal(resultat.type, null, naf)
    assert.equal(resultat.detail.siren_parent, 'fonds', naf)
    // Son SIREN reste celui d'un parent : pas de veto.
    assert.equal(resultat.veto, undefined, naf)
  }
})

test('holding (64.20Z) : l’adresse est exigée, le nom seul ne suffit pas', () => {
  const holding = parent({ siren: HOLDING, naf: '6420Z', nom: 'DG FINANCES' })
  const mentions = `${mentionsDu(HOLDING, 'DG Finances')}<p>Nos filiales : Dupont Lyon.</p>`
  const sansAdresse = preuveDuSite({ pages: pages({ [url('/mentions-legales')]: mentions }), entreprise, parents: [holding], domaine: DOMAINE })
  assert.equal(sansAdresse.type, null)
  assert.equal(sansAdresse.detail.siren_parent, 'holding_sans_adresse')

  const avecAdresse = preuveDuSite({ pages: pages({ [url('/mentions-legales')]: mentions, [url('/contact')]: ADRESSE }), entreprise, parents: [holding], domaine: DOMAINE })
  assert.equal(avecAdresse.type, 'siren_parent')
  assert.equal(avecAdresse.detail.condition, 'adresse')
})

test('parent : l’adresse d’une société sœur ou du parent lui-même ne désigne pas l’établissement', () => {
  // Un restaurant présidé par une holding ; le site évalué est celui d'un garage, sa société sœur.
  const zinc = { siren: SIREN, nom: 'LE PETIT ZINC SAS', codePostal: '75011', ville: 'PARIS 11', adresse: '40 RUE DE LA ROQUETTE 75011 PARIS' }
  const garage = (chemin) => `https://www.garage-voltaire.fr${chemin}`
  const identite = (parentSiren, parentNom) => '<h1>Mentions légales</h1><p>Garage Voltaire SAS, 5 boulevard Voltaire, 75011 Paris. '
    + `RCS Paris 900 111 220.</p><p>Présidente : ${parentNom}, RCS Paris ${parentSiren}.</p>`
  const holding = parent({ siren: HOLDING, naf: '64.20Z', nom: 'MARTIN HOLDING' })
  const soeur = preuveDuSite({
    pages: pages({ [garage('/mentions-legales')]: identite(HOLDING, 'Martin Holding SAS') }),
    entreprise: zinc,
    parents: [holding],
    domaine: 'garage-voltaire.fr',
  })
  assert.equal(soeur.type, null)
  assert.equal(soeur.detail.siren_parent, 'holding_sans_adresse')
  // Le SIREN du parent est cité : ce n'est pas un conflit, seulement une preuve absente.
  assert.equal(soeur.veto, undefined)

  // Parent opérationnel : la commune d'une page contact, ou le nom de la filiale, ne suffit pas sur le site d'une sœur.
  const groupe = parent({ nom: 'MARTIN GROUPE' })
  const operationnel = preuveDuSite({
    pages: pages({
      [garage('/mentions-legales')]: `${identite(PARENT, 'Martin Groupe SAS')}<p>Le groupe Martin réunit Garage Voltaire et Le Petit Zinc.</p>`,
      [garage('/contact')]: '<p>Garage Voltaire – 5 boulevard Voltaire, 75011 Paris</p>',
    }),
    entreprise: zinc,
    parents: [groupe],
    domaine: 'garage-voltaire.fr',
  })
  assert.equal(operationnel.type, null)
  assert.equal(operationnel.detail.siren_parent, 'autre_societe_citee')

  // La rue de l'établissement, elle, le désigne.
  const rue = preuveDuSite({
    pages: pages({
      [garage('/mentions-legales')]: identite(HOLDING, 'Martin Holding SAS'),
      [garage('/nos-etablissements')]: '<p>Le Petit Zinc, 40 rue de la Roquette, 75011 Paris</p>',
    }),
    entreprise: zinc,
    parents: [holding],
    domaine: 'garage-voltaire.fr',
  })
  assert.equal(rue.type, 'siren_parent')
  assert.equal(rue.detail.condition, 'adresse')
  assert.equal(rue.detail.preuveUrl, garage('/nos-etablissements'))

  // Le bloc d'identité du parent, installé dans la même commune, ne compte pas non plus.
  const siegeDuParent = preuveDuSite({
    pages: pages({ [url('/mentions-legales')]: '<p>Ce site est édité par Dupont Groupe SAS, 5 rue Garibaldi, 69003 Lyon, RCS Lyon 812 345 676.</p>' }),
    entreprise,
    parents: [parent()],
    domaine: DOMAINE,
  })
  assert.equal(siegeDuParent.type, null)
  assert.equal(siegeDuParent.detail.siren_parent, 'ni_adresse_ni_nom')
})

test('RDAP AFNIC : même nom et même code postal', () => {
  const sansSiren = pages({ [url('/')]: 'Bienvenue' })
  const ok = preuveDuSite({ pages: sansSiren, entreprise, titulaire: { organisation: 'Dupont Lyon', codePostal: '69003' }, domaine: DOMAINE })
  assert.deepEqual(ok, { type: 'rdap_afnic', detail: { correspondance: 'nom' } })

  // Code postal du siège, nom de l'enseigne.
  const enseigne = preuveDuSite({
    pages: sansSiren,
    entreprise: { ...entreprise, nom: 'MARTIN SARL' },
    fiche: { enseignes: ['Boulangerie des Pentes'], siege: { codePostal: '69001' } },
    titulaire: { organisation: 'BOULANGERIE DES PENTES', codePostal: '69001' },
    domaine: DOMAINE,
  })
  assert.deepEqual(enseigne, { type: 'rdap_afnic', detail: { correspondance: 'enseigne' } })
})

test('RDAP AFNIC : l’agence web qui dépose le domaine, le même nom ailleurs, un nom générique', () => {
  const sansSiren = pages({ [url('/')]: 'Bienvenue' })
  const agence = preuveDuSite({ pages: sansSiren, entreprise, titulaire: { organisation: 'Pixel Agence Web', codePostal: '69003' }, domaine: DOMAINE })
  assert.equal(agence.type, null)
  assert.equal(agence.detail.rdap_afnic, 'nom_different')

  const ailleurs = preuveDuSite({ pages: sansSiren, entreprise, titulaire: { organisation: 'DUPONT LYON', codePostal: '75008' }, domaine: DOMAINE })
  assert.equal(ailleurs.type, null)
  assert.equal(ailleurs.detail.rdap_afnic, 'code_postal_different')

  const generique = preuveDuSite({
    pages: sansSiren,
    entreprise: { ...entreprise, nom: 'TRANSPORTS MARTIN' },
    titulaire: { organisation: 'Transports', codePostal: '69003' },
    domaine: DOMAINE,
  })
  assert.equal(generique.detail.rdap_afnic, 'nom_different')
})

test('Wikidata : même domaine enregistrable et nom légal ou sigle sur le site', () => {
  const accueil = pages({ [url('/')]: '<h1>Bienvenue chez Dupont&nbsp;Lyon</h1>' })
  const ok = preuveDuSite({ pages: accueil, entreprise, wikidata: { url: 'https://www.dupont-lyon.fr/fr/' }, domaine: DOMAINE })
  assert.deepEqual(ok, { type: 'wikidata', detail: { url: url('/') } })

  const sigle = preuveDuSite({
    pages: pages({ [url('/')]: 'Le groupe DLS vous accueille' }),
    entreprise: { ...entreprise, nom: 'DUPONT LYON SERVICES (DLS)' },
    wikidata: { url: 'https://dupont-lyon.fr' },
    domaine: DOMAINE,
  })
  assert.equal(sigle.type, 'wikidata')

  const autre = preuveDuSite({ pages: accueil, entreprise, wikidata: { url: 'https://www.dupont.com/' }, domaine: DOMAINE })
  assert.equal(autre.detail.wikidata, 'autre_domaine')
  const sansNom = preuveDuSite({ pages: pages({ [url('/')]: 'Bienvenue' }), entreprise, wikidata: { url: 'https://www.dupont-lyon.fr/' }, domaine: DOMAINE })
  assert.equal(sansNom.detail.wikidata, 'nom_absent')
})

test('veto : une page légale qui cite un autre SIREN bloque toute preuve faible', () => {
  const titulaire = { organisation: 'Dupont Lyon', codePostal: '69003' }
  const resultat = preuveDuSite({
    pages: pages({ [url('/mentions-legales')]: mentionsDu(AUTRE, 'Durand Distribution SAS') }),
    entreprise,
    titulaire,
    wikidata: { url: `https://${DOMAINE}/` },
    domaine: DOMAINE,
  })
  assert.equal(resultat.type, null)
  assert.equal(resultat.veto, 'siren_conflit')
  assert.equal(resultat.bloquee, 'rdap_afnic')

  // L'hébergeur seul ne vaut pas conflit, sauf si l'on retire cette exception.
  const hebergeur = pages({
    [url('/mentions-legales')]: 'Hébergeur : OVH SAS au capital de 10 174 560 €, RCS Lille Métropole 424 761 419 00045',
  })
  assert.equal(preuveDuSite({ pages: hebergeur, entreprise, titulaire, domaine: DOMAINE }).type, 'rdap_afnic')
  const strict = preuveDuSite({ pages: hebergeur, entreprise, titulaire, domaine: DOMAINE, options: { tiers_hors_veto: false } })
  assert.equal(strict.veto, 'siren_conflit')
})

test('veto : le SIREN de l’éditeur n’est jamais pris pour celui d’un tiers', () => {
  const titulaire = { organisation: 'Dupont Lyon', codePostal: '69003' }
  const mentions = [
    'Le site est édité par Durand Distribution SARL et hébergé par OVH. Durand Distribution SARL, au capital de 8 000 €, '
      + 'immatriculée au RCS de Lyon sous le numéro 900 111 220',
    '<p>Raison sociale : Durand Distribution<br>Date de création : 12/03/1998<br>SIREN : 900 111 220</p>',
    '<p>Webmaster : Paul Durand. SIRET 900 111 220 00012</p>',
  ]
  for (const texte of mentions) {
    const rdap = preuveDuSite({ pages: pages({ [url('/mentions-legales')]: texte }), entreprise, titulaire, domaine: DOMAINE })
    assert.equal(rdap.type, null, texte)
    assert.equal(rdap.veto, 'siren_conflit', texte)
    assert.equal(rdap.bloquee, 'rdap_afnic', texte)
  }
  const wikidata = preuveDuSite({
    pages: pages({ [url('/')]: '<h1>Dupont Lyon</h1>', [url('/mentions-legales')]: mentions[0] }),
    entreprise,
    wikidata: { url: `https://${DOMAINE}` },
    domaine: DOMAINE,
  })
  assert.equal(wikidata.veto, 'siren_conflit')
  assert.equal(wikidata.bloquee, 'wikidata')
})

test('drapeaux : chaque preuve faible se coupe séparément', () => {
  const titulaire = { organisation: 'Dupont Lyon', codePostal: '69003' }
  const sansSiren = pages({ [url('/')]: 'Bienvenue' })
  const sansRdap = preuveDuSite({ pages: sansSiren, entreprise, titulaire, domaine: DOMAINE, options: { rdap_afnic: false } })
  assert.equal(sansRdap.type, null)
  assert.equal(sansRdap.detail.rdap_afnic, 'desactivee')

  const lues = pages({ [url('/mentions-legales')]: mentionsDu(PARENT), [url('/contact')]: ADRESSE })
  const sansParent = preuveDuSite({ pages: lues, entreprise, parents: [parent()], titulaire, domaine: DOMAINE, options: { siren_parent: false } })
  assert.equal(sansParent.type, 'rdap_afnic')
  assert.equal(sansParent.detail.correspondance, 'nom')

  const accueil = pages({ [url('/')]: 'Dupont Lyon' })
  const sansWikidata = preuveDuSite({ pages: accueil, entreprise, wikidata: { url: url('/') }, domaine: DOMAINE, options: { wikidata: false } })
  assert.equal(sansWikidata.type, null)
  assert.equal(sansWikidata.detail.wikidata, 'desactivee')
  assert.equal(preuveDuSite({ pages: accueil, entreprise, wikidata: { url: url('/') }, domaine: DOMAINE }).type, 'wikidata')

  // Une option présente mais vide (`{ rdap_afnic: config.rdap }` sans valeur) ne coupe rien.
  const vide = preuveDuSite({ pages: sansSiren, entreprise, titulaire, domaine: DOMAINE, options: { rdap_afnic: undefined, siren_parent: null } })
  assert.deepEqual(vide, { type: 'rdap_afnic', detail: { correspondance: 'nom' } })
})

test('page hostile : semée de « < » sans « > », elle se lit en temps linéaire', () => {
  // Avant correction, 160 ko de « a< » prenaient plus de 3 s et le temps quadruplait avec la taille.
  let debut = Date.now()
  assert.deepEqual(sirensCites('a<'.repeat(100_000)), [])
  assert.ok(Date.now() - debut < 1000, `${Date.now() - debut} ms pour 200 ko`)

  debut = Date.now()
  const resultat = preuveDuSite({
    pages: [{ url: url('/'), texte: 'a<'.repeat(750_000) }],
    entreprise,
    titulaire: { organisation: 'Dupont Lyon', codePostal: '69003' },
    domaine: DOMAINE,
  })
  assert.equal(resultat.type, 'rdap_afnic')
  assert.ok(Date.now() - debut < 3000, `${Date.now() - debut} ms pour 1,5 Mo`)
})

test('entrées invalides : SIREN absent, rien de prouvé', () => {
  assert.deepEqual(preuveDuSite({ pages: [], entreprise: { siren: '12' } }), { type: null, raison: 'siren_invalide' })
  assert.equal(preuveDuSite().raison, 'siren_invalide')
  const vide = preuveDuSite({ entreprise, domaine: DOMAINE })
  assert.equal(vide.raison, 'aucune_preuve')
  // L'adresse postale et la carte (osm_siret) ne sont essayées que sur demande explicite.
  assert.deepEqual(vide.detail, { adresse_postale: 'desactivee', siren_parent: 'pas_de_parent', rdap_afnic: 'titulaire_absent', wikidata: 'absent', osm_siret: 'desactivee' })
})
