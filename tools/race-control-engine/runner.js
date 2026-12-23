'use strict';
// GDSP Race Control — lancement, arrêt, état et journal de CM1/CM2.
// Le site écrit ses propres fichiers dans <serveur>\gdsp-race-control\cm1|cm2,
// lance acServer.exe avec sa sortie dans un fichier journal, et n'arrête que
// le processus identifié (chemin, date de création, empreinte de commande).
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { identify } = require('../server-manager/process-identity');
const { SERVERS } = require('./profiles');
const build = require('./build');
const { prepareServerContent } = require('./content');

const READY = /lobby registration successful|listening on port|server started/i;
const MAX_LOGS = 20;

function createRunner({ serverRoot, adapter, platform = process.platform, now = () => Date.now() }) {
  if (!serverRoot || !path.isAbsolute(serverRoot)) throw new Error('Dossier serveur non configuré.');
  const winRoot = path.win32.normalize(serverRoot);
  const dirFor = id => {
    if (!SERVERS[id]) throw new Error('Serveur inconnu.');
    return path.join(serverRoot, 'gdsp-race-control', SERVERS[id].dir);
  };
  const stateFile = id => path.join(dirFor(id), 'state.json');
  async function readState(id) {
    try { return JSON.parse(await fs.readFile(stateFile(id), 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  async function writeState(id, state) {
    await fs.mkdir(dirFor(id), { recursive: true });
    await fs.writeFile(stateFile(id), JSON.stringify(state, null, 2), 'utf8');
  }
  async function processes() {
    if (platform !== 'win32') return { available: false, reason: 'Lancement possible uniquement sur le PC Windows des serveurs.' };
    let rows;
    try { rows = await adapter.list(); } catch (_) { return { available: false, reason: 'Impossible de lire les processus acServer.' }; }
    const result = identify({ root: winRoot, processes: rows });
    if (result.ambiguous) return { available: false, reason: 'Un acServer inconnu tourne sur le PC : aucune action par sécurité.', rows };
    return { available: true, result, rows };
  }
  async function readLogTail(id, state, maxBytes = 48 * 1024) {
    if (!state || !state.log || !/^[0-9TZ_-]+\.log$/.test(state.log)) return '';
    const file = path.join(dirFor(id), 'logs', state.log);
    let handle;
    try {
      handle = await fs.open(file, 'r');
      const { size } = await handle.stat();
      const start = Math.max(0, size - maxBytes), length = size - start;
      const buf = Buffer.alloc(length);
      await handle.read(buf, 0, length, start);
      let text = buf.toString('utf8');
      if (start > 0) text = text.slice(text.indexOf('\n') + 1);
      return text;
    } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
    finally { if (handle) await handle.close(); }
  }
  // Début du journal : la ligne « serveur prêt » d'acServer y reste même quand
  // la fin du journal ne contient plus que les requêtes JSON des pilotes.
  async function readLogHead(id, state, maxBytes = 64 * 1024) {
    if (!state || !state.log || !/^[0-9TZ_-]+\.log$/.test(state.log)) return '';
    let handle;
    try {
      handle = await fs.open(path.join(dirFor(id), 'logs', state.log), 'r');
      const buf = Buffer.alloc(maxBytes);
      const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
      return buf.subarray(0, bytesRead).toString('utf8');
    } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
    finally { if (handle) await handle.close(); }
  }
  function phaseOf(found, state, tail, head = '') {
    if (found) {
      if (found.origin === 'cm') return 'running-cm';
      return READY.test(tail) || READY.test(head) ? 'running' : 'starting';
    }
    if (state && state.startedAt && !state.stopRequested) return 'crashed';
    return 'stopped';
  }
  async function status() {
    const proc = await processes();
    const out = {};
    for (const id of Object.keys(SERVERS)) {
      const state = await readState(id);
      const tail = await readLogTail(id, state, 16 * 1024);
      const head = READY.test(tail) ? '' : await readLogHead(id, state);
      const found = proc.available && proc.result.servers[id].length === 1 ? proc.result.servers[id][0] : null;
      out[id] = {
        id, label: SERVERS[id].label,
        available: proc.available, reason: proc.available ? '' : proc.reason,
        phase: proc.available ? phaseOf(found, state, tail, head) : 'unknown',
        eventId: state && state.eventId || '', eventName: state && state.eventName || '',
        startedAt: state && state.startedAt || null,
        lastLines: tail.split(/\r?\n/).filter(Boolean).slice(-8)
      };
    }
    return out;
  }
  function files(id, event, profile, opts = {}) {
    const dir = dirFor(id);
    const welcomePath = path.join(dir, 'welcome.txt');
    return {
      dir, welcomePath,
      cfg: build.buildServerCfg(event, profile, { welcomePath }),
      entry: build.buildEntryList(event),
      welcome: build.buildWelcome(event, opts)
    };
  }
  function preview(id, event, profile, opts = {}) {
    const f = files(id, event, profile, opts);
    return { serverCfg: build.maskSecrets(f.cfg), entryList: f.entry, cspConfig: build.buildCspConfig(event, opts), scriptUrl: build.scriptUrlFor(event, opts) };
  }
  async function start(id, event, profile, { sourceRoots = [], origin = '' } = {}) {
    const proc = await processes();
    if (!proc.available) throw new Error(proc.reason);
    if (proc.result.servers[id].length) throw new Error(SERVERS[id].label + ' tourne déjà : arrête-le avant de lancer un autre événement.');
    const content = await prepareServerContent({ sourceRoots, serverRoot, event });
    if (content.missing.length) throw new Error('Contenu introuvable dans tes dossiers content : ' + content.missing.join(', ') + '.');
    const rc = event.raceControl || {};
    if (rc.mode === 'event' && !build.scriptUrlFor(event, { origin })) throw new Error('Adresse publique du site inconnue : ajoute PUBLIC_SITE_URL dans la configuration du site.');
    const f = files(id, event, profile, { origin });
    const logs = path.join(f.dir, 'logs');
    await fs.mkdir(logs, { recursive: true });
    const cfgFile = path.join(f.dir, 'server_cfg.ini'), entryFile = path.join(f.dir, 'entry_list.ini');
    await fs.writeFile(cfgFile, f.cfg, 'utf8');
    await fs.writeFile(entryFile, f.entry, 'utf8');
    await fs.writeFile(f.welcomePath, f.welcome, 'utf8');
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
    const logName = stamp + '.log';
    await fs.writeFile(path.join(logs, logName), `GDSP Race Control : lancement de ${SERVERS[id].label} avec « ${event.name} » (${stamp})\r\n`, 'utf8');
    await writeState(id, { eventId: event.id, eventName: event.name, startedAt: new Date(now()).toISOString(), log: logName, stopRequested: false });
    await adapter.start({ exe: path.join(serverRoot, 'acServer.exe'), args: ['-c', cfgFile, '-e', entryFile], cwd: serverRoot, logFile: path.join(logs, logName) });
    // Ménage : garder les 20 derniers journaux.
    const old = (await fs.readdir(logs)).filter(n => n.endsWith('.log')).sort().slice(0, -MAX_LOGS);
    for (const n of old) await fs.rm(path.join(logs, n), { force: true });
    return { started: true, content };
  }
  async function stop(id) {
    const proc = await processes();
    if (!proc.available) throw new Error(proc.reason);
    const found = proc.result.servers[id];
    if (found.length !== 1) throw new Error(SERVERS[id].label + ' ne tourne pas.');
    const current = proc.rows.find(p => p.pid === found[0].pid && p.creationTime === found[0].creationTime);
    if (!current || typeof current.commandLine !== 'string') throw new Error('Identité du processus indisponible.');
    const state = await readState(id);
    if (state) await writeState(id, { ...state, stopRequested: true });
    const commandHash = crypto.createHash('sha256').update(current.commandLine, 'utf8').digest('hex');
    const mode = await adapter.stopVerified({ pid: current.pid, creationTime: current.creationTime, executablePath: path.win32.join(winRoot, 'acServer.exe'), commandHash });
    return { stopped: true, mode };
  }
  async function log(id) {
    const state = await readState(id);
    return { file: state && state.log || '', text: await readLogTail(id, state) };
  }
  /** Dernier lancement : état et liste des places telle qu'elle a été écrite. */
  async function last(id) {
    const state = await readState(id);
    if (!state || !state.eventId) return null;
    const entryText = await fs.readFile(path.join(dirFor(id), 'entry_list.ini'), 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
    return entryText ? { eventId: state.eventId, eventName: state.eventName, startedAt: state.startedAt, entryText } : null;
  }
  return { status, start, stop, log, preview, last, dirFor };
}

module.exports = { createRunner, READY };
