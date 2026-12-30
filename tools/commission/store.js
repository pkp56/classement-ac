'use strict';

// Commission de course GDSP — stockage isolé (PostgreSQL ou fichier JSON atomique)
// + agrégation inter-événements des avertissements (Championnat & Global) avec
// seuils configurables en mode alerte visuelle uniquement (`alert_only`).

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEMA = 'commission';
const DEFAULT_SETTINGS = Object.freeze({
  championshipWarningThreshold: 3,
  globalWarningThreshold: 5,
  // Délais en heures ; 0 = pas de délai. Le dépôt se compte à partir du départ
  // de la dernière session de la manche, la réponse à partir du dépôt du dossier.
  protestDeadlineHours: 48,
  responseDeadlineHours: 48
});
const MAX_DEADLINE_HOURS = 720;

function clampInt(value, min, max, fallback) {
  if (value === '' || value === null || value === undefined) return fallback;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/** Réglages complets et bornés ; `patch` l'emporte sur `current`, champ par champ. */
function normalizeSettings(patch = {}, current = DEFAULT_SETTINGS) {
  const base = { ...DEFAULT_SETTINGS, ...(current || {}) };
  const p = patch || {};
  return {
    championshipWarningThreshold: clampInt(p.championshipWarningThreshold, 1, 50, clampInt(base.championshipWarningThreshold, 1, 50, DEFAULT_SETTINGS.championshipWarningThreshold)),
    globalWarningThreshold: clampInt(p.globalWarningThreshold, 1, 100, clampInt(base.globalWarningThreshold, 1, 100, DEFAULT_SETTINGS.globalWarningThreshold)),
    protestDeadlineHours: clampInt(p.protestDeadlineHours, 0, MAX_DEADLINE_HOURS, clampInt(base.protestDeadlineHours, 0, MAX_DEADLINE_HOURS, DEFAULT_SETTINGS.protestDeadlineHours)),
    responseDeadlineHours: clampInt(p.responseDeadlineHours, 0, MAX_DEADLINE_HOURS, clampInt(base.responseDeadlineHours, 0, MAX_DEADLINE_HOURS, DEFAULT_SETTINGS.responseDeadlineHours))
  };
}

/**
 * Fin du délai de réclamation d'une manche (ISO) : départ de sa dernière
 * session + `hours`. Chaîne vide si aucun délai ou aucune heure connue.
 */
function roundProtestDeadline(round, hours) {
  const h = Number(hours);
  if (!round || !Number.isFinite(h) || h <= 0) return '';
  const times = (Array.isArray(round.sessions) ? round.sessions : [])
    .map(sess => Date.parse(String(sess?.date || '')))
    .filter(Number.isFinite);
  if (!times.length) return '';
  return new Date(Math.max(...times) + h * 3600 * 1000).toISOString();
}

/** Fin du délai de réponse du pilote mis en cause (ISO), à partir du dépôt. */
function caseResponseDeadline(caseObj, hours) {
  const h = Number(hours);
  const created = Date.parse(String(caseObj?.createdAt || ''));
  if (!Number.isFinite(h) || h <= 0 || !Number.isFinite(created)) return '';
  return new Date(created + h * 3600 * 1000).toISOString();
}

const SCHEMA_SQL = `
CREATE SCHEMA IF NOT EXISTS ${SCHEMA};

CREATE TABLE IF NOT EXISTS ${SCHEMA}.settings (
  id                              INT PRIMARY KEY CHECK (id = 1),
  championship_warning_threshold  INT NOT NULL DEFAULT 3 CHECK (championship_warning_threshold >= 1 AND championship_warning_threshold <= 50),
  global_warning_threshold        INT NOT NULL DEFAULT 5 CHECK (global_warning_threshold >= 1 AND global_warning_threshold <= 100),
  updated_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by                      TEXT
);

INSERT INTO ${SCHEMA}.settings (id, championship_warning_threshold, global_warning_threshold)
VALUES (1, 3, 5)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE ${SCHEMA}.settings ADD COLUMN IF NOT EXISTS protest_deadline_hours INT NOT NULL DEFAULT 48 CHECK (protest_deadline_hours >= 0 AND protest_deadline_hours <= 720);
ALTER TABLE ${SCHEMA}.settings ADD COLUMN IF NOT EXISTS response_deadline_hours INT NOT NULL DEFAULT 48 CHECK (response_deadline_hours >= 0 AND response_deadline_hours <= 720);

CREATE TABLE IF NOT EXISTS ${SCHEMA}.cases (
  id              TEXT PRIMARY KEY,
  case_number     INT UNIQUE NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status          TEXT NOT NULL CHECK (status IN ('pending', 'in_review', 'decided', 'dismissed')),
  origin          TEXT NOT NULL CHECK (origin IN ('pilot_protest', 'steward_inquiry')),
  event_slug      TEXT NOT NULL,
  event_name      TEXT NOT NULL DEFAULT '',
  round_index     INT,
  session_index   INT,
  session_label   TEXT NOT NULL DEFAULT '',
  lap_or_time     TEXT NOT NULL DEFAULT '',
  complainant_id  TEXT NOT NULL DEFAULT '',
  complainant_name TEXT NOT NULL DEFAULT '',
  respondent_id   TEXT NOT NULL DEFAULT '',
  respondent_name TEXT NOT NULL DEFAULT '',
  description     TEXT NOT NULL DEFAULT '',
  evidence_url    TEXT NOT NULL DEFAULT '',
  respondent_note TEXT NOT NULL DEFAULT '',
  decision        JSONB
);

CREATE INDEX IF NOT EXISTS idx_commission_cases_event ON ${SCHEMA}.cases(event_slug);
CREATE INDEX IF NOT EXISTS idx_commission_cases_status ON ${SCHEMA}.cases(status);
`;

function cleanText(value, maxLen = 500) {
  if (value == null) return '';
  return String(value)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ')
    .replace(/\r\n?/g, '\n')
    .trim()
    .slice(0, maxLen);
}

function cleanSingleLine(value, maxLen = 160) {
  return cleanText(value, maxLen).replace(/\s+/g, ' ').trim();
}

function cleanSafeHttpUrl(value) {
  const s = cleanSingleLine(value, 500);
  if (!s) return '';
  try {
    const u = new URL(s);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return '';
    return u.toString().slice(0, 500);
  } catch (_) {
    return '';
  }
}

/**
 * Reproduction exacte de `pseudonymizeGuid` / `shaShort` de `site.js` :
 * FNV-1a 32-bit hex (8 car.) + 4 premiers caractères du GUID.
 */
function pseudonymizeGuid(guid) {
  const input = String(guid || '');
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ('00000000' + (h >>> 0).toString(16)).slice(-8) + input.slice(0, 4);
}

function normalizePilotName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const NO_COMMISSION_KINDS = new Set(['open', 'fiesta', 'trackday']);

/**
 * Indique si un événement dispose d'une Commission de course active :
 * - Opens, Fiestas et Trackdays n'ont pas de Commission.
 * - Un événement peut explicitement désactiver la Commission via `eventInfo.noCommission === true`.
 * - Une archive (`kind === 'archive'`) n'a plus de Commission active (réclamations closes),
 *   mais conserve ses décisions passées s'il y en a eu.
 */
function eventCommissionMode(ev) {
  if (!ev || typeof ev !== 'object') return 'none';
  const kind = String(ev.kind || 'championship').toLowerCase();
  if (NO_COMMISSION_KINDS.has(kind)) return 'none';
  if (ev.data && ev.data.eventInfo && ev.data.eventInfo.noCommission === true) return 'none';
  if (kind === 'archive') return 'archive';
  return 'active';
}

/**
 * Regroupe les sessions d'un événement par date exactement comme `rounds()` /
 * `groupSessionsByDate()` de `site.js`.
 */
function groupEventRounds(sessions) {
  const list = Array.isArray(sessions) ? sessions.filter(s => s && s.date) : [];
  const sortedSessions = list.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const map = new Map();
  for (const s of sortedSessions) {
    const day = String(s.date).slice(0, 10);
    if (!day) continue;
    if (!map.has(day)) map.set(day, []);
    map.get(day).push(s);
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, sessList], idx) => ({
      roundIndex: idx,
      number: idx + 1,
      date,
      track: sessList[0]?.track || '',
      sessions: sessList
    }));
}

function sessionDisplayLabel(rounds, roundIndex, sessionIndex) {
  if (!Number.isInteger(roundIndex) || !Number.isInteger(sessionIndex)) return 'Hors session / Championnat';
  const r = rounds[roundIndex];
  const s = r && r.sessions[sessionIndex];
  if (!r || !s) return `M${roundIndex + 1} · S${sessionIndex + 1}`;
  if (s.type === 'QUALIFY') return `Manche ${r.number} · Qualification (${r.track || s.track || r.date})`;
  const raceNum = r.sessions.slice(0, sessionIndex + 1).filter(x => x && x.type === 'RACE').length;
  return `Manche ${r.number} · Course ${raceNum || 1} (${s.track || r.track || r.date})`;
}

/**
 * Construit le répertoire de tous les pilotes connus à travers les événements
 * chargés (résultats de sessions + manualDrivers).
 */
function buildDriverDirectory(fullEvents = []) {
  const byId = new Map();
  for (const ev of fullEvents) {
    if (!ev || !ev.slug || ev._deleted || ev.name === '[DELETED]' || ev.points_config?._deleted || ev.data?._deleted) continue;
    const data = ev.data || {};
    const manual = (data.manualDrivers && typeof data.manualDrivers === 'object') ? data.manualDrivers : {};
    const sessions = Array.isArray(data.sessions) ? data.sessions : [];
    for (const s of sessions) {
      for (const r of (s.results || [])) {
        if (!r || !r.id) continue;
        const m = manual[r.id];
        const name = cleanSingleLine((m && m.name) || r.name, 100);
        const team = cleanSingleLine((m && m.team) || r.team, 100);
        if (!name) continue;
        let entry = byId.get(r.id);
        if (!entry) {
          entry = { id: String(r.id), name, names: new Set([name]), normalizedNames: new Set([normalizePilotName(name)]), team, events: new Set() };
          byId.set(r.id, entry);
        } else {
          entry.names.add(name);
          entry.normalizedNames.add(normalizePilotName(name));
          if (name) entry.name = name;
          if (team) entry.team = team;
        }
        entry.events.add(ev.slug);
      }
    }
  }
  return byId;
}

/**
 * Pilote correspondant à un SteamID64 déjà prouvé (connexion Steam OpenID) :
 * pas de nom à saisir, l'identité vient de Steam.
 */
function findPilotBySteamId(steamId, fullEvents = []) {
  const rawSteam = String(steamId || '').trim();
  if (!/^7656119\d{10}$/.test(rawSteam)) return { ok: false, error: 'Identifiant Steam invalide.' };
  const directory = buildDriverDirectory(fullEvents);
  const candidate = directory.get(pseudonymizeGuid(rawSteam)) || directory.get(rawSteam);
  if (!candidate) return { ok: false, error: 'Aucun pilote correspondant à ce compte Steam n’a encore pris le départ d’une session importée sur le portail.' };
  return { ok: true, pilot: { driverId: candidate.id, name: candidate.name, team: candidate.team || '', events: [...candidate.events] } };
}

/**
 * Connexion pilote par Nom + SteamID64 (17 chiffres). Choix de l'organisation :
 * ni le nom ni le SteamID64 ne sont secrets, un tiers peut donc se faire passer
 * pour un pilote (l'accès admin, lui, demande en plus le mot de passe).
 */
function verifyPilotIdentity({ name, steamId }, fullEvents = []) {
  const cleanName = cleanSingleLine(name, 100);
  const rawSteam = String(steamId || '').trim();
  if (!cleanName) return { ok: false, error: 'Saisis ton nom de pilote tel qu’il apparaît dans les classements.' };
  if (!/^7656119\d{10}$/.test(rawSteam)) {
    return { ok: false, error: 'SteamID64 invalide : attends un identifiant Steam à 17 chiffres commençant par 7656119…' };
  }
  const expectedId = pseudonymizeGuid(rawSteam);
  const directory = buildDriverDirectory(fullEvents);
  const candidate = directory.get(expectedId) || directory.get(rawSteam);
  if (!candidate) {
    return { ok: false, error: 'Aucun pilote correspondant à ce SteamID64 n’a encore pris le départ d’une session importée sur le portail.' };
  }
  const givenNorm = normalizePilotName(cleanName);
  const matched = [...candidate.normalizedNames].some(n => n === givenNorm);
  if (!matched) {
    return { ok: false, error: 'Le nom saisi ne correspond pas au pilote associé à ce SteamID64 dans les résultats officiels.' };
  }
  return {
    ok: true,
    pilot: {
      driverId: candidate.id,
      name: candidate.name,
      team: candidate.team || '',
      events: [...candidate.events]
    }
  };
}

/**
 * Calcule le suivi des avertissements par championnat ET au niveau Global
 * directement depuis les `penMap` officiels des événements (source unique de vérité),
 * en signalant visuellement les pilotes atteignant les seuils configurés.
 */
function computeWarningSummary(fullEvents = [], settings = DEFAULT_SETTINGS, cases = []) {
  const champThreshold = Math.max(1, Number(settings?.championshipWarningThreshold) || DEFAULT_SETTINGS.championshipWarningThreshold);
  const globalThreshold = Math.max(1, Number(settings?.globalWarningThreshold) || DEFAULT_SETTINGS.globalWarningThreshold);

  const directory = buildDriverDirectory(fullEvents);
  const globalByDriver = new Map();
  const byEvent = {};
  const legacyDecisionsByEvent = {};

  // Index des dossiers décidés pour relier chaque entrée penMap à sa décision motivée si disponible
  const decidedByPenKey = new Map();
  for (const c of (cases || [])) {
    if (!c || c.status !== 'decided' || !c.decision) continue;
    if (c.decision.sessionPenKey) decidedByPenKey.set(`${c.eventSlug}|${c.decision.sessionPenKey}`, c);
    if (c.decision.champPenKey) decidedByPenKey.set(`${c.eventSlug}|${c.decision.champPenKey}`, c);
  }

  for (const ev of fullEvents) {
    if (!ev || !ev.slug || ev._deleted || ev.name === '[DELETED]' || ev.points_config?._deleted || ev.data?._deleted) continue;
    const mode = eventCommissionMode(ev);
    if (mode === 'none') continue;
    const data = ev.data || {};
    const pm = (data.penMap && typeof data.penMap === 'object') ? data.penMap : {};
    const rounds = groupEventRounds(data.sessions);
    const evDrivers = new Map();
    const evLegacyDecisions = [];

    const touchEventDriver = (driverId, fallbackName = '') => {
      let row = evDrivers.get(driverId);
      if (!row) {
        const known = directory.get(driverId);
        row = {
          driverId,
          name: (known && known.name) || fallbackName || driverId,
          team: (known && known.team) || '',
          warnings: 0,
          timePenaltiesSec: 0,
          pointsDelta: 0,
          dqCount: 0,
          decisionsCount: 0,
          threshold: champThreshold,
          alertReached: false,
          warningDetails: []
        };
        evDrivers.set(driverId, row);
      }
      return row;
    };

    const touchGlobalDriver = (driverId, fallbackName = '') => {
      let row = globalByDriver.get(driverId);
      if (!row) {
        const known = directory.get(driverId);
        row = {
          driverId,
          name: (known && known.name) || fallbackName || driverId,
          team: (known && known.team) || '',
          warnings: 0,
          timePenaltiesSec: 0,
          pointsDelta: 0,
          dqCount: 0,
          decisionsCount: 0,
          eventsWithWarnings: new Set(),
          threshold: globalThreshold,
          alertReached: false,
          warningDetails: []
        };
        globalByDriver.set(driverId, row);
      }
      return row;
    };

    for (const [key, adj] of Object.entries(pm)) {
      if (!adj || typeof adj !== 'object') continue;
      if (key.startsWith('champ:')) {
        const parts = key.split(':');
        const did = adj.driverId || parts[1];
        const delta = Number(adj.pointsDelta);
        if (!did || !Number.isFinite(delta) || delta === 0) continue;
        const eRow = touchEventDriver(did, adj.driverName);
        const gRow = touchGlobalDriver(did, adj.driverName);
        eRow.pointsDelta += delta;
        eRow.decisionsCount += 1;
        gRow.pointsDelta += delta;
        gRow.decisionsCount += 1;
        if (!decidedByPenKey.has(`${ev.slug}|${key}`)) {
          evLegacyDecisions.push({
            penKey: key,
            eventSlug: ev.slug,
            eventName: ev.name || ev.slug,
            sessionLabel: 'Classement championnat',
            date: '',
            driverId: did,
            driverName: eRow.name,
            pointsDelta: delta,
            timeAdd: 0,
            warning: false,
            dq: false,
            dnf: false,
            dns: false,
            note: String(adj.note || '').trim()
          });
        }
        continue;
      }

      const parts = key.split(':');
      if (parts.length < 3) continue;
      const rIdx = Number(parts[0]);
      const sIdx = Number(parts[1]);
      const did = parts.slice(2).join(':');
      if (!did) continue;

      const rObj = rounds[rIdx];
      const sObj = rObj && rObj.sessions[sIdx];
      const resDriver = sObj && Array.isArray(sObj.results) ? sObj.results.find(x => x && x.id === did) : null;
      const drvName = (resDriver && resDriver.name) || adj.driverName || '';

      const hasSporting = Boolean(adj.warning || adj.dq || adj.dnf || adj.dns || (typeof adj.timeAdd === 'number' && adj.timeAdd !== 0));
      if (!hasSporting && !adj.conduct) continue;

      const eRow = touchEventDriver(did, drvName);
      const gRow = touchGlobalDriver(did, drvName);
      eRow.decisionsCount += 1;
      gRow.decisionsCount += 1;

      const linkedCase = decidedByPenKey.get(`${ev.slug}|${key}`);
      if (!linkedCase) {
        evLegacyDecisions.push({
          penKey: key,
          eventSlug: ev.slug,
          eventName: ev.name || ev.slug,
          sessionLabel: sessionDisplayLabel(rounds, rIdx, sIdx),
          date: (sObj && sObj.date) || (rObj && rObj.date) || '',
          driverId: did,
          driverName: eRow.name,
          pointsDelta: 0,
          timeAdd: typeof adj.timeAdd === 'number' && Number.isFinite(adj.timeAdd) ? adj.timeAdd : 0,
          warning: Boolean(adj.warning),
          dq: Boolean(adj.dq),
          dnf: Boolean(adj.dnf),
          dns: Boolean(adj.dns),
          conduct: adj.conduct && adj.conduct.reviewed ? adj.conduct : null,
          note: String(adj.note || (adj.conduct && adj.conduct.reason) || '').trim()
        });
      }

      if (typeof adj.timeAdd === 'number' && Number.isFinite(adj.timeAdd) && adj.timeAdd > 0) {
        eRow.timePenaltiesSec += adj.timeAdd;
        gRow.timePenaltiesSec += adj.timeAdd;
      }
      if (adj.dq) {
        eRow.dqCount += 1;
        gRow.dqCount += 1;
      }
      if (adj.warning) {
        const detail = {
          eventSlug: ev.slug,
          eventName: ev.name || ev.slug,
          penKey: key,
          sessionLabel: sessionDisplayLabel(rounds, rIdx, sIdx),
          date: (sObj && sObj.date) || (rObj && rObj.date) || '',
          note: String(adj.note || (linkedCase && linkedCase.decision && linkedCase.decision.reason) || '').trim(),
          caseNumber: linkedCase ? linkedCase.caseNumber : null
        };
        eRow.warnings += 1;
        eRow.warningDetails.push(detail);
        gRow.warnings += 1;
        gRow.eventsWithWarnings.add(ev.slug);
        gRow.warningDetails.push(detail);
      }
    }

    legacyDecisionsByEvent[ev.slug] = evLegacyDecisions;

    const driversArr = [...evDrivers.values()]
      .map(d => ({
        ...d,
        alertReached: d.warnings >= champThreshold
      }))
      .sort((a, b) => b.warnings - a.warnings || b.decisionsCount - a.decisionsCount || a.name.localeCompare(b.name, 'fr'));

    byEvent[ev.slug] = {
      slug: ev.slug,
      name: ev.name || ev.slug,
      kind: ev.kind || 'championship',
      threshold: champThreshold,
      alertsCount: driversArr.filter(d => d.alertReached).length,
      totalWarnings: driversArr.reduce((sum, d) => sum + d.warnings, 0),
      drivers: driversArr
    };
  }

  const globalDrivers = [...globalByDriver.values()]
    .map(d => ({
      driverId: d.driverId,
      name: d.name,
      team: d.team,
      warnings: d.warnings,
      timePenaltiesSec: d.timePenaltiesSec,
      pointsDelta: d.pointsDelta,
      dqCount: d.dqCount,
      decisionsCount: d.decisionsCount,
      eventsCount: d.eventsWithWarnings.size,
      threshold: globalThreshold,
      alertReached: d.warnings >= globalThreshold,
      warningDetails: d.warningDetails
    }))
    .sort((a, b) => b.warnings - a.warnings || b.decisionsCount - a.decisionsCount || a.name.localeCompare(b.name, 'fr'));

  const deadlines = normalizeSettings({}, settings);
  return {
    settings: {
      championshipWarningThreshold: champThreshold,
      globalWarningThreshold: globalThreshold,
      protestDeadlineHours: deadlines.protestDeadlineHours,
      responseDeadlineHours: deadlines.responseDeadlineHours
    },
    global: {
      threshold: globalThreshold,
      alertsCount: globalDrivers.filter(d => d.alertReached).length,
      totalWarnings: globalDrivers.reduce((sum, d) => sum + d.warnings, 0),
      drivers: globalDrivers
    },
    byEvent,
    legacyDecisionsByEvent
  };
}

/**
 * Filtre les dossiers selon le niveau d'accès (`public_decisions_private_pending`) :
 * - Commissaire (`role === 'steward'`) : voit tous les dossiers (en attente + jugés).
 * - Pilote connecté (`role === 'pilot'`) : voit tous les dossiers jugés/classés sans suite
 *   + les dossiers en attente/en instruction où il est plaignant ou mis en cause.
 * - Visiteur public : voit uniquement les dossiers jugés (`decided`) ou classés sans suite (`dismissed`).
 */
function filterCasesForViewer(cases = [], viewer = { role: 'public' }) {
  const list = Array.isArray(cases) ? cases : [];
  if (viewer && viewer.role === 'steward') {
    return list.map(c => ({ ...c }));
  }
  const pilotId = viewer && viewer.role === 'pilot' ? String(viewer.driverId || '') : '';
  return list
    .filter(c => {
      if (!c) return false;
      if (c.status === 'decided' || c.status === 'dismissed') return true;
      if (pilotId && (c.complainantId === pilotId || c.respondentId === pilotId)) return true;
      return false;
    })
    .map(c => ({ ...c }));
}

function rowToCase(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    caseNumber: Number(row.case_number ?? row.caseNumber),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at || row.createdAt || ''),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at || row.updatedAt || ''),
    status: String(row.status || 'pending'),
    origin: String(row.origin || 'pilot_protest'),
    eventSlug: String(row.event_slug ?? row.eventSlug ?? ''),
    eventName: String(row.event_name ?? row.eventName ?? ''),
    roundIndex: row.round_index == null && row.roundIndex == null ? null : Number(row.round_index ?? row.roundIndex),
    sessionIndex: row.session_index == null && row.sessionIndex == null ? null : Number(row.session_index ?? row.sessionIndex),
    sessionLabel: String(row.session_label ?? row.sessionLabel ?? ''),
    lapOrTime: String(row.lap_or_time ?? row.lapOrTime ?? ''),
    complainantId: String(row.complainant_id ?? row.complainantId ?? ''),
    complainantName: String(row.complainant_name ?? row.complainantName ?? ''),
    respondentId: String(row.respondent_id ?? row.respondentId ?? ''),
    respondentName: String(row.respondent_name ?? row.respondentName ?? ''),
    description: String(row.description || ''),
    evidenceUrl: String(row.evidence_url ?? row.evidenceUrl ?? ''),
    respondentNote: String(row.respondent_note ?? row.respondentNote ?? ''),
    decision: row.decision && typeof row.decision === 'object' ? row.decision : null
  };
}

class FileCommissionStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.state = {
      settings: { ...DEFAULT_SETTINGS, updatedAt: new Date().toISOString(), updatedBy: 'system' },
      nextCaseNumber: 1,
      cases: []
    };
  }

  async init() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          const s = parsed.settings || {};
          this.state.settings = {
            ...normalizeSettings(s),
            updatedAt: String(s.updatedAt || new Date().toISOString()),
            updatedBy: String(s.updatedBy || 'system')
          };
          this.state.cases = Array.isArray(parsed.cases) ? parsed.cases.map(rowToCase).filter(Boolean) : [];
          const maxNum = this.state.cases.reduce((m, c) => Math.max(m, Number(c.caseNumber) || 0), 0);
          this.state.nextCaseNumber = Math.max(maxNum + 1, Number(parsed.nextCaseNumber) || 1);
        }
      }
    } catch (e) {
      console.error('commission store: lecture impossible —', e.message);
    }
    return this;
  }

  _persist() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } finally {
      try { fs.unlinkSync(tmp); } catch (_) {}
    }
  }

  async getSettings() {
    return { ...this.state.settings };
  }

  async updateSettings(patch, user = 'steward') {
    this.state.settings = {
      ...normalizeSettings(patch, this.state.settings),
      updatedAt: new Date().toISOString(),
      updatedBy: String(user || 'steward')
    };
    this._persist();
    return { ...this.state.settings };
  }

  async listCases() {
    return this.state.cases
      .slice()
      .sort((a, b) => (b.caseNumber || 0) - (a.caseNumber || 0));
  }

  async getCase(id) {
    const found = this.state.cases.find(c => c.id === id);
    return found ? { ...found } : null;
  }

  async createCase(input) {
    const nowIso = new Date().toISOString();
    const item = rowToCase({
      id: crypto.randomUUID(),
      caseNumber: this.state.nextCaseNumber++,
      createdAt: nowIso,
      updatedAt: nowIso,
      status: input.status || 'pending',
      origin: input.origin || 'pilot_protest',
      eventSlug: input.eventSlug,
      eventName: input.eventName || '',
      roundIndex: input.roundIndex ?? null,
      sessionIndex: input.sessionIndex ?? null,
      sessionLabel: input.sessionLabel || '',
      lapOrTime: input.lapOrTime || '',
      complainantId: input.complainantId || '',
      complainantName: input.complainantName || '',
      respondentId: input.respondentId || '',
      respondentName: input.respondentName || '',
      description: input.description || '',
      evidenceUrl: input.evidenceUrl || '',
      respondentNote: input.respondentNote || '',
      decision: input.decision || null
    });
    this.state.cases.push(item);
    this._persist();
    return { ...item };
  }

  async updateCase(id, patch) {
    const idx = this.state.cases.findIndex(c => c.id === id);
    if (idx < 0) return null;
    const prev = this.state.cases[idx];
    const next = rowToCase({
      ...prev,
      ...patch,
      id: prev.id,
      caseNumber: prev.caseNumber,
      createdAt: prev.createdAt,
      updatedAt: new Date().toISOString()
    });
    this.state.cases[idx] = next;
    this._persist();
    return { ...next };
  }

  async deleteCase(id) {
    const idx = this.state.cases.findIndex(c => c.id === id);
    if (idx < 0) return false;
    this.state.cases.splice(idx, 1);
    this._persist();
    return true;
  }

  async exportBackup() {
    return {
      settings: await this.getSettings(),
      cases: await this.listCases()
    };
  }
}

class PgCommissionStore {
  constructor(pool) {
    this.pool = pool;
  }

  async init() {
    await this.pool.query(SCHEMA_SQL);
    return this;
  }

  async getSettings() {
    const { rows } = await this.pool.query(
      `SELECT championship_warning_threshold, global_warning_threshold,
              protest_deadline_hours, response_deadline_hours, updated_at, updated_by
         FROM ${SCHEMA}.settings WHERE id = 1`
    );
    const r = rows[0] || {};
    return {
      ...normalizeSettings({
        championshipWarningThreshold: r.championship_warning_threshold,
        globalWarningThreshold: r.global_warning_threshold,
        protestDeadlineHours: r.protest_deadline_hours,
        responseDeadlineHours: r.response_deadline_hours
      }),
      updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at || ''),
      updatedBy: String(r.updated_by || 'system')
    };
  }

  async updateSettings(patch, user = 'steward') {
    const current = await this.getSettings();
    const next = normalizeSettings(patch, current);
    const { rows } = await this.pool.query(
      `INSERT INTO ${SCHEMA}.settings (id, championship_warning_threshold, global_warning_threshold,
              protest_deadline_hours, response_deadline_hours, updated_at, updated_by)
       VALUES (1, $1, $2, $4, $5, NOW(), $3)
       ON CONFLICT (id) DO UPDATE SET
         championship_warning_threshold = EXCLUDED.championship_warning_threshold,
         global_warning_threshold = EXCLUDED.global_warning_threshold,
         protest_deadline_hours = EXCLUDED.protest_deadline_hours,
         response_deadline_hours = EXCLUDED.response_deadline_hours,
         updated_at = NOW(),
         updated_by = EXCLUDED.updated_by
       RETURNING championship_warning_threshold, global_warning_threshold,
                 protest_deadline_hours, response_deadline_hours, updated_at, updated_by`,
      [next.championshipWarningThreshold, next.globalWarningThreshold, String(user || 'steward'),
        next.protestDeadlineHours, next.responseDeadlineHours]
    );
    const r = rows[0];
    return {
      ...normalizeSettings({
        championshipWarningThreshold: r.championship_warning_threshold,
        globalWarningThreshold: r.global_warning_threshold,
        protestDeadlineHours: r.protest_deadline_hours,
        responseDeadlineHours: r.response_deadline_hours
      }),
      updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at || ''),
      updatedBy: String(r.updated_by || 'steward')
    };
  }

  async listCases() {
    const { rows } = await this.pool.query(
      `SELECT * FROM ${SCHEMA}.cases ORDER BY case_number DESC`
    );
    return rows.map(rowToCase).filter(Boolean);
  }

  async getCase(id) {
    const { rows } = await this.pool.query(
      `SELECT * FROM ${SCHEMA}.cases WHERE id = $1`,
      [id]
    );
    return rows[0] ? rowToCase(rows[0]) : null;
  }

  async createCase(input) {
    const id = crypto.randomUUID();
    const { rows } = await this.pool.query(
      `INSERT INTO ${SCHEMA}.cases (
         id, case_number, status, origin, event_slug, event_name,
         round_index, session_index, session_label, lap_or_time,
         complainant_id, complainant_name, respondent_id, respondent_name,
         description, evidence_url, respondent_note, decision
       )
       VALUES (
         $1,
         COALESCE((SELECT MAX(case_number) FROM ${SCHEMA}.cases), 0) + 1,
         $2, $3, $4, $5,
         $6, $7, $8, $9,
         $10, $11, $12, $13,
         $14, $15, $16, $17::jsonb
       )
       RETURNING *`,
      [
        id,
        input.status || 'pending',
        input.origin || 'pilot_protest',
        input.eventSlug,
        input.eventName || '',
        input.roundIndex ?? null,
        input.sessionIndex ?? null,
        input.sessionLabel || '',
        input.lapOrTime || '',
        input.complainantId || '',
        input.complainantName || '',
        input.respondentId || '',
        input.respondentName || '',
        input.description || '',
        input.evidenceUrl || '',
        input.respondentNote || '',
        input.decision ? JSON.stringify(input.decision) : null
      ]
    );
    return rowToCase(rows[0]);
  }

  async updateCase(id, patch) {
    const existing = await this.getCase(id);
    if (!existing) return null;
    const merged = { ...existing, ...patch };
    const { rows } = await this.pool.query(
      `UPDATE ${SCHEMA}.cases SET
         updated_at = NOW(),
         status = $2,
         respondent_id = $3,
         respondent_name = $4,
         respondent_note = $5,
         description = $6,
         evidence_url = $7,
         decision = $8::jsonb
       WHERE id = $1
       RETURNING *`,
      [
        id,
        merged.status,
        merged.respondentId || '',
        merged.respondentName || '',
        merged.respondentNote || '',
        merged.description || '',
        merged.evidenceUrl || '',
        merged.decision ? JSON.stringify(merged.decision) : null
      ]
    );
    return rows[0] ? rowToCase(rows[0]) : null;
  }

  async deleteCase(id) {
    const { rowCount } = await this.pool.query(`DELETE FROM ${SCHEMA}.cases WHERE id = $1`, [id]);
    return (rowCount || 0) > 0;
  }

  async exportBackup() {
    return {
      settings: await this.getSettings(),
      cases: await this.listCases()
    };
  }
}

async function openCommissionStore(options = {}) {
  if (options.pool) {
    return new PgCommissionStore(options.pool).init();
  }
  const url = options.databaseUrl || process.env.COMMISSION_DATABASE_URL || process.env.EVENTS_DATABASE_URL || process.env.DATABASE_URL || '';
  if (url) {
    let pg;
    try { pg = require('pg'); } catch (e) { throw new Error("Le module 'pg' est requis."); }
    const pool = new pg.Pool({
      connectionString: url,
      connectionTimeoutMillis: 5000,
      query_timeout: 10000,
      ssl: /neon\.tech|render\.com/i.test(url) ? { rejectUnauthorized: false } : undefined
    });
    const store = new PgCommissionStore(pool);
    try {
      await store.init();
      return store;
    } catch (e) {
      await pool.end().catch(() => {});
      throw e;
    }
  }
  const filePath = options.filePath || process.env.COMMISSION_STORE_FILE || path.join(process.cwd(), 'data', 'commission-store.json');
  return new FileCommissionStore(filePath).init();
}

module.exports = {
  SCHEMA,
  SCHEMA_SQL,
  DEFAULT_SETTINGS,
  MAX_DEADLINE_HOURS,
  normalizeSettings,
  roundProtestDeadline,
  caseResponseDeadline,
  cleanText,
  cleanSingleLine,
  cleanSafeHttpUrl,
  pseudonymizeGuid,
  normalizePilotName,
  NO_COMMISSION_KINDS,
  eventCommissionMode,
  groupEventRounds,
  sessionDisplayLabel,
  buildDriverDirectory,
  verifyPilotIdentity,
  findPilotBySteamId,
  computeWarningSummary,
  filterCasesForViewer,
  FileCommissionStore,
  PgCommissionStore,
  openCommissionStore
};
