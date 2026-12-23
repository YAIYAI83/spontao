// La file d'envoi de l'écran de recherche (« Tes derniers lots »), sans
// navigateur : ce que dit chaque lot, quand il part, quand la relance est
// offerte, ce que disent les refus de relancer_lot (037) et quand la liste se
// relit. La page (site/src/pages/app/recherche.astro) ne fait qu'appliquer
// ces fonctions aux lignes de mes_lots_recents.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  SUIVI_LOTS_MS,
  delaiSuiviLots,
  fonctionAbsente,
  heure,
  lotsDepuisAncienneLecture,
  messageApresRelance,
  messageApresValidation,
  messageDejaEcrit,
  messageRelance,
  moment,
  RELANCE_INERTE_MS,
  relanceInerte,
  signatureEnvois,
  texteConfirmationRelance,
  texteCreneau,
  texteDuLot,
} from '../../site/src/lib/lots-ecran.js'

// Les heures des tests sont lues à Paris, comme le serveur raisonne ; la page,
// elle, laisse le navigateur choisir son fuseau.
const PARIS = 'Europe/Paris'
// Le 2 octobre 2026 à 14 h 29, heure de Paris (UTC+2).
const MAINTENANT = Date.parse('2026-10-02T12:29:00Z')
const options = { maintenant: MAINTENANT, fuseau: PARIS }

const lot = (champs = {}) => ({
  id: 'b1',
  statut: 'sending',
  origine: 'manuel',
  cree_le: '2026-10-02T12:28:00Z',
  approuve_le: '2026-10-02T12:28:00Z',
  interrompu_le: null,
  depart_prevu: null,
  prochain_envoi: null,
  dernier_prevu: null,
  dernier_envoi: null,
  total: 5,
  envoyes: 0,
  en_attente: 5,
  en_cours: 0,
  echecs: 0,
  annules: 0,
  a_relancer: 0,
  relance_de: null,
  relance_par: null,
  ...champs,
})

const migration037 = readFileSync(
  new URL('../migrations/202610020037_relance_lots.sql', import.meta.url),
  'utf8',
)
const page = readFileSync(new URL('../../site/src/pages/app/recherche.astro', import.meta.url), 'utf8')

test('les heures parlent français : « 14 h 32 », « 18 h », « 9 h 05 »', () => {
  assert.equal(heure('2026-10-02T12:32:00Z', PARIS), '14 h 32')
  assert.equal(heure('2026-10-02T16:00:00Z', PARIS), '18 h')
  assert.equal(heure('2026-10-02T07:05:00Z', PARIS), '9 h 05')
  assert.equal(heure(null, PARIS), '')
  assert.equal(heure('pas une date', PARIS), '')
})

test('un moment se dit relativement au jour : rien le jour même, hier, ou la date', () => {
  assert.equal(moment('2026-10-02T12:35:00Z', MAINTENANT, PARIS), 'à 14 h 35')
  assert.equal(moment('2026-10-01T12:35:00Z', MAINTENANT, PARIS), 'hier à 14 h 35')
  assert.equal(moment('2026-10-03T12:35:00Z', MAINTENANT, PARIS), 'demain à 14 h 35')
  assert.equal(moment('2026-09-28T12:40:00Z', MAINTENANT, PARIS), 'le 28 septembre à 14 h 40')
  assert.equal(moment('2026-09-01T12:40:00Z', MAINTENANT, PARIS), 'le 1er septembre à 14 h 40')
  assert.equal(moment('2025-12-24T12:40:00Z', MAINTENANT, PARIS), 'le 24 décembre 2025 à 13 h 40')
  // Le jour est celui du fuseau, pas de l'UTC : 23 h 30 à Paris reste le 2.
  assert.equal(moment('2026-10-02T21:30:00Z', MAINTENANT, PARIS), 'à 23 h 30')
})

test('un lot manuel en cours dit quand il part, où il en est et quand part le prochain', () => {
  const texte = texteDuLot(lot({ envoyes: 2, en_attente: 3, prochain_envoi: '2026-10-02T12:32:00Z' }), options)
  assert.equal(texte.titre, 'Lot de 5 messages')
  assert.equal(
    texte.quand,
    'Départ immédiat, un message toutes les deux minutes · 2 sur 5 partis · prochain vers 14 h 32',
  )
  assert.deepEqual(texte.action, { type: 'interrompre', libelle: 'Interrompre les envois restants' })
  assert.deepEqual(texte.notes, [])

  // Un message déjà en cours, un échec, et un « pas avant » dépassé : le
  // travailleur le prendra à son passage suivant.
  const enRetard = texteDuLot(
    lot({ envoyes: 1, en_cours: 1, echecs: 1, en_attente: 2, prochain_envoi: '2026-10-02T12:20:00Z' }),
    options,
  )
  assert.equal(
    enRetard.quand,
    'Départ immédiat, un message toutes les deux minutes · 1 sur 5 parti · 1 en cours d’envoi · 1 échec · prochain dans un instant',
  )

  // Un lot d'un seul message n'annonce pas de cadence.
  const seul = texteDuLot(lot({ total: 1, en_attente: 1, statut: 'approved', prochain_envoi: '2026-10-02T12:29:10Z' }), options)
  assert.equal(seul.titre, 'Lot d’un message')
  assert.equal(seul.quand, 'Départ immédiat · 0 sur 1 parti · prochain dans un instant')
})

test('le lot du soir annonce 18 h, sans bouton, et rappelle qu’il reste annulable', () => {
  const prevu = texteDuLot(
    lot({ statut: 'draft', origine: 'auto', depart_prevu: '2026-10-02T16:00:00Z', envoyes: 0, en_attente: 5 }),
    { maintenant: Date.parse('2026-10-02T06:00:00Z'), fuseau: PARIS },
  )
  assert.equal(prevu.titre, 'Lot automatique de 5 messages')
  assert.equal(prevu.quand, 'Départ prévu à 18 h')
  assert.equal(prevu.action, null)
  assert.match(prevu.notes.join(' '), /Annuler ce soir/)

  // Passé 18 h, avant le passage de release_auto_batches (toutes les 5 min).
  const imminent = texteDuLot(
    lot({ statut: 'draft', origine: 'auto', depart_prevu: '2026-10-02T16:00:00Z' }),
    { maintenant: Date.parse('2026-10-02T16:02:00Z'), fuseau: PARIS },
  )
  assert.match(imminent.quand, /^Départ imminent/)

  // Libéré à 18 h : lot validé automatique, même ligne qu'un lot manuel.
  const parti = texteDuLot(
    lot({ origine: 'auto', depart_prevu: '2026-10-02T16:00:00Z', envoyes: 1, en_attente: 4, prochain_envoi: '2026-10-02T16:04:00Z' }),
    { maintenant: Date.parse('2026-10-02T16:03:00Z'), fuseau: PARIS },
  )
  assert.equal(parti.quand, 'Départ à 18 h, un message toutes les deux minutes · 1 sur 5 parti · prochain vers 18 h 04')
  assert.equal(parti.action?.type, 'interrompre')
})

test('un lot terminé dit combien sont partis et quand, sans bouton', () => {
  const ancien = texteDuLot(
    lot({ statut: 'completed', envoyes: 5, en_attente: 0, dernier_envoi: '2026-10-02T12:40:00Z' }),
    { maintenant: Date.parse('2026-10-08T09:00:00Z'), fuseau: PARIS },
  )
  assert.equal(ancien.quand, '5 messages partis le 2 octobre à 14 h 40')
  assert.equal(ancien.action, null)

  const duJour = texteDuLot(
    lot({ statut: 'completed', envoyes: 4, echecs: 1, en_attente: 0, dernier_envoi: '2026-10-02T12:40:00Z' }),
    { maintenant: Date.parse('2026-10-02T15:00:00Z'), fuseau: PARIS },
  )
  assert.equal(duJour.quand, '4 messages partis à 14 h 40 · 1 échec')

  const rate = texteDuLot(lot({ statut: 'completed', envoyes: 0, echecs: 2, en_attente: 0, total: 2 }), options)
  assert.equal(rate.quand, 'Aucun message parti · 2 échecs')
})

test('un lot interrompu dit quand et combien ne sont pas partis, et offre la relance', () => {
  const interrompu = lot({
    statut: 'interrupted',
    interrompu_le: '2026-10-02T12:35:00Z',
    en_attente: 0,
    annules: 3,
    a_relancer: 3,
    total: 3,
  })
  const texte = texteDuLot(interrompu, { maintenant: Date.parse('2026-10-02T13:00:00Z'), fuseau: PARIS })
  assert.equal(texte.quand, 'Interrompu à 14 h 35 · 3 messages non partis')
  assert.deepEqual(texte.action, { type: 'relancer', libelle: 'Relancer les 3 messages' })
  assert.deepEqual(texte.notes, [])

  const unSeul = texteDuLot({ ...interrompu, annules: 1, a_relancer: 1, total: 1 }, options)
  assert.equal(unSeul.action?.libelle, 'Relancer le message')

  // Deux partis avant l'arrêt, un encore en cours : il peut partir.
  const partiel = texteDuLot(
    { ...interrompu, total: 6, envoyes: 2, en_cours: 1, annules: 3, interrompu_le: '2026-10-01T12:35:00Z' },
    options,
  )
  assert.equal(
    partiel.quand,
    'Interrompu hier à 14 h 35 · 2 messages partis avant l’arrêt · 1 en cours d’envoi, peut encore partir · 3 messages non partis',
  )
})

test('ce que la relance écarte n’est jamais offert d’un clic, et la ligne dit pourquoi', () => {
  const base = lot({ statut: 'interrupted', interrompu_le: '2026-10-02T12:20:00Z', en_attente: 0, total: 4 })

  // Un message déjà tenté (ou d'une entreprise écartée) : 3 sur 4 relançables.
  const melange = texteDuLot({ ...base, annules: 4, a_relancer: 3 }, options)
  assert.equal(melange.action?.libelle, 'Relancer les 3 messages')
  assert.equal(melange.notes.length, 1)
  assert.match(melange.notes[0], /^Un message ne se relance pas d’ici/)
  assert.match(melange.notes[0], /messages envoyés de Gmail/)

  // Rien de relançable : pas de bouton, la reprise passe par les fiches.
  const rien = texteDuLot({ ...base, annules: 2, a_relancer: 0, total: 2 }, options)
  assert.equal(rien.action, null)
  assert.match(rien.notes[0], /^2 messages ne se relancent pas d’ici/)

  // Déjà relancé en entier : resume_applications a retiré ses lignes, le
  // lot ne s'annonce pas « de 0 messages ».
  const relance = texteDuLot({ ...base, total: 0, annules: 0, a_relancer: 0, relance_par: 'b2' }, options)
  assert.equal(relance.titre, 'Lot')
  assert.equal(relance.action, null)
  assert.deepEqual(relance.notes, ['Relancé dans un lot plus récent.'])

  // La relance elle-même se nomme ainsi.
  assert.equal(texteDuLot(lot({ relance_de: 'b1', total: 3, en_attente: 3 }), options).titre, 'Relance de 3 messages')

  // Seul un lot interrompu avec quelque chose à relancer porte ce bouton.
  for (const statut of ['draft', 'approved', 'sending', 'completed']) {
    for (const origine of ['manuel', 'auto']) {
      const texte = texteDuLot(lot({ statut, origine, a_relancer: 3, annules: 3 }), options)
      assert.notEqual(texte.action?.type, 'relancer', `${statut}/${origine}`)
    }
  }
})

test('base sans 037 : l’état et l’heure, aucun compte inventé, jamais de relance en un clic', () => {
  const lignes = lotsDepuisAncienneLecture([
    { id: 'a', status: 'approved', origine: 'manuel', part_le: null, created_at: '2026-10-02T12:28:00Z', approved_at: '2026-10-02T12:28:00Z', interrupted_at: null },
    { id: 'b', status: 'interrupted', origine: 'manuel', part_le: null, created_at: '2026-10-02T11:00:00Z', approved_at: '2026-10-02T11:00:00Z', interrupted_at: '2026-10-02T11:05:00Z' },
    { id: 'c', status: 'draft', origine: 'auto', part_le: '2026-10-02T16:00:00Z', created_at: '2026-10-02T05:00:00Z', approved_at: null, interrupted_at: null },
    { id: 'd', status: 'completed', origine: 'manuel', part_le: null, created_at: '2026-09-30T08:00:00Z', approved_at: '2026-09-30T08:00:00Z', interrupted_at: null },
  ])
  const [enCours, interrompu, soir, termine] = lignes.map((ligne) => texteDuLot(ligne, options))
  assert.equal(enCours.titre, 'Lot')
  assert.equal(enCours.quand, 'Départ immédiat, un message toutes les deux minutes')
  assert.equal(enCours.action?.type, 'interrompre')
  assert.equal(interrompu.quand, 'Interrompu à 13 h 05')
  assert.equal(interrompu.action, null)
  assert.match(interrompu.notes.join(' '), /se reprennent un à un, depuis la fiche/)
  assert.equal(soir.quand, 'Départ prévu à 18 h')
  assert.equal(termine.quand, 'Terminé · validé le 30 septembre à 10 h')
})

test('aucune ligne n’écrit « null », « NaN » ni « undefined »', () => {
  const statuts = ['draft', 'approved', 'sending', 'completed', 'interrupted']
  const variantes = [
    {},
    { total: null, envoyes: null, en_attente: null, en_cours: null, echecs: null, annules: null, a_relancer: null },
    { envoyes: 3, echecs: 1, annules: 2, a_relancer: 1, en_cours: 1, en_attente: 1, prochain_envoi: '2026-10-02T12:40:00Z' },
    { interrompu_le: 'pas une date', dernier_envoi: 'pas une date', depart_prevu: 'pas une date', prochain_envoi: 'pas une date' },
  ]
  for (const statut of statuts) {
    for (const origine of ['manuel', 'auto']) {
      for (const variante of variantes) {
        const texte = texteDuLot(lot({ statut, origine, ...variante }), options)
        const tout = [texte.titre, texte.quand, ...texte.notes, texte.action?.libelle].filter((x) => x !== undefined).join('¦')
        assert.doesNotMatch(tout, /null|NaN|undefined|Invalid/, `${statut}/${origine} : ${tout}`)
        // Ni espace qui pend quand une heure manque ou est illisible.
        assert.doesNotMatch(tout, /\s¦|¦\s|^\s|\s$|\s{2}/, `espace qui pend : ${tout}`)
        assert.ok(texte.quand.length > 0)
      }
    }
  }
})

test('chaque refus de relancer_lot a son message, et dit que rien n’a été programmé', () => {
  // Les codes levés par 037, lus dans la migration : un nouveau refus sans
  // message ferait échouer ce test au lieu d'afficher un texte générique.
  const leves = new Set(
    [...migration037.matchAll(/'((?:lot|plafond)_[a-z_]+)'/g)].map(([, code]) => code),
  )
  for (const attendu of ['lot_introuvable', 'lot_non_interrompu', 'lot_rien_a_relancer', 'plafond_du_jour_atteint', 'plafond_du_jour_insuffisant']) {
    assert.ok(leves.has(attendu), `${attendu} n'est plus levé par 037`)
  }
  // Et ceux des portes existantes que la relance traverse.
  const portes = [
    'authentication_required',
    'gmail_connection_required',
    'gmail_disconnect_pending',
    'applications_not_approvable',
    'applications_not_resumable',
    'recipient_not_sendable',
    'cv_required',
    'cv_purge_in_progress',
    'daily_send_limit_exceeded',
  ]
  const generique = messageRelance('code_inconnu')
  assert.match(generique, /Rien n’a été programmé/)
  for (const code of [...leves, ...portes]) {
    const message = messageRelance(code, null, options)
    assert.notEqual(message, generique, `${code} sans message propre`)
    assert.doesNotMatch(message, /null|NaN|undefined/)
  }
  for (const code of ['plafond_du_jour_atteint', 'plafond_du_jour_insuffisant', 'gmail_connection_required', 'cv_required', 'recipient_not_sendable']) {
    assert.match(messageRelance(code, null, options), /Rien n’a été programmé\./, code)
  }
})

test('le plafond atteint donne le prochain créneau ; insuffisant, le choix entre attendre et reprendre', () => {
  const midi = Date.parse('2026-10-08T10:00:00Z')
  // prochain_creneau tel que PostgreSQL le sérialise dans le DETAIL : minuit à Paris.
  const plein = JSON.stringify({ place: 0, a_relancer: 3, plafond: 10, engages: 10, prochain_creneau: '2026-10-08T22:00:00+00:00' })
  assert.equal(
    messageRelance('plafond_du_jour_atteint', plein, { maintenant: midi, fuseau: PARIS }),
    'Ton plafond d’envois du jour est atteint (10). Tu pourras relancer ce lot à partir de minuit. Rien n’a été programmé.',
  )
  // Outre-mer, le même instant est donné à l'heure de la personne.
  assert.match(
    messageRelance('plafond_du_jour_atteint', plein, { maintenant: midi, fuseau: 'Indian/Reunion' }),
    /relancer ce lot demain à partir de 2 h\./,
  )

  const partiel = JSON.stringify({ place: 2, a_relancer: 3, plafond: 25, engages: 23, prochain_creneau: '2026-10-08T22:00:00+00:00' })
  assert.equal(
    messageRelance('plafond_du_jour_insuffisant', partiel, { maintenant: midi, fuseau: PARIS }),
    'Il ne reste que 2 envois aujourd’hui pour 3 messages à relancer. Relance le lot entier à partir de minuit, ou reprends-en 2 dès maintenant depuis leur fiche. Rien n’a été programmé.',
  )
  const unePlace = JSON.stringify({ place: 1, a_relancer: 4, plafond: 10, engages: 9, prochain_creneau: '2026-10-08T22:00:00+00:00' })
  assert.match(
    messageRelance('plafond_du_jour_insuffisant', unePlace, { maintenant: midi, fuseau: PARIS }),
    /^Il ne reste qu’un envoi aujourd’hui pour 4 messages à relancer\. .*reprends-en un dès maintenant depuis sa fiche\./,
  )

  // Aucun droit en cours : pas de créneau à promettre.
  const aucun = JSON.stringify({ place: 0, a_relancer: 2, plafond: 0, engages: 0, prochain_creneau: null })
  assert.equal(
    messageRelance('plafond_du_jour_atteint', aucun, options),
    'Ta formule ne permet aucun envoi en ce moment. Rien n’a été programmé.',
  )
  // Un DETAIL absent ou illisible n'écrit ni « NaN » ni un créneau inventé.
  for (const details of [null, '', '{', '{"place":"deux"}', { place: -1 }]) {
    for (const code of ['plafond_du_jour_atteint', 'plafond_du_jour_insuffisant']) {
      const message = messageRelance(code, details, options)
      assert.doesNotMatch(message, /NaN|undefined|null|minuit/, `${code} ${JSON.stringify(details)}`)
      assert.match(message, /Rien n’a été programmé\.$/)
    }
  }
  assert.equal(texteCreneau('2026-10-08T22:00:00+00:00', midi, PARIS), 'à partir de minuit')
})

test('après la relance ou la validation, le message dit quand partent les messages', () => {
  assert.equal(messageApresRelance(1), 'Message relancé : il part dans la minute qui vient.')
  assert.equal(
    messageApresRelance(3),
    '3 messages relancés : le premier part dans la minute qui vient, puis un toutes les deux minutes.',
  )
  assert.match(messageApresValidation(4), /puis un toutes les deux minutes/)
  assert.doesNotMatch(messageApresValidation(1), /deux minutes/)
  // engager_lot espace bien les messages de deux minutes : la phrase le suit.
  const engager = readFileSync(new URL('../migrations/202609230019_adresse_payee.sql', import.meta.url), 'utf8')
  assert.match(engager, /\(position - 1\) \* interval '2 minutes'/)
})

test('la liste se relit toutes les 20 s au plus tant qu’un lot avance, et s’arrête sinon', () => {
  assert.ok(SUIVI_LOTS_MS <= 20_000)
  assert.equal(delaiSuiviLots([lot({ statut: 'sending' })], MAINTENANT), SUIVI_LOTS_MS)
  assert.equal(delaiSuiviLots([lot({ statut: 'approved' })], MAINTENANT), SUIVI_LOTS_MS)
  assert.equal(delaiSuiviLots([lot({ statut: 'completed' }), lot({ statut: 'interrupted' })], MAINTENANT), null)
  assert.equal(delaiSuiviLots([], MAINTENANT), null)

  // Lot du soir : une seule relecture, juste après 18 h…
  const soir = lot({ statut: 'draft', origine: 'auto', depart_prevu: '2026-10-02T16:00:00Z' })
  const matin = Date.parse('2026-10-02T06:00:00Z')
  assert.equal(delaiSuiviLots([soir], matin), Date.parse('2026-10-02T16:00:00Z') - matin + 30_000)
  // … puis toutes les 20 s tant qu'il n'est pas libéré.
  assert.equal(delaiSuiviLots([soir], Date.parse('2026-10-02T16:01:00Z')), SUIVI_LOTS_MS)
  // Toujours pas libéré un quart d'heure après : on cesse de le guetter.
  assert.equal(delaiSuiviLots([soir], Date.parse('2026-10-02T16:16:00Z')), null)
  assert.equal(delaiSuiviLots([{ ...soir, depart_prevu: null }], matin), null)
  // Un lot en cours l'emporte.
  assert.equal(delaiSuiviLots([soir, lot({ statut: 'sending' })], matin), SUIVI_LOTS_MS)
})

test('les fiches ne sont relues que si un envoi a bougé, pas à chaque heure recalculée', () => {
  const avant = [lot({ envoyes: 1, en_attente: 4, prochain_envoi: '2026-10-02T12:30:00Z' })]
  const memeEtat = [lot({ envoyes: 1, en_attente: 4, prochain_envoi: '2026-10-02T12:32:00Z' })]
  const unDePlus = [lot({ envoyes: 2, en_attente: 3, prochain_envoi: '2026-10-02T12:32:00Z' })]
  assert.equal(signatureEnvois(avant), signatureEnvois(memeEtat))
  assert.notEqual(signatureEnvois(avant), signatureEnvois(unDePlus))
  assert.notEqual(signatureEnvois(avant), signatureEnvois([lot({ ...avant[0], statut: 'interrupted' })]))
})

test('seule une fonction inconnue de la base fait retomber la liste sur l’ancienne lecture', () => {
  assert.equal(fonctionAbsente({ code: 'PGRST202', message: 'Could not find the function public.mes_lots_recents(_limite) in the schema cache' }), true)
  assert.equal(fonctionAbsente({ code: '42883', message: 'function public.mes_lots_recents(integer) does not exist' }), true)
  assert.equal(fonctionAbsente({ message: 'Could not find the function public.mes_lots_recents' }), true)
  for (const passagere of [null, {}, { code: 'PGRST301' }, { code: '28000', message: 'authentication_required' }, { message: 'Failed to fetch' }]) {
    assert.equal(fonctionAbsente(passagere), false)
  }
})

test('les colonnes lues par l’écran sont celles que rend mes_lots_recents', () => {
  const retour = migration037.match(/function public\.mes_lots_recents\(_limite integer default 10\)\s*returns table \(([^)]*)\)/)
  assert.ok(retour, 'signature de mes_lots_recents introuvable')
  const colonnes = new Set([...retour[1].matchAll(/^\s*([a-z_]+)\s/gm)].map(([, nom]) => nom))
  const lues = Object.keys(lotsDepuisAncienneLecture([{ id: 'x', status: 'draft' }])[0])
  for (const nom of lues) assert.ok(colonnes.has(nom), `${nom} absent de mes_lots_recents`)
  // Et aucune adresse n'y circule.
  assert.doesNotMatch(retour[1], /email|adresse|destinataire|recipient/)
})

test('la page lit les lots par mes_lots_recents, relance par relancer_lot et suit onglet visible seulement', () => {
  assert.match(page, /from '\.\.\/\.\.\/lib\/lots-ecran\.js'/)
  assert.match(page, /client\.rpc\('mes_lots_recents', \{ _limite: 5 \}\)/)
  assert.match(page, /client\.rpc\('relancer_lot', \{ _batch_id: id \}\)/)
  assert.match(page, /client\.rpc\('interrupt_send_batch', \{ _batch_id: id \}\)/)
  assert.match(page, /messageRelance\(error\.message, error\.details\)/)
  // Le suivi s'arrête onglet caché et quand rien n'avance.
  assert.match(page, /if \(document\.visibilityState !== 'visible'\) return\s*\n\s*const delai = delaiSuiviLots\(lotsLus, Date\.now\(\)\)\s*\n\s*if \(delai === null\) return/)
  // La lecture de repli ne prend aucune adresse.
  const repli = page.match(/\.from\('send_batches'\)\s*\.select\('([^']*)'\)/)
  assert.ok(repli)
  assert.doesNotMatch(repli[1], /email|recipient|contact/)
  // Les lignes ne sont plus nommées par un bout d'identifiant technique.
  assert.doesNotMatch(page, /Lot \$\{batch\.id\.slice\(0, 8\)\}/)
  assert.doesNotMatch(page, /Lot \$\{String\(data\)\.slice\(0, 8\)\}/)
  // Pas de région vivante sur les lignes relues toutes les 20 s.
  assert.doesNotMatch(page, /id="liste-lots"[^>]*aria-live/)
  assert.match(page, /id="lots-etat" role="status" aria-live="polite"/)
})

// ——— Défauts relevés en revue (08/10) ———

test('un lot du soir annulé se dit annulé, rien de parti, aucun autre ce jour-là, sans relance', () => {
  const annule = lot({
    statut: 'interrupted', origine: 'auto', depart_prevu: '2026-10-02T16:00:00Z', interrompu_le: '2026-10-02T08:30:00Z',
    approuve_le: null, total: 0, envoyes: 0, en_attente: 0, en_cours: 0, echecs: 0, annules: 0, a_relancer: 0,
  })
  const texte = texteDuLot(annule, options)
  assert.equal(texte.titre, 'Lot automatique')
  assert.equal(texte.quand, 'Annulé à 10 h 30 · rien n’est parti, aucun autre lot automatique aujourd’hui')
  assert.equal(texte.action, null)
  assert.match(texte.notes[0], /tu peux les valider toi-même/)
  // Un lot manuel interrompu garde son texte.
  assert.match(texteDuLot(lot({ statut: 'interrupted', interrompu_le: '2026-10-02T12:00:00Z', annules: 2, a_relancer: 2 }), options).quand, /^Interrompu/)
})

test('déjà écrit à cette entreprise : le refus dit quand, sans adresse', () => {
  assert.equal(messageRelance('deja_ecrit', JSON.stringify({ le: '2026-10-01T08:00:00Z' }), options),
    'Tu as déjà écrit à cette entreprise hier à 10 h, depuis un autre dossier : on ne lui écrit pas deux fois. Retire ce message du lot. Rien n’a été programmé.')
  assert.match(messageDejaEcrit({ le: '2026-10-02T09:15:00Z' }, options), /entreprise aujourd’hui à 11 h 15, depuis/)
  assert.match(messageDejaEcrit('illisible', options), /^Tu as déjà écrit à cette entreprise, depuis un autre dossier/)
  assert.doesNotMatch(messageDejaEcrit(null), /@/)
})

test('après une interruption, « Relancer » reste inerte quelques secondes, puis demande confirmation', () => {
  const interrompu = 1_000_000
  assert.equal(relanceInerte(interrompu, interrompu + 100), true)
  assert.equal(relanceInerte(interrompu, interrompu + RELANCE_INERTE_MS - 1), true)
  assert.equal(relanceInerte(interrompu, interrompu + RELANCE_INERTE_MS), false)
  assert.equal(relanceInerte(undefined, interrompu), false, 'interrompu ailleurs : rien à attendre ici')
  assert.ok(RELANCE_INERTE_MS >= 3000)
  assert.equal(texteConfirmationRelance(1), 'Relancer ce message maintenant ?')
  assert.equal(texteConfirmationRelance(4), 'Relancer ces 4 messages maintenant ?')

  // La page : un clic sur un bouton inerte ne fait rien ; « Relancer » ne fait
  // que demander confirmation ; le lot reste « en vol » jusqu'à la fin du
  // rechargement ; un lot déjà interrompu n'est pas une erreur.
  const page = readFileSync(new URL('../../site/src/pages/app/recherche.astro', import.meta.url), 'utf8')
  const agir = page.slice(page.indexOf('async function agirSurLot('), page.indexOf('async function relancerLot('))
  assert.match(agir, /bouton\.getAttribute\('aria-disabled'\) === 'true'\) return/)
  assert.match(agir, /relancesAConfirmer\.add\(id\)/)
  assert.doesNotMatch(agir, /rpc\('relancer_lot'/, 'le bouton de la ligne ne relance jamais lui-même')
  const finEnVol = agir.indexOf('lotsEnVol.delete(id)')
  assert.ok(finEnVol > agir.indexOf('await charger()'), 'le lot reste en vol pendant le rechargement')
  assert.match(agir, /error\.message === 'batch_not_interruptible'/)
})

test('un départ repoussé de plusieurs jours est expliqué, un lot ordinaire ne l’est pas', () => {
  const repousse = texteDuLot(
    lot({ envoyes: 4, en_attente: 1, prochain_envoi: '2026-10-05T12:32:00Z', dernier_prevu: '2026-10-05T12:32:00Z' }), options)
  assert.match(repousse.quand, /prochain le 5 octobre à 14 h 32/)
  assert.match(repousse.notes.join(' '), /au plus cinq candidatures Spontao par semaine/)
  const ordinaire = texteDuLot(
    lot({ prochain_envoi: '2026-10-02T12:30:00Z', dernier_prevu: '2026-10-02T12:47:00Z' }), options)
  assert.doesNotMatch(ordinaire.notes.join(' '), /cinq candidatures/)
})
