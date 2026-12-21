'use strict';
// GDSP Race Control — événements serveur (circuit, voitures, séances, météo,
// règles, script). Données pures validées ici, stockées en fichiers JSON sur
// le PC serveur. Aucune valeur n'atteint un fichier INI sans passer par
// normalizeEvent.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const CONTENT_ID = /^[A-Za-z0-9_. -]{1,120}$/;
const WEATHERS = ['1_heavy_fog', '2_light_fog', '3_clear', '4_mid_clear', '5_light_clouds', '6_mid_clouds', '7_heavy_clouds'];
const MAX_SLOTS = 60;

function contentId(value) {
  const v = String(value == null ? '' : value).trim();
  if (!v) return '';
  if (!CONTENT_ID.test(v) || v === '.' || v.includes('..')) return null;
  return v;
}
function int(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
function flag(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  return value === true || value === 1 || value === '1' || value === 'true' ? 1 : 0;
}
function text(value, max) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/[\[\]]/g, '').trim().slice(0, max);
}
function slugify(name) {
  const base = String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return base || 'evenement';
}
function scriptUrl(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  return /^https?:\/\/[^\s"'\\<>\[\]]{1,400}$/.test(v) ? v : null;
}

/** Valide un événement. Retourne { event } ou { error } (message en français). */
function normalizeEvent(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Événement invalide.' };
  const name = text(raw.name, 60);
  if (!name) return { error: 'Donne un nom à l’événement.' };
  const track = contentId(raw.track);
  if (!track) return { error: 'Choisis un circuit valide.' };
  const layout = contentId(raw.layout);
  if (layout === null) return { error: 'Variante de circuit invalide.' };
  const carsIn = Array.isArray(raw.cars) ? raw.cars.slice(0, 10) : [];
  const cars = [];
  for (const c of carsIn) {
    const model = contentId(c && c.model);
    if (!model) return { error: 'Voiture invalide : ' + text(c && c.model, 60) };
    const skin = contentId(c.skin);
    if (skin === null) return { error: 'Skin invalide pour ' + model + '.' };
    cars.push({ model, skin, count: int(c.count, 1, MAX_SLOTS, 1) });
  }
  if (!cars.length) return { error: 'Ajoute au moins une voiture.' };
  const slots = cars.reduce((n, c) => n + c.count, 0);
  if (slots > MAX_SLOTS) return { error: 'Trop de places : ' + slots + ' (maximum ' + MAX_SLOTS + ').' };
  const s = raw.sessions || {};
  const p = s.practice || {}, q = s.qualify || {}, r = s.race || {};
  const sessions = {
    practice: { enabled: flag(p.enabled, 1), minutes: int(p.minutes, 1, 600, 20) },
    qualify: { enabled: flag(q.enabled, 1), minutes: int(q.minutes, 1, 600, 10) },
    race: {
      enabled: flag(r.enabled, 1),
      mode: r.mode === 'time' ? 'time' : 'laps',
      laps: int(r.laps, 1, 200, 10),
      minutes: int(r.minutes, 1, 600, 20),
      waitSec: int(r.waitSec, 0, 600, 60),
      extraLap: flag(r.extraLap, 0)
    }
  };
  if (!sessions.practice.enabled && !sessions.qualify.enabled && !sessions.race.enabled) return { error: 'Active au moins une séance.' };
  const w = raw.weather || {};
  const weather = {
    graphics: WEATHERS.includes(w.graphics) ? w.graphics : '3_clear',
    ambient: int(w.ambient, -10, 45, 22),
    roadDelta: int(w.roadDelta, 0, 36, 8),
    hour: int(w.hour, 8, 18, 14)
  };
  const ru = raw.rules || {};
  const rules = {
    abs: int(ru.abs, 0, 2, 1),
    tc: int(ru.tc, 0, 2, 1),
    stability: flag(ru.stability, 0),
    autoclutch: flag(ru.autoclutch, 1),
    tyreBlankets: flag(ru.tyreBlankets, 1),
    damage: int(ru.damage, 0, 100, 50),
    fuelRate: int(ru.fuelRate, 0, 500, 100),
    tyreWear: int(ru.tyreWear, 0, 500, 100),
    tyresOut: int(ru.tyresOut, -1, 4, 2)
  };
  const rc = raw.raceControl || {};
  const url = scriptUrl(rc.scriptUrl);
  if (url === null) return { error: 'Adresse du script Race Control invalide.' };
  const event = {
    id: ID_RE.test(String(raw.id || '')) ? String(raw.id) : '',
    name,
    track,
    layout,
    cars,
    slots,
    sessions,
    weather,
    rules,
    raceControl: { scriptUrl: url, cspMinBuild: int(rc.cspMinBuild, 0, 99999, 0) },
    welcome: text(raw.welcome, 400)
  };
  return { event };
}

/** Angle du soleil d'AC pour une heure (8 h → -80, 13 h → 0, 18 h → 80). */
function sunAngle(hour) {
  return Math.max(-80, Math.min(80, Math.round((hour - 13) * 16)));
}

function createEventStore({ dir }) {
  if (!dir || !path.isAbsolute(dir)) throw new Error('Dossier des événements non configuré.');
  const file = id => {
    if (!ID_RE.test(id)) throw new Error('Identifiant d’événement invalide.');
    return path.join(dir, id + '.json');
  };
  async function list() {
    let names;
    try { names = await fs.readdir(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    const out = [];
    for (const n of names.filter(n => /^[a-z0-9][a-z0-9-]{0,47}\.json$/.test(n))) {
      try {
        const ev = JSON.parse(await fs.readFile(path.join(dir, n), 'utf8'));
        const norm = normalizeEvent(ev);
        if (norm.event) out.push({ ...norm.event, id: n.slice(0, -5), updatedAt: ev.updatedAt || null });
      } catch (_) { /* fichier illisible ignoré */ }
    }
    return out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  }
  async function get(id) {
    try {
      const ev = JSON.parse(await fs.readFile(file(id), 'utf8'));
      const norm = normalizeEvent(ev);
      return norm.event ? { ...norm.event, id, updatedAt: ev.updatedAt || null } : null;
    } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  async function save(raw, { now = Date.now() } = {}) {
    const norm = normalizeEvent(raw);
    if (norm.error) return norm;
    const ev = norm.event;
    await fs.mkdir(dir, { recursive: true });
    if (!ev.id) {
      const base = slugify(ev.name);
      let id = base, i = 2;
      while (await get(id)) id = (base.slice(0, 44) + '-' + i++);
      ev.id = id;
    }
    ev.updatedAt = new Date(now).toISOString();
    const target = file(ev.id), tmp = target + '.' + crypto.randomUUID() + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(ev, null, 2), 'utf8');
    await fs.rename(tmp, target);
    return { event: ev };
  }
  async function remove(id) {
    await fs.rm(file(id), { force: true });
    return true;
  }
  return { list, get, save, remove };
}

module.exports = { normalizeEvent, createEventStore, sunAngle, slugify, WEATHERS, MAX_SLOTS };
