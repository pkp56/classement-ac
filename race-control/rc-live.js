/* GDSP Race Control — serveurs AssettoHosting suivis sur la page Live. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const STATES = { live: ['en direct', 'ok'], offline: ['ne répond pas', 'err'], waiting: ['lecture en cours', 'info'] };
  const SESSIONS = { practice: 'essais', qualify: 'qualification', race: 'course', booking: 'réservation' };
  const UDP = {
    live: ['flux complet', 'ok', () => 'Le flux arrive : carte, vitesse, fil et commandes sont sur le Live.'],
    partial: ['flux partiel', 'warn', () => 'AssettoHosting envoie, mais ne répond pas aux demandes : son port est sans doute fermé de l’extérieur. Le circuit et les commandes manqueront.'],
    other: ['adresse inattendue', 'err', m => 'Des paquets arrivent de ' + m + ', pas de l’adresse du serveur : ils sont ignorés.'],
    error: ['port refusé', 'err', m => 'Le PC serveur ne peut pas écouter sur ce port : ' + m],
    waiting: ['flux attendu', 'info', m => 'Rien reçu pour l’instant. Fais les trois réglages, puis relance l’événement.' + (m ? ' (' + m + ')' : '')]
  };
  let deps = null, timer = null, editing = '', busy = false, udpId = '', address = null;

  function note(text, isError, id) {
    const n = $(id || 'liveSrvStatus');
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
      el('div', {}, el('b', {}, s.name), ' ', el('span', { class: 'badge ' + kind }, label), ' ',
        s.udpState ? el('span', { class: 'badge ' + UDP[s.udpState.state][1] }, UDP[s.udpState.state][0]) : null,
        el('div', { class: 'meta' }, [s.url.replace(/^https?:\/\//, ''), ...about].filter(Boolean).join(' · '))),
      el('div', { class: 'acts' },
        el('a', { class: 'btn btn-sm', href: '/live-timing?source=' + encodeURIComponent(s.id), target: '_blank', rel: 'noopener' }, 'Voir le Live'),
        el('button', { class: 'btn btn-sm', type: 'button', onclick: () => openUdp(s) }, 'Carte et commandes'),
        el('button', { class: 'btn btn-sm', type: 'button', onclick: () => { note(''); edit(s); } }, 'Modifier'),
        el('button', { class: 'btn btn-sm btn-red', type: 'button', onclick: () => remove(s) }, 'Retirer')));
  }
  function render(d) {
    $('liveSrvList').replaceChildren(...d.servers.map(row));
    $('liveSrvOff').hidden = d.enabled;
    $('liveSrvForm').hidden = !editing && d.servers.length >= d.max;
    const shown = $('udpDialog').open && d.servers.find(s => s.id === udpId);
    if (shown) renderUdp(shown);
  }
  async function load() {
    try { render(await deps.json('/api/rc/live-servers')); } catch (e) { note(e.message, true); }
  }
  async function run(work, where) {
    if (busy) return;
    const buttons = [$('liveSrvSave'), $('udpSave'), $('udpStop')];
    busy = true; buttons.forEach(b => { b.disabled = true; });
    try { await work(); } catch (e) { note(e.message, true, where); }
    busy = false; buttons.forEach(b => { b.disabled = false; });
  }
  // ── Flux UDP ──
  function renderUdp(s) {
    $('udpSteps').hidden = $('udpStop').hidden = !s.udp;
    $('udpSave').textContent = s.udp ? 'Changer les ports' : 'Activer la réception';
    if (!s.udp) return;
    const [, kind, say] = UDP[s.udpState ? s.udpState.state : 'waiting'];
    note(say(s.udpState && s.udpState.message || ''), kind === 'err', 'udpStatus');
    const ip = address && address.ip, host = new URL(s.url).hostname;
    $('udpListen').value = '0.0.0.0:' + s.udp.remotePort;
    $('udpSend').value = (ip || 'IP-PUBLIQUE-DE-TA-BOX') + ':' + s.udp.listenPort;
    $('udpAllow').value = ip || 'IP-PUBLIQUE-DE-TA-BOX';
    $('udpIpHint').textContent = (ip ? 'L’adresse ' + ip + ' est celle de ' + address.host + '. ' : 'Le site n’a pas trouvé l’adresse publique de ta box : remplace-la à la main. ')
      + 'Remplis toujours l’IP Allow List : vide, n’importe qui pourrait envoyer des commandes. Si l’adresse de ta box change, ces deux champs sont à mettre à jour.';
    $('udpBox').textContent = 'Redirige le port UDP ' + s.udp.listenPort + ' vers le PC serveur (petitpkp), même port ' + s.udp.listenPort + '. UDP seulement.';
    $('udpFirewall').value = 'New-NetFirewallRule -DisplayName "GDSP Live ' + s.udp.listenPort + '" -Direction Inbound -Action Allow -Protocol UDP -LocalPort ' + s.udp.listenPort + ' -RemoteAddress ' + host;
  }
  async function openUdp(s) {
    udpId = s.id; $('udpTitle').textContent = s.name; note('', false, 'udpStatus');
    const f = $('udpForm').elements, ports = s.udp || s.udpSuggested;
    f.listenPort.value = ports.listenPort; f.remotePort.value = ports.remotePort;
    renderUdp(s); $('udpDialog').showModal();
    try { address = await deps.json('/api/rc/live-servers/address'); } catch (e) { return; }
    load();
  }
  const sendUdp = body => run(async () => {
    note('', false, 'udpStatus');
    render(await deps.post('/api/rc/live-servers/' + encodeURIComponent(udpId) + '/udp', body));
    if (body.enabled === false) note('Flux coupé. Retire aussi le bloc UDP sur AssettoHosting et la redirection de ta box.', false, 'udpStatus');
  }, 'udpStatus');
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
    $('udpForm').addEventListener('submit', e => {
      e.preventDefault();
      const f = e.target.elements;
      sendUdp({ enabled: true, listenPort: Number(f.listenPort.value), remotePort: Number(f.remotePort.value) });
    });
    $('udpStop').addEventListener('click', () => sendUdp({ enabled: false }));
    $('liveSrvCancel').addEventListener('click', () => { note(''); edit(null); load(); });
  }
  window.GDSPRcLive = { init, open };
})();
