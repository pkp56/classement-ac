/* GDSP Race Control — onglet Mods : installer, remplacer ou annuler un circuit ou
   une voiture. Mêmes routes et mêmes contrôles que le bloc « 05 / Mods » de
   l'ancienne page Serveurs (/api/server-manager/content/*). */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  // Un gros circuit peut prendre plusieurs minutes à décompresser ou à copier.
  const SLOW_MS = 20 * 60 * 1000;
  let deps = null, busy = false;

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

  function render(d, running) {
    const { el } = deps, can = d.writesEnabled && d.importRootReady;
    $('modRoot').replaceChildren('Dossier d’imports sur le PC serveur : ', el('code', {}, d.importRoot || 'non configuré'),
      d.importRootReady ? '' : ' (introuvable : crée-le, ou renseigne GDSP_CM_IMPORT_ROOT)');
    $('modWarn').hidden = d.writesEnabled && !running.length;
    $('modWarn').textContent = !d.writesEnabled ? 'Installation désactivée : elle demande le PC Windows des serveurs avec GDSP_CM_WRITES_ENABLED=1.'
      : 'En marche : ' + running.join(' et ') + '. Arrête les deux serveurs avant d’installer un mod.';

    const imports = (d.imports || []).filter(i => i.error || (i.items || []).length);
    const extracted = new Set(imports.map(i => i.folder));
    fill('modArchives', (d.archives || []).map(a => row(el('b', {}, a.file), size(a.size),
      !a.supported ? el('span', { class: 'badge warn' }, 'recompresse en .zip')
        : extracted.has(a.target) ? el('span', { class: 'badge ok' }, 'déjà extrait') : button('Extraire', () => extract(a.file), can))), 'Aucune archive déposée.');

    fill('modImports', imports.flatMap(imp => imp.error ? [row(el('b', {}, imp.folder), imp.error)] : imp.items.map(it => row(
      el('span', {}, kindLabel(it.kind) + ' ', el('b', {}, it.id)), 'dossier ' + imp.folder,
      it.valid ? el('span', { class: 'badge ' + (it.installed ? 'info' : 'ok') }, it.installed ? 'déjà installé' : 'complet') : el('span', { class: 'badge err' }, 'incomplet'),
      !it.valid ? null : it.installed ? button('Remplacer', () => install(imp.folder, it, true), can) : button('Installer', () => install(imp.folder, it, false), can, 'btn-gold')))), 'Aucun mod extrait en attente.');

    fill('modHistory', (d.history || []).map(h => row(el('span', {}, kindLabel(h.kind) + ' ', el('b', {}, h.modId)),
      new Date(h.createdAt).toLocaleString('fr-FR') + ' · ' + h.status, h.canRollback ? button('Annuler', () => rollback(h), d.writesEnabled) : null)), 'Aucun remplacement.');
  }

  async function load() {
    try { render(...await Promise.all([deps.json('/api/server-manager/content/imports', { timeoutMs: 120000 }), deps.runningServers()])); }
    catch (e) { status(e.message, true); }
  }
  async function run(url, body, wait, done) {
    if (busy) return;
    busy = true;
    document.querySelectorAll('#tab-mods .acts button').forEach(b => { b.disabled = true; });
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
      d => 'Extrait : ' + (d.items || []).map(i => i.id).join(', ') + '. Il reste à l’installer.');
  }
  function install(folder, { kind, id }, replace) {
    if (!confirm((replace ? 'Remplacer ' + id + ' ? L’ancienne version est sauvegardée avant, et tu pourras annuler.' : 'Installer ' + id + ' ?')
      + ' Content Manager doit être fermé sur le PC serveur, et les deux serveurs arrêtés.')) return;
    run('/api/server-manager/content/install', { folder, kind, id, replace, confirmation: id, cmClosed: true }, (replace ? 'Remplacement de ' : 'Installation de ') + id + '…', d => {
      deps.contentChanged();
      return d.replaced ? id + ' remplacé, ancienne version sauvegardée.' : id + ' installé. Il est dans la liste de l’éditeur à la prochaine ouverture d’un événement.';
    });
  }
  function rollback(h) {
    if (!confirm('Remettre l’ancienne version de ' + h.modId + ' ? La version actuelle est sauvegardée avant. Content Manager doit être fermé sur le PC serveur, et les deux serveurs arrêtés.')) return;
    run('/api/server-manager/content/rollback', { historyId: h.id, confirmation: h.id, cmClosed: true }, 'Retour à l’ancienne version de ' + h.modId + '…', () => {
      deps.contentChanged();
      return 'Ancienne version de ' + h.modId + ' remise en place.';
    });
  }

  function init(d) {
    deps = d;
    $('modRefresh').addEventListener('click', () => { status(''); load(); });
  }
  window.GDSPRcMods = { init, open: () => { if (!busy) load(); } };
})();
