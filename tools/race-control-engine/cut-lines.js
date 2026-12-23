'use strict';
// Lignes de cut : suites de points posées sur le plan d'un circuit (éditeur d'événement).
// Une voiture qui en franchit une prend un cut. Gardées par circuit ET variante,
// donc partagées par tous les événements qui roulent dessus. Le circuit lui-même
// n'est jamais modifié : seul le script servi reçoit les coordonnées.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { decodeFastLane } = require('../lib/drive-circuits');

const VALID = /^[A-Za-z0-9_.-]{1,120}$/;
const MAX_LINES = 40, MAX_POINTS = 60, MAX_TOTAL = 400, MIN_M = 1, MAX_M = 200, MAX_COORD = 50000;
const MAX_BYTES = 16 * 1024 * 1024;
const MAP_STEP_M = 3;

const bad = msg => Object.assign(new Error(msg), { status: 400 });
const safeId = s => VALID.test(s) && !/^\.+$/.test(s);
function trackKey(track, layout) {
  const t = String(track || ''), l = String(layout || '');
  if (!safeId(t) || (l && !safeId(l))) throw bad('Circuit ou variante non reconnu.');
  return t + '|' + l;
}

const coord = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;
const r2 = v => Math.round(v * 100) / 100;
/** Lignes validées : [{ name, points: [[x, z, y], …] }], en mètres du monde AC. */
function normalizeLines(raw) {
  if (!Array.isArray(raw)) throw bad('Lignes de cut invalides.');
  if (raw.length > MAX_LINES) throw bad(`Trop de lignes de cut (${MAX_LINES} au maximum).`);
  let total = 0;
  return raw.map((l, i) => {
    const name = String(l && l.name || '').replace(/[\u0000-\u001f"\\]+/g, ' ').trim().slice(0, 40) || 'Ligne ' + (i + 1);
    // Première version : une ligne simple { x1, z1, x2, z2, y }.
    const points = l && !l.points && 'x1' in l ? [[l.x1, l.z1, l.y], [l.x2, l.z2, l.y]] : l && l.points;
    if (!Array.isArray(points) || points.length < 2) throw bad(`${name} : il faut au moins deux points.`);
    if (points.length > MAX_POINTS) throw bad(`${name} : ${MAX_POINTS} points au maximum.`);
    if ((total += points.length) > MAX_TOTAL) throw bad(`Trop de points sur ce tracé (${MAX_TOTAL} au maximum).`);
    const out = points.map(p => {
      if (!Array.isArray(p) || !coord(p[0]) || !coord(p[1])) throw bad(`${name} : position invalide.`);
      return [r2(p[0]), r2(p[1]), coord(p[2]) ? r2(p[2]) : 0];
    });
    for (let k = 1; k < out.length; k++) {
      const len = Math.hypot(out[k][0] - out[k - 1][0], out[k][1] - out[k - 1][1]);
      if (len < MIN_M || len > MAX_M) throw bad(`${name} : il faut entre ${MIN_M} et ${MAX_M} m entre deux points.`);
    }
    return { name, points: out };
  });
}

/** Texte lu par le script Lua : « x,z,y,x,z,y,…;… ». */
const encodeLines = lines => lines.map(l => l.points.flat().map(v => v.toFixed(2)).join(',')).join(';');

function createCutLineStore({ file }) {
  if (!file || !path.isAbsolute(file)) throw new Error('Fichier des lignes de cut non configuré.');
  async function readAll() {
    try { return JSON.parse(await fs.promises.readFile(file, 'utf8')) || {}; }
    catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  }
  async function get(track, layout) {
    const all = await readAll(), key = trackKey(track, layout);
    return Object.hasOwn(all, key) ? normalizeLines(all[key]) : [];
  }
  async function set(track, layout, raw) {
    const key = trackKey(track, layout), lines = normalizeLines(raw), all = await readAll();
    if (lines.length) all[key] = lines; else delete all[key];
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.' + crypto.randomUUID() + '.tmp';
    await fs.promises.writeFile(tmp, JSON.stringify(all, null, 2), 'utf8');
    await fs.promises.rename(tmp, file);
    return lines;
  }
  return { get, set };
}

/**
 * Distances ligne AI → bords gauche et droit, écrites après les points :
 * int32 nombre, puis 18 float par point (5 = côté gauche, 6 = côté droit).
 */
function readSides(buf, count) {
  const start = 16 + count * 20;
  if (buf.length < start + 4 + count * 72 || buf.readInt32LE(start) !== count) return null;
  const sides = [];
  for (let i = 0; i < count; i++) {
    const o = start + 4 + i * 72, l = buf.readFloatLE(o + 20), r = buf.readFloatLE(o + 24);
    sides.push([l, r].map(v => (Number.isFinite(v) && v >= 0 && v <= 60 ? v : 0)));
  }
  return sides.some(s => s[0] + s[1] > 2) ? sides : null;
}

/** Plan en mètres : ligne AI [x, z, y], bords de piste [x, z]. */
function buildCutMap(buf) {
  const { points, lengthM } = decodeFastLane(buf);
  if (points.length < 3 || !points.every(p => [p.x, p.y, p.z].every(Number.isFinite)) || !(lengthM > 10)) throw new Error('ligne AI invalide');
  const sides = readSides(buf, points.length);
  const line = [], left = [], right = [], n = points.length;
  let next = 0;
  for (let i = 0; i < n; i++) {
    const p = points[i];
    if (p.d < next) continue;
    next = p.d + MAP_STEP_M;
    line.push([r2(p.x), r2(p.z), r2(p.y)]);
    // Le dernier enregistrement du fichier est parfois vide : pas de bord là.
    if (!sides || !(sides[i][0] + sides[i][1] > 0)) continue;
    const a = points[(i + n - 1) % n], b = points[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1, fx = (b.x - a.x) / len, fz = (b.z - a.z) / len;
    // Vu du dessus (x à droite, z vers le bas), la droite du sens de marche est (-fz, fx).
    left.push([r2(p.x + fz * sides[i][0]), r2(p.z - fx * sides[i][0])]);
    right.push([r2(p.x - fz * sides[i][1]), r2(p.z + fx * sides[i][1])]);
  }
  return { lengthM: Math.round(lengthM), line, left, right };
}

/** Virages nommés de sections.ini, placés au milieu de leur section. */
function readCorners(text, map) {
  const out = [];
  for (const block of String(text).split(/^\s*\[/m).slice(1)) {
    const v = k => (new RegExp('^\\s*' + k + '\\s*=([^\\r\\n;]*)', 'mi').exec(block) || [])[1];
    const a = Number(v('IN')), b = Number(v('OUT')), name = String(v('TEXT') || '').trim().slice(0, 60);
    if (!name || !(a >= 0 && a <= 1 && b >= 0 && b <= 1)) continue;
    const mid = (a <= b ? (a + b) / 2 : (a + b + 1) / 2) % 1;
    const p = map.line[Math.min(map.line.length - 1, Math.floor(mid * map.line.length))];
    out.push({ name, x: p[0], z: p[1] });
    if (out.length >= 60) break;
  }
  return out;
}

async function readFirst(files, encoding) {
  for (const f of files) {
    try {
      const st = await fs.promises.stat(f);
      if (st.isFile() && st.size <= MAX_BYTES) return await fs.promises.readFile(f, encoding);
    } catch (_) { /* absent ici : suivant */ }
  }
  return null;
}

/** Plan du circuit dans la première racine qui l'a, sinon null. `base` = son dossier, à ne pas envoyer. */
async function loadCutMap(roots, track, layout) {
  trackKey(track, layout);
  for (const root of roots || []) {
    if (!root || !path.isAbsolute(root)) continue;
    const base = path.join(root, 'tracks', track);
    // Avec variante, jamais la ligne d'un autre tracé.
    const buf = await readFirst(layout ? [path.join(base, layout, 'ai', 'fast_lane.ai'), path.join(base, 'ai', layout, 'fast_lane.ai')] : [path.join(base, 'ai', 'fast_lane.ai')]);
    if (!buf) continue;
    let map;
    try { map = buildCutMap(buf); } catch (_) { continue; }
    const ini = await readFirst([path.join(base, layout || '', 'data', 'sections.ini')], 'utf8');
    return { base, ...map, corners: ini ? readCorners(ini, map) : [] };
  }
  return null;
}

/** Hauteur de la piste la plus proche : point de départ du dessin en jeu. */
function withHeights(lines, map) {
  if (!map) return lines;
  const height = (x, z) => {
    let best = Infinity, y = 0;
    for (const p of map.line) { const d = (p[0] - x) ** 2 + (p[1] - z) ** 2; if (d < best) { best = d; y = p[2]; } }
    return y;
  };
  return lines.map(l => ({ ...l, points: l.points.map(([x, z]) => [x, z, height(x, z)]) }));
}

module.exports = { createCutLineStore, normalizeLines, encodeLines, buildCutMap, readCorners, loadCutMap, withHeights };
