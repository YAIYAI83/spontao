-- Cascade de recherche d'adresses : cache commun par entreprise et journal
-- des coûts.
--
-- Une adresse publiée par une entreprise est la même pour tous les candidats :
-- la chercher une fois suffit. Le cache garde aussi les échecs, pour ne pas
-- payer deux fois la même recherche vaine. Ces deux tables ne concernent aucun
-- candidat : elles ne portent aucun user_id et restent réservées au serveur.

create table public.adresses_entreprises (
  siren text primary key check (siren ~ '^[0-9]{9}$'),
  statut text not null check (statut in ('trouvee', 'introuvable')),
  email text,
  person_name text,
  role_label text,
  source_url text,
  site text,
  -- Étape de la cascade qui a conclu : site lu sans IA, IA gratuite ou payante.
  etape text not null check (etape in ('site', 'ia_gratuite', 'ia_payante', 'hunter')),
  -- Pour quel service (métier) l'adresse a été classée : un DSI trouvé pour un
  -- informaticien n'est pas la meilleure adresse pour un commercial.
  service text not null default '',
  trouvee_le timestamptz not null default now(),
  expire_le timestamptz not null,
  check ((statut = 'trouvee') = (email is not null)),
  check (expire_le > trouvee_le)
);

alter table public.adresses_entreprises enable row level security;
comment on table public.adresses_entreprises is
  'Cache serveur des adresses publiées, par SIREN (90 jours) et des échecs (30 jours). RLS sans politique : aucun accès navigateur, voulu.';

create table public.recherches_adresses (
  id bigint generated always as identity primary key,
  siren text not null check (siren ~ '^[0-9]{9}$'),
  etape text not null check (etape in ('cache', 'cache_negatif', 'site', 'ia_gratuite', 'ia_payante', 'hunter', 'plafond')),
  fournisseur text,
  recherches_web integer not null default 0 check (recherches_web >= 0),
  jetons integer not null default 0 check (jetons >= 0),
  -- En dollars : c'est la monnaie de facturation des fournisseurs d'IA. Une
  -- conversion ici serait un taux inventé.
  cout_usd numeric(10, 5) not null default 0 check (cout_usd >= 0),
  trouvee boolean not null,
  cree_le timestamptz not null default now()
);

create index recherches_adresses_jour_idx on public.recherches_adresses (cree_le);

alter table public.recherches_adresses enable row level security;
comment on table public.recherches_adresses is
  'Journal des coûts de la cascade, une ligne par étape tentée. RLS sans politique : lu par le serveur et la page d''administration seulement.';
