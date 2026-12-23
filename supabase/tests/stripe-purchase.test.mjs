import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ABONNEMENTS, chargerOffresStripe, comptesDeTest, consentementRecueilli, estSessionSpontaneo, lireAbonnement, lireFacture, TEXTE_EXECUTION_IMMEDIATE, verifierAbonnementCheckout, verifierAchatStripe, verifierClotureStripe, classerCheckoutAvantEffacement } from '../functions/_shared/stripe-purchase.mjs'
import { readFileSync } from 'node:fs'

const intent = {
  id: '00000000-0000-4000-8000-000000000001',
  stripe_price_id: 'price_Saison123',
  amount_cents: 2990,
  currency: 'eur',
  livemode: false,
  stripe_session_id: null,
}
const session = {
  id: 'cs_test_Session123', object: 'checkout.session',
  client_reference_id: intent.id, mode: 'payment', status: 'complete',
  payment_status: 'paid', currency: 'eur', amount_total: 2990,
  livemode: false,
}
const items = {
  data: [{ quantity: 1, currency: 'eur', amount_total: 2990,
    price: { id: intent.stripe_price_id, type: 'one_time', recurring: null } }],
  has_more: false,
}
const event = {
  id: 'evt_Test123', type: 'checkout.session.completed', livemode: false,
  data: { object: { object: 'checkout.session', id: session.id, payment_status: 'paid' } },
}

function verifier(changements = {}) {
  return verifierAchatStripe({ event, session, items, intent, livemode: false, ...changements })
}

test('offres : configuration serveur explicite, mensuel seulement en abonnement, jamais de doublon', () => {
  const offres = chargerOffresStripe(JSON.stringify([
    { id: 'saison', priceId: 'price_Saison123', credits: 450, validDays: 90, amountCents: 2990, currency: 'eur' },
  ]))
  assert.equal(offres[0].credits, 450)
  assert.equal(offres[0].mode, 'payment')
  assert.throws(() => chargerOffresStripe(''), /stripe_offers_invalid/)
  assert.throws(() => chargerOffresStripe(JSON.stringify([{ ...offres[0], id: 'mensuel' }])), /stripe_offers_invalid/)
  assert.throws(() => chargerOffresStripe(JSON.stringify([{ ...offres[0], mode: 'subscription' }])), /stripe_offers_invalid/)
  const mensuel = chargerOffresStripe(JSON.stringify([
    { id: 'mensuel', mode: 'subscription', priceId: 'price_Mensuel1', credits: 150, validDays: 31, amountCents: 1490, currency: 'eur' },
  ]))
  assert.equal(mensuel[0].mode, 'subscription')
  const trois = chargerOffresStripe(JSON.stringify([
    { id: 'essentiel', mode: 'subscription', priceId: 'price_Essentiel1', credits: 50, validDays: 31, amountCents: 990, currency: 'eur' },
    { id: 'pro', mode: 'subscription', priceId: 'price_Pro1', credits: 150, validDays: 31, amountCents: 1990, currency: 'eur' },
    { id: 'premium', mode: 'subscription', priceId: 'price_Premium1', credits: 300, validDays: 31, amountCents: 2990, currency: 'eur' },
  ]))
  assert.deepEqual(trois.map((o) => o.mode), ['subscription', 'subscription', 'subscription'])
  assert.throws(() => chargerOffresStripe(JSON.stringify([{ ...trois[0], mode: 'payment' }])), /stripe_offers_invalid/)
  assert.throws(() => chargerOffresStripe(JSON.stringify([...offres, offres[0]])), /stripe_offers_invalid/)
  assert.throws(() => chargerOffresStripe(JSON.stringify([{ ...offres[0], amountCents: 0 }])), /stripe_offers_invalid/)
})

test('accepte uniquement une session ponctuelle payée pour l’intention locale', () => {
  assert.deepEqual(verifier(), {
    _intent_id: intent.id,
    _session_id: session.id,
    _event_id: event.id,
    _price_id: intent.stripe_price_id,
    _amount_cents: 2990,
    _currency: 'eur',
    _livemode: false,
  })
  assert.equal(verifier({ event: { ...event, type: 'checkout.session.async_payment_succeeded' } })._session_id, session.id)
})

test('refuse une session terminée mais non payée, ou un abonnement', () => {
  assert.throws(() => verifier({ session: { ...session, payment_status: 'unpaid' } }), /stripe_purchase_mismatch/)
  assert.throws(() => verifier({ session: { ...session, status: 'open' } }), /stripe_purchase_mismatch/)
  assert.throws(() => verifier({ session: { ...session, mode: 'subscription' } }), /stripe_purchase_mismatch/)
  assert.throws(() => verifier({ items: { ...items, data: [{ ...items.data[0], price: { ...items.data[0].price, recurring: { interval: 'month' } } }] } }), /stripe_purchase_mismatch/)
})

test('refuse un autre compte, prix, montant, devise, quantité ou environnement', () => {
  assert.throws(() => verifier({ session: { ...session, client_reference_id: '00000000-0000-4000-8000-000000000002' } }), /stripe_purchase_mismatch/)
  assert.throws(() => verifier({ items: { ...items, data: [{ ...items.data[0], price: { ...items.data[0].price, id: 'price_Autre' } }] } }), /stripe_purchase_mismatch/)
  assert.throws(() => verifier({ session: { ...session, amount_total: 1 } }), /stripe_purchase_mismatch/)
  assert.throws(() => verifier({ session: { ...session, currency: 'usd' } }), /stripe_purchase_mismatch/)
  assert.throws(() => verifier({ items: { ...items, data: [{ ...items.data[0], quantity: 2 }] } }), /stripe_purchase_mismatch/)
  assert.throws(() => verifier({ items: { ...items, has_more: true } }), /stripe_purchase_mismatch/)
  assert.throws(() => verifier({ event: { ...event, livemode: true } }), /stripe_purchase_mismatch/)
  assert.throws(() => verifier({ event: { ...event, account: 'acct_autre' } }), /stripe_purchase_mismatch/)
  assert.throws(() => verifier({ intent: { ...intent, stripe_session_id: 'cs_test_Autre' } }), /stripe_purchase_mismatch/)
})

test('ne clôture qu’une session Stripe réellement expirée ou un paiement différé échoué', () => {
  const expiree = {
    event: { ...event, type: 'checkout.session.expired' },
    session: { ...session, status: 'expired', payment_status: 'unpaid' },
    intent, livemode: false,
  }
  assert.equal(verifierClotureStripe(expiree)._reason, 'expired')
  assert.throws(() => verifierClotureStripe({ ...expiree, session }), /stripe_closure_mismatch/)
  const echec = {
    ...expiree,
    event: { ...event, type: 'checkout.session.async_payment_failed' },
    session: { ...session, payment_status: 'unpaid' },
  }
  assert.equal(verifierClotureStripe(echec)._reason, 'async_failed')
  assert.throws(() => verifierClotureStripe({ ...echec, session }), /stripe_closure_mismatch/)
  assert.throws(() => verifierClotureStripe({ ...echec, intent: { ...intent, stripe_session_id: 'cs_test_Autre' } }), /stripe_closure_mismatch/)
})

test('la suppression expire une page ouverte et attend un paiement déjà commencé', () => {
  const rattachee = { ...intent, stripe_session_id: session.id }
  assert.equal(classerCheckoutAvantEffacement({ ...session, status: 'open', payment_status: 'unpaid' }, rattachee, false), 'expirer')
  assert.equal(classerCheckoutAvantEffacement({ ...session, status: 'expired', payment_status: 'unpaid' }, rattachee, false), 'clore')
  assert.equal(classerCheckoutAvantEffacement(session, rattachee, false), 'attendre_paiement')
  assert.throws(() => classerCheckoutAvantEffacement(session, { ...rattachee, stripe_session_id: 'cs_test_Autre' }, false), /stripe_session_mismatch/)
})

test('mode test : seuls les comptes listés peuvent payer, une liste douteuse n’autorise personne', () => {
  const a = '0d6e2d84-ecb6-4de1-933e-60e420bf8af0'
  const b = '11111111-1111-4111-8111-111111111111'
  assert.deepEqual([...comptesDeTest(` ${a} , ${b} `)], [a, b])
  assert.equal(comptesDeTest('').size, 0)
  assert.equal(comptesDeTest(undefined).size, 0)
  assert.equal(comptesDeTest(`${a},*`).size, 0)
  assert.equal(comptesDeTest(`${a};${b}`).size, 0)
})

test('le webhook ignore une session Stripe d’une autre activité du compte', () => {
  assert.equal(estSessionSpontaneo({ client_reference_id: '0d6e2d84-ecb6-4de1-933e-60e420bf8af0' }), true)
  assert.equal(estSessionSpontaneo({ client_reference_id: null }), false)
  assert.equal(estSessionSpontaneo({ client_reference_id: 'commande-42' }), false)
  assert.equal(estSessionSpontaneo(undefined), false)
})

test('la case Stripe ne porte que sur les CGV ; l’accès immédiat est une case distincte de Spontao', async () => {
  const checkout = readFileSync(new URL('../functions/stripe-checkout/index.ts', import.meta.url), 'utf8')
  assert.ok(checkout.includes("'consent_collection[terms_of_service]': 'required'"))
  const message = /'custom_text\[terms_of_service_acceptance\]\[message\]':\s*`([^`]*)`/.exec(checkout)?.[1]
  assert.ok(message, 'texte de la case Stripe introuvable')
  assert.match(message, /conditions de vente/)
  // Fusionnée avec l'acceptation des CGV, la demande expresse (L221-25) n'était
  // qu'un effet de cette acceptation, et le texte cité par les CGV ne
  // correspondait à aucune case vue.
  assert.equal(message.includes('TEXTE_EXECUTION_IMMEDIATE') || message.includes('accès immédiat'), false)
  // La base garde toujours le texte exact avec sa date.
  assert.match(checkout, /_consentement: TEXTE_EXECUTION_IMMEDIATE/)
  assert.ok(TEXTE_EXECUTION_IMMEDIATE.startsWith('Je demande l’accès immédiat'))

  // Le texte affiché sur Spontao est mot pour mot celui que la base garde.
  const { TEXTE_ACCES_IMMEDIAT } = await import('../../site/src/donnees/liens.js')
  assert.equal(TEXTE_ACCES_IMMEDIAT, TEXTE_EXECUTION_IMMEDIATE)

  // Chaque écran d'achat porte la case, jamais cochée d'avance, et n'envoie
  // la demande que si elle l'est.
  for (const [chemin, idCase] of [
    ['../../site/src/composants/Prix.astro', 'prix-acces-immediat'],
    ['../../site/src/pages/app/reglages.astro', 'achat-acces-immediat'],
  ]) {
    const page = readFileSync(new URL(chemin, import.meta.url), 'utf8')
    const balise = new RegExp(`<input type="checkbox" id="${idCase}"\\s*/>`).exec(page)?.[0]
    assert.ok(balise, `${chemin} : case d’accès immédiat absente`)
    assert.equal(/checked/.test(balise), false, `${chemin} : la case ne doit pas être cochée d’avance`)
    assert.match(page, /\{TEXTE_ACCES_IMMEDIAT\}/, `${chemin} : libellé exact attendu`)
    assert.equal(page.includes('executionImmediate: true'), false, `${chemin} : la demande doit venir de la case`)
    assert.match(page, /executionImmediate: caseAcces\.checked/)
  }

  // Les CGV citent le libellé exact de la case.
  const cgv = readFileSync(new URL('../../site/src/pages/cgv.astro', import.meta.url), 'utf8')
  assert.match(cgv, /«&#160;\{TEXTE_ACCES_IMMEDIAT\}&#160;»/)
})

test('pas de pass sans la case cochée sur Stripe', () => {
  assert.equal(consentementRecueilli({ consent_collection: { terms_of_service: 'required' }, consent: { terms_of_service: 'accepted' } }), true)
  assert.equal(consentementRecueilli({ consent_collection: { terms_of_service: 'required' }, consent: null }), false)
  assert.equal(consentementRecueilli({ consent_collection: { terms_of_service: 'none' } }), false)
  // Sessions antérieures, sans aucune collecte : la case était alors dans Réglages.
  assert.equal(consentementRecueilli({ consent_collection: null }), true)
  assert.equal(consentementRecueilli({}), true)
})

test('abonnement : la page payée clôt l’intention mensuelle, rien d’autre', () => {
  const intention = { id: '00000000-0000-4000-8000-000000000007', formule: 'mensuel', livemode: false, stripe_session_id: null }
  const page = {
    id: 'cs_test_Abo1', object: 'checkout.session', mode: 'subscription', status: 'complete',
    payment_status: 'paid', client_reference_id: intention.id, livemode: false, subscription: 'sub_Abo1',
  }
  const evt = { id: 'evt_Abo1', type: 'checkout.session.completed', livemode: false, data: { object: { id: page.id } } }
  const ok = (e = evt, s = page, i = intention) => verifierAbonnementCheckout({ event: e, session: s, intent: i, livemode: false })
  assert.deepEqual(ok(), { _intent_id: intention.id, _session_id: page.id, _event_id: 'evt_Abo1', _livemode: false })
  assert.throws(() => ok(evt, { ...page, mode: 'payment' }), /stripe_subscription_mismatch/)
  for (const formule of ABONNEMENTS) assert.ok(ok(evt, page, { ...intention, formule }), formule)
  assert.throws(() => ok(evt, page, { ...intention, formule: 'saison' }), /stripe_subscription_mismatch/)
  assert.throws(() => ok(evt, { ...page, subscription: null }), /stripe_subscription_mismatch/)
  assert.throws(() => ok(evt, { ...page, payment_status: 'unpaid' }), /stripe_subscription_mismatch/)
})

test('abonnement et facture relus chez Stripe, dans les deux formes de l’API', () => {
  const meta = { spontaneo_user_id: '00000000-0000-4000-8000-000000000001', spontaneo_intent_id: '00000000-0000-4000-8000-000000000007' }
  const ancien = { object: 'subscription', id: 'sub_A1', customer: 'cus_C1', livemode: false, status: 'active', cancel_at_period_end: false, current_period_end: 1800000000, metadata: meta }
  const nouveau = { ...ancien, current_period_end: undefined, customer: { id: 'cus_C1' }, items: { data: [{ current_period_end: 1800000000 }] } }
  for (const a of [ancien, nouveau]) {
    const lu = lireAbonnement(a)
    assert.equal(lu._customer_id, 'cus_C1')
    assert.equal(lu._current_period_end, new Date(1800000000 * 1000).toISOString())
  }
  assert.equal(lireAbonnement({ ...ancien, metadata: {} }), null)
  // Résiliation par le portail récent : fin programmée, drapeau historique à faux.
  assert.equal(lireAbonnement(ancien)._cancel_at_period_end, false)
  assert.equal(lireAbonnement({ ...nouveau, cancel_at: 1800000000 })._cancel_at_period_end, true)
  assert.equal(lireAbonnement({ ...ancien, cancel_at_period_end: true })._cancel_at_period_end, true)

  const facture = { object: 'invoice', id: 'in_F1', status: 'paid', livemode: false, lines: { data: [{ period: { end: 1800000000 } }] } }
  assert.equal(lireFacture({ ...facture, subscription: 'sub_A1' }).abonnementId, 'sub_A1')
  assert.equal(lireFacture({ ...facture, parent: { subscription_details: { subscription: 'sub_A1' } } }).abonnementId, 'sub_A1')
  assert.equal(lireFacture({ ...facture, status: 'open', subscription: 'sub_A1' }), null)
  assert.equal(lireFacture(facture), null)
})
