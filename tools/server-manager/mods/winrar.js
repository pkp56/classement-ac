'use strict';
// Archives .rar, .7z et gros .zip : extraites par le WinRAR installé sur le PC
// serveur. WinRAR décompresse dans un dossier neuf et caché ; le site contrôle
// ensuite tout ce qui est sorti (liens, noms, nombre, taille) avant de s'en servir.
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { LIMITS, normalizeEntryName } = require('./archive');

// Avant 7.23, une archive piégée peut écrire hors du dossier choisi (failles
// corrigées en 7.12, 7.13 et 7.23). WinRAR ne se met pas à jour tout seul.
const MIN_VERSION = [7, 23];
const TIMEOUT_MS = 15 * 60 * 1000;
const FREE_MARGIN = 2 * 1024 ** 3;
const MAGIC = { '.rar': Buffer.from('Rar!\x1a\x07', 'latin1'), '.7z': Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]), '.zip': Buffer.from('PK\x03\x04', 'latin1') };

/** Le début du fichier correspond-il à son extension ? WinRAR, lui, ne s'y fie pas. */
const magicMatches = (name, head) => {
  const magic = MAGIC[path.extname(name).toLowerCase()];
  return !!magic && head.length >= magic.length && head.subarray(0, magic.length).equals(magic);
};

function fileVersion(exe) {
  return new Promise((ok, ko) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$v=(Get-Item -LiteralPath $env:GDSP_WINRAR_EXE).VersionInfo; "$($v.FileMajorPart).$($v.FileMinorPart)"'],
  { env: { ...process.env, GDSP_WINRAR_EXE: exe }, windowsHide: true, timeout: 20000 }, (e, out) => (e ? ko(e) : ok(String(out).trim()))));
}

let cache = { key: '', tool: null };
/** { ready, version, winrar, unrar } ou { ready:false, reason } à afficher. */
async function findWinRar({ env = process.env, platform = process.platform, version = fileVersion } = {}) {
  if (platform !== 'win32') return { ready: false, reason: 'WinRAR n’est utilisé que sur le PC Windows des serveurs.' };
  const dirs = [env.GDSP_WINRAR_DIR, ...[env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean).map(d => path.join(d, 'WinRAR'))].filter(d => d && path.isAbsolute(d));
  for (const dir of dirs) {
    const winrar = path.join(dir, 'WinRAR.exe'), unrar = path.join(dir, 'UnRAR.exe');
    const stats = await Promise.all([winrar, unrar].map(f => fs.stat(f).catch(() => null)));
    if (!stats.every(s => s && s.isFile())) continue;
    const key = [winrar, ...stats.map(s => s.mtimeMs + ':' + s.size)].join('|');
    if (cache.key === key) return cache.tool;
    const text = await version(winrar).catch(() => ''), m = /^(\d+)\.(\d+)$/.exec(text);
    if (!m) return { ready: false, reason: 'Version de WinRAR illisible sur le PC serveur.' };
    const [major, minor] = [Number(m[1]), Number(m[2])], shown = major + '.' + String(minor).padStart(2, '0');
    const recent = major > MIN_VERSION[0] || (major === MIN_VERSION[0] && minor >= MIN_VERSION[1]);
    const tool = recent ? { ready: true, version: shown, winrar, unrar }
      : { ready: false, version: shown, reason: 'WinRAR ' + shown + ' est trop ancien : il a une faille de sécurité connue. Installe la dernière version (7.23 au minimum) sur le PC serveur.' };
    cache = { key, tool };
    return tool;
  }
  return { ready: false, reason: 'WinRAR est introuvable sur le PC serveur.' };
}

/** Lance l'extraction. UnRAR (console) pour les .rar, WinRAR en arrière-plan pour le reste. */
function command(tool, file, dest) {
  const common = ['x', '-cfg-', '-inul', '-y', '-p-', '-o+'];
  const paths = ['--', file, dest.replace(/[\\/]*$/, '') + path.sep];
  return path.extname(file).toLowerCase() === '.rar' ? [tool.unrar, [...common, '-ol-', ...paths]] : [tool.winrar, [...common, '-ibck', ...paths]];
}
function runTool(exe, args, signal) {
  return new Promise((ok, ko) => {
    const child = spawn(exe, args, { windowsHide: true, stdio: 'ignore', signal });
    child.once('error', ko); child.once('close', ok);
  });
}

/** Parcourt ce qui est sorti de l'archive ; `strict` refuse liens et noms ambigus. */
async function measure(root, bounds, strict) {
  let bytes = 0, entries = 0;
  const walk = async (dir, rel) => {
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name), name = rel ? rel + '/' + item.name : item.name;
      if (strict) normalizeEntryName(name);
      if (item.isDirectory()) { await walk(full, name); continue; }
      const stat = await fs.lstat(full).catch(e => { if (strict) throw e; return null; });
      if (!stat) continue;
      if (!stat.isFile() || (strict && stat.nlink > 1)) throw new Error('Archive refusée : lien dans l’archive « ' + name + ' ».');
      bytes += stat.size; entries++;
      if (entries > bounds.maxEntries) throw new Error('Archive refusée : trop de fichiers (maximum ' + bounds.maxEntries + ').');
      if (stat.size > bounds.maxEntryBytes || bytes > bounds.maxTotalBytes) throw new Error('Archive refusée : contenu décompressé trop volumineux.');
    }
  };
  await walk(root, '');
  return { bytes, entries };
}

/** Même contrat que archive.extractZip : `dest` ne doit pas exister, et disparaît en cas d'échec. */
async function extractWithWinRar({ file, dest, tool, limits = {}, run = runTool, freeBytes, pollMs = 2000, timeoutMs = TIMEOUT_MS }) {
  const bounds = { ...LIMITS, ...limits };
  if (!tool || !tool.ready) throw new Error(tool && tool.reason || 'WinRAR est introuvable sur le PC serveur.');
  const free = freeBytes || (async dir => { const s = await fs.statfs(dir); return s.bavail * s.bsize; });
  const stat = await fs.lstat(file);
  if (!stat.isFile()) throw new Error('Extraction refusée : fichier d’archive non sûr.');
  if (stat.size > bounds.maxArchiveBytes) throw new Error('Archive refusée : archive trop volumineuse.');
  const handle = await fs.open(file, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(8), 0, 8, 0);
    if (!magicMatches(file, buffer.subarray(0, bytesRead))) throw new Error('Archive refusée : le contenu ne correspond pas à l’extension ' + path.extname(file).toLowerCase() + '.');
  } finally { await handle.close(); }

  await fs.mkdir(dest);
  const stop = new AbortController();
  let failure = null, watching = true;
  const abort = e => { failure = failure || e; stop.abort(); };
  const timer = setTimeout(() => abort(new Error('Extraction arrêtée : WinRAR n’a pas fini en ' + Math.round(timeoutMs / 60000) + ' min.')), timeoutMs);
  // Une archive piégée peut gonfler sans fin : on surveille pendant l'extraction.
  const watch = (async () => {
    while (watching) {
      await new Promise(ok => setTimeout(ok, pollMs));
      if (!watching) return;
      try {
        await measure(dest, bounds, false);
        if (await free(dest) < FREE_MARGIN) throw new Error('Extraction arrêtée : plus assez de place sur le disque du PC serveur.');
      } catch (e) { if (!e.code) return abort(e); }
    }
  })();
  try {
    const [exe, args] = command(tool, file, dest);
    const code = await run(exe, args, stop.signal).catch(e => { throw failure || new Error('WinRAR n’a pas pu être lancé.', { cause: e }); });
    if (failure) throw failure;
    if (code === 11) throw new Error('Archive refusée : elle est protégée par un mot de passe.');
    if (code !== 0) throw new Error('WinRAR n’a pas pu extraire cette archive (code ' + code + ') : fichier abîmé, en plusieurs parties ou protégé par un mot de passe.');
    const result = await measure(dest, bounds, true);
    if (!result.entries) throw new Error('Archive refusée : aucune entrée à extraire (archive vide).');
    return result;
  } catch (e) {
    await fs.rm(dest, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
    throw e;
  } finally {
    watching = false; clearTimeout(timer);
  }
}

module.exports = { findWinRar, extractWithWinRar, magicMatches, command, MIN_VERSION };
