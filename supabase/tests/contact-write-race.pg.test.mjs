import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')
const { createClient } = require('@supabase/supabase-js')

test('le client Supabase traduit ignoreDuplicates en écriture sans remplacement', async () => {
  let preference = ''
  const client = createClient('https://example.invalid', 'cle-publique-de-test', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (_url, init) => {
        preference = new Headers(init.headers).get('Prefer') || ''
        return new Response(null, { status: 204 })
      },
    },
  })
  const { error } = await client.from('contacts').upsert(
    { search_company_id: '00000000-0000-4000-8000-000000000001', email: 'test@example.fr' },
    { onConflict: 'search_company_id', ignoreDuplicates: true },
  )
  assert.equal(error, null)
  assert.match(preference, /resolution=ignore-duplicates/)
})

test('une recherche non vérifiée tardive ne remplace pas une adresse payée et envoyable', async () => {
  // L'écriture vit dans le module auquel discover-contact délègue sa logique.
  const source = readFileSync(new URL('../functions/_shared/adresse-entreprise.mjs', import.meta.url), 'utf8')
  assert.match(source, /\.from\('contacts'\)\s*\.upsert\(row,\s*\{\s*onConflict:\s*'search_company_id',\s*ignoreDuplicates:\s*true\s*\}\)/)

  const db = new PGlite()
  try {
    await db.exec(`
      create table contacts (
        search_company_id uuid primary key,
        email text not null,
        verification_status text not null,
        debite_le timestamptz
      );
    `)
    const id = '00000000-0000-4000-8000-000000000001'
    // La recherche vérifiée termine d'abord. L'ancienne réponse Hunter arrive ensuite.
    await db.query(`
      insert into contacts values ($1, 'recrutement@example.fr', 'verified', now())
    `, [id])
    await db.query(`
      insert into contacts values ($1, 'probable@example.fr', 'unverified', null)
      on conflict (search_company_id) do nothing
    `, [id])
    const result = await db.query(`
      select email, verification_status, debite_le is not null as payee
      from contacts where search_company_id = $1
    `, [id])
    assert.deepEqual(result.rows, [{
      email: 'recrutement@example.fr', verification_status: 'verified', payee: true,
    }])
  } finally {
    await db.close()
  }
})
