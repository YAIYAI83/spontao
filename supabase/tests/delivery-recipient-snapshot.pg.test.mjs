import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')
const migration = readFileSync(new URL('../migrations/202609300025_snapshot_delivery_recipient.sql', import.meta.url), 'utf8')
const controle = readFileSync(new URL('../rapports/verification-migration-025.sql', import.meta.url), 'utf8')

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

test('la migration refuse de deviner le destinataire d’une tâche déjà active', async () => {
  const db = new PGlite()
  try {
    await db.exec(`create table delivery_jobs (id uuid primary key, status text not null);`)
    await db.query('insert into delivery_jobs values ($1, $2)', [id(1), 'queued'])
    const avant = await db.exec(controle)
    assert.equal(avant[0].rows[0].travaux_actifs, 1)
    assert.equal(avant[1].rows[0].colonne_destinataire, false)
    await assert.rejects(db.exec(migration), /active_jobs_without_recipient_snapshot/)
  } finally {
    await db.close()
  }
})

test('le travailleur reçoit l’adresse validée même si la fiche contact change ensuite', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create table candidate_profiles (id uuid primary key, cv_path text, cv_original_name text);
      create table searches (id uuid primary key, candidate_profile_id uuid, user_id uuid);
      create table search_companies (id uuid primary key, search_id uuid, decision text);
      create table contacts (
        id uuid primary key, search_company_id uuid, email text,
        verification_status text, debite_le timestamptz
      );
      create table applications (
        id uuid primary key, user_id uuid, search_company_id uuid,
        contact_id uuid, status text, subject text, body text
      );
      create table send_batches (id uuid primary key, status text);
      create table batch_items (batch_id uuid, application_id uuid);
      create table gmail_connections (user_id uuid, gmail_address text, revoked_at timestamptz);
      create table delivery_jobs (
        id uuid primary key, user_id uuid, application_id uuid, status text,
        scheduled_for timestamptz, attempt_count integer default 0,
        locked_at timestamptz, created_at timestamptz default now()
      );
    `)
    await db.exec(migration)
    const apres = await db.exec(controle)
    assert.equal(apres[0].rows[0].travaux_actifs, 0)
    assert.ok(Object.values(apres[1].rows[0]).every(Boolean))

    await db.query('insert into candidate_profiles values ($1, $2, $3)', [id(1), 'cv/test.pdf', 'cv.pdf'])
    await db.query('insert into searches values ($1, $2, $3)', [id(2), id(1), id(6)])
    await db.query("insert into search_companies values ($1, $2, 'kept')", [id(3), id(2)])
    await db.query("insert into contacts values ($1, $2, 'recrutement@example.fr', 'verified', now())", [id(4), id(3)])
    await db.query("insert into applications values ($1, $2, $3, $4, 'queued', 'Objet', 'Message relu')",
      [id(5), id(6), id(3), id(4)])
    await db.query("insert into send_batches values ($1, 'approved')", [id(7)])
    await db.query('insert into batch_items values ($1, $2)', [id(7), id(5)])
    await db.query("insert into gmail_connections values ($1, 'candidat@example.fr', null)", [id(6)])

    await db.query("insert into delivery_jobs(id, user_id, application_id, status, scheduled_for) values ($1, $2, $3, 'queued', now())",
      [id(8), id(6), id(5)])
    const snapshot = await db.query('select recipient_email from delivery_jobs where id = $1', [id(8)])
    assert.equal(snapshot.rows[0].recipient_email, 'recrutement@example.fr')

    await assert.rejects(db.query('update delivery_jobs set recipient_email = $2 where id = $1',
      [id(8), 'autre@example.fr']), /delivery_recipient_locked/)
    await db.query("update contacts set email = 'autre@example.fr', verification_status = 'unverified' where id = $1", [id(4)])
    await db.query("insert into applications values ($1, $2, $3, $4, 'queued', 'Objet', 'Message')",
      [id(9), id(6), id(3), id(4)])
    await assert.rejects(db.query(`
      insert into delivery_jobs(id, user_id, application_id, status, scheduled_for)
      values ($1, $2, $3, 'queued', now())
    `, [id(10), id(6), id(9)]), /recipient_not_sendable/)

    await db.query("update contacts set verification_status = 'verified' where id = $1", [id(4)])
    await db.query("insert into applications values ($1, $2, $3, $4, 'queued', 'Objet', 'Message')",
      [id(11), id(12), id(3), id(4)])
    await assert.rejects(db.query(`
      insert into delivery_jobs(id, user_id, application_id, status, scheduled_for)
      values ($1, $2, $3, 'queued', now())
    `, [id(13), id(12), id(11)]), /recipient_not_sendable/)

    const claim = await db.query('select recipient_email, subject, body from public.claim_delivery_job()')
    assert.deepEqual(claim.rows, [{
      recipient_email: 'recrutement@example.fr', subject: 'Objet', body: 'Message relu',
    }])
    const final = await db.query('select status, recipient_email from delivery_jobs where id = $1', [id(8)])
    assert.deepEqual(final.rows[0], { status: 'sending', recipient_email: 'recrutement@example.fr' })
  } finally {
    await db.close()
  }
})
