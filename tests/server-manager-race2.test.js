'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseRaceResult } = require('../tools/server-manager/race-results');
const { planRace2Grid } = require('../tools/server-manager/race2-grid');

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
