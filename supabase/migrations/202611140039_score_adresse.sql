-- 039 : la préparation peut examiner d'abord les entreprises les mieux notées.
--
-- Décision produit du 9 octobre 2026 (sources gratuites) : examiner les
-- entreprises dans l'ordre du score d'adresse (_shared/score-adresse.mjs),
-- calculé du seul registre : taille, marque, nom court, « FRANCE » dans la
-- raison sociale, transport ou restauration. Le score classe ; il n'écarte
-- rien, ne promet aucun taux et ne touche à aucune règle d'adresse.
--
-- Deux changements :
--   — search_companies.score_adresse : le score de l'entreprise, écrit par
--     search-companies (les 100 premières) et par ajouter_entreprises_preparation
--     (les entreprises de l'élargissement), depuis les données de l'API
--     Recherche d'entreprises déjà lues. Nul pour une entreprise écrite avant
--     039 ou sans score lisible : elle passe après les entreprises notées ;
--   — reserver_elements_preparation(_max, _preparation_id, _ordre_score) :
--     _ordre_score vrai, une préparation prend ses entreprises en attente du
--     plus haut score au plus bas, puis dans l'ordre de pertinence (rank). Faux
--     par défaut : l'ordre d'aujourd'hui, à l'identique. Le travailleur ne le
--     passe que si PREPARATION_ORDRE_SCORE=oui (preparation.mjs).
-- Tout le reste de la réservation est inchangé : bail de 3 minutes, six vrais
-- essais, comptes servis à tour de rôle, skip locked sur l'état relu au verrou.
--
-- Autonome : ne dépend que de 001 à 034 et de 036 (rien de 035, 037 ni 038).
-- Ordre de mise en service : appliquer 039, PUIS déployer search-companies et
-- preparation-worker (qui écrivent score_adresse). La fonction de réservation
-- garde ses deux premiers paramètres : un travailleur d'avant 039 l'appelle
-- encore sans _ordre_score.
-- Ce fichier n'appelle ni pg_cron, ni pg_net, ni Vault : PGlite l'éprouve
-- (tests/score-adresse.pg.test.mjs).

-- ── 1. Le score, sur le lien entre la recherche et l'entreprise ─────────────
-- Sur search_companies et non companies : c'est la file d'UNE recherche qu'il
-- ordonne, et la fiche partagée par toutes les recherches n'en dépend pas.
-- Bornes larges : la règle donne aujourd'hui de −5 à 8 ; une règle revue ne
-- doit pas faire échouer l'écriture des entreprises.
alter table public.search_companies
  add column if not exists score_adresse smallint;

alter table public.search_companies
  drop constraint if exists search_companies_score_adresse_check,
  add constraint search_companies_score_adresse_check check (score_adresse is null or score_adresse between -20 and 20);

comment on column public.search_companies.score_adresse is
  'Score d''ordre d''examen (_shared/score-adresse.mjs), du seul registre. Classe la préparation quand PREPARATION_ORDRE_SCORE=oui ; n''écarte rien. Nul : entreprise d''avant 039, examinée après les notées.';

-- ── 2. Réserver : l'ordre du score, sur demande ──────────────────────────────
-- Un troisième paramètre change la signature : l'ancienne est retirée, sinon
-- un appel à deux arguments serait ambigu.
drop function if exists public.reserver_elements_preparation(integer, uuid);

create or replace function public.reserver_elements_preparation(
  _max integer,
  _preparation_id uuid default null,
  _ordre_score boolean default false
)
returns table (element_id bigint, preparation_id uuid, user_id uuid, search_company_id uuid, siren text)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  touchees uuid[];
  prep uuid;
  par_score boolean := coalesce(_ordre_score, false);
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

  -- 2. Réservation. Les comptes à tour de rôle ; dans un compte, l'heure du
  -- prochain essai, l'ordre des préparations, puis — sur demande — le score
  -- du plus haut au plus bas (les entreprises sans score après), enfin l'ordre
  -- de pertinence. Sans _ordre_score, la clé du score est nulle partout et
  -- l'ordre est celui de 036. L'état est relu au verrou (condition répétée
  -- dans « choisis ») : un élément pris et validé par un autre travailleur
  -- entre l'instantané et le verrou n'est pas pris deux fois.
  return query
  with candidats as (
    select e.id,
           row_number() over (
             partition by p.user_id
             order by e.prochain_essai_le, p.cree_le,
                      (case when par_score then sc.score_adresse end) desc nulls last,
                      sc.rank, e.id
           ) as tour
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

-- ── 3. Élargir : les entreprises ajoutées portent leur score ────────────────
-- Identique à 036, avec une clé de plus par entrée : score_adresse, entier
-- calculé par le travailleur (recherche-entreprises.mjs, entreeAjout). Absent,
-- illisible ou hors bornes : nul, jamais un refus — l'élargissement ne bute pas
-- sur un ordre d'examen.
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
             btrim(coalesce(x.e ->> 'raison', '')) as raison,
             -- Un entier JSON de −20 à 20, rien d'autre.
             case
               when jsonb_typeof(x.e -> 'score_adresse') = 'number'
                and (x.e ->> 'score_adresse') ~ '^-?[0-9]{1,2}$'
                and (x.e ->> 'score_adresse')::integer between -20 and 20
               then (x.e ->> 'score_adresse')::smallint
             end as score_adresse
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
      insert into public.search_companies(search_id, company_id, relevance_reason, rank, score_adresse)
      select p.search_id, s.id, n.raison, rang_max + row_number() over (order by n.ordre), n.score_adresse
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

-- ── 4. Droits ────────────────────────────────────────────────────────────────
-- Fermées par défaut (011) ; rouvertes au seul rôle serveur, comme en 036.
revoke all on function public.reserver_elements_preparation(integer, uuid, boolean) from public, anon, authenticated;
revoke all on function public.ajouter_entreprises_preparation(uuid, jsonb, integer, integer, boolean) from public, anon, authenticated;
grant execute on function public.reserver_elements_preparation(integer, uuid, boolean) to service_role;
grant execute on function public.ajouter_entreprises_preparation(uuid, jsonb, integer, integer, boolean) to service_role;
