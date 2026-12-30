-- GDSP COACH 1.1
-- Script en ligne CSP, poussé aux pilotes par le serveur ([SCRIPT_n] de
-- csp_extra_options.ini). Pendant les essais et les qualifications, il envoie au
-- site chaque tour propre du pilote (position, vitesse, pédales) pour « Mon coach ».
-- À l'écran : un seul petit bandeau, « gdspcoach ok ».
--   glisser           déplacer
--   coin bas droit    agrandir ou réduire (la molette sur le bandeau aussi)
-- Position et taille sont gardées d'une séance à l'autre.
--
-- `car` et `sim` lèvent une erreur sur un champ absent : toute lecture passe par
-- pcall, et une erreur ne remonte jamais jusqu'au jeu.

local STEP = 2             -- m entre deux points
local MAX_POINTS = 16000   -- plus de 30 km de piste
local MAX_JUMP = 60        -- m entre deux images : téléportation
local RETRY = 20           -- s entre deux essais d'envoi
local TIMEOUT = 60         -- s sans réponse : envoi perdu
local MAX_QUEUE = 5

local cfg = { url = '', token = '', guid = '' }
local S = {
  now = 0, ok = false, tries = 0, nextPing = 0, form = 1, formLocked = false,
  queue = {}, sending = nil, retryAt = 0, lap = nil, pending = nil, clock = nil, sent = 0,
}

local function read(source, key)
  local ok, v = pcall(function() return source[key] end)
  if ok then return v end
  return nil
end
local function num(source, key)
  local v = read(source, key)
  if type(v) == 'number' and v == v and v > -1e9 and v < 1e9 then return v end
  return nil
end
local function call(name, ...)
  local fn = read(ac, name)
  if fn == nil then return '' end
  local ok, v = pcall(fn, ...)
  if ok and v ~= nil then return tostring(v) end
  return ''
end
local function clamp(v, lo, hi) return math.max(lo, math.min(hi, v)) end
local function int(v) return string.format('%d', math.floor(v + 0.5)) end

local function json(s)
  return '"' .. tostring(s):gsub('[%c"\\]', function(c) return string.format('\\u%04x', c:byte()) end) .. '"'
end

-- Session ---------------------------------------------------------------------
local function sessionType()
  local t = num(sim, 'raceSessionType')
  if t == 1 then return 'practice' elseif t == 2 then return 'qualify' elseif t == 3 then return 'race' end
  return t and 'other' or ''
end
local function carId()
  local id = call('getCarID', 0)
  if id ~= '' then return id end
  local v = read(car, 'id')
  if type(v) == 'function' then local ok, r = pcall(v, car); v = ok and r or nil end
  return v and tostring(v) or ''
end
local function driverName()
  local name = call('getDriverName', 0)
  if name ~= '' then return name end
  local v = read(car, 'driverName')
  return type(v) == 'string' and v or ''
end

-- Envoi -----------------------------------------------------------------------
-- Selon la version de CSP, web.post accepte (url, corps, retour) ou
-- (url, en-têtes, corps, retour) : on alterne jusqu'à la première réponse.
local function post(body, done)
  local answered, form = false, S.form
  local function finish(err, res)
    if answered then return end
    answered = true
    local status = res and tonumber(read(res, 'status')) or 0
    if status > 0 then S.formLocked = true; S.form = form end
    done(status)
  end
  if not S.formLocked then S.form = 3 - S.form end
  local url = cfg.url .. '?token=' .. cfg.token
  local ok = pcall(function()
    if form == 1 then web.post(url, body, finish)
    else web.post(url, { ['Content-Type'] = 'text/plain' }, body, finish) end
  end)
  if not ok then finish('refus', nil) end
  return function() finish('sans réponse', nil) end
end

local function send(item)
  local stop
  S.sending = { at = S.now, stop = function() if stop then stop() end end }
  local current = S.sending
  stop = post(item.body, function(status)
    if S.sending == current then S.sending = nil end
    S.ok = status >= 200 and status < 300
    -- 4xx : le site refuse ce tour pour de bon, inutile d'insister (sauf 429).
    local final = S.ok or (status >= 400 and status < 500 and status ~= 429)
    if item.ping then
      S.tries = S.tries + 1
      S.nextPing = S.ok and math.huge or S.now + math.min(300, 5 * 2 ^ math.min(6, S.tries))
    elseif final then
      if S.queue[1] == item then table.remove(S.queue, 1) end
      if S.ok then S.sent = S.sent + 1 end
    else
      S.retryAt = S.now + RETRY
      S.nextPing = math.min(S.nextPing, S.now + RETRY)
    end
  end)
end

local function network()
  if S.sending then
    if S.now - S.sending.at > TIMEOUT then S.sending.stop() end
    return
  end
  if cfg.url == '' or cfg.guid == '' then return end
  if S.queue[1] and S.now >= S.retryAt then return send(S.queue[1]) end
  if not S.ok and S.now >= S.nextPing then send({ ping = true, body = '{"kind":"ping","name":' .. json(driverName()) .. ',"track":' .. json(call('getTrackName')) .. '}' }) end
end

-- Tour ------------------------------------------------------------------------
local function startLap(whole) S.lap = { whole = whole, points = {}, n = 0, clean = true } end

local function record(clock)
  local lap = S.lap
  if not lap.whole or not lap.clean then return end
  local pos = read(car, 'position')
  local x, z = num(pos, 'x'), num(pos, 'z')
  local speed = num(car, 'speedKmh')
  if not x or not z or not speed then lap.clean = false return end
  if read(car, 'isInPitlane') == true or read(car, 'isInPit') == true
      or (clock > 500 and read(car, 'isLapValid') == false) or read(sim, 'isReplayActive') == true then lap.clean = false end
  if lap.lastX then
    local jump = math.sqrt((x - lap.lastX) ^ 2 + (z - lap.lastZ) ^ 2)
    if jump > MAX_JUMP then lap.clean = false end
    lap.lastX, lap.lastZ = x, z
    local moved = math.sqrt((x - lap.x / 100) ^ 2 + (z - lap.z / 100) ^ 2)
    if moved < STEP then return end
  else
    lap.lastX, lap.lastZ = x, z
  end
  if not lap.clean then return end
  if lap.n >= MAX_POINTS then lap.clean = false return end
  -- Écarts en centimètres et millisecondes depuis le point précédent : texte court.
  local cx, cz, ms = math.floor(x * 100 + 0.5), math.floor(z * 100 + 0.5), math.floor(clock + 0.5)
  lap.n = lap.n + 1
  lap.points[lap.n] = table.concat({
    int(ms - (lap.ms or 0)), int(cx - (lap.x or 0)), int(cz - (lap.z or 0)), int(speed * 10),
    int(clamp(num(car, 'gas') or 0, 0, 1) * 100), int(clamp(num(car, 'brake') or 0, 0, 1) * 100) }, ',')
  lap.x, lap.z, lap.ms = cx, cz, ms
end

local function queueLap(lap, time)
  local body = '{"kind":"lap","v":1,"guid":' .. json(cfg.guid) .. ',"name":' .. json(driverName())
    .. ',"track":' .. json(call('getTrackID')) .. ',"layout":' .. json(call('getTrackLayout'))
    .. ',"trackName":' .. json(call('getTrackName')) .. ',"car":' .. json(carId())
    .. ',"session":' .. json(lap.session) .. ',"time":' .. int(time)
    .. ',"points":"' .. table.concat(lap.points, ';') .. '"}'
  if #S.queue >= MAX_QUEUE then table.remove(S.queue, S.sending and 2 or 1) end
  S.queue[#S.queue + 1] = { body = body }
end

local function step(dt)
  S.now = S.now + (tonumber(dt) or 0)
  network()
  local clock = num(car, 'lapTimeMs')
  if not clock then return end
  -- Le chrono officiel du tour fini peut arriver quelques images après la ligne.
  if S.pending then
    local time = num(car, 'previousLapTimeMs')
    if time and math.abs(time - S.pending.ms) < 500 then
      queueLap(S.pending, time)
      S.pending = nil
    elseif S.now > S.pending.limit then S.pending = nil end
  end
  local before = S.clock
  S.clock = clock
  if not S.lap then return startLap(false) end
  if before and clock < before * 0.5 and before > 1000 then
    local lap, session = S.lap, sessionType()
    if lap.whole and lap.clean and lap.n > 100 and before > 15000 and session ~= 'race' and session ~= 'other' then
      lap.session, lap.ms, lap.limit = session, before, S.now + 2
      S.pending = lap
    end
    startLap(before > 15000 and clock < 1000)
  end
  record(clock)
end

-- Bandeau ---------------------------------------------------------------------
local FONT, HUD = 15, { x = 0.5, y = 0.94, scale = 1 }
local store, drag = nil, nil
pcall(function() store = ac.storage({ x = HUD.x, y = HUD.y, scale = HUD.scale }, 'gdsp_coach_') end)
local function load(key) return tonumber(store and read(store, key)) or HUD[key] end
local function save(key, v)
  HUD[key] = v
  if store then pcall(function() store[key] = v end) end
end

local function draw()
  local win = ui.windowSize()
  local text = S.ok and 'gdspcoach ok' or 'gdspcoach ...'
  local scale = clamp(load('scale'), 0.6, 4)
  local font, w, h
  local function size()
    font = FONT * scale
    local ok, m = pcall(ui.measureDWriteText, text, font)
    w = (ok and m and num(m, 'x') or #text * font * 0.55) + font * 1.1
    h = font * 1.8
  end
  size()
  local px, py = load('x') * win.x - w / 2, load('y') * win.y - h / 2
  local mouse, down = ui.mousePos(), ui.mouseDown(0) == true
  local mx, my = mouse.x, mouse.y
  local over = mx >= px and mx <= px + w and my >= py and my <= py + h
  local grip = font * 0.9
  if not down then drag = nil
  elseif not drag then
    -- Un clic commencé ailleurs puis glissé sur le bandeau ne l'attrape pas.
    if over and not S.wasDown then
      if mx > px + w - grip and my > py + h - grip then drag = { size = true, mx = mx, my = my, scale = scale, px = px, py = py }
      else drag = { dx = mx - px, dy = my - py } end
    else drag = { none = true } end
  elseif drag.size then
    scale = clamp(drag.scale + ((mx - drag.mx) + (my - drag.my)) / (FONT * 8), 0.6, 4)
    save('scale', scale); size()
    px, py = drag.px, drag.py
    save('x', (px + w / 2) / win.x); save('y', (py + h / 2) / win.y)
  elseif drag.dx then
    px, py = mx - drag.dx, my - drag.dy
    save('x', (px + w / 2) / win.x); save('y', (py + h / 2) / win.y)
  end
  S.wasDown = down
  if over and not down then
    local ok, wheel = pcall(ui.mouseWheel)
    if ok and type(wheel) == 'number' and wheel ~= 0 then
      scale = clamp(scale + (wheel > 0 and 0.1 or -0.1), 0.6, 4)
      save('scale', scale); size()
      px, py = load('x') * win.x - w / 2, load('y') * win.y - h / 2
    end
  end
  -- Toujours entier à l'écran, même après un changement de résolution.
  px, py = clamp(px, 0, math.max(0, win.x - w)), clamp(py, 0, math.max(0, win.y - h))
  ui.drawRectFilled(vec2(px, py), vec2(px + w, py + h), rgbm(0.05, 0.10, 0.12, 0.72), 4 * scale)
  ui.dwriteDrawText(text, font, vec2(px + font * 0.55, py + font * 0.25), S.ok and rgbm(0.62, 0.85, 0.55, 1) or rgbm(0.80, 0.78, 0.72, 0.85))
  if over or (drag and not drag.none) then
    ui.drawRectFilled(vec2(px + w - grip * 0.5, py + h - grip * 0.5), vec2(px + w, py + h), rgbm(0.86, 0.66, 0.26, 0.95), 1)
  end
end

-- Points d'entrée CSP -----------------------------------------------------------
script = script or {}

-- Le site ajoute __GDSP_COACH__ à la FIN du fichier servi : à lire ici, pas avant.
local started = false
local function start()
  if started then return end
  started = true
  local given = rawget(_G, '__GDSP_COACH__')
  if type(given) == 'table' then for k in pairs(cfg) do if given[k] ~= nil then cfg[k] = tostring(given[k]) end end end
end
function script.update(dt)
  start()
  local ok, err = pcall(step, dt)
  if not ok then S.error = tostring(err) end
end
function script.drawUI() pcall(draw) end
