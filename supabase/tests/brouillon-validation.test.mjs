import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

import { correctionsNonEnregistrees } from '../../site/src/lib/brouillon.js'

const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')

const courant = { subject: 'Candidature', body: 'Bonjour, voici mon parcours.' }

test('le lot refuse un message modifié ou encore en sauvegarde', () => {
  assert.equal(correctionsNonEnregistrees(courant, courant), false)
  assert.equal(correctionsNonEnregistrees({ ...courant, subject: 'Nouveau sujet' }, courant), true)
  assert.equal(correctionsNonEnregistrees({ ...courant, body: 'Nouveau message' }, courant), true)
  assert.equal(correctionsNonEnregistrees(courant, courant, true), true)
})

test('la page contrôle les messages sélectionnés avant approve_send_batch', () => {
  const source = readFileSync(new URL('../../site/src/pages/app/recherche.astro', import.meta.url), 'utf8')
  const validation = source.indexOf("validerLot?.addEventListener('click'")
  const refus = source.indexOf('if (brouillonNonEnregistre !== undefined)', validation)
  const approbation = source.indexOf("client.rpc('approve_send_batch'", validation)
  assert.ok(validation >= 0 && refus > validation && approbation > refus)
  assert.match(source.slice(refus, approbation), /return\s*\n/)
})

test('une nouvelle préparation ne réécrit pas un brouillon ou un lot approuvé', () => {
  const source = readFileSync(new URL('../functions/prepare-application/index.ts', import.meta.url), 'utf8')
  assert.match(source, /ignoreDuplicates:\s*true/)
  assert.match(source, /saved\.status !== 'draft'/)
})

test('un conflit PostgreSQL préserve le statut et les corrections du message', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create table applications (
        search_company_id uuid primary key,
        status text not null,
        subject text not null,
        body text not null
      );
    `)
    const id = '00000000-0000-4000-8000-000000000001'
    await db.query('insert into applications values ($1, $2, $3, $4)',
      [id, 'draft', 'Objet corrigé', 'Message corrigé'])
    await db.query(`
      insert into applications values ($1, 'draft', 'Objet généré', 'Message généré')
      on conflict (search_company_id) do nothing
    `, [id])
    await db.query('update applications set status = $2 where search_company_id = $1', [id, 'queued'])
    await db.query(`
      insert into applications values ($1, 'draft', 'Objet généré', 'Message généré')
      on conflict (search_company_id) do nothing
    `, [id])
    const etat = await db.query('select status, subject, body from applications where search_company_id = $1', [id])
    assert.deepEqual(etat.rows, [{ status: 'queued', subject: 'Objet corrigé', body: 'Message corrigé' }])
  } finally {
    await db.close()
  }
})
