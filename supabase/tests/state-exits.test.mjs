import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Garde de famille, et non de cas.
//
// Trois défauts identiques ont été trouvés un par un : une candidature annulée
// n'était plus approuvable, un envoi resté « sending » gelait candidature,
// crédit et jusqu'au droit à l'effacement, une recherche coupée net ne pouvait
// plus être relancée. Chaque fois, un état dans lequel le produit sait entrer
// et dont il ne sait pas sortir. Chaque fois, invisible à la compilation.
//
// Ce fichier arrête de les chercher un par un. Il exige que CHAQUE valeur des
// énumérations d'état soit déclarée ci-dessous avec sa sortie, et il échoue dès
// qu'une valeur apparaît dans la base sans figurer ici — donc dès que quelqu'un
// ajoute un état sans dire par où on en sort. Il vérifie aussi que chaque sortie
// nommée existe encore, pour qu'un renommage ne vide pas la garde en silence.
const dossier = fileURLToPath(new URL('../migrations/', import.meta.url))
const sql = readdirSync(dossier)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(dossier + f, 'utf8'))
  .join('\n')

// `null` : état terminal ou jamais écrit, avec sa raison en commentaire.
// Une chaîne : le nom de la fonction qui en fait sortir.
const SORTIES = {
  search_status: {
    draft: 'begin_search_run',
    running: 'begin_search_run', // au-delà du délai d'abandon
    ready: null, // terminal : le travail se poursuit sur les entreprises
    failed: 'begin_search_run',
    archived: null, // terminal et volontaire
  },
  job_status: {
    queued: 'claim_delivery_job', // ou interrupt_send_batch
    sending: 'resolve_uncertain_send', // ou complete/fail, ou record_confirmed_send
    sent: null, // terminal : le message est parti
    failed: 'resume_applications',
    cancelled: 'resume_applications', // ou relancer_lot, pour tout le lot interrompu d'un coup
  },
  application_status: {
    draft: 'approve_send_batch',
    approved: null, // jamais écrit : l'approbation passe directement à « queued »
    queued: 'complete_delivery_job', // ou fail_delivery_job, ou interrupt_send_batch
    sent: null, // terminal
    failed: 'resume_applications',
    cancelled: 'resume_applications', // ou relancer_lot, pour tout le lot interrompu d'un coup
  },
  batch_status: {
    draft: 'release_auto_batches', // lot automatique du matin : part le soir ; pause_auto_send le supprime, cancel_auto_batch le clôt (interrupted) pour la journée
    approved: 'claim_delivery_job',
    sending: 'complete_delivery_job', // ou fail_delivery_job, ou la résolution d'un envoi incertain
    completed: null, // terminal
    interrupted: null, // terminal : ses candidatures jamais parties en sortent (relancer_lot), pas le lot
  },
  contact_status: {
    unverified: null, // une nouvelle découverte remplace la ligne
    verified: null, // terminal utile
    risky: null, // terminal : jamais présenté comme vérifié
    invalid: null, // terminal
    published: null, // terminal utile : envoyable, jamais dite vérifiée
  },
  company_decision: {
    pending: 'decide_company',
    kept: 'decide_company', // un choix se change encore
    removed: 'decide_company',
  },
}

// États portés par une colonne texte et une contrainte nommée plutôt que par
// une énumération. Même règle : chaque valeur déclare sa sortie ou sa raison
// d'être terminale. Clé : « table.colonne » ; la contrainte lue est
// <table>_<colonne>_check, dernière définition des migrations.
const SORTIES_TEXTE = {
  // Cache des adresses, commun ou réservé à un compte (038) : aucune fonction
  // SQL n'en fait sortir une ligne ; la cascade (_shared/cascade-adresses.mjs)
  // la réécrit à la même portée, et chaque ligne porte son expiration
  // (expire_le) au-delà de laquelle elle est ignorée. « en_suspens » vit un
  // jour : la reprise la remplace par une adresse, un portail ou un échec
  // conclu. Une ligne réservée part aussi avec son compte.
  'adresses_entreprises.statut': {
    trouvee: null,
    introuvable: null,
    en_suspens: null,
  },
  // Préparation des adresses en arrière-plan (036). recompter_preparation la
  // termine — objectif atteint, plafond atteint, zone épuisée — ou pose
  // a_elargir pour que le travailleur ajoute des entreprises
  // (ajouter_entreprises_preparation) ; la personne la rouvre par « Préparer
  // d'autres entreprises ».
  'preparations_adresses.statut': {
    en_cours: 'recompter_preparation',
    terminee: 'relancer_preparation',
  },
  'preparation_elements.statut': {
    en_attente: 'reserver_elements_preparation',
    // Conclu par le travailleur ; bail expiré, repris par la réservation.
    en_cours: 'terminer_element_preparation',
    prete: null, // terminal : la carte se montre ; « Garder » passe par discover-contact
    sans_adresse: null, // terminal : la cascade a conclu, rien n'est décompté
    portail: null, // terminal : l'entreprise recrute par son portail
    // À l'heure dite ; six vrais essais au plus, cinquante attentes imposées
    // (vérificateur occupé, quota, budget) qui ne coûtent pas d'essai.
    a_reprendre: 'reserver_elements_preparation',
    // Sortie en erreur après ses essais ou ses attentes : « Préparer d'autres
    // entreprises » la remet en attente. Une autre erreur (entreprise absente,
    // SIREN illisible) reste terminale ; rien n'est décompté.
    erreur: 'relancer_preparation',
  },
}

const etatsTexte = Object.fromEntries(
  Object.keys(SORTIES_TEXTE).map((cle) => {
    const [table, colonne] = cle.split('.')
    const motif = new RegExp(`constraint ${table}_${colonne}_check check \\(\\s*${colonne} in \\(([^)]*)\\)\\s*\\)`, 'g')
    const definitions = [...sql.matchAll(motif)]
    const derniere = definitions.at(-1)
    return [cle, derniere ? [...derniere[1].matchAll(/'([a-z_]+)'/g)].map((v) => v[1]) : null]
  }),
)

const corpsDeLaFonction = (nom) => {
  const debut = sql.lastIndexOf(`create or replace function public.${nom}(`)
  if (debut === -1) return null
  return sql.slice(debut, sql.indexOf('\n$$;', debut))
}

const enumerations = Object.fromEntries(
  [...sql.matchAll(/create type public\.([a-z_]+) as enum \(([^)]*)\)/g)].map((m) => [
    m[1],
    [...m[2].matchAll(/'([a-z_]+)'/g)].map((v) => v[1]),
  ]),
)
// Une valeur ajoutée plus tard (« alter type … add value ») compte aussi : sans
// cette lecture, un nouvel état échappait à la garde.
for (const m of sql.matchAll(/alter type public.([a-z_]+) add value (?:if not exists )?'([a-z_]+)'/g)) {
  if (enumerations[m[1]] && !enumerations[m[1]].includes(m[2])) enumerations[m[1]].push(m[2])
}

test('la lecture des énumérations n’est pas vide', () => {
  // Sans cette garde, tout ce fichier passerait sur un objet vide.
  assert.ok(
    Object.keys(enumerations).length >= 6,
    `seulement ${Object.keys(enumerations).length} énumérations trouvées`,
  )
})

test('chaque énumération d’état est couverte par la table des sorties', () => {
  const attendues = Object.keys(SORTIES).sort()
  const manquantes = attendues.filter((nom) => !enumerations[nom])
  assert.deepEqual(manquantes, [], `énumérations disparues de la base : ${manquantes.join(', ')}`)
})

test('aucun état n’existe sans sortie déclarée', () => {
  for (const [nom, valeurs] of Object.entries(SORTIES)) {
    const reelles = enumerations[nom] || []
    const nonDeclarees = reelles.filter((v) => !(v in valeurs))
    assert.deepEqual(
      nonDeclarees,
      [],
      `${nom} : état(s) ajouté(s) sans sortie déclarée — ${nonDeclarees.join(', ')}. ` +
        'Déclarer par quelle fonction on en sort, ou pourquoi il est terminal. ' +
        'Trois cul-de-sac sont déjà nés de cet oubli.',
    )
    const fantomes = Object.keys(valeurs).filter((v) => !reelles.includes(v))
    assert.deepEqual(
      fantomes,
      [],
      `${nom} : état(s) déclaré(s) ici mais absent(s) de la base — ${fantomes.join(', ')}`,
    )
  }
})

test('chaque sortie nommée existe encore dans les migrations', () => {
  const definies = new Set(
    [...sql.matchAll(/create or replace function public\.([a-z_]+)\(/g)].map((m) => m[1]),
  )
  for (const [nom, valeurs] of Object.entries(SORTIES)) {
    for (const [etat, sortie] of Object.entries(valeurs)) {
      if (sortie === null) continue
      assert.ok(
        definies.has(sortie),
        `${nom}.${etat} désigne ${sortie}, qui n’existe plus : la garde serait vidée en silence`,
      )
    }
  }
})

test('chaque colonne d’état texte des migrations est couverte par la table des sorties', () => {
  // Même règle de famille que pour les énumérations : une nouvelle table à
  // états (contrainte « <table>_statut_check ») qui n'est pas déclarée ici fait
  // échouer la garde, plutôt que d'y échapper en silence.
  const declarees = new Set(Object.keys(SORTIES_TEXTE))
  const presentes = [...new Set([...sql.matchAll(/constraint ([a-z_]+)_statut_check check \(\s*statut in \(/g)].map((m) => `${m[1]}.statut`))]
  assert.ok(presentes.length >= 3, `seulement ${presentes.length} colonnes d’état texte trouvées`)
  const oubliees = presentes.filter((cle) => !declarees.has(cle))
  assert.deepEqual(oubliees, [], `colonne(s) d’état sans sorties déclarées : ${oubliees.join(', ')}`)
})

test('chaque état texte est déclaré, existe, et sa sortie le traite vraiment', () => {
  for (const [cle, valeurs] of Object.entries(SORTIES_TEXTE)) {
    const reelles = etatsTexte[cle]
    assert.ok(reelles, `${cle} : contrainte d’état introuvable — renommée, la garde serait vidée en silence`)
    const nonDeclarees = reelles.filter((v) => !(v in valeurs))
    assert.deepEqual(nonDeclarees, [], `${cle} : état(s) ajouté(s) sans sortie déclarée — ${nonDeclarees.join(', ')}`)
    const fantomes = Object.keys(valeurs).filter((v) => !reelles.includes(v))
    assert.deepEqual(fantomes, [], `${cle} : état(s) déclaré(s) ici mais absent(s) de la base — ${fantomes.join(', ')}`)
    for (const [etat, sortie] of Object.entries(valeurs)) {
      if (sortie === null) continue
      const corps = corpsDeLaFonction(sortie)
      assert.ok(corps, `${cle}.${etat} désigne ${sortie}, qui n’existe plus`)
      // Plus fort qu'une simple existence : la sortie nommée doit au moins
      // citer l'état dont elle fait sortir.
      assert.match(corps, new RegExp(`'${etat}'`), `${sortie} ne mentionne pas « ${etat} » : ce n’est pas sa sortie`)
    }
  }
})

test('les états déclarés terminaux ne bloquent aucun droit de la personne', () => {
  // Un état terminal est acceptable pour le produit. Il ne doit jamais empêcher
  // l'effacement du compte : c'est l'erreur exacte qu'a commise le refus de
  // suppression face à un envoi figé.
  const controle = sql.slice(
    sql.lastIndexOf('create or replace function public.check_my_account_deletion('),
  )
  const corps = controle.slice(0, controle.indexOf('\n$$;'))
  const etatsBloquants = [...corps.matchAll(/status in \(([^)]*)\)/g)]
    .flatMap((m) => [...m[1].matchAll(/'([a-z_]+)'/g)].map((v) => v[1]))
  assert.deepEqual(
    [...new Set(etatsBloquants)],
    ['queued', 'sending'],
    'les états bloquant l’effacement doivent avoir une sortie : ' +
      'tout autre état bloquant serait un droit RGPD suspendu sans recours',
  )
  assert.equal(SORTIES.job_status.queued, 'claim_delivery_job')
  assert.equal(
    SORTIES.job_status.sending,
    'resolve_uncertain_send',
    'l’état qui refuse l’effacement doit garder une sortie accessible à la personne',
  )
})

test('le refus pour mensuel actif garde sa sortie : la résiliation', () => {
  // Migration 034 : check_my_account_deletion refuse aussi un abonnement qui
  // peut encore prélever. La condition vit dans abonnement_mensuel_vivant, hors
  // de la lecture « status in » du test précédent ; ce refus doit donc prouver
  // ici sa propre sortie, que la personne atteint seule depuis Réglages.
  const controle = corpsDeLaFonction('check_my_account_deletion')
  const vivant = corpsDeLaFonction('abonnement_mensuel_vivant')
  assert.ok(vivant, 'abonnement_mensuel_vivant introuvable')
  assert.match(controle, /public\.abonnement_mensuel_vivant\(uid\)/)
  assert.match(vivant, /and not s\.cancel_at_period_end/, 'une résiliation demandée doit lever le refus')
  assert.match(controle, /Réglages/, 'le refus doit nommer où résilier')
  assert.match(corpsDeLaFonction('upsert_stripe_subscription'), /cancel_at_period_end = excluded\.cancel_at_period_end/)
  assert.ok(
    readdirSync(fileURLToPath(new URL('../functions/', import.meta.url))).includes('stripe-portal'),
    'le portail de résiliation doit exister',
  )
})

test('un lot du soir annulé n’est jamais recréé le même jour, et ses brouillons gardent leur sortie', () => {
  // Revue du 08/10 : supprimé, le lot annulé renaissait à l'heure suivante
  // (prepare_auto_batches ne regarde que « un lot automatique aujourd'hui ? »)
  // et partait à 18 h. Il reste désormais, clos, et libère ses brouillons,
  // qui sortent toujours par approve_send_batch.
  const annuler = corpsDeLaFonction('cancel_auto_batch')
  assert.ok(annuler, 'cancel_auto_batch introuvable')
  assert.doesNotMatch(annuler, /delete from public\.send_batches/, 'le lot annulé ne doit plus disparaître')
  assert.match(annuler, /set status = 'interrupted', interrupted_at = now\(\)/)
  assert.match(annuler, /delete from public\.batch_items where batch_id = annule/)
  const matin = corpsDeLaFonction('prepare_auto_batches')
  assert.match(matin, /b\.origine = 'auto'\s+and timezone\('Europe\/Paris', b\.part_le\)::date = paris::date/, 'la garde du jour compte le lot annulé')
  assert.doesNotMatch(matin, /b\.status/, 'quel que soit son état')
  assert.equal(SORTIES.batch_status.interrupted, null)
  assert.equal(SORTIES.application_status.draft, 'approve_send_batch')
})

test('un lot interrompu garde une sortie pour ses candidatures jamais parties', () => {
  // Constat du 2 octobre 2026 : un lot « interrompu » s'affichait sans rien à
  // faire. Ses candidatures annulées n'en sortaient qu'une à une, depuis la
  // carte de chaque entreprise. relancer_lot est la sortie au niveau du lot ;
  // elle doit rester branchée sur les deux portes existantes (aucune règle
  // d'envoi recopiée) et ne jamais reprendre un envoi parti ou douteux.
  const relance = corpsDeLaFonction('relancer_lot')
  const reprenables = corpsDeLaFonction('candidatures_relancables')
  assert.ok(relance, 'relancer_lot introuvable')
  assert.ok(reprenables, 'candidatures_relancables introuvable')
  assert.match(relance, /lot\.status <> 'interrupted'/)
  assert.match(relance, /public\.candidatures_relancables\(/)
  assert.match(relance, /perform public\.resume_applications\(retenues\)/, 'la reprise doit passer par resume_applications')
  assert.match(relance, /public\.approve_send_batch\(retenues\)/, 'la validation doit passer par approve_send_batch')
  assert.doesNotMatch(relance, /insert into public\.(delivery_jobs|batch_items)/, 'relancer_lot ne met rien en file elle-même')
  for (const garde of [
    /b\.status = 'interrupted'/,
    /a\.status = 'cancelled'/,
    /job\.status = 'cancelled'/,
    /job\.attempt_count = 0/,
    /a\.sent_at is null/,
    /a\.gmail_message_id is null/,
    /a\.uncertain_send_at is null/,
    /job\.reconciliation is null/,
  ]) {
    assert.match(reprenables, garde, `candidatures_relancables a perdu la garde ${garde}`)
  }
  // La sortie déclarée des états annulés reste resume_applications : la relance
  // l'appelle, elle ne la remplace pas.
  assert.equal(SORTIES.job_status.cancelled, 'resume_applications')
  assert.equal(SORTIES.application_status.cancelled, 'resume_applications')
})
