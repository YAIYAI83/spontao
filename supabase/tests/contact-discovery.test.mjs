import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildHunterCompanySearchRequest,
  discoverCompanyEmails,
  normalizeHunterCompanySearch,
  rangDuContact,
  SERVICES_PAR_CIBLAGE,
} from '../functions/_shared/contact-discovery.mjs'
import { CIBLAGES } from '../functions/_shared/ciblage.mjs'

test('cherche une entreprise sans exposer la clé dans l’URL', () => {
  const request = buildHunterCompanySearchRequest(' Atelier Exemple ', 'clé-secrète')
  assert.equal(request.url.searchParams.get('company'), 'Atelier Exemple')
  assert.equal(request.url.searchParams.get('limit'), '10')
  assert.equal(request.url.searchParams.has('api_key'), false)
  assert.equal(request.init.headers['X-API-KEY'], 'clé-secrète')
})

test('du plus haut poste à l’adresse de recrutement, sans déclarer aucune adresse vérifiée', () => {
  const result = normalizeHunterCompanySearch({
    data: {
      domain: 'example.fr',
      organization: 'Exemple',
      emails: [
        { value: 'contact@example.fr', type: 'generic', confidence: 99 },
        { value: 'recrutement@example.fr', type: 'generic', confidence: 95 },
        { value: 'claire@example.fr', type: 'personal', confidence: 90, department: 'hr', position: 'Chargée de recrutement' },
        { value: 'daf@example.fr', type: 'personal', confidence: 90, department: 'finance', seniority: 'executive', position: 'Directrice financière' },
        { value: 'dsi@example.fr', type: 'personal', confidence: 80, department: 'it', seniority: 'executive', position: 'Directeur des systèmes d’information' },
        { value: 'pdg@example.fr', type: 'personal', confidence: 70, position: 'Président-directeur général' },
        { value: 'doublon@example.fr', confidence: 80 },
        { value: 'DOUBLON@example.fr', confidence: 90 },
        { value: 'pas-une-adresse' },
      ],
    },
  }, SERVICES_PAR_CIBLAGE.systemes)

  assert.deepEqual(result.contacts.map((contact) => contact.email), [
    'pdg@example.fr', // le dirigeant
    'dsi@example.fr', // le directeur du service du métier
    'daf@example.fr', // un autre directeur
    'claire@example.fr', // les RH
    'recrutement@example.fr', // l'adresse de recrutement
    'contact@example.fr', // l'adresse générale
    'doublon@example.fr',
  ])
  assert.equal('status' in result.contacts[0], false)
})

test('le service privilégié suit le métier', () => {
  const directeurCommercial = { email: 'a@x.fr', type: 'personal', seniority: 'executive', department: 'sales', position: 'Directeur commercial' }
  const dsi = { email: 'b@x.fr', type: 'personal', seniority: 'executive', department: 'it', position: 'DSI' }
  assert.equal(rangDuContact(dsi, SERVICES_PAR_CIBLAGE.systemes), 1)
  assert.equal(rangDuContact(directeurCommercial, SERVICES_PAR_CIBLAGE.systemes), 2)
  assert.equal(rangDuContact(directeurCommercial, SERVICES_PAR_CIBLAGE.vente_entreprises), 1)
  assert.equal(rangDuContact(dsi, SERVICES_PAR_CIBLAGE.vente_entreprises), 2)
  // Sans métier reconnu, la hiérarchie seule : un directeur reste avant les RH.
  assert.equal(rangDuContact(dsi, null), 2)
  assert.equal(rangDuContact({ email: 'gerant@x.fr', type: 'personal', position: 'Gérante' }, null), 0)
})

test('une adresse générique ne passe jamais devant une personne de la direction', () => {
  const generique = { email: 'direction@x.fr', type: 'generic' }
  assert.ok(rangDuContact(generique, null) > rangDuContact({ email: 'p@x.fr', type: 'personal', position: 'Head of IT' }, null))
  assert.equal(rangDuContact({ email: 'jobs@x.fr', type: 'generic' }, null), 4)
  assert.equal(rangDuContact({ email: 'info@x.fr', type: 'generic' }, null), 5)
})

test('chaque ciblage métier a son service à privilégier', () => {
  for (const id of Object.keys(CIBLAGES)) {
    const service = SERVICES_PAR_CIBLAGE[id]
    assert.ok(service, `${id} n’a pas de service`)
    assert.ok(service.departements.length > 0, id)
    assert.ok(service.mots instanceof RegExp, id)
  }
})

test('classe les erreurs temporaires comme réessayables', async () => {
  await assert.rejects(
    discoverCompanyEmails('Exemple', 'secret', {
      fetchImplementation: async () => ({ ok: false, status: 429 }),
    }),
    (error) => error.retryable === true,
  )
})
