-- Épreuve d'isolation entre deux vrais comptes, à lancer dans l'éditeur SQL.
--
-- Prend les deux comptes les plus récents de auth.users, se fait passer pour
-- chacun (rôle authenticated + identifiant dans les claims), écrit comme A puis
-- tente de lire, modifier, effacer et détourner comme B. Tout se déroule dans
-- un seul bloc qui se termine par une exception : PostgreSQL annule donc
-- chaque écriture, et le message de l'exception porte le résultat.
-- Rien ne reste en base.
do $$
declare
  a uuid;
  b uuid;
  pa uuid;
  sa uuid;
  co uuid;
  sc uuid;
  n integer;
  export_b text;
  echecs text[] := '{}';
  reussites integer := 0;
begin
  select id into b from auth.users order by created_at desc limit 1;
  select id into a from auth.users order by created_at desc offset 1 limit 1;
  if a is null or b is null or a = b then
    raise exception 'RESULTAT: il faut deux comptes distincts';
  end if;

  -- — Compte A : écrit son profil et sa recherche, par les politiques RLS. —
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);

  insert into public.candidate_profiles
    (user_id, cv_path, cv_original_name, contract, target_role, city, radius_km, available_from, adult_confirmed)
  values
    (a, a::text || '/test.pdf', 'test.pdf', 'stage', 'commercial', 'Lyon', 25, current_date, true)
  returning id into pa;
  insert into public.searches (user_id, candidate_profile_id) values (a, pa) returning id into sa;
  reussites := reussites + 2;

  -- A ne peut pas écrire au nom de B.
  begin
    insert into public.candidate_profiles
      (user_id, cv_path, cv_original_name, contract, target_role, city, radius_km, available_from, adult_confirmed)
    values
      (b, b::text || '/x.pdf', 'x.pdf', 'stage', 'commercial', 'Lyon', 25, current_date, true);
    echecs := echecs || 'A a créé un profil au nom de B';
  exception when insufficient_privilege then reussites := reussites + 1;
  end;

  -- A dépose un CV dans son dossier, pas dans celui de B.
  insert into storage.objects (bucket_id, name) values ('cvs', a::text || '/test.pdf');
  reussites := reussites + 1;
  begin
    insert into storage.objects (bucket_id, name) values ('cvs', b::text || '/intrus.pdf');
    echecs := echecs || 'A a déposé un fichier dans le dossier CV de B';
  exception when insufficient_privilege then reussites := reussites + 1;
  end;

  -- — Côté serveur : une entreprise trouvée et un pack, pour A. —
  perform set_config('role', 'postgres', true);
  insert into public.companies (siren, name, source_url, source_checked_at)
    values ('999999999', 'Entreprise de test', 'https://recherche-entreprises.api.gouv.fr/', now())
    returning id into co;
  insert into public.search_companies (search_id, company_id, relevance_reason, rank)
    values (sa, co, 'test', 1) returning id into sc;
  insert into public.pack_entitlements (user_id, credits_total, expires_at)
    values (a, 10, now() + interval '60 days');

  -- — Compte B : ne doit rien voir, rien modifier, rien détourner de A. —
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);

  select count(*) into n from public.candidate_profiles where user_id = a;
  if n > 0 then echecs := echecs || 'B lit le profil de A'; else reussites := reussites + 1; end if;
  select count(*) into n from public.searches where user_id = a;
  if n > 0 then echecs := echecs || 'B lit la recherche de A'; else reussites := reussites + 1; end if;
  select count(*) into n from public.search_companies where search_id = sa;
  if n > 0 then echecs := echecs || 'B lit les entreprises de la recherche de A'; else reussites := reussites + 1; end if;
  select count(*) into n from public.companies where id = co;
  if n > 0 then echecs := echecs || 'B lit une entreprise liée seulement à A'; else reussites := reussites + 1; end if;
  select count(*) into n from public.pack_entitlements where user_id = a;
  if n > 0 then echecs := echecs || 'B lit le pack de A'; else reussites := reussites + 1; end if;
  select count(*) into n from storage.objects where bucket_id = 'cvs' and name like a::text || '/%';
  if n > 0 then echecs := echecs || 'B voit le CV de A'; else reussites := reussites + 1; end if;

  update public.candidate_profiles set city = 'Piraté' where id = pa;
  get diagnostics n = row_count;
  if n > 0 then echecs := echecs || 'B modifie le profil de A'; else reussites := reussites + 1; end if;
  delete from public.candidate_profiles where id = pa;
  get diagnostics n = row_count;
  if n > 0 then echecs := echecs || 'B efface le profil de A'; else reussites := reussites + 1; end if;
  -- Supabase refuse tout effacement SQL direct dans le stockage (déclencheur
  -- storage.protect_delete) ; par l'API Storage, la politique cvs_delete_own
  -- s'applique. Les deux issues valent refus, seule une ligne effacée échoue.
  begin
    delete from storage.objects where bucket_id = 'cvs' and name = a::text || '/test.pdf';
    get diagnostics n = row_count;
    if n > 0 then echecs := echecs || 'B efface le CV de A'; else reussites := reussites + 1; end if;
  exception when insufficient_privilege then reussites := reussites + 1;
  end;

  begin
    insert into public.searches (user_id, candidate_profile_id) values (b, pa);
    echecs := echecs || 'B lance une recherche sur le profil de A';
  exception when insufficient_privilege then reussites := reussites + 1;
  end;

  begin
    perform public.decide_company(sc, 'removed');
    echecs := echecs || 'B décide à la place de A sur une entreprise';
  exception when others then reussites := reussites + 1;
  end;

  select public.export_my_data()::text into export_b;
  if position(pa::text in export_b) > 0 or position(a::text in export_b) > 0 then
    echecs := echecs || 'l''export de B contient des données de A';
  else reussites := reussites + 1;
  end if;

  -- — Compte A : voit bien ce qui est à lui (sinon l'épreuve ne prouverait rien). —
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  select count(*) into n from public.candidate_profiles where id = pa and city = 'Lyon';
  if n = 1 then reussites := reussites + 1; else echecs := echecs || 'A ne voit plus son profil intact'; end if;
  select count(*) into n from public.search_companies where id = sc;
  if n = 1 then reussites := reussites + 1; else echecs := echecs || 'A ne voit pas ses entreprises'; end if;
  select count(*) into n from public.pack_entitlements where user_id = a;
  if n = 1 then reussites := reussites + 1; else echecs := echecs || 'A ne voit pas son pack'; end if;

  perform set_config('role', 'postgres', true);
  raise exception 'RESULTAT: % contrôles réussis, % échec(s)%', reussites, cardinality(echecs),
    case when cardinality(echecs) > 0 then ' : ' || array_to_string(echecs, ' ; ') else '' end;
end $$;
