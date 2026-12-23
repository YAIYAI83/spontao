-- 036 : les adresses se préparent en arrière-plan, avant le tri.
--
-- Décision produit du 2 octobre 2026. Dès qu'une recherche rend ses
-- entreprises, le serveur cherche leurs adresses sans attendre la personne :
-- la pile de cartes ne montre ensuite QUE des entreprises dont l'adresse est
-- prête. « Garder » obtient (et fait payer) l'adresse ; « Écarter » ne coûte
-- rien. Si trop peu d'adresses sont prêtes, le travailleur va chercher d'autres
-- entreprises : pages suivantes de l'API, puis rayon élargi 10 → 25 → 50 km,
-- jamais au-delà, jamais la France entière d'office. Le but : que la personne
-- puisse toujours atteindre les adresses qu'elle a payées, tant que la zone a
-- des entreprises.
--
-- Rien n'est payé ici. Une préparation ne crée ni contact ni débit : l'adresse
-- trouvée ne vit qu'au cache commun (adresses_entreprises, fermé au
-- navigateur), et seul le clic « Garder » la paie, par discover-contact et
-- enregistrer_adresse_trouvee (019, 031). Les tables ci-dessous ne portent
-- jamais une adresse : un statut, une provenance, des compteurs.
--
-- Ce qui borne notre coût, puisque les essais par adresse achetée (021) ne
-- s'appliquent pas à des entreprises que personne n'a encore gardées :
--   — aucune préparation sans adresse restante à payer (même définition du
--     droit en cours que droit_de_recherche), et un objectif d'adresses prêtes
--     borné par ces crédits : préparer des cartes qu'on ne pourra pas garder
--     ne sert à personne ;
--   — un objectif et un plafond d'entreprises examinées par recherche : 60 et
--     400 avec un pass en cours, 15 et 100 sinon ;
--   — trois lancements (préparation ou relance) par compte et par 24 h,
--     comptés dans un journal qui ne dépend que du compte : supprimer un
--     profil, et avec lui ses recherches, ne rend pas un lancement ;
--   — un budget propre à la préparation, plus petit que celui du clic :
--     sessions du vérificateur SMTP (par jour pour tout le produit, par compte,
--     et au plus une par minute, pour que « Garder » trouve son tour) et
--     dollars de recherche web (par jour et par compte). Le clic « Garder »,
--     qu'on attend devant l'écran et qu'on paie, garde le reste ;
--   — l'arrêt dès l'objectif atteint : les entreprises restantes attendent une
--     relance (« Préparer d'autres entreprises »).
--
-- Une attente imposée (vérificateur occupé, quota, budget du jour, temps de
-- l'appel épuisé) ne coûte pas un des six essais d'une entreprise : seuls les
-- vrais échecs (panne levée, travailleur tombé) en usent. Et tant que des
-- entreprises attendent une cause qui touche tout le monde, la zone ne
-- s'élargit pas : sinon une panne du vérificateur remplirait le plafond
-- d'entreprises lointaines qui buteraient sur la même panne.
--
-- Le cache commun gagne aussi une mémoire de reprise (adresses_entreprises.
-- reprise) : ce qui a déjà été payé ou conclu pour une entreprise (recherche
-- web sans site, verdict de la déduction, recherche élargie sans conclusion)
-- n'est pas repayé par la reprise suivante. Et deux provenances d'adresse
-- confirmée par SMTP, venues de la recherche élargie : relevée sur le web à son
-- propre domaine (verifiee_web), ou boîte d'une société de son groupe
-- (verifiee_groupe). Elles ne se disent pas « déduites ».
--
-- Autonome : ne dépend que de 001 à 034 (rien de 035).
-- Ordre de mise en service : appliquer 036, PUIS déployer discover-contact,
-- search-companies et preparation-worker dans la foulée. Le code écrit au
-- cache les nouvelles natures et la mémoire de reprise, que seule 036 admet ;
-- la tâche planifiée appelle preparation-worker chaque minute, et l'appel
-- échoue sans effet tant que la fonction n'est pas déployée.

-- ── 1. Tables ────────────────────────────────────────────────────────────────

create table public.preparations_adresses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  search_id uuid not null unique references public.searches(id) on delete cascade,
  statut text not null default 'en_cours',
  -- Entreprises à adresse prête voulues ; au-delà, la préparation s'arrête.
  objectif integer not null,
  -- Entreprises examinées au plus pour cette recherche, élargissements compris.
  plafond_entreprises integer not null,
  -- Recalculés depuis les éléments (recompter_preparation), jamais incrémentés :
  -- un résultat rejoué ne compte pas deux fois.
  examinees integer not null default 0,
  pretes integer not null default 0,
  sans_adresse integer not null default 0,
  portails integer not null default 0,
  -- Prochaine page de l'API à lire au rayon courant. Les pages 1 à 4 sont
  -- celles de search-companies ; un élargissement de rayon repart de 1.
  page_suivante integer not null default 5,
  -- Rayon de la recherche, fixé à la création : nul pour une recherche France
  -- entière, qui ne s'élargit jamais. Lu ici et non dans le profil, que la
  -- personne peut modifier : un profil passé en France entière ne doit pas
  -- faire refuser chaque élargissement (rayon_invalide) pour toujours.
  rayon_depart_km integer,
  -- Rayon lu, en km : nul tant que la zone de départ n'a pas été élargie.
  rayon_km integer,
  -- Nombre d'élargissements du rayon : 0 = zone de départ.
  elargissements integer not null default 0,
  -- Plus rien à examiner maintenant : le travailleur doit aller chercher
  -- d'autres entreprises. Posé et levé par recompter_preparation seulement.
  a_elargir boolean not null default false,
  -- Plus aucune entreprise nouvelle à 50 km (ou au rayon d'une recherche
  -- ancienne ou nationale) : rien ne sert d'élargir encore.
  zone_epuisee boolean not null default false,
  -- Prochain élargissement permis : le travailleur le prend comme un bail
  -- (prendre_preparations_a_elargir) ; un échec passager laisse ce bail
  -- courir, et les autres préparations passent devant. Deux préparations en
  -- échec ne bloquent plus la file de tout le produit.
  prochain_elargissement_le timestamptz not null default now(),
  motif_fin text,
  cree_le timestamptz not null default now(),
  maj_le timestamptz not null default now(),
  termine_le timestamptz,
  constraint preparations_adresses_statut_check check (statut in ('en_cours', 'terminee')),
  constraint preparations_adresses_plafond_check check (plafond_entreprises between 1 and 1000),
  constraint preparations_adresses_objectif_check check (objectif between 1 and plafond_entreprises),
  constraint preparations_adresses_compteurs_check check (
    examinees >= 0 and pretes >= 0 and sans_adresse >= 0 and portails >= 0
    and pretes + sans_adresse + portails <= examinees
  ),
  constraint preparations_adresses_page_check check (page_suivante between 1 and 1000),
  constraint preparations_adresses_rayon_depart_check check (rayon_depart_km is null or rayon_depart_km in (10, 25, 50)),
  constraint preparations_adresses_rayon_check check (rayon_km is null or rayon_km in (10, 25, 50)),
  -- 10 → 25 → 50 : deux élargissements au plus.
  constraint preparations_adresses_elargissements_check check (elargissements between 0 and 2),
  constraint preparations_adresses_fin_datee_check check ((statut = 'terminee') = (termine_le is not null)),
  constraint preparations_adresses_motif_fin_check check (
    motif_fin is null or motif_fin in ('objectif_atteint', 'plafond_atteint', 'zone_epuisee')
  ),
  constraint preparations_adresses_elargir_check check (statut = 'en_cours' or not a_elargir)
);

create index preparations_adresses_user_idx on public.preparations_adresses (user_id, cree_le desc);
create index preparations_adresses_a_elargir_idx
  on public.preparations_adresses (prochain_elargissement_le) where statut = 'en_cours' and a_elargir;

create table public.preparation_elements (
  id bigint generated always as identity primary key,
  preparation_id uuid not null references public.preparations_adresses(id) on delete cascade,
  search_company_id uuid not null unique references public.search_companies(id) on delete cascade,
  statut text not null default 'en_attente',
  -- Pourquoi l'élément attend, n'a rien conclu ou a échoué : un code court,
  -- jamais une adresse ni un domaine (ni « @ », ni « . »).
  motif text,
  -- Vrais essais : un passage qui a échoué (panne levée) ou dont le
  -- travailleur est tombé (bail expiré). Six au plus.
  essais integer not null default 0,
  -- Attentes imposées : le vérificateur occupé, un quota, le budget du jour,
  -- le temps d'un appel épuisé. Elles ne prennent pas d'essai ; cinquante au
  -- plus, pour qu'une attente qui ne finit jamais finisse quand même.
  attentes integer not null default 0,
  prochain_essai_le timestamptz not null default now(),
  bail_jusqua timestamptz,
  -- Provenance de l'adresse prête, telle que la cascade la nomme. Jamais
  -- l'adresse elle-même : elle ne se montre qu'après « Garder ».
  nature text,
  maj_le timestamptz not null default now(),
  constraint preparation_elements_statut_check check (
    statut in ('en_attente', 'en_cours', 'prete', 'sans_adresse', 'portail', 'a_reprendre', 'erreur')
  ),
  constraint preparation_elements_motif_check check (motif is null or motif ~ '^[a-z0-9_:]{1,60}$'),
  constraint preparation_elements_essais_check check (essais between 0 and 6),
  constraint preparation_elements_attentes_check check (attentes between 0 and 50),
  -- Un élément en cours a toujours un bail : sans lui, un travailleur tombé
  -- laisserait l'élément « en cours » pour toujours.
  constraint preparation_elements_bail_check check ((statut = 'en_cours') = (bail_jusqua is not null)),
  constraint preparation_elements_nature_check check (
    (statut = 'prete') = (nature is not null)
    and (nature is null or nature in (
      'publiee', 'publiee_webmail', 'publiee_groupe', 'publiee_verifiee', 'verifiee_smtp', 'verifiee_web', 'verifiee_groupe'
    ))
  )
);

create index preparation_elements_file_idx
  on public.preparation_elements (prochain_essai_le, id)
  where statut in ('en_attente', 'en_cours', 'a_reprendre');
create index preparation_elements_preparation_idx on public.preparation_elements (preparation_id, statut);

-- Chaque lancement (préparation créée ou relancée), par compte. Rattaché au
-- compte seul : la ligne ne disparaît qu'avec le compte, jamais avec un
-- profil ou une recherche que la personne supprime. C'est ce journal, et non
-- la préparation, qui compte la limite de trois par 24 h.
create table public.preparation_lancements (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  lance_le timestamptz not null default now()
);

create index preparation_lancements_user_idx on public.preparation_lancements (user_id, lance_le desc);

-- Ce que la préparation a consommé : une session du vérificateur SMTP, ou une
-- dépense de recherche web. Le compte devient nul quand il est effacé : la
-- ligne compte encore dans la journée du produit, sans plus désigner
-- personne. Aucune adresse, aucun domaine, aucune entreprise.
create table public.preparation_consommation (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users(id) on delete set null,
  cree_le timestamptz not null default now(),
  sessions_smtp integer not null default 0,
  cout_usd numeric(10, 5) not null default 0,
  constraint preparation_consommation_sessions_check check (sessions_smtp between 0 and 1),
  constraint preparation_consommation_cout_check check (cout_usd >= 0),
  constraint preparation_consommation_non_vide check (sessions_smtp > 0 or cout_usd > 0)
);

create index preparation_consommation_jour_idx on public.preparation_consommation (cree_le);
create index preparation_consommation_compte_idx on public.preparation_consommation (user_id, cree_le);

alter table public.preparations_adresses enable row level security;
alter table public.preparation_elements enable row level security;
alter table public.preparation_lancements enable row level security;
alter table public.preparation_consommation enable row level security;

-- Lecture seule pour la personne, sur ses propres préparations : l'écran suit
-- l'avancement et montre les cartes prêtes. Toute écriture passe par les
-- fonctions ci-dessous. Le journal des lancements et la consommation n'ont
-- aucune politique : réservés au serveur.
create policy preparations_adresses_select_own on public.preparations_adresses
for select to authenticated using ((select auth.uid()) = user_id);

create policy preparation_elements_select_own on public.preparation_elements
for select to authenticated using (
  exists (
    select 1 from public.preparations_adresses p
     where p.id = preparation_elements.preparation_id and p.user_id = (select auth.uid())
  )
);

-- Supabase accorde par défaut tous les droits de table à anon et
-- authenticated ; RLS refuse déjà les écritures, ce retrait le dit une seconde
-- fois. La lecture reste au seul titre des politiques ci-dessus.
revoke insert, update, delete, truncate, references, trigger
  on table public.preparations_adresses, public.preparation_elements from public, anon, authenticated;
revoke select on table public.preparations_adresses, public.preparation_elements from public, anon;
revoke all on table public.preparation_lancements, public.preparation_consommation from public, anon, authenticated;

comment on table public.preparations_adresses is
  'Préparation des adresses d''une recherche, en arrière-plan (preparation-worker). Aucune adresse, aucun débit : des compteurs. Lue par la personne (RLS), écrite par les seules fonctions de 036.';
comment on table public.preparation_elements is
  'Une entreprise d''une préparation. File réservée par reserver_elements_preparation (bail de 3 min, 6 vrais essais, 50 attentes imposées), close par terminer_element_preparation. nature dit la provenance de l''adresse prête, jamais l''adresse.';
comment on table public.preparation_lancements is
  'Lancements de préparation par compte (trois par 24 h). Rattachés au compte, pas à la recherche : supprimer un profil ne rend aucun lancement. RLS sans politique : serveur seulement.';
comment on table public.preparation_consommation is
  'Sessions SMTP et dépenses de recherche web de la préparation, pour son budget propre (produit, compte). Ni adresse, ni entreprise. RLS sans politique : serveur seulement.';

-- ── 2. Le cache commun : nouvelles provenances et mémoire de reprise ────────
-- verifiee_web : relevée hors du site par la recherche élargie, au domaine de
-- l'entreprise, confirmée par son serveur. verifiee_groupe : boîte d'une
-- société de son groupe (sœur ou mère prouvée par le registre), confirmée par
-- le serveur du groupe. Toutes deux confirmées, donc datées.
alter table public.adresses_entreprises
  add column if not exists reprise jsonb;

comment on column public.adresses_entreprises.reprise is
  'Mémoire d''une recherche en suspens (statut en_suspens, un jour) : ce qui a déjà été payé ou conclu, pour que la reprise ne le repaie pas. Clés : recherche_web (sans_site), deduction (aucune_valide, catch_all), elargie (non_conclue). Jamais une adresse.';

alter table public.adresses_entreprises
  drop constraint if exists adresses_entreprises_nature_check,
  add constraint adresses_entreprises_nature_check check (
    nature is null
    or nature in ('publiee', 'publiee_webmail', 'publiee_groupe', 'verifiee_smtp', 'publiee_verifiee', 'verifiee_web', 'verifiee_groupe')
  ),
  drop constraint if exists adresses_entreprises_confirmation_datee,
  add constraint adresses_entreprises_confirmation_datee check (
    nature is null
    or nature not in ('verifiee_smtp', 'publiee_verifiee', 'verifiee_web', 'verifiee_groupe')
    or verifie_le is not null
  ),
  -- Une recherche suspendue garde un site prouvé ou une mémoire, jamais une
  -- adresse.
  drop constraint if exists adresses_entreprises_suspens_site,
  add constraint adresses_entreprises_suspens_site check (
    statut <> 'en_suspens' or (email is null and nature is null and verifie_le is null and (site is not null or reprise is not null))
  ),
  drop constraint if exists adresses_entreprises_reprise_check,
  add constraint adresses_entreprises_reprise_check check (
    reprise is null or (
      statut = 'en_suspens'
      and jsonb_typeof(reprise) = 'object'
      and (reprise - array['recherche_web', 'deduction', 'elargie']) = '{}'::jsonb
      and coalesce(reprise ->> 'recherche_web', 'sans_site') = 'sans_site'
      and coalesce(reprise ->> 'deduction', 'aucune_valide') in ('aucune_valide', 'catch_all')
      and coalesce(reprise ->> 'elargie', 'non_conclue') = 'non_conclue'
    )
  );

-- ── 3. Bornes d'une préparation ──────────────────────────────────────────────

-- Un pass en cours avec des adresses restantes : objectif 60, plafond 400.
-- L'offre gratuite seule, ou un pass épuisé : 15 et 100. Même définition du
-- droit en cours que droit_de_recherche (019) et plafond_envois_du_jour (033),
-- remboursement compris (028).
create or replace function public.preparation_payante(_user uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (
    select 1 from public.pack_entitlements p
     where p.user_id = _user
       and p.formule is distinct from 'gratuit'
       and p.revoked_at is null
       and p.starts_at <= now() and p.expires_at > now()
       and p.credits_used < p.credits_total
  );
$$;

-- Adresses que le compte peut encore payer, tous droits en cours confondus
-- (même définition que droit_de_recherche, remboursement compris). Zéro : la
-- préparation ne démarre pas, et l'objectif ne dépasse jamais le double de ce
-- nombre (trois cartes au moins), de quoi choisir sans préparer pour rien.
create or replace function public.adresses_restantes(_user uuid)
returns integer
language sql
stable
set search_path = public
as $$
  select coalesce(sum(p.credits_total - p.credits_used), 0)::integer
    from public.pack_entitlements p
   where p.user_id = _user
     and p.revoked_at is null
     and p.starts_at <= now() and p.expires_at > now()
     and p.credits_used < p.credits_total;
$$;

-- Lancements (préparations créées et relances) des dernières 24 h, toutes
-- recherches du compte confondues, supprimées comprises.
create or replace function public.lancements_du_jour(_user uuid)
returns integer
language sql
stable
set search_path = public
as $$
  select count(*)::integer
    from public.preparation_lancements l
   where l.user_id = _user
     and l.lance_le > now() - interval '24 hours';
$$;

-- Une entreprise déjà gardée, ou à laquelle le compte a déjà écrit, dans un
-- AUTRE dossier : elle n'a pas à revenir en carte. Garder ne la paierait pas
-- (adresse déjà payée, 031), mais la proposer pousserait à lui écrire une
-- seconde fois (037 le refuse au moment de l'envoi).
create or replace function public.entreprise_retenue_ailleurs(_user uuid, _company_id uuid, _search_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (
    select 1
      from public.search_companies sc
      join public.searches s on s.id = sc.search_id
     where s.user_id = _user
       and sc.company_id = _company_id
       and sc.search_id <> _search_id
       and (sc.decision = 'kept'
            or exists (
              select 1 from public.applications a
               where a.search_company_id = sc.id
                 and (a.status in ('queued', 'sent') or a.sent_at is not null or a.uncertain_send_at is not null)
            ))
  );
$$;

-- Les attentes qui ne sont pas des échecs : rien n'a été tenté pour de bon,
-- l'essai réservé est rendu (terminer_element_preparation).
create or replace function public.attente_imposee(_motif text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(_motif in (
    'verification_en_attente', 'quota_verificateur', 'quota_preparation',
    'budget_du_jour_atteint', 'recherche_indisponible', 'temps_manquant'
  ), false);
$$;

-- ── 4. Compteurs et clôture ──────────────────────────────────────────────────
-- La préparation est verrouillée AVANT le comptage : en lecture validée,
-- chaque instruction prend un nouvel instantané, et compter après le verrou
-- voit ce qu'un autre travailleur vient de valider.
-- Ordre des verrous partout : élément, puis préparation — jamais l'inverse.
--
-- Fin : objectif atteint ; ou plus rien à examiner, ni à reprendre, et ni
-- place sous le plafond ni entreprise nouvelle dans la zone. Sinon, plus rien
-- à examiner maintenant mais de la place et une zone non épuisée : a_elargir,
-- le travailleur ira chercher d'autres entreprises. Une entreprise « à
-- reprendre » pour une raison qui lui est propre (serveur muet…) n'empêche
-- pas d'élargir ; une attente commune à tous (vérificateur occupé ou à sa
-- limite du jour, budget, moteur en panne, panne de base, temps d'appel), si :
-- les entreprises nouvelles y buteraient de même, et ne feraient que noyer
-- les proches qui n'attendent que la fin de la panne.
create or replace function public.recompter_preparation(_preparation_id uuid)
returns void
language plpgsql
set search_path = public
as $$
declare
  p public.preparations_adresses%rowtype;
  n_total integer;
  n_examinees integer;
  n_pretes integer;
  n_sans integer;
  n_portails integer;
  n_actifs integer;
  n_differes integer;
  n_attente_commune integer;
  fin text;
begin
  select * into p from public.preparations_adresses where id = _preparation_id for update;
  if not found then return; end if;

  select count(*),
         count(*) filter (where e.statut in ('prete', 'sans_adresse', 'portail', 'erreur')),
         count(*) filter (where e.statut = 'prete'),
         count(*) filter (where e.statut = 'sans_adresse'),
         count(*) filter (where e.statut = 'portail'),
         count(*) filter (where e.statut in ('en_attente', 'en_cours')),
         count(*) filter (where e.statut = 'a_reprendre'),
         count(*) filter (where e.statut = 'a_reprendre'
                            and (public.attente_imposee(e.motif) or e.motif = 'panne_passagere'))
    into n_total, n_examinees, n_pretes, n_sans, n_portails, n_actifs, n_differes, n_attente_commune
    from public.preparation_elements e
   where e.preparation_id = _preparation_id;

  if p.statut = 'en_cours' then
    if n_pretes >= p.objectif then
      fin := 'objectif_atteint';
    elsif n_actifs = 0 and n_differes = 0 and (p.zone_epuisee or n_total >= p.plafond_entreprises) then
      fin := case when p.zone_epuisee then 'zone_epuisee' else 'plafond_atteint' end;
    end if;
  end if;

  update public.preparations_adresses
     set examinees = n_examinees,
         pretes = n_pretes,
         sans_adresse = n_sans,
         portails = n_portails,
         statut = case when fin is not null then 'terminee' else p.statut end,
         motif_fin = case when fin is not null then fin else p.motif_fin end,
         termine_le = case when fin is not null then now() else p.termine_le end,
         a_elargir = fin is null and p.statut = 'en_cours' and n_actifs = 0 and n_attente_commune = 0
           and not p.zone_epuisee and n_total < p.plafond_entreprises,
         maj_le = now()
   where id = _preparation_id;
end;
$$;

-- ── 5. Démarrer (rôle serveur, appelé par search-companies) ──────────────────
-- Idempotente : une préparation existe déjà pour cette recherche, elle est
-- rendue telle quelle, complétée des entreprises en attente qui n'y figurent
-- pas encore (recherche relancée après un échec : ses search_companies ont été
-- recréées), sans compter de lancement.
-- Refus : authentication_required, search_not_found, trop_de_preparations,
-- insufficient_or_expired_credits (plus aucune adresse à payer).
create or replace function public.demarrer_preparation(_user uuid, _search_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  existante public.preparations_adresses%rowtype;
  nouvelle uuid;
  payante boolean;
  plafond integer;
  restantes integer;
  rayon_depart integer;
  inscrits integer;
  ajoutes integer;
begin
  if _user is null then raise exception 'authentication_required'; end if;

  -- Verrou du compte d'abord : deux lancements simultanés se comptent l'un
  -- après l'autre, la limite de trois par 24 h ne se double pas.
  perform pg_advisory_xact_lock(hashtextextended('preparation:' || _user::text, 0));

  perform 1 from public.searches s where s.id = _search_id and s.user_id = _user for update;
  if not found then raise exception 'search_not_found'; end if;

  select * into existante from public.preparations_adresses p where p.search_id = _search_id for update;
  if found then
    select count(*) into inscrits from public.preparation_elements e where e.preparation_id = existante.id;
    insert into public.preparation_elements(preparation_id, search_company_id)
    select existante.id, sc.id
      from public.search_companies sc
     where sc.search_id = _search_id
       and sc.decision = 'pending'
       and not exists (select 1 from public.preparation_elements e where e.search_company_id = sc.id)
       and not public.entreprise_retenue_ailleurs(_user, sc.company_id, _search_id)
     order by sc.rank
     limit greatest(existante.plafond_entreprises - inscrits, 0)
    on conflict (search_company_id) do nothing;
    get diagnostics ajoutes = row_count;
    if ajoutes > 0 and existante.statut = 'terminee' then
      update public.preparations_adresses
         set statut = 'en_cours', termine_le = null, motif_fin = null, maj_le = now()
       where id = existante.id;
    end if;
    perform public.recompter_preparation(existante.id);
    return existante.id;
  end if;

  if public.lancements_du_jour(_user) >= 3 then raise exception 'trop_de_preparations'; end if;
  restantes := public.adresses_restantes(_user);
  if restantes < 1 then raise exception 'insufficient_or_expired_credits'; end if;

  payante := public.preparation_payante(_user);
  plafond := case when payante then 400 else 100 end;
  select case when cp.nationwide then null else cp.radius_km end into rayon_depart
    from public.searches s
    join public.candidate_profiles cp on cp.id = s.candidate_profile_id
   where s.id = _search_id;

  insert into public.preparations_adresses(user_id, search_id, objectif, plafond_entreprises, rayon_depart_km)
  values (
    _user, _search_id,
    least(case when payante then 60 else 15 end, greatest(2 * restantes, 3), plafond),
    plafond,
    rayon_depart
  )
  returning id into nouvelle;

  insert into public.preparation_lancements(user_id) values (_user);
  -- Au-delà d'une semaine, un lancement ne compte plus pour rien.
  delete from public.preparation_lancements
   where user_id = _user and lance_le < now() - interval '7 days';

  -- Dans l'ordre de pertinence : les premières entreprises de la liste sont
  -- servies les premières. Celles déjà triées (gardées ou écartées) n'ont pas
  -- à attendre une carte, ni celles déjà retenues dans un autre dossier.
  insert into public.preparation_elements(preparation_id, search_company_id)
  select nouvelle, sc.id
    from public.search_companies sc
   where sc.search_id = _search_id and sc.decision = 'pending'
     and not public.entreprise_retenue_ailleurs(_user, sc.company_id, _search_id)
   order by sc.rank
   limit plafond
  on conflict (search_company_id) do nothing;

  -- Aucune entreprise (zone vide au rayon du profil) : le recomptage pose
  -- a_elargir, et le travailleur élargit.
  perform public.recompter_preparation(nouvelle);
  return nouvelle;
end;
$$;

-- ── 6. Réserver du travail (rôle serveur) ────────────────────────────────────
-- Plusieurs travailleurs peuvent tourner ensemble (un appel par minute, chacun
-- jusqu'à 110 s, plus les premières entreprises traitées par search-companies) :
-- skip locked leur fait prendre des éléments différents sans s'attendre. Un
-- bail de 3 minutes dépasse la durée d'un appel : un bail expiré veut dire un
-- travailleur tombé, et l'élément est repris. Au sixième vrai essai l'élément
-- sort en erreur plutôt que de tourner sans fin.
--
-- Équité : les COMPTES sont servis à tour de rôle (premier élément de chacun,
-- puis second…) : trois recherches d'un même compte ne valent pas trois parts
-- face à la recherche unique d'un autre. Dans un compte, l'ordre des
-- préparations, puis l'ordre de pertinence. _preparation_id restreint à une
-- seule préparation (le premier passage de search-companies).
create or replace function public.reserver_elements_preparation(_max integer, _preparation_id uuid default null)
returns table (element_id bigint, preparation_id uuid, user_id uuid, search_company_id uuid, siren text)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  touchees uuid[];
  prep uuid;
begin
  if _max is null or _max < 1 or _max > 20 then raise exception 'reservation_size_invalid'; end if;

  -- 1. Six vrais essais : erreur.
  with a_clore as (
    select e.id
      from public.preparation_elements e
      join public.preparations_adresses p on p.id = e.preparation_id
     where p.statut = 'en_cours'
       and (_preparation_id is null or p.id = _preparation_id)
       and e.essais >= 6
       and ((e.statut in ('en_attente', 'a_reprendre') and e.prochain_essai_le <= now())
            or (e.statut = 'en_cours' and e.bail_jusqua < now()))
     for update of e skip locked
  ), clos as (
    update public.preparation_elements e
       set statut = 'erreur', motif = 'essais_max', nature = null, bail_jusqua = null, maj_le = now()
      from a_clore a
     where e.id = a.id
    returning e.preparation_id
  )
  select coalesce(array_agg(distinct c.preparation_id), '{}') into touchees from clos c;

  -- Préparations verrouillées dans un ordre fixe : deux travailleurs ne
  -- s'attendent jamais l'un l'autre en croix.
  for prep in select distinct x from unnest(touchees) x order by x loop
    perform public.recompter_preparation(prep);
  end loop;

  -- 2. Réservation. L'état est relu au verrou (condition répétée dans
  -- « choisis ») : un élément pris et validé par un autre travailleur entre
  -- l'instantané et le verrou n'est pas pris deux fois.
  return query
  with candidats as (
    select e.id,
           row_number() over (partition by p.user_id order by e.prochain_essai_le, p.cree_le, sc.rank, e.id) as tour
      from public.preparation_elements e
      join public.preparations_adresses p on p.id = e.preparation_id
      join public.search_companies sc on sc.id = e.search_company_id
     where p.statut = 'en_cours'
       and (_preparation_id is null or p.id = _preparation_id)
       and e.essais < 6
       and ((e.statut in ('en_attente', 'a_reprendre') and e.prochain_essai_le <= now())
            or (e.statut = 'en_cours' and e.bail_jusqua < now()))
  ), choisis as (
    select e.id
      from public.preparation_elements e
      join candidats c on c.id = e.id
     where e.essais < 6
       and ((e.statut in ('en_attente', 'a_reprendre') and e.prochain_essai_le <= now())
            or (e.statut = 'en_cours' and e.bail_jusqua < now()))
     order by c.tour, e.prochain_essai_le, e.id
     limit _max
     for update of e skip locked
  ), pris as (
    update public.preparation_elements e
       set statut = 'en_cours',
           bail_jusqua = now() + interval '3 minutes',
           essais = e.essais + 1,
           maj_le = now()
      from choisis c
     where e.id = c.id
    returning e.id, e.preparation_id, e.search_company_id
  )
  select pr.id, pr.preparation_id, pa.user_id, pr.search_company_id, co.siren
    from pris pr
    join public.preparations_adresses pa on pa.id = pr.preparation_id
    join public.search_companies sc on sc.id = pr.search_company_id
    join public.companies co on co.id = sc.company_id
   order by pr.id;
end;
$$;

-- ── 7. Conclure un élément (rôle serveur) ────────────────────────────────────
-- _statut : prete (avec sa provenance _nature), sans_adresse (conclu : la
-- cascade a tout essayé), portail (l'entreprise recrute par son portail, dont
-- l'URL _portail est écrite sur la fiche de l'entreprise pour que la personne
-- puisse y postuler), a_reprendre (rien de conclu : vérificateur en attente,
-- panne, budget du jour ; avec l'heure du prochain essai) ou erreur. _motif :
-- code court ; un texte qui n'en est pas un est ignoré, jamais stocké.
-- Une reprise pour une attente imposée (attente_imposee) rend l'essai que la
-- réservation avait pris : attendre n'est pas échouer.
create or replace function public.terminer_element_preparation(
  _element_id bigint,
  _statut text,
  _nature text default null,
  _motif text default null,
  _prochain_essai timestamptz default null,
  _portail text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  el public.preparation_elements%rowtype;
  motif_propre text := case when _motif ~ '^[a-z0-9_:]{1,60}$' then _motif end;
  reprise timestamptz;
begin
  if _statut is null or _statut not in ('prete', 'sans_adresse', 'portail', 'a_reprendre', 'erreur') then
    raise exception 'element_status_invalid';
  end if;
  if (_statut = 'prete') <> (_nature is not null)
     or (_nature is not null
         and _nature not in ('publiee', 'publiee_webmail', 'publiee_groupe', 'publiee_verifiee',
                             'verifiee_smtp', 'verifiee_web', 'verifiee_groupe')) then
    raise exception 'nature_invalid';
  end if;

  select * into el from public.preparation_elements e where e.id = _element_id for update;
  -- Compte effacé ou recherche relancée pendant la recherche d'adresse : la
  -- cascade de suppression a déjà retiré l'élément.
  if not found then return; end if;
  -- Résultat tardif d'un travailleur dont le bail a expiré : l'élément a été
  -- repris ou conclu. Rien n'a été payé ; la cascade a déjà mis au cache ce
  -- qu'elle a trouvé, la reprise le relira gratuitement.
  if el.statut <> 'en_cours' then return; end if;

  -- Entre 30 s et deux jours : ni boucle serrée, ni attente sans fin.
  reprise := least(
    greatest(coalesce(_prochain_essai, now() + interval '10 minutes'), now() + interval '30 seconds'),
    now() + interval '2 days'
  );

  if _statut = 'a_reprendre' and public.attente_imposee(motif_propre) then
    if el.attentes + 1 >= 50 then
      update public.preparation_elements
         set statut = 'erreur', motif = 'attentes_max', bail_jusqua = null, maj_le = now()
       where id = el.id;
    else
      update public.preparation_elements
         set statut = 'a_reprendre', prochain_essai_le = reprise, motif = motif_propre,
             essais = greatest(el.essais - 1, 0), attentes = el.attentes + 1,
             bail_jusqua = null, maj_le = now()
       where id = el.id;
    end if;
  elsif _statut = 'a_reprendre' then
    if el.essais >= 6 then
      -- Le sixième vrai essai ne se reprend plus : l'erreur tout de suite,
      -- plutôt qu'une attente qui ne mènerait qu'à elle.
      update public.preparation_elements
         set statut = 'erreur', motif = 'essais_max', bail_jusqua = null, maj_le = now()
       where id = el.id;
    else
      update public.preparation_elements
         set statut = 'a_reprendre', prochain_essai_le = reprise, motif = motif_propre,
             bail_jusqua = null, maj_le = now()
       where id = el.id;
    end if;
  else
    update public.preparation_elements
       set statut = _statut,
           nature = case when _statut = 'prete' then _nature end,
           motif = motif_propre,
           bail_jusqua = null,
           maj_le = now()
     where id = el.id;
    -- Le site carrières, seule façon d'y postuler : montré à part, sans débit.
    -- Une URL http(s) sans espace ni « @ », jamais une adresse.
    if _statut = 'portail' and _portail ~ '^https?://[^\s@]+$' and char_length(_portail) <= 2000 then
      update public.search_companies set portail_url = _portail where id = el.search_company_id;
    end if;
  end if;

  perform public.recompter_preparation(el.preparation_id);
end;
$$;

-- ── 8. Élargir (rôle serveur) ────────────────────────────────────────────────

-- Les préparations à élargir dont c'est le tour, prises comme un bail de
-- 3 minutes : un appel qui échoue laisse passer les autres devant, au lieu
-- de les reprendre en tête de file à chaque minute. skip locked : deux
-- travailleurs n'élargissent pas la même préparation.
create or replace function public.prendre_preparations_a_elargir(_limite integer)
returns table (id uuid, user_id uuid, search_id uuid, page_suivante integer, rayon_km integer, rayon_depart_km integer)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
begin
  if _limite is null or _limite < 1 or _limite > 10 then raise exception 'limite_invalide'; end if;
  return query
  with choisies as (
    select p.id
      from public.preparations_adresses p
     where p.statut = 'en_cours'
       and p.a_elargir
       and p.prochain_elargissement_le <= now()
     order by p.prochain_elargissement_le, p.maj_le
     limit _limite
     for update skip locked
  ), prises as (
    update public.preparations_adresses p
       set prochain_elargissement_le = now() + interval '3 minutes'
      from choisies c
     where p.id = c.id
    returning p.id, p.user_id, p.search_id, p.page_suivante, p.rayon_km, p.rayon_depart_km
  )
  select pr.id, pr.user_id, pr.search_id, pr.page_suivante, pr.rayon_km, pr.rayon_depart_km from prises pr;
end;
$$;

-- _entreprises : [{ siren, nom, code_naf, adresse, code_postal, ville,
-- source_url, raison }], dans l'ordre de pertinence, lues par le travailleur
-- avec la même logique que search-companies (_shared/recherche-entreprises.mjs).
-- La raison est un fait vérifiable (secteur déclaré, taille, ville), jamais
-- une supposition. Les SIREN déjà dans la recherche, ou déjà retenus dans un
-- autre dossier du compte, sont ignorés ; le plafond d'entreprises n'est
-- jamais dépassé.
-- _page_suivante, _rayon_km : où reprendre la prochaine fois. Le rayon ne
-- rétrécit jamais, ne dépasse jamais 50 km, et une recherche France entière
-- (rayon de départ nul) ne s'élargit pas. _zone_epuisee : plus rien de
-- nouveau à 50 km (ou au rayon d'une recherche qui ne s'élargit pas).
-- Rend le nombre d'entreprises ajoutées.
create or replace function public.ajouter_entreprises_preparation(
  _preparation_id uuid,
  _entreprises jsonb,
  _page_suivante integer,
  _rayon_km integer,
  _zone_epuisee boolean default false
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.preparations_adresses%rowtype;
  rayon_actuel integer;
  place integer;
  rang_max integer;
  ajoutees integer := 0;
begin
  if _entreprises is null or jsonb_typeof(_entreprises) <> 'array' or jsonb_array_length(_entreprises) > 200 then
    raise exception 'entreprises_invalides';
  end if;
  if _page_suivante is null or _page_suivante < 1 or _page_suivante > 1000 then
    raise exception 'page_invalide';
  end if;
  if _rayon_km is not null and _rayon_km not in (10, 25, 50) then raise exception 'rayon_invalide'; end if;

  select * into p from public.preparations_adresses where id = _preparation_id for update;
  if not found then raise exception 'preparation_not_found'; end if;
  -- Close entre-temps (objectif atteint) : rien à ajouter, la relance repartira
  -- d'où l'on en est.
  if p.statut <> 'en_cours' then return 0; end if;

  -- Le mode fixé à la création, jamais le profil du moment.
  rayon_actuel := coalesce(p.rayon_km, p.rayon_depart_km);
  if rayon_actuel is null then
    if _rayon_km is not null then raise exception 'rayon_invalide'; end if;
  elsif _rayon_km is null or _rayon_km < rayon_actuel then
    raise exception 'rayon_invalide';
  end if;

  select p.plafond_entreprises - count(*) into place
    from public.preparation_elements e where e.preparation_id = p.id;

  if place > 0 and jsonb_array_length(_entreprises) > 0 then
    select coalesce(max(sc.rank), 0) into rang_max from public.search_companies sc where sc.search_id = p.search_id;

    with entrees as (
      select x.ordre,
             x.e ->> 'siren' as siren,
             btrim(coalesce(x.e ->> 'nom', '')) as nom,
             nullif(btrim(coalesce(x.e ->> 'code_naf', '')), '') as code_naf,
             nullif(btrim(coalesce(x.e ->> 'adresse', '')), '') as adresse,
             nullif(btrim(coalesce(x.e ->> 'code_postal', '')), '') as code_postal,
             nullif(btrim(coalesce(x.e ->> 'ville', '')), '') as ville,
             x.e ->> 'source_url' as source_url,
             btrim(coalesce(x.e ->> 'raison', '')) as raison
        from jsonb_array_elements(_entreprises) with ordinality as x(e, ordre)
       where jsonb_typeof(x.e) = 'object'
    ), propres as (
      select distinct on (en.siren) en.*
        from entrees en
       where en.siren ~ '^[0-9]{9}$'
         and char_length(en.nom) between 1 and 300
         and en.source_url ~ '^https://'
         and char_length(en.raison) between 1 and 400
       order by en.siren, en.ordre
    ), nouvelles as (
      select pr.*
        from propres pr
       where not exists (
         select 1 from public.search_companies sc
           join public.companies c on c.id = sc.company_id
          where sc.search_id = p.search_id and c.siren = pr.siren
       )
         and not exists (
           select 1 from public.companies c
            where c.siren = pr.siren
              and public.entreprise_retenue_ailleurs(p.user_id, c.id, p.search_id)
         )
       order by pr.ordre
       limit place
    ), societes as (
      -- Même upsert par SIREN que search-companies : la fiche se met à jour.
      insert into public.companies(siren, name, activity_code, address_line, postal_code, city, source_url, source_checked_at)
      select n.siren, n.nom, n.code_naf, n.adresse, n.code_postal, n.ville, n.source_url, now()
        from nouvelles n
      on conflict (siren) do update
         set name = excluded.name,
             activity_code = excluded.activity_code,
             address_line = excluded.address_line,
             postal_code = excluded.postal_code,
             city = excluded.city,
             source_url = excluded.source_url,
             source_checked_at = excluded.source_checked_at
      returning id, siren
    ), liens as (
      insert into public.search_companies(search_id, company_id, relevance_reason, rank)
      select p.search_id, s.id, n.raison, rang_max + row_number() over (order by n.ordre)
        from nouvelles n
        join societes s on s.siren = n.siren
      returning id
    )
    insert into public.preparation_elements(preparation_id, search_company_id)
    select p.id, l.id from liens l;
    get diagnostics ajoutees = row_count;
  end if;

  update public.preparations_adresses
     set page_suivante = _page_suivante,
         rayon_km = case when _rayon_km is distinct from rayon_actuel then _rayon_km else rayon_km end,
         elargissements = elargissements + case when _rayon_km > rayon_actuel then 1 else 0 end,
         zone_epuisee = zone_epuisee or coalesce(_zone_epuisee, false),
         -- Lu jusqu'au bout : la suite peut venir à l'appel suivant.
         prochain_elargissement_le = now(),
         maj_le = now()
   where id = p.id;

  -- Rien de nouveau et la zone n'est pas épuisée : a_elargir reste posé, le
  -- travailleur reprendra à _page_suivante. Zone épuisée ou plafond atteint,
  -- sans rien à examiner : la préparation se termine.
  perform public.recompter_preparation(p.id);
  return ajoutees;
end;
$$;

-- Un élargissement qui ne pourra jamais aboutir (profil illisible, refus
-- définitif d'ajouter) : la zone est dite épuisée, la préparation finit ce
-- qu'elle a et se termine, au lieu d'occuper une place de la file à chaque
-- minute.
create or replace function public.clore_zone_preparation(_preparation_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.preparations_adresses
     set zone_epuisee = true, prochain_elargissement_le = now(), maj_le = now()
   where id = _preparation_id and statut = 'en_cours';
  perform public.recompter_preparation(_preparation_id);
end;
$$;

-- ── 9. Le budget propre de la préparation (rôle serveur) ─────────────────────

-- Une session du vérificateur SMTP pour la préparation, réservée avant d'être
-- ouverte. Le vérificateur ouvre une session toutes les 30 s, 300 par 24 h
-- glissantes, pour tout le produit, premier arrivé premier servi : sans
-- borne, les voies d'arrière-plan prendraient les créneaux du clic « Garder »
-- et épuiseraient son quota pour des cartes jamais gardées. Rend :
--   'ok'      — réservée (comptée) ;
--   'cadence' — une session de préparation a déjà été réservée il y a moins
--               de _intervalle_s secondes : un créneau sur deux reste libre
--               pour le clic ; à reprendre dans une minute ;
--   'quota'   — _max_produit sessions sur 24 h pour tout le produit, ou
--               _max_compte pour ce compte : à reprendre bien plus tard.
-- Le verrou consultatif sérialise les réservations : deux voies ne prennent
-- pas la même place.
create or replace function public.reserver_session_smtp_preparation(
  _user uuid,
  _max_produit integer,
  _max_compte integer,
  _intervalle_s integer
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  produit integer;
  compte integer;
  derniere timestamptz;
begin
  if _user is null then raise exception 'authentication_required'; end if;
  if _max_produit is null or _max_produit < 0 or _max_produit > 300
     or _max_compte is null or _max_compte < 0 or _max_compte > 300
     or _intervalle_s is null or _intervalle_s < 0 or _intervalle_s > 3600 then
    raise exception 'limite_invalide';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('preparation:smtp', 0));

  select coalesce(sum(c.sessions_smtp), 0)::integer,
         coalesce(sum(c.sessions_smtp) filter (where c.user_id = _user), 0)::integer,
         max(c.cree_le) filter (where c.sessions_smtp > 0)
    into produit, compte, derniere
    from public.preparation_consommation c
   where c.cree_le > now() - interval '24 hours';

  if produit >= _max_produit or compte >= _max_compte then return 'quota'; end if;
  if derniere is not null and derniere > now() - make_interval(secs => _intervalle_s) then return 'cadence'; end if;

  insert into public.preparation_consommation(user_id, sessions_smtp) values (_user, 1);
  -- Au-delà d'une semaine, la consommation ne compte plus pour rien.
  delete from public.preparation_consommation where cree_le < now() - interval '7 days';
  return 'ok';
end;
$$;

-- Une dépense de recherche web faite par la préparation (journal des coûts de
-- la cascade), au nom du compte qui l'a déclenchée.
create or replace function public.noter_depense_preparation(_user uuid, _cout_usd numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if _user is null then raise exception 'authentication_required'; end if;
  if _cout_usd is null or _cout_usd < 0 or _cout_usd > 10 then raise exception 'cout_invalide'; end if;
  if _cout_usd > 0 then
    insert into public.preparation_consommation(user_id, cout_usd) values (_user, _cout_usd);
  end if;
end;
$$;

-- Dépenses de la préparation depuis minuit UTC (le plafond en dollars de la
-- cascade se compte par jour UTC) : pour tout le produit et pour ce compte.
create or replace function public.depense_preparation_du_jour(_user uuid)
returns table (produit numeric, compte numeric)
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(c.cout_usd), 0),
         coalesce(sum(c.cout_usd) filter (where c.user_id = _user), 0)
    from public.preparation_consommation c
   where c.cree_le >= (date_trunc('day', now() at time zone 'UTC') at time zone 'UTC');
$$;

-- ── 10. « Préparer d'autres entreprises » (la personne) ──────────────────────
-- Relève l'objectif d'un pas (60 avec un pass en cours, 15 sinon, jamais plus
-- que le double des adresses qu'il reste à payer), dans la limite du plafond,
-- et rouvre la préparation. Le plafond suit l'offre du moment : un pass
-- acheté depuis l'ouvre à 400. Les entreprises sorties en erreur après leurs
-- essais ou leurs attentes repartent. Même limite de trois lancements par
-- 24 h que la création. Une recherche sans préparation (refusée à sa création
-- par cette limite) en reçoit une ici.
-- Refus : authentication_required, search_not_found, trop_de_preparations,
-- insufficient_or_expired_credits, preparation_epuisee (plus rien à examiner :
-- zone épuisée à 50 km ou plafond atteint ; motif_fin dit lequel).
create or replace function public.relancer_preparation(_search_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  p public.preparations_adresses%rowtype;
  payante boolean;
  restantes integer;
  pas integer;
  plafond integer;
  n_total integer;
  n_restants integer;
begin
  if uid is null then raise exception 'authentication_required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('preparation:' || uid::text, 0));

  perform 1 from public.searches s
   where s.id = _search_id and s.user_id = uid and s.status = 'ready'
     for update;
  if not found then raise exception 'search_not_found'; end if;

  select * into p from public.preparations_adresses where search_id = _search_id for update;
  if not found then
    return public.demarrer_preparation(uid, _search_id);
  end if;
  if p.user_id <> uid then raise exception 'search_not_found'; end if;
  -- Déjà en cours : rien à relever, rien de compté.
  if p.statut <> 'terminee' then return p.id; end if;

  payante := public.preparation_payante(uid);
  plafond := greatest(p.plafond_entreprises, case when payante then 400 else 100 end);

  select count(*),
         count(*) filter (where e.statut in ('en_attente', 'en_cours', 'a_reprendre')
                            or (e.statut = 'erreur' and e.motif in ('essais_max', 'attentes_max')))
    into n_total, n_restants
    from public.preparation_elements e where e.preparation_id = p.id;
  -- Rien à examiner et rien à aller chercher : refusé sans compter de
  -- lancement, l'écran dit pourquoi.
  if n_restants = 0 and (p.zone_epuisee or n_total >= plafond) then
    raise exception 'preparation_epuisee';
  end if;

  if public.lancements_du_jour(uid) >= 3 then raise exception 'trop_de_preparations'; end if;
  restantes := public.adresses_restantes(uid);
  if restantes < 1 then raise exception 'insufficient_or_expired_credits'; end if;
  pas := least(case when payante then 60 else 15 end, greatest(2 * restantes, 3));

  -- Sorties en erreur pour avoir trop attendu ou échoué : une nouvelle chance,
  -- compteurs remis à zéro.
  update public.preparation_elements
     set statut = 'en_attente', motif = null, essais = 0, attentes = 0,
         prochain_essai_le = now(), maj_le = now()
   where preparation_id = p.id and statut = 'erreur' and motif in ('essais_max', 'attentes_max');

  update public.preparations_adresses
     set statut = 'en_cours',
         termine_le = null,
         motif_fin = null,
         plafond_entreprises = plafond,
         objectif = least(greatest(objectif, pretes) + pas, plafond),
         prochain_elargissement_le = now(),
         maj_le = now()
   where id = p.id;
  insert into public.preparation_lancements(user_id) values (uid);
  perform public.recompter_preparation(p.id);
  return p.id;
end;
$$;

-- ── 11. Droits ───────────────────────────────────────────────────────────────
-- Fermées par défaut (011) ; rouvertes une à une, sans jamais anon.
revoke all on function public.preparation_payante(uuid) from public, anon, authenticated;
revoke all on function public.adresses_restantes(uuid) from public, anon, authenticated;
revoke all on function public.lancements_du_jour(uuid) from public, anon, authenticated;
revoke all on function public.entreprise_retenue_ailleurs(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.attente_imposee(text) from public, anon, authenticated;
revoke all on function public.recompter_preparation(uuid) from public, anon, authenticated;
revoke all on function public.demarrer_preparation(uuid, uuid) from public, anon, authenticated;
revoke all on function public.reserver_elements_preparation(integer, uuid) from public, anon, authenticated;
revoke all on function public.terminer_element_preparation(bigint, text, text, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.prendre_preparations_a_elargir(integer) from public, anon, authenticated;
revoke all on function public.ajouter_entreprises_preparation(uuid, jsonb, integer, integer, boolean) from public, anon, authenticated;
revoke all on function public.clore_zone_preparation(uuid) from public, anon, authenticated;
revoke all on function public.reserver_session_smtp_preparation(uuid, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.noter_depense_preparation(uuid, numeric) from public, anon, authenticated;
revoke all on function public.depense_preparation_du_jour(uuid) from public, anon, authenticated;
revoke all on function public.relancer_preparation(uuid) from public, anon, authenticated;

grant execute on function public.demarrer_preparation(uuid, uuid) to service_role;
grant execute on function public.reserver_elements_preparation(integer, uuid) to service_role;
grant execute on function public.terminer_element_preparation(bigint, text, text, text, timestamptz, text) to service_role;
grant execute on function public.prendre_preparations_a_elargir(integer) to service_role;
grant execute on function public.ajouter_entreprises_preparation(uuid, jsonb, integer, integer, boolean) to service_role;
grant execute on function public.clore_zone_preparation(uuid) to service_role;
grant execute on function public.reserver_session_smtp_preparation(uuid, integer, integer, integer) to service_role;
grant execute on function public.noter_depense_preparation(uuid, numeric) to service_role;
grant execute on function public.depense_preparation_du_jour(uuid) to service_role;
grant execute on function public.relancer_preparation(uuid) to authenticated;

-- ── 12. Le travailleur, chaque minute ────────────────────────────────────────
-- Même secret que le travailleur d'envoi (016) : tiré par la base dans Vault,
-- jamais affiché, comparé par worker_secret_matches (rôle serveur seul). Un
-- appel sans ce secret ne déclenche rien. Un appel réserve au plus six
-- entreprises et s'arrête vers 110 s ; le suivant part une minute plus tard,
-- et skip locked partage le travail quand deux appels se chevauchent. Le délai
-- de pg_net (5 s par défaut) est porté à 120 s : la fonction n'est pas coupée
-- parce que l'appelant aurait cessé d'attendre.
--
-- Seulement là où pg_cron et pg_net existent (Supabase) : PGlite, qui éprouve
-- le reste de cette migration, n'a ni l'un ni l'autre. cron.schedule sous le
-- même nom remplace la tâche : rejouer ce bloc ne la double pas.
do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is null or to_regnamespace('net') is null then
    raise notice 'pg_cron ou pg_net absent : tâche spontao-preparation non planifiée';
    return;
  end if;
  if not exists (select 1 from vault.secrets where name = 'spontaneo_worker_secret') then
    raise exception 'secret_travailleur_absent : appliquer 016 d''abord';
  end if;
  perform cron.schedule(
    'spontao-preparation',
    '* * * * *',
    $cron$
      select net.http_post(
        url := 'https://votreprojetsupabasee.supabase.co/functions/v1/preparation-worker',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-worker-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'spontaneo_worker_secret')
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 120000
      );
    $cron$
  );
end;
$$;
