/* GDSP Race Control — page unique : événements, éditeur, serveurs CM1/CM2, journal.
   Même page pour l'admin du site et pour l'appli Windows. Texte inséré par
   textContent uniquement. */
(function () {
  'use strict';
  const api = (url, opts) => (window.gdspAuth ? window.gdspAuth.fetch(url, opts) : fetch(url, opts));
  const $ = id => document.getElementById(id);
  const S = { tab: 'events', events: [], servers: [], caps: {}, inventory: null, editing: null, pick: {}, logTimer: null, stateTimer: null };
  const PHASES = {
    running: ['En marche', 'ok'], starting: ['Démarrage…', 'warn'], crashed: ['Arrêté tout seul', 'err'],
    stopped: ['Arrêté', ''], 'running-cm': ['Lancé hors Race Control', 'info'], unknown: ['État inconnu', 'warn']
  };

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k instanceof Node ? k : String(k));
    return n;
  }
  function flash(text, isError) {
    const f = $('flash');
    f.hidden = !text; f.textContent = text || ''; f.className = 'flash' + (isError ? ' err' : '');
    if (text && !isError) setTimeout(() => { if (f.textContent === text) f.hidden = true; }, 6000);
  }
  async function json(url, opts) {
    // Le site répond toujours en moins de 25 s ; au-delà, on le dit au lieu d'une page vide.
    // Installer un mod est plus long : timeoutMs l'autorise.
    const { timeoutMs = 25000, ...init } = opts || {};
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    let res;
    try { res = await api(url, Object.assign({}, init, ctrl ? { signal: ctrl.signal } : {})); }
    catch (e) { throw new Error(e && e.name === 'AbortError' ? 'Le site ne répond pas (plus de ' + (timeoutMs < 60000 ? Math.round(timeoutMs / 1000) + ' s' : Math.round(timeoutMs / 60000) + ' min') + ').' : 'Site injoignable : ' + (e && e.message || e)); }
    finally { if (timer) clearTimeout(timer); }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { showLogin(); throw new Error('Connexion administrateur requise.'); }
    if (!res.ok) throw Object.assign(new Error(data.error || (res.status === 404 ? 'Page introuvable sur le site (404) : le site a-t-il bien redémarré après la mise à jour ?' : 'Erreur ' + res.status)), { status: res.status });
    return data;
  }
  const post = (url, body, method, timeoutMs) => json(url, { timeoutMs, method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

  // ── Connexion ──────────────────────────────────────────────────────────────
  function showLogin() {
    $('login').hidden = false; $('tabs').hidden = true;
    document.querySelectorAll('.tab').forEach(t => { t.hidden = true; });
  }
  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: fd.get('username'), password: fd.get('password') }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Connexion refusée.');
      $('login').hidden = true; boot();
    } catch (err) { flash(err.message, true); }
  });

  // ── Onglets ────────────────────────────────────────────────────────────────
  function show(tab) {
    S.tab = tab;
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab').forEach(t => { t.hidden = t.id !== 'tab-' + tab; });
    if (tab === 'servers') { refreshLog(); window.GDSPRcLive.open(); }
    if (tab === 'journal') { loadPenalties(); window.GDSPRcTools.loadAudit(); }
    if (tab === 'mods') window.GDSPRcMods.open();
  }
  document.querySelectorAll('#tabs button[data-tab]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.tab === 'editor' && !S.editing) openEditor(null);
    else show(b.dataset.tab);
  }));

  // ── État ───────────────────────────────────────────────────────────────────
  async function loadState() {
    if (S.loadingState) return S.loadingState;
    S.loadingState = json('/api/rc/state').finally(() => { S.loadingState = null; });
    const data = await S.loadingState;
    S.events = data.events || []; S.servers = data.servers || []; S.caps = data.capabilities || {};
    S.scriptOrigin = data.scriptOrigin || window.location.origin;
    // « En place » et pénalités : publics, facultatifs (la page marche sans).
    const [st, pen] = await Promise.all([
      json('/api/race-control/status').catch(() => null),
      json('/api/race-control/penalties?limit=100').catch(() => null)
    ]);
    S.inPlace = st && st.servers || []; S.penalties = pen && pen.items || [];
    renderEvents(); renderServers();
  }

  function eventSummary(ev) {
    const s = ev.sessions, parts = [];
    if (s.practice.enabled) parts.push('Essais ' + s.practice.minutes + ' min');
    if (s.qualify.enabled) parts.push('Qualif ' + s.qualify.minutes + ' min');
    if (s.race.enabled) parts.push('Course ' + (s.race.mode === 'laps' ? s.race.laps + ' tours' : s.race.minutes + ' min') + (s.race.reversedGrid ? ' + deuxième course, grille inversée' : ''));
    const grid = ev.drivers && ev.drivers.length ? ' · ' + ev.drivers.length + ' inscrit(s)' + (ev.rules.lockedEntryList ? ', grille fermée' : '') : '';
    const rc = ev.raceControl || {};
    const script = rc.mode === 'event' ? 'script GDSP' + (Object.keys(rc.settings || {}).length ? ' (' + Object.keys(rc.settings).length + ' réglage(s) modifié(s))' : '') : rc.mode === 'url' ? 'script par adresse' : 'sans script';
    return ev.track + (ev.layout ? ' (' + ev.layout + ')' : '') + ' · ' + ev.cars.map(c => c.model + ' ×' + c.count).join(', ') + grid + ' · ' + parts.join(', ') + ' · ' + script;
  }
  function renderEvents() {
    const list = $('eventList'); list.replaceChildren();
    if (!S.events.length) { list.append(el('p', { class: 'hint' }, 'Aucun événement. Crée le premier avec « Nouvel événement ».')); return; }
    for (const ev of S.events) {
      list.append(el('div', { class: 'item' },
        el('div', {}, el('b', {}, ev.name), el('div', { class: 'meta' }, eventSummary(ev))),
        el('div', { class: 'acts' },
          el('button', { class: 'btn btn-sm', type: 'button', onclick: () => openEditor(ev) }, 'Modifier'),
          el('button', { class: 'btn btn-sm', type: 'button', onclick: () => openEditor({ ...ev, id: '', copyOf: ev.id, name: (ev.name + ' (copie)').slice(0, 60) }) }, 'Dupliquer'),
          ...S.servers.map(sv => el('button', { class: 'btn btn-sm btn-gold', type: 'button', disabled: !S.caps.canControl || null, title: S.caps.canControl ? '' : 'Lancement possible seulement sur le PC des serveurs', onclick: () => startServer(sv, ev) }, 'Lancer sur ' + sv.label)),
          el('button', { class: 'btn btn-sm', type: 'button', onclick: () => previewFiles(ev) }, 'Voir les fichiers'),
          el('button', { class: 'btn btn-sm', type: 'button', onclick: () => exportAssettoHosting(ev) }, 'AssettoHosting'),
          el('button', { class: 'btn btn-sm', type: 'button', onclick: () => window.GDSPRcTools.openShare(ev) }, 'Mods pour les pilotes'),
          el('button', { class: 'btn btn-sm btn-red', type: 'button', onclick: () => removeEvent(ev) }, 'Supprimer'))));
    }
  }

  // ── Éditeur ────────────────────────────────────────────────────────────────
  async function loadInventory() {
    if (S.inventory) return S.inventory;
    try {
      S.inventory = await json('/api/server-manager/inventory');
      $('inventoryHint').textContent = S.inventory.tracks.length + ' circuits et ' + S.inventory.cars.length + ' voitures trouvés dans tes dossiers content.';
    } catch (e) {
      S.inventory = { cars: [], tracks: [] };
      $('inventoryHint').textContent = 'Liste des circuits et voitures indisponible (' + e.message + ') : saisie manuelle.';
    }
    return S.inventory;
  }
  // Liste déroulante complète + champ « chercher » qui la filtre. Sans inventaire : saisie libre.
  function picker(ids, value, { placeholder = '', onchange } = {}) {
    if (!ids.length) {
      const input = el('input', { value: value || '', placeholder, required: true });
      if (onchange) input.addEventListener('change', onchange);
      return { node: input, field: input, get: () => input.value.trim() };
    }
    const search = el('input', { type: 'search', placeholder: 'Chercher parmi ' + ids.length + '…', 'aria-label': 'Chercher' });
    const sel = el('select', { required: true });
    const fill = () => {
      const q = search.value.trim().toLowerCase(), cur = sel.value || value || '';
      const list = ids.filter(id => !q || id.toLowerCase().includes(q) || id === cur);
      if (cur && !ids.includes(cur) && !list.includes(cur)) list.unshift(cur);
      sel.replaceChildren(el('option', { value: '' }, '— ' + placeholder + ' —'), ...list.map(id => el('option', { value: id }, id + (ids.includes(id) ? '' : ' (introuvable)'))));
      sel.value = cur;
    };
    search.addEventListener('input', () => {
      fill();
      const hits = [...sel.options].filter(o => o.value);
      if (search.value.trim() && hits.length === 1 && sel.value !== hits[0].value) { sel.value = hits[0].value; if (onchange) onchange(); }
    });
    if (onchange) sel.addEventListener('change', onchange);
    fill();
    return { node: el('div', { class: 'picker' }, search, sel), field: sel, get: () => sel.value };
  }
  function trackPicker(value) {
    S.track = picker((S.inventory.tracks || []).map(t => t.id), value, { placeholder: 'choisir le circuit', onchange: () => fillLayouts(S.track.get(), '') });
    $('trackSlot').replaceChildren(S.track.node);
  }
  function fillLayouts(trackId, selected) {
    const sel = $('eventForm').elements.layout;
    const t = (S.inventory && S.inventory.tracks || []).find(x => x.id === trackId);
    const layouts = t ? t.layouts : [];
    // Circuit à variantes : AC exige une variante, pas de choix « aucune ».
    sel.replaceChildren(...(layouts.length ? [] : [el('option', { value: '' }, '— aucune —')]), ...layouts.map(l => el('option', { value: l }, l)));
    if (selected && !layouts.includes(selected)) sel.append(el('option', { value: selected }, selected));
    sel.value = selected || (layouts[0] || '');
  }
  function carRow(car) {
    const cars = S.inventory && S.inventory.cars || [];
    const skin = el('select', {});
    const count = el('input', { type: 'number', min: 1, max: 60, value: car.count || 1 });
    let wanted = car.skin || '';
    const updateSkins = () => {
      const c = cars.find(x => x.id === model.get());
      const list = c ? c.skins.slice() : [];
      if (wanted && !list.includes(wanted)) list.unshift(wanted);
      skin.replaceChildren(el('option', { value: '' }, 'skin par défaut'), ...list.map(s => el('option', { value: s }, s)));
      skin.value = list.includes(wanted) ? wanted : '';
    };
    const model = picker(cars.map(c => c.id), car.model || '', { placeholder: 'choisir la voiture', onchange: () => { wanted = ''; updateSkins(); refreshDriverModels(); } });
    skin.addEventListener('change', () => { wanted = skin.value; });
    count.addEventListener('input', updateTotal);
    const row = el('div', { class: 'car-row' },
      el('label', { class: 'car-model' }, 'Voiture', model.node), el('label', {}, 'Skin', skin), el('label', {}, 'Places', count),
      el('button', { class: 'btn btn-sm', type: 'button', onclick: () => { row.remove(); updateTotal(); refreshDriverModels(); } }, 'Retirer'));
    row._get = () => ({ model: model.get(), skin: skin.value, count: Number(count.value) || 1 });
    updateSkins();
    return row;
  }
  // ── Grille : pilotes inscrits ──
  function eventModels() {
    return [...new Set([...$('carRows').children].map(r => r._get ? r._get().model : '').filter(Boolean))];
  }
  function driverRow(d) {
    const name = el('input', { maxlength: 40, value: d.name || '', placeholder: 'Nom' });
    const guid = el('input', { inputmode: 'numeric', pattern: '\\d{17}', maxlength: 17, value: d.guid || '', placeholder: '7656119…' });
    const model = el('select', {});
    const team = el('input', { maxlength: 40, value: d.team || '', placeholder: 'facultatif' });
    const ballast = el('input', { type: 'number', min: 0, max: 150, value: d.ballast || 0 });
    const restrictor = el('input', { type: 'number', min: 0, max: 100, value: d.restrictor || 0 });
    let wanted = d.model || '';
    const fillModels = () => {
      const models = eventModels();
      if (wanted && !models.includes(wanted)) models.push(wanted);
      model.replaceChildren(...models.map(m => el('option', { value: m }, m)));
      if (wanted) model.value = wanted;
    };
    model.addEventListener('change', () => { wanted = model.value; });
    const row = el('div', { class: 'driver-row' },
      el('label', {}, 'Pilote', name), el('label', {}, 'GUID Steam', guid), el('label', {}, 'Voiture', model),
      el('label', {}, 'Équipe', team), el('label', {}, 'Lest (kg)', ballast), el('label', {}, 'Bride (%)', restrictor),
      el('button', { class: 'btn btn-sm', type: 'button', onclick: () => row.remove() }, 'Retirer'));
    row._refresh = fillModels;
    row._get = () => ({ name: name.value.trim(), guid: guid.value.trim(), model: model.value, team: team.value.trim(), ballast: Number(ballast.value) || 0, restrictor: Number(restrictor.value) || 0 });
    fillModels();
    return row;
  }
  function refreshDriverModels() { for (const r of $('driverRows').children) if (r._refresh) r._refresh(); }
  const GRIP = { dusty: [86, 1, 50, 30], old: [89, 3, 80, 50], slow: [96, 1, 80, 300], green: [95, 2, 90, 132], fast: [98, 2, 80, 700], optimum: [100, 0, 100, 1] };
  function applyGripPreset() {
    const f = $('eventForm').elements, v = GRIP[f.gripPreset.value];
    for (const k of ['gripStart', 'gripRandomness', 'gripTransfer', 'gripLapGain']) f[k].readOnly = !!v;
    if (v) [f.gripStart.value, f.gripRandomness.value, f.gripTransfer.value, f.gripLapGain.value] = v;
  }
  function syncPasswordField() {
    const f = $('eventForm').elements, custom = f.passwordMode.value === 'custom';
    $('eventPasswordLabel').hidden = !custom;
    f.eventPassword.placeholder = S.editing && S.editing.rules && S.editing.rules.hasPassword ? 'vide = inchangé' : '';
  }
  // ── Réglages du script (étape 3) ──
  const ENC = window.GDSPRaceEncoder || { CFG_DEFAULTS: {}, PRESETS: [] };
  const RCS = window.GDSPRcSettings;
  function rcField([key, label, type, opt]) {
    let input;
    if (type === 'bool') {
      input = el('input', { type: 'checkbox', 'data-rc': key });
      return el('label', { class: 'check' }, input, ' ' + label);
    }
    if (type === 'enum') input = el('select', { 'data-rc': key }, ...opt.map(([v, l]) => el('option', { value: v }, l)));
    else if (type === 'num') input = el('input', { type: 'number', 'data-rc': key, min: opt.min, max: opt.max, step: opt.step });
    else if (type === 'car') input = el('div', { 'data-rc-car': key }); // rempli par setRcCar
    else input = el('input', { 'data-rc': key, maxlength: opt && opt.max || 120 });
    return el('label', {}, label, input);
  }
  function buildRcForm() {
    if ($('rcSections').childElementCount) return;
    for (const sec of RCS.SECTIONS) {
      const head = el('div', { class: 'row-between' }, el('h3', {}, sec.title));
      if (sec.on) head.append(el('label', { class: 'switch' }, el('input', { type: 'checkbox', 'data-rc': sec.on[0] }), el('span')));
      const body = el('div', { class: 'rc-body' }, el('div', { class: 'grid' }, ...sec.fields.map(rcField)));
      if (sec.id === 'cuts') body.append($('cutLinesActions'));
      if (sec.fine) body.append(el('details', { class: 'rc-fine' }, el('summary', {}, 'Réglages fins'), el('div', { class: 'grid' }, ...sec.fine.map(rcField))));
      $('rcSections').append(el('div', { class: 'rc-block', id: 'rc-' + sec.id }, head, el('p', { class: 'hint' }), body));
    }
    $('rcTemplate').append(...ENC.PRESETS.map(p => el('option', { value: p.id }, p.label)));
    $('rcTemplate').addEventListener('change', e => {
      const p = ENC.PRESETS.find(x => x.id === e.target.value);
      if (p) { setRcSettings({ ...readRcSettings(), ...p.values }); flash('Modèle « ' + p.label + ' » appliqué : pense à enregistrer.'); }
      e.target.value = '';
    });
    $('rcFromSlot').addEventListener('change', async e => {
      const slot = Number(e.target.value); e.target.value = '';
      if (!slot) return;
      try {
        const data = await json('/api/race-control/presets');
        const p = (data.presets || []).find(x => x.slot === slot);
        if (!p) throw new Error('Emplacement ' + slot + ' introuvable.');
        setRcSettings({ ...ENC.CFG_DEFAULTS, ...(p.config || {}) });
        flash('Réglages de l’emplacement ' + slot + (p.label || p.name ? ' « ' + (p.label || p.name) + ' »' : '') + ' repris : pense à enregistrer.');
      } catch (err) { flash(err.message, true); }
    });
    $('rcFromSlot').append(...[1, 2, 3, 4].map(n => el('option', { value: n }, 'Emplacement ' + n)));
  }
  const ghostModelInput = () => document.querySelector('[data-rc="aiPaceModel"]');
  const hasCar = id => ((S.inventory && S.inventory.cars) || []).some(c => c.id === id);
  function checkGhostModel() {
    const f = $('eventForm').elements, mode = document.querySelector('[data-rc="aiPaceMode"]'), model = ghostModelInput();
    if (f.rcMode.value !== 'event' || !mode || mode.value !== 'ghost' || !model || model.value.trim()) return;
    model.focus();
    throw new Error('Choisis le modèle du pace car fantôme : une voiture que tous les pilotes ont installée.');
  }
  // Même sélecteur que les voitures de la grille, refait à chaque ouverture (mods installés entre-temps).
  // Jamais « required » : un champ masqué bloquerait l'enregistrement (voir checkGhostModel).
  function setRcCar(slot, value) {
    const key = slot.dataset.rcCar;
    // Modèle d'origine du script absent du contenu : champ vide, à choisir.
    const car = value === ENC.CFG_DEFAULTS[key] && !hasCar(value) ? '' : value;
    const p = picker(((S.inventory && S.inventory.cars) || []).map(c => c.id), car, { placeholder: 'choisir la voiture' });
    p.field.required = false;
    p.field.dataset.rc = key;
    slot.replaceChildren(p.node);
  }
  function setRcSettings(cfg) {
    const { cfg: all, notes } = RCS.load(cfg, ENC.CFG_DEFAULTS);
    $('rcMerged').hidden = !notes.length;
    $('rcMerged').textContent = notes.length ? 'Réglages réunis : « ' + notes.join(' », « ') + ' » avait des valeurs différentes selon la pénalité. La page garde celle des cuts, vérifie avant d’enregistrer.' : '';
    for (const slot of document.querySelectorAll('[data-rc-car]')) setRcCar(slot, all[slot.dataset.rcCar]);
    for (const node of document.querySelectorAll('[data-rc]')) {
      if (node.closest('[data-rc-car]')) continue;
      const v = all[node.dataset.rc];
      if (node.type === 'checkbox') node.checked = Number(v) === 1;
      else node.value = v === undefined || v === null ? '' : String(v);
    }
    markRcChanges();
  }
  function readRcSettings() {
    const out = {};
    for (const node of document.querySelectorAll('[data-rc]')) {
      const k = node.dataset.rc, def = ENC.CFG_DEFAULTS[k];
      if (node.type === 'checkbox') out[k] = node.checked ? 1 : 0;
      else if (node.type === 'number' || typeof def === 'number') { const n = Number(node.value); out[k] = node.value === '' || !Number.isFinite(n) ? def : n; }
      else out[k] = k === 'aiPaceModel' ? node.value.trim() || def : node.value;
    }
    return RCS.expand(out, ENC.CFG_DEFAULTS);
  }
  // Seules les valeurs différentes du réglage d'origine du script sont enregistrées.
  function rcOverrides() {
    const cur = readRcSettings(), out = {};
    for (const [k, v] of Object.entries(cur)) if (String(v) !== String(ENC.CFG_DEFAULTS[k])) out[k] = v;
    return out;
  }
  function markRcChanges() {
    const cur = readRcSettings();
    for (const sec of RCS.SECTIONS) {
      const box = $('rc-' + sec.id), hint = box.querySelector('.hint'), sw = box.querySelector('.switch span');
      box.hidden = Boolean(sec.show) && !sec.show(cur);
      hint.textContent = sec.hint ? sec.hint(cur) : '';
      hint.hidden = !hint.textContent;
      if (sw) sw.textContent = Number(cur[sec.on[0]]) === 1 ? sec.on[1] : sec.on[2];
      box.querySelector('.rc-body').hidden = Boolean(sec.when) && !sec.when(cur);
      for (const [key, , , , when] of sec.fields.concat(sec.fine || [])) {
        const label = box.querySelector('[data-rc="' + key + '"]').closest('label');
        label.hidden = Boolean(when) && !when(cur);
        label.classList.toggle('rc-changed', String(cur[key]) !== String(ENC.CFG_DEFAULTS[key]));
      }
      const fine = box.querySelector('.rc-fine');
      if (!fine) continue;
      const labels = [...fine.querySelectorAll('label')].filter(l => !l.hidden), n = labels.filter(l => l.classList.contains('rc-changed')).length;
      fine.hidden = !labels.length;
      fine.querySelector('summary').textContent = 'Réglages fins' + (n ? ' (' + n + ' modifié' + (n > 1 ? 's' : '') + ')' : '');
    }
  }
  function syncRcMode() {
    const f = $('eventForm').elements, mode = f.rcMode.value;
    $('rcUrlBox').hidden = mode !== 'url';
    $('rcEventBox').hidden = mode !== 'event';
    const id = S.editing && S.editing.id;
    $('rcScriptHint').textContent = 'Adresse du script de cet événement : ' + (S.scriptOrigin || window.location.origin) + '/csp/rc/' + (id || '<nom-de-l-événement>') + '.lua — écrite toute seule dans les options CSP du serveur au lancement. Les réglages en rouge diffèrent de ceux d’origine du script.';
  }
  function syncRace2() {
    const f = $('eventForm').elements, on = f.reversed.value !== '0', other = on && f.race2Mode.value !== 'same';
    $('reversedCountLabel').hidden = f.reversed.value !== 'n';
    $('race2ModeLabel').hidden = !on; $('race2ValueLabel').hidden = !other; $('race2Hint').hidden = !other;
  }
  function updateTotal() {
    $('slotTotal').textContent = [...$('carRows').children].reduce((n, r) => n + (r._get ? r._get().count : 0), 0);
  }
  function scriptOptions(selected) {
    const origin = window.location.origin, sel = $('scriptSelect');
    const urls = [['', 'Aucun script'], [origin + '/csp/rolling_start.lua', 'Emplacement 1'], [origin + '/csp/rolling_start/p2.lua', 'Emplacement 2'], [origin + '/csp/rolling_start/p3.lua', 'Emplacement 3'], [origin + '/csp/rolling_start/p4.lua', 'Emplacement 4']];
    if (selected && !urls.some(u => u[0] === selected)) urls.push([selected, selected]);
    sel.replaceChildren(...urls.map(([v, l]) => el('option', { value: v }, l + (v ? ' — ' + v : ''))));
    sel.value = selected || '';
  }
  async function openEditor(ev) {
    await loadInventory();
    const base = ev || {
      name: '', track: '', layout: '', cars: [{ model: 'lola_t290', skin: '', count: 20 }],
      drivers: [],
      sessions: { practice: { enabled: 1, minutes: 20, isOpen: 1 }, qualify: { enabled: 1, minutes: 10, isOpen: 1, maxWaitPerc: 120 }, race: { enabled: 1, mode: 'laps', laps: 10, minutes: 20, waitSec: 60, extraLap: 0, isOpen: 2, overTimeSec: 180, pitWindowStart: 0, pitWindowEnd: 0 } },
      weather: { graphics: '3_clear', ambient: 22, roadDelta: 8, hour: 14, timeMult: 1, varAmbient: 1, varRoad: 1, windMin: 0, windMax: 0, windDir: 0, windVar: 0 },
      grip: { preset: 'green' },
      rules: { abs: 1, tc: 1, stability: 0, autoclutch: 1, tyreBlankets: 1, damage: 50, fuelRate: 100, tyreWear: 100, tyresOut: 2, startRule: 0, forceMirror: 0, lockedEntryList: 0, passwordMode: 'server' },
      raceControl: { mode: 'event', scriptUrl: '', cspMinBuild: 0, settings: {} }, welcome: ''
    };
    S.editing = base;
    const f = $('eventForm').elements, s = base.sessions;
    f.name.value = base.name; trackPicker(base.track); fillLayouts(base.track, base.layout);
    $('carRows').replaceChildren(...base.cars.map(carRow)); updateTotal();
    $('driverRows').replaceChildren(...(base.drivers || []).map(driverRow));
    const dflt = (v, d) => (v === undefined || v === null ? d : v);
    f.practiceOn.checked = !!s.practice.enabled; f.practiceMin.value = s.practice.minutes; f.practiceOpen.checked = !!dflt(s.practice.isOpen, 1);
    f.qualifyOn.checked = !!s.qualify.enabled; f.qualifyMin.value = s.qualify.minutes; f.qualifyOpen.checked = !!dflt(s.qualify.isOpen, 1); f.qualifyMaxWait.value = dflt(s.qualify.maxWaitPerc, 120);
    f.raceOn.checked = !!s.race.enabled; f.raceMode.value = s.race.mode; f.raceLaps.value = s.race.laps;
    f.raceMin.value = s.race.minutes; f.extraLap.checked = !!s.race.extraLap; f.waitSec.value = s.race.waitSec;
    f.raceOpen.value = dflt(s.race.isOpen, 2); f.overTime.value = dflt(s.race.overTimeSec, 180);
    f.pitStart.value = s.race.pitWindowStart || 0; f.pitEnd.value = s.race.pitWindowEnd || 0;
    const rev = s.race.reversedGrid || 0;
    f.reversed.value = rev > 0 ? 'n' : String(rev); f.reversedCount.value = rev > 0 ? rev : 8;
    f.race2Mode.value = s.race.race2Mode || 'same'; f.race2Value.value = s.race.race2Value || 20; syncRace2();
    const wd = { timeMult: 1, varAmbient: 1, varRoad: 1, windMin: 0, windMax: 0, windDir: 0, windVar: 0 };
    for (const k of ['graphics', 'ambient', 'roadDelta', 'hour', ...Object.keys(wd)]) f[k].value = dflt(base.weather[k], wd[k]);
    const g = base.grip || { preset: 'green' };
    f.gripPreset.value = g.preset || 'custom';
    [f.gripStart.value, f.gripRandomness.value, f.gripTransfer.value, f.gripLapGain.value] = [dflt(g.start, 95), dflt(g.randomness, 2), dflt(g.transfer, 90), dflt(g.lapGain, 10)];
    applyGripPreset();
    for (const k of ['abs', 'tc', 'damage', 'fuelRate', 'tyreWear', 'tyresOut', 'startRule']) f[k].value = dflt(base.rules[k], 0);
    for (const k of ['stability', 'autoclutch', 'tyreBlankets', 'forceMirror', 'lockedEntryList']) f[k].checked = !!base.rules[k];
    f.passwordMode.value = base.rules.passwordMode || 'server'; f.eventPassword.value = '';
    syncPasswordField();
    const rcb = base.raceControl || {};
    buildRcForm();
    f.rcMode.value = rcb.mode || (rcb.scriptUrl ? 'url' : 'none');
    scriptOptions(rcb.scriptUrl || window.location.origin + '/csp/rolling_start.lua'); f.cspMinBuild.value = rcb.cspMinBuild || 0;
    setRcSettings(rcb.settings || {});
    f.rcTelemetry.checked = rcb.telemetry !== 0; f.rcCleanliness.checked = rcb.cleanliness !== 0; f.rcCoach.checked = rcb.coach !== 0;
    syncRcMode();
    f.welcome.value = base.welcome || '';
    $('editorStatus').textContent = base.id ? 'Modification de « ' + base.name + ' »' : 'Nouvel événement';
    show('editor');
  }
  function readForm() {
    const f = $('eventForm').elements, n = k => Number(f[k].value);
    return {
      id: S.editing && S.editing.id || '',
      name: f.name.value, track: S.track ? S.track.get() : '', layout: f.layout.value,
      copyOf: S.editing && S.editing.copyOf || '',
      cars: [...$('carRows').children].map(r => r._get()),
      drivers: [...$('driverRows').children].map(r => r._get()),
      sessions: {
        practice: { enabled: f.practiceOn.checked ? 1 : 0, minutes: n('practiceMin'), isOpen: f.practiceOpen.checked ? 1 : 0 },
        qualify: { enabled: f.qualifyOn.checked ? 1 : 0, minutes: n('qualifyMin'), isOpen: f.qualifyOpen.checked ? 1 : 0, maxWaitPerc: n('qualifyMaxWait') },
        race: { enabled: f.raceOn.checked ? 1 : 0, mode: f.raceMode.value, laps: n('raceLaps'), minutes: n('raceMin'), waitSec: n('waitSec'), extraLap: f.extraLap.checked ? 1 : 0, isOpen: n('raceOpen'), overTimeSec: n('overTime'), pitWindowStart: n('pitStart'), pitWindowEnd: n('pitEnd'), reversedGrid: f.reversed.value === 'n' ? n('reversedCount') : n('reversed'), race2Mode: f.race2Mode.value, race2Value: n('race2Value') }
      },
      weather: { graphics: f.graphics.value, ambient: n('ambient'), roadDelta: n('roadDelta'), hour: n('hour'), timeMult: n('timeMult'), varAmbient: n('varAmbient'), varRoad: n('varRoad'), windMin: n('windMin'), windMax: n('windMax'), windDir: n('windDir'), windVar: n('windVar') },
      grip: { preset: f.gripPreset.value, start: n('gripStart'), randomness: n('gripRandomness'), transfer: n('gripTransfer'), lapGain: n('gripLapGain') },
      rules: { abs: n('abs'), tc: n('tc'), stability: f.stability.checked ? 1 : 0, autoclutch: f.autoclutch.checked ? 1 : 0, tyreBlankets: f.tyreBlankets.checked ? 1 : 0, damage: n('damage'), fuelRate: n('fuelRate'), tyreWear: n('tyreWear'), tyresOut: n('tyresOut'), startRule: n('startRule'), forceMirror: f.forceMirror.checked ? 1 : 0, lockedEntryList: f.lockedEntryList.checked ? 1 : 0, passwordMode: f.passwordMode.value, password: f.eventPassword.value },
      raceControl: { mode: f.rcMode.value, scriptUrl: f.rcMode.value === 'url' ? f.scriptUrl.value : '', cspMinBuild: n('cspMinBuild'), settings: f.rcMode.value === 'event' ? rcOverrides() : (S.editing && S.editing.raceControl && S.editing.raceControl.settings || {}), telemetry: f.rcTelemetry.checked ? 1 : 0, cleanliness: f.rcCleanliness.checked ? 1 : 0, coach: f.rcCoach.checked ? 1 : 0 },
      welcome: f.welcome.value
    };
  }
  window.GDSPRcMods.init({
    el, json, post, picker, loadInventory,
    runningServers: () => loadState().catch(() => {}).then(() => S.servers.filter(isRunning).map(s => s.label)),
    contentChanged: () => { S.inventory = null; loadInventory(); }
  });
  const isRunning = sv => ['running', 'starting', 'running-cm'].includes(sv && sv.status && sv.status.phase);
  window.GDSPRcTools.init({
    el, json, post, flash,
    canControl: () => !!S.caps.canControl,
    isRunning: id => loadState().then(() => isRunning(S.servers.find(s => s.id === id))),
    reload: () => loadState().catch(() => {})
  });
  $('eventForm').elements.reversed.addEventListener('change', syncRace2);
  $('eventForm').elements.race2Mode.addEventListener('change', syncRace2);
  window.GDSPRcLive.init({ el, json, post });
  window.GDSPRcCuts.init({ el, json, post, flash });
  $('cutLinesBtn').addEventListener('click', () => window.GDSPRcCuts.open(S.track ? S.track.get() : '', $('eventForm').elements.layout.value));
  $('addCarBtn').addEventListener('click', () => { $('carRows').append(carRow({ count: 1 })); updateTotal(); });
  $('addDriverBtn').addEventListener('click', () => { $('driverRows').append(driverRow({})); });
  $('eventForm').elements.gripPreset.addEventListener('change', applyGripPreset);
  $('eventForm').elements.passwordMode.addEventListener('change', syncPasswordField);
  $('eventForm').elements.rcMode.addEventListener('change', syncRcMode);
  $('rcEventBox').addEventListener('input', markRcChanges);
  $('rcEventBox').addEventListener('change', markRcChanges);
  $('newEventBtn').addEventListener('click', () => openEditor(null));
  $('cancelEditBtn').addEventListener('click', () => { S.editing = null; show('events'); });
  $('eventForm').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      checkGhostModel();
      const out = await post('/api/rc/events', readForm());
      S.editing = null; flash('Événement « ' + out.event.name + ' » enregistré.');
      await loadState(); show('events');
    } catch (err) { flash(err.message, true); }
  });
  async function removeEvent(ev) {
    if (!confirm('Supprimer l’événement « ' + ev.name + ' » ?')) return;
    try { await json('/api/rc/events/' + encodeURIComponent(ev.id), { method: 'DELETE' }); await loadState(); }
    catch (err) { flash(err.message, true); }
  }
  async function previewFiles(ev, serverId) {
    try {
      const p = await json('/api/rc/servers/' + (serverId || 'local2') + '/preview?event=' + encodeURIComponent(ev.id));
      $('previewText').textContent = '; server_cfg.ini\n' + p.serverCfg + '\n; entry_list.ini\n' + p.entryList + (p.cspConfig ? '\n; Options CSP (message d’accueil)\n' + p.cspConfig : '');
      $('previewDialog').showModal();
    } catch (err) { flash(err.message, true); }
  }

  // ── Export AssettoHosting ──
  function copyRow(value, rows) {
    const id = 'c' + Math.random().toString(36).slice(2);
    const field = rows ? el('textarea', { id, rows, readonly: true }) : el('input', { id, readonly: true });
    field.value = value;
    return el('div', { class: 'copy-row' }, field, el('button', { class: 'btn btn-sm', type: 'button', 'data-copy': id }, 'Copier'));
  }
  async function exportAssettoHosting(ev) {
    try {
      const x = await json('/api/rc/events/' + encodeURIComponent(ev.id) + '/assettohosting');
      $('ahTitle').textContent = ev.name;
      $('ahSnippets').replaceChildren(...(x.snippets.length ? x.snippets.map(sn => el('div', { class: 'snippet' },
        el('b', {}, sn.label), el('div', { class: 'hint' }, 'Name'), copyRow(sn.name), el('div', { class: 'hint' }, 'Section'), copyRow(sn.section, sn.section.split('\n').length)))
        : [el('p', { class: 'hint' }, 'Aucun script à déclarer (événement sans script, ou adresse publique du site inconnue : PUBLIC_SITE_URL).')]));
      $('ahMotd').value = x.motd || x.motdError || '';
      $('ahSummary').replaceChildren(...x.summary.map(([k, v]) => el('tr', {}, el('th', {}, k), el('td', {}, v))));
      $('ahDrivers').replaceChildren(...(x.drivers.length ? [el('h3', {}, 'Pilotes inscrits (liste d’engagés)'),
        el('table', { class: 'ah-table' }, el('tbody', {}, ...x.drivers.map(d => el('tr', {}, el('th', {}, d.name || '—'), el('td', {}, [d.guid || 'sans GUID', d.model, d.team, d.ballast ? 'lest ' + d.ballast + ' kg' : '', d.restrictor ? 'bride ' + d.restrictor + ' %' : ''].filter(Boolean).join(' · '))))))] : []));
      $('ahMods').replaceChildren(...x.mods.map(m => el('li', {}, m.kind + ' : ', el('code', {}, m.id), m.kunos ? ' (contenu Kunos, déjà présent)' : '')));
      $('ahDialog').showModal();
    } catch (err) { flash(err.message, true); }
  }
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const f = $(b.dataset.copy);
    try { await navigator.clipboard.writeText(f.value); }
    catch (_) { f.select(); document.execCommand && document.execCommand('copy'); }
    const old = b.textContent; b.textContent = 'Copié ✓'; setTimeout(() => { b.textContent = old; }, 1500);
  });

  // ── Serveurs ───────────────────────────────────────────────────────────────
  // « En place » : ce que le script dit appliquer sur ce serveur (même nom de serveur).
  function inPlaceBlock(sv, st) {
    const name = String(sv.name || '').trim().toLowerCase();
    const r = (S.inPlace || []).find(x => String(x.server || '').trim().toLowerCase() === name);
    const ev = S.events.find(x => x.id === st.eventId);
    const running = ['running', 'starting', 'running-cm'].includes(st.phase);
    if (!r) {
      if (!running) return null;
      return el('div', { class: 'inplace' }, 'Script : aucun état reçu de ce serveur. Il arrive une trentaine de secondes après l’arrivée du premier pilote (si l’événement a un script).');
    }
    const age = r.ageSec < 90 ? 'il y a ' + r.ageSec + ' s' : 'il y a ' + Math.round(r.ageSec / 60) + ' min';
    const fresh = r.ageSec < 120;
    const expected = ev && ev.raceControl && ev.raceControl.mode === 'event' ? ev.raceControl.configHash : '';
    const upToDate = expected ? r.configHash === expected : null;
    const kind = !fresh ? '' : upToDate === false ? 'err' : 'ok';
    return el('div', { class: 'inplace ' + kind },
      el('b', {}, 'Script en place : '), (r.version || 'GDSP-RS') + (r.label ? ' « ' + r.label + ' »' : '') + ' · ' + age + ' · ' + (r.cars || 0) + ' voiture(s)',
      el('br'), 'Départ lancé ' + (r.rolling ? 'oui' : 'non') + ' · faux départs ' + (r.jump ? 'oui' : 'non') + ' · cuts ' + (r.cuts ? 'oui' : 'non')
        + (Number.isFinite(r.cutLines) ? ' · ' + r.cutLines + ' ligne(s) de cut' : '')
        + (r.penaltyNative ? ' · pénalités du jeu ' + (r.penaltyNative === 'ok' ? 'disponibles' : 'absentes (repli en temps)') : '')
        + (r.ghostPace ? ' · pace car fantôme ' + (r.ghostPace === 'ok' ? 'chargé' : 'modèle absent') : ''),
      upToDate === null ? null : el('br'),
      upToDate === null ? null : (upToDate ? 'Réglages à jour avec l’événement.' : 'Anciens réglages : l’événement a changé depuis le chargement du script. Les pilotes ont la nouvelle version en se reconnectant.'));
  }
  const PEN_LABELS = { drive_through: 'drive-through', stop_and_go: 'stop & go', time_penalty: 'temps ajouté', slow_cut: 'coupure des gaz', teleport_pits: 'retour au stand', black_flag: 'drapeau noir', warn: 'avertissement' };
  const penLabel = p => PEN_LABELS[p] || p || '';
  function penaltiesBlock(sv) {
    const name = String(sv.name || '').trim().toLowerCase();
    const items = (S.penalties || []).filter(x => String(x.server || '').trim().toLowerCase() === name).slice(0, 5);
    if (!items.length) return null;
    return el('div', {}, el('h3', {}, 'Dernières pénalités'),
      el('ul', { class: 'pen-list' }, ...items.map(it => el('li', {}, el('b', {}, it.driver || '?'), ' — ' + penLabel(it.penalty) + (it.value ? ' (' + it.value + ' s)' : '') + (it.lap ? ', tour ' + it.lap : '') + (it.why ? ' · ' + it.why : ''),
        it.needsCommission ? el('span', { class: 'badge err' }, 'à reporter') : null))));
  }
  function renderOtherServers() {
    const mine = new Set(S.servers.map(sv => String(sv.name || '').trim().toLowerCase()));
    const others = (S.inPlace || []).filter(r => !mine.has(String(r.server || '').trim().toLowerCase()));
    $('otherServers').hidden = !others.length;
    $('otherServerList').replaceChildren(...others.map(r => el('div', { class: 'item' },
      el('div', {}, el('b', {}, r.server || 'Serveur sans nom'),
        el('div', { class: 'meta' }, [(r.version || 'GDSP-RS') + (r.label ? ' « ' + r.label + ' »' : ''), r.track, (r.cars || 0) + ' voiture(s)',
          r.ageSec < 90 ? 'il y a ' + r.ageSec + ' s' : 'il y a ' + Math.round(r.ageSec / 60) + ' min'].filter(Boolean).join(' · '))),
      (() => {
        const ev = S.events.find(e => e.name === r.label && e.raceControl && e.raceControl.mode === 'event');
        if (!ev) return null;
        return el('span', { class: 'badge ' + (r.configHash === ev.raceControl.configHash ? 'ok' : 'err') }, r.configHash === ev.raceControl.configHash ? 'réglages à jour' : 'anciens réglages');
      })())));
  }
  function renderServers() {
    renderOtherServers();
    const caps = S.caps;
    $('capsHint').textContent = caps.canControl ? 'Lancement et arrêt actifs sur ce PC.'
      : !caps.serverRoot ? 'Dossier des serveurs non configuré sur le PC (GDSP_AC_SERVER_ROOT) : lancement impossible.'
        : !caps.windows ? 'Ce site ne tourne pas sur le PC Windows des serveurs : lancement impossible d’ici.'
          : 'Lancement désactivé : ajoute GDSP_CM_CONTROL_ENABLED=1 dans la configuration du site.';
    const box = $('serverCards'); box.replaceChildren();
    for (const sv of S.servers) {
      const st = sv.status || {}, [label, kind] = PHASES[st.phase] || PHASES.unknown;
      const running = ['running', 'starting', 'running-cm'].includes(st.phase);
      const pick = el('select', { onchange: e => { S.pick[sv.id] = e.target.value; } }, ...S.events.map(ev => el('option', { value: ev.id }, ev.name)));
      if (S.pick[sv.id] || st.eventId) pick.value = S.pick[sv.id] || st.eventId;
      box.append(el('div', { class: 'server phase-' + (st.phase || 'unknown') },
        el('div', { class: 'row-between' }, el('h2', {}, sv.label + ' · ' + sv.name), el('span', { class: 'badge ' + kind }, label)),
        el('p', { class: 'hint' }, st.eventName ? 'Événement : ' + st.eventName + (st.startedAt ? ' · lancé le ' + new Date(st.startedAt).toLocaleString('fr-FR') : '') : 'Aucun événement lancé depuis Race Control.'),
        st.reason ? el('p', { class: 'hint' }, st.reason) : null,
        el('p', { class: 'hint' }, 'Ports : UDP ' + sv.udpPort + ' · TCP ' + sv.tcpPort + ' · HTTP ' + sv.httpPort + (sv.pluginAddress ? ' · live timing ' + sv.pluginAddress : '') + (sv.importedFrom ? ' · repris de ' + sv.importedFrom : ' · réglages par défaut')),
        st.phase === 'crashed' ? el('p', { class: 'hint' }, 'Le serveur s’est arrêté sans qu’on le lui demande. Les dernières lignes du journal disent pourquoi :') : null,
        st.lastLines && st.lastLines.length ? el('pre', { class: 'log small' }, st.lastLines.join('\n')) : null,
        inPlaceBlock(sv, st),
        penaltiesBlock(sv),
        el('div', { class: 'actions' },
          pick,
          el('button', { class: 'btn btn-gold', type: 'button', disabled: !caps.canControl || running || !S.events.length || null, onclick: () => { const ev = S.events.find(x => x.id === pick.value); if (ev) startServer(sv, ev); } }, 'Lancer'),
          el('button', { class: 'btn btn-red', type: 'button', disabled: !caps.canControl || !running || null, onclick: () => stopServer(sv) }, 'Arrêter'),
          st.eventId ? el('button', { class: 'btn', type: 'button', onclick: () => window.GDSPRcTools.openRace2(sv) }, 'Course 2') : null,
          el('button', { class: 'btn', type: 'button', onclick: () => editProfile(sv) }, 'Réglages'),
          el('button', { class: 'btn', type: 'button', onclick: () => importProfile(sv) }, 'Reprendre ports et mots de passe du preset CM'),
          el('button', { class: 'btn', type: 'button', onclick: () => { $('logServer').value = sv.id; show('servers'); refreshLog(); } }, 'Journal'))));
    }
  }
  async function startServer(sv, ev) {
    if (!confirm('Lancer « ' + ev.name + ' » sur ' + sv.label + ' ?')) return;
    try {
      const out = await post('/api/rc/servers/' + sv.id + '/start', { confirmation: sv.id, eventId: ev.id });
      const c = out.content || {};
      flash(sv.label + ' lancé avec « ' + ev.name + ' ». Contenu serveur : ' + (c.copied || 0) + ' fichier(s) copié(s).' + (c.warnings && c.warnings.length ? ' ' + c.warnings.join(' ; ') : ''));
      $('logServer').value = sv.id; show('servers'); await loadState();
    } catch (err) { flash(err.message, true); }
  }
  async function stopServer(sv) {
    if (!confirm('Arrêter ' + sv.label + ' ? Les pilotes connectés seront déconnectés.')) return;
    try { await post('/api/rc/servers/' + sv.id + '/stop', { confirmation: sv.id }); flash(sv.label + ' arrêté.'); await loadState(); }
    catch (err) { flash(err.message, true); }
  }
  function editProfile(sv) {
    const form = $('profileForm'), f = form.elements;
    S.profileId = sv.id; $('profileLabel').textContent = sv.label;
    for (const k of ['name', 'udpPort', 'tcpPort', 'httpPort', 'pluginAddress']) f[k].value = sv[k] == null ? '' : sv[k];
    f.pluginLocalPort.value = sv.pluginLocalPort || '';
    f.password.value = ''; f.adminPassword.value = '';
    f.password.placeholder = sv.hasPassword ? 'vide = inchangé' : 'aucun';
    f.adminPassword.placeholder = sv.hasAdminPassword ? 'vide = inchangé' : 'aucun';
    f.registerToLobby.checked = !!sv.registerToLobby;
    form.hidden = false; form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $('profileCancel').addEventListener('click', () => { $('profileForm').hidden = true; });
  $('profileForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target.elements, id = S.profileId;
    const body = { name: f.name.value, udpPort: Number(f.udpPort.value), tcpPort: Number(f.tcpPort.value), httpPort: Number(f.httpPort.value), pluginAddress: f.pluginAddress.value.trim(), pluginLocalPort: f.pluginLocalPort.value, registerToLobby: f.registerToLobby.checked ? 1 : 0 };
    if (f.password.value) body.password = f.password.value;
    if (f.adminPassword.value) body.adminPassword = f.adminPassword.value;
    try { await post('/api/rc/servers/' + id + '/profile', body, 'PUT'); e.target.hidden = true; flash('Réglages enregistrés. Ils servent au prochain lancement.'); await loadState(); }
    catch (err) { flash(err.message, true); }
  });
  async function importProfile(sv) {
    try { await post('/api/rc/servers/' + sv.id + '/import', {}); flash('Réglages de ' + sv.label + ' repris du preset Content Manager.'); await loadState(); }
    catch (err) { flash(err.message, true); }
  }
  async function refreshLog() {
    const id = $('logServer').value;
    $('logServerLabel').textContent = (S.servers.find(s => s.id === id) || {}).label || id;
    try {
      const out = await json('/api/rc/servers/' + id + '/log');
      const pre = $('logText');
      pre.textContent = out.text || 'Aucun journal : ce serveur n’a pas encore été lancé depuis Race Control.';
      if ($('logFollow').checked) pre.scrollTop = pre.scrollHeight;
    } catch (_) { /* déjà signalé */ }
  }
  $('logServer').addEventListener('change', refreshLog);

  // ── Journal ────────────────────────────────────────────────────────────────
  async function loadPenalties() {
    const list = $('penaltyList'); list.replaceChildren();
    try {
      const data = await json('/api/race-control/penalties?limit=50');
      const items = data.items || [];
      if (!items.length) { list.append(el('p', { class: 'hint' }, 'Aucune pénalité reçue.')); return; }
      for (const it of items) {
        list.append(el('div', { class: 'item' },
          el('div', {}, el('b', {}, it.driver), ' — ', penLabel(it.penalty), it.value ? ' (' + it.value + ' s)' : '',
            el('div', { class: 'meta' }, [it.server, it.track, 'tour ' + it.lap, it.why].filter(Boolean).join(' · '))),
          it.needsCommission ? el('span', { class: 'badge err' }, 'à reporter') : null));
      }
    } catch (err) { list.append(el('p', { class: 'hint' }, err.message)); }
  }

  // ── Appli installable (Edge / Chrome) ──
  const standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || /Electron\//.test(navigator.userAgent);
  if (!standalone) {
    $('installUrl').textContent = window.location.protocol === 'https:' ? window.location.origin : 'https://gdsp.duckdns.org';
    $('installHint').hidden = false;
  }
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault(); S.installPrompt = e; $('installBtn').hidden = false;
  });
  $('installBtn').addEventListener('click', async () => {
    if (!S.installPrompt) return;
    S.installPrompt.prompt();
    try { await S.installPrompt.userChoice; } catch (_) { /* refus */ }
    S.installPrompt = null; $('installBtn').hidden = true;
  });
  window.addEventListener('appinstalled', () => { $('installBtn').hidden = true; $('installHint').hidden = true; flash('GDSP Race Control est installé : retrouve-le dans le menu Démarrer.'); });

  // ── Démarrage ──────────────────────────────────────────────────────────────
  async function boot() {
    const loading = $('loading');
    if (loading) loading.hidden = false;
    try {
      await loadState();
      if (loading) loading.hidden = true;
      $('tabs').hidden = false; $('login').hidden = true;
      show(S.tab === 'editor' ? 'events' : S.tab);
      clearInterval(S.stateTimer);
      S.stateTimer = setInterval(() => { if (S.tab === 'servers' || S.tab === 'events') loadState().catch(() => {}); if (S.tab === 'servers') refreshLog(); }, 4000);
    } catch (err) {
      if (loading) loading.hidden = true;
      if (!$('login').hidden) return;
      flash(err.message + ' Recharge la page pour réessayer.', true);
    }
  }
  boot();
  window.GDSPRaceControlApp = { readForm, openEditor, state: S };
})();
