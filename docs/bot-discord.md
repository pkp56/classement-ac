# Bot Discord GDSP

Le bot ajoute une commande `/site-sync` au serveur configuré. Elle lit les événements publics de `/api/events`, puis crée ou met à jour, pour chaque événement, une catégorie `🏁 <slug>` contenant :

- `#infos` : présentation, type, voiture, format et calendrier lorsqu’ils sont renseignés sur le site ;
- `#classement` : classement publié par l’API lorsqu’il est disponible, avec un lien vers la page de l’événement.

La synchronisation met à jour le message du bot au lieu d’en republier un à chaque fois. Elle **ne supprime pas** les catégories ou salons, pour éviter toute perte de contenu. La commande est réservée aux membres ayant la permission Discord **Gérer les salons**.

## Installation et configuration

1. Dans le [portail développeur Discord](https://discord.com/developers/applications), crée une application puis un bot. Copie le jeton du bot et garde-le secret.
2. Invite le bot dans le serveur cible avec les scopes `bot` et `applications.commands`. Accorde-lui `Manage Channels`, `View Channels`, `Send Messages`, `Embed Links` et `Read Message History`. L’intention **Message Content** n’est pas nécessaire.
3. Configure dans l’environnement du processus :
   - `DISCORD_BOT_TOKEN` : jeton privé du bot ;
   - `DISCORD_GUILD_ID` : identifiant du serveur (active le mode développeur Discord, puis clic droit sur le serveur → Copier l’identifiant) ;
   - `DISCORD_SITE_URL` : URL publique du site, sans slash final. Si elle est absente, `PUBLIC_SITE_URL` est utilisée.
4. Installe les dépendances (`npm ci`), puis démarre le bot dans un processus permanent séparé du site : `npm run start:discord` (les variables doivent être présentes dans l’environnement de ce processus).
5. Dans le serveur Discord, utilise `/site-sync`. Au premier démarrage, le bot enregistre la commande dans le serveur configuré.

Pour un essai local, tu peux mettre les variables dans `.env` (fichier ignoré par Git), puis démarrer avec `node --env-file=.env tools/discord-bot.js` (Node 20.12+). Ne place jamais le jeton dans un commit, une capture d’écran ou un message public. Le bot n’a pas besoin d’accès à la base de données : il passe par l’API publique du site.
