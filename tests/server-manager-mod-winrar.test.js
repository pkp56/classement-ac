'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { findWinRar, extractWithWinRar, command } = require('../tools/server-manager/mods/winrar');
const mods = require('../tools/server-manager/mods/imports');
const { makeWorld } = require('./helpers/mods-world');

const TOOL = { ready: true, version: '7.30', winrar: '/w/WinRAR.exe', unrar: '/w/UnRAR.exe' };
const RAR = Buffer.from('Rar!\x1a\x07\x01\x00suite', 'latin1'), SEPTZ = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 0]);
const FREE = async () => 100 * 1024 ** 3;

async function box(name, data) {
  const importRoot = path.join((await makeWorld()).dataRoot, 'imports');
  await fs.mkdir(importRoot);
  await fs.writeFile(path.join(importRoot, name), data);
  return importRoot;
}
// Faux WinRAR : écrit dans le dossier reçu en dernier argument.
const extract = (importRoot, file, write, opts = {}) => mods.extractImport({
  importRoot, file, winrar: TOOL,
  external: a => extractWithWinRar({ ...a, freeBytes: FREE, pollMs: 5, run: async (exe, args, signal) => (await write(args.at(-1), signal, exe)) || 0, ...opts })
});
const car = async dest => { const d = path.join(dest, 'cars', 'ks_x'); await fs.mkdir(d, { recursive: true }); await fs.writeFile(path.join(d, 'data.acd'), 'acd'); };

test('un .rar et un .7z sont extraits puis reconnus comme un mod', async () => {
  for (const [file, data, exe] of [['a.rar', RAR, TOOL.unrar], ['a.7z', SEPTZ, TOOL.winrar]]) {
    const root = await box(file, data);
    let used;
    const r = await extract(root, file, (dest, _s, e) => { used = e; return car(dest); });
    assert.equal(used, exe);
    assert.deepEqual(r.items.map(i => i.id), ['ks_x']);
    assert.deepEqual((await fs.readdir(root)).sort(), ['a', file]);
  }
});

test('commande : jamais de question, destination terminée par un séparateur, noms après --', () => {
  const [exe, args] = command(TOOL, '/i/a.7z', '/i/tmp');
  assert.equal(exe, TOOL.winrar);
  for (const s of ['x', '-y', '-p-', '-ibck', '-inul', '-cfg-']) assert.ok(args.includes(s), s);
  assert.deepEqual(args.slice(-3), ['--', '/i/a.7z', '/i/tmp' + path.sep]);
  assert.ok(command(TOOL, '/i/a.rar', '/i/tmp')[1].includes('-ol-'), 'liens symboliques ignorés');
});

test('refus : lien, contenu qui gonfle, code d’erreur, mot de passe, délai ; rien ne reste', async () => {
  const forever = (_d, signal) => new Promise((_, ko) => signal.addEventListener('abort', () => ko(new Error('arrêté'))));
  const cases = [
    [async d => { await car(d); await fs.symlink('/etc/passwd', path.join(d, 'cars', 'ks_x', 'lien')); }, /lien/],
    [async d => { await car(d); await fs.link(path.join(d, 'cars/ks_x/data.acd'), path.join(d, 'cars/ks_x/b.acd')); }, /lien/],
    [async (d, s) => { await fs.writeFile(path.join(d, 'gros'), Buffer.alloc(5000)); return forever(d, s); }, /trop volumineux/, { limits: { maxTotalBytes: 1000 } }],
    [async d => { await car(d); return 3; }, /code 3/],
    [async () => 11, /mot de passe/],
    [async () => 0, /vide/],
    [forever, /pas fini/, { timeoutMs: 30 }],
    [forever, /plus assez de place/, { freeBytes: async () => 10 }]
  ];
  for (const [write, expected, opts] of cases) {
    const root = await box('a.rar', RAR);
    await assert.rejects(extract(root, 'a.rar', write, opts), expected);
    assert.deepEqual(await fs.readdir(root), ['a.rar']);
  }
});

test('un fichier renommé en .rar n’est pas donné à WinRAR', async () => {
  const root = await box('a.rar', Buffer.from('MZ pas une archive'));
  await assert.rejects(extract(root, 'a.rar', () => assert.fail('lancé')), /extension \.rar/);
});

test('WinRAR absent, trop ancien ou récent', async () => {
  const dir = (await makeWorld()).base, w = path.join(dir, 'WinRAR');
  const find = v => findWinRar({ platform: 'win32', env: { ProgramFiles: dir }, version: async () => v });
  assert.match((await find('7.30')).reason, /introuvable/);
  await fs.mkdir(w);
  for (const f of ['WinRAR.exe', 'UnRAR.exe']) await fs.writeFile(path.join(w, f), 'x');
  assert.match((await find('illisible')).reason, /illisible/);
  const old = await find('7.1');
  assert.equal(old.ready, false); assert.match(old.reason, /WinRAR 7\.01 est trop ancien/);
  // Une mise à jour de WinRAR est vue sans redémarrer le site.
  await fs.writeFile(path.join(w, 'WinRAR.exe'), 'nouvelle version');
  assert.deepEqual(await find('7.23').then(t => [t.ready, t.version]), [true, '7.23']);
  assert.equal((await findWinRar({ platform: 'linux' })).ready, false);
});

test('la liste dit pourquoi un .rar ne peut pas être extrait', async () => {
  const root = await box('a.rar', RAR);
  assert.equal((await mods.listArchives(root, TOOL))[0].supported, true);
  const [a] = await mods.listArchives(root, { ready: false, reason: 'trop ancien' });
  assert.deepEqual([a.supported, a.reason], [false, 'trop ancien']);
});
