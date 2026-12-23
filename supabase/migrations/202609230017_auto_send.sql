-- Mode automatique (décision produit, 23 septembre 2026).
--
-- Jusqu'ici, rien ne partait sans qu'un lot soit validé à la main. Le mode
-- automatique remplace cette validation au coup par coup par un accord écrit,
-- donné d'avance et révocable à tout moment, dans des conditions fixées ici et
-- non dans l'interface :
--
--   1. il ne s'active qu'après deux lots validés à la main : la personne a vu
--      ses lettres partir avant de lâcher la main ;
--   2. il est réservé aux pass Saison et Année en cours ;
--   3. le lot du jour est préparé le matin, visible et annulable toute la
--      journée, et ne part qu'à 18 h (heure de Paris) ;
--   4. il s'arrête seul après sept jours sans visite de l'espace candidat, si
--      Gmail est déconnecté ou si le pass est épuisé ou expiré ;
--   5. l'envoi du soir passe par la MÊME fonction de validation que le bouton :
--      brouillon, entreprise gardée, adresse vérifiée ou publiée, crédits,
--      Gmail et plafond du jour ne peuvent pas diverger entre les deux portes.

-- ── Formule d'un droit d'envoi ──────────────────────────────────────────────
-- Le paiement n'existe pas encore : la colonne est posée pour que le mode
-- automatique sache distinguer un pass. Un droit sans formule (pack de test)
-- n'ouvre pas le mode automatique.
alter table public.pack_entitlements
  add column formule text check (formule in ('gratuit', 'mensuel', 'saison', 'annee'));

comment on column public.pack_entitlements.formule is
  'gratuit, mensuel, saison ou annee. null : droit technique ou de test. Seuls saison et annee ouvrent le mode automatique.';

-- ── Origine d'un lot ────────────────────────────────────────────────────────
alter table public.send_batches
  add column origine text not null default 'manuel' check (origine in ('manuel', 'auto')),
  add column part_le timestamptz;

alter table public.send_batches
  add constraint send_batches_auto_a_une_heure check (origine = 'manuel' or part_le is not null);

comment on column public.send_batches.part_le is
  'Lot automatique seulement : heure de départ annoncée (18 h, Paris). Tant qu''il est « draft », la personne peut l''annuler.';

create unique index send_batches_un_lot_auto_par_jour
  on public.send_batches(user_id, (timezone('Europe/Paris', part_le)::date))
  where origine = 'auto';

-- ── Réglage et accord ───────────────────────────────────────────────────────
create table public.auto_send_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  actif boolean not null default false,
  consenti_le timestamptz,
  texte_consentement text,
  arrete_le timestamptz,
  raison_arret text check (raison_arret in ('pause', 'inactif_7_jours', 'gmail_deconnecte', 'sans_pass')),
  vu_le timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not actif or (consenti_le is not null and texte_consentement is not null))
);

create trigger auto_send_settings_updated_at before update on public.auto_send_settings
for each row execute function public.set_updated_at();

alter table public.auto_send_settings enable row level security;

-- Lecture seule pour la personne : l'accord, sa date et l'arrêt ne s'écrivent
-- que par les fonctions ci-dessous.
create policy auto_send_settings_select_own on public.auto_send_settings
for select to authenticated using ((select auth.uid()) = user_id);

comment on table public.auto_send_settings is
  'Accord d''envoi automatique : texte exact accepté, date, arrêt et sa raison. Écrit uniquement par enable_auto_send, pause_auto_send, note_visit et les tâches du matin et du soir.';

-- ── Éligibilité, une seule définition ───────────────────────────────────────
-- Renvoie null si le mode automatique peut tourner, sinon la raison d'arrêt.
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
         and p.credits_used < p.credits_total
    ) then 'sans_pass'
    else null
  end;
$$;

revoke all on function public.auto_send_blocage(uuid) from public, anon, authenticated;

-- ── Validation d'un lot : le cœur commun aux deux portes ────────────────────
-- Corps repris de approve_send_batch (migration 012), la personne passée en
-- paramètre. Aucun rôle client ne peut l'appeler : seuls approve_send_batch
-- (qui lui donne auth.uid()) et release_auto_batches y arrivent.
create or replace function public.engager_lot(_user uuid, _application_ids uuid[], _origine text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  requested_count integer;
  valid_count integer;
  entitlement public.pack_entitlements%rowtype;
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
     and c.verification_status in ('verified', 'published');
  if valid_count <> requested_count then raise exception 'applications_not_approvable'; end if;

  select * into entitlement
    from public.pack_entitlements p
   where p.user_id = _user
     and p.starts_at <= now() and p.expires_at > now()
     and p.credits_total - p.credits_used >= requested_count
   order by p.expires_at, p.created_at
   limit 1 for update;
  if entitlement.id is null then raise exception 'insufficient_or_expired_credits'; end if;

  insert into public.send_batches(user_id, status, approved_at, pack_entitlement_id, origine, part_le)
  values (_user, 'approved', now(), entitlement.id, _origine,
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

  update public.pack_entitlements
     set credits_used = credits_used + requested_count
   where id = entitlement.id;
  return new_batch_id;
end;
$$;

revoke all on function public.engager_lot(uuid, uuid[], text) from public, anon, authenticated;

-- La porte manuelle ne change pas de contrat : même nom, mêmes erreurs, mêmes
-- droits (fixés par la migration 011, que « create or replace » conserve).
create or replace function public.approve_send_batch(_application_ids uuid[])
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;
  return public.engager_lot(requesting_user, _application_ids, 'manuel');
end;
$$;

-- ── Ce que la personne peut faire ───────────────────────────────────────────
create or replace function public.enable_auto_send(_accord boolean)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
  lots_manuels integer;
  blocage text;
  texte constant text :=
    'J''autorise Spontaneo à envoyer chaque soir à 18 h, depuis ma boîte Gmail, '
    || 'les candidatures préparées le matin et que je n''ai pas annulées, dans la limite '
    || 'de mon plafond du jour. Je peux mettre en pause à tout moment.';
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;
  if _accord is not true then raise exception 'consent_required'; end if;

  select count(*) into lots_manuels
    from public.send_batches b
   where b.user_id = requesting_user
     and b.origine = 'manuel'
     and b.status in ('approved', 'sending', 'completed');
  if lots_manuels < 2 then raise exception 'auto_needs_two_manual_batches'; end if;

  blocage := public.auto_send_blocage(requesting_user);
  if blocage = 'gmail_deconnecte' then raise exception 'gmail_connection_required'; end if;
  if blocage = 'sans_pass' then raise exception 'auto_needs_pass'; end if;

  insert into public.auto_send_settings(user_id, actif, consenti_le, texte_consentement, arrete_le, raison_arret, vu_le)
  values (requesting_user, true, now(), texte, null, null, now())
  on conflict (user_id) do update
     set actif = true, consenti_le = now(), texte_consentement = texte,
         arrete_le = null, raison_arret = null, vu_le = now();
  return now();
end;
$$;

-- Pause immédiate : le lot du soir encore annulable disparaît avec elle.
create or replace function public.pause_auto_send()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;
  update public.auto_send_settings
     set actif = false, arrete_le = now(), raison_arret = 'pause'
   where user_id = requesting_user and actif;
  delete from public.send_batches
   where user_id = requesting_user and origine = 'auto' and status = 'draft';
end;
$$;

-- Annule le lot du soir. Les candidatures restent des brouillons ; elles
-- pourront entrer dans un lot d'un autre jour.
create or replace function public.cancel_auto_batch(_batch_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;
  delete from public.send_batches
   where id = _batch_id and user_id = requesting_user
     and origine = 'auto' and status = 'draft';
  if not found then raise exception 'auto_batch_not_cancellable'; end if;
end;
$$;

-- Chaque page de l'espace candidat la déclare : sept jours sans visite
-- arrêtent le mode automatique.
create or replace function public.note_visit()
returns void
language sql
security definer
set search_path = public
as $$
  update public.auto_send_settings set vu_le = now() where user_id = auth.uid();
$$;

-- ── Tâches planifiées ───────────────────────────────────────────────────────
create or replace function public.arreter_auto_send(_user uuid, _raison text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.auto_send_settings
     set actif = false, arrete_le = now(), raison_arret = _raison
   where user_id = _user and actif;
  delete from public.send_batches
   where user_id = _user and origine = 'auto' and status = 'draft';
$$;

revoke all on function public.arreter_auto_send(uuid, text) from public, anon, authenticated;

-- Le matin : un lot par personne et par jour, jamais après 18 h.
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
  credits_restants integer;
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
    select coalesce(sum(p.credits_total - p.credits_used), 0) into credits_restants
      from public.pack_entitlements p
     where p.user_id = reglage.user_id and p.starts_at <= now() and p.expires_at > now();
    place := least(10 - deja_du_jour, credits_restants, 10);
    if place < 1 then continue; end if;

    if not exists (
      select 1 from public.applications a
        join public.search_companies sc on sc.id = a.search_company_id
        join public.contacts c on c.id = a.contact_id
       where a.user_id = reglage.user_id and a.status = 'draft'
         and sc.decision = 'kept' and c.search_company_id = sc.id
         and c.verification_status in ('verified', 'published')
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
           and not exists (select 1 from public.batch_items bi where bi.application_id = a.id)
         order by a.created_at
         limit place
      ) choisie;
    crees := crees + 1;
  end loop;
  return crees;
end;
$$;

-- Le soir : chaque lot échu repasse par engager_lot. Un lot qui ne passe plus
-- (entreprise écartée, crédits, plafond) est retiré sans bloquer les autres.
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
         limit greatest(10 - deja_du_jour, 0)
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

revoke all on function public.prepare_auto_batches() from public, anon, authenticated;
revoke all on function public.release_auto_batches() from public, anon, authenticated;
grant execute on function public.prepare_auto_batches() to service_role;
grant execute on function public.release_auto_batches() to service_role;

revoke all on function public.enable_auto_send(boolean) from public, anon;
revoke all on function public.pause_auto_send() from public, anon;
revoke all on function public.cancel_auto_batch(uuid) from public, anon;
revoke all on function public.note_visit() from public, anon;
grant execute on function public.enable_auto_send(boolean) to authenticated;
grant execute on function public.pause_auto_send() to authenticated;
grant execute on function public.cancel_auto_batch(uuid) to authenticated;
grant execute on function public.note_visit() to authenticated;

-- ── Export : l'accord fait partie des données de la personne ────────────────
create or replace function public.export_my_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  resultat jsonb;
begin
  if uid is null then
    raise exception 'export impossible sans compte connecté' using errcode = '28000';
  end if;

  select jsonb_build_object(
    'exporte_le', now(),
    'compte', jsonb_build_object('id', uid),

    'profils', coalesce((
      select jsonb_agg(to_jsonb(p) - 'user_id' order by p.created_at)
        from public.candidate_profiles p
       where p.user_id = uid
    ), '[]'::jsonb),

    'recherches', coalesce((
      select jsonb_agg(to_jsonb(s) - 'user_id' order by s.created_at)
        from public.searches s
       where s.user_id = uid
    ), '[]'::jsonb),

    'entreprises', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'recherche_id', sc.search_id,
                 'rang', sc.rank,
                 'decision', sc.decision,
                 'raison', sc.relevance_reason,
                 'nom', c.name,
                 'siren', c.siren,
                 'ville', c.city,
                 'code_postal', c.postal_code,
                 'site', c.website_url,
                 'source', c.source_url,
                 'source_verifiee_le', c.source_checked_at
               ) order by sc.search_id, sc.rank
             )
        from public.search_companies sc
        join public.searches s on s.id = sc.search_id
        join public.companies c on c.id = sc.company_id
       where s.user_id = uid
    ), '[]'::jsonb),

    'contacts', coalesce((
      select jsonb_agg(to_jsonb(ct) order by ct.created_at)
        from public.contacts ct
        join public.search_companies sc on sc.id = ct.search_company_id
        join public.searches s on s.id = sc.search_id
       where s.user_id = uid
    ), '[]'::jsonb),

    'candidatures', coalesce((
      select jsonb_agg(to_jsonb(a) - 'user_id' order by a.created_at)
        from public.applications a
       where a.user_id = uid
    ), '[]'::jsonb),

    'lots', coalesce((
      select jsonb_agg(
               (to_jsonb(b) - 'user_id') || jsonb_build_object(
                 'candidatures', coalesce((
                   select jsonb_agg(bi.application_id order by bi.position)
                     from public.batch_items bi
                    where bi.batch_id = b.id
                 ), '[]'::jsonb)
               ) order by b.created_at
             )
        from public.send_batches b
       where b.user_id = uid
    ), '[]'::jsonb),

    'packs', coalesce((
      select jsonb_agg(to_jsonb(e) - 'user_id' order by e.created_at)
        from public.pack_entitlements e
       where e.user_id = uid
    ), '[]'::jsonb),

    'envois', coalesce((
      select jsonb_agg(to_jsonb(j) - 'user_id' order by j.created_at)
        from public.delivery_jobs j
       where j.user_id = uid
    ), '[]'::jsonb),

    'connexion_gmail', (
      select to_jsonb(g) - 'user_id' - 'refresh_token_secret_id'
        from public.gmail_connections g
       where g.user_id = uid
    ),

    -- Le texte exact accepté et sa date : la preuve de l'accord appartient
    -- aussi à la personne.
    'envoi_automatique', (
      select to_jsonb(r) - 'user_id'
        from public.auto_send_settings r
       where r.user_id = uid
    ),

    'fichiers_cv', coalesce((
      select jsonb_agg(
               jsonb_build_object('chemin', o.name, 'depose_le', o.created_at)
               order by o.created_at
             )
        from storage.objects o
       where o.bucket_id = 'cvs'
         and (storage.foldername(o.name))[1] = uid::text
    ), '[]'::jsonb)
  )
  into resultat;

  return resultat;
end;
$$;

-- ── Planification ───────────────────────────────────────────────────────────
-- Le soir : toutes les cinq minutes, les lots échus partent. L'heure de Paris
-- est lue dans les fonctions, pas dans la planification (UTC) : le passage à
-- l'heure d'hiver ne décale rien.
select cron.schedule(
  'spontaneo-auto-soir',
  '*/5 * * * *',
  $cron$ select public.release_auto_batches(); $cron$
);

-- Le matin : la fonction auto-prepare écrit les lettres manquantes puis appelle
-- prepare_auto_batches. Chaque heure ; hors de 7 h – 18 h, elle ne fait rien.
select cron.schedule(
  'spontaneo-auto-matin',
  '7 * * * *',
  $cron$
    select net.http_post(
      url := 'https://votreprojetsupabasee.supabase.co/functions/v1/auto-prepare',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-worker-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'spontaneo_worker_secret')
      ),
      body := '{}'::jsonb
    );
  $cron$
);
