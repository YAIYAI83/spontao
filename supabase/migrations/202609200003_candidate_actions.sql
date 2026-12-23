-- Actions candidat bornées : aucune mise à jour libre sur les tables sensibles.

create or replace function public.decide_company(
  _search_company_id uuid,
  _decision public.company_decision
)
returns public.company_decision
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
  changed_decision public.company_decision;
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;
  if _decision not in ('kept', 'removed') then raise exception 'decision_invalid'; end if;

  update public.search_companies sc
     set decision = _decision
   where sc.id = _search_company_id
     and exists (
       select 1 from public.searches s
        where s.id = sc.search_id
          and s.user_id = requesting_user
          and s.status = 'ready'
     )
  returning decision into changed_decision;

  if changed_decision is null then raise exception 'search_company_not_found'; end if;
  return changed_decision;
end;
$$;

create or replace function public.update_application_draft(
  _application_id uuid,
  _subject text,
  _body text
)
returns table (id uuid, subject text, body text, status public.application_status)
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;
  if char_length(trim(coalesce(_subject, ''))) not between 2 and 180 then
    raise exception 'subject_invalid';
  end if;
  if char_length(trim(coalesce(_body, ''))) not between 20 and 10000 then
    raise exception 'body_invalid';
  end if;

  return query
  update public.applications a
     set subject = trim(_subject), body = trim(_body)
   where a.id = _application_id
     and a.user_id = requesting_user
     and a.status = 'draft'
  returning a.id, a.subject, a.body, a.status;

  if not found then raise exception 'application_not_editable'; end if;
end;
$$;

revoke all on function public.decide_company(uuid, public.company_decision) from public;
revoke all on function public.update_application_draft(uuid, text, text) from public;
grant execute on function public.decide_company(uuid, public.company_decision) to authenticated;
grant execute on function public.update_application_draft(uuid, text, text) to authenticated;
