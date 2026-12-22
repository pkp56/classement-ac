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
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 25000) : null;
    let res;
    try { res = await api(url, Object.assign({}, opts || {}, ctrl ? { signal: ctrl.signal } : {})); }
    catch (e) { throw new Error(e && e.name === 'AbortError' ? 'Le site ne répond pas (plus de 25 s).' : 'Site injoignable : ' + (e && e.message || e)); }
    finally { if (timer) clearTimeout(timer); }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { showLogin(); throw new Error('Connexion administrateur requise.'); }
    if (!res.ok) throw new Error(data.error || (res.status === 404 ? 'Page introuvable sur le site (404) : le site a-t-il bien redémarré après la mise à jour ?' : 'Erreur ' + res.status));
    return data;
  }
  const post = (url, body, method) => json(url, { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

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
    if (tab === 'servers') refreshLog();
    if (tab === 'journal') loadPenalties();
  }
  document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.tab === 'editor' && !S.editing) openEditor(null);
    else show(b.dataset.tab);
  }));

  // ── État ───────────────────────────────────────────────────────────────────
  async function loadState() {
    if (S.loadingState) return S.loadingState;
    S.loadingState = json('/api/rc/state').finally(() => { S.loadingState = null; });
    const data = await S.loadingState;
    S.events = data.events || []; S.servers = data.servers || []; S.caps = data.capabilities || {};
    renderEvents(); renderServers();
  }

  function eventSummary(ev) {
    const s = ev.sessions, parts = [];
    if (s.practice.enabled) parts.push('Essais ' + s.practice.minutes + ' min');
    if (s.qualify.enabled) parts.push('Qualif ' + s.qualify.minutes + ' min');
    if (s.race.enabled) parts.push('Course ' + (s.race.mode === 'laps' ? s.race.laps + ' tours' : s.race.minutes + ' min'));
    const grid = ev.drivers && ev.drivers.length ? ' · ' + ev.drivers.length + ' inscrit(s)' + (ev.rules.lockedEntryList ? ', grille fermée' : '') : '';
    return ev.track + (ev.layout ? ' (' + ev.layout + ')' : '') + ' · ' + ev.cars.map(c => c.model + ' ×' + c.count).join(', ') + grid + ' · ' + parts.join(', ');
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
      return { node: input, get: () => input.value.trim() };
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
    return { node: el('div', { class: 'picker' }, search, sel), get: () => sel.value };
  }
  function trackPicker(value) {
    S.track = picker((S.inventory.tracks || []).map(t => t.id), value, { placeholder: 'choisir le circuit', onchange: () => fillLayouts(S.track.get(), '') });
    $('trackSlot').replaceChildren(S.track.node);
  }
  function fillLayouts(trackId, selected) {
    const sel = $('eventForm').elements.layout;
    const t = (S.inventory && S.inventory.tracks || []).find(x => x.id === trackId);
    const layouts = t ? t.layouts : [];
    sel.replaceChildren(el('option', { value: '' }, '— aucune —'), ...layouts.map(l => el('option', { value: l }, l)));
    if (selected && !layouts.includes(selected)) sel.append(el('option', { value: selected }, selected));
    sel.value = selected || '';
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
      raceControl: { scriptUrl: window.location.origin + '/csp/rolling_start.lua', cspMinBuild: 0 }, welcome: ''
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
    scriptOptions(base.raceControl.scriptUrl); f.cspMinBuild.value = base.raceControl.cspMinBuild || 0;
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
        race: { enabled: f.raceOn.checked ? 1 : 0, mode: f.raceMode.value, laps: n('raceLaps'), minutes: n('raceMin'), waitSec: n('waitSec'), extraLap: f.extraLap.checked ? 1 : 0, isOpen: n('raceOpen'), overTimeSec: n('overTime'), pitWindowStart: n('pitStart'), pitWindowEnd: n('pitEnd') }
      },
      weather: { graphics: f.graphics.value, ambient: n('ambient'), roadDelta: n('roadDelta'), hour: n('hour'), timeMult: n('timeMult'), varAmbient: n('varAmbient'), varRoad: n('varRoad'), windMin: n('windMin'), windMax: n('windMax'), windDir: n('windDir'), windVar: n('windVar') },
      grip: { preset: f.gripPreset.value, start: n('gripStart'), randomness: n('gripRandomness'), transfer: n('gripTransfer'), lapGain: n('gripLapGain') },
      rules: { abs: n('abs'), tc: n('tc'), stability: f.stability.checked ? 1 : 0, autoclutch: f.autoclutch.checked ? 1 : 0, tyreBlankets: f.tyreBlankets.checked ? 1 : 0, damage: n('damage'), fuelRate: n('fuelRate'), tyreWear: n('tyreWear'), tyresOut: n('tyresOut'), startRule: n('startRule'), forceMirror: f.forceMirror.checked ? 1 : 0, lockedEntryList: f.lockedEntryList.checked ? 1 : 0, passwordMode: f.passwordMode.value, password: f.eventPassword.value },
      raceControl: { scriptUrl: f.scriptUrl.value, cspMinBuild: n('cspMinBuild') },
      welcome: f.welcome.value
    };
  }
  $('addCarBtn').addEventListener('click', () => { $('carRows').append(carRow({ count: 1 })); updateTotal(); });
  $('addDriverBtn').addEventListener('click', () => { $('driverRows').append(driverRow({})); });
  $('eventForm').elements.gripPreset.addEventListener('change', applyGripPreset);
  $('eventForm').elements.passwordMode.addEventListener('change', syncPasswordField);
  $('newEventBtn').addEventListener('click', () => openEditor(null));
  $('cancelEditBtn').addEventListener('click', () => { S.editing = null; show('events'); });
  $('eventForm').addEventListener('submit', async e => {
    e.preventDefault();
    try {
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

  // ── Serveurs ───────────────────────────────────────────────────────────────
  function renderServers() {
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
        el('div', { class: 'actions' },
          pick,
          el('button', { class: 'btn btn-gold', type: 'button', disabled: !caps.canControl || running || !S.events.length || null, onclick: () => { const ev = S.events.find(x => x.id === pick.value); if (ev) startServer(sv, ev); } }, 'Lancer'),
          el('button', { class: 'btn btn-red', type: 'button', disabled: !caps.canControl || !running || null, onclick: () => stopServer(sv) }, 'Arrêter'),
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
          el('div', {}, el('b', {}, it.driver), ' — ', it.penalty, it.value ? ' (' + it.value + ' s)' : '',
            el('div', { class: 'meta' }, [it.server, it.track, 'tour ' + it.lap, it.why].filter(Boolean).join(' · '))),
          it.needsCommission ? el('span', { class: 'badge err' }, 'à reporter') : null));
      }
    } catch (err) { list.append(el('p', { class: 'hint' }, err.message)); }
  }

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
