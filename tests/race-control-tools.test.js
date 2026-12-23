'use strict';
// Mods partagés aux pilotes, course 2 et journal des opérations de GDSP Race Control.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { mountRaceControlEngine } = require('../tools/race-control-engine/routes');
const { normalizeEvent, createEventStore } = require('../tools/race-control-engine/events');
const build = require('../tools/race-control-engine/build');
const { planRace2, nextName } = require('../tools/race-control-engine/race2');
const { parseRaceResult } = require('../tools/server-manager/race-results');
const { Race2Length } = require('../tools/live-timing/race2-length');
const { actionFor, detailFor } = require('../tools/server-manager/audit');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-rct-'));
const write = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, d); };
const G = n => '7656119000000000' + n;
const EVENT = {
  name: 'Lola Watkins', track: 'watkins_mod', layout: 'boot', cars: [{ model: 'lola_mod', skin: 'a', count: 2 }, { model: 'ks_porsche', count: 1 }],
  drivers: [{ name: 'Ana', guid: G(1), model: 'lola_mod', ballast: 10 }],
  sessions: { practice: { enabled: 1 }, qualify: { enabled: 1 }, race: { enabled: 1, mode: 'time', minutes: 15 } }, rules: { passwordMode: 'custom', password: 'chut' }
};
const RESULT = { Type: 'RACE', TrackName: 'watkins_mod', TrackConfig: 'boot', Result: [
  { CarId: 2, DriverGuid: G(3), DriverName: 'Cleo', CarModel: 'ks_porsche', TotalTime: 900, BestLap: 90 },
  { CarId: 0, DriverGuid: G(1), DriverName: 'Ana', CarModel: 'lola_mod', TotalTime: 910, BestLap: 88 },
  { CarId: 1, DriverGuid: G(2), DriverName: 'Bob', CarModel: 'lola_mod', TotalTime: 920, BestLap: 89 }] };
const models = entry => [...entry.matchAll(/^GUID=(.*?)\r?$/gm)].map(m => m[1]);

async function site(t, opts = {}) {
  const base = tmp(), content = path.join(base, 'content'), serverRoot = path.join(base, 'server'), dataDir = path.join(base, 'data');
  write(path.join(content, 'tracks/watkins_mod/ui/ui_track.json'), '{"version":"1.2"}');
  write(path.join(content, 'tracks/watkins_mod/piste.kn5'), 'piste');
  write(path.join(content, 'cars/lola_mod/data.acd'), 'acd');
  write(path.join(content, 'cars/ks_porsche/data.acd'), 'acd');
  fs.mkdirSync(serverRoot);
  const app = express(); app.use(express.json());
  let admin = true;
  mountRaceControlEngine(app, { verifyAdmin: async () => admin, dataDir, serverRoot: () => serverRoot, sourceRoots: () => [content], platform: 'linux',
    publicOrigin: () => 'https://gdsp.example', freeBytes: async () => 1e13, ...opts });
  const srv = await new Promise(ok => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  t.after(() => srv.close());
  const url = 'http://127.0.0.1:' + srv.address().port;
  const api = async (p, method = 'GET', body) => { const r = await fetch(url + p, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return { code: r.status, ...await r.json() }; };
  return { url, api, content, serverRoot, dataDir, logout: () => { admin = false; } };
}

test('mods : rien de public avant le partage, contenu Kunos exclu, tout ferme ensuite', async t => {
  const s = await site(t), get = p => fetch(s.url + p);
  const { event } = await s.api('/api/rc/events', 'POST', { ...EVENT, name: 'Lola <b>' });
  const mods = '/api/rc/events/' + event.id + '/mods', page = '/mods/' + event.id, zip = '/api/public/rc-mods/track-watkins_mod.zip';
  assert.deepEqual((await s.api(mods)).items.map(i => [i.id, i.state]), [['watkins_mod', 'todo'], ['lola_mod', 'todo'], ['ks_porsche', 'kunos']]);
  assert.equal((await get(page)).status, 404); assert.equal((await get(zip)).status, 404);

  const shared = await s.api(mods, 'POST', {});
  assert.equal(shared.url, 'https://gdsp.example' + page);
  assert.deepEqual(shared.items.map(i => i.state), ['ready', 'ready', 'kunos']);
  const html = await (await get(page)).text();
  assert.ok(html.includes('Lola &lt;b&gt;') && !html.includes('Lola <b>') && !html.includes('chut'));
  const all = /href="(acmanager:[^"]+)">Tout installer/.exec(html)[1].replace(/&amp;/g, '&');
  assert.deepEqual(new URL(all).searchParams.getAll('url'), ['track-watkins_mod', 'car-lola_mod'].map(k => 'https://gdsp.example/api/public/rc-mods/' + k + '.zip'));
  const file = await get(zip);
  assert.match(file.headers.get('content-disposition'), /filename="watkins_mod\.zip"/);
  assert.equal(Buffer.from(await file.arrayBuffer()).readUInt32LE(0), 0x04034b50);
  for (const bad of ['car-ks_porsche.zip', '..%2F..%2Fshare.json', 'share.json', 'car-..%5Cx.zip']) assert.equal((await get('/api/public/rc-mods/' + bad)).status, 404, bad);

  write(path.join(s.content, 'cars/lola_mod/data.acd'), 'nouvelle version');
  assert.equal((await s.api(mods)).items[1].state, 'outdated');

  // Un autre événement partagé garde l'archive dont il a besoin.
  const two = (await s.api('/api/rc/events', 'POST', { ...EVENT, name: 'Autre', cars: [{ model: 'lola_mod', count: 1 }], drivers: [], track: 'spa' })).event;
  await s.api('/api/rc/events/' + two.id + '/mods', 'POST', {});
  await s.api('/api/rc/events/' + event.id, 'DELETE');
  assert.equal((await get(page)).status, 404); assert.equal((await get(zip)).status, 404);
  assert.equal((await get('/api/public/rc-mods/car-lola_mod.zip')).status, 200);
  assert.deepEqual(fs.readdirSync(path.join(s.dataDir, 'mods')).sort(), ['car-lola_mod.zip', 'share.json']);
  s.logout();
  assert.equal((await s.api('/api/rc/events/' + two.id + '/mods', 'POST', {})).code, 401);
});

test('course 2 : grille inversée entre voitures différentes, places réservées, seule séance', () => {
  const { event } = normalizeEvent(EVENT), entryText = build.buildEntryList(event), result = parseRaceResult(JSON.stringify(RESULT));
  const plan = planRace2({ event, entryText, result, mode: 'laps', value: 12, reverse: -1, waitSec: 200 });
  const next = normalizeEvent(plan.raw).event;
  assert.equal(next.name, 'Lola Watkins – Course 2');
  assert.deepEqual(models(build.buildEntryList(next)), [G(2), G(1), G(3)]);
  assert.match(build.buildEntryList(next), /DRIVERNAME=Ana\r\nTEAM=\r\nGUID=\d+\r\nBALLAST=10/);
  const cfg = build.buildServerCfg(next, { name: 'x' });
  assert.ok(!/\[(PRACTICE|QUALIFY)\]/.test(cfg) && /\[RACE\][^[]*LAPS=12\r\nTIME=0\r\nWAIT_TIME=200/.test(cfg));
  assert.deepEqual(models(build.buildEntryList(normalizeEvent(planRace2({ event, entryText, result, mode: 'time', value: 25, sort: 'bestlap' }).raw).event)), [G(1), G(2), G(3)]);
  assert.throws(() => planRace2({ event: { ...event, track: 'spa' }, entryText, result, mode: 'time', value: 25 }), /autre circuit/);
  assert.throws(() => planRace2({ event, entryText, result, mode: 'time', value: 0 }), /invalide/);
  assert.equal(nextName('Lola – Course 2'), 'Lola – Course 3');
  assert.ok(nextName('x'.repeat(60)).length <= 60);
  // Voitures modifiées : l'ordre exact ne vaut plus rien.
  assert.equal(normalizeEvent({ ...plan.raw, cars: [{ model: 'lola_mod', count: 2 }] , drivers: [] }).event.grid, undefined);
});

test('course 2 par les routes : dernier lancement, aperçu obligatoire, mot de passe gardé', async t => {
  const s = await site(t), route = '/api/rc/servers/local2/race2';
  assert.match((await s.api(route)).error, /Aucun événement lancé/);
  const { event } = await s.api('/api/rc/events', 'POST', EVENT);
  const dir = path.join(s.serverRoot, 'gdsp-race-control/cm2');
  write(path.join(dir, 'state.json'), JSON.stringify({ eventId: event.id, eventName: event.name, startedAt: new Date().toISOString() }));
  write(path.join(dir, 'entry_list.ini'), build.buildEntryList(normalizeEvent(EVENT).event));
  write(path.join(s.serverRoot, 'results/r1.json'), JSON.stringify(RESULT));
  write(path.join(s.serverRoot, 'results/r0.json'), JSON.stringify({ ...RESULT, TrackName: 'spa' }));
  assert.deepEqual((await s.api(route)).results.map(r => r.file), ['r1.json']);
  const body = { file: 'r1.json', mode: 'time', value: 25, reverse: 2, sort: 'finish', waitSec: 180 };
  const p = await s.api(route + '/preview', 'POST', body);
  assert.deepEqual(p.rows.map(r => r.name), ['Ana', 'Cleo', 'Bob']);
  assert.match((await s.api(route, 'POST', body)).error, /relance l’aperçu/);
  const made = await s.api(route, 'POST', { ...body, revision: p.revision });
  assert.equal(made.code, 200);
  assert.equal(made.event.rules.hasPassword, true); assert.equal(made.event.rules.password, '');
  // L'éditeur ne renvoie pas l'ordre des places : il est gardé.
  const { grid, ...form } = made.event;
  assert.equal(grid.length, 3);
  const again = await s.api('/api/rc/events', 'POST', { ...form, welcome: 'Salut' });
  assert.deepEqual(again.event.grid, grid);
  assert.match((await s.api(route + '/preview', 'POST', { ...body, file: '../x.json' })).error, /invalide/);
});

test('deuxième course sans redémarrage : grille inversée écrite, format remis à zéro au lancement', async () => {
  const race = { ...EVENT.sessions.race, reversedGrid: 6, race2Mode: 'time', race2Value: 25 };
  const { event } = normalizeEvent({ ...EVENT, sessions: { ...EVENT.sessions, race } });
  assert.match(build.buildServerCfg(event, { name: 'x' }), /REVERSED_GRID_RACE_POSITIONS=6\r\n/);
  assert.match(build.buildServerCfg(normalizeEvent(EVENT).event, { name: 'x' }), /REVERSED_GRID_RACE_POSITIONS=0\r\n/);
  const sent = [], c = new Race2Length({ on() {}, off() {}, send: b => { sent.push(b); return true; } });
  c.race = { index: 0 }; c.applied = true; c.ended = 1;
  c.reset(); c.configure(null);
  assert.deepEqual([sent.length, c.ended, c.applied], [0, 0, false]);
  const store = createEventStore({ dir: tmp() });
  assert.equal((await store.save({ ...EVENT, sessions: { race } })).event.sessions.race.race2Value, 25);
});

test('journal : actions Race Control nommées, sans mot de passe', () => {
  assert.equal(actionFor('POST', '/servers/local1/start'), 'start');
  assert.equal(actionFor('POST', '/servers/local1/race2'), 'race2');
  assert.equal(actionFor('POST', '/servers/local1/race2/preview'), null);
  assert.equal(actionFor('DELETE', '/events/lola'), 'event-delete');
  assert.equal(actionFor('DELETE', '/events/lola/mods'), 'mods-unshare');
  assert.equal(actionFor('PUT', '/servers/local2/profile'), 'server-settings');
  assert.equal(actionFor('POST', '/presets/local1/start'), 'start');
  const d = detailFor({ name: 'CM2', password: 'chut', adminPassword: 'chut2' }, 'server-settings', { ok: true }, '/servers/local2/profile');
  assert.deepEqual(d, { name: 'CM2' });
  assert.deepEqual(detailFor(undefined, 'event-delete', null, '/events/lola'), { eventId: 'lola' });
});
