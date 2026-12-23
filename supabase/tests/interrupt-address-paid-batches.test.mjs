import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const migration = readFileSync(new URL('../migrations/202609290022_interrupt_address_paid_batches.sql', import.meta.url), 'utf8')
const debitAdresse = readFileSync(new URL('../migrations/202609230019_adresse_payee.sql', import.meta.url), 'utf8')
const fonction = migration.match(/create or replace function public\.interrupt_send_batch\(_batch_id uuid\)([\s\S]*?)\n\$\$;/)?.[1]

test('un lot récent sans pack peut être interrompu', () => {
  assert.ok(fonction, 'fonction d’interruption absente')
  assert.match(debitAdresse, /values \(_user, 'approved', now\(\), null, _origine,/)
  assert.match(fonction, /select id, pack_entitlement_id into target_batch_id, entitlement_id/)
  assert.match(fonction, /if target_batch_id is null then raise exception 'batch_not_interruptible'/)
  assert.doesNotMatch(fonction, /if entitlement_id is null then raise exception 'batch_not_interruptible'/)
  assert.ok(fonction.indexOf('for update of job;') < fonction.indexOf('select id, pack_entitlement_id into target_batch_id'),
    'les tâches doivent être verrouillées avant le lot, comme dans le worker')
})

test('les envois encore en file sont annulés et reprenables sans rendre un crédit d’adresse', () => {
  assert.match(fonction, /job\.status = 'queued'/)
  assert.match(fonction, /credit_refunded_at = coalesce\(job\.credit_refunded_at, now\(\)\)/)
  assert.match(fonction, /if entitlement_id is not null and refund_count > 0 then/)
  assert.match(fonction, /set status = 'interrupted', interrupted_at = now\(\)/)
  assert.match(migration, /revoke all on function public\.interrupt_send_batch\(uuid\) from public, anon, authenticated/)
  assert.match(migration, /grant execute on function public\.interrupt_send_batch\(uuid\) to authenticated/)
})
