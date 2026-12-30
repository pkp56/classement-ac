'use strict';
// GDSP Race Control — fichiers d'acServer écrits entièrement à partir d'un
// événement et des réglages fixes du serveur (comme ACSM). Fonctions pures.
const { sunAngle } = require('./events');
const { encodeWelcome } = require('../server-manager/csp-welcome');

function ini(sections) {
  const out = [];
  for (const [name, values] of sections) {
    out.push('[' + name + ']');
    for (const [k, v] of Object.entries(values)) out.push(k + '=' + (v == null ? '' : String(v)));
    out.push('');
  }
  return out.join('\r\n');
}

function trackValue(event) {
  const build = event.raceControl && event.raceControl.cspMinBuild;
  // Version CSP minimale : préfixe compris par CSP et par Content Manager.
  return build ? 'csp/' + build + '/../' + event.track : event.track;
}

function buildServerCfg(event, profile, { welcomePath = '' } = {}) {
  const models = [...new Set(event.cars.map(c => c.model))];
  const s = event.sessions, r = event.rules, w = event.weather;
  const g = event.grip || { start: 95, randomness: 2, transfer: 90, lapGain: 10 };
  const password = r.passwordMode === 'none' ? '' : r.passwordMode === 'custom' ? (r.password || '') : (profile.password || '');
  const sections = [['SERVER', {
    NAME: profile.name,
    CARS: models.join(';'),
    CONFIG_TRACK: event.layout || '',
    TRACK: trackValue(event),
    SUN_ANGLE: sunAngle(w.hour),
    PASSWORD: password,
    ADMIN_PASSWORD: profile.adminPassword || '',
    UDP_PORT: profile.udpPort,
    TCP_PORT: profile.tcpPort,
    HTTP_PORT: profile.httpPort,
    MAX_BALLAST_KG: 150,
    QUALIFY_MAX_WAIT_PERC: s.qualify.maxWaitPerc || 120,
    RACE_PIT_WINDOW_START: s.race.pitWindowStart || 0,
    RACE_PIT_WINDOW_END: s.race.pitWindowEnd || 0,
    REVERSED_GRID_RACE_POSITIONS: s.race.enabled ? s.race.reversedGrid || 0 : 0,
    LOCKED_ENTRY_LIST: r.lockedEntryList ? 1 : 0,
    PICKUP_MODE_ENABLED: 1,
    LOOP_MODE: 1,
    SLEEP_TIME: 1,
    CLIENT_SEND_INTERVAL_HZ: 18,
    SEND_BUFFER_SIZE: 0,
    RECV_BUFFER_SIZE: 0,
    RACE_OVER_TIME: s.race.overTimeSec ?? 180,
    KICK_QUORUM: 85,
    VOTING_QUORUM: 80,
    VOTE_DURATION: 20,
    BLACKLIST_MODE: 1,
    FUEL_RATE: r.fuelRate,
    DAMAGE_MULTIPLIER: r.damage,
    TYRE_WEAR_RATE: r.tyreWear,
    ALLOWED_TYRES_OUT: r.tyresOut,
    ABS_ALLOWED: r.abs,
    TC_ALLOWED: r.tc,
    STABILITY_ALLOWED: r.stability,
    AUTOCLUTCH_ALLOWED: r.autoclutch,
    TYRE_BLANKETS_ALLOWED: r.tyreBlankets,
    FORCE_VIRTUAL_MIRROR: r.forceMirror ? 1 : 0,
    REGISTER_TO_LOBBY: profile.registerToLobby ? 1 : 0,
    MAX_CLIENTS: event.slots,
    NUM_THREADS: 2,
    UDP_PLUGIN_LOCAL_PORT: profile.pluginAddress && profile.pluginLocalPort ? profile.pluginLocalPort : 0,
    UDP_PLUGIN_ADDRESS: profile.pluginAddress && profile.pluginLocalPort ? profile.pluginAddress : '',
    AUTH_PLUGIN_ADDRESS: '',
    LEGAL_TYRES: '',
    WELCOME_MESSAGE: welcomePath,
    TIME_OF_DAY_MULT: w.timeMult ?? 1,
    RACE_EXTRA_LAP: s.race.mode === 'time' ? s.race.extraLap : 0,
    START_RULE: r.startRule || 0
  }], ['DYNAMIC_TRACK', { SESSION_START: g.start, RANDOMNESS: g.randomness, SESSION_TRANSFER: g.transfer, LAP_GAIN: g.lapGain }]];
  if (s.practice.enabled) sections.push(['PRACTICE', { NAME: 'Essais', TIME: s.practice.minutes, IS_OPEN: s.practice.isOpen ?? 1 }]);
  if (s.qualify.enabled) sections.push(['QUALIFY', { NAME: 'Qualification', TIME: s.qualify.minutes, IS_OPEN: s.qualify.isOpen ?? 1 }]);
  if (s.race.enabled) {
    sections.push(['RACE', {
      NAME: 'Course',
      LAPS: s.race.mode === 'laps' ? s.race.laps : 0,
      TIME: s.race.mode === 'time' ? s.race.minutes : 0,
      WAIT_TIME: s.race.waitSec,
      IS_OPEN: s.race.isOpen ?? 2
    }]);
  }
  sections.push(['WEATHER_0', {
    GRAPHICS: w.graphics,
    BASE_TEMPERATURE_AMBIENT: w.ambient,
    BASE_TEMPERATURE_ROAD: w.roadDelta,
    VARIATION_AMBIENT: w.varAmbient ?? 1,
    VARIATION_ROAD: w.varRoad ?? 1,
    WIND_BASE_SPEED_MIN: w.windMin || 0,
    WIND_BASE_SPEED_MAX: w.windMax || 0,
    WIND_BASE_DIRECTION: w.windDir || 0,
    WIND_VARIATION_DIRECTION: w.windVar || 0
  }]);
  sections.push(['DATA', { DESCRIPTION: '', EXSERVEREXE: '', EXSERVERBAT: '', EXSERVERHIDEWIN: 0, WEBLINK: '', WELCOME_PATH: '' }]);
  return ini(sections);
}

function buildEntryList(event) {
  const sections = [];
  if (event.grid && event.grid.length) {
    return ini(event.grid.map((g, n) => ['CAR_' + n, {
      MODEL: g.model, SKIN: g.skin || '', SPECTATOR_MODE: 0,
      DRIVERNAME: g.name || '', TEAM: g.team || '', GUID: g.guid || '', BALLAST: g.ballast || 0, RESTRICTOR: g.restrictor || 0
    }]));
  }
  const waiting = {};
  for (const d of event.drivers || []) (waiting[d.model] = waiting[d.model] || []).push(d);
  let i = 0;
  for (const car of event.cars) {
    for (let n = 0; n < car.count; n++) {
      const d = (waiting[car.model] || []).shift() || {};
      sections.push(['CAR_' + i++, {
        MODEL: car.model, SKIN: car.skin || '', SPECTATOR_MODE: 0,
        DRIVERNAME: d.name || '', TEAM: d.team || '', GUID: d.guid || '', BALLAST: d.ballast || 0, RESTRICTOR: d.restrictor || 0
      }]);
    }
  }
  return ini(sections);
}

/** Adresse du script Race Control de l'événement ('' = aucun script). */
function scriptUrlFor(event, { origin = '' } = {}) {
  const rc = event.raceControl || {};
  const mode = rc.mode || (rc.scriptUrl ? 'url' : 'none');
  if (mode === 'url') return rc.scriptUrl || '';
  if (mode === 'event') {
    if (!/^https?:\/\/[^\s"'\\<>\[\]/]+$/.test(String(origin || '')) || !event.id) return '';
    return origin + '/csp/rc/' + event.id + '.lua';
  }
  return '';
}

const ORIGIN_RE = /^https?:\/\/[^\s"'\\<>\[\]/]+$/;
/** Scripts du site à déclarer sur le serveur, dans l'ordre des sections [SCRIPT_n]. */
function serverScripts(event, { origin = '' } = {}) {
  const rc = event.raceControl || {};
  const out = [];
  const main = scriptUrlFor(event, { origin });
  if (main) out.push({ id: 'race-control', label: 'Race Control (départ lancé, cuts, pace car)', url: main, required: false });
  if (ORIGIN_RE.test(String(origin || ''))) {
    if (rc.telemetry !== 0) out.push({ id: 'telemetry', label: 'Télémétrie & BoP', url: origin + '/csp/telemetry.lua?guid={SteamID}', required: false });
    if (rc.cleanliness !== 0) out.push({ id: 'cleanliness', label: 'Classement de propreté', url: origin + '/csp/cleanliness.lua', required: false });
    if (rc.coach !== 0) out.push({ id: 'coach', label: 'Coach (essais et qualifs)', url: origin + '/csp/coach.lua?guid={SteamID}', required: false });
  }
  return out;
}
function scriptSection(script, n) {
  return '[SCRIPT_' + n + ']\nSCRIPT=' + script.url + '\n' + (script.id === 'race-control' ? '' : 'REQUIRED=0\n');
}

/** Options CSP du serveur (scripts du site) transmises par le message d'accueil. */
function buildCspConfig(event, opts = {}) {
  return serverScripts(event, opts).map((sc, i) => scriptSection(sc, i + 1)).join('\n');
}

const WEATHER_LABELS = { '1_heavy_fog': 'Brouillard', '2_light_fog': 'Brume', '3_clear': 'Dégagé', '4_mid_clear': 'Peu nuageux', '5_light_clouds': 'Quelques nuages', '6_mid_clouds': 'Nuageux', '7_heavy_clouds': 'Couvert' };
const AIDS = ['interdit', 'd’origine', 'forcé'];
const START_RULES = ['voiture bloquée jusqu’au vert', 'renvoyé au stand', 'drive-through'];
const JOIN_RACE = ['impossible', 'possible tout le temps', 'jusqu’à 20 s avant le départ'];

/**
 * Export AssettoHosting : snippets « Extra Options » (champ Name + champ Section),
 * message d'accueil $CSP0: en alternative, récapitulatif des réglages à recopier
 * dans le panneau, et contenu à installer. Le site ne pilote pas AssettoHosting.
 */
function buildAssettoHostingExport(event, { origin = '' } = {}) {
  const scripts = serverScripts(event, { origin });
  const short = String(event.name).slice(0, 50);
  const names = { 'race-control': 'GDSP RC — ' + short, telemetry: 'GDSP Télémétrie', cleanliness: 'GDSP Propreté', coach: 'GDSP Coach' };
  const snippets = scripts.map((sc, i) => ({ id: sc.id, label: sc.label, name: names[sc.id], section: scriptSection(sc, i + 1) }));
  let motd = '', motdError = '';
  try { motd = buildWelcome(event, { origin }); } catch (e) { motdError = e.message; }
  const s = event.sessions, w = event.weather, r = event.rules, g = event.grip || {};
  const sessions = [];
  if (s.practice.enabled) sessions.push('Essais : ' + s.practice.minutes + ' min' + (s.practice.isOpen === 0 ? ', fermés en cours de séance' : ''));
  if (s.qualify.enabled) sessions.push('Qualification : ' + s.qualify.minutes + ' min' + (s.qualify.isOpen === 0 ? ', fermée en cours de séance' : '') + ', tour lancé fini jusqu’à ' + (s.qualify.maxWaitPerc || 120) + ' %');
  if (s.race.enabled) {
    sessions.push('Course : ' + (s.race.mode === 'laps' ? s.race.laps + ' tours' : s.race.minutes + ' min' + (s.race.extraLap ? ' + 1 tour' : ''))
      + ', attente ' + s.race.waitSec + ' s, rejoindre ' + JOIN_RACE[s.race.isOpen ?? 2] + ', ' + (s.race.overTimeSec ?? 180) + ' s après le vainqueur'
      + (s.race.reversedGrid ? ', puis deuxième course avec ' + (s.race.reversedGrid < 0 ? 'toute la grille inversée' : 'les ' + s.race.reversedGrid + ' premiers inversés') : '')
      + (s.race.pitWindowEnd ? ', arrêt obligatoire entre les tours ' + s.race.pitWindowStart + ' et ' + s.race.pitWindowEnd : ''));
  }
  const summary = [
    ['Circuit', event.track + (event.layout ? ' — variante ' + event.layout : '')],
    ['Voitures', event.cars.map(c => c.model + (c.skin ? ' (skin ' + c.skin + ')' : '') + ' × ' + c.count).join(', ')],
    ['Places', String(event.slots) + (event.drivers && event.drivers.length ? ' dont ' + event.drivers.length + ' pilote(s) inscrit(s)' + (r.lockedEntryList ? ', grille fermée' : '') : '')],
    ['Séances', sessions.join(' ; ')],
    ['Météo', (WEATHER_LABELS[w.graphics] || w.graphics) + ', air ' + w.ambient + ' °C, piste +' + w.roadDelta + ' °C, départ à ' + w.hour + ' h'
      + (w.timeMult && w.timeMult !== 1 ? ', temps ×' + w.timeMult : '') + (w.windMax ? ', vent ' + w.windMin + '–' + w.windMax + ' km/h vers ' + w.windDir + '°' : '')],
    ['Piste', 'adhérence ' + g.start + ' %, variation ' + g.randomness + ' %, gardée ' + g.transfer + ' %, +1 % tous les ' + g.lapGain + ' tours'],
    ['Aides', 'ABS ' + AIDS[r.abs] + ', antipatinage ' + AIDS[r.tc] + ', stabilité ' + (r.stability ? 'oui' : 'non') + ', embrayage auto ' + (r.autoclutch ? 'oui' : 'non') + ', couvertures ' + (r.tyreBlankets ? 'oui' : 'non')],
    ['Règles', 'dégâts ' + r.damage + ' %, consommation ' + r.fuelRate + ' %, usure ' + r.tyreWear + ' %, roues hors piste ' + r.tyresOut + ', faux départ : ' + START_RULES[r.startRule || 0] + (r.forceMirror ? ', rétro virtuel imposé' : '')],
    ['Mot de passe', r.passwordMode === 'none' ? 'aucun' : r.passwordMode === 'custom' ? 'celui de l’événement (à saisir dans AssettoHosting)' : 'celui que tu utilises sur AssettoHosting'],
    ['CSP minimale', event.raceControl && event.raceControl.cspMinBuild ? 'build ' + event.raceControl.cspMinBuild : 'aucune']
  ];
  const mods = [{ kind: 'Circuit', id: event.track }, ...[...new Set(event.cars.map(c => c.model))].map(id => ({ kind: 'Voiture', id }))];
  const st = event.raceControl && event.raceControl.settings || {};
  if (event.raceControl && event.raceControl.mode === 'event' && st.aiPaceMode === 'ghost') {
    mods.push({ kind: 'Pace car fantôme (côté pilotes seulement)', id: st.aiPaceModel || 'dodge_monaco_police' });
  }
  for (const m of mods) m.kunos = /^ks_/.test(m.id);
  return { snippets, motd, motdError, summary, mods, drivers: event.drivers || [] };
}

function buildWelcome(event, opts = {}) {
  return encodeWelcome(event.welcome || '', buildCspConfig(event, opts));
}

/** Copie lisible sans mots de passe (aperçu dans la page). */
function maskSecrets(cfgText) {
  return cfgText.replace(/^((?:ADMIN_)?PASSWORD=).+$/gm, '$1••••••');
}

module.exports = { buildServerCfg, buildEntryList, buildWelcome, buildCspConfig, scriptUrlFor, serverScripts, buildAssettoHostingExport, maskSecrets, trackValue };
