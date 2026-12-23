-- Le plafond d'essais se vérifie AVANT l'appel à l'IA (peut_essayer, sans rien
-- compter), et l'essai ne se compte (noter_essai) qu'une fois que le
-- fournisseur a vraiment répondu. Mesuré le 23/09/2026 : une clé Gemini
-- refusée (402) avait consommé un essai sans qu'aucune recherche n'ait eu lieu.
create or replace function public.peut_essayer(_user uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  essais integer;
  plafond integer;
begin
  if _user is null then raise exception 'authentication_required'; end if;
  select coalesce(sum(p.essais_utilises), 0), coalesce(sum(2 * p.credits_total), 0)
    into essais, plafond
    from public.pack_entitlements p
   where p.user_id = _user and p.starts_at <= now() and p.expires_at > now();
  if plafond = 0 then raise exception 'insufficient_or_expired_credits'; end if;
  if essais >= plafond then raise exception 'essais_epuises'; end if;
end;
$$;

revoke all on function public.peut_essayer(uuid) from public, anon, authenticated;
grant execute on function public.peut_essayer(uuid) to service_role;
