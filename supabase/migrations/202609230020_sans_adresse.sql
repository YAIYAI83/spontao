-- Une entreprise dont aucune adresse publiée n'a été trouvée se range à part,
-- repliée, dans l'écran de travail : rien n'a été décompté, rien n'est à
-- relancer avant l'expiration du cache négatif (30 jours). La date est écrite
-- par discover-contact (rôle serveur), jamais par le navigateur.
alter table public.search_companies add column sans_adresse_le timestamptz;
