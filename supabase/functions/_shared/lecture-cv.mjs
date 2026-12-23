// Lit le CV déposé pour en tirer les faits de la lettre : expériences,
// formation, compétences, langues. Aucune IA, aucun service extérieur, rien
// n'est conservé : le texte vit le temps de la préparation.
//
// Règle : chaque fait est une ligne du CV, recopiée (dates et puces retirées,
// capitales adoucies). Rien n'est reformulé ni déduit. Dans le doute, la ligne
// est écartée ; sans expérience ni formation lisible, le résultat est null et
// la lettre garde les réponses du questionnaire.
//
// Les lecteurs PDF et ZIP sont fournis par l'appelant : Deno les importe par
// « npm: », les tests par node_modules.
import { nomLisible } from './application-draft.mjs'

const PAGES_MAX = 3
const TEXTE_MAX = 40_000
const XML_MAX = 10 * 1024 * 1024

const sansAccents = (texte) => texte.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase()

// Les morceaux d'une page, dans l'ordre du fichier. Un changement de ligne ou
// un large blanc (date alignée à droite, seconde colonne) sépare deux textes.
export function lignesDesMorceaux(items) {
  const lignes = []
  let ligne = ''
  let avant = null
  const finir = () => {
    if (ligne.trim()) lignes.push(ligne.trim())
    ligne = ''
  }
  for (const item of items) {
    if (typeof item?.str !== 'string' || !item.transform) continue
    const [, , , , x, y] = item.transform
    const hauteur = item.height || avant?.hauteur || 10
    if (item.str.trim()) {
      if (avant) {
        const blanc = x - avant.fin
        if (Math.abs(y - avant.y) > hauteur * 0.5 || blanc > hauteur * 2 || blanc < -hauteur * 2) finir()
        else if (blanc > hauteur * 0.15 && !/\s$/.test(ligne)) ligne += ' '
      }
      ligne += item.str
      avant = { fin: x + (item.width || 0), y, hauteur }
    } else if (ligne && !/\s$/.test(ligne)) ligne += ' '
    if (item.hasEOL) finir()
  }
  finir()
  return lignes
}

const ENTITES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

export function lignesDuWord(xml) {
  return xml
    // Word double une zone de texte pour les anciennes versions.
    .replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g, '')
    .replace(/<w:(?:tab|br|cr)\b[^>]*>|<\/w:p>/g, '\n')
    .replace(/<w:(?:instrText|delText)\b[\s\S]*?<\/w:(?:instrText|delText)>/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&#(x?)([0-9a-f]{1,6});/gi, (_, hex, n) => {
      const code = parseInt(n, hex ? 16 : 10)
      return code > 31 && code <= 0x10ffff ? String.fromCodePoint(code) : ' '
    })
    .replace(/&(amp|lt|gt|quot|apos);/g, (_, nom) => ENTITES[nom])
    .split('\n').map((ligne) => ligne.trim()).filter(Boolean)
}

export async function lignesDuCv(octets, { ouvrirPdf, dezipper }) {
  const debut = String.fromCharCode(...octets.subarray(0, 1024))
  let lignes = []
  if (debut.includes('%PDF-')) {
    const pdf = await ouvrirPdf(octets)
    for (let n = 1; n <= Math.min(pdf.numPages, PAGES_MAX); n += 1) {
      lignes.push(...lignesDesMorceaux((await (await pdf.getPage(n)).getTextContent()).items))
    }
  } else if (debut.startsWith('PK')) {
    const fichiers = dezipper(octets, {
      filter: (f) => f.name === 'word/document.xml' && f.originalSize <= XML_MAX,
    })
    const xml = fichiers['word/document.xml']
    if (xml) lignes = lignesDuWord(new TextDecoder().decode(xml))
  }
  // Un ancien .doc ou un CV scanné ne donne aucune ligne.
  let total = 0
  return lignes.filter((ligne) => (total += ligne.length) <= TEXTE_MAX)
}

const RUBRIQUES = [
  ['formation', /^(mes |ma )?(formations?|diplomes?|etudes|scolarite|cursus|(parcours|cursus) (scolaire|academique|universitaire)|education)( (et|&) (formations?|diplomes?|certifications?))?$/],
  ['experience', /^(mes |mon )?((experiences?|parcours)( (professionnel(le)?s?|pro))?|stages?|emplois?|experiences? (et|&) stages?|stages? (et|&) experiences?|(work |professional )?experience)$/],
  ['competences', /^(mes )?(competences?( (cles?|techniques?|professionnelles?|informatiques?|metiers?))?|savoir[- ]faire|hard skills|skills|outils|logiciels|informatique|(outils|logiciels) (et|&) (outils|logiciels|competences)|competences (et|&) (outils|logiciels))$/],
  ['langues', /^(mes )?(langues?( (etrangeres?|vivantes?|parlees?))?|languages)$/],
  ['autre', /^(mes |mon |a )?(contacts?|coordonnees|profil|propos|a propos( de moi)?|presentation|objectifs?|resume|centres? d.? ?interets?|interets?|loisirs|hobbies|passions?|activites( extra.*)?|benevolat|qualites?|atouts?|savoir[- ]etre|soft skills|projets?( .{1,20})?|certifications?|permis( .{1,3})?|mobilite|references?|divers|informations?( .{1,20})?|reseaux( sociaux)?|langues (et|&) .+|competences (relationnelles|humaines|comportementales|personnelles|linguistiques))$/],
]

// « E X P É R I E N C E S  P R O » : un titre aux lettres espacées ne dit plus
// où finissent ses mots ; il se compare sans aucune espace.
const RUBRIQUES_COLLEES = RUBRIQUES.map(([nom, motif]) => [nom, new RegExp(motif.source.replace(/ /g, ''))])

function rubrique(ligne) {
  if (/^(\S\s+){3,}\S$/.test(ligne)) {
    const collee = sansAccents(ligne).replace(/[^a-z&'-]+/g, '')
    return RUBRIQUES_COLLEES.find(([, motif]) => motif.test(collee))?.[0] ?? null
  }
  const cle = sansAccents(ligne).replace(/[^a-z&' ’-]+/g, ' ').replace(/’/g, "'").replace(/\s+/g, ' ').trim()
  return RUBRIQUES.find(([, motif]) => motif.test(cle))?.[0] ?? null
}

const MOIS = '(?:janv(?:ier|\\.)?|f[ée]v(?:rier|r?\\.)?|mars|avr(?:il|\\.)?|mai|juin|juil(?:let|\\.)?|ao[uû]t|sept(?:embre|\\.)?|oct(?:obre|\\.)?|nov(?:embre|\\.)?|d[ée]c(?:embre|\\.)?|[ée]t[ée]|printemps|automne|hiver)'
const DATE = `(?:(?:\\d{1,2}[/.]){0,2}(?:\\d{1,2}\\s+)?(?:${MOIS}\\s+)?(?:19|20)\\d{2})`
const FIN = "(?:aujourd['’]hui|pr[ée]sent|en cours|ce jour|actuel(?:lement)?)"
const PERIODE = new RegExp(
  `[([]?\\s*(?:\\b(?:depuis|de|du|en)\\s+)?(?:${MOIS}\\s*(?:-|–|—|à|au|/)\\s*)?${DATE}(?:\\s*(?:-|–|—|à|au|/|jusqu['’]à)\\s*(?:${DATE}|${FIN}|\\d{2}\\b))?\\s*[)\\]]?`,
  'giu',
)
const BORDS = /^[\s•●▪■◦○‣∙·*➢➤►✓✔\uE000-\uF8FF|:;,.–—-]+|[\s|:;,.–—-]+$/gu
const PUCE = /^\s*[•●▪■◦○‣∙·*➢➤►✓✔\uE000-\uF8FF–—-]\s*/u

// La date d'un intitulé ouvre ou ferme sa ligne ; au milieu, c'est celle d'une
// phrase qui décrit une mission.
function placeDeLaDate(ligne) {
  const nue = ligne.replace(BORDS, '')
  const dates = [...nue.matchAll(PERIODE)]
  if (!dates.length) return null
  if (dates[0].index === 0) return 'debut'
  const derniere = dates.at(-1)
  return derniere.index + derniere[0].length >= nue.length ? 'fin' : null
}

function fait(ligne) {
  let texte = ligne.replace(PERIODE, ' ').replace(BORDS, '').replace(/\s+/g, ' ')
  if (!/\p{Ll}/u.test(texte)) texte = nomLisible(texte)
  const lettres = (texte.match(/\p{L}/gu) || []).length
  if (texte.length < 4 || texte.length > 110 || lettres < texte.length * 0.6) return null
  // Coordonnées, ou ligne coupée en plein milieu par la mise en page.
  if (/@|https?:|www\.|\d{5}|(?:\d{2}[ .]){3}/i.test(texte)) return null
  if (/(?:\s(?:de|du|des|d['’]|la|le|les|l['’]|et|à|au|aux|en|un|une|pour|avec|dans|sur|par|chez)|[(])$/iu.test(texte)) return null
  return texte
}

// Un CV met la date avant ou après l'intitulé, et s'y tient : la première
// ligne de la rubrique dit lequel.
function intitules(lignes) {
  if (!lignes.length) return []
  const dates = lignes.map(placeDeLaDate)
  if (!dates.some(Boolean)) return [fait(lignes[0])].filter(Boolean)
  const dateSeule = lignes.map((ligne, i) => dates[i] && !fait(ligne))
  const dateEnTete = dates[0] === 'debut'
  const trouves = []
  lignes.forEach((ligne, i) => {
    if (!dates[i]) return
    let source = i
    if (dateSeule[i]) source = dateEnTete ? i + 1 : i - 1
    if (source !== i && (source < 0 || source >= lignes.length || dates[source] || PUCE.test(lignes[source]))) return
    const texte = fait(lignes[source])
    if (texte && !trouves.includes(texte)) trouves.push(texte)
  })
  return trouves
}

const NIVEAU_SEUL = /^(debutant|intermediaire|avance|confirme|expert|courant|bilingue|natif|notions?|bon niveau|maitrise|scolaire)e?$/

function listeCompetences(lignes) {
  const trouvees = []
  for (const ligne of lignes) {
    // « Bureautique : Word, Excel » nomme une famille ; « Excel : avancé » un niveau.
    const [gauche, ...reste] = ligne.replace(PUCE, '').split(/\s*:\s*/)
    const droite = reste.join(' ')
    const morceaux = (/[,;•|]/.test(droite) ? droite : gauche).split(/[,;•●▪|]|\s[–—-]\s/)
    for (const morceau of morceaux) {
      const texte = morceau.replace(BORDS, '').replace(/\s+/g, ' ')
      if (texte.length < 2 || texte.length > 40 || texte.split(' ').length > 5) continue
      if (!/\p{L}/u.test(texte) || /@|https?:|\d{4}/.test(texte) || NIVEAU_SEUL.test(sansAccents(texte))) continue
      if (!trouvees.some((t) => sansAccents(t) === sansAccents(texte))) trouvees.push(texte)
    }
  }
  return trouvees.slice(0, 4)
}

const LANGUE = /^(anglais|espagnol|allemand|italien|portugais|arabe|chinois|mandarin|russe|japonais|neerlandais|turc|polonais|roumain|coreen|hindi)\b/

const motsUtiles = (texte) => sansAccents(texte).split(/[^a-z0-9]+/).filter((mot) => mot.length > 3)

export function faitsDuCv(lignes, { metier = '' } = {}) {
  const sections = { experience: [], formation: [], competences: [], langues: [], autre: [] }
  let courante = 'autre'
  for (const brute of lignes) {
    // Bornée : une ligne démesurée ne doit pas occuper le serveur.
    const ligne = brute.slice(0, 600)
    const titre = rubrique(ligne)
    if (titre) courante = titre
    else sections[courante].push(ligne)
  }
  // Les expériences proches du métier visé d'abord, sinon l'ordre du CV.
  const vises = new Set(motsUtiles(metier))
  const proche = (texte) => (motsUtiles(texte).some((mot) => vises.has(mot)) ? 0 : 1)
  const experiences = intitules(sections.experience).sort((a, b) => proche(a) - proche(b)).slice(0, 2)
  const formation = intitules(sections.formation)[0] ?? null
  if (!experiences.length && !formation) return null
  const langues = sections.langues
    .flatMap((ligne) => ligne.replace(PUCE, '').split(/[,;•|]/))
    .map((texte) => texte.replace(BORDS, '').replace(/[\s:]+/g, ' '))
    .filter((texte) => texte.length <= 40 && LANGUE.test(sansAccents(texte)))
    .slice(0, 2)
  return { experiences, formation, competences: listeCompetences(sections.competences), langues }
}

// ——— Texte pour l'IA ———
//
// L'IA n'a pas besoin de savoir qui écrit. Ne lui parviennent que le profil,
// les expériences, la formation, les compétences, les langues et les projets,
// sans nom ni coordonnée. Loisirs, engagements et références restent ici : ils
// peuvent dire une religion, une opinion, une santé, ou nommer un tiers. Sans
// rubrique reconnue, rien ne part : on ne saurait pas quoi retirer.
const AUTRE_ADMISE = /^(mes |mon |a )?(profil|propos|a propos( de moi)?|presentation|objectifs?|resume|projets?( .{1,20})?|certifications?|qualites?|atouts?|savoir[- ]etre|soft skills)$/
const TITRES = { experience: 'EXPÉRIENCES', formation: 'FORMATION', competences: 'COMPÉTENCES', langues: 'LANGUES' }
const COORDONNEE = /@|https?:|www\.|linkedin|(?:\+33|\b0)\s?[1-9](?:[ .-]?\d{2}){4}|\b\d{5}\b\s+\p{Lu}|\bn[ée]e?\s+le\b|\bnationalit[ée]|\b\d{1,2}\s+ans\b(?!\s+d)|\b(?:c[ée]libataire|mari[ée]e?|pacs[ée]e?)\b|\bpermis\b|\b\d{1,4}\s*(?:bis|ter)?,?\s+(?:rue|avenue|boulevard|chemin|impasse|all[ée]e|place|route)\b/iu

/** Le CV sans identité, ou null s'il est illisible ou si le nom reste introuvable. */
export function cvSansIdentite(lignes, { prenom = '' } = {}) {
  const mots = (texte) => sansAccents(texte).split(/[^a-z0-9]+/).filter(Boolean)
  const prenoms = mots(prenom).filter((mot) => mot.length > 1)
  if (!prenoms.length) return null
  // La ligne du nom : courte, sans chiffre, elle porte le prénom. Le reste de
  // ses mots est le nom de famille, retiré partout.
  const identite = new Set(prenoms)
  let nomVu = false
  for (const ligne of lignes) {
    const lus = mots(ligne)
    if (lus.length > 5 || /\d/.test(ligne) || !lus.some((mot) => prenoms.includes(mot))) continue
    nomVu = nomVu || lus.length > 1
    for (const mot of lus) if (mot.length > 1) identite.add(mot)
  }
  // « prenom.nom@… » donne aussi le nom quand la mise en page l'a coupé.
  for (const ligne of lignes) {
    const local = /([\w.-]+)@/.exec(sansAccents(ligne))?.[1]
    const parts = local ? local.split(/[^a-z]+/).filter((mot) => mot.length > 1) : []
    if (!parts.some((mot) => prenoms.includes(mot))) continue
    nomVu = nomVu || parts.length > 1
    parts.forEach((mot) => identite.add(mot))
  }
  if (!nomVu) return null

  const sortie = []
  let garder = false
  let rubriques = 0
  for (const brute of lignes) {
    const ligne = brute.slice(0, 600)
    const titre = rubrique(ligne)
    if (titre) {
      const cle = sansAccents(/^(\S\s+){3,}\S$/.test(ligne) ? ligne.replace(/\s/g, '') : ligne).replace(/[^a-z' -]+/g, ' ').trim()
      garder = titre !== 'autre' || AUTRE_ADMISE.test(cle)
      if (titre === 'experience' || titre === 'formation') rubriques += 1
      if (garder) sortie.push(`## ${TITRES[titre] || cle.toUpperCase()}`)
      continue
    }
    if (!garder || COORDONNEE.test(ligne)) continue
    const propre = ligne.replace(/[\p{L}\p{M}]+/gu, (mot) => (identite.has(sansAccents(mot)) ? '' : mot)).replace(/\s+/g, ' ').trim()
    if (propre) sortie.push(propre)
  }
  const texte = sortie.join('\n').slice(0, 8000)
  return rubriques && texte.length >= 80 ? texte : null
}
