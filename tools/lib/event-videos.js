'use strict';
// Vidéos de course (MP4) lues dans l'onglet Replay d'un événement : une vidéo
// par course (deux par manche), nommée `<slug>-m<manche>-course-<course>.mp4`.
// Comme les replays .acreplay, les fichiers restent sur le disque du serveur,
// hors du JSON de l'événement (trop volumineux pour la base). Le navigateur
// les lit en flux avec des requêtes Range (lecture, pause, déplacement).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');

const DEFAULT_MAX_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024; // 4 Go par vidéo
const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,100}$/;
const NAME_RE = /^(.+)-m(\d{1,2})-course-(\d{1,2})\.mp4$/i;

function httpError(status, message) { return Object.assign(new Error(message), { status }); }

/** Nom de fichier normalisé, ou null si la manche/course/slug est invalide. */
function videoName(slug, round, course) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return null;
  round = Number(round); course = Number(course);
  if (!Number.isInteger(round) || round < 1 || round > 99) return null;
  if (!Number.isInteger(course) || course < 1 || course > 10) return null;
  return `${slug}-m${round}-course-${course}.mp4`;
}

/** Accepte uniquement les noms produits par videoName() (aucun chemin, aucun point). */
function isVideoFilename(name) {
  if (typeof name !== 'string' || name.length > 160 || name.includes('/') || name.includes('\\')) return false;
  const parsed = NAME_RE.exec(name);
  if (!parsed || !SLUG_RE.test(parsed[1])) return false;
  return videoName(parsed[1], Number(parsed[2]), Number(parsed[3])) === name;
}

function parseVideoFilename(name) {
  if (!isVideoFilename(name)) return null;
  const m = NAME_RE.exec(name);
  return { slug: m[1], round: Number(m[2]), course: Number(m[3]) };
}

/** Un fichier envoyé est accepté s'il est annoncé comme MP4 (extension, et MIME cohérent s'il est connu). */
function isMp4Upload(originalname, mimetype) {
  if (typeof originalname !== 'string' || !/\.mp4$/i.test(originalname)) return false;
  const mime = String(mimetype || '').toLowerCase();
  return !mime || mime === 'video/mp4' || mime === 'application/octet-stream';
}

/**
 * @param {object} options
 * @param {string} options.dir dossier des vidéos (créé à la demande)
 * @param {number|string} [options.maxUploadBytes] plafond par fichier
 */
function createEventVideos(options) {
  const dir = path.resolve(String(options && options.dir || path.join(process.cwd(), 'data', 'videos')));
  const maxUploadBytes = Number(options && options.maxUploadBytes) > 0 ? Number(options.maxUploadBytes) : DEFAULT_MAX_UPLOAD_BYTES;
  const upload = multer({
    storage: multer.diskStorage({
      destination(_req, _file, cb) { fs.promises.mkdir(dir, { recursive: true }).then(() => cb(null, dir), cb); },
      filename(_req, _file, cb) { cb(null, `.upload-${crypto.randomUUID()}.tmp`); }
    }),
    limits: { fileSize: maxUploadBytes, files: 1 }
  });

  /**
   * Supprime le fichier temporaire d'un envoi refusé. Une erreur de plafond peut
   * survenir avant que le middleware n'ait renseigné `req.file` : on retrouve
   * alors les temporaires de CE dossier, sans jamais descendre dans un
   * sous-dossier ni toucher aux fichiers définitifs (noms `.upload-*.tmp`).
   */
  async function removeTempUpload(req) {
    const candidates = [];
    if (req && req.file && req.file.path) candidates.push(req.file.path);
    try {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && /^\.upload-[0-9a-f-]{36}\.tmp$/i.test(entry.name)) candidates.push(path.join(dir, entry.name));
      }
    } catch (_) { /* dossier absent : rien à nettoyer */ }
    for (const file of candidates) {
      try { await fs.promises.unlink(file); } catch (_) { /* déjà parti */ }
    }
  }

  /**
   * Supprime le temporaire d'un envoi avant de répondre. Le `finally` de la
   * route le fait aussi, mais APRÈS `res.json()` : pendant ce court intervalle,
   * un `.upload-*.tmp` subsistait dans le dossier (constaté en stress : 3 cas
   * sur 300). Le supprimer d'abord rend la réponse et le disque cohérents.
   */
  async function dropTempBeforeReply(file) {
    if (!file || !file.path) return;
    try { await fs.promises.unlink(file.path); } catch (_) { /* déjà parti */ }
  }

  async function list() {
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
    catch (err) {
      if (err.code === 'ENOENT') return { files: [], warning: 'Dossier des vidéos introuvable sur le serveur.' };
      throw err;
    }
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile() || !isVideoFilename(entry.name)) continue;
      let st;
      try { st = await fs.promises.lstat(path.join(dir, entry.name)); } catch (_) { continue; }
      if (!st.isFile() || st.isSymbolicLink()) continue;
      const parsed = parseVideoFilename(entry.name);
      files.push({ name: entry.name, slug: parsed.slug, round: parsed.round, course: parsed.course, size: st.size, modified: st.mtime.toISOString(), url: '/api/videos/' + encodeURIComponent(entry.name) });
    }
    files.sort((a, b) => a.slug.localeCompare(b.slug) || a.round - b.round || a.course - b.course);
    return { files };
  }

  /** Chemin complet d'une vidéo existante (fichier régulier uniquement), sinon null. */
  async function locate(name) {
    if (!isVideoFilename(name)) return null;
    const full = path.join(dir, name);
    let st;
    try { st = await fs.promises.lstat(full); } catch (_) { return null; }
    return st.isFile() && !st.isSymbolicLink() ? full : null;
  }

  /** Déplace le fichier temporaire de multer vers son nom définitif (remplacement atomique). */
  async function store(tmpPath, slug, round, course) {
    const name = videoName(slug, round, course);
    if (!name) throw httpError(400, 'Événement, manche ou course invalide.');
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.rename(tmpPath, path.join(dir, name));
    return name;
  }

  async function remove(name) {
    if (!isVideoFilename(name)) throw httpError(400, 'Nom de vidéo invalide.');
    const full = await locate(name);
    if (full) await fs.promises.unlink(full);
  }

  /**
   * Monte les routes sur l'application Express :
   *  GET    /api/videos                liste publique (nom, événement, manche, course, taille)
   *  GET    /api/videos/:name          flux MP4 avec Range (206) pour la lecture
   *  GET    /api/admin/videos          liste + dossier + plafond (administrateur)
   *  POST   /api/admin/videos/upload   envoi multipart « video » + eventSlug, round, course
   *  DELETE /api/admin/videos/:name    suppression (administrateur)
   */
  function mount(app, { verifyAdmin }) {
    app.get('/api/videos', async (_req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        const result = await list();
        res.json({ files: result.files, ...(result.warning ? { warning: result.warning } : {}) });
      } catch (err) {
        console.error('Video listing failed:', err.message);
        res.status(500).json({ error: 'Impossible de lire le dossier des vidéos.' });
      }
    });
    app.get('/api/videos/:name', async (req, res) => {
      let name;
      try { name = decodeURIComponent(req.params.name); } catch (_) { return res.sendStatus(400); }
      const full = await locate(name);
      if (!full) return res.sendStatus(404);
      // no-cache : revalidation ETag à chaque lecture, mais Range/206 géré par sendFile.
      res.set('Cache-Control', 'no-cache');
      res.set('X-Content-Type-Options', 'nosniff');
      res.sendFile(full, { dotfiles: 'deny' }, err => { if (err && !res.headersSent) res.sendStatus(err.status === 404 ? 404 : 500); });
    });
    app.get('/api/admin/videos', async (req, res) => {
      if (!(await verifyAdmin(req))) return res.status(401).json({ error: 'Connexion administrateur requise.' });
      res.set('Cache-Control', 'no-store');
      try {
        const result = await list();
        res.json({ files: result.files, directory: dir, maxUploadBytes, ...(result.warning ? { warning: result.warning } : {}) });
      } catch (err) {
        console.error('Video listing failed:', err.message);
        res.status(500).json({ error: 'Impossible de lire le dossier des vidéos.' });
      }
    });
    app.post('/api/admin/videos/upload', async (req, res) => {
      if (!(await verifyAdmin(req))) return res.status(401).json({ error: 'Connexion administrateur requise.' });
      upload.single('video')(req, res, async err => {
        if (err) {
          // Multer laisse son fichier temporaire sur le disque quand il refuse
          // un envoi (plafond dépassé, requête interrompue). Sans ce nettoyage,
          // un envoi de 4,1 Go rejeté laissait 4 Go de `.tmp` dans VIDEO_DIR.
          await removeTempUpload(req);
          const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
          return res.status(status).json({ error: status === 413 ? `Vidéo trop volumineuse (maximum ${Math.round(maxUploadBytes / 1073741824)} Go).` : (err.message || 'Envoi de la vidéo impossible.') });
        }
        const file = req.file;
        if (!file) return res.status(400).json({ error: 'Choisis un fichier .mp4.' });
        try {
          if (!isMp4Upload(file.originalname, file.mimetype)) {
            await dropTempBeforeReply(file);
            return res.status(400).json({ error: 'Format non pris en charge : choisis un fichier .mp4 (H.264 recommandé).' });
          }
          const slug = String(req.body && req.body.eventSlug || '');
          const name = await store(file.path, slug, Number(req.body && req.body.round), Number(req.body && req.body.course));
          const st = await fs.promises.stat(path.join(dir, name));
          await dropTempBeforeReply(file);
          res.status(201).json({ ok: true, name, size: st.size, url: '/api/videos/' + encodeURIComponent(name) });
        } catch (e) {
          console.error('Video upload failed:', e.message);
          // Le temporaire part avant la réponse, y compris pour un 400 : la liste
          // publique ne doit jamais pouvoir l'apercevoir.
          await dropTempBeforeReply(file);
          if (!res.headersSent) res.status(e.status || 500).json({ error: e.status ? e.message : 'Impossible d’enregistrer la vidéo.' });
        } finally {
          await fs.promises.unlink(file.path).catch(() => {});
        }
      });
    });
    app.delete('/api/admin/videos/:name', async (req, res) => {
      if (!(await verifyAdmin(req))) return res.status(401).json({ error: 'Connexion administrateur requise.' });
      res.set('Cache-Control', 'no-store');
      let name;
      try { name = decodeURIComponent(req.params.name); } catch (_) { return res.sendStatus(400); }
      try { await remove(name); res.json({ ok: true, name }); }
      catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Suppression impossible.' }); }
    });
  }

  return { dir, maxUploadBytes, mount, list, locate, store, remove };
}

module.exports = { createEventVideos, videoName, isVideoFilename, parseVideoFilename, isMp4Upload, DEFAULT_MAX_UPLOAD_BYTES };
