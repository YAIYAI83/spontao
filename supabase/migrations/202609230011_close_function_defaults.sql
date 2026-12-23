-- Fermeture des fonctions aux rôles clients.
--
-- Supabase accorde EXECUTE à anon et à authenticated, nommément, sur toute
-- fonction créée dans le schéma public (privilèges par défaut du projet). Les
-- `revoke all ... from public` des migrations précédentes ne retiraient que le
-- droit du pseudo-rôle public, pas ces octrois nominatifs. Mesuré le
-- 23 septembre 2026 sur le projet réel : les 23 fonctions, dont
-- read_gmail_refresh_token, claim_delivery_job et consume_gmail_oauth_state,
-- étaient appelables par un visiteur anonyme muni de la clé publique.

-- 1. Les fonctions à venir naissent fermées : un oubli de revoke ne rouvre plus
--    rien.
alter default privileges in schema public
  revoke execute on functions from public, anon, authenticated;

-- 2. Toutes les fonctions existantes sont fermées aux rôles clients.
--    service_role garde ses droits ; les déclencheurs n'en ont pas besoin, le
--    droit EXECUTE n'étant pas contrôlé quand un déclencheur se déclenche.
revoke execute on all functions in schema public from public, anon, authenticated;

-- 3. Liste blanche du navigateur connecté, et rien d'autre. anon n'en reçoit
--    aucune : chacune de ces fonctions exige auth.uid().
grant execute on function public.approve_send_batch(uuid[]) to authenticated;
grant execute on function public.begin_search_run(uuid, interval) to authenticated;
grant execute on function public.decide_company(uuid, public.company_decision) to authenticated;
grant execute on function public.delete_my_account() to authenticated;
grant execute on function public.export_my_data() to authenticated;
grant execute on function public.interrupt_send_batch(uuid) to authenticated;
grant execute on function public.resolve_uncertain_send(uuid, boolean, interval) to authenticated;
grant execute on function public.resume_applications(uuid[]) to authenticated;
grant execute on function public.update_application_draft(uuid, text, text) to authenticated;
