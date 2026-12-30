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
  // Des heures plus tard, la fin du journal n'a plus que des requêtes JSON : toujours « en marche ».
  fs.appendFileSync(adapter.started[0].logFile, 'PAGE: /JSON|76561199134009819\r\nServe JSON took 12 ms\r\n'.repeat(1500));
  assert.equal((await runner.status()).local2.phase, 'running');
  assert.match((await runner.log('local2')).text, /Serve JSON/);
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

test('Éditeur complet : grille, séances, météo, piste, mot de passe d’événement', async () => {
  const base = { ...EVENT, cars: [{ model: 'lola_t290', count: 3 }, { model: 'ks_porsche_911_gt3_r_2016', count: 1 }] };
  // Pilotes inscrits : GUID contrôlé, voiture de l'événement, pas plus que de places.
  assert.match(normalizeEvent({ ...base, drivers: [{ name: 'A', guid: '123' }] }).error, /GUID/);
  assert.match(normalizeEvent({ ...base, drivers: [{ name: 'A', model: 'bmw_m3' }] }).error, /pas dans l’événement/);
  assert.match(normalizeEvent({ ...base, drivers: [1, 2].map(i => ({ name: 'P' + i, model: 'ks_porsche_911_gt3_r_2016' })) }).error, /Plus de pilotes/);
  assert.match(normalizeEvent({ ...base, rules: { lockedEntryList: 1 } }).error, /Grille fermée/);
  assert.match(normalizeEvent({ ...base, sessions: { ...base.sessions, race: { ...base.sessions.race, pitWindowStart: 5, pitWindowEnd: 3 } } }).error, /Fenêtre/);

  const { event } = normalizeEvent({
    ...base,
    drivers: [
      { name: 'Lucien', guid: '76561198000000001', model: 'lola_t290', team: 'GDSP', ballast: 20 },
      { name: 'Invité', guid: '', model: 'ks_porsche_911_gt3_r_2016', restrictor: 10 }
    ],
    sessions: { practice: { enabled: 1, minutes: 15, isOpen: 0 }, qualify: { enabled: 1, minutes: 10, maxWaitPerc: 150 }, race: { enabled: 1, mode: 'laps', laps: 12, isOpen: 0, overTimeSec: 90, pitWindowStart: 3, pitWindowEnd: 8 } },
    weather: { graphics: '3_clear', ambient: 20, roadDelta: 6, hour: 15, windMin: 10, windMax: 5, windDir: 270, windVar: 15, timeMult: 4 },
    grip: { preset: 'fast', start: 1 },
    rules: { startRule: 2, forceMirror: 1, lockedEntryList: 1, passwordMode: 'custom', password: 'pilotes' }
  });
  assert.equal(event.weather.windMax, 10, 'vent maxi remonté au mini');
  assert.deepEqual(event.grip, { preset: 'fast', start: 98, randomness: 2, transfer: 80, lapGain: 700 });
  const cfg = build.buildServerCfg(event, PROFILE);
  for (const line of ['PASSWORD=pilotes', 'ADMIN_PASSWORD=admin-secret', 'LOCKED_ENTRY_LIST=1', 'START_RULE=2', 'FORCE_VIRTUAL_MIRROR=1',
    'RACE_OVER_TIME=90', 'RACE_PIT_WINDOW_START=3', 'RACE_PIT_WINDOW_END=8', 'QUALIFY_MAX_WAIT_PERC=150', 'TIME_OF_DAY_MULT=4',
    'SESSION_START=98', 'LAP_GAIN=700', 'WIND_BASE_SPEED_MIN=10', 'WIND_BASE_DIRECTION=270', 'WIND_VARIATION_DIRECTION=15']) {
    assert.ok(cfg.includes(line + '\r\n'), line);
  }
  assert.match(cfg, /\[PRACTICE\]\r\nNAME=Essais\r\nTIME=15\r\nIS_OPEN=0/);
  assert.match(cfg, /\[RACE\][\s\S]*?IS_OPEN=0/);
  assert.match(build.buildServerCfg({ ...event, rules: { ...event.rules, passwordMode: 'none' } }, PROFILE), /^PASSWORD=\r$/m);
  assert.match(build.buildServerCfg({ ...event, rules: { ...event.rules, passwordMode: 'server' } }, PROFILE), /^PASSWORD=secret\r$/m);
  const entry = build.buildEntryList(event);
  assert.match(entry, /\[CAR_0\]\r\nMODEL=lola_t290\r\nSKIN=\r\nSPECTATOR_MODE=0\r\nDRIVERNAME=Lucien\r\nTEAM=GDSP\r\nGUID=76561198000000001\r\nBALLAST=20/);
  assert.match(entry, /\[CAR_1\]\r\nMODEL=lola_t290\r\nSKIN=\r\nSPECTATOR_MODE=0\r\nDRIVERNAME=\r\n/);
  assert.match(entry, /\[CAR_3\]\r\nMODEL=ks_porsche_911_gt3_r_2016[\s\S]*DRIVERNAME=Invité[\s\S]*RESTRICTOR=10/);

  // Le mot de passe propre n'est jamais renvoyé ; vide à la modification = gardé ; copié par Dupliquer.
  const store = createEventStore({ dir: tmp() });
  assert.match((await store.save({ ...base, rules: { passwordMode: 'custom', password: '' } })).error, /Saisis le mot de passe/);
  const saved = (await store.save({ ...base, rules: { passwordMode: 'custom', password: 'pilotes' } })).event;
  assert.equal(saved.rules.password, ''); assert.equal(saved.rules.hasPassword, true);
  assert.equal((await store.list())[0].rules.password, '');
  await store.save({ ...saved, name: 'Renommé', rules: { ...saved.rules, password: '' } });
  assert.equal((await store.getWithSecrets(saved.id)).rules.password, 'pilotes');
  const copy = (await store.save({ ...saved, id: '', name: 'Copie', rules: { ...saved.rules, password: '' } }, { copyPasswordFrom: saved.id })).event;
  assert.equal((await store.getWithSecrets(copy.id)).rules.password, 'pilotes');
  assert.equal((await store.get(copy.id)).rules.password, '');
});

test('Race Control intégré : réglages dans l’événement, script /csp/rc/<id>.lua', async () => {
  // Anciens événements (étapes 1-2) : l'adresse saisie est gardée.
  assert.equal(normalizeEvent(EVENT).event.raceControl.mode, 'url');
  assert.equal(normalizeEvent({ ...EVENT, raceControl: {} }).event.raceControl.mode, 'none');
  assert.match(normalizeEvent({ ...EVENT, raceControl: { mode: 'url', scriptUrl: '' } }).error, /adresse du script/);
  assert.match(normalizeEvent({ ...EVENT, raceControl: { mode: 'event', settings: { greenTrigger: 'bidon' } } }).error, /Réglages Race Control/);
  const { event } = normalizeEvent({ ...EVENT, id: 'lola-spa', raceControl: { mode: 'event', scriptUrl: 'https://x.example/a.lua', settings: { paceKmh: 110, greenTrigger: 'auto', safetyCarKey: 'SC' } } });
  assert.deepEqual(event.raceControl.settings, { paceKmh: 110, greenTrigger: 'auto', safetyCarKey: 'SC' });
  assert.equal(event.raceControl.scriptUrl, '');
  assert.equal(build.scriptUrlFor(event, { origin: 'https://gdsp.duckdns.org' }), 'https://gdsp.duckdns.org/csp/rc/lola-spa.lua');
  assert.equal(build.scriptUrlFor(event, {}), '');
  assert.equal(build.buildCspConfig(event, { origin: 'https://gdsp.duckdns.org' }), '[SCRIPT_1]\nSCRIPT=https://gdsp.duckdns.org/csp/rc/lola-spa.lua\n\n'
    + '[SCRIPT_2]\nSCRIPT=https://gdsp.duckdns.org/csp/telemetry.lua?guid={SteamID}\nREQUIRED=0\n\n'
    + '[SCRIPT_3]\nSCRIPT=https://gdsp.duckdns.org/csp/cleanliness.lua\nREQUIRED=0\n\n'
    + '[SCRIPT_4]\nSCRIPT=https://gdsp.duckdns.org/csp/coach.lua?guid={SteamID}\nREQUIRED=0\n');
  const csp = decodeWelcome(build.buildWelcome(event, { origin: 'https://gdsp.duckdns.org' }));
  assert.match(JSON.stringify(csp), /csp\/rc\/lola-spa\.lua/);

  // Route publique du script + adresse dans l'aperçu ; l'état donne l'empreinte attendue.
  const dataDir = tmp();
  const served = [];
  const app = express(); app.use(express.json());
  mountRaceControlEngine(app, {
    verifyAdmin: async () => true, dataDir, platform: 'linux', publicOrigin: () => 'https://gdsp.example',
    serveScript: (req, res, opts) => { served.push(opts); res.type('text/plain').send('-- script ' + opts.label); }
  });
  const srv = app.listen(0); const base = 'http://127.0.0.1:' + srv.address().port;
  try {
    const save = await fetch(base + '/api/rc/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...EVENT, name: 'Lola RC', raceControl: { mode: 'event', settings: { paceKmh: 110 } } }) }).then(r => r.json());
    assert.equal(save.event.id, 'lola-rc');
    assert.equal(await fetch(base + '/csp/rc/lola-rc.lua').then(r => r.text()), '-- script Lola RC');
    assert.deepEqual(served[0], { label: 'Lola RC', config: { paceKmh: 110 }, eventId: 'lola-rc', track: 'spa', layout: '', cutLines: '' });
    assert.equal((await fetch(base + '/csp/rc/inconnu.lua')).status, 404);
    assert.equal((await fetch(base + '/csp/rc/..%2Fx.lua')).status, 404);
    const state = await fetch(base + '/api/rc/state').then(r => r.json());
    assert.equal(state.scriptOrigin, 'https://gdsp.example');
    assert.equal(state.events[0].raceControl.configHash, require('../tools/race-control/presets').configHash({ paceKmh: 110 }));
    const pv = await fetch(base + '/api/rc/servers/local2/preview?event=lola-rc').then(r => r.json());
    assert.equal(pv.scriptUrl, 'https://gdsp.example/csp/rc/lola-rc.lua');
  } finally { srv.close(); }
});

test('Réglages du script : la page couvre toutes les clés validées par le serveur', () => {
  const vm = require('node:vm');
  const presets = require('../tools/race-control/presets');
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'race-control', 'rc-settings.js'), 'utf8'), ctx);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'race-control', 'encoder.js'), 'utf8'), ctx);
  const { SECTIONS, SAME, FIXED, fields: all } = ctx.window.GDSPRcSettings;
  const fields = [...all()], switches = SECTIONS.filter(x => x.on).map(x => x.on[0]);
  const keys = fields.map(f => f[0]).concat(switches, FIXED, ...Object.values(SAME));
  assert.equal(new Set(keys).size, keys.length, 'pas de doublon');
  const known = new Set([...presets.INT01, ...Object.keys(presets.ENUMS), ...Object.keys(presets.RANGES), ...Object.keys(presets.STRING_MAX)]);
  for (const k of known) assert.ok(keys.includes(k), k + ' absent de la page');
  for (const [k, , type, opt] of fields) {
    assert.ok(k in ctx.window.GDSPRaceEncoder.CFG_DEFAULTS, k + ' sans défaut');
    if (type === 'enum' && presets.ENUMS[k]) for (const [v] of opt) assert.ok(presets.ENUMS[k].includes(v), k + '=' + v + ' refusé par le serveur');
    if (type === 'num') assert.deepEqual([opt.min, opt.max], presets.RANGES[k], k + ' bornes');
  }
});

test('Réglages du script : champs réunis, réglages retirés et anciens événements', () => {
  const vm = require('node:vm');
  const ctx = { window: {} };
  for (const f of ['rc-settings.js', 'encoder.js']) vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'race-control', f), 'utf8'), ctx);
  const { load, expand } = ctx.window.GDSPRcSettings, D = ctx.window.GDSPRaceEncoder.CFG_DEFAULTS;
  // Rien de réglé : la page n'enregistre aucune différence, et ne signale rien.
  const base = load({}, D);
  assert.deepEqual([...base.notes], []);
  assert.deepEqual({ ...base.cfg }, { ...D });
  // Un champ réglé une fois vaut pour toutes les pénalités.
  const out = expand({ ...base.cfg, cutServeLaps: 2, cutStopGoSec: 15, cutEscPenalty: 'black_flag', everySession: 1 }, D);
  assert.deepEqual([out.jumpServeLaps, out.driveLaps, out.jumpStopGoSec, out.cutEscStopGoSec, out.jumpEscStopGoSec, out.jumpEscPenalty, out.autoFormation], [2, 2, 15, 15, 15, 'black_flag', 1]);
  // Ancien événement : valeurs différentes signalées, réglage sans effet abandonné, détection coupée gardée.
  const old = load({ jumpServeLaps: 5, bunchM: 80, jumpRollingCatch: 0 }, D);
  assert.deepEqual([...old.notes], ['À purger dans les X tours']);
  assert.deepEqual([old.cfg.jumpServeLaps, old.cfg.bunchM, old.cfg.jumpRollingCatch, old.cfg.jumpEnabled], [3, 300, 1, 0]);
});

test('Export AssettoHosting : snippets, message d’accueil, récapitulatif, contenu', () => {
  const { event } = normalizeEvent({ ...EVENT, id: 'lola-spa', drivers: [{ name: 'Lucien', guid: '76561198000000001', model: 'lola_t290' }],
    rules: { passwordMode: 'custom', password: 'secret-pilotes', lockedEntryList: 1 },
    raceControl: { mode: 'event', settings: { aiPaceMode: 'ghost', aiPaceModel: 'lola_t290' }, cleanliness: 0 } });
  const out = build.buildAssettoHostingExport(event, { origin: 'https://gdsp.duckdns.org' });
  assert.deepEqual(out.snippets.map(s => [s.name, s.section]), [
    ['GDSP RC — Lola Spa dimanche', '[SCRIPT_1]\nSCRIPT=https://gdsp.duckdns.org/csp/rc/lola-spa.lua\n'],
    ['GDSP Télémétrie', '[SCRIPT_2]\nSCRIPT=https://gdsp.duckdns.org/csp/telemetry.lua?guid={SteamID}\nREQUIRED=0\n'],
    ['GDSP Coach', '[SCRIPT_3]\nSCRIPT=https://gdsp.duckdns.org/csp/coach.lua?guid={SteamID}\nREQUIRED=0\n']
  ]);
  assert.match(decodeWelcome(out.motd).config, /csp\/rc\/lola-spa\.lua/);
  const text = JSON.stringify(out.summary);
  assert.match(text, /spa/); assert.match(text, /lola_t290 \(skin gdsp_01\) × 3/); assert.match(text, /grille fermée/);
  assert.doesNotMatch(JSON.stringify(out), /secret-pilotes/, 'le mot de passe ne sort jamais');
  assert.deepEqual(out.mods.map(m => [m.id, m.kunos]), [['spa', false], ['lola_t290', false], ['ks_porsche_911_gt3_r_2016', true], ['lola_t290', false]]);
  // Sans adresse publique : pas d'adresse inventée.
  assert.deepEqual(build.buildAssettoHostingExport(event, {}).snippets, []);
  // Script par adresse et scripts du site désactivés.
  const urlEv = normalizeEvent({ ...EVENT, raceControl: { mode: 'url', scriptUrl: 'https://gdsp.example/csp/rolling_start/p2.lua', telemetry: 0, cleanliness: 0, coach: 0 } }).event;
  assert.equal(build.buildCspConfig(urlEv, { origin: 'https://gdsp.example' }), '[SCRIPT_1]\nSCRIPT=https://gdsp.example/csp/rolling_start/p2.lua\n');
});

test('Appli installable : manifeste, icônes et portée de GDSP Race Control', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'race-control', 'app.html'), 'utf8');
  assert.match(html, /<link rel="manifest" href="\/race-control\/rc\.webmanifest" \/>/);
  const m = JSON.parse(fs.readFileSync(path.join(root, 'race-control', 'rc.webmanifest'), 'utf8'));
  assert.equal(m.start_url, '/race-control/app.html');
  assert.ok(m.start_url.startsWith(m.scope));
  assert.equal(m.display, 'standalone');
  for (const icon of m.icons) assert.ok(fs.existsSync(path.join(root, icon.src)), icon.src);
  assert.ok(m.icons.some(i => i.sizes === '512x512' && i.purpose === 'any'));
  assert.ok(m.icons.some(i => i.sizes === '192x192'));
});

test('Appli Windows : adresse https imposée, fichiers empaquetés présents', () => {
  const dir = path.join(__dirname, '..', 'tools', 'race-control-app');
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  for (const f of pkg.build.files) assert.ok(fs.existsSync(path.join(dir, f)), f);
  assert.ok(fs.existsSync(path.join(dir, pkg.build.win.icon)));
  // main.js charge electron : on en extrait seulement normalizeSite, sans Electron.
  const src = fs.readFileSync(path.join(dir, 'main.js'), 'utf8');
  const fn = new Function(src.match(/function normalizeSite\(raw\) \{[\s\S]*?\n\}/)[0] + '; return normalizeSite;')();
  assert.equal(fn('https://gdsp.duckdns.org/race-control/app.html'), 'https://gdsp.duckdns.org');
  assert.equal(fn('http://localhost:3000'), 'http://localhost:3000');
  assert.equal(fn('http://192.168.1.20:3000'), null, 'http en réseau local : cookie admin refusé');
  assert.equal(fn('javascript:alert(1)'), null);
  assert.equal(fn(''), null);
});

test('Circuit à variantes lancé sans variante : message clair', async () => {
  const server = tmp(), content = tmp();
  for (const l of ['fosters', 'international']) {
    fs.mkdirSync(path.join(content, 'tracks', 'rt_oulton_park', l, 'data'), { recursive: true });
    fs.writeFileSync(path.join(content, 'tracks', 'rt_oulton_park', l, 'data', 'surfaces.ini'), '[SURFACE_0]');
  }
  const base = { ...EVENT, track: 'rt_oulton_park', cars: [{ model: 'lola_t290', count: 1 }] };
  fs.mkdirSync(path.join(server, 'content', 'cars', 'lola_t290'), { recursive: true });
  let r = await prepareServerContent({ sourceRoots: [content], serverRoot: server, event: normalizeEvent({ ...base, layout: '' }).event });
  assert.match(r.missing[0], /rt_oulton_park sans variante : choisis-en une.*fosters, international/);
  r = await prepareServerContent({ sourceRoots: [content], serverRoot: server, event: normalizeEvent({ ...base, layout: 'international' }).event });
  assert.deepEqual(r.missing, []);
  assert.ok(fs.existsSync(path.join(server, 'content', 'tracks', 'rt_oulton_park', 'international', 'data', 'surfaces.ini')));
});
