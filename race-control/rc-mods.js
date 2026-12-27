/* GDSP Race Control — onglet Mods : installer, remplacer ou annuler un circuit ou
   une voiture. Mêmes routes et mêmes contrôles que le bloc « 05 / Mods » de
   l'ancienne page Serveurs (/api/server-manager/content/*). */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  // Un gros circuit peut prendre plusieurs minutes à décompresser ou à copier.
  const SLOW_MS = 20 * 60 * 1000;
  let deps = null, busy = false, sending = null;

  const size = n => (n >= 1e9 ? (n / 1e9).toFixed(2) + ' Go' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' Mo' : Math.max(1, Math.round(n / 1e3)) + ' Ko').replace('.', ',');
  const kindLabel = k => (k === 'tracks' ? 'Circuit' : 'Voiture');

  function status(text, isError) {
    const s = $('modStatus');
    s.hidden = !text; s.textContent = text || ''; s.className = 'flash' + (isError ? ' err' : '');
  }
  function row(title, meta, ...acts) {
    const { el } = deps;
    return el('div', { class: 'item' }, el('div', {}, title, meta ? el('div', { class: 'meta' }, meta) : null), el('div', { class: 'acts' }, ...acts));
  }
  function button(label, onclick, enabled, cls = '') {
    return deps.el('button', { class: 'btn btn-sm ' + cls, type: 'button', disabled: !enabled || busy, onclick }, label);
  }
  const fill = (id, rows, empty) => $(id).replaceChildren(...(rows.length ? rows : [deps.el('p', { class: 'hint' }, empty)]));

  const names = skins => skins.slice(0, 4).map(s => s.name).join(', ') + (skins.length > 4 ? '…' : '');
  // Skins ou variante : à ajouter à une voiture ou un circuit déjà installé.
  function addonRow(folder, it, can, inventory) {
    const { el } = deps, track = it.kind === 'tracks';
    const what = it.addon === 'variante' ? 'Variante de circuit' : (it.skins.length > 1 ? it.skins.length + ' skins' : 'Skin') + (track ? ' de circuit' : ' de voiture');
    const meta = 'dossier ' + folder + (it.addon === 'skins' ? ' · ' + names(it.skins) : ' · les autres variantes ne changent pas');
    const title = el('span', {}, what, ' ', it.installed ? el('b', {}, 'pour ' + it.id) : it.id ? 'pour ' + it.id : '');
    if (it.installed) return row(title, meta, button('Ajouter à ' + it.id, () => add(folder, it, it.id), can, 'btn-gold'));
    const absent = it.id ? el('span', { class: 'badge warn' }, it.id + ' n’est pas installé') : null;
    if (it.addon === 'variante') return row(title, meta, absent);
    const pick = deps.picker((inventory[it.kind] || []).map(x => x.id), '', { placeholder: track ? 'choisir le circuit' : 'choisir la voiture' });
    return row(title, meta, absent, pick.node, button('Ajouter', () => { const id = pick.get(); if (id) add(folder, it, id); else pick.field.focus(); }, can, 'btn-gold'));
  }

  function render(d, running, inventory) {
    const { el } = deps, can = d.writesEnabled && d.importRootReady;
    $('modRoot').replaceChildren('Tu peux aussi déposer l’archive à la main sur le PC serveur, dans : ', el('code', {}, d.importRoot || 'non configuré'),
      d.importRootReady ? '' : ' (introuvable : crée-le, ou renseigne GDSP_CM_IMPORT_ROOT)');
    const wr = d.winrar || {};
    $('modWinrar').textContent = wr.ready ? 'WinRAR ' + wr.version + ' ouvre les .rar, les .7z et les gros .zip.' : 'Seuls les .zip de moins de 2 Go marchent pour l’instant. ' + (wr.reason || '');
    $('modSend').disabled = !can || busy;
    $('modWarn').hidden = d.writesEnabled && !running.length;
    $('modWarn').textContent = !d.writesEnabled ? 'Installation désactivée : elle demande le PC Windows des serveurs avec GDSP_CM_WRITES_ENABLED=1.'
      : 'En marche : ' + running.join(' et ') + '. Arrête les deux serveurs avant d’installer un mod.';

    const imports = (d.imports || []).filter(i => i.error || (i.items || []).length);
    const extracted = new Set(imports.map(i => i.folder));
    fill('modArchives', (d.archives || []).map(a => row(el('b', {}, a.file), size(a.size),
      !a.supported ? el('span', { class: 'badge warn' }, /\.(rar|7z)$/i.test(a.file) ? 'demande WinRAR' : 'recompresse en .zip')
        : extracted.has(a.target) ? el('span', { class: 'badge ok' }, 'déjà extrait') : button('Extraire', () => extract(a.file), can))), 'Aucune archive déposée.');

    fill('modImports', imports.flatMap(imp => imp.error ? [row(el('b', {}, imp.folder), imp.error)] : imp.items.map(it => it.addon ? addonRow(imp.folder, it, can, inventory) : row(
      el('span', {}, kindLabel(it.kind) + ' ', el('b', {}, it.id)), 'dossier ' + imp.folder + (it.reason ? ' · ' + it.reason : ''),
      it.valid ? el('span', { class: 'badge ' + (it.installed ? 'info' : 'ok') }, it.installed ? 'déjà installé' : 'complet') : el('span', { class: 'badge err' }, 'incomplet'),
      !it.valid ? null : it.installed ? button('Remplacer', () => install(imp.folder, it, true), can) : button('Installer', () => install(imp.folder, it, false), can, 'btn-gold')))), 'Aucun mod extrait en attente.');

    fill('modHistory', (d.history || []).map(h => row(el('span', {}, kindLabel(h.kind) + ' ', el('b', {}, h.modId)),
      new Date(h.createdAt).toLocaleString('fr-FR') + ' · ' + (h.type === 'ajout' ? h.what + ' · ' : '') + h.status, h.canRollback ? button('Annuler', () => rollback(h), d.writesEnabled) : null)), 'Aucun remplacement.');
  }

  // Même unité que l'Explorateur Windows (1 Go = 1024³ octets).
  const GO = 1024 ** 3;
  const disk = n => (n >= 1000 * GO ? (n / GO / 1024).toFixed(2) + ' To' : (n / GO).toFixed(n >= 100 * GO ? 0 : 1) + ' Go').replace('.', ',');
  async function loadDisks() {
    const { el } = deps, hint = t => $('modDisks').replaceChildren(el('p', { class: 'hint' }, t));
    try {
      const { disks } = await deps.json('/api/server-manager/disks');
      if (!disks.length) return hint('Aucun disque lisible.');
      // Même règle que l'installation : le disque le plus libre parmi ceux qui ont un dossier content.
      const best = use => disks.filter(d => d.uses.includes(use)).sort((a, b) => b.free - a.free)[0];
      $('modDisks').replaceChildren(...disks.map(d => {
        const next = [['circuits', 'circuit'], ['voitures', 'voiture']].filter(([use]) => best(use) === d).map(([, one]) => one);
        const level = d.free < 5 * GO ? 'err' : d.free < 20 * GO ? 'warn' : '';
        const bar = el('span', {});
        bar.style.width = Math.min(100, Math.max(0, (1 - d.free / d.total) * 100)) + '%';
        return el('div', { class: 'disk ' + level },
          el('div', { class: 'row-between' }, el('b', {}, d.name), level ? el('span', { class: 'badge ' + level }, level === 'err' ? 'presque plein' : 'à surveiller') : null),
          el('div', { class: 'disk-bar' }, bar),
          el('div', {}, el('b', {}, disk(d.free)), ' libres sur ' + disk(d.total)),
          d.uses.length ? el('div', { class: 'meta' }, 'GDSP : ' + d.uses.join(', ')) : null,
          next.length ? el('div', { class: 'meta' }, el('b', {}, 'Prochain mod installé ici : ' + next.join(' ou '))) : null);
      }));
    } catch (e) { hint('Place des disques indisponible : ' + e.message); }
  }

  async function load() {
    loadDisks();
    try { render(...await Promise.all([deps.json('/api/server-manager/content/imports', { timeoutMs: 120000 }), deps.runningServers(), deps.loadInventory()])); }
    catch (e) { status(e.message, true); }
  }
  const lock = () => document.querySelectorAll('#tab-mods .acts button, #modSend').forEach(b => { b.disabled = true; });
  async function run(url, body, wait, done) {
    if (busy) return;
    busy = true;
    lock();
    status(wait + ' Laisse cette page ouverte.');
    let text = '', error = false;
    try { text = done(await deps.post(url, body, 'POST', SLOW_MS)); }
    catch (e) { text = e.message; error = true; }
    busy = false;
    await load();
    status(text, error);
  }

  function extract(file) {
    if (!confirm('Extraire ' + file + ' ? L’archive est contrôlée puis décompressée dans le dossier d’imports. Rien n’est encore installé.')) return;
    run('/api/server-manager/content/extract', { file, confirmation: file }, 'Extraction de ' + file + '…',
      d => 'Extrait : ' + (d.items || []).map(i => i.addon === 'skins' ? (i.skins.length > 1 ? i.skins.length + ' skins' : 'skin ' + i.skins[0].name) : i.id).join(', ') + '. Il reste à l’installer ou à l’ajouter.');
  }
  function install(folder, { kind, id }, replace) {
    if (!confirm((replace ? 'Remplacer ' + id + ' ? L’ancienne version est sauvegardée avant, et tu pourras annuler.' : 'Installer ' + id + ' ?')
      + ' Content Manager doit être fermé sur le PC serveur, et les deux serveurs arrêtés.')) return;
    run('/api/server-manager/content/install', { folder, kind, id, replace, confirmation: id, cmClosed: true }, (replace ? 'Remplacement de ' : 'Installation de ') + id + '…', d => {
      deps.contentChanged();
      return d.replaced ? id + ' remplacé, ancienne version sauvegardée.' : id + ' installé' + (d.drive ? ' sur ' + d.drive : '') + '. Il est dans la liste de l’éditeur à la prochaine ouverture d’un événement.';
    });
  }
  function add(folder, it, id) {
    if (!confirm('Ajouter ' + (it.addon === 'variante' ? 'cette variante' : names(it.skins)) + ' à ' + id + ' ? Le reste du mod ne change pas, et tu pourras annuler.'
      + ' Content Manager doit être fermé sur le PC serveur, et les deux serveurs arrêtés.')) return;
    run('/api/server-manager/content/add', { folder, source: it.source, target: id, confirmation: id, cmClosed: true }, 'Ajout à ' + id + '…', d => {
      deps.contentChanged();
      if (!d.history) return 'Déjà présent dans ' + id + ' : rien à changer.';
      return 'Ajouté à ' + id + ' : ' + d.added + ' fichier(s)' + (d.changed ? ', et ' + d.changed + ' remplacé(s) après sauvegarde' : '') + '.';
    });
  }
  function rollback(h) {
    if (!confirm((h.type === 'ajout' ? 'Retirer cet ajout (' + h.what + ') de ' + h.modId + ' ?' : 'Remettre l’ancienne version de ' + h.modId + ' ? La version actuelle est sauvegardée avant.') + ' Content Manager doit être fermé sur le PC serveur, et les deux serveurs arrêtés.')) return;
    run('/api/server-manager/content/rollback', { historyId: h.id, confirmation: h.id, cmClosed: true }, (h.type === 'ajout' ? 'Retrait de l’ajout dans ' : 'Retour à l’ancienne version de ') + h.modId + '…', () => {
      deps.contentChanged();
      return h.type === 'ajout' ? 'Ajout retiré de ' + h.modId + '.' : 'Ancienne version de ' + h.modId + ' remise en place.';
    });
  }

  // --- Envoi d'une archive par morceaux. Le serveur dit où reprendre : renvoyer le même
  // fichier après une coupure continue là où il s'était arrêté. ---
  const UPLOAD = '/api/server-manager/content/upload';
  const RETRY_MS = [1000, 2000, 5000, 10000, 20000, 30000];
  const remaining = s => (s < 60 ? 'moins d’une minute' : s < 3600 ? 'environ ' + Math.round(s / 60) + ' min' : 'environ ' + (s / 3600).toFixed(1).replace('.', ',') + ' h');

  async function send(file) {
    if (busy || !file) return;
    const id = { name: file.name, size: file.size, modified: file.lastModified };
    const query = extra => UPLOAD + '?' + new URLSearchParams({ ...id, ...extra });
    const job = sending = { stopped: false };
    let text = '', error = false, started = false;
    busy = true; lock();
    status('Préparation de l’envoi de ' + file.name + '…');
    try {
      const start = await deps.json(query({}));
      if (start.exists && !confirm(start.file + ' est déjà dans le dossier d’imports. Remplacer cette archive ? Le mod installé ne change pas.')) return;
      const t0 = Date.now(), from = start.offset;
      let offset = from, failures = 0;
      started = true;
      const progress = () => {
        const speed = (offset - from) / Math.max(1, (Date.now() - t0) / 1000);
        $('modBar').value = offset / file.size * 100;
        $('modRate').textContent = Math.floor(offset / file.size * 100) + ' % · ' + size(offset) + ' sur ' + size(file.size)
          + (speed ? ' · ' + size(speed) + '/s · reste ' + remaining((file.size - offset) / speed) : '');
      };
      $('modProgress').hidden = false; progress();
      status((from ? 'Reprise de l’envoi de ' : 'Envoi de ') + start.file + '. Laisse cette page ouverte.');
      while (offset < file.size && !job.stopped) {
        try {
          const r = await deps.json(query({ offset }), {
            method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, timeoutMs: 10 * 60 * 1000,
            body: file.slice(offset, offset + start.chunkBytes)
          });
          if (r.offset > offset) failures = 0;
          else if (++failures > RETRY_MS.length) throw new Error('L’envoi n’avance plus.');
          offset = r.offset; progress();
        } catch (e) {
          if (job.stopped) break;
          // Un refus du serveur est définitif ; une coupure ou un site occupé se réessaie.
          if (failures >= RETRY_MS.length || /^Connexion administrateur/.test(e.message) || (e.status && e.status < 500 && ![403, 408, 409, 429].includes(e.status))) throw e;
          $('modRate').textContent = 'Coupure, nouvel essai… (' + e.message + ')';
          await new Promise(ok => setTimeout(ok, RETRY_MS[failures++]));
          offset = (await deps.json(query({})).catch(() => ({ offset }))).offset;
        }
      }
      if (offset < file.size) text = 'Envoi arrêté. Choisis à nouveau le même fichier dans les 7 jours pour le reprendre.';
      else {
        const done = await deps.post(UPLOAD + '/finish', { ...id, replace: start.exists }, 'POST', 120000);
        text = done.file + ' est arrivé sur le PC serveur. Il reste à l’extraire.';
      }
    } catch (e) {
      text = e.message + (started ? ' Ce qui est déjà envoyé est gardé : choisis à nouveau le même fichier pour reprendre.' : ''); error = true;
    } finally {
      busy = false; sending = null;
      $('modProgress').hidden = true;
      await load();
      status(text, error);
    }
  }

  function init(d) {
    deps = d;
    $('modSend').addEventListener('click', () => $('modFile').click());
    $('modFile').addEventListener('change', e => { const file = e.target.files[0]; e.target.value = ''; send(file); });
    $('modStop').addEventListener('click', () => { if (sending) { sending.stopped = true; $('modRate').textContent = 'Arrêt après le morceau en cours…'; } });
    // L'appli Windows ne pose pas la question : elle resterait bloquée ouverte.
    if (!/Electron/.test(navigator.userAgent)) window.addEventListener('beforeunload', e => { if (sending) { e.preventDefault(); e.returnValue = ''; } });
    $('modRefresh').addEventListener('click', () => { status(''); load(); });
  }
  window.GDSPRcMods = { init, open: () => { if (!busy) load(); } };
})();
