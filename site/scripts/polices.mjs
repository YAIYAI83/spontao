// Découpe les polices Fontsource au strict jeu de caractères français du site, et
// fige l'axe de largeur d'Archivo sur la valeur condensée retenue par la charte.
// Sans ce découpage, Archivo variable pèse 88 ko en latin complet — inacceptable
// pour afficher un titre sur un téléphone d'entrée de gamme venu de TikTok.
// Avec : 26,8 ko, axe de graisse 500-800 conservé.
import subsetFont from 'subset-font'
import { create } from 'fontkit'
import { readFile, writeFile } from 'node:fs/promises'

// Latin de base imprimable, diacritiques du français, ponctuation typographique
// française, et les signes dont la page a besoin (€, ·, —, «»).
//
// Pas d'espace fine insécable U+202F : mesuré absent du cmap des trois familles
// (voir la vérification en fin de fichier). Un découpage ne peut pas ajouter un
// glyphe que la source n'a pas. Le site emploie donc U+00A0, présent partout,
// qui a le bon comportement — insécable — au prix d'une largeur d'espace mot.
// U+2011 est absent aussi, et U+2009 manque à la monospace : ni l'un ni l'autre
// n'est employé.
const JEU = [
  ...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)),
  'àâäçéèêëîïôöùûüÿœæÀÂÄÇÉÈÊËÎÏÔÖÙÛÜŸŒÆ',
  '«»‹›“”‘’—–…·•€°%§©®™№',
  ' ',
].join('')

// Caractères que la page emploie et qui doivent être présents dans chaque
// fichier produit. Une absence n'est pas un avertissement : c'est un échec.
const EXIGES = [' ', '€', '«', '»', '’', '·', '—', 'É', 'œ']

const SOURCES = [
  {
    nom: 'Newsreader · nouvelle direction',
    entree: 'node_modules/@fontsource-variable/newsreader/files/newsreader-latin-wght-normal.woff2',
    sortie: 'public/fonts/newsreader.woff2',
    axes: { wght: { min: 400, max: 700, default: 400 } },
  },
  {
    nom: 'Archivo · titres, boutons',
    entree: 'node_modules/@fontsource-variable/archivo/files/archivo-latin-standard-normal.woff2',
    sortie: 'public/fonts/archivo-cond.woff2',
    // Largeur figée à 82 : la charte demande « gras et condensé ». Garder l'axe
    // wdth ouvert coûterait 38 ko pour une largeur qu'on n'utilise jamais.
    axes: { wdth: { min: 82, max: 82, default: 82 }, wght: { min: 500, max: 800, default: 700 } },
  },
  {
    nom: 'IBM Plex Sans 400 · texte',
    entree: 'node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2',
    sortie: 'public/fonts/plex-sans-400.woff2',
  },
  {
    nom: 'IBM Plex Sans 600 · hors premier écran',
    entree: 'node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2',
    sortie: 'public/fonts/plex-sans-600.woff2',
  },
  {
    nom: 'IBM Plex Mono 400 · hors premier écran',
    entree: 'node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2',
    sortie: 'public/fonts/plex-mono-400.woff2',
  },
  {
    nom: 'IBM Plex Mono 500 · étiquettes, tampons, prix',
    entree: 'node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2',
    sortie: 'public/fonts/plex-mono-500.woff2',
  },
]

const ko = (n) => (n / 1024).toFixed(1).replace('.', ',')
let total = 0
const manquants = []

for (const { nom, entree, sortie, axes } of SOURCES) {
  const avant = await readFile(entree)
  const apres = await subsetFont(avant, JEU, {
    targetFormat: 'woff2',
    ...(axes ? { variationAxes: axes } : {}),
  })
  await writeFile(sortie, apres)
  total += apres.length

  const police = create(apres)
  const absents = EXIGES.filter((c) => !police.hasGlyphForCodePoint(c.codePointAt(0)))
  if (absents.length) {
    manquants.push(`${sortie} : ${absents.map((c) => 'U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')).join(', ')}`)
  }

  console.log(
    `${nom.padEnd(40)} ${ko(avant.length).padStart(6)} ko → ${ko(apres.length).padStart(5)} ko` +
      (absents.length ? '   GLYPHES MANQUANTS' : '')
  )
}

console.log(`${''.padEnd(40)} ${''.padStart(6)}      ${ko(total).padStart(5)} ko au total`)

if (manquants.length) {
  console.error('\nCaractères employés par la page et absents du fichier produit :')
  manquants.forEach((m) => console.error('  ' + m))
  process.exit(1)
}
