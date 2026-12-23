-- Fermeture des dernières portes laissées ouvertes par défaut.
--
-- PostgreSQL accorde EXECUTE à `public` sur toute fonction nouvellement créée.
-- Le projet révoque systématiquement ce droit sur ses fonctions `security
-- definer`, puis n'octroie qu'au rôle qui en a besoin. Deux fonctions de
-- déclencheur avaient échappé à la règle : elles ne sont jamais censées être
-- appelées directement, mais laisser un droit d'exécution sur une fonction
-- `security definer` est exactement le genre d'oubli qu'on ne retrouve plus.

-- Fonction de déclencheur, et `security definer` : elle porte l'invariant du
-- plafond quotidien. Appelée hors déclencheur elle échouerait, mais on ne laisse
-- pas un droit d'exécution traîner sur une fonction qui tourne avec les
-- privilèges du propriétaire.
revoke all on function public.enforce_daily_send_limit() from public;

-- Même raisonnement, sans le `security definer` : un déclencheur n'a pas à être
-- appelable, et la règle vaut mieux uniforme qu'appliquée au cas par cas.
revoke all on function public.set_updated_at() from public;

-- ────────────────────────────────────────────────────────────────────────────
-- Ce qui est volontaire et ne doit pas être « corrigé ».
-- ────────────────────────────────────────────────────────────────────────────
-- `public.gmail_oauth_states` a RLS activé et AUCUNE politique. Ce n'est pas un
-- oubli : sans politique, RLS refuse tout au navigateur, et c'est exactement ce
-- qu'on veut. Ces lignes portent l'état et le vérifieur PKCE d'un échange OAuth
-- en cours ; seules les fonctions serveur `create_gmail_oauth_state` et
-- `consume_gmail_oauth_state`, révoquées de `public` et octroyées au seul rôle
-- serveur, y touchent. Ajouter une politique de lecture ici ouvrirait le vol
-- d'état OAuth.
comment on table public.gmail_oauth_states is
  'RLS activé sans aucune politique : refus total au navigateur, par conception. Seules les fonctions serveur y accèdent. N''ajouter aucune politique.';

comment on function public.export_my_data() is
  'Portabilité : renvoie les données du compte appelant. Ne fait jamais sortir le jeton Gmail ni l''identifiant de son secret Vault.';

comment on function public.delete_my_account() is
  'Effacement : oublie la connexion Gmail (donc le secret Vault) AVANT de supprimer le compte, sinon l''identifiant du secret est perdu par cascade et le jeton reste dans Vault. Refuse si un envoi est en cours.';
