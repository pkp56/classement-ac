'use strict';
// Lignes de cut : plan du circuit, enregistrement par variante, envoi au script.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const cuts = require('../tools/race-control-engine/cut-lines');
const presets = require('../tools/race-control/presets');
const { mountRaceControlEngine } = require('../tools/race-control-engine/routes');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-cut-'));
// Cercle de 100 m de rayon, parcouru dans le sens horaire vu du dessus (z vers le bas).
function fastLane({ left = 7, right = 3, n = 360 } = {}) {
  const b = Buffer.alloc(16 + n * 20 + 4 + n * 72);
  b.writeInt32LE(7, 0); b.writeInt32LE(n, 4); b.writeInt32LE(n, 16 + n * 20);
  for (let i = 0; i < n; i++) {
    const a = i / n * 2 * Math.PI;
    [100 * Math.cos(a), 5, 100 * Math.sin(a)].forEach((v, k) => b.writeFloatLE(v, 16 + i * 20 + k * 4));
    b.writeFloatLE(left, 20 + n * 20 + i * 72 + 20); b.writeFloatLE(right, 20 + n * 20 + i * 72 + 24);
  }
  return b;
}
const LINE = { name: 'Corde', points: [[60, 0], [75, 5], [90, 0]] };
const withLast = (x, z = 0) => ({ ...LINE, points: [[60, 0], [x, z]] });

test('Plan : bords de piste du bon côté, virages nommés placés', () => {
  const m = cuts.buildCutMap(fastLane());
  assert.ok(m.left.every(p => Math.abs(Math.hypot(...p) - 107) < 0.1), 'gauche à l’extérieur');
  assert.ok(m.right.every(p => Math.abs(Math.hypot(...p) - 97) < 0.1), 'droite à l’intérieur');
  assert.deepEqual(cuts.buildCutMap(fastLane().subarray(0, 16 + 360 * 20)).left, [], 'fichier sans largeurs : ligne seule');
  const [c] = cuts.readCorners('[SECTION_0]\nIN=0.2\nOUT=0.3\nTEXT=Virage 1\n[SECTION_1]\nIN=x\nTEXT=Faux\n', m);
  assert.equal(c.name, 'Virage 1');
  assert.ok(c.z > 95 && Math.abs(c.x) < 6);
});

test('Lignes : validées, bornées, refusées si incohérentes', () => {
  assert.equal(cuts.encodeLines(cuts.normalizeLines([LINE, withLast(90)])), '60.00,0.00,0.00,75.00,5.00,0.00,90.00,0.00,0.00;60.00,0.00,0.00,90.00,0.00,0.00');
  // Lignes simples déjà enregistrées par la première version.
  assert.deepEqual(cuts.normalizeLines([{ name: 'A', x1: 1, z1: 2, x2: 9, z2: 2, y: 5 }]), [{ name: 'A', points: [[1, 2, 5], [9, 2, 5]] }]);
  assert.equal(cuts.normalizeLines([{ ...LINE, name: '' }])[0].name, 'Ligne 1');
  assert.throws(() => cuts.normalizeLines([withLast(60.2)]), /entre 1 et 200/);
  assert.throws(() => cuts.normalizeLines([withLast(900)]), /entre 1 et 200/);
  assert.throws(() => cuts.normalizeLines([withLast('60"]]')]), /position invalide/);
  assert.throws(() => cuts.normalizeLines([{ points: [[1, 2]] }]), /deux points/);
  assert.throws(() => cuts.normalizeLines([{ points: Array.from({ length: 61 }, (_, i) => [i * 2, 0]) }]), /60 points/);
  assert.throws(() => cuts.normalizeLines(Array(41).fill(LINE)), /Trop de lignes/);
  assert.match(presets.servedTrailer({ cutLines: '1,2,3,4,5' }), /cutLines = "1,2,3,4,5"/);
  assert.doesNotMatch(presets.servedTrailer({ cutLines: '1" }; os.exit()' }), /cutLines/);
  // Le maximum de points, aux coordonnées les plus longues, passe encore dans le script.
  const full = cuts.encodeLines(cuts.normalizeLines(Array(40).fill({ points: Array.from({ length: 10 }, (_, i) => [-49999.99 + i * 2, -49999.99, -49999.99]) })));
  assert.match(presets.servedTrailer({ cutLines: full }), /cutLines = /);
});

test('Routes : lignes gardées par variante et envoyées au script de l’événement', async () => {
  const content = tmp(), dataDir = tmp(), served = [];
  for (const l of ['long', 'court']) {
    fs.mkdirSync(path.join(content, 'tracks', 'glen', l, 'ai'), { recursive: true });
    fs.writeFileSync(path.join(content, 'tracks', 'glen', l, 'ai', 'fast_lane.ai'), fastLane());
  }
  const app = express(); app.use(express.json());
  let admin = true;
  mountRaceControlEngine(app, { verifyAdmin: async () => admin, dataDir, platform: 'linux', sourceRoots: () => ['/absent', content],
    serveScript: (req, res, opts) => { served.push(opts); res.send('ok'); } });
  const srv = app.listen(0), base = 'http://127.0.0.1:' + srv.address().port;
  const send = (url, method, body) => fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const get = l => fetch(base + '/api/rc/cut-lines?track=glen&layout=' + l).then(r => r.json());
  try {
    const out = await send('/api/rc/cut-lines', 'PUT', { track: 'glen', layout: 'long', lines: [LINE] }).then(r => r.json());
    assert.equal(out.lines[0].points[1][2], 5, 'hauteur prise sur la piste');
    assert.equal((await get('long')).lines.length, 1);
    const other = await get('court');
    assert.equal(other.lines.length, 0);
    assert.ok(other.map.line.length > 100);
    assert.equal((await get('inconnu')).map, null);
    assert.ok(!('base' in other.map), 'dossier du PC jamais envoyé');
    assert.deepEqual(await fetch(base + '/api/rc/cut-surfaces?track=glen&layout=long').then(r => r.json()), { surfaces: null });
    assert.equal((await get('..')).error, 'Circuit ou variante non reconnu.');
    assert.equal((await send('/api/rc/cut-lines', 'PUT', { track: 'glen', layout: 'long', lines: [withLast(900)] })).status, 400);
    const ev = layout => ({ name: 'Glen ' + layout, track: 'glen', layout, cars: [{ model: 'lola_t290', count: 2 }], sessions: { race: { enabled: 1 } }, raceControl: { mode: 'event' } });
    for (const l of ['long', 'court']) assert.equal((await send('/api/rc/events', 'POST', ev(l))).status, 200);
    await fetch(base + '/csp/rc/glen-long.lua'); await fetch(base + '/csp/rc/glen-court.lua');
    assert.deepEqual(served.map(s => s.cutLines), ['60.00,0.00,5.00,75.00,5.00,5.00,90.00,0.00,5.00', '']);
    // Fichier abîmé : le script reste servi, et rien n'est écrasé.
    fs.writeFileSync(path.join(dataDir, 'cut-lines.json'), '{abîmé');
    assert.equal((await fetch(base + '/csp/rc/glen-long.lua')).status, 200);
    assert.notEqual((await send('/api/rc/cut-lines', 'PUT', { track: 'glen', layout: 'long', lines: [] })).status, 200);
    assert.equal(fs.readFileSync(path.join(dataDir, 'cut-lines.json'), 'utf8'), '{abîmé');
    admin = false;
    for (const u of ['cut-lines', 'cut-surfaces']) assert.equal((await fetch(base + '/api/rc/' + u + '?track=glen')).status, 401);
  } finally { srv.close(); }
});

test('Éditeur : une ligne posée en travers de la trajectoire est reconnue', () => {
  const ctx = { window: {}, document: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'race-control', 'rc-cuts.js'), 'utf8'), ctx);
  const { line } = cuts.buildCutMap(fastLane());
  assert.equal(ctx.window.GDSPRcCuts.crossesTrack([60, 0], [90, 0], line), false);
  assert.equal(ctx.window.GDSPRcCuts.crossesTrack([90, 0], [110, 0], line), true);
});
