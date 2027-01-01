'use strict';
// Source complète du site PC telle qu'un administrateur l'exécute : site.js,
// puis les outils d'administration chargés à la demande (assets/site-admin.js).
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
function readSiteSource() {
  return fs.readFileSync(path.join(root, 'site.js'), 'utf8') + '\n'
    + fs.readFileSync(path.join(root, 'assets', 'site-admin.js'), 'utf8') + '\n'
    + fs.readFileSync(path.join(root, 'assets', 'incident-cards.js'), 'utf8') + '\n'
    + fs.readFileSync(path.join(root, 'assets', 'results-agent.js'), 'utf8');
}
module.exports = { readSiteSource };
