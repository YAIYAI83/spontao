import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

// Migration 045 sur PostgreSQL : cloisonnement par compte, décisions gardées
// d'une lecture à l'autre, et aucun lien avec les adresses payées.
const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')
const m045 = readFileSync(new URL('../migrations/202612230045_offres_publiees.sql', import.meta.url), 'utf8')
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, RA, RB] = [1, 2, 11, 12].map(id)
const val = async (db, sql, p = []) => Object.values((await db.query(sql, p)).rows[0])[0]

async function base() {
  const db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; grant usage on schema auth, public to authenticated, anon;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table public.searches(id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade);
    create function public.export_my_data() returns jsonb language sql security definer as $$ select '{"compte":1}'::jsonb $$;
  `)
  await db.exec(m045)
  await db.query('insert into auth.users values ($1), ($2)', [A, B])
  await db.query('insert into searches(id, user_id) values ($1,$2), ($3,$4)', [RA, A, RB, B])
  return db
}
const offre = (n, plus = {}) => ({ source: 'la_bonne_alternance', source_id: `lba${n}`, intitule: `Offre ${n}`, url: `https://exemple.test/${n}`, rang: n, ...plus })
const ecrire = (db, lignes, uid = A, r = RA) => val(db, 'select public.enregistrer_offres($1,$2,$3)', [uid, r, JSON.stringify(lignes)])
const comme = async (db, uid, faire) => {
  await db.query("select set_config('test.uid', $1, false)", [uid])
  await db.exec('set role authenticated')
  try { return await faire() } finally { await db.exec('reset role') }
}
const idDe = (db, n) => val(db, 'select id from offres_publiees where source_id = $1', [`lba${n}`])

test('chacun ne lit que ses offres, et n’écrit jamais dans la table', async () => {
  const db = await base()
  try {
    assert.equal(await ecrire(db, [offre(1), offre(2)]), 2)
    await assert.rejects(ecrire(db, [offre(3)], B, RA), /search_not_found/)
    const premiere = await idDe(db, 1)
    await comme(db, B, async () => {
      assert.equal(await val(db, 'select count(*)::int from offres_publiees'), 0)
      await assert.rejects(db.query("select public.decider_offre($1,'kept')", [premiere]), /offre_introuvable/)
    })
    await comme(db, A, async () => {
      assert.equal(await val(db, 'select count(*)::int from offres_publiees'), 2)
      await assert.rejects(db.query("update offres_publiees set url = 'https://autre.test'"), /permission denied/)
      await assert.rejects(ecrire(db, [offre(9)]), /permission denied/)
      await assert.rejects(db.query('select public.reserver_lecture_offres($1,$2)', [A, RA]), /permission denied/)
    })
  } finally { await db.close() }
})

test('une nouvelle lecture garde les décisions, retire ce qui n’est plus publié et pas gardé', async () => {
  const db = await base()
  try {
    await ecrire(db, [offre(1), offre(2), offre(3), offre(4)])
    const [un, deux] = [await idDe(db, 1), await idDe(db, 2)]
    await comme(db, A, async () => {
      await assert.rejects(db.query('select public.noter_offre_postulee($1,true)', [un]), /offre_introuvable/, 'pas gardée')
      await db.query("select public.decider_offre($1,'kept')", [un])
      await db.query("select public.decider_offre($1,'removed')", [deux])
      assert.ok(await val(db, 'select public.noter_offre_postulee($1,true)', [un]))
    })
    // 1 n'est plus publiée mais gardée ; 2 revient ; 3 disparaît ; 4 est corrigée.
    await ecrire(db, [offre(2), offre(4, { intitule: 'Offre corrigée' })])
    assert.deepEqual((await db.query('select source_id, decision, intitule from offres_publiees order by source_id')).rows, [
      { source_id: 'lba1', decision: 'kept', intitule: 'Offre 1' },
      { source_id: 'lba2', decision: 'removed', intitule: 'Offre 2' },
      { source_id: 'lba4', decision: 'pending', intitule: 'Offre corrigée' },
    ])
    await comme(db, A, async () => {
      await db.query("select public.decider_offre($1,'removed')", [un])
      const vu = await val(db, 'select public.export_my_data()')
      assert.equal(vu.offres_publiees.length, 3)
      assert.equal(vu.compte, 1)
    })
    assert.equal(await val(db, 'select postulee_le from offres_publiees where id = $1', [un]), null)
  } finally { await db.close() }
})

test('une lecture par six heures, un nouvel essai cinq minutes après une panne, tout part avec le compte', async () => {
  const db = await base()
  try {
    const reserver = () => val(db, 'select public.reserver_lecture_offres($1,$2)', [A, RA])
    assert.equal(await val(db, 'select public.reserver_lecture_offres($1,$2)', [B, RA]), false)
    assert.equal(await reserver(), true)
    assert.equal(await reserver(), false)
    await db.query('select public.liberer_lecture_offres($1,$2)', [A, RA])
    assert.equal(await reserver(), false, 'pas tout de suite')
    await db.query("update searches set offres_lues_le = offres_lues_le - interval '6 minutes'")
    assert.equal(await reserver(), true)
    await ecrire(db, [offre(1)])
    await assert.rejects(ecrire(db, [offre(1, { url: 'http://exemple.test' })]), /check constraint/)
    await db.query('delete from auth.users where id = $1', [A])
    assert.equal(await val(db, 'select count(*)::int from offres_publiees'), 0)
  } finally { await db.close() }
})

test('garder une offre ne touche jamais aux adresses payées', () => {
  assert.doesNotMatch(m045.replace(/--.*$/gm, ''), /pack_entitlements|credits_used|debite_le/)
})
