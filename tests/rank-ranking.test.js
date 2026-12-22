'use strict';
// Classement par rang : catégories rangs 1-2 / 3-4 d'après le niveau Global
// actuel, choix manuel de l'organisation et Joker propre à ce classement.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readSiteSource } = require('./site-source');

const source = readSiteSource();
const start = source.indexOf('// ---------- Classement par rang (catégories issues du niveau Global) ----------');
const end = source.indexOf('let rankLevelsLoading=', start);
assert.ok(start >= 0 && end > start, 'bloc du classement par rang présent dans site.js');

function context(extra) {
  const ctx = { backendMulti: true, events: [], globalHidden: {}, eventContext: null, ...extra };
  vm.createContext(ctx);
  vm.runInContext('var backendMulti=this.backendMulti,events=this.events,globalHidden=this.globalHidden,eventContext=this.eventContext;' + source.slice(start, end), ctx);
  return ctx;
}

test('catégorie : niveau Global actuel, choix manuel prioritaire, 3-4 sans niveau', () => {
  const ctx = context();
  const levels = { byId: { a: 1, b: 2, c: 3 }, byName: { 'eloise': 4 } };
  const cfg = { enabled: true, overrides: { 'pilote c': 'haut' } };
  assert.equal(ctx.rankEntryFor(cfg, levels, 'a', 'A').group, 'haut');
  assert.equal(ctx.rankEntryFor(cfg, levels, 'b', 'B').group, 'haut');
  assert.equal(ctx.rankEntryFor(cfg, levels, 'z', 'Éloïse').level, 4, 'repli sur le nom, accents ignorés');
  assert.equal(ctx.rankEntryFor(cfg, levels, 'z', 'Éloïse').group, 'bas');
  const forced = ctx.rankEntryFor(cfg, levels, 'c', 'Pilote C');
  assert.equal(forced.group, 'haut');
  assert.equal(forced.manual, true);
  assert.equal(forced.level, 3);
  assert.deepEqual({ ...ctx.rankEntryFor(cfg, levels, 'new', 'Nouveau') }, { group: 'bas', level: null, manual: false });
});

test('Joker du classement par rang : meilleures manches seulement, ajustements conservés', () => {
  const ctx = context();
  assert.equal(ctx.rankJokerTotal([10, 0, 25, 18], 2), 43);
  assert.equal(ctx.rankJokerTotal([10, 0, 25, 18], 0), 53);
  const ds = [
    { id: 'a', name: 'Alpha', rounds: [25, 0, 25], total: 50, pointsAdj: 0 },
    { id: 'b', name: 'Bravo', rounds: [18, 18, 18], total: 54, pointsAdj: 0 },
    { id: 'c', name: 'Charlie', rounds: [10, 10, 10], total: 30, pointsAdj: -5 },
    { id: 'd', name: 'Delta', rounds: [5, 5, 5], total: 15, pointsAdj: 0 }
  ];
  const levels = { byId: { a: 1, b: 2, c: 3 }, byName: {} };
  const groups = ctx.rankRankingGroups(ds, { enabled: true, jokerCount: 2 }, levels);
  assert.deepEqual(JSON.parse(JSON.stringify(groups.map(g => g.id))), ['haut', 'bas']);
  // Joker 2 manches : Alpha 50, Bravo 36 → Alpha devant malgré un total général inférieur.
  assert.deepEqual(JSON.parse(JSON.stringify(groups[0].drivers.map(d => [d.name, d.rankTotal]))), [['Alpha', 50], ['Bravo', 36]]);
  // Charlie (niveau 3) et Delta (sans niveau) en rangs 3-4 ; l'ajustement Commission reste compté.
  assert.deepEqual(JSON.parse(JSON.stringify(groups[1].drivers.map(d => [d.name, d.rankTotal]))), [['Charlie', 15], ['Delta', 10]]);
});

test('classement par rang désactivé par défaut, activé par data.rankRanking.enabled', () => {
  const ctx = context();
  assert.equal(ctx.rankRankingConfig({ data: {} }), null);
  assert.equal(ctx.rankRankingConfig({ data: { rankRanking: { enabled: false } } }), null);
  assert.equal(ctx.rankRankingConfig({ data: { rankRanking: { enabled: true, jokerCount: 5 } } }).jokerCount, 5);
});

test('niveaux Global attendus tant que tous les événements ne sont pas chargés', () => {
  const ctx = context({ events: [{ slug: 'x', __loaded: false }] });
  assert.equal(ctx.rankLiveLevels(), null);
});
