-- 037 : relancer un lot interrompu en un geste, et dire quand chaque lot part.
--
-- Constat en production, le 2 octobre 2026 : deux lignes « Lot … ·
-- interrompu » sans rien à faire, et aucune heure d'envoi affichée.
--
-- Pourquoi on ne pouvait pas relancer tout de suite. interrupt_send_batch (022)
-- passe les travaux encore en file à « cancelled », leurs candidatures à
-- « cancelled » et le lot à « interrupted », état terminal. Or :
--   — approve_send_batch (engager_lot, 019) n'accepte qu'une candidature au
--     statut « draft » ;
--   — batch_items.application_id et delivery_jobs.application_id sont uniques
--     (001) : tant que la ligne de lot et la tâche annulées existent, la
--     candidature ne peut entrer dans aucun autre lot ;
--   — la seule sortie était resume_applications (007), candidature par
--     candidature, depuis la carte de chaque entreprise, PUIS une nouvelle
--     sélection et une nouvelle validation. Rien au niveau du lot : la liste des
--     lots n'offrait un bouton qu'aux lots « approved » ou « sending ».
-- Le plafond du jour n'y était pour rien : un travail annulé ne compte pas
-- (enforce_daily_send_limit ne compte que queued, sending et sent).
--
-- Pourquoi l'heure manquait. Elle existe : delivery_jobs.scheduled_for (lot
-- manuel : validation + (position − 1) × 2 minutes, puis le travailleur passe
-- chaque minute) et send_batches.part_le (lot automatique : 18 h, Paris). Mais
-- elle vit dans les tâches, et aucune lecture ne la rapportait au lot.
--
-- Ce qui est ajouté :
--   1. relancer_lot(_batch_id) : dans UNE transaction, ramène à l'état de
--      brouillon les candidatures annulées par l'interruption et jamais parties
--      (resume_applications), puis les valide en un nouveau lot
--      (approve_send_batch). Aucune règle d'envoi n'est recopiée : Gmail, adresse
--      payée, taille 1–10, CV, destinataire et plafond restent jugés par les deux
--      fonctions existantes et leurs déclencheurs. Si l'une refuse, rien ne
--      bouge : les candidatures restent annulées dans le lot interrompu ;
--   2. mes_lots_recents() : par lot récent de la personne, l'état, les comptes
--      et les heures, sans aucune adresse ;
--   3. « Annuler ce soir » tient toute la journée : cancel_auto_batch ne
--      supprime plus le lot du soir, il le clôt (interrupted) après avoir
--      libéré ses brouillons. Supprimé, il était recréé à l'heure suivante par
--      prepare_auto_batches, dont la seule garde est « un lot automatique
--      existe-t-il aujourd'hui ? », et les mêmes messages partaient à 18 h ;
--   4. une seule candidature par entreprise et par destinataire : un compte
--      qui a déjà écrit à une entreprise (envoi en file, en cours, parti ou
--      resté incertain), depuis n'importe lequel de ses dossiers, ne peut pas
--      lui écrire une seconde fois. Le refus « deja_ecrit » porte la date du
--      premier envoi ; le lot du matin écarte ces candidatures d'avance.
--
-- Ne dépend que de 001 à 034 ; rien de 035 ni de 036.

-- ── 1. Le lien entre un lot interrompu et sa relance ────────────────────────

-- Rend le double clic inoffensif : un second appel retrouve la relance déjà
-- faite au lieu d'en créer une autre. resume_applications retire du lot
-- interrompu les lignes des candidatures relancées (son compromis, 007) : ce
-- lien est aussi ce qui garde lisible, depuis l'ancien lot, où elles sont
-- parties.
alter table public.send_batches
  add column relance_de uuid references public.send_batches(id) on delete set null;

create index send_batches_relance_de_idx
  on public.send_batches(relance_de) where relance_de is not null;

comment on column public.send_batches.relance_de is
  'Lot interrompu dont ce lot est la relance (relancer_lot). Nul pour un lot validé directement.';

-- ── 2. Ce qu'une relance reprend, une seule définition ──────────────────────

-- Lue par relancer_lot (ce qui part) et par mes_lots_recents (ce que l'écran
-- annonce) : les deux ne peuvent pas diverger.
--
-- Le pire échec ici est d'écrire deux fois à la même entreprise. Une relance en
-- un clic ne reprend donc QUE ce que l'interruption a arrêté avant toute
-- tentative :
--   — travail « cancelled » : seul interrupt_send_batch écrit cet état, et il ne
--     touche jamais un travail « sending » ni « sent » ;
--   — aucune tentative (attempt_count = 0) : un travail remis en file après une
--     réponse 429 ou 5xx de Gmail a déjà été transmis une fois ; c'est rare,
--     mais l'envoi n'est pas prouvé absent. Il reste reprenable à la main,
--     carte par carte (resume_applications), où l'écran peut prévenir ;
--   — jamais d'envoi douteux : ni sent_at, ni identifiant Gmail, ni
--     uncertain_send_at (la personne a déclaré un envoi introuvable, 008 : il
--     a pu partir), ni rapprochement ;
--   — entreprise toujours gardée : une entreprise écartée après l'interruption
--     est un choix de la personne ; la relancer serait lui écrire contre son
--     avis, et la refuser bloquerait tout le lot pour elle seule ;
--   — crédit rendu (credit_refunded_at), la condition même de
--     resume_applications : sans elle, la reprise refuserait le lot entier.
-- L'adresse, Gmail, le CV et le plafond ne sont PAS filtrés ici : engager_lot
-- et ses déclencheurs en restent seuls juges.
create or replace function public.candidatures_relancables(_batch_id uuid, _user uuid)
returns table (application_id uuid, rang integer)
language sql
stable
security definer
set search_path = public
as $$
  select item.application_id, item.position
    from public.send_batches b
    join public.batch_items item on item.batch_id = b.id
    join public.applications a on a.id = item.application_id
    join public.delivery_jobs job on job.application_id = a.id
    join public.search_companies sc on sc.id = a.search_company_id
   where b.id = _batch_id
     and b.user_id = _user
     and b.status = 'interrupted'
     and a.user_id = _user
     and a.status = 'cancelled'
     and job.status = 'cancelled'
     and job.credit_refunded_at is not null
     and job.attempt_count = 0
     and job.reconciliation is null
     and a.sent_at is null
     and a.gmail_message_id is null
     and a.uncertain_send_at is null
     and sc.decision = 'kept'
   order by item.position;
$$;

-- ── 3. Relancer ─────────────────────────────────────────────────────────────

-- Renvoie l'identifiant du nouveau lot, validé et en file : le premier message
-- part au passage suivant du travailleur, les autres de deux en deux minutes,
-- dans l'ordre de l'ancien lot. Le nouveau lot est « manuel » même si l'ancien
-- était automatique : le clic est une validation explicite.
--
-- Plafond du jour : vérifié AVANT de toucher à quoi que ce soit, sous le verrou
-- même du déclencheur enforce_daily_send_limit (001, 033), pour que la réponse
-- soit exacte et non une erreur au milieu du lot. Pas de lot partiel décidé à
-- la place de la personne : s'il ne reste de la place que pour une partie, le
-- refus dit combien, et elle choisit — relancer tout le lot au prochain
-- créneau, ou reprendre une à une celles qui tiennent aujourd'hui. Le détail
-- (DETAIL de l'erreur, JSON) donne place, a_relancer, plafond, engages et
-- prochain_creneau (minuit, heure de Paris, quand le compteur du jour repart à
-- zéro).
--
-- Double clic : le verrou du lot fait passer les deux appels l'un après
-- l'autre ; le second ne trouve plus rien à relancer et rend la relance déjà
-- faite, sans créer de second lot.
create or replace function public.relancer_lot(_batch_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  lot public.send_batches%rowtype;
  retenues uuid[];
  nombre integer;
  jour date := timezone('Europe/Paris', now())::date;
  plafond integer;
  engages integer;
  place integer;
  deja uuid;
  nouveau uuid;
begin
  if uid is null then raise exception 'authentication_required'; end if;

  -- Le lot d'une autre personne ne se distingue pas d'un lot inexistant.
  -- Ordre des verrous : le lot, puis ses candidatures (dans resume_applications
  -- et engager_lot). Le travailleur verrouille une tâche « sending » puis le lot
  -- (fail_delivery_job, resolve_uncertain_send) ; une relance ne touche jamais
  -- une tâche « sending » : pas d'interblocage.
  select * into lot
    from public.send_batches
   where id = _batch_id and user_id = uid
   for update;
  if lot.id is null then raise exception 'lot_introuvable'; end if;
  if lot.status <> 'interrupted' then raise exception 'lot_non_interrompu'; end if;

  select array_agg(r.application_id order by r.rang), count(*)
    into retenues, nombre
    from public.candidatures_relancables(lot.id, uid) r;

  if nombre = 0 then
    select b.id into deja
      from public.send_batches b
     where b.relance_de = lot.id and b.user_id = uid
     order by b.created_at desc
     limit 1;
    if deja is not null then return deja; end if;
    raise exception 'lot_rien_a_relancer';
  end if;

  -- Même clé que le déclencheur : une validation concurrente du même compte
  -- attend, et le décompte ci-dessous est celui que le déclencheur fera.
  perform pg_advisory_xact_lock(hashtextextended(uid::text || jour::text, 0));
  plafond := public.plafond_envois_du_jour(uid);
  select count(*) into engages
    from public.delivery_jobs j
   where j.user_id = uid and j.send_day = jour
     and j.status in ('queued', 'sending', 'sent');
  place := greatest(plafond - engages, 0);

  if place < nombre then
    raise exception using
      message = case when place = 0 then 'plafond_du_jour_atteint' else 'plafond_du_jour_insuffisant' end,
      detail = jsonb_build_object(
        'place', place,
        'a_relancer', nombre,
        'plafond', plafond,
        'engages', engages,
        -- Sans aucun droit en cours, aucun créneau n'est annonçable.
        'prochain_creneau', case when plafond > 0
                                 then timezone('Europe/Paris', (jour + 1)::timestamp) end
      )::text;
  end if;

  -- Les deux portes existantes, dans la même transaction : une erreur de
  -- l'une défait l'autre.
  perform public.resume_applications(retenues);
  nouveau := public.approve_send_batch(retenues);

  update public.send_batches set relance_de = lot.id where id = nouveau;
  return nouveau;
end;
$$;

comment on function public.relancer_lot(uuid) is
  'Relance un lot interrompu : ses candidatures annulées et jamais parties (candidatures_relancables) repassent par resume_applications puis approve_send_batch, en une transaction. Refuse plafond_du_jour_atteint ou plafond_du_jour_insuffisant (DETAIL JSON : place, a_relancer, plafond, engages, prochain_creneau) plutôt que de programmer en silence. Un second appel rend la relance déjà faite.';

-- ── 4. Où en sont mes lots, et quand partent-ils ────────────────────────────

-- Une ligne par lot récent du compte connecté, du plus récent au plus ancien.
-- Aucune adresse : ni destinataire, ni contact, ni compte Gmail.
--   depart_prevu   : lot automatique seulement, l'heure annoncée (18 h, Paris) ;
--   prochain_envoi : la plus proche des heures prévues encore en file. C'est un
--                    « pas avant » : le travailleur passe chaque minute et
--                    n'envoie qu'un message par passage ;
--   dernier_prevu  : la plus lointaine de ces heures, fin estimée du lot ;
--   dernier_envoi  : le dernier message réellement parti ;
--   en_attente     : en file, plus, pour un lot automatique encore « draft »,
--                    ses candidatures qui attendent 18 h (aucune tâche avant) ;
--   a_relancer     : ce que relancer_lot reprendrait maintenant ;
--   relance_de / relance_par : le lien entre un lot interrompu et sa relance.
create or replace function public.mes_lots_recents(_limite integer default 10)
returns table (
  id uuid,
  statut text,
  origine text,
  cree_le timestamptz,
  approuve_le timestamptz,
  interrompu_le timestamptz,
  depart_prevu timestamptz,
  prochain_envoi timestamptz,
  dernier_prevu timestamptz,
  dernier_envoi timestamptz,
  total integer,
  envoyes integer,
  en_attente integer,
  en_cours integer,
  echecs integer,
  annules integer,
  a_relancer integer,
  relance_de uuid,
  relance_par uuid
)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'authentication_required' using errcode = '28000'; end if;

  return query
  select b.id,
         b.status::text,
         b.origine,
         b.created_at,
         b.approved_at,
         b.interrupted_at,
         case when b.origine = 'auto' then b.part_le end,
         t.prochain,
         t.dernier_prevu,
         t.dernier_envoi,
         t.total,
         t.envoyes,
         t.en_attente,
         t.en_cours,
         t.echecs,
         t.annules,
         (select count(*)::integer from public.candidatures_relancables(b.id, uid)),
         b.relance_de,
         (select r.id from public.send_batches r
           where r.relance_de = b.id and r.user_id = uid
           order by r.created_at desc limit 1)
    from public.send_batches b
    cross join lateral (
      select count(item.application_id)::integer as total,
             (count(*) filter (where j.status = 'sent'))::integer as envoyes,
             (count(*) filter (where j.status = 'queued'
                                  or (j.id is null and b.status = 'draft')))::integer as en_attente,
             (count(*) filter (where j.status = 'sending'))::integer as en_cours,
             (count(*) filter (where j.status = 'failed'))::integer as echecs,
             (count(*) filter (where j.status = 'cancelled'))::integer as annules,
             min(j.scheduled_for) filter (where j.status = 'queued') as prochain,
             max(j.scheduled_for) filter (where j.status = 'queued') as dernier_prevu,
             max(a.sent_at) filter (where a.status = 'sent') as dernier_envoi
        from public.batch_items item
        join public.applications a on a.id = item.application_id
        left join public.delivery_jobs j on j.application_id = item.application_id
       where item.batch_id = b.id
    ) t
   where b.user_id = uid
   order by b.created_at desc, b.id
   limit greatest(1, least(coalesce(_limite, 10), 50));
end;
$$;

comment on function public.mes_lots_recents(integer) is
  'Lots récents du compte connecté : état, origine, comptes par état d''envoi, heures prévues et réelles, départ annoncé d''un lot automatique, ce que relancer_lot reprendrait et le lien de relance. Aucune adresse.';

-- ── 5. « Annuler ce soir » : le lot reste, clos, pour la journée ────────────

-- Le lot du soir n'est plus supprimé : il passe à « interrupted » (terminal),
-- daté, sans ses lignes. Ses brouillons sont libérés (batch_items unique par
-- candidature) : la personne peut encore les valider à la main aujourd'hui.
-- La ligne gardée, elle, occupe la place du jour : prepare_auto_batches
-- (« un lot automatique aujourd'hui ? ») et l'index
-- send_batches_un_lot_auto_par_jour empêchent toute recréation avant demain,
-- et release_auto_batches ne prend que les lots « draft ».
create or replace function public.cancel_auto_batch(_batch_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
  annule uuid;
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;
  update public.send_batches
     set status = 'interrupted', interrupted_at = now()
   where id = _batch_id and user_id = requesting_user
     and origine = 'auto' and status = 'draft'
  returning id into annule;
  if annule is null then raise exception 'auto_batch_not_cancellable'; end if;
  delete from public.batch_items where batch_id = annule;
end;
$$;

comment on function public.cancel_auto_batch(uuid) is
  'Annule le lot automatique du soir encore « draft » : il passe à « interrupted », ses brouillons sont libérés, et aucun autre lot automatique ne naît ce jour-là.';

-- ── 6. Une seule candidature par entreprise et par destinataire ─────────────

-- Le compte a-t-il déjà écrit (envoi en file, en cours, parti, ou resté
-- incertain : il a pu partir) à l'entreprise de cette candidature, ou à son
-- destinataire, depuis une AUTRE candidature ? La même candidature reprise
-- (resume_applications, relancer_lot) n'est pas un second envoi. Rend la date
-- du premier envoi, ou null.
--
-- Une relance J+7 approuvée d'avance, quand elle existera, sera un second
-- message voulu vers la même entreprise : elle devra être reconnue ici
-- explicitement, jamais par un contournement de cette règle.
create or replace function public.premier_envoi_a_l_entreprise(_user uuid, _application_id uuid, _destinataire text)
returns timestamptz
language sql
stable
set search_path = public
as $$
  select min(coalesce(autre.sent_at, autre.uncertain_send_at, j.created_at, autre.approved_at, autre.updated_at))
    from public.applications ici
    join public.search_companies sc_ici on sc_ici.id = ici.search_company_id
    join public.applications autre on autre.user_id = ici.user_id and autre.id <> ici.id
    join public.search_companies sc_autre on sc_autre.id = autre.search_company_id
    left join public.delivery_jobs j on j.application_id = autre.id
   where ici.id = _application_id
     and ici.user_id = _user
     and (j.status in ('queued', 'sending', 'sent')
          or autre.status in ('queued', 'sent')
          or autre.sent_at is not null
          or autre.uncertain_send_at is not null)
     and (sc_autre.company_id = sc_ici.company_id
          or (_destinataire is not null and lower(j.recipient_email) = lower(_destinataire)));
$$;

-- Avant chaque nouvelle tâche d'envoi, après la capture du destinataire
-- (delivery_jobs_snapshot_recipient : les déclencheurs « before » passent par
-- ordre de nom). Toute porte passe ici : approve_send_batch, relancer_lot et
-- le départ du lot du soir (engager_lot). Le verrou du compte pris par le
-- plafond du jour (delivery_jobs_daily_limit, avant celui-ci) fait passer deux
-- validations simultanées l'une après l'autre : la seconde voit la première.
create or replace function public.refuser_second_envoi()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  premier timestamptz;
begin
  premier := public.premier_envoi_a_l_entreprise(new.user_id, new.application_id, new.recipient_email);
  if premier is not null then
    raise exception using
      message = 'deja_ecrit',
      detail = jsonb_build_object('le', premier)::text;
  end if;
  return new;
end;
$$;

create trigger delivery_jobs_un_envoi_par_entreprise
before insert on public.delivery_jobs
for each row execute function public.refuser_second_envoi();

-- Mode automatique, le matin : corps de 033, plus deux gardes. Le lot du jour
-- annulé (cancel_auto_batch) compte comme le lot du jour : rien n'est recréé.
-- Une candidature vers une entreprise déjà écrite n'entre pas dans le lot : le
-- déclencheur ci-dessus la refuserait au départ, et ferait échouer tout le
-- lot du soir pour elle seule.
create or replace function public.prepare_auto_batches()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  reglage record;
  blocage text;
  paris timestamp := timezone('Europe/Paris', now());
  depart timestamptz := timezone('Europe/Paris', (paris::date + time '18:00'));
  deja_du_jour integer;
  place integer;
  nouveau uuid;
  crees integer := 0;
begin
  if paris::time < time '07:00' or paris::time >= time '18:00' then return 0; end if;

  for reglage in select * from public.auto_send_settings where actif loop
    if reglage.vu_le is null or reglage.vu_le < now() - interval '7 days' then
      perform public.arreter_auto_send(reglage.user_id, 'inactif_7_jours');
      continue;
    end if;
    blocage := public.auto_send_blocage(reglage.user_id);
    if blocage is not null then
      perform public.arreter_auto_send(reglage.user_id, blocage);
      continue;
    end if;
    -- Un lot automatique aujourd'hui, quel que soit son état : prêt, parti,
    -- ou annulé par la personne.
    if exists (
      select 1 from public.send_batches b
       where b.user_id = reglage.user_id and b.origine = 'auto'
         and timezone('Europe/Paris', b.part_le)::date = paris::date
    ) then continue; end if;

    select count(*) into deja_du_jour
      from public.delivery_jobs j
     where j.user_id = reglage.user_id and j.send_day = paris::date
       and j.status in ('queued', 'sending', 'sent');
    -- L'envoi ne consomme plus de crédit : seul le plafond du jour borne le lot.
    place := least(public.plafond_envois_du_jour(reglage.user_id) - deja_du_jour, 10);
    if place < 1 then continue; end if;

    if not exists (
      select 1 from public.applications a
        join public.search_companies sc on sc.id = a.search_company_id
        join public.contacts c on c.id = a.contact_id
       where a.user_id = reglage.user_id and a.status = 'draft'
         and sc.decision = 'kept' and c.search_company_id = sc.id
         and c.verification_status in ('verified', 'published')
         and c.debite_le is not null
         and not exists (select 1 from public.batch_items bi where bi.application_id = a.id)
         and public.premier_envoi_a_l_entreprise(a.user_id, a.id, c.email) is null
    ) then continue; end if;

    insert into public.send_batches(user_id, status, origine, part_le)
    values (reglage.user_id, 'draft', 'auto', depart)
    returning id into nouveau;

    insert into public.batch_items(batch_id, application_id, position)
    select nouveau, choisie.id, row_number() over (order by choisie.created_at)::integer
      from (
        select a.id, a.created_at
          from public.applications a
          join public.search_companies sc on sc.id = a.search_company_id
          join public.contacts c on c.id = a.contact_id
         where a.user_id = reglage.user_id and a.status = 'draft'
           and sc.decision = 'kept' and c.search_company_id = sc.id
           and c.verification_status in ('verified', 'published')
           and c.debite_le is not null
           and not exists (select 1 from public.batch_items bi where bi.application_id = a.id)
           and public.premier_envoi_a_l_entreprise(a.user_id, a.id, c.email) is null
         order by a.created_at
         limit place
      ) choisie;
    crees := crees + 1;
  end loop;
  return crees;
end;
$$;

-- Mode automatique, le soir : corps de 033, plus la même garde. Une
-- entreprise écrite à la main entre le matin et 18 h sort du lot, au lieu de
-- faire refuser par le déclencheur, et donc partir à zéro, tout le lot.
create or replace function public.release_auto_batches()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  lot record;
  reglage public.auto_send_settings%rowtype;
  blocage text;
  retenues uuid[];
  deja_du_jour integer;
  partis integer := 0;
begin
  for lot in
    select b.* from public.send_batches b
     where b.origine = 'auto' and b.status = 'draft' and b.part_le <= now()
     order by b.part_le
  loop
    select * into reglage from public.auto_send_settings where user_id = lot.user_id;
    blocage := public.auto_send_blocage(lot.user_id);
    if reglage.user_id is null or not reglage.actif
       or reglage.vu_le is null or reglage.vu_le < now() - interval '7 days'
       or blocage is not null then
      if reglage.actif then
        perform public.arreter_auto_send(lot.user_id, coalesce(blocage, 'inactif_7_jours'));
      end if;
      delete from public.send_batches where id = lot.id;
      continue;
    end if;

    select count(*) into deja_du_jour
      from public.delivery_jobs j
     where j.user_id = lot.user_id
       and j.send_day = timezone('Europe/Paris', now())::date
       and j.status in ('queued', 'sending', 'sent');

    -- Ne garde que ce qui reste envoyable ce soir, dans l'ordre du matin, et
    -- seulement ce que le plafond du jour laisse passer.
    select array_agg(x.application_id order by x.position) into retenues
      from (
        select bi.application_id, bi.position
          from public.batch_items bi
          join public.applications a on a.id = bi.application_id
          join public.search_companies sc on sc.id = a.search_company_id
          join public.contacts c on c.id = a.contact_id
         where bi.batch_id = lot.id
           and a.status = 'draft' and sc.decision = 'kept'
           and c.verification_status in ('verified', 'published')
           and public.premier_envoi_a_l_entreprise(lot.user_id, a.id, c.email) is null
         order by bi.position
         limit greatest(public.plafond_envois_du_jour(lot.user_id) - deja_du_jour, 0)
      ) x;

    -- Le lot du matin libère ses lignes : engager_lot crée le lot validé.
    delete from public.send_batches where id = lot.id;
    if retenues is null then continue; end if;

    begin
      perform public.engager_lot(lot.user_id, retenues, 'auto');
      partis := partis + 1;
    exception when others then
      -- Rien n'est parti pour ce lot : la transaction interne est défaite, les
      -- brouillons restent des brouillons. Les autres personnes ne sont pas
      -- bloquées par l'échec d'une seule.
      raise warning 'release_auto_batches % : %', lot.user_id, sqlerrm;
    end;
  end loop;
  return partis;
end;
$$;

-- ── 7. Droits ───────────────────────────────────────────────────────────────
-- Les fonctions naissent fermées (011) ; on le redit ici, la garde le lit.
revoke all on function public.candidatures_relancables(uuid, uuid) from public, anon, authenticated;
revoke all on function public.relancer_lot(uuid) from public, anon, authenticated;
revoke all on function public.mes_lots_recents(integer) from public, anon, authenticated;
revoke all on function public.cancel_auto_batch(uuid) from public, anon, authenticated;
revoke all on function public.premier_envoi_a_l_entreprise(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.refuser_second_envoi() from public, anon, authenticated;
revoke all on function public.prepare_auto_batches() from public, anon, authenticated;
revoke all on function public.release_auto_batches() from public, anon, authenticated;
grant execute on function public.relancer_lot(uuid) to authenticated;
grant execute on function public.mes_lots_recents(integer) to authenticated;
grant execute on function public.cancel_auto_batch(uuid) to authenticated;
grant execute on function public.prepare_auto_batches() to service_role;
grant execute on function public.release_auto_batches() to service_role;
