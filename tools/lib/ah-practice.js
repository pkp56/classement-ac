'use strict';
/*
 * Tours d'essais obligatoires : addition des tours valides de chaque pilote sur
 * toutes les sessions PRACTICE (ou QUALIFY, pour des qualifs étalées sur plusieurs
 * jours) AssettoHosting d'un circuit entre deux dates, avec son meilleur tour valide.
 *
 * AssettoHosting écrit un JSON par session (toutes les 1 à 2 h) : une session
 * terminée ne change plus, elle n'est donc téléchargée qu'une fois et son résumé
 * est gardé dans un petit fichier local, hors Git et jamais servi au public.
 * Les pilotes sont reconnus par identifiant Steam (haché ici), pas par pseudo.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pseudonymizeGuid } = require('../commission/store');

const MAX_PAGES = 60;
const MAX_CACHE = 5000;
const CACHE_VERSION = 2;
const TYPES = new Set(['PRACTICE', 'QUALIFY']);
const DAY = /^\d{4}-\d\d-\d\d$/;
const values = v => Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : []);
const text = (v, max = 100) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const norm = v => String(v || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('fr').replace(/[^\p{L}\p{N}]+/gu, '');
const steamKey = v => /^7656119\d{10}$/.test(String(v || '')) ? crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 24) : '';
// « csp/3044/../H/../citta_di_aorta » (préfixe CSP) désigne le dossier final.
const trackKey = v => norm(String(v || '').split(/[\\/]/).pop());

/** Sessions d'une page /results. `at` = heure de Paris du nom de fichier. */
function parseResultLinks(html) {
  const out = [], re = /href="\/results\/download\/(\d{4})_(\d{1,2})_(\d{1,2})_(\d{1,2})_(\d{1,2})_([^"\/]*)\.json"/g;
  let m;
  while ((m = re.exec(String(html))) !== null) {
    const p = n => String(m[n]).padStart(2, '0');
    const type = m[6].split('_').pop().toUpperCase();
    out.push({ filename: m[0].slice(m[0].lastIndexOf('/') + 1, -1), at: `${m[1]}-${p(2)}-${p(3)}T${p(4)}:${p(5)}`, type });
  }
  return out;
}

/** Un tour est valide s'il est bouclé, chronométré et sans coupe. */
function summarizePractice(json) {
  const j = json && !json.Type && json.Results ? json.Results : json;
  if (!j || typeof j !== 'object' || !j.Type) throw new Error('Résultat AssettoHosting illisible.');
  const cars = new Map(), drivers = {};
  for (const c of values(j.Cars)) if (c && c.CarId != null) cars.set(c.CarId, c);
  for (const lap of values(j.Laps)) {
    if (!lap) continue;
    const time = Number(lap.LapTime);
    if (!(time > 0 && time < 99999999)) continue;
    const car = cars.get(lap.CarId) || {};
    const owner = car.Driver || {}, guid = lap.DriverGuid || owner.Guid;
    const name = text(lap.DriverName) || text(owner.Name);
    const id = steamKey(guid) || (norm(name) ? 'nom:' + norm(name) : '');
    if (!id) continue;
    const d = drivers[id] || (drivers[id] = { name, valid: 0, total: 0, best: 0, pid: pseudonymizeGuid(steamKey(guid) ? guid : norm(name)) });
    d.total += 1;
    if (Number(lap.Cuts) > 0) continue;
    d.valid += 1;
    if (!d.best || time < d.best) Object.assign(d, { best: time, team: text(owner.Team), skin: text(car.Skin, 128), model: text(car.Model || lap.CarModel, 120) });
  }
  return { type: String(j.Type).toUpperCase(), track: text(j.TrackName, 200), layout: text(j.TrackConfig, 120), drivers };
}

/** Engagés de l'export championnat (identifiant haché, jamais renvoyé au navigateur). */
function championshipEntrants(j) {
  const out = [], seen = new Set();
  for (const c of values(j && j.Classes)) for (const e of values(c && c.Entrants)) {
    if (!e || e.IsPlaceHolder || e.ConnectAsSpectator) continue;
    const name = text(e.Name), key = steamKey(e.GUID || e.Guid);
    if (!name || seen.has(key || norm(name))) continue;
    seen.add(key || norm(name));
    out.push({ name, key });
  }
  return out.slice(0, 500);
}

function createPracticeReader({ fetch, file = '', now = Date.now, listTtlMs = 60000 }) {
  let cache = {};
  if (file) try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && raw.version === CACHE_VERSION && raw.sessions && typeof raw.sessions === 'object') cache = raw.sessions;
  } catch (_) { cache = {}; }
  const lists = new Map();

  function persist() {
    const keys = Object.keys(cache);
    if (keys.length > MAX_CACHE) {
      keys.sort((a, b) => cache[a].at < cache[b].at ? -1 : 1);
      for (const k of keys.slice(0, keys.length - MAX_CACHE)) delete cache[k];
    }
    if (!file) return;
    // Un cache non écrit ne fait que retélécharger : il ne bloque pas la lecture.
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify({ version: CACHE_VERSION, sessions: cache }));
      fs.renameSync(file + '.tmp', file);
    } catch (e) { console.error('ah-practice cache:', e.message); }
  }

  // La liste est paginée, de la plus récente à la plus ancienne. Selon les versions
  // la première page est 0 ou 1 : on avance jusqu'à une page sans nouveauté.
  async function listSessions(server, from) {
    const known = lists.get(server + '|' + from);
    if (known && now() - known.ts < listTtlMs) return known.data;
    const found = new Map();
    let error = '', oldest = '', reached = false;
    for (let page = 0; page <= MAX_PAGES; page++) {
      let items;
      try {
        const r = await fetch(server + '/results' + (page ? '?page=' + page : ''), 15000);
        if (r.status === 404 && page) break;
        if (r.status !== 200) throw new Error('HTTP ' + r.status);
        items = parseResultLinks(r.body.toString('utf8'));
      } catch (e) {
        if (!page) throw e;
        error = 'Page ' + page + ' des résultats illisible : ' + e.message;
        break;
      }
      const before = found.size;
      for (const x of items) { found.set(x.filename, x); if (!oldest || x.at < oldest) oldest = x.at; }
      if (oldest && oldest.slice(0, 10) < from) { reached = true; break; }
      if (page >= 2 && found.size === before) break;
    }
    const data = { items: [...found.values()].filter(x => TYPES.has(x.type)), oldest, reached, error };
    if (!error) {
      for (const [k, v] of lists) if (now() - v.ts >= listTtlMs) lists.delete(k);
      lists.set(server + '|' + from, { ts: now(), data });
    }
    return data;
  }

  /**
   * Lit les sessions pendant `budgetMs`, puis rend la main : `remaining` indique
   * combien restent à lire, l'écran d'administration rappelle jusqu'à 0.
   */
  async function read({ servers, track, layout = '', from, to, entrants = [], type = 'PRACTICE', budgetMs = 20000 }) {
    if (!DAY.test(from) || !DAY.test(to) || from > to) throw new Error('Dates invalides.');
    if (!TYPES.has(type)) throw new Error('Type de session invalide.');
    if (!trackKey(track)) throw new Error('Circuit manquant.');
    const inRange = at => at.slice(0, 10) >= from && at.slice(0, 10) <= to;
    const deadline = now() + budgetMs, warnings = [], infos = [], todo = [], failed = [];
    for (const server of servers) {
      try {
        const list = await listSessions(server, from);
        const host = new URL(server).host;
        if (list.error) warnings.push(host + ' : ' + list.error);
        else if (!list.reached && list.oldest) infos.push(`${host} : la plus ancienne session visible date du ${list.oldest.slice(8, 10)}/${list.oldest.slice(5, 7)} à ${list.oldest.slice(11)}.`);
        for (const x of list.items) if (x.type === type && inRange(x.at) && !cache[server + '|' + x.filename]) todo.push({ server, ...x });
      } catch (e) { warnings.push(new URL(server).host + ' : liste des résultats indisponible (' + e.message + ').'); }
    }
    let next = 0, added = 0;
    async function worker() {
      while (next < todo.length && now() < deadline) {
        const x = todo[next++];
        try {
          const r = await fetch(x.server + '/results/download/' + x.filename, 20000);
          if (r.status !== 200) throw new Error('HTTP ' + r.status);
          cache[x.server + '|' + x.filename] = { at: x.at, ...summarizePractice(JSON.parse(r.body.toString('utf8'))) };
          added += 1;
        } catch (_) { failed.push(x.filename); }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (added) persist();

    const wantedTrack = trackKey(track), wantedLayout = norm(layout);
    const totals = new Map(), others = new Map();
    let sessions = 0, last = '', found = null;
    // Le cache compte aussi les sessions qu'AssettoHosting a purgées depuis.
    for (const [key, s] of Object.entries(cache)) {
      if (!servers.includes(key.slice(0, key.lastIndexOf('|'))) || !inRange(s.at) || s.type !== type) continue;
      if (trackKey(s.track) !== wantedTrack || norm(s.layout) !== wantedLayout) {
        const label = s.track + (s.layout ? '/' + s.layout : '');
        others.set(label, (others.get(label) || 0) + 1);
        continue;
      }
      sessions += 1;
      if (s.at > last) { last = s.at; found = { track: s.track, layout: s.layout }; }
      for (const [id, d] of Object.entries(s.drivers)) {
        const t = totals.get(id) || { name: d.name, valid: 0, total: 0, sessions: 0, best: 0, id: d.pid, at: '', entrant: false };
        t.valid += d.valid; t.total += d.total; t.sessions += 1;
        if (s.at >= t.at) { t.at = s.at; t.name = d.name || t.name; }
        if (d.best && (!t.best || d.best < t.best)) Object.assign(t, { best: d.best, team: d.team, skin: d.skin, model: d.model });
        totals.set(id, t);
      }
    }
    for (const e of entrants) {
      // Le pseudo ne sert que si un identifiant Steam manque d'un côté ou de l'autre.
      const row = (e.key && totals.get(e.key)) || totals.get('nom:' + norm(e.name))
        || (!e.key && [...totals.values()].find(t => !t.entrant && norm(t.name) === norm(e.name)));
      if (row) { row.entrant = true; row.name = e.name; }
      else totals.set('engage:' + (e.key || norm(e.name)), { name: e.name, valid: 0, total: 0, sessions: 0, best: 0, entrant: true });
    }
    const drivers = [...totals.values()].map(({ at, ...d }) => d)
      .sort((a, b) => b.valid - a.valid || a.name.localeCompare(b.name, 'fr'));
    return {
      type, drivers, sessions, last, found, remaining: todo.length - next, failed: failed.length, warnings, infos,
      others: [...others].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 12)
    };
  }
  return { read };
}

module.exports = { parseResultLinks, summarizePractice, championshipEntrants, createPracticeReader, trackKey, norm };
