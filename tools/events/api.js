'use strict';
/*
 * Événements & authentification — rapatriés du service `gdsp-render-backend`
 * dans ce dépôt, pour que le site n'ait plus qu'un seul service à joindre.
 *
 * Ce module remplace exactement l'API du backend, contrat inchangé :
 *
 *   POST   /api/admin/login          {username,password} → {token,expiresIn}
 *   GET    /api/events               → {events:[{slug,name,kind,points_config,updated_at}]}
 *   GET    /api/gallery-photos       → {photos:[{slug,event,key,caption}]} (accueil)
 *   GET    /api/gallery-photos/:slug/:key → l'image elle-même
 *   GET    /api/events/:slug         → {slug,name,kind,points_config,data,updated_at}
 *   POST   /api/events               création (admin)   — 409 si le slug existe
 *   PUT    /api/events/:slug         métadonnées (admin)
 *   DELETE /api/events/:slug         suppression (admin)
 *   POST   /api/events/:slug/data    sauvegarde du championnat (admin)
 *   GET    /api/championship         compat mono-événement
 *   POST   /api/save-championship    compat mono-événement (admin)
 *
 * Différences volontaires avec l'ancien service :
 *   1. Aucun identifiant de secours. L'ancien code acceptait `gdspadmin` /
 *      `gdsp290` et signait ses jetons avec `"dev-jwt-secret-change-me"` quand
 *      les variables manquaient : ce dépôt est public, ces valeurs aussi.
 *      Ici, sans `ADMIN_PASSWORD` et `JWT_SECRET`, le login refuse de signer.
 *   2. Plus de CORS : le site et l'API sont servis par la même origine.
 *   3. Le jeton est un JWT HS256 de 8 h, comme avant — les sessions ouvertes
 *      sur l'ancien backend restent valides tant que `JWT_SECRET` est le même.
 *
 * Tables utilisées : `gdsp_events` uniquement (plus `gdsp_championship_data`,
 * relue une fois pour la migration si elle existe). Aucune table du schéma
 * `telemetry`.
 */

const crypto = require('crypto');

const EVENT_KIND_META = Object.freeze({
  championship: { label: 'Championnat', globalCoef: 1.0 },
  endurance: { label: 'Endurance', globalCoef: 1.0 },
  cup: { label: 'Cup', globalCoef: 0.75 },
  annual: { label: 'Course annuelle', globalCoef: 1.0 },
  open: { label: 'Open', globalCoef: 0.5 },
  fiesta: { label: 'Fiesta', globalCoef: 0 },
  trackday: { label: 'Trackday', globalCoef: 0 },
  archive: { label: 'Archive', globalCoef: 1.0 }
});
const VALID_KINDS = Object.freeze(Object.keys(EVENT_KIND_META));
function defaultGlobalCoefForKind(kind) {
  return Object.hasOwn(EVENT_KIND_META, kind) ? EVENT_KIND_META[kind].globalCoef : 1.0;
}
// Le poids Global dépend uniquement de la sorte d'événement. D'anciens événements
// gardent un coefficient saisi à la main : il est ignoré. Une archive prend le poids
// de sa catégorie d'origine ; sans catégorie d'origine, elle garde le poids enregistré.
function withKindCoef(kind, pointsConfig) {
  if (!pointsConfig || typeof pointsConfig !== 'object') return pointsConfig;
  const source = kind === 'archive' ? pointsConfig.originalKind : kind;
  if (source === 'archive' || !Object.hasOwn(EVENT_KIND_META, String(source))) return pointsConfig;
  return Object.assign({}, pointsConfig, { globalCoef: defaultGlobalCoefForKind(source) });
}
function normalizeEventRow(row) {
  return row ? Object.assign({}, row, { points_config: withKindCoef(row.kind, row.points_config) }) : null;
}

const DEFAULT_POINTS = {
  pointsScale: [41, 38, 35, 32, 30, 28, 26, 24, 22, 20, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
  polePoints: 1,
  fastestLapPoints: 0,
  doubleLongRaces: false,
  longRaceMinutes: 60,
  minPercentDistance: 0.75,
  jokerCount: 0,
  jokerEnabled: false,
  globalCoef: 1.0
};

const TOKEN_TTL_SECONDS = 8 * 60 * 60;
const LEGACY_SLUG = 'lola-t290-2026';
const LEGACY_NAME = 'International Series Lola T290 — 2026';
const LEGACY_POINTS = {
  pointsScale: DEFAULT_POINTS.pointsScale,
  polePoints: 1,
  doubleLongRaces: true,
  longRaceMinutes: 60,
  minPercentDistance: 0.75,
  jokerCount: 5,
  globalCoef: 1.0
};

function isNonEmptyObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0;
}

function validSlug(slug) {
  return typeof slug === 'string' && /^[a-z0-9][a-z0-9-]{1,60}$/.test(slug);
}

/**
 * Secret de signature des jetons.
 *
 * `JWT_SECRET` (32+ caractères, `openssl rand -hex 32`) est la bonne réponse.
 * Faute de mieux, on le dérive de `ADMIN_PASSWORD` : c'est aussi un secret
 * serveur, il n'est pas public, et cela évite de bloquer un déploiement où
 * seul le mot de passe a été configuré. Ce qui est formellement interdit, et
 * que faisait l'ancien backend, c'est une constante écrite dans ce dépôt
 * public (`"dev-jwt-secret-change-me"`) : n'importe qui pouvait signer un jeton.
 */
function jwtSecret(env = process.env) {
  const secret = String(env.JWT_SECRET || '').trim();
  if (secret.length >= 16) return secret;
  const password = String(env.ADMIN_PASSWORD || '').trim();
  if (!password) {
    throw new Error(
      'Ni JWT_SECRET ni ADMIN_PASSWORD ne sont configurés : impossible de signer un jeton. ' +
      'Génère un secret avec : openssl rand -hex 32'
    );
  }
  return crypto.createHash('sha256').update('gdsp-admin-token|' + password).digest('hex');
}

/**
 * Comptes administrateurs. Un seul couple historiquement, mais la variable
 * accepte plusieurs comptes séparés par des virgules : `nom:$2…,autre:secret`.
 * Le mot de passe peut être un hash bcrypt (`$2…`), comme le backend le faisait.
 */
function adminUsers(env = process.env) {
  const raw = String(env.ADMIN_PASSWORD || '').trim();
  if (!raw) return [];
  const names = String(env.ADMIN_USERNAME || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  // Un seul utilisateur : le comportement historique.
  if (!raw.includes(':') || raw.startsWith('$2')) {
    return [{ username: names[0] || 'admin', password: raw }];
  }
  return raw.split(',').map(pair => {
    const i = pair.indexOf(':');
    return { username: pair.slice(0, i).trim(), password: pair.slice(i + 1).trim() };
  }).filter(u => u.username && u.password);
}

/**
 * Vérifie un couple identifiant / mot de passe.
 * bcrypt est requis à la demande : un mot de passe en clair n'en a pas besoin.
 */
async function checkCredentials(username, password, env = process.env) {
  const users = adminUsers(env);
  if (!users.length) return { ok: false, error: 'Aucun compte administrateur configuré (ADMIN_PASSWORD absent).' };
  const user = users.find(u => u.username === String(username || ''));
  if (!user) return { ok: false, error: 'Identifiant ou mot de passe incorrect.' };
  const given = String(password || '');
  if (user.password.startsWith('$2')) {
    let bcrypt;
    try { bcrypt = require('bcryptjs'); } catch (e) {
      return { ok: false, error: "Le mot de passe est un hash bcrypt : installe 'bcryptjs' (npm i bcryptjs)." };
    }
    const same = await bcrypt.compare(given, user.password);
    return same ? { ok: true, user: user.username } : { ok: false, error: 'Identifiant ou mot de passe incorrect.' };
  }
  // Comparaison à longueur constante : évite de révéler le préfixe correct.
  return timingSafeStringEqual(given, user.password)
    ? { ok: true, user: user.username }
    : { ok: false, error: 'Identifiant ou mot de passe incorrect.' };
}

function timingSafeStringEqual(a, b) {
  const A = Buffer.from(String(a));
  const B = Buffer.from(String(b));
  if (A.length !== B.length) return false;
  let diff = 0;
  for (let i = 0; i < A.length; i++) diff |= A[i] ^ B[i];
  return diff === 0;
}

/** Signe un jeton admin (HS256, 8 h) — même format que l'ancien backend. */
function signAdminToken(username, env = process.env) {
  const jwt = require('jsonwebtoken');
  return jwt.sign({ sub: username, role: 'admin' }, jwtSecret(env), { expiresIn: TOKEN_TTL_SECONDS, jwtid:crypto.randomUUID() });
}

/**
 * Vérifie un en-tête `Authorization: Bearer …`.
 * @returns {{ok:true,user:string}|{ok:false,reason:'missing'|'invalid'}}
 */
function verifyAdminToken(header, env = process.env) {
  const raw = String(header || '');
  if (!/^Bearer\s+\S/.test(raw)) return { ok: false, reason: 'missing' };
  const token = raw.replace(/^Bearer\s+/i, '').trim();
  let jwt;
  try { jwt = require('jsonwebtoken'); } catch (e) { return { ok: false, reason: 'invalid' }; }
  try {
    const payload = jwt.verify(token, jwtSecret(env),{algorithms:['HS256']});
    if(payload.role!=='admin'||typeof payload.sub!=='string'||!payload.sub||!Number.isFinite(payload.exp))return {ok:false,reason:'invalid'};
    return { ok: true, user: String(payload.sub || 'admin') };
  } catch (e) {
    return { ok: false, reason: 'invalid' };
  }
}

// --- stockage ---------------------------------------------------------------

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS gdsp_events (
  slug          TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('championship','endurance','cup','annual','open','fiesta','trackday','archive')),
  points_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  data          JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by    TEXT
);
CREATE INDEX IF NOT EXISTS idx_gdsp_events_kind ON gdsp_events(kind);
`;

/** Store PostgreSQL minimal : mêmes requêtes que l'ancien backend. */
// Données publiques identiques pour tous : le navigateur peut garder une copie
// mais doit la revalider à chaque lecture (ETag → 304 sans corps si rien n'a
// changé). Le classement global recharge ainsi chaque événement sans le
// retélécharger.
const PUBLIC_EVENT_CACHE = 'private, no-cache';

class EventStore {
  constructor(pool) {
    this.pool = pool;
  }
  async init() {
    await this.pool.query(SCHEMA_SQL);
    await this.pool.query(
      `ALTER TABLE gdsp_events DROP CONSTRAINT IF EXISTS gdsp_events_kind_check;
       ALTER TABLE gdsp_events ADD CONSTRAINT gdsp_events_kind_check
         CHECK (kind IN ('championship','endurance','cup','annual','open','fiesta','trackday','archive'));`
    );
    // Reprise de l'ancienne table mono-championnat, si elle existe encore.
    const legacy = await this.pool.query(`SELECT to_regclass('public.gdsp_championship_data') AS tbl`);
    if (legacy.rows[0] && legacy.rows[0].tbl) {
      const { rows } = await this.pool.query('SELECT championship FROM gdsp_championship_data WHERE id = 1');
      const legacyData = rows[0] && rows[0].championship;
      if (isNonEmptyObject(legacyData)) {
        await this.pool.query(
          `INSERT INTO gdsp_events (slug, name, kind, points_config, data, updated_by)
           VALUES ($1,$2,'championship',$3::jsonb,$4::jsonb,'migration')
           ON CONFLICT (slug) DO NOTHING`,
          [LEGACY_SLUG, LEGACY_NAME, JSON.stringify(LEGACY_POINTS), JSON.stringify(legacyData)]
        );
      }
    }
    return this;
  }
  async list() {
    // Dates calculées une seule fois par événement (sous-requête LATERAL) :
    // sessions importées d'abord, sinon calendrier personnalisé.
    const { rows } = await this.pool.query(
      `SELECT slug, name, kind, points_config, updated_at,
              dates.last_day AS event_date,
              dates.first_day AS start_date,
              dates.last_day AS end_date
         FROM gdsp_events
        CROSS JOIN LATERAL (
          SELECT COALESCE(sessions.first_day, calendar.first_day) AS first_day,
                 COALESCE(sessions.last_day, calendar.last_day) AS last_day
            FROM (SELECT MIN(day) AS first_day, MAX(day) AS last_day
                    FROM (SELECT SUBSTRING(s->>'date' FROM 1 FOR 10) AS day
                            FROM jsonb_array_elements(
                              CASE WHEN jsonb_typeof(data->'sessions') = 'array' THEN data->'sessions' ELSE '[]'::jsonb END
                            ) AS s) AS session_days
                   WHERE day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') AS sessions,
                 (SELECT MIN(k) AS first_day, MAX(k) AS last_day
                    FROM jsonb_object_keys(
                      CASE WHEN jsonb_typeof(data->'customCalendar') = 'object' THEN data->'customCalendar' ELSE '{}'::jsonb END
                    ) AS k
                   WHERE k ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') AS calendar
        ) AS dates
        ORDER BY CASE kind
          WHEN 'championship' THEN 1
          WHEN 'endurance' THEN 2
          WHEN 'cup' THEN 3
          WHEN 'open' THEN 4
          WHEN 'fiesta' THEN 5
          WHEN 'trackday' THEN 6
          ELSE 7
        END,
        CASE WHEN kind = 'archive' THEN COALESCE(dates.last_day, '') END DESC,
        updated_at DESC`
    );
    return rows.map(normalizeEventRow);
  }
  async get(slug) {
    const { rows } = await this.pool.query(
      `SELECT slug, name, kind, points_config, data, updated_at FROM gdsp_events WHERE slug = $1`,
      [slug]
    );
    return normalizeEventRow(rows[0]);
  }
  /**
   * Photos des galeries de tous les événements, sans leur contenu : elles sont
   * enregistrées en base64 dans `data`, trop lourdes pour être envoyées d'un bloc.
   * `key` = empreinte du contenu, donc une adresse stable et cachable par photo.
   * La liste n'est recalculée que si un événement a changé.
   */
  async galleryPhotos() {
    const { rows: [state] } = await this.pool.query(
      `SELECT COUNT(*) AS count, MAX(updated_at) AS updated_at FROM gdsp_events`
    );
    const version = `${state.count}|${state.updated_at ? new Date(state.updated_at).getTime() : 0}`;
    if (this.galleryCache && this.galleryCache.version === version) return this.galleryCache.photos;
    const { rows } = await this.pool.query(
      `SELECT slug, name AS event, md5(photo->>'src') AS key, COALESCE(photo->>'caption', '') AS caption
         FROM gdsp_events
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(data->'galleryImages') = 'array' THEN data->'galleryImages' ELSE '[]'::jsonb END
        ) AS photo
        WHERE photo->>'src' ~* '^data:image/(png|jpe?g|webp);base64,'
          AND name <> '[DELETED]'
          AND COALESCE(points_config->>'_deleted', data->>'_deleted', 'false') = 'false'`
    );
    this.galleryCache = { version, photos: rows };
    return rows;
  }
  async galleryPhoto(slug, key) {
    const { rows } = await this.pool.query(
      `SELECT photo->>'src' AS src
         FROM gdsp_events
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(data->'galleryImages') = 'array' THEN data->'galleryImages' ELSE '[]'::jsonb END
        ) AS photo
        WHERE slug = $1 AND md5(photo->>'src') = $2
        LIMIT 1`,
      [slug, key]
    );
    return rows[0] ? rows[0].src : null;
  }
  async create({ slug, name, kind, pointsConfig, data, user }) {
    const { rows } = await this.pool.query(
      `INSERT INTO gdsp_events (slug, name, kind, points_config, data, updated_by)
       VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6)
       ON CONFLICT (slug) DO NOTHING
       RETURNING slug, name, kind`,
      [slug, name, kind, JSON.stringify(pointsConfig), JSON.stringify(data), user]
    );
    return rows[0] || null;
  }
  async update(slug, patch, user) {
    const fields = [];
    const values = [slug];
    let i = 2;
    if (typeof patch.name === 'string') { fields.push(`name = $${i++}`); values.push(patch.name); }
    if (typeof patch.kind === 'string') { fields.push(`kind = $${i++}`); values.push(patch.kind); }
    if (patch.pointsConfig && typeof patch.pointsConfig === 'object') {
      fields.push(`points_config = $${i++}::jsonb`); values.push(JSON.stringify(patch.pointsConfig));
    }
    if (isNonEmptyObject(patch.data)) { fields.push(`data = $${i++}::jsonb`); values.push(JSON.stringify(patch.data)); }
    if (!fields.length) return { error: 'Rien à mettre à jour.' };
    fields.push('updated_at = NOW()', `updated_by = $${i++}`);
    values.push(user);
    const { rows } = await this.pool.query(
      `UPDATE gdsp_events SET ${fields.join(', ')} WHERE slug = $1
        RETURNING slug, name, kind, points_config, updated_at`,
      values
    );
    return { event: normalizeEventRow(rows[0]) };
  }
  async saveData(slug, data, user) {
    const { rows } = await this.pool.query(
      `UPDATE gdsp_events SET data = $2::jsonb, updated_at = NOW(), updated_by = $3
        WHERE slug = $1 RETURNING updated_at`,
      [slug, JSON.stringify(data), user]
    );
    return rows[0] || null;
  }
  /** Événements liés à AssettoHosting, sans leurs données lourdes (images, tours). */
  async resultsAgentTargets() {
    const { rows } = await this.pool.query(
      `SELECT slug, name, data->>'ahServer' AS server, data->>'ahUuid' AS uuid,
              data->'qualifyingWindow' AS "qualifyingWindow",
              (SELECT COALESCE(jsonb_agg(jsonb_build_object('date', s->'date', 'type', s->'type')), '[]'::jsonb)
                 FROM jsonb_array_elements(
                   CASE WHEN jsonb_typeof(data->'sessions') = 'array' THEN data->'sessions' ELSE '[]'::jsonb END
                 ) AS s) AS sessions
         FROM gdsp_events
        WHERE kind <> 'archive' AND name <> '[DELETED]'
          AND COALESCE(points_config->>'_deleted', data->>'_deleted', 'false') = 'false'
          AND COALESCE(data->>'ahServer', '') <> '' AND COALESCE(data->>'ahUuid', '') <> ''
        ORDER BY slug`
    );
    return rows;
  }
  /** Courses des événements non archivés pour l'agent replays : sans tours ni incidents. */
  async replayAgentEvents() {
    const { rows } = await this.pool.query(
      `SELECT slug, name,
              (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'date', s->'date', 'type', s->'type', 'track', s->'track', 'trackConfig', s->'trackConfig', 'raceStart', s->'raceStart',
                        'lastLap', (SELECT MAX((l->>'timestamp')::numeric) FROM jsonb_array_elements(
                            CASE WHEN jsonb_typeof(s->'laps') = 'array' THEN s->'laps' ELSE '[]'::jsonb END) AS l
                            WHERE jsonb_typeof(l->'timestamp') = 'number'),
                        'pilots', (SELECT jsonb_agg(r->'name') FROM jsonb_array_elements(
                            CASE WHEN jsonb_typeof(s->'results') = 'array' THEN s->'results' ELSE '[]'::jsonb END) AS r))), '[]'::jsonb)
                 FROM jsonb_array_elements(
                   CASE WHEN jsonb_typeof(data->'sessions') = 'array' THEN data->'sessions' ELSE '[]'::jsonb END
                 ) AS s) AS sessions
         FROM gdsp_events
        WHERE kind <> 'archive' AND name <> '[DELETED]'
          AND COALESCE(points_config->>'_deleted', data->>'_deleted', 'false') = 'false'
        ORDER BY slug`
    );
    return rows;
  }
  async linkAssettoHosting(slug, server, uuid, user) {
    const { rows } = await this.pool.query(
      `UPDATE gdsp_events SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb,
        updated_at = NOW(), updated_by = $3 WHERE slug = $1 RETURNING updated_at`,
      [slug, JSON.stringify({ahServer:server, ahUuid:uuid}), user]
    );
    return rows[0] || null;
  }
  async remove(slug) {
    const { rowCount } = await this.pool.query('DELETE FROM gdsp_events WHERE slug = $1', [slug]);
    return rowCount > 0;
  }
  async legacyChampionship() {
    const { rows } = await this.pool.query(
      `SELECT data AS championship, updated_at, points_config FROM gdsp_events WHERE slug = $1`,
      [LEGACY_SLUG]
    );
    return rows[0] || null;
  }
  async saveLegacy(data, user) {
    const { rows } = await this.pool.query(
      `INSERT INTO gdsp_events (slug, name, kind, data, points_config, updated_by)
       VALUES ($1,$2,'championship',$3::jsonb,$4::jsonb,$5)
       ON CONFLICT (slug) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW(), updated_by = EXCLUDED.updated_by
       RETURNING updated_at`,
      [LEGACY_SLUG, LEGACY_NAME, JSON.stringify(data), JSON.stringify(LEGACY_POINTS), user]
    );
    return rows[0] || null;
  }
}

/** Ouvre le store depuis une URL PostgreSQL (même base que le site). */
async function openEventStore(options = {}) {
  const url = options.databaseUrl || process.env.EVENTS_DATABASE_URL || process.env.DATABASE_URL || '';
  if (!url) return null;                       // la route locale répondra 503
  let pg;
  try { pg = require('pg'); } catch (e) { throw new Error("Le module 'pg' est requis (npm i pg)."); }
  const pool = options.pool || new pg.Pool({
    connectionString: url,
    connectionTimeoutMillis:5000,
    query_timeout:10000,
    ssl: /neon\.tech|render\.com/i.test(url) ? { rejectUnauthorized: false } : undefined
  });
  const store = new EventStore(pool);
  try{await store.init();return store;}
  catch(error){if(!options.pool)await pool.end().catch(()=>{});throw error;}
}

// --- routes -----------------------------------------------------------------

/**
 * Monte les routes sur une application Express.
 *
 * Elles doivent être déclarées AVANT le proxy `/api/*` : c'est ce qui permet de
 * garder l'ancien backend en secours route par route (`EVENTS_SOURCE=backend`).
 *
 * @param {import('express').Application} app
 * @param {object} deps { getStore: () => Promise<EventStore|null>, allowLocalAuth }
 */
function mountEventRoutes(app, deps) {
  const getStore = deps.getStore;
  // Fail closed : sans base, 503 JSON local, aucun repli vers un autre hébergeur.
  const storeOrDelegate = async (next,res) => {
    let store = null;
    try {
      store = await getStore();
    } catch (e) {
      console.error('événements: base injoignable —', e.message);
    }
    if (!store) {
      res.set('Retry-After','30');
      res.status(503).json({error:'Service événements indisponible. Vérifier la base de données du serveur.',code:'events-unavailable'});
      return null;
    }
    return store;
  };

  // Connexion : le jeton est un JWT de 8 h, vérifiable ensuite sans base.
  app.post('/api/admin/login', async (req, res, next) => {
    const username = String((req.body && req.body.username) || '');
    const password = String((req.body && req.body.password) || '');
    const check = await checkCredentials(username, password);
    if (!check.ok) return res.status(401).json({ error: check.error });
    try {
      const token = signAdminToken(check.user);
      res.set('X-Admin-Source', 'local');
      res.json({ token, user: check.user, expiresIn: TOKEN_TTL_SECONDS });
    } catch (e) {
      console.error('admin login:', e.message);
      res.status(503).json({ error: e.message, code: 'auth-not-configured' });
    }
  });

  // Vérification : dit oui ou non, sans jamais révéler le secret.
  app.get('/api/admin/verify', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const check = verifyAdminToken(req.headers.authorization);
    if (!check.ok) return res.status(401).json({ ok: false, reason: check.reason });
    res.json({ ok: true, user: check.user });
  });

  // --- lecture publique ---
  app.get('/api/events', async (_req, res, next) => {
    try {
      const store = await storeOrDelegate(next,res);
      if (!store) return undefined;
      const events = await store.list();
      res.set('Cache-Control', PUBLIC_EVENT_CACHE);
      return res.json({ events });
    } catch (e) {
      console.error('GET events:', e.message);
      return res.status(500).json({ error: 'Impossible de lister les événements.' });
    }
  });

  app.get('/api/events/:slug', async (req, res, next) => {
    if (!validSlug(req.params.slug)) return res.status(400).json({ error: 'Slug invalide.' });
    try {
      const store = await storeOrDelegate(next,res);
      if (!store) return undefined;
      const event = await store.get(req.params.slug);
      if (!event) return res.status(404).json({ error: 'Événement introuvable.' });
      res.set('Cache-Control', PUBLIC_EVENT_CACHE);
      return res.json(event);
    } catch (e) {
      console.error('GET event:', e.message);
      return res.status(500).json({ error: "Impossible de lire l'événement." });
    }
  });

  app.get('/api/gallery-photos', async (_req, res, next) => {
    try {
      const store = await storeOrDelegate(next,res);
      if (!store) return undefined;
      const photos = await store.galleryPhotos();
      res.set('Cache-Control', PUBLIC_EVENT_CACHE);
      return res.json({ photos });
    } catch (e) {
      console.error('GET gallery-photos:', e.message);
      return res.status(500).json({ error: 'Impossible de lister les photos.' });
    }
  });

  app.get('/api/gallery-photos/:slug/:key', async (req, res, next) => {
    const { slug, key } = req.params;
    if (!validSlug(slug) || !/^[0-9a-f]{32}$/.test(key)) return res.status(400).json({ error: 'Photo invalide.' });
    try {
      const store = await storeOrDelegate(next,res);
      if (!store) return undefined;
      // Formats matriciels uniquement : jamais de SVG servi depuis notre domaine.
      const match = /^data:image\/(png|jpe?g|webp);base64,([\s\S]+)$/i.exec(await store.galleryPhoto(slug, key) || '');
      if (!match) return res.status(404).json({ error: 'Photo introuvable.' });
      const type = match[1].toLowerCase();
      // L'adresse contient l'empreinte de l'image : son contenu ne change jamais.
      res.set('Cache-Control', 'public, max-age=604800, immutable');
      res.set('Content-Type', 'image/' + (type === 'jpg' ? 'jpeg' : type));
      return res.send(Buffer.from(match[2], 'base64'));
    } catch (e) {
      console.error('GET gallery-photo:', e.message);
      return res.status(500).json({ error: 'Impossible de lire la photo.' });
    }
  });

  app.get('/api/championship', async (_req, res, next) => {
    try {
      const store = await storeOrDelegate(next,res);
      if (!store) return undefined;
      const row = await store.legacyChampionship();
      return res.json({
        championship: (row && row.championship) || {},
        pointsConfig: (row && row.points_config) || null,
        updatedAt: (row && row.updated_at) || null
      });
    } catch (e) {
      return res.status(500).json({ error: 'Impossible de lire le championnat.' });
    }
  });

  // --- écriture (admin) ---
  const admin = (req, res) => {
    const check = verifyAdminToken(req.headers.authorization);
    if (check.ok) return check.user;
    res.status(401).json({
      error: check.reason === 'missing'
        ? 'Connexion administrateur requise.'
        : 'Session expirée ou invalide. Reconnecte-toi.'
    });
    return null;
  };

  app.post('/api/events', async (req, res, next) => {
    const user = admin(req, res);
    if (!user) return undefined;
    const body = req.body || {};
    const slug = String(body.slug || '').trim().toLowerCase();
    const name = String(body.name || '').trim();
    const kind = String(body.kind || 'championship');
    if (!validSlug(slug)) return res.status(400).json({ error: 'Identifiant (slug) invalide. Utilisez lettres, chiffres et tirets.' });
    if (!name || name.length > 120) return res.status(400).json({ error: 'Nom manquant ou trop long.' });
    if (!VALID_KINDS.includes(kind)) return res.status(400).json({ error: 'Type invalide.' });
    const pointsConfig = withKindCoef(kind, Object.assign({}, DEFAULT_POINTS, body.pointsConfig || {}));
    const data = isNonEmptyObject(body.data) ? body.data : {};
    try {
      const store = await storeOrDelegate(next,res);
      if (!store) return undefined;
      const created = await store.create({ slug, name, kind, pointsConfig, data, user });
      if (!created) return res.status(409).json({ error: 'Un événement avec cet identifiant existe déjà.' });
      return res.json({ status: 'ok', event: created });
    } catch (e) {
      console.error('POST event:', e.message);
      return res.status(500).json({ error: "Impossible de créer l'événement." });
    }
  });

  app.put('/api/events/:slug', async (req, res, next) => {
    const user = admin(req, res);
    if (!user) return undefined;
    if (!validSlug(req.params.slug)) return res.status(400).json({ error: 'Slug invalide.' });
    const body = Object.assign({}, req.body || {});
    if (typeof body.name === 'string') {
      body.name = body.name.trim();
      if (!body.name || body.name.length > 120) return res.status(400).json({ error: 'Nom invalide.' });
    }
    if (typeof body.kind === 'string' && !VALID_KINDS.includes(body.kind)) {
      return res.status(400).json({ error: 'Type invalide.' });
    }
    try {
      const store = await storeOrDelegate(next,res);
      if (!store) return undefined;
      if (body.originalKind !== undefined && !VALID_KINDS.filter(k => k !== 'archive').includes(body.originalKind)) {
        return res.status(400).json({ error: 'Catégorie d’origine invalide.' });
      }
      if (typeof body.kind === 'string' || body.originalKind !== undefined) {
        const existing = await store.get(req.params.slug);
        if (!existing) return res.status(404).json({ error: 'Événement introuvable.' });
        if (body.originalKind !== undefined && (body.kind || existing.kind) !== 'archive') {
          return res.status(400).json({ error: 'La catégorie d’origine concerne les archives uniquement.' });
        }
        if (body.kind === 'archive' && existing.kind !== 'archive') {
          body.pointsConfig = Object.assign({}, existing.points_config || DEFAULT_POINTS, body.pointsConfig || {}, { originalKind: existing.kind });
        } else if (body.originalKind !== undefined) {
          body.pointsConfig = Object.assign({}, existing.points_config || DEFAULT_POINTS, body.pointsConfig || {}, { originalKind: body.originalKind });
        } else if (body.kind && body.kind !== 'archive' && !body.pointsConfig) {
          body.pointsConfig = Object.assign({}, existing.points_config || DEFAULT_POINTS, { globalCoef: defaultGlobalCoefForKind(body.kind) });
        }
      }
      const result = await store.update(req.params.slug, body, user);
      if (result.error) return res.status(400).json({ error: result.error });
      if (!result.event) return res.status(404).json({ error: 'Événement introuvable.' });
      return res.json({ status: 'ok', event: result.event });
    } catch (e) {
      console.error('PUT event:', e.message);
      return res.status(500).json({ error: "Impossible de mettre à jour l'événement." });
    }
  });

  app.delete('/api/events/:slug', async (req, res, next) => {
    const user = admin(req, res);
    if (!user) return undefined;
    if (!validSlug(req.params.slug)) return res.status(400).json({ error: 'Slug invalide.' });
    try {
      const store = await storeOrDelegate(next,res);
      if (!store) return undefined;
      const removed = await store.remove(req.params.slug);
      if (!removed) return res.status(404).json({ error: 'Événement introuvable.' });
      return res.json({ status: 'ok' });
    } catch (e) {
      console.error('DELETE event:', e.message);
      return res.status(500).json({ error: "Impossible de supprimer l'événement." });
    }
  });

  // Mise à jour atomique des seuls champs de liaison : ne remplace jamais les
  // sessions, les décisions de commission, ni les autres données de l'événement.
  app.post('/api/events/:slug/ah-link', async (req, res, next) => {
    const user = admin(req, res);
    if (!user) return undefined;
    if (!validSlug(req.params.slug)) return res.status(400).json({error:'Slug invalide.'});
    const {server, uuid} = req.body || {};
    if (typeof server !== 'string' || typeof uuid !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid))
      return res.status(400).json({error:'Liaison AssettoHosting invalide.'});
    try { if (!deps.authorizeAhServer) throw new Error(); deps.authorizeAhServer(server); }
    catch (_) { return res.status(400).json({error:'Serveur AssettoHosting non autorisé.'}); }
    try {
      const store = await storeOrDelegate(next,res);
      if (!store) return undefined;
      const saved = await store.linkAssettoHosting(req.params.slug, server, uuid, user);
      if (!saved) return res.status(404).json({error:'Événement introuvable.'});
      return res.json({status:'ok',updatedAt:saved.updated_at});
    } catch (e) {
      console.error('AH link:', e.message);
      return res.status(500).json({error:'Impossible de sauvegarder la liaison.'});
    }
  });

  app.post('/api/events/:slug/data', async (req, res, next) => {
    const user = admin(req, res);
    if (!user) return undefined;
    if (!validSlug(req.params.slug)) return res.status(400).json({ error: 'Slug invalide.' });
    if (!isNonEmptyObject(req.body)) return res.status(400).json({ error: 'Données invalides.' });
    try {
      const store = await storeOrDelegate(next,res);
      if (!store) return undefined;
      const saved = await store.saveData(req.params.slug, req.body, user);
      if (!saved) return res.status(404).json({ error: 'Événement introuvable.' });
      return res.json({ status: 'ok', updatedAt: saved.updated_at });
    } catch (e) {
      console.error('POST event data:', e.message);
      return res.status(500).json({ error: "Impossible d'enregistrer les données." });
    }
  });

  app.post('/api/save-championship', async (req, res, next) => {
    const user = admin(req, res);
    if (!user) return undefined;
    if (!isNonEmptyObject(req.body)) return res.status(400).json({ error: 'Championnat JSON invalide.' });
    try {
      const store = await storeOrDelegate(next,res);
      if (!store) return undefined;
      const saved = await store.saveLegacy(req.body, user);
      return res.json({ status: 'ok', message: 'Championnat enregistré.', updatedAt: saved && saved.updated_at });
    } catch (e) {
      console.error('legacy save:', e.message);
      return res.status(500).json({ error: "Impossible d'enregistrer." });
    }
  });
}

module.exports = {
  EVENT_KIND_META,
  VALID_KINDS,
  defaultGlobalCoefForKind,
  DEFAULT_POINTS,
  LEGACY_SLUG,
  TOKEN_TTL_SECONDS,
  isNonEmptyObject,
  validSlug,
  adminUsers,
  checkCredentials,
  signAdminToken,
  verifyAdminToken,
  jwtSecret,
  EventStore,
  openEventStore,
  mountEventRoutes
};
