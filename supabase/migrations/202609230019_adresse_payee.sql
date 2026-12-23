-- On paie l'adresse trouvée, pas l'envoi (décision produit, 23 septembre 2026).
--
-- Ce qui coûte (l'IA, les recherches Google) et ce qui a de la valeur pour la
-- personne, c'est de trouver l'adresse d'une entreprise qui ne publie pas
-- d'offre. Désormais :
--
--   1. un crédit = une adresse trouvée (publiée sur le site officiel ou
--      vérifiée), débité dans la MÊME transaction que l'écriture du contact ;
--      une adresse déjà payée n'est jamais redébitée ;
--   2. une recherche vaine est gratuite pour la personne ; notre coût est borné
--      par un plafond d'essais : deux essais payants par crédit acheté ;
--   3. l'envoi est inclus : il ne touche plus aux crédits, mais il exige une
--      adresse payée. Aucune adresse ne part sans avoir été payée ;
--   4. une entreprise qui recrute par un portail, sans adresse publiée, est
--      montrée à part, avec son lien, sans rien débiter.

-- ── Colonnes ────────────────────────────────────────────────────────────────
alter table public.contacts
  add column pack_entitlement_id uuid references public.pack_entitlements(id) on delete set null,
  add column debite_le timestamptz;

comment on column public.contacts.debite_le is
  'Date du débit d''un crédit pour cette adresse. Une adresse sans débit ne peut pas partir (engager_lot).';

alter table public.pack_entitlements
  add column essais_utilises integer not null default 0 check (essais_utilises >= 0);

comment on column public.pack_entitlements.essais_utilises is
  'Recherches payantes (IA) faites sur ce droit, trouvées ou non. Plafond : deux par crédit.';

alter table public.search_companies
  add column portail_url text check (portail_url is null or portail_url ~ '^https?://');

alter table public.adresses_entreprises
  add column portail_url text check (portail_url is null or portail_url ~ '^https?://');

-- Les adresses envoyables d'avant ce modèle ont été payées par le pack de test
-- qui a servi à les envoyer : elles gardent leur droit de partir.
update public.contacts
   set debite_le = created_at
 where verification_status in ('verified', 'published') and debite_le is null;

-- ── Peut-on chercher ? ──────────────────────────────────────────────────────
-- Refuse avant toute recherche : on ne dépense pas d'IA pour une adresse que
-- la personne ne pourrait pas payer.
create or replace function public.droit_de_recherche(_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if _user is null then raise exception 'authentication_required'; end if;
  if not exists (
    select 1 from public.pack_entitlements p
     where p.user_id = _user
       and p.starts_at <= now() and p.expires_at > now()
       and p.credits_used < p.credits_total
  ) then raise exception 'insufficient_or_expired_credits'; end if;
end;
$$;

-- ── Un essai payant ─────────────────────────────────────────────────────────
-- Appelé par la cascade juste avant l'IA. Au-delà de deux essais par crédit
-- acheté (sur les droits en cours), la recherche s'arrête : c'est ce qui borne
-- notre coût quand les échecs sont gratuits pour la personne.
create or replace function public.noter_essai(_user uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  essais integer;
  plafond integer;
  cible uuid;
begin
  if _user is null then raise exception 'authentication_required'; end if;
  perform 1 from public.pack_entitlements p
   where p.user_id = _user and p.starts_at <= now() and p.expires_at > now()
   for update;

  select coalesce(sum(p.essais_utilises), 0), coalesce(sum(2 * p.credits_total), 0)
    into essais, plafond
    from public.pack_entitlements p
   where p.user_id = _user and p.starts_at <= now() and p.expires_at > now();
  if plafond = 0 then raise exception 'insufficient_or_expired_credits'; end if;
  if essais >= plafond then raise exception 'essais_epuises'; end if;

  select p.id into cible
    from public.pack_entitlements p
   where p.user_id = _user and p.starts_at <= now() and p.expires_at > now()
   order by p.expires_at, p.created_at
   limit 1;
  update public.pack_entitlements set essais_utilises = essais_utilises + 1 where id = cible;
end;
$$;

-- ── Adresse trouvée : écriture du contact et débit, ensemble ────────────────
create or replace function public.enregistrer_adresse_trouvee(
  _user uuid,
  _search_company_id uuid,
  _email text,
  _person_name text,
  _role_label text,
  _statut public.contact_status,
  _fournisseur text,
  _source_url text,
  _verifie_le timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  existant public.contacts%rowtype;
  droit public.pack_entitlements%rowtype;
  contact_id uuid;
begin
  if _user is null then raise exception 'authentication_required'; end if;
  if _statut not in ('verified', 'published') then raise exception 'contact_status_invalid'; end if;

  perform 1
    from public.search_companies sc
    join public.searches s on s.id = sc.search_id
   where sc.id = _search_company_id and s.user_id = _user and sc.decision = 'kept'
   for update of sc;
  if not found then raise exception 'search_company_not_found'; end if;

  -- Déjà payée : rendue telle quelle, jamais redébitée.
  select * into existant from public.contacts
   where search_company_id = _search_company_id and debite_le is not null
     and verification_status in ('verified', 'published');
  if existant.id is not null then return existant.id; end if;

  select * into droit
    from public.pack_entitlements p
   where p.user_id = _user
     and p.starts_at <= now() and p.expires_at > now()
     and p.credits_used < p.credits_total
   order by p.expires_at, p.created_at
   limit 1 for update;
  if droit.id is null then raise exception 'insufficient_or_expired_credits'; end if;

  insert into public.contacts(search_company_id, email, person_name, role_label, verification_status,
                              verification_provider, source_url, verified_at, pack_entitlement_id, debite_le)
  values (_search_company_id, lower(_email), _person_name, _role_label, _statut,
          _fournisseur, _source_url, _verifie_le, droit.id, now())
  on conflict (search_company_id) do update
     set email = excluded.email,
         person_name = excluded.person_name,
         role_label = excluded.role_label,
         verification_status = excluded.verification_status,
         verification_provider = excluded.verification_provider,
         source_url = excluded.source_url,
         verified_at = excluded.verified_at,
         pack_entitlement_id = excluded.pack_entitlement_id,
         debite_le = excluded.debite_le
  returning id into contact_id;

  update public.pack_entitlements set credits_used = credits_used + 1 where id = droit.id;
  return contact_id;
end;
$$;

revoke all on function public.droit_de_recherche(uuid) from public, anon, authenticated;
revoke all on function public.noter_essai(uuid) from public, anon, authenticated;
revoke all on function public.enregistrer_adresse_trouvee(uuid, uuid, text, text, text, public.contact_status, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.droit_de_recherche(uuid) to service_role;
grant execute on function public.noter_essai(uuid) to service_role;
grant execute on function public.enregistrer_adresse_trouvee(uuid, uuid, text, text, text, public.contact_status, text, text, timestamptz) to service_role;

-- ── L'envoi : plus de crédit, mais une adresse payée ────────────────────────
-- Les remboursements de fail_delivery_job, interrupt_send_batch et
-- resolve_uncertain_send visent le droit du lot : sans droit (null), ils ne
-- rendent rien, et credit_refunded_at garde son rôle pour resume_applications.
create or replace function public.engager_lot(_user uuid, _application_ids uuid[], _origine text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  requested_count integer;
  valid_count integer;
  new_batch_id uuid;
  send_date date := timezone('Europe/Paris', now())::date;
begin
  if _user is null then raise exception 'authentication_required'; end if;
  if _origine not in ('manuel', 'auto') then raise exception 'batch_origin_invalid'; end if;
  requested_count := coalesce(cardinality(_application_ids), 0);
  if requested_count < 1 or requested_count > 10 then raise exception 'batch_size_invalid'; end if;

  if not exists (
    select 1 from public.gmail_connections g
     where g.user_id = _user and g.revoked_at is null
  ) then raise exception 'gmail_connection_required'; end if;

  if (select count(distinct item) from unnest(_application_ids) item) <> requested_count
     or array_position(_application_ids, null) is not null then
    raise exception 'batch_items_invalid';
  end if;

  perform 1 from public.applications a where a.id = any(_application_ids) for update;

  select count(*) into valid_count
    from public.applications a
    join public.search_companies sc on sc.id = a.search_company_id
    join public.contacts c on c.id = a.contact_id
   where a.id = any(_application_ids)
     and a.user_id = _user
     and a.status = 'draft'
     and sc.decision = 'kept'
     and c.search_company_id = sc.id
     and c.verification_status in ('verified', 'published')
     and c.debite_le is not null;
  if valid_count <> requested_count then raise exception 'applications_not_approvable'; end if;

  insert into public.send_batches(user_id, status, approved_at, pack_entitlement_id, origine, part_le)
  values (_user, 'approved', now(), null, _origine,
          case when _origine = 'auto' then now() end)
  returning id into new_batch_id;

  insert into public.batch_items(batch_id, application_id, position)
  select new_batch_id, item, position::integer
    from unnest(_application_ids) with ordinality requested(item, position);

  update public.applications set status = 'queued', approved_at = now()
   where id = any(_application_ids);

  -- Le déclencheur enforce_daily_send_limit refuse toujours le onzième envoi
  -- du jour, quelle que soit la porte.
  insert into public.delivery_jobs(user_id, application_id, status, send_day, scheduled_for)
  select _user, item, 'queued', send_date,
         now() + ((position - 1) * interval '2 minutes')
    from unnest(_application_ids) with ordinality requested(item, position);

  return new_batch_id;
end;
$$;

revoke all on function public.engager_lot(uuid, uuid[], text) from public, anon, authenticated;

-- ── Mode automatique : un pass en cours suffit ──────────────────────────────
-- Les adresses déjà payées doivent pouvoir partir, même quand toutes les
-- adresses du pass ont été trouvées.
create or replace function public.auto_send_blocage(_user uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when not exists (
      select 1 from public.gmail_connections g
       where g.user_id = _user and g.revoked_at is null
    ) then 'gmail_deconnecte'
    when not exists (
      select 1 from public.pack_entitlements p
       where p.user_id = _user
         and p.formule in ('saison', 'annee')
         and p.starts_at <= now() and p.expires_at > now()
    ) then 'sans_pass'
    else null
  end;
$$;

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
    place := least(10 - deja_du_jour, 10);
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
