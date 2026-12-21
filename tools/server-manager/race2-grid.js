'use strict';
// Grille d'une course 2 au format différent, tirée des résultats de la course 1
// (repris du GDSP Race Manager). Chaque pilote est retrouvé par sa place
// (CarId) de la course 1 ; la place est déplacée à sa nouvelle position et, si
// elle était libre, réservée à son GUID pour qu'il la retrouve après le
// redémarrage. Classés d'abord, puis non classés, puis disqualifiés, puis les
// places restées vides.
const { parseEntries } = require('./entry-list');

function planRace2Grid({ entryText, result, reverse = 0, sort = 'finish' }) {
  if (!result || !Array.isArray(result.drivers)) throw new Error('Résultats manquants pour la grille');
  const rev = Number(reverse);
  if (!(rev === 0 || rev === -1 || (Number.isInteger(rev) && rev > 0 && rev <= 200))) throw new Error('Inversion de grille invalide : 0, -1 ou 1 à 200');
  if (!['finish', 'bestlap'].includes(sort)) throw new Error('Critère de grille inconnu');
  const { slots } = parseEntries(entryText);
  const ids = [...slots.keys()].sort((a, b) => a - b);
  if (ids.some((id, i) => id !== i)) throw new Error('Numérotation des places non continue');

  const classified = result.drivers.filter(d => d.totalTime > 0 && !d.disqualified);
  const unclassified = result.drivers.filter(d => !(d.totalTime > 0) && !d.disqualified);
  const disqualified = result.drivers.filter(d => d.disqualified);
  const ranked = classified.slice();
  if (sort === 'bestlap') ranked.sort((a, b) => (a.bestLap || Infinity) - (b.bestLap || Infinity));
  const count = rev === -1 ? ranked.length : Math.min(rev, ranked.length);
  const placement = [...ranked.slice(0, count).reverse(), ...ranked.slice(count), ...unclassified, ...disqualified];

  const order = [], used = new Set(), reservations = new Map(), rows = [];
  for (const driver of placement) {
    const slot = slots.get(driver.carId);
    if (!slot) throw new Error('La liste des places a changé depuis la course 1 : place ' + driver.carId + ' introuvable');
    const model = slot.fields.get('MODEL')?.value.trim() || '';
    if (driver.carModel && model && driver.carModel !== model) throw new Error('La liste des places a changé depuis la course 1 : voiture différente sur la place ' + driver.carId);
    const guid = slot.fields.get('GUID')?.value.trim() || '';
    if (guid && driver.guid && guid !== driver.guid) throw new Error('La place ' + driver.carId + ' est réservée à un autre pilote');
    if (!guid && !driver.guid) throw new Error('Pilote sans identifiant dans le résultat (place ' + driver.carId + ') : grille impossible');
    used.add(driver.carId);
    order.push(driver.carId);
    if (!guid) reservations.set(driver.carId, { guid: driver.guid, name: driver.name });
    rows.push({
      position: order.length, name: driver.name, model, fromSlot: driver.carId,
      status: driver.disqualified ? 'disqualifié' : driver.totalTime > 0 ? 'classé' : 'non classé',
      reserved: !guid
    });
  }
  for (const id of ids) if (!used.has(id)) { order.push(id); rows.push({ position: order.length, name: '', model: slots.get(id).fields.get('MODEL')?.value.trim() || '', fromSlot: id, status: 'place libre', reserved: false }); }
  return { order, reservations, rows, reverse: rev, sort, changed: order.some((id, i) => id !== i) || reservations.size > 0 };
}

module.exports = { planRace2Grid };
