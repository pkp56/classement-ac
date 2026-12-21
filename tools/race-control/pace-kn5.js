'use strict';
// Pace car fantôme : trouve le fichier 3D principal (.kn5) du modèle choisi
// dans les dossiers `content/cars` du PC qui sert le script. Le script en jeu
// cherche ce nom chez chaque pilote ; il garde ses propres essais en repli.
const fs = require('node:fs');
const path = require('node:path');

const MODEL_RE = /^[A-Za-z0-9._-]{1,64}$/;

function mainKn5(dir, model) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return ''; }
  const kn5 = names.filter(n => /\.kn5$/i.test(n) && !/lod/i.test(n));
  if (!kn5.length) return '';
  const short = model.replace(/^ks_/i, '').toLowerCase();
  const exact = kn5.find(n => n.toLowerCase() === model.toLowerCase() + '.kn5')
    || kn5.find(n => n.toLowerCase() === short + '.kn5');
  if (exact) return exact;
  // Sinon le plus gros fichier : c'est le modèle complet, avec ses textures.
  let best = '', size = -1;
  for (const n of kn5) {
    try { const s = fs.statSync(path.join(dir, n)).size; if (s > size) { size = s; best = n; } } catch {}
  }
  return best;
}

/** { paceModel, paceKn5 } ou null si le modèle est absent ou douteux. */
function findPaceKn5(roots, model) {
  const id = String(model || '').trim();
  if (!MODEL_RE.test(id) || id.startsWith('.')) return null;
  for (const root of roots || []) {
    if (!root) continue;
    const file = mainKn5(path.join(root, 'cars', id), id);
    if (file && /^[A-Za-z0-9 ._()-]{1,120}$/.test(file)) return { paceModel: id, paceKn5: file };
  }
  return null;
}

module.exports = { findPaceKn5, mainKn5 };
