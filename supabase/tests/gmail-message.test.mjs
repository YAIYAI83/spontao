import test from 'node:test'
import assert from 'node:assert/strict'
import {
  GMAIL_SEND_SCOPE,
  buildMimeMessage,
  encodeGmailRaw,
  sendGmailMessage,
} from '../functions/_shared/gmail-message.mjs'

function decodeBase64Url(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
    + '='.repeat((4 - value.length % 4) % 4)
  return new TextDecoder().decode(Uint8Array.from(atob(padded), (char) => char.charCodeAt(0)))
}

test('ne demande que la portée Gmail d’envoi', () => {
  assert.equal(GMAIL_SEND_SCOPE, 'https://www.googleapis.com/auth/gmail.send')
})

test('neutralise les retours de ligne dans les en-têtes', () => {
  const mime = buildMimeMessage({
    from: 'candidat@example.com',
    to: 'contact@example.org',
    subject: 'Candidature\r\nBcc: fuite@example.net',
    text: 'Bonjour, voici ma candidature spontanée pour votre entreprise.',
  })
  assert.equal(mime.includes('\r\nBcc:'), false)
  assert.match(mime, /Subject: Candidature Bcc: fuite@example.net/)
})

test('encode les accents dans un message RFC 2822 puis en base64url', () => {
  const mime = buildMimeMessage({
    from: 'candidat@example.com',
    to: 'contact@example.org',
    subject: 'Candidature spontanée',
    text: 'Bonjour, je souhaite vous proposer ma candidature à Lyon.',
  })
  const raw = encodeGmailRaw(mime)
  assert.equal(/[+/=]/.test(raw), false)
  assert.equal(decodeBase64Url(raw), mime)
  assert.match(mime, /Subject: =\?UTF-8\?B\?/)
})

test('joint le CV avec un nom sûr et une frontière fermée', () => {
  const mime = buildMimeMessage({
    from: 'candidat@example.com',
    to: 'contact@example.org',
    subject: 'Candidature',
    text: 'Bonjour, voici ma candidature spontanée pour votre entreprise.',
    attachment: {
      filename: '../CV Camille.pdf',
      mimeType: 'application/pdf',
      bytes: new Uint8Array([37, 80, 68, 70]),
    },
  }, { boundary: 'spontaneo-test' })
  assert.match(mime, /filename\*=UTF-8''..-CV%20Camille.pdf/)
  assert.match(mime, /--spontaneo-test--/)
})

test('envoie uniquement le message brut et classe les erreurs temporaires', async () => {
  let request
  const result = await sendGmailMessage('token-secret', 'mime-test', {
    fetchImplementation: async (url, init) => {
      request = { url, init }
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: 'message-1', threadId: 'thread-1', labelIds: ['SENT'] }),
      }
    },
  })

  assert.equal(request.url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send')
  assert.equal(request.init.headers.Authorization, 'Bearer token-secret')
  assert.deepEqual(Object.keys(JSON.parse(request.init.body)), ['raw'])
  assert.equal(result.id, 'message-1')

  await assert.rejects(
    sendGmailMessage('token-secret', 'mime-test', {
      fetchImplementation: async () => ({ ok: false, status: 429 }),
    }),
    (error) => error.retryable === true,
  )
})

