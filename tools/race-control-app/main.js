'use strict';
// GDSP Race Control pour Windows : une fenêtre qui ouvre la page GDSP Race
// Control du site (même écrans, même moteur sur le PC serveur). L'appli ne
// contient aucune logique serveur : tout passe par le site, en https.
const { app, BrowserWindow, Menu, Tray, shell, ipcMain, nativeImage, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_SITE = 'https://gdsp.duckdns.org';
const PAGE = '/race-control/app.html';
let win = null, settingsWin = null, tray = null, quitting = false;

const configFile = () => path.join(app.getPath('userData'), 'config.json');
function readConfig() {
  try { return JSON.parse(fs.readFileSync(configFile(), 'utf8')) || {}; } catch (_) { return {}; }
}
function writeConfig(cfg) {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(cfg, null, 2));
}
/** Adresse du site acceptée : https (la connexion admin l'exige), ou http://localhost pour le PC serveur. */
function normalizeSite(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch (_) { return null; }
  const local = u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !local) return null;
  return u.origin;
}
const siteOrigin = () => normalizeSite(readConfig().site) || DEFAULT_SITE;

function errorPage(origin, detail) {
  const html = `<!DOCTYPE html><meta charset="utf-8"><title>GDSP Race Control</title>
<body style="font-family:Segoe UI,Arial,sans-serif;background:#e9e0cb;color:#102a32;padding:40px">
<h1 style="font-family:Impact,sans-serif;text-transform:uppercase">Site injoignable</h1>
<p>Impossible d’ouvrir <b>${origin.replace(/[<>&"]/g, '')}${PAGE}</b>.</p>
<p style="color:#666">${String(detail || '').replace(/[<>&"]/g, '')}</p>
<p>Vérifie que le PC serveur est allumé et que le site tourne, puis utilise le menu <b>Fichier → Recharger</b>,
ou <b>Fichier → Adresse du site…</b> pour la changer.</p></body>`;
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
}

function openMain() {
  const origin = siteOrigin();
  if (win) { win.show(); win.focus(); return; }
  win = new BrowserWindow({
    width: 1280, height: 900, minWidth: 380, minHeight: 500,
    title: 'GDSP Race Control', backgroundColor: '#e9e0cb', icon: path.join(__dirname, 'build', 'tray.png'),
    webPreferences: { partition: 'persist:gdsp', contextIsolation: true, sandbox: true, nodeIntegration: false }
  });
  win.loadURL(origin + PAGE);
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (isMain && code !== -3) win.loadURL(errorPage(origin, desc + ' (' + code + ')'));
  });
  // Rester sur le site : tout autre lien s'ouvre dans le navigateur.
  const sameSite = url => { try { return new URL(url).origin === origin; } catch (_) { return false; } };
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!sameSite(url)) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); }
  });
  // Fermer la fenêtre la range dans la zone de notification ; Quitter ferme l'appli.
  win.on('close', e => { if (!quitting && tray) { e.preventDefault(); win.hide(); } });
  win.on('closed', () => { win = null; });
}

function openSettings() {
  if (settingsWin) { settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 520, height: 330, resizable: false, minimizable: false, title: 'Adresse du site',
    parent: win || undefined, modal: !!win, backgroundColor: '#e9e0cb',
    webPreferences: { preload: path.join(__dirname, 'settings-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false }
  });
  settingsWin.setMenu(null);
  settingsWin.loadFile(path.join(__dirname, 'settings.html'), { query: { site: siteOrigin() } });
  settingsWin.on('closed', () => { settingsWin = null; });
}
ipcMain.handle('gdsp:save-site', (_e, raw) => {
  const site = normalizeSite(raw);
  if (!site) return { ok: false, error: 'Adresse refusée : utilise https://… (ou http://localhost sur le PC serveur).' };
  writeConfig({ ...readConfig(), site });
  if (settingsWin) settingsWin.close();
  if (win) win.loadURL(site + PAGE); else openMain();
  return { ok: true };
});

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Fichier', submenu: [
      { label: 'Recharger', accelerator: 'F5', click: () => win && win.loadURL(siteOrigin() + PAGE) },
      { label: 'Adresse du site…', click: openSettings },
      { label: 'Ouvrir dans le navigateur', click: () => shell.openExternal(siteOrigin() + PAGE) },
      { type: 'separator' },
      { label: 'Quitter', accelerator: 'Ctrl+Q', click: () => { quitting = true; app.quit(); } }
    ] },
    { label: 'Affichage', submenu: [
      { role: 'zoomIn', label: 'Zoom avant' }, { role: 'zoomOut', label: 'Zoom arrière' }, { role: 'resetZoom', label: 'Taille réelle' },
      { type: 'separator' }, { role: 'togglefullscreen', label: 'Plein écran' }, { role: 'toggleDevTools', label: 'Outils de développement' }
    ] }
  ]));
}

function buildTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'build', 'tray.png')).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('GDSP Race Control');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Ouvrir GDSP Race Control', click: openMain },
    { label: 'Adresse du site…', click: openSettings },
    { type: 'separator' },
    { label: 'Quitter', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', openMain);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', openMain);
  app.whenReady().then(() => {
    // Pas de caméra, micro, notifications… : la page n'en a pas besoin.
    session.fromPartition('persist:gdsp').setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'clipboard-sanitized-write'));
    buildMenu();
    buildTray();
    openMain();
    if (!readConfig().site) setTimeout(openSettings, 600);
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => { if (!tray) app.quit(); });
}

module.exports = { normalizeSite };
