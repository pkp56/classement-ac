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
// Archive posée à la main : espaces, points et accents acceptés, jamais un chemin.
const SAFE_ARCHIVE = /^(?!\.)[^\\/:*?"<>|\u0000-\u001f]{1,200}\.(?:zip|rar|7z)$/i;
const NEEDS_WINRAR = /\.(?:rar|7z)$/i;
// Le lecteur ZIP intégré charge l'archive en mémoire, et Node ne lit pas plus de
// 2 Gio d'un coup : les gros .zip passent par WinRAR quand il est là.
const BIG_ZIP = 1024 ** 3, MAX_BUILTIN_ZIP = 2 * 1024 ** 3 - 1;

/** Dossier d'import tiré du nom de l'archive : « Laguna Seca v2.3.7z » → « Laguna-Seca-v2-3 ». */
function folderFor(file) {
  return path.basename(file, path.extname(file)).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '').slice(0, 100) || 'mod';
}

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

const list = dir => fs.readdir(dir, { withFileTypes: true }).catch(() => []);
const realDirs = entries => entries.filter(e => e.isDirectory() && !e.isSymbolicLink()).map(e => e.name);
const hasFile = async (dir, name) => (await list(dir)).some(e => e.isFile() && e.name.toLowerCase() === name);

/** 'cars', 'tracks' ou null, d'après les fichiers propres à chaque type de mod AC. */
async function kindOf(dir) {
  const entries = await list(dir), names = entries.map(e => e.name.toLowerCase());
  if (names.includes('data.acd') || await hasFile(path.join(dir, 'ui'), 'ui_car.json') || await hasFile(path.join(dir, 'data'), 'car.ini')) return 'cars';
  if (names.some(n => /^models_[a-z0-9_-]+\.ini$/.test(n)) || await hasFile(path.join(dir, 'ui'), 'ui_track.json') || await hasFile(path.join(dir, 'data'), 'surfaces.ini')) return 'tracks';
  for (const layout of realDirs(await list(path.join(dir, 'ui')))) {
    if (await hasFile(path.join(dir, 'ui', layout), 'ui_track.json')) return 'tracks';
  }
  return null;
}

const lower = names => new Set(names.map(n => n.toLowerCase()));

/** Premier .kn5 cité par un models*.ini et absent du dossier (ou de `extra`), ou ''. */
async function missingModel(dir, extra = []) {
  const entries = await list(dir), names = lower(entries.map(e => e.name).concat(extra));
  for (const e of entries) {
    if (!e.isFile() || !/^models(_.+)?\.ini$/i.test(e.name)) continue;
    const text = await fs.readFile(path.join(dir, e.name), 'utf8');
    for (const [, file] of text.matchAll(/^\s*FILE\s*=\s*([^;\r\n]+?)\s*(?:;.*)?$/gim)) {
      if (!/[\\/]/.test(file) && !names.has(file.toLowerCase())) return file;
    }
  }
  return '';
}

/**
 * Skins rangés dans `dir`, qui est un dossier `skins` : { name, source, dest }.
 * Circuit : Content Manager les attend dans skins/cm_skins/<nom>.
 */
async function skinsIn(base, source) {
  const out = [];
  for (const name of realDirs(await list(path.join(base, source))).sort()) {
    if (name.toLowerCase() === 'cm_skins') {
      for (const skin of realDirs(await list(path.join(base, source, name))).sort()) out.push({ name: skin, source: path.join(source, name, skin), dest: 'skins/cm_skins/' + skin });
    } else out.push({ name, source: path.join(source, name), dest: 'skins/' + name });
  }
  return out;
}

/** Dossier d'un seul skin, livré sans sa voiture ou son circuit : 'cars', 'tracks' ou null. */
async function skinKind(dir) {
  const names = lower((await list(dir)).filter(e => e.isFile()).map(e => e.name));
  if (names.has('ui_track_skin.json')) return 'tracks';
  return names.has('ui_skin.json') || names.has('livery.png') ? 'cars' : null;
}

/** Circuit nommé par ui_track_skin.json, ou ''. */
async function trackOfSkin(dir) {
  try {
    const track = JSON.parse((await fs.readFile(path.join(dir, 'ui_track_skin.json'), 'utf8')).replace(/^\uFEFF/, '')).track;
    return VALID_ID.test(track) ? track : '';
  } catch { return ''; }
}

/** Ce que vaut un dossier cars/<id> ou tracks/<id> : complet, à ajouter à l'existant, ou refusé. */
async function judge(kind, base, source) {
  const dir = path.join(base, source), entries = await list(dir), names = lower(entries.map(e => e.name));
  const kn5 = [...names].some(n => n.endsWith('.kn5'));
  const skinsDir = realDirs(entries).find(n => n.toLowerCase() === 'skins');
  const skins = skinsDir ? await skinsIn(base, path.join(source, skinsDir)) : [];
  const asSkins = { valid: false, addon: 'skins', skins };
  if (kind === 'cars') {
    if (kn5 || names.has('data.acd') || await hasFile(path.join(dir, 'data'), 'car.ini')) return { valid: true };
    if (skins.length) return asSkins;
    return await kindOf(dir) === 'cars' ? { valid: true } : { valid: false, reason: 'il manque data.acd, ui_car.json ou le modèle .kn5' };
  }
  const models = [...names].some(n => /^models(_.+)?\.ini$/.test(n));
  // Une variante livrée seule s'appuie sur les .kn5 du circuit d'origine : l'installer
  // à sa place effacerait le reste du circuit, elle s'ajoute donc à lui.
  if (!kn5 && !models) {
    if (skins.length) return asSkins;
    if (names.has('data') || await kindOf(dir) === 'tracks') return { valid: false, addon: 'variante' };
    return { valid: false, reason: 'il manque data ou models_*.ini' };
  }
  return await missingModel(dir) ? { valid: false, addon: 'variante' } : { valid: true };
}

/**
 * Analyse un dossier déposé dans imports/ et cherche les mods AC, quel que soit
 * l'emballage : `cars/<id>`, `content/tracks/<id>`, `Mon pack/<id>` ou le mod seul.
 * Les skins et les variantes sans mod complet portent `addon`.
 */
const MAX_DEPTH = 5;
async function inspectBase(base, label) {
  const found = [];
  async function add(kind, id, source) {
    found.push({ kind, id, source, ...(VALID_ID.test(id) ? await judge(kind, base, source) : { valid: false, reason: 'nom de dossier avec un espace ou un accent' }) });
  }
  // Skins livrés sans dossier cars/ ou tracks/ : l'identifiant n'est qu'une proposition.
  async function addSkins(kind, id, source, skins) {
    if (!skins.length) return;
    const guess = kind === 'tracks' ? await trackOfSkin(path.join(base, skins[0].source)) || id : id;
    found.push({ kind, id: VALID_ID.test(guess) ? guess : '', source, valid: false, addon: 'skins', skins });
  }
  async function walk(source, depth) {
    const loose = { cars: [], tracks: [] };
    for (const name of realDirs(await list(path.join(base, source))).sort()) {
      const inner = path.join(source, name), dir = path.join(base, inner), kind = name.toLowerCase();
      if (kind === 'cars' || kind === 'tracks') {
        for (const id of realDirs(await list(dir)).sort()) await add(kind, id, path.join(inner, id));
        continue;
      }
      if (kind === 'skins') {
        const skins = [];
        for (const s of await skinsIn(base, inner)) {
          // `Skins/<voiture>/<skin>` : un dossier sans aucun fichier est une voiture, pas un skin.
          const content = await list(path.join(base, s.source));
          if (content.some(e => e.isFile())) skins.push(s);
          else await addSkins('cars', s.name, s.source, realDirs(content).map(n => ({ name: n, source: path.join(s.source, n), dest: 'skins/' + n })));
        }
        const track = skins.some(s => s.dest.startsWith('skins/cm_skins/')) || (skins.length > 0 && await skinKind(path.join(base, skins[0].source)) === 'tracks');
        if (track) for (const s of skins) s.dest = 'skins/cm_skins/' + s.name;
        await addSkins(track ? 'tracks' : 'cars', path.basename(source), inner, skins);
        continue;
      }
      const mod = await kindOf(dir), skin = mod ? null : await skinKind(dir);
      if (mod) await add(mod, name, inner);
      else if (skin) loose[skin].push({ name, source: inner, dest: (skin === 'tracks' ? 'skins/cm_skins/' : 'skins/') + name });
      else if (depth < MAX_DEPTH) await walk(inner, depth + 1);
    }
    // Un élément par skin : deux skins posés côte à côte peuvent viser deux voitures.
    for (const kind of ['cars', 'tracks']) for (const s of loose[kind]) await addSkins(kind, '', s.source, [s]);
  }
  // Le dossier EST le mod (déposé à la racine de l'import), sinon on le cherche dedans.
  const top = await list(base);
  const structured = realDirs(top).some(n => /^(cars|tracks)$/i.test(n));
  const self = structured ? null : await kindOf(base) || (top.some(e => e.isFile() && /\.kn5$/i.test(e.name)) ? 'cars' : null);
  const skin = structured || self ? null : await skinKind(base);
  if (self) await add(self, label, '');
  else if (skin) await addSkins(skin, '', '', [{ name: label, source: '', dest: (skin === 'tracks' ? 'skins/cm_skins/' : 'skins/') + label }]);
  else await walk('', 1);
  for (const item of found) {
    if (item.id && !item.addon && found.filter(o => !o.addon && o.kind === item.kind && o.id.toLowerCase() === item.id.toLowerCase()).length > 1) {
      item.valid = false;
      item.reason = 'plusieurs versions dans la même archive';
    }
  }
  const totalBytes = await sizeOf(base).catch(() => 0);
  return { folder: label, items: found, totalBytes, installable: found.length > 0 && found.every(f => f.valid || f.addon) };
}

/** Premiers fichiers d'un dossier, pour dire ce que contient une archive refusée. */
async function sampleFiles(base, max = 5) {
  const out = [];
  async function walk(source) {
    for (const e of await list(path.join(base, source))) {
      if (out.length >= max) return;
      const inner = source ? source + '/' + e.name : e.name;
      if (e.isDirectory() && !e.isSymbolicLink()) await walk(inner); else out.push(inner);
    }
  }
  await walk('');
  return out;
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
      target: supported ? folderFor(item.name) : null
    });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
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
  if (!SAFE_ARCHIVE.test(name)) throw new Error('Nom d’archive invalide : renomme le fichier avec des lettres et des chiffres');
  if (typeof importRoot !== 'string' || !path.isAbsolute(importRoot)) throw new Error('Dossier d’imports non configuré');

  const source = path.join(importRoot, name);
  const stat = await fs.lstat(source).catch(() => null);
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) throw new Error('Archive introuvable ou non sûre');

  const wanted = folderFor(name);
  let folder = wanted;
  // Un mod installé laisse derrière lui un dossier vide, qu'on efface, ou une notice,
  // qu'on garde : l'archive est alors extraite à côté.
  for (let n = 2; ; n++) {
    const dir = path.join(importRoot, folder);
    if (await isEmptyTree(dir)) await fs.rm(dir, { recursive: true, force: true });
    const old = await fs.lstat(dir).catch(() => null);
    if (!old) break;
    if (!old.isDirectory() || n > 20 || (await inspectBase(dir, folder)).items.length) {
      throw new Error('Un dossier « ' + folder + ' » existe déjà dans imports/ : renomme l’archive');
    }
    folder = wanted + '-' + n;
  }
  const target = path.join(importRoot, folder);

  // Chemin unique non créé : l'extracteur refuse d'écrire dans un dossier existant.
  const temp = path.join(importRoot, '.gdsp-extract-' + crypto.randomUUID());
  try {
    const big = stat.size > MAX_BUILTIN_ZIP || (stat.size > BIG_ZIP && !!winrar && winrar.ready);
    if (big && !(winrar && winrar.ready)) throw new Error('Un .zip de plus de 2 Go s’extrait avec WinRAR. ' + (winrar && winrar.reason || 'WinRAR est introuvable sur le PC serveur.'));
    const extracted = big || !archive.isZip(name)
      ? await external({ file: source, dest: temp, tool: winrar, limits })
      : await archive.extractZip({ file: source, dest: temp, limits });
    const inspection = await inspectBase(temp, folder);
    if (!inspection.items.length) {
      throw new Error('Structure de mod invalide : aucune voiture ni circuit reconnu dans « ' + name + ' ». Elle contient : ' + (await sampleFiles(temp)).join(', '));
    }
    if (!inspection.installable) {
      throw new Error('Structure de mod invalide dans « ' + name + ' » : ' + inspection.items.filter(i => !i.valid && !i.addon).slice(0, 5).map(i => i.id + ' (' + i.reason + ')').join(', '));
    }
    await fs.rename(temp, target);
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

module.exports = { inspectImport, missingModel, listImports, install, listArchives, extractImport, moveDir, VALID_ID, VALID_FOLDER, VALID_ARCHIVE };
