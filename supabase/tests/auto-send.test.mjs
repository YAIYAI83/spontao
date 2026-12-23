import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Le mode automatique ouvre une seconde porte d'envoi. Ces tests tiennent les
// conditions décidées par Camille (23 septembre 2026) là où elles vivent : dans
// la base, pas dans l'interface.
const dossier = fileURLToPath(new URL('../migrations/', import.meta.url))
const toutes = readdirSync(dossier)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(dossier + f, 'utf8'))
  .join('\n')

function derniere(nom) {
  const debut = toutes.lastIndexOf(`create or replace function public.${nom}(`)
  assert.notEqual(debut, -1, `${nom} absente des migrations`)
  return toutes.slice(debut, toutes.indexOf('\n$$;', debut))
}

test('les deux portes passent par la même validation', () => {
  assert.match(
    derniere('approve_send_batch'),
    /return public\.engager_lot\(requesting_user, _application_ids, 'manuel'\)/,
    'le bouton doit déléguer à engager_lot',
  )
  assert.match(
    derniere('release_auto_batches'),
    /public\.engager_lot\(lot\.user_id, retenues, 'auto'\)/,
    'le soir doit passer par engager_lot, jamais écrire la file lui-même',
  )
  assert.doesNotMatch(
    derniere('release_auto_batches'),
    /insert into public\.delivery_jobs/,
    'une file écrite hors de engager_lot contournerait crédits et vérifications',
  )
})

test('engager_lot garde toutes les conditions d’un envoi', () => {
  const corps = derniere('engager_lot')
  for (const [motif, raison] of [
    [/a\.status = 'draft'/, 'brouillon seulement'],
    [/sc\.decision = 'kept'/, 'entreprise gardée'],
    [/c\.verification_status in \('verified', 'published'\)/, 'adresse vérifiée ou publiée'],
    [/gmail_connection_required/, 'Gmail connecté'],
    [/c.debite_le is not null/, 'adresse payée (migration 019 : l’envoi ne débite plus)'],
    [/requested_count < 1 or requested_count > 10/, 'lot borné à dix'],
  ]) {
    assert.match(corps, motif, raison)
  }
})

test('engager_lot n’est ouverte à aucun rôle client', () => {
  assert.doesNotMatch(toutes, /grant execute on function public\.engager_lot/)
  assert.match(
    toutes,
    /revoke all on function public\.engager_lot\(uuid, uuid\[\], text\) from public, anon, authenticated;/,
  )
})

test('l’activation exige accord, deux lots manuels et un pass', () => {
  const corps = derniere('enable_auto_send')
  assert.match(corps, /if _accord is not true then raise exception 'consent_required'/)
  assert.match(corps, /b\.origine = 'manuel'/)
  assert.match(corps, /if lots_manuels < 2 then raise exception 'auto_needs_two_manual_batches'/)
  assert.match(corps, /auto_needs_pass/)
  assert.match(corps, /texte_consentement = texte/, 'le texte exact accepté est conservé')
  assert.match(
    derniere('auto_send_blocage'),
    /p\.formule in \('pro', 'premium', 'saison', 'annee'\)/,
    'réservé à Pro et Premium, et aux pass déjà achetés',
  )
})

test('le lot part le soir, et sept jours sans visite arrêtent tout', () => {
  const matin = derniere('prepare_auto_batches')
  assert.match(matin, /time '18:00'/, 'départ annoncé à 18 h')
  assert.match(matin, /paris::time >= time '18:00'/, 'aucun lot préparé après 18 h')
  assert.match(matin, /interval '7 days'/)
  assert.match(matin, /'draft', 'auto', depart/, 'le lot du matin reste annulable')
  const soir = derniere('release_auto_batches')
  assert.match(soir, /b\.part_le <= now\(\)/, 'rien ne part avant l’heure annoncée')
  assert.match(soir, /interval '7 days'/)
  // Le plafond dépend de la formule depuis 033 (10, 25, 35 ou 50).
  assert.match(soir, /limit greatest\(public\.plafond_envois_du_jour\(lot\.user_id\) - deja_du_jour, 0\)/, 'le plafond du jour borne le soir')
})

test('la pause et l’annulation retirent le lot encore annulable', () => {
  assert.match(derniere('pause_auto_send'), /origine = 'auto' and status = 'draft'/)
  assert.match(derniere('cancel_auto_batch'), /origine = 'auto' and status = 'draft'/)
})

test('l’accord figure dans l’export des données', () => {
  assert.match(derniere('export_my_data'), /'envoi_automatique'/)
})

test('le texte accepté en base est mot pour mot celui affiché', () => {
  const page = readFileSync(fileURLToPath(new URL('../../site/src/pages/app/reglages.astro', import.meta.url)), 'utf8')
  const affiche = /const ACCORD_AUTO =\s*'([^']+)'/.exec(page)?.[1]
  assert.ok(affiche, 'ACCORD_AUTO introuvable dans reglages.astro')
  const corps = derniere('enable_auto_send')
  const stocke = [...corps.slice(corps.indexOf('texte constant text')).split(';')[0].matchAll(/'((?:[^']|'')*)'/g)]
    .map((m) => m[1].replaceAll("''", "'"))
    .join('')
  assert.equal(stocke, affiche)
})

test('un pass épuisé mais en cours garde le mode automatique : base, écran et contrat disent la même règle', () => {
  // 019 : les adresses déjà payées doivent pouvoir partir jusqu'au terme du
  // pass. Les CGV promettaient pourtant un arrêt « si le pass est épuisé », et
  // Réglages exigeait encore un solde pour proposer l'activation.
  const blocage = derniere('auto_send_blocage')
  assert.doesNotMatch(blocage, /credits_used/, 'auto_send_blocage ne regarde que l’échéance du pass')
  assert.match(blocage, /p\.expires_at > now\(\)/)
  const lire = (chemin) => readFileSync(fileURLToPath(new URL(chemin, import.meta.url)), 'utf8')
  const cgv = lire('../../site/src/pages/cgv.astro')
  const auto = cgv.slice(cgv.indexOf('<dt>Mode automatique</dt>'), cgv.indexOf('<dt>Fonctions comprises</dt>'))
  assert.ok(auto.length > 0, 'rubrique « Mode automatique » introuvable dans les CGV')
  assert.doesNotMatch(auto, /épuisé/)
  assert.match(auto, /quand la formule prend fin/)
  const reglages = lire('../../site/src/pages/app/reglages.astro')
  const condition = reglages.slice(reglages.indexOf('async function chargerAuto'), reglages.indexOf('const manuels'))
  assert.doesNotMatch(condition, /credits_used/, 'Réglages doit proposer l’activation avec un pass épuisé mais en cours')
  assert.doesNotMatch(reglages, /épuisé ou expiré/)
})
