'use strict';

const DEFAULT_SCRIPT_URL = 'https://gdsp.duckdns.org/csp/rolling_start.lua';
const BOOLEAN_FIELDS = [
  'enabled', 'everySession', 'allowP1Green', 'autoFormation',
  'jumpEnabled', 'jumpRollingCatch',
  'cutEnabled', 'cutEverySession',
];
const FIELD_IDS = [
  'enabled', 'everySession', 'autoFormation', 'formationMode', 'poleSide', 'startLength',
  'formationLaps', 'shortMode', 'shortDistanceM', 'shortGreenSpline', 'shortSec',
  'limiterMode', 'paceKmh', 'catchupKmh', 'fastKmh', 'fastPct', 'slowKmh', 'bunchM', 'targetGapM', 'greenTrigger', 'autoGreenAt', 'allowP1Green',
  'jumpEnabled', 'jumpStandingTolM', 'jumpRollingCatch', 'jumpPenaltyType',
  'jumpStopGoSec', 'jumpServeLaps', 'jumpEscPenalty', 'jumpEscStopGoSec', 'jumpTimePenaltySec',
  'cutEnabled', 'cutEverySession', 'cutWheelsMin', 'cutUseKunosInvalid',
  'cutMinDurationSec', 'cutMinSpeedKmh', 'cutCooldownSec', 'cutMaxBeforePenalty', 'cutRepeatEvery',
  'cutPenaltyType', 'cutStopGoSec', 'cutSlowSec', 'cutServeLaps', 'cutEscPenalty', 'cutEscStopGoSec',
  'cutFinishTimeSec', 'cutTimePenaltySec', 'cutDisabledZones',
  'scFallback', 'safetyCarKey',
  'aiPaceMode', 'aiPaceName', 'aiPaceKmh', 'aiPaceLeadM', 'aiPaceInLap',
  'aiPaceFollow', 'aiPaceModel', 'aiPaceSkin', 'aiPaceDriver', 'aiPaceDryRun',
];

let presets = [];
let defaults = {};
let cornerZones = []; // [{ name, sStart, sEnd, disabled: true }]

function $(id) { return document.getElementById(id); }

function getConfigFromForm() {
  const cfg = { ...defaults };
  for (const id of FIELD_IDS) {
    const el = $(id);
    if (!el) continue;
    if (el.type === 'checkbox') {
      cfg[id] = el.checked ? 1 : 0;
    } else {
      cfg[id] = el.value;
    }
  }
  return cfg;
}

function parseZonesStringToList(str) {
  const out = [];
  if (!str || !String(str).trim()) return out;
  const parts = String(str).split(',');
  parts.forEach((p, idx) => {
    const m = p.trim().match(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/);
    if (m) {
      out.push({
        name: `Virage #${idx + 1}`,
        sStart: Number(m[1]).toFixed(3),
        sEnd: Number(m[2]).toFixed(3),
        disabled: true,
      });
    }
  });
  return out;
}

function syncZonesInputFromList() {
  const activeDisabled = cornerZones
    .filter((z) => z.disabled)
    .slice(0, 6)
    .map((z) => `${Number(z.sStart).toFixed(3)}-${Number(z.sEnd).toFixed(3)}`);
  $('cutDisabledZones').value = activeDisabled.join(',');
}

function renderZonesList() {
  const box = $('zonesList');
  box.innerHTML = '';
  if (cornerZones.length === 0) {
    box.innerHTML = '<div class="hint">Aucune zone configurée — les cuts sont surveillés sur 100% du circuit.</div>';
    return;
  }
  cornerZones.forEach((z, idx) => {
    const row = document.createElement('div');
    row.className = 'zone-row';

    const nameEl = document.createElement('strong');
    nameEl.textContent = z.name;

    const startEl = document.createElement('span');
    startEl.textContent = `Début: ${z.sStart}`;

    const endEl = document.createElement('span');
    endEl.textContent = `Fin: ${z.sEnd}`;

    const toggleLabel = document.createElement('label');
    toggleLabel.style.display = 'flex';
    toggleLabel.style.alignItems = 'center';
    toggleLabel.style.gap = '6px';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = !z.disabled;
    chk.style.width = '15px';
    chk.style.height = '15px';
    const txt = document.createElement('span');
    txt.textContent = z.disabled ? 'Cut OFF' : 'Cut ON';
    txt.style.color = z.disabled ? 'var(--amber)' : 'var(--green)';
    chk.addEventListener('change', () => {
      z.disabled = !chk.checked;
      syncZonesInputFromList();
      renderZonesList();
      generateOutputs();
    });
    toggleLabel.appendChild(chk);
    toggleLabel.appendChild(txt);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-danger btn-sm';
    delBtn.textContent = 'Suppr';
    delBtn.addEventListener('click', () => {
      cornerZones.splice(idx, 1);
      syncZonesInputFromList();
      renderZonesList();
      generateOutputs();
    });

    row.appendChild(nameEl);
    row.appendChild(startEl);
    row.appendChild(endEl);
    row.appendChild(toggleLabel);
    row.appendChild(delBtn);
    box.appendChild(row);
  });
}

function setFormFromConfig(cfg) {
  for (const id of FIELD_IDS) {
    const el = $(id);
    if (!el || cfg[id] === undefined) continue;
    if (el.type === 'checkbox') {
      el.checked = Number(cfg[id]) === 1;
    } else {
      el.value = String(cfg[id]);
    }
  }
  cornerZones = parseZonesStringToList(cfg.cutDisabledZones || '');
  renderZonesList();
  updateVisibility();
}

function updateVisibility() {
  const rollingOn = $('enabled').checked;
  const cutOn = $('cutEnabled').checked;
  const jumpOn = $('jumpEnabled').checked;

  $('rollingSettingsBox').classList.toggle('hidden', !rollingOn);
  $('startModeBadge').textContent = rollingOn ? 'DÉPART LANCÉ' : 'DÉPART ARRÊTÉ';
  $('startModeBadge').className = `badge ${rollingOn ? 'badge-blue' : 'badge-ok'}`;

  $('cutSettingsBox').classList.toggle('hidden', !cutOn);
  $('jumpSettingsBox').classList.toggle('hidden', !jumpOn);

  const is2x2 = $('formationMode').value === '2x2';
  const isShort = $('startLength').value === 'short';
  const sm = $('shortMode').value;

  $('poleSideField').classList.toggle('hidden', !is2x2);
  $('formationLapsField').classList.toggle('hidden', isShort);
  $('shortModeField').classList.toggle('hidden', !isShort);
  $('shortDistanceField').classList.toggle('hidden', !isShort || sm !== 'distance');
  $('shortSplineField').classList.toggle('hidden', !isShort || sm !== 'spline');
  $('shortSecField').classList.toggle('hidden', !isShort || sm !== 'timer');

  const maxCuts = Number($('cutMaxBeforePenalty').value || 0);
  $('cutTriggerExplain').textContent = `(pénalité au ${maxCuts + 1}ᵉ cut)`;

  updateSummaryStrip();
}

function updateSummaryStrip() {
  const cfg = getConfigFromForm();
  const strip = $('summaryStrip');
  const badges = [];

  badges.push({
    cls: Number(cfg.enabled) === 1 ? 'badge-blue' : 'badge-ok',
    txt: Number(cfg.enabled) === 1
      ? `Départ Lancé ${cfg.formationMode.toUpperCase()} • ${cfg.paceKmh} km/h`
      : 'Départ Arrêté Standard',
  });
  badges.push({
    cls: Number(cfg.jumpEnabled) === 1 ? 'badge-warn' : 'badge-err',
    txt: Number(cfg.jumpEnabled) === 1
      ? `Faux Départ : ${cfg.jumpPenaltyType} (${cfg.jumpServeLaps}t → ${cfg.jumpEscPenalty})`
      : 'Faux Départ : OFF',
  });
  badges.push({
    cls: Number(cfg.cutEnabled) === 1 ? 'badge-ok' : 'badge-err',
    txt: Number(cfg.cutEnabled) === 1
      ? `Cuts : ${cfg.cutMaxBeforePenalty} tolérés → ${cfg.cutPenaltyType} (${cfg.cutServeLaps}t → ${cfg.cutEscPenalty} | fin +${cfg.cutFinishTimeSec}s)`
      : 'Pénalités Cut : OFF',
  });

  strip.replaceChildren(...badges.map((b) => { const el = document.createElement('span'); el.className = 'badge ' + b.cls; el.textContent = b.txt; return el; }));
}

let pendingTimer = null;
function scheduleGenerate() {
  updateVisibility();
  clearTimeout(pendingTimer);
  pendingTimer = setTimeout(generateOutputs, 100);
}

let motdGeneration = 0;
async function updateMotd(ini, generation) {
  const output = $('motdOut'), badge = $('motdSizeBadge'), error = $('motdError'), button = $('copyMotdBtn');
  output.value = ''; button.disabled = true; badge.textContent = 'Génération…'; error.textContent = '';
  if (!ini) { badge.textContent = 'Configuration invalide'; return; }
  try {
    const welcome = $('welcomeText').value.trimEnd();
    if (welcome.includes('$CSP0:')) throw new Error('Le message d’accueil ne doit pas contenir $CSP0:.');
    if (typeof CompressionStream !== 'function') throw new Error('Ce navigateur ne permet pas la génération MOTD. Utilise une version récente de Chrome ou Edge.');
    const compressed = new Blob([new TextEncoder().encode(ini)]).stream().pipeThrough(new CompressionStream('deflate'));
    const bytes = new Uint8Array(await new Response(compressed).arrayBuffer());
    let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
    const motd = welcome + '\t'.repeat(32) + '$CSP0:' + btoa(binary).replace(/=+$/, '');
    if (generation !== motdGeneration) return;
    const size = new TextEncoder().encode(motd).length;
    output.value = motd; badge.textContent = `${size} / 2039 octets`;
    badge.className = 'badge ' + (size > 2039 ? 'badge-err' : (size > 1750 ? 'badge-warn' : 'badge-ok'));
    button.disabled = size > 2039;
    if (size > 2039) error.textContent = 'MOTD trop long : réduis le message ou les réglages avant de copier.';
  } catch (e) {
    if (generation !== motdGeneration) return;
    badge.textContent = 'MOTD indisponible'; error.textContent = e.message;
  }
}

// Bloc AssettoHosting : nom du snippet + INI complet, pour copier en un clic.
// Le resultat passe par le presse-papiers : INI n'ayant pas de commentaires,
// les instructions restent affichees dans la page, pas dans le bloc.
function snippetIsMinimal() {
  const radio = document.getElementById('snippetModeMinimal');
  return !radio || radio.checked;
}

// Snippet minimal : la section et l'URL, rien d'autre. Toutes les valeurs sont
// injectées par le site au téléchargement, donc un emplacement modifié ici est
// appliqué sans retoucher AssettoHosting.
function buildMinimalSnippetIni() {
  const match = String(($('iniOut') && $('iniOut').value) || '').match(/^\[SCRIPT_\d+\]\nSCRIPT=[^\n]+/m);
  if (!match) throw new Error('Configuration invalide : corrige l’URL du script avant de copier le snippet.');
  return match[0] + '\n';
}

function buildSnippetText() {
  const name = String(($('snippetName') && $('snippetName').value) || '').trim().replace(/[\r\n\t]+/g, ' ').slice(0, 80);
  const minimal = snippetIsMinimal();
  const ini = minimal
    ? buildMinimalSnippetIni()
    : String(($('iniOut') && $('iniOut').value) || '').replace(/\r\n?/g, '\n').trim();
  if (!ini) throw new Error('Configuration invalide : corrige l’URL du script avant de copier le snippet.');
  // Le bouton copie UNIQUEMENT le contenu du champ « Section » d'AssettoHosting.
  // Le nom du snippet est un champ séparé du panneau : l'écrire ici collerait une
  // ligne que CSP reçoit telle quelle (constaté sur la capture du 11/12).
  void name;
  return ini.endsWith('\n') ? ini : ini + '\n';
}

function updateSnippetModeHint() {
  const hint = $('snippetModeHint');
  const badge = $('snippetModeBadge');
  if (badge) badge.textContent = snippetIsMinimal() ? '2 lignes' : 'valeurs figées';
  if (!hint) return;
  hint.textContent = snippetIsMinimal()
    ? 'Un snippet minimal ne change jamais : quand tu modifies un emplacement sur cette page, tous les serveurs qui utilisent son URL adoptent les nouvelles valeurs au prochain démarrage de session. Aucune modification à refaire dans AssettoHosting.'
    : 'Un instantané fige les valeurs dans AssettoHosting : il faudra le recopier à chaque changement, et il ne suit pas les modifications faites sur cette page.';
}

function renderSnippetOutput() {
  const out = $('snippetOut'), badge = $('snippetBadge'), error = $('snippetError');
  if (!out) return;
  try {
    out.value = buildSnippetText();
    if (badge) { badge.className = 'badge badge-ok'; badge.textContent = 'Prêt à coller'; }
    if (error) error.textContent = '';
  } catch (e) {
    out.value = '';
    if (badge) { badge.className = 'badge badge-err'; badge.textContent = 'Indisponible'; }
    if (error) error.textContent = e.message;
  }
}

function generateOutputs() {
  const generation = ++motdGeneration;
  const output = $('iniOut');
  const error = $('configError');
  let motdIni = '';
  try {
    const scriptUrl = $('scriptUrl').value.trim();
    if (!scriptUrl || /[\s\x00-\x1f]/.test(scriptUrl)) throw new Error('Saisis une URL HTTP ou HTTPS valide, sans espace.');
    const url = new URL(scriptUrl);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error('Saisis une URL HTTP ou HTTPS valide, sans identifiants.');
    const cfg = getConfigFromForm();
    const section = typeof GDSPRaceEncoder.sanitizeScriptSection === 'function'
      ? GDSPRaceEncoder.sanitizeScriptSection($('scriptSection') && $('scriptSection').value)
      : 1;
    output.value = GDSPRaceEncoder.buildCspExtraOptionsIni(cfg, {scriptUrl, compact:false, section});
    motdIni = GDSPRaceEncoder.buildCspExtraOptionsIni(cfg, {scriptUrl, compact:true, section});
    const sectionInput = $('scriptSection');
    if (sectionInput && String(sectionInput.value) !== String(section)) sectionInput.value = String(section);
    const copyIni = $('copyIniBtn');
    if (copyIni) copyIni.textContent = `Copier [SCRIPT_${section}]`;
    error.textContent = '';
  } catch (e) {
    output.value = '';
    motdIni = '';
    error.textContent = e.message;
  }
  renderSnippetOutput();
  updateMotd(motdIni, generation);
  try { renderPaceCarDelivery(); } catch { /* section optionnelle */ }
}

function renderPresets() {
  const bar = $('presetsBar');
  bar.innerHTML = '';
  for (const p of presets) {
    const btn = document.createElement('button');
    btn.className = 'preset-btn';
    btn.type = 'button';
    btn.textContent = p.label;
    btn.addEventListener('click', () => {
      document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      setFormFromConfig({ ...defaults, ...p.values });
      generateOutputs();
    });
    bar.appendChild(btn);
  }
}

// ── Livraison de la voiture pace car ─────────────────────────────────────────
// Le configurateur ne modifie jamais les fichiers serveur : il prepare un bloc
// [CAR_xx] et les options CSP a coller par l'administrateur.
let aiPaceInventoryCars = [];

function aiPaceDeliveryInput() {
  const driverEl = $('aiPaceDriverName');
  const nameEl = $('aiPaceName');
  const scriptUrl = ($('scriptUrl') && $('scriptUrl').value && $('scriptUrl').value.trim()) || DEFAULT_SCRIPT_URL;
  return {
    model: ($('aiPaceModel') && $('aiPaceModel').value) || '',
    skin: ($('aiPaceSkin') && $('aiPaceSkin').value) || '',
    driverName: (driverEl && driverEl.value) || (nameEl && nameEl.value) || 'Pace Car',
    scriptUrl,
  };
}

function renderPaceCarDelivery() {
  const entryOut = $('aiPaceEntryOut'), cspOut = $('aiPaceCspOut');
  const notesOut = $('aiPaceNotes');
  if ((!entryOut && !cspOut) || !window.GDSPPaceCar) return;
  const input = aiPaceDeliveryInput();
  const slot = Number(($('aiPaceSlot') && $('aiPaceSlot').value) || 0);
  const delivery = window.GDSPPaceCar.buildDelivery(input, { slot });
  if (!delivery.ok) {
    if (entryOut) entryOut.value = delivery.error;
    if (cspOut) cspOut.value = '';
    if (notesOut) notesOut.textContent = '';
    return;
  }
  // Deux zones separees : un bloc colle dans le mauvais fichier INI casse le serveur.
  if (entryOut) entryOut.value = delivery.entry;
  if (cspOut) cspOut.value = delivery.csp;
  if (notesOut) notesOut.textContent = delivery.notes;
}

async function loadPaceCarInventory() {
  const status = $('aiPaceInventoryStatus');
  if (status) status.textContent = 'Chargement des voitures installées…';
  try {
    const res = await fetch('/api/server-manager/inventory', { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Inventaire indisponible.');
    aiPaceInventoryCars = window.GDSPPaceCar.carChoicesFromInventory(data);
    const list = $('aiPaceModelList');
    if (list) {
      list.replaceChildren();
      for (const car of aiPaceInventoryCars) {
        const opt = document.createElement('option');
        opt.value = car.id;
        if (car.skins.length) opt.label = car.id + ' · ' + car.skins.length + ' skin(s)';
        list.appendChild(opt);
      }
    }
    if (status) {
      status.textContent = aiPaceInventoryCars.length
        ? `${aiPaceInventoryCars.length} voiture(s) disponible(s) sur le serveur. Choisis le modèle dans la liste.`
        : 'Le serveur ne renvoie aucune voiture : saisie manuelle possible.';
    }
    applyInventorySkins();
  } catch (e) {
    if (status) status.textContent = e.message + ' — la saisie manuelle de l\'ID reste possible.';
  }
}

function applyInventorySkins() {
  const model = window.GDSPPaceCar.sanitizeModel(($('aiPaceModel') && $('aiPaceModel').value) || '');
  const list = $('aiPaceSkinList');
  const car = aiPaceInventoryCars.find(c => c.id === model);
  if (!list) return;
  list.replaceChildren();
  if (car) for (const skin of car.skins) {
    const opt = document.createElement('option');
    opt.value = skin;
    list.appendChild(opt);
  }
}

async function copyPaceCarEntry() {
  await copyText('aiPaceEntryOut', 'copyAiPaceEntryBtn');
}

async function copyPaceCarCsp() {
  await copyText('aiPaceCspOut', 'copyAiPaceCspBtn');
}

async function copyText(elId, btnId) {
  const txt = $(elId).value;
  try {
    await navigator.clipboard.writeText(txt);
    const btn = $(btnId);
    const orig = btn.textContent;
    btn.textContent = 'Copié !';
    setTimeout(() => { btn.textContent = orig; }, 1400);
  } catch {
    $(elId).select();
    document.execCommand('copy');
  }
}

async function init() {
  $('scriptUrl').value = DEFAULT_SCRIPT_URL;
  defaults = GDSPRaceEncoder.CFG_DEFAULTS;
  presets = GDSPRaceEncoder.PRESETS;
  renderPresets();
  setFormFromConfig(defaults);

  for (const id of FIELD_IDS) {
    const el = $(id);
    if (!el) continue;
    el.addEventListener('input', () => {
      if (id === 'cutDisabledZones') {
        cornerZones = parseZonesStringToList(el.value);
        renderZonesList();
      }
      scheduleGenerate();
    });
    el.addEventListener('change', scheduleGenerate);
  }
  $('scriptUrl').addEventListener('input', scheduleGenerate);
  $('welcomeText').addEventListener('input', scheduleGenerate);

  $('addZoneBtn').addEventListener('click', () => {
    const name = ($('zoneNameInput').value || '').trim() || `Virage #${cornerZones.length + 1}`;
    const sStart = Math.max(0, Math.min(0.999, Number($('zoneStartInput').value || 0))).toFixed(3);
    const sEnd = Math.max(0, Math.min(0.999, Number($('zoneEndInput').value || 0.05))).toFixed(3);
    cornerZones.push({ name, sStart, sEnd, disabled: true });
    syncZonesInputFromList();
    renderZonesList();
    generateOutputs();
  });

  for (const id of ['aiPaceModel', 'aiPaceSkin', 'aiPaceDriverName', 'aiPaceName', 'aiPaceSlot']) {
    const el = $(id);
    if (!el) continue;
    el.addEventListener('input', () => {
      if (id === 'aiPaceModel') applyInventorySkins();
      if (id === 'aiPaceDriverName' && $('aiPaceName')) $('aiPaceName').value = el.value.slice(0, 23);
      if (id === 'aiPaceName' && $('aiPaceDriverName')) $('aiPaceDriverName').value = el.value;
      renderPaceCarDelivery();
      scheduleGenerate();
    });
  }
  if ($('copyAiPaceEntryBtn')) $('copyAiPaceEntryBtn').addEventListener('click', copyPaceCarEntry);
  if ($('copyAiPaceCspBtn')) $('copyAiPaceCspBtn').addEventListener('click', copyPaceCarCsp);
  try { renderPaceCarDelivery(); } catch { /* livraison optionnelle : ne bloque pas l'INI */ }

  $('copyIniBtn').addEventListener('click', () => copyText('iniOut', 'copyIniBtn'));
  $('copyMotdBtn').addEventListener('click', () => { if (!$('copyMotdBtn').disabled) copyText('motdOut', 'copyMotdBtn'); });
  if ($('copySnippetBtn')) $('copySnippetBtn').addEventListener('click', async () => {
    try { renderSnippetOutput(); await copyText('snippetOut', 'copySnippetBtn'); }
    catch { /* l'erreur est déjà affichée dans snippetError */ }
  });
  if ($('scriptSection')) $('scriptSection').addEventListener('input', scheduleGenerate);
  if ($('snippetName')) $('snippetName').addEventListener('input', scheduleGenerate);
  for (const id of ['snippetModeMinimal', 'snippetModeSnapshot']) {
    const radio = $(id);
    if (radio) radio.addEventListener('change', () => { updateSnippetModeHint(); renderSnippetOutput(); });
  }
  updateSnippetModeHint();
  generateOutputs();

  // Préréglages servis par le site (module optionnel : la page fonctionne sans).
  if (typeof rcLoadPresets === 'function') {
    if ($('savePresetBtn')) $('savePresetBtn').addEventListener('click', rcSaveSelectedPreset);
    rcLoadPresets();
  }
}

init();
