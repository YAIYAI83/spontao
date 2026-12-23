import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

// Le site possède la dépendance de test ; ce fichier reste près des migrations.
const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')
const migration = readFileSync(new URL('../migrations/202609290022_interrupt_address_paid_batches.sql', import.meta.url), 'utf8')
const reprise = readFileSync(new URL('../migrations/202609200007_resume_applications.sql', import.meta.url), 'utf8')

const utilisateur = '00000000-0000-4000-8000-000000000001'
const autre = '00000000-0000-4000-8000-000000000002'
const lotRecent = '00000000-0000-4000-8000-000000000011'
const lotAncien = '00000000-0000-4000-8000-000000000012'
const lotPrive = '00000000-0000-4000-8000-000000000013'
const packAncien = '00000000-0000-4000-8000-000000000021'
const candidature = (numero) => `00000000-0000-4000-8000-${String(numero).padStart(12, '0')}`
const travail = (numero) => `00000000-0000-4000-8000-${String(numero + 100).padStart(12, '0')}`

test('la migration 022 interrompt réellement les lots sans pack et préserve les envois en cours', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('spontaneo.test_uid', true), '')::uuid
      $$;
      create table public.pack_entitlements (id uuid primary key, credits_used integer not null);
      create table public.send_batches (
        id uuid primary key, user_id uuid not null, status text not null,
        pack_entitlement_id uuid, interrupted_at timestamptz
      );
      create table public.applications (
        id uuid primary key, user_id uuid not null default '${utilisateur}',
        status text not null, approved_at timestamptz, sent_at timestamptz,
        gmail_message_id text, last_error text
      );
      create table public.batch_items (batch_id uuid not null, application_id uuid not null);
      create table public.delivery_jobs (
        id uuid primary key, application_id uuid not null, status text not null,
        locked_at timestamptz, credit_refunded_at timestamptz
      );
    `)
    await db.exec(migration)
    await db.exec(reprise)
    await db.query("select set_config('spontaneo.test_uid', $1, false)", [utilisateur])

    // Lot récent : l'adresse a déjà été payée, aucun pack attaché au lot.
    await db.query("insert into send_batches values ($1, $2, 'approved', null, null)", [lotRecent, utilisateur])
    for (const numero of [31, 32, 33]) {
      const statut = numero === 33 ? 'sending' : 'queued'
      await db.query('insert into applications(id, status) values ($1, $2)', [candidature(numero), statut])
      await db.query('insert into batch_items values ($1, $2)', [lotRecent, candidature(numero)])
      await db.query('insert into delivery_jobs values ($1, $2, $3, null, null)',
        [travail(numero), candidature(numero), statut])
    }

    const arretRecent = await db.query('select public.interrupt_send_batch($1) as remboursements', [lotRecent])
    assert.equal(arretRecent.rows[0].remboursements, 0)
    const etats = await db.query(`
      select j.status as travail, a.status as candidature, j.credit_refunded_at is not null as reprenable
      from delivery_jobs j join applications a on a.id = j.application_id
      join batch_items i on i.application_id = a.id
      where i.batch_id = $1 order by j.id
    `, [lotRecent])
    assert.deepEqual(etats.rows, [
      { travail: 'cancelled', candidature: 'cancelled', reprenable: true },
      { travail: 'cancelled', candidature: 'cancelled', reprenable: true },
      { travail: 'sending', candidature: 'sending', reprenable: false },
    ])
    const lotApres = await db.query('select status, interrupted_at is not null as datee from send_batches where id = $1', [lotRecent])
    assert.deepEqual(lotApres.rows[0], { status: 'interrupted', datee: true })

    const reprises = await db.query('select public.resume_applications(array[$1::uuid, $2::uuid]) as total',
      [candidature(31), candidature(32)])
    assert.equal(reprises.rows[0].total, 2)
    const etatsApresReprise = await db.query(`
      select a.status, exists(select 1 from delivery_jobs j where j.application_id = a.id) as encore_en_file,
             exists(select 1 from batch_items i where i.application_id = a.id) as encore_dans_lot
      from applications a where a.id in ($1, $2, $3) order by a.id
    `, [candidature(31), candidature(32), candidature(33)])
    assert.deepEqual(etatsApresReprise.rows, [
      { status: 'draft', encore_en_file: false, encore_dans_lot: false },
      { status: 'draft', encore_en_file: false, encore_dans_lot: false },
      { status: 'sending', encore_en_file: true, encore_dans_lot: true },
    ])
    await assert.rejects(db.query('select public.resume_applications(array[$1::uuid])',
      [candidature(31)]), /applications_not_resumable/)

    // Un ancien lot débité à l'envoi garde, lui, son remboursement.
    await db.query('insert into pack_entitlements values ($1, 5)', [packAncien])
    await db.query("insert into send_batches values ($1, $2, 'approved', $3, null)", [lotAncien, utilisateur, packAncien])
    for (const numero of [41, 42]) {
      await db.query("insert into applications(id, status) values ($1, 'queued')", [candidature(numero)])
      await db.query('insert into batch_items values ($1, $2)', [lotAncien, candidature(numero)])
      await db.query("insert into delivery_jobs values ($1, $2, 'queued', null, null)", [travail(numero), candidature(numero)])
    }
    const arretAncien = await db.query('select public.interrupt_send_batch($1) as remboursements', [lotAncien])
    assert.equal(arretAncien.rows[0].remboursements, 2)
    const solde = await db.query('select credits_used from pack_entitlements where id = $1', [packAncien])
    assert.equal(solde.rows[0].credits_used, 3)

    await assert.rejects(db.query('select public.interrupt_send_batch($1)', [lotRecent]), /batch_not_interruptible/)
    await db.query("insert into send_batches values ($1, $2, 'approved', null, null)", [lotPrive, utilisateur])
    await db.query("select set_config('spontaneo.test_uid', $1, false)", [autre])
    await assert.rejects(db.query('select public.interrupt_send_batch($1)', [lotPrive]), /batch_not_interruptible/)
    const encoreActif = await db.query('select status from send_batches where id = $1', [lotPrive])
    assert.equal(encoreActif.rows[0].status, 'approved')
    await db.query("select set_config('spontaneo.test_uid', '', false)")
    await assert.rejects(db.query('select public.interrupt_send_batch($1)', [lotPrive]), /authentication_required/)
  } finally {
    await db.close()
  }
})
