'use strict';
// GDSP Race Control — événements serveur (circuit, voitures, séances, météo,
// règles, script). Données pures validées ici, stockées en fichiers JSON sur
// le PC serveur. Aucune valeur n'atteint un fichier INI sans passer par
// normalizeEvent.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const racePresets = require('../race-control/presets');

const ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const CONTENT_ID = /^[A-Za-z0-9_. -]{1,120}$/;
const WEATHERS = ['1_heavy_fog', '2_light_fog', '3_clear', '4_mid_clear', '5_light_clouds', '6_mid_clouds', '7_heavy_clouds'];
const MAX_SLOTS = 60;
// Préréglages d'état de piste (mêmes valeurs que Content Manager).
const GRIP_PRESETS = {
  dusty: { start: 86, randomness: 1, transfer: 50, lapGain: 30 },
  old: { start: 89, randomness: 3, transfer: 80, lapGain: 50 },
  slow: { start: 96, randomness: 1, transfer: 80, lapGain: 300 },
  green: { start: 95, randomness: 2, transfer: 90, lapGain: 132 },
  fast: { start: 98, randomness: 2, transfer: 80, lapGain: 700 },
  optimum: { start: 100, randomness: 0, transfer: 100, lapGain: 1 }
};
const PASSWORD_MODES = ['server', 'none', 'custom'];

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
  // Grille : pilotes inscrits (facultatif), placés en tête des places de leur voiture.
  const drivers = [];
  const perModel = {};
  for (const d of (Array.isArray(raw.drivers) ? raw.drivers.slice(0, MAX_SLOTS) : [])) {
    if (!d || typeof d !== 'object') continue;
    const dname = text(d.name, 40);
    const guid = String(d.guid == null ? '' : d.guid).trim();
    if (!dname && !guid) continue;
    if (guid && !/^\d{17}$/.test(guid)) return { error: 'GUID Steam invalide pour ' + (dname || 'un pilote') + ' (17 chiffres).' };
    const model = contentId(d.model) || cars[0].model;
    if (!cars.some(c => c.model === model)) return { error: (dname || guid) + ' : la voiture ' + model + ' n’est pas dans l’événement.' };
    perModel[model] = (perModel[model] || 0) + 1;
    const room = cars.filter(c => c.model === model).reduce((n, c) => n + c.count, 0);
    if (perModel[model] > room) return { error: 'Plus de pilotes inscrits que de places en ' + model + '.' };
    drivers.push({ name: dname, guid, team: text(d.team, 40), model, ballast: int(d.ballast, 0, 150, 0), restrictor: int(d.restrictor, 0, 100, 0) });
  }
  // Ordre exact des places (course 2) : gardé seulement s'il correspond aux voitures.
  const count = list => JSON.stringify(Object.entries(list.reduce((m, c) => ({ ...m, [c.model + '|' + c.skin]: (m[c.model + '|' + c.skin] || 0) + (c.count || 1) }), {})).sort());
  let grid = (Array.isArray(raw.grid) ? raw.grid.slice(0, MAX_SLOTS) : []).map(g => ({
    model: contentId(g && g.model), skin: contentId(g && g.skin), name: text(g && g.name, 40), guid: /^\d{17}$/.test(String(g && g.guid || '')) ? String(g.guid) : '',
    team: text(g && g.team, 40), ballast: int(g && g.ballast, 0, 150, 0), restrictor: int(g && g.restrictor, 0, 100, 0)
  }));
  if (grid.some(g => !g.model || g.skin === null) || count(grid) !== count(cars)) grid = [];
  const s = raw.sessions || {};
  const p = s.practice || {}, q = s.qualify || {}, r = s.race || {};
  const sessions = {
    practice: { enabled: flag(p.enabled, 1), minutes: int(p.minutes, 1, 600, 20), isOpen: flag(p.isOpen, 1) },
    qualify: { enabled: flag(q.enabled, 1), minutes: int(q.minutes, 1, 600, 10), isOpen: flag(q.isOpen, 1), maxWaitPerc: int(q.maxWaitPerc, 100, 300, 120) },
    race: {
      enabled: flag(r.enabled, 1),
      mode: r.mode === 'time' ? 'time' : 'laps',
      laps: int(r.laps, 1, 200, 10),
      minutes: int(r.minutes, 1, 600, 20),
      waitSec: int(r.waitSec, 0, 600, 60),
      extraLap: flag(r.extraLap, 0),
      // 0 fermée, 1 ouverte, 2 ouverte jusqu'à 20 s avant le départ
      isOpen: int(r.isOpen, 0, 2, 2),
      overTimeSec: int(r.overTimeSec, 0, 600, 180),
      pitWindowStart: int(r.pitWindowStart, 0, 200, 0),
      pitWindowEnd: int(r.pitWindowEnd, 0, 200, 0),
      // Deuxième course sans redémarrage : 0 non, -1 grille entière inversée, n premiers inversés.
      reversedGrid: int(r.reversedGrid, -1, MAX_SLOTS, 0),
      // Format de cette deuxième course, envoyé par le plugin UDP (prototype).
      race2Mode: ['time', 'laps'].includes(r.race2Mode) ? r.race2Mode : 'same',
      race2Value: int(r.race2Value, 1, 600, 20)
    }
  };
  if (sessions.race.pitWindowEnd && sessions.race.pitWindowEnd <= sessions.race.pitWindowStart) return { error: 'Fenêtre d’arrêt : le dernier tour doit suivre le premier.' };
  if (!sessions.practice.enabled && !sessions.qualify.enabled && !sessions.race.enabled) return { error: 'Active au moins une séance.' };
  const w = raw.weather || {};
  const weather = {
    graphics: WEATHERS.includes(w.graphics) ? w.graphics : '3_clear',
    ambient: int(w.ambient, -10, 45, 22),
    roadDelta: int(w.roadDelta, 0, 36, 8),
    hour: int(w.hour, 8, 18, 14),
    timeMult: int(w.timeMult, 0, 60, 1),
    varAmbient: int(w.varAmbient, 0, 10, 1),
    varRoad: int(w.varRoad, 0, 10, 1),
    windMin: int(w.windMin, 0, 40, 0),
    windMax: int(w.windMax, 0, 40, 0),
    windDir: int(w.windDir, 0, 359, 0),
    windVar: int(w.windVar, 0, 180, 0)
  };
  if (weather.windMax < weather.windMin) weather.windMax = weather.windMin;
  const g = raw.grip || {};
  const preset = GRIP_PRESETS[g.preset] ? g.preset : 'custom';
  const gripBase = GRIP_PRESETS[preset] || {};
  const grip = {
    preset,
    start: int(preset === 'custom' ? g.start : gripBase.start, 0, 100, 95),
    randomness: int(preset === 'custom' ? g.randomness : gripBase.randomness, 0, 10, 2),
    transfer: int(preset === 'custom' ? g.transfer : gripBase.transfer, 0, 100, 90),
    lapGain: int(preset === 'custom' ? g.lapGain : gripBase.lapGain, 1, 1000, 10)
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
    tyresOut: int(ru.tyresOut, -1, 4, 2),
    // 0 voiture bloquée jusqu'au feu vert, 1 retour au stand, 2 drive-through
    startRule: int(ru.startRule, 0, 2, 0),
    forceMirror: flag(ru.forceMirror, 0),
    lockedEntryList: flag(ru.lockedEntryList, 0),
    passwordMode: PASSWORD_MODES.includes(ru.passwordMode) ? ru.passwordMode : 'server',
    password: String(ru.password == null ? '' : ru.password).replace(/[\u0000-\u001f\u007f]+/g, '').trim().slice(0, 64)
  };
  if (rules.passwordMode !== 'custom') rules.password = '';
  if (rules.lockedEntryList && !drivers.length) return { error: 'Grille fermée : inscris au moins un pilote.' };
  const rc = raw.raceControl || {};
  const url = scriptUrl(rc.scriptUrl);
  if (url === null) return { error: 'Adresse du script Race Control invalide.' };
  // Script : « event » = script servi par le site avec les réglages de l'événement
  // (/csp/rc/<id>.lua) ; « url » = adresse saisie (ancien emplacement 1 à 4…) ; « none ».
  // Événements de l'étape 1-2 sans mode : adresse saisie s'il y en a une.
  const mode = ['event', 'url', 'none'].includes(rc.mode) ? rc.mode : (url ? 'url' : 'none');
  if (mode === 'url' && !url) return { error: 'Saisis l’adresse du script Race Control.' };
  const settingsIn = racePresets.normalizeConfig(rc.settings || {});
  if (!settingsIn.ok) return { error: 'Réglages Race Control : ' + settingsIn.error };
  const event = {
    id: ID_RE.test(String(raw.id || '')) ? String(raw.id) : '',
    name,
    track,
    layout,
    cars,
    slots,
    drivers,
    ...(grid.length ? { grid } : {}),
    sessions,
    weather,
    grip,
    rules,
    raceControl: {
      mode, scriptUrl: mode === 'url' ? url : '', cspMinBuild: int(rc.cspMinBuild, 0, 99999, 0), settings: settingsIn.config,
      // Autres scripts du site ajoutés au serveur (comme les presets CM : [SCRIPT_2] télémétrie, [SCRIPT_3] propreté, [SCRIPT_4] coach).
      telemetry: flag(rc.telemetry, 1),
      cleanliness: flag(rc.cleanliness, 1),
      coach: flag(rc.coach, 1)
    },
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
  const pub = ev => ev && {
    ...ev,
    rules: { ...ev.rules, password: '', hasPassword: !!ev.rules.password },
    raceControl: { ...ev.raceControl, configHash: racePresets.configHash(ev.raceControl.settings) }
  };
  async function readRaw(id) {
    try {
      const ev = JSON.parse(await fs.readFile(file(id), 'utf8'));
      const norm = normalizeEvent(ev);
      return norm.event ? { ...norm.event, id, updatedAt: ev.updatedAt || null } : null;
    } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  async function list() {
    let names;
    try { names = await fs.readdir(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    const out = [];
    for (const n of names.filter(n => /^[a-z0-9][a-z0-9-]{0,47}\.json$/.test(n))) {
      try {
        const ev = JSON.parse(await fs.readFile(path.join(dir, n), 'utf8'));
        const norm = normalizeEvent(ev);
        if (norm.event) out.push(pub({ ...norm.event, id: n.slice(0, -5), updatedAt: ev.updatedAt || null }));
      } catch (_) { /* fichier illisible ignoré */ }
    }
    return out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  }
  /** Événement sans son mot de passe (pour la page). */
  async function get(id) { return pub(await readRaw(id)); }
  async function save(raw, { now = Date.now(), copyPasswordFrom = '' } = {}) {
    const norm = normalizeEvent(raw);
    if (norm.error) return norm;
    const ev = norm.event;
    // Mot de passe propre laissé vide = garder celui déjà enregistré (il n'est jamais renvoyé à la page).
    if (ev.rules.passwordMode === 'custom' && !ev.rules.password) {
      const from = ev.id || (ID_RE.test(copyPasswordFrom) ? copyPasswordFrom : '');
      const prev = from ? await readRaw(from) : null;
      if (!prev || !prev.rules.password) return { error: 'Saisis le mot de passe de l’événement.' };
      ev.rules.password = prev.rules.password;
    }
    // L'éditeur ne renvoie pas l'ordre des places : le garder tant que voitures et pilotes n'ont pas changé.
    if (ev.id && raw.grid === undefined) {
      const prev = await readRaw(ev.id);
      if (prev && prev.grid && JSON.stringify([prev.cars, prev.drivers]) === JSON.stringify([ev.cars, ev.drivers])) ev.grid = prev.grid;
    }
    await fs.mkdir(dir, { recursive: true });
    if (!ev.id) {
      const base = slugify(ev.name);
      let id = base, i = 2;
      while (await readRaw(id)) id = (base.slice(0, 44) + '-' + i++);
      ev.id = id;
    }
    ev.updatedAt = new Date(now).toISOString();
    const target = file(ev.id), tmp = target + '.' + crypto.randomUUID() + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(ev, null, 2), 'utf8');
    await fs.rename(tmp, target);
    return { event: pub(ev) };
  }
  async function remove(id) {
    await fs.rm(file(id), { force: true });
    return true;
  }
  return { list, get, getWithSecrets: readRaw, save, remove };
}

module.exports = { normalizeEvent, createEventStore, sunAngle, slugify, WEATHERS, MAX_SLOTS, GRIP_PRESETS };
