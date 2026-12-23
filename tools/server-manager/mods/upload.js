'use strict';
// Envoi d'une archive .zip depuis le navigateur vers le dossier d'imports.
// Le fichier arrive par morceaux, ajoutés à un fichier temporaire du même
// dossier : sa taille dit où reprendre, même après un redémarrage du site.
// L'archive n'apparaît sous son vrai nom qu'une fois complète. Rien n'est
// extrait ni installé ici.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { VALID_ARCHIVE } = require('./imports');
const { LIMITS } = require('./archive');

const CHUNK_BYTES = 4 * 1024 * 1024;
const FREE_MARGIN = 2 * 1024 ** 3;          // place laissée libre sur le disque
const KEEP_PARTIAL_MS = 7 * 24 * 3600 * 1000; // un envoi abandonné est effacé après 7 jours
const PARTIAL = /^\.gdsp-upload-[0-9a-f]{32}\.part$/;

/** Nom accepté par l'extraction : sans accent, espace ni signe. */
function archiveName(name) {
  const raw = String(name || '').split(/[\\/]/).pop();
  if (!/\.zip$/i.test(raw)) throw new Error('Seuls les fichiers .zip sont acceptés : recompresse le mod en .zip.');
  const base = raw.slice(0, -4).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '').slice(0, 100);
  const file = base + '.zip';
  if (!VALID_ARCHIVE.test(file)) throw new Error('Nom d’archive invalide : renomme le fichier avec des lettres et des chiffres.');
  return file;
}

function describe({ name, size, modified }) {
  const file = archiveName(name), total = Number(size);
  if (!Number.isSafeInteger(total) || total < 22) throw new Error('Archive vide ou taille inconnue.');
  if (total > LIMITS.maxArchiveBytes) throw new Error('Archive trop volumineuse : 3 Go au maximum.');
  // Même nom, même taille, même date : c'est le même fichier, on peut reprendre.
  const id = crypto.createHash('sha256').update(JSON.stringify([String(name), total, String(modified || '')])).digest('hex').slice(0, 32);
  return { file, total, id };
}

function createUploads({ importRoot, freeBytes }) {
  const free = freeBytes || (async dir => { const s = await fs.statfs(dir); return s.bavail * s.bsize; });
  const partial = info => path.join(importRoot, '.gdsp-upload-' + info.id + '.part');
  const received = async file => {
    const stat = await fs.lstat(file).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    if (stat && !stat.isFile()) throw new Error('Fichier temporaire non sûr.');
    return stat ? stat.size : 0;
  };

  async function cleanup() {
    for (const name of await fs.readdir(importRoot)) {
      if (!PARTIAL.test(name)) continue;
      const file = path.join(importRoot, name), stat = await fs.lstat(file).catch(() => null);
      if (stat && stat.isFile() && Date.now() - stat.mtimeMs > KEEP_PARTIAL_MS) await fs.rm(file, { force: true }).catch(() => {});
    }
  }

  return {
    /** Où en est cet envoi, et l'archive existe-t-elle déjà ? */
    async status(query) {
      const info = describe(query);
      await cleanup();
      const offset = await received(partial(info));
      if (await free(importRoot) < info.total - offset + FREE_MARGIN) throw new Error('Pas assez de place sur le disque du PC serveur pour cette archive.');
      const exists = !!await fs.lstat(path.join(importRoot, info.file)).catch(() => null);
      return { file: info.file, offset, exists, chunkBytes: CHUNK_BYTES };
    },
    /** Ajoute un morceau. Un morceau qui n'est pas à sa place n'est pas écrit. */
    async append(query, data) {
      const info = describe(query), file = partial(info), offset = await received(file);
      if (Number(query.offset) !== offset) return { offset, resync: true };
      if (!Buffer.isBuffer(data) || !data.length || data.length > CHUNK_BYTES || offset + data.length > info.total) throw new Error('Morceau d’archive invalide.');
      if (!offset && data.length >= 4 && data.readUInt32LE(0) !== 0x04034b50) throw new Error('Ce fichier n’est pas une archive .zip.');
      await fs.appendFile(file, data);
      return { offset: offset + data.length };
    },
    /** Archive complète : elle prend son vrai nom. */
    async finish(query) {
      const info = describe(query), file = partial(info), target = path.join(importRoot, info.file);
      if (await received(file) !== info.total) throw new Error('Envoi incomplet : relance-le pour le reprendre.');
      const old = await fs.lstat(target).catch(() => null);
      if (old && !old.isFile()) throw new Error('Un élément de ce nom existe déjà dans le dossier d’imports.');
      if (old && query.replace !== true) throw new Error('Cette archive est déjà dans le dossier d’imports.');
      await fs.rename(file, target);
      return { file: info.file, size: info.total };
    }
  };
}

/** Routes d'envoi. `context()` donne { importRoot } ou null, `exclusive` met la fin en file avec les autres opérations. */
function mountModUploads(app, { verifyAdmin, writable, context, exclusive, onError, freeBytes }) {
  const express = require('express');
  const base = '/api/server-manager/content/upload';
  const raw = express.raw({ type: 'application/octet-stream', limit: CHUNK_BYTES, inflate: false });
  const busy = new Set();
  const guard = async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!(await verifyAdmin(req).catch(() => false))) return res.status(401).json({ error: 'Connexion administrateur requise.' });
    if (!writable()) return res.status(503).json({ error: 'Installation de mods désactivée : configuration et essais Windows requis.' });
    const ctx = context();
    if (!ctx || !path.isAbsolute(ctx.importRoot || '') || !(await fs.stat(ctx.importRoot).catch(() => null))?.isDirectory()) {
      return res.status(503).json({ error: 'Dossier d’imports introuvable sur le PC serveur.' });
    }
    req.modUploads = createUploads({ importRoot: ctx.importRoot, freeBytes });
    next();
  };
  const run = fn => async (req, res) => {
    try { res.json(await fn(req)); } catch (e) { onError(res, e, 'Envoi refusé par le PC serveur.'); }
  };
  app.get(base, guard, run(req => req.modUploads.status(req.query)));
  // L'administrateur est vérifié avant de lire le morceau.
  app.put(base, guard, raw, async (req, res) => {
    const key = [req.query.name, req.query.size, req.query.modified].join('|');
    if (busy.has(key)) return res.status(409).json({ error: 'Un morceau de cette archive est déjà en cours d’écriture.' });
    busy.add(key);
    try { await run(() => req.modUploads.append(req.query, req.body))(req, res); } finally { busy.delete(key); }
  });
  app.post(base + '/finish', guard, run(req => exclusive(() => req.modUploads.finish(req.body || {}))));
}

module.exports = { createUploads, mountModUploads, archiveName, CHUNK_BYTES };
