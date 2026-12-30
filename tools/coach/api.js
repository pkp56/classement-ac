'use strict';
/*
 * GET /api/coach/me : « Mon coach » du pilote connecté (nom + SteamID64, même
 * connexion que les votes). Lecture seule ; un pilote ne reçoit que son bilan.
 */
const { coachFor } = require('./engine');
const TTL_MS = 60000;

function mountCoachRoutes(app, { loadFullEvents, resolvePilotAuth, now = Date.now }) {
  const cache = new Map(); // driverId -> { at, promise }
  let loading = null;
  // Des demandes simultanées partagent une seule lecture des événements.
  const events = () => (loading ||= Promise.resolve().then(loadFullEvents).finally(() => { loading = null; }));

  app.get('/api/coach/me', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const pilot = resolvePilotAuth(req);
    if (!pilot.ok) return res.json({ authenticated: false });
    const id = pilot.driverId, at = now();
    for (const [key, entry] of cache) if (at - entry.at >= TTL_MS) cache.delete(key);
    let hit = cache.get(id);
    if (!hit) {
      hit = { at, promise: events().then(list => coachFor(list, id, { now: at, name: pilot.name })) };
      cache.set(id, hit);
      hit.promise.catch(() => { if (cache.get(id) === hit) cache.delete(id); });
    }
    try {
      return res.json({ authenticated: true, pilot: { id, name: pilot.name }, coach: await hit.promise });
    } catch (e) {
      console.error('coach:', e.message);
      return res.status(503).json({ error: 'Le coach est indisponible pour le moment. Réessaie dans quelques instants.' });
    }
  });
}

module.exports = { mountCoachRoutes };
