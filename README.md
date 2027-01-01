# GDSP — International Series Lola T290

Site de championnat GDSP servi par Node/Express, notamment sur le PC Windows derrière Caddy.

## Événements et administration

- `EVENTS_SOURCE=local` (défaut) : événements et sauvegardes utilisent PostgreSQL via `EVENTS_DATABASE_URL` ou `DATABASE_URL`.
- **Sans base configurée ou joignable : 503 JSON explicite**, pas de repli automatique vers un ancien hébergement.
- `EVENTS_SOURCE=backend` : ancien backend uniquement si ce mode est choisi explicitement, via `BACKEND_URL` / `GDSP_API_URL`.
- Authentification JWT 8 h ; `ADMIN_USERNAME`, `ADMIN_PASSWORD` et un `JWT_SECRET` fort sont à configurer sur le serveur. Aucun compte de secours.
- Le navigateur utilise un cookie HttpOnly/Secure/SameSite=Strict (8 h), sans JWT dans le stockage JavaScript. Les écritures par cookie sont protégées par nonce CSRF ; le login est limité à 10 tentatives/IP/15 min. La CSP stricte reste un chantier distinct.
- La connexion navigateur exige HTTPS et `EVENTS_SOURCE=local` ; HTTP loopback est réservé aux essais sur le PC. Voir [LOT2-CONNEXION-SECURISEE.md](LOT2-CONNEXION-SECURISEE.md) pour les détails et les limites.
- `/healthz` et `/health` : processus Node ; `/api/health` : disponibilité des événements. L'absence d'un serveur Assetto Corsa n'est pas une panne du site.

Voir [LOT1-FIABILITE-SECURITE.md](LOT1-FIABILITE-SECURITE.md) pour l'installation Windows, les vérifications Caddy, les limites et les sauvegardes. Détail API : [tools/events/README.md](tools/events/README.md).

## Calendrier des manches (.ics)

- Chaque événement a un calendrier à s'abonner : **`/evenements/<slug>/calendrier.ics`** ; **`/calendrier.ics`** regroupe tous les événements publics non archivés. Les liens « Ajouter à mon agenda » et « S'abonner dans Google Agenda » sont sur l'accueil de l'événement (PC) et dans le panneau Calendrier (mobile).
- Manche importée : heure de la première session du jour, fin une heure après le départ de la dernière. Manche planifiée (`customCalendar`) : journée entière, l'horaire texte « Rendez-vous » est repris en description. Aucune heure n'est inventée.
- Un agenda abonné relit le fichier de lui-même (indication de 6 h ; Google Agenda peut mettre plus longtemps). Mêmes données que les pages publiques, cache de 60 s, 503 si le catalogue est indisponible.

## Administration : assistant « Après la course »

- **Administration → Actions rapides → Après la course** : un écran par manche avec cinq étapes, leur état et le bouton qui y mène : résultats importés, vidéos MP4 (x / nombre de courses), replays `.acreplay`, Commission (dossiers à juger et fin du délai de réclamation), fiches Discord (une par course + classement).
- L'état est lu sur le site (`/api/admin/videos`, `/api/replays`, `/api/commission/overview`). Seule la publication Discord, que le site ne voit pas, se coche à la main ; la case est gardée dans le navigateur (`localStorage`).
- Les dates du calendrier déjà passées sans résultats apparaissent aussi (« à importer »), pour commencer par l'import.

## Administration : agent résultats

- **Administration → Actions rapides → Agent résultats** : le serveur relit toutes les 15 min (`RESULTS_AGENT_INTERVAL_MIN`, 0 = manuel) les championnats AssettoHosting **liés** aux événements non archivés et liste les qualifications et courses terminées pas encore importées. PRACTICE et noms contenant « test » sont ignorés.
- **Préparer le brouillon** : anomalies, classement avant / après et résumé à copier, avec les mêmes fonctions que l'import manuel et le classement public. **Rien n'est enregistré avant « Publier »**.
- La publication est bloquée si elle décalait des pénalités déjà saisies. « Publications récentes → Annuler » retire les sessions ajoutées.
- État : `data/results-agent.json` (privé, hors Git). Code : `tools/results-agent/`, `assets/results-agent.js`. Aucune IA ni clé API.

## Commission de course : délais et modèles de décision

- **Délai de réclamation** (48 h par défaut) : un pilote peut déposer une réclamation jusqu'à 48 h après le départ de la dernière session de la manche. Passé ce délai, la session est grisée dans le formulaire et le serveur refuse le dépôt (400 avec la date limite). Les commissaires peuvent toujours ouvrir un dossier d'office.
- **Délai de réponse** (48 h par défaut) : le pilote mis en cause peut répondre jusqu'à 48 h après le dépôt du dossier ; la date limite est affichée sur le dossier.
- Les deux délais se règlent dans **Espace Commissaires → Seuils d'avertissements & délais** (0 à 720 h, 0 = sans délai), enregistrés avec les seuils (`commission.settings`, colonnes ajoutées automatiquement au démarrage).
- **Modèles de décision** : le formulaire de jugement propose une grille type (fait de course, avertissement, position de départ, drapeau jaune, retour en piste, gêne d'un pilote qui prend un tour, accrochage, conduite dangereuse, acte volontaire). Un modèle préremplit les champs et le motif ; le commissaire ajuste avant de valider. Les valeurs sont une base de travail à aligner sur le règlement GDSP.

## Vidéos des courses (onglet Replay)

- Chaque événement a un onglet **Replay** : une vidéo MP4 par course (deux par manche), lue directement dans le navigateur (`<video>`, flux avec `Range`), avec le replay `.acreplay` à côté. L'accueil de l'événement ajoute un bouton **▶ Course N** au calendrier dès qu'une vidéo existe.
- Envoi et suppression depuis **Administration → Événements → Création & modification d'événement → « Vidéos des courses (MP4) »** : une ligne par course importée, plus une ligne libre (manche/course) pour un événement sans résultats. Session administrateur et nonce CSRF exigés, progression d'envoi affichée.
- Fichiers nommés par le serveur `<slug>-m<manche>-course-<course>.mp4`, hors de la base (trop volumineux). Dossier : `VIDEO_DIR` (Windows : `E:\gdspvideo` par défaut, sinon `data/videos/`), plafond : `VIDEO_MAX_UPLOAD_BYTES` (4 Go par défaut). `UPLOAD_REQUEST_TIMEOUT_MS` (30 min) borne la réception d'un envoi. MP4 H.264 recommandé : aucune conversion côté serveur.
- **Application mobile** : barre de sections de l'événement → **🎬 Replay** (même lecteur, une vidéo par course, pastille « ▶ Replay » sur les manches disputées de la page événement). Seules les URLs locales `/api/videos/*.mp4` sont lues ; sans vidéo, la course est annoncée « à venir ».
- Routes : `GET /api/videos` (liste publique), `GET /api/videos/:name` (flux, 206 avec `Range`), `GET /api/admin/videos`, `POST /api/admin/videos/upload` (multipart `video` + `eventSlug`, `round`, `course`), `DELETE /api/admin/videos/:name`.

## GDSP Race Control

`/race-control/app.html` (Administration → **Serveurs & Race Control**, ou l'appli
Windows `tools/race-control-app`) prépare les événements serveur, lance et arrête
CM1 et CM2, installe et partage les mods, prépare la course 2 et les snippets
AssettoHosting, et affiche les journaux. Détails : `tools/race-control-engine/README.md`.

Elle remplace l'ancien onglet Serveurs CM et le configurateur `/race-control.html`
(redirigé). Les 4 anciens emplacements de script restent servis avec leurs dernières
valeurs, pour les serveurs déjà configurés :

| Emplacement | URL |
| --- | --- |
| 1 | `https://gdsp.duckdns.org/csp/rolling_start.lua` |
| 2 à 4 | `https://gdsp.duckdns.org/csp/rolling_start/p2.lua` (p3, p4) |

- Ils ne se modifient plus depuis le site : l'éditeur d'événement peut reprendre
  leurs réglages, et chaque événement a sa propre URL `/csp/rc/<événement>.lua`.
- Le fichier `csp/rolling_start.lua` n'est jamais réécrit : le site injecte
  `QUERY_OVERRIDES` dans la copie servie. Aucun secret : les pilotes la téléchargent.

## Replays Assetto Corsa (`.acreplay`)

- Page dédiée : **`/replays`** (aussi depuis **Administration → Outils du paddock → Replays .acreplay**, ou le rappel affiché sur l'onglet Replay d'un événement quand la session administrateur est ouverte).
- Avec une session administrateur : un bouton active ou suspend les **nouveaux envois** ; le formulaire demande **événement + manche + course** puis accepte un fichier `.acreplay` (limite `REPLAY_MAX_UPLOAD_BYTES`, 2 Go par défaut). Le serveur le renomme `<slug>-m<manche>-course-<course>.acreplay` — aucun renommage manuel, et un nom incohérent est refusé.
- Sans session administrateur, la page reste une liste publique des replays téléchargeables. Les replays déjà envoyés restent disponibles même quand les nouveaux envois sont désactivés.
- Stockage hors base : dossier `REPLAY_DIR` (Windows : `E:\gdspreplay` par défaut, sinon `data/replays/`). Les réglages d'autorisation sont dans `data/replays-settings.json`, posés depuis la page.
- Routes : `GET /api/replays`, `GET /api/replays/:name`, `GET/PUT /api/admin/replays/settings`, `POST /api/admin/replays/upload` (multipart `replay` + `eventSlug`, `round`, `course`).
- À ne pas confondre avec les **vidéos MP4** de l'onglet Replay : celles-ci s'envoient depuis **Administration → Événements → Création & modification d'événement → Vidéos des courses (MP4)** et se lisent dans le navigateur.

### Agent replays (PC de jeu)

- Programme Windows `tools/replay-agent/client/` : il surveille `Documents\Assetto Corsa\replay\temp`, reconnaît la course publiée (circuit + horaires) et envoie le replay.
- **/replays → Agent replays → Créer une clé** : clé dédiée, affichée une fois, seul son condensé est gardé (`data/replay-agent-key.json`, hors Git). Elle ne donne accès qu'à `GET /api/agent/races`, `PUT /api/agent/replay` et `PUT /api/agent/video`.
- Résumé vidéo : l'agent ouvre le replay dans le jeu, GDSP TV (0.7.1 ou plus) réalise le résumé, OBS l'enregistre, puis la vidéo va dans l'onglet Replay de l'événement.
- L'envoi est contrôlé (SHA-256), refuse une course non publiée et n'écrase un replay existant que sur demande explicite.

## Replay de la course sur la carte (onglet Circuit)

- Quand un replay `.acreplay` est disponible pour une manche, l'onglet **Circuit** affiche **Replay de la course** : les voitures, dessinées comme des miniatures vues de dessus (carrosserie, roues, habitacle), se déplacent sur un tracé large, avec lecture/pause, curseur de position, vitesse (0,5× à 8×) et suivi d'un pilote (la voiture suivie est encadrée et nommée, les autres atténuées, son numéro de tour s'affiche).
- La carte épouse le circuit : le `viewBox` encadre le tracé (`fast_lane.ai`) avec une marge de 8 %, et la hauteur du panneau suit l'écran (56 % de la hauteur de la fenêtre, entre 320 et 660 px). Un circuit long et étroit remplit donc la largeur, un circuit compact remplit la hauteur, sans bandes vides ; largeur du tracé, taille des voitures et espacement des pointillés restent proportionnels au circuit.
- Le replay brut (souvent plusieurs centaines de Mo) n'est jamais envoyé au navigateur : le serveur en dérive `<nom>.positions.json` (un échantillon toutes les 500 ms par voiture, ~20 Ko pour 8 voitures) lors de l'envoi du replay, puis à la demande si le fichier manque ou si le `.acreplay` a été remplacé. Les replays déjà hébergés fonctionnent donc sans rien refaire.
- Routes : `GET /api/replays/:name/positions.json` (publique, `ETag`/304, fichier dérivé reconstruit si le replay est plus récent). Analyse impossible (fichier tronqué, corrompu) → `422` avec un message, jamais de fausses positions.
- Le tracé vient du `fast_lane.ai` du circuit installé sur le serveur (`AC_CONTENT_ROOTS`) ; s'il est absent, seuls les déplacements sont affichés, avec un message.

### « Virage par virage » (onglet Mon coach)

- Le même replay sert au coach : `tools/coach/corners.js` lit chaque voiture dans un fil séparé, retrouve les tours et les virages, et garde le résultat dans `<nom>.corners.json` (dossier `REPLAY_DIR`). Le calcul se fait après l'envoi du replay, ou à la première visite.
- `GET /api/coach/corners` (pilote connecté) compare ses passages au plus rapide de chaque virage. Un pilote dont les tours du replay s'écartent des tours officiels (connexion instable) n'est pas comparé.
- En ligne, le frein des autres pilotes n'est connu que « appuyé » ou « relâché ».

## Développement et vérification

- L’accueil GDSP est la page d’entrée ; les résultats s’ouvrent depuis l’onglet **Résultats**.
- La colonne « Pts » des résultats affiche le point de pole en qualification et les points de classement en course.
- Lancer les tests de calcul ciblés avec `npm test`.
- Le cœur du site est dans `site.js` ; `patches-v71.js` contient les règles de calcul/pénalités conservées pour compatibilité. Les anciennes versions de patches non chargées ont été retirées.

## Actualiser un événement depuis AssettoHosting

Dans **Administration → Événements**, sélectionner l'événement GDSP à modifier,
puis cliquer sur **Actualiser depuis AssettoHosting**. Choisir le championnat
sur GDSP #1 et cliquer sur **Comparer les informations**. L'aperçu présente les
valeurs existantes et celles disponibles ; cocher uniquement les données à
appliquer, puis confirmer. La liaison à la source est proposée séparément.

La comparaison peut proposer le nom, le briefing, les identifiants de voitures,
le format commun aux manches, le lien d'inscription, les engagés, les dates de
manches renseignées et le barème d'une classe unique. Les données absentes ne
remplacent pas les champs actuels ; une date non renseignée n'est pas inventée.
Les manches datées sont ajoutées au calendrier sans supprimer les dates déjà
présentes. Les engagés affichés sont distincts des pilotes classés : leurs GUID
ne sont pas enregistrés dans cette liste. Les noms de skins sont conservés :
les aperçus `preview.jpg` sont chargés depuis AssettoHosting dans les fiches
pilotes et voiture lorsqu'ils sont disponibles. Les pilotes inscrits apparaissent
avant les résultats sans être ajoutés au classement. Les photos manuelles restent
prioritaires et les homonymes ne sont pas associés automatiquement. Pour une
livrée locale, les aperçus des mods doivent avoir été importés sur le PC serveur.
L'affiche, les pénalités et les résultats ne sont pas modifiés. Pour récupérer ou actualiser les résultats,
utiliser ensuite **Importer les résultats** après avoir lié la source.

L'actualisation du barème est optionnelle et peut modifier les classements.
Le site conserve les coefficients et les règles GDSP non fournis par AH.
Enregistrer d'abord les modifications du formulaire en cours : l'actualisation
recharge l'éditeur après confirmation. Si l'événement a changé depuis l'aperçu,
il faut comparer à nouveau. La vérification des modifications concurrentes n'est
pas atomique : éviter que deux administrateurs enregistrent le même événement
simultanément. Le serveur de production doit pouvoir accéder à AH ;
les essais automatisés ne remplacent pas une vérification sur le site déployé.

## Qualifs étalées et tours obligatoires

Administration → **Qualifs & tours valides** additionne, pour une manche, les tours valides
(sans coupe) de chaque pilote sur toutes les sessions PRACTICE AssettoHosting du
circuit entre deux dates. Chaque session terminée n'est lue qu'une fois ; son
résumé est gardé dans `data/ah-practice.json` (ou `AH_PRACTICE_FILE`), hors Git.

Avec « Qualifs étalées » (`data.qualifyingWindow`), l'outil lit les sessions
QUALIFY des 7 jours avant la course et enregistre **une seule** qualification dans
la manche : meilleur tour valide de chaque pilote, tours valides et départs des
stands. Les sessions QUALIFY isolées ne sont alors plus importées.

## Import AssettoHosting : origines autorisées

Les routes d'import AssettoHosting n'acceptent que les origines explicitement
configurées dans `AH_SERVERS`. Par défaut :
`https://fr2.assettohosting.com:50648,https://fr5.assettohosting.com:50145`.
Si un championnat utilise un autre port, ajouter son origine exacte à cette
liste dans le `.env` du serveur puis redémarrer Node. Exemple :

```dotenv
AH_SERVERS=https://fr2.assettohosting.com:50648,https://fr5.assettohosting.com:50145,https://fr5.assettohosting.com:50648
```

Seuls les hôtes exacts `fr2.assettohosting.com` et `fr5.assettohosting.com`
sont admis ; les chemins, identifiants et fragments ne sont pas valides dans
`AH_SERVERS`. Le protocole et le port doivent correspondre exactement à une
origine configurée. Privilégier HTTPS ; une redirection HTTPS vers HTTP est
refusée. Les destinations DNS privées ou réservées sont bloquées et l'adresse
IPv4 vérifiée est fixée pour la connexion. La résolution IPv6 seule n'est pas
prise en charge. Les redirections sont limitées à trois et les réponses à 25 Mio.
Une origine configurée incorrecte est ignorée et signalée dans les logs, sans
empêcher le site de démarrer. Une adresse historique absente de la liste doit
être ajoutée explicitement avant un nouvel import.

## Live timing d'un serveur AC dédié

La page **`/live-timing`** suit en direct un serveur Assetto Corsa dédié qui
tourne sur ton PC (classement, tours, écarts estimés, stands, fil du serveur),
sur le modèle des pages live-timing d'AssettoHosting. Elle lit l'interface de
plugin UDP d'acServer (ACSP v4) : rien à installer côté jeu, seulement deux
lignes dans `server_cfg.ini` (`UDP_PLUGIN_ADDRESS`, `UDP_PLUGIN_LOCAL_PORT`).
Deux cas de figure :

* **site et serveur AC sur le même PC** → le collecteur du site lit acServer en
  UDP local directement ;
* **site hébergé ailleurs et serveur AC sur un PC à la maison** → lancer
  `node tools/live-timing/agent.js` sur ce PC avec `SITE_URL` et `PUSH_TOKEN`
  (même valeur que `LIVE_PUSH_TOKEN` sur le site) ; le PC pousse un instantané
  par seconde en HTTPS, sans ouvrir de port entrant. Serveur lancé par Content
  Manager : voir `tools/live-timing/CONTENT-MANAGER.md` et
  `tools/live-timing/set-plugin-ports.js` (ajoute les deux lignes de plugin UDP
  dans `server_cfg.ini`) ;
* **serveur public dont tu n'as pas la main** → `LIVE_HTTP_SOURCES` avec son
  adresse HTTP (ou son lien acstuff), lecture seule via `/INFO` + `/ENTRY`.

Détails, variables d'environnement, simulateur de test et limites :
[`tools/live-timing/README.md`](tools/live-timing/README.md).

## Barème (mis à jour)

- **Un barème par événement.** Chaque événement porte son propre barème (`points_config`) : échelle des points, bonus pole, bonus meilleur tour, doublement des courses d'1 h, distance minimale, nombre de manches Joker, coefficient Global. C'est lui — pas le barème par défaut du site — qui calcule les classements Général / Joker / équipes, les points par session, les fiches Discord et la version mobile. Il se règle à la création de l'événement ou dans **Administration → Événements → Barème du championnat** (« Enregistrer le barème » recalcule tout l'événement).
- **Classement Joker activable ou non par événement** : case « Classement Joker activé » du barème (et confirmation à la création de l'événement). Décoché, l'onglet Joker disparaît des Classements (PC et mobile), les équipes totalisent toutes les manches et le règlement affiche « Sans Joker ». Sans réglage explicite : actif pour le Lola T290 (pire manche décomptée) ou lorsqu'un nombre de meilleures manches est configuré (`jokerCount`), inactif sinon (dont Opens, Fiestas, Trackdays).
- **Classements, colonne « Voiture »** : miniature de la livrée (skin) du pilote — photo dédiée du pilote, livrée importée dans la fiche voiture, ou aperçu AssettoHosting depuis les inscrits — à défaut le nom du modèle. Les équipes n'ont pas de colonne voiture.
- Les « Lignes du règlement sportif » de la page Présentation décrivent aussi le barème : à « Enregistrer la présentation », si la distribution des points, le bonus pole ou le meilleur temps en course saisis diffèrent du barème appliqué, l'administration propose de **les appliquer aux classements** (confirmation avec le résumé des règles lues) ; le bouton « 📥 Appliquer les lignes du règlement au barème » fait la même chose à tout moment. Dans l'autre sens, un avertissement rouge signale les lignes qui contredisent le barème et « 🔄 Régénérer les lignes du règlement depuis le barème » aligne le texte affiché sur la règle réellement calculée.
- Barème par défaut : 41 / 38 / 35 / 32 / 30 / 28 / 26 / 24 / 22 / 20 / 18 / 17 / 16 / 15 / 14 / 13 / 12 / 11 / 10 / 9 / 8 / 7 / 6 / 5 / 4 / 3 / 2 / 1 points pour les 28 premières places ; 0 au-delà.
- Les manches d'1h doublent le barème ; le meilleur pilote en qualification reçoit le point de pole (+1, x2 en 1h). Les grilles inversées ne donnent pas de point de pole.
- Bonus « Meilleur temps en course » (`fastestLapPoints`, 0 = absent du barème par défaut) : à chaque course, le pilote **classé** ayant le meilleur tour reçoit ces points au championnat (x2 en 1h, comme la pole). Un événement créé depuis un championnat AssettoHosting reprend automatiquement son bonus `BestLap`. Le Trophée du mérite garde son propre +1 meilleur tour. Le détenteur est signalé (badge « +N meilleur tour ») dans le tableau de la course sur la page Résultats, le barème appliqué est rappelé sous le titre des Classements, et le bouton « 🔍 Qui reçoit le point du meilleur tour ? » (Administration → Événements → Barème du championnat) liste course par course le pilote primé — ou l'absence de meilleur tour enregistré dans les résultats importés.
- Dans l'onglet Joker du championnat Lola T290, la manche au plus faible total est écartée du cumul, sans masquer les colonnes des manches.
- Un pilote marque des points à condition d'avoir couvert ≥ 75% de la distance du vainqueur et de ne pas être DQ.
- Pénalités commission = ajouts de temps en secondes sur le résultat de course (reclassement automatique), DQ/DNF/DNS commissaires, et bonus/retraits de points directs au championnat (général et Joker).

## Drapeaux de nationalité des pilotes

- Les résultats Assetto Corsa / AssettoHosting ne contiennent aucune nationalité : rien n'est deviné à partir du nom, de l'équipe ou du pseudo. Un pilote sans saisie n'a tout simplement pas de drapeau.
- **Annuaire pilotes global** (indépendant des événements) : **Administration → Outils du paddock → Annuaire pilotes** liste tous les pilotes de tous les événements (résultats et inscrits AssettoHosting, service exclu), avec équipe, événements et un filtre. Champ **Pays** à deux lettres (code ISO 3166-1 alpha-2 : FR, BE, IT, CH, CA, GB, US…) avec suggestions, puis **🌍 Nationalité**. Le champ vide + bouton retire le drapeau ; un code hors liste (ou sans drapeau local) est refusé. Le même champ est disponible en raccourci dans **Administration → Pilotes** de chaque événement ; il écrit dans le même annuaire.
- Stockage : fichier serveur `data/global-drivers.json` (`GLOBAL_DRIVERS_FILE` pour l'emplacement), servi par `GET /api/global-drivers` (lecture publique : noms et codes pays uniquement) et `PUT /api/global-drivers` (administrateur, remplacement complet validé : identifiant ≤ 120 caractères, code pays à deux lettres ayant un SVG dans `assets/flags/`). Écriture atomique (fichier temporaire + `.bak`), inclus dans la **sauvegarde complète**. Un pilote est identifié par son identifiant de résultat (le même d'un événement à l'autre) ; la nationalité saisie une fois vaut pour tous les événements, passés et futurs. Les saisies faites avant l'annuaire (stockées dans l'événement) restent lises en repli.
- Affichage : drapeau devant le nom dans les tableaux **Classements** (général, Joker, mérite), les résultats de **Résultats** (qualifications et courses), les vignettes de **Pilotes**, la fiche pilote (drapeau + nom du pays), le **Classement global** et la fiche globale — sur le site PC comme sur la version mobile (liste des pilotes, classement, résultats, fiche, classement global).
- **Fiches Discord PNG** (Résultat complet d'une manche, Classement, Global) : le drapeau est dessiné devant le nom au podium et dans le tableau (colonne réservée dès qu'un pilote a une nationalité), et le nom du pays complète la ligne d'équipe du podium. Le SVG est relu avec des dimensions explicites (dessin fiable sur canvas, Safari compris) ; drapeau indisponible → carte sans drapeau, jamais bloquée.
- Images : SVG Twemoji locaux (`assets/flags/<code>.svg`, même dossier que les drapeaux des circuits), jamais de CDN ; survol = nom du pays.

## Mise en page des vignettes (fiches Discord PNG, grille Pilotes, vignettes du site)

- **Administration → Événements → Création & modification d'événement → Mise en page des vignettes** : les mêmes réglages, **enregistrés avec l'événement** (`data.layout` de l'événement, via l'API événements) et appliqués en priorité — les vignettes peuvent donc différer d'un événement à l'autre (fiche PNG et grille Pilotes suivent l'événement courant, aperçus avant enregistrement, « Revenir aux valeurs par défaut » retire le réglage propre).
- **Administration → Outils du paddock → Mise en page par défaut** : taille des vignettes du skin dans les **fiches Discord PNG** (largeur/hauteur de la vignette du podium, largeur des miniatures du tableau complet — bord droit fixe, noms adaptés) et dans la **grille Pilotes** du site (vignettes par ligne, format largeur ÷ hauteur, marge autour de la voiture). Chaque champ a son aperçu (fiche PNG rendue en direct, grille reprise avec les vignettes de l'événement sélectionné), boutons **Enregistrer** / **Valeurs par défaut**.
- **Vignettes du site (hors grille Pilotes)** — même formulaire, panneau « Vignettes du site » : une largeur par emplacement, la hauteur gardant la proportion actuelle : voiture de la **fiche pilote** (« Voiture engagée », `site.sheetCarW`, 200–900, défaut 500), miniature **Voiture** des **classements** (`site.rankingThumbW`, 60–500, défaut 140), **livrée** du tableau **Pilotes engagés** de l'accueil (`site.entrantsThumbW`, 64–240, défaut 128). Appliquées par variables CSS sur `<html>` (`--car-thumb-w/-h`, `--drv-car-max-w/-h`, `--entrant-skin-w/-h`), donc par événement courant. La colonne **Livrée** de « Pilotes engagés » affiche le même visuel que les classements (photo dédiée du pilote, sinon livrée importée de la fiche voiture, sinon aperçu AssettoHosting), sans cadre blanc. **Version mobile** : même visuel et même taille (réglage de l'événement, sinon valeurs par défaut du site chargées en parallèle de l'événement, sinon 128×72). Le **drapeau du pilote** (annuaire global, sinon saisie de l'événement) précède son nom sur le site comme sur mobile, comme dans les classements.
- Stockage des valeurs par défaut : fichier serveur `data/layout-settings.json` (`LAYOUT_SETTINGS_FILE`), `GET /api/layout-settings` (tous les visiteurs, avec les bornes) et `PUT /api/layout-settings` (administrateur ; valeurs hors bornes ou non numériques refusées en 400, champs absents = défaut). Écriture atomique, incluse dans la **sauvegarde complète**. La grille Pilotes lit les variables CSS `--pilot-cols`, `--pilot-ratio`, `--pilot-pad` (`assets/pilot-grid.css`) posées au chargement.
- Fiches PNG : les miniatures de skin (aperçus AssettoHosting en JPEG sur fond blanc, photos dédiées) sont **fondues dans le fond de la fiche** (mode de fusion « multiply », comme `mix-blend-mode:multiply` des vignettes du site) — ni rectangle blanc ni cadre autour de la voiture ; encadré à initiales conservé uniquement lorsqu'aucune image n'est disponible.
- Défauts : podium 150×80, tableau 100 px, grille 5 colonnes, format 2.4, marge 14 px, fiche pilote 500×175, classements 140×38, pilotes engagés 128×72 — soit la mise en page actuelle.

## Page d'accueil (site PC)

L'accueil présente, sans bandeau « live timing » au-dessus du héros (le bouton **LIVE** de l'en-tête
y suffit), un bloc « En un coup d'œil » à quatre cartes : **En cours** et **À venir** (nombre d'événements
et détail par catégorie : championnats, endurances, cups, opens, fiestas, trackdays), **Archives** et
**Pilotes** (annuaire global, affiché dès l'ouverture). Sous le héros, les événements sont regroupés en
**En cours**, **À venir** et, repliées, les **saisons terminées** ; chaque carte indique sa catégorie et sa
prochaine manche (ou sa première manche pour un événement à venir).

La répartition s'appuie sur `start_date` / `end_date` renvoyés par `/api/events` (première et dernière
date de session ou de calendrier) : « à venir » = rien disputé avant aujourd'hui, « en cours » = commencé et
avec une manche à venir ou une dernière manche de moins de 30 jours (ou événement mis à jour depuis moins de
30 jours), sinon « terminé » — l'événement reste visible jusqu'à son archivage par un administrateur.

L'image du héros fait défiler en fondu, toutes les 7 secondes et dans un ordre aléatoire, les photos des
**galeries des événements** (archives comprises). La légende ouvre la galerie de l'événement ; les boutons
‹ ❚❚ › changent de photo ou arrêtent le défilement, qui ne démarre pas seul si le système demande moins
d'animations. Une photo ajoutée ou retirée dans une galerie l'est aussi sur l'accueil. Sans aucune photo, ou si
la liste est indisponible, l'image `hero-gdsp` reste affichée. La liste vient de `GET /api/gallery-photos`
(sans les images) et chaque photo de `GET /api/gallery-photos/<slug>/<empreinte>`, gardée une semaine par le
navigateur : l'accueil ne télécharge que les photos qu'il montre.

## Référencement — première étape (accueil et événements)

Le serveur expose `/` et `/evenements/:slug` avec du HTML public lisible sans
JavaScript (présentation et calendrier). Les cartes du hub sont de vrais liens.
Le navigateur restaure l'événement à l'ouverture directe et gère Retour/Suivant : chaque changement de vue (page, onglet d'événement, sous-onglet des Classements ou des Résultats, fiche pilote, espace d'administration, événement sélectionné) est une entrée d'historique portant l'état complet (`history.state`), donc **Retour** et **Avant** retrouvent la vue exacte. Les URL publiques restent `/`, `/evenements/<slug>` et `/evenements/<slug>/(circuit|voiture|replay)` ; un rendu sans changement de vue n'ajoute aucune entrée, un onglet déjà affiché non plus, et la restauration n'en crée jamais.
Les classements, résultats détaillés et profils restent interactifs : leur rendu
serveur et leurs URL dédiées ne font pas encore partie de cette première étape.

L’origine publique par défaut est **`https://gdsp.duckdns.org`** :
les URL canoniques et `/sitemap.xml` sont activés sans variable supplémentaire.
En cas de changement de domaine, définir **`PUBLIC_SITE_URL=https://votre-domaine.fr`**
sur le serveur de production (sans chemin). Ne pas utiliser
l'adresse d'un aperçu temporaire. `/robots.txt` référence ce sitemap. Après
publication, vérifier le domaine dans Google Search Console puis soumettre le
sitemap. Aucune indexation ni position dans Google n'est garantie.

Les pages publiques utilisent uniquement les endpoints publics du backend,
avec un cache de 60 secondes et un délai maximum de 10 secondes. Une panne
retourne HTTP 503 avec `Retry-After` plutôt qu'une page vide indexable ; un événement
inexistant retourne 404. Les calculs sportifs ne sont pas dupliqués. Les textes
édités dans Administration → Événements alimentent le HTML public.

Vérification : `npm test` comprend des tests HTTP avec un backend local simulé,
le HTML sans JavaScript, les erreurs, le sitemap et la restauration d'une URL.
L'accès au backend de production et l'indexation réelle se vérifient après déploiement.

Le sitemap reste disponible si le backend des événements est indisponible : il
réutilise la dernière liste valide connue par le processus, ou contient uniquement
l’accueil après un redémarrage. Les pages HTML en panne conservent leur statut 503.

## Onglet Circuit (section championnat)

L'onglet **Circuit** du championnat Lola T290 affiche une fiche par manche, dans
l'ordre du calendrier publié sur le site : M1 Mont-Tremblant, M2 Riverside,
M3 Sebring, M4 Mid-Ohio, M5 Mexico 1967, M6 Österreichring. Le bandeau de
pastilles en haut de page permet de passer d'une manche à l'autre ; la sélection
est mémorisée dans `localStorage['gdsp_circuit_round']`.

Chaque fiche présente le tracé réel (extrait du `fast_lane.ai` du mod), le profil
altimétrique, le nombre de virages, le débriefing des surfaces (`surfaces.ini`),
les repères de chronométrie (`overlays.ini`) et, pour les manches courues, la date,
le vainqueur et les meilleurs tours issus des sessions importées. La manche 6
n'affiche jamais de date inventée : elle indique « Date à confirmer ».

### Régénérer les données

```bash
node tools/build-circuits-data.js      # écrit data/circuits.json
```

Le script est idempotent et n'utilise que des fichiers locaux :

| Entrée | Rôle |
| --- | --- |
| `data/data.json` | sessions importées (vainqueurs, meilleurs tours) |
| `tools/lib/championship-tracks.js` | ordre du calendrier, dates publiées, métadonnées |
| `maquette-circuit/assets/tracks/*/line.json` | tracé compact (220 points x/y/z + virages) |
| `maquette-circuit/assets/tracks/*/surfaces.ini` | briefing track limits |
| `maquette-circuit/assets/tracks/*/overlays.ini` | bornes des secteurs |
| `maquette-circuit/track-data.js` | Österreichring 1979 (virages nommés) |

Les `fast_lane.ai` bruts (1,4 à 2,2 Mo pièce) restent sur le Drive et ne sont pas
versionnés (`.gitignore`). Pour ajouter un circuit ou mettre à jour un tracé :

```bash
node tools/lib/pack-fast-lane.js chemin/vers/fast_lane.ai \
  maquette-circuit/assets/tracks/<circuit>/line.json
```

Les virages sont détectés sur la ligne complète (pics de courbure espacés de 45 m)
puis mémorisés en fraction de tour, ce qui garantit le même comptage quel que soit
le niveau de décimation du tracé. `tests/circuits.test.js` vérifie les 6 manches,
l'absence de date inventée, la présence d'un tracé exploitable, la couverture
complète du tour par les secteurs et la cohérence des repères avec la zone de dessin.

> **Attention** : `.gitignore` ignore `/lib/` (template Python). Le motif est
> volontairement **ancré à la racine** ; sans le `/` initial il avalait aussi
> `tools/lib/`, dont dépend tout le build.

### Importer un circuit depuis Google Drive

L'administration propose un onglet **Circuits**. Le dossier du mod doit être
partagé sur Drive en « Tout le monde disposant du lien » — **aucune clé API
Google n'est nécessaire.**

1. Coller l'URL du dossier (ou son identifiant) dans le champ prévu.
2. Renseigner éventuellement le nom du circuit et le numéro de manche.
3. « Analyser le dossier Drive » lit les fichiers et affiche la fiche obtenue.
4. **« Ajouter à l'onglet Circuit »** enregistre la manche dans l'événement
   courant. Elle est alors visible par tous les visiteurs, sans redéploiement.
   L'ajout est idempotent : réimporter le même numéro de manche la met à jour
   au lieu de la dupliquer.

« Télécharger le JSON » reste disponible pour versionner la manche dans
`data/circuits.json` si vous préférez la figer dans le dépôt.

Fichiers lus dans le dossier :

| Fichier | Usage | Obligatoire |
| --- | --- | --- |
| `fast_lane.ai` | tracé, profil d'altitude, virages | oui |
| `surfaces.ini` | grip et validité des surfaces | non |
| `overlays.ini` | bornes des secteurs | non |
| `ui_track.json` | nom et identifiant du circuit | non |

Détails d'implémentation :

- `tools/lib/drive-circuits.js` — extraction de l'ID, listing du dossier public
  (`embeddedfolderview`), téléchargement, décodage `fast_lane.ai`, détection des
  virages, parsing `surfaces.ini` / `overlays.ini`. Aucune dépendance externe.
- `tools/lib/circuit-round.js` — fabrique commune de la fiche (tracé SVG, profil,
  secteurs, virages). Utilisée à la fois par le build statique et par l'import,
  pour qu'un circuit importé s'affiche exactement comme un circuit du dépôt.
- **Stockage** : les manches importées vivent dans `data.circuitRounds` de
  l'événement, donc en PostgreSQL côté backend. `data/circuits.json` reste un
  fichier statique du dépôt et sert de socle ; `circuitsData()` fusionne les
  deux (`mergeCircuitRounds`), une manche importée remplaçant la statique de
  même numéro. `saveRemote` réexpédie `circuitRounds`, sinon une sauvegarde de
  l'événement les effacerait.

### Portée : tous les événements

L'onglet Circuit n'est plus réservé au championnat Lola T290. Il apparaît sur
n'importe quel événement dès qu'une manche existe :

| Événement | Source du calendrier |
| --- | --- |
| Championnat Lola T290 | `data/circuits.json` (6 manches) + manches importées |
| Tout autre événement | uniquement les manches importées |

Le fichier statique n'est chargé que pour le championnat Lola : sur un autre
événement, y mêler ce calendrier afficherait six circuits qui ne le concernent
pas.

`hasCircuitData()` décide de la visibilité de l'onglet. Tant que le calendrier
n'est pas chargé elle répond « oui » de façon optimiste (sinon l'onglet
n'apparaîtrait jamais), puis le rendu suivant le masque s'il s'avère qu'il n'y a
aucune manche. Une manche importée sur un événement vierge fait donc apparaître
l'onglet immédiatement.

Les libellés qui supposaient le championnat sont neutralisés hors Lola :
« Plateau : Lola T290 », « Grille Lola T290 », « Meilleur tour de la saison ».
Un circuit importé n'ayant pas de photo, le bandeau utilise un fond uni au lieu
de pointer vers une image absente.
- `POST /api/admin/circuits/import` — route protégée par le mot de passe admin
  (même `Bearer` que le reste de l'administration).
- `surfaces.ini` : le nom de surface vient de `KEY=` (la section s'appelle
  `[SURFACE_0]`), sinon on afficherait « SURFACE_0 » au lieu de « ROAD ».
- `overlays.ini` : chaque `[SECTOR_n]` donne le **début** du secteur n.
  Trois départs = trois secteurs (le dernier va jusqu'à 1), pas quatre.
- `tests/drive-import.test.js` couvre l'extraction d'ID, le décodage, le rejet
  d'un fichier tronqué et les deux cas ci-dessus.

## Catalogue local des voitures et circuits (Windows)

L'administration des événements peut analyser les métadonnées de mods sur le PC
hébergeant Node : `content` du jeu sur C:, puis `D:\content` et `E:\content`.
Les disques absents sont ignorés. Le catalogue est réservé aux administrateurs,
en lecture seule ; les choix de voitures et de variantes sont conservés avec
l'événement. Configuration, mise à jour Windows et script facultatif de jonctions
CM : voir [MODS-LOCAUX-WINDOWS.md](MODS-LOCAUX-WINDOWS.md).

## Sauvegardes Windows

Voir [SAUVEGARDES-WINDOWS.md](SAUVEGARDES-WINDOWS.md) : première sauvegarde privée hors dépôt, vérification, restauration dans une base de test distincte, puis tâche quotidienne (session utilisateur ouverte requise). Les 14 dernières archives complètes sont conservées. Une copie sur C: ne protège pas contre une panne du disque. Les lanceurs sont préparés mais doivent encore être validés sur le PC Windows.

## Référencement et domaine public

Le domaine officiel par défaut est `https://gdsp.duckdns.org` ; `PUBLIC_SITE_URL` permet de le remplacer par une origine HTTP(S) simple. Les pages d'accueil et d'événements sont rendues côté serveur avec canonique et balises de partage. `/index.html` redirige vers `/` et les adresses inconnues renvoient une vraie 404. Contrôles après déploiement et démarches externes (Search Console, ancien hébergement) : [REFERENCEMENT.md](REFERENCEMENT.md).

## Licence

Code sous licence [MIT](LICENSE) © 2026 GDSP — pkp56. Les contenus Assetto
Corsa (voitures, circuits, skins, images de marque) restent la propriété de
leurs auteurs et ne sont pas couverts par cette licence.
