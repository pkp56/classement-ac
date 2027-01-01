"""Essai du résumé GDSP : réglages du jeu et fenêtre. Python 3.9+, aucune installation."""
import ctypes, json, os, re, subprocess

KEYS = ('FULLSCREEN', 'WIDTH', 'HEIGHT')


PLACE = '_EXT_PLACEMENT'   # écran mémorisé par CSP : le jeu le change pendant le résumé


def patch_video(raw, values, optional=(), name='VIDEO'):
    """Change des clés d'une section sans toucher au reste. Renvoie (texte, anciennes valeurs)."""
    lines, section, old = raw.decode('latin-1').splitlines(keepends=True), '', {}
    for n, line in enumerate(lines):
        m = re.match(r'\s*\[(.+?)\]', line)
        if m:
            section = m.group(1).upper()
            continue
        m = re.match(r'(\s*(\w+)\s*=)([^\r\n]*)(\r?\n?)$', line)
        if section == name and m and m.group(2).upper() in values:
            key = m.group(2).upper()
            old[key] = m.group(3)
            lines[n] = m.group(1) + str(values[key]) + m.group(4)
    missing = set(values) - set(old) - set(optional)
    if missing:
        raise ValueError('Réglages du jeu inattendus : ' + ', '.join(sorted(missing)))
    return ''.join(lines).encode('latin-1'), old


class Video:
    """Modifie video.ini pour l'essai et garde de quoi le remettre, même après un plantage."""

    def __init__(self, ini, memo):
        self.ini, self.memo = ini, memo

    def _write(self, data):
        tmp = self.ini + '.gdsp.tmp'
        with open(tmp, 'wb') as f:
            f.write(data)
        os.replace(tmp, self.ini)

    def _read(self):
        with open(self.ini, 'rb') as f:
            return f.read()

    def pending(self):
        return os.path.exists(self.memo)

    def windowed(self, width, height):
        if self.pending():
            self.restore()
        data, old = patch_video(self._read(), {'FULLSCREEN': 0, 'WIDTH': width, 'HEIGHT': height})
        m = re.search(rb'^\s*_EXT_PLACEMENT\s*=([^\r\n]*)', data, re.M | re.I)
        if m:
            old[PLACE] = m.group(1).decode('latin-1')
        with open(self.memo, 'w', encoding='utf-8') as f:
            json.dump(old, f)
        self._write(data)

    def still_windowed(self):
        return patch_video(self._read(), {'FULLSCREEN': 0})[1]['FULLSCREEN'].strip() == '0'

    def restore(self):
        if not self.pending():
            return False
        with open(self.memo, encoding='utf-8') as f:
            old = json.load(f)
        self._write(patch_video(self._read(), old, (PLACE,))[0])
        os.remove(self.memo)
        return True


class Sound(Video):
    """Sortie son du jeu (audio.ini), remise de la même façon."""

    def current(self):
        return patch_video(self._read(), {'DRIVER_NAME': ''}, name='SETTINGS')[1]['DRIVER_NAME'].strip().encode('latin-1').decode('utf-8', 'replace')

    def use(self, device):
        if self.pending():
            self.restore()
        data, old = patch_video(self._read(), {'DRIVER_NAME': device.encode('utf-8').decode('latin-1')}, name='SETTINGS')
        with open(self.memo, 'w', encoding='utf-8') as f:
            json.dump(old, f)
        self._write(data)

    def restore(self):
        if not self.pending():
            return False
        with open(self.memo, encoding='utf-8') as f:
            old = json.load(f)
        self._write(patch_video(self._read(), old, name='SETTINGS')[0])
        os.remove(self.memo)
        return True


def outputs():
    """Sorties son actives de Windows : [(nom affiché, identifiant OBS)]."""
    import winreg
    base, found = r'SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Render', []
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, base, 0, winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as root:
        for n in range(winreg.QueryInfoKey(root)[0]):
            guid = winreg.EnumKey(root, n)
            try:
                with winreg.OpenKey(root, guid) as k:
                    if winreg.QueryValueEx(k, 'DeviceState')[0] != 1:
                        continue
                with winreg.OpenKey(root, guid + r'\Properties') as k:
                    label = winreg.QueryValueEx(k, '{a45c254e-df1c-4efd-8020-67d146a850e0},2')[0]
                    device = winreg.QueryValueEx(k, '{b3f8fa53-0004-438e-9003-51a46e139bfc},6')[0]
            except OSError:
                continue
            found.append((f'{label} ({device})', '{0.0.0.00000000}.' + guid))
    return sorted(found)


def children(table, pid):
    """Programmes que Windows rattache au jeu : leur son part avec le sien. table = {pid: (parent, nom)}."""
    out = set()
    for p, (_parent, name) in table.items():
        seen, q = set(), p
        while q in table and q not in seen and q != pid:
            seen.add(q)
            q = table[q][0]
        if q == pid and p != pid:
            out.add(name)
    return sorted(out)


def game_pid():
    out = subprocess.run(['tasklist', '/FI', 'IMAGENAME eq acs.exe', '/FO', 'CSV', '/NH'], capture_output=True, text=True, errors='replace', timeout=15, creationflags=0x08000000).stdout
    m = re.search(r'"acs\.exe","(\d+)"', out, re.I)
    return int(m.group(1)) if m else 0


if os.name == 'nt':
    from ctypes import wintypes as w
    user = ctypes.WinDLL('user32', use_last_error=True)
    MONITORPROC = ctypes.WINFUNCTYPE(w.BOOL, w.HMONITOR, w.HDC, ctypes.POINTER(w.RECT), w.LPARAM)
    WINDOWPROC = ctypes.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    user.EnumDisplayMonitors.argtypes = [w.HDC, ctypes.POINTER(w.RECT), MONITORPROC, w.LPARAM]
    user.EnumWindows.argtypes = [WINDOWPROC, w.LPARAM]
    user.GetWindowThreadProcessId.argtypes = [w.HWND, ctypes.POINTER(w.DWORD)]
    user.GetWindowThreadProcessId.restype = w.DWORD
    user.GetWindowLongPtrW.argtypes, user.GetWindowLongPtrW.restype = [w.HWND, ctypes.c_int], ctypes.c_ssize_t
    user.SetWindowLongPtrW.argtypes, user.SetWindowLongPtrW.restype = [w.HWND, ctypes.c_int, ctypes.c_ssize_t], ctypes.c_ssize_t
    user.SetWindowPos.argtypes = [w.HWND, w.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, w.UINT]
    user.GetWindowRect.argtypes = [w.HWND, ctypes.POINTER(w.RECT)]
    for name in ('IsWindowVisible', 'IsIconic'):
        getattr(user, name).argtypes = [w.HWND]
    user.GetForegroundWindow.restype = w.HWND

    def dpi_aware():
        try:
            user.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            user.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
        except AttributeError:
            user.SetProcessDPIAware()

    def monitors():
        found = []

        def each(_m, _dc, rect, _p):
            r = rect.contents
            found.append((r.left, r.top, r.right - r.left, r.bottom - r.top))
            return True
        user.EnumDisplayMonitors(None, None, MONITORPROC(each), 0)
        return sorted(found)

    def game_window(pid):
        best = [0, 0]

        def each(hwnd, _p):
            owner = w.DWORD()
            user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
            if owner.value == pid and user.IsWindowVisible(hwnd):
                r = w.RECT()
                user.GetWindowRect(hwnd, ctypes.byref(r))
                area = (r.right - r.left) * (r.bottom - r.top)
                if area > best[1]:
                    best[:] = [hwnd, area]
            return True
        user.EnumWindows(WINDOWPROC(each), 0)
        return best[0] if best[1] > 200_000 or (best[0] and user.IsIconic(best[0])) else 0

    def place(hwnd, screen):
        """Sans bordure, sur l'écran choisi, sans prendre la main sur la souris ni le clavier."""
        style = user.GetWindowLongPtrW(hwnd, -16)
        wanted = style & ~0x00CF0000   # titre, bord, menu, agrandir, réduire
        if wanted != style:
            user.SetWindowLongPtrW(hwnd, -16, wanted)
        user.SetWindowPos(hwnd, None, *screen, 0x0004 | 0x0010 | 0x0020)

    def state(hwnd, screen):
        r = w.RECT()
        user.GetWindowRect(hwnd, ctypes.byref(r))
        return {'minimized': bool(user.IsIconic(hwnd)), 'focused': user.GetForegroundWindow() == hwnd,
                'placed': (r.left, r.top, r.right - r.left, r.bottom - r.top) == tuple(screen)}


if os.name == 'nt':
    user.WindowFromPoint.argtypes, user.WindowFromPoint.restype = [w.POINT], w.HWND
    user.GetAncestor.argtypes, user.GetAncestor.restype = [w.HWND, w.UINT], w.HWND
    user.OpenInputDesktop.argtypes, user.OpenInputDesktop.restype = [w.DWORD, w.BOOL, w.DWORD], w.HANDLE
    user.CloseDesktop.argtypes = [w.HANDLE]

    def covered(hwnd, screen):
        """Part de la fenêtre du jeu cachée par d'autres fenêtres (0 à 1)."""
        x, y, wide, high = screen
        points = [(x + wide * (i + .5) / 8, y + high * (j + .5) / 5) for i in range(8) for j in range(5)]
        hidden = sum(user.GetAncestor(user.WindowFromPoint(w.POINT(int(a), int(b))), 2) != hwnd for a, b in points)
        return hidden / len(points)

    def unavailable():
        """Raison pour laquelle le résumé ne peut pas tourner maintenant, ou ''."""
        if user.GetSystemMetrics(0x1000):
            return 'Bureau à distance ouvert : le résumé doit être lancé devant le PC de jeu.'
        desk = user.OpenInputDesktop(0, False, 0x0100)
        if not desk:
            return 'Le PC est verrouillé.'
        user.CloseDesktop(desk)
        return ''

    class _Entry(ctypes.Structure):
        _fields_ = [('dwSize', w.DWORD), ('cntUsage', w.DWORD), ('pid', w.DWORD), ('heap', ctypes.c_size_t), ('module', w.DWORD),
                    ('threads', w.DWORD), ('parent', w.DWORD), ('pri', w.LONG), ('flags', w.DWORD), ('exe', w.WCHAR * 260)]

    def processes():
        k = ctypes.WinDLL('kernel32', use_last_error=True)
        k.CreateToolhelp32Snapshot.argtypes, k.CreateToolhelp32Snapshot.restype = [w.DWORD, w.DWORD], w.HANDLE
        for f in (k.Process32FirstW, k.Process32NextW):
            f.argtypes = [w.HANDLE, ctypes.POINTER(_Entry)]
        k.CloseHandle.argtypes = [w.HANDLE]
        snap, e, table = k.CreateToolhelp32Snapshot(2, 0), _Entry(), {}
        e.dwSize = ctypes.sizeof(_Entry)
        ok = k.Process32FirstW(snap, ctypes.byref(e))
        while ok:
            table[e.pid] = (e.parent, e.exe)
            ok = k.Process32NextW(snap, ctypes.byref(e))
        k.CloseHandle(snap)
        return table
