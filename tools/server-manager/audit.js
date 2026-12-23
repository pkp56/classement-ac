'use strict';
// Journal des opérations CM (repris du GDSP Race Manager) : une ligne JSON par
// action d'écriture ou de commande (enregistrement, restauration, démarrage,
// arrêt, mods, content.json). Rangé dans le dossier privé de sauvegarde, jamais
// servi tel quel. Rotation à 5 Mo : audit.jsonl, puis audit.jsonl.1 à .3.
const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_SIZE = 5 * 1024 * 1024;
const KEEP = 3;

async function rotate(file) {
  const stat = await fs.stat(file).catch(() => null);
  if (!stat || stat.size < MAX_SIZE) return;
  for (let i = KEEP - 1; i >= 1; i--) {
    await fs.rename(file + '.' + i, file + '.' + (i + 1)).catch(() => {});
  }
  await fs.rename(file, file + '.1').catch(() => {});
}

function createAudit({ dataRoot }) {
  const file = path.join(dataRoot, 'audit.jsonl');
  let queue = Promise.resolve();
  return {
    file,
    // Écritures en file : deux requêtes simultanées ne se croisent pas pendant une rotation.
    write(entry) {
      const line = JSON.stringify({
        at: new Date().toISOString(),
        user: entry.user || null,
        action: String(entry.action || ''),
        server: entry.server || null,
        result: entry.result || 'ok',
        detail: entry.detail === undefined ? null : entry.detail,
        ip: entry.ip || null
      }) + '\n';
      const run = queue.then(async () => {
        await fs.mkdir(dataRoot, { recursive: true, mode: 0o700 });
        await rotate(file);
        await fs.appendFile(file, line, { mode: 0o600 });
      });
      queue = run.catch(() => {});
      return run;
    },
    async read({ limit = 100 } = {}) {
      const max = Math.min(Math.max(Number(limit) || 100, 1), 1000);
      const text = await fs.readFile(file, 'utf8').catch(() => '');
      const lines = text.split('\n').filter(Boolean);
      return lines.slice(-max).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean).reverse();
    }
  };
}

// Nom lisible de l'action à partir de la route appelée.
function actionFor(method, routePath) {
  const p = String(routePath || '');
  if (method === 'DELETE' && /\/missing-content$/.test(p)) return 'content-json-clear';
  if (/^\/events\/[^/]+$/.test(p) && method === 'DELETE') return 'event-delete';
  if (/^\/events\/[^/]+\/mods$/.test(p)) return method === 'DELETE' ? 'mods-unshare' : 'mods-share';
  const rules = [
    [/^\/events$/, 'event-save'],
    [/^\/cut-lines$/, 'cut-lines'],
    [/^\/servers\/[^/]+\/start$/, 'start'],
    [/^\/servers\/[^/]+\/stop$/, 'stop'],
    [/^\/servers\/[^/]+\/race2$/, 'race2'],
    [/^\/servers\/[^/]+\/profile$/, 'server-settings'],
    [/^\/servers\/[^/]+\/import$/, 'server-import'],
    [/\/presets\/[^/]+\/save$/, 'save'],
    [/\/presets\/[^/]+\/race2\/save$/, 'race2'],
    [/\/presets\/[^/]+\/restore$/, 'restore'],
    [/\/presets\/[^/]+\/start$/, 'start'],
    [/\/presets\/[^/]+\/stop$/, 'stop'],
    [/\/presets\/[^/]+\/reconcile-stopped$/, 'unblock'],
    [/\/presets\/[^/]+\/missing-content\/publish$/, 'mods-publish'],
    [/\/content\/upload\/finish$/, 'mod-upload'],
    [/\/content\/extract$/, 'mod-extract'],
    [/\/content\/install$/, 'mod-install'],
    [/\/content\/rollback$/, 'mod-rollback']
  ];
  for (const [re, name] of rules) if (re.test(p)) return name;
  return null;
}

// Seuls des champs courts et sans secret du corps de requête sont gardés.
function detailFor(body, action, responseBody, routePath = '') {
  const src = body && typeof body === 'object' ? body : {};
  const out = {};
  for (const key of ['name', 'file', 'folder', 'kind', 'id', 'historyId', 'eventId', 'track', 'layout']) {
    if (typeof src[key] === 'string' && src[key]) out[key] = src[key].slice(0, 160);
  }
  const event = /^\/events\/([a-z0-9-]{1,48})(?:\/|$)/.exec(String(routePath));
  if (event) out.eventId = event[1];
  if (action === 'race2' && ['time', 'laps'].includes(src.mode)) out.format = String(src.value || '').slice(0, 8) + (src.mode === 'laps' ? ' tours' : ' min');
  if (action === 'mod-install') out.replace = src.replace === true;
  if (action === 'race2' && src.raceMode && typeof src.raceMode === 'object') out.format = String(src.raceMode.value || '').slice(0, 8) + (src.raceMode.mode === 'laps' ? ' tours' : ' min');
  if (action === 'save') {
    out.changes = (Array.isArray(src.configChanges) ? src.configChanges.length : 0) + (Array.isArray(src.entryChanges) ? src.entryChanges.length : 0);
    if (typeof src.cspConfig === 'string') out.csp = true;
  }
  if (responseBody && typeof responseBody.error === 'string') out.error = responseBody.error.slice(0, 300);
  return Object.keys(out).length ? out : null;
}

module.exports = { createAudit, actionFor, detailFor, MAX_SIZE };
