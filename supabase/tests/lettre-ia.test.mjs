import test from 'node:test'
import assert from 'node:assert/strict'
import { cvSansIdentite } from '../functions/_shared/lecture-cv.mjs'
import { configurationLettreIa, controlerLettre, lettreParIa } from '../functions/_shared/lettre-ia.mjs'

// Personne fictive.
const LIGNES = [
  'Camille', 'DUPONTEL', 'camille.dupontel@exemple.test', '06 00 00 00 00', '12 rue Fictive, 83000 Toulon', 'Née le 01/01/2005',
  'PROFIL', 'Camille Dupontel, en recherche d’alternance',
  'EXPÉRIENCES', 'Stage support informatique, Société Fictive', '2025', 'Assistance de 40 personnes', 'Contact : 07.00.00.00.00',
  'FORMATION', 'BTS SIO option SISR, Lycée Fictif', '2024 - 2026', 'COMPÉTENCES', 'Windows Server, Linux',
  'LOISIRS', 'Bénévole à la paroisse', 'RÉFÉRENCES', 'Madame Untel',
]
const CV = cvSansIdentite(LIGNES, { prenom: 'Camille' })

test('aucune identité, coordonnée ni activité personnelle ne part', () => {
  assert.doesNotMatch(CV, /camille|dupontel|@|06 00|07\.00|rue Fictive|83000|Née|paroisse|Untel/i)
  assert.match(CV, /Stage support informatique, Société Fictive/)
  assert.match(CV, /Assistance de 40 personnes/)
  assert.match(CV, /BTS SIO option SISR/)
})

test('rien ne part si le nom ou les rubriques sont introuvables', () => {
  assert.equal(cvSansIdentite(LIGNES, { prenom: 'Sacha' }), null)
  assert.equal(cvSansIdentite(LIGNES, { prenom: '' }), null)
  assert.equal(cvSansIdentite(['Camille Dupontel', 'Vente en boutique pendant deux étés'], { prenom: 'Camille' }), null)
})

const BONNE = {
  objet: 'Alternance en administration systèmes, avec une expérience du support',
  paragraphes: [
    'Je recherche une alternance en administration systèmes et réseaux à partir de janvier 2027. L’activité d’infogérance de [ENTREPRISE] correspond à ce que je veux apprendre.',
    'En BTS SIO option SISR, je travaille sur Windows Server et Linux. Mon stage en support informatique m’a permis d’assister 40 personnes.',
    'Je serais disponible pour en parler avec vous.',
  ],
}
const ENTREE = {
  configuration: { fournisseur: 'deepseek', cle: 'cle-de-test', modele: 'deepseek-flash' },
  cv: CV,
  candidat: { prenom: 'Camille', metier: 'administrateur systèmes et réseaux', contrat: 'alternance', disponibilite: 'janvier 2027' },
  entreprise: { nom: 'SOCIETE EXEMPLE', activite: 'Gestion d’installations informatiques', presentation: 'Societe Exemple assure l’infogérance des PME.' },
}
const repondre = (...lettres) => {
  const envois = []
  return {
    envois,
    fetchImplementation: async (url, init) => {
      envois.push({ url, init, corps: JSON.parse(init.body) })
      const lettre = lettres[Math.min(envois.length, lettres.length) - 1]
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(lettre) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }))
    },
  }
}

test('éteinte par défaut, et sans clé', () => {
  const lire = (valeurs) => (nom) => valeurs[nom]
  assert.equal(configurationLettreIa(lire({ MISTRAL_API_KEY: 'x' })), null)
  assert.equal(configurationLettreIa(lire({ LETTRE_IA: 'oui' })), null)
  assert.equal(configurationLettreIa(lire({ LETTRE_IA: 'oui', LETTRE_IA_FOURNISSEUR: 'autre', MISTRAL_API_KEY: 'x' })), null)
  assert.equal(configurationLettreIa(lire({ LETTRE_IA: 'oui', DEEPSEEK_API_KEY: 'x' })).fournisseur, 'deepseek')
  assert.equal(configurationLettreIa(lire({ LETTRE_IA: 'oui', LETTRE_IA_FOURNISSEUR: 'mistral', MISTRAL_API_KEY: 'x' })).fournisseur, 'mistral')
})

test('un compte exclu à sa demande n’est jamais transmis', () => {
  const lire = (nom) => ({ LETTRE_IA: 'oui', DEEPSEEK_API_KEY: 'x', LETTRE_IA_EXCLUS: 'aaa, BBB' })[nom]
  assert.equal(configurationLettreIa(lire, 'bbb'), null)
  assert.equal(configurationLettreIa(lire, 'ccc').fournisseur, 'deepseek')
})

test('écrit l’objet et le message ; prénom et entreprise restent sur le serveur', async () => {
  const faux = repondre(BONNE)
  const { code, lettre } = await lettreParIa(ENTREE, faux)
  assert.equal(code, 'ecrite')
  assert.equal(lettre.subject, BONNE.objet)
  assert.match(lettre.body, /^Bonjour,\n\n/)
  assert.match(lettre.body, /infogérance de Société Exemple/)
  assert.match(lettre.body, /Bien cordialement,\nCamille$/)
  assert.doesNotMatch(faux.envois[0].init.body, /camille|dupontel|societe exemple/i)
  assert.doesNotMatch(faux.envois[0].url, /cle-de-test/)
})

test('refuse ce qui n’est ni dans le CV ni dans les informations', () => {
  const source = `${CV} alternance administrateur systèmes et réseaux janvier 2027 infogérance`
  const avec = (phrase) => ({ ...BONNE, paragraphes: [BONNE.paragraphes[0], `${BONNE.paragraphes[1]} ${phrase}`, BONNE.paragraphes[2]] })
  assert.equal(controlerLettre(BONNE, source), null)
  assert.equal(controlerLettre(avec('J’ai géré 200 postes.'), source), 'nombre')
  assert.equal(controlerLettre(avec('J’y ai passé trois ans.'), source), 'nombre')
  assert.equal(controlerLettre(avec('J’ai aussi utilisé Kubernetes.'), source), 'nom_inconnu')
  assert.equal(controlerLettre(avec('AWS fait partie de mes outils.'), source), 'nom_inconnu')
  assert.equal(controlerLettre(avec('Je suis très motivé.'), source), 'genre')
  assert.equal(controlerLettre(avec('Voir https://exemple.test'), source), 'caracteres')
  assert.equal(controlerLettre({ ...BONNE, objet: 'Court' }, source), 'objet')
  assert.equal(controlerLettre(null, source), 'forme')
})

test('un refus donne un second essai, deux refus rendent la main', async () => {
  const mauvaise = { ...BONNE, paragraphes: [...BONNE.paragraphes.slice(0, 2), 'Je suis très motivé.'] }
  const seconde = repondre(mauvaise, BONNE)
  assert.equal((await lettreParIa(ENTREE, seconde)).code, 'ecrite')
  assert.equal(seconde.envois.length, 2)
  const jamais = repondre(mauvaise)
  const issue = await lettreParIa(ENTREE, jamais)
  assert.deepEqual([issue.code, issue.lettre, jamais.envois.length], ['refus_genre', null, 2])
})

test('élide devant un nom à voyelle, et dit à l’IA le mot refusé', async () => {
  const lettre = { ...BONNE, paragraphes: ["J'écris parce que [ENTREPRISE] gère des serveurs, et l’équipe de [ENTREPRISE] aussi. " + BONNE.paragraphes[0], ...BONNE.paragraphes.slice(1)] }
  const avec = async (nom) => (await lettreParIa({ ...ENTREE, entreprise: { ...ENTREE.entreprise, nom } }, repondre(lettre))).lettre.body
  assert.match(await avec('Atelier Fictif'), /J’écris parce qu’Atelier Fictif gère .* l’équipe d’Atelier Fictif/)
  assert.match(await avec('Studio Fictif'), /parce que Studio Fictif gère .* l’équipe de Studio Fictif/)
  const faux = repondre({ ...BONNE, objet: 'Alternance avec un atout nommé Kubernetes' }, BONNE)
  await lettreParIa(ENTREE, faux)
  assert.match(faux.envois[1].corps.messages.at(-1).content, /Kubernetes/)
})

test('une panne ne lève jamais', async () => {
  assert.equal((await lettreParIa(ENTREE, { fetchImplementation: async () => { throw new Error('reseau') } })).code, 'panne')
  assert.equal((await lettreParIa(ENTREE, { fetchImplementation: async () => new Response('', { status: 402 }) })).code, 'http_402')
})
