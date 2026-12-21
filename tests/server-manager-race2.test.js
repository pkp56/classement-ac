'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { parseRaceResult, listRaceResults } = require('../tools/server-manager/race-results');
const { planRace2Grid } = require('../tools/server-manager/race2-grid');
const { reorderSlots } = require('../tools/server-manager/entry-list');
const { prepareRace2 } = require('../tools/server-manager/race2');
const { save } = require('../tools/server-manager/save');

const CONFIG = '[SERVER]\nNAME=GDSP\nTRACK=monza\nCONFIG_TRACK=\nCARS=car_a\nMAX_CLIENTS=4\nUDP_PORT=9600\nPASSWORD=secret\nREVERSED_GRID_RACE_POSITIONS=-1\nLOOP_MODE=1\n\n[PRACTICE]\nNAME=Essais\nTIME=10\nIS_OPEN=1\n\n[QUALIFY]\nNAME=Qualifs\nTIME=10\nIS_OPEN=1\n\n[RACE]\nNAME=Course\nLAPS=0\nTIME=15\nWAIT_TIME=60\n';
const slot = (i, skin, guid = '', extra = '') => `[CAR_${i}]\nMODEL=car_a\nSKIN=${skin}\nSPECTATOR_MODE=0\nDRIVERNAME=\nTEAM=\nGUID=${guid}\nBALLAST=${extra || 0}\nRESTRICTOR=0\n`;
const ENTRY = slot(0, 'red') + '\n' + slot(1, 'blue/abc_def=') + '\n' + slot(2, 'green', '7656119800000003') + '\n' + slot(3, 'white');

function result(drivers, extra = {}) {
  return JSON.stringify({ Type: 'RACE', TrackName: 'monza', TrackConfig: '', Date: '2026-12-20T21:00:00Z', Result: drivers, ...extra });
}
const RESULT = result([
  { CarId: 1, DriverGuid: '7656119800000001', DriverName: 'Alice', CarModel: 'car_a', TotalTime: 900000, BestLap: 91000 },
  { CarId: 2, DriverGuid: '7656119800000003', DriverName: 'Chloé', CarModel: 'car_a', TotalTime: 905000, BestLap: 90500 },
  { CarId: 0, DriverGuid: '7656119800000002', DriverName: 'Bruno', CarModel: 'car_a', TotalTime: 910000, BestLap: 92000 }
]);

test('un résultat de course est lu, un autre type refusé', () => {
  const parsed = parseRaceResult(RESULT);
  assert.equal(parsed.track, 'monza');
  assert.deepEqual(parsed.drivers.map(d => d.carId), [1, 2, 0]);
  assert.throws(() => parseRaceResult(result([], { Type: 'QUALIFY' })), /pas une course/);
  assert.throws(() => parseRaceResult('{'), /illisible/);
});

test('la grille suit l’arrivée, l’inversion et place les places vides au fond', () => {
  const plain = planRace2Grid({ entryText: ENTRY, result: parseRaceResult(RESULT) });
  assert.deepEqual(plain.order, [1, 2, 0, 3]);
  assert.deepEqual([...plain.reservations.keys()].sort(), [0, 1]);
  assert.equal(plain.rows[3].status, 'place libre');
  assert.deepEqual(planRace2Grid({ entryText: ENTRY, result: parseRaceResult(RESULT), reverse: -1 }).order, [0, 2, 1, 3]);
  assert.deepEqual(planRace2Grid({ entryText: ENTRY, result: parseRaceResult(RESULT), reverse: 2 }).order, [2, 1, 0, 3]);
  assert.deepEqual(planRace2Grid({ entryText: ENTRY, result: parseRaceResult(RESULT), sort: 'bestlap' }).order, [2, 1, 0, 3]);
});

test('disqualifiés et non classés partent derrière les classés', () => {
  const r = parseRaceResult(result([
    { CarId: 0, DriverGuid: '1', DriverName: 'A', TotalTime: 900000, Disqualified: true },
    { CarId: 1, DriverGuid: '2', DriverName: 'B', TotalTime: 0 },
    { CarId: 3, DriverGuid: '4', DriverName: 'D', TotalTime: 950000 }
  ]));
  assert.deepEqual(planRace2Grid({ entryText: ENTRY, result: r }).order, [3, 1, 0, 2]);
});

test('une liste des places changée depuis la course 1 est refusée', () => {
  const other = ENTRY.replace('[CAR_1]\nMODEL=car_a', '[CAR_1]\nMODEL=car_b');
  assert.throws(() => planRace2Grid({ entryText: other, result: parseRaceResult(RESULT) }), /voiture différente/);
  const taken = ENTRY.replace('GUID=7656119800000003', 'GUID=7656119800000099');
  assert.throws(() => planRace2Grid({ entryText: taken, result: parseRaceResult(RESULT) }), /réservée à un autre pilote/);
});

test('réordonner garde chaque bloc (skin et options CSP) et réserve les places libres', () => {
  const grid = planRace2Grid({ entryText: ENTRY, result: parseRaceResult(RESULT) });
  const next = reorderSlots(ENTRY, grid.order, grid.reservations);
  const blocks = next.split(/(?=\[CAR_)/);
  assert.match(blocks[0], /^\[CAR_0\]\nMODEL=car_a\nSKIN=blue\/abc_def=\n[\s\S]*DRIVERNAME=Alice\n[\s\S]*GUID=7656119800000001\n/);
  assert.match(blocks[1], /^\[CAR_1\][\s\S]*SKIN=green[\s\S]*GUID=7656119800000003/);
  assert.match(blocks[2], /^\[CAR_2\][\s\S]*SKIN=red[\s\S]*GUID=7656119800000002/);
  assert.match(blocks[3], /^\[CAR_3\][\s\S]*SKIN=white[\s\S]*GUID=\n/);
});

test('préparer puis enregistrer la course 2 : séances coupées, format et grille écrits, sauvegarde faite', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'gdsp-race2-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'server'), dir = path.join(root, 'presets', 'SERVER_00'), results = path.join(root, 'results');
  const backupRoot = path.join(base, 'private'), publicRoot = path.join(base, 'public'), contentRoot = path.join(base, 'content');
  for (const d of [dir, results, backupRoot, publicRoot, contentRoot]) await fs.mkdir(d, { recursive: true });
  await fs.writeFile(path.join(dir, 'server_cfg.ini'), CONFIG);
  await fs.writeFile(path.join(dir, 'entry_list.ini'), ENTRY);
  await fs.writeFile(path.join(results, '2026_12_20_21_00_RACE.json'), RESULT);
  await fs.writeFile(path.join(results, '2026_12_20_20_40_QUALIFY.json'), result([], { Type: 'QUALIFY' }));
  assert.deepEqual((await listRaceResults(results)).map(r => r.file), ['2026_12_20_21_00_RACE.json']);

  const prepared = await prepareRace2({ root, id: 'local1', resultsDir: results, file: '2026_12_20_21_00_RACE.json', raceMode: { mode: 'time', value: '25' } });
  assert.deepEqual(prepared.summary.sessionsOff, ['PRACTICE', 'QUALIFY']);
  assert.equal(prepared.summary.grid[0].name, 'Alice');
  assert.doesNotMatch(JSON.stringify(prepared.summary), /secret|9600/);

  const inventory = async () => ({ tracks: [{ id: 'monza', layouts: [] }], cars: [{ id: 'car_a', skins: ['red', 'blue', 'green', 'white'] }] });
  await save({ root, contentRoot, backupRoot, publicRoot, id: 'local1', confirmation: 'local1', configRevision: prepared.configRevision, entryRevision: prepared.entryRevision, configChanges: prepared.configChanges, raceMode: prepared.raceMode, grid: prepared.grid }, { checkState: async () => true, loadInventory: inventory });

  const config = await fs.readFile(path.join(dir, 'server_cfg.ini'), 'utf8');
  assert.match(config, /\[__CM_PRACTICE_OFF\]/);
  assert.match(config, /\[__CM_QUALIFY_OFF\]/);
  assert.match(config, /\[RACE\][\s\S]*TIME=25/);
  assert.match(config, /REVERSED_GRID_RACE_POSITIONS=0/);
  assert.match(config, /PASSWORD=secret/);
  assert.match(await fs.readFile(path.join(dir, 'entry_list.ini'), 'utf8'), /^\[CAR_0\]\nMODEL=car_a\nSKIN=blue\/abc_def=/);
  const saved = (await fs.readdir(backupRoot)).filter(n => !n.endsWith('.pending'));
  assert.equal(saved.length, 1);
  assert.equal(await fs.readFile(path.join(backupRoot, saved[0], 'server_cfg.ini'), 'utf8'), CONFIG);

  await assert.rejects(() => prepareRace2({ root, id: 'local1', resultsDir: results, file: '../x.json', raceMode: { mode: 'time', value: '25' } }), /invalide/);
  await assert.rejects(() => prepareRace2({ root, id: 'local1', resultsDir: results, file: '2026_12_20_21_00_RACE.json', raceMode: { mode: 'time', value: '0' } }), /Format/);
});
