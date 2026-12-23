import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(new URL('../../site/package.json', import.meta.url))
const { PGlite } = require('@electric-sql/pglite')
const rapport = readFileSync(new URL('../rapports/entonnoir-hebdomadaire.sql', import.meta.url), 'utf8')

test('le dossier attend sa recherche et la vérification compte dans sa vraie semaine', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create schema auth;
      create table auth.users (id integer primary key, created_at timestamptz not null);
      create table public.candidate_profiles (
        id integer primary key, user_id integer not null, created_at timestamptz not null
      );
      create table public.searches (
        id integer primary key, user_id integer not null,
        candidate_profile_id integer not null, created_at timestamptz not null
      );
      create table public.contacts (
        id integer primary key, verification_status text,
        created_at timestamptz not null, verified_at timestamptz
      );
      create table public.send_batches (id integer primary key);
      create table public.applications (
        id integer primary key, status text, sent_at timestamptz
      );
      create table public.batch_items (batch_id integer, application_id integer);
      create table public.recherches_adresses (
        cree_le timestamptz not null, cout_usd numeric, etape text
      );
      insert into auth.users values
        (1, now()), (2, now()), (3, now() - interval '15 days');
      insert into public.candidate_profiles values
        (11, 1, now()), -- CV/profil sans recherche : dossier inachevé
        (21, 2, now()), (22, 2, now()), -- deux recherches, un candidat
        (31, 3, now() - interval '15 days'), (32, 3, now());
      insert into public.searches values
        (201, 2, 21, now()), (202, 2, 22, now()),
        (301, 3, 31, now() - interval '15 days'), (302, 3, 32, now());
      insert into public.contacts values
        (1, 'verified', now() - interval '15 days', now()),
        (2, 'published', now(), null),
        (3, 'verified', now(), null),
        (4, 'risky', now(), null);
    `)
    const lignes = (await db.exec(rapport))[0].rows
    assert.equal(lignes[0].comptes_crees, 2)
    assert.equal(lignes[0].dossiers_termines, 1)
    assert.equal(lignes[0].adresses_verifiees, 1)
    assert.equal(lignes[0].adresses_publiees_non_verifiees, 1)
    assert.equal(lignes[0].adresses_verifiees_sans_date, 1)
    assert.equal(lignes.reduce((n, l) => n + Number(l.dossiers_termines), 0), 2)
    assert.equal(lignes.reduce((n, l) => n + Number(l.adresses_verifiees), 0), 1)
  } finally {
    await db.close()
  }
})
