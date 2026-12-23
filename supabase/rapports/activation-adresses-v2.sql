-- Activation des adresses v2 : remise à zéro des entreprises « sans adresse ».
--
-- À exécuter À LA MAIN, une seule fois, dans l'éditeur SQL du projet, APRÈS
-- l'étape 5 (« Ordre d'activation »), c'est-à-dire :
--   1. la migration 202610010031_adresses_v2_smtp.sql ;
--   2. le déploiement des fonctions avec ADRESSES_VERSION_SITE=2 (secret des
--      fonctions Supabase) ;
--   3. la mise en service du vérificateur SMTP (SMTP_VERIF_URL,
--      SMTP_VERIF_SECRET, SMTP_VAUT_VERIFICATION=oui) ;
--   4. une sauvegarde restaurable de la base (palier Free : aucune sauvegarde
--      automatique, cf. supabase/rapports/procedure-sauvegarde-restauration.md).
--
-- Pourquoi après le vérificateur : avant lui, la v2 ne peut garder aucune
-- adresse déduite. Ce qu'elle a examiné entre-temps sans conclure n'est pas
-- rangé (la cascade n'écrit pas de cache négatif sans le vérificateur), mais
-- une remise faite trop tôt devrait être refaite.
--
-- Ce que le script touche :
--   a) search_companies.sans_adresse_le, seulement pour une entreprise GARDÉE
--      et SANS AUCUN contact (pas même une adresse douteuse gardée pour
--      mémoire). La v1 n'acceptait que le SIREN écrit sur le site et ne
--      vérifiait rien par SMTP ; une entreprise qu'elle a rangée « sans
--      adresse » ne propose plus son bouton « Trouver le contact », et la v2
--      ne la reverrait jamais sans cette remise ;
--   b) les échecs v2 conclus à l'étape « site » (cache commun, statut
--      introuvable, sans portail) : écrits avant le vérificateur, ils ne
--      disent pas si une boîte de fonction aurait été confirmée. Ils sont
--      retirés du cache : la prochaine recherche relit le site, gratuitement.
--      Le cache négatif de la v1 (version_site 1) n'a pas à être purgé : la
--      v2 l'ignore.
-- Rien n'est décompté : le débit n'a lieu qu'à l'adresse trouvée.
--
-- Ce que le script ne touche pas : contacts, crédits, portails et adresses
-- trouvées. Une adresse publiée que le vérificateur n'a jamais jugée
-- (controle_smtp_le nul : les lignes d'avant 031, celles écrites avant
-- l'étape 5) n'a pas à expirer : la cascade la lui soumet à sa prochaine
-- lecture, avant de la rendre et de la faire payer, et l'écarte s'il la dit
-- inexistante. Le script les compte seulement.
--
-- Aucune adresse n'est lue ni affichée : seulement des nombres.

begin;

-- Garde : sans 031 dans sa forme finale, la v2 écrirait dans des colonnes
-- absentes, ou mettrait « en_suspens » un cache qui le refuse.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'adresses_entreprises' and column_name = 'controle_smtp_le'
  ) or not exists (
    select 1 from pg_constraint
     where conrelid = 'public.adresses_entreprises'::regclass and conname = 'adresses_entreprises_suspens_site'
  ) then
    raise exception 'migration_031_absente : appliquer 202610010031_adresses_v2_smtp.sql d''abord';
  end if;
end;
$$;

-- Avant : ce qui sera remis, et ce qui reste rangé à juste titre.
select
  count(*) filter (where sc.decision = 'kept' and c.id is null) as a_remettre,
  count(*) filter (where sc.decision = 'kept' and c.id is not null) as gardees_avec_contact_inchangees,
  count(*) filter (where sc.decision <> 'kept') as non_gardees_inchangees
from public.search_companies sc
left join public.contacts c on c.search_company_id = sc.id
where sc.sans_adresse_le is not null;

-- Avant : le cache commun.
select
  count(*) filter (where statut = 'introuvable' and version_site = 2 and etape = 'site' and portail_url is null)
    as echecs_v2_site_a_retirer,
  count(*) filter (where statut = 'trouvee' and controle_smtp_le is null
                     and coalesce(nature, 'publiee') in ('publiee', 'publiee_webmail', 'publiee_groupe'))
    as publiees_a_soumettre_au_verificateur
from public.adresses_entreprises;

update public.search_companies sc
   set sans_adresse_le = null
 where sc.sans_adresse_le is not null
   and sc.decision = 'kept'
   and not exists (select 1 from public.contacts c where c.search_company_id = sc.id);

delete from public.adresses_entreprises
 where statut = 'introuvable' and version_site = 2 and etape = 'site' and portail_url is null;

-- Après : les deux doivent valoir 0. Sinon, ROLLBACK au lieu de COMMIT et relire.
select
  (select count(*)
     from public.search_companies sc
    where sc.sans_adresse_le is not null
      and sc.decision = 'kept'
      and not exists (select 1 from public.contacts c where c.search_company_id = sc.id)) as restantes_a_remettre,
  (select count(*)
     from public.adresses_entreprises
    where statut = 'introuvable' and version_site = 2 and etape = 'site' and portail_url is null) as echecs_v2_site_restants;

commit;
