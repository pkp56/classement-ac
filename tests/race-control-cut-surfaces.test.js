'use strict';
// Zones de cut du jeu : lecture des surfaces physiques d'un .kn5 et image du plan.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { loadSurfaces, buildSurfaces, surfaceClassifier, listModels } = require('../tools/race-control-engine/cut-surfaces');

const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const str = s => Buffer.concat([u32(Buffer.byteLength(s)), Buffer.from(s)]);
const floats = a => { const b = Buffer.alloc(a.length * 4); a.forEach((v, i) => b.writeFloatLE(v, i * 4)); return b; };
const matrix = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const group = (name, m, ...kids) => Buffer.concat([u32(1), str(name), u32(kids.length), Buffer.from([1]), floats(m), ...kids]);
// Rectangle horizontal à la hauteur y.
function quad(name, x0, z0, x1, z1, y) {
  const v = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].map(([x, z]) => floats([x, y, z, 0, 1, 0, 0, 0, 0, 0, 0]));
  const idx = Buffer.alloc(12); [0, 1, 2, 0, 2, 3].forEach((n, i) => idx.writeUInt16LE(n, i * 2));
  return Buffer.concat([u32(2), str(name), u32(0), Buffer.from([1, 1, 1, 0]), u32(4), ...v, u32(6), idx, Buffer.alloc(33)]);
}
const kn5 = root => Buffer.concat([Buffer.from('sc6969'), u32(6), u32(0), u32(1), u32(1), str('t.dds'), u32(5), Buffer.alloc(5), u32(1),
  str('mat'), str('ksPerPixel'), Buffer.alloc(6), u32(1), str('ksAmbient'), Buffer.alloc(40), u32(1), str('txDiffuse'), u32(0), str('t.dds'), root]);
const INI = '[SURFACE_0]\nKEY=ROAD\nIS_VALID_TRACK=1\n[SURFACE_1]\nKEY=GRASS\nIS_VALID_TRACK=0\n[SURFACE_2]\nKEY=OUT\nIS_VALID_TRACK=0\n';
// Herbe partout, route décalée de 10 m par son parent, pont interdit au-dessus, mur ignoré.
const SCENE = kn5(group('root', matrix(0, 0, 0), quad('1GRASS_a', 0, 0, 40, 40, 0), group('piste', matrix(10, 0, 0), quad('1ROAD_a', 0, 0, 10, 40, 1)),
  quad('1OUT', 0, 30, 40, 40, 5), quad('1WALL', 0, 0, 40, 40, 9), quad('decor', 0, 0, 40, 40, 9)));

function pixels(s) {
  const png = Buffer.from(s.png, typeof s.png === 'string' ? 'base64' : undefined);
  const w = png.readUInt32BE(16), at = png.indexOf('IDAT'), raw = zlib.inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
  const row = Math.ceil(w / 4) + 1;
  return (x, z) => { const px = Math.floor((x - s.x) / s.step), pz = Math.floor((z - s.z) / s.step); return raw[pz * row + 1 + (px >> 2)] >> (6 - 2 * (px & 3)) & 3; };
}

test('Surfaces : valable ou interdite selon surfaces.ini, murs et décor ignorés', () => {
  const c = surfaceClassifier(INI + '[SURFACE_3]\nKEY=ROADOUT\nIS_VALID_TRACK=0\n');
  assert.deepEqual(['1ROAD_1', '12road', '1ROADOUT1', '1OUT', '1WALL', 'ROAD', '1SAND'].map(n => c(n)), [1, 1, 2, 2, 0, 0, 2]);
  assert.equal(surfaceClassifier(INI, true)('1ROAD_1'), 3);
  assert.equal(surfaceClassifier(INI, true)('1PIT'), 1);
});

test('Image : positions du parent appliquées, surface la plus haute gagnante', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-surf-')), cacheDir = path.join(base, 'cache');
  fs.mkdirSync(path.join(base, 'gp', 'data'), { recursive: true });
  fs.writeFileSync(path.join(base, 'gp', 'data', 'surfaces.ini'), INI);
  fs.writeFileSync(path.join(base, 'phy.kn5'), SCENE);
  fs.writeFileSync(path.join(base, 'casse.kn5'), SCENE.subarray(0, 300));
  fs.writeFileSync(path.join(base, 'models_gp.ini'), '[MODEL_0]\nFILE=casse.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n[MODEL_1]\nFILE=phy.kn5\nPOSITION=100,0,0\nROTATION=0,0,0\n[MODEL_2]\nFILE=../x.kn5\n[MODEL_3]\nFILE=phy.kn5\nROTATION=90,0,0\n');
  assert.equal(listModels(base, 'glen', 'gp').length, 2, 'chemin sortant et décor tourné écartés');
  // Piste de x=110 à x=115 : le reste de la route est toléré, l'herbe reste interdite.
  const edges = { left: [[108, 0], [108, 20], [108, 40]], right: [[115, 0], [115, 20], [115, 40]] };
  const ask = () => loadSurfaces({ base, track: 'glen', layout: 'gp', line: [[100, 0, 0], [140, 40, 0]], ...edges, cacheDir });
  const s = await ask(), at = pixels(s);
  assert.equal(at(105, 10), 2, 'herbe');
  assert.equal(at(112, 10), 3, 'piste');
  assert.equal(at(109, 10), 2, 'herbe entre les bords');
  assert.equal(at(118, 10), 1, 'route au-delà de la piste : tolérée');
  assert.equal(at(112, 35), 2, 'surface au-dessus de la route');
  assert.equal(at(90, 10), 0, 'hors du circuit');
  assert.equal(fs.readdirSync(cacheDir).length, 1);
  assert.deepEqual(await ask(), s);
  // Aucun fichier lisible : pas d'image, le plan reste comme avant.
  assert.equal(buildSurfaces({ models: [{ file: path.join(base, 'casse.kn5'), matrix: matrix(0, 0, 0) }], surfacesText: INI, bounds: { x0: 0, x1: 40, z0: 0, z1: 40 } }), null);
  assert.deepEqual(listModels(base, 'glen', ''), []);
});
