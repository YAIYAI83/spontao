-- Export et effacement des données du candidat.
--
-- Deux obligations que le schéma ne savait pas encore honorer : sortir ses
-- données (portabilité) et les faire disparaître (effacement). Le reste du
-- schéma cascade déjà depuis auth.users, mais DEUX choses ne cascadent pas et
-- survivraient à la suppression du compte :
--   1. le fichier CV dans le bucket privé « cvs », qui vit dans storage.objects ;
--   2. le jeton de rafraîchissement Gmail, qui vit dans vault.secrets et dont
--      seul gmail_connections.refresh_token_secret_id donne l'identifiant.
-- C'est pourquoi l'ordre des opérations ci-dessous n'est pas négociable :
-- oublier la connexion Gmail AVANT de supprimer le compte. Dans l'autre sens, la
-- ligne cascade, l'identifiant du secret est perdu, et le jeton reste dans Vault
-- indéfiniment sans qu'aucune requête ne puisse plus le retrouver.

-- ────────────────────────────────────────────────────────────────────────────
-- Export : tout ce que le compte contient, et rien qui appartienne à un autre.
-- ────────────────────────────────────────────────────────────────────────────
-- Le jeton Gmail n'est JAMAIS exporté : un export se retrouve dans un
-- téléchargement, une pièce jointe, une sauvegarde. Seules les métadonnées de la
-- connexion sortent — adresse et portée accordée — qui sont ce que la personne a
-- besoin de savoir.
-- Le CV n'est pas inclus en octets : il reste téléchargeable par la politique
-- cvs_select_own, et son chemin est donné ici pour qu'on sache quoi demander.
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

    -- Les entreprises sortent avec leur raison de pertinence et leur source :
    -- sans la source, l'export ne permettrait pas de vérifier d'où vient une
    -- entreprise, ce qui est précisément ce que le produit promet.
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

    -- Métadonnées seulement. refresh_token_secret_id est retiré explicitement :
    -- ce n'est pas le secret, mais c'est la clé qui y mène.
    'connexion_gmail', (
      select to_jsonb(g) - 'user_id' - 'refresh_token_secret_id'
        from public.gmail_connections g
       where g.user_id = uid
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

-- ────────────────────────────────────────────────────────────────────────────
-- Effacement du compte.
-- ────────────────────────────────────────────────────────────────────────────
-- Refus si un envoi est en cours. Un travailleur qui a déjà réservé un job lit
-- le jeton Gmail et parle à Google : supprimer le compte sous ses pieds
-- laisserait un envoi partir au nom d'un compte qui n'existe plus, et aucune
-- trace pour l'expliquer. On demande donc d'interrompre le lot d'abord —
-- interrupt_send_batch existe et rend les crédits.
create or replace function public.delete_my_account()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  envois_en_cours integer;
  cv_supprimes integer := 0;
  gmail_oublie boolean := false;
begin
  if uid is null then
    raise exception 'suppression impossible sans compte connecté' using errcode = '28000';
  end if;

  -- Un seul compte à la fois sur cette opération : elle touche Vault, le
  -- stockage et auth.users, et elle n'est pas rejouable à moitié.
  perform pg_advisory_xact_lock(hashtextextended('delete_account:' || uid::text, 0));

  select count(*) into envois_en_cours
    from public.delivery_jobs
   where user_id = uid
     and status = 'sending';

  if envois_en_cours > 0 then
    raise exception
      'un envoi est en cours : interrompre le lot avant de supprimer le compte'
      using errcode = '55006';
  end if;

  -- 1. Vault d'abord. Après la suppression du compte, gmail_connections aura
  --    cascadé et refresh_token_secret_id sera introuvable.
  if exists (select 1 from public.gmail_connections where user_id = uid) then
    perform public.forget_gmail_connection(uid);
    gmail_oublie := true;
  end if;

  -- 2. Le fichier CV. storage.objects ne cascade pas depuis auth.users.
  with efface as (
    delete from storage.objects
     where bucket_id = 'cvs'
       and (storage.foldername(name))[1] = uid::text
    returning 1
  )
  select count(*) into cv_supprimes from efface;

  -- 3. Le compte. Tout le schéma public cascade depuis auth.users.
  delete from auth.users where id = uid;

  return jsonb_build_object(
    'compte_supprime', true,
    'fichiers_cv_supprimes', cv_supprimes,
    'connexion_gmail_oubliee', gmail_oublie,
    'supprime_le', now()
  );
end;
$$;

-- ────────────────────────────────────────────────────────────────────────────
-- Purge par durée de conservation.
-- ────────────────────────────────────────────────────────────────────────────
-- Les durées ne sont PAS écrites ici : ce sont des décisions que l’exploitant doit
-- prendre. Elles
-- sont donc des paramètres obligatoires, sans valeur par défaut, pour qu'aucune
-- durée inventée ne puisse s'installer par accident dans la base.
create or replace function public.purge_expired_oauth_states()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  with efface as (
    delete from public.gmail_oauth_states where expires_at < now() returning 1
  )
  select count(*) into n from efface;
  return n;
end;
$$;

-- Les messages d'erreur d'envoi peuvent contenir une adresse de destinataire ou
-- une réponse d'API. On garde la trace de l'échec — le compteur, la date, le
-- statut — et on efface le détail passé la durée de conservation des journaux.
-- Effacer la ligne entière ferait perdre l'historique des envois, que la
-- personne a le droit de consulter dans son export.
create or replace function public.scrub_delivery_errors(_log_retention interval)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  if _log_retention is null then
    raise exception 'durée de conservation des journaux non fournie';
  end if;

  with nettoie as (
    update public.delivery_jobs
       set last_error = null
     where status in ('sent', 'failed', 'cancelled')
       and last_error is not null
       and updated_at < now() - _log_retention
    returning 1
  )
  select count(*) into n from nettoie;
  return n;
end;
$$;

-- Purge des CV dormants. Prudente par construction : elle ne touche un compte
-- que s'il n'a plus de pack actif NI d'envoi non terminé. Sans ces deux gardes,
-- elle effacerait le CV d'une personne au milieu de son pack.
create or replace function public.purge_dormant_cvs(_cv_retention interval)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer := 0;
  compte record;
begin
  if _cv_retention is null then
    raise exception 'durée de conservation du CV non fournie';
  end if;

  for compte in
    select distinct p.user_id
      from public.candidate_profiles p
     where p.updated_at < now() - _cv_retention
       and not exists (
         select 1 from public.pack_entitlements e
          where e.user_id = p.user_id
            and e.expires_at > now()
            and e.credits_used < e.credits_total
       )
       and not exists (
         select 1 from public.delivery_jobs j
          where j.user_id = p.user_id
            and j.status in ('queued', 'sending')
       )
  loop
    with efface as (
      delete from storage.objects
       where bucket_id = 'cvs'
         and (storage.foldername(name))[1] = compte.user_id::text
      returning 1
    )
    select n + count(*) into n from efface;
  end loop;

  return n;
end;
$$;

-- ────────────────────────────────────────────────────────────────────────────
-- Droits.
-- ────────────────────────────────────────────────────────────────────────────
-- L'export et la suppression appartiennent à la personne : ils sont exécutables
-- par un compte connecté, et ils ne lisent que auth.uid(). Les purges sont des
-- tâches d'exploitation : le navigateur n'y touche pas.
revoke all on function public.export_my_data() from public;
revoke all on function public.delete_my_account() from public;
revoke all on function public.purge_expired_oauth_states() from public;
revoke all on function public.scrub_delivery_errors(interval) from public;
revoke all on function public.purge_dormant_cvs(interval) from public;

grant execute on function public.export_my_data() to authenticated;
grant execute on function public.delete_my_account() to authenticated;
grant execute on function public.purge_expired_oauth_states() to service_role;
grant execute on function public.scrub_delivery_errors(interval) to service_role;
grant execute on function public.purge_dormant_cvs(interval) to service_role;
