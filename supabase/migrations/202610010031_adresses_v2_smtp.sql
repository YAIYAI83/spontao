-- 031 : adresses v2 et vérification SMTP (décision produit, 01/10/2026).
--
-- L'adresse se cherche entreprise par entreprise, au clic sur « Trouver le
-- contact » (discover-contact). La recherche en masse, page fermée, a été
-- abandonnée le 02/10 avant tout déploiement : ni table de lot, ni file, ni
-- travailleur, ni tâche planifiée.
--
-- Trois choses, sans rien changer à ce qui tourne tant que les drapeaux des
-- fonctions restent éteints :
--
--   1. le cache commun des adresses dit désormais d'où vient chaque adresse
--      (nature), quelle version de la recherche de site l'a conclue, quelle
--      preuve rattache le site à l'entreprise, quand le serveur de messagerie
--      l'a confirmée, et si notre vérificateur l'a jamais jugée ; il garde
--      aussi, un jour, le site prouvé d'une recherche qui attend le
--      vérificateur (statut « en_suspens ») ;
--   2. le journal des coûts accepte les nouvelles étapes (déduction confirmée
--      par SMTP, recherche web, aiguillage) et un motif court, jamais une
--      adresse ;
--   3. une même entreprise gardée dans deux dossiers d'un même compte n'est
--      payée qu'une fois (adresse_deja_payee, enregistrer_adresse_trouvee
--      redéfinie), même quand il ne reste plus aucun crédit.
--
-- Ce fichier n'appelle ni pg_cron, ni pg_net, ni Vault : PGlite, qui l'éprouve
-- (tests/adresses-v2-smtp.pg.test.mjs), n'en a aucun.

-- ── 1. Cache commun des adresses ─────────────────────────────────────────────
-- nature : d'où vient l'adresse. Une ligne ancienne (null) vaut « publiee » :
-- toutes les adresses du cache d'avant 031 ont été relues sur le site
-- officiel. « publiee_verifiee » = écrite sur le site ET confirmée par SMTP ;
-- « verifiee_smtp » = déduite (role@domaine) puis confirmée par SMTP, jamais
-- gardée sans cette confirmation.
alter table public.adresses_entreprises
  add column if not exists nature text,
  add column if not exists version_site smallint not null default 1,
  add column if not exists preuve_site text,
  add column if not exists verifie_le timestamptz,
  add column if not exists controle_smtp_le timestamptz;

comment on column public.adresses_entreprises.nature is
  'Provenance de l''adresse : publiee, publiee_webmail, publiee_groupe, verifiee_smtp (déduite puis confirmée par SMTP), publiee_verifiee (publiée et confirmée). Null sur une ligne d''avant 031 = publiee. Toujours null pour un échec.';
comment on column public.adresses_entreprises.version_site is
  'Version de la recherche de site qui a conclu (1 = site-officiel.mjs, 2 = site-officiel-v2.mjs). Un échec d''une version inférieure à celle qui tourne est ignoré : la v2 trouve ce que la v1 manquait.';
comment on column public.adresses_entreprises.preuve_site is
  'Ce qui rattache le site à l''entreprise : siren écrit sur le site, siren d''un parent, titulaire RDAP AFNIC, site déclaré dans Wikidata, ou piste de recherche web prouvée par l''un de ces moyens.';
comment on column public.adresses_entreprises.verifie_le is
  'Date de la confirmation SMTP. Obligatoire pour les natures confirmées : une confirmation sans date ne se périme jamais, donc ne se revérifie jamais.';
comment on column public.adresses_entreprises.controle_smtp_le is
  'Date du dernier avis définitif de notre vérificateur SMTP sur cette adresse (valide, serveur qui accepte tout, serveur qui nous refuse). Null : jamais jugée (ligne d''avant 031, vérificateur absent, en panne ou à son plafond, serveur muet) ; la cascade la soumet alors au vérificateur avant de la rendre, pour qu''aucune adresse ne soit payée sans lui. Sur une ligne en_suspens : les adresses publiées du site ont toutes été refusées à cette date.';

alter table public.adresses_entreprises
  drop constraint if exists adresses_entreprises_nature_check,
  add constraint adresses_entreprises_nature_check check (
    nature is null
    or nature in ('publiee', 'publiee_webmail', 'publiee_groupe', 'verifiee_smtp', 'publiee_verifiee')
  ),
  drop constraint if exists adresses_entreprises_version_site_check,
  add constraint adresses_entreprises_version_site_check check (version_site in (1, 2)),
  drop constraint if exists adresses_entreprises_preuve_site_check,
  add constraint adresses_entreprises_preuve_site_check check (
    preuve_site is null
    or preuve_site in ('siren', 'siren_parent', 'rdap_afnic', 'wikidata', 'recherche')
  ),
  -- Un échec n'a pas de provenance : il ne doit jamais se lire comme une
  -- adresse d'une nature donnée.
  drop constraint if exists adresses_entreprises_introuvable_sans_nature,
  add constraint adresses_entreprises_introuvable_sans_nature check (statut <> 'introuvable' or nature is null),
  drop constraint if exists adresses_entreprises_confirmation_datee,
  add constraint adresses_entreprises_confirmation_datee check (
    nature is null
    or nature not in ('verifiee_smtp', 'publiee_verifiee')
    or verifie_le is not null
  ),
  -- Une recherche suspendue garde un site prouvé, jamais une adresse.
  drop constraint if exists adresses_entreprises_suspens_site,
  add constraint adresses_entreprises_suspens_site check (
    statut <> 'en_suspens' or (site is not null and nature is null and verifie_le is null)
  );

-- L'étape portait une contrainte nommée par PostgreSQL à la création (013).
-- Elle est remplacée sous le même nom ; si une autre contrainte portait encore
-- sur cette seule colonne, les nouvelles étapes resteraient refusées en
-- silence : la migration s'arrête plutôt.
alter table public.adresses_entreprises drop constraint if exists adresses_entreprises_etape_check;
alter table public.recherches_adresses drop constraint if exists recherches_adresses_etape_check;

do $$
declare
  table_cible text;
  restantes integer;
begin
  foreach table_cible in array array['adresses_entreprises', 'recherches_adresses'] loop
    select count(*) into restantes
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
     where c.conrelid = ('public.' || table_cible)::regclass
       and c.contype = 'c'
       and a.attname = 'etape';
    if restantes > 0 then
      raise exception 'contrainte_etape_inattendue_sur_%', table_cible;
    end if;
  end loop;
end;
$$;

alter table public.adresses_entreprises
  add constraint adresses_entreprises_etape_check check (
    etape in ('site', 'ia_gratuite', 'ia_payante', 'hunter', 'deduction_smtp', 'recherche_web')
  );

-- Le statut aussi (contrainte nommée par PostgreSQL en 013), même garde : une
-- contrainte restée sur cette seule colonne refuserait « en_suspens » en
-- silence, et chaque reprise repaierait la recherche web.
alter table public.adresses_entreprises drop constraint if exists adresses_entreprises_statut_check;

do $$
begin
  if exists (
    select 1
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
     where c.conrelid = 'public.adresses_entreprises'::regclass
       and c.contype = 'c'
       and a.attname = 'statut'
       and cardinality(c.conkey) = 1
  ) then
    raise exception 'contrainte_statut_inattendue_sur_adresses_entreprises';
  end if;
end;
$$;

-- en_suspens : site prouvé dont les adresses attendent le vérificateur SMTP,
-- gardé un jour pour que la reprise ne repaie ni la recherche web, ni un
-- essai de la personne, ni la session qui a refusé les adresses publiées.
alter table public.adresses_entreprises
  add constraint adresses_entreprises_statut_check check (statut in ('trouvee', 'introuvable', 'en_suspens'));

-- ── 2. Journal des coûts ─────────────────────────────────────────────────────
-- Le motif dit pourquoi une étape a conclu ainsi (« catch_all », « smtp:429 »).
-- Il n'admet ni « @ » ni « . » : aucune adresse, aucun domaine ne peut y
-- entrer, même par erreur.
alter table public.recherches_adresses
  add column if not exists motif text;

alter table public.recherches_adresses
  add constraint recherches_adresses_etape_check check (
    etape in ('cache', 'cache_negatif', 'site', 'ia_gratuite', 'ia_payante', 'hunter', 'plafond',
              'deduction_smtp', 'aiguillage', 'recherche_web', 'smtp')
  ),
  drop constraint if exists recherches_adresses_motif_check,
  add constraint recherches_adresses_motif_check check (motif is null or motif ~ '^[a-z0-9_:]{1,60}$');

-- ── 3. Une entreprise payée une fois par compte ──────────────────────────────
-- 019 ne cherchait une adresse déjà payée que sur la même ligne de
-- search_companies. Une entreprise (même SIREN, donc même companies.id)
-- gardée dans deux dossiers du même compte était payée deux fois, alors que
-- la seconde adresse sort du cache commun, sans coût pour nous. Désormais, une
-- adresse déjà débitée pour cette entreprise dans un autre dossier du compte
-- fait foi : le nouveau contact reçoit l'adresse trouvée maintenant,
-- rattachée au débit d'origine (même droit, même date), et aucun crédit n'est
-- consommé.
--
-- adresse_deja_payee est la seule définition de « déjà payée », lue à deux
-- moments :
--   - par discover-contact (adresse-entreprise.mjs), AVANT d'exiger un crédit :
--     contrôler le crédit d'abord refusait à une formule vide l'adresse
--     qu'elle avait déjà payée ;
--   - par enregistrer_adresse_trouvee, sous verrou, pour rattacher le nouveau
--     contact au débit d'origine.
-- Les deux dossiers doivent appartenir à _user : rien n'est rendu sinon.
create or replace function public.adresse_deja_payee(_user uuid, _search_company_id uuid)
returns setof public.contacts
language sql
stable
security definer
set search_path = public
as $$
  select c.*
    from public.search_companies ici
    join public.searches s_ici on s_ici.id = ici.search_id
    join public.search_companies autre on autre.company_id = ici.company_id and autre.id <> ici.id
    join public.searches s_autre on s_autre.id = autre.search_id
    join public.contacts c on c.search_company_id = autre.id
   where ici.id = _search_company_id
     and s_ici.user_id = _user
     and s_autre.user_id = _user
     and c.debite_le is not null
     and c.verification_status in ('verified', 'published')
   order by c.debite_le, c.id
   limit 1;
$$;

create or replace function public.enregistrer_adresse_trouvee(
  _user uuid,
  _search_company_id uuid,
  _email text,
  _person_name text,
  _role_label text,
  _statut public.contact_status,
  _fournisseur text,
  _source_url text,
  _verifie_le timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  existant public.contacts%rowtype;
  deja_payee public.contacts%rowtype;
  droit public.pack_entitlements%rowtype;
  entreprise uuid;
  contact_id uuid;
begin
  if _user is null then raise exception 'authentication_required'; end if;
  if _statut not in ('verified', 'published') then raise exception 'contact_status_invalid'; end if;

  select sc.company_id into entreprise
    from public.search_companies sc
    join public.searches s on s.id = sc.search_id
   where sc.id = _search_company_id and s.user_id = _user and sc.decision = 'kept'
   for update of sc;
  if not found then raise exception 'search_company_not_found'; end if;

  -- Déjà payée : rendue telle quelle, jamais redébitée.
  select * into existant from public.contacts
   where search_company_id = _search_company_id and debite_le is not null
     and verification_status in ('verified', 'published');
  if existant.id is not null then return existant.id; end if;

  -- Déjà payée par ce compte dans un autre dossier : le débit d'origine vaut.
  -- Deux dossiers qui la trouvent au même instant (deux onglets, deux clics)
  -- passent l'un après l'autre : le verrou porte sur le couple compte et
  -- entreprise, pris après celui de la ligne propre à chaque dossier, donc
  -- sans croisement possible.
  perform pg_advisory_xact_lock(hashtextextended(_user::text || ':' || entreprise::text, 31));
  select * into deja_payee from public.adresse_deja_payee(_user, _search_company_id);

  -- Le crédit n'est exigé que pour une entreprise jamais payée par ce compte.
  if deja_payee.id is null then
    select * into droit
      from public.pack_entitlements p
     where p.user_id = _user
       and p.starts_at <= now() and p.expires_at > now()
       and p.credits_used < p.credits_total
     order by p.expires_at, p.created_at
     limit 1 for update;
    if droit.id is null then raise exception 'insufficient_or_expired_credits'; end if;
  end if;

  insert into public.contacts(search_company_id, email, person_name, role_label, verification_status,
                              verification_provider, source_url, verified_at, pack_entitlement_id, debite_le)
  values (_search_company_id, lower(_email), _person_name, _role_label, _statut,
          _fournisseur, _source_url, _verifie_le,
          case when deja_payee.id is null then droit.id else deja_payee.pack_entitlement_id end,
          case when deja_payee.id is null then now() else deja_payee.debite_le end)
  on conflict (search_company_id) do update
     set email = excluded.email,
         person_name = excluded.person_name,
         role_label = excluded.role_label,
         verification_status = excluded.verification_status,
         verification_provider = excluded.verification_provider,
         source_url = excluded.source_url,
         verified_at = excluded.verified_at,
         pack_entitlement_id = excluded.pack_entitlement_id,
         debite_le = excluded.debite_le
  returning id into contact_id;

  if deja_payee.id is null then
    update public.pack_entitlements set credits_used = credits_used + 1 where id = droit.id;
  end if;
  return contact_id;
end;
$$;

revoke all on function public.adresse_deja_payee(uuid, uuid) from public, anon, authenticated;
grant execute on function public.adresse_deja_payee(uuid, uuid) to service_role;
revoke all on function public.enregistrer_adresse_trouvee(uuid, uuid, text, text, text, public.contact_status, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.enregistrer_adresse_trouvee(uuid, uuid, text, text, text, public.contact_status, text, text, timestamptz) to service_role;
