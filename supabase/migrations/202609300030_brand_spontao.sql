-- 030 : la marque devient Spontao (décision produit, 30/09/2026). Le texte
-- d'accord du mode automatique est gardé mot pour mot : il suit l'écran.
-- Les accords déjà donnés gardent le texte qu'ils ont accepté.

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
    'J’autorise Spontao à envoyer chaque soir à 18 h, depuis ma boîte Gmail, '
    || 'les candidatures préparées le matin et que je n’ai pas annulées, dans la limite '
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

revoke all on function public.enable_auto_send(boolean) from public, anon;
grant execute on function public.enable_auto_send(boolean) to authenticated;
