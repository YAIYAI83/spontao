# Vérificateur SMTP (VPS)

Petit service HTTP qui demande au serveur de messagerie d’une entreprise si une
adresse existe, **sans jamais envoyer de message**. Il tourne dans Docker sur le
VPS (`192.0.2.10`, PTR `verif.spontao.example`), derrière Caddy.

État au 1er octobre 2026 : **code seulement**. Rien n’est déployé, aucun serveur
de messagerie réel n’a été contacté, l’identité de l’IP (PTR, FCrDNS, listes
noires) n’a pas été mesurée. Les tests utilisent un faux serveur SMTP local.

## Pourquoi un VPS

Les fonctions Supabase (Edge) n’ont pas le droit d’ouvrir une connexion
sortante vers les ports 25 et 587. Or seul le port 25 permet de parler au
serveur d’un domaine. Les fonctions appellent donc ce service en HTTPS
(`supabase/functions/_shared/verification-smtp.mjs`), et c’est lui qui
dialogue en SMTP. Le port 25 sortant du VPS est ouvert.

## Ce qu’il fait

Pour une demande `{ domaine, adresses }` (quatre adresses au plus, toutes du
domaine) :

1. résout les MX du domaine et garde les deux premiers par priorité ;
2. résout l’IPv4 de chaque MX et **refuse la demande** si l’une pointe vers un
   réseau privé, local ou réservé : le service ne doit jamais servir à sonder
   le réseau interne. La connexion se fait ensuite vers cette IP vérifiée, et
   toujours sur le port 25 ;
3. applique les limites de débit (ci-dessous) ;
4. ouvre une session SMTP : bannière, `EHLO` (repli sur `HELO`), `STARTTLS` si
   le serveur le propose, `MAIL FROM:<>`, puis `RCPT TO` d’une adresse tirée au
   hasard, puis de chaque adresse demandée, `RSET`, `QUIT` ;
5. conclut pour chaque adresse.

Le MX suivant n’est essayé que si le précédent ne répond pas (connexion
refusée, silence). Une réponse SMTP, même un refus, est la réponse du domaine.

### Conclusions

| Conclusion | Sens |
|---|---|
| `valide` | le serveur a **refusé** l’adresse aléatoire et **accepté** celle-ci |
| `invalide` | refus explicite du destinataire (5.1.1, 5.1.10, 5.4.1 de Microsoft 365, « user unknown »…) ; le texte seul ne compte que sans code enrichi ou sous 5.1.x : un 5.7.x (SPF, règle locale) reste `inconnu`, même préfixé de « Recipient address rejected » |
| `catch_all` | le serveur accepte aussi l’adresse aléatoire : son « oui » ne prouve rien |
| `inconnu` | tout le reste : greylisting, refus temporaire, blocage, panne, délai |

Un `valide` reste un avis du serveur au moment du `RCPT TO`. Certains serveurs
acceptent puis renvoient le message plus tard. La correspondance entre ces
conclusions et le statut `valid` de la base (seul statut qui vaut « vérifié »)
reste à décider. Rien n’est branché sur `discover-contact` ici.

## Ce qu’il ne fait jamais

- **Aucune commande `DATA` ni `BDAT`** : un garde-fou dans `smtp.mjs`
  (`verifierCommande`) lève une erreur avant toute écriture de ce genre, et les
  tests vérifient qu’un serveur scripté ne la reçoit jamais. Aucun message
  n’est transmis.
- Pas de `VRFY` ni d’`EXPN`.
- Pas de nouvel essai après un greylisting, pas de rotation d’IP ni de nom
  HELO, pas de contournement d’un blocage : un refus pour liste noire arrête la
  session (`bloque: true`).
- Aucune adresse dans les journaux. Une ligne par demande : domaine, nombre
  d’adresses, comptes par conclusion, blocage, statut HTTP, durée.
- Rien n’est écrit sur disque ; les adresses ne vivent que le temps de la
  demande.
- Aucune adresse personnelle dans `MAIL FROM` : l’expéditeur est vide (`<>`)
  par défaut.

## API

`POST /verifier` avec `Authorization: Bearer <VERIF_SECRET>` :

```json
{ "domaine": "exemple.fr", "adresses": ["recrutement@exemple.fr"] }
```

Réponse `200` :

```json
{
  "domaine": "exemple.fr",
  "fournisseur": "google",
  "catchAll": false,
  "joignable": true,
  "resultats": [{ "email": "recrutement@exemple.fr", "conclusion": "valide" }],
  "bloque": false
}
```

`fournisseur` : `google`, `microsoft`, `ovh`, `ionos`, `gandi`, `orange` ou
`autre`, d’après le nom du premier MX.

| Statut | `erreur` | Cause |
|---|---|---|
| 400 | `corps_illisible`, `json_invalide`, `domaine_invalide`, `adresses_invalides`, `adresse_invalide`, `adresse_hors_domaine`, `mx_interdit` | demande refusée |
| 401 | `non_autorise` | secret absent ou faux (comparaison à temps constant) |
| 413 | `corps_trop_gros` | corps au-delà de 2 Ko |
| 422 | `sans_mx` | domaine sans MX utilisable |
| 429 | `trop_tot` | limite de débit, en-tête `Retry-After` en secondes |
| 503 | `dns_indisponible` | résolution DNS en échec |
| 504 | `delai` | plus de 55 s pour la demande entière |

`GET /sante` répond `200 ok`.

## Limites

| Limite | Valeur |
|---|---|
| Adresses par demande | 4 |
| Corps de la demande | 2 Ko |
| Durée d’une demande | 55 s au total (bannière attendue jusqu’à 30 s) depuis son arrivée, 10 s par étape SMTP ; 10 s pour recevoir en-têtes et corps |
| Réponse SMTP | 1 000 octets par ligne, 64 lignes et 8 Ko par réponse ; au-delà, session close (`reponse_trop_longue`) |
| Écart entre deux sessions SMTP | 30 s : Hostinger n’admet que 5 connexions par minute sur le port 25 et ignore les suivantes en silence (mesuré le 01/10) |
| MX essayés par session | 2 (chaque essai est une connexion) |
| Pause après une session sans réponse | 2 min pour toutes les sessions : le plus probable est notre propre bridage |
| Écart vers une même infrastructure | 30 s : même hébergeur connu ; sinon même domaine de MX (`pphosted.com`, `iphmx.com`…) ou même IP jointe |
| Sessions par 24 h glissantes | 300 |

Pourquoi : l’IP du VPS est la seule dont nous disposons. Trop de sessions et
elle rejoint les listes noires, ce qui rendrait le service inutile et pourrait
gêner le reste du VPS. Les compteurs vivent en mémoire : un redémarrage les
remet à zéro.

## Variables d’environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `VERIF_SECRET` | — | **obligatoire**, 32 caractères au moins ; le service refuse de démarrer sans |
| `HELO_NAME` | `verif.spontao.example` | nom annoncé ; doit être le PTR de l’IP |
| `MAIL_FROM` | vide (`<>`) | si renseigné : une boîte de l’exploitant, sur un domaine dont le SPF autorise l’IP du VPS ; jamais l’adresse d’un candidat |
| `PORT` | `8787` | port HTTP dans le conteneur |
| `IP_PUBLIQUE` | — | sonde seulement : IPv4 publique du VPS |

Générer le secret sur le VPS, sans le copier ailleurs que dans les secrets des
fonctions Supabase :

```sh
install -d -m 700 /etc/spontao
printf 'VERIF_SECRET=%s\n' "$(openssl rand -base64 48 | tr -d '\n')" > /etc/spontao/verificateur-smtp.env
chmod 600 /etc/spontao/verificateur-smtp.env
```

## Construction et lancement

Depuis ce dossier, sur le VPS :

```sh
docker build -t spontao-verificateur-smtp .
docker run -d --name verificateur-smtp --restart unless-stopped \
  -p 127.0.0.1:8787:8787 \
  --env-file /etc/spontao/verificateur-smtp.env \
  -e HELO_NAME=verif.spontao.example \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 128m --pids-limit 64 \
  spontao-verificateur-smtp
```

Le port n’est publié que sur `127.0.0.1` : seul Caddy, sur l’hôte, le joint et
porte le HTTPS. Exemple, une fois le nom choisi :

```
verif.<domaine-à-choisir> {
	reverse_proxy 127.0.0.1:8787
}
```

Côté Supabase, deux secrets serveur : l’URL HTTPS du service et
`VERIF_SECRET`. Jamais dans `site/.env`, le navigateur ou une URL.

## Sonde de faisabilité

À lancer une fois, avant d’ouvrir le service, sur 20 à 50 domaines d’entreprises
visées. Pour chaque domaine, une seule adresse tirée au hasard est sondée ;
aucune adresse de personne. Un domaine toutes les 30 s, deux minutes après un
domaine muet.

```sh
docker run --rm -e IP_PUBLIQUE=192.0.2.10 \
  -v "$PWD/domaines.txt:/app/domaines.txt:ro" \
  spontao-verificateur-smtp node sonde.mjs --fichier domaines.txt > sonde.md
```

Le rapport Markdown donne :

- le PTR de l’IP, la résolution inverse confirmée (FCrDNS) et la concordance
  avec `HELO_NAME` ;
- la présence sur `zen.spamhaus.org`, `b.barracudacentral.org` et
  `bl.spamcop.net`. Spamhaus refuse les résolveurs publics (réponse
  `127.255.255.x`, notée « refus de répondre ») et Barracuda demande
  d’enregistrer le résolveur : un « indéterminé » n’est pas un « non listé » ;
- par hébergeur : domaines joignables, catch-all, greylisting, blocages ;
- par domaine : MX, étape d’arrêt et dernière réponse, sans aucune adresse.

Le rapport ne contient que des domaines d’entreprises et des réponses de
serveurs : il peut être conservé, mais ne doit pas être enrichi d’adresses.

## Tests

Depuis la racine du dépôt :

```sh
node --test supabase/tests/verificateur-smtp.test.mjs
```

Faux serveur SMTP sur `127.0.0.1`, DNS injecté, aucun accès réseau extérieur.
Le chemin `STARTTLS` y est simulé ; il a aussi été éprouvé une fois à la main
contre un faux serveur TLS local avec certificat auto-signé.

## Reste à faire avant usage réel

1. Déployer le conteneur et Caddy, choisir le nom d’hôte.
2. Lancer la sonde, lire PTR, FCrDNS et listes noires, et décider sur mesure.
3. Brancher le client Edge dans la chaîne des contacts et décider comment un
   `valide` SMTP s’inscrit en base.
