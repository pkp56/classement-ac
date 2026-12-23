# Gestion des deux serveurs Content Manager

Le site peut lire les préréglages `SERVER_00` et `SERVER_01`, vérifier les processus,
démarrer/arrêter une instance et préparer des modifications ciblées. Les commandes
nécessitent Windows, une session administrateur et `GDSP_AC_SERVER_ROOT`. Le contrôle
des processus et l’écriture des INI ont des interrupteurs distincts, désactivés par
défaut dans `.env.example` : `GDSP_CM_CONTROL_ENABLED=1` et
`GDSP_CM_WRITES_ENABLED=1`. N’activer que les fonctions testées sur le PC concerné.
Le lancement direct utilise `acServer.exe -c ... -e ...`, pas le lanceur complet de CM.
L’arrêt tente d’abord une fermeture Windows propre, puis force la fin du processus
identifié si aucune fermeture ne répond. Vérifier l’état, le lobby et les plugins
après chaque démarrage/arrêt.

`presets.js` lit uniquement les dossiers `SERVER_00` et `SERVER_01` depuis une
racine prédéfinie côté système, refuse les liens symboliques et les fichiers
binaires ou trop volumineux, et masque secrets, ports et GUID. `ini.js` et
`entry-list.js` préparent des modifications ciblées en mémoire en préservant
les autres lignes. `draft.js` contrôle une empreinte de version avant aperçu.

Reste à concevoir et vérifier avant activation des modifications et commandes :

- Lister circuits, layouts, voitures et skins réellement installés, vérifier
  les places et l'entrée ; la suppression est limitée aux dernières places sans données protégées.
- Couvrir toutes les options CM/CSP voulues et préserver la gestion de contenu et les configurations
  internes de CM ; les listes blanches actuelles ne constituent pas une
  configuration complète et leurs bornes doivent être validées.
- Proposer un aperçu exact et confirmer explicitement ; `backups.js` prépare
  une sauvegarde hors dossier public mais les ACL Windows restent à configurer
  et à vérifier. Synchroniser les deux fichiers, protéger contre les modifications
  concurrentes de Content Manager, tester l'écriture et la restauration sous
  Windows. Les fonctions présentes ne constituent pas une transaction disque.
- Identifier sans ambiguïté les processus déjà lancés par CM et surveiller
  leur cycle de vie ; ne jamais supposer qu'un PID ou un port seul suffit.
  Gérer la reprise après redémarrage de GDSP et empêcher le démarrage en double.
- Protéger chaque action par l'authentification et le CSRF, limiter les chemins
  aux deux préréglages autorisés, ne jamais exposer de shell ou d'arguments libres.
- Tester réellement avec les deux serveurs CM sur Windows, d'abord hors course,
  sans toucher aux classements ni aux pénalités de commission.

Attention : CM peut encoder CSP et ses options dans `SERVER.TRACK` sous la forme
`csp/<version>/../.../../<circuit>` et utiliser `__CM_SERVER.NAME` à la place
`SERVER.NAME` (vérifié dans `ServerPresetObject.cs` du projet actools). Le
prototype conserve les préfixes CSP reconnus lors du changement de circuit et refuse les formats ambigus ; il refuse encore de changer le nom géré par CM.
Il ne doit pas remplacer les fichiers de préréglage actuellement en service.

La consultation de l'état utilise une commande PowerShell fixe sans arguments
utilisateur. Elle ne renvoie aucun PID ni chemin : elle ne rapporte un état que
si les deux chemins `-c` et `-e`, l'exécutable et la date de création sont
identifiables de façon univoque. Une situation ambiguë renvoie « indisponible ».
L’identification est testée par des fixtures. La vérification réelle dépend de PowerShell/CIM et des droits du compte Windows qui exécute Node ; vérifier sur le PC serveur.

### Brouillon dans Administration

L'onglet « Serveurs CM » charge les deux préréglages et propose un brouillon avec aperçu. Le brouillon disparaît si l'onglet est fermé, si le serveur change ou si la page est rechargée. L’écriture des INI reste désactivée par défaut par `GDSP_CM_WRITES_ENABLED=0`; le contrôle de processus l’est séparément par `GDSP_CM_CONTROL_ENABLED=0`. Les ports ne sont pas éditables et les champs absents ne sont pas inventés. Les places non réservées et certaines météos sont modifiables sous conditions. Un circuit CSP n’est modifiable que si son format est reconnu ; le nom géré par CM reste protégé. Vérifier valeurs et unités dans Content Manager avant usage.

L'inventaire facultatif est lu depuis `content` à côté du dossier `server` désigné par `GDSP_AC_SERVER_ROOT`. Si les contenus sont ailleurs, configurer `GDSP_AC_CONTENT_ROOT` avec le chemin absolu du dossier `content`. L'inventaire est limité aux identifiants de répertoires sans lien symbolique et aux layouts identifiés par leurs fichiers `models_*.ini`. Il est protégé par l'authentification administrateur et ne télécharge rien. Sans inventaire disponible, la saisie manuelle reste possible ; elle n'est pas une validation de présence des contenus.

### Étape 2 : état d'avancement

Le bouton de vérification soumet le brouillon à l'API administrateur sans écriture. Le serveur relit les deux fichiers et l'inventaire, vérifie leurs empreintes, filtre les champs autorisés et contrôle les circuits, voitures et places avant de renvoyer un aperçu expurgé. Les modifications non prises en charge sont refusées. La sauvegarde synchronise et relit les deux copies avant remplacement. Le code d’écriture est branché à une route administrateur, mais reste désactivé par défaut.

L'enregistrement n'est **pas activé par défaut** : une sauvegarde doit être placée dans un dossier privé dont les ACL Windows ont été vérifiées ; l'installation des deux fichiers, les conflits avec CM, la restauration après interruption et les permissions doivent encore être garantis et testés sur Windows. Un verrou interne à GDSP ou une empreinte seule ne protège pas contre une écriture concurrente de Content Manager. Ne pas utiliser les primitives pour modifier les préréglages réels tant que ces conditions ne sont pas résolues.

#### Précautions pour les essais Windows (non encore validés)

L'activation technique exige `GDSP_CM_WRITES_ENABLED=1`, `GDSP_AC_SERVER_ROOT` et `GDSP_AC_BACKUP_ROOT` (chemin absolu hors site et hors serveur). Le dossier de sauvegarde doit exister et avoir des ACL NTFS restrictives définies et contrôlées par l'administrateur : il contient les mots de passe et GUID. Le mode Unix ne configure pas ces ACL. L'application refuse une opération si CM ou l'instance visée semble en marche ; fermer CM et garantir qu'aucun autre programme n'écrit les INI pendant l'opération restent indispensables. Un contrôle de version n'est pas un verrou partagé avec les autres programmes. Le remplacement par fichier temporaire peut également modifier les ACL des fichiers de destination : tester et vérifier les permissions avant toute utilisation réelle.

La sauvegarde contient les fichiers d'origine. Si un remplacement échoue après le début de l’écriture, le site tente de restaurer automatiquement les fichiers qu’il vient de modifier, mais seulement si leur contenu correspond exactement à la version écrite par cette opération. Si une restauration échoue ou qu’un changement externe est détecté, `local1.pending` ou `local2.pending` bloque toute nouvelle écriture. Son `backup.txt` indique la sauvegarde pour la reprise manuelle ; vérifier les fichiers et permissions, serveur arrêté et CM fermé, avant de retirer le marqueur. Ne jamais le supprimer sans comprendre l’état des fichiers. Si les options CSP ont été modifiées, la copie `cm_welcome.txt` de la sauvegarde doit également être restaurée dans les deux chemins du message (préréglage et `cfg/welcome_SERVER_00.txt` ou `cfg/welcome_SERVER_01.txt`). Les fichiers ne sont pas remplacés dans une transaction atomique simultanée : le retour automatique est tenté si l’état correspond sans ambiguïté, sinon une restauration manuelle reste nécessaire.

L'adaptateur `windows-adapter.js` lance l'exécutable sans shell avec les chemins fixes du préréglage. L’arrêt demande d’abord `CloseMainWindow()` et attend jusqu’à 12 secondes ; si le processus ne se ferme pas (notamment s’il n’a pas de fenêtre), l’identité est toujours rattachée au handle Windows vérifié avant l’arrêt forcé. Le résultat indique le mode utilisé. Cela n’équivaut pas à un arrêt de session Assetto Corsa garanti : vérifier l’état final. Le démarrage direct ne reproduit pas forcément les options, plugins ou services du wrapper Content Manager. Les boutons restent désactivés tant que `GDSP_CM_CONTROL_ENABLED` n’est pas égal à `1`.

Le marqueur `local1.start-pending` ou `local2.start-pending` empêche un second lancement, y compris après redémarrage de GDSP, tant que l'instance n'a pas été identifiée. Si un démarrage échoue ou ne peut pas être vérifié, fermer CM, vérifier manuellement les processus, puis seulement retirer le marqueur correspondant. Une restauration en attente interdit le démarrage ; écriture et commandes sont sérialisées dans GDSP. Ces verrous ne contrôlent pas les actions extérieures à GDSP.

Les séances existantes peuvent être activées et désactivées par renommage de section CM ; les paramètres météo numériques existants sont modifiables. Le type WeatherFX reste géré dans CM. Le basculement tours/temps maintient les champs internes CM. L'édition CSP est proposée uniquement si les deux messages d'accueil locaux sont présents, identiques et aux chemins CM reconnus ; le message d'accueil est conservé, les options sont remplacées après confirmation explicite.

La source Content Manager confirme que les scripts et autres Extra options peuvent être encodés dans le fichier du message d'accueil avec 32 tabulations, `$CSP0:` puis une configuration comprimée en zlib et encodée en base64 sans padding. Il ne faut pas confondre ce fichier avec les deux INI ni écraser le MOTD ou les autres scripts. La source confirme également que le plugin et le wrapper CM peuvent être nécessaires : le lancement direct est refusé si le plugin CM est actif ou si un fichier de configuration wrapper CM est présent. Cette détection prudente ne garantit pas la compatibilité de tous les autres environnements.

### Essai exceptionnel du serveur 1 sans plugin interne CM

Si le plugin interne CM est déclaré actif, le lancement reste normalement bloqué. Un essai ponctuel pour le serveur 1 est proposé seulement après une seconde confirmation explicite : le plugin interne CM ne sera pas lancé et ses fonctions (notamment son interface et son suivi) ne sont pas garanties. Aucun port ni préréglage n'est modifié. Le serveur 2 ne bénéficie pas de cette exception.

L'essai est refusé si les conditions réelles CM sont activées ou ambiguës, si des plugins externes ou des paramètres plugin non reconnus sont présents, si un plugin d'authentification est configuré, si un wrapper CM est détecté, ou si la liaison n'est pas exactement celle du collecteur GDSP local en écoute. La vérification de Content Manager fermé, de l'identité des processus et de l'absence de lancement en attente continue à s'appliquer. La création du processus ne démontre pas que le serveur est joignable ou que le live, Race Control et la télémétrie fonctionnent ; ils doivent être testés séparément. Pour retrouver les services CM, arrêter l'instance et relancer le préréglage depuis Content Manager.

Une seconde racine `content` peut être configurée avec `GDSP_AC_EXTRA_CONTENT_ROOT` (chemin absolu) en plus de `GDSP_AC_CONTENT_ROOT` ou de la racine par défaut. L'inventaire, l'aperçu et l'enregistrement utilisent les mêmes deux racines. Une racine configurée mais inaccessible rend l'inventaire indisponible, au lieu de cacher silencieusement des éléments. Les identifiants identiques sont regroupés, ainsi que leurs variantes et skins : cette présence dans l'inventaire ne garantit pas que le serveur AC ou Content Manager peut effectivement accéder à ce contenu ni quelle copie il utilisera. Vérifier en jeu les contenus sur le second disque ; aucun fichier n'est déplacé ou lié automatiquement.

### Sauvegardes et restauration

L'onglet « Serveurs CM » liste les sauvegardes du serveur sélectionné (bloc « 04 / Sauvegardes ») et permet d'en restaurer une. Conditions identiques à l'enregistrement : `GDSP_CM_WRITES_ENABLED=1`, Windows, Content Manager fermé, serveur arrêté, aucun lancement en attente. L'état courant est d'abord sauvegardé, puis `server_cfg.ini`, `entry_list.ini` et, si la sauvegarde le contient, le message d'accueil CM (options et scripts Lua CSP) sont remis à l'octet près et relus. Une restauration réussie lève le marqueur `local1.pending`/`local2.pending` laissé par une écriture interrompue : c'est la reprise prévue. Si la restauration s'interrompt après le début des écritures, le marqueur reste : relancer la même restauration.

### Vignettes de skins

Chaque place de l'éditeur affiche la vignette `preview.jpg` (ou `.png`) du skin choisi, lue dans les dossiers de contenu configurés (admin seulement, 4 Mo maximum, sans lien symbolique). Un skin sans vignette reste choisissable.

### Installer un mod (ZIP)

Repris du GDSP Race Manager. Le bloc « 05 / Mods » lit le dossier d'imports (`GDSP_CM_IMPORT_ROOT`, par défaut `gdsp-cm-imports` à côté du dossier `server`) : l'administrateur y dépose ses `.zip` sur le PC, ou les envoie depuis l'onglet Mods de GDSP Race Control (`mods/upload.js` : morceaux de 4 Mio, reprise après coupure, 3 Gio au maximum, envoi abandonné effacé après 7 jours). Les `.rar`, les `.7z` et les `.zip` de plus de 1 Gio passent par le WinRAR du PC (`mods/winrar.js`, 7.23 au minimum à cause des failles d'écriture hors dossier) : extraction dans un dossier neuf surveillé (taille, place, durée), puis refus des liens et des noms ambigus. Sans WinRAR récent, seuls les `.zip` de moins de 2 Gio marchent.

- **Extraire** contrôle l'archive (chemins `..` ou absolus, liens symboliques, chiffrement, ZIP64, CRC, 3 Gio compressés, 8 Gio décompressés, 20 000 fichiers, ratio suspect), décompresse dans un dossier temporaire, vérifie la structure AC (`cars/<id>` avec `data.acd`, un `.kn5` ou `ui/ui_car.json` ; `tracks/<id>` avec `models_*.ini` ou `data/`) puis seulement crée `imports/<nom>`. L'archive reste en place.
- **Installer** déplace le mod dans le content principal (`GDSP_AC_CONTENT_ROOT`) ; un mod déjà présent est refusé.
- **Remplacer** déplace d'abord l'ancienne version dans `<backup>/content/<type>/…` avec l'empreinte SHA-256 de chaque fichier, installe la nouvelle et la relit ; en cas d'échec l'ancienne revient. L'historique (`<backup>/content-history.json`) permet **Annuler**, qui sauvegarde aussi la version courante avant de remettre l'ancienne.

Extraire nécessite `GDSP_CM_WRITES_ENABLED=1` sous Windows. Installer, remplacer et annuler exigent en plus Content Manager fermé, les deux serveurs arrêtés et aucun lancement en attente. Les sauvegardes de mods ne sont pas purgées automatiquement : surveille la place sur le disque.

### Course 2 au format différent (avec redémarrage)

Bloc « 07 / Course 2 ». AC n'accepte qu'une section `[RACE]` : deux courses de durées différentes imposent de réécrire le préréglage entre les deux et de redémarrer le serveur (déconnexion des pilotes). Après la course 1, serveur arrêté et Content Manager fermé : choisir le résultat de la course 1 (dossier `results` du serveur, même circuit exigé), la durée ou les tours de la course 2, la grille (ordre d'arrivée, arrivée inversée, N premiers inversés ; classement à l'arrivée ou au meilleur tour), puis Aperçu et Écrire. Essais et qualifications passent en `__CM_*_OFF`, `REVERSED_GRID_RACE_POSITIONS` repasse à 0, les places sont réordonnées (bloc entier gardé, skin et options CSP compris) et une place libre est réservée au GUID du pilote qui l'occupait. Non classés puis disqualifiés partent derrière, places vides au fond. Écriture par `save.js` (sauvegarde, `GDSP_CM_WRITES_ENABLED=1`, Windows, CM fermé, serveur arrêté) ; la sauvegarde du bloc 04 remet le préréglage d'origine. À tester en jeu avant usage sportif (placement réel des pilotes après redémarrage en mode pickup).

### Course 2 de durée différente sans redémarrage (prototype)

Même bloc « 07 / Course 2 », partie basse. Le préréglage reste celui d'une course avec grille inversée native (`REVERSED_GRID_RACE_POSITIONS`, réglé dans l'éditeur). Une fois activé pour un serveur, le collecteur du live (plugin UDP) envoie `ACSP_SET_SESSION_INFO` (205 : index, nom, type, tours, durée et attente en secondes) à la fin de la course 1 pour passer la séance de course au format de la course 2, puis remet le format d'origine à la fin de la course 2 ou dès qu'une autre séance commence. Le serveur n'est pas redémarré. **Non validé** : il faut vérifier sur CM2, en format court, qu'acServer applique la nouvelle durée à la course inversée. Réglage en mémoire (perdu au redémarrage du site), live timing local requis (`GET/POST /api/live/race2-length?source=local1|local2`, admin).

### Journal des opérations

Repris du GDSP Race Manager. Chaque enregistrement, restauration, démarrage, arrêt, déblocage, publication ou nettoyage de `content.json` et opération sur les mods est ajouté, réussi ou refusé, à `<dossier de sauvegarde>/audit.jsonl` (une ligne JSON : date, action, serveur, résultat, détail court, adresse IP). Les requêtes sans connexion admin et les aperçus ne sont pas notés ; le détail ne contient ni les valeurs des INI ni le message CSP. Rotation à 5 Mo (`audit.jsonl.1` à `.3`). Le bloc « 06 / Journal » affiche les 100 dernières lignes (`GET /api/server-manager/audit`, admin).

### Mods manquants (`cm_content/content.json`)

Les archives ZIP des mods sont publiées sans toucher aux préréglages. L'écriture ou la suppression de `cm_content/content.json` n'a lieu que si la case correspondante est cochée et que `GDSP_CM_WRITES_ENABLED=1`, sous Windows, Content Manager fermé, serveur arrêté et sans blocage en attente, comme pour les INI. La version précédente est d'abord copiée dans le dossier de sauvegarde (`local1-cm-content-….json`). Le fichier n'est écrit que dans le dossier du préréglage visé : `server/cfg` est commun aux deux serveurs et n'est plus utilisé. Un ancien `server/cfg/cm_content/content.json` n'est retiré (après sauvegarde) que par le vidage des deux serveurs.

Les dossiers de contenu (inventaire, aperçu, enregistrement, mods manquants, carte du live, stands) sont calculés par `tools/lib/content-roots.js` : `GDSP_AC_CONTENT_ROOT` (ou `content` à côté du serveur), puis chaque dossier de `GDSP_AC_EXTRA_CONTENT_ROOT` (séparés par `;`), puis `AC_CONTENT_ROOTS` s'il est renseigné (sauf pour la carte du live et les stands, qui exigent un circuit trouvé sans ambiguïté).

### Préparer une manche de Cup (brouillon)

Après avoir ouvert une Cup sur le site, consulter le serveur CM choisi dans l'administration. Le panneau de préparation utilise les identifiants du calendrier et des fiches voitures de l'événement chargé, puis demande explicitement le nombre de places, la durée des qualifications et celle de la première course. Il remplit seulement l'éditeur local : aucun enregistrement ni démarrage. L'inventaire local doit confirmer la voiture, le circuit et sa variante. Une place réservée ou avec options CSP utilisant une autre voiture bloque le préremplissage. Les places existantes ne sont pas supprimées, et les nouvelles places n'ont pas de skin prédéfini : vérifier les skins et le nombre réel de box. L'aperçu et l'enregistrement habituels sont nécessaires, avec serveur arrêté, CM fermé et sauvegarde. Ce brouillon ne configure pas un setup fixe, une seconde course, la grille inversée ni la transition entre courses ; ces points doivent être validés séparément avant toute utilisation sportive. Il ne modifie pas l'événement ou les résultats.

### Deuxième course native (essai uniquement)
Le champ « Nombre de courses et grille de la course 2 » modifie explicitement `[SERVER] REVERSED_GRID_RACE_POSITIONS` : 0 pour une seule course, 1 pour une seconde dans l'ordre d'arrivée, -1 pour une seconde avec grille entièrement inversée. Une valeur existante différente est conservée tant qu'elle n'est pas modifiée. Si la clé est absente, elle n'est ajoutée que sur choix explicite. L'aperçu, la vérification, la confirmation et la sauvegarde restent obligatoires. La préparation Cup ne change pas ce réglage.

La seconde course native reprend le format de la première : **ce n'est pas le format Cup 15 puis 25 minutes**. La transition, le mode boucle, les courses chronométrées et le comportement des abandons/déconnexions doivent être testés en jeu sur CM2 avant usage sportif ; certains retours signalent des difficultés avec les courses chronométrées. Cette option ne configure ni setup fixe ni durée indépendante, ne pilote pas le serveur et ne touche pas aux résultats ou points officiels. Fermer Content Manager avant l'écriture, recharger ensuite le préréglage et vérifier que CM conserve la valeur.
