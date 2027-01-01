'use strict';
/*
 * « Virage par virage » : mesures tirées d'un replay `.acreplay` de course.
 *
 * Pour chaque pilote, on découpe ses tours, on les ramène au mètre près sur le
 * même tracé, on trouve les virages (là où le plateau ralentit) et on garde ses
 * valeurs habituelles dans chacun : temps, vitesse au plus lent, freinage,
 * accélérateur. En ligne, le jeu ne transmet du frein des autres que
 * « appuyé » ou « relâché », jamais la force.
 *
 * Le fichier est lu voiture par voiture (plusieurs centaines de Mo en tout),
 * dans un fil séparé pour ne pas bloquer le site. Le résultat est gardé dans
 * `<replay>.corners.json` et refait si le replay ou VERSION change.
 */
const fs = require('node:fs');
const path = require('node:path');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { readHalf, FRAME_BYTES, LAST_FRAME_BYTES } = require('../lib/acreplay');

const VERSION = 1;
const TRACE_STEP = 3;          // m entre deux points de courbe
const MIN_PROMINENCE = 6;      // km/h : un virage fait ralentir d'au moins autant, avant et après
const MAX_OFF_LINE = 20;       // m : au-delà, le tour est une sortie ou une voiture qui saute
const MIN_CLEAN = 3;
const X = 0, Z = 1, SPEED = 2, GAS = 3, BRAKE = 4, CLOCK = 5, FIELDS = 6;

const median = list => {
  const a = list.filter(Number.isFinite).sort((p, q) => p - q), m = a.length >> 1;
  return a.length ? (a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2) : null;
};
const round = (v, digits) => v == null ? null : Number(v.toFixed(digits));

// ── Lecture ──────────────────────────────────────────────────────
class FileReader {
  constructor(file) { this.fd = fs.openSync(file, 'r'); this.size = fs.fstatSync(this.fd).size; this.pos = 0; }
  close() { fs.closeSync(this.fd); }
  bytes(n) {
    if (!(n >= 0) || this.pos + n > this.size) throw new Error('Replay illisible : fichier tronqué.');
    const out = Buffer.allocUnsafe(n);
    for (let got = 0; got < n;) { const r = fs.readSync(this.fd, out, got, n - got, this.pos + got); if (!r) throw new Error('Replay illisible : fichier tronqué.'); got += r; }
    this.pos += n;
    return out;
  }
  skip(n) { if (!(n >= 0) || this.pos + n > this.size) throw new Error('Replay illisible : fichier tronqué.'); this.pos += n; }
  u32() { return this.bytes(4).readUInt32LE(0); }
  text() { const n = this.u32(); if (n > 4096) throw new Error('Replay illisible : texte invalide.'); return this.bytes(n).toString('utf8'); }
}

/** En-tête puis, pour chaque voiture, onCar(nom, Float32Array de FIELDS valeurs par image). */
function readReplay(file, onCar) {
  const r = new FileReader(file);
  try {
    r.skip(4);
    const intervalMs = r.bytes(8).readDoubleLE(0);
    r.text();
    const track = r.text(), layout = r.text(), cars = r.u32();
    r.skip(4);
    const frames = r.u32(), objects = r.u32();
    if (!(intervalMs > 0 && intervalMs <= 200) || cars > 250 || frames > 20e6 || objects > 10000) throw new Error('Replay illisible : en-tête invalide ou enregistrement trop peu détaillé.');
    r.skip(frames * (4 + objects * 12));
    for (let c = 0; c < cars; c++) {
      r.text();
      const name = r.text();
      r.text(); r.text(); r.text();
      const count = r.u32(), wings = r.u32();
      r.skip(20);
      if (count > 20e6 || wings > 64) throw new Error('Replay illisible : voiture invalide.');
      const stride = FRAME_BYTES + wings * 4, n = Math.max(0, count - 1), data = new Float32Array(n * FIELDS), chunk = 20000;
      for (let from = 0; from < n; from += chunk) {
        const size = Math.min(chunk, n - from), b = r.bytes(size * stride);
        for (let i = 0; i < size; i++) {
          const q = i * stride, o = (from + i) * FIELDS;
          data[o + X] = b.readFloatLE(q); data[o + Z] = b.readFloatLE(q + 8);
          data[o + SPEED] = Math.hypot(readHalf(b, q + 164), readHalf(b, q + 166), readHalf(b, q + 168)) * 3.6;
          data[o + GAS] = b[q + 244] / 255; data[o + BRAKE] = b[q + 245] > 20 ? 1 : 0;
          data[o + CLOCK] = b.readUInt32LE(q + 220);
        }
      }
      if (count) r.skip(LAST_FRAME_BYTES + wings * 4);
      r.skip(r.u32() * 8);
      onCar(name, data);
    }
    return { intervalMs, track, layout };
  } finally { r.close(); }
}

// ── Tours et tracé commun ────────────────────────────────────────
/** Le chrono du tour en cours retombe à zéro au passage de la ligne. */
function lapsOf(data, dt) {
  const starts = [], n = data.length / FIELDS;
  for (let i = 1; i < n; i++) {
    const before = data[(i - 1) * FIELDS + CLOCK];
    if (before > 15000 && data[i * FIELDS + CLOCK] < before * 0.5) starts.push(i);
  }
  return starts.slice(1).map((to, k) => ({ from: starts[k], to, time: (to - starts[k]) * dt }));
}

function referenceLine(cars, dt) {
  // Parmi les tours les plus rapides, celui dont la trajectoire colle le mieux à la
  // vitesse : une connexion qui saute donne une longueur fausse.
  const best = cars.filter(c => c.laps.length).map(c => ({ c, lap: c.laps.reduce((a, b) => b.time < a.time ? b : a) })).sort((a, b) => a.lap.time - b.lap.time).slice(0, 6);
  let pick = null;
  for (const { c, lap } of best) {
    const points = [];
    let d = 0, bySpeed = 0;
    for (let i = lap.from; i <= lap.to; i++) {
      const o = i * FIELDS, last = points[points.length - 1], x = c.data[o + X], z = c.data[o + Z];
      if (last) { d += Math.hypot(x - last[0], z - last[1]); bySpeed += c.data[o + SPEED] / 3.6 * dt; }
      points.push([x, z, d]);
    }
    const error = Math.abs(d - bySpeed) / Math.max(1, bySpeed);
    if (!pick || error < pick.error) pick = { points, length: Math.floor(d), error };
  }
  if (!pick || pick.length < 300 || pick.length > 60000) return null;
  const line = [];
  for (let m = 0, k = 0; m <= pick.length; m++) {
    while (k < pick.points.length - 2 && pick.points[k + 1][2] < m) k++;
    const a = pick.points[k], b = pick.points[k + 1], u = Math.max(0, Math.min(1, (m - a[2]) / ((b[2] - a[2]) || 1)));
    line.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
  }
  return line;
}

/** Ramène un tour sur le tracé commun : temps, vitesse et pédales à chaque mètre. */
function project(data, lap, line, dt) {
  const L = line.length - 1, time = new Float64Array(L + 1).fill(NaN), speed = new Float32Array(L + 1), gas = new Float32Array(L + 1), brake = new Uint8Array(L + 1);
  const nearest = (x, z, from, to) => {
    let best = Infinity, at = from;
    for (let q = Math.max(0, from); q <= Math.min(L, to); q++) { const e = (line[q][0] - x) ** 2 + (line[q][1] - z) ** 2; if (e < best) { best = e; at = q; } }
    return [at, Math.sqrt(best)];
  };
  let k = 0, off = 0, lastS = null, lastT = 0;
  for (let i = lap.from; i <= lap.to; i++) {
    const o = i * FIELDS, x = data[o + X], z = data[o + Z], t = (i - lap.from) * dt;
    let [at, gap] = nearest(x, z, k - 5, k + 40);
    if (gap > MAX_OFF_LINE) [at, gap] = nearest(x, z, k - 50, k + 400);
    off = Math.max(off, gap); k = at;
    const a = line[Math.max(0, k - 1)], b = line[Math.min(L, k + 1)], tx = b[0] - a[0], tz = b[1] - a[1], n = Math.hypot(tx, tz) || 1;
    const s = k + ((x - line[k][0]) * tx + (z - line[k][1]) * tz) / n;
    if (lastS === null) { lastS = s; lastT = t; continue; }
    if (s <= lastS) continue;
    for (let m = Math.max(0, Math.ceil(lastS)); m <= s && m <= L; m++) if (Number.isNaN(time[m])) {
      time[m] = lastT + (t - lastT) * (m - lastS) / (s - lastS);
      speed[m] = data[o + SPEED]; gas[m] = data[o + GAS]; brake[m] = data[o + BRAKE];
    }
    lastS = s; lastT = t;
  }
  const first = time.findIndex(v => !Number.isNaN(v));
  if (first < 0 || first > 30) return null;
  for (let m = 0; m < first; m++) { time[m] = 0; speed[m] = speed[first]; gas[m] = gas[first]; brake[m] = brake[first]; }
  for (let m = first + 1; m <= L; m++) if (Number.isNaN(time[m])) { time[m] = time[m - 1]; speed[m] = speed[m - 1]; gas[m] = gas[m - 1]; brake[m] = brake[m - 1]; }
  return { lap, time, speed, gas, brake, off, end: k };
}

// ── Virages ──────────────────────────────────────────────────────
/** Creux de vitesse du plateau, assez marqués des deux côtés. */
function speedDips(v) {
  const dips = [];
  let low = 0, high = 0, down = false;
  for (let m = 1; m < v.length; m++) {
    if (!down) {
      if (v[m] > v[high]) high = m;
      else if (v[high] - v[m] >= MIN_PROMINENCE) { down = true; low = m; }
    } else if (v[m] < v[low]) low = m;
    else if (v[m] - v[low] >= MIN_PROMINENCE) { dips.push({ peak: high, apex: low }); down = false; high = m; }
  }
  return dips;
}

function findCorners(cars, length) {
  const laps = cars.flatMap(c => c.clean), v = new Array(length + 1);
  for (let m = 0; m <= length; m++) v[m] = median(laps.map(l => l.speed[m]));
  const smooth = v.map((_, m) => { let s = 0, n = 0; for (let q = Math.max(0, m - 5); q <= Math.min(length, m + 5); q++) { s += v[q]; n++; } return s / n; });
  const dips = speedDips(smooth).filter(d => {
    // Une côte ralentit aussi : il faut que la majorité lève le pied.
    const lifted = laps.filter(l => { let n = 0; for (let m = d.peak; m <= d.apex; m++) if (l.gas[m] < 0.6 || l.brake[m]) n++; return n >= 5; });
    return lifted.length >= laps.length / 2;
  });
  // Chaque virage commence avant le premier pilote qui lève le pied, et finit où commence le suivant.
  const starts = dips.map((d, k) => {
    const floor = k ? dips[k - 1].apex + 15 : 0;
    const lifts = laps.map(l => { let m = d.apex; while (m > d.peak - 60 && m > floor && (l.gas[m] >= 0.6 && !l.brake[m])) m--; while (m > floor && (l.gas[m] < 0.6 || l.brake[m])) m--; return m; }).sort((a, b) => a - b);
    return Math.max(floor, Math.min(d.peak, lifts[Math.floor(lifts.length * 0.1)]) - 10);
  });
  return dips.map((d, k) => ({ from: k ? starts[k] : 0, brakeFrom: starts[k], apex: d.apex, to: k + 1 < dips.length ? starts[k + 1] : length }));
}

/** Un tour dans un virage. */
function measure(l, c, last) {
  let slow = Math.max(c.brakeFrom, c.apex - 60);
  for (let m = slow; m <= Math.min(c.to, c.apex + 60); m++) if (l.speed[m] < l.speed[slow]) slow = m;
  let lift = null, brake = null, braked = 0, full = null;
  for (let m = c.brakeFrom; m <= slow; m++) {
    if (lift === null && l.gas[m] < 0.5) lift = m;
    if (l.brake[m]) { brake ??= m; braked++; }
  }
  for (let m = lift ?? slow; m < c.to; m++) {
    if (l.gas[m] <= 0.95) continue;
    let held = true;
    for (let q = m; q < Math.min(c.to, m + 15); q++) if (l.gas[q] < 0.9) held = false;
    if (held) { full = m; break; }
  }
  // Moins de 5 m de frein : simple effleurement.
  if (braked < 5) { brake = null; braked = 0; }
  return { time: (last ? l.lap.time : l.time[c.to]) - l.time[c.from], entry: l.time[c.apex] - l.time[c.from], slow: l.speed[slow], lift, brake, braked, full, exit: l.speed[Math.max(slow, c.to - 5)] };
}

/** Calcul complet à partir des voitures lues ({ name, data, laps? }) : `laps` si les tours sont déjà découpés. */
function analyzeCars(cars, intervalMs) {
  const dt = intervalMs / 1000;
  for (const c of cars) c.laps ||= lapsOf(c.data, dt);
  const line = referenceLine(cars, dt);
  if (!line) return { corners: [], cars: [] };
  const length = line.length - 1, out = [];
  for (const c of cars) {
    const usual = median(c.laps.map(l => l.time)), limit = usual + Math.max(2, usual * 0.025);
    c.clean = c.laps.filter(l => l.time <= limit).map(l => project(c.data, l, line, dt)).filter(l => l && l.off <= MAX_OFF_LINE && l.end > length - 30);
    c.data = null;
  }
  const kept = cars.filter(c => c.clean.length >= MIN_CLEAN), most = Math.max(0, ...kept.map(c => c.clean.length));
  if (!kept.length) return { corners: [], cars: [] };
  const corners = findCorners(kept.filter(c => c.clean.length >= most * 0.6), length);
  for (const c of kept) {
    const per = corners.map((corner, k) => {
      const all = c.clean.map(l => measure(l, corner, k === corners.length - 1)), mid = key => median(all.map(a => a[key]).filter(v => v != null));
      const braking = all.filter(a => a.braked).length / all.length;
      return { time: round(mid('time'), 3), entry: round(mid('entry'), 3), best: round(Math.min(...all.map(a => a.time)), 3), slow: round(mid('slow'), 1), exit: round(mid('exit'), 1), lift: round(mid('lift'), 0), full: round(mid('full'), 0), braking: round(braking, 2), brake: braking >= 0.5 ? round(mid('brake'), 0) : null, braked: braking >= 0.5 ? round(median(all.filter(a => a.braked).map(a => a.braked)), 0) : 0 };
    });
    const speed = [], brake = [], lift = [];
    for (let m = 0; m <= length; m += TRACE_STEP) {
      speed.push(round(median(c.clean.map(l => l.speed[m])), 1));
      brake.push(c.clean.filter(l => l.brake[m]).length * 2 >= c.clean.length ? 1 : 0);
      lift.push(c.clean.filter(l => l.gas[m] < 0.5).length * 2 >= c.clean.length ? 1 : 0);
    }
    // Le meilleur tour propre, seul, avec les mêmes mesures.
    const top = c.clean.reduce((a, b) => b.lap.time < a.lap.time ? b : a), trace = pick => { const a = []; for (let m = 0; m <= length; m += TRACE_STEP) a.push(pick(m)); return a; };
    const one = corners.map((corner, k) => {
      const a = measure(top, corner, k === corners.length - 1), whole = v => v == null ? null : round(v, 0);
      return { time: round(a.time, 3), entry: round(a.entry, 3), slow: round(a.slow, 1), exit: round(a.exit, 1), lift: whole(a.lift), full: whole(a.full), braking: a.braked ? 1 : 0, brake: whole(a.brake), braked: a.braked };
    });
    out.push({ name: c.name, top: { time: Math.round(top.lap.time * 1000), corners: one, speed: trace(m => round(top.speed[m], 1)), brake: trace(m => top.brake[m] ? 1 : 0).join(''), lift: trace(m => top.gas[m] < 0.5 ? 1 : 0).join('') }, laps: c.laps.map(l => Math.round(l.time * 1000)), clean: c.clean.length, corners: per, speed, brake: brake.join(''), lift: lift.join('') });
  }
  const every = Math.max(1, Math.ceil(length / 500));
  return { length, step: TRACE_STEP, pathStep: every, path: line.filter((_, m) => m % every === 0).map(p => [round(p[0], 1), round(p[1], 1)]), corners, cars: out };
}

function buildCorners(file) {
  const cars = [];
  const head = readReplay(file, (name, data) => {
    let moving = 0;
    for (let i = 0; i < data.length; i += FIELDS) if (data[i + SPEED] > 40) moving++;
    if (moving > 1000) cars.push({ name, data });
  });
  return { v: VERSION, track: head.track, layout: head.layout, ...analyzeCars(cars, head.intervalMs) };
}

const inWorker = file => new Promise((resolve, reject) => {
  const w = new Worker(__filename, { workerData: { coachReplay: file } });
  w.once('message', m => m.error ? reject(new Error(m.error)) : resolve(m.data));
  w.once('error', reject);
  w.once('exit', code => reject(new Error('Analyse du replay interrompue (' + code + ').')));
});

/**
 * Accès aux mesures d'un dossier de replays.
 * `get(nom)` ne bloque jamais : { status: 'none' | 'building' | 'failed' | 'ready', data }.
 */
function createCornerStore({ dir, compute = inWorker, log = console.error }) {
  const running = new Map(), failed = new Map(), memory = new Map();
  let queue = Promise.resolve(); // un seul replay à la fois
  const stamp = st => `${VERSION}:${st.size}:${Math.floor(st.mtimeMs)}`;
  async function build(name) {
    const source = path.join(dir, name), key = stamp(await fs.promises.stat(source));
    if (running.get(name)?.key === key) return running.get(name).promise;
    const promise = queue.then(async () => {
      const data = { stamp: key, ...await compute(source) }, out = path.join(dir, name + '.corners.json'), tmp = `${out}.${process.pid}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify(data));
      await fs.promises.rename(tmp, out);
      return data;
    });
    queue = promise.catch(() => {});
    running.set(name, { key, promise });
    promise.then(() => failed.delete(name), e => { failed.set(name, key); log('Virage par virage :', name, e.message); }).finally(() => { if (running.get(name)?.promise === promise) running.delete(name); });
    return promise;
  }
  async function get(name) {
    const st = await fs.promises.stat(path.join(dir, name)).catch(() => null);
    if (!st || !st.isFile()) {
      // Replay effacé pour faire de la place : ses mesures restent pour l'historique.
      const old = await fs.promises.readFile(path.join(dir, name + '.corners.json'), 'utf8').then(JSON.parse).catch(() => null);
      return old && String(old.stamp).startsWith(VERSION + ':') ? { status: 'ready', data: old } : { status: 'none' };
    }
    const key = stamp(st), kept = memory.get(name);
    if (kept?.stamp === key) return { status: 'ready', data: kept };
    const broken = failed.get(name) === key;
    try {
      const data = JSON.parse(await fs.promises.readFile(path.join(dir, name + '.corners.json'), 'utf8'));
      if (data.stamp === key) {
        // Mesures d'avant le choix « meilleur tour » : elles servent pendant qu'on les refait.
        if (data.cars?.length && !data.cars[0].top) { if (!broken) build(name).catch(() => {}); return { status: 'ready', data }; }
        memory.delete(name); memory.set(name, data);
        if (memory.size > 4) memory.delete(memory.keys().next().value);
        return { status: 'ready', data };
      }
    } catch (_) { /* pas encore calculé, ou illisible : on refait */ }
    if (broken) return { status: 'failed' };
    build(name).catch(() => {});
    return { status: 'building' };
  }
  return { get, build };
}

if (!isMainThread && workerData?.coachReplay) {
  try { parentPort.postMessage({ data: buildCorners(workerData.coachReplay) }); }
  catch (e) { parentPort.postMessage({ error: e.message }); }
}

module.exports = { createCornerStore, buildCorners, analyzeCars, speedDips, FIELDS, MIN_CLEAN };
