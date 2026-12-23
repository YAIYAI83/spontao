import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { chronometreLineaire } from './aide-duree.mjs'
import {
  EXTRAIT_MAX,
  configurationRedactionIa,
  coutEnDollars,
  domaineDuCourriel,
  extraitDuSite,
  pagesALire,
  phrasePourLettre,
  phraseSurEntreprise,
  validerPhrase,
} from '../functions/_shared/redaction-ia.mjs'

const HTML = { 'content-type': 'text/html; charset=utf-8' }
const CLE = 'cle-de-test-AIza000'
const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent'
const DINUM = 'https://recherche-entreprises.api.gouv.fr/search'
const SIREN = '812345678'

const ACCUEIL = `<!doctype html><html><head>
<title>Atelier Bois Clair – Menuiserie à Lyon</title>
<meta name="description" content="Atelier Bois Clair conçoit et fabrique du mobilier sur mesure en ch&ecirc;ne massif pour les restaurants et les boutiques de Lyon.">
<script>var secret = "ne pas lire ce script";</script>
<script type="application/ld+json">{"@type":"Organization","email":"contact@boisclair.fr"}</script>
</head><body>
<nav><a href="/">Accueil</a><a href="/contact">Contact</a><a href="/blog">Journal de l’atelier et actualités</a></nav>
<h1>Mobilier sur mesure pour les professionnels</h1>
<p>Depuis 2009, notre atelier dessine, fabrique et pose des agencements en bois massif pour les restaurants, les hôtels et les boutiques.</p>
<p>Écrivez à contact@boisclair.fr ou appelez le 04 78 12 34 56, détails sur https://www.boisclair.fr/realisations</p>
<div id="bandeau">Ce site utilise des cookies pour mesurer l’audience de ses pages.</div>
<footer>Mentions légales – Atelier Bois Clair SARL au capital de 10 000 euros</footer>
</body></html>`

const CONTACT = `<html><head><title>Contact – Atelier Bois Clair</title></head><body>
<h1>Nous contacter</h1>
<p>Notre équipe de six menuisiers répond aux demandes d’agencement de restaurants dans toute la région lyonnaise.</p>
<p>Recrutement : recrutement@boisclair.fr</p>
</body></html>`

const EXTRAIT = extraitDuSite([ACCUEIL, CONTACT])
const CANDIDAT = { metier: 'menuisier', contrat: 'alternance', competences: ['lecture de plans', 'travail du bois', 'rigueur'] }
const NOM = 'Atelier Bois Clair'
const BONNE_PHRASE = 'Votre atelier qui dessine et fabrique des agencements en bois massif pour les restaurants correspond au métier de menuisier que je souhaite apprendre.'

function valider(phrase) {
  return validerPhrase(phrase, { texteSite: EXTRAIT, nomEntreprise: NOM, candidat: CANDIDAT })
}

function reponseGemini(texte, usage = { promptTokenCount: 1200, candidatesTokenCount: 40 }) {
  return new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text: texte }] } }],
    usageMetadata: usage,
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}

// Faux fournisseur : chaque appel est gardé pour lire ce qui est parti.
function fournisseur(fabrique) {
  const appels = []
  const fetchImplementation = async (url, init) => {
    appels.push({ url: String(url), init, corps: String(init?.body ?? '') })
    return fabrique(url, init)
  }
  return { fetchImplementation, appels }
}

function demande(options = {}, entree = {}) {
  const journal = []
  const consommations = []
  return {
    journal,
    consommations,
    lancer: (fetchImplementation) => phraseSurEntreprise({
      entreprise: { nom: NOM },
      texteSite: EXTRAIT,
      // Des champs en trop ne doivent jamais partir chez le fournisseur.
      candidat: {
        ...CANDIDAT,
        prenom: 'Camille',
        firstName: 'Camille',
        email: 'camille.candidat@example.com',
        profileSentence: 'Mon parcours associe rédaction et analyse de résultats.',
      },
      ...entree,
    }, {
      cle: CLE,
      fetchImplementation,
      surConsommation: (usage) => consommations.push(usage),
      journaliser: (evenement) => journal.push(evenement),
      ...options,
    }),
  }
}

// ——— Extrait du site ———

test('extrait : texte lisible, sans script, JSON-LD, menu, pied de page, cookies ni coordonnées', () => {
  assert.match(EXTRAIT, /Atelier Bois Clair – Menuiserie à Lyon/)
  assert.match(EXTRAIT, /mobilier sur mesure en chêne massif/)
  assert.match(EXTRAIT, /agencements en bois massif pour les restaurants/)
  assert.match(EXTRAIT, /six menuisiers/)
  for (const absent of ['ne pas lire', '@type', 'Journal de l’atelier', 'capital de 10 000', 'cookies', '@', 'http', 'www', '04 78', '12 34 56']) {
    assert.equal(EXTRAIT.includes(absent), false, absent)
  }
})

// 100 Ko de base64 coûtaient 4 s, une page coupée dans une image 186 s : au-delà
// du plafond de CPU d'une fonction Edge (2 s), le brouillon devenait impossible.
test('extrait : une longue suite sans espace reste linéaire et ne passe pas', () => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const base64 = (taille) => Array.from({ length: Math.round(taille) }, (_, rang) => alphabet[(rang * 7919) % 64]).join('')
  const fois = (motif, n) => motif.repeat(Math.round(n))
  // Chaque page à l'échelle k (1 : la taille d'origine).
  const pages = {
    'base64 dans un paragraphe': (k) => `<p>Nous fabriquons des escaliers en chêne massif.</p><p>${base64(100_000 * k)}</p>`,
    'image dont le alt contient un chevron': (k) => `<p>Nous fabriquons des escaliers en chêne massif.</p><img alt="Avant > après" src="data:image/png;base64,${base64(72_000 * k)}">`,
    'page coupée dans une image': (k) => `<p>Nous fabriquons des escaliers en chêne massif.</p><img src="data:image/png;base64,${base64(600_000 * k)}`,
    'tracé SVG coupé': (k) => `<p>Nous fabriquons des escaliers en chêne massif.</p><path d="${fois('M10.5,20.3L', 8_700 * k)}`,
    'balises ouvertes sans fermeture': (k) => `<p>Nous fabriquons des escaliers en chêne massif.</p>${fois('<nav>x', 30_000 * k)}`,
    'adresses en rafale': (k) => `<p>Nous fabriquons des escaliers en chêne massif.</p><p>${fois('a@', 100_000 * k)}</p>`,
  }
  for (const [cas, fabriquer] of Object.entries(pages)) {
    // Moins de 100 ms au meilleur de trois essais ; sur une machine chargée
    // par la suite parallèle, linéaire (le quart de la page prend au moins
    // le sixième du temps) et sous les 2 s d'une fonction Edge
    // (aide-duree.mjs, chronometreLineaire).
    const { resultat: extrait, ok, detail } = chronometreLineaire(fabriquer, (html) => extraitDuSite([html]), { plafondMs: 100 })
    assert.ok(ok, `${cas} : ${detail}`)
    assert.match(extrait, /escaliers en chêne massif/, cas)
    assert.equal(/[A-Za-z0-9+/]{200}/.test(extrait), false, cas)
  }
})

test('extrait : coupé à 3 000 caractères sur un mot', () => {
  const long = `<p>${'Nous fabriquons des escaliers en chêne pour les maisons anciennes. '.repeat(30)}</p>`
  const pages = Array.from({ length: 2 }, (_, rang) => long.replace(/<p>/, `<p>Page ${rang} `))
  const extrait = extraitDuSite(pages.map((page, rang) => page.replace(/escaliers/g, `escaliers${rang}`)))
  assert.ok(extrait.length <= EXTRAIT_MAX)
  assert.ok(extrait.length > EXTRAIT_MAX * 0.8)
  assert.match(extrait, /\S$/)
})

// ——— Validation ———

test('validerPhrase accepte une phrase ancrée dans l’extrait', () => {
  assert.equal(valider(BONNE_PHRASE), BONNE_PHRASE)
  // Nom de l'entreprise et apostrophe droite, rendue typographique.
  const avecNom = 'Chez Atelier Bois Clair, l\'agencement en bois massif des restaurants et des boutiques rejoint le métier de menuisier que je veux apprendre.'
  assert.equal(valider(avecNom), avecNom.replace("l'agencement", 'l’agencement'))
  // Un chiffre écrit dans l'extrait reste permis.
  assert.ok(valider('Depuis 2009, votre atelier fabrique des agencements en bois massif pour les restaurants, ce qui rejoint mon projet de menuisier.'))
})

test('validerPhrase refuse ce que l’extrait ne dit pas ou ce que la lettre ne doit pas dire', () => {
  const refusees = {
    'chiffre inventé': 'Depuis 1998, votre atelier fabrique des agencements en bois massif pour les restaurants, ce qui rejoint mon projet de menuisier.',
    'nom propre inventé': 'Votre atelier fabrique des agencements en bois massif pour Ikea et les restaurants, ce qui rejoint mon souhait de devenir menuisier.',
    'superlatif « leader »': 'Leader de l’agencement en bois massif à Lyon, votre atelier correspond au métier de menuisier que je souhaite apprendre.',
    'superlatif « meilleur »': 'Votre atelier réalise les meilleurs agencements en bois massif pour les restaurants, ce qui rejoint mon souhait de devenir menuisier.',
    'lien': 'Votre atelier présenté sur www.boisclair.fr fabrique des agencements en bois massif, ce qui rejoint mon souhait de devenir menuisier.',
    'adresse': 'Votre atelier joignable à contact@boisclair.fr fabrique des agencements en bois massif, ce qui rejoint mon souhait de devenir menuisier.',
    'deux phrases': 'Votre atelier fabrique des agencements en bois massif. Je souhaite apprendre le métier de menuisier à vos côtés.',
    'point d’exclamation': 'Votre atelier fabrique des agencements en bois massif pour les restaurants, et je souhaite apprendre le métier de menuisier !',
    '« nous »': 'Nous partageons votre goût pour les agencements en bois massif destinés aux restaurants et je souhaite devenir menuisier.',
    'accord de genre': 'Je suis motivé par vos agencements en bois massif pour les restaurants et je souhaite apprendre le métier de menuisier.',
    'passe-partout': 'Votre entreprise correspond parfaitement au métier de menuisier que je souhaite apprendre en alternance.',
    'guillemets': 'Votre atelier qui « dessine et fabrique » des agencements en bois massif correspond au métier de menuisier que je souhaite apprendre.',
    'emoji': 'Votre atelier qui dessine et fabrique des agencements en bois massif correspond au métier de menuisier que je souhaite apprendre 🙂.',
    'retour à la ligne': 'Votre atelier qui dessine et fabrique des agencements en bois massif\ncorrespond au métier de menuisier que je souhaite apprendre.',
    'trop courte': 'Votre atelier en bois massif me plaît.',
    'trop longue': `${BONNE_PHRASE.slice(0, -1)}, et ${'les agencements en bois massif pour les restaurants '.repeat(2)}me conviennent.`,
    'sans « je » ni « vous »': 'L’atelier dessine et fabrique des agencements en bois massif pour les restaurants, un travail de menuisier à part entière.',
  }
  for (const [cas, phrase] of Object.entries(refusees)) assert.equal(valider(phrase), null, cas)
  assert.equal(validerPhrase(null, { texteSite: EXTRAIT }), null)
})

test('un superlatif écrit par l’entreprise elle-même reste permis', () => {
  const extrait = `${EXTRAIT}\nAtelier de référence pour l’agencement de restaurants à Lyon.`
  const phrase = 'Votre atelier de référence pour l’agencement de restaurants en bois massif correspond au métier de menuisier que je souhaite apprendre.'
  assert.equal(validerPhrase(phrase, { texteSite: EXTRAIT, nomEntreprise: NOM, candidat: CANDIDAT }), null)
  assert.equal(validerPhrase(phrase, { texteSite: extrait, nomEntreprise: NOM, candidat: CANDIDAT }), phrase)
})

// Chaque refus a son jumeau accepté : c'est bien le défaut visé qui est refusé,
// pas un autre mot de la phrase.
const FIN = 'pour les restaurants, ce qui rejoint le métier de menuisier que je vise.'

test('validerPhrase contrôle aussi le premier mot', () => {
  assert.equal(valider('Ikea confie à votre atelier ses agencements en bois massif pour les restaurants, ce qui rejoint mon souhait de devenir menuisier.'), null)
  assert.equal(valider('Primé pour ses agencements en bois massif destinés aux restaurants, votre atelier correspond au métier de menuisier que je souhaite apprendre.'), null)
  // Un sigle de deux lettres échappe au contrôle des mots : seule la majuscule
  // du premier mot le refuse.
  assert.equal(valider(`H&M et vous fabriquez des agencements en bois massif ${FIN}`), null)
  assert.ok(valider(`Vous fabriquez des agencements en bois massif ${FIN}`))
})

test('validerPhrase refuse un nombre en lettres absent de l’extrait', () => {
  assert.equal(valider(`Depuis vingt ans, votre atelier fabrique des agencements en bois massif ${FIN}`), null)
  assert.equal(valider(`Votre équipe de cinquante personnes fabrique des agencements en bois massif ${FIN}`), null)
  assert.equal(valider(`Votre équipe de douze menuisiers fabrique des agencements en bois massif ${FIN}`), null)
  assert.equal(valider(`Votre deuxième atelier fabrique des agencements en bois massif ${FIN}`), null)
  // « six menuisiers » est écrit dans l'extrait.
  assert.ok(valider(`Votre équipe de six menuisiers fabrique des agencements en bois massif ${FIN}`))
})

test('validerPhrase refuse superlatifs, classements et flatteries absents de l’extrait', () => {
  const refusees = [
    `Votre atelier, le plus ancien de Lyon, fabrique des agencements en bois massif ${FIN}`,
    'Premier fabricant d’agencements en bois massif de Lyon, votre atelier correspond au métier de menuisier que je souhaite apprendre.',
    'Votre savoir-faire reconnu dans les agencements en bois massif pour les restaurants rejoint le métier de menuisier que je souhaite apprendre.',
    'Votre atelier, l’un des fabricants d’agencements en bois massif de Lyon, rejoint le métier de menuisier que je souhaite apprendre.',
    `Votre atelier fabrique les agencements en bois massif les plus demandés ${FIN}`,
    `Votre atelier, seul à fabriquer des agencements en bois massif ${FIN}`,
  ]
  for (const phrase of refusees) assert.equal(valider(phrase), null, phrase)
  assert.ok(valider(`Votre atelier de Lyon fabrique des agencements en bois massif ${FIN}`))
  assert.ok(valider('Votre savoir-faire dans les agencements en bois massif pour les restaurants rejoint le métier de menuisier que je souhaite apprendre.'))
  // Écrit par l'entreprise elle-même, le classement reste permis mot pour mot.
  const extrait = `${EXTRAIT}\nLe plus ancien atelier de menuiserie de la Croix-Rousse.`
  const phrase = `Votre atelier, le plus ancien de la Croix-Rousse, fabrique des agencements en bois massif ${FIN}`
  assert.equal(validerPhrase(phrase, { texteSite: extrait, nomEntreprise: NOM, candidat: CANDIDAT }), phrase)
})

test('validerPhrase refuse tout mot que ni l’extrait, ni la lettre, ni le profil à sa place ne fournissent', () => {
  const refusees = {
    'activités inventées': 'Votre atelier, qui restaure aussi des monuments historiques et exporte ses agencements en bois massif, correspond au métier de menuisier que je vise.',
    'valeurs inventées': 'Votre engagement pour un artisanat durable et des agencements en bois massif éco-responsables rejoint le métier de menuisier que je vise.',
    'recrutement inventé': 'Vous recrutez actuellement des apprentis pour vos agencements en bois massif, ce qui rejoint le métier de menuisier que je vise.',
    'client en minuscules': `Votre atelier fabrique des agencements en bois massif pour ikea et les restaurants, ce qui rejoint le métier de menuisier que je vise.`,
    'expérience inventée': 'Ayant déjà posé des agencements en bois massif dans trois restaurants, je pourrais rejoindre votre atelier au métier de menuisier.',
    'parcours inventé': 'Fort de deux années passées en restauration, je souhaite rejoindre votre atelier qui fabrique des agencements en bois massif.',
    'disponibilité inventée': 'Disponible dès lundi, je souhaite rejoindre votre atelier qui fabrique des agencements en bois massif pour les restaurants.',
    'relation inventée': 'Comme Marie Dupont me l’a conseillé, votre atelier fabrique des agencements en bois massif que je souhaite apprendre.',
    'autre contrat que le sien': 'Votre atelier fabrique des agencements en bois massif pour les restaurants, et je souhaite apprendre en stage le métier de menuisier.',
  }
  for (const [cas, phrase] of Object.entries(refusees)) assert.equal(valider(phrase), null, cas)
  assert.ok(valider('Votre atelier fabrique des agencements en bois massif pour les restaurants, et je souhaite apprendre en alternance le métier de menuisier.'))
})

test('le recrutement n’est jamais affirmé, même quand la page en parle', () => {
  const extrait = `${EXTRAIT}\nRecrutement d’apprentis menuisiers pour nos agencements en bois massif.`
  const phrase = `Vous recrutez des menuisiers pour vos agencements en bois massif ${FIN}`
  assert.equal(validerPhrase(phrase, { texteSite: extrait, nomEntreprise: NOM, candidat: CANDIDAT }), null)
  assert.ok(validerPhrase(`Votre atelier forme des menuisiers pour vos agencements en bois massif ${FIN}`, {
    texteSite: `${EXTRAIT}\nNotre atelier forme des menuisiers.`,
    nomEntreprise: NOM,
    candidat: CANDIDAT,
  }))
})

test('une compétence du candidat ne décrit jamais l’entreprise', () => {
  const candidat = { ...CANDIDAT, competences: ['Excel', 'rigueur'] }
  const verifier = (phrase) => validerPhrase(phrase, { texteSite: EXTRAIT, nomEntreprise: NOM, candidat })
  assert.equal(verifier(`Votre atelier fabrique sous Excel des agencements en bois massif ${FIN}`), null)
  assert.equal(verifier('Votre atelier, qui pilote ses agencements en bois massif sous Excel, correspond au métier de menuisier que je vise.'), null)
  assert.ok(verifier(`Votre atelier fabrique des agencements en bois massif ${FIN}`))
  // Dite par la personne, la compétence a sa place.
  assert.ok(valider('Votre atelier fabrique des agencements en bois massif pour les restaurants, où je pourrais mettre ma rigueur au service du métier de menuisier.'))
  assert.ok(valider('Votre atelier fabrique des agencements en bois massif pour les restaurants, où je pourrais mettre ma lecture de plans au service du métier de menuisier.'))
  // « votre rigueur » : la compétence de la personne prêtée à l'entreprise.
  assert.equal(valider('Votre atelier fabrique des agencements en bois massif pour les restaurants, ce qui rejoint ma lecture de plans et votre rigueur au métier de menuisier.'), null)
})

test('validerPhrase refuse les tournures accordées au genre de la personne', () => {
  const refusees = [
    'Formé à la lecture de plans, je souhaite rejoindre votre atelier qui fabrique des agencements en bois massif pour les restaurants.',
    'Je me suis formé au travail du bois et je souhaite rejoindre votre atelier qui fabrique des agencements en bois massif.',
    'Je me sens prêt à apprendre le métier de menuisier dans votre atelier qui fabrique des agencements en bois massif.',
    'Votre atelier fabrique des agencements en bois massif pour les restaurants et j’en serais fier comme futur menuisier.',
    'Impressionné par vos agencements en bois massif pour les restaurants, je souhaite apprendre le métier de menuisier.',
    'Votre atelier fabrique des agencements en bois massif pour les restaurants, que je souhaite rejoindre comme futur apprenti.',
    'Jeune diplômé, je vois dans vos agencements en bois massif pour les restaurants le métier de menuisier que je souhaite apprendre.',
    'Déterminé à apprendre, je souhaite rejoindre votre atelier qui fabrique des agencements en bois massif pour les restaurants.',
  ]
  for (const phrase of refusees) assert.equal(valider(phrase), null, phrase)
  assert.ok(valider('J’apprends le travail du bois et je souhaite rejoindre votre atelier qui fabrique des agencements en bois massif.'))
  assert.ok(valider('Vos agencements en bois massif pour les restaurants rejoignent le métier de menuisier que je souhaite apprendre.'))

  // Même quand l'extrait emploie le mot, l'accord reste refusé.
  const extrait = `${EXTRAIT}\nNotre atelier a été fondé par une menuisière fière de son métier, installé à Lyon.`
  const verifier = (phrase) => validerPhrase(phrase, { texteSite: extrait, nomEntreprise: NOM, candidat: CANDIDAT })
  assert.equal(verifier('Fière de vos agencements en bois massif pour les restaurants, je souhaite apprendre le métier de menuisier.'), null)
  assert.equal(verifier('Votre atelier fabrique des agencements en bois massif pour les restaurants et j’ai été menuisier dans un atelier de bois.'), null)
  // Participe en tête suivi d'une virgule : refusé par prudence, même quand il
  // se rapporte à l'entreprise.
  assert.equal(verifier(`Installé à Lyon, votre atelier fabrique des agencements en bois massif ${FIN}`), null)
  assert.ok(verifier(`Votre atelier fabrique des agencements en bois massif ${FIN}`))
})

// ——— Fournisseur ———

test('Gemini : clé en en-tête, aucun outil, rien du candidat hors métier, contrat et compétences', async () => {
  const faux = fournisseur(() => reponseGemini(JSON.stringify({ phrase: BONNE_PHRASE })))
  const essai = demande()
  assert.equal(await essai.lancer(faux.fetchImplementation), BONNE_PHRASE)
  assert.equal(faux.appels.length, 1)
  const [{ url, init, corps }] = faux.appels
  assert.equal(url, GEMINI_URL)
  assert.equal(url.includes(CLE), false)
  assert.equal(init.headers['x-goog-api-key'], CLE)
  assert.equal(corps.includes(CLE), false)
  const charge = JSON.parse(corps)
  assert.equal('tools' in charge, false)
  assert.equal('toolConfig' in charge, false)
  assert.equal(/google_?search|googleSearch|retrieval/i.test(corps), false)
  for (const prive of ['Camille', 'camille.candidat', 'example.com', 'Mon parcours', '@']) assert.equal(corps.includes(prive), false, prive)
  for (const permis of ['Atelier Bois Clair', 'menuisier', 'une alternance', 'lecture de plans, travail du bois, rigueur', 'agencements en bois massif']) {
    assert.ok(corps.includes(permis), permis)
  }
  assert.deepEqual(essai.consommations, [{
    fournisseur: 'gemini',
    modele: 'gemini-2.5-flash-lite',
    jetonsEntree: 1200,
    jetonsSortie: 40,
    coutDollars: 0.000136,
  }])
  assert.deepEqual(essai.journal, [{ evenement: 'redaction_ia', code: 'ok' }])
})

test('OpenAI : clé en en-tête, aucun outil, rien de conservé', async () => {
  const faux = fournisseur(() => new Response(JSON.stringify({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ phrase: BONNE_PHRASE }) }] }],
    usage: { input_tokens: 1000, output_tokens: 100 },
  }), { status: 200, headers: { 'content-type': 'application/json' } }))
  const essai = demande({ fournisseur: 'openai' })
  assert.equal(await essai.lancer(faux.fetchImplementation), BONNE_PHRASE)
  const [{ url, init, corps }] = faux.appels
  assert.equal(url, 'https://api.openai.com/v1/responses')
  assert.equal(init.headers.Authorization, `Bearer ${CLE}`)
  const charge = JSON.parse(corps)
  assert.equal(charge.model, 'gpt-5-nano')
  assert.equal(charge.store, false)
  assert.equal('tools' in charge, false)
  assert.equal(/web_search/.test(corps), false)
  assert.equal(corps.includes('Camille'), false)
  assert.equal(essai.consommations[0].coutDollars, coutEnDollars('gpt-5-nano', 1000, 100))
  assert.equal(coutEnDollars('gpt-5-nano', 1000, 100), 0.00009)
  assert.equal(coutEnDollars('modele-inconnu', 1000, 100), null)
})

test('toute panne du fournisseur rend null, sans jamais lever', async () => {
  const cas = [
    ['http_402', () => new Response('{"error":{"code":402}}', { status: 402 })],
    ['http_500', () => new Response('panne', { status: 500 })],
    ['json_invalide', () => reponseGemini('Voici une phrase : Votre atelier fabrique du mobilier.')],
    ['json_invalide', () => new Response('pas du json', { status: 200 })],
    ['json_invalide', () => reponseGemini('{"autre": "clé"}')],
    ['sans_phrase', () => reponseGemini('{"phrase": null}')],
    ['rejetee', () => reponseGemini(JSON.stringify({ phrase: 'Leader mondial des agencements, votre atelier fabrique pour Ikea ce que je souhaite apprendre comme menuisier.' }))],
    ['reseau', () => { throw new TypeError('fetch failed') }],
  ]
  for (const [code, fabrique] of cas) {
    const essai = demande()
    assert.equal(await essai.lancer(fournisseur(fabrique).fetchImplementation), null, code)
    assert.deepEqual(essai.journal, [{ evenement: 'redaction_ia', code }], code)
  }
})

test('délai dépassé : null, même avec un fetch qui ignore le signal', async () => {
  const essai = demande({ timeoutMs: 20 })
  const debut = Date.now()
  assert.equal(await essai.lancer(() => new Promise(() => {})), null)
  assert.ok(Date.now() - debut < 2000)
  assert.deepEqual(essai.journal, [{ evenement: 'redaction_ia', code: 'timeout' }])
  assert.deepEqual(essai.consommations, [])
})

test('sans clé, sans extrait utile ou avec un modèle douteux : aucun appel', async () => {
  const faux = fournisseur(() => reponseGemini(JSON.stringify({ phrase: BONNE_PHRASE })))
  assert.equal(await demande({ cle: '' }).lancer(faux.fetchImplementation), null)
  assert.equal(await demande({}, { texteSite: 'Bienvenue.' }).lancer(faux.fetchImplementation), null)
  assert.equal(await demande({ modele: 'x/../../autre?key=1' }).lancer(faux.fetchImplementation), null)
  assert.equal(await demande({ fournisseur: 'autre' }).lancer(faux.fetchImplementation), null)
  assert.equal(faux.appels.length, 0)
})

test('les coordonnées d’un texte brut ne partent pas chez le fournisseur', async () => {
  const faux = fournisseur(() => reponseGemini('{"phrase": null}'))
  await demande({}, { texteSite: `${EXTRAIT}\nÉcrire à jean.dupont@boisclair.fr, 06 12 34 56 78, https://boisclair.fr/equipe` }).lancer(faux.fetchImplementation)
  const [{ corps }] = faux.appels
  for (const absent of ['jean.dupont', '06 12', 'https://boisclair.fr']) assert.equal(corps.includes(absent), false, absent)
})

// ——— Drapeau et chemin complet ———

test('drapeau : éteint par défaut, allumé seulement par « oui » avec une clé', () => {
  const lire = (env) => (nom) => env[nom]
  assert.equal(configurationRedactionIa(lire({})), null)
  assert.equal(configurationRedactionIa(lire({ GEMINI_API_KEY: CLE })), null)
  assert.equal(configurationRedactionIa(lire({ REDACTION_IA: 'non', GEMINI_API_KEY: CLE })), null)
  assert.equal(configurationRedactionIa(lire({ REDACTION_IA: 'true', GEMINI_API_KEY: CLE })), null)
  assert.equal(configurationRedactionIa(lire({ REDACTION_IA: 'oui' })), null)
  assert.equal(configurationRedactionIa(lire({ REDACTION_IA: 'oui', REDACTION_IA_FOURNISSEUR: 'openai', GEMINI_API_KEY: CLE })), null)
  assert.equal(configurationRedactionIa(lire({ REDACTION_IA: 'oui', REDACTION_IA_FOURNISSEUR: 'mistral', GEMINI_API_KEY: CLE })), null)
  assert.equal(configurationRedactionIa(lire({ REDACTION_IA: 'oui', GEMINI_API_KEY: CLE, REDACTION_IA_MODELE: 'a/b' })), null)
  assert.equal(configurationRedactionIa(() => { throw new Error('env') }), null)
  assert.deepEqual(configurationRedactionIa(lire({ REDACTION_IA: 'oui', GEMINI_API_KEY: CLE })), { fournisseur: 'gemini', cle: CLE, modele: 'gemini-2.5-flash-lite' })
  // Clé de l'offre gratuite (contenus réutilisables par Google, quota de la
  // cascade d'adresses) : jamais pour la rédaction.
  assert.equal(configurationRedactionIa(lire({ REDACTION_IA: 'oui', GEMINI_API_KEY: CLE, GEMINI_GRATUIT: 'oui' })), null)
  assert.deepEqual(
    configurationRedactionIa(lire({ REDACTION_IA: 'oui', GEMINI_API_KEY: CLE, GEMINI_GRATUIT: 'oui', REDACTION_IA_FOURNISSEUR: 'openai', OPENAI_API_KEY: CLE })),
    { fournisseur: 'openai', cle: CLE, modele: 'gpt-5-nano' },
  )
  assert.deepEqual(
    configurationRedactionIa(lire({ REDACTION_IA: 'oui', REDACTION_IA_FOURNISSEUR: 'openai', OPENAI_API_KEY: CLE, REDACTION_IA_MODELE: 'gpt-5-mini' })),
    { fournisseur: 'openai', cle: CLE, modele: 'gpt-5-mini' },
  )
})

test('drapeau éteint : aucun appel réseau, ni site ni fournisseur', async () => {
  let appels = 0
  const fetchImplementation = async () => {
    appels += 1
    throw new Error('aucun appel attendu')
  }
  const resolveur = { a: async () => { appels += 1; return { statut: 'ok', valeurs: ['93.184.216.34'] } } }
  const configuration = configurationRedactionIa(() => undefined)
  const issue = await phrasePourLettre({
    configuration,
    entreprise: { nom: NOM },
    candidat: CANDIDAT,
    sources: { sourceUrl: 'https://www.boisclair.fr/contact', domaineCourriel: 'boisclair.fr' },
  }, { fetchImplementation, resolveur })
  assert.deepEqual(issue, { phrase: null, code: 'eteinte', pagesLues: 0 })
  assert.equal(appels, 0)
})

test('pages lues : accueil et page source sur le site de l’entreprise, jamais un site tiers', () => {
  assert.deepEqual(
    pagesALire({ sourceUrl: 'https://www.boisclair.fr/contact#equipe', domaineCourriel: 'boisclair.fr' }),
    ['https://www.boisclair.fr/', 'https://www.boisclair.fr/contact'],
  )
  assert.deepEqual(pagesALire({ sourceUrl: 'https://boisclair.fr/', domaineCourriel: 'boisclair.fr' }), ['https://boisclair.fr/'])
  // Source Hunter sur un annuaire : ignorée, le site connu prend le relais.
  assert.deepEqual(pagesALire({ sourceUrl: 'https://annuaire.example/fiche/123', domaineCourriel: 'boisclair.fr' }), [])
  assert.deepEqual(
    pagesALire({ sourceUrl: 'https://annuaire.example/fiche/123', siteUrl: 'https://www.boisclair.fr/accueil', domaineCourriel: 'boisclair.fr' }),
    ['https://www.boisclair.fr/'],
  )
  // Une adresse Gmail ne dit rien du site : la source n'est pas retenue sur ce seul critère.
  assert.deepEqual(pagesALire({ sourceUrl: 'https://www.boisclair.fr/contact', domaineCourriel: 'gmail.com' }), [])
  assert.deepEqual(pagesALire({ sourceUrl: 'javascript:alert(1)', domaineCourriel: 'boisclair.fr' }), [])
  assert.deepEqual(pagesALire({}), [])
  assert.equal(domaineDuCourriel('Recrutement@BoisClair.fr'), 'boisclair.fr')
  assert.equal(domaineDuCourriel('sans-arobase'), null)
})

// Fiche de l'API Recherche d'entreprises : 5710 (SAS) par défaut, 1000
// (entrepreneur individuel) ou null (aucune fiche) selon l'essai.
function ficheDinum(natureJuridique) {
  if (natureJuridique === null) return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
  return new Response(JSON.stringify({
    results: [{ siren: SIREN, nature_juridique: natureJuridique, complements: { est_entrepreneur_individuel: natureJuridique.startsWith('1') } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}

function webEtFournisseur({ robots = 'User-agent: *\nAllow: /\n', phrase = BONNE_PHRASE, natureJuridique = '5710' } = {}) {
  const appels = []
  const routes = {
    'https://www.boisclair.fr/robots.txt': () => new Response(robots, { status: 200, headers: { 'content-type': 'text/plain' } }),
    'https://www.boisclair.fr/': () => new Response(ACCUEIL, { status: 200, headers: HTML }),
    'https://www.boisclair.fr/contact': () => new Response(CONTACT, { status: 200, headers: HTML }),
    [GEMINI_URL]: () => reponseGemini(JSON.stringify({ phrase })),
  }
  const fetchImplementation = async (url, init) => {
    appels.push({ url: String(url), init })
    if (String(url).startsWith(`${DINUM}?`)) return ficheDinum(natureJuridique)
    const route = routes[String(url)]
    return route ? route() : new Response('introuvable', { status: 404, headers: HTML })
  }
  const resolveur = {
    a: async () => ({ statut: 'ok', valeurs: ['93.184.216.34'] }),
    aaaa: async () => ({ statut: 'vide', valeurs: [] }),
  }
  let t = 0
  return {
    appels,
    deps: { fetchImplementation, resolveur, maintenant: () => t, attendre: async (ms) => { t += ms } },
  }
}

const ENTREE = {
  configuration: { fournisseur: 'gemini', cle: CLE, modele: 'gemini-2.5-flash-lite' },
  entreprise: { nom: NOM, siren: SIREN },
  candidat: CANDIDAT,
  sources: { sourceUrl: 'https://www.boisclair.fr/contact', domaineCourriel: 'boisclair.fr' },
}

test('drapeau allumé : nature juridique, robots.txt, deux pages au plus en SpontaoBot, puis un seul appel à l’IA', async () => {
  const { appels, deps } = webEtFournisseur()
  const consommations = []
  const issue = await phrasePourLettre(ENTREE, { ...deps, surConsommation: (usage) => consommations.push(usage) })
  assert.deepEqual(issue, { phrase: BONNE_PHRASE, code: 'ok', pagesLues: 2 })
  // La nature juridique d'abord, et la recherche ne porte que le SIREN.
  assert.equal(appels[0].url, `${DINUM}?q=${SIREN}&page=1&per_page=1`)
  const site = appels.filter((appel) => appel.url.startsWith('https://www.boisclair.fr/'))
  assert.deepEqual(site.map((appel) => appel.url), [
    'https://www.boisclair.fr/robots.txt',
    'https://www.boisclair.fr/',
    'https://www.boisclair.fr/contact',
  ])
  for (const appel of site) assert.match(appel.init.headers['User-Agent'], /SpontaoBot/)
  const ia = appels.filter((appel) => appel.url === GEMINI_URL)
  assert.equal(ia.length, 1)
  // L'adresse publiée sur la page de contact n'est pas transmise.
  assert.equal(String(ia[0].init.body).includes('recrutement@'), false)
  assert.equal(consommations.length, 1)
})

test('robots.txt qui interdit : aucune page lue, aucun appel à l’IA, lettre modèle', async () => {
  const { appels, deps } = webEtFournisseur({ robots: 'User-agent: SpontaoBot\nDisallow: /\n' })
  const issue = await phrasePourLettre(ENTREE, deps)
  assert.deepEqual(issue, { phrase: null, code: 'site_illisible', pagesLues: 0 })
  assert.deepEqual(appels.map((appel) => appel.url), [`${DINUM}?q=${SIREN}&page=1&per_page=1`, 'https://www.boisclair.fr/robots.txt'])
})

test('entrepreneur individuel ou nature inconnue : ni site lu, ni appel au fournisseur', async () => {
  for (const [natureJuridique, code] of [['1000', 'personne_physique'], [null, 'nature_inconnue']]) {
    const { appels, deps } = webEtFournisseur({ natureJuridique })
    const issue = await phrasePourLettre({
      ...ENTREE,
      entreprise: { nom: 'DUPONT MARIE (BOULANGERIE DU CENTRE)', siren: SIREN },
    }, deps)
    assert.deepEqual(issue, { phrase: null, code, pagesLues: 0 }, code)
    assert.deepEqual(appels.map((appel) => appel.url), [`${DINUM}?q=${SIREN}&page=1&per_page=1`], code)
  }

  // Panne de l'API, SIREN absent ou illisible : nature inconnue, rien ne part.
  for (const entreprise of [{ nom: NOM, siren: SIREN }, { nom: NOM }, { nom: NOM, siren: 'abc' }]) {
    let fournisseurAppele = false
    const issue = await phrasePourLettre({ ...ENTREE, entreprise }, {
      ...webEtFournisseur().deps,
      fetchImplementation: async (url) => {
        if (!String(url).startsWith(DINUM)) fournisseurAppele = true
        throw new TypeError('fetch failed')
      },
    })
    assert.equal(issue.code, 'nature_inconnue')
    assert.equal(fournisseurAppele, false)
  }

  // Nature déjà connue : aucune requête de plus, et l'entrepreneur reste écarté.
  const connue = webEtFournisseur()
  const issue = await phrasePourLettre({ ...ENTREE, entreprise: { nom: NOM, siren: SIREN, natureJuridique: '1000' } }, connue.deps)
  assert.deepEqual(issue, { phrase: null, code: 'personne_physique', pagesLues: 0 })
  assert.equal(connue.appels.length, 0)
  const societe = webEtFournisseur()
  const issueSociete = await phrasePourLettre({ ...ENTREE, entreprise: { nom: NOM, siren: SIREN, natureJuridique: '5710' } }, societe.deps)
  assert.equal(issueSociete.code, 'ok')
  assert.equal(societe.appels.some((appel) => appel.url.startsWith(DINUM)), false)
})

test('phrase écartée par la validation ou site sans source : lettre modèle, sans erreur', async () => {
  const rejetee = webEtFournisseur({ phrase: 'Votre entreprise leader correspond parfaitement à mon projet de menuisier en alternance.' })
  assert.deepEqual(await phrasePourLettre(ENTREE, rejetee.deps), { phrase: null, code: 'rejetee', pagesLues: 2 })

  const sansSite = webEtFournisseur()
  const issue = await phrasePourLettre({ ...ENTREE, sources: { sourceUrl: null, domaineCourriel: 'boisclair.fr' } }, sansSite.deps)
  assert.deepEqual(issue, { phrase: null, code: 'sans_site', pagesLues: 0 })
  assert.equal(sansSite.appels.length, 0)

  // Sans résolveur, le lecteur refuse de se créer : la lettre n'en souffre pas.
  assert.deepEqual(await phrasePourLettre(ENTREE, { fetchImplementation: sansSite.deps.fetchImplementation }), { phrase: null, code: 'erreur', pagesLues: 0 })
})

// ——— Fonctions Edge (Deno, non exécutées sous Node : lues comme texte) ———

const source = (chemin) => readFileSync(new URL(chemin, import.meta.url), 'utf8')

test('mode automatique : la lettre modèle seule, jamais une phrase écrite par l’IA', () => {
  // Ses lettres partent à 18 h sans relecture message par message : un filtre
  // ne remplace pas la personne qui valide.
  const autoPrepare = source('../functions/auto-prepare/index.ts')
  assert.equal(/_shared\/redaction-ia\.mjs'|phrasePourLettre|configurationRedactionIa|phraseEntreprise/.test(autoPrepare), false)
  assert.match(autoPrepare, /composeApplicationDraft\(/)
})

test('brouillon manuel : la nature juridique est lue avant toute rédaction par IA', () => {
  const prepare = source('../functions/prepare-application/index.ts')
  assert.match(prepare, /companies\([^)]*\bsiren\b[^)]*\)/)
  assert.match(prepare, /entreprise:\s*\{[^}]*\bsiren:\s*company\?\.siren/)
})
