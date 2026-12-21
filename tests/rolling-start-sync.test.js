'use strict';
// Départ lancé GDSP-RS : resynchronisation après (re)connexion, formation
// bloquée hors course, champs réseau assez larges et bornes du site alignées
// sur celles du script.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const fengari = require('fengari');

const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;
const root = path.resolve(__dirname, '..');
const SCRIPT = path.join(root, 'csp', 'rolling_start.lua');

// Un client CSP simulé : pas d'interface, réseau capturé dans OUTBOX, événements
// reçus appelés directement via HANDLERS[clé](expéditeur, données).
const PRELUDE = `
  OUTBOX, HANDLERS, LAYOUTS, PACKETS, MESSAGES, LOGS = {}, {}, {}, {}, {}, {}
  function noop() end
  function catchAll(t)
    return setmetatable(t, { __index = function() return noop end })
  end
  SIM = {
    isOnlineRace = true, isAdmin = false, raceSessionType = 3, currentSessionIndex = 0,
    currentSessionTime = 1000, timeToSessionStart = -1, carsCount = 3, trackLengthM = 4000,
  }
  CARS = {}
  for i = 0, 2 do
    CARS[i] = { index = i, sessionID = i, isConnected = true, isActive = true, splinePosition = 0.5 - i * 0.01,
      speedKmh = 0, racePosition = i + 1, isInPitlane = false, isRetired = false, gas = 0, lapCount = 0 }
  end
  CFG_OVERRIDES = {}
  ac = catchAll({
    SessionType = { Race = 3, Qualify = 2 },
    FlagType = { None = 0, Start = 1, Caution = 2, Stop = 5, ReturnToPits = 8, Unsportsmanlike = 10 },
    SharedNamespace = { Shared = 'shared' },
    getSim = function() return SIM end,
    getCar = function(i) return CARS[i] end,
    getDriverName = function(i) return 'Pilote ' .. tostring(i) end,
    getCarID = function() return 'lola_t290' end,
    log = function(m) LOGS[#LOGS + 1] = tostring(m) end,
    setMessage = function(t) MESSAGES[#MESSAGES + 1] = tostring(t) end,
    connect = function() return nil end,
    configValues = function(defs)
      local t = {}
      for k, v in pairs(defs) do t[k] = v end
      for k, v in pairs(CFG_OVERRIDES) do t[k] = v end
      return t
    end,
    StructItem = setmetatable({
      key = function(k) return { key = k } end,
    }, { __index = function(_, kind) return function(...) return { kind = kind, args = { ... } } end end }),
    OnlineEvent = function(layout, cb)
      local k = layout[1].key
      LAYOUTS[k], HANDLERS[k], PACKETS[k] = layout, cb, { order = {} }
      local function send()
        local copy = {}
        for f, v in pairs(PACKETS[k]) do copy[f] = v end
        OUTBOX[#OUTBOX + 1] = { key = k, data = copy }
        return true
      end
      return send, function() return PACKETS[k] end
    end,
  })
  physics = catchAll({})
  ui = catchAll({})
  render = catchAll({})
  vec2 = function(x, y) return { x = x or 0, y = y or 0 } end
  rgbm = function() return {} end
  function TICK(seconds)
    local steps = math.floor(seconds / 0.05 + 0.5)
    for _ = 1, steps do
      SIM.currentSessionTime = SIM.currentSessionTime + 50
      script.update(0.05)
    end
  end
  function SENT(key)
    local list = {}
    for _, p in ipairs(OUTBOX) do if p.key == key then list[#list + 1] = p.data end end
    return list
  end
  function STATE_PACKET(seq, phase)
    local order = {}
    for i = 0, 47 do order[i] = 255 end
    order[0], order[1], order[2] = 0, 1, 2
    return { seq = seq, tStart = 900, s0 = 0.5, phase = phase, reason = 1, flags = 0, n = 3, order = order }
  end
  function FAIL(msg)
    error(msg .. ' | logs: ' .. table.concat(LOGS, ' / '), 0)
  end
`;

function runLua(setup, assertions) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const combined = `${PRELUDE}\n${setup}\n${src}\n;(function()\n${assertions}\nend)()`;
  const loadRc = lauxlib.luaL_loadbuffer(L, to_luastring(combined), null, to_luastring('@rolling_start.lua'));
  if (loadRc !== lua.LUA_OK) throw new Error('Erreur de syntaxe Lua : ' + to_jsstring(lua.lua_tostring(L, -1)));
  if (lua.lua_pcall(L, 0, 0, 0) !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  return L;
}

function luaGlobalString(L, name) {
  lua.lua_getglobal(L, to_luastring(name));
  const value = lua.lua_isstring(L, -1) ? to_jsstring(lua.lua_tostring(L, -1)) : null;
  lua.lua_pop(L, 1);
  return value;
}

test('Rolling start : le pilote qui rejoint reçoit l’état de la formation et les réglages en cours', () => {
  runLua('', `
    TICK(1.0)
    -- La formation a démarré (séquence 3, envoyée par la voiture 2) et l'admin a changé un réglage.
    HANDLERS.gdspRsS2({ sessionID = 2 }, STATE_PACKET(3, 1))
    local cfgPacket = {}
    for k, v in pairs(PACKETS.gdspRsC3) do cfgPacket[k] = v end
    cfgPacket.cfgSeq, cfgPacket.flags, cfgPacket.flags2 = 4, 1 + 2 + 2048, 1 -- départ lancé 2x2, avertissements, faux départs
    cfgPacket.paceKmh, cfgPacket.shortSec, cfgPacket.bunchM = 95, 300, 260
    HANDLERS.gdspRsC3({ sessionID = 2 }, cfgPacket)
    OUTBOX = {}
    -- La voiture 1 vient de (re)lancer son script : elle salue avec la séquence 0.
    HANDLERS.gdspRsS2({ sessionID = 1 }, STATE_PACKET(0, 0))
    TICK(1.0)
    local states, cfgs = SENT('gdspRsS2'), SENT('gdspRsC3')
    if #states ~= 1 then FAIL('état renvoyé ' .. #states .. ' fois au lieu de 1') end
    if states[1].seq ~= 3 or states[1].phase ~= 1 then FAIL('mauvais état renvoyé') end
    if #cfgs ~= 1 or cfgs[1].cfgSeq ~= 4 then FAIL('réglages non renvoyés avec leur numéro') end
    if cfgs[1].paceKmh ~= 95 or cfgs[1].shortSec ~= 300 or cfgs[1].bunchM ~= 260 then FAIL('réglages renvoyés faux') end
  `);
});

test('Rolling start : seul le plus petit identifiant répond, et rien n’est renvoyé avant tout départ', () => {
  // Client local = voiture 1 : la voiture 0 répondra, pas nous.
  runLua('CARS[0], CARS[1] = CARS[1], CARS[0]; CARS[0].index, CARS[1].index = 0, 1', `
    TICK(1.0)
    HANDLERS.gdspRsS2({ sessionID = 2 }, STATE_PACKET(3, 1))
    OUTBOX = {}
    HANDLERS.gdspRsS2({ sessionID = 2 }, STATE_PACKET(0, 0))
    TICK(1.0)
    if #SENT('gdspRsS2') ~= 0 then FAIL('un second pilote a répondu') end
  `);
  runLua('', `
    TICK(1.0)
    OUTBOX = {}
    HANDLERS.gdspRsS2({ sessionID = 1 }, STATE_PACKET(0, 0))
    TICK(1.0)
    if #SENT('gdspRsS2') ~= 0 or #SENT('gdspRsC3') ~= 0 then FAIL('paquet envoyé sans état ni réglage à transmettre') end
  `);
});

test('Rolling start : un admin qui se reconnecte est de nouveau écouté', () => {
  runLua('', `
    TICK(1.0)
    -- Avant sa déconnexion, l'admin (voiture 2) en était à son action 10 : il désigne la voiture 0 commissaire.
    HANDLERS.gdspRsA2({ sessionID = 2 }, { actionSeq = 10, targetSid = 0, action = 7, param = 1 })
    if MESSAGES[#MESSAGES] ~= 'COMMISSAIRE DESIGNE' then FAIL('désignation non appliquée') end
    -- Il revient : son script salue puis repart à l'action 1, qui retire le commissaire.
    HANDLERS.gdspRsS2({ sessionID = 2 }, STATE_PACKET(0, 0))
    HANDLERS.gdspRsA2({ sessionID = 2 }, { actionSeq = 1, targetSid = 0, action = 7, param = 0 })
    if MESSAGES[#MESSAGES] ~= 'COMMISSAIRE RETIRE' then FAIL('action ignorée après reconnexion') end
    -- Une vieille action rejouée reste ignorée.
    HANDLERS.gdspRsA2({ sessionID = 2 }, { actionSeq = 1, targetSid = 0, action = 7, param = 1 })
    if MESSAGES[#MESSAGES] ~= 'COMMISSAIRE RETIRE' then FAIL('action en double appliquée') end
  `);
});

test('Rolling start : la formation automatique ne part pas en qualif, même avec les cuts à toutes les séances', () => {
  runLua("SIM.raceSessionType = 2; CFG_OVERRIDES = { autoFormation = 1, cutEverySession = 1 }", `
    TICK(8.0)
    for _, p in ipairs(SENT('gdspRsS2')) do
      if p.seq > 0 then FAIL('formation lancée en qualif') end
    end
  `);
  // En course, la formation automatique part toujours.
  runLua("CFG_OVERRIDES = { autoFormation = 1 }", `
    TICK(8.0)
    local started = false
    for _, p in ipairs(SENT('gdspRsS2')) do
      if p.seq > 0 and p.phase == 1 then started = true end
    end
    if not started then FAIL('formation automatique absente en course') end
  `);
});

test('Rolling start : shortSec et bunchM tiennent sur le réseau jusqu’à leur maximum', () => {
  runLua('', `
    local kinds = {}
    for k, v in pairs(LAYOUTS.gdspRsC3) do if type(k) == 'string' then kinds[k] = v.kind end end
    if kinds.shortSec ~= 'uint16' or kinds.bunchM ~= 'uint16' then FAIL('shortSec/bunchM toujours en uint8') end
    -- Les autres réglages numériques restent sous 256.
    if kinds.fastKmh ~= 'uint8' then FAIL('disposition inattendue') end
  `);
});

test('Rolling start : les bornes du site sont exactement celles du script', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const body = src.slice(src.indexOf('local function sanitizeCfg'), src.indexOf('local function copyCfg'));
  const re = /cfg\.(\w+) = [^\n]*?clamp\(tonumber\(cfg\.\1\) or [-\d.]+, ([-\d.]+), ([-\d.]+)\)/g;
  const luaRanges = {};
  for (const m of body.matchAll(re)) luaRanges[m[1]] = [Number(m[2]), Number(m[3])];
  assert.ok(Object.keys(luaRanges).length > 30, 'bornes Lua introuvables');
  const { RANGES } = require('../tools/race-control/presets.js');
  for (const [key, range] of Object.entries(luaRanges)) {
    assert.deepEqual(RANGES[key], range, `bornes différentes pour ${key}`);
  }
});

const WEB_SETUP = `
  POSTS = {}
  web = { post = function(url, headers, body, cb)
    POSTS[#POSTS + 1] = { url = url, headers = headers, body = body }
    LAST_BODY, LAST_URL = body, url
    cb(nil, { status = 200 })
  end }
  __GDSP_RS_SERVED__ = { slot = 2, label = "GT3 dimanche", configHash = "0123456789ab",
    servedAt = "2026-12-21T19:00:00.000Z", statusUrl = "https://gdsp.example/api/race-control/status" }
  CFG_OVERRIDES = { paceKmh = 95, cutEverySession = 1 }
`;

test('Rolling start : le script envoie au site ce qu’il applique vraiment (page « En place »)', () => {
  const L = runLua(WEB_SETUP, `
    TICK(5.0)
    if #POSTS ~= 0 then FAIL('envoi avant le délai de démarrage') end
    TICK(5.0)
    if #POSTS ~= 1 then FAIL('premier envoi absent : ' .. #POSTS) end
    if LAST_URL ~= 'https://gdsp.example/api/race-control/status' then FAIL('URL d’envoi') end
    TICK(25.0)
    if #POSTS ~= 1 then FAIL('envoi trop fréquent') end
    TICK(10.0)
    if #POSTS ~= 2 then FAIL('second envoi absent après 30 s') end
  `);
  const body = JSON.parse(luaGlobalString(L, 'LAST_BODY'));
  assert.equal(body.v, 'GDSP-RS 1.3.0');
  assert.equal(body.slot, 2);
  assert.equal(body.label, 'GT3 dimanche');
  assert.equal(body.configHash, '0123456789ab');
  assert.equal(body.session, 3);
  assert.equal(body.cars, 3);
  assert.equal(body.reporter, 0);
  assert.equal(body.cfg.paceKmh, 95);
  assert.equal(body.cfg.cutEverySession, 1);
  assert.equal(body.rolling, true);
  assert.equal(body.online, true);
});

test('Rolling start : un seul pilote par serveur envoie l’état, et rien sans adresse servie', () => {
  // Client local = voiture 1 : la voiture 0 envoie, pas nous.
  runLua(WEB_SETUP + 'CARS[0], CARS[1] = CARS[1], CARS[0]; CARS[0].index, CARS[1].index = 0, 1', `
    TICK(40.0)
    if #POSTS ~= 0 then FAIL('un second pilote envoie aussi') end
  `);
  runLua(WEB_SETUP + '__GDSP_RS_SERVED__ = nil', `
    TICK(40.0)
    if #POSTS ~= 0 then FAIL('envoi sans adresse fournie par le site') end
  `);
});
