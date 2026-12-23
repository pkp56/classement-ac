'use strict';
// Empaquetage des mods partagés aux pilotes (page /mods/<événement>).
// - Aucun contenu Kunos officiel (`ks_*` ou auteur Kunos Simulazioni) n'est empaqueté :
//   l'appelant (race-control-engine/mod-share.js) écarte ce que détecte
//   detectOfficialKunosContent.
// - Aucun lien symbolique ou jonction n'est traversé dans un dossier de mod.

const fs = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { isKunosId, parseLenientJson } = require('../../lib/local-mods');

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

module.exports = {
  buildModZip,
  detectOfficialKunosContent,
  locateModDir,
  readModVersion
};
