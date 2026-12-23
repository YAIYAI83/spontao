-- Le questionnaire d'entrée : niveau d'études, domaines, métiers et secteurs.
--
-- Avant, le profil tenait en deux champs libres, « métier » et « secteur »,
-- concaténés en texte et envoyés tels quels à l'API — qui les cherchait dans
-- les noms d'entreprises. Le questionnaire les remplace par des choix bornés :
--   — job_families : les domaines cochés, pour proposer les bons métiers ;
--   — target_roles : jusqu'à trois métiers, le premier reste target_role, que la
--     lettre emploie ;
--   — sectors : les secteurs d'entreprise visés, traduits en codes NAF côté
--     serveur (supabase/functions/_shared/secteurs.mjs). Vide : aucun secteur
--     imposé, la recherche porte sur toutes les entreprises employeuses de la
--     zone ;
--   — education_level : le niveau d'études, un fait déclaré par la personne.
--
-- Ce ne sont que des identifiants courts : leur sens vit dans le code, et le
-- serveur ignore tout identifiant qu'il ne connaît pas. La base se contente de
-- borner la forme et le nombre, pour qu'aucune saisie ne puisse gonfler une
-- requête ou y glisser autre chose qu'un identifiant.

alter table public.candidate_profiles
  add column if not exists education_level text,
  add column if not exists job_families text[] not null default '{}',
  add column if not exists target_roles text[] not null default '{}',
  add column if not exists sectors text[] not null default '{}';

alter table public.candidate_profiles
  drop constraint if exists candidate_profiles_education_level_known,
  drop constraint if exists candidate_profiles_job_families_shape,
  drop constraint if exists candidate_profiles_target_roles_shape,
  drop constraint if exists candidate_profiles_sectors_shape;

alter table public.candidate_profiles
  add constraint candidate_profiles_education_level_known check (
    education_level is null
    or education_level in ('3e_cap', 'bac', 'bac1', 'bac2', 'bac3', 'bac4', 'bac5')
  ),
  -- Trois domaines au plus, identifiants en minuscules.
  add constraint candidate_profiles_job_families_shape check (
    cardinality(job_families) = 0
    or (
      cardinality(job_families) <= 3
      and array_to_string(job_families, ',') ~ '^[a-z_]{2,40}(,[a-z_]{2,40}){0,2}$'
    )
  ),
  -- Trois métiers au plus, de 2 à 120 caractères chacun. Le séparateur
  -- U+001F ne peut pas figurer dans une saisie ordinaire.
  add constraint candidate_profiles_target_roles_shape check (
    cardinality(target_roles) = 0
    or (
      cardinality(target_roles) <= 3
      and array_to_string(target_roles, E'\x1f') ~ E'^[^\\x1f]{2,120}(\\x1f[^\\x1f]{2,120}){0,2}$'
    )
  ),
  -- Douze secteurs au plus. Le questionnaire en laisse choisir quatre ; seul
  -- « peu importe » sur trois domaines propres à un secteur en produit
  -- davantage, et ce sont alors de petits sous-secteurs. Au-delà, la liste des
  -- codes NAF rendrait l'adresse de la requête démesurée.
  add constraint candidate_profiles_sectors_shape check (
    cardinality(sectors) = 0
    or (
      cardinality(sectors) <= 12
      and array_to_string(sectors, ',') ~ '^[a-z_]{2,40}(,[a-z_]{2,40}){0,11}$'
    )
  );

comment on column public.candidate_profiles.sectors is
  'Identifiants de secteurs choisis au questionnaire, traduits en codes NAF par le serveur. Vide : aucun secteur imposé.';
comment on column public.candidate_profiles.job_families is
  'Domaines choisis au questionnaire. Non vide : le profil vient du questionnaire, et la recherche se fait par filtres plutôt que par texte.';
