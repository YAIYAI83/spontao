import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { NATURES_PUBLIEES, NATURES_VERIFIEES } from '../functions/_shared/cascade-adresses.mjs'
import {
  appelDuTravailleur,
  baseCascadePreparation,
  basePreparation,
  DEMARRAGE_MIN_MS,
  DUREE_PAR_ENTREPRISE_MS,
  elargirPreparation,
  LIMITES_PREPARATION,
  limitesPreparation,
  ordreParScore,
  preparerElement,
  reglagesTournee,
  serviceDuProfil,
  tourneePreparation,
} from '../functions/_shared/preparation.mjs'

// La préparation des adresses en arrière-plan, sans Supabase ni réseau : la
// cascade, la base et l'API des entreprises sont des doublures. Ce qui est
// épinglé : rien n'est payé ni compté comme essai, aucune adresse ne sort,
// une recherche élargie reste la même recherche, le rayon ne dépasse jamais
// 50 km, et les appels à la base correspondent aux fonctions de 036.

const lireTexte = (relatif) => readFileSync(fileURLToPath(new URL(relatif, import.meta.url)), 'utf8')
const migration = lireTexte('../migrations/202610020036_preparation_adresses.sql')

const profilSecteurs = { job_families: ['gestion'], target_roles: ['Comptable'], sectors: ['sante_medical'], city: 'Lyon', radius_km: 25, nationwide: false }
const fiche = {
  nom: 'Clinique du Parc',
  ville: 'Lyon',
  siren: '123456789',
  codePostal: '69006',
  adresse: '155 boulevard de Stalingrad 69006 Lyon',
  nafLibelle: 'Activités hospitalières',
  ...serviceDuProfil(profilSecteurs),
}

const baseCascade = () => ({
  lireCache: async () => null,
  ecrireCache: async () => {},
  journaliser: async () => {},
  depenseDuJour: async () => 0,
  appelsGratuitsDuJour: async () => 0,
  recherchesGratuitesRestantes: async () => 0,
  peutEssayer: async () => { throw new Error('essai_demande') },
  noterEssai: async () => { throw new Error('essai_compte') },
})

test('le service visé est celui du clic « Garder » : la même entrée du cache commun sert aux deux', () => {
  assert.deepEqual(serviceDuProfil({ target_roles: ['Administrateur systèmes et réseaux'], job_families: ['numerique'] }).serviceId, 'systemes')
  assert.deepEqual(serviceDuProfil({}), { service: null, serviceId: null })
})

test('une entreprise préparée : cascade en mode préparation, sans essai, rien d’autre que la provenance', async () => {
  let recu = null
  const chercher = async (entreprise, deps) => {
    recu = { entreprise, deps }
    return { prete: true, nature: 'publiee', portail: null, motif: null, raison: null, reessayerDansS: null }
  }
  const issue = await preparerElement(fiche, {
    cascade: { versionSite: 2, smtp: null, rechercheWeb: null },
    base: baseCascade(),
    echeance: Date.now() + 60_000,
    chercher,
  })
  assert.deepEqual(issue, { statut: 'prete', nature: 'publiee', motif: null, prochainEssai: null, portail: null })
  assert.equal(recu.deps.preparation, true)
  assert.equal(recu.deps.base.peutEssayer, undefined, 'aucun essai demandé : rien n’est acheté')
  assert.equal(recu.deps.base.noterEssai, undefined, 'aucun essai compté')
  assert.equal(typeof recu.deps.base.lireCache, 'function', 'le cache commun reste celui de la cascade')
  assert.equal(recu.deps.serviceId, fiche.serviceId)
  // L'échéance de l'entreprise passe à la cascade : aucune étape payante
  // qu'elle ne pourrait plus confirmer.
  assert.ok(Number.isFinite(recu.deps.echeance))
  assert.equal(typeof recu.deps.horloge, 'function')
  assert.deepEqual(recu.entreprise, {
    nom: fiche.nom, ville: 'Lyon', siren: '123456789', codePostal: '69006', adresse: fiche.adresse, nafLibelle: 'Activités hospitalières',
  })
})

test('les issues : reprise datée, conclusion, et jamais d’adresse même si la cascade en rendait une', async () => {
  const avec = (resultat) => preparerElement(fiche, { base: baseCascade(), chercher: async () => resultat, maintenant: () => 1_000_000 })
  assert.deepEqual(await avec({ prete: false, motif: 'sans_adresse' }), { statut: 'sans_adresse', nature: null, motif: 'sans_adresse', prochainEssai: null, portail: null })
  assert.equal((await avec({ prete: false, portail: 'https://carrieres.exemple.fr', motif: 'portail' })).statut, 'portail')
  const attente = await avec({ prete: false, motif: 'verification_en_attente', reessayerDansS: 90 })
  assert.equal(attente.statut, 'a_reprendre')
  assert.equal(attente.prochainEssai, new Date(1_000_000 + 90_000).toISOString())

  // Une cascade qui rendrait encore l'ancienne forme (adresse comprise) : rien
  // de reconnu, rien ne fuit vers la base.
  const ancienne = await avec({ email: 'rh@clinique.fr', nature: 'publiee', sourceUrl: 'https://clinique.fr/contact' })
  assert.equal(ancienne.statut, 'erreur')
  assert.ok(!JSON.stringify(ancienne).includes('@'))

  // La cascade lève (panne de base) : reprise courte ; SIREN illisible : erreur.
  const panne = await preparerElement(fiche, { base: baseCascade(), chercher: async () => { throw new Error('connexion_perdue') } })
  assert.equal(panne.statut, 'a_reprendre')
  const illisible = await preparerElement(fiche, { base: baseCascade(), chercher: async () => { throw new TypeError('siren_invalid') } })
  assert.equal(illisible.statut, 'erreur')
  // Entreprise retirée de la recherche entre la réservation et la lecture.
  assert.deepEqual(await preparerElement(null, {}), { statut: 'erreur', nature: null, motif: 'entreprise_absente', prochainEssai: null, portail: null })
})

test('la tournée : trois à la fois, six au plus, jamais une entreprise commencée sans le temps de la finir', async () => {
  let enCours = 0
  let pic = 0
  let reste = 10
  const conclues = []
  const bilan = await tourneePreparation({
    reserver: async () => (reste-- > 0 ? { element_id: 10 - reste, user_id: 'u' } : null),
    traiter: async () => {
      enCours += 1
      pic = Math.max(pic, enCours)
      await new Promise((fin) => setTimeout(fin, 5))
      enCours -= 1
      return { statut: 'prete', nature: 'publiee', motif: null, prochainEssai: null }
    },
    conclure: async (element, issue) => { conclues.push([element.element_id, issue.statut]) },
  })
  assert.equal(pic, 3)
  assert.equal(bilan.traites, 6)
  assert.equal(conclues.length, 6)
  assert.deepEqual(bilan.statuts, { prete: 6 })

  // Moins de temps qu'il n'en faut pour une entreprise : rien n'est réservé.
  let reservations = 0
  const court = await tourneePreparation({
    reserver: async () => { reservations += 1; return { element_id: 1 } },
    traiter: async () => ({ statut: 'prete' }),
    conclure: async () => {},
    dureeMs: 30_000,
  })
  assert.equal(reservations, 0)
  assert.equal(court.traites, 0)

  // Conclusion impossible : comptée, le bail expirera, la tournée continue.
  let n = 0
  const rate = await tourneePreparation({
    reserver: async () => (n++ < 2 ? { element_id: n } : null),
    traiter: async () => { throw new Error('fiche_illisible') },
    conclure: async () => { throw new Error('base_indisponible') },
    concurrence: 1,
  })
  assert.equal(rate.traites, 2)
  assert.equal(rate.conclusionsEchouees, 2)
  assert.deepEqual(rate.statuts, { a_reprendre: 2 })
})

// Une API d'entreprises simulée, par rayon : `parRayon[r]` entreprises au
// total à ce rayon (SIREN 1xxxxxxxx communs aux rayons : un cercle plus large
// contient le plus petit).
function apiParRayon(parRayon, { panne = null } = {}) {
  const appels = []
  const lire = async (entree) => {
    const rayon = entree.postalCodes.length
    appels.push({ rayon, page: entree.page })
    if (panne) throw panne
    const total = parRayon[rayon] ?? 0
    const debut = (entree.page - 1) * 25
    const nombre = Math.max(0, Math.min(25, total - debut))
    return {
      companies: Array.from({ length: nombre }, (_, i) => ({
        siren: String(100000000 + debut + i),
        name: `Société ${debut + i}`,
        activityCode: '86.10Z',
        city: 'Lyon',
        sourceUrl: `https://annuaire-entreprises.data.gouv.fr/entreprise/${100000000 + debut + i}`,
      })),
      totalResults: total,
    }
  }
  return { lire, appels }
}
// La zone d'un rayon : autant de codes postaux que de km, pour que la doublure
// sache à quel rayon elle répond.
const zone = async (rayon) => ({ postalCodes: rayon === null ? [] : Array.from({ length: rayon }, (_, i) => String(69000 + i)) })
const sirens = (de, a) => new Set(Array.from({ length: a - de }, (_, i) => String(100000000 + de + i)))

test('élargir : pages suivantes au même rayon, SIREN déjà dans la recherche écartés', async () => {
  const { lire, appels } = apiParRayon({ 25: 300 })
  const ajouts = []
  const fait = await elargirPreparation({ id: 'p', page_suivante: 5, rayon_km: null }, {
    profil: profilSecteurs,
    sirensConnus: sirens(0, 110),
    zone,
    lire,
    ajouter: async (ajout) => { ajouts.push(ajout); return ajout.entreprises.length },
  })
  assert.deepEqual(appels.map((a) => [a.rayon, a.page]), [[25, 5], [25, 6], [25, 7], [25, 8]])
  assert.equal(ajouts.length, 1)
  const [ajout] = ajouts
  assert.equal(ajout.entreprises.length, 90, 'pages 5 à 8 moins les dix déjà connues')
  assert.ok(ajout.entreprises.every((e) => !sirens(0, 110).has(e.siren)))
  assert.equal(ajout.pageSuivante, 9)
  assert.equal(ajout.rayonKm, 25)
  assert.equal(ajout.zoneEpuisee, false)
  assert.ok(ajout.entreprises.every((e) => e.raison === 'Entreprise employeuse du secteur « Santé / médical » à Lyon.'))
  assert.ok(ajout.entreprises.every((e) => Object.keys(e).join() === 'siren,nom,code_naf,adresse,code_postal,ville,source_url,raison,score_adresse'))
  assert.equal(fait.ajoutees, 90)
})

test('élargir : zone épuisée à 25 km, le rayon passe à 50 km dans le même appel, depuis sa première page', async () => {
  const { lire, appels } = apiParRayon({ 25: 50, 50: 160 })
  const ajouts = []
  await elargirPreparation({ id: 'p', page_suivante: 5, rayon_km: null }, {
    profil: profilSecteurs,
    sirensConnus: sirens(0, 50),
    zone,
    lire,
    ajouter: async (ajout) => { ajouts.push(ajout); return ajout.entreprises.length },
  })
  assert.deepEqual(appels.map((a) => [a.rayon, a.page]), [[25, 5], [50, 1], [50, 2], [50, 3]])
  assert.equal(ajouts.length, 1)
  assert.equal(ajouts[0].rayonKm, 50)
  // Pages 1 à 3 à 50 km : 75 entreprises, dont les 50 déjà trouvées à 25 km.
  assert.equal(ajouts[0].entreprises.length, 25)
  assert.ok(ajouts[0].entreprises.every((e) => !sirens(0, 50).has(e.siren)))
  assert.equal(ajouts[0].pageSuivante, 4)
  assert.equal(ajouts[0].zoneEpuisee, false)
})

test('élargir : rien de nouveau à 50 km, la zone est épuisée ; jamais au-delà de 50 km', async () => {
  const { lire, appels } = apiParRayon({ 50: 40 })
  const ajouts = []
  const fait = await elargirPreparation({ id: 'p', page_suivante: 1, rayon_km: 50 }, {
    profil: profilSecteurs,
    sirensConnus: sirens(0, 40),
    zone,
    lire,
    ajouter: async (ajout) => { ajouts.push(ajout); return 0 },
  })
  assert.ok(appels.every((a) => a.rayon <= 50))
  assert.deepEqual(ajouts, [{ entreprises: [], pageSuivante: 3, rayonKm: 50, zoneEpuisee: true }])
  assert.equal(fait.zoneEpuisee, true)

  // Les dernières entreprises à 50 km arrivent avec la fin de la zone.
  const derniere = apiParRayon({ 50: 40 })
  const fin = []
  await elargirPreparation({ id: 'p', page_suivante: 1, rayon_km: 50 }, {
    profil: profilSecteurs,
    sirensConnus: sirens(0, 30),
    zone,
    lire: derniere.lire,
    ajouter: async (ajout) => { fin.push(ajout); return ajout.entreprises.length },
  })
  assert.equal(fin[0].entreprises.length, 10)
  assert.equal(fin[0].zoneEpuisee, true)
})

test('élargir : une recherche France entière ne s’élargit pas, un profil illisible ferme la zone', async () => {
  const { lire, appels } = apiParRayon({ 0: 30 })
  const ajouts = []
  await elargirPreparation({ id: 'p', page_suivante: 5, rayon_km: null }, {
    profil: { ...profilSecteurs, radius_km: null, nationwide: true },
    zone,
    lire,
    ajouter: async (ajout) => { ajouts.push(ajout); return 0 },
  })
  assert.deepEqual(appels.map((a) => a.rayon), [0], 'aucun code postal : France entière, jamais réduite ni élargie')
  assert.deepEqual(ajouts, [{ entreprises: [], pageSuivante: 6, rayonKm: null, zoneEpuisee: true }])

  const fermes = []
  await elargirPreparation({ id: 'p', page_suivante: 5 }, {
    profil: { ...profilSecteurs, sectors: ['inconnu'] },
    zone,
    lire,
    ajouter: async (ajout) => { fermes.push(ajout); return 0 },
  })
  assert.equal(fermes[0].zoneEpuisee, true)

  const villeInconnue = []
  await elargirPreparation({ id: 'p', page_suivante: 5 }, {
    profil: profilSecteurs,
    zone: async () => { throw new TypeError('Ville introuvable.') },
    lire,
    ajouter: async (ajout) => { villeInconnue.push(ajout); return 0 },
  })
  assert.equal(villeInconnue[0].zoneEpuisee, true)
})

test('élargir : une panne passagère n’écrit rien, une requête refusée passe au rayon suivant, un appel borné note où reprendre', async () => {
  const panne = apiParRayon({ 25: 300 }, { panne: Object.assign(new Error('company_search_failed:503'), { retryable: true }) })
  let ecrit = false
  await assert.rejects(elargirPreparation({ id: 'p', page_suivante: 5 }, {
    profil: profilSecteurs, zone, lire: panne.lire, ajouter: async () => { ecrit = true },
  }), /company_search_failed:503/)
  assert.equal(ecrit, false, 'a_elargir reste posé : l’appel suivant recommence')

  let appelsRefus = 0
  const ajoutsRefus = []
  await elargirPreparation({ id: 'p', page_suivante: 5, rayon_km: 25 }, {
    profil: profilSecteurs,
    zone,
    lire: async (entree) => {
      appelsRefus += 1
      if (entree.postalCodes.length === 25) throw new Error('company_search_failed:400')
      return { companies: [{ siren: '555000001', name: 'Nouvelle', sourceUrl: 'https://x.fr', city: 'Lyon' }], totalResults: 1 }
    },
    ajouter: async (ajout) => { ajoutsRefus.push(ajout); return 1 },
  })
  assert.equal(appelsRefus, 2)
  assert.equal(ajoutsRefus[0].rayonKm, 50)
  assert.equal(ajoutsRefus[0].entreprises.length, 1)

  // Tout déjà connu sur quatre pages : rien d'ajouté, la reprise est notée.
  const connues = apiParRayon({ 25: 1000 })
  const notes = []
  await elargirPreparation({ id: 'p', page_suivante: 5 }, {
    profil: profilSecteurs, sirensConnus: sirens(0, 1000), zone, lire: connues.lire,
    ajouter: async (ajout) => { notes.push(ajout); return 0 },
  })
  assert.equal(connues.appels.length, 4)
  assert.deepEqual(notes, [{ entreprises: [], pageSuivante: 9, rayonKm: 25, zoneEpuisee: false }])
})

// Un client Supabase simulé : chaque appel est noté, les réponses sont dictées.
function clientSimule(reponses = {}) {
  const appels = []
  const requete = (table) => {
    const etat = { table, filtres: [] }
    const chaine = {
      select: (colonnes) => { etat.colonnes = colonnes; return chaine },
      eq: (colonne, valeur) => { etat.filtres.push([colonne, valeur]); return chaine },
      order: () => chaine,
      limit: () => chaine,
      maybeSingle: async () => reponses[`${table}:une`] || { data: null, error: null },
      then: (resoudre) => resoudre(reponses[`${table}:liste`] || { data: [], error: null }),
    }
    appels.push(etat)
    return chaine
  }
  return {
    appels,
    from: requete,
    rpc: async (nom, parametres) => {
      appels.push({ rpc: nom, parametres })
      return reponses[`rpc:${nom}`] || { data: null, error: null }
    },
  }
}

test('la base parle aux fonctions de 036 avec leurs vrais paramètres', async () => {
  const client = clientSimule({
    'rpc:reserver_elements_preparation': { data: [{ element_id: 7, preparation_id: 'p', user_id: 'u', search_company_id: 's', siren: '123456789' }], error: null },
    'rpc:ajouter_entreprises_preparation': { data: 3, error: null },
    'rpc:demarrer_preparation': { data: 'p', error: null },
  })
  const base = basePreparation(client)
  assert.equal(await base.demarrer('u', 'r'), 'p')
  assert.equal((await base.reserver('p')).element_id, 7)
  await base.conclure({ element_id: 7 }, { statut: 'prete', nature: 'publiee', motif: null, prochainEssai: null })
  assert.equal(await base.ajouter('p', { entreprises: [], pageSuivante: 5, rayonKm: 50, zoneEpuisee: false }), 3)

  const rpcs = client.appels.filter((a) => a.rpc)
  for (const { rpc, parametres } of rpcs) {
    const debut = migration.indexOf(`create or replace function public.${rpc}(`)
    assert.ok(debut >= 0, `${rpc} absente de 036`)
    const entete = migration.slice(debut, migration.indexOf(')\nreturns', debut))
    for (const nom of Object.keys(parametres)) assert.match(entete, new RegExp(`\\b${nom}\\b`), `${rpc} : paramètre ${nom} inconnu`)
  }
  assert.deepEqual(rpcs.find((a) => a.rpc === 'reserver_elements_preparation').parametres, { _max: 1, _preparation_id: 'p' })

  // Une erreur de la base remonte avec son code, sans le texte d'une réponse.
  const refus = basePreparation(clientSimule({ 'rpc:demarrer_preparation': { data: null, error: { message: 'trop_de_preparations' } } }))
  await assert.rejects(refus.demarrer('u', 'r'), /trop_de_preparations/)
})

test('la base de l’élargissement et du budget parle aux fonctions de 036 avec leurs vrais paramètres', async () => {
  const client = clientSimule({
    'rpc:prendre_preparations_a_elargir': { data: [{ id: 'q', user_id: 'v', search_id: 'r', page_suivante: 5, rayon_km: null, rayon_depart_km: 25 }], error: null },
    'rpc:reserver_session_smtp_preparation': { data: 'cadence', error: null },
    'rpc:depense_preparation_du_jour': { data: [{ produit: 0.2, compte: 0.05 }], error: null },
  })
  const base = basePreparation(client)
  assert.deepEqual((await base.preparationsAElargir(2)).map((p) => p.rayon_depart_km), [25])
  await base.clore('q')
  assert.equal(await base.reserverSessionSmtp('u', LIMITES_PREPARATION), 'cadence')
  await base.noterDepense('u', 0.001)
  assert.deepEqual(await base.depenseDuJour('u'), { produit: 0.2, compte: 0.05 })
  await base.conclure({ element_id: 3 }, { statut: 'portail', nature: null, motif: 'portail', prochainEssai: null, portail: 'https://emplois.exemple.fr' })
  await base.conclure({ element_id: 4 }, { statut: 'prete', nature: 'publiee', motif: null, prochainEssai: null, portail: 'https://emplois.exemple.fr' })

  const rpcs = client.appels.filter((a) => a.rpc)
  for (const { rpc, parametres } of rpcs) {
    const debut = migration.indexOf(`create or replace function public.${rpc}(`)
    assert.ok(debut >= 0, `${rpc} absente de 036`)
    const entete = migration.slice(debut, migration.indexOf(')\nreturns', debut))
    for (const nom of Object.keys(parametres)) assert.match(entete, new RegExp(`\\b${nom}\\b`), `${rpc} : paramètre ${nom} inconnu`)
  }
  assert.deepEqual(rpcs.find((a) => a.rpc === 'reserver_session_smtp_preparation').parametres,
    { _user: 'u', _max_produit: 120, _max_compte: 20, _intervalle_s: 60 })
  const conclusions = rpcs.filter((a) => a.rpc === 'terminer_element_preparation').map((a) => a.parametres._portail)
  assert.deepEqual(conclusions, ['https://emplois.exemple.fr', null], 'le site carrières n’est écrit que pour un portail')
})

test('le budget de la préparation : jamais au-delà du contrat, l’intervalle jamais plus court', () => {
  const env = (valeurs) => (nom) => valeurs[nom]
  assert.deepEqual(limitesPreparation(env({})), { ...LIMITES_PREPARATION })
  assert.deepEqual(limitesPreparation(env({
    PREPARATION_SESSIONS_SMTP_JOUR: '60', PREPARATION_SESSIONS_SMTP_COMPTE: '5', PREPARATION_INTERVALLE_SMTP_S: '120',
    PREPARATION_USD_JOUR: '0.2', PREPARATION_USD_COMPTE: '0.02',
  })), { sessionsJour: 60, sessionsCompte: 5, intervalleS: 120, usdJour: 0.2, usdCompte: 0.02 })
  assert.deepEqual(limitesPreparation(env({
    PREPARATION_SESSIONS_SMTP_JOUR: '300', PREPARATION_SESSIONS_SMTP_COMPTE: '-1', PREPARATION_INTERVALLE_SMTP_S: '5',
    PREPARATION_USD_JOUR: '5', PREPARATION_USD_COMPTE: 'beaucoup',
  })), { ...LIMITES_PREPARATION })
  // Sous les 300 sessions du vérificateur, avec une part pour le clic.
  assert.ok(LIMITES_PREPARATION.sessionsJour <= 150)
  assert.ok(LIMITES_PREPARATION.intervalleS >= 60, 'un créneau sur deux reste au clic « Garder »')
})

test('la base de la cascade d’une préparation : budget du compte, dépenses comptées, jamais d’essai', async () => {
  const appels = []
  const prep = {
    reserverSessionSmtp: async (userId, limites) => { appels.push(['session', userId, limites.sessionsCompte]); return 'ok' },
    noterDepense: async (userId, cout) => { appels.push(['depense', userId, cout]) },
    depenseDuJour: async () => ({ produit: 0.1, compte: 0.1 }),
  }
  const base = baseCascadePreparation(baseCascade(), { userId: 'u', prep, limites: LIMITES_PREPARATION })
  assert.equal(base.peutEssayer, undefined)
  assert.equal(base.noterEssai, undefined)
  assert.equal(await base.reserverSessionSmtp(), 'ok')
  await base.journaliser({ etape: 'recherche_web', cout_usd: 0.001 })
  await base.journaliser({ etape: 'site', cout_usd: 0 })
  assert.deepEqual(appels, [['session', 'u', 20], ['depense', 'u', 0.001]])
  assert.equal(await base.budgetPreparationEpuise(), true, '0,10 $ pour ce compte aujourd’hui : rien de plus')
  const sobre = baseCascadePreparation(baseCascade(), { userId: 'u', prep: { ...prep, depenseDuJour: async () => ({ produit: 0.1, compte: 0.01 }) } })
  assert.equal(await sobre.budgetPreparationEpuise(), false)
})

test('élargir : le mode est celui de la préparation, pas du profil modifié depuis', async () => {
  // Préparation à 10 km déjà élargie à 25 ; la personne passe ensuite son
  // profil en France entière. L'élargissement continue à 50 km, sans refus.
  const { lire, appels } = apiParRayon({ 25: 30, 50: 80 })
  const ajouts = []
  await elargirPreparation({ id: 'p', page_suivante: 2, rayon_km: 25, rayon_depart_km: 10 }, {
    profil: { ...profilSecteurs, radius_km: null, nationwide: true },
    sirensConnus: sirens(0, 30),
    zone,
    lire,
    ajouter: async (ajout) => { ajouts.push(ajout); return ajout.entreprises.length },
  })
  assert.deepEqual(appels.map((a) => [a.rayon, a.page]), [[25, 2], [50, 1], [50, 2], [50, 3]])
  assert.equal(ajouts[0].rayonKm, 50)

  // À l'inverse, une préparation France entière reste France entière, même si
  // le profil a reçu un rayon depuis.
  const nationale = apiParRayon({ 0: 30 })
  const ajoutsNationaux = []
  await elargirPreparation({ id: 'p', page_suivante: 5, rayon_km: null, rayon_depart_km: null }, {
    profil: profilSecteurs,
    zone,
    lire: nationale.lire,
    ajouter: async (ajout) => { ajoutsNationaux.push(ajout); return 0 },
  })
  assert.deepEqual(ajoutsNationaux[0].rayonKm, null)
  assert.equal(ajoutsNationaux[0].zoneEpuisee, true)
})

test('un élargissement refusé pour de bon est clos ; une panne passagère laisse courir le bail', async () => {
  const clos = []
  const base = (erreur) => ({
    preparationsAElargir: async () => [{ id: 'q', user_id: 'v', search_id: 'r', page_suivante: 5, rayon_km: 25, rayon_depart_km: 10 }],
    contexteElargissement: async () => ({ profil: profilSecteurs, sirensConnus: new Set() }),
    ajouter: async () => { throw new Error(erreur) },
    clore: async (id) => { clos.push(id) },
    reserver: async () => null,
  })
  const { lire } = apiParRayon({ 25: 150 })
  const erreurs = console.error
  console.error = () => {}
  try {
    for (const code of ['rayon_invalide', 'entreprises_invalides', 'preparation_not_found']) {
      const bilan = await appelDuTravailleur({ base: base(code), dependances: () => ({}), baseCascade: () => baseCascade(), zone: (p, r) => zone(r), lire })
      assert.equal(bilan.elargissementsClos, 1, code)
    }
    const passagere = await appelDuTravailleur({ base: base('connexion_perdue'), dependances: () => ({}), baseCascade: () => baseCascade(), zone: (p, r) => zone(r), lire })
    assert.equal(passagere.elargissementsClos, 0)
  } finally {
    console.error = erreurs
  }
  assert.deepEqual(clos, ['q', 'q', 'q'])
})

test('fenêtre de temps : une entreprise ne commence pas sans le temps d’une lecture et d’une session', async () => {
  assert.ok(DEMARRAGE_MIN_MS >= 30_000 + 40_000, 'un passage de lecture (30 s) puis une session SMTP (40 s)')
  assert.ok(DUREE_PAR_ENTREPRISE_MS >= 2 * 30_000 + 40_000, 'deux passages de lecture et une session')
  // Horloge simulée : chaque entreprise prend 50 s. À t = 50 s, il reste 60 s
  // sur 110 : pas de quoi en finir une autre, elle n'est pas réservée.
  let t = 0
  let reservees = 0
  const bilan = await tourneePreparation({
    reserver: async () => { reservees += 1; return { element_id: reservees } },
    traiter: async () => { t += 50_000; return { statut: 'prete', nature: 'publiee', motif: null, prochainEssai: null } },
    conclure: async () => {},
    maintenant: () => t,
    concurrence: 1,
  })
  assert.equal(reservees, 1)
  assert.equal(bilan.traites, 1)
})

test('fenêtre de temps : deux passages de 18 s, la recherche web puis l’élargie ont encore leur session SMTP', async () => {
  // Le scénario relevé en revue : site non prouvé, deux passages de la v2 de
  // 18 s, recherche web, puis recherche élargie avec une candidate. Avant,
  // la session tombait hors de la fenêtre (« tour manqué ») après deux appels
  // payés ; elle doit avoir lieu, et l'adresse être prête.
  let t = 1_000_000
  const sessions = []
  const appelsMoteur = []
  const sansSite = { site: null, domaine: null, hebergeur: false, preuve: null, portail: null, email: null, nature: null, observees: [], mx: null, dirigeants: [], cause: 'site_non_prouve' }
  const issue = await preparerElement({ ...fiche, siren: '552100554' }, {
    maintenant: () => t,
    echeance: t + DUREE_PAR_ENTREPRISE_MS,
    base: baseCascade(),
    cascade: {
      versionSite: 2,
      maintenant: new Date(t),
      siteV2: async () => { t += 18_000; return sansSite },
      resolveur: { a: async () => ({}), mx: async () => ({}) },
      optionsV2: { fiche: { siren: '552100554', nom: fiche.nom, dirigeants: [] }, echeanceMs: 30_000 },
      natureJuridique: async () => ({ natureJuridique: '5710', entrepreneurIndividuel: false }),
      rechercheWeb: async (requete, { surConsommation }) => {
        appelsMoteur.push('site')
        surConsommation({ fournisseur: 'parallel', appels: 1 })
        return [{ url: 'https://www.clinique-du-parc.fr/' }]
      },
      rechercheElargie: async (entreprise, options) => {
        appelsMoteur.push('elargie')
        const avis = await options.verifier('clinique-du-parc.fr', ['contact@clinique-du-parc.fr'])
        assert.ok(avis.reponse, 'la session a lieu')
        return {
          trouvee: { email: 'contact@clinique-du-parc.fr', provenance: 'annuaire_web', relation: 'meme', lien: 'siren', motif: 'valide_role', personName: null, roleLabel: null },
          conclu: true, raison: null, enAttente: null, appels: 1, fournisseur: 'parallel', comptes: null,
        }
      },
      smtp: {
        verifier: async (demande) => {
          sessions.push({ ...demande, reste: 1_000_000 + DUREE_PAR_ENTREPRISE_MS - t })
          return { domaine: demande.domaine, joignable: true, catchAll: false, bloque: false, resultats: demande.adresses.map((email) => ({ email, conclusion: 'valide' })) }
        },
        attendre: async (ms) => { t += ms },
      },
    },
  })
  assert.deepEqual(appelsMoteur, ['site', 'elargie'])
  assert.equal(sessions.length, 1)
  assert.ok(sessions[0].reste >= 40_000, `${sessions[0].reste} ms restaient pour la session`)
  assert.deepEqual([issue.statut, issue.nature], ['prete', 'verifiee_web'])
})

test('la fiche lue pour la cascade : celle du compte de l’élément, jamais celle d’un autre', async () => {
  const ligne = {
    id: 's',
    companies: { name: 'Clinique', city: 'Lyon', siren: '123456789', postal_code: '69006', address_line: '1 rue', activity_label: null },
    searches: { user_id: 'u', candidate_profiles: { target_roles: ['Comptable'], job_families: ['gestion'] } },
  }
  const base = basePreparation(clientSimule({ 'search_companies:une': { data: ligne, error: null } }))
  const lue = await base.lireFiche({ search_company_id: 's', user_id: 'u' })
  assert.equal(lue.siren, '123456789')
  assert.equal(lue.serviceId, serviceDuProfil({ target_roles: ['Comptable'], job_families: ['gestion'] }).serviceId)
  assert.equal(await base.lireFiche({ search_company_id: 's', user_id: 'autre' }), null)
})

test('un appel du travailleur : élargir d’abord, puis la tournée ; search-companies ne fait que sa préparation', async () => {
  const journal = []
  let file = [{ element_id: 1, preparation_id: 'p', user_id: 'u', search_company_id: 's', siren: '123456789' }]
  const base = {
    preparationsAElargir: async () => { journal.push('a_elargir'); return [{ id: 'q', user_id: 'v', search_id: 'r', page_suivante: 5, rayon_km: null }] },
    contexteElargissement: async () => ({ profil: profilSecteurs, sirensConnus: new Set() }),
    ajouter: async (id, ajout) => { journal.push(`ajouter:${id}:${ajout.entreprises.length}`); return ajout.entreprises.length },
    reserver: async (preparationId) => { journal.push(`reserver:${preparationId}`); return file.shift() || null },
    lireFiche: async () => fiche,
    conclure: async (element, issue) => { journal.push(`conclure:${element.element_id}:${issue.statut}`) },
  }
  let dependancesNeuves = 0
  const { lire } = apiParRayon({ 25: 150 })
  const cascades = []
  const chercher = async (entreprise, deps) => {
    cascades.push(deps)
    return { prete: true, nature: 'verifiee_smtp', portail: null, motif: null, raison: null, reessayerDansS: null }
  }
  const bilan = await appelDuTravailleur({
    base,
    dependances: () => { dependancesNeuves += 1; return { versionSite: 2 } },
    baseCascade: () => baseCascade(),
    zone: (profil, rayon) => zone(rayon),
    lire,
    chercher,
    concurrence: 1,
  })
  assert.equal(bilan.elargies, 1)
  assert.equal(bilan.ajoutees, 50)
  assert.deepEqual(journal.slice(0, 2), ['a_elargir', 'ajouter:q:50'])
  assert.ok(journal.includes('reserver:null'))
  assert.equal(dependancesNeuves, 1, 'des dépendances neuves par entreprise')
  assert.equal(bilan.tournee.traites, 1)
  assert.ok(journal.includes('conclure:1:prete'))
  assert.equal(cascades[0].preparation, true)
  assert.equal(cascades[0].versionSite, 2)
  assert.equal(cascades[0].base.peutEssayer, undefined)

  // search-companies : une seule préparation, pas d'élargissement.
  journal.length = 0
  file = [{ element_id: 2, preparation_id: 'p', user_id: 'u', search_company_id: 's', siren: '123456789' }]
  await appelDuTravailleur({
    base,
    preparationId: 'p',
    dependances: () => ({}),
    baseCascade: () => baseCascade(),
    zone: async () => ({ postalCodes: [] }),
    chercher,
    concurrence: 1,
  })
  assert.ok(!journal.includes('a_elargir'))
  assert.ok(journal.every((ligne) => !ligne.startsWith('reserver:') || ligne === 'reserver:p'))
})

test('concordances : natures de la cascade et de la base, clés de l’ajout, travailleur protégé par son secret', () => {
  const contrainte = /constraint preparation_elements_nature_check check \([\s\S]*?nature in \(([^)]*)\)/.exec(migration)
  assert.ok(contrainte, 'contrainte des natures introuvable')
  const enBase = [...contrainte[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort()
  assert.deepEqual(enBase, [...NATURES_VERIFIEES, ...NATURES_PUBLIEES].sort(), 'une nature que la base refuse ferait échouer terminer_element_preparation')

  for (const cle of ['siren', 'nom', 'code_naf', 'adresse', 'code_postal', 'ville', 'source_url', 'raison']) {
    assert.match(migration, new RegExp(`x\\.e ->> '${cle}'`), `ajouter_entreprises_preparation ne lit pas « ${cle} »`)
  }

  const travailleur = lireTexte('../functions/preparation-worker/index.ts')
  const secret = travailleur.indexOf("request.headers.get('x-worker-secret')")
  assert.ok(secret >= 0)
  assert.ok(secret < travailleur.indexOf('createClient('), 'un appel sans secret s’arrête avant de toucher la base')
  assert.match(travailleur, /rpc\('worker_secret_matches'/)
  assert.match(travailleur, /constantTimeEqual\(supplied, secretEnvironnement\)/)
  // Journaux : des codes, jamais une adresse ni une réponse brute.
  for (const [, args] of travailleur.matchAll(/console\.error\(([^)]*\))/g)) assert.match(args, /codePourJournal/)

  const config = lireTexte('../config.toml')
  assert.match(config, /\[functions\.preparation-worker\]\r?\nverify_jwt = false/)

  const recherche = lireTexte('../functions/search-companies/index.ts')
  const pret = recherche.indexOf("status: 'ready'")
  const demarrage = recherche.indexOf('base.demarrer(')
  assert.ok(pret > 0 && demarrage > pret, 'la préparation démarre sur une recherche prête : « Garder » exige status = ready')
  assert.match(recherche, /preparationId: preparation\.id/, 'le premier passage se limite à la préparation de cette recherche')
})

test('les réglages de tournée ne dépassent jamais le contrat : six entreprises, trois à la fois', () => {
  const env = (valeurs) => (nom) => valeurs[nom]
  assert.deepEqual(reglagesTournee(env({})), { elementsMax: 6, concurrence: 3 })
  assert.deepEqual(reglagesTournee(env({ PREPARATION_ELEMENTS_PAR_APPEL: '4', PREPARATION_CONCURRENCE: '2' })), { elementsMax: 4, concurrence: 2 })
  assert.deepEqual(reglagesTournee(env({ PREPARATION_ELEMENTS_PAR_APPEL: '50', PREPARATION_CONCURRENCE: '0' })), { elementsMax: 6, concurrence: 3 })
  assert.deepEqual(reglagesTournee(env({ PREPARATION_ELEMENTS_PAR_APPEL: 'beaucoup' })), { elementsMax: 6, concurrence: 3 })
})

// 039 : l'ordre d'examen par score d'adresse, derrière PREPARATION_ORDRE_SCORE.
const migration039 = lireTexte('../migrations/202611140039_score_adresse.sql')

test('ordre par score : « oui » seulement ; sans lui, la réservation parle à la base comme en 036', async () => {
  const env = (valeurs) => (nom) => valeurs[nom]
  assert.equal(ordreParScore(env({})), false)
  assert.equal(ordreParScore(undefined), false)
  for (const valeur of ['non', '1', 'true', 'oui oui', '']) assert.equal(ordreParScore(env({ PREPARATION_ORDRE_SCORE: valeur })), false, valeur)
  for (const valeur of ['oui', ' OUI ', 'Oui']) assert.equal(ordreParScore(env({ PREPARATION_ORDRE_SCORE: valeur })), true, valeur)

  const client = clientSimule({ 'rpc:reserver_elements_preparation': { data: [], error: null } })
  const base = basePreparation(client)
  await base.reserver('p')
  await base.reserver(null, { ordreScore: false })
  await base.reserver('p', { ordreScore: true })
  const parametres = client.appels.filter((a) => a.rpc === 'reserver_elements_preparation').map((a) => a.parametres)
  assert.deepEqual(parametres, [
    { _max: 1, _preparation_id: 'p' },
    { _max: 1, _preparation_id: null },
    { _max: 1, _preparation_id: 'p', _ordre_score: true },
  ])
  // Le paramètre existe dans la signature de 039, avec l'ordre d'aujourd'hui par défaut.
  const debut = migration039.indexOf('create or replace function public.reserver_elements_preparation(')
  assert.ok(debut >= 0)
  const entete = migration039.slice(debut, migration039.indexOf(')\nreturns', debut))
  assert.match(entete, /_preparation_id uuid default null/)
  assert.match(entete, /_ordre_score boolean default false/)
})

test('un appel du travailleur ne demande l’ordre par score que s’il est allumé', async () => {
  const reservations = []
  const base = {
    preparationsAElargir: async () => [],
    reserver: async (...args) => { reservations.push(args); return null },
  }
  const deps = { base, dependances: () => ({}), baseCascade: () => baseCascade(), zone: async () => ({ postalCodes: [] }), concurrence: 1 }
  await appelDuTravailleur(deps)
  await appelDuTravailleur({ ...deps, preparationId: 'p', ordreScore: false })
  await appelDuTravailleur({ ...deps, preparationId: 'p', ordreScore: true })
  assert.deepEqual(reservations, [[null], ['p'], ['p', { ordreScore: true }]])

  // Les deux appelants lisent le même drapeau.
  for (const chemin of ['../functions/preparation-worker/index.ts', '../functions/search-companies/index.ts']) {
    assert.match(lireTexte(chemin), /ordreScore: ordreParScore\(lire\)/, chemin)
  }
})

test('les entreprises de l’élargissement portent leur score jusqu’à ajouter_entreprises_preparation', async () => {
  const ajouts = []
  await elargirPreparation({ id: 'p', page_suivante: 5, rayon_km: null, rayon_depart_km: 25 }, {
    profil: profilSecteurs,
    zone: async () => ({ postalCodes: ['69001'] }),
    lire: async () => ({
      companies: [
        { siren: '555000101', name: 'GRANDE MAISON (GM)', companyEmployeeBand: '52', companyActivityCode: '86.10Z', sourceUrl: 'https://x.fr/1', city: 'Lyon' },
        { siren: '555000102', name: 'TRANSPORTS DU RHONE FRANCE', companyEmployeeBand: '11', companyActivityCode: '49.41A', sourceUrl: 'https://x.fr/2', city: 'Lyon' },
      ],
      totalResults: 2,
    }),
    ajouter: async (ajout) => { ajouts.push(ajout); return ajout.entreprises.length },
  })
  assert.deepEqual(ajouts[0].entreprises.map((e) => [e.siren, e.score_adresse]), [
    // Tailles alternées, une PME d'abord.
    // 10 à 19 salariés (2) − « FRANCE » (3) − transport (2).
    ['555000102', -3],
    // 2 000 à 4 999 salariés (5) + marque (2) + nom d'usage « GM » en un mot (1).
    ['555000101', 8],
  ])
  // La base lit la clé, et 036 seule l'ignorerait : c'est 039 qui l'écrit.
  assert.match(migration039, /x\.e -> 'score_adresse'/)
  assert.match(migration039, /insert into public\.search_companies\(search_id, company_id, relevance_reason, rank, score_adresse\)/)
})
