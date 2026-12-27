/* GDSP Race Control — serveurs AssettoHosting suivis sur la page Live. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const STATES = { live: ['en direct', 'ok'], offline: ['ne répond pas', 'err'], waiting: ['lecture en cours', 'info'] };
  const SESSIONS = { practice: 'essais', qualify: 'qualification', race: 'course', booking: 'réservation' };
  let deps = null, timer = null, editing = '', busy = false;

  function note(text, isError) {
    const n = $('liveSrvStatus');
    n.hidden = !text; n.textContent = text || ''; n.className = 'flash' + (isError ? ' err' : '');
  }
  function edit(server) {
    const f = $('liveSrvForm').elements;
    editing = server ? server.id : '';
    f.name.value = server ? server.name : ''; f.link.value = server ? server.url : '';
    $('liveSrvSave').textContent = server ? 'Enregistrer' : 'Ajouter au Live';
    $('liveSrvCancel').hidden = !server;
    if (server) f.link.focus();
  }
  function row(s) {
    const { el } = deps, [label, kind] = STATES[s.state] || STATES.waiting;
    const about = s.state === 'live' ? [s.server, s.track, SESSIONS[s.session], s.drivers + ' pilote' + (s.drivers > 1 ? 's' : '')] : [s.hint];
    return el('div', { class: 'item' },
      el('div', {}, el('b', {}, s.name), ' ', el('span', { class: 'badge ' + kind }, label),
        el('div', { class: 'meta' }, [s.url.replace(/^https?:\/\//, ''), ...about].filter(Boolean).join(' · '))),
      el('div', { class: 'acts' },
        el('a', { class: 'btn btn-sm', href: '/live-timing?source=' + encodeURIComponent(s.id), target: '_blank', rel: 'noopener' }, 'Voir le Live'),
        el('button', { class: 'btn btn-sm', type: 'button', onclick: () => { note(''); edit(s); } }, 'Modifier'),
        el('button', { class: 'btn btn-sm btn-red', type: 'button', onclick: () => remove(s) }, 'Retirer')));
  }
  function render(d) {
    $('liveSrvList').replaceChildren(...d.servers.map(row));
    $('liveSrvOff').hidden = d.enabled;
    $('liveSrvForm').hidden = !editing && d.servers.length >= d.max;
  }
  async function load() {
    try { render(await deps.json('/api/rc/live-servers')); } catch (e) { note(e.message, true); }
  }
  async function run(work) {
    if (busy) return;
    busy = true; $('liveSrvSave').disabled = true;
    try { await work(); } catch (e) { note(e.message, true); }
    busy = false; $('liveSrvSave').disabled = false;
  }
  function save(e) {
    e.preventDefault();
    const f = $('liveSrvForm').elements;
    run(async () => {
      const d = await deps.post('/api/rc/live-servers', { id: editing, name: f.name.value, link: f.link.value });
      const changed = !!editing;
      edit(null); render(d);
      note(changed ? 'Serveur modifié.' : 'Serveur ajouté : il est dans le menu de la page Live.');
      setTimeout(load, 3000); // le temps de la première lecture
    });
  }
  function remove(s) {
    if (!confirm('Retirer « ' + s.name + ' » de la page Live ? Le serveur lui-même ne change pas.')) return;
    run(async () => {
      const d = await deps.json('/api/rc/live-servers/' + encodeURIComponent(s.id), { method: 'DELETE' });
      if (editing === s.id) edit(null);
      render(d); note('« ' + s.name + ' » n’est plus sur le Live.');
    });
  }
  /** Onglet Serveurs affiché : état relu toutes les 10 s tant qu'il l'est. */
  function open() {
    load(); clearInterval(timer);
    timer = setInterval(() => {
      if ($('tab-servers').hidden) { clearInterval(timer); return; }
      if (!document.hidden && !busy) load();
    }, 10000);
  }
  function init(d) {
    deps = d;
    $('liveSrvForm').addEventListener('submit', save);
    $('liveSrvCancel').addEventListener('click', () => { note(''); edit(null); load(); });
  }
  window.GDSPRcLive = { init, open };
})();
