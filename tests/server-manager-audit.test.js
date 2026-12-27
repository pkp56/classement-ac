'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createAudit, actionFor, detailFor } = require('../tools/server-manager/audit');

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'gdsp-audit-'));

test('le journal conserve les actions, de la plus récente à la plus ancienne', async () => {
  const audit = createAudit({ dataRoot: await tmp() });
  await audit.write({ user: 'admin', action: 'restore', server: 'local1', ip: '127.0.0.1' });
  await audit.write({ user: 'admin', action: 'save', server: 'local2', detail: { changes: 2 } });
  const entries = await audit.read();
  assert.deepEqual(entries.map(e => e.action), ['save', 'restore']);
  assert.equal(entries[0].server, 'local2');
  assert.equal(entries[1].result, 'ok');
  assert.ok(entries[0].at);
});

test('le journal est vide mais lisible au premier démarrage, et la limite est bornée', async () => {
  const audit = createAudit({ dataRoot: await tmp() });
  assert.deepEqual(await audit.read(), []);
  for (let i = 0; i < 5; i++) await audit.write({ action: 'test-' + i });
  assert.equal((await audit.read({ limit: 2 })).length, 2);
  assert.equal((await audit.read({ limit: 100000 })).length, 5);
});

test('des écritures simultanées ne se mélangent pas', async () => {
  const audit = createAudit({ dataRoot: await tmp() });
  await Promise.all(Array.from({ length: 30 }, (_, i) => audit.write({ action: 'a' + i })));
  const entries = await audit.read({ limit: 1000 });
  assert.equal(entries.length, 30);
  assert.equal(new Set(entries.map(e => e.action)).size, 30);
});

test('les routes d’écriture sont nommées, les autres ignorées', () => {
  assert.equal(actionFor('POST', '/events'), 'event-save');
  assert.equal(actionFor('POST', '/servers/local2/stop'), 'stop');
  assert.equal(actionFor('POST', '/content/install'), 'mod-install');
  assert.equal(actionFor('POST', '/content/add'), 'mod-add');
  assert.equal(actionFor('POST', '/live-servers'), 'live-server');
  assert.equal(actionFor('DELETE', '/live-servers/ah-0a1b2c3d'), 'live-server-remove');
  assert.equal(actionFor('POST', '/servers/local1/race2/preview'), null);
  assert.equal(actionFor('POST', '/servers/local1/inconnu'), null);
});

test('le détail ne garde que des champs courts, jamais le contenu des fichiers', () => {
  const detail = detailFor({ name: 'Lola', track: 'monza', rules: { password: 'secret' }, welcome: '[SCRIPT_1]', password: 'x' }, 'event-save', { error: 'Circuit manquant.' });
  assert.deepEqual(detail, { name: 'Lola', track: 'monza', error: 'Circuit manquant.' });
  assert.doesNotMatch(JSON.stringify(detail), /secret|SCRIPT/);
  assert.deepEqual(detailFor({ folder: 'pack', kind: 'cars', id: 'ks_a', replace: true }, 'mod-install'), { folder: 'pack', kind: 'cars', id: 'ks_a', replace: true });
});
