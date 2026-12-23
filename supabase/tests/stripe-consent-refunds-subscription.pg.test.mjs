import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')
const lire = (nom) => readFileSync(new URL(`../migrations/${nom}`, import.meta.url), 'utf8')
const m024 = lire('202609290024_stripe_one_time_purchases.sql')
const m028 = lire('202609300028_stripe_consent_refunds_subscription.sql')
const m029 = lire('202609300029_subscription_per_mode.sql')

const user = '00000000-0000-4000-8000-000000000001'
const autre = '00000000-0000-4000-8000-000000000009'
const ACCORD = 'Je demande l’accès immédiat à mes adresses. Si je me rétracte dans les 14 jours, je paierai la part déjà utilisée.'

async function base() {
  const db = new PGlite()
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
      formule text,
      check (expires_at > starts_at)
    );
  `)
  await db.exec(m024)
  await db.exec(m028)
  await db.exec(m029)
  await db.query('insert into auth.users(id) values ($1), ($2)', [user, autre])
  return db
}

const reserver = (db, formule, consentement, compte = user) => db.query(
  'select public.reserve_stripe_checkout_intent($1,$2,$3,$4,$5,$6,$7,$8,$9) as id',
  [compte, formule, formule === 'mensuel' ? 'price_Mensuel1' : 'price_Saison123',
    formule === 'mensuel' ? 150 : 450, formule === 'mensuel' ? 31 : 92,
    formule === 'mensuel' ? 1490 : 2990, 'eur', false, consentement])

test('aucune page de paiement sans demande d’exécution immédiate, gardée mot pour mot', async () => {
  const db = await base()
  try {
    await assert.rejects(reserver(db, 'saison', ''), /stripe_consent_required/)
    await assert.rejects(reserver(db, 'saison', null), /stripe_consent_required/)
    const id = (await reserver(db, 'saison', ACCORD)).rows[0].id
    const ligne = (await db.query(
      'select execution_immediate_texte, execution_immediate_at from public.stripe_checkout_intents where id = $1', [id])).rows[0]
    assert.equal(ligne.execution_immediate_texte, ACCORD)
    assert.ok(ligne.execution_immediate_at)
  } finally { await db.close() }
})

test('un remboursement retire les adresses restantes une seule fois, les adresses trouvées restent', async () => {
  const db = await base()
  try {
    const id = (await reserver(db, 'saison', ACCORD)).rows[0].id
    await db.query('select public.grant_stripe_one_time_purchase($1,$2,$3,$4,$5,$6,$7)',
      [id, 'cs_test_Session1', 'evt_Paye1', 'price_Saison123', 2990, 'eur', false])
    await db.query("update public.pack_entitlements set credits_used = 12, starts_at = now() - interval '1 day'")

    await assert.rejects(db.query("select public.revoke_stripe_pack('cs_live_Session1','evt_R1','refund',false)"),
      /stripe_reference_invalid/)
    await assert.rejects(db.query("select public.revoke_stripe_pack('cs_test_Inconnue','evt_R1','refund',false)"),
      /stripe_pack_not_found/)

    const retrait = (await db.query(
      "select public.revoke_stripe_pack('cs_test_Session1','evt_R1','refund',false) as r")).rows[0].r
    assert.equal(retrait.revoked, true)
    assert.equal(retrait.adressesRetirees, 438)
    const droit = (await db.query(
      'select expires_at <= now() as expire, revoked_reason, credits_used from public.pack_entitlements')).rows[0]
    assert.deepEqual(droit, { expire: true, revoked_reason: 'refund', credits_used: 12 })

    const rejoue = (await db.query(
      "select public.revoke_stripe_pack('cs_test_Session1','evt_R1','refund',false) as r")).rows[0].r
    assert.equal(rejoue.revoked, false)
    const litige = (await db.query(
      "select public.revoke_stripe_pack('cs_test_Session1','evt_L1','dispute',false) as r")).rows[0].r
    assert.equal(litige.revoked, true)
    assert.equal((await db.query('select revoked_reason from public.pack_entitlements')).rows[0].revoked_reason, 'refund')
    assert.equal((await db.query('select count(*)::int as n from public.stripe_payment_reversals')).rows[0].n, 2)
  } finally { await db.close() }
})

test('le mensuel : une période payée donne un droit unique, un seul abonnement vivant, pas d’effacement sans résiliation', async () => {
  const db = await base()
  try {
    const intent = (await reserver(db, 'mensuel', ACCORD)).rows[0].id
    await db.query("select public.attach_stripe_checkout_session($1, 'cs_test_Abo1')", [intent])
    const fin = "now() + interval '30 days'"

    await assert.rejects(db.query(
      `select public.upsert_stripe_subscription('sub_Abo1',$1,'cus_Client1',$2,false,'active',false,${fin})`,
      [autre, intent]), /stripe_subscription_mismatch/)
    await assert.rejects(db.query(
      `select public.upsert_stripe_subscription('sub_Abo1',$1,'cus_Client1',$2,true,'active',false,${fin})`,
      [user, intent]), /stripe_subscription_mismatch/)
    await db.query(
      `select public.upsert_stripe_subscription('sub_Abo1',$1,'cus_Client1',$2,false,'active',false,${fin})`,
      [user, intent])

    assert.equal((await db.query(
      "select public.complete_stripe_subscription_checkout($1,'cs_test_Abo1','evt_Abo1',false) as ok", [intent])).rows[0].ok, true)
    assert.equal((await db.query(
      "select public.complete_stripe_subscription_checkout($1,'cs_test_Abo1','evt_Abo1',false) as ok", [intent])).rows[0].ok, false)

    const periode = () => db.query(
      `select public.grant_stripe_subscription_period('in_Facture1','sub_Abo1',$1,false,150,${fin}) as r`, [user])
    assert.equal((await periode()).rows[0].r.granted, true)
    assert.equal((await periode()).rows[0].r.granted, false)
    assert.deepEqual((await db.query(
      "select formule, credits_total, payment_reference from public.pack_entitlements")).rows,
      [{ formule: 'mensuel', credits_total: 150, payment_reference: 'in_Facture1' }])
    await assert.rejects(db.query(
      "select public.grant_stripe_subscription_period('in_Facture2','sub_Abo1',$1,false,150,now() + interval '90 days')",
      [user]), /stripe_period_invalid/)

    await assert.rejects(reserver(db, 'mensuel', ACCORD), /stripe_subscription_already_active/)
    // Un abonnement de test n'empêche pas le vrai.
    const reel = await db.query(
      'select public.reserve_stripe_checkout_intent($1,$2,$3,$4,$5,$6,$7,$8,$9) as id',
      [user, 'mensuel', 'price_MensuelReel', 150, 31, 1490, 'eur', true, ACCORD])
    assert.ok(reel.rows[0].id)
    await db.query('select public.abandon_stripe_checkout_intent($1)', [reel.rows[0].id])
    await assert.rejects(db.query('delete from auth.users where id = $1', [user]), /résilie-le/)

    await db.query(
      `select public.upsert_stripe_subscription('sub_Abo1',$1,'cus_Client1',$2,false,'active',true,${fin})`,
      [user, intent])
    const facture = (await db.query(
      "select public.revoke_stripe_pack('in_Facture1','evt_Rembourse1','refund',false) as r")).rows[0].r
    assert.equal(facture.revoked, true)
    await db.query('delete from auth.users where id = $1', [user])
    assert.equal((await db.query('select count(*)::int as n from public.stripe_subscriptions')).rows[0].n, 0)
  } finally { await db.close() }
})
