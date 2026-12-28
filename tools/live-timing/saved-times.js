'use strict';
/**
 * Temps du Live gardés sur disque : un redémarrage du site ne les efface pas.
 * Un petit fichier JSON par serveur. Il contient les identifiants Steam, il
 * reste donc dans le dossier privé du site et n'est jamais envoyé au navigateur.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** Contenu du fichier, ou null s'il est absent ou illisible. */
function readSavedTimes(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && data.track && Array.isArray(data.times) && Array.isArray(data.cars) ? data : null;
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('live-timing: temps conservés illisibles —', e.message);
    return null;
  }
}

function writeSavedTimes(file, data) {
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(data), 'utf8');
    fs.renameSync(temp, file);
  } catch (e) {
    // Le direct continue même si le disque refuse l'écriture.
    console.error('live-timing: temps conservés non enregistrés —', e.message);
    try { fs.unlinkSync(temp); } catch (err) { /* jamais créé */ }
  }
}

/** Reprend les temps d'une séance archivée (l'archive n'a pas d'identifiant Steam). */
function timesFromArchive(row) {
  const snap = row && row.snapshot;
  if (!snap || !Array.isArray(snap.storedTimes) || !row.track) return null;
  const times = snap.storedTimes.filter(r => r && r.name && r.model && r.laps > 0).map((r, i) => [
    JSON.stringify(['instance:archive' + i, r.model]),
    {
      name: r.name, team: r.team || '', model: r.model, laps: r.laps, totalLapMs: (r.averageLapMs || 0) * r.laps,
      lastLapMs: r.lastLapMs || null, lastLapCuts: r.lastLapCuts || 0, bestLapMs: r.bestLapMs || null,
      topSpeedKmh: r.topSpeedKmh ?? null, pitStops: r.pitStops ?? null, identityUncertain: !!r.identityUncertain
    }
  ]);
  return times.length ? { track: row.track, trackConfig: row.track_config || null, times, cars: [] } : null;
}

module.exports = { readSavedTimes, writeSavedTimes, timesFromArchive };
