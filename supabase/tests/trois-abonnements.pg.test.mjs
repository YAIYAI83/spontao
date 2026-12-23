import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { formules } from '../../site/src/donnees/liens.js'
import { conseilFormule } from '../../site/src/lib/conseil-formule.js'

// Migration 044 : Essentiel, Pro et Premium. Chaque facture donne la formule et
// le nombre d'adresses de l'achat d'origine, on change de formule après avoir
// résilié, et ce qui a été acheté avant garde ses règles.
const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')
const lire = (nom) => readFileSync(new URL(`../migrations/${nom}`, import.meta.url), 'utf8')

const ACCORD = 'Je demande l’accès immédiat à mes adresses. Si je me rétracte dans les 14 jours, je paierai la part déjà utilisée.'
const VENTE = {
  essentiel: ['price_Essentiel1', 50, 990],
  pro: ['price_Pro1', 150, 1990],
  premium: ['price_Premium1', 300, 2990],
}
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const val = async (db, sql, params = []) => Object.values((await db.query(sql, params)).rows[0])[0]
const FIN = "now() + interval '30 days'"

async function base() {
  const db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create function public.export_my_data() returns jsonb language sql security definer as $$ select '{}'::jsonb $$;
    create table public.gmail_connections(user_id uuid, revoked_at timestamptz);
    create table public.pack_entitlements (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references auth.users(id) on delete cascade,
      payment_reference text unique,
      credits_total integer not null, credits_used integer not null default 0,
      starts_at timestamptz not null, expires_at timestamptz not null,
      formule text check (formule in ('gratuit', 'mensuel', 'saison', 'annee')),
      check (expires_at > starts_at)
    );
  `)
  for (const m of ['202609290024_stripe_one_time_purchases.sql', '202609300028_stripe_consent_refunds_subscription.sql',
    '202609300029_subscription_per_mode.sql', '202612230044_trois_abonnements.sql']) await db.exec(lire(m))
  return db
}

const compte = async (db, n) => { await db.query('insert into auth.users(id) values ($1)', [id(n)]); return id(n) }
const reserver = (db, uid, formule) => val(db,
  'select public.reserve_stripe_checkout_intent($1,$2,$3,$4,31,$5,$6,false,$7)',
  [uid, formule, VENTE[formule][0], VENTE[formule][1], VENTE[formule][2], 'eur', ACCORD])
const abonner = (db, uid, intent, n, { resilie = false } = {}) => db.query(
  `select public.upsert_stripe_subscription($1,$2,$3,$4,false,'active',$5,${FIN})`,
  [`sub_Abo${n}`, uid, `cus_Client${n}`, intent, resilie])
const clore = (db, intent, n) => db.query(
  "select public.complete_stripe_subscription_checkout($1,$2,$3,false)", [intent, `cs_test_Abo${n}`, `evt_Abo${n}`])
const facturer = (db, uid, n, credits, facture = `in_Facture${n}`) => val(db,
  `select public.grant_stripe_subscription_period($1,$2,$3,false,$4,${FIN})`, [facture, `sub_Abo${n}`, uid, credits])

test('chaque formule affichée donne en base ses adresses, son plafond et son mode automatique', async () => {
  const db = await base()
  try {
    for (const [i, formule] of formules.entries()) {
      const uid = await compte(db, i + 1)
      await db.query('insert into gmail_connections values ($1, null)', [uid])
      const intent = await reserver(db, uid, formule.id)
      await abonner(db, uid, intent, i + 1)
      await clore(db, intent, i + 1)
      const credits = VENTE[formule.id][1]
      assert.ok(formule.details[0].startsWith(`${credits} adresses`), formule.id)
      assert.equal(formule.prix, `${(VENTE[formule.id][2] / 100).toFixed(2).replace('.', ',')} €`)
      const parAdresse = (VENTE[formule.id][2] / 100 / credits).toFixed(2).replace('.', ',')
      assert.equal(formule.parAdresse, `soit ${parAdresse} € par adresse`)

      assert.equal((await facturer(db, uid, i + 1, credits)).granted, true)
      assert.equal((await facturer(db, uid, i + 1, credits)).granted, false, 'relivraison : rien de plus')
      assert.deepEqual((await db.query('select formule, credits_total from pack_entitlements where user_id = $1', [uid])).rows,
        [{ formule: formule.id, credits_total: credits }])
      assert.equal(await val(db, 'select public.plafond_envois_du_jour($1)', [uid]), formule.envoisParJour, formule.id)
      const auto = formule.details.some((d) => d.startsWith('Mode automatique'))
      assert.equal(await val(db, 'select public.auto_send_blocage($1)', [uid]), auto ? null : 'sans_pass', formule.id)
    }
  } finally { await db.close() }
})

test('une facture ne donne jamais un autre nombre d’adresses que l’achat d’origine', async () => {
  const db = await base()
  try {
    const uid = await compte(db, 1)
    const intent = await reserver(db, uid, 'essentiel')
    await abonner(db, uid, intent, 1)
    await assert.rejects(facturer(db, uid, 1, 300), /stripe_subscription_mismatch/)
    assert.equal(await val(db, 'select count(*)::int from pack_entitlements'), 0)
  } finally { await db.close() }
})

test('changer de formule : refusé tant que la première prélève, permis une fois résiliée, adresses cumulées', async () => {
  const db = await base()
  try {
    const uid = await compte(db, 1)
    const premier = await reserver(db, uid, 'essentiel')
    await abonner(db, uid, premier, 1)
    await clore(db, premier, 1)
    await facturer(db, uid, 1, 50)
    await assert.rejects(reserver(db, uid, 'pro'), /stripe_subscription_already_active/)

    await abonner(db, uid, premier, 1, { resilie: true })
    const second = await reserver(db, uid, 'pro')
    await abonner(db, uid, second, 2)
    await clore(db, second, 2)
    await facturer(db, uid, 2, 150)
    assert.equal(await val(db, 'select sum(credits_total)::int from pack_entitlements where expires_at > now()'), 200)
    assert.equal(await val(db, 'select public.plafond_envois_du_jour($1)', [uid]), 25)
    // Deux achats en même temps restent impossibles : le nouveau prélève.
    await assert.rejects(reserver(db, uid, 'premium'), /stripe_subscription_already_active/)
  } finally { await db.close() }
})

test('les formules déjà achetées gardent leur plafond et leur mode automatique', async () => {
  const db = await base()
  try {
    for (const [i, [formule, plafond, blocage]] of [['mensuel', 25, 'sans_pass'], ['saison', 35, null], ['annee', 50, null]].entries()) {
      const uid = await compte(db, i + 1)
      await db.query('insert into gmail_connections values ($1, null)', [uid])
      await db.query(`insert into pack_entitlements(user_id, credits_total, starts_at, expires_at, formule)
        values ($1, 10, now() - interval '1 hour', ${FIN}, $2)`, [uid, formule])
      assert.equal(await val(db, 'select public.plafond_envois_du_jour($1)', [uid]), plafond, formule)
      assert.equal(await val(db, 'select public.auto_send_blocage($1)', [uid]), blocage, formule)
    }
  } finally { await db.close() }
})

test('petite zone : Essentiel conseillé ; à cent entreprises, la zone n’est pas connue et rien n’est dit', () => {
  assert.match(conseilFormule(40), /40 entreprises.*Essentiel devrait suffire/)
  for (const n of [0, 100, 400, null, undefined]) assert.equal(conseilFormule(n), '')
})
