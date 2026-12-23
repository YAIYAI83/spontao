// La file d'envoi de l'écran de recherche (section « Tes derniers lots »), sans
// DOM : ce que dit chaque lot, quand il part, ce qu'on peut y faire, et quand
// relire. Séparé de la page pour être éprouvé par node:test
// (supabase/tests/lots-ecran.test.mjs) ; recherche.astro ne fait qu'appliquer
// ces fonctions aux lignes de mes_lots_recents (migration 037).
//
// Aucune de ces fonctions ne reçoit d'adresse : mes_lots_recents n'en rend
// aucune, et la ligne d'un lot n'a besoin que de comptes et d'heures.
//
// Les heures s'affichent dans le fuseau du navigateur (le paramètre `fuseau`
// n'existe que pour les tests) : le serveur raisonne en heure de Paris (18 h
// du mode automatique, minuit du plafond), mais l'instant affiché reste exact
// pour quelqu'un qui vit outre-mer.

// Le travailleur passe chaque minute, au plus un message par personne à la fois :
// relire plus souvent que toutes les 20 s n'apprendrait rien de plus.
export const SUIVI_LOTS_MS = 20_000

// release_auto_batches passe toutes les cinq minutes : passé 18 h, le lot du
// soir peut rester « prévu » quelques minutes avant de devenir un lot validé.
const MARGE_DEPART_MS = 30_000

// Au-delà, un message en attente a été repoussé par la limite par entreprise.
const REPORT_MS = 3 * 3_600_000

const nombre = (valeur) => (Number.isInteger(valeur) && valeur >= 0 ? valeur : null)
const accord = (n, un, plusieurs) => `${n} ${n > 1 ? plusieurs : un}`

function instant(valeur) {
  if (!valeur) return null
  const t = typeof valeur === 'number' ? valeur : Date.parse(valeur)
  return Number.isFinite(t) ? t : null
}

// Les composantes de l'instant dans le fuseau voulu. formatToParts plutôt
// qu'un texte formaté : « 14:32 » ou « 14 h 32 » selon le moteur, et nous
// voulons la typographie française, sans zéro devant l'heure.
function composantes(t, fuseau) {
  const parties = new Intl.DateTimeFormat('fr-FR', {
    timeZone: fuseau,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(new Date(t))
  const lu = (type) => Number(parties.find((p) => p.type === type)?.value)
  return { annee: lu('year'), mois: lu('month'), jour: lu('day'), heure: lu('hour') % 24, minute: lu('minute') }
}

// « 14 h 32 », « 18 h », « 9 h 05 ».
export function heure(valeur, fuseau) {
  const t = instant(valeur)
  if (t === null) return ''
  const { heure: h, minute } = composantes(t, fuseau)
  return minute ? `${h} h ${String(minute).padStart(2, '0')}` : `${h} h`
}

// Écart en jours de calendrier (dans le fuseau), pas en tranches de 24 h : un
// changement d'heure ne fait pas d'« hier » un « aujourd'hui ».
function ecartEnJours(t, maintenant, fuseau) {
  const a = composantes(t, fuseau)
  const b = composantes(maintenant, fuseau)
  return Math.round((Date.UTC(a.annee, a.mois - 1, a.jour) - Date.UTC(b.annee, b.mois - 1, b.jour)) / 86_400_000)
}

// « 2 octobre », « 1er octobre », « 2 octobre 2025 » (autre année).
function jourDuMois(t, maintenant, fuseau) {
  const { annee, jour } = composantes(t, fuseau)
  const mois = new Intl.DateTimeFormat('fr-FR', { timeZone: fuseau, month: 'long' }).format(new Date(t))
  const memeAnnee = annee === composantes(maintenant, fuseau).annee
  return `${jour === 1 ? '1er' : jour} ${mois}${memeAnnee ? '' : ` ${annee}`}`
}

// Le jour seul, relatif : « aujourd’hui », « hier », « demain », « le 2 octobre ».
function jourRelatif(t, maintenant, fuseau) {
  const ecart = ecartEnJours(t, maintenant, fuseau)
  if (ecart === 0) return 'aujourd’hui'
  if (ecart === -1) return 'hier'
  if (ecart === 1) return 'demain'
  return `le ${jourDuMois(t, maintenant, fuseau)}`
}

// Le moment d'un fait : « à 14 h 35 » le jour même, « hier à 14 h 35 »,
// « le 2 octobre à 14 h 35 ». Le jour même se tait : la liste est relue
// pendant la journée, « aujourd’hui » partout l'alourdirait.
export function moment(valeur, maintenant = Date.now(), fuseau) {
  const t = instant(valeur)
  if (t === null) return ''
  const ecart = ecartEnJours(t, maintenant, fuseau)
  return `${ecart === 0 ? '' : `${jourRelatif(t, maintenant, fuseau)} `}à ${heure(t, fuseau)}`
}

// Quand le plafond du jour repart à zéro (prochain_creneau, minuit à Paris) :
// « à partir de minuit », ou l'heure locale exacte ailleurs.
export function texteCreneau(valeur, maintenant = Date.now(), fuseau) {
  const t = instant(valeur)
  if (t === null) return 'demain'
  const { heure: h, minute } = composantes(t, fuseau)
  const ecart = ecartEnJours(t, maintenant, fuseau)
  if (h === 0 && minute === 0) return ecart === 1 ? 'à partir de minuit' : `à partir du ${jourDuMois(t, maintenant, fuseau)}`
  return `${jourRelatif(t, maintenant, fuseau)} à partir de ${heure(t, fuseau)}`
}

// Le titre court d'une ligne : la taille du lot et sa nature, jamais un
// identifiant technique (« Lot 1a2b3c4d » ne disait rien à personne).
// Un lot interrompu puis relancé en entier n'a plus de ligne (resume_applications
// les retire) : il ne s'annonce pas « de 0 messages ».
function titreDuLot(lot, total) {
  const taille = !total ? '' : total === 1 ? ' d’un message' : ` de ${total} messages`
  if (lot.relance_de) return `Relance${taille}`
  return `Lot${lot.origine === 'auto' ? ' automatique' : ''}${taille}`
}

// Ce que dit une ligne de lot : { titre, quand, notes, action }.
// `action` vaut null, ou { type: 'interrompre' | 'relancer', libelle }.
//
// Les comptes valent null quand la base n'a pas encore 037 (lecture de repli
// de send_batches seul) : la ligne dit alors l'état et l'heure, sans inventer
// de compte, et n'offre jamais la relance en un clic.
export function texteDuLot(lot, { maintenant = Date.now(), fuseau } = {}) {
  const total = nombre(lot.total)
  const envoyes = nombre(lot.envoyes)
  const enAttente = nombre(lot.en_attente)
  const enCours = nombre(lot.en_cours) || 0
  const echecs = nombre(lot.echecs) || 0
  const annules = nombre(lot.annules)
  const aRelancer = nombre(lot.a_relancer)
  const auto = lot.origine === 'auto'
  const quand = (valeur) => moment(valeur, maintenant, fuseau)
  // « Interrompu à 14 h 35 », ou « Interrompu » seul si l'heure manque ou est
  // illisible : jamais d'espace qui pend ni de date inventée.
  const suivi = (debut, valeur) => {
    const texte = quand(valeur)
    return texte ? `${debut} ${texte}` : debut
  }
  const titre = titreDuLot(lot, total)
  const notes = []
  let action = null
  let phrase = ''

  if (lot.statut === 'draft') {
    // Seul le lot du soir reste « draft » : un lot validé à la main naît
    // « approved » (engager_lot).
    const depart = instant(lot.depart_prevu)
    if (!auto) phrase = 'En attente de validation'
    else if (depart === null) phrase = 'Départ prévu ce soir'
    else if (depart > maintenant) phrase = suivi('Départ prévu', depart)
    else phrase = 'Départ imminent : le premier message part dans les minutes qui viennent'
    if (auto) notes.push('Annulable jusqu’au départ avec « Annuler ce soir », en haut de la page.')
  } else if (lot.statut === 'approved' || lot.statut === 'sending') {
    const depart = auto ? quand(lot.depart_prevu || lot.approuve_le) : ''
    const cadence = total === 1 ? '' : ', un message toutes les deux minutes'
    const morceaux = [`${depart ? `Départ ${depart}` : 'Départ immédiat'}${cadence}`]
    if (total !== null && envoyes !== null) morceaux.push(`${envoyes} sur ${total} ${envoyes > 1 ? 'partis' : 'parti'}`)
    if (enCours) morceaux.push(`${enCours} en cours d’envoi`)
    if (echecs) morceaux.push(accord(echecs, 'échec', 'échecs'))
    const prochain = instant(lot.prochain_envoi)
    if (prochain !== null && (enAttente === null || enAttente > 0)) {
      // scheduled_for est un « pas avant » : passé l'heure, le message part
      // au passage suivant du travailleur.
      morceaux.push(
        prochain <= maintenant + MARGE_DEPART_MS
          ? 'prochain dans un instant'
          : ecartEnJours(prochain, maintenant, fuseau) === 0
            ? `prochain vers ${heure(prochain, fuseau)}`
            : `prochain ${quand(prochain)}`,
      )
    }
    // Un lot part en vingt minutes, reprises comprises en une heure. Un départ
    // bien plus tardif vient de la limite par entreprise (migration 046).
    const dernier = instant(lot.dernier_prevu)
    if (enAttente && dernier !== null && dernier > maintenant + REPORT_MS) {
      notes.push('Une entreprise reçoit au plus cinq candidatures Spontao par semaine. Au-delà, la tienne part dès qu’une place se libère : tu n’as rien à faire.')
    }
    phrase = morceaux.join(' · ')
    action = { type: 'interrompre', libelle: 'Interrompre les envois restants' }
  } else if (lot.statut === 'completed') {
    if (envoyes === null) {
      const validation = quand(lot.approuve_le)
      phrase = validation ? `Terminé · validé ${validation}` : 'Terminé'
    } else {
      const morceaux = [
        envoyes > 0
          ? suivi(accord(envoyes, 'message parti', 'messages partis'), lot.dernier_envoi)
          : 'Aucun message parti',
      ]
      if (echecs) morceaux.push(accord(echecs, 'échec', 'échecs'))
      if (annules) morceaux.push(accord(annules, 'annulé', 'annulés'))
      phrase = morceaux.join(' · ')
    }
  } else if (lot.statut === 'interrupted' && auto && total === 0 && !envoyes && !annules) {
    // « Annuler ce soir » (cancel_auto_batch, 037) : le lot reste, clos, sans
    // ses lignes, pour qu'aucun autre ne naisse ce jour-là. Rien n'est parti.
    phrase = `${suivi('Annulé', lot.interrompu_le)} · rien n’est parti, aucun autre lot automatique aujourd’hui`
    notes.push('Les messages restent prêts : tu peux les valider toi-même, ou attendre le lot de demain.')
  } else if (lot.statut === 'interrupted') {
    const morceaux = [suivi('Interrompu', lot.interrompu_le)]
    if (envoyes) morceaux.push(`${accord(envoyes, 'message parti', 'messages partis')} avant l’arrêt`)
    // interrupt_send_batch ne touche jamais un message déjà en cours.
    if (enCours) morceaux.push(`${enCours} en cours d’envoi, ${enCours > 1 ? 'peuvent' : 'peut'} encore partir`)
    if (echecs) morceaux.push(accord(echecs, 'échec', 'échecs'))
    if (annules) morceaux.push(accord(annules, 'message non parti', 'messages non partis'))
    phrase = morceaux.join(' · ')

    if (aRelancer) {
      action = { type: 'relancer', libelle: aRelancer === 1 ? 'Relancer le message' : `Relancer les ${aRelancer} messages` }
    }
    if (lot.relance_par) notes.push('Relancé dans un lot plus récent.')
    if (aRelancer === null) {
      if (annules !== 0) notes.push('Les messages non partis se reprennent un à un, depuis la fiche de leur entreprise.')
    } else if (annules !== null && annules > aRelancer) {
      // Ce que candidatures_relancables écarte : un envoi déjà tenté une fois
      // (429 ou 5xx de Gmail, départ non prouvé absent), un envoi douteux, ou
      // une entreprise écartée depuis. Jamais remis en file d'un clic.
      const reste = annules - aRelancer
      notes.push(
        reste === 1
          ? 'Un message ne se relance pas d’ici : envoi déjà tenté, ou entreprise écartée. Pour l’envoyer quand même, regarde d’abord dans tes messages envoyés de Gmail, puis reprends-le depuis sa fiche.'
          : `${reste} messages ne se relancent pas d’ici : envoi déjà tenté, ou entreprise écartée. Pour les envoyer quand même, regarde d’abord dans tes messages envoyés de Gmail, puis reprends-les depuis leur fiche.`,
      )
    }
  } else {
    phrase = String(lot.statut || '')
  }

  return { titre, quand: phrase, notes, action }
}

// Passé ce délai après 18 h, un lot du soir encore « prévu » n'est plus
// attendu d'une minute à l'autre (release_auto_batches passe toutes les
// cinq minutes) : la liste cesse de le guetter, un rechargement le relira.
const ATTENTE_DEPART_MAX_MS = 15 * 60_000

// Le délai avant de relire la liste, ou null s'il n'y a rien à suivre :
// tant qu'un lot est validé ou en cours, toutes les 20 s ; un lot du soir
// encore prévu, une fois juste après son heure, puis toutes les 20 s le
// temps qu'il parte.
export function delaiSuiviLots(lots, maintenant = Date.now()) {
  let delai = null
  for (const lot of lots || []) {
    let ici = null
    if (lot.statut === 'approved' || lot.statut === 'sending') {
      ici = SUIVI_LOTS_MS
    } else if (lot.statut === 'draft' && lot.origine === 'auto') {
      const depart = instant(lot.depart_prevu)
      const reste = depart === null ? null : depart - maintenant
      if (reste === null || reste < -ATTENTE_DEPART_MAX_MS) ici = null
      // setTimeout tient au plus 2^31 − 1 ms (environ 24 jours).
      else ici = reste > SUIVI_LOTS_MS ? Math.min(reste + MARGE_DEPART_MS, 2 ** 31 - 1) : SUIVI_LOTS_MS
    }
    if (ici !== null && (delai === null || ici < delai)) delai = ici
  }
  return delai
}

// Ce qui, dans la liste, change aussi les fiches des entreprises plus bas
// (« Envoyée », « Reprendre ce message ») : un message parti, échoué, annulé,
// un lot qui change d'état ou qui est relancé.
export function signatureEnvois(lots) {
  return JSON.stringify(
    (lots || []).map((lot) => [lot.id, lot.statut, lot.envoyes, lot.echecs, lot.en_cours, lot.annules, lot.relance_par]),
  )
}

// Base encore sans 037 : PostgREST ne connaît pas la fonction. Seule cette
// erreur fait retomber la liste sur la lecture de send_batches ; une panne
// passagère, elle, laisse l'affichage tel quel.
export function fonctionAbsente(erreur) {
  const code = String(erreur?.code || '')
  if (code === 'PGRST202' || code === '42883') return true
  return /could not find the function/i.test(String(erreur?.message || ''))
}

// La lecture de repli (send_batches seul) mise à la forme de mes_lots_recents,
// comptes inconnus. Les colonnes origine et part_le existent depuis 017.
export function lotsDepuisAncienneLecture(lignes) {
  return (lignes || []).map((b) => ({
    id: b.id,
    statut: b.status,
    origine: b.origine || 'manuel',
    cree_le: b.created_at || null,
    approuve_le: b.approved_at || null,
    interrompu_le: b.interrupted_at || null,
    depart_prevu: b.origine === 'auto' ? b.part_le || null : null,
    prochain_envoi: null,
    dernier_prevu: null,
    dernier_envoi: null,
    total: null,
    envoyes: null,
    en_attente: null,
    en_cours: null,
    echecs: null,
    annules: null,
    a_relancer: null,
    relance_de: null,
    relance_par: null,
  }))
}

// Le DETAIL des deux refus de plafond de relancer_lot (JSON), lu prudemment :
// une valeur absente ou mal formée ne doit pas faire écrire « NaN envois ».
function lireDetails(details) {
  let objet = details
  if (typeof details === 'string') {
    try {
      objet = JSON.parse(details)
    } catch {
      objet = null
    }
  }
  if (!objet || typeof objet !== 'object') return null
  return {
    place: nombre(objet.place),
    aRelancer: nombre(objet.a_relancer),
    plafond: nombre(objet.plafond),
    prochainCreneau: typeof objet.prochain_creneau === 'string' ? objet.prochain_creneau : null,
  }
}

const RIEN = 'Rien n’a été programmé.'

// Le refus « deja_ecrit » (037) : ce compte a déjà écrit à cette entreprise,
// ou à ce destinataire, depuis un autre dossier. DETAIL porte la date du
// premier envoi ({ le }), lue prudemment.
export function messageDejaEcrit(details = null, { maintenant = Date.now(), fuseau } = {}) {
  let objet = details
  if (typeof details === 'string') {
    try {
      objet = JSON.parse(details)
    } catch {
      objet = null
    }
  }
  const t = instant(objet?.le)
  const quand = t === null ? '' : ` ${moment(t, maintenant, fuseau).replace(/^à /, 'aujourd’hui à ')}`
  return `Tu as déjà écrit à cette entreprise${quand}, depuis un autre dossier : on ne lui écrit pas deux fois. Retire ce message du lot. ${RIEN}`
}

// Après une interruption réussie, le bouton « Relancer » apparaît à la place
// exacte de « Interrompre ». Pendant ce délai il reste inerte, et la relance
// demande ensuite une confirmation placée ailleurs sur la ligne : des clics
// répétés au même endroit ne remettent jamais en file ce qu'on vient
// d'arrêter.
export const RELANCE_INERTE_MS = 4000

export function relanceInerte(interrompuIciLe, maintenant = Date.now()) {
  return Number.isFinite(interrompuIciLe) && maintenant - interrompuIciLe < RELANCE_INERTE_MS
}

export function texteConfirmationRelance(nombreRelances) {
  const n = nombre(nombreRelances) || 0
  return n === 1 ? 'Relancer ce message maintenant ?' : `Relancer ces ${n} messages maintenant ?`
}

// Le refus de relancer_lot, en français. Après tout refus, rien n'a bougé :
// les messages restent annulés dans le lot interrompu (037), chaque message le
// redit. `details` est error.details de supabase-js (le DETAIL PostgreSQL).
export function messageRelance(code, details = null, { maintenant = Date.now(), fuseau } = {}) {
  const d = lireDetails(details)
  const creneau = d?.prochainCreneau ? texteCreneau(d.prochainCreneau, maintenant, fuseau) : ''
  switch (code) {
    case 'plafond_du_jour_atteint':
      if (!creneau || d?.plafond === 0) return `Ta formule ne permet aucun envoi en ce moment. ${RIEN}`
      return `Ton plafond d’envois du jour est atteint${d?.plafond ? ` (${d.plafond})` : ''}. Tu pourras relancer ce lot ${creneau}. ${RIEN}`
    case 'plafond_du_jour_insuffisant': {
      if (!d || d.place === null || d.aRelancer === null) {
        return `Il ne reste pas assez d’envois aujourd’hui pour relancer tout ce lot. ${RIEN}`
      }
      const reprendre = d.place === 1 ? 'reprends-en un dès maintenant depuis sa fiche' : `reprends-en ${d.place} dès maintenant depuis leur fiche`
      const reste = d.place === 1 ? 'Il ne reste qu’un envoi' : `Il ne reste que ${d.place} envois`
      return `${reste} aujourd’hui pour ${accord(d.aRelancer, 'message', 'messages')} à relancer. Relance le lot entier ${creneau || 'demain'}, ou ${reprendre}. ${RIEN}`
    }
    case 'lot_rien_a_relancer':
      return 'Plus aucun message de ce lot ne se relance d’ici. Ceux qui restent se reprennent un à un, depuis la fiche de leur entreprise.'
    case 'lot_non_interrompu':
      return 'Ce lot n’est pas interrompu : il n’y a rien à relancer. Recharge la page.'
    case 'lot_introuvable':
      return 'Ce lot est introuvable. Recharge la page.'
    case 'gmail_connection_required':
      return `Connecte Gmail pour relancer ce lot. ${RIEN}`
    case 'gmail_disconnect_pending':
      return `La déconnexion de Gmail n’est pas terminée. Termine-la, reconnecte Gmail, puis relance. ${RIEN}`
    case 'cv_required':
      return `Ajoute ton CV à ton dossier avant de relancer. ${RIEN}`
    case 'cv_purge_in_progress':
      return `Ton CV est en cours d’effacement : aucun envoi ne peut partir. ${RIEN}`
    case 'recipient_not_sendable':
      return `L’adresse d’une des entreprises n’est plus envoyable. Reprends les messages un à un, depuis leur fiche. ${RIEN}`
    case 'applications_not_resumable':
    case 'applications_not_approvable':
      return `Un message de ce lot a changé d’état entre-temps. Recharge la page. ${RIEN}`
    case 'daily_send_limit_exceeded':
      return `Un autre lot vient de prendre les dernières places du jour. ${RIEN}`
    case 'deja_ecrit':
      return messageDejaEcrit(details, { maintenant, fuseau })
    case 'insufficient_or_expired_credits':
      return `Ta formule ne permet aucun envoi en ce moment. ${RIEN}`
    case 'authentication_required':
      return 'Ta session a expiré. Reconnecte-toi.'
    default:
      return `La relance n’a pas abouti. ${RIEN} Réessaie dans quelques instants.`
  }
}

// Après une relance réussie : quand partent les messages. Le premier part au
// passage suivant du travailleur (chaque minute), puis un toutes les deux
// minutes (engager_lot).
export function messageApresRelance(nombreRelances) {
  const n = nombre(nombreRelances) || 0
  if (n === 1) return 'Message relancé : il part dans la minute qui vient.'
  if (n > 1) return `${n} messages relancés : le premier part dans la minute qui vient, puis un toutes les deux minutes.`
  return 'Lot relancé : le premier message part dans la minute qui vient.'
}

// Après la validation d'un lot à la main (approve_send_batch) : la même règle.
export function messageApresValidation(nombreMessages) {
  const n = nombre(nombreMessages) || 0
  return n > 1
    ? `Lot programmé : le premier message part dans la minute qui vient, puis un toutes les deux minutes. Tu le suis dans « Tes derniers lots », en haut de la page.`
    : 'Lot programmé : le message part dans la minute qui vient. Tu le suis dans « Tes derniers lots », en haut de la page.'
}
