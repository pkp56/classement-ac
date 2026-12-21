'use strict';
// GDSP Race Control — réglages fixes de CM1 et CM2 : nom, ports, mots de
// passe, plugin UDP du live timing. Repris une fois des presets Content Manager,
// puis gardés par le site. Les mots de passe ne sortent jamais par l'API.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const SERVERS = Object.freeze({
  local1: { label: 'CM1', preset: 'SERVER_00', dir: 'cm1' },
  local2: { label: 'CM2', preset: 'SERVER_01', dir: 'cm2' }
});
const DEFAULTS = Object.freeze({
  local1: { name: 'GDSP CM1', udpPort: 9600, tcpPort: 9600, httpPort: 8081 },
  local2: { name: 'GDSP CM2', udpPort: 9601, tcpPort: 9601, httpPort: 8082 }
});

function readIni(text) {
  const out = {};
  let section = '';
  for (const line of String(text || '').split(/\r\n|\n|\r/)) {
    const h = line.match(/^\uFEFF?\s*\[([^\]]+)\]/);
    if (h) { section = h[1].trim().toUpperCase(); continue; }
    const m = line.match(/^\s*([^=;#]+?)\s*=(.*)$/);
    if (m && section) {
      const key = m[1].trim().toUpperCase();
      (out[section] ||= {});
      if (!(key in out[section])) out[section][key] = m[2].trim();
    }
  }
  return out;
}
function port(v, fallback) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}
function clean(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, '').trim().slice(0, max);
}
// CM ajoute au nom « ℹ… » (wrapper) ou « x:… » (identifiant de détails).
function cleanName(raw) {
  return clean(String(raw || '').split('ℹ')[0].replace(/\s+x:[A-Za-z0-9_-]{3,}$/, ''), 80);
}

function normalizeProfile(id, raw = {}, previous = {}) {
  const d = DEFAULTS[id];
  if (!d) throw new Error('Serveur inconnu.');
  const plugin = clean(raw.pluginAddress, 60);
  const profile = {
    name: cleanName(raw.name) || previous.name || d.name,
    udpPort: port(raw.udpPort, previous.udpPort || d.udpPort),
    tcpPort: port(raw.tcpPort, previous.tcpPort || d.tcpPort),
    httpPort: port(raw.httpPort, previous.httpPort || d.httpPort),
    registerToLobby: raw.registerToLobby === undefined ? (previous.registerToLobby ?? 1) : (Number(raw.registerToLobby) ? 1 : 0),
    pluginAddress: /^(?:[0-9.]{7,15}|localhost):\d{1,5}$/.test(plugin) ? plugin : (raw.pluginAddress === '' ? '' : previous.pluginAddress || ''),
    pluginLocalPort: raw.pluginLocalPort === '' ? 0 : port(raw.pluginLocalPort, previous.pluginLocalPort || 0),
    // Mot de passe vide dans une modification = garder l'ancien.
    password: raw.password === undefined || raw.password === null ? (previous.password || '') : clean(raw.password, 64),
    adminPassword: raw.adminPassword ? clean(raw.adminPassword, 64) : (previous.adminPassword || ''),
    importedFrom: raw.importedFrom || previous.importedFrom || ''
  };
  if (profile.udpPort === profile.pluginLocalPort) profile.pluginLocalPort = 0;
  return profile;
}

/** Valeurs utiles d'un server_cfg.ini de Content Manager. */
function profileFromPreset(id, configText) {
  const ini = readIni(configText), s = ini.SERVER || {};
  const cmName = (ini.__CM_SERVER || {}).NAME;
  return normalizeProfile(id, {
    name: cmName || s.NAME,
    udpPort: s.UDP_PORT, tcpPort: s.TCP_PORT, httpPort: s.HTTP_PORT,
    registerToLobby: s.REGISTER_TO_LOBBY,
    pluginAddress: s.UDP_PLUGIN_ADDRESS || '',
    pluginLocalPort: s.UDP_PLUGIN_LOCAL_PORT || '',
    password: s.PASSWORD || '',
    adminPassword: s.ADMIN_PASSWORD || '',
    importedFrom: SERVERS[id].preset
  });
}

function publicProfile(id, p) {
  return {
    id, label: SERVERS[id].label,
    name: p.name, udpPort: p.udpPort, tcpPort: p.tcpPort, httpPort: p.httpPort,
    registerToLobby: p.registerToLobby, pluginAddress: p.pluginAddress, pluginLocalPort: p.pluginLocalPort,
    hasPassword: !!p.password, hasAdminPassword: !!p.adminPassword, importedFrom: p.importedFrom
  };
}

function createProfileStore({ file }) {
  if (!file || !path.isAbsolute(file)) throw new Error('Fichier des serveurs non configuré.');
  async function readAll() {
    try { return JSON.parse(await fs.readFile(file, 'utf8')) || {}; }
    catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  }
  async function writeAll(all) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.' + crypto.randomUUID() + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(all, null, 2), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmp, file);
  }
  async function get(id) {
    if (!SERVERS[id]) throw new Error('Serveur inconnu.');
    const all = await readAll();
    return normalizeProfile(id, all[id] || {}, all[id] || {});
  }
  async function set(id, raw) {
    if (!SERVERS[id]) throw new Error('Serveur inconnu.');
    const all = await readAll();
    const next = normalizeProfile(id, raw, all[id] || {});
    const other = all[id === 'local1' ? 'local2' : 'local1'];
    if (other) {
      const used = new Set([other.udpPort, other.tcpPort, other.httpPort].map(Number));
      if ([next.udpPort, next.tcpPort, next.httpPort].some(p => used.has(p))) throw new Error('Ports déjà utilisés par l’autre serveur.');
    }
    all[id] = next;
    await writeAll(all);
    return next;
  }
  return { get, set };
}

module.exports = { SERVERS, readIni, normalizeProfile, profileFromPreset, publicProfile, createProfileStore };
