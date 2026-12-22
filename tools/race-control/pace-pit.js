'use strict';
// Pace car fantôme : tracé de rentrée au stand, lu dans pit_lane.ai du circuit.
// Le script de départ lancé ne peut pas lire ce tracé par une fonction CSP : le
// site lui envoie la première moitié de la voie des stands (une soixantaine de
// points) et l'endroit du tour où elle quitte la piste.
const fs = require('node:fs');
const path = require('node:path');
const { decodeFastLane } = require('../lib/drive-circuits');

const VALID = /^[A-Za-z0-9_.-]{1,120}$/;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_LENGTH_M = 1000;
const STEP_M = 8;
const cache = new Map();

function readLine(file) {
  const st = fs.statSync(file);
  if (!st.isFile() || st.size > MAX_BYTES) throw new Error('ligne AI invalide');
  return decodeFastLane(fs.readFileSync(file)).points;
}

function buildPacePit(fast, pit) {
  if (fast.length < 3 || pit.length < 3) return null;
  if (![...fast, ...pit].every(p => [p.x, p.y, p.z].every(Number.isFinite))) return null;
  const last = fast[fast.length - 1];
  const lap = last.d + Math.hypot(fast[0].x - last.x, fast[0].z - last.z);
  let best = Infinity, at = 0;
  for (const p of fast) {
    const d = Math.hypot(p.x - pit[0].x, p.z - pit[0].z);
    if (d < best) { best = d; at = p.d / lap; }
  }
  // Un tracé qui ne part pas de la piste ferait sauter la voiture d'un coup.
  if (best > 25) return null;
  const end = Math.min(pit[pit.length - 1].d / 2, MAX_LENGTH_M);
  if (end < 60) return null;
  const points = [];
  let next = 0;
  for (const p of pit) {
    if (p.d > end) break;
    if (p.d >= next) { points.push([p.x, p.y, p.z].map(v => v.toFixed(2)).join(',')); next = p.d + STEP_M; }
  }
  return { pitAt: Number(at.toFixed(5)), pitPath: points.join(';') };
}

/** Tracé du circuit d'un événement, ou null si aucune racine ne l'a. */
function findPacePit(roots, track, layout) {
  if (!VALID.test(String(track || '')) || /^\.+$/.test(track)) return null;
  if (layout && (!VALID.test(layout) || /^\.+$/.test(layout))) return null;
  for (const root of roots || []) {
    if (!root || !path.isAbsolute(root)) continue;
    const base = path.join(root, 'tracks', track);
    for (const dir of layout ? [path.join(base, layout, 'ai'), path.join(base, 'ai', layout)] : [path.join(base, 'ai')]) {
      const fastFile = path.join(dir, 'fast_lane.ai'), pitFile = path.join(dir, 'pit_lane.ai');
      try {
        const key = [fastFile, pitFile].map(f => fs.statSync(f).mtimeMs).join('|');
        const known = cache.get(dir);
        if (known && known.key === key) { if (known.value) return known.value; continue; }
        const value = buildPacePit(readLine(fastFile), readLine(pitFile));
        cache.set(dir, { key, value });
        if (value) return value;
      } catch (_) { /* absent ou illisible ici : racine suivante */ }
    }
  }
  return null;
}

module.exports = { findPacePit, buildPacePit };
