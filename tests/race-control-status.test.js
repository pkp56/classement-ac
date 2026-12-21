'use strict';
// Page « En place » de Race Control : le script servi porte son emplacement et
// l'adresse d'envoi, le site garde la dernière photo de chaque serveur.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fengari = require('fengari');
const presets = require('../tools/race-control/presets');
const { createStatusStore, normalizeReport } = require('../tools/race-control/status');

const root = path.resolve(__dirname, '..');
const { lauxlib, lua, to_luastring, to_jsstring } = fengari;

function report(extra = {}) {
  return {
    v: 'GDSP-RS 1.3.0', slot: 2, label: 'GT3', configHash: 'abcdef012345', server: 'GDSP #1 Lola',
    track: 'spa', session: 3, phase: 1, cars: 18, cuts: true, rolling: true, penaltyNative: 'absent',
    cfg: { paceKmh: 95, formationMode: '2x2', 'bad key': 1, nested: { x: 1 } }, ...extra
  };
}

function tmpFile(name) {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-rc-status-')), name);
}

test('État Race Control : validé, nettoyé et conservé par serveur', () => {
  assert.equal(normalizeReport({ v: 'autre script' }), null);
  assert.equal(normalizeReport(null), null);
  const clean = normalizeReport(report({ server: 'GDSP\n<b>1</b>', slot: 9, penaltyNative: 'peut-être' }));
  assert.equal(clean.server, 'GDSP <b>1</b>');
  assert.equal(clean.slot, null);
  assert.equal(clean.penaltyNative, null);
  assert.deepEqual(clean.cfg, { paceKmh: 95, formationMode: '2x2' });

  const file = tmpFile('status.json');
  const store = createStatusStore({ file });
  const t0 = Date.parse('2026-12-21T20:00:00Z');
  assert.equal(store.record(report(), { ip: '1.2.3.4', now: t0 }).ok, true);
  // Même adresse trop vite : refusé, sans écraser l'état.
  assert.equal(store.record(report({ phase: 3 }), { ip: '1.2.3.4', now: t0 + 1000 }).status, 429);
  assert.equal(store.record(report({ phase: 3 }), { ip: '1.2.3.4', now: t0 + 6000 }).ok, true);
  assert.equal(store.record(report({ server: 'GDSP #2' }), { ip: '5.6.7.8', now: t0 + 7000 }).ok, true);
  const list = store.list(t0 + 10000);
  assert.equal(list.length, 2);
  assert.equal(list[0].server, 'GDSP #2');
  assert.equal(list[1].phase, 3);
  assert.equal(list[1].ageSec, 4);
  assert.ok(!JSON.stringify(list).includes('1.2.3.4'), 'aucune adresse IP stockée');
  // Relu après un redémarrage du site.
  assert.equal(createStatusStore({ file }).list(t0 + 10000).length, 2);
  // Effacé après 7 jours sans nouvelle.
  assert.equal(store.list(t0 + 8 * 24 * 3600 * 1000).length, 0);
});

test('Script servi : emplacement, empreinte et adresse d’envoi en fin de fichier, Lua valide', () => {
  const src = fs.readFileSync(path.join(root, 'csp', 'rolling_start.lua'), 'utf8');
  const config = { paceKmh: 75, formationMode: '1x1' };
  const served = presets.injectOverrides(src, config, { slot: 3, label: 'Nuit' })
    + presets.servedTrailer({ slot: 3, label: 'Nuit "spéciale"', config, statusUrl: 'https://gdsp.duckdns.org/api/race-control/status', token: 'jeton-ne-doit-pas-sortir' });
  assert.match(served, /__GDSP_RS_SERVED__ = \{ slot = 3, label = "Nuit  spéciale", configHash = "[a-f0-9]{12}"/);
  assert.match(served, /statusUrl = "https:\/\/gdsp\.duckdns\.org\/api\/race-control\/status", penaltyUrl = "" \}/);
  assert.ok(!served.includes('jeton-ne-doit-pas-sortir'), 'aucun jeton dans le script public');
  assert.equal(presets.configHash({ a: 1, b: 2 }), presets.configHash({ b: 2, a: 1 }));
  assert.notEqual(presets.configHash({ a: 1 }), presets.configHash({ a: 2 }));
  // Une adresse douteuse n'entre pas dans le script.
  assert.match(presets.servedTrailer({ slot: 1, statusUrl: 'javascript:alert(1)' }), /statusUrl = ""/);
  const L = lauxlib.luaL_newstate();
  const rc = lauxlib.luaL_loadbuffer(L, to_luastring(served), null, to_luastring('@served.lua'));
  assert.equal(rc, lua.LUA_OK, rc ? to_jsstring(lua.lua_tostring(L, -1)) : '');
});

test('HTTP : le script envoie son état, la page le relit, aucun jeton dans le script public', async (t) => {
  const presetsFile = tmpFile('presets.json');
  presets.createPresetStore({ file: presetsFile }).save(2, { name: 'GT3', label: 'GT3', config: { paceKmh: 95 } });
  const statusFile = tmpFile('status.json');
  const sock = net.createServer();
  sock.listen(0, '127.0.0.1');
  await once(sock, 'listening');
  const port = sock.address().port;
  await new Promise(r => sock.close(r));
  const child = spawn(process.execPath, ['app.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), LIVE_TIMING_ENABLED: 'false', EVENTS_SOURCE: 'local',
      RC_PRESETS_FILE: presetsFile, RC_STATUS_FILE: statusFile, RC_PENALTIES_FILE: tmpFile('pen.json'), TELEMETRY_TOKEN: 'jeton-test', PUBLIC_SITE_URL: 'https://gdsp.example' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('démarrage trop long')), 15000);
    child.stdout.on('data', d => { if (String(d).includes('démarré')) { clearTimeout(timer); resolve(); } });
    child.on('exit', () => { clearTimeout(timer); reject(new Error('serveur arrêté')); });
  });
  const base = `http://127.0.0.1:${port}`;

  const lua2 = await (await fetch(base + '/csp/rolling_start/p2.lua')).text();
  assert.match(lua2, /^-- GDSP Rolling Start & Race Control/);
  const hash = presets.configHash({ paceKmh: 95 });
  assert.ok(lua2.includes(`__GDSP_RS_SERVED__ = { slot = 2, label = "GT3", configHash = "${hash}"`));
  assert.ok(lua2.includes('statusUrl = "https://gdsp.example/api/race-control/status", '));
  assert.ok(!lua2.includes('jeton-test'), 'le jeton télémétrie ne fuit pas dans le script public');

  const list = await (await fetch(base + '/api/race-control/presets')).json();
  assert.equal(list.presets.find(p => p.slot === 2).configHash, hash);

  const send = (body, token) => fetch(base + '/api/race-control/status', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Telemetry-Token': token } : {}) }, body: JSON.stringify(body)
  });
  assert.equal((await send({ v: 'autre' })).status, 400);
  assert.equal((await send(report({ configHash: hash }))).status, 200);

  const status = await (await fetch(base + '/api/race-control/status')).json();
  assert.equal(status.servers.length, 1);
  assert.equal(status.servers[0].server, 'GDSP #1 Lola');
  assert.equal(status.servers[0].configHash, hash);
  assert.ok(lua2.includes('penaltyUrl = "https://gdsp.example/api/race-control/penalty"'));
  const penPost = await fetch(base + '/api/race-control/penalty', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ v: 'GDSP-RS 1.4.0', driver: 'Pilote A', server: 'GDSP #1', events: [{ seq: 1, action: 'dq', penalty: 'black_flag', reason: 'escalated' }] }) });
  assert.equal(penPost.status, 200);
  const pens = await (await fetch(base + '/api/race-control/penalties')).json();
  assert.equal(pens.items.length, 1);
  assert.equal(pens.items[0].needsCommission, true);

  const page = await (await fetch(base + '/race-control.html')).text();
  assert.match(page, /id="rcStatusList"/);
  assert.match(page, /race-control\/status-client\.js/);
});

test('Page « En place » : écarts et faits affichés à partir de l’état reçu', () => {
  const elements = {};
  const make = tag => ({ tag, children: [], style: {}, textContent: '', className: '',
    appendChild(c) { this.children.push(c); return c; }, replaceChildren() { this.children = []; } });
  elements.rcStatusList = make('div');
  elements.rcStatusNote = make('span');
  const document = { readyState: 'complete', getElementById: id => elements[id] || null,
    createElement: make, createTextNode: text => ({ textContent: text }), addEventListener() {} };
  const ctx = { window: {}, document, fetch: async () => ({ ok: true, json: async () => ({}) }), setInterval: () => 0, clearInterval() {}, console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(root, 'race-control', 'status-client.js'), 'utf8'), ctx);
  const diffs = ctx.window.rcStatusDiffs({ cfg: { paceKmh: 90, cutEnabled: 1 } }, { config: { paceKmh: 95, cutEnabled: 1, absent: 3 } });
  assert.deepEqual(JSON.parse(JSON.stringify(diffs)), [{ key: 'paceKmh', saved: 95, applied: 90 }]);
  const facts = ctx.window.rcStatusFacts({ cuts: false, jump: true, penaltyNative: 'absent',
    cfg: { enabled: 1, formationMode: '2x2', startLength: 'full', formationLaps: 1, greenTrigger: 'auto', paceKmh: 90, jumpEnabled: 1, cutEnabled: 1, cutMaxBeforePenalty: 3, cutPenaltyType: 'drive_through', aiPaceMode: 'off' } });
  const text = JSON.stringify(facts);
  assert.match(text, /lancé 2x2, 1 tour\(s\) de formation, vert automatique, 90 km\/h/);
  assert.match(text, /activés, pas comptés dans cette séance/);
  assert.match(text, /NON appliquées par le jeu/);
});

test('Journal des pénalités : validé, dédoublonné, marqué « à reporter » pour la Commission', () => {
  const { createPenaltyJournal, normalizeBatch } = require('../tools/race-control/penalties');
  assert.ok(normalizeBatch({ v: 'autre', driver: 'X', events: [] }).error);
  assert.ok(normalizeBatch({ v: 'GDSP-RS 1.4.0', driver: '', events: [] }).error);
  const batch = { v: 'GDSP-RS 1.4.0', slot: 2, server: 'GDSP #1', track: 'spa', session: 3, sessionIndex: 2, driver: 'Jean <b>Dupont</b>\n', car: 'lola_t290',
    events: [
      { seq: 1, action: 'issued', penalty: 'drive_through', reason: 'cut', why: 'Limite cuts', lap: 4, cuts: 4 },
      { seq: 2, action: 'time', penalty: 'time_penalty', reason: 'escalated', value: 10, lap: 8, native: 'absent' },
      { seq: 3, action: 'pirater', penalty: 'drive_through' }
    ] };
  const journal = createPenaltyJournal({ file: tmpFile('pen.json') });
  const now = Date.parse('2026-12-21T21:00:00Z');
  assert.deepEqual({ ...journal.record(batch, { now }) }, { ok: true, added: 2 });
  // Réponse perdue, même envoi répété : pas de doublon.
  assert.equal(journal.record(batch, { now: now + 2000 }).added, 0);
  const items = journal.list();
  assert.equal(items.length, 2);
  // Plus récent d'abord.
  assert.equal(items[0].action, 'time');
  assert.equal(items[0].needsCommission, true);
  assert.equal(items[0].native, 'absent');
  assert.equal(items[1].action, 'issued');
  assert.equal(items[1].driver, 'Jean <b>Dupont</b>');
  assert.equal(items[1].needsCommission, false);
});

test('Pace car fantôme : le site trouve le fichier 3D principal du modèle et l’indique au script', () => {
  const { findPaceKn5 } = require('../tools/race-control/pace-kn5');
  const content = path.dirname(tmpFile('content/x'));
  const car = path.join(content, 'cars', 'ks_porsche_911_gt3_r_2016');
  fs.mkdirSync(car, { recursive: true });
  fs.writeFileSync(path.join(car, 'porsche_911_gt3_r_2016.kn5'), 'x'.repeat(10));
  fs.writeFileSync(path.join(car, 'porsche_911_gt3_r_2016_lod_b.kn5'), 'x'.repeat(50));
  const other = path.join(content, 'cars', 'lola_t290');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'petit.kn5'), 'x');
  fs.writeFileSync(path.join(other, 'lola_body.kn5'), 'x'.repeat(40));
  assert.deepEqual(findPaceKn5(['', content], 'ks_porsche_911_gt3_r_2016'),
    { paceModel: 'ks_porsche_911_gt3_r_2016', paceKn5: 'porsche_911_gt3_r_2016.kn5' });
  assert.equal(findPaceKn5([content], 'lola_t290').paceKn5, 'lola_body.kn5');
  assert.equal(findPaceKn5([content], 'absente'), null);
  assert.equal(findPaceKn5([content], '../cars'), null);
  const trailer = presets.servedTrailer({ slot: 1, pace: findPaceKn5([content], 'ks_porsche_911_gt3_r_2016') });
  assert.match(trailer, /paceModel = "ks_porsche_911_gt3_r_2016"/);
  assert.match(trailer, /paceKn5 = "porsche_911_gt3_r_2016\.kn5"/);
  assert.ok(!presets.servedTrailer({ slot: 1, pace: { paceModel: 'a"b', paceKn5: 'x.kn5' } }).includes('paceModel'));
});
