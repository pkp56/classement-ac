'use strict';
/*
 * Sondages des manches au choix des pilotes.
 *
 * L'admin ouvre un sondage sur une manche au choix (data.roundChoices[jour].poll
 * = { closesAt }). Chaque pilote connecté (nom + SteamID64, ou Steam) vote pour une option encore
 * possible, une seule fois (il peut changer d'avis jusqu'à la clôture). À la
 * clôture, l'option en tête est retenue (chosen, chosenBy « sondage ») ; en cas
 * d'égalité ou sans vote, rien n'est retenu et l'admin tranche. Un choix de
 * l'admin l'emporte toujours et ferme le sondage.
 */
const roundChoices = require('../../assets/round-choices');
const { leader } = require('./store');

const SLUG = /^[a-z0-9][a-z0-9-]{1,60}$/;
const DAY = /^\d{4}-\d\d-\d\d$/;

function pollConfig(data, day) {
  const raw = data?.roundChoices?.[day]?.poll;
  const closes = raw && typeof raw === 'object' ? Date.parse(String(raw.closesAt || '')) : NaN;
  return Number.isFinite(closes) ? { closesAt: new Date(closes).toISOString(), closesMs: closes } : null;
}

/** État public des sondages d'un événement (totaux seulement). */
function pollsView(ev, store, driverId, now = Date.now()) {
  const data = ev?.data || {}, out = {};
  for (const [day, choice] of roundChoices.choiceStates(data)) {
    const cfg = pollConfig(data, day);
    if (!cfg) continue;
    const t = store.tally(ev.slug, day, driverId);
    const status = !choice.chosen && now < cfg.closesMs ? 'open' : 'closed';
    const valid = Object.fromEntries(choice.options.map(o => [o.key, t.counts[o.key] || 0]));
    out[day] = {
      status,
      closesAt: cfg.closesAt,
      counts: valid,
      total: Object.values(valid).reduce((a, b) => a + b, 0),
      mine: valid[t.mine] != null ? t.mine : '',
      chosen: choice.chosen,
      chosenBy: choice.chosen ? (data.roundChoices[day].chosenBy === 'sondage' ? 'sondage' : 'admin') : '',
      votable: choice.options.filter(o => choice.states[o.key] === 'open').map(o => o.key)
    };
  }
  return out;
}

/** Sondages clos sans choix : l'option en tête (sans égalité) est retenue. */
function closedWinners(ev, store, now = Date.now()) {
  const data = ev?.data || {}, wins = {};
  for (const [day, choice] of roundChoices.choiceStates(data)) {
    const cfg = pollConfig(data, day);
    if (!cfg || choice.chosen || now < cfg.closesMs) continue;
    const t = store.tally(ev.slug, day);
    const open = new Set(choice.options.filter(o => choice.states[o.key] === 'open').map(o => o.key));
    const counts = Object.fromEntries(Object.entries(t.counts).filter(([k]) => open.has(k)));
    const win = leader(counts);
    if (win) wins[day] = win;
  }
  return wins;
}

function mountRoundPollRoutes(app, { store, loadEvent, loadFullEvents, saveEventData, resolvePilotAuth, verifyPilotWrite, checkAdmin = () => false, now = () => Date.now() }) {
  const finalizing = new Map();
  // Retient le vainqueur des sondages clos (une seule écriture à la fois par événement).
  async function finalize(ev) {
    const wins = closedWinners(ev, store, now());
    if (!Object.keys(wins).length) return ev;
    if (finalizing.has(ev.slug)) return finalizing.get(ev.slug);
    const job = (async () => {
      const fresh = await loadEvent(ev.slug);
      if (!fresh) return ev;
      const again = closedWinners(fresh, store, now());
      if (!Object.keys(again).length) return fresh;
      const data = { ...(fresh.data || {}) };
      data.roundChoices = { ...(data.roundChoices || {}) };
      for (const [day, key] of Object.entries(again)) data.roundChoices[day] = { ...data.roundChoices[day], chosen: key, chosenBy: 'sondage' };
      await saveEventData(fresh.slug, data, 'sondage');
      return { ...fresh, data };
    })().finally(() => finalizing.delete(ev.slug));
    finalizing.set(ev.slug, job);
    return job;
  }

  // Événements avec un vote en cours (entrée « Voter » du menu pilote).
  app.get('/api/pilot/polls', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const events = loadFullEvents ? await loadFullEvents() : [];
      res.json({
        events: events.filter(ev => ev && ev.kind !== 'archive' && !ev._deleted && ev.name !== '[DELETED]' &&
          Object.values(pollsView(ev, store, '', now())).some(p => p.status === 'open')).map(ev => ({ slug: ev.slug, name: ev.name || ev.slug }))
      });
    } catch (e) {
      console.error('pilot polls:', e.message);
      res.status(503).json({ error: 'Votes indisponibles pour le moment.' });
    }
  });

  app.get('/api/round-polls/:slug', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const slug = String(req.params.slug || '');
    if (!SLUG.test(slug)) return res.status(400).json({ error: 'Événement invalide.' });
    try {
      let ev = await loadEvent(slug);
      if (!ev) return res.status(404).json({ error: 'Événement introuvable.' });
      try { ev = await finalize(ev); } catch (e) { console.error('round-polls finalize:', e.message); }
      const pilot = resolvePilotAuth(req);
      res.json({
        pilot: pilot.ok ? { authenticated: true, name: pilot.name, via: pilot.via || 'steam', csrfToken: pilot.csrfToken } : { authenticated: false },
        polls: pollsView(ev, store, pilot.ok ? pilot.driverId : '', now())
      });
    } catch (e) {
      console.error('round-polls:', e.message);
      res.status(503).json({ error: 'Sondages indisponibles pour le moment.' });
    }
  });

  app.post('/api/round-polls/:slug/:day/vote', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const slug = String(req.params.slug || ''), day = String(req.params.day || '');
    if (!SLUG.test(slug) || !DAY.test(day)) return res.status(400).json({ error: 'Sondage invalide.' });
    const pilot = verifyPilotWrite(req, res);
    if (!pilot) return;
    try {
      const ev = await loadEvent(slug);
      if (!ev) return res.status(404).json({ error: 'Événement introuvable.' });
      const poll = pollsView(ev, store, pilot.driverId, now())[day];
      if (!poll) return res.status(404).json({ error: 'Aucun sondage sur cette manche.' });
      if (poll.status !== 'open') return res.status(409).json({ error: 'Ce sondage est clos.' });
      const option = String(req.body?.option || '').toLowerCase();
      if (option === '') store.withdraw(slug, day, pilot.driverId);
      else if (!poll.votable.includes(option)) return res.status(400).json({ error: 'Cette option ne peut pas être choisie.' });
      else store.vote(slug, day, pilot.driverId, option, now());
      res.json({ ok: true, poll: pollsView(ev, store, pilot.driverId, now())[day] });
    } catch (e) {
      console.error('round-polls vote:', e.message);
      res.status(503).json({ error: 'Vote impossible pour le moment. Réessaie.' });
    }
  });

  // Administration : remet les votes d'une manche à zéro. Un circuit retenu par le sondage est
  // aussi libéré ; un circuit retenu par l'admin reste.
  app.post('/api/admin/round-polls/:slug/:day/reset', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!checkAdmin(req)) return res.status(401).json({ error: 'Connexion administrateur requise.' });
    const slug = String(req.params.slug || ''), day = String(req.params.day || '');
    if (!SLUG.test(slug) || !DAY.test(day)) return res.status(400).json({ error: 'Sondage invalide.' });
    try {
      const ev = await loadEvent(slug);
      if (!ev) return res.status(404).json({ error: 'Événement introuvable.' });
      const removed = store.reset(slug, day), choice = ev.data?.roundChoices?.[day];
      const released = !!(choice?.chosen && choice.chosenBy === 'sondage');
      if (released) {
        const data = { ...ev.data, roundChoices: { ...ev.data.roundChoices, [day]: { ...choice, chosen: '', chosenBy: '' } } };
        await saveEventData(slug, data, 'admin');
      }
      res.json({ ok: true, removed, released });
    } catch (e) {
      console.error('round-polls reset:', e.message);
      res.status(503).json({ error: 'Remise à zéro impossible pour le moment. Réessaie.' });
    }
  });
}

module.exports = { mountRoundPollRoutes, pollsView, closedWinners, pollConfig };
