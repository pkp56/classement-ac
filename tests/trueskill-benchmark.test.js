const {test} = require('node:test');
const assert = require('node:assert/strict');
const {runBenchmark, judge, CRITERIA} = require('../tools/trueskill-benchmark');

// Plateau synthétique : p0 est toujours le plus rapide, p7 toujours le plus lent.
function season(rounds, orderOf) {
  const sessions = Array.from({length: rounds}, (_, round) => {
    const date = new Date(Date.UTC(2026, 0, 1 + 7 * round, 20)).toISOString();
    return {type: 'RACE', date, track: 'spa', events: [], laps: [], results: orderOf(round).map((n, i) => ({
      id: 'p' + n, name: 'Pilote ' + n, team: '', laps: 10, time: 1000000 + i * 1000, best: 90000 + i * 100, grid: i + 1
    }))};
  });
  return [{slug: 'saison', name: 'Saison', kind: 'championship', points_config: {}, data: {sessions, penMap: {}}}];
}
const stable = [0, 1, 2, 3, 4, 5, 6, 7];

test('benchmark : une hiérarchie stable est entièrement prédite par l’indice et par le Global', () => {
  const report = runBenchmark(season(30, () => stable));
  assert.equal(report.data.races, 30);
  assert.equal(report.established.trueskill.concordance, 1);
  assert.equal(report.established.global.concordance, 1);
  assert.equal(report.gap.races, 25, 'les cinq premières courses ne contiennent aucun pilote établi');
});

test('benchmark : aucune prédiction n’utilise la course prédite ni les suivantes', () => {
  const reversed = stable.slice().reverse();
  const report = runBenchmark(season(6, round => round < 5 ? stable : reversed));
  assert.equal(report.gap.races, 1);
  assert.equal(report.established.trueskill.concordance, 0, 'l’inversion finale doit surprendre');
  assert.equal(report.established.global.concordance, 0);
});

test('benchmark : les pilotes exclus du Global sont retirés', () => {
  const report = runBenchmark({events: season(8, () => stable), exclusions: {p0: true, p1: true}});
  assert.equal(report.data.drivers, 6);
});

test('benchmark : une course importée dans deux événements ne compte qu’une fois', () => {
  const [event] = season(8, () => stable);
  const copy = {...event, slug: 'copie', data: {sessions: event.data.sessions.slice(0, 3), penMap: {}}};
  const report = runBenchmark([copy, event]);
  assert.equal(report.data.races, 8);
  assert.deepEqual(report.duplicates.map(d => [d.ignored, d.kept]), Array(3).fill(['copie', 'saison']));
});

test('benchmark : le verdict suit les critères figés', () => {
  const enough = {races: CRITERIA.minRaces, evenings: CRITERIA.minEvenings};
  assert.equal(judge({...enough, races: 3, low: 0.1, high: 0.2}, 0), 'historique insuffisant');
  assert.equal(judge({...enough, low: -0.1, high: -0.03}, 0), 'défavorable');
  assert.equal(judge({...enough, low: -0.05, high: 0.04}, 0), 'non concluant');
  assert.equal(judge({...enough, low: -0.01, high: 0.04}, 0.02), 'favorable, au moins équivalent au Global');
  assert.equal(judge({...enough, low: 0.01, high: 0.04}, 0.02), 'favorable, meilleur que le Global');
  assert.match(judge({...enough, low: 0.01, high: 0.04}, 0.2), /recalibrer/);
});
