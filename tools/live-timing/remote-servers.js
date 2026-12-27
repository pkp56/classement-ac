'use strict';
/**
 * Serveurs distants suivis sur le Live (AssettoHosting…), ajoutés depuis GDSP
 * Race Control. Chacun est lu par son port HTTP public (voir http-source.js).
 * La liste est un petit fichier JSON : ni .env ni redémarrage du site.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_SERVERS = 5;
const ID_RE = /^ah-[a-f0-9]{8}$/;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

/**
 * Lien « Join » (acmanager://, acstuff.club), adresse http(s) ou « ip:port » →
 * « http://ip:port ». L'ordre des paramètres du lien ne compte pas. null si ce
 * n'est pas l'adresse d'un serveur AC.
 */
function normalizeLiveSource(raw) {
  let v = String(raw || '').trim().replace(/&amp;/gi, '&');
  if (!v) return null;
  const query = v.indexOf('?');
  const params = query >= 0 ? new URLSearchParams(v.slice(query + 1).split('#')[0]) : null;
  const ip = params && params.get('ip');
  if (ip) {
    const port = params.get('httpPort') || '';
    if (port && !/^\d{1,5}$/.test(port)) return null;
    v = 'http://' + ip.trim() + (port ? ':' + port : '');
  }
  // Autre schéma (ftp:, ws:, acmanager: sans adresse…) : ce n'est pas un serveur AC.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) && !/^https?:\/\//i.test(v)) return null;
  if (!/^https?:\/\//i.test(v)) v = 'http://' + v;
  try {
    const u = new URL(v);
    if (!/^https?:$/.test(u.protocol) || !u.hostname) return null;
    return u.origin.replace(/\/+$/, '');
  } catch (e) { return null; }
}

/** Adresse à enregistrer : le port HTTP est obligatoire, sinon rien ne répondrait. */
function checkedUrl(link) {
  const url = normalizeLiveSource(link);
  if (!url) throw fail('Lien non reconnu. Colle le lien « Join » du serveur, ou son adresse ip:port HTTP.');
  if (!new URL(url).port) throw fail('Il manque le port HTTP dans ce lien. Copie le lien « Join » complet, avec httpPort.');
  return url;
}

function createRemoteServers({ file, createSource }) {
  const sources = new Map(); // id → { url, source }
  let list = null, unreadable = false;

  function read() {
    if (list) return list;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      list = (Array.isArray(data.servers) ? data.servers : [])
        .filter(s => s && ID_RE.test(s.id) && normalizeLiveSource(s.url) === s.url)
        .slice(0, MAX_SERVERS).map(s => ({ id: s.id, name: String(s.name || '').slice(0, 40) || 'AssettoHosting', url: s.url }));
    } catch (e) {
      if (e.code !== 'ENOENT') { unreadable = true; console.error('live-timing: liste des serveurs distants illisible —', e.message); }
      list = [];
    }
    return list;
  }
  function write(next) {
    // Un fichier abîmé n'est jamais écrasé en silence.
    if (unreadable) throw fail('La liste des serveurs est illisible sur le PC serveur : live-servers.json est à corriger ou à supprimer.', 409);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + crypto.randomUUID() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ servers: next }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    list = next;
    sync();
  }
  /** Une lecture en cours par serveur de la liste, aucune pour les autres. */
  function sync() {
    const wanted = new Map(read().map(s => [s.id, s]));
    for (const [id, item] of sources) {
      if (wanted.has(id) && wanted.get(id).url === item.url) continue;
      item.source.stop(); sources.delete(id);
    }
    for (const s of wanted.values()) {
      if (!sources.has(s.id)) sources.set(s.id, { url: s.url, source: createSource(s).start() });
    }
  }

  return {
    start: sync,
    list: () => read().map(s => ({ ...s })),
    has: id => read().some(s => s.id === id),
    snapshot(id) {
      const item = sources.get(id), saved = read().find(s => s.id === id);
      return item && saved ? item.source.snapshot() : null;
    },
    save({ id, name, link }) {
      const current = read(), url = checkedUrl(link);
      const label = String(name || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40) || 'AssettoHosting';
      if (id && !current.some(s => s.id === id)) throw fail('Ce serveur n’est plus dans la liste.', 404);
      if (current.some(s => s.url === url && s.id !== id)) throw fail('Ce serveur est déjà dans la liste.');
      if (!id && current.length >= MAX_SERVERS) throw fail('Pas plus de ' + MAX_SERVERS + ' serveurs : retires-en un d’abord.');
      const server = { id: id || 'ah-' + crypto.randomBytes(4).toString('hex'), name: label, url };
      write(id ? current.map(s => (s.id === id ? server : s)) : current.concat(server));
      return server;
    },
    remove(id) {
      const current = read();
      if (!current.some(s => s.id === id)) throw fail('Ce serveur n’est plus dans la liste.', 404);
      write(current.filter(s => s.id !== id));
    }
  };
}

/** Routes d'administration (onglet Serveurs de GDSP Race Control). */
function mountRemoteServers(app, { verifyAdmin, servers, enabled }) {
  const guard = handler => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!(await verifyAdmin(req))) return res.status(401).json({ error: 'Connexion administrateur requise.' });
    try { res.json(await handler(req)); }
    catch (e) {
      if (!e.status) console.error('live-timing: serveurs distants —', e.message);
      res.status(e.status || 500).json({ error: e.status ? e.message : 'Enregistrement impossible sur le PC serveur.' });
    }
  };
  const view = () => ({
    enabled: enabled(), max: MAX_SERVERS,
    servers: servers.list().map(s => {
      const snap = servers.snapshot(s.id), st = snap && snap.status || {};
      return {
        ...s, state: st.status === 'live' ? 'live' : st.error ? 'offline' : 'waiting',
        server: snap && st.lastOkAgoMs != null ? snap.server.name : '', track: snap && snap.server.track || '',
        session: snap && snap.session.type || '', drivers: snap ? snap.cars.length : 0, hint: st.hint || ''
      };
    })
  });
  app.get('/api/rc/live-servers', guard(() => view()));
  app.post('/api/rc/live-servers', guard(req => {
    const { id, name, link } = req.body || {};
    const saved = servers.save({ id: id ? String(id) : '', name, link });
    return { ...view(), savedId: saved.id };
  }));
  app.delete('/api/rc/live-servers/:id', guard(req => { servers.remove(String(req.params.id)); return view(); }));
}

module.exports = { normalizeLiveSource, createRemoteServers, mountRemoteServers, MAX_SERVERS };
