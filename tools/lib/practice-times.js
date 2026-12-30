'use strict';
/*
 * Meilleurs temps des essais de la prochaine manche d'un événement, affichés sur
 * sa page tant qu'aucun résultat n'est importé.
 *
 *  GET /api/practice-times/:slug  (public, en lecture seule)
 *
 * Deux sources réunies par pilote : les résultats Practice d'AssettoHosting (écrits
 * à la fin de chaque session) et les tours propres du script GDSP Coach (reçus tout
 * de suite). Un visiteur ne choisit ni serveur ni circuit : tout vient de
 * l'événement, et AssettoHosting n'est interrogé qu'une fois par intervalle.
 */
const roundChoices = require('../../assets/round-choices');
const DAY_MS = 86400000;
const TTL_MS = 5 * 60000;
const WINDOW_DAYS = 30;       // essais pris en compte avant la manche
const LATE_DAYS = 7;          // une course passée mais pas encore importée garde ses essais
const MAX_TRACKS = 4;
const MAX_DRIVERS = 60;
const MAX_READS = 15;         // lectures successives de 20 s au premier affichage
const MAX_EVENTS = 100;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,119}$/i;
const low = v => String(v || '').trim().toLowerCase();
const parisDay = ms => new Date(ms).toLocaleDateString('sv', { timeZone: 'Europe/Paris' });
const shift = (day, n) => new Date(Date.parse(day + 'T12:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);

/** Manche dont on montre les essais : la première du calendrier sans résultat. */
function practiceRound(ev, today) {
  const data = ev?.data || {};
  if (!ev || ev.kind === 'archive' || ev._deleted || data._deleted || ev.points_config?._deleted) return null;
  const done = (Array.isArray(data.sessions) ? data.sessions : []).map(s => String(s?.date || '').slice(0, 10)).filter(Boolean).sort();
  const day = Object.keys(data.customCalendar || {}).filter(d => /^\d{4}-\d\d-\d\d$/.test(d) && d >= shift(today, -LATE_DAYS) && !done.includes(d)).sort()[0];
  if (!day) return null;
  const choice = roundChoices.roundChoice(data, day), all = roundChoices.dayTracks(data, day);
  const tracks = (choice?.chosen ? all.filter(t => t.key === choice.chosen) : all).filter(t => t.trackId).slice(0, MAX_TRACKS);
  const before = done.filter(d => d < day).pop(), from = shift(day, -WINDOW_DAYS);
  const models = new Set([...(data.ahEntrants || []).map(e => low(e?.car)), ...(Array.isArray(data.eligibleCarModels) ? data.eligibleCarModels : []).map(low)].filter(Boolean));
  const q = data.qualifyingWindow;
  return {
    day, tracks, models, from: before && shift(before, 1) > from ? shift(before, 1) : from, to: day < today ? day : today,
    qualifyingFrom: q?.enabled ? shift(day, -Math.min(30, Math.max(1, Math.floor(Number(q.days)) || 7))) : '',
    server: String(data.ahServer || data.ahEntrantsServer || '').replace(/\/+$/, '')
  };
}

function createPracticeTimes({ loadEvent, reader, servers, authorize, coachTimes = async () => [], now = Date.now, waitMs = 2500, log = console.error }) {
  const cache = new Map(); // slug -> { at, data, running }

  async function readAll(options) {
    let out;
    for (let i = 0; i < MAX_READS; i++) { out = await reader.read(options); if (!out.remaining) break; }
    return out;
  }
  async function timesOf(round, track, type, from) {
    let list = round.server ? [round.server] : servers;
    try { list.forEach(s => authorize(s)); } catch (_) { list = servers; }
    const best = new Map();
    let failed = false;
    const add = d => {
      if (!(d.best > 0) || (round.models.size && d.model && !round.models.has(low(d.model)))) return;
      const kept = best.get(d.id);
      if (!kept) best.set(d.id, { name: d.name, best: d.best });
      else if (d.best < kept.best) kept.best = d.best;
    };
    try {
      const ah = await readAll({ servers: list, track: track.trackId, layout: track.layoutId, from, to: round.to, type });
      failed = ah.warnings.length > 0;
      ah.drivers.forEach(add);
    } catch (e) { failed = true; log('meilleurs temps des essais :', e.message); }
    (await coachTimes({ track: track.trackId, layout: track.layoutId, type, from, to: round.to }).catch(() => [])).forEach(add);
    return { failed, drivers: [...best.values()].sort((a, b) => a.best - b.best || a.name.localeCompare(b.name, 'fr')).slice(0, MAX_DRIVERS) };
  }
  async function compute(slug) {
    const round = practiceRound(await loadEvent(slug), parisDay(now()));
    if (!round || round.from > round.to) return { status: 'ready', tracks: [] };
    const tracks = [];
    let failed = false;
    for (const t of round.tracks) {
      let kind = 'practice', found = { drivers: [], failed: false };
      // Qualifs étalées sur plusieurs jours : dès qu'elles ont des temps, elles comptent.
      if (round.qualifyingFrom && round.qualifyingFrom <= round.to) { found = await timesOf(round, t, 'QUALIFY', round.qualifyingFrom); kind = 'qualify'; }
      if (!found.drivers.length) { const p = await timesOf(round, t, 'PRACTICE', round.from); found = { ...p, failed: p.failed || found.failed }; kind = 'practice'; }
      failed ||= found.failed;
      if (found.drivers.length) tracks.push({ name: t.name || t.trackId, kind, drivers: found.drivers });
    }
    return { status: 'ready', day: round.day, at: now(), partial: failed, tracks };
  }
  function refresh(slug) {
    const entry = cache.get(slug) || { at: -Infinity, data: null, running: null };
    cache.delete(slug); cache.set(slug, entry);
    if (cache.size > MAX_EVENTS) cache.delete(cache.keys().next().value);
    if (!entry.running && now() - entry.at >= TTL_MS) {
      entry.running = compute(slug).then(data => {
        // Une panne passagère n'efface pas des temps déjà connus.
        if (!data.tracks.length && data.partial && entry.data?.tracks.length && entry.data.day === data.day) return;
        entry.data = data;
      }).catch(e => log('meilleurs temps des essais :', e.message)).finally(() => { entry.at = now(); entry.running = null; });
    }
    return entry;
  }
  async function get(slug) {
    const entry = refresh(slug);
    if (!entry.data && entry.running) {
      let timer;
      await Promise.race([entry.running, new Promise(r => { timer = setTimeout(r, waitMs); })]);
      clearTimeout(timer);
    }
    return entry.data || (entry.running ? { status: 'loading', tracks: [] } : { status: 'ready', tracks: [] });
  }
  function mount(app) {
    app.get('/api/practice-times/:slug', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!SLUG.test(req.params.slug)) return res.status(404).json({ error: 'Événement inconnu.' });
      res.json(await get(req.params.slug));
    });
  }
  return { get, mount };
}

module.exports = { createPracticeTimes, practiceRound };
