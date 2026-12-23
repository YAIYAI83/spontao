import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Migration 019 : on paie l'adresse trouvée, pas l'envoi. Ce que ces tests
// tiennent : un débit n'existe jamais sans l'adresse qui le justifie, une
// adresse n'est jamais payée deux fois, un échec ne coûte rien à la personne,
// et aucune adresse non payée ne part.
const dossier = fileURLToPath(new URL('../migrations/', import.meta.url))
const toutes = readdirSync(dossier).filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(dossier + f, 'utf8')).join('\n')
const derniere = (nom) => {
  const debut = toutes.lastIndexOf(`create or replace function public.${nom}(`)
  assert.notEqual(debut, -1, `${nom} absente`)
  return toutes.slice(debut, toutes.indexOf('\n$$;', debut))
}
// discover-contact délègue sa logique à _shared/adresse-entreprise.mjs : les
// règles de débit se lisent dans les deux fichiers ensemble.
const fonction = ['../functions/discover-contact/index.ts', '../functions/_shared/adresse-entreprise.mjs']
  .map((chemin) => readFileSync(fileURLToPath(new URL(chemin, import.meta.url)), 'utf8')).join('\n')

test('le débit et l’écriture du contact vivent dans la même fonction', () => {
  const corps = derniere('enregistrer_adresse_trouvee')
  assert.match(corps, /insert into public\.contacts/)
  assert.match(corps, /set credits_used = credits_used \+ 1/)
  assert.match(corps, /for update/, 'le droit est verrouillé avant le débit')
  assert.match(corps, /_statut not in \('verified', 'published'\)/, 'seule une adresse envoyable se paie')
  assert.match(corps, /debite_le is not null[\s\S]*return existant\.id/, 'une adresse payée n’est jamais redébitée')
})

test('deux essais payants par crédit, pas un de plus', () => {
  const corps = derniere('noter_essai')
  assert.match(corps, /sum\(2 \* p\.credits_total\)/)
  assert.match(corps, /if essais >= plafond then raise exception 'essais_epuises'/)
})

test('l’envoi ne débite plus rien et exige une adresse payée', () => {
  const corps = derniere('engager_lot')
  assert.doesNotMatch(corps, /credits_used/)
  assert.match(corps, /c\.debite_le is not null/)
})

test('aucune de ces fonctions n’est à portée du navigateur', () => {
  for (const nom of ['droit_de_recherche', 'noter_essai', 'enregistrer_adresse_trouvee', 'engager_lot']) {
    assert.doesNotMatch(toutes, new RegExp(`grant execute on function public\.${nom}\([^)]*\) to (anon|authenticated)`))
  }
})

test('la recherche passe par le débit, et un échec reste gratuit', () => {
  assert.match(fonction, /rpc\('droit_de_recherche'/, 'pas d’IA pour qui ne pourrait pas payer')
  assert.match(fonction, /rpc\('noter_essai'/)
  assert.match(fonction, /rpc\('enregistrer_adresse_trouvee'/)
  assert.doesNotMatch(
    fonction,
    /from\('contacts'\)\s*\.upsert\(\{[^}]*verification_status: 'published'/,
    'une adresse envoyable ne s’écrit jamais sans débit',
  )
  assert.match(fonction, /throw new Error\('contact_not_found'\)/)
})
