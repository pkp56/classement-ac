'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDiskSpace } = require('../tools/server-manager/disk-space');

const enoent = () => Object.assign(Error('absent'), { code: 'ENOENT' });
// PC Windows simulé : C: et D: présents, D:\content\tracks est une jonction vers E:, X: ne répond pas.
function windows({ hang = () => new Promise(() => {}) } = {}) {
  const dev = { C: 1, D: 2, E: 3 }, calls = [];
  const real = { 'D:\\content\\tracks': 'E:\\ac\\tracks', 'D:\\content\\cars': 'D:\\content\\cars', 'C:\\site': 'C:\\site', 'E:\\': 'E:\\' };
  const at = v => async dir => { const l = dir[0]; calls.push(dir); if (l === 'X') return hang(); if (!dev[l]) throw enoent(); return v(l); };
  return {
    calls,
    statfs: at(l => ({ blocks: 1000 * dev[l], bavail: 100, bfree: 200, bsize: 4096 })),
    stat: at(l => ({ dev: dev[l] })),
    realpath: async d => { if (!real[d]) throw enoent(); return real[d]; }
  };
}
const folders = [
  { label: 'circuits', dir: 'D:\\content\\tracks' }, { label: 'voitures', dir: 'D:\\content\\cars' }, { label: 'site', dir: 'C:\\site' },
  { label: 'vidéos', dir: 'E:\\pas\\encore' }, { label: 'sauvegardes', dir: '' }, { label: 'archives', dir: undefined }
];

test('un disque par lettre, jonctions suivies, dossier absent rangé sur le disque de son parent', async () => {
  const disks = await createDiskSpace({ fs: windows(), platform: 'win32', timeoutMs: 30 })(folders);
  assert.deepEqual(disks, [
    { name: 'C:', total: 4096000, free: 409600, uses: ['site'] },
    { name: 'D:', total: 8192000, free: 409600, uses: ['voitures'] },
    { name: 'E:', total: 12288000, free: 409600, uses: ['circuits', 'vidéos'] }
  ]);
  assert.doesNotMatch(JSON.stringify(disks), /\\\\/, 'aucun chemin du PC dans la réponse');
});

test('un lecteur réseau qui ne répond pas ne bloque rien et n’est pas relancé tant qu’il est bloqué', async () => {
  const fs = windows(), space = createDiskSpace({ fs, platform: 'win32', timeoutMs: 30 });
  assert.equal((await space([])).length, 3);
  assert.equal((await space([])).length, 3);
  assert.equal(fs.calls.filter(d => d === 'X:\\').length, 2, 'une seule lecture (statfs + stat)');
});

test('hors Windows, seuls les dossiers utilisés sont mesurés', async () => {
  const disks = await createDiskSpace({ platform: 'linux' })([{ label: 'site', dir: __dirname }, { label: 'site', dir: __dirname + '/absent' }]);
  assert.equal(disks.length, 1);
  assert.deepEqual(disks[0].uses, ['site']);
  assert.ok(disks[0].total > 0 && disks[0].free <= disks[0].total);
});
