'use strict';

// Routes Express de la Commission de course GDSP :
// - Connexion Pilote par Steam OpenID (compte Steam prouvé, rapproché des résultats pseudonymisés)
// - Connexion Commissaire (session Direction de course ou compte STEWARD_PASSWORD dédié)
// - Confidentialité des réclamations en attente (`public_decisions_private_pending`)
// - Suivi des avertissements par championnat & Global avec alerte visuelle au seuil (`alert_only`)
// - Synchronisation directe des décisions sportives et Propreté Global avec `penMap` (`synced_standings`)

const crypto = require('node:crypto');
const eventsApi = require('../events/api');
const {
  DEFAULT_SETTINGS,
  MAX_DEADLINE_HOURS,
  normalizeSettings,
  roundProtestDeadline,
  caseResponseDeadline,
  cleanText,
  cleanSingleLine,
  cleanSafeHttpUrl,
  eventCommissionMode,
  groupEventRounds,
  sessionDisplayLabel,
  buildDriverDirectory,
  verifyPilotIdentity,
  findPilotBySteamId,
  computeWarningSummary,
  filterCasesForViewer
} = require('./store');

const PILOT_COOKIE = '__Host-gdsp_pilot';
const PILOT_DEV_COOKIE = 'gdsp_dev_pilot';
// Vote aux sondages par nom + SteamID64 : ce jeton ne donne aucun droit en Commission.
const VOTER_COOKIE = '__Host-gdsp_voter';
const VOTER_DEV_COOKIE = 'gdsp_dev_voter';
const STEWARD_COOKIE = '__Host-gdsp_steward';
const STEWARD_DEV_COOKIE = 'gdsp_dev_steward';
const PILOT_TTL_SECONDS = 12 * 3600;
const STEAM_STATE_COOKIE = '__Host-gdsp_steam_state';
const STEAM_STATE_DEV_COOKIE = 'gdsp_dev_steam_state';
// Page où revenir après la connexion Steam (ex. voter à un sondage de manche).
const STEAM_NEXT_COOKIE = '__Host-gdsp_steam_next';
const STEAM_NEXT_DEV_COOKIE = 'gdsp_dev_steam_next';
const SAFE_NEXT = /^\/(?:evenements\/[a-z0-9][a-z0-9-]{1,60}(?:\/circuit)?|mobile\/(?:#event=[a-z0-9][a-z0-9-]{1,60})?)$/;
const STEAM_STATE_TTL_SECONDS = 10 * 60;
const STEAM_OPENID_ENDPOINT = 'https://steamcommunity.com/openid/login';
const OPENID_NS = 'http://specs.openid.net/auth/2.0';
const OPENID_SELECT = 'http://specs.openid.net/auth/2.0/identifier_select';
const STEWARD_TTL_SECONDS = 8 * 3600;
const CONDUCT_SEVERITIES = new Set(['warning', 'minor', 'major', 'severe', 'dq']);

function localHttp(req) {
  return !req.secure &&
    ['localhost', '127.0.0.1', '[::1]'].includes(req.hostname) &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress) &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip);
}

function sameOrigin(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  if (!req.headers.origin) return true;
  try {
    return new URL(req.headers.origin).origin === req.protocol + '://' + req.get('host');
  } catch (_) {
    return false;
  }
}

function readNamedCookie(req, prodName, devName) {
  if (!req.secure && !localHttp(req)) return '';
  const name = localHttp(req) ? devName : prodName;
  const parts = String(req.headers.cookie || '')
    .split(';')
    .map(s => s.trim())
    .filter(s => s.startsWith(name + '='));
  if (parts.length !== 1) return '';
  try {
    return decodeURIComponent(parts[0].slice(name.length + 1));
  } catch (_) {
    return '';
  }
}

function setNamedCookie(req, res, prodName, devName, token, ttlSeconds) {
  const name = localHttp(req) ? devName : prodName;
  res.cookie(name, token, {
    httpOnly: true,
    secure: !localHttp(req),
    sameSite: 'strict',
    path: '/',
    maxAge: ttlSeconds * 1000
  });
}

function clearNamedCookie(req, res, prodName, devName) {
  const name = localHttp(req) ? devName : prodName;
  res.clearCookie(name, {
    httpOnly: true,
    secure: !localHttp(req),
    sameSite: 'strict',
    path: '/'
  });
}

function csrfForToken(token, domain) {
  return crypto.createHmac('sha256', token).update(domain).digest('hex');
}

function equalSafe(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Clé propre à chaque rôle, dérivée du secret des jetons admin (même règle
// que tools/events/api.js). Jamais le mot de passe brut : un jeton Pilote,
// facile à obtenir, ne doit pas permettre de tester ADMIN_PASSWORD hors ligne.
// Sans secret configuré, la signature échoue au lieu d'utiliser une constante.
function roleSecret(role, env = process.env) {
  return crypto.createHmac('sha256', eventsApi.jwtSecret(env)).update('gdsp-commission-' + role + '-v2').digest('hex');
}

function signRoleToken(payload, ttlSeconds, env = process.env) {
  const jwt = require('jsonwebtoken');
  return jwt.sign(payload, roleSecret(payload.role, env), {
    algorithm: 'HS256',
    expiresIn: ttlSeconds,
    jwtid: crypto.randomUUID()
  });
}

function verifyRoleToken(token, expectedRole, env = process.env) {
  if (!token) return null;
  try {
    const jwt = require('jsonwebtoken');
    const payload = jwt.verify(token, roleSecret(expectedRole, env), { algorithms: ['HS256'] });
    if (!payload || payload.role !== expectedRole || !Number.isFinite(payload.exp)) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

function stewardUsers(env = process.env) {
  const raw = String(env.STEWARD_PASSWORD || '').trim();
  if (!raw) return [];
  const names = String(env.STEWARD_USERNAME || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (!raw.includes(':') || raw.startsWith('$2')) {
    return [{ username: names[0] || 'commissaire', password: raw }];
  }
  return raw
    .split(',')
    .map(pair => {
      const i = pair.indexOf(':');
      return { username: pair.slice(0, i).trim(), password: pair.slice(i + 1).trim() };
    })
    .filter(u => u.username && u.password);
}

async function checkStewardOrAdminCredentials(username, password, env = process.env) {
  // 1) Vérifier les comptes commissaires dédiés éventuels (STEWARD_USERNAME / STEWARD_PASSWORD)
  const dedicated = stewardUsers(env);
  const uname = String(username || '').trim();
  const given = String(password || '');
  const foundDedicated = dedicated.find(u => u.username === uname);
  if (foundDedicated) {
    if (foundDedicated.password.startsWith('$2')) {
      const bcrypt = require('bcryptjs');
      if (await bcrypt.compare(given, foundDedicated.password)) return { ok: true, user: foundDedicated.username };
    } else if (equalSafe(given, foundDedicated.password)) {
      return { ok: true, user: foundDedicated.username };
    }
  }
  // 2) Repli transparent sur les identifiants Direction de course (ADMIN_USERNAME / ADMIN_PASSWORD)
  return eventsApi.checkCredentials(uname, given, env);
}

function createIpLimiter({ windowMs = 15 * 60 * 1000, max = 12, now = () => Date.now() } = {}) {
  const map = new Map();
  return function check(ip) {
    const t = now();
    for (const [k, v] of map) if (v.until <= t) map.delete(k);
    let entry = map.get(ip);
    if (!entry) {
      if (map.size >= 5000) return { allowed: false, retryAfterSec: 60 };
      entry = { count: 0, until: t + windowMs };
      map.set(ip, entry);
    }
    if (entry.count >= max) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entry.until - t) / 1000)) };
    }
    entry.count += 1;
    return { allowed: true, remaining: Math.max(0, max - entry.count) };
  };
}

/**
 * Construit le catalogue léger des événements / manches / sessions / pilotes
 * nécessaire aux formulaires de dépôt de réclamation et d'instruction.
 */
/** Date lisible à l'heure de Paris, pour les messages d'erreur. */
function parisDateLabel(iso) {
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit'
    }).format(new Date(iso));
  } catch (_) {
    return String(iso || '');
  }
}

function buildEventsCatalogForCommission(fullEvents = [], settings = DEFAULT_SETTINGS) {
  const protestHours = normalizeSettings({}, settings).protestDeadlineHours;
  return fullEvents
    .filter(ev => ev && ev.slug && !ev._deleted && ev.name !== '[DELETED]' && !ev.points_config?._deleted && !ev.data?._deleted)
    .filter(ev => eventCommissionMode(ev) !== 'none')
    .map(ev => {
      const data = ev.data || {};
      const mode = eventCommissionMode(ev);
      const manual = (data.manualDrivers && typeof data.manualDrivers === 'object') ? data.manualDrivers : {};
      const rounds = groupEventRounds(data.sessions);
      const driversMap = new Map();
      const roundsOut = rounds.map(r => {
        const sessionsOut = r.sessions.map((s, sIdx) => {
          const results = Array.isArray(s.results) ? s.results : [];
          const sessionDrivers = [];
          for (const p of results) {
            if (!p || !p.id) continue;
            const m = manual[p.id];
            const name = cleanSingleLine((m && m.name) || p.name, 100);
            const team = cleanSingleLine((m && m.team) || p.team, 100);
            if (!name) continue;
            if (!driversMap.has(p.id)) driversMap.set(p.id, { id: p.id, name, team });
            sessionDrivers.push({ id: p.id, name, team });
          }
          return {
            sessionIndex: sIdx,
            type: String(s.type || 'RACE'),
            track: String(s.track || r.track || ''),
            date: String(s.date || r.date || ''),
            label: sessionDisplayLabel(rounds, r.roundIndex, sIdx),
            drivers: sessionDrivers
          };
        });
        return {
          roundIndex: r.roundIndex,
          number: r.number,
          date: r.date,
          track: r.track,
          protestDeadline: roundProtestDeadline(r, protestHours),
          sessions: sessionsOut
        };
      });
      return {
        slug: ev.slug,
        name: ev.name || ev.slug,
        kind: ev.kind || 'championship',
        commissionMode: mode,
        drivers: [...driversMap.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr')),
        rounds: roundsOut
      };
    });
}

function mountCommissionRoutes(app, deps = {}) {
  const getCommissionStore = deps.getCommissionStore;
  const loadFullEvents = deps.loadFullEvents;
  const saveEventData = deps.saveEventData;
  const checkAdminAuth = deps.checkAdminAuth || (req => eventsApi.verifyAdminToken(req.headers.authorization).ok);
  const env = deps.env || process.env;
  const loginLimiter = createIpLimiter({ now: deps.now });
  const nowMs = typeof deps.now === 'function' ? deps.now : () => Date.now();

  function resolveStewardAuth(req) {
    // 1. Session Direction de course déjà authentifiée (cookie admin ou Bearer admin)
    const adminCheck = eventsApi.verifyAdminToken(req.headers.authorization, env);
    if (adminCheck.ok) {
      return { ok: true, user: adminCheck.user, via: req.adminCookie ? 'admin-cookie' : 'admin-bearer' };
    }
    if (checkAdminAuth(req)) {
      return { ok: true, user: 'Direction de course', via: 'admin' };
    }
    // 2. Cookie commissaire dédié
    const stewardTok = readNamedCookie(req, STEWARD_COOKIE, STEWARD_DEV_COOKIE);
    const payload = verifyRoleToken(stewardTok, 'steward', env);
    if (payload && typeof payload.sub === 'string' && payload.sub) {
      return {
        ok: true,
        user: payload.sub,
        via: 'steward-cookie',
        csrfToken: csrfForToken(stewardTok, 'gdsp-steward-csrf-v1')
      };
    }
    return { ok: false };
  }

  function resolvePilotAuth(req) {
    const tok = readNamedCookie(req, PILOT_COOKIE, PILOT_DEV_COOKIE);
    const payload = verifyRoleToken(tok, 'pilot', env);
    if (!payload || typeof payload.driverId !== 'string' || !payload.driverId) return { ok: false };
    return {
      ok: true,
      driverId: payload.driverId,
      name: String(payload.name || ''),
      team: String(payload.team || ''),
      csrfToken: csrfForToken(tok, 'gdsp-pilot-csrf-v1')
    };
  }

  function verifyStewardWrite(req, res) {
    if (!sameOrigin(req)) {
      res.status(403).json({ error: 'Origine refusée.', code: 'csrf-rejected' });
      return null;
    }
    const auth = resolveStewardAuth(req);
    if (!auth.ok) {
      res.status(401).json({ error: 'Connexion Commissaire requise.' });
      return null;
    }
    // Si connecté via cookie commissaire dédié, vérifier son jeton CSRF dédié
    // (si connecté via cookie admin, admin-session.js a déjà validé X-GDSP-CSRF)
    if (auth.via === 'steward-cookie') {
      const header = req.headers['x-gdsp-commission-csrf'] || req.headers['x-gdsp-csrf'];
      if (!equalSafe(header, auth.csrfToken)) {
        res.status(403).json({ error: 'Protection CSRF Commissaire : actualise la page puis réessaie.', code: 'csrf-rejected' });
        return null;
      }
    }
    return auth;
  }

  // Sondages : session Pilote Steam si elle existe, sinon connexion nom + SteamID64.
  function resolveVoterAuth(req) {
    const pilot = resolvePilotAuth(req);
    if (pilot.ok) return { ...pilot, via: 'steam' };
    return resolveNameSteamIdAuth(req);
  }

  // Connexion nom + SteamID64 seule : votes et « Mon coach », aucun droit Commission.
  function resolveNameSteamIdAuth(req) {
    const tok = readNamedCookie(req, VOTER_COOKIE, VOTER_DEV_COOKIE);
    const payload = verifyRoleToken(tok, 'voter', env);
    if (!payload || typeof payload.driverId !== 'string' || !payload.driverId) return { ok: false };
    return { ok: true, driverId: payload.driverId, name: String(payload.name || ''), via: 'steamid', csrfToken: csrfForToken(tok, 'gdsp-voter-csrf-v1') };
  }

  function verifyPilotWrite(req, res, resolve = resolvePilotAuth) {
    if (!sameOrigin(req)) {
      res.status(403).json({ error: 'Origine refusée.', code: 'csrf-rejected' });
      return null;
    }
    const pilot = resolve(req);
    if (!pilot.ok) {
      res.status(401).json({ error: resolve === resolvePilotAuth ? 'Connexion Pilote requise (Se connecter avec Steam).' : 'Connecte-toi pour voter.' });
      return null;
    }
    const header = req.headers['x-gdsp-commission-csrf'] || req.headers['x-gdsp-csrf'];
    if (!equalSafe(header, pilot.csrfToken)) {
      res.status(403).json({ error: 'Protection CSRF Pilote : actualise la page puis réessaie.', code: 'csrf-rejected' });
      return null;
    }
    return pilot;
  }

  // --- État de session Commission (Pilote + Commissaire simultanément possibles) ---
  app.get('/api/commission/session', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const steward = resolveStewardAuth(req);
    const pilot = resolvePilotAuth(req);
    res.json({
      steward: steward.ok
        ? { authenticated: true, user: steward.user, via: steward.via, csrfToken: steward.csrfToken || '' }
        : { authenticated: false },
      pilot: pilot.ok
        ? { authenticated: true, driverId: pilot.driverId, name: pilot.name, team: pilot.team, csrfToken: pilot.csrfToken }
        : { authenticated: false }
    });
  });

  // --- Connexion Pilote par Steam (OpenID 2.0) ---
  // Steam prouve que la personne possède le compte : le SteamID64 n'est plus
  // un « mot de passe » que n'importe qui peut lire sur un profil public.
  const steamEndpoint = String(env.COMMISSION_STEAM_OPENID_URL || STEAM_OPENID_ENDPOINT);
  const steamFetch = deps.fetch || ((...a) => fetch(...a));
  function siteOrigin(req) {
    const configured = (!localHttp(req) && deps.publicOrigin) ? String(deps.publicOrigin(req) || '') : '';
    return (configured || (req.protocol + '://' + req.get('host'))).replace(/\/+$/, '');
  }
  function steamReturnTo(req, stateValue) {
    return siteOrigin(req) + '/api/commission/pilot/steam/return?state=' + encodeURIComponent(stateValue);
  }
  function backToPortal(res, code, next = '') {
    res.set('Cache-Control', 'no-store');
    // Même en cas d'échec, on revient à la page de départ : ?pilot=<code> y affiche la raison.
    if (SAFE_NEXT.test(next)) {
      const [page, hash] = next.split('#');
      return res.redirect(303, code === 'ok' ? next : page + '?pilot=' + encodeURIComponent(code) + (hash ? '#' + hash : ''));
    }
    return res.redirect(303, '/commission?pilot=' + encodeURIComponent(code));
  }

  app.get('/api/commission/pilot/steam', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.secure && !localHttp(req)) return res.status(400).json({ error: 'Utilise HTTPS pour te connecter.' });
    const stateValue = crypto.randomBytes(24).toString('hex');
    // SameSite=Lax : le retour depuis Steam est une navigation de premier niveau.
    res.cookie(localHttp(req) ? STEAM_STATE_DEV_COOKIE : STEAM_STATE_COOKIE, stateValue, {
      httpOnly: true, secure: !localHttp(req), sameSite: 'lax', path: '/', maxAge: STEAM_STATE_TTL_SECONDS * 1000
    });
    const next = String(req.query?.next || '');
    if (SAFE_NEXT.test(next)) {
      res.cookie(localHttp(req) ? STEAM_NEXT_DEV_COOKIE : STEAM_NEXT_COOKIE, next, {
        httpOnly: true, secure: !localHttp(req), sameSite: 'lax', path: '/', maxAge: STEAM_STATE_TTL_SECONDS * 1000
      });
      // Une tentative abandonnée depuis un sondage ne doit pas détourner celle-ci.
    } else clearNamedCookie(req, res, STEAM_NEXT_COOKIE, STEAM_NEXT_DEV_COOKIE);
    const origin = siteOrigin(req);
    const params = new URLSearchParams({
      'openid.ns': OPENID_NS,
      'openid.mode': 'checkid_setup',
      'openid.return_to': steamReturnTo(req, stateValue),
      'openid.realm': origin + '/',
      'openid.identity': OPENID_SELECT,
      'openid.claimed_id': OPENID_SELECT
    });
    return res.redirect(302, steamEndpoint + '?' + params.toString());
  });

  app.get('/api/commission/pilot/steam/return', async (req, res) => {
    const expectedState = readNamedCookie(req, STEAM_STATE_COOKIE, STEAM_STATE_DEV_COOKIE);
    clearNamedCookie(req, res, STEAM_STATE_COOKIE, STEAM_STATE_DEV_COOKIE);
    const next = readNamedCookie(req, STEAM_NEXT_COOKIE, STEAM_NEXT_DEV_COOKIE);
    if (next) clearNamedCookie(req, res, STEAM_NEXT_COOKIE, STEAM_NEXT_DEV_COOKIE);
    if (!req.secure && !localHttp(req)) return backToPortal(res, 'https', next);
    const rate = loginLimiter(req.ip || 'unknown');
    if (!rate.allowed) return backToPortal(res, 'rate', next);
    const q = req.query || {};
    const stateValue = String(q.state || '');
    if (!expectedState || !equalSafe(stateValue, expectedState)) return backToPortal(res, 'expired', next);
    if (q['openid.mode'] === 'cancel') return backToPortal(res, 'cancel', next);
    const claimed = String(q['openid.claimed_id'] || '');
    const match = /^https:\/\/steamcommunity\.com\/openid\/id\/(7656119\d{10})$/.exec(claimed);
    if (q['openid.ns'] !== OPENID_NS || q['openid.mode'] !== 'id_res' || !match ||
        String(q['openid.identity'] || '') !== claimed ||
        String(q['openid.op_endpoint'] || '') !== steamEndpoint ||
        String(q['openid.return_to'] || '') !== steamReturnTo(req, stateValue)) {
      return backToPortal(res, 'invalid', next);
    }
    // Vérification directe auprès de Steam (signature et nonce à usage unique).
    let valid = false;
    try {
      const body = new URLSearchParams();
      for (const [k, v] of Object.entries(q)) if (k.startsWith('openid.') && typeof v === 'string') body.set(k, v);
      body.set('openid.mode', 'check_authentication');
      const check = await steamFetch(steamEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      });
      const text = check.ok ? await check.text() : '';
      valid = /^is_valid\s*:\s*true\s*$/m.test(text);
    } catch (e) {
      console.error('commission steam check:', e.message);
      return backToPortal(res, 'steam-unavailable', next);
    }
    if (!valid) return backToPortal(res, 'invalid', next);
    try {
      const found = findPilotBySteamId(match[1], await loadFullEvents());
      if (!found.ok) return backToPortal(res, 'unknown', next);
      const token = signRoleToken(
        { role: 'pilot', driverId: found.pilot.driverId, name: found.pilot.name, team: found.pilot.team, via: 'steam' },
        PILOT_TTL_SECONDS,
        env
      );
      setNamedCookie(req, res, PILOT_COOKIE, PILOT_DEV_COOKIE, token, PILOT_TTL_SECONDS);
      return backToPortal(res, 'ok', next);
    } catch (e) {
      console.error('commission steam login:', e.message);
      return backToPortal(res, 'error', next);
    }
  });

  // Ancienne connexion Nom + SteamID64 : rien de secret, donc désactivée par défaut.
  // COMMISSION_PILOT_LEGACY_LOGIN=1 la rétablit (essais locaux, transition).
  app.post('/api/commission/pilot/login', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (String(env.COMMISSION_PILOT_LEGACY_LOGIN || '') !== '1') {
      return res.status(410).json({ error: 'Connexion par SteamID retirée : utilise « Se connecter avec Steam ».', code: 'steam-login-required' });
    }
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Origine de connexion refusée.' });
    if (!req.secure && !localHttp(req)) return res.status(400).json({ error: 'Utilise HTTPS pour te connecter.' });
    const rate = loginLimiter(req.ip || 'unknown');
    if (!rate.allowed) {
      return res.set('Retry-After', String(rate.retryAfterSec)).status(429).json({
        error: 'Trop de tentatives de connexion. Réessaie dans quelques minutes.',
        retryAfterSec: rate.retryAfterSec
      });
    }
    try {
      const name = String(req.body?.name || '');
      const steamId = String(req.body?.steamId || '');
      const fullEvents = await loadFullEvents();
      const verified = verifyPilotIdentity({ name, steamId }, fullEvents);
      if (!verified.ok) {
        return res.status(401).json({ error: verified.error });
      }
      const token = signRoleToken(
        {
          role: 'pilot',
          driverId: verified.pilot.driverId,
          name: verified.pilot.name,
          team: verified.pilot.team
        },
        PILOT_TTL_SECONDS,
        env
      );
      setNamedCookie(req, res, PILOT_COOKIE, PILOT_DEV_COOKIE, token, PILOT_TTL_SECONDS);
      return res.json({
        authenticated: true,
        pilot: verified.pilot,
        csrfToken: csrfForToken(token, 'gdsp-pilot-csrf-v1'),
        expiresIn: PILOT_TTL_SECONDS
      });
    } catch (e) {
      console.error('commission pilot login:', e.message);
      return res.status(503).json({ error: 'Service événements temporairement indisponible pour vérifier ton identité.' });
    }
  });

  // Sondages des manches au choix des pilotes (vote = nom + SteamID64, ou session Pilote Steam).
  if (deps.pollStore && deps.loadEvent) {
    require('../round-polls/api').mountRoundPollRoutes(app, {
      store: deps.pollStore, loadEvent: deps.loadEvent, saveEventData, checkAdmin: checkAdminAuth,
      resolvePilotAuth: resolveVoterAuth, verifyPilotWrite: (req, res) => verifyPilotWrite(req, res, resolveVoterAuth)
    });
    require('../coach/api').mountCoachRoutes(app, { loadFullEvents, resolvePilotAuth: resolveNameSteamIdAuth, corners: deps.replayCorners, laps: deps.coachLaps });
    app.post('/api/round-polls/login', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!sameOrigin(req)) return res.status(403).json({ error: 'Origine de connexion refusée.' });
      if (!req.secure && !localHttp(req)) return res.status(400).json({ error: 'Utilise HTTPS pour te connecter.' });
      const rate = loginLimiter(req.ip || 'unknown');
      if (!rate.allowed) {
        return res.set('Retry-After', String(rate.retryAfterSec)).status(429).json({ error: 'Trop de tentatives de connexion. Réessaie dans quelques minutes.' });
      }
      try {
        const verified = verifyPilotIdentity({ name: String(req.body?.name || ''), steamId: String(req.body?.steamId || '') }, await loadFullEvents());
        if (!verified.ok) return res.status(401).json({ error: verified.error });
        const token = signRoleToken({ role: 'voter', driverId: verified.pilot.driverId, name: verified.pilot.name }, PILOT_TTL_SECONDS, env);
        setNamedCookie(req, res, VOTER_COOKIE, VOTER_DEV_COOKIE, token, PILOT_TTL_SECONDS);
        return res.json({ ok: true });
      } catch (e) {
        console.error('round-polls login:', e.message);
        return res.status(503).json({ error: 'Connexion impossible pour le moment. Réessaie.' });
      }
    });
    app.post('/api/round-polls/logout', (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!sameOrigin(req)) return res.status(403).json({ error: 'Origine refusée.' });
      clearNamedCookie(req, res, VOTER_COOKIE, VOTER_DEV_COOKIE);
      res.json({ ok: true });
    });
  }

  app.post('/api/commission/pilot/logout', (req, res) => {
    res.set('Cache-Control', 'no-store');
    clearNamedCookie(req, res, PILOT_COOKIE, PILOT_DEV_COOKIE);
    res.json({ ok: true });
  });

  // --- Connexion Commissaire dédiée ---
  app.post('/api/commission/steward/login', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Origine de connexion refusée.' });
    if (!req.secure && !localHttp(req)) return res.status(400).json({ error: 'Utilise HTTPS pour te connecter.' });
    const rate = loginLimiter(req.ip || 'unknown');
    if (!rate.allowed) {
      return res.set('Retry-After', String(rate.retryAfterSec)).status(429).json({
        error: 'Trop de tentatives de connexion. Réessaie dans quelques minutes.',
        retryAfterSec: rate.retryAfterSec
      });
    }
    const username = String(req.body?.username || '');
    const password = String(req.body?.password || '');
    if (username.length > 200 || password.length > 1024) {
      return res.status(401).json({ error: 'Identifiants refusés.' });
    }
    const check = await checkStewardOrAdminCredentials(username, password, env);
    if (!check.ok) {
      return res.status(401).json({ error: check.error || 'Identifiant ou mot de passe incorrect.' });
    }
    let token;
    try {
      token = signRoleToken({ role: 'steward', sub: check.user }, STEWARD_TTL_SECONDS, env);
    } catch (e) {
      console.error('commission steward login:', e.message);
      return res.status(503).json({ error: 'Connexion Commissaire non configurée sur ce serveur (JWT_SECRET).', code: 'auth-not-configured' });
    }
    setNamedCookie(req, res, STEWARD_COOKIE, STEWARD_DEV_COOKIE, token, STEWARD_TTL_SECONDS);
    return res.json({
      authenticated: true,
      user: check.user,
      csrfToken: csrfForToken(token, 'gdsp-steward-csrf-v1'),
      expiresIn: STEWARD_TTL_SECONDS
    });
  });

  app.post('/api/commission/steward/logout', (req, res) => {
    res.set('Cache-Control', 'no-store');
    clearNamedCookie(req, res, STEWARD_COOKIE, STEWARD_DEV_COOKIE);
    res.json({ ok: true });
  });

  // --- Vue d'ensemble publique + filtrée selon le rôle connecté ---
  app.get('/api/commission/overview', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const store = await getCommissionStore();
      const [settings, allCases, fullEvents] = await Promise.all([
        store ? store.getSettings() : Promise.resolve({ ...DEFAULT_SETTINGS }),
        store ? store.listCases() : Promise.resolve([]),
        loadFullEvents()
      ]);
      const steward = resolveStewardAuth(req);
      const pilot = resolvePilotAuth(req);
      const viewer = steward.ok
        ? { role: 'steward', user: steward.user }
        : pilot.ok
          ? { role: 'pilot', driverId: pilot.driverId, name: pilot.name }
          : { role: 'public' };

      const summary = computeWarningSummary(fullEvents, settings, allCases);
      const responseHours = summary.settings.responseDeadlineHours;
      const visibleCases = filterCasesForViewer(allCases, viewer).map(c =>
        (c.status === 'pending' || c.status === 'in_review')
          ? { ...c, responseDeadline: caseResponseDeadline(c, responseHours) }
          : c
      );
      const catalog = buildEventsCatalogForCommission(fullEvents, summary.settings);

      const pendingTotal = allCases.filter(c => c.status === 'pending' || c.status === 'in_review').length;
      const decidedTotal = allCases.filter(c => c.status === 'decided' || c.status === 'dismissed').length;

      res.json({
        viewer,
        settings: summary.settings,
        stats: {
          decidedTotal,
          // On expose le compteur global de dossiers en cours sans divulguer aucun nom/détail privé
          pendingTotal
        },
        warnings: {
          global: summary.global,
          byEvent: summary.byEvent
        },
        legacyDecisionsByEvent: summary.legacyDecisionsByEvent,
        cases: visibleCases,
        catalog
      });
    } catch (e) {
      console.error('commission overview:', e.message);
      res.status(503).json({ error: 'Données de la Commission temporairement indisponibles.' });
    }
  });

  // --- Réglage des seuils d'alerte d'avertissements (Commissaire uniquement) ---
  app.put('/api/commission/settings', async (req, res) => {
    const steward = verifyStewardWrite(req, res);
    if (!steward) return;
    try {
      const store = await getCommissionStore();
      if (!store) return res.status(503).json({ error: 'Stockage Commission indisponible.' });
      const champ = Number(req.body?.championshipWarningThreshold);
      const glob = Number(req.body?.globalWarningThreshold);
      if (!Number.isFinite(champ) || champ < 1 || champ > 50 || !Number.isFinite(glob) || glob < 1 || glob > 100) {
        return res.status(400).json({ error: 'Seuils invalides (Championnat : 1 à 50, Global : 1 à 100).' });
      }
      const patch = { championshipWarningThreshold: champ, globalWarningThreshold: glob };
      // Délais facultatifs : absents = inchangés ; 0 = pas de délai.
      for (const key of ['protestDeadlineHours', 'responseDeadlineHours']) {
        const raw = req.body?.[key];
        if (raw === undefined || raw === null || raw === '') continue;
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 0 || n > MAX_DEADLINE_HOURS) {
          return res.status(400).json({ error: `Délais invalides (0 à ${MAX_DEADLINE_HOURS} heures, 0 = sans délai).` });
        }
        patch[key] = n;
      }
      const updated = await store.updateSettings(patch, steward.user);
      res.json({ ok: true, settings: updated });
    } catch (e) {
      console.error('commission settings:', e.message);
      res.status(500).json({ error: 'Impossible d’enregistrer les seuils.' });
    }
  });

  // --- Dépôt d'une réclamation (Pilote connecté) ou ouverture d'enquête d'office (Commissaire) ---
  app.post('/api/commission/cases', async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Origine refusée.' });
    const stewardAuth = resolveStewardAuth(req);
    const pilotAuth = resolvePilotAuth(req);
    const requestedOrigin = String(req.body?.origin || '');

    let actorRole = '';
    let actorName = '';
    let actorDriverId = '';

    if (stewardAuth.ok && (requestedOrigin === 'steward_inquiry' || !pilotAuth.ok)) {
      const checked = verifyStewardWrite(req, res);
      if (!checked) return;
      actorRole = 'steward';
      actorName = checked.user;
    } else if (pilotAuth.ok) {
      const checked = verifyPilotWrite(req, res);
      if (!checked) return;
      actorRole = 'pilot';
      actorName = checked.name;
      actorDriverId = checked.driverId;
    } else {
      return res.status(401).json({ error: 'Connecte-toi en tant que Pilote (Nom + SteamID) ou Commissaire pour déposer un dossier.' });
    }

    try {
      const store = await getCommissionStore();
      if (!store) return res.status(503).json({ error: 'Stockage Commission indisponible.' });
      const fullEvents = await loadFullEvents();
      const eventSlug = cleanSingleLine(req.body?.eventSlug, 80);
      const ev = fullEvents.find(x => x && x.slug === eventSlug && !x._deleted && x.name !== '[DELETED]');
      if (!ev) return res.status(400).json({ error: 'Sélectionne un événement valide.' });
      const commMode = eventCommissionMode(ev);
      if (commMode === 'none') {
        return res.status(400).json({ error: 'Cet événement (Open / Fiesta / sans Commission) ne dispose pas de Commission de course.' });
      }
      if (commMode === 'archive' && actorRole !== 'steward') {
        return res.status(400).json({ error: 'Cet événement est clôturé et archivé : le dépôt de nouvelles réclamations est fermé.' });
      }

      const rounds = groupEventRounds(ev.data?.sessions);
      const directory = buildDriverDirectory(fullEvents);
      const eventDirectory = buildDriverDirectory([ev]);

      const hasSession = req.body?.roundIndex !== '' && req.body?.roundIndex != null && req.body?.sessionIndex !== '' && req.body?.sessionIndex != null;
      let roundIndex = null;
      let sessionIndex = null;
      if (hasSession) {
        roundIndex = Number(req.body.roundIndex);
        sessionIndex = Number(req.body.sessionIndex);
        if (!Number.isInteger(roundIndex) || !Number.isInteger(sessionIndex) || !rounds[roundIndex] || !rounds[roundIndex].sessions[sessionIndex]) {
          return res.status(400).json({ error: 'Manche ou session introuvable dans cet événement.' });
        }
      }

      const respondentId = cleanSingleLine(req.body?.respondentId, 64);
      if (!respondentId) {
        return res.status(400).json({ error: 'Sélectionne le pilote impliqué / visé par le dossier.' });
      }
      const respondentEntry = eventDirectory.get(respondentId) || directory.get(respondentId);
      const respondentName = (respondentEntry && respondentEntry.name) || cleanSingleLine(req.body?.respondentName, 100);
      if (!respondentName) {
        return res.status(400).json({ error: 'Pilote impliqué introuvable.' });
      }

      if (actorRole === 'pilot') {
        if (respondentId === actorDriverId) {
          return res.status(400).json({ error: 'Tu ne peux pas déposer une réclamation contre toi-même.' });
        }
        // Un pilote doit avoir participé à cet événement (ou être connu du championnat) pour réclamer dessus
        if (!eventDirectory.has(actorDriverId)) {
          return res.status(403).json({ error: 'Seuls les pilotes ayant pris part à cet événement peuvent y déposer une réclamation.' });
        }
      }

      // Délai de réclamation : compté depuis le départ de la dernière session de
      // la manche. Les commissaires peuvent toujours ouvrir un dossier d'office.
      if (actorRole === 'pilot' && hasSession) {
        const settings = normalizeSettings({}, await store.getSettings());
        const deadline = roundProtestDeadline(rounds[roundIndex], settings.protestDeadlineHours);
        if (deadline && nowMs() > Date.parse(deadline)) {
          return res.status(400).json({
            error: `Délai de réclamation dépassé : les réclamations sur cette manche étaient possibles jusqu’au ${parisDateLabel(deadline)} (${settings.protestDeadlineHours} h après la dernière session). Contacte la Commission si un fait nouveau le justifie.`,
            protestDeadline: deadline
          });
        }
      }

      const description = cleanText(req.body?.description, 2000);
      if (description.length < 10) {
        return res.status(400).json({ error: 'Décris précisément l’incident (au moins 10 caractères : tour, virage, faits).' });
      }
      const lapOrTime = cleanSingleLine(req.body?.lapOrTime, 120);
      const evidenceUrl = cleanSafeHttpUrl(req.body?.evidenceUrl);
      if (req.body?.evidenceUrl && String(req.body.evidenceUrl).trim() && !evidenceUrl) {
        return res.status(400).json({ error: 'Lien vidéo / preuve invalide (utilise une adresse http:// ou https://).' });
      }

      const complainantId = actorRole === 'pilot' ? actorDriverId : cleanSingleLine(req.body?.complainantId, 64);
      const complainantEntry = complainantId ? (eventDirectory.get(complainantId) || directory.get(complainantId)) : null;
      const complainantName = actorRole === 'pilot'
        ? actorName
        : (complainantEntry ? complainantEntry.name : `Direction de course (${actorName})`);

      const created = await store.createCase({
        status: 'pending',
        origin: actorRole === 'steward' && !complainantEntry ? 'steward_inquiry' : 'pilot_protest',
        eventSlug: ev.slug,
        eventName: ev.name || ev.slug,
        roundIndex,
        sessionIndex,
        sessionLabel: sessionDisplayLabel(rounds, roundIndex, sessionIndex),
        lapOrTime,
        complainantId: complainantEntry ? complainantEntry.id : (actorRole === 'pilot' ? actorDriverId : ''),
        complainantName,
        respondentId,
        respondentName,
        description,
        evidenceUrl
      });

      res.status(201).json({ ok: true, case: created });
    } catch (e) {
      console.error('commission create case:', e.message);
      res.status(500).json({ error: 'Impossible d’enregistrer la réclamation.' });
    }
  });

  // --- Droit de réponse du pilote mis en cause sur un dossier en attente ---
  app.post('/api/commission/cases/:id/response', async (req, res) => {
    const pilot = verifyPilotWrite(req, res);
    if (!pilot) return;
    try {
      const store = await getCommissionStore();
      if (!store) return res.status(503).json({ error: 'Stockage Commission indisponible.' });
      const existing = await store.getCase(String(req.params.id || ''));
      if (!existing) return res.status(404).json({ error: 'Dossier introuvable.' });
      if (existing.respondentId !== pilot.driverId) {
        return res.status(403).json({ error: 'Seul le pilote mis en cause peut déposer une observation en défense sur ce dossier.' });
      }
      if (existing.status === 'decided' || existing.status === 'dismissed') {
        return res.status(400).json({ error: 'Ce dossier a déjà été jugé et clôturé.' });
      }
      const settings = normalizeSettings({}, await store.getSettings());
      const responseDeadline = caseResponseDeadline(existing, settings.responseDeadlineHours);
      if (responseDeadline && nowMs() > Date.parse(responseDeadline)) {
        return res.status(400).json({
          error: `Délai de réponse dépassé : tu pouvais répondre jusqu’au ${parisDateLabel(responseDeadline)}. La Commission statue avec les éléments du dossier.`,
          responseDeadline
        });
      }
      const note = cleanText(req.body?.respondentNote, 2000);
      if (!note) return res.status(400).json({ error: 'Observation vide.' });
      const updated = await store.updateCase(existing.id, { respondentNote: note });
      res.json({ ok: true, case: updated });
    } catch (e) {
      console.error('commission pilot response:', e.message);
      res.status(500).json({ error: 'Impossible d’enregistrer ta réponse.' });
    }
  });

  // --- Changement de statut en cours d'instruction / Jugement par un Commissaire ---
  app.post('/api/commission/cases/:id/judge', async (req, res) => {
    const steward = verifyStewardWrite(req, res);
    if (!steward) return;
    try {
      const store = await getCommissionStore();
      if (!store) return res.status(503).json({ error: 'Stockage Commission indisponible.' });
      const existing = await store.getCase(String(req.params.id || ''));
      if (!existing) return res.status(404).json({ error: 'Dossier introuvable.' });

      const action = cleanSingleLine(req.body?.action, 32);
      if (action === 'in_review') {
        const updated = await store.updateCase(existing.id, { status: 'in_review' });
        return res.json({ ok: true, case: updated });
      }

      const verdictType = cleanSingleLine(req.body?.verdictType, 32);
      const validVerdicts = new Set(['no_further_action', 'racing_incident', 'sanction']);
      if (!validVerdicts.has(verdictType)) {
        return res.status(400).json({ error: 'Choisis un verdict valide (fait de course, sans suite, ou sanction).' });
      }
      const reason = cleanText(req.body?.reason, 2000);
      if (reason.length < 4) {
        return res.status(400).json({ error: 'Indique le motif officiel de la décision (au moins 4 caractères).' });
      }

      const fullEvents = await loadFullEvents();
      const ev = fullEvents.find(x => x && x.slug === existing.eventSlug);
      if (!ev) return res.status(404).json({ error: 'Événement lié au dossier introuvable.' });

      const evData = JSON.parse(JSON.stringify(ev.data || {}));
      evData.penMap = (evData.penMap && typeof evData.penMap === 'object') ? evData.penMap : {};
      const rounds = groupEventRounds(evData.sessions);

      // Si une décision précédente avait déjà posé des clés dans penMap pour ce dossier, les retirer d'abord proprement
      if (existing.decision) {
        if (existing.decision.sessionPenKey && evData.penMap[existing.decision.sessionPenKey]?.caseId === existing.id) {
          delete evData.penMap[existing.decision.sessionPenKey];
        }
        if (existing.decision.champPenKey && evData.penMap[existing.decision.champPenKey]) {
          delete evData.penMap[existing.decision.champPenKey];
        }
      }

      // Pilote sanctionné : par défaut le pilote visé, mais le commissaire peut requalifier sur un autre pilote impliqué
      const directory = buildDriverDirectory([ev]);
      const targetDriverId = cleanSingleLine(req.body?.sanctionedDriverId || existing.respondentId, 64);
      const targetDriverName = (directory.get(targetDriverId)?.name)
        || (targetDriverId === existing.respondentId ? existing.respondentName : cleanSingleLine(req.body?.sanctionedDriverName, 100))
        || targetDriverId;

      const warning = Boolean(req.body?.warning);
      const timeAddRaw = Number(req.body?.timeAdd || 0);
      const timeAdd = Number.isFinite(timeAddRaw) ? timeAddRaw : 0;
      const pointsDeltaRaw = Number(req.body?.pointsDelta || 0);
      const pointsDelta = Number.isFinite(pointsDeltaRaw) ? pointsDeltaRaw : 0;
      const dq = Boolean(req.body?.dq);
      const dnf = !dq && Boolean(req.body?.dnf);
      const dns = !dq && !dnf && Boolean(req.body?.dns);
      const conductSeverity = cleanSingleLine(req.body?.conductSeverity, 24);
      const conductReturned = Boolean(req.body?.conductReturned);
      const conductIntentional = Boolean(req.body?.conductIntentional);

      let sessionPenKey = '';
      let champPenKey = '';
      let syncedStandings = false;

      const hasSessionTarget = Number.isInteger(existing.roundIndex) &&
        Number.isInteger(existing.sessionIndex) &&
        Boolean(rounds[existing.roundIndex]?.sessions?.[existing.sessionIndex]);

      if (verdictType === 'sanction') {
        if (!warning && timeAdd === 0 && pointsDelta === 0 && !dq && !dnf && !dns && !conductSeverity) {
          return res.status(400).json({ error: 'Sélectionne au moins une mesure (avertissement, secondes, points, DQ/DNF/DNS ou qualification Propreté Global).' });
        }
        if ((warning || timeAdd !== 0 || dq || dnf || dns || conductSeverity) && !hasSessionTarget) {
          return res.status(400).json({ error: 'Une pénalité de session (avertissement, temps, DQ ou Propreté) nécessite qu’une manche/course soit rattachée au dossier. Pour un dossier hors course, utilise un retrait/bonus de points au championnat.' });
        }
      }

      // Synchronisation penMap session (course / qualif)
      if (hasSessionTarget && (verdictType === 'sanction' || conductSeverity === 'clean')) {
        const key = `${existing.roundIndex}:${existing.sessionIndex}:${targetDriverId}`;
        const prevAdj = (evData.penMap[key] && typeof evData.penMap[key] === 'object') ? { ...evData.penMap[key] } : {};
        let touched = false;

        if (verdictType === 'sanction' && (warning || timeAdd !== 0 || dq || dnf || dns)) {
          if (dnf || dns) {
            prevAdj.timeAdd = 0;
            prevAdj.dq = false;
            prevAdj.warning = warning;
            if (dnf) prevAdj.dnf = true; else delete prevAdj.dnf;
            if (dns) prevAdj.dns = true; else delete prevAdj.dns;
          } else {
            delete prevAdj.dnf;
            delete prevAdj.dns;
            // Si une autre pénalité temps existait déjà hors ce dossier, on cumule proprement ou on pose
            prevAdj.timeAdd = (typeof prevAdj.timeAdd === 'number' && prevAdj.caseId && prevAdj.caseId !== existing.id)
              ? prevAdj.timeAdd + timeAdd
              : timeAdd;
            prevAdj.dq = Boolean(prevAdj.dq || dq);
            prevAdj.warning = Boolean(prevAdj.warning || warning);
          }
          prevAdj.note = `[Dossier #${existing.caseNumber}] ${reason}`.slice(0, 300);
          prevAdj.driverName = targetDriverName;
          prevAdj.caseId = existing.id;
          touched = true;
        }

        // Qualification Propreté pour le classement Global (`GDSPGlobalRating.conduct`)
        const sessObj = rounds[existing.roundIndex].sessions[existing.sessionIndex];
        if (sessObj && sessObj.type === 'RACE' && conductSeverity) {
          if (conductSeverity === 'clean') {
            prevAdj.conduct = {
              version: 1,
              reviewed: true,
              incidents: [],
              reason: `[Dossier #${existing.caseNumber}] ${reason}`.slice(0, 300),
              reviewedAt: new Date().toISOString(),
              reviewedBy: steward.user
            };
            touched = true;
          } else if (CONDUCT_SEVERITIES.has(conductSeverity)) {
            const prevIncidents = (prevAdj.conduct?.reviewed && Array.isArray(prevAdj.conduct.incidents) && prevAdj.caseId && prevAdj.caseId !== existing.id)
              ? prevAdj.conduct.incidents.slice()
              : [];
            prevIncidents.push({
              severity: conductSeverity,
              returned: conductReturned,
              intentional: conductIntentional
            });
            prevAdj.conduct = {
              version: 1,
              reviewed: true,
              incidents: prevIncidents,
              reason: `[Dossier #${existing.caseNumber}] ${reason}`.slice(0, 300),
              reviewedAt: new Date().toISOString(),
              reviewedBy: steward.user
            };
            touched = true;
          }
        }

        if (touched) {
          evData.penMap[key] = prevAdj;
          sessionPenKey = key;
          syncedStandings = true;
        }
      } else if (hasSessionTarget && (verdictType === 'racing_incident' || verdictType === 'no_further_action') && req.body?.markCleanConduct === true) {
        // Option : qualifier la course comme examinée sans faute retenue (100/100 Propreté Global)
        const sessObj = rounds[existing.roundIndex].sessions[existing.sessionIndex];
        if (sessObj && sessObj.type === 'RACE') {
          const key = `${existing.roundIndex}:${existing.sessionIndex}:${targetDriverId}`;
          const prevAdj = (evData.penMap[key] && typeof evData.penMap[key] === 'object') ? { ...evData.penMap[key] } : {};
          if (!prevAdj.conduct) {
            prevAdj.conduct = {
              version: 1,
              reviewed: true,
              incidents: [],
              reason: `[Dossier #${existing.caseNumber}] ${reason}`.slice(0, 300),
              reviewedAt: new Date().toISOString(),
              reviewedBy: steward.user
            };
            prevAdj.caseId = existing.id;
            evData.penMap[key] = prevAdj;
            sessionPenKey = key;
            syncedStandings = true;
          }
        }
      }

      // Synchronisation penMap Championnat (retrait ou bonus de points au général)
      if (verdictType === 'sanction' && pointsDelta !== 0) {
        champPenKey = `champ:${targetDriverId}:case-${existing.caseNumber}`;
        evData.penMap[champPenKey] = {
          driverId: targetDriverId,
          driverName: targetDriverName,
          pointsDelta,
          note: `[Dossier #${existing.caseNumber}] ${reason}`.slice(0, 300),
          caseId: existing.id
        };
        syncedStandings = true;
      }

      if (syncedStandings || existing.decision?.syncedStandings) {
        await saveEventData(ev.slug, evData, steward.user);
      }

      const finalStatus = verdictType === 'no_further_action' ? 'dismissed' : 'decided';
      const decision = {
        verdictType,
        sanctionedDriverId: verdictType === 'sanction' ? targetDriverId : '',
        sanctionedDriverName: verdictType === 'sanction' ? targetDriverName : '',
        warning: verdictType === 'sanction' ? warning : false,
        timeAdd: verdictType === 'sanction' ? timeAdd : 0,
        pointsDelta: verdictType === 'sanction' ? pointsDelta : 0,
        dq: verdictType === 'sanction' ? dq : false,
        dnf: verdictType === 'sanction' ? dnf : false,
        dns: verdictType === 'sanction' ? dns : false,
        conductSeverity: conductSeverity || '',
        conductReturned,
        conductIntentional,
        reason,
        decidedBy: steward.user,
        decidedAt: new Date().toISOString(),
        syncedStandings,
        sessionPenKey,
        champPenKey
      };

      const updatedCase = await store.updateCase(existing.id, {
        status: finalStatus,
        respondentId: verdictType === 'sanction' ? targetDriverId : existing.respondentId,
        respondentName: verdictType === 'sanction' ? targetDriverName : existing.respondentName,
        decision
      });

      // Recalculer l'état d'alerte d'avertissements après synchronisation pour informer immédiatement le commissaire
      const refreshedEvents = fullEvents.map(item => (item.slug === ev.slug ? { ...item, data: evData } : item));
      const settings = await store.getSettings();
      const allCases = await store.listCases();
      const summary = computeWarningSummary(refreshedEvents, settings, allCases);
      const champDriverWarn = summary.byEvent[ev.slug]?.drivers?.find(d => d.driverId === targetDriverId) || null;
      const globalDriverWarn = summary.global.drivers.find(d => d.driverId === targetDriverId) || null;

      res.json({
        ok: true,
        case: updatedCase,
        syncedStandings,
        warningStatus: {
          championship: champDriverWarn,
          global: globalDriverWarn
        }
      });
    } catch (e) {
      console.error('commission judge case:', e.message);
      res.status(500).json({ error: 'Impossible d’appliquer le jugement : ' + e.message });
    }
  });

  // --- Suppression / annulation d'un dossier (Commissaire uniquement, nettoie aussi penMap si synchronisé) ---
  app.delete('/api/commission/cases/:id', async (req, res) => {
    const steward = verifyStewardWrite(req, res);
    if (!steward) return;
    try {
      const store = await getCommissionStore();
      if (!store) return res.status(503).json({ error: 'Stockage Commission indisponible.' });
      const existing = await store.getCase(String(req.params.id || ''));
      if (!existing) return res.status(404).json({ error: 'Dossier introuvable.' });

      if (existing.decision && (existing.decision.sessionPenKey || existing.decision.champPenKey)) {
        const fullEvents = await loadFullEvents();
        const ev = fullEvents.find(x => x && x.slug === existing.eventSlug);
        if (ev && ev.data && ev.data.penMap) {
          const evData = JSON.parse(JSON.stringify(ev.data));
          let changed = false;
          if (existing.decision.sessionPenKey && evData.penMap[existing.decision.sessionPenKey]?.caseId === existing.id) {
            delete evData.penMap[existing.decision.sessionPenKey];
            changed = true;
          }
          if (existing.decision.champPenKey && evData.penMap[existing.decision.champPenKey]) {
            delete evData.penMap[existing.decision.champPenKey];
            changed = true;
          }
          if (changed) {
            await saveEventData(ev.slug, evData, steward.user);
          }
        }
      }

      await store.deleteCase(existing.id);
      res.json({ ok: true });
    } catch (e) {
      console.error('commission delete case:', e.message);
      res.status(500).json({ error: 'Impossible de supprimer ce dossier.' });
    }
  });
}

module.exports = {
  mountCommissionRoutes,
  stewardUsers,
  checkStewardOrAdminCredentials
};
