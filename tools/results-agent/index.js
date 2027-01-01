'use strict';
// Agent résultats : surveille les championnats AssettoHosting liés aux événements
// et signale les sessions pas encore importées. Il ne publie JAMAIS rien : l'import
// reste fait par l'administrateur, depuis Administration → Agent résultats.
const fs = require('node:fs');
const path = require('node:path');

const MAX_PUBLISHED = 30;
const SLOT_KEY = /^\d{4}-\d\d-\d\dT\d\d:\d\d\|(?:RACE|QUALIFY)$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;

// Même clé que sessionSlotKey() dans assets/site-admin.js : minute UTC + type.
function slotKey(date, type) {
  const d = new Date(date);
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 16) + '|' + String(type || '').toUpperCase() : '';
}
const isTest = text => /\btest\b/i.test(String(text || ''));
const values = x => Array.isArray(x) ? x : x && typeof x === 'object' ? Object.values(x) : [];

// Sessions terminées (résultats complets) de l'export d'un championnat.
function finishedSessions(champ) {
  const out = [];
  for (const ev of values(champ && champ.Events)) {
    if (!ev || !ev.ID) continue;
    const list = Object.entries(ev.Sessions || {});
    values(ev.RaceWeekend && ev.RaceWeekend.Sessions).forEach((s, i) => list.push(['RW:' + i, s]));
    for (const [rawType, s] of list) {
      if (!/^(?:QUALIFY|RACE|RACEx2|RACE2|RACE_2|RACE3|RACE_3|RW:\d+)$/.test(rawType)) continue;
      const r = s && s.Results;
      if (!r || !Array.isArray(r.Result) || !r.Result.length) continue;
      const type = String(r.Type || '').toUpperCase();
      if (type !== 'RACE' && type !== 'QUALIFY') continue;
      const key = slotKey(r.Date, type);
      const eventName = String(ev.Name || champ.Name || '');
      if (!key || isTest([eventName, r.ServerName, r.Name, r.TrackName].join(' '))) continue;
      out.push({ key, type, date: new Date(r.Date).toISOString(), track: String(r.TrackName || ''), layout: String(r.TrackConfig || ''), eventName, eventId: String(ev.ID), rawType, drivers: r.Result.length });
    }
  }
  return out;
}

function createResultsAgent({ getTargets, fetchChampionship, file, now = Date.now, log = console }) {
  let state = null, running = null, timer = null;
  const empty = () => ({ lastCheck: null, errors: [], pending: [], ignored: {}, published: [] });
  function load() {
    if (state) return state;
    try { state = Object.assign(empty(), JSON.parse(fs.readFileSync(file, 'utf8'))); }
    catch (e) {
      if (e.code !== 'ENOENT') log.warn('agent résultats : état illisible, il repart de zéro —', e.message);
      state = empty();
    }
    return state;
  }
  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }
  async function run() {
    const targets = await getTargets();
    const s = load(), pending = [], errors = [];
    for (const t of targets) {
      try {
        const known = new Set((t.sessions || []).map(x => x && slotKey(x.date, x.type)).filter(Boolean));
        const spreadQualifying = !!(t.qualifyingWindow && t.qualifyingWindow.enabled);
        for (const item of finishedSessions(await fetchChampionship(t.server, t.uuid))) {
          if (known.has(item.key) || (spreadQualifying && item.type === 'QUALIFY')) continue;
          known.add(item.key);
          pending.push({ slug: t.slug, name: t.name, server: t.server, uuid: t.uuid, ...item });
        }
      } catch (e) {
        errors.push({ slug: t.slug, name: t.name, error: 'AssettoHosting injoignable ou export illisible.' });
        log.warn('agent résultats :', t.slug, '—', e.message);
        // Une panne ne doit pas faire disparaître ce qui attendait déjà.
        pending.push(...s.pending.filter(x => x.slug === t.slug));
      }
    }
    pending.sort((a, b) => a.date.localeCompare(b.date));
    s.pending = pending; s.errors = errors; s.targets = targets.length; s.lastCheck = new Date(now()).toISOString();
    save();
    return view();
  }
  const check = () => running || (running = run().finally(() => { running = null; }));
  function view() {
    const s = load(), hidden = x => !!s.ignored[x.slug + '|' + x.key];
    return { lastCheck: s.lastCheck, targets: s.targets || 0, errors: s.errors, pending: s.pending.filter(x => !hidden(x)), ignored: s.pending.filter(hidden), published: s.published };
  }
  function setIgnored(slug, key, ignored) {
    const s = load(), id = slug + '|' + key;
    if (ignored) s.ignored[id] = new Date(now()).toISOString(); else delete s.ignored[id];
    save(); return view();
  }
  function markPublished(slug, keys) {
    const s = load(), name = (s.pending.find(x => x.slug === slug) || {}).name || slug;
    s.pending = s.pending.filter(x => x.slug !== slug || !keys.includes(x.key));
    s.published.unshift({ slug, name, keys, at: new Date(now()).toISOString() });
    s.published.length = Math.min(s.published.length, MAX_PUBLISHED);
    save(); return view();
  }
  function unmarkPublished(slug, at) {
    const s = load();
    s.published = s.published.filter(x => x.slug !== slug || x.at !== at);
    save(); return view();
  }
  function start(minutes, firstDelayMs = 60000) {
    if (timer || !(minutes > 0)) return;
    const tick = () => check().catch(e => log.warn('agent résultats : contrôle impossible —', e.message));
    setTimeout(tick, firstDelayMs).unref();
    timer = setInterval(tick, minutes * 60000); timer.unref();
  }
  return { check, view, setIgnored, markPublished, unmarkPublished, start };
}

// 15 min par défaut, 0 = vérification manuelle uniquement, 5 min au plus court.
function intervalMinutes(raw) {
  if (raw === undefined || String(raw).trim() === '') return 15;
  const n = Number(raw);
  return !Number.isFinite(n) ? 15 : n <= 0 ? 0 : Math.min(1440, Math.max(5, n));
}

function mountResultsAgent(app, { agent, verifyAdminDetail }) {
  const route = handler => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const verdict = await verifyAdminDetail(req);
    if (verdict !== 'ok') return res.status(verdict === 'denied' ? 401 : 503).json({ error: 'Connexion administrateur requise.' });
    try { return await handler(req, res); }
    catch (e) { console.error('agent résultats :', e.message); return res.status(503).json({ error: 'Agent résultats indisponible. Réessaie dans quelques instants.' }); }
  };
  const bad = res => res.status(400).json({ error: 'Demande invalide.' });
  app.get('/api/admin/results-agent', route((_req, res) => res.json(agent.view())));
  app.post('/api/admin/results-agent/check', route(async (_req, res) => res.json(await agent.check())));
  app.post('/api/admin/results-agent/ignore', route((req, res) => {
    const { slug, key, ignored } = req.body || {};
    if (!SLUG.test(String(slug)) || !SLOT_KEY.test(String(key)) || typeof ignored !== 'boolean') return bad(res);
    return res.json(agent.setIgnored(slug, key, ignored));
  }));
  app.post('/api/admin/results-agent/published', route((req, res) => {
    const { slug, keys } = req.body || {};
    if (!SLUG.test(String(slug)) || !Array.isArray(keys) || !keys.length || keys.length > 50 || !keys.every(k => SLOT_KEY.test(String(k)))) return bad(res);
    return res.json(agent.markPublished(slug, keys));
  }));
  app.post('/api/admin/results-agent/undone', route((req, res) => {
    const { slug, at } = req.body || {};
    if (!SLUG.test(String(slug)) || typeof at !== 'string') return bad(res);
    return res.json(agent.unmarkPublished(slug, at));
  }));
}

module.exports = { slotKey, finishedSessions, createResultsAgent, intervalMinutes, mountResultsAgent };
