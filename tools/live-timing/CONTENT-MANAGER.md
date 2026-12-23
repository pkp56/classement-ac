# Serveur lancé par Content Manager → live timing sur le site

Le site GDSP tourne sur le même PC Windows que les serveurs AC (Node derrière
Caddy, `https://gdsp.duckdns.org`). Le collecteur du live est **intégré au
site** : rien à installer en plus, aucun agent à lancer, aucun port à ouvrir
sur la box. Il suffit qu'acServer envoie ses événements au site par le plugin
UDP local.

---

## 1. Le `.env` du site

Le live est actif avec `LIVE_TIMING_ENABLED=1`. Ports par défaut du serveur 1 :

```ini
AC_LISTEN_PORT=12000   # où le site écoute (acServer y envoie)
AC_PLUGIN_PORT=12001   # où acServer écoute (le site y envoie ses demandes)
```

Pour le serveur 2, voir [DEUX-SERVEURS-CM.md](DEUX-SERVEURS-CM.md)
(`AC_SECOND_LISTEN_PORT` / `AC_SECOND_PLUGIN_PORT`, par exemple 12002 / 12003).
Redémarrer le site après une modification du `.env`.

---

## 2. Les deux lignes de plugin dans le préréglage CM

Content Manager recopie `server\presets\SERVER_00\server_cfg.ini` (serveur 1)
ou `SERVER_01` (serveur 2) vers `server\cfg\` à chaque lancement : c'est donc
**le fichier du préréglage** qu'il faut modifier, pas celui de `cfg`. Section
`[SERVER]` :

```ini
UDP_PLUGIN_ADDRESS=127.0.0.1:12000
UDP_PLUGIN_LOCAL_PORT=12001
```

* `UDP_PLUGIN_ADDRESS` = là où acServer **envoie** les événements (le site écoute).
* `UDP_PLUGIN_LOCAL_PORT` = là où acServer **écoute** les demandes du site.
* Les deux doivent être différents et rester en local : ce ne sont pas des
  ports de jeu, ne pas les rediriger sur Internet.

Le script qui le fait pour toi (Content Manager fermé, serveur arrêté) :

```bat
node tools\live-timing\set-plugin-ports.js "C:\...\server\presets\SERVER_00\server_cfg.ini"
:: --check montre les changements sans écrire ; --find cherche les server_cfg.ini
```

Il garde une copie `server_cfg.ini.bak`, ne touche à aucune autre ligne et
respecte les fins de ligne Windows. Ses ports par défaut sont ceux du serveur
1 : pour le serveur 2, ajouter les lignes à la main avec ses propres ports.

Si le plugin interne de CM (« conditions réelles », section `__CM_PLUGIN`) est
actif, CM chaîne lui-même les plugins : vérifier dans CM que les deux lignes
ci-dessus sont conservées après enregistrement du préréglage.

**Puis lance le serveur depuis CM.**

---

## 3. Vérifier sur le site

`https://gdsp.duckdns.org/live-timing` → choisir « Serveur CM 1 » ou
« Serveur CM 2 ». En UDP local, la page a tout : classement, écarts, tours,
meilleurs tours, vitesses, positions en piste, stands et fil des événements.
Les commandes admin (chat, kick, séance suivante, relancer la séance) et le
prototype de course 2 à durée différente sans redémarrage (éditeur de GDSP Race
Control) passent aussi par ce canal.

| Ce que tu vois | Cause | Correctif |
| --- | --- | --- |
| Page vide, aucun paquet reçu | lignes absentes du préréglage, ou CM les a réécrites | refais l'étape 2 sur `presets\SERVER_0x`, relance le serveur depuis CM |
| Le serveur 2 n'apparaît pas | `AC_SECOND_*` absents ou identiques aux ports du serveur 1 | voir DEUX-SERVEURS-CM.md, redémarre le site |
| « Live timing désactivé » | `LIVE_TIMING_ENABLED` différent de 1 | corrige le `.env`, redémarre le site |
| Paquets reçus mais page vide | personne en piste ou session pas lancée | normal |

---

## Et si deux outils veulent le même port ?

Le plugin UDP d'acServer n'accepte qu'un destinataire. Si un autre outil
(stracker, KissMyRank…) écoute déjà ce serveur, il faut un relais (ACSRelay)
ou donner au site un autre couple de ports. Avec le site seul, rien à faire.

---

## Ancien mode « push » (site hébergé ailleurs)

Quand le site était hébergé hors du PC, un agent local
(`tools\live-timing\agent.js`, `AGENT-gdsp.bat`) poussait le live vers
`/api/live/push` avec un jeton `LIVE_PUSH_TOKEN`. Ce mode reste disponible
(voir [README.md](README.md), section 2 bis) mais n'est plus utile quand le
site et les serveurs AC sont sur le même PC. En mode push, aucune commande
admin ne passe vers le serveur.
