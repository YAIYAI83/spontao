-- Suivi des candidatures déclaré par le candidat : réponse, entretien,
-- acceptée, refusée.
--
-- On ne lit jamais la boîte Gmail : seule la personne sait si une entreprise
-- a répondu. Elle le dit ici, sur une candidature déjà partie. Ce suivi ne
-- touche ni au statut d'envoi, ni au destinataire, ni aux crédits : il vit
-- dans sa propre colonne et ne s'écrit que par cette fonction bornée.

alter table public.applications
  add column suivi text check (suivi in ('reponse', 'entretien', 'acceptee', 'refusee')),
  add column suivi_le timestamptz;

create or replace function public.set_application_followup(
  _application_id uuid,
  _suivi text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
  enregistre text;
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;
  -- null remet la candidature à « envoyée, sans nouvelle ».
  if _suivi is not null and _suivi not in ('reponse', 'entretien', 'acceptee', 'refusee') then
    raise exception 'followup_invalid';
  end if;

  update public.applications a
     set suivi = _suivi,
         suivi_le = case when _suivi is null then null else now() end
   where a.id = _application_id
     and a.user_id = requesting_user
     and a.status = 'sent'
  returning coalesce(a.suivi, '') into enregistre;

  if enregistre is null then raise exception 'application_not_sent'; end if;
  return nullif(enregistre, '');
end;
$$;

revoke all on function public.set_application_followup(uuid, text) from public;
revoke all on function public.set_application_followup(uuid, text) from anon;
grant execute on function public.set_application_followup(uuid, text) to authenticated;

comment on column public.applications.suivi is
  'Déclaré par le candidat seulement (le produit ne lit pas Gmail) : reponse, entretien, acceptee, refusee ; null = envoyée sans nouvelle.';
