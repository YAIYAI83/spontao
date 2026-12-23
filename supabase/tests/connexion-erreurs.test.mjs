import assert from 'node:assert/strict'
import { test } from 'node:test'
import { messageErreurLien } from '../../site/src/lib/connexion-erreurs.js'

test('une adresse refusée par le SMTP de test reçoit une explication honnête', () => {
  assert.match(messageErreurLien('email_address_not_authorized'), /pas encore ouverte/)
})

test('les limites de débit ne sont pas présentées comme un lien envoyé', () => {
  assert.match(messageErreurLien('over_email_send_rate_limit'), /Attends/)
  assert.match(messageErreurLien('over_request_rate_limit'), /Attends/)
})

test('une erreur inconnue ne divulgue pas son détail interne', () => {
  assert.equal(messageErreurLien('service_secret_error'), 'Le lien n’a pas pu partir. Réessaie dans quelques instants.')
})
