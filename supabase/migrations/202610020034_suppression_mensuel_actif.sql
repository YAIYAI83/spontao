-- 034 : un mensuel actif refuse la suppression du compte AVANT toute étape
-- destructrice.
--
-- Depuis 028, seul le déclencheur auth_users_block_delete_with_live_subscription
-- refusait la suppression d'un compte abonné. Il ne joue qu'au dernier appel,
-- delete_my_account : à ce moment, la page « Mes données » a déjà révoqué Gmail
-- et effacé les fichiers CV par l'API Storage, dans cet ordre voulu (026). Un
-- abonné mensuel qui tapait SUPPRIMER gardait donc son compte et son
-- prélèvement, mais plus de CV ni de Gmail : il payait un service qui ne
-- pouvait plus rien envoyer.
--
-- check_my_account_deletion est le contrôle que la page appelle avant tout
-- geste destructeur : il reçoit la même condition que le déclencheur. Elle vit
-- dans une seule fonction, que les deux appellent, pour qu'ils ne divergent
-- jamais.
--
-- Ce refus a une sortie accessible à la personne : la résiliation depuis
-- Réglages (portail Stripe). Le webhook écrit alors cancel_at_period_end, et la
-- suppression passe ; aucun prélèvement ne suit (028).

create or replace function public.abonnement_mensuel_vivant(_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.stripe_subscriptions s
     where s.user_id = _user
       and s.status in ('active', 'trialing', 'past_due', 'incomplete', 'unpaid')
       and not s.cancel_at_period_end
  );
$$;

comment on function public.abonnement_mensuel_vivant(uuid) is
  'Vrai si un mensuel peut encore prélever : statut vivant et résiliation non demandée. Lu par check_my_account_deletion (avant tout effacement) et par le déclencheur de dernier recours sur auth.users.';

-- Le déclencheur de 028 reste le dernier rempart (suppression par un autre
-- chemin que la page) ; il lit désormais la même condition.
create or replace function public.prevent_delete_with_live_subscription()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.abonnement_mensuel_vivant(old.id) then
    raise exception 'Ton abonnement mensuel est encore actif : résilie-le d’abord dans Réglages, puis supprime ton compte.'
      using errcode = '55006';
  end if;
  return old;
end;
$$;

-- Corps de 027, plus le refus du mensuel actif. Il passe en premier : c'est le
-- seul cas où la personne doit agir ailleurs (Réglages) avant de revenir.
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

  if public.abonnement_mensuel_vivant(uid) then
    raise exception
      'ton abonnement mensuel est encore actif : résilie-le d’abord dans Réglages (« Gérer ou résilier mon abonnement »), puis supprime ton compte'
      using errcode = '55006';
  end if;

  if exists (select 1 from public.cv_purge_claims where user_id = uid) then
    raise exception 'la suppression automatique du CV est en cours : réessaie dans quelques minutes'
      using errcode = '55006';
  end if;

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

-- « create or replace » garde les droits des deux fonctions redéfinies (027 et
-- 028). La nouvelle naît fermée (011) ; on le dit ici quand même, la garde des
-- migrations le lit. Elle n'est appelée que depuis des fonctions security
-- definer : aucun rôle n'a besoin de l'exécuter directement.
revoke all on function public.abonnement_mensuel_vivant(uuid) from public, anon, authenticated;
revoke all on function public.prevent_delete_with_live_subscription() from public, anon, authenticated;
revoke all on function public.check_my_account_deletion() from public, anon;
grant execute on function public.check_my_account_deletion() to authenticated;
