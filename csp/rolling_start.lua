-- GDSP Rolling Start & Race Control — CSP Online Script ([SCRIPT_1])
-- Self-contained single file for AssettoHosting / ACSM / AssettoServer / acServer.
-- Features:
--   * Toggleable Rolling Start (1x1 / 2x2, full or short, mechanical limiter, dual Green triggers)
--   * Standing Start support (enabled=0) while keeping Stewards active
--   * Jump-Start detection & configurable penalties (both Standing & Rolling starts)
--   * Track-Cut penalty engine: configurable cuts before penalty, per-corner enable/disable zones,
--     Drive-Through or Stop & Go (real stationary hold), X-lap serve window -> 2nd penalty,
--     and automatic Last-Lap / Finish time added to total race time
--   * Optional AI pace car (aiPaceMode) driving a server AI car during the formation lap,
--     alongside the unchanged human safety-car system (safetyCarKey / paceKmh)
--   * Optional ghost pace car (aiPaceMode = 'ghost'): the chosen content/cars model drawn at the virtual pace car
--   * Network sync via ac.OnlineEvent (<=175B packets) + IPC bridge to GDSP_RollingStart CM App

local VERSION = 'GDSP-RS 1.8.4'
local ORDER_MAX = 48
local NONE = 255
local SEND_INTERVAL = 0.25

local PHASE_IDLE = 0
local PHASE_FORMATION = 1
local PHASE_READY = 2
local PHASE_GREEN = 3
local PHASE_CAUTION = 4

local REASON_NONE = 0
local REASON_LIGHTS = 1
local REASON_ADMIN = 2
local REASON_CAUTION = 3
local REASON_AUTO = 4

local CMD_NONE = 0
local CMD_START = 1
local CMD_READY = 2
local CMD_GREEN = 3
local CMD_CAUTION = 4
local CMD_RESET = 5
local CMD_APPLY_CFG = 6
local CMD_CLEAR_PENALTY = 7
local CMD_ADMIN_ACTION = 8

local ACT_CLEAR_ONE = 1
local ACT_CLEAR_ALL = 2
local ACT_RESET_CUTS = 3
local ACT_GIVE_DT = 4
local ACT_GIVE_SG = 5
local ACT_ADD_TIME = 6
local ACT_SET_STEWARD = 7

local ROLE_NONE = 0
local ROLE_SAFETY_CAR = 1
local ROLE_ADMIN = 2
local ROLE_P1 = 3
local ROLE_STEWARD = 4

local PEN_NONE = 0
local PEN_DRIVE_THROUGH = 1
local PEN_STOP_AND_GO = 2
local PEN_TELEPORT_PITS = 3
local PEN_BLACK_FLAG = 4
local PEN_SLOW_CUT = 5
local PEN_TIME_ONLY = 6

local PEN_REASON_NONE = 0
local PEN_REASON_CUT = 1
local PEN_REASON_JUMP = 2
local PEN_REASON_FORMATION = 3
local PEN_REASON_ESCALATED = 4
local PEN_REASON_ADMIN = 5

local CFG_DEFAULTS = {
  enabled = 1,
  autoFormation = 0,
  everySession = 0,
  formationMode = '2x2',
  poleSide = 'left',
  startLength = 'full',
  formationLaps = 1,
  shortMode = 'distance',
  shortDistanceM = 450,
  shortGreenSpline = 0.18,
  shortSec = 25,
  greenTrigger = 'both',
  autoGreenAt = 'line',
  allowP1Green = 0,
  limiterMode = 'limiter',
  paceKmh = 90,
  catchupKmh = 35,
  fastKmh = 160,      -- phase 1 : vitesse max (km/h)
  fastPct = 75,       -- phase 1 : longueur en % du tour
  slowKmh = 80,       -- phase 2 : vitesse de regroupement (km/h)
  bunchM = 300,       -- ecart max leader -> dernier pour considerer le groupe regroupe (m)
  speedTolKmh = 6,
  targetGapM = 16,
  rowAlignTolM = 8,
  laneTolNorm = 0.18,
  oneToGoSpline = 0.72,
  accelZoneStart = 0.88,
  greenLineSpline = 0.000,
  penaltyMode = 'warn',
  slowSec = 4,
  driveLaps = 3,
  launchGraceSec = 5,
  maxFormationSec = 240,
  hideHudWhenAppOpen = 1,
  showStartBanner = 1,   -- 0 = masquer le bandeau de depart (panneau formation / GREEN) pour tout le monde
  showCutCounter = 1,    -- 0 = masquer le compteur de cuts pour tout le monde (les penalites restent appliquees)
  debug = 0,

  jumpEnabled = 1,
  jumpStandingTolM = 0.8,
  jumpStandingMaxKmh = 5,
  jumpRollingCatch = 1,
  jumpPenaltyType = 'drive_through',
  jumpStopGoSec = 10,
  jumpServeLaps = 3,
  jumpEscPenalty = 'stop_and_go',
  jumpEscStopGoSec = 10,
  jumpTimePenaltySec = 15,

  cutEnabled = 1,
  cutEverySession = 0,
  cutWheelsMin = 4,
  cutUseKunosInvalid = 0,
  cutMinDurationSec = 0.35,
  cutMinSpeedKmh = 45,
  cutCooldownSec = 4,
  cutMaxBeforePenalty = 3,
  cutRepeatEvery = 0,
  cutPenaltyType = 'drive_through',
  cutStopGoSec = 10,
  cutSlowSec = 5,
  cutServeLaps = 3,
  cutEscPenalty = 'stop_and_go',
  cutEscStopGoSec = 10,
  cutFinishTimeSec = 20,
  cutTimePenaltySec = 10,
  cutDisabledZones = '',
  scFallback = 'admin',
  safetyCarKey = 'safety',

  -- Pace car IA (optionnel) : le script pilote une voiture deja presente sur la grille
  -- en autopilote CSP. Le systeme de safety car humaine reste inchange.
  aiPaceMode = 'off',      -- off | grid (voiture IA deja sur la grille) | any (n'importe quelle voiture) | ghost (voiture fantome dessinee, modele aiPaceModel)
  aiPaceName = 'Pace Car', -- nom du pilote / ID de voiture servant de pace car
  aiPaceModel = 'dodge_monaco_police', -- ID du dossier voiture (entry_list MODEL=)
  aiPaceKmh = 90,          -- vitesse de consigne du pace car IA (plafond si aiPaceFollow = 1)
  aiPaceFollow = 1,        -- 1 = le pace car suit la vitesse reelle du peloton, 0 = vitesse fixe
  aiPaceLeadM = 30,        -- avance du pace car sur la tete de peloton (m)
  aiPaceInLap = 1,         -- 1 = rentre aux stands apres le vert, 0 = reste en piste
  aiPaceDriver = 'local',  -- local = pilote par la voiture locale (seul cas fiable), remote = chaque client tente
  aiPaceDryRun = 0,        -- 1 = detecte et journalise sans jamais prendre le controle (test sans risque)
}

-- Placeholder replaced optionally by HTTP script server if query params are used
local QUERY_OVERRIDES = nil -- __GDSP_QUERY_OVERRIDES__

local function frac(x) return x - math.floor(x) end
local function clamp(x, a, b)
  if x < a then return a end
  if x > b then return b end
  return x
end
local function wrapSigned(d) return d - math.floor(d + 0.5) end
local function forwardArc(fromS, toS) return frac(toS - fromS) end

local function normChoice(val, allowed, fallback)
  local s = tostring(val or ''):lower()
  for _, item in ipairs(allowed) do
    if s == item then return item end
  end
  return fallback
end

local CHOICES = {
  JUMP_PEN_CHOICES = { 'off', 'warn', 'slow_cut', 'drive_through', 'stop_and_go', 'teleport_pits', 'time_penalty' },
  CUT_PEN_CHOICES = { 'warn', 'slow_cut', 'drive_through', 'stop_and_go', 'teleport_pits', 'time_penalty' },
  ESC_PEN_CHOICES = { 'none', 'drive_through', 'stop_and_go', 'teleport_pits', 'black_flag', 'time_penalty' },
  SC_FALLBACK_CHOICES = { 'admin', 'p1', 'off' },
  AI_PACE_MODE_CHOICES = { 'off', 'grid', 'any', 'ghost' },
}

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

local function sanitizeSafetyCarKey(raw)
  local s = tostring(raw or 'safety'):gsub('^%s+', ''):gsub('%s+$', '')
  if s == '' then s = 'safety' end
  return utf8Trunc(s, 23)
end

local function sanitizeCutZones(raw)
  if type(raw) ~= 'string' or raw == '' then return '' end
  local out = {}
  for tok in raw:gmatch('[^,;]+') do
    local sStr, eStr = tok:match('^%s*(%d+%.?%d*)%s*%-%s*(%d+%.?%d*)%s*$')
    if sStr and eStr then
      local s = clamp(tonumber(sStr) or 0, 0, 0.999)
      local e = clamp(tonumber(eStr) or 0, 0, 0.999)
      out[#out + 1] = string.format('%.3f-%.3f', s, e)
      if #out >= 6 then break end
    end
  end
  local joined = table.concat(out, ',')
  if #joined > 78 then
    joined = joined:sub(1, 78):gsub(',[^,]*$', '')
  end
  return joined
end

local function parseCutZones(raw)
  local list = {}
  if type(raw) ~= 'string' or raw == '' then return list end
  for tok in raw:gmatch('[^,;]+') do
    local sStr, eStr = tok:match('^%s*(%d+%.?%d*)%s*%-%s*(%d+%.?%d*)%s*$')
    if sStr and eStr then
      list[#list + 1] = {
        sStart = clamp(tonumber(sStr) or 0, 0, 0.999),
        sEnd = clamp(tonumber(eStr) or 0, 0, 0.999),
      }
    end
  end
  return list
end

local function isSplineInZones(s, zones)
  if not zones or #zones == 0 then return false end
  local sp = frac(tonumber(s) or 0)
  for i = 1, #zones do
    local z = zones[i]
    if z.sStart <= z.sEnd then
      if sp >= z.sStart and sp <= z.sEnd then return true end
    else
      if sp >= z.sStart or sp <= z.sEnd then return true end
    end
  end
  return false
end

local function sanitizeCfg(cfg)
  cfg.enabled = (tonumber(cfg.enabled) or 1) ~= 0 and 1 or 0
  cfg.autoFormation = (tonumber(cfg.autoFormation) or 0) ~= 0 and 1 or 0
  cfg.everySession = (tonumber(cfg.everySession) or 0) ~= 0 and 1 or 0
  cfg.formationMode = normChoice(cfg.formationMode, { '1x1', '2x2' }, '2x2')
  cfg.poleSide = normChoice(cfg.poleSide, { 'left', 'right' }, 'left')
  cfg.startLength = normChoice(cfg.startLength, { 'full', 'short' }, 'full')
  cfg.formationLaps = math.floor(clamp(tonumber(cfg.formationLaps) or 1, 1, 5) + 0.5)
  cfg.shortMode = normChoice(cfg.shortMode, { 'distance', 'spline', 'timer' }, 'distance')
  cfg.shortDistanceM = math.floor(clamp(tonumber(cfg.shortDistanceM) or 450, 80, 5000) + 0.5)
  cfg.shortGreenSpline = clamp(tonumber(cfg.shortGreenSpline) or 0.18, 0.01, 0.98)
  cfg.shortSec = math.floor(clamp(tonumber(cfg.shortSec) or 25, 5, 300) + 0.5)
  cfg.greenTrigger = normChoice(cfg.greenTrigger, { 'both', 'auto', 'manual' }, 'both')
  cfg.autoGreenAt = normChoice(cfg.autoGreenAt, { 'line', 'zone' }, 'line')
  cfg.allowP1Green = (tonumber(cfg.allowP1Green) or 0) ~= 0 and 1 or 0
  cfg.limiterMode = normChoice(cfg.limiterMode, { 'limiter', 'hard', 'off' }, 'limiter')
  cfg.paceKmh = math.floor(clamp(tonumber(cfg.paceKmh) or 90, 40, 180) + 0.5)
  cfg.catchupKmh = math.floor(clamp(tonumber(cfg.catchupKmh) or 35, 0, 100) + 0.5)
  cfg.fastKmh = math.floor(clamp(tonumber(cfg.fastKmh) or 160, 40, 200) + 0.5)
  cfg.fastPct = math.floor(clamp(tonumber(cfg.fastPct) or 75, 25, 100) + 0.5)
  cfg.slowKmh = math.floor(clamp(tonumber(cfg.slowKmh) or 80, 30, 150) + 0.5)
  cfg.bunchM = math.floor(clamp(tonumber(cfg.bunchM) or 300, 20, 300) + 0.5)
  cfg.speedTolKmh = math.floor(clamp(tonumber(cfg.speedTolKmh) or 6, 1, 30) + 0.5)
  cfg.targetGapM = math.floor(clamp(tonumber(cfg.targetGapM) or 16, 6, 60) + 0.5)
  cfg.rowAlignTolM = math.floor(clamp(tonumber(cfg.rowAlignTolM) or 8, 2, 25) + 0.5)
  cfg.laneTolNorm = clamp(tonumber(cfg.laneTolNorm) or 0.18, 0.05, 0.50)
  cfg.oneToGoSpline = clamp(tonumber(cfg.oneToGoSpline) or 0.72, 0.10, 0.96)
  cfg.accelZoneStart = clamp(tonumber(cfg.accelZoneStart) or 0.88, 0.20, 0.995)
  cfg.greenLineSpline = frac(tonumber(cfg.greenLineSpline) or 0.000)
  cfg.penaltyMode = normChoice(cfg.penaltyMode, { 'off', 'warn', 'slow', 'drive' }, 'warn')
  cfg.slowSec = math.floor(clamp(tonumber(cfg.slowSec) or 4, 1, 15) + 0.5)
  cfg.driveLaps = math.floor(clamp(tonumber(cfg.driveLaps) or 3, 1, 10) + 0.5)
  cfg.launchGraceSec = math.floor(clamp(tonumber(cfg.launchGraceSec) or 5, 0, 20) + 0.5)
  cfg.maxFormationSec = math.floor(clamp(tonumber(cfg.maxFormationSec) or 240, 0, 600) + 0.5)
  cfg.hideHudWhenAppOpen = (tonumber(cfg.hideHudWhenAppOpen) or 1) ~= 0 and 1 or 0
  cfg.showStartBanner = (tonumber(cfg.showStartBanner) or 1) ~= 0 and 1 or 0
  cfg.showCutCounter = (tonumber(cfg.showCutCounter) or 1) ~= 0 and 1 or 0
  cfg.debug = (tonumber(cfg.debug) or 0) ~= 0 and 1 or 0

  cfg.jumpEnabled = (tonumber(cfg.jumpEnabled) or 1) ~= 0 and 1 or 0
  cfg.jumpStandingTolM = math.floor(clamp(tonumber(cfg.jumpStandingTolM) or 0.8, 0.2, 3.0) * 10 + 0.5) / 10
  cfg.jumpStandingMaxKmh = math.floor(clamp(tonumber(cfg.jumpStandingMaxKmh) or 5, 2, 15) + 0.5)
  cfg.jumpRollingCatch = (tonumber(cfg.jumpRollingCatch) or 1) ~= 0 and 1 or 0
  cfg.jumpPenaltyType = normChoice(cfg.jumpPenaltyType, CHOICES.JUMP_PEN_CHOICES, 'drive_through')
  cfg.jumpStopGoSec = math.floor(clamp(tonumber(cfg.jumpStopGoSec) or 10, 3, 60) + 0.5)
  cfg.jumpServeLaps = math.floor(clamp(tonumber(cfg.jumpServeLaps) or 3, 1, 10) + 0.5)
  cfg.jumpEscPenalty = normChoice(cfg.jumpEscPenalty, CHOICES.ESC_PEN_CHOICES, 'stop_and_go')
  cfg.jumpEscStopGoSec = math.floor(clamp(tonumber(cfg.jumpEscStopGoSec) or 10, 3, 60) + 0.5)
  cfg.jumpTimePenaltySec = math.floor(clamp(tonumber(cfg.jumpTimePenaltySec) or 15, 5, 180) + 0.5)

  cfg.cutEnabled = (tonumber(cfg.cutEnabled) or 1) ~= 0 and 1 or 0
  cfg.cutEverySession = (tonumber(cfg.cutEverySession) or 0) ~= 0 and 1 or 0
  cfg.cutWheelsMin = math.floor(clamp(tonumber(cfg.cutWheelsMin) or 4, 2, 5) + 0.5)
  cfg.cutUseKunosInvalid = (tonumber(cfg.cutUseKunosInvalid) or 0) ~= 0 and 1 or 0
  cfg.cutMinDurationSec = math.floor(clamp(tonumber(cfg.cutMinDurationSec) or 0.35, 0.1, 2.0) * 100 + 0.5) / 100
  cfg.cutMinSpeedKmh = math.floor(clamp(tonumber(cfg.cutMinSpeedKmh) or 45, 10, 120) + 0.5)
  cfg.cutCooldownSec = math.floor(clamp(tonumber(cfg.cutCooldownSec) or 4, 1, 15) + 0.5)
  cfg.cutMaxBeforePenalty = math.floor(clamp(tonumber(cfg.cutMaxBeforePenalty) or 3, 0, 15) + 0.5)
  cfg.cutRepeatEvery = math.floor(clamp(tonumber(cfg.cutRepeatEvery) or 0, 0, 10) + 0.5)
  cfg.cutPenaltyType = normChoice(cfg.cutPenaltyType, CHOICES.CUT_PEN_CHOICES, 'drive_through')
  cfg.cutStopGoSec = math.floor(clamp(tonumber(cfg.cutStopGoSec) or 10, 3, 60) + 0.5)
  cfg.cutSlowSec = math.floor(clamp(tonumber(cfg.cutSlowSec) or 5, 1, 15) + 0.5)
  cfg.cutServeLaps = math.floor(clamp(tonumber(cfg.cutServeLaps) or 3, 1, 10) + 0.5)
  cfg.cutEscPenalty = normChoice(cfg.cutEscPenalty, CHOICES.ESC_PEN_CHOICES, 'stop_and_go')
  cfg.cutEscStopGoSec = math.floor(clamp(tonumber(cfg.cutEscStopGoSec) or 10, 3, 60) + 0.5)
  cfg.cutFinishTimeSec = math.floor(clamp(tonumber(cfg.cutFinishTimeSec) or 20, 5, 180) + 0.5)
  cfg.cutTimePenaltySec = math.floor(clamp(tonumber(cfg.cutTimePenaltySec) or 10, 2, 120) + 0.5)
  cfg.cutDisabledZones = sanitizeCutZones(tostring(cfg.cutDisabledZones or ''))
  cfg.scFallback = normChoice(cfg.scFallback, CHOICES.SC_FALLBACK_CHOICES, 'admin')
  cfg.safetyCarKey = sanitizeSafetyCarKey(cfg.safetyCarKey)

  cfg.aiPaceMode = normChoice(cfg.aiPaceMode, CHOICES.AI_PACE_MODE_CHOICES, 'off')
  local apName = tostring(cfg.aiPaceName or 'Pace Car'):gsub('^%s+', ''):gsub('%s+$', '')
  if apName == '' then apName = 'Pace Car' end
  cfg.aiPaceName = utf8Trunc(apName, 23)
  cfg.aiPaceKmh = math.floor(clamp(tonumber(cfg.aiPaceKmh) or 90, 30, 180) + 0.5)
  cfg.aiPaceFollow = (tonumber(cfg.aiPaceFollow) or 1) ~= 0 and 1 or 0
  cfg.aiPaceDriver = (tostring(cfg.aiPaceDriver or 'local'):lower() == 'remote') and 'remote' or 'local'
  cfg.aiPaceDryRun = (tonumber(cfg.aiPaceDryRun) or 0) ~= 0 and 1 or 0
  cfg.aiPaceLeadM = math.floor(clamp(tonumber(cfg.aiPaceLeadM) or 30, 10, 200) + 0.5)
  cfg.aiPaceInLap = (tonumber(cfg.aiPaceInLap) or 1) ~= 0 and 1 or 0
  local model = tostring(cfg.aiPaceModel or ''):gsub('%s+$', '')
  if model ~= '' and not model:match('^[%w_%-]+$') then model = '' end
  cfg.aiPaceModel = model:sub(1, 120)

  return cfg
end

local function copyCfg(src)
  local dst = {}
  for k, v in pairs(CFG_DEFAULTS) do
    local sv = src and src[k]
    if sv ~= nil then
      dst[k] = type(v) == 'number' and (tonumber(sv) or v) or tostring(sv)
    else
      dst[k] = v
    end
  end
  return sanitizeCfg(dst)
end

local function idxOf(list, val, defIdx)
  for i = 1, #list do
    if list[i] == val then return i - 1 end
  end
  return defIdx or 0
end

local function escPenaltyToCode(val) return idxOf(CHOICES.ESC_PEN_CHOICES, val, 2) end
local function codeToEscPenalty(code) return CHOICES.ESC_PEN_CHOICES[(tonumber(code) or 2) + 1] or 'stop_and_go' end

local function packCutEscAndFallback(c)
  local esc = escPenaltyToCode(c.cutEscPenalty)
  local fb = idxOf(CHOICES.SC_FALLBACK_CHOICES, c.scFallback, 0)
  return esc + fb * 8
end

local function unpackCutEscAndFallback(code)
  local v = tonumber(code) or 2
  local esc = codeToEscPenalty(v % 8)
  local fb = CHOICES.SC_FALLBACK_CHOICES[(math.floor(v / 8) % 4) + 1] or 'admin'
  return esc, fb
end

local function isSafetyCarMatch(carId, driverName, customKey)
  local cid = tostring(carId or ''):lower()
  local dname = tostring(driverName or ''):lower()
  local key = sanitizeSafetyCarKey(customKey):lower()
  local merged = key .. ',safety,pace_car,pace car,[sc],race_control,steward'
  for tok in merged:gmatch('[^,;]+') do
    local t = tok:gsub('^%s+', ''):gsub('%s+$', '')
    if t ~= '' then
      if cid:find(t, 1, true) or dname:find(t, 1, true) then
        return true
      end
    end
  end
  return false
end

G_AI = {
  carIndex = nil,   -- index CSP (0-based) de la voiture pilotee, nil si aucune
  sessionId = nil,
  announced = false,
  mode = nil,       -- etat applique a la voiture, pour ne pas rappeler l'API chaque frame
  topKmh = nil,
  sentInLap = false,
  gaveUp = false,   -- nom introuvable : on n'insiste plus pour cette session
  lastGapM = nil,
}

-- aiPaceCode : 2 bits mode | 1 bit rentree | 1 bit suivi des pilotes | 4 bits vitesse
function G_AI.packCode(c)
  local mode = idxOf(CHOICES.AI_PACE_MODE_CHOICES, c.aiPaceMode, 0)
  local kmhIdx = clamp(math.floor(((tonumber(c.aiPaceKmh) or 90) - 30) / 10 + 0.5), 0, 15)
  local inLap = (c.aiPaceInLap == 1) and 1 or 0
  local follow = (c.aiPaceFollow == 1) and 1 or 0
  return mode + inLap * 4 + follow * 8 + kmhIdx * 16
end

function G_AI.unpackCode(code, base)
  local c = copyCfg(base)
  local v = tonumber(code) or 0
  c.aiPaceMode = CHOICES.AI_PACE_MODE_CHOICES[(v % 4) + 1] or 'off'
  c.aiPaceInLap = (math.floor(v / 4) % 2 == 1) and 1 or 0
  c.aiPaceFollow = (math.floor(v / 8) % 2 == 1) and 1 or 0
  c.aiPaceKmh = 30 + math.floor(v / 16) * 10
  return c
end

local function packCfgFlags(c)
  local f = 0
  if c.enabled == 1 then f = f + 1 end
  if c.formationMode == '2x2' then f = f + 2 end
  if c.poleSide == 'right' then f = f + 4 end
  if c.startLength == 'short' then f = f + 8 end
  local sm = c.shortMode == 'spline' and 1 or (c.shortMode == 'timer' and 2 or 0)
  f = f + sm * 16
  local gt = c.greenTrigger == 'auto' and 1 or (c.greenTrigger == 'manual' and 2 or 0)
  f = f + gt * 64
  if c.autoGreenAt == 'zone' then f = f + 256 end
  local lm = c.limiterMode == 'hard' and 1 or (c.limiterMode == 'off' and 2 or 0)
  f = f + lm * 512
  local pm = c.penaltyMode == 'warn' and 1 or (c.penaltyMode == 'slow' and 2 or (c.penaltyMode == 'drive' and 3 or 0))
  f = f + pm * 2048
  if c.allowP1Green == 1 then f = f + 8192 end
  if c.everySession == 1 then f = f + 16384 end
  return f
end

local function unpackCfgFlags(f, base)
  local c = copyCfg(base)
  local function bitOn(v, p) return math.floor(v / p) % 2 == 1 end
  local function twoBits(v, p) return math.floor(v / p) % 4 end
  c.enabled = bitOn(f, 1) and 1 or 0
  c.formationMode = bitOn(f, 2) and '2x2' or '1x1'
  c.poleSide = bitOn(f, 4) and 'right' or 'left'
  c.startLength = bitOn(f, 8) and 'short' or 'full'
  local sm = twoBits(f, 16)
  c.shortMode = sm == 1 and 'spline' or (sm == 2 and 'timer' or 'distance')
  local gt = twoBits(f, 64)
  c.greenTrigger = gt == 1 and 'auto' or (gt == 2 and 'manual' or 'both')
  c.autoGreenAt = bitOn(f, 256) and 'zone' or 'line'
  local lm = twoBits(f, 512)
  c.limiterMode = lm == 1 and 'hard' or (lm == 2 and 'off' or 'limiter')
  local pm = twoBits(f, 2048)
  c.penaltyMode = pm == 1 and 'warn' or (pm == 2 and 'slow' or (pm == 3 and 'drive' or 'off'))
  c.allowP1Green = bitOn(f, 8192) and 1 or 0
  c.everySession = bitOn(f, 16384) and 1 or 0
  return sanitizeCfg(c)
end

local function packCfgFlags2(c)
  local f = 0
  if c.jumpEnabled == 1 then f = f + 1 end
  if c.jumpRollingCatch == 1 then f = f + 2 end
  f = f + idxOf(CHOICES.JUMP_PEN_CHOICES, c.jumpPenaltyType, 3) * 4
  f = f + idxOf(CHOICES.ESC_PEN_CHOICES, c.jumpEscPenalty, 2) * 32
  if c.cutEnabled == 1 then f = f + 256 end
  if c.cutEverySession == 1 then f = f + 512 end
  if c.cutUseKunosInvalid == 1 then f = f + 1024 end
  local wm = clamp((tonumber(c.cutWheelsMin) or 4) - 2, 0, 3)
  f = f + wm * 2048
  f = f + idxOf(CHOICES.CUT_PEN_CHOICES, c.cutPenaltyType, 2) * 8192
  return f
end

local function unpackCfgFlags2(f, base)
  local c = copyCfg(base)
  local function bitOn(v, p) return math.floor(v / p) % 2 == 1 end
  local function bits(v, p, m) return math.floor(v / p) % m end
  c.jumpEnabled = bitOn(f, 1) and 1 or 0
  c.jumpRollingCatch = bitOn(f, 2) and 1 or 0
  c.jumpPenaltyType = CHOICES.JUMP_PEN_CHOICES[bits(f, 4, 8) + 1] or 'drive_through'
  c.jumpEscPenalty = CHOICES.ESC_PEN_CHOICES[bits(f, 32, 8) + 1] or 'stop_and_go'
  c.cutEnabled = bitOn(f, 256) and 1 or 0
  c.cutEverySession = bitOn(f, 512) and 1 or 0
  c.cutUseKunosInvalid = bitOn(f, 1024) and 1 or 0
  c.cutWheelsMin = bits(f, 2048, 4) + 2
  c.cutPenaltyType = CHOICES.CUT_PEN_CHOICES[bits(f, 8192, 8) + 1] or 'drive_through'
  return sanitizeCfg(c)
end

local function encodeOrder(order)
  if not order or #order == 0 then return '' end
  local t = {}
  for i = 1, math.min(#order, ORDER_MAX) do t[i] = tostring(order[i]) end
  return table.concat(t, ',')
end

local function slotAssignment(slotIdx, c)
  if c.formationMode == '1x1' then
    return slotIdx, 'center', 0, (slotIdx - 1) * c.targetGapM
  end
  local row = math.floor((slotIdx - 1) / 2) + 1
  local isOdd = (slotIdx % 2 == 1)
  local poleLeft = (c.poleSide ~= 'right')
  local onLeft = (isOdd and poleLeft) or ((not isOdd) and (not poleLeft))
  local lane = onLeft and 'left' or 'right'
  local normX = onLeft and -0.42 or 0.42
  return row, lane, normX, (row - 1) * c.targetGapM
end

local function computeTargetDistanceM(s0, c, trackLenM)
  local L = (trackLenM and trackLenM > 50) and trackLenM or 1000
  if c.startLength == 'short' then
    if c.shortMode == 'distance' then
      return c.shortDistanceM
    elseif c.shortMode == 'spline' then
      local arc = forwardArc(s0, c.shortGreenSpline)
      if arc < 0.02 then arc = arc + 1 end
      return arc * L
    else
      return (c.paceKmh / 3.6) * c.shortSec
    end
  end
  local rawArc = forwardArc(s0, c.greenLineSpline)
  if rawArc < 0.15 then
    return (rawArc + c.formationLaps) * L
  end
  return (rawArc + (c.formationLaps - 1)) * L
end

local function penKindToCode(kind)
  if kind == 'drive_through' then return PEN_DRIVE_THROUGH
  elseif kind == 'stop_and_go' then return PEN_STOP_AND_GO
  elseif kind == 'teleport_pits' then return PEN_TELEPORT_PITS
  elseif kind == 'black_flag' then return PEN_BLACK_FLAG
  elseif kind == 'slow_cut' then return PEN_SLOW_CUT
  elseif kind == 'time_penalty' then return PEN_TIME_ONLY
  end
  return PEN_NONE
end

-- ── Initialization ───────────────────────────────────────────────────────────
local sim = ac.getSim()
local okCfg, readCfg = pcall(ac.configValues, CFG_DEFAULTS)
local cfg = copyCfg(okCfg and readCfg or CFG_DEFAULTS)
if type(QUERY_OVERRIDES) == 'table' then
  for k, v in pairs(QUERY_OVERRIDES) do
    if CFG_DEFAULTS[k] ~= nil then cfg[k] = v end
  end
  cfg = sanitizeCfg(cfg)
end
local cutZones = parseCutZones(cfg.cutDisabledZones)

local RACE = ac.SessionType and ac.SessionType.Race or 3
local okBuild, build = pcall(ac.getPatchVersionCode)
build = okBuild and build or '?'

local function safeLog(msg)
  pcall(ac.log, '[GDSP-RS] ' .. tostring(msg))
end

local function trackLen()
  local l = sim and sim.trackLengthM
  return (l and l > 50) and l or 1000
end

local function clock()
  return (sim and sim.currentSessionTime) or 0
end

-- Safe sim field read: some CSP builds raise a hard error on unknown struct members
-- (e.g. 'state_sim' has no member named 'raceLaps'), which must never abort the script.
local function simField(name)
  local ok, v = pcall(function() return sim[name] end)
  if ok then return v end
  return nil
end

local function sessionType()
  local t = simField('raceSessionType')
  if t ~= nil then return t end
  local good, sess = pcall(ac.getSession, sim.currentSessionIndex)
  return good and sess and sess.type or nil
end

local function sessionTotalLaps()
  local rl = simField('raceLaps')
  if rl and rl > 0 then return rl end
  local good, sess = pcall(ac.getSession, sim and sim.currentSessionIndex or 0)
  if good and sess and sess.laps and sess.laps > 0 then return sess.laps end
  return 0
end

local function isRaceOrTestSession()
  return cfg.everySession == 1 or sessionType() == RACE
end

local function isRollingSessionActive()
  return cfg.enabled == 1 and isRaceOrTestSession()
end

local function isJumpSessionActive()
  return cfg.jumpEnabled == 1 and isRaceOrTestSession()
end

local function isCutSessionActive()
  return cfg.cutEnabled == 1 and (cfg.cutEverySession == 1 or isRaceOrTestSession())
end

local function isAnySystemActive()
  return isRollingSessionActive() or isJumpSessionActive() or isCutSessionActive()
end

local function canControl()
  if not sim.isOnlineRace then return true end
  return sim.isAdmin == true
end

local function activeCars()
  local m = {}
  local count = sim and sim.carsCount or 0
  for i = 0, count - 1 do
    local c = ac.getCar(i)
    if c and c.isConnected and c.isActive ~= false then
      m[c.sessionID] = c
    end
  end
  return m
end

-- ── Runtime State ────────────────────────────────────────────────────────────
local function freshState()
  return { seq = 0, from = NONE, phase = PHASE_IDLE, reason = REASON_NONE, tStart = 0, s0 = 0, flags = 0, order = {} }
end

local S = freshState()
local cfgSeq = 0
local adminActionSeq = 0
local lastSeenActionSeq = {}
local designatedStewardSid = nil

local function safeCarId(car)
  if not car then return '' end
  local okCid, cid = pcall(function() return ac.getCarID and ac.getCarID(car.index) or '' end)
  return okCid and tostring(cid or '') or ''
end

local function canViewPelotonCuts()
  local me = ac.getCar(0)
  local mySid = me and me.sessionID or -1
  local anySC, meIsSC = false, false
  local p1Sid = S.order and S.order[1] or nil
  local count = sim and sim.carsCount or 0
  for i = 0, count - 1 do
    local c = ac.getCar(i)
    if c and c.isConnected then
      if (p1Sid == nil) and (c.racePosition == 1) and not c.isRetired then
        p1Sid = c.sessionID
      end
      local dname = ac.getDriverName(c.index)
      if isSafetyCarMatch(safeCarId(c), dname, cfg.safetyCarKey) then
        anySC = true
        if c.sessionID == mySid then
          meIsSC = true
        end
      end
    end
  end

  if meIsSC then return true, ROLE_SAFETY_CAR, 'SAFETY CAR', anySC end
  if designatedStewardSid ~= nil and designatedStewardSid == mySid then return true, ROLE_STEWARD, 'COMMISSAIRE', anySC end
  if not (sim and sim.isOnlineRace) then return true, ROLE_ADMIN, 'SOLO / ADMIN', anySC end
  if anySC then
    return false, ROLE_NONE, nil, true
  end
  local fb = cfg.scFallback or 'admin'
  if fb == 'off' then
    return false, ROLE_NONE, nil, false
  elseif fb == 'p1' then
    if canControl() then return true, ROLE_ADMIN, 'RACE CONTROL', false end
    if p1Sid ~= nil and mySid == p1Sid then return true, ROLE_P1, 'RELAIS P1', false end
  elseif fb == 'admin' and canControl() then
    return true, ROLE_ADMIN, 'RACE CONTROL', false
  end
  return false, ROLE_NONE, nil, false
end
local uiTime = 0
-- Heartbeats script <-> app CM : l'app tourne dans un autre processus (horloges non comparables).
-- On utilise un compteur qui s'incremente ; l'autre cote juge "vivant" tant que le compteur bouge.
local scriptBeatCount = 0
local appSeenVal, appSeenAt = nil, -99
local function appRecentlyAlive(b)
  local v = b and b.appHeartbeat
  if v ~= appSeenVal then appSeenVal = v; appSeenAt = uiTime end
  return v ~= nil and (uiTime - appSeenAt) < 1.5
end
local lastClock = 0
local lastSessionIdx = sim and sim.currentSessionIndex or -1
local lastError = nil
local debugOn = cfg.debug == 1
local greeted = false

local startWatch = {}
local standingWatch = {
  armed = false,
  anchorPos = nil,
  anchorSpline = 0,
  triggered = false,
  pendingApply = false,
  lightsOutAt = nil,
  rollingJumpT = 0,
  raceStarted = false,
}
local carTrackDist = {}
local localState = {
  mySlot = 0, myRow = 0, myLane = 0, targetId = -1, partnerId = -1,
  slotDeltaM = 0, aheadGapM = 999, partnerDeltaM = 0, lateralNorm = 0,
  allowedKmh = cfg.paceKmh, limiterCapKmh = cfg.paceKmh, limiterActive = false,
  inAccelZone = false, distRemainingM = 0, warnFlags = 0,
  speedT = 0, passT = 0, speedWarn = false, passWarn = false, lagWarn = false, laneWarn = false,
  targetName = nil, partnerName = nil,
  relBuf = nil, prevSlotSpline = nil,
}

local pen = {
  strikes = 0, last = {}, owed = false, driving = false, pitSeen = false, slowAt = -100, note = nil,
  -- Steward system (cuts + jump-start + pit penalties + finish time)
  cuts = 0,
  cutsSincePenalty = 0,
  hadCutPenalty = false,
  cutNoticeSeq = 0,
  queue = {},            -- penalites pit en attente (FIFO), aucune n'ecrase la penalite en cours
  active = nil,          -- { kind, reasonCode, issuedLap, deadlineLap, serveLaps, holdSec, holdElapsed, pitSeen, pitDistM, escKind, escHoldSec, finishTimeSec, escalated, lapsLeft }
  totalTimePenaltySec = 0,
  disqualified = false,
  jumpWarn = false,
  jumpQueuedRolling = false,
  servedFlashUntil = -10,
  cutWarnUntil = -10,
  raceElapsedMs = 0,
  raceStartClock = nil,
  finishedSynced = false,
}
local cutTrack = { offTime = 0, lastCutAt = -100, countedThisOff = false }
local lastOverrideFlag = -1
local stewardRecords = {}
local lastLapSeen = -1
local lastPenBroadcastAt = -10

local lastContact = -100
local pend = { key = nil, seq = -1, at = 0, last = 0 }
local presence = {}
local resync = { from = nil, at = -99 } -- salut recu d'un script (re)demarre
local stats = { sent = 0, got = 0, stale = 0 }
local lastCmdSeqProcessed = 0
local outboxStateDirty = false
local outboxCfgDirty = false
local outboxPenDirty = false
local outboxAdminDirty = false
local pendingAdminPacket = nil
local lastSendAt = -10
local autoFormationIdleSince = nil

-- ── Shared Memory Bridge (Online Script <-> CM App) ──────────────────────────
local bridge = nil
do
  local ns = ac.SharedNamespace and ac.SharedNamespace.Shared or 'shared'
  local okB, b = pcall(ac.connect, {
    ac.StructItem.key('gdsp.rs.bridge.v1'),
    scriptHeartbeat = ac.StructItem.double(),
    appHeartbeat = ac.StructItem.double(),
    appVisible = ac.StructItem.uint8(),
    hideBanner = ac.StructItem.uint8(),

    seq = ac.StructItem.int32(),
    cfgSeq = ac.StructItem.int32(),
    phase = ac.StructItem.uint8(),
    reason = ac.StructItem.uint8(),
    tStart = ac.StructItem.int32(),
    s0 = ac.StructItem.float(),
    stateFlags = ac.StructItem.uint8(),
    orderCount = ac.StructItem.uint8(),
    orderCsv = ac.StructItem.string(192),

    mySlot = ac.StructItem.uint8(),
    myRow = ac.StructItem.uint8(),
    myLane = ac.StructItem.uint8(),
    targetSessionId = ac.StructItem.int16(),
    partnerSessionId = ac.StructItem.int16(),
    slotDeltaM = ac.StructItem.float(),
    aheadGapM = ac.StructItem.float(),
    partnerDeltaM = ac.StructItem.float(),
    lateralNorm = ac.StructItem.float(),
    allowedKmh = ac.StructItem.float(),
    limiterCapKmh = ac.StructItem.float(),
    limiterActive = ac.StructItem.uint8(),
    inAccelZone = ac.StructItem.uint8(),
    distRemainingM = ac.StructItem.float(),
    strikes = ac.StructItem.uint8(),
    penOwed = ac.StructItem.uint8(),
    penDriving = ac.StructItem.uint8(),
    warnFlags = ac.StructItem.uint8(),
    onlineCount = ac.StructItem.uint8(),
    netSent = ac.StructItem.uint16(),
    netGot = ac.StructItem.uint16(),

    cutsCount = ac.StructItem.uint16(),
    cutsQuota = ac.StructItem.uint8(),
    activePenKind = ac.StructItem.uint8(),
    activePenReason = ac.StructItem.uint8(),
    activePenLapsLeft = ac.StructItem.uint8(),
    activePenHoldLeft = ac.StructItem.float(),
    activePenEscalated = ac.StructItem.uint8(),
    totalTimePenaltySec = ac.StructItem.uint16(),
    jumpWarnFlag = ac.StructItem.uint8(),
    cutNoticeSeq = ac.StructItem.uint16(),
    disqualified = ac.StructItem.uint8(),
    canViewPeloton = ac.StructItem.uint8(),
    pelotonRole = ac.StructItem.string(20),
    stewardCsv = ac.StructItem.string(1200),

    cfgFlags = ac.StructItem.uint16(),
    cfgFlags2 = ac.StructItem.uint16(),
    cutEscCode = ac.StructItem.uint8(),
    paceKmh = ac.StructItem.uint8(),
    catchupKmh = ac.StructItem.uint8(),
    speedTolKmh = ac.StructItem.uint8(),
    targetGapM = ac.StructItem.uint8(),
    rowAlignTolM = ac.StructItem.uint8(),
    formationLaps = ac.StructItem.uint8(),
    shortDistanceM = ac.StructItem.uint16(),
    shortSec = ac.StructItem.uint16(),
    accelZoneStart = ac.StructItem.float(),
    greenLineSpline = ac.StructItem.float(),
    oneToGoSpline = ac.StructItem.float(),
    shortGreenSpline = ac.StructItem.float(),
    laneTolNorm = ac.StructItem.float(),
    slowSec = ac.StructItem.uint8(),
    driveLaps = ac.StructItem.uint8(),
    launchGraceSec = ac.StructItem.uint8(),
    maxFormationSec = ac.StructItem.uint16(),
    jumpStandingTolDm = ac.StructItem.uint8(),
    jumpStandingMaxKmh = ac.StructItem.uint8(),
    jumpStopGoSec = ac.StructItem.uint8(),
    jumpServeLaps = ac.StructItem.uint8(),
    jumpEscStopGoSec = ac.StructItem.uint8(),
    jumpTimePenaltySec = ac.StructItem.uint8(),
    cutMinDurationDs = ac.StructItem.uint8(),
    cutMinSpeedKmh = ac.StructItem.uint8(),
    cutCooldownSec = ac.StructItem.uint8(),
    cutMaxBeforePenalty = ac.StructItem.uint8(),
    cutRepeatEvery = ac.StructItem.uint8(),
    cutStopGoSec = ac.StructItem.uint8(),
    cutSlowSec = ac.StructItem.uint8(),
    cutServeLaps = ac.StructItem.uint8(),
    cutEscStopGoSec = ac.StructItem.uint8(),
    cutFinishTimeSec = ac.StructItem.uint16(),
    cutTimePenaltySec = ac.StructItem.uint8(),
    cutDisabledZones = ac.StructItem.string(80),
    safetyCarKey = ac.StructItem.string(24),
    fastKmh = ac.StructItem.uint8(),
    fastPct = ac.StructItem.uint8(),
    slowKmh = ac.StructItem.uint8(),
    bunchM = ac.StructItem.uint8(),
    aiPaceState = ac.StructItem.uint8(),
    aiPaceModel = ac.StructItem.string(120),

    cmdSeq = ac.StructItem.int32(),
    cmdType = ac.StructItem.uint8(),
    cmdAction = ac.StructItem.uint8(),
    cmdTargetSid = ac.StructItem.uint8(),
    cmdParam = ac.StructItem.uint16(),
    cmdCfgFlags = ac.StructItem.uint16(),
    cmdCfgFlags2 = ac.StructItem.uint16(),
    cmdCutEscCode = ac.StructItem.uint8(),
    cmdPaceKmh = ac.StructItem.uint8(),
    cmdCatchupKmh = ac.StructItem.uint8(),
    cmdSpeedTolKmh = ac.StructItem.uint8(),
    cmdTargetGapM = ac.StructItem.uint8(),
    cmdRowAlignTolM = ac.StructItem.uint8(),
    cmdFormationLaps = ac.StructItem.uint8(),
    cmdShortDistanceM = ac.StructItem.uint16(),
    cmdShortSec = ac.StructItem.uint16(),
    cmdAccelZoneStart = ac.StructItem.float(),
    cmdGreenLineSpline = ac.StructItem.float(),
    cmdOneToGoSpline = ac.StructItem.float(),
    cmdShortGreenSpline = ac.StructItem.float(),
    cmdLaneTolNorm = ac.StructItem.float(),
    cmdSlowSec = ac.StructItem.uint8(),
    cmdDriveLaps = ac.StructItem.uint8(),
    cmdLaunchGraceSec = ac.StructItem.uint8(),
    cmdMaxFormationSec = ac.StructItem.uint16(),
    cmdJumpStandingTolDm = ac.StructItem.uint8(),
    cmdJumpStandingMaxKmh = ac.StructItem.uint8(),
    cmdJumpStopGoSec = ac.StructItem.uint8(),
    cmdJumpServeLaps = ac.StructItem.uint8(),
    cmdJumpEscStopGoSec = ac.StructItem.uint8(),
    cmdJumpTimePenaltySec = ac.StructItem.uint8(),
    cmdCutMinDurationDs = ac.StructItem.uint8(),
    cmdCutMinSpeedKmh = ac.StructItem.uint8(),
    cmdCutCooldownSec = ac.StructItem.uint8(),
    cmdCutMaxBeforePenalty = ac.StructItem.uint8(),
    cmdCutRepeatEvery = ac.StructItem.uint8(),
    cmdCutStopGoSec = ac.StructItem.uint8(),
    cmdCutSlowSec = ac.StructItem.uint8(),
    cmdCutServeLaps = ac.StructItem.uint8(),
    cmdCutEscStopGoSec = ac.StructItem.uint8(),
    cmdCutFinishTimeSec = ac.StructItem.uint16(),
    cmdCutTimePenaltySec = ac.StructItem.uint8(),
    cmdCutDisabledZones = ac.StructItem.string(80),
    cmdSafetyCarKey = ac.StructItem.string(24),
    cmdFastKmh = ac.StructItem.uint8(),
    cmdFastPct = ac.StructItem.uint8(),
    cmdSlowKmh = ac.StructItem.uint8(),
    cmdBunchM = ac.StructItem.uint8(),
    cmdAiPaceCode = ac.StructItem.uint8(),
    cmdAiPaceModel = ac.StructItem.string(120),
  }, true, ns)
  if okB and b then
    bridge = b
    lastCmdSeqProcessed = b.cmdSeq or 0
  end
end

local function writeCfgToBridge(c)
  if not bridge then return end
  bridge.cfgFlags = packCfgFlags(c)
  bridge.cfgFlags2 = packCfgFlags2(c)
  bridge.cutEscCode = packCutEscAndFallback(c)
  bridge.paceKmh = c.paceKmh
  bridge.catchupKmh = c.catchupKmh
  bridge.fastKmh = c.fastKmh
  bridge.fastPct = c.fastPct
  bridge.slowKmh = c.slowKmh
  bridge.bunchM = math.min(255, c.bunchM) -- champ sur un octet
  bridge.speedTolKmh = c.speedTolKmh
  bridge.targetGapM = c.targetGapM
  bridge.rowAlignTolM = c.rowAlignTolM
  bridge.formationLaps = c.formationLaps
  bridge.shortDistanceM = c.shortDistanceM
  bridge.shortSec = c.shortSec
  bridge.accelZoneStart = c.accelZoneStart
  bridge.greenLineSpline = c.greenLineSpline
  bridge.oneToGoSpline = c.oneToGoSpline
  bridge.shortGreenSpline = c.shortGreenSpline
  bridge.laneTolNorm = c.laneTolNorm
  bridge.slowSec = c.slowSec
  bridge.driveLaps = c.driveLaps
  bridge.launchGraceSec = c.launchGraceSec
  bridge.maxFormationSec = c.maxFormationSec
  bridge.jumpStandingTolDm = math.floor(c.jumpStandingTolM * 10 + 0.5)
  bridge.jumpStandingMaxKmh = c.jumpStandingMaxKmh
  bridge.jumpStopGoSec = c.jumpStopGoSec
  bridge.jumpServeLaps = c.jumpServeLaps
  bridge.jumpEscStopGoSec = c.jumpEscStopGoSec
  bridge.jumpTimePenaltySec = c.jumpTimePenaltySec
  bridge.cutMinDurationDs = math.floor(c.cutMinDurationSec * 100 + 0.5)
  bridge.cutMinSpeedKmh = c.cutMinSpeedKmh
  bridge.cutCooldownSec = c.cutCooldownSec
  bridge.cutMaxBeforePenalty = c.cutMaxBeforePenalty
  bridge.cutRepeatEvery = c.cutRepeatEvery
  bridge.cutStopGoSec = c.cutStopGoSec
  bridge.cutSlowSec = c.cutSlowSec
  bridge.cutServeLaps = c.cutServeLaps
  bridge.cutEscStopGoSec = c.cutEscStopGoSec
  bridge.cutFinishTimeSec = c.cutFinishTimeSec
  bridge.cutTimePenaltySec = c.cutTimePenaltySec
  bridge.cutDisabledZones = c.cutDisabledZones or ''
  bridge.safetyCarKey = c.safetyCarKey or 'safety'
  bridge.aiPaceState = G_AI.packCode(c)
  bridge.aiPaceModel = c.aiPaceModel or ''
end

local function readCfgFromBridgeCmd()
  if not bridge then return nil end
  local c = unpackCfgFlags(bridge.cmdCfgFlags, cfg)
  c = unpackCfgFlags2(bridge.cmdCfgFlags2, c)
  c.cutEscPenalty, c.scFallback = unpackCutEscAndFallback(bridge.cmdCutEscCode)
  c.paceKmh = bridge.cmdPaceKmh
  c.catchupKmh = bridge.cmdCatchupKmh
  c.fastKmh = bridge.cmdFastKmh
  c.fastPct = bridge.cmdFastPct
  c.slowKmh = bridge.cmdSlowKmh
  c.bunchM = bridge.cmdBunchM
  c.speedTolKmh = bridge.cmdSpeedTolKmh
  c.targetGapM = bridge.cmdTargetGapM
  c.rowAlignTolM = bridge.cmdRowAlignTolM
  c.formationLaps = bridge.cmdFormationLaps
  c.shortDistanceM = bridge.cmdShortDistanceM
  c.shortSec = bridge.cmdShortSec
  c.accelZoneStart = bridge.cmdAccelZoneStart
  c.greenLineSpline = bridge.cmdGreenLineSpline
  c.oneToGoSpline = bridge.cmdOneToGoSpline
  c.shortGreenSpline = bridge.cmdShortGreenSpline
  c.laneTolNorm = bridge.cmdLaneTolNorm
  c.slowSec = bridge.cmdSlowSec
  c.driveLaps = bridge.cmdDriveLaps
  c.launchGraceSec = bridge.cmdLaunchGraceSec
  c.maxFormationSec = bridge.cmdMaxFormationSec
  c.jumpStandingTolM = (bridge.cmdJumpStandingTolDm or 8) / 10
  c.jumpStandingMaxKmh = bridge.cmdJumpStandingMaxKmh
  c.jumpStopGoSec = bridge.cmdJumpStopGoSec
  c.jumpServeLaps = bridge.cmdJumpServeLaps
  c.jumpEscStopGoSec = bridge.cmdJumpEscStopGoSec
  c.jumpTimePenaltySec = bridge.cmdJumpTimePenaltySec
  c.cutMinDurationSec = (bridge.cmdCutMinDurationDs or 35) / 100
  c.cutMinSpeedKmh = bridge.cmdCutMinSpeedKmh
  c.cutCooldownSec = bridge.cmdCutCooldownSec
  c.cutMaxBeforePenalty = bridge.cmdCutMaxBeforePenalty
  c.cutRepeatEvery = bridge.cmdCutRepeatEvery
  c.cutStopGoSec = bridge.cmdCutStopGoSec
  c.cutSlowSec = bridge.cmdCutSlowSec
  c.cutServeLaps = bridge.cmdCutServeLaps
  c.cutEscStopGoSec = bridge.cmdCutEscStopGoSec
  c.cutFinishTimeSec = bridge.cmdCutFinishTimeSec
  c.cutTimePenaltySec = bridge.cmdCutTimePenaltySec
  c.cutDisabledZones = bridge.cmdCutDisabledZones or ''
  c.safetyCarKey = bridge.cmdSafetyCarKey or 'safety'
  c = G_AI.unpackCode(bridge.cmdAiPaceCode or 0, c)
  if bridge.cmdAiPaceModel and bridge.cmdAiPaceModel ~= '' then c.aiPaceModel = bridge.cmdAiPaceModel end
  return sanitizeCfg(c)
end

-- ── Penalty Helpers & Steward Sync ───────────────────────────────────────────
local function setGamePenalty(kind, param)
  local good, err = pcall(function() physics.setCarPenalty(ac.PenaltyType[kind], param) end)
  if not good then safeLog('penalty ' .. kind .. ' unavailable: ' .. tostring(err)) end
  -- Remonte sur la page « En place » : savoir si le jeu applique vraiment les penalites.
  if G_ST then G_ST.penNative = good and 'ok' or 'absent' end
  return good
end

local function clearNativeGamePenalty()
  pcall(function() physics.setCarPenalty(ac.PenaltyType.MandatoryPits, 0) end)
  pcall(function() physics.setCarPenalty(ac.PenaltyType.ReleaseBlackFlag, 0) end)
  pcall(function() physics.setCarPenalty(ac.PenaltyType.None, 0) end)
end

local function syncLocalStewardRecord(broadcastNow)
  local me = ac.getCar(0)
  if not me then return end
  local sid = me.sessionID
  local activeKind = pen.active and penKindToCode(pen.active.kind) or (pen.disqualified and PEN_BLACK_FLAG or PEN_NONE)
  local activeReason = pen.active and pen.active.reasonCode or PEN_REASON_NONE
  local lapsLeft = pen.active and math.max(0, pen.active.deadlineLap - (me.lapCount or 0)) or 0
  local holdLeft = (pen.active and pen.active.kind == 'stop_and_go')
    and math.max(0, math.ceil(pen.active.holdSec - pen.active.holdElapsed))
    or 0
  local elapsedMs = pen.raceElapsedMs > 0 and pen.raceElapsedMs or (pen.raceStartClock and math.max(0, math.floor(clock() - pen.raceStartClock)) or 0)

  stewardRecords[sid] = {
    sessionId = sid,
    cuts = pen.cuts,
    penKind = activeKind,
    penReason = activeReason,
    lapsLeft = lapsLeft,
    holdLeft = holdLeft,
    timeAddedSec = pen.totalTimePenaltySec,
    dq = pen.disqualified,
    raceFinished = me.isRaceFinished == true,
    raceTimeMs = elapsedMs,
    updatedAt = uiTime,
  }
  if broadcastNow then
    outboxPenDirty = true
  end
end

local function buildStewardCsv()
  local rows = {}
  local keys = {}
  for sid in pairs(stewardRecords) do keys[#keys + 1] = sid end
  table.sort(keys)
  for i = 1, math.min(#keys, ORDER_MAX) do
    local r = stewardRecords[keys[i]]
    rows[#rows + 1] = string.format('%d:%d:%d:%d:%d:%d:%d:%d:%d',
      r.sessionId, r.cuts, r.penKind, r.penReason, r.lapsLeft, r.holdLeft,
      r.timeAddedSec, r.dq and 1 or 0, r.raceTimeMs or 0)
  end
  return table.concat(rows, ';')
end

local function isOnLastLap(me)
  if me and me.isRaceFinished then return true end
  local totalLaps = sessionTotalLaps()
  if totalLaps > 0 and (me and me.lapCount or 0) >= (totalLaps - 1) then return true end
  if simField('isTimedRace') and (simField('sessionTimeLeft') or 1) <= 0 then return true end
  return false
end

local function addTimePenalty(sec, why)
  local add = math.max(1, math.floor(tonumber(sec) or 0))
  pen.totalTimePenaltySec = pen.totalTimePenaltySec + add
  local title = string.format('PENALITE +%ds TEMPS DE COURSE', add)
  pen.note = { title = title, why = why, untilT = uiTime + 7 }
  pcall(ac.setMessage, title, why, 'illegal', 7)
  if sim and sim.isOnlineRace then
    local me = ac.getCar(0)
    local name = me and ac.getDriverName(me.index) or 'Pilote'
    pcall(ac.sendChatMessage, string.format('[Steward] %s : +%ds ajoutes au temps total (%s | Total pena: +%ds)',
      tostring(name), add, tostring(why), pen.totalTimePenaltySec))
  end
  safeLog(string.format('%s — %s (totalAdded=%ds)', title, tostring(why), pen.totalTimePenaltySec))
  if G_ST then G_ST.event('time', 'time_penalty', nil, why, add) end
  syncLocalStewardRecord(true)
end

-- Active une penalite pit (DT / Stop&Go) comme penalite en cours
local function activatePitPenalty(kind, reasonCode, serveLaps, holdSec, escKind, escHoldSec, finishTimeSec, why)
  local me = ac.getCar(0)
  if not me then return end
  local curLap = me.lapCount or 0
  local lapsParam = (escKind == 'black_flag') and (serveLaps + 1) or (serveLaps + 2)
  setGamePenalty('MandatoryPits', lapsParam)

  pen.active = {
    kind = kind,
    reasonCode = reasonCode,
    issuedLap = curLap,
    deadlineLap = curLap + serveLaps,
    serveLaps = serveLaps,
    holdSec = (kind == 'stop_and_go') and holdSec or 0,
    holdElapsed = 0,
    pitSeen = false,
    pitDistM = 0,
    escKind = escKind,
    escHoldSec = escHoldSec,
    finishTimeSec = finishTimeSec,
    escalated = false,
    lapsLeft = serveLaps,
  }

  local title = (kind == 'stop_and_go')
    and string.format('STOP & GO %ds (DANS LES %d TOURS)', holdSec, serveLaps)
    or string.format('DRIVE-THROUGH (DANS LES %d TOURS)', serveLaps)
  pen.note = { title = title, why = why, untilT = uiTime + 7 }
  pcall(ac.setMessage, title, why, 'illegal', 7)
  safeLog(string.format('issued %s deadlineLap=%d (%s)', kind, pen.active.deadlineLap, why))
  if G_ST then G_ST.event('issued', kind, reasonCode, why, (kind == 'stop_and_go') and holdSec or 0) end
  syncLocalStewardRecord(true)
end

-- Penalites en attente non purgees (dernier tour / arrivee) : converties en temps
local function flushQueuedToTime(why)
  if not pen.queue or #pen.queue == 0 then return end
  local list = pen.queue
  pen.queue = {}
  for _, q in ipairs(list) do
    addTimePenalty(q.finishTimeSec, why)
  end
end

local function assignStewardPenalty(kind, reasonCode, serveLaps, holdSec, escKind, escHoldSec, finishTimeSec, directTimeSec, why)
  local me = ac.getCar(0)
  if not me or kind == 'off' then return end
  if kind == 'warn' then
    if G_ST then G_ST.event('warning', 'warn', reasonCode, why, 0) end
    pen.note = { title = 'AVERTISSEMENT STEWARD', why = why, untilT = uiTime + 5 }
    pcall(ac.setMessage, 'AVERTISSEMENT STEWARD', why, 'illegal', 5)
    syncLocalStewardRecord(true)
    return
  end
  if kind == 'slow_cut' then
    local s = (reasonCode == PEN_REASON_CUT) and cfg.cutSlowSec or cfg.slowSec
    pcall(function() physics.forceUserThrottleFor(s, 0) end)
    if G_ST then G_ST.event('slowdown', 'slow_cut', reasonCode, why, s) end
    local title = string.format('COUPURE GAZ %ds', s)
    pen.note = { title = title, why = why, untilT = uiTime + s + 1 }
    pcall(ac.setMessage, title, why, 'illegal', s + 1)
    syncLocalStewardRecord(true)
    return
  end
  if kind == 'time_penalty' then
    addTimePenalty(directTimeSec, why)
    return
  end
  if kind == 'teleport_pits' then
    if not setGamePenalty('TeleportToPits', holdSec) then
      -- Le jeu n'applique pas le retour aux stands : temps ajoute a la place, signale a la Commission.
      addTimePenalty(directTimeSec, why .. ' (retour aux stands indisponible)')
      return
    end
    if G_ST then G_ST.event('issued', 'teleport_pits', reasonCode, why, holdSec) end
    local title = string.format('RETOUR AUX STANDS (%ds)', holdSec)
    pen.note = { title = title, why = why, untilT = uiTime + 6 }
    pcall(ac.setMessage, title, why, 'illegal', 6)
    syncLocalStewardRecord(true)
    return
  end
  if kind == 'black_flag' then
    setGamePenalty('BlackFlag', 0)
    if G_ST then G_ST.event('dq', 'black_flag', reasonCode, why, 0) end
    pen.disqualified = true
    pen.active = nil
    pen.queue = {}
    pen.note = { title = 'DRAPEAU NOIR — DISQUALIFIE', why = why, untilT = uiTime + 8 }
    pcall(ac.setMessage, 'DRAPEAU NOIR', why, 'illegal', 8)
    syncLocalStewardRecord(true)
    return
  end

  -- Drive-Through or Stop & Go
  if isOnLastLap(me) then
    addTimePenalty(finishTimeSec, why .. ' (dernier tour)')
    return
  end

  if pen.active then
    -- Une penalite est deja en cours : la nouvelle attend son tour (rien n'est ecrase)
    pen.queue = pen.queue or {}
    table.insert(pen.queue, {
      kind = kind, reasonCode = reasonCode, serveLaps = serveLaps, holdSec = holdSec,
      escKind = escKind, escHoldSec = escHoldSec, finishTimeSec = finishTimeSec, why = why,
    })
    if (tonumber(directTimeSec) or 0) > 0 then addTimePenalty(directTimeSec, why .. ' (en attente)') end
    pen.note = { title = 'PENALITE EN ATTENTE (' .. #pen.queue .. ')', why = why, untilT = uiTime + 6 }
    pcall(ac.setMessage, 'PENALITE EN ATTENTE', why, 'illegal', 6)
    safeLog(string.format('queued %s (%s) — %d en attente', kind, why, #pen.queue))
    syncLocalStewardRecord(true)
    return
  end

  activatePitPenalty(kind, reasonCode, serveLaps, holdSec, escKind, escHoldSec, finishTimeSec, why)
end

local function clearAllLocalPenalties(resetCuts)
  pen.strikes = 0
  pen.owed = false
  pen.driving = false
  pen.pitSeen = false
  pen.active = nil
  pen.queue = {}
  pen.disqualified = false
  pen.jumpWarn = false
  pen.jumpQueuedRolling = false
  pen.note = nil
  if resetCuts then
    pen.cuts = 0
    pen.cutsSincePenalty = 0
    pen.hadCutPenalty = false
    pen.totalTimePenaltySec = 0
  end
  clearNativeGamePenalty()
  local me = ac.getCar(0)
  if me then pcall(physics.forceUserThrottleFor, 0.001, me.gas) end
  syncLocalStewardRecord(true)
end

-- ── Online Events ────────────────────────────────────────────────────────────
local function adoptState(new)
  local phaseChanged = new.phase ~= S.phase or new.tStart ~= S.tStart
  if phaseChanged then
    local wasLimiting = (S.phase == PHASE_FORMATION or S.phase == PHASE_READY or S.phase == PHASE_CAUTION)
    if new.phase == PHASE_GREEN and wasLimiting then
      local me = ac.getCar(0)
      if me then pcall(physics.forceUserThrottleFor, 0.001, me.gas) end
      localState.limiterActive = false
    end
    if new.phase == PHASE_FORMATION or new.phase == PHASE_CAUTION then
      -- Meme formation annoncee par un autre pilote (message arrive tard) : les distances
      -- deja parcourues restent valables.
      if new.phase == S.phase and math.abs(new.tStart - S.tStart) < 5000 and math.abs(new.s0 - S.s0) < 0.01 then
        for _, tr in pairs(carTrackDist) do tr.crossT = new.tStart end
      else
        carTrackDist = {}
        resync.late, resync.lateAt = nil, nil
      end
      localState.relBuf = nil
      localState.prevSlotSpline = nil
      localState.speedT, localState.passT = 0, 0
    end
    if new.phase == PHASE_FORMATION and S.phase ~= PHASE_FORMATION then
      pen.strikes = 0
      pen.last = {}
    end
  end
  if new.seq ~= S.seq or new.from ~= S.from then
    safeLog(string.format('state seq=%d from=%d phase=%d reason=%d cars=%d clock=%d',
      new.seq, new.from, new.phase, new.reason, #new.order, math.floor(clock())))
  end
  resync.localAt = nil
  S = new
end

local function onStateEvent(sender, d)
  if not sender then return end
  local from = sender.sessionID
  stats.got = stats.got + 1
  if not presence[from] then
    presence[from] = true
    safeLog(string.format('online script active on car %d', from))
  end
  if d.seq == 0 then
    -- Salut d'un script qui vient de (re)demarrer : ses compteurs repartent de zero.
    -- On oublie ses anciens numeros d'actions et on lui renvoie l'etat et les reglages.
    lastSeenActionSeq[from] = nil
    resync.from, resync.at = from, uiTime
    return
  end
  if d.seq < S.seq or (d.seq == S.seq and from >= S.from) then
    if d.phase ~= S.phase then
      safeLog(string.format('etat ignore : seq=%d from=%d phase=%d (ici seq=%d from=%d phase=%d)', d.seq, from, d.phase, S.seq, S.from, S.phase))
    end
    return
  end
  if d.tStart > clock() + 4000 then
    stats.stale = stats.stale + 1
    safeLog(string.format('etat refuse : horloge en avance (seq=%d from=%d phase=%d tStart=%d clock=%d)', d.seq, from, d.phase, d.tStart, math.floor(clock())))
    return
  end
  local order = {}
  local n = math.min(d.n or 0, ORDER_MAX)
  for i = 0, n - 1 do
    order[#order + 1] = d.order[i]
  end
  adoptState({
    seq = d.seq,
    from = from,
    phase = d.phase,
    reason = d.reason,
    tStart = d.tStart,
    s0 = d.s0,
    flags = d.flags,
    order = order,
  })
end

local function onCfgEvent(sender, d)
  if not sender then return end
  stats.got = stats.got + 1
  if d.cfgSeq <= cfgSeq then return end
  cfgSeq = d.cfgSeq
  local nc = unpackCfgFlags(d.flags, cfg)
  nc = unpackCfgFlags2(d.flags2 or 0, nc)
  nc.cutEscPenalty, nc.scFallback = unpackCutEscAndFallback(d.cutEscCode)
  nc.paceKmh = d.paceKmh
  nc.catchupKmh = d.catchupKmh
  nc.fastKmh = d.fastKmh
  nc.fastPct = d.fastPct
  nc.slowKmh = d.slowKmh
  nc.bunchM = d.bunchM
  nc.speedTolKmh = d.speedTolKmh
  nc.targetGapM = d.targetGapM
  nc.rowAlignTolM = d.rowAlignTolM
  nc.formationLaps = d.formationLaps
  nc.shortDistanceM = d.shortDistanceM
  nc.shortSec = d.shortSec
  nc.accelZoneStart = d.accelZoneStart
  nc.greenLineSpline = d.greenLineSpline
  nc.oneToGoSpline = d.oneToGoSpline
  nc.shortGreenSpline = d.shortGreenSpline
  nc.laneTolNorm = d.laneTolNorm
  nc.slowSec = d.slowSec
  nc.jumpStandingTolM = (d.jumpStandingTolDm or 8) / 10
  nc.jumpStandingMaxKmh = d.jumpStandingMaxKmh
  nc.jumpStopGoSec = d.jumpStopGoSec
  nc.jumpServeLaps = d.jumpServeLaps
  nc.jumpEscStopGoSec = d.jumpEscStopGoSec
  nc.jumpTimePenaltySec = d.jumpTimePenaltySec
  nc.cutMinDurationSec = (d.cutMinDurationDs or 35) / 100
  nc.cutMinSpeedKmh = d.cutMinSpeedKmh
  nc.cutCooldownSec = d.cutCooldownSec
  nc.cutMaxBeforePenalty = d.cutMaxBeforePenalty
  nc.cutRepeatEvery = d.cutRepeatEvery
  nc.cutStopGoSec = d.cutStopGoSec
  nc.cutSlowSec = d.cutSlowSec
  nc.cutServeLaps = d.cutServeLaps
  nc.cutEscStopGoSec = d.cutEscStopGoSec
  nc.cutFinishTimeSec = d.cutFinishTimeSec
  nc.cutTimePenaltySec = d.cutTimePenaltySec
  nc.cutDisabledZones = d.cutDisabledZones or ''
  nc.safetyCarKey = d.safetyCarKey or 'safety'
  nc = G_AI.unpackCode(d.aiPaceCode or 0, nc)
  local okModel, modelVal = pcall(function() return d.aiPaceModel end)
  if okModel and modelVal and modelVal ~= '' then nc.aiPaceModel = modelVal end

  cfg = sanitizeCfg(nc)
  cutZones = parseCutZones(cfg.cutDisabledZones)
  safeLog(string.format('config updated seq=%d start=%s cut=%d jump=%d zones=%s',
    cfgSeq, cfg.enabled == 1 and cfg.formationMode or 'standing', cfg.cutEnabled, cfg.jumpEnabled, cfg.cutDisabledZones))
end

local function onPenaltyEvent(sender, d)
  if not sender then return end
  stats.got = stats.got + 1
  local sid = d.sessionId
  if sid == nil or sid == NONE then return end
  stewardRecords[sid] = {
    sessionId = sid,
    cuts = d.cuts or 0,
    penKind = d.penKind or 0,
    penReason = d.penReason or 0,
    lapsLeft = d.lapsLeft or 0,
    holdLeft = d.holdSec or 0,
    timeAddedSec = d.timeAddedSec or 0,
    dq = ((d.flags or 0) % 2) == 1,
    raceFinished = (math.floor((d.flags or 0) / 4) % 2) == 1,
    raceTimeMs = d.raceTimeMs or 0,
    updatedAt = uiTime,
  }
end

local function executeAdminAction(action, targetSid, param)
  local me = ac.getCar(0)
  if not me then return end
  if action == ACT_SET_STEWARD then
    if targetSid == NONE or tonumber(param) == 0 then
      if designatedStewardSid == me.sessionID then
        pcall(ac.setMessage, 'COMMISSAIRE RETIRE', 'Acces Peloton Cuts ferme', 'info', 4)
      end
      designatedStewardSid = nil
    else
      designatedStewardSid = targetSid
      if me.sessionID == designatedStewardSid then
        pcall(ac.setMessage, 'COMMISSAIRE DESIGNE', 'Acces Peloton Cuts active sur votre HUD', 'info', 5)
      end
    end
    return
  end
  if targetSid ~= NONE and targetSid ~= me.sessionID then return end
  if action == ACT_CLEAR_ONE or action == ACT_CLEAR_ALL then
    clearAllLocalPenalties(false)
    pcall(ac.setMessage, 'PENALITE ANNULEE', 'Decision Direction de Course', 'info', 4)
  elseif action == ACT_RESET_CUTS then
    clearAllLocalPenalties(true)
    pcall(ac.setMessage, 'COMPTEUR CUTS REINITIALISE', 'Decision Direction de Course', 'info', 4)
  elseif action == ACT_GIVE_DT then
    local laps = math.max(1, tonumber(param) or cfg.cutServeLaps)
    assignStewardPenalty('drive_through', PEN_REASON_ADMIN, laps, 0, cfg.cutEscPenalty, cfg.cutEscStopGoSec, cfg.cutFinishTimeSec, cfg.cutTimePenaltySec, 'Sanction Direction de Course')
  elseif action == ACT_GIVE_SG then
    local sec = math.max(3, tonumber(param) or cfg.cutStopGoSec)
    assignStewardPenalty('stop_and_go', PEN_REASON_ADMIN, cfg.cutServeLaps, sec, cfg.cutEscPenalty, cfg.cutEscStopGoSec, cfg.cutFinishTimeSec, cfg.cutTimePenaltySec, 'Sanction Direction de Course')
  elseif action == ACT_ADD_TIME then
    local sec = math.max(1, tonumber(param) or cfg.cutTimePenaltySec)
    addTimePenalty(sec, 'Sanction Direction de Course')
  end
end

local function onAdminEvent(sender, d)
  if not sender then return end
  stats.got = stats.got + 1
  local from = sender.sessionID
  if (d.actionSeq or 0) <= (lastSeenActionSeq[from] or 0) then return end
  lastSeenActionSeq[from] = d.actionSeq
  executeAdminAction(d.action, d.targetSid, d.param)
end

local sendStateEvt, accessStateEvt
local sendCfgEvt, accessCfgEvt
local sendPenEvt, accessPenEvt
local sendAdminEvt, accessAdminEvt

do
  local ok1, s1, a1 = pcall(function()
    return ac.OnlineEvent({
      ac.StructItem.key('gdspRsS2'),
      seq = ac.StructItem.uint16(),
      tStart = ac.StructItem.int32(),
      s0 = ac.StructItem.float(),
      phase = ac.StructItem.uint8(),
      reason = ac.StructItem.uint8(),
      flags = ac.StructItem.uint8(),
      n = ac.StructItem.uint8(),
      order = ac.StructItem.array(ac.StructItem.uint8(), ORDER_MAX),
    }, onStateEvent)
  end)
  if ok1 then sendStateEvt, accessStateEvt = s1, a1 end

  local ok2, s2, a2 = pcall(function()
    return ac.OnlineEvent({
      ac.StructItem.key('gdspRsC3'),
      cfgSeq = ac.StructItem.uint16(),
      flags = ac.StructItem.uint16(),
      flags2 = ac.StructItem.uint16(),
      cutEscCode = ac.StructItem.uint8(),
      paceKmh = ac.StructItem.uint8(),
      catchupKmh = ac.StructItem.uint8(),
      speedTolKmh = ac.StructItem.uint8(),
      targetGapM = ac.StructItem.uint8(),
      rowAlignTolM = ac.StructItem.uint8(),
      formationLaps = ac.StructItem.uint8(),
      shortDistanceM = ac.StructItem.uint16(),
      shortSec = ac.StructItem.uint16(),
      accelZoneStart = ac.StructItem.unorm16(),
      greenLineSpline = ac.StructItem.unorm16(),
      oneToGoSpline = ac.StructItem.unorm16(),
      shortGreenSpline = ac.StructItem.unorm16(),
      laneTolNorm = ac.StructItem.unorm8(),
      slowSec = ac.StructItem.uint8(),
      jumpStandingTolDm = ac.StructItem.uint8(),
      jumpStandingMaxKmh = ac.StructItem.uint8(),
      jumpStopGoSec = ac.StructItem.uint8(),
      jumpServeLaps = ac.StructItem.uint8(),
      jumpEscStopGoSec = ac.StructItem.uint8(),
      jumpTimePenaltySec = ac.StructItem.uint8(),
      cutMinDurationDs = ac.StructItem.uint8(),
      cutMinSpeedKmh = ac.StructItem.uint8(),
      cutCooldownSec = ac.StructItem.uint8(),
      cutMaxBeforePenalty = ac.StructItem.uint8(),
      cutRepeatEvery = ac.StructItem.uint8(),
      cutStopGoSec = ac.StructItem.uint8(),
      cutSlowSec = ac.StructItem.uint8(),
      cutServeLaps = ac.StructItem.uint8(),
      cutEscStopGoSec = ac.StructItem.uint8(),
      cutFinishTimeSec = ac.StructItem.uint8(),
      cutTimePenaltySec = ac.StructItem.uint8(),
      cutDisabledZones = ac.StructItem.string(48),
      safetyCarKey = ac.StructItem.string(24),
      fastKmh = ac.StructItem.uint8(),
      fastPct = ac.StructItem.uint8(),
      slowKmh = ac.StructItem.uint8(),
      bunchM = ac.StructItem.uint16(),
      aiPaceCode = ac.StructItem.uint8(),
      aiPaceModel = ac.StructItem.string(48),
    }, onCfgEvent)
  end)
  if ok2 then sendCfgEvt, accessCfgEvt = s2, a2 end

  local ok3, s3, a3 = pcall(function()
    return ac.OnlineEvent({
      ac.StructItem.key('gdspRsP2'),
      sessionId = ac.StructItem.uint8(),
      cuts = ac.StructItem.uint16(),
      penKind = ac.StructItem.uint8(),
      penReason = ac.StructItem.uint8(),
      lapsLeft = ac.StructItem.uint8(),
      holdSec = ac.StructItem.uint8(),
      timeAddedSec = ac.StructItem.uint16(),
      flags = ac.StructItem.uint8(),
      raceTimeMs = ac.StructItem.int32(),
    }, onPenaltyEvent)
  end)
  if ok3 then sendPenEvt, accessPenEvt = s3, a3 end

  local ok4, s4, a4 = pcall(function()
    return ac.OnlineEvent({
      ac.StructItem.key('gdspRsA2'),
      actionSeq = ac.StructItem.uint16(),
      targetSid = ac.StructItem.uint8(),
      action = ac.StructItem.uint8(),
      param = ac.StructItem.uint16(),
    }, onAdminEvent)
  end)
  if ok4 then sendAdminEvt, accessAdminEvt = s4, a4 end
end

local function flushOutbox()
  if uiTime - lastSendAt < SEND_INTERVAL then return end
  if outboxCfgDirty and sendCfgEvt and accessCfgEvt then
    local p = accessCfgEvt()
    p.cfgSeq = cfgSeq
    p.flags = packCfgFlags(cfg)
    p.flags2 = packCfgFlags2(cfg)
    p.cutEscCode = packCutEscAndFallback(cfg)
    p.paceKmh = cfg.paceKmh
    p.catchupKmh = cfg.catchupKmh
    p.fastKmh = cfg.fastKmh
    p.fastPct = cfg.fastPct
    p.slowKmh = cfg.slowKmh
    p.bunchM = cfg.bunchM
    p.speedTolKmh = cfg.speedTolKmh
    p.targetGapM = cfg.targetGapM
    p.rowAlignTolM = cfg.rowAlignTolM
    p.formationLaps = cfg.formationLaps
    p.shortDistanceM = cfg.shortDistanceM
    p.shortSec = cfg.shortSec
    p.accelZoneStart = cfg.accelZoneStart
    p.greenLineSpline = cfg.greenLineSpline
    p.oneToGoSpline = cfg.oneToGoSpline
    p.shortGreenSpline = cfg.shortGreenSpline
    p.laneTolNorm = cfg.laneTolNorm
    p.slowSec = cfg.slowSec
    p.jumpStandingTolDm = math.floor(cfg.jumpStandingTolM * 10 + 0.5)
    p.jumpStandingMaxKmh = cfg.jumpStandingMaxKmh
    p.jumpStopGoSec = cfg.jumpStopGoSec
    p.jumpServeLaps = cfg.jumpServeLaps
    p.jumpEscStopGoSec = cfg.jumpEscStopGoSec
    p.jumpTimePenaltySec = cfg.jumpTimePenaltySec
    p.cutMinDurationDs = math.floor(cfg.cutMinDurationSec * 100 + 0.5)
    p.cutMinSpeedKmh = cfg.cutMinSpeedKmh
    p.cutCooldownSec = cfg.cutCooldownSec
    p.cutMaxBeforePenalty = cfg.cutMaxBeforePenalty
    p.cutRepeatEvery = cfg.cutRepeatEvery
    p.cutStopGoSec = cfg.cutStopGoSec
    p.cutSlowSec = cfg.cutSlowSec
    p.cutServeLaps = cfg.cutServeLaps
    p.cutEscStopGoSec = cfg.cutEscStopGoSec
    p.cutFinishTimeSec = cfg.cutFinishTimeSec
    p.cutTimePenaltySec = cfg.cutTimePenaltySec
    p.cutDisabledZones = utf8Trunc(cfg.cutDisabledZones or '', 47)
    p.safetyCarKey = utf8Trunc(cfg.safetyCarKey or 'safety', 23)
    p.aiPaceCode = G_AI.packCode(cfg)
    pcall(function() p.aiPaceModel = utf8Trunc(cfg.aiPaceModel or '', 47) end)
    local okSend, sent = pcall(sendCfgEvt, nil, true)
    if not okSend then
      outboxCfgDirty = false
      safeLog('config sync FFI error: ' .. tostring(sent))
    elseif sent then
      outboxCfgDirty = false
      lastSendAt = uiTime
      stats.sent = stats.sent + 1
      return
    end
  end
  if outboxAdminDirty and pendingAdminPacket and sendAdminEvt and accessAdminEvt then
    local p = accessAdminEvt()
    p.actionSeq = pendingAdminPacket.actionSeq
    p.targetSid = pendingAdminPacket.targetSid
    p.action = pendingAdminPacket.action
    p.param = pendingAdminPacket.param
    if sendAdminEvt(nil, false) then
      outboxAdminDirty = false
      lastSendAt = uiTime
      stats.sent = stats.sent + 1
      return
    end
  end
  if outboxStateDirty and sendStateEvt and accessStateEvt then
    local p = accessStateEvt()
    p.seq = S.seq
    p.tStart = S.tStart
    p.s0 = S.s0
    p.phase = S.phase
    p.reason = S.reason
    p.flags = S.flags
    p.n = #S.order
    for i = 0, ORDER_MAX - 1 do
      p.order[i] = S.order[i + 1] or NONE
    end
    if sendStateEvt(nil, true) then
      outboxStateDirty = false
      lastSendAt = uiTime
      stats.sent = stats.sent + 1
      return
    end
  end
  if outboxPenDirty and sendPenEvt and accessPenEvt then
    local me = ac.getCar(0)
    local sid = me and me.sessionID or 0
    local r = stewardRecords[sid]
    if r then
      local p = accessPenEvt()
      p.sessionId = sid
      p.cuts = r.cuts
      p.penKind = r.penKind
      p.penReason = r.penReason
      p.lapsLeft = r.lapsLeft
      p.holdSec = r.holdLeft
      p.timeAddedSec = r.timeAddedSec
      p.flags = (r.dq and 1 or 0) + (r.raceFinished and 4 or 0)
      p.raceTimeMs = r.raceTimeMs
      if sendPenEvt(nil, false) then
        outboxPenDirty = false
        lastSendAt = uiTime
        lastPenBroadcastAt = uiTime
        stats.sent = stats.sent + 1
      end
    end
  end
end

local function commitState(phase, reason, tStart, s0, flags, order)
  local me = ac.getCar(0)
  local mySid = me and me.sessionID or 0
  adoptState({
    seq = S.seq + 1,
    from = mySid,
    phase = phase,
    reason = reason,
    tStart = math.floor(tStart),
    s0 = s0,
    flags = flags or 0,
    order = order or {},
  })
  outboxStateDirty = true
  resync.n, resync.stateAt = 0, uiTime
end

-- Un message d'etat peut se perdre (sur un serveur AC d'origine, il passe par le chat).
-- Son auteur le renvoie quelques fois ; ceux qui l'ont deja recu ignorent le doublon.
resync.delays = { 1, 2, 4, 8, 15, 30 }
function resync.tick()
  local wait = resync.stateAt and resync.delays[resync.n + 1]
  if not wait or uiTime - resync.stateAt < wait then return end
  resync.n = resync.n + 1
  local me = ac.getCar(0)
  if me and S.seq > 0 and S.from == me.sessionID then outboxStateDirty = true end
end

local function broadcastCfg(newCfg)
  cfg = sanitizeCfg(newCfg)
  cutZones = parseCutZones(cfg.cutDisabledZones)
  cfgSeq = cfgSeq + 1
  outboxCfgDirty = true
  writeCfgToBridge(cfg)
end

local function sendAdminAction(action, targetSid, param)
  adminActionSeq = adminActionSeq + 1
  local tgt = tonumber(targetSid) or NONE
  local prm = math.floor(tonumber(param) or 0)
  pendingAdminPacket = { actionSeq = adminActionSeq, targetSid = tgt, action = action, param = prm }
  outboxAdminDirty = true
  -- Also apply locally immediately if it targets us or all
  executeAdminAction(action, tgt, prm)
end

-- ── Grid / Formation Actions ─────────────────────────────────────────────────
local function sortGridOrder(cars)
  local paceSid = nil
  if G_AI.active() then
    if G_AI.sessionId ~= nil and cars[G_AI.sessionId] then
      paceSid = G_AI.sessionId
    else
      local pc = G_AI.find(cars)
      if pc then paceSid = pc.sessionID end
    end
  end
  local list, all = {}, {}
  for _, c in pairs(cars) do
    if not c.isInPitlane and not c.isRetired then
      all[#all + 1] = c
      if paceSid == nil or c.sessionID ~= paceSid then
        list[#list + 1] = c
      end
    end
  end
  if #list == 0 then list = all end
  table.sort(list, function(a, b)
    local pa, pb = a.racePosition or 0, b.racePosition or 0
    if pa > 0 and pb > 0 and pa ~= pb then return pa < pb end
    return frac(0.5 - a.splinePosition) < frac(0.5 - b.splinePosition)
  end)
  local order, s0 = {}, 0
  for i = 1, math.min(#list, ORDER_MAX) do
    order[i] = list[i].sessionID
  end
  if list[1] then s0 = list[1].splinePosition end
  return order, s0
end

local function startFormation(reason)
  -- Jamais de formation hors course (sauf mode test everySession) : en qualif,
  -- elle afficherait le drapeau jaune sans limiteur.
  if not isRollingSessionActive() then return false end
  local cars = activeCars()
  local order, s0 = sortGridOrder(cars)
  if #order == 0 then return false end
  commitState(PHASE_FORMATION, reason or REASON_ADMIN, clock(), s0, 0, order)
  return true
end

local function callReady()
  if S.phase == PHASE_FORMATION or S.phase == PHASE_CAUTION then
    commitState(PHASE_READY, S.reason, S.tStart, S.s0, S.flags, S.order)
  end
end

local function triggerGreen(reason, why)
  if S.phase ~= PHASE_IDLE then
    safeLog(string.format('GREEN declenche par %s (t=%.1fs depuis feux)', tostring(why or 'admin/bouton'), (clock() - S.tStart) / 1000))
  end
  if S.phase == PHASE_IDLE then return end
  commitState(PHASE_GREEN, reason or REASON_NONE, clock(), S.s0, 0, S.order)
end

-- Vert automatique : chaque pilote le declenche lui-meme a l'instant ou le leader passe la
-- ligne, donc tous en meme temps, sans attendre le reseau. Seul le premier de la liste
-- l'annonce ; chez les autres le numero d'etat ne change pas, et son message reste accepte.
function resync.green(rank, why)
  -- Arrive en cours de formation, sa distance est une estimation : il attend l'annonce
  -- d'un autre pilote et ne decide que si personne ne l'a faite.
  if resync.late then
    resync.lateAt, resync.why = resync.lateAt or uiTime, why
    return
  end
  if rank == 0 then triggerGreen(REASON_NONE, why) return end
  safeLog('GREEN vu ici : ' .. why)
  local new = {}
  for k, v in pairs(S) do new[k] = v end
  new.phase, new.reason, new.tStart, new.flags = PHASE_GREEN, REASON_NONE, math.floor(clock()), 0
  adoptState(new)
  resync.localAt = uiTime
end

-- Le vert vu ici mais jamais annonce (premier de la liste arrive en retard ou fige) est
-- annonce par le suivant, pour que personne ne reste en formation.
function resync.relay(rank)
  if resync.localAt and uiTime - resync.localAt >= 0.3 + rank * 0.35 then
    resync.localAt = nil
    safeLog('GREEN relaye')
    commitState(PHASE_GREEN, REASON_NONE, S.tStart, S.s0, 0, S.order)
  elseif resync.lateAt and S.phase ~= PHASE_GREEN and uiTime - resync.lateAt >= 3 + rank * 0.35 then
    resync.lateAt = nil
    triggerGreen(REASON_NONE, 'arrive en cours de formation, ' .. tostring(resync.why))
  end
end

local function resetAll()
  S = freshState()
  resync.stateAt, resync.localAt, resync.late, resync.lateAt = nil, nil, nil, nil
  startWatch = {}
  standingWatch = {
    armed = false, anchorPos = nil, anchorSpline = 0,
    triggered = false, pendingApply = false, lightsOutAt = nil,
    rollingJumpT = 0, raceStarted = false,
  }
  carTrackDist = {}
  pen = {
    strikes = 0, last = {}, owed = false, driving = false, pitSeen = false, slowAt = -100, note = nil,
    cuts = 0, cutsSincePenalty = 0, hadCutPenalty = false, cutNoticeSeq = 0,
    active = nil, queue = {}, totalTimePenaltySec = 0, disqualified = false,
    jumpWarn = false, jumpQueuedRolling = false, servedFlashUntil = -10, cutWarnUntil = -10,
    raceElapsedMs = 0, raceStartClock = nil, finishedSynced = false,
  }
  cutTrack = { offTime = 0, lastCutAt = -100, countedThisOff = false }
  stewardRecords = {}
  designatedStewardSid = nil
  lastLapSeen = -1
  G_AI.reset()
  if lastOverrideFlag ~= 0 then
    lastOverrideFlag = 0
    pcall(function() physics.overrideRacingFlag(ac.FlagType.None) end)
  end
  local me = ac.getCar(0)
  if me then pcall(physics.forceUserThrottleFor, 0.001, me.gas) end
  localState.limiterActive = false
  localState.inAccelZone = false
  greeted = false
  autoFormationIdleSince = nil
end

local function onSessionReset()
  resetAll()
  if isAnySystemActive() then
    safeLog('session reset')
  end
end
pcall(ac.onSessionStart, onSessionReset)

-- ── Continuous Distance & Pace Tracking ──────────────────────────────────────
local function paceDistM()
  local t, v = math.max(0, (clock() - S.tStart) / 1000), cfg.paceKmh / 3.6
  -- Depart arrete aux feux : le pace car accelere (2,5 m/s2) jusqu'a paceKmh.
  -- Neutralisation ou formation lancee par l'admin : le peloton roule deja.
  if S.reason == REASON_LIGHTS or S.reason == REASON_AUTO then
    local tRamp = v / 2.5
    if t < tRamp then return 1.25 * t * t end
    return v * (t - tRamp / 2)
  end
  return t * v
end

local function paceSpline()
  return frac(S.s0 + paceDistM() / trackLen())
end

-- ── Pace Car IA (optionnel) ───────────────────────────────────────────────────
-- Le script ne peut pas creer de voiture : le serveur doit avoir une voiture de
-- pace car sur la grille (voiture IA du serveur, ou n'importe quelle voiture si
-- aiPaceMode = 'any'). Des qu'elle est designee, CSP prend le controle de sa
-- conduite via l'autopilote du jeu, et le script regle sa vitesse de consigne.
-- Le systeme de safety car humaine (safetyCarKey / paceKmh) n'est pas modifie.
--
-- Tout est regroupe dans une seule table : le script principal est deja au plus
-- pres de la limite Lua de 200 variables locales.

function G_AI.active()
  return cfg.aiPaceMode ~= 'off' and cfg.aiPaceMode ~= 'ghost'
end

-- ── Pace car fantome (aiPaceMode = 'ghost') ──────────────────────────────────
-- Le script dessine le modele 3D aiPaceModel (dossier content/cars du pilote) a
-- la position du pace car virtuel (paceSpline, vitesse paceKmh). Aucune voiture
-- en plus sur le serveur, aucune collision : chaque pilote doit avoir installe
-- ce modele. Sans modele trouve, la fleche PACE reste seule.
G_AI.ghost = { model = nil, node = nil, failed = false, visible = false }

function G_AI.ghostFiles(model)
  local files, seen = {}, {}
  local function add(name)
    if type(name) == 'string' and name ~= '' and not seen[name:lower()] then
      seen[name:lower()] = true
      files[#files + 1] = name
    end
  end
  -- 1. Fichier principal indique par le site (lu dans son dossier content/cars).
  local served = G_ST and G_ST.served and G_ST.served() or nil
  if served and type(served.paceKn5) == 'string' and tostring(served.paceModel or ''):lower() == model:lower() then
    add(served.paceKn5)
  end
  -- 2. Fichiers .kn5 du dossier, si CSP permet de le lister (LOD exclus).
  pcall(function()
    local dir = ac.getFolder(ac.FolderID.ContentCars) .. '/' .. model
    for _, name in ipairs(io.scanDir(dir, '*.kn5') or {}) do
      if not name:lower():find('lod', 1, true) then add(name) end
    end
  end)
  -- 3. Noms habituels : <modele>.kn5, puis sans le prefixe ks_.
  add(model .. '.kn5')
  add((model:gsub('^ks_', '')) .. '.kn5')
  return files
end

function G_AI.ghostLoad(model)
  local g = G_AI.ghost
  if g.node then pcall(function() g.node:dispose() end) end
  g.node, g.model, g.failed, g.visible = nil, model, false, false
  local okRoot, root = pcall(ac.findNodes, 'carsRoot:yes')
  if not okRoot or not root then g.failed = true return end
  local okHolder, holder = pcall(function() return root:createBoundingSphereNode('gdspGhostPace', 3) end)
  if not okHolder or not holder then holder = root end
  local base = ac.getFolder(ac.FolderID.ContentCars) .. '/' .. model .. '/'
  for _, file in ipairs(G_AI.ghostFiles(model)) do
    for _, path in ipairs({ base .. file, 'content/cars/' .. model .. '/' .. file }) do
      local ok, node = pcall(function() return holder:loadKN5(path) end)
      if ok and node then
        g.node = holder ~= root and holder or node
        safeLog('pace car fantome : ' .. path)
        return
      end
    end
  end
  g.failed = true
  safeLog('pace car fantome : modele introuvable (' .. model .. '), fleche seule')
end

-- Point de la piste sous p et sa normale. La hauteur donnee par
-- trackCoordinateToWorld passe au-dessus du bitume : la voiture flottait.
-- raycastTrack est permis aux scripts en ligne ; sans impact, p est garde.
function G_AI.ground(p)
  local hit, up = vec3(0, 0, 0), vec3(0, 1, 0)
  local ok, d = pcall(physics.raycastTrack, p + vec3(0, 2, 0), vec3(0, -1, 0), 12, hit, up)
  if ok and type(d) == 'number' and d >= 0 then return hit, up end
  return p, vec3(0, 1, 0)
end

-- Appele a chaque image (draw3D). Retourne true si le fantome est affiche.
function G_AI.ghostDraw(show, s, at, ahead)
  local g = G_AI.ghost
  local model = tostring(cfg.aiPaceModel or ''):gsub('[^%w%._%-]', '')
  if not show or cfg.aiPaceMode ~= 'ghost' or model == '' then
    if g.node and g.visible then pcall(function() g.node:setVisible(false) end) g.visible = false end
    return false
  end
  if g.model ~= model then G_AI.ghostLoad(model) end
  if g.failed or not g.node then return false end
  local ok = pcall(function()
    local len = trackLen()
    local p, up = G_AI.ground(at or ac.trackCoordinateToWorld(vec3(0, 0, s)))
    local pAhead = G_AI.ground(ahead or ac.trackCoordinateToWorld(vec3(0, 0, frac(s + 4 / len))))
    local dir = (pAhead - p):normalize()
    g.node:setPosition(p)
    g.node:setOrientation(dir, up)
    if not g.visible then g.node:setVisible(true) g.visible = true end
  end)
  return ok
end

-- ── Rentree au stand du fantome ───────────────────────────────────────────────
-- Trace fourni par le site (pitPath : debut de la voie des stands, pitAt : endroit
-- du tour ou elle quitte la piste). Lu une seule fois.
function G_AI.pitPath()
  local g = G_AI.ghost
  if g.path == nil then
    g.path = false
    local served = G_ST and G_ST.served and G_ST.served() or nil
    if served and type(served.pitPath) == 'string' and tonumber(served.pitAt) then
      local pts, d = {}, 0
      for x, y, z in served.pitPath:gmatch('([^,;]+),([^,;]+),([^,;]+)') do
        x, y, z = tonumber(x), tonumber(y), tonumber(z)
        if x and y and z then
          local q = pts[#pts]
          if q then d = d + math.sqrt((x - q.x) ^ 2 + (z - q.z) ^ 2) end
          pts[#pts + 1] = { x = x, y = y, z = z, d = d }
        end
      end
      if #pts >= 3 then g.path = { pts = pts, len = d, at = tonumber(served.pitAt) } end
    end
  end
  return g.path or nil
end

function G_AI.pitPoint(path, d)
  local pts = path.pts
  for i = 2, #pts do
    local a, b = pts[i - 1], pts[i]
    if d <= b.d or i == #pts then
      local k = b.d > a.d and (d - a.d) / (b.d - a.d) or 0
      return vec3(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k)
    end
  end
end

-- Distance (m depuis s0) a laquelle le leader doit recevoir le vert.
function G_AI.greenDist()
  local len = trackLen()
  if cfg.startLength ~= 'full' then return computeTargetDistanceM(S.s0, cfg, len) end
  -- Pole juste apres la ligne : le tour fait un peu moins qu'un tour complet, il compte.
  local d = frac(1 - S.s0) * len
  while d < (cfg.formationLaps - 0.15) * len do d = d + len end
  return d
end

-- Instant (horloge de seance) ou le fantome quitte la piste, le meme chez tous
-- les pilotes : dernier passage a l'entree des stands avant la ligne du vert.
-- Sans trace utilisable, il s'efface 100 m avant cette ligne.
function G_AI.pitTime()
  local len, lead, green = trackLen(), cfg.aiPaceLeadM, G_AI.greenDist()
  local path, x = G_AI.pitPath(), nil
  if path then
    x = frac(path.at - S.s0) * len
    while x + len <= green do x = x + len end
    if x < lead or x > green or green - x > len * 0.5 then x, path = nil, nil end
  end
  local d = math.max(0, (x or (green - 100)) - lead)
  local v, t = cfg.paceKmh / 3.6, nil
  if S.reason == REASON_LIGHTS or S.reason == REASON_AUTO then
    local tRamp = v / 2.5
    t = d < v * tRamp / 2 and math.sqrt(d / 1.25) or d / v + tRamp / 2
  else
    t = d / v
  end
  return S.tStart + t * 1000, path
end

-- Retourne true tant que la rentree au stand remplace le pace car en piste.
function G_AI.ghostPit()
  local g = G_AI.ghost
  local forming = (S.phase == PHASE_FORMATION or S.phase == PHASE_READY) and S.reason ~= REASON_CAUTION
  if cfg.aiPaceMode ~= 'ghost' or cfg.aiPaceInLap ~= 1 or not (forming or S.phase == PHASE_GREEN) then
    g.pitIn, g.pitKey = nil, nil
    return false
  end
  if forming then
    if g.pitKey ~= S.tStart then g.pitIn, g.pitKey = nil, S.tStart end
    if not g.pitIn then
      local at, path = G_AI.pitTime()
      if clock() < at then return false end
      g.pitIn = { t = at, path = path }
      safeLog('pace car fantome : ' .. (path and 'rentre au stand' or 's\'efface avant la ligne (pas de trace des stands)'))
    end
  end
  local pit = g.pitIn
  if not pit then return false end
  local t = (clock() - pit.t) / 1000
  if t < 0 then g.pitIn = nil return false end
  local path = pit.path
  -- Freine de paceKmh a 60 km/h (4 m/s2), puis roule jusqu'au milieu des stands.
  local v0 = cfg.paceKmh / 3.6
  local v1 = math.min(v0, 60 / 3.6)
  local tb = (v0 - v1) / 4
  local d = t < tb and (v0 * t - 2 * t * t) or (v0 * tb - 2 * tb * tb + v1 * (t - tb))
  if not path or d >= path.len then
    G_AI.ghostDraw(false)
    return true
  end
  local len = trackLen()
  local function pos(x)
    local p = G_AI.pitPoint(path, x)
    -- Les 40 premiers metres : passage en douceur de la ligne de piste a celle des stands.
    if x < 40 then
      local k = x / 40
      k = k * k * (3 - 2 * k)
      local q = ac.trackCoordinateToWorld(vec3(0, 0, frac(path.at + x / len)))
      p = vec3(q.x + (p.x - q.x) * k, q.y + (p.y - q.y) * k, q.z + (p.z - q.z) * k)
    end
    return p
  end
  local a = math.min(d, path.len - 4)
  G_AI.ghostDraw(true, nil, pos(a), pos(a + 4))
  return true
end

-- La voiture de pace car doit rester hors du classement du depart lance.
function G_AI.isOurCar(id)
  return id ~= nil and G_AI.sessionId ~= nil and id == G_AI.sessionId
end

function G_AI.find(cars)
  local q = tostring(cfg.aiPaceName or ''):lower():gsub('^%s+', ''):gsub('%s+$', '')
  -- Modele attendu (entry_list MODEL=) : evite de piloter une voiture de pilote
  -- qui porterait par hasard le meme nom.
  local wantModel = tostring(cfg.aiPaceModel or ''):lower():gsub('%s+$', '')
  if q == '' and wantModel == '' then return nil end
  local firstMatch = nil
  for _, c in pairs(cars) do
    local dn = tostring(ac.getDriverName(c.index) or ''):lower()
    local cid = safeCarId(c):lower()
    local modelOk = wantModel == '' or cid == wantModel or cid:find(wantModel, 1, true) ~= nil
    if not modelOk then
      -- repli : certaines versions exposent le modele via le nom de voiture
      local cname = ''
      pcall(function() cname = tostring(ac.getCarName and ac.getCarName(c.index) or ''):lower() end)
      modelOk = cname:find(wantModel, 1, true) ~= nil
    end
    if not modelOk then dn = '' ; cid = '' end
    if (q == '' or dn:find(q, 1, true) or cid:find(q, 1, true)) then
      -- une voiture IA du serveur (ou avec un level IA) : la plus logique a piloter
      if c.isAIControlled or (tonumber(c.aiLevel) or 0) > 0 then
        return c
      end
      if not firstMatch then firstMatch = c end
    end
  end
  return firstMatch
end

-- Applique l'autopilote et la vitesse de consigne a la voiture de pace car.
-- Le script ne peut piloter de facon fiable QUE la voiture locale (index 0).
-- physics.setCarAutopilot() n'accepte pas d'index de voiture : l'appeler pour
-- une autre voiture mettrait en autopilote la voiture du joueur, ce qui est
-- dangereux en course. On ne prend donc le controle que si la pace car EST
-- notre voiture locale.
function G_AI.isLocalCar(car)
  local me = ac.getCar(0)
  return car ~= nil and me ~= nil and car.index == me.index
end

-- Peut-on prendre le controle pour cette voiture ?
function G_AI.canDrive(car)
  if not car then return false, 'aucune voiture' end
  if cfg.aiPaceDriver ~= 'remote' and not G_AI.isLocalCar(car) then
    return false, 'pas la voiture locale'
  end
  return true
end

function G_AI.drive(car, kmh)
  if not car then return false end
  if cfg.aiPaceDryRun == 1 then return false end

  -- Cas 1 : la voiture est deja conduite par l'IA du jeu (place AI=fixed sur un
  -- serveur qui gere les IA, ou voiture IA de la grille). L'IA roule deja : on
  -- ne prend AUCUN controle, on bride seulement la vitesse. Tous ces appels
  -- prennent un index de voiture, donc ils ne peuvent pas toucher une autre
  -- voiture, meme lancee depuis un client qui ne conduit pas la pace car.
  local isAi = car.isAIControlled or (tonumber(car.aiLevel) or 0) > 0
  if isAi then
    local staleAi = not G_AI.lastApplyAt or (uiTime - G_AI.lastApplyAt) >= 1.0
    if G_AI.mode == 'ai' and G_AI.topKmh == kmh and not staleAi then return true end
    local okAi = pcall(function()
      physics.setAITopSpeed(car.index, kmh)
      physics.setAIThrottleLimit(car.index, 1.0)
      physics.setAIAggression(car.index, 0.5)
    end)
    if okAi then
      if G_AI.mode ~= 'ai' then
        G_AI.mode = 'ai'
        safeLog(string.format('pace car IA : voiture IA %d bridee a %d km/h, aucun autopilote force', car.index, kmh))
      end
      G_AI.topKmh = kmh
      G_AI.lastApplyAt = uiTime
    end
    return okAi
  end

  -- Cas 2 : voiture de joueur. physics.setCarAutopilot() n'a pas d'index : on ne
  -- peut piloter que notre propre voiture, sinon on mettrait en autopilote la
  -- voiture du joueur. On refuse donc tout le reste.
  local can, why = G_AI.canDrive(car)
  if not can then
    if not G_AI.warned then
      G_AI.warned = true
      safeLog(string.format('pace car IA : pilotage du client non applique (%s) — voiture %d, joueur %d',
        why, car.index, (ac.getCar(0) and ac.getCar(0).index) or -1))
    end
    return false
  end
  -- Rafraichissement periodique : si CSP relache l'autopilote (reset, sortie de
  -- piste, rechargement de la voiture), on le reprend sans attendre un changement.
  local stale = not G_AI.lastApplyAt or (uiTime - G_AI.lastApplyAt) >= 1.0
  if G_AI.mode == 'drive' and G_AI.topKmh == kmh and not stale then return true end
  local ok = pcall(function()
    physics.setCarAutopilot(true, false)
    physics.setAITopSpeed(car.index, kmh)
    physics.setAIThrottleLimit(car.index, 1.0)
    physics.setAIAggression(car.index, 0.5)
  end)
  if ok then
    G_AI.mode = 'drive'
    G_AI.topKmh = kmh
    G_AI.lastApplyAt = uiTime
  end
  return ok
end

-- Rend la main : la voiture de pace car repasse en pilotage normal.
function G_AI.release(car)
  if G_AI.mode ~= 'drive' and G_AI.mode ~= 'ai' then return end
  -- Voiture de reference pour l'appel sans index : la notre si connue, sinon la
  -- voiture du joueur (dont on restaure ainsi l'autopilote a l'etat normal).
  local ref = car or (G_AI.carIndex and ac.getCar(G_AI.carIndex)) or ac.getCar(0)
  if G_AI.mode == 'drive' then
    pcall(function()
      physics.setCarAutopilot(false, true)
      if ref then physics.setAIPitStopRequest(ref.index, false) end
    end)
  elseif G_AI.mode == 'ai' and ref then
    pcall(function()
      physics.setAITopSpeed(ref.index, 300)
      physics.setAIPitStopRequest(ref.index, false)
    end)
  end
  G_AI.mode = 'released'
  G_AI.topKmh = nil
end

function G_AI.reset()
  if G_AI.mode == 'drive' or G_AI.mode == 'ai' then G_AI.release(nil) end
  G_AI.carIndex, G_AI.sessionId, G_AI.announced = nil, nil, false
  G_AI.mode, G_AI.topKmh = nil, nil
  G_AI.sentInLap, G_AI.gaveUp, G_AI.lastGapM = false, false, nil
  G_AI.lastApplyAt = nil
  G_AI.warned = false
end

-- Depart lance (startLength = full) :
--   1) 3/4 de tour a cfg.fastKmh, 2) cfg.slowKmh jusqu'au regroupement du groupe,
--   3) drapeau vert au passage de la ligne par le leader apres formationLaps passages,
--      meme si des pilotes n'ont pas recolle au groupe.
-- (table unique : limite Lua de 200 variables locales au niveau principal)
local RS = {
  BUNCH_TIMEOUT_MS = 90000,  -- repli : passe en attente si le regroupement tarde
  stage = { tStart = nil, stage = 'fast', slowT = nil },
}

-- Leader = premier de la grille encore devant. S'il a decroche (au moins la moitie des
-- autres 25 m devant lui), le suivant prend sa place, sinon le vert l'attendrait. Il ne la
-- retrouve qu'une fois revenu a hauteur du premier.
local function activeLeader(cars)
  local first, firstId = nil, nil
  for _, id in ipairs(S.order) do
    local c = cars[id]
    local lost = carTrackDist[id] and carTrackDist[id].lost
    if c and not lost and not c.isInPitlane and not c.isRetired and not G_AI.isOurCar(id) then
      if not first then first, firstId = c, id end
      local tr, others, ahead, near = carTrackDist[id], 0, 0, 0
      for oid, o in pairs(cars) do
        local ot = carTrackDist[oid]
        if tr and ot and oid ~= id and not o.isInPitlane and not o.isRetired and not G_AI.isOurCar(oid) then
          others = others + 1
          if ot.distM - tr.distM >= 25 then ahead = ahead + 1 end
          if ot.distM - tr.distM > 8 then near = near + 1 end
        end
      end
      if tr then
        if near == 0 then tr.fell = nil elseif ahead * 2 >= others then tr.fell = true end
      end
      if not (tr and tr.fell) then return c, id end
    end
  end
  return first, firstId
end

-- Distance (m depuis s0) d'une voiture vue pour la premiere fois. En cours de formation,
-- elle est placee par rapport au leader, sinon elle serait comptee un tour derriere.
function resync.firstDist(c, cars, len)
  local lead, leadId = activeLeader(cars)
  local ref = leadId and leadId ~= c.sessionID and carTrackDist[leadId]
  if ref and clock() - S.tStart > 10000 then
    return ref.distM + wrapSigned(c.splinePosition - ref.lastS) * len
  end
  local d = wrapSigned(c.splinePosition - S.s0) * len
  -- Script lance en pleine formation : le tour en cours est estime a l'allure du pace car.
  if resync.late then d = d + math.floor((paceDistM() - d) / len + 0.5) * len end
  return d
end

local function updateCarDistances(cars)
  local len = trackLen()
  if next(carTrackDist) == nil and clock() - S.tStart > 10000 then
    resync.late = true
    local c, id = activeLeader(cars)
    if c then
      carTrackDist[id] = { lastS = c.splinePosition, distM = resync.firstDist(c, cars, len), cross = 0, crossT = S.tStart, crossedNow = false }
    end
  end
  for id, c in pairs(cars) do
    local tr = carTrackDist[id]
    if not tr then
      carTrackDist[id] = { lastS = c.splinePosition, distM = resync.firstDist(c, cars, len), cross = 0, crossT = S.tStart, crossedNow = false }
    else
      -- nouvelle formation : distance re-ancree sur la grille (sinon le tour precedent comptait deja)
      if tr.crossT ~= S.tStart then
        tr.crossT = S.tStart; tr.cross = 0
        tr.distM = wrapSigned(c.splinePosition - S.s0) * len
      end
      tr.crossedNow = false
      local prevS = tr.lastS
      local ds = wrapSigned(c.splinePosition - tr.lastS) * len
      tr.distM = tr.distM + ds
      -- passage de ligne vers l'avant : la position repasse de ~1 a ~0
      if prevS > 0.75 and c.splinePosition < 0.25 then
        tr.cross = tr.cross + 1
        tr.crossedNow = true
      end
      tr.lastS = c.splinePosition
    end
  end
end

-- Vitesse de consigne du pace car IA.
-- aiPaceFollow = 1 : le pace car prend la vitesse REELLE du leader du peloton
-- (celle que les pilotes roulent pendant la formation) ; aiPaceKmh ne sert alors
-- que de plafond de securite. aiPaceFollow = 0 : vitesse fixe.
function G_AI.targetKmh(cars, car)
  local lead = activeLeader(cars)
  local leadKmh = (lead and not G_AI.isOurCar(lead.sessionID)) and (tonumber(lead.speedKmh) or 0) or nil
  local cap = cfg.aiPaceKmh
  if cfg.aiPaceFollow ~= 1 then return cap, false end
  if not leadKmh or leadKmh < 5 then
    -- peloton encore arrete : le pace car garde une allure de formation douce
    return math.min(cap, 40), true
  end
  -- on suit le peloton sans jamais depasser le plafond choisi dans Race Control
  return math.min(cap, math.max(25, leadKmh + 6)), true
end

-- Distance (m) entre le pace car IA et la voiture de tete du peloton.
function G_AI.gapToLeader(cars, car)
  if not car then return 0 end
  local leadCar, leadId = activeLeader(cars)
  if not leadCar or G_AI.isOurCar(leadId) then return 0 end
  local tr = carTrackDist[leadId]
  local leadD = tr and tr.distM or 0
  local myD = carTrackDist[car.sessionID] and carTrackDist[car.sessionID].distM or leadD
  return myD - leadD
end

-- Place la voiture de pace car devant la tete de peloton (utilise si elle est
-- restee sur la grille : au depart lance, le pace car doit etre devant).
-- Retourne true si le placement a pu etre applique.
function G_AI.placeAhead(cars, car)
  if not car then return false end
  local leadCar = activeLeader(cars)
  if not leadCar or G_AI.isOurCar(leadCar.sessionID) then return false end
  local len = trackLen()
  local targetS = frac(leadCar.splinePosition + math.max(10, cfg.aiPaceLeadM) / len)
  local ok, pos, dir = pcall(function()
    local p = ac.trackCoordinateToWorld(vec3(0, 0, targetS))
    local pAhead = ac.trackCoordinateToWorld(vec3(0, 0, frac(targetS + 5 / len)))
    return p, (pAhead - p):normalize()
  end)
  if not ok or not pos or not dir then return false end
  return pcall(physics.setCarPosition, car.index, pos, dir)
end

-- ── Controle du pace car IA ──────────────────────────────────────────────────
-- Cycle : grille -> roulage (vitesse de consigne) -> rentre aux stands apres le vert.
-- Ne fait rien tant qu'aucune voiture ne correspond a aiPaceName.
function G_AI.update(cars)
  if not G_AI.active() or not isRollingSessionActive() then
    if G_AI.mode == 'drive' or G_AI.mode == 'ai' then G_AI.release(G_AI.sessionId and cars[G_AI.sessionId] or nil) end
    return
  end

  if S.phase == PHASE_GREEN then
    -- Vert donne : le pace car doit s'ecarter du chemin (autopilote local OU voiture IA AI=fixed).
    local car = G_AI.sessionId and cars[G_AI.sessionId] or nil
    if (G_AI.mode == 'drive' or G_AI.mode == 'ai') and car then
      local releaseKmh = math.max(cfg.fastKmh, 220)
      if cfg.aiPaceInLap == 1 and not G_AI.sentInLap then
        G_AI.sentInLap = true
        pcall(physics.setAIPitStopRequest, car.index, true)
        pcall(physics.setAITopSpeed, car.index, releaseKmh)
        pcall(function() physics.setAIThrottleLimit(car.index, 1.0) end)
        safeLog('pace car IA : rentre aux stands')
      elseif cfg.aiPaceInLap == 0 and not G_AI.sentInLap then
        -- Reste en piste mais laisse filer le peloton (et rend la main si voiture joueur).
        G_AI.sentInLap = true
        pcall(physics.setAITopSpeed, car.index, releaseKmh)
        if G_AI.mode == 'drive' then G_AI.release(car) end
      elseif G_AI.mode == 'drive' and (car.isInPitlane or car.isInPit) then
        G_AI.release(car)
      end
    end
    return
  end

  local car = G_AI.find(cars)
  if not car then
    if not G_AI.gaveUp and uiTime > 1.0 then
      G_AI.gaveUp = true
      safeLog(string.format("pace car IA : aucune voiture ne correspond a '%s' (mode %s), pilotage IA inactif",
        tostring(cfg.aiPaceName), tostring(cfg.aiPaceMode)))
    end
    return
  end

  if G_AI.sessionId ~= car.sessionID then
    G_AI.sessionId, G_AI.carIndex = car.sessionID, car.index
    G_AI.sentInLap, G_AI.mode, G_AI.topKmh = false, nil, nil
    local meIdx = (ac.getCar(0) and ac.getCar(0).index) or -1
    local role
    if cfg.aiPaceDryRun == 1 then role = 'DRY-RUN, aucun controle applique'
    elseif G_AI.isLocalCar(car) then role = 'pilote par ce client (voiture locale)'
    else role = string.format('voiture distante (%d), pilotage delegue au client qui la conduit', car.index) end
    safeLog(string.format('pace car IA designe : %s (index %d, session %d, joueur local %d) — %s',
      tostring(ac.getDriverName(car.index)), car.index, car.sessionID, meIdx, role))
    if not G_AI.announced then
      G_AI.announced = true
      pcall(ac.setMessage, 'PACE CAR IA', 'Pilotage automatique de ' .. tostring(cfg.aiPaceName), 'info', 5)
    end
  end

  -- Phase de grille : le pace car IA attend sagement le top depart.
  if S.phase == PHASE_IDLE then
    if G_AI.mode == 'drive' or G_AI.mode == 'ai' then G_AI.release(car) end
    return
  end

  -- Formation / READY / CAUTION : le pace car roule devant le peloton.
  local kmh, following = G_AI.targetKmh(cars, car)
  G_AI.following = following
  local gap = G_AI.gapToLeader(cars, car)
  if gap < math.max(12, cfg.aiPaceLeadM * 0.5) then
    -- trop pres : le pace car accelere legerement pour recreuser l'ecart
    kmh = math.min(cfg.aiPaceKmh + 12, kmh + 10)
  end
  if not G_AI.drive(car, math.floor(kmh + 0.5)) then
    G_AI.mode = nil
  end
  G_AI.lastGapM = gap
end

-- Palier courant du depart lance : 'fast' -> 'slow' -> 'wait'
local function fullFormationStage(cars)
  if RS.stage.tStart ~= S.tStart then
    RS.stage.tStart = S.tStart; RS.stage.stage = 'grid'; RS.stage.slowT = nil
  end
  -- grille : aucune limite tant que les feux ne sont pas eteints (ou que les voitures ne partent pas)
  if RS.stage.stage == 'grid' then
    local tts = sim.timeToSessionStart
    local moving = false
    for _, c in pairs(cars) do
      if c.speedKmh > 15 then moving = true; break end
    end
    if (tts and tts <= 0) or moving then
      RS.stage.stage = 'fast'
      safeLog('depart lance : feux eteints, limite ' .. tostring(cfg.fastKmh) .. ' km/h sur ' .. tostring(cfg.fastPct) .. '% du tour')
    end
  end
  if RS.stage.stage == 'fast' then
    local _, leadId = activeLeader(cars)
    local lt = leadId and carTrackDist[leadId]
    if lt and lt.distM >= (cfg.fastPct / 100) * trackLen() then
      RS.stage.stage = 'slow'; RS.stage.slowT = clock()
      safeLog('depart lance : limite ' .. tostring(cfg.slowKmh) .. ' km/h jusqu\'au regroupement')
    end
  end
  if RS.stage.stage == 'slow' then
    -- Ecarts en piste, sans compter les tours : une voiture partie des stands et
    -- revenue dans le groupe ne doit pas retarder le vert.
    local minD, maxD, n = nil, nil, 0
    local lead = activeLeader(cars)
    for id, c in pairs(cars) do
      if lead and not c.isInPitlane and not c.isRetired and not G_AI.isOurCar(id) then
        local d = wrapSigned(c.splinePosition - lead.splinePosition) * trackLen()
        n = n + 1
        if not minD or d < minD then minD = d end
        if not maxD or d > maxD then maxD = d end
      end
    end
    local bunched = n >= 1 and (maxD - minD) <= cfg.bunchM
    local timedOut = RS.stage.slowT and (clock() - RS.stage.slowT) >= RS.BUNCH_TIMEOUT_MS
    if bunched or timedOut then
      RS.stage.stage = 'wait'
      safeLog('depart lance : ' .. (bunched and 'groupe regroupe' or 'delai de regroupement depasse') .. ', vert au passage de ligne (' .. tostring(cfg.formationLaps) .. ' tour(s))')
    end
  end
  return RS.stage.stage
end


local function due(key, rank)
  if pend.key ~= key or pend.seq ~= S.seq or uiTime - pend.last > 0.5 then
    pend = { key = key, seq = S.seq, at = uiTime }
  end
  pend.last = uiTime
  return uiTime - pend.at >= rank * 0.35
end

-- ── Lateral Offset Helper ────────────────────────────────────────────────────
local function computeLateralNorm(c)
  local ok, val = pcall(function()
    local s = c.splinePosition
    local center = ac.trackCoordinateToWorld(vec3(0, 0, s))
    local rightEdge = ac.trackCoordinateToWorld(vec3(1, 0, s))
    local leftEdge = ac.trackCoordinateToWorld(vec3(-1, 0, s))
    local span = rightEdge - leftEdge
    local halfW = span:length() * 0.5
    if halfW < 1 then return 0 end
    local rightDir = span:normalize()
    local rel = c.position - center
    return clamp(rel:dot(rightDir) / halfW, -1.5, 1.5)
  end)
  return ok and val or 0
end

-- ── Place perdue en formation ────────────────────────────────────────────────
-- Un pilote double juste apres un incident (sortie, tete-a-queue, arret, stands, loin
-- derriere au ralenti) perd sa place jusqu'au vert. Double sans incident, il la garde :
-- la faute est a celui qui l'a double. Chaque client fait le meme calcul pour tous.
function G_AI.inTrouble(c, id, cars)
  if c.isInPitlane or c.isInPit then return true end
  if (tonumber(c.wheelsOutside) or 0) >= 3 or math.abs(computeLateralNorm(c)) > 1.1 then return true end
  local okY, spun = pcall(function()
    -- Nez a plus de 60 degres de la trajectoire.
    local v, l = c.velocity, c.look
    local speed = math.sqrt(v.x * v.x + v.z * v.z)
    return speed > 3 and (v.x * l.x + v.z * l.z) / speed < 0.5
  end)
  if okY and spun then return true end
  if c.speedKmh >= cfg.paceKmh * 0.6 then return false end
  -- Au ralenti : normal si les voitures proches ralentissent aussi (epingle, accordeon).
  local tr, fastest, gapAhead = carTrackDist[id], 0, nil
  for oid, o in pairs(cars) do
    local ot = carTrackDist[oid]
    if ot and oid ~= id and not o.isInPitlane and not o.isRetired and not G_AI.isOurCar(oid) then
      local d = ot.distM - tr.distM
      if math.abs(d) < 60 and o.speedKmh > fastest then fastest = o.speedKmh end
      if d > 0 and (not gapAhead or d < gapAhead) then gapAhead = d end
    end
  end
  return (c.speedKmh < 30 and fastest > c.speedKmh + 25) or (gapAhead ~= nil and gapAhead > 60)
end

function G_AI.updatePlaces(cars)
  if S.phase == PHASE_CAUTION or RS.stage.stage == 'grid' and cfg.startLength == 'full' then return end
  if uiTime - (G_AI.placesAt or -1) < 0.1 and uiTime >= (G_AI.placesAt or 0) then return end
  G_AI.placesAt = uiTime
  local me = ac.getCar(0)
  for i, id in ipairs(S.order) do
    local c, tr = cars[id], carTrackDist[id]
    if c and tr and not tr.lost and not G_AI.isOurCar(id) then
      if G_AI.inTrouble(c, id, cars) then tr.troubleAt = uiTime end
      -- Script arrive en cours de formation : l'incident a pu avoir lieu avant.
      if resync.late or (tr.troubleAt and uiTime - tr.troubleAt < 8) then
        for j = i + 1, #S.order do
          local o, ot = cars[S.order[j]], carTrackDist[S.order[j]]
          if o and ot and not ot.lost and not o.isInPitlane and not o.isRetired and ot.distM - tr.distM > 8 then
            tr.lost = true
            safeLog(string.format('place perdue : voiture %d doublee par la voiture %d apres un incident', id, S.order[j]))
            if me and me.sessionID == id then
              pcall(ac.setMessage, 'PLACE PERDUE', 'Rejoignez le fond du peloton, sans doubler jusqu\'au vert', 'illegal', 6)
            end
            break
          end
        end
      end
    end
  end
end

-- Voiture du peloton la plus proche devant moi quand j'ai perdu ma place, et faute si je
-- redouble quelqu'un qui etait passe devant. behind = il reste du monde a laisser passer.
function G_AI.backOfPack(cars, me)
  local mine = carTrackDist[me.sessionID]
  local ahead, aheadId, best, passed, behind = nil, -1, nil, false, false
  mine.wasAhead = mine.wasAhead or {}
  for id, c in pairs(cars) do
    local tr = carTrackDist[id]
    if tr and id ~= me.sessionID and not tr.lost and not c.isInPitlane and not c.isRetired and not G_AI.isOurCar(id) then
      local d = tr.distM - mine.distM
      if d > 2.5 then mine.wasAhead[id] = true end
      if d > 0 and (not best or d < best) then ahead, aheadId, best = c, id, d end
      if d < -2.5 and mine.wasAhead[id] and not G_AI.inTrouble(c, id, cars) then passed = true end
      if d < 0 and d > -300 then behind = true end
    end
  end
  return ahead, aheadId, passed, behind
end

-- ── Formation Penalties (Rolling Start Infraction Ladder) ──────────────────────
local function applyPenaltyStrike(why, weight)
  if cfg.penaltyMode == 'off' then return end
  if uiTime - (pen.last[why] or -100) < 8 then return end
  pen.last[why] = uiTime
  pen.strikes = pen.strikes + weight

  local title = 'AVERTISSEMENT / WARNING'
  if cfg.penaltyMode == 'slow' or (cfg.penaltyMode == 'drive' and pen.strikes == 2) then
    if pen.strikes >= 2 then
      if uiTime - (pen.slowAt or -100) < cfg.slowSec + 2 then
        title = 'GAS CUT ACTIVE'
      else
        local applied = pcall(function() physics.forceUserThrottleFor(cfg.slowSec, 0) end)
        title = applied and ('COUPURE GAZ ' .. cfg.slowSec .. 's') or 'GAS CUT (SIMULATED)'
        pen.slowAt = uiTime
      end
    end
  elseif cfg.penaltyMode == 'drive' and pen.strikes >= 3 and not pen.owed and not pen.driving and not pen.active then
    pen.owed = true
    title = 'DRIVE-THROUGH APRES GREEN'
  end

  pen.note = { title = title, why = why, untilT = uiTime + 5 }
  pcall(ac.setMessage, title, why, 'illegal', 5)
  safeLog(string.format('%s - %s (strikes=%d)', title, why, pen.strikes))
end

local function issueJumpStartPenalty(why)
  assignStewardPenalty(
    cfg.jumpPenaltyType,
    PEN_REASON_JUMP,
    cfg.jumpServeLaps,
    cfg.jumpStopGoSec,
    cfg.jumpEscPenalty,
    cfg.jumpEscStopGoSec,
    cfg.cutFinishTimeSec, -- non purgee a l'arrivee : meme regle pour toutes les penalites
    cfg.jumpTimePenaltySec,
    why
  )
end

-- ── Active Pit Penalty Serving + Escalation + Finish Conversion ──────────────
local function updateActiveStewardPenalty(me, dt)
  -- Track race clock once lights go out or green flag drops
  if isRaceOrTestSession() then
    local tts = sim and sim.timeToSessionStart
    if not pen.raceStartClock and ((cfg.enabled == 1 and S.phase == PHASE_GREEN) or (cfg.enabled == 0 and ((tts or -1) <= 0))) then
      pen.raceStartClock = clock()
    end
    if pen.raceStartClock and not me.isRaceFinished then
      pen.raceElapsedMs = math.max(0, math.floor(clock() - pen.raceStartClock))
    end
  end

  -- Apply deferred rolling-start formation drive-through after Green
  if pen.owed and S.phase == PHASE_GREEN and clock() - S.tStart >= 1500 then
    pen.owed = false
    assignStewardPenalty('drive_through', PEN_REASON_FORMATION, cfg.driveLaps, 0, cfg.cutEscPenalty, cfg.cutEscStopGoSec, cfg.cutFinishTimeSec, cfg.cutTimePenaltySec, 'Infractions pendant la formation')
  end

  -- Apply deferred rolling jump-start penalty after Green
  if pen.jumpQueuedRolling and S.phase == PHASE_GREEN and clock() - S.tStart >= 800 then
    pen.jumpQueuedRolling = false
    issueJumpStartPenalty('Depart anticipe avant Green Flag')
  end

  -- Apply deferred standing jump-start penalty once lights are out
  if standingWatch.pendingApply and standingWatch.lightsOutAt and (uiTime - standingWatch.lightsOutAt) >= 0.35 then
    standingWatch.pendingApply = false
    issueJumpStartPenalty('Depart anticipe sur grille (feux allumes)')
  end

  -- Periodic / finish steward broadcast
  if me.isRaceFinished and not pen.finishedSynced then
    pen.finishedSynced = true
    flushQueuedToTime('Penalite non effectuee avant la ligne d\'arrivee')
    if pen.active then
      local addSec = pen.active.finishTimeSec
      clearNativeGamePenalty()
      pen.active = nil
      addTimePenalty(addSec, 'Penalite non effectuee avant la ligne d\'arrivee')
    else
      syncLocalStewardRecord(true)
    end
    return
  end

  local curLap = me.lapCount or 0
  if curLap ~= lastLapSeen then
    lastLapSeen = curLap
    if pen.raceStartClock then
      syncLocalStewardRecord(true)
    end
  elseif pen.raceStartClock and (uiTime - lastPenBroadcastAt >= 6.0) then
    syncLocalStewardRecord(true)
  end

  -- Promotion de la penalite suivante en file d'attente
  if not pen.active and pen.queue and #pen.queue > 0 then
    if isOnLastLap(me) then
      flushQueuedToTime('Penalite non effectuee avant l\'arrivee')
    else
      local q = table.remove(pen.queue, 1)
      activatePitPenalty(q.kind, q.reasonCode, q.serveLaps, q.holdSec, q.escKind, q.escHoldSec, q.finishTimeSec, q.why)
    end
  end

  if not pen.active then return end

  pen.active.lapsLeft = math.max(0, pen.active.deadlineLap - curLap)
  local totalLaps = sessionTotalLaps()
  if totalLaps > 0 and curLap >= totalLaps then
    local addSec = pen.active.finishTimeSec
    clearNativeGamePenalty()
    pen.active = nil
    addTimePenalty(addSec, 'Penalite non effectuee avant l\'arrivee')
    return
  end

  local inPits = (me.isInPitlane == true) or (me.isInPit == true)
  if inPits then
    pen.active.pitSeen = true
    pen.active.pitDistM = pen.active.pitDistM + (me.speedKmh / 3.6) * dt
    if pen.active.kind == 'stop_and_go' then
      if me.speedKmh <= 2.5 then
        pcall(physics.forceUserThrottleFor, 0.2, 0)
        pen.active.holdElapsed = pen.active.holdElapsed + dt
        if pen.active.holdElapsed >= pen.active.holdSec then
          pcall(physics.forceUserThrottleFor, 0.001, me.gas)
          clearNativeGamePenalty()
          pen.active = nil
          pen.servedFlashUntil = uiTime + 5
          pen.note = { title = 'STOP & GO EFFECTUE', why = 'Vous pouvez repartir !', untilT = uiTime + 4 }
          pcall(ac.setMessage, 'STOP & GO EFFECTUE', 'Penalite purgee — Vous pouvez repartir !', 'info', 4)
          safeLog('stop_and_go served')
          if G_ST then G_ST.event('served', 'stop_and_go', nil, 'Stop & go effectue', 0) end
          syncLocalStewardRecord(true)
          return
        end
      end
    end
  elseif pen.active.pitSeen then
    if pen.active.kind == 'drive_through' then
      if pen.active.pitDistM >= 25 then
        clearNativeGamePenalty()
        pen.active = nil
        pen.servedFlashUntil = uiTime + 5
        pen.note = { title = 'DRIVE-THROUGH EFFECTUE', why = 'Penalite purgee — Bonne course !', untilT = uiTime + 4 }
        pcall(ac.setMessage, 'DRIVE-THROUGH EFFECTUE', 'Penalite purgee — Bonne course !', 'info', 4)
        safeLog('drive_through served')
        if G_ST then G_ST.event('served', 'drive_through', nil, 'Drive-through effectue', 0) end
        syncLocalStewardRecord(true)
        return
      else
        pen.active.pitSeen = false
        pen.active.pitDistM = 0
      end
    else
      -- Left pits during Stop & Go without holding stationary
      pen.active.pitSeen = false
      pen.active.pitDistM = 0
      pen.active.holdElapsed = 0
      local lapsParam = (pen.active.escKind == 'black_flag') and (pen.active.lapsLeft + 1) or (pen.active.lapsLeft + 2)
      setGamePenalty('MandatoryPits', lapsParam)
      pen.note = { title = 'STOP & GO NON VALIDE', why = 'Arret complet requis dans les stands (' .. pen.active.holdSec .. 's)', untilT = uiTime + 5 }
      pcall(ac.setMessage, 'STOP & GO NON VALIDE', 'Arret complet requis dans les stands', 'illegal', 5)
    end
  end

  -- Check deadline expiration -> 2nd penalty escalation
  if curLap > pen.active.deadlineLap and not inPits then
    local esc = pen.active.escalated and 'time_penalty' or pen.active.escKind
    local escHold = pen.active.escHoldSec
    local serveL = pen.active.serveLaps
    local finSec = pen.active.finishTimeSec
    clearNativeGamePenalty()
    pen.active = nil

    if esc == 'none' then
      pen.note = { title = 'PENALITE EXPIREE', why = 'Delai depasse (aucune 2e penalite configuree)', untilT = uiTime + 4 }
      syncLocalStewardRecord(true)
    elseif esc == 'time_penalty' then
      addTimePenalty(cfg.cutTimePenaltySec > 0 and cfg.cutTimePenaltySec or finSec, '2e penalite : delai stand depasse')
    elseif esc == 'black_flag' then
      setGamePenalty('BlackFlag', 0)
      if G_ST then G_ST.event('dq', 'black_flag', PEN_REASON_ESCALATED, 'Penalite non effectuee a temps', 0) end
      pen.disqualified = true
      pen.note = { title = 'DRAPEAU NOIR (2e PENALITE)', why = 'Penalite non effectuee dans les ' .. serveL .. ' tours', untilT = uiTime + 8 }
      pcall(ac.setMessage, 'DRAPEAU NOIR (2e PENALITE)', 'Penalite non effectuee a temps', 'illegal', 8)
      syncLocalStewardRecord(true)
    elseif esc == 'teleport_pits' then
      if not setGamePenalty('TeleportToPits', escHold) then
        addTimePenalty(finSec, '2e penalite : retour aux stands indisponible')
        return
      end
      if G_ST then G_ST.event('issued', 'teleport_pits', PEN_REASON_ESCALATED, 'Penalite non effectuee a temps', escHold) end
      pen.note = { title = '2e PENALITE : STANDS (' .. escHold .. 's)', why = 'Penalite non effectuee dans les ' .. serveL .. ' tours', untilT = uiTime + 6 }
      pcall(ac.setMessage, '2e PENALITE : STANDS', 'Delai depasse — ' .. escHold .. 's aux stands', 'illegal', 6)
      syncLocalStewardRecord(true)
    elseif esc == 'stop_and_go' or esc == 'drive_through' then
      local lapsParam = serveL + 2
      setGamePenalty('MandatoryPits', lapsParam)
      pen.active = {
        kind = esc,
        reasonCode = PEN_REASON_ESCALATED,
        issuedLap = curLap,
        deadlineLap = curLap + serveL,
        serveLaps = serveL,
        holdSec = (esc == 'stop_and_go') and escHold or 0,
        holdElapsed = 0,
        pitSeen = false,
        pitDistM = 0,
        escKind = 'black_flag',
        escHoldSec = escHold,
        finishTimeSec = finSec,
        escalated = true,
        lapsLeft = serveL,
      }
      local title = esc == 'stop_and_go'
        and string.format('2e PENALITE : STOP & GO %ds', escHold)
        or '2e PENALITE : DRIVE-THROUGH'
      pen.note = { title = title, why = '1re penalite non effectuee dans les ' .. serveL .. ' tours', untilT = uiTime + 7 }
      pcall(ac.setMessage, title, '1re penalite non effectuee a temps', 'illegal', 7)
      safeLog('escalated to ' .. esc)
      syncLocalStewardRecord(true)
    end
  end
end

-- ── Standing Start Jump-Start Monitor ────────────────────────────────────────
local function updateStandingJumpStart(me)
  if cfg.enabled == 1 then return end -- Rolling start uses rolling jump detector
  if not isJumpSessionActive() or cfg.jumpPenaltyType == 'off' then return end
  local tts = sim and sim.timeToSessionStart
  if not tts then return end

  if tts > 500 and tts <= 20000 and not me.isInPitlane then
    standingWatch.armed = true
    if me.speedKmh < 1.5 and not standingWatch.anchorPos then
      pcall(function()
        standingWatch.anchorPos = me.position:clone()
        standingWatch.anchorSpline = me.splinePosition
      end)
    end
  end

  if tts <= 0 and standingWatch.armed and not standingWatch.lightsOutAt then
    standingWatch.lightsOutAt = uiTime
    standingWatch.raceStarted = true
  end

  if standingWatch.armed and tts > 80 and not standingWatch.triggered and not me.isInPitlane then
    local moved = 0
    if standingWatch.anchorPos then
      local okD, dist = pcall(function() return me.position:distance(standingWatch.anchorPos) end)
      if okD and dist then
        moved = dist
      else
        moved = math.abs(wrapSigned(me.splinePosition - standingWatch.anchorSpline)) * trackLen()
      end
    end
    if (moved > cfg.jumpStandingTolM and me.speedKmh > cfg.jumpStandingMaxKmh) or (me.speedKmh > cfg.jumpStandingMaxKmh + 4) then
      standingWatch.triggered = true
      standingWatch.pendingApply = true
      pen.jumpWarn = true
      pen.note = { title = 'DEPART ANTICIPE !', why = 'Mouvement avant l\'extinction des feux', untilT = uiTime + 6 }
      pcall(ac.setMessage, 'DEPART ANTICIPE !', 'Mouvement avant extinction des feux', 'illegal', 6)
      safeLog(string.format('standing jump-start detected (moved=%.2fm speed=%.1f tts=%.0f)', moved, me.speedKmh, tts))
    end
  end
end

-- ── Track-Cut Detector ───────────────────────────────────────────────────────
local function onCutDetected(line)
  pen.cuts = pen.cuts + 1
  pen.cutsSincePenalty = pen.cutsSincePenalty + 1
  pen.cutNoticeSeq = pen.cutNoticeSeq + 1

  local quota = (pen.hadCutPenalty and cfg.cutRepeatEvery > 0)
    and cfg.cutRepeatEvery
    or (cfg.cutMaxBeforePenalty + 1)

  if pen.cutsSincePenalty >= quota then
    pen.hadCutPenalty = true
    pen.cutsSincePenalty = 0
    assignStewardPenalty(
      cfg.cutPenaltyType,
      PEN_REASON_CUT,
      cfg.cutServeLaps,
      cfg.cutStopGoSec,
      cfg.cutEscPenalty,
      cfg.cutEscStopGoSec,
      cfg.cutFinishTimeSec,
      cfg.cutTimePenaltySec,
      string.format('Limite cuts depassee (%d cuts)', pen.cuts)
    )
  else
    local rem = quota - pen.cutsSincePenalty
    local title = string.format('%s (%d / %d)', line and 'LIGNE DE CUT ' .. line or 'TRACK CUT', pen.cutsSincePenalty, quota - 1)
    local why = rem == 1
      and 'DERNIER AVERTISSEMENT — Prochain cut = penalite !'
      or string.format('Encore %d cut(s) tolere(s) avant penalite', rem - 1)
    pen.cutWarnUntil = uiTime + 3.5
    pen.note = { title = title, why = why, untilT = uiTime + 4 }
    pcall(ac.setMessage, title, why, 'illegal', 4)
    safeLog(string.format('track cut #%d (%s)', pen.cuts, why))
    syncLocalStewardRecord(true)
  end
end

-- Lignes de cut tracees sur le plan du site : « x,z,y,x,z,y,...;... » (metres),
-- une suite de points par ligne.
function G_AI.cutLines()
  if not G_AI.cutList then
    G_AI.cutList = {}
    local served = G_ST and G_ST.served and G_ST.served() or nil
    if served and type(served.cutLines) == 'string' then
      for part in served.cutLines:gmatch('[^;]+') do
        local line = {}
        for x, z, y in part:gmatch('([^,]+),([^,]+),([^,]+)') do
          x, z, y = tonumber(x), tonumber(z), tonumber(y)
          if x and z and y then line[#line + 1] = { x = x, z = z, y = y } end
        end
        if #line >= 2 then G_AI.cutList[#G_AI.cutList + 1] = line end
      end
    end
    safeLog('lignes de cut recues : ' .. #G_AI.cutList)
  end
  return G_AI.cutList
end

-- Numero de la ligne franchie depuis l'image precedente, ou nil. Appele a chaque
-- image, meme quand les cuts ne comptent pas, pour ne jamais relier deux
-- positions eloignees (retour au stand, changement de session).
function G_AI.cutCrossed(me)
  local list = G_AI.cutLines()
  if #list == 0 or not me.position then return nil end
  local x, z, px, pz = me.position.x, me.position.z, cutTrack.px, cutTrack.pz
  cutTrack.px, cutTrack.pz = x, z
  if not px then return nil end
  local dx, dz = x - px, z - pz
  local d2 = dx * dx + dz * dz
  if d2 == 0 or d2 > 30 * 30 then return nil end
  cutTrack.out = cutTrack.out or {}
  for i, line in ipairs(list) do
    for k = 1, #line - 1 do
      local a, b = line[k], line[k + 1]
      local lx, lz = b.x - a.x, b.z - a.z
      local det = dx * lz - dz * lx
      if det ~= 0 then
        local t = ((a.x - px) * lz - (a.z - pz) * lx) / det
        local u = ((a.x - px) * dz - (a.z - pz) * dx) / det
        if t > 0 and t <= 1 and u >= 0 and u <= 1 then
          -- Repasser la meme ligne dans l'autre sens, c'est revenir en piste : pas un second cut.
          local side, out = det > 0 and 1 or -1, cutTrack.out[i]
          if out and out.side ~= side and uiTime - out.at < 60 then
            cutTrack.out[i] = nil
            return nil
          end
          cutTrack.out[i] = { side = side, at = uiTime }
          return i
        end
      end
    end
  end
  return nil
end

-- Ligne franchie sans cut : le dire, sinon la ligne semble ignoree.
function G_AI.cutIgnored(line, why)
  if not line or cfg.cutEnabled ~= 1 then return end
  safeLog(string.format('cut line #%d ignoree : %s', line, why))
  pcall(ac.setMessage, 'LIGNE DE CUT ' .. line, 'Pas de cut compte : ' .. why, 'illegal', 3)
end

-- Le trait suit le relief : un point au sol tous les 4 m environ.
function G_AI.cutPoints(line)
  local pts = {}
  for k = 1, #line - 1 do
    local a, b = line[k], line[k + 1]
    local n = math.max(1, math.min(20, math.ceil(math.sqrt((b.x - a.x) ^ 2 + (b.z - a.z) ^ 2) / 4)))
    for j = (k == 1 and 0 or 1), n do
      local x, y, z = a.x + (b.x - a.x) * j / n, a.y + (b.y - a.y) * j / n, a.z + (b.z - a.z) * j / n
      local hit = vec3(0, 0, 0)
      local ok, d = pcall(physics.raycastTrack, vec3(x, y + 15, z), vec3(0, -1, 0), 40, hit, vec3(0, 1, 0))
      pts[#pts + 1] = ok and type(d) == 'number' and d >= 0 and hit or vec3(x, y, z)
    end
  end
  return pts
end

-- En essais libres et pendant le tour de formation, les lignes proches sont
-- dessinees en rouge pour voir leur place. Jamais une fois la course lancee.
function G_AI.cutDraw()
  local list = G_AI.cutLines()
  if #list == 0 or cfg.cutEnabled ~= 1 then return end
  if sessionType() ~= 1 and not (isRollingSessionActive() and (S.phase == PHASE_FORMATION or S.phase == PHASE_READY)) then return end
  local me = ac.getCar(0)
  if not me or not me.position then return end
  for i, line in ipairs(list) do
    local near = false
    for _, p in ipairs(line) do
      if (p.x - me.position.x) ^ 2 + (p.z - me.position.z) ^ 2 < 300 * 300 then near = true break end
    end
    if near then
      line.pts = line.pts or G_AI.cutPoints(line)
      for k = 1, #line.pts - 1 do
        for h = 0, 2 do
          local up = vec3(0, 0.1 + h * 0.4, 0)
          render.debugLine(line.pts[k] + up, line.pts[k + 1] + up, G_HUD.COL_RED)
        end
      end
      render.debugText(line.pts[math.floor(#line.pts / 2) + 1] + vec3(0, 1.8, 0), 'CUT ' .. i, G_HUD.COL_RED, 1.4)
    end
  end
end

local function updateTrackCuts(me, dt)
  local crossed = G_AI.cutCrossed(me)
  if not isCutSessionActive() then
    G_AI.cutIgnored(crossed, 'cuts comptes en course seulement')
    cutTrack.offTime = 0
    cutTrack.countedThisOff = false
    return
  end
  if me.isInPitlane or me.isInPit or me.isRetired or me.isRaceFinished or G_AI.isOurCar(me.sessionID) then
    cutTrack.offTime = 0
    cutTrack.countedThisOff = false
    return
  end

  local tts = sim and sim.timeToSessionStart
  if tts and tts > 0 then
    cutTrack.offTime = 0
    return
  end
  -- Pas de cut pendant le tour de formation lui-meme (formation, pret, neutralisation).
  -- Avant : tout etat different du vert bloquait les cuts, donc jamais en essais ni en
  -- qualif, ni en course tant que le script n'avait pas vu le vert.
  if isRollingSessionActive() and (S.phase == PHASE_FORMATION or S.phase == PHASE_READY or S.phase == PHASE_CAUTION) then
    G_AI.cutIgnored(crossed, S.phase == PHASE_CAUTION and 'neutralisation' or 'tour de formation')
    cutTrack.offTime = 0
    cutTrack.countedThisOff = false
    return
  end

  -- Une ligne tracee expres compte meme dans une zone sans cut. Un seul cut par
  -- sortie : si les roues hors piste l'ont deja donne, la ligne n'en ajoute pas.
  if crossed and me.speedKmh < cfg.cutMinSpeedKmh then
    G_AI.cutIgnored(crossed, 'vitesse trop faible')
  elseif crossed and not cutTrack.countedThisOff
    and (uiTime - cutTrack.lastCutAt) >= cfg.cutCooldownSec then
    cutTrack.countedThisOff = true
    cutTrack.lastCutAt = uiTime
    safeLog('cut line #' .. crossed)
    onCutDetected(crossed)
    return
  end

  if isSplineInZones(me.splinePosition, cutZones) then
    cutTrack.offTime = 0
    cutTrack.countedThisOff = false
    return
  end

  if me.speedKmh < cfg.cutMinSpeedKmh then
    cutTrack.offTime = 0
    return
  end

  local offTrack = false
  -- 5 roues = jamais : seules les lignes de cut comptent.
  if cfg.cutWheelsMin > 4 then
    offTrack = false
  elseif cfg.cutUseKunosInvalid == 1 then
    offTrack = (me.isLapValid == false)
  else
    offTrack = ((me.wheelsOutside or 0) >= cfg.cutWheelsMin)
  end

  if offTrack then
    cutTrack.offTime = cutTrack.offTime + dt
    if not cutTrack.countedThisOff and cutTrack.offTime >= cfg.cutMinDurationSec and (uiTime - cutTrack.lastCutAt) >= cfg.cutCooldownSec then
      cutTrack.countedThisOff = true
      cutTrack.lastCutAt = uiTime
      onCutDetected()
    end
  else
    cutTrack.offTime = 0
    cutTrack.countedThisOff = false
  end
end

-- ── Limiter & Local Formation Rules ──────────────────────────────────────────
local function updateLocalFormation(cars, dt)
  local me = ac.getCar(0)
  if not me then return end
  local limitingPhase = (cfg.enabled == 1) and (S.phase == PHASE_FORMATION or S.phase == PHASE_READY or S.phase == PHASE_CAUTION)
  -- depart lance : pas de limite sur la grille (palier 'grid') tant que les feux ne sont pas eteints
  if limitingPhase and cfg.startLength == 'full' and S.phase ~= PHASE_CAUTION and RS.stage.stage == 'grid' then
    limitingPhase = false
  end
  if not limitingPhase or me.isInPitlane or me.isRetired or G_AI.isOurCar(me.sessionID) then
    if localState.limiterActive then
      pcall(physics.forceUserThrottleFor, 0.001, me.gas)
    end
    localState.limiterActive = false
    localState.warnFlags = 0
    localState.speedWarn, localState.passWarn, localState.lagWarn, localState.laneWarn = false, false, false, false
    return
  end

  local idx = 0
  for i, id in ipairs(S.order) do
    if id == me.sessionID then idx = i; break end
  end
  -- Place perdue : derriere toute la grille.
  if idx == 0 or (carTrackDist[me.sessionID] and carTrackDist[me.sessionID].lost) then idx = #S.order + 1 end

  local row, laneName, targetNormX, slotOffsetM = slotAssignment(idx, cfg)
  localState.mySlot = idx
  localState.myRow = row
  localState.myLane = laneName == 'left' and 1 or (laneName == 'right' and 2 or 0)
  localState.lateralNorm = computeLateralNorm(me)

  local len = trackLen()
  local pSpline = paceSpline()
  local slotSpline = frac(pSpline - slotOffsetM / len)

  local rawSlotDiff = slotSpline - me.splinePosition
  if localState.relBuf == nil or localState.prevSlotSpline == nil then
    localState.relBuf = wrapSigned(rawSlotDiff) * len
  else
    local d = rawSlotDiff - localState.prevRawDiff
    localState.relBuf = localState.relBuf + wrapSigned(d) * len
  end
  localState.prevRawDiff = rawSlotDiff
  localState.prevSlotSpline = slotSpline
  localState.slotDeltaM = localState.relBuf

  local function lostPlace(c)
    local tr = carTrackDist[c.sessionID]
    return tr ~= nil and tr.lost == true
  end
  local iLost = lostPlace(me)
  local passingPack, letPass = false, false

  local aheadCar, aheadId = nil, -1
  if cfg.formationMode == '2x2' then
    for j = idx - 2, 1, -2 do
      local c = cars[S.order[j]]
      if c and not c.isInPitlane and not c.isRetired and not lostPlace(c) then
        aheadCar, aheadId = c, S.order[j]
        break
      end
    end
    if not aheadCar and idx > 2 then
      local fallbackIdx = (idx % 2 == 1) and (idx - 1) or (idx - 3)
      if fallbackIdx >= 1 then
        local c = cars[S.order[fallbackIdx]]
        if c and not c.isInPitlane and not c.isRetired and not lostPlace(c) then
          aheadCar, aheadId = c, S.order[fallbackIdx]
        end
      end
    end
  else
    for j = idx - 1, 1, -1 do
      local c = cars[S.order[j]]
      if c and not c.isInPitlane and not c.isRetired and not lostPlace(c) then
        aheadCar, aheadId = c, S.order[j]
        break
      end
    end
  end

  if iLost then aheadCar, aheadId, passingPack, letPass = G_AI.backOfPack(cars, me) end
  localState.placeLost = iLost

  local partnerCar, partnerId = nil, -1
  if cfg.formationMode == '2x2' and not iLost then
    local pIdx = (idx % 2 == 1) and (idx + 1) or (idx - 1)
    if pIdx >= 1 and pIdx <= #S.order then
      local c = cars[S.order[pIdx]]
      if c and not c.isInPitlane and not c.isRetired and not lostPlace(c) then
        partnerCar, partnerId = c, S.order[pIdx]
      end
    end
  end

  localState.targetId = aheadId
  localState.partnerId = partnerId
  localState.targetName = aheadCar and ac.getDriverName(aheadCar.index) or nil
  localState.partnerName = partnerCar and ac.getDriverName(partnerCar.index) or nil

  local aheadGapM = 999
  if aheadCar then
    local myD = carTrackDist[me.sessionID] and carTrackDist[me.sessionID].distM
    local ahD = carTrackDist[aheadId] and carTrackDist[aheadId].distM
    if myD and ahD then aheadGapM = ahD - myD
    else aheadGapM = wrapSigned(aheadCar.splinePosition - me.splinePosition) * len end
  end
  localState.aheadGapM = aheadGapM

  local partnerDeltaM = 0
  if partnerCar then
    local myD = carTrackDist[me.sessionID] and carTrackDist[me.sessionID].distM
    local ptD = carTrackDist[partnerId] and carTrackDist[partnerId].distM
    if myD and ptD then partnerDeltaM = ptD - myD
    else partnerDeltaM = wrapSigned(partnerCar.splinePosition - me.splinePosition) * len end
  end
  localState.partnerDeltaM = partnerDeltaM

  local elapsedSec = math.max(0, (clock() - S.tStart) / 1000)
  local allowed = cfg.paceKmh
  -- Avec le fantome, tout le tour se roule derriere lui (paceKmh + rattrapage) :
  -- les paliers fastKmh/slowKmh le feraient doubler puis lacher par le peloton.
  if cfg.startLength == 'full' and cfg.aiPaceMode ~= 'ghost' and (S.phase == PHASE_FORMATION or S.phase == PHASE_READY) then
    allowed = (RS.stage.stage == 'fast') and cfg.fastKmh or cfg.slowKmh
  elseif cfg.limiterMode ~= 'hard' then
    if localState.slotDeltaM > 3 then
      allowed = cfg.paceKmh + clamp((localState.slotDeltaM - 3) / 35, 0, 1) * cfg.catchupKmh
    elseif localState.slotDeltaM < -3 then
      allowed = math.max(35, cfg.paceKmh - clamp((-localState.slotDeltaM - 3) * 1.4, 0, 18))
    end
  end
  if aheadCar and aheadGapM < cfg.targetGapM * 0.72 then
    allowed = math.min(allowed, math.max(30, aheadCar.speedKmh - 8))
  end
  -- Place perdue : au ralenti tant qu'il reste du monde a laisser passer.
  if letPass then allowed = math.min(allowed, math.max(40, cfg.paceKmh - 25)) end
  localState.allowedKmh = allowed

  if cfg.limiterMode ~= 'off' then
    if not localState.limiterActive then
      localState.limiterCapKmh = math.max(allowed, me.speedKmh)
    end
    local cap = localState.limiterCapKmh
    if allowed > cap then
      cap = math.min(allowed, cap + 40 * dt)
    else
      cap = math.max(allowed, math.min(cap - 18 * dt, me.speedKmh + 4))
    end
    localState.limiterCapKmh = cap
    localState.limiterActive = true

    local over = me.speedKmh - cap
    if over > -4.5 then
      local maxGas = clamp(-over / 4.5, 0, 1)
      if me.gas > maxGas then pcall(physics.forceUserThrottleFor, 0.08, maxGas) end
    end
    if over > 10 then
      local brk = clamp((over - 10) / 35, 0, 0.30)
      pcall(physics.forceUserBrakesFor, 0.08, math.max(me.brake, brk))
    end
  else
    localState.limiterActive = false
    localState.limiterCapKmh = allowed
  end

  local graceActive = elapsedSec < cfg.launchGraceSec or (uiTime - lastContact < 3)
  local speeding = me.speedKmh > allowed + cfg.speedTolKmh
  local passingAhead = passingPack or (aheadCar and aheadGapM < -2.5)
  local passingPole = (cfg.formationMode == '2x2' and idx == 2 and partnerCar and partnerDeltaM < -cfg.rowAlignTolM)
  local passing = passingAhead or passingPole
  local lagging = (aheadCar and aheadGapM > cfg.targetGapM * 2.4 and me.speedKmh < cfg.paceKmh - 15) or (localState.slotDeltaM > 45 and me.speedKmh < cfg.paceKmh - 12)
  local wrongLane = (cfg.formationMode == '2x2') and not iLost and (math.abs(localState.lateralNorm - targetNormX) > (0.34 + cfg.laneTolNorm))

  localState.speedWarn = speeding
  localState.passWarn = passing
  localState.lagWarn = lagging
  localState.laneWarn = wrongLane
  localState.warnFlags = (speeding and 1 or 0) + (passing and 2 or 0) + (lagging and 4 or 0) + (wrongLane and 8 or 0)

  localState.speedT = (speeding and not graceActive) and (localState.speedT + dt) or 0
  localState.passT = (passing and not graceActive) and (localState.passT + dt) or 0

  -- Rolling Start Jump-Start detection (jumping line or breaking formation in READY / accel zone)
  if isJumpSessionActive() and cfg.jumpRollingCatch == 1 and not graceActive and not standingWatch.triggered and cfg.jumpPenaltyType ~= 'off' then
    local myDist = carTrackDist[me.sessionID] and carTrackDist[me.sessionID].distM or 0
    local targetDist = computeTargetDistanceM(S.s0, cfg, len)
    if cfg.startLength == 'full' then
      -- Faute = passer la ligne du vert avant le leader. Si le leader l'a passee sans vert
      -- (vert donne a la main), tout le monde repart pour un tour, sans penalite.
      local _, leadId = activeLeader(cars)
      local leadDist = leadId and carTrackDist[leadId] and carTrackDist[leadId].distM or 0
      targetDist = G_AI.greenDist()
      while targetDist <= leadDist do targetDist = targetDist + len end
    end
    local jumpedLine = (S.phase == PHASE_READY or S.phase == PHASE_FORMATION) and (myDist > targetDist + 8)
    local jumpingPack = (S.phase == PHASE_READY or localState.inAccelZone) and (passing or (cfg.limiterMode == 'off' and me.speedKmh > allowed + cfg.speedTolKmh + 10))
    if jumpedLine or jumpingPack then
      standingWatch.rollingJumpT = standingWatch.rollingJumpT + dt
    else
      standingWatch.rollingJumpT = 0
    end
    if jumpedLine or standingWatch.rollingJumpT >= 1.2 then
      standingWatch.triggered = true
      pen.jumpWarn = true
      pen.jumpQueuedRolling = true
      pen.note = { title = 'DEPART ANTICIPE !', why = 'Anticipation avant Green Flag', untilT = uiTime + 6 }
      pcall(ac.setMessage, 'DEPART ANTICIPE !', 'Anticipation avant Green Flag', 'illegal', 6)
      safeLog('rolling jump-start detected')
      syncLocalStewardRecord(true)
    end
  end

  if localState.speedT >= 3.5 then
    localState.speedT = 0
    applyPenaltyStrike('Vitesse excessive sous regime de depart lance / Overspeed', 1)
  end
  if localState.passT >= 1.2 then
    localState.passT = 0
    local w = (S.phase == PHASE_READY or localState.inAccelZone) and 2 or 1
    applyPenaltyStrike(passingPack and 'Place perdue : restez au fond du peloton' or passingPole and 'Depassement poleman avant drapeau vert' or 'Depassement en formation / Passed out of order', w)
  end
end

-- ── Formation Phase & Dual Green Triggers Controller ─────────────────────────
local function controlFormation(cars, rank)
  if cfg.enabled ~= 1 or S.phase == PHASE_IDLE or S.phase == PHASE_GREEN then
    localState.inAccelZone = false
    localState.distRemainingM = 0
    return
  end

  if not cars[S.from] and S.from ~= NONE then
    if due('reannounce', rank) then
      commitState(S.phase, S.reason, S.tStart, S.s0, S.flags, S.order)
    end
    return
  end

  local len = trackLen()
  local _, leadId = activeLeader(cars)
  local pDist = paceDistM()
  local leadDist = (leadId and carTrackDist[leadId] and carTrackDist[leadId].distM) or pDist
  -- Progression réelle : distance parcourue par le leader. Le terme "pace" (temps x vitesse)
  -- ne sert qu'en secours si aucune donnée de voiture n'existe ; sinon une voiture plus lente
  -- que le pace faisait passer le vert trop tôt, avant d'avoir roulé les tours de formation.
  local leaderHasData = leadId and carTrackDist[leadId] ~= nil
  local progressDist = leaderHasData and leadDist or (pDist * 0.85)
  local targetDist = computeTargetDistanceM(S.s0, cfg, len)
  local remM = math.max(0, targetDist - progressDist)
  localState.distRemainingM = remM

  local inZone = false
  if cfg.startLength == 'short' then
    local readyThresh = (cfg.shortMode == 'timer') and ((cfg.paceKmh / 3.6) * math.max(0, cfg.shortSec - 5)) or (targetDist * 0.70)
    local zoneThresh = targetDist * 0.85
    inZone = progressDist >= zoneThresh
    localState.inAccelZone = inZone
    if S.phase == PHASE_FORMATION and progressDist >= readyThresh and due('short_ready', rank) then
      commitState(PHASE_READY, S.reason, S.tStart, S.s0, 1, S.order)
      return
    end
    if cfg.greenTrigger ~= 'manual' then
      local triggerAt = (cfg.autoGreenAt == 'zone') and zoneThresh or targetDist
      if progressDist >= triggerAt then
        resync.green(rank, 'short ligne')
        return
      end
    end
  else
    local stage = fullFormationStage(cars)
    localState.inAccelZone = (stage == 'wait')
    localState.distRemainingM = 0
    -- Jamais de tour en plus : le vert n'attend pas le regroupement.
    if cfg.greenTrigger ~= 'manual' then
      local _, leadId = activeLeader(cars)
      local lt = leadId and carTrackDist[leadId]
      local lapsDoneM = G_AI.greenDist()
      if lt and lt.distM >= lapsDoneM then
        resync.green(rank, string.format('leader ligne, dist=%.0fm / %.0fm', lt.distM, lapsDoneM))
        return
      end
    end
  end

  -- depart lance : pas de plafond global (il couperait le vert avant la fin des tours) ; le vert reste au passage du leader ou manuel
  if cfg.maxFormationSec > 0 and cfg.greenTrigger ~= 'manual' and cfg.startLength ~= 'full' then
    if (clock() - S.tStart) / 1000 >= cfg.maxFormationSec and due('timeout_green', rank) then
      triggerGreen(REASON_NONE, 'timeout')
    end
  end
end

-- ── Lights Out Detection ─────────────────────────────────────────────────────
local function checkLightsOut(cars, now)
  if cfg.enabled ~= 1 then return end
  if S.phase ~= PHASE_IDLE or S.seq > 0 then return end
  if sessionType() ~= RACE then return end
  local tts = sim.timeToSessionStart
  local fastest = 0
  for _, c in pairs(cars) do
    if c.speedKmh > fastest then fastest = c.speedKmh end
  end
  if tts and tts > 500 then startWatch.armed = true end
  if fastest < 12 and now < 120000 then startWatch.seenGrid = true end
  if not startWatch.seenGrid then return end
  local lightsGone = (startWatch.armed and (tts or -1) <= 0)
  local packRolled = (not startWatch.armed and now > 2500 and fastest > 12)
  if lightsGone or packRolled then
    startWatch.triggered = true
    local order, s0 = sortGridOrder(cars)
    if #order > 0 then
      commitState(PHASE_FORMATION, REASON_LIGHTS, now, s0, 0, order)
      safeLog(string.format('lights out detected (tts=%s clock=%d cars=%d mode=%s)',
        tostring(tts), math.floor(now), #order, cfg.formationMode))
    end
  end
end

-- ── Bridge Command Consumer ──────────────────────────────────────────────────
local function processBridgeCommands()
  if not bridge then return end
  scriptBeatCount = scriptBeatCount + 1
  bridge.scriptHeartbeat = scriptBeatCount
  if (bridge.cmdSeq or 0) > lastCmdSeqProcessed then
    lastCmdSeqProcessed = bridge.cmdSeq
    local cmd = bridge.cmdType
    if cmd == CMD_CLEAR_PENALTY then
      clearAllLocalPenalties(false)
    elseif canControl() or (cmd == CMD_GREEN and cfg.allowP1Green == 1 and localState.mySlot == 1 and localState.inAccelZone) then
      if cmd == CMD_START then
        startFormation(REASON_ADMIN)
      elseif cmd == CMD_READY then
        callReady()
      elseif cmd == CMD_GREEN then
        triggerGreen(REASON_ADMIN)
      elseif cmd == CMD_CAUTION then
        local cars = activeCars()
        local order, s0 = sortGridOrder(cars)
        if #order > 0 then commitState(PHASE_CAUTION, REASON_CAUTION, clock(), s0, 0, order) end
      elseif cmd == CMD_RESET then
        commitState(PHASE_IDLE, REASON_ADMIN, clock(), 0, 0, {})
      elseif cmd == CMD_APPLY_CFG then
        local nc = readCfgFromBridgeCmd()
        if nc then broadcastCfg(nc) end
      elseif cmd == CMD_ADMIN_ACTION then
        sendAdminAction(bridge.cmdAction, bridge.cmdTargetSid, bridge.cmdParam)
      end
    end
  end

  local me = ac.getCar(0)
  bridge.seq = S.seq
  bridge.cfgSeq = cfgSeq
  bridge.phase = S.phase
  bridge.reason = S.reason
  bridge.tStart = S.tStart
  bridge.s0 = S.s0
  bridge.stateFlags = S.flags
  bridge.orderCount = #S.order
  bridge.orderCsv = encodeOrder(S.order)

  bridge.mySlot = localState.mySlot
  bridge.myRow = localState.myRow
  bridge.myLane = localState.myLane
  bridge.targetSessionId = localState.targetId
  bridge.partnerSessionId = localState.partnerId
  bridge.slotDeltaM = localState.slotDeltaM
  bridge.aheadGapM = localState.aheadGapM
  bridge.partnerDeltaM = localState.partnerDeltaM
  bridge.lateralNorm = localState.lateralNorm
  bridge.allowedKmh = localState.allowedKmh
  bridge.limiterCapKmh = localState.limiterCapKmh
  bridge.limiterActive = localState.limiterActive and 1 or 0
  bridge.inAccelZone = localState.inAccelZone and 1 or 0
  bridge.distRemainingM = localState.distRemainingM
  bridge.strikes = pen.strikes
  bridge.penOwed = (pen.owed or (pen.active ~= nil)) and 1 or 0
  bridge.penDriving = (pen.active ~= nil) and 1 or 0
  bridge.warnFlags = localState.warnFlags
  local pc = 0
  for _ in pairs(presence) do pc = pc + 1 end
  bridge.onlineCount = pc
  bridge.netSent = stats.sent
  bridge.netGot = stats.got

  bridge.cutsCount = pen.cutsSincePenalty
  bridge.cutsQuota = (pen.hadCutPenalty and cfg.cutRepeatEvery > 0) and math.max(0, cfg.cutRepeatEvery - 1) or cfg.cutMaxBeforePenalty
  bridge.activePenKind = pen.active and penKindToCode(pen.active.kind) or (pen.disqualified and PEN_BLACK_FLAG or PEN_NONE)
  bridge.activePenReason = pen.active and pen.active.reasonCode or PEN_REASON_NONE
  bridge.activePenLapsLeft = pen.active and math.max(0, pen.active.deadlineLap - (me and me.lapCount or 0)) or 0
  bridge.activePenHoldLeft = (pen.active and pen.active.kind == 'stop_and_go') and math.max(0, pen.active.holdSec - pen.active.holdElapsed) or 0
  bridge.activePenEscalated = (pen.active and pen.active.escalated) and 1 or 0
  bridge.totalTimePenaltySec = pen.totalTimePenaltySec
  bridge.jumpWarnFlag = pen.jumpWarn and 1 or 0
  bridge.cutNoticeSeq = pen.cutNoticeSeq
  bridge.disqualified = pen.disqualified and 1 or 0
  local canViewPeloton, pelotonRoleCode, pelotonRoleLabel = canViewPelotonCuts()
  bridge.canViewPeloton = canViewPeloton and 1 or 0
  bridge.pelotonRole = pelotonRoleLabel or ''
  bridge.stewardCsv = buildStewardCsv()

  writeCfgToBridge(cfg)
end

-- ── Movable & Resizable Built-in HUD Layout (single table to preserve LuaJIT 200-local limit) ──
G_HUD = {
  DEFAULTS = {
    bannerX = -1, bannerY = 0.04, bannerScale = 1.0,
    cutsX = 0.012, cutsY = 0.945, cutsScale = 1.0,
    pelotonX = 0.012, pelotonY = 0.72, pelotonScale = 1.0,
    locked = false,
  },
  store = nil,
  mem = {
    bannerX = -1, bannerY = 0.04, bannerScale = 1.0,
    cutsX = 0.012, cutsY = 0.945, cutsScale = 1.0,
    pelotonX = 0.012, pelotonY = 0.72, pelotonScale = 1.0,
    locked = false,
  },
  drag = { activeId = nil, mode = nil, offX = 0, offY = 0, startMx = 0, startMy = 0, startScale = 1.0, prevDown = false },
  COL_GREEN = rgbm(0.12, 0.78, 0.35, 0.94),
  COL_AMBER = rgbm(0.95, 0.76, 0.12, 0.94),
  COL_RED = rgbm(0.88, 0.16, 0.16, 0.94),
  COL_TEAL = rgbm(0.06, 0.16, 0.20, 0.90),
  COL_WHITE = rgbm(0.97, 0.95, 0.90, 1),
  COL_DARK = rgbm(0.05, 0.08, 0.10, 1),
  COL_GOLD = rgbm(0.86, 0.66, 0.26, 0.96),
}
pcall(function()
  if ac.storage then
    G_HUD.store = ac.storage({
      bannerX = G_HUD.DEFAULTS.bannerX,
      bannerY = G_HUD.DEFAULTS.bannerY,
      bannerScale = G_HUD.DEFAULTS.bannerScale,
      cutsX = G_HUD.DEFAULTS.cutsX,
      cutsY = G_HUD.DEFAULTS.cutsY,
      cutsScale = G_HUD.DEFAULTS.cutsScale,
      pelotonX = G_HUD.DEFAULTS.pelotonX,
      pelotonY = G_HUD.DEFAULTS.pelotonY,
      pelotonScale = G_HUD.DEFAULTS.pelotonScale,
      locked = G_HUD.DEFAULTS.locked,
    }, 'gdsp_rs_hud_')
  end
end)

function G_HUD.get(k)
  if G_HUD.store ~= nil and G_HUD.store[k] ~= nil then
    return G_HUD.store[k]
  end
  return G_HUD.mem[k]
end

function G_HUD.set(k, v)
  G_HUD.mem[k] = v
  if G_HUD.store ~= nil then
    pcall(function() G_HUD.store[k] = v end)
  end
end

function G_HUD.reset(onlyId)
  local keys = onlyId
    and { onlyId .. 'X', onlyId .. 'Y', onlyId .. 'Scale' }
    or { 'bannerX', 'bannerY', 'bannerScale', 'cutsX', 'cutsY', 'cutsScale', 'pelotonX', 'pelotonY', 'pelotonScale', 'locked' }
  for _, k in ipairs(keys) do
    G_HUD.set(k, G_HUD.DEFAULTS[k])
  end
end

function G_HUD.readMouse()
  local mpos, mdown, mwheel = nil, false, 0
  if ui and ui.mousePos then
    local ok, p = pcall(ui.mousePos)
    if ok and p then mpos = p end
  end
  if not mpos and ac and ac.getUI then
    local ok, u = pcall(ac.getUI)
    if ok and u and u.mousePos then mpos = u.mousePos end
  end
  if ui and ui.mouseDown then
    local ok, d = pcall(ui.mouseDown, 0)
    if ok and d then mdown = true end
  elseif ac and ac.getUI then
    local ok, u = pcall(ac.getUI)
    if ok and u and u.isMouseLeftKeyDown then mdown = true end
  end
  if ui and ui.mouseWheel then
    local ok, w = pcall(ui.mouseWheel)
    if ok and type(w) == 'number' then mwheel = w end
  elseif ac and ac.getUI then
    local ok, u = pcall(ac.getUI)
    if ok and u and type(u.mouseWheel) == 'number' then mwheel = u.mouseWheel end
  end
  return mpos, mdown, mwheel
end

-- ── Chat Commands ────────────────────────────────────────────────────────────
local function handleChatCommand(msg)
  if type(msg) ~= 'string' then return false end
  local trimmed = msg:lower():match('^%s*(.-)%s*$')
  if trimmed == '!rsdebug' then
    debugOn = not debugOn
    return true
  end
  if trimmed:match('^!rshud') then
    local hcmd = trimmed:match('^!rshud%s+(.+)$') or 'reset'
    if hcmd == 'reset' then
      G_HUD.reset(nil)
    elseif hcmd == 'lock' then
      G_HUD.set('locked', true)
    elseif hcmd == 'unlock' then
      G_HUD.set('locked', false)
    else
      local scVal = tonumber(hcmd:match('^scale%s+([%d%.]+)$'))
      if scVal then
        scVal = clamp(scVal, 0.55, 2.50)
        G_HUD.set('bannerScale', scVal)
        G_HUD.set('cutsScale', scVal)
        G_HUD.set('pelotonScale', scVal)
      end
    end
    return true
  end
  if not trimmed:match('^!green$') and not trimmed:match('^!yellow$') and not trimmed:match('^!rs') then
    return false
  end
  local cmd = trimmed:match('^!rs%s+(.+)$') or (trimmed == '!green' and 'green') or (trimmed == '!yellow' and 'start') or ''
  if cmd == 'green' then
    if canControl() or (cfg.allowP1Green == 1 and localState.mySlot == 1 and localState.inAccelZone) then
      triggerGreen(REASON_ADMIN)
      return true
    end
    return false
  end
  if not canControl() then return false end
  if cmd == 'start' then
    startFormation(REASON_ADMIN)
  elseif cmd == 'ready' then
    callReady()
  elseif cmd == 'reset' then
    commitState(PHASE_IDLE, REASON_ADMIN, clock(), 0, 0, {})
  elseif cmd == 'on' or cmd == 'rolling' then
    local nc = copyCfg(cfg); nc.enabled = 1; broadcastCfg(nc)
  elseif cmd == 'off' or cmd == 'standing' then
    local nc = copyCfg(cfg); nc.enabled = 0; broadcastCfg(nc)
    commitState(PHASE_IDLE, REASON_ADMIN, clock(), 0, 0, {})
  elseif cmd == '1x1' or cmd == '2x2' then
    local nc = copyCfg(cfg); nc.formationMode = cmd; broadcastCfg(nc)
  elseif cmd == 'full' or cmd == 'short' then
    local nc = copyCfg(cfg); nc.startLength = cmd; broadcastCfg(nc)
  elseif cmd == 'test' then
    local nc = copyCfg(cfg); nc.everySession = nc.everySession == 1 and 0 or 1; broadcastCfg(nc)
  elseif cmd == 'clear' then
    clearAllLocalPenalties(false)
  elseif cmd == 'clearall' then
    sendAdminAction(ACT_CLEAR_ALL, NONE, 0)
  elseif cmd == 'resetcuts' then
    sendAdminAction(ACT_RESET_CUTS, NONE, 0)
  elseif cmd == 'cut on' or cmd == 'cut off' then
    local nc = copyCfg(cfg); nc.cutEnabled = (cmd == 'cut on') and 1 or 0; broadcastCfg(nc)
  elseif cmd == 'jump on' or cmd == 'jump off' then
    local nc = copyCfg(cfg); nc.jumpEnabled = (cmd == 'jump on') and 1 or 0; broadcastCfg(nc)
  else
    local paceVal = cmd:match('^pace%s+(%d+)$')
    if paceVal then
      local nc = copyCfg(cfg); nc.paceKmh = tonumber(paceVal); broadcastCfg(nc)
    end
    local cutLim = cmd:match('^cutlimit%s+(%d+)$')
    if cutLim then
      local nc = copyCfg(cfg); nc.cutMaxBeforePenalty = tonumber(cutLim); broadcastCfg(nc)
    end
    local trigVal = cmd:match('^trigger%s+(%a+)$')
    if trigVal == 'auto' or trigVal == 'manual' or trigVal == 'both' then
      local nc = copyCfg(cfg); nc.greenTrigger = trigVal; broadcastCfg(nc)
    end
    local afVal = cmd:match('^autoformation%s+(%a+)$')
    if afVal == 'on' or afVal == '1' or afVal == 'yes' then
      local nc = copyCfg(cfg); nc.autoFormation = 1; broadcastCfg(nc)
    elseif afVal == 'off' or afVal == '0' or afVal == 'no' then
      local nc = copyCfg(cfg); nc.autoFormation = 0; broadcastCfg(nc)
    end
    local limVal = cmd:match('^limiter%s+(%a+)$')
    if limVal == 'limiter' or limVal == 'hard' or limVal == 'off' then
      local nc = copyCfg(cfg); nc.limiterMode = limVal; broadcastCfg(nc)
    end
    -- Pace car IA : !rs aipace off | !rs aipace on [nom] | !rs aipace 90
    local aiVal = cmd:match('^aipace%s+(.*)$')
    if aiVal then
      local nc = copyCfg(cfg)
      local arg = aiVal:match('^%s*(.-)%s*$')
      local modeArg, rest = arg:match('^(%a+)%s*(.*)$')
      local speedArg = tonumber(modeArg)
      if modeArg == 'off' then
        nc.aiPaceMode = 'off'
      elseif modeArg == 'on' or modeArg == 'any' then
        nc.aiPaceMode = 'any'
        if rest ~= '' then nc.aiPaceName = rest end
      elseif modeArg == 'grid' then
        nc.aiPaceMode = 'grid'
        if rest ~= '' then nc.aiPaceName = rest end
      elseif modeArg == 'ghost' then
        nc.aiPaceMode = 'ghost'
        if rest ~= '' then nc.aiPaceModel = rest end
      elseif speedArg then
        nc.aiPaceMode = nc.aiPaceMode == 'off' and 'any' or nc.aiPaceMode
        nc.aiPaceKmh = speedArg
      else
        return true
      end
      broadcastCfg(nc)
      G_AI.gaveUp = false
      pcall(ac.setMessage, 'PACE CAR IA', tostring(nc.aiPaceMode) .. ' — ' .. tostring(nc.aiPaceName) .. ' @ ' .. tostring(nc.aiPaceKmh) .. ' km/h', 'info', 4)
      return true
    end
    local stewTarget = cmd:match('^steward%s+(.+)$')
    if stewTarget then
      local q = stewTarget:lower():gsub('^%s+', ''):gsub('%s+$', '')
      if q == 'off' or q == 'none' or q == 'clear' then
        sendAdminAction(ACT_SET_STEWARD, NONE, 0)
      else
        local count = sim and sim.carsCount or 0
        for i = 0, count - 1 do
          local c = ac.getCar(i)
          if c and c.isConnected then
            local dn = tostring(ac.getDriverName(c.index) or ''):lower()
            local cid = safeCarId(c):lower()
            if dn:find(q, 1, true) or cid:find(q, 1, true) then
              sendAdminAction(ACT_SET_STEWARD, c.sessionID, 1)
              break
            end
          end
        end
      end
    end
  end
  return true
end

if not pcall(ac.onOutgoingChatMessage, handleChatCommand) then
  pcall(ac.onChatMessage, function(msg, sender)
    if sender == 0 then handleChatCommand(msg) end
  end)
end

pcall(ac.onCarCollision, 0, function()
  lastContact = uiTime
end)

-- ── Main Loop ────────────────────────────────────────────────────────────────
local function guard(fn)
  return function(...)
    local ok, err = pcall(fn, ...)
    if not ok and err ~= lastError then
      lastError = tostring(err)
      safeLog('error: ' .. lastError)
    end
  end
end

local function getDesiredHudFlag(now)
  if not ac.FlagType then return 0 end
  if pen.disqualified then return ac.FlagType.Stop or 5 end
  if pen.active then return ac.FlagType.ReturnToPits or 8 end
  if cfg.enabled == 1 and S.phase == PHASE_GREEN and (now - S.tStart) < 4500 then
    return ac.FlagType.Start or 1
  end
  if cfg.enabled == 1 and (S.phase == PHASE_FORMATION or S.phase == PHASE_READY or S.phase == PHASE_CAUTION) then
    if localState.inAccelZone and (math.floor(uiTime * 4) % 2 == 0) then
      return ac.FlagType.Start or 1
    end
    return ac.FlagType.Caution or 2
  end
  if uiTime < pen.cutWarnUntil then
    return ac.FlagType.Unsportsmanlike or 10
  end
  return ac.FlagType.None or 0
end

local function updateRaceFlagOverride(now)
  if not ac.FlagType then return end
  local target = ac.FlagType.None or 0
  if pen.disqualified then
    target = ac.FlagType.Stop or 5
  elseif pen.active then
    target = ac.FlagType.ReturnToPits or 8
  elseif cfg.enabled == 1 and (S.phase == PHASE_FORMATION or S.phase == PHASE_READY or S.phase == PHASE_CAUTION) then
    target = ac.FlagType.Caution or 2
  elseif cfg.enabled == 1 and S.phase == PHASE_GREEN and (now - S.tStart) < 4500 then
    target = ac.FlagType.Start or 1
  end
  if target ~= lastOverrideFlag then
    lastOverrideFlag = target
    pcall(function()
      if physics.overrideRacingFlag then physics.overrideRacingFlag(target) end
    end)
  end
end

-- ── Etat publie vers le site (page « En place ») ─────────────────────────────
-- Le site ajoute a la fin du script servi la table globale __GDSP_RS_SERVED__
-- (emplacement, URL d'envoi, empreinte des reglages ; aucun secret). Un seul pilote par serveur
-- (le plus petit identifiant connecte) envoie toutes les 30 s ce que le script
-- applique vraiment : version, emplacement, seance, phase et reglages effectifs.
-- Table globale, comme G_AI et G_HUD : le bloc principal est a la limite des
-- 200 variables locales.
G_ST = { nextAt = 8, interval = 30, inFlight = false, sent = 0, lastErr = nil, penNative = nil,
  events = {}, evInFlight = false, evNextAt = 0, evSeq = 0 }

-- Journal des penalites : chaque pilote envoie les siennes au site, pour la
-- Commission (temps ajoutes, disqualifications, penalites purgees ou non).
G_ST.REASONS = { [1] = 'cut', [2] = 'jump', [3] = 'formation', [4] = 'escalated', [5] = 'admin' }

function G_ST.event(action, penalty, reasonCode, why, value)
  if #G_ST.events >= 30 then table.remove(G_ST.events, 1) end
  G_ST.evSeq = G_ST.evSeq + 1
  local me = ac.getCar(0)
  G_ST.events[#G_ST.events + 1] = {
    seq = G_ST.evSeq,
    action = action,
    penalty = penalty,
    reason = G_ST.REASONS[tonumber(reasonCode) or 0] or '',
    why = tostring(why or ''),
    value = tonumber(value) or 0,
    lap = me and tonumber(me.lapCount) or 0,
    sessionTimeMs = math.floor(clock()),
    cuts = pen.cuts or 0,
    totalTimeSec = pen.totalTimePenaltySec or 0,
    native = G_ST.penNative,
  }
end

function G_ST.served()
  local ok, t = pcall(function() return __GDSP_RS_SERVED__ end)
  if ok and type(t) == 'table' then return t end
  return nil
end

function G_ST.str(name)
  local fn = type(ac) == 'table' and ac[name] or nil
  if type(fn) ~= 'function' then return nil end
  local ok, r = pcall(fn)
  if ok and type(r) == 'string' and r ~= '' then return r end
  return nil
end

function G_ST.json(v, depth)
  depth = depth or 0
  local tv = type(v)
  if tv == 'number' then
    if v ~= v or v == math.huge or v == -math.huge then return 'null' end
    if math.floor(v) == v and math.abs(v) < 1e15 then return string.format('%d', v) end
    return string.format('%.6g', v)
  elseif tv == 'boolean' then
    return v and 'true' or 'false'
  elseif tv == 'string' then
    return '"' .. (v:gsub('[%c"\\]', function(c)
      if c == '"' then return '\\"' elseif c == '\\' then return '\\\\' end
      return string.format('\\u%04x', string.byte(c))
    end)) .. '"'
  elseif tv == 'table' and depth < 4 then
    local parts = {}
    if v[1] ~= nil then
      for i = 1, #v do parts[i] = G_ST.json(v[i], depth + 1) end
      return '[' .. table.concat(parts, ',') .. ']'
    end
    local keys = {}
    for k in pairs(v) do if type(k) == 'string' then keys[#keys + 1] = k end end
    table.sort(keys)
    for _, k in ipairs(keys) do
      parts[#parts + 1] = G_ST.json(k) .. ':' .. G_ST.json(v[k], depth + 1)
    end
    return '{' .. table.concat(parts, ',') .. '}'
  end
  return 'null'
end

function G_ST.isReporter()
  local me = ac.getCar(0)
  if not me then return false end
  for id in pairs(activeCars()) do
    if id < me.sessionID then return false end
  end
  return true
end

function G_ST.payload()
  local served = G_ST.served() or {}
  local me = ac.getCar(0)
  local nCars = 0
  for _ in pairs(activeCars()) do nCars = nCars + 1 end
  return {
    v = VERSION,
    slot = served.slot,
    label = served.label,
    configHash = served.configHash,
    servedAt = served.servedAt,
    server = G_ST.str('getServerName') or tostring(simField('serverName') or ''),
    track = G_ST.str('getTrackID') or '',
    layout = G_ST.str('getTrackLayout') or '',
    csp = tostring(build),
    online = sim.isOnlineRace == true,
    session = tonumber(sessionType()) or -1,
    sessionIndex = tonumber(sim.currentSessionIndex) or -1,
    phase = S.phase,
    seq = S.seq,
    cars = nCars,
    reporter = me and me.sessionID or -1,
    rolling = isRollingSessionActive(),
    jump = isJumpSessionActive(),
    cuts = isCutSessionActive(),
    cutLines = #G_AI.cutLines(),
    penaltyNative = G_ST.penNative,
    ghostPace = cfg.aiPaceMode ~= 'ghost' and '' or (G_AI.ghost.node and 'ok' or (G_AI.ghost.failed and 'absent' or '')),
    cfg = cfg,
  }
end

function G_ST.flushEvents()
  if #G_ST.events == 0 then return end
  if G_ST.evInFlight and uiTime - (G_ST.evSentAt or 0) > 20 then G_ST.evInFlight = false end
  if G_ST.evInFlight or uiTime < G_ST.evNextAt then return end
  local served = G_ST.served()
  local url = served and type(served.penaltyUrl) == 'string' and served.penaltyUrl or ''
  if url == '' then G_ST.events = {} return end
  local okWeb, post = pcall(function() return web.post end)
  if not okWeb or type(post) ~= 'function' then return end
  local me = ac.getCar(0)
  local batch = {}
  for i = 1, math.min(#G_ST.events, 10) do batch[i] = G_ST.events[i] end
  local okBody, body = pcall(function()
    return G_ST.json({
      v = VERSION,
      slot = served.slot,
      server = G_ST.str('getServerName') or tostring(simField('serverName') or ''),
      track = G_ST.str('getTrackID') or '',
      session = tonumber(sessionType()) or -1,
      sessionIndex = tonumber(sim.currentSessionIndex) or -1,
      driver = me and tostring(ac.getDriverName(me.index) or '') or '',
      car = safeCarId(me),
      sessionId = me and me.sessionID or -1,
      events = batch,
    })
  end)
  if not okBody then G_ST.events = {} return end
  local lastSeq = batch[#batch].seq
  G_ST.evInFlight, G_ST.evSentAt, G_ST.evNextAt = true, uiTime, uiTime + 2
  local okSend = pcall(post, url, { ['Content-Type'] = 'application/json', ['User-Agent'] = VERSION }, body, function(err)
    G_ST.evInFlight = false
    if err then
      G_ST.evNextAt = uiTime + 10
      return
    end
    local keep = {}
    for _, e in ipairs(G_ST.events) do if e.seq > lastSeq then keep[#keep + 1] = e end end
    G_ST.events = keep
  end)
  if not okSend then G_ST.evInFlight = false end
end

function G_ST.tick()
  pcall(G_ST.flushEvents)
  -- Une reponse qui ne vient jamais ne doit pas bloquer les envois suivants.
  if G_ST.inFlight and uiTime - (G_ST.sentAt or 0) > 20 then G_ST.inFlight = false end
  if G_ST.inFlight or uiTime < G_ST.nextAt then return end
  G_ST.nextAt = uiTime + G_ST.interval
  local served = G_ST.served()
  if not served or type(served.statusUrl) ~= 'string' or served.statusUrl == '' then return end
  local okWeb, post = pcall(function() return web.post end)
  if not okWeb or type(post) ~= 'function' then return end
  if not G_ST.isReporter() then return end
  local okBody, body = pcall(function() return G_ST.json(G_ST.payload()) end)
  if not okBody then
    G_ST.lastErr = tostring(body)
    return
  end
  local headers = { ['Content-Type'] = 'application/json', ['User-Agent'] = VERSION }
  G_ST.inFlight, G_ST.sentAt = true, uiTime
  local okSend = pcall(post, served.statusUrl, headers, body, function(err)
    G_ST.inFlight = false
    if err then G_ST.lastErr = tostring(err) else G_ST.sent = G_ST.sent + 1 end
  end)
  if not okSend then G_ST.inFlight = false end
end

script = script or {}

function script.update(dt)
  guard(function()
    uiTime = uiTime + dt
    local now = clock()
    local curSess = sim and sim.currentSessionIndex or -1
    if now < lastClock - 3000 or curSess ~= lastSessionIdx then
      onSessionReset()
    end
    lastClock = now
    lastSessionIdx = curSess

    if not greeted and sendStateEvt and accessStateEvt and uiTime > 0.8 then
      greeted = true
      local p = accessStateEvt()
      p.seq, p.tStart, p.s0, p.phase, p.reason, p.flags, p.n = 0, 0, 0, PHASE_IDLE, 0, 0, 0
      for i = 0, ORDER_MAX - 1 do p.order[i] = NONE end
      sendStateEvt(nil, false)
    end

    if resync.from ~= nil then
      if uiTime - resync.at > 5 then
        resync.from = nil
      elseif uiTime - resync.at >= 0.3 then
        -- Un seul pilote repond : le plus petit identifiant connecte, hors nouveau venu.
        local me0 = ac.getCar(0)
        local mySid, lowest = me0 and me0.sessionID or nil, nil
        for id in pairs(activeCars()) do
          if id ~= resync.from and (lowest == nil or id < lowest) then lowest = id end
        end
        if mySid ~= nil and mySid == lowest then
          if S.seq > 0 then outboxStateDirty = true end
          if cfgSeq > 0 then outboxCfgDirty = true end
        end
        resync.from = nil
      end
    end

    resync.tick()
    flushOutbox()
    processBridgeCommands()
    pcall(G_ST.tick)

    if not isAnySystemActive() then
      if S.seq > 0 and S.phase ~= PHASE_IDLE then
        resetAll()
      end
      return
    end

    local cars = activeCars()
    local me = ac.getCar(0)
    if not me then return end

    if cfg.enabled == 1 and (S.phase == PHASE_FORMATION or S.phase == PHASE_READY or S.phase == PHASE_CAUTION) then
      updateCarDistances(cars)
      G_AI.updatePlaces(cars)
    end

    local rank = 0
    for id in pairs(cars) do
      if id < me.sessionID then rank = rank + 1 end
    end

    -- Auto-formation : lance le tour de formation tout seul après un délai
    -- ...mais jamais avant l'extinction des feux d'AC (voitures encore bloquées sur la grille).
    if S.phase == PHASE_IDLE and cfg.autoFormation == 1 and cfg.enabled == 1
      and not (sessionType() == RACE and (sim.timeToSessionStart or 0) > 0) then
      local nCars = 0
      for _ in pairs(cars) do nCars = nCars + 1 end
      if nCars > 0 then
        if not autoFormationIdleSince then autoFormationIdleSince = now end
        if now - autoFormationIdleSince >= 5000 then
          startFormation(REASON_AUTO)
          autoFormationIdleSince = nil
        end
      else
        autoFormationIdleSince = nil
      end
    end

    if isRollingSessionActive() then
      if S.phase == PHASE_IDLE then
        checkLightsOut(cars, now)
      end
      controlFormation(cars, rank)
      resync.relay(rank)
      G_AI.update(cars)
      updateLocalFormation(cars, dt)
    else
      if localState.limiterActive then
        pcall(physics.forceUserThrottleFor, 0.001, me.gas)
        localState.limiterActive = false
      end
    end

    updateStandingJumpStart(me)
    updateTrackCuts(me, dt)
    updateActiveStewardPenalty(me, dt)
    updateRaceFlagOverride(now)
    flushOutbox()
  end)()
end

-- ── Built-In Fallback HUD (for drivers without the CM Lua App) ────────────────
function G_HUD.drawCentered(txt, sz, cx, y, col)
  local w = ui.measureDWriteText and ui.measureDWriteText(txt, sz).x or (#txt * sz * 0.52)
  ui.dwriteDrawText(txt, sz, vec2(cx - w / 2, y), col)
end

function G_HUD.computeWidgetBox(id, baseW, baseH, win, mpos, mdown, mwheel, justPressed)
  local sc = clamp(tonumber(G_HUD.get(id .. 'Scale')) or 1.0, 0.55, 2.50)
  local w = math.min(baseW * sc, math.max(60, win.x - 16))
  local h = math.min(baseH * sc, math.max(24, win.y - 16))
  local nx = tonumber(G_HUD.get(id .. 'X'))
  local ny = tonumber(G_HUD.get(id .. 'Y'))
  local x = (not nx or nx < 0) and ((win.x - w) * 0.5) or (nx * win.x)
  local y = (ny or 0.04) * win.y
  local maxX = math.max(4, win.x - w - 4)
  local maxY = math.max(4, win.y - h - 4)
  x = clamp(x, 4, maxX)
  y = clamp(y, 4, maxY)

  local hovered = false
  local locked = G_HUD.get('locked') == true
  if mpos and not locked then
    local mx, my = mpos.x, mpos.y
    local btnSz = clamp(16 * (win.y / 1080), 13, 22)
    local btnY = (y >= btnSz + 6) and (y - btnSz - 3) or (y + 2)
    local plusX = x + w - btnSz - 2
    local minusX = plusX - btnSz - 2
    local resetX = minusX - btnSz - 2
    local gripSz = clamp(16 * (win.y / 1080), 12, 22)

    local inBody = mx >= x and mx <= x + w and my >= y and my <= y + h
    local inBar = (my >= btnY and my <= btnY + btnSz and mx >= resetX and mx <= plusX + btnSz)
    hovered = inBody or inBar

    if justPressed and hovered and not G_HUD.drag.activeId then
      if my >= btnY and my <= btnY + btnSz then
        if mx >= plusX and mx <= plusX + btnSz then
          sc = clamp(sc + 0.12, 0.55, 2.50)
          G_HUD.set(id .. 'Scale', sc)
          return x, y, math.min(baseW * sc, win.x - 16), math.min(baseH * sc, win.y - 16), sc, true
        elseif mx >= minusX and mx <= minusX + btnSz then
          sc = clamp(sc - 0.12, 0.55, 2.50)
          G_HUD.set(id .. 'Scale', sc)
          return x, y, math.min(baseW * sc, win.x - 16), math.min(baseH * sc, win.y - 16), sc, true
        elseif mx >= resetX and mx <= resetX + btnSz then
          G_HUD.reset(id)
          sc = clamp(tonumber(G_HUD.get(id .. 'Scale')) or 1.0, 0.55, 2.50)
          local rnx = tonumber(G_HUD.get(id .. 'X'))
          local rny = tonumber(G_HUD.get(id .. 'Y'))
          local rw = math.min(baseW * sc, math.max(60, win.x - 16))
          local rh = math.min(baseH * sc, math.max(24, win.y - 16))
          local rx = (not rnx or rnx < 0) and ((win.x - rw) * 0.5) or (rnx * win.x)
          local ry = (rny or 0.04) * win.y
          return clamp(rx, 4, math.max(4, win.x - rw - 4)), clamp(ry, 4, math.max(4, win.y - rh - 4)), rw, rh, sc, true
        end
      end

      if inBody then
        if mx >= x + w - gripSz and my >= y + h - gripSz then
          G_HUD.drag.activeId = id
          G_HUD.drag.mode = 'resize'
          G_HUD.drag.startMx = mx
          G_HUD.drag.startMy = my
          G_HUD.drag.startScale = sc
        else
          G_HUD.drag.activeId = id
          G_HUD.drag.mode = 'move'
          G_HUD.drag.offX = mx - x
          G_HUD.drag.offY = my - y
        end
      end
    elseif G_HUD.drag.activeId == id and mdown then
      if G_HUD.drag.mode == 'move' then
        x = clamp(mx - G_HUD.drag.offX, 4, maxX)
        y = clamp(my - G_HUD.drag.offY, 4, maxY)
        G_HUD.set(id .. 'X', x / math.max(1, win.x))
        G_HUD.set(id .. 'Y', y / math.max(1, win.y))
      elseif G_HUD.drag.mode == 'resize' then
        local dw = (mx - G_HUD.drag.startMx) / math.max(40, baseW)
        local dh = (my - G_HUD.drag.startMy) / math.max(24, baseH)
        -- droite/bas = grandit, gauche/haut = rapetisse (les deux sens)
        sc = clamp(G_HUD.drag.startScale + dw + dh, 0.55, 2.50)
        G_HUD.set(id .. 'Scale', sc)
        w = math.min(baseW * sc, math.max(60, win.x - 16))
        h = math.min(baseH * sc, math.max(24, win.y - 16))
        x = clamp(x, 4, math.max(4, win.x - w - 4))
        y = clamp(y, 4, math.max(4, win.y - h - 4))
      end
    elseif hovered and mwheel ~= 0 and not G_HUD.drag.activeId then
      sc = clamp(sc + (mwheel > 0 and 0.08 or -0.08), 0.55, 2.50)
      G_HUD.set(id .. 'Scale', sc)
      w = math.min(baseW * sc, math.max(60, win.x - 16))
      h = math.min(baseH * sc, math.max(24, win.y - 16))
    end
  end

  return x, y, w, h, sc, hovered
end

function G_HUD.drawControls(id, x, y, w, h, win, hovered)
  if G_HUD.get('locked') == true then return end
  if not hovered and G_HUD.drag.activeId ~= id then return end
  local goldCol = rgbm(0.85, 0.64, 0.28, 0.92)
  local bgCol = rgbm(0.05, 0.14, 0.18, 0.92)
  if ui.drawRect then
    ui.drawRect(vec2(x, y), vec2(x + w, y + h), goldCol, 6, 1.5)
  end
  if ui.drawLine then
    ui.drawLine(vec2(x + w - 12, y + h - 3), vec2(x + w - 3, y + h - 12), goldCol, 1.8)
    ui.drawLine(vec2(x + w - 7, y + h - 3), vec2(x + w - 3, y + h - 7), goldCol, 1.8)
  end
  local btnSz = clamp(16 * (win.y / 1080), 13, 22)
  local btnY = (y >= btnSz + 6) and (y - btnSz - 3) or (y + 2)
  local plusX = x + w - btnSz - 2
  local minusX = plusX - btnSz - 2
  local resetX = minusX - btnSz - 2
  local labels = { { resetX, 'R' }, { minusX, '-' }, { plusX, '+' } }
  for _, b in ipairs(labels) do
    ui.drawRectFilled(vec2(b[1], btnY), vec2(b[1] + btnSz, btnY + btnSz), bgCol, 3)
    if ui.drawRect then ui.drawRect(vec2(b[1], btnY), vec2(b[1] + btnSz, btnY + btnSz), goldCol, 3, 1) end
    ui.dwriteDrawText(b[2], math.max(9, btnSz * 0.68), vec2(b[1] + btnSz * 0.28, btnY + btnSz * 0.12), goldCol)
  end
end

function script.drawUI()
  guard(function()
    local win = ui.windowSize()
    if uiTime < 14 then
      ui.dwriteDrawText(string.format('%s active (CSP %s)', VERSION, tostring(build)), 13, vec2(12, 10), rgbm(1, 1, 1, 0.7))
    end
    if debugOn then
      ui.dwriteDrawText(string.format('RS start=%d phase=%d cuts=%d/%d pen=%s timeAdd=%ds',
        cfg.enabled, S.phase, pen.cuts, cfg.cutMaxBeforePenalty, pen.active and pen.active.kind or 'none', pen.totalTimePenaltySec),
        13, vec2(12, 28), G_HUD.COL_AMBER)
    end

    if not isAnySystemActive() then return end

    local hudFlag = getDesiredHudFlag(clock())
    if hudFlag and hudFlag > 0 and ui.drawRaceFlag then
      pcall(ui.drawRaceFlag, hudFlag)
    end

    if cfg.hideHudWhenAppOpen == 1 and bridge and bridge.appVisible == 1 and appRecentlyAlive(bridge) then
      return
    end

    local mpos, mdown, mwheel = G_HUD.readMouse()
    if not mdown then
      G_HUD.drag.activeId = nil
      G_HUD.drag.mode = nil
    end
    local justPressed = mdown and not G_HUD.drag.prevDown

    local k = win.y / 1080
    local showGreen = cfg.showStartBanner == 1 and cfg.enabled == 1 and S.phase == PHASE_GREEN and (clock() - S.tStart) < 4500
    local showFormation = cfg.showStartBanner == 1 and cfg.enabled == 1 and (S.phase == PHASE_FORMATION or S.phase == PHASE_READY or S.phase == PHASE_CAUTION)
    local inFormation = (S.phase == PHASE_FORMATION or S.phase == PHASE_READY or S.phase == PHASE_CAUTION)
    local hasPenaltyCard = (pen.active ~= nil) or (pen.note ~= nil and uiTime < pen.note.untilT)

    if showGreen or showFormation or hasPenaltyCard then
      local me = ac.getCar(0)
      local warn = nil
      if showFormation then
        warn = localState.passWarn and 'NE DEPASSEZ PAS / DROP BACK!'
          or localState.speedWarn and 'RALENTIR / TOO FAST!'
          or localState.laneWarn and ('RESTEZ EN ' .. (localState.myLane == 1 and 'FILE GAUCHE' or (localState.myLane == 2 and 'FILE DROITE' or 'FILE INDIENNE')))
          or localState.lagWarn and 'RESSERREZ L\'ECART / CLOSE GAP'
          or nil
      end
      local formH = (showFormation and warn) and 100 or 70
      local mainH = showGreen and 56 or (showFormation and formH or 0)
      local penH = pen.active and 80 or ((pen.note and uiTime < pen.note.untilT) and 42 or 0)
      local gapH = (mainH > 0 and penH > 0) and 6 or 0
      local baseBW, baseBH = 380 * k, (mainH + gapH + penH) * k
      local bx, by, bw, bh, bSc, bHov = G_HUD.computeWidgetBox('banner', baseBW, math.max(30 * k, baseBH), win, mpos, mdown, mwheel, justPressed)
      -- le contenu suit la largeur réelle du cadre : rien ne dépasse, rien n'est rogné
      local kb = bw / 380 -- echelle commune largeur/hauteur : contenu = cadre (k * sc)
      local cx = bx + bw * 0.5
      local cy = by
      if ui.pushClipRect then pcall(ui.pushClipRect, vec2(bx, by), vec2(bx + bw, by + bh)) end

      if showGreen then
        ui.drawRectFilled(vec2(bx, cy), vec2(bx + bw, cy + 56 * kb), rgbm(0.04, 0.22, 0.10, 0.95), 8 * kb)
        ui.drawRectFilled(vec2(bx, cy), vec2(bx + bw, cy + 17 * kb), G_HUD.COL_GREEN, 8 * kb)
        G_HUD.drawCentered('GREEN FLAG — EN COURSE', 11 * kb, cx, cy + 2.5 * kb, G_HUD.COL_DARK)
        G_HUD.drawCentered('DRAPEAU VERT — EN COURSE', 16 * kb, cx, cy + 20 * kb, G_HUD.COL_WHITE)
        G_HUD.drawCentered('Limiteur coupé · Compteur personnel actif', 9 * kb, cx, cy + 41 * kb, G_HUD.COL_GREEN)
        cy = cy + 60 * kb
      elseif showFormation then
        local title = (S.phase == PHASE_READY or localState.inAccelZone)
          and (localState.inAccelZone and 'ACCELERATION ZONE — PREPARE' or 'ONE TO GO — FORM UP')
          or ('ROLLING START ' .. cfg.formationMode:upper())
        if cfg.startLength == 'full' then
          local ghost = cfg.aiPaceMode == 'ghost'
          title = ({ fast = ghost and string.format('DEPART LANCE — SUIVEZ LE PACE CAR A %d km/h', cfg.paceKmh)
                       or string.format('DEPART LANCE — %d%% DU TOUR A %d km/h', cfg.fastPct, cfg.fastKmh),
                     slow = string.format('REGROUPEMENT — %d km/h', ghost and cfg.paceKmh or cfg.slowKmh),
                     wait = 'VERT AU PASSAGE DE LA LIGNE DU LEADER' })[RS.stage.stage] or title
        end
        if localState.placeLost then title = 'PLACE PERDUE — RESTEZ AU FOND JUSQU\'AU VERT' end
        if G_AI.ghost.pitIn and not localState.placeLost and S.phase ~= PHASE_CAUTION then title = 'LE PACE CAR RENTRE — VERT A LA LIGNE' end
        local bgHeader = localState.inAccelZone and G_HUD.COL_GREEN or G_HUD.COL_GOLD
        ui.drawRectFilled(vec2(bx, cy), vec2(bx + bw, cy + formH * kb), G_HUD.COL_TEAL, 8 * kb)
        ui.drawRect(vec2(bx, cy), vec2(bx + bw, cy + formH * kb), G_HUD.COL_GOLD, 8 * kb, 1.5)
        ui.drawRectFilled(vec2(bx, cy), vec2(bx + bw, cy + 24 * kb), bgHeader, 8 * kb)
        G_HUD.drawCentered(title, 14 * kb, cx, cy + 5 * kb, G_HUD.COL_DARK)

        local laneLabel = localState.placeLost and 'LAISSEZ PASSER' or localState.myLane == 1 and 'FILE GAUCHE' or (localState.myLane == 2 and 'FILE DROITE' or 'FILE INDIENNE')
        local followTxt = localState.placeLost and 'FOND DU PELOTON' or localState.targetName and ('SUIVRE: ' .. localState.targetName) or 'VOUS MENEZ'
        G_HUD.drawCentered(string.format('P%d  |  %s  |  %s', localState.mySlot, laneLabel, followTxt), 11 * kb, cx, cy + 30 * kb, G_HUD.COL_WHITE)

        -- Tour complet : pas de distance calculee, le vert tombe au passage de la ligne.
        local greenTxt = cfg.startLength ~= 'full' and string.format('Vert dans %d m', math.floor(localState.distRemainingM + 0.5))
          or (cfg.greenTrigger == 'manual' and 'Vert donné par la direction' or 'Vert à la ligne')
        local speedTxt = string.format('%d / %d km/h%s  |  %s',
          math.floor((me and me.speedKmh or 0) + 0.5),
          math.floor(localState.allowedKmh + 0.5),
          localState.limiterActive and ' [LIM]' or '',
          greenTxt)
        G_HUD.drawCentered(speedTxt, 12 * kb, cx, cy + 46 * kb, (localState.speedWarn or localState.passWarn) and G_HUD.COL_RED or G_HUD.COL_AMBER)

        if warn then
          ui.drawRectFilled(vec2(bx + 6 * kb, cy + 70 * kb), vec2(bx + bw - 6 * kb, cy + 96 * kb), G_HUD.COL_RED, 6 * kb)
          G_HUD.drawCentered(warn, 12 * kb, cx, cy + 76 * kb, G_HUD.COL_WHITE)
        end
        cy = cy + formH * kb
      end
      if mainH > 0 and penH > 0 then cy = cy + gapH * kb end

      if pen.active then
        local me2 = ac.getCar(0)
        local lapsLeft = math.max(0, pen.active.deadlineLap - (me2 and me2.lapCount or 0))
        local isSG = pen.active.kind == 'stop_and_go'
        local nQ = pen.queue and #pen.queue or 0
        local hdrTxt = isSG and 'STOP & GO OBLIGATOIRE' or 'DRIVE-THROUGH OBLIGATOIRE'
        if nQ > 0 then hdrTxt = hdrTxt .. '  (+' .. nQ .. ' EN ATTENTE)' end
        ui.drawRectFilled(vec2(bx, cy), vec2(bx + bw, cy + 80 * kb), rgbm(0.30, 0.05, 0.05, 0.95), 8 * kb)
        ui.drawRectFilled(vec2(bx, cy), vec2(bx + bw, cy + 17 * kb), G_HUD.COL_RED, 8 * kb)
        G_HUD.drawCentered(hdrTxt, 11 * kb, cx, cy + 2.5 * kb, G_HUD.COL_WHITE)
        if isSG then
          local left = math.max(0, pen.active.holdSec - pen.active.holdElapsed)
          G_HUD.drawCentered(string.format('STOP & GO (%ds)', pen.active.holdSec), 15 * kb, cx, cy + 20 * kb, G_HUD.COL_WHITE)
          G_HUD.drawCentered(string.format('ARRET EN COURS : %.1fs RESTANT — RESTEZ IMMOBILE', left), 9 * kb, cx, cy + 37 * kb, G_HUD.COL_WHITE)
          local frac = clamp(pen.active.holdElapsed / math.max(0.1, pen.active.holdSec), 0, 1)
          ui.drawRectFilled(vec2(bx + 10 * kb, cy + 48 * kb), vec2(bx + bw - 10 * kb, cy + 53 * kb), rgbm(0.2, 0.2, 0.2, 0.8), 3 * kb)
          ui.drawRectFilled(vec2(bx + 10 * kb, cy + 48 * kb), vec2(bx + 10 * kb + (bw - 20 * kb) * frac, cy + 53 * kb), G_HUD.COL_GREEN, 3 * kb)
        else
          G_HUD.drawCentered(string.format('DRIVE-THROUGH — %d TOUR(S) RESTANT(S)', lapsLeft), 14 * kb, cx, cy + 22 * kb, G_HUD.COL_WHITE)
        end
        local ESC_LBL = { stop_and_go = 'Stop & Go', drive_through = 'Drive-through', teleport_pits = 'Retour aux stands', black_flag = 'Drapeau noir', time_penalty = '+temps' }
        local escTxt = 'Sinon : ' .. (ESC_LBL[pen.active.escKind] or 'pénalité') .. ' — délai : ' .. lapsLeft .. ' tour(s)'
        ui.drawRectFilled(vec2(bx + 6 * kb, cy + 60 * kb), vec2(bx + bw - 6 * kb, cy + 75 * kb), G_HUD.COL_RED, 5 * kb)
        G_HUD.drawCentered(escTxt, 9 * kb, cx, cy + 64 * kb, G_HUD.COL_WHITE)
        cy = cy + 84 * kb
      elseif pen.note and uiTime < pen.note.untilT then
        ui.drawRectFilled(vec2(bx, cy), vec2(bx + bw, cy + 42 * kb), G_HUD.COL_AMBER, 8 * kb)
        G_HUD.drawCentered(pen.note.title .. ' — ' .. pen.note.why, 15 * kb, cx, cy + 11 * kb, G_HUD.COL_DARK)
      end

      if ui.popClipRect then pcall(ui.popClipRect) end
      -- boutons R - + et cadre : dessines hors du clip, sinon ils sont coupes en haut
      G_HUD.drawControls('banner', bx, by, bw, bh, win, bHov)
    end

    local showCutsWidget = (isCutSessionActive() or pen.totalTimePenaltySec > 0 or pen.active ~= nil)
    -- compteur cuts en jeu : masquable depuis le reglage du HUD (bridge.hideBanner = 1)
    if showCutsWidget and cfg.showCutCounter == 1 and not (bridge and bridge.hideBanner == 1) then
      local canViewPeloton, _, pelotonRoleLabel = canViewPelotonCuts()
      if canViewPeloton and not inFormation then
        local gridRows = {}
        local count = sim and sim.carsCount or 0
        for i = 0, count - 1 do
          local c = ac.getCar(i)
          if c and c.isConnected then
            local rec = stewardRecords[c.sessionID]
            if rec and (rec.cuts > 0 or rec.penKind > 0 or rec.timeAddedSec > 0 or rec.dq) then
              local pTag = rec.dq and 'DQ'
                or (rec.penKind == PEN_STOP_AND_GO and string.format('S&G(%dt)', rec.lapsLeft))
                or (rec.penKind == PEN_DRIVE_THROUGH and string.format('DT(%dt)', rec.lapsLeft))
                or 'OK'
              local addTag = rec.timeAddedSec > 0 and string.format(' +%ds', rec.timeAddedSec) or ''
              gridRows[#gridRows + 1] = {
                pos = c.racePosition or (i + 1),
                txt = string.format('P%d %s : %d cuts | %s%s', c.racePosition or (i + 1), ac.getDriverName(c.index), rec.cuts, pTag, addTag),
                alert = rec.dq or rec.penKind > 0 or rec.timeAddedSec > 0,
              }
            end
          end
        end
        table.sort(gridRows, function(a, b) return a.pos < b.pos end)

        local maxShown = math.min(#gridRows, 6)
        if maxShown > 0 then
          local basePW, basePH = 360 * k, (24 + maxShown * 18) * k
          local px, py, pw, ph, pSc, pHov = G_HUD.computeWidgetBox('peloton', basePW, basePH, win, mpos, mdown, mwheel, justPressed)
          local kp = k * pSc
          ui.drawRectFilled(vec2(px, py), vec2(px + pw, py + ph), rgbm(0.06, 0.16, 0.20, 0.88), 6 * kp)
          ui.drawRectFilled(vec2(px, py), vec2(px + pw, py + 20 * kp), G_HUD.COL_GOLD, 6 * kp)
          ui.dwriteDrawText('CUTS & PENALITES PELOTON — ' .. tostring(pelotonRoleLabel or 'SAFETY CAR'), 11 * kp, vec2(px + 8 * kp, py + 4 * kp), G_HUD.COL_DARK)
          for j = 1, maxShown do
            ui.dwriteDrawText(gridRows[j].txt, 12 * kp, vec2(px + 8 * kp, py + (20 + (j - 1) * 18) * kp),
              gridRows[j].alert and G_HUD.COL_RED or G_HUD.COL_WHITE)
          end
          G_HUD.drawControls('peloton', px, py, pw, ph, win, pHov)
        end
      end

      -- Compteur personnel de cuts (déplaçable, redimensionnable) + pénalité en cours
      local meC = ac.getCar(0)
      local quota = math.max(0, (pen.hadCutPenalty and cfg.cutRepeatEvery > 0) and cfg.cutRepeatEvery or cfg.cutMaxBeforePenalty or 3)
      local showCount = (not inFormation) and isCutSessionActive()
      local dotCount = showCount and math.min(quota, 5) or 0
      local baseTxt = string.format('Cuts : %d/%d', pen.cutsSincePenalty, quota)
      local timeTxt = pen.totalTimePenaltySec > 0 and string.format('+%ds', pen.totalTimePenaltySec) or ''
      local penTxt = nil
      if pen.active then
        local lapsLeft = math.max(0, pen.active.deadlineLap - (meC and meC.lapCount or 0))
        local srcTxt = (pen.active.reasonCode == PEN_REASON_JUMP and 'DEPART ANTICIPE')
          or (pen.active.reasonCode == PEN_REASON_FORMATION and 'FORMATION')
          or (pen.active.reasonCode == PEN_REASON_CUT and 'CUT')
          or 'PENALITE'
        if pen.active.kind == 'stop_and_go' then
          local rest = math.max(0, (pen.active.holdSec or 0) - (pen.active.holdElapsed or 0))
          penTxt = string.format('%s : STOP & GO %.0fs (reste %.0fs) — %d tour(s)', srcTxt, pen.active.holdSec or 0, rest, lapsLeft)
        else
          penTxt = string.format('%s : DRIVE-THROUGH — %d tour(s)', srcTxt, lapsLeft)
        end
      end
      local rawBaseW = ui.measureDWriteText and ui.measureDWriteText(baseTxt, 12 * k).x or 74 * k
      local rawTimeW = timeTxt ~= '' and (ui.measureDWriteText and ui.measureDWriteText(timeTxt, 12 * k).x + 12 * k or 44 * k) or 0
      local rawDotsW = dotCount > 0 and (10 + dotCount * 10) * k or 0
      local rawPenW = penTxt and ((ui.measureDWriteText and ui.measureDWriteText(penTxt, 11 * k).x or #penTxt * 6 * k) + 16 * k) or 0
      if showCount or penTxt then
        local rowH = showCount and 26 * k or 0
        local penRowH = penTxt and 20 * k or 0
        local baseCW = math.max(124 * k, 18 * k + (showCount and (rawBaseW + rawDotsW + rawTimeW) or 0), rawPenW)
        local baseCH = rowH + penRowH

        local cx0, cy0, cw, ch, cSc, cHov = G_HUD.computeWidgetBox('cuts', baseCW, baseCH, win, mpos, mdown, mwheel, justPressed)
        local kc = cw / math.max(1, baseCW)
        ui.drawRectFilled(vec2(cx0, cy0), vec2(cx0 + cw, cy0 + ch), rgbm(0.06, 0.16, 0.20, 0.78), 6 * kc)
        if ui.pushClipRect then pcall(ui.pushClipRect, vec2(cx0, cy0), vec2(cx0 + cw, cy0 + ch)) end

        if showCount then
          local fzC = 12 * kc
          local rowMid = cy0 + rowH * kc * 0.5
          local cutColor = (pen.active or pen.disqualified) and G_HUD.COL_RED
            or ((quota > 0 and pen.cutsSincePenalty >= quota) and G_HUD.COL_AMBER or rgbm(0.96, 0.93, 0.85, 0.90))
          ui.dwriteDrawText(baseTxt, fzC, vec2(cx0 + 8 * kc, rowMid - fzC * 0.6), cutColor)
          if dotCount > 0 and ui.drawCircleFilled then
            local filledN = math.min(pen.cutsSincePenalty, dotCount)
            local textW = rawBaseW * kc
            local startX = cx0 + 8 * kc + textW + 10 * kc
            for d = 1, dotCount do
              local dCol = (d <= filledN)
                and ((filledN >= dotCount) and G_HUD.COL_RED or G_HUD.COL_AMBER)
                or rgbm(0.96, 0.93, 0.85, 0.22)
              ui.drawCircleFilled(vec2(startX + (d - 1) * 10 * kc, rowMid), 3 * kc, dCol)
            end
          end
          if timeTxt ~= '' then
            local tw = rawTimeW * kc
            ui.dwriteDrawText(timeTxt, fzC, vec2(cx0 + cw - tw + 4 * kc, rowMid - fzC * 0.6), G_HUD.COL_AMBER)
          end
        end

        if penTxt then
          local py0 = cy0 + rowH * kc
          ui.drawRectFilled(vec2(cx0 + 4 * kc, py0 + 2 * kc), vec2(cx0 + cw - 4 * kc, py0 + penRowH * kc - 2 * kc), G_HUD.COL_RED, 4 * kc)
          local fzP = 11 * kc
          ui.dwriteDrawText(penTxt, fzP, vec2(cx0 + 8 * kc, py0 + (penRowH * kc - fzP) * 0.5), G_HUD.COL_WHITE)
        end

        if ui.popClipRect then pcall(ui.popClipRect) end
      end
    end

    G_HUD.drag.prevDown = mdown
  end)()
end

function script.draw3D()
  guard(G_AI.cutDraw)()
  guard(function()
    if isRollingSessionActive() and G_AI.ghostPit() then return end
    if not isRollingSessionActive() or (S.phase ~= PHASE_FORMATION and S.phase ~= PHASE_READY and S.phase ~= PHASE_CAUTION) then
      if G_AI.ghost.visible then G_AI.ghostDraw(false) end
      return
    end
    local s = paceSpline()
    -- Fantome dessine devant la pole : sinon il demarre dans la voiture du leader.
    if cfg.aiPaceMode == 'ghost' then s = frac(s + cfg.aiPaceLeadM / trackLen()) end
    local ghost = G_AI.ghostDraw(true, s)
    if cfg.hideHudWhenAppOpen == 1 and bridge and bridge.appVisible == 1 and appRecentlyAlive(bridge) then
      return
    end
    local p = ac.trackCoordinateToWorld(vec3(0, 0, s))
    -- Avec le fantome, la fleche monte au-dessus de la voiture et se fait discrete.
    local top = ghost and 6 or 10
    render.debugArrow(p + vec3(0, top, 0), p + vec3(0, ghost and 3 or 1.6, 0), ghost and 0.6 or 1.2, G_HUD.COL_AMBER)
    render.debugText(p + vec3(0, top + 1.5, 0), string.format('PACE %d KM/H', cfg.paceKmh), G_HUD.COL_AMBER, 1.4)
  end)()
end

safeLog(string.format('loaded %s (CSP %s) start=%s cut=%d jump=%d | startLength=%s formationLaps=%s greenTrigger=%s trackLen=%s',
  VERSION, tostring(build), cfg.enabled == 1 and cfg.formationMode or 'standing', cfg.cutEnabled, cfg.jumpEnabled,
  tostring(cfg.startLength), tostring(cfg.formationLaps), tostring(cfg.greenTrigger), tostring(trackLen())))

if GDSP_RS_TEST then
  return {
    state = function() return S end,
    cfg = function() return cfg end,
    ai = function() return G_AI end,
    localState = function() return localState end,
    pen = function() return pen end,
    standingWatch = function() return standingWatch end,
    stewardRecords = function() return stewardRecords end,
    cutZones = function() return cutZones end,
    bridge = function() return bridge end,
    stats = function() return stats end,
    lastError = function() return lastError end,
    paceSpline = paceSpline,
    desiredHudFlag = function() return getDesiredHudFlag(clock()) end,
    canViewPelotonCuts = canViewPelotonCuts,
    designatedStewardSid = function() return designatedStewardSid end,
    hudLayout = function() return G_HUD.mem end,
    handleChatCommand = handleChatCommand,
    startFormation = startFormation,
    triggerGreen = triggerGreen,
    broadcastCfg = broadcastCfg,
    sendAdminAction = sendAdminAction,
    syncLocalStewardRecord = syncLocalStewardRecord,
    buildStewardCsv = buildStewardCsv,
    flushOutbox = flushOutbox,
  }
end
