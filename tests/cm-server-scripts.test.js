'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fengari = require('fengari');

const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;
const root = path.resolve(__dirname, '..');

function runLuaWithPrelude(fileRel, preludeLua, assertLua) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const full = path.join(root, fileRel);
  const src = fs.readFileSync(full, 'utf8');
  const combined = `${preludeLua}\n${src}\n${assertLua}`;
  const loadRc = lauxlib.luaL_loadbuffer(L, to_luastring(combined), combined.length, to_luastring('@' + fileRel));
  if (loadRc !== lua.LUA_OK) {
    throw new Error('Lua syntax error in ' + fileRel + ': ' + to_jsstring(lua.lua_tostring(L, -1)));
  }
  const execRc = lua.lua_pcall(L, 0, 0, 0);
  if (execRc !== lua.LUA_OK) {
    throw new Error('Lua runtime error in ' + fileRel + ': ' + to_jsstring(lua.lua_tostring(L, -1)));
  }
}

test('HTTP : /csp/cleanliness.lua, /csp/telemetry.lua et /csp/rollingstart.lua répondent 200 en text/plain', async t => {
  const sock = net.createServer();
  sock.listen(0, '127.0.0.1');
  await once(sock, 'listening');
  const port = sock.address().port;
  await new Promise(r => sock.close(r));

  const child = spawn(process.execPath, ['app.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), LIVE_TIMING_ENABLED: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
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
  for (const [route, marker] of [
    ['/csp/cleanliness.lua', 'GDSP-CLEANLINESS'],
    ['/csp/coach.lua', 'GDSP COACH'],
    ['/csp/telemetry.lua', 'GDSP-TELEMETRY'],
    ['/csp/rollingstart.lua', 'GDSP-ROLLINGSTART'],
    ['/csp/rolling_start.lua', 'GDSP Rolling Start & Race Control'],
  ]) {
    const res = await fetch(base + route);
    assert.equal(res.status, 200, route + ' doit répondre 200');
    assert.match(res.headers.get('content-type') || '', /^text\/plain/, route + ' doit être servi en text/plain');
    const body = await res.text();
    assert.ok(!body.trimStart().startsWith('<!DOCTYPE'), route + ' ne doit pas renvoyer une page HTML');
    assert.ok(body.includes(marker), route + ' doit contenir le marqueur ' + marker);
  }
});

test('Lua cleanliness.lua : détection collision, règles FIA agresseur/agressé, OnlineEvent et chat', () => {
  const prelude = `
    CHATS = {}
    EVENTS = {}
    COLLISION_CBS = {}
    SIM = { carsCount = 2, currentSessionIndex = 0, currentSessionTime = 42000, isOnlineRace = false, isAdmin = true }
    CARS = {
      [0] = {
        index = 0, sessionID = 0, isConnected = true, driverName = 'PiloteA', id = 'alfa_gta',
        position = { x = 0, y = 0, z = 10 }, velocity = { x = 0, y = 0, z = 30 },
        look = { x = 0, y = 0, z = 1 }, side = { x = 1, y = 0, z = 0 },
        speedKmh = 108, gas = 0.2, brake = 0.2, wheelsOutside = 0, collidedWith = -1, collisionDepth = 0,
      },
      [1] = {
        index = 1, sessionID = 1, isConnected = true, driverName = 'PiloteB', id = 'alfa_gta',
        position = { x = 0.2, y = 0, z = 6.2 }, velocity = { x = 0, y = 0, z = 38 },
        look = { x = 0, y = 0, z = 1 }, side = { x = 1, y = 0, z = 0 },
        speedKmh = 136.8, gas = 0.9, brake = 0, wheelsOutside = 0, collidedWith = -1, collisionDepth = 0,
      },
    }
    local pkt = {}
    ac = {
      getSim = function() return SIM end,
      getCar = function(i) return CARS[i] end,
      getDriverName = function(i) return CARS[i] and CARS[i].driverName or '' end,
      getCarID = function(i) return CARS[i] and CARS[i].id or '' end,
      configValues = function(defs)
        local t = {}
        for k, v in pairs(defs) do t[k] = v end
        t.evalWindowSec = 0
        return t
      end,
      onCarCollision = function(i, cb) COLLISION_CBS[i] = function(o) CARS[i].collidedWith = o + 1 cb(i) CARS[i].collidedWith = -1 end end,
      onSessionStart = function(_) end,
      sendChatMessage = function(m) CHATS[#CHATS + 1] = m end,
      StructItem = {
        key = function(k) return k end,
        int32 = function() return 'int32' end,
        string = function(n) return 'str' .. tostring(n) end,
      },
      OnlineEvent = function(_layout, _cb)
        return function()
          EVENTS[#EVENTS + 1] = {
            Score = pkt.Score, Agresseur = pkt.Agresseur, Agresse = pkt.Agresse, Car = pkt.Car, Time = pkt.Time,
          }
        end, function() return pkt end
      end,
    }
  `;
  const assertions = `
    local C = __GDSP_CLEANLINESS__
    assert(C and C.classifyCollision, 'export absent')

    -- 1) Contact très léger ignoré (< minDepth et vitesse relative < 10 km/h)
    CARS[1].velocity = { x = 0, y = 0, z = 31 }
    local light = C.classifyCollision(C.snapshotCar(CARS[0], 0), C.snapshotCar(CARS[1], 1), 0.002, nil)
    assert(light.status == 'ignored', 'touchette légère doit être ignorée')

    -- 2) Choc arrière franc : PiloteB derrière percute PiloteA -> PiloteB agresseur (+1), PiloteA 0
    CARS[1].velocity = { x = 0, y = 0, z = 40 }
    CARS[1].collisionDepth = 0.08
    script.update(0.05)
    assert(COLLISION_CBS[0] and COLLISION_CBS[1], 'hooks collision enregistrés sur chaque voiture')
    COLLISION_CBS[1](0)
    assert(C.state.scores['PiloteB'].points == 1, 'agresseur +1')
    assert(C.state.scores['PiloteA'].points == 0, 'agressé 0')
    assert(#EVENTS == 1 and EVENTS[1].Agresseur == 'PiloteB' and EVENTS[1].Agresse == 'PiloteA', 'OnlineEvent envoyé')
    assert(#CHATS == 1 and CHATS[1]:find('Agresseur : PiloteB') and CHATS[1]:find('Agressé : PiloteA'), 'chat envoyé')

    -- 3) Dépassement intérieur sans essieu avant à hauteur du rétro -> dépasseur agresseur
    local defSnap = {
      index = 0, name = 'Def', model = 'car', pos = { x = 0, y = 0, z = 10 },
      vel = { x = 0.5, y = 0, z = 30 }, look = { x = 0, y = 0, z = 1 }, side = { x = 1, y = 0, z = 0 },
      speedKmh = 108, gas = 0.3, brake = 0.1, wheelsOutside = 0, inPit = false, latDriftUnderBraking = 0,
    }
    local attNoOverlap = {
      index = 1, name = 'Att', model = 'car', pos = { x = 1.6, y = 0, z = 8.4 }, -- longOffset = -1.6 -> frontAxle = -0.25 < mirrorOffset(0.35)
      vel = { x = -0.8, y = 0, z = 34 }, look = { x = 0, y = 0, z = 1 }, side = { x = 1, y = 0, z = 0 },
      speedKmh = 122, gas = 0.7, brake = 0, wheelsOutside = 0, inPit = false, latDriftUnderBraking = 0,
    }
    local vNo = C.classifyCollision(defSnap, attNoOverlap, 0.05, nil)
    assert(vNo.status == 'fault' and vNo.aggressor.name == 'Att', 'sans engagement au rétro, attaquant fautif')

    -- 4) Priorité acquise (essieu avant >= rétro) et défenseur se rabat -> défenseur agresseur
    local defSqueeze = {
      index = 0, name = 'Def', model = 'car', pos = { x = 0, y = 0, z = 10 },
      vel = { x = 2.2, y = 0, z = 30 }, look = { x = 0, y = 0, z = 1 }, side = { x = 1, y = 0, z = 0 },
      speedKmh = 108, gas = 0.6, brake = 0, wheelsOutside = 0, inPit = false, latDriftUnderBraking = 0,
    }
    local attAlongside = {
      index = 1, name = 'Att', model = 'car', pos = { x = 1.7, y = 0, z = 9.4 }, -- longOffset = -0.6 -> frontAxle = +0.75 >= 0.35
      vel = { x = 0, y = 0, z = 33.5 }, look = { x = 0, y = 0, z = 1 }, side = { x = 1, y = 0, z = 0 },
      speedKmh = 120, gas = 0.5, brake = 0, wheelsOutside = 0, inPit = false, latDriftUnderBraking = 0,
    }
    local vDef = C.classifyCollision(defSqueeze, attAlongside, 0.05, nil)
    assert(vDef.status == 'fault' and vDef.aggressor.name == 'Def', 'rabattement du défenseur -> défenseur fautif')

    -- 5) Convergence mutuelle (« both contributed ») -> aucun point
    local attConverge = {
      index = 1, name = 'Att', model = 'car', pos = { x = 1.7, y = 0, z = 9.4 },
      vel = { x = -2.0, y = 0, z = 33.5 }, look = { x = 0, y = 0, z = 1 }, side = { x = 1, y = 0, z = 0 },
      speedKmh = 120, gas = 0.5, brake = 0, wheelsOutside = 0, inPit = false, latDriftUnderBraking = 0,
    }
    local vBoth = C.classifyCollision(defSqueeze, attConverge, 0.05, nil)
    assert(vBoth.status == 'both', 'convergence mutuelle = incident partagé sans sanction')

    -- 6) Sortie forcée post-contact -> l'autre pilote est agresseur
    local defNeutral = {
      index = 0, name = 'Def', model = 'car', pos = { x = 0, y = 0, z = 10 },
      vel = { x = 0, y = 0, z = 30 }, look = { x = 0, y = 0, z = 1 }, side = { x = 1, y = 0, z = 0 },
      speedKmh = 108, gas = 0.5, brake = 0, wheelsOutside = 0, inPit = false, latDriftUnderBraking = 0,
    }
    local vForced = C.classifyCollision(defNeutral, attAlongside, 0.05, { aForcedOff = false, bForcedOff = true })
    assert(vForced.status == 'fault' and vForced.aggressor.name == 'Def' and vForced.reason == 'forced_off_track')

    -- 7) collidedWith == 0 (contact rail/mur) sur une voiture distante ne doit JAMAIS accuser la voiture locale 0
    C.resetSession()
    CARS[0].position = { x = 0, y = 0, z = 500 }
    CARS[1].position = { x = 0, y = 0, z = 10 }
    CARS[1].collidedWith = 0
    CARS[1].collisionDepth = 0.12
    script.update(0.05)
    assert(#C.state.verdicts == 0, 'contact mur (collidedWith == 0) ignoré')

    -- 8) En ligne, seul le plus petit sessionID diffuse (jamais les deux clients en doublon)
    SIM.isOnlineRace = true
    CARS[0].sessionID = 8
    assert(C.shouldBroadcastForPair({ sessionID = 8, index = 0 }, { sessionID = 3, index = 1 }) == false)
    assert(C.shouldBroadcastForPair({ sessionID = 8, index = 0 }, { sessionID = 12, index = 1 }) == true)
    assert(C.utf8Trunc('PiloteÉté', 8) == 'PiloteÉ', 'troncature UTF-8 propre sans couper un caractère')
  `;
  runLuaWithPrelude('csp/cleanliness.lua', prelude, assertions);
});

// Deux voitures (et une troisième pour les suites d'accrochage) sur une ligne droite, 60 images/s.
// drive(t) place les voitures ; hit = instant du choc entre 0 et 1.
function contact(drive, { hit = 5, before = '' } = {}) {
  const prelude = `
    CHATS, POSTS, CBS = {}, {}, {}
    local function v(x, y, z) return { x = x, y = y, z = z } end
    vec3 = v
    SIM = { carsCount = 3, currentSessionIndex = 0, currentSessionTime = 0, isOnlineRace = false }
    CARS = {}
    for i = 0, 2 do CARS[i] = { index = i, sessionID = i, isConnected = true, driverName = 'P' .. i, id = 'lola',
      gas = 0.5, brake = 0, wheelsOutside = 0, collidedWith = -1, collisionDepth = 0.05, splinePosition = 0.5 } end
    function PUT(i, x, z, kmh, o)
      o = o or {}
      local c, yaw = CARS[i], math.rad(o.yaw or 0)
      c.position, c.velocity = v(x, 0, z), v(o.vx or 0, 0, kmh / 3.6)
      c.look, c.side, c.speedKmh = v(math.sin(yaw), 0, math.cos(yaw)), v(math.cos(yaw), 0, -math.sin(yaw)), kmh
      c.wheelsOutside, c.brake, c.gas = o.off or 0, o.brake or 0, o.gas or 0.5
    end
    __GDSP_CLEANLINESS_NET__ = { url = 'https://exemple.test/push', token = '' }
    web = { post = function(_, a, b, c)
      local body, cb = a, b
      if type(a) == 'table' then body, cb = b, c end
      if not body:find('"kind":"ping"') then POSTS[#POSTS + 1] = body end
      cb(nil, { status = 200 })
    end }
    ac = {
      getSim = function() return SIM end, getCar = function(i) return CARS[i] end,
      trackCoordinateToWorld = function(p) return v(p.x * 6, 0, 0) end,
      onCarCollision = function(i, cb) CBS[i] = function(o) CARS[i].collidedWith = o + 1 cb(i) CARS[i].collidedWith = -1 end end, onSessionStart = function() end,
      sendChatMessage = function(m) CHATS[#CHATS + 1] = m end,
    }`;
  const run = `
    local C, T = __GDSP_CLEANLINESS__, 0
    C.cfg.detectOverlap = 0 -- le choc est donné par le signal de CSP simulé
    local function DRIVE(t) PUT(2, 0, -500, 0) ${drive} end
    local function RUN(sec) for _ = 1, math.floor(sec * 60 + 0.5) do T = T + 1 / 60 DRIVE(T) script.update(1 / 60) end end
    ${before || `RUN(${hit})`}
    CBS[0](1) RUN(1.5)
    local V = C.state.verdicts[#C.state.verdicts]
    error('RESULT' .. table.concat({ V.status, V.reason, V.severity, V.aggressor and V.aggressor.name or '-',
      tostring(V.review == true), tostring(math.floor(V.relSpeedKmh + 0.5)), V.aggressor and tostring(C.state.scores[V.aggressor.name].points) or '-',
      tostring(#CHATS), POSTS[#POSTS]:match('"relSpeedKmh":(%d+)') }, '|') .. 'END', 0)`;
  try { runLuaWithPrelude('csp/cleanliness.lua', prelude, run); } catch (e) {
    const m = /RESULT(.*)END/s.exec(e.message);
    if (!m) throw e;
    const [status, reason, severity, aggressor, review, kmh, points, chats, posted] = m[1].split('|');
    return { status, reason, severity, aggressor, review: review === 'true', kmh: Number(kmh), points, chats: Number(chats), posted: Number(posted) };
  }
  throw new Error('aucun verdict');
}
const pick = (o, ...keys) => keys.map(k => o[k]);

test('Propreté 1.1 : perte de contrôle, retour en piste, voiture arrêtée et suite d’accrochage', () => {
  // Percuter par l'arrière une voiture normale : fautif, comme avant.
  const rear = (o, z = '90 + t * 25', kmh = 90) => `PUT(0, 0, ${z} + 4, ${kmh}, ${o}) PUT(1, 0, 90 + t * 25, 120)`;
  assert.deepEqual(pick(contact(rear('{}')), 'reason', 'aggressor', 'review'), ['rear_end', 'P1', false]);
  // La voiture de devant est en travers depuis une seconde : c'est elle qui est fautive.
  assert.deepEqual(pick(contact(rear('{ yaw = t > 4 and 90 or 0 }')), 'reason', 'aggressor', 'points'), ['lost_control', 'P0', '1']);
  // En travers à cause du choc lui-même : rien ne change.
  assert.equal(contact(rear('{ yaw = t > 4.95 and 90 or 0 }')).aggressor, 'P1');
  // Revenue en piste juste avant : présumée fautive, sans point.
  assert.deepEqual(pick(contact(rear('{ off = (t > 3 and t < 4) and 4 or 0 }')), 'reason', 'aggressor', 'review', 'points'), ['unsafe_rejoin', 'P0', true, '0']);
  // Un passage de 0,2 s sur le bas-côté ne compte pas.
  assert.equal(contact(rear('{ off = (t > 3.8 and t < 4) and 4 or 0 }')).reason, 'rear_end');
  assert.equal(contact(rear('{}', '90 + 125', 0)).reason, 'trouble_shared');
  // P2 envoie P0 en travers, puis P1 arrive dessus : incident partagé.
  const chain = contact(rear('{ yaw = t > 3.1 and 90 or 0 }'), { before: 'RUN(3) CBS[0](2) RUN(2)' });
  assert.deepEqual(pick(chain, 'status', 'reason'), ['both', 'trouble_shared']);
});

test('Propreté 1.1 : zigzag, rabattement et dépasseur présumé', () => {
  const weave = (f, yaw = 0) => `PUT(0, ${f}, 104 + t * 40, 144, { yaw = ${yaw} }) PUT(1, 0, 100 + t * 40, 160, { yaw = ${yaw} })`;
  // Droite, gauche, droite : zigzag. Une seule défense, même avec retour sur la trajectoire : non.
  assert.deepEqual(pick(contact(weave('2.5 * math.sin(t * 2.6) * (t < 5 and 1 or 0)')), 'reason', 'aggressor'), ['weaving', 'P0']);
  assert.equal(contact(weave('t < 2 and 0 or t < 4 and 3 or 0.2')).reason, 'rear_end');
  // P0 vient de doubler P1 et se rabat sur son aile avant.
  assert.deepEqual(pick(contact(`PUT(0, 1.8, 90 + t * 42.4, 150, { vx = t > 4.5 and -2 or 0 }) PUT(1, 0, 100 + t * 40, 144)`), 'reason', 'aggressor'), ['cut_in', 'P0']);
  // Côte à côte, contact peu clair : celui qui double est présumé fautif, sans point ni certitude.
  const side = contact(`PUT(0, 0, 100 + t * 40, 144) PUT(1, 1.8, 80 + t * 43.9, 160)`);
  assert.deepEqual(pick(side, 'reason', 'aggressor', 'review', 'points', 'chats'), ['overtaker_presumed', 'P1', true, '0', 1]);
  // Côte à côte depuis longtemps : partagé.
  assert.deepEqual(pick(contact(`PUT(0, 0, 100 + t * 40, 144) PUT(1, 1.8, 99.5 + t * 40, 152)`), 'status', 'reason'), ['both', 'both_contributed']);
});

test('Propreté 1.1 : gravité et vitesse du choc envoyées au site', () => {
  const hit = (kmh, o = '{}') => contact(`PUT(0, 0, 104 + t * 25, 90, ${o}) PUT(1, 0, 100 + t * 25, ${90 + kmh})`);
  assert.deepEqual(pick(hit(12), 'severity', 'posted'), ['light', 12]);
  assert.deepEqual(pick(hit(25), 'severity', 'posted'), ['medium', 25]);
  assert.deepEqual(pick(hit(45), 'severity', 'posted'), ['heavy', 45]);
  assert.equal(hit(12, '{ off = t > 5.5 and 4 or 0 }').severity, 'medium');
});

// Scène libre : même décor que contact(), mais `run` choisit la suite et la valeur renvoyée.
function scene(drive, run) {
  const prelude = `
    CHATS, POSTS, CBS = {}, {}, {}
    local function v(x, y, z) return { x = x, y = y, z = z } end
    vec3 = v
    SIM = { carsCount = 2, currentSessionIndex = 0, currentSessionTime = 0, isOnlineRace = false, raceSessionType = 3 }
    CARS = {}
    for i = 0, 1 do CARS[i] = { index = i, sessionID = i, isConnected = true, driverName = 'P' .. i, id = 'lola', lapCount = 4,
      gas = 0.5, brake = 0, wheelsOutside = 0, collidedWith = -1, collisionDepth = 0.05 } end
    function PUT(i, x, z, kmh, o)
      o = o or {}
      local c = CARS[i]
      c.position, c.velocity, c.speedKmh = v(x, 0, z), v(o.vx or 0, 0, kmh / 3.6), kmh
      c.look, c.side = v(0, 0, 1), v(1, 0, 0)
      c.splinePosition = (0.98 + z / 5000) % 1 -- la ligne est franchie pendant la scène
      c.wheelsOutside, c.brake, c.gas = o.off or 0, o.brake or 0, o.gas or 0.5
    end
    __GDSP_CLEANLINESS_NET__ = { url = 'https://exemple.test/push', token = '' }
    web = { post = function(_, a, b, c)
      local body, cb = a, b
      if type(a) == 'table' then body, cb = b, c end
      if not body:find('"kind":"ping"') then POSTS[#POSTS + 1] = body end
      cb(nil, { status = 200 })
    end }
    ac = { getSim = function() return SIM end, getCar = function(i) return CARS[i] end,
      trackCoordinateToWorld = function(p) return v(p.x * 6, 0, 0) end,
      onCarCollision = function(i, cb) CBS[i] = function(o) CARS[i].collidedWith = o + 1 cb(i) CARS[i].collidedWith = -1 end end, onSessionStart = function() end,
      sendChatMessage = function(m) CHATS[#CHATS + 1] = m end }`;
  const code = `
    local C, T = __GDSP_CLEANLINESS__, 0
    C.cfg.detectOverlap = 0 -- le choc est donné par le signal de CSP simulé
    local function DRIVE(t) ${drive} end
    local function RUN(sec) for _ = 1, math.floor(sec * 60 + 0.5) do T = T + 1 / 60 DRIVE(T) script.update(1 / 60) end end
    ${run}
    error('RESULT' .. #CHATS .. '|[' .. table.concat(POSTS, ',') .. ']END', 0)`;
  try { runLuaWithPrelude('csp/cleanliness.lua', prelude, code); } catch (e) {
    const m = /RESULT(\d+)\|(.*)END/s.exec(e.message);
    if (!m) throw e;
    return { chats: Number(m[1]), posts: JSON.parse(m[2]) };
  }
  throw new Error('aucun résultat');
}

test('Propreté 1.2.1 : relevé renvoyé quand la première forme d’envoi reste muette, et signe de vie sans contact', () => {
  const drive = 'PUT(0, 0, 104 + t * 25, 90) PUT(1, 0, 100 + t * 25, 120)';
  const mute = `
    RAW = {}
    web.post = function(url, a, b, c)
      if type(a) ~= 'table' then RAW[#RAW + 1] = 'muet' return end
      RAW[#RAW + 1] = b
      c(nil, { status = 200 })
    end`;
  const { posts } = scene(drive, `${mute} RUN(5) CBS[0](1) RUN(30) POSTS = RAW
    for i, b in ipairs(POSTS) do if b == 'muet' then POSTS[i] = '"muet"' end end`);
  assert.deepEqual(posts.map(p => p === 'muet' ? p : p.kind || p.status), ['muet', 'ping', 'fault']);
  assert.equal(posts[1].driver, 'P0');
  assert.match(posts[1].version, /1\.2\.\d/);
  // En ligne, chaque pilote du contact envoie, même sans le plus petit numéro ; un simple témoin non.
  const online = sid => `SIM.isOnlineRace = true CARS[0].sessionID = ${sid} RUN(5) CBS[0](1) RUN(3)`;
  const seen = scene(drive, online(9));
  assert.deepEqual([seen.posts.length, seen.chats], [1, 0]);
  assert.equal(scene(drive, online(0)).chats, 1);
});

test('Propreté 1.2.2 : contact trouvé par la position quand CSP ne signale rien', () => {
  // P1 rattrape P0 de 30 km/h et reste collé après le choc ; dx = écart latéral.
  const run = (dx, more = '') => scene(`
    local gap = math.max(4.05, 20 - t * 8.33)
    local v1 = gap > 4.05 and 120 or 90
    PUT(1, 0, 100 + t * 25, 90) PUT(0, ${dx}, 100 + t * 25 - gap, v1)
    ${more}`, 'C.cfg.detectOverlap = 1 RUN(5)').posts.filter(p => p.status);
  const [hit, ...rest] = run(0);
  assert.equal(rest.length, 0);
  assert.deepEqual([hit.status, hit.aggressor, hit.reason, Math.round(hit.relSpeedKmh)], ['fault', 'P0', 'rear_end', 30]);
  assert.equal(run(3).length, 0, 'une voiture à côté, sans se toucher');
  assert.equal(run(0, 'CARS[1].isInPitlane = true').length, 0, 'stands ignorés');
  assert.equal(run(0, 'CARS[1].position.y = 6').length, 0, 'pont');
});

test('Propreté 1.2.3 : choc signalé par CSP sans dire avec qui, comme en ligne', () => {
  // P0 est à `gap` m derrière P1 et `dv` km/h plus vite ; CSP appelle le rappel, collidedWith reste à -1.
  const run = (gap, dv) => scene(`
    PUT(1, 0, 100 + t * 25, 90) PUT(0, 0, 100 + t * 25 - 4.1 - ${gap}, 90 + ${dv})`,
  'C.cfg.detectOverlap = 1 RUN(2) CBS[0](-2) RUN(2)').posts.filter(p => p.status);
  const [hit] = run(0.3, 6);
  assert.deepEqual([hit.aggressor, hit.victim, hit.severity], ['P0', 'P1', 'light']);
  assert.equal(run(0.3, 2).length, 0, 'frôlement à la même vitesse');
  assert.equal(run(2, 30).length, 0, 'mur : aucune voiture assez proche');
});

test('Propreté 1.2 : détail du contact et place rendue, reprise ou gardée', () => {
  // P1 tape P0 à t = 5, passe devant, puis roule à `after` km/h ; P0 repart à 90 km/h.
  const race = (after, o = '{ gas = 0 }', p0 = 90) => scene(`
    if t < 5 then PUT(0, 0, 104 + t * 25, 90) PUT(1, 0, 100 + t * 25, 120)
    else local d = t - 5
      PUT(0, 3, 229 + math.max(0, d - 3) * ${p0 / 3.6}, d < 3 and 20 or ${p0}, { off = d < 1 and 4 or 0 })
      if d < 6 then PUT(1, 0, 230 + d * 25, 90) else PUT(1, 0, 380 + (d - 6) * ${after} / 3.6, ${after}, ${o}) end
    end`, 'RUN(5) CBS[1](0) RUN(100)').posts;
  const [hit, end] = race(20);
  assert.deepEqual([hit.aggressor, hit.contact, hit.sessionType], ['P1', true, 'race']);
  assert.deepEqual([hit.detail.shape, hit.detail.lap, hit.detail.speedA, hit.detail.speedB, hit.detail.offA, hit.detail.offB], ['rear', 4, 120, 90, false, true]);
  assert.deepEqual([end.kind, end.outcome, end.aggressor, end.sessionTimeMs], ['followup', 'returned', 'P1', hit.sessionTimeMs]);
  assert.ok(end.victimSlowSec > 1 && end.victimSlowSec < 3, String(end.victimSlowSec));
  // Il ne ralentit pas : place gardée. Il ralentit parce qu'il est hors piste : place seulement reprise.
  assert.equal(race(90)[1].outcome, 'kept');
  assert.equal(race(20, '{ gas = 0, off = 4 }')[1].outcome, 'retaken');
  assert.equal(race(80, '{ gas = 0.8 }', 140)[1].outcome, 'retaken');
});

test('Propreté 1.2 : retour en piste gênant sans contact, à vérifier et sans message chat', () => {
  // P0 revient à 40 km/h ; P1 arrive à 150 km/h et freine (ou non) à 1,2 s de lui.
  const rejoin = ({ off = 't < 4', brake = 1, x = 0, run = 'RUN(9)' } = {}) => scene(`
    PUT(0, 0, 200 + t * 11.1, 40, { off = (t > 2 and ${off}) and 4 or 0 })
    local z = 200 + 4.5 * 11.1 - 36 + (t - 4.5) * 41.7
    if t < 4.5 then PUT(1, ${x}, z, 150) else PUT(1, ${x}, 200 + 4.5 * 11.1 - 36 + (t - 4.5) * 11.1, 150 - math.min(1, t - 4.5) * 110, { brake = ${brake}, gas = 0 }) end`, run);
  const { posts, chats } = rejoin();
  assert.equal(posts.length, 1);
  assert.deepEqual([posts[0].reason, posts[0].aggressor, posts[0].victim, posts[0].review, posts[0].contact, chats], ['unsafe_rejoin_no_contact', 'P0', 'P1', true, false, 0]);
  assert.equal(rejoin({ off: 'false' }).posts.length, 0, 'jamais sorti de la piste');
  assert.equal(rejoin({ brake: 0 }).posts.length, 0, 'l’autre n’a pas été gêné');
  assert.equal(rejoin({ x: 7 }).posts.length, 0, 'passé loin à côté');
  // Contact juste après : un seul relevé, celui du contact.
  const touched = rejoin({ run: 'RUN(5) CBS[1](0) RUN(4)' }).posts.filter(p => p.kind !== 'followup');
  assert.deepEqual(touched.map(p => p.reason), ['unsafe_rejoin']);
});

test('Lua rollingstart.lua : rampe progressive en course, annonce chat et relâchement propre au reset', () => {
  const prelude = `
    CHATS = {}
    THROTTLES = {}
    SIM = {
      raceSessionType = 3, currentSessionIndex = 0, currentSessionTime = 0,
      timeToSessionStart = 2000, isSessionStarted = false, isOnlineRace = false, isAdmin = true,
    }
    CAR0 = { index = 0, racePosition = 1, speedKmh = 0, gas = 0, brake = 0, isInPit = false, isInPitlane = false }
    physics = {
      forceUserThrottleFor = function(dur, val) THROTTLES[#THROTTLES + 1] = { dur = dur, val = val } end,
      forceUserBrakesFor = function() end,
    }
    ac = {
      SessionType = { Race = 3 },
      getSim = function() return SIM end,
      getCar = function(i) return i == 0 and CAR0 or nil end,
      configValues = function(defs)
        local t = {}
        for k, v in pairs(defs) do t[k] = v end
        t.launchSpeedKmh = 65
        t.rampDurationSec = 2.0
        return t
      end,
      onSessionStart = function(_) end,
      sendChatMessage = function(m) CHATS[#CHATS + 1] = m end,
    }
  `;
  const assertions = `
    local R = __GDSP_ROLLINGSTART__
    assert(R.cfg.launchSpeedKmh == 65)

    -- Avant le signal de départ : aucune action
    script.update(0.1)
    assert(R.state.phase == 0 and #CHATS == 0 and #THROTTLES == 0)

    -- Signal de départ : rampe progressive + message chat
    SIM.timeToSessionStart = 0
    SIM.isSessionStarted = true
    SIM.currentSessionTime = 100
    script.update(0.1)
    assert(R.state.phase == 1, 'en rampe')
    assert(#CHATS == 1 and CHATS[1]:find('Départ lancé — rolling start'), 'message chat envoyé')
    assert(#THROTTLES >= 1 and THROTTLES[1].val > 0, 'accélération progressive appliquée')

    -- Après la durée de rampe : relâchement complet (voiture libre)
    SIM.currentSessionTime = 2600
    script.update(2.2)
    assert(R.state.phase == 2 and R.state.controlsTouched == false, 'contrôles relâchés en fin de rampe')

    -- Redémarrage de session (horloge qui recule) : réinitialisation propre sans blocage
    SIM.currentSessionTime = 0
    SIM.isSessionStarted = false
    SIM.timeToSessionStart = 3000
    script.update(0.1)
    assert(R.state.phase == 0 and R.state.announced == false and R.state.controlsTouched == false)

    -- Freinage d'urgence ou point mort au départ : ne jamais forcer les gaz contre le pilote
    THROTTLES = {}
    CAR0.brake = 0.3
    SIM.timeToSessionStart = 0
    SIM.isSessionStarted = true
    SIM.currentSessionTime = 100
    script.update(0.1)
    assert(R.state.phase == 1 and #THROTTLES == 0, 'aucun gaz forcé si le pilote freine')
    CAR0.brake = 0
    CAR0.gear = 0
    script.update(0.1)
    assert(#THROTTLES == 0, 'aucun gaz forcé au point mort')

    -- Reconnexion tardive en pleine course (> 15 s) : passe directement en PHASE_RELEASED sans freiner le peloton
    R.resetState()
    CAR0.gear = 3
    CAR0.speedKmh = 180
    SIM.currentSessionTime = 60000
    script.update(0.1)
    assert(R.state.phase == 2 and #THROTTLES == 0, 'reconnexion tardive libre sans bridage')
  `;
  runLuaWithPrelude('csp/rollingstart.lua', prelude, assertions);
});

