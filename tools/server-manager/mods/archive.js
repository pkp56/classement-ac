'use strict';
// Repris du GDSP Race Manager. Extraction d'archives ZIP déposées dans imports/, sans aucune dépendance.
// Le format est lu à la main : répertoire central, en-têtes locaux, inflate
// natif de node:zlib. Tout ce qui est ambigu ou dangereux est refusé, jamais
// réparé : chemin absolu, remontée par `..`, lien symbolique, entrée chiffrée,
// doublon de nom, compression inconnue, CRC faux, ZIP64, ou dépassement des
// limites de taille et de nombre de fichiers.
//
// Rien n'est écrit avant que l'archive entière ait été validée, et un échec en
// cours d'écriture supprime le dossier de destination : aucun fichier à moitié
// extrait ne subsiste.

const fs = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;
const ZIP64_SENTINEL = 0xFFFFFFFF;

const LIMITS = Object.freeze({
  maxArchiveBytes: 3 * 1024 ** 3,    // 3 Gio, comme la publication des mods (ZIP32 plafonne à 4 Gio)
  maxTotalBytes: 8 * 1024 ** 3,      // 8 Gio décompressés au total
  maxEntryBytes: 2 * 1024 ** 3,      // 2 Gio par fichier
  maxEntries: 20000,                 // nombre de fichiers plafonné
  maxRatio: 200,                     // ratio décompression/compression suspect
  ratioMinBytes: 64 * 1024 * 1024    // seuil avant de parler de bombe
});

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

function refuse(message) {
  return new Error(message);
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const CONTROL = /[\u0000-\u001F\u007F]/;

/**
 * Valide un nom d'entrée et renvoie sa forme normalisée (segments joints par /).
 * Refuse tout ce qui pourrait sortir du dossier ou désigner autre chose sous
 * Windows. Les segments « . » sont retirés, les « .. » interdits.
 */
function normalizeEntryName(raw) {
  if (typeof raw !== 'string' || !raw.length) throw refuse('Archive refusée : nom de fichier vide.');
  if (raw.includes('\\')) throw refuse('Archive refusée : chemin avec antislash « ' + raw + ' ».');
  if (raw.includes('\uFFFD')) throw refuse('Archive refusée : nom de fichier invalide (encodage) « ' + raw + ' ».');
  const isDir = raw.endsWith('/');
  const body = isDir ? raw.slice(0, -1) : raw;
  if (!body.length) throw refuse('Archive refusée : nom de fichier vide.');
  if (body.startsWith('/')) throw refuse('Archive refusée : chemin absolu « ' + raw + ' ».');
  if (/^[a-zA-Z]:/.test(body)) throw refuse('Archive refusée : chemin absolu avec lecteur « ' + raw + ' ».');

  for (const part of body.split('/')) {
    if (part === '') throw refuse('Archive refusée : segment vide dans « ' + raw + ' ».');
    if (part === '.') continue;
    if (part === '..') throw refuse('Archive refusée : chemin remontant « ' + raw + ' ».');
    if (CONTROL.test(part)) throw refuse('Archive refusée : caractère de contrôle dans le nom « ' + raw + ' ».');
    if (part.includes(':')) throw refuse('Archive refusée : nom ambigu avec deux-points « ' + raw + ' ».');
    if (/[. ]$/.test(part)) throw refuse('Archive refusée : nom ambigu terminé par un point ou une espace « ' + raw + ' ».');
    if (RESERVED.test(part)) throw refuse('Archive refusée : nom ambigu réservé par Windows « ' + raw + ' ».');
    if (Buffer.byteLength(part, 'utf8') > 255) throw refuse('Archive refusée : nom de fichier trop long « ' + raw + ' ».');
  }
  const joined = body.split('/').filter(p => p !== '.').join('/');
  return { name: joined, raw, dir: isDir };
}

/** Repère la fin du répertoire central (dernier bloc de 22 octets + commentaire). */
function findEnd(buffer) {
  const minimum = Math.max(0, buffer.length - 22 - 0xFFFF);
  for (let offset = buffer.length - 22; offset >= minimum; offset--) {
    if (buffer.readUInt32LE(offset) !== SIG_EOCD) continue;
    const commentLength = buffer.readUInt16LE(offset + 20);
    if (offset + 22 + commentLength !== buffer.length) continue;
    return offset;
  }
  throw refuse('Archive illisible : structure ZIP invalide (fin de répertoire central absente).');
}

function readUInt64AsNumber(buffer, offset, label) {
  const value = buffer.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw refuse('Archive refusée : ' + label + ' hors limites.');
  return Number(value);
}

/**
 * Lit le répertoire central et renvoie les entrées validées, sans rien écrire.
 * Toutes les limites et tous les refus de sécurité sont appliqués ici.
 */
function readEntries(buffer, limits = {}) {
  const bounds = { ...LIMITS, ...limits };
  const eocd = findEnd(buffer);
  let count = buffer.readUInt16LE(eocd + 10);
  let centralSize = buffer.readUInt32LE(eocd + 12);
  let centralOffset = buffer.readUInt32LE(eocd + 16);

  if (centralOffset === ZIP64_SENTINEL || centralSize === ZIP64_SENTINEL || count === 0xFFFF) {
    throw refuse('Archive refusée : archive ZIP64 non prise en charge, à découper en plusieurs archives.');
  }
  if (!count) throw refuse('Archive refusée : aucune entrée à extraire (archive vide).');
  if (count > bounds.maxEntries) {
    throw refuse('Archive refusée : trop de fichiers (' + count + ', maximum ' + bounds.maxEntries + ').');
  }
  if (centralOffset + centralSize > buffer.length || centralSize < count * 46) {
    throw refuse('Archive illisible : répertoire central incohérent.');
  }

  const entries = [];
  const seen = new Set();
  let cursor = centralOffset;
  let total = 0;

  for (let index = 0; index < count; index++) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== SIG_CENTRAL) {
      throw refuse('Archive illisible : répertoire central incohérent (entrée ' + (index + 1) + ').');
    }
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const externalAttributes = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const nameEnd = cursor + 46 + nameLength;
    if (nameEnd > buffer.length) throw refuse('Archive illisible : nom d’entrée hors limites.');

    const rawName = buffer.subarray(cursor + 46, nameEnd).toString('utf8');
    cursor = nameEnd + extraLength + commentLength;

    const { name, dir, raw } = normalizeEntryName(rawName);
    const key = name.toLowerCase();
    if (seen.has(key)) throw refuse('Archive refusée : entrée en double « ' + name + ' ».');
    seen.add(key);

    if (flags & 0x0001) throw refuse('Archive refusée : entrée chiffrée « ' + name + ' ».');
    const type = (externalAttributes >>> 16) & S_IFMT;
    if (type === S_IFLNK) throw refuse('Archive refusée : lien symbolique « ' + name + ' ».');
    if (!dir && method !== 0 && method !== 8) {
      throw refuse('Archive refusée : compression non prise en charge « ' + name + ' » (méthode ' + method + ').');
    }
    if (compressedSize === ZIP64_SENTINEL || uncompressedSize === ZIP64_SENTINEL || localOffset === ZIP64_SENTINEL) {
      throw refuse('Archive refusée : archive ZIP64 non prise en charge, à découper en plusieurs archives.');
    }
    if (!dir && uncompressedSize > bounds.maxEntryBytes) {
      throw refuse('Archive refusée : taille annoncée trop importante pour « ' + name + ' ».');
    }
    if (!dir && compressedSize > bounds.maxArchiveBytes) {
      throw refuse('Archive refusée : entrée comprimée trop volumineuse pour « ' + name + ' ».');
    }
    if (!dir && uncompressedSize > bounds.ratioMinBytes && compressedSize > 0 &&
        uncompressedSize / compressedSize > bounds.maxRatio) {
      throw refuse('Archive refusée : ratio de compression suspect pour « ' + name + ' » (bombe zip ?).');
    }
    total += uncompressedSize;
    if (total > bounds.maxTotalBytes) {
      throw refuse('Archive refusée : taille décompressée totale au-delà de la limite (' + bounds.maxTotalBytes + ' octets).');
    }

    entries.push({ name, raw, dir, flags, method, crc, compressedSize, uncompressedSize, localOffset });
  }

  return { entries, total, centralOffset, count };
}

/** Extrait le contenu d'une entrée après vérification de l'en-tête local. */
function entryData(buffer, entry, centralOffset) {
  const at = entry.localOffset;
  if (at + 30 > buffer.length || buffer.readUInt32LE(at) !== SIG_LOCAL) {
    throw refuse('Archive illisible : en-tête local absent pour « ' + entry.name + ' ».');
  }
  const localMethod = buffer.readUInt16LE(at + 8);
  const nameLength = buffer.readUInt16LE(at + 26);
  const extraLength = buffer.readUInt16LE(at + 28);
  const nameEnd = at + 30 + nameLength;
  if (nameEnd > buffer.length) throw refuse('Archive illisible : en-tête local tronqué pour « ' + entry.name + ' ».');
  const localName = buffer.subarray(at + 30, nameEnd).toString('utf8');
  // Comparaison sur le nom BRUT des deux en-têtes : la normalisation (retrait
  // des « ./ ») ne doit pas créer de divergence entre local et central.
  if (localName !== entry.raw) {
    throw refuse('Archive refusée : en-tête local incohérent pour « ' + entry.name + ' ».');
  }
  if (localMethod !== entry.method) {
    throw refuse('Archive refusée : méthode incohérente entre les en-têtes pour « ' + entry.name + ' ».');
  }
  const start = nameEnd + extraLength;
  const end = start + entry.compressedSize;
  if (end > buffer.length || end > centralOffset) {
    throw refuse('Archive illisible : données hors limites pour « ' + entry.name + ' ».');
  }
  const payload = buffer.subarray(start, end);

  let data;
  if (entry.method === 0) {
    if (payload.length !== entry.uncompressedSize) {
      throw refuse('Archive refusée : tailles incohérentes pour « ' + entry.name + ' ».');
    }
    data = payload;
  } else {
    try {
      data = zlib.inflateRawSync(payload, { maxOutputLength: Math.max(1, entry.uncompressedSize) });
    } catch {
      throw refuse('Archive refusée : flux compressé invalide pour « ' + entry.name + ' ».');
    }
  }
  if (data.length !== entry.uncompressedSize) {
    throw refuse('Archive refusée : taille décompressée inattendue pour « ' + entry.name + ' ».');
  }
  if (crc32(data) !== entry.crc) {
    throw refuse('Archive refusée : CRC invalide pour « ' + entry.name + ' ».');
  }
  return data;
}

/**
 * Extrait une archive ZIP dans `dest`, qui ne doit pas exister.
 * Toutes les vérifications ont lieu avant la première écriture ; en cas
 * d'échec pendant l'écriture, `dest` est supprimé.
 */
async function extractZip({ file, dest, limits = {} }) {
  const bounds = { ...LIMITS, ...limits };
  if (typeof file !== 'string' || typeof dest !== 'string' || !path.isAbsolute(file) || !path.isAbsolute(dest)) {
    throw refuse('Extraction refusée : chemins invalides.');
  }
  if (path.extname(file).toLowerCase() !== '.zip') {
    throw refuse('Extraction refusée : seules les archives .zip sont prises en charge sans dépendance externe.');
  }

  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw refuse('Extraction refusée : fichier d’archive non sûr.');
  if (stat.size > bounds.maxArchiveBytes) {
    throw refuse('Archive refusée : archive trop volumineuse (' + stat.size + ' octets, maximum ' + bounds.maxArchiveBytes + ').');
  }

  const existing = await fs.lstat(dest).catch(() => null);
  if (existing) throw refuse('Extraction refusée : le dossier de destination existe déjà.');

  const buffer = await fs.readFile(file);
  const { entries, total, centralOffset } = readEntries(buffer, bounds);

  // Les données sont décompressées et vérifiées une première fois en mémoire,
  // avant tout accès disque : une archive corrompue n'écrit rien du tout.
  const prepared = [];
  for (const entry of entries) {
    if (entry.dir) continue;
    prepared.push({ name: entry.name, data: entryData(buffer, entry, centralOffset) });
  }

  const root = path.resolve(dest);
  await fs.mkdir(root, { recursive: true });
  try {
    for (const entry of entries) {
      const target = path.join(root, entry.name);
      const relative = path.relative(root, target);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        throw refuse('Archive refusée : sortie du dossier d’extraction pour « ' + entry.name + ' ».');
      }
      if (entry.dir) { await fs.mkdir(target, { recursive: true }); }
    }
    for (const item of prepared) {
      const target = path.join(root, item.name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, item.data, { flag: 'wx', mode: 0o644 });
    }
  } catch (error) {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  return {
    entries: entries.filter(e => !e.dir).length,
    bytes: total,
    files: entries.map(e => e.name)
  };
}

/** Vrai si le nom de fichier désigne une archive que nous savons ouvrir. */
function isZip(name) {
  return typeof name === 'string' && path.extname(name).toLowerCase() === '.zip';
}

/** Refus explicite et lisible pour les formats non pris en charge. */
function unsupportedArchive(name) {
  if (typeof name === 'string' && /\.(7z|rar|tar|gz|bz2|xz)$/i.test(name)) {
    return new Error('Archive ' + path.extname(name).toLowerCase() + ' non prise en charge sans dépendance externe : convertis-la en .zip.');
  }
  return new Error('Archive non prise en charge : seules les archives .zip sont acceptées.');
}

module.exports = {
  extractZip, readEntries, normalizeEntryName, crc32, isZip, unsupportedArchive,
  LIMITS, SIG_LOCAL, SIG_CENTRAL, SIG_EOCD
};
