'use strict';
// Empaquetage et distribution des mods manquants pour Content Manager
// ("Install missing content" via cm_content/content.json ou bloc [CONTENT] CSP).
//
// Règles de sécurité strictes :
// - Aucun mod Kunos officiel (`ks_*` ou `ui_car.json` / `ui_track.json` d'auteur Kunos Simulazioni)
//   ne peut être empaqueté ou téléchargé.
// - Seuls les identifiants validés (/^[a-zA-Z0-9_-]{1,120}$/) présents dans la
//   configuration active des serveurs CM (`SERVER_00` / `SERVER_01`) et publiés
//   explicitement par un administrateur peuvent être servis.
// - Aucun lien symbolique/jonction n'est traversé dans un dossier de mod.
// - `cm_content/content.json` n'est écrit ou supprimé que dans le dossier du
//   préréglage visé, après sauvegarde de la version précédente dans le dossier
//   privé. L'appelant vérifie avant que CM est fermé et le serveur arrêté.

const fs = require('node:fs/promises');
const fssync = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { isKunosId, parseLenientJson } = require('../lib/local-mods');
const { inspectIni, inspectCmServerDetails, trackParts } = require('./ini');
const { readFiles } = require('./presets');

const VALID_ID = /^(?!\.+$)(?!.*\.\.)[a-zA-Z0-9_. -]{1,120}$/;
// 3 Gio max par mod : reste sous la limite de 4 Gio des ZIP sans ZIP64 écrits ici.
const MAX_MOD_BYTES = 3 * 1024 * 1024 * 1024;
const MAX_MOD_FILES = 15000;

// Table CRC-32 IEEE 802.3 standard pour le format ZIP (PKWARE)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const dosDate = ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  const dosTime = (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1);
  return { dosDate, dosTime };
}

// Déjà compressés ou binaires lourds AC : STOCKER (méthode 0) est 10× plus rapide
// et évite de bloquer l'event loop inutilement sur des .kn5 / .bank / .dds.
const STORE_ONLY_EXT = new Set(['.kn5', '.bank', '.dds', '.png', '.jpg', '.jpeg', '.webp', '.ogg', '.wav', '.mp3', '.zip', '.7z', '.rar']);

function deflateRawAsync(buf) {
  return new Promise((resolve, reject) => {
    zlib.deflateRaw(buf, { level: 6 }, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

/**
 * Crée une archive ZIP valide (UTF-8 flag 0x0800) contenant tous les fichiers
 * de `sourceDir` préfixés par `zipRootPrefix` (ex. `content/cars/my_car/`).
 * Écrit de manière atomique vers `destZipPath`.
 */
async function buildModZip(sourceDir, zipRootPrefix, destZipPath) {
  const realSource = await fs.realpath(sourceDir);
  const st = await fs.lstat(realSource);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('Dossier du mod invalide.');

  const entries = [];
  let totalUncompressed = 0;

  async function walk(currentDir, relPrefix) {
    const items = await fs.readdir(currentDir, { withFileTypes: true });
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (item.name.startsWith('.') || item.isSymbolicLink()) continue;
      const full = path.join(currentDir, item.name);
      const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
      const lst = await fs.lstat(full);
      if (lst.isSymbolicLink()) continue;
      if (lst.isDirectory()) {
        await walk(full, rel);
      } else if (lst.isFile()) {
        if (entries.length >= MAX_MOD_FILES) throw Object.assign(new Error('Ce mod contient trop de fichiers.'), { code: 'MOD_TOO_MANY_FILES' });
        totalUncompressed += lst.size;
        if (totalUncompressed > MAX_MOD_BYTES) throw Object.assign(new Error('Ce mod dépasse la taille maximale autorisée (3 Gio).'), { code: 'MOD_TOO_LARGE' });
        entries.push({ full, zipPath: `${zipRootPrefix}/${rel}`.replace(/\/+/g, '/'), mtime: lst.mtime, size: lst.size });
      }
    }
  }

  await walk(realSource, '');
  if (!entries.length) throw new Error('Dossier du mod vide.');

  await fs.mkdir(path.dirname(destZipPath), { recursive: true });
  const tmpFile = `${destZipPath}.${crypto.randomUUID()}.tmp`;
  const handle = await fs.open(tmpFile, 'wx', 0o644);
  const centralRecords = [];
  let offset = 0;

  try {
    for (const entry of entries) {
      const raw = await fs.readFile(entry.full);
      const crc = crc32(raw);
      const ext = path.extname(entry.zipPath).toLowerCase();
      let method = 0;
      let payload = raw;
      if (!STORE_ONLY_EXT.has(ext) && raw.length > 64 && raw.length <= 32 * 1024 * 1024) {
        const compressed = await deflateRawAsync(raw);
        if (compressed.length < raw.length) {
          method = 8;
          payload = compressed;
        }
      }
      const nameBytes = Buffer.from(entry.zipPath, 'utf8');
      const { dosDate, dosTime } = dosDateTime(entry.mtime);
      const flags = 0x0800; // UTF-8 filename

      const localHeader = Buffer.alloc(30 + nameBytes.length);
      localHeader.writeUInt32LE(0x04034b50, 0);
      localHeader.writeUInt16LE(20, 4); // version needed 2.0
      localHeader.writeUInt16LE(flags, 6);
      localHeader.writeUInt16LE(method, 8);
      localHeader.writeUInt16LE(dosTime, 10);
      localHeader.writeUInt16LE(dosDate, 12);
      localHeader.writeUInt32LE(crc, 14);
      localHeader.writeUInt32LE(payload.length, 18);
      localHeader.writeUInt32LE(raw.length, 22);
      localHeader.writeUInt16LE(nameBytes.length, 26);
      localHeader.writeUInt16LE(0, 28);
      nameBytes.copy(localHeader, 30);

      await handle.write(localHeader, 0, localHeader.length, offset);
      const localHeaderOffset = offset;
      offset += localHeader.length;
      if (payload.length > 0) {
        await handle.write(payload, 0, payload.length, offset);
        offset += payload.length;
      }

      const central = Buffer.alloc(46 + nameBytes.length);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4); // version made by
      central.writeUInt16LE(20, 6); // version needed
      central.writeUInt16LE(flags, 8);
      central.writeUInt16LE(method, 10);
      central.writeUInt16LE(dosTime, 12);
      central.writeUInt16LE(dosDate, 14);
      central.writeUInt32LE(crc, 16);
      central.writeUInt32LE(payload.length, 20);
      central.writeUInt32LE(raw.length, 24);
      central.writeUInt16LE(nameBytes.length, 28);
      central.writeUInt16LE(0, 30);
      central.writeUInt16LE(0, 32);
      central.writeUInt16LE(0, 34);
      central.writeUInt16LE(0, 36);
      central.writeUInt32LE(0, 38);
      central.writeUInt32LE(localHeaderOffset, 42);
      nameBytes.copy(central, 46);
      centralRecords.push(central);
    }

    const centralOffset = offset;
    let centralSize = 0;
    for (const c of centralRecords) {
      await handle.write(c, 0, c.length, offset);
      offset += c.length;
      centralSize += c.length;
    }

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(centralRecords.length, 8);
    eocd.writeUInt16LE(centralRecords.length, 10);
    eocd.writeUInt32LE(centralSize, 12);
    eocd.writeUInt32LE(centralOffset, 16);
    eocd.writeUInt16LE(0, 20);
    await handle.write(eocd, 0, eocd.length, offset);
    offset += eocd.length;
    await handle.sync();
  } catch (err) {
    await handle.close().catch(() => {});
    await fs.rm(tmpFile, { force: true }).catch(() => {});
    throw err;
  }
  await handle.close();
  await fs.rename(tmpFile, destZipPath);
  return { bytes: offset, files: entries.length };
}

// Identifiants de circuits officiels Kunos sans préfixe `ks_`
const KUNOS_BASE_TRACKS = new Set([
  'imola', 'magione', 'monza', 'mugello', 'nurburgring', 'silverstone',
  'spa', 'trento-bondone', 'vallelunga', 'drift', 'drag'
]);

async function detectOfficialKunosContent(kind, id, modDir) {
  const lower = String(id || '').toLowerCase();
  if (isKunosId(lower)) return true;
  if (kind === 'track' && KUNOS_BASE_TRACKS.has(lower)) return true;
  const uiCandidates = kind === 'car'
    ? [path.join(modDir, 'ui', 'ui_car.json')]
    : [path.join(modDir, 'ui', 'ui_track.json')];
  if (kind === 'track') {
    const uiDir = path.join(modDir, 'ui');
    const subs = await fs.readdir(uiDir, { withFileTypes: true }).catch(() => []);
    for (const s of subs) {
      if (s.isDirectory() && !s.isSymbolicLink()) uiCandidates.push(path.join(uiDir, s.name, 'ui_track.json'));
    }
  }
  for (const uiFile of uiCandidates) {
    try {
      const st = await fs.lstat(uiFile);
      if (!st.isFile() || st.isSymbolicLink() || st.size > 512 * 1024) continue;
      const parsed = parseLenientJson(await fs.readFile(uiFile, 'utf8'));
      const author = String(parsed?.author || '').trim().toLowerCase();
      if (author === 'kunos simulazioni' || author === 'kunos') return true;
    } catch (_) { /* ignore */ }
  }
  return false;
}

async function readModVersion(kind, modDir) {
  const uiCandidates = kind === 'car'
    ? [path.join(modDir, 'ui', 'ui_car.json')]
    : [path.join(modDir, 'ui', 'ui_track.json')];
  if (kind === 'track') {
    const uiDir = path.join(modDir, 'ui');
    const subs = await fs.readdir(uiDir, { withFileTypes: true }).catch(() => []);
    for (const s of subs) {
      if (s.isDirectory() && !s.isSymbolicLink()) uiCandidates.push(path.join(uiDir, s.name, 'ui_track.json'));
    }
  }
  for (const uiFile of uiCandidates) {
    try {
      const raw = await fs.readFile(uiFile, 'utf8');
      const parsed = parseLenientJson(raw);
      const v = String(parsed?.version || '').trim().slice(0, 32);
      if (v) return v;
    } catch (_) { /* ignore */ }
  }
  return '';
}

async function locateModDir(kind, id, roots) {
  if (!['car', 'track'].includes(kind) || !VALID_ID.test(id)) return null;
  const folder = kind === 'car' ? 'cars' : 'tracks';
  for (const r of roots) {
    if (!r || !path.isAbsolute(r)) continue;
    try {
      const realRoot = await fs.realpath(r);
      const subRoot = path.join(realRoot, folder);
      const subStat = await fs.lstat(subRoot);
      if (!subStat.isDirectory() || subStat.isSymbolicLink()) continue;
      const target = path.join(subRoot, id);
      const st = await fs.lstat(target);
      if (st.isDirectory() && !st.isSymbolicLink()) return target;
    } catch (_) { /* ignore missing root */ }
  }
  return null;
}

function readRequiredFromConfig(configText) {
  const parsed = inspectIni(configText);
  const server = parsed.SERVER || {};
  const rawTrack = String(server.TRACK || '').trim();
  const tp = trackParts(rawTrack);
  const trackId = (tp ? tp.id : rawTrack).trim();
  const layoutId = String(server.CONFIG_TRACK || '').trim();
  const rawCars = String(server.CARS || '').trim();
  const cars = [...new Set(rawCars.split(';').map(s => s.trim()).filter(s => VALID_ID.test(s)))];
  return {
    track: VALID_ID.test(trackId) ? trackId : '',
    layout: VALID_ID.test(layoutId) ? layoutId : '',
    cars
  };
}

const MAX_CM_JSON_BYTES = 1024 * 1024;
function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}
// Copie la version actuelle de `content.json` (si elle existe) dans le dossier
// privé de sauvegarde, avant toute écriture ou suppression. Renvoie le nom du
// fichier de sauvegarde, sans chemin, ou null s'il n'y avait rien à sauvegarder.
async function backupCmContentJson({ backupRoot, publicRoot, label, file }) {
  const st = await fs.lstat(file).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
  if (!st) return null;
  if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_CM_JSON_BYTES) throw new Error('Fichier cm_content/content.json non sûr : vérifie-le dans Content Manager.');
  if (typeof backupRoot !== 'string' || !path.isAbsolute(backupRoot)) throw new Error('Dossier de sauvegarde non configuré.');
  await fs.mkdir(backupRoot, { recursive: true, mode: 0o700 });
  const root = await fs.realpath(backupRoot);
  if (publicRoot && isInside(await fs.realpath(publicRoot), root)) throw new Error('Dossier de sauvegarde non sûr.');
  const data = await fs.readFile(file);
  const name = `${label}-cm-content-${Date.now()}-${crypto.randomUUID()}.json`;
  const handle = await fs.open(path.join(root, name), 'wx', 0o600);
  try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
  const copy = await fs.readFile(path.join(root, name));
  if (!copy.equals(data)) throw new Error('Sauvegarde de cm_content/content.json non vérifiée.');
  return name;
}

function defaultCacheDir(rootDir) {
  return path.join(rootDir, 'data', 'cm-missing-content');
}

async function readManifest(cacheDir, serverId) {
  const file = path.join(cacheDir, `${serverId}-manifest.json`);
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

async function writeManifest(cacheDir, serverId, manifest) {
  await fs.mkdir(cacheDir, { recursive: true });
  const file = path.join(cacheDir, `${serverId}-manifest.json`);
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(manifest, null, 2), 'utf8');
  await fs.rename(tmp, file);
}

/**
 * Construit l'objet JSON officiel `cm_content/content.json` de Content Manager :
 *   { "cars": { "<id>": { "url": "...", "version"?: "..." } }, "track"?: { "url": "...", "version"?: "..." } }
 * Attention : dans Content Manager (`ServerEntry.Extended.cs` / `SelectedPage.Details.cs`)
 * et AssettoServer, la clé du circuit est `track` (objet singulier, et non `tracks`),
 * et `version` est optionnel (ne surtout pas inventer `"1.0"` si `ui_car.json`/`ui_track.json`
 * n'a pas de version, sinon CM compare avec une version locale vide et signale un conflit).
 */
function buildDistributionFormats(manifest, publicSiteUrl) {
  const base = String(publicSiteUrl || '').replace(/\/+$/, '');
  const carsObj = {};
  let trackObj = null;
  const tracksObj = {};
  const iniLines = ['; --- Install missing content (Content Manager) généré par GDSP ---', '[CONTENT]'];

  for (const item of (manifest?.items || [])) {
    if (!item.downloadable || !item.zipFilename) continue;
    const url = `${base}/api/public/cm-mods/${encodeURIComponent(manifest.serverId)}/${item.kind === 'car' ? 'cars' : 'tracks'}/${encodeURIComponent(item.id)}.zip`;
    const entry = item.version ? { url, version: item.version } : { url };
    if (item.kind === 'car') {
      carsObj[item.id] = entry;
      iniLines.push(`CAR_${item.id} = ${url}`);
    } else if (item.kind === 'track') {
      trackObj = entry;
      tracksObj[item.id] = entry;
      iniLines.push(`TRACK = ${url}`);
    }
  }

  const contentJson = { cars: carsObj };
  if (trackObj) {
    contentJson.track = trackObj;
    contentJson.tracks = tracksObj;
  }

  return {
    contentJson,
    cspContentIni: iniLines.length > 2 ? iniLines.join('\n') + '\n' : ''
  };
}

function inspectServerDetailsState(configText, presetDir) {
  const details = inspectCmServerDetails(configText);
  const cmContentJsonExists = presetDir ? fssync.existsSync(path.join(presetDir, 'cm_content', 'content.json')) : false;
  const cmWrapperParamsExists = presetDir ? fssync.existsSync(path.join(presetDir, 'cm_wrapper_params.json')) : false;
  return {
    cmContentJsonExists,
    cmWrapperParamsExists,
    ...details
  };
}

/**
 * Analyse le préréglage `local1` ou `local2`, vérifie quels mods sont tiers vs Kunos,
 * et indique lesquels ont déjà leur archive ZIP prête.
 */
async function inspectServerMods({ serverRoot, contentRoots, cacheDir, serverId, publicSiteUrl }) {
  if (!['local1', 'local2'].includes(serverId)) throw new Error('Serveur inconnu.');
  const { config } = await readFiles(serverRoot, serverId);
  const presetName = serverId === 'local1' ? 'SERVER_00' : 'SERVER_01';
  const realServer = await fs.realpath(serverRoot);
  const presetDir = path.join(realServer, 'presets', presetName);
  const reqMods = readRequiredFromConfig(config);
  const manifest = await readManifest(cacheDir, serverId);
  const items = [];

  if (reqMods.track) {
    const dir = await locateModDir('track', reqMods.track, contentRoots);
    const official = dir ? await detectOfficialKunosContent('track', reqMods.track, dir) : isKunosId(reqMods.track) || KUNOS_BASE_TRACKS.has(reqMods.track.toLowerCase());
    const version = dir ? await readModVersion('track', dir) : '';
    const cached = manifest?.items?.find(x => x.kind === 'track' && x.id === reqMods.track && x.downloadable);
    const zipExists = cached?.zipFilename ? fssync.existsSync(path.join(cacheDir, serverId, cached.zipFilename)) : false;
    items.push({
      kind: 'track',
      id: reqMods.track,
      layout: reqMods.layout || '',
      installed: Boolean(dir),
      kunosOfficial: official,
      version,
      published: Boolean(zipExists),
      sizeBytes: zipExists ? cached.sizeBytes : 0
    });
  }

  for (const carId of reqMods.cars) {
    const dir = await locateModDir('car', carId, contentRoots);
    const official = dir ? await detectOfficialKunosContent('car', carId, dir) : isKunosId(carId);
    const version = dir ? await readModVersion('car', dir) : '';
    const cached = manifest?.items?.find(x => x.kind === 'car' && x.id === carId && x.downloadable);
    const zipExists = cached?.zipFilename ? fssync.existsSync(path.join(cacheDir, serverId, cached.zipFilename)) : false;
    items.push({
      kind: 'car',
      id: carId,
      installed: Boolean(dir),
      kunosOfficial: official,
      version,
      published: Boolean(zipExists),
      sizeBytes: zipExists ? cached.sizeBytes : 0
    });
  }

  const publishedManifest = manifest && Array.isArray(manifest.items)
    ? {
        serverId,
        items: manifest.items.filter(it => {
          const onCurrentPreset = (it.kind === 'track' && it.id === reqMods.track) || (it.kind === 'car' && reqMods.cars.includes(it.id));
          return onCurrentPreset && it.downloadable && it.zipFilename && fssync.existsSync(path.join(cacheDir, serverId, it.zipFilename));
        })
      }
    : { serverId, items: [] };

  const formats = buildDistributionFormats(publishedManifest, publicSiteUrl);
  return {
    serverId,
    updatedAt: manifest?.updatedAt || null,
    items,
    cmDetails: inspectServerDetailsState(config, presetDir),
    cspContentIni: formats.cspContentIni,
    contentJson: formats.contentJson
  };
}

/**
 * Empaquette en archives ZIP tous les mods tiers (non-Kunos) du serveur `local1` ou `local2`,
 * écrit `data/cm-missing-content/<serverId>-manifest.json`, et optionnellement
 * dépose `cm_content/content.json` dans le dossier du préréglage CM si `writeCmContentJson` est vrai.
 */
async function publishServerMods({ serverRoot, contentRoots, cacheDir, serverId, publicSiteUrl, writeCmContentJson = false, backupRoot = '', publicRoot = '' }) {
  if (!['local1', 'local2'].includes(serverId)) throw new Error('Serveur inconnu.');
  if (writeCmContentJson && (typeof backupRoot !== 'string' || !path.isAbsolute(backupRoot))) throw new Error('Dossier de sauvegarde non configuré.');
  const { config } = await readFiles(serverRoot, serverId);
  const reqMods = readRequiredFromConfig(config);
  const serverCacheDir = path.join(cacheDir, serverId);
  await fs.mkdir(serverCacheDir, { recursive: true });

  const candidates = [];
  if (reqMods.track) candidates.push({ kind: 'track', id: reqMods.track });
  for (const carId of reqMods.cars) candidates.push({ kind: 'car', id: carId });

  const builtItems = [];
  const keepFiles = new Set();

  for (const cand of candidates) {
    const dir = await locateModDir(cand.kind, cand.id, contentRoots);
    if (!dir) {
      builtItems.push({ kind: cand.kind, id: cand.id, downloadable: false, reason: 'non installé' });
      continue;
    }
    const official = await detectOfficialKunosContent(cand.kind, cand.id, dir);
    if (official) {
      builtItems.push({ kind: cand.kind, id: cand.id, downloadable: false, reason: 'contenu officiel Kunos (exclu)' });
      continue;
    }
    const version = await readModVersion(cand.kind, dir);
    const zipFilename = `${cand.kind}-${cand.id}.zip`;
    const zipPath = path.join(serverCacheDir, zipFilename);
    const prefix = cand.kind === 'car' ? `content/cars/${cand.id}` : `content/tracks/${cand.id}`;
    let built;
    try {
      built = await buildModZip(dir, prefix, zipPath);
    } catch (e) {
      // Un mod trop lourd n'empêche pas de publier les autres : il est signalé
      // et doit être fourni aux pilotes par un autre moyen (lien externe).
      if (e.code !== 'MOD_TOO_LARGE' && e.code !== 'MOD_TOO_MANY_FILES') throw e;
      builtItems.push({ kind: cand.kind, id: cand.id, version, downloadable: false, tooLarge: true,
        reason: e.code === 'MOD_TOO_LARGE' ? 'trop volumineux (plus de 3 Gio)' : 'trop de fichiers' });
      continue;
    }
    keepFiles.add(zipFilename);
    builtItems.push({
      kind: cand.kind,
      id: cand.id,
      version,
      downloadable: true,
      zipFilename,
      sizeBytes: built.bytes,
      filesCount: built.files
    });
  }

  // Nettoyer les anciennes archives de ce serveur qui ne font plus partie du préréglage actif
  const existingFiles = await fs.readdir(serverCacheDir).catch(() => []);
  for (const f of existingFiles) {
    if (f.endsWith('.zip') && !keepFiles.has(f)) {
      await fs.rm(path.join(serverCacheDir, f), { force: true }).catch(() => {});
    }
  }

  const manifest = {
    serverId,
    updatedAt: new Date().toISOString(),
    items: builtItems
  };
  await writeManifest(cacheDir, serverId, manifest);

  const formats = buildDistributionFormats(manifest, publicSiteUrl);
  const presetName = serverId === 'local1' ? 'SERVER_00' : 'SERVER_01';
  const realServer = await fs.realpath(serverRoot);
  const presetDir = path.join(realServer, 'presets', presetName);
  let cmContentWritten = false;
  let cmContentBackup = null;
  if (writeCmContentJson) {
    // Un seul fichier, propre au préréglage : CM le lit dans le dossier du
    // préréglage qu'il lance. `server/cfg` est commun aux deux serveurs, il
    // n'y est plus rien écrit (sinon CM 2 écraserait le fichier de CM 1).
    const cmContentDir = path.join(presetDir, 'cm_content');
    const dirStat = await fs.lstat(cmContentDir).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    if (dirStat && (!dirStat.isDirectory() || dirStat.isSymbolicLink())) throw new Error('Dossier cm_content non sûr : vérifie-le dans Content Manager.');
    if (!dirStat) await fs.mkdir(cmContentDir);
    const targetJson = path.join(cmContentDir, 'content.json');
    cmContentBackup = await backupCmContentJson({ backupRoot, publicRoot, label: serverId, file: targetJson });
    const tmpJson = `${targetJson}.${crypto.randomUUID()}.tmp`;
    const body = JSON.stringify(formats.contentJson, null, 2);
    try {
      await fs.writeFile(tmpJson, body, { encoding: 'utf8', flag: 'wx' });
      await fs.rename(tmpJson, targetJson);
    } finally { await fs.rm(tmpJson, { force: true }).catch(() => {}); }
    if (await fs.readFile(targetJson, 'utf8') !== body) throw new Error('Vérification de cm_content/content.json après écriture échouée.');
    cmContentWritten = true;
  }

  return {
    serverId,
    updatedAt: manifest.updatedAt,
    items: builtItems,
    cmContentWritten,
    cmContentBackup: Boolean(cmContentBackup),
    cmDetails: inspectServerDetailsState(config, presetDir),
    cspContentIni: formats.cspContentIni,
    contentJson: formats.contentJson
  };
}

/**
 * Résout en toute sécurité le chemin d'une archive ZIP publique si et seulement si :
 * 1) `serverId`, `kind` et `id` sont valides ;
 * 2) le mod est listé comme `downloadable: true` dans le manifeste publié par l'admin ;
 * 3) le mod est toujours actif dans le `server_cfg.ini` courant de ce serveur !
 */
async function resolvePublishedModZip({ serverRoot, cacheDir, serverId, kind, id }) {
  if (!['local1', 'local2'].includes(serverId)) return null;
  if (!['car', 'track'].includes(kind) || !VALID_ID.test(id)) return null;
  if (isKunosId(id) || (kind === 'track' && KUNOS_BASE_TRACKS.has(id.toLowerCase()))) return null;

  const manifest = await readManifest(cacheDir, serverId);
  if (!manifest || !Array.isArray(manifest.items)) return null;
  const entry = manifest.items.find(x => x.kind === kind && x.id === id && x.downloadable && x.zipFilename);
  if (!entry) return null;

  // Vérifier que ce mod est bien actif sur le préréglage courant du serveur
  try {
    const { config } = await readFiles(serverRoot, serverId);
    const active = readRequiredFromConfig(config);
    const isActive = kind === 'track' ? active.track === id : active.cars.includes(id);
    if (!isActive) return null;
  } catch (_) {
    return null;
  }

  const expectedName = `${kind}-${id}.zip`;
  if (entry.zipFilename !== expectedName) return null;
  const fullPath = path.join(cacheDir, serverId, expectedName);
  try {
    const st = await fs.lstat(fullPath);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    return { path: fullPath, size: st.size, filename: `${id}.zip` };
  } catch (_) {
    return null;
  }
}

/**
 * Vide toutes les archives ZIP et le manifeste publiés pour `serverId` (ou pour les
 * deux serveurs si `serverId === 'all'`), et supprime optionnellement `cm_content/content.json`.
 * Ne touche JAMAIS aux dossiers `content/cars` ou `content/tracks` d'Assetto Corsa.
 */
async function clearPublishedServerMods({ serverRoot, cacheDir, serverId = 'all', removeCmContentJson = false, backupRoot = '', publicRoot = '' }) {
  const targets = serverId === 'all' ? ['local1', 'local2'] : (['local1', 'local2'].includes(serverId) ? [serverId] : []);
  if (!targets.length) throw new Error('Serveur inconnu.');
  // Fichiers content.json à retirer : sauvegardés tous avant la première suppression.
  const cmJsonTargets = [];
  if (removeCmContentJson) {
    if (typeof backupRoot !== 'string' || !path.isAbsolute(backupRoot)) throw new Error('Dossier de sauvegarde non configuré.');
    if (!serverRoot || !path.isAbsolute(serverRoot)) throw new Error('Lecture des serveurs non configurée.');
    const realServer = await fs.realpath(serverRoot);
    for (const sid of targets) {
      cmJsonTargets.push({ label: sid, file: path.join(realServer, 'presets', sid === 'local1' ? 'SERVER_00' : 'SERVER_01', 'cm_content', 'content.json') });
    }
    // Ancien fichier commun écrit par les versions précédentes : retiré seulement pour les deux serveurs.
    if (serverId === 'all') cmJsonTargets.push({ label: 'cfg', file: path.join(realServer, 'cfg', 'cm_content', 'content.json') });
    for (const item of cmJsonTargets) item.backup = await backupCmContentJson({ backupRoot, publicRoot, label: item.label, file: item.file });
  }

  let deletedFiles = 0;
  let freedBytes = 0;
  let cmJsonRemoved = 0;

  for (const sid of targets) {
    const serverCacheDir = path.join(cacheDir, sid);
    const entries = await fs.readdir(serverCacheDir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (!ent.isFile() || ent.isSymbolicLink()) continue;
      const full = path.join(serverCacheDir, ent.name);
      const st = await fs.lstat(full).catch(() => null);
      if (st) freedBytes += st.size;
      await fs.rm(full, { force: true }).catch(() => {});
      deletedFiles++;
    }
    await fs.rm(serverCacheDir, { recursive: true, force: true }).catch(() => {});
    const manifestFile = path.join(cacheDir, `${sid}-manifest.json`);
    if (fssync.existsSync(manifestFile)) {
      await fs.rm(manifestFile, { force: true }).catch(() => {});
      deletedFiles++;
    }
  }
  for (const item of cmJsonTargets) {
    if (!item.backup) continue; // rien à supprimer
    await fs.rm(item.file, { force: true });
    cmJsonRemoved++;
  }

  return { ok: true, clearedServers: targets, deletedFiles, freedBytes, cmJsonRemoved };
}

module.exports = {
  buildModZip,
  detectOfficialKunosContent,
  locateModDir,
  readModVersion,
  inspectServerMods,
  publishServerMods,
  clearPublishedServerMods,
  resolvePublishedModZip,
  defaultCacheDir,
  buildDistributionFormats
};
