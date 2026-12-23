-- 038 : cache des adresses réservé au compte qui a payé le moteur (09/10/2026).
--
-- Conditions client de Parallel, §2(b)(i) : « Customer Output generated from
-- one query shall be primarily for the use of one End Customer only, and shall
-- not be copied, cached, stored, or made available to other End Customers ».
-- Le cache commun (013, 031, 036) rendait à tous les comptes un site atteint
-- par une piste de Parallel, et ce qu'on y avait trouvé.
--
-- Désormais, pour un même SIREN, le cache tient au plus :
--   - une ligne commune (reserve_au_compte nul) : ce que nous concluons sans
--     moteur — site trouvé par nos domaines candidats, Wikidata, le registre,
--     ses adresses, sa déduction, son portail — et un échec qui ne garde
--     aucune sortie du moteur (la recherche a répondu sans prouver de site) ;
--   - une ligne par compte (reserve_au_compte = ce compte) : ce qu'un résultat
--     de moteur payé par ce compte a fait trouver — site tiré d'une piste de
--     la recherche web et tout ce qui est conclu sur lui (adresse, portail,
--     échec, mémoire de reprise), toute adresse de la recherche élargie.
--     Les autres comptes ne la lisent pas et refont leur propre recherche, à
--     leurs frais.
-- C'est la cascade (_shared/cascade-adresses.mjs) qui décide de la portée ;
-- baseSupabase (_shared/adresse-entreprise.mjs) lit la ligne commune et celle
-- du compte, jamais celle d'un autre, et écrit avec on_conflict
-- (siren, reserve_au_compte).
--
-- Les lignes réservées partent avec le compte : delete_my_account supprime
-- auth.users, la clé étrangère les efface en cascade.
--
-- Les lignes d'avant 038 tirées du moteur n'ont pas de compte connu : elles
-- sont effacées plutôt que laissées communes. Le compte qui les avait payées
-- garde ses contacts (table contacts, intacte) ; une carte « prête » d'une
-- préparation refera sa recherche au clic « Garder ».
--
-- Indépendante de 035 (preuve par l'adresse postale) : elle ne touche ni à la
-- preuve du site, ni à aucune autre contrainte du cache. Elle lit nature,
-- etape, preuve_site (031) et portail_url (019) ; reprise (036) n'est pas lue.
-- Ce fichier n'appelle ni pg_cron, ni pg_net, ni Vault : PGlite l'éprouve
-- (tests/cache-par-compte.pg.test.mjs).

-- unique nulls not distinct : PostgreSQL 15 au moins.
do $$
begin
  if current_setting('server_version_num')::integer < 150000 then
    raise exception 'postgresql_15_requis_pour_038';
  end if;
end;
$$;

-- ── 1. La portée ────────────────────────────────────────────────────────────
alter table public.adresses_entreprises
  add column if not exists reserve_au_compte uuid references auth.users(id) on delete cascade;

comment on column public.adresses_entreprises.reserve_au_compte is
  'Nul : ligne commune à tous les comptes (conclue sans moteur, ou échec qui ne garde aucune sortie du moteur). Sinon : le compte qui a payé le résultat de moteur dont la ligne dépend (site tiré d''une piste de la recherche web, adresse de la recherche élargie) ; lue par lui seul, effacée avec lui. Conditions de Parallel §2(b)(i).';

-- ── 2. Les lignes d'avant 038 tirées du moteur ──────────────────────────────
-- Toutes communes jusqu'ici. Sont effacées :
--   a) celles conclues à l'étape de la recherche web qui gardent un site, une
--      adresse ou un portail (site tiré d'une piste, recherche élargie, ou
--      échec de la recherche élargie sur un site : on ne sait plus d'où venait
--      le site, on efface) ;
--   b) celles dont le site a été prouvé par une piste de recherche ;
--   c) les adresses de la recherche élargie, quelle que soit leur étape ;
--   d) une déduction sur un site dont on ne sait plus s'il venait du moteur :
--      effacée quand le journal des coûts montre une recherche payée pour ce
--      SIREN avant elle (ou pendant le même passage, 15 minutes au plus).
-- Un échec sans site, sans adresse ni portail reste : il ne garde rien du
-- moteur.
delete from public.adresses_entreprises a
 where a.reserve_au_compte is null
   and (
     (a.etape = 'recherche_web' and (a.email is not null or a.site is not null or a.portail_url is not null))
     or a.preuve_site = 'recherche'
     or a.nature in ('verifiee_web', 'verifiee_groupe')
     or (
       a.etape = 'deduction_smtp'
       and exists (
         select 1
           from public.recherches_adresses j
          where j.siren = a.siren
            and j.etape = 'recherche_web'
            and j.recherches_web > 0
            and j.cree_le <= a.trouvee_le + interval '15 minutes'
       )
     )
   );

-- ── 3. Une ligne commune et une ligne par compte, par SIREN ─────────────────
-- La clé primaire de 013 (siren) refuserait la ligne réservée d'un compte à
-- côté de la ligne commune. Elle cède la place à un identifiant, et l'unicité
-- passe à (siren, reserve_au_compte), le nul compté comme une valeur : une
-- seule ligne commune par SIREN, comme avant.
alter table public.adresses_entreprises drop constraint if exists adresses_entreprises_pkey;

alter table public.adresses_entreprises
  add column if not exists id bigint generated always as identity;

alter table public.adresses_entreprises
  add constraint adresses_entreprises_pkey primary key (id);

alter table public.adresses_entreprises
  drop constraint if exists adresses_entreprises_portee_key,
  add constraint adresses_entreprises_portee_key unique nulls not distinct (siren, reserve_au_compte);

-- Une autre unicité restée sur le seul SIREN refuserait en silence toute
-- ligne réservée : la migration s'arrête plutôt.
do $$
begin
  if exists (
    select 1
      from pg_index i
      join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
     where i.indrelid = 'public.adresses_entreprises'::regclass
       and i.indisunique
       and i.indnkeyatts = 1
       and a.attname = 'siren'
  ) then
    raise exception 'unicite_sur_siren_seul_inattendue_sur_adresses_entreprises';
  end if;
end;
$$;

-- L'effacement d'un compte retrouve ses lignes par cet index.
create index if not exists adresses_entreprises_compte_idx
  on public.adresses_entreprises (reserve_au_compte)
  where reserve_au_compte is not null;

comment on table public.adresses_entreprises is
  'Cache serveur des adresses, par SIREN : une ligne commune (90 jours pour une adresse, 30 pour un échec) et, par compte, une ligne réservée à ce qu''un résultat de moteur payé par lui a fait trouver (038). RLS sans politique : aucun accès navigateur, voulu.';
