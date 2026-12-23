-- 045 : les offres d'emploi publiées, ciblées sur la personne, dans la même
-- pile que les entreprises à contacter spontanément.
--
-- Demande produit du 23/12/2026 : « un mix des deux », pour ne pas avoir à
-- chercher sur plusieurs applications.
--
-- Une seule source aujourd'hui : La bonne alternance (service public), qui
-- rassemble ses propres offres, celles de France Travail et celles de ses
-- partenaires. Ses règles tiennent dans ce schéma :
--   — les offres restent gratuites pour la personne : garder une offre ne
--     touche jamais pack_entitlements, et aucune formule ne les vend ;
--   — on renvoie vers le lien officiel de candidature, conservé tel quel ;
--   — rien n'est gardé au-delà de l'utile : une offre retirée ou expirée que la
--     personne n'a pas gardée disparaît à la lecture suivante.

alter table public.searches
  add column offres_lues_le timestamptz;

comment on column public.searches.offres_lues_le is
  'Dernière lecture des offres publiées pour cette recherche (reserver_lecture_offres). Borne le nombre d''appels à la source.';

create table public.offres_publiees (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  search_id uuid not null references public.searches(id) on delete cascade,
  source text not null check (source in ('la_bonne_alternance')),
  source_id text not null check (char_length(source_id) between 1 and 200),
  -- Qui a publié l'offre chez la source (« France Travail », un partenaire).
  diffuseur text check (char_length(diffuseur) <= 80),
  intitule text not null check (char_length(intitule) between 3 and 200),
  entreprise text check (char_length(entreprise) <= 200),
  -- Vrai quand l'annonce est gérée par une école : le nom et l'adresse sont
  -- alors les siens, pas ceux de l'employeur.
  par_une_ecole boolean not null default false,
  lieu text check (char_length(lieu) <= 200),
  distance_km integer check (distance_km between 0 and 20000),
  extrait text check (char_length(extrait) <= 400),
  diplome text check (char_length(diplome) <= 120),
  contrat text check (char_length(contrat) <= 80),
  debut_le date,
  url text not null check (url ~ '^https://' and char_length(url) <= 1000),
  publiee_le timestamptz,
  expire_le timestamptz,
  rang integer not null check (rang > 0),
  decision text not null default 'pending' check (decision in ('pending', 'kept', 'removed')),
  postulee_le timestamptz,
  lue_le timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (search_id, source, source_id),
  -- On ne postule qu'à une offre gardée.
  check (postulee_le is null or decision = 'kept')
);

create index offres_publiees_compte on public.offres_publiees (user_id, search_id, decision);

comment on table public.offres_publiees is
  'Offres publiées trouvées pour une recherche. Écrites par le serveur seul (enregistrer_offres) ; la personne ne fait que garder, écarter ou dire qu''elle a postulé.';

alter table public.offres_publiees enable row level security;
revoke all on public.offres_publiees from public, anon, authenticated;
grant select on public.offres_publiees to authenticated;
grant select, insert, update, delete on public.offres_publiees to service_role;

create policy offres_publiees_select_own on public.offres_publiees
  for select to authenticated using (user_id = auth.uid());

-- Une lecture par recherche toutes les six heures. La décision et la marque se
-- font d'un seul geste : deux onglets n'appellent pas la source deux fois.
create or replace function public.reserver_lecture_offres(_user_id uuid, _search_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.searches
     set offres_lues_le = now()
   where id = _search_id and user_id = _user_id
     and (offres_lues_le is null or offres_lues_le < now() - interval '6 hours');
  return found;
end;
$$;

-- La source n'a pas répondu : nouvel essai possible dans cinq minutes.
create or replace function public.liberer_lecture_offres(_user_id uuid, _search_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.searches
     set offres_lues_le = now() - interval '6 hours' + interval '5 minutes'
   where id = _search_id and user_id = _user_id;
$$;

-- Remplace les offres encore à trier par celles que la source donne
-- aujourd'hui. Une offre gardée ou écartée garde sa décision ; une offre gardée
-- qui n'est plus publiée reste, pour que la personne retrouve sa trace.
create or replace function public.enregistrer_offres(_user_id uuid, _search_id uuid, _offres jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  nombre integer;
begin
  perform 1 from public.searches where id = _search_id and user_id = _user_id for update;
  if not found then raise exception 'search_not_found'; end if;
  if jsonb_typeof(_offres) <> 'array' or jsonb_array_length(_offres) > 100 then
    raise exception 'offres_invalides';
  end if;

  delete from public.offres_publiees o
   where o.search_id = _search_id and o.decision = 'pending'
     and not exists (
       select 1 from jsonb_array_elements(_offres) n
        where n->>'source' = o.source and n->>'source_id' = o.source_id);

  insert into public.offres_publiees as o (
    user_id, search_id, source, source_id, diffuseur, intitule, entreprise, par_une_ecole,
    lieu, distance_km, extrait, diplome, contrat, debut_le, url, publiee_le, expire_le, rang
  )
  select _user_id, _search_id, n.source, n.source_id, n.diffuseur, n.intitule, n.entreprise,
         coalesce(n.par_une_ecole, false), n.lieu, n.distance_km, n.extrait, n.diplome,
         n.contrat, n.debut_le, n.url, n.publiee_le, n.expire_le, n.rang
    from jsonb_to_recordset(_offres) as n(
      source text, source_id text, diffuseur text, intitule text, entreprise text,
      par_une_ecole boolean, lieu text, distance_km integer, extrait text, diplome text,
      contrat text, debut_le date, url text, publiee_le timestamptz, expire_le timestamptz,
      rang integer)
  on conflict (search_id, source, source_id) do update
     set diffuseur = excluded.diffuseur, intitule = excluded.intitule,
         entreprise = excluded.entreprise, par_une_ecole = excluded.par_une_ecole,
         lieu = excluded.lieu, distance_km = excluded.distance_km,
         extrait = excluded.extrait, diplome = excluded.diplome, contrat = excluded.contrat,
         debut_le = excluded.debut_le, url = excluded.url, publiee_le = excluded.publiee_le,
         expire_le = excluded.expire_le, rang = excluded.rang, lue_le = now();
  get diagnostics nombre = row_count;
  return nombre;
end;
$$;

-- Garder ou écarter, gratuitement et sans limite : aucun droit n'est lu ici.
create or replace function public.decider_offre(_offre_id uuid, _decision text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'authentication_required' using errcode = '28000'; end if;
  if _decision is null or _decision not in ('pending', 'kept', 'removed') then
    raise exception 'decision_invalid';
  end if;
  update public.offres_publiees
     set decision = _decision,
         postulee_le = case when _decision = 'kept' then postulee_le end
   where id = _offre_id and user_id = auth.uid();
  if not found then raise exception 'offre_introuvable'; end if;
  return true;
end;
$$;

-- C'est la personne qui dit qu'elle a postulé : Spontao ne le voit pas.
create or replace function public.noter_offre_postulee(_offre_id uuid, _postulee boolean)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  quand timestamptz;
begin
  if auth.uid() is null then raise exception 'authentication_required' using errcode = '28000'; end if;
  update public.offres_publiees
     set postulee_le = case when _postulee is true then coalesce(postulee_le, now()) end
   where id = _offre_id and user_id = auth.uid() and decision = 'kept'
  returning postulee_le into quand;
  if not found then raise exception 'offre_introuvable'; end if;
  return quand;
end;
$$;

revoke all on function public.reserver_lecture_offres(uuid, uuid) from public, anon, authenticated;
revoke all on function public.liberer_lecture_offres(uuid, uuid) from public, anon, authenticated;
revoke all on function public.enregistrer_offres(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.reserver_lecture_offres(uuid, uuid) to service_role;
grant execute on function public.liberer_lecture_offres(uuid, uuid) to service_role;
grant execute on function public.enregistrer_offres(uuid, uuid, jsonb) to service_role;
revoke all on function public.decider_offre(uuid, text) from public, anon;
revoke all on function public.noter_offre_postulee(uuid, boolean) from public, anon;
grant execute on function public.decider_offre(uuid, text) to authenticated;
grant execute on function public.noter_offre_postulee(uuid, boolean) to authenticated;

-- L'export contient aussi les offres. L'effacement suit la cascade du compte.
alter function public.export_my_data() rename to export_my_data_before_offres;
revoke all on function public.export_my_data_before_offres() from public, anon, authenticated;

create function public.export_my_data()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'export impossible sans compte connecté' using errcode = '28000';
  end if;
  return public.export_my_data_before_offres() || jsonb_build_object(
    'offres_publiees', coalesce((
      select jsonb_agg(to_jsonb(o) - 'user_id' order by o.created_at, o.rang)
        from public.offres_publiees o where o.user_id = uid
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.export_my_data() from public, anon;
grant execute on function public.export_my_data() to authenticated;
