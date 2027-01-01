'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { createKeyStore, publishedRaces, mountReplayAgent } = require('../tools/replay-agent');

const race = (date, over = {}) => ({ date, type: 'RACE', track: 'mid_ohio', raceStart: 1792610000.4, lastLap: 1792611600, pilots: ['A'], ...over });
const event = { slug: 'cup', name: 'Cup', sessions: [race('2026-12-08T22:30:00+01:00'), race('2026-12-08T21:55:00+01:00'), { date: '2026-12-08T21:00:00+01:00', type: 'QUALIFY' }, race('2026-12-01T21:55:00+01:00')] };

test('agent replays : numéros de manche et de course identiques au site', () => {
  const list = publishedRaces(event, new Set(['cup-m2-course-1.acreplay']));
  assert.deepEqual(list.map(r => [r.name, r.onSite]), [['cup-m1-course-1.acreplay', false], ['cup-m2-course-1.acreplay', true], ['cup-m2-course-2.acreplay', false]]);
  assert.equal(list[0].start, 1792610000); assert.equal(list[0].end, 1792611600);
  assert.equal(publishedRaces({ slug: 'x', name: 'X', sessions: [race('2026-12-01T21:55:00+01:00', { raceStart: null, lastLap: null })] })[0].start, null);
});

test('agent replays : clé dédiée, contrôle du fichier, pas d’écrasement', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-agent-')), dir = path.join(tmp, 'replays'), keyFile = path.join(tmp, 'key.json');
  let enabled = true, adminOk = false; const stored = [];
  const app = express();
  mountReplayAgent(app, { keys: createKeyStore(keyFile), getEvents: async () => [event], verifyAdmin: async () => adminOk, dir, maxBytes: 1000, videoDir: path.join(tmp, 'videos'), videoMaxBytes: 2000, uploadsEnabled: () => enabled, onStored: n => stored.push(n) });
  const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (method, url, headers = {}, body) => { const r = await fetch(base + url, { method, headers, body }); return { status: r.status, json: await r.json() }; };
  assert.equal((await call('POST', '/api/admin/replay-agent/key')).status, 401);
  adminOk = true;
  const { key } = (await call('POST', '/api/admin/replay-agent/key')).json;
  assert.match(key, /^[\w-]{43}$/); assert.ok(!fs.readFileSync(keyFile, 'utf8').includes(key), 'clé jamais stockée en clair');
  assert.equal((await call('GET', '/api/admin/replay-agent/key')).json.key, undefined);
  adminOk = false;
  const auth = { 'X-GDSP-Agent-Key': key };
  assert.equal((await call('GET', '/api/agent/races')).status, 401);
  assert.equal((await call('GET', '/api/agent/races', { 'X-GDSP-Agent-Key': 'x'.repeat(43) })).status, 401);
  assert.equal((await call('GET', '/api/agent/races', auth)).json.races.length, 3);
  const data = Buffer.from('replay'), sum = b => crypto.createHash('sha256').update(b).digest('hex');
  const put = (q, h = {}, body = data) => call('PUT', '/api/agent/replay?' + q, { ...auth, 'Content-Type': 'application/octet-stream', 'X-Content-SHA256': sum(body), ...h }, body);
  const good = 'slug=cup&round=2&course=1', file = path.join(dir, 'cup-m2-course-1.acreplay');
  assert.equal((await put('slug=../x&round=1&course=1')).status, 400);
  assert.equal((await put('slug=cup&round=9&course=1')).status, 404);
  assert.equal((await put(good, { 'X-Content-SHA256': sum('autre') })).status, 422);
  assert.deepEqual(fs.readdirSync(dir), [], 'aucun reste après un envoi abîmé');
  assert.equal((await put(good, {}, Buffer.alloc(1001))).status, 413);
  enabled = false; assert.equal((await put(good)).json.code, 'uploads-disabled'); enabled = true;
  assert.equal((await put(good)).status, 201); assert.equal(fs.readFileSync(file, 'utf8'), 'replay'); assert.deepEqual(stored, ['cup-m2-course-1.acreplay']);
  assert.equal((await put(good, {}, Buffer.from('neuf'))).json.code, 'exists'); assert.equal(fs.readFileSync(file, 'utf8'), 'replay');
  assert.equal((await put(good + '&replace=1', {}, Buffer.from('neuf'))).status, 201); assert.equal(fs.readFileSync(file, 'utf8'), 'neuf');
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from('ftypisom'), Buffer.alloc(1200)]);
  const putVideo = (q, body) => call('PUT', '/api/agent/video?' + q, { ...auth, 'X-Content-SHA256': sum(body) }, body);
  enabled = false;   // l'interrupteur des replays ne concerne pas les vidéos
  assert.equal((await putVideo(good, Buffer.from('pas une vidéo'))).status, 400); assert.deepEqual(fs.readdirSync(path.join(tmp, 'videos')), []);
  assert.equal((await putVideo(good, mp4)).json.name, 'cup-m2-course-1.mp4'); enabled = true;
  assert.equal((await putVideo(good, mp4)).json.code, 'exists');
  assert.equal((await call('PUT', '/api/agent/video?' + good, { 'X-Content-SHA256': sum(mp4) }, mp4)).status, 401);
  assert.deepEqual((await call('GET', '/api/agent/races', auth)).json.races.map(r => r.videoOnSite), [false, true, false]);
  adminOk = true; await call('DELETE', '/api/admin/replay-agent/key');
  assert.equal((await call('GET', '/api/agent/races', auth)).status, 401);
});
