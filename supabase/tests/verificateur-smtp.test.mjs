import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import test from 'node:test'
import { classerFournisseur, classerReponse, conclure } from '../../vps/verificateur-smtp/classement.mjs'
import { creerLimiteur } from '../../vps/verificateur-smtp/limiteur.mjs'
import { createServeur } from '../../vps/verificateur-smtp/serveur.mjs'
import { ipInterdite, sonderBoites, verifierCommande } from '../../vps/verificateur-smtp/smtp.mjs'
import { lireDomaines, rapportMarkdown, sonderDomaine, verifierIp } from '../../vps/verificateur-smtp/sonde.mjs'
import { verifierParSmtp } from '../functions/_shared/verification-smtp.mjs'

// Faux serveur SMTP local, scripté par scénario : il note chaque commande reçue.
async function fauxSmtp({ banniere = '220 mx.exemple.fr ESMTP', repondre = scenario({}), decoupe = false } = {}) {
  const commandes = []
  const connexions = new Set()
  const serveur = net.createServer((socket) => {
    connexions.add(socket)
    socket.on('close', () => connexions.delete(socket))
    socket.on('error', () => {})
    if (banniere !== null) socket.write(`${banniere}\r\n`)
    let tampon = ''
    socket.on('data', (morceau) => {
      tampon += morceau.toString('latin1')
      let fin
      while ((fin = tampon.indexOf('\r\n')) !== -1) {
        const ligne = tampon.slice(0, fin)
        tampon = tampon.slice(fin + 2)
        commandes.push(ligne)
        const reponse = repondre(ligne)
        if (/^QUIT$/i.test(ligne)) { socket.end(`${reponse}\r\n`); continue }
        if (reponse === null || reponse === undefined) continue
        const texte = `${reponse}\r\n`
        // Réponse coupée en deux paquets, au milieu d'une ligne.
        if (decoupe) { socket.write(texte.slice(0, 5)); setTimeout(() => socket.write(texte.slice(5)), 5) } else socket.write(texte)
      }
    })
  })
  await new Promise((resoudre) => serveur.listen(0, '127.0.0.1', resoudre))
  const { port } = serveur.address()
  let ouvertures = 0
  return {
    commandes,
    get ouvertures() { return ouvertures },
    get connexionsOuvertes() { return connexions.size },
    connecter: () => { ouvertures += 1; return net.connect({ host: '127.0.0.1', port }) },
    fermer: () => new Promise((resoudre) => {
      for (const connexion of connexions) connexion.destroy()
      serveur.close(() => resoudre())
    }),
  }
}

function scenario(rcpt, { ehlo, mail } = {}) {
  return (ligne) => {
    const commande = ligne.toUpperCase()
    if (commande.startsWith('EHLO')) return ehlo ?? '250-mx.exemple.fr\r\n250-SIZE 35882577\r\n250 8BITMIME'
    if (commande.startsWith('HELO')) return '250 mx.exemple.fr'
    if (commande.startsWith('MAIL FROM')) return mail ?? '250 2.1.0 Ok'
    if (commande.startsWith('RCPT TO')) {
      const adresse = /<([^>]*)>/.exec(ligne)[1]
      return rcpt[adresse] ?? rcpt['*'] ?? '550 5.1.1 User unknown'
    }
    if (commande === 'STARTTLS') return '220 2.0.0 Ready to start TLS'
    if (commande === 'RSET') return '250 2.0.0 Ok'
    if (commande === 'QUIT') return '221 2.0.0 Bye'
    return '502 5.5.2 Error: command not recognized'
  }
}

const TEMOIN = 'f0f0f0f0f0f0f0f0'
const TEMOIN_ADRESSE = `${TEMOIN}@exemple.fr`
const HELO = 'verif.spontao.example'
const base = (faux, autres = {}) => ({
  mx: ['mx.exemple.fr'], heloName: HELO, aleatoire: () => TEMOIN, timeoutMs: 2000, connecter: faux.connecter, ...autres,
})
const conclusions = (bilan) => bilan.resultats.map((r) => conclure({ catchAll: bilan.catchAll, etat: r.etat }))
const sansData = (commandes) => !commandes.some((c) => /^\s*(DATA|BDAT)\b/i.test(c))
const pause = (ms) => new Promise((resoudre) => setTimeout(resoudre, ms))
async function attendre(condition, ms = 1000) {
  const limite = Date.now() + ms
  while (!condition() && Date.now() < limite) await pause(10)
  return condition()
}

test('SMTP : témoin refusé, candidate acceptée → valide ; l’autre refusée → invalide, sans écho d’adresse', async () => {
  const faux = await fauxSmtp({
    repondre: scenario({
      [TEMOIN_ADRESSE]: `550 5.1.1 <${TEMOIN_ADRESSE}>: Recipient address rejected: User unknown in virtual mailbox table`,
      'recrutement@exemple.fr': '250 2.1.5 Ok',
      'jean.dupont@exemple.fr': '550 5.1.1 <jean.dupont@exemple.fr>: user unknown (jean.dupont)',
    }),
  })
  try {
    const bilan = await sonderBoites(base(faux, { adresses: ['recrutement@exemple.fr', 'Jean.Dupont@exemple.fr'] }))
    assert.equal(bilan.mx, 'mx.exemple.fr')
    assert.equal(bilan.catchAll, false)
    assert.equal(bilan.bloque, false)
    assert.deepEqual(conclusions(bilan), ['valide', 'invalide'])
    assert.equal(bilan.resultats[1].enhanced, '5.1.1')
    assert.ok(!bilan.resultats[1].texte.includes('@') && !bilan.resultats[1].texte.includes('dupont'))
    assert.ok(bilan.resultats[1].texte.length <= 120)
    assert.deepEqual(faux.commandes, [
      `EHLO ${HELO}`, 'MAIL FROM:<>', `RCPT TO:<${TEMOIN_ADRESSE}>`,
      'RCPT TO:<recrutement@exemple.fr>', 'RCPT TO:<jean.dupont@exemple.fr>', 'RSET', 'QUIT',
    ])
  } finally {
    await faux.fermer()
  }
})

test('SMTP : un serveur qui accepte l’adresse aléatoire est catch-all, son oui ne prouve rien', async () => {
  const faux = await fauxSmtp({ repondre: scenario({ '*': '250 2.1.5 Ok' }) })
  try {
    const bilan = await sonderBoites(base(faux, { adresses: ['rh@exemple.fr'] }))
    assert.equal(bilan.catchAll, true)
    assert.deepEqual(conclusions(bilan), ['catch_all'])
  } finally {
    await faux.fermer()
  }
})

test('SMTP : greylisting 450 → inconnu, rien de conclu', async () => {
  const faux = await fauxSmtp({ repondre: scenario({ '*': '450 4.2.0 <x@exemple.fr>: Recipient address rejected: Greylisted, see http://postgrey.schweikert.ch/' }) })
  try {
    const bilan = await sonderBoites(base(faux, { adresses: ['rh@exemple.fr'] }))
    assert.equal(bilan.catchAll, null)
    assert.equal(bilan.temoin.code, 450)
    assert.deepEqual(conclusions(bilan), ['inconnu'])
  } finally {
    await faux.fermer()
  }
})

test('SMTP : refus façon Microsoft 365 (550 5.4.1) → invalide', async () => {
  const refus = '550 5.4.1 Recipient address rejected: Access denied. AS(201806281) [DB8EUR05FT012.eop-eur05.prod.protection.outlook.com 2026-10-01T10:00:00.000Z]'
  const faux = await fauxSmtp({ repondre: scenario({ '*': refus }) })
  try {
    const bilan = await sonderBoites(base(faux, { adresses: ['contact@exemple.fr'] }))
    assert.equal(bilan.catchAll, false)
    assert.equal(bilan.bloque, false)
    assert.deepEqual(conclusions(bilan), ['invalide'])
    assert.equal(classerFournisseur('exemple-fr.mail.protection.outlook.com'), 'microsoft')
  } finally {
    await faux.fermer()
  }
})

test('SMTP : IP sur Spamhaus → bloqué, on s’arrête sans sonder les candidates ni changer de MX', async () => {
  const bloque = '554 5.7.1 Service unavailable; Client host [192.0.2.10] blocked using zen.spamhaus.org; https://www.spamhaus.org/query/ip/192.0.2.10'
  const faux = await fauxSmtp({ repondre: scenario({ [TEMOIN_ADRESSE]: bloque }) })
  try {
    const bilan = await sonderBoites(base(faux, { adresses: ['rh@exemple.fr'] }))
    assert.equal(bilan.bloque, true)
    assert.equal(bilan.erreur, 'rcpt')
    assert.deepEqual(conclusions(bilan), ['inconnu'])
    assert.ok(!faux.commandes.includes('RCPT TO:<rh@exemple.fr>'))
    assert.equal(faux.commandes.at(-1), 'QUIT')
  } finally {
    await faux.fermer()
  }

  // Refus dès la bannière : c'est une réponse SMTP, le MX de secours n'est pas essayé.
  const premier = await fauxSmtp({ banniere: '554 5.7.1 mx1.exemple.fr: client host blocked using bl.spamcop.net' })
  const second = await fauxSmtp()
  try {
    const bilan = await sonderBoites(base(premier, {
      mx: ['mx1.exemple.fr', 'mx2.exemple.fr'],
      adresses: ['rh@exemple.fr'],
      connecter: (hote) => (hote === 'mx1.exemple.fr' ? premier : second).connecter(),
    }))
    assert.equal(bilan.bloque, true)
    assert.equal(bilan.erreur, 'banniere')
    assert.equal(bilan.mx, 'mx1.exemple.fr')
    assert.equal(second.ouvertures, 0)
    assert.ok(!bilan.refus.texte.includes('@'))
  } finally {
    await premier.fermer()
    await second.fermer()
  }
})

test('SMTP : bannière et réponses multilignes, coupées en paquets', async () => {
  const faux = await fauxSmtp({
    banniere: '220-mx.exemple.fr ESMTP Postfix\r\n220-Merci de patienter\r\n220 pret',
    decoupe: true,
    repondre: scenario({
      [TEMOIN_ADRESSE]: '550-5.1.1 The email account that you tried to reach does not exist. Please try\r\n550-5.1.1 double-checking the recipient\'s email address for typos or\r\n550 5.1.1 unnecessary spaces. https://support.google.com/mail/?p=NoSuchUser',
      'rh@exemple.fr': '250-2.1.5 premiere ligne\r\n250 2.1.5 OK',
    }, { ehlo: '250-mx.exemple.fr at your service\r\n250-PIPELINING\r\n250-SIZE 157286400\r\n250-8BITMIME\r\n250 SMTPUTF8' }),
  })
  try {
    const bilan = await sonderBoites(base(faux, { adresses: ['rh@exemple.fr'] }))
    assert.equal(bilan.temoin.enhanced, '5.1.1')
    assert.equal(bilan.temoin.etat, 'inexistant')
    assert.ok(bilan.temoin.texte.startsWith('The email account that you tried to reach does not exist'))
    assert.deepEqual(conclusions(bilan), ['valide'])
  } finally {
    await faux.fermer()
  }
})

test('SMTP : EHLO refusé → HELO ; STARTTLS annoncé → chiffrement puis nouvel EHLO ; TLS en échec → inconnu', async () => {
  const ancien = await fauxSmtp({ repondre: scenario({ 'rh@exemple.fr': '250 Ok' }, { ehlo: '502 5.5.2 Error: command not recognized' }) })
  try {
    const bilan = await sonderBoites(base(ancien, { adresses: ['rh@exemple.fr'] }))
    assert.deepEqual(ancien.commandes.slice(0, 3), [`EHLO ${HELO}`, `HELO ${HELO}`, 'MAIL FROM:<>'])
    assert.deepEqual(conclusions(bilan), ['valide'])
  } finally {
    await ancien.fermer()
  }

  const avecTls = scenario({ 'rh@exemple.fr': '250 Ok' }, { ehlo: '250-mx.exemple.fr\r\n250-STARTTLS\r\n250 8BITMIME' })
  const chiffre = await fauxSmtp({ repondre: avecTls })
  try {
    // TLS simulé : le même socket, « sécurisé » au tour suivant.
    const tlsSimule = ({ socket, servername }) => {
      assert.equal(servername, 'mx.exemple.fr')
      setImmediate(() => socket.emit('secureConnect'))
      return socket
    }
    const bilan = await sonderBoites(base(chiffre, { adresses: ['rh@exemple.fr'], tls: tlsSimule }))
    assert.deepEqual(chiffre.commandes.slice(0, 4), [`EHLO ${HELO}`, 'STARTTLS', `EHLO ${HELO}`, 'MAIL FROM:<>'])
    assert.deepEqual(conclusions(bilan), ['valide'])
  } finally {
    await chiffre.fermer()
  }

  const rate = await fauxSmtp({ repondre: avecTls })
  try {
    const tlsEnEchec = ({ socket }) => {
      setImmediate(() => socket.emit('error', new Error('handshake')))
      return socket
    }
    const bilan = await sonderBoites(base(rate, { adresses: ['rh@exemple.fr'], tls: tlsEnEchec }))
    assert.equal(bilan.erreur, 'starttls')
    assert.deepEqual(conclusions(bilan), ['inconnu'])
    assert.ok(!rate.commandes.some((c) => c.startsWith('MAIL')))
  } finally {
    await rate.fermer()
  }
})

test('SMTP : MX suivant seulement si le premier ne répond pas (refus de connexion, silence)', async () => {
  const muet = await fauxSmtp({ banniere: null })
  const vivant = await fauxSmtp({ repondre: scenario({ 'rh@exemple.fr': '250 Ok' }) })
  try {
    const refuse = () => {
      const socket = new net.Socket()
      setImmediate(() => socket.destroy(Object.assign(new Error('refus'), { code: 'ECONNREFUSED' })))
      return socket
    }
    const bilan = await sonderBoites(base(vivant, {
      mx: ['mx1.exemple.fr', 'mx2.exemple.fr', 'mx3.exemple.fr'],
      adresses: ['rh@exemple.fr'],
      timeoutMs: 150,
      connecter: (hote) => (hote === 'mx1.exemple.fr' ? refuse() : hote === 'mx2.exemple.fr' ? muet.connecter() : vivant.connecter()),
    }))
    assert.equal(bilan.mx, 'mx3.exemple.fr')
    assert.deepEqual(conclusions(bilan), ['valide'])

    const aucun = await sonderBoites(base(vivant, { adresses: ['rh@exemple.fr'], connecter: refuse }))
    assert.equal(aucun.mx, null)
    assert.equal(aucun.erreur, 'injoignable')
    assert.deepEqual(conclusions(aucun), ['inconnu'])
  } finally {
    await muet.fermer()
    await vivant.fermer()
  }
})

test('SMTP : jamais de DATA, QUIT toujours envoyé, commandes injectées refusées', async () => {
  const faux = await fauxSmtp({ repondre: scenario({ '*': '250 Ok' }) })
  try {
    await sonderBoites(base(faux, { adresses: ['a@exemple.fr', 'b@exemple.fr', 'c@exemple.fr', 'd@exemple.fr'] }))
    assert.ok(sansData(faux.commandes))
    assert.equal(faux.commandes.at(-1), 'QUIT')
    assert.ok(faux.commandes.includes('RSET'))
  } finally {
    await faux.fermer()
  }
  assert.throws(() => verifierCommande('DATA'), /DATA interdit/)
  assert.throws(() => verifierCommande('  data'), /DATA interdit/)
  assert.throws(() => verifierCommande('BDAT 120 LAST'), /DATA interdit/)
  assert.throws(() => verifierCommande('RCPT TO:<a@exemple.fr>\r\nDATA'), /saut de ligne/)
  assert.equal(verifierCommande('RCPT TO:<data@exemple.fr>'), 'RCPT TO:<data@exemple.fr>')
  const ignore = { connecter: () => { throw new Error('ne doit pas se connecter') } }
  await assert.rejects(sonderBoites({ ...base(ignore), adresses: ['a@exemple.fr>\r\nDATA'] }), TypeError)
  await assert.rejects(sonderBoites({ ...base(ignore), adresses: ['a@autre.fr'], domaine: 'exemple.fr' }), TypeError)
  await assert.rejects(sonderBoites({ ...base(ignore), adresses: ['a@exemple.fr', 'b@exemple.fr', 'c@exemple.fr', 'd@exemple.fr', 'e@exemple.fr'] }), TypeError)
  await assert.rejects(sonderBoites({ ...base(ignore), heloName: 'x\r\nDATA', adresses: ['a@exemple.fr'] }), TypeError)
})

test('SMTP : réponse démesurée → reponse_trop_longue en quelques millisecondes, sans figer le processus', async () => {
  const reponse = (nombre, taille, code = 550) => Array.from({ length: nombre }, (_, rang) => `${code}${rang < nombre - 1 ? '-' : ' '}${'a'.repeat(taille)}`).join('\r\n')
  // 64 lignes de 16 Ko : chacune sous l'ancienne borne du tampon, jadis relues
  // par une expression rationnelle quadratique (plusieurs secondes de blocage).
  for (const demesuree of [reponse(64, 16_000), reponse(64, 900), reponse(1, 1200)]) {
    const faux = await fauxSmtp({ repondre: scenario({ '*': demesuree }) })
    let pireRetard = 0
    let prevu = performance.now() + 5
    const sentinelle = setInterval(() => {
      const maintenant = performance.now()
      pireRetard = Math.max(pireRetard, maintenant - prevu)
      prevu = maintenant + 5
    }, 5)
    try {
      const debut = performance.now()
      const bilan = await sonderBoites(base(faux, { adresses: ['rh@exemple.fr'] }))
      assert.equal(bilan.erreur, 'reponse_trop_longue')
      assert.equal(bilan.catchAll, null)
      assert.deepEqual(conclusions(bilan), ['inconnu'])
      assert.ok(performance.now() - debut < 1000, `${Math.round(performance.now() - debut)} ms`)
      assert.ok(pireRetard < 250, `boucle bloquée ${Math.round(pireRetard)} ms`)
      assert.ok(await attendre(() => faux.connexionsOuvertes === 0), 'session fermée')
    } finally {
      clearInterval(sentinelle)
      await faux.fermer()
    }
  }

  // Bannière démesurée : ce MX est traité comme muet, le suivant a sa chance.
  const bavard = await fauxSmtp({ banniere: reponse(64, 16_000, 220) })
  const vivant = await fauxSmtp({ repondre: scenario({ 'rh@exemple.fr': '250 Ok' }) })
  try {
    const bilan = await sonderBoites(base(vivant, {
      mx: ['mx1.exemple.fr', 'mx2.exemple.fr'],
      adresses: ['rh@exemple.fr'],
      connecter: (hote) => (hote === 'mx1.exemple.fr' ? bavard : vivant).connecter(),
    }))
    assert.equal(bilan.mx, 'mx2.exemple.fr')
    assert.deepEqual(conclusions(bilan), ['valide'])
  } finally {
    await bavard.fermer()
    await vivant.fermer()
  }
})

test('SMTP : texte de diagnostic coupé sans laisser de morceau d’adresse', async () => {
  // L'adresse recopiée chevauche la limite de lecture (1024 caractères) : son
  // « @ » tombe après la coupe, le début de la partie locale ne doit pas rester.
  const refus = `550-a${' '.repeat(990)}b\r\n550 ${'c'.repeat(21)} <jean.dupont@exemple.fr> et <${'x'.repeat(90)}@exemple.fr>`
  const faux = await fauxSmtp({ repondre: scenario({ [TEMOIN_ADRESSE]: '550 5.1.1 User unknown', 'jean.dupont@exemple.fr': refus }) })
  try {
    const bilan = await sonderBoites(base(faux, { adresses: ['jean.dupont@exemple.fr'] }))
    const { texte } = bilan.resultats[0]
    assert.ok(texte.startsWith('a b ccc'), texte)
    assert.ok(!texte.includes('@') && !texte.includes('jean') && !texte.includes('dupon'), texte)
  } finally {
    await faux.fermer()
  }

  const long = await fauxSmtp({ repondre: scenario({ '*': `550 5.1.1 <${'x'.repeat(100)}@exemple.fr>: user unknown` }) })
  try {
    const bilan = await sonderBoites(base(long, { adresses: ['rh@exemple.fr'] }))
    assert.equal(bilan.resultats[0].texte, '<[adresse]>: user unknown', 'une partie locale hors norme est masquée en entier')
  } finally {
    await long.fermer()
  }
})

test('SMTP : refus de politique (5.7.x) du témoin → rien de conclu, même si la candidate est acceptée', async () => {
  const spf = `550 5.7.23 <${TEMOIN_ADRESSE}>: Recipient address rejected: Message rejected due to: SPF fail - not authorized. Please see http://www.openspf.net/Why?s=mfrom`
  const faux = await fauxSmtp({ repondre: scenario({ [TEMOIN_ADRESSE]: spf, 'rh@exemple.fr': '250 2.1.5 Ok', 'contact@exemple.fr': spf.replace(TEMOIN_ADRESSE, 'contact@exemple.fr') }) })
  try {
    const bilan = await sonderBoites(base(faux, { adresses: ['rh@exemple.fr', 'contact@exemple.fr'] }))
    assert.equal(bilan.temoin.etat, 'inconnu')
    assert.equal(bilan.catchAll, null, 'un refus de politique ne prouve pas que le serveur trie les destinataires')
    assert.deepEqual(conclusions(bilan), ['inconnu', 'inconnu'])
  } finally {
    await faux.fermer()
  }
})

test('SMTP : 421 au témoin → arrêt sans sonder les candidates, sans blocage déclaré', async () => {
  const faux = await fauxSmtp({ repondre: scenario({ [TEMOIN_ADRESSE]: '421 4.7.0 Try again later, closing connection' }) })
  try {
    const bilan = await sonderBoites(base(faux, { adresses: ['rh@exemple.fr'] }))
    assert.equal(bilan.erreur, 'rcpt')
    assert.equal(bilan.bloque, false)
    assert.equal(bilan.temoin.code, 421)
    assert.deepEqual(conclusions(bilan), ['inconnu'])
    assert.ok(!faux.commandes.includes('RCPT TO:<rh@exemple.fr>'))
    assert.ok(sansData(faux.commandes))
  } finally {
    await faux.fermer()
  }
})

test('SMTP : annulation par signal → erreur annule et sockets fermés', async () => {
  // Le serveur ne répond jamais au RCPT : seule l'annulation met fin à l'attente.
  const muet = await fauxSmtp({ repondre: (ligne) => (/^RCPT/i.test(ligne) ? null : scenario({})(ligne)) })
  try {
    const controle = new AbortController()
    setTimeout(() => controle.abort(), 50)
    const debut = Date.now()
    const bilan = await sonderBoites(base(muet, { adresses: ['rh@exemple.fr'], timeoutMs: 5000, signal: controle.signal }))
    assert.equal(bilan.erreur, 'annule')
    assert.ok(Date.now() - debut < 1000)
    assert.deepEqual(conclusions(bilan), ['inconnu'])
    assert.ok(await attendre(() => muet.connexionsOuvertes === 0), 'socket fermé côté serveur')
    assert.ok(sansData(muet.commandes))
  } finally {
    await muet.fermer()
  }
})

test('classement des réponses et conclusions', () => {
  const cas = [
    [250, '2.1.5', 'Ok', 'accepte'],
    [251, null, 'User not local; will forward', 'accepte'],
    [550, '5.1.1', 'The email account that you tried to reach does not exist', 'inexistant'],
    [550, '5.1.10', 'RESOLVER.ADR.RecipientNotFound', 'inexistant'],
    [553, '5.1.0', 'Address rejected', 'inexistant'],
    [550, '5.4.1', 'Recipient address rejected: Access denied. AS(201806281)', 'inexistant'],
    [550, null, 'No such user here', 'inexistant'],
    [550, null, 'Requested action not taken: mailbox unavailable', 'inexistant'],
    [551, null, 'User unknown', 'inexistant'],
    [550, null, 'Destinataire inconnu', 'inexistant'],
    [550, null, Buffer.from('Cette adresse n’existe pas', 'utf8').toString('latin1'), 'inexistant'],
    [554, '5.7.1', 'Adresse IP en liste noire', 'bloque'],
    [550, '5.7.1', 'Message refuse, IP bloquee', 'bloque'],
    [450, '4.2.0', 'Greylisted', 'inconnu'],
    [451, '4.7.1', 'Please try again later', 'inconnu'],
    [452, '4.5.3', 'Too many recipients', 'inconnu'],
    [421, '4.7.0', 'Try again later, closing connection', 'inconnu'],
    [554, '5.7.1', 'Service unavailable; Client host blocked using zen.spamhaus.org', 'bloque'],
    [550, '5.7.1', 'Client host rejected: cannot find your reverse hostname', 'bloque'],
    [550, '5.7.606', 'Access denied, banned sending IP [192.0.2.10]', 'bloque'],
    [550, null, 'Rejected: IP listed on blacklist', 'bloque'],
    [554, null, 'Message rejected due to local policy', 'bloque'],
    [552, '5.2.2', 'Mailbox full', 'inconnu'],
    [550, '5.7.1', 'Unauthenticated email is not accepted', 'inconnu'],
    [503, '5.5.1', 'Bad sequence of commands', 'inconnu'],
    // « Recipient address rejected: » préfixe tout refus de Postfix : sous 5.7.x, c'est une politique.
    [550, '5.7.23', '<rh@x.fr>: Recipient address rejected: Message rejected due to: SPF fail - not authorized. Please see http://www.openspf.net/Why?s=mfrom', 'inconnu'],
    [550, '5.7.1', '<rh@x.fr>: Recipient address rejected: Only local senders allowed', 'inconnu'],
    [550, '5.7.1', 'Requested action not taken: mailbox unavailable', 'inconnu'],
    [550, '5.2.1', 'Mailbox unavailable: account disabled', 'inconnu'],
    [553, '5.1.8', '<rh@x.fr>: Sender address rejected: Domain of sender address does not exist', 'inconnu'],
    [550, '5.1.1', '<rh@x.fr>: Recipient address rejected: User unknown in virtual mailbox table', 'inexistant'],
    [550, '5.1.6', 'Recipient address rejected: mailbox unavailable', 'inexistant'],
    [null, null, '', 'inconnu'],
  ]
  for (const [code, enrichi, texte, attendu] of cas) {
    assert.equal(classerReponse(code, enrichi, texte), attendu, `${code} ${enrichi} ${texte}`)
  }
  assert.equal(conclure({ catchAll: false, etat: 'accepte' }), 'valide')
  assert.equal(conclure({ catchAll: null, etat: 'accepte' }), 'inconnu', 'sans témoin refusé, un oui ne prouve rien')
  assert.equal(conclure({ catchAll: true, etat: 'accepte' }), 'catch_all')
  assert.equal(conclure({ catchAll: false, etat: 'inexistant' }), 'invalide')
  assert.equal(conclure({ catchAll: null, etat: 'inexistant' }), 'invalide')
  assert.equal(conclure({ catchAll: false, etat: 'bloque' }), 'inconnu')
  assert.equal(conclure({ catchAll: false, etat: 'inconnu' }), 'inconnu')
  assert.equal(classerFournisseur('aspmx.l.google.com.'), 'google')
  assert.equal(classerFournisseur('mx1.mail.ovh.net'), 'ovh')
  assert.equal(classerFournisseur('mx00.ionos.fr'), 'ionos')
  assert.equal(classerFournisseur('spool.mail.gandi.net'), 'gandi')
  assert.equal(classerFournisseur('smtp-in.orange.fr'), 'orange')
  assert.equal(classerFournisseur('mail.entreprise.fr'), 'autre')
  assert.equal(classerFournisseur('google.com.pirate.fr'), 'autre')
})

test('limiteur : écart entre sessions, par serveur et plafond sur 24 h glissantes', () => {
  let instant = 0
  const limiteur = creerLimiteur({ maintenant: () => instant, parSessionMs: 3000 })
  assert.deepEqual(limiteur.autoriser('mx.a.fr'), { ok: true, attendreMs: 0, raison: null })
  limiteur.noter('mx.a.fr')
  instant = 1000
  assert.deepEqual(limiteur.autoriser('mx.b.fr'), { ok: false, raison: 'session', attendreMs: 2000 })
  instant = 3000
  assert.equal(limiteur.autoriser('MX.B.FR').ok, true)
  limiteur.noter('mx.b.fr')
  instant = 10_000
  assert.deepEqual(limiteur.autoriser('mx.a.fr'), { ok: false, raison: 'mx', attendreMs: 20_000 })
  instant = 30_000
  assert.equal(limiteur.autoriser('mx.a.fr').ok, true)

  instant = 0
  const jour = creerLimiteur({ maintenant: () => instant, parSessionMs: 0, parMxMs: 0, parJour: 2 })
  jour.noter('a')
  instant = 1000
  jour.noter('b')
  instant = 2000
  assert.deepEqual(jour.autoriser('c'), { ok: false, raison: 'jour', attendreMs: 86_400_000 - 2000 })
  instant = 86_400_000
  assert.equal(jour.autoriser('c').ok, true)

  // Plusieurs clés par session (domaine du MX, IP) : une seule suffit à retenir.
  instant = 0
  const cles = creerLimiteur({ maintenant: () => instant, parSessionMs: 0, parJour: 2 })
  cles.noter(['domaine:pphosted.com', 'ip:148.163.1.1'])
  instant = 1000
  assert.deepEqual(cles.autoriser(['domaine:c.fr', 'ip:148.163.1.1']), { ok: false, raison: 'mx', attendreMs: 29_000 })
  assert.deepEqual(cles.autoriser(['domaine:pphosted.com', 'ip:148.163.2.2']), { ok: false, raison: 'mx', attendreMs: 29_000 })
  assert.equal(cles.autoriser(['domaine:c.fr', 'ip:93.184.216.50']).ok, true)
  cles.noter(['domaine:c.fr', 'ip:93.184.216.50'])
  assert.equal(cles.autoriser('z').raison, 'jour', 'deux sessions au compteur du jour, pas quatre clés')
})

test('limiteur : 30 s entre sessions par défaut (Hostinger : 5 connexions par minute) et pause après un silence', () => {
  let instant = 0
  const limiteur = creerLimiteur({ maintenant: () => instant })
  limiteur.noter('mx.a.fr')
  instant = 20_000
  assert.deepEqual(limiteur.autoriser('mx.b.fr'), { ok: false, raison: 'session', attendreMs: 10_000 })
  instant = 30_000
  assert.equal(limiteur.autoriser('mx.b.fr').ok, true)

  limiteur.penaliser(120_000)
  instant = 100_000
  assert.deepEqual(limiteur.autoriser('mx.c.fr'), { ok: false, raison: 'pause', attendreMs: 50_000 })
  limiteur.penaliser(10_000)
  assert.equal(limiteur.autoriser('mx.c.fr').attendreMs, 50_000, 'une pause plus courte n’abrège pas celle en cours')
  instant = 150_000
  assert.equal(limiteur.autoriser('mx.c.fr').ok, true)
})

const SECRET = 's'.repeat(40)
const IP_PUBLIQUE = '93.184.216.34'

async function serveurDeTest(options = {}) {
  const journaux = []
  const appelsSonde = []
  const connexions = []
  const serveur = createServeur({
    secret: SECRET,
    resoudreMx: async (domaine) => {
      if (domaine === 'exemple.fr') return [{ exchange: 'mx2.exemple.fr', priority: 20 }, { exchange: 'mx1.exemple.fr.', priority: 10 }]
      if (domaine === 'interne.fr') return [{ exchange: 'mx.interne.fr', priority: 10 }]
      if (domaine === 'google.fr') return [{ exchange: 'aspmx.l.google.com', priority: 1 }]
      throw Object.assign(new Error('absent'), { code: 'ENOTFOUND' })
    },
    resoudreA: async (hote) => (hote === 'mx.interne.fr' ? ['10.0.0.5'] : [IP_PUBLIQUE]),
    sonder: async (args) => {
      appelsSonde.push(args)
      return {
        mx: args.mx[0],
        catchAll: false,
        bloque: false,
        resultats: args.adresses.map((email) => ({ email, etat: email.startsWith('rh@') ? 'accepte' : 'inexistant' })),
      }
    },
    connecterTcp: (cible) => { connexions.push(cible); return {} },
    journal: (ligne) => journaux.push(ligne),
    ...options,
  })
  await new Promise((resoudre) => serveur.listen(0, '127.0.0.1', resoudre))
  const url = `http://127.0.0.1:${serveur.address().port}`
  const poster = (corps, entetes = { Authorization: `Bearer ${SECRET}` }) => fetch(`${url}/verifier`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...entetes }, body: typeof corps === 'string' ? corps : JSON.stringify(corps),
  })
  const fermer = () => new Promise((resoudre) => { serveur.closeAllConnections(); serveur.close(() => resoudre()) })
  return { url, poster, journaux, appelsSonde, connexions, fermer }
}

test('HTTP : secret, taille, domaine, MX privé, limite de débit et chemin nominal', async () => {
  assert.throws(() => createServeur({ secret: 'court' }), /32 caractères/)
  assert.throws(() => createServeur({}), /VERIF_SECRET/)

  let instant = 0
  const { url, poster, journaux, appelsSonde, connexions, fermer } = await serveurDeTest({
    limiteur: creerLimiteur({ maintenant: () => instant }),
  })
  try {
    const sante = await fetch(`${url}/sante`)
    assert.equal(sante.status, 200)
    assert.equal(await sante.text(), 'ok')

    const demande = { domaine: 'exemple.fr', adresses: ['rh@exemple.fr', 'Jean.Dupont@exemple.fr'] }
    assert.equal((await poster(demande, {})).status, 401)
    assert.equal((await poster(demande, { Authorization: `Bearer ${'x'.repeat(40)}` })).status, 401)
    assert.equal((await poster(demande, { Authorization: SECRET })).status, 401)
    assert.equal((await poster({ domaine: 'exemple.fr', adresses: [`${'a'.repeat(3000)}@exemple.fr`] })).status, 413)
    assert.equal((await poster('{pas du json')).status, 400)
    const horsDomaine = await poster({ domaine: 'exemple.fr', adresses: ['rh@autre.fr'] })
    assert.equal(horsDomaine.status, 400)
    assert.equal((await horsDomaine.json()).erreur, 'adresse_hors_domaine')
    assert.equal((await poster({ domaine: 'exemple.fr', adresses: ['rh@sous.exemple.fr'] })).status, 400)
    assert.equal((await poster({ domaine: '10.0.0.1', adresses: ['rh@10.0.0.1'] })).status, 400)
    assert.equal((await poster({ domaine: 'exemple.fr', adresses: ['a@exemple.fr', 'b@exemple.fr', 'c@exemple.fr', 'd@exemple.fr', 'e@exemple.fr'] })).status, 400)
    const prive = await poster({ domaine: 'interne.fr', adresses: ['rh@interne.fr'] })
    assert.equal(prive.status, 400)
    assert.equal((await prive.json()).erreur, 'mx_interdit')
    assert.equal((await poster({ domaine: 'inconnu.fr', adresses: ['rh@inconnu.fr'] })).status, 422)
    assert.equal(appelsSonde.length, 0, 'aucune sonde avant une demande complète et saine')

    const ok = await poster(demande)
    assert.equal(ok.status, 200)
    assert.deepEqual(await ok.json(), {
      domaine: 'exemple.fr',
      fournisseur: 'autre',
      catchAll: false,
      joignable: true,
      resultats: [{ email: 'rh@exemple.fr', conclusion: 'valide' }, { email: 'jean.dupont@exemple.fr', conclusion: 'invalide' }],
      bloque: false,
    })
    assert.deepEqual(appelsSonde[0].mx, ['mx1.exemple.fr', 'mx2.exemple.fr'])
    assert.equal(appelsSonde[0].heloName, 'verif.spontao.example')
    assert.equal(appelsSonde[0].mailFrom, '')
    appelsSonde[0].connecter('mx1.exemple.fr', 2525)
    assert.deepEqual(connexions, [{ host: IP_PUBLIQUE, port: 25 }], 'IP résolue et port 25, quoi qu’on demande')

    instant = 1000
    const tropTot = await poster(demande)
    assert.equal(tropTot.status, 429)
    assert.equal(tropTot.headers.get('retry-after'), '29')

    assert.ok(journaux.length >= 10)
    for (const ligne of journaux) {
      assert.ok(!ligne.includes('@') && !ligne.includes('dupont'), 'aucune adresse dans les journaux')
      assert.deepEqual(Object.keys(JSON.parse(ligne)), ['domaine', 'adresses', 'valides', 'invalides', 'catchAll', 'inconnues', 'bloque', 'statut', 'ms'])
    }
  } finally {
    await fermer()
  }
})

test('HTTP : délai global dépassé → 504 et sonde interrompue', async () => {
  let interrompue = false
  const { poster, fermer } = await serveurDeTest({
    delaiGlobalMs: 100,
    sonder: ({ signal }) => new Promise((resoudre) => {
      signal.addEventListener('abort', () => { interrompue = true; resoudre({ mx: null, resultats: [], catchAll: null, bloque: false }) })
    }),
  })
  try {
    const reponse = await poster({ domaine: 'google.fr', adresses: ['rh@google.fr'] })
    assert.equal(reponse.status, 504)
    assert.equal(interrompue, true)
  } finally {
    await fermer()
  }
})

test('HTTP : échéance dépassée avant ou pendant le DNS → 504, aucun rejet non géré', async () => {
  const nonGeres = []
  const surRejet = (raison) => nonGeres.push(raison)
  process.on('unhandledRejection', surRejet)
  const absent = () => Object.assign(new Error('absent'), { code: 'ENOTFOUND' })
  const echoueDans = (ms) => new Promise((_, rejeter) => setTimeout(() => rejeter(absent()), ms))
  try {
    // Corps arrivé après l'échéance : aucune résolution n'est même lancée.
    let appelsMx = 0
    const expire = await serveurDeTest({ delaiGlobalMs: 0, resoudreMx: () => { appelsMx += 1; return echoueDans(20) } })
    try {
      const reponse = await expire.poster({ domaine: 'exemple.fr', adresses: ['rh@exemple.fr'] })
      assert.equal(reponse.status, 504)
      assert.equal((await reponse.json()).erreur, 'delai')
      assert.equal(appelsMx, 0)
    } finally {
      await expire.fermer()
    }

    // Échéance atteinte pendant la résolution d'un MX de secours qui échoue ensuite.
    const pendant = await serveurDeTest({
      delaiGlobalMs: 60,
      resoudreA: (hote) => (hote === 'mx1.exemple.fr' ? Promise.resolve([IP_PUBLIQUE]) : echoueDans(150)),
    })
    try {
      assert.equal((await pendant.poster({ domaine: 'exemple.fr', adresses: ['rh@exemple.fr'] })).status, 504)
      assert.equal(pendant.appelsSonde.length, 0)
    } finally {
      await pendant.fermer()
    }
    await pause(200)
  } finally {
    process.off('unhandledRejection', surRejet)
  }
  assert.deepEqual(nonGeres, [])
})

test('HTTP : DNS en panne → 503, MX nul → 422, corps découpé trop gros → 413', async () => {
  const { url, poster, appelsSonde, journaux, fermer } = await serveurDeTest({
    resoudreMx: async (domaine) => {
      if (domaine === 'panne.fr') throw Object.assign(new Error('panne'), { code: 'ESERVFAIL' })
      if (domaine === 'nul.fr') return [{ exchange: '', priority: 0 }]
      if (domaine === 'point.fr') return [{ exchange: '.', priority: 0 }]
      throw Object.assign(new Error('absent'), { code: 'ENOTFOUND' })
    },
  })
  try {
    const panne = await poster({ domaine: 'panne.fr', adresses: ['rh@panne.fr'] })
    assert.equal(panne.status, 503)
    assert.equal((await panne.json()).erreur, 'dns_indisponible')
    for (const domaine of ['nul.fr', 'point.fr']) {
      const nul = await poster({ domaine, adresses: [`rh@${domaine}`] })
      assert.equal(nul.status, 422)
      assert.equal((await nul.json()).erreur, 'sans_mx')
    }

    // Sans Content-Length : seule la lecture du corps peut arrêter la demande.
    const decoupe = await new Promise((resoudre, rejeter) => {
      const requete = http.request(`${url}/verifier`, {
        method: 'POST', agent: false, headers: { Authorization: `Bearer ${SECRET}`, 'Content-Type': 'application/json' },
      }, (reponse) => {
        let corps = ''
        reponse.on('data', (morceau) => { corps += morceau })
        reponse.on('end', () => resoudre({ statut: reponse.statusCode, corps, entete: requete.getHeader('transfer-encoding') }))
      })
      requete.on('error', rejeter)
      for (let i = 0; i < 3; i += 1) requete.write(`{"domaine":"exemple.fr","x":"${'a'.repeat(1000)}`)
      requete.end('"}')
    })
    assert.equal(decoupe.statut, 413)
    assert.equal(JSON.parse(decoupe.corps).erreur, 'corps_trop_gros')
    assert.equal(appelsSonde.length, 0)
    assert.equal(JSON.parse(journaux.at(-1)).statut, 413)
  } finally {
    await fermer()
  }
})

test('HTTP : échéance pendant une vraie session SMTP → 504, session interrompue et sockets fermés', async () => {
  const muet = await fauxSmtp({ repondre: (ligne) => (/^RCPT/i.test(ligne) ? null : scenario({})(ligne)) })
  const { poster, fermer } = await serveurDeTest({
    delaiGlobalMs: 300,
    sonder: sonderBoites,
    connecterTcp: () => muet.connecter(),
  })
  try {
    const reponse = await poster({ domaine: 'exemple.fr', adresses: ['rh@exemple.fr'] })
    assert.equal(reponse.status, 504)
    assert.ok(muet.commandes.some((commande) => commande.startsWith('RCPT TO:')))
    assert.ok(await attendre(() => muet.connexionsOuvertes === 0), 'socket SMTP fermé après l’échéance')
    assert.ok(sansData(muet.commandes))
  } finally {
    await fermer()
    await muet.fermer()
  }
})

test('HTTP : limite de débit par domaine du MX et par IP jointe, pas seulement par nom', async () => {
  let instant = 0
  const mx = { 'a.fr': 'mx0a-0001.pphosted.com', 'b.fr': 'mx0a-0002.pphosted.com', 'c.fr': 'mail.c.fr', 'd.fr': 'mail.d.fr' }
  const ips = { 'mx0a-0001.pphosted.com': '148.163.1.1', 'mx0a-0002.pphosted.com': '148.163.2.2', 'mail.c.fr': '93.184.216.50', 'mail.d.fr': '93.184.216.50' }
  const { poster, fermer } = await serveurDeTest({
    limiteur: creerLimiteur({ maintenant: () => instant, parSessionMs: 0 }),
    resoudreMx: async (domaine) => [{ exchange: mx[domaine], priority: 10 }],
    resoudreA: async (hote) => [ips[hote]],
  })
  try {
    assert.equal((await poster({ domaine: 'a.fr', adresses: ['rh@a.fr'] })).status, 200)
    instant = 5000
    const memeFiltre = await poster({ domaine: 'b.fr', adresses: ['rh@b.fr'] })
    assert.equal(memeFiltre.status, 429, 'un autre client du même filtre mutualisé attend')
    assert.equal(memeFiltre.headers.get('retry-after'), '25')
    assert.equal((await poster({ domaine: 'c.fr', adresses: ['rh@c.fr'] })).status, 200)
    instant = 10_000
    const memeIp = await poster({ domaine: 'd.fr', adresses: ['rh@d.fr'] })
    assert.equal(memeIp.status, 429, 'un autre nom sur la même IP attend')
    assert.equal(memeIp.headers.get('retry-after'), '25')
  } finally {
    await fermer()
  }
})

test('HTTP : deux MX au plus, et pause de toutes les sessions quand aucun MX ne répond', async () => {
  let instant = 0
  let muet = true
  const { poster, appelsSonde, fermer } = await serveurDeTest({
    limiteur: creerLimiteur({ maintenant: () => instant }),
    resoudreMx: async () => [
      { exchange: 'mx1.muet.fr', priority: 10 }, { exchange: 'mx2.muet.fr', priority: 20 }, { exchange: 'mx3.muet.fr', priority: 30 },
    ],
    sonder: async (args) => {
      appelsSonde.push(args)
      if (muet) return { mx: null, catchAll: null, bloque: false, resultats: [], erreur: 'injoignable' }
      return { mx: args.mx[0], catchAll: false, bloque: false, resultats: args.adresses.map((email) => ({ email, etat: 'accepte' })) }
    },
  })
  try {
    const sansReponse = await poster({ domaine: 'muet.fr', adresses: ['rh@muet.fr'] })
    assert.equal(sansReponse.status, 200)
    assert.equal((await sansReponse.json()).joignable, false)
    assert.deepEqual(appelsSonde[0].mx, ['mx1.muet.fr', 'mx2.muet.fr'], 'chaque MX essayé est une connexion comptée')

    instant = 60_000
    const enPause = await poster({ domaine: 'autre.fr', adresses: ['rh@autre.fr'] })
    assert.equal(enPause.status, 429, 'un silence suspend aussi les autres domaines')
    assert.equal(enPause.headers.get('retry-after'), '60')

    instant = 120_000
    muet = false
    assert.equal((await poster({ domaine: 'autre.fr', adresses: ['rh@autre.fr'] })).status, 200)
    assert.equal(appelsSonde.length, 2)
  } finally {
    await fermer()
  }
})

test('client Edge : lit la réponse, transforme les erreurs HTTP en smtp_indisponible', async () => {
  const appels = []
  const reponse = (status, corps, entetes = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (nom) => entetes[nom.toLowerCase()] ?? null },
    json: async () => corps,
  })
  const options = (fetchImplementation) => ({ url: 'https://verif.exemple.fr', secret: SECRET, fetchImplementation })

  const lu = await verifierParSmtp({ domaine: 'Exemple.fr', adresses: ['RH@exemple.fr', 'contact@exemple.fr'] }, options(async (url, init) => {
    appels.push({ url: String(url), init })
    return reponse(200, {
      domaine: 'exemple.fr', fournisseur: 'google', catchAll: false, joignable: true, bloque: false,
      resultats: [{ email: 'rh@exemple.fr', conclusion: 'valide' }, { email: 'contact@exemple.fr', conclusion: 'etrange' }],
    })
  }))
  assert.equal(appels[0].url, 'https://verif.exemple.fr/verifier')
  assert.equal(appels[0].init.method, 'POST')
  assert.equal(appels[0].init.headers.Authorization, `Bearer ${SECRET}`)
  assert.deepEqual(JSON.parse(appels[0].init.body), { domaine: 'exemple.fr', adresses: ['rh@exemple.fr', 'contact@exemple.fr'] })
  assert.ok(!appels[0].url.includes(SECRET) && !appels[0].url.includes('@'))
  assert.deepEqual(lu.resultats, [{ email: 'rh@exemple.fr', conclusion: 'valide' }, { email: 'contact@exemple.fr', conclusion: 'inconnu' }])
  assert.equal(lu.fournisseur, 'google')

  const demande = { domaine: 'exemple.fr', adresses: ['rh@exemple.fr'] }
  const echec = (status, corps, entetes) => verifierParSmtp(demande, options(async () => reponse(status, corps, entetes)))
  await assert.rejects(echec(503, { erreur: 'dns_indisponible' }), (e) => e.message === 'smtp_indisponible' && e.retryable === true && e.raison === 'dns_indisponible')
  await assert.rejects(echec(429, { erreur: 'trop_tot' }, { 'retry-after': '29' }), (e) => e.retryable === true && e.retryAfterS === 29)
  await assert.rejects(echec(401, { erreur: 'non_autorise' }), (e) => e.message === 'smtp_indisponible' && e.retryable === false && e.status === 401)
  await assert.rejects(echec(400, { erreur: 'rh@exemple.fr refusée' }), (e) => e.retryable === false && e.raison === null && !e.message.includes('@'))
  await assert.rejects(echec(200, { domaine: 'autre.fr', resultats: [] }), (e) => e.message === 'smtp_indisponible' && e.raison === 'reponse_incoherente')
  await assert.rejects(
    verifierParSmtp(demande, options(async () => { throw new TypeError('fetch failed') })),
    (e) => e.message === 'smtp_indisponible' && e.retryable === true,
  )
  await assert.rejects(
    verifierParSmtp(demande, {
      ...options((_, init) => new Promise((_, rejeter) => init.signal.addEventListener('abort', () => rejeter(new Error('abort'))))),
      timeoutMs: 20,
    }),
    (e) => e.message === 'smtp_indisponible' && e.retryable === true,
  )
  await assert.rejects(verifierParSmtp(demande, { url: 'http://verif.exemple.fr', secret: SECRET }), TypeError)
  await assert.rejects(verifierParSmtp(demande, { url: 'https://verif.exemple.fr', secret: 'court' }), TypeError)
  await assert.rejects(verifierParSmtp({ domaine: 'exemple.fr', adresses: [] }, options(async () => null)), TypeError)
})

test('sonde : identité de l’IP, listes noires, lignes par domaine et rapport Markdown', async () => {
  const ip = '192.0.2.10'
  const dns = {
    reverse: async () => ['verif.spontao.example.'],
    resolve4: async (nom) => {
      if (nom === 'verif.spontao.example') return [ip]
      if (nom === '10.2.0.192.zen.spamhaus.org') return ['127.255.255.254']
      if (nom === '10.2.0.192.bl.spamcop.net') return ['127.0.0.2']
      throw Object.assign(new Error('absent'), { code: 'ENOTFOUND' })
    },
  }
  const verification = await verifierIp(ip, 'verif.spontao.example', dns)
  assert.deepEqual(verification.ptr, ['verif.spontao.example'])
  assert.equal(verification.fcrdns, true)
  assert.equal(verification.heloConfirme, true)
  assert.deepEqual(verification.listes.map((l) => l.resultat.split(' ')[0]), ['refus', 'non', 'listée'])

  assert.deepEqual(
    await lireDomaines(['exemple.fr', '--fichier', 'liste.txt', 'pas un domaine', '10.0.0.1'], async () => '# commentaire\nGoogle.fr\nexemple.fr\n'),
    ['exemple.fr', 'google.fr'],
  )

  const appels = []
  const ligne = await sonderDomaine('google.fr', {
    heloName: 'verif.spontao.example',
    resoudreMx: async () => [{ exchange: 'aspmx.l.google.com', priority: 1 }],
    resoudreA: async () => ['142.250.1.26'],
    sonder: async (args) => {
      appels.push(args)
      return { mx: args.mx[0], catchAll: null, bloque: false, temoin: { code: 450, enhanced: '4.2.1', texte: 'try again later', etat: 'inconnu' }, resultats: [] }
    },
  })
  assert.deepEqual(appels[0].adresses, [], 'seule l’adresse aléatoire est sondée')
  assert.equal(ligne.fournisseur, 'google')
  assert.equal(ligne.greylisting, true)
  const sansMx = await sonderDomaine('inconnu.fr', { heloName: 'verif.spontao.example', resoudreMx: async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }) }, resoudreA: async () => [] })
  assert.equal(sansMx.etape, 'aucun MX')

  const rapport = rapportMarkdown({ date: '2026-10-01', ip, heloName: 'verif.spontao.example', verification, lignes: [ligne, sansMx] })
  assert.match(rapport, /\| google \| 1 \| 1 \| 0 \| 1 \| 0 \|/)
  assert.match(rapport, /FCrDNS \(le PTR revient vers l’IP\) : oui/)
  assert.ok(!rapport.includes('@'))
  assert.equal(ipInterdite('192.168.1.1'), true)
  assert.equal(ipInterdite('100.64.0.1'), true)
  assert.equal(ipInterdite('::1'), true)
  assert.equal(ipInterdite(IP_PUBLIQUE), false)
})
