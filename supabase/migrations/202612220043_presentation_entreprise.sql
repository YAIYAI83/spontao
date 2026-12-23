-- Ce que fait l'entreprise, sur sa carte (_shared/presentation.mjs).
--
-- Sur search_companies et non companies : le site d'une entreprise peut avoir
-- été trouvé pour un compte précis (038). Ce qui en est lu reste à ce compte.
-- Ces colonnes ne contiennent ni adresse ni lien. Lecture par la politique
-- existante de la table ; écriture par les fonctions serveur seulement.
alter table public.search_companies
  add column if not exists activite text check (activite is null or char_length(activite) between 2 and 160),
  add column if not exists nom_usage text check (nom_usage is null or char_length(nom_usage) between 2 and 60),
  add column if not exists presentation text check (presentation is null or char_length(presentation) between 20 and 221);

comment on column public.search_companies.activite is 'Libellé officiel INSEE de l''activité déclarée.';
comment on column public.search_companies.nom_usage is 'Nom que l''entreprise se donne sur son site, recoupé avec son domaine ou son nom officiel.';
comment on column public.search_companies.presentation is 'Phrase de présentation recopiée du site de l''entreprise, sans coordonnées.';
