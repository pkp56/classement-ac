'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { finishedSessions, createResultsAgent, intervalMinutes, slotKey } = require('../tools/results-agent');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const UUID = '11111111-2222-3333-4444-555555555555', SERVER = 'https://fr5.assettohosting.com:50145';
const quiet = { warn() {} };
const PILOTS = ['Alice', 'Bob', 'Chloé', 'David'];
const guid = i => '7656119800000000' + i;
function raw(type, date, order, over = {}) {
  const cars = PILOTS.concat('Nouveau').map((Name, i) => ({ CarId: i, Model: 'lola', Driver: { Guid: guid(i), Name, Team: '' } }));
  return { Type: type, Date: date, TrackName: 'mid_ohio', Cars: cars, Laps: [], Events: [],
    Result: order.map((c, n) => ({ CarId: c, DriverGuid: guid(c), DriverName: cars[c].Driver.Name, GridPosition: order.length - n, NumLaps: (over.laps || {})[c] ?? 20, BestLap: 90000 + n * 100, TotalTime: 1800000 + n * 1000 })) };
}
const champ = (sessions, name = 'GDSP Cup') => ({ Name: name, Events: [{ ID: 'ev1', Name: '', Sessions: sessions }] });
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-')), 'state.json');

test('agent : ne garde que les qualifs et courses terminées, hors test', () => {
  const list = finishedSessions(champ({
    PRACTICE: { Results: raw('PRACTICE', '2026-12-01T20:00:00+01:00', [0]) },
    QUALIFY: { Results: raw('QUALIFY', '2026-12-01T20:30:00+01:00', [0, 1]) },
    RACE: { Results: raw('RACE', '2026-12-01T21:00:00+01:00', [0, 1]) }, RACEx2: { StartedTime: '2026-12-01T22:00:00+01:00', Results: null }
  }));
  assert.deepEqual(list.map(x => x.key), ['2026-12-01T19:30|QUALIFY', '2026-12-01T20:00|RACE']);
  assert.equal(finishedSessions(champ({ RACE: { Results: raw('RACE', '2026-12-01T21:00:00Z', [0]) } }, 'Serveur test')).length, 0);
  assert.deepEqual(finishedSessions(null), []);
  const weekend = { Events: [{ ID: 'e', RaceWeekend: { Sessions: [{ Results: raw('RACE', '2026-12-01T21:00:00Z', [0]) }] } }] };
  assert.equal(finishedSessions(weekend)[0].rawType, 'RW:0');
});

test('agent : compare aux sessions importées, garde la file en cas de panne, ignore et publie', async () => {
  const file = tmpFile();
  let down = false;
  const targets = [{ slug: 'cup', name: 'Cup', server: SERVER, uuid: UUID, sessions: [{ date: '2026-12-01T20:30:00+01:00', type: 'QUALIFY' }] }];
  const options = { file, log: quiet, getTargets: async () => targets, fetchChampionship: async () => { if (down) throw new Error('x');
    return champ({ QUALIFY: { Results: raw('QUALIFY', '2026-12-01T20:30:00+01:00', [0]) }, RACE: { Results: raw('RACE', '2026-12-01T21:00:00+01:00', [0]) } }); } };
  const agent = createResultsAgent(options);
  let v = await agent.check();
  assert.deepEqual(v.pending.map(x => x.key), ['2026-12-01T20:00|RACE']);
  down = true; v = await agent.check();
  assert.equal(v.pending.length, 1); assert.equal(v.errors.length, 1);
  down = false; const key = v.pending[0].key;
  v = agent.setIgnored('cup', key, true); assert.equal(v.pending.length, 0); assert.equal(v.ignored.length, 1);
  await agent.check(); assert.equal(agent.view().pending.length, 0);
  agent.setIgnored('cup', key, false); v = agent.markPublished('cup', [key]);
  assert.equal(v.pending.length, 0); assert.equal(v.published[0].name, 'Cup');
  assert.equal(createResultsAgent(options).view().published.length, 1, 'état conservé après redémarrage');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /7656119/);
  targets[0].qualifyingWindow = { enabled: true }; targets[0].sessions = [];
  assert.deepEqual((await agent.check()).pending.map(x => x.type), ['RACE']);
});

test('agent : réglage de l’intervalle', () => {
  assert.deepEqual([undefined, '', '0', '1', '30', 'abc'].map(intervalMinutes), [15, 15, 0, 5, 30, 15]);
});

// Navigateur simulé : vrai site.js, vraie administration, vrai calcul des points.
async function browser(data, files, { failSave = false } = {}) {
  const elements = new Map(), storage = new Map(), saves = [];
  const event = { slug: 'cup', name: 'Cup', kind: 'cup', points_config: { pointsScale: [10, 8, 6, 4, 2], polePoints: 1, doubleLongRaces: false }, data };
  const agent = createResultsAgent({ file: tmpFile(), log: quiet, getTargets: async () => [{ slug: 'cup', name: 'Cup', server: SERVER, uuid: UUID, sessions: event.data.sessions }], fetchChampionship: async () => champ(files) });
  await agent.check();
  const res = (body, status = 200) => ({ ok: status < 300, status, headers: { get() {} }, async json() { return JSON.parse(JSON.stringify(body)); }, async text() { return JSON.stringify(body); } });
  const el = id => { if (!elements.has(id)) elements.set(id, { id, innerHTML: '', textContent: '', style: {}, value: '' }); return elements.get(id); };
  const sb = { console: { log() {}, info() {}, warn() {}, error() {}, debug() {} }, document: { getElementById: el, querySelectorAll() { return []; }, readyState: 'complete' },
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k) }, sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    fetch: async (url, o = {}) => {
      const body = o.body ? JSON.parse(o.body) : null, A = '/api/admin/results-agent';
      if (url === '/api/events') return res({ events: [{ ...event, data: undefined }] });
      if (url === '/api/events/cup') return res(event);
      if (url === '/api/events/cup/data') { if (failSave) return res({ error: 'panne' }, 500); saves.push(body); event.data = body; return res({ status: 'ok' }); }
      if (url === A) return res(agent.view());
      if (url === A + '/check') return res(await agent.check());
      if (url === A + '/published') return res(agent.markPublished(body.slug, body.keys));
      if (url === A + '/undone') return res(agent.unmarkPublished(body.slug, body.at));
      if (url.startsWith('/api/ah-championship-session-json?')) return res(files[new URLSearchParams(url.split('?')[1]).get('rawType')].Results);
      return res({});
    },
    alert() {}, scrollTo() {}, confirm: () => true, prompt: () => null, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, URL, URLSearchParams, Blob };
  sb.window = sb; sb.gdspAuth = { fetch: (...a) => sb.fetch(...a), session: async () => ({ authenticated: true }) };
  vm.createContext(sb);
  for (const f of ['assets/global-rating.js', 'assets/entrant-roles.js', 'assets/event-car-filter.js', 'assets/trueskill-rating.js', 'assets/trueskill-gdsp.js']) vm.runInContext(read(f), sb);
  vm.runInContext(require('./site-source').readSiteSource(), sb); vm.runInContext(read('patches-v71.js'), sb);
  const run = code => vm.runInContext(code, sb), settle = () => new Promise(r => setTimeout(r, 20));
  await settle();
  run("adminAuth=true;adminToken=true;adminUser='A';page='admin';adminTab='resultsagent';render()");
  await settle();
  return { run, saves, event, html: () => run('admin()'), json: c => JSON.parse(run(`JSON.stringify(${c})`)) };
}
const night = () => ({ QUALIFY: { Results: raw('QUALIFY', '2026-12-01T20:30:00+01:00', [0, 1, 2, 3]) },
  RACE: { Results: raw('RACE', '2026-12-01T21:00:00+01:00', [1, 0, 2, 4, 3], { laps: { 3: 4 } }) } });

test('agent : brouillon sans rien enregistrer, puis publication et annulation', async () => {
  const b = await browser({ sessions: [], penMap: {}, ahEntrants: PILOTS.map(name => ({ name })), posterImage: 'data:x' }, night());
  assert.match(b.html(), /Préparer le brouillon/);
  await b.run("resultsAgentPrepare('cup')");
  const d = b.json('resultsAgentDraft');
  assert.ok(d, b.run('resultsAgentMessage'));
  assert.equal(b.saves.length, 0); assert.equal(b.run('sessions.length'), 0);
  assert.deepEqual(d.after.map(x => [x.name, x.total]), [['Bob', 10], ['Alice', 9], ['Chloé', 6], ['Nouveau', 4], ['David', 0]]);
  assert.ok(d.anomalies.some(x => /Pilote inconnu.*Nouveau/.test(x)), d.anomalies.join('\n'));
  assert.ok(d.anomalies.some(x => /Abandon.*David/.test(x)));
  assert.match(d.summary, /Bob s’impose devant Alice et Chloé \(4 classés, 20 tours\)/);
  assert.match(d.summary, /Plus belle remontée : Bob, de P5 à P1/);
  assert.match(b.html(), /Classement après publication/);
  await b.run('resultsAgentPublish()');
  assert.equal(b.saves.length, 1); assert.equal(b.saves[0].sessions.length, 2);
  assert.equal(b.saves[0].posterImage, 'data:x'); assert.doesNotMatch(JSON.stringify(b.saves[0]), /7656119/);
  assert.deepEqual(b.json('resultsAgentStandings()').map(x => x.total), d.after.map(x => x.total), 'publié = aperçu');
  assert.equal(b.run('resultsAgentState.pending.length'), 0);
  await b.run('resultsAgentUndo(0)');
  assert.equal(b.event.data.sessions.length, 0); assert.equal(b.run('resultsAgentState.pending.length'), 2);
});

test('agent : échec de sauvegarde et décalage de pénalités ne modifient rien', async () => {
  const fail = await browser({ sessions: [], penMap: {} }, night(), { failSave: true });
  await fail.run("resultsAgentPrepare('cup')"); await fail.run('resultsAgentPublish()');
  assert.match(fail.run('resultsAgentMessage'), /✗ panne/); assert.equal(fail.run('sessions.length'), 0);
  assert.equal(fail.run('resultsAgentState.pending.length'), 2);
  const id = 'abcdef0000000000';
  const late = { date: '2026-12-08T20:00:00Z', track: 'spa', type: 'RACE', results: [{ id, name: 'Zoé', laps: 10, best: 90000, time: 900000, grid: 1 }], laps: [], events: [] };
  const shift = await browser({ sessions: [late], penMap: { ['0:0:' + id]: { timeAdd: 5 } } }, night());
  await shift.run("resultsAgentPrepare('cup')");
  assert.equal(shift.run('resultsAgentDraft.shifted'), 1); assert.match(shift.html(), /Publication bloquée/);
  await shift.run('resultsAgentPublish()'); assert.equal(shift.saves.length, 0);
});

test('agent : la clé serveur est celle du site', () => assert.equal(slotKey('2026-12-01T21:00:00+01:00', 'race'), '2026-12-01T20:00|RACE'));
