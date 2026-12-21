'use strict';
// Résultats d'acServer (`<server>/results/*.json`), lus pour reconstruire la
// grille d'une course 2 au format différent. Repris du GDSP Race Manager.
// Un fichier illisible ou incomplet est ignoré, jamais interprété.
const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_BYTES = 16 * 1024 * 1024;
const VALID_FILE = /^[a-zA-Z0-9_. -]{1,120}\.json$/;

function parseRaceResult(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Résultat illisible : ce n’est pas du JSON'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Résultat illisible');
  if (String(data.Type || '').toUpperCase() !== 'RACE') throw new Error('Ce résultat n’est pas une course');
  if (!Array.isArray(data.Result) || !data.Result.length || data.Result.length > 200) throw new Error('Résultat vide ou invalide');
  const seenCar = new Set(), seenGuid = new Set();
  const drivers = data.Result.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error('Résultat invalide : entrée ' + (index + 1));
    const carId = item.CarId;
    if (!Number.isSafeInteger(carId) || carId < 0 || carId > 999 || seenCar.has(carId)) throw new Error('Résultat avec place manquante ou en double');
    seenCar.add(carId);
    const guid = typeof item.DriverGuid === 'string' ? item.DriverGuid.trim() : '';
    if (guid && (!/^[0-9A-Za-z_-]{1,64}$/.test(guid) || seenGuid.has(guid))) throw new Error('Identifiant de pilote invalide ou en double');
    if (guid) seenGuid.add(guid);
    return {
      carId,
      guid,
      name: String(item.DriverName || '').replace(/[\x00-\x1f]/g, '').trim().slice(0, 64),
      carModel: String(item.CarModel || '').slice(0, 120),
      totalTime: Number(item.TotalTime) || 0,
      bestLap: Number(item.BestLap) || 0,
      disqualified: item.Disqualified === true
    };
  });
  return {
    track: typeof data.TrackName === 'string' ? data.TrackName.slice(0, 120) : '',
    layout: typeof data.TrackConfig === 'string' ? data.TrackConfig.slice(0, 120) : '',
    date: typeof data.Date === 'string' ? data.Date.slice(0, 40) : null,
    drivers
  };
}

async function readRaceResult(dir, file) {
  if (!VALID_FILE.test(String(file || ''))) throw new Error('Fichier de résultats invalide');
  const target = path.join(dir, file);
  const stat = await fs.lstat(target).catch(() => null);
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) throw new Error('Fichier de résultats introuvable');
  if (stat.size === 0 || stat.size > MAX_BYTES) throw new Error('Fichier de résultats vide ou trop volumineux');
  return { file, mtime: stat.mtimeMs, ...parseRaceResult(await fs.readFile(target, 'utf8')) };
}

// Les dernières courses, de la plus récente à la plus ancienne.
async function listRaceResults(dir, { limit = 10 } = {}) {
  let names;
  try { names = await fs.readdir(dir); } catch { return []; }
  const files = [];
  for (const name of names) {
    if (!VALID_FILE.test(name)) continue;
    const stat = await fs.lstat(path.join(dir, name)).catch(() => null);
    if (!stat || !stat.isFile() || stat.size === 0 || stat.size > MAX_BYTES) continue;
    files.push({ name, mtime: stat.mtimeMs });
  }
  files.sort((a, b) => b.mtime - a.mtime);
  const out = [];
  for (const { name } of files) {
    if (out.length >= limit) break;
    try {
      const r = await readRaceResult(dir, name);
      out.push({ file: r.file, mtime: r.mtime, date: r.date, track: r.track, layout: r.layout, drivers: r.drivers.length });
    } catch { /* pas une course, ou fichier en cours d'écriture */ }
  }
  return out;
}

module.exports = { parseRaceResult, readRaceResult, listRaceResults, VALID_FILE };
