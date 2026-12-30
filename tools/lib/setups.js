'use strict';
/*
 * Réglages de voiture (.ini d'Assetto Corsa, ou .zip de plusieurs .ini) proposés
 * dans le briefing d'un événement. Les fichiers restent sur le disque du serveur ;
 * le briefing ne contient qu'un lien « [Setup] <…/api/setups/…> ».
 *
 *  POST /api/admin/setups?name=…  corps = le fichier (administrateur)
 *  GET  /api/setups/:name         téléchargement public
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');

const LIMITS = { ini: 256 * 1024, zip: 5 * 1024 * 1024 };
const STORED = /^[0-9a-f]{12}-[A-Za-z0-9][A-Za-z0-9._ -]{0,79}\.(ini|zip)$/;

/** Nom lisible et sans danger, avec son extension, ou null. */
function cleanName(name) {
  const m = /^(.*)\.(ini|zip)$/i.exec(String(name || '').split(/[\\/]/).pop().normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
  if (!m) return null;
  const base = m[1].replace(/[^A-Za-z0-9 _-]+/g, '-').replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').slice(0, 70);
  return (base || 'setup') + '.' + m[2].toLowerCase();
}

/** Raison du refus, ou '' si le contenu correspond à l'extension. */
function refuse(name, body) {
  const ext = name.slice(-3);
  if (!Buffer.isBuffer(body) || !body.length) return 'Fichier vide.';
  if (body.length > LIMITS[ext]) return ext === 'ini' ? 'Un setup .ini ne dépasse pas 256 Ko.' : 'Le .zip dépasse 5 Mo.';
  if (ext === 'zip') return body.readUInt32LE(0) === 0x04034b50 ? '' : 'Ce fichier n’est pas un vrai .zip.';
  if (body.includes(0) || !/^\s*\[[A-Z0-9_]+\]\s*$/m.test(body.toString('latin1'))) return 'Ce fichier n’est pas un setup Assetto Corsa.';
  return '';
}

function mountSetups(app, { dir, verifyAdmin }) {
  const root = path.resolve(dir);
  app.post('/api/admin/setups', async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!(await verifyAdmin(req))) return res.status(401).json({ error: 'Connexion administrateur requise.' });
    next();
  }, express.raw({ type: 'application/octet-stream', limit: LIMITS.zip }), async (req, res) => {
    const name = cleanName(req.query.name);
    if (!name) return res.status(400).json({ error: 'Choisis un setup .ini, ou un .zip de plusieurs setups.' });
    const error = refuse(name, req.body);
    if (error) return res.status(400).json({ error });
    // Même fichier envoyé deux fois : même adresse.
    const stored = crypto.createHash('sha256').update(name).update('\0').update(req.body).digest('hex').slice(0, 12) + '-' + name;
    try {
      await fs.promises.mkdir(root, { recursive: true });
      const tmp = path.join(root, `.${crypto.randomUUID()}.tmp`);
      await fs.promises.writeFile(tmp, req.body);
      await fs.promises.rename(tmp, path.join(root, stored));
      res.status(201).json({ ok: true, name, path: '/api/setups/' + encodeURIComponent(stored) });
    } catch (e) {
      console.error('setup non enregistré :', e.message);
      res.status(500).json({ error: 'Impossible d’enregistrer le setup.' });
    }
  }, (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    res.status(err.status === 413 ? 413 : 400).json({ error: err.status === 413 ? 'Le fichier dépasse 5 Mo.' : 'Envoi illisible.' });
  });
  app.get('/api/setups/:name', (req, res) => {
    const name = req.params.name;
    if (!STORED.test(name)) return res.sendStatus(404);
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=86400' });
    res.type('application/octet-stream').attachment(name.slice(13));
    res.sendFile(path.join(root, name), err => { if (err && !res.headersSent) { res.removeHeader('Content-Disposition'); res.sendStatus(404); } });
  });
}

module.exports = { mountSetups, cleanName, refuse };
