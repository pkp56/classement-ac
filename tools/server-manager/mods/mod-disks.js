'use strict';
// Choix du disque où installer un mod : celui qui a le plus de place parmi les
// dossiers `content` du PC serveur. Assetto Corsa, Content Manager et acServer ne
// lisent que le dossier principal : un mod installé ailleurs y laisse donc une
// jonction (lien de dossier Windows, sans droit administrateur) vers sa vraie place.
const fs = require('node:fs/promises');
const path = require('node:path');
const { inspectImport, install, VALID_ID } = require('./imports');
const { replace, rollback, listHistory } = require('./mod-replace');
const { addToMod, undoAddon } = require('./mod-addon');

const MARGIN = 1024 ** 3;
const go = n => (n / 1024 ** 3).toFixed(1).replace('.', ',') + ' Go';
const missing = e => { if (['ENOENT', 'ENOTDIR'].includes(e.code)) return null; throw e; };
const realOf = p => fs.realpath(p).catch(missing);
const same = (a, b) => path.relative(a, b) === '';
const driveOf = p => (/^[a-z]:/i.test(p) ? p.slice(0, 2).toUpperCase() : '');

async function measureDisk(dir) {
  const [stat, space] = await Promise.all([fs.stat(dir), fs.statfs(dir)]);
  return { dev: String(stat.dev), free: space.bavail * space.bsize };
}

/** Dossiers `kind` réellement présents, le principal d'abord ; un disque absent est ignoré. */
async function kindDirs(kind, primary, roots) {
  const out = [];
  for (const root of [primary, ...roots]) {
    if (!root || !path.isAbsolute(root)) continue;
    const dir = await realOf(path.join(root, kind)).catch(() => null);
    if (dir && !out.some(d => same(d.dir, dir))) out.push({ root, dir });
  }
  return out;
}

/** Racine où ce mod est réellement installé (jonction suivie), ou null. */
async function findInstalled({ kind, id, primary, roots }) {
  const dirs = await kindDirs(kind, primary, roots);
  for (const { dir } of dirs) {
    const real = await realOf(path.join(dir, id));
    if (!real) continue;
    const home = dirs.find(d => same(path.join(d.dir, id), real));
    if (!home) throw new Error('Le dossier de ' + id + ' est un lien vers un endroit inconnu du site : mod laissé intact.');
    return home.root;
  }
  return null;
}

/** Racine du disque le plus libre. À place égale, ou sur le même disque, le dossier principal. */
async function chooseRoot({ kind, primary, roots, bytes = 0, sourceDir = '', measure = measureDisk }) {
  if (!primary || !path.isAbsolute(primary)) throw new Error('Contenu Assetto Corsa non configuré.');
  const candidates = [];
  const add = async (root, dir) => {
    const disk = await measure(dir);
    if (!candidates.some(c => c.dev === disk.dev)) candidates.push({ root, drive: driveOf(dir), ...disk });
  };
  const dirs = await kindDirs(kind, primary, roots);
  // Dossier principal sans `cars` ou `tracks` : l'installation le crée.
  if (!dirs.some(d => d.root === primary)) await add(primary, await fs.realpath(primary));
  for (const { root, dir } of dirs) await add(root, dir).catch(e => { if (root === primary) throw e; });
  candidates.sort((a, b) => b.free - a.free || (b.root === primary) - (a.root === primary));
  const best = candidates[0];
  // Même disque que le dossier d'imports : simple déplacement, aucune place en plus.
  const source = sourceDir ? await measure(sourceDir) : null;
  if ((!source || source.dev !== best.dev) && best.free < bytes + MARGIN) {
    throw new Error('Pas assez de place : il faut ' + go(bytes + MARGIN) + ', et le disque le plus libre en a ' + go(best.free) + '.');
  }
  return best;
}

/** Jonction `principal/kind/id` vers la future place du mod. */
async function linkMod({ kind, id, primary, root, symlink = fs.symlink }) {
  const parent = path.join(await fs.realpath(primary), kind), link = path.join(parent, id);
  await fs.mkdir(parent, { recursive: true });
  const old = await fs.lstat(link).catch(missing);
  // Seul un lien cassé peut rester ici : un mod présent aurait été trouvé avant.
  if (old && !old.isSymbolicLink()) throw new Error('Un élément de ce nom est déjà installé');
  if (old) await fs.unlink(link);
  await symlink(path.join(await fs.realpath(path.join(root, kind)), id), link, 'junction');
  return link;
}

/** Installe un nouveau mod sur le disque le plus libre, ou remplace un mod là où il est. */
async function installOnBestDisk({ importRoot, primary, roots, backupRoot, folder, kind, id, replaceExisting = false, measure, symlink }) {
  const inspection = await inspectImport(importRoot, folder);
  if (!inspection.items.some(i => i.kind === kind && i.id === id)) throw new Error('Élément à installer introuvable dans cet import');
  const args = { importRoot, folder, kind, id };
  const home = await findInstalled({ kind, id, primary, roots });
  if (home) {
    if (!replaceExisting) throw new Error('Un élément de ce nom est déjà installé');
    return replace({ ...args, contentRoot: home, backupRoot, dataRoot: backupRoot });
  }
  const best = await chooseRoot({ kind, primary, roots, bytes: inspection.totalBytes, sourceDir: path.join(importRoot, folder), measure });
  if (best.root === primary) {
    // Un lien cassé bloquerait l'installation dans le dossier principal.
    const link = path.join(await fs.realpath(primary), kind, id);
    if ((await fs.lstat(link).catch(missing))?.isSymbolicLink()) await fs.unlink(link);
    return { replaced: false, ...await install({ ...args, contentRoot: primary }), drive: best.drive, linked: false };
  }
  // Le lien d'abord : si Windows le refuse, rien n'a encore été déplacé.
  let link;
  try { link = await linkMod({ kind, id, primary, root: best.root, symlink }); }
  catch (e) {
    if (!e.syscall) throw e;
    throw new Error('Windows a refusé le lien vers le disque ' + (best.drive || 'choisi') + ' (' + e.code + ') : rien n’a été installé.');
  }
  try { return { replaced: false, ...await install({ ...args, contentRoot: best.root }), drive: best.drive, linked: true }; }
  catch (e) { await fs.unlink(link).catch(() => {}); throw e; }
}

/** Ajoute des skins ou une variante au mod déjà installé, là où il est. */
async function addOnDisk({ importRoot, primary, roots, backupRoot, folder, source, target }) {
  const { items } = await inspectImport(importRoot, folder);
  const item = items.find(i => i.addon && i.source === source);
  if (!item || !VALID_ID.test(target)) throw new Error('Élément à ajouter introuvable dans cet import');
  const home = await findInstalled({ kind: item.kind, id: target, primary, roots });
  if (!home) throw new Error(target + ' n’est pas installé.');
  return addToMod({ importRoot, contentRoot: home, backupRoot, folder, source, target });
}

/** Retour arrière sur le disque où se trouve le mod. */
async function rollbackOnDisk({ primary, roots, backupRoot, historyId }) {
  const entry = (await listHistory({ dataRoot: backupRoot })).find(e => e.id === historyId);
  const home = entry && await findInstalled({ kind: entry.kind, id: entry.modId, primary, roots });
  if (entry && entry.type === 'ajout') return undoAddon({ contentRoot: home || primary, backupRoot, historyId });
  return rollback({ contentRoot: home || primary, backupRoot, dataRoot: backupRoot, historyId });
}

/** Ajoute `installed` aux éléments déjà présents, sur n'importe quel disque. */
async function markInstalledAnywhere(imports, { primary, roots }) {
  for (const item of imports.flatMap(i => i.items)) {
    item.installed = !!item.id && await findInstalled({ kind: item.kind, id: item.id, primary, roots }).then(Boolean, () => true);
  }
  return imports;
}

module.exports = { installOnBestDisk, addOnDisk, rollbackOnDisk, markInstalledAnywhere, findInstalled, chooseRoot };
