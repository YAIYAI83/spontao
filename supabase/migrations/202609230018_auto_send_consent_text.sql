-- Le texte d'accord enregistré est mot pour mot celui affiché dans Réglages,
-- apostrophes typographiques comprises (la migration 017 avait des apostrophes
-- droites : la personne n'aurait pas accepté exactement ce qu'elle lisait).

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
    'J’autorise Spontaneo à envoyer chaque soir à 18 h, depuis ma boîte Gmail, '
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
