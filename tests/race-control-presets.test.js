'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const presets = require('../tools/race-control/presets');

const root = path.resolve(__dirname, '..');
const LUA = fs.readFileSync(path.join(root, 'csp', 'rolling_start.lua'), 'utf8');

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-rc-'));
  return presets.createPresetStore({ file: path.join(dir, 'presets.json') });
}

test('Race Control : quatre emplacements vides servent le script sans surcharge', () => {
  const store = tmpStore();
  for (const slot of [1, 2, 3, 4]) {
    const preset = store.get(slot);
    assert.equal(preset.slot, slot);
    assert.deepEqual(preset.config, {});
  }
  assert.equal(store.get(0), null);
  assert.equal(store.get(5), null);

  const served = presets.injectOverrides(LUA, {}, { slot: 1 });
  // La première ligne reste la signature du script, la mention vient après.
  assert.match(served, /^-- GDSP Rolling Start & Race Control/);
  assert.match(served, /\n-- GDSP Race Control — préréglage 1 /);
  // Une table Lua vide, jamais `nil` : le script garde ses défauts.
  assert.match(served, /local QUERY_OVERRIDES = \{\} -- injecté par GDSP/);
  assert.doesNotMatch(served, /__GDSP_QUERY_OVERRIDES__/);
  // Le reste du script est intact, jusqu'à sa dernière ligne utile.
  assert.match(served, /local VERSION = 'GDSP-RS/);
  assert.ok(served.length > LUA.length - 200, 'aucune troncature du script');
});

test('Race Control : valeurs validées, bornées et refusées sans casser le script', () => {
  const store = tmpStore();

  const ok = store.save(2, { name: 'GT3', label: 'GT3 dimanche', config: { enabled: 1, paceKmh: 90, formationMode: '2x2', cutEnabled: 0, aiPaceMode: 'off' } });
  assert.equal(ok.ok, true);
  assert.equal(store.get(2).name, 'GT3');
  assert.deepEqual(store.get(2).config, { enabled: 1, paceKmh: 90, formationMode: '2x2', cutEnabled: 0, aiPaceMode: 'off' });

  // Les nombres hors bornes sont ramenés, avec un avertissement lisible.
  const bounded = store.save(3, { config: { paceKmh: 900, formationLaps: 0 } });
  assert.equal(bounded.ok, true);
  assert.equal(store.get(3).config.paceKmh, 180);
  assert.equal(store.get(3).config.formationLaps, 1);
  assert.equal(bounded.warnings.length, 2);

  // Enum inconnu, clé exotique, valeur non numérique : refus explicite.
  assert.equal(store.save(1, { config: { formationMode: '3x3' } }).ok, false);
  assert.equal(store.save(1, { config: { 'x"] = os.execute("rm -rf /") or {': 1 } }).ok, false);
  assert.equal(store.save(1, { config: { paceKmh: 'quatre-vingt' } }).ok, false);
  // Une clé inconnue mais syntaxiquement valide est ignorée, pas propagée.
  const unknown = store.save(4, { config: { futureOption: 12, paceKmh: 88 } });
  assert.equal(unknown.ok, true);
  assert.deepEqual(store.get(4).config, { paceKmh: 88 });

  // Une clé de chaîne ne peut pas sortir de son littéral.
  const quoted = store.save(1, { config: { aiPaceName: 'Pace "Car"' } });
  assert.equal(quoted.ok, false);
});

test('Race Control : le script servi contient les valeurs de l’emplacement, pas celles des autres', () => {
  const store = tmpStore();
  store.save(1, { config: { paceKmh: 80, enabled: 1 } });
  store.save(4, { config: { paceKmh: 120, enabled: 0, formationMode: '1x1' } });

  const one = presets.injectOverrides(LUA, store.get(1).config, { slot: 1 });
  const four = presets.injectOverrides(LUA, store.get(4).config, { slot: 4, label: 'Open 1x1' });

  assert.match(one, /local QUERY_OVERRIDES = \{ paceKmh = 80, enabled = 1 \}/);
  assert.match(four, /local QUERY_OVERRIDES = \{ paceKmh = 120, enabled = 0, formationMode = "1x1" \}/);
  assert.match(four, /préréglage 4 « Open 1x1 »/);
  assert.doesNotMatch(one, /préréglage 4/);
  assert.notEqual(one, four);

  // Le marqueur est consommé une seule fois : deux injections ne se cumulent pas.
  assert.equal((four.match(/local QUERY_OVERRIDES/g) || []).length, 1);
});

test('Race Control : noms d’URL acceptés, tout le reste en 404', () => {
  assert.equal(presets.slotFromName(''), 1);
  assert.equal(presets.slotFromName('default'), 1);
  assert.equal(presets.slotFromName('p1'), 1);
  assert.equal(presets.slotFromName('1'), 1);
  assert.equal(presets.slotFromName('p2'), 2);
  assert.equal(presets.slotFromName('3'), 3);
  assert.equal(presets.slotFromName('p4'), 4);
  for (const bad of ['p5', 'p0', '0', '5', 'p2/../p1', 'P2', 'autre', '../rolling_start']) {
    assert.equal(presets.slotFromName(bad), null, `refusé : ${bad}`);
  }
});

test('Race Control : /csp/rolling_start/pN.lua sert chaque emplacement, PUT réservé à l’admin', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-rc-http-'));
  const presetsFile = path.join(dir, 'presets.json');
  const store = presets.createPresetStore({ file: presetsFile });
  store.save(2, { name: 'Endurance', label: 'Endurance nuit', config: { paceKmh: 75, formationMode: '1x1' } });

  const sock = net.createServer();
  sock.listen(0, '127.0.0.1');
  await once(sock, 'listening');
  const port = sock.address().port;
  await new Promise(r => sock.close(r));

  const child = spawn(process.execPath, ['app.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      LIVE_TIMING_ENABLED: 'false',
      EVENTS_SOURCE: 'local',
      RC_PRESETS_FILE: presetsFile
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('démarrage trop long')), 15000);
    child.stdout.on('data', d => {
      if (String(d).includes('démarré')) { clearTimeout(timer); resolve(); }
    });
    child.on('exit', () => { clearTimeout(timer); reject(new Error('serveur arrêté')); });
  });

  const base = `http://127.0.0.1:${port}`;

  // Liste publique : 4 emplacements, URL absolue utilisable dans AssettoHosting.
  const list = await fetch(base + '/api/race-control/presets');
  assert.equal(list.status, 200);
  const data = await list.json();
  assert.equal(data.presets.length, 4);
  assert.equal(data.presets[1].label, 'Endurance nuit');
  assert.deepEqual(data.presets[1].config, { paceKmh: 75, formationMode: '1x1' });

  // Les quatre URL servent un Lua dont l'emplacement 2 porte bien ses valeurs.
  const p1 = await (await fetch(base + '/csp/rolling_start.lua')).text();
  const p2 = await (await fetch(base + '/csp/rolling_start/p2.lua')).text();
  const p3 = await (await fetch(base + '/csp/rolling_start/p3.lua')).text();
  assert.match(p1, /préréglage 1/);
  assert.match(p2, /préréglage 2 « Endurance nuit »/);
  assert.match(p2, /paceKmh = 75/);
  assert.match(p1, /local QUERY_OVERRIDES = \{\} -- injecté par GDSP/);
  assert.match(p3, /local QUERY_OVERRIDES = \{\} -- injecté par GDSP/);
  // Le script reste complet : la dernière API exposée est présente.
  assert.match(p2, /GDSP_RS_TEST/);

  // Nom d'emplacement invalide : refusé, jamais le script d'un autre.
  const p5 = await fetch(base + '/csp/rolling_start/p5.lua');
  assert.equal(p5.status, 404);

  // Écriture sans session administrateur : refusée, fichier inchangé.
  const put = await fetch(base + '/api/race-control/presets/3', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config: { paceKmh: 60 } })
  });
  assert.equal(put.status, 401);
  assert.deepEqual(presets.createPresetStore({ file: presetsFile }).get(3).config, {});

  // Config qui n'est pas un objet : 400 avant toute écriture (toujours sans session).
  const badBody = await fetch(base + '/api/race-control/presets/3', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config: [1, 2, 3] })
  });
  assert.equal(badBody.status, 401);
});

test('Race Control : la page propose les 4 emplacements, en choisit un et le protège des modifications sans session', () => {
  const html = fs.readFileSync(path.join(root, 'race-control.html'), 'utf8');
  const client = fs.readFileSync(path.join(root, 'race-control/presets-client.js'), 'utf8');

  // La page charge le client des préréglages ET la session admin (CSRF), sans
  // laquelle l'enregistrement serait refusé avec un message incompréhensible.
  assert.match(html, /<script src="\/assets\/admin-session\.js"><\/script>/);
  assert.match(html, /<script src="\/race-control\/presets-client\.js"><\/script>/);
  assert.match(html, /id="rcPresetsList"/);
  assert.match(html, /id="savePresetBtn"/);
  assert.match(html, /id="rcPresetName"/);

  // Les 4 URL publiques sont annoncées, y compris la compatibilité du slot 1.
  assert.match(client, /s === 1 \? '\/csp\/rolling_start\.lua' : '\/csp\/rolling_start\/p' \+ s \+ '\.lua'/);

  // Un 401 n'est jamais présenté comme une panne : on dit quoi faire.
  assert.match(client, /res\.status === 401[\s\S]{0,160}session administrateur requise/);
  // Pas d'écriture sans confirmation, ni écrasement silencieux.
  assert.match(client, /confirm\('Remplacer les valeurs de l’emplacement/);
  // L'URL choisie part bien dans le même champ que le snippet existant.
  assert.match(client, /document\.getElementById\('scriptUrl'\)[\s\S]{0,200}input\.value = rcPresetPageUrl\(slot\)/);
  // Le nom du snippet AssettoHosting n'est jamais écrasé par le nom interne.
  assert.match(client, /label: snippetName/);
});

test('Race Control : les 4 snippets AssettoHosting tiennent en 2 lignes et n’exigent rien d’autre', () => {
  const html = fs.readFileSync(path.join(root, 'race-control.html'), 'utf8');
  const configurator = fs.readFileSync(path.join(root, 'race-control/configurator.js'), 'utf8');

  // Mode minimal affiché et coché par défaut ; mode instantané toujours offert.
  assert.match(html, /id="snippetModeMinimal"[^>]*checked/);
  assert.match(html, /id="snippetModeSnapshot"/);
  assert.match(html, /2 lignes, les valeurs viennent du site/);

  // Le minimal est réduit à la section et à l'URL du script.
  assert.match(configurator, /match\(\/\^\\\[SCRIPT_\\d\+\\\]\\nSCRIPT=\[\^\\n\]\+\/m\)/);

  // Aucune ligne de commentaire ajoutée au bloc copié (AH n'analyse pas `#`).
  const snippet = configurator.slice(configurator.indexOf('function buildSnippetText'), configurator.indexOf('function updateSnippetModeHint'));
  assert.doesNotMatch(snippet, /'# /, 'pas de commentaire ajouté au snippet');
});

test('Race Control : blocs AssettoHosting prêts à coller, sans faute de recopie possible', () => {
  const html = fs.readFileSync(path.join(root, 'race-control.html'), 'utf8');
  const client = fs.readFileSync(path.join(root, 'race-control/presets-client.js'), 'utf8');

  // Boutons de copie en masse + par emplacement.
  assert.match(html, /id="copyAllSectionsBtn"/);
  assert.match(html, /id="copyAllNamesBtn"/);
  assert.match(client, /data-rc-action="copy-block"/);

  // Le bloc est construit à partir des seules URL servies : la faute de frappe
  // constatée en production (`rolling_start.lua.p1.lua`) ne peut plus arriver.
  assert.match(client, /return '\[SCRIPT_' \+ slot \+ '\]\\nSCRIPT=' \+ rcPresetPageUrl\(slot\) \+ '\\n'/);

  // Le presse-papiers n'est jamais le seul chemin : le bloc s'affiche aussi.
  assert.match(client, /function rcCopyText/);
  assert.match(client, /rcPresetSetStatus\(doneMessage \+ '\\n' \+ text/);
});

test('Validation serveur alignée sur le Lua et sur les défauts de la page', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const presets = require('../tools/race-control/presets');
  const lua = fs.readFileSync(path.join(__dirname, '..', 'csp', 'rolling_start.lua'), 'utf8');
  const choices = {};
  for (const m of lua.matchAll(/(\w+_CHOICES) = \{([^}]*)\}/g)) choices[m[1]] = [...m[2].matchAll(/'([^']+)'/g)].map(x => x[1]);
  for (const m of lua.matchAll(/cfg\.(\w+) = normChoice\(cfg\.\w+, (?:\{([^}]*)\}|CHOICES\.(\w+))/g)) {
    const list = m[2] ? [...m[2].matchAll(/'([^']+)'/g)].map(x => x[1]) : choices[m[3]];
    assert.deepEqual([...presets.ENUMS[m[1]]].sort(), [...list].sort(), m[1]);
  }
  for (const k of presets.INT01) assert.equal(presets.RANGES[k], undefined, k + ' ne peut pas être à la fois 0/1 et une plage');
  // Les défauts de la page (encoder.js) passent tels quels.
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'race-control', 'encoder.js'), 'utf8'), ctx);
  const defaults = { ...ctx.window.GDSPRaceEncoder.CFG_DEFAULTS };
  const out = presets.normalizeConfig(defaults);
  assert.equal(out.ok, true, out.error);
  for (const [k, v] of Object.entries(out.config)) assert.equal(String(v), String(defaults[k]), k);
  for (const k of ['safetyCarKey', 'aiPaceKmh', 'aiPaceLeadM', 'cutRepeatEvery', 'greenTrigger', 'scFallback']) assert.ok(k in out.config, k + ' gardé');
});
