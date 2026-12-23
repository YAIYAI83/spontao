import assert from 'node:assert/strict'
import test from 'node:test'

import { baseSupabase, trouverEtEnregistrer } from '../functions/_shared/adresse-entreprise.mjs'
import { chercherAdresse, ligneVisible } from '../functions/_shared/cascade-adresses.mjs'

// Cache des adresses par compte (038, conditions de Parallel §2(b)(i)).
//
// Ce que ces tests tiennent, avec la vraie cascade et la vraie base
// (baseSupabase) sur une fausse table qui applique la clé de 038
// (siren, reserve_au_compte) :
//   - ce qu'un résultat de moteur payé par le compte A a fait trouver (site
//     tiré d'une piste, adresse, portail ou échec sur ce site, mémoire de
//     reprise, adresse de la recherche élargie) n'est jamais lu par le compte
//     B, qui refait sa propre recherche ;
//   - ce que nous concluons sans moteur reste commun : B le lit sans rien
//     relire ni payer ;
//   - un échec qui ne garde aucune sortie du moteur reste commun.

const A = '7d4c3a2e-1b6f-4e8a-9c0d-2f1e3a4b5c6d'
const B = '0f1e2d3c-4b5a-4968-8776-655443322110'
const SIREN = '999000003'
const maintenant = new Date('2026-10-09T10:00:00Z')
const ENTREPRISE = { nom: 'DUPONT ET FILS', ville: 'TOULON', codePostal: '83000', siren: SIREN, tranche: '11' }
const FICHE = { siren: SIREN, nom: 'DUPONT ET FILS', dirigeants: [], tranche: '11', naf: '10.71C' }

// ——— Une fausse table Supabase, avec la clé de 038 ———

function fauxSupabase() {
  const adresses = []
  const journal = []
  const lectures = []
  const ecritures = []
  let suivant = 1
  const memeCle = (a, b) => a.siren === b.siren && (a.reserve_au_compte ?? null) === (b.reserve_au_compte ?? null)

  function requete(table) {
    const filtres = []
    let mode = 'select'
    let charge = null
    let options = {}
    const q = {
      select(_colonnes, opts) { options = opts || {}; return q },
      eq(col, v) { filtres.push((l) => l[col] === v); return q },
      is(col, v) { filtres.push((l) => (l[col] ?? null) === v); return q },
      gte(col, v) { filtres.push((l) => String(l[col]) >= String(v)); return q },
      gt(col, v) { filtres.push((l) => Number(l[col]) > Number(v)); return q },
      like() { return q },
      limit() { return q },
      or(texte) {
        // Seules les deux formes que la base envoie : col.is.null, col.eq.valeur.
        const branches = String(texte).split(',').map((morceau) => {
          const [col, op, ...reste] = morceau.split('.')
          const valeur = reste.join('.')
          if (op === 'is' && valeur === 'null') return (l) => (l[col] ?? null) === null
          if (op === 'eq') return (l) => String(l[col]) === valeur
          throw new Error(`filtre_or_inattendu:${morceau}`)
        })
        filtres.push((l) => branches.some((f) => f(l)))
        return q
      },
      upsert(ligne, opts) { mode = 'upsert'; charge = ligne; options = opts || {}; return q },
      insert(ligne) { mode = 'insert'; charge = ligne; return q },
      then(resoudre, rejeter) {
        return Promise.resolve().then(executer).then(resoudre, rejeter)
      },
    }
    function executer() {
      if (table === 'recherches_adresses') {
        if (mode === 'insert') {
          journal.push(charge)
          return { error: null }
        }
        return options.head ? { count: 0, error: null } : { data: [], error: null }
      }
      assert.equal(table, 'adresses_entreprises')
      if (mode === 'upsert') {
        // L'upsert de PostgREST sur la contrainte unique de 038.
        assert.equal(options.onConflict, 'siren,reserve_au_compte')
        ecritures.push({ ...charge })
        const existante = adresses.find((l) => memeCle(l, charge))
        if (existante) Object.assign(existante, charge)
        else adresses.push({ id: suivant++, ...charge })
        return { error: null }
      }
      const lignes = adresses.filter((l) => filtres.every((f) => f(l))).map((l) => ({ ...l }))
      lectures.push(lignes)
      return { data: lignes, error: null }
    }
    return q
  }
  return {
    client: { from: (table) => requete(table), rpc: async () => ({ data: null, error: null }) },
    adresses,
    journal,
    lectures,
    ecritures,
  }
}

// ——— La cascade v2, ses étapes simulées ———

function siteProuve(surcharge = {}) {
  return {
    site: 'https://www.dupontetfils.fr',
    domaine: 'dupontetfils.fr',
    hebergeur: false,
    preuve: { type: 'siren', detail: {} },
    origineSite: 'raison_sociale',
    portail: null,
    email: 'contact@dupontetfils.fr',
    sourceUrl: 'https://www.dupontetfils.fr/contact',
    horsDomaine: false,
    webmail: false,
    nature: 'publiee',
    observees: [{ email: 'contact@dupontetfils.fr', horsDomaine: false, webmail: false, contexte: 'contact', source: 'texte', url: 'https://www.dupontetfils.fr/contact' }],
    mx: { joignable: true, fournisseur: 'autre' },
    dirigeants: [],
    cause: null,
    ...surcharge,
  }
}
const SANS_SITE = Object.freeze({
  site: null, domaine: null, hebergeur: false, preuve: null, origineSite: null, portail: null, email: null, sourceUrl: null,
  horsDomaine: false, webmail: false, nature: null, observees: [], mx: null, dirigeants: [], cause: 'site_non_prouve',
})

// Le premier passage (sans piste) rend `premier` ; un passage sur les pistes
// du moteur rend `avecPistes`.
function scenario({ premier = SANS_SITE, avecPistes = SANS_SITE, pistes = [{ url: 'https://www.dupontetfils.fr/' }], elargie = null, smtp = null } = {}) {
  const compteurs = { premier: 0, pistes: 0, moteur: 0, elargie: 0 }
  const deps = {
    maintenant,
    versionSite: 2,
    resolveur: { a: async () => ({}), mx: async () => ({}) },
    optionsV2: { fiche: FICHE },
    fetchImplementation: async () => { throw new Error('aucun réseau dans ces essais') },
    natureJuridique: async () => ({ natureJuridique: '5499', entrepreneurIndividuel: false }),
    siteV2: async (_entreprise, options) => {
      if (options.pistes) {
        compteurs.pistes += 1
        return avecPistes
      }
      compteurs.premier += 1
      return premier
    },
    rechercheWeb: async (_requete, { surConsommation }) => {
      compteurs.moteur += 1
      surConsommation({ fournisseur: 'parallel', appels: 1, essais: 1 })
      return pistes
    },
    ...(elargie
      ? {
          rechercheElargie: async () => {
            compteurs.elargie += 1
            return elargie
          },
        }
      : {}),
    ...(smtp ? { smtp } : {}),
  }
  return { deps, compteurs }
}

const ELARGIE_TROUVEE = Object.freeze({
  trouvee: { email: 'contact@dupontetfils.fr', provenance: 'annuaire_web', relation: 'meme', motif: 'valide_role', personName: null, roleLabel: null },
  conclu: true,
  raison: null,
  enAttente: null,
  appels: 1,
  fournisseur: 'parallel',
})

const occupe = (secondes) => Object.assign(new Error('smtp_indisponible'), { retryable: true, status: 429, retryAfterS: secondes })
function fauxSmtp(avis) {
  return {
    verifier: async (demande) => avis(demande),
    attendre: async () => {},
  }
}
const toutes = (conclusion) => ({ domaine, adresses }) => ({
  domaine, fournisseur: 'autre', catchAll: false, joignable: true, bloque: false,
  resultats: adresses.map((email) => ({ email, conclusion })),
})

const pour = (supabase, compte, deps, surcharge = {}) =>
  chercherAdresse(ENTREPRISE, { ...deps, base: baseSupabase(supabase.client).cascade(compte), ...surcharge })

const reserveesA = (supabase, compte) => supabase.adresses.filter((l) => l.reserve_au_compte === compte)
const communes = (supabase) => supabase.adresses.filter((l) => l.reserve_au_compte == null)
// Aucune lecture de B n'a jamais rendu une ligne réservée à un autre compte.
function jamaisLuPar(supabase, debut, compte) {
  for (const lignes of supabase.lectures.slice(debut)) {
    for (const ligne of lignes) assert.ok(ligne.reserve_au_compte == null || ligne.reserve_au_compte === compte, 'une ligne réservée à un autre compte a été lue')
  }
}

// ——— ligneVisible ———

test('ligneVisible : expirées ignorées, l’adresse trouvée d’abord, puis la ligne du compte, puis la plus récente', () => {
  const jour = (j) => new Date(maintenant.getTime() + j * 86_400_000).toISOString()
  assert.equal(ligneVisible(null, maintenant), null)
  assert.equal(ligneVisible([], maintenant), null)
  const seule = { statut: 'trouvee', email: 'a@x.fr', trouvee_le: jour(-1), expire_le: jour(10) }
  assert.equal(ligneVisible(seule, maintenant), seule, 'une base d’avant 038 rend une ligne seule')
  assert.equal(ligneVisible({ ...seule, expire_le: jour(-1) }, maintenant), null)
  assert.equal(ligneVisible({ statut: 'trouvee', email: 'a@x.fr' }, maintenant), null, 'sans expiration, ignorée comme avant')

  const commune = { statut: 'introuvable', email: null, trouvee_le: jour(-1), expire_le: jour(20), reserve_au_compte: null }
  const duCompte = { statut: 'en_suspens', email: null, site: 'https://s.fr', trouvee_le: jour(-5), expire_le: jour(1), reserve_au_compte: A }
  assert.equal(ligneVisible([commune, duCompte], maintenant), duCompte, 'la ligne du compte, plus complète, passe avant la commune')
  const trouveeCommune = { ...commune, statut: 'trouvee', email: 'rh@x.fr', trouvee_le: jour(-30) }
  assert.equal(ligneVisible([duCompte, trouveeCommune], maintenant), trouveeCommune, 'une adresse trouvée passe avant tout')
  const trouveeDuCompte = { ...duCompte, statut: 'trouvee', email: 'rh@x.fr' }
  assert.equal(ligneVisible([trouveeCommune, trouveeDuCompte], maintenant), trouveeDuCompte)
  const ancienne = { ...commune, trouvee_le: jour(-9) }
  assert.equal(ligneVisible([ancienne, commune], maintenant), commune, 'à portée égale, la plus récente')
  assert.equal(ligneVisible([{ ...duCompte, expire_le: jour(-1) }, commune], maintenant), commune, 'la ligne du compte expirée ne compte plus')
})

// ——— La vraie base, la vraie cascade, deux comptes ———

test('site tiré d’une piste du moteur : l’adresse ne sert que A ; B refait sa recherche à ses frais', async () => {
  const supabase = fauxSupabase()
  const sA = scenario({ avecPistes: siteProuve({ origineSite: 'recherche' }) })
  const trouveeA = await pour(supabase, A, sA.deps)
  assert.equal(trouveeA.email, 'contact@dupontetfils.fr')
  assert.equal(sA.compteurs.moteur, 1)
  assert.equal(supabase.adresses.length, 1)
  assert.equal(supabase.adresses[0].reserve_au_compte, A, 'réservée au compte qui a payé la piste')
  assert.deepEqual(communes(supabase), [], 'rien de commun')

  // A la relit sans rien repayer.
  const sA2 = scenario({ avecPistes: siteProuve() })
  assert.equal((await pour(supabase, A, sA2.deps)).etape, 'cache')
  assert.deepEqual(sA2.compteurs, { premier: 0, pistes: 0, moteur: 0, elargie: 0 })

  // B ne la voit pas : sa propre recherche, son propre moteur.
  const debut = supabase.lectures.length
  const sB = scenario({ avecPistes: siteProuve() })
  const trouveeB = await pour(supabase, B, sB.deps)
  assert.notEqual(trouveeB.etape, 'cache')
  assert.equal(sB.compteurs.moteur, 1, 'B paie sa propre requête')
  jamaisLuPar(supabase, debut, B)
  assert.equal(reserveesA(supabase, A).length, 1)
  assert.equal(reserveesA(supabase, B).length, 1)
  assert.deepEqual(communes(supabase), [])
})

test('site trouvé sans moteur : la ligne est commune, B la lit sans rien relire ni payer', async () => {
  const supabase = fauxSupabase()
  const sA = scenario({ premier: siteProuve() })
  assert.equal((await pour(supabase, A, sA.deps)).etape, 'site')
  assert.equal(sA.compteurs.moteur, 0)
  assert.equal(communes(supabase).length, 1)

  const sB = scenario({ premier: siteProuve() })
  const trouveeB = await pour(supabase, B, sB.deps)
  assert.equal(trouveeB.etape, 'cache')
  assert.equal(trouveeB.email, 'contact@dupontetfils.fr')
  assert.deepEqual(sB.compteurs, { premier: 0, pistes: 0, moteur: 0, elargie: 0 })
  assert.equal(supabase.adresses.length, 1)
})

test('recherche élargie : son adresse ne sert que A, même sur un site trouvé sans moteur', async () => {
  const supabase = fauxSupabase()
  // Site prouvé gratuitement, sans adresse ni courrier : seule l'élargie trouve.
  const sansAdresse = siteProuve({ email: null, sourceUrl: null, nature: null, observees: [], mx: { joignable: false } })
  const sA = scenario({ premier: sansAdresse, elargie: ELARGIE_TROUVEE })
  const trouveeA = await pour(supabase, A, sA.deps)
  assert.equal(trouveeA.nature, 'verifiee_web')
  assert.equal(sA.compteurs.elargie, 1)
  assert.equal(supabase.adresses.length, 1)
  assert.equal(supabase.adresses[0].reserve_au_compte, A)

  const debut = supabase.lectures.length
  const sB = scenario({ premier: sansAdresse, elargie: ELARGIE_TROUVEE })
  const trouveeB = await pour(supabase, B, sB.deps)
  assert.equal(trouveeB.nature, 'verifiee_web')
  assert.equal(sB.compteurs.elargie, 1, 'B paie sa propre recherche élargie')
  assert.equal(sB.compteurs.premier, 1, 'B relit le site, rien de commun ne le lui évitait')
  jamaisLuPar(supabase, debut, B)
})

test('échec qui ne garde aucune sortie du moteur : commun, B ne repaie pas la question', async () => {
  const supabase = fauxSupabase()
  // Le moteur répond, ses pistes ne prouvent rien : rien de lui n'est gardé.
  const sA = scenario()
  assert.equal(await pour(supabase, A, sA.deps), null)
  assert.equal(sA.compteurs.moteur, 1)
  assert.equal(supabase.adresses.length, 1)
  assert.equal(supabase.adresses[0].statut, 'introuvable')
  assert.equal(supabase.adresses[0].site, null)
  assert.equal(supabase.adresses[0].reserve_au_compte, null)

  const sB = scenario()
  assert.equal(await pour(supabase, B, sB.deps), null)
  assert.deepEqual(sB.compteurs, { premier: 0, pistes: 0, moteur: 0, elargie: 0 })
  assert.ok(supabase.journal.some((l) => l.etape === 'cache_negatif'))
})

test('échec, portail ou mémoire de reprise sur un site tiré du moteur : réservés à A', async (t) => {
  await t.test('échec sur ce site', async () => {
    const supabase = fauxSupabase()
    const sansRien = siteProuve({ email: null, sourceUrl: null, nature: null, observees: [], mx: { joignable: false } })
    assert.equal(await pour(supabase, A, scenario({ avecPistes: sansRien }).deps), null)
    assert.deepEqual(supabase.adresses.map((l) => [l.statut, l.reserve_au_compte, Boolean(l.site)]), [['introuvable', A, true]])
    const sB = scenario({ avecPistes: sansRien })
    await pour(supabase, B, sB.deps)
    assert.equal(sB.compteurs.moteur, 1, 'B n’hérite pas de l’échec conclu sur le site trouvé par A')
    assert.deepEqual(communes(supabase), [])
  })
  await t.test('portail sur ce site', async () => {
    const supabase = fauxSupabase()
    const portail = siteProuve({ email: null, sourceUrl: null, nature: null, observees: [], portail: 'https://emplois.dupontetfils.fr/' })
    assert.deepEqual(await pour(supabase, A, scenario({ avecPistes: portail }).deps), { portail: 'https://emplois.dupontetfils.fr/' })
    assert.deepEqual(supabase.adresses.map((l) => [l.statut, l.reserve_au_compte]), [['introuvable', A]])
    const sB = scenario({ avecPistes: portail })
    await pour(supabase, B, sB.deps)
    assert.equal(sB.compteurs.moteur, 1)
    assert.deepEqual(communes(supabase), [])
  })
  await t.test('mémoire de reprise sur ce site (vérificateur occupé)', async () => {
    const supabase = fauxSupabase()
    const smtp = fauxSmtp(() => { throw occupe(60) })
    await assert.rejects(pour(supabase, A, scenario({ avecPistes: siteProuve(), smtp }).deps), /verification_en_attente/)
    assert.deepEqual(supabase.adresses.map((l) => [l.statut, l.reserve_au_compte, l.etape]), [['en_suspens', A, 'recherche_web']])
    // A reprend de sa mémoire sans repayer le moteur.
    const sA2 = scenario({ avecPistes: siteProuve(), smtp: fauxSmtp(toutes('valide')) })
    assert.equal((await pour(supabase, A, sA2.deps)).nature, 'publiee_verifiee')
    assert.equal(sA2.compteurs.moteur, 0)
    assert.equal(sA2.compteurs.premier, 0)
    // B, lui, n'a aucune mémoire : il paie.
    const sB = scenario({ avecPistes: siteProuve(), smtp: fauxSmtp(toutes('valide')) })
    await pour(supabase, B, sB.deps)
    assert.equal(sB.compteurs.moteur, 1)
    assert.deepEqual(communes(supabase), [])
  })
})

test('adresse réservée refusée par le vérificateur : sa mémoire reste réservée, rien ne devient commun', async () => {
  const supabase = fauxSupabase()
  // Préparation : l'adresse publiée est mise au cache sans vérificateur.
  const prep = await pour(supabase, A, scenario({ avecPistes: siteProuve(), smtp: fauxSmtp(toutes('valide')) }).deps, { preparation: true })
  assert.equal(prep.prete, true)
  assert.deepEqual(supabase.adresses.map((l) => [l.statut, l.reserve_au_compte, l.controle_smtp_le]), [['trouvee', A, null]])
  // Au clic, le vérificateur la déclare inexistante, comme toute déduction.
  const sA = scenario({ avecPistes: siteProuve(), smtp: fauxSmtp(toutes('invalide')) })
  assert.equal(await pour(supabase, A, sA.deps), null)
  assert.ok(supabase.ecritures.length >= 2)
  for (const ecrite of supabase.ecritures) assert.equal(ecrite.reserve_au_compte, A, `écrite commune : ${ecrite.statut}`)
  assert.deepEqual(communes(supabase), [])
})

test('préparation : la carte « prête » de A ne l’est jamais pour B par son cache', async () => {
  const supabase = fauxSupabase()
  const sA = scenario({ avecPistes: siteProuve() })
  assert.equal((await pour(supabase, A, sA.deps, { preparation: true })).prete, true)
  assert.equal(supabase.adresses[0].reserve_au_compte, A)
  const debut = supabase.lectures.length
  const sB = scenario({ avecPistes: siteProuve() })
  const prepB = await pour(supabase, B, sB.deps, { preparation: true })
  assert.equal(prepB.prete, true)
  assert.equal(sB.compteurs.moteur, 1, 'trouvée par sa propre recherche, pas lue chez A')
  jamaisLuPar(supabase, debut, B)

  // Sans moteur, la carte préparée par A est prête pour B depuis le cache commun.
  const commun = fauxSupabase()
  await pour(commun, A, scenario({ premier: siteProuve() }).deps, { preparation: true })
  const sB2 = scenario({ premier: siteProuve() })
  assert.equal((await pour(commun, B, sB2.deps, { preparation: true })).prete, true)
  assert.deepEqual(sB2.compteurs, { premier: 0, pistes: 0, moteur: 0, elargie: 0 })
})

// ——— La base elle-même ———

test('baseSupabase : la portée vient de la base, jamais de la ligne ; sans compte lisible, rien de réservé', async () => {
  const supabase = fauxSupabase()
  const ligne = { siren: SIREN, statut: 'introuvable', email: null, etape: 'site', trouvee_le: maintenant.toISOString(), expire_le: '2026-11-09T10:00:00Z' }
  // Une ligne qui prétendrait être à B est écrite au compte de la base.
  await baseSupabase(supabase.client).cascade(A).ecrireCache({ ...ligne, reserve_au_compte: B }, { reservee: true })
  await baseSupabase(supabase.client).cascade(A).ecrireCache({ ...ligne, reserve_au_compte: B })
  assert.deepEqual(supabase.adresses.map((l) => l.reserve_au_compte).sort(), [A, null].sort())
  // Réécrire la ligne commune la met à jour, sans doublon ; un identifiant lu
  // (colonne générée de 038) n'est jamais renvoyé.
  await baseSupabase(supabase.client).cascade(B).ecrireCache({ ...ligne, etape: 'deduction_smtp', id: 999 })
  assert.equal('id' in supabase.ecritures.at(-1), false)
  assert.equal(communes(supabase).length, 1)
  assert.equal(communes(supabase)[0].etape, 'deduction_smtp')

  await assert.rejects(baseSupabase(supabase.client).cascade('pas-un-uuid').ecrireCache(ligne, { reservee: true }), /cache_reserve_sans_compte/)
  await assert.rejects(baseSupabase(supabase.client).cascade(null).ecrireCache(ligne, { reservee: true }), /cache_reserve_sans_compte/)
  // Un identifiant illisible ne lit que la part commune, et n'entre jamais dans un filtre.
  const lues = await baseSupabase(supabase.client).cascade(`${A},reserve_au_compte.not.is.null`).lireCache(SIREN)
  assert.deepEqual(lues.map((l) => l.reserve_au_compte), [null])
  assert.deepEqual((await baseSupabase(supabase.client).cascade(B).lireCache(SIREN)).map((l) => l.reserve_au_compte), [null])
  assert.deepEqual((await baseSupabase(supabase.client).cascade(A).lireCache(SIREN)).map((l) => l.reserve_au_compte).sort(), [A, null].sort())
})

test('clic « Trouver le contact » : la portée voulue par la cascade arrive jusqu’à la base', async () => {
  const LIEN = '019be5b0-69e9-7fa4-ae0a-b38ef172f1f7'
  const recues = []
  const base = {
    lireLien: async () => ({
      id: LIEN,
      decision: 'kept',
      companies: { name: 'DUPONT ET FILS', city: 'Toulon', siren: SIREN, postal_code: '83000', address_line: null },
      contacts: [],
      searches: { user_id: A, candidate_profiles: { target_roles: [], job_families: [] } },
    }),
    adresseDejaPayee: async () => null,
    droitDeRecherche: async () => {},
    cascade: (compte) => {
      assert.equal(compte, A, 'le cache est lu et écrit au nom du compte qui cherche')
      return {
        lireCache: async () => [],
        ecrireCache: async (ligne, options) => { recues.push(options) },
        journaliser: async () => {},
      }
    },
    ecrirePortail: async () => {},
    marquerSansAdresse: async () => {},
    enregistrerAdresseTrouvee: async () => {},
    garderAdresseDouteuse: async () => {},
  }
  await trouverEtEnregistrer({ searchCompanyId: LIEN, userId: A }, {
    base,
    maintenant: () => maintenant.getTime(),
    chercher: async (_entreprise, deps) => {
      await deps.base.ecrireCache({ siren: SIREN, statut: 'introuvable', email: null }, { reservee: true })
      return null
    },
  })
  assert.deepEqual(recues, [{ reservee: true }])
})
