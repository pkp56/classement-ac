"""Agent replays GDSP : fenêtre. Double-clic pour lancer."""
import os, queue, socket, sys, threading, time, traceback
import tkinter as tk
from tkinter import filedialog, messagebox, ttk

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import agent_core as core
import film, jeu, obs

INK, PAPER, IVORY, RED, ORANGE, TEAL = '#0C1412', '#EFE0BE', '#F5EDD8', '#E21717', '#F68B19', '#00726B'
STATES = {'attente': 'En attente', 'pret': 'À envoyer', 'envoi': 'Envoi…', 'envoye': 'Envoyé ✓', 'existe': 'Déjà sur le site', 'ignore': 'Ignoré', 'erreur': 'Échec'}
VIDEOS = {'': '', 'film': 'Résumé…', 'prete': 'À valider', 'envoi': 'Envoi…', 'publiee': 'Publiée ✓', 'erreur': 'Échec', 'non': 'Sans'}
SCAN, CHECK = 10, 60
REST, COUNTDOWN, LATER = 120, 60, 3600   # secondes : calme après le jeu, compte à rebours, report


def documents():
    if os.name == 'nt':
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders') as k:
                return os.path.expandvars(winreg.QueryValueEx(k, 'Personal')[0])
        except OSError:
            pass
    return os.path.join(os.path.expanduser('~'), 'Documents')


def startup_file():
    return os.path.join(os.environ.get('APPDATA', ''), r'Microsoft\Windows\Start Menu\Programs\Startup', 'Agent replays GDSP.cmd')


class App:
    def __init__(self, root, home):
        self.root, self.jobs, self.events = root, queue.Queue(), queue.Queue()
        self.agent = core.Agent(home, lambda t: self.events.put(('log', t)))
        if not self.agent.config['temp']:
            self.agent.config['temp'] = os.path.join(documents(), 'Assetto Corsa', 'replay', 'temp')
        self.next_check, self.closing, self.shown = 0, False, None
        self.home, self.played, self.film_after, self.asking = home, time.time(), 0, None
        root.title('Agent replays GDSP')
        root.configure(bg=INK)
        root.geometry('980x560')
        root.minsize(900, 420)
        style = ttk.Style(root)
        style.theme_use('clam')
        style.configure('.', background=INK, foreground=IVORY, font=('Segoe UI', 10))
        style.configure('Title.TLabel', font=('Segoe UI', 17, 'bold'), foreground=PAPER)
        style.configure('TButton', background=TEAL, foreground=IVORY, padding=(12, 7), borderwidth=0)
        style.map('TButton', background=[('disabled', '#2A3532'), ('active', ORANGE)], foreground=[('disabled', '#8A938F')])
        style.configure('Treeview', background='#16211E', fieldbackground='#16211E', foreground=IVORY, rowheight=30, borderwidth=0)
        style.configure('Treeview.Heading', background='#22302C', foreground=PAPER, font=('Segoe UI', 10, 'bold'), borderwidth=0)
        style.map('Treeview', background=[('selected', TEAL)])
        style.configure('TCheckbutton', background=INK, foreground=IVORY)
        style.map('TCheckbutton', background=[('active', INK)], indicatorcolor=[('selected', ORANGE)])
        style.map('TCombobox', fieldbackground=[('readonly', IVORY)], foreground=[('readonly', INK)], selectbackground=[('readonly', IVORY)], selectforeground=[('readonly', INK)])
        style.configure('TEntry', fieldbackground=IVORY, foreground=INK)
        style.configure('TProgressbar', background=ORANGE, troughcolor='#22302C', borderwidth=0)

        top = ttk.Frame(root, padding=(18, 14, 18, 6))
        top.pack(fill='x')
        ttk.Label(top, text='Agent replays', style='Title.TLabel').pack(side='left')
        ttk.Button(top, text='Réglages', command=self.settings).pack(side='right')
        self.auto = tk.BooleanVar(value=self.agent.config['auto'])
        ttk.Checkbutton(root, text='Envoyer seul les replays complets, une fois Assetto Corsa fermé', variable=self.auto, command=self.set_auto).pack(anchor='w', padx=18)
        self.auto_film = tk.BooleanVar(value=self.agent.config['auto_film'])
        ttk.Checkbutton(root, text='Proposer le résumé vidéo après chaque course envoyée (il démarre seul au bout d’une minute)', variable=self.auto_film, command=self.set_auto).pack(anchor='w', padx=18)
        box = ttk.Frame(root, padding=(18, 10))
        box.pack(fill='both', expand=True)
        cols = (('date', 'Date', 105), ('race', 'Course', 290), ('size', 'Taille', 70), ('state', 'Replay', 115), ('video', 'Vidéo', 90), ('note', 'Remarque', 260))
        self.tree = ttk.Treeview(box, columns=[c[0] for c in cols], show='headings', selectmode='browse')
        for key, label, width in cols:
            self.tree.heading(key, text=label, anchor='w')
            self.tree.column(key, width=width, anchor='w', stretch=key in ('race', 'note'))
        bar = ttk.Scrollbar(box, command=self.tree.yview)
        self.tree.configure(yscrollcommand=bar.set)
        bar.pack(side='right', fill='y')
        self.tree.pack(side='left', fill='both', expand=True)
        for state, colour in (('pret', ORANGE), ('erreur', '#FF8A7A'), ('envoye', '#7FD1C7'), ('ignore', '#8A938F')):
            self.tree.tag_configure(state, foreground=colour)
        self.tree.bind('<<TreeviewSelect>>', lambda _e: self.buttons())
        low = ttk.Frame(root, padding=(18, 4, 18, 14))
        low.pack(fill='x')
        self.send_button = ttk.Button(low, text='Envoyer le replay', command=self.send)
        self.ignore_button = ttk.Button(low, text='Ignorer', command=self.ignore)
        self.film_button = ttk.Button(low, text='Faire le résumé', command=self.film)
        self.see_button = ttk.Button(low, text='Voir', command=self.see)
        self.publish_button = ttk.Button(low, text='Publier la vidéo', command=self.publish)
        for b in (self.send_button, self.film_button, self.see_button, self.publish_button, self.ignore_button):
            b.pack(side='left', padx=(0, 8))
        ttk.Button(top, text='Ajouter un replay', command=self.add).pack(side='right', padx=8)
        ttk.Button(low, text='Vérifier maintenant', command=self.check_now).pack(side='right')
        foot = ttk.Frame(root, padding=(18, 0, 18, 14))
        foot.pack(fill='x')
        self.status = ttk.Label(foot, text='Démarrage…', wraplength=720, justify='left')
        self.status.pack(side='left')
        self.progress = ttk.Progressbar(foot, maximum=1, length=180)
        root.protocol('WM_DELETE_WINDOW', self.close)
        # Un résumé interrompu par un plantage laisse les réglages du jeu à remettre.
        if not core.game_running():
            cfg = os.path.join(os.path.dirname(os.path.dirname(self.agent.config['temp'])), 'cfg')
            for kind, ini, memo in ((jeu.Video, 'video.ini', 'video-a-remettre.json'), (jeu.Sound, 'audio.ini', 'son-a-remettre.json')):
                try:
                    kind(os.path.join(cfg, ini), os.path.join(home, memo)).restore()
                except (OSError, ValueError):
                    self.events.put(('log', 'Réglages du jeu pas remis : vérifie la vidéo et le son dans Content Manager.'))
        self.busy = False
        threading.Thread(target=self.worker, daemon=True).start()
        self.fill()
        self.poll()
        if not self.agent.config['key']:
            root.after(300, self.settings)

    # --- travail en arrière-plan : un seul fil touche aux fichiers et au réseau ---
    def site(self):
        c = self.agent.config
        if not c['key']:
            raise core.AgentError('Colle la clé du site dans les réglages.')
        return core.Site(c['url'], c['key'])

    def worker(self):
        while not self.closing:
            try:
                kind, *args = self.jobs.get(timeout=SCAN)
            except queue.Empty:
                kind, args = 'tick', []
            self.events.put(('busy', kind in ('send', 'film', 'publish')))
            try:
                if kind == 'config':
                    self.agent.config.update(args[0])
                    self.agent.save()
                    self.next_check = 0
                elif kind == 'ignore':
                    self.agent.ignore(args[0])
                elif kind == 'send':
                    self.upload(*args)
                elif kind == 'film':
                    self.make_film(*args)
                elif kind == 'publish':
                    self.publish_video(*args)
                elif kind == 'add':
                    self.next_check = 0
                    for path in args[0]:
                        self.agent.add(path)
                elif kind == 'novideo':
                    self.agent.no_video(args[0])
                elif kind == 'check':
                    self.next_check = 0
                self.agent.scan()
                if time.time() >= self.next_check:
                    self.next_check = time.time() + CHECK
                    self.agent.refresh(self.site())
                    waiting = sum(i['state'] == 'pret' for i in self.agent.items.values())
                    self.events.put(('log', f'{waiting} replay(s) à envoyer.' if waiting else 'Tout est à jour.' + ('' if self.agent.seen is None else f' {self.agent.seen} course(s) vue(s) sur le site.')))
                    if self.agent.config['auto'] and not core.game_running():
                        for name in self.agent.automatic():
                            self.events.put(('busy', True))
                            self.upload(name, False)
                self.propose()
            except (core.AgentError, film.FilmError, obs.ObsError) as e:
                self.events.put(('log', str(e)))
            except Exception as e:  # le fil doit survivre à un imprévu
                self.events.put(('log', f'Problème inattendu : {e}'))
                with open(os.path.join(self.home, 'agent.log'), 'a', encoding='utf-8') as f:
                    f.write(time.strftime('%d/%m %H:%M:%S ') + traceback.format_exc())
            self.events.put(('busy', False))
            self.events.put(('fill', None))

    def ticker(self):
        last = [0.0]

        def tick(text, part):
            if time.time() - last[0] > 0.2:
                last[0] = time.time()
                self.events.put(('progress', (text, part)))
        return tick

    def upload(self, name, replace):
        self.events.put(('fill', None))
        self.agent.send(name, self.site(), replace, self.ticker())
        kept = os.path.exists(self.agent.copy_path(name))
        self.events.put(('log', 'Replay envoyé et vérifié. ' + ('Gardé ici pour le résumé vidéo.' if kept else 'Copie supprimée de ce PC.')))

    def make_film(self, name):
        c = self.agent.config
        screens = jeu.monitors()
        screen = tuple(c['screen'] or screens[-1])
        if screen not in screens:
            raise core.AgentError("L'écran du résumé est introuvable. Allume-le ou change-le dans les réglages.")
        device = None
        if c['device']:
            device = next((d for d in jeu.outputs() if d[1] == c['device'][1]), None)
            if not device:
                raise core.AgentError('La sortie son du résumé est introuvable. Change-la dans les réglages.')
        ac = os.path.dirname(os.path.dirname(c['temp']))

        def say(text):
            self.events.put(('log', text))
            with open(os.path.join(self.home, 'agent.log'), 'a', encoding='utf-8') as f:
                f.write(time.strftime('%d/%m %H:%M:%S ') + text + '\n')
        self.agent.film(name, lambda path: film.Film(ac, self.home, say).make(path, c['minutes'], screen, c['native'], 12000 if c['high'] else 6000, device))
        self.played = time.time()
        say('Vidéo prête : regarde-la, puis publie-la.')

    def publish_video(self, name, replace):
        self.events.put(('fill', None))
        self.agent.publish(name, self.site(), replace, self.ticker())
        self.events.put(('log', 'Vidéo publiée et vérifiée. Fichiers locaux supprimés.'))

    def propose(self):
        """Propose le prochain résumé quand le PC est disponible et le jeu fermé depuis un moment."""
        now = time.time()
        if core.game_running():
            self.played = now
        elif self.agent.config['auto_film'] and now > max(self.played + REST, self.film_after) and not self.asking and not jeu.unavailable():
            name = self.agent.next_film()
            if name:
                self.asking = name
                self.events.put(('ask', name))

    def poll(self):
        refill = False
        try:
            while True:
                kind, value = self.events.get_nowait()
                if kind == 'log':
                    self.status.configure(text=value)
                elif kind == 'fill':
                    refill = True
                elif kind == 'ask':
                    self.ask(value)
                elif kind == 'busy':
                    self.busy = value
                    if value:
                        self.progress.pack(side='right', padx=(10, 0))
                    else:
                        self.progress.pack_forget()
                    self.buttons()
                elif kind == 'progress':
                    self.progress['value'] = value[1]
                    self.status.configure(text=f'{value[0]} : {round(value[1] * 100)} %')
        except queue.Empty:
            pass
        if refill:
            self.fill()
        if not self.closing:
            self.root.after(200, self.poll)

    # --- affichage ---
    def fill(self):
        rows = []
        for name, i in sorted(dict(self.agent.items).items(), key=lambda x: -x[1]['saved']):
            r = i.get('race')
            label = f"{r['event']} · manche {r['round']} · course {r['course']}" if r else f"{i['track']} ({round(i['seconds'] / 60)} min)"
            rows.append((name, (time.strftime('%d/%m %H:%M', time.localtime(i['saved'])), label, f"{i['size'] / 1048576:.0f} Mo", STATES[i['state']], VIDEOS[i.get('video', '')], i['note'] or i.get('video_note', '')), i['state']))
        if rows != self.shown:
            self.shown, chosen = rows, self.tree.selection()
            self.tree.delete(*self.tree.get_children())
            for name, values, state in rows:
                self.tree.insert('', 'end', iid=name, values=values, tags=(state,))
            keep = [c for c in chosen if self.tree.exists(c)] or [r[0] for r in rows if r[2] == 'pret'][:1]
            self.tree.selection_set(keep)
        self.buttons()

    def selected(self):
        s = self.tree.selection()
        return (s[0], self.agent.items.get(s[0])) if s else (None, None)

    def buttons(self):
        _name, i = self.selected()
        state = i['state'] if i else ''
        can = bool(i and i.get('race')) and state in ('pret', 'existe', 'erreur') and not self.busy
        self.send_button.configure(text='Remplacer' if state == 'existe' else 'Envoyer')
        self.send_button.state(['!disabled' if can else 'disabled'])
        self.ignore_button.state(['!disabled' if (state in ('attente', 'pret', 'existe', 'erreur') or (state == 'envoye' and i.get('video', '') in ('', 'prete', 'erreur'))) and not self.busy else 'disabled'])
        self.ignore_button.configure(text='Sans vidéo' if state == 'envoye' else 'Ignorer')
        video = i.get('video', '') if i else ''
        try:
            can_film = bool(i) and not self.busy and self.agent.can_film(_name)
        except KeyError:
            can_film = False
        self.film_button.configure(text='Refaire le résumé' if video == 'prete' else 'Faire le résumé')
        self.film_button.state(['!disabled' if can_film else 'disabled'])
        for b in (self.see_button, self.publish_button):
            b.state(['!disabled' if video == 'prete' and not self.busy else 'disabled'])

    def send(self):
        name, i = self.selected()
        if not i or self.busy:
            return
        replace = i['state'] == 'existe'
        r = i['race']
        question = f"{r['event']}\nManche {r['round']} · course {r['course']}\n"
        if replace:
            question += '\nLe replay déjà sur le site sera remplacé.'
        if i.get('warn'):
            question += '\nAttention : ' + ', '.join(i['warn']) + '.'
        if messagebox.askokcancel('Envoyer ce replay ?', question, parent=self.root):
            self.busy = True
            self.buttons()
            self.jobs.put(('send', name, replace))

    def ignore(self):
        name, i = self.selected()
        if not i:
            return
        if i['state'] != 'envoye':
            self.jobs.put(('ignore', name))
        elif messagebox.askokcancel('Sans vidéo', 'Ne pas publier de vidéo pour cette course ?\nLe replay gardé ici et la vidéo non publiée seront supprimés de ce PC.', parent=self.root):
            self.jobs.put(('novideo', name))

    def launch_film(self, name):
        self.busy = True
        self.buttons()
        self.jobs.put(('film', name))

    def film(self):
        name, i = self.selected()
        if i and not self.busy and messagebox.askokcancel('Faire le résumé ?', "Assetto Corsa va s'ouvrir sur l'écran choisi pendant plusieurs minutes, puis se fermer seul.\n\nNe couvre pas cet écran.", parent=self.root):
            self.launch_film(name)

    def see(self):
        _n, i = self.selected()
        if i and os.path.exists(i.get('video_path') or ''):
            os.startfile(i['video_path'])
        else:
            messagebox.showinfo('Vidéo', 'Le fichier vidéo est introuvable. Refais le résumé.', parent=self.root)

    def publish(self):
        name, i = self.selected()
        if not i or self.busy:
            return
        r, replace = i['race'], bool(i['race'].get('videoOnSite'))
        question = f"{r['event']}\nManche {r['round']} · course {r['course']}\n\nLa vidéo sera visible par tous sur le site."
        if replace:
            question += '\nElle remplacera celle déjà en ligne.'
        if i.get('video_note'):
            question += '\n\nÀ vérifier : ' + i['video_note']
        if messagebox.askokcancel('Publier cette vidéo ?', question, parent=self.root):
            self.busy = True
            self.buttons()
            self.jobs.put(('publish', name, replace))

    def ask(self, name):
        i = self.agent.items.get(name)
        if not i or self.busy:
            self.asking = None
            return
        r, left = i['race'], [COUNTDOWN]
        w = tk.Toplevel(self.root, bg=INK, padx=20, pady=16)
        w.title('Résumé vidéo')
        w.attributes('-topmost', True)
        label = ttk.Label(w, justify='left')
        label.pack(anchor='w', pady=(0, 12))

        def end(go):
            if self.asking != name:
                return
            self.asking = None
            self.film_after = 0 if go else time.time() + LATER
            w.destroy()
            if go and not self.busy:
                self.launch_film(name)

        def count():
            if self.asking != name or not w.winfo_exists():
                return
            if left[0] <= 0:
                return end(True)
            label.configure(text=f"{r['event']} · manche {r['round']} · course {r['course']}\nLe résumé démarre dans {left[0]} s. Assetto Corsa va s'ouvrir.")
            left[0] -= 1
            w.after(1000, count)
        row = ttk.Frame(w)
        row.pack(anchor='w')
        ttk.Button(row, text='Lancer maintenant', command=lambda: end(True)).pack(side='left')
        ttk.Button(row, text='Dans une heure', command=lambda: end(False)).pack(side='left', padx=8)
        w.protocol('WM_DELETE_WINDOW', lambda: end(False))
        count()

    def identify(self):
        for n, (x, y, _w, _h) in enumerate(jeu.monitors()):
            t = tk.Toplevel(self.root, bg=ORANGE)
            t.overrideredirect(True)
            t.geometry(f'220x220+{x + 60}+{y + 60}')
            tk.Label(t, text=str(n + 1), bg=ORANGE, fg=INK, font=('Segoe UI', 90, 'bold')).pack(expand=True)
            t.after(2500, t.destroy)

    def add(self):
        folder = os.path.dirname(self.agent.config['temp'])
        paths = filedialog.askopenfilenames(parent=self.root, title='Ajouter des replays de course', initialdir=folder, filetypes=[('Replays', '*.acreplay')])
        if paths:
            self.status.configure(text='Ajout en cours…')
            self.jobs.put(('add', [os.path.normpath(p) for p in paths]))

    def check_now(self):
        self.status.configure(text='Vérification…')
        self.jobs.put(('check',))

    def set_auto(self):
        self.jobs.put(('config', {'auto': self.auto.get(), 'auto_film': self.auto_film.get()}))

    def settings(self):
        w = tk.Toplevel(self.root, bg=INK, padx=18, pady=16)
        w.title('Réglages')
        w.transient(self.root)
        w.columnconfigure(0, weight=1)
        c, fields = self.agent.config, {}
        for n, (key, label) in enumerate((('url', 'Adresse du site'), ('key', 'Clé (page Replays du site → Agent replays → Créer une clé)'), ('temp', 'Dossier des replays temporaires'))):
            ttk.Label(w, text=label).grid(row=n * 2, column=0, sticky='w', pady=(6, 2))
            fields[key] = ttk.Entry(w, width=72, show='•' if key == 'key' else '')
            fields[key].insert(0, c[key])
            fields[key].grid(row=n * 2 + 1, column=0, sticky='ew')

        def browse():
            d = filedialog.askdirectory(parent=w, initialdir=fields['temp'].get())
            if d:
                fields['temp'].delete(0, 'end')
                fields['temp'].insert(0, os.path.normpath(d))
        ttk.Button(w, text='Parcourir', command=browse).grid(row=5, column=1, padx=(8, 0))
        boot = tk.BooleanVar(value=os.name == 'nt' and os.path.exists(startup_file()))
        ttk.Checkbutton(w, text='Lancer avec Windows', variable=boot).grid(row=6, column=0, sticky='w', pady=12)
        ttk.Label(w, text='Résumé vidéo', font=('Segoe UI', 12, 'bold')).grid(row=8, column=0, sticky='w', pady=(4, 6))
        on = {k: tk.BooleanVar(value=c[k]) for k in ('video', 'native', 'high')}
        ttk.Checkbutton(w, text='Garder les replays envoyés pour en faire une vidéo', variable=on['video']).grid(row=9, column=0, sticky='w')
        ttk.Checkbutton(w, text="Jeu à la résolution de l'écran (plus net, même taille de fichier)", variable=on['native']).grid(row=10, column=0, sticky='w')
        ttk.Checkbutton(w, text='Haute qualité (environ 90 Mo par minute au lieu de 45)', variable=on['high']).grid(row=11, column=0, sticky='w')
        screens, sounds = jeu.monitors(), []
        try:
            current = jeu.Sound(os.path.join(os.path.dirname(os.path.dirname(c['temp'])), 'cfg', 'audio.ini'), '').current()
            sounds = [d for d in jeu.outputs() if d[0] != current]
        except (OSError, ValueError):
            pass
        names = [f'Écran {n + 1} en partant de la gauche, {s[2]} × {s[3]}' + (' (principal)' if s[:2] == (0, 0) else '') for n, s in enumerate(screens)]
        picks = {}
        for n, (key, label, values, chosen) in enumerate((
                ('screen', 'Écran du résumé', names, screens.index(tuple(c['screen'])) if c['screen'] and tuple(c['screen']) in screens else len(screens) - 1),
                ('minutes', 'Durée maximale', [f'{m} minutes' for m in range(3, 11)], int(c['minutes']) - 3),
                ('device', 'Son du jeu (choisis une sortie que rien d’autre n’utilise)', ['Dans mon casque, comme en jeu'] + [d[0] for d in sounds],
                 next((k + 1 for k, d in enumerate(sounds) if c['device'] and d[1] == c['device'][1]), 0)))):
            ttk.Label(w, text=label).grid(row=12 + n * 2, column=0, sticky='w', pady=(8, 2))
            picks[key] = ttk.Combobox(w, state='readonly', values=values, width=69)
            picks[key].current(chosen)
            picks[key].grid(row=13 + n * 2, column=0, sticky='ew')
        ttk.Button(w, text='Numéros', command=self.identify).grid(row=13, column=1, padx=(8, 0))

        def done():
            values = {k: f.get().strip() for k, f in fields.items()}
            try:
                core.Site(values['url'], values['key'])
                if os.name == 'nt':
                    if boot.get():
                        with open(startup_file(), 'w', encoding='mbcs') as f:
                            f.write(f'@start "" "{sys.executable}" "{os.path.abspath(__file__)}"\n')
                    elif os.path.exists(startup_file()):
                        os.remove(startup_file())
            except (core.AgentError, OSError) as e:
                messagebox.showerror('Réglages', str(e), parent=w)
                return
            values.update({k: v.get() for k, v in on.items()}, screen=list(screens[picks['screen'].current()]), minutes=picks['minutes'].current() + 3)
            values['device'] = list(sounds[picks['device'].current() - 1]) if picks['device'].current() > 0 else None
            self.jobs.put(('config', values))
            w.destroy()
        ttk.Button(w, text='Enregistrer', command=done).grid(row=20, column=0, sticky='w', pady=(16, 0))

    def close(self):
        if any(i.get('video') == 'film' for i in self.agent.items.values()):
            return messagebox.showinfo('Résumé en cours', "Pour arrêter, ferme Assetto Corsa : l'agent remettra tes réglages.", parent=self.root)
        if self.busy and not messagebox.askokcancel('Envoi en cours', "Fermer maintenant arrête l'envoi. Il faudra le relancer.", parent=self.root):
            return
        self.closing = True
        self.root.destroy()


def main():
    lock = socket.socket()
    try:
        lock.bind(('127.0.0.1', 47653))   # une seule fenêtre à la fois
    except OSError:
        root = tk.Tk()
        root.withdraw()
        messagebox.showinfo('Agent replays GDSP', "L'agent est déjà ouvert.")
        return
    home = os.path.join(os.environ.get('LOCALAPPDATA') or os.path.expanduser('~'), 'GDSP Agent replays')
    os.makedirs(home, exist_ok=True)
    jeu.dpi_aware()
    root = tk.Tk()
    App(root, home)
    root.mainloop()


if __name__ == '__main__':
    main()
