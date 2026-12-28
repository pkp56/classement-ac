'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LiveTimingCollector } = require('../tools/live-timing/collector');
const { timesFromArchive } = require('../tools/live-timing/saved-times');

const session = (elapsedMs, track = 'horsma', sessionIndex = 0) => ({ typeName: 'session_info', payload: { sessionIndex, currentSessionIndex: sessionIndex, sessionCount: 1, type: 1, name: 'Essais', track, trackConfig: 'club', timeMinutes: 60, laps: 0, elapsedMs } });
const join = (carId, driverName, driverGuid, model = 'skoda') => ({ typeName: 'new_connection', payload: { carId, driverName, driverGuid, model } });
const leave = (carId, driverName, driverGuid) => ({ typeName: 'closed_connection', payload: { carId, driverName, driverGuid } });
const info = (carId, driverName, driverGuid, model = 'skoda') => ({ typeName: 'car_info', payload: { carId, driverName, driverGuid, model, isConnected: true } });
const lap = (carId, lapTimeMs, laps) => ({ typeName: 'lap_completed', payload: { carId, lapTimeMs, cuts: 0, cars: [{ carId, lapTimeMs, laps, completed: true }] } });

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-times-')), file = path.join(dir, 'live', 'times.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const start = (...packets) => {
    const c = new LiveTimingCollector({ autoStart: false, savedTimesFile: file });
    c.socket = { send() {} };
    c.feed = (...list) => { for (const p of list) c.apply(p); return c; };
    return c.feed(...packets);
  };
  return { file, start };
}
const stored = c => c.snapshot().storedTimes.map(r => [r.name, r.laps, r.bestLapMs, r.connected]);

test('Les temps conservés survivent à un redémarrage du site', t => {
  const { start } = setup(t);
  start(session(1000), join(0, 'Alice', '111111'), lap(0, 90000, 1), lap(0, 88000, 2), leave(0, 'Alice', '111111'));
  const c = start(session(5000));
  assert.deepEqual(stored(c), [['Alice', 2, 88000, false]]);
  assert.equal(c.snapshot().sessionObservedLaps, 0);
  c.feed(join(3, 'Alice', '111111'), lap(3, 87000, 1));
  assert.deepEqual(stored(c), [['Alice', 3, 87000, true]]);
  assert.doesNotMatch(JSON.stringify(c.snapshot()), /111111/);
  assert.deepEqual(stored(start(session(9000))), [['Alice', 3, 87000, false]]);
});

test('Un pilote en piste retrouve ses tours si la séance est la même, pas sinon', t => {
  const { start } = setup(t);
  start(session(1000), join(0, 'Alice', '111111'), lap(0, 88000, 1), lap(0, 90000, 2));
  const row = c => { const r = c.snapshot().cars[0]; return [r.name, r.laps, r.bestLapMs, r.lastLapMs]; };
  assert.deepEqual(row(start(session(2000), info(0, 'Alice', '111111'))), ['Alice', 2, 88000, 90000]);
  assert.deepEqual(row(start(session(2000), info(0, 'Bob', '222222'))), ['Bob', 0, null, null]);
  assert.deepEqual(row(start(session(900000), info(0, 'Alice', '111111'))), ['Alice', 0, null, null]);
  assert.deepEqual(row(start(session(2000), session(100, 'horsma', 1), info(0, 'Alice', '111111'))), ['Alice', 0, null, null]);
});

test('Un changement de circuit efface les temps, même s’il a eu lieu site arrêté', t => {
  const { start } = setup(t);
  start(session(1000), join(0, 'Alice', '111111'), lap(0, 90000, 1));
  assert.deepEqual(stored(start(session(1000, 'loheac'))), []);
  assert.deepEqual(stored(start(session(1000))), []);
});

test('Sans identifiant Steam, un nouveau venu ne reprend pas les temps d’avant', t => {
  const { start } = setup(t);
  start(session(1000), join(0, 'Pilote', ''), lap(0, 90000, 1));
  const c = start(session(2000), join(0, 'Pilote', ''), lap(0, 91000, 1));
  assert.equal(stored(c).length, 2);
});

test('Un fichier abîmé ou impossible à écrire ne casse pas le direct', t => {
  const { file, start } = setup(t);
  const error = console.error; console.error = () => {}; t.after(() => { console.error = error; });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{abc');
  assert.deepEqual(stored(start(session(1000), join(0, 'Alice', '111111'), lap(0, 90000, 1))), [['Alice', 1, 90000, true]]);
  fs.rmSync(file); fs.mkdirSync(file);
  assert.equal(stored(start(session(1000), join(0, 'Alice', '111111'), lap(0, 90000, 1))).length, 1);
});

test('La dernière archive du même circuit peut être reprise, avant ou après la première séance reçue', t => {
  const { start } = setup(t);
  const archive = timesFromArchive({ track: 'horsma', track_config: 'club', snapshot: { storedTimes: [{ name: 'pikoupok', model: 'skoda', laps: 6, averageLapMs: 175246, lastLapMs: 120119, bestLapMs: 120119, topSpeedKmh: 166 }] } });
  const after = start(session(1000)); after.restoreTimes(archive);
  const before = start(); before.restoreTimes(archive); before.feed(session(1000));
  for (const c of [after, before]) { assert.deepEqual(stored(c), [['pikoupok', 6, 120119, false]]); assert.equal(c.snapshot().storedTimes[0].averageLapMs, 175246); }
  const other = start(session(1000, 'loheac')); other.restoreTimes(archive);
  assert.deepEqual(stored(other), []);
  assert.equal(timesFromArchive({ track: 'horsma', snapshot: { cars: [] } }), null);
});

// Serveur simulé : répond aux demandes CAR_INFO pour ses places, se tait au-delà.
function serve(c, models) {
  c.socket = { send(buf) {
    if (buf.length !== 2 || buf[0] !== 0xc9 || buf[1] >= models.length) return;
    c.apply({ typeName: 'car_info', payload: { carId: buf[1], model: models[buf[1]], isConnected: false } });
  } };
  return c;
}
const beats = c => { for (let i = 0; i < 3; i++) c.heartbeat(); return c; };
const restart = { typeName: 'version', payload: { protocolVersion: 4 } };

test('Même circuit : les temps restent avec les mêmes voitures, s’effacent si elles changent', t => {
  const { start } = setup(t);
  const c = serve(start(), ['skoda', 'bx', 'skoda']);
  beats(c.feed(session(1000)));
  assert.deepEqual(c.serverModels, ['bx', 'skoda']);
  c.feed(join(0, 'Alice', '111111'), lap(0, 90000, 1), leave(0, 'Alice', '111111'));
  serve(c, ['bx', 'skoda']); beats(c.feed(restart, session(500)));
  assert.deepEqual(stored(c), [['Alice', 1, 90000, false]]);
  // Site relancé : mêmes voitures, puis voitures changées pendant l'arrêt.
  assert.equal(stored(beats(serve(start(), ['skoda', 'bx']).feed(session(2000)))).length, 1);
  assert.deepEqual(stored(beats(serve(start(), ['skoda']).feed(session(2000)))), []);
  assert.deepEqual(stored(beats(serve(start(), ['skoda', 'bx']).feed(session(2000)))), []);
});

test('Serveur relancé avec une autre voiture sur le même circuit : temps effacés sans redémarrer le site', t => {
  const { start } = setup(t);
  const c = serve(start(), ['skoda']);
  beats(c.feed(session(1000)));
  c.feed(join(0, 'Alice', '111111'), lap(0, 90000, 1));
  let archived = null; c.on('beforeSessionChange', snap => { archived = snap; });
  serve(c, ['bx']); beats(c.feed(restart, session(500)));
  assert.deepEqual(stored(c), []);
  assert.equal(archived.storedTimes.length, 1);
});

test('Sans réponse sur les voitures, les temps restent ; une archive ne garde que les voitures présentes', t => {
  const { start } = setup(t);
  start(session(1000), join(0, 'Alice', '111111'), lap(0, 90000, 1));
  assert.equal(stored(beats(start(session(2000)))).length, 1);
  const row = model => ({ name: 'P ' + model, model, laps: 1, averageLapMs: 90000 });
  const c = beats(serve(start(), ['skoda']).feed(session(1000, 'autre')));
  c.restoreTimes(timesFromArchive({ track: 'autre', track_config: 'club', snapshot: { storedTimes: [row('skoda'), row('bx')] } }));
  assert.deepEqual(stored(c).map(r => r[0]), ['P skoda']);
});
