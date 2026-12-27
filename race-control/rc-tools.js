/* GDSP Race Control — outils repris de l'ancienne page Serveurs : mods partagés aux
   pilotes, course 2 avec redémarrage, journal des opérations. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const LONG_MS = 30 * 60 * 1000; // préparer les archives d'un gros circuit prend plusieurs minutes
  let deps = null;
  const size = n => (n >= 1e9 ? (n / 1e9).toFixed(2) + ' Go' : Math.max(1, Math.round(n / 1e6)) + ' Mo').replace('.', ',');
  function note(id, text, isError) {
    const n = $(id);
    n.hidden = !text; n.textContent = text || ''; n.className = 'flash' + (isError ? ' err' : '');
  }

  // ── Mods pour les pilotes ──
  const STATES = { ready: ['prêt', 'ok'], outdated: ['a changé depuis', 'warn'], todo: ['à préparer', 'warn'], kunos: ['contenu Kunos', 'info'], missing: ['introuvable sur le PC', 'err'] };
  let shareEvent = null, shareBusy = false;
  const shareUrl = () => '/api/rc/events/' + encodeURIComponent(shareEvent.id) + '/mods';
  function renderShare(d) {
    const { el } = deps, stale = d.items.some(i => i.state === 'todo' || i.state === 'outdated');
    $('shareItems').replaceChildren(...d.items.map(i => el('div', { class: 'item' },
      el('div', {}, i.kind === 'track' ? 'Circuit ' : i.pace ? 'Pace car fantôme ' : 'Voiture ', el('b', {}, i.id), i.size ? el('div', { class: 'meta' }, size(i.size)) : null),
      el('span', { class: 'badge ' + STATES[i.state][1] }, STATES[i.state][0]))));
    $('shareLinkBox').hidden = !d.shared; $('shareLink').value = d.url;
    $('shareOpen').href = d.url;
    $('shareGo').textContent = !d.shared ? 'Préparer et partager' : 'Mettre à jour les archives';
    $('shareGo').hidden = d.shared && !stale;
    $('shareStop').hidden = !d.shared;
  }
  async function shareRun(work, wait) {
    if (shareBusy) return;
    shareBusy = true; $('shareGo').disabled = $('shareStop').disabled = true;
    note('shareStatus', wait);
    try { note('shareStatus', await work() || ''); }
    catch (e) { note('shareStatus', e.message, true); }
    shareBusy = false; $('shareGo').disabled = $('shareStop').disabled = false;
  }
  function openShare(ev) {
    if (!shareBusy) {
      shareEvent = ev; $('shareTitle').textContent = ev.name;
      $('shareItems').replaceChildren(); $('shareLinkBox').hidden = $('shareGo').hidden = $('shareStop').hidden = true;
      shareRun(async () => { renderShare(await deps.json(shareUrl(), { timeoutMs: 120000 })); }, 'Lecture des mods…');
    }
    $('shareDialog').showModal();
  }
  const publish = () => shareRun(async () => {
    const d = await deps.post(shareUrl(), {}, 'POST', LONG_MS);
    renderShare(d);
    return d.refused.length ? 'Page ouverte, sans : ' + d.refused.join(', ') + '. Donne un autre lien aux pilotes pour ces mods.' : 'La page est ouverte : envoie le lien aux pilotes.';
  }, 'Préparation des archives. Un gros circuit prend plusieurs minutes…');
  function unpublish() {
    if (!confirm('Fermer la page des mods de « ' + shareEvent.name + ' » ? Le lien ne marchera plus. Tes mods installés ne changent pas.')) return;
    shareRun(async () => {
      const d = await deps.json(shareUrl(), { method: 'DELETE', timeoutMs: 120000 });
      renderShare(d);
      return 'Page fermée' + (d.freed ? ', ' + size(d.freed) + ' libérés.' : '.');
    }, 'Fermeture…');
  }

  // ── Course 2 avec redémarrage ──
  let race2 = null; // { sv, preview }
  const r2 = () => $('race2Form').elements;
  function race2Body() {
    const f = r2(), rev = f.reverse.value;
    return { file: f.file.value, mode: f.mode.value, value: Number(f.value.value), reverse: rev === 'n' ? Number(f.first.value) : Number(rev), sort: f.sort.value, waitSec: Number(f.wait.value) };
  }
  function race2Changed() {
    race2.preview = null;
    $('race2Grid').replaceChildren(); $('race2Actions').hidden = true;
    $('race2First').hidden = r2().reverse.value !== 'n';
  }
  async function openRace2(sv) {
    const { el } = deps;
    race2 = { sv, preview: null };
    $('race2Title').textContent = sv.label; $('race2Form').hidden = true; race2Changed();
    note('race2Status', 'Lecture des résultats…');
    $('race2Dialog').showModal();
    try {
      const d = await deps.json('/api/rc/servers/' + sv.id + '/race2');
      if (!d.results.length) { note('race2Status', 'Aucun résultat de course sur le circuit de « ' + d.event.name + ' ». acServer l’écrit à la fin de la course 1.', true); return; }
      r2().file.replaceChildren(...d.results.map(r => el('option', { value: r.file }, new Date(r.mtime).toLocaleString('fr-FR') + ' · ' + r.drivers + ' pilote(s)')));
      $('race2Form').hidden = false;
      const old = d.startedAt && d.results[0].mtime < Date.parse(d.startedAt);
      note('race2Status', old ? 'Attention : la dernière course trouvée date d’avant le lancement de « ' + d.event.name + ' ».' : '', old);
    } catch (e) { note('race2Status', e.message, true); }
  }
  async function previewRace2(e) {
    e.preventDefault();
    const { el } = deps, body = race2Body(), at = race2;
    race2Changed(); note('race2Status', 'Calcul de la grille…');
    try {
      const d = await deps.post('/api/rc/servers/' + at.sv.id + '/race2/preview', body);
      if (race2 !== at || JSON.stringify(race2Body()) !== JSON.stringify(body)) return;
      race2.preview = { body, revision: d.revision };
      $('race2Grid').replaceChildren(el('h3', {}, 'Grille de « ' + d.name + ' »'), el('table', { class: 'ah-table' }, el('tbody', {}, ...d.rows.map(r =>
        el('tr', {}, el('th', {}, r.position), el('td', {}, r.name || '—'), el('td', {}, r.model), el('td', {}, r.status))))));
      $('race2Launch').textContent = 'Créer et lancer sur ' + at.sv.label; $('race2Launch').hidden = !deps.canControl();
      $('race2Actions').hidden = false; note('race2Status', '');
    } catch (err) { note('race2Status', err.message, true); }
  }
  async function createRace2(launch) {
    const { sv, preview } = race2;
    if (!preview) return;
    if (launch && !confirm('Arrêter ' + sv.label + ' et le relancer avec la course 2 ? Les pilotes sont déconnectés et ont ' + preview.body.waitSec + ' s pour revenir. Vérifie que la course 1 est bien terminée.')) return;
    $('race2Create').disabled = $('race2Launch').disabled = true;
    let created = null;
    try {
      note('race2Status', 'Création de la course 2…');
      created = (await deps.post('/api/rc/servers/' + sv.id + '/race2', { ...preview.body, revision: preview.revision })).event;
      if (launch) {
        note('race2Status', 'Relance de ' + sv.label + '…');
        if (await deps.isRunning(sv.id)) await deps.post('/api/rc/servers/' + sv.id + '/stop', { confirmation: sv.id }, 'POST', 60000);
        await deps.post('/api/rc/servers/' + sv.id + '/start', { confirmation: sv.id, eventId: created.id }, 'POST', 120000);
      }
      $('race2Dialog').close();
      deps.flash(launch ? sv.label + ' relancé avec « ' + created.name + ' ». Dis aux pilotes de se reconnecter.' : '« ' + created.name + ' » est dans tes événements.');
    } catch (e) {
      if (created) race2Changed(); // déjà créé : ne pas le créer deux fois
      note('race2Status', (created ? '« ' + created.name + ' » est créé, mais pas lancé : ' : '') + e.message + (created ? ' Lance-le depuis la carte du serveur.' : ''), true);
    }
    $('race2Create').disabled = $('race2Launch').disabled = false;
    await deps.reload();
  }

  // ── Journal des opérations ──
  const LABELS = {
    'event-save': 'Événement enregistré', 'event-delete': 'Événement supprimé', start: 'Démarrage', stop: 'Arrêt', race2: 'Course 2', 'cut-lines': 'Lignes de cut',
    'server-settings': 'Réglages du serveur', 'server-import': 'Reprise du preset CM', 'mods-share': 'Mods partagés aux pilotes', 'mods-unshare': 'Partage des mods fermé', 'live-server': 'Serveur suivi sur le Live', 'live-server-remove': 'Serveur retiré du Live', 'live-server-udp': 'Flux UDP d’un serveur du Live',
    'mod-upload': 'Envoi de mod', 'mod-extract': 'Extraction de mod', 'mod-install': 'Installation de mod', 'mod-add': 'Ajout de skin ou variante', 'mod-rollback': 'Annulation de mod',
    save: 'Préréglage CM enregistré', restore: 'Préréglage CM restauré', unblock: 'Déblocage', 'mods-publish': 'Mods CM publiés', 'content-json-clear': 'Nettoyage content.json'
  };
  function auditRow(e) {
    const { el } = deps, d = e.detail || {}, server = { local1: 'CM1', local2: 'CM2' }[e.server];
    const about = [server, d.name || d.id || d.file || d.folder || d.eventId || d.track, d.layout, d.replace ? 'remplacement' : '', d.format, d.error].filter(Boolean);
    return el('div', { class: 'item' }, el('div', {}, el('b', {}, LABELS[e.action] || e.action), el('div', { class: 'meta' }, [new Date(e.at).toLocaleString('fr-FR'), ...about].join(' · '))),
      el('span', { class: 'badge ' + (e.result === 'ok' ? 'ok' : 'err') }, e.result === 'ok' ? 'fait' : 'refusé'));
  }
  async function loadAudit() {
    const { el } = deps, list = $('auditList');
    try {
      const d = await deps.json('/api/server-manager/audit?limit=100');
      list.replaceChildren(...(d.entries.length ? d.entries.map(auditRow) : [el('p', { class: 'hint' }, d.configured ? 'Aucune opération notée.' : 'Dossier de sauvegarde non configuré sur le PC serveur : rien n’est noté.')]));
    } catch (e) { list.replaceChildren(el('p', { class: 'hint' }, e.message)); }
  }

  function init(d) {
    deps = d;
    $('shareGo').addEventListener('click', publish);
    $('shareStop').addEventListener('click', unpublish);
    $('race2Form').addEventListener('submit', previewRace2);
    $('race2Form').addEventListener('input', race2Changed);
    $('race2Create').addEventListener('click', () => createRace2(false));
    $('race2Launch').addEventListener('click', () => createRace2(true));
  }
  window.GDSPRcTools = { init, openShare, openRace2, loadAudit };
})();
