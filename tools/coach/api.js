'use strict';
/*
 * GET /api/coach/me : « Mon coach » du pilote connecté (nom + SteamID64, même
 * connexion que les votes). Lecture seule ; un pilote ne reçoit que son bilan.
 * GET /api/coach/corners : « Virage par virage » de sa dernière soirée, si le
 * replay de la course est sur le site.
 * GET /api/coach/practice : la même chose sur ses tours d'essais et de qualifs,
 * envoyés par le script GDSP Coach, tant que la course n'est pas passée.
 * GET /api/coach/history : toutes ses soirées et ce qui revient en général.
 * GET /api/coach/evening?key= : le bilan complet d'une de ses soirées.
 */
const { coachWithRaces } = require('./engine');
const { cornersFor } = require('./corner-advice');
const { generalFor } = require('./general');
const TTL_MS = 60000;

function mountCoachRoutes(app, { loadFullEvents, resolvePilotAuth, corners = () => null, laps = () => null, now = Date.now }) {
  const cache = new Map(); // driverId -> { at, promise }
  let loading = null;
  // Des demandes simultanées partagent une seule lecture des événements.
  const events = () => (loading ||= Promise.resolve().then(loadFullEvents).finally(() => { loading = null; }));

  function report(pilot) {
    const id = pilot.driverId, at = now();
    for (const [key, entry] of cache) if (at - entry.at >= TTL_MS) cache.delete(key);
    let hit = cache.get(id);
    if (!hit) {
      hit = { at, promise: events().then(list => coachWithRaces(list, id, { now: at, name: pilot.name })) };
      cache.set(id, hit);
      hit.promise.catch(() => { if (cache.get(id) === hit) cache.delete(id); });
    }
    return hit.promise;
  }

  app.get('/api/coach/me', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const pilot = resolvePilotAuth(req);
    if (!pilot.ok) return res.json({ authenticated: false });
    try {
      return res.json({ authenticated: true, pilot: { id: pilot.driverId, name: pilot.name }, coach: (await report(pilot)).coach });
    } catch (e) {
      console.error('coach:', e.message);
      return res.status(503).json({ error: 'Le coach est indisponible pour le moment. Réessaie dans quelques instants.' });
    }
  });

  app.get('/api/coach/practice', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const pilot = resolvePilotAuth(req);
    if (!pilot.ok) return res.json({ authenticated: false });
    try {
      const store = laps(), { coach } = await report(pilot);
      const raced = coach.day ? Date.parse(String(coach.day.date).slice(0, 10) + 'T23:59:59') : 0;
      return res.json({ authenticated: true, practice: store ? await store.report(pilot.driverId, { since: Number.isFinite(raced) ? raced : 0, tracks: coach.next?.ids || [] }) : { status: 'none' } });
    } catch (e) {
      console.error('coach, essais:', e.message);
      return res.status(503).json({ error: 'Le bilan de tes essais est indisponible pour le moment.' });
    }
  });

  /** Virages de chaque course d'une soirée, si son replay est sur le site. */
  const cornersOf = (list, id) => Promise.all(list.map(async ({ replay, session }) => {
    const store = corners(), found = store ? await store.get(replay) : { status: 'none' };
    return { course: Number(/-course-(\d+)\./.exec(replay)[1]), ...(found.status === 'ready' ? cornersFor(found.data, session, id) : { status: found.status }) };
  }));
  const practiceBefore = async (evening, id) => {
    const store = laps();
    return store ? store.before(id, { day: String(evening.day.date).slice(0, 10), track: evening.official[evening.official.length - 1].session.track }) : { status: 'none' };
  };

  app.get('/api/coach/corners', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const pilot = resolvePilotAuth(req);
    if (!pilot.ok) return res.json({ authenticated: false });
    try {
      const { races, evenings } = await report(pilot), key = req.query.key;
      return res.json({ authenticated: true, races: await cornersOf(key ? evenings.find(e => e.key === key)?.official || [] : races, pilot.driverId) });
    } catch (e) {
      console.error('coach, virages:', e.message);
      return res.status(503).json({ error: 'Le virage par virage est indisponible pour le moment.' });
    }
  });

  app.get('/api/coach/evening', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const pilot = resolvePilotAuth(req);
    if (!pilot.ok) return res.json({ authenticated: false });
    try {
      const { evenings } = await report(pilot), key = req.query.key, found = key ? evenings.find(e => e.key === key) : evenings[evenings.length - 1];
      if (!found) return res.status(404).json({ error: 'Cette soirée n’est plus dans tes courses.' });
      return res.json({ authenticated: true, coach: found.coach(), practice: await practiceBefore(found, pilot.driverId) });
    } catch (e) {
      console.error('coach, soirée:', e.message);
      return res.status(503).json({ error: 'Ce bilan est indisponible pour le moment.' });
    }
  });

  app.get('/api/coach/history', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const pilot = resolvePilotAuth(req);
    if (!pilot.ok) return res.json({ authenticated: false });
    try {
      const { evenings } = await report(pilot), full = [];
      // Une soirée après l'autre : chaque replay mesuré est relu sur le disque.
      for (const e of evenings) {
        const list = await cornersOf(e.official, pilot.driverId), ready = list.filter(c => c.status === 'ready');
        const practice = ready.length ? null : await practiceBefore(e, pilot.driverId);
        full.push({ e, list, corners: ready.length ? { from: 'race', loss: ready.reduce((s, c) => s + c.total, 0) / ready.length }
          : practice?.status === 'ready' && practice.field > 1 ? { from: 'practice', loss: practice.total } : null });
      }
      return res.json({
        authenticated: true,
        building: full.some(f => f.list.some(c => c.status === 'building')),
        general: generalFor(full.map(({ e, list }) => ({ day: e.day.date, track: e.day.track, races: e.races, corners: list }))),
        evenings: full.map(({ e, corners: c }) => ({ key: e.key, day: e.day, races: e.races.map(r => ({ position: r.position, count: r.count, out: r.out })), met: e.review.filter(r => r.met).length, goals: e.review.length, corners: c }))
      });
    } catch (e) {
      console.error('coach, historique:', e.message);
      return res.status(503).json({ error: 'L’historique est indisponible pour le moment.' });
    }
  });
}

module.exports = { mountCoachRoutes };
