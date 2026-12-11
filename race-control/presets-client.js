'use strict';
/*
 * Les 4 préréglages servis par le site (voir tools/race-control/presets.js).
 *
 * Lecture publique, écriture avec la session administrateur du site (cookie de
 * session + jeton CSRF, comme le reste de l'administration). Aucun secret ici :
 * ces URLs sont publiques, elles servent à choisir quel jeu de valeurs le
 * serveur AC télécharge.
 */

const RC_PRESET_ORIGIN = 'https://gdsp.duckdns.org';
const RC_PRESET_SLOTS = [1, 2, 3, 4];

let rcPresets = [];        // dernier état lu
let rcSelectedSlot = 1;    // emplacement choisi pour l'enregistrement
let rcPresetsBusy = false;

function rcPresetUrl(slot) {
  const s = Number(slot) === 1 ? 1 : Number(slot);
  return s === 1 ? '/csp/rolling_start.lua' : '/csp/rolling_start/p' + s + '.lua';
}
function rcPresetAbsoluteUrl(slot) {
  return RC_PRESET_ORIGIN + rcPresetUrl(slot);
}

function rcPresetSetStatus(text, isError) {
  const el = document.getElementById('rcPresetsStatus');
  if (!el) return;
  el.textContent = text || '';
  el.style.color = isError ? '#9c3021' : '';
}

async function rcLoadPresets() {
  try {
    const res = await fetch('/api/race-control/presets', { credentials: 'same-origin', cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    rcPresets = Array.isArray(data.presets) ? data.presets : [];
    rcRenderPresets();
  } catch (e) {
    rcPresetSetStatus('Préréglages indisponibles : ' + e.message, true);
  }
}

function rcRenderPresets() {
  const list = document.getElementById('rcPresetsList');
  if (!list) return;
  list.innerHTML = '';
  for (const slot of RC_PRESET_SLOTS) {
    const preset = rcPresets.find(p => Number(p.slot) === slot) || { slot, name: '', label: '', config: {}, url: rcPresetUrl(slot) };
    const count = Object.keys(preset.config || {}).length;
    const card = document.createElement('div');
    card.className = 'rc-preset' + (rcSelectedSlot === slot ? ' is-selected' : '');
    const title = `Emplacement ${slot}`;
    const subtitle = preset.label || preset.name
      ? (preset.label || '') + (preset.name && preset.label ? ' · ' + preset.name : '')
      : 'Valeurs par défaut du script';
    card.innerHTML = ''
      + '<div class="rc-preset-head"><span class="rc-preset-title">' + title + '</span>'
      + '<span class="badge badge-blue">' + (count ? count + ' option' + (count > 1 ? 's' : '') : 'défauts') + '</span></div>'
      + '<div class="rc-preset-name">' + rcEscape(subtitle) + '</div>'
      + '<div class="rc-preset-url">' + rcEscape(rcPresetAbsoluteUrl(slot)) + '</div>'
      + '<div class="rc-preset-actions">'
      + '<button type="button" class="btn btn-sm" data-rc-action="select" data-slot="' + slot + '">'
      + (rcSelectedSlot === slot ? 'Sélectionné' : 'Choisir cet emplacement') + '</button>'
      + '<button type="button" class="btn btn-sm" data-rc-action="copy" data-slot="' + slot + '">Copier l’URL</button>'
      + '<button type="button" class="btn btn-sm" data-rc-action="load" data-slot="' + slot + '">Charger ses valeurs</button>'
      + '</div>';
    list.appendChild(card);
  }
  list.querySelectorAll('button[data-rc-action]').forEach(btn => {
    btn.addEventListener('click', () => rcPresetAction(btn.dataset.rcAction, Number(btn.dataset.slot)));
  });
  const badge = document.getElementById('rcPresetsBadge');
  if (badge) badge.textContent = rcPresets.filter(p => Object.keys(p.config || {}).length).length + ' / 4 réglés';
  const saveBtn = document.getElementById('savePresetBtn');
  if (saveBtn) {
    saveBtn.disabled = !rcSelectedSlot;
    saveBtn.textContent = 'Enregistrer dans l’emplacement ' + rcSelectedSlot;
  }
}

function rcEscape(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function rcPresetAction(action, slot) {
  const preset = rcPresets.find(p => Number(p.slot) === slot);
  if (action === 'select') {
    rcSelectedSlot = slot;
    rcPresetSetStatus('Emplacement ' + slot + ' sélectionné : « Enregistrer » y écrira les valeurs du formulaire.');
    rcRenderPresets();
    return;
  }
  if (action === 'copy') {
    const text = rcPresetAbsoluteUrl(slot);
    const done = () => rcPresetSetStatus('URL copiée : ' + text + ' — colle-la dans le champ SCRIPT= du snippet AssettoHosting.');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, () => rcPresetSetStatus('Copie refusée : ' + text, true));
    } else {
      rcPresetSetStatus('Copie indisponible : ' + text, true);
    }
    return;
  }
  if (action === 'load') {
    if (!preset) return;
    const cfg = Object.assign({}, GDSPRaceEncoder.CFG_DEFAULTS, preset.config || {});
    setFormFromConfig(cfg);
    if (typeof updateVisibility === 'function') updateVisibility();
    generateOutputs();
    rcPresetSetStatus('Valeurs de l’emplacement ' + slot + ' chargées dans le formulaire. Rien n’est enregistré tant que tu ne cliques pas sur « Enregistrer ».');
  }
}

async function rcSaveSelectedPreset() {
  if (rcPresetsBusy) return;
  const btn = document.getElementById('savePresetBtn');
  const slot = rcSelectedSlot;
  if (!slot) {
    rcPresetSetStatus('Choisis d’abord un emplacement.', true);
    return;
  }
  const existing = rcPresets.find(p => Number(p.slot) === slot);
  const alreadySet = existing && Object.keys(existing.config || {}).length;
  const name = String((document.getElementById('rcPresetName') || {}).value || '').trim();
  const label = String((document.getElementById('snippetName') || {}).value || '').trim();
  if (!confirm('Remplacer les valeurs de l’emplacement ' + slot + ' par celles du formulaire ?'
    + (alreadySet ? '\nTous les serveurs qui utilisent cette URL changeront de réglage.' : ''))) return;
  rcPresetsBusy = true;
  if (btn) btn.disabled = true;
  rcPresetSetStatus('Enregistrement de l’emplacement ' + slot + '…');
  try {
    const auth = window.gdspAuth || null;
    const options = {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name || label, label, config: getConfigFromForm() })
    };
    const send = auth && typeof auth.fetch === 'function' ? auth.fetch : fetch;
    const res = await send('/api/race-control/presets/' + slot, options);
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) throw new Error('session administrateur requise — connecte-toi sur le site, puis reviens sur cette page.');
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    await rcLoadPresets();
    const warn = Array.isArray(data.warnings) && data.warnings.length ? ' (' + data.warnings.join(' ') + ')' : '';
    rcPresetSetStatus('Emplacement ' + slot + ' enregistré' + warn + '. URL à déclarer : ' + rcPresetAbsoluteUrl(slot));
  } catch (e) {
    rcPresetSetStatus('Non enregistré : ' + e.message, true);
  } finally {
    rcPresetsBusy = false;
    const b = document.getElementById('savePresetBtn');
    if (b) b.disabled = false;
    rcRenderPresets();
  }
}
