# Bot Discord GDSP

Le bot expose `/site-sync` et `/site-config` dans le serveur configuré. Il utilise l’API publique du site et un navigateur Chromium sans interface pour exécuter **les générateurs PNG du site** : les fiches sont jointes aux messages Discord comme images, pas publiées comme liens.

## Organisation des salons

- **Événements en cours** : une catégorie par événement, avec exactement `#info` (affiche du site si elle existe, présentation, briefing, calendrier et voiture) et `#classement` (fiches PNG des courses et fiches de classement Pilotes / Joker / Équipes / Mérite disponibles).
- **Événements archivés** : une catégorie par année, avec seulement `#info` et `#classement`. Les événements et leurs fiches sont publiés dans l’ordre des dates, du plus ancien au plus récent ; les catégories annuelles séparent les années. Les fiches de course et de classement restent attachées dans Discord.
- **Historique Global** : un salon `#classement-global` reçoit une nouvelle fiche PNG chaque dimanche à midi, fuseau `DISCORD_TIMEZONE` (par défaut `Europe/Amsterdam`). Les anciennes publications restent en place.

L’ordinateur qui exécute le bot doit être allumé, réveillé et connecté à Internet à l’heure prévue. Si le bot a déjà publié une semaine auparavant et manque le dimanche, il effectue un rattrapage à son prochain démarrage. Au tout premier démarrage hors dimanche, il établit le point de départ et attend le dimanche suivant.

Le bot ne supprime pas les salons ou messages des anciennes synchronisations, pour éviter toute perte. Si d’anciennes catégories par événement avaient déjà été créées avant la nouvelle organisation annuelle des archives, elles restent en place : vérifie les nouvelles archives avant de supprimer manuellement les anciennes catégories.

## Réglages directement dans Discord

Les commandes sont réservées aux membres ayant la permission **Gérer les salons**. Utilise `/site-config afficher` pour voir les réglages actuels. Les choix sont enregistrés sur l’ordinateur du bot dans `data/discord-bot-settings.json` (fichier ignoré par Git).

- `/site-config evenements type:Championnats` : filtre tous les événements, un type, ou les archives.
- `/site-config contenu voiture:Non calendrier:Oui` : active ou masque briefing, voiture, format, calendrier et fiches de classement. Chaque option est facultative ; les autres réglages ne changent pas.
- `/site-config style couleur:Violet mise-en-page:Compacte` : couleur des encadrés et mise en page.
- `/site-config reinitialiser` : rétablit tous les réglages par défaut.

Après un réglage, relance `/site-sync` pour le site et les événements. La fiche Global hebdomadaire, elle, est publiée automatiquement.

## Installation et configuration

1. Dans le [portail développeur Discord](https://discord.com/developers/applications), crée une application puis un bot. Garde le jeton secret.
2. Invite le bot avec les scopes `bot` et `applications.commands`. Accorde-lui `Manage Channels`, `View Channels`, `Send Messages`, `Embed Links`, `Attach Files` et `Read Message History`. L’intention **Message Content** n’est pas nécessaire.
3. Configure `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID` et `DISCORD_SITE_URL` (ou `PUBLIC_SITE_URL`). `DISCORD_TIMEZONE` est facultatif.
4. Installe les dépendances (`npm ci`), puis télécharge une fois le navigateur de rendu : `npx playwright install chromium`.
5. Démarre le bot séparément du site : `npm run start:discord`. Pour un essai local avec `.env`, utilise `node --env-file=.env tools/discord-bot.js` (Node 20.12+).
6. Dans Discord, règle le contenu avec `/site-config`, puis lance `/site-sync`.

Le bot n’a pas besoin d’accès à la base de données. Ne place jamais son jeton dans un commit ou un message public.
