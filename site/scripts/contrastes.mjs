// Mesure les contrastes des couples réellement utilisés, d'après les valeurs de
// src/styles/jetons.css. Un contraste estimé à l'œil ne compte pas : ce script
// est la preuve chiffrée, et il échoue si un couple passe sous son seuil.
//
// Deux seuils, et une exemption assumée :
//   4,5:1 pour le texte (WCAG 2.2 AA, 1.4.3) ;
//   3:1 pour la bordure d'un élément interactif (1.4.11) ;
//   aucun seuil pour un filet purement décoratif, que 1.4.11 exclut
//   explicitement — d'où les filets à 15 % que demande la charte.
import { readFile } from 'node:fs/promises'

const css = await readFile('src/styles/jetons.css', 'utf8')

const litteral = (nom) => {
  const m = css.match(new RegExp('--' + nom + ':[ ]*(#[0-9a-fA-F]{6})'))
  if (!m) throw new Error(`jeton --${nom} introuvable ou non littéral`)
  const h = m[1].slice(1)
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
}

// color-mix(in srgb, …) interpole dans l'espace sRVB encodé : moyenne pondérée
// composante par composante sur les valeurs gamma.
const melange = (a, part, b) => a.map((v, i) => v * part + b[i] * (1 - part))

const luminance = (c) => {
  const l = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]
}

const ratio = (x, y) => {
  const [a, b] = [luminance(x), luminance(y)].sort((p, q) => q - p)
  return (a + 0.05) / (b + 0.05)
}

const bg = litteral('bg')
const papier = litteral('papier')
const encre = litteral('encre')
const rouge = litteral('rouge')
const encre2 = melange(encre, 0.68, bg)
const bord = melange(encre, 0.55, bg)
const rougeFonce = melange(rouge, 0.88, encre)
const editorialBg = litteral('editorial-bg')
const editorialPaper = litteral('editorial-paper')
const editorialInk = litteral('editorial-ink')
const editorialInk2 = litteral('editorial-ink-2')
const editorialAccent = litteral('editorial-accent')
const editorialMark = litteral('editorial-mark')
const editorialRule = litteral('editorial-rule')

const TEXTE = [
  ['editorial-ink sur fond', editorialInk, editorialBg],
  ['editorial-ink-2 sur fond', editorialInk2, editorialBg],
  ['editorial-ink sur papier', editorialInk, editorialPaper],
  ['editorial-ink-2 sur papier', editorialInk2, editorialPaper],
  ['papier sur accent', editorialPaper, editorialAccent],
  ['editorial-ink sur marqueur', editorialInk, editorialMark],
  // Bouton d'essai : l'offre est écrite en papier adouci à 88 % (le cas le
  // plus faible, dans l'en-tête), et le survol assombrit le bleu vers l'encre.
  ['papier 88 % sur accent — offre du bouton', melange(editorialPaper, 0.88, editorialAccent), editorialAccent],
  ['papier sur accent assombri — survol', editorialPaper, melange(editorialAccent, 0.86, editorialInk)],
  // Accueil : l'étiquette « En file d'envoi », bleu sur un bleu très pâle.
  ['accent sur accent 12 % — statut en file', editorialAccent, melange(editorialAccent, 0.12, editorialPaper)],
  ['encre sur encre 8 % — statut neutre', editorialInk, melange(editorialInk, 0.08, editorialPaper)],
  // Liens bleus sur les deux fonds, et papier sur encre (page courante, bouton
  // de l'alerte) : employés dans l'espace candidat, désormais mesurés.
  ['accent sur fond — liens', editorialAccent, editorialBg],
  ['accent sur papier — liens des tuiles', editorialAccent, editorialPaper],
  ['papier sur encre — page courante', editorialPaper, editorialInk],
  ['encre sur fond', encre, bg],
  ['encre sur papier', encre, papier],
  ['encre-2 sur fond', encre2, bg],
  ['encre-2 sur papier', encre2, papier],
  ['rouge sur fond', rouge, bg],
  ['rouge sur papier', rouge, papier],
  ['papier sur rouge — bouton', papier, rouge],
  ['papier sur encre', papier, encre],
  ['papier sur rouge foncé — survol', papier, rougeFonce],
]

const BORDURES = [
  ['editorial-rule sur fond', editorialRule, editorialBg],
  ['editorial-rule sur papier', editorialRule, editorialPaper],
  ['bord sur fond', bord, bg],
  ['bord sur papier', bord, papier],
  ['encre sur fond', encre, bg],
]

// Couples proscrits : mesurés pour mémoire, jamais employés dans la page.
const PROSCRITS = [['encre sur rouge', encre, rouge, 'le rouge ne porte que du papier']]

let echecs = 0

const bloc = (titre, couples, seuil) => {
  console.log(`\n${titre} — seuil ${String(seuil).replace('.', ',')}:1`)
  for (const [nom, a, b] of couples) {
    const r = ratio(a, b)
    const ok = r >= seuil
    if (!ok) echecs += 1
    console.log(
      `  ${ok ? 'OK   ' : 'ÉCHEC'} ${nom.padEnd(28)} ${r.toFixed(2).replace('.', ',').padStart(6)}:1`
    )
  }
}

bloc('Texte', TEXTE, 4.5)
bloc('Bordures interactives', BORDURES, 3)

console.log('\nFilets décoratifs — hors périmètre de 1.4.11, mesurés pour mémoire')
for (const [nom, part] of [
  ['filet, encre 15 %', 0.15],
  ['filet fort, encre 30 %', 0.3],
]) {
  console.log(
    `  —     ${nom.padEnd(28)} ${ratio(melange(encre, part, bg), bg).toFixed(2).replace('.', ',').padStart(6)}:1`
  )
}

console.log('\nCouples proscrits')
for (const [nom, a, b, raison] of PROSCRITS) {
  console.log(
    `  —     ${nom.padEnd(28)} ${ratio(a, b).toFixed(2).replace('.', ',').padStart(6)}:1   ${raison}`
  )
}

console.log(
  echecs === 0
    ? `\n${TEXTE.length + BORDURES.length} couples soumis à un seuil, aucun échec.`
    : `\n${echecs} couple(s) sous le seuil.`
)
process.exit(echecs === 0 ? 0 : 1)
