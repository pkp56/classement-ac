'use strict';
/*
 * « En place sur les serveurs » : ce que le script rolling_start.lua applique
 * vraiment, tel qu'il l'envoie au site (un pilote par serveur, toutes les 30 s).
 * Comparé à l'emplacement enregistré : version servie, réglages, séance.
 *
 * Les noms de serveur et les valeurs viennent du jeu : tout est écrit avec
 * textContent, jamais en HTML.
 */

const RC_STATUS_REFRESH_MS = 15000;
const RC_STATUS_FRESH_SEC = 90;
const RC_SESSION_LABELS = { 1: 'Essais', 2: 'Qualifications', 3: 'Course' };
const RC_PHASE_LABELS = { 0: 'En attente', 1: 'Tour de formation', 2: 'Prêt pour le vert', 3: 'Vert donné', 4: 'Neutralisation' };
const RC_GREEN_LABELS = { auto: 'automatique', manual: 'manuel', both: 'automatique ou manuel' };
const RC_PENALTY_LABELS = { drive_through: 'drive-through', stop_and_go: 'stop & go', teleport_pits: 'retour aux stands',
  black_flag: 'drapeau noir', slow_cut: 'ralentissement', time_penalty: 'temps ajouté' };

let rcStatusTimer = null;
const RC_PEN_ACTION_LABELS = { issued: 'Pénalité donnée', served: 'Purgée', time: 'Temps ajouté', dq: 'Disqualification', warning: 'Avertissement', slowdown: 'Coupure des gaz' };
const RC_PEN_REASON_LABELS = { cut: 'cuts', jump: 'faux départ', formation: 'formation', escalated: '2e pénalité', admin: 'direction de course' };

function rcStatusEl(tag, text, className) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = String(text);
  if (className) el.className = className;
  return el;
}

function rcStatusAge(sec) {
  if (sec < 60) return 'il y a ' + sec + ' s';
  if (sec < 3600) return 'il y a ' + Math.round(sec / 60) + ' min';
  if (sec < 86400) return 'il y a ' + Math.round(sec / 3600) + ' h';
  return 'il y a ' + Math.round(sec / 86400) + ' j';
}

function rcStatusSame(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6;
  return String(a) === String(b);
}

/** Écarts entre l'emplacement enregistré et ce que le script applique. */
function rcStatusDiffs(report, preset) {
  const out = [];
  const saved = (preset && preset.config) || {};
  const applied = report.cfg || {};
  for (const key of Object.keys(saved)) {
    if (!(key in applied)) continue;
    if (!rcStatusSame(saved[key], applied[key])) out.push({ key, saved: saved[key], applied: applied[key] });
  }
  return out;
}

/** Ce qui est réellement actif, en phrases courtes. */
function rcStatusFacts(report) {
  const c = report.cfg || {};
  const facts = [];
  if (c.enabled === 1) {
    const length = c.startLength === 'short' ? 'départ court' : (c.formationLaps || 1) + ' tour(s) de formation';
    facts.push(['Départ', 'lancé ' + (c.formationMode || '2x2') + ', ' + length + ', vert ' + (RC_GREEN_LABELS[c.greenTrigger] || c.greenTrigger || '?') + ', ' + (c.paceKmh || '?') + ' km/h']);
  } else {
    facts.push(['Départ', 'arrêté']);
  }
  facts.push(['Faux départs', c.jumpEnabled === 1 ? (report.jump ? 'surveillés dans cette séance' : 'activés, pas dans cette séance') : 'désactivés']);
  if (c.cutEnabled === 1) {
    const rule = (c.cutMaxBeforePenalty != null ? c.cutMaxBeforePenalty + ' toléré(s), puis ' : '') + (RC_PENALTY_LABELS[c.cutPenaltyType] || c.cutPenaltyType || 'pénalité');
    facts.push(['Cuts', (report.cuts ? 'comptés dans cette séance' : 'activés, pas comptés dans cette séance') + ' (' + rule + ')']);
  } else {
    facts.push(['Cuts', 'désactivés']);
  }
  const pen = report.penaltyNative === 'ok' ? 'appliquées par le jeu'
    : report.penaltyNative === 'absent' ? 'NON appliquées par le jeu (fonction CSP absente)'
      : 'pas encore de pénalité donnée';
  facts.push(['Pénalités', pen]);
  if (c.aiPaceMode === 'ghost') {
    const ghost = report.ghostPace === 'ok' ? 'affichée' : report.ghostPace === 'absent' ? 'modèle introuvable chez le pilote, flèche seule' : 'pas encore affichée';
    facts.push(['Pace car', 'fantôme ' + (c.aiPaceModel || '') + ' (' + ghost + ')']);
  } else {
    facts.push(['Pace car IA', c.aiPaceMode && c.aiPaceMode !== 'off' ? c.aiPaceMode + ' (' + (c.aiPaceName || '') + ')' : 'aucune']);
  }
  return facts;
}

function rcStatusBadge(text, kind) {
  return rcStatusEl('span', text, 'badge badge-' + kind);
}

function rcRenderStatus(servers, presets) {
  const box = document.getElementById('rcStatusList');
  if (!box) return;
  box.replaceChildren();
  if (!servers.length) {
    box.appendChild(rcStatusEl('p', 'Aucun serveur n’a encore envoyé son état. Il apparaît ici 10 secondes après la connexion d’un pilote, si le serveur charge le script depuis ce site (version 1.3.0 ou plus).', 'hint'));
    return;
  }
  for (const report of servers) {
    const preset = presets.find(p => Number(p.slot) === Number(report.slot));
    const item = rcStatusEl('div', null, 'rc-status-item');
    item.style.cssText = 'border:1px solid var(--border);padding:10px 12px;margin:0 0 10px;background:var(--cream)';

    const head = rcStatusEl('div');
    head.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:6px';
    head.appendChild(rcStatusEl('strong', report.server || 'Serveur sans nom'));
    head.appendChild(rcStatusEl('span', (report.track || '') + (report.layout ? ' · ' + report.layout : ''), 'hint'));
    const fresh = report.ageSec <= RC_STATUS_FRESH_SEC;
    head.appendChild(rcStatusBadge((fresh ? 'En ligne · ' : 'Dernière nouvelle ') + rcStatusAge(report.ageSec), fresh ? 'ok' : 'warn'));
    item.appendChild(head);

    const line = rcStatusEl('div');
    line.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px';
    line.appendChild(rcStatusBadge(report.version || '?', 'blue'));
    if (report.slot) {
      line.appendChild(rcStatusBadge('Emplacement ' + report.slot + (report.label ? ' « ' + report.label + ' »' : ''), 'blue'));
      if (preset && preset.configHash && report.configHash) {
        line.appendChild(preset.configHash === report.configHash
          ? rcStatusBadge('Réglages à jour', 'ok')
          : rcStatusBadge('Réglages modifiés depuis : redémarre ce serveur', 'err'));
      }
    } else {
      line.appendChild(rcStatusBadge('Script hors emplacement (copie locale ou ancienne URL)', 'warn'));
    }
    line.appendChild(rcStatusBadge((RC_SESSION_LABELS[report.session] || 'Séance ?') + ' · ' + (RC_PHASE_LABELS[report.phase] || 'phase ?'), 'blue'));
    if (report.penaltyNative === 'absent') line.appendChild(rcStatusBadge('Pénalités du jeu inactives', 'err'));
    if (report.ghostPace === 'absent') line.appendChild(rcStatusBadge('Pace car fantôme introuvable', 'err'));
    item.appendChild(line);

    const facts = rcStatusEl('ul');
    facts.style.cssText = 'margin:4px 0 0;padding-left:18px;font-size:0.86rem';
    for (const [label, text] of rcStatusFacts(report)) {
      const li = rcStatusEl('li');
      li.appendChild(rcStatusEl('b', label + ' : '));
      li.appendChild(document.createTextNode(text));
      facts.appendChild(li);
    }
    item.appendChild(facts);

    const diffs = rcStatusDiffs(report, preset);
    if (diffs.length) {
      const warn = rcStatusEl('p', 'Valeurs différentes de l’emplacement enregistré :', 'hint');
      warn.style.color = 'var(--red)';
      item.appendChild(warn);
      const ul = rcStatusEl('ul');
      ul.style.cssText = 'margin:0;padding-left:18px;font-size:0.84rem';
      for (const d of diffs) ul.appendChild(rcStatusEl('li', d.key + ' : enregistré ' + d.saved + ', appliqué ' + d.applied));
      item.appendChild(ul);
    }
    box.appendChild(item);
  }
}

function rcRenderPenalties(items) {
  const box = document.getElementById('rcPenaltyList');
  if (!box) return;
  box.replaceChildren();
  if (!items.length) {
    box.appendChild(rcStatusEl('p', 'Aucune pénalité reçue pour l’instant.', 'hint'));
    return;
  }
  const ul = rcStatusEl('ul');
  ul.style.cssText = 'margin:0;padding-left:18px;font-size:0.86rem';
  for (const it of items.slice(0, 30)) {
    const li = rcStatusEl('li');
    const when = it.receivedAt ? new Date(it.receivedAt).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
    li.appendChild(rcStatusEl('b', it.driver + ' '));
    let what = (RC_PEN_ACTION_LABELS[it.action] || it.action);
    if (it.action === 'time') what += ' +' + it.value + ' s';
    else if (it.penalty && it.penalty !== 'warn') what += ' · ' + (RC_PENALTY_LABELS[it.penalty] || it.penalty);
    const reason = RC_PEN_REASON_LABELS[it.reason];
    li.appendChild(document.createTextNode(what + (reason ? ' (' + reason + ')' : '') + ', tour ' + it.lap + ' · ' + (it.track || '') + ' · ' + when + ' '));
    if (it.needsCommission) li.appendChild(rcStatusBadge('à reporter', 'err'));
    ul.appendChild(li);
  }
  box.appendChild(ul);
}

async function rcLoadStatus() {
  const note = document.getElementById('rcStatusNote');
  try {
    const [statusRes, presetsRes, penRes] = await Promise.all([
      fetch('/api/race-control/status', { credentials: 'same-origin', cache: 'no-store' }),
      fetch('/api/race-control/presets', { credentials: 'same-origin', cache: 'no-store' }),
      fetch('/api/race-control/penalties?limit=30', { credentials: 'same-origin', cache: 'no-store' })
    ]);
    const pens = await penRes.json().catch(() => ({}));
    rcRenderPenalties(Array.isArray(pens.items) ? pens.items : []);
    const status = await statusRes.json().catch(() => ({}));
    const presets = await presetsRes.json().catch(() => ({}));
    if (!statusRes.ok) throw new Error(status.error || ('HTTP ' + statusRes.status));
    rcRenderStatus(Array.isArray(status.servers) ? status.servers : [], Array.isArray(presets.presets) ? presets.presets : []);
    if (note) note.textContent = 'Actualisé à ' + new Date().toLocaleTimeString('fr-FR');
  } catch (e) {
    if (note) note.textContent = 'État indisponible : ' + e.message;
  }
}

function rcStartStatus() {
  if (!document.getElementById('rcStatusList')) return;
  rcLoadStatus();
  if (rcStatusTimer) clearInterval(rcStatusTimer);
  rcStatusTimer = setInterval(rcLoadStatus, RC_STATUS_REFRESH_MS);
}

if (typeof window !== 'undefined') {
  window.rcLoadStatus = rcLoadStatus;
  window.rcStatusDiffs = rcStatusDiffs;
  window.rcStatusFacts = rcStatusFacts;
  window.rcRenderPenalties = rcRenderPenalties;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', rcStartStatus);
  else rcStartStatus();
}
