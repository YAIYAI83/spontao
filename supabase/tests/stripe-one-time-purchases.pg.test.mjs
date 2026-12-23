import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')
const migration = readFileSync(new URL('../migrations/202609290024_stripe_one_time_purchases.sql', import.meta.url), 'utf8')
const rapport = readFileSync(new URL('../rapports/achats-stripe-hebdomadaires.sql', import.meta.url), 'utf8')
const user = '00000000-0000-4000-8000-000000000001'
const intent = '00000000-0000-4000-8000-000000000002'
const autreIntent = '00000000-0000-4000-8000-000000000003'

test('un paiement Stripe validé attribue un seul droit, même si le webhook revient', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as
        $$ select '00000000-0000-4000-8000-000000000001'::uuid $$;
      create function public.export_my_data() returns jsonb
        language sql security definer as $$ select '{"compte":{"ok":true}}'::jsonb $$;
      create table public.pack_entitlements (
        id uuid primary key default gen_random_uuid(),
        user_id uuid not null references auth.users(id) on delete cascade,
        payment_reference text unique,
        credits_total integer not null,
        credits_used integer not null default 0,
        starts_at timestamptz not null,
        expires_at timestamptz not null,
        formule text
      );
    `)
    await db.exec(migration)
    await db.query('insert into auth.users(id) values ($1)', [user])
    const reservationArgs = [user, 'saison', 'price_Saison123', 450, 90, 2990, 'eur', false]
    const reserve = () => db.query(
      'select public.reserve_stripe_checkout_intent($1,$2,$3,$4,$5,$6,$7,$8) as id', reservationArgs)
    const premiereReservation = (await reserve()).rows[0].id
    await assert.rejects(reserve(), /stripe_checkout_already_open/)
    assert.equal((await db.query('select public.abandon_stripe_checkout_intent($1) as ok',
      [premiereReservation])).rows[0].ok, true)
    assert.equal((await db.query('select public.abandon_stripe_checkout_intent($1) as ok',
      [premiereReservation])).rows[0].ok, false)
    await db.query(`insert into public.stripe_checkout_intents
      (id, user_id, formule, stripe_price_id, credits_total, valid_days, amount_cents, currency, livemode)
      values ($1, $2, 'saison', 'price_Saison123', 450, 90, 2990, 'eur', false)`, [intent, user])

    const args = [intent, 'cs_test_Session123', 'evt_Test123', 'price_Saison123', 2990, 'eur', false]
    await assert.rejects(db.query('select public.grant_stripe_one_time_purchase($1,$2,$3,$4,$5,$6,$7)',
      [intent, args[1], args[2], args[3], 1, 'eur', false]), /stripe_purchase_mismatch/)
    await assert.rejects(db.query('select public.grant_stripe_one_time_purchase($1,$2,$3,$4,$5,$6,$7)',
      [intent, args[1], args[2], 'price_Autre', 2990, 'eur', false]), /stripe_purchase_mismatch/)

    const premier = await db.query('select public.grant_stripe_one_time_purchase($1,$2,$3,$4,$5,$6,$7) as achat', args)
    assert.equal(premier.rows[0].achat.granted, true)
    const doublon = await db.query('select public.grant_stripe_one_time_purchase($1,$2,$3,$4,$5,$6,$7) as achat',
      [intent, args[1], 'evt_Autre123', args[3], 2990, 'eur', false])
    assert.equal(doublon.rows[0].achat.granted, false)
    assert.equal(doublon.rows[0].achat.packId, premier.rows[0].achat.packId)
    const droits = await db.query('select payment_reference,credits_total,formule,expires_at > starts_at as valide from public.pack_entitlements')
    assert.deepEqual(droits.rows, [{ payment_reference: args[1], credits_total: 450, formule: 'saison', valide: true }])
    const achats = await db.query('select count(*)::integer as n from public.stripe_checkout_intents where paid_at is not null')
    assert.equal(achats.rows[0].n, 1)
    const metrique = await db.exec(rapport)
    assert.equal(metrique[0].rows[0].achats_confirmes_et_credites, 1)
    assert.equal(metrique[0].rows[0].total_brut_centimes_eur, 2990)
    const exportCompte = await db.query('select public.export_my_data() as donnees')
    assert.equal(exportCompte.rows[0].donnees.compte.ok, true)
    assert.equal(exportCompte.rows[0].donnees.achats_stripe.length, 2)
    assert.equal(exportCompte.rows[0].donnees.achats_stripe.find((achat) => achat.paid_at)?.stripe_session_id, args[1])
    assert.equal(exportCompte.rows[0].donnees.achats_stripe[0].user_id, undefined)

    await db.query(`insert into public.stripe_checkout_intents
      (id, user_id, formule, stripe_price_id, credits_total, valid_days, amount_cents, currency, livemode)
      values ($1, $2, 'saison', 'price_Saison123', 450, 90, 2990, 'eur', false)`, [autreIntent, user])
    await assert.rejects(db.query('select public.grant_stripe_one_time_purchase($1,$2,$3,$4,$5,$6,$7)',
      [autreIntent, args[1], 'evt_Autre123', args[3], 2990, 'eur', false]), /duplicate key/)
    assert.equal((await db.query('select count(*)::integer as n from public.pack_entitlements')).rows[0].n, 1)

    const droitsFonction = await db.query(`select
      has_function_privilege('anon', 'public.grant_stripe_one_time_purchase(uuid,text,text,text,integer,text,boolean)', 'EXECUTE') as anon,
      has_function_privilege('authenticated', 'public.grant_stripe_one_time_purchase(uuid,text,text,text,integer,text,boolean)', 'EXECUTE') as candidat,
      has_function_privilege('service_role', 'public.grant_stripe_one_time_purchase(uuid,text,text,text,integer,text,boolean)', 'EXECUTE') as serveur`)
    assert.deepEqual(droitsFonction.rows[0], { anon: false, candidat: false, serveur: true })
    const droitsReservation = await db.query(`select
      has_function_privilege('anon', 'public.reserve_stripe_checkout_intent(uuid,text,text,integer,integer,integer,text,boolean)', 'EXECUTE') as anon,
      has_function_privilege('authenticated', 'public.reserve_stripe_checkout_intent(uuid,text,text,integer,integer,integer,text,boolean)', 'EXECUTE') as candidat,
      has_function_privilege('service_role', 'public.reserve_stripe_checkout_intent(uuid,text,text,integer,integer,integer,text,boolean)', 'EXECUTE') as serveur`)
    assert.deepEqual(droitsReservation.rows[0], { anon: false, candidat: false, serveur: true })
    const droitsExport = await db.query(`select
      has_function_privilege('anon', 'public.export_my_data()', 'EXECUTE') as anon,
      has_function_privilege('authenticated', 'public.export_my_data()', 'EXECUTE') as candidat,
      has_function_privilege('authenticated', 'public.export_my_data_before_stripe()', 'EXECUTE') as ancien`)
    assert.deepEqual(droitsExport.rows[0], { anon: false, candidat: true, ancien: false })
    await assert.rejects(reserve(), /stripe_checkout_already_open/)
    await assert.rejects(db.query(`insert into public.stripe_checkout_intents
      (user_id, formule, stripe_price_id, credits_total, valid_days, amount_cents, currency, livemode)
      values ($1, 'saison', 'price_Saison123', 450, 90, 2990, 'eur', false)`, [user]), /duplicate key/)
    await db.query(`update public.stripe_checkout_intents
      set created_at = now() - interval '91 seconds' where id = $1`, [autreIntent])
    const intentionOuverte = (await reserve()).rows[0].id
    const ancienne = await db.query('select closed_reason from public.stripe_checkout_intents where id = $1', [autreIntent])
    assert.equal(ancienne.rows[0].closed_reason, 'abandoned')
    const rattache = await db.query('select public.attach_stripe_checkout_session($1,$2) as resultat',
      [intentionOuverte, 'cs_test_EnCours123'])
    assert.equal(rattache.rows[0].resultat, true)
    await assert.rejects(db.query('delete from auth.users where id = $1', [user]), /Un paiement est encore en cours/)
    const cloture = await db.query('select public.close_stripe_checkout_intent($1,$2,$3) as resultat',
      [intentionOuverte, 'cs_test_EnCours123', 'expired'])
    assert.equal(cloture.rows[0].resultat, true)
    await assert.rejects(db.query('select public.grant_stripe_one_time_purchase($1,$2,$3,$4,$5,$6,$7)',
      [intentionOuverte, 'cs_test_EnCours123', 'evt_Tardif123', 'price_Saison123', 2990, 'eur', false]),
    /stripe_intent_closed/)
    const autreCloture = await db.query('select public.close_stripe_checkout_intent($1,$2,$3) as resultat',
      [intent, args[1], 'expired'])
    assert.equal(autreCloture.rows[0].resultat, false)
    await db.query('delete from auth.users where id = $1', [user])
    assert.equal((await db.query('select count(*)::integer as n from public.stripe_checkout_intents')).rows[0].n, 0)
    assert.equal((await db.query('select count(*)::integer as n from public.pack_entitlements')).rows[0].n, 0)
  } finally {
    await db.close()
  }
})
