'use strict';
// Repris du GDSP Race Manager. Dépôt d'un mod (dossier ou archive .zip) dans le
// dossier d'imports, validation, puis installation dans le contenu AC.
// Aucun téléchargement réseau : le mod est déposé dans un dossier d'import,
// puis validé (structure réelle d'un mod AC) avant d'être déplacé dans content.

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const archive = require('./archive');
const { extractWithWinRar } = require('./winrar');

// Identifiant de mod AC : lettres, chiffres, _ - et points (ex. `rss_formula_hybrid_2023.x`),
// sans point en tête ni en fin (Windows) et sans `..`.
const VALID_ID = /^(?!\.)(?!.*\.\.)[a-zA-Z0-9_.-]{1,120}(?<!\.)$/;
// Dossier d'import (nom tiré de l'archive) : volontairement plus strict.
const VALID_FOLDER = /^[a-zA-Z0-9_-]{1,120}$/;
// Nom d'archive accepté dans imports/ : volontairement strict, pas d'espace,
// pas de point en tête (fichiers cachés), extension connue en dernier.
const VALID_ARCHIVE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}\.(?:zip|rar|7z)$/i;
const NEEDS_WINRAR = /\.(?:rar|7z)$/i;
// Le lecteur ZIP intégré charge l'archive en mémoire, et Node ne lit pas plus de
// 2 Gio d'un coup : les gros .zip passent par WinRAR quand il est là.
const BIG_ZIP = 1024 ** 3, MAX_BUILTIN_ZIP = 2 * 1024 ** 3 - 1;

async function dirs(parent, valid = VALID_ID) {
  let items;
  try { items = await fs.readdir(parent, { withFileTypes: true }); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return items.filter(e => e.isDirectory() && !e.isSymbolicLink() && valid.test(e.name)).map(e => e.name).sort();
}
// Déplacement d'un dossier, y compris vers un autre disque (copie puis suppression).
// Déplacement d'un dossier, y compris vers un autre disque (jonction Windows
// de `content` ou sauvegardes ailleurs) : copie puis suppression de la source.
// Une copie interrompue est retirée et la source reste intacte.
async function moveDir(source, target) {
  try { await fs.rename(source, target); }
  catch (error) {
    if (error.code !== 'EXDEV') throw error;
    if (await fs.lstat(target).catch(() => null)) throw new Error('Le dossier cible existe déjà : déplacement refusé');
    try {
      await fs.cp(source, target, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    } catch (copyError) {
      await fs.rm(target, { recursive: true, force: true }).catch(() => {});
      throw copyError;
    }
    try { await fs.rm(source, { recursive: true, force: true }); }
    catch (rmError) {
      // La copie est complète mais la source n'a pu être effacée : on garde
      // les deux plutôt que de risquer de perdre l'une ou l'autre.
      const partial = new Error('Déplacement incomplet : la copie est faite mais l’ancien dossier n’a pas pu être effacé');
      partial.code = 'MOVE_PARTIAL';
      partial.cause = rmError;
      throw partial;
    }
  }
}

async function sizeOf(dir) {
  let total = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await sizeOf(full);
    else if (entry.isFile()) total += (await fs.lstat(full)).size;
  }
  return total;
}

/**
 * Analyse un dossier déposé dans imports/ et devine ce qu'il contient.
 * On ne devine QUE la structure standard d'un mod AC :
 *   cars/<id>/ui/ui_car.json | data.acd | *.kn5
 *   tracks/<id>/models_*.ini | *.kn5 | data/
 */
async function inspectBase(base, label) {
  const found = [];

  async function looksLikeCar(dir) {
    const names = await fs.readdir(dir).catch(() => []);
    return names.includes('data.acd') || names.some(n => n.toLowerCase().endsWith('.kn5')) ||
      (await fs.readdir(path.join(dir, 'ui')).catch(() => [])).some(n => n === 'ui_car.json');
  }
  async function looksLikeTrack(dir) {
    const names = await fs.readdir(dir).catch(() => []);
    return names.some(n => /^models_[a-zA-Z0-9_-]+\.ini$/i.test(n)) || names.includes('data');
  }

  // Cas 1 : dossier structuré `cars/x` ou `tracks/x`.
  for (const kind of ['cars', 'tracks']) {
    for (const id of await dirs(path.join(base, kind))) {
      const dir = path.join(base, kind, id);
      const valid = kind === 'cars' ? await looksLikeCar(dir) : await looksLikeTrack(dir);
      found.push({ kind, id, source: path.join(kind, id), valid });
    }
  }
  // Cas 2 : le dossier EST le mod (déposé à la racine de l'import).
  if (!found.length) {
    const names = await fs.readdir(base).catch(() => []);
    if (names.length) {
      if (await looksLikeCar(base)) found.push({ kind: 'cars', id: label, source: '', valid: true });
      else if (await looksLikeTrack(base)) found.push({ kind: 'tracks', id: label, source: '', valid: true });
    }
  }
  const totalBytes = await sizeOf(base).catch(() => 0);
  return { folder: label, items: found, totalBytes, installable: found.length > 0 && found.every(f => f.valid) };
}

/** Contrôle du dossier déposé, puis analyse de sa structure. */
async function inspectImport(importRoot, folder) {
  if (!VALID_FOLDER.test(String(folder || ''))) throw new Error('Dossier d’import invalide');
  const stat = await fs.lstat(path.join(importRoot, folder));
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Dossier d’import non sûr');
  return inspectBase(path.join(importRoot, folder), folder);
}

async function listImports(importRoot) {
  const out = [];
  for (const folder of await dirs(importRoot, VALID_FOLDER)) {
    try { out.push(await inspectImport(importRoot, folder)); }
    catch (error) { out.push({ folder, items: [], totalBytes: 0, installable: false, error: error.message }); }
  }
  return out;
}

/** Ajoute `installed` à chaque élément déjà présent dans content/. */
async function markInstalled(imports, contentRoot) {
  for (const item of imports.flatMap(i => i.items)) {
    item.installed = !!(path.isAbsolute(String(contentRoot || '')) && await fs.lstat(path.join(contentRoot, item.kind, item.id)).catch(() => null));
  }
  return imports;
}

/**
 * Installe un import validé dans content/. Un élément déjà présent est refusé :
 * la mise à jour d'un mod existant passe par une suppression explicite.
 */
async function install({ importRoot, contentRoot, folder, kind, id, existingBackup }) {
  const inspection = await inspectImport(importRoot, folder);
  const item = inspection.items.find(i => i.kind === kind && i.id === id);
  if (!item) throw new Error('Élément à installer introuvable dans cet import');
  if (!item.valid) throw new Error('Structure de mod invalide : installation refusée');

  const root = await fs.realpath(contentRoot);
  const targetRoot = path.join(root, kind);
  const target = path.join(targetRoot, id);
  const rel = path.relative(targetRoot, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Chemin d’installation refusé');

  const exists = await fs.lstat(target).catch(() => null);
  if (exists) {
    if (typeof existingBackup !== 'function') throw new Error('Un élément de ce nom est déjà installé');
    await existingBackup({ kind, id, target });
  }

  const source = path.join(importRoot, folder, item.source);
  await fs.mkdir(targetRoot, { recursive: true });
  const staging = path.join(targetRoot, `.gdsp-${crypto.randomUUID()}`);
  await moveDir(source, staging);
  try {
    await fs.rename(staging, target);
  } catch (error) {
    await moveDir(staging, source).catch(() => {});
    throw error;
  }
  return { kind, id, installedAt: new Date().toISOString() };
}

/** Liste les archives déposées dans imports/, avec leur support. `winrar` : résultat de findWinRar(). */
async function listArchives(importRoot, winrar = null) {
  let items;
  try { items = await fs.readdir(importRoot, { withFileTypes: true }); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const out = [];
  for (const item of items) {
    if (!item.isFile() || item.isSymbolicLink()) continue;
    const external = NEEDS_WINRAR.test(item.name);
    const supported = archive.isZip(item.name) || (external && !!winrar && winrar.ready);
    const other = /\.(7z|rar|tar|gz|bz2|xz)$/i.test(item.name);
    if (!supported && !other) continue;
    const info = await fs.lstat(path.join(importRoot, item.name));
    out.push({
      file: item.name,
      size: info.size,
      supported,
      ...(external && !supported ? { reason: winrar && winrar.reason || 'WinRAR est introuvable sur le PC serveur.' } : {}),
      target: supported ? path.basename(item.name, path.extname(item.name)) : null
    });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

/**
 * Certaines archives contiennent un unique dossier d'enveloppe (`mon-mod/cars/…`).
 * On accepte de le traverser, mais seulement s'il contient la structure AC :
 * sinon la validation échoit et rien n'est déplacé.
 */
async function modBase(dir) {
  const items = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const hasKind = items.some(e => e.isDirectory() && !e.isSymbolicLink() && (e.name === 'cars' || e.name === 'tracks'));
  if (hasKind) return dir;
  const subdirs = items.filter(e => e.isDirectory() && !e.isSymbolicLink());
  if (subdirs.length === 1) {
    const inner = path.join(dir, subdirs[0].name);
    const innerItems = await fs.readdir(inner, { withFileTypes: true }).catch(() => []);
    if (innerItems.some(e => e.isDirectory() && (e.name === 'cars' || e.name === 'tracks'))) return inner;
  }
  return dir;
}

/** Vrai dossier sans aucun fichier ni lien, à toute profondeur. */
async function isEmptyTree(dir) {
  const stat = await fs.lstat(dir).catch(() => null);
  if (!stat || !stat.isDirectory()) return false;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !(await isEmptyTree(path.join(dir, entry.name)))) return false;
  }
  return true;
}

/**
 * Extrait une archive déposée dans imports/.
 * Ordre imposé : garde-fous de l'archive, extraction dans un dossier temporaire,
 * validation de la structure AC, puis seulement déplacement vers `imports/<nom>`.
 * En cas d'échec, le dossier temporaire est supprimé et l'archive est intacte.
 */
async function extractImport({ importRoot, file, limits = {}, winrar = null, external = extractWithWinRar }) {
  const name = String(file || '');
  if (!archive.isZip(name) && !(NEEDS_WINRAR.test(name) && winrar)) throw archive.unsupportedArchive(name);
  if (!VALID_ARCHIVE.test(name)) throw new Error('Nom d’archive invalide : lettres, chiffres, tiret et souligné seulement');
  if (typeof importRoot !== 'string' || !path.isAbsolute(importRoot)) throw new Error('Dossier d’imports non configuré');

  const source = path.join(importRoot, name);
  const stat = await fs.lstat(source).catch(() => null);
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) throw new Error('Archive introuvable ou non sûre');

  const folder = path.basename(name, path.extname(name));
  if (!VALID_FOLDER.test(folder)) throw new Error('Nom de dossier d’import invalide');
  const target = path.join(importRoot, folder);
  // Un mod installé laisse derrière lui un dossier vide : on peut l'effacer.
  if (await isEmptyTree(target)) await fs.rm(target, { recursive: true, force: true });
  if (await fs.lstat(target).catch(() => null)) {
    throw new Error('Un dossier « ' + folder + ' » existe déjà dans imports/ : renomme l’archive');
  }

  // Chemin unique non créé : l'extracteur refuse d'écrire dans un dossier existant.
  const temp = path.join(importRoot, '.gdsp-extract-' + crypto.randomUUID());
  try {
    const big = stat.size > MAX_BUILTIN_ZIP || (stat.size > BIG_ZIP && !!winrar && winrar.ready);
    if (big && !(winrar && winrar.ready)) throw new Error('Un .zip de plus de 2 Go s’extrait avec WinRAR. ' + (winrar && winrar.reason || 'WinRAR est introuvable sur le PC serveur.'));
    const extracted = big || !archive.isZip(name)
      ? await external({ file: source, dest: temp, tool: winrar, limits })
      : await archive.extractZip({ file: source, dest: temp, limits });
    const base = await modBase(temp);
    const inspection = await inspectBase(base, folder);
    if (!inspection.items.length) {
      throw new Error('Structure de mod invalide : aucune voiture ni circuit reconnu dans l’archive');
    }
    if (!inspection.installable) {
      throw new Error('Structure de mod invalide : tous les éléments doivent être complets (data.acd, ui_car.json ou models_*.ini)');
    }
    await fs.rename(base, target);
    if (base !== temp) await fs.rm(temp, { recursive: true, force: true });
    return {
      folder,
      archive: name,
      entries: extracted.entries,
      bytes: extracted.bytes,
      items: inspection.items,
      totalBytes: inspection.totalBytes,
      installable: true
    };
  } catch (error) {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

module.exports = { inspectImport, listImports, markInstalled, install, listArchives, extractImport, moveDir, VALID_ID, VALID_FOLDER, VALID_ARCHIVE };
