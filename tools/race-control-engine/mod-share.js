'use strict';
// GDSP Race Control — mods d'un événement partagés aux pilotes : archives .zip
// préparées depuis les dossiers content, page publique /mods/<événement> avec
// installation en un clic par Content Manager. acServer lancé seul ne transmet
// pas de liens à CM (« Install missing content » demande CM côté serveur).
// Rien n'est public sans un partage explicite ; le contenu Kunos est exclu.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { buildModZip, detectOfficialKunosContent, locateModDir, readModVersion } = require('../server-manager/missing-content');

const FREE_MARGIN = 2 * 1024 ** 3;
const VALID_KEY = /^(car|track)-(?!\.)(?!.*\.\.)[a-zA-Z0-9_. -]{1,120}$/;
const keyOf = m => m.kind + '-' + m.id;

/** Mods dont un pilote a besoin pour cet événement. */
function requiredMods(event) {
  const out = [{ kind: 'track', id: event.track }, ...[...new Set(event.cars.map(c => c.model))].map(id => ({ kind: 'car', id }))];
  const rc = event.raceControl || {}, st = rc.settings || {};
  if (rc.mode === 'event' && st.aiPaceMode === 'ghost' && st.aiPaceModel && !out.some(m => m.kind === 'car' && m.id === st.aiPaceModel)) {
    out.push({ kind: 'car', id: st.aiPaceModel, pace: true });
  }
  return out;
}

/** Empreinte rapide d'un dossier de mod : change si un fichier est ajouté, retiré ou modifié. */
async function fingerprint(dir) {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  const walk = async (d, rel) => {
    for (const e of (await fs.readdir(d, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isSymbolicLink() || e.name.startsWith('.')) continue;
      const full = path.join(d, e.name), name = rel + '/' + e.name;
      if (e.isDirectory()) { await walk(full, name); continue; }
      if (!e.isFile()) continue;
      const st = await fs.stat(full);
      bytes += st.size; hash.update(name + '|' + st.size + '|' + Math.round(st.mtimeMs) + '\n');
    }
  };
  await walk(dir, '');
  return { bytes, stamp: hash.digest('hex').slice(0, 24) };
}

function createModShare({ dir, roots, getEvent, freeBytes }) {
  const file = path.join(dir, 'share.json');
  const free = freeBytes || (async d => { const s = await fs.statfs(d); return s.bavail * s.bsize; });
  async function read() {
    try {
      const d = JSON.parse(await fs.readFile(file, 'utf8'));
      return { events: d.events || {}, mods: d.mods || {} };
    } catch (e) { if (e.code === 'ENOENT') return { events: {}, mods: {} }; throw e; }
  }
  async function write(data) {
    await fs.mkdir(dir, { recursive: true });
    const tmp = file + '.' + crypto.randomUUID() + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
    await fs.rename(tmp, file);
  }
  const zipOf = key => path.join(dir, key + '.zip');
  const zipReady = async key => !!(await fs.stat(zipOf(key)).catch(() => null))?.isFile();

  async function inspect(mod) {
    const found = await locateModDir(mod.kind, mod.id, roots());
    if (!found) return { ...mod, state: 'missing' };
    if (await detectOfficialKunosContent(mod.kind, mod.id, found)) return { ...mod, state: 'kunos' };
    return { ...mod, state: 'mod', dir: found };
  }

  /** État du partage pour la page admin. */
  async function status(event) {
    const data = await read(), items = [];
    for (const mod of requiredMods(event)) {
      const { dir: found, ...item } = await inspect(mod);
      if (item.state === 'mod') {
        const saved = data.mods[keyOf(mod)], print = await fingerprint(found), ready = !!saved && await zipReady(keyOf(mod));
        Object.assign(item, { size: ready ? saved.size : print.bytes, state: !ready ? 'todo' : saved.stamp === print.stamp ? 'ready' : 'outdated' });
      }
      items.push(item);
    }
    return { shared: !!data.events[event.id], items };
  }

  /** Prépare les archives manquantes ou anciennes, puis ouvre la page publique. */
  async function publish(event) {
    const data = await read(), refused = [];
    await fs.mkdir(dir, { recursive: true });
    for (const mod of requiredMods(event)) {
      const item = await inspect(mod), key = keyOf(mod);
      if (item.state !== 'mod') continue;
      const print = await fingerprint(item.dir);
      if (data.mods[key] && data.mods[key].stamp === print.stamp && await zipReady(key)) continue;
      if (await free(dir) < print.bytes + FREE_MARGIN) throw new Error('Pas assez de place sur le disque du PC serveur pour préparer ' + mod.id + '.');
      try {
        const built = await buildModZip(item.dir, 'content/' + (mod.kind === 'car' ? 'cars' : 'tracks') + '/' + mod.id, zipOf(key));
        data.mods[key] = { size: built.bytes, stamp: print.stamp, version: await readModVersion(mod.kind, item.dir) };
      } catch (e) {
        if (e.code !== 'MOD_TOO_LARGE' && e.code !== 'MOD_TOO_MANY_FILES') throw e;
        // Une ancienne archive ne doit pas rester proposée à la place du mod actuel.
        delete data.mods[key]; await fs.rm(zipOf(key), { force: true });
        refused.push(mod.id + (e.code === 'MOD_TOO_LARGE' ? ' (plus de 3 Go)' : ' (trop de fichiers)'));
      }
      await write(data);
    }
    data.events[event.id] = { at: new Date().toISOString() };
    await write(data);
    return { ...await status(event), refused };
  }

  /** Mods encore demandés par un événement partagé. */
  async function neededKeys(data) {
    const keys = new Set();
    for (const id of Object.keys(data.events)) {
      const ev = await getEvent(id);
      if (ev) for (const m of requiredMods(ev)) keys.add(keyOf(m));
    }
    return keys;
  }

  /** Ferme la page et efface les archives dont aucun autre événement partagé n'a besoin. */
  async function unpublish(eventId) {
    const data = await read();
    if (!data.events[eventId]) return { shared: false, freed: 0 };
    delete data.events[eventId];
    const keep = await neededKeys(data);
    let freed = 0;
    for (const key of Object.keys(data.mods)) {
      if (keep.has(key) || !VALID_KEY.test(key)) continue;
      freed += data.mods[key].size || 0;
      await fs.rm(zipOf(key), { force: true });
      delete data.mods[key];
    }
    await write(data);
    return { shared: false, freed };
  }

  /** Contenu de la page publique, ou null si l'événement n'est pas partagé. */
  async function publicList(eventId) {
    const data = await read(), event = data.events[eventId] ? await getEvent(eventId) : null;
    if (!event) return null;
    const items = [];
    for (const mod of requiredMods(event)) {
      const key = keyOf(mod), saved = data.mods[key];
      if (saved && await zipReady(key)) items.push({ ...mod, key, size: saved.size, version: saved.version || '' });
      else items.push({ ...mod, kunos: (await inspect(mod)).state === 'kunos' });
    }
    return { name: event.name, track: event.track, layout: event.layout, items };
  }

  /** Archive publique : seulement si un événement partagé en a besoin. */
  async function resolve(key) {
    if (!VALID_KEY.test(String(key || ''))) return null;
    const data = await read();
    if (!data.mods[key] || !(await neededKeys(data)).has(key) || !(await zipReady(key))) return null;
    return { path: zipOf(key), filename: key.replace(/^(car|track)-/, '') + '.zip' };
  }

  return { status, publish, unpublish, publicList, resolve };
}

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const size = n => (n >= 1e9 ? (n / 1e9).toFixed(2) + ' Go' : Math.max(1, Math.round(n / 1e6)) + ' Mo').replace('.', ',');

/** Page des pilotes. `origin` : adresse publique du site, lue par Content Manager. */
function renderPage(list, origin) {
  const url = i => origin + '/api/public/rc-mods/' + encodeURIComponent(i.key) + '.zip';
  const cm = items => 'acmanager://install?' + items.map(i => 'url=' + encodeURIComponent(url(i))).join('&');
  const ready = list.items.filter(i => i.key), kind = i => (i.kind === 'track' ? 'Circuit' : i.pace ? 'Pace car fantôme' : 'Voiture');
  const rows = list.items.map(i => '<li><div><b>' + esc(i.id) + '</b><span>' + kind(i) + (i.version ? ' · version ' + esc(i.version) : '') + (i.key ? ' · ' + size(i.size) : '') + '</span></div>'
    + (i.key ? '<div class="acts"><a class="btn" href="' + esc(cm([i])) + '">Installer</a><a class="btn alt" href="' + esc(url(i)) + '">.zip</a></div>'
      : '<em>' + (i.kunos ? 'fourni avec le jeu ou ses DLC' : 'à demander à l’organisateur') + '</em>') + '</li>').join('');
  return '<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">'
    + '<title>Mods · ' + esc(list.name) + ' | GDSP</title><style>'
    + '*{box-sizing:border-box}body{margin:0;font-family:"Segoe UI",system-ui,sans-serif;background:#e9e0cb;color:#102a32;line-height:1.5}'
    + 'header{background:#102a32;color:#f4ecd8;border-bottom:5px solid #9c3021;padding:18px 16px}header p{margin:0;color:#d7a347;font-size:.8rem;font-weight:700;letter-spacing:2px;text-transform:uppercase}'
    + 'h1{margin:0;font:normal clamp(1.4rem,5vw,2rem) Impact,"Arial Narrow Bold",sans-serif;text-transform:uppercase}main,header>div{max-width:760px;margin:0 auto}main{padding:20px 16px 50px}'
    + 'ul{list-style:none;margin:16px 0;padding:0}li{display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between;align-items:center;background:#f8f2e4;border:1px solid #bdb09a;border-radius:10px;padding:12px 14px;margin-bottom:8px}'
    + 'li b{display:block;overflow-wrap:anywhere}li span,li em,.note{color:#586260;font-size:.88rem}.acts{display:flex;gap:8px}'
    + '.btn{background:#d7a347;color:#102a32;font-weight:700;text-decoration:none;border-radius:8px;padding:9px 14px}.btn.alt{background:#102a32;color:#f4ecd8}.all{display:inline-block;font-size:1.05rem;padding:12px 20px}'
    + '</style></head><body><header><div><p>GDSP · Mods à installer</p><h1>' + esc(list.name) + '</h1></div></header><main>'
    + '<p>' + esc(list.track) + (list.layout ? ' · ' + esc(list.layout) : '') + '</p>'
    + (ready.length ? '<a class="btn all" href="' + esc(cm(ready)) + '">Tout installer avec Content Manager</a><p class="note">Le navigateur demande d’ouvrir Content Manager : accepte, puis confirme l’installation dans CM. Un mod que tu as déjà n’a pas besoin d’être réinstallé.</p>' : '<p>Aucun mod à télécharger ici.</p>')
    + '<ul>' + rows + '</ul><p class="note">Sans Content Manager : télécharge les .zip et extrais-les dans le dossier d’Assetto Corsa.</p></main></body></html>';
}

module.exports = { createModShare, requiredMods, renderPage };
