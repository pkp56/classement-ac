'use strict';
// Agent replays : un petit programme sur le PC de jeu envoie ici les .acreplay.
// Il s'authentifie avec une clé dédiée (pas le mot de passe admin) qui ne permet que de
// lire la liste des courses publiées et de déposer le replay ou la vidéo d'une course.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');

const sha256 = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const SLUG = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,100}$/;
const seconds = ts => { const n = Number(ts); return Number.isFinite(n) && n > 0 ? Math.round(n > 1e11 ? n / 1000 : n) : null; };

function createKeyStore(file) {
  let lastSeen = null;
  const read = () => {
    try { const k = JSON.parse(fs.readFileSync(file, 'utf8')); return /^[0-9a-f]{64}$/.test(k.hash) ? k : null; }
    catch (e) { if (e.code !== 'ENOENT') console.error('agent replays : clé illisible —', e.message); return null; }
  };
  return {
    status() { const k = read(); return { configured: !!k, createdAt: k ? k.createdAt : null, lastSeen }; },
    // La clé n'est montrée qu'une fois ; seul son condensé est conservé.
    create() {
      const key = crypto.randomBytes(32).toString('base64url');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ hash: sha256(key), createdAt: new Date().toISOString() }) + '\n', { mode: 0o600 });
      lastSeen = null;
      return key;
    },
    revoke() { fs.rmSync(file, { force: true }); lastSeen = null; },
    verify(key) {
      const k = read();
      if (!k || typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) return false;
      const ok = crypto.timingSafeEqual(Buffer.from(sha256(key), 'hex'), Buffer.from(k.hash, 'hex'));
      if (ok) lastSeen = new Date().toISOString();
      return ok;
    }
  };
}

// Mêmes numéros que le site : manche = rang de la date, course = rang dans la manche.
function publishedRaces(event, files = new Set(), videos = new Set()) {
  const days = new Map();
  for (const s of Array.isArray(event.sessions) ? event.sessions : []) {
    if (!s || !s.date) continue;
    const day = String(s.date).slice(0, 10);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(s);
  }
  const out = [];
  [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).forEach(([, list], i) => {
    list.filter(s => s.type === 'RACE').sort((a, b) => String(a.date).localeCompare(String(b.date))).forEach((s, n) => {
      const saved = Date.parse(s.date) / 1000;
      if (!Number.isFinite(saved)) return;
      const end = seconds(s.lastLap) || Math.round(saved);
      const name = `${event.slug}-m${i + 1}-course-${n + 1}.acreplay`;
      out.push({ slug: event.slug, event: event.name, round: i + 1, course: n + 1, track: String(s.track || ''), layout: String(s.trackConfig || ''),
        start: seconds(s.raceStart), end, pilots: (Array.isArray(s.pilots) ? s.pilots : []).map(String), name, onSite: files.has(name),
        videoOnSite: videos.has(name.replace(/\.acreplay$/, '.mp4')) });
    });
  });
  return out;
}

function mountReplayAgent(app, { keys, getEvents, verifyAdmin, dir, maxBytes, uploadsEnabled, onStored = () => {}, videoDir = null, videoMaxBytes = 0 }) {
  const fail = (res, status, error, code) => res.status(status).json(code ? { error, code } : { error });
  const admin = handler => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!(await verifyAdmin(req))) return fail(res, 401, 'Connexion administrateur requise.');
    try { return handler(req, res); } catch (e) { console.error('agent replays :', e.message); return fail(res, 500, 'Opération impossible sur la clé.'); }
  };
  app.get('/api/admin/replay-agent/key', admin((_req, res) => res.json(keys.status())));
  app.post('/api/admin/replay-agent/key', admin((_req, res) => res.status(201).json({ key: keys.create(), ...keys.status() })));
  app.delete('/api/admin/replay-agent/key', admin((_req, res) => { keys.revoke(); res.json(keys.status()); }));

  const agent = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!keys.verify(req.get('X-GDSP-Agent-Key'))) return fail(res, 401, 'Clé de l’agent refusée. Crée une nouvelle clé sur la page Replays du site.', 'bad-key');
    return next();
  };
  app.get('/api/agent/races', agent, async (_req, res) => {
    try {
      const files = new Set(await fs.promises.readdir(dir).catch(() => []));
      const videos = new Set(videoDir ? await fs.promises.readdir(videoDir).catch(() => []) : []);
      const races = (await getEvents()).flatMap(ev => publishedRaces(ev, files, videos));
      res.json({ uploadsEnabled: uploadsEnabled(), maxBytes, videoMaxBytes, races });
    } catch (e) { console.error('agent replays :', e.message); fail(res, 503, 'Liste des courses indisponible.'); }
  });

  // Même dépôt pour les deux fichiers d'une course ; seuls le dossier, le plafond et l'extension changent.
  const deposit = ({ dir, maxBytes, ext, label, allowed = () => true, onStored = () => {} }) => async (req, res) => {
    const slug = String(req.query.slug || ''), round = Number(req.query.round), course = Number(req.query.course);
    const expected = String(req.get('X-Content-SHA256') || ''), size = Number(req.get('Content-Length'));
    // Le refus part sans lire le corps : fermer la connexion évite de recevoir 800 Mo pour rien.
    const refuse = (...a) => { res.set('Connection', 'close'); return fail(res, ...a); };
    if (!SLUG.test(slug) || !Number.isInteger(round) || round < 1 || round > 99 || !Number.isInteger(course) || course < 1 || course > 10 || !/^[0-9a-f]{64}$/.test(expected) || !(size > 0)) return refuse(400, 'Envoi invalide.');
    if (!allowed()) return refuse(409, 'Les nouveaux envois de replays sont désactivés sur la page Replays du site.', 'uploads-disabled');
    if (size > maxBytes) return refuse(413, `${label} : fichier trop volumineux pour le site.`);
    const race = `${slug}-m${round}-course-${course}`, name = race + ext, target = path.join(dir, name);
    const temp = path.join(dir, `.agent-${crypto.randomUUID()}.tmp`);
    try {
      const known = (await getEvents()).flatMap(ev => publishedRaces(ev)).some(r => r.name === race + '.acreplay');
      if (!known) return refuse(404, 'Cette course n’est pas publiée sur le site.');
      const old = await fs.promises.lstat(target).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
      if (old && (!old.isFile() || req.query.replace !== '1')) return refuse(409, `${label} : un fichier existe déjà pour cette course.`, 'exists');
      await fs.promises.mkdir(dir, { recursive: true });
      const hash = crypto.createHash('sha256');
      let received = 0;
      await pipeline(req, new Transform({ transform(chunk, _enc, cb) {
        received += chunk.length;
        if (received > maxBytes) return cb(new Error('trop volumineux'));
        hash.update(chunk); return cb(null, chunk);
      } }), fs.createWriteStream(temp, { flags: 'wx' }));
      if (received !== size || hash.digest('hex') !== expected) {
        await fs.promises.rm(temp, { force: true });
        return fail(res, 422, 'Le fichier reçu est abîmé. Relance l’envoi.', 'bad-hash');
      }
      if (ext === '.mp4') {
        const fd = await fs.promises.open(temp), head = Buffer.alloc(8);
        try { await fd.read(head, 0, 8, 0); } finally { await fd.close(); }
        if (head.toString('latin1', 4, 8) !== 'ftyp') {
          await fs.promises.rm(temp, { force: true });
          return fail(res, 400, 'Ce fichier n’est pas une vidéo MP4.');
        }
      }
      await fs.promises.rename(temp, target);
      onStored(name);
      return res.status(201).json({ ok: true, name, size: received, sha256: expected });
    } catch (e) {
      console.error('agent replays : envoi échoué —', e.message);
      if (!res.headersSent && !res.destroyed) refuse(500, 'Impossible d’enregistrer le fichier.');
      return undefined;
    } finally { await fs.promises.rm(temp, { force: true }).catch(() => {}); }
  };
  app.put('/api/agent/replay', agent, deposit({ dir, maxBytes, ext: '.acreplay', label: 'Replay', allowed: uploadsEnabled, onStored }));
  if (videoDir) app.put('/api/agent/video', agent, deposit({ dir: videoDir, maxBytes: videoMaxBytes, ext: '.mp4', label: 'Vidéo' }));
}

module.exports = { createKeyStore, publishedRaces, mountReplayAgent };
