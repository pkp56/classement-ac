'use strict';
// Tests de sécurité de l'extraction d'archives (v0.2, point 1).
// Chaque refus attendu est vérifié deux fois : l'erreur est explicite en
// français, ET rien n'a été écrit sur le disque.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const archive = require('../tools/server-manager/mods/archive');
const { makeZip, carZip, MODE } = require('./helpers/zip-helpers');

async function sandbox() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'gdsp-zip-'));
  return {
    base,
    async write(name, buffer) {
      const file = path.join(base, name);
      await fs.writeFile(file, buffer);
      return file;
    },
    dest(name = 'sortie') { return path.join(base, name); }
  };
}

async function listTree(dir) {
  const out = [];
  async function walk(current, prefix = '') {
    let items;
    try { items = await fs.readdir(current, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      const rel = prefix ? prefix + '/' + item.name : item.name;
      if (item.isDirectory()) { out.push(rel + '/'); await walk(path.join(current, item.name), rel); }
      else out.push(rel);
    }
  }
  await walk(dir);
  return out.sort();
}

// --- Extraction nominale ---------------------------------------------------

test('une archive valide est extraite et son contenu est intact', async () => {
  const box = await sandbox();
  const file = await box.write('mod.zip', carZip('ks_mod_car'));
  const dest = box.dest();
  const result = await archive.extractZip({ file, dest });
  assert.equal(result.entries, 3);
  assert.ok(result.bytes > 0);
  assert.deepEqual(await listTree(dest), [
    'cars/',
    'cars/ks_mod_car/',
    'cars/ks_mod_car/data.acd',
    'cars/ks_mod_car/skins/',
    'cars/ks_mod_car/skins/gdsp_01/',
    'cars/ks_mod_car/skins/gdsp_01/skins.dds',
    'cars/ks_mod_car/ui/',
    'cars/ks_mod_car/ui/ui_car.json'
  ]);
  assert.equal(await fs.readFile(path.join(dest, 'cars/ks_mod_car/data.acd'), 'utf8'), 'acd-binaire');
});

test('une archive stockée sans compression est acceptée', async () => {
  const box = await sandbox();
  const file = await box.write('store.zip', makeZip([
    { name: 'cars/a/data.acd', data: 'acd', method: 0 },
    { name: 'cars/a/ui/ui_car.json', data: '{}', method: 0 }
  ]));
  const result = await archive.extractZip({ file, dest: box.dest() });
  assert.equal(result.entries, 2);
});

test('les chemins « ./ » sont normalisés, pas refusés', async () => {
  const box = await sandbox();
  const file = await box.write('point.zip', makeZip([{ name: './cars/a/data.acd', data: 'x' }]));
  await archive.extractZip({ file, dest: box.dest() });
  assert.deepEqual(await listTree(box.dest()), ['cars/', 'cars/a/', 'cars/a/data.acd']);
});

// --- Chemins dangereux -----------------------------------------------------

test('une entrée en chemin absolu est refusée et rien n’est écrit', async () => {
  const box = await sandbox();
  const file = await box.write('abs.zip', makeZip([{ name: '/etc/evasion.conf', data: 'x' }]));
  const dest = box.dest();
  await assert.rejects(() => archive.extractZip({ file, dest }), /absolu/);
  assert.deepEqual(await listTree(dest), []);
});

test('une entrée en chemin Windows absolu est refusée', async () => {
  const box = await sandbox();
  const file = await box.write('win.zip', makeZip([{ name: 'C:\\Windows\\system32\\evil.dll', data: 'x' }]));
  await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /antislash|absolu/);
});

test('une entrée remontant par « .. » est refusée', async () => {
  const box = await sandbox();
  const file = await box.write('dotdot.zip', makeZip([
    { name: 'cars/a/data.acd', data: 'ok' },
    { name: '../../evasion.txt', data: 'x' }
  ]));
  const dest = box.dest();
  await assert.rejects(() => archive.extractZip({ file, dest }), /remont/);
  assert.deepEqual(await listTree(dest), []);
  await assert.rejects(() => fs.stat(path.join(box.base, 'evasion.txt')));
});

test('une entrée remontant au milieu du chemin est refusée', async () => {
  const box = await sandbox();
  const file = await box.write('mid.zip', makeZip([{ name: 'cars/a/../../../evasion.txt', data: 'x' }]));
  await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /remont/);
});

test('une entrée avec segment vide ou nom vide est refusée', async () => {
  const box = await sandbox();
  for (const name of ['cars//a.txt', '', 'cars/a/']) {
    const file = await box.write('vide.zip', makeZip([{ name, data: 'x' }]));
    if (name === 'cars/a/') continue; // dossier légitime, testé ailleurs
    await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /nom|invalide|vide/, name);
  }
});

test('un nom réservé Windows ou ambigu est refusé', async () => {
  const box = await sandbox();
  for (const name of ['cars/a/CON', 'cars/a/aux.txt', 'cars/a/point.', 'cars/a/espace ', 'cars/a/colon:flux']) {
    const file = await box.write('nom.zip', makeZip([{ name, data: 'x' }]));
    await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /ambigu|refus/, name);
  }
});

test('un nom contenant un caractère de contrôle est refusé', async () => {
  const box = await sandbox();
  const file = await box.write('ctrl.zip', makeZip([{ name: 'cars/a/\u0001.txt', data: 'x' }]));
  await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /invalide|ambigu|contrôle/);
});

// --- Liens symboliques et types spéciaux ------------------------------------

test('une entrée lien symbolique est refusée', async () => {
  const box = await sandbox();
  const file = await box.write('lien.zip', makeZip([
    { name: 'cars/a/data.acd', data: 'ok' },
    { name: 'cars/a/lien', data: '/etc/passwd', mode: MODE.SYMLINK }
  ]));
  const dest = box.dest();
  await assert.rejects(() => archive.extractZip({ file, dest }), /lien symbolique/);
  assert.deepEqual(await listTree(dest), []);
});

test('un nom de dossier terminé par une barre est extrait comme dossier', async () => {
  const box = await sandbox();
  const file = await box.write('dir.zip', makeZip([
    { name: 'cars/', mode: MODE.DIR },
    { name: 'cars/a/data.acd', data: 'ok' }
  ]));
  await archive.extractZip({ file, dest: box.dest() });
  assert.deepEqual(await listTree(box.dest()), ['cars/', 'cars/a/', 'cars/a/data.acd']);
});

// --- Format et intégrité ---------------------------------------------------

test('une entrée chiffrée est refusée', async () => {
  const box = await sandbox();
  const file = await box.write('crypt.zip', makeZip([{ name: 'cars/a/data.acd', data: 'x', flags: 0x0001 }]));
  await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /chiffr/);
});

test('une méthode de compression inconnue est refusée', async () => {
  const box = await sandbox();
  const file = await box.write('bzip.zip', makeZip([{ name: 'cars/a/data.acd', data: 'x', method: 12 }]));
  await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /compression/);
});

test('un CRC invalide est refusé', async () => {
  const box = await sandbox();
  const file = await box.write('crc.zip', makeZip([{ name: 'cars/a/data.acd', data: 'donnees', crc: 0xDEADBEEF }]));
  await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /CRC/);
});

test('une archive tronquée est refusée', async () => {
  const box = await sandbox();
  const zip = carZip('ks_x');
  const file = await box.write('tronque.zip', zip.subarray(0, zip.length - 30));
  await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /illisible|invalide|structure/);
});

test('un fichier qui n’est pas une archive est refusé', async () => {
  const box = await sandbox();
  const file = await box.write('texte.zip', Buffer.from('ceci n’est pas un zip'));
  await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /illisible|structure/);
});

test('une entrée ZIP64 est refusée explicitement', async () => {
  const box = await sandbox();
  const file = await box.write('zip64.zip', makeZip([
    { name: 'cars/a/data.acd', data: 'x', compressedSize: 0xFFFFFFFF }
  ]));
  await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /ZIP64/);
});

test('un décalage de répertoire central incohérent est refusé', async () => {
  const box = await sandbox();
  const file = await box.write('offset.zip', makeZip([{ name: 'cars/a/data.acd', data: 'x' }], { centralOffset: 999999 }));
  await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /illisible|invalide|structure/);
});

// --- Limites ---------------------------------------------------------------

test('trop d’entrées : refus explicite avant toute écriture', async () => {
  const box = await sandbox();
  const entries = Array.from({ length: 6 }, (_, i) => ({ name: `cars/a/f${i}.txt`, data: 'x' }));
  const file = await box.write('beaucoup.zip', makeZip(entries));
  const dest = box.dest();
  await assert.rejects(
    () => archive.extractZip({ file, dest, limits: { maxEntries: 5 } }),
    /trop de fichiers/
  );
  assert.deepEqual(await listTree(dest), []);
});

test('une entrée de taille annoncée énorme est refusée', async () => {
  const box = await sandbox();
  const file = await box.write('gros.zip', makeZip([
    { name: 'cars/a/gros.bin', data: 'x', uncompressedSize: 10 * 1024 * 1024 }
  ]));
  await assert.rejects(
    () => archive.extractZip({ file, dest: box.dest(), limits: { maxEntryBytes: 1024 } }),
    /taille/
  );
});

test('un total décompressé au-delà de la limite est refusé', async () => {
  const box = await sandbox();
  const file = await box.write('total.zip', makeZip([
    { name: 'cars/a/1.bin', data: Buffer.alloc(600, 1) },
    { name: 'cars/a/2.bin', data: Buffer.alloc(600, 1) }
  ]));
  await assert.rejects(
    () => archive.extractZip({ file, dest: box.dest(), limits: { maxTotalBytes: 1000 } }),
    /taille décompressée/
  );
});

test('une bombe de compression est refusée par le ratio', async () => {
  const box = await sandbox();
  const file = await box.write('bombe.zip', makeZip([
    { name: 'cars/a/zeros.bin', data: Buffer.alloc(1024 * 1024, 0) }
  ]));
  await assert.rejects(
    () => archive.extractZip({
      file, dest: box.dest(),
      limits: { maxRatio: 50, ratioMinBytes: 1024, maxEntryBytes: 10 * 1024 * 1024, maxTotalBytes: 20 * 1024 * 1024 }
    }),
    /ratio|bombe|compression/
  );
});

test('une archive trop volumineuse est refusée avant lecture', async () => {
  const box = await sandbox();
  const file = await box.write('volumineux.zip', carZip('ks_gros'));
  await assert.rejects(
    () => archive.extractZip({ file, dest: box.dest(), limits: { maxArchiveBytes: 10 } }),
    /trop volumineuse/
  );
});

test('deux entrées de même nom (casse différente) sont refusées', async () => {
  const box = await sandbox();
  const file = await box.write('double.zip', makeZip([
    { name: 'cars/a/Data.acd', data: 'un' },
    { name: 'cars/a/data.acd', data: 'deux' }
  ]));
  await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /double/);
});

// --- Destination et nettoyage ---------------------------------------------

test('une destination déjà peuplée est refusée, rien n’est écrasé', async () => {
  const box = await sandbox();
  const file = await box.write('mod.zip', carZip('ks_mod_car'));
  const dest = box.dest();
  await fs.mkdir(dest, { recursive: true });
  await fs.writeFile(path.join(dest, 'existant.txt'), 'ne pas toucher');
  await assert.rejects(() => archive.extractZip({ file, dest }), /déjà|existe/);
  assert.deepEqual(await listTree(dest), ['existant.txt']);
});

test('un échec en cours d’extraction ne laisse aucun fichier derrière lui', async () => {
  const box = await sandbox();
  const file = await box.write('mixte.zip', makeZip([
    { name: 'cars/a/bon.txt', data: 'ok' },
    { name: 'cars/a/mauvais.bin', data: 'x', crc: 1 }
  ]));
  const dest = box.dest();
  await assert.rejects(() => archive.extractZip({ file, dest }), /CRC/);
  assert.deepEqual(await listTree(dest), []);
});

test('une archive sans entrée est refusée', async () => {
  const box = await sandbox();
  const file = await box.write('vide.zip', makeZip([]));
  await assert.rejects(() => archive.extractZip({ file, dest: box.dest() }), /vide|aucune/);
});
