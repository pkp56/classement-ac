'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { installOnBestDisk, rollbackOnDisk, markInstalledAnywhere, findInstalled, chooseRoot } = require('../tools/server-manager/mods/mod-disks');
const { listImports } = require('../tools/server-manager/mods/imports');
const { inventory } = require('../tools/server-manager/inventory');
const { prepareServerContent } = require('../tools/race-control-engine/content');
const { trackMap } = require('../tools/live-timing/track-map');
const { loadPitGeometry } = require('../tools/live-timing/pit-detection');

const GO = 1024 ** 3;
const put = async (file, text = 'x') => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, text); };
const read = file => fs.readFile(file, 'utf8');
const gone = p => fs.lstat(p).then(() => false, () => true);
const line = off => { const b = Buffer.alloc(16 + 80); b.writeInt32LE(7, 0); b.writeInt32LE(4, 4); [[0, 0], [100, 0], [100, 100], [0, 100]].forEach(([x, z], i) => { b.writeFloatLE(x + off, 16 + i * 20); b.writeFloatLE(z, 24 + i * 20); b.writeFloatLE(i * 100, 28 + i * 20); }); return b; };

// Trois « disques » : c (dossier principal), d et e. La place libre est simulée.
async function world(t, free = { c: 20, d: 50, e: 400, imports: 20 }) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'gdsp-disks-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  for (const d of ['c', 'd', 'e']) for (const k of ['cars', 'tracks']) await fs.mkdir(path.join(base, d, k), { recursive: true });
  const importRoot = path.join(base, 'imports'), backupRoot = path.join(base, 'backup');
  await fs.mkdir(backupRoot);
  const mod = async (folder, text) => {
    await put(path.join(importRoot, folder, 'tracks/watkins/data/surfaces.ini'), text);
    await put(path.join(importRoot, folder, 'tracks/watkins/models_gp.ini'));
    await put(path.join(importRoot, folder, 'tracks/watkins/ai/fast_lane.ai'), line(0));
    await put(path.join(importRoot, folder, 'tracks/watkins/ai/pit_lane.ai'), line(3));
  };
  await mod('pack', 'v1');
  const ctx = {
    importRoot, backupRoot, primary: path.join(base, 'c'), roots: [path.join(base, 'c'), path.join(base, 'd'), path.join(base, 'e'), path.join(base, 'absent')],
    measure: async dir => { const disk = path.relative(base, dir).split(path.sep)[0]; return { dev: disk, free: free[disk] * GO }; }
  };
  return { base, ctx, mod, at: (d, ...p) => path.join(base, d, 'tracks/watkins', ...p), go: extra => installOnBestDisk({ ...ctx, folder: 'pack', kind: 'tracks', id: 'watkins', ...extra }) };
}

test('nouveau mod : disque le plus libre, visible depuis le dossier principal et pour tout le site', async t => {
  const { base, ctx, at, go } = await world(t);
  const done = await go();
  assert.equal(done.linked, true);
  assert.equal(await read(at('e', 'data/surfaces.ini')), 'v1');
  assert.equal(await fs.realpath(at('c')), at('e'));
  assert.equal(await read(at('c', 'data/surfaces.ini')), 'v1', 'Assetto Corsa et CM passent par le dossier principal');
  // Même quand le disque E n'est connu que du catalogue des événements.
  const inv = await inventory(ctx.primary, '', [], ctx.roots);
  assert.deepEqual(inv.tracks, [{ id: 'watkins', layouts: ['gp'] }]);
  assert.deepEqual((await inventory(ctx.primary, path.join(base, 'e'), [], ctx.roots)).tracks, inv.tracks, 'pas de doublon');
  const report = await prepareServerContent({ sourceRoots: ctx.roots, serverRoot: path.join(base, 'server'), event: { track: 'watkins', layout: '', cars: [] } });
  assert.deepEqual([report.copied, report.missing], [1, []]);
  await assert.rejects(trackMap([ctx.primary], 'watkins', ''), /hors contenu/);
  assert.equal((await trackMap([ctx.primary], 'watkins', '', ctx.roots)).track, 'watkins');
  assert.equal((await trackMap([ctx.primary, path.join(base, 'e')], 'watkins', '', ctx.roots)).track, 'watkins');
  assert.equal((await loadPitGeometry([ctx.primary, path.join(base, 'e')], 'watkins', '', ctx.roots)).pit.length, 4);
});

test('disque principal le plus libre, ou à égalité : installation directe, sans lien', async t => {
  const { at, go } = await world(t, { c: 400, d: 50, e: 400, imports: 20 });
  assert.equal((await go()).linked, false);
  assert.equal((await fs.lstat(at('c'))).isSymbolicLink(), false);
  assert.ok(await gone(at('e')));
});

test('remplacement et retour arrière restent sur le disque du mod, le lien est gardé', async t => {
  const { ctx, mod, at, go } = await world(t);
  await go();
  await mod('maj', 'v2');
  const [maj] = (await markInstalledAnywhere(await listImports(ctx.importRoot), ctx)).filter(i => i.folder === 'maj');
  assert.equal(maj.items[0].installed, true);
  await assert.rejects(go({ folder: 'maj' }), /déjà installé/);
  ctx.measure = null;
  const done = await go({ folder: 'maj', replaceExisting: true });
  assert.equal(done.replaced, true);
  assert.equal(await read(at('c', 'data/surfaces.ini')), 'v2');
  await rollbackOnDisk({ ...ctx, historyId: done.history.id });
  assert.equal(await read(at('e', 'data/surfaces.ini')), 'v1');
  assert.equal(await fs.realpath(at('c')), at('e'));
});

test('mod déjà présent sur un autre disque : jamais installé en double', async t => {
  const { ctx, at, go } = await world(t);
  await put(at('d', 'data/surfaces.ini'), 'ancien');
  assert.equal(await findInstalled({ kind: 'tracks', id: 'watkins', ...ctx }), ctx.roots[1]);
  await assert.rejects(go(), /déjà installé/);
});

test('échecs : lien refusé, copie ratée, place insuffisante, rien ne traîne', async t => {
  const { base, ctx, at, go } = await world(t);
  const source = path.join(ctx.importRoot, 'pack/tracks/watkins/data/surfaces.ini');
  await assert.rejects(go({ symlink: async () => { throw Object.assign(Error('non'), { code: 'EPERM', syscall: 'symlink' }); } }), /refusé le lien.*rien n’a été installé/);
  assert.equal(await read(source), 'v1');
  // Le dossier d'arrivée disparaît au mauvais moment : le lien posé d'abord est retiré.
  await assert.rejects(go({ symlink: async (a, b, c) => { await fs.symlink(a, b, c); await fs.rm(path.join(base, 'e'), { recursive: true }); await fs.writeFile(path.join(base, 'e'), ''); } }));
  assert.ok(await gone(at('c')));
  assert.equal(await read(source), 'v1');
  await assert.rejects(chooseRoot({ kind: 'tracks', primary: ctx.primary, roots: ctx.roots.slice(0, 2), bytes: 60 * GO, sourceDir: ctx.importRoot, measure: ctx.measure }), /Pas assez de place : il faut 61,0 Go.*50,0 Go/);
});

test('lien cassé remplacé, lien vers un endroit inconnu laissé intact', async t => {
  const { base, mod, at, go } = await world(t);
  await fs.symlink(path.join(base, 'nulle-part'), at('c'), 'junction');
  await go();
  assert.equal(await fs.realpath(at('c')), at('e'));
  await fs.rm(at('c')); await fs.rm(at('e'), { recursive: true });
  await put(path.join(base, 'ailleurs/data/surfaces.ini'), 'perso');
  await fs.symlink(path.join(base, 'ailleurs'), at('c'), 'junction');
  await mod('pack', 'v2');
  await assert.rejects(go({ replaceExisting: true }), /endroit inconnu/);
  assert.equal(await read(path.join(base, 'ailleurs/data/surfaces.ini')), 'perso');
});
