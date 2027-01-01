"""Agent replays GDSP : logique (sans fenêtre). Python 3.9+, aucune installation."""
import hashlib, http.client, json, os, re, shutil, ssl, struct, subprocess, time, urllib.parse

NAME = re.compile(r'^AC_(\d{6}-\d{6})_([A-Z])_.+\.acreplay$', re.I)
KEEP_DAYS = 7            # une course jamais reconnue est oubliée après ce délai
MIN_SECONDS = 20         # plus court : faux départ ou session relancée, sans intérêt
COMPLETE = 0.95          # part de la course que le replay doit couvrir
CHUNK = 1024 * 1024


class AgentError(Exception):
    def __init__(self, message, code=''):
        super().__init__(message)
        self.code = code


def read_replay(path):
    """Lit l'en-tête et la liste des pilotes en sautant les positions (rapide même à 800 Mo)."""
    size = os.path.getsize(path)
    with open(path, 'rb') as f:
        def take(fmt):
            raw = f.read(struct.calcsize(fmt))
            if len(raw) != struct.calcsize(fmt):
                raise ValueError('fichier incomplet')
            return struct.unpack(fmt, raw)[0]

        def text():
            n = take('<i')
            if not 0 <= n <= 4096:
                raise ValueError('en-tête illisible')
            return f.read(n).decode('utf-8', 'replace')

        def skip(n):
            f.seek(n, 1)
            if f.tell() > size:
                raise ValueError('fichier incomplet')
        take('<I')
        interval = take('<d')
        text()
        track, layout = text(), text()
        cars = take('<I')
        take('<I')
        frames, objects = take('<I'), take('<I')
        if not 0 < interval <= 2000 or cars > 250 or frames > 20_000_000 or objects > 10000:
            raise ValueError('en-tête illisible')
        skip(frames * (4 + objects * 12))
        pilots = []
        for _ in range(cars):
            text()
            pilots.append(text())
            text(), text(), text()
            n, wings = take('<I'), take('<I')
            if n > 20_000_000 or wings > 64:
                raise ValueError('voiture illisible')
            skip(20 + (max(0, n - 1) * (276 + wings * 4)) + (256 + wings * 4 if n else 0))
            skip(take('<I') * 8)
    return {'track': track, 'layout': layout, 'seconds': frames * interval / 1000, 'pilots': [p.strip() for p in pilots if p.strip()]}


def saved_at(name):
    """Heure de sauvegarde inscrite dans le nom du replay (heure du PC)."""
    m = NAME.match(name)
    return time.mktime(time.strptime(m.group(1), '%d%m%y-%H%M%S')) if m else None


def folder(track):
    """Dossier du circuit : « csp/3044/../H/../citta_di_aorta » (serveurs CSP) désigne citta_di_aorta."""
    return re.split(r'[\\/]', track.strip().rstrip('/\\'))[-1].lower()


def match_race(replay, races):
    """Course publiée qui correspond : même circuit, puis plus grand recouvrement d'horaires."""
    end, begin = replay['saved'], replay['saved'] - replay['seconds']
    best = None
    for r in races:
        if folder(r['track']) != folder(replay['track']):
            continue
        if r['layout'] and replay['layout'] and r['layout'].lower() != replay['layout'].lower():
            continue
        start, stop = r['start'] or r['end'] - 1200, r['end']
        overlap = min(end, stop) - max(begin, start)
        # Replay trop court : il peut ne contenir que l'après-course.
        if overlap <= 0 and not 0 <= end - stop <= 1500:
            continue
        score = (max(0, overlap), -abs(end - stop))
        if best is None or score > best[0]:
            cover = max(0.0, min(1.0, overlap / max(1, stop - start)))
            best = (score, dict(r, cover=cover, missing_start=bool(r['start']) and begin > r['start'] + 2))
    return best[1] if best else None


def sha256(path, tick=lambda done: None):
    h, done = hashlib.sha256(), 0
    with open(path, 'rb') as f:
        while True:
            block = f.read(CHUNK)
            if not block:
                return h.hexdigest()
            h.update(block)
            done += len(block)
            tick(done)


class Site:
    def __init__(self, url, key):
        u = urllib.parse.urlsplit(url.strip().rstrip('/'))
        local = u.hostname in ('localhost', '127.0.0.1')
        if u.scheme != 'https' and not (u.scheme == 'http' and local):
            raise AgentError("L'adresse du site doit commencer par https://")
        self.secure, self.host, self.port, self.key = u.scheme == 'https', u.hostname, u.port, key.strip()

    def _open(self, timeout):
        if self.secure:
            return http.client.HTTPSConnection(self.host, self.port, timeout=timeout, context=ssl.create_default_context())
        return http.client.HTTPConnection(self.host, self.port, timeout=timeout)

    def _answer(self, conn):
        r = conn.getresponse()
        try:
            data = json.loads(r.read() or b'{}')
        except ValueError:
            data = {}
        if r.status >= 300:
            raise AgentError(data.get('error') or f'Le site a répondu {r.status}.', data.get('code', ''))
        return data

    def races(self):
        conn = self._open(20)
        try:
            conn.request('GET', '/api/agent/races', headers={'X-GDSP-Agent-Key': self.key})
            return self._answer(conn)
        except (OSError, http.client.HTTPException) as e:
            raise AgentError('Site injoignable. Nouvel essai bientôt.', 'offline') from e
        finally:
            conn.close()

    def send(self, path, race, digest, replace=False, tick=lambda done: None, kind='replay'):
        q = urllib.parse.urlencode({'slug': race['slug'], 'round': race['round'], 'course': race['course'], 'replace': int(replace)})
        size, conn = os.path.getsize(path), self._open(300)
        try:
            conn.putrequest('PUT', f'/api/agent/{kind}?' + q)
            for k, v in (('X-GDSP-Agent-Key', self.key), ('Content-Type', 'application/octet-stream'), ('Content-Length', str(size)), ('X-Content-SHA256', digest)):
                conn.putheader(k, v)
            conn.endheaders()
            done = 0
            try:
                with open(path, 'rb') as f:
                    while True:
                        block = f.read(CHUNK)
                        if not block:
                            break
                        conn.send(block)
                        done += len(block)
                        tick(done)
            except (BrokenPipeError, ConnectionError):
                pass  # le site a refusé avant la fin : lire sa réponse
            data = self._answer(conn)
        except (OSError, http.client.HTTPException) as e:
            raise AgentError("L'envoi a été coupé. Nouvel essai bientôt.", 'offline') from e
        finally:
            conn.close()
        if data.get('sha256') != digest or data.get('size') != size:
            raise AgentError("Le site n'a pas confirmé le fichier. Rien n'a été supprimé.", 'bad-hash')
        return data


def game_running():
    if os.name != 'nt':
        return False
    try:
        out = subprocess.run(['tasklist', '/FI', 'IMAGENAME eq acs.exe', '/NH'], capture_output=True, text=True, errors='replace', timeout=15, creationflags=0x08000000).stdout
        return 'acs.exe' in out.lower()
    except (OSError, subprocess.SubprocessError):
        return False


class Agent:
    """États du replay : attente (course pas publiée), pret, envoi, envoye, existe, ignore, erreur.
    États de la vidéo : vide, film, prete (à valider), envoi, publiee, erreur, non (pas voulue)."""

    def __init__(self, home, log=lambda text: None):
        self.home, self.log = home, log
        self.work = os.path.join(home, 'replays')
        os.makedirs(self.work, exist_ok=True)
        self.file = os.path.join(home, 'agent.json')
        self.config = {'url': 'https://gdsp.duckdns.org', 'key': '', 'temp': '', 'auto': False,
                       'video': True, 'auto_film': False, 'minutes': 5, 'screen': None, 'native': True, 'high': True, 'device': None}
        self.items, self.sizes, self.seen = {}, {}, None
        try:
            with open(self.file, encoding='utf-8') as f:
                saved = json.load(f)
            self.config.update(saved.get('config', {}))
            self.items = saved.get('items', {})
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            os.replace(self.file, self.file + '.abime')
        for it in self.items.values():
            if it['state'] == 'envoi':   # programme fermé en plein envoi
                it['state'] = 'attente'
            if it.get('video') == 'envoi':
                it['video'] = 'prete'
            elif it.get('video') == 'film':
                it.update(video='erreur', video_note='Interrompu')

    def save(self):
        tmp = self.file + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump({'config': self.config, 'items': self.items}, f, ensure_ascii=False, indent=1)
        os.replace(tmp, self.file)

    def copy_path(self, name):
        return os.path.join(self.work, name)

    def _keep(self, name, src=None):
        """Garde le replay même si le jeu l'efface : lien sans place perdue, sinon copie."""
        src, dst = src or os.path.join(self.config['temp'], name), self.copy_path(name)
        if os.path.exists(dst):
            return
        try:
            os.link(src, dst)
        except OSError:
            part = dst + '.part'
            shutil.copyfile(src, part)
            os.replace(part, dst)

    def _drop(self, name):
        """Supprime uniquement la copie de travail, jamais les replays du jeu."""
        for p in (self.copy_path(name), self.copy_path(name) + '.part'):
            try:
                os.remove(p)
            except FileNotFoundError:
                pass
            except OSError as e:
                self.log(f'Copie pas encore supprimée : {e.strerror}')

    def scan(self, now=None):
        """Repère les nouvelles courses terminées d'écrire (taille stable entre deux passages)."""
        now = now or time.time()
        try:
            names = os.listdir(self.config['temp'])
        except OSError:
            raise AgentError('Dossier des replays introuvable. Vérifie-le dans les réglages.')
        for name in names:
            m = NAME.match(name)
            if not m or m.group(2).upper() != 'R' or name in self.items:
                continue
            path = os.path.join(self.config['temp'], name)
            try:
                size = os.path.getsize(path)
                if now - saved_at(name) > KEEP_DAYS * 86400:
                    continue
                if self.sizes.get(name) != size or not size:
                    self.sizes[name] = size
                    continue
                info = read_replay(path)
                if info['seconds'] < MIN_SECONDS:
                    self.items[name] = {'state': 'ignore', 'note': 'Trop court', 'saved': saved_at(name), 'size': size, **info}
                    continue
                self._keep(name)
            except (OSError, ValueError, struct.error):
                continue  # encore en cours d'écriture : nouvel essai au prochain passage
            self.items[name] = {'state': 'attente', 'note': '', 'saved': saved_at(name), 'size': size, **info}
            self.log('Nouvelle course repérée : ' + info['track'])
        self.save()

    def add(self, path, now=None):
        """Ajout à la main : n'importe quel dossier, n'importe quelle date, même déjà ignoré."""
        name = os.path.basename(path)
        it = self.items.get(name)
        if it and it['state'] != 'ignore':
            return
        try:
            info, size = read_replay(path), os.path.getsize(path)
            self._keep(name, path)
        except (OSError, ValueError, struct.error) as e:
            raise AgentError(f'Replay illisible : {name}') from e
        self.items[name] = {'state': 'attente', 'note': '', 'saved': saved_at(name) or os.path.getmtime(path), 'added': now or time.time(), 'size': size, **info}
        self.save()

    def refresh(self, site, now=None):
        """Compare les replays en attente aux courses publiées."""
        now = now or time.time()
        answer = None
        for name, it in list(self.items.items()):
            since = max(it['saved'], it.get('added', 0))
            if it['state'] in ('attente', 'pret', 'erreur', 'existe'):
                answer = answer or site.races()
                self.seen = len(answer['races'])
                race = match_race(it, answer['races'])
                if race:
                    warn = []
                    if race['cover'] < COMPLETE:
                        part = round(race['cover'] * 100)
                        warn.append(f'Incomplet : {part} % de la course' if part >= 1 else 'Ne contient pas la course')
                    if race['missing_start'] and race['cover'] >= 0.01:
                        warn.append('départ absent')
                    if it['size'] > answer.get('maxBytes', 2 ** 31):
                        warn.append('trop gros pour le site')
                    if race['onSite'] and now - since > 2 * KEEP_DAYS * 86400:
                        it.update(race=race, state='ignore', note='Déjà sur le site')
                        self._drop(name)
                        continue
                    it.update(race=race, warn=warn, state='existe' if race['onSite'] else 'pret', note=' · '.join(warn))
                else:
                    it.update(race=None, warn=[], state='attente', note='Course introuvable sur le site')
                    if now - since > KEEP_DAYS * 86400:
                        it.update(state='ignore', note='Aucune course GDSP trouvée')
                        self._drop(name)
            elif it['state'] in ('envoye', 'ignore') and os.path.exists(self.copy_path(name)):
                if now - since > 2 * KEEP_DAYS * 86400 and not it.get('video'):
                    it['video'] = 'non'   # résumé jamais demandé : inutile de garder le replay
                self._clean(name)
        # Mémoire courte : ce qui est réglé et sorti du dossier du jeu n'a plus d'intérêt.
        for name, it in list(self.items.items()):
            if it['state'] in ('envoye', 'ignore') and now - max(it['saved'], it.get('added', 0)) > 60 * 86400 and it.get('video') != 'prete':
                del self.items[name]
        self.save()

    def _clean(self, name):
        """Supprime la copie du replay quand ni l'envoi ni le résumé n'en ont plus besoin."""
        it = self.items[name]
        if it['state'] == 'ignore' or not self.config['video'] or it.get('video') in ('publiee', 'non'):
            self._drop(name)

    def can_film(self, name):
        it = self.items[name]
        return bool(self.config['video'] and it.get('race') and it['state'] in ('pret', 'existe', 'envoye') and it.get('video', '') in ('', 'erreur', 'prete')
                    and it['race']['cover'] >= 0.5 and os.path.exists(self.copy_path(name)))

    def next_film(self):
        """Résumé à lancer seul : replay complet déjà envoyé, course sans vidéo, jamais tenté."""
        for n, i in sorted(self.items.items(), key=lambda x: x[1]['saved']):
            if i['state'] == 'envoye' and not i.get('video') and not i.get('warn') and not (i.get('race') or {}).get('videoOnSite') and self.can_film(n):
                return n
        return None

    def film(self, name, make):
        """make(chemin du replay) -> {'path', 'warnings'} ; la vidéo attend ensuite une validation."""
        it = self.items[name]
        old = it.get('video_path')
        it.update(video='film', video_note='')
        self.save()
        try:
            r = make(self.copy_path(name))
        except Exception as e:
            keep = bool(old and os.path.exists(old))
            it.update(video='prete' if keep else 'erreur', video_note=str(e))
            self.save()
            raise
        if old and old != r['path']:
            self._remove_video(old)
        it.update(video='prete', video_path=r['path'], video_note=' · '.join(r['warnings']))
        self.save()

    def _remove_video(self, path):
        try:
            os.remove(path)
        except FileNotFoundError:
            pass
        except OSError as e:
            self.log(f'Vidéo locale pas supprimée : {e.strerror}')

    def publish(self, name, site, replace=False, tick=lambda text, part: None):
        it = self.items[name]
        path = it.get('video_path') or ''
        if not os.path.exists(path):
            it.update(video='erreur', video_note='Vidéo introuvable')
            self.save()
            raise AgentError('La vidéo a été déplacée ou supprimée. Refais le résumé.')
        # Le numéro de manche a pu changer depuis l'envoi du replay : on revérifie.
        race = match_race(it, site.races()['races'])
        if not race:
            raise AgentError("Cette course n'est plus publiée sur le site.")
        it.update(video='envoi', race=race)
        self.save()
        size = max(1, os.path.getsize(path))
        try:
            digest = sha256(path, lambda d: tick('Contrôle', d / size))
            site.send(path, it['race'], digest, replace, lambda d: tick('Envoi de la vidéo', d / size), 'video')
        except (AgentError, OSError) as e:
            it.update(video='prete', video_note=str(e))
            if getattr(e, 'code', '') == 'exists':
                it['race']['videoOnSite'] = True
            self.save()
            raise AgentError(str(e), getattr(e, 'code', '')) from e
        it.update(video='publiee', video_note='', video_path='')
        self._remove_video(path)
        if it['state'] in ('envoye', 'existe'):
            self._clean(name)
        self.save()

    def no_video(self, name):
        it = self.items[name]
        if it.get('video_path'):
            self._remove_video(it['video_path'])
        it.update(video='non', video_note='', video_path='')
        if it['state'] == 'envoye':
            self._clean(name)
        self.save()

    def automatic(self):
        """Replays que le mode automatique peut envoyer : complets, et un seul par course."""
        ready = [(n, i) for n, i in self.items.items() if i['state'] == 'pret' and not i['warn']]
        best = {}
        for n, i in ready:
            k = i['race']['name']
            if k not in best or i['race']['cover'] > self.items[best[k]]['race']['cover']:
                best[k] = n
        return list(best.values())

    def send(self, name, site, replace=False, tick=lambda text, part: None):
        it, path = self.items[name], self.copy_path(name)
        if not os.path.exists(path):
            it.update(state='ignore', note='Fichier introuvable')
            self.save()
            raise AgentError('Le replay a disparu du dossier de travail.')
        it.update(state='envoi', note='')
        self.save()
        size = max(1, os.path.getsize(path))
        try:
            digest = sha256(path, lambda d: tick('Contrôle', d / size))
            site.send(path, it['race'], digest, replace, lambda d: tick('Envoi', d / size))
        except AgentError as e:
            it.update(state='existe' if e.code == 'exists' else 'erreur', note=str(e))
            self.save()
            raise
        except OSError as e:
            it.update(state='erreur', note='Lecture du replay impossible')
            self.save()
            raise AgentError('Lecture du replay impossible.') from e
        it.update(state='envoye', note='')
        self._clean(name)
        self.save()

    def ignore(self, name):
        self.items[name].update(state='ignore', note='Ignoré')
        self._drop(name)
        self.save()
