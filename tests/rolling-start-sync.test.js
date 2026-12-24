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
      speedKmh = 0, racePosition = i + 1, isInPitlane = false, isRetired = false, gas = 0, brake = 0, lapCount = 0 }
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
  // Feux d'AC encore allumés : pas de formation (ni de pace car) avant l'extinction.
  runLua("SIM.timeToSessionStart = 30000; CFG_OVERRIDES = { autoFormation = 1 }", `
    TICK(8.0)
    for _, p in ipairs(SENT('gdspRsS2')) do
      if p.seq > 0 then FAIL('formation lancée avant l’extinction des feux') end
    end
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
  assert.equal(body.v, 'GDSP-RS 1.8.4');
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

const CUT_SETUP = WEB_SETUP + `
  __GDSP_RS_SERVED__.penaltyUrl = "https://gdsp.example/api/race-control/penalty"
  function CUT_ONCE()
    CARS[0].speedKmh, CARS[0].wheelsOutside = 120, 4
    TICK(1.0)
    CARS[0].wheelsOutside = 0
    TICK(5.0)
  end
  function PENALTY_POSTS()
    local list = {}
    for _, p in ipairs(POSTS) do if p.url:find('/penalty', 1, true) then list[#list + 1] = p.body end end
    return list
  end
`;

test('Cuts : comptés en qualif avec le départ lancé activé, pénalité envoyée au site', () => {
  const L = runLua(CUT_SETUP + `
    SIM.raceSessionType = 2
    CFG_OVERRIDES = { cutEverySession = 1, cutMaxBeforePenalty = 0, cutPenaltyType = 'drive_through' }
  `, `
    TICK(1.0)
    CUT_ONCE()
    local bodies = PENALTY_POSTS()
    if #bodies ~= 1 then FAIL('pénalité non envoyée : ' .. #bodies) end
    PEN_BODY = bodies[1]
  `);
  const body = JSON.parse(luaGlobalString(L, 'PEN_BODY'));
  assert.equal(body.driver, 'Pilote 0');
  assert.equal(body.session, 2);
  assert.equal(body.events.length, 1);
  assert.equal(body.events[0].action, 'issued');
  assert.equal(body.events[0].penalty, 'drive_through');
  assert.equal(body.events[0].reason, 'cut');
  assert.equal(body.events[0].cuts, 1);
});

test('Cuts : ignorés pendant le tour de formation, comptés après le vert', () => {
  runLua(CUT_SETUP + `
    CFG_OVERRIDES = { cutMaxBeforePenalty = 0, cutPenaltyType = 'drive_through' }
  `, `
    TICK(1.0)
    HANDLERS.gdspRsS2({ sessionID = 2 }, STATE_PACKET(3, 1))
    CUT_ONCE()
    if #PENALTY_POSTS() ~= 0 then FAIL('cut compté pendant la formation') end
    local green = STATE_PACKET(4, 3)
    green.tStart = SIM.currentSessionTime
    HANDLERS.gdspRsS2({ sessionID = 2 }, green)
    CUT_ONCE()
    if #PENALTY_POSTS() ~= 1 then FAIL('cut non compté après le vert') end
  `);
});

test('Pénalités : retour aux stands impossible dans le jeu → temps ajouté et signalé', () => {
  const L = runLua(CUT_SETUP + `
    SIM.raceSessionType = 2
    CFG_OVERRIDES = { cutEverySession = 1, cutMaxBeforePenalty = 0, cutPenaltyType = 'teleport_pits', cutTimePenaltySec = 12 }
    physics.setCarPenalty = function() error('fonction absente') end
  `, `
    TICK(1.0)
    CUT_ONCE()
    local bodies = PENALTY_POSTS()
    if #bodies ~= 1 then FAIL('rien envoyé') end
    PEN_BODY = bodies[1]
  `);
  const ev = JSON.parse(luaGlobalString(L, 'PEN_BODY')).events;
  assert.equal(ev.length, 1);
  assert.equal(ev[0].action, 'time');
  assert.equal(ev[0].value, 12);
  assert.equal(ev[0].native, 'absent');
  assert.match(ev[0].why, /retour aux stands indisponible/);
});

// Ligne de cut en trois points, de x=0 à x=20 à z=100 puis en biais vers x=40 ; la voiture la franchit en roulant selon z.
const CUT_LINE_SETUP = CUT_SETUP + `
  __GDSP_RS_SERVED__.cutLines = '0.00,100.00,3.00,20.00,100.00,3.00,40.00,120.00,3.00'
  CFG_OVERRIDES = { cutMaxBeforePenalty = 0, cutPenaltyType = 'drive_through', cutEverySession = 1 }
  SIM.raceSessionType = 2
  CARS[0].wheelsOutside, CARS[0].speedKmh = 0, 120
  function DRIVE(x, z0, z1, step)
    CARS[0].position = { x = x, y = 3, z = z0 }
    TICK(0.05)
    for z = z0, z1, step or 2 do CARS[0].position = { x = x, y = 3, z = z } TICK(0.05) end
    TICK(1.0)
  end
`;

test('Lignes de cut : franchies = un cut, sans quitter la piste ; à côté ou téléporté = rien', () => {
  runLua(CUT_LINE_SETUP, `
    TICK(5.0)
    DRIVE(45, 80, 140)
    if #PENALTY_POSTS() ~= 0 then FAIL('cut compté à côté de la ligne') end
    CARS[0].position = { x = 10, y = 3, z = 0 } TICK(0.05)
    CARS[0].position = { x = 10, y = 3, z = 300 } TICK(1.0)
    if #PENALTY_POSTS() ~= 0 then FAIL('téléportation comptée') end
    DRIVE(10, 80, 120)
    if #PENALTY_POSTS() ~= 1 then FAIL('ligne franchie non comptée : ' .. #PENALTY_POSTS()) end
  `);
  // Deuxième morceau de la ligne ; revenir en piste par la même ligne ne compte pas.
  runLua(CUT_LINE_SETUP + 'CFG_OVERRIDES.cutMaxBeforePenalty = 5', `
    TICK(5.0) DRIVE(30, 90, 130)
    if pen.cuts ~= 1 then FAIL('second morceau ignoré : ' .. pen.cuts) end
    TICK(6.0) DRIVE(30, 130, 90, -2)
    if pen.cuts ~= 1 then FAIL('retour en piste compté') end
    TICK(6.0) DRIVE(30, 90, 130)
    if pen.cuts ~= 2 then FAIL('sortie suivante non comptée') end
  `);
  // « Seulement mes lignes » : les roues dehors ne comptent plus, la ligne oui.
  runLua(CUT_LINE_SETUP + 'CFG_OVERRIDES.cutMaxBeforePenalty, CFG_OVERRIDES.cutWheelsMin = 5, 5', `
    TICK(5.0) CUT_ONCE() if pen.cuts ~= 0 then FAIL('roues comptées') end
    CARS[0].speedKmh = 120 DRIVE(10, 80, 120)
    if pen.cuts ~= 1 then FAIL('ligne ignorée') end
    if unpackCfgFlags2(packCfgFlags2(cfg), cfg).cutWheelsMin ~= 5 then FAIL('réglage perdu en réseau') end
  `);
  // Trop lent (tête-à-queue) : pas de cut, comme pour les roues hors piste.
  runLua(CUT_LINE_SETUP + 'CARS[0].speedKmh = 20', `
    TICK(5.0) DRIVE(10, 80, 120)
    if #PENALTY_POSTS() ~= 0 then FAIL('cut compté à basse vitesse') end
  `);
  // Une même sortie, 4 roues dehors ET ligne franchie : un seul cut.
  runLua(CUT_LINE_SETUP + 'CFG_OVERRIDES.cutMaxBeforePenalty = 5', `
    TICK(5.0)
    CARS[0].wheelsOutside = 4 DRIVE(10, 40, 160, 1) CARS[0].wheelsOutside = 0
    if pen.cuts ~= 1 then FAIL('cuts : ' .. pen.cuts) end
  `);
  // Formation : la ligne ne compte pas.
  runLua(CUT_LINE_SETUP + 'SIM.raceSessionType = 3', `
    TICK(1.0) HANDLERS.gdspRsS2({ sessionID = 2 }, STATE_PACKET(3, 1))
    DRIVE(10, 80, 120)
    if pen.cuts ~= 0 then FAIL('cut compté en formation') end
    if not table.concat(MESSAGES, '|'):find('LIGNE DE CUT 1', 1, true) then FAIL('pilote non prévenu') end
  `);
});

test('Lignes de cut : dessinées au sol en essais libres et en formation, pas en course ni cuts éteints', () => {
  const draw = session => CUT_LINE_SETUP + `
    SIM.raceSessionType = ${session}
    CARS[0].position = { x = 10, y = 3, z = 0 }
    LINES, TEXTS = {}, {}
    local V = {}
    V.__add = function(a, b) return vec3(a.x + b.x, a.y + b.y, a.z + b.z) end
    vec3 = function(x, y, z) return setmetatable({ x = x, y = y, z = z }, V) end
    physics.raycastTrack = function(p, dir, len, hit) hit.x, hit.y, hit.z = p.x, 2, p.z return p.y - 2 end
    render.debugLine = function(a, b) LINES[#LINES + 1] = { a, b } end
    render.debugText = function(_, t) TEXTS[#TEXTS + 1] = t end
  `;
  runLua(draw(1), `
    TICK(1.0) script.draw3D()
    if TEXTS[1] ~= 'CUT 1' or #LINES ~= 39 then FAIL('dessin : ' .. #LINES) end
    if math.abs(LINES[1][1].y - 2.1) > 0.001 then FAIL('pas posée au sol') end
    CARS[0].position = { x = 10, y = 3, z = 900 } LINES = {} script.draw3D()
    if #LINES ~= 0 then FAIL('ligne lointaine dessinée') end
  `);
  runLua(draw(3), `
    TICK(1.0) script.draw3D()
    if #LINES ~= 0 then FAIL('dessinée en course') end
    HANDLERS.gdspRsS2({ sessionID = 2 }, STATE_PACKET(3, 1)) script.draw3D()
    if #LINES ~= 39 then FAIL('absente en formation') end
  `);
  runLua(draw(1) + 'CFG_OVERRIDES.cutEnabled = 0', `
    TICK(1.0) script.draw3D()
    if #LINES ~= 0 then FAIL('dessinée cuts éteints') end
  `);
});

// Pace car fantôme : un modèle 3D de content/cars posé sur le pace car virtuel.
const GHOST_SETUP = WEB_SETUP + `
  local V = {}
  V.__index = { normalize = function(a) return a end }
  V.__add = function(a, b) return vec3(a.x + b.x, a.y + b.y, a.z + b.z) end
  V.__sub = function(a, b) return vec3(a.x - b.x, a.y - b.y, a.z - b.z) end
  vec3 = function(x, y, z) return setmetatable({ x = x or 0, y = y or 0, z = z or 0 }, V) end
  ac.FolderID = { ContentCars = 13 }
  ac.getFolder = function() return 'C:/AC/content/cars' end
  ac.trackCoordinateToWorld = function(p) return vec3(p.z * 4000, 0, 0) end
  LOADED, ARROWS = {}, 0
  render.debugArrow = function() ARROWS = ARROWS + 1 end
  GHOST = { visible = false }
  function GHOST:setPosition(p) self.pos = p return self end
  function GHOST:setOrientation(d, up) self.dir, self.up = d, up return self end
  function GHOST:setVisible(v) self.visible = v return self end
  function GHOST:dispose() self.disposed = true end
  function GHOST:loadKN5(path)
    LOADED[#LOADED + 1] = path
    if WANT_KN5 and path == WANT_KN5 then return {} end
    return nil
  end
  ac.findNodes = function() return { createBoundingSphereNode = function() return GHOST end } end
  __GDSP_RS_SERVED__.paceModel = 'ks_porsche_911_gt3_r_2016'
  __GDSP_RS_SERVED__.paceKn5 = 'porsche_911_gt3_r_2016.kn5'
  CFG_OVERRIDES = { aiPaceMode = 'ghost', aiPaceModel = 'ks_porsche_911_gt3_r_2016', paceKmh = 80 }
`;

test('Pace car fantôme : le modèle choisi roule au pace car pendant la formation, disparaît au vert', () => {
  runLua(GHOST_SETUP + `
    WANT_KN5 = 'C:/AC/content/cars/ks_porsche_911_gt3_r_2016/porsche_911_gt3_r_2016.kn5'
  `, `
    TICK(1.0)
    script.draw3D()
    if #LOADED ~= 0 then FAIL('fantôme chargé hors formation') end
    HANDLERS.gdspRsS2({ sessionID = 2 }, STATE_PACKET(3, 1))
    script.draw3D()
    if LOADED[1] ~= WANT_KN5 then FAIL('fichier du site non essayé en premier : ' .. tostring(LOADED[1])) end
    if not GHOST.visible or not GHOST.pos then FAIL('fantôme non affiché') end
    local x1 = GHOST.pos.x
    TICK(2.0)
    script.draw3D()
    if not (GHOST.pos.x > x1) then FAIL('le fantôme n’avance pas') end
    if ARROWS < 2 then FAIL('flèche PACE absente') end
    local green = STATE_PACKET(4, 3)
    green.tStart = SIM.currentSessionTime
    HANDLERS.gdspRsS2({ sessionID = 2 }, green)
    script.draw3D()
    if GHOST.visible then FAIL('fantôme encore visible après le vert') end
    if #LOADED ~= 1 then FAIL('modèle rechargé') end
  `);
});

test('Pace car fantôme : part devant la pole et accélère après les feux', () => {
  runLua(GHOST_SETUP + `
    WANT_KN5 = 'C:/AC/content/cars/ks_porsche_911_gt3_r_2016/porsche_911_gt3_r_2016.kn5'
  `, `
    local function dist(phase, reason, sec)
      local p = STATE_PACKET(SEQ, phase)
      SEQ = SEQ + 1
      p.reason, p.tStart = reason, SIM.currentSessionTime - sec * 1000
      HANDLERS.gdspRsS2({ sessionID = 2 }, p)
      script.draw3D()
      return GHOST.pos.x
    end
    SEQ = 3
    local x0, x2, x20 = dist(1, 1, 0), dist(1, 1, 2), dist(1, 1, 20)
    local c0, c2 = dist(4, 3, 0), dist(4, 3, 2)
    POS = { x0, x2, x20, c0, c2 }
    for i, v in ipairs(POS) do POS[i] = tostring(v) end
    local unit = (c2 - c0) / (80 / 3.6 * 2) -- unités de la maquette par mètre
    local function near(a, b) return math.abs(a - b) < 0.5 end
    if not near(x0, 0.5 * 4000 + 30) then FAIL('fantôme pas 30 m devant la pole : ' .. x0) end
    if not near((x2 - x0) / unit, 5) then FAIL('pas d’accélération progressive : ' .. table.concat(POS, ' ')) end
    if not near((x20 - x0) / unit, 80 / 3.6 * (20 - 80 / 3.6 / 2.5 / 2)) then FAIL('distance à 20 s fausse : ' .. table.concat(POS, ' ')) end
  `);
});

test('Pace car fantôme : posé sur la piste, incliné avec elle, et le peloton reste à sa vitesse', () => {
  const setup = GHOST_SETUP + `
    WANT_KN5 = 'C:/AC/content/cars/ks_porsche_911_gt3_r_2016/porsche_911_gt3_r_2016.kn5'
    ac.trackCoordinateToWorld = function(p) return vec3(p.z * 4000, 0.5, 0) end
    CFG_OVERRIDES.startLength, CFG_OVERRIDES.fastKmh, CFG_OVERRIDES.catchupKmh = 'full', 160, 25
  `;
  const L = runLua(setup + `
    physics.raycastTrack = function(pos, dir, length, point, normal)
      point.x, point.y, point.z = pos.x, 0.1, pos.z
      normal.x, normal.y, normal.z = 0, 0.99, 0.1
      return pos.y - 0.1
    end
  `, `
    HANDLERS.gdspRsS2({ sessionID = 2 }, STATE_PACKET(3, 1))
    SIM.currentSessionTime = 20000
    TICK(1.0)
    script.draw3D()
    if math.abs(GHOST.pos.y - 0.1) > 1e-6 then FAIL('fantôme pas posé au sol : ' .. GHOST.pos.y) end
    if GHOST.up.z ~= 0.1 then FAIL('fantôme pas incliné avec la piste') end
    local limit = localState.allowedKmh
    if limit < 80 or limit > 80 + 25 then FAIL('limite fausse derrière le fantôme : ' .. limit) end
    -- Un leader passé devant sa place est ralenti sous la vitesse du pace car.
    CARS[0].splinePosition = CARS[0].splinePosition + 0.24
    TICK(0.05)
    if localState.slotDeltaM > -3 or localState.allowedKmh >= 80 then FAIL('leader non ralenti devant le pace car') end
    -- Affichage : vraies valeurs, plus de « Green: 0 m ».
    ui.windowSize = function() return vec2(1920, 1080) end
    ui.measureDWriteText = function() return vec2(10, 10) end
    G_HUD.readMouse = function() return vec2(0, 0), false, 0 end
    local texts = {}
    G_HUD.drawCentered = function(t) texts[#texts + 1] = t end
    script.drawUI()
    HUD_TEXT = table.concat(texts, '\\n')
  `);
  const hud = luaGlobalString(L, 'HUD_TEXT');
  assert.match(hud, /SUIVEZ LE PACE CAR A 80 km\/h/);
  assert.match(hud, /Vert à la ligne/);
  assert.doesNotMatch(hud, /160|Green: /);
  // Sans fantôme, les paliers du tour complet ne changent pas.
  runLua(setup + "CFG_OVERRIDES.aiPaceMode = 'off'", `
    HANDLERS.gdspRsS2({ sessionID = 2 }, STATE_PACKET(3, 1))
    TICK(1.0)
    if localState.allowedKmh ~= 160 then FAIL('palier rapide perdu : ' .. localState.allowedKmh) end
  `);
  // Aucun impact trouvé : hauteur du circuit, sans erreur.
  runLua(setup + 'physics.raycastTrack = function() return -1 end', `
    HANDLERS.gdspRsS2({ sessionID = 2 }, STATE_PACKET(3, 1))
    script.draw3D()
    if GHOST.pos.y ~= 0.5 then FAIL('repli absent') end
  `);
});

test('Pace car fantôme : rentre au stand avant la ligne au dernier tour de formation', () => {
  // Circuit de 4000 m le long de x ; la voie des stands part à 90 % du tour, 20 m à côté.
  const setup = GHOST_SETUP + `
    WANT_KN5 = 'C:/AC/content/cars/ks_porsche_911_gt3_r_2016/porsche_911_gt3_r_2016.kn5'
    CFG_OVERRIDES.startLength, CFG_OVERRIDES.formationLaps = 'full', 1
    __GDSP_RS_SERVED__.pitAt = 0.9
    __GDSP_RS_SERVED__.pitPath = '3600,0,0;3650,0,20;3700,0,20;3900,0,20'
  `;
  const go = `
    local function at(sec)
      SIM.currentSessionTime = 900 + sec * 1000
      ARROWS = 0
      script.draw3D()
    end
    HANDLERS.gdspRsS2({ sessionID = 2 }, STATE_PACKET(3, 1))
    -- s0 = 0,5 : la pole passe la ligne à 2000 m, mais le vert tombe un tour plus loin (6000 m).
    local v = 80 / 3.6
    local tIn = (4000 + 1600 - 30) / v + v / 2.5 / 2
  `;
  runLua(setup, go + `
    at(1570 / v + v / 5 + 2)
    if GHOST.pos.z ~= 0 or ARROWS == 0 then FAIL('rentré un tour trop tôt') end
    at(tIn - 1)
    if GHOST.pos.z ~= 0 or ARROWS == 0 then FAIL('rentré avant l’entrée des stands') end
    at(tIn)
    if math.abs(GHOST.pos.x - 3600) > 1 or math.abs(GHOST.pos.z) > 0.1 then FAIL('saut à l’entrée : ' .. GHOST.pos.x .. ' ' .. GHOST.pos.z) end
    at(tIn + 6)
    if GHOST.pos.z ~= 20 or not GHOST.visible or ARROWS ~= 0 then FAIL('pas dans la voie des stands') end
    -- Le vert pendant la rentrée ne le fait pas disparaître d'un coup.
    local green = STATE_PACKET(4, 3)
    green.tStart = SIM.currentSessionTime
    HANDLERS.gdspRsS2({ sessionID = 2 }, green)
    at(tIn + 7)
    if not GHOST.visible or GHOST.pos.z ~= 20 then FAIL('disparu au vert') end
    at(tIn + 40)
    if GHOST.visible then FAIL('encore visible une fois rentré') end
  `);
  // Circuit sans tracé des stands : il s'efface 100 m avant la ligne.
  runLua(setup + '__GDSP_RS_SERVED__.pitPath = nil', go + `
    local tOut = (6000 - 100 - 30) / v + v / 5
    at(tOut - 1)
    if not GHOST.visible then FAIL('effacé trop tôt') end
    at(tOut + 1)
    if GHOST.visible then FAIL('encore en piste à la ligne') end
  `);
  // Réglage « Reste en piste » respecté.
  runLua(setup + 'CFG_OVERRIDES.aiPaceInLap = 0', go + `
    at(tIn + 6)
    if GHOST.pos.z ~= 0 or not GHOST.visible then FAIL('rentré malgré le réglage') end
  `);
});

test('Pace car fantôme : le site lit la voie des stands du circuit et l’envoie au script', () => {
  const os = require('node:os');
  const { findPacePit } = require('../tools/race-control/pace-pit');
  const { servedTrailer } = require('../tools/race-control/presets');
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-pit-'));
  const ai = pts => {
    const buf = Buffer.alloc(16 + pts.length * 20);
    buf.writeInt32LE(7, 0); buf.writeInt32LE(pts.length, 4);
    pts.forEach(([x, y, z], i) => { buf.writeFloatLE(x, 16 + i * 20); buf.writeFloatLE(y, 20 + i * 20); buf.writeFloatLE(z, 24 + i * 20); });
    return buf;
  };
  const dir = path.join(root2, 'tracks', 'anneau', 'gp', 'ai');
  fs.mkdirSync(dir, { recursive: true });
  const ring = r => i => [r * Math.cos(i / 1000 * 2 * Math.PI), 5, r * Math.sin(i / 1000 * 2 * Math.PI)];
  fs.writeFileSync(path.join(dir, 'fast_lane.ai'), ai(Array.from({ length: 1000 }, (_, i) => ring(500)(i))));
  fs.writeFileSync(path.join(dir, 'pit_lane.ai'), ai(Array.from({ length: 200 }, (_, i) => ring(500 - Math.min(20, i))(900 + i))));
  const pit = findPacePit([path.join(root2, 'absent'), root2], 'anneau', 'gp');
  assert.ok(Math.abs(pit.pitAt - 0.9) < 0.002, String(pit.pitAt));
  assert.ok(pit.pitPath.split(';').length > 20);
  const trailer = servedTrailer({ slot: 0, pit });
  assert.match(trailer, /pitAt = 0\.9/);
  assert.ok(trailer.includes(pit.pitPath));
  assert.equal(findPacePit([root2], 'anneau', ''), null);
  assert.equal(findPacePit([root2], '..', 'gp'), null);
  assert.doesNotMatch(servedTrailer({ slot: 0, pit: { pitAt: 0.5, pitPath: '1,2,3"]]os' } }), /pitPath/);
});

test('Pace car fantôme : modèle absent chez le pilote → flèche seule et signalé au site', () => {
  const L = runLua(GHOST_SETUP, `
    HANDLERS.gdspRsS2({ sessionID = 2 }, STATE_PACKET(3, 1))
    script.draw3D()
    script.draw3D()
    if #LOADED < 3 then FAIL('pas assez de noms essayés : ' .. #LOADED) end
    local tried = #LOADED
    script.draw3D()
    if #LOADED ~= tried then FAIL('nouvel essai à chaque image') end
    if GHOST.visible then FAIL('fantôme affiché sans modèle') end
    if ARROWS ~= 3 then FAIL('flèche absente : ' .. ARROWS) end
    TICK(10.0)
    STATUS_BODY = LAST_BODY
  `);
  const body = JSON.parse(luaGlobalString(L, 'STATUS_BODY'));
  assert.equal(body.ghostPace, 'absent');
  assert.equal(body.cfg.aiPaceMode, 'ghost');
});

// Deux pilotes dans la même course, chacun avec son script et un réseau simulé.
// lose(n, d) dit si le énième message d'état envoyé par le pilote 0 se perd.
// start : place du leader sur le tour ; gap : retard du second (part de tour).
function twoDrivers({ lose = 'false', trigger = 'auto', start = 0.999, gap = 0.003, before = 'RUN(99, 144)' }, assertions) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  for (const [name, text] of [['PRELUDE_SRC', PRELUDE], ['SCRIPT_SRC', fs.readFileSync(SCRIPT, 'utf8') + '\nfunction STATE() return S end']]) {
    lua.lua_pushstring(L, to_luastring(text));
    lua.lua_setglobal(L, to_luastring(name));
  }
  const src = `
    local sent = 0
    local function lose(n, d) return ${lose} end
    function client(sid)
      local env = setmetatable({}, { __index = _G })
      env._G = env
      assert(load(PRELUDE_SRC, 'prelude', 't', env))()
      env.SIM.carsCount, env.SIM.timeToSessionStart, env.SIM.currentSessionTime = 2, 5000, 0
      env.CARS[2] = nil
      for i = 0, 1 do env.CARS[i].splinePosition = (${start} - i * ${gap}) % 1 end
      -- Dans le jeu, la voiture 0 est toujours la sienne.
      if sid == 1 then
        env.CARS[0], env.CARS[1] = env.CARS[1], env.CARS[0]
        env.CARS[0].index, env.CARS[1].index = 0, 1
      end
      env.CFG_OVERRIDES = { startLength = 'full', formationLaps = 1, greenTrigger = '${trigger}', bunchM = 100, autoFormation = 0 }
      assert(load(SCRIPT_SRC, 'script', 't', env))()
      return env
    end
    A, B = client(0), client(1)
    local function deliver(from, to, sid)
      for _, p in ipairs(from.OUTBOX) do
        local skip = false
        if sid == 0 and p.key == 'gdspRsS2' and p.data.seq > 0 then sent = sent + 1 skip = lose(sent, p.data) end
        if not skip then to.HANDLERS[p.key]({ sessionID = sid }, p.data) end
        from.HANDLERS[p.key]({ sessionID = sid }, p.data)
      end
      from.OUTBOX = {}
    end
    function RUN(seconds, kmh)
      for _ = 1, math.floor(seconds / 0.05 + 0.5) do
        for _, e in ipairs({ A, B }) do
          for i = 0, 1 do
            local c = e.CARS[i]
            c.speedKmh = kmh
            c.splinePosition = (c.splinePosition + kmh / 3.6 * 0.05 / 4000) % 1
          end
          e.SIM.timeToSessionStart = e.SIM.timeToSessionStart - 50
          e.TICK(0.05)
        end
        deliver(A, B, 0) deliver(B, A, 1)
      end
    end
    function LOGGED(e, text) return table.concat(e.LOGS, '|'):find(text, 1, true) ~= nil end
    function FAIL(m) error(m .. ' | A: ' .. table.concat(A.LOGS, ' / ') .. ' | B: ' .. table.concat(B.LOGS, ' / '), 0) end
    RUN(6, 0)
    if A.STATE().phase ~= 1 or B.STATE().phase ~= 1 then FAIL('formation non lancée') end
    -- 4 km à 144 km/h : le leader passe la ligne après un peu plus de 100 s.
    ${before}
    if A.STATE().phase ~= 1 or B.STATE().phase ~= 1 then FAIL('vert trop tôt') end
    ${assertions}`;
  if (lauxlib.luaL_loadbuffer(L, to_luastring(src), null, to_luastring('@deux-pilotes')) !== lua.LUA_OK || lua.lua_pcall(L, 0, 0, 0) !== lua.LUA_OK) {
    throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  }
}

test('Vert : tous les pilotes le reçoivent à l’instant où le leader passe la ligne', () => {
  // Messages perdus : le vert ne dépend pas du réseau.
  for (const lose of ['false', 'd.phase == 3']) twoDrivers({ lose }, `
    for _ = 1, 100 do
      RUN(0.05, 144)
      if A.STATE().phase ~= B.STATE().phase then FAIL('un pilote au vert avant l’autre') end
      if A.STATE().phase == 3 then break end
    end
    if A.STATE().phase ~= 3 then FAIL('vert non donné') end
    if A.CARS[0].splinePosition > 0.001 then FAIL('vert après la ligne : ' .. A.CARS[0].splinePosition) end
    if A.STATE().tStart ~= B.STATE().tStart then FAIL('heures du vert différentes') end
    RUN(5, 144)
    if A.STATE().phase ~= 3 or B.STATE().phase ~= 3 then FAIL('vert repris') end
  `);
});

test('Vert : message perdu, le deuxième pilote passe quand même au vert', () => {
  // Tous les messages du vert perdus : le script du deuxième pilote a vu le leader passer la ligne.
  twoDrivers({ lose: 'd.phase == 3' }, `
    RUN(4, 144)
    if A.STATE().phase ~= 3 then FAIL('vert non donné') end
    if B.STATE().phase ~= 3 or not LOGGED(B, 'GREEN vu ici') then FAIL('deuxième pilote bloqué en formation') end
    -- Une neutralisation décidée ensuite est bien reçue, et rien n'est renvoyé au premier pilote.
    local d = {}
    for k, v in pairs(A.PACKETS.gdspRsS2) do d[k] = v end
    d.seq, d.phase, d.tStart, d.n = 2, 4, A.SIM.currentSessionTime, 2
    B.HANDLERS.gdspRsS2({ sessionID = 0 }, d)
    if B.STATE().phase ~= 4 then FAIL('message suivant ignoré') end
    if A.STATE().from ~= 0 then FAIL('le vert local a été diffusé') end
  `);
  // Le vert est renvoyé : perdu deux fois, le message officiel finit par arriver.
  twoDrivers({ lose: 'd.phase == 3 and not (function() GREENS = (GREENS or 0) + 1 return GREENS > 2 end)()' }, `
    RUN(8, 144)
    if B.STATE().phase ~= 3 or B.STATE().seq ~= A.STATE().seq then FAIL('vert officiel jamais reçu') end
  `);
  // Vert donné à la main par la direction : le passage du leader ne donne rien.
  twoDrivers({ trigger: 'manual' }, `
    RUN(4, 144)
    if A.STATE().phase ~= 1 or B.STATE().phase ~= 1 then FAIL('vert donné tout seul en mode manuel') end
  `);
});

test('Départ lancé : vert au premier passage du leader, même si un pilote n’a pas recollé', () => {
  twoDrivers({ gap: 0.1 }, `
    RUN(2, 144)
    if A.STATE().phase ~= 3 or B.STATE().phase ~= 3 then FAIL('vert retardé par un pilote décroché') end
    if LOGGED(A, 'jump-start') or LOGGED(B, 'jump-start') then FAIL('départ anticipé compté à tort') end
  `);
});

test('Départ lancé : la pole décroche, le suivant mène et prend le vert sans pénalité', () => {
  // À 60 s, la pole (pilote 0) se retrouve 400 m derrière.
  twoDrivers({ before: `
    RUN(60, 144)
    for _, c in ipairs({ A.CARS[0], B.CARS[1] }) do c.splinePosition = c.splinePosition - 0.1 end
    RUN(39, 144)`, gap: 0 }, `
    RUN(2, 144)
    if A.STATE().phase ~= 3 or B.STATE().phase ~= 3 then FAIL('vert suspendu à la pole décrochée') end
    if LOGGED(B, 'jump-start') then FAIL('nouveau leader pénalisé') end
  `);
});

test('Départ lancé : pole placée juste après la ligne, vert au premier passage', () => {
  twoDrivers({ start: 0.004 }, `
    RUN(3, 144)
    if A.STATE().phase ~= 3 or B.STATE().phase ~= 3 then FAIL('vert un tour trop tard') end
    if LOGGED(A, 'jump-start') or LOGGED(B, 'jump-start') then FAIL('départ anticipé compté à tort') end
  `);
});

test('Départ lancé : un pilote (re)connecté en pleine formation ne retarde pas le vert', () => {
  // sid = pilote dont le script redémarre. S'il est le premier de la liste, le vert est relayé par l'autre.
  const restart = (name, sid) => `
    RUN(60, 144)
    do
      local old = ${name}
      ${name} = client(${sid})
      for i = 0, 1 do ${name}.CARS[i].splinePosition = old.CARS[i].splinePosition end
      ${name}.SIM.timeToSessionStart, ${name}.SIM.currentSessionTime = old.SIM.timeToSessionStart, old.SIM.currentSessionTime
      ${name}.CARS[0].speedKmh, ${name}.CARS[1].speedKmh = 144, 144
    end
    RUN(39, 144)`;
  for (const [name, sid] of [['B', 1], ['A', 0]]) twoDrivers({ before: restart(name, sid) }, `
    RUN(4, 144)
    if A.STATE().phase ~= 3 or B.STATE().phase ~= 3 then FAIL('vert non reçu') end
    if A.STATE().seq ~= B.STATE().seq then FAIL('états différents') end
    if LOGGED(A, 'jump-start') or LOGGED(B, 'jump-start') then FAIL('départ anticipé compté à tort') end
  `);
});

// Déplace le pilote sid (part de tour) chez les deux clients.
const MOVE = `function MOVE(sid, d, out)
  for _, e in ipairs({ A, B }) do for i = 0, 1 do local c = e.CARS[i]
    if c.sessionID == sid then c.splinePosition, c.wheelsOutside = (c.splinePosition + d) % 1, out or 0 end
  end end
end`;

test('Formation : doublé après une sortie de piste, la place est perdue jusqu’au vert', () => {
  twoDrivers({ before: `${MOVE}
    RUN(50, 144) MOVE(0, 0, 4) RUN(1, 144) MOVE(0, -0.01, 0) RUN(5, 144)
    if not LOGGED(A, 'place perdue') or not LOGGED(B, 'place perdue') then FAIL('sortie non reconnue') end
    if table.concat(A.MESSAGES, '|'):find('PLACE PERDUE', 1, true) == nil then FAIL('pilote non prévenu') end
    if table.concat(B.MESSAGES, '|'):find('PLACE PERDUE', 1, true) then FAIL('mauvais pilote prévenu') end
    if LOGGED(B, 'Depassement') then FAIL('faute comptée à celui qui double une voiture sortie') end
    -- Il redouble avant le vert : la faute est pour lui.
    MOVE(0, 0.015, 0) RUN(4, 144)
    if not LOGGED(A, 'restez au fond') or LOGGED(B, 'Depassement') then FAIL('remontée non sanctionnée') end
    MOVE(0, -0.012, 0) RUN(39, 144)` }, `
    RUN(2, 144)
    if A.STATE().phase ~= 3 or B.STATE().phase ~= 3 then FAIL('vert non donné') end
  `);
});

test('Formation : doublé sans incident, il garde sa place et la faute est à l’autre', () => {
  twoDrivers({ before: `${MOVE}
    RUN(50, 144) MOVE(1, 0.008, 0) RUN(5, 144)
    if LOGGED(A, 'place perdue') or LOGGED(B, 'place perdue') then FAIL('place perdue à tort') end
    if not LOGGED(B, 'Depassement') or LOGGED(A, 'Depassement') then FAIL('mauvais pilote en faute') end
    MOVE(1, -0.008, 0) RUN(44, 144)` }, '');
});

test('Formation : l’avance tolérée du 2e sur la pole suit le réglage (8 m)', () => {
  for (const [ahead, fault] of [[6, false], [10, true]]) twoDrivers({ gap: 0, before: `${MOVE}
    RUN(50, 144) MOVE(1, ${ahead} / 4000, 0) RUN(5, 144)
    if (LOGGED(B, 'Depassement poleman') or false) ~= ${fault} then FAIL('${ahead} m : mauvaise décision') end
    MOVE(1, -${ahead} / 4000, 0) RUN(44, 144)` }, '');
});
