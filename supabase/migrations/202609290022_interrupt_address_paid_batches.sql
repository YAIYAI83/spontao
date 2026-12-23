-- Depuis la migration 019, les adresses sont débitées à leur découverte et
-- les nouveaux lots ont pack_entitlement_id = null. L'ancienne interruption
-- utilisait ce champ comme test d'existence du lot : tous les nouveaux lots
-- étaient donc ininterruptibles malgré le bouton affiché.
--
-- Garder le remboursement uniquement pour les anciens lots débités à l'envoi.
-- Pour les nouveaux, credit_refunded_at marque aussi la tâche annulée comme
-- reprenable par resume_applications ; aucun crédit d'adresse n'est rendu.

create or replace function public.interrupt_send_batch(_batch_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
  target_batch_id uuid;
  entitlement_id uuid;
  refund_count integer := 0;
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;

  -- Contrôler l'appartenance avant de verrouiller les travaux. Le worker
  -- verrouille d'abord une tâche puis le lot ; garder le même ordre évite un
  -- interblocage si un envoi démarre pendant le clic « Interrompre ».
  select id into target_batch_id
    from public.send_batches
   where id = _batch_id and user_id = requesting_user
     and status in ('approved', 'sending');
  if target_batch_id is null then raise exception 'batch_not_interruptible'; end if;

  perform 1
    from public.delivery_jobs job
    join public.batch_items item on item.application_id = job.application_id
   where item.batch_id = _batch_id and job.status = 'queued'
   order by job.id
   for update of job;

  select id, pack_entitlement_id into target_batch_id, entitlement_id
    from public.send_batches
   where id = _batch_id and user_id = requesting_user
     and status in ('approved', 'sending')
   for update;
  if target_batch_id is null then raise exception 'batch_not_interruptible'; end if;

  if entitlement_id is not null then
    select count(*) into refund_count
      from public.delivery_jobs job
      join public.batch_items item on item.application_id = job.application_id
     where item.batch_id = _batch_id
       and job.status = 'queued'
       and job.credit_refunded_at is null;
  end if;

  -- Seuls les travaux encore en file sont annulés. Un travail `sending` peut
  -- déjà avoir été transmis à Google : le toucher risquerait un double envoi
  -- ou un faux remboursement.
  update public.delivery_jobs job
     set status = 'cancelled', locked_at = null,
         credit_refunded_at = coalesce(job.credit_refunded_at, now())
    from public.batch_items item
   where item.batch_id = _batch_id
     and item.application_id = job.application_id
     and job.status = 'queued';

  update public.applications app set status = 'cancelled'
    from public.batch_items item
    join public.delivery_jobs job on job.application_id = item.application_id
   where item.batch_id = _batch_id
     and item.application_id = app.id
     and job.status = 'cancelled';

  if entitlement_id is not null and refund_count > 0 then
    update public.pack_entitlements
       set credits_used = greatest(0, credits_used - refund_count)
     where id = entitlement_id;
  end if;

  update public.send_batches
     set status = 'interrupted', interrupted_at = now()
   where id = target_batch_id;
  return refund_count;
end;
$$;

revoke all on function public.interrupt_send_batch(uuid) from public, anon, authenticated;
grant execute on function public.interrupt_send_batch(uuid) to authenticated;
