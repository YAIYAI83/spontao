# Vérificateur SMTP de Spontao. Aucune dépendance npm.
FROM node:24-alpine

WORKDIR /app
# Fichiers à root, en lecture seule pour le processus : il ne peut pas se réécrire.
COPY classement.mjs limiteur.mjs smtp.mjs serveur.mjs sonde.mjs ./

ENV NODE_ENV=production \
    PORT=8787

# Utilisateur non privilégié fourni par l'image officielle.
USER node

EXPOSE 8787

HEALTHCHECK --interval=60s --timeout=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8787/sante || exit 1

CMD ["node", "serveur.mjs"]
