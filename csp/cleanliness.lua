-- GDSP Propreté — classement propreté avec attribution agresseur / agressé ([SCRIPT_3])
--
-- Script CSP Lua en ligne poussé par le serveur via `csp_extra_options.ini` :
--   [SCRIPT_3]
--   SCRIPT = 'https://gdsp.duckdns.org/csp/cleanliness.lua'
--   REQUIRED = 0
--
-- Principes :
--   * STRICTEMENT READ-ONLY sur la physique : aucune modification de voiture,
--     aucune pénalité de jeu, aucune interdiction de conduite. Le script est
--     sûr pour un serveur public comme pour une manche officielle.
--   * Détection par `ac.onCarCollision(carIndex, callback)` sur les voitures du
--     serveur + repli dans `script.update` sur `car.collidedWith` / `car.collisionDepth`,
--     avec dédoublonnage temporel par paire de voitures (un même contact entre
--     A et B n'est jugé qu'une seule fois).
--   * Attribution de la faute selon les critères FIA (Driving Standards
--     Guidelines, Appendix L Ch. IV, appliqués par la FFSA) :
--       1. Sévérité minimale : collisions très légères ignorées
--          (`collisionDepth < minDepth` et vitesse relative `< minRelSpeedKmh`).
--       2. Droit au virage (overlap longitudinal dans le repère de la voiture
--          défendue) :
--            - dépassement intérieur : l'essieu avant de l'attaquant doit être
--              au moins à hauteur du rétroviseur / habitacle du défenseur ;
--            - dépassement extérieur : l'essieu avant de l'attaquant doit être
--              devant l'essieu avant du défenseur.
--          Sans cet engagement minimal, l'attaquant (derrière) est l'agresseur.
--       3. Responsabilité du défenseur quand l'engagement est acquis : si le
--          vecteur vitesse du défenseur converge nettement vers l'attaquant ou
--          s'il bouge latéralement sous freinage après le début de sa
--          décélération alors que l'attaquant tient sa ligne, le défenseur est
--          l'agresseur.
--       4. Évitement / freinage : celui qui freine fort pour éviter quand
--          l'autre maintient les gaz / ne freine pas est l'agressé ; si les
--          deux contribuent (convergence mutuelle ou comportements symétriques),
--          l'incident est classé « partagé » (« both contributed ») et personne
--          ne prend de point.
--       5. Sortie forcée : une courte fenêtre d'observation (1,2 s) après le
--          choc permet de repérer un pilote contraint de sortir de piste
--          (`wheelsOutside >= 3`) pour éviter ou sous l'effet direct du choc ;
--          s'il n'était pas déjà fautif, l'autre est désigné agresseur.
--       6. Règles des courses historiques (Annexe L 2003, clubs VHC), depuis 1.1.0 :
--            - perte de contrôle ou retour en piste gênant : la voiture en perdition
--              est fautive, même tapée par l'arrière (retour en piste : à vérifier) ; si elle venait d'être
--              touchée par une autre, c'est une suite d'accrochage (partagé) ;
--            - zigzag : trois écarts de ligne ou plus en ligne droite avant le choc ;
--            - rabattement trop tôt de celui qui vient de doubler ;
--            - contact peu clair : « dépasseur présumé fautif, à vérifier », sans point.
--       7. Gravité (léger / moyen / lourd) selon la vitesse du choc et la sortie de piste.
--   * Relevés pour la Commission, depuis 1.2.0 (jamais de point ni de message chat) :
--       - détail du contact : forme du choc, tour, endroit, vitesses, freins, sortie de piste ;
--       - retour en piste qui oblige une voiture à freiner fort ou à s'écarter, sans contact ;
--       - après une faute : place rendue ou gardée, et temps où la victime est restée ralentie.
--   * Barème :
--       - Agresseur : +1 point d'agressivité au classement propreté ;
--       - Agressé : +`victimBonus` (0 par défaut) ;
--       - Incident partagé (« both ») : 0 pour chacun.
--   * Diffusion : événement réseau `ac.OnlineEvent` (clé `cleanlinessScoreEnd`
--     avec les champs `Score`, `Agresseur`, `Agresse`, `Car`, `Time`) + message
--     chat via `ac.sendChatMessage` (« Agresseur : PiloteA — Agressé : PiloteB »)
--     émis par une seule instance autoritaire pour éviter tout doublon en ligne.
--   * Persistance optionnelle : mémoire + `ac.storage` si disponible + écriture
--     protégée par `pcall` dans `cleanliness-scores.json` lorsque l'hôte Lua
--     expose `io.open` (ignorée proprement dans le bac à sable client CSP).

local VERSION = 'GDSP-CLEANLINESS 1.2.3'

local CFG_DEFAULTS = {
  enabled = 1,
  minDepth = 0.015,            -- profondeur minimale de pénétration (m)
  detectOverlap = 1,           -- repère aussi les contacts d'après la position des voitures
  minSignalKmh = 4,            -- même seuil quand CSP signale lui-même le choc (km/h)
  minRelSpeedKmh = 10,         -- vitesse relative minimale (km/h)
  pairCooldownSec = 4.0,       -- anti-rebond par paire de voitures (s)
  evalWindowSec = 1.2,         -- fenêtre post-impact pour observer une sortie forcée (s)
  carHalfLengthM = 2.25,       -- demi-longueur typique pour estimer essieu avant / rétro
  frontAxleOffsetM = 1.35,     -- distance centre -> essieu avant (m)
  mirrorOffsetM = 0.35,        -- distance centre -> rétroviseur / montant A (m)
  lateralCloseM = 2.6,         -- proximité latérale max pour parler de côte-à-côte (m)
  convergeMps = 1.35,          -- vitesse latérale de rabattement significative (m/s)
  brakeMoveLatMps = 1.10,      -- déport latéral sous freinage (m/s)
  hardBrake = 0.45,            -- seuil de freinage franc (0..1)
  fullGas = 0.55,              -- seuil de maintien d'accélérateur (0..1)
  lostAngleDeg = 45,           -- angle nez / trajectoire d'une perte de contrôle (degrés)
  weaveM = 1.5,                -- écart de ligne minimal compté pour un zigzag (m)
  mediumKmh = 20,              -- vitesse de choc d'un contact moyen (km/h)
  heavyKmh = 40,               -- vitesse de choc d'un contact lourd (km/h)
  rejoinTtcSec = 1.5,          -- retour en piste : temps avant choc jugé dangereux (s)
  rejoinClosingKmh = 30,       -- retour en piste : écart de vitesse minimal (km/h)
  followSec = 90,              -- suivi d'une faute : place rendue ou gardée (s)
  victimBonus = 0,             -- 0 par défaut (optionnel, conformément au cahier des charges)
  announceChat = 1,            -- message chat sur verdict agresseur / agressé
  announceShared = 0,          -- annoncer aussi les faits de course partagés (0 = silencieux)
  pushUrl = '',                -- URL consultative optionnelle (/api/cleanliness/push)
  pushToken = '',              -- jeton optionnel injecté par le serveur web
  persistFile = 'cleanliness-scores.json',
  debug = 0,
}

-------------------------------------------------------------------------------
-- Utilitaires sûrs (les structs Cdata CSP lèvent sur champ inconnu).
-------------------------------------------------------------------------------
local function clamp(x, lo, hi)
  if x < lo then return lo end
  if x > hi then return hi end
  return x
end

local function utf8Trunc(s, maxBytes)
  s = tostring(s or '')
  if #s <= maxBytes then return s end
  local nextByte = s:byte(maxBytes + 1)
  if not nextByte or nextByte < 0x80 or nextByte >= 0xC0 then
    return s:sub(1, maxBytes)
  end
  local cut = maxBytes
  while cut > 0 do
    local b = s:byte(cut)
    if b >= 0xC0 then return s:sub(1, cut - 1) end
    if b < 0x80 then return s:sub(1, cut) end
    cut = cut - 1
  end
  return ''
end

local function safeField(obj, key)
  if obj == nil then return nil end
  local ok, v = pcall(function() return obj[key] end)
  if ok then return v end
  return nil
end

local function safeNum(obj, key, fallback)
  local v = safeField(obj, key)
  local n = tonumber(v)
  if n ~= nil and n == n then return n end
  return fallback
end

local function safeBool(obj, key)
  return safeField(obj, key) == true
end

local function safeVec(obj, key)
  local v = safeField(obj, key)
  if v == nil then return nil end
  local ok, x, y, z = pcall(function() return tonumber(v.x), tonumber(v.y), tonumber(v.z) end)
  if ok and x and y and z then return { x = x, y = y, z = z } end
  return nil
end

local function safeLog(msg)
  if type(ac) == 'table' and type(ac.log) == 'function' then
    pcall(ac.log, '[GDSP-CLEAN] ' .. tostring(msg))
  end
end

local function vecSub(a, b)
  return { x = a.x - b.x, y = a.y - b.y, z = a.z - b.z }
end

local function vecDot(a, b)
  return a.x * b.x + a.y * b.y + a.z * b.z
end

local function vecLen(a)
  return math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z)
end

local function vecNorm(a)
  local l = vecLen(a)
  if l < 1e-6 then return { x = 0, y = 0, z = 1 }, 0 end
  return { x = a.x / l, y = a.y / l, z = a.z / l }, l
end

local function sanitizeCfg(raw)
  local c = {}
  for k, def in pairs(CFG_DEFAULTS) do
    local v = raw and raw[k]
    if v == nil or v == '' then
      c[k] = def
    elseif type(def) == 'number' then
      c[k] = tonumber(v) or def
    else
      c[k] = tostring(v)
    end
  end
  c.enabled = c.enabled ~= 0 and 1 or 0
  c.minDepth = clamp(c.minDepth, 0, 1.0)
  c.minRelSpeedKmh = clamp(c.minRelSpeedKmh, 0, 120)
  c.pairCooldownSec = clamp(c.pairCooldownSec, 0.5, 30)
  c.evalWindowSec = clamp(c.evalWindowSec, 0, 5)
  c.announceChat = c.announceChat ~= 0 and 1 or 0
  c.announceShared = c.announceShared ~= 0 and 1 or 0
  c.debug = c.debug ~= 0 and 1 or 0
  return c
end

local sim = (type(ac) == 'table' and type(ac.getSim) == 'function') and ac.getSim() or nil
local okCfg, readCfg = false, nil
if type(ac) == 'table' and type(ac.configValues) == 'function' then
  okCfg, readCfg = pcall(ac.configValues, CFG_DEFAULTS)
end
local cfg = sanitizeCfg(okCfg and readCfg or CFG_DEFAULTS)
if type(__GDSP_CLEANLINESS_NET__) == 'table' then
  if cfg.pushUrl == '' and type(__GDSP_CLEANLINESS_NET__.url) == 'string' then
    cfg.pushUrl = __GDSP_CLEANLINESS_NET__.url
  end
  if cfg.pushToken == '' and type(__GDSP_CLEANLINESS_NET__.token) == 'string' then
    cfg.pushToken = __GDSP_CLEANLINESS_NET__.token
  end
end

-------------------------------------------------------------------------------
-- État du classement propreté et historique court par voiture.
-------------------------------------------------------------------------------
local state = {
  now = 0,
  lastSessionIdx = -1,
  ownVel = {},             -- vitesses récentes de notre voiture (secousse d'un choc)
  hookedCars = {},         -- [carIndex] = true une fois ac.onCarCollision attaché
  pairCooldown = {},       -- ["min:max"] = timestamp du dernier contact pris en compte
  pending = {},            -- incidents en attente de fin de fenêtre (sortie forcée)
  carHist = {},            -- [carIndex] = { brakingSince, brakeStartLat, prevOffTrack, lastCollidedWith }
  scores = {},             -- [driverKey] = { name, car, points, victimCount, sharedCount, incidents }
  follows = {},            -- fautes suivies : place rendue ou gardée
  rejoins = {},            -- retours en piste gênants, en attente (annulés si contact)
  verdicts = {},           -- journal mémoire des verdicts de la session
}

local persistentStore = nil
if type(ac) == 'table' and type(ac.storage) == 'function' then
  local okS, st = pcall(ac.storage, { scoresJson = '{}' })
  if okS and st then persistentStore = st end
end

local function jsonEscape(s)
  s = tostring(s or '')
  return (s:gsub('\\', '\\\\'):gsub('"', '\\"'):gsub('\n', '\\n'):gsub('\r', '\\r'):gsub('\t', '\\t'))
end

local function serializeScores()
  local parts = {}
  local keys = {}
  for k in pairs(state.scores) do keys[#keys + 1] = k end
  table.sort(keys)
  for i = 1, #keys do
    local k = keys[i]
    local e = state.scores[k]
    parts[#parts + 1] = string.format(
      '{"driver":"%s","car":"%s","score":%d,"victim":%d,"shared":%d,"incidents":%d}',
      jsonEscape(e.name), jsonEscape(e.car),
      tonumber(e.points) or 0, tonumber(e.victimCount) or 0,
      tonumber(e.sharedCount) or 0, tonumber(e.incidents) or 0
    )
  end
  return '{"version":"' .. jsonEscape(VERSION) .. '","drivers":[' .. table.concat(parts, ',') .. ']}'
end

local function persistScores()
  local payload = serializeScores()
  if persistentStore then
    pcall(function() persistentStore.scoresJson = payload end)
  end
  local path = tostring(cfg.persistFile or '')
  if path ~= '' and not path:find('..', 1, true) and not path:find('[/\\]') then
    if type(io) == 'table' and type(io.open) == 'function' then
      pcall(function()
        local f = io.open(path, 'w')
        if f then f:write(payload); f:close() end
      end)
    end
  end
end

-------------------------------------------------------------------------------
-- Lecture d'une voiture et repère local (avant / droite).
-------------------------------------------------------------------------------
local function getCar(idx)
  if type(ac) ~= 'table' or type(ac.getCar) ~= 'function' then return nil end
  local ok, c = pcall(ac.getCar, idx)
  if ok then return c end
  return nil
end

local function carsCount()
  local n = safeNum(sim, 'carsCount', nil)
  if n and n > 0 then return math.floor(n) end
  return 0
end

local function driverName(car, fallbackIdx)
  local idx = safeNum(car, 'index', fallbackIdx or 0)
  if type(ac) == 'table' and type(ac.getDriverName) == 'function' then
    local ok, n = pcall(ac.getDriverName, idx)
    if ok and type(n) == 'string' and n ~= '' then return n end
  end
  local direct = safeField(car, 'driverName')
  if type(direct) == 'string' and direct ~= '' then return direct end
  return 'Voiture #' .. tostring(idx)
end

local function carModel(car, fallbackIdx)
  local idx = safeNum(car, 'index', fallbackIdx or 0)
  if type(ac) == 'table' and type(ac.getCarID) == 'function' then
    local ok, id = pcall(ac.getCarID, idx)
    if ok and type(id) == 'string' and id ~= '' then return id end
  end
  local direct = safeField(car, 'id')
  if type(direct) == 'string' and direct ~= '' then return direct end
  return 'car_' .. tostring(idx)
end

local function snapshotCar(car, idx)
  if not car then return nil end
  local pos = safeVec(car, 'position') or { x = 0, y = 0, z = 0 }
  local vel = safeVec(car, 'velocity')
  local look = safeVec(car, 'look')
  local side = safeVec(car, 'side')
  local speedKmh = safeNum(car, 'speedKmh', nil)
  if not vel then
    local sp = (speedKmh or 0) / 3.6
    local fwd = look and (vecNorm(look)) or { x = 0, y = 0, z = 1 }
    vel = { x = fwd.x * sp, y = fwd.y * sp, z = fwd.z * sp }
  end
  if not speedKmh then speedKmh = vecLen(vel) * 3.6 end
  if not look then
    local n, l = vecNorm(vel)
    look = l > 0.5 and n or { x = 0, y = 0, z = 1 }
  else
    look = (vecNorm(look))
  end
  if not side then
    -- Produit vectoriel up(0,1,0) × look -> vecteur droite sur plan horizontal.
    side = (vecNorm({ x = look.z, y = 0, z = -look.x }))
  else
    side = (vecNorm(side))
  end
  local hist = state.carHist[idx] or {}
  return {
    index = idx,
    sessionID = safeNum(car, 'sessionID', idx),
    name = driverName(car, idx),
    model = carModel(car, idx),
    pos = pos,
    vel = vel,
    look = look,
    side = side,
    speedKmh = speedKmh,
    spline = safeNum(car, 'splinePosition', 0),
    lap = safeNum(car, 'lapCount', nil),
    gas = clamp(safeNum(car, 'gas', 0), 0, 1),
    brake = clamp(safeNum(car, 'brake', 0), 0, 1),
    wheelsOutside = safeNum(car, 'wheelsOutside', 0),
    inPit = safeBool(car, 'isInPit') or safeBool(car, 'isInPitlane'),
    brakingSince = hist.brakingSince,
    latDriftUnderBraking = hist.latDrift or 0,
    trouble = hist.trouble,      -- 'spin' / 'rejoin' / 'stopped' / 'chain', établi avant le choc
    zigzags = hist.zigzags or 0,
  }
end

-------------------------------------------------------------------------------
-- Événement réseau CSP (`cleanlinessScoreEnd`) + annonce chat sans doublon.
-------------------------------------------------------------------------------
local sendCleanEvt, accessCleanEvt = nil, nil
local lastPeerEvtAt = {}

local function onCleanlinessEvent(sender, message)
  if not message then return end
  local aggr = tostring(message.Agresseur or '')
  local vict = tostring(message.Agresse or '')
  if aggr == '' or #aggr > 48 or #vict > 48 then return end
  -- Si un pair autoritaire publie un verdict que nous n'avons pas localement,
  -- on met à jour le tableau mémoire sans jamais accepter un saut arbitraire (> +1).
  local me = getCar(0)
  local senderSid = sender and safeNum(sender, 'sessionID', safeNum(sender, 'index', -1)) or -1
  local mySid = me and safeNum(me, 'sessionID', safeNum(me, 'index', 0)) or 0
  if sender and me and senderSid == mySid then return end
  if senderSid >= 0 then
    local lastAt = lastPeerEvtAt[senderSid]
    if lastAt and (state.now - lastAt) < 1.0 then return end
    lastPeerEvtAt[senderSid] = state.now
  end
  local entry = state.scores[aggr]
  if not entry then
    state.scores[aggr] = {
      name = aggr, car = tostring(message.Car or ''),
      points = 1,
      victimCount = 0, sharedCount = 0, incidents = 1,
    }
  elseif (tonumber(message.Score) or 0) > entry.points then
    entry.points = entry.points + 1
    entry.incidents = (entry.incidents or 0) + 1
  end
  if vict ~= '' and not state.scores[vict] then
    state.scores[vict] = { name = vict, car = '', points = 0, victimCount = 1, sharedCount = 0, incidents = 1 }
  end
end

if type(ac) == 'table' and type(ac.OnlineEvent) == 'function' and type(ac.StructItem) == 'table' then
  local okE, sE, aE = pcall(function()
    return ac.OnlineEvent({
      ac.StructItem.key('cleanlinessScoreEnd'),
      Score = ac.StructItem.int32(),
      Agresseur = ac.StructItem.string(48),
      Agresse = ac.StructItem.string(48),
      Car = ac.StructItem.string(40),
      Time = ac.StructItem.int32(),
    }, onCleanlinessEvent)
  end)
  if okE then sendCleanEvt, accessCleanEvt = sE, aE end
end

-- Seule une instance publie sur le chat / OnlineEvent par incident pour éviter
-- que plusieurs clients connectés n'envoient plusieurs fois la même ligne :
--   - hors ligne : cette instance publie ;
--   - en ligne : l'instance de la voiture impliquée ayant le plus petit `sessionID`
--     (identifiant réseau unique et identique sur tous les clients, contrairement
--     à `car.index` qui vaut toujours 0 pour la voiture locale).
local function shouldBroadcastForPair(snapA, snapB)
  if not sim or not safeBool(sim, 'isOnlineRace') then return true end
  local me = getCar(0)
  if not me then return true end
  local mySid = safeNum(me, 'sessionID', safeNum(me, 'index', 0))
  local sidA = type(snapA) == 'table' and (snapA.sessionID or snapA.index or 0) or (tonumber(snapA) or 0)
  local sidB = type(snapB) == 'table' and (snapB.sessionID or snapB.index or 0) or (tonumber(snapB) or 0)
  return mySid == math.min(sidA, sidB)
end

-- Chaque pilote du contact envoie le relevé : l'autre peut ne pas l'avoir vu (décalage réseau)
-- ou ne pas avoir le script. Le site écarte le second.
local function shouldSendForPair(snapA, snapB)
  if not sim or not safeBool(sim, 'isOnlineRace') then return true end
  return snapA.index == 0 or snapB.index == 0
end

local function safeSessionMeta()
  local serverName, trackId, trackConfig = '', '', ''
  if type(ac) == 'table' then
    if type(ac.getServerName) == 'function' then
      local ok, v = pcall(ac.getServerName)
      if ok and type(v) == 'string' then serverName = v end
    end
    if type(ac.getTrackID) == 'function' then
      local ok, v = pcall(ac.getTrackID)
      if ok and type(v) == 'string' then trackId = v end
    end
    if type(ac.getTrackLayout) == 'function' then
      local ok, v = pcall(ac.getTrackLayout)
      if ok and type(v) == 'string' then trackConfig = v end
    end
  end
  return serverName, trackId, trackConfig
end

local function sessionTypeName()
  local t = safeNum(sim, 'raceSessionType', 0)
  return t == 1 and 'practice' or t == 2 and 'qualify' or t == 3 and 'race' or ''
end

local function jsonNum(v, digits)
  local n = tonumber(v)
  if not n or n ~= n or n == math.huge or n == -math.huge then return 'null' end
  return string.format('%.' .. tostring(digits or 0) .. 'f', n)
end

-- Détail du contact. Les suffixes A et B suivent `aggressor` et `victim` de l'envoi.
local function detailJson(verdict)
  local a = verdict.status == 'fault' and verdict.aggressor or verdict.carA
  local b = verdict.status == 'fault' and verdict.victim or verdict.carB
  local d = verdict.detail
  if not d or not a or not b then return 'null' end
  local function off(car) return d.forcedOff and d.forcedOff[car.index] and 'true' or 'false' end
  return string.format(
    '{"shape":"%s","lap":%s,"spline":%s,"speedA":%s,"speedB":%s,"brakeA":%s,"brakeB":%s,"offA":%s,"offB":%s}',
    jsonEscape(d.shape or ''), jsonNum(b.lap), jsonNum(b.spline, 4),
    jsonNum(d.speeds and d.speeds[a.index] or a.speedKmh), jsonNum(d.speeds and d.speeds[b.index] or b.speedKmh),
    jsonNum(a.brake, 2), jsonNum(b.brake, 2), off(a), off(b))
end

-- Envois au site, un par un (CSP n'en accepte que deux à la fois). Selon la version de CSP,
-- web.post répond avec ou sans en-têtes, ou reste muet : on alterne jusqu'à la première
-- réponse et on renvoie ce qui n'est pas confirmé. Le site écarte les doublons.
local NET_TIMEOUT, NET_RETRY, NET_TRIES, PING_EVERY = 10, 5, 8, 300
local net = { queue = {}, bare = true, locked = false, sending = nil, retryAt = 0, contacts = 0 }

local function netAnswer(item, status, err)
  if net.sending ~= item then return end -- réponse tardive d'un essai déjà abandonné
  net.sending = nil
  if status > 0 then net.locked = true elseif not net.locked then net.bare = not net.bare end
  safeLog(string.format('envoi %s : %s', item.kind, status > 0 and 'HTTP ' .. status or 'sans réponse ' .. tostring(err or '')))
  item.tries = item.tries + 1
  if (status >= 200 and status < 500 and status ~= 429) or item.tries >= NET_TRIES then
    if net.queue[1] == item then table.remove(net.queue, 1) end
  else
    net.retryAt = state.now + NET_RETRY
  end
end

local function pumpNet()
  local item = net.sending
  if item and state.now - item.at > NET_TIMEOUT then netAnswer(item, 0, 'délai dépassé') end
  item = net.queue[1]
  if net.sending or not item or state.now < net.retryAt then return end
  net.sending, item.at = item, state.now
  local try = item.tries
  local function finish(err, res)
    if item.tries == try then netAnswer(item, safeNum(res, 'status', 0), err) end
  end
  local url, tok = tostring(cfg.pushUrl), tostring(cfg.pushToken or '')
  local ok, err = pcall(function()
    if net.bare then
      if tok ~= '' then url = url .. (url:find('?', 1, true) and '&' or '?') .. 'token=' .. tok end
      web.post(url, item.body, finish)
    else
      local headers = { ['Content-Type'] = 'application/json' }
      if tok ~= '' then headers['X-Cleanliness-Token'] = tok end
      web.post(url, headers, item.body, finish)
    end
  end)
  if not ok then finish(err) end
end

local function sendToSite(body, kind)
  if tostring(cfg.pushUrl or '') == '' then return end
  if #net.queue >= 60 then table.remove(net.queue, net.sending and 2 or 1) end
  net.queue[#net.queue + 1] = { body = body, kind = kind or 'relevé', tries = 0 }
  pumpNet()
end

-- Signe de vie : le site sait que le script tourne, même quand personne ne se touche.
local function sendPing()
  if net.pingAt and state.now < net.pingAt then return end
  net.pingAt = state.now + PING_EVERY
  local serverName, trackId = safeSessionMeta()
  sendToSite(string.format('{"kind":"ping","version":"%s","driver":"%s","serverName":"%s","track":"%s","contacts":%d}',
    jsonEscape(VERSION), jsonEscape(driverName(getCar(0), 0)), jsonEscape(serverName), jsonEscape(trackId), net.contacts), 'signe de vie')
end

local function postAdvisoryVerdict(verdict, scoreVal)
  local serverName, trackId, trackConfig = safeSessionMeta()
  local agName = verdict.status == 'fault' and verdict.aggressor.name or verdict.carA.name
  local viName = verdict.status == 'fault' and verdict.victim.name or verdict.carB.name
  local carA = verdict.status == 'fault' and verdict.aggressor.model or verdict.carA.model
  local carB = verdict.status == 'fault' and verdict.victim.model or verdict.carB.model
  local body = string.format(
    '{"status":"%s","aggressor":"%s","victim":"%s","car":"%s","carB":"%s","reason":"%s","reasonLabel":"%s","relSpeedKmh":%.1f,"depth":%.4f,"score":%d,"severity":"%s","review":%s,"sessionTimeMs":%d,"serverName":"%s","track":"%s","trackConfig":"%s","sessionType":"%s","contact":%s,"detail":%s,"advisoryOnly":true}',
    jsonEscape(verdict.status),
    jsonEscape(agName),
    jsonEscape(viName),
    jsonEscape(carA),
    jsonEscape(carB),
    jsonEscape(verdict.reason or ''),
    jsonEscape(verdict.reasonLabel or ''),
    tonumber(verdict.relSpeedKmh) or 0,
    tonumber(verdict.depth) or 0,
    tonumber(scoreVal) or 0,
    jsonEscape(verdict.severity or ''),
    verdict.review and 'true' or 'false',
    math.floor(tonumber(verdict.sessionTimeMs) or 0),
    jsonEscape(serverName),
    jsonEscape(trackId),
    jsonEscape(trackConfig),
    sessionTypeName(),
    verdict.contact == false and 'false' or 'true',
    detailJson(verdict)
  )
  sendToSite(body)
end

-- Suite d'une faute déjà envoyée, reconnue par le site grâce aux pilotes et à l'heure du contact.
local function postFollowUp(f, outcome)
  local serverName, trackId = safeSessionMeta()
  sendToSite(string.format(
    '{"kind":"followup","aggressor":"%s","victim":"%s","sessionTimeMs":%d,"outcome":"%s","victimSlowSec":%s,"serverName":"%s","track":"%s"}',
    jsonEscape(f.aggressor.name), jsonEscape(f.victim.name), math.floor(tonumber(f.sessionTimeMs) or 0),
    outcome, jsonNum(f.victimSlowSec, 1), jsonEscape(serverName), jsonEscape(trackId)))
end

local SEVERITY = { light = 'contact léger', medium = 'contact moyen', heavy = 'contact lourd' }

local function emitVerdict(verdict)
  if verdict.status == 'ignored' then safeLog('contact écarté : ' .. tostring(verdict.reason)) end
  state.verdicts[#state.verdicts + 1] = verdict
  local severity = SEVERITY[verdict.severity] or 'contact'
  if verdict.status == 'fault' and verdict.review then
    -- Faute seulement présumée : signalée à la Commission, jamais comptée au score.
    local ag, vi = verdict.aggressor, verdict.victim
    for _, side in ipairs({ ag, vi }) do
      local e = state.scores[side.name] or { name = side.name, car = side.model, points = 0, victimCount = 0, sharedCount = 0, incidents = 0 }
      e.car = side.model
      e.incidents = e.incidents + 1
      state.scores[side.name] = e
    end
    persistScores()
    if shouldSendForPair(ag, vi) then postAdvisoryVerdict(verdict, state.scores[ag.name].points) end
    if shouldBroadcastForPair(ag, vi) then
      if cfg.announceChat == 1 and type(ac) == 'table' and type(ac.sendChatMessage) == 'function' then
        pcall(ac.sendChatMessage, string.format(
          '[Propreté] À vérifier : %s / %s (%s, %s)', ag.name, vi.name, verdict.reasonLabel, severity
        ))
      end
    end
  elseif verdict.status == 'fault' then
    local ag = verdict.aggressor
    local vi = verdict.victim
    local eA = state.scores[ag.name] or { name = ag.name, car = ag.model, points = 0, victimCount = 0, sharedCount = 0, incidents = 0 }
    eA.car = ag.model
    eA.points = eA.points + 1
    eA.incidents = eA.incidents + 1
    state.scores[ag.name] = eA

    local eV = state.scores[vi.name] or { name = vi.name, car = vi.model, points = 0, victimCount = 0, sharedCount = 0, incidents = 0 }
    eV.car = vi.model
    eV.points = eV.points + (tonumber(cfg.victimBonus) or 0)
    eV.victimCount = eV.victimCount + 1
    eV.incidents = eV.incidents + 1
    state.scores[vi.name] = eV

    persistScores()

    if shouldSendForPair(ag, vi) then postAdvisoryVerdict(verdict, eA.points) end
    if shouldBroadcastForPair(ag, vi) then
      if sendCleanEvt and accessCleanEvt then
        pcall(function()
          local p = accessCleanEvt()
          p.Score = eA.points
          p.Agresseur = utf8Trunc(ag.name, 47)
          p.Agresse = utf8Trunc(vi.name, 47)
          p.Car = utf8Trunc(ag.model, 39)
          p.Time = math.floor(verdict.sessionTimeMs or 0)
          sendCleanEvt()
        end)
      end
      if cfg.announceChat == 1 and type(ac) == 'table' and type(ac.sendChatMessage) == 'function' then
        pcall(ac.sendChatMessage, string.format(
          '[Propreté] Agresseur : %s — Agressé : %s (%s, %s · score propreté : %d)',
          ag.name, vi.name, verdict.reasonLabel, severity, eA.points
        ))
      end
    end
  elseif verdict.status == 'both' then
    for _, side in ipairs({ verdict.carA, verdict.carB }) do
      local e = state.scores[side.name] or { name = side.name, car = side.model, points = 0, victimCount = 0, sharedCount = 0, incidents = 0 }
      e.car = side.model
      e.sharedCount = e.sharedCount + 1
      e.incidents = e.incidents + 1
      state.scores[side.name] = e
    end
    persistScores()
    if shouldSendForPair(verdict.carA, verdict.carB) then postAdvisoryVerdict(verdict, 0) end
    if shouldBroadcastForPair(verdict.carA, verdict.carB) then
      if cfg.announceShared == 1 and type(ac) == 'table' and type(ac.sendChatMessage) == 'function' then
        pcall(ac.sendChatMessage, string.format(
          '[Propreté] Incident partagé : %s / %s (aucun point)',
          verdict.carA.name, verdict.carB.name
        ))
      end
    end
  end
end

-------------------------------------------------------------------------------
-- Règles FIA / FFSA d'attribution agresseur / agressé.
--
-- Fonction pure : peut être appelée directement par les tests unitaires Lua
-- avec deux instantanés `snapA`, `snapB`, la profondeur `depth` et un état
-- post-impact optionnel `after = { aForcedOff = bool, bForcedOff = bool,
-- overtaker = index de la voiture qui double, 'none' si côte à côte depuis longtemps }`.
-------------------------------------------------------------------------------
local function judgeCollision(snapA, snapB, depth, after)
  if not snapA or not snapB then return { status = 'ignored', reason = 'missing_car' } end
  if snapA.inPit or snapB.inPit then return { status = 'ignored', reason = 'pitlane' } end

  local relVel = vecSub(snapA.vel, snapB.vel)
  -- Au moment du signal, le choc a souvent déjà égalisé les vitesses : celle d'avant compte aussi.
  local relSpeedKmh = math.max(vecLen(relVel) * 3.6, after and after.impactKmh or 0)
  local d = tonumber(depth) or 0
  local confirmed = after and after.confirmed
  if not confirmed and d < cfg.minDepth and relSpeedKmh < cfg.minRelSpeedKmh then
    return { status = 'ignored', reason = 'light_contact', relSpeedKmh = relSpeedKmh, depth = d }
  end
  if relSpeedKmh < (confirmed and cfg.minSignalKmh or cfg.minRelSpeedKmh * 0.6) then
    return { status = 'ignored', reason = 'very_low_rel_speed', relSpeedKmh = relSpeedKmh, depth = d }
  end

  -- Qui est le défenseur (devant) et qui est le dépasseur (derrière) ?
  -- Projection du vecteur B->A sur l'axe longitudinal moyen des deux voitures.
  local avgFwd = vecNorm({
    x = snapA.look.x + snapB.look.x,
    y = snapA.look.y + snapB.look.y,
    z = snapA.look.z + snapB.look.z,
  })
  local bToA = vecSub(snapA.pos, snapB.pos)
  local longLeadA = vecDot(bToA, avgFwd) -- > 0 signifie A devant B
  local defender, attacker, forcedDef, forcedAtt
  if longLeadA >= 0 then
    defender, attacker = snapA, snapB
    forcedDef = after and after.aForcedOff == true or false
    forcedAtt = after and after.bForcedOff == true or false
  else
    defender, attacker = snapB, snapA
    forcedDef = after and after.bForcedOff == true or false
    forcedAtt = after and after.aForcedOff == true or false
  end

  -- 0. Voiture en perdition avant le choc : c'est elle qui répond du contact, même
  --    percutée par l'arrière. Les deux en perdition, voiture arrêtée ou suite d'un
  --    premier accrochage : incident partagé.
  if snapA.trouble or snapB.trouble then
    local lost, other = snapA, snapB
    if not lost.trouble then lost, other = snapB, snapA end
    local shared = nil
    if other.trouble then shared = 'deux voitures en perdition'
    elseif lost.trouble == 'chain' then shared = 'suite d’un premier accrochage'
    elseif lost.trouble == 'stopped' then shared = 'voiture arrêtée en piste' end
    if shared then
      return { status = 'both', carA = defender, carB = attacker, reason = 'trouble_shared', reasonLabel = shared }
    end
    return {
      status = 'fault', aggressor = lost, victim = other,
      review = lost.trouble == 'rejoin' or nil, -- il a pu être poussé dehors sans contact
      reason = lost.trouble == 'spin' and 'lost_control' or 'unsafe_rejoin',
      reasonLabel = lost.trouble == 'spin' and 'perte de contrôle' or 'retour en piste gênant',
    }
  end

  -- Coordonnées de l'attaquant dans le repère local du défenseur :
  --   longOffset : position du centre de l'attaquant le long de defender.look (m, <= 0 s'il est derrière)
  --   latOffset  : décalage latéral le long de defender.side (+ = à droite du défenseur, - = à gauche)
  local defToAtt = vecSub(attacker.pos, defender.pos)
  local longOffset = vecDot(defToAtt, defender.look)
  local latOffset = vecDot(defToAtt, defender.side)
  local absLat = math.abs(latOffset)
  local sideSign = latOffset >= 0 and 1 or -1 -- sens défenseur -> attaquant

  -- Essieu avant de l'attaquant exprimé dans le repère longitudinal du défenseur.
  local attFrontInDef = longOffset + cfg.frontAxleOffsetM * vecDot(attacker.look, defender.look)

  -- Intérieur vs extérieur : si la courbure locale ou le braquage n'est pas
  -- connu, on distingue dépassement franc par derrière (pare-chocs contre
  -- pare-chocs, absLat faible) d'un dépassement côte-à-côte. Pour le côte-à-côte :
  --   - si l'attaquant est du côté intérieur présumé (côté vers lequel pointe
  --     légèrement le cap du défenseur par rapport à la corde) -> seuil rétro ;
  --   - s'il est à l'extérieur -> seuil essieu avant du défenseur.
  -- En l'absence de courbure mesurable, le critère FIA intérieur (rétroviseur,
  -- `mirrorOffsetM`) est le minimum absolu d'engagement ; le critère extérieur
  -- exige `attFrontInDef >= frontAxleOffsetM`.
  local isRearEnd = absLat < 1.05 and longOffset < -cfg.carHalfLengthM * 0.65
  local turnSign = vecDot(defender.vel, defender.side) -- dérive/inscription latérale du défenseur
  local isOutsidePass = (math.abs(turnSign) > 0.35) and ((turnSign * sideSign) < 0)
  local requiredFrontPos = isOutsidePass and cfg.frontAxleOffsetM or cfg.mirrorOffsetM
  local hasOverlap = (not isRearEnd) and (absLat <= cfg.lateralCloseM) and (attFrontInDef >= requiredFrontPos)

  -- Vitesses latérales dans le repère du défenseur :
  --   defTowardsAtt > 0 : le défenseur se rabat vers le côté où se trouve l'attaquant
  --   attTowardsDef > 0 : l'attaquant se déporte vers le défenseur
  local defLatVel = vecDot(defender.vel, defender.side) * sideSign
  local attLatVel = -vecDot(attacker.vel, defender.side) * sideSign

  -- Signal de freinage / évitement de chaque pilote.
  local defAvoiding = (defender.brake >= cfg.hardBrake and defender.gas < 0.25)
  local attAvoiding = (attacker.brake >= cfg.hardBrake and attacker.gas < 0.25)
  local defPushing = (defender.gas >= cfg.fullGas and defender.brake < 0.1)
  local attPushing = (attacker.gas >= cfg.fullGas and attacker.brake < 0.1)

  -- Zigzag du pilote de devant pour bloquer.
  if (defender.zigzags or 0) >= 3 then
    return {
      status = 'fault', aggressor = defender, victim = attacker,
      reason = 'weaving', reasonLabel = 'zigzag pour bloquer',
    }
  end

  -- 1. Choc arrière caractérisé (pare-chocs arrière du défenseur, aucune superposition) :
  --    l'attaquant qui percute par derrière est l'agresseur, sauf brake-check
  --    manifeste en ligne droite hors zone de freinage non détecté ici.
  if isRearEnd then
    return {
      status = 'fault', aggressor = attacker, victim = defender,
      reason = 'rear_end', reasonLabel = 'choc arrière sans superposition',
    }
  end

  -- Celui de devant vient de doubler et se rabat avant d'avoir fini.
  if after and after.overtaker == defender.index
    and defLatVel >= cfg.convergeMps and attLatVel < cfg.convergeMps then
    return {
      status = 'fault', aggressor = defender, victim = attacker,
      reason = 'cut_in', reasonLabel = 'rabattement trop tôt après le dépassement',
    }
  end

  -- 2. Pas le droit au virage (engagement insuffisant à l'apex / au point de choc) :
  --    selon les lignes directrices FIA, l'attaquant n'avait pas acquis la
  --    priorité -> il est l'agresseur (sauf s'il freine déjà fort pour renoncer
  --    pendant que le défenseur change brusquement de ligne sous freinage).
  if not hasOverlap then
    local defMovedUnderBraking = (defender.brake >= 0.25)
      and (math.abs(defender.latDriftUnderBraking or 0) >= cfg.brakeMoveLatMps or defLatVel >= cfg.convergeMps * 1.25)
    if defMovedUnderBraking and attAvoiding then
      return {
        status = 'fault', aggressor = defender, victim = attacker,
        reason = 'moving_under_braking', reasonLabel = 'déport sous freinage',
      }
    end
    return {
      status = 'fault', aggressor = attacker, victim = defender,
      reason = isOutsidePass and 'no_outside_overlap' or 'no_inside_overlap',
      reasonLabel = isOutsidePass and 'extérieur sans essieu avant devant' or 'intérieur sans essieu à hauteur du rétro',
    }
  end

  -- 3. L'attaquant A le droit au virage (superposition acquise).
  --    a) Les deux convergent franchement l'un vers l'autre -> responsabilité partagée.
  if defLatVel >= cfg.convergeMps and attLatVel >= cfg.convergeMps then
    return {
      status = 'both', carA = defender, carB = attacker,
      reason = 'mutual_convergence', reasonLabel = 'convergence mutuelle',
    }
  end

  --    b) Le défenseur se rabat sur l'attaquant ou bouge sous freinage alors que
  --       l'attaquant tient sa ligne -> le défenseur est l'agresseur.
  local defTurnedIn = defLatVel >= cfg.convergeMps
    or (defender.brake >= 0.25 and (defender.latDriftUnderBraking or 0) * sideSign >= cfg.brakeMoveLatMps)
  if defTurnedIn and attLatVel < cfg.convergeMps then
    return {
      status = 'fault', aggressor = defender, victim = attacker,
      reason = 'defender_squeezed', reasonLabel = 'rabattement du défenseur malgré priorité acquise',
    }
  end

  --    c) L'attaquant élargit / glisse dans le défenseur qui lui laissait la place.
  if attLatVel >= cfg.convergeMps and defLatVel < cfg.convergeMps then
    return {
      status = 'fault', aggressor = attacker, victim = defender,
      reason = 'attacker_ran_wide', reasonLabel = 'perte de ligne du dépasseur',
    }
  end

  -- 4. Sortie forcée juste après le contact (un seul des deux part hors piste).
  if forcedAtt and not forcedDef then
    return {
      status = 'fault', aggressor = defender, victim = attacker,
      reason = 'forced_off_track', reasonLabel = 'sortie de piste forcée',
    }
  elseif forcedDef and not forcedAtt then
    return {
      status = 'fault', aggressor = attacker, victim = defender,
      reason = 'forced_off_track', reasonLabel = 'sortie de piste forcée',
    }
  end

  -- 5. Critère d'évitement / freinage : celui qui freine fort pour éviter face
  --    à quelqu'un qui garde les gaz est l'agressé.
  if defAvoiding and attPushing then
    return {
      status = 'fault', aggressor = attacker, victim = defender,
      reason = 'no_avoidance', reasonLabel = 'absence d’évitement du dépasseur',
    }
  elseif attAvoiding and defPushing then
    return {
      status = 'fault', aggressor = defender, victim = attacker,
      reason = 'no_avoidance', reasonLabel = 'absence d’évitement du défenseur',
    }
  end

  -- 6. Contact peu clair : la charge revient à celui qui double, à vérifier par la
  --    Commission. Côte à côte depuis longtemps, personne ne double : partagé.
  if after and after.overtaker == 'none' then
    return {
      status = 'both', carA = defender, carB = attacker,
      reason = 'both_contributed', reasonLabel = 'incident partagé',
    }
  end
  local passer, passed = attacker, defender
  if after and after.overtaker == defender.index then passer, passed = defender, attacker end
  return {
    status = 'fault', review = true, aggressor = passer, victim = passed,
    reason = 'overtaker_presumed', reasonLabel = 'dépasseur présumé fautif',
  }
end

-- Forme du choc d'après la position des deux voitures : l'une derrière l'autre,
-- en travers (l'avant dans le flanc) ou flanc contre flanc.
local function contactShape(a, b)
  local facing = vecDot(a.look, b.look)
  if facing < -0.7 then return 'head_on' end
  if facing < 0.8 then return 'nose_side' end
  local gap = vecSub(b.pos, a.pos)
  local long, lat = math.abs(vecDot(gap, a.look)), math.abs(vecDot(gap, a.side))
  if long >= cfg.carHalfLengthM * 1.3 and lat < 1.6 then return 'rear' end
  if long < cfg.carHalfLengthM * 1.3 and lat >= 1.05 then return 'side' end
  return 'corner'
end

-- Verdict complet : la faute, plus la vitesse du choc et la gravité.
local function classifyCollision(snapA, snapB, depth, after)
  local v = judgeCollision(snapA, snapB, depth, after)
  if v.status == 'ignored' then return v end
  v.depth = tonumber(depth) or 0
  v.relSpeedKmh = math.max(vecLen(vecSub(snapA.vel, snapB.vel)) * 3.6, after and after.impactKmh or 0)
  local level = v.relSpeedKmh >= cfg.heavyKmh and 3 or v.relSpeedKmh >= cfg.mediumKmh and 2 or 1
  if after and (after.aForcedOff or after.bForcedOff) then level = math.min(3, level + 1) end
  v.severity = ({ 'light', 'medium', 'heavy' })[level]
  v.detail = {
    shape = contactShape(snapA, snapB),
    speeds = after and after.speeds,
    forcedOff = { [snapA.index] = after and after.aForcedOff, [snapB.index] = after and after.bForcedOff },
  }
  return v
end

-------------------------------------------------------------------------------
-- Enregistrement des collisions et fenêtre courte d'observation post-impact.
-------------------------------------------------------------------------------
local function pairKey(a, b)
  if a < b then return tostring(a) .. ':' .. tostring(b) end
  return tostring(b) .. ':' .. tostring(a)
end

-- Relevé d'il y a `age` secondes (ou le plus proche avant), nil s'il n'existe pas.
local function sampleAgo(idx, age)
  local list = state.carHist[idx] and state.carHist[idx].samples
  if not list then return nil end
  for i = #list, 1, -1 do
    if state.now - list[i].t >= age then return list[i] end
  end
  return nil
end

-- Qui double ? Celui qui était derrière deux secondes plus tôt.
local function findOvertaker(idxA, idxB)
  local a, b = sampleAgo(idxA, 2), sampleAgo(idxB, 2)
  if not a or not b then return nil end
  local fwd = vecNorm({ x = a.look.x + b.look.x, y = a.look.y + b.look.y, z = a.look.z + b.look.z })
  local leadA = vecDot(vecSub(a.pos, b.pos), fwd)
  if math.abs(leadA) < 2 then return 'none' end
  return leadA > 0 and idxB or idxA
end

-- Avance de A sur B le long du tour, entre -0,5 et 0,5 : juste même au passage de la ligne.
local function splineLead(carA, carB)
  local d = safeNum(carA, 'splinePosition', 0) - safeNum(carB, 'splinePosition', 0)
  return d - math.floor(d + 0.5)
end

local function inPits(car)
  return safeBool(car, 'isInPit') or safeBool(car, 'isInPitlane')
end

local function startFollow(v)
  if v.status ~= 'fault' or cfg.followSec <= 0 or sessionTypeName() ~= 'race' then return end
  if not shouldSendForPair(v.aggressor, v.victim) then return end
  local speeds = v.detail and v.detail.speeds or {}
  state.follows[#state.follows + 1] = {
    aggressor = v.aggressor, victim = v.victim, sessionTimeMs = v.sessionTimeMs,
    from = state.now, victimSlowSec = 0, slowFor = 0,
    aggressorKmh = speeds[v.aggressor.index] or v.aggressor.speedKmh,
    victimKmh = speeds[v.victim.index] or v.victim.speedKmh,
  }
end

local function recordCollision(idxA, idxB, depthHint, confirmed)
  if cfg.enabled ~= 1 then return end
  if idxA == nil or idxB == nil or idxA < 0 or idxB < 0 or idxA == idxB then return end
  local key = pairKey(idxA, idxB)
  local lastT = state.pairCooldown[key]
  if lastT and (state.now - lastT) < cfg.pairCooldownSec then return end

  local carA = getCar(idxA)
  local carB = getCar(idxB)
  if not carA or not carB then return end
  local snapA = snapshotCar(carA, idxA)
  local snapB = snapshotCar(carB, idxB)
  local depth = math.max(
    tonumber(depthHint) or 0,
    safeNum(carA, 'collisionDepth', 0),
    safeNum(carB, 'collisionDepth', 0)
  )

  -- Filtre immédiat sur micro-touchettes pour ne même pas armer le cooldown si ce
  -- n'était qu'un effleurement insignifiant.
  local beforeA, beforeB = sampleAgo(idxA, 0.05), sampleAgo(idxB, 0.05)
  local impactKmh = beforeA and beforeB and vecLen(vecSub(beforeA.vel, beforeB.vel)) * 3.6 or 0
  local relSpeedKmh = math.max(vecLen(vecSub(snapA.vel, snapB.vel)) * 3.6, impactKmh)
  if relSpeedKmh < cfg.minSignalKmh or not confirmed and depth < cfg.minDepth and relSpeedKmh < cfg.minRelSpeedKmh then
    if confirmed then safeLog(string.format('frôlement %s / %s ignoré, %.0f km/h', snapA.name, snapB.name, relSpeedKmh)) end
    return
  end

  state.pairCooldown[key] = state.now
  net.contacts = net.contacts + 1
  safeLog(string.format('contact %s / %s, %.0f km/h, %.3f m', snapA.name, snapB.name, relSpeedKmh, depth))
  local context = {
    overtaker = findOvertaker(idxA, idxB),
    impactKmh = impactKmh,
    confirmed = confirmed,
    speeds = { [idxA] = beforeA and beforeA.speedKmh, [idxB] = beforeB and beforeB.speedKmh },
  }
  for _, i in ipairs({ idxA, idxB }) do
    local h = state.carHist[i]
    if h then
      h.contactAt = state.now
      if h.spinFrom and state.now - h.spinFrom < 0.3 then h.spinPushed = true end
    end
  end
  local sessionTimeMs = safeNum(sim, 'currentSessionTime', state.now * 1000)

  if cfg.evalWindowSec <= 0 then
    local v = classifyCollision(snapA, snapB, depth, context)
    v.sessionTimeMs = sessionTimeMs
    emitVerdict(v)
    startFollow(v)
    return
  end

  state.pending[#state.pending + 1] = {
    dueAt = state.now + cfg.evalWindowSec,
    snapA = snapA,
    snapB = snapB,
    depth = depth,
    context = context,
    sessionTimeMs = sessionTimeMs,
    aWasOff = (snapA.wheelsOutside or 0) >= 3,
    bWasOff = (snapB.wheelsOutside or 0) >= 3,
    aForcedOff = false,
    bForcedOff = false,
  }
end

-- Écart entre deux voitures vues de dessus (m), négatif si elles se chevauchent.
local function bodyGap(a, b)
  local pa, pb = safeVec(a, 'position'), safeVec(b, 'position')
  if not pa or not pb or math.abs(pa.y - pb.y) > 1.5 then return nil end
  local d = { x = pb.x - pa.x, y = 0, z = pb.z - pa.z }
  if vecLen(d) > 8 then return nil end
  local boxes = {}
  for i, c in ipairs({ a, b }) do
    local look, size = safeVec(c, 'look'), safeVec(c, 'aabbSize')
    if not look then return nil end
    local f = vecNorm({ x = look.x, y = 0, z = look.z })
    boxes[i] = { f = f, s = { x = f.z, y = 0, z = -f.x },
      l = clamp(size and size.z or 4.1, 2.5, 5.5) / 2, w = clamp(size and size.x or 1.6, 1.2, 2.1) / 2 }
  end
  local gap = -math.huge
  for i = 1, 2 do
    for _, axis in ipairs({ boxes[i].f, boxes[i].s }) do
      local g = math.abs(vecDot(d, axis))
      for _, box in ipairs(boxes) do
        g = g - box.l * math.abs(vecDot(box.f, axis)) - box.w * math.abs(vecDot(box.s, axis))
      end
      gap = math.max(gap, g)
    end
  end
  return gap
end

-- En ligne, CSP signale le choc de notre voiture mais laisse `collidedWith` à -1 (journal du
-- 01/01/2027) : l'autre voiture est la plus proche, carrosserie à moins d'un mètre. Sinon, mur.
local function signalCollision()
  local me, best, gap = getCar(0), nil, nil
  for i = 1, carsCount() - 1 do
    local other = getCar(i)
    local g = me and other and safeField(other, 'isConnected') ~= false and bodyGap(me, other)
    if g and (not gap or g < gap) then best, gap = i, g end
  end
  safeLog(best and string.format('choc signalé par CSP, voiture la plus proche : %s à %.2f m', driverName(getCar(best), best), gap)
    or 'choc signalé par CSP, aucune voiture proche')
  if best and gap <= 1 then recordCollision(0, best, math.max(0, -gap), true) end
end

local function ensureCollisionHooks()
  if type(ac) ~= 'table' or type(ac.onCarCollision) ~= 'function' then return end
  local n = carsCount()
  for i = 0, n - 1 do
    if not state.hookedCars[i] then
      state.hookedCars[i] = true
      local carIndex = i
      -- CSP donne au rappel l'indice de la voiture écoutée, pas celui de l'autre : l'autre se lit
      -- dans `collidedWith` (-1 = aucun contact, 0 = décor, rail ou mur, sinon indice + 1).
      pcall(ac.onCarCollision, carIndex, function()
        local c = getCar(carIndex)
        local raw = safeNum(c, 'collidedWith', -1)
        local other = raw - 1
        if other >= 0 and other < carsCount() and other ~= carIndex then
          recordCollision(carIndex, other, safeNum(c, 'collisionDepth', 0))
        elseif carIndex == 0 and raw < 0 and cfg.detectOverlap == 1 then
          signalCollision()
        end
      end)
    end
  end
end

-- Contact de notre voiture d'après les positions, sans dépendre du signal de CSP : les
-- carrosseries se chevauchent, ou se frôlent au moment d'une secousse que ni le freinage ni
-- un virage ne donnent. Vérifié sur un replay du 31/12/2026.
local function watchOverlap(n)
  local me = getCar(0)
  local vel = me and safeVec(me, 'velocity')
  if cfg.detectOverlap ~= 1 or not vel then return end
  local hist = state.ownVel
  hist[#hist + 1] = { t = state.now, vel = vel }
  while #hist > 2 and state.now - hist[2].t >= 0.1 do table.remove(hist, 1) end
  if inPits(me) then return end
  local jolt = state.now - hist[1].t < 0.2 and vecLen(vecSub(vel, hist[1].vel)) or 0
  for i = 1, n - 1 do
    local other = getCar(i)
    if other and safeField(other, 'isConnected') ~= false and not inPits(other) then
      local gap = bodyGap(me, other)
      if gap and (gap <= 0 or gap <= 0.7 and jolt >= 2.5) then recordCollision(0, i, math.max(0, -gap)) end
    end
  end
end

-- Écart latéral au milieu de la piste (m), nil si la piste ne le donne pas.
local function trackOffset(car, pos)
  local ok, off = pcall(function()
    local l = ac.trackCoordinateToWorld(vec3(-1, 0, car.splinePosition))
    local r = ac.trackCoordinateToWorld(vec3(1, 0, car.splinePosition))
    local dir, width = vecNorm({ x = r.x - l.x, y = 0, z = r.z - l.z })
    if width < 2 then return nil end
    return (pos.x - (l.x + r.x) / 2) * dir.x + (pos.z - (l.z + r.z) / 2) * dir.z
  end)
  return ok and off or nil
end

-- Nombre d'écarts de ligne alternés (gauche, droite, gauche…) sur les relevés, en
-- ligne droite et à bonne vitesse seulement : en virage, la trajectoire suffit à bouger.
local function countZigzags(samples)
  local last = samples[#samples]
  local moves, dir, low, high = 0, 0, nil, nil
  for i = 1, #samples do
    local x = samples[i]
    if not x.off or x.speedKmh < 80 or vecDot(x.look, last.look) < 0.966 then return 0 end
    low, high = math.min(low or x.off, x.off), math.max(high or x.off, x.off)
    if dir <= 0 and x.off - low >= cfg.weaveM then
      moves, dir, high = moves + 1, 1, x.off
    elseif dir >= 0 and high - x.off >= cfg.weaveM then
      moves, dir, low = moves + 1, -1, x.off
    end
    if dir == 1 then low = high elseif dir == -1 then high = low end
  end
  return moves
end

-- Perte de contrôle, sortie de piste et zigzag : tout est établi avant le choc.
local function updateBehaviour(h, car)
  local vel, look, pos = safeVec(car, 'velocity'), safeVec(car, 'look'), safeVec(car, 'position')
  if not vel or not look or not pos then return end
  look = vecNorm(look)
  local speed = vecLen(vel)
  local spinning = speed > 4 and vecDot(vel, look) / speed < math.cos(math.rad(cfg.lostAngleDeg))
  local touched = h.contactAt ~= nil and state.now - h.contactAt < 3 -- effet probable d'un premier choc
  if spinning then
    if not h.spinFrom then h.spinFrom, h.spinPushed = state.now, touched end
    h.spinAt = state.now
  elseif h.spinAt and state.now - h.spinAt > 1.5 and speed > 8 then
    h.spinFrom, h.spinAt = nil, nil
  end
  local off = safeNum(car, 'wheelsOutside', 0) >= 4
  if off then
    if not h.offAt or state.now - h.offAt > 0.3 then h.offFrom, h.offPushed = state.now, touched end
    h.offAt = state.now
  elseif h.offAt and state.now - h.offAt > 2 then
    h.offFrom, h.offAt = nil, nil
  end
  if speed > 3 then h.stoppedFrom = nil else h.stoppedFrom = h.stoppedFrom or state.now end

  -- Installée depuis assez longtemps pour ne pas être l'effet du choc lui-même.
  h.trouble = nil
  if h.stoppedFrom and state.now - h.stoppedFrom >= 1 then h.trouble = 'stopped'
  elseif h.spinFrom and state.now - h.spinFrom >= 0.3 then h.trouble = h.spinPushed and 'chain' or 'spin'
  elseif not off and h.offFrom and h.offAt - h.offFrom >= 0.5 then h.trouble = h.offPushed and 'chain' or 'rejoin' end

  if not h.sampleAt or state.now - h.sampleAt >= 0.1 then
    h.sampleAt = state.now
    h.samples = h.samples or {}
    h.samples[#h.samples + 1] = {
      t = state.now, pos = pos, vel = vel, look = look, side = vecNorm({ x = look.z, y = 0, z = -look.x }), speedKmh = speed * 3.6, off = speed * 3.6 >= 80 and trackOffset(car, pos) or nil,
    }
    while state.now - h.samples[1].t > 5 do table.remove(h.samples, 1) end
    h.zigzags = countZigzags(h.samples)
  end
end

local function updateCarHistories(dt)
  local n = carsCount()
  for i = 0, n - 1 do
    local c = getCar(i)
    if c and safeField(c, 'isConnected') ~= false then
      local h = state.carHist[i]
      if not h then h = { latDrift = 0, prevCollided = -1 }; state.carHist[i] = h end
      local brake = safeNum(c, 'brake', 0)
      local vel = safeVec(c, 'velocity')
      local side = safeVec(c, 'side')
      local latV = (vel and side) and vecDot(vel, (vecNorm(side))) or 0
      if brake >= 0.25 then
        if not h.brakingSince then
          h.brakingSince = state.now
          h.baseLatV = latV
        end
        h.latDrift = latV - (h.baseLatV or 0)
      else
        h.brakingSince = nil
        h.baseLatV = nil
        h.latDrift = 0
      end

      -- Repli polling si une version CSP ne déclenche `ac.onCarCollision` que
      -- pour la voiture locale (indice 0). `collidedWith == 0` désigne un mur/rail :
      -- seules les valeurs >= 1 désignent une autre voiture (`cw - 1`, 0-based).
      local cw = safeNum(c, 'collidedWith', -1)
      local otherIdx = cw - 1
      if cw >= 1 and otherIdx >= 0 and otherIdx < n and otherIdx ~= i and cw ~= h.prevCollided then
        local otherCar = getCar(otherIdx)
        local posA = safeVec(c, 'position')
        local posB = otherCar and safeVec(otherCar, 'position') or nil
        if not posA or not posB or vecLen(vecSub(posA, posB)) <= 8.0 then
          recordCollision(i, otherIdx, safeNum(c, 'collisionDepth', 0))
        end
      end
      h.prevCollided = cw
      updateBehaviour(h, c)
    elseif state.carHist[i] then
      state.carHist[i] = nil
    end
  end
end

-- La place est « rendue » si le fautif, passé devant, ralentit nettement de lui-même
-- (ni en travers, ni hors piste) et que sa victime repasse. Sans avoir ralenti : « reprise ».
local function updateFollows(dt)
  local keep = {}
  for _, f in ipairs(state.follows) do
    local a, b = getCar(f.aggressor.index), getCar(f.victim.index)
    local outcome
    if not a or not b or safeField(a, 'isConnected') == false or safeField(b, 'isConnected') == false
      or inPits(a) or inPits(b) then
      outcome = 'unknown'
    else
      local h = state.carHist[f.aggressor.index] or {}
      local kmhA, kmhB = safeNum(a, 'speedKmh', 0), safeNum(b, 'speedKmh', 0)
      -- Temps pendant lequel la victime n'a pas encore retrouvé son allure.
      if not f.recovered then
        if kmhB >= f.victimKmh * 0.7 then f.recovered = state.now - f.from > 1
        else f.victimSlowSec = f.victimSlowSec + dt end
      end
      local lost = h.trouble == 'spin' or h.trouble == 'chain' or h.spinFrom ~= nil or safeNum(a, 'wheelsOutside', 0) >= 4
      if not lost and kmhA < f.aggressorKmh * 0.5 and safeNum(a, 'gas', 0) < 0.3 then
        f.slowFor = f.slowFor + dt
        if f.slowFor >= 1.5 then f.slowAt = state.now end
      elseif not f.slowAt or state.now - f.slowAt > 4 then
        f.slowFor, f.slowAt = 0, nil
      end
      local pa, pb = safeVec(a, 'position'), safeVec(b, 'position')
      local apart = pa and pb and vecLen(vecSub(pa, pb)) or 0
      local lead = splineLead(a, b)
      if lead > 0 and apart > 4 then f.wasAhead = true end
      if f.wasAhead and lead < 0 and apart > 2 then
        outcome = f.slowAt and 'returned' or 'retaken'
      elseif math.abs(lead) > 0.4 or state.now - f.from >= cfg.followSec then
        outcome = f.wasAhead and 'kept' or 'behind'
      end
    end
    if outcome then
      f.outcome = outcome
      state.lastFollow = f
      if outcome ~= 'unknown' then postFollowUp(f, outcome) end
    else
      keep[#keep + 1] = f
    end
  end
  state.follows = keep
end

-- Retour en piste gênant sans contact : une voiture revient, lente, devant une autre qui
-- arrive vite et doit freiner fort ou s'écarter. Toujours « à vérifier », jamais de point.
local function watchRejoins(n)
  for i = 0, n - 1 do
    local h, car = state.carHist[i], getCar(i)
    if car and h and h.trouble == 'rejoin' and h.rejoinSeen ~= h.offFrom and not inPits(car) then
      local me = snapshotCar(car, i)
      for j = 0, n - 1 do
        local hj, other = state.carHist[j], getCar(j)
        if j ~= i and other and hj and not hj.trouble and not inPits(other) then
          local o = snapshotCar(other, j)
          local gap = vecSub(me.pos, o.pos)
          local dir, speed = vecNorm(o.vel)
          local ahead, closing = vecDot(gap, dir), speed - vecDot(me.vel, dir)
          local aside = vecLen(vecSub(gap, { x = dir.x * ahead, y = dir.y * ahead, z = dir.z * ahead }))
          local before = sampleAgo(j, 0.5)
          local swerve = before and math.abs(vecDot(o.vel, before.side) - vecDot(before.vel, before.side)) or 0
          if ahead > 2 and aside < 4 and closing * 3.6 >= cfg.rejoinClosingKmh and ahead / closing <= cfg.rejoinTtcSec
            and (o.brake >= cfg.hardBrake or swerve >= 3) then
            h.rejoinSeen = h.offFrom
            state.rejoins[#state.rejoins + 1] = {
              dueAt = state.now + 3, a = i, b = j, from = state.now,
              verdict = {
                status = 'fault', review = true, contact = false, aggressor = me, victim = o,
                reason = 'unsafe_rejoin_no_contact', reasonLabel = 'retour en piste gênant, sans contact',
                relSpeedKmh = closing * 3.6, depth = 0, sessionTimeMs = safeNum(sim, 'currentSessionTime', state.now * 1000),
                detail = { shape = 'none' },
              },
            }
            break
          end
        end
      end
    end
  end
  local keep = {}
  for _, r in ipairs(state.rejoins) do
    local hitAt = state.pairCooldown[pairKey(r.a, r.b)]
    if hitAt and hitAt >= r.from then -- le contact a son propre verdict
    elseif state.now < r.dueAt then keep[#keep + 1] = r
    else
      state.verdicts[#state.verdicts + 1] = r.verdict
      if shouldSendForPair(r.verdict.aggressor, r.verdict.victim) then postAdvisoryVerdict(r.verdict, 0) end
    end
  end
  state.rejoins = keep
end

local function flushPending()
  if #state.pending == 0 then return end
  local keep = {}
  for i = 1, #state.pending do
    local p = state.pending[i]
    local cA = getCar(p.snapA.index)
    local cB = getCar(p.snapB.index)
    if cA and not p.aWasOff and safeNum(cA, 'wheelsOutside', 0) >= 3 then p.aForcedOff = true end
    if cB and not p.bWasOff and safeNum(cB, 'wheelsOutside', 0) >= 3 then p.bForcedOff = true end
    if state.now >= p.dueAt then
      local v = classifyCollision(p.snapA, p.snapB, p.depth, {
        aForcedOff = p.aForcedOff,
        bForcedOff = p.bForcedOff,
        overtaker = p.context.overtaker,
        impactKmh = p.context.impactKmh,
        confirmed = p.context.confirmed,
        speeds = p.context.speeds,
      })
      v.sessionTimeMs = p.sessionTimeMs
      emitVerdict(v)
      startFollow(v)
    else
      keep[#keep + 1] = p
    end
  end
  state.pending = keep
end

local function resetSession()
  state.pairCooldown = {}
  state.pending = {}
  state.follows = {}
  state.rejoins = {}
  state.carHist = {}
  state.scores = {}
  state.verdicts = {}
  lastPeerEvtAt = {}
end

if type(ac) == 'table' and type(ac.onSessionStart) == 'function' then
  pcall(ac.onSessionStart, resetSession)
end

-------------------------------------------------------------------------------
-- Boucle principale CSP (protégée par pcall : aucune erreur ne peut remonter).
-------------------------------------------------------------------------------
script = script or {}

function script.update(dt)
  local ok, err = pcall(function()
    dt = tonumber(dt) or 0
    if dt < 0 then dt = 0 end
    state.now = state.now + dt

    local sessIdx = safeNum(sim, 'currentSessionIndex', -1)
    if state.lastSessionIdx ~= -1 and sessIdx ~= state.lastSessionIdx then
      resetSession()
    end
    state.lastSessionIdx = sessIdx

    if cfg.enabled ~= 1 then return end
    sendPing()
    pumpNet()
    ensureCollisionHooks()
    updateCarHistories(dt)
    watchOverlap(carsCount())
    flushPending()
    updateFollows(dt)
    watchRejoins(carsCount())
  end)
  if not ok and state.lastError ~= tostring(err) then
    state.lastError = tostring(err)
    safeLog('update error: ' .. state.lastError)
  end
end

-- Export interne non intrusif pour vérification unitaire hors jeu (fengari).
__GDSP_CLEANLINESS__ = {
  version = VERSION,
  cfg = cfg,
  state = state,
  classifyCollision = classifyCollision,
  recordCollision = recordCollision,
  snapshotCar = snapshotCar,
  resetSession = resetSession,
  serializeScores = serializeScores,
  shouldBroadcastForPair = shouldBroadcastForPair,
  utf8Trunc = utf8Trunc,
}
