import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { formules, offre, offreGratuite, envoisParJourMin, envoisParJourMax } from '../../site/src/donnees/liens.js'

// Les textes publics décrivent ce que la base fait. La migration 033 a donné
// une offre gratuite à chaque compte et un plafond par formule, alors que les
// CGV, la FAQ, l'Accueil et Réglages disaient encore « 10 par jour pour tous »
// et « l'essai n'est pas ouvert ». Ce fichier relie chaque nombre affiché à la
// règle SQL qui le produit : l'un ne change plus sans l'autre.
const dossier = fileURLToPath(new URL('../migrations/', import.meta.url))
const sql = readdirSync(dossier).filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(dossier + f, 'utf8')).join('\n')
const derniere = (nom) => {
  const debut = sql.lastIndexOf(`create or replace function public.${nom}(`)
  assert.notEqual(debut, -1, `${nom} absente des migrations`)
  return sql.slice(debut, sql.indexOf('\n$$;', debut))
}
const site = (chemin) => readFileSync(fileURLToPath(new URL(`../../site/src/${chemin}`, import.meta.url)), 'utf8')

test('les plafonds affichés sont ceux de plafond_envois_du_jour', () => {
  const corps = derniere('plafond_envois_du_jour')
  for (const formule of formules) {
    assert.match(corps, new RegExp(`when '${formule.id}' then ${formule.envoisParJour}\\b`), formule.id)
    assert.ok(formule.details.includes(`Envoi inclus, jusqu’à ${formule.envoisParJour} par jour`), formule.id)
  }
  assert.match(corps, new RegExp(`else ${offreGratuite.envoisParJour}\\b`), 'plafond de l’offre gratuite')
  assert.equal(envoisParJourMin, 10)
  assert.equal(envoisParJourMax, 35)
})

test('l’offre gratuite affichée est celle qu’accorde la base', () => {
  assert.match(derniere('accorder_offre_gratuite'), new RegExp(`values \\(_user, ${offreGratuite.adresses}, now\\(\\)`))
  // Le lot automatique reste borné à dix quel que soit le plafond.
  assert.match(derniere('prepare_auto_batches'), new RegExp(`- deja_du_jour, ${offre.lotAutomatique}\\)`))
})

test('aucun texte ne dit l’essai fermé ni « 10 par jour » pour tous', () => {
  for (const chemin of ['composants/Questions.astro', 'pages/cgv.astro', 'pages/app/accueil.astro', 'pages/app/reglages.astro']) {
    const page = site(chemin)
    assert.doesNotMatch(page, /pas encore ouverts? à tous|essai gratuit et le paiement ne sont pas|adresses d’essai ne sont pas encore ouvertes/, chemin)
    assert.doesNotMatch(page, /envoisParJour\}? candidatures par jour\.|offre\.envoisParJour|usage\.envoisParJour/, chemin)
  }
  assert.match(site('pages/cgv.astro'), /<dt>Gratuit<\/dt>/)
})

test('aucune fonction non codée n’est rangée sous un prix', () => {
  for (const formule of formules) assert.equal('bientot' in formule, false, formule.id)
  for (const chemin of ['composants/Prix.astro', 'pages/app/reglages.astro', 'pages/cgv.astro']) {
    assert.doesNotMatch(site(chemin), /\.bientot|Bientôt/, chemin)
  }
})

test('Réglages donne une échéance par droit : la date fictive de l’offre gratuite n’en est pas une', () => {
  const page = site('pages/app/reglages.astro')
  const charger = page.slice(page.indexOf('async function chargerFormule'), page.indexOf('async function chargerGmail'))
  assert.match(charger, /select\('formule,/)
  assert.match(charger, /e\.formule !== 'gratuit'/)
  assert.match(charger, /sans date limite/)
  assert.doesNotMatch(charger, /Math\.max\(\.\.\.actifs/, 'la plus lointaine des échéances masquait celle d’un pass')
})

test('les aperçus de partage ne promettent ni envoi sans validation ni lecture du CV', () => {
  assert.doesNotMatch(site('pages/partage.astro'), /toutes seules/)
  const hiver = site('pages/hiver.astro')
  const accueil = site('pages/index.astro')
  assert.doesNotMatch(hiver, /transforme ton CV|analyse ton profil/)
  const titre = (page) => /titre="([^"]+)"/.exec(page)?.[1]
  const description = (page) => /description="([^"]+)"/.exec(page)?.[1]
  assert.equal(titre(hiver), titre(accueil))
  assert.equal(description(hiver), description(accueil))
})
