'use strict';
// Remplacement d'un mod existant et retour arrière (v0.2, point 2).
// Ce qui est vérifié ici : l'ancienne version part en sauvegarde AVANT toute
// modification, avec une empreinte par fichier ; le retour arrière restaure
// exactement l'ancienne version ; rien n'est jamais détruit.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const modReplace = require('../tools/server-manager/mods/mod-replace');
const { makeWorld } = require('./helpers/mods-world');

async function makeCarTree(root, id, marker = 'version-1') {
  const dir = path.join(root, 'cars', id);
  await fs.mkdir(path.join(dir, 'ui'), { recursive: true });
  await fs.mkdir(path.join(dir, 'skins', 'gdsp_01'), { recursive: true });
  await fs.writeFile(path.join(dir, 'data.acd'), 'acd:' + marker);
  await fs.writeFile(path.join(dir, 'ui', 'ui_car.json'), '{"version":"' + marker + '"}');
  await fs.writeFile(path.join(dir, 'skins', 'gdsp_01', 'skins.dds'), 'dds:' + marker);
  return dir;
}

async function makeImport(world, folder, id, marker) {
  const importRoot = path.join(world.dataRoot, 'imports');
  const dir = path.join(importRoot, folder, 'cars', id);
  await fs.mkdir(path.join(dir, 'ui'), { recursive: true });
  await fs.writeFile(path.join(dir, 'data.acd'), 'acd:' + marker);
  await fs.writeFile(path.join(dir, 'ui', 'ui_car.json'), '{"version":"' + marker + '"}');
  return importRoot;
}

async function readTree(dir) {
  const out = {};
  async function walk(current, prefix = '') {
    for (const item of await fs.readdir(current, { withFileTypes: true })) {
      const rel = prefix ? prefix + '/' + item.name : item.name;
      if (item.isDirectory()) await walk(path.join(current, item.name), rel);
      else out[rel] = await fs.readFile(path.join(current, item.name), 'utf8');
    }
  }
  await walk(dir);
  return out;
}

const base = world => ({
  contentRoot: world.contentRoot,
  backupRoot: world.backupRoot,
  dataRoot: world.dataRoot
});

// --- Sauvegarde du mod existant --------------------------------------------

test('remplacer un mod sauvegarde l’ancienne version avant de la remplacer', async () => {
  const world = await makeWorld();
  await makeCarTree(world.contentRoot, 'ks_test', 'ancienne');
  const importRoot = await makeImport(world, 'pack', 'ks_test', 'nouvelle');

  const result = await modReplace.replace({ ...base(world), importRoot, folder: 'pack', kind: 'cars', id: 'ks_test' });
  assert.equal(result.replaced, true);
  assert.ok(result.backup.name);

  // Le contenu installé est bien la nouvelle version.
  const installed = await readTree(path.join(world.contentRoot, 'cars', 'ks_test'));
  assert.equal(installed['data.acd'], 'acd:nouvelle');

  // L'ancienne version dort dans le dossier de sauvegarde, hors du contenu.
  const backupDir = path.join(world.backupRoot, 'content', 'cars', result.backup.name);
  const saved = await readTree(path.join(backupDir, 'ks_test'));
  assert.equal(saved['data.acd'], 'acd:ancienne');
  assert.equal(saved['skins/gdsp_01/skins.dds'], 'dds:ancienne');
  assert.equal(path.relative(world.contentRoot, backupDir).startsWith('..'), true);
});

test('la sauvegarde d’un mod porte un manifeste avec une empreinte par fichier', async () => {
  const world = await makeWorld();
  await makeCarTree(world.contentRoot, 'ks_test', 'ancienne');
  const backup = await modReplace.backupMod({ ...base(world), kind: 'cars', id: 'ks_test', label: 'test' });
  const manifest = JSON.parse(await fs.readFile(path.join(backup.path, 'manifest.json'), 'utf8'));
  assert.equal(manifest.kind, 'cars');
  assert.equal(manifest.id, 'ks_test');
  assert.deepEqual(manifest.files.map(f => f.path).sort(), ['data.acd', 'skins/gdsp_01/skins.dds', 'ui/ui_car.json']);
  for (const file of manifest.files) {
    assert.match(file.sha256, /^[a-f0-9]{64}$/);
    assert.ok(file.size > 0);
  }
});

test('un remplacement sans dossier de sauvegarde est refusé', async () => {
  const world = await makeWorld();
  await makeCarTree(world.contentRoot, 'ks_test', 'ancienne');
  const importRoot = await makeImport(world, 'pack', 'ks_test', 'nouvelle');
  await assert.rejects(
    () => modReplace.replace({ contentRoot: world.contentRoot, backupRoot: '', dataRoot: world.dataRoot, importRoot, folder: 'pack', kind: 'cars', id: 'ks_test' }),
    /sauvegarde/
  );
  // Rien n'a bougé.
  assert.equal((await readTree(path.join(world.contentRoot, 'cars', 'ks_test')))['data.acd'], 'acd:ancienne');
});

test('un mod contenant un lien symbolique n’est pas sauvegardé', async (t) => {
  const world = await makeWorld();
  const dir = await makeCarTree(world.contentRoot, 'ks_test', 'ancienne');
  const dehors = path.join(world.base, 'ailleurs.txt');
  await fs.writeFile(dehors, 'hors du contenu');
  try {
    await fs.symlink(dehors, path.join(dir, 'lien'));
  } catch (error) {
    // Windows refuse les liens symboliques sans droit spécial : on le dit
    // plutôt que de faire passer un test vide.
    t.skip('liens symboliques indisponibles ici (' + error.code + ')');
    return;
  }
  await assert.rejects(
    () => modReplace.backupMod({ ...base(world), kind: 'cars', id: 'ks_test' }),
    /[Ll]ien symbolique/
  );
});

test('un dossier de sauvegarde situé dans le contenu est refusé', async () => {
  const world = await makeWorld();
  await makeCarTree(world.contentRoot, 'ks_test', 'ancienne');
  await assert.rejects(
    () => modReplace.backupMod({
      contentRoot: world.contentRoot,
      backupRoot: path.join(world.contentRoot, 'sauvegardes'),
      dataRoot: world.dataRoot, kind: 'cars', id: 'ks_test'
    }),
    /sauvegarde/
  );
});

// --- Retour arrière --------------------------------------------------------

test('le retour arrière restaure exactement l’ancienne version', async () => {
  const world = await makeWorld();
  await makeCarTree(world.contentRoot, 'ks_test', 'ancienne');
  const importRoot = await makeImport(world, 'pack', 'ks_test', 'nouvelle');
  const before = await readTree(path.join(world.contentRoot, 'cars', 'ks_test'));

  const replaced = await modReplace.replace({ ...base(world), importRoot, folder: 'pack', kind: 'cars', id: 'ks_test' });
  assert.equal((await readTree(path.join(world.contentRoot, 'cars', 'ks_test')))['data.acd'], 'acd:nouvelle');

  const rolled = await modReplace.rollback({ ...base(world), historyId: replaced.history.id });
  assert.equal(rolled.restored.id, 'ks_test');
  assert.deepEqual(await readTree(path.join(world.contentRoot, 'cars', 'ks_test')), before);
});

test('le retour arrière sauvegarde d’abord la version qu’il remplace', async () => {
  const world = await makeWorld();
  await makeCarTree(world.contentRoot, 'ks_test', 'ancienne');
  const importRoot = await makeImport(world, 'pack', 'ks_test', 'nouvelle');
  const replaced = await modReplace.replace({ ...base(world), importRoot, folder: 'pack', kind: 'cars', id: 'ks_test' });

  const rolled = await modReplace.rollback({ ...base(world), historyId: replaced.history.id });
  const safety = await readTree(path.join(world.backupRoot, 'content', 'cars', rolled.safetyBackup.name, 'ks_test'));
  assert.equal(safety['data.acd'], 'acd:nouvelle');
});

test('le retour arrière refuse une sauvegarde dont l’empreinte ne correspond plus', async () => {
  const world = await makeWorld();
  await makeCarTree(world.contentRoot, 'ks_test', 'ancienne');
  const importRoot = await makeImport(world, 'pack', 'ks_test', 'nouvelle');
  const replaced = await modReplace.replace({ ...base(world), importRoot, folder: 'pack', kind: 'cars', id: 'ks_test' });

  const backupFile = path.join(world.backupRoot, 'content', 'cars', replaced.backup.name, 'ks_test', 'data.acd');
  await fs.writeFile(backupFile, 'acd:corrompue');

  await assert.rejects(() => modReplace.rollback({ ...base(world), historyId: replaced.history.id }), /empreinte|corrompue/);
  // La version en place n'a pas été touchée.
  assert.equal((await readTree(path.join(world.contentRoot, 'cars', 'ks_test')))['data.acd'], 'acd:nouvelle');
});

test('le retour arrière refuse un identifiant d’historique inconnu', async () => {
  const world = await makeWorld();
  await makeCarTree(world.contentRoot, 'ks_test', 'ancienne');
  await assert.rejects(
    () => modReplace.rollback({ ...base(world), historyId: 'inconnu' }),
    /inconnu|introuvable/
  );
});

test('le retour arrière ne peut pas être rejoué deux fois', async () => {
  const world = await makeWorld();
  await makeCarTree(world.contentRoot, 'ks_test', 'ancienne');
  const importRoot = await makeImport(world, 'pack', 'ks_test', 'nouvelle');
  const replaced = await modReplace.replace({ ...base(world), importRoot, folder: 'pack', kind: 'cars', id: 'ks_test' });
  await modReplace.rollback({ ...base(world), historyId: replaced.history.id });
  await assert.rejects(
    () => modReplace.rollback({ ...base(world), historyId: replaced.history.id }),
    /déjà|rejou/
  );
});

// --- Historique ------------------------------------------------------------

test('l’historique liste les remplacements et leur état', async () => {
  const world = await makeWorld();
  await makeCarTree(world.contentRoot, 'ks_test', 'ancienne');
  const importRoot = await makeImport(world, 'pack', 'ks_test', 'nouvelle');
  const replaced = await modReplace.replace({ ...base(world), importRoot, folder: 'pack', kind: 'cars', id: 'ks_test' });

  let history = await modReplace.listHistory({ dataRoot: world.dataRoot });
  assert.equal(history.length, 1);
  assert.equal(history[0].id, replaced.history.id);
  assert.equal(history[0].kind, 'cars');
  assert.equal(history[0].id_module ?? history[0].modId, 'ks_test');
  assert.equal(history[0].status, 'remplacé');
  assert.equal(history[0].canRollback, true);

  await modReplace.rollback({ ...base(world), historyId: replaced.history.id });
  history = await modReplace.listHistory({ dataRoot: world.dataRoot });
  assert.equal(history[0].status, 'retour effectué');
  assert.equal(history[0].canRollback, false);
});

test('installer un mod absent ne crée aucune entrée d’historique', async () => {
  const world = await makeWorld();
  const importRoot = await makeImport(world, 'pack', 'ks_neuf', 'neuve');
  const result = await modReplace.replace({ ...base(world), importRoot, folder: 'pack', kind: 'cars', id: 'ks_neuf' });
  assert.equal(result.replaced, false);
  assert.equal(result.backup, null);
  assert.deepEqual(await modReplace.listHistory({ dataRoot: world.dataRoot }), []);
  assert.equal((await readTree(path.join(world.contentRoot, 'cars', 'ks_neuf')))['data.acd'], 'acd:neuve');
});

// --- Chemins ---------------------------------------------------------------

test('un identifiant ou un type de mod douteux est refusé', async () => {
  const world = await makeWorld();
  for (const [kind, id] of [['cars', '../evasion'], ['trucs', 'ks_test'], ['cars', ''], ['cars', 'a/b']]) {
    await assert.rejects(
      () => modReplace.backupMod({ ...base(world), kind, id }),
      /inconnu|invalide/,
      kind + '/' + id
    );
  }
});

// Jonction Windows : `content` et les sauvegardes sur deux disques. On simule
// le refus de rename entre volumes (EXDEV) que Windows renvoie alors.
async function withTwoDisks(world, fn) {
  const fsp = require('node:fs/promises');
  const original = fsp.rename;
  const disk = p => path.relative(world.base, path.resolve(p)).split(path.sep)[0];
  fsp.rename = async (from, to) => {
    if (disk(from) !== disk(to)) { const e = new Error('cross-device link not permitted'); e.code = 'EXDEV'; throw e; }
    return original(from, to);
  };
  try { return await fn(); } finally { fsp.rename = original; }
}

test('remplacer puis annuler fonctionne quand content et les sauvegardes sont sur deux disques', async () => {
  const world = await makeWorld();
  await makeCarTree(world.contentRoot, 'ks_deux_disques', 'ancienne');
  const importRoot = await makeImport(world, 'pack', 'ks_deux_disques', 'nouvelle');
  await withTwoDisks(world, async () => {
    const replaced = await modReplace.replace({ ...base(world), importRoot, folder: 'pack', kind: 'cars', id: 'ks_deux_disques' });
    assert.equal((await readTree(path.join(world.contentRoot, 'cars', 'ks_deux_disques')))['data.acd'], 'acd:nouvelle');
    await modReplace.rollback({ ...base(world), historyId: replaced.history.id });
  });
  const restored = await readTree(path.join(world.contentRoot, 'cars', 'ks_deux_disques'));
  assert.equal(restored['data.acd'], 'acd:ancienne');
  assert.equal(restored['skins/gdsp_01/skins.dds'], 'dds:ancienne');
});

test('une copie entre disques interrompue est retirée et la source reste intacte', async () => {
  const world = await makeWorld();
  const { moveDir } = require('../tools/server-manager/mods/imports');
  const source = await makeCarTree(world.contentRoot, 'ks_source', 'v1');
  const target = path.join(world.backupRoot, 'ks_source');
  const fsp = require('node:fs/promises');
  const cp = fsp.cp;
  fsp.cp = async (from, to, opts) => { await cp(from, to, opts); throw Object.assign(new Error('disque plein'), { code: 'ENOSPC' }); };
  try {
    await withTwoDisks(world, () => assert.rejects(() => moveDir(source, target), /disque plein/));
  } finally { fsp.cp = cp; }
  assert.equal(await fsp.lstat(target).catch(() => null), null);
  assert.equal((await readTree(source))['data.acd'], 'acd:v1');
});
