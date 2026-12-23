'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { buildModZip, detectOfficialKunosContent, locateModDir, readModVersion } = require('../tools/server-manager/mods/mod-zip');

// Petit lecteur ZIP minimal pour vérifier les entrées d'une archive créée par buildModZip
function parseZipEntries(buf) {
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocdOffset = i; break; }
  }
  assert.ok(eocdOffset >= 0, 'EOCD ZIP trouvé');
  const count = buf.readUInt16LE(eocdOffset + 10);
  const centralOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = [];
  let pos = centralOffset;
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50);
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compBuf = buf.subarray(dataStart, dataStart + compSize);
    const content = method === 0 ? compBuf : zlib.inflateRawSync(compBuf);
    assert.equal(content.length, uncompSize);
    entries.push({ name, method, content });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

test('archive d’un mod : contenu relisible sous content/cars, version lue, contenu Kunos reconnu', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gdsp-mod-zip-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const roots = [path.join(dir, 'absent'), path.join(dir, 'content')];
  const carDir = path.join(roots[1], 'cars', 'renault_11_gr.a');
  const skin = '[CAR_0]\nDRIVERNAME=Karl\n'.repeat(10);
  await fs.mkdir(path.join(carDir, 'ui'), { recursive: true });
  await fs.mkdir(path.join(carDir, 'skins', '59 brumos'), { recursive: true });
  await fs.writeFile(path.join(carDir, 'ui', 'ui_car.json'), JSON.stringify({ author: 'OneWeek', version: '1.2' }));
  await fs.writeFile(path.join(carDir, 'r11.kn5'), 'KN5BINARYDATA');
  await fs.writeFile(path.join(carDir, 'skins', '59 brumos', 'skin.ini'), skin);
  const officialDir = path.join(roots[1], 'cars', 'voiture_dlc');
  await fs.mkdir(path.join(officialDir, 'ui'), { recursive: true });
  await fs.writeFile(path.join(officialDir, 'ui', 'ui_car.json'), JSON.stringify({ author: 'Kunos Simulazioni' }));

  const found = await locateModDir('car', 'renault_11_gr.a', roots);
  assert.equal(await fs.realpath(found), await fs.realpath(carDir));
  for (const bad of ['../cars', 'a/b', '..', 'inconnue']) assert.equal(await locateModDir('car', bad, roots), null, bad);
  assert.equal(await readModVersion('car', carDir), '1.2');
  assert.equal(await detectOfficialKunosContent('car', 'renault_11_gr.a', carDir), false);
  assert.equal(await detectOfficialKunosContent('car', 'voiture_dlc', officialDir), true);
  assert.equal(await detectOfficialKunosContent('car', 'ks_nissan', carDir), true);
  assert.equal(await detectOfficialKunosContent('track', 'monza', carDir), true);

  const zip = path.join(dir, 'out', 'mod.zip');
  assert.equal((await buildModZip(carDir, 'content/cars/renault_11_gr.a', zip)).files, 3);
  const entries = new Map(parseZipEntries(await fs.readFile(zip)).map(e => [e.name, e.content.toString()]));
  assert.equal(entries.get('content/cars/renault_11_gr.a/r11.kn5'), 'KN5BINARYDATA');
  assert.equal(entries.get('content/cars/renault_11_gr.a/skins/59 brumos/skin.ini'), skin);
  assert.deepEqual(await fs.readdir(path.dirname(zip)), ['mod.zip'], 'aucun fichier temporaire laissé');
});
