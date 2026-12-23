'use strict';
// Place libre des disques du PC serveur, pour l'onglet Mods de GDSP Race Control.
// La réponse ne contient que la lettre du disque et ce que GDSP y range : aucun chemin.
const nodeFs = require('node:fs/promises');
const nodePath = require('node:path');

const LETTERS = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(l => l + ':\\');
const TIMEOUT_MS = 4000;

function createDiskSpace({ fs = nodeFs, platform = process.platform, timeoutMs = TIMEOUT_MS } = {}) {
  const path = platform === 'win32' ? nodePath.win32 : nodePath.posix;
  // Un lecteur réseau éteint peut bloquer longtemps : tant que sa lecture n'est pas
  // finie, on n'en lance pas une autre, pour ne pas occuper tous les accès disque du site.
  const pending = new Map();

  function probe(key, read) {
    if (pending.has(key)) return Promise.resolve(null);
    const work = read().catch(() => null).finally(() => pending.delete(key));
    pending.set(key, work);
    let timer;
    const late = new Promise(ok => { timer = setTimeout(ok, timeoutMs, null); });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  }

  async function volume(dir) {
    const [info, stat] = await Promise.all([fs.statfs(dir), fs.stat(dir)]);
    if (!(info.blocks > 0)) return null;
    const root = path.parse(dir).root;
    return {
      key: String(stat.dev), name: platform === 'win32' && /^[a-z]:/i.test(root) ? root.slice(0, 2).toUpperCase() : 'Disque',
      total: info.blocks * info.bsize, free: info.bavail * info.bsize
    };
  }

  // Dossier réel (jonctions suivies) ; s'il n'existe pas encore, son premier parent présent.
  async function realDir(dir) {
    for (let d = path.resolve(dir); ; d = path.dirname(d)) {
      try { return await fs.realpath(d); }
      catch (e) { if (e.code !== 'ENOENT' || path.dirname(d) === d) throw e; }
    }
  }

  // folders : [{ label, dir }], les dossiers dont GDSP se sert.
  return async function diskSpace(folders = []) {
    const wanted = folders.filter(f => f.dir && path.isAbsolute(f.dir));
    const [drives, used] = await Promise.all([
      Promise.all((platform === 'win32' ? LETTERS : []).map(l => probe(l, () => volume(l)))),
      Promise.all(wanted.map(f => probe(f.label + '|' + f.dir, async () => volume(await realDir(f.dir)))))
    ]);
    const disks = new Map();
    const add = (v, label) => {
      if (!v) return;
      if (!disks.has(v.key)) disks.set(v.key, { name: v.name, total: v.total, free: v.free, uses: [] });
      const { uses } = disks.get(v.key);
      if (label && !uses.includes(label)) uses.push(label);
    };
    drives.forEach(v => add(v));
    used.forEach((v, i) => add(v, wanted[i].label));
    return [...disks.values()].sort((a, b) => a.name.localeCompare(b.name));
  };
}

module.exports = { createDiskSpace };
