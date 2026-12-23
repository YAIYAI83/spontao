-- Reprise d'une candidature abandonnée.
--
-- Le défaut réparé ici : `approve_send_batch` n'accepte qu'une candidature au
-- statut `draft`. Or deux chemins parfaitement normaux en sortent :
--   — `interrupt_send_batch` met les candidatures en `cancelled` et rend les
--     crédits. Le produit POUSSE à interrompre : la page de suppression de
--     compte le demande explicitement ;
--   — `fail_delivery_job` met en `failed` après un échec définitif, et rend
--     aussi le crédit.
-- Dans les deux cas, le crédit est revenu mais la candidature est morte : elle
-- n'est plus approuvable, et les contraintes d'unicité sur
-- `batch_items.application_id` et `delivery_jobs.application_id` l'empêchent même
-- d'entrer dans un nouveau lot. La personne avait un contact vérifié et un
-- message relu ; il ne lui reste rien.
--
-- La reprise ramène simplement la candidature à `draft`. Elle ne réapprouve
-- rien : c'est `approve_send_batch` qui revalidera la décision de l'entreprise,
-- la vérification du contact, la connexion Gmail et les crédits. Une seule
-- fonction décide d'un envoi, et ce n'est pas celle-ci.
--
-- Compromis assumé sur l'historique : la reprise supprime la tâche d'envoi et la
-- ligne de lot devenues caduques, parce que leurs contraintes d'unicité bloquent
-- sinon toute nouvelle approbation. L'événement reste lisible au niveau du lot —
-- `send_batches` garde son statut `interrupted`, son `approved_at` et son
-- `interrupted_at`. L'alternative — lever l'unicité pour conserver les lignes —
-- rendrait ambiguë la jointure de `fail_delivery_job` vers le lot courant, donc
-- le remboursement pourrait viser le mauvais pack. On préfère perdre une ligne
-- d'historique qu'introduire une erreur de crédit.

create or replace function public.resume_applications(_application_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
  requested_count integer;
  eligible_count integer;
  resumed_count integer;
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;

  requested_count := coalesce(cardinality(_application_ids), 0);
  -- Même borne que l'approbation : l'interface manipule des lots de cette
  -- taille, et une transaction bornée reste prévisible.
  if requested_count < 1 or requested_count > 10 then raise exception 'batch_size_invalid'; end if;

  if (select count(distinct item) from unnest(_application_ids) item) <> requested_count
     or array_position(_application_ids, null) is not null then
    raise exception 'batch_items_invalid';
  end if;

  perform 1 from public.applications a where a.id = any(_application_ids) for update;

  -- Éligibilité stricte. Le crédit DOIT avoir été rendu : sans cette condition,
  -- une reprise offrirait un second envoi sur un crédit déjà consommé.
  select count(*) into eligible_count
    from public.applications a
    join public.delivery_jobs job on job.application_id = a.id
   where a.id = any(_application_ids)
     and a.user_id = requesting_user
     and a.status in ('cancelled', 'failed')
     and job.status in ('cancelled', 'failed')
     and job.credit_refunded_at is not null;

  if eligible_count <> requested_count then
    raise exception 'applications_not_resumable';
  end if;

  -- Les contraintes d'unicité se libèrent ici, et dans cet ordre : la ligne de
  -- lot référence la candidature, la tâche d'envoi aussi.
  delete from public.batch_items
   where application_id = any(_application_ids);

  delete from public.delivery_jobs
   where application_id = any(_application_ids)
     and status in ('cancelled', 'failed');

  -- Retour à l'état de brouillon, sans trace d'envoi. `last_error` est effacé :
  -- le message d'erreur portait sur une tentative qui n'existe plus.
  update public.applications
     set status = 'draft',
         approved_at = null,
         sent_at = null,
         gmail_message_id = null,
         last_error = null
   where id = any(_application_ids);

  get diagnostics resumed_count = row_count;
  return resumed_count;
end;
$$;

comment on function public.resume_applications(uuid[]) is
  'Ramène à l''état de brouillon une candidature annulée ou définitivement échouée dont le crédit a été rendu. N''approuve rien : approve_send_batch reste la seule porte d''un envoi.';

revoke all on function public.resume_applications(uuid[]) from public;
grant execute on function public.resume_applications(uuid[]) to authenticated;
