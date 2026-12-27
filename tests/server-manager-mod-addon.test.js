'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { extractImport, inspectImport } = require('../tools/server-manager/mods/imports');
const { addOnDisk, rollbackOnDisk } = require('../tools/server-manager/mods/mod-disks');
const { listHistory } = require('../tools/server-manager/mods/mod-replace');
const { makeWorld } = require('./helpers/mods-world');
const { makeZip } = require('./helpers/zip-helpers');

async function tree(dir) {
  const out = {};
  async function walk(at, prefix) {
    for (const e of await fs.readdir(at, { withFileTypes: true })) {
      if (e.isDirectory()) await walk(path.join(at, e.name), prefix + e.name + '/');
      else out[prefix + e.name] = await fs.readFile(path.join(at, e.name), 'utf8');
    }
  }
  await walk(dir, '');
  return out;
}
async function setup(files) {
  const w = await makeWorld(), importRoot = path.join(w.dataRoot, 'imports');
  await fs.mkdir(importRoot);
  const put = async (rel, data) => { const f = path.join(w.contentRoot, rel); await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, data); };
  for (const [rel, data] of Object.entries({
    'cars/lola/data.acd': 'acd', 'cars/lola/lola.kn5': 'k', 'cars/lola/skins/rouge/livery.png': 'ancien', 'cars/lola/skins/rouge/ui_skin.json': '{}',
    'tracks/glen/glen.kn5': 'k', 'tracks/glen/models_boot.ini': '[MODEL_0]\nFILE=glen.kn5', 'tracks/glen/ui/boot/ui_track.json': '{}'
  })) await put(rel, data);
  const zip = Object.entries(files).map(([name, data]) => ({ name, data }));
  await fs.writeFile(path.join(importRoot, 'pack.zip'), makeZip(zip));
  const out = await extractImport({ importRoot, file: 'pack.zip' });
  const args = { importRoot, primary: w.contentRoot, roots: [], backupRoot: w.backupRoot };
  return {
    w, importRoot, put, items: out.items,
    add: (target, n = 0) => addOnDisk({ ...args, folder: 'pack', source: out.items[n].source, target }),
    undo: historyId => rollbackOnDisk({ ...args, historyId }),
    car: () => tree(path.join(w.contentRoot, 'cars/lola')), track: () => tree(path.join(w.contentRoot, 'tracks/glen'))
  };
}
const brief = items => items.map(i => [i.kind, i.id, i.addon, (i.skins || []).map(s => s.dest)]);

test('skins : tous les emballages courants sont reconnus', async () => {
  const cases = [
    [{ 'content/cars/lola/skins/#12 Équipe/livery.png': 'x', 'content/cars/lola/skins/bleu/car.dds': 'x' }, [['cars', 'lola', 'skins', ['skins/#12 Équipe', 'skins/bleu']]]],
    [{ 'lola/skins/bleu/livery.png': 'x' }, [['cars', 'lola', 'skins', ['skins/bleu']]]],
    [{ 'skins/lola/bleu/livery.png': 'x' }, [['cars', 'lola', 'skins', ['skins/bleu']]]],
    [{ 'bleu/livery.png': 'x', 'vert/ui_skin.json': '{}' }, [['cars', '', 'skins', ['skins/bleu']], ['cars', '', 'skins', ['skins/vert']]]],
    [{ 'livery.png': 'x', 'body.dds': 'x' }, [['cars', '', 'skins', ['skins/pack']]]],
    [{ 'content/tracks/glen/skins/cm_skins/hiver/ui_track_skin.json': '{}' }, [['tracks', 'glen', 'skins', ['skins/cm_skins/hiver']]]],
    [{ 'hiver/ui_track_skin.json': '{"track":"glen"}', 'hiver/a.dds': 'x' }, [['tracks', 'glen', 'skins', ['skins/cm_skins/hiver']]]],
    // ui_car.json seul ne fait pas une voiture : la remplacer effacerait le modèle.
    [{ 'cars/lola/ui/ui_car.json': '{}', 'cars/lola/skins/bleu/livery.png': 'x' }, [['cars', 'lola', 'skins', ['skins/bleu']]]]
  ];
  for (const [files, expected] of cases) assert.deepEqual(brief((await setup(files)).items), expected, Object.keys(files)[0]);
  const full = await setup({ 'cars/neuve/data.acd': 'a', 'cars/neuve/skins/bleu/livery.png': 'x' });
  assert.deepEqual([full.items[0].valid, full.items[0].addon], [true, undefined], 'voiture complète : installation normale');
});

test('skin ajouté à une voiture, ancien fichier sauvegardé, puis annulé à l’identique', async () => {
  const s = await setup({ 'lola/skins/rouge/livery.png': 'nouveau', 'lola/skins/rouge/ui_skin.json': '{}', 'lola/skins/bleu/livery.png': 'bleu' });
  const before = await s.car();
  const out = await s.add('lola');
  assert.deepEqual([out.added, out.changed], [1, 1], 'un fichier identique n’est pas touché');
  assert.deepEqual(await s.car(), { ...before, 'skins/rouge/livery.png': 'nouveau', 'skins/bleu/livery.png': 'bleu' });
  assert.deepEqual((await inspectImport(s.importRoot, 'pack')).items, [], 'plus rien en attente');
  const [h] = await listHistory({ dataRoot: s.w.backupRoot });
  assert.deepEqual([h.type, h.modId, h.canRollback], ['ajout', 'lola', true]);
  await s.undo(h.id);
  assert.deepEqual(await s.car(), before);
  await assert.rejects(fs.stat(path.join(s.w.contentRoot, 'cars/lola/skins/bleu')), /ENOENT/, 'dossier vide retiré');
  await assert.rejects(s.undo(h.id), /déjà annulé/);
});

test('variante ajoutée au circuit, sans perdre les autres', async () => {
  const s = await setup({ 'tracks/glen/models_boot75.ini': '[MODEL_0]\nFILE=glen.kn5\n[MODEL_1]\nFILE=extra.kn5', 'tracks/glen/extra.kn5': 'e', 'tracks/glen/boot75/data/surfaces.ini': '' });
  assert.equal(s.items[0].addon, 'variante');
  const before = await s.track();
  await assert.rejects(s.add('lola'), /installé/);
  await s.add('glen');
  const after = await s.track();
  assert.equal(after['glen.kn5'], 'k');
  assert.ok(after['models_boot.ini'] && after['models_boot75.ini'] && after['extra.kn5']);
  await s.undo((await listHistory({ dataRoot: s.w.backupRoot }))[0].id);
  assert.deepEqual(await s.track(), before);
});

test('refus : cible absente, modèle manquant partout, fichier changé depuis, lien dans le mod', async () => {
  const skin = { 'bleu/livery.png': 'bleu' };
  let s = await setup(skin);
  await assert.rejects(s.add('inconnue'), /n’est pas installé/);
  await assert.rejects(s.add('../lola'), /introuvable/);
  await s.add('lola');
  await s.put('cars/lola/skins/bleu/livery.png', 'retouché');
  await assert.rejects(s.undo((await listHistory({ dataRoot: s.w.backupRoot }))[0].id), /a changé depuis/);
  assert.equal((await s.car())['skins/bleu/livery.png'], 'retouché');

  s = await setup({ 'tracks/glen/models_x.ini': 'FILE=absent.kn5' });
  const before = await s.track();
  await assert.rejects(s.add('glen'), /absent\.kn5 manque aussi/);
  assert.deepEqual(await s.track(), before);

  s = await setup(skin);
  const outside = path.join(s.w.base, 'ailleurs');
  await fs.mkdir(outside);
  await fs.symlink(outside, path.join(s.w.contentRoot, 'cars/lola/skins/bleu'), 'junction');
  await assert.rejects(s.add('lola'), /non sûr/);
  assert.deepEqual(await fs.readdir(outside), []);
});
