// Recherche élargie (recherche-elargie.mjs) et son passage dans la cascade.
// Aucun réseau : moteur, registre, DNS et vérificateur SMTP sont des faux.
// Entreprises, SIREN, domaines et personnes sont fictifs.
import assert from 'node:assert/strict'
import test from 'node:test'

import { dependancesDepuisEnvironnement } from '../functions/_shared/adresse-entreprise.mjs'
import { chercherAdresse, issueDePreparation, provenanceDuContact } from '../functions/_shared/cascade-adresses.mjs'
import {
  APPELS_MAX,
  adresseComparable,
  chercherAdresseElargie,
  domaineDeLEntite,
  entreprisesLiees,
  formulationsElargies,
  formulationsSuite,
  identiteDeLEntreprise,
  liensDuTexte,
  motifElargie,
  qualiteDirigeante,
  rechercheElargieDemandee,
  sirensDuTexte,
  texteCanonique,
  texteDeLaPage,
} from '../functions/_shared/recherche-elargie.mjs'
import { creerRechercheExtraits, sourceInterdite } from '../functions/_shared/recherche-web.mjs'

// ——— Le groupe fictif ———
// EXOMARA MARINE (nous) et EXOMARA MARITIME ET INDUSTRIEL (sœur) sont
// présidées par la même holding, au même siège. Un fonds et un commissaire
// aux comptes figurent aussi au registre : ni l'un ni l'autre ne fait groupe.
const NOUS = '812345676'
const HOLDING = '823456785'
const SOEUR = '834567893'
const FONDS = '845678903'
const AUTRE = '856789011'
const CAC = '867890121'
const AILLEURS = '878901230'
const SIEGE = '12 CHEMIN DU PORT 13015 MARSEILLE'

const ENTREPRISE = { siren: NOUS, nom: 'EXOMARA MARINE', ville: 'MARSEILLE', codePostal: '13015', natureJuridique: '5710' }
const DIRIGEANT = { type: 'personne', prenoms: 'Jean Paul', nom: 'DUPONT', qualite: 'Directeur général', siren: null }
const FICHE = {
  siren: NOUS,
  nom: 'EXOMARA MARINE',
  sigle: null,
  nomCommercial: null,
  enseignes: [],
  siege: { adresse: SIEGE, codePostal: '13015', commune: 'MARSEILLE' },
  dirigeants: [
    { type: 'morale', siren: HOLDING, nom: 'HOLDING ORPHEE', qualite: 'Président de SAS', prenoms: null },
    { type: 'morale', siren: FONDS, nom: 'FONDS CAPITAL TEST', qualite: 'Président', prenoms: null },
    { type: 'morale', siren: CAC, nom: 'AUDIT TEST', qualite: 'Commissaire aux comptes titulaire', prenoms: null },
    DIRIGEANT,
  ],
  naf: '30.11Z',
  tranche: '12',
}

const brut = (siren, nom, { naf, adresse = SIEGE, cp = '13015', dirigeants = [], etat = 'A', nature = '5710' } = {}) => ({
  siren,
  nom_raison_sociale: nom,
  nom_complet: nom,
  activite_principale: naf,
  etat_administratif: etat,
  nature_juridique: nature,
  tranche_effectif_salarie: '21',
  siege: { adresse, code_postal: cp, libelle_commune: 'MARSEILLE', liste_enseignes: [] },
  dirigeants,
})
const presidentHolding = { type_dirigeant: 'personne morale', denomination: 'HOLDING ORPHEE', siren: HOLDING, qualite: 'Président de SAS' }
const REGISTRE = {
  [NOUS]: brut(NOUS, 'EXOMARA MARINE', { naf: '30.11Z', dirigeants: [presidentHolding] }),
  [HOLDING]: brut(HOLDING, 'HOLDING ORPHEE', { naf: '64.20Z' }),
  [FONDS]: brut(FONDS, 'FONDS CAPITAL TEST', { naf: '64.30Z' }),
  [SOEUR]: brut(SOEUR, 'EXOMARA MARITIME ET INDUSTRIEL', { naf: '33.15Z', dirigeants: [presidentHolding] }),
  // Même président, autre adresse : pas une sœur.
  [AILLEURS]: brut(AILLEURS, 'EXOMARA VAR', { naf: '33.15Z', adresse: '3 RUE DU QUAI 83500 LA SEYNE-SUR-MER', cp: '83500', dirigeants: [presidentHolding] }),
}

function registre({ panne = false } = {}) {
  const appels = []
  const fetchImplementation = async (url) => {
    const lien = new URL(String(url))
    appels.push(lien.searchParams.get('q'))
    if (panne) return { ok: false, status: 503, json: async () => ({}) }
    const q = lien.searchParams.get('q')
    let results = []
    if (REGISTRE[q]) results = [REGISTRE[q]]
    else if (q === 'HOLDING ORPHEE') results = [REGISTRE[NOUS], REGISTRE[SOEUR], REGISTRE[AILLEURS]]
    return { ok: true, status: 200, json: async () => ({ results }) }
  }
  return { fetchImplementation, appels }
}

// Domaines fictifs qui reçoivent du courrier ; tout autre est sans MX (les
// domaines devinés à partir du nom n'existent pas, sauf celui de la sœur).
const AVEC_MX = ['exomara-marine.fr', 'exomarami.fr', 'gmail.com', 'exomaramarineservices.fr', 'cabinet-voisin.fr', 'marine-shop.fr']
const resolveur = (sansMx = []) => ({
  a: async () => ({ statut: 'ok', valeurs: ['203.0.113.10'] }),
  aaaa: async () => ({ statut: 'vide', valeurs: [] }),
  mx: async (domaine) => (sansMx.includes(domaine) || !AVEC_MX.includes(domaine)
    ? { statut: 'nxdomain', valeurs: [] }
    : { statut: 'ok', valeurs: [{ exchange: `mx.${domaine}`, priority: 10 }] }),
})

// Faux moteur : un lot de résultats par appel, dans l'ordre.
function moteur(...parAppel) {
  const demandes = []
  const rechercher = async (demande, { surConsommation } = {}) => {
    demandes.push(demande)
    surConsommation?.({ fournisseur: 'parallel', appels: 1, essais: 1 })
    return parAppel[demandes.length - 1] || []
  }
  return { rechercher, demandes }
}
const resultat = (url, ...extraits) => ({ url, titre: '', extraits })

// Faux vérificateur : `conclusions` par adresse, `serveur` pour le domaine.
function smtp(conclusions = {}, serveur = {}) {
  const sessions = []
  const verifier = async (domaine, adresses) => {
    sessions.push({ domaine, adresses })
    return {
      reponse: {
        joignable: true,
        catchAll: false,
        bloque: false,
        ...serveur,
        resultats: adresses.map((email) => ({ email, conclusion: conclusions[email] || 'invalide' })),
      },
    }
  }
  return { verifier, sessions }
}

function depsElargie(surcharge = {}) {
  return {
    fiche: FICHE,
    fetchImplementation: registre().fetchImplementation,
    resolveur: resolveur(),
    personnePhysique: false,
    // Aucune page relue sans le dire : le lecteur poli est remplacé.
    lecteur: { lire: async () => ({ ok: false, cause: 'non_lue' }) },
    ...surcharge,
  }
}
const sansArobase = (valeur, message) => assert.ok(!JSON.stringify(valeur).includes('@'), message)

// ——— Les liens : SIREN, nom et code postal, sœur ———

test('lien par le SIREN, écrit de n’importe quelle façon, jamais un capital', () => {
  const texte = texteCanonique('Capital de 812 345 676 euros. SIRET 812 345 676 00017 — TVA FR12812345676 — RCS 812.345.676')
  const trouves = sirensDuTexte(texte).map((m) => m.siren)
  assert.deepEqual(trouves, [NOUS, NOUS, NOUS])
  assert.deepEqual(sirensDuTexte(texteCanonique('Tél. 1812345676 ou 812345677')), [])
})

test('une adresse liée par le SIREN dans l’extrait : vérifiée par SMTP puis gardée, provenance annuaire_web', async () => {
  const m = moteur([resultat('https://annuaire.example.org/exomara', 'EXOMARA MARINE — SIREN 812 345 676 — Contact : contact@exomara-marine.fr')])
  const s = smtp({ 'contact@exomara-marine.fr': 'valide' })
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m.rechercher, verifier: s.verifier }))
  assert.deepEqual(r.trouvee, {
    email: 'contact@exomara-marine.fr', provenance: 'annuaire_web', relation: 'meme', lien: 'siren',
    motif: 'valide_role', personName: null, roleLabel: null,
  })
  assert.equal(r.appels, 1)
  assert.equal(r.fournisseur, 'parallel')
  assert.deepEqual(s.sessions, [{ domaine: 'exomara-marine.fr', adresses: ['contact@exomara-marine.fr'] }])
  assert.equal(motifElargie(r), 'annuaire_web')
  sansArobase(r.comptes, 'les comptes ne portent aucune adresse')
})

test('lien par le nom exact et le code postal, sans SIREN', async () => {
  const m = moteur([resultat('https://guide.example.org/x', 'EXOMARA MARINE, 13015 Marseille. Écrire à recrutement@exomara-marine.fr')])
  const s = smtp({ 'recrutement@exomara-marine.fr': 'valide' })
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m.rechercher, verifier: s.verifier }))
  assert.equal(r.trouvee?.lien, 'nom_cp')
  assert.equal(r.trouvee?.relation, 'meme')
  assert.equal(r.comptes.liens.nom_cp, 1)

  // Le nom sans le code postal ne suffit pas.
  const sansCp = moteur([resultat('https://guide.example.org/x', 'EXOMARA MARINE à Marseille. recrutement@exomara-marine.fr')])
  const s2 = smtp({ 'recrutement@exomara-marine.fr': 'valide' })
  const r2 = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: sansCp.rechercher, verifier: s2.verifier, appelsMax: 1 }))
  assert.equal(r2.trouvee, null)
  assert.equal(s2.sessions.length, 0)
})

test('société sœur prouvée par le registre : même président personne morale, même siège ; second appel pour elle', async () => {
  const reg = registre()
  const m = moteur(
    [resultat('https://annuaire.example.org/exomara', 'EXOMARA MARINE — SIREN 812345676 — aucune adresse publiée')],
    [resultat('https://annuaire.example.org/nmi', 'EXOMARA MARITIME ET INDUSTRIEL — SIREN 834 567 893 — exomarami@exomarami.fr')],
  )
  const s = smtp({ 'exomarami@exomarami.fr': 'valide' })
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m.rechercher, verifier: s.verifier, fetchImplementation: reg.fetchImplementation }))
  assert.equal(r.trouvee?.email, 'exomarami@exomarami.fr')
  assert.equal(r.trouvee?.provenance, 'groupe_web')
  assert.equal(r.trouvee?.relation, 'soeur')
  assert.equal(r.appels, 2)
  // Le second appel cherche le domaine au sigle de la sœur (deviné : il reçoit
  // du courrier) et son SIREN.
  assert.deepEqual(m.demandes[1].requetes, ['@exomarami.fr', 'exomarami.fr email', 'EXOMARA MARINE mail', SOEUR])
  assert.ok(m.demandes[0].requetes.includes(NOUS))
  assert.equal(r.comptes.entitesLiees, 2, 'la sœur et la holding au même siège')
})

test('lien par l’adresse exacte du siège : le domaine désigne laquelle des sociétés qui y siègent (cas d’un sigle d’annuaire)', async () => {
  // L'annuaire écrit le sigle (« N.M.I. ») et l'adresse du siège, sans SIREN.
  const m = moteur(
    [resultat('https://annuaire.example.org/exomara', 'EXOMARA MARINE — SIREN 812345676 — www.exomarami.fr')],
    [resultat('https://annuaire.example.org/nmi', 'N.M.I. Adresse : 12 ch. du Port, 13015 Marseille. Site web www.exomarami.fr E-mail exomarami@exomarami.fr')],
  )
  const s = smtp({ 'exomarami@exomarami.fr': 'valide' })
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m.rechercher, verifier: s.verifier }))
  assert.equal(r.trouvee?.relation, 'soeur', 'le domaine est celui de la sœur, pas le nôtre')
  assert.equal(r.trouvee?.lien, 'adresse')
  assert.equal(r.trouvee?.provenance, 'groupe_web')
  // Le second appel cherche le domaine vu au premier, comme une personne.
  assert.deepEqual(m.demandes[1].requetes, ['@exomarami.fr', 'exomarami.fr email', 'EXOMARA MARINE mail', SOEUR])
  assert.ok(m.demandes[1].requetes.includes(SOEUR))

  // Un numéro voisin ou un autre code postal ne sont pas notre siège.
  const identites = [identiteDeLEntreprise(ENTREPRISE, FICHE)]
  assert.equal(liensDuTexte(texteCanonique('14 chemin du port 13015 marseille contact@exomara-marine.fr'), identites)[0].motif, 'sans_lien')
  assert.equal(liensDuTexte(texteCanonique('12 chemin du port 13016 marseille contact@exomara-marine.fr'), identites)[0].motif, 'sans_lien')
  assert.equal(liensDuTexte(texteCanonique('12, chemin du Port 13015 contact@exomara-marine.fr'), identites)[0].lien.par, 'adresse')
  // Un domaine sans rapport avec les sociétés de ce siège reste écarté.
  const m2 = moteur([resultat('https://annuaire.example.org/x', '12 chemin du Port 13015 Marseille — Cabinet voisin : contact@cabinet-voisin.fr')])
  const s2 = smtp({ 'contact@cabinet-voisin.fr': 'valide' })
  const r2 = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m2.rechercher, verifier: s2.verifier, appelsMax: 1 }))
  assert.equal(r2.trouvee, null)
  assert.equal(r2.comptes.ecartes.domaine_sans_lien, 1)
  assert.equal(s2.sessions.length, 0)
})

test('sans société liée ni domaine vu, un seul appel', async () => {
  const seule = { ...FICHE, dirigeants: [DIRIGEANT] }
  const m = moteur([resultat('https://annuaire.example.org/x', 'EXOMARA MARINE SIREN 812345676, aucune adresse')], [])
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m.rechercher, verifier: smtp().verifier, fiche: seule }))
  assert.equal(m.demandes.length, 1)
  assert.equal(r.appels, 1)
})

test('ni un fonds, ni un commissaire aux comptes, ni une société à une autre adresse ne font un groupe', async () => {
  const identite = identiteDeLEntreprise(ENTREPRISE, FICHE)
  const liees = await entreprisesLiees(identite, FICHE, { fetchImplementation: registre().fetchImplementation })
  assert.deepEqual(liees.map((l) => [l.siren, l.relation]).sort(), [[HOLDING, 'parent'], [SOEUR, 'soeur']].sort())
  assert.ok(!qualiteDirigeante('Commissaire aux comptes titulaire'))
  assert.ok(!qualiteDirigeante('Commissaire aux comptes suppléant'))
  assert.ok(qualiteDirigeante('Président de SAS'))
  assert.ok(qualiteDirigeante('Gérant'))

  // Seul président : un fonds. Aucune sœur, même au même siège.
  const parFonds = { ...FICHE, dirigeants: [FICHE.dirigeants[1]] }
  assert.deepEqual(await entreprisesLiees(identite, parFonds, { fetchImplementation: registre().fetchImplementation }), [])
  // Siège domicilié : deux sociétés chez le même domiciliataire ne sont pas sœurs.
  assert.equal(adresseComparable('CHEZ DOMICILIATION 10 RUE X 75008 PARIS'), null)
  assert.equal(adresseComparable('BP 12 13015 MARSEILLE'), null)
  // Registre en panne : pas de groupe, rien ne lève.
  assert.deepEqual(await entreprisesLiees(identite, FICHE, { fetchImplementation: registre({ panne: true }).fetchImplementation }), [])
})

// ——— Ce qui est écarté avant tout SMTP ———

test('une entreprise au nom voisin n’est pas la nôtre, même citée près de notre SIREN', async () => {
  const m = moteur([resultat('https://annuaire.example.org/x',
    'EXOMARA MARINE SERVICES, 13015 Marseille : contact@exomaramarineservices.fr',
    'Voir aussi EXOMARA MARINE SIREN 812345676. Société voisine : contact@exomaramarineservices.fr')])
  const s = smtp({ 'contact@exomaramarineservices.fr': 'valide' })
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m.rechercher, verifier: s.verifier, appelsMax: 1 }))
  assert.equal(r.trouvee, null)
  assert.equal(s.sessions.length, 0)
  assert.equal(r.comptes.ecartes.domaine_sans_lien, 1)
  assert.equal(motifElargie(r), 'elargie_sans_lien')
  const identite = identiteDeLEntreprise(ENTREPRISE, FICHE)
  assert.ok(domaineDeLEntite('exomara-marine.fr', identite))
  assert.ok(domaineDeLEntite('groupe-exomara-marine.fr', identite))
  assert.ok(domaineDeLEntite('exomaramarine13.fr', identite))
  assert.ok(domaineDeLEntite('exomara-marine-marseille.fr', identite), 'le nom complet, puis la commune')
  assert.ok(!domaineDeLEntite('exomaramarineservices.fr', identite))
  assert.ok(!domaineDeLEntite('marine-shop.fr', identite))
  assert.ok(!domaineDeLEntite('exomara.fr', identite), 'jamais le premier mot seul')
  assert.ok(!domaineDeLEntite('exomara-marseille.fr', identite))
})

test('un concurrent au nom de métier et de ville n’est pas la nôtre : ni plomberie-marseille.fr, ni garage-toulon.fr', async () => {
  // PLOMBERIE AZUR, à Marseille : un annuaire « Plombiers à Marseille » nous
  // cite, puis la boîte d'un concurrent au domaine fait du métier et de la ville.
  const AZUR = { siren: NOUS, nom: 'PLOMBERIE AZUR', ville: 'MARSEILLE', codePostal: '13015', natureJuridique: '5710' }
  const ficheAzur = { ...FICHE, nom: 'PLOMBERIE AZUR', dirigeants: [] }
  const azur = identiteDeLEntreprise(AZUR, ficheAzur)
  for (const domaine of ['plomberie-marseille.fr', 'plomberie.fr', 'plomberie13.fr', 'marseille-plomberie.fr', 'azur.fr']) {
    assert.ok(!domaineDeLEntite(domaine, azur), domaine)
  }
  assert.ok(domaineDeLEntite('plomberie-azur.fr', azur))
  assert.ok(domaineDeLEntite('plomberieazur-marseille.fr', azur))
  const s = smtp({ 'contact@plomberie-marseille.fr': 'valide' })
  const r = await chercherAdresseElargie(AZUR, depsElargie({
    fiche: ficheAzur,
    resolveur: { ...resolveur(), mx: async () => ({ statut: 'ok', valeurs: [{ exchange: 'mx.exemple', priority: 10 }] }) },
    rechercher: moteur([resultat('https://annuaire.example.org/plombiers-marseille-13015',
      'PLOMBERIE AZUR, 13015 Marseille, tél. 04 00 00 00 00. Plomberie Rapide, 13015 Marseille : contact@plomberie-marseille.fr')]).rechercher,
    verifier: s.verifier,
    appelsMax: 1,
  }))
  assert.equal(r.trouvee, null)
  assert.equal(r.comptes.ecartes.domaine_sans_lien, 1)
  assert.equal(s.sessions.length, 0)

  // DURAND ET FILS, enseigne « GARAGE » au registre, à Toulon : la boîte d'un
  // autre garage, au domaine garage-toulon.fr, n'est pas la sienne, même
  // citée près de son SIREN. Une enseigne générique ne fait pas un nom.
  const DURAND = { siren: NOUS, nom: 'DURAND ET FILS', ville: 'TOULON', codePostal: '83000', natureJuridique: '5710' }
  const ficheDurand = { ...FICHE, nom: 'DURAND ET FILS', enseignes: ['GARAGE'], siege: { adresse: '5 RUE DU PORT 83000 TOULON', codePostal: '83000', commune: 'TOULON' }, dirigeants: [] }
  const durand = identiteDeLEntreprise(DURAND, ficheDurand)
  assert.ok(!domaineDeLEntite('garage-toulon.fr', durand))
  assert.ok(!domaineDeLEntite('garage.fr', durand))
  assert.ok(!domaineDeLEntite('durand.fr', durand), 'jamais le premier mot seul')
  assert.ok(domaineDeLEntite('durand-et-fils.fr', durand))
  const s2 = smtp({ 'contact@garage-toulon.fr': 'valide' })
  const r2 = await chercherAdresseElargie(DURAND, depsElargie({
    fiche: ficheDurand,
    resolveur: { ...resolveur(), mx: async () => ({ statut: 'ok', valeurs: [{ exchange: 'mx.exemple', priority: 10 }] }) },
    rechercher: moteur([resultat('https://annuaire.example.org/garages-toulon', 'DURAND ET FILS SIREN 812345676. Garage voisin : contact@garage-toulon.fr')]).rechercher,
    verifier: s2.verifier,
    appelsMax: 1,
  }))
  assert.equal(r2.trouvee, null)
  assert.equal(s2.sessions.length, 0)

  // Une enseigne distinctive de cinq lettres au moins vaut, exacte.
  const enseigne = identiteDeLEntreprise(DURAND, { ...ficheDurand, enseignes: ['GARAGE VALMONT'] })
  assert.ok(domaineDeLEntite('garagevalmont.fr', enseigne))
  assert.ok(!domaineDeLEntite('garagevalmont-toulon.fr', enseigne), 'aucun affixe autour d’une enseigne')
})

test('un annuaire qui liste une autre société : l’adresse la plus proche d’un autre SIREN est écartée', async () => {
  const texte = texteCanonique(`EXOMARA MARINE SIREN 812345676. ${'x '.repeat(150)} AUTRE CHANTIER SIREN 856789011 contact@exomara-marine.fr`)
  const identites = [identiteDeLEntreprise(ENTREPRISE, FICHE)]
  assert.deepEqual(liensDuTexte(texte, identites).map((l) => l.motif), ['autre_societe'])
  // À égale distance de notre SIREN et d'un autre : ambiguë, écartée aussi.
  const egal = texteCanonique('SIREN 812345676 contact@exomara-marine.fr 856789011 AUTRE CHANTIER')
  assert.deepEqual(liensDuTexte(egal, identites).map((l) => l.motif), ['ambigu'])

  const m = moteur([resultat('https://annuaire.example.org/liste', `EXOMARA MARINE SIREN 812345676. ${'x '.repeat(150)} AUTRE CHANTIER SIREN 856789011 contact@exomara-marine.fr`)])
  const s = smtp({ 'contact@exomara-marine.fr': 'valide' })
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m.rechercher, verifier: s.verifier, appelsMax: 1 }))
  assert.equal(r.trouvee, null)
  assert.equal(s.sessions.length, 0)
  assert.equal(r.comptes.ecartes.autre_societe, 1)
})

test('boîte nominative : écartée et comptée ; celle d’un dirigeant inscrit seulement avec l’accord DEDUCTION_PERSONNES', async () => {
  const m = moteur([resultat('https://annuaire.example.org/x', 'SIREN 812345676 — Responsable : c.martin@exomara-marine.fr')])
  const s = smtp({ 'c.martin@exomara-marine.fr': 'valide' })
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m.rechercher, verifier: s.verifier, appelsMax: 1, personnes: true }))
  assert.equal(r.trouvee, null)
  assert.equal(s.sessions.length, 0)
  assert.equal(r.comptes.ecartes.nominative, 1)
  assert.equal(motifElargie(r), 'elargie_nominative')

  // Sans l'accord écrit (par défaut) : la boîte du dirigeant est une
  // nominative comme une autre, jamais soumise au vérificateur.
  const extrait = 'SIREN 812345676 — Direction : jean.dupont@exomara-marine.fr'
  const sansAccord = smtp({ 'jean.dupont@exomara-marine.fr': 'valide' })
  const r1 = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: moteur([resultat('https://annuaire.example.org/x', extrait)]).rechercher, verifier: sansAccord.verifier, appelsMax: 1 }))
  assert.equal(r1.trouvee, null)
  assert.equal(r1.comptes.ecartes.nominative, 1)
  assert.equal(sansAccord.sessions.length, 0)

  // Avec l'accord : gardée, son nom et sa qualité viennent du registre.
  const s2 = smtp({ 'jean.dupont@exomara-marine.fr': 'valide' })
  const r2 = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: moteur([resultat('https://annuaire.example.org/x', extrait)]).rechercher, verifier: s2.verifier, appelsMax: 1, personnes: true }))
  assert.equal(r2.trouvee?.motif, 'valide_personne')
  assert.equal(r2.trouvee?.personName, 'Jean Dupont', 'nom et qualité viennent du registre')
  assert.equal(r2.trouvee?.roleLabel, 'Directeur général')

  // Jamais sa boîte privée chez une messagerie grand public, même avec l'accord.
  const privee = smtp({ 'j.dupont@orange.fr': 'valide' })
  const r3 = await chercherAdresseElargie(ENTREPRISE, depsElargie({
    rechercher: moteur([resultat('https://annuaire.example.org/x', 'EXOMARA MARINE SIREN 812345676 — Gérant : j.dupont@orange.fr')]).rechercher,
    verifier: privee.verifier,
    appelsMax: 1,
    personnes: true,
  }))
  assert.equal(r3.trouvee, null)
  assert.equal(r3.comptes.ecartes.webmail, 1)
  assert.equal(privee.sessions.length, 0)
})

test('boîte grand public : jamais retenue par la recherche élargie, même liée au SIREN', async () => {
  for (const extrait of [
    'EXOMARA MARINE 13015 Marseille — exomaramarine13@gmail.com',
    'EXOMARA MARINE SIREN 812345676 — exomaramarine13@gmail.com',
  ]) {
    const s = smtp({ 'exomaramarine13@gmail.com': 'valide' })
    const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: moteur([resultat('https://annuaire.example.org/x', extrait)]).rechercher, verifier: s.verifier, appelsMax: 1 }))
    assert.equal(r.trouvee, null)
    assert.equal(r.comptes.ecartes.webmail, 1)
    assert.equal(s.sessions.length, 0)
  }

  // Le voisin d'annuaire : notre SIREN, puis un autre artisan sans SIREN
  // affiché, et sa boîte Gmail faite du métier et de la ville. Elle n'est pas
  // la nôtre.
  const AZUR = { siren: NOUS, nom: 'PLOMBERIE AZUR', ville: 'MARSEILLE', codePostal: '13015', natureJuridique: '5710' }
  const ficheAzur = { ...FICHE, nom: 'PLOMBERIE AZUR', dirigeants: [] }
  const voisin = smtp({ 'plomberie.marseille13@gmail.com': 'valide' })
  const r = await chercherAdresseElargie(AZUR, depsElargie({
    fiche: ficheAzur,
    rechercher: moteur([resultat('https://annuaire.example.org/plombiers-marseille',
      'PLOMBERIE AZUR SIREN 812345676, 13015 Marseille. Autres artisans : Plomberie Rapide, 13015, plomberie.marseille13@gmail.com')]).rechercher,
    verifier: voisin.verifier,
    appelsMax: 1,
  }))
  assert.equal(r.trouvee, null)
  assert.equal(voisin.sessions.length, 0, 'aucune session pour la boîte privée d’un concurrent')
})

test('jamais une archive du web : ni résultat, ni page redirigée, ni adresse à son domaine', async () => {
  assert.ok(sourceInterdite('https://web.archive.org/web/2024/http://www.exomara-marine.fr/'))
  assert.ok(sourceInterdite('https://archive.ph/abc'))
  assert.ok(!sourceInterdite('https://www.exomara-marine.fr/'))
  const m = moteur([
    { url: 'https://web.archive.org/web/2024/http://www.exomara-marine.fr/contact', titre: 'EXOMARA MARINE', extraits: ['SIREN 812345676 contact@exomara-marine.fr'] },
    resultat('https://annuaire.example.org/x', 'EXOMARA MARINE SIREN 812345676 — fiche sans adresse'),
  ])
  const lues = []
  const lecteur = {
    lire: async (url) => {
      lues.push(url)
      return { ok: true, url: 'https://web.archive.org/web/2024/http://www.exomara-marine.fr/', texte: 'SIREN 812345676 contact@exomara-marine.fr' }
    },
  }
  const s = smtp({ 'contact@exomara-marine.fr': 'valide' })
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m.rechercher, verifier: s.verifier, lecteur, appelsMax: 1 }))
  assert.equal(r.trouvee, null)
  assert.equal(r.comptes.ecartes.archive, 1)
  assert.deepEqual(lues, ['https://annuaire.example.org/x'], 'seule la page d’annuaire est relue')
  assert.equal(r.comptes.pagesLues, 0, 'redirigée vers une archive : pas lue pour autant')
  assert.equal(s.sessions.length, 0)
})

test('page relue quand l’extrait ne suffit pas : texte visible, mailto et protection Cloudflare compris', async () => {
  const cle = 0x42
  const masque = [...'contact@exomara-marine.fr'].map((c) => (c.charCodeAt(0) ^ cle).toString(16).padStart(2, '0')).join('')
  const html = `<html><title>EXOMARA MARINE</title><script>var x = "pirate@exomara-marine.fr"</script>
    <p>SIREN 812 345 676</p><p><a href="/cdn-cgi/l/email-protection" data-cfemail="${cle.toString(16)}${masque}">[email protected]</a></p></html>`
  assert.ok(texteDeLaPage(html).includes('contact@exomara-marine.fr'))
  assert.ok(!texteDeLaPage(html).includes('pirate@'), 'jamais le contenu d’un script')
  const m = moteur([resultat('https://annuaire.example.org/exomara', 'EXOMARA MARINE SIREN 812345676 — voir la fiche')])
  const lecteur = { lire: async (url) => ({ ok: true, url, texte: html }) }
  const s = smtp({ 'contact@exomara-marine.fr': 'valide' })
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m.rechercher, verifier: s.verifier, lecteur, appelsMax: 1 }))
  assert.equal(r.trouvee?.email, 'contact@exomara-marine.fr')
  assert.equal(r.comptes.pagesLues, 1)
})

// ——— Le vérificateur décide ———

test('serveur qui accepte tout : rien n’est gardé, compté à part, l’étape conclut', async () => {
  const m = moteur([resultat('https://annuaire.example.org/x', 'SIREN 812345676 contact@exomara-marine.fr')])
  const s = smtp({ 'contact@exomara-marine.fr': 'catch_all' }, { catchAll: true })
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m.rechercher, verifier: s.verifier, appelsMax: 1 }))
  assert.equal(r.trouvee, null)
  assert.equal(r.conclu, true)
  assert.equal(r.comptes.smtp.catch_all, 1)
  assert.equal(motifElargie(r), 'elargie_catch_all')
})

test('serveur muet, vérificateur indisponible ou en attente : rien de conclu', async () => {
  const texte = 'SIREN 812345676 contact@exomara-marine.fr'
  const muet = smtp({ 'contact@exomara-marine.fr': 'inconnu' }, { joignable: false, catchAll: null })
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: moteur([resultat('https://a.example.org/', texte)]).rechercher, verifier: muet.verifier, appelsMax: 1 }))
  assert.deepEqual([r.trouvee, r.conclu, r.raison, r.comptes.smtp.inconnu], [null, false, 'serveur_muet', 1])

  const absent = async () => ({ indisponible: true })
  const r2 = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: moteur([resultat('https://a.example.org/', texte)]).rechercher, verifier: absent }))
  assert.deepEqual([r2.conclu, r2.raison], [false, 'verificateur_indisponible'])

  const patient = async () => ({ enAttente: 90 })
  const r3 = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: moteur([resultat('https://a.example.org/', texte)]).rechercher, verifier: patient }))
  assert.deepEqual([r3.conclu, r3.raison, r3.enAttente], [false, 'verification_en_attente', 90])
})

test('domaine sans MX ou exclu : aucune session SMTP', async () => {
  const m = moteur([resultat('https://annuaire.example.org/x', 'SIREN 812345676 contact@exomara-marine.fr')])
  const s = smtp({ 'contact@exomara-marine.fr': 'valide' })
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m.rechercher, verifier: s.verifier, resolveur: resolveur(['exomara-marine.fr']), appelsMax: 1 }))
  assert.equal(r.trouvee, null)
  assert.equal(r.comptes.ecartes.sans_mx, 1)
  assert.equal(s.sessions.length, 0)

  const exclu = await chercherAdresseElargie(ENTREPRISE, depsElargie({
    rechercher: moteur([resultat('https://annuaire.example.org/x', 'SIREN 812345676 contact@exomara-marine.fr')]).rechercher,
    verifier: async () => ({ exclu: true }),
    appelsMax: 1,
  }))
  assert.equal(exclu.trouvee, null)
  assert.equal(exclu.comptes.ecartes.domaine_exclu, 1)
  assert.equal(exclu.comptes.sessions, 0)
})

// ——— Bornes ———

test('deux appels au moteur au plus par entreprise, quoi que demande l’appelant', async () => {
  const m = moteur([], [], [], [])
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: m.rechercher, verifier: smtp().verifier, appelsMax: 9 }))
  assert.equal(APPELS_MAX, 2)
  assert.equal(m.demandes.length, 2)
  assert.equal(r.appels, 2)
  assert.equal(r.conclu, true)
  assert.equal(motifElargie(r), 'elargie_sans_resultat')
})

test('entrepreneur individuel : rien ne part chez le moteur ; nature inconnue : rien de conclu', async () => {
  const m = moteur([resultat('https://a.example.org/', 'SIREN 812345676 contact@exomara-marine.fr')])
  const ei = await chercherAdresseElargie({ ...ENTREPRISE, natureJuridique: '1000' }, { ...depsElargie({ rechercher: m.rechercher, verifier: smtp().verifier }), personnePhysique: undefined })
  assert.deepEqual([ei.conclu, ei.raison, ei.appels], [true, 'personne_physique', 0])
  const inconnue = await chercherAdresseElargie({ ...ENTREPRISE, natureJuridique: undefined }, {
    ...depsElargie({ rechercher: m.rechercher, verifier: smtp().verifier }),
    personnePhysique: undefined,
    lireNature: async () => null,
  })
  assert.deepEqual([inconnue.conclu, inconnue.raison], [false, 'nature_inconnue'])
  assert.equal(m.demandes.length, 0)
})

test('panne du moteur : rien de conclu ; refus durable distingué', async () => {
  const panne = async () => { throw Object.assign(new Error('recherche_web_indisponible'), { retryable: true }) }
  const r = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: panne, verifier: smtp().verifier }))
  assert.deepEqual([r.conclu, r.raison, r.appels], [false, 'recherche_indisponible', 0])
  const refus = async () => { throw Object.assign(new Error('recherche_web_indisponible'), { definitif: true }) }
  const r2 = await chercherAdresseElargie(ENTREPRISE, depsElargie({ rechercher: refus, verifier: smtp().verifier }))
  assert.equal(r2.raison, 'recherche_refusee')
})

test('second appel : domaine vu avant domaine deviné, sinon la sœur par son nom, son SIREN et son sigle', () => {
  const soeur = { nomsExacts: ['EXOMARA MARITIME ET INDUSTRIEL'], noms: ['EXOMARA MARITIME ET INDUSTRIEL'], ville: 'MARSEILLE', siren: SOEUR }
  const vus = [{ domaine: 'exomaramarine.com', relation: 'meme', n: 0 }, { domaine: 'exomarami.fr', relation: 'soeur', n: 2 }]
  const avecDomaines = formulationsSuite(vus, soeur, { nom: 'EXOMARA MARINE', ville: 'MARSEILLE' })
  assert.deepEqual(avecDomaines.requetes, ['@exomarami.fr', '@exomaramarine.com', 'EXOMARA MARINE mail', SOEUR])
  const sansDomaine = formulationsSuite([], soeur, { nom: 'EXOMARA MARINE', ville: 'MARSEILLE' })
  assert.deepEqual(sansDomaine.requetes, ['EXOMARA MARITIME ET INDUSTRIEL MARSEILLE email contact', SOEUR, 'exomarami email contact', 'EXOMARA MARITIME ET INDUSTRIEL adresse mail'])
  assert.deepEqual(formulationsSuite([], null, { nom: 'EXOMARA MARINE' }).requetes, [], 'ni domaine ni sœur : pas de second appel')
})

test('formulations : « nom ville email contact », sigle calculé, SIREN ; drapeau explicite', () => {
  assert.equal(rechercheElargieDemandee('oui'), true)
  assert.equal(rechercheElargieDemandee(' OUI '), true)
  assert.equal(rechercheElargieDemandee('non'), false)
  assert.equal(rechercheElargieDemandee(undefined), false)
  const nous = formulationsElargies({ nom: 'EXOMARA MARINE', ville: 'MARSEILLE', siren: NOUS })
  assert.ok(nous.requetes.includes('EXOMARA MARINE MARSEILLE email contact'))
  assert.ok(nous.requetes.includes(NOUS))
  const soeur = formulationsElargies({ nom: 'EXOMARA MARITIME ET INDUSTRIEL', ville: 'MARSEILLE', siren: SOEUR, alias: ['exomarami'] })
  assert.ok(soeur.requetes.includes('exomarami email contact'))
})

// ——— Le moteur : annuaires lus, archives refusées ———

test('requête Parallel : annuaires gardés, archives exclues, une requête facturée', async () => {
  const corps = []
  const fetchImplementation = async (url, init) => {
    corps.push({ url: String(url), corps: JSON.parse(init.body), redirect: init.redirect })
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ results: [
        { url: 'https://www.societe.com/societe/exomara-marine-812345676.html', title: 'EXOMARA MARINE', excerpts: ['SIREN 812345676'] },
        { url: 'https://web.archive.org/web/2024/http://exomara-marine.fr/', title: 'archive', excerpts: ['x'] },
      ] }),
      text: async () => '',
    }
  }
  const usages = []
  const rechercher = creerRechercheExtraits({ fournisseurs: [{ nom: 'parallel', cle: 'cle-de-test-parallel-0123456789' }], fetchImplementation, refus: new Set() })
  const resultats = await rechercher({ objectif: 'test', requetes: ['EXOMARA MARINE email contact', NOUS] }, { surConsommation: (u) => usages.push(u) })
  assert.equal(corps.length, 1)
  assert.equal(corps[0].url, 'https://api.parallel.ai/v1/search')
  const exclus = corps[0].corps.advanced_settings.source_policy.exclude_domains
  assert.ok(exclus.includes('web.archive.org') && exclus.includes('archive.org'))
  assert.ok(!exclus.includes('societe.com'), 'les annuaires ne sont pas écartés ici')
  assert.deepEqual(resultats.map((r) => r.url), ['https://www.societe.com/societe/exomara-marine-812345676.html'])
  assert.deepEqual(usages, [{ fournisseur: 'parallel', appels: 1, essais: 1 }])
})

// ——— Dans la cascade ———

const SANS_SITE = Object.freeze({
  site: null, domaine: null, hebergeur: false, preuve: null, origineSite: null, portail: null, email: null, sourceUrl: null,
  rang: null, horsDomaine: false, webmail: false, nature: null, observees: [], mx: null, dirigeants: [], cause: 'site_non_prouve',
})

function fausseBase() {
  const etat = { cache: new Map(), journal: [] }
  const base = {
    lireCache: async (siren) => etat.cache.get(siren) || null,
    ecrireCache: async (ligne) => { etat.cache.set(ligne.siren, ligne) },
    journaliser: async (ligne) => { etat.journal.push(ligne) },
    depenseDuJour: async () => 0,
    appelsGratuitsDuJour: async () => 0,
    recherchesGratuitesRestantes: async () => 0,
  }
  return { base, etat }
}

// Le vérificateur de la cascade : (demande) → réponse, ou lève un 429.
function smtpCascade(conclusions = {}, serveur = {}) {
  const demandes = []
  return {
    demandes,
    smtp: {
      verifier: async (demande) => {
        demandes.push(demande)
        if (serveur.occupeS) throw Object.assign(new Error('smtp_indisponible'), { status: 429, retryable: true, retryAfterS: serveur.occupeS })
        return {
          domaine: demande.domaine, joignable: true, catchAll: false, bloque: false, ...serveur,
          resultats: demande.adresses.map((email) => ({ email, conclusion: conclusions[email] || 'invalide' })),
        }
      },
      attendre: async () => {},
      attenteMaxMs: 45_000,
    },
  }
}

function depsCascade(base, { extraits = [[]], smtpFaux = smtpCascade(), surcharge = {} } = {}) {
  const m = moteur(...extraits)
  const appelsElargie = []
  return {
    m,
    appelsElargie,
    deps: {
      base,
      maintenant: new Date('2026-10-08T10:00:00Z'),
      versionSite: 2,
      siteV2: async () => SANS_SITE,
      resolveur: resolveur(),
      optionsV2: { fiche: FICHE },
      fetchImplementation: async () => { throw new Error('aucun réseau dans ces essais') },
      natureJuridique: async () => ({ natureJuridique: '5710', entrepreneurIndividuel: false }),
      smtp: smtpFaux.smtp,
      // Câblage comme adresse-entreprise.mjs : le vérificateur de l'appelant
      // est remplacé par celui que passe la cascade.
      rechercheElargie: (entreprise, options) => {
        appelsElargie.push(options)
        return chercherAdresseElargie(entreprise, {
          rechercher: m.rechercher,
          resolveur: resolveur(),
          verifier: async () => { throw new Error('le vérificateur câblé ne doit pas servir') },
          fetchImplementation: registre().fetchImplementation,
          lecteur: { lire: async () => ({ ok: false }) },
          ...options,
        })
      },
      ...surcharge,
    },
  }
}

test('cascade : adresse liée et confirmée → « verifiee_web », motif annuaire_web, rien de brut au cache', async () => {
  const { base, etat } = fausseBase()
  const s = smtpCascade({ 'contact@exomara-marine.fr': 'valide' })
  const { deps, appelsElargie } = depsCascade(base, {
    extraits: [[resultat('https://annuaire.example.org/exomara', 'EXOMARA MARINE SIREN 812345676 contact@exomara-marine.fr')]],
    smtpFaux: s,
  })
  const trouvee = await chercherAdresse(ENTREPRISE, deps)
  assert.equal(trouvee.email, 'contact@exomara-marine.fr')
  // Relevée sur le web, à son propre domaine, confirmée par son serveur :
  // jamais « déduite, non publiée par elle ».
  assert.equal(trouvee.nature, 'verifiee_web')
  assert.equal(provenanceDuContact(trouvee).fournisseur, 'smtp-spontao:valid:role:web')
  assert.equal(provenanceDuContact(trouvee).statut, 'verified')
  assert.equal(trouvee.etape, 'recherche_web')
  assert.equal(appelsElargie[0].fiche, FICHE, 'la fiche lue par la v2 est reprise')
  assert.equal(appelsElargie[0].personnePhysique, false)
  assert.equal(appelsElargie[0].personnes, false, 'sans DEDUCTION_PERSONNES, aucune boîte nominative')
  assert.deepEqual(s.demandes, [{ domaine: 'exomara-marine.fr', adresses: ['contact@exomara-marine.fr'] }])
  const ligne = etat.cache.get(NOUS)
  assert.equal(ligne.source_url, null, 'aucune page du moteur au cache commun')
  assert.equal(ligne.nature, 'verifiee_web')
  assert.ok(ligne.verifie_le)
  const cout = etat.journal.find((l) => l.etape === 'recherche_web' && l.fournisseur === 'parallel')
  assert.deepEqual([cout.motif, cout.recherches_web, cout.cout_usd, cout.trouvee], ['annuaire_web', 1, 0.001, true])
  assert.ok(etat.journal.some((l) => l.etape === 'smtp' && l.motif === 'elargie:valide'))
  sansArobase(etat.journal, 'jamais d’adresse dans le journal')
})

test('cascade en préparation : la carte est prête, sans adresse rendue ni écrite au journal', async () => {
  const { base, etat } = fausseBase()
  const s = smtpCascade({ 'exomarami@exomarami.fr': 'valide' })
  const { deps } = depsCascade(base, {
    extraits: [[], [resultat('https://annuaire.example.org/nmi', 'EXOMARA MARITIME ET INDUSTRIEL SIREN 834567893 exomarami@exomarami.fr')]],
    smtpFaux: s,
  })
  const r = await chercherAdresse(ENTREPRISE, { ...deps, preparation: true })
  // La boîte d'une société sœur : dite « du groupe », jamais « de son serveur ».
  assert.deepEqual(r, { prete: true, nature: 'verifiee_groupe', portail: null, motif: null, raison: null, reessayerDansS: null })
  sansArobase(r, 'le résultat de préparation ne porte pas l’adresse')
  sansArobase(issueDePreparation(r), 'ni l’issue écrite en base')
  sansArobase(etat.journal, 'ni le journal')
  assert.ok(etat.journal.some((l) => l.motif === 'groupe_web'))
  assert.equal(etat.cache.get(NOUS).nature, 'verifiee_groupe')
  assert.equal(provenanceDuContact({ nature: 'verifiee_groupe', motif: 'valide_role' }).fournisseur, 'smtp-spontao:valid:role:groupe')
})

test('cascade : le vérificateur occupé au-delà de l’attente → « en attente », rien au cache ni payé', async () => {
  const { base, etat } = fausseBase()
  const essais = []
  base.peutEssayer = async () => { essais.push('peut') }
  base.noterEssai = async () => { essais.push('note') }
  const { deps } = depsCascade(base, {
    extraits: [[resultat('https://annuaire.example.org/x', 'SIREN 812345676 contact@exomara-marine.fr')]],
    smtpFaux: smtpCascade({}, { occupeS: 120 }),
  })
  await assert.rejects(chercherAdresse(ENTREPRISE, deps), (e) => e.message === 'verification_en_attente' && e.retryAfterS === 120)
  // Aucune adresse au cache ; seulement la mémoire que l'élargie a été payée
  // sans conclure, pour qu'aucune préparation ne la repaie.
  assert.deepEqual([...etat.cache.values()].map((l) => [l.statut, l.email, l.reprise]), [['en_suspens', null, { elargie: 'non_conclue' }]])
  assert.ok(etat.journal.some((l) => l.motif === 'elargie:en_attente'))
})

test('cascade : catch-all ou rien de lié → l’entreprise est conclue sans adresse ; serveur muet → rien de conclu', async () => {
  const { base, etat } = fausseBase()
  const { deps } = depsCascade(base, {
    extraits: [[resultat('https://annuaire.example.org/x', 'SIREN 812345676 contact@exomara-marine.fr')], []],
    smtpFaux: smtpCascade({ 'contact@exomara-marine.fr': 'catch_all' }, { catchAll: true }),
  })
  assert.equal(await chercherAdresse(ENTREPRISE, deps), null)
  assert.equal(etat.cache.get(NOUS).statut, 'introuvable')
  assert.equal(etat.journal.find((l) => l.etape === 'recherche_web' && l.fournisseur === 'parallel').motif, 'elargie_catch_all')

  const { base: base2, etat: etat2 } = fausseBase()
  const nonConclus = []
  const { deps: deps2 } = depsCascade(base2, {
    extraits: [[resultat('https://annuaire.example.org/x', 'SIREN 812345676 contact@exomara-marine.fr')], []],
    smtpFaux: smtpCascade({}, { joignable: false, catchAll: null }),
  })
  assert.equal(await chercherAdresse(ENTREPRISE, { ...deps2, surNonConclu: (m) => nonConclus.push(m) }), null)
  assert.deepEqual([...etat2.cache.values()].map((l) => [l.statut, l.email]), [['en_suspens', null]], 'aucun cache négatif sur un silence')
  assert.deepEqual(nonConclus, ['serveur_muet'])
})

test('préparation : la recherche élargie se paie une fois par entreprise, jamais à chaque reprise (serveur muet)', async () => {
  // Le cas qui a motivé l'étape : une messagerie protégée qui ne répond pas.
  const { base, etat } = fausseBase()
  const sessions = smtpCascade({}, { joignable: false, catchAll: null })
  const { deps, m } = depsCascade(base, {
    extraits: [[resultat('https://annuaire.example.org/x', 'EXOMARA MARINE SIREN 812345676 contact@exomara-marine.fr')]],
    smtpFaux: sessions,
  })
  const issues = []
  for (let reprise = 0; reprise < 6; reprise += 1) {
    issues.push(issueDePreparation(await chercherAdresse(ENTREPRISE, { ...deps, preparation: true })))
  }
  assert.ok(m.demandes.length <= 2, `${m.demandes.length} appels au moteur pour six passages`)
  assert.equal(sessions.demandes.length, 1, 'une seule session, réservée d’avance')
  // Payée sans conclure : rien à reprendre pour cette préparation.
  assert.deepEqual([issues[0].statut, issues[0].motif, issues[0].prochainEssai], ['sans_adresse', 'serveur_muet', null])
  assert.ok(issues.slice(1).every((i) => i.statut === 'sans_adresse'))
  assert.deepEqual(etat.cache.get(NOUS).reprise, { elargie: 'non_conclue' })
  assert.ok(etat.journal.filter((l) => l.motif === 'elargie_deja_payee').length >= 5)

  // Au clic, la personne qui a payé l'adresse lui laisse sa chance : la
  // mémoire de l'élargie ne vaut que pour la préparation.
  const { deps: clic, m: moteurClic } = depsCascade(base, {
    extraits: [[resultat('https://annuaire.example.org/x', 'EXOMARA MARINE SIREN 812345676 contact@exomara-marine.fr')]],
    smtpFaux: smtpCascade({ 'contact@exomara-marine.fr': 'valide' }),
  })
  assert.equal((await chercherAdresse(ENTREPRISE, clic)).email, 'contact@exomara-marine.fr')
  assert.equal(moteurClic.demandes.length, 1)
})

test('préparation : la session de l’élargie est réservée avant de payer le moteur ; limite atteinte, rien n’est payé', async () => {
  for (const [permis, motif] of [['cadence', 'verification_en_attente'], ['quota', 'quota_preparation']]) {
    const { base, etat } = fausseBase()
    base.reserverSessionSmtp = async () => permis
    const { deps, m } = depsCascade(base, {
      extraits: [[resultat('https://annuaire.example.org/x', 'EXOMARA MARINE SIREN 812345676 contact@exomara-marine.fr')]],
      smtpFaux: smtpCascade({ 'contact@exomara-marine.fr': 'valide' }),
    })
    const r = await chercherAdresse(ENTREPRISE, { ...deps, preparation: true })
    assert.equal(r.motif, motif)
    assert.ok(r.reessayerDansS > 0)
    assert.equal(m.demandes.length, 0, 'le moteur n’est pas payé')
    assert.equal(etat.cache.size, 0)
  }

  // Plus le temps de chercher puis de confirmer avant l'échéance : rien n'est
  // payé, l'entreprise reprend bientôt.
  const { base } = fausseBase()
  const { deps, m } = depsCascade(base, {
    extraits: [[resultat('https://annuaire.example.org/x', 'EXOMARA MARINE SIREN 812345676 contact@exomara-marine.fr')]],
  })
  const t = Date.parse('2026-10-08T10:00:00Z')
  const r = await chercherAdresse(ENTREPRISE, { ...deps, preparation: true, echeance: t + 50_000, horloge: () => t })
  assert.deepEqual([r.motif, r.reessayerDansS], ['temps_manquant', 30])
  assert.equal(m.demandes.length, 0)
})

test('cascade : entrepreneur individuel ou nature inconnue → l’étape ne part pas', async () => {
  const { base, etat } = fausseBase()
  const { deps, appelsElargie, m } = depsCascade(base)
  assert.equal(await chercherAdresse({ ...ENTREPRISE, natureJuridique: '1000' }, deps), null)
  assert.equal(appelsElargie.length, 0)
  assert.equal(m.demandes.length, 0)
  assert.ok(etat.journal.some((l) => l.fournisseur === 'recherche_elargie' && l.motif === 'personne_physique'))

  const { base: base2, etat: etat2 } = fausseBase()
  const { deps: deps2, appelsElargie: appels2 } = depsCascade(base2, { surcharge: { natureJuridique: async () => null } })
  assert.equal(await chercherAdresse({ ...ENTREPRISE, natureJuridique: undefined }, deps2), null)
  assert.equal(appels2.length, 0)
  assert.equal(etat2.cache.size, 0, 'nature inconnue : rien de conclu')
})

test('cascade : un échec déjà conclu en cache n’est pas recherché de nouveau', async () => {
  const { base, etat } = fausseBase()
  etat.cache.set(NOUS, { siren: NOUS, statut: 'introuvable', etape: 'recherche_web', version_site: 2, expire_le: '2026-11-01T00:00:00Z', portail_url: null, site: null })
  const { deps, appelsElargie } = depsCascade(base)
  assert.equal(await chercherAdresse(ENTREPRISE, deps), null)
  assert.equal(appelsElargie.length, 0)
})

test('drapeau RECHERCHE_ELARGIE éteint (par défaut) : aucune étape, donc aucun appel', () => {
  const env = {
    ADRESSES_VERSION_SITE: '2',
    RECHERCHE_WEB_FOURNISSEURS: 'parallel',
    PARALLEL_API_KEY: 'cle-parallel',
    SMTP_VERIF_URL: 'https://verif.exemple.fr/',
    SMTP_VERIF_SECRET: 's'.repeat(40),
    SMTP_VAUT_VERIFICATION: 'oui',
  }
  const jamais = async () => { throw new Error('aucun réseau') }
  assert.equal(dependancesDepuisEnvironnement((nom) => env[nom], { fetchImplementation: jamais }).cascade.rechercheElargie, null)
  assert.equal(dependancesDepuisEnvironnement((nom) => ({ ...env, RECHERCHE_ELARGIE: 'non' })[nom], { fetchImplementation: jamais }).cascade.rechercheElargie, null)
  // Allumé sans vérificateur SMTP : l'étape n'existe pas non plus.
  const sansSmtp = { ...env, RECHERCHE_ELARGIE: 'oui', SMTP_VERIF_URL: '' }
  assert.equal(dependancesDepuisEnvironnement((nom) => sansSmtp[nom], { fetchImplementation: jamais }).cascade.rechercheElargie, null)
  assert.equal(typeof dependancesDepuisEnvironnement((nom) => ({ ...env, RECHERCHE_ELARGIE: 'oui' })[nom], { fetchImplementation: jamais }).cascade.rechercheElargie, 'function')
})
