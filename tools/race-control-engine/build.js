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
  const sections = [['SERVER', {
    NAME: profile.name,
    CARS: models.join(';'),
    CONFIG_TRACK: event.layout || '',
    TRACK: trackValue(event),
    SUN_ANGLE: sunAngle(w.hour),
    PASSWORD: profile.password || '',
    ADMIN_PASSWORD: profile.adminPassword || '',
    UDP_PORT: profile.udpPort,
    TCP_PORT: profile.tcpPort,
    HTTP_PORT: profile.httpPort,
    MAX_BALLAST_KG: 150,
    QUALIFY_MAX_WAIT_PERC: 120,
    RACE_PIT_WINDOW_START: 0,
    RACE_PIT_WINDOW_END: 0,
    REVERSED_GRID_RACE_POSITIONS: 0,
    LOCKED_ENTRY_LIST: 0,
    PICKUP_MODE_ENABLED: 1,
    LOOP_MODE: 1,
    SLEEP_TIME: 1,
    CLIENT_SEND_INTERVAL_HZ: 18,
    SEND_BUFFER_SIZE: 0,
    RECV_BUFFER_SIZE: 0,
    RACE_OVER_TIME: 180,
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
    FORCE_VIRTUAL_MIRROR: 0,
    REGISTER_TO_LOBBY: profile.registerToLobby ? 1 : 0,
    MAX_CLIENTS: event.slots,
    NUM_THREADS: 2,
    UDP_PLUGIN_LOCAL_PORT: profile.pluginAddress && profile.pluginLocalPort ? profile.pluginLocalPort : 0,
    UDP_PLUGIN_ADDRESS: profile.pluginAddress && profile.pluginLocalPort ? profile.pluginAddress : '',
    AUTH_PLUGIN_ADDRESS: '',
    LEGAL_TYRES: '',
    WELCOME_MESSAGE: welcomePath,
    TIME_OF_DAY_MULT: 1,
    RACE_EXTRA_LAP: s.race.mode === 'time' ? s.race.extraLap : 0,
    START_RULE: 0
  }], ['DYNAMIC_TRACK', { SESSION_START: 95, RANDOMNESS: 2, SESSION_TRANSFER: 90, LAP_GAIN: 10 }]];
  if (s.practice.enabled) sections.push(['PRACTICE', { NAME: 'Essais', TIME: s.practice.minutes, IS_OPEN: 1 }]);
  if (s.qualify.enabled) sections.push(['QUALIFY', { NAME: 'Qualification', TIME: s.qualify.minutes, IS_OPEN: 1 }]);
  if (s.race.enabled) {
    sections.push(['RACE', {
      NAME: 'Course',
      LAPS: s.race.mode === 'laps' ? s.race.laps : 0,
      TIME: s.race.mode === 'time' ? s.race.minutes : 0,
      WAIT_TIME: s.race.waitSec,
      IS_OPEN: 1
    }]);
  }
  sections.push(['WEATHER_0', {
    GRAPHICS: w.graphics,
    BASE_TEMPERATURE_AMBIENT: w.ambient,
    BASE_TEMPERATURE_ROAD: w.roadDelta,
    VARIATION_AMBIENT: 1,
    VARIATION_ROAD: 1,
    WIND_BASE_SPEED_MIN: 0,
    WIND_BASE_SPEED_MAX: 0,
    WIND_BASE_DIRECTION: 0,
    WIND_VARIATION_DIRECTION: 0
  }]);
  sections.push(['DATA', { DESCRIPTION: '', EXSERVEREXE: '', EXSERVERBAT: '', EXSERVERHIDEWIN: 0, WEBLINK: '', WELCOME_PATH: '' }]);
  return ini(sections);
}

function buildEntryList(event) {
  const sections = [];
  let i = 0;
  for (const car of event.cars) {
    for (let n = 0; n < car.count; n++) {
      sections.push(['CAR_' + i++, {
        MODEL: car.model, SKIN: car.skin || '', SPECTATOR_MODE: 0,
        DRIVERNAME: '', TEAM: '', GUID: '', BALLAST: 0, RESTRICTOR: 0
      }]);
    }
  }
  return ini(sections);
}

/** Options CSP du serveur (script Race Control) transmises par le message d'accueil. */
function buildCspConfig(event) {
  const url = event.raceControl && event.raceControl.scriptUrl;
  return url ? '[SCRIPT_1]\nSCRIPT=' + url + '\n' : '';
}

function buildWelcome(event) {
  return encodeWelcome(event.welcome || '', buildCspConfig(event));
}

/** Copie lisible sans mots de passe (aperçu dans la page). */
function maskSecrets(cfgText) {
  return cfgText.replace(/^((?:ADMIN_)?PASSWORD=).+$/gm, '$1••••••');
}

module.exports = { buildServerCfg, buildEntryList, buildWelcome, buildCspConfig, maskSecrets, trackValue };
