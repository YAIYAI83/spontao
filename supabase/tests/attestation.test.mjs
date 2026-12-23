import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lignesAttestation } from '../../site/src/lib/attestation.js'

const envoi = (status, sent_at, name) => ({ status, sent_at, search_companies: { companies: { name, siren: '123456789', city: 'Toulon' } } })

test('attestation : seules les candidatures parties, triées, jour de Paris', () => {
  const lignes = lignesAttestation([
    envoi('sent', '2026-12-21T23:30:00Z', 'B'), // le 22 à Paris
    envoi('draft', null, 'Brouillon'),
    envoi('failed', '2026-12-20T10:00:00Z', 'Échec'),
    envoi('sent', '2026-12-20T10:00:00Z', 'A'),
  ])
  assert.deepEqual(lignes.map((l) => [l.jour, l.entreprise]), [['2026-12-20', 'A'], ['2026-12-22', 'B']])
  assert.ok(!JSON.stringify(lignes).includes('@'))
})

test('attestation : la période choisie est respectée, bornes comprises', () => {
  const tout = ['2026-12-01', '2026-12-10', '2026-12-31'].map((j) => envoi('sent', `${j}T12:00:00Z`, j))
  assert.deepEqual(lignesAttestation(tout, { du: '2026-12-10', au: '2026-12-31' }).map((l) => l.jour), ['2026-12-10', '2026-12-31'])
})
