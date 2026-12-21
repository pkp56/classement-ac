'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const zlib = require('node:zlib');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const root = path.resolve(__dirname, '..');
const missingContent = require('../tools/server-manager/missing-content');

// Petit lecteur ZIP minimal pour vérifier les entrées d'une archive créée par buildModZip
function parseZipEntries(buf) {
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocdOffset = i; break; }
  }
  assert.ok(eocdOffset >= 0, 'EOCD ZIP trouvé');
  const count = buf.readUInt16LE(eocdOffset + 10);
  const centralOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = [];
  let pos = centralOffset;
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50);
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compBuf = buf.subarray(dataStart, dataStart + compSize);
    const content = method === 0 ? compBuf : zlib.inflateRawSync(compBuf);
    assert.equal(content.length, uncompSize);
    entries.push({ name, method, content });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

test('Empaquetage ZIP et filtrage Kunos : crée une archive extractible dans content/cars et exclut le contenu officiel Kunos', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gdsp-cm-mods-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const serverRoot = path.join(dir, 'server');
  const contentRoot = path.join(dir, 'content');
  const cacheDir = path.join(dir, 'cache');

  await fs.mkdir(path.join(serverRoot, 'presets', 'SERVER_00'), { recursive: true });
  await fs.writeFile(
    path.join(serverRoot, 'presets', 'SERVER_00', 'server_cfg.ini'),
    '[SERVER]\nNAME=GDSP #1\nTRACK=sugo_sportsland\nCONFIG_TRACK=gp\nCARS=oneweek_porsche_912_r;ks_nissan_skyline_r32\n'
  );
  await fs.writeFile(
    path.join(serverRoot, 'presets', 'SERVER_00', 'entry_list.ini'),
    '[CAR_0]\nMODEL=oneweek_porsche_912_r\nSKIN=59_brumos\n'
  );

  // Mod voiture tiers
  const carDir = path.join(contentRoot, 'cars', 'oneweek_porsche_912_r');
  await fs.mkdir(path.join(carDir, 'ui'), { recursive: true });
  await fs.mkdir(path.join(carDir, 'skins', '59_brumos'), { recursive: true });
  await fs.writeFile(path.join(carDir, 'ui', 'ui_car.json'), JSON.stringify({ name: 'Porsche 912 R', author: 'OneWeek', version: '1.2' }));
  await fs.writeFile(path.join(carDir, 'porsche.kn5'), Buffer.from('KN5BINARYDATA1234567890'));
  await fs.writeFile(path.join(carDir, 'skins', '59_brumos', 'skin.ini'), '[CAR_0]\nDRIVERNAME=Karl\n'.repeat(10));

  // Voiture Kunos officielle (doit être ignorée !)
  const kunosCarDir = path.join(contentRoot, 'cars', 'ks_nissan_skyline_r32', 'ui');
  await fs.mkdir(kunosCarDir, { recursive: true });
  await fs.writeFile(path.join(kunosCarDir, 'ui_car.json'), JSON.stringify({ name: 'Nissan Skyline GT-R R32', author: 'Kunos Simulazioni' }));

  // Circuit tiers
  const trackDir = path.join(contentRoot, 'tracks', 'sugo_sportsland', 'ui');
  await fs.mkdir(trackDir, { recursive: true });
  await fs.writeFile(path.join(trackDir, 'ui_track.json'), JSON.stringify({ name: 'Sportsland SUGO', author: 'Reboot Team', version: '2.0' }));

  const inspectedBefore = await missingContent.inspectServerMods({
    serverRoot, contentRoots: [contentRoot], cacheDir, serverId: 'local1', publicSiteUrl: 'https://gdsp.duckdns.org'
  });
  assert.equal(inspectedBefore.items.length, 3);
  assert.equal(inspectedBefore.items.find(x => x.id === 'ks_nissan_skyline_r32').kunosOfficial, true);
  assert.equal(inspectedBefore.items.find(x => x.id === 'oneweek_porsche_912_r').published, false);

  const published = await missingContent.publishServerMods({
    serverRoot, contentRoots: [contentRoot], cacheDir, serverId: 'local1',
    publicSiteUrl: 'https://gdsp.duckdns.org', writeCmContentJson: true, backupRoot: path.join(dir, 'backups')
  });
  assert.equal(published.cmContentWritten, true);
  assert.equal(published.cmContentBackup, false, 'aucun fichier précédent à sauvegarder');
  assert.match(published.cspContentIni, /\[CONTENT\]/);
  assert.match(published.cspContentIni, /CAR_oneweek_porsche_912_r = https:\/\/gdsp\.duckdns\.org\/api\/public\/cm-mods\/local1\/cars\/oneweek_porsche_912_r\.zip/);
  assert.match(published.cspContentIni, /TRACK = https:\/\/gdsp\.duckdns\.org\/api\/public\/cm-mods\/local1\/tracks\/sugo_sportsland\.zip/);
  assert.doesNotMatch(published.cspContentIni, /ks_nissan_skyline_r32/);

  // Vérifier le fichier cm_content/content.json généré pour Content Manager (clé singulière `track` exigée par CM/AssettoServer !)
  const cmJson = JSON.parse(await fs.readFile(path.join(serverRoot, 'presets', 'SERVER_00', 'cm_content', 'content.json'), 'utf8'));
  assert.equal(cmJson.cars.oneweek_porsche_912_r.version, '1.2');
  assert.equal(cmJson.track.version, '2.0');
  assert.equal(cmJson.track.url, 'https://gdsp.duckdns.org/api/public/cm-mods/local1/tracks/sugo_sportsland.zip');
  assert.equal(cmJson.tracks.sugo_sportsland.version, '2.0');
  assert.equal(cmJson.cars.ks_nissan_skyline_r32, undefined);
  assert.equal(published.cmDetails.cmContentJsonExists, true);
  assert.equal(published.cmDetails.detailsActiveInServerName, false);

  // Vérifier l'intégrité du ZIP généré
  const resolved = await missingContent.resolvePublishedModZip({
    serverRoot, cacheDir, serverId: 'local1', kind: 'car', id: 'oneweek_porsche_912_r'
  });
  assert.ok(resolved);
  const zipBuf = await fs.readFile(resolved.path);
  const zipEntries = parseZipEntries(zipBuf);
  const names = zipEntries.map(e => e.name);
  assert.ok(names.includes('content/cars/oneweek_porsche_912_r/porsche.kn5'));
  assert.ok(names.includes('content/cars/oneweek_porsche_912_r/ui/ui_car.json'));
  assert.ok(names.includes('content/cars/oneweek_porsche_912_r/skins/59_brumos/skin.ini'));

  // Kunos refusé même si quelqu'un forge l'URL publique
  const kunosResolved = await missingContent.resolvePublishedModZip({
    serverRoot, cacheDir, serverId: 'local1', kind: 'car', id: 'ks_nissan_skyline_r32'
  });
  assert.equal(kunosResolved, null);

  // Si le serveur change de voiture dans server_cfg.ini, l'ancien mod n'est plus téléchargeable publiquement
  await fs.writeFile(
    path.join(serverRoot, 'presets', 'SERVER_00', 'server_cfg.ini'),
    '[SERVER]\nNAME=GDSP #1\nTRACK=monza\nCARS=ks_nissan_skyline_r32\n'
  );
  const afterSwitch = await missingContent.resolvePublishedModZip({
    serverRoot, cacheDir, serverId: 'local1', kind: 'car', id: 'oneweek_porsche_912_r'
  });
  assert.equal(afterSwitch, null);
});

test('Bouton « Actualiser la liste des voitures et circuits » dans l’éditeur Serveurs CM : rafraîchit les menus sans perdre le brouillon', async () => {
  const sandbox = { window: {} };
  vm.runInNewContext(await fs.readFile(path.join(root, 'assets/server-manager-editor.js'), 'utf8'), sandbox);
  const editor = sandbox.window.gdspServerEditor;

  const initialInv = { cars: [{ id: 'car_a', skins: ['red'] }], tracks: [{ id: 'sugo', layouts: ['gp'] }] };
  const html = editor.render(
    { settings: { SERVER: { NAME: 'Srv', TRACK: 'sugo', CONFIG_TRACK: 'gp', CARS: 'car_a' } }, extra: { csp: { trackId: 'sugo' } }, slots: [{ id: 0, model: 'car_a', skin: 'red', skinEditable: true }] },
    initialInv
  );
  assert.match(html, /id="cm-refresh-inventory-btn"/);
  assert.match(html, /1 voiture\(s\) · 1 circuit\(s\)/);

  let refreshClick = null;
  const refreshBtn = { disabled: false, addEventListener(_ev, fn) { refreshClick = fn; } };
  const bannerSpan = { innerHTML: '', textContent: '' };
  const allowedSel = { selectedOptions: [{ value: 'car_a' }], innerHTML: '' };
  const trackSel = { tagName: 'SELECT', value: 'sugo', innerHTML: '' };
  const layoutSel = { tagName: 'SELECT', value: 'gp', innerHTML: '' };
  const skinSel = { tagName: 'SELECT', value: 'red', innerHTML: '' };
  const modelSel = { tagName: 'SELECT', value: 'car_a', dataset: { cmSlot: '0' } };

  const container = {
    addEventListener() {},
    querySelector(sel) {
      if (sel === '#cm-refresh-inventory-btn') return refreshBtn;
      if (sel === '#cm-inventory-banner span') return bannerSpan;
      if (sel === '[data-cm-allowed]') return allowedSel;
      if (sel === '[data-cm-track]') return trackSel;
      if (sel === '[data-cm-layout]') return layoutSel;
      if (sel === '[data-cm-slot="0"][data-cm-slot-field="skin"]') return skinSel;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-cm-slot-field="model"]') return [modelSel];
      return [];
    }
  };

  editor.attach(container, initialInv, { slots: [] }, async () => {}, async () => {}, 'local1', null, async () => ({
    cars: [{ id: 'car_a', skins: ['red', 'blue_new'] }, { id: 'car_new', skins: [] }],
    tracks: [{ id: 'sugo', layouts: ['gp', 'west'] }, { id: 'nurburgring1967', layouts: ['sudschleife'] }]
  }));

  await refreshClick({ target: refreshBtn });
  assert.match(allowedSel.innerHTML, /value="car_new"/);
  assert.match(allowedSel.innerHTML, /value="car_a" selected/);
  assert.match(trackSel.innerHTML, /value="nurburgring1967"/);
  assert.equal(trackSel.value, 'sugo');
  assert.match(layoutSel.innerHTML, /value="west"/);
  assert.equal(layoutSel.value, 'gp');
  assert.match(skinSel.innerHTML, /value="blue_new"/);
  assert.match(bannerSpan.innerHTML, /2 voiture\(s\) · 2 circuit\(s\)/);
});

test('Routes HTTP missing-content : auth admin pour publier, téléchargement ZIP public sans auth pour Content Manager', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gdsp-cm-http-mods-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const serverRoot = path.join(dir, 'server');
  const contentRoot = path.join(dir, 'content');
  const cacheDir = path.join(dir, 'cache');

  await fs.mkdir(path.join(serverRoot, 'presets', 'SERVER_00'), { recursive: true });
  await fs.writeFile(path.join(serverRoot, 'presets', 'SERVER_00', 'server_cfg.ini'), '[SERVER]\nNAME=GDSP #1\nTRACK=charade_spc\nCARS=lola_t290\n');
  await fs.writeFile(path.join(serverRoot, 'presets', 'SERVER_00', 'entry_list.ini'), '[CAR_0]\nMODEL=lola_t290\nSKIN=01\n');
  await fs.mkdir(path.join(contentRoot, 'cars', 'lola_t290', 'ui'), { recursive: true });
  await fs.writeFile(path.join(contentRoot, 'cars', 'lola_t290', 'ui', 'ui_car.json'), '{"name":"Lola T290","author":"Modder"}');
  await fs.mkdir(path.join(contentRoot, 'tracks', 'charade_spc', 'ui'), { recursive: true });
  await fs.writeFile(path.join(contentRoot, 'tracks', 'charade_spc', 'ui', 'ui_track.json'), '{"name":"Charade","author":"Modder"}');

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
      LIVE_TIMING_ENABLED: '0',
      EVENTS_SOURCE: 'local',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'test-password',
      PUBLIC_SITE_URL: `http://127.0.0.1:${port}`,
      GDSP_AC_SERVER_ROOT: serverRoot,
      GDSP_AC_CONTENT_ROOT: contentRoot,
      GDSP_CM_MODS_CACHE_DIR: cacheDir,
      GDSP_CM_WRITES_ENABLED: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout démarrage')), 15000);
    child.stdout.on('data', d => { if (String(d).includes('démarré')) { clearTimeout(timer); resolve(); } });
    child.on('exit', () => { clearTimeout(timer); reject(new Error('arrêt prématuré')); });
  });

  const base = `http://127.0.0.1:${port}`;
  // Non authentifié : inspection et publication refusées (401)
  assert.equal((await fetch(`${base}/api/server-manager/presets/local1/missing-content`)).status, 401);
  assert.equal((await fetch(`${base}/api/server-manager/presets/local1/missing-content/publish`, { method: 'POST' })).status, 401);
  // Avant publication : 404 sur le ZIP public
  assert.equal((await fetch(`${base}/api/public/cm-mods/local1/cars/lola_t290.zip`)).status, 404);

  // Login admin et publication
  const loginRes = await fetch(`${base}/api/admin/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'test-password' })
  });
  const { token } = await loginRes.json();
  const pubRes = await fetch(`${base}/api/server-manager/presets/local1/missing-content/publish`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ writeCmContentJson: false })
  });
  assert.equal(pubRes.status, 200);
  const pubData = await pubRes.json();
  assert.equal(pubData.cmContentWritten, false);
  // Écriture de content.json demandée : mêmes conditions que les INI (Windows, CM fermé…).
  if (process.platform !== 'win32') {
    const refused = await fetch(`${base}/api/server-manager/presets/local1/missing-content/publish`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ writeCmContentJson: true })
    });
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).error, /uniquement sous Windows/);
    await assert.rejects(fs.access(path.join(serverRoot, 'presets', 'SERVER_00', 'cm_content', 'content.json')));
    // Sans valeur explicite, rien n'est écrit même avec l'interrupteur actif.
    const implicit = await fetch(`${base}/api/server-manager/presets/local1/missing-content/publish`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(implicit.status, 200);
    assert.equal((await implicit.json()).cmContentWritten, false);
  }
  assert.match(pubData.cspContentIni, /CAR_lola_t290/);

  // Un pilote (sans auth !) avec Content Manager peut maintenant télécharger directement le ZIP
  const dlCar = await fetch(`${base}/api/public/cm-mods/local1/cars/lola_t290.zip`);
  assert.equal(dlCar.status, 200);
  assert.match(dlCar.headers.get('content-type') || '', /application\/zip/);
  const zipBytes = Buffer.from(await dlCar.arrayBuffer());
  const parsed = parseZipEntries(zipBytes);
  assert.ok(parsed.some(e => e.name === 'content/cars/lola_t290/ui/ui_car.json'));

  // Suppression des archives publiées : refusée sans auth (401), acceptée pour l'admin (200)
  assert.equal((await fetch(`${base}/api/server-manager/presets/local1/missing-content`, { method: 'DELETE' })).status, 401);
  const delRes = await fetch(`${base}/api/server-manager/presets/local1/missing-content`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(delRes.status, 200);
  const delData = await delRes.json();
  assert.equal(delData.ok, true);
  assert.ok(delData.deletedFiles >= 2);
  // Après vidage : le ZIP n'est plus distribué (404), mais le mod local dans contentRoot est intact !
  assert.equal((await fetch(`${base}/api/public/cm-mods/local1/cars/lola_t290.zip`)).status, 404);
  const stillExists = await fs.stat(path.join(contentRoot, 'cars', 'lola_t290', 'ui', 'ui_car.json'));
  assert.ok(stillExists.isFile());
});

test('Bouton Vider voitures, circuit & places (brouillon) dans server-manager-editor.js', async () => {
  const vm = require('node:vm');
  const code = await fs.readFile(path.join(root, 'assets/server-manager-editor.js'), 'utf8');
  const sandbox = { window: {}, confirm: () => true, Event: class { constructor(type) { this.type = type; } } };
  vm.runInNewContext(code, sandbox);
  const editor = sandbox.window.gdspServerEditor;

  const initialInv = {
    cars: [{ id: 'car_a', skins: ['red'] }, { id: 'car_b', skins: ['blue'] }],
    tracks: [{ id: 'sugo', layouts: ['gp'] }]
  };
  const data = {
    settings: { SERVER: { NAME: 'Srv', TRACK: 'sugo', CONFIG_TRACK: 'gp', CARS: 'car_a;car_b' } },
    extra: { csp: { trackId: 'sugo' } },
    slots: [
      { id: 0, model: 'car_a', skin: 'red', reserved: true },
      { id: 1, model: 'car_b', skin: 'blue', reserved: false }
    ],
    cspWelcome: { available: true, config: '[SCRIPT_2]\nSCRIPT=x\n\n; --- Install missing content (GDSP) ---\n[CONTENT]\nCAR_car_a = https://x/car_a.zip, 1.0\n' }
  };

  const html = editor.render(data, initialInv);
  assert.match(html, /id="cm-clear-vehicles-btn"/);

  let clearClick = null;
  const optA = { value: 'car_a', selected: true };
  const optB = { value: 'car_b', selected: true };
  const allowedSel = { options: [optA, optB], selectedOptions: [optA, optB], dispatchEvent() {} };
  const hiddenCars = { value: 'car_a;car_b' };
  let trackHtml = '<option value="sugo" selected>sugo</option>';
  const trackSel = {
    tagName: 'SELECT',
    disabled: false,
    value: 'sugo',
    options: [{ value: 'sugo' }],
    insertAdjacentHTML(_pos, h) { trackHtml = h + trackHtml; this.options.unshift({ value: '' }); },
    dispatchEvent() {}
  };
  const layoutSel = { disabled: false, value: 'gp' };
  const chkReserved = { disabled: true, checked: false, dataset: { cmRemove: '0' } };
  const chkFree = { disabled: false, checked: false, dataset: { cmRemove: '1' } };
  const cspInput = { value: data.cspWelcome.config };
  const addedView = { innerHTML: '' };
  const clearBtn = { addEventListener(ev, fn) { if (ev === 'click') clearClick = fn; } };

  const container = {
    addEventListener() {},
    querySelector(sel) {
      if (sel === '#cm-clear-vehicles-btn') return clearBtn;
      if (sel === '[data-cm-allowed]') return allowedSel;
      if (sel === '[data-cm-cars]') return hiddenCars;
      if (sel === '[data-cm-track]') return trackSel;
      if (sel === '[data-cm-layout]') return layoutSel;
      if (sel === '[data-cm-csp]') return cspInput;
      if (sel === '#cm-added-slots') return addedView;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-cm-remove]') return [chkReserved, chkFree];
      return [];
    }
  };

  editor.attach(container, initialInv, data, async () => ({}), async () => ({}), 'local1', null, async () => initialInv);
  assert.equal(typeof clearClick, 'function');

  clearClick();
  assert.equal(optA.selected, false);
  assert.equal(optB.selected, false);
  assert.equal(hiddenCars.value, '');
  assert.equal(trackSel.value, '');
  assert.equal(layoutSel.value, '');
  assert.equal(chkReserved.checked, false, 'la place réservée protégée ne doit pas être cochée');
  assert.equal(chkFree.checked, true, 'la place libre doit être cochée pour suppression');
  assert.doesNotMatch(cspInput.value, /\[CONTENT\]/, 'le bloc [CONTENT] obsolète est nettoyé du brouillon CSP');
  assert.match(cspInput.value, /\[SCRIPT_2\]/, 'les scripts CSP existants sont préservés');
  assert.match(addedView.innerHTML, /Sélection vidée dans le brouillon/);
});

test('Voitures et skins avec points ou espaces, suppression/remplacement des places avec options CM/CSP et racines AC_CONTENT_ROOTS', async t => {
  const { inventory } = require('../tools/server-manager/inventory');
  const { inspectEntries, patchEntries } = require('../tools/server-manager/entry-list');
  const { prepare } = require('../tools/server-manager/plan');
  const crypto = require('node:crypto');
  const h = s => crypto.createHash('sha256').update(s).digest('hex');

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gdsp-dots-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const primaryRoot = path.join(dir, 'primary');
  const secondaryRoot = path.join(dir, 'secondary');
  await fs.mkdir(path.join(primaryRoot, 'cars', 'ksk_peugeot_205_gti', 'skins', '01.blanc'), { recursive: true });
  await fs.mkdir(path.join(primaryRoot, 'tracks', 'charade_spc'), { recursive: true });
  // Voiture nouvellement installée avec un point dans le nom et dans un 2e dossier (AC_CONTENT_ROOTS)
  await fs.mkdir(path.join(secondaryRoot, 'cars', 'b16v_peugeot_405_mi16_gr.a', 'skins', '01 red'), { recursive: true });

  const inv = await inventory(primaryRoot, '', [secondaryRoot, path.join(dir, 'missing-drive')]);
  assert.deepEqual(inv.cars.map(c => c.id), ['b16v_peugeot_405_mi16_gr.a', 'ksk_peugeot_205_gti']);
  assert.deepEqual(inv.cars[0].skins, ['01 red']);
  assert.deepEqual(inv.cars[1].skins, ['01.blanc']);

  // Places 1 et 2 avec skins contenant espaces/points ou options CM inconnues (sans GUID) + places 3 et 4 avec voiture à point
  const entry = [
    '[CAR_0]', 'MODEL=ksk_peugeot_205_gti', 'SKIN=01.blanc/ext?paint=1', 'GUID=', 'DRIVERNAME=Ancien Pilote',
    '[CAR_1]', 'MODEL=ksk_peugeot_205_gti', 'SKIN=01.blanc', 'GUID=',
    '[CAR_2]', 'MODEL=b16v_peugeot_405_mi16_gr.a', 'SKIN=01 red', 'GUID=',
    '[CAR_3]', 'MODEL=b16v_peugeot_405_mi16_gr.a', 'SKIN=01 red', 'GUID='
  ].join('\r\n') + '\r\n';

  const inspected = inspectEntries(entry);
  assert.equal(inspected[1].skin, '01.blanc');
  assert.equal(inspected[1].skinEditable, true);
  assert.equal(inspected[2].skin, '01 red');
  assert.equal(inspected[2].skinEditable, true);

  // Vider toutes les 4 places existantes (y compris CAR_0 avec options CM spéciales) et ajouter 2 nouvelles places en une seule opération !
  const cfg = '[SERVER]\nNAME=GDSP\nTRACK=charade_spc\nCONFIG_TRACK=\nCARS=ksk_peugeot_205_gti;b16v_peugeot_405_mi16_gr.a\nMAX_CLIENTS=2\n';
  const plan = prepare({
    config: cfg,
    entry,
    configRevision: h(cfg),
    entryRevision: h(entry),
    inventory: inv,
    configChanges: [{ section: 'SERVER', key: 'CARS', value: 'b16v_peugeot_405_mi16_gr.a' }],
    entryChanges: [
      { id: 0, operation: 'remove', force: true },
      { id: 1, operation: 'remove', force: true },
      { id: 2, operation: 'remove', force: true },
      { id: 3, operation: 'remove', force: true },
      { id: 0, operation: 'add', model: 'b16v_peugeot_405_mi16_gr.a', skin: '01 red' },
      { id: 1, operation: 'add', model: 'b16v_peugeot_405_mi16_gr.a', skin: '01 red' }
    ]
  });
  assert.equal(plan.configChanges[0].after, 'b16v_peugeot_405_mi16_gr.a');
  assert.equal(plan.slotChanges.length, 6);

  // Et si on supprime uniquement les places 0 et 1 en gardant les places 2 et 3 : elles sont renumérotées CAR_0 et CAR_1 !
  const patchedKeep23 = patchEntries(entry, [
    { id: 0, operation: 'remove', force: true },
    { id: 1, operation: 'remove', force: true }
  ]);
  const remaining = inspectEntries(patchedKeep23);
  assert.equal(remaining.length, 2);
  assert.equal(remaining[0].id, 0);
  assert.equal(remaining[0].model, 'b16v_peugeot_405_mi16_gr.a');
  assert.equal(remaining[1].id, 1);

  // Et si MAX_CLIENTS (ex: 24) dépasse le nombre de nouvelles places ajoutées (ex: 3),
  // l'éditeur ajuste automatiquement MAX_CLIENTS pour éviter un refus d'enregistrement !
  const vm = require('node:vm');
  const editorCode = await fs.readFile(path.join(root, 'assets/server-manager-editor.js'), 'utf8');
  const sb = { window: {}, confirm: () => true, Event: class { constructor(type) { this.type = type; } } };
  vm.runInNewContext(editorCode, sb);
  const editor = sb.window.gdspServerEditor;

  let capturedPayload = null;
  let checkBtnClick = null;
  let addSlotClick = null;
  const maxField = { disabled: false, value: '24', dataset: { cmOriginal: '24', cmSection: 'SERVER', cmKey: 'MAX_CLIENTS' } };
  const addModel = { value: 'b16v_peugeot_405_mi16_gr.a' };
  const addSkin = { value: '' };
  const addCount = { value: '3' };
  const previewOut = { textContent: '' };
  const checkBtn = { disabled: false, addEventListener(ev, fn) { if (ev === 'click') checkBtnClick = fn; } };
  const addSlotBtn = { addEventListener(ev, fn) { if (ev === 'click') addSlotClick = fn; } };
  const rmBoxes = [0, 1, 2, 3].map(id => ({ checked: true, disabled: false, dataset: { cmRemove: String(id), cmForceRemove: '1' } }));

  const mockContainer = {
    addEventListener() {},
    querySelector(sel) {
      if (sel === '#cm-check-btn') return checkBtn;
      if (sel === '#cm-add-slot-btn') return addSlotBtn;
      if (sel === '[data-cm-add-model]') return addModel;
      if (sel === '[data-cm-add-skin]') return addSkin;
      if (sel === '[data-cm-add-count]') return addCount;
      if (sel === '[data-cm-section="SERVER"][data-cm-key="MAX_CLIENTS"]') return maxField;
      if (sel === '#cm-preview') return previewOut;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-cm-original]') return [maxField];
      if (sel === '[data-cm-remove]:checked') return rmBoxes;
      return [];
    }
  };

  editor.attach(
    mockContainer,
    inv,
    { revision: 'r1', entryRevision: 'e1', slots: inspected, settings: { SERVER: { CARS: 'b16v_peugeot_405_mi16_gr.a', MAX_CLIENTS: '24' } } },
    async body => { capturedPayload = body; return { configChanges: [], slotChanges: [], weatherChanges: [] }; },
    async () => ({}),
    'local2'
  );

  addSlotClick();
  await checkBtnClick({ target: checkBtn });
  assert.ok(capturedPayload);
  assert.equal(maxField.value, '3', 'MAX_CLIENTS a été abaissé automatiquement au nombre réel de places (3)');
  assert.ok(capturedPayload.configChanges.some(c => c.key === 'MAX_CLIENTS' && c.value === '3'));
  assert.equal(capturedPayload.entryChanges.filter(c => c.operation === 'add').length, 3);
});

test('cm_content/content.json : omet "version" si le mod n’en a pas, détecte Via ID in name (x:...) et n’écrit que dans le préréglage, après sauvegarde', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gdsp-cm-details-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const serverRoot = path.join(dir, 'server');
  const contentRoot = path.join(dir, 'content');
  const cacheDir = path.join(dir, 'cache');

  await fs.mkdir(path.join(serverRoot, 'presets', 'SERVER_01'), { recursive: true });
  await fs.mkdir(path.join(serverRoot, 'cfg'), { recursive: true });
  await fs.writeFile(
    path.join(serverRoot, 'presets', 'SERVER_01', 'server_cfg.ini'),
    '[SERVER]\nNAME=GDSP test #2 x:lkL6q\nTRACK=loheac\nCARS=b16v_renault_11_turbo_gr.a\n[__CM_SERVER]\nNAME=GDSP test #2\nDETAILS_ID=lkL6\n'
  );
  await fs.writeFile(
    path.join(serverRoot, 'presets', 'SERVER_01', 'entry_list.ini'),
    '[CAR_0]\nMODEL=b16v_renault_11_turbo_gr.a\nSKIN=01\n'
  );

  const backupRoot = path.join(dir, 'backups');
  await fs.mkdir(path.join(serverRoot, 'presets', 'SERVER_01', 'cm_content'), { recursive: true });
  await fs.writeFile(path.join(serverRoot, 'presets', 'SERVER_01', 'cm_content', 'content.json'), '{"ancien":true}');

  // Voiture sans champ "version" dans ui_car.json
  const carDir = path.join(contentRoot, 'cars', 'b16v_renault_11_turbo_gr.a', 'ui');
  await fs.mkdir(carDir, { recursive: true });
  await fs.writeFile(path.join(carDir, 'ui_car.json'), JSON.stringify({ name: 'Renault 11 Turbo Gr.A', author: 'B16V' }));

  // Circuit avec ui_track.json uniquement dans un sous-dossier layout (ui/asphalte/ui_track.json)
  const trackLayoutUi = path.join(contentRoot, 'tracks', 'loheac', 'ui', 'asphalte');
  await fs.mkdir(trackLayoutUi, { recursive: true });
  await fs.writeFile(path.join(trackLayoutUi, 'ui_track.json'), JSON.stringify({ name: 'Lohéac', author: 'Modder', version: '1.4' }));

  const published = await missingContent.publishServerMods({
    serverRoot,
    contentRoots: [contentRoot],
    cacheDir,
    serverId: 'local2',
    publicSiteUrl: 'https://gdsp.duckdns.org',
    writeCmContentJson: true,
    backupRoot
  });

  assert.equal(published.cmContentWritten, true);
  assert.equal(published.cmContentBackup, true);
  assert.equal(Object.hasOwn(published, 'cmCfgContentWritten'), false);
  assert.equal(published.cmDetails.detailsActiveInServerName, true);
  assert.equal(published.cmDetails.mode, 'name-id');

  const presetJson = JSON.parse(await fs.readFile(path.join(serverRoot, 'presets', 'SERVER_01', 'cm_content', 'content.json'), 'utf8'));
  // server/cfg est commun aux deux serveurs : rien n'y est écrit.
  await assert.rejects(fs.access(path.join(serverRoot, 'cfg', 'cm_content', 'content.json')));
  // L'ancienne version du préréglage est sauvegardée à l'identique dans le dossier privé.
  const saved = (await fs.readdir(backupRoot)).filter(f => /^local2-cm-content-.*\.json$/.test(f));
  assert.equal(saved.length, 1);
  assert.equal(await fs.readFile(path.join(backupRoot, saved[0]), 'utf8'), '{"ancien":true}');

  // Aucune version inventée ("1.0") pour la Renault 11 qui n'avait pas de champ version
  assert.equal(Object.hasOwn(presetJson.cars['b16v_renault_11_turbo_gr.a'], 'version'), false);
  assert.equal(
    presetJson.cars['b16v_renault_11_turbo_gr.a'].url,
    'https://gdsp.duckdns.org/api/public/cm-mods/local2/cars/b16v_renault_11_turbo_gr.a.zip'
  );
  // Version lue depuis ui/<layout>/ui_track.json pour Lohéac, dans la clé singulière `track`
  assert.equal(presetJson.track.version, '1.4');
  assert.equal(presetJson.track.url, 'https://gdsp.duckdns.org/api/public/cm-mods/local2/tracks/loheac.zip');
});




test('cm_content/content.json : écriture refusée sans dossier de sauvegarde, suppression sauvegardée et ancien fichier commun retiré pour les deux serveurs', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gdsp-cm-json-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const serverRoot = path.join(dir, 'server'), cacheDir = path.join(dir, 'cache'), backupRoot = path.join(dir, 'backups');
  for (const preset of ['SERVER_00', 'SERVER_01']) {
    await fs.mkdir(path.join(serverRoot, 'presets', preset, 'cm_content'), { recursive: true });
    await fs.writeFile(path.join(serverRoot, 'presets', preset, 'server_cfg.ini'), '[SERVER]\nNAME=GDSP\nTRACK=monza\nCARS=ks_bmw_m3_e30\n');
    await fs.writeFile(path.join(serverRoot, 'presets', preset, 'entry_list.ini'), '[CAR_0]\nMODEL=ks_bmw_m3_e30\n');
    await fs.writeFile(path.join(serverRoot, 'presets', preset, 'cm_content', 'content.json'), `{"preset":"${preset}"}`);
  }
  await fs.mkdir(path.join(serverRoot, 'cfg', 'cm_content'), { recursive: true });
  await fs.writeFile(path.join(serverRoot, 'cfg', 'cm_content', 'content.json'), '{"commun":true}');

  await assert.rejects(missingContent.publishServerMods({
    serverRoot, contentRoots: [path.join(dir, 'content')], cacheDir, serverId: 'local1', publicSiteUrl: 'https://gdsp.duckdns.org', writeCmContentJson: true
  }), /Dossier de sauvegarde non configuré/);
  await assert.rejects(missingContent.clearPublishedServerMods({ serverRoot, cacheDir, serverId: 'local1', removeCmContentJson: true }), /Dossier de sauvegarde non configuré/);
  assert.equal(await fs.readFile(path.join(serverRoot, 'presets', 'SERVER_00', 'cm_content', 'content.json'), 'utf8'), '{"preset":"SERVER_00"}');

  // Un seul serveur : son fichier seulement, l'ancien fichier commun reste.
  const one = await missingContent.clearPublishedServerMods({ serverRoot, cacheDir, serverId: 'local1', removeCmContentJson: true, backupRoot });
  assert.equal(one.cmJsonRemoved, 1);
  await assert.rejects(fs.access(path.join(serverRoot, 'presets', 'SERVER_00', 'cm_content', 'content.json')));
  await fs.access(path.join(serverRoot, 'presets', 'SERVER_01', 'cm_content', 'content.json'));
  await fs.access(path.join(serverRoot, 'cfg', 'cm_content', 'content.json'));

  // Les deux serveurs : le fichier restant et l'ancien fichier commun.
  const all = await missingContent.clearPublishedServerMods({ serverRoot, cacheDir, serverId: 'all', removeCmContentJson: true, backupRoot });
  assert.equal(all.cmJsonRemoved, 2);
  await assert.rejects(fs.access(path.join(serverRoot, 'cfg', 'cm_content', 'content.json')));
  const saved = (await fs.readdir(backupRoot)).sort();
  assert.equal(saved.length, 3);
  const contents = await Promise.all(saved.map(f => fs.readFile(path.join(backupRoot, f), 'utf8')));
  assert.deepEqual(contents.sort(), ['{"commun":true}', '{"preset":"SERVER_00"}', '{"preset":"SERVER_01"}']);
});

test('Mod de plus de 3 Gio : signalé comme non publié sans bloquer les autres mods', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gdsp-cm-big-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const serverRoot = path.join(dir, 'server'), contentRoot = path.join(dir, 'content'), cacheDir = path.join(dir, 'cache');
  await fs.mkdir(path.join(serverRoot, 'presets', 'SERVER_00'), { recursive: true });
  await fs.writeFile(path.join(serverRoot, 'presets', 'SERVER_00', 'server_cfg.ini'), '[SERVER]\nNAME=GDSP\nTRACK=gros_circuit\nCARS=petite_voiture\n');
  await fs.writeFile(path.join(serverRoot, 'presets', 'SERVER_00', 'entry_list.ini'), '[CAR_0]\nMODEL=petite_voiture\n');
  await fs.mkdir(path.join(contentRoot, 'cars', 'petite_voiture', 'ui'), { recursive: true });
  await fs.writeFile(path.join(contentRoot, 'cars', 'petite_voiture', 'ui', 'ui_car.json'), '{"name":"Petite","author":"Moddeur"}');
  await fs.mkdir(path.join(contentRoot, 'tracks', 'gros_circuit', 'ui'), { recursive: true });
  await fs.writeFile(path.join(contentRoot, 'tracks', 'gros_circuit', 'ui', 'ui_track.json'), '{"name":"Gros","author":"Moddeur"}');
  // Fichier creux : 3 Gio + 1 octet annoncés sans occuper le disque.
  const big = await fs.open(path.join(contentRoot, 'tracks', 'gros_circuit', 'track.kn5'), 'w');
  await big.truncate(3 * 1024 * 1024 * 1024 + 1); await big.close();

  const published = await missingContent.publishServerMods({
    serverRoot, contentRoots: [contentRoot], cacheDir, serverId: 'local1', publicSiteUrl: 'https://gdsp.duckdns.org'
  });
  const track = published.items.find(x => x.kind === 'track'), car = published.items.find(x => x.kind === 'car');
  assert.equal(track.downloadable, false);
  assert.equal(track.tooLarge, true);
  assert.match(track.reason, /3 Gio/);
  assert.equal(car.downloadable, true);
  assert.equal(await missingContent.resolvePublishedModZip({ serverRoot, cacheDir, serverId: 'local1', kind: 'track', id: 'gros_circuit' }), null);
  assert.ok(await missingContent.resolvePublishedModZip({ serverRoot, cacheDir, serverId: 'local1', kind: 'car', id: 'petite_voiture' }));
});
