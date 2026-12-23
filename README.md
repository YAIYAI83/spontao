# Spontao

Spontao aide à préparer des candidatures spontanées en France : alternance,
stage ou premier emploi. La personne choisit les entreprises, relit chaque
message et approuve l'envoi, qui part de son propre compte Gmail.

*Spontao helps job seekers in France find employers, locate a published or
verified recruitment address, and send reviewed applications from their own
Gmail account (`gmail.send` scope only).*

## Contenu

| Dossier | Rôle |
|---|---|
| `site/` | Site et espace candidat (Astro) |
| `mobile/` | Application mobile (Expo) |
| `supabase/functions/` | Fonctions serveur : entreprises, adresses, lettres, envois |
| `supabase/migrations/` | Schéma PostgreSQL, règles d'accès par ligne, plafonds d'envoi |
| `supabase/tests/` | Tests métier et tests SQL dans PostgreSQL embarqué (PGlite) |
| `vps/verificateur-smtp/` | Service de vérification d'adresses par SMTP |

## Principes

- aucune entreprise, adresse ou réponse inventée ;
- une adresse n'est dite « vérifiée » que si elle l'a été ;
- aucune lecture de la boîte Gmail ;
- plafonds d'envoi tenus en base, pas dans le navigateur.

## Démarrer

Node.js 22 ou plus récent.

```sh
cd site
npm ci
npm run verif    # polices, contrastes, tests et construction
npm run apercu
```

Sans projet Supabase, l'interface s'ouvre mais ne transmet rien. Pour le
brancher : copier `site/.env.example` vers `site/.env`, appliquer les
migrations, puis remplacer partout :

- `votreprojetsupabasee` par la référence de ton projet Supabase ;
- `spontao.example` par ton domaine ;
- `192.0.2.10` par l'adresse IP du serveur de vérification SMTP ;
- les mentions entre crochets des pages légales par tes informations.

Les clés secrètes restent côté serveur, jamais dans `site/.env` ni dans le dépôt.

## Sources de données

Recherche d'Entreprises (DINUM), geo.api.gouv.fr, Wikidata, OpenStreetMap
(© les contributeurs d'OpenStreetMap, ODbL). Voir `supabase/SOURCES.md`.

## Origine et état

Ce dépôt est une copie publique d'un projet développé en privé : l'historique
et les documents internes n'y figurent pas. Les noms, adresses et numéros des
tests sont fictifs ou remplacés. Projet jeune, en préparation de bêta.

## Contribuer

Ouvre une issue pour un défaut ou une proposition. Lance `npm run verif` avant
une pull request, et ne mets jamais de donnée personnelle réelle dans les tests.

## Licence

Code sous [licence MIT](./LICENSE). Les polices gardent leur licence SIL Open
Font License. Le nom Spontao et son logo ne sont pas couverts.
