import assert from 'node:assert/strict'
import test from 'node:test'
import { texteReconnaissable } from '../functions/_shared/adresses-publiees.mjs'
import { nettoyerHtml } from '../functions/_shared/lecture-web.mjs'
import { domaineEnregistrable, preuveDuSite } from '../functions/_shared/preuve-site.mjs'
import { chercherSurLeSiteV2 } from '../functions/_shared/site-officiel-v2.mjs'

// Preuve par l'adresse postale du registre écrite avec le nom. SIREN fictifs,
// valides selon Luhn (cf. preuve-site.test.mjs).
const SIREN = '999000003'
const PARENT = '812345676'
const AUTRE = '900111220'

const DOMAINE = 'martin-fils.fr'
const url = (chemin) => `https://www.${DOMAINE}${chemin}`
const entreprise = { siren: SIREN, nom: 'MARTIN ET FILS', codePostal: '83000', ville: 'TOULON', adresse: '5 RUE DU PORT 83000 TOULON' }
const ALLUME = Object.freeze({ adresse_postale: true })

function pages(parUrl) {
  return Object.entries(parUrl).map(([adresse, html]) => ({ url: adresse, texte: texteReconnaissable(html) }))
}
function juger(parUrl, surcharge = {}) {
  return preuveDuSite({ pages: pages(parUrl), entreprise, domaine: DOMAINE, options: ALLUME, ...surcharge })
}
const CONTACT = '<h1>Contact</h1><p>Martin et Fils<br>5, rue du Port<br>83000 Toulon</p><p>Tél. 04 94 00 00 00</p>'

test('adresse postale : nom et adresse exacte du registre sur la page contact', () => {
  assert.deepEqual(juger({ [url('/')]: '<h1>Bienvenue</h1>', [url('/contact')]: CONTACT }), {
    type: 'adresse_postale',
    detail: { url: url('/contact') },
  })
  // Mentions légales, et l'établissement de la fiche plutôt que celui de la recherche.
  const fiche = { nom: 'MARTIN ET FILS', etablissement: { codePostal: '83000', commune: 'TOULON', adresse: '12 BD DE STRASBOURG 83000 TOULON' } }
  const legales = juger(
    { [url('/mentions-legales')]: '<h1>Mentions légales</h1><p>Martin et Fils, 12 boulevard de Strasbourg – 83000 Toulon.</p>' },
    { entreprise: { ...entreprise, adresse: null }, fiche },
  )
  assert.deepEqual(legales, { type: 'adresse_postale', detail: { url: url('/mentions-legales') } })
})

test('adresse postale : abréviations dans les deux sens, indice de répétition, saint, zones', () => {
  const cas = [
    ['12 AV DU GENERAL LECLERC 83000 TOULON', '12, avenue du Général-Leclerc, 83000 Toulon'],
    ['12 AVENUE DU GENERAL LECLERC 83000 TOULON', '12 av. du Gal Leclerc - 83000 Toulon'],
    ['2 B RUE DE VILLIERS 83000 TOULON', '2 bis, rue de Villiers 83000 Toulon'],
    ['2 B RUE DE VILLIERS 83000 TOULON', '2B rue de Villiers, 83000 TOULON'],
    ['7 RUE SAINT JEAN 83000 TOULON', '7 r. St-Jean, 83000 Toulon'],
    ['ZI DES PALUDS 40 AVENUE DES TILLEULS 83000 TOULON', 'Z.I. des Paluds, 40 av. des Tilleuls, 83000 Toulon'],
    ['14 ZONE ARTISANALE DES FONTAINES 83000 TOULON', '14, ZA des Fontaines 83000 Toulon'],
    ['3 GRANDE RUE 83000 TOULON', '3 Grande Rue 83000 Toulon'],
  ]
  for (const [registre, ecrite] of cas) {
    const resultat = juger({ [url('/contact')]: `<h2>Nous trouver</h2><p>Martin et Fils</p><p>${ecrite}</p>` }, { entreprise: { ...entreprise, adresse: registre } })
    assert.equal(resultat.type, 'adresse_postale', `${registre} / ${ecrite} : ${JSON.stringify(resultat.detail)}`)
  }
})

test('adresse postale : pied de page de l’accueil, ou mot de contact juste avant', () => {
  const remplissage = '<p>Pains, viennoiseries et pâtisseries maison, cuits chaque matin au feu de bois.</p>'.repeat(5)
  const pied = juger({ [url('/')]: `<main>${remplissage}</main><footer><p>Martin et Fils · 5 rue du Port · 83000 Toulon</p></footer>` })
  assert.deepEqual(pied, { type: 'adresse_postale', detail: { url: url('/') } })
  // Bloc nommé « footer » dans la seconde moitié du document.
  const bloc = juger({ [url('/')]: `<main>${remplissage}</main><div id="footer"><p>Martin et Fils, 5 rue du Port, 83000 Toulon</p></div>` })
  assert.equal(bloc.type, 'adresse_postale')
  const siege = juger({ [url('/qui-sommes-nous')]: `<h1>Notre histoire</h1>${remplissage}<p>Martin et Fils. Siège social : 5 rue du Port, 83000 Toulon.</p>` })
  assert.equal(siege.type, 'adresse_postale')

  // La même adresse dans le corps d'une page quelconque, sans rien qui dise « contact ».
  const ailleurs = juger({ [url('/notre-histoire')]: `<h1>Notre histoire</h1>${remplissage}<p>Martin et Fils a ouvert au 5 rue du Port, 83000 Toulon.</p>${remplissage}` })
  assert.equal(ailleurs.type, null)
  assert.equal(ailleurs.detail.adresse_postale, 'hors_contexte')
  // Un <footer> de citation en haut de page n'est pas le pied du site.
  const citation = juger({ [url('/notre-histoire')]: `<blockquote>Excellent pain<footer>Martin et Fils, 5 rue du Port, 83000 Toulon</footer></blockquote>${remplissage}<footer>© 2026</footer>` })
  assert.equal(citation.type, null)
  assert.equal(citation.detail.adresse_postale, 'hors_contexte')
})

test('adresse postale : registre sans numéro, refusé même si la rue est écrite', () => {
  const resultat = juger({ [url('/contact')]: '<h1>Contact</h1><p>Martin et Fils, rue du Port, 83000 Toulon</p>' }, {
    entreprise: { ...entreprise, adresse: 'RUE DU PORT 83000 TOULON' },
  })
  assert.equal(resultat.type, null)
  assert.equal(resultat.detail.adresse_postale, 'adresse_sans_numero')
  // Un numéro de bâtiment n'est pas un numéro de voie, ni au registre…
  const batiment = juger({ [url('/contact')]: '<h1>Contact</h1><p>Martin et Fils, 3 rue du 8 Mai 1945, 83000 Toulon</p>' }, {
    entreprise: { ...entreprise, adresse: 'BATIMENT 3 RUE DU 8 MAI 1945 83000 TOULON' },
  })
  assert.equal(batiment.type, null)
  assert.equal(batiment.detail.adresse_postale, 'adresse_sans_numero')
  // … ni sur le site.
  const surLeSite = juger({ [url('/contact')]: '<h1>Contact</h1><p>Martin et Fils, Bâtiment 5 rue du Port, 83000 Toulon</p>' })
  assert.equal(surLeSite.type, null)
  assert.equal(surLeSite.detail.adresse_postale, 'adresse_absente_du_site')
  // Un complément sans numéro, ou séparé de lui, ne gêne pas.
  assert.equal(juger({ [url('/contact')]: '<h1>Contact</h1><p>Martin et Fils, Bâtiment B, 5 rue du Port, 83000 Toulon</p>' }).type, 'adresse_postale')
})

test('adresse postale : autre numéro de la même rue', () => {
  for (const ecrite of ['7 rue du Port, 83000 Toulon', '15 rue du Port, 83000 Toulon', '5 bis rue du Port, 83000 Toulon', '5-7 rue du Port, 83000 Toulon']) {
    const resultat = juger({ [url('/contact')]: `<h1>Contact</h1><p>Martin et Fils, ${ecrite}</p>` })
    assert.equal(resultat.type, null, ecrite)
    assert.equal(resultat.detail.adresse_postale, 'adresse_absente_du_site', ecrite)
  }
})

test('adresse postale : même voie dans une autre ville, ou une autre voie qui commence pareil', () => {
  const marseille = juger({ [url('/contact')]: '<h1>Contact</h1><p>Martin et Fils, 5 rue du Port, 13002 Marseille</p>' })
  assert.equal(marseille.type, null)
  assert.equal(marseille.detail.adresse_postale, 'code_postal_different')
  // Le bon code postal plus loin, après celui d'une autre ville : refusé.
  const deux = juger({ [url('/contact')]: '<h1>Contact</h1><p>Martin et Fils, 5 rue du Port 13002 Marseille — atelier : 83000 Toulon</p>' })
  assert.equal(deux.detail.adresse_postale, 'code_postal_different')
  const sansCode = juger({ [url('/contact')]: `<h1>Contact</h1><p>Martin et Fils, 5 rue du Port.</p><p>${'x '.repeat(80)}</p><p>83000 Toulon</p>` })
  assert.equal(sansCode.detail.adresse_postale, 'code_postal_absent')
  for (const ecrite of ['5 rue du Port-Neuf, 83000 Toulon', '5 rue du Port Neuf 83000 Toulon', '5 rue du Port de Plaisance, 83000 Toulon', "5 rue du Port d'Amont, 83000 Toulon"]) {
    const resultat = juger({ [url('/contact')]: `<h1>Contact</h1><p>Martin et Fils, ${ecrite}</p>` })
    assert.equal(resultat.type, null, ecrite)
    assert.equal(resultat.detail.adresse_postale, 'voie_differente', ecrite)
  }
  // Un complément ou la commune après la voie ne la prolongent pas.
  assert.equal(juger({ [url('/contact')]: '<h1>Contact</h1><p>Martin et Fils, 5 rue du Port Bâtiment B 83000 Toulon</p>' }).type, 'adresse_postale')
})

test('adresse postale : adresse seulement sur une page ou un bloc de références', () => {
  const page = '<h1>Ils nous font confiance</h1><p>Martin et Fils, 5 rue du Port, 83000 Toulon</p>'
  for (const chemin of ['/nos-references', '/clients', '/realisations/boulangerie', '/blog/inauguration', '/revendeurs', '/annuaire', '/commerces/boulangerie-martin', '/fiche/12']) {
    const resultat = juger({ [url(chemin)]: page })
    assert.equal(resultat.type, null, chemin)
    assert.equal(resultat.detail.adresse_postale, 'page_de_liste', chemin)
  }
  // Titre de la page : une liste, même sous un chemin neutre.
  assert.equal(juger({ [url('/page-12')]: page }).detail.adresse_postale, 'page_de_liste')
  // Le chantier d'un artisan ou le projet d'une agence : l'adresse du client.
  const chantier = '<nav><ul><li>Accueil</li><li>Services</li><li>Contact</li></ul></nav><h1>Boulangerie Martin et Fils</h1><p>5 rue du Port, 83000 Toulon</p>'
  assert.equal(juger({ [url('/projets/boulangerie-martin')]: chantier }).detail.adresse_postale, 'page_de_liste')
  // Sous un chemin neutre, le « Contact » du menu ne vaut pas contexte.
  assert.equal(juger({ [url('/boulangerie-martin')]: chantier }).detail.adresse_postale, 'hors_contexte')
  // Un mot de chemin n'en contient pas un autre : « /notre-avenir » n'est pas « venir ».
  const avenir = juger({ [url('/notre-avenir')]: '<h1>Demain</h1><p>Martin et Fils, 5 rue du Port, 83000 Toulon</p>' })
  assert.equal(avenir.detail.adresse_postale, 'hors_contexte')
  // Bloc de partenaires sur la page contact.
  const bloc = juger({ [url('/contact')]: '<h1>Contact</h1><p>Écrivez-nous.</p><h2>Nos partenaires</h2><p>Martin et Fils, 5 rue du Port, 83000 Toulon</p>' })
  assert.equal(bloc.type, null)
  assert.equal(bloc.detail.adresse_postale, 'bloc_de_liste')
})

test('adresse postale : une page qui porte plus de trois codes postaux est une liste', () => {
  const agences = ['5 rue du Port, 83000 Toulon', '1 rue Paradis, 13001 Marseille', '2 rue de la Paix, 75002 Paris', '3 rue Masséna, 06000 Nice', '4 cours Lafayette, 69003 Lyon']
  const resultat = juger({ [url('/contact')]: `<h1>Contact</h1><p>Martin et Fils</p>${agences.map((a) => `<p>${a}</p>`).join('')}` })
  assert.equal(resultat.type, null)
  assert.equal(resultat.detail.adresse_postale, 'trop_de_codes_postaux')
  // Trois codes postaux, mais pas un capital, une commande, une boîte postale
  // ou le NIC d'un SIRET en plus.
  const trois = juger({
    [url('/contact')]: `<h1>Contact</h1><p>Martin et Fils, SAS au capital de 10000 €, BP 83100, commande n° 83200, 12500 exemplaires</p>${agences.slice(0, 3).map((a) => `<p>${a}</p>`).join('')}`
      + '<p>Hébergeur : OVH SAS, SIRET 424 761 419 01234</p>',
  })
  assert.equal(trois.type, 'adresse_postale')
  // La boîte postale écrite sur le site entre la voie et le code postal ne le cache pas.
  assert.equal(juger({ [url('/contact')]: '<h1>Contact</h1><p>Martin et Fils, 5 rue du Port, BP 123, 83000 Toulon</p>' }).type, 'adresse_postale')
})

test('adresse postale : le nom doit être écrit sur la page, pas seulement dans le domaine', () => {
  const sansNom = juger({ [url('/contact')]: '<h1>Contact</h1><p>5 rue du Port, 83000 Toulon</p>' })
  assert.equal(sansNom.type, null)
  assert.equal(sansNom.detail.adresse_postale, 'nom_absent')
  const domaineSeul = juger({ [url('/contact')]: '<h1>Contact</h1><p>5 rue du Port, 83000 Toulon — www.martin-fils.fr — contact@martin-fils.fr</p>' })
  assert.equal(domaineSeul.detail.adresse_postale, 'nom_absent')
  // Tous les mots distinctifs d'un même nom : « Martin » seul ne suffit pas pour « Martin et Fils »…
  assert.equal(juger({ [url('/contact')]: '<h1>Contact</h1><p>Garage Martin, 5 rue du Port, 83000 Toulon</p>' }).detail.adresse_postale, 'nom_absent')
  // … mais suffit pour l'enseigne « Boulangerie Martin ».
  const enseigne = juger({ [url('/contact')]: '<h1>Contact</h1><p>Boulangerie Martin, 5 rue du Port, 83000 Toulon</p>' }, { fiche: { enseignes: ['BOULANGERIE MARTIN'] } })
  assert.equal(enseigne.type, 'adresse_postale')
  // Un nom fait des seuls mots de l'adresse ne distingue rien.
  const portNom = juger({ [url('/contact')]: '<h1>Contact</h1><p>Le Port, 5 rue du Port, 83000 Toulon</p>' }, { entreprise: { ...entreprise, nom: 'LE PORT TOULON SARL' } })
  assert.equal(portNom.detail.adresse_postale, 'nom_non_distinctif')
})

test('adresse postale : domaine de messagerie, plateforme, hébergeur partagé ou annuaire', () => {
  const cas = [
    // free.fr rattaché à « F DISTRIBUTION » par l'AFNIC : le faux positif relevé par l'audit.
    ['free.fr', 'domaine_messagerie'],
    ['orange.fr', 'domaine_messagerie'],
    ['martin.perso.orange.fr', 'domaine_messagerie'],
    ['martin.wanadoo.fr', 'domaine_messagerie'],
    ['martin.wixsite.com', 'domaine_plateforme'],
    ['martinetfils.free.fr', 'domaine_plateforme'],
    ['martin.netlify.app', 'domaine_hebergeur'],
    ['martin.github.io', 'domaine_hebergeur'],
    ['annuaire-mairie.fr', 'domaine_annuaire'],
  ]
  for (const [domaine, raison] of cas) {
    const resultat = preuveDuSite({ pages: pages({ [`https://${domaine}/contact`]: CONTACT }), entreprise, domaine, options: ALLUME })
    assert.equal(resultat.type, null, domaine)
    assert.equal(resultat.detail.adresse_postale, raison, domaine)
  }
})

test('adresse postale : centre d’affaires, domiciliation, pépinière, boîte postale', () => {
  const cas = [
    ['CENTRE D AFFAIRES LE NAUTILE 5 RUE DU PORT 83000 TOULON', 'adresse_domiciliation'],
    ["HOTEL D'ENTREPRISES 5 RUE DU PORT 83000 TOULON", 'adresse_domiciliation'],
    ['PEPINIERE D ENTREPRISES 5 RUE DU PORT 83000 TOULON', 'adresse_domiciliation'],
    ['CHEZ M DUPONT 5 RUE DU PORT 83000 TOULON', 'adresse_domiciliation'],
    ['C/O REGUS 5 RUE DU PORT 83000 TOULON', 'adresse_domiciliation'],
    ['DOMICILIATION SEDOM 5 RUE DU PORT 83000 TOULON', 'adresse_domiciliation'],
    ['5 RUE DU PORT BP 123 83000 TOULON', 'adresse_boite_postale'],
    ['5 RUE DU PORT CS 30001 83000 TOULON', 'adresse_boite_postale'],
  ]
  for (const [adresse, raison] of cas) {
    const resultat = juger({ [url('/contact')]: CONTACT }, { entreprise: { ...entreprise, adresse } })
    assert.equal(resultat.type, null, adresse)
    assert.equal(resultat.detail.adresse_postale, raison, adresse)
  }
  // Le siège domicilié n'empêche pas l'établissement cherché, à sa vraie adresse.
  const etablissement = juger({ [url('/contact')]: CONTACT }, {
    fiche: { siege: { codePostal: '75008', commune: 'PARIS', adresse: 'DOMICILIATION 60 RUE DE LA BOETIE 75008 PARIS' } },
  })
  assert.equal(etablissement.type, 'adresse_postale')
})

test('adresse postale : un autre SIREN cité comme éditeur, même d’un parent, refuse la preuve', () => {
  const mentions = (siren) => `<h1>Mentions légales</h1><p>Ce site est édité par Durand SAS, RCS Toulon ${siren.slice(0, 3)} ${siren.slice(3, 6)} ${siren.slice(6)}.</p>`
  const autre = juger({ [url('/mentions-legales')]: mentions(AUTRE), [url('/contact')]: CONTACT })
  assert.equal(autre.type, null)
  assert.equal(autre.veto, 'siren_conflit')
  assert.equal(autre.detail.adresse_postale, 'autre_siren_cite')
  // Le site du parent : pas de veto, mais pas de preuve par l'adresse ; c'est
  // la preuve par le parent, avec ses propres gardes, qui en décide.
  const lues = { [url('/mentions-legales')]: mentions(PARENT), [url('/contact')]: CONTACT }
  const parents = [{ siren: PARENT, naf: '70.10Z', nom: 'DURAND', qualite: 'Président' }]
  const seule = juger(lues, { parents, options: { adresse_postale: true, siren_parent: false } })
  assert.equal(seule.type, null)
  assert.equal(seule.veto, undefined)
  assert.equal(seule.detail.adresse_postale, 'autre_siren_cite')
  assert.equal(juger(lues, { parents }).type, 'siren_parent')
  // L'hébergeur cité dans sa rubrique n'est pas un autre propriétaire.
  const hebergeur = juger({
    [url('/mentions-legales')]: '<h1>Mentions légales</h1><p>Hébergeur : OVH SAS, RCS Lille 424 761 419</p>',
    [url('/contact')]: CONTACT,
  })
  assert.equal(hebergeur.type, 'adresse_postale')
})

test('adresse postale : éteinte par défaut, ne s’allume que sur true', () => {
  const lues = { [url('/contact')]: CONTACT }
  for (const options of [undefined, {}, { adresse_postale: 'oui' }, { adresse_postale: 1 }, { adresse_postale: null }, { siren_parent: true }]) {
    const resultat = preuveDuSite({ pages: pages(lues), entreprise, domaine: DOMAINE, options })
    assert.equal(resultat.type, null, JSON.stringify(options))
    assert.equal(resultat.detail.adresse_postale, 'desactivee', JSON.stringify(options))
  }
  assert.equal(juger(lues).type, 'adresse_postale')
})

test('adresse postale : après le SIREN, avant les autres preuves faibles', () => {
  const avecSiren = juger({ [url('/contact')]: CONTACT, [url('/mentions-legales')]: 'Martin et Fils, RCS Toulon 999 000 003' })
  assert.equal(avecSiren.type, 'siren')
  const titulaire = { organisation: 'Martin et Fils', codePostal: '83000' }
  const avantRdap = juger({ [url('/contact')]: CONTACT }, { titulaire })
  assert.deepEqual(avantRdap, { type: 'adresse_postale', detail: { url: url('/contact') } })
  // Refusée, elle laisse la place aux suivantes.
  const rdap = juger({ [url('/contact')]: '<h1>Contact</h1><p>Écrivez-nous.</p>' }, { titulaire })
  assert.equal(rdap.type, 'rdap_afnic')
})

// ——— Société sœur, homonyme, lieu partagé : la revue du 02/10 ———

const PORT = '5 RUE DU PORT 83000 TOULON'
const REMPLISSAGE = '<p>Texte de présentation de la structure, de son histoire, de ses services et de ses horaires d’ouverture.</p>'.repeat(4)
// Une autre entreprise du registre, jugée sur le site d'un tiers.
function jugerPour(nom, parUrl, { adresse = PORT, ville = 'TOULON', fiche = null } = {}) {
  const domaine = domaineEnregistrable(Object.keys(parUrl)[0])
  const cp = /\d{5}/.exec(adresse)[0]
  return preuveDuSite({ pages: pages(parUrl), entreprise: { siren: SIREN, nom, codePostal: cp, ville, adresse }, fiche, domaine, options: ALLUME })
}

test('adresse postale : société sœur ou homonyme à la même adresse — le nom entier, collé à l’adresse', () => {
  // FP1 : « Dupont Immobilier » cherché, le pied de page de « Dupont Transactions » à la même adresse.
  const soeur = jugerPour('DUPONT IMMOBILIER', {
    'https://www.dupont-transactions.fr/': `<h1>Dupont Transactions</h1><main>${REMPLISSAGE}</main><footer><p>Dupont Transactions · 5 rue du Port · 83000 Toulon</p></footer>`,
  })
  assert.equal(soeur.type, null)
  assert.equal(soeur.detail.adresse_postale, 'nom_absent')
  // La même famille : holding, SCI ou agence immobilière, sur le site de la plomberie.
  const plomberie = { 'https://www.dupont-plomberie.fr/contact': '<h1>Contact</h1><p>Dupont Plomberie, 5 rue du Port, 83000 Toulon</p>' }
  for (const nom of ['DUPONT IMMOBILIER', 'DUPONT HOLDING', 'SCI DUPONT', 'DUPONT (SCI)', 'GARAGE DUPONT']) {
    const resultat = jugerPour(nom, plomberie)
    assert.equal(resultat.type, null, nom)
    assert.equal(resultat.detail.adresse_postale, 'nom_absent', nom)
  }
  // Un nom légal d'un seul mot exige sa forme juridique à côté de lui.
  const signe = { 'https://www.dupont-plomberie.fr/contact': '<h1>Contact</h1><p>Dupont, 5 rue du Port, 83000 Toulon</p>' }
  assert.equal(jugerPour('SCI DUPONT', signe).detail.adresse_postale, 'nom_absent')
  assert.equal(jugerPour('DUPONT (SCI)', signe).detail.adresse_postale, 'nom_absent')
  assert.equal(jugerPour('SCI DUPONT', { 'https://www.sci-dupont.fr/contact': '<h1>Contact</h1><p>S.C.I. Dupont, 5 rue du Port, 83000 Toulon</p>' }).type, 'adresse_postale')
  assert.equal(jugerPour('SARL DUPONT', { 'https://www.dupont.fr/contact': '<h1>Contact</h1><p>Dupont SARL – 5 rue du Port – 83000 Toulon</p>' }).type, 'adresse_postale')
  // Le nom entier, mots de métier compris, ni prolongé ni précédé d'un autre mot.
  assert.equal(jugerPour('DUPONT IMMOBILIER', { 'https://www.dupont-immobilier.fr/contact': '<h1>Contact</h1><p>Dupont Immobilier, 5 rue du Port, 83000 Toulon</p>' }).type, 'adresse_postale')
  for (const ecrit of ['Dupont Immobilier Transactions', 'Agence Dupont Immobilier', 'Dupont. Immobilier']) {
    const resultat = jugerPour('DUPONT IMMOBILIER', { 'https://www.dupont-immo.fr/contact': `<h1>Contact</h1><p>${ecrit}, 5 rue du Port, 83000 Toulon</p>` })
    assert.equal(resultat.detail.adresse_postale, 'nom_absent', ecrit)
  }
  // Les mots du nom épars sur la page ne valent pas le nom collé à l'adresse.
  const epars = juger({ [url('/contact')]: `<h1>Martin et Fils</h1>${REMPLISSAGE}<h2>Contact</h2><p>5 rue du Port, 83000 Toulon</p>` })
  assert.equal(epars.detail.adresse_postale, 'nom_absent')
  // Juste après le code postal, dans le même bloc : admis.
  assert.equal(juger({ [url('/contact')]: '<h1>Contact</h1><p>5 rue du Port, 83000 Toulon – Martin et Fils</p>' }).type, 'adresse_postale')
  // Une enseigne doit être dans le bloc même de l'adresse ; le nom légal peut la précéder d'un bloc.
  const blocs = { [url('/contact')]: '<h1>Contact</h1><p>Boulangerie Martin</p><p>5 rue du Port, 83000 Toulon</p>' }
  assert.equal(juger(blocs, { fiche: { enseignes: ['BOULANGERIE MARTIN'] } }).detail.adresse_postale, 'nom_absent')
  assert.equal(juger({ [url('/contact')]: '<h1>Contact</h1><p>Martin et Fils</p><p>5 rue du Port, 83000 Toulon</p>' }).type, 'adresse_postale')
})

test('adresse postale : une rubrique d’identité qui nomme une autre entité refuse la preuve', () => {
  // FP2 : l'éditeur est « Dupont Plâtrerie » ; « dupont » et « peinture » sont épars.
  const epars = jugerPour('DUPONT PEINTURE', {
    'https://www.dupont-platrerie.fr/mentions-legales': '<h1>Mentions légales</h1><p>Ce site est édité par Dupont Plâtrerie SARL, 5 rue du Port, 83000 Toulon.</p><p>Nos métiers : plâtrerie, isolation, peinture.</p>',
  })
  assert.equal(epars.type, null)
  assert.equal(epars.detail.adresse_postale, 'nom_absent')
  // Notre nom collé à l'adresse sur la page contact, mais un autre éditeur, sans SIREN.
  for (const rubrique of [
    '<p>Ce site est édité par Dupont Plâtrerie SARL.</p>',
    '<p>Éditeur du site : Dupont Plâtrerie</p>',
    '<p>Raison sociale : DUPONT PLATRERIE</p>',
    '<table><tr><td>Dénomination sociale</td><td>Dupont Plâtrerie</td></tr></table>',
    '<p>Ce site est la propriété de la société Dupont Plâtrerie.</p>',
  ]) {
    const resultat = jugerPour('DUPONT PEINTURE', {
      'https://www.dupont-platrerie.fr/mentions-legales': `<h1>Mentions légales</h1>${rubrique}`,
      'https://www.dupont-platrerie.fr/contact': '<h1>Contact</h1><p>Dupont Peinture, 5 rue du Port, 83000 Toulon</p>',
    })
    assert.equal(resultat.type, null, rubrique)
    assert.equal(resultat.detail.adresse_postale, 'autre_editeur', rubrique)
  }
  // Notre nom, notre dirigeant, un métier ou l'étiquette d'un formulaire : rien à refuser.
  const contact = '<h1>Contact</h1><p>Martin et Fils, 5 rue du Port, 83000 Toulon</p>'
  const fiche = { dirigeants: [{ type: 'personne', prenoms: 'Jean Paul', nom: 'MARTIN', qualite: 'Gérant', siren: null }] }
  for (const mentions of [
    'Ce site est édité par Martin et Fils SARL au capital de 10 000 €.',
    'Ce site est édité par Jean Martin, gérant.',
    'Martin et Fils, éditeur de livres de cuisine depuis 1950.',
    '<form><label>Raison sociale :</label><input name="rs"><label>Nom du contact :</label><input name="nom"></form>',
  ]) {
    const resultat = juger({ [url('/mentions-legales')]: `<h1>Mentions légales</h1><p>${mentions}</p>`, [url('/contact')]: contact }, { fiche })
    assert.equal(resultat.type, 'adresse_postale', mentions)
  }
})

test('adresse postale : centre commercial, maison de santé, coworking — au registre ou autour de l’adresse', () => {
  for (const lieu of ['CENTRE COMMERCIAL GRAND VAR', 'C/CIAL GRAND VAR', 'CTRE CCIAL GRAND VAR', 'GALERIE MARCHANDE', 'MAISON DE SANTE', 'POLE SANTE', 'CENTRE MEDICAL', 'COWORKING LE HUB', 'INCUBATEUR TVT']) {
    const resultat = juger({ [url('/contact')]: CONTACT }, { entreprise: { ...entreprise, adresse: `${lieu} 5 RUE DU PORT 83000 TOULON` } })
    assert.equal(resultat.detail.adresse_postale, 'adresse_domiciliation', lieu)
  }
  // FP4 : le registre ne donne que la rue ; l'enseigne est sur l'accueil, l'adresse commune en pied de page.
  const galerie = {
    'https://www.grandvar-shopping.fr/': `<h1>Bienvenue au centre commercial</h1>${REMPLISSAGE}<p>Nouvelle collection chez Jules, -20 % chez Sephora.</p>${REMPLISSAGE}<footer><p>Centre commercial – 1 avenue de l’Université – 83160 La Valette-du-Var</p></footer>`,
  }
  const enseigne = { adresse: '1 AVENUE DE L UNIVERSITE 83160 LA VALETTE-DU-VAR', ville: 'LA VALETTE-DU-VAR', fiche: { nom: 'SAS DISTRI VAR', enseignes: ['JULES'] } }
  assert.equal(jugerPour('SAS DISTRI VAR', galerie, enseigne).detail.adresse_postale, 'nom_absent')
  // L'enseigne collée à l'adresse, mais la galerie écrite autour d'elle.
  const colle = { 'https://www.grandvar-shopping.fr/contact': '<h1>Contact</h1><p>Jules – Centre commercial Grand Var – 1 avenue de l’Université – 83160 La Valette-du-Var</p>' }
  assert.equal(jugerPour('SAS DISTRI VAR', colle, enseigne).detail.adresse_postale, 'adresse_partagee')
  for (const autour of ['Martin et Fils, Pépinière du Port, 5 rue du Port, 83000 Toulon', 'Martin et Fils – Maison de santé du Port – 5 rue du Port, 83000 Toulon', 'Martin et Fils, c/o Coworking du Port, 5 rue du Port, 83000 Toulon']) {
    assert.equal(juger({ [url('/contact')]: `<h1>Contact</h1><p>${autour}</p>` }).detail.adresse_postale, 'adresse_partagee', autour)
  }
  // « Domiciliée » écrit par la société pour son propre siège ne dit rien de tel.
  assert.equal(juger({ [url('/mentions-legales')]: '<h1>Mentions légales</h1><p>Martin et Fils, SARL domiciliée 5 rue du Port, 83000 Toulon</p>' }).type, 'adresse_postale')

  // FP3 et FP5 : l'accueil d'une pépinière ou d'une maison de santé liste ses occupants.
  const pepiniere = (titre) => ({
    'https://www.pepiniere-du-port.fr/': `<h1>La Pépinière du Port</h1>${REMPLISSAGE}<h2>${titre}</h2><ul><li>Martin et Fils</li><li>Durand Conseil</li></ul><footer><p>Pépinière du Port – 5 rue du Port – 83000 Toulon</p></footer>`,
  })
  assert.equal(jugerPour('MARTIN ET FILS', pepiniere('Les entreprises hébergées')).detail.adresse_postale, 'bloc_de_liste')
  assert.equal(jugerPour('MARTIN ET FILS', pepiniere('Ils sont ici')).detail.adresse_postale, 'nom_absent')
  const sante = (titre) => ({
    'https://www.msp-du-port.fr/': `<h1>Maison de santé du Port</h1>${REMPLISSAGE}<h2>${titre}</h2><p>Docteur Pierre Martin, médecin généraliste. Claire Durand, infirmière.</p><footer><p>MSP du Port, 5 rue du Port, 83000 Toulon</p></footer>`,
  })
  assert.equal(jugerPour('SELARL DOCTEUR PIERRE MARTIN', sante('Nos praticiens')).detail.adresse_postale, 'bloc_de_liste')
  assert.equal(jugerPour('SELARL DOCTEUR PIERRE MARTIN', sante('L’équipe')).detail.adresse_postale, 'nom_absent')
  for (const titre of ['À la une', 'Nos enseignes', 'Nos résidents', 'Les start-up du Port']) {
    const bloc = juger({ [url('/contact')]: `<h1>Contact</h1><h2>${titre}</h2><p>Martin et Fils, 5 rue du Port, 83000 Toulon</p>` })
    assert.equal(bloc.detail.adresse_postale, 'bloc_de_liste', titre)
  }
})

test('adresse postale : même code postal, autre commune', () => {
  // FP6 : 01290 couvre Laiz et Crottet, chacune sa Grande Rue.
  const crottet = jugerPour('MARTIN ET FILS', { 'https://www.martin-et-fils-crottet.fr/contact': '<h1>Contact</h1><p>Martin et Fils, 1 Grande Rue, 01290 Crottet</p>' }, {
    adresse: '1 GRANDE RUE 01290 LAIZ', ville: 'LAIZ',
  })
  assert.equal(crottet.type, null)
  assert.equal(crottet.detail.adresse_postale, 'commune_differente')
  // La bonne commune, abrégée ou non ; un cedex, un téléphone ou rien après le code postal.
  const cas = [
    ['ST TROPEZ', 'Martin et Fils, 5 rue du Port, 83990 Saint-Tropez'],
    ['SAINT-TROPEZ', 'Martin et Fils, 5 rue du Port, 83990 St Tropez'],
    ['SAINT-TROPEZ', 'Martin et Fils, 5 rue du Port, 83990 Cedex'],
    ['SAINT-TROPEZ', 'Martin et Fils, 5 rue du Port, 83990 – Tél. 04 94 00 00 00'],
    ['SAINT-TROPEZ', 'Martin et Fils, 5 rue du Port, 83990'],
  ]
  for (const [ville, ecrite] of cas) {
    const resultat = jugerPour('MARTIN ET FILS', { 'https://www.martinetfils.fr/contact': `<h1>Contact</h1><p>${ecrite}</p>` }, { adresse: `5 RUE DU PORT 83990 ${ville}`, ville })
    assert.equal(resultat.type, 'adresse_postale', `${ville} / ${ecrite} : ${JSON.stringify(resultat.detail)}`)
  }
})

test('adresse postale : mentions légales en fiche, nom annoncé puis siège', () => {
  const fiche = '<h1>Mentions légales</h1><h2>Éditeur</h2><p>Raison sociale : Martin et Fils</p><p>Forme juridique : SARL au capital de 10 000 €</p>'
    + '<p>Directeur de la publication : Jean Martin</p><p>Siège social : 5 rue du Port, 83000 Toulon</p><h2>Hébergeur</h2><p>OVH SAS, 2 rue Kellermann, 59100 Roubaix</p>'
  assert.equal(juger({ [url('/mentions-legales')]: fiche }).type, 'adresse_postale')
  const tableau = '<h1>Mentions légales</h1><table><tr><td>Dénomination</td><td>Martin et Fils</td></tr><tr><td>Capital</td><td>10 000 €</td></tr><tr><td>Siège</td><td>5 rue du Port, 83000 Toulon</td></tr></table>'
  assert.equal(juger({ [url('/mentions-legales')]: tableau }).type, 'adresse_postale')
  // Notre nom collé au siège, mais la raison sociale de la page est une autre.
  const soeur = jugerPour('DUPONT IMMOBILIER', {
    'https://www.dupont-transactions.fr/mentions-legales': '<h1>Mentions légales</h1><p>Raison sociale : Dupont Transactions</p><p>Marque : Dupont Immobilier</p><p>Siège social : 5 rue du Port, 83000 Toulon</p>',
  })
  assert.equal(soeur.detail.adresse_postale, 'autre_editeur')
  // Notre nom sous une autre rubrique que celle d'identité, deux blocs avant le siège.
  const marque = jugerPour('DUPONT IMMOBILIER', {
    'https://www.dupont-transactions.fr/mentions-legales': '<h1>Mentions légales</h1><p>Marque : Dupont Immobilier</p><p>Capital : 1 000 €</p><p>Siège social : 5 rue du Port, 83000 Toulon</p>',
  })
  assert.equal(marque.detail.adresse_postale, 'nom_absent')
  // Une autre rubrique entre le nom annoncé et l'adresse : celle de l'hébergeur.
  const hebergeur = jugerPour('MARTIN ET FILS', {
    'https://www.martinetfils.fr/mentions-legales': '<h1>Mentions légales</h1><p>Raison sociale : Martin et Fils</p><p>Hébergeur : Durand Web</p><p>Siège : 2 rue Kellermann, 59100 Roubaix</p>',
  }, { adresse: '2 RUE KELLERMANN 59100 ROUBAIX', ville: 'ROUBAIX' })
  assert.equal(hebergeur.detail.adresse_postale, 'nom_absent')
  // Sans « siège » ni « adresse » devant elle, l'adresse n'est pas annoncée comme la sienne.
  const sansSiege = '<h1>Mentions légales</h1><p>Raison sociale : Martin et Fils</p><p>Forme : SARL</p><p>Nos ateliers : 5 rue du Port, 83000 Toulon</p>'
  assert.equal(juger({ [url('/mentions-legales')]: sansSiege }).detail.adresse_postale, 'nom_absent')
})

test('adresse postale : pages hostiles lues en temps linéaire', () => {
  let debut = Date.now()
  const chevrons = juger({ [url('/contact')]: 'a<'.repeat(750_000) })
  assert.equal(chevrons.type, null)
  assert.ok(Date.now() - debut < 3000, `${Date.now() - debut} ms pour 1,5 Mo`)

  debut = Date.now()
  const repetee = juger({ [url('/')]: `<p>${'Martin 5 rue du Port Neuf 83000 '.repeat(30_000)}</p><footer>${'<footer>'.repeat(10_000)}` })
  assert.equal(repetee.type, null)
  assert.ok(Date.now() - debut < 3000, `${Date.now() - debut} ms pour une adresse répétée`)

  debut = Date.now()
  const points = juger({ [url('/contact')]: `${'a.'.repeat(300_000)} 83000 ${'z.i. '.repeat(50_000)}` })
  assert.equal(points.type, null)
  assert.ok(Date.now() - debut < 3000, `${Date.now() - debut} ms pour des abréviations`)

  // Une balise restée ouverte puis « pied » ou « footer » à chaque phrase : le
  // relevé du pied de page en relisait la suite à chaque mot (5 s pour
  // 600 Ko, au-delà de la limite de calcul d'une fonction). Préparée comme
  // dans la v2, sur une page qui passe le préfiltre (« port » de « transport »).
  const commeV2 = (html) => [{ url: url('/contact'), texte: texteReconnaissable(nettoyerHtml(html).replace(/\s+/g, ' ')) }]
  const phrase = 'Randonnée à pied le long du port de transport, coup de pied. '
  // Le pied nommé n'est cherché que dans la seconde moitié : la balise
  // ouverte y est placée aussi.
  const debutDePage = `<p>${'Texte de la page. '.repeat(17_000)}</p>`
  for (const html of [
    `Prix <a partir de 10 € ${phrase.repeat(10_000)}`,
    `${debutDePage}Prix <a partir de 10 € ${phrase.repeat(4_800)}`,
    `${debutDePage}<div class="x" ${'footer '.repeat(42_000)}`,
    `${debutDePage}<div class="x" ${'colophon pied '.repeat(21_000)} Martin et Fils 5 rue du Port 83000 Toulon`,
  ]) {
    debut = Date.now()
    const resultat = preuveDuSite({ pages: commeV2(html), entreprise, domaine: DOMAINE, options: ALLUME })
    assert.equal(resultat.type, null)
    assert.ok(Date.now() - debut < 3000, `${Date.now() - debut} ms pour ${html.length} caractères`)
  }

  // Le nom et les rubriques d'identité répétés à l'infini autour de l'adresse.
  debut = Date.now()
  const nom = juger({ [url('/contact')]: `<h1>Contact</h1><p>${'Martin et Fils Martin Fils 5 rue du Port 83000 Toulon, '.repeat(12_000)}</p>` })
  assert.equal(nom.type, null)
  assert.ok(Date.now() - debut < 3000, `${Date.now() - debut} ms pour un nom répété`)
  debut = Date.now()
  const rubriques = juger({ [url('/contact')]: `${CONTACT}<p>${'édité par raison sociale : '.repeat(25_000)}</p><form>${'<form>'.repeat(50_000)}` })
  assert.equal(rubriques.detail.adresse_postale, 'autre_editeur')
  assert.ok(Date.now() - debut < 3000, `${Date.now() - debut} ms pour des rubriques répétées`)
})

// ——— De bout en bout dans la recherche v2, sans réseau ———

function toile(routes) {
  const appels = []
  const fetchImplementation = async (adresse) => {
    appels.push(String(adresse))
    const route = routes[String(adresse)]
    if (typeof route === 'string') return new Response(route, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
    return new Response('introuvable', { status: 404, headers: { 'content-type': 'text/html' } })
  }
  return { fetchImplementation, appels }
}
function annuaire(domaines) {
  const connu = (hote) => domaines.includes(hote) || (hote.startsWith('www.') && domaines.includes(hote.slice(4)))
  return {
    a: async (hote) => (connu(hote) ? { statut: 'ok', valeurs: ['93.184.216.34'] } : { statut: 'nxdomain', valeurs: [] }),
    aaaa: async () => ({ statut: 'vide', valeurs: [] }),
    mx: async (domaine) => ({ statut: 'ok', valeurs: [{ exchange: `mx.${domaine}`, priority: 10 }] }),
  }
}
function horloge() {
  let t = 0
  return { maintenant: () => t, attendre: async (ms) => { t += ms } }
}

test('v2 : l’adresse du siège dans la fiche prouve le site, seulement si on l’allume', async () => {
  const SITE = 'https://www.martinetfils.fr'
  const routes = {
    [`${SITE}/`]: '<html><body><h1>Martin et Fils</h1><p>Boulangerie à Toulon depuis 1950.</p><a href="/contact">Contact</a></body></html>',
    [`${SITE}/contact`]: '<h1>Contact</h1><p>Martin et Fils, 5 rue du Port, 83000 Toulon</p><p>Écrivez-nous : bonjour@martinetfils.fr</p>',
  }
  const fiche = {
    siren: SIREN, nom: 'MARTIN ET FILS', sigle: null, nomCommercial: null, enseignes: [], dirigeants: [],
    siege: { siret: `${SIREN}00017`, codePostal: '83000', commune: 'TOULON', adresse: '5 RUE DU PORT 83000 TOULON' },
    etablissement: null, naf: '10.71C', tranche: '03',
  }
  const chercher = (preuves) => {
    const temps = horloge()
    return chercherSurLeSiteV2({ siren: SIREN, nom: 'MARTIN ET FILS', ville: 'TOULON', codePostal: '83000' }, {
      fetchImplementation: toile(routes).fetchImplementation,
      resolveur: annuaire(['martinetfils.fr']),
      maintenant: temps.maintenant,
      attendre: temps.attendre,
      sources: { wikidata: false, osm: false, rdap: false },
      fiche,
      preuves,
    })
  }
  const eteinte = await chercher({ siren_parent: false, rdap_afnic: false, wikidata: false })
  assert.equal(eteinte.site, null)
  assert.equal(eteinte.cause, 'site_non_prouve')

  const allumee = await chercher({ siren_parent: false, rdap_afnic: false, wikidata: false, adresse_postale: true })
  assert.equal(allumee.site, SITE)
  assert.deepEqual(allumee.preuve, { type: 'adresse_postale', detail: { url: `${SITE}/contact` } })
  assert.equal(allumee.email, 'bonjour@martinetfils.fr')
  assert.equal(allumee.nature, 'publiee')
})

test('v2 : la piste vers le site d’une société sœur à la même adresse ne prouve rien', async () => {
  // FP1 de bout en bout : la recherche web rend dupont-transactions.fr pour
  // « Dupont Immobilier » ; son pied de page porte l'adresse du registre.
  const SITE = 'https://www.dupont-transactions.fr'
  const routes = {
    [`${SITE}/`]: `<html><body><h1>Dupont Transactions</h1>${REMPLISSAGE}<a href="/contact">Contact</a><footer><p>Dupont Transactions · 5 rue du Port · 83000 Toulon</p></footer></body></html>`,
    [`${SITE}/contact`]: '<h1>Contact</h1><p>Écrivez à Dupont Transactions : contact@dupont-transactions.fr</p>',
  }
  const fiche = {
    siren: SIREN, nom: 'DUPONT IMMOBILIER', sigle: null, nomCommercial: null, enseignes: [], dirigeants: [],
    siege: { siret: `${SIREN}00017`, codePostal: '83000', commune: 'TOULON', adresse: PORT },
    etablissement: null, naf: '68.31Z', tranche: '03',
  }
  const temps = horloge()
  const toileSoeur = toile(routes)
  const resultat = await chercherSurLeSiteV2({ siren: SIREN, nom: 'DUPONT IMMOBILIER', ville: 'TOULON', codePostal: '83000', adresse: PORT }, {
    fetchImplementation: toileSoeur.fetchImplementation,
    resolveur: annuaire(['dupont-transactions.fr']),
    maintenant: temps.maintenant,
    attendre: temps.attendre,
    sources: { wikidata: false, osm: false, rdap: false },
    fiche,
    pistes: [`${SITE}/`],
    pistesSeules: true,
    preuves: { siren_parent: false, rdap_afnic: false, wikidata: false, adresse_postale: true },
  })
  assert.ok(toileSoeur.appels.includes(`${SITE}/`), 'la piste a bien été lue')
  assert.equal(resultat.site, null)
  assert.equal(resultat.email, null)
  assert.equal(resultat.nature, null)
  assert.equal(resultat.cause, 'site_non_prouve')
})
