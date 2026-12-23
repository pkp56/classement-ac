'use strict';
/*
 * Page « En place » de Race Control : ce que le script rolling_start.lua
 * applique vraiment sur chaque serveur (AssettoHosting comme CM).
 *
 * Un seul pilote par serveur envoie l'état toutes les 30 s. On garde la
 * dernière photo par serveur, en mémoire et dans un petit fichier JSON hors
 * Git, pour qu'un redémarrage du site ne vide pas la page. Les données sont
 * déclarées par le script : utiles pour voir ce qui tourne, pas une preuve.
 */
const fs = require('node:fs');
const path = require('node:path');

const MAX_SERVERS = 30;
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const MAX_CFG_KEYS = 200;
const MIN_INTERVAL_MS = 5000;

function cleanString(value, max) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function cleanNumber(value, fallback = null) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function cleanConfig(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= MAX_CFG_KEYS) break;
    if (!/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(key)) continue;
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'string') out[key] = cleanString(value, 120);
    else if (typeof value === 'boolean') out[key] = value ? 1 : 0;
    else continue;
    count += 1;
  }
  return out;
}

/** Valide un envoi du script ; renvoie null si ce n'est pas un état exploitable. */
function normalizeReport(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const version = cleanString(raw.v, 40);
  if (!/^GDSP-RS /.test(version)) return null;
  const slot = cleanNumber(raw.slot);
  const penaltyNative = raw.penaltyNative === 'ok' || raw.penaltyNative === 'absent' ? raw.penaltyNative : null;
  const ghostPace = raw.ghostPace === 'ok' || raw.ghostPace === 'absent' ? raw.ghostPace : null;
  return {
    version,
    slot: Number.isInteger(slot) && slot >= 1 && slot <= 4 ? slot : null,
    label: cleanString(raw.label, 90),
    configHash: /^[a-f0-9]{12}$/.test(String(raw.configHash || '')) ? String(raw.configHash) : '',
    servedAt: cleanString(raw.servedAt, 30),
    server: cleanString(raw.server, 120),
    track: cleanString(raw.track, 80),
    layout: cleanString(raw.layout, 80),
    csp: cleanString(raw.csp, 30),
    online: raw.online === true,
    session: cleanNumber(raw.session, -1),
    sessionIndex: cleanNumber(raw.sessionIndex, -1),
    phase: cleanNumber(raw.phase, 0),
    seq: cleanNumber(raw.seq, 0),
    cars: cleanNumber(raw.cars, 0),
    rolling: raw.rolling === true,
    jump: raw.jump === true,
    cuts: raw.cuts === true,
    cutLines: cleanNumber(raw.cutLines),
    penaltyNative,
    ghostPace,
    cfg: cleanConfig(raw.cfg),
    receivedAt: new Date(now).toISOString()
  };
}

function serverKey(report) {
  const name = report.server.toLowerCase();
  return name || `sans-nom/${report.track || 'circuit'}/${report.slot || 0}`;
}

function createStatusStore({ file } = {}) {
  let servers = null;
  const lastByIp = new Map();

  function load() {
    if (servers) return servers;
    servers = {};
    if (file) {
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (data && typeof data.servers === 'object' && !Array.isArray(data.servers)) servers = data.servers;
      } catch (_) { /* fichier absent ou illisible : on repart de zéro */ }
    }
    return servers;
  }

  function persist() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, servers }, null, 1));
      fs.renameSync(tmp, file);
    } catch (e) {
      console.error('race-control status: écriture impossible —', e.message);
    }
  }

  function prune(now) {
    const list = Object.entries(load());
    for (const [key, entry] of list) {
      if (!entry || now - Date.parse(entry.receivedAt) > MAX_AGE_MS) delete servers[key];
    }
    const kept = Object.entries(servers).sort((a, b) => Date.parse(b[1].receivedAt) - Date.parse(a[1].receivedAt));
    for (const [key] of kept.slice(MAX_SERVERS)) delete servers[key];
  }

  /** Enregistre un envoi. `ip` sert seulement à limiter le débit, il n'est pas stocké. */
  function record(raw, { ip = '', now = Date.now() } = {}) {
    const last = lastByIp.get(ip) || 0;
    if (ip && now - last < MIN_INTERVAL_MS) return { ok: false, status: 429, error: 'Trop d’envois : un état toutes les 5 s au plus.' };
    const report = normalizeReport(raw, now);
    if (!report) return { ok: false, status: 400, error: 'État Race Control invalide.' };
    if (ip) lastByIp.set(ip, now);
    if (lastByIp.size > 500) lastByIp.clear();
    load();
    servers[serverKey(report)] = report;
    prune(now);
    persist();
    return { ok: true, report };
  }

  function list(now = Date.now()) {
    load();
    prune(now);
    return Object.values(servers)
      .sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt))
      .map(entry => ({ ...entry, ageSec: Math.max(0, Math.round((now - Date.parse(entry.receivedAt)) / 1000)) }));
  }

  return { record, list };
}

module.exports = { createStatusStore, normalizeReport, MIN_INTERVAL_MS };
