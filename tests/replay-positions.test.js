'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseAcreplay, readHalf } = require('../tools/lib/acreplay');
const replayPositions = require('../tools/lib/replay-positions');

// ---------------------------------------------------------------- fabricants

function acString(value) {
  const bytes = Buffer.from(String(value), 'utf8');
  const head = Buffer.alloc(4);
  head.writeInt32LE(bytes.length, 0);
  return Buffer.concat([head, bytes]);
}

function writeHalf(buf, offset, value) {
  // Encodage demi-précision (IEEE 754 binary16) pour les tests.
  const sign = value < 0 ? 0x8000 : 0;
  const abs = Math.abs(value);
  const exponent = Math.floor(Math.log2(abs));
  const fraction = Math.round((abs / Math.pow(2, exponent) - 1) * 1024);
  buf.writeUInt16LE(sign | ((exponent + 15) << 10) | fraction, offset);
}

function carFrame({ x = 0, y = 0, z = 0, heading = 0, lap = 0, connected = 1 } = {}) {
  const b = Buffer.alloc(276);
  b.writeFloatLE(x, 0); b.writeFloatLE(y, 4); b.writeFloatLE(z, 8);
  writeHalf(b, 12, heading);
  b.writeUInt8(lap, 246);
  b.writeUInt8(connected, 275);
  return b;
}

/** Reconstruit un `.acreplay` selon la disposition observée par ACLibrary. */
function buildReplay({ intervalMs = 33, track = 'spa', config = 'gp', objects = 0, wings = 0, cars } = {}) {
  const frames = cars[0].frames.length + 1;
  const parts = [];
  const head = Buffer.alloc(12);
  head.writeUInt32LE(16, 0); head.writeDoubleLE(intervalMs, 4);
  parts.push(head, acString('Clear'), acString(track), acString(config));
  const dims = Buffer.alloc(16);
  dims.writeUInt32LE(cars.length, 0); dims.writeUInt32LE(0, 4); dims.writeUInt32LE(frames, 8); dims.writeUInt32LE(objects, 12);
  parts.push(dims);
  parts.push(Buffer.alloc(frames * (4 + objects * 12)));
  for (const car of cars) {
    parts.push(acString(car.carId || 'lola_t290'), acString(car.name), acString(car.nation || 'FRA'), acString(car.team || ''), acString(car.livery || '0'));
    const counts = Buffer.alloc(8);
    counts.writeUInt32LE(car.frames.length + 1, 0); counts.writeUInt32LE(wings, 4);
    parts.push(counts, Buffer.alloc(20));
    for (const frame of car.frames) parts.push(frame, Buffer.alloc(wings * 4));
    parts.push(Buffer.alloc(256), Buffer.alloc(wings * 4));
    const laps = Buffer.alloc(4 + (car.laps || []).length * 8);
    laps.writeUInt32LE((car.laps || []).length, 0);
    (car.laps || []).forEach((ms, i) => { laps.writeUInt32LE(ms, 4 + i * 8); });
    parts.push(laps);
  }
  return Buffer.concat(parts);
}

function fastLane(points) {
  const b = Buffer.alloc(16 + points.length * 20);
  b.writeInt32LE(7, 0); b.writeInt32LE(points.length, 4);
  points.forEach(([x, z], i) => { const o = 16 + i * 20; b.writeFloatLE(x, o); b.writeFloatLE(10, o + 4); b.writeFloatLE(z, o + 8); b.writeFloatLE(i, o + 12); b.writeUInt32LE(i, o + 16); });
  return b;
}

// ---------------------------------------------------------------- lecture

test('Demi-précision : valeurs positives, négatives et nulles', () => {
  for (const v of [0, 0.5, 1, 1.5, 3.140625, -2.75]) {
    const b = Buffer.alloc(2);
    writeHalf(b, 0, v);
    assert.ok(Math.abs(readHalf(b, 0) - v) < 1e-3, `${v} mal relu : ${readHalf(b, 0)}`);
  }
});

test('parseAcreplay : en-tête, voitures, positions, caps, tours et dernière frame recopiée', () => {
  const frames = [carFrame({ x: 100.5, z: -200.25, heading: 1.5, lap: 0 }), carFrame({ x: 110, z: -190, heading: 1.25, lap: 1 }), carFrame({ x: 120, z: -180, heading: 1, lap: 1, connected: 0 })];
  const buf = buildReplay({ cars: [{ name: 'Alice', team: 'GDSP', frames, laps: [90000, 91000] }, { name: 'Bob', frames: frames.map(f => carFrame({ x: 50, z: 50 })), laps: [] }] });
  const parsed = parseAcreplay(buf);
  assert.equal(parsed.version, 16);
  assert.equal(parsed.intervalMs, 33);
  assert.equal(parsed.track, 'spa');
  assert.equal(parsed.trackConfig, 'gp');
  assert.equal(parsed.frames, 4);
  assert.equal(parsed.cars.length, 2);
  const alice = parsed.cars[0];
  assert.equal(alice.name, 'Alice');
  assert.equal(alice.team, 'GDSP');
  assert.equal(alice.frames, 4);
  assert.equal(alice.x[0], 100.5);
  assert.equal(alice.z[0], -200.25);
  assert.ok(Math.abs(alice.heading[0] - 1.5) < 1e-3);
  assert.equal(alice.lap[2], 1);
  assert.equal(alice.connected[2], 0);
  // Le dernier enregistrement (256 octets) n'est pas une frame : il recopie la précédente.
  assert.equal(alice.x[3], alice.x[2]);
  assert.equal(alice.z[3], alice.z[2]);
  assert.deepEqual(alice.laps, [90000, 91000]);
  assert.equal(parsed.cars[1].x[1], 50);
  // Tout le fichier a été consommé jusqu'aux tours de la dernière voiture.
  assert.equal(parsed.cars[1].laps.length, 0);
});

test('parseAcreplay : refuse un fichier tronqué ou invalide', () => {
  const buf = buildReplay({ cars: [{ name: 'Alice', frames: [carFrame()] }] });
  assert.throws(() => parseAcreplay(buf.subarray(0, buf.length - 40)), /tronqué|invalide/);
  const bad = Buffer.from(buf);
  bad.writeDoubleLE(0, 4);
  assert.throws(() => parseAcreplay(bad), /intervalle/);
  assert.throws(() => parseAcreplay(Buffer.alloc(10)), /trop court/);
});

test('sampleReplay : un échantillon toutes les ~500 ms, null hors piste, chronologie et tours', () => {
  const frames = Array.from({ length: 40 }, (_, i) => carFrame({ x: i, z: -i, heading: i / 10, lap: Math.floor(i / 20), connected: i < 3 ? 0 : 1 }));
  // Les trois premières frames déconnectées ont une position nulle : elles sont « hors piste ».
  frames[0] = carFrame({ connected: 0 }); frames[1] = carFrame({ connected: 0 }); frames[2] = carFrame({ x: 0, z: 0, connected: 0 });
  const parsed = parseAcreplay(buildReplay({ cars: [{ name: 'Alice', frames, laps: [660000] }] }));
  const data = replayPositions.sampleReplay(parsed, { hz: 2 });
  assert.equal(data.stepFrames, 15);            // 500 ms / 33 ms
  assert.equal(data.stepMs, 495);
  assert.equal(data.durationMs, 40 * 33);        // 41 frames − 1
  assert.equal(data.track.id, 'spa');
  const alice = data.cars[0];
  assert.equal(alice.samples.length, Math.floor(40 / 15) + 1);
  assert.equal(alice.samples[0], null);
  assert.deepEqual(alice.samples[1], [15, -15, 1.5]);
  assert.deepEqual(alice.samples[2], [30, -30, 3]);
  assert.equal(alice.laps[2], 1);
  assert.deepEqual(alice.lapTimes, [660000]);
});

test('trackLineFromFastLane : bornes monde, ligne fermée et limitée à 600 points', () => {
  const points = [];
  for (let i = 0; i < 1500; i++) points.push([Math.cos(i / 1500 * Math.PI * 2) * 400, Math.sin(i / 1500 * Math.PI * 2) * 200]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-fastlane-'));
  const file = path.join(dir, 'fast_lane.ai');
  fs.writeFileSync(file, fastLane(points));
  const line = replayPositions.trackLineFromFastLane(file);
  assert.ok(line.points.length <= 601);
  assert.deepEqual(line.points[0], line.points[line.points.length - 1], 'la ligne doit être fermée');
  assert.ok(Math.abs(line.bounds.maxX - 400) < 0.01 && Math.abs(line.bounds.minZ + 200) < 0.01);
  assert.ok(line.lengthM > 1800 && line.lengthM < 2000);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- API

function fakeApp() {
  const routes = [];
  const app = {};
  app.get = (p, ...handlers) => routes.push({ method: 'get', path: p, handlers });
  async function call(url, { headers = {} } = {}) {
    const route = routes.find(r => r.path === '/api/replays/:name/positions.json');
    assert.ok(route, 'route positions.json absente');
    const name = decodeURIComponent(url.replace('/api/replays/', '').replace('/positions.json', ''));
    const req = { params: { name }, headers };
    const res = {
      statusCode: 200, body: undefined, headers: {},
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
      sendStatus(code) { this.statusCode = code; return this; },
      set(key, value) { this.headers[key.toLowerCase()] = value; return this; },
      end() { return this; },
      get etag() { return this.headers.etag; }
    };
    await route.handlers[route.handlers.length - 1](req, res);
    return res;
  }
  return { app, call };
}

test('API positions.json : construit le fichier dérivé, sert un ETag, reconstruit si le replay change, 404 sinon', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-replays-'));
  const name = 'cup-m1-course-1.acreplay';
  fs.writeFileSync(path.join(dir, name), buildReplay({ cars: [{ name: 'Alice', frames: [carFrame({ x: 1, z: 2 }), carFrame({ x: 3, z: 4 })], laps: [90000] }] }));
  const { app, call } = fakeApp();
  const api = replayPositions.mountReplayPositions(app, { dir, roots: [] });

  const first = await call('/api/replays/' + encodeURIComponent(name) + '/positions.json');
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.cars[0].name, 'Alice');
  assert.deepEqual(first.body.cars[0].samples[0], [1, 2, 0]);
  assert.equal(first.body.line, null, 'pas de fast_lane.ai : pas de ligne');
  assert.ok(fs.existsSync(path.join(dir, name + '.positions.json')));

  const cached = await call('/api/replays/' + encodeURIComponent(name) + '/positions.json');
  assert.equal(cached.statusCode, 200);
  assert.equal(cached.body.cars[0].name, 'Alice');
  assert.match(cached.etag || '', /^"\d+-\d+"$/);

  const notModified = await call('/api/replays/' + encodeURIComponent(name) + '/positions.json', { headers: { 'if-none-match': cached.etag } });
  assert.equal(notModified.statusCode, 304);

  const missing = await call('/api/replays/inconnu.acreplay/positions.json');
  assert.equal(missing.statusCode, 404);

  // Replay remplacé (plus récent que le fichier dérivé) : reconstruction.
  const derived = path.join(dir, name + '.positions.json');
  const past = new Date(Date.now() - 3600_000);
  fs.utimesSync(derived, past, past);
  fs.writeFileSync(path.join(dir, name), buildReplay({ cars: [{ name: 'Bob', frames: [carFrame({ x: 9, z: 9 })], laps: [] }] }));
  const rebuilt = await call('/api/replays/' + encodeURIComponent(name) + '/positions.json');
  assert.equal(rebuilt.statusCode, 200);
  assert.equal(rebuilt.body.cars[0].name, 'Bob');

  // Fichier corrompu : erreur explicite, jamais de fausses positions.
  fs.writeFileSync(path.join(dir, 'broken.acreplay'), 'pas un replay');
  const broken = await call('/api/replays/broken.acreplay/positions.json');
  assert.equal(broken.statusCode, 422);
  assert.match(broken.body.error, /Replay illisible/);

  const info = await api.get(name);
  assert.equal(info.status, undefined);
  assert.equal(info.data.cars[0].name, 'Bob');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('positions.json : lit le fast_lane.ai du circuit installé dans une racine de mods', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-replays-'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-ac-'));
  const aiDir = path.join(root, 'tracks', 'spa', 'gp', 'ai');
  fs.mkdirSync(aiDir, { recursive: true });
  fs.writeFileSync(path.join(aiDir, 'fast_lane.ai'), fastLane([[0, 0], [100, 0], [100, 50], [0, 50]]));
  fs.writeFileSync(path.join(dir, 'spa-m1-course-1.acreplay'), buildReplay({ track: 'spa', config: 'gp', cars: [{ name: 'Alice', frames: [carFrame({ x: 10, z: 10 })], laps: [] }] }));
  const { app, call } = fakeApp();
  replayPositions.mountReplayPositions(app, { dir, roots: [root] });
  const res = await call('/api/replays/spa-m1-course-1.acreplay/positions.json');
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.line, 'la ligne rapide doit être lue depuis le mod installé');
  assert.deepEqual(res.body.line.bounds, { minX: 0, maxX: 100, minZ: 0, maxZ: 50 });
  assert.equal(res.body.line.points.length, 5);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});
