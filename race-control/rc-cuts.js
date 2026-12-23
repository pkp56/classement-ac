/* GDSP Race Control — lignes de cut : plan du circuit, trait point par point,
   liste. Gardées par circuit et variante, donc communes à tous les événements. */
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const $ = id => document.getElementById(id);
  const MAX_M = 200;
  let deps = null, st = null;

  function svg(tag, attrs, text) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
    if (text) n.textContent = text;
    return n;
  }
  const path = (pts, close) => pts.map((p, i) => (i ? 'L' : 'M') + p[0] + ' ' + p[1]).join('') + (close ? 'Z' : '');
  const MAX_POINTS = 60;
  const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const length = l => l.points.reduce((n, p, i) => n + (i ? dist(l.points[i - 1], p) : 0), 0);

  /** Vrai si le trait p-q coupe la trajectoire : tout le monde prendrait un cut. */
  function crossesTrack(p, q, line) {
    const side = (ax, az, bx, bz, px, pz) => Math.sign((bx - ax) * (pz - az) - (bz - az) * (px - ax));
    for (let i = 0; i < line.length; i++) {
      const a = line[i], b = line[(i + 1) % line.length];
      if (side(a[0], a[1], b[0], b[1], p[0], p[1]) !== side(a[0], a[1], b[0], b[1], q[0], q[1])
        && side(p[0], p[1], q[0], q[1], a[0], a[1]) !== side(p[0], p[1], q[0], q[1], b[0], b[1])) return true;
    }
    return false;
  }

  // ── Vue : view = { x, z, w } en mètres, la hauteur suit la forme du cadre ──
  const box = () => $('cutMap').getBoundingClientRect();
  const perPx = () => st.view.w / (box().width || 1);
  function toWorld(cx, cy) {
    const b = box(), k = perPx();
    return [st.view.x + (cx - b.left) * k, st.view.z + (cy - b.top) * k];
  }
  function applyView() {
    const b = box(), k = perPx();
    $('cutMap').setAttribute('viewBox', [st.view.x, st.view.z, st.view.w, b.height * k].join(' '));
    for (const t of $('cutMap').querySelectorAll('text')) t.setAttribute('font-size', 13 * k);
    for (const c of $('cutMap').querySelectorAll('circle')) c.setAttribute('r', 5 * k);
  }
  function fit(pts, margin) {
    const xs = pts.map(p => p[0]), zs = pts.map(p => p[1]), b = box();
    const x0 = Math.min(...xs) - margin, x1 = Math.max(...xs) + margin, z0 = Math.min(...zs) - margin, z1 = Math.max(...zs) + margin;
    const w = Math.max(x1 - x0, (z1 - z0) * b.width / (b.height || 1));
    st.view = { w, x: (x0 + x1 - w) / 2, z: (z0 + z1 - w * b.height / (b.width || 1)) / 2 };
    applyView();
  }
  function zoomAt(cx, cy, factor) {
    const [x, z] = toWorld(cx, cy), w = Math.min(st.full * 2, Math.max(20, st.view.w * factor)), f = w / st.view.w;
    st.view = { w, x: x - (x - st.view.x) * f, z: z - (z - st.view.z) * f };
    applyView();
  }
  const zoomCenter = f => { const b = box(); zoomAt(b.left + b.width / 2, b.top + b.height / 2, f); };

  // ── Dessin ─────────────────────────────────────────────────────────────────
  function drawMap() {
    const m = st.map, kids = [svg('g', { id: 'cutZones' })];
    if (m.left.length > 2 && m.right.length > 2) {
      kids.push(svg('path', { class: 'cut-road', d: path(m.left, true) + path(m.right, true), 'fill-rule': 'evenodd' }),
        svg('path', { class: 'cut-edge', d: path(m.left, true) }), svg('path', { class: 'cut-edge', d: path(m.right, true) }));
    }
    kids.push(svg('path', { class: 'cut-ideal', d: path(m.line, true) }));
    for (const c of m.corners) kids.push(svg('text', { class: 'cut-corner', x: c.x, y: c.z, 'text-anchor': 'middle' }, c.name));
    kids.push(svg('g', { id: 'cutLayer' }));
    $('cutMap').replaceChildren(...kids);
  }
  // Surfaces du jeu : gris = piste, vert = toléré, rouge = non toléré. Chargées après le plan.
  async function loadZones() {
    const mine = st, note = $('cutZonesNote');
    $('cutZonesOn').disabled = true;
    note.textContent = 'Lecture des surfaces du circuit…';
    let z = null, error = '';
    try { z = (await deps.json('/api/rc/cut-surfaces?' + new URLSearchParams({ track: st.track, layout: st.layout }))).surfaces; }
    catch (e) { error = e.message; }
    if (st !== mine) return;
    if (!z) { note.textContent = error || 'Surfaces illisibles sur ce circuit (fichier 3D absent ou protégé).'; return; }
    note.textContent = z.hasInvalid ? 'Gris : la piste. Vert : hors piste mais toléré par le jeu, à fermer avec tes lignes. Rouge : non toléré.' : 'Gris : la piste. Vert : toléré. Ce circuit n’a aucune surface interdite : seules tes lignes peuvent compter un cut.';
    $('cutZonesOn').disabled = false;
    $('cutZones').replaceChildren(svg('image', { x: z.x, y: z.z, width: z.width, height: z.height, preserveAspectRatio: 'none', href: 'data:image/png;base64,' + z.png }));
    st.zones = true;
    showZones();
  }
  const showZones = () => $('cutMap').classList.toggle('zones', !!st.zones && $('cutZonesOn').checked);
  function drawLines() {
    const kids = [];
    st.lines.forEach((l, i) => kids.push(
      svg('path', { class: 'cut-line', d: path(l.points) }),
      svg('text', { class: 'cut-num', x: l.points[0][0], y: l.points[0][1], dx: '.6em' }, String(i + 1))));
    if (st.draft && st.draft.length > 1) kids.push(svg('path', { class: 'cut-line draft', d: path(st.draft) }));
    for (const p of st.draft || []) kids.push(svg('circle', { class: 'cut-first', cx: p[0], cy: p[1], r: 1 }));
    $('cutLayer').replaceChildren(...kids);
    applyView();
  }
  function renderList() {
    const { el } = deps;
    $('cutList').replaceChildren(...(st.lines.length ? st.lines.map((l, i) => {
      const name = el('input', { value: l.name, maxlength: 40, 'aria-label': 'Nom de la ligne ' + (i + 1) });
      name.addEventListener('input', () => { l.name = name.value; st.dirty = true; status(); });
      return el('div', { class: 'cut-row' }, el('b', {}, i + 1), name, el('span', { class: 'hint' }, length(l).toFixed(1).replace('.', ',') + ' m'),
        el('button', { class: 'btn btn-sm', type: 'button', onclick: () => fit(l.points, 40) }, 'Voir'),
        el('button', { class: 'btn btn-sm btn-red', type: 'button', onclick: () => { st.lines.splice(i, 1); st.dirty = true; refresh(); } }, 'Supprimer'));
    }) : [el('p', { class: 'hint' }, 'Aucune ligne sur ce tracé.')]));
  }
  function status(text, isError) {
    const s = $('cutStatus');
    s.textContent = text || (st.draft ? ['Touche le premier point de la ligne.', 'Touche le point suivant.'][st.draft.length] || 'Continue à toucher les points le long du circuit, puis « Terminer la ligne ».' : st.dirty ? 'Modifications non enregistrées.' : '');
    s.classList.toggle('err', !!isError);
    $('cutAdd').textContent = !st.draft ? 'Ajouter une ligne' : st.draft.length > 1 ? 'Terminer la ligne' : 'Annuler';
    $('cutUndo').hidden = !(st.draft && st.draft.length);
    $('cutAdd').disabled = !st.map;
    $('cutSave').disabled = !st.dirty || !!st.draft;
    $('cutMap').classList.toggle('adding', !!st.draft);
  }
  function refresh() { if (st.map) drawLines(); renderList(); status(); }

  function tap(cx, cy) {
    if (!st.draft) return;
    const p = toWorld(cx, cy).map(v => Math.round(v * 100) / 100), last = st.draft[st.draft.length - 1];
    if (st.draft.length >= MAX_POINTS) return status(MAX_POINTS + ' points au maximum : termine cette ligne et commences-en une autre.', true);
    if (last) {
      const d = dist(last, p);
      if (d < 1 || d > MAX_M) return status('Il faut entre 1 et ' + MAX_M + ' m entre deux points. Touche un autre endroit.', true);
      if (crossesTrack(last, p, st.map.line)) return status('Ce trait traverse la trajectoire (pointillés) : tout le monde prendrait un cut. Touche un autre endroit.', true);
    }
    st.draft.push(p);
    refresh();
  }

  // ── Souris et doigts : glisser déplace, molette ou pincement zoome ─────────
  const fingers = new Map();
  let moved = 0;
  function bindMap() {
    const m = $('cutMap');
    m.addEventListener('pointerdown', e => {
      if (!st || !st.map) return;
      try { m.setPointerCapture(e.pointerId); } catch (_) { /* pointeur déjà relâché */ }
      if (!fingers.size) moved = 0;
      fingers.set(e.pointerId, [e.clientX, e.clientY]);
      if (fingers.size > 1) moved = 99;
    });
    m.addEventListener('pointermove', e => {
      const was = fingers.get(e.pointerId);
      if (!was || !st || !st.map) return;
      const now = [e.clientX, e.clientY], other = [...fingers].find(([id]) => id !== e.pointerId);
      moved += Math.hypot(now[0] - was[0], now[1] - was[1]);
      fingers.set(e.pointerId, now);
      if (other) {
        const o = other[1], d0 = Math.hypot(was[0] - o[0], was[1] - o[1]), d1 = Math.hypot(now[0] - o[0], now[1] - o[1]);
        if (d0 > 5 && d1 > 5) zoomAt((now[0] + o[0]) / 2, (now[1] + o[1]) / 2, d0 / d1);
      } else if (moved > 6) {
        const k = perPx();
        st.view.x -= (now[0] - was[0]) * k; st.view.z -= (now[1] - was[1]) * k;
        applyView();
      }
    });
    const up = e => {
      if (!fingers.delete(e.pointerId)) return;
      if (e.type === 'pointerup' && !fingers.size && moved <= 6 && st && st.map) tap(e.clientX, e.clientY);
    };
    m.addEventListener('pointerup', up); m.addEventListener('pointercancel', up);
    m.addEventListener('wheel', e => { if (!st || !st.map) return; e.preventDefault(); zoomAt(e.clientX, e.clientY, e.deltaY > 0 ? 1.2 : 1 / 1.2); }, { passive: false });
  }

  async function open(track, layout) {
    if (!track) return deps.flash('Choisis d’abord le circuit.', true);
    let data;
    try { data = await deps.json('/api/rc/cut-lines?' + new URLSearchParams({ track, layout: layout || '' })); }
    catch (e) { return deps.flash(e.message, true); }
    fingers.clear();
    st = { track, layout: layout || '', map: data.map, lines: data.lines, draft: null, dirty: false, view: { x: 0, z: 0, w: 100 }, full: 1000 };
    $('cutTitle').textContent = track + (layout ? ' · ' + layout : '');
    $('cutMapBox').hidden = !data.map; $('cutNoMap').hidden = !!data.map;
    $('cutDialog').showModal();
    if (data.map) {
      $('cutCorner').replaceChildren(deps.el('option', { value: '' }, 'Tout le circuit'), ...data.map.corners.map((c, i) => deps.el('option', { value: i }, c.name)));
      $('cutCorner').hidden = !data.map.corners.length;
      drawMap(); showZones(); fit(data.map.line, 30); st.full = st.view.w;
      loadZones();
    }
    refresh();
  }
  async function save() {
    $('cutSave').disabled = true;
    try {
      const out = await deps.post('/api/rc/cut-lines', { track: st.track, layout: st.layout, lines: st.lines }, 'PUT');
      st.lines = out.lines; st.dirty = false; refresh();
      status('Enregistré. Les pilotes déjà connectés doivent revenir sur le serveur pour les recevoir.');
    } catch (e) { status(e.message, true); }
  }
  function close() {
    if (st && (st.dirty || (st.draft && st.draft.length > 1)) && !confirm('Quitter sans enregistrer les lignes ?')) return;
    $('cutDialog').close();
  }

  function init(d) {
    deps = d;
    bindMap();
    $('cutAdd').addEventListener('click', () => {
      if (!st.draft) st.draft = [];
      else {
        if (st.draft.length > 1) { st.lines.push({ name: 'Ligne ' + (st.lines.length + 1), points: st.draft }); st.dirty = true; }
        st.draft = null;
      }
      refresh();
    });
    $('cutUndo').addEventListener('click', () => { st.draft.pop(); refresh(); });
    $('cutSave').addEventListener('click', save);
    $('cutClose').addEventListener('click', close);
    $('cutDialog').addEventListener('cancel', e => { e.preventDefault(); close(); });
    $('cutZoomIn').addEventListener('click', () => zoomCenter(1 / 1.5));
    $('cutZoomOut').addEventListener('click', () => zoomCenter(1.5));
    $('cutZonesOn').addEventListener('change', showZones);
    $('cutCorner').addEventListener('change', e => {
      const c = e.target.value === '' ? null : st.map.corners[Number(e.target.value)];
      if (c) fit([[c.x, c.z]], 110); else fit(st.map.line, 30);
    });
    window.addEventListener('resize', () => { if (st && st.map && $('cutDialog').open) applyView(); });
  }
  window.GDSPRcCuts = { init, open, crossesTrack };
})();
