'use strict';
// GDSP Race Control — course 2 avec redémarrage : un nouvel événement tiré du
// dernier lancement du serveur et d'un résultat de course (results/*.json).
// Essais et qualifs coupés, nouveau format, une place réservée à chaque pilote
// dans l'ordre de la grille. L'événement d'origine n'est pas modifié.
const crypto = require('node:crypto');
const { parseEntries } = require('../server-manager/entry-list');
const { planRace2Grid } = require('../server-manager/race2-grid');

const lastPart = v => String(v || '').split('/').pop().toLowerCase();
/** « Lola Spa » → « Lola Spa – Course 2 », puis « – Course 3 »… */
function nextName(name) {
  const m = /^(.*) – Course (\d{1,2})$/.exec(name), suffix = ' – Course ' + (m ? Number(m[2]) + 1 : 2);
  return (m ? m[1] : name).slice(0, 60 - suffix.length).trim() + suffix;
}
const sameTrack = (result, event) => lastPart(result.track) === lastPart(event.track) && (!result.layout || !event.layout || lastPart(result.layout) === lastPart(event.layout));

function planRace2({ event, entryText, result, mode, value, reverse = 0, sort = 'finish', waitSec = 180 }) {
  const n = Number(value);
  if (!['time', 'laps'].includes(mode) || !Number.isInteger(n) || n < 1 || n > (mode === 'laps' ? 200 : 600)) throw new Error('Format de la course 2 invalide : 1 à 600 minutes ou 1 à 200 tours.');
  const wait = Number(waitSec);
  if (!Number.isInteger(wait) || wait < 30 || wait > 600) throw new Error('Temps de retour des pilotes : 30 à 600 secondes.');
  if (!sameTrack(result, event)) throw new Error('Ce résultat vient d’un autre circuit que celui de l’événement.');
  const plan = planRace2Grid({ entryText, result, reverse: Number(reverse), sort });
  const { slots } = parseEntries(entryText);
  const grid = plan.order.map(id => {
    const f = k => (slots.get(id).fields.get(k)?.value || '').trim(), reserved = plan.reservations.get(id);
    return {
      model: f('MODEL'), skin: f('SKIN'), name: reserved ? reserved.name : f('DRIVERNAME'), guid: reserved ? reserved.guid : f('GUID'),
      team: f('TEAM'), ballast: Number(f('BALLAST')) || 0, restrictor: Number(f('RESTRICTOR')) || 0
    };
  });
  const cars = [];
  for (const g of grid) {
    const c = cars.find(x => x.model === g.model && x.skin === g.skin);
    if (c) c.count++; else cars.push({ model: g.model, skin: g.skin, count: 1 });
  }
  const s = event.sessions;
  const raw = {
    ...event, id: '', name: nextName(event.name), cars, grid,
    drivers: grid.filter(g => g.guid).map(({ skin, ...d }) => d),
    sessions: {
      ...s, practice: { ...s.practice, enabled: 0 }, qualify: { ...s.qualify, enabled: 0 },
      // Seule séance : les pilotes reviennent pendant l'attente du départ.
      race: { ...s.race, enabled: 1, mode, laps: mode === 'laps' ? n : s.race.laps, minutes: mode === 'time' ? n : s.race.minutes, waitSec: wait, isOpen: s.race.isOpen || 2, reversedGrid: 0, race2Mode: 'same' }
    }
  };
  const revision = crypto.createHash('sha256').update(JSON.stringify({ ...raw, rules: { ...raw.rules, password: '' } })).digest('hex').slice(0, 24);
  return { raw, rows: plan.rows, revision };
}

module.exports = { planRace2, nextName, sameTrack };
