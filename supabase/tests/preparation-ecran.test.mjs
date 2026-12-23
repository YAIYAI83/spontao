// L'écran de préparation des adresses (036), sans navigateur : ce que dit le
// panneau d'attente, ce que montre la pile, et dans quel ordre. La page
// (site/src/pages/app/recherche.astro) ne fait qu'appliquer ces fonctions.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  actionClavier,
  ADRESSE_REFUSEE,
  annonceDeLaPile,
  repriseAnnoncee,
  texteReprise,
  RELANCER,
  SANS_NOUVELLE_MS,
  TEXTE_ATTENTE,
  avancement,
  badgeAdresse,
  categorieExaminee,
  compteursDePreparation,
  etatDuPanneau,
  finDePreparation,
  messageGarde,
  messageRefusPreparation,
  modeDuTri,
  ordonnerPile,
  sansNouvelleDepuis,
  signaturePreparation,
  tableAbsente,
  textesDuPanneau,
  texteSansNouvelle,
  texteZone,
  traitDuPanneau,
} from '../../site/src/lib/preparation-ecran.js'

const NATURES = ['publiee', 'publiee_webmail', 'publiee_groupe', 'publiee_verifiee', 'verifiee_smtp', 'verifiee_web', 'verifiee_groupe']

const preparation = (champs = {}) => ({
  id: 'p1',
  statut: 'en_cours',
  objectif: 15,
  plafond_entreprises: 100,
  examinees: 0,
  pretes: 0,
  sans_adresse: 0,
  portails: 0,
  rayon_km: null,
  elargissements: 0,
  zone_epuisee: false,
  motif_fin: null,
  ...champs,
})

test('le badge suit la provenance réelle : « vérifiée » seulement après le serveur de messagerie', () => {
  assert.equal(badgeAdresse('publiee'), 'Adresse trouvée sur son site')
  assert.equal(badgeAdresse('publiee_groupe'), 'Adresse trouvée sur le site de son groupe')
  assert.equal(badgeAdresse('publiee_webmail'), 'Boîte de messagerie grand public publiée sur son site')
  assert.equal(badgeAdresse('publiee_verifiee'), 'Adresse vérifiée auprès de son serveur de messagerie')
  assert.equal(badgeAdresse('verifiee_smtp'), 'Adresse vérifiée auprès de son serveur de messagerie')
  // La recherche élargie : relevée sur le web, ou boîte de son groupe — celle-ci
  // n'est pas confirmée par le serveur de l'entreprise, mais par celui du groupe.
  assert.equal(badgeAdresse('verifiee_web'), 'Adresse relevée sur le web, vérifiée auprès de son serveur de messagerie')
  assert.equal(badgeAdresse('verifiee_groupe'), 'Adresse de son groupe, vérifiée auprès du serveur du groupe')
  assert.doesNotMatch(badgeAdresse('verifiee_groupe'), /son serveur/)
  for (const nature of ['publiee', 'publiee_webmail', 'publiee_groupe']) {
    assert.doesNotMatch(badgeAdresse(nature), /vérifi/i, `${nature} ne doit jamais se dire vérifiée`)
  }
  // Une provenance inconnue (ou héritée de l'objet) ne s'invente pas un libellé.
  for (const inconnue of [null, undefined, '', 'valid', 'toString', '__proto__', 42]) {
    assert.equal(badgeAdresse(inconnue), '')
  }
})

test('chaque provenance admise par la contrainte de 036 a son badge', () => {
  const migration = readFileSync(
    new URL('../migrations/202610020036_preparation_adresses.sql', import.meta.url),
    'utf8',
  )
  const contrainte = migration.match(/nature in \(([^)]*)\)/)
  assert.ok(contrainte, 'contrainte de nature introuvable dans 036')
  const admises = [...contrainte[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1])
  assert.deepEqual([...admises].sort(), [...NATURES].sort())
  for (const nature of admises) assert.notEqual(badgeAdresse(nature), '', nature)
})

test('les examinées sans adresse se rangent en deux groupes, les autres statuts ne se montrent pas', () => {
  assert.equal(categorieExaminee('portail'), 'portail')
  assert.equal(categorieExaminee('sans_adresse'), 'sans_adresse')
  assert.equal(categorieExaminee('erreur'), 'sans_adresse')
  for (const statut of ['prete', 'en_attente', 'en_cours', 'a_reprendre', undefined, null, '']) {
    assert.equal(categorieExaminee(statut), null, String(statut))
  }
})

test('la pile garde l’ordre des cartes déjà montrées et ajoute les nouvelles derrière', () => {
  const lignes = [
    { id: 'c', rank: 3 },
    { id: 'a', rank: 1 },
  ]
  assert.deepEqual(ordonnerPile([], lignes), ['a', 'c'])
  // Une carte de meilleur rang qui arrive ensuite ne passe pas devant.
  const apres = ordonnerPile(['a', 'c'], [...lignes, { id: 'b', rank: 2 }, { id: 'd', rank: 4 }])
  assert.deepEqual(apres, ['a', 'c', 'b', 'd'])
  // Une carte tranchée (absente des lignes) sort ; les autres ne bougent pas.
  assert.deepEqual(ordonnerPile(apres, [{ id: 'c', rank: 3 }, { id: 'b', rank: 2 }, { id: 'd', rank: 4 }]), ['c', 'b', 'd'])
  // Un identifiant répété dans l'ordre précédent ne double pas la carte.
  assert.deepEqual(ordonnerPile(['a', 'a'], [{ id: 'a', rank: 1 }]), ['a'])
})

test('mode du tri : l’ancien tri pour une base ou une recherche sans préparation, jamais sur un doute', () => {
  assert.equal(modeDuTri({ schema: false }), 'ancien')
  assert.equal(modeDuTri({ schema: false, preparation: preparation() }), 'ancien')
  assert.equal(modeDuTri({ schema: true, preparation: null }), 'ancien')
  assert.equal(modeDuTri({ schema: true, preparation: preparation() }), 'preparation')
  // Lecture jamais aboutie, ou préparation attendue d'un instant à l'autre :
  // aucune carte plutôt qu'une entreprise dont l'adresse n'est pas prête.
  assert.equal(modeDuTri({ schema: true, lectureEnSuspens: true }), 'preparation')
  assert.equal(modeDuTri({ schema: true, demarrageAttendu: true }), 'preparation')
})

test('état du panneau', () => {
  const base = { schema: true, rechercheTerminee: true }
  assert.equal(etatDuPanneau({ ...base, schema: false, preparation: preparation() }), 'cache')
  assert.equal(etatDuPanneau({ schema: true, rechercheTerminee: false }), 'cache')
  assert.equal(etatDuPanneau({ schema: true, lancement: true }), 'lancement')
  assert.equal(etatDuPanneau({ schema: true, rechercheEnCours: true }), 'lancement')
  assert.equal(etatDuPanneau({ ...base, preparation: null }), 'absente')
  assert.equal(etatDuPanneau({ ...base, preparation: null, lectureEnSuspens: true }), 'illisible')
  assert.equal(etatDuPanneau({ ...base, preparation: null, demarrageAttendu: true }), 'attente')
  assert.equal(etatDuPanneau({ ...base, preparation: preparation(), pileVide: true }), 'attente')
  assert.equal(etatDuPanneau({ ...base, preparation: preparation(), pileVide: false }), 'suite')
  assert.equal(etatDuPanneau({ ...base, preparation: preparation({ statut: 'terminee' }) }), 'fini')
})

test('le trait de marqueur ne bouge que pendant un travail réel', () => {
  for (const etat of ['lancement', 'attente', 'suite']) assert.equal(traitDuPanneau(etat), 'anime')
  assert.equal(traitDuPanneau('fini'), 'pose')
  for (const etat of ['absente', 'illisible', 'cache']) assert.equal(traitDuPanneau(etat), 'aucun')
  // Sans nouvelle depuis cinq minutes : figé, trait plein. La recherche
  // d'entreprises (lancement) tourne dans l'appel de la page, elle avance.
  assert.equal(traitDuPanneau('attente', { sansNouvelle: true }), 'pose')
  assert.equal(traitDuPanneau('suite', { sansNouvelle: true }), 'pose')
  assert.equal(traitDuPanneau('lancement', { sansNouvelle: true }), 'anime')
  assert.equal(traitDuPanneau('absente', { sansNouvelle: true }), 'aucun')
})

test('sans nouvelle : cinq minutes vues par la page, une borne basse, jamais une préparation finie', () => {
  assert.equal(SANS_NOUVELLE_MS, 5 * 60 * 1000)
  const t0 = 1_000_000
  const enCours = preparation()
  assert.equal(sansNouvelleDepuis(enCours, t0, t0 + SANS_NOUVELLE_MS - 1), 0)
  assert.equal(sansNouvelleDepuis(enCours, t0, t0 + SANS_NOUVELLE_MS), 5)
  assert.equal(sansNouvelleDepuis(enCours, t0, t0 + 61 * 60_000), 61)
  // Une préparation terminée ou absente n'attend rien ; une page qui n'a encore
  // rien lu ne prétend pas savoir depuis quand.
  assert.equal(sansNouvelleDepuis(preparation({ statut: 'terminee' }), t0, t0 + 3_600_000), 0)
  assert.equal(sansNouvelleDepuis(null, t0, t0 + 3_600_000), 0)
  assert.equal(sansNouvelleDepuis(enCours, Number.NaN, t0 + 3_600_000), 0)
  assert.equal(texteSansNouvelle(0), '')
  assert.match(texteSansNouvelle(7), /^Rien de neuf depuis 7 min : .*rien n’est décompté\.$/)
})

test('la signature change avec tout ce qui prouve une avancée, pas avec une relecture identique', () => {
  const base = preparation({ examinees: 4, pretes: 2 })
  assert.equal(signaturePreparation(base, 100), signaturePreparation({ ...base }, 100))
  assert.equal(signaturePreparation(null), '')
  const variantes = [
    { examinees: 5 },
    { pretes: 3 },
    { sans_adresse: 1 },
    { portails: 1 },
    { statut: 'terminee' },
    { objectif: 30 },
    { rayon_km: 25 },
    { elargissements: 1 },
  ]
  for (const champs of variantes) {
    assert.notEqual(signaturePreparation({ ...base, ...champs }, 100), signaturePreparation(base, 100), JSON.stringify(champs))
  }
  // Un élargissement qui inscrit des entreprises est une nouvelle.
  assert.notEqual(signaturePreparation(base, 106), signaturePreparation(base, 100))
})

test('l’attente dit qu’on peut fermer la page, mais pas pendant la recherche d’entreprises', () => {
  assert.equal(TEXTE_ATTENTE, 'Ceci peut prendre quelques minutes. Tu peux fermer cette page : la préparation continue.')
  const attente = textesDuPanneau('attente', { preparation: preparation() })
  assert.equal(attente.titre, 'On prépare tes entreprises…')
  assert.equal(attente.texte, TEXTE_ATTENTE)
  assert.equal(attente.relance, null)
  assert.equal(textesDuPanneau('attente', { dejaTrie: true }).titre, 'On prépare d’autres entreprises…')
  assert.match(textesDuPanneau('suite').texte, /Tu peux fermer cette page/)
  const lancement = textesDuPanneau('lancement')
  assert.doesNotMatch(lancement.texte, /fermer/)
  assert.match(lancement.texte, /garde cette page ouverte/)
  assert.equal(textesDuPanneau('absente', { pileVide: false }).relance, 'Préparer les adresses')
  // Recherche sans préparation déjà toute triée : on ne propose plus de trier.
  const touteTriee = textesDuPanneau('absente', { pileVide: true })
  assert.equal(touteTriee.relance, RELANCER)
  assert.doesNotMatch(touteTriee.texte, /trier ces entreprises/)
  assert.deepEqual(textesDuPanneau('cache'), { titre: '', texte: '', relance: null })
})

test('les titres qui portent le trait de marqueur restent courts', () => {
  const titres = [
    textesDuPanneau('lancement').titre,
    textesDuPanneau('attente').titre,
    textesDuPanneau('attente', { dejaTrie: true }).titre,
    textesDuPanneau('suite').titre,
    textesDuPanneau('fini', { pileVide: false }).titre,
    ...['objectif_atteint', 'plafond_atteint', 'zone_epuisee'].flatMap((motif) => [0, 3].map((pretes) =>
      textesDuPanneau('fini', { preparation: preparation({ statut: 'terminee', motif_fin: motif, pretes }) }).titre)),
  ]
  for (const titre of titres) assert.ok(titre.length <= 32, `${titre} (${titre.length})`)
})

test('fin de préparation : la relance n’est proposée que si elle peut servir', () => {
  const objectif = finDePreparation(preparation({ statut: 'terminee', motif_fin: 'objectif_atteint', pretes: 15 }))
  assert.equal(objectif.relance, RELANCER)
  assert.equal(RELANCER, 'Préparer d’autres entreprises')
  // Plafond atteint, reprises finies : relancer_preparation refuserait
  // (preparation_epuisee) ; on montre la sortie réelle, un nouveau dossier.
  const plafond = finDePreparation(preparation({ statut: 'terminee', motif_fin: 'plafond_atteint', pretes: 4 }))
  assert.equal(plafond.relance, null)
  assert.match(plafond.texte, /100 entreprises examinées/)
  assert.match(plafond.texte, /nouveau dossier/)
  // Zone épuisée : relancer_preparation refuserait à coup sûr.
  const zone = finDePreparation(preparation({ statut: 'terminee', motif_fin: 'zone_epuisee', rayon_km: 50, pretes: 2, zone_epuisee: true }))
  assert.equal(zone.relance, null)
  assert.match(zone.texte, /jusqu’à 50 km/)
  // Aucune adresse prête : on ne prétend pas que des cartes ont été triées.
  assert.equal(finDePreparation(preparation({ statut: 'terminee', motif_fin: 'plafond_atteint', pretes: 0 })).titre, 'Aucune adresse trouvée.')
  // Les deux refus certains suivent la règle de relancer_preparation (036) :
  // si elle change, ces boutons sont à revoir.
  const migration = readFileSync(new URL('../migrations/202610020036_preparation_adresses.sql', import.meta.url), 'utf8')
  assert.match(migration, /if n_restants = 0 and \(p\.zone_epuisee or n_total >= plafond\) then\s+raise exception 'preparation_epuisee'/)
  // Pile pas encore vide : rien à relancer.
  assert.equal(textesDuPanneau('fini', { preparation: preparation({ statut: 'terminee' }), pileVide: false }).relance, null)
})

test('compteurs honnêtes, au singulier comme au pluriel', () => {
  assert.deepEqual(compteursDePreparation(preparation({ examinees: 42, pretes: 18 })), ['42 entreprises examinées', '18 adresses prêtes'])
  assert.deepEqual(compteursDePreparation(preparation({ examinees: 1, pretes: 1 })), ['1 entreprise examinée', '1 adresse prête'])
  assert.deepEqual(compteursDePreparation(preparation()), ['0 entreprise examinée', '0 adresse prête'])
  assert.deepEqual(compteursDePreparation(null), ['0 entreprise examinée', '0 adresse prête'])
})

test('l’avancée est une proportion réelle, bornée', () => {
  assert.equal(avancement(preparation({ pretes: 0 })), 0)
  assert.equal(avancement(preparation({ pretes: 6 })), 0.4)
  // La relance relève l'objectif : jamais au-delà de la barre.
  assert.equal(avancement(preparation({ pretes: 20, objectif: 15 })), 1)
  assert.equal(avancement(preparation({ objectif: 0 })), 0)
  assert.equal(avancement(null), 0)
})

test('l’élargissement de la zone se dit quand rayon_km est posé', () => {
  assert.equal(texteZone(preparation()), '')
  assert.equal(texteZone(preparation({ rayon_km: 25, elargissements: 1 })), 'Zone élargie à 25 km pour trouver plus d’adresses.')
  assert.equal(texteZone(preparation({ rayon_km: 50, elargissements: 2 })), 'Zone élargie à 50 km pour trouver plus d’adresses.')
  assert.equal(texteZone(null), '')
})

test('refus de préparation dits en français, code inconnu laissé à la page', () => {
  assert.match(messageRefusPreparation('trop_de_preparations'), /trois préparations ces dernières 24 heures/)
  assert.match(messageRefusPreparation('preparation_epuisee', preparation({ zone_epuisee: true })), /Plus aucune entreprise nouvelle/)
  assert.match(messageRefusPreparation('preparation_epuisee', preparation()), /limite d’entreprises examinées/)
  assert.match(messageRefusPreparation('preparation_indisponible'), /n’a pas pu démarrer/)
  assert.equal(messageRefusPreparation('autre_chose'), '')
})

test('après « Garder » : refus du serveur, formule épuisée, portail, succès — jamais l’adresse', () => {
  const autre = (echec) => `[${echec.code}]`
  assert.equal(ADRESSE_REFUSEE, 'Le serveur de l’entreprise refuse cette adresse : rien n’est décompté.')
  assert.equal(messageGarde('Acme', { echec: { code: 'adresse_refusee' } }, autre), `Acme est gardée. ${ADRESSE_REFUSEE}`)
  assert.match(messageGarde('Acme', { echec: { code: 'insufficient_or_expired_credits' } }, autre), /plus d’adresse disponible/)
  assert.equal(messageGarde('Acme', { echec: { code: 'verification_en_attente' } }, autre), 'Acme est gardée. [verification_en_attente]')
  assert.match(messageGarde('Acme', { donnees: { status: 'portail', portail: 'https://exemple.test/carrieres' } }), /site carrières/)
  const paye = messageGarde('Acme', { donnees: { status: 'published', email: 'contact@exemple.test', debite: true } })
  assert.match(paye, /^Adresse obtenue pour Acme : /)
  assert.match(paye, /Elle compte dans ta formule/)
  assert.doesNotMatch(paye, /@|exemple\.test/)
  assert.doesNotMatch(messageGarde('Acme', { donnees: { status: 'verified', email: 'rh@exemple.test' } }), /@|compte dans ta formule/)
})

test('seule une table inconnue de PostgREST fait retomber sur l’ancien tri', () => {
  assert.equal(tableAbsente({ code: 'PGRST205', message: 'Could not find the table' }), true)
  assert.equal(tableAbsente({ code: '42P01' }), true)
  assert.equal(tableAbsente({ message: "Could not find the table 'public.preparations_adresses' in the schema cache" }), true)
  assert.equal(tableAbsente({ code: 'PGRST301', message: 'JWT expired' }), false)
  assert.equal(tableAbsente({ message: 'Failed to fetch' }), false)
  assert.equal(tableAbsente(null), false)
})

test('la page suit la préparation sans jamais lire d’adresse dans ses tables', () => {
  const page = readFileSync(new URL('../../site/src/pages/app/recherche.astro', import.meta.url), 'utf8')
  assert.match(page, /from '\.\.\/\.\.\/lib\/preparation-ecran\.js'/)
  // Les colonnes lues sur les deux tables de 036 : compteurs et provenance.
  const lectures = [...page.matchAll(/\.from\('(preparations_adresses|preparation_elements)'\)\s*\.select\(([^)]*)\)/g)]
  assert.equal(lectures.length, 2)
  for (const [, , colonnes] of lectures) assert.doesNotMatch(colonnes, /email|adresse_courriel|domaine/)
  // Suivi toutes les 4 s, suspendu quand l'onglet est caché.
  assert.match(page, /const SONDAGE_MS = 4000/)
  assert.match(page, /document\.visibilityState !== 'visible' \|\| !doitSuivre\(\)/)
  // Le trait se fige sans nouvelle ; les compteurs relus toutes les 4 s ne
  // sont pas une région vivante (ils couperaient la parole pendant le tri).
  assert.match(page, /traitDuPanneau\(etatPanneau, \{ sansNouvelle: minutesSansNouvelle > 0 \}\)/)
  assert.doesNotMatch(page, /id="prepa-compteurs"[^>]*aria-live/)
  // La relance passe par la seule fonction ouverte au navigateur.
  assert.match(page, /client\.rpc\('relancer_preparation', \{ _search_id: rechercheId \}\)/)
  // « Garder » : la décision d'abord, puis discover-contact.
  const garder = page.indexOf('async function garder(')
  const decision = page.indexOf("client.rpc('decide_company'", garder)
  const adresse = page.indexOf('obtenirAdresse(ligne.id', garder)
  assert.ok(garder > 0 && decision > garder && adresse > decision)
})

// ——— Défauts relevés en revue (08/10) ———

test('plus aucune adresse à payer : la préparation ne démarre pas, et l’écran dit pourquoi', () => {
  assert.match(messageRefusPreparation('insufficient_or_expired_credits'), /plus d’adresse disponible/)
  assert.match(messageRefusPreparation('insufficient_or_expired_credits'), /rien n’est décompté/)
})

test('le clavier : « Garder » ne part jamais d’une touche frappée ailleurs, ni avec une touche de modification', () => {
  const dansLaPile = { focusDansLaPile: true }
  // Ancien tri : garder ne coûte rien, la flèche droite garde.
  assert.equal(actionClavier({ cle: 'ArrowRight', ...dansLaPile, mode: 'ancien' }), 'garder')
  assert.equal(actionClavier({ cle: 'ArrowLeft', ...dansLaPile, mode: 'ancien' }), 'ecarter')
  // Préparation : garder paie l'adresse ; la flèche amène au bouton, la
  // personne le valide elle-même. Écarter reste à la flèche gauche.
  assert.equal(actionClavier({ cle: 'ArrowRight', ...dansLaPile, mode: 'preparation' }), 'vers_garder')
  assert.equal(actionClavier({ cle: 'ArrowLeft', ...dansLaPile, mode: 'preparation' }), 'ecarter')
  assert.equal(actionClavier({ cle: 'ArrowRight', focusSurLaPage: true, mode: 'preparation' }), 'vers_garder')
  // Focus ailleurs (« Préparer le message », un lot, un résumé replié) : rien.
  for (const mode of ['ancien', 'preparation']) {
    assert.equal(actionClavier({ cle: 'ArrowRight', mode }), null)
    assert.equal(actionClavier({ cle: 'ArrowLeft', mode }), null)
  }
  // Alt + flèche, c'est « Précédent » / « Suivant » du navigateur.
  for (const modif of ['alt', 'ctrl', 'meta', 'shift']) {
    assert.equal(actionClavier({ cle: 'ArrowRight', ...dansLaPile, mode: 'ancien', [modif]: true }), null, modif)
    assert.equal(actionClavier({ cle: 'ArrowLeft', ...dansLaPile, mode: 'preparation', [modif]: true }), null, modif)
  }
  assert.equal(actionClavier({ cle: 'Enter', ...dansLaPile }), null)
})

test('une pile vide qui se remplit s’annonce, la première fois comme les suivantes', () => {
  assert.match(annonceDeLaPile({ mode: 'preparation', avant: 0, apres: 4 }), /^Les premières cartes sont prêtes \(4 cartes prêtes\)/)
  // Après un tri complet : trois cartes déjà triées (adresses prêtes cumulées
  // = 3), quatre nouvelles arrivent. Elles s'annoncent aussi.
  assert.equal(annonceDeLaPile({ mode: 'preparation', avant: 0, apres: 4, dejaAnnonce: true }), '4 cartes prêtes de plus : tu peux reprendre le tri.')
  assert.equal(annonceDeLaPile({ mode: 'preparation', avant: 0, apres: 1, dejaAnnonce: true }), '1 carte prête de plus : tu peux reprendre le tri.')
  // Des cartes qui s'ajoutent derrière celle qu'on lit, ou l'ancien tri : rien.
  assert.equal(annonceDeLaPile({ mode: 'preparation', avant: 2, apres: 5 }), '')
  assert.equal(annonceDeLaPile({ mode: 'preparation', avant: 0, apres: 0 }), '')
  assert.equal(annonceDeLaPile({ mode: 'ancien', avant: 0, apres: 5 }), '')
})

test('une limite du jour atteinte : l’heure de reprise est dite, sinon rien', () => {
  const t = Date.parse('2026-10-08T10:00:00Z')
  const dans = (s) => new Date(t + s * 1000).toISOString()
  const quota = [
    { statut: 'prete', motif: null, prochain_essai_le: dans(0) },
    { statut: 'a_reprendre', motif: 'quota_preparation', prochain_essai_le: dans(5400) },
    { statut: 'a_reprendre', motif: 'budget_du_jour_atteint', prochain_essai_le: dans(3600) },
    { statut: 'a_reprendre', motif: 'serveur_muet', prochain_essai_le: dans(600) },
  ]
  assert.equal(repriseAnnoncee(quota, t), t + 3600_000)
  // Une entreprise encore à examiner : la préparation avance, rien à annoncer.
  assert.equal(repriseAnnoncee([...quota, { statut: 'en_attente', motif: null, prochain_essai_le: dans(0) }], t), null)
  // Seulement des attentes courtes (vérificateur occupé) : rien non plus.
  assert.equal(repriseAnnoncee([{ statut: 'a_reprendre', motif: 'verification_en_attente', prochain_essai_le: dans(60) }], t), null)
  assert.equal(repriseAnnoncee([], t), null)
  const texte = texteReprise(t + 3600_000, () => '13 h')
  assert.match(texte, /reprend vers 13 h/)
  assert.match(texte, /rien n’est décompté/)
  assert.equal(texteReprise(null, () => '13 h'), '')
  // Le texte sans nouvelle dit la capacité réelle, sans promettre de durée.
  assert.match(texteSansNouvelle(7), /une par minute au plus pour les préparations/)
})
