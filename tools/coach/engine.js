'use strict';
/*
 * « Mon coach » : bilan de la dernière soirée de course d'un pilote, objectifs
 * pour la manche suivante et suivi des dernières courses.
 *
 * Tout est calculé à partir des résultats importés, avec des règles fixes.
 * Le classement, la régularité et le poids des événements viennent des mêmes
 * fonctions que la fiche pilote (mobile/profile-engine.js, copie vérifiée de site.js).
 * Aucune écriture, aucun effet sur les classements.
 */
const carFilter = require('../../assets/event-car-filter');
const { createNotebook } = require('./advice');
require('../../mobile/profile-engine');
const { groupSessionsByDate, sortSessionForPerf, eventGlobalWeight, raceConsistencyMs } = globalThis.gdspMobileProfiles.internals;

const LOST_LAP_MIN = 3000;      // un tour « perdu » dépasse le tour habituel d'au moins 3 s…
const LOST_LAP_SHARE = 0.03;    // … et d'au moins 3 % (longs circuits)
const BIG_LAP_LOSS = 5000;      // objectif « aucun gros tour perdu »
const CONTACT_MIN_SPEED = 5;    // km/h : en dessous, simple touchette
const WALL_MIN_SPEED = 10;
const SAME_SPOT_METERS = 25;
const FOLLOW_RACES = 4;
const LEGACY_LOLA = 'lola-t290-2026', ACTIVE_LOLA = 'lola-t290-gdsp-championnat-2026';

const median = list => {
  const a = list.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const sum = list => list.reduce((a, b) => a + b, 0);
const seconds = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? (n > 1e11 ? n / 1000 : n) : null; };
const validLap = l => l && Number.isFinite(l.time) && l.time > 0 && l.time < 3600000;
const hasSectors = l => Array.isArray(l.sectors) && l.sectors.length >= 2 && l.sectors.every(s => Number.isFinite(s) && s > 0);

const ordinal = n => (n === 1 ? '1er' : n + 'e');
const fr = (n, digits = 1) => n.toFixed(digits).replace('.', ',');
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

function visibleEvents(events) {
  const deleted = ev => !ev || !ev.slug || ev._deleted || ev.name === '[DELETED]' || ev.points_config?._deleted || ev.data?._deleted;
  const list = (events || []).filter(ev => !deleted(ev));
  const active = list.some(ev => ev.slug === ACTIVE_LOLA);
  return list.filter(ev => !(active && ev.slug === LEGACY_LOLA)).map(ev => carFilter.eventView(ev));
}

/** Rythme d'un pilote : tours de course (le premier est à part), tour habituel et tours perdus. */
function paceOf(laps) {
  const all = laps.filter(validLap);
  const rest = all.slice(1).map((lap, i) => ({ lap, number: i + 2 }));
  if (rest.length < 3) return null;
  const limit = habit => habit + Math.max(LOST_LAP_MIN, habit * LOST_LAP_SHARE);
  let habit = median(rest.map(x => x.lap.time));
  habit = median(rest.filter(x => x.lap.time <= limit(habit)).map(x => x.lap.time));
  const clean = rest.filter(x => x.lap.time <= limit(habit));
  return { habit, clean, slow: rest.filter(x => x.lap.time > limit(habit)), best: Math.min(...rest.map(x => x.lap.time)) };
}

function impactsOf(session, id, name) {
  const key = String(name || '').trim().toLowerCase();
  const seen = new Set(), out = [];
  for (const list of [session.incidentEvents, session.events]) for (const e of Array.isArray(list) ? list : []) {
    if (!e) continue;
    const mine = e.aid || e.bid ? e.aid === id || e.bid === id : key && [e.a, e.b].some(v => String(v || '').trim().toLowerCase() === key);
    if (!mine) continue;
    // Contact contre le décor : seule la voiture « a » est concernée.
    const wall = e.type === 'COLLISION_WITH_ENV';
    if (!wall && e.type !== 'COLLISION_WITH_CAR') continue;
    const at = seconds(e.timestamp), speed = Number(e.speed) || 0;
    if (at == null || speed < (wall ? WALL_MIN_SPEED : CONTACT_MIN_SPEED)) continue;
    const uid = [e.type, at, e.aid || e.a, e.bid || e.b, speed.toFixed(2)].join('|');
    if (seen.has(uid)) continue;
    seen.add(uid);
    const p = e.WorldPosition || e.worldPosition;
    out.push({ wall, at, x: Number(p?.X), z: Number(p?.Z) });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Cause enregistrée d'un tour perdu : premier choc net pendant ce tour. */
function explain(slow, impacts, habit) {
  return slow.map(({ lap, number }) => {
    const end = seconds(lap.timestamp), start = end == null ? null : end - lap.time / 1000;
    const hits = end == null ? [] : impacts.filter(i => i.at >= start - 1 && i.at <= end + 1);
    const first = hits[0] || null;
    let sector = 0;
    if (first && hasSectors(lap)) {
      let t = (first.at - start) * 1000;
      sector = lap.sectors.length;
      for (let k = 0; k < lap.sectors.length; k++) { if (t <= lap.sectors[k]) { sector = k + 1; break; } t -= lap.sectors[k]; }
    }
    return { lap: number, lost: lap.time - habit, cause: first ? (first.wall ? 'wall' : 'contact') : '', sector, hit: first };
  });
}

function sectorReport(lapsById, sorted, id, index, names) {
  const need = 4, rows = new Map(), myLaps = (lapsById.get(id) || []).length;
  let count = 0;
  for (const r of sorted) {
    const laps = lapsById.get(r.id) || [], pace = paceOf(laps);
    if (!pace || laps.length < myLaps * 0.6) continue;
    const clean = pace.clean.map(x => x.lap).filter(hasSectors);
    if (clean.length < need) continue;
    count = count || clean[0].sectors.length;
    const same = clean.filter(l => l.sectors.length === count);
    if (same.length < need) continue;
    rows.set(r.id, { habits: Array.from({ length: count }, (_, k) => median(same.map(l => l.sectors[k]))), bests: Array.from({ length: count }, (_, k) => Math.min(...same.map(l => l.sectors[k]))) });
  }
  const mine = rows.get(id);
  if (!mine || rows.size < 3) return null;
  const list = mine.habits.map((habit, k) => {
    const all = [...rows.values()].map(r => r.habits[k]), best = Math.min(...all);
    return { number: k + 1, habit, target: best, best: mine.bests[k], loss: habit - best, rank: all.filter(v => v < habit).length + 1, count: all.length };
  });
  const aheadId = index > 0 ? sorted[index - 1].id : null, ahead = rows.get(aheadId);
  const bestLap = Math.min(...(lapsById.get(id) || []).slice(1).filter(validLap).map(l => l.time));
  const ideal = Math.min(sum(mine.bests), bestLap);
  return {
    list, ideal, bestLap, gain: bestLap - ideal,
    ahead: ahead ? { name: names.get(aheadId) || '', gaps: mine.habits.map((h, k) => h - ahead.habits[k]) } : null
  };
}

function placeAfterFirstLap(lapsById, sorted, id) {
  const first = sorted.map(r => ({ id: r.id, lap: (lapsById.get(r.id) || [])[0] })).filter(x => validLap(x.lap));
  const mine = first.find(x => x.id === id);
  if (!mine || first.length < 3) return null;
  const timed = first.every(x => seconds(x.lap.timestamp) != null);
  // À la même seconde, le temps du premier tour départage.
  const before = (a, b) => timed && seconds(a.timestamp) !== seconds(b.timestamp) ? seconds(a.timestamp) < seconds(b.timestamp) : a.time < b.time;
  return first.filter(x => x.id !== id && before(x.lap, mine.lap)).length + 1;
}

/** Place qu'auraient valu les mêmes tours sans le temps perdu dans les chocs (estimation). */
function placeWithout(lostMs, sorted, id, paces) {
  const maxLaps = Math.max(0, ...sorted.map(r => r.laps || 0));
  const total = r => {
    const pace = paces.get(r.id);
    if (!pace || !Number.isFinite(r._t) || r._t >= 1e17) return null;
    return r._t + (maxLaps - (r.laps || 0)) * pace.habit - (r.id === id ? lostMs : 0);
  };
  const me = sorted.find(r => r.id === id), mine = me && total(me);
  if (mine == null) return null;
  return sorted.filter(r => { const t = r.id === id ? null : total(r); return t != null && t < mine; }).length + 1;
}

function analyzeRace({ session, sorted, id }) {
  const index = sorted.findIndex(r => r.id === id);
  if (index < 0) return null;
  const me = sorted[index], out = !!(me._dq || me.comDNS || me.comDNF);
  const lapsById = new Map();
  for (const l of session.laps || []) if (l && l.id) (lapsById.get(l.id) || lapsById.set(l.id, []).get(l.id)).push(l);
  const names = new Map(sorted.map(r => [r.id, r.name]));
  const laps = lapsById.get(id) || [], paces = new Map();
  for (const r of sorted) { const p = paceOf(lapsById.get(r.id) || []); if (p) paces.set(r.id, p); }
  const pace = paces.get(id) || null;
  const impacts = impactsOf(session, id, me.name);
  const slow = pace ? explain(pace.slow, impacts, pace.habit) : [];
  const hits = slow.filter(x => x.cause), incidentLoss = sum(hits.map(x => x.lost));
  let spot = null;
  const walls = hits.filter(x => x.cause === 'wall' && Number.isFinite(x.hit.x) && Number.isFinite(x.hit.z));
  for (let i = 0; i < walls.length && !spot; i++) {
    const near = walls.filter(w => Math.hypot(w.hit.x - walls[i].hit.x, w.hit.z - walls[i].hit.z) <= SAME_SPOT_METERS);
    if (near.length > 1) spot = { laps: near.map(w => w.lap), sector: near.every(w => w.sector === near[0].sector) ? near[0].sector : 0 };
  }
  const grid = Number.isInteger(me.grid) && me.grid > 0 ? me.grid : null, first = placeAfterFirstLap(lapsById, sorted, id);
  const consistency = raceConsistencyMs(laps);
  const fieldConsistency = median(sorted.map(r => raceConsistencyMs(lapsById.get(r.id) || [])));
  const fade = p => {
    if (!p || p.clean.length < 9) return null;
    const third = Math.floor(p.clean.length / 3), t = p.clean.map(x => x.lap.time);
    return median(t.slice(-third)) - median(t.slice(0, third));
  };
  const mineFade = fade(pace), fieldFade = median([...paces.values()].map(fade));
  const habits = [...paces.values()].map(p => p.habit), without = !out && incidentLoss >= BIG_LAP_LOSS ? placeWithout(incidentLoss, sorted, id, paces) : null;
  const ahead = index > 0 && !out ? sorted[index - 1] : null, aheadPace = ahead && paces.get(ahead.id);
  return {
    date: session.date, track: session.track || '', position: index + 1, count: sorted.length, out, grid, first,
    start: grid && first ? grid - first : null, laps: laps.length,
    habit: pace?.habit ?? null, best: pace?.best ?? null, paceRank: pace ? habits.filter(h => h < pace.habit).length + 1 : null, paceCount: habits.length,
    consistency, fieldConsistency, slow: slow.map(({ hit, ...x }) => x), incidentLoss, spot, without,
    lapLosses: pace ? laps.slice(1).filter(validLap).map((l, i) => ({ lap: i + 2, lost: Math.max(0, l.time - pace.habit) })) : [],
    cuts: sum(laps.map(l => Math.max(0, Number(l.cuts) || 0))),
    fade: mineFade, fieldFade, sectors: out && !pace ? null : sectorReport(lapsById, sorted, id, index, names),
    ahead: ahead && pace && aheadPace && aheadPace.habit < pace.habit ? { name: ahead.name, gap: pace.habit - aheadPace.habit } : null
  };
}

/* ---- Objectifs : chacun est mesurable, pour être vérifié à la course suivante. ---- */
const avg = list => (list.length ? sum(list) / list.length : null);
const bigLaps = day => day.flatMap(r => r.slow).filter(x => x.cause && x.lost >= BIG_LAP_LOSS);
const starts = day => day.map(r => r.start).filter(v => v != null);
const placesText = n => plural(Math.abs(n), 'place');
const GOALS = {
  finish: {
    weight: day => day.filter(r => r.out).length * 25,
    title: 'Aller au bout de chaque course',
    why: day => `Tu n’as pas été classé ${day.length > 1 ? `dans ${plural(day.filter(r => r.out).length, 'course')} sur ${day.length}` : 'à l’arrivée'}.`,
    met: day => day.every(r => !r.out)
  },
  incidents: {
    weight: day => sum(bigLaps(day).map(x => x.lost)) / 1000,
    title: 'Aucun tour perdu à plus de 5 s sur un choc',
    why: day => { const n = bigLaps(day).length; return `Tu en as eu ${n}, pour ${Math.round(sum(bigLaps(day).map(x => x.lost)) / 1000)} s perdues au total.`; },
    met: day => (day.some(r => r.laps >= 4) ? !bigLaps(day).length : null)
  },
  start: {
    weight: day => { const v = sum(starts(day)); return v <= -2 ? -v * 4 : 0; },
    title: 'Garder ta place au premier tour',
    why: day => `Tu as perdu ${placesText(sum(starts(day)))} entre la grille et la fin du premier tour${day.length > 1 ? `, sur ${plural(day.length, 'course')}` : ''}.`,
    met: day => (starts(day).length ? sum(starts(day)) >= 0 : null)
  },
  regularity: {
    gap: day => avg(day.filter(r => r.consistency != null && r.fieldConsistency != null).map(r => (r.consistency - r.fieldConsistency) / 1000)),
    // Le temps perdu sur des chocs est déjà compté par l'objectif « incidents ».
    weight(day) { const g = this.gap(day); return g != null && g > 0.15 ? g * avg(day.map(r => r.laps)) - avg(day.map(r => r.incidentLoss)) / 1000 : 0; },
    title: 'Être plus régulier que la moitié du plateau',
    why: day => { const rows = day.filter(r => r.consistency != null && r.fieldConsistency != null); return `Tes tours étaient en moyenne à ${fr(avg(rows.map(r => r.consistency)) / 1000, 2)} s de ton meilleur, contre ${fr(avg(rows.map(r => r.fieldConsistency)) / 1000, 2)} s pour le milieu du plateau.`; },
    met(day) { const g = this.gap(day); return g == null ? null : g <= 0; }
  },
  fade: {
    extra: day => avg(day.filter(r => r.fade != null && r.fieldFade != null).map(r => (r.fade - Math.max(0, r.fieldFade)) / 1000)),
    weight(day) { const e = this.extra(day); return e != null && e > 0.3 ? e * avg(day.map(r => r.laps)) / 3 : 0; },
    title: 'Tenir ton rythme jusqu’au bout',
    why: day => `Tes derniers tours étaient plus lents de ${fr(avg(day.filter(r => r.fade != null).map(r => r.fade)) / 1000, 2)} s que les premiers.`,
    met(day) { const e = this.extra(day); return e == null ? null : e <= 0.3; }
  },
  cuts: {
    count: day => sum(day.map(r => r.cuts)),
    weight(day) { const n = this.count(day); return n >= 3 ? n * 3 : 0; },
    title: 'Moins de 3 cuts dans la soirée',
    why(day) { return `Tu en as eu ${this.count(day)}.`; },
    met(day) { return this.count(day) < 3; }
  },
  ideal: {
    gain: day => { const v = day.map(r => r.sectors && r.sectors.gain).filter(x => x != null); return v.length ? Math.min(...v) / 1000 : null; },
    weight(day) { const g = this.gain(day); return g != null && g >= 0.3 ? g * avg(day.map(r => r.laps)) / 4 : 0; },
    title: 'Assembler tes meilleurs secteurs',
    why(day) { return `Il te restait ${fr(this.gain(day), 2)} s entre ton meilleur tour et ton tour idéal.`; },
    met(day) { const g = this.gain(day); return g == null ? null : g < 0.3; }
  },
  pace: {
    weight: day => (day.some(r => r.ahead) ? 0.01 : 0),
    title: 'Te rapprocher du pilote devant toi',
    why: day => { const r = [...day].reverse().find(x => x.ahead); return `${r.ahead.name}, arrivé juste devant, tournait ${fr(r.ahead.gap / 1000, 2)} s plus vite au tour.`; },
    met: () => null
  },
  steady: {
    weight: () => 0.001,
    title: 'Refaire une course aussi propre',
    why: () => 'Rien de coûteux dans ta dernière soirée.',
    met: () => null
  }
};
function goalsFor(day) {
  const list = Object.entries(GOALS).map(([key, g]) => ({ key, weight: g.weight(day) || 0 })).filter(g => g.weight > 0).sort((a, b) => b.weight - a.weight);
  const strong = list.filter(g => !['pace', 'steady'].includes(g.key)).slice(0, 3);
  return (strong.length ? strong.concat(strong.length < 3 ? list.filter(g => g.key === 'pace') : []) : list.slice(0, 1))
    .map(g => ({ key: g.key, title: GOALS[g.key].title, why: GOALS[g.key].why(day) }));
}

function headline(day, goals) {
  const worst = [...day].sort((a, b) => b.incidentLoss - a.incidentLoss)[0], which = day.length > 1 ? `ta course ${day.indexOf(worst) + 1}` : 'cette course';
  const place = day.map((r, i) => `${r.out ? 'non classé' : ordinal(r.position) + ' sur ' + r.count}${day.length > 1 ? ' en course ' + (i + 1) : ''}`).join(', ');
  const summary = place.charAt(0).toUpperCase() + place.slice(1) + '.';
  if (worst.incidentLoss >= 15000) {
    const hit = worst.slow.filter(x => x.cause), loss = Math.round(worst.incidentLoss / 1000), better = worst.without && worst.without <= worst.position - 2 && worst.without <= Math.ceil(worst.count / 2);
    const cause = hit.every(x => x.cause === 'wall') ? 'les sorties dans le mur' : hit.every(x => x.cause === 'contact') ? 'les contacts' : 'les chocs';
    const tail = ` ${hit.length > 1 ? `${hit.length} tours t’ont` : 'Un tour t’a'} fait perdre ${loss} secondes${day.length > 1 ? ` en course ${day.indexOf(worst) + 1}` : ''}.` + (worst.without && worst.without <= worst.position - 2 ? ` Sans eux, ton rythme valait environ la ${worst.without === 1 ? '1re' : worst.without + 'e'} place.` : '');
    return { title: `${better ? 'Tu as le rythme. ' : ''}Ce sont ${cause} qui ont coûté cher à ${which}.`, summary: summary + (hit.length > 1 ? tail : tail.replace('Sans eux', 'Sans lui')) };
  }
  if (day.some(r => !r.out && r.position === 1)) return { title: 'Victoire ! Maintenant, il faut confirmer.', summary };
  if (day.some(r => !r.out && r.position <= 3)) return { title: 'Un podium : tu joues devant.', summary };
  const titles = {
    finish: 'Le premier objectif : voir l’arrivée.',    incidents: 'Quelques chocs t’ont coûté du temps.', start: 'Ta course se complique dès le premier tour.', regularity: 'Ta réserve, c’est la régularité.',
    fade: 'Tu perds du temps en fin de course.', cuts: 'Trop de sorties des limites de piste.', ideal: 'Tu as plus vite dans les mains.',
    pace: 'Une course propre. Il te manque un peu de rythme.', steady: 'Une soirée sans gros accroc.'
  };
  return { title: titles[goals[0]?.key] || titles.steady, summary };
}

function exercise(day) {
  const withSectors = day.filter(r => r.sectors), r = withSectors[withSectors.length - 1];
  if (!r) return null;
  const s = [...r.sectors.list].sort((a, b) => b.loss - a.loss)[0];
  if (s.loss < 100) return null;
  const t = ms => fr(ms / 1000, 1);
  return { title: `10 tours où seul le secteur ${s.number} compte`, text: `Vise ${t(s.target)} s, le niveau du plus rapide dans ce secteur. Ton tour habituel est à ${t(s.habit)} s, et tu as déjà fait ${t(s.best)} s.` };
}

function calendarOf(data) {
  const raw = data?.customCalendar;
  if (!raw || typeof raw !== 'object') return [];
  return Object.entries(raw).flatMap(([day, v]) => (/^\d{4}-\d\d-\d\d$/.test(day) ? [{ day, tracks: (Array.isArray(v) ? v : [v]).filter(Boolean) }] : []));
}
const trackKey = (track, layout) => [track, layout].map(v => String(v || '').trim().toLowerCase()).join('/').replace(/\/$/, '');

/** Nom du circuit tel qu'écrit dans le calendrier de l'événement, sinon l'identifiant mis en forme. */
function trackLabel(events) {
  const names = new Map();
  for (const ev of events) for (const { tracks } of calendarOf(ev.data)) for (const t of tracks) {
    const id = String(t.track || t.trackId || '').trim().toLowerCase(), label = String(t.trackName || '').trim();
    if (id && label) { names.set(trackKey(id, t.layout), label); if (!names.has(id)) names.set(id, label); }
  }
  return id => names.get(trackKey(id)) || String(id || 'Circuit').replace(/^ks_/, '').replace(/[_-]+/g, ' ').trim().replace(/(^| )\p{L}/gu, c => c.toLocaleUpperCase('fr'));
}

/** Prochaine manche : d'abord un événement où le pilote est inscrit, sinon la première du calendrier. */
function nextRound(events, name, races, today) {
  const key = String(name || '').trim().toLowerCase(), found = [];
  for (const ev of events) {
    if (ev.kind === 'archive') continue;
    const entered = (ev.data?.ahEntrants || []).some(e => String(e?.name || '').trim().toLowerCase() === key);
    for (const { day, tracks } of calendarOf(ev.data)) if (day >= today && tracks.length) found.push({ day, tracks, event: ev.name, slug: ev.slug, entered });
  }
  found.sort((a, b) => b.entered - a.entered || a.day.localeCompare(b.day));
  const next = found[0];
  if (!next) return null;
  const ids = new Set(next.tracks.map(t => trackKey(t.track || t.trackId, t.layout)).filter(Boolean));
  const past = races.filter(r => ids.has(trackKey(r.track))).map(r => r.best).filter(Number.isFinite);
  return {
    day: next.day, event: next.event, slug: next.slug, entered: next.entered,
    track: next.tracks.map(t => t.trackName || t.track || t.trackId || '').filter(Boolean).join(' ou '),
    ids: [...ids], seen: past.length, best: past.length ? Math.min(...past) : null
  };
}

/**
 * Bilan du pilote, courses officielles de sa dernière soirée avec le nom de leur
 * replay, et toutes ses soirées (`coach()` refait le bilan de l'une d'elles).
 */
function coachWithRaces(allEvents, id, { now = Date.now(), name = '' } = {}) {
  const events = visibleEvents(allEvents), races = [];
  for (const ev of events) {
    if (!(eventGlobalWeight(ev) > 0)) continue;
    const data = ev.data || {}, minPct = ev.points_config?.minPercentDistance ?? 0.75;
    for (const [ri, rd] of groupSessionsByDate(Array.isArray(data.sessions) ? data.sessions : []).entries()) rd.sessions.forEach((session, si) => {
      if (session.type !== 'RACE' || !(session.results || []).some(r => r && r.id === id)) return;
      races.push({ replay: `${ev.slug}-m${ri + 1}-course-${rd.sessions.slice(0, si).filter(s => s.type === 'RACE').length + 1}.acreplay`, ev, day: rd.date, ts: Date.parse(session.date) || rd.ts, session, sorted: sortSessionForPerf(session, ri, si, data.penMap || {}, minPct).filter(r => !r.comDNS) });
    });
  }
  races.sort((a, b) => a.ts - b.ts);
  const analyzed = races.map(r => ({ ...r, report: analyzeRace({ session: r.session, sorted: r.sorted, id }) })).filter(r => r.report && r.report.laps > 0);
  const today = new Date(now).toISOString().slice(0, 10), next = nextRound(events, name, analyzed.map(r => r.report), today);
  if (!analyzed.length) return { coach: { empty: true, next }, races: [], evenings: [] };
  const days = [];
  for (const r of analyzed) {
    const last = days[days.length - 1];
    if (last && last.slug === r.ev.slug && last.day === r.day) { last.races.push(r.report); last.official.push({ replay: r.replay, session: r.session }); }
    else days.push({ slug: r.ev.slug, event: r.ev.name, day: r.day, races: [r.report], official: [{ replay: r.replay, session: r.session }] });
  }
  const label = trackLabel(events), notebook = createNotebook(id);
  const goals = days.map(d => goalsFor(d.races).map(g => { const advice = notebook(g.key, d.races); return { ...g, how: advice.text, code: advice.code }; }));
  const follow = days.flatMap(d => d.races.map(r => ({ day: d.day, track: label(r.track), position: r.position, count: r.count, out: r.out, start: r.start, consistency: r.consistency, fieldConsistency: r.fieldConsistency, incidentLoss: r.laps >= 4 ? r.incidentLoss : null })));
  let seen = 0;
  // Bilan de chaque soirée tel qu'il était ce soir-là ; seule la dernière annonce la manche suivante.
  const evenings = days.map((day, i) => {
    const before = days[i - 1], latest = i === days.length - 1;
    seen += day.races.length;
    const upTo = seen;
    const review = before ? goalsFor(before.races).map(g => ({ title: g.title, met: GOALS[g.key].met(day.races) })).filter(g => g.met != null) : [];
    const head = { date: day.day, event: day.event, slug: day.slug, track: label(day.races[day.races.length - 1].track) };
    return {
      key: `${String(day.day).slice(0, 10)}~${day.slug}`, day: head, review, races: day.races, official: day.official,
      coach: () => ({
        day: head, ...headline(day.races, goals[i]), goals: goals[i], review, reviewDay: before?.day || '', exercise: exercise(day.races),
        next: latest ? next : null, races: day.races, follow: follow.slice(Math.max(0, upTo - FOLLOW_RACES), upTo)
      })
    };
  });
  const last = evenings[evenings.length - 1];
  return { coach: last.coach(), races: last.official, evenings };
}

const coachFor = (events, id, options) => coachWithRaces(events, id, options).coach;

module.exports = { coachFor, coachWithRaces, analyzeRace, goalsFor, visibleEvents, nextRound };
