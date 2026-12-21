'use strict';
// GDSP Race Control : événements, fichiers acServer, contenu serveur,
// lancement/arrêt/état/journal avec un adaptateur Windows simulé, routes HTTP.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { normalizeEvent, createEventStore, sunAngle } = require('../tools/race-control-engine/events');
const { profileFromPreset, publicProfile, createProfileStore } = require('../tools/race-control-engine/profiles');
const build = require('../tools/race-control-engine/build');
const { prepareServerContent } = require('../tools/race-control-engine/content');
const { createRunner } = require('../tools/race-control-engine/runner');
const { mountRaceControlEngine } = require('../tools/race-control-engine/routes');
const { decodeWelcome } = require('../tools/server-manager/csp-welcome');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-rce-'));
const EVENT = {
  name: 'Lola Spa dimanche', track: 'spa', layout: '', cars: [{ model: 'lola_t290', skin: 'gdsp_01', count: 3 }, { model: 'ks_porsche_911_gt3_r_2016', count: 1 }],
  sessions: { practice: { enabled: 1, minutes: 15 }, qualify: { enabled: 0 }, race: { enabled: 1, mode: 'laps', laps: 12, waitSec: 90 } },
  weather: { graphics: '5_light_clouds', ambient: 19, roadDelta: 6, hour: 15 },
  raceControl: { scriptUrl: 'https://gdsp.example/csp/rolling_start/p2.lua', cspMinBuild: 2651 },
  welcome: 'Bienvenue sur GDSP'
};
const PROFILE = { name: 'GDSP CM2', udpPort: 9601, tcpPort: 9601, httpPort: 8082, registerToLobby: 1, pluginAddress: '127.0.0.1:12000', pluginLocalPort: 12001, password: 'secret', adminPassword: 'admin-secret' };

test('Événement : validé, borné, refusé si dangereux', () => {
  const { event } = normalizeEvent(EVENT);
  assert.equal(event.slots, 4);
  assert.equal(event.sessions.qualify.enabled, 0);
  assert.equal(event.cars[1].skin, '');
  assert.equal(sunAngle(15), 32);
  assert.match(normalizeEvent({ ...EVENT, track: '../windows' }).error, /circuit/);
  assert.match(normalizeEvent({ ...EVENT, cars: [{ model: 'a', count: 40 }, { model: 'b', count: 40 }] }).error, /Trop de places/);
  assert.match(normalizeEvent({ ...EVENT, raceControl: { scriptUrl: 'javascript:alert(1)' } }).error, /script/);
  assert.match(normalizeEvent({ ...EVENT, name: '' }).error, /nom/);
  assert.equal(normalizeEvent({ ...EVENT, name: 'A\n[SERVER]\nPASSWORD=x' }).event.name, 'A SERVER PASSWORD=x');
});

test('Fichiers acServer écrits depuis l’événement et le serveur', () => {
  const { event } = normalizeEvent(EVENT);
  const cfg = build.buildServerCfg(event, PROFILE, { welcomePath: 'C:\\AC\\server\\gdsp-race-control\\cm2\\welcome.txt' });
  for (const line of ['NAME=GDSP CM2', 'CARS=lola_t290;ks_porsche_911_gt3_r_2016', 'TRACK=csp/2651/../spa', 'CONFIG_TRACK=', 'UDP_PORT=9601', 'HTTP_PORT=8082',
    'MAX_CLIENTS=4', 'SUN_ANGLE=32', 'UDP_PLUGIN_ADDRESS=127.0.0.1:12000', 'UDP_PLUGIN_LOCAL_PORT=12001', '[PRACTICE]', 'TIME=15', '[RACE]', 'LAPS=12', 'WAIT_TIME=90',
    'GRAPHICS=5_light_clouds', 'BASE_TEMPERATURE_AMBIENT=19', 'BASE_TEMPERATURE_ROAD=6', 'WELCOME_MESSAGE=C:\\AC\\server\\gdsp-race-control\\cm2\\welcome.txt']) {
    assert.ok(cfg.includes(line + '\r\n'), line);
  }
  assert.ok(!cfg.includes('[QUALIFY]'));
  assert.ok(!build.maskSecrets(cfg).includes('secret'));
  const entry = build.buildEntryList(event);
  assert.equal((entry.match(/^\[CAR_\d+\]/gm) || []).length, 4);
  assert.ok(entry.includes('[CAR_3]\r\nMODEL=ks_porsche_911_gt3_r_2016\r\nSKIN=\r\n'));
  const welcome = decodeWelcome(build.buildWelcome(event));
  assert.equal(welcome.message, 'Bienvenue sur GDSP');
  assert.equal(welcome.config, '[SCRIPT_1]\nSCRIPT=https://gdsp.example/csp/rolling_start/p2.lua\n');
});

test('Réglages du serveur repris du preset Content Manager, mots de passe jamais renvoyés', async () => {
  const text = '[SERVER]\r\nNAME=GDSP #2 ℹ x:abc123\r\nUDP_PORT=9602\r\nTCP_PORT=9602\r\nHTTP_PORT=8083\r\nPASSWORD=pw\r\nADMIN_PASSWORD=adm\r\nUDP_PLUGIN_ADDRESS=127.0.0.1:12000\r\nUDP_PLUGIN_LOCAL_PORT=12001\r\nREGISTER_TO_LOBBY=1\r\n[__CM_SERVER]\r\nNAME=GDSP #2\r\n';
  const p = profileFromPreset('local2', text);
  assert.equal(p.name, 'GDSP #2');
  assert.equal(p.udpPort, 9602);
  assert.equal(p.password, 'pw');
  const pub = publicProfile('local2', p);
  assert.equal(pub.hasPassword, true);
  assert.ok(!JSON.stringify(pub).includes('pw"') && !JSON.stringify(pub).includes('adm"'));
  const store = createProfileStore({ file: path.join(tmp(), 'servers.json') });
  await store.set('local1', { udpPort: 9600, tcpPort: 9600, httpPort: 8081 });
  await assert.rejects(store.set('local2', { udpPort: 9600, tcpPort: 9601, httpPort: 8082 }), /Ports déjà utilisés/);
  const saved = await store.set('local2', p);
  assert.equal((await store.set('local2', { ...saved, password: undefined })).password, 'pw');
});

test('Contenu serveur : data.acd et data/*.ini copiés une fois, manque signalé', async () => {
  const content = tmp(), server = tmp();
  fs.mkdirSync(path.join(content, 'tracks', 'spa', 'data'), { recursive: true });
  fs.writeFileSync(path.join(content, 'tracks', 'spa', 'data', 'surfaces.ini'), '[SURFACE_0]');
  fs.writeFileSync(path.join(content, 'tracks', 'spa', 'data', 'readme.txt'), 'non');
  fs.mkdirSync(path.join(content, 'cars', 'lola_t290'), { recursive: true });
  fs.writeFileSync(path.join(content, 'cars', 'lola_t290', 'data.acd'), 'acd');
  const { event } = normalizeEvent({ ...EVENT, cars: [{ model: 'lola_t290', count: 2 }] });
  const r1 = await prepareServerContent({ sourceRoots: [content], serverRoot: server, event });
  assert.deepEqual([r1.copied, r1.missing], [2, []]);
  assert.ok(fs.existsSync(path.join(server, 'content', 'cars', 'lola_t290', 'data.acd')));
  assert.ok(!fs.existsSync(path.join(server, 'content', 'tracks', 'spa', 'data', 'readme.txt')));
  const r2 = await prepareServerContent({ sourceRoots: [content], serverRoot: server, event });
  assert.deepEqual([r2.copied, r2.skipped], [0, 2]);
  const { event: other } = normalizeEvent({ ...EVENT, track: 'monza', cars: [{ model: 'inconnue', count: 1 }] });
  const r3 = await prepareServerContent({ sourceRoots: [content], serverRoot: server, event: other });
  assert.deepEqual(r3.missing, ['circuit monza', 'voiture inconnue']);
});

function fakeAdapter(root) {
  const winRoot = path.win32.normalize(root);
  const a = { rows: [], started: [], stopped: [] };
  a.list = async () => a.rows;
  a.start = async ({ args, logFile }) => {
    a.started.push({ args, logFile });
    const cfg = path.win32.join(winRoot, 'gdsp-race-control', 'cm2', 'server_cfg.ini'), entry = path.win32.join(winRoot, 'gdsp-race-control', 'cm2', 'entry_list.ini');
    a.rows = [{ pid: 4242, executablePath: path.win32.join(winRoot, 'acServer.exe'), commandLine: `"${path.win32.join(winRoot, 'acServer.exe')}" -c "${cfg}" -e "${entry}"`, creationTime: '2026-12-22T00:00:00.000Z' }];
    return { pid: 4242 };
  };
  a.stopVerified = async id => { a.stopped.push(id); a.rows = []; return 'STOPPED_GRACEFULLY'; };
  return a;
}

test('Lancement, état, journal, arrêt et plantage de CM2', async () => {
  const server = tmp(), content = tmp();
  fs.mkdirSync(path.join(content, 'tracks', 'spa', 'data'), { recursive: true });
  fs.writeFileSync(path.join(content, 'tracks', 'spa', 'data', 'surfaces.ini'), '[SURFACE_0]');
  const adapter = fakeAdapter(server);
  const runner = createRunner({ serverRoot: server, adapter, platform: 'win32', now: () => Date.parse('2026-12-22T00:00:00Z') });
  const { event } = normalizeEvent({ ...EVENT, id: 'lola-spa', cars: [{ model: 'lola_t290', count: 2 }] });
  fs.mkdirSync(path.join(server, 'content', 'cars', 'lola_t290'), { recursive: true });
  assert.equal((await runner.status()).local2.phase, 'stopped');
  const out = await runner.start('local2', event, PROFILE, { sourceRoots: [content] });
  assert.equal(out.started, true);
  const dir = path.join(server, 'gdsp-race-control', 'cm2');
  assert.match(fs.readFileSync(path.join(dir, 'server_cfg.ini'), 'utf8'), /TRACK=csp\/2651\/\.\.\/spa/);
  assert.equal(adapter.started[0].args[0], '-c');
  assert.ok(adapter.started[0].logFile.startsWith(path.join(dir, 'logs')));
  let st = await runner.status();
  assert.equal(st.local2.phase, 'starting');
  assert.equal(st.local2.eventName, 'Lola Spa dimanche');
  await assert.rejects(runner.start('local2', event, PROFILE, { sourceRoots: [content] }), /tourne déjà/);
  fs.appendFileSync(adapter.started[0].logFile, 'TCP server listening on port 9601\r\nLobby registration successful\r\n');
  st = await runner.status();
  assert.equal(st.local2.phase, 'running');
  assert.match((await runner.log('local2')).text, /Lobby registration successful/);
  const stopped = await runner.stop('local2');
  assert.equal(stopped.mode, 'STOPPED_GRACEFULLY');
  assert.equal(adapter.stopped[0].pid, 4242);
  assert.equal(adapter.stopped[0].commandHash, crypto.createHash('sha256').update(`"${path.win32.join(path.win32.normalize(server), 'acServer.exe')}" -c "${path.win32.join(path.win32.normalize(server), 'gdsp-race-control', 'cm2', 'server_cfg.ini')}" -e "${path.win32.join(path.win32.normalize(server), 'gdsp-race-control', 'cm2', 'entry_list.ini')}"`).digest('hex'));
  assert.equal((await runner.status()).local2.phase, 'stopped');
  // Relancé puis disparu sans arrêt demandé : « arrêté tout seul ».
  await runner.start('local2', event, PROFILE, { sourceRoots: [content] });
  fs.appendFileSync(adapter.started[1].logFile, 'ERROR: track not found\r\n');
  adapter.rows = [];
  st = await runner.status();
  assert.equal(st.local2.phase, 'crashed');
  assert.match(st.local2.lastLines.join('\n'), /ERROR: track not found/);
  // Un acServer inconnu bloque toute action.
  adapter.rows = [{ pid: 9, executablePath: path.win32.join(path.win32.normalize(server), 'acServer.exe'), commandLine: 'acServer.exe', creationTime: 'x' }];
  await assert.rejects(runner.start('local2', event, PROFILE, { sourceRoots: [content] }), /acServer inconnu/);
});

test('HTTP : admin requis, événements, aperçu sans mot de passe, lancement refusé hors PC serveur', async () => {
  const dataDir = tmp();
  let admin = false;
  const app = express();
  app.use(express.json());
  mountRaceControlEngine(app, { verifyAdmin: async () => admin, dataDir, serverRoot: () => '', platform: 'linux', presetConfig: async () => '[SERVER]\nNAME=Mon CM2\nUDP_PORT=9701\nTCP_PORT=9701\nHTTP_PORT=8091\nPASSWORD=chut\n' });
  const srv = app.listen(0);
  const base = 'http://127.0.0.1:' + srv.address().port;
  const call = (p, method = 'GET', body) => fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  try {
    assert.equal((await call('/api/rc/state')).status, 401);
    admin = true;
    const bad = await call('/api/rc/events', 'POST', { ...EVENT, track: '' });
    assert.equal(bad.status, 400);
    const created = await (await call('/api/rc/events', 'POST', EVENT)).json();
    assert.equal(created.event.id, 'lola-spa-dimanche');
    const copy = await (await call('/api/rc/events', 'POST', EVENT)).json();
    assert.equal(copy.event.id, 'lola-spa-dimanche-2');
    const imported = await (await call('/api/rc/servers/local2/import', 'POST', {})).json();
    assert.equal(imported.server.name, 'Mon CM2');
    assert.equal(imported.server.hasPassword, true);
    const state = await (await call('/api/rc/state')).json();
    assert.equal(state.events.length, 2);
    assert.equal(state.capabilities.canControl, false);
    assert.equal(state.servers[1].udpPort, 9701);
    assert.ok(!JSON.stringify(state).includes('chut'));
    const preview = await (await call('/api/rc/servers/local2/preview?event=lola-spa-dimanche')).json();
    assert.match(preview.serverCfg, /UDP_PORT=9701/);
    assert.ok(!preview.serverCfg.includes('chut'));
    const start = await call('/api/rc/servers/local2/start', 'POST', { confirmation: 'local2', eventId: 'lola-spa-dimanche' });
    assert.equal(start.status, 503);
    assert.equal((await call('/api/rc/servers/local9/log')).status, 404);
    assert.equal((await call('/api/rc/events/lola-spa-dimanche-2', 'DELETE')).status, 200);
  } finally { srv.close(); }
});

test('la page GDSP Race Control ne référence aucun fichier bloqué par le site', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const src = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const forbidden = new RegExp(src.match(/const FORBIDDEN = \/(.+)\/i;/)[1], 'i');
  const html = fs.readFileSync(path.join(root, 'race-control', 'app.html'), 'utf8');
  const refs = [...html.matchAll(/(?:src|href)="(\/[^"?#]+)/g)].map(m => m[1]).filter(p => /\.(?:js|css)$/.test(p));
  assert.ok(refs.includes('/race-control/rc-console.js'));
  for (const ref of refs) {
    assert.equal(forbidden.test(ref), false, ref + ' serait refusé (404) par le site');
    assert.ok(fs.existsSync(path.join(root, ref)), ref + ' absent');
  }
});
