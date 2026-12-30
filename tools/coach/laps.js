'use strict';
/*
 * Tours d'essais et de qualifs envoyés par csp/gdsp_coach.lua, un par un, depuis
 * le PC de chaque pilote. Ils servent à « Mon coach » avant la course : pas
 * besoin de replay, ni que les pilotes aient roulé ensemble.
 *
 * Rangement : <dir>/<circuit>~<tracé>~<voiture>/<pilote>.json.gz, avec les 5
 * meilleurs tours et les 10 derniers. Rien ne va dans la base ni dans les
 * classements. Le SteamID n'est pas gardé (identifiant public du site).
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { analyzeCars, FIELDS, MIN_CLEAN } = require('./corners');
const { practiceFor } = require('./corner-advice');
const { pseudonymizeGuid } = require('../commission/store');

const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);
const BEST = 5, RECENT = 10;
const KEEP_MS = 45 * 86400000;      // un tour plus vieux ne sert plus
const SHOW_MS = 10 * 86400000;      // bilan d'essais affiché tant qu'il est récent
const BEFORE_MS = 14 * 86400000;    // essais rattachés à une soirée de course
const MAX_FILES = 3000;
const RIVALS = 12;                  // pilotes les plus rapides comparés, pour borner le calcul
const JOURNAL = 60;
const ADMIN_ROWS = 40;
const FRAME = 20;                   // ms entre deux points relus
const SAFE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,79}$/;

const text = (v, max) => String(v ?? '').normalize('NFC').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, max);
const slug = v => String(v || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
const bare = v => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const median = list => { const a = [...list].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };

/** « dt,dx,dz,vitesse×10,accélérateur %,frein % » ; écarts en ms et en cm depuis le point précédent. */
function decode(points) {
  const out = [];
  let ms = 0, x = 0, z = 0;
  for (const part of points.split(';')) {
    const v = part.split(',').map(Number);
    if (v.length !== 6 || !v.every(Number.isInteger)) return null;
    ms += v[0]; x += v[1]; z += v[2];
    if (v[0] < 0 || (out.length && !v[0]) || v[3] < 0 || v[3] > 6000 || v[4] < 0 || v[4] > 100 || v[5] < 0 || v[5] > 100) return null;
    out.push([ms, x / 100, z / 100, v[3] / 10, v[4] / 100, v[5] / 100]);
  }
  return out;
}

/** Tour utilisable, ou la raison du refus. */
function check(p) {
  if (!p || typeof p !== 'object' || p.kind !== 'lap' || p.v !== 1) return { error: 'Tour invalide.' };
  if (!/^7656119\d{10}$/.test(String(p.guid || ''))) return { error: 'Pilote inconnu.' };
  if (!SAFE.test(p.track) || !SAFE.test(p.car) || (p.layout && !SAFE.test(p.layout))) return { error: 'Circuit ou voiture invalide.' };
  if (!['practice', 'qualify', ''].includes(p.session)) return { error: 'Seuls les essais et les qualifs sont gardés.' };
  if (!Number.isInteger(p.time) || p.time < 15000 || p.time > 1800000) return { error: 'Temps invalide.' };
  const points = typeof p.points === 'string' ? decode(p.points) : null;
  if (!points || points.length < 100 || points.length > 16000) return { error: 'Tracé invalide.' };
  // Le tracé doit couvrir le tour entier et coller à la vitesse.
  const first = points[0], last = points[points.length - 1];
  if (first[0] > 1000 || last[0] > p.time + 200 || p.time - last[0] > 1500) return { error: 'Tour incomplet.' };
  let length = 0, bySpeed = 0;
  for (let i = 1; i < points.length; i++) {
    length += Math.hypot(points[i][1] - points[i - 1][1], points[i][2] - points[i - 1][2]);
    bySpeed += (points[i][3] + points[i - 1][3]) / 7.2 * (points[i][0] - points[i - 1][0]) / 1000;
  }
  if (length < 300 || Math.abs(length - bySpeed) > bySpeed * 0.1) return { error: 'Tracé incohérent.' };
  return { ok: true };
}

/** Voiture au format de corners.js : tours mis bout à bout, un point toutes les 20 ms. */
function toCar(pilot) {
  const laps = [], parts = [];
  let at = 0;
  for (const l of pilot.laps) {
    const pts = decode(l.points), n = Math.floor(l.time / FRAME), data = new Float32Array((n + 1) * FIELDS);
    for (let i = 0, k = 0; i <= n; i++) {
      const t = i * FRAME;
      while (k < pts.length - 2 && pts[k + 1][0] < t) k++;
      const a = pts[k], b = pts[k + 1], u = (t - a[0]) / (b[0] - a[0]);
      // Avant le premier point et après le dernier, on prolonge en ligne droite.
      const mix = j => a[j] + (b[j] - a[j]) * u, near = u < 0.5 ? a : b;
      data.set([mix(1), mix(2), Math.max(0, mix(3)), near[4], near[5] > 0.05 ? 1 : 0, t], i * FIELDS);
    }
    laps.push({ from: at, to: at + n, time: l.time / 1000 });
    parts.push(data); at += n + 1;
  }
  const data = new Float32Array(at * FIELDS);
  let o = 0;
  for (const p of parts) { data.set(p, o); o += p.length; }
  return { name: pilot.id, data, laps };
}

/** Pilotes d'un même circuit et d'une même voiture -> bilan de `id`. */
function analyzePilots(pilots, id) {
  return practiceFor(analyzeCars(pilots.map(toCar), FRAME), id, Object.fromEntries(pilots.map(p => [p.id, p.name])));
}

const inWorker = (pilots, id) => new Promise((resolve, reject) => {
  const w = new Worker(__filename, { workerData: { coachPilots: pilots, id } });
  w.once('message', m => m.error ? reject(new Error(m.error)) : resolve(m.data));
  w.once('error', reject);
  w.once('exit', code => reject(new Error('Calcul interrompu (' + code + ').')));
});

function createLapStore({ dir, compute = inWorker, now = Date.now }) {
  let queue = Promise.resolve();    // une écriture à la fois
  let files = null;                 // nombre de fichiers, compté une fois
  const results = new Map();        // clé -> { stamp, promise }
  const journal = [];               // derniers messages du jeu, pour l'admin (perdus au redémarrage)
  const note = (p, kind, more = {}) => {
    journal.unshift({ at: now(), kind, name: text(p?.name, 60), track: text(p?.trackName || p?.track, 80), ...more });
    if (journal.length > JOURNAL) journal.pop();
  };

  const load = async file => JSON.parse(await gunzip(await fs.promises.readFile(file), { maxOutputLength: 32 * 1024 * 1024 }));
  async function list() {
    const out = [];
    for (const combo of await fs.promises.readdir(dir).catch(() => [])) for (const f of await fs.promises.readdir(path.join(dir, combo)).catch(() => [])) {
      if (!f.endsWith('.json.gz')) continue;
      const file = path.join(dir, combo, f), st = await fs.promises.stat(file).catch(() => null);
      if (st) out.push({ combo, file, pilot: f.slice(0, -8), at: st.mtimeMs });
    }
    return out;
  }
  async function purge() {
    const all = (await list()).sort((a, b) => b.at - a.at), old = now() - KEEP_MS;
    const drop = all.filter((f, i) => f.at < old || i >= MAX_FILES - 100);
    for (const f of drop) { await fs.promises.rm(f.file, { force: true }); await fs.promises.rmdir(path.dirname(f.file)).catch(() => {}); }
    files = all.length - drop.length;
  }

  async function write(p) {
    const id = pseudonymizeGuid(p.guid), combo = [p.track, p.layout, p.car].map(slug).join('~'), file = path.join(dir, combo, id + '.json.gz');
    const kept = await load(file).catch(() => null);
    if (!kept) {
      if (files === null || files >= MAX_FILES) await purge();
      files++;
    }
    const at = now(), laps = (kept?.laps || []).filter(l => l.at > at - KEEP_MS);
    // Le script renvoie un tour resté sans réponse.
    if (laps.some(l => l.time === p.time && l.points === p.points)) return { ok: true, duplicate: true };
    laps.push({ time: p.time, at, session: p.session, points: p.points });
    const best = new Set([...laps].sort((a, b) => a.time - b.time).slice(0, BEST)), recent = new Set(laps.slice(-RECENT));
    const data = { v: 1, id, name: text(p.name, 60), track: text(p.track, 80), layout: text(p.layout, 80), trackName: text(p.trackName, 80), car: text(p.car, 80), laps: laps.filter(l => best.has(l) || recent.has(l)) };
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, await gzip(JSON.stringify(data)));
    await fs.promises.rename(tmp, file);
    return { ok: true };
  }
  function add(payload) {
    const checked = check(payload);
    if (checked.error) { note(payload, 'refused', { error: checked.error }); return Promise.resolve({ ok: false, error: checked.error }); }
    const done = queue.then(() => write(payload)).then(r => { if (!r.duplicate) note(payload, 'lap', { time: payload.time }); return r; });
    queue = done.catch(() => {});
    return done;
  }

  const fastest = p => Math.min(...p.laps.map(l => l.time));
  /** Bilan de `id` parmi les pilotes d'un même circuit et d'une même voiture. */
  async function analyze(pilots, id) {
    const me = pilots.find(p => p.id === id);
    if (!me?.laps.length) return { status: 'none' };
    // Les tours retenus par l'analyse : ceux proches du rythme habituel du pilote.
    const usual = median(me.laps.map(l => l.time)), regular = me.laps.filter(l => l.time <= usual + Math.max(2000, usual * 0.025)).length;
    const head = { track: me.trackName || [me.track, me.layout].filter(Boolean).join(' · '), at: Math.max(...me.laps.map(l => l.at)), bestLap: fastest(me), need: MIN_CLEAN, done: regular };
    if (regular < MIN_CLEAN) return { ...head, status: 'short' };
    const rivals = pilots.filter(p => p !== me && p.laps.length >= MIN_CLEAN).sort((a, b) => fastest(a) - fastest(b));
    return { ...head, ...await compute([me, ...rivals.slice(0, RIVALS)], id), capped: rivals.length > RIVALS };
  }
  const loadAll = async found => (await Promise.all(found.map(f => load(f.file).catch(() => null)))).filter(Boolean);

  /** Bilan du circuit de la prochaine manche (`tracks`), sinon de celui où le pilote a roulé en dernier. `since` : fin de sa dernière course. */
  async function report(id, { since = 0, tracks = [] } = {}) {
    const stored = await list(), wanted = new Set(tracks.map(bare)), next = f => wanted.has(bare(f.combo.split('~').slice(0, 2).join('')));
    const mine = stored.filter(f => f.pilot === id && f.at > Math.max(since, now() - SHOW_MS)).sort((a, b) => next(b) - next(a) || b.at - a.at)[0];
    if (!mine) return { status: 'none' };
    const all = stored.filter(f => f.combo === mine.combo), stamp = all.map(f => f.combo + f.pilot + f.at).sort().join('|');
    let hit = results.get(id);
    if (hit?.stamp !== stamp) {
      const promise = loadAll(all).then(pilots => analyze(pilots, id));
      hit = { stamp, promise };
      results.delete(id); results.set(id, hit);
      if (results.size > 60) results.delete(results.keys().next().value);
      promise.catch(() => { if (results.get(id) === hit) results.delete(id); });
    }
    return hit.promise;
  }

  /**
   * Essais d'avant une soirée passée, pour l'historique. Les tours sont effacés
   * après 45 jours : le premier bilan complet est donc gardé dans `<dir>/_bilans`.
   */
  const past = new Map();
  function before(id, { day, track }) {
    const key = [day, bare(track)].join('~') + '.json', file = path.join(dir, '_bilans', slug(id), key), end = Date.parse(day + 'T23:59:59');
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || !bare(track) || !Number.isFinite(end)) return Promise.resolve({ status: 'none' });
    let running = past.get(file);
    if (!running) {
      running = (async () => {
        const kept = await fs.promises.readFile(file, 'utf8').then(JSON.parse).catch(() => null);
        if (kept?.status === 'ready') return kept;
        if (now() - end > KEEP_MS) return { status: 'none' };
        const stored = await list(), mine = stored.filter(f => f.pilot === id && bare(f.combo.split('~')[0]) === bare(track) && f.at > end - BEFORE_MS).sort((a, b) => b.at - a.at)[0];
        if (!mine) return { status: 'none' };
        const pilots = (await loadAll(stored.filter(f => f.combo === mine.combo))).map(p => ({ ...p, laps: p.laps.filter(l => l.at <= end && l.at > end - BEFORE_MS) }));
        const data = await analyze(pilots.filter(p => p.laps.length), id);
        // Le soir même, des tours peuvent encore arriver.
        if (data.status === 'ready' && now() > end) {
          await fs.promises.mkdir(path.dirname(file), { recursive: true });
          const tmp = `${file}.${process.pid}.tmp`;
          await fs.promises.writeFile(tmp, JSON.stringify(data));
          await fs.promises.rename(tmp, file);
        }
        return data;
      })().finally(() => past.delete(file));
      past.set(file, running);
    }
    return running;
  }
  /** Pour l'admin : pilotes dont des tours sont rangés, du plus récent au plus ancien, et derniers messages du jeu. */
  async function overview() {
    const all = (await list()).sort((a, b) => b.at - a.at), rows = [];
    for (const f of all.slice(0, ADMIN_ROWS)) {
      const p = await load(f.file).catch(() => null);
      if (p?.laps?.length) rows.push({ name: p.name, track: p.trackName || [p.track, p.layout].filter(Boolean).join(' · '), car: p.car, laps: p.laps.length, best: Math.min(...p.laps.map(l => l.time)), at: Math.max(...p.laps.map(l => l.at)) });
    }
    return { total: all.length, pilots: rows, journal };
  }
  /** Meilleur tour propre de chaque pilote sur un circuit, pour la page de l'événement. `same` compare un circuit et un tracé. */
  async function times({ same, session, from, to }) {
    const found = (await list()).filter(f => { const [track, layout] = f.combo.split('~'); return f.at >= from && same(track, layout); });
    return (await loadAll(found)).flatMap(p => {
      const laps = p.laps.filter(l => l.at >= from && l.at <= to && (l.session || 'practice') === session);
      return laps.length ? [{ id: p.id, name: p.name, model: p.car, best: fastest({ laps }) }] : [];
    });
  }
  return { dir, times, add, report, before, overview, ping: p => note(p, 'ping') };
}

if (!isMainThread && workerData?.coachPilots) {
  try { parentPort.postMessage({ data: analyzePilots(workerData.coachPilots, workerData.id) }); }
  catch (e) { parentPort.postMessage({ error: e.message }); }
}

module.exports = { createLapStore, analyzePilots, check, decode };
