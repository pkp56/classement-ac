'use strict';
/*
 * Les 4 préréglages servis par le site (voir tools/race-control/presets.js).
 *
 * Lecture publique, écriture avec la session administrateur du site (cookie de
 * session + jeton CSRF, comme le reste de l'administration). Aucun secret ici :
 * ces URLs sont publiques, elles servent à choisir quel jeu de valeurs le
 * serveur AC télécharge.
 */

const RC_PRESET_SLOTS = [1, 2, 3, 4];

let rcPresets = [];        // dernier état lu
let rcSelectedSlot = 1;    // emplacement enregistré par le bouton « Enregistrer »
let rcSnippetChosen = false; // l'utilisateur a déjà choisi une URL dans cette session
let rcPresetsBusy = false;

function rcPresetUrl(slot) {
  const s = Number(slot);
  return s === 1 ? '/csp/rolling_start.lua' : '/csp/rolling_start/p' + s + '.lua';
}
function rcCurrentScriptUrl() {
  return String((document.getElementById('scriptUrl') || {}).value || '');
}
// URL affichée : l'origine réelle de la page (le domaine public en production,
// l'adresse locale quand on travaille dessus), jamais une valeur devinée.
function rcPresetPageUrl(slot) {
  const origin = window.location && /^https?:$/.test(window.location.protocol)
    ? window.location.origin
    : 'https://gdsp.duckdns.org';
  return origin + rcPresetUrl(slot);
}

// Contenu exact à coller dans le champ « Section » d'AssettoHosting pour cet
// emplacement : la section et l'URL, rien d'autre. Aucune saisie nécessaire.
function rcPresetSectionBlock(slot) {
  return '[SCRIPT_' + slot + ']\nSCRIPT=' + rcPresetPageUrl(slot) + '\n';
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
    // Le snippet ouvert vise peut-être déjà un emplacement : on le reconnaît.
    const match = rcPresets.find(p => rcCurrentScriptUrl().indexOf(rcPresetUrl(p.slot)) !== -1);
    if (match) {
      rcSelectedSlot = Number(match.slot);
      rcSnippetChosen = true;
    }
    rcRenderPresets();
  } catch (e) {
    rcPresetSetStatus('Préréglages indisponibles : ' + e.message, true);
  }
}

function rcEscape(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function rcRenderPresets() {
  const list = document.getElementById('rcPresetsList');
  if (!list) return;
  list.innerHTML = '';
  for (const slot of RC_PRESET_SLOTS) {
    const preset = rcPresets.find(p => Number(p.slot) === slot) || { slot, name: '', label: '', config: {} };
    const count = Object.keys(preset.config || {}).length;
    const inSnippet = rcCurrentScriptUrl().indexOf(rcPresetUrl(slot)) !== -1;
    const subtitle = preset.label || preset.name
      ? (preset.label || '') + (preset.name && preset.label ? ' · ' + preset.name : '')
      : 'Valeurs par défaut du script';
    const card = document.createElement('div');
    card.className = 'rc-preset' + (inSnippet ? ' is-selected' : '');
    card.innerHTML = ''
      + '<div class="rc-preset-head"><span class="rc-preset-title">Emplacement ' + slot + '</span>'
      + '<span class="badge badge-blue">' + (count ? count + ' option' + (count > 1 ? 's' : '') : 'défauts') + '</span></div>'
      + '<div class="rc-preset-name">' + rcEscape(subtitle) + '</div>'
      + '<div class="rc-preset-url">' + rcEscape(rcPresetPageUrl(slot)) + '</div>'
      + '<div class="rc-preset-actions">'
      + '<button type="button" class="btn btn-sm" data-rc-action="use" data-slot="' + slot + '">'
      + (inSnippet ? '✓ Utilisé dans le snippet' : 'Utiliser dans le snippet') + '</button>'
      + '<button type="button" class="btn btn-sm" data-rc-action="load" data-slot="' + slot + '">Charger ses valeurs</button>'
      + '<button type="button" class="btn btn-sm" data-rc-action="copy-block" data-slot="' + slot + '">Copier le bloc AssettoHosting</button>'
      + '</div>';
    list.appendChild(card);
  }
  list.querySelectorAll('button[data-rc-action]').forEach(btn => {
    btn.addEventListener('click', () => rcPresetAction(btn.dataset.rcAction, Number(btn.dataset.slot)));
  });
  if (typeof rcWireAllCopyButtons === 'function') rcWireAllCopyButtons();
  const badge = document.getElementById('rcPresetsBadge');
  if (badge) badge.textContent = rcPresets.filter(p => Object.keys(p.config || {}).length).length + ' / 4 réglés';
  const saveBtn = document.getElementById('savePresetBtn');
  if (saveBtn) {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Enregistrer dans l’emplacement ' + rcSelectedSlot;
  }
}

function rcCopyText(text, doneMessage) {
  const done = () => rcPresetSetStatus(doneMessage + '\n' + text.replace(/\n$/, ''), false);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, () => {
      // Presse-papiers refusé (http, iframe) : on montre le bloc à recopier.
      rcPresetSetStatus(doneMessage + '\n' + text.replace(/\n$/, ''), false);
    });
    return;
  }
  rcPresetSetStatus(doneMessage + '\n' + text.replace(/\n$/, ''), false);
}

function rcPresetAction(action, slot) {
  const preset = rcPresets.find(p => Number(p.slot) === slot);
  if (action === 'use') {
    rcUseSlotInSnippet(slot);
    return;
  }
  if (action === 'copy-block') {
    rcCopyText(rcPresetSectionBlock(slot),
      'Bloc collé pour l’emplacement ' + slot + ' : [SCRIPT_' + slot + '] + ligne SCRIPT=. '
      + 'Dans AssettoHosting, colle-le dans le champ Section du snippet (le champ Name se remplit à la main).');
    return;
  }
  if (action === 'copy') {
    const text = rcPresetPageUrl(slot);
    const done = () => rcPresetSetStatus('URL copiée : ' + text + ' — colle-la dans la ligne SCRIPT= du snippet AssettoHosting.');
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
    updateSummaryStrip();
    generateOutputs();
    const nameInput = document.getElementById('rcPresetName');
    if (nameInput) nameInput.value = preset.name || '';
    // Charger un emplacement, c'est vouloir l'éditer : « Enregistrer » vise le même.
    rcSelectedSlot = slot;
    rcRenderPresets();
    rcPresetSetStatus('Valeurs de l’emplacement ' + slot + ' chargées dans le formulaire. '
      + '« Enregistrer » réécrira ce même emplacement ; rien n’est envoyé avant.');
  }
}

// Choisir l'emplacement = mettre son URL dans le champ du snippet (le bloc CSP,
// la MOTD et l'aperçu suivent) et proposer ce même emplacement à l'enregistrement.
function rcUseSlotInSnippet(slot) {
  const input = document.getElementById('scriptUrl');
  if (input) {
    input.value = rcPresetPageUrl(slot);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  rcSelectedSlot = slot;
  rcSnippetChosen = true;
  rcRenderPresets();
  rcPresetSetStatus('Snippet et bloc CSP réglés sur l’emplacement ' + slot + '. '
    + 'Copie le snippet dans AssettoHosting et redémarre les serveurs concernés : les autres gardent leur URL.');
}

// Les quatre blocs d'un coup : un seul copier-coller par snippet dans
// AssettoHosting, sans rien retaper ni risquer une faute dans l'URL.
function rcAllSectionBlocks() {
  return RC_PRESET_SLOTS.map(slot => rcPresetSectionBlock(slot).replace(/\n$/, '')).join('\n\n') + '\n';
}
function rcAllSnippetNames() {
  const base = String((document.getElementById('snippetName') || {}).value || '').trim() || 'GDSP Rolling Start';
  return RC_PRESET_SLOTS.map(slot => base + ' — emplacement ' + slot).join('\n') + '\n';
}
function rcWireAllCopyButtons() {
  const blocks = document.getElementById('copyAllSectionsBtn');
  if (blocks && !blocks.dataset.wired) {
    blocks.dataset.wired = '1';
    blocks.addEventListener('click', () => rcCopyText(rcAllSectionBlocks(),
      'Les 4 blocs sont copiés : colle chacun dans le champ Section du snippet correspondant (1, 2, 3, 4).'));
  }
  const names = document.getElementById('copyAllNamesBtn');
  if (names && !names.dataset.wired) {
    names.dataset.wired = '1';
    names.addEventListener('click', () => rcCopyText(rcAllSnippetNames(),
      'Les 4 noms sont copiés : un par champ Name, dans le même ordre que les blocs.'));
  }
}

async function rcSaveSelectedPreset() {
  if (rcPresetsBusy) return;
  const btn = document.getElementById('savePresetBtn');
  const slot = rcSelectedSlot;
  const existing = rcPresets.find(p => Number(p.slot) === slot);
  const alreadySet = existing && Object.keys(existing.config || {}).length;
  const name = String((document.getElementById('rcPresetName') || {}).value || '').trim();
  const snippetName = String((document.getElementById('snippetName') || {}).value || '').trim();
  rcPresetSetStatus('Enregistrement de l’emplacement ' + slot + '…');
  if (!confirm('Remplacer les valeurs de l’emplacement ' + slot + ' par celles du formulaire ?'
    + (alreadySet ? '\nTous les serveurs qui utilisent cette URL changeront de réglage au prochain chargement du script.' : ''))) {
    rcPresetSetStatus('Enregistrement annulé.');
    return;
  }
  rcPresetsBusy = true;
  if (btn) btn.disabled = true;
  try {
    const auth = window.gdspAuth || null;
    const options = {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name || '', label: snippetName, config: getConfigFromForm() })
    };
    const send = auth && typeof auth.fetch === 'function' ? auth.fetch : fetch;
    const res = await send('/api/race-control/presets/' + slot, options);
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) throw new Error('session administrateur requise — connecte-toi sur le site, puis reviens sur cette page.');
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    await rcLoadPresets();
    const warn = Array.isArray(data.warnings) && data.warnings.length ? ' (' + data.warnings.join(' ') + ')' : '';
    rcPresetSetStatus('Emplacement ' + slot + ' enregistré' + warn + '. URL du snippet : ' + rcPresetPageUrl(slot));
  } catch (e) {
    rcPresetSetStatus('Non enregistré : ' + e.message, true);
  } finally {
    rcPresetsBusy = false;
    const b = document.getElementById('savePresetBtn');
    if (b) b.disabled = false;
    rcRenderPresets();
  }
}
