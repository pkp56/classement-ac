# Race Control : configurateur et script CSP

Source : `GDSP_LocalTestPack` du Drive (script Lua portant la version interne
`GDSP-RS 1.1.1`, configurateur et encodeur du même dossier). Les fichiers de
production sont `race-control.html`, `race-control/{encoder,configurator}.js`,
`race-control/gdsp-logo.png` et `csp/rolling_start.lua`. Le configurateur
fonctionne dans le navigateur sans mini-serveur ni API de génération ; aucune
option ne modifie directement un serveur AC ou les résultats du site.

L'URL par défaut `https://gdsp.duckdns.org/csp/rolling_start.lua` est publique :
le script ne doit contenir aucun secret. Le fichier manuellement placé à la
racine `gdsp_rolling_start.lua`, s'il existe, n'est ni remplacé ni utilisé par
cette nouvelle URL. Le Lua est servi en texte avec revalidation du cache.

Générer le bloc, vérifier les options, l'ajouter aux Extra options du serveur
CM souhaité sans effacer les autres sections (télémétrie `[SCRIPT_2]`), puis
redémarrer ce serveur. Un chargement automatique par CSP exige une URL
accessible aux pilotes, leur version CSP compatible et une configuration
serveur correctement appliquée. L'application CM complémentaire n'est pas
incluse ici ; ses fonctionnalités avancées ne sont pas garanties sans elle.

Les détections et pénalités de jeu peuvent être activées selon les options :
tester d'abord hors course officielle et ne pas assimiler les événements ou
pénalités du script à une décision de commission. Le script n'a pas encore été
validé en situation réelle multi-pilotes avec le site et le serveur CM 2.

Dans l'administration GDSP, l'onglet **Race Control** (menu
`Événement sélectionné · Administration générale · Télémétrie · Race Control ·
Serveurs CM`) ouvre ce configurateur, et l'adresse
`/admin?tool=race-control` y mène directement après connexion. Le configurateur
reste aussi accessible seul, sans compte, sur `/race-control.html` ;
la page reste accessible par URL directe et ne contient ni mot de passe ni
commandes de lancement. Le MOTD `$CSP0:` est généré dans le navigateur par
compression DEFLATE (API `CompressionStream`), avec limite de 2039 octets et
copie désactivée au-delà. Le MOTD est une alternative au bloc CSP : vérifier
au préalable la configuration et le message existants avant remplacement.

## 4 préréglages servis (URL choisie dans AssettoHosting)

`tools/race-control/presets.js` porte les 4 emplacements. Le site sert :

```
/csp/rolling_start.lua      emplacement 1 (défaut)
/csp/rolling_start/p2.lua   emplacement 2
/csp/rolling_start/p3.lua   emplacement 3
/csp/rolling_start/p4.lua   emplacement 4
```

- Le fichier Lua du dépôt n'est **pas modifié** : `injectOverrides()` remplace
  la ligne marqueur `local QUERY_OVERRIDES = nil -- __GDSP_QUERY_OVERRIDES__`
  par la table de l'emplacement. Si ce marqueur disparaît d'une version future
  du script, l'injection échoue et la route renvoie le script **brut** (valeurs
  par défaut) : un départ lancé continue de fonctionner, jamais un 500.
- La signature du script reste la première ligne des quatre copies.
- Les valeurs sont validées côté serveur (énumérations, bornes, longueurs,
  refus des guillemets et antislashs) : une entrée invalide est un `400`, pas un
  Lua cassé chez 30 pilotes.
- Écriture : `PUT /api/race-control/presets/:slot`, réservée à l'administrateur
  du site (cookie de session + CSRF, comme le reste de l'administration).
  Lecture : `GET /api/race-control/presets`, publique, sans secret.
- Fichier privé : `data/race-control-presets.json` (hors Git), surchargeable par
  `RC_PRESETS_FILE`. Une entrée corrompue est isolée : les trois autres
  emplacements restent servis.

## Pace car fantôme (GDSP-RS 1.5.0)

- Dans « 3 bis », choisis **Voiture fantôme** et le modèle dans la liste
  (tirée du dossier `content/cars` du PC, comme pour le pace car IA).
- Pendant la formation, la mise en grille et la neutralisation, le script
  dessine ce modèle à la position du pace car virtuel (vitesse `paceKmh`).
  Aucune voiture en plus sur le serveur, aucune collision.
- Au dernier tour de formation, il rentre au stand avant la ligne du vert, à
  60 km/h, puis s'efface au milieu de la voie des stands. Le site lit le tracé
  dans `pit_lane.ai` du circuit de l'événement (`pace-pit.js`, champs `pitAt` et
  `pitPath`). Sans tracé (emplacements 1 à 4, circuit absent du PC), il s'efface
  100 m avant la ligne. Après une neutralisation, il disparaît au vert.
- Le site indique dans `__GDSP_RS_SERVED__` le fichier 3D principal du modèle
  (`paceModel`, `paceKn5`, trouvé dans ses dossiers `content`). Le script essaie
  ce fichier, puis les `.kn5` du dossier si CSP permet de le lister, puis
  `<modèle>.kn5` et le nom sans `ks_`.
- **Chaque pilote doit avoir installé le modèle avant de rejoindre** (mod à
  télécharger). Sans lui, il ne voit que la flèche PACE ; la page « En place »
  affiche « Pace car fantôme introuvable » si le pilote qui envoie l'état ne l'a pas.
- Commande chat admin : `!rs aipace ghost <modèle>`.

## Cuts et pénalités (GDSP-RS 1.4.0)

- **Les cuts comptent dans toute séance où le système est actif** (essais,
  qualifs, course selon `cutEverySession`). Ils ne sont ignorés que pendant le
  tour de formation, la mise en grille et la neutralisation d'un départ lancé.
  Avant, ils étaient ignorés tant que le script n'avait pas vu le vert, donc
  jamais en essais ni en qualifs.
- **Le script applique lui-même la pénalité** : drive-through et stop & go sont
  suivis et purgés par le script ; le temps ajouté et la disqualification sont
  gérés par le script. Si le retour aux stands (`teleport_pits`) est refusé
  par le jeu, il est remplacé par la pénalité en temps prévue.
- **Chaque pénalité est envoyée au site** : chaque pilote envoie les siennes
  (`POST /api/race-control/penalty`, lots de 10, au plus toutes les 2 s,
  à l'adresse `penaltyUrl` de `__GDSP_RS_SERVED__`) : action (donnée, purgée,
  temps, DQ, avertissement, ralentissement), type, motif, tour, cuts, temps
  total et réponse du jeu (`native`).
- Le site garde 1000 pénalités au plus dans `data/race-control-penalties.json`
  (hors Git, `RC_PENALTIES_FILE`), sans doublon (pilote, serveur, séance,
  numéro) et au plus 30 envois par minute et par adresse.
  `GET /api/race-control/penalties?limit=` est public.
- Elles apparaissent sous « Dernières pénalités en jeu » sur
  `/race-control.html` et dans l'onglet **Commission** de l'admin. Les pénalités
  en temps et les DQ portent la mention **à reporter** : le script ne modifie
  pas les résultats du site, la Commission les reporte dans le classement.
- Comme l'état, ces données sont déclarées par le script (sans jeton).

## Page « En place » (GDSP-RS 1.3.0)

La carte **En place sur les serveurs**, en haut de `/race-control.html`, montre
ce que le script applique vraiment sur chaque serveur, AssettoHosting comme CM.

- Le site ajoute en fin de script servi la table globale `__GDSP_RS_SERVED__` :
  emplacement, libellé, empreinte des réglages (`configHash`), date et adresse
  d'envoi. Aucun jeton ni secret : le script est public. Rien n'est à changer
  dans les snippets.
- 8 s après le chargement, puis toutes les 30 s, **un seul pilote par serveur**
  (le plus petit identifiant connecté) envoie `POST /api/race-control/status` :
  version, emplacement, serveur, circuit, séance, phase du départ, systèmes
  actifs dans la séance (départ lancé, faux départs, cuts), réglages effectifs
  et `penaltyNative` (`ok` si le jeu a accepté une pénalité, `absent` si la
  fonction CSP n'existe pas).
- La page compare l'empreinte à celle de l'emplacement enregistré
  (« Réglages à jour » ou « redémarre ce serveur ») et liste les valeurs
  appliquées qui diffèrent de l'emplacement.
- `GET /api/race-control/status` est public, comme les réglages. Le site garde
  la dernière photo de 30 serveurs au plus, 7 jours, dans
  `data/race-control-status.json` (hors Git, `RC_STATUS_FILE`), sans adresse IP.
  Une même adresse ne peut envoyer qu'un état toutes les 5 s.
- Ces données sont déclarées par le script : utiles pour voir ce qui tourne,
  pas une preuve. L'envoi n'exige pas de jeton, car un jeton écrit dans un
  script public serait lisible par tous ; les valeurs sont validées et bornées.

## Synchronisation entre pilotes (GDSP-RS 1.2.1)

- Un script qui démarre (pilote qui rejoint, admin qui se reconnecte) salue les
  autres. Le pilote connecté au plus petit identifiant lui renvoie l'état de la
  formation et les réglages changés en cours de séance, avec leurs numéros : le
  nouveau venu roule avec le même limiteur, et l'admin revenu est de nouveau
  écouté (ses anciens numéros d'actions sont oubliés).
- Une formation ne démarre qu'en course, ou en mode test `everySession=1` :
  activer les cuts à toutes les séances ne lance plus de formation en qualif.
- `shortSec` et `bunchM` passent en 16 bits sur le réseau (paquet `gdspRsC3`) :
  300 s ou 300 m ne sont plus faussés quand l'admin les change en jeu. Tous les
  pilotes doivent avoir la même version du script, ce qui est le cas en
  redémarrant le serveur.
- Les bornes de `tools/race-control/presets.js` sont celles de `sanitizeCfg()`
  du script, vérifiées par `tests/rolling-start-sync.test.js` : une valeur
  enregistrée sur le site est la valeur appliquée en jeu. `cutRepeatEvery` et
  `cutEscStopGoSec` sont désormais conservés dans les emplacements.
- Limite connue : le script ne peut pas vérifier qui envoie un ordre réseau. Un
  pilote qui modifierait sa copie du script pourrait donner le vert ou une
  pénalité ; seul un serveur qui filtre les messages (AssettoServer) l'empêche.

## Pace car IA (optionnel, depuis GDSP-RS 1.2.0)

Le système de safety car humaine (mots-clés `safetyCarKey`, limiteur `paceKmh`,
`safetyCarKey`/`scFallback`) est **inchangé**. En plus, le script peut piloter
lui-même une voiture de pace car pendant le tour de formation.

- Le script ne crée jamais de voiture : le serveur doit inscrire la voiture de
  pace car dans sa liste d'entrées (voiture IA du serveur). `aiPaceMode = 'grid'`
  privilégie les voitures IA de la grille, `'any'` accepte n'importe quelle
  voiture dont le nom de pilote ou l'ID contient `aiPaceName`.
- Le pilotage repose sur l'autopilote du jeu : `physics.setCarAutopilot`,
  `physics.setAITopSpeed`, `physics.setAIThrottleLimit`, `physics.setAIAggression`,
  `physics.setAIPitStopRequest`. Tous les appels sont protégés par `pcall` : une
  version de CSP qui ne les expose pas ne casse pas le départ lancé, le pace car
  IA reste simplement inactif.
- Le pace car IA est exclu du classement de formation : il ne prend pas la place
  du leader, ne déclenche pas le vert et ne reçoit pas de pénalité de formation.
- Après le drapeau vert, il rentre aux stands (`aiPaceInLap = 1`, recommandé) ou
  reste en piste mais laisse filer le peloton (`0`).
- Réglages : `aiPaceMode` (`off` par défaut), `aiPaceName` (`Pace Car`),
  `aiPaceModel` (`dodge_monaco_police`), `aiPaceFollow` (1), `aiPaceKmh`
  (90, borné 30–180), `aiPaceLeadM` (30, borné 10–200), `aiPaceInLap` (1).
  Commande de secours en course : `!rs aipace off`, `!rs aipace on [nom]`,
  `!rs aipace 90`.

### Vitesse : suivre les pilotes (par défaut)

`aiPaceFollow = 1` : le pace car prend la vitesse **réelle du leader** du
peloton (celle que roulent les pilotes pendant la formation) et ne la dépasse
jamais de plus de 6 km/h. `aiPaceKmh` sert alors uniquement de **plafond de
sécurité** réglé depuis Race Control. Si le peloton est encore arrêté, le pace
car garde une allure de formation douce (40 km/h maximum). `aiPaceFollow = 0`
revient à une vitesse fixe.

### Modèle de voiture et livraison depuis Race Control

La section « 3 bis. Pace Car IA » du configurateur propose :

- un champ **Modèle de voiture** (ID du dossier `content/cars`), accessible
  aussi en liste avec le bouton **Charger les voitures du serveur** : ce bouton
  lit l'inventaire déjà exposé par l'API administrateur
  (`/api/server-manager/inventory`, protégée par la connexion admin) et remplit
  la liste des modèles et des skins disponibles ;
- un champ **Skin** facultatif (les options CSP du type `skin/option` sont
  ramenées à l'identifiant de skin seul) ;
- un numéro de place `[CAR_xx]` et un nom de pilote affiché ;
- **deux blocs séparés à copier**, jamais mélangés : d'abord la place
  `[CAR_xx]` pour `entry_list.ini`, puis les options CSP pour
  `csp_extra_options.ini`, et une marche à suivre repliable. Aucun commentaire
  `#` n'est inséré dans ces blocs : ce format n'est pas garanti comme
  commentaire dans les fichiers INI lus par le serveur AC.

**Aucun fichier serveur n'est modifié automatiquement** : le bloc est copié
puis collé par l'administrateur, ce qui évite d'altérer une grille de course ou
une configuration existante sans relecture. `aiPaceModel` sert aussi de critère
de sélection dans le script : il évite de piloter par erreur une voiture de
pilote portant le même nom que la pace car.
- Limite connue : sur DSP, seule la première voiture de l'index CSP est pilotée
  par le client ; les appels `setCarAutopilot` sans index visent la voiture
  locale. Le réglage reste donc à valider en conditions réelles multi-pilotes,
  comme le reste du script.

### Tester le pace car IA sans risque

**Étape 1 — vérifier que la voiture est autorisée sur le serveur**

La place `[CAR_xx]` de la pace car ne sert à rien si `MODEL=` n'apparaît pas dans
`CARS=` de `server_cfg.ini` : le serveur l'ignore sans message. Chercher les
fichiers du serveur (ils ne sont pas dans le dépôt) :

```bat
dir /s /b "%USERPROFILE%\Documents\Assetto Corsa\cfg\presets\entry_list.ini"
findstr /i /c:"CARS=" "...\presets\SERVER_00\server_cfg.ini"
```

**Étape 2 — validation de la détection, sans aucun pilotage**

Mettre `aiPaceDryRun=1`. Le script détecte la pace car et écrit dans le log CSP
(`[GDSP-RS]`) la voiture trouvée, son index, l'index du joueur local et le rôle
attendu. **Aucun appel à l'autopilote n'est fait.** C'est le moyen de vérifier
toute la détection en course réelle sans aucun risque pour les voitures.

**Étape 3 — pilotage**

`aiPaceDryRun=0`. Le script ne prend le contrôle que si la pace car est **la
voiture locale** (index 0), seul cas fiable : `physics.setCarAutopilot()` n'accepte
pas d'index de voiture, et l'appeler pour une autre voiture mettrait en
autopilote la voiture du joueur. Si la pace car est distante, le log l'indique et
rien n'est appliqué. `aiPaceDriver=remote` force l'essai sur tous les clients ;
c'est expérimental et à réserver à un serveur isolé.

**Étape 4 — arrêt d'urgence**

`!rs aipace off` coupe le pilotage immédiatement, sans redémarrage.

### Faire conduire la pace car par une IA, sans prendre de place de pilote

Le bloc `entry_list.ini` généré contient désormais `AI=fixed`. Deux cas, très
différents :

| Serveur | `AI=fixed` | Résultat |
| --- | --- | --- |
| AssettoServer et dérivés | reconnu | l'IA du jeu conduit la voiture en permanence ; aucun joueur ne peut prendre la place |
| Serveur Kunos (Content Manager) | **ignoré** | aucune voiture IA ne peut exister en ligne ; la place reste vide |

Le serveur Kunos ne sait pas créer de voiture conduite par l'IA : c'est une
fonction du serveur, pas du script. Aucun script client CSP ne peut créer une
voiture sans joueur sur un serveur Kunos. Le circuit doit en plus fournir une
ligne IA (`ai/` du circuit), sinon l'IA ne peut pas rouler.

Quand la voiture est déjà conduite par l'IA du jeu, le script ne prend **aucun**
contrôle : il bride seulement la vitesse avec des appels indexés
(`setAITopSpeed`, `setAIThrottleLimit`, `setAIAggression`), qui ne peuvent pas
toucher une autre voiture. `setCarAutopilot` reste réservé au cas où la pace car
est la voiture du joueur local.
