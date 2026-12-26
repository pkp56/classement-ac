'use strict';
/*
 * Télémétrie — chaîne complète, de la voiture au rapport.
 *
 * Ces tests couvrent la partie qui n'existait pas encore : le service qui reçoit
 * les tours, les filtres (voiture / circuit / pilote), le rapport branché sur des
 * données réelles, et le script CSP lui-même.
 *
 * Deux propriétés ne doivent jamais casser :
 *   1. l'étanchéité : la télémétrie ne lit ni n'écrit ailleurs que dans
 *      `telemetry`, et son API ne répond pas sur les routes du championnat ;
 *   2. aucune valeur inventée : ce qui n'est pas mesuré reste `null`.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const { FileStore } = require('../tools/telemetry/store');
const { TelemetryService, validatePush, filterRows } = require('../tools/telemetry/api');

const ROOT = path.resolve(__dirname, '..');

/**
 * Compile un texte Lua avec fengari (même interpréteur que le harnais CSP).
 * Sert à vérifier ce que le site SERT réellement, config injectée comprise :
 * `assert.match(txt, /__GDSP_TELEMETRY__/)` laissait passer une table en JSON,
 * que CSP refuse en bloc (« '}' expected near ':' »).
 * @returns {{error:string|null}}
 */
function spawnLuaCheck(source) {
  const fengari = require('fengari');
  const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  if (lauxlib.luaL_loadbuffer(L, to_luastring(source), source.length, '@served') !== lua.LUA_OK) {
    return { error: to_jsstring(lua.lua_tostring(L, -1)) };
  }
  return { error: null };
}

function tempStore(name = 'telemetry.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-tel-api-'));
  return new FileStore(path.join(dir, name));
}

/** Un envoi tel que le produit le script CSP, avec des mesures réelles. */
function pushPayload(overrides = {}) {
  return {
    v: 1,
    script: 'GDSP-TELEMETRY 1.0',
    campaign: 'campagne-2026-11',
    serverName: '{GDSP_ Server test 1',
    track: 'ks_monza66-junior',
    trackConfig: 'junior',
    sessionType: 'practice',
    fuelRate: 100,
    tyreWearRate: 100,
    driver: { guid: '76561198015862674', name: "Assassin's Street" },
    car: 'alfa_giulietta_spider',
    laps: [
      { lapNumber: 1, lapMs: 75576, fuelUsedL: 1.504, fuelLoadedL: 45, tyreWearPct: [1.3, 1.35, 1.45, 1.5], speedMaxKmh: 187 },
      { lapNumber: 2, lapMs: 75780, fuelUsedL: 1.498, fuelLoadedL: 43.5, tyreWearPct: [1.32, 1.33, 1.44, 1.49], speedMaxKmh: 189 },
      { lapNumber: 3, lapMs: 75410, fuelUsedL: 1.501, fuelLoadedL: 42, tyreWearPct: [1.31, 1.34, 1.43, 1.48], speedMaxKmh: 188 }
    ],
    ...overrides
  };
}

// --- validation d'un envoi ----------------------------------------------------

test('un envoi sans circuit, sans pilote ou sans voiture est refusé', () => {
  assert.equal(validatePush(null).ok, false);
  assert.equal(validatePush({}).ok, false);
  assert.match(validatePush(pushPayload({ track: '' })).error, /circuit/);
  assert.match(validatePush(pushPayload({ driver: {} })).error, /pilote/);
  assert.match(validatePush(pushPayload({ car: '' })).error, /voiture/);
  assert.match(validatePush(pushPayload({ laps: [] })).error, /aucun tour/);
  assert.equal(validatePush(pushPayload()).ok, true);
});

test('un tour sans temps est écarté, les autres passent', () => {
  const check = validatePush(pushPayload({
    laps: [
      { lapNumber: 1, lapMs: 0 },
      { lapNumber: 2, lapMs: null },
      { lapNumber: 3, lapMs: 75576 }
    ]
  }));
  assert.equal(check.ok, true);
  assert.equal(check.clean.laps.length, 1);
  assert.equal(check.clean.laps[0].lapNumber, 3);
});

test('une durée pit-lane mesurée est validée sans valeur de repli', () => {
  const check = validatePush(pushPayload({
    laps: [
      { lapNumber: 1, lapMs: 75576, pitLaneMs: 22450 },
      { lapNumber: 2, lapMs: 75400, pitLaneMs: 900000 }
    ]
  }));
  assert.equal(check.ok, true);
  assert.equal(check.clean.laps[0].pitLaneMs, 22450);
  assert.equal(check.clean.laps[1].pitLaneMs, null, 'une mesure aberrante est écartée, pas corrigée');
  const absent = validatePush(pushPayload({
    laps: [{ lapNumber: 3, lapMs: 75500 }]
  }));
  assert.equal(absent.clean.laps[0].pitLaneMs, null);
});

test('les temps de secteurs CSP sont validés sans compléter les valeurs manquantes', () => {
  const checked = validatePush(pushPayload({
    laps: [{
      lapNumber: 4,
      lapMs: 114621,
      bestLapMs: 114621,
      lastSectorsMs: [26169, 62356, 26096],
      bestLapSectorsMs: [26169, 62356, 26096],
      bestSectorsMs: [26000, 62000, 25900]
    }]
  }));
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.clean.laps[0].lastSectorsMs, [26169, 62356, 26096]);
  assert.equal(checked.clean.laps[0].bestLapMs, 114621);
  assert.deepEqual(checked.clean.laps[0].bestSectorsMs, [26000, 62000, 25900]);

  const noSectors = validatePush(pushPayload({ laps: [{ lapNumber: 5, lapMs: 114000 }] }));
  assert.equal(noSectors.clean.laps[0].bestSectorsMs, null, 'aucun secteur absent n’est estimé');
});

test("l'usure par roue est convertie en usure moyenne par tour ; une valeur absente reste nulle", () => {
  const withWear = validatePush(pushPayload()).clean.laps[0];
  assert.ok(Math.abs(withWear.tyreWearPct - (1.3 + 1.35 + 1.45 + 1.5) / 4) < 1e-9);
  const withoutWear = validatePush(pushPayload({
    laps: [{ lapNumber: 1, lapMs: 75000, fuelUsedL: 1.5 }]
  })).clean.laps[0];
  assert.equal(withoutWear.tyreWearPct, null, 'pas d\'usure mesurée = null, jamais 0');
  assert.equal(withoutWear.fuelUsedL, 1.5);
});

test('une usure scalaire reste en pourcentage : 1,4 ne devient pas 140', () => {
  const lap = validatePush(pushPayload({
    laps: [{ lapNumber: 1, lapMs: 75000, tyreWearPct: 1.4 }]
  })).clean.laps[0];
  assert.equal(lap.tyreWearPct, 1.4);
  // En revanche une fraction d'origine (0,014) est bien convertie.
  const fraction = validatePush(pushPayload({
    laps: [{ lapNumber: 1, lapMs: 75000, tyreWearPct: 0.014 }]
  })).clean.laps[0];
  assert.ok(Math.abs(fraction.tyreWearPct - 1.4) < 1e-9);
});

test('une consommation nulle ou négative est rejetée (ce ne serait pas une mesure)', () => {
  const lap = validatePush(pushPayload({
    laps: [{ lapNumber: 1, lapMs: 75000, fuelUsedL: 0, tyreWearPct: 0 }]
  })).clean.laps[0];
  assert.equal(lap.fuelUsedL, null);
  assert.equal(lap.tyreWearPct, null);
});

// --- service : ingestion, déduplication, filtres ------------------------------

test('un même tour renvoyé deux fois n\'est enregistré qu\'une fois', async () => {
  const service = new TelemetryService(tempStore());
  const first = await service.ingest(pushPayload());
  assert.equal(first.ok, true);
  assert.equal(first.added, 3);
  const again = await service.ingest(pushPayload());
  assert.equal(again.added, 0);
  assert.equal(again.duplicates, 3);
  assert.equal((await service.rows()).length, 3);
});

test('les secteurs live sont associés au pilote, au serveur et au circuit, avec potentiel mesuré', async () => {
  const service = new TelemetryService(tempStore());
  await service.ingest(pushPayload({
    serverName: 'GDSP Test Race Control',
    track: 'csp/2144/../ted_zolder67_reworked-revival_coccievents',
    sessionKey: 'run-sector-1',
    driver: { guid: '76561198000000001', name: 'Elouan' },
    laps: [{
      lapNumber: 1,
      lapMs: 114621,
      bestLapMs: 114621,
      lastSectorsMs: [26169, 62356, 26096],
      bestLapSectorsMs: [26169, 62356, 26096],
      bestSectorsMs: [26000, 62000, 25900]
    }]
  }));
  const live = service.liveSectorTimes({
    serverName: 'gdsp test race control',
    track: 'ted_zolder67_reworked-revival_coccievents'
  });
  assert.equal(live.length, 1);
  assert.equal(live[0].driverName, 'Elouan');
  assert.equal(live[0].bestLapMs, 114621);
  assert.deepEqual(live[0].bestLapSectorsMs, [26169, 62356, 26096]);
  assert.deepEqual(live[0].bestSectorsMs, [26000, 62000, 25900]);
  assert.equal(live[0].potentialLapMs, 113900);
  assert.equal(live[0].driverGuid, undefined, 'le GUID privé ne sort pas de l’API live');
  assert.equal(service.liveSectorTimes({ serverName: 'Autre serveur', track: 'ted_zolder67_reworked-revival_coccievents' }).length, 0);
});

test('les secteurs du dernier tour absents restent absents, sans effacer les meilleurs mesurés', async () => {
  const service = new TelemetryService(tempStore());
  const base = {
    serverName: 'GDSP Test Race Control',
    track: 'ks_monza66-junior',
    sessionKey: 'run-last-sector-1',
    driver: { guid: '76561198000000002', name: 'Pilote secteur' }
  };
  await service.ingest(pushPayload({
    ...base,
    laps: [{
      lapNumber: 1, lapMs: 75576, bestLapMs: 75576,
      lastSectorsMs: [25000, 30000, 20576],
      bestLapSectorsMs: [25000, 30000, 20576],
      bestSectorsMs: [24900, 29900, 20000]
    }]
  }));
  await service.ingest(pushPayload({
    ...base,
    laps: [{ lapNumber: 2, lapMs: 75400, bestLapMs: 75400 }]
  }));
  const live = service.liveSectorTimes({ serverName: base.serverName, track: base.track });
  assert.equal(live.length, 1);
  assert.equal(live[0].lastSectorsMs, null, 'les secteurs du tour courant ne sont pas repris du tour précédent');
  assert.equal(live[0].bestLapMs, 75400);
  assert.equal(live[0].bestLapSectorsMs, null, 'le tour record change sans réutiliser les secteurs du record précédent');
  assert.deepEqual(live[0].bestSectorsMs, [24900, 29900, 20000], 'les meilleurs secteurs personnels restent mesurés');
  assert.equal(live[0].potentialLapMs, 74800);
});

test('la mémoire live réutilise le combo pilote/voiture/circuit entre les séances', async () => {
  const service = new TelemetryService(tempStore());
  const base = {
    serverName: 'GDSP Test Race Control',
    track: 'ks_monza66-junior',
    driver: { guid: '76561198000000003', name: 'Pilote mémoire' }
  };
  await service.ingest(pushPayload({
    ...base,
    sessionKey: 'combo-run-1',
    car: 'alfa_giulietta_spider',
    laps: [{
      lapNumber: 1, lapMs: 75576, bestLapMs: 75576,
      lastSectorsMs: [25000, 30000, 20576],
      bestLapSectorsMs: [25000, 30000, 20576],
      bestSectorsMs: [24900, 29900, 20000]
    }]
  }));
  await service.ingest(pushPayload({
    ...base,
    sessionKey: 'combo-run-2',
    car: 'alfa_giulietta_spider',
    laps: [{
      lapNumber: 1, lapMs: 76000, bestLapMs: 76000,
      lastSectorsMs: [25100, 30500, 20400],
      bestLapSectorsMs: [25100, 30500, 20400],
      bestSectorsMs: [24800, 30000, 19900]
    }]
  }));
  let live = service.liveSectorTimes({ serverName: base.serverName, track: base.track });
  assert.equal(live.length, 1, 'la nouvelle séance actualise la même entrée');
  assert.equal(live[0].car, 'alfa_giulietta_spider');
  assert.equal(live[0].lastLapMs, 76000);
  assert.deepEqual(live[0].lastSectorsMs, [25100, 30500, 20400]);
  assert.equal(live[0].bestLapMs, 75576, 'un tour plus lent ne remplace pas le record conservé');
  assert.deepEqual(live[0].bestLapSectorsMs, [25000, 30000, 20576], 'les secteurs restent associés à leur meilleur tour');
  assert.deepEqual(live[0].bestSectorsMs, [24800, 29900, 19900]);
  assert.equal(live[0].potentialLapMs, 74600);

  await service.ingest(pushPayload({
    ...base,
    sessionKey: 'combo-run-bmw',
    car: 'bmw_m3_e30',
    laps: [{
      lapNumber: 1, lapMs: 78000, bestLapMs: 78000,
      lastSectorsMs: [26000, 31000, 21000],
      bestLapSectorsMs: [26000, 31000, 21000],
      bestSectorsMs: [25900, 30900, 20900]
    }]
  }));
  live = service.liveSectorTimes({ serverName: base.serverName, track: base.track });
  assert.equal(live.length, 2, 'une autre voiture forme une entrée distincte');
  assert.deepEqual(live.map(row => row.car).sort(), ['alfa_giulietta_spider', 'bmw_m3_e30']);
  for (const record of service.liveSectors.values()) record.receivedAt = Date.now() - 24 * 60 * 60 * 1000;
  assert.equal(service.liveSectorTimes({ serverName: base.serverName, track: base.track }).length, 2,
    'les combos restent en mémoire au-delà de 30 minutes, jusqu’au redémarrage du service');
});

test('deux envois successifs alimentent la même session (pas de session par redémarrage)', async () => {
  const store = tempStore();
  const service = new TelemetryService(store);
  await service.ingest(pushPayload());
  await service.ingest(pushPayload({
    laps: [{ lapNumber: 4, lapMs: 75200, fuelUsedL: 1.49, tyreWearPct: [1.3, 1.3, 1.4, 1.4] }]
  }));
  const { session } = store.data;
  assert.equal(session.length, 1, 'une seule session pour un même contexte');
  assert.equal((await service.rows()).length, 4);
});

test('le profil d\'une voiture agrège les mesures réelles', async () => {
  const service = new TelemetryService(tempStore());
  await service.ingest(pushPayload());
  const summary = await service.summary({});
  assert.equal(summary.cars.length, 1);
  const car = summary.cars[0];
  assert.equal(car.car, 'alfa_giulietta_spider');
  assert.equal(car.laps, 3);
  assert.equal(car.bestLapMs, 75410);
  assert.equal(car.medianLapMs, 75576);
  assert.ok(Math.abs(car.fuelPerLap - 1.501) < 0.01);
  assert.ok(Math.abs(car.tyreWearPerLap - 1.4) < 0.06);
  assert.equal(car.fuelCapacity, 45, 'capacité = plus gros plein observé, pas une valeur devinée');
});

test('le résumé sépare une voiture par circuit et layout au lieu de mélanger les tours', async () => {
  const service = new TelemetryService(tempStore());
  const car = 'dino_206s_berlinetta';
  await service.ingest(pushPayload({
    car,
    track: 'ted_zolder67_reworked',
    trackConfig: 'revival',
    sessionKey: 'dino-zolder',
    laps: [
      { lapNumber: 1, lapMs: 120000, fuelUsedL: 3.1, tyreWearPct: 1.2 },
      { lapNumber: 2, lapMs: 122000, fuelUsedL: 3.3, tyreWearPct: 1.4 }
    ]
  }));
  await service.ingest(pushPayload({
    car,
    track: 'oesterreichring1979',
    trackConfig: 'chicane',
    sessionKey: 'dino-austria',
    laps: [{ lapNumber: 1, lapMs: 99000, fuelUsedL: 2.1, tyreWearPct: 0.8 }]
  }));
  await service.ingest(pushPayload({
    car,
    track: 'ted_zolder67_reworked',
    trackConfig: 'historic',
    sessionKey: 'dino-zolder-historic',
    laps: [{ lapNumber: 1, lapMs: 110000, fuelUsedL: 2.8, tyreWearPct: 1.0 }]
  }));

  const summary = await service.summary({ car });
  assert.equal(summary.cars.length, 3, 'deux pistes et deux layouts distincts forment trois profils');
  const zolderRevival = summary.cars.find(row => row.track === 'ted_zolder67_reworked' && row.trackConfig === 'revival');
  const zolderHistoric = summary.cars.find(row => row.track === 'ted_zolder67_reworked' && row.trackConfig === 'historic');
  const austria = summary.cars.find(row => row.track === 'oesterreichring1979');
  assert.equal(zolderRevival.laps, 2);
  assert.equal(zolderRevival.medianLapMs, 121000);
  assert.equal(zolderRevival.fuelPerLap, 3.2);
  assert.equal(zolderHistoric.medianLapMs, 110000);
  assert.equal(austria.laps, 1);
  assert.equal(austria.medianLapMs, 99000);
  assert.equal((await service.summary({ car, track: 'ted_zolder67_reworked' })).cars.length, 2);
});

test('les passages détectés donnent une médiane pit-lane par circuit/layout', async () => {
  const service = new TelemetryService(tempStore());
  const track = 'ted_zolder67_reworked';
  await service.ingest(pushPayload({
    track,
    trackConfig: 'revival',
    sessionKey: 'pit-zolder-revival',
    laps: [
      { lapNumber: 1, lapMs: 120000, pitLaneMs: 18200 },
      { lapNumber: 2, lapMs: 121000, pitLaneMs: 19000 },
      { lapNumber: 3, lapMs: 122000 }
    ]
  }));
  await service.ingest(pushPayload({
    track,
    trackConfig: 'historic',
    sessionKey: 'pit-zolder-historic',
    laps: [{ lapNumber: 1, lapMs: 110000, pitLaneMs: 45000 }]
  }));

  const summary = await service.summary({ track, trackConfig: 'revival' });
  assert.equal(summary.cars[0].pitLaneLossMs, 18600);
  assert.equal(summary.cars[0].pitLaneSamples, 2, 'un tour sans événement pit ne devient pas une mesure nulle');
  const automatic = await service.pitProfile(track, 'revival');
  assert.equal(automatic.pit_lane_loss_ms, 18600);
  assert.equal(automatic.automatic_pit_lane_loss_ms, 18600);
  assert.equal(automatic.pit_lane_samples, 2);
  assert.match(automatic.source, /automatique.*anciennes mesures/);
  assert.equal(await service.pitProfile(track, 'other-layout'), null,
    'une configuration ne récupère pas les temps pit d’une autre');

  await service.savePitProfile(track, {
    trackConfig: 'revival', pitLaneLossMs: 17500, refuelRateLps: 2.5, tyreChangeMs: 12000
  });
  const configured = await service.pitProfile(track, 'revival');
  assert.equal(configured.pit_lane_loss_ms, 17500, 'la saisie admin explicite reste prioritaire');
  assert.equal(configured.automatic_pit_lane_loss_ms, 18600, 'les échantillons auto restent consultables');
});

test('une mesure CSP guidée suit un seul client, valide le débit réel et laisse les valeurs manuelles prioritaires', async () => {
  let clock = new Date('2026-11-10T12:00:00.000Z');
  const service = new TelemetryService(tempStore(), { now: () => new Date(clock) });
  const track = 'ks_monza66-junior';
  await service.savePitProfile(track, {
    trackConfig: 'junior', pitLaneLossMs: 22000, refuelRateLps: 2.25, tyreChangeMs: 12000
  });
  const client = {
    kind: 'measurement-poll', sessionKey: 't:1731234567:654321',
    serverName: 'Serveur test', track, trackConfig: 'junior',
    driver: { guid: '76561198015862674', name: 'Pilote test' }, car: 'alfa_test'
  };
  const registration = await service.pollPitMeasurement(client);
  assert.match(registration, /^REGISTER\|[a-f0-9]{48}$/);
  assert.equal(await service.pollPitMeasurement(client), registration,
    'si le retour initial est perdu, le serveur répète le même REGISTER');
  client.clientSecret = registration.split('|')[1];
  assert.equal(await service.pollPitMeasurement(client), 'NONE');
  const visibleClients = service.measurementClientList();
  assert.equal(visibleClients.length, 1);
  assert.equal(visibleClients[0].clientSecret, undefined, 'le secret n’est jamais révélé à la page admin');
  const forgedClient = { ...client };
  delete forgedClient.clientSecret;
  assert.equal(await service.pollPitMeasurement(forgedClient), 'NONE', 'le jeton partagé seul ne permet pas d’usurper une session');
  const started = service.startPitMeasurement({
    sessionKey: client.sessionKey, type: 'refuel', liters: 15
  });
  assert.equal(started.ok, true);
  assert.equal(await service.pollPitMeasurement(client), `START|${started.measurement.id}|refuel|15`);
  const otherClient = { ...client, sessionKey: 't:1731234567:654322' };
  const otherRegistration = await service.pollPitMeasurement(otherClient);
  otherClient.clientSecret = otherRegistration.split('|')[1];
  assert.equal(await service.pollPitMeasurement(otherClient), 'NONE', 'une autre session ne reçoit pas la commande');

  const report = measurement => service.pollPitMeasurement({ ...client, measurement });
  await report({ id: started.measurement.id, phase: 'before_lap', preLaps: 1, postLaps: 0 });
  await report({ id: started.measurement.id, phase: 'wait_pit_entry', preLaps: 1, postLaps: 0 });
  await report({ id: started.measurement.id, phase: 'pit_lane', preLaps: 1, postLaps: 0 });
  await report({ id: started.measurement.id, phase: 'service', preLaps: 1, postLaps: 0 });
  await report({ id: started.measurement.id, phase: 'wait_pit_exit', preLaps: 1, postLaps: 0,
    serviceDurationMs: 12000, pitLaneDurationMs: 5500, fuelAddedL: 15 });
  await report({ id: started.measurement.id, phase: 'after_lap', preLaps: 1, postLaps: 0,
    serviceDurationMs: 12000, pitLaneDurationMs: 5500, fuelAddedL: 15 });
  await report({ id: started.measurement.id, phase: 'complete', preLaps: 1, postLaps: 1,
    serviceDurationMs: 12000, pitLaneDurationMs: 5500, fuelAddedL: 15 });
  const savedRun = service.pitMeasurement(started.measurement.id);
  assert.equal(savedRun.status, 'completed');
  assert.equal(savedRun.result.refuelRateLps, 1.25);
  assert.equal(savedRun.pitLaneDurationMs, 5500);
  assert.equal(savedRun.result.serviceDurationMs, 12000);
  assert.equal(savedRun.result.pitLaneDurationMs, 5500, 'temps de roulage et temps au box restent séparés');
  const profile = await service.pitProfile(track, 'junior');
  assert.equal(profile.pit_lane_loss_ms, 22000, 'la mesure service ne modifie pas la pit-lane');
  assert.equal(profile.refuel_rate_lps, 2.25, 'la valeur manuelle reste prioritaire');
  assert.equal(profile.automatic_refuel_rate_lps, 1.25);
  assert.equal(profile.tyre_change_ms, 12000, 'les autres champs manuels sont conservés');
  assert.equal(profile.automatic_tyre_change_ms, null);

  clock = new Date(clock.getTime() + 16000);
  assert.equal(service.measurementClientList().length, 0, 'un client silencieux expire après le bail');
});

test('une mesure pneus automatique ne valide pas un arrêt sans remise à neuf confirmée', async () => {
  const service = new TelemetryService(tempStore());
  const client = {
    kind: 'measurement-poll', sessionKey: 't:1731234567:654322',
    track: 'ks_monza66-junior', trackConfig: 'junior',
    driver: { guid: '76561198015862674', name: 'Pilote test' }, car: 'alfa_test'
  };
  const registration = await service.pollPitMeasurement(client);
  client.clientSecret = registration.split('|')[1];
  await service.pollPitMeasurement(client);
  const started = service.startPitMeasurement({ sessionKey: client.sessionKey, type: 'tyre' });
  const report = measurement => service.pollPitMeasurement({ ...client, measurement });
  await report({ id: started.measurement.id, phase: 'before_lap', preLaps: 1 });
  await report({ id: started.measurement.id, phase: 'complete', preLaps: 1, postLaps: 1,
    serviceDurationMs: 12000, pitLaneDurationMs: 5500, tyreReset: false });
  const result = service.pitMeasurement(started.measurement.id);
  assert.equal(result.status, 'failed');
  assert.match(result.error, /pneus/);
  assert.equal(await service.pitProfile('ks_monza66-junior', 'junior'), null,
    'aucune valeur de service non confirmée n’entre au profil');
});

test('le temps pit-lane est commun à toutes les voitures du même circuit/layout', async () => {
  const service = new TelemetryService(tempStore());
  const track = 'ted_zolder67_reworked';
  const trackConfig = 'revival';
  await service.ingest(pushPayload({
    car: 'car_alpha', track, trackConfig, sessionKey: 'pit-shared-alpha',
    laps: [{ lapNumber: 1, lapMs: 120000, pitLaneMs: 18000 }]
  }));
  await service.ingest(pushPayload({
    car: 'car_beta', track, trackConfig, sessionKey: 'pit-shared-beta',
    laps: [{ lapNumber: 1, lapMs: 110000, pitLaneMs: 22000 }]
  }));

  const summary = await service.summary({ track, trackConfig });
  assert.equal(summary.cars.length, 2);
  for (const car of summary.cars) {
    assert.equal(car.pitLaneLossMs, 20000, 'la médiane des deux voitures est partagée');
    assert.equal(car.pitLaneSamples, 2, 'le compteur compte les passages, pas les tours de cette voiture');
    assert.equal(car.pitLaneSource, 'estimation automatique (anciennes mesures comprises)');
  }
  const filtered = await service.summary({ car: 'car_alpha', track, trackConfig });
  assert.equal(filtered.cars[0].pitLaneLossMs, 20000, 'le filtre voiture ne ramène pas le temps à son seul passage');
  assert.equal(filtered.cars[0].pitLaneSamples, 2);
});

test('les filtres voiture / circuit / pilote portent sur les bonnes lignes', async () => {
  const service = new TelemetryService(tempStore());
  await service.ingest(pushPayload());
  await service.ingest(pushPayload({
    car: 'actk_lola_t290',
    driver: { guid: '76561198000000001', name: 'Karl74' },
    laps: [
      { lapNumber: 1, lapMs: 74902, fuelUsedL: 2.4, tyreWearPct: [2.1, 2.2, 2.3, 2.4] },
      { lapNumber: 2, lapMs: 74880, fuelUsedL: 2.41, tyreWearPct: [2.1, 2.2, 2.3, 2.4] }
    ]
  }));
  await service.ingest(pushPayload({
    track: 'ks_brands_hatch',
    laps: [{ lapNumber: 1, lapMs: 51000, fuelUsedL: 1.1 }]
  }));

  const all = await service.summary({});
  assert.equal(all.rows, 6);

  const onlyLola = await service.summary({ car: 'actk_lola_t290' });
  assert.equal(onlyLola.rows, 2);
  assert.deepEqual(onlyLola.cars.map(c => c.car), ['actk_lola_t290']);
  assert.equal(onlyLola.cars[0].fuelPerLap == null, false);

  const onlyMonza = await service.summary({ track: 'ks_monza66-junior' });
  assert.equal(onlyMonza.rows, 5);

  const onlyKarl = await service.summary({ driver: '76561198000000001' });
  assert.equal(onlyKarl.rows, 2);
  assert.equal(onlyKarl.cars[0].car, 'actk_lola_t290');

  const combined = await service.summary({ track: 'ks_monza66-junior', driver: '76561198015862674' });
  assert.equal(combined.rows, 3);

  const byDriver = await service.summary({ byDriver: true });
  // L'Alfa sur Brands Hatch et sur Monza reste séparée, même au niveau pilote.
  assert.equal(byDriver.cars.length, 3, 'une ligne par voiture × circuit × pilote');
  assert.equal(byDriver.cars.filter(c => c.driver === '76561198015862674').length, 2);
  assert.equal(byDriver.cars.filter(c => c.driver === '76561198000000001').length, 1);
});

test('le catalogue ne propose que des valeurs réellement présentes', async () => {
  const service = new TelemetryService(tempStore());
  await service.ingest(pushPayload());
  await service.ingest(pushPayload({ car: 'bmw_m3_e30', driver: { guid: 'G2', name: 'Pilote 2' } }));
  const catalog = await service.catalog();
  assert.deepEqual(catalog.cars, ['alfa_giulietta_spider', 'bmw_m3_e30']);
  assert.deepEqual(catalog.tracks, ['ks_monza66-junior']);
  assert.deepEqual(catalog.drivers, ['76561198015862674', 'G2']);
  assert.equal(catalog.driverNames['76561198015862674'], "Assassin's Street");
});

test('filterRows ignore une valeur de filtre absente', () => {
  const rows = [{ car: 'a', track: 't', track_config: 'layout', driver_guid: 'g' }];
  assert.equal(filterRows(rows, {}).length, 1);
  assert.equal(filterRows(rows, { car: '' }).length, 1);
  assert.equal(filterRows(rows, { car: 'b' }).length, 0);
  assert.equal(filterRows(rows, { trackConfig: 'layout' }).length, 1);
  assert.equal(filterRows(rows, { trackConfig: 'autre' }).length, 0);
});

// --- rapport ----------------------------------------------------------------

test('sans mesures pit-lane, le rapport est produit mais signale le trou', async () => {
  const service = new TelemetryService(tempStore());
  await service.ingest(pushPayload());
  const report = await service.report({});
  assert.equal(report.missingPitProfile, true);
  assert.ok(report.files.csv.length > 0);
  // Une voiture sans pit-lane ni capacité ne peut pas être simulée : elle doit
  // apparaître comme incomplète, pas avec un temps de course fabriqué.
  const row = report.rows[0];
  assert.equal(row.incomplete, true);
  assert.ok(row.missing.length > 0);
  assert.match(report.files.markdown, /données incomplètes|Aucun pilote|—/i);
});

test('un rapport sans filtre garde les circuits séparés et leurs propres profils pit-lane', async () => {
  const service = new TelemetryService(tempStore());
  const car = 'dino_206s_berlinetta';
  await service.ingest(pushPayload({
    car, track: 'ted_zolder67_reworked', trackConfig: 'revival', sessionKey: 'report-zolder',
    laps: [
      { lapNumber: 1, lapMs: 120000, fuelUsedL: 2, fuelLoadedL: 40, tyreWearPct: 1.1 },
      { lapNumber: 2, lapMs: 121000, fuelUsedL: 2, fuelLoadedL: 40, tyreWearPct: 1.2 },
      { lapNumber: 3, lapMs: 120500, fuelUsedL: 2, fuelLoadedL: 40, tyreWearPct: 1.1 }
    ]
  }));
  await service.ingest(pushPayload({
    car, track: 'oesterreichring1979', trackConfig: 'chicane', sessionKey: 'report-austria',
    laps: [
      { lapNumber: 1, lapMs: 99000, fuelUsedL: 1.7, fuelLoadedL: 38, tyreWearPct: 0.9 },
      { lapNumber: 2, lapMs: 99500, fuelUsedL: 1.7, fuelLoadedL: 38, tyreWearPct: 0.9 },
      { lapNumber: 3, lapMs: 100000, fuelUsedL: 1.7, fuelLoadedL: 38, tyreWearPct: 0.9 }
    ]
  }));
  await service.savePitProfile('ted_zolder67_reworked', {
    trackConfig: 'revival', pitLaneLossMs: 21000, refuelRateLps: 2.5, tyreChangeMs: 12000
  });
  await service.savePitProfile('oesterreichring1979', {
    trackConfig: 'chicane', pitLaneLossMs: 30000, refuelRateLps: 2, tyreChangeMs: 14000
  });

  const report = await service.report({});
  assert.equal(report.matrix, null, 'la matrice n’agrège pas les pilotes sur plusieurs pistes');
  assert.equal(report.rows.length, 2, 'une ligne Dino par circuit');
  const zolder = report.rows.find(row => row.circuit === 'ted_zolder67_reworked');
  const austria = report.rows.find(row => row.circuit === 'oesterreichring1979');
  assert.equal(zolder.pitLaneLossMs, 21000);
  assert.equal(austria.pitLaneLossMs, 30000);
  assert.equal(zolder.bestLapMs, 120000);
  assert.equal(austria.bestLapMs, 99000);
  assert.equal(zolder.byDuration[20].deltaToBestMs, 0);
  assert.equal(austria.byDuration[20].deltaToBestMs, 0);
});

test('avec les mesures pit-lane, le rapport simule les arrêts sur les trois durées', async () => {
  const service = new TelemetryService(tempStore());
  await service.ingest(pushPayload({
    laps: Array.from({ length: 12 }, (_, i) => ({
      lapNumber: i + 1,
      lapMs: 75000 + (i % 3) * 300,
      fuelUsedL: 2.4,
      fuelLoadedL: 30,
      tyreWearPct: [2.2, 2.2, 2.2, 2.2]
    }))
  }));
  await service.savePitProfile('ks_monza66-junior', {
    pitLaneLossMs: 22000, refuelRateLps: 2.5, tyreChangeMs: 12000
  });
  const report = await service.report({ track: 'ks_monza66-junior' });
  assert.equal(report.missingPitProfile, false);
  const row = report.rows[0];
  assert.equal(row.incomplete, false, 'toutes les mesures sont là');
  assert.ok(row.byDuration[20].stops >= 1, 'la voiture doit s\'arrêter sur 20 minutes');
  for (const min of [20, 30, 45]) {
    assert.ok(row.byDuration[min].raceTimeMs > 0);
    assert.ok(report.files.csv.includes('20') || min > 20);
  }
  assert.match(report.files.markdown, /20 minutes/);
  // La référence est désignée comme telle : « 0.000 » se lirait comme un écart.
  assert.match(report.files.markdown, /\| réf\. \|/);
  assert.match(report.files.markdown, /45 minutes/);
  assert.match(report.files.html, /Balance of Performance/);
});

test('la mesure pit-lane enregistrée est relue et peut être corrigée', async () => {
  const service = new TelemetryService(tempStore());
  await service.savePitProfile('ks_monza66-junior', { pitLaneLossMs: 22000, refuelRateLps: 2.5, tyreChangeMs: 12000 });
  assert.equal((await service.pitProfile('ks_monza66-junior')).pit_lane_loss_ms, 22000);
  await service.savePitProfile('ks_monza66-junior', { pitLaneLossMs: 20000, refuelRateLps: 3, tyreChangeMs: 11000 });
  const updated = await service.pitProfile('ks_monza66-junior');
  assert.equal(updated.pit_lane_loss_ms, 20000);
  assert.equal(updated.refuel_rate_lps, 3);
});

// --- isolation vis-à-vis du championnat --------------------------------------

test('le service ne touche aucune table hors du schéma telemetry', async () => {
  const store = tempStore();
  const service = new TelemetryService(store);
  await service.ingest(pushPayload());
  await service.savePitProfile('ks_monza66-junior', { pitLaneLossMs: 22000, refuelRateLps: 2.5, tyreChangeMs: 12000 });
  assert.deepEqual(Object.keys(store.data).sort(), ['circuit_profile', 'lap', 'seq', 'session', 'stint']);
  const source = fs.readFileSync(path.join(ROOT, 'tools', 'telemetry', 'api.js'), 'utf8');
  // Aucune requête SQL, aucun accès direct à une table du site.
  for (const forbidden of ['championship', 'FROM events', 'api/events', 'api/championship', 'driver_profile']) {
    assert.equal(source.includes(forbidden), false, `api.js ne doit pas mentionner « ${forbidden} »`);
  }
});

// --- script CSP --------------------------------------------------------------

const { simulate, setCar } = require('./helpers/lua-harness');

/** Un tour complet : niveau de départ, consommation, usure, compteur qui monte. */
function unTour(steps = []) {
  return [
    0.016,                                                   // relevé initial
    (L) => setCar(L, 'fuel', 29.0),                           // 1,5 L consommés
    (L) => setCar(L, 'wheels', [
      { tyreWear: 0.986 }, { tyreWear: 0.986 }, { tyreWear: 0.985 }, { tyreWear: 0.985 }
    ]),
    0.016,                                                   // l'usure de départ est mémorisée
    (L) => setCar(L, 'lapCount', 2),                          // le tour est bouclé
    0.016,
    ...Array.from({ length: 60 }, () => 0.1),                 // laisse passer l'intervalle d'envoi
    ...steps
  ];
}

test('le script CSP se charge, annonce ce qu il lit et envoie un JSON valide', () => {
  const result = simulate({ steps: unTour() });
  assert.equal(result.error, null);
  // Le message affiché en jeu est le diagnostic : c'est lui qu'on demande au
  // pilote de lire si un chiffre manque sur le site.
  assert.ok(result.messages.some(m => /carburant lu/.test(m)), result.messages.join(' | '));
  assert.ok(result.messages.some(m => /pneus lus/.test(m)), result.messages.join(' | '));
  assert.equal(result.sent.length, 1);

  const payload = JSON.parse(result.sent[0]);
  assert.equal(payload.driver.guid, '76561198015862674');
  assert.equal(payload.car, 'alfa_giulietta_spider');
  assert.equal(payload.track, 'ks_monza66-junior');
  assert.equal(payload.sessionType, 'practice');
  assert.equal(payload.fuelRate, 100);
  assert.equal(payload.laps.length, 1);

  const lap = payload.laps[0];
  assert.equal(lap.lapNumber, 2);
  assert.equal(lap.lapMs, 75576);
  assert.ok(Math.abs(lap.fuelUsedL - 1.5) < 0.001, `conso ${lap.fuelUsedL}`);
  assert.equal(lap.tyreWearPct.length, 4);
  lap.tyreWearPct.forEach(v => assert.ok(Math.abs(v - 1.4) < 0.01, `usure ${v}`));
  // Et surtout : ce que le script produit est accepté par le serveur.
  const check = validatePush(payload);
  assert.equal(check.ok, true, check.error);
  assert.ok(Math.abs(check.clean.laps[0].tyreWearPct - 1.4) < 0.01);
});

test('le limiteur 80 km/h mesure le roulage pit-lane, sans compter l’arrêt au box', () => {
  const run = simulate({
    steps: [
      0.016,
      (L) => { setCar(L, 'isInPitlane', true); setCar(L, 'speedKmh', 80); },
      ...Array.from({ length: 12 }, () => 0.5), // 6 s au plateau du limiteur
      (L) => setCar(L, 'speedKmh', 50),
      ...Array.from({ length: 4 }, () => 0.5),  // 2 s supplémentaires dans la voie
      (L) => setCar(L, 'speedKmh', 0),
      ...Array.from({ length: 10 }, () => 0.5), // service au box : exclu
      (L) => { setCar(L, 'isInPitlane', false); setCar(L, 'speedKmh', 90); },
      0.25, 0.25,                               // sortie confirmée au-dessus de 84
      ...unTour()
    ]
  });
  assert.equal(run.error, null);
  const lapPayload = run.sent.map(text => JSON.parse(text))
    .find(payload => Array.isArray(payload.laps) && payload.laps.length);
  assert.ok(lapPayload, 'le tour avec l’échantillon pit-lane part au serveur');
  assert.equal(lapPayload.laps[0].pitLaneMs, 8000, '6 s + 2 s roulées; les 5 s à l’arrêt sont exclues');
  const checked = validatePush(lapPayload);
  assert.equal(checked.ok, true, checked.error);
  assert.equal(checked.clean.laps[0].pitLaneMs, 8000);
});

test('la procédure CSP impose un tour avant, confirme les pneus neufs et attend un tour après', () => {
  let commandSent = false;
  const respond = body => {
    const payload = JSON.parse(body);
    if (payload.kind === 'measurement-poll') {
      if (!commandSent) { commandSent = true; return 'START|tyre-run-1|tyre|0'; }
      return 'NONE';
    }
    if (payload.kind === 'ping') return { ok: true };
    if (Array.isArray(payload.laps)) return { added: payload.laps.length, duplicates: 0 };
    return {};
  };
  const steps = [
    (L) => setCar(L, 'wheels', [
      { tyreWear: 0.98 }, { tyreWear: 0.98 }, { tyreWear: 0.98 }, { tyreWear: 0.98 }
    ]),
    ...Array.from({ length: 11 }, () => 0.5), // le poll armé après le ping délivre START
    (L) => setCar(L, 'lapCount', 2), 0.1,      // un tour complet avant les stands
    (L) => { setCar(L, 'isInPitlane', true); setCar(L, 'speedKmh', 80); },
    ...Array.from({ length: 7 }, () => 0.5),  // plateau 80 confirmé
    (L) => setCar(L, 'speedKmh', 50),
    ...Array.from({ length: 4 }, () => 0.5),  // roulage dans la voie des stands
    (L) => setCar(L, 'speedKmh', 0),
    ...Array.from({ length: 4 }, () => 0.5),  // arrêt au box
    (L) => setCar(L, 'wheels', [
      { tyreWear: 1 }, { tyreWear: 1 }, { tyreWear: 1 }, { tyreWear: 1 }
    ]),
    0.5, 0.5,                                 // retour à neuf observé pendant l'arrêt
    (L) => { setCar(L, 'isInPitlane', false); setCar(L, 'speedKmh', 90); },
    0.25, 0.25,                               // sortie confirmée > 84 km/h
    (L) => setCar(L, 'lapCount', 3), 0.1,      // le tour après est terminé
    0.5                                       // poll de confirmation du protocole complet
  ];
  const run = simulate({
    served: true, callInit: true, respond, steps
  });
  assert.equal(run.error, null);
  assert.equal(commandSent, true, 'le serveur a armé une mesure CSP');
  const polls = run.sent.map(text => JSON.parse(text))
    .filter(payload => payload.kind === 'measurement-poll' && payload.measurement);
  assert.ok(polls.length > 0, 'le CSP renvoie son état au serveur');
  const measurement = polls[polls.length - 1].measurement;
  assert.equal(measurement.phase, 'complete');
  assert.equal(measurement.preLaps, 1);
  assert.equal(measurement.postLaps, 1);
  assert.equal(measurement.tyreReset, true);
  assert.ok(measurement.serviceDurationMs > 0);
  assert.equal(measurement.pitLaneDurationMs, 5500, 'le temps pit-lane cumule le roulage et exclut le service de 2 s');
});

test('la procédure de ravitaillement calcule un débit à partir du carburant et du temps CSP observés', () => {
  let commandSent = false;
  const respond = body => {
    const payload = JSON.parse(body);
    if (payload.kind === 'measurement-poll') {
      if (!commandSent) { commandSent = true; return 'START|fuel-run-1|refuel|10'; }
      return 'NONE';
    }
    if (payload.kind === 'ping') return { ok: true };
    if (Array.isArray(payload.laps)) return { added: payload.laps.length, duplicates: 0 };
    return {};
  };
  const steps = [
    ...Array.from({ length: 11 }, () => 0.5), // START après le ping
    (L) => setCar(L, 'lapCount', 2), 0.1,
    (L) => { setCar(L, 'isInPitlane', true); setCar(L, 'speedKmh', 80); },
    ...Array.from({ length: 7 }, () => 0.5),
    (L) => setCar(L, 'speedKmh', 50),
    ...Array.from({ length: 4 }, () => 0.5),
    (L) => setCar(L, 'speedKmh', 0),
    0.5,                                       // niveau de départ au box capturé
    (L) => setCar(L, 'fuel', 32.5), 0.5,       // début du remplissage réel
    (L) => setCar(L, 'fuel', 36.5), 0.5,
    (L) => setCar(L, 'fuel', 40.5), 0.5,       // 10 L effectivement ajoutés
    0.5, 0.5,                                  // stabilisation avant de repartir
    (L) => { setCar(L, 'isInPitlane', false); setCar(L, 'speedKmh', 90); },
    0.25, 0.25,
    (L) => setCar(L, 'lapCount', 3), 0.1,
    0.5
  ];
  const run = simulate({
    served: true, callInit: true, respond, steps
  });
  assert.equal(run.error, null);
  const polls = run.sent.map(text => JSON.parse(text))
    .filter(payload => payload.kind === 'measurement-poll' && payload.measurement);
  assert.ok(polls.length > 0);
  const measurement = polls[polls.length - 1].measurement;
  assert.equal(measurement.phase, 'complete');
  assert.equal(measurement.preLaps, 1);
  assert.equal(measurement.postLaps, 1);
  assert.equal(measurement.fuelAddedL, 10);
  assert.equal(measurement.serviceDurationMs, 1000);
  assert.equal(measurement.refuelRateLps, 10);
  assert.equal(measurement.pitLaneDurationMs, 5500, 'le temps arrêté au box est exclu du roulage');
});

test('un passage bref à 80 km/h sur la piste ne suffit pas à créer une mesure pit-lane', () => {
  const run = simulate({
    steps: [
      0.016,
      (L) => setCar(L, 'speedKmh', 80),
      ...Array.from({ length: 4 }, () => 0.5), // 2 s, sous la confirmation de 2,5 s
      (L) => setCar(L, 'speedKmh', 90),
      0.25, 0.25,
      ...unTour()
    ]
  });
  assert.equal(run.error, null);
  const lapPayload = run.sent.map(text => JSON.parse(text))
    .find(payload => Array.isArray(payload.laps) && payload.laps.length);
  assert.ok(lapPayload);
  assert.equal(lapPayload.laps[0].pitLaneMs, undefined, 'aucune durée n’est inventée');
});

test('le script CSP envoie les secteurs du tour record et les meilleurs secteurs mesurés', () => {
  const result = simulate({
    beforeSteps: 'sim.lapSplits = {0.3, 0.7, 1}; car.lastSplits = {[0] = 26000, [1] = 30000, [2] = 19576}; car.bestSplits = {[0] = 25900, [1] = 29800, [2] = 19100}; car.bestLapTimeMs = 75576',
    steps: unTour()
  });
  assert.equal(result.error, null);
  const lap = JSON.parse(result.sent[0]).laps[0];
  assert.equal(lap.bestLapMs, 75576);
  assert.deepEqual(lap.lastSectorsMs, [26000, 30000, 19576]);
  assert.deepEqual(lap.bestLapSectorsMs, [26000, 30000, 19576]);
  assert.deepEqual(lap.bestSectorsMs, [25900, 29800, 19100]);
});

test('si CSP n\'expose ni carburant ni usure, le script le dit et n\'invente rien', () => {
  const result = simulate({
    steps: unTour(),
    car: { fuel: undefined, wheels: undefined }
  });
  assert.equal(result.error, null, 'le script doit continuer à tourner, pas planter');
  assert.ok(result.messages.some(m => /carburant NON LU/.test(m)));
  assert.ok(result.messages.some(m => /pneus NON LUS/.test(m)));
  const payload = JSON.parse(result.sent[0]);
  const lap = payload.laps[0];
  assert.equal(lap.fuelUsedL, undefined, 'aucun carburant inventé');
  assert.equal(lap.tyreWearPct, undefined, 'aucune usure inventée');
  // Le chrono, lui, reste mesuré : ce tour compte pour la régularité et le
  // tour médian, mais pas pour le BoP consommation.
  assert.equal(lap.lapMs, 75576);
  assert.equal(validatePush(payload).ok, true);
});

test('un ravitaillement n\'est pas compté comme une consommation négative', () => {
  const result = simulate({
    steps: [
      0.016,
      (L) => setCar(L, 'fuel', 38.0),         // plein de 6 L : le niveau monte
      (L) => setCar(L, 'lapCount', 2),
      0.016,
      ...Array.from({ length: 60 }, () => 0.1)
    ]
  });
  assert.equal(result.error, null);
  const payload = JSON.parse(result.sent[0]);
  assert.equal(payload.laps[0].fuelUsedL, undefined, 'une hausse du niveau ne compte pas comme une conso');
});

test('plusieurs tours partent groupés, chacun avec son numéro', () => {
  const steps = [0.016];
  for (let lap = 2; lap <= 5; lap++) {
    steps.push((L) => setCar(L, 'fuel', 30.5 - 1.5 * (lap - 1)));
    steps.push((L) => setCar(L, 'lapCount', lap));
    steps.push(0.016);
  }
  steps.push(...Array.from({ length: 60 }, () => 0.1));
  const result = simulate({ steps });
  assert.equal(result.error, null);
  const payload = JSON.parse(result.sent[0]);
  // Le script envoie par lots (intervalle de 5 s) : ce qui compte, c'est que
  // chaque tour mesuré arrive une fois et une seule, avec son numéro.
  const laps = result.sent.flatMap(body => JSON.parse(body).laps);
  assert.deepEqual(laps.map(l => l.lapNumber), [2, 3, 4, 5]);
  laps.forEach(l => assert.ok(Math.abs(l.fuelUsedL - 1.5) < 0.01));
});

test('un envoi en échec garde les tours et les renvoie (sans doublon côté serveur)', async () => {
  // Premier envoi : le réseau tombe. Le script doit conserver le tour et le
  // remettre dans un envoi suivant — sinon un hoquet de Wi-Fi perdrait la
  // séance entière.
  const result = simulate({
    steps: [
      0.016,
      (L) => setCar(L, 'fuel', 29.0),
      (L) => setCar(L, 'lapCount', 2),
      0.016,
      ...Array.from({ length: 60 }, () => 0.1),
      ...Array.from({ length: 60 }, () => 0.1)
    ],
    failPost: n => n === 1
  });
  assert.equal(result.error, null);
  assert.equal(result.sent.length, 2, 'le tour doit repartir après l\'échec');
  assert.deepEqual(JSON.parse(result.sent[0]).laps.map(l => l.lapNumber), [2]);
  assert.deepEqual(JSON.parse(result.sent[1]).laps.map(l => l.lapNumber), [2]);

  // Et le serveur, lui, ne compte qu'une fois le tour renvoyé.
  const service = new TelemetryService(tempStore());
  await service.ingest(JSON.parse(result.sent[0]));
  const second = await service.ingest(JSON.parse(result.sent[1]));
  assert.equal(second.added, 0);
  assert.equal(second.duplicates, 1);
});

// --- routes HTTP -------------------------------------------------------------

test('HTTP : jeton exigé à l\'envoi, admin exigé à la lecture, rapport servi', async t => {
  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(r => reservation.close(r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-tel-http-'));
  const child = spawn(process.execPath, ['app.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      BACKEND_URL: 'http://127.0.0.1:1',
      LIVE_TIMING_ENABLED: '0',
      TELEMETRY_TOKEN: 'jeton-tel',
      ADMIN_PASSWORD: 'motdepasse-test',
      ADMIN_USERNAME: 'admin',
      TELEMETRY_DATABASE_URL: '',
      TELEMETRY_STORE_FILE: path.join(dir, 'store.json')
    }
  });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('démarrage trop long')), 15000);
    child.stdout.on('data', chunk => {
      if (String(chunk).includes('démarré')) { clearTimeout(timer); resolve(); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error('serveur arrêté ' + code)); });
  });
  const base = `http://127.0.0.1:${port}`;

  // 1. sans jeton → refus
  const noToken = await fetch(`${base}/api/telemetry/push`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pushPayload())
  });
  assert.equal(noToken.status, 401);

  // 2. avec jeton → accepté
  const accepted = await fetch(`${base}/api/telemetry/push`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telemetry-Token': 'jeton-tel' },
    body: JSON.stringify(pushPayload({
      serverName: 'GDSP Test Race Control',
      sessionKey: 'live-sector-http',
      laps: [
        {
          lapNumber: 1, lapMs: 75576, fuelUsedL: 1.504, fuelLoadedL: 45, tyreWearPct: [1.3, 1.35, 1.45, 1.5], speedMaxKmh: 187,
          bestLapMs: 75576, lastSectorsMs: [25000, 30000, 20576],
          bestLapSectorsMs: [25000, 30000, 20576], bestSectorsMs: [24900, 29900, 20000]
        },
        { lapNumber: 2, lapMs: 75780, fuelUsedL: 1.498, fuelLoadedL: 43.5, tyreWearPct: [1.32, 1.33, 1.44, 1.49], speedMaxKmh: 189 },
        { lapNumber: 3, lapMs: 75410, fuelUsedL: 1.501, fuelLoadedL: 42, tyreWearPct: [1.31, 1.34, 1.43, 1.48], speedMaxKmh: 188 }
      ]
    }))
  });
  assert.equal(accepted.status, 200);
  const acceptedBody = await accepted.json();
  assert.equal(acceptedBody.added, 3);
  assert.equal(acceptedBody.skipped, 0);

  const cspClient = {
    kind: 'measurement-poll', v: 1, sessionKey: 't:http-session:123456',
    serverName: 'GDSP Test Race Control', track: 'ks_monza66-junior', trackConfig: 'junior',
    driver: { guid: '76561198015862674', name: 'Pilote HTTP' }, car: 'alfa_giulietta_spider'
  };
  const noCommand = await fetch(`${base}/api/telemetry/push`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telemetry-Token': 'jeton-tel' },
    body: JSON.stringify(cspClient)
  });
  assert.equal(noCommand.status, 200);
  const registration = await noCommand.text();
  assert.match(registration, /^REGISTER\|[a-f0-9]{48}$/);
  cspClient.clientSecret = registration.split('|')[1];
  const registered = await fetch(`${base}/api/telemetry/push`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telemetry-Token': 'jeton-tel' },
    body: JSON.stringify(cspClient)
  });
  assert.equal(await registered.text(), 'NONE');
  const unauthClients = await fetch(`${base}/api/telemetry/measurement-clients`);
  assert.equal(unauthClients.status, 401, 'la liste des clients CSP reste réservée à l’admin');

  // Les meilleurs secteurs sont lisibles sans jeton, mais seulement pour ce
  // serveur/circuit et sans exposer le GUID Steam.
  const sectorResponse = await fetch(`${base}/api/live/sectors?serverName=${encodeURIComponent('GDSP Test Race Control')}&track=ks_monza66-junior`);
  assert.equal(sectorResponse.status, 200);
  const sectorBody = await sectorResponse.json();
  assert.equal(sectorBody.drivers.length, 1);
  assert.equal(sectorBody.drivers[0].driverName, "Assassin's Street");
  assert.equal(sectorBody.drivers[0].potentialLapMs, 74800);
  assert.equal(sectorBody.drivers[0].bestLapSectorsMs, null, 'le meilleur chrono a changé mais ses secteurs ne sont pas mesurés');
  assert.equal(sectorBody.drivers[0].driverGuid, undefined);

  // 2 bis. doublon + tour sans temps : rien de nouveau n'entre, et la
  // réponse le DIT (added/duplicates/skipped) — le script CSP s'appuie sur
  // ces compteurs pour afficher la vérité en jeu au lieu de compter les envois.
  const mixed = await fetch(`${base}/api/telemetry/push`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telemetry-Token': 'jeton-tel' },
    body: JSON.stringify({
      ...pushPayload(), serverName: 'GDSP Test Race Control', sessionKey: 'live-sector-http',
      laps: [{ lapNumber: 1, lapMs: 75576 }, { lapNumber: 10 }]
    })
  });
  assert.equal(mixed.status, 200);
  const mixedBody = await mixed.json();
  assert.equal(mixedBody.added, 0, "le doublon n'est pas compté deux fois");
  assert.equal(mixedBody.duplicates, 1);
  assert.equal(mixedBody.skipped, 1, 'le tour sans temps est écarté, compté');

  // 3. lecture sans admin → refus
  const anonymous = await fetch(`${base}/api/telemetry/summary`);
  assert.equal(anonymous.status, 401);

  // 3 bis. connexion : login local → {token} (JWT), puis verify → {ok}
  const login = await fetch(`${base}/api/admin/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'motdepasse-test' })
  });
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  assert.equal(typeof loginBody.token, 'string');
  assert.equal(loginBody.token.split('.').length, 3, 'un JWT a trois segments');
  assert.notEqual(loginBody.token, 'motdepasse-test', 'le mot de passe ne circule plus en clair');
  const verify = await (await fetch(`${base}/api/admin/verify`, {
    headers: { Authorization: 'Bearer ' + loginBody.token }
  })).json();
  assert.equal(verify.ok, true);

  // 4. lecture avec admin → les tours sont là
  const auth = { Authorization: 'Bearer ' + loginBody.token };
  const serverCatalog=await (await fetch(`${base}/api/telemetry/catalog`,{headers:auth})).json();
  assert.ok(serverCatalog.servers.includes('GDSP Test Race Control'));
  const filteredSummary=await (await fetch(`${base}/api/telemetry/summary?serverName=${encodeURIComponent('GDSP Test Race Control')}`,{headers:auth})).json();
  assert.equal(filteredSummary.rows,3);
  const otherSummary=await (await fetch(`${base}/api/telemetry/summary?serverName=Different`,{headers:auth})).json();
  assert.equal(otherSummary.rows,0);
  const otherSessions=await (await fetch(`${base}/api/telemetry/sessions?serverName=Different`,{headers:auth})).json();
  assert.equal(otherSessions.sessions.length,0);
  const clients = await (await fetch(`${base}/api/telemetry/measurement-clients`, { headers: auth })).json();
  assert.equal(clients.clients.length, 1);
  assert.equal(clients.clients[0].car, 'alfa_giulietta_spider');
  assert.equal(clients.clients[0].clientSecret, undefined);
  const forbiddenStart = await fetch(`${base}/api/telemetry/measurements`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionKey: cspClient.sessionKey, type: 'refuel', liters: 15 })
  });
  assert.equal(forbiddenStart.status, 401, 'la page ne peut armer une mesure sans jeton admin');
  const startResponse = await fetch(`${base}/api/telemetry/measurements`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionKey: cspClient.sessionKey, type: 'refuel', liters: 15 })
  });
  assert.equal(startResponse.status, 202);
  const started = (await startResponse.json()).measurement;
  const delivered = await fetch(`${base}/api/telemetry/push`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telemetry-Token': 'jeton-tel' },
    body: JSON.stringify(cspClient)
  });
  assert.equal(await delivered.text(), `START|${started.id}|refuel|15`);
  const status = await (await fetch(`${base}/api/telemetry/measurements/${started.id}`, { headers: auth })).json();
  assert.equal(status.measurement.status, 'queued');
  const summary = await (await fetch(`${base}/api/telemetry/summary`, { headers: auth })).json();
  assert.equal(summary.rows, 3);
  assert.equal(summary.cars[0].car, 'alfa_giulietta_spider');
  assert.equal(summary.cars[0].medianLapMs, 75576);
  assert.equal(summary.pitContext.track, 'ks_monza66-junior');
  assert.equal(summary.pitContext.trackConfig, 'junior');
  assert.equal(summary.pitContext.source, 'derniere-seance');

  // Le circuit automatique suit la séance la plus récemment reçue, sans
  // sélectionner par erreur le premier temps médian du tableau.
  await new Promise(resolve => setTimeout(resolve, 5));
  const otherTrackPush = await fetch(`${base}/api/telemetry/push`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telemetry-Token': 'jeton-tel' },
    body: JSON.stringify(pushPayload({
      track: 'ks_brands_hatch', trackConfig: 'indy', sessionKey: 'live-track-auto',
      laps: [{ lapNumber: 1, lapMs: 51000, fuelUsedL: 1.1, pitLaneMs: 24000 }]
    }))
  });
  assert.equal(otherTrackPush.status, 200);
  const autoSummary = await (await fetch(`${base}/api/telemetry/summary`, { headers: auth })).json();
  assert.equal(autoSummary.pitContext.track, 'ks_brands_hatch');
  assert.equal(autoSummary.pitContext.trackConfig, 'indy');
  const explicitSummary = await (await fetch(`${base}/api/telemetry/summary?track=ks_monza66-junior`, { headers: auth })).json();
  assert.equal(explicitSummary.pitContext.track, 'ks_monza66-junior', 'un filtre explicite garde la priorité');
  assert.equal(explicitSummary.pitContext.trackConfig, 'junior');

  // 5. rapport CSV et Markdown
  const csv = await fetch(`${base}/api/telemetry/report?format=csv`, { headers: auth });
  assert.equal(csv.status, 200);
  const csvText = await csv.text();
  assert.match(csvText, /alfa_giulietta_spider/);
  const md = await (await fetch(`${base}/api/telemetry/report?format=md`, { headers: auth })).text();
  assert.match(md, /# Rapport BoP/);

  // 6. la page existe et pointe vers l'API de télémétrie
  const page = await fetch(`${base}/telemetry`);
  assert.equal(page.status, 200);
  const telemetryHtml = await page.text();
  // Le code de la page est un fichier séparé (CSP sans <script> en ligne).
  assert.match(telemetryHtml, /<script src="\/assets\/telemetry-page\.js\?v=\d+"><\/script>/);
  assert.doesNotMatch(telemetryHtml, /<script>/);
  const pageScript = await fetch(`${base}/assets/telemetry-page.js?v=1`);
  assert.equal(pageScript.status, 200);
  const telemetryPage = await pageScript.text();
  assert.match(telemetryPage, /api\/telemetry\/summary/);
  assert.match(telemetryPage, /var summary = res\[2\]/, 'le tableau doit consommer le troisième résultat (résumé), pas la liste de séances');

  // 7. le script CSP est servi avec ses valeurs injectées
  const lua = await fetch(`${base}/csp/telemetry.lua`);
  assert.equal(lua.status, 200);
  const luaText = await lua.text();
  assert.match(luaText, /__GDSP_TELEMETRY__/);
  assert.match(luaText, /\/api\/telemetry\/push/);
  assert.match(luaText, /jeton-tel/);

  // 7 bis. le script TEL QU'IL EST SERVI doit être du Lua valide.
  // Une table écrite en JSON (`{"url":"…"}`) fait tout rejeter par CSP :
  // « Failed to parse: '}' expected near ':' » puis « <Server Script: SCRIPT_2>
  // failed to load ». Le script ne tourne alors jamais, sans autre message.
  assert.ok(!/__GDSP_TELEMETRY__\s*=\s*\{"/.test(luaText), 'la config injectée est une table Lua, pas du JSON');
  const verif = spawnLuaCheck(luaText);
  assert.equal(verif.error, null, `le script servi doit compiler : ${verif.error}`);

  // 7 ter. guid et circuit peuvent passer par l'URL du script : le serveur de
  // jeu écrit SCRIPT = '…/csp/telemetry.lua?guid={SteamID}' (substitution
  // documentée par CSP) et, éventuellement, track = …. Le site les injecte
  // dans la config servie — valeurs validées, rien d'arbitraire ne passe.
  const luaCfg = await fetch(`${base}/csp/telemetry.lua?guid=76561198157550304&track=ks_monza66-junior`);
  const cfgText = await luaCfg.text();
  assert.match(cfgText, /__GDSP_TELEMETRY__ = \{[^\n]*guid = "76561198157550304"/, 'guid injecté');
  assert.match(cfgText, /__GDSP_TELEMETRY__ = \{[^\n]*track = "ks_monza66-junior"/, 'circuit injecté');
  assert.equal(spawnLuaCheck(cfgText).error, null, 'le script avec guid reste du Lua valide');
  const luaBad = await fetch(`${base}/csp/telemetry.lua?guid=abc&track=..%2F..%2Fetc`);
  const badText = await luaBad.text();
  assert.ok(!/__GDSP_TELEMETRY__ = \{[^\n]*guid =/.test(badText), 'un guid invalide n\'est pas injecté');
  assert.ok(!/__GDSP_TELEMETRY__ = \{[^\n]*track =/.test(badText), 'un circuit invalide n\'est pas injecté');

  // 8. l'API de télémétrie ne déborde pas sur le championnat
  const events = await fetch(`${base}/api/telemetry/events`, { headers: auth });
  assert.ok(events.status === 404 || events.status === 502, 'aucune route « events » dans la télémétrie');
});

// --- stockage PostgreSQL (sans base) -----------------------------------------

/** Faux pool `pg` : enregistre le SQL et répond comme le vrai. */
function fakePool(handler) {
  const calls = [];
  return {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params });
      return { rows: await handler(sql, params) };
    }
  };
}

test('le backend PostgreSQL parle uniquement le schéma telemetry', async () => {
  const { PgStore, SCHEMA } = require('../tools/telemetry/store');
  const pool = fakePool((sql, params) => {
    if (/^INSERT INTO/.test(sql)) return [Object.assign({ id: 1 }, params[0])];
    return [{ id: 1, car: 'a' }];
  });
  const store = new PgStore(pool);

  await store.insert('lap', { session_id: 1, car: 'a', lap_ms: 75000 });
  await store.select('lap', { car: 'a' });
  await store.update('lap', 1, { car: 'b' });

  assert.match(pool.calls[0].sql, new RegExp(`^INSERT INTO ${SCHEMA}\\.lap \\(`));
  assert.match(pool.calls[0].sql, /RETURNING \*/);
  assert.match(pool.calls[0].sql, /\$1, \$2, \$3/);
  assert.match(pool.calls[1].sql, new RegExp(`^SELECT \\* FROM ${SCHEMA}\\.lap WHERE "car" = \\$1`));
  assert.deepEqual(pool.calls[1].params, ['a']);
  assert.match(pool.calls[2].sql, new RegExp(`^UPDATE ${SCHEMA}\\.lap SET "car" = \\$1 WHERE id = \\$2`));
  assert.deepEqual(pool.calls[2].params, ['b', 1]);

  // Règle d'isolation : aucune requête ne sort de `telemetry`.
  for (const { sql } of pool.calls) {
    assert.ok(sql.includes(`${SCHEMA}.`), `requête hors schéma : ${sql}`);
    assert.equal(/\b(public|championship|events|drivers)\b/.test(sql), false, sql);
  }
});

test('une mesure CSP écrit ses colonnes automatiques sans remplacer les saisies manuelles sur PostgreSQL', async () => {
  const { PgStore } = require('../tools/telemetry/store');
  const stored = {
    id: 4, track: 'ks_monza66-junior', track_config: 'junior',
    pit_lane_loss_ms: 22000, refuel_rate_lps: 2.25, tyre_change_ms: 12000,
    automatic_refuel_rate_lps: null, automatic_tyre_change_ms: null, source: 'mesure manuelle'
  };
  const pool = fakePool((sql, params) => {
    if (/^SELECT/.test(sql)) return [stored];
    if (/^UPDATE/.test(sql)) {
      const cols = [...sql.matchAll(/"(\w+)" = \$\d+/g)].map(match => match[1]);
      cols.forEach((column, index) => { stored[column] = params[index]; });
      return [stored];
    }
    throw new Error('requête inattendue : le profil existe déjà');
  });
  const service = new TelemetryService(new PgStore(pool));
  await service.saveAutomaticPitMeasurement('ks_monza66-junior', 'junior', {
    type: 'refuel', refuelRateLps: 3.4567
  });
  assert.equal(stored.automatic_refuel_rate_lps, 3.457);
  assert.equal(stored.refuel_rate_lps, 2.25);
  assert.equal(stored.tyre_change_ms, 12000);
  assert.equal(stored.pit_lane_loss_ms, 22000);
  assert.equal(stored.source, 'mesure manuelle');
});

test('savePitProfile corrige la mesure existante, même sur PostgreSQL', async () => {
  const { PgStore } = require('../tools/telemetry/store');
  let stored = {
    id: 1, track: 'ks_monza66-junior', track_config: null,
    pit_lane_loss_ms: 22000, refuel_rate_lps: 2.5, tyre_change_ms: 12000
  };
  const pool = fakePool((sql, params) => {
    if (/^SELECT/.test(sql)) return [stored];
    if (/^UPDATE/.test(sql)) {
      // Les colonnes sont lues dans le SQL : l'ordre des paramètres suit l'objet.
      const cols = [...sql.matchAll(/"(\w+)" = \$\d+/g)].map(m => m[1]);
      cols.forEach((col, i) => { stored[col] = params[i]; });
      return [stored];
    }
    throw new Error('insert inattendu : la mesure existante aurait été dupliquée');
  });
  const service = new TelemetryService(new PgStore(pool));
  const saved = await service.savePitProfile('ks_monza66-junior', {
    pitLaneLossMs: 20000, refuelRateLps: 3, tyreChangeMs: 11000
  });
  assert.equal(saved.pit_lane_loss_ms, 20000);
  assert.equal(saved.refuel_rate_lps, 3);
  assert.equal(pool.calls.filter(c => /^UPDATE/.test(c.sql)).length, 1);
  assert.equal(pool.calls.filter(c => /^INSERT/.test(c.sql)).length, 0, 'mise à jour, pas doublon');
});

// --- diagnostic de connexion admin -------------------------------------------

test('admin : « refusé » et « backend injoignable » ne se confondent pas', async t => {
  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(r => reservation.close(r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-tel-auth-'));
  // BACKEND_URL pointe sur un port fermé : l'équivalent d'un backend Render
  // endormi. C'est exactement le cas qui affichait « Reconnecte-toi. » à un
  // administrateur dont les identifiants étaient bons.
  const child = spawn(process.execPath, ['app.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      BACKEND_URL: 'http://127.0.0.1:1',
      LIVE_TIMING_ENABLED: '0',
      TELEMETRY_TOKEN: 'jeton-tel',
      ADMIN_PASSWORD: 'motdepasse-test',
      ADMIN_USERNAME: 'gdspadmin',
      TELEMETRY_DATABASE_URL: '',
      TELEMETRY_STORE_FILE: path.join(dir, 'store.json')
    }
  });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('démarrage trop long')), 15000);
    child.stdout.on('data', chunk => {
      if (String(chunk).includes('démarré')) { clearTimeout(timer); resolve(); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error('serveur arrêté ' + code)); });
  });
  const base = `http://127.0.0.1:${port}`;

  // 1. Aucun jeton : refus net, jamais « service en démarrage ».
  const anonymous = await fetch(`${base}/api/telemetry/summary`);
  assert.equal(anonymous.status, 401);
  assert.equal((await anonymous.json()).code, 'denied');

  // 2. Jeton bidon : le backend est injoignable, on ne peut pas le déclarer
  //    valable — mais on ne dit pas non plus que la session a expiré.
  const bogus = await fetch(`${base}/api/telemetry/summary`, {
    headers: { Authorization: 'Bearer pas-le-bon' }
  });
  assert.ok([401, 503].includes(bogus.status));
  const bogusBody = await bogus.json();
  assert.ok(bogusBody.code === 'denied' || bogusBody.code === 'unavailable');

  // 3. Le login local travaille sans backend : il signe son propre jeton.
  const login = await fetch(`${base}/api/admin/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'gdspadmin', password: 'motdepasse-test' })
  });
  assert.equal(login.status, 200, 'le login ne dépend plus du backend');
  const loginBody = await login.json();
  assert.ok(loginBody.token, 'le login doit fournir un jeton');
  assert.equal(loginBody.warning, undefined, 'plus besoin de mode dégradé : tout est local');

  // 4. Ce jeton ouvre la télémétrie, backend toujours éteint.
  const afterLogin = await fetch(`${base}/api/telemetry/summary`, {
    headers: { Authorization: 'Bearer ' + loginBody.token }
  });
  assert.equal(afterLogin.status, 200, 'le jeton du login doit ouvrir la télémétrie');
  assert.equal((await afterLogin.json()).rows, 0);

  // 5. Le mot de passe lui-même n'est plus un jeton : il ne doit plus rien ouvrir.
  const rawPassword = await fetch(`${base}/api/telemetry/summary`, {
    headers: { Authorization: 'Bearer motdepasse-test' }
  });
  assert.equal(rawPassword.status, 401, 'le mot de passe ne circule plus comme jeton');
});

// --- diagnostic « ping » -----------------------------------------------------

test('le script mémorise le secret de session REGISTER avant ses polls CSP suivants', () => {
  const { simulate } = require('./helpers/lua-harness');
  const clientSecret = 'ab'.repeat(24);
  let pollCount = 0;
  const run = simulate({
    served: true,
    steps: Array.from({ length: 22 }, () => 0.5),
    respond(body) {
      const payload = JSON.parse(body);
      if (payload.kind === 'ping') return { ok: true };
      if (payload.kind === 'measurement-poll') {
        pollCount += 1;
        return pollCount === 1 ? `REGISTER|${clientSecret}` : 'NONE';
      }
      return {};
    }
  });
  assert.equal(run.error, null);
  const polls = run.sent.map(text => JSON.parse(text))
    .filter(payload => payload.kind === 'measurement-poll');
  assert.equal(polls.length, 2, 'le script attend le prochain poll avant le handshake, puis repoll');
  assert.equal(polls[0].clientSecret, undefined);
  assert.equal(polls[1].clientSecret, clientSecret, 'le poll suivant authentifie la session CSP');
});

test('le script envoie un ping au démarrage : la chaîne est vérifiable sans rouler', () => {
  const { simulate } = require('./helpers/lua-harness');
  const run = simulate({
    callInit: true,
    config: { url: 'https://exemple.test/api/telemetry/push', token: 'jeton', campaign: 'essai' }
  });
  assert.equal(run.error, null);
  assert.equal(run.sent.length, 1, 'un seul paquet au démarrage');

  const payload = JSON.parse(run.sent[0]);
  assert.equal(payload.kind, 'ping', 'ce n\'est pas un tour : le site ne doit rien stocker');
  assert.equal(payload.track, 'ks_monza66-junior');
  assert.equal(payload.car, 'alfa_giulietta_spider');
  assert.equal(payload.driver.guid, '76561198015862674');
  assert.equal(payload.laps, undefined, 'un ping ne porte aucune mesure');

  // Le pilote doit voir le résultat, sinon le diagnostic ne sert à rien.
  assert.ok(run.messages.some(m => /Connexion au site établie/.test(m)), 'message de succès en jeu');
});

test('le ping n\'est pas un tour : il est accepté et n\'écrit rien dans la base', async () => {
  const store = tempStore();
  const service = new TelemetryService(store);
  const result = await service.ingest({
    v: 1, script: 'GDSP-TELEMETRY 1.0', kind: 'ping', campaign: 'campagne-2026-11',
    track: 'ks_monza66-junior', car: 'alfa_giulietta_spider',
    driver: { guid: '76561198015862674', name: 'Assassin\'s Street' }
  });
  assert.equal(result.ok, true, 'un ping ne doit jamais être rejeté');
  assert.equal(result.ping, true);
  assert.equal(result.added, 0);
  assert.equal(store.data.lap.length, 0, 'aucune mesure inventée');
  assert.equal(store.data.session.length, 0, 'aucune session créée pour un ping');
});

// --- le script ne doit jamais rester silencieux ------------------------------

test('sans URL, le script le dit au lieu de se taire', () => {
  const { simulate } = require('./helpers/lua-harness');
  const run = simulate({ callInit: true });
  assert.equal(run.error, null);
  assert.equal(run.sent.length, 0);
  assert.ok(run.messages.some(m => /pas d'URL/.test(m)),
    'un script muet est indiscernable d\'un script qui ne tourne pas');
});

test('sans web.post, le script le dit et retentera', () => {
  const { simulate } = require('./helpers/lua-harness');
  const run = simulate({
    callInit: true, noWeb: true,
    config: { url: 'https://exemple.test/api/telemetry/push', token: 'j' }
  });
  assert.equal(run.error, null);
  assert.equal(run.sent.length, 0);
  assert.ok(run.messages.some(m => /transport indisponible/.test(m)));
});

test('un seul ping, même après plusieurs images', () => {
  const { simulate } = require('./helpers/lua-harness');
  // La boucle retente le ping tant qu'il n'a pas abouti : il ne doit pas
  // pour autant en envoyer un par image une fois qu'il a réussi.
  const run = simulate({
    callInit: true,
    config: { url: 'https://exemple.test/api/telemetry/push', token: 'j' },
    steps: [{ dt: 0.016 }, { dt: 0.016 }]
  });
  assert.equal(run.error, null);
  assert.equal(run.sent.length, 1, 'un seul ping, malgré les images');
  assert.ok(run.messages.some(m => /Connexion au site établie/.test(m)));
});

test('le script expose init ET __init__, sans double initialisation', () => {
  const { simulate } = require('./helpers/lua-harness');
  const run = simulate({
    callInit: true,
    config: { url: 'https://exemple.test/api/telemetry/push', token: 'j' }
  });
  assert.equal(run.error, null);
  // Un seul ping : si les deux noms d'init étaient appelés, il y en aurait deux.
  assert.equal(run.sent.length, 1);
});

test('drawUI affiche le diagnostic à l\'écran', () => {
  const { simulate } = require('./helpers/lua-harness');
  const run = simulate({
    callInit: true,
    config: { url: 'https://exemple.test/api/telemetry/push', token: 'j' },
    steps: [{ dt: 0.016 }]
  });
  assert.equal(run.error, null);
  // `drawUI` est le seul canal garanti pour un script en ligne : s'il ne dit
  // rien, on ne peut pas distinguer « script muet » de « script absent ».
  assert.ok(run.ui.length > 0, 'drawUI doit écrire à l\'écran');
  assert.ok(run.ui.some(l => /GDSP-TELEMETRY/.test(l)));
});

test('l\'URL injectée par le site n\'est pas effacée par une section absente', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Cas réel en ligne : la route /csp/telemetry.lua ajoute __GDSP_TELEMETRY__,
  // et le serveur ne déclare aucune section [SCRIPT_2] dans
  // csp_extra_options.ini. `ac.configValues` renvoie alors le layout par défaut
  // (url = '') : il ne doit pas écraser la valeur injectée.
  const run = simulate({
    callInit: true,
    injected: { url: 'https://site.test/api/telemetry/push', token: 'j' },
    config: { url: '', token: '', intervalSec: 0 }
  });
  assert.equal(run.error, null);
  assert.equal(run.sent.length, 1, 'l\'URL injectée doit suffire à envoyer');
  assert.ok(run.ui.some(l => /site\.test/.test(l)), 'drawUI montre l\'URL utilisée');
});

test('sans URL ni injection, le diagnostic dit d\'où vient le vide', () => {
  const { simulate } = require('./helpers/lua-harness');
  const run = simulate({ callInit: true, steps: [{ dt: 0.016 }] });
  assert.equal(run.error, null);
  assert.equal(run.sent.length, 0);
  assert.ok(run.ui.some(l => /url\(aucune\): MANQUANTE/.test(l)));
});

test('le script tel que servi en ligne démarre et envoie', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Texte exact du fichier + table injectée en fin de fichier, comme la route
  // /csp/telemetry.lua le construit. Ce test aurait attrapé le bug d'ordre :
  // la config était lue avant que la table n'existe.
  const run = simulate({ served: true, callInit: true, steps: [{ dt: 0.016 }] });
  assert.equal(run.error, null);
  assert.equal(run.sent.length, 1, 'le script servi doit envoyer son ping');
  // `sent` contient le corps POSTé, déjà sérialisé en JSON.
  const body = typeof run.sent[0] === 'string' ? JSON.parse(run.sent[0]) : run.sent[0];
  assert.equal(body.kind, 'ping');
  assert.ok(run.ui.some(l => /url\(injectée\)/.test(l)));
});

test('un callback qui ne vient jamais ne laisse pas le ping en attente', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Le POST part, aucune réponse n'arrive (proxy, pare-feu, requête avalée).
  // Sans délai, l'état restait « attente » pour toujours, sans un mot.
  const run = simulate({
    served: true, callInit: true, silentPost: true,
    steps: Array.from({ length: 60 }, () => ({ dt: 0.5 }))
  });
  assert.equal(run.error, null);
  assert.ok(run.ui.some(l => /essais=/.test(l)), 'le diagnostic montre les essais');
  assert.ok(run.messages.some(m => /pas de réponse/.test(m)),
    'un silence de 10 s doit être annoncé, pas subi');
});

test('la requête est retentée quand le callback n\'arrive pas', () => {
  const { simulate } = require('./helpers/lua-harness');
  const run = simulate({
    served: true, callInit: true, silentPost: true,
    steps: Array.from({ length: 60 }, () => ({ dt: 0.5 }))
  });
  assert.ok(run.sent.length >= 2, 'une tentative perdue doit être suivie d\'une autre');
});

test('sans identifiant Steam API, le guid configuré fait remonter les tours', () => {
  const { simulate, setCar } = require('./helpers/lua-harness');
  // L'API CSP n'expose aucun identifiant Steam (voir SDK, common/ac_state.lua ;
  // en jeu, les champs candidats LÈVENT même). Le guid vient de la
  // configuration — ?guid={SteamID} dans l'URL du script, injecté par le
  // site — et la mesure doit rester complète. Sans guid, les tours attendent
  // (test séparé) : le site les refuserait de toute façon.
  const run = simulate({
    served: true, callInit: true, noGuid: true,
    config: { guid: '76561198157550304' },
    steps: [
      { dt: 0.1 },
      (L) => setCar(L, 'splinePosition', 0.5),
      (L) => setCar(L, 'splinePosition', 0.98),
      (L) => setCar(L, 'lapCount', 2),
      (L) => setCar(L, 'splinePosition', 0.02),
      // le tour a consommé du carburant : la mesure doit survivre au guid absent
      (L) => setCar(L, 'fuel', 29.0),
      ...Array.from({ length: 20 }, () => ({ dt: 0.5 }))
    ]
  });
  assert.equal(run.error, null);
  const avecTours = run.sent.map(x => JSON.parse(x)).filter(b => Array.isArray(b.laps) && b.laps.length);
  assert.ok(avecTours.length > 0, 'un tour doit remonter avec le guid de la config');
  assert.equal(avecTours[0].driver.guid, '76561198157550304');
  const lap = avecTours[0].laps[0];
  assert.equal(lap.fuelUsedL, 1.5, 'la mesure reste complète');
  assert.equal(lap.lapMs, 75576, 'le temps au tour est celui de previousLapTimeMs');
  assert.ok(run.ui.some(l => /guid=76561198157550304 \(config\)/.test(l)), run.ui.join(' | '));
});

test('le diagnostic affiche la réponse réelle du site', () => {
  const { simulate } = require('./helpers/lua-harness');
  // 401 : le site répond, mais refuse le jeton. C'est une information qu'il
  // faut voir à l'écran, pas un état « en attente » indéfini.
  const run = simulate({ served: true, callInit: true, status: 401, steps: [{ dt: 0.2 }] });
  assert.equal(run.error, null);
  assert.ok(run.ui.some(l => /réponse: HTTP 401/.test(l)), run.ui.join(' | '));
  assert.ok(run.messages.some(m => / refuse/.test(m)));
});

test('la bannière reste affichée tant que le ping n\'a pas abouti', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Elle disparaissait après 20 s ; or un premier tour dure souvent plus.
  const run = simulate({
    served: true, callInit: true, silentPost: true,
    steps: Array.from({ length: 100 }, () => ({ dt: 0.5 }))
  });
  assert.ok(run.ui.length > 0, 'le diagnostic doit rester lisible après 20 s');
  assert.ok(run.ui.some(l => /réponse:/.test(l)), 'la réponse réelle doit être visible');
  assert.ok(run.ui.some(l => /^sonde:/.test(l)), 'la sonde GET doit être visible');
});

test('une erreur de transport est écrite à l\'écran, mot pour mot', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Message d'erreur réel (TLS, DNS, pare-feu) : c'est lui qui dira quoi
  // corriger. Le masquer derrière « attente » ne sert à personne.
  const run = simulate({
    served: true, callInit: true, failPost: () => true, steps: [{ dt: 0.5 }]
  });
  assert.equal(run.error, null);
  assert.ok(run.ui.some(l => /réponse: err=réseau indisponible/.test(l)), run.ui.join(' | '));
  assert.ok(run.messages.some(m => /envoi impossible/.test(m)));
});

test('la sonde GET distingue un blocage réseau d\'un refus du site', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Le POST ne répond pas, mais un GET sur la même origine répond : le réseau
  // va bien, c'est la route POST qui pose problème. Sans cette sonde, on ne
  // peut pas trancher.
  const run = simulate({
    served: true, callInit: true, silentPost: true, steps: [{ dt: 0.5 }, { dt: 0.5 }]
  });
  assert.equal(run.error, null);
  assert.ok(run.ui.some(l => /sonde: GET HTTP 200/.test(l)), run.ui.join(' | '));
  assert.ok(run.messages.some(m => /réseau/.test(m)));
});

// --- une base muette doit produire une erreur, jamais un silence ------------
// Constat de production : le GET /healthz répondait, mais le POST
// /api/telemetry/push ne renvoyait RIEN — ni statut, ni log. Cause : `pg`
// attend indéfiniment par défaut (connectionTimeoutMillis = 0) et la promesse
// d'ouverture ne se résolvait jamais.

test('le pool Postgres est borné dans le temps', () => {
  const { poolConfig } = require('../tools/telemetry/store');
  const cfg = poolConfig('postgres://user:pass@db.example.com:5432/telemetry');
  assert.ok(cfg.connectionTimeoutMillis > 0, 'connectionTimeoutMillis doit être borné');
  assert.ok(cfg.query_timeout > 0, 'query_timeout doit être borné');
  assert.ok(cfg.statement_timeout > 0, 'statement_timeout doit être borné');
  assert.deepStrictEqual(cfg.ssl, { rejectUnauthorized: false });
  const local = poolConfig('postgres://localhost:5432/telemetry');
  assert.strictEqual(local.ssl, false, 'localhost reste sans SSL');
});

test('une base muette rejette au bout du délai, pas jamais', async () => {
  const { createTelemetryService } = require('../tools/telemetry/api');
  // Un pool dont aucune requête ne répond : exactement le symptôme vu en jeu.
  const hungPool = { query: () => new Promise(() => {}) };
  await assert.rejects(
    createTelemetryService({
      databaseUrl: 'postgres://user:pass@db.example.com:5432/telemetry',
      pool: hungPool,
      openTimeoutMs: 25
    }),
    e => e.code === 'GDSP_TELEMETRY_TIMEOUT' && /sans réponse après 25 ms/.test(e.message)
  );
});

test('une base qui répond n\'est pas pénalisée par la borne', async () => {
  const { createTelemetryService } = require('../tools/telemetry/api');
  const store = {
    kind: 'test',
    init: async () => store,
    insert: async (t, row) => row,
    select: async () => [],
    update: async () => null,
    close: async () => {}
  };
  const svc = await createTelemetryService({ store, openTimeoutMs: 25 });
  assert.ok(svc, 'le service doit s\'ouvrir normalement');
});

test('HTTP : une base muette donne une réponse (503/500), jamais un silence', async t => {
  // Reproduction exacte du symptôme vu en jeu : le GET /healthz répond, mais
  // le POST /api/telemetry/push ne renvoyait RIEN. Un serveur TCP qui accepte
  // la connexion sans jamais parler, c'est une base « endormie ». Avant les
  // délais bornés, la requête restait pendante à vie.
  const net = require('node:net');
  const mute = net.createServer(socket => { /* accepté, jamais de réponse */ });
  mute.listen(0, '127.0.0.1');
  await once(mute, 'listening');
  const dbPort = mute.address().port;
  t.after(() => mute.close());

  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(r => reservation.close(r));

  const child = spawn(process.execPath, ['app.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      BACKEND_URL: 'http://127.0.0.1:1',
      LIVE_TIMING_ENABLED: '0',
      TELEMETRY_TOKEN: 'jeton-tel',
      ADMIN_PASSWORD: 'motdepasse-test',
      ADMIN_USERNAME: 'admin',
      TELEMETRY_DATABASE_URL: `postgres://gdsp:gdsp@127.0.0.1:${dbPort}/gdsp`,
      TELEMETRY_STORE_FILE: '/dev/null'
    }
  });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('démarrage trop long')), 15000);
    child.stdout.on('data', chunk => {
      if (String(chunk).includes('démarré')) { clearTimeout(timer); resolve(); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error('serveur arrêté ' + code)); });
  });

  const started = Date.now();
  const replied = await Promise.race([
    fetch(`http://127.0.0.1:${port}/api/telemetry/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telemetry-Token': 'jeton-tel' },
      body: JSON.stringify({
        kind: 'ping', v: 1, script: 'GDSP-TELEMETRY 1.0',
        track: 'ks_monza66-junior', car: 'alfa_giulietta_spider',
        driver: { guid: '76561198015862674', name: 'Test' }
      })
    }),
    new Promise((_, reject) => setTimeout(
      () => reject(new Error('AUCUNE RÉPONSE en 20 s — régression du silence')), 20000))
  ]);
  const elapsed = Date.now() - started;
  assert.ok([500, 503].includes(replied.status),
    `statut inattendu : ${replied.status} (après ${elapsed} ms)`);
  assert.ok(elapsed < 15000, `réponse trop lente : ${elapsed} ms`);
  const body = await replied.json();
  assert.ok(body.error && body.error.length > 0, 'le refus doit expliquer la cause');
});

// --- deux variantes de web.post, une seule doit livrer une réponse -----------

test('le POST « nu » porte le jeton dans l\'URL et se verrouille dès qu\'il répond', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Le GET de la sonde passe en jeu ; le POST habillé reste muet. Le mode
  // « nu » (aucun en-tête custom, jeton dans l'URL) a la même silhouette que
  // ce GET qui passe : c'est lui qu'on essaie en premier.
  const run = simulate({ served: true, callInit: true, steps: [{ dt: 0.5 }] });
  assert.equal(run.error, null);
  assert.ok(run.posts.length >= 1, 'un POST au moins est parti');
  assert.equal(run.posts[0].hasHeaders, false, 'premier essai sans en-têtes');
  assert.match(run.posts[0].url, /[?&]token=/, 'jeton dans l\'URL');
  assert.ok(run.ui.some(l => /mode: nu \(fixé\)/.test(l)), run.ui.join(' | '));
  assert.ok(run.ui.some(l => /réponse: HTTP 200/.test(l)));
});

test('sans réponse, le mode alterne : nu, puis en-têtes', () => {
  const { simulate } = require('./helpers/lua-harness');
  // 15 s simulées : essai 1 muet, watchdog à 10 s, essai 2 deux secondes
  // plus tard. Le mode de l'essai 2 doit être l'AUTRE variante.
  const run = simulate({
    served: true, callInit: true, silentPost: true,
    steps: Array.from({ length: 30 }, () => ({ dt: 0.5 }))
  });
  assert.equal(run.error, null);
  const modes = run.posts.map(p => (p.hasHeaders ? 'en-têtes' : 'nu'));
  assert.deepEqual(modes, ['nu', 'en-têtes'], `modes vus : ${modes.join(', ')}`);
  assert.ok(run.ui.some(l => /mode: en-têtes/.test(l)), run.ui.join(' | '));
});

test('une variante refusée par CSP bascule sur l\'autre dans le même essai', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Cette version de CSP refuse l'appel à 3 arguments : le repli doit être
  // immédiat (même essai), sans perdre l'envoi ni le compteur.
  const run = simulate({ served: true, callInit: true, rejectNu: true, steps: [{ dt: 0.5 }] });
  assert.equal(run.error, null);
  assert.ok(run.posts.some(p => p.hasHeaders === true), 'repli sur la variante en-têtes');
  assert.ok(run.ui.some(l => /mode: en-têtes \(fixé\)/.test(l)), run.ui.join(' | '));
  assert.ok(run.ui.some(l => /réponse: HTTP 200/.test(l)));
});

test('HTTP : le POST sans Content-Type JSON est accepté (mode nu de CSP)', async t => {
  // Le mode « nu » n'envoie AUCUN en-tête custom : le corps JSON arrive en
  // texte brut. La route doit le décoder elle-même au lieu de le rejeter.
  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(r => reservation.close(r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-tel-nu-'));
  const child = spawn(process.execPath, ['app.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      BACKEND_URL: 'http://127.0.0.1:1',
      LIVE_TIMING_ENABLED: '0',
      TELEMETRY_TOKEN: 'jeton-tel',
      ADMIN_PASSWORD: 'motdepasse-test',
      ADMIN_USERNAME: 'admin',
      TELEMETRY_DATABASE_URL: '',
      TELEMETRY_STORE_FILE: path.join(dir, 'store.json')
    }
  });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('démarrage trop long')), 15000);
    child.stdout.on('data', chunk => {
      if (String(chunk).includes('démarré')) { clearTimeout(timer); resolve(); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error('serveur arrêté ' + code)); });
  });
  const base = `http://127.0.0.1:${port}`;

  // 1. jeton dans l'URL (mode nu : aucun en-tête), corps en texte brut.
  const nu = await fetch(`${base}/api/telemetry/push?token=jeton-tel`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(pushPayload())
  });
  assert.equal(nu.status, 200, `statut inattendu : ${nu.status}`);
  const out = await nu.json();
  assert.equal(out.ok, true);
  assert.ok(out.added >= 1, 'les tours du corps texte doivent être enregistrés');

  // 2. corps vide → refus explicite, pas de crash.
  const vide = await fetch(`${base}/api/telemetry/push?token=jeton-tel`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: ''
  });
  assert.equal(vide.status, 400);
});

// --- le bug de production : champs qui LÈVENT sur les structures C ----------

test('champs refusés par la structure C : le POST part quand même', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Reproduction exacte du bug vu en jeu : `car` et `sim` sont des cdata
  // LuaJIT chez CSP, lire un champ inexistant LÈVE (une table Lua renvoie
  // nil). `sim.serverName` levait dans le ping AVANT web.post : le POST ne
  // partait jamais, le compteur d'essais montait seul et le mode restait
  // vide — le harnais, avec ses tables permissives, ne pouvait rien voir.
  const run = simulate({
    served: true, callInit: true, noAcApi: true,
    missingSim: ['serverName', 'trackID'],
    missingCar: ['driverGuid', 'driverSteamID', 'guid', 'steamID'],
    steps: [{ dt: 0.5 }, { dt: 0.5 }]
  });
  assert.equal(run.error, null);
  assert.ok(run.posts.length >= 1, 'le POST doit partir malgré les champs refusés');
  assert.ok(run.ui.some(l => /mode: nu/.test(l)), run.ui.join(' | '));
  assert.ok(run.ui.some(l => /réponse: HTTP 200/.test(l)), run.ui.join(' | '));
  assert.ok(run.ui.some(l => /champs refusés: .*serverName.*trackID/.test(l)), run.ui.join(' | '));
});

test('une erreur dans la boucle s\'affiche au lieu de tuer le script', () => {
  const { simulate } = require('./helpers/lua-harness');
  // On casse volontairement le ping : update doit ATTRAPER l'erreur et
  // l'afficher (« blocage: »), la bannière continue d'être dessinée. Avant,
  // une erreur dans la boucle tuait le script en silence — drawUI seul
  // survivait, sur un état figé qui ne disait rien de la cause.
  const run = simulate({
    served: true, callInit: true,
    beforeSteps: "script.ping = function() error('ping volontairement cassé') end",
    steps: [{ dt: 0.5 }, { dt: 0.5 }]
  });
  assert.equal(run.error, null, 'le harnais ne doit pas voir l\'erreur brute');
  assert.ok(run.ui.length > 0, 'la bannière doit rester dessinée');
  assert.ok(run.ui.some(l => /blocage: .*ping volontairement cassé/.test(l)), run.ui.join(' | '));
});

// --- guid et circuit par configuration : la chaîne complète des tours -------

test('config [SCRIPT_x] : track et guid passent quand sim/car refusent tout', () => {
  const { simulate, setCar } = require('./helpers/lua-harness');
  // En jeu (capture réelle) : OK au ping, mais aucun champ sim/car ne donne
  // le circuit ni le SteamID — le site refuserait les tours. La section
  // [SCRIPT_x] de csp_extra_options.ini (track = …, guid = {SteamID}) est la
  // source documentée : elle doit traverser jusqu'aux paquets.
  const run = simulate({
    served: true, callInit: true, noAcApi: true,
    config: { track: 'oesterreichring1979', guid: '76561198157550304' },
    missingSim: ['serverName', 'trackID', 'track'],
    missingCar: ['driverGuid', 'driverSteamID', 'guid', 'steamID'],
    steps: [
      0.1,
      (L) => setCar(L, 'fuel', 29.0),
      (L) => setCar(L, 'wheels', [
        { tyreWear: 0.986 }, { tyreWear: 0.986 }, { tyreWear: 0.985 }, { tyreWear: 0.985 }
      ]),
      0.1,
      (L) => setCar(L, 'lapCount', 2),
      0.1,
      ...Array.from({ length: 20 }, () => 0.1)
    ]
  });
  assert.equal(run.error, null);
  const payloads = run.sent.map(t => JSON.parse(t));
  const ping = payloads.find(p => p.kind === 'ping');
  assert.ok(ping, 'le ping est parti');
  assert.equal(ping.track, 'oesterreichring1979');
  assert.equal(ping.driver.guid, '76561198157550304');
  const lapPush = payloads.find(p => Array.isArray(p.laps) && p.laps.length);
  assert.ok(lapPush, 'le tour doit être envoyé avec guid et circuit de la config');
  assert.equal(lapPush.track, 'oesterreichring1979');
  assert.equal(lapPush.driver.guid, '76561198157550304');
  assert.ok(run.ui.some(l => /circuit: oesterreichring1979/.test(l)), run.ui.join(' | '));
  assert.ok(run.ui.some(l => /guid=76561198157550304 \(config\)/.test(l)), run.ui.join(' | '));
});

test('sans guid : les tours attendent et l\'écran dit quoi configurer', () => {
  const { simulate, setCar } = require('./helpers/lua-harness');
  // Le ping passe (OK), mais le site refuse les tours sans guid. Le script
  // ne doit pas les envoyer pour rien : il les garde et AFFICHE la raison —
  // sinon ce sont des tours qui disparaissent sans explication.
  const run = simulate({
    served: true, callInit: true, noGuid: true,
    steps: [
      0.1,
      (L) => setCar(L, 'fuel', 29.0),
      0.1,
      (L) => setCar(L, 'lapCount', 2),
      0.1,
      ...Array.from({ length: 20 }, () => 0.1)
    ]
  });
  assert.equal(run.error, null);
  const payloads = run.sent.map(t => JSON.parse(t));
  assert.ok(payloads.every(p => p.kind === 'ping'), 'aucun tour ne doit partir sans guid');
  assert.ok(run.ui.some(l => /envoi bloqué: guid absent/.test(l)), run.ui.join(' | '));
  assert.ok(run.messages.some(m => /envoi suspendu/.test(m)));
});

// --- le site confirme, le jeu affiche ---------------------------------------

test('le site confirme ce qu\'il a enregistré — et le jeu l\'affiche', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Réponse {added:1} : « tours=1 » doit compter les tours ENREGISTRÉS, pas
  // les envois. Et une confirmation visible doit apparaître une fois.
  const run = simulate({
    served: true, callInit: true,
    respond: { added: 1, duplicates: 0, skipped: 0 },
    steps: unTour()
  });
  assert.equal(run.error, null);
  assert.ok(run.messages.some(m => /enregistré/.test(m) && /visible sur \/telemetry/.test(m)),
    run.messages.join(' | '));
  assert.ok(run.ui.some(l => /tours=1/.test(l)), run.ui.join(' | '));
});

test('envoyé mais écarté : le jeu le dit au lieu de compter un tour fantôme', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Le site écarte un tour sans temps valide : s'il répond added:0, le
  // compteur ne doit PAS monter et l'écran doit expliquer.
  const run = simulate({
    served: true, callInit: true,
    respond: { added: 0, duplicates: 0, skipped: 1 },
    steps: unTour()
  });
  assert.equal(run.error, null);
  assert.ok(run.messages.some(m => /rien enregistré/.test(m)), run.messages.join(' | '));
  assert.ok(run.ui.some(l => /tours=0/.test(l)), run.ui.join(' | '));
});

test('la bannière réapparaît à chaque tour bouclé, avec le compteur brut', () => {
  const { simulate, setCar } = require('./helpers/lua-harness');
  // Les 20 premières secondes passées, la bannière disparaissait — donc au
  // moment de franchir la ligne (minute 2+), plus RIEN ne s'affichait. Elle
  // doit réapparaître 15 s après chaque tour, avec le compteur de la voiture :
  // s'il ne monte pas en passant la ligne, c'est la détection qui est en cause.
  const run = simulate({
    served: true, callInit: true,
    steps: [
      0.1,
      ...Array.from({ length: 30 }, () => 1),     // 30 s : fenêtre des 20 s dépassée
      (L) => setCar(L, 'lapCount', 2),            // la ligne est franchie à t≈30 s
      0.2,
      ...Array.from({ length: 10 }, () => 0.1)
    ]
  });
  assert.equal(run.error, null);
  assert.ok(run.ui.some(l => /compteur: 2/.test(l)),
    'le compteur brut doit s\'afficher au tour bouclé, après la fenêtre des 20 s');
  assert.ok(run.ui.some(l => /tours=1/.test(l)), 'le tour est enregistré');
});

// --- deux courses ne fusionnent plus -----------------------------------------

test('deux courses, même circuit : les tours de la seconde ne sont pas des doublons', async () => {
  const { TelemetryService } = require('../tools/telemetry/api');
  // Constaté en jeu : 3 tours enregistrés à la première course, puis « rien »
  // à la seconde — mêmes tours 1-2-3, même pilote, même voiture : la séance
  // fusionnait et tout était compté doublon. La clé de séance l'isole.
  const store = tempStore();
  const svc = new TelemetryService(store);
  const r1 = await svc.ingest({ ...pushPayload(), sessionKey: 'seance-A' });
  const r2 = await svc.ingest({ ...pushPayload(), sessionKey: 'seance-B' });
  assert.equal(r1.added, 3);
  assert.equal(r2.added, 3, 'une nouvelle séance repart de zéro');
  const rows = await svc.rows({});
  assert.equal(rows.length, 6);
});

test('un renvoi réseau reste un doublon dans la MÊME séance', async () => {
  const { TelemetryService } = require('../tools/telemetry/api');
  const store = tempStore();
  const svc = new TelemetryService(store);
  await svc.ingest({ ...pushPayload(), sessionKey: 'seance-A' });
  const retry = await svc.ingest({ ...pushPayload(), sessionKey: 'seance-A' });
  assert.equal(retry.added, 0);
  assert.equal(retry.duplicates, 3, 'le renvoi du même paquet ne double pas les tours');
});

test('sans clé de séance, le regroupement historique tient toujours', async () => {
  const { TelemetryService } = require('../tools/telemetry/api');
  const store = tempStore();
  const svc = new TelemetryService(store);
  await svc.ingest(pushPayload());
  const again = await svc.ingest(pushPayload());
  assert.equal(again.added, 0);
  assert.equal(again.duplicates, 3);
});

test('chaque exécution du script porte une clé de séance stable', () => {
  const { simulate } = require('./helpers/lua-harness');
  const run = simulate({ served: true, callInit: true, steps: unTour() });
  assert.equal(run.error, null);
  const payloads = run.sent.map(t => JSON.parse(t));
  assert.ok(payloads.length >= 2, 'ping puis tour');
  assert.ok(payloads.every(p => typeof p.sessionKey === 'string' && p.sessionKey.length >= 3));
  const keys = new Set(payloads.map(p => p.sessionKey));
  assert.equal(keys.size, 1, 'la clé ne change pas entre le ping et les tours');
});

test('car.id en fonction : on l\'appelle, jamais de « function: 0x… » en base', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Sur la version CSP testée, car.id est une fonction : la voiture
  // enregistrée était « function: 0x… » (visible sur /telemetry).
  const run = simulate({
    served: true, callInit: true, carIdIsFunction: true, steps: unTour()
  });
  assert.equal(run.error, null);
  const payloads = run.sent.map(t => JSON.parse(t));
  assert.ok(payloads.length >= 1);
  assert.ok(payloads.every(p => p.car === 'alfa_giulietta_spider'),
    'la voiture doit être lidentifiant réel, pas un pointeur : ' + JSON.stringify(payloads.map(p => p.car)));
});

test('la réponse du dernier envoi de tours s\'affiche aussi', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Le ping réussit (1er POST), l'envoi de tours échoue (2e) : c'est LUI qui
  // doit s'afficher — avant, « réponse: aucune » après un envoi de tours
  // faisait croire au silence.
  const run = simulate({
    served: true, callInit: true,
    failPost: (n) => n === 2,
    steps: unTour()
  });
  assert.equal(run.error, null);
  assert.ok(run.ui.some(l => /réponse: err=réseau indisponible/.test(l)), run.ui.join(' | '));
});

// --- rapport : matrice calculée, voitures non identifiées étiquetées ---------

test('le rapport calcule la matrice pilote × voiture (la route n\'en passait aucune)', async () => {
  // Avant : service.report() laissait matrix à null et la section affichait
  // « aucun pilote n'a roulé dans toutes les voitures » sans avoir essayé.
  const service = new TelemetryService(tempStore());
  await service.ingest(pushPayload());
  await service.ingest(pushPayload({ car: 'actk_lola_t290' }));
  const report = await service.report({});
  assert.ok(report.matrix, 'la matrice doit être calculée');
  assert.deepEqual(report.matrix.cars.sort(), ['actk_lola_t290', 'alfa_giulietta_spider']);
  assert.equal(report.matrix.driversCommon.length, 1, 'le même pilote a roulé les deux voitures');
  assert.match(report.files.html, /Delta moyen à pilote constant/);
  assert.match(report.files.markdown, /Matrice pilote × voiture/);
});

test('une voiture « function: 0x… » est étiquetée, pas présentée comme un modèle', async () => {
  const service = new TelemetryService(tempStore());
  // Séance du 13/11 (bug car.id) puis séance corrigée : même pilote, même
  // voiture réelle — le rapport ne doit pas les comparer comme deux voitures.
  await service.ingest(pushPayload({ car: 'function: 0xff', sessionKey: 'avant' }));
  await service.ingest(pushPayload({ car: 'actk_lola_t290', sessionKey: 'apres' }));
  const report = await service.report({});
  assert.match(report.files.html, /\(voiture non identifiée\)/);
  assert.match(report.files.csv, /\(voiture non identifiée\)/);
  assert.match(report.files.markdown, /\(voiture non identifiée\)/);
  assert.deepEqual(report.matrix.cars, ['actk_lola_t290'], 'seule la voiture identifiée est comparable');
  assert.equal(report.matrix.excludedUnidentified, 1);
  assert.match(report.files.html, /hors comparaison/);
  assert.ok(!report.files.html.includes('function: 0xff'), 'le pointeur Lua ne doit plus apparaître comme un nom de voiture');
});

test('une seule voiture identifiée : la matrice le dit au lieu d\'accuser les pilotes', async () => {
  const service = new TelemetryService(tempStore());
  await service.ingest(pushPayload());
  const report = await service.report({});
  assert.equal(report.matrix.cars.length, 1);
  assert.match(report.files.html, /Une seule voiture identifiée/);
});

// --- le circuit vient du JEU : ac.getTrackID (SDK CSP) -----------------------

test('le circuit vient de ac.getTrackID, même quand sim refuse tout', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Le SDK est formel : ac.StateSim n'a AUCUN champ circuit — sim.trackID et
  // sim.track levaient à chaque envoi (visibles dans « champs refusés »).
  // La vraie source est ac.getTrackID() : nom du dossier content/tracks.
  const run = simulate({
    served: true, callInit: true,
    api: { trackID: 'oesterreichring1979', layout: '', serverName: 'GDSP Test' },
    missingSim: ['serverName', 'trackID', 'track', 'trackId', 'trackLayout'],
    steps: [{ dt: 0.5 }, { dt: 0.5 }]
  });
  assert.equal(run.error, null);
  const payloads = run.sent.map(t => JSON.parse(t));
  assert.ok(payloads.length >= 1, 'le ping est parti');
  assert.ok(payloads.every(p => p.track === 'oesterreichring1979'),
    'tous les paquets portent le circuit lu dans le jeu : ' + JSON.stringify(payloads.map(p => p.track)));
  assert.ok(payloads.every(p => p.serverName === 'GDSP Test'), 'ac.getServerName aussi');
  assert.ok(run.ui.some(l => /circuit: oesterreichring1979/.test(l)), run.ui.join(' | '));
  assert.ok(!run.ui.some(l => /champs refusés: .*trackID/.test(l)),
    'sim.trackID n\'est même plus lu quand l\'API répond : plus de bruit');
});

test('l\'API du jeu gagne sur la config périmée', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Le point d'attention opérationnel : ?track= dans l'URL (ou la section
  // [SCRIPT_x]) devient STALE si le serveur change de circuit. Le jeu doit
  // gagner — sinon les tours d'une nouvelle piste s'enregistrent sous
  // l'ancienne.
  const run = simulate({
    served: true, callInit: true,
    config: { track: 'vieux_circuit' },
    api: { trackID: 'nouveau_circuit' },
    steps: [{ dt: 0.5 }, { dt: 0.5 }]
  });
  assert.equal(run.error, null);
  const payloads = run.sent.map(t => JSON.parse(t));
  assert.ok(payloads.length >= 1);
  assert.ok(payloads.every(p => p.track === 'nouveau_circuit'),
    JSON.stringify(payloads.map(p => p.track)));
});

test('les vrais noms de champs ac.StateSim passent dans le paquet', () => {
  const { simulate } = require('./helpers/lua-harness');
  // SDK : fuelConsumptionRate / tyreConsumptionRate (plage 0…1) et
  // raceSessionType (enum). Nos anciens noms (fuelRate, currentSessionType)
  // levaient — d'où des sessions sans contexte comparable.
  const run = simulate({
    served: true, callInit: true,
    sim: {
      fuelConsumptionRate: 1, tyreConsumptionRate: 1, raceSessionType: 3,
      ambientTemperature: 26, roadTemperature: 31
    },
    steps: unTour()
  });
  assert.equal(run.error, null);
  const payloads = run.sent.map(t => JSON.parse(t));
  const lapPush = payloads.find(p => Array.isArray(p.laps) && p.laps.length);
  assert.ok(lapPush, 'les tours sont partis');
  assert.equal(lapPush.sessionType, 'race', 'enum traduit par ac.SessionType');
  assert.equal(lapPush.fuelRate, 1);
  assert.equal(lapPush.tyreWearRate, 1);
  assert.equal(lapPush.airTempC, 26);
  assert.equal(lapPush.roadTempC, 31);
  assert.ok(lapPush.grip == null, 'plus de lecture trackGrip inventée');
});

// --- gestion des séances : corriger le circuit, supprimer un essai -----------

test('listSessions : compte tours et pilotes, la plus récente d\'abord', async () => {
  const service = new TelemetryService(tempStore());
  await service.ingest({ ...pushPayload(), sessionKey: 'A' });
  await service.ingest({ ...pushPayload(), sessionKey: 'B', car: 'actk_lola_t290' });
  const sessions = await service.listSessions();
  assert.equal(sessions.length, 2);
  for (const s of sessions) {
    assert.equal(s.laps, 3);
    assert.equal(s.drivers, 1);
    assert.equal(s.cars, 1);
    assert.ok(s.track);
  }
  // La plus récente d'abord : started_at décroissant.
  assert.ok(String(sessions[0].startedAt) >= String(sessions[1].startedAt));
});

test('listSessions trie aussi les dates PostgreSQL de type Date chronologiquement', async () => {
  const store = new FileStore(null);
  await store.insert('session', { started_at: new Date('2026-06-01T12:00:00Z'), track: 'juin' });
  await store.insert('session', { started_at: new Date('2026-10-01T12:00:00Z'), track: 'octobre' });
  const sessions = await new TelemetryService(store).listSessions();
  assert.deepEqual(sessions.map(session => session.track), ['octobre', 'juin']);
});

test('updateSession : corrige un circuit mal enregistré, champs nommés seulement', async () => {
  const service = new TelemetryService(tempStore());
  const r = await service.ingest({ ...pushPayload(), sessionKey: 'avant' });
  const id = r.sessionId;
  // Le cas réel : la config servait un circuit périmé avant la lecture jeu.
  const fixed = await service.updateSession(id, { track: 'shuto_revival_project_bo' });
  assert.equal(fixed.ok, true);
  assert.equal(fixed.session.track, 'shuto_revival_project_bo');
  // Les tours suivent : le site regroupe par le circuit de la séance.
  const rows = await service.rows({});
  assert.ok(rows.every(l => l.track === 'shuto_revival_project_bo'));
  // Un champ hors liste blanche ne passe pas (jamais de mise à jour sauvage).
  const sneaky = await service.updateSession(id, { started_at: '2000-01-01' });
  assert.equal(sneaky.ok, false, 'champ hors liste refusé');
  assert.equal((await service.updateSession(id, { track: '' })).ok, false, 'circuit vide refusé');
  assert.equal((await service.updateSession(999, { track: 'x' })).ok, false, 'séance inconnue');
});

test('deleteSession : supprime la séance ET ses tours, pas les autres', async () => {
  const service = new TelemetryService(tempStore());
  const a = await service.ingest({ ...pushPayload(), sessionKey: 'A' });
  const b = await service.ingest({ ...pushPayload(), sessionKey: 'B' });
  const del = await service.deleteSession(a.sessionId);
  assert.equal(del.ok, true);
  const rows = await service.rows({});
  assert.equal(rows.length, 3, 'il ne reste que la séance B');
  const sessions = await service.listSessions();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].id, b.sessionId);
  // Le cache mémoire ne doit pas ressusciter la séance supprimée.
  const again = await service.ingest({ ...pushPayload(), sessionKey: 'A' });
  const after = await service.listSessions();
  assert.equal(after.length, 2, 'une NOUVELLE séance A repart proprement');
  assert.notEqual(again.sessionId, a.sessionId);
  assert.equal((await service.deleteSession(999)).ok, false);
});

test('la ligne circuit dit SA source : jeu (ac.getTrackID) ou config', () => {
  const { simulate } = require('./helpers/lua-harness');
  // Diagnostic du « mauvais circuit » : la capture suivante dira immédiatement
  // si le nom vient du jeu ou d'une config périmée.
  const jeu = simulate({ served: true, callInit: true, steps: [{ dt: 0.5 }] });
  assert.equal(jeu.error, null);
  assert.ok(jeu.ui.some(l => /circuit: ks_monza66-junior \(jeu\)/.test(l)), jeu.ui.join(' | '));
  const config = simulate({
    served: true, callInit: true, noAcApi: true,
    config: { track: 'oesterreichring1979' },
    missingSim: ['trackID', 'track', 'trackId'],
    steps: [{ dt: 0.5 }]
  });
  assert.equal(config.error, null);
  assert.ok(config.ui.some(l => /circuit: oesterreichring1979 \(config\)/.test(l)), config.ui.join(' | '));
});

test('Filtre serveur : deux serveurs sur le même circuit restent séparés, sans inventer les noms absents', async () => {
  const service = new TelemetryService(tempStore());
  await service.ingest(pushPayload({serverName:'CM 1',sessionKey:'separate-cm-1'}));
  await service.ingest(pushPayload({serverName:'CM 2',sessionKey:'separate-cm-2',laps:[{lapNumber:1,lapMs:88000}]}));
  await service.ingest(pushPayload({serverName:'',sessionKey:'no-server-name',laps:[{lapNumber:1,lapMs:77000}]}));
  const catalog=await service.catalog();
  assert.deepEqual(catalog.servers,['CM 1','CM 2']);
  const first=await service.rows({serverName:'CM 1'});
  const second=await service.rows({serverName:'CM 2'});
  assert.equal(first.length,3);
  assert.equal(second.length,1);
  assert.ok(first.every(r=>r.server_name==='CM 1'));
  assert.equal(second[0].lap_ms,88000);
  assert.equal((await service.rows()).length,5);
  assert.equal((await service.summary({serverName:'CM 1'})).rows,3);
  assert.equal((await service.summary({serverName:'CM 2'})).rows,1);
});

test('Anciennes télémétries sans clé : ne pas réunir deux serveurs sur un même circuit', async () => {
  const service=new TelemetryService(tempStore());
  await service.ingest(pushPayload({serverName:'CM 1'}));
  await service.ingest(pushPayload({serverName:'CM 2'}));
  assert.equal((await service.listSessions()).length,2);
  assert.equal((await service.rows({serverName:'CM 1'})).length,3);
  assert.equal((await service.rows({serverName:'CM 2'})).length,3);
});
test('Le diagnostic visible indique si les quatre pneus sont lus et la variation au tour',()=>{
 const good=simulate({callInit:true,steps:unTour()});assert.equal(good.error,null);
 assert.ok(good.ui.some(s=>/pneus: LUS \(4 roues\)/.test(s)),good.ui.join(' | '));
 assert.ok(good.ui.some(s=>/dernier tour: variation positive mesurée/.test(s)),good.ui.join(' | '));
 const bad=simulate({callInit:true,car:{wheels:undefined},steps:[0.016]});assert.equal(bad.error,null);
 assert.ok(bad.ui.some(s=>/pneus: NON LUS/.test(s)),bad.ui.join(' | '));
});
test('La lecture essaie wear même si accéder à tyreWear lève une erreur CSP',()=>{
 const beforeSteps=`for i=1,4 do local w=car.wheels[i];w.tyreWear=nil;w.wear=1;setmetatable(w,{__index=function(_,k) if k=='tyreWear' then error('champ indisponible') end end}) end`;
 const result=simulate({callInit:true,beforeSteps,steps:[0.016]});assert.equal(result.error,null);
 assert.ok(result.ui.some(s=>/pneus: LUS \(4 roues\)/.test(s)),result.ui.join(' | '));
});
test('Une lecture des pneus sans diminution ne prétend pas mesurer une usure',()=>{
 const result=simulate({callInit:true,steps:[0.016,L=>setCar(L,'lapCount',2),0.016,...Array.from({length:60},()=>0.1)]});
 assert.equal(result.error,null);assert.ok(result.ui.some(s=>/pneus: LUS \(4 roues\).*aucune diminution exploitable/.test(s)),result.ui.join(' | '));
 const lap=JSON.parse(result.sent[0]).laps[0];assert.equal(lap.tyreWearPct,undefined);
});

test('pit-lane CSP : plateau 120 en zone seulement ; arrêt sur piste ignoré', () => {
  for(const inLane of [false,true]) {
    const run=simulate({steps:[0.016,
      (L)=>{setCar(L,'isInPitlane',inLane);setCar(L,'speedKmh',120);},
      ...Array.from({length:12},()=>0.5),
      (L)=>setCar(L,'speedKmh',0),...Array.from({length:10},()=>0.5),
      (L)=>{setCar(L,'isInPitlane',false);setCar(L,'speedKmh',130);},0.25,0.25,...unTour()]});
    assert.equal(run.error,null);
    const lap=run.sent.map(JSON.parse).find(p=>p.laps?.length)?.laps[0];
    assert.ok(lap);
    assert.equal(lap.pitLaneMs,inLane?6000:undefined);
  }
});
test('pit-lane CSP : position absente ne crée pas de mesure même avec plateau 80',()=>{
  const run=simulate({steps:[0.016,(L)=>setCar(L,'speedKmh',80),...Array.from({length:12},()=>0.5),
    (L)=>setCar(L,'speedKmh',0),...Array.from({length:10},()=>0.5),...unTour()]});
  assert.equal(run.error,null);
  assert.equal(run.sent.map(JSON.parse).find(p=>p.laps?.length)?.laps[0].pitLaneMs,undefined);
});
