'use strict';
// GDSP Race Control — API d'admin : événements, réglages de CM1/CM2,
// lancement, arrêt, état et journal. Toutes les routes exigent l'admin.
const path = require('node:path');
const { createEventStore } = require('./events');
const { SERVERS, createProfileStore, profileFromPreset, publicProfile } = require('./profiles');
const { createRunner } = require('./runner');
const build = require('./build');
const cuts = require('./cut-lines');
const { loadSurfaces } = require('./cut-surfaces');
const { createModShare, renderPage } = require('./mod-share');
const { planRace2, sameTrack } = require('./race2');
const { listRaceResults, readRaceResult } = require('../server-manager/race-results');

const SAFE = /^(Serveur inconnu\.|.*tourne déjà.*|.*ne tourne pas\.|Contenu introuvable.*|Un acServer inconnu.*|Impossible de lire.*|Lancement possible uniquement.*|Ports déjà utilisés.*|Une opération serveur est déjà en cours\.|Identité du processus indisponible\.|Arrêt non confirmé\.)$/;

function mountRaceControlEngine(app, deps) {
  const {
    verifyAdmin, exclusive = fn => fn(), dataDir, serverRoot = () => '', sourceRoots = () => [],
    controlEnabled = () => false, adapter = null, platform = process.platform, presetConfig = async () => null,
    // origine publique du site (PUBLIC_SITE_URL) et envoi du script avec les réglages injectés
    publicOrigin = () => '', serveScript = null,
    // format de la deuxième course à grille inversée, envoyé par le plugin UDP du live
    setRace2Format = null, freeBytes
  } = deps;
  const events = createEventStore({ dir: path.join(dataDir, 'events') });
  const profiles = createProfileStore({ file: path.join(dataDir, 'servers.json') });
  const cutLines = cuts.createCutLineStore({ file: path.join(dataDir, 'cut-lines.json') });
  const mods = createModShare({ dir: path.join(dataDir, 'mods'), roots: sourceRoots, getEvent: id => events.get(id).catch(() => null), freeBytes });
  let runner = null, runnerRoot = '';
  function getRunner() {
    const root = String(serverRoot() || '');
    if (!root || !path.isAbsolute(root)) return null;
    if (!runner || runnerRoot !== root) {
      runner = createRunner({ serverRoot: root, adapter: adapter || require('../server-manager/windows-adapter').createWindowsAdapter(), platform });
      runnerRoot = root;
    }
    return runner;
  }
  const guard = handler => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!(await verifyAdmin(req))) return res.status(401).json({ error: 'Connexion administrateur requise.' });
    try { await handler(req, res); }
    catch (e) {
      const msg = String(e && e.message || '');
      res.status(e.status || 409).json({ error: e.status === 400 || SAFE.test(msg) ? msg : 'Action refusée : ' + (msg.length < 160 && !/[\\/]/.test(msg) ? msg : 'erreur interne') });
    }
  };
  const serverId = req => {
    const id = req.params.id;
    if (!SERVERS[id]) { const e = new Error('Serveur inconnu.'); e.status = 404; throw e; }
    return id;
  };
  const canControl = () => platform === 'win32' && controlEnabled() && !!getRunner();

  app.get('/api/rc/state', guard(async (req, res) => {
    const r = getRunner();
    const servers = [];
    const status = r ? await r.status() : {};
    for (const id of Object.keys(SERVERS)) {
      servers.push({ ...publicProfile(id, await profiles.get(id)), status: status[id] || { phase: 'unknown', reason: 'Dossier serveur non configuré (GDSP_AC_SERVER_ROOT).' } });
    }
    res.json({
      capabilities: { windows: platform === 'win32', control: controlEnabled(), serverRoot: !!r, canControl: canControl() },
      servers,
      scriptOrigin: publicOrigin(req) || '',
      events: await events.list()
    });
  }));
  app.post('/api/rc/events', guard(async (req, res) => {
    const body = req.body || {};
    const out = await events.save({ ...body, id: body.id || '' }, { copyPasswordFrom: String(body.copyOf || '') });
    if (out.error) return res.status(400).json({ error: out.error });
    res.json({ ok: true, event: out.event });
  }));
  app.delete('/api/rc/events/:eventId', guard(async (req, res) => {
    if (!(await events.get(req.params.eventId))) return res.status(404).json({ error: 'Événement introuvable.' });
    // La page publique des mods ferme avec l'événement.
    await exclusive(() => mods.unpublish(req.params.eventId));
    await events.remove(req.params.eventId);
    res.json({ ok: true });
  }));
  // Mods d'un événement partagés aux pilotes.
  const sharedEvent = async req => {
    const ev = await events.get(req.params.eventId);
    if (!ev) throw Object.assign(new Error('Événement introuvable.'), { status: 400 });
    return ev;
  };
  const shareUrl = (req, ev) => (publicOrigin(req) || '') + '/mods/' + ev.id;
  app.get('/api/rc/events/:eventId/mods', guard(async (req, res) => {
    const ev = await sharedEvent(req);
    res.json({ ...await mods.status(ev), url: shareUrl(req, ev) });
  }));
  app.post('/api/rc/events/:eventId/mods', guard(async (req, res) => {
    const ev = await sharedEvent(req);
    res.json({ ...await exclusive(() => mods.publish(ev)), url: shareUrl(req, ev) });
  }));
  app.delete('/api/rc/events/:eventId/mods', guard(async (req, res) => {
    const ev = await sharedEvent(req);
    const { freed } = await exclusive(() => mods.unpublish(ev.id));
    res.json({ ...await mods.status(ev), freed, url: shareUrl(req, ev) });
  }));
  app.get('/mods/:eventId', async (req, res) => {
    const list = await mods.publicList(String(req.params.eventId || '')).catch(e => { console.error('Page des mods illisible :', e.message); return null; });
    res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex');
    if (!list) return res.status(404).type('text/plain; charset=utf-8').send('Aucun mod partagé à cette adresse.');
    res.type('html').send(renderPage(list, publicOrigin(req) || ''));
  });
  app.get('/api/public/rc-mods/:file', async (req, res) => {
    const m = /^(.+)\.zip$/i.exec(String(req.params.file || ''));
    const found = m ? await mods.resolve(m[1]).catch(() => null) : null;
    if (!found) return res.status(404).end();
    res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="' + found.filename + '"', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' });
    res.sendFile(found.path, { dotfiles: 'allow' }, e => { if (e && !res.headersSent) res.status(404).end(); });
  });
  app.get('/api/rc/events/:eventId/assettohosting', guard(async (req, res) => {
    const ev = await events.get(req.params.eventId);
    if (!ev) return res.status(404).json({ error: 'Événement introuvable.' });
    res.json(build.buildAssettoHostingExport(ev, { origin: publicOrigin(req) }));
  }));
  app.post('/api/rc/servers/:id/import', guard(async (req, res) => {
    const id = serverId(req);
    const text = await presetConfig(id);
    if (!text) return res.status(404).json({ error: 'Preset Content Manager ' + SERVERS[id].preset + ' introuvable.' });
    const prev = await profiles.get(id);
    const imported = profileFromPreset(id, text);
    const saved = await profiles.set(id, { ...prev, ...imported });
    res.json({ ok: true, server: publicProfile(id, saved) });
  }));
  app.put('/api/rc/servers/:id/profile', guard(async (req, res) => {
    const id = serverId(req);
    const body = req.body || {};
    const saved = await profiles.set(id, { ...body, password: body.password === '' ? undefined : body.password });
    res.json({ ok: true, server: publicProfile(id, saved) });
  }));
  app.get('/api/rc/servers/:id/preview', guard(async (req, res) => {
    const id = serverId(req);
    const ev = await events.getWithSecrets(String(req.query.event || ''));
    if (!ev) return res.status(404).json({ error: 'Événement introuvable.' });
    const r = getRunner() || createRunner({ serverRoot: path.resolve(dataDir), adapter: {}, platform });
    res.json(r.preview(id, ev, await profiles.get(id), { origin: publicOrigin(req) }));
  }));
  app.post('/api/rc/servers/:id/start', guard(async (req, res) => {
    const id = serverId(req);
    if (!canControl()) return res.status(503).json({ error: 'Lancement désactivé : il faut le PC Windows des serveurs avec GDSP_CM_CONTROL_ENABLED=1.' });
    if (!req.body || req.body.confirmation !== id) return res.status(400).json({ error: 'Confirmation du serveur nécessaire.' });
    const ev = await events.getWithSecrets(String(req.body.eventId || ''));
    if (!ev) return res.status(404).json({ error: 'Événement introuvable.' });
    const profile = await profiles.get(id);
    const out = await exclusive(() => getRunner().start(id, ev, profile, { sourceRoots: sourceRoots(), origin: publicOrigin(req) }));
    const race = ev.sessions.race, wanted = race.enabled && race.reversedGrid && race.race2Mode !== 'same' ? { mode: race.race2Mode, value: race.race2Value } : null;
    if (setRace2Format) {
      try { await setRace2Format(id, wanted); }
      catch (e) { out.content.warnings.push('format de la deuxième course non réglé (' + e.message + ') : elle aura celui de la première'); }
    }
    res.json({ ok: true, ...out });
  }));
  // Course 2 avec redémarrage : résultats, aperçu de la grille, puis nouvel événement.
  async function lastRun(id) {
    const r = getRunner(), last = r && await r.last(id), ev = last && await events.getWithSecrets(last.eventId);
    if (!ev) throw Object.assign(new Error('Aucun événement lancé depuis Race Control sur ' + SERVERS[id].label + ', ou événement supprimé.'), { status: 400 });
    return { ...last, event: ev };
  }
  const resultsDir = () => path.join(String(serverRoot()), 'results');
  async function preparedRace2(req) {
    const last = await lastRun(serverId(req)), b = req.body || {};
    try {
      const result = await readRaceResult(resultsDir(), String(b.file || ''));
      return { ...planRace2({ event: last.event, entryText: last.entryText, result, mode: b.mode, value: b.value, reverse: b.reverse, sort: b.sort, waitSec: b.waitSec }), from: last.event };
    } catch (e) { throw e.code ? e : Object.assign(e, { status: 400 }); }
  }
  app.get('/api/rc/servers/:id/race2', guard(async (req, res) => {
    const last = await lastRun(serverId(req));
    const results = (await listRaceResults(resultsDir(), { limit: 20 })).filter(r => sameTrack(r, last.event));
    res.json({ event: { id: last.event.id, name: last.event.name, race: last.event.sessions.race }, startedAt: last.startedAt, results });
  }));
  app.post('/api/rc/servers/:id/race2/preview', guard(async (req, res) => {
    const p = await preparedRace2(req);
    res.json({ name: p.raw.name, rows: p.rows, revision: p.revision });
  }));
  app.post('/api/rc/servers/:id/race2', guard(async (req, res) => {
    const p = await preparedRace2(req);
    if (!req.body || req.body.revision !== p.revision) return res.status(400).json({ error: 'L’événement ou les réglages ont changé depuis l’aperçu : relance l’aperçu.' });
    const out = await events.save(p.raw, { copyPasswordFrom: p.from.id });
    if (out.error) return res.status(400).json({ error: out.error });
    res.json({ ok: true, event: out.event });
  }));
  app.post('/api/rc/servers/:id/stop', guard(async (req, res) => {
    const id = serverId(req);
    if (!canControl()) return res.status(503).json({ error: 'Arrêt désactivé : il faut le PC Windows des serveurs avec GDSP_CM_CONTROL_ENABLED=1.' });
    if (!req.body || req.body.confirmation !== id) return res.status(400).json({ error: 'Confirmation du serveur nécessaire.' });
    const out = await exclusive(() => getRunner().stop(id));
    res.json({ ok: true, ...out });
  }));
  // Lignes de cut : plan du circuit et traits enregistrés pour cette variante.
  app.get('/api/rc/cut-lines', guard(async (req, res) => {
    const track = String(req.query.track || ''), layout = String(req.query.layout || '');
    const lines = await cutLines.get(track, layout);
    const found = await cuts.loadCutMap(sourceRoots(), track, layout), { base, ...map } = found || {};
    res.json({ track, layout, lines, map: found && map });
  }));
  // Zones de cut du jeu (surfaces valables ou interdites), demandées après le plan.
  app.get('/api/rc/cut-surfaces', guard(async (req, res) => {
    const track = String(req.query.track || ''), layout = String(req.query.layout || '');
    const map = await cuts.loadCutMap(sourceRoots(), track, layout);
    const surfaces = map && await loadSurfaces({ base: map.base, track, layout, line: map.line, left: map.left, right: map.right, cacheDir: path.join(dataDir, 'cut-surfaces') });
    res.json({ surfaces: surfaces || null });
  }));
  app.put('/api/rc/cut-lines', guard(async (req, res) => {
    const { track, layout, lines } = req.body || {};
    const checked = cuts.normalizeLines(lines);
    const map = await cuts.loadCutMap(sourceRoots(), String(track || ''), String(layout || ''));
    res.json({ ok: true, lines: await cutLines.set(track, layout, cuts.withHeights(checked, map)) });
  }));
  // Script Race Control d'un événement : public, chargé par CSP chez chaque pilote.
  app.get('/csp/rc/:file', async (req, res) => {
    const m = /^([a-z0-9][a-z0-9-]{0,47})\.lua$/.exec(String(req.params.file || ''));
    const ev = m ? await events.get(m[1]).catch(() => null) : null;
    if (!ev || !serveScript) return res.status(404).type('text/plain').send('-- événement Race Control inconnu');
    // Un fichier de lignes illisible ne doit pas priver les pilotes du script.
    const lines = await cutLines.get(ev.track, ev.layout).catch(e => { console.error('Lignes de cut illisibles :', e.message); return []; });
    serveScript(req, res, { label: ev.name, config: ev.raceControl.settings || {}, eventId: ev.id, track: ev.track, layout: ev.layout, cutLines: cuts.encodeLines(lines) });
  });
  app.get('/api/rc/servers/:id/log', guard(async (req, res) => {
    const id = serverId(req);
    const r = getRunner();
    if (!r) return res.json({ file: '', text: '' });
    res.json(await r.log(id));
  }));
}

module.exports = { mountRaceControlEngine };
