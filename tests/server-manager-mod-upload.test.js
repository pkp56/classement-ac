'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const { mountModUploads, createUploads, archiveName, CHUNK_BYTES } = require('../tools/server-manager/mods/upload');
const mods = require('../tools/server-manager/mods/imports');
const { makeWorld } = require('./helpers/mods-world');
const { carZip } = require('./helpers/zip-helpers');

const FREE = async () => 100 * 1024 ** 3;
async function site(t, opts = {}) {
  const importRoot = path.join((await makeWorld()).dataRoot, 'imports');
  await fs.mkdir(importRoot);
  const app = express();
  app.use(express.json());
  mountModUploads(app, {
    verifyAdmin: async req => req.get('x-admin') === '1', writable: () => true, context: () => ({ importRoot }), exclusive: fn => fn(),
    onError: (res, e) => res.status(400).json({ error: e.message }), freeBytes: FREE, ...opts
  });
  const server = await new Promise(ok => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/server-manager/content/upload`;
  const url = q => base + '?' + new URLSearchParams(q);
  const call = async (u, init = {}) => { const r = await fetch(u, { ...init, headers: { 'x-admin': '1', ...init.headers } }); return { code: r.status, ...await r.json() }; };
  return {
    importRoot, url,
    status: q => call(url(q)),
    put: (q, offset, body, headers) => call(url({ ...q, offset }), { method: 'PUT', headers: { 'content-type': 'application/octet-stream', ...headers }, body }),
    finish: body => call(base + '/finish', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  };
}

test('envoi par morceaux, reprise au bon endroit, puis extraction', async t => {
  const s = await site(t), zip = carZip('ks_mod_car');
  const q = { name: 'Été 70 (v2).zip', size: zip.length, modified: 5 };
  assert.deepEqual(await s.status(q), { code: 200, file: 'Ete-70-v2.zip', offset: 0, exists: false, chunkBytes: CHUNK_BYTES });
  assert.equal((await s.put(q, 0, zip.subarray(0, 50))).offset, 50);
  // Un morceau rejoué ou en avance n'est pas écrit : le serveur redit où reprendre.
  assert.deepEqual(await s.put(q, 0, zip.subarray(0, 50)), { code: 200, offset: 50, resync: true });
  assert.equal((await s.put(q, 80, zip.subarray(80))).offset, 50);
  assert.equal((await s.status(q)).offset, 50);
  assert.match((await s.finish(q)).error, /incomplet/);
  assert.deepEqual(await mods.listArchives(s.importRoot), [], 'rien de visible avant la fin');
  assert.equal((await s.put(q, 50, zip.subarray(50))).offset, zip.length);
  assert.equal((await s.finish(q)).file, 'Ete-70-v2.zip');
  assert.deepEqual(await fs.readFile(path.join(s.importRoot, 'Ete-70-v2.zip')), zip);
  assert.equal((await mods.extractImport({ importRoot: s.importRoot, file: 'Ete-70-v2.zip' })).items[0].id, 'ks_mod_car');
});

test('une archive déjà présente n’est remplacée que sur demande', async t => {
  const s = await site(t), zip = carZip('ks_mod_car'), q = { name: 'pack.zip', size: zip.length, modified: 1 };
  await fs.writeFile(path.join(s.importRoot, 'pack.zip'), 'ancien');
  assert.equal((await s.status(q)).exists, true);
  await s.put(q, 0, zip);
  assert.match((await s.finish(q)).error, /déjà/);
  assert.equal(await fs.readFile(path.join(s.importRoot, 'pack.zip'), 'utf8'), 'ancien');
  assert.equal((await s.finish({ ...q, replace: true })).code, 200);
  assert.deepEqual(await fs.readFile(path.join(s.importRoot, 'pack.zip')), zip);
});

test('envois refusés : sans admin, pas un zip, trop gros, disque plein', async t => {
  const s = await site(t), q = { name: 'x.zip', size: 100 };
  assert.equal((await s.put(q, 0, Buffer.alloc(100), { 'x-admin': '0' })).code, 401);
  assert.match((await s.put(q, 0, Buffer.alloc(100))).error, /pas une archive/);
  assert.match((await s.put(q, 0, carZip('ks_mod_car'))).error, /invalide/, 'plus long que la taille annoncée');
  assert.match((await s.status({ name: 'x.tar', size: 100 })).error, /\.7z/);
  assert.match((await s.status({ name: 'x.rar', size: 100 })).error, /WinRAR est introuvable/);
  assert.match((await s.status({ name: 'x.part1.rar', size: 100 })).error, /plusieurs parties/);
  assert.match((await s.status({ name: 'x.zip', size: 4 * 1024 ** 3 })).error, /3 Go/);
  assert.deepEqual(await fs.readdir(s.importRoot), []);
  const plein = createUploads({ importRoot: s.importRoot, freeBytes: async () => 1024 });
  await assert.rejects(plein.status(q), /Pas assez de place/);
  const ferme = await site(t, { writable: () => false });
  assert.equal((await ferme.status(q)).code, 503);
});

test('noms nettoyés, sans sortir du dossier d’imports', () => {
  assert.equal(archiveName('..\\..\\Circuit d’Été.ZIP'), 'Circuit-d-Ete.zip');
  assert.equal(archiveName('../../etc/a.b.zip'), 'a-b.zip');
  assert.throws(() => archiveName('....zip'), /invalide/);
});

test('un envoi abandonné est effacé après 7 jours, un envoi récent est gardé', async t => {
  const s = await site(t);
  const vieux = '.gdsp-upload-' + 'a'.repeat(32) + '.part', recent = '.gdsp-upload-' + 'b'.repeat(32) + '.part';
  for (const f of [vieux, recent, 'autre.part']) await fs.writeFile(path.join(s.importRoot, f), 'x');
  const old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
  await fs.utimes(path.join(s.importRoot, vieux), old, old); await fs.utimes(path.join(s.importRoot, 'autre.part'), old, old);
  await s.status({ name: 'x.zip', size: 100 });
  assert.deepEqual((await fs.readdir(s.importRoot)).sort(), [recent, 'autre.part'].sort());
});

test('après installation, le dossier vide laissé par un mod n’empêche pas une nouvelle extraction', async t => {
  const s = await site(t);
  await fs.writeFile(path.join(s.importRoot, 'pack.zip'), carZip('ks_mod_car'));
  await fs.mkdir(path.join(s.importRoot, 'pack', 'cars'), { recursive: true });
  assert.equal((await mods.extractImport({ importRoot: s.importRoot, file: 'pack.zip' })).installable, true);
  await assert.rejects(mods.extractImport({ importRoot: s.importRoot, file: 'pack.zip' }), /existe déjà/);
});
