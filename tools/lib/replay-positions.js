'use strict';
/**
 * Positions des voitures extraites d'un replay `.acreplay`, pour rejouer la course
 * sur la carte du circuit (onglet Circuit).
 *
 * Le replay brut fait souvent plusieurs centaines de Mo : on ne le lit qu'une fois,
 * côté serveur, pour en dériver `<nom>.positions.json` (quelques centaines de Ko) :
 * un échantillon toutes les `stepMs` par voiture (position x/z, cap, numéro de tour),
 * plus la ligne rapide du circuit (`fast_lane.ai` du mod installé) et ses bornes,
 * dans le repère monde d'Assetto Corsa. Le navigateur applique ensuite la même
 * projection que la fiche circuit (VIEW 1000×560, marge 34) : le tracé du replay se
 * superpose exactement à celui de l'onglet Circuit.
 *
 * Le fichier dérivé est reconstruit quand le `.acreplay` est plus récent que lui.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const { parseAcreplay } = require('./acreplay');
const { readFastLane } = require('./read-fast-lane');
const { findLocalFastLane } = require('./local-circuits');

const DEFAULT_HZ = 2;
const MAX_SOURCE_BYTES = Number(process.env.REPLAY_POSITIONS_MAX_BYTES || 1.5 * 1024 ** 3);
const MAX_LINE_POINTS = 600;

function roundTo(value, decimals) {
  const k = Math.pow(10, decimals);
  return Math.round(value * k) / k;
}

/** Un échantillon toutes les ~1/hz secondes pour chaque voiture. */
function sampleReplay(parsed, { hz = DEFAULT_HZ } = {}) {
  const intervalMs = parsed.intervalMs;
  const stepFrames = Math.max(1, Math.round(1000 / Math.max(0.5, hz) / intervalMs));
  const stepMs = stepFrames * intervalMs;
  const durationMs = Math.max(0, parsed.frames - 1) * intervalMs;
  const cars = parsed.cars.map(car => {
    const count = Math.floor(Math.max(0, car.frames - 1) / stepFrames) + 1;
    const samples = new Array(count);
    const laps = new Array(count);
    for (let k = 0; k < count; k++) {
      const i = Math.min(car.frames - 1, k * stepFrames);
      if (i < 0) { samples[k] = null; laps[k] = 0; continue; }
      // Hors piste avant connexion ou après déconnexion : aucune position à afficher.
      const onTrack = car.connected[i] !== 0 || car.x[i] !== 0 || car.z[i] !== 0;
      samples[k] = onTrack ? [roundTo(car.x[i], 1), roundTo(car.z[i], 1), roundTo(car.heading[i], 2)] : null;
      laps[k] = car.lap[i];
    }
    return {
      name: car.name, team: car.team, nation: car.nation, carId: car.carId, livery: car.livery,
      samples, laps, lapTimes: car.laps
    };
  });
  return {
    v: 1, intervalMs, frames: parsed.frames, durationMs, stepMs, stepFrames,
    track: { id: parsed.track, layout: parsed.trackConfig }, line: null, cars
  };
}

/** Ligne rapide (plan horizontal x/z) et bornes monde, pour la projection côté client. */
function trackLineFromFastLane(file) {
  const lane = readFastLane(file);
  const points = lane.points;
  if (!points.length) throw new Error('fast_lane.ai sans points.');
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
  }
  const step = Math.max(1, Math.ceil(points.length / MAX_LINE_POINTS));
  const line = [];
  for (let i = 0; i < points.length; i += step) line.push([roundTo(points[i].x, 1), roundTo(points[i].z, 1)]);
  line.push(line[0]);
  return { bounds: { minX, maxX, minZ, maxZ }, points: line, lengthM: Math.round(lane.lengthM) };
}

/** Analyse un `.acreplay` et renvoie l'objet à servir au navigateur. */
async function buildPositions(sourcePath, { roots = [], hz = DEFAULT_HZ } = {}) {
  const stat = await fs.stat(sourcePath);
  if (stat.size > MAX_SOURCE_BYTES) {
    throw Object.assign(new Error('Replay trop volumineux pour être analysé sur ce serveur.'), { status: 413 });
  }
  const parsed = parseAcreplay(await fs.readFile(sourcePath));
  const data = sampleReplay(parsed, { hz });
  const lineFile = await findLocalFastLane({ roots, trackId: parsed.track, layoutId: parsed.trackConfig });
  if (lineFile) {
    try { data.line = trackLineFromFastLane(lineFile); }
    catch (error) { data.lineError = error.message; }
  }
  return data;
}

function positionsPath(dir, name) { return path.join(dir, `${name}.positions.json`); }
function safeReplayName(name) {
  return typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9 _().-]{0,180}\.acreplay$/i.test(name);
}

/**
 * Monte `GET /api/replays/:name/positions.json` : sert le fichier dérivé, en le
 * construisant (une seule fois, même si plusieurs visiteurs le demandent ensemble)
 * quand il manque ou quand le `.acreplay` a été remplacé.
 */
function mountReplayPositions(app, { dir, roots = [], hz = DEFAULT_HZ } = {}) {
  const building = new Map();

  async function build(name) {
    const out = positionsPath(dir, name);
    const data = await buildPositions(path.join(dir, name), { roots, hz });
    await fs.mkdir(dir, { recursive: true });
    const tmp = `${out}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data));
    await fs.rename(tmp, out);
    return data;
  }

  async function get(name) {
    const source = path.join(dir, name), out = positionsPath(dir, name);
    const [src, derived] = await Promise.all([fs.stat(source).catch(() => null), fs.stat(out).catch(() => null)]);
    if (!src || !src.isFile()) return { status: 404 };
    if (derived && derived.size > 2 && derived.mtimeMs >= src.mtimeMs) {
      try {
        return { data: JSON.parse(await fs.readFile(out, 'utf8')), etag: `"${derived.size}-${Math.floor(derived.mtimeMs)}"` };
      } catch (_) { /* fichier dérivé illisible : on le reconstruit */ }
    }
    if (!building.has(name)) {
      const pending = build(name).then(data => ({ data })).finally(() => building.delete(name));
      building.set(name, pending);
    }
    return building.get(name);
  }

  app.get('/api/replays/:name/positions.json', async (req, res) => {
    let name;
    try { name = decodeURIComponent(req.params.name); } catch (_) { return res.sendStatus(400); }
    if (!safeReplayName(name)) return res.sendStatus(404);
    try {
      const result = await get(name);
      if (result.status === 404) return res.sendStatus(404);
      res.set('Cache-Control', 'no-cache');
      if (result.etag) {
        res.set('ETag', result.etag);
        if (req.headers['if-none-match'] === result.etag) return res.status(304).end();
      }
      return res.json(result.data);
    } catch (error) {
      console.error('Replay positions failed:', error.message);
      return res.status(error.status || 422).json({ error: error.message || 'Analyse du replay impossible.' });
    }
  });

  return { build, get };
}

module.exports = { mountReplayPositions, buildPositions, sampleReplay, trackLineFromFastLane, positionsPath, safeReplayName };
