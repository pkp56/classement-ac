'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { describeIncidents } = require('../tools/commission/incidents');
const { mountCommissionRoutes } = require('../tools/commission/api');
require('../assets/incident-cards.js');
const cards = globalThis.gdspIncidents;

const results = [{ id: 'a', name: 'Aloïs' }, { id: 'b', name: 'Bob' }];
const unix = iso => Date.parse(iso) / 1000;
const event = (over = {}, sessions) => ({
  slug: 'champ', name: 'Championnat', kind: 'championship', ...over,
  data: { sessions: sessions || [
    { type: 'QUALIFY', track: 'monza', date: '2026-12-03T21:15:00+01:00', results },
    { type: 'RACE', track: 'monza', date: '2026-12-03T21:39:00+01:00', raceStart: unix('2026-12-03T21:20:00+01:00'), results },
    { type: 'RACE', track: 'monza', date: '2026-12-03T22:13:00+01:00', raceStart: unix('2026-12-03T21:44:42+01:00'), results }
  ] }
});
const incident = (over = {}) => ({
  id: 'i1', receivedAt: '2026-12-03T20:57:16.000Z', status: 'fault', aggressor: 'ALOIS', victim: 'Bob', track: 'monza',
  sessionType: 'race', sessionTimeMs: 754000, reasonLabel: 'choc arrière', relSpeedKmh: 31, detail: { lap: 4, spline: 0.42, shape: 'rear' }, ...over
});
const one = (item, events) => describeIncidents([item], events)[0];

test('Incidents : la bonne course est retrouvée parmi les deux du même soir', () => {
  const second = one(incident(), [event()]);
  assert.equal(second.race.label, 'Manche 1 · Course 2 (monza)');
  assert.equal(second.aggressorId, 'a', 'nom comparé sans accent ni majuscule');
  assert.equal(second.victimId, 'b');
  assert.equal(one(incident({ receivedAt: '2026-12-03T20:30:00Z' }), [event()]).race.sessionIndex, 1);
  assert.equal(one(incident({ receivedAt: '2026-12-03T20:05:00Z', sessionType: 'qualify' }), [event()]).race.sessionIndex, 0);
});

test('Incidents : sans départ connu, la première course terminée après l’incident est retenue', () => {
  const sessions = event().data.sessions.map(s => ({ ...s, raceStart: 0 }));
  assert.equal(one(incident({ receivedAt: '2026-12-03T20:30:00Z' }), [event({}, sessions)]).race.sessionIndex, 1);
  assert.equal(one(incident(), [event({}, sessions)]).race.sessionIndex, 2);
});

test('Incidents : jamais rattachés à une course d’un autre circuit, d’un autre jour ou d’autres pilotes', () => {
  for (const over of [{ track: 'spa' }, { receivedAt: '2026-12-04T20:57:00Z' }, { aggressor: 'X', victim: 'Y' }, { sessionType: 'practice' }]) {
    const it = one(incident(over), [event()]);
    assert.equal(it.race.linked, false, JSON.stringify(over));
    assert.equal(cards.caseDraft(it), null);
  }
  const open = one(incident(), [event({ kind: 'open' })]);
  assert.equal(open.race.linked, true);
  assert.equal(open.race.canOpenCase, false, 'pas de Commission sur un Open');
});

test('Incidents : fiche et dossier prérempli donnent la course et le temps de course', () => {
  const it = one(incident(), [event()]);
  assert.deepEqual(cards.caseDraft(it), {
    eventSlug: 'champ', sessionKey: '0:2', respondentId: 'a', lapOrTime: '12:34 de course, tour 5, à 42 % du tour',
    description: 'Relevé automatique, à vérifier au replay. ALOIS présumé fautif, Bob touché.\n- Choc arrière\n- Vitesse du choc : 31 km/h'
  });
  assert.equal(cards.timeText({ ...it, sessionTimeMs: 3725000 }), '1:02:05 de course');
  assert.equal(cards.caseDraft({ ...it, status: 'both' }).respondentId, '', 'responsabilité partagée : le commissaire choisit');
  const options = { items: [it], selectAttrs: '', action: () => 'OUVRIR' };
  const html = cards.render(options);
  assert.match(html, /12:34 de course/);
  assert.match(html, /Championnat · Manche 1 · Course 2 \(monza\) · 03\/12\/2026/);
  assert.match(html, />03\/12\/2026 · Manche 1 · Course 2 \(monza\) · Championnat \(1\)<\/option>/);
  assert.match(html, /OUVRIR/);
  const known = cards.render({ ...options, cases: [{ caseNumber: 7, eventSlug: 'champ', roundIndex: 0, sessionIndex: 2, lapOrTime: '12:34 de course, tour 5, à 42 % du tour' }] });
  assert.match(known, /Dossier #7 déjà ouvert/);
  assert.doesNotMatch(known, /OUVRIR/);
  assert.doesNotMatch(cards.render({ ...options, items: [{ ...it, victim: '<img src=x>', reasonLabel: '<b>x' }] }), /<img|<b>x/);
});

test('Incidents : la liste copiée pour GDSP TV contient la course choisie, avec temps, tour et endroit', () => {
  const [first, second] = describeIncidents([incident(), incident({ id: 'i2', receivedAt: '2026-12-03T20:30:00Z', review: true })], [event()]);
  const list = key => JSON.parse(cards.tvList([first, second], key));
  assert.deepEqual(list('').items, [{ a: 'ALOIS', b: 'Bob', t: 754, lap: 4, s: 0.42, label: 'choc arrière', check: false }]);
  assert.equal(list(second.race.key).items[0].check, true);
  assert.match(list(second.race.key).race, /Course 1/);
  assert.equal(list('').gdsp, 'incidents');
});

test('Incidents : une liste vide dit si le script tourne', () => {
  assert.match(cards.render({ items: [] }), /Aucun signe du script/);
  const html = cards.render({ items: [], scripts: [{ serverName: '<b>GDSP', track: 'monza', lastAt: '2026-12-31T22:49:00Z', drivers: ['Bob'] }] });
  assert.match(html, /actif sur &lt;b&gt;GDSP \(monza\), vu le 31\/12\/2026 à 23:49, pilotes : Bob/);
});

test('Incidents : les graves puis les « à vérifier » en premier', () => {
  const order = cards.sortItems([
    { id: 'partagé', status: 'both' }, { id: 'léger', status: 'fault', severity: 'light' },
    { id: 'vérifier', status: 'fault', review: true }, { id: 'lourd', status: 'fault', severity: 'heavy' }
  ]).map(x => x.id);
  assert.deepEqual(order, ['lourd', 'vérifier', 'léger', 'partagé']);
});

test('Incidents : réservés aux commissaires et administrateurs', async t => {
  const app = express();
  mountCommissionRoutes(app, {
    env: { JWT_SECRET: 'x'.repeat(40) }, loadFullEvents: async () => [event()],
    listIncidents: () => ({ total: 1, items: [incident()] }), checkAdminAuth: req => req.headers['x-test'] === 'admin'
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/commission/incidents`;
  const refused = await fetch(url);
  assert.equal(refused.status, 401);
  assert.doesNotMatch(await refused.text(), /ALOIS/);
  const ok = await fetch(url, { headers: { 'x-test': 'admin' } });
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal((await ok.json()).items[0].race.sessionIndex, 2);
});
