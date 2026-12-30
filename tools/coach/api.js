'use strict';
/*
 * GET /api/coach/me : « Mon coach » du pilote connecté (nom + SteamID64, même
 * connexion que les votes). Lecture seule ; un pilote ne reçoit que son bilan.
 * GET /api/coach/corners : « Virage par virage » de sa dernière soirée, si le
 * replay de la course est sur le site.
 * GET /api/coach/practice : la même chose sur ses tours d'essais et de qualifs,
 * envoyés par le script GDSP Coach, tant que la course n'est pas passée.
 */
const { coachWithRaces } = require('./engine');
const { cornersFor } = require('./corner-advice');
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
      return res.json({ authenticated: true, practice: store ? await store.report(pilot.driverId, { since: Number.isFinite(raced) ? raced : 0 }) : { status: 'none' } });
    } catch (e) {
      console.error('coach, essais:', e.message);
      return res.status(503).json({ error: 'Le bilan de tes essais est indisponible pour le moment.' });
    }
  });

  app.get('/api/coach/corners', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const pilot = resolvePilotAuth(req);
    if (!pilot.ok) return res.json({ authenticated: false });
    try {
      const { races } = await report(pilot), store = corners();
      const list = await Promise.all(races.map(async ({ replay, session }) => {
        const found = store ? await store.get(replay) : { status: 'none' };
        return { course: Number(/-course-(\d+)\./.exec(replay)[1]), ...(found.status === 'ready' ? cornersFor(found.data, session, pilot.driverId) : { status: found.status }) };
      }));
      return res.json({ authenticated: true, races: list });
    } catch (e) {
      console.error('coach, virages:', e.message);
      return res.status(503).json({ error: 'Le virage par virage est indisponible pour le moment.' });
    }
  });
}

module.exports = { mountCoachRoutes };
