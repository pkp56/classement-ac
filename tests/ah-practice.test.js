'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseResultLinks, summarizePractice, championshipEntrants, createPracticeReader } = require('../tools/lib/ah-practice');

const SRV = 'https://fr2.assettohosting.com:50648';
const steam = n => '7656119' + String(n).padStart(10, '0');
const lap = (n, name, LapTime, Cuts = 0) => ({ CarId: n, DriverGuid: steam(n), DriverName: name, LapTime, Cuts });
const session = (TrackName, Laps, TrackConfig = '') => ({ Type: 'PRACTICE', TrackName, TrackConfig, Cars: [], Laps });
const link = f => `<a href="/results/download/${f}.json">x</a>`;

// Faux AssettoHosting : `base` = numéro de la première page (0 ou 1 selon la version).
function fakeAh(pages, files, base) {
  const calls = [];
  const fetch = async url => {
    calls.push(url.slice(SRV.length));
    const u = new URL(url), body = s => ({ status: 200, body: Buffer.from(s) });
    if (u.pathname === '/results') {
      const n = u.searchParams.has('page') ? Number(u.searchParams.get('page')) - base : 0;
      return body((pages[Math.max(0, n)] || []).map(link).join(''));
    }
    const f = files[u.pathname.split('/').pop().replace('.json', '')];
    return f ? body(JSON.stringify(f)) : { status: 500, body: Buffer.from('') };
  };
  return { fetch, calls };
}
const files = {
  '2027_2_9_23_29_PRACTICE': session('zandvoort', [lap(1, 'Alice', 90000), lap(1, 'Alice', 91000, 1), lap(2, 'Bob', 95000)], '1985'),
  '2027_2_9_21_29_PRACTICE': session('csp/3044/../H/../zandvoort', [lap(1, 'Alice (tel)', 90000), lap(1, 'Alice (tel)', 0)], '1985'),
  '2027_2_9_20_00_RACE': session('zandvoort', [lap(1, 'Alice', 90000)], '1985'),
  '2027_2_5_10_00_PRACTICE': session('zandvoort', [lap(2, 'Bob', 90000), lap(2, 'Bob', 90000)], '1985'),
  '2027_2_4_10_00_PRACTICE': session('spa', [lap(2, 'Bob', 90000)]),
  '2027_1_1_10_00_PRACTICE': session('zandvoort', [lap(2, 'Bob', 90000)], '1985')
};
const names = Object.keys(files), pages = [names.slice(0, 2), names.slice(2, 4), names.slice(4)];
const query = { servers: [SRV], track: 'zandvoort', layout: '1985', from: '2027-01-27', to: '2027-02-10' };

test('liens de résultats : heure de Paris du nom de fichier et type', () => {
  assert.deepEqual(parseResultLinks(link('2026_12_16_23_29_PRACTICE') + link('2026_1_2_3_4_Mon_serveur_RACE')), [
    { filename: '2026_12_16_23_29_PRACTICE.json', at: '2026-12-16T23:29', type: 'PRACTICE' },
    { filename: '2026_1_2_3_4_Mon_serveur_RACE.json', at: '2026-01-02T03:04', type: 'RACE' }]);
});

for (const base of [0, 1]) test('additionne toutes les pages, un pilote = un compte Steam (première page ' + base + ')', async () => {
  const { fetch, calls } = fakeAh(pages, files, base);
  const reader = createPracticeReader({ fetch });
  const out = await reader.read({ ...query, entrants: championshipEntrants({ Classes: [{ Entrants: {
    a: { Name: 'Alice Officielle', GUID: steam(1) }, c: { Name: 'Chloé', GUID: steam(3) }, d: { Name: 'Vide', IsPlaceHolder: true } } }] }) });
  assert.deepEqual(out.drivers.map(({ name, valid, total, sessions, entrant }) => ({ name, valid, total, sessions, entrant })), [
    { name: 'Bob', valid: 3, total: 3, sessions: 2, entrant: false },
    { name: 'Alice Officielle', valid: 2, total: 3, sessions: 2, entrant: true },
    { name: 'Chloé', valid: 0, total: 0, sessions: 0, entrant: true }]);
  assert.equal(out.sessions, 3); assert.equal(out.last, '2027-02-09T23:29');
  assert.deepEqual(out.others, [{ name: 'spa', count: 1 }]);
  assert.deepEqual([out.remaining, out.failed, out.warnings, out.infos], [0, 0, [], []]);
  assert.ok(!JSON.stringify(out).includes('7656119'));
  assert.ok(!calls.some(c => /RACE|2027_1_1/.test(c)), 'ni course ni session hors période');
});

test('une session déjà lue n’est plus téléchargée, même après redémarrage ou purge AH', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-practice-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'x', 'cache.json');
  await createPracticeReader({ ...fakeAh(pages, files, 0), file }).read(query);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('7656119'));
  const again = fakeAh([['2027_2_9_23_29_PRACTICE']], {}, 1);
  const out = await createPracticeReader({ ...again, file }).read(query);
  assert.ok(!again.calls.some(c => c.includes('/download/')));
  assert.equal(out.sessions, 3); assert.equal(out.infos.length, 1);
});

test('échecs signalés et retentés ; temps imparti dépassé : le reste est annoncé', async () => {
  const broken = { ...files }; delete broken['2027_2_5_10_00_PRACTICE'];
  const ah = fakeAh(pages, broken, 0), reader = createPracticeReader({ fetch: ah.fetch });
  assert.equal((await reader.read(query)).failed, 1);
  broken['2027_2_5_10_00_PRACTICE'] = files['2027_2_5_10_00_PRACTICE'];
  const out = await reader.read(query);
  assert.equal(out.failed, 0); assert.equal(out.sessions, 3);
  const late = await createPracticeReader({ fetch: fakeAh(pages, files, 0).fetch }).read({ ...query, budgetMs: 0 });
  assert.equal(late.remaining, 4); assert.equal(late.sessions, 0);
  const down = await createPracticeReader({ fetch: async () => { throw new Error('coupé'); } }).read(query);
  assert.match(down.warnings[0], /indisponible \(coupé\)/);
});

test('tour valide : bouclé, chronométré, sans coupe', () => {
  const s = summarizePractice(session('spa', [lap(1, 'A', 1000), lap(1, 'A', 1000, 2), lap(1, 'A', 0), lap(1, 'A', 999999999)]));
  assert.deepEqual(Object.values(s.drivers).map(d => [d.name, d.valid, d.total, d.best]), [['A', 1, 2, 1000]]);
  assert.throws(() => summarizePractice({}), /illisible/);
});

test('qualifs étalées : seules les sessions QUALIFY, meilleur tour valide et identifiant pilote du site', async () => {
  const { pseudonymizeGuid } = require('../tools/commission/store');
  const q = (Laps, skin) => ({ Type: 'QUALIFY', TrackName: 'zandvoort', TrackConfig: '1985', Laps,
    Cars: [{ CarId: 1, Model: 'rs1600', Skin: skin, Driver: { Guid: steam(1), Name: 'Alice', Team: 'GDSP' } }] });
  const f = {
    '2027_2_9_23_29_QUALIFY': q([lap(1, 'Alice', 80000, 1), lap(1, 'Alice', 88000)], 'b'),
    '2027_2_8_23_29_QUALIFY': q([lap(1, 'Alice', 87000), lap(1, 'Alice', 90000)], 'a'),
    '2027_2_8_20_00_PRACTICE': session('zandvoort', [lap(1, 'Alice', 70000)], '1985')
  };
  const { fetch, calls } = fakeAh([Object.keys(f)], f, 0);
  const out = await createPracticeReader({ fetch }).read({ ...query, type: 'QUALIFY' });
  assert.deepEqual(out.drivers, [{ name: 'Alice', valid: 3, total: 4, sessions: 2, best: 87000, id: pseudonymizeGuid(steam(1)), entrant: false, team: 'GDSP', skin: 'a', model: 'rs1600' }]);
  assert.deepEqual([out.type, out.sessions, out.found], ['QUALIFY', 2, { track: 'zandvoort', layout: '1985' }]);
  assert.ok(!calls.some(c => c.includes('_PRACTICE')));
});
