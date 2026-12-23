'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const content = require('../tools/server-manager/mods/imports');
const { markInstalledAnywhere } = require('../tools/server-manager/mods/mod-disks');
const { makeWorld } = require('./helpers/mods-world');

async function makeCar(root, id) {
  const dir = path.join(root, 'cars', id);
  await fs.mkdir(path.join(dir, 'ui'), { recursive: true });
  await fs.mkdir(path.join(dir, 'skins', 'gdsp_01'), { recursive: true });
  await fs.writeFile(path.join(dir, 'data.acd'), 'acd');
  await fs.writeFile(path.join(dir, 'ui', 'ui_car.json'), '{}');
  return dir;
}

async function makeTrack(root, id, layouts = ['gp']) {
  const dir = path.join(root, 'tracks', id);
  await fs.mkdir(dir, { recursive: true });
  for (const layout of layouts) await fs.writeFile(path.join(dir, `models_${layout}.ini`), '');
  return dir;
}
test('détecter un mod déposé dans imports/ (dossier structuré)', async () => {
  const world = await makeWorld();
  const importRoot = path.join(world.dataRoot, 'imports');
  const folder = path.join(importRoot, 'mon-mod');
  await makeCar(folder, 'ks_mod_car');
  const inspection = await content.inspectImport(importRoot, 'mon-mod');
  assert.equal(inspection.installable, true);
  assert.deepEqual(inspection.items.map(i => `${i.kind}/${i.id}`), ['cars/ks_mod_car']);
});

test('détecter un mod dont le dossier EST la voiture', async () => {
  const world = await makeWorld();
  const importRoot = path.join(world.dataRoot, 'imports');
  const dir = path.join(importRoot, 'ks_autre');
  await fs.mkdir(path.join(dir, 'ui'), { recursive: true });
  await fs.writeFile(path.join(dir, 'data.acd'), 'acd');
  await fs.writeFile(path.join(dir, 'ui', 'ui_car.json'), '{}');
  const inspection = await content.inspectImport(importRoot, 'ks_autre');
  assert.equal(inspection.installable, true);
  assert.equal(inspection.items[0].kind, 'cars');
  assert.equal(inspection.items[0].id, 'ks_autre');
});

test('un dossier vide ou arbitraire n’est pas installable', async () => {
  const world = await makeWorld();
  const importRoot = path.join(world.dataRoot, 'imports');
  await fs.mkdir(path.join(importRoot, 'vide'), { recursive: true });
  const inspection = await content.inspectImport(importRoot, 'vide');
  assert.equal(inspection.installable, false);
  assert.deepEqual(inspection.items, []);
});

test('installer déplace le mod dans content/ et refuse un doublon', async () => {
  const world = await makeWorld();
  const importRoot = path.join(world.dataRoot, 'imports');
  await makeCar(path.join(importRoot, 'pack'), 'ks_mod_car');

  const result = await content.install({ importRoot, contentRoot: world.contentRoot, folder: 'pack', kind: 'cars', id: 'ks_mod_car' });
  assert.equal(result.id, 'ks_mod_car');
  const stat = await fs.stat(path.join(world.contentRoot, 'cars', 'ks_mod_car', 'data.acd'));
  assert.ok(stat.isFile());

  await makeCar(path.join(importRoot, 'pack2'), 'ks_mod_car');
  await assert.rejects(
    () => content.install({ importRoot, contentRoot: world.contentRoot, folder: 'pack2', kind: 'cars', id: 'ks_mod_car' }),
    /déjà installé/
  );
});

test('un identifiant d’import invalide est refusé', async () => {
  const world = await makeWorld();
  const importRoot = path.join(world.dataRoot, 'imports');
  await fs.mkdir(importRoot, { recursive: true });
  await assert.rejects(() => content.inspectImport(importRoot, '../etc'), /invalide/);
});

// --- Extraction d'archives (v0.2) ------------------------------------------

const { makeZip, carZip } = require('./helpers/zip-helpers');

async function withArchive(world, name, buffer) {
  const importRoot = path.join(world.dataRoot, 'imports');
  await fs.mkdir(importRoot, { recursive: true });
  await fs.writeFile(path.join(importRoot, name), buffer);
  return importRoot;
}

test('extraire une archive .zip valide crée un dossier d’import exploitable', async () => {
  const world = await makeWorld();
  const importRoot = await withArchive(world, 'mon-mod.zip', carZip('ks_mod_car'));
  const result = await content.extractImport({ importRoot, file: 'mon-mod.zip' });
  assert.equal(result.folder, 'mon-mod');
  assert.deepEqual(result.items.map(i => `${i.kind}/${i.id}`), ['cars/ks_mod_car']);
  const inspection = await content.inspectImport(importRoot, 'mon-mod');
  assert.equal(inspection.installable, true);
  assert.equal(await fs.readFile(path.join(importRoot, 'mon-mod/cars/ks_mod_car/data.acd'), 'utf8'), 'acd-binaire');
});

test('un dossier d’enveloppe unique est traversé', async () => {
  const world = await makeWorld();
  const zip = makeZip([
    { name: 'enveloppe/cars/ks_boite/ui/ui_car.json', data: '{}' },
    { name: 'enveloppe/cars/ks_boite/data.acd', data: 'acd' }
  ]);
  const importRoot = await withArchive(world, 'boite.zip', zip);
  const result = await content.extractImport({ importRoot, file: 'boite.zip' });
  assert.deepEqual(result.items.map(i => `${i.kind}/${i.id}`), ['cars/ks_boite']);
  assert.deepEqual((await fs.readdir(importRoot)).sort(), ['boite', 'boite.zip']);
});

test('une archive sans structure AC est refusée et ne laisse rien derrière elle', async () => {
  const world = await makeWorld();
  const zip = makeZip([{ name: 'documents/notes.txt', data: 'rien à voir' }]);
  const importRoot = await withArchive(world, 'notes.zip', zip);
  await assert.rejects(() => content.extractImport({ importRoot, file: 'notes.zip' }), /Structure de mod invalide/);
  assert.deepEqual(await fs.readdir(importRoot), ['notes.zip']);
});

test('une archive malveillante est refusée et l’archive reste intacte', async () => {
  const world = await makeWorld();
  const zip = makeZip([
    { name: 'cars/ks_bon/data.acd', data: 'acd' },
    { name: '../../evasion.txt', data: 'evasion' }
  ]);
  const importRoot = await withArchive(world, 'piege.zip', zip);
  await assert.rejects(() => content.extractImport({ importRoot, file: 'piege.zip' }), /remont/);
  assert.deepEqual(await fs.readdir(importRoot), ['piege.zip']);
  await assert.rejects(() => fs.stat(path.join(world.base, 'evasion.txt')));
});

test('extraire une seconde archive portant le même nom de dossier est refusé', async () => {
  const world = await makeWorld();
  const importRoot = await withArchive(world, 'doublon.zip', carZip('ks_un'));
  await content.extractImport({ importRoot, file: 'doublon.zip' });
  await fs.writeFile(path.join(importRoot, 'doublon.zip'), carZip('ks_deux'));
  await assert.rejects(() => content.extractImport({ importRoot, file: 'doublon.zip' }), /existe déjà/);
});

test('une archive .7z est refusée avec un message explicite', async () => {
  const world = await makeWorld();
  const importRoot = await withArchive(world, 'mod.7z', Buffer.from('7z'));
  await assert.rejects(() => content.extractImport({ importRoot, file: 'mod.7z' }), /non prise en charge/);
  assert.deepEqual(await fs.readdir(importRoot), ['mod.7z']);
});

test('un nom d’archive douteux est refusé avant toute lecture', async () => {
  const world = await makeWorld();
  const importRoot = await withArchive(world, 'ok.zip', carZip('ks_ok'));
  for (const file of ['../ok.zip', '/etc/ok.zip', 'mon mod.zip', '.cache.zip']) {
    await assert.rejects(() => content.extractImport({ importRoot, file }), /invalide|non prise en charge|introuvable/, file);
  }
});

test('listArchives distingue les zip des formats non pris en charge', async () => {
  const world = await makeWorld();
  const importRoot = await withArchive(world, 'bon.zip', carZip('ks_bon'));
  await fs.writeFile(path.join(importRoot, 'mauvais.7z'), '7z');
  await fs.mkdir(path.join(importRoot, 'dossier'), { recursive: true });
  const archives = await content.listArchives(importRoot);
  assert.deepEqual(archives.map(a => [a.file, a.supported]), [['bon.zip', true], ['mauvais.7z', false]]);
});

test('un identifiant de mod avec des points est accepté, pas un dossier d’import pointé', async () => {
  const world = await makeWorld();
  const importRoot = path.join(world.dataRoot, 'imports');
  await makeCar(path.join(importRoot, 'pack'), 'rss_formula_hybrid_2023.v2');
  const inspection = await content.inspectImport(importRoot, 'pack');
  assert.deepEqual(inspection.items.map(i => i.id), ['rss_formula_hybrid_2023.v2']);
  await content.install({ importRoot, contentRoot: world.contentRoot, folder: 'pack', kind: 'cars', id: 'rss_formula_hybrid_2023.v2' });
  await assert.rejects(() => content.inspectImport(importRoot, 'pack.v2'), /invalide/);
  for (const bad of ['..', '.cache', 'a..b', 'fin.']) assert.equal(content.VALID_ID.test(bad), false, bad);
});

test('un élément déjà présent dans content/ est signalé avant de proposer Installer', async () => {
  const world = await makeWorld();
  const importRoot = path.join(world.dataRoot, 'imports'), contentRoot = path.join(world.dataRoot, 'content-test');
  await makeCar(path.join(importRoot, 'pack'), 'deja_la');
  await makeCar(path.join(importRoot, 'pack'), 'nouvelle');
  await makeCar(contentRoot, 'deja_la');
  const [pack] = await markInstalledAnywhere(await content.listImports(importRoot), { primary: contentRoot, roots: [] });
  assert.deepEqual(pack.items.map(i => [i.id, i.installed]), [['deja_la', true], ['nouvelle', false]]);
  const [sans] = await markInstalledAnywhere(await content.listImports(importRoot), { primary: '', roots: [] });
  assert.ok(sans.items.every(i => i.installed === false));
});
