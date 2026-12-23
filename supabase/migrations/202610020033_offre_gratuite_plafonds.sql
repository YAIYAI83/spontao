-- 033 : l'offre gratuite, et le plafond d'envois du jour selon la formule.
--
-- Offre décidé le 23 septembre 2026 :
--   — Gratuit : 10 adresses trouvées AU TOTAL, jamais renouvelées, et 10 envois
--     par jour ;
--   — Mensuel 25, Pass Saison 35, Pass Année 50 envois par jour, relances
--     comprises le jour où elles partiront (elles passeront par delivery_jobs,
--     que le plafond compte déjà).
--
-- Avant cette migration, aucun droit n'était donné à l'inscription, et le
-- plafond valait 10 pour tous : écrit en dur dans le déclencheur de 001, puis
-- recopié dans les deux tâches du mode automatique (017, 019). Il se lit
-- désormais en un seul endroit, plafond_envois_du_jour, que ces trois portes
-- appellent. Aucune autre porte n'insère de tâche d'envoi : engager_lot (019)
-- est la seule, et claim_delivery_job ne fait que prendre des tâches déjà
-- admises par le déclencheur.

-- ── 1. L'offre gratuite ─────────────────────────────────────────────────────

-- Une par compte, pour toujours : l'index ne regarde ni l'expiration ni le
-- solde, donc une offre épuisée n'en ouvre jamais une seconde. Aucune fonction
-- ne supprime un droit ; seule la suppression du compte l'emporte, avec lui.
create unique index pack_entitlements_une_offre_gratuite
  on public.pack_entitlements(user_id)
  where formule = 'gratuit';

-- Rien n'a été payé : aucun remboursement ne peut la retirer. revoke_stripe_pack
-- (028) retrouve un droit par sa référence Stripe ; la contrainte garantit
-- qu'une offre gratuite n'en porte jamais.
alter table public.pack_entitlements
  add constraint pack_entitlements_gratuit_sans_paiement
  check (formule is distinct from 'gratuit' or payment_reference is null);

comment on column public.pack_entitlements.formule is
  'gratuit, mensuel, saison ou annee. null : droit technique ou de test. gratuit : offre d''inscription, une par compte (index pack_entitlements_une_offre_gratuite), 10 adresses, sans échéance réelle. Plafond d''envois du jour : plafond_envois_du_jour. Seuls saison et annee ouvrent le mode automatique.';

-- La garde de 027 refuse tout nouveau droit pendant le retrait d'un CV, pour ne
-- jamais purger après un paiement. L'offre gratuite n'est ni un paiement ni un
-- retour de la personne (claim_dormant_cv_purge l'ignore plus bas) : elle passe,
-- sinon le rattrapage ci-dessous échouerait pour un compte en cours de purge.
create or replace function public.reject_new_activity_during_cv_purge()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Imbriqué : la même fonction garde stripe_checkout_intents, et new.formule
  -- n'est lu que sur la table qui porte des droits.
  if tg_table_name = 'pack_entitlements' then
    if new.formule = 'gratuit' then return new; end if;
  end if;
  if exists (select 1 from public.cv_purge_claims where user_id = new.user_id) then
    raise exception 'cv_purge_in_progress' using errcode = '55006';
  end if;
  return new;
end;
$$;

-- Idempotente : vrai si l'offre vient d'être accordée, faux si le compte l'a
-- déjà (épuisée ou non). Deux appels simultanés n'en créent qu'une : l'index
-- unique tranche, « on conflict » ne lève rien.
--
-- expires_at est obligatoire (001) et les écrans le lisent avec Date.parse, qui
-- ne comprend pas « infinity » : le 1er janvier 2100 tient lieu de « sans
-- échéance ». Comme les débits visent le droit qui expire le premier
-- (enregistrer_adresse_trouvee), les adresses d'un pass payé partent avant
-- celles de l'offre gratuite, qui restent pour après.
create or replace function public.accorder_offre_gratuite(_user uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  accordee uuid;
begin
  if _user is null then raise exception 'authentication_required'; end if;
  insert into public.pack_entitlements(user_id, credits_total, starts_at, expires_at, formule)
  values (_user, 10, now(), timestamptz '2100-01-01 00:00:00+00', 'gratuit')
  on conflict (user_id) where formule = 'gratuit' do nothing
  returning id into accordee;
  return accordee is not null;
end;
$$;

-- À l'inscription. Une erreur ici ferait échouer l'inscription elle-même :
-- accorder_offre_gratuite ne lève que sans compte, ce qui n'arrive pas ici.
create or replace function public.offre_gratuite_a_l_inscription()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.accorder_offre_gratuite(new.id);
  return new;
end;
$$;

create trigger auth_users_offre_gratuite
after insert on auth.users
for each row execute function public.offre_gratuite_a_l_inscription();

-- Rattrapage, une fois, des comptes créés avant cette migration. Un compte qui
-- a déjà son offre n'en reçoit pas d'autre : rejouer ce bloc ne change rien.
do $$
declare
  compte uuid;
begin
  for compte in select id from auth.users loop
    perform public.accorder_offre_gratuite(compte);
  end loop;
end;
$$;

-- Purge des CV dormants (027) : un droit en cours avec un solde protégeait le
-- compte, parce qu'un pass payé et non consommé est un service promis. L'offre
-- gratuite n'expire pas : comptée ainsi, elle rendrait tout compte qui ne l'a
-- pas épuisée impossible à purger, et la durée de conservation du CV ne
-- s'appliquerait plus à personne. Elle est donc ignorée ici, aux deux
-- lectures. Corps identique à 027 pour le reste.
create or replace function public.claim_dormant_cv_purge(_cv_retention interval)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  candidat record;
  dernier_changement timestamptz;
  a_un_cv boolean;
  coupe timestamptz;
begin
  if _cv_retention is null or _cv_retention <= interval '0 days' then
    raise exception 'cv_retention_required';
  end if;
  coupe := now() - _cv_retention;

  for candidat in
    select p.user_id
      from public.candidate_profiles p
     where not exists (select 1 from public.cv_purge_claims q where q.user_id = p.user_id)
       and not exists (
         select 1 from auth.users u
          where u.id = p.user_id and u.last_sign_in_at >= now() - _cv_retention
       )
       and not exists (
         select 1 from public.searches s
          where s.user_id = p.user_id and s.updated_at >= now() - _cv_retention
       )
       and not exists (
         select 1 from public.applications a
          where a.user_id = p.user_id and a.updated_at >= now() - _cv_retention
       )
       and not exists (
         select 1 from public.auto_send_settings a
          where a.user_id = p.user_id and a.vu_le >= now() - _cv_retention
       )
       and not exists (
         select 1 from public.pack_entitlements e
          where e.user_id = p.user_id and e.expires_at > now()
            and e.credits_used < e.credits_total
            and e.formule is distinct from 'gratuit'
       )
       and not exists (
         select 1 from public.stripe_checkout_intents i
          where i.user_id = p.user_id and i.paid_at is null and i.closed_at is null
       )
       and not exists (
         select 1 from public.delivery_jobs j
          where j.user_id = p.user_id and j.status in ('queued', 'sending')
            and (j.status = 'queued' or j.locked_at is null
              or j.locked_at > now() - interval '1 day')
       )
       and not exists (
         select 1 from public.send_batches b
          where b.user_id = p.user_id and b.status in ('draft', 'approved', 'sending')
       )
       and not exists (
         select 1 from public.auto_send_settings a
          where a.user_id = p.user_id and a.actif
       )
     group by p.user_id
    having max(p.updated_at) < coupe and bool_or(p.cv_path <> '')
     order by max(p.updated_at), p.user_id
     limit 20
  loop
    perform 1 from auth.users where id = candidat.user_id for update;
    if not found then continue; end if;
    perform 1 from public.candidate_profiles
     where user_id = candidat.user_id for update;

    select max(updated_at), bool_or(cv_path <> '')
      into dernier_changement, a_un_cv
      from public.candidate_profiles where user_id = candidat.user_id;
    if dernier_changement >= coupe or not coalesce(a_un_cv, false) then continue; end if;
    if exists (
         select 1 from auth.users u
          where u.id = candidat.user_id and u.last_sign_in_at >= coupe
       )
       or exists (
         select 1 from public.searches s
          where s.user_id = candidat.user_id and s.updated_at >= coupe
       )
       or exists (
         select 1 from public.applications a
          where a.user_id = candidat.user_id and a.updated_at >= coupe
       )
       or exists (
         select 1 from public.auto_send_settings a
          where a.user_id = candidat.user_id and a.vu_le >= coupe
       )
       or exists (select 1 from public.cv_purge_claims where user_id = candidat.user_id)
       or exists (
         select 1 from public.pack_entitlements e
          where e.user_id = candidat.user_id and e.expires_at > now()
            and e.credits_used < e.credits_total
            and e.formule is distinct from 'gratuit'
       )
       or exists (
         select 1 from public.stripe_checkout_intents i
          where i.user_id = candidat.user_id and i.paid_at is null
            and i.closed_at is null
       )
       or exists (
         select 1 from public.delivery_jobs j
          where j.user_id = candidat.user_id
            and j.status in ('queued', 'sending')
            and (j.status = 'queued' or j.locked_at is null
              or j.locked_at > now() - interval '1 day')
       )
       or exists (
         select 1 from public.send_batches b
          where b.user_id = candidat.user_id and b.status in ('draft', 'approved', 'sending')
       )
       or exists (
         select 1 from public.auto_send_settings a
          where a.user_id = candidat.user_id and a.actif
       ) then continue; end if;

    insert into public.cv_purge_claims(user_id) values (candidat.user_id);
    return candidat.user_id;
  end loop;
  return null;
end;
$$;

-- ── 2. Le plafond du jour selon la formule ──────────────────────────────────

-- Le meilleur droit en cours décide. Un droit compte tant qu'il court, même
-- épuisé : on paie l'adresse trouvée, pas l'envoi, et les adresses déjà payées
-- d'un pass doivent pouvoir partir à son rythme jusqu'à son terme. Un droit
-- retiré par remboursement ou litige (revoked_at, 028) ne compte plus : ses
-- adresses déjà trouvées partent au rythme de ce qui reste, au moins l'offre
-- gratuite. Un droit technique sans formule (packs de test d'avant 017) vaut
-- le plafond gratuit, celui qu'il avait. Sans aucun droit en cours : zéro,
-- rien ne part ; cela n'arrive plus, chaque compte ayant une offre gratuite
-- qui n'expire pas et qu'aucun remboursement ne vise.
create or replace function public.plafond_envois_du_jour(_user uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(max(case p.formule
                        when 'annee' then 50
                        when 'saison' then 35
                        when 'mensuel' then 25
                        else 10
                      end), 0)
    from public.pack_entitlements p
   where p.user_id = _user
     and p.revoked_at is null
     and p.starts_at <= now() and p.expires_at > now();
$$;

-- Le déclencheur de 001, plafond lu au lieu de 10. Même verrou, pris avant
-- toute lecture : deux validations simultanées d'un même compte pour un même
-- jour passent l'une après l'autre, et la seconde compte les envois de la
-- première. La fonction reste volatile : chaque ligne d'un même lot voit les
-- lignes déjà admises avant elle, comme avant.
create or replace function public.enforce_daily_send_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  scheduled_count integer;
  plafond integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text || new.send_day::text, 0));

  -- Lu sous le verrou et à chaque ligne : un pass qui expire ou un
  -- remboursement en cours de journée s'applique dès l'envoi suivant.
  plafond := public.plafond_envois_du_jour(new.user_id);

  select count(*)
    into scheduled_count
    from public.delivery_jobs
   where user_id = new.user_id
     and send_day = new.send_day
     and status in ('queued', 'sending', 'sent');

  if scheduled_count >= plafond then
    raise exception 'daily_send_limit_exceeded';
  end if;

  return new;
end;
$$;

-- Mode automatique, le matin : corps de 019, plafond lu au lieu de 10. Le lot
-- reste borné à dix, la taille maximale d'un lot (engager_lot) ; un seul lot
-- automatique par jour (index send_batches_un_lot_auto_par_jour). Au-delà de
-- dix, le reste du plafond se valide à la main.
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
         order by a.created_at
         limit place
      ) choisie;
    crees := crees + 1;
  end loop;
  return crees;
end;
$$;

-- Mode automatique, le soir : corps de 017, plafond lu au lieu de 10. Le
-- déclencheur reste le juge final ; cette lecture évite seulement d'envoyer à
-- engager_lot un lot qu'il refuserait en entier.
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

-- Lecture pour l'écran : le plafond du compte connecté et ce qui est déjà
-- engagé aujourd'hui (heure de Paris, comme send_day). Rien de plus que ce que
-- la personne lit déjà par RLS, mais calculé par la règle du serveur : l'écran
-- n'a pas à recopier la correspondance formule → plafond.
create or replace function public.mon_plafond_envois_du_jour()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  jour date := timezone('Europe/Paris', now())::date;
begin
  if uid is null then raise exception 'authentication_required' using errcode = '28000'; end if;
  return jsonb_build_object(
    'plafond', public.plafond_envois_du_jour(uid),
    'engages', (
      select count(*) from public.delivery_jobs j
       where j.user_id = uid and j.send_day = jour
         and j.status in ('queued', 'sending', 'sent')
    ),
    'jour', jour
  );
end;
$$;

-- ── Droits ──────────────────────────────────────────────────────────────────
-- « create or replace » garde les droits des fonctions redéfinies (fermées en
-- 006, 011, 017 et 027). Les nouvelles naissent fermées (011) ; on le dit ici
-- quand même, la garde des migrations le lit.
revoke all on function public.accorder_offre_gratuite(uuid) from public, anon, authenticated;
revoke all on function public.offre_gratuite_a_l_inscription() from public, anon, authenticated;
revoke all on function public.plafond_envois_du_jour(uuid) from public, anon, authenticated;
revoke all on function public.mon_plafond_envois_du_jour() from public, anon;
grant execute on function public.accorder_offre_gratuite(uuid) to service_role;
grant execute on function public.plafond_envois_du_jour(uuid) to service_role;
grant execute on function public.mon_plafond_envois_du_jour() to authenticated;
