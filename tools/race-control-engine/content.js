'use strict';
// GDSP Race Control — contenu dont acServer a besoin, copié depuis les dossiers
// content d'Assetto Corsa vers content/ du dossier serveur : data.acd des
// voitures (empreintes anti-triche) et fichiers data/*.ini du circuit
// (surfaces, DRS). Rien n'est supprimé ; un fichier identique n'est pas recopié.
const fs = require('node:fs/promises');
const path = require('node:path');

async function realDir(p) {
  try { const st = await fs.stat(p); return st.isDirectory() ? await fs.realpath(p) : null; }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
async function findDir(roots, ...parts) {
  for (const root of roots) {
    if (!root || !path.isAbsolute(root)) continue;
    const dir = await realDir(path.join(root, ...parts));
    if (dir) return dir;
  }
  return null;
}
async function sameFile(a, b) {
  try {
    const [sa, sb] = await Promise.all([fs.stat(a), fs.stat(b)]);
    return sa.size === sb.size && Math.abs(sa.mtimeMs - sb.mtimeMs) < 2000;
  } catch (_) { return false; }
}
async function copyFile(src, dest, report) {
  const [rs, rd] = [await fs.realpath(src), await fs.realpath(dest).catch(() => null)];
  if (rd && rs === rd) { report.skipped++; return; } // même fichier (jonction)
  if (await sameFile(src, dest)) { report.skipped++; return; }
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.copyFile(src, dest);
  const st = await fs.stat(src);
  await fs.utimes(dest, st.atime, st.mtime).catch(() => {});
  report.copied++;
}

async function prepareServerContent({ sourceRoots, serverRoot, event }) {
  if (!serverRoot || !path.isAbsolute(serverRoot)) throw new Error('Dossier serveur non configuré.');
  const dest = path.join(serverRoot, 'content');
  const roots = (sourceRoots || []).filter(r => r && path.isAbsolute(r));
  const report = { copied: 0, skipped: 0, missing: [], warnings: [] };

  // Circuit : data/ de la variante, ou du circuit sans variante.
  const trackParts = event.layout ? ['tracks', event.track, event.layout, 'data'] : ['tracks', event.track, 'data'];
  const srcData = await findDir(roots, ...trackParts);
  const destData = path.join(dest, ...trackParts);
  if (srcData) {
    for (const name of await fs.readdir(srcData)) {
      if (!/\.ini$/i.test(name)) continue;
      const f = path.join(srcData, name);
      if ((await fs.stat(f)).isFile()) await copyFile(f, path.join(destData, name), report);
    }
  } else if (!(await realDir(destData))) {
    // Circuit à plusieurs variantes sans variante choisie : le dire plutôt que « introuvable ».
    const trackDir = event.layout ? null : await findDir(roots, 'tracks', event.track);
    const layouts = [];
    if (trackDir) {
      for (const d of await fs.readdir(trackDir, { withFileTypes: true })) {
        if (d.isDirectory() && await realDir(path.join(trackDir, d.name, 'data'))) layouts.push(d.name);
      }
    }
    if (layouts.length) report.missing.push('circuit ' + event.track + ' sans variante : choisis-en une dans l’éditeur (' + layouts.slice(0, 6).join(', ') + ')');
    else report.missing.push('circuit ' + event.track + (event.layout ? ' (' + event.layout + ')' : '') + (trackDir ? ' : dossier data introuvable' : ''));
  }

  // Voitures : data.acd (ou rien si la voiture a un dossier data/ non packé).
  for (const model of [...new Set(event.cars.map(c => c.model))]) {
    const src = await findDir(roots, 'cars', model);
    const destCar = path.join(dest, 'cars', model);
    if (!src) {
      if (!(await realDir(destCar))) report.missing.push('voiture ' + model);
      continue;
    }
    const acd = path.join(src, 'data.acd');
    try { await fs.access(acd); await copyFile(acd, path.join(destCar, 'data.acd'), report); }
    catch (e) {
      if (e.code !== 'ENOENT') throw e;
      await fs.mkdir(destCar, { recursive: true });
      report.warnings.push(model + ' : pas de data.acd, empreinte de la voiture non contrôlée');
    }
  }
  return report;
}

module.exports = { prepareServerContent };
