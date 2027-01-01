"""Pilotage d'OBS par son serveur WebSocket intégré (OBS 28 ou plus). Aucune installation."""
import base64, hashlib, json, os, socket, struct, subprocess, time

SCENE, IMAGE, SOUND = 'GDSP Résumé', 'GDSP Résumé - image', 'GDSP Résumé - son'
DEVICE = 'GDSP Résumé - sortie son'
WINDOW = 'Assetto Corsa:acsW:acs.exe'


class ObsError(Exception):
    pass


def settings_file():
    return os.path.join(os.environ.get('APPDATA', ''), 'obs-studio', 'plugin_config', 'obs-websocket', 'config.json')


class Obs:
    def __init__(self, port, password=''):
        self.count, self.peak, self.sound = 0, 0.0, SOUND
        try:
            self.sock = socket.create_connection(('127.0.0.1', port), timeout=10)
        except OSError as e:
            raise ObsError('OBS ne répond pas.') from e
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f'GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
                           f'Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: obswebsocket.json\r\n\r\n').encode())
        head = b''
        while b'\r\n\r\n' not in head:
            part = self.sock.recv(1)
            if not part:
                raise ObsError('OBS a refusé la connexion.')
            head += part
        if b' 101 ' not in head.split(b'\r\n')[0]:
            raise ObsError('Ce port ne répond pas comme OBS.')
        hello = self._read()['d']
        ident = {'rpcVersion': 1, 'eventSubscriptions': 1 << 16}   # niveaux sonores seulement
        auth = hello.get('authentication')
        if auth:
            b64 = lambda s: base64.b64encode(hashlib.sha256(s.encode()).digest()).decode()
            ident['authentication'] = b64(b64(password + auth['salt']) + auth['challenge'])
        self._write({'op': 1, 'd': ident})
        if self._read().get('op') != 2:
            raise ObsError('OBS a refusé le mot de passe.')

    def _exact(self, n):
        data = b''
        while len(data) < n:
            part = self.sock.recv(n - len(data))
            if not part:
                raise ObsError('OBS a fermé la connexion (mot de passe refusé ou OBS fermé).')
            data += part
        return data

    def _read(self):
        text = b''
        while True:
            a, b = self._exact(2)
            n = b & 127
            if n == 126:
                n = struct.unpack('>H', self._exact(2))[0]
            elif n == 127:
                n = struct.unpack('>Q', self._exact(8))[0]
            data = self._exact(n)
            op = a & 15
            if op == 8:
                raise ObsError('OBS a fermé la connexion (mot de passe refusé ou OBS fermé).')
            if op == 9:
                self._frame(10, data)
                continue
            if op == 10:
                continue
            text += data
            if a & 128:
                return json.loads(text)

    def _frame(self, op, data):
        mask, n = os.urandom(4), len(data)
        head = bytes([128 | op]) + (bytes([128 | n]) if n < 126 else bytes([254]) + struct.pack('>H', n) if n < 65536 else bytes([255]) + struct.pack('>Q', n))
        self.sock.sendall(head + mask + bytes(c ^ mask[i & 3] for i, c in enumerate(data)))

    def _write(self, message):
        self._frame(1, json.dumps(message).encode())

    def _event(self, m):
        d = m['d']
        if d.get('eventType') == 'InputVolumeMeters':
            for i in d['eventData']['inputs']:
                if i.get('inputName') == self.sound:
                    for ch in i.get('inputLevelsMul') or []:
                        self.peak = max(self.peak, *ch)

    def call(self, kind, ok_missing=False, **data):
        self.count += 1
        rid = str(self.count)
        self._write({'op': 6, 'd': {'requestType': kind, 'requestId': rid, 'requestData': data}})
        while True:
            m = self._read()
            if m['op'] == 5:
                self._event(m)
            elif m['op'] == 7 and m['d']['requestId'] == rid:
                s = m['d']['requestStatus']
                if not s['result']:
                    if ok_missing:
                        return None
                    raise ObsError(f"OBS a refusé « {kind} » : {s.get('comment') or s.get('code')}")
                return m['d'].get('responseData') or {}

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass


def connect(say=lambda t: None, wait=40):
    """Se connecte à OBS avec ses propres réglages ; l'ouvre si besoin."""
    try:
        with open(settings_file(), encoding='utf-8-sig') as f:
            c = json.load(f)
    except (OSError, ValueError):
        c = {}
    if not c.get('server_enabled'):
        raise ObsError('Dans OBS : Outils → Paramètres du serveur WebSocket → coche « Activer le serveur WebSocket », puis OK.')
    port, password = int(c.get('server_port') or 4455), c.get('server_password') or '' if c.get('auth_required', True) else ''
    try:
        return Obs(port, password)
    except ObsError as e:
        if 'ne répond pas' not in str(e):
            raise
    exe = os.path.join(os.environ.get('ProgramFiles', r'C:\Program Files'), 'obs-studio', 'bin', '64bit', 'obs64.exe')
    if not os.path.exists(exe):
        raise ObsError('Ouvre OBS, puis recommence.')
    say("Ouverture d'OBS…")
    subprocess.Popen([exe, '--minimize-to-tray'], cwd=os.path.dirname(exe))
    end = time.time() + wait
    while time.time() < end:
        time.sleep(2)
        try:
            return Obs(port, password)
        except ObsError as e:
            if 'ne répond pas' not in str(e):
                raise
    raise ObsError("OBS ne s'est pas ouvert à temps.")


class Recorder:
    """Scène dédiée + enregistrement. Tout ce qui est changé dans OBS est remis par restore()."""

    def __init__(self, obs):
        self.obs, self.undo, self.recording = obs, [], False

    def prepare(self, device='', bitrate=0):
        """device : sortie son réservée au jeu ('' = son du programme acs.exe seul)."""
        o = self.obs
        o.sound = DEVICE if device else SOUND
        if o.call('GetRecordStatus')['outputActive'] or o.call('GetStreamStatus')['outputActive']:
            raise ObsError('OBS enregistre ou diffuse déjà. Arrête-le, puis recommence.')
        before = o.call('GetCurrentProgramScene')
        before = before.get('sceneName') or before.get('currentProgramSceneName')
        if SCENE not in [s['sceneName'] for s in o.call('GetSceneList')['scenes']]:
            o.call('CreateScene', sceneName=SCENE)
        have = {i['inputName'] for i in o.call('GetInputList')['inputs']}
        window = {'window': WINDOW, 'priority': 2}   # 2 = reconnaître le programme, quel que soit le titre
        wanted = ((IMAGE, 'game_capture', {**window, 'capture_mode': 'window', 'capture_cursor': False}),
                  (DEVICE, 'wasapi_output_capture', {'device_id': device}) if device else (SOUND, 'wasapi_process_output_capture', window))
        for name, kind, conf in wanted:
            if name in have:
                o.call('SetInputSettings', inputName=name, inputSettings=conf)
            else:
                o.call('CreateInput', sceneName=SCENE, inputName=name, inputKind=kind, inputSettings=conf)
        # Une seule des deux sources de son reste audible.
        for name in (SOUND, DEVICE):
            if name in have or name == o.sound:
                o.call('SetInputMute', inputName=name, inputMuted=name != o.sound)
        v = o.call('GetVideoSettings')
        item = o.call('GetSceneItemId', sceneName=SCENE, sourceName=IMAGE)['sceneItemId']
        o.call('SetSceneItemTransform', sceneName=SCENE, sceneItemId=item, sceneItemTransform={
            'positionX': 0, 'positionY': 0, 'boundsType': 'OBS_BOUNDS_SCALE_INNER', 'boundsAlignment': 0,
            'boundsWidth': v['baseWidth'], 'boundsHeight': v['baseHeight']})
        # Micro et son du bureau : coupés pendant la vidéo, pour ne pas enregistrer Discord.
        for name in filter(None, o.call('GetSpecialInputs').values()):
            if not o.call('GetInputMute', inputName=name)['inputMuted']:
                self.undo.append(('SetInputMute', {'inputName': name, 'inputMuted': False}))
                o.call('SetInputMute', inputName=name, inputMuted=True)
        mode = o.call('GetProfileParameter', parameterCategory='Output', parameterName='Mode').get('parameterValue') or 'Simple'
        where = {'parameterCategory': 'AdvOut' if mode == 'Advanced' else 'SimpleOutput', 'parameterName': 'RecFormat2'}
        p = o.call('GetProfileParameter', **where)
        now = p.get('parameterValue') or p.get('defaultParameterValue') or ''
        if 'mp4' not in now:
            major = tuple(int(x) for x in o.call('GetVersion')['obsVersion'].split('-')[0].split('.')[:2])
            self.undo.append(('SetProfileParameter', {**where, 'parameterValue': now or None}))
            o.call('SetProfileParameter', **where, parameterValue='hybrid_mp4' if major >= (30, 2) else 'mp4')
        if bitrate and mode != 'Advanced':
            rate = {'parameterCategory': 'SimpleOutput', 'parameterName': 'VBitrate'}
            p = o.call('GetProfileParameter', **rate)
            self.undo.append(('SetProfileParameter', {**rate, 'parameterValue': p.get('parameterValue')}))
            o.call('SetProfileParameter', **rate, parameterValue=str(bitrate))
        self.undo.append(('SetCurrentProgramScene', {'sceneName': before}))
        o.call('SetCurrentProgramScene', sceneName=SCENE)

    def brightness(self):
        """Luminosité moyenne (0-255) de l'image captée : 0 = écran noir."""
        r = self.obs.call('GetSourceScreenshot', sourceName=SCENE, imageFormat='bmp', imageWidth=64, imageHeight=36)
        raw = base64.b64decode(r['imageData'].split(',', 1)[1])
        pixels = raw[struct.unpack_from('<I', raw, 10)[0]:]
        bpp = struct.unpack_from('<H', raw, 28)[0] // 8
        useful = [b for i, b in enumerate(pixels) if bpp < 4 or i % 4 != 3]
        return sum(useful) / max(1, len(useful))

    def start(self):
        self.obs.peak = 0.0
        self.obs.call('StartRecord')
        self.recording = True

    def stop(self):
        self.recording = False
        path = self.obs.call('StopRecord').get('outputPath', '')
        end = time.time() + 30
        while self.obs.call('GetRecordStatus')['outputActive'] and time.time() < end:
            time.sleep(0.5)
        return os.path.normpath(path) if path else ''

    def restore(self):
        if self.recording:
            try:
                self.stop()
            except ObsError:
                pass
        while self.undo:
            kind, data = self.undo.pop()
            try:
                self.obs.call(kind, ok_missing=True, **data)
            except (ObsError, OSError):
                return False
        return True
