'use strict';
/*
 * Journal des pénalités Race Control, pour la Commission.
 *
 * Chaque pilote envoie ses propres pénalités depuis le script rolling_start.lua
 * (donnée, purgée, temps ajouté, disqualification). Le jeu applique ce qu'il
 * peut ; le temps ajouté et les disqualifications n'existent que dans le script :
 * la Commission les reporte dans les résultats. Rien n'est modifié ici dans les
 * événements, les points ou les sanctions officielles.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_ITEMS = 1000;
const MAX_EVENTS_PER_POST = 10;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_PER_MIN = 30;

const ACTIONS = ['issued', 'served', 'time', 'dq', 'warning', 'slowdown'];
const PENALTIES = ['drive_through', 'stop_and_go', 'teleport_pits', 'black_flag', 'slow_cut', 'time_penalty', 'warn'];
const REASONS = ['', 'cut', 'jump', 'formation', 'escalated', 'admin'];

function text(value, max) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function num(value, min, max) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : 0;
}

/** Valide un envoi du script ; renvoie la liste des entrées à garder. */
function normalizeBatch(raw, nowIso = new Date().toISOString()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Envoi invalide.' };
  if (!/^GDSP-RS /.test(text(raw.v, 40))) return { error: 'Script inconnu.' };
  const driver = text(raw.driver, 80);
  if (!driver) return { error: 'Pilote absent.' };
  const events = Array.isArray(raw.events) ? raw.events.slice(0, MAX_EVENTS_PER_POST) : [];
  const common = {
    version: text(raw.v, 40),
    slot: Number.isInteger(raw.slot) && raw.slot >= 1 && raw.slot <= 4 ? raw.slot : null,
    server: text(raw.server, 120),
    track: text(raw.track, 80),
    session: num(raw.session, -1, 10),
    sessionIndex: num(raw.sessionIndex, -1, 100),
    driver,
    car: text(raw.car, 80)
  };
  const items = [];
  for (const e of events) {
    if (!e || typeof e !== 'object') continue;
    const action = text(e.action, 16);
    const penalty = text(e.penalty, 24);
    if (!ACTIONS.includes(action) || !PENALTIES.includes(penalty)) continue;
    const reason = REASONS.includes(text(e.reason, 16)) ? text(e.reason, 16) : '';
    items.push({
      ...common,
      id: crypto.randomUUID(),
      receivedAt: nowIso,
      seq: num(e.seq, 0, 1e6),
      action,
      penalty,
      reason,
      why: text(e.why, 160),
      value: num(e.value, 0, 3600),
      lap: num(e.lap, 0, 10000),
      sessionTimeMs: num(e.sessionTimeMs, -86400000, 86400000),
      cuts: num(e.cuts, 0, 10000),
      totalTimeSec: num(e.totalTimeSec, 0, 36000),
      native: e.native === 'ok' || e.native === 'absent' ? e.native : null,
      // Ce que la Commission doit reporter elle-même dans les résultats.
      needsCommission: action === 'time' || action === 'dq'
    });
  }
  if (!items.length) return { error: 'Aucune pénalité valide.' };
  return { items };
}

function createPenaltyJournal({ file } = {}) {
  let items = null;
  const rate = new Map();

  function load() {
    if (items) return items;
    items = [];
    if (file) {
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (Array.isArray(data.items)) items = data.items;
      } catch (_) { /* absent ou illisible : journal vide */ }
    }
    return items;
  }

  function persist() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, items }, null, 1));
      fs.renameSync(tmp, file);
    } catch (e) {
      console.error('race-control penalties: écriture impossible —', e.message);
    }
  }

  function allowRate(ip, now = Date.now()) {
    const key = String(ip || '');
    const entry = rate.get(key);
    if (!entry || now - entry.start > RATE_WINDOW_MS) {
      rate.set(key, { start: now, count: 1 });
      if (rate.size > 1000) rate.clear();
      return true;
    }
    entry.count += 1;
    return entry.count <= RATE_LIMIT_PER_MIN;
  }

  function record(raw, { now = Date.now() } = {}) {
    const result = normalizeBatch(raw, new Date(now).toISOString());
    if (result.error) return { ok: false, error: result.error };
    load();
    // Un envoi répété (réponse perdue) ne crée pas de doublon.
    const fresh = result.items.filter(it => !items.some(old => old.driver === it.driver && old.server === it.server
      && old.sessionIndex === it.sessionIndex && old.seq === it.seq && old.action === it.action
      && Math.abs(Date.parse(old.receivedAt) - now) < 6 * 3600 * 1000));
    items.unshift(...fresh.reverse());
    if (items.length > MAX_ITEMS) items.length = MAX_ITEMS;
    if (fresh.length) persist();
    return { ok: true, added: fresh.length };
  }

  function list({ limit = 200 } = {}) {
    return load().slice(0, Math.max(1, Math.min(MAX_ITEMS, limit)));
  }

  return { record, list, allowRate };
}

module.exports = { createPenaltyJournal, normalizeBatch };
