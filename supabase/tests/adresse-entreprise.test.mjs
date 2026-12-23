import assert from 'node:assert/strict'
import test from 'node:test'

import {
  baseSupabase,
  codePourJournal,
  confirmeeParNotreServeur,
  dependancesDepuisEnvironnement,
  reglagesDepuisEnvironnement,
  smtpBorne,
  trouverEtEnregistrer,
} from '../functions/_shared/adresse-entreprise.mjs'
import { chercherAdresse } from '../functions/_shared/cascade-adresses.mjs'
import { publicError } from '../functions/_shared/request-guards.mjs'

// trouverEtEnregistrer : le chemin du clic « Trouver le contact »
// (discover-contact). Ce que ces tests tiennent : le débit
// passe une seule fois par enregistrer_adresse_trouvee avec le bon statut et
// le bon fournisseur ; Hunter ne déclasse jamais une adresse confirmée par
// SMTP ; une attente du vérificateur n'écrit rien ; un refus de crédit remonte.

const LIEN_ID = '019be5b0-69e9-7fa4-ae0a-b38ef172f1f7'
const MOI = '7d4c3a2e-1b6f-4e8a-9c0d-2f1e3a4b5c6d'
const AUTRE = '0f1e2d3c-4b5a-4968-8776-655443322110'
const SIREN = '999000003'
const INSTANT = Date.parse('2026-10-01T10:00:00.000Z')

function lienGarde(champs = {}) {
  return {
    id: LIEN_ID,
    decision: 'kept',
    companies: { name: 'EXEMPLE SAS', city: 'Lyon', siren: SIREN, postal_code: '69002', address_line: '1 rue X', activity_label: 'Édition de logiciels' },
    contacts: [],
    searches: { user_id: MOI, candidate_profiles: { target_roles: [], job_families: [] } },
    ...champs,
  }
}

function fausseBase({ lien = lienGarde(), droit = null, enregistrer = null, cache = null, dejaPayee = null } = {}) {
  const appels = {
    droit: 0,
    lecturesDejaPayee: [],
    essais: 0,
    enregistrees: [],
    douteuses: [],
    portails: [],
    sansAdresse: [],
    cacheEcrit: [],
    journal: [],
  }
  return {
    appels,
    lireLien: async () => lien,
    adresseDejaPayee: async (userId, searchCompanyId) => {
      appels.lecturesDejaPayee.push([userId, searchCompanyId])
      return dejaPayee
    },
    droitDeRecherche: async (userId) => {
      appels.droit += 1
      if (droit) throw new Error(droit)
      assert.equal(userId, MOI)
    },
    cascade: (userId) => {
      assert.equal(userId, MOI)
      return {
        lireCache: async () => cache,
        ecrireCache: async (ligne) => { appels.cacheEcrit.push(ligne) },
        journaliser: async (ligne) => { appels.journal.push(ligne) },
        depenseDuJour: async () => 0,
        appelsGratuitsDuJour: async () => 0,
        recherchesGratuitesRestantes: async () => 0,
        peutEssayer: async () => {},
        noterEssai: async () => { appels.essais += 1 },
      }
    },
    ecrirePortail: async (id, url) => { appels.portails.push({ id, url }) },
    marquerSansAdresse: async (id, iso) => { appels.sansAdresse.push({ id, iso }) },
    enregistrerAdresseTrouvee: async (p) => {
      appels.enregistrees.push(p)
      if (enregistrer) throw new Error(enregistrer)
    },
    garderAdresseDouteuse: async (row) => { appels.douteuses.push(row) },
  }
}

const pasDeHunter = {
  verifier: async () => { throw new Error('hunter_ne_doit_pas_etre_appele') },
  decouvrir: async () => { throw new Error('hunter_ne_doit_pas_etre_appele') },
}

const lancer = (base, deps = {}) => trouverEtEnregistrer(
  { searchCompanyId: LIEN_ID, userId: MOI },
  { base, maintenant: () => INSTANT, ...deps },
)

test('une adresse publiée et confirmée par SMTP est débitée une fois, « verified », fournisseur C3', async () => {
  const base = fausseBase()
  const resultat = await lancer(base, {
    chercher: async () => ({
      email: 'recrutement@exemple.fr', nature: 'publiee_verifiee', etape: 'site', sourceUrl: 'https://exemple.fr/contact',
      site: 'https://exemple.fr', portail: null, personName: null, roleLabel: null, verifieLe: '2026-10-01T09:59:00.000Z',
    }),
  })
  assert.equal(resultat.statut, 'trouvee')
  assert.equal(resultat.debite, true)
  assert.equal(base.appels.droit, 1, 'le crédit est contrôlé avant toute recherche')
  assert.equal(base.appels.enregistrees.length, 1)
  assert.deepEqual(base.appels.enregistrees[0], {
    userId: MOI,
    searchCompanyId: LIEN_ID,
    email: 'recrutement@exemple.fr',
    personName: null,
    roleLabel: null,
    statut: 'verified',
    fournisseur: 'site-officiel:publiee_verifiee:site',
    sourceUrl: 'https://exemple.fr/contact',
    verifieLe: '2026-10-01T09:59:00.000Z',
  })
  assert.deepEqual(base.appels.douteuses, [])
  assert.deepEqual(base.appels.sansAdresse, [])
})

test('une adresse publiée non confirmée reste « published », fournisseur site-officiel:<nature>:<etape>', async () => {
  const base = fausseBase()
  await lancer(base, {
    chercher: async () => ({ email: 'contact@exemple.fr', nature: 'publiee_webmail', etape: 'recherche_web', sourceUrl: null }),
  })
  assert.equal(base.appels.enregistrees.length, 1)
  assert.equal(base.appels.enregistrees[0].statut, 'published')
  assert.equal(base.appels.enregistrees[0].fournisseur, 'site-officiel:publiee_webmail:recherche_web')
  assert.equal(base.appels.enregistrees[0].verifieLe, null)
})

test('une boîte déduite puis confirmée : smtp-spontao:valid:role ou :personne', async () => {
  for (const [motif, attendu] of [['valide_role', 'smtp-spontao:valid:role'], ['valide_personne', 'smtp-spontao:valid:personne']]) {
    const base = fausseBase()
    await lancer(base, {
      chercher: async () => ({
        email: 'rh@exemple.fr', nature: 'verifiee_smtp', etape: 'deduction_smtp', motif, verifieLe: '2026-10-01T09:58:00.000Z',
        personName: motif === 'valide_personne' ? 'Jean Dupont' : null, roleLabel: motif === 'valide_personne' ? 'Gérant' : null,
      }),
    })
    assert.equal(base.appels.enregistrees[0].statut, 'verified')
    assert.equal(base.appels.enregistrees[0].fournisseur, attendu)
    assert.equal(base.appels.enregistrees[0].verifieLe, '2026-10-01T09:58:00.000Z')
  }
})

test('Hunter ne déclasse jamais une adresse confirmée par SMTP, et n’est même pas appelé', async () => {
  for (const nature of ['publiee_verifiee', 'verifiee_smtp']) {
    const base = fausseBase()
    let appelsHunter = 0
    const resultat = await lancer(base, {
      chercher: async () => ({ email: 'rh@exemple.fr', nature, etape: 'site', motif: 'valide_role', verifieLe: '2026-10-01T09:57:00.000Z' }),
      hunter: {
        cle: 'cle-hunter-de-test',
        verifier: async () => { appelsHunter += 1; return { status: 'invalid', providerStatus: 'invalid' } },
        decouvrir: async () => { appelsHunter += 1; return { contacts: [{ email: 'autre@exemple.fr' }] } },
      },
    })
    assert.equal(appelsHunter, 0)
    assert.equal(resultat.statut, 'trouvee')
    assert.equal(base.appels.enregistrees.length, 1)
    assert.equal(base.appels.enregistrees[0].email, 'rh@exemple.fr')
    assert.equal(base.appels.enregistrees[0].statut, 'verified')
  }
})

test('sans confirmation SMTP, Hunter garde son rôle d’hier : « invalid » écarte, « valid » vérifie', async () => {
  const publiee = async () => ({ email: 'contact@exemple.fr', nature: 'publiee', etape: 'site' })

  const verifiee = fausseBase()
  await lancer(verifiee, {
    chercher: publiee,
    hunter: { cle: 'cle', verifier: async () => ({ status: 'verified', providerStatus: 'valid', checkedAt: '2026-10-01T09:00:00.000Z' }) },
  })
  assert.equal(verifiee.appels.enregistrees[0].statut, 'verified')
  assert.equal(verifiee.appels.enregistrees[0].fournisseur, 'site-officiel+hunter:valid')

  // Écartée, puis la base de Hunter : un doute est gardé pour mémoire, sans débit.
  const ecartee = fausseBase()
  const resultat = await lancer(ecartee, {
    chercher: publiee,
    hunter: {
      cle: 'cle',
      verifier: async (email) => (email === 'contact@exemple.fr'
        ? { status: 'invalid', providerStatus: 'invalid' }
        : { status: 'risky', providerStatus: 'accept_all', checkedAt: null, sources: [] }),
      decouvrir: async () => ({ contacts: [{ email: 'j.dupont@exemple.fr', firstName: 'Jean', lastName: 'Dupont', position: 'DRH' }] }),
    },
  })
  assert.equal(resultat.statut, 'douteuse')
  assert.equal(resultat.debite, false)
  assert.deepEqual(ecartee.appels.enregistrees, [], 'une adresse douteuse n’est jamais payée')
  assert.equal(ecartee.appels.douteuses.length, 1)
  assert.equal(ecartee.appels.douteuses[0].verification_status, 'risky')
  assert.deepEqual(ecartee.appels.sansAdresse, [])
})

test('une attente du vérificateur SMTP n’écrit rien : ni contact, ni débit, ni portail, ni « sans adresse »', async () => {
  const base = fausseBase()
  const resultat = await lancer(base, {
    chercher: async () => { throw Object.assign(new Error('verification_en_attente'), { retryable: true, retryAfterS: 46 }) },
    hunter: { cle: 'cle', ...pasDeHunter },
  })
  assert.deepEqual(resultat, { statut: 'attente_smtp', retryAfterS: 46 })
  assert.deepEqual(base.appels.enregistrees, [])
  assert.deepEqual(base.appels.douteuses, [])
  assert.deepEqual(base.appels.portails, [])
  assert.deepEqual(base.appels.sansAdresse, [])
})

test('le refus de crédit remonte, avant la recherche comme au moment du débit', async () => {
  let recherches = 0
  const sansCredit = fausseBase({ droit: 'insufficient_or_expired_credits' })
  await assert.rejects(
    lancer(sansCredit, { chercher: async () => { recherches += 1; return null } }),
    /insufficient_or_expired_credits/,
  )
  assert.equal(recherches, 0, 'aucune recherche pour qui ne pourrait pas payer')

  // Crédit consommé entre-temps par une autre recherche : le débit refuse.
  const course = fausseBase({ enregistrer: 'insufficient_or_expired_credits' })
  await assert.rejects(
    lancer(course, { chercher: async () => ({ email: 'rh@exemple.fr', nature: 'publiee', etape: 'site' }) }),
    /insufficient_or_expired_credits/,
  )
  assert.equal(course.appels.enregistrees.length, 1)
})

test('une adresse déjà envoyable n’est ni recherchée ni redébitée', async () => {
  const base = fausseBase({
    lien: lienGarde({ contacts: [{ email: 'rh@exemple.fr', verification_status: 'published', verified_at: null }] }),
  })
  const resultat = await lancer(base, { chercher: async () => { throw new Error('ne_doit_pas_chercher') } })
  assert.deepEqual(resultat, { statut: 'deja_trouvee', statutContact: 'published', email: 'rh@exemple.fr', verifieLe: null })
  assert.equal(base.appels.droit, 0)
  assert.deepEqual(base.appels.enregistrees, [])
})

// ——— Défaut du 02/10 : entreprise déjà payée dans un autre dossier ———
// Gratuit, 10 adresses sur 10 : droit_de_recherche refuse. L'entreprise a été
// payée dans le dossier « stage » ; la personne la garde dans « alternance ».

const CONTACT_PAYE = Object.freeze({
  id: '5b9e2f60-3c1d-4e7a-9f80-1a2b3c4d5e6f',
  search_company_id: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
  email: 'RH@Exemple.fr',
  person_name: 'Jeanne Martin',
  role_label: 'DRH',
  verification_status: 'verified',
  verification_provider: 'site-officiel:publiee_verifiee:site',
  source_url: 'https://exemple.fr/contact',
  verified_at: '2026-09-20T08:00:00.000Z',
  pack_entitlement_id: '2d3e4f5a-6b7c-4d8e-9fa0-1b2c3d4e5f60',
  debite_le: '2026-09-20T08:01:00.000Z',
})

const CACHE_CONFIRME = Object.freeze({
  siren: SIREN, statut: 'trouvee', email: 'recrutement@exemple.fr', person_name: null, role_label: null,
  source_url: 'https://exemple.fr/mentions-legales', site: 'https://exemple.fr', portail_url: null, etape: 'site',
  nature: 'publiee_verifiee', version_site: 2, preuve_site: 'siren', verifie_le: '2026-09-30T08:00:00.000Z',
  expire_le: '2026-10-30T08:00:00.000Z',
})

test('formule vide : l’entreprise payée dans un autre dossier sort du cache, sans crédit exigé ni consommé', async () => {
  const base = fausseBase({ droit: 'insufficient_or_expired_credits', dejaPayee: CONTACT_PAYE, cache: CACHE_CONFIRME })
  // La cascade lit l'expiration du cache à sa propre horloge : figée à
  // INSTANT, sinon ce cache expiré le 30/10/2026 ne serait plus lu.
  const resultat = await lancer(base, { hunter: { cle: 'cle', ...pasDeHunter }, cascade: { maintenant: new Date(INSTANT) } })
  assert.equal(resultat.statut, 'trouvee', 'plus de « Plus d’adresse disponible » pour une adresse déjà payée')
  assert.equal(resultat.debite, false, 'le débit d’origine vaut')
  assert.deepEqual(base.appels.lecturesDejaPayee, [[MOI, LIEN_ID]])
  assert.equal(base.appels.droit, 0, 'aucun crédit exigé')
  // La branche deja_payee d'enregistrer_adresse_trouvee rattache ce contact
  // au débit d'origine (éprouvé dans adresses-v2-smtp.pg.test.mjs).
  assert.equal(base.appels.enregistrees.length, 1)
  assert.equal(base.appels.enregistrees[0].email, 'recrutement@exemple.fr')
  assert.equal(base.appels.enregistrees[0].statut, 'verified')
  assert.equal(base.appels.essais, 0)

  // Une adresse publiée lue au cache n'est pas confiée à Hunter (notre
  // quota) : rien n'est à facturer pour elle.
  const publiee = fausseBase({ droit: 'insufficient_or_expired_credits', dejaPayee: CONTACT_PAYE })
  const r2 = await lancer(publiee, {
    chercher: async () => ({ email: 'contact@exemple.fr', nature: 'publiee', etape: 'cache' }),
    hunter: { cle: 'cle', ...pasDeHunter },
  })
  assert.equal(r2.statut, 'trouvee')
  assert.equal(publiee.appels.enregistrees[0].statut, 'published')
})

test('adresse déjà payée, cache expiré : aucune étape payante, l’adresse payée est rattachée telle quelle', async () => {
  const site = async () => ({ site: null, preuve: null, cause: 'aucun_site' })
  const fiche = { siren: SIREN, nom: 'EXEMPLE SAS', dirigeants: [], tranche: '11', natureJuridique: '5499' }
  // Devant la recherche web, puis devant l'IA (même gratuite) : la cascade
  // s'arrête avant de payer.
  for (const etapes of [{ rechercheWeb: true }, { ia: true }]) {
    const base = fausseBase({ droit: 'insufficient_or_expired_credits', dejaPayee: CONTACT_PAYE })
    let recherchesWeb = 0
    let reseau = 0
    const resultat = await lancer(base, {
      cascade: {
        versionSite: 2,
        siteV2: site,
        resolveur: { a: async () => ({}), mx: async () => ({}) },
        optionsV2: { fiche },
        rechercheWeb: etapes.rechercheWeb ? async () => { recherchesWeb += 1; return [] } : null,
        ia: etapes.ia ? [{ fournisseur: 'gemini', cle: 'cle', modele: 'gemini-2.5-flash-lite', gratuit: true, quotaJour: 480 }] : [],
        fetchImplementation: async () => { reseau += 1; throw new Error('aucun_reseau') },
      },
      hunter: { cle: 'cle', ...pasDeHunter },
    })
    assert.equal(recherchesWeb, 0, 'aucune recherche web pour une adresse déjà payée')
    assert.equal(reseau, 0, 'ni IA, ni autre appel réseau')
    assert.equal(base.appels.essais, 0, 'aucun essai compté')
    assert.equal(base.appels.droit, 0)
    assert.equal(resultat.statut, 'trouvee')
    assert.equal(resultat.debite, false)
    // Telle qu'elle a été trouvée : statut, fournisseur et date d'origine.
    assert.deepEqual(base.appels.enregistrees, [{
      userId: MOI,
      searchCompanyId: LIEN_ID,
      email: 'rh@exemple.fr',
      personName: 'Jeanne Martin',
      roleLabel: 'DRH',
      statut: 'verified',
      fournisseur: 'site-officiel:publiee_verifiee:site',
      sourceUrl: 'https://exemple.fr/contact',
      verifieLe: '2026-09-20T08:00:00.000Z',
    }])
    // Rien n'est conclu sur l'entreprise : ni échec au cache commun, ni « sans adresse ».
    assert.deepEqual(base.appels.cacheEcrit, [])
    assert.deepEqual(base.appels.sansAdresse, [])
  }
})

test('adresse déjà payée : une autre erreur de la cascade remonte, et sans paiement ailleurs le crédit reste exigé', async () => {
  const base = fausseBase({ droit: 'insufficient_or_expired_credits', dejaPayee: CONTACT_PAYE })
  await assert.rejects(lancer(base, { chercher: async () => { throw new Error('erreur_base') } }), /erreur_base/)
  assert.deepEqual(base.appels.enregistrees, [])

  // Un contact non envoyable ne vaut pas paiement, même si la base le rendait.
  const douteux = fausseBase({ droit: 'insufficient_or_expired_credits', dejaPayee: { ...CONTACT_PAYE, verification_status: 'unverified' } })
  await assert.rejects(lancer(douteux, { chercher: async () => null }), /insufficient_or_expired_credits/)
  assert.equal(douteux.appels.droit, 1)

  // Sans adresse payée ailleurs, une étape payante refusée faute d'essais remonte.
  const epuise = fausseBase()
  await assert.rejects(lancer(epuise, { chercher: async () => { throw new Error('essais_epuises') } }), /essais_epuises/)
})

test('le lien d’un autre compte, ou une entreprise écartée, n’est pas cherché', async () => {
  const autre = fausseBase({ lien: lienGarde({ searches: { user_id: AUTRE, candidate_profiles: null } }) })
  await assert.rejects(lancer(autre, { chercher: async () => null }), /search_company_not_found/)
  await assert.rejects(lancer(fausseBase({ lien: null }), { chercher: async () => null }), /search_company_not_found/)
  const ecartee = fausseBase({ lien: lienGarde({ decision: 'removed' }) })
  await assert.rejects(lancer(ecartee, { chercher: async () => null }), /company_not_kept/)
  assert.equal(autre.appels.droit + ecartee.appels.droit, 0)
})

test('un portail sans adresse est gardé, sans débit', async () => {
  const base = fausseBase()
  const resultat = await lancer(base, { chercher: async () => ({ portail: 'https://exemple.fr/carrieres' }) })
  assert.deepEqual(resultat, { statut: 'portail', portail: 'https://exemple.fr/carrieres' })
  assert.deepEqual(base.appels.portails, [{ id: LIEN_ID, url: 'https://exemple.fr/carrieres' }])
  assert.deepEqual(base.appels.enregistrees, [])
  assert.deepEqual(base.appels.sansAdresse, [])
})

test('« sans adresse » n’est rangé que sur un vrai rien : v2 sans cache négatif reste à reprendre', async () => {
  // v2, une étape coupée : la cascade rend null sans cache négatif.
  const coupee = fausseBase()
  const r1 = await lancer(coupee, { cascade: { versionSite: 2 }, chercher: async () => null })
  assert.deepEqual(r1, { statut: 'sans_adresse', conclu: false })
  assert.deepEqual(coupee.appels.sansAdresse, [])

  // v2 qui a conclu : le cache négatif est écrit, l'entreprise se range.
  const conclue = fausseBase()
  const r2 = await lancer(conclue, {
    cascade: { versionSite: 2 },
    chercher: async (_e, deps) => {
      await deps.base.ecrireCache({ siren: SIREN, statut: 'introuvable', email: null, portail_url: null })
      return null
    },
  })
  assert.deepEqual(r2, { statut: 'sans_adresse', conclu: true })
  assert.deepEqual(conclue.appels.sansAdresse, [{ id: LIEN_ID, iso: new Date(INSTANT).toISOString() }])

  // v2, échec lu au cache négatif : conclu aussi.
  const lue = fausseBase()
  await lancer(lue, {
    cascade: { versionSite: 2 },
    chercher: async (_e, deps) => { await deps.base.journaliser({ siren: SIREN, etape: 'cache_negatif', trouvee: false }); return null },
  })
  assert.equal(lue.appels.sansAdresse.length, 1)

  // v1 : comportement d'hier, un rien est rangé.
  const v1 = fausseBase()
  await lancer(v1, { chercher: async () => null })
  assert.equal(v1.appels.sansAdresse.length, 1)
})

test('l’entreprise part à la cascade avec ce qui sert à prouver le site, et le service visé', async () => {
  const base = fausseBase({
    lien: lienGarde({ searches: { user_id: MOI, candidate_profiles: { target_roles: [], job_families: [] } } }),
  })
  let recue = null
  let depsRecues = null
  await lancer(base, {
    cascade: { versionSite: 2, ia: [] },
    chercher: async (entreprise, deps) => { recue = entreprise; depsRecues = deps; return null },
  })
  assert.deepEqual(recue, {
    nom: 'EXEMPLE SAS', ville: 'Lyon', siren: SIREN, codePostal: '69002', adresse: '1 rue X', nafLibelle: 'Édition de logiciels',
  })
  assert.equal(depsRecues.versionSite, 2)
  assert.deepEqual(depsRecues.ia, [])
  assert.equal(depsRecues.smtp, null)
})

test('avec la vraie cascade : une adresse confirmée lue au cache est payée « verified » une fois', async () => {
  const base = fausseBase({
    cache: {
      siren: SIREN, statut: 'trouvee', email: 'recrutement@exemple.fr', person_name: null, role_label: null,
      source_url: 'https://exemple.fr/mentions-legales', site: 'https://exemple.fr', portail_url: null, etape: 'site',
      nature: 'publiee_verifiee', version_site: 2, preuve_site: 'siren', verifie_le: '2026-09-30T08:00:00.000Z',
      expire_le: '2026-10-30T08:00:00.000Z',
    },
  })
  // La cascade lit l'expiration du cache à sa propre horloge : figée à
  // INSTANT, sinon ce cache expiré le 30/10/2026 ne serait plus lu.
  const resultat = await lancer(base, { hunter: { cle: 'cle', ...pasDeHunter }, cascade: { maintenant: new Date(INSTANT) } })
  assert.equal(resultat.statut, 'trouvee')
  assert.equal(base.appels.enregistrees.length, 1)
  assert.equal(base.appels.enregistrees[0].statut, 'verified')
  assert.equal(base.appels.enregistrees[0].fournisseur, 'site-officiel:publiee_verifiee:site')
  assert.equal(base.appels.enregistrees[0].verifieLe, '2026-09-30T08:00:00.000Z')
  for (const ligne of base.appels.journal) {
    assert.doesNotMatch(JSON.stringify(ligne), /@/, 'aucune adresse dans le journal des coûts')
  }
})

// ——— Vérificateur SMTP sous échéance ———

test('sous l’échéance, le vérificateur rend un « occupé » que la cascade lit comme une attente', async () => {
  let horloge = 0
  let appelsReels = 0
  const borne = smtpBorne(
    { verifier: async () => { appelsReels += 1; return { resultats: [] } }, attenteMaxMs: 45_000, attendre: async (ms) => { horloge += ms } },
    { echeance: 100_000, maintenant: () => horloge },
  )
  // Assez de temps : l'appel part, borné au temps restant.
  let optionsRecues = null
  const avecOptions = smtpBorne(
    { verifier: async (_d, options) => { optionsRecues = options; return { resultats: [] } } },
    { echeance: 50_000, maintenant: () => 0 },
  )
  await avecOptions.verifier({ domaine: 'exemple.fr', adresses: ['rh@exemple.fr'] })
  assert.equal(optionsRecues.timeoutMs, 50_000)

  // Un tour annoncé dans 30 s laisserait moins de 40 s : on n'attend pas.
  horloge = 40_000
  await borne.attendre(30_000)
  assert.equal(horloge, 40_000, 'aucune attente inutile')
  await assert.rejects(borne.verifier({ domaine: 'exemple.fr', adresses: ['rh@exemple.fr'] }), (erreur) => {
    assert.equal(erreur.status, 429)
    assert.equal(erreur.retryable, true)
    // Au-delà des 45 s d'attente de la cascade (elle cède), sous 600 s (elle
    // ne croit pas le vérificateur absent).
    assert.ok(erreur.retryAfterS > 45 && erreur.retryAfterS <= 600)
    return true
  })
  assert.equal(appelsReels, 0)

  // Moins de 40 s restantes : pas de session ouverte.
  const tard = smtpBorne({ verifier: async () => { appelsReels += 1 } }, { echeance: 30_000, maintenant: () => 0 })
  await assert.rejects(tard.verifier({}), /smtp_indisponible/)
  assert.equal(appelsReels, 0)
  assert.equal(smtpBorne(null, { echeance: 1 }), null)
})

// ——— Drapeaux de production (C4) ———

test('par défaut : v1, ni recherche web, ni SMTP, ni IA, OSM coupé, preuves faibles éteintes', () => {
  const reglages = reglagesDepuisEnvironnement({ GEMINI_API_KEY: 'cle-gemini', OPENAI_API_KEY: 'cle-openai', EMAIL_VERIFICATION_API_KEY: 'cle-hunter' })
  assert.equal(reglages.hunterCle, '', 'la clé Hunter seule ne suffit plus : HUNTER_RECHERCHE=oui, CGV et confidentialité d’abord')
  assert.deepEqual(reglages.domainesExclus, [])
  assert.equal(reglages.versionSite, 1)
  assert.deepEqual(reglages.sources, { wikidata: true, osm: false, rdap: true })
  assert.deepEqual(reglages.preuves, { siren_parent: false, rdap_afnic: false, wikidata: false, adresse_postale: false })
  assert.deepEqual(reglages.fournisseursRecherche, [])
  assert.equal(reglages.rechercheElargie, false)
  assert.equal(reglages.smtp, null)
  assert.deepEqual(reglages.ia, [], 'une clé d’IA seule ne suffit plus')

  assert.equal(dependancesDepuisEnvironnement({ EMAIL_VERIFICATION_API_KEY: 'cle-hunter' }).hunter, null)
  const allume = dependancesDepuisEnvironnement({ EMAIL_VERIFICATION_API_KEY: 'cle-hunter', HUNTER_RECHERCHE: 'oui', ADRESSES_DOMAINES_EXCLUS: 'exclu.fr, https://www.autre-exclu.fr/' })
  assert.equal(allume.hunter.cle, 'cle-hunter')
  assert.deepEqual(allume.cascade.domainesExclus, ['exclu.fr', 'autre-exclu.fr'])
  const deps = dependancesDepuisEnvironnement(() => undefined, { fetchImplementation: async () => { throw new Error('aucun_reseau') } })
  assert.equal(deps.cascade.versionSite, 1)
  assert.equal(deps.cascade.rechercheWeb, null)
  assert.equal(deps.cascade.smtp, null)
  assert.deepEqual(deps.cascade.ia, [])
  // Recette du 02/10 : 30 s et 40 requêtes, le budget de pages faisait échouer les grands sites.
  assert.equal(deps.cascade.optionsV2.echeanceMs, 30_000)
  assert.equal(deps.cascade.optionsV2.requetesMax, 40)
  assert.equal(deps.cascade.optionsV2.pagesMax, 16)
  assert.equal(deps.hunter, null)
})

test('drapeaux allumés : v2, preuves choisies, moteurs dans l’ordre avec leur clé, SMTP aux trois variables, IA', () => {
  const env = {
    ADRESSES_VERSION_SITE: '2',
    ADRESSES_PREUVES: 'rdap_afnic, wikidata, inconnue',
    ADRESSES_SOURCES: 'wikidata',
    RECHERCHE_WEB_FOURNISSEURS: 'staan,parallel,perplexity,staan',
    RECHERCHE_ELARGIE: 'oui',
    STAAN_API_KEY: 'cle-staan',
    PARALLEL_API_KEY: 'cle-parallel',
    SMTP_VERIF_URL: 'https://verif.exemple.fr/',
    SMTP_VERIF_SECRET: 's'.repeat(40),
    SMTP_VAUT_VERIFICATION: 'oui',
    DEDUCTION_PERSONNES: 'oui',
    IA_RECHERCHE_GEMINI: 'oui',
    GEMINI_API_KEY: 'cle-gemini',
  }
  const reglages = reglagesDepuisEnvironnement((nom) => env[nom])
  assert.equal(reglages.versionSite, 2)
  assert.deepEqual(reglages.preuves, { siren_parent: false, rdap_afnic: true, wikidata: true, adresse_postale: false })
  assert.deepEqual(reglages.sources, { wikidata: true, osm: false, rdap: false })
  // L'adresse postale du registre : seulement nommée dans ADRESSES_PREUVES,
  // et transmise telle quelle à la recherche v2.
  const adresse = reglagesDepuisEnvironnement({ ADRESSES_PREUVES: ' Adresse_Postale ,siren_parent' })
  assert.deepEqual(adresse.preuves, { siren_parent: true, rdap_afnic: false, wikidata: false, adresse_postale: true })
  assert.equal(reglagesDepuisEnvironnement({ ADRESSES_PREUVES: 'adresse-postale, adresse' }).preuves.adresse_postale, false)
  assert.equal(dependancesDepuisEnvironnement({ ADRESSES_PREUVES: 'adresse_postale' }).cascade.optionsV2.preuves.adresse_postale, true)
  assert.deepEqual(reglages.fournisseursRecherche.map((f) => f.nom), ['staan', 'parallel'], 'perplexity sans clé est sauté')
  assert.equal(reglages.rechercheElargie, true)
  assert.equal(reglages.personnes, true)
  assert.equal(reglages.ia.length, 1)
  assert.equal(reglages.ia[0].fournisseur, 'gemini')
  assert.equal(typeof dependancesDepuisEnvironnement(env).cascade.rechercheElargie, 'function')

  // Sans l'accord écrit, pas de vérificateur ; en HTTP ou avec un secret court non plus.
  assert.equal(reglagesDepuisEnvironnement({ ...env, SMTP_VAUT_VERIFICATION: '' }).smtp, null)
  const erreurs = console.error
  console.error = () => {}
  try {
    assert.equal(reglagesDepuisEnvironnement({ ...env, SMTP_VERIF_URL: 'http://verif.exemple.fr/' }).smtp, null)
    assert.equal(reglagesDepuisEnvironnement({ ...env, SMTP_VERIF_SECRET: 'court' }).smtp, null)
  } finally {
    console.error = erreurs
  }
})

test('le vérificateur SMTP de production : secret en en-tête, jamais de redirection suivie', async () => {
  const env = { SMTP_VERIF_URL: 'https://verif.exemple.fr/', SMTP_VERIF_SECRET: 's'.repeat(40), SMTP_VAUT_VERIFICATION: 'oui' }
  let requete = null
  const fetchImplementation = async (url, init) => {
    requete = { url: String(url), init }
    return new Response(JSON.stringify({ domaine: 'exemple.fr', resultats: [{ email: 'rh@exemple.fr', conclusion: 'valide' }], catchAll: false }), { status: 200 })
  }
  const deps = dependancesDepuisEnvironnement((nom) => env[nom], { fetchImplementation })
  assert.equal(deps.cascade.smtp.personnes, false)
  const reponse = await deps.cascade.smtp.verifier({ domaine: 'exemple.fr', adresses: ['rh@exemple.fr'] }, { timeoutMs: 1000 })
  assert.equal(reponse.resultats[0].conclusion, 'valide')
  assert.equal(requete.url, 'https://verif.exemple.fr/verifier')
  assert.equal(requete.init.redirect, 'manual')
  assert.equal(requete.init.headers.Authorization, `Bearer ${'s'.repeat(40)}`)
  assert.doesNotMatch(requete.url, /s{40}|rh@/)
})

test('le DNS natif injecté sert aux MX, sans DNS sur HTTPS', async () => {
  const demandes = []
  const deps = dependancesDepuisEnvironnement(() => undefined, {
    fetchImplementation: async () => { throw new Error('pas_de_doh') },
    natif: async (nom, type) => { demandes.push(`${type} ${nom}`); return [{ exchange: 'mx.exemple.fr.', preference: 10 }] },
  })
  assert.deepEqual(await deps.cascade.resoudreMx('exemple.fr'), [{ exchange: 'mx.exemple.fr', priority: 10 }])
  assert.deepEqual(demandes, ['MX exemple.fr'])
})

test('la base Supabase : le débit passe par enregistrer_adresse_trouvee, le doute ne remplace rien', async () => {
  const appels = []
  const client = {
    rpc: async (nom, params) => { appels.push(['rpc', nom, params]); return { data: null, error: null } },
    from: (table) => ({
      upsert: async (row, options) => { appels.push(['upsert', table, row, options]); return { error: null } },
    }),
  }
  const base = baseSupabase(client)
  await base.enregistrerAdresseTrouvee({
    userId: MOI, searchCompanyId: LIEN_ID, email: 'rh@exemple.fr', statut: 'verified', fournisseur: 'smtp-spontao:valid:role', verifieLe: 'x',
  })
  await base.garderAdresseDouteuse({ search_company_id: LIEN_ID, email: 'a@exemple.fr', verification_status: 'risky' })
  assert.deepEqual(appels[0], ['rpc', 'enregistrer_adresse_trouvee', {
    _user: MOI, _search_company_id: LIEN_ID, _email: 'rh@exemple.fr', _person_name: null, _role_label: null,
    _statut: 'verified', _fournisseur: 'smtp-spontao:valid:role', _source_url: null, _verifie_le: 'x',
  }])
  assert.deepEqual(appels[1][3], { onConflict: 'search_company_id', ignoreDuplicates: true })
})

test('la base Supabase : l’adresse payée ailleurs se lit par adresse_deja_payee, au rôle serveur', async () => {
  const appels = []
  const serveur = {
    rpc: async (nom, params) => { appels.push([nom, params]); return { data: [CONTACT_PAYE], error: null } },
  }
  // Le client de la personne ne sert qu'à lire le lien : l'adresse payée vit
  // dans un autre dossier, la fonction contrôle elle-même le propriétaire.
  const personne = { rpc: async () => { throw new Error('pas_au_client_de_la_personne') } }
  const base = baseSupabase(serveur, { lecture: personne })
  assert.deepEqual(await base.adresseDejaPayee(MOI, LIEN_ID), CONTACT_PAYE)
  assert.deepEqual(appels, [['adresse_deja_payee', { _user: MOI, _search_company_id: LIEN_ID }]])

  const vide = baseSupabase({ rpc: async () => ({ data: [], error: null }) })
  assert.equal(await vide.adresseDejaPayee(MOI, LIEN_ID), null)
  const panne = baseSupabase({ rpc: async () => ({ data: null, error: { message: 'permission denied' } }) })
  await assert.rejects(panne.adresseDejaPayee(MOI, LIEN_ID), /permission denied/)
})

// ——— Avec la vraie cascade v2 (faux site, faux vérificateur, aucun réseau) ———

function siteProuve(surcharge = {}) {
  return {
    site: 'https://www.exemple.fr',
    domaine: 'exemple.fr',
    hebergeur: false,
    preuve: { type: 'siren', detail: {} },
    origineSite: 'raison_sociale',
    portail: null,
    email: 'contact@exemple.fr',
    sourceUrl: 'https://www.exemple.fr/contact',
    rang: 5,
    horsDomaine: false,
    webmail: false,
    nature: 'publiee',
    observees: [{ email: 'contact@exemple.fr', horsDomaine: false, webmail: false, contexte: 'contact', source: 'texte', url: 'https://www.exemple.fr/contact' }],
    mx: { joignable: true, fournisseur: 'autre' },
    dirigeants: [],
    cause: null,
    ...surcharge,
  }
}

function cascadeV2({ site = siteProuve(), avis }) {
  const sessions = []
  const attentes = []
  return {
    sessions,
    attentes,
    cascade: {
      versionSite: 2,
      siteV2: async () => site,
      resolveur: { a: async () => ({}), mx: async () => ({}) },
      optionsV2: { fiche: { siren: SIREN, nom: 'EXEMPLE SAS', dirigeants: [], tranche: '11' } },
      fetchImplementation: async () => { throw new Error('aucun_reseau') },
      smtp: {
        verifier: async (demande) => { sessions.push(demande); return avis(demande) },
        attendre: async (ms) => { attentes.push(ms) },
      },
    },
  }
}
const avisTous = (conclusion) => ({ domaine, adresses }) => ({
  domaine, fournisseur: 'autre', catchAll: false, joignable: true, bloque: false,
  resultats: adresses.map((email) => ({ email, conclusion })),
})
const occupe = (secondes) => Object.assign(new Error('smtp_indisponible'), { retryable: true, status: 429, retryAfterS: secondes })

test('vraie cascade v2 : publiée et confirmée par SMTP → payée « verified », jamais revue par Hunter', async () => {
  const base = fausseBase()
  const { cascade, sessions } = cascadeV2({ avis: avisTous('valide') })
  const resultat = await lancer(base, { cascade, hunter: { cle: 'cle', ...pasDeHunter } })
  assert.equal(resultat.statut, 'trouvee')
  assert.equal(sessions.length, 1)
  assert.equal(base.appels.enregistrees.length, 1)
  assert.equal(base.appels.enregistrees[0].statut, 'verified')
  assert.equal(base.appels.enregistrees[0].fournisseur, 'site-officiel:publiee_verifiee:site')
  assert.equal(base.appels.cacheEcrit[0].nature, 'publiee_verifiee')
  assert.ok(!JSON.stringify(base.appels.journal).includes('@'))
})

test('vraie cascade v2 : site sans adresse, boîte de fonction déduite et confirmée → « smtp-spontao:valid:role »', async () => {
  const base = fausseBase()
  const { cascade } = cascadeV2({
    site: siteProuve({ email: null, sourceUrl: null, nature: null, observees: [], cause: 'aucune_adresse' }),
    avis: avisTous('valide'),
  })
  const resultat = await lancer(base, { cascade })
  assert.equal(resultat.statut, 'trouvee')
  assert.equal(base.appels.enregistrees[0].statut, 'verified')
  assert.equal(base.appels.enregistrees[0].fournisseur, 'smtp-spontao:valid:role')
  assert.equal(base.appels.enregistrees[0].personName, null)
})

test('vraie cascade v2 : vérificateur occupé au-delà de 45 s → attente, rien au cache, rien de débité', async () => {
  const base = fausseBase()
  const { cascade, attentes } = cascadeV2({ avis: () => { throw occupe(30) } })
  const resultat = await lancer(base, { cascade })
  assert.deepEqual(resultat, { statut: 'attente_smtp', retryAfterS: 30 })
  assert.deepEqual(attentes, [30_000], 'un tour attendu, le suivant dépasserait 45 s')
  // Seulement le site prouvé, en suspens un jour : ni adresse, ni échec.
  assert.deepEqual(base.appels.cacheEcrit.map((l) => [l.statut, l.email, l.site]), [['en_suspens', null, 'https://www.exemple.fr']])
  assert.deepEqual(base.appels.enregistrees, [])
  assert.deepEqual(base.appels.sansAdresse, [])
})

test('vraie cascade v2 : plus le temps d’une session avant l’échéance → aucune session ouverte, attente', async () => {
  const base = fausseBase()
  const { cascade, sessions } = cascadeV2({ avis: avisTous('valide') })
  // Il reste 30 s à l'entreprise : moins que le temps laissé à une session.
  const resultat = await lancer(base, { cascade, echeance: INSTANT + 30_000 })
  assert.equal(resultat.statut, 'attente_smtp')
  assert.ok(resultat.retryAfterS > 45 && resultat.retryAfterS <= 600)
  assert.equal(sessions.length, 0, 'une session coupée serait comptée par le VPS sans nous servir')
  assert.deepEqual(base.appels.cacheEcrit.map((l) => l.statut), ['en_suspens'])
  assert.deepEqual(base.appels.enregistrees, [])
})

// ——— Défauts relevés le 01/10 ———

test('Hunter : une adresse de sa base n’est payée que si NOTRE vérificateur la confirme', async () => {
  const decouvrir = async () => ({ contacts: [{ email: 'J.Dupont@Exemple.fr', firstName: 'Jean', lastName: 'Dupont', position: 'DRH' }] })
  const hunterValide = { cle: 'cle', decouvrir, verifier: async () => ({ status: 'verified', providerStatus: 'valid', checkedAt: '2026-10-01T09:00:00.000Z', sources: [] }) }
  const avis = (conclusion, autres = {}) => ({
    verifier: async ({ domaine, adresses }) => ({
      domaine, catchAll: false, joignable: true, bloque: false, resultats: adresses.map((email) => ({ email, conclusion })), ...autres,
    }),
  })

  // Confirmée : vérifiée, payée une fois, fournisseur qui dit les deux.
  const confirmee = fausseBase()
  const sessions = []
  const r1 = await lancer(confirmee, {
    chercher: async () => null,
    cascade: { smtp: { verifier: async (demande) => { sessions.push(demande); return avis('valide').verifier(demande) } } },
    hunter: hunterValide,
  })
  assert.equal(r1.statut, 'trouvee')
  assert.deepEqual(sessions, [{ domaine: 'exemple.fr', adresses: ['j.dupont@exemple.fr'] }])
  assert.equal(confirmee.appels.enregistrees[0].statut, 'verified')
  assert.equal(confirmee.appels.enregistrees[0].fournisseur, 'hunter+smtp-spontao:valid')

  // « valid » chez Hunter, doute chez nous (ou pas de vérificateur) : douteuse, jamais payée ni envoyable.
  for (const cascade of [{ smtp: avis('inconnu') }, { smtp: avis('valide', { catchAll: true }) }, {}]) {
    const doute = fausseBase()
    const r = await lancer(doute, { chercher: async () => null, cascade, hunter: hunterValide })
    assert.equal(r.statut, 'douteuse')
    assert.deepEqual(doute.appels.enregistrees, [])
    assert.equal(doute.appels.douteuses[0].verification_status, 'unverified', 'jamais « verified » sans notre vérificateur')
    assert.equal(doute.appels.douteuses[0].verification_provider, 'hunter:valid')
  }

  // Un domaine exclu n'est interrogé ni par nous, ni par le vérificateur de Hunter.
  const exclu = fausseBase()
  let appelsHunter = 0
  const rExclu = await lancer(exclu, {
    chercher: async () => ({ email: 'contact@exemple.fr', nature: 'publiee', etape: 'site' }),
    cascade: { domainesExclus: ['exemple.fr'] },
    hunter: { cle: 'cle', verifier: async () => { appelsHunter += 1; return { status: 'invalid', providerStatus: 'invalid' } } },
  })
  assert.equal(rExclu.statut, 'trouvee')
  assert.equal(appelsHunter, 0)
  // Un domaine exclu n'est pas interrogé.
  let appels = 0
  assert.equal(await confirmeeParNotreServeur('rh@exclu.fr', { verifier: async () => { appels += 1 } }, new Set(['exclu.fr'])), false)
  assert.equal(appels, 0)
})

test('vraie cascade v2 sans vérificateur : non conclue avec sa raison, jamais rangée « sans adresse »', async () => {
  const base = fausseBase()
  const resultat = await lancer(base, {
    cascade: {
      versionSite: 2,
      siteV2: async () => siteProuve({ email: null, sourceUrl: null, nature: null, observees: [], cause: 'aucune_adresse' }),
      resolveur: { a: async () => ({}), mx: async () => ({}) },
      optionsV2: { fiche: { siren: SIREN, nom: 'EXEMPLE SAS', dirigeants: [], tranche: '11' } },
      fetchImplementation: async () => { throw new Error('aucun_reseau') },
    },
  })
  assert.deepEqual(resultat, { statut: 'sans_adresse', conclu: false, raison: 'verificateur_absent' })
  assert.deepEqual(base.appels.sansAdresse, [])
  // Aucun échec au cache : seulement le site prouvé, en suspens un jour, pour
  // que la reprise ne repaie rien (036).
  assert.deepEqual(base.appels.cacheEcrit.map((l) => [l.statut, l.email, l.site]), [['en_suspens', null, 'https://www.exemple.fr']])
})

test('le journal ne reçoit qu’un code, jamais une adresse électronique', () => {
  // discover-contact journalise ses erreurs par codePourJournal : un message
  // de base ou d'un service peut citer l'adresse cherchée.
  assert.equal(codePourJournal(new Error('essais_epuises')), 'essais_epuises')
  assert.equal(codePourJournal(new Error('violation pour rh@exemple.fr')), 'violation pour [adresse]')
  assert.doesNotMatch(codePourJournal({ message: 'contacts: rh@exemple.fr, dg@exemple.fr' }), /@/)
  assert.equal(codePourJournal(null), 'erreur_inattendue')
})

// ——— Préparée en arrière-plan, puis gardée (02/10) ———
// La préparation met l'adresse publiée au cache commun sans la soumettre au
// vérificateur ; le clic « Garder » (decide_company puis discover-contact)
// l'y soumet avant tout débit.

// Un cache commun que la préparation (cascade seule) et le clic partagent.
function cacheCommun(base) {
  const lignes = new Map()
  const cascadeDOrigine = base.cascade
  base.cascade = (userId) => ({
    ...cascadeDOrigine(userId),
    lireCache: async (siren) => lignes.get(siren) || null,
    ecrireCache: async (ligne) => { base.appels.cacheEcrit.push(ligne); lignes.set(ligne.siren, ligne) },
  })
  return lignes
}

const ENTREPRISE_PREPAREE = Object.freeze({ nom: 'EXEMPLE SAS', ville: 'Lyon', siren: SIREN, codePostal: '69002' })
const parSession = (decider) => ({ domaine, adresses }) => ({
  domaine, fournisseur: 'autre', catchAll: false, joignable: true, bloque: false,
  resultats: adresses.map((email) => ({ email, conclusion: decider(email) })),
})

async function preparerPuisGarder({ avis, deps = {} }) {
  const base = fausseBase()
  const lignes = cacheCommun(base)
  const { cascade, sessions } = cascadeV2({ avis })
  const reglages = { ...cascade, maintenant: new Date(INSTANT) }
  const preparee = await chercherAdresse(ENTREPRISE_PREPAREE, { ...reglages, base: base.cascade(MOI), preparation: true })
  const sessionsPreparation = sessions.length
  const appelsApresPreparation = JSON.parse(JSON.stringify({ ...base.appels, cacheEcrit: [], journal: [] }))
  let resultat = null
  let erreur = null
  try {
    resultat = await lancer(base, { cascade: reglages, ...deps })
  } catch (e) {
    erreur = e
  }
  return { base, lignes, sessions, preparee, sessionsPreparation, appelsApresPreparation, resultat, erreur }
}

test('préparée sans vérificateur ni contact ni débit, puis gardée : contrôlée avant le débit, payée « verified » une fois', async () => {
  const r = await preparerPuisGarder({ avis: avisTous('valide'), deps: { hunter: { cle: 'cle', ...pasDeHunter } } })
  assert.deepEqual(r.preparee, { prete: true, nature: 'publiee', portail: null, motif: null, raison: null, reessayerDansS: null })
  assert.equal(r.sessionsPreparation, 0, 'aucune session SMTP pendant la préparation')
  assert.deepEqual(r.appelsApresPreparation.enregistrees, [], 'ni contact, ni débit')
  assert.equal(r.appelsApresPreparation.droit, 0)
  assert.equal(r.appelsApresPreparation.essais, 0)

  assert.equal(r.erreur, null)
  assert.equal(r.resultat.statut, 'trouvee')
  assert.equal(r.resultat.debite, true)
  assert.deepEqual(r.sessions, [{ domaine: 'exemple.fr', adresses: ['contact@exemple.fr'] }], 'une session, au clic')
  assert.equal(r.base.appels.enregistrees.length, 1)
  assert.equal(r.base.appels.enregistrees[0].statut, 'verified')
  assert.equal(r.base.appels.enregistrees[0].fournisseur, 'site-officiel:publiee_verifiee:site')
  assert.deepEqual([r.lignes.get(SIREN).nature, r.lignes.get(SIREN).controle_smtp_le], ['publiee_verifiee', new Date(INSTANT).toISOString()])
  assert.ok(!JSON.stringify(r.base.appels.journal).includes('@'))
})

test('gardée mais déclarée inexistante par le serveur de l’entreprise : « adresse_refusee », rien de débité', async () => {
  // Le cache, puis le site relu, puis les boîtes de fonction : tout est refusé.
  const r = await preparerPuisGarder({ avis: avisTous('invalide') })
  assert.equal(r.preparee.prete, true)
  assert.equal(r.erreur?.message, 'adresse_refusee')
  assert.equal(r.erreur.conclu, true)
  assert.deepEqual(publicError(r.erreur), { status: 400, code: 'adresse_refusee' })
  assert.deepEqual(r.base.appels.enregistrees, [], 'rien de débité')
  assert.deepEqual(r.base.appels.douteuses, [])
  assert.equal(r.base.appels.sansAdresse.length, 1, 'conclu : rangée à part')
  assert.equal(r.lignes.get(SIREN).statut, 'introuvable')
  assert.deepEqual(r.sessions[0], { domaine: 'exemple.fr', adresses: ['contact@exemple.fr'] })
  assert.ok(!JSON.stringify(r.base.appels.journal).includes('@'))
  assert.doesNotMatch(codePourJournal(r.erreur), /@/)

  // Refusée au cache, puis serveur muet pour les boîtes de fonction : rien de
  // conclu, l'entreprise n'est pas rangée, la raison suit. L'adresse refusée
  // n'est pas resoumise au vérificateur sur le site relu : une session de
  // moins.
  let session = 0
  const muet = await preparerPuisGarder({
    avis: (demande) => {
      session += 1
      return session <= 1 ? avisTous('invalide')(demande) : { ...avisTous('inconnu')(demande), joignable: false, catchAll: null }
    },
  })
  assert.equal(muet.erreur?.message, 'adresse_refusee')
  assert.deepEqual([muet.erreur.conclu, muet.erreur.raison], [false, 'serveur_muet'])
  assert.deepEqual(muet.base.appels.sansAdresse, [])
  assert.deepEqual(muet.base.appels.enregistrees, [])
  assert.equal(muet.sessions.length, 2, 'le cache refusé, puis les boîtes de fonction ; jamais l’adresse refusée une seconde fois')
  assert.ok(muet.sessions.slice(1).every((s) => !s.adresses.includes('contact@exemple.fr')))
  // L'adresse refusée a quitté le cache commun : la ligne garde le site en
  // suspens, ses adresses publiées notées refusées.
  const ligne = muet.lignes.get(SIREN)
  assert.deepEqual([ligne.statut, ligne.email, ligne.nature, ligne.site], ['en_suspens', null, null, 'https://www.exemple.fr'])
  assert.equal(ligne.controle_smtp_le, new Date(INSTANT).toISOString())
})

test('refusée puis serveur muet : aucune autre préparation ne la rend « prête », aucun clic ne la paie pendant une panne', async () => {
  let session = 0
  const r = await preparerPuisGarder({
    avis: (demande) => {
      session += 1
      return session <= 1 ? avisTous('invalide')(demande) : { ...avisTous('inconnu')(demande), joignable: false, catchAll: null }
    },
  })
  assert.equal(r.erreur?.message, 'adresse_refusee')

  // Une autre préparation, sur le même cache commun (il sert à tous les
  // comptes) : la reprise repart du site, saute ses adresses publiées
  // refusées, et ne rend pas de carte « prête ».
  const base = r.base
  const { cascade } = cascadeV2({ avis: () => ({ ...avisTous('inconnu')({ domaine: 'exemple.fr', adresses: [] }), joignable: false, catchAll: null }) })
  const autre = await chercherAdresse(ENTREPRISE_PREPAREE, {
    ...cascade, maintenant: new Date(INSTANT), base: base.cascade(MOI), preparation: true,
  })
  assert.equal(autre.prete, false, 'l’adresse refusée ne redevient pas une carte prête')
  assert.ok(!JSON.stringify(autre).includes('@'))

  // Un nouveau clic pendant une panne du vérificateur : l'adresse refusée
  // n'est pas payée « published ».
  const erreurs = console.error
  console.error = () => {}
  try {
    const { cascade: enPanne } = cascadeV2({ avis: () => { throw Object.assign(new Error('smtp_indisponible'), { retryable: true, status: 503 }) } })
    let reponse = null
    let echec = null
    try {
      reponse = await lancer(base, { cascade: { ...enPanne, maintenant: new Date(INSTANT) } })
    } catch (e) {
      echec = e
    }
    assert.ok(!reponse || reponse.statut !== 'trouvee', `rien de payé (${reponse?.statut || echec?.message})`)
    assert.deepEqual(base.appels.enregistrees, [], 'aucun débit pour une adresse déclarée inexistante')
  } finally {
    console.error = erreurs
  }
})

test('gardée, adresse publiée refusée mais boîte de fonction confirmée : c’est elle qui est payée', async () => {
  const r = await preparerPuisGarder({ avis: parSession((email) => (email.startsWith('rh@') ? 'valide' : 'invalide')) })
  assert.equal(r.erreur, null)
  assert.equal(r.resultat.statut, 'trouvee')
  assert.equal(r.base.appels.enregistrees.length, 1)
  assert.equal(r.base.appels.enregistrees[0].email, 'rh@exemple.fr')
  assert.equal(r.base.appels.enregistrees[0].fournisseur, 'smtp-spontao:valid:role')
})

test('gardée : un doute du vérificateur ou sa panne laisse l’adresse publiée, payée « published » (décision du 01/10)', async () => {
  const doute = await preparerPuisGarder({ avis: avisTous('inconnu') })
  assert.equal(doute.resultat.statut, 'trouvee')
  assert.equal(doute.base.appels.enregistrees[0].statut, 'published')
  assert.equal(doute.base.appels.enregistrees[0].fournisseur, 'site-officiel:publiee:site')

  const erreurs = console.error
  console.error = () => {}
  try {
    const panne = await preparerPuisGarder({ avis: () => { throw Object.assign(new Error('smtp_indisponible'), { retryable: true, status: 503 }) } })
    assert.equal(panne.resultat.statut, 'trouvee')
    assert.equal(panne.base.appels.enregistrees[0].statut, 'published')
  } finally {
    console.error = erreurs
  }

  // Occupé au-delà de son attente : rien de débité, la carte se relance.
  const occupee = await preparerPuisGarder({ avis: () => { throw occupe(60) } })
  assert.deepEqual(occupee.resultat, { statut: 'attente_smtp', retryAfterS: 60 })
  assert.deepEqual(occupee.base.appels.enregistrees, [])
})
