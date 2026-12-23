-- La taille d'entreprise que la personne préfère, demandée au questionnaire.
-- « toutes » reste le défaut : les profils existants ne changent pas. Le sens
-- de chaque valeur vit dans _shared/ciblage.mjs (PME : jusqu'à 249 salariés
-- dans l'entreprise entière).
--
-- À appliquer AVANT search-companies, preparation-worker et le site : tous
-- trois lisent ou écrivent cette colonne.
alter table public.candidate_profiles
  add column if not exists company_size text not null default 'toutes';

alter table public.candidate_profiles
  drop constraint if exists candidate_profiles_company_size_known;
alter table public.candidate_profiles
  add constraint candidate_profiles_company_size_known check (company_size in ('toutes', 'pme', 'grandes'));
