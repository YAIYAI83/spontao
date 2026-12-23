-- Supabase Storage ne supprime pas le fichier physique quand on efface
-- storage.objects en SQL. L'effacement passe désormais par Storage.remove().
-- Cette migration doit être déployée avec la version correspondante du site.

create or replace function public.list_my_cv_paths()
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  chemins text[];
begin
  if uid is null then raise exception 'authentication_required' using errcode = '28000'; end if;

  select coalesce(array_agg(name order by name), array[]::text[])
    into chemins
    from storage.objects
   where bucket_id = 'cvs'
     and (storage.foldername(name))[1] = uid::text;

  return chemins;
end;
$$;

create or replace function public.check_my_account_deletion()
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'authentication_required' using errcode = '28000'; end if;

  if exists (
    select 1 from public.delivery_jobs
     where user_id = uid and status = 'sending'
       and locked_at < now() - interval '15 minutes'
  ) then
    raise exception
      'un envoi est resté incertain : indiquer dans « Mes données » si tu l''as retrouvé dans tes messages envoyés, puis relancer la suppression'
      using errcode = '55006';
  end if;

  if exists (
    select 1 from public.delivery_jobs
     where user_id = uid and status in ('queued', 'sending')
  ) then
    raise exception
      'un lot est en attente ou en cours : attendre sa fin ou interrompre le lot avant de supprimer le compte'
      using errcode = '55006';
  end if;
  return true;
end;
$$;

create or replace function public.delete_my_account()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  gmail_oublie boolean := false;
begin
  if uid is null then
    raise exception 'suppression impossible sans compte connecté' using errcode = '28000';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('delete_account:' || uid::text, 0));

  perform public.check_my_account_deletion();

  -- Le navigateur a d'abord supprimé chaque fichier avec Storage.remove().
  -- S'il en reste un (échec API ou dépôt concurrent), ne pas perdre le compte
  -- ni annoncer à tort que le CV est effacé. Aucun DELETE SQL sur Storage.
  if exists (
    select 1 from storage.objects
     where bucket_id = 'cvs'
       and (storage.foldername(name))[1] = uid::text
  ) then
    raise exception 'cv_files_remain' using errcode = '55006';
  end if;

  if exists (select 1 from public.gmail_connections where user_id = uid) then
    perform public.forget_gmail_connection(uid);
    gmail_oublie := true;
  end if;

  delete from auth.users where id = uid;

  return jsonb_build_object(
    'compte_supprime', true,
    'connexion_gmail_oubliee', gmail_oublie,
    'supprime_le', now()
  );
end;
$$;

-- Aucune purge SQL des métadonnées : elle laisserait les fichiers sur disque.
-- L'opérateur devra fournir la durée décidée et utiliser Storage.remove()
-- pour les chemins éligibles avant qu'une purge puisse être réactivée.
create or replace function public.purge_dormant_cvs(_cv_retention interval)
returns integer
language plpgsql
security definer
set search_path = public
as $$
begin
  if _cv_retention is null then
    raise exception 'durée de conservation du CV non fournie';
  end if;
  raise exception 'storage_api_required';
end;
$$;

revoke all on function public.list_my_cv_paths() from public, anon;
revoke all on function public.check_my_account_deletion() from public, anon;
revoke all on function public.delete_my_account() from public, anon;
revoke all on function public.purge_dormant_cvs(interval) from public, anon, authenticated;
grant execute on function public.list_my_cv_paths() to authenticated;
grant execute on function public.check_my_account_deletion() to authenticated;
grant execute on function public.delete_my_account() to authenticated;
grant execute on function public.purge_dormant_cvs(interval) to service_role;
