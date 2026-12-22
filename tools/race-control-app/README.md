# GDSP Race Control pour Windows

Appli de bureau qui ouvre la page GDSP Race Control du site dans sa propre
fenêtre, avec son icône dans la barre des tâches et dans la zone de
notification. Elle ne contient aucune logique serveur : le moteur (événements,
lancement de CM1/CM2, journal) tourne dans le site, sur le PC des serveurs.

- **Installation** : télécharge `GDSP-Race-Control-x.y.z.exe` depuis la page
  *Releases* du dépôt (version « GDSP Race Control pour Windows »). C'est un
  exécutable portable : pas d'installation, on le lance où on veut.
- **Premier lancement** : l'appli demande l'adresse du site
  (`https://gdsp.duckdns.org` par défaut), puis on se connecte avec
  l'identifiant admin du site. La connexion reste mémorisée.
- **https obligatoire** : le cookie admin n'est accepté qu'en https (ou en
  `http://localhost` sur le PC serveur lui-même). Depuis un autre PC du réseau
  local, utiliser l'adresse https du site, pas l'adresse IP du PC serveur.
- **Fermer** la fenêtre la range dans la zone de notification ; *Fichier →
  Quitter* (ou clic droit sur l'icône) ferme l'appli.

## Construction

Faite par GitHub Actions (`.github/workflows/race-control-app.yml`) sur
Windows, à chaque changement de ce dossier sur `main` ou à la demande.
L'exe est publié dans la version `race-control-app-v<version>` du dépôt.
Pour une nouvelle version, augmenter `version` dans `package.json`.

En local (Windows) : `npm install` puis `npm run dist` → `dist/`.
