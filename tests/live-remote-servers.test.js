'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { normalizeLiveSource, createRemoteServers, MAX_SERVERS } = require('../tools/live-timing/remote-servers');

const JOIN = 'acmanager://race/online/join?httpPort=28648&ip=5.135.137.138';
const dir = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-ah-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('Le lien « Join » est lu dans tous ses formats, quel que soit l’ordre des paramètres', () => {
  const want = 'http://5.135.137.138:28648';
  for (const link of [JOIN, JOIN.replace('&', '&amp;'), 'acmanager://race/online/join?ip=5.135.137.138&httpPort=28648',
    'https://acstuff.club/s/q:race/online/join?ip=5.135.137.138&httpPort=28648', '5.135.137.138:28648', want + '/INFO', ' ' + JOIN + '\n']) {
    assert.equal(normalizeLiveSource(link), want, link);
  }
  for (const bad of ['', 'ftp://x', 'acmanager://race/online/join?httpPort=28648', 'acmanager://race/online/join?ip=1.2.3.4&httpPort=abc', 'http://1.2.3.4:99999']) assert.equal(normalizeLiveSource(bad), null, bad);
});

test('La liste démarre, remplace et arrête les lectures, et survit à un redémarrage', t => {
  const file = path.join(dir(t), 'sub', 'live-servers.json'), log = [];
  const createSource = s => ({ start() { log.push('+' + s.url); return this; }, stop() { log.push('-' + s.url); }, snapshot: () => ({ url: s.url }) });
  const servers = createRemoteServers({ file, createSource });
  servers.start();
  const a = servers.save({ name: '  GDSP AH ', link: JOIN });
  assert.match(a.id, /^ah-[a-f0-9]{8}$/); assert.equal(a.name, 'GDSP AH');
  assert.throws(() => servers.save({ name: 'x', link: '5.135.137.138:28648' }), /déjà dans la liste/);
  assert.throws(() => servers.save({ link: 'acmanager://race/online/join?ip=1.2.3.4' }), /manque le port/);
  assert.throws(() => servers.save({ link: 'bonjour à tous' }), /non reconnu/);
  servers.save({ id: a.id, name: 'AH 2', link: JOIN }); // nom seul : la lecture continue
  assert.deepEqual(log, ['+http://5.135.137.138:28648']);
  servers.save({ id: a.id, name: 'AH 2', link: '1.2.3.4:8081' });
  assert.deepEqual(log.slice(1), ['-http://5.135.137.138:28648', '+http://1.2.3.4:8081']);
  const again = createRemoteServers({ file, createSource }); again.start();
  assert.deepEqual(again.list(), [{ id: a.id, name: 'AH 2', url: 'http://1.2.3.4:8081' }]);
  assert.deepEqual(again.snapshot(a.id), { url: 'http://1.2.3.4:8081' });
  for (let i = 1; i < MAX_SERVERS; i++) again.save({ link: '1.2.3.4:' + (9000 + i) });
  assert.throws(() => again.save({ link: '1.2.3.4:9999' }), /Pas plus de/);
  again.remove(a.id);
  assert.equal(again.snapshot(a.id), null); assert.throws(() => again.remove(a.id), /plus dans la liste/);
});

test('Une liste abîmée n’est pas écrasée', t => {
  const file = path.join(dir(t), 'live-servers.json');
  fs.writeFileSync(file, '{oups'); t.mock.method(console, 'error', () => {});
  const servers = createRemoteServers({ file, createSource: () => ({ start() { return this; }, stop() {} }) });
  assert.deepEqual(servers.list(), []);
  assert.throws(() => servers.save({ link: JOIN }), /illisible/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{oups');
});

test('Sur le site : ajout réservé à l’admin, visible au menu du Live, suivi après un changement d’événement', async t => {
  let track = 'ks_monza66';
  const ac = http.createServer((req, res) => {
    if (req.url === '/INFO') return res.end(JSON.stringify({ name: 'GDSP AH', track, clients: 1, maxclients: 20, timeleft: 600, session: 1, sessiontypes: [1, 2, 3] }));
    if (req.url === '/ENTRY') return res.end('<h2>Session: PRACTICE [Essai], TIME LEFT 10:00</h2><table><tr><th>ID</th><th>Driver</th><th>Car</th><th>Team</th><th>Ping</th><th>Laps</th><th>Last</th><th>Best</th><th>Total</th><th>Guid</th></tr><tr><td>0</td><td>Ana</td><td>lola</td><td></td><td>30</td><td>3</td><td>1:20:000</td><td>1:19:000</td><td>4:00:000</td><td></td></tr></table>');
    res.statusCode = 404; res.end();
  });
  ac.listen(0, '127.0.0.1'); await once(ac, 'listening'); t.after(() => ac.close());
  const free = http.createServer(); free.listen(0, '127.0.0.1'); await once(free, 'listening');
  const port = free.address().port; await new Promise(r => free.close(r));
  const child = spawn(process.execPath, ['app.js'], {
    cwd: path.resolve(__dirname, '..'), stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, PORT: String(port), ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'admin-test', EVENTS_SOURCE: 'local', JWT_SECRET: 'x'.repeat(40), RC_ENGINE_DIR: dir(t), LIVE_HTTP_SOURCES: '', LIVE_HTTP_INTERVAL_MS: '100', LIVE_HISTORY_FILE: 'off', LIVE_MIRROR_FILE: 'off', AC_LISTEN_PORT: '0' }
  });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('démarrage trop long')), 15000);
    child.stdout.on('data', d => { if (String(d).includes('démarré')) { clearTimeout(timer); resolve(); } });
    child.on('exit', code => reject(new Error('arrêt ' + code)));
  });
  const base = 'http://127.0.0.1:' + port, api = base + '/api/rc/live-servers';
  const link = 'acmanager://race/online/join?httpPort=' + ac.address().port + '&ip=127.0.0.1';
  const send = (url, method, headers, body) => fetch(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  assert.equal((await fetch(api)).status, 401);
  assert.equal((await send(api, 'POST', {}, { name: 'AH', link })).status, 401);
  const login = await (await send(base + '/api/admin/login', 'POST', {}, { username: 'admin', password: 'admin-test' })).json();
  const admin = { authorization: 'Bearer ' + login.token };
  const added = await send(api, 'POST', admin, { name: 'GDSP AH', link });
  assert.equal(added.status, 200);
  const id = (await added.json()).savedId;
  const menu = (await (await fetch(base + '/api/live/config')).json()).httpSources;
  assert.deepEqual(menu.map(s => [s.index, s.name, s.named]), [[id, 'GDSP AH', true]]);
  const until = async want => {
    for (let i = 0; i < 60; i++) {
      const snap = await (await fetch(base + '/api/live/status?source=' + id)).json();
      if (snap.server.track === want) return snap;
      await new Promise(r => setTimeout(r, 100));
    }
    assert.fail('circuit jamais lu : ' + want);
  };
  assert.equal((await until('ks_monza66')).cars[0].name, 'Ana');
  track = 'spa'; await until('spa');
  assert.notEqual((await (await fetch(base + '/api/live/status')).json()).status.mode, 'http-remote', 'la source automatique reste CM1');
  assert.equal((await send(api + '/' + id, 'DELETE', admin)).status, 200);
  assert.match((await (await fetch(base + '/api/live/status?source=' + id)).json()).status.error, /Source inconnue/);
});
