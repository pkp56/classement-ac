'use strict';
// Course 2 au format différent (lot 4 repris du GDSP Race Manager, version
// manuelle). AC n'accepte qu'une section [RACE] : une course 2 de durée
// différente impose de réécrire le préréglage et de redémarrer le serveur, donc
// une déconnexion des pilotes. Ce module prépare cette réécriture, à lancer
// serveur arrêté : essais et qualifications désactivés (sections
// __CM_*_OFF, comme CM), durée ou tours de la course 2, pas de course
// supplémentaire à grille inversée, et grille tirée des résultats de la
// course 1. L'écriture passe par save.js (sauvegarde, vérifications, CM fermé).
const crypto = require('node:crypto');
const { readFiles } = require('./presets');
const { inspect } = require('./draft');
const { inspectExtra, trackParts } = require('./ini');
const { readRaceResult } = require('./race-results');
const { planRace2Grid } = require('./race2-grid');

function checkRaceMode(raceMode) {
  if (!raceMode || !['time', 'laps'].includes(raceMode.mode) || typeof raceMode.value !== 'string' || !/^\d{1,4}$/.test(raceMode.value) || Number(raceMode.value) <= 0) {
    throw new Error('Format de la course 2 invalide : minutes ou tours');
  }
  return { mode: raceMode.mode, value: raceMode.value };
}

async function prepareRace2({ root, id, resultsDir, file, raceMode, reverse = 0, sort = 'finish' }) {
  const mode = checkRaceMode(raceMode);
  const { config, entry } = await readFiles(root, id);
  const current = inspect(config);
  const extra = inspectExtra(config);
  const result = await readRaceResult(resultsDir, file);

  const track = trackParts(current.settings.SERVER?.TRACK || '')?.id || '';
  const layout = current.settings.SERVER?.CONFIG_TRACK || '';
  if (result.track && track && result.track.toLowerCase() !== track.toLowerCase()) throw new Error('Ce résultat vient d’un autre circuit que celui du serveur');
  if (result.layout && layout && result.layout.toLowerCase() !== layout.toLowerCase()) throw new Error('Ce résultat vient d’une autre configuration de circuit');
  if (extra.sessions.RACE === 'absente') throw new Error('Session de course absente du préréglage');

  const configChanges = [];
  for (const session of ['PRACTICE', 'QUALIFY']) {
    if (extra.sessions[session] === 'active') configChanges.push({ section: session, key: 'ENABLED', value: '0' });
  }
  if (extra.sessions.RACE === 'inactive') configChanges.push({ section: 'RACE', key: 'ENABLED', value: '1' });
  const reversed = current.settings.SERVER?.REVERSED_GRID_RACE_POSITIONS;
  if (reversed !== undefined && reversed !== '0') configChanges.push({ section: 'SERVER', key: 'REVERSED_GRID_RACE_POSITIONS', value: '0' });

  const grid = planRace2Grid({ entryText: entry, result, reverse, sort });
  return {
    configRevision: current.revision,
    entryRevision: crypto.createHash('sha256').update(entry, 'utf8').digest('hex'),
    configChanges,
    raceMode: mode,
    grid: { order: grid.order, reservations: grid.reservations },
    summary: {
      result: { file: result.file, date: result.date, track: result.track, layout: result.layout, drivers: result.drivers.length },
      sessionsOff: configChanges.filter(c => c.key === 'ENABLED' && c.value === '0').map(c => c.section),
      raceMode: mode,
      reverse: grid.reverse,
      sort: grid.sort,
      grid: grid.rows,
      reservations: grid.reservations.size
    }
  };
}

module.exports = { prepareRace2, checkRaceMode };
