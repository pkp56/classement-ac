'use strict';
/*
 * Quatre préréglages Race Control choisis depuis AssettoHosting.
 *
 * Le script Lua reste UN SEUL fichier (`csp/rolling_start.lua`). Ce qui change
 * d'un préréglage à l'autre, ce sont les valeurs injectées par le site dans la
 * copie qu'il sert :
 *
 *   /csp/rolling_start.lua            -> préréglage 1 (par défaut)
 *   /csp/rolling_start/p2.lua         -> préréglage 2
 *   /csp/rolling_start/p3.lua         -> préréglage 3
 *   /csp/rolling_start/p4.lua         -> préréglage 4
 *
 * Côté AssettoHosting, chaque snapshot / chaque événement référence donc une URL
 * différente : changer de préréglage = changer de ligne SCRIPT= dans le snippet,
 * sans redéployer le script et sans toucher aux autres serveurs.
 *
 * Le fichier de réglages est privé (`data/race-control-presets.json`, ignoré par
 * Git) : seule la projection Lua part dans le script public. Aucun secret n'y est
 * stocké — le script est téléchargé par tous les pilotes.
 *
 * Les bornes reproduisent volontairement `sanitizeConfig()` de
 * `race-control/encoder.js` : une valeur refusée à l'écriture doit produire un
 * 400 explicite, jamais un script qui casse chez les pilotes.
 */

const fs = require('node:fs');
const path = require('node:path');

const PRESET_COUNT = 4;
// Même contrat que l'encodeur du navigateur : toute clé absente garde le défaut
// codé dans le Lua, on ne recopie donc que ce qui est surchargé.
const MAX_KEYS = 120;

const INT01 = new Set([
  'enabled', 'everySession', 'autoFormation', 'allowP1Green', 'hideHudWhenAppOpen',
  'showStartBanner', 'showCutCounter', 'debug', 'jumpEnabled', 'jumpRollingCatch',
  'cutEnabled', 'cutEverySession', 'cutUseKunosInvalid',
  'aiPaceFollow', 'aiPaceInLap', 'aiPaceDryRun'
]);

// Mêmes listes que les normChoice() de csp/rolling_start.lua (vérifié par les tests).
const ENUMS = {
  formationMode: ['1x1', '2x2'],
  poleSide: ['left', 'right'],
  startLength: ['full', 'short'],
  shortMode: ['distance', 'spline', 'timer'],
  greenTrigger: ['both', 'auto', 'manual'],
  autoGreenAt: ['line', 'zone'],
  limiterMode: ['limiter', 'hard', 'off'],
  penaltyMode: ['off', 'warn', 'slow', 'drive'],
  jumpPenaltyType: ['off', 'warn', 'slow_cut', 'drive_through', 'stop_and_go', 'teleport_pits', 'time_penalty'],
  jumpEscPenalty: ['none', 'drive_through', 'stop_and_go', 'teleport_pits', 'black_flag', 'time_penalty'],
  cutPenaltyType: ['warn', 'slow_cut', 'drive_through', 'stop_and_go', 'teleport_pits', 'time_penalty'],
  cutEscPenalty: ['none', 'drive_through', 'stop_and_go', 'teleport_pits', 'black_flag', 'time_penalty'],
  scFallback: ['admin', 'p1', 'off'],
  aiPaceMode: ['off', 'grid', 'any', 'ghost'],
  aiPaceDriver: ['local', 'remote']
};

// [min, max] en unités du Lua (secondes, km/h, mètres, spline 0..1).
// Ces bornes sont exactement celles de sanitizeCfg() dans csp/rolling_start.lua
// (un test les compare) : une valeur acceptée ici est la valeur utilisée en jeu.
const RANGES = {
  formationLaps: [1, 5],
  shortDistanceM: [80, 5000],
  shortGreenSpline: [0.01, 0.98],
  shortSec: [5, 300],
  paceKmh: [40, 180],
  catchupKmh: [0, 100],
  fastKmh: [40, 200],
  fastPct: [25, 100],
  slowKmh: [30, 150],
  bunchM: [20, 300],
  speedTolKmh: [1, 30],
  targetGapM: [6, 60],
  rowAlignTolM: [2, 25],
  laneTolNorm: [0.05, 0.5],
  oneToGoSpline: [0.1, 0.96],
  accelZoneStart: [0.2, 0.995],
  greenLineSpline: [0, 0.999],
  slowSec: [1, 15],
  driveLaps: [1, 10],
  launchGraceSec: [0, 20],
  maxFormationSec: [0, 600],
  jumpStandingTolM: [0.2, 3],
  jumpStandingMaxKmh: [2, 15],
  jumpStopGoSec: [3, 60],
  jumpServeLaps: [1, 10],
  jumpEscStopGoSec: [3, 60],
  jumpTimePenaltySec: [5, 180],
  cutWheelsMin: [2, 5],
  cutMinDurationSec: [0.1, 2],
  cutMinSpeedKmh: [10, 120],
  cutCooldownSec: [1, 15],
  cutMaxBeforePenalty: [0, 15],
  cutRepeatEvery: [0, 10],
  cutStopGoSec: [3, 60],
  cutSlowSec: [1, 15],
  cutServeLaps: [1, 10],
  cutEscStopGoSec: [3, 60],
  cutFinishTimeSec: [5, 180],
  cutTimePenaltySec: [2, 120],
  aiPaceKmh: [30, 180],
  aiPaceLeadM: [10, 200]
};

const STRING_MAX = {
  aiPaceName: 40,
  aiPaceModel: 64,
  safetyCarKey: 40,
  cutDisabledZones: 4000
};

function clampNumber(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

/**
 * Valide et normalise la surcharge d'un préréglage.
 * @returns {{ok:true, config:object, warnings:string[]}|{ok:false, error:string}}
 */
function normalizeConfig(raw) {
  if (raw == null) return { ok: true, config: {}, warnings: [] };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'La configuration doit être un objet clé/valeur.' };
  }
  const keys = Object.keys(raw);
  if (keys.length > MAX_KEYS) return { ok: false, error: 'Trop de clés dans la configuration.' };

  const config = {};
  const warnings = [];
  for (const key of keys) {
    // Un identifiant Lua valide seulement : la valeur part telle quelle dans le
    // script servi, une clé exotique casserait la table entière.
    if (!/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(key)) {
      return { ok: false, error: `Clé invalide : ${key}` };
    }
    const value = raw[key];
    if (value === null || value === undefined || value === '') continue;

    if (ENUMS[key]) {
      const v = String(value);
      if (!ENUMS[key].includes(v)) {
        return { ok: false, error: `Valeur refusée pour ${key} : ${v}` };
      }
      config[key] = v;
      continue;
    }
    if (INT01.has(key)) {
      const n = Number(value);
      if (!Number.isFinite(n)) return { ok: false, error: `Valeur non numérique pour ${key}.` };
      config[key] = n ? 1 : 0;
      continue;
    }
    if (RANGES[key]) {
      const n = Number(value);
      if (!Number.isFinite(n)) return { ok: false, error: `Valeur non numérique pour ${key}.` };
      const [min, max] = RANGES[key];
      const bounded = clampNumber(n, min, max);
      if (bounded !== n) warnings.push(`${key} ramené de ${n} à ${bounded}.`);
      config[key] = bounded;
      continue;
    }
    if (STRING_MAX[key]) {
      // Retours à la ligne et guillemets : la valeur est sérialisée en JSON
      // (guillemets échappés) mais on refuse d'emblée ce qui n'a pas de sens.
      const v = String(value).replace(/[\r\n\t]+/g, ' ').trim();
      if (v.length > STRING_MAX[key]) return { ok: false, error: `Valeur trop longue pour ${key}.` };
      if (v.includes('"') || v.includes('\\')) return { ok: false, error: `Caractère refusé dans ${key}.` };
      config[key] = v;
      continue;
    }
    // Clé inconnue : ignorée plutôt que propagée. Le Lua retombe sur son défaut.
  }
  return { ok: true, config, warnings };
}

/** Une entrée de préréglage telle que stockée. */
function normalizePreset(raw, slotDate = new Date().toISOString()) {
  const name = String((raw && raw.name) || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
  const label = String((raw && raw.label) || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 90);
  const checked = normalizeConfig(raw && raw.config);
  if (!checked.ok) throw new Error(checked.error);
  return {
    name: name || '',
    label: label || '',
    config: checked.config,
    updatedAt: String((raw && raw.updatedAt) || slotDate)
  };
}

function emptyStore() {
  const presets = [];
  for (let i = 1; i <= PRESET_COUNT; i += 1) {
    presets.push({ slot: i, name: '', label: '', config: {}, updatedAt: null });
  }
  return { version: 1, presets };
}

function normalizeStore(raw) {
  const base = emptyStore();
  if (!raw || typeof raw !== 'object') return base;
  const list = Array.isArray(raw.presets) ? raw.presets : [];
  for (const item of list) {
    const slot = Number(item && item.slot);
    if (!Number.isInteger(slot) || slot < 1 || slot > PRESET_COUNT) continue;
    try {
      const preset = normalizePreset(item);
      base.presets[slot - 1] = { slot, ...preset };
    } catch (e) {
      // Un préréglage corrompu ne doit pas bloquer le service des autres :
      // il repart vide (donc valeurs par défaut du Lua).
      base.presets[slot - 1] = { ...base.presets[slot - 1], error: e.message };
    }
  }
  return base;
}

function createPresetStore(options = {}) {
  const file = path.resolve(options.file || path.join(process.cwd(), 'data', 'race-control-presets.json'));
  const readFile = options.readFile || ((p) => fs.readFileSync(p, 'utf8'));
  const writeFile = options.writeFile || ((p, data) => fs.writeFileSync(p, data, { mode: 0o600 }));
  const mkdir = options.mkdir || ((p) => fs.mkdirSync(p, { recursive: true }));

  function read() {
    try {
      return normalizeStore(JSON.parse(readFile(file)));
    } catch (e) {
      if (e.code === 'ENOENT') return emptyStore();
      // Fichier illisible : on sert les défauts sans écraser le fichier, pour ne
      // pas perdre un contenu récupérable à la main.
      return { ...emptyStore(), error: 'Réglages illisibles : les valeurs par défaut sont servies.' };
    }
  }

  function get(slot) {
    const n = Number(slot);
    if (!Number.isInteger(n) || n < 1 || n > PRESET_COUNT) return null;
    const store = read();
    return store.presets[n - 1] || null;
  }

  function save(slot, patch) {
    const n = Number(slot);
    if (!Number.isInteger(n) || n < 1 || n > PRESET_COUNT) {
      return { ok: false, status: 400, error: 'Préréglage inconnu (1 à 4).' };
    }
    const store = read();
    const current = store.presets[n - 1] || { slot: n, name: '', label: '', config: {}, updatedAt: null };
    const merged = {
      name: patch && patch.name !== undefined ? patch.name : current.name,
      label: patch && patch.label !== undefined ? patch.label : current.label,
      config: patch && patch.config !== undefined ? patch.config : current.config,
      updatedAt: new Date().toISOString()
    };
    // Un effacement est explicite : config vide + nom vide = préréglage remis à
    // zéro (le Lua reprend tous ses défauts).
    const checked = normalizeConfig(merged.config);
    if (!checked.ok) return { ok: false, status: 400, error: checked.error };
    const name = String(merged.name || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
    const label = String(merged.label || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 90);
    const next = { slot: n, name, label, config: checked.config, updatedAt: merged.updatedAt };
    store.presets[n - 1] = next;
    const payload = { version: 1, presets: store.presets.map(({ error, ...rest }) => rest) };
    try {
      mkdir(path.dirname(file));
      writeFile(file, JSON.stringify(payload, null, 2) + '\n');
    } catch (e) {
      return { ok: false, status: 500, error: 'Réglages non enregistrés : ' + e.message };
    }
    return { ok: true, preset: next, warnings: checked.warnings };
  }

  return { file, read, get, save };
}

/** Table Lua sûre : seules des valeurs scalaires déjà validées y entrent. */
function toLuaTable(config) {
  const parts = [];
  for (const [k, v] of Object.entries(config || {})) {
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) continue;
      parts.push(`${k} = ${v}`);
    } else if (typeof v === 'string') {
      // JSON.stringify échappe guillemets et antislashs : la chaîne reste une
      // chaîne Lua valide. Les caractères de contrôle sont déjà refusés plus haut.
      parts.push(`${k} = ${JSON.stringify(v)}`);
    }
  }
  // `{}` est une table vide valide : le Lua fait alors `pairs()` dessus sans rien
  // surcharger et garde tous ses défauts.
  return parts.length ? `{ ${parts.join(', ')} }` : '{}';
}

/**
 * Construit la copie servie du script.
 * L'injection remplace le marqueur `-- __GDSP_QUERY_OVERRIDES__` du fichier
 * source : le reste du Lua n'est pas modifié, et une version future du script
 * qui déplace ce marqueur est détectée au démarrage des tests.
 */
function injectOverrides(source, config, meta = {}) {
  const marker = 'local QUERY_OVERRIDES = nil -- __GDSP_QUERY_OVERRIDES__';
  if (!source.includes(marker)) throw new Error('Marqueur QUERY_OVERRIDES absent du script Lua.');
  const label = String(meta.label || '').replace(/[\r\n]+/g, ' ').slice(0, 90);
  const slot = Number.isInteger(Number(meta.slot)) ? Number(meta.slot) : 1;
  const what = slot === 0 ? 'événement' : `préréglage ${slot}`;
  // La signature du script reste la toute première ligne : les outils qui
  // vérifient « c'est bien rolling_start.lua » (curl | head -1) continuent de
  // fonctionner. La mention du préréglage vient juste après.
  const [first, ...rest] = source.split('\n');
  const head = first + '\n'
    + `-- GDSP Race Control — ${what}${label ? ' « ' + label + ' »' : ''}`
    + ` servi par le site le ${new Date().toISOString().slice(0, 10)}\n`;
  // La table est déclarée sur le marqueur : le Lua la lit telle quelle, sans
  // dépendance à un ordre d'exécution.
  const injected = `local QUERY_OVERRIDES = ${toLuaTable(config)} -- injecté par GDSP`;
  return head + rest.join('\n').replace(marker, injected);
}

/**
 * Empreinte courte des réglages d'un emplacement (clés triées) : le script la
 * renvoie sur la page « En place », ce qui dit si le serveur a chargé la
 * version enregistrée ou une copie plus ancienne.
 */
function configHash(config) {
  const sorted = {};
  for (const key of Object.keys(config || {}).sort()) sorted[key] = config[key];
  return require('node:crypto').createHash('sha256').update(JSON.stringify(sorted)).digest('hex').slice(0, 12);
}

/**
 * Table globale ajoutée en fin de script servi : emplacement, empreinte et URL
 * où le script envoie ce qu'il applique vraiment. Aucun jeton ni secret : ce
 * fichier est téléchargé par tous les pilotes. Globale et non locale : le
 * bloc principal du Lua est à la limite des 200 variables locales.
 */
function servedTrailer(meta = {}) {
  const slot = Number.isInteger(Number(meta.slot)) ? Number(meta.slot) : 1;
  const info = {
    slot,
    label: String(meta.label || '').replace(/[\u0000-\u001f"\\]+/g, ' ').trim().slice(0, 90),
    configHash: configHash(meta.config),
    servedAt: new Date().toISOString(),
    statusUrl: /^https?:\/\/[^\s"\\]+$/.test(String(meta.statusUrl || '')) ? String(meta.statusUrl) : '',
    penaltyUrl: /^https?:\/\/[^\s"\\]+$/.test(String(meta.penaltyUrl || '')) ? String(meta.penaltyUrl) : ''
  };
  // Pace car fantôme : fichier 3D du modèle, trouvé dans content/cars du site.
  if (meta.pace && /^[A-Za-z0-9._-]{1,64}$/.test(String(meta.pace.paceModel || ''))
    && /^[A-Za-z0-9 ._()-]{1,120}$/.test(String(meta.pace.paceKn5 || ''))) {
    info.paceModel = String(meta.pace.paceModel);
    info.paceKn5 = String(meta.pace.paceKn5);
  }
  // Voie des stands du circuit de l'événement : le fantôme y rentre avant la ligne.
  if (meta.pit && Number(meta.pit.pitAt) >= 0 && Number(meta.pit.pitAt) <= 1
    && /^[-0-9.,;]{1,8000}$/.test(String(meta.pit.pitPath || ''))) {
    info.pitAt = Number(meta.pit.pitAt);
    info.pitPath = String(meta.pit.pitPath);
  }
  // Lignes de cut du circuit : « x,z,y,x,z,y,…;… » en mètres, une suite de points par ligne.
  if (/^[-0-9.,;]{1,16000}$/.test(String(meta.cutLines || ''))) info.cutLines = String(meta.cutLines);
  return `\n__GDSP_RS_SERVED__ = ${toLuaTable(info)} -- injecté par GDSP\n`;
}

/** Nom de fichier accepté par /csp/rolling_start/<name>.lua (ou défaut). */
function slotFromName(name) {
  const raw = String(name == null ? '' : name).trim();
  if (raw === '' || raw === 'default' || raw === 'p1' || raw === '1') return 1;
  const m = /^p?([2-4])$/.exec(raw);
  return m ? Number(m[1]) : null;
}

module.exports = {
  PRESET_COUNT,
  ENUMS,
  RANGES,
  INT01,
  STRING_MAX,
  normalizeConfig,
  normalizeStore,
  emptyStore,
  createPresetStore,
  toLuaTable,
  injectOverrides,
  configHash,
  servedTrailer,
  slotFromName
};
