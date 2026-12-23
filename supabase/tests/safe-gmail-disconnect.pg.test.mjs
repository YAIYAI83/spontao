import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')
const migration = readFileSync(new URL('../migrations/202609290023_safe_gmail_disconnect.sql', import.meta.url), 'utf8')
const verification = readFileSync(new URL('../rapports/verification-migrations-022-023.sql', import.meta.url), 'utf8')
const ancienne = readFileSync(new URL('../migrations/202609200004_gmail_oauth_and_delivery_worker.sql', import.meta.url), 'utf8')
const oubli = ancienne.match(/create or replace function public\.forget_gmail_connection\(_user_id uuid\)[\s\S]*?\n\$\$;/)?.[0]
if (!oubli) throw new Error('forget_gmail_connection_introuvable')

const user = '00000000-0000-4000-8000-000000000001'
const secret = '00000000-0000-4000-8000-000000000002'
const fauxSecret = '00000000-0000-4000-8000-000000000003'
const job = '00000000-0000-4000-8000-000000000004'

test('la déconnexion refuse les envois actifs, bloque les nouveaux et permet de réessayer une révocation', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema vault;
      create table vault.secrets(id uuid primary key, decrypted_secret text not null);
      create view vault.decrypted_secrets as select * from vault.secrets;
      create table public.gmail_connections (
        user_id uuid primary key, refresh_token_secret_id uuid not null,
        revoked_at timestamptz
      );
      create table public.delivery_jobs(id uuid primary key, user_id uuid not null, status text not null);
      create table public.auto_stops(user_id uuid, reason text);
      create function public.arreter_auto_send(_user uuid, _raison text)
      returns void language plpgsql as $$
      begin insert into public.auto_stops values (_user, _raison); end;
      $$;
    `)
    await db.exec(oubli)
    await db.exec(migration)
    await db.query('insert into vault.secrets values ($1, $2)', [secret, 'jeton-de-test-sans-valeur-reelle'])
    await db.query('insert into gmail_connections values ($1, $2, null)', [user, secret])
    await db.query("insert into delivery_jobs values ($1, $2, 'queued')", [job, user])

    await assert.rejects(db.query('select public.begin_gmail_disconnect($1)', [user]), /gmail_jobs_active/)
    const encoreActive = await db.query('select revoked_at from gmail_connections where user_id = $1', [user])
    assert.equal(encoreActive.rows[0].revoked_at, null)

    await db.query('delete from delivery_jobs where id = $1', [job])
    await db.query("insert into delivery_jobs values ($1, $2, 'sending')", [job, user])
    await assert.rejects(db.query('select public.begin_gmail_disconnect($1)', [user]), /gmail_jobs_active/)
    await db.query('delete from delivery_jobs where id = $1', [job])
    const debut = await db.query('select public.begin_gmail_disconnect($1) as resultat', [user])
    assert.deepEqual(debut.rows[0].resultat, {
      secretId: secret,
      refreshToken: 'jeton-de-test-sans-valeur-reelle',
    })
    const arrets = await db.query('select reason from auto_stops where user_id = $1', [user])
    assert.equal(arrets.rows[0].reason, 'gmail_deconnecte')
    await assert.rejects(db.query("insert into delivery_jobs values ($1, $2, 'queued')", [job, user]),
      /gmail_connection_required/)
    await assert.rejects(db.query('update gmail_connections set revoked_at = null where user_id = $1', [user]),
      /gmail_disconnect_pending/)

    // Si Google échoue, le jeton reste disponible pour la prochaine tentative.
    const reprise = await db.query('select public.begin_gmail_disconnect($1) as resultat', [user])
    assert.equal(reprise.rows[0].resultat.refreshToken, debut.rows[0].resultat.refreshToken)
    await assert.rejects(db.query('select public.finish_gmail_disconnect($1, $2)', [user, fauxSecret]),
      /gmail_connection_changed/)
    const termine = await db.query('select public.finish_gmail_disconnect($1, $2) as termine', [user, secret])
    assert.equal(termine.rows[0].termine, true)
    const restes = await db.query('select (select count(*) from gmail_connections) as connexions, (select count(*) from vault.secrets) as secrets')
    assert.equal(restes.rows[0].connexions, 0)
    assert.equal(restes.rows[0].secrets, 0)
    const deja = await db.query('select public.begin_gmail_disconnect($1) as resultat', [user])
    assert.deepEqual(deja.rows[0].resultat, { alreadyDisconnected: true })

    const droits = await db.query(`
      select has_function_privilege('anon', 'public.begin_gmail_disconnect(uuid)', 'EXECUTE') as anon,
             has_function_privilege('authenticated', 'public.begin_gmail_disconnect(uuid)', 'EXECUTE') as candidat,
             has_function_privilege('service_role', 'public.begin_gmail_disconnect(uuid)', 'EXECUTE') as serveur,
             has_function_privilege('anon', 'public.finish_gmail_disconnect(uuid, uuid)', 'EXECUTE') as fin_anon,
             has_function_privilege('authenticated', 'public.finish_gmail_disconnect(uuid, uuid)', 'EXECUTE') as fin_candidat,
             has_function_privilege('service_role', 'public.finish_gmail_disconnect(uuid, uuid)', 'EXECUTE') as fin_serveur
    `)
    assert.deepEqual(droits.rows[0], {
      anon: false, candidat: false, serveur: true,
      fin_anon: false, fin_candidat: false, fin_serveur: true,
    })

    const rapport = await db.exec(verification)
    assert.equal(rapport.length, 3)
    assert.equal(rapport[0].rows.find((r) => r.signature === 'public.begin_gmail_disconnect(uuid)').presente, true)
    assert.equal(rapport[1].rows.length, 2)
    assert.equal(rapport[2].rows[0].travaux_en_file_sans_gmail_actif, 0)
  } finally {
    await db.close()
  }
})
