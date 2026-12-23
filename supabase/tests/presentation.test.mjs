import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { presenterElement } from '../functions/_shared/preparation.mjs'
import { activiteEnClair, lirePresentation, nomDuSite, phraseDuSite, PHRASE_MAX } from '../functions/_shared/presentation.mjs'
import { adresseAffichee, identiteEntreprise } from '../../site/src/lib/identite-entreprise.js'

const officiels = JSON.parse(readFileSync(new URL('../functions/_shared/naf-rev2.json', import.meta.url), 'utf8')).codes
const libelles = JSON.parse(readFileSync(new URL('../functions/_shared/naf-libelles.json', import.meta.url), 'utf8')).libelles
const page = ({ nom, description, titre = '' }) => `<head><title>${titre}</title>${nom ? `<meta property="og:site_name" content="${nom}">` : ''}<meta name='description' content="${description || ''}"></head>`

test('chaque code officiel a un libellé, qui tient dans la colonne', () => {
  assert.deepEqual(officiels.filter((code) => !libelles[code]), [])
  for (const code of officiels) {
    const texte = activiteEnClair(code)
    assert.ok(texte.length >= 2 && texte.length <= 160, code)
  }
  assert.equal(activiteEnClair('47.71Z'), "Commerce de détail d'habillement")
  assert.equal(activiteEnClair('70.10Z', '43.32A'), 'Travaux de menuiserie bois et PVC')
  assert.equal(activiteEnClair('50.5Z'), null)
  assert.equal(activiteEnClair('constructor'), null)
})

test('le nom du site n’est retenu que s’il recoupe le domaine ou le nom officiel', () => {
  const site = 'https://www.mistermenuiserie.com/'
  assert.equal(nomDuSite(page({ titre: 'Mister Menuiserie : fenêtres' }), { site, nomOfficiel: 'LABEL HABITAT' }), 'Mister Menuiserie')
  assert.equal(nomDuSite(page({ nom: 'Mister Menuiserie | Boutique' }), { site, nomOfficiel: 'LABEL HABITAT' }), 'Mister Menuiserie')
  assert.equal(nomDuSite(page({ nom: 'Accueil', titre: 'Accueil' }), { site, nomOfficiel: 'LABEL HABITAT' }), null)
  assert.equal(nomDuSite(page({ nom: 'Agence Web Dupont' }), { site, nomOfficiel: 'LABEL HABITAT' }), null)
  assert.equal(nomDuSite(page({ nom: 'Mister Menuiserie Website' }), { site, nomOfficiel: 'LABEL HABITAT' }), 'Mister Menuiserie')
})

test('la phrase du site perd ses coordonnées et reste dans la colonne', () => {
  const phrase = phraseDuSite(page({ description: 'Pose de fen&ecirc;tres et de portes dans le Var. &Eacute;crivez &agrave; rh@exemple.fr ou appelez le 04 94 00 00 00.' }))
  assert.match(phrase, /Pose de fenêtres/)
  assert.doesNotMatch(phrase, /@|04 94/)
  assert.ok(phraseDuSite(page({ description: 'Vente de portes et de fenêtres pour la maison '.repeat(20) })).length <= PHRASE_MAX + 1)
  assert.equal(phraseDuSite(page({ description: 'We sell windows and doors for your whole house every day' })), null)
  assert.equal(phraseDuSite(page({ description: 'Just another WordPress site pour la vente de fenêtres et de portes' })), null)
  assert.doesNotMatch(phraseDuSite(page({ description: '&lt;script&gt;x&lt;/script&gt; Vente de portes et de fenêtres pour la maison' })), /<|>/)
})

test('une page illisible ne casse rien', async () => {
  assert.equal(await lirePresentation({ site: 'https://a.fr', nomOfficiel: 'A', lire: async () => ({ ok: false }) }), null)
  assert.equal(await lirePresentation({ site: 'pas une url', nomOfficiel: 'A', lire: async () => { throw new Error('x') } }), null)
})

test('la préparation note la présentation, sans jamais lever', async () => {
  const notes = []
  const base = { lireSite: async () => 'https://www.mistermenuiserie.com/contact', noterPresentation: async (_, valeurs) => notes.push(valeurs) }
  const lireAccueil = async (url) => ({ ok: url === 'https://www.mistermenuiserie.com/', url, texte: page({ nom: 'MisterMenuiserie', description: 'Vente de portes et de fenêtres pour la maison' }) })
  await presenterElement({}, { nom: 'LABEL HABITAT', codeActivite: '43.32A' }, { base, restantMs: 20_000, lireAccueil })
  assert.deepEqual(notes, [{ nomUsage: 'MisterMenuiserie', phrase: 'Vente de portes et de fenêtres pour la maison', activite: 'Travaux de menuiserie bois et PVC' }])
  // Trop peu de temps : aucune lecture du site, l'activité seule.
  await presenterElement({}, { nom: 'X', codeActivite: '43.32A' }, { base, restantMs: 1000, lireAccueil })
  assert.deepEqual(notes[1], { activite: 'Travaux de menuiserie bois et PVC' })
  await presenterElement({}, {}, { base: { ...base, lireSite: async () => { throw new Error('site_illisible') } }, restantMs: 20_000 })
})

test('la carte montre le nom d’usage, et le nom officiel seulement s’il diffère', () => {
  const carte = identiteEntreprise({ nom_usage: 'Mister Menuiserie', activite: 'Menuiserie', presentation: 'Vente de portes' }, { name: 'LABEL HABITAT' })
  assert.deepEqual(carte, { nom: 'Mister Menuiserie', activite: 'Menuiserie', presentation: 'D’après son site : « Vente de portes »', officiel: 'Nom officiel : LABEL HABITAT' })
  assert.equal(identiteEntreprise({ nom_usage: 'Valège' }, { name: 'VALEGE' }).officiel, '')
  assert.equal(identiteEntreprise({}, { name: 'VALEGE' }).nom, 'VALEGE')
})

test('l’adresse ne répète pas le code postal ni la ville', () => {
  assert.equal(adresseAffichee({ address_line: '414 RUE JEAN JAURES 83000 TOULON', postal_code: '83000', city: 'TOULON' }), '414 RUE JEAN JAURES 83000 TOULON')
  assert.equal(adresseAffichee({ address_line: '1 rue Neuve', postal_code: '83000', city: 'Toulon' }), '1 rue Neuve · 83000 · Toulon')
})
