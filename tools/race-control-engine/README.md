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
