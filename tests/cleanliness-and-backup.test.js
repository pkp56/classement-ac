'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const bcrypt = require('bcryptjs');
const { createCleanlinessAdvisoryStore, normalizeVerdict } = require('../tools/lib/cleanliness-advisory');

const root = path.resolve(__dirname, '..');

test('cleanliness-advisory : normalisation, dédoublonnage temporel et agrégation strictement consultative', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-clean-adv-'));
  const filePath = path.join(dir, 'advisory.json');
  let clock = 1700000000000;
  const store = createCleanlinessAdvisoryStore({ filePath, now: () => clock });

  assert.equal(store.record(null).ok, false);
  assert.equal(store.record({ status: 'fault', aggressor: 'Alice', victim: 'Alice' }).ok, false);

  const r1 = store.record({
    status: 'fault',
    aggressor: 'PiloteB\n',
    victim: 'PiloteA',
    reasonLabel: 'Choc arrière sans engagement',
    relSpeedKmh: 31.2,
    sessionTimeMs: 42000,
    track: 'spa',
    serverName: 'GDSP #1'
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.duplicate, false);

  // Même paire à +2 s : dédoublonné
  clock += 2000;
  const rDup = store.record({
    status: 'fault',
    aggressor: 'PiloteB',
    victim: 'PiloteA',
    sessionTimeMs: 43200,
    track: 'spa',
    serverName: 'GDSP #1'
  });
  assert.equal(rDup.ok, true);
  assert.equal(rDup.duplicate, true);

  // Incident partagé distinct
  clock += 20000;
  const rShared = store.record({
    status: 'both',
    aggressor: 'PiloteA',
    victim: 'PiloteC',
    sessionTimeMs: 65000,
    track: 'monza',
    serverName: 'GDSP #2'
  });
  assert.equal(rShared.ok, true);
  assert.equal(rShared.duplicate, false);

  const all = store.list();
  assert.equal(all.advisoryOnly, true);
  assert.equal(all.total, 2);
  assert.equal(all.drivers[0].driver, 'PiloteB');
  assert.equal(all.drivers[0].aggressorCount, 1);

  const spaOnly = store.list({ track: 'spa' });
  assert.equal(spaOnly.total, 1);

  // Faute présumée : gardée avec sa gravité, comptée à part
  clock += 20000;
  assert.equal(store.record({ status: 'fault', review: true, severity: 'medium', aggressor: 'PiloteD', victim: 'PiloteE', track: 'spa' }).ok, true);
  const last = store.list();
  assert.equal(last.items[0].review, true);
  assert.equal(last.items[0].severity, 'medium');
  assert.equal(normalizeVerdict({ aggressor: 'X', victim: 'Y', severity: '<b>' }).item.severity, '');
  const d = last.drivers.find(x => x.driver === 'PiloteD');
  assert.deepEqual([d.aggressorCount, d.reviewCount, d.totalContacts], [0, 1, 1]);

  // Persistance sur disque et relecture
  const reopened = createCleanlinessAdvisoryStore({ filePath, now: () => clock });
  assert.equal(reopened.list().total, 3);
  reopened.clear();
  assert.equal(reopened.list().total, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cleanliness-advisory : détail du contact, suite de la faute et retour en piste sans contact', () => {
  let clock = 1700000000000;
  const store = createCleanlinessAdvisoryStore({ now: () => clock });
  const hit = { status: 'fault', aggressor: 'A', victim: 'B', track: 'spa', serverName: 'S', sessionTimeMs: 60000 };
  store.record({ ...hit, contact: true, detail: { shape: 'side', lap: 3, spline: 0.5, speedA: 9999, speedB: null, offB: true, autre: '<b>' } });
  const [item] = store.list().items;
  assert.deepEqual(item.detail, { shape: 'side', lap: 3, spline: 0.5, speedA: 600, speedB: null, brakeA: null, brakeB: null, offA: false, offB: true });
  // La suite complète la bonne faute, sans créer de ligne.
  clock += 40000;
  assert.equal(store.record({ ...hit, kind: 'followup', outcome: 'returned', victimSlowSec: 5 }).matched, true);
  assert.equal(store.record({ ...hit, kind: 'followup', outcome: 'returned', aggressor: 'B', victim: 'A' }).matched, false);
  assert.equal(store.record({ ...hit, kind: 'followup', outcome: 'inconnue' }).ok, false);
  assert.equal(store.list().total, 1);
  assert.equal(store.list().items[0].outcome, 'returned');
  // Sans contact : à vérifier pour le revenant, rien pour l'autre.
  store.record({ ...hit, aggressor: 'C', victim: 'B', contact: false, review: true, sessionTimeMs: 90000 });
  const { drivers } = store.list();
  const row = name => drivers.find(d => d.driver === name);
  assert.deepEqual([row('C').reviewCount, row('C').totalContacts, row('B').totalContacts, row('A').returnedCount], [1, 0, 1, 1]);
  assert.equal(normalizeVerdict({ aggressor: 'X', victim: 'Y' }).item.contact, true);
});

test('cleanliness-advisory : signe de vie du script et second envoi tardif du même contact', () => {
  let clock = 1700000000000;
  const store = createCleanlinessAdvisoryStore({ now: () => clock });
  for (const driver of ['A', 'B', 'A']) store.record({ kind: 'ping', version: 'V1', driver, serverName: 'S', track: 'spa' });
  const { total, scripts } = store.list();
  assert.equal(total, 0, 'un signe de vie n’est pas un incident');
  assert.deepEqual([scripts.length, scripts[0].serverName, scripts[0].drivers], [1, 'S', ['B', 'A']]);
  const hit = { status: 'fault', aggressor: 'A', victim: 'B', track: 'spa', serverName: 'S', sessionTimeMs: 60000 };
  store.record(hit);
  clock += 45000;
  assert.equal(store.record({ ...hit, aggressor: 'B', victim: 'A', sessionTimeMs: 60400 }).duplicate, true);
  assert.equal(store.record({ ...hit, sessionTimeMs: 100000 }).duplicate, false);
});

test('Serveur HTTP : /api/cleanliness/push, /api/admin/cleanliness-advisory, /api/admin/security-status et /api/admin/full-backup', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-admin-sec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const excFile = path.join(dir, 'exclusions.json');
  fs.writeFileSync(excFile, JSON.stringify({ ids: { steam_hidden_1: true } }), 'utf8');
  const drvFile = path.join(dir, 'drivers.json');
  fs.writeFileSync(drvFile, JSON.stringify({ drivers: { alice: { name: 'Alice', nationality: 'FR' } } }), 'utf8');
  const layFile = path.join(dir, 'layout.json');
  fs.writeFileSync(layFile, JSON.stringify({ png: { tableThumbW: 90 }, pilots: { columns: 4 } }), 'utf8');
  const advFile = path.join(dir, 'cleanliness-advisory.json');

  // Petit serveur mock backend pour tester la sauvegarde complète en 1 clic sans PostgreSQL réel
  const mockBackend = require('node:http').createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/events') {
      res.end(JSON.stringify({ events: [{ slug: 'open-test', name: 'Open Test', kind: 'open' }] }));
    } else if (req.url === '/api/events/open-test') {
      res.end(JSON.stringify({ slug: 'open-test', name: 'Open Test', kind: 'open', data: { sessions: [{ type: 'RACE', results: [] }], penMap: {} } }));
    } else {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
    }
  });
  mockBackend.listen(0, '127.0.0.1');
  await once(mockBackend, 'listening');
  t.after(() => mockBackend.close());
  const backendPort = mockBackend.address().port;

  const sock = net.createServer();
  sock.listen(0, '127.0.0.1');
  await once(sock, 'listening');
  const port = sock.address().port;
  await new Promise(r => sock.close(r));

  const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
  const jwtSecret = 'test-jwt-secret-long-enough-for-hs256-signing-12345';
  const child = spawn(process.execPath, ['app.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      LIVE_TIMING_ENABLED: 'false',
      EVENTS_SOURCE: 'local',
      ADMIN_USERNAME: 'commissaire',
      ADMIN_PASSWORD: passwordHash,
      JWT_SECRET: jwtSecret,
      TELEMETRY_TOKEN: 'tel-secret-999',
      CLEANLINESS_TOKEN: 'clean-secret-123',
      CLEANLINESS_ADVISORY_FILE: advFile,
      GLOBAL_EXCLUSIONS_FILE: excFile,
      GLOBAL_DRIVERS_FILE: drvFile,
      LAYOUT_SETTINGS_FILE: layFile
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('démarrage trop long')), 15000);
    child.stdout.on('data', d => {
      if (String(d).includes('démarré')) { clearTimeout(timer); resolve(); }
    });
    child.on('exit', () => { clearTimeout(timer); reject(new Error('serveur arrêté')); });
  });

  const base = `http://127.0.0.1:${port}`;

  // 1. Le script Lua servi injecte l'URL /api/cleanliness/push
  const luaRes = await fetch(`${base}/csp/cleanliness.lua`);
  assert.equal(luaRes.status, 200);
  const luaText = await luaRes.text();
  assert.match(luaText, /__GDSP_CLEANLINESS_NET__/);
  assert.match(luaText, /\/api\/cleanliness\/push/);

  // 2. Push sans jeton ou avec TELEMETRY_TOKEN refusé (401), avec CLEANLINESS_TOKEN accepté
  assert.equal((await fetch(`${base}/api/cleanliness/push`, { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await fetch(`${base}/api/cleanliness/push`, { method: 'POST', headers: { 'X-Telemetry-Token': 'tel-secret-999' }, body: '{}' })).status, 401);
  const pushOk = await fetch(`${base}/api/cleanliness/push`, {
    method: 'POST',
    headers: { 'X-Cleanliness-Token': 'clean-secret-123' },
    body: JSON.stringify({ status: 'fault', aggressor: 'PiloteX', victim: 'PiloteY', reasonLabel: 'Freinage tardif', track: 'spa' })
  });
  assert.equal(pushOk.status, 200);
  assert.deepEqual(await pushOk.json(), { ok: true, duplicate: false, advisoryOnly: true });

  // 3. Accès admin non authentifié refusé sur advisory, security-status et full-backup
  assert.equal((await fetch(`${base}/api/admin/cleanliness-advisory`)).status, 401);
  assert.equal((await fetch(`${base}/api/admin/security-status`)).status, 401);
  assert.equal((await fetch(`${base}/api/admin/full-backup`)).status, 401);

  // 4. Connexion admin cookie + en-têtes RateLimit-*
  const loginRes = await fetch(`${base}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-GDSP-Session': 'cookie' },
    body: JSON.stringify({ username: 'commissaire', password: 'correct-horse-battery-staple' })
  });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.headers.get('ratelimit-limit'), '10');
  assert.equal(loginRes.headers.get('ratelimit-remaining'), '9');
  const cookie = loginRes.headers.get('set-cookie').split(';')[0];
  const { csrfToken } = await loginRes.json();

  // 5. Lecture du journal consultatif par le commissaire
  const advRes = await fetch(`${base}/api/admin/cleanliness-advisory`, { headers: { Cookie: cookie } });
  assert.equal(advRes.status, 200);
  const advJson = await advRes.json();
  assert.equal(advJson.advisoryOnly, true);
  assert.equal(advJson.total, 1);
  assert.equal(advJson.items[0].aggressor, 'PiloteX');

  // 6. Lecture du statut sécurité anti brute-force
  const secRes = await fetch(`${base}/api/admin/security-status`, { headers: { Cookie: cookie } });
  assert.equal(secRes.status, 200);
  const secJson = await secRes.json();
  assert.equal(secJson.maxAttempts, 10);
  assert.ok(secJson.recentEvents.some(e => e.event === 'login-success' && e.user === 'commissaire'));

  // 7. Suppression du journal consultatif protégée par CSRF
  const delRes = await fetch(`${base}/api/admin/cleanliness-advisory`, {
    method: 'DELETE',
    headers: { Cookie: cookie, 'X-GDSP-CSRF': csrfToken }
  });
  assert.equal(delRes.status, 200);

  // 8. Test de /api/admin/full-backup via un serveur en mode backend pointant sur mockBackend
  const sock2 = net.createServer();
  sock2.listen(0, '127.0.0.1');
  await once(sock2, 'listening');
  const port2 = sock2.address().port;
  await new Promise(r => sock2.close(r));

  const jwt = require('jsonwebtoken');
  const bearer = jwt.sign({ sub: 'commissaire', role: 'admin' }, jwtSecret, { algorithm: 'HS256', expiresIn: 3600 });
  const child2 = spawn(process.execPath, ['app.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port2),
      LIVE_TIMING_ENABLED: 'false',
      EVENTS_SOURCE: 'backend',
      BACKEND_URL: `http://127.0.0.1:${backendPort}`,
      JWT_SECRET: jwtSecret,
      CLEANLINESS_ADVISORY_FILE: advFile,
      GLOBAL_EXCLUSIONS_FILE: excFile,
      GLOBAL_DRIVERS_FILE: drvFile,
      LAYOUT_SETTINGS_FILE: layFile
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(() => child2.kill('SIGKILL'));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('démarrage trop long')), 15000);
    child2.stdout.on('data', d => {
      if (String(d).includes('démarré')) { clearTimeout(timer); resolve(); }
    });
    child2.on('exit', () => { clearTimeout(timer); reject(new Error('serveur arrêté')); });
  });

  const backupRes = await fetch(`http://127.0.0.1:${port2}/api/admin/full-backup`, {
    headers: { Authorization: `Bearer ${bearer}` }
  });
  assert.equal(backupRes.status, 200);
  assert.match(backupRes.headers.get('content-disposition') || '', /gdsp-sauvegarde-complete-/);
  const backupJson = await backupRes.json();
  assert.equal(backupJson.format, 'gdsp-full-backup-v1');
  assert.equal(backupJson.eventsCount, 1);
  assert.equal(backupJson.events[0].slug, 'open-test');
  assert.deepEqual(backupJson.globalExclusions, { ids: { steam_hidden_1: true } });
  assert.equal(backupJson.globalDrivers.alice.nationality, 'FR');assert.equal(backupJson.globalDrivers.alice.name, 'Alice');
  assert.deepEqual(backupJson.layoutSettings, { png: { podiumThumbW: 150, podiumThumbH: 80, tableThumbW: 90 }, pilots: { columns: 4, ratio: 2.4, padding: 14 }, site: { sheetCarW: 500, rankingThumbW: 140, entrantsThumbW: 128 } });
});
