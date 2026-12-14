# Bot Discord GDSP

Le bot expose deux commandes dans le serveur Discord configuré :

- `/site-sync` crée ou met à jour les salons à partir des événements publics du site ;
- `/site-config` règle directement dans Discord les événements, les informations et la présentation à synchroniser.

Les commandes sont limitées aux membres ayant la permission Discord **Gérer les salons**. Le bot n’a pas besoin de lire les messages ordinaires, ni de l’intention privilégiée « Message Content ».

## Réglages Discord

Utilise `/site-config afficher` pour voir la configuration courante. Les réglages se conservent sur l’ordinateur qui exécute le bot, dans `data/discord-bot-settings.json` (fichier ignoré par Git).

- `/site-config evenements type:Championnats` filtre par type. Choix : tous les événements, championnat, endurance, cup, open, fiesta, trackday ou archives.
- `/site-config contenu voiture:Non calendrier:Oui` active ou masque certaines informations. Options : briefing, voiture, format, calendrier et classement. Chaque option est facultative ; les autres réglages ne changent pas.
- `/site-config style couleur:Violet mise-en-page:Compacte` choisit une couleur (or GDSP, bleu, violet ou vert) et une mise en page (détaillée ou compacte).
- `/site-config reinitialiser` rétablit les réglages par défaut : tous les types, toutes les informations, or GDSP et mise en page détaillée.

Après une modification, relance `/site-sync` pour actualiser les fiches déjà présentes. Les catégories des événements non retenus par un nouveau filtre ne sont pas supprimées automatiquement.

## Ce que le bot publie

Pour chaque événement retenu, il crée une catégorie `🏁 <slug>` contenant :

- `#infos` : présentation, type, voiture, format et calendrier selon les options activées ;
- `#classement` : classement du site s’il est disponible, sinon un lien vers la page de l’événement. Si l’option classement est masquée, le salon indique que le réglage est désactivé.

Les messages du bot sont modifiés lors des synchronisations suivantes au lieu d’être republiés. Le bot ne supprime pas les salons ni les catégories, pour éviter toute perte de contenu.

## Installation et configuration

1. Dans le [portail développeur Discord](https://discord.com/developers/applications), crée une application puis un bot. Copie le jeton du bot et garde-le secret.
2. Invite le bot dans le serveur cible avec les scopes `bot` et `applications.commands`. Accorde-lui `Manage Channels`, `View Channels`, `Send Messages`, `Embed Links` et `Read Message History`. L’intention **Message Content** n’est pas nécessaire.
3. Configure dans l’environnement du processus :
   - `DISCORD_BOT_TOKEN` : jeton privé du bot ;
   - `DISCORD_GUILD_ID` : identifiant du serveur (mode développeur Discord, puis clic droit sur le serveur → Copier l’identifiant) ;
   - `DISCORD_SITE_URL` : URL publique du site, sans slash final. Si elle est absente, `PUBLIC_SITE_URL` est utilisée.
4. Installe les dépendances (`npm ci`), puis démarre le bot dans un processus permanent séparé du site : `npm run start:discord` (les variables doivent être présentes dans l’environnement de ce processus).
5. Sur le serveur Discord, configure le contenu avec `/site-config`, puis lance `/site-sync`.

Pour un essai local, tu peux mettre les variables dans `.env` (fichier ignoré par Git), puis démarrer avec `node --env-file=.env tools/discord-bot.js` (Node 20.12+). Ne place jamais le jeton dans un commit, une capture d’écran ou un message public. Le bot n’a pas besoin d’accès à la base de données : il passe par l’API publique du site.
