# Sources externes retenues

Vérification du 20 septembre 2026.

## Entreprises françaises

L’API Recherche d’Entreprises de la DINUM est retenue pour la découverte. Elle
est ouverte, alimente l’Annuaire des Entreprises et agrège notamment Sirene et le
RNE. Le connecteur limite volontairement chaque page à 25 résultats et ne demande
que les structures actives.

- Présentation officielle : https://annuaire-entreprises.data.gouv.fr/donnees/api-entreprises
- Fiche data.gouv.fr : https://www.data.gouv.fr/dataservices/api-recherche-dentreprises
- Code et exemples officiels : https://github.com/annuaire-entreprises-data-gouv-fr/search-api

La fiche data.gouv.fr annonce une limite de 7 appels par seconde et précise que
l’API sert à rechercher une entreprise, pas à reproduire l’intégralité de Sirene.
Spontaneo devra donc journaliser l’URL source et la date de consultation au lieu
de présenter les résultats comme une base propriétaire exhaustive.

Le rayon est calculé à partir des centres de communes et des codes postaux du
référentiel officiel `geo.api.gouv.fr`, jamais à partir d’une liste fournie par
le navigateur.

- Documentation officielle : https://geo.api.gouv.fr/decoupage-administratif/communes

## Contacts professionnels

Hunter est retenu comme fournisseur envisagé, derrière une fonction serveur.
Le navigateur ne reçoit jamais la clé API.

- Documentation V2 : https://hunter.io/api-documentation
- Tarification des appels : https://help.hunter.io/en/articles/1970956-hunter-api

Le flux prévu est : résolution du domaine, recherche de contacts, puis
vérification de l’adresse juste avant la préparation du message. Une adresse
peut être recherchée à partir du nom d’entreprise quand le domaine est inconnu.
Cette première recherche ne vaut jamais vérification : chaque adresse retenue
passe ensuite par Email Verifier, et seul le statut `valid` devient `verified`.
`accept_all` ou `unknown` ne doit jamais être affichée comme « vérifiée ».
Le connecteur n’est pas activé tant qu’une clé et un plafond mensuel de crédits
ne sont pas fournis.

Le 20 septembre 2026, l’authentification par en-tête `X-API-KEY` a été vérifiée
avec la clé de test officielle. La clé ne figure donc jamais dans l’URL. Le
connecteur traite le code `202` comme une vérification encore en cours et le code
`451` comme une interdiction de poursuivre le traitement de l’adresse.

## Wikidata (site officiel)

Ajout du 9 octobre 2026. Le service de requêtes de Wikidata
(`query.wikidata.org/sparql`) donne le site officiel (P856) de l’élément qui
porte le SIREN (P1616). Les données sont sous licence CC0 : elles peuvent être
gardées et montrées sans condition. Avec `ADRESSES_PREUVES=wikidata`, ce lien
vaut preuve du site, y compris quand c’est le site du groupe
(`_shared/preuve-site.mjs`) ; l’adresse reste lue sur le site lui-même.

- Service : https://query.wikidata.org/
- Politique des agents : https://meta.wikimedia.org/wiki/User-Agent_policy
- Limites d’usage : https://www.mediawiki.org/wiki/Wikidata_Query_Service/User_Manual#Query_limits

Règles d’intégration (`_shared/sources-ouvertes.mjs`) : agent `SpontaoBot/1.0`
avec l’adresse de la page `/robot`, jamais un agent de navigateur ; une requête
par SIREN, gardée en mémoire un jour (dix minutes après une panne) ; un refus de
débit (429, 503) suspend toute requête pendant la durée annoncée, dix minutes au
plus ; requête ancrée sur le SIREN, sans parcours de toute la base (une version
qui calculait les variantes d’URL dans la requête dépassait le délai de 60 s du
service, mesure du 9 octobre).

## Envoi Gmail

La portée retenue est uniquement
`https://www.googleapis.com/auth/gmail.send`. Elle permet d’envoyer au nom du
candidat mais ne donne pas accès à la lecture de sa boîte. Google exige un
message MIME conforme à RFC 2822, encodé en base64url dans le champ `raw` de
`users.messages.send`.

- Guide officiel : https://developers.google.com/workspace/gmail/api/guides/sending
- Méthode et portées : https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send
- Flux OAuth côté serveur : https://developers.google.com/workspace/gmail/api/auth/web-server

Les jetons de rafraîchissement devront être chiffrés côté serveur. Ils ne seront
jamais retournés au navigateur ni écrits dans les journaux.
