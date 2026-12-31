'use strict';

// Pont consultatif cleanliness.lua → Commission (/admin).
// STRICTEMENT CONSULTATIF : aucune écriture dans les événements, aucune
// modification des points, des sanctions ou du classement Global officiel.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_ITEMS = 2000;
const SHAPES = ['rear', 'side', 'nose_side', 'corner', 'head_on'];
// Suite d'une faute : place rendue, reprise par la victime, gardée, ou fautif resté derrière.
const OUTCOMES = ['returned', 'retaken', 'kept', 'behind'];
const DEDUP_WINDOW_MS = 12000;
// Avec l'heure de séance : l'autre pilote du contact peut envoyer le sien bien après (nouveaux essais).
const DEDUP_TIMED_WINDOW_MS = 3 * 60 * 1000;
const MAX_SCRIPTS = 20;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_PER_MIN = 240;

function cleanText(value, maxLen = 100) {
  if (value == null) return '';
  const str = String(value).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
  return str.slice(0, maxLen);
}

function cleanNumber(value, min = 0, max = 1e9) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

// Détail du contact envoyé par le script depuis 1.2.0 ; null pour les relevés plus anciens.
function normalizeDetail(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const num = (value, min, max) => value == null ? null : cleanNumber(value, min, max);
  return {
    shape: SHAPES.includes(raw.shape) ? raw.shape : '',
    lap: num(raw.lap, 0, 10000),
    spline: num(raw.spline, 0, 1),
    speedA: num(raw.speedA, 0, 600),
    speedB: num(raw.speedB, 0, 600),
    brakeA: num(raw.brakeA, 0, 1),
    brakeB: num(raw.brakeB, 0, 1),
    offA: raw.offA === true,
    offB: raw.offB === true
  };
}

function normalizeVerdict(raw, nowIso = new Date().toISOString()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Charge utile invalide.' };
  const status = cleanText(raw.status, 16) || 'fault';
  if (!['fault', 'both'].includes(status)) return { error: 'Statut consultatif invalide.' };
  const aggressor = cleanText(raw.aggressor || raw.driverA, 100);
  const victim = cleanText(raw.victim || raw.driverB, 100);
  if (!aggressor || !victim || aggressor === victim) return { error: 'Pilotes impliqués invalides.' };
  const sessionTimeMs = cleanNumber(raw.sessionTimeMs ?? raw.timeMs, 0, 86400000);
  return {
    item: {
      id: crypto.randomUUID(),
      receivedAt: nowIso,
      status,
      aggressor,
      victim,
      carA: cleanText(raw.car || raw.carA, 80),
      carB: cleanText(raw.carB, 80),
      reason: cleanText(raw.reason, 64),
      reasonLabel: cleanText(raw.reasonLabel, 180) || (status === 'both' ? 'Incident partagé (fait de course)' : 'Contact détecté'),
      relSpeedKmh: cleanNumber(raw.relSpeedKmh, 0, 600),
      depthM: cleanNumber(raw.depth ?? raw.depthM, 0, 10),
      score: cleanNumber(raw.score, 0, 1000),
      severity: ['light', 'medium', 'heavy'].includes(raw.severity) ? raw.severity : '',
      // Faute présumée : à vérifier par la Commission, jamais comptée comme agression.
      review: status === 'fault' && raw.review === true,
      sessionTimeMs,
      serverName: cleanText(raw.serverName, 120),
      track: cleanText(raw.track, 120),
      trackConfig: cleanText(raw.trackConfig, 80),
      sessionType: cleanText(raw.sessionType, 32),
      contact: raw.contact !== false,
      detail: normalizeDetail(raw.detail),
      advisoryOnly: true
    }
  };
}

function isDuplicate(existing, candidate) {
  const candTs = Date.parse(candidate.receivedAt) || 0;
  for (let i = existing.length - 1; i >= 0; i--) {
    const prev = existing[i];
    const prevTs = Date.parse(prev.receivedAt) || 0;
    if (candTs && prevTs && candTs - prevTs > DEDUP_TIMED_WINDOW_MS) break;
    const samePair =
      (prev.aggressor === candidate.aggressor && prev.victim === candidate.victim) ||
      (prev.aggressor === candidate.victim && prev.victim === candidate.aggressor);
    if ((prev.contact !== false) !== candidate.contact) continue;
    if (!samePair || prev.track !== candidate.track || prev.serverName !== candidate.serverName) continue;
    if (prev.sessionTimeMs != null && candidate.sessionTimeMs != null) {
      if (Math.abs(prev.sessionTimeMs - candidate.sessionTimeMs) <= 4500) return true;
    } else if (candTs - prevTs <= DEDUP_WINDOW_MS) {
      return true;
    }
  }
  return false;
}

function summarizeByDriver(items) {
  const map = new Map();
  function touch(name) {
    let row = map.get(name);
    if (!row) {
      row = { driver: name, returnedCount: 0, aggressorCount: 0, victimCount: 0, sharedCount: 0, reviewCount: 0, totalContacts: 0 };
      map.set(name, row);
    }
    return row;
  }
  for (const it of items) {
    if (!it) continue;
    if (it.outcome === 'returned') touch(it.aggressor).returnedCount++;
    if (it.contact === false) {
      // Aucun contact : à vérifier pour celui qui est revenu en piste, rien à compter pour l'autre.
      touch(it.aggressor).reviewCount++;
    } else if (it.status === 'fault' && it.review) {
      for (const name of [it.aggressor, it.victim]) {
        const row = touch(name);
        row.reviewCount++;
        row.totalContacts++;
      }
    } else if (it.status === 'fault') {
      const a = touch(it.aggressor);
      a.aggressorCount++;
      a.totalContacts++;
      const v = touch(it.victim);
      v.victimCount++;
      v.totalContacts++;
    } else if (it.status === 'both') {
      const a = touch(it.aggressor);
      a.sharedCount++;
      a.totalContacts++;
      const b = touch(it.victim);
      b.sharedCount++;
      b.totalContacts++;
    }
  }
  return [...map.values()].sort((a, b) =>
    (b.aggressorCount - a.aggressorCount) ||
    (b.totalContacts - a.totalContacts) ||
    a.driver.localeCompare(b.driver, 'fr')
  );
}

function createCleanlinessAdvisoryStore({ filePath, maxItems = MAX_ITEMS, now = () => Date.now() } = {}) {
  let items = [];
  let scripts = []; // derniers signes de vie du script, un par serveur
  if (filePath && fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (Array.isArray(parsed?.items)) items = parsed.items.slice(-maxItems);
      if (Array.isArray(parsed?.scripts)) scripts = parsed.scripts.slice(0, MAX_SCRIPTS);
    } catch (_) {
      items = [];
    }
  }

  function persist() {
    if (!filePath) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ format: 'gdsp-cleanliness-advisory-v1', updatedAt: new Date(now()).toISOString(), scripts, items }, null, 2), 'utf8');
      fs.renameSync(tmp, filePath);
    } catch (_) {
      // Ne jamais faire tomber la requête si le disque secondaire est indisponible.
    }
  }

  const rateMap = new Map();
  function allowRate(ip) {
    const t = now();
    for (const [k, v] of rateMap) if (v.until <= t) rateMap.delete(k);
    const key = String(ip || 'unknown');
    let entry = rateMap.get(key);
    if (!entry) {
      if (rateMap.size >= 5000) return false;
      entry = { count: 0, until: t + RATE_WINDOW_MS };
      rateMap.set(key, entry);
    }
    if (entry.count >= RATE_LIMIT_PER_MIN) return false;
    entry.count++;
    return true;
  }

  // Complète une faute déjà reçue ; sans elle, l'information n'a pas de sens et est ignorée.
  function recordFollowUp(raw) {
    const outcome = cleanText(raw.outcome, 16);
    if (!OUTCOMES.includes(outcome)) return { ok: false, error: 'Suite d’incident invalide.' };
    const aggressor = cleanText(raw.aggressor), victim = cleanText(raw.victim);
    const serverName = cleanText(raw.serverName, 120), track = cleanText(raw.track, 120);
    const at = cleanNumber(raw.sessionTimeMs, 0, 86400000);
    const item = items.findLast(it => it.status === 'fault' && it.contact !== false && it.aggressor === aggressor && it.victim === victim
      && it.serverName === serverName && it.track === track && it.sessionTimeMs != null && at != null && Math.abs(it.sessionTimeMs - at) <= 4500
      && now() - (Date.parse(it.receivedAt) || 0) < 10 * 60 * 1000);
    if (!item) return { ok: true, matched: false };
    item.outcome = outcome;
    item.victimSlowSec = raw.victimSlowSec == null ? null : cleanNumber(raw.victimSlowSec, 0, 600);
    persist();
    return { ok: true, matched: true };
  }

  // Signe de vie : distingue « personne ne s'est touché » de « le script n'est pas chargé ».
  function ping(raw) {
    const serverName = cleanText(raw.serverName, 120), track = cleanText(raw.track, 120), driver = cleanText(raw.driver);
    const at = now(), known = scripts.find(s => s.serverName === serverName && s.track === track);
    const drivers = (known?.drivers || []).filter(d => d.name !== driver && at - d.at < 30 * 60 * 1000);
    if (driver) drivers.push({ name: driver, at });
    scripts = [{ serverName, track, version: cleanText(raw.version, 40), lastAt: new Date(at).toISOString(), drivers: drivers.slice(-60) },
      ...scripts.filter(s => s !== known)].slice(0, MAX_SCRIPTS);
    persist();
    return { ok: true };
  }

  function record(raw) {
    if (raw && typeof raw === 'object' && raw.kind === 'ping') return ping(raw);
    if (raw && typeof raw === 'object' && raw.kind === 'followup') return recordFollowUp(raw);
    const normalized = normalizeVerdict(raw, new Date(now()).toISOString());
    if (normalized.error) return { ok: false, error: normalized.error };
    if (isDuplicate(items, normalized.item)) return { ok: true, duplicate: true };
    items.push(normalized.item);
    if (items.length > maxItems) items = items.slice(items.length - maxItems);
    persist();
    return { ok: true, duplicate: false, id: normalized.item.id };
  }

  function list({ track = '', serverName = '', limit = 200 } = {}) {
    const tFilter = cleanText(track, 120).toLowerCase();
    const sFilter = cleanText(serverName, 120).toLowerCase();
    const filtered = items.filter(it => {
      if (tFilter && String(it.track || '').toLowerCase() !== tFilter) return false;
      if (sFilter && String(it.serverName || '').toLowerCase() !== sFilter) return false;
      return true;
    });
    const cap = Math.max(1, Math.min(maxItems, Number(limit) || 200));
    const recent = filtered.slice(-cap).reverse();
    return {
      advisoryOnly: true,
      total: filtered.length,
      items: recent,
      scripts: scripts.map(s => ({ ...s, drivers: s.drivers.map(d => d.name) })),
      drivers: summarizeByDriver(filtered)
    };
  }

  function clear() {
    const removed = items.length;
    items = [];
    persist();
    return { ok: true, removed };
  }

  return { record, list, clear, allowRate };
}

module.exports = {
  createCleanlinessAdvisoryStore,
  normalizeVerdict,
  summarizeByDriver
};
