# Outils du PC serveur partagés par GDSP Race Control

L'ancien onglet « Serveurs CM » (édition, sauvegarde et restauration des
préréglages Content Manager, lancement `SERVER_00` / `SERVER_01`) a été retiré. Ce
dossier garde ce dont GDSP Race Control se sert. Le moteur (événements, lancement,
course 2, partage des mods) est dans `tools/race-control-engine`.

| Fichier | Rôle |
| --- | --- |
| `presets.js` | Lecture seule des préréglages CM, pour en reprendre nom, ports et mots de passe |
| `inventory.js` | Voitures, skins et circuits installés (dossiers sans lien symbolique) |
| `process-identity.js`, `process-state.js`, `windows-adapter.js` | Reconnaître, lancer et arrêter les `acServer.exe` de CM1 et CM2 |
| `windows-safety.js` | Vérifie que CM est fermé et les serveurs arrêtés avant de toucher aux mods |
| `race-results.js`, `race2-grid.js`, `entry-list.js` | Résultat de la course 1 et grille de la course 2 |
| `csp-welcome.js`, `ini.js` | Message d'accueil avec options CSP, circuit encodé par CSP |
| `disk-space.js` | Place libre de chaque disque et ce que GDSP y range (`GET /api/server-manager/disks`) |
| `audit.js` | Journal des opérations (`audit.jsonl` dans le dossier privé) |
| `mods/` | Envoi, extraction, installation, remplacement et archives des mods |

## Sécurité

- Toutes les routes `/api/server-manager/*` exigent une session administrateur (et
  le nonce CSRF en écriture). Aucun chemin ne vient du navigateur.
- `GDSP_CM_CONTROL_ENABLED=1` autorise démarrage et arrêt ; `GDSP_CM_WRITES_ENABLED=1`
  autorise l'installation de mods. Les deux sont à 0 par défaut et demandent Windows.
- Un processus dont l'exécutable, les chemins ou la date de création sont ambigus
  n'est jamais arrêté.

## Mods

1. Une archive arrive par l'onglet Mods (morceaux de 4 Mio, reprise possible) ou est
   déposée dans `GDSP_CM_IMPORT_ROOT` (par défaut `gdsp-cm-imports` à côté de `server`).
2. L'extraction n'écrit que dans ce dossier. Les .zip jusqu'à 1 Gio sont lus par le
   site ; les autres, les .rar et les .7z passent par WinRAR 7.23 ou plus.
3. L'installation se fait CM fermé et serveurs arrêtés, sur le disque le plus libre parmi
   les dossiers `content` connus (`modStorageRoots()` : gestion CM et `AC_CONTENT_ROOTS`).
   Hors du dossier principal, une jonction Windows y est créée vers le mod, car AC, CM et
   acServer ne lisent que lui (`mods/mod-disks.js`). Un remplacement
   garde l'ancienne version dans le dossier privé et s'annule depuis l'historique.
