'use strict';
// Monde temporaire pour les tests d'import de mods (repris du GDSP Race Manager).
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function makeWorld() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'gdsp-mods-'));
  const contentRoot = path.join(base, 'content');
  const backupRoot = path.join(base, 'backups');
  const dataRoot = path.join(base, 'data');
  await fs.mkdir(path.join(contentRoot, 'cars'), { recursive: true });
  await fs.mkdir(path.join(contentRoot, 'tracks'), { recursive: true });
  await fs.mkdir(backupRoot, { recursive: true });
  await fs.mkdir(dataRoot, { recursive: true });
  return { base, contentRoot, backupRoot, dataRoot };
}

module.exports = { makeWorld };
