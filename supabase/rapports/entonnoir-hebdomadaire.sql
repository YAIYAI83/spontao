-- À exécuter uniquement dans l'éditeur SQL privé de Supabase.
-- Une ligne par semaine civile de Paris ; aucune donnée nominative ne sort.
-- Visiteurs : indisponibles sans mesure consentie et opérationnelle.
-- Achats : indisponibles tant qu'un webhook Stripe validé ne les écrit pas.
-- Un pack de test ne constitue jamais un achat.
-- Coût IA : estimation journalisée en USD, non une facture fournisseur.
-- Crédits Hunter : non journalisés aujourd'hui ; les tentatives ne prouvent
-- pas le nombre de crédits débités par Hunter.
-- Activation : un dossier n'est terminé qu'après création de sa recherche,
-- pas au seul dépôt du profil/CV. Chaque candidat compte à la date de son
-- premier dossier terminé. Les comptes ensuite effacés ne figurent plus dans
-- cet état courant : ce n'est pas un historique immuable d'acquisition.
-- Adresses : les statuts sont ceux encore visibles aujourd'hui. Une adresse
-- vérifiée est datée par verified_at, une publiée par created_at ; un statut
-- verified sans verified_at est isolé comme anomalie, jamais antidaté.
with semaines as (
  select generate_series(
    date_trunc('week', timezone('Europe/Paris', now())) - interval '11 weeks',
    date_trunc('week', timezone('Europe/Paris', now())),
    interval '1 week'
  ) as debut
), comptes as (
  select date_trunc('week', timezone('Europe/Paris', created_at)) as debut,
         count(*) as total
  from auth.users group by 1
), premiers_dossiers as (
  select s.user_id, min(s.created_at) as termine_le
  from public.searches s
  join public.candidate_profiles p
    on p.id = s.candidate_profile_id and p.user_id = s.user_id
  group by s.user_id
), dossiers as (
  select date_trunc('week', timezone('Europe/Paris', termine_le)) as debut,
         count(*) as total
  from premiers_dossiers group by 1
), adresses_verifiees as (
  select date_trunc('week', timezone('Europe/Paris', c.verified_at)) as debut,
         count(*) as total
  from public.contacts c
  where c.verification_status = 'verified' and c.verified_at is not null
  group by 1
), adresses_publiees as (
  select date_trunc('week', timezone('Europe/Paris', c.created_at)) as debut,
         count(*) as total
  from public.contacts c where c.verification_status = 'published'
  group by 1
), verifiees_sans_date as (
  select date_trunc('week', timezone('Europe/Paris', c.created_at)) as debut,
         count(*) as total
  from public.contacts c
  where c.verification_status = 'verified' and c.verified_at is null
  group by 1
), lots as (
  select date_trunc('week', timezone('Europe/Paris', min(a.sent_at))) as debut,
         count(distinct b.id) as total
  from public.send_batches b
  join public.batch_items i on i.batch_id = b.id
  join public.applications a on a.id = i.application_id
  where a.status = 'sent' and a.sent_at is not null
  group by b.id
), lots_par_semaine as (
  select debut, sum(total) as total from lots group by debut
), couts_ia as (
  select date_trunc('week', timezone('Europe/Paris', cree_le)) as debut,
         sum(cout_usd) filter (where etape = 'ia_payante') as estimation_usd
  from public.recherches_adresses group by 1
)
select s.debut::date as semaine,
       null::integer as visiteurs_non_mesures,
       coalesce(c.total, 0) as comptes_crees,
       coalesce(d.total, 0) as dossiers_termines,
       coalesce(v.total, 0) as adresses_verifiees,
       coalesce(p.total, 0) as adresses_publiees_non_verifiees,
       coalesce(sans_date.total, 0) as adresses_verifiees_sans_date,
       coalesce(l.total, 0) as lots_avec_au_moins_un_envoi,
       coalesce(i.estimation_usd, 0)::numeric(12, 5) as cout_ia_estime_usd,
       null::integer as credits_hunter_non_mesures,
       null::integer as achats_stripe_non_mesures
from semaines s
left join comptes c using (debut)
left join dossiers d using (debut)
left join adresses_verifiees v using (debut)
left join adresses_publiees p using (debut)
left join verifiees_sans_date sans_date using (debut)
left join lots_par_semaine l using (debut)
left join couts_ia i using (debut)
order by s.debut desc;
