'use strict';

// Rattache chaque incident relevé en piste (cleanliness.lua) à la course importée
// où il a eu lieu : même circuit, même type de séance, reçu pendant la séance.
// Lecture seule : rien n'est écrit dans les événements.
const { eventCommissionMode, groupEventRounds, sessionDisplayLabel } = require('./store');
const { trackKey } = require('../lib/ah-practice');

const MARGIN_MS = 3 * 60 * 1000;
// Sans heure de départ connue, on remonte au plus de cette durée avant la fin.
const MAX_SESSION_MS = 4 * 3600 * 1000;
const TYPES = { race: 'RACE', qualify: 'QUALIFY' };

const nameKey = v => String(v || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

function buildSessionIndex(fullEvents = []) {
  const out = [];
  for (const ev of fullEvents) {
    if (!ev || !ev.slug || ev._deleted || ev.name === '[DELETED]' || ev.points_config?._deleted || ev.data?._deleted) continue;
    const manual = ev.data?.manualDrivers && typeof ev.data.manualDrivers === 'object' ? ev.data.manualDrivers : {};
    const rounds = groupEventRounds(ev.data?.sessions);
    for (const r of rounds) {
      r.sessions.forEach((s, sessionIndex) => {
        const end = Date.parse(s.date);
        if (!Number.isFinite(end)) return;
        const green = Number(s.raceStart) * 1000;
        const ids = new Map();
        for (const p of s.results || []) {
          if (!p || !p.id) continue;
          for (const n of [p.name, manual[p.id]?.name]) if (nameKey(n)) ids.set(nameKey(n), p.id);
        }
        out.push({
          track: trackKey(s.track || r.track), type: String(s.type || 'RACE'), ids, end,
          start: green > 0 && green < end ? green : end - MAX_SESSION_MS,
          race: {
            key: `${ev.slug}|${r.roundIndex}:${sessionIndex}`,
            linked: true,
            eventSlug: ev.slug,
            eventName: ev.name || ev.slug,
            label: sessionDisplayLabel(rounds, r.roundIndex, sessionIndex),
            date: s.date,
            roundIndex: r.roundIndex,
            sessionIndex,
            canOpenCase: eventCommissionMode(ev) !== 'none'
          }
        });
      });
    }
  }
  return out;
}

const dayParis = ms => new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date(ms));

function locateIncident(item, index) {
  const at = Date.parse(item.receivedAt);
  const type = TYPES[item.sessionType] || '';
  const a = nameKey(item.aggressor), b = nameKey(item.victim);
  let best = null;
  if (Number.isFinite(at)) {
    for (const s of index) {
      // Séance inconnue (script ancien) : course ou qualification, selon l'heure.
      if (s.track !== trackKey(item.track) || (item.sessionType && s.type !== type)) continue;
      if (at < s.start - MARGIN_MS || at > s.end + MARGIN_MS) continue;
      const known = (s.ids.has(a) ? 1 : 0) + (s.ids.has(b) ? 1 : 0);
      if (!known) continue;
      // Deux courses le même soir : la première qui se termine après l'incident.
      if (!best || known > best.known || (known === best.known && s.end < best.s.end)) best = { s, known };
    }
  }
  if (best) {
    return { race: best.s.race, aggressorId: best.s.ids.get(a) || '', victimId: best.s.ids.get(b) || '' };
  }
  return {
    race: {
      key: ['libre', item.track || '', item.sessionType || '', Number.isFinite(at) ? dayParis(at) : ''].join('|'),
      linked: false, canOpenCase: false, eventName: '', label: '', date: item.receivedAt
    },
    aggressorId: '',
    victimId: ''
  };
}

function describeIncidents(items, fullEvents) {
  const index = buildSessionIndex(fullEvents);
  return items.map(it => ({ ...it, ...locateIncident(it, index) }));
}

module.exports = { describeIncidents, buildSessionIndex, locateIncident };
