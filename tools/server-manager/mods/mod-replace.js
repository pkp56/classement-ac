'use strict';
// Repris du GDSP Race Manager. Remplacement d'un mod existant, avec retour arrière en un clic.
//
// Ordre imposé, sans exception :
//   1. l'ancienne version est DÉPLACÉE vers le dossier de sauvegarde, avec un
//      manifeste SHA-256 fichier par fichier ;
//   2. la nouvelle version est installée par le chemin habituel ;
//   3. les empreintes de la nouvelle version sont vérifiées après le
//      déplacement ;
//   4. l'opération est inscrite dans l'historique, ce qui rend le retour
//      arrière possible depuis l'interface.
//
// Rien n'est jamais supprimé : un retour arrière sauvegarde d'abord la version
// qu'il chasse, et une sauvegarde dont une empreinte ne correspond plus est
// refusée plutôt que restaurée à l'aveugle.

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const content = require('./imports');

const KINDS = new Set(['cars', 'tracks']);
const { VALID_ID } = require('./imports');
const HISTORY_FILE = 'content-history.json';

function refuse(message) {
  return new Error(message);
}

function inside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const handle = await fs.open(file, 'r');
  try {
    const stream = handle.createReadStream();
    for await (const chunk of stream) hash.update(chunk);
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

/**
 * Parcourt un dossier de mod et renvoie son manifeste.
 * Un lien symbolique rencontré n'importe où fait échouer le parcours : un mod
 * n'a aucune raison d'en contenir, et le suivre sortirait du dossier.
 */
async function walkManifest(root) {
  const files = [];
  let bytes = 0;
  async function walk(current, prefix) {
    const items = await fs.readdir(current, { withFileTypes: true });
    for (const item of items) {
      const relative = prefix ? prefix + '/' + item.name : item.name;
      const full = path.join(current, item.name);
      if (item.isSymbolicLink()) throw refuse('Lien symbolique refusé dans le mod : ' + relative);
      if (item.isDirectory()) { await walk(full, relative); continue; }
      if (!item.isFile()) throw refuse('Type de fichier refusé dans le mod : ' + relative);
      const stat = await fs.lstat(full);
      files.push({ path: relative, size: stat.size, sha256: await sha256File(full) });
      bytes += stat.size;
    }
  }
  await walk(root, '');
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, bytes };
}

/** Vérifie un dossier complet contre son manifeste. Refus au premier écart. */
async function verifyTree(root, manifest) {
  const stat = await fs.lstat(root).catch(() => null);
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) throw refuse('Dossier restauré introuvable ou non sûr');
  const current = await walkManifest(root);
  const expected = new Map(manifest.files.map(f => [f.path, f]));
  for (const file of current.files) {
    const ref = expected.get(file.path);
    if (!ref) throw refuse('Contenu inattendu après restauration : ' + file.path);
    if (ref.size !== file.size || ref.sha256 !== file.sha256) {
      throw refuse('Empreinte invalide pour ' + file.path + ' : sauvegarde corrompue ou incomplète');
    }
    expected.delete(file.path);
  }
  if (expected.size) throw refuse('Fichier manquant : ' + [...expected.keys()][0]);
  return true;
}

async function assertRoots({ backupRoot, contentRoot }) {
  if (typeof backupRoot !== 'string' || !path.isAbsolute(backupRoot)) {
    throw refuse('Aucun dossier de sauvegarde configuré : remplacement refusé (sauvegarde obligatoire).');
  }
  if (typeof contentRoot !== 'string' || !path.isAbsolute(contentRoot)) throw refuse('Contenu Assetto Corsa non configuré');
  const realBackup = await fs.realpath(backupRoot).catch(() => { throw refuse('Dossier de sauvegarde introuvable'); });
  const realContent = await fs.realpath(contentRoot).catch(() => { throw refuse('Contenu Assetto Corsa introuvable'); });
  if (inside(realBackup, realContent) || inside(realContent, realBackup)) {
    throw refuse('Le dossier de sauvegarde ne peut pas être dans le contenu, ni le contenir');
  }
  return { realBackup, realContent };
}

function checkTarget(kind, id) {
  if (!KINDS.has(String(kind))) throw refuse('Type de mod inconnu');
  if (!VALID_ID.test(String(id || ''))) throw refuse('Identifiant de mod invalide');
}

async function writeJsonAtomic(file, data, mode = 0o600) {
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  const handle = await fs.open(temp, 'wx', mode);
  try { await handle.writeFile(JSON.stringify(data, null, 2) + '\n'); await handle.sync(); } finally { await handle.close(); }
  await fs.rename(temp, file);
}

/**
 * Déplace un mod installé vers le dossier de sauvegarde et écrit son manifeste.
 * L'appelant est responsable de la suite : en cas d'échec, il doit remettre la
 * sauvegarde en place (`restoreFromBackup`).
 */
async function backupMod({ backupRoot, contentRoot, kind, id, label = 'remplacement' }) {
  checkTarget(kind, id);
  const { realBackup, realContent } = await assertRoots({ backupRoot, contentRoot });
  const target = path.join(realContent, kind, id);
  const stat = await fs.lstat(target).catch(() => null);
  if (!stat) throw refuse('Aucun mod installé sous ' + kind + '/' + id);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw refuse('Mod installé non sûr : ' + kind + '/' + id);

  const manifest = await walkManifest(target);
  const createdAt = new Date().toISOString();
  const name = id + '-' + createdAt.replace(/[:.]/g, '-') + '-' + crypto.randomBytes(3).toString('hex');
  const parent = path.join(realBackup, 'content', kind);
  await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  const dir = path.join(parent, name);
  await fs.mkdir(dir, { mode: 0o700 });
  const payload = path.join(dir, id);

  let moved = false;
  try {
    // Autre volume : copie puis suppression, la vérification tranchera.
    await content.moveDir(target, payload);
    moved = true;
    const record = { kind, id, name, label, createdAt, files: manifest.files, bytes: manifest.bytes };
    await writeJsonAtomic(path.join(dir, 'manifest.json'), record);
    await verifyTree(payload, manifest);
    return { name, path: dir, manifest: record, files: manifest.files.length, bytes: manifest.bytes };
  } catch (error) {
    if (moved) await content.moveDir(payload, target).catch(() => {});
    // Copie faite mais source incomplètement effacée : la sauvegarde est la
    // seule version entière, on ne la supprime surtout pas.
    if (!moved && error.code === 'MOVE_PARTIAL') {
      throw refuse('Sauvegarde du mod conservée dans ' + name + ' : le dossier installé n’a pas pu être effacé, vérifie-le avant de recommencer.');
    }
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/** Remet une sauvegarde de mod en place. Le dossier cible doit être libre. */
async function restoreFromBackup({ backupRoot, contentRoot, kind, id, name }) {
  checkTarget(kind, id);
  const { realBackup, realContent } = await assertRoots({ backupRoot, contentRoot });
  if (!VALID_ID.test(String(name || '')) && !/^[a-zA-Z0-9_.-]{1,160}$/.test(String(name || ''))) {
    throw refuse('Sauvegarde de mod inconnue');
  }
  const dir = path.join(realBackup, 'content', kind, name);
  if (!inside(path.join(realBackup, 'content'), dir)) throw refuse('Sauvegarde de mod hors limites');
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8').catch(() => 'null'));
  if (!manifest) throw refuse('Sauvegarde de mod introuvable');
  if (manifest.kind !== kind || manifest.id !== id) throw refuse('Sauvegarde de mod incohérente');

  const payload = path.join(dir, id);
  await verifyTree(payload, manifest);
  const target = path.join(realContent, kind, id);
  if (await fs.lstat(target).catch(() => null)) throw refuse('Le dossier cible existe déjà : remplacement refusé');
  await content.moveDir(payload, target);
  await verifyTree(target, manifest);
  return { name, manifesto: manifest };
}

async function readHistory(dataRoot) {
  if (typeof dataRoot !== 'string' || !path.isAbsolute(dataRoot)) return { entries: [] };
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(dataRoot, HISTORY_FILE), 'utf8'));
    return { entries: Array.isArray(parsed.entries) ? parsed.entries : [] };
  } catch (error) {
    if (error.code === 'ENOENT') return { entries: [] };
    throw refuse('Historique des mods illisible : ' + error.message);
  }
}

const writeHistory = (dataRoot, entries) => writeJsonAtomic(path.join(dataRoot, HISTORY_FILE), { entries });

async function listHistory({ dataRoot }) {
  const { entries } = await readHistory(dataRoot);
  return entries
    .slice()
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map(entry => ({
      ...entry,
      canRollback: ['remplacé', 'ajouté'].includes(entry.status),
      status: entry.status
    }));
}

async function record(dataRoot, entry) {
  const { entries } = await readHistory(dataRoot);
  entries.push(entry);
  await writeHistory(dataRoot, entries);
  return entry;
}

/**
 * Installe un mod ; s'il existe déjà, l'ancienne version part d'abord en
 * sauvegarde. Le retour arrière est disponible dans l'historique.
 */
async function replace({ importRoot, contentRoot, backupRoot, dataRoot, folder, kind, id }) {
  checkTarget(kind, id);
  const inspection = await content.inspectImport(importRoot, folder);
  const item = inspection.items.find(i => i.kind === kind && i.id === id);
  if (!item || !item.valid) throw refuse('Élément à installer introuvable ou incomplet dans cet import');

  const target = path.join(contentRoot, String(kind), String(id));
  const exists = await fs.lstat(target).catch(() => null);

  // Empreinte de la nouvelle version AVANT tout déplacement : c'est elle qui
  // sera comparée après installation.
  const source = path.join(importRoot, folder, item.source);
  const expected = await walkManifest(source);

  let backup = null;
  if (exists) {
    if (!backupRoot) throw refuse('Aucun dossier de sauvegarde configuré : remplacement refusé');
    backup = await backupMod({ backupRoot, contentRoot, kind, id, label: 'avant-remplacement' });
  }

  try {
    await content.install({ importRoot, contentRoot, folder, kind, id });
    await verifyTree(target, expected);
  } catch (error) {
    // Retour à l'état antérieur : on retire la nouvelle version si elle a été
    // posée, puis on remet la sauvegarde en place.
    const leftover = await fs.lstat(target).catch(() => null);
    if (leftover) await fs.rm(target, { recursive: true, force: true }).catch(() => {});
    if (backup) await restoreFromBackup({ backupRoot, contentRoot, kind, id, name: backup.name }).catch(() => {});
    throw error;
  }

  if (!backup) return { replaced: false, folder, kind, id, backup: null, history: null };

  const entry = await record(dataRoot, {
    id: crypto.randomUUID(),
    kind,
    modId: id,
    folder,
    backup: backup.name,
    createdAt: new Date().toISOString(),
    status: 'remplacé'
  });
  return { replaced: true, folder, kind, id, backup: { name: backup.name, files: backup.files, bytes: backup.bytes }, history: entry };
}

/** Retour arrière : remet la version sauvegardée, après avoir sauvegardé l'actuelle. */
async function rollback({ contentRoot, backupRoot, dataRoot, historyId }) {
  const { entries } = await readHistory(dataRoot);
  const entry = entries.find(e => e.id === historyId);
  if (!entry) throw refuse('Historique inconnu : aucun remplacement à annuler');
  if (entry.status !== 'remplacé') throw refuse('Retour arrière déjà effectué pour ce remplacement');

  checkTarget(entry.kind, entry.modId);
  const target = path.join(contentRoot, entry.kind, entry.modId);

  let safety = null;
  const current = await fs.lstat(target).catch(() => null);
  if (current) {
    safety = await backupMod({ backupRoot, contentRoot, kind: entry.kind, id: entry.modId, label: 'avant-retour' });
  }

  try {
    await restoreFromBackup({ backupRoot, contentRoot, kind: entry.kind, id: entry.modId, name: entry.backup });
  } catch (error) {
    if (safety) {
      await restoreFromBackup({ backupRoot, contentRoot, kind: entry.kind, id: entry.modId, name: safety.name }).catch(() => {});
    }
    throw error;
  }

  entry.status = 'retour effectué';
  entry.rolledAt = new Date().toISOString();
  entry.safetyBackup = safety ? safety.name : null;
  await writeHistory(dataRoot, entries);
  return {
    restored: { kind: entry.kind, id: entry.modId },
    from: entry.backup,
    safetyBackup: safety
  };
}

module.exports = {
  backupMod, replace, rollback, listHistory, walkManifest, verifyTree,
  restoreFromBackup, sha256File, assertRoots, record, readHistory, writeHistory, writeJsonAtomic, KINDS, HISTORY_FILE
};
