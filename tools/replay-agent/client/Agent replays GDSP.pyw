"""Agent replays GDSP : fenêtre. Double-clic pour lancer."""
import os, queue, socket, sys, threading, time
import tkinter as tk
from tkinter import filedialog, messagebox, ttk

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import agent_core as core

INK, PAPER, IVORY, RED, ORANGE, TEAL = '#0C1412', '#EFE0BE', '#F5EDD8', '#E21717', '#F68B19', '#00726B'
STATES = {'attente': 'En attente', 'pret': 'À envoyer', 'envoi': 'Envoi…', 'envoye': 'Envoyé ✓', 'existe': 'Déjà sur le site', 'ignore': 'Ignoré', 'erreur': 'Échec'}
SCAN, CHECK = 10, 60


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
        root.title('Agent replays GDSP')
        root.configure(bg=INK)
        root.geometry('900x520')
        root.minsize(680, 400)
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
        style.configure('TEntry', fieldbackground=IVORY, foreground=INK)
        style.configure('TProgressbar', background=ORANGE, troughcolor='#22302C', borderwidth=0)

        top = ttk.Frame(root, padding=(18, 14, 18, 6))
        top.pack(fill='x')
        ttk.Label(top, text='Agent replays', style='Title.TLabel').pack(side='left')
        ttk.Button(top, text='Réglages', command=self.settings).pack(side='right')
        self.auto = tk.BooleanVar(value=self.agent.config['auto'])
        ttk.Checkbutton(root, text='Envoyer seul les replays complets, une fois Assetto Corsa fermé', variable=self.auto, command=self.set_auto).pack(anchor='w', padx=18)
        box = ttk.Frame(root, padding=(18, 10))
        box.pack(fill='both', expand=True)
        cols = (('date', 'Date', 105), ('race', 'Course', 290), ('size', 'Taille', 70), ('state', 'État', 120), ('note', 'Remarque', 270))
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
        self.send_button = ttk.Button(low, text='Envoyer', command=self.send)
        self.ignore_button = ttk.Button(low, text='Ignorer', command=self.ignore)
        self.send_button.pack(side='left')
        self.ignore_button.pack(side='left', padx=8)
        ttk.Button(low, text='Vérifier maintenant', command=self.check_now).pack(side='left')
        self.progress = ttk.Progressbar(low, maximum=1, length=150)
        self.status = ttk.Label(low, text='Démarrage…', wraplength=360, justify='right')
        self.status.pack(side='right')
        root.protocol('WM_DELETE_WINDOW', self.close)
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
            self.events.put(('busy', kind == 'send'))
            try:
                if kind == 'config':
                    self.agent.config.update(args[0])
                    self.agent.save()
                    self.next_check = 0
                elif kind == 'ignore':
                    self.agent.ignore(args[0])
                elif kind == 'send':
                    self.upload(*args)
                elif kind == 'check':
                    self.next_check = 0
                self.agent.scan()
                if time.time() >= self.next_check:
                    self.next_check = time.time() + CHECK
                    self.agent.refresh(self.site())
                    waiting = sum(i['state'] == 'pret' for i in self.agent.items.values())
                    self.events.put(('log', f'{waiting} replay(s) à envoyer.' if waiting else 'Tout est à jour.'))
                    if self.agent.config['auto'] and not core.game_running():
                        for name in self.agent.automatic():
                            self.events.put(('busy', True))
                            self.upload(name, False)
            except core.AgentError as e:
                self.events.put(('log', str(e)))
            except Exception as e:  # le fil doit survivre à un imprévu
                self.events.put(('log', f'Problème inattendu : {e}'))
            self.events.put(('busy', False))
            self.events.put(('fill', None))

    def upload(self, name, replace):
        last = [0.0]

        def tick(text, part):
            if time.time() - last[0] > 0.2:
                last[0] = time.time()
                self.events.put(('progress', (text, part)))
        self.events.put(('fill', None))
        self.agent.send(name, self.site(), replace, tick)
        self.events.put(('log', 'Replay envoyé et vérifié. Copie supprimée de ce PC.'))

    def poll(self):
        refill = False
        try:
            while True:
                kind, value = self.events.get_nowait()
                if kind == 'log':
                    self.status.configure(text=value)
                elif kind == 'fill':
                    refill = True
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
            rows.append((name, (time.strftime('%d/%m %H:%M', time.localtime(i['saved'])), label, f"{i['size'] / 1048576:.0f} Mo", STATES[i['state']], i['note']), i['state']))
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
        self.ignore_button.state(['!disabled' if state in ('attente', 'pret', 'existe', 'erreur') and not self.busy else 'disabled'])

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
        if i:
            self.jobs.put(('ignore', name))

    def check_now(self):
        self.status.configure(text='Vérification…')
        self.jobs.put(('check',))

    def set_auto(self):
        self.jobs.put(('config', {'auto': self.auto.get()}))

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
            self.jobs.put(('config', values))
            w.destroy()
        ttk.Button(w, text='Enregistrer', command=done).grid(row=7, column=0, sticky='w')

    def close(self):
        if self.busy and not messagebox.askokcancel('Envoi en cours', "Fermer maintenant arrête l'envoi. Il reprendra du début au prochain lancement.", parent=self.root):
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
    root = tk.Tk()
    App(root, home)
    root.mainloop()


if __name__ == '__main__':
    main()
