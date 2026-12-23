-- 040 : contacts OpenStreetMap par extrait local (décision produit du
-- 09/10/2026, « utilise tout les chose gratuit »), derrière ADRESSES_OSM=oui,
-- éteint par défaut.
--
-- 1. osm_contacts : les objets de la carte qui portent ref:FR:SIRET (ou
--    ref:FR:SIREN) et un site ou une boîte de fonction, tirés hors ligne d'un
--    extrait Geofabrik (site/scripts/osm/construire-osm-contacts.mjs) et chargés
--    par site/scripts/osm/charger-osm-contacts.mjs — jamais l'Overpass public.
--    Données © les contributeurs d'OpenStreetMap, licence ODbL 1.0 : base
--    dérivée privée, jamais rendue au navigateur ; toute adresse qui en vient
--    garde l'objet d'origine (source_url sur openstreetmap.org) et s'affiche
--    avec l'attribution. Une ligne par objet, son premier site et sa première
--    boîte de fonction : jamais l'adresse d'une personne ni une messagerie
--    grand public (osm-local.mjs, adresseDeFonction).
--    Ce que la cascade en fait (cascade-adresses.mjs) : le site est une piste
--    que la v2 relit et prouve ; l'adresse n'est gardée qu'au domaine du site
--    prouvé, ou confirmée par notre vérificateur SMTP sans catch-all.
--
-- 2. La preuve osm_siret dans le cache des adresses : un site déclaré sur un
--    objet de la carte qui porte le SIRET complet d'un établissement du
--    registre, avec son nom et son adresse (preuve-site.mjs). La contrainte est
--    redéfinie avec toutes les preuves connues, adresse_postale comprise :
--    040 ne dépend pas de 035 et ne retire rien de ce qu'elle accepte.
--    « osm » seul reste refusé : n'importe qui modifie la carte.
--
-- Ni pg_cron, ni pg_net, ni Vault, ni fonction : PGlite l'éprouve
-- (tests/osm-contacts.pg.test.mjs).

create table if not exists public.osm_contacts (
  osm_type text not null check (osm_type in ('n', 'w', 'r')),
  osm_id bigint not null check (osm_id > 0),
  siret text check (siret is null or siret ~ '^[0-9]{14}$'),
  siren text not null check (siren ~ '^[0-9]{9}$'),
  nom text check (nom is null or char_length(nom) <= 200),
  marque text check (marque is null or char_length(marque) <= 200),
  numero text check (numero is null or char_length(numero) <= 200),
  voie text check (voie is null or char_length(voie) <= 200),
  code_postal text check (code_postal is null or code_postal ~ '^[0-9]{5}$'),
  ville text check (ville is null or char_length(ville) <= 200),
  -- Origine https du site, sans chemin (sources-ouvertes.mjs, origineDuSite).
  website text check (website is null or website ~ '^https://[a-z0-9.-]{4,253}$'),
  email text check (email is null or email ~ '^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,24}$'),
  -- Date de l'extrait lu : une ligne ne vaut que ce que valait la carte ce jour-là.
  maj_le timestamptz not null,
  primary key (osm_type, osm_id),
  constraint osm_contacts_siret_du_siren check (siret is null or left(siret, 9) = siren),
  constraint osm_contacts_utile check (website is not null or email is not null)
);

create index if not exists osm_contacts_siren_idx on public.osm_contacts (siren);

-- RLS sans politique : aucune lecture ni écriture depuis le navigateur. Seul
-- le rôle serveur (baseSupabase.cascade().lireOsm) la lit, par SIREN.
alter table public.osm_contacts enable row level security;
revoke all on table public.osm_contacts from public, anon, authenticated;

comment on table public.osm_contacts is
  'Objets OpenStreetMap (© les contributeurs d''OpenStreetMap, ODbL 1.0) portant un SIRET ou un SIREN, avec leur site et une boîte de fonction, tirés d''un extrait local. Serveur seulement : RLS sans politique, aucun accès navigateur, voulu. Jamais chargée en production sans décision ; jamais par l''Overpass public.';

-- ── 2. Preuve osm_siret dans le cache des adresses ───────────────────────────
alter table public.adresses_entreprises
  drop constraint if exists adresses_entreprises_preuve_site_check,
  add constraint adresses_entreprises_preuve_site_check check (
    preuve_site is null
    or preuve_site in ('siren', 'siren_parent', 'rdap_afnic', 'wikidata', 'recherche', 'adresse_postale', 'osm_siret')
  );

comment on column public.adresses_entreprises.preuve_site is
  'Ce qui rattache le site à l''entreprise : siren écrit sur le site, siren d''un parent, titulaire RDAP AFNIC, site déclaré dans Wikidata, adresse postale du registre écrite avec le nom (adresse_postale), site d''un objet OpenStreetMap portant le SIRET, le nom et l''adresse d''un établissement du registre (osm_siret), ou piste de recherche web prouvée par l''un de ces moyens.';
