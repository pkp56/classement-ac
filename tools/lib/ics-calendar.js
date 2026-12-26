'use strict';

// Calendriers iCalendar (RFC 5545) des manches GDSP.
//
// Un fichier .ics s'ouvre ou s'abonne dans Google Agenda, l'agenda Android,
// iPhone ou Outlook. On n'y met que ce que le site connaît déjà :
// - manches importées (sessions AssettoHosting) : heure réelle de la première
//   session du jour, fin une heure après la dernière session ;
// - manches planifiées (`customCalendar`) : journée entière, faute d'heure
//   enregistrée. L'horaire texte de l'événement est repris dans la description.
// Aucune date n'est inventée : une manche sans date valide est ignorée.

const roundChoices = require('../../assets/round-choices');

const PRODID = '-//GDSP//Calendrier des manches//FR';
const TRACK_NAMES = {
  'mt-tremblant_69': 'Mont-Tremblant',
  riverside: 'Riverside',
  sebring_90s: 'Sebring',
  mid_ohio: 'Mid-Ohio'
};
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function trackName(id) {
  const raw = String(id || '').trim();
  if (!raw) return '';
  if (TRACK_NAMES[raw]) return TRACK_NAMES[raw];
  const base = raw.split('/')[0];
  if (TRACK_NAMES[base]) return TRACK_NAMES[base];
  return base
    .replace(/^ks_/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\p{Ll}/gu, c => c.toUpperCase());
}

function calendarTrackLabels(entry) {
  if (!entry) return [];
  const list = Array.isArray(entry)
    ? entry
    : (Array.isArray(entry.tracks) && entry.tracks.length ? entry.tracks : [entry]);
  const out = [];
  for (const item of list) {
    let label = '';
    if (typeof item === 'string') label = trackName(item);
    else if (item && typeof item === 'object') {
      label = String(item.trackName || item.name || '').trim() ||
        trackName(item.trackId || item.track || item.id || '');
    }
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}

/** Échappement des valeurs TEXT (RFC 5545 §3.3.11). */
function escapeText(value) {
  return String(value ?? '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n?|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/** Pliage des lignes à 75 octets UTF-8, sans couper un caractère. */
function foldLine(line) {
  const parts = [];
  let current = '';
  let bytes = 0;
  for (const ch of line) {
    const size = Buffer.byteLength(ch, 'utf8');
    const limit = parts.length ? 74 : 75; // la suite commence par une espace
    if (bytes + size > limit) {
      parts.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

function utcStamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function compactDay(day) {
  return day.replace(/-/g, '');
}

function nextDay(day) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function uidPart(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'x';
}

function isDeletedEvent(ev) {
  return !ev || typeof ev.slug !== 'string' || !ev.slug || Boolean(
    ev._deleted || ev.name === '[DELETED]' || ev.points_config?._deleted || ev.pointsConfig?._deleted || ev.data?._deleted
  );
}

/**
 * Manches d'un événement : une entrée par jour, triées par date.
 * Renvoie [{day, start, end, tracks, imported}] ; start/end sont des Date
 * (manche importée) ou null (journée entière).
 */
function eventRounds(ev) {
  const data = ev?.data || {};
  const byDay = new Map();
  const get = day => {
    if (!byDay.has(day)) byDay.set(day, { day, starts: [], tracks: [], imported: false });
    return byDay.get(day);
  };
  for (const s of Array.isArray(data.sessions) ? data.sessions : []) {
    const day = String(s?.date || '').slice(0, 10);
    if (!DAY_RE.test(day)) continue;
    const round = get(day);
    round.imported = true;
    const when = new Date(String(s.date));
    if (String(s.date).length > 10 && Number.isFinite(when.getTime())) round.starts.push(when);
    const label = trackName(s.track);
    if (label && !round.tracks.includes(label)) round.tracks.push(label);
  }
  const calendar = data.customCalendar && typeof data.customCalendar === 'object' ? data.customCalendar : {};
  for (const [key, value] of Object.entries(calendar)) {
    const day = String(key).slice(0, 10);
    if (!DAY_RE.test(day)) continue;
    const round = get(day);
    // Manche au choix des pilotes : le circuit retenu, sinon les options encore possibles.
    const choice = roundChoices.roundChoice(data, day);
    if (choice) {
      if (round.imported) continue;
      const nameOf = o => o.name || trackName(o.trackId);
      const picked = choice.options.find(o => o.key === choice.chosen);
      const open = choice.options.filter(o => choice.states[o.key] === 'open');
      round.tracks = picked ? [nameOf(picked)] : ['Au choix : ' + (open.length ? open : choice.options).map(nameOf).join(' ou ')];
      continue;
    }
    for (const label of calendarTrackLabels(value)) {
      if (!round.tracks.includes(label)) round.tracks.push(label);
    }
  }
  return [...byDay.values()]
    .sort((a, b) => a.day.localeCompare(b.day))
    .map(r => {
      const times = r.starts.map(d => d.getTime()).sort((a, b) => a - b);
      return {
        day: r.day,
        start: times.length ? new Date(times[0]) : null,
        end: times.length ? new Date(times[times.length - 1] + 3600 * 1000) : null,
        tracks: r.tracks,
        imported: r.imported
      };
    });
}

function eventVEvents(ev, { origin = '', now = new Date() } = {}) {
  const info = ev?.data?.eventInfo || {};
  const url = origin ? origin + '/evenements/' + encodeURIComponent(ev.slug) : '';
  const schedule = String(info.schedule || '').trim();
  const stamp = utcStamp(ev?.updated_at && Number.isFinite(new Date(ev.updated_at).getTime()) ? new Date(ev.updated_at) : now);
  const rounds = eventRounds(ev);
  const lines = [];
  rounds.forEach((round, index) => {
    const where = round.tracks.join(' · ') || 'Circuit à confirmer';
    const summary = `${ev.name} · Manche ${index + 1} · ${where}`;
    const description = [
      `Manche ${index + 1} de ${ev.name} (GDSP, Assetto Corsa).`,
      schedule && !round.start ? 'Horaire : ' + schedule : '',
      url ? 'Infos, classements et résultats : ' + url : ''
    ].filter(Boolean).join('\n');
    lines.push('BEGIN:VEVENT');
    lines.push('UID:' + uidPart(ev.slug) + '-' + compactDay(round.day) + '@gdsp');
    lines.push('DTSTAMP:' + stamp);
    if (round.start) {
      lines.push('DTSTART:' + utcStamp(round.start));
      lines.push('DTEND:' + utcStamp(round.end));
    } else {
      lines.push('DTSTART;VALUE=DATE:' + compactDay(round.day));
      lines.push('DTEND;VALUE=DATE:' + compactDay(nextDay(round.day)));
      lines.push('TRANSP:TRANSPARENT');
    }
    lines.push('SUMMARY:' + escapeText(summary));
    lines.push('LOCATION:' + escapeText(where + ' (Assetto Corsa)'));
    lines.push('DESCRIPTION:' + escapeText(description));
    if (url) lines.push('URL:' + url);
    lines.push('END:VEVENT');
  });
  return lines;
}

function wrapCalendar(name, bodyLines) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:' + PRODID,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:' + escapeText(name),
    'X-WR-TIMEZONE:Europe/Paris',
    'REFRESH-INTERVAL;VALUE=DURATION:PT6H',
    'X-PUBLISHED-TTL:PT6H',
    ...bodyLines,
    'END:VCALENDAR'
  ];
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

/** Calendrier d'un seul événement. */
function buildEventCalendar(ev, options = {}) {
  return wrapCalendar('GDSP · ' + (ev?.name || 'Événement'), isDeletedEvent(ev) ? [] : eventVEvents(ev, options));
}

/** Calendrier de tous les événements publics (événements complets avec `data`). */
function buildGlobalCalendar(events, options = {}) {
  const body = [];
  for (const ev of Array.isArray(events) ? events : []) {
    if (isDeletedEvent(ev) || ev.kind === 'archive') continue;
    body.push(...eventVEvents(ev, options));
  }
  return wrapCalendar('GDSP · Toutes les manches', body);
}

module.exports = {
  buildEventCalendar,
  buildGlobalCalendar,
  eventRounds,
  escapeText,
  foldLine,
  trackName
};
