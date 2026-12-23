export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send'
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024

function utf8Bytes(value) {
  return new TextEncoder().encode(value)
}

function bytesToBase64(bytes) {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize)
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

function wrapBase64(value) {
  return value.match(/.{1,76}/g)?.join('\r\n') || ''
}

function sanitizeHeader(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim()
}

function validateAddress(value, label) {
  const email = sanitizeHeader(value).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new TypeError(`${label} invalide.`)
  }
  return email
}

function encodeHeader(value) {
  const clean = sanitizeHeader(value)
  if (!clean) throw new TypeError('Objet du message absent.')
  if (/^[\x20-\x7E]+$/.test(clean)) return clean
  return `=?UTF-8?B?${bytesToBase64(utf8Bytes(clean))}?=`
}

function safeFilename(value) {
  const clean = sanitizeHeader(value).replace(/[\\/]/g, '-').slice(0, 180)
  if (!clean) throw new TypeError('Nom de pièce jointe absent.')
  return clean
}

function normalizeAttachment(attachment) {
  if (!attachment) return null
  const bytes = attachment.bytes instanceof Uint8Array
    ? attachment.bytes
    : new Uint8Array(attachment.bytes || [])
  const mimeType = String(attachment.mimeType || '')

  if (!['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(mimeType)) {
    throw new TypeError('Type de pièce jointe refusé.')
  }
  if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES) {
    throw new TypeError('La pièce jointe doit peser entre 1 octet et 5 Mo.')
  }

  return {
    bytes,
    mimeType,
    filename: safeFilename(attachment.filename),
  }
}

export function buildMimeMessage(message, options = {}) {
  const from = validateAddress(message.from, 'Expéditeur')
  const to = validateAddress(message.to, 'Destinataire')
  const subject = encodeHeader(message.subject)
  const text = String(message.text || '').replace(/\r?\n/g, '\r\n').trim()
  const attachment = normalizeAttachment(message.attachment)

  if (text.length < 20 || text.length > 10000) {
    throw new TypeError('Le message doit contenir entre 20 et 10 000 caractères.')
  }

  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
  ]

  if (!attachment) {
    return [
      ...headers,
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(bytesToBase64(utf8Bytes(text))),
    ].join('\r\n')
  }

  const boundary = sanitizeHeader(options.boundary || `spontaneo-${crypto.randomUUID()}`)
  if (!/^[A-Za-z0-9_-]+$/.test(boundary)) {
    throw new TypeError('Frontière MIME invalide.')
  }

  return [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(bytesToBase64(utf8Bytes(text))),
    `--${boundary}`,
    `Content-Type: ${attachment.mimeType}`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename*=UTF-8''${encodeURIComponent(attachment.filename)}`,
    '',
    wrapBase64(bytesToBase64(attachment.bytes)),
    `--${boundary}--`,
    '',
  ].join('\r\n')
}

export function encodeGmailRaw(mimeMessage) {
  return bytesToBase64(utf8Bytes(String(mimeMessage)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
}

export async function sendGmailMessage(accessToken, mimeMessage, options = {}) {
  const token = String(accessToken || '').trim()
  if (!token) throw new TypeError('Jeton Gmail absent.')

  const fetchImplementation = options.fetchImplementation || fetch
  const response = await fetchImplementation(GMAIL_SEND_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw: encodeGmailRaw(mimeMessage) }),
  })

  if (!response.ok) {
    const error = new Error(`gmail_send_failed:${response.status}`)
    error.retryable = response.status === 429 || response.status >= 500
    throw error
  }

  const result = await response.json()
  return {
    id: String(result.id || ''),
    threadId: String(result.threadId || ''),
    labelIds: Array.isArray(result.labelIds) ? result.labelIds.map(String) : [],
  }
}

