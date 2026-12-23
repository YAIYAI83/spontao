// Lecture des réponses SMTP : que dit le serveur d'une adresse, et que peut-on
// en conclure honnêtement ?
//
// Le doute l'emporte toujours. Classer à tort une adresse « inexistante »
// ferait écarter une vraie boîte ; la classer « inconnue » ne coûte rien. Seuls
// les refus explicites de destinataire comptent donc comme inexistants, et
// seul un « oui » d'un serveur qui a refusé l'adresse tirée au hasard vaut
// « valide ».

// Codes enrichis (RFC 3463) qui désignent le destinataire lui-même. 5.4.1 est
// celui de Microsoft 365 : « Recipient address rejected: Access denied », que
// son annuaire renvoie pour une boîte absente.
const INEXISTANT_ENRICHI = new Set(['5.1.1', '5.1.0', '5.1.10', '5.4.1'])
// Codes de l'expéditeur : notre MAIL FROM refusé au moment du RCPT ne dit rien
// du destinataire.
const ENRICHI_EXPEDITEUR = new Set(['5.1.7', '5.1.8'])
// Les serveurs français répondent parfois en français ; le texte est lu octet
// par octet, d'où des motifs sans accent ni apostrophe fixe.
const INEXISTANT_TEXTE = /user unknown|unknown user|does not exist|doesn'?t exist|no such user|no such mailbox|recipient address rejected|mailbox unavailable|invalid recipient|unknown recipient|recipient unknown|mailbox not found|destinataire inconnu|utilisateur inconnu|adresse inconnue|destinataire invalide|n.{1,3}existe pas/i

// Une liste noire nommée ne laisse aucun doute, quel que soit le code.
const BLOCAGE_NOMME = /spamhaus|spamcop|barracuda|sorbs|blacklist|black list|blocklist|block list|dnsbl|blocked using|liste noire/i
// Ces mots-là ne pèsent qu'avec un refus de politique (554 ou 5.7.x) : « policy »
// ou « reverse » peuvent traîner ailleurs.
const BLOCAGE_POLITIQUE = /blocked|banned|\bptr\b|reverse|policy|access denied|reputation|unsolicited|spam|bloqu|politique/i

/**
 * Classe une réponse à RCPT TO (ou à une étape antérieure) :
 * 'accepte' | 'inexistant' | 'inconnu' | 'bloque'.
 */
export function classerReponse(code, enhanced, texte) {
  const valeur = Number(code)
  const enrichi = String(enhanced || '').trim()
  const message = String(texte || '')
  if (valeur === 250 || valeur === 251) return 'accepte'
  // 4xx : temporaire, le plus souvent du greylisting. Rien n'est conclu.
  if (!(valeur >= 500 && valeur < 600)) return 'inconnu'

  const refusDeDestinataire = valeur === 550 || valeur === 551 || valeur === 553
  if (refusDeDestinataire && INEXISTANT_ENRICHI.has(enrichi)) return 'inexistant'
  if (BLOCAGE_NOMME.test(message)) return 'bloque'
  if ((valeur === 554 || enrichi.startsWith('5.7.')) && BLOCAGE_POLITIQUE.test(message)) return 'bloque'
  // Le texte ne tranche que si le code enrichi, quand il existe, porte sur
  // l'adresse (5.1.x). Postfix préfixe tout refus de ses règles de destinataire
  // par « Recipient address rejected: », qu'il s'agisse de SPF ou d'une règle
  // locale : sous 5.7.x, c'est une politique, pas une boîte absente.
  const texteRecevable = !enrichi || (enrichi.startsWith('5.1.') && !ENRICHI_EXPEDITEUR.has(enrichi))
  if (refusDeDestinataire && texteRecevable && INEXISTANT_TEXTE.test(message)) return 'inexistant'
  return 'inconnu'
}

/**
 * Conclusion pour une adresse : 'valide' seulement si le serveur a refusé
 * l'adresse aléatoire et accepté celle-ci. Un serveur qui accepte tout
 * (catch-all) ne prouve rien.
 */
export function conclure({ catchAll, etat } = {}) {
  if (etat === 'accepte' && catchAll === false) return 'valide'
  if (etat === 'inexistant') return 'invalide'
  if (catchAll === true) return 'catch_all'
  return 'inconnu'
}

// Les grands hébergeurs limitent par IP d'envoi sur tous leurs MX à la fois :
// on les regroupe pour que la limite de débit porte sur eux, pas sur un nom.
const FOURNISSEURS = [
  ['google', /(^|\.)(google|googlemail)\.com$/],
  ['microsoft', /(^|\.)(outlook|hotmail)\.com$/],
  ['ovh', /(^|\.)ovh\.(net|com)$/],
  ['ionos', /(^|\.)(ionos\.(fr|com|de|es|co\.uk)|1and1\.(fr|com|de)|kundenserver\.de|perfora\.net)$/],
  ['gandi', /(^|\.)gandi\.net$/],
  ['orange', /(^|\.)(orange|wanadoo)\.fr$|(^|\.)orange-business\.com$/],
]

/** Hébergeur de la messagerie d'après le nom du MX. */
export function classerFournisseur(hote) {
  const nom = String(hote || '').trim().toLowerCase().replace(/\.$/, '')
  for (const [fournisseur, motif] of FOURNISSEURS) if (motif.test(nom)) return fournisseur
  return 'autre'
}
