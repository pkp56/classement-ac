#!/usr/bin/env node
/* GDSP — benchmark walk-forward de l'indice TrueSkill expérimental.
 *
 * Usage :
 *   node tools/trueskill-benchmark.js <export.json | http://localhost:10000>
 *        [--beta=5.5] [--json=rapport.json]
 *
 * Source acceptée :
 *   - l'adresse du site : lit /api/events, /api/events/:slug et
 *     /api/global-exclusions (lecture seule) ;
 *   - un tableau d'événements [{ slug, name, kind, points_config, data }, …] ;
 *   - { events, exclusions } ;
 *   - la structure de la fixture m2-c2 : { event, sessions, penMap }.
 *
 * Chaque course est prédite à partir des seules courses antérieures, puis
 * comparée au résultat réel, pour l'indice TrueSkill, le Global actuel, un Elo
 * et l'expérience. Les courses sont celles de l'interface : RACE, coefficient
 * Global > 0, décisions Commission, filtre des participants et exclusions
 * Global appliqués, DNF non qualifiés et DNS exclus.
 *
 * Les critères de verdict sont dans CRITERIA et décrits dans
 * GDSP-GLOBAL-TRUESKILL.md : ils sont figés avant la lecture des résultats.
 */
'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const engine = require('../assets/trueskill-rating');

const root = path.resolve(__dirname, '..');
const DEFAULT_BETA = 5.5; // valeur affichée par le site (TRUESKILL_BETA)
const METHODS = ['trueskill', 'global', 'elo', 'experience'];

const CRITERIA = Object.freeze({
  establishedRaces: 5,     // les deux pilotes d'un duel ont déjà 5 courses (seuil d'affichage)
  minRaces: 20,            // courses contenant au moins un duel de ce type
  minEvenings: 10,         // soirées distinctes
  nonInferiority: -0.02,   // écart de duels bien prédits toléré face au Global
  maxCalibrationError: 0.05
});

const mean = list => list.reduce((sum, value) => sum + value, 0) / list.length;
const clampProbability = p => Math.min(1 - 1e-9, Math.max(1e-9, p));
const logistic = x => 1 / (1 + Math.exp(-x));

function normalizeInput(raw) {
  if (Array.isArray(raw)) return { events: raw, exclusions: {} };
  if (raw && Array.isArray(raw.events)) return { events: raw.events, exclusions: raw.exclusions || {} };
  if (raw && raw.event && Array.isArray(raw.sessions)) {
    return { exclusions: {}, events: [{ slug: raw.event.slug, name: raw.event.slug, kind: 'championship', points_config: raw.event.points_config || {}, data: { sessions: raw.sessions, penMap: raw.penMap || {} } }] };
  }
  throw new Error('Format non reconnu : tableau d’événements, { events, exclusions } ou { event, sessions, penMap } attendu.');
}

async function loadFromSite(base) {
  const get = async route => {
    const response = await fetch(new URL(route, base), { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`${route} : HTTP ${response.status}`);
    return response.json();
  };
  const list = await get('/api/events');
  const events = [];
  for (const item of Array.isArray(list) ? list : list.events || []) {
    events.push({ ...item, ...await get('/api/events/' + encodeURIComponent(item.slug)) });
  }
  const exclusions = (await get('/api/global-exclusions')).ids || {};
  return { events, exclusions };
}

/* Une course importée dans deux événements serait « prédite » après avoir déjà
 * servi à la mise à jour. On garde l'exemplaire de l'événement le plus suivi
 * (décisions Commission, puis nombre de sessions). La session écartée reste en
 * place, sous un autre type : les décisions Commission sont indexées par position. */
function neutralizeDuplicates(events) {
  const kept = new Map(), duplicates = [];
  const byCare = events.slice().sort((a, b) => Object.keys(b.data?.penMap || {}).length - Object.keys(a.data?.penMap || {}).length
    || (b.data?.sessions?.length || 0) - (a.data?.sessions?.length || 0));
  for (const event of byCare) {
    for (const session of event.data?.sessions || []) {
      if (!session || session.type !== 'RACE') continue;
      const signature = JSON.stringify([Date.parse(session.date), (session.results || []).map(r => [r.id, r.laps, r.time]).sort()]);
      if (kept.has(signature)) {
        duplicates.push({ date: session.date, track: session.track, ignored: event.slug, kept: kept.get(signature) });
        session.type = 'DUPLICATE';
      } else kept.set(signature, event.slug);
    }
  }
  return duplicates;
}

/* Mêmes fichiers que l'application mobile : aucune règle n'est recopiée ici. */
function loadSiteRules(events, hidden) {
  const context = { console, Map, Set, Date, Math, JSON, Object, Array, String, Number, RegExp, Error, TypeError, RangeError };
  context.window = context;
  vm.createContext(context);
  for (const file of ['assets/global-rating.js', 'assets/entrant-roles.js', 'assets/event-car-filter.js', 'assets/trueskill-rating.js', 'assets/trueskill-gdsp.js', 'mobile/profile-engine.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  }
  const filtered = events.map(event => context.GDSPEventCarFilter.eventView(event));
  const courses = context.GDSPTrueSkillAdapter.buildCourses(filtered, {
    ...context.gdspMobileProfiles.internals,
    serviceOf: entrant => context.GDSPEntrantRoles.serviceRole(entrant)
  });
  // profileTrend reçoit la fonction qui reconstitue les mesures Global à une date
  // donnée, sans session future : on la récupère telle quelle.
  context.GDSPGlobalRating.profileTrend = (_id, recordsAt) => recordsAt;
  const recordsAt = context.gdspMobileProfiles.global(events, hidden).trend('');
  const globalScoresBefore = ts => new Map(context.GDSPGlobalRating
    .aggregate(recordsAt(ts - 1), { minRaces: 1, hidden })
    .map(rating => [rating.id, rating.score]));
  return { courses, globalScoresBefore };
}

function prepareRaces(courses, hidden) {
  const included = new Set(engine.INCLUDED_OUTCOMES);
  return courses
    .map(course => ({
      label: course.label,
      ts: Date.parse(course.date),
      evening: `${course.eventSlug}:${String(course.date).slice(0, 10)}`,
      weight: course.globalWeight,
      key: course.key,
      entries: course.entries.filter(e => included.has(e.outcome) && !hidden[e.id]).sort((a, b) => a.rank - b.rank)
    }))
    .filter(race => Number.isFinite(race.ts) && race.entries.length >= 2)
    .sort((a, b) => a.ts - b.ts || a.key.localeCompare(b.key, 'fr'));
}

/* Pente logistique reliant un écart de score Global à une probabilité, ajustée
 * uniquement sur les duels passés (le Global ne fournit pas de probabilité). */
function fitSlope(gaps) {
  let slope = 0;
  for (let step = 0; step < 25; step++) {
    let gradient = -slope * 1e-3, curvature = 1e-3;
    for (const x of gaps) { const p = logistic(slope * x); gradient += (1 - p) * x; curvature += p * (1 - p) * x * x; }
    const delta = gradient / curvature;
    slope += delta;
    if (Math.abs(delta) < 1e-9) break;
  }
  return slope;
}

function positionMetrics(scores, ids) {
  const predicted = ids.slice().sort((a, b) => scores.get(b) - scores.get(a) || a.localeCompare(b, 'fr'));
  const place = new Map(predicted.map((id, i) => [id, i]));
  const size = Math.min(3, ids.length);
  const podium = new Set(ids.slice(0, size));
  return {
    winner: predicted[0] === ids[0] ? 1 : 0,
    podium: predicted.slice(0, size).filter(id => podium.has(id)).length / size,
    mae: mean(ids.map((id, i) => Math.abs(place.get(id) - i)))
  };
}

function walkForward(races, globalScoresBefore, beta) {
  const skill = new Map(), elo = new Map(), pastGaps = [], results = [];
  const skillOf = id => skill.get(id) || { mu: engine.INITIAL_MU, sigma: engine.INITIAL_SIGMA, races: 0 };
  const eloOf = id => elo.get(id) ?? 1500;
  for (const race of races) {
    const ids = race.entries.map(e => e.id);
    const globalScores = globalScoresBefore ? globalScoresBefore(race.ts) : new Map();
    const scores = {
      trueskill: new Map(ids.map(id => [id, skillOf(id).mu - 3 * skillOf(id).sigma])),
      global: new Map(ids.map(id => [id, globalScores.get(id) ?? 50])),
      elo: new Map(ids.map(id => [id, eloOf(id)])),
      experience: new Map(ids.map(id => [id, skillOf(id).races]))
    };
    const slope = fitSlope(pastGaps), gaps = [], pairs = [];
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        if (race.entries[i].rank === race.entries[j].rank) continue;
        const a = skillOf(ids[i]), b = skillOf(ids[j]);
        const gap = scores.global.get(ids[i]) - scores.global.get(ids[j]);
        const pair = {
          fewest: Math.min(a.races, b.races),
          correct: Object.fromEntries(METHODS.map(m => {
            const difference = scores[m].get(ids[i]) - scores[m].get(ids[j]);
            return [m, difference > 0 ? 1 : difference < 0 ? 0 : 0.5];
          })),
          probability: {
            trueskill: engine.normalCdf((a.mu - b.mu) / Math.sqrt(2 * beta * beta + a.sigma ** 2 + b.sigma ** 2)),
            global: logistic(slope * gap),
            elo: 1 / (1 + 10 ** ((eloOf(ids[j]) - eloOf(ids[i])) / 400))
          }
        };
        pairs.push(pair);
        if (pair.fewest > 0) gaps.push(gap);
      }
    }
    results.push({ race, pairs, positions: Object.fromEntries(METHODS.map(m => [m, positionMetrics(scores[m], ids)])) });

    // Mises à jour, une fois toutes les prédictions faites.
    pastGaps.push(...gaps);
    const players = race.entries.map(e => ({ id: e.id, mu: skillOf(e.id).mu, sigma: skillOf(e.id).sigma, rank: e.rank }));
    const updated = engine.adjustRace(players, { beta: beta / Math.sqrt(race.weight), sigmaDrift: engine.DEFAULT_SIGMA_DRIFT });
    for (const u of updated) skill.set(u.id, { mu: u.after.mu, sigma: u.after.sigma, races: skillOf(u.id).races + 1 });
    const K = 32 / (ids.length - 1), change = new Map(ids.map(id => [id, 0]));
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        if (race.entries[i].rank === race.entries[j].rank) continue;
        const surprise = K * (1 - 1 / (1 + 10 ** ((eloOf(ids[j]) - eloOf(ids[i])) / 400)));
        change.set(ids[i], change.get(ids[i]) + surprise);
        change.set(ids[j], change.get(ids[j]) - surprise);
      }
    }
    for (const [id, value] of change) elo.set(id, eloOf(id) + value);
  }
  return { results, skill };
}

/* Chaque course compte autant, quelle que soit la taille de sa grille. */
function concordance(results, method, keep) {
  const perRace = results.map(r => r.pairs.filter(keep)).filter(p => p.length).map(p => mean(p.map(x => x.correct[method])));
  return perRace.length ? mean(perRace) : null;
}

function logLoss(results, method, keep) {
  const perRace = results.map(r => r.pairs.filter(keep)).filter(p => p.length).map(p => mean(p.map(x => -Math.log(clampProbability(x.probability[method])))));
  return perRace.length ? mean(perRace) : null;
}

/* Écart entre confiance annoncée et réussite observée, par tranche de 10 points. */
function calibration(results, method, keep) {
  const bins = Array.from({ length: 5 }, (_, i) => ({ from: 0.5 + i / 10, to: 0.6 + i / 10, n: 0, announced: 0, observed: 0 }));
  let total = 0;
  for (const pair of results.flatMap(r => r.pairs).filter(keep)) {
    const p = pair.probability[method], announced = Math.max(p, 1 - p);
    const bin = bins[Math.min(4, Math.floor((announced - 0.5) * 10))];
    bin.n++; bin.announced += announced; bin.observed += p > 0.5 ? 1 : p < 0.5 ? 0 : 0.5; total++;
  }
  const filled = bins.filter(b => b.n).map(b => ({ ...b, announced: b.announced / b.n, observed: b.observed / b.n }));
  return { bins: filled, error: total ? filled.reduce((sum, b) => sum + b.n * Math.abs(b.announced - b.observed), 0) / total : null };
}

/* Intervalle à 95 % de l'écart TrueSkill − Global, par rééchantillonnage des
 * soirées entières : deux courses du même soir ne sont pas indépendantes. */
function bootstrapGap(results, keep, draws = 4000) {
  const evenings = new Map();
  for (const r of results) {
    const pairs = r.pairs.filter(keep);
    if (!pairs.length) continue;
    if (!evenings.has(r.race.evening)) evenings.set(r.race.evening, []);
    evenings.get(r.race.evening).push(mean(pairs.map(x => x.correct.trueskill - x.correct.global)));
  }
  const groups = [...evenings.values()];
  if (!groups.length) return null;
  let seed = 20261226;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const samples = [];
  for (let d = 0; d < draws; d++) {
    const drawn = [];
    for (let i = 0; i < groups.length; i++) drawn.push(...groups[Math.floor(random() * groups.length)]);
    samples.push(mean(drawn));
  }
  samples.sort((a, b) => a - b);
  return { gap: mean(groups.flat()), low: samples[Math.floor(draws * 0.025)], high: samples[Math.floor(draws * 0.975)], races: groups.flat().length, evenings: groups.length };
}

function judge(gap, calibrationError) {
  if (!gap || gap.races < CRITERIA.minRaces || gap.evenings < CRITERIA.minEvenings) return 'historique insuffisant';
  if (gap.high < CRITERIA.nonInferiority) return 'défavorable';
  if (gap.low < CRITERIA.nonInferiority) return 'non concluant';
  if (calibrationError > CRITERIA.maxCalibrationError) return 'favorable au classement, probabilités à recalibrer';
  return gap.low > 0 ? 'favorable, meilleur que le Global' : 'favorable, au moins équivalent au Global';
}

function runBenchmark(input, { beta = DEFAULT_BETA } = {}) {
  const { events, exclusions } = normalizeInput(input);
  const hidden = exclusions; // { id: true }, format de /api/global-exclusions
  const copy = JSON.parse(JSON.stringify(events));
  const duplicates = neutralizeDuplicates(copy);
  const { courses, globalScoresBefore } = loadSiteRules(copy, hidden);
  const races = prepareRaces(courses, hidden);
  const { results, skill } = walkForward(races, globalScoresBefore, beta);
  const established = pair => pair.fewest >= CRITERIA.establishedRaces;
  const everyone = () => true;
  const newcomers = pair => pair.fewest < CRITERIA.establishedRaces;
  const gap = bootstrapGap(results, established);
  const calibrated = calibration(results, 'trueskill', established);
  const table = keep => Object.fromEntries(METHODS.map(m => [m, {
    concordance: concordance(results, m, keep),
    logLoss: m === 'experience' ? null : logLoss(results, m, keep)
  }]));
  return {
    beta,
    criteria: CRITERIA,
    data: {
      events: events.length, courses: courses.length, races: races.length, drivers: skill.size,
      evenings: new Set(races.map(r => r.evening)).size,
      from: races.length ? new Date(races[0].ts).toISOString().slice(0, 10) : null,
      to: races.length ? new Date(races.at(-1).ts).toISOString().slice(0, 10) : null
    },
    duplicates,
    verdict: judge(gap, calibrated.error),
    gap,
    established: table(established),
    newcomers: table(newcomers),
    everyone: table(everyone),
    calibration: calibrated,
    // La première course n'a aucun historique : la compter ne mesurerait que l'ordre alphabétique.
    positions: Object.fromEntries(METHODS.map(m => {
      const rows = results.slice(1).map(r => r.positions[m]);
      return [m, rows.length ? { winner: mean(rows.map(x => x.winner)), podium: mean(rows.map(x => x.podium)), mae: mean(rows.map(x => x.mae)) } : null];
    })),
    betaSensitivity: [25 / 6, 5, 5.5, 6, 8].map(value => {
      const other = walkForward(races, null, value).results;
      return { beta: value, concordance: concordance(other, 'trueskill', established), logLoss: logLoss(other, 'trueskill', established), calibrationError: calibration(other, 'trueskill', established).error };
    })
  };
}

function print(report) {
  const pct = value => value == null ? '—' : (100 * value).toFixed(1) + ' %';
  const num = (value, digits = 3) => value == null ? '—' : value.toFixed(digits);
  const row = (...cells) => console.log(cells.map((c, i) => String(c).padEnd(i ? 14 : 24)).join(''));
  const { data, gap } = report;
  console.log('GDSP — benchmark walk-forward TrueSkill (expérimental)');
  console.log(`${data.races} courses, ${data.evenings} soirées, ${data.drivers} pilotes, du ${data.from} au ${data.to} · β = ${report.beta}`);
  if (report.duplicates.length) console.log(`${report.duplicates.length} course(s) en double ignorée(s) : ` + [...new Set(report.duplicates.map(d => `${d.ignored} (gardée dans ${d.kept})`))].join(', '));
  for (const [key, title] of [['established', `Duels entre pilotes ayant ≥ ${CRITERIA.establishedRaces} courses`], ['newcomers', 'Duels avec au moins un nouveau'], ['everyone', 'Tous les duels']]) {
    console.log('\n' + title);
    row('', 'bien prédits', 'log-loss');
    for (const m of METHODS) row(m, pct(report[key][m].concordance), num(report[key][m].logLoss));
  }
  console.log('\nPositions');
  row('', 'vainqueur', 'podium', 'erreur moy.');
  for (const m of METHODS) { const p = report.positions[m]; if (p) row(m, pct(p.winner), pct(p.podium), num(p.mae, 2)); }
  console.log('\nCalibration TrueSkill (écart moyen ' + pct(report.calibration.error) + ')');
  row('confiance annoncée', 'observée', 'duels');
  for (const b of report.calibration.bins) row(pct(b.announced), pct(b.observed), b.n);
  console.log('\nSensibilité à β (indicatif, hors verdict)');
  row('β', 'bien prédits', 'log-loss', 'calibration');
  for (const b of report.betaSensitivity) row(num(b.beta, 2), pct(b.concordance), num(b.logLoss), pct(b.calibrationError));
  if (gap) console.log(`\nÉcart TrueSkill − Global : ${pct(gap.gap)} [${pct(gap.low)} ; ${pct(gap.high)}] sur ${gap.races} courses et ${gap.evenings} soirées`);
  console.log('Verdict selon les critères figés : ' + report.verdict);
  console.log('L’adoption reste une décision de la Commission.');
}

async function main(args) {
  const option = name => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const source = args.find(a => !a.startsWith('--'));
  const beta = option('beta') === undefined ? DEFAULT_BETA : Number(option('beta'));
  if (!source) throw new Error('Usage : node tools/trueskill-benchmark.js <export.json | adresse du site> [--beta=5.5] [--json=rapport.json]');
  if (!Number.isFinite(beta) || beta <= 0) throw new Error('--beta doit être un nombre strictement positif.');
  const input = /^https?:\/\//.test(source) ? await loadFromSite(source) : JSON.parse(fs.readFileSync(source, 'utf8'));
  const report = runBenchmark(input, { beta });
  if (option('json')) fs.writeFileSync(option('json'), JSON.stringify(report, null, 2));
  print(report);
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exit(2); });
module.exports = { runBenchmark, judge, CRITERIA };
