-- Adresse publiée par l'entreprise, vérification facultative.
--
-- Décision produit (23 septembre 2026) : pendant la bêta, la vérification par
-- un service payant (Hunter) devient facultative. Une adresse peut partir si
-- elle est « publiée » : écrite telle quelle sur une page du site officiel de
-- l'entreprise, page relue par notre serveur, et domaine qui accepte le courrier
-- (enregistrement MX). Elle n'est jamais présentée comme vérifiée : seul
-- 'verified' (réponse « valid » d'un vérificateur) porte ce mot.
--
-- Ce qui ne change pas : validation explicite du lot, dix envois par jour,
-- crédits réservés, et 'risky' / 'invalid' / 'unverified' restent bloqués.

alter type public.contact_status add value if not exists 'published';

create or replace function public.approve_send_batch(_application_ids uuid[])
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
  requested_count integer;
  valid_count integer;
  entitlement public.pack_entitlements%rowtype;
  new_batch_id uuid;
  send_date date := timezone('Europe/Paris', now())::date;
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;
  requested_count := coalesce(cardinality(_application_ids), 0);
  if requested_count < 1 or requested_count > 10 then raise exception 'batch_size_invalid'; end if;

  if not exists (
    select 1 from public.gmail_connections g
     where g.user_id = requesting_user and g.revoked_at is null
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
     and a.user_id = requesting_user
     and a.status = 'draft'
     and sc.decision = 'kept'
     and c.search_company_id = sc.id
     and c.verification_status in ('verified', 'published');
  if valid_count <> requested_count then raise exception 'applications_not_approvable'; end if;

  select * into entitlement
    from public.pack_entitlements p
   where p.user_id = requesting_user
     and p.starts_at <= now() and p.expires_at > now()
     and p.credits_total - p.credits_used >= requested_count
   order by p.expires_at, p.created_at
   limit 1 for update;
  if entitlement.id is null then raise exception 'insufficient_or_expired_credits'; end if;

  insert into public.send_batches(user_id, status, approved_at, pack_entitlement_id)
  values (requesting_user, 'approved', now(), entitlement.id)
  returning id into new_batch_id;

  insert into public.batch_items(batch_id, application_id, position)
  select new_batch_id, item, position::integer
    from unnest(_application_ids) with ordinality requested(item, position);

  update public.applications set status = 'queued', approved_at = now()
   where id = any(_application_ids);

  insert into public.delivery_jobs(user_id, application_id, status, send_day, scheduled_for)
  select requesting_user, item, 'queued', send_date,
         now() + ((position - 1) * interval '2 minutes')
    from unnest(_application_ids) with ordinality requested(item, position);

  update public.pack_entitlements
     set credits_used = credits_used + requested_count
   where id = entitlement.id;
  return new_batch_id;
end;
$$;

-- Les droits ne bougent pas : « create or replace » garde ceux fixés par la
-- migration 011 (navigateur connecté seulement).

comment on type public.contact_status is
  'verified : confirmée par un vérificateur (seule valeur dite vérifiée). published : lue sur le site officiel et domaine joignable, non vérifiée. unverified / risky / invalid : jamais envoyées.';
