-- Relance d'une recherche restée en cours, et fin d'une course entre deux
-- lancements.
--
-- Le défaut réparé ici, de la même famille que l'envoi incertain : un état sans
-- sortie. `search-companies` refusait tout statut autre que `draft` ou `failed`
-- (`search_not_restartable`). Or la fonction met la recherche à `running` avant
-- d'appeler le registre, et ne la remet à `failed` que dans son bloc `catch`. Si
-- l'exécution est coupée net — délai maximal de la fonction, isolat recyclé —
-- ce `catch` ne tourne jamais. La recherche restait `running` pour toujours :
-- plus aucune relance possible, et l'écran annonçait « recherche en cours »
-- indéfiniment alors que plus rien ne tournait.
--
-- Deuxième défaut, dans le même geste : la vérification vivait en TypeScript,
-- séparée de la mise à `running`. Deux appels simultanés passaient donc tous
-- deux la vérification, puis écrivaient tous deux les mêmes entreprises — et se
-- heurtaient aux contraintes d'unicité `(search_id, rank)`. La décision et la
-- transition sont désormais une seule opération, sous verrou de ligne.
--
-- Pourquoi une relance est sans danger ici, contrairement à un envoi : elle
-- n'écrit aucun courriel et ne consomme aucun crédit. Elle efface et réécrit
-- `search_companies` — donc les contacts et brouillons liés — mais une
-- recherche `ready` n'est jamais relançable, et une recherche `running` n'a
-- jamais rien produit sur quoi travailler. Rien d'acquis n'est donc perdu.

create or replace function public.begin_search_run(
  _search_id uuid,
  _stale_after interval
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  requesting_user uuid := auth.uid();
  ligne public.searches%rowtype;
begin
  if requesting_user is null then raise exception 'authentication_required'; end if;

  -- Obligatoire, et planchérisé. Une recherche légitime lit quatre pages du
  -- registre : quelques dizaines de secondes. Cinq minutes dépassent largement
  -- toute exécution réelle, sans pour autant permettre de couper l'herbe sous
  -- le pied d'une recherche qui avance.
  if _stale_after is null or _stale_after < interval '5 minutes' then
    raise exception 'stale_delay_too_short';
  end if;

  select * into ligne from public.searches
   where id = _search_id and user_id = requesting_user
   for update;
  if ligne.id is null then raise exception 'search_not_found'; end if;

  -- Une recherche aboutie ou archivée ne se relance pas : les contacts vérifiés
  -- et les messages relus qui en découlent seraient effacés par la réécriture.
  if ligne.status in ('ready', 'archived') then
    raise exception 'search_not_restartable';
  end if;

  -- `started_at` nul alors que le statut est `running` est un état incohérent
  -- qu'aucun chemin ne produit. Le traiter comme récupérable plutôt que comme
  -- bloqué : créer un nouveau cul-de-sac en réparant celui-ci serait absurde.
  if ligne.status = 'running'
     and ligne.started_at is not null
     and ligne.started_at > now() - _stale_after then
    raise exception 'search_already_running';
  end if;

  update public.searches
     set status = 'running',
         started_at = now(),
         completed_at = null,
         failure_reason = null
   where id = _search_id;
end;
$$;

comment on function public.begin_search_run(uuid, interval) is
  'Ouvre une exécution de recherche : vérifie et bascule à « running » en une seule opération verrouillée. Relance une recherche restée en cours au-delà du délai fourni, refuse une recherche aboutie, archivée ou réellement en train de tourner.';

revoke all on function public.begin_search_run(uuid, interval) from public;
grant execute on function public.begin_search_run(uuid, interval) to authenticated;
