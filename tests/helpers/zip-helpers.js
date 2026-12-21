'use strict';
// Fabrique de fichiers ZIP pour les tests. Elle sert à forger volontairement
// des archives malveillantes (chemins absolus, `..`, liens symboliques,
// entrées chiffrées, CRC faux) que l'extracteur doit refuser.
// Aucune dépendance : on écrit les en-têtes à la main.

const zlib = require('node:zlib');

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buffer[i]) & 0xFF];
  return (crc ^ -1) >>> 0;
}

// Modes Unix utiles pour les tests (le champ « external attributes »).
const MODE = Object.freeze({
  FILE: 0o100644,
  DIR: 0o040755,
  SYMLINK: 0o120777
});

/**
 * Construit une archive ZIP en mémoire.
 * Chaque entrée : { name, data, method, mode, flags, crc, uncompressedSize, ... }
 * Toutes les valeurs peuvent être forcées pour simuler une archive corrompue.
 */
function makeZip(entries, options = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '', 'utf8');
    const method = entry.method === undefined ? 8 : entry.method; // 8 = deflate, 0 = store
    const compressed = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const payload = entry.payload !== undefined ? entry.payload : compressed;
    const crc = entry.crc !== undefined ? entry.crc : crc32(raw);
    const uncompressedSize = entry.uncompressedSize !== undefined ? entry.uncompressedSize : raw.length;
    const compressedSize = entry.compressedSize !== undefined ? entry.compressedSize : payload.length;
    // 0x0300 = fabriqué sous Unix, ce qui rend le mode externe interprétable.
    const versionMadeBy = entry.versionMadeBy || 0x031E;
    const mode = entry.mode !== undefined ? entry.mode : (entry.name.endsWith('/') ? MODE.DIR : MODE.FILE);
    const flags = entry.flags || 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressedSize, 18);
    local.writeUInt32LE(uncompressedSize, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(versionMadeBy, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressedSize, 20);
    central.writeUInt32LE(uncompressedSize, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + payload.length;
  }

  const localPart = Buffer.concat(locals);
  const centralPart = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  const count = options.entryCount !== undefined ? options.entryCount : entries.length;
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(options.centralSize !== undefined ? options.centralSize : centralPart.length, 12);
  eocd.writeUInt32LE(options.centralOffset !== undefined ? options.centralOffset : localPart.length, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([localPart, centralPart, eocd]);
}

/** Archive minimale valide contenant une voiture AC installable. */
function carZip(id = 'ks_mod_car', extra = []) {
  return makeZip([
    { name: `cars/${id}/ui/ui_car.json`, data: '{"name":"Mod"}' },
    { name: `cars/${id}/data.acd`, data: 'acd-binaire' },
    { name: `cars/${id}/skins/gdsp_01/skins.dds`, data: 'dds' },
    ...extra
  ]);
}

module.exports = { makeZip, carZip, crc32, MODE };
