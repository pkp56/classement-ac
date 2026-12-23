# GDSP Race Control (moteur)

Page : `/race-control/app.html` (lien depuis l'admin, onglet Race Control).
Plan complet : Claude Doc « GDSP Race Control : plan de la refonte ».

## Étape 1 (ce dossier)

- **Événements** (`events.js`) : circuit, variante, voitures et places, séances,
  météo et heure, règles, script Race Control, message d'accueil. Un fichier JSON
  par événement dans `data/race-control-engine/events/` (hors Git,
  `RC_ENGINE_DIR`).
- **Serveurs CM1 / CM2** (`profiles.js`) : nom, ports, mots de passe, plugin UDP
  du live timing. Bouton « Reprendre ports et mots de passe du preset CM » :
  lit `presets\SERVER_00` ou `SERVER_01` une fois. Fichier
  `data/race-control-engine/servers.json`. Les mots de passe ne sortent jamais
  par l'API ni dans l'aperçu.
- **Fichiers** (`build.js`) : `server_cfg.ini`, `entry_list.ini` et
  `welcome.txt` (message + options CSP, dont `[SCRIPT_1] SCRIPT=`) sont écrits
  entièrement, comme ACSM, dans `<serveur>\gdsp-race-control\cm1` ou `cm2`.
  Les presets Content Manager ne sont plus modifiés. Version CSP minimale :
  `TRACK=csp/<build>/../<circuit>`.
- **Contenu serveur** (`content.js`) : copie `data.acd` des voitures et
  `data/*.ini` du circuit vers `<serveur>\content`. Rien n'est supprimé.
- **Lancement** (`runner.js`) : `acServer.exe -c … -e …`, sortie dans
  `gdsp-race-control\cmX\logs\<date>.log` (20 derniers gardés), état dans
  `state.json`. Arrêt du seul processus identifié (chemin, date de création,
  empreinte de la commande). États : arrêté, démarrage, en marche (ligne
  « listening » ou « Lobby registration »), arrêté tout seul (avec les
  dernières lignes du journal), lancé hors Race Control (preset CM).
- **Routes** (`routes.js`, admin seulement) : `GET /api/rc/state`,
  `POST /api/rc/events`, `DELETE /api/rc/events/:id`,
  `POST /api/rc/servers/:id/import`, `PUT /api/rc/servers/:id/profile`,
  `GET /api/rc/servers/:id/preview?event=`, `POST /api/rc/servers/:id/start`,
  `POST /api/rc/servers/:id/stop`, `GET /api/rc/servers/:id/log`.

Lancer et arrêter demandent Windows, `GDSP_AC_SERVER_ROOT` et
`GDSP_CM_CONTROL_ENABLED=1`, comme l'ancien outil.

## Étape 2 : éditeur complet

- Grille : pilotes inscrits facultatifs (nom, GUID Steam 17 chiffres, voiture, équipe, lest, bride), placés en tête des places de leur voiture dans `entry_list.ini` ; « grille fermée » = `LOCKED_ENTRY_LIST=1`.
- Séances : rejoindre ouvert/fermé par séance, temps max du tour lancé en qualif, temps après le vainqueur, fenêtre d'arrêt obligatoire, règle de faux départ.
- Météo : vitesse du temps, variations de température, vent (mini/maxi, direction, variation).
- Piste : préréglages de gomme de Content Manager (`GRIP_PRESETS`) ou valeurs personnalisées (`DYNAMIC_TRACK`).
- Mot de passe pour rejoindre : celui du serveur, aucun, ou propre à l'événement. Le mot de passe propre n'est jamais renvoyé à la page (`hasPassword`) ; laissé vide à la modification, il est gardé ; « Dupliquer » le recopie (`copyOf`). `getWithSecrets` sert seulement à l'aperçu masqué et au lancement.
- Onglet Serveurs : « Réglages » modifie nom, ports, plugin live timing, mots de passe du serveur (vide = inchangé).

## Étape 3 : Race Control intégré

- `raceControl.mode` : `event` (script servi par le site avec les réglages de l'événement), `url` (adresse saisie, ex. ancien emplacement 1 à 4) ou `none`. Les événements sans mode gardent leur adresse (`url`) ou n'ont pas de script.
- `raceControl.settings` : réglages du script qui diffèrent des valeurs d'origine (`race-control/encoder.js`), validés par `tools/race-control/presets.js` `normalizeConfig`.
- Script public : `GET /csp/rc/<id>.lua` → même copie que les emplacements (`sendRaceScript` dans `app.js` : réglages injectés + `__GDSP_RS_SERVED__` avec `slot: 0` et le nom de l'événement).
- Au lancement, l'adresse `PUBLIC_SITE_URL/csp/rc/<id>.lua` est écrite dans les options CSP du message d'accueil (refus si l'adresse publique est inconnue).
- Page : réglages clés + « Avancé » (`race-control/rc-settings.js`), modèles (`GDSPRaceEncoder.PRESETS`), « Reprendre les réglages d'un emplacement ».
- Lignes de cut (`cut-lines.js`, `race-control/rc-cuts.js`) : suites de points posées sur le plan (`fast_lane.ai` + `sections.ini`), gardés par circuit et variante dans `data/race-control-engine/cut-lines.json`. `GET`/`PUT /api/rc/cut-lines` (admin). Le script de l’événement les reçoit dans `cutLines` : franchir une ligne = un cut (mêmes tolérances, délai et vitesse mini), dessin en rouge en essais libres et en formation ; repasser la ligne dans l’autre sens = retour en piste, pas de second cut. `cutWheelsMin` = 5 : seules les lignes comptent.
- Onglet Mods (`race-control/rc-mods.js`) : reprend le bloc « 05 / Mods » de l’ancienne page Serveurs, avec les mêmes routes `/api/server-manager/content/*`.
- Mods pour les pilotes (`mod-share.js`) : page publique `/mods/<id>`, seulement après « Préparer et partager ». Archives dans `data/race-control-engine/mods/`, installées en un clic par `acmanager://install?url=…`. Contenu Kunos exclu ; une archive n'est servie que si un événement partagé la demande.
- Course 2 avec redémarrage (`race2.js`) : nouvel événement tiré du dernier lancement et d'un `results/*.json`. Le champ `grid` garde l'ordre exact des places ; il tombe si les voitures ou les pilotes changent.
- Deuxième course sans redémarrage : `sessions.race.reversedGrid` (`REVERSED_GRID_RACE_POSITIONS`) et, en prototype, `race2Mode`/`race2Value` envoyés par le plugin UDP (`tools/live-timing/race2-length.js`).
- Journal des opérations : les écritures `/api/rc/*` rejoignent celles de `/api/server-manager/*` dans `audit.jsonl`.
- Zones de cut du jeu (`cut-surfaces.js`, `GET /api/rc/cut-surfaces`) : maillages physiques des `.kn5` (`1ROAD…`, `1GRASS…`) croisés avec `IS_VALID_TRACK` de `surfaces.ini`, dessinés vus du dessus en PNG (gris = piste entre les bords de `fast_lane.ai`, vert = au-delà mais valable, rouge = interdit) dans un fil séparé, gardés dans `data/race-control-engine/cut-surfaces/`.
- Onglet Serveurs : « Script en place » (état envoyé par le script, même nom de serveur ; réglages à jour si l'empreinte correspond à `configHash`) et dernières pénalités du serveur.

## Étape 4 : AssettoHosting

- Scripts du site déclarés sur le serveur (`serverScripts`) : `[SCRIPT_1]` Race Control, puis télémétrie (`/csp/telemetry.lua?guid={SteamID}`) et propreté (`/csp/cleanliness.lua`) avec `REQUIRED=0`, cochés par défaut (`raceControl.telemetry` / `cleanliness`). Mêmes sections au lancement sur CM1/CM2 (message d'accueil) et dans l'export.
- `GET /api/rc/events/:id/assettohosting` (admin) → `buildAssettoHostingExport` : un snippet par script (champ Name + champ Section), message d'accueil `$CSP0:` en alternative, récapitulatif des réglages à recopier, pilotes inscrits, contenu à installer (`ks_…` signalé comme Kunos). Jamais de mot de passe.
- Onglet Serveurs : « Autres serveurs (AssettoHosting…) » liste les états « En place » des serveurs qui ne sont ni CM1 ni CM2, avec réglages à jour ou non.
