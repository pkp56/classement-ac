'use strict';
// Ajout de skins ou d'une variante dans un mod déjà installé, sans toucher au reste.
//
// Les fichiers remplacés sont d'abord copiés dans le dossier de sauvegarde, avec
// l'empreinte de tout ce qui est ajouté. « Annuler » retire exactement ces fichiers
// et remet les anciens ; il est refusé si l'un d'eux a changé depuis.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { inspectImport, missingModel, VALID_ID } = require('./imports');
const { walkManifest, sha256File, assertRoots, record, readHistory, writeHistory, writeJsonAtomic } = require('./mod-replace');

const VALID_BACKUP = /^[a-zA-Z0-9_.-]{1,200}$/;
const local = (root, rel) => path.join(root, ...rel.split('/'));
const lstat = p => fs.lstat(p).catch(e => { if (e.code === 'ENOENT') return null; throw e; });

/** Refuse un chemin qui passerait par un lien : on n'écrit que dans le mod lui-même. */
async function assertPlain(root, rel) {
  const parts = rel.split('/');
  for (let n = 1; n <= parts.length; n++) {
    const at = path.join(root, ...parts.slice(0, n)), stat = await lstat(at);
    if (!stat) return null;
    if (stat.isSymbolicLink() || (n < parts.length ? !stat.isDirectory() : !stat.isFile())) throw new Error('Emplacement non sûr dans le mod installé : ' + rel);
    if (n === parts.length) return stat;
  }
}

async function copyInto(from, to) {
  await fs.mkdir(path.dirname(to), { recursive: true });
  const temp = to + '.gdsp-' + crypto.randomBytes(4).toString('hex');
  try { await fs.copyFile(from, temp); await fs.rename(temp, to); }
  catch (e) { await fs.rm(temp, { force: true }).catch(() => {}); throw e; }
}

/** Retire les fichiers ajoutés et remet les anciens. */
async function revert(target, dir, files) {
  for (const f of files) {
    const at = local(target, f.path);
    if (f.old) { await copyInto(local(path.join(dir, 'files'), f.path), at); continue; }
    await fs.rm(at, { force: true });
    // Dossiers créés par l'ajout : rmdir ne retire que ceux qui sont vides.
    for (let parent = path.dirname(at); parent !== target; parent = path.dirname(parent)) {
      if (!await fs.rmdir(parent).then(() => true, () => false)) break;
    }
  }
}

/** Fichiers à copier : { from, path } dans le mod installé. */
async function plan(base, item) {
  const parts = item.addon === 'skins' ? item.skins : [{ source: item.source, dest: '' }];
  const out = [];
  for (const part of parts) {
    const from = path.join(base, part.source);
    for (const f of (await walkManifest(from)).files) {
      out.push({ from: local(from, f.path), path: part.dest ? part.dest + '/' + f.path : f.path, size: f.size, sha256: f.sha256 });
    }
  }
  return out;
}

async function addToMod({ importRoot, contentRoot, backupRoot, folder, source, target: id }) {
  if (!VALID_ID.test(String(id || ''))) throw new Error('Choisis la voiture ou le circuit.');
  const { items } = await inspectImport(importRoot, folder);
  const item = items.find(i => i.addon && i.source === source);
  if (!item) throw new Error('Élément à ajouter introuvable dans cet import');
  const { kind } = item;
  if (item.addon === 'variante' && item.id !== id) throw new Error('Cette variante appartient au circuit ' + item.id + '.');
  const { realBackup, realContent } = await assertRoots({ backupRoot, contentRoot });
  const target = path.join(realContent, kind, id), stat = await lstat(target);
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) throw new Error(id + ' n’est pas installé.');

  const base = path.join(importRoot, folder), files = [];
  if (item.addon === 'variante') {
    const missing = await missingModel(path.join(base, source), await fs.readdir(target));
    if (missing) throw new Error('Variante refusée : ' + missing + ' manque aussi dans le circuit installé.');
  }
  for (const f of await plan(base, item)) {
    const old = await assertPlain(target, f.path);
    if (old && old.size === f.size && await sha256File(local(target, f.path)) === f.sha256) continue;
    files.push({ ...f, old: !!old });
  }

  let history = null;
  if (files.length) {
    const createdAt = new Date().toISOString();
    const name = id + '-ajout-' + createdAt.replace(/[:.]/g, '-') + '-' + crypto.randomBytes(3).toString('hex');
    const dir = path.join(realBackup, 'content-ajouts', name), done = [];
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      for (const f of files) if (f.old) await copyInto(local(target, f.path), local(path.join(dir, 'files'), f.path));
      await writeJsonAtomic(path.join(dir, 'manifest.json'), { kind, id, createdAt, files: files.map(({ from, ...f }) => f) });
      for (const f of files) {
        done.push(f);
        await copyInto(f.from, local(target, f.path));
        if (await sha256File(local(target, f.path)) !== f.sha256) throw new Error('Copie incorrecte de ' + f.path);
      }
      const what = item.addon === 'variante' ? 'variante' : item.skins.length + ' skin(s)';
      history = await record(backupRoot, { id: crypto.randomUUID(), kind, modId: id, folder, backup: name, createdAt, type: 'ajout', what, status: 'ajouté' });
    } catch (error) {
      // Sauvegarde gardée si le retour échoue : elle contient les anciens fichiers.
      await revert(target, dir, done);
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }
  // Déjà copié : l'extrait ne sert plus, l'archive d'origine reste dans les imports.
  for (const part of item.addon === 'skins' ? item.skins : [item]) await fs.rm(path.join(base, part.source), { recursive: true, force: true }).catch(() => {});
  return { kind, id, added: files.filter(f => !f.old).length, changed: files.filter(f => f.old).length, names: (item.skins || []).map(s => s.name), history };
}

async function undoAddon({ contentRoot, backupRoot, historyId }) {
  const { entries } = await readHistory(backupRoot);
  const entry = entries.find(e => e.id === historyId);
  if (!entry || entry.type !== 'ajout' || entry.status !== 'ajouté') throw new Error('Cet ajout est déjà annulé ou inconnu.');
  if (!['cars', 'tracks'].includes(entry.kind) || !VALID_ID.test(entry.modId) || !VALID_BACKUP.test(entry.backup) || entry.backup.includes('..')) throw new Error('Historique invalide.');
  const { realBackup, realContent } = await assertRoots({ backupRoot, contentRoot });
  const target = path.join(realContent, entry.kind, entry.modId), dir = path.join(realBackup, 'content-ajouts', entry.backup);
  const { files } = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8').catch(() => { throw new Error('Sauvegarde de l’ajout introuvable.'); }));
  for (const f of files) {
    const now = await assertPlain(target, f.path);
    if (now ? await sha256File(local(target, f.path)) !== f.sha256 : f.old) throw new Error(entry.modId + ' a changé depuis l’ajout (' + f.path + ') : rien n’a été retiré.');
    if (f.old && !await lstat(local(path.join(dir, 'files'), f.path))) throw new Error('Sauvegarde incomplète : ' + f.path);
  }
  await revert(target, dir, files);
  entry.status = 'ajout annulé';
  entry.rolledAt = new Date().toISOString();
  await writeHistory(backupRoot, entries);
  return { restored: { kind: entry.kind, id: entry.modId }, from: entry.backup };
}

module.exports = { addToMod, undoAddon };
