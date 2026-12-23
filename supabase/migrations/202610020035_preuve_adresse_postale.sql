-- 035 : le cache des adresses sait noter la preuve par l'adresse postale.
--
-- _shared/preuve-site.mjs prouve désormais un site par l'adresse postale du
-- registre écrite avec le nom de l'entreprise (« adresse_postale »), éteinte
-- tant que le secret ADRESSES_PREUVES ne la nomme pas. C'est la plus risquée
-- des preuves faibles : si un faux positif apparaît, le seul moyen de
-- retrouver, puis de purger, les adresses qu'elle a fait garder est la colonne
-- preuve_site. La contrainte de 031 la refusait : cascade-adresses.mjs l'aurait
-- écrite null, ou l'écriture du cache aurait échoué.
--
-- Ordre de déploiement : appliquer cette migration AVANT d'ajouter
-- adresse_postale à ADRESSES_PREUVES.
-- Elle ne change rien tant que la preuve reste éteinte.
--
-- La liste suit PREUVES_DU_CACHE de cascade-adresses.mjs ;
-- tests/preuve-adresse-postale.pg.test.mjs vérifie qu'elles concordent.

alter table public.adresses_entreprises
  drop constraint if exists adresses_entreprises_preuve_site_check,
  add constraint adresses_entreprises_preuve_site_check check (
    preuve_site is null
    or preuve_site in ('siren', 'siren_parent', 'rdap_afnic', 'wikidata', 'recherche', 'adresse_postale')
  );

comment on column public.adresses_entreprises.preuve_site is
  'Ce qui rattache le site à l''entreprise : siren écrit sur le site, siren d''un parent, titulaire RDAP AFNIC, site déclaré dans Wikidata, adresse postale du registre écrite avec le nom (adresse_postale), ou piste de recherche web prouvée par l''un de ces moyens.';
