"""Enchaîne : replay dans le jeu, analyse et résumé par GDSP TV, enregistrement par OBS."""
import os, re, shutil, time, uuid

import jeu
import obs

LINK = 'GDSP_resume.acreplay'


class FilmError(Exception):
    pass


def codec(path):
    """Codec vidéo d'un MP4, lu dans ses index (début ou fin du fichier)."""
    size = os.path.getsize(path)
    with open(path, 'rb') as f:
        data = f.read(4 << 20)
        if size > 4 << 20:
            f.seek(max(4 << 20, size - (16 << 20)))
            data += f.read()
    for tag, name in ((b'avc1', 'H.264'), (b'hvc1', 'HEVC'), (b'hev1', 'HEVC'), (b'av01', 'AV1')):
        if tag in data:
            return name
    return ''


class Film:
    def __init__(self, ac, home, say, game=jeu, connect=obs.connect, launch=None, sleep=time.sleep):
        self.ac, self.say, self.game, self.connect, self.sleep = ac, say, game, connect, sleep
        self.launch = launch or (lambda p: os.startfile(p))
        self.talk = os.path.join(ac, 'out', 'gdsp_tv')
        self.video = jeu.Video(os.path.join(ac, 'cfg', 'video.ini'), os.path.join(home, 'video-a-remettre.json'))
        self.sound = jeu.Sound(os.path.join(ac, 'cfg', 'audio.ini'), os.path.join(home, 'son-a-remettre.json'))
        self.link = os.path.join(ac, 'replay', LINK)
        self.warnings = []

    # --- échanges avec GDSP TV ---
    def order(self, action):
        path = os.path.join(self.talk, 'ordre.txt')
        with open(path + '.tmp', 'w', encoding='utf-8', newline='\n') as f:
            f.write(f'id={self.id}\nreplay={LINK}\nminutes={self.minutes}\naction={action}\n')
        for _ in range(20):
            try:
                return os.replace(path + '.tmp', path)
            except PermissionError:   # le jeu lit le fichier à cet instant
                self.sleep(0.05)
        raise FilmError("Impossible d'envoyer un ordre à GDSP TV.")

    def read(self):
        try:
            with open(os.path.join(self.talk, 'etat.txt'), encoding='utf-8', errors='replace') as f:
                s = dict(re.findall(r'^(\w+)=(.*)$', f.read(), re.M))
        except OSError:
            return {}
        return s if s.get('id') == self.id else {}

    def warn(self, text):
        if text not in self.warnings:
            self.warnings.append(text)
            self.say('⚠ ' + text)

    def watch(self, goal, limit, quiet, screen, recording=False):
        """Suit GDSP TV jusqu'à la phase voulue. « quiet » : silence maximal toléré, en secondes."""
        begin = alive = time.time()
        beat = phase = None
        settle, placed, gone = begin + 60, False, 0
        while True:
            now = time.time()
            pid = self.game.game_pid()
            gone = 0 if pid else gone + 1
            if gone > 3:
                raise FilmError("Le jeu s'est fermé avant la fin.")
            hwnd = self.game.game_window(pid) if pid else 0
            if hwnd:
                st = self.game.state(hwnd, screen)
                if st['minimized']:
                    self.warn("La fenêtre du jeu s'est réduite.")
                elif not st['placed'] and now < settle:
                    self.game.place(hwnd, screen)
                elif st['placed'] and not placed:
                    placed = True
                if recording and not st['minimized'] and self.game.covered(hwnd, screen) > 0.3:
                    self.warn('Une fenêtre a caché le jeu : le son a pu se couper.')
            s = self.read()
            if s and s.get('beat') != beat:
                beat, alive = s.get('beat'), now
            if s and s['phase'] != phase:
                phase = s['phase']
                label = {'analyse': 'GDSP TV analyse le replay…', 'pret': f"Résumé prêt : {int(s['duree']) // 60} min {int(s['duree']) % 60:02d}.", 'resume': 'Résumé en cours…', 'podium': 'Podium et classement…'}.get(phase)
                if label and not (recording and phase == 'pret'):
                    self.say(label)
            if phase == 'erreur':
                raise FilmError('GDSP TV : ' + (s.get('msg') or 'erreur inconnue'))
            if phase == goal:
                return s
            if phase == 'resume' and s.get('pause') == '1':
                self.warn('Le replay est en pause dans le jeu : relance la lecture.')
            if now - alive > quiet:
                raise FilmError('GDSP TV ne répond plus.' if beat else "GDSP TV n'a pas répondu. Vérifie que la version 0.7.0 est installée et activée.")
            if now - begin > limit:
                raise FilmError('Étape trop longue, arrêt.')
            self.sleep(0.5)

    def check(self):
        why = self.game.unavailable()
        if why:
            raise FilmError(why)
        if self.game.game_pid():
            raise FilmError("Ferme d'abord Assetto Corsa.")

    def make(self, replay, minutes, screen, native=True, bitrate=12000, device=None):
        """native : jeu à la résolution de l'écran ; device : (nom, identifiant) de la sortie son réservée."""
        self.check()
        if not native:
            screen = (screen[0], screen[1], min(screen[2], 1920), min(screen[3], 1080))
        self.id, self.minutes, self.warnings = uuid.uuid4().hex[:12], int(minutes), []
        os.makedirs(self.talk, exist_ok=True)
        link = None
        o = self.connect(self.say)
        rec = obs.Recorder(o)
        result = None
        try:
            rec.prepare(device[1] if device else '', bitrate)
            self.say('OBS est prêt.')
            self.order('wait')
            self.unlink()
            try:
                os.link(replay, self.link)
            except OSError:
                shutil.copyfile(replay, self.link)
            link = self.link
            self.video.windowed(screen[2], screen[3])
            if device:
                self.sound.use(device[0])
            self.say('Ouverture du replay dans le jeu…')
            self.launch(self.link)
            end = time.time() + 120
            while not self.game.game_pid():
                if time.time() > end:
                    raise FilmError("Le jeu ne s'est pas lancé. Si Content Manager attend un clic, dis-le-moi.")
                self.sleep(1)
            s = self.watch('pret', 1200, 240, screen)
            if s.get('depart') != '1':
                self.warn('Départ non trouvé dans ce replay.')
            if s.get('arrivee') != '1':
                self.warn('Arrivée non trouvée dans ce replay.')
            if not device:
                extra = jeu.children(self.game.processes(), self.game.game_pid())
                if extra:
                    self.warn('Windows rattache au jeu : ' + ', '.join(extra) + '. Leur son sera aussi enregistré.')
            if rec.brightness() < 1:
                self.sleep(3)
                if rec.brightness() < 1:
                    raise FilmError("OBS voit une image noire. Rien n'a été enregistré.")
            rec.start()
            self.say('Enregistrement lancé.')
            self.sleep(1)
            self.order('play')
            self.watch('fini', int(s['duree']) * 2 + 240, 30, screen, True)
            path = rec.stop()
            if o.peak < 0.001:
                self.warn('Aucun son du jeu dans la vidéo.')
            if not path or not os.path.exists(path):
                raise FilmError("OBS n'a pas donné de fichier vidéo.")
            kind = codec(path) if path.lower().endswith('.mp4') else ''
            if kind != 'H.264':
                self.warn(f"Format {kind or os.path.splitext(path)[1]} : certains navigateurs ne le liront pas. H.264 est conseillé dans OBS.")
            result = {'path': path, 'size': os.path.getsize(path), 'seconds': int(s['duree']), 'warnings': self.warnings}
            return result
        finally:
            if not rec.restore():
                self.say("⚠ OBS s'est fermé : vérifie le micro et la scène dans OBS.")
            o.close()
            self.finish(link)

    def finish(self, link):
        if link and self.game.game_pid():
            try:
                self.order('close')
            except (FilmError, OSError):
                pass
            end, told = time.time() + 30, False
            while self.game.game_pid():
                if time.time() > end and not told:
                    told = True
                    self.say('Ferme Assetto Corsa pour que je remette tes réglages.')
                self.sleep(1)
        if self.video.pending():
            self.sleep(8)   # Content Manager réécrit parfois ses réglages à la fermeture du jeu
            self.video.restore()
            self.sound.restore()
            self.say('Tes réglages du jeu sont remis.')
        self.unlink()
        for name in ('ordre.txt', 'etat.txt'):
            try:
                os.remove(os.path.join(self.talk, name))
            except OSError:
                pass

    def unlink(self):
        try:
            os.remove(self.link)
        except FileNotFoundError:
            pass
