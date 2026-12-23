-- À exécuter uniquement APRÈS la migration 024, dans l'éditeur SQL privé.
-- Paiements ponctuels confirmés et crédités, pas les packs internes.
-- Ce rapport opérationnel n'est pas une comptabilité : les intentions sont
-- supprimées avec le compte ; comparer les montants à Stripe, qui reste la
-- source financière. Aucun compte ni identifiant Stripe n'est retourné.
select date_trunc('week', timezone('Europe/Paris', paid_at))::date as semaine,
       count(*)::integer as achats_confirmes_et_credites,
       sum(amount_cents)::integer as total_brut_centimes_eur
from public.stripe_checkout_intents
where paid_at is not null
  and pack_entitlement_id is not null
group by 1
order by 1 desc;
