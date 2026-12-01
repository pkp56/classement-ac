/* Portail Commission de course GDSP — Espace Public, Pilote (Nom + SteamID) & Commissaire. */
(function () {
  'use strict';

  var state = {
    loading: true,
    error: '',
    feedback: null,
    activeTab: 'championship', // 'championship' | 'global' | 'decisions' | 'protest' | 'steward'
    selectedEventSlug: '',
    stewardSession: { authenticated: false },
    pilotSession: { authenticated: false },
    overview: null,
    openJudgeCaseId: '',
    protestEventSlug: '',
    protestSessionKey: ''
  };

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (!isFinite(d.getTime())) return esc(String(iso).slice(0, 10));
    return d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function setFeedback(kind, text) {
    state.feedback = text ? { kind: kind, text: text } : null;
    var el = document.getElementById('global-feedback');
    if (el) {
      el.innerHTML = state.feedback
        ? '<div class="status-msg ' + (state.feedback.kind === 'err' ? 'err' : 'ok') + '">' + esc(state.feedback.text) + '</div>'
        : '';
    }
  }

  async function apiRequest(path, options) {
    var opts = Object.assign({ credentials: 'same-origin' }, options || {});
    var method = String(opts.method || 'GET').toUpperCase();
    var headers = Object.assign({}, opts.headers || {});
    if (opts.body && typeof opts.body === 'object' && !(opts.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      var token = '';
      if (opts.role === 'pilot' && state.pilotSession.csrfToken) {
        token = state.pilotSession.csrfToken;
      } else if (state.stewardSession.csrfToken) {
        token = state.stewardSession.csrfToken;
      } else if (state.pilotSession.csrfToken) {
        token = state.pilotSession.csrfToken;
      }
      if (token) headers['X-GDSP-Commission-CSRF'] = token;
    }
    opts.headers = headers;
    // Si gdspAuth est chargé et que le commissaire est connecté via session admin principale,
    // gdspAuth injecte automatiquement X-GDSP-CSRF.
    var fetcher = (window.gdspAuth && typeof window.gdspAuth.fetch === 'function')
      ? window.gdspAuth.fetch
      : window.fetch.bind(window);
    return fetcher(path, opts);
  }

  async function refreshAll() {
    state.loading = true;
    state.error = '';
    try {
      // Lire la query string initiale (?event=slug&tab=...)
      var params = new URLSearchParams(window.location.search);
      var qEvent = params.get('event') || '';
      var qTab = params.get('tab') || '';

      var sessRes = await apiRequest('/api/commission/session');
      if (sessRes.ok) {
        var sess = await sessRes.json();
        state.stewardSession = sess.steward || { authenticated: false };
        state.pilotSession = sess.pilot || { authenticated: false };
      }

      var ovRes = await apiRequest('/api/commission/overview');
      var ovJson = await ovRes.json().catch(function () { return {}; });
      if (!ovRes.ok) throw new Error(ovJson.error || ('HTTP ' + ovRes.status));
      state.overview = ovJson;

      var catalog = Array.isArray(ovJson.catalog) ? ovJson.catalog : [];
      if (!state.selectedEventSlug) {
        if (qEvent && catalog.some(function (e) { return e.slug === qEvent; })) {
          state.selectedEventSlug = qEvent;
        } else {
          var firstChamp = catalog.find(function (e) { return e.kind === 'championship'; }) || catalog[0];
          state.selectedEventSlug = firstChamp ? firstChamp.slug : '';
        }
      }
      if (!state.protestEventSlug) state.protestEventSlug = state.selectedEventSlug;
      if (qTab && ['championship', 'global', 'decisions', 'protest', 'steward'].includes(qTab)) {
        state.activeTab = qTab;
        if (window.history && window.history.replaceState) {
          params.delete('tab');
          var cleanSearch = params.toString();
          window.history.replaceState({}, '', window.location.pathname + (cleanSearch ? '?' + cleanSearch : ''));
        }
      }
    } catch (e) {
      state.error = e.message || 'Impossible de charger les données de la Commission.';
    } finally {
      state.loading = false;
      renderAll();
    }
  }

  function renderWarningDots(count, threshold) {
    var maxDots = Math.max(threshold, Math.min(count, 10));
    var dots = [];
    for (var i = 0; i < maxDots; i++) {
      var cls = 'warn-dot';
      if (i < count) cls += count >= threshold ? ' over' : ' on';
      dots.push('<span class="' + cls + '"></span>');
    }
    return '<span class="warn-meter"><span class="warn-dots">' + dots.join('') + '</span> <span>' + count + ' / ' + threshold + '</span></span>';
  }

  function formatVerdictSummary(decision) {
    if (!decision) return '<span class="pill pill-pending">En attente</span>';
    if (decision.verdictType === 'no_further_action') {
      return '<span class="pill pill-dismissed">Classé sans suite</span>';
    }
    if (decision.verdictType === 'racing_incident') {
      return '<span class="pill pill-decided">Fait de course (sans sanction)</span>';
    }
    var parts = [];
    if (decision.warning) parts.push('Avertissement');
    if (decision.timeAdd) parts.push((decision.timeAdd > 0 ? '+' : '') + decision.timeAdd + ' s');
    if (decision.pointsDelta) parts.push((decision.pointsDelta > 0 ? '+' : '') + decision.pointsDelta + ' pt(s) champ.');
    if (decision.dq) parts.push('Disqualification (DQ)');
    if (decision.dnf) parts.push('DNF (<75%)');
    if (decision.dns) parts.push('DNS');
    if (decision.conductSeverity && decision.conductSeverity !== 'clean') {
      var sevLabels = { warning: 'Propreté −5', minor: 'Propreté −10', major: 'Propreté −20', severe: 'Propreté −35', dq: 'Propreté −50' };
      parts.push(sevLabels[decision.conductSeverity] || ('Propreté ' + decision.conductSeverity));
    } else if (decision.conductSeverity === 'clean') {
      parts.push('Propreté examinée (0 faute)');
    }
    return '<span class="pill pill-alert">Sanction : ' + esc(parts.join(' · ') || 'Décision appliquée') + '</span>';
  }

  function renderAuthBoxes() {
    var pilotBox = document.getElementById('pilot-auth-box');
    var stewardBox = document.getElementById('steward-auth-box');
    if (!pilotBox || !stewardBox) return;

    if (state.pilotSession.authenticated) {
      var myPending = (state.overview && state.overview.cases || []).filter(function (c) {
        return (c.status === 'pending' || c.status === 'in_review') &&
          (c.complainantId === state.pilotSession.driverId || c.respondentId === state.pilotSession.driverId);
      }).length;
      pilotBox.innerHTML =
        '<h2><span>🏎️ Espace Pilote</span> <span class="pill pill-decided">Connecté</span></h2>' +
        '<p class="note" style="margin-bottom:10px">Identifié en tant que <b>' + esc(state.pilotSession.name) + '</b>' +
        (state.pilotSession.team ? ' (' + esc(state.pilotSession.team) + ')' : '') +
        ' · Dossiers privés en cours te concernant : <b>' + myPending + '</b>.</p>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<button type="button" class="btn btn-red btn-sm" data-action="go-tab" data-tab="protest">✍️ Déposer / suivre une réclamation</button>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-action="pilot-logout">Se déconnecter</button>' +
        '</div>';
    } else {
      pilotBox.innerHTML =
        '<h2><span>🏎️ Connexion Pilote</span> <span class="pill pill-warn">Réclamations</span></h2>' +
        '<p class="note">Connecte-toi avec ton <b>Nom exact en course</b> et ton <b>SteamID64</b> (17 chiffres commençant par <code>7656119…</code>) pour déposer une réclamation ou suivre tes dossiers en attente en toute confidentialité.</p>' +
        '<form id="pilot-login-form" class="form-grid" style="align-items:end">' +
        '<label class="field">Nom du pilote<input type="text" name="name" placeholder="Ex : Karl74" required autocomplete="username" /></label>' +
        '<label class="field">SteamID64 (17 chiffres)<input type="password" name="steamId" placeholder="76561198XXXXXXXXX" pattern="7656119[0-9]{10}" required autocomplete="current-password" /></label>' +
        '<div><button type="submit" class="btn" style="width:100%">Se connecter Pilote</button></div>' +
        '</form>';
    }

    if (state.stewardSession.authenticated) {
      var allPending = (state.overview && state.overview.stats && state.overview.stats.pendingTotal) || 0;
      stewardBox.innerHTML =
        '<h2><span>⚖️ Espace Commissaire</span> <span class="pill pill-alert">Actif · ' + esc(state.stewardSession.user) + '</span></h2>' +
        '<p class="note" style="margin-bottom:10px">Session commissaire ouverte (' +
        (state.stewardSession.via === 'admin-cookie' ? 'Direction de course' : 'Commissaire') +
        '). <b>' + allPending + '</b> dossier(s) en attente de jugement. Toute décision se synchronise directement avec les classements Championnat &amp; Global.</p>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<button type="button" class="btn btn-red btn-sm" data-action="go-tab" data-tab="steward">⚖️ Juger les dossiers (' + allPending + ')</button>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-action="go-tab" data-tab="protest">+ Ouvrir une enquête d’office</button>' +
        (state.stewardSession.via === 'steward-cookie'
          ? '<button type="button" class="btn btn-ghost btn-sm" data-action="steward-logout">Déconnexion Commissaire</button>'
          : '<a class="btn btn-ghost btn-sm" href="/admin">Paddock / Admin →</a>') +
        '</div>';
    } else {
      stewardBox.innerHTML =
        '<h2><span>⚖️ Connexion Commissaire</span> <span class="pill pill-pending">Direction sportive</span></h2>' +
        '<p class="note">Réservé aux commissaires sportifs pour instruire les réclamations privées, ouvrir un dossier d’office, gérer les seuils d’avertissements et synchroniser les sanctions.</p>' +
        '<form id="steward-login-form" class="form-grid" style="align-items:end">' +
        '<label class="field">Identifiant<input type="text" name="username" placeholder="Identifiant commissaire" required autocomplete="username" /></label>' +
        '<label class="field">Mot de passe<input type="password" name="password" placeholder="Mot de passe" required autocomplete="current-password" /></label>' +
        '<div><button type="submit" class="btn btn-red" style="width:100%">Connexion Commissaire</button></div>' +
        '</form>';
    }
  }

  function renderKpis() {
    var el = document.getElementById('kpi-bar');
    if (!el) return;
    if (!state.overview) {
      el.innerHTML = '';
      return;
    }
    var ov = state.overview;
    var curEvWarn = ov.warnings && ov.warnings.byEvent && ov.warnings.byEvent[state.selectedEventSlug];
    var gWarn = ov.warnings && ov.warnings.global || { threshold: 5, alertsCount: 0, totalWarnings: 0 };
    var champAlerts = curEvWarn ? curEvWarn.alertsCount : 0;
    var globalAlerts = gWarn.alertsCount || 0;

    el.innerHTML =
      '<div class="kpi ' + (champAlerts > 0 ? 'alert' : 'gold') + '">' +
      '<span>Seuil Championnat sélectionné</span>' +
      '<strong>' + (curEvWarn ? curEvWarn.totalWarnings : 0) + ' avert.</strong>' +
      '<small>Alerte à ' + esc(ov.settings.championshipWarningThreshold) + ' avert. · ' +
      (champAlerts > 0 ? '<b>⚠️ ' + champAlerts + ' pilote(s) au seuil</b>' : 'Aucun pilote au seuil') + '</small>' +
      '</div>' +
      '<div class="kpi ' + (globalAlerts > 0 ? 'alert' : 'gold') + '">' +
      '<span>Cumul Global GDSP</span>' +
      '<strong>' + (gWarn.totalWarnings || 0) + ' avert.</strong>' +
      '<small>Alerte à ' + esc(ov.settings.globalWarningThreshold) + ' avert. · ' +
      (globalAlerts > 0 ? '<b>⚠️ ' + globalAlerts + ' pilote(s) au seuil</b>' : 'Aucun pilote au seuil') + '</small>' +
      '</div>' +
      '<div class="kpi green">' +
      '<span>Décisions publiées</span>' +
      '<strong>' + (ov.stats.decidedTotal || 0) + '</strong>' +
      '<small>Registre public synchronisé avec les classements</small>' +
      '</div>' +
      '<div class="kpi">' +
      '<span>Réclamations en instruction</span>' +
      '<strong>' + (ov.stats.pendingTotal || 0) + '</strong>' +
      '<small>Privées (visibles par les pilotes concernés &amp; commissaires)</small>' +
      '</div>';
  }

  function renderTabs() {
    var el = document.getElementById('main-tabs');
    if (!el || !state.overview) return;
    var ov = state.overview;
    var curEvWarn = ov.warnings.byEvent[state.selectedEventSlug];
    var champAlerts = curEvWarn ? curEvWarn.alertsCount : 0;
    var globAlerts = ov.warnings.global.alertsCount || 0;
    var pendingVisible = (ov.cases || []).filter(function (c) { return c.status === 'pending' || c.status === 'in_review'; }).length;

    var items = [
      { id: 'championship', label: 'Suivi Championnat', badge: champAlerts > 0 ? '⚠️ ' + champAlerts : (curEvWarn ? String(curEvWarn.drivers.length) : '0'), danger: champAlerts > 0 },
      { id: 'global', label: 'Suivi Global GDSP', badge: globAlerts > 0 ? '⚠️ ' + globAlerts : String(ov.warnings.global.drivers.length), danger: globAlerts > 0 },
      { id: 'decisions', label: 'Registre des décisions', badge: String(ov.stats.decidedTotal || 0), danger: false },
      { id: 'protest', label: state.stewardSession.authenticated ? 'Déposer / Auto-saisine' : 'Déposer & Mes réclamations', badge: pendingVisible > 0 && !state.stewardSession.authenticated ? String(pendingVisible) : '', danger: false }
    ];
    if (state.stewardSession.authenticated) {
      items.push({
        id: 'steward',
        label: '⚖️ Bureau des Commissaires',
        badge: String(ov.stats.pendingTotal || 0),
        danger: (ov.stats.pendingTotal || 0) > 0
      });
    }

    el.innerHTML = items.map(function (t) {
      return '<button type="button" class="tab-btn ' + (state.activeTab === t.id ? 'active' : '') + '" data-action="go-tab" data-tab="' + t.id + '">' +
        esc(t.label) +
        (t.badge !== '' ? '<span class="tab-badge ' + (t.danger ? 'danger' : '') + '">' + esc(t.badge) + '</span>' : '') +
        '</button>';
    }).join('');
  }

  function renderChampionshipTab() {
    var ov = state.overview;
    var catalog = ov.catalog || [];
    if (!catalog.length) {
      return '<div class="card"><h2>Suivi par Championnat</h2><p class="note">Aucun événement disponible pour le moment.</p></div>';
    }
    var evWarn = ov.warnings.byEvent[state.selectedEventSlug] || {
      name: state.selectedEventSlug,
      threshold: ov.settings.championshipWarningThreshold,
      alertsCount: 0,
      drivers: []
    };
    var optionsHtml = catalog.map(function (e) {
      var w = ov.warnings.byEvent[e.slug];
      var suffix = w && w.alertsCount > 0 ? ' (⚠️ ' + w.alertsCount + ' alerte)' : (w && w.totalWarnings > 0 ? ' (' + w.totalWarnings + ' avert.)' : '');
      return '<option value="' + esc(e.slug) + '" ' + (e.slug === state.selectedEventSlug ? 'selected' : '') + '>' + esc(e.name + suffix) + '</option>';
    }).join('');

    var rowsHtml = evWarn.drivers.length ? evWarn.drivers.map(function (d) {
      var detailsList = (d.warningDetails || []).map(function (det) {
        return '<div>• <b>' + esc(det.sessionLabel) + '</b>' +
          (det.caseNumber ? ' <span class="muted">(Dossier #' + det.caseNumber + ')</span>' : '') +
          (det.note ? ' — ' + esc(det.note) : '') + '</div>';
      }).join('');
      return '<tr class="' + (d.alertReached ? 'row-alert' : '') + '">' +
        '<td><b>' + esc(d.name) + '</b>' + (d.team ? '<br><small class="muted">' + esc(d.team) + '</small>' : '') + '</td>' +
        '<td>' + renderWarningDots(d.warnings, evWarn.threshold) + '</td>' +
        '<td>' + (d.alertReached
          ? '<span class="pill pill-alert">⚠️ Seuil atteint — Examen commissaire requis</span>'
          : (d.warnings > 0 ? '<span class="pill pill-warn">Sous surveillance</span>' : '<span class="muted">Aucun avertissement</span>')) +
        '</td>' +
        '<td>' + (d.timePenaltiesSec > 0 ? '+' + d.timePenaltiesSec + ' s' : '—') + '</td>' +
        '<td>' + (d.pointsDelta !== 0 ? (d.pointsDelta > 0 ? '+' : '') + d.pointsDelta + ' pt(s)' : '—') + '</td>' +
        '<td>' + (d.dqCount > 0 ? '<b style="color:var(--red)">' + d.dqCount + ' DQ</b>' : '—') + '</td>' +
        '<td>' + (detailsList || '<span class="muted">Sanction(s) sans avertissement cumulable</span>') +
        (state.stewardSession.authenticated && d.alertReached
          ? '<div style="margin-top:6px"><button type="button" class="btn btn-red btn-sm" data-action="prefill-inquiry" data-event="' + esc(state.selectedEventSlug) + '" data-driver="' + esc(d.driverId) + '">⚖️ Ouvrir un dossier de sanction manuelle</button></div>'
          : '') +
        '</td>' +
        '</tr>';
    }).join('') : '<tr><td colspan="7" class="muted">Aucun avertissement ni décision de Commission enregistrés sur cet événement.</td></tr>';

    return '<div class="card">' +
      '<h2><span>Suivi Commission — ' + esc(evWarn.name) + '</span>' +
      '<a class="btn btn-ghost btn-sm" href="/evenements/' + encodeURIComponent(state.selectedEventSlug) + '">Voir le classement de l’événement →</a></h2>' +
      '<div style="display:flex;gap:14px;align-items:end;flex-wrap:wrap;margin-bottom:14px">' +
      '<label class="field" style="min-width:280px;flex:1">Championnat / Événement<select id="champ-event-select">' + optionsHtml + '</select></label>' +
      '<p class="note" style="flex:2;margin:0"><b>Règle d’alerte d’avertissements :</b> à partir de <b>' + esc(evWarn.threshold) + ' avertissement(s)</b> sur un même championnat, une alerte visuelle signale le pilote à la Commission. Les commissaires choisissent toujours la sanction appropriée au cas par cas (aucune pénalité automatique aveugle).</p>' +
      '</div>' +
      '<div class="table-wrap"><table><thead><tr>' +
      '<th>Pilote</th><th>Avertissements</th><th>Statut Seuil</th><th>Cumul Temps</th><th>Points Champ.</th><th>DQ</th><th>Historique des avertissements</th>' +
      '</tr></thead><tbody>' + rowsHtml + '</tbody></table></div>' +
      '</div>';
  }

  function renderGlobalTab() {
    var ov = state.overview;
    var g = ov.warnings.global;
    var rowsHtml = g.drivers.length ? g.drivers.map(function (d) {
      var detailsList = (d.warningDetails || []).map(function (det) {
        return '<div>• <b>' + esc(det.eventName) + '</b> (' + esc(det.sessionLabel) + ')' +
          (det.note ? ' — ' + esc(det.note) : '') + '</div>';
      }).join('');
      return '<tr class="' + (d.alertReached ? 'row-alert' : '') + '">' +
        '<td><b>' + esc(d.name) + '</b>' + (d.team ? '<br><small class="muted">' + esc(d.team) + '</small>' : '') + '</td>' +
        '<td>' + renderWarningDots(d.warnings, g.threshold) + '</td>' +
        '<td>' + (d.alertReached
          ? '<span class="pill pill-alert">⚠️ Seuil Global atteint (' + d.warnings + '/' + g.threshold + ')</span>'
          : (d.warnings > 0 ? '<span class="pill pill-warn">' + d.eventsCount + ' événement(s)</span>' : '<span class="muted">0 avertissement</span>')) +
        '</td>' +
        '<td>' + d.decisionsCount + '</td>' +
        '<td>' + (d.timePenaltiesSec > 0 ? '+' + d.timePenaltiesSec + ' s' : '—') + '</td>' +
        '<td>' + (d.dqCount > 0 ? '<b style="color:var(--red)">' + d.dqCount + ' DQ</b>' : '—') + '</td>' +
        '<td>' + (detailsList || '<span class="muted">Décisions sportives hors avertissement</span>') + '</td>' +
        '</tr>';
    }).join('') : '<tr><td colspan="7" class="muted">Aucune décision ni avertissement enregistrés sur l’ensemble des événements GDSP.</td></tr>';

    return '<div class="card">' +
      '<h2><span>Suivi Global inter-événements GDSP</span> <span class="pill pill-warn">Seuil Global : ' + esc(g.threshold) + ' avertissements</span></h2>' +
      '<p class="note">Cumul de tous les avertissements et sanctions prononcés par la Commission sur l’ensemble des championnats, endurances, cups et opens GDSP. Lorsqu’un pilote atteint <b>' + esc(g.threshold) + ' avertissements</b> au Global, une alerte prévient la Direction de course qui statue manuellement sur les suites sportives.</p>' +
      '<div class="table-wrap"><table><thead><tr>' +
      '<th>Pilote</th><th>Cumul Global</th><th>État d’alerte</th><th>Décisions</th><th>Cumul Temps</th><th>DQ</th><th>Détail inter-championnats</th>' +
      '</tr></thead><tbody>' + rowsHtml + '</tbody></table></div>' +
      '</div>';
  }

  function renderCaseCard(c, options) {
    options = options || {};
    var isPending = c.status === 'pending' || c.status === 'in_review';
    var boxCls = isPending ? 'pending' : (c.status === 'dismissed' ? 'dismissed' : 'decided');
    var statusPill = c.status === 'pending'
      ? '<span class="pill pill-pending">En attente d’examen</span>'
      : c.status === 'in_review'
        ? '<span class="pill pill-review">En cours d’instruction</span>'
        : formatVerdictSummary(c.decision);

    var canRespondAsPilot = state.pilotSession.authenticated &&
      isPending &&
      c.respondentId === state.pilotSession.driverId;

    var html = '<article class="case-box ' + boxCls + '">' +
      '<div class="case-head">' +
      '<div>' +
      '<strong>Dossier #' + esc(c.caseNumber) + ' — ' + esc(c.eventName || c.eventSlug) + '</strong> ' +
      '<span class="case-meta">· ' + esc(c.sessionLabel || 'Hors session') + (c.lapOrTime ? ' · Repère : ' + esc(c.lapOrTime) : '') + '</span>' +
      '<div class="case-meta">Ouvert le ' + fmtDate(c.createdAt) + ' · ' +
      (c.origin === 'steward_inquiry' ? 'Auto-saisine Direction de course' : ('Plaignant : <b>' + esc(c.complainantName) + '</b>')) +
      ' → Pilote visé : <b>' + esc(c.respondentName) + '</b></div>' +
      '</div>' +
      '<div>' + statusPill + '</div>' +
      '</div>' +
      '<div style="font-size:0.9rem;white-space:pre-line">' + esc(c.description) + '</div>' +
      (c.evidenceUrl ? '<div style="margin-top:6px"><a href="' + esc(c.evidenceUrl) + '" target="_blank" rel="noopener noreferrer" style="color:var(--red);font-weight:700;font-size:0.83rem">🎬 Voir la vidéo / preuve jointe ↗</a></div>' : '') +
      (c.respondentNote ? '<div style="margin-top:8px;padding:8px 10px;background:#f7f3e8;border-left:3px solid var(--gold);font-size:0.84rem"><b>Observation du pilote visé (' + esc(c.respondentName) + ') :</b><br>' + esc(c.respondentNote) + '</div>' : '');

    if (c.decision) {
      html += '<div class="verdict-banner">' +
        '<div><b>Motif officiel (' + esc(c.decision.decidedBy || 'Commission') + ' · ' + fmtDate(c.decision.decidedAt) + ') :</b> ' + esc(c.decision.reason) + '</div>' +
        (c.decision.sanctionedDriverName ? '<div style="margin-top:4px;font-size:0.8rem;color:var(--muted)">Pilote concerné par la mesure : <b>' + esc(c.decision.sanctionedDriverName) + '</b>' +
          (c.decision.syncedStandings ? ' · ✓ Synchronisé avec le classement officiel &amp; le Global' : '') + '</div>' : '') +
        '</div>';
    }

    if (canRespondAsPilot) {
      html += '<form class="pilot-response-form" data-case-id="' + esc(c.id) + '" style="margin-top:10px">' +
        '<label class="field">Ton droit de réponse / explication pour les commissaires (privé pendant l’instruction)' +
        '<textarea name="respondentNote" rows="2" placeholder="Explique ton point de vue ou ajoute un lien replay…">' + esc(c.respondentNote || '') + '</textarea></label>' +
        '<div style="margin-top:6px"><button type="submit" class="btn btn-sm">Enregistrer ma réponse</button></div>' +
        '</form>';
    }

    if (options.allowJudge && state.stewardSession.authenticated) {
      var isOpen = state.openJudgeCaseId === c.id;
      html += '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">' +
        '<button type="button" class="btn btn-red btn-sm" data-action="toggle-judge" data-case-id="' + esc(c.id) + '">' +
        (isOpen ? 'Fermer le formulaire de jugement' : (c.decision ? '✏️ Modifier le verdict' : '⚖️ Juger ce dossier')) +
        '</button>' +
        (c.status === 'pending' ? '<button type="button" class="btn btn-ghost btn-sm" data-action="mark-review" data-case-id="' + esc(c.id) + '">Passer « En cours d’instruction »</button>' : '') +
        '<button type="button" class="btn btn-ghost btn-sm" style="color:var(--red);border-color:var(--red)" data-action="delete-case" data-case-id="' + esc(c.id) + '">Supprimer le dossier</button>' +
        '</div>';
      if (isOpen) {
        html += renderJudgeFormHtml(c);
      }
    }

    html += '</article>';
    return html;
  }

  function renderJudgeFormHtml(c) {
    var ov = state.overview;
    var evCat = (ov.catalog || []).find(function (e) { return e.slug === c.eventSlug; });
    var drivers = evCat ? evCat.drivers : [];
    var dec = c.decision || {};
    var currentTarget = dec.sanctionedDriverId || c.respondentId;

    // Vérifier si le pilote visé est déjà proche ou au-dessus du seuil d'avertissements
    var evWarn = ov.warnings.byEvent[c.eventSlug];
    var drvChampWarn = evWarn && evWarn.drivers.find(function (d) { return d.driverId === currentTarget; });
    var drvGlobWarn = ov.warnings.global.drivers.find(function (d) { return d.driverId === currentTarget; });

    var warnBanner = '';
    if ((drvChampWarn && drvChampWarn.warnings > 0) || (drvGlobWarn && drvGlobWarn.warnings > 0)) {
      var cCount = drvChampWarn ? drvChampWarn.warnings : 0;
      var gCount = drvGlobWarn ? drvGlobWarn.warnings : 0;
      var cThresh = ov.settings.championshipWarningThreshold;
      var gThresh = ov.settings.globalWarningThreshold;
      var isAlert = cCount >= cThresh || gCount >= gThresh || (cCount + 1 >= cThresh) || (gCount + 1 >= gThresh);
      warnBanner = '<div class="status-msg ' + (isAlert ? 'err' : 'ok') + '" style="margin-bottom:12px">' +
        '📊 <b>Historique d’avertissements de ' + esc(c.respondentName) + ' :</b> ' +
        cCount + ' / ' + cThresh + ' sur ce championnat · ' + gCount + ' / ' + gThresh + ' sur le Global. ' +
        (cCount >= cThresh || gCount >= gThresh
          ? '<b>⚠️ Ce pilote a déjà atteint le seuil d’alerte ! Choisis librement la sanction appropriée ci-dessous.</b>'
          : (cCount + 1 >= cThresh || gCount + 1 >= gThresh ? 'Un nouvel avertissement lui fera atteindre le seuil d’alerte.' : '')) +
        '</div>';
    }

    var driverOptions = drivers.map(function (d) {
      return '<option value="' + esc(d.id) + '" ' + (d.id === currentTarget ? 'selected' : '') + '>' + esc(d.name) + '</option>';
    }).join('');
    if (!drivers.some(function (d) { return d.id === currentTarget; }) && currentTarget) {
      driverOptions = '<option value="' + esc(currentTarget) + '" selected>' + esc(c.respondentName || currentTarget) + '</option>' + driverOptions;
    }

    return '<form class="judge-drawer judge-case-form" data-case-id="' + esc(c.id) + '">' +
      warnBanner +
      '<div class="form-grid">' +
      '<label class="field">Nature du verdict' +
      '<select name="verdictType">' +
      '<option value="sanction" ' + (dec.verdictType === 'sanction' || !dec.verdictType ? 'selected' : '') + '>Sanction sportive / Avertissement</option>' +
      '<option value="racing_incident" ' + (dec.verdictType === 'racing_incident' ? 'selected' : '') + '>Fait de course (aucune sanction)</option>' +
      '<option value="no_further_action" ' + (dec.verdictType === 'no_further_action' ? 'selected' : '') + '>Classé sans suite / Irrecevable</option>' +
      '</select></label>' +
      '<label class="field">Pilote visé par la décision' +
      '<select name="sanctionedDriverId">' + driverOptions + '</select></label>' +
      '<label class="field">Pénalité temps en course (secondes)<small>Ex: 5, 10, 30 (0 si aucune)</small>' +
      '<input type="number" step="1" name="timeAdd" value="' + esc(dec.timeAdd || 0) + '" /></label>' +
      '<label class="field">Ajustement points Championnat<small>Négatif = retrait (ex: -5), 0 = aucun</small>' +
      '<input type="number" step="0.5" name="pointsDelta" value="' + esc(dec.pointsDelta || 0) + '" /></label>' +
      '</div>' +
      '<div style="display:flex;gap:16px;flex-wrap:wrap;margin:12px 0;padding:10px;background:#fff;border:1px solid var(--border);border-radius:4px">' +
      '<label style="display:inline-flex;align-items:center;gap:6px;font-weight:700;font-size:0.84rem"><input type="checkbox" name="warning" ' + (dec.warning ? 'checked' : '') + ' /> ⚠️ Ajouter 1 Avertissement officiel (cumulable Championnat &amp; Global)</label>' +
      '<label style="display:inline-flex;align-items:center;gap:6px;font-weight:700;font-size:0.84rem;color:var(--red)"><input type="checkbox" name="dq" ' + (dec.dq ? 'checked' : '') + ' /> 🏴 Disqualification (DQ)</label>' +
      '<label style="display:inline-flex;align-items:center;gap:6px;font-size:0.84rem"><input type="checkbox" name="dnf" ' + (dec.dnf ? 'checked' : '') + ' /> DNF (&lt;75%)</label>' +
      '<label style="display:inline-flex;align-items:center;gap:6px;font-size:0.84rem"><input type="checkbox" name="dns" ' + (dec.dns ? 'checked' : '') + ' /> DNS</label>' +
      '</div>' +
      '<div class="form-grid" style="margin-bottom:10px">' +
      '<label class="field">Qualification Propreté (Classement Global)' +
      '<select name="conductSeverity">' +
      '<option value="" ' + (!dec.conductSeverity ? 'selected' : '') + '>— Ne pas qualifier la propreté Global —</option>' +
      '<option value="clean" ' + (dec.conductSeverity === 'clean' ? 'selected' : '') + '>Course examinée : aucune faute retenue (100/100)</option>' +
      '<option value="warning" ' + (dec.conductSeverity === 'warning' ? 'selected' : '') + '>Avertissement conduite (−5 pts propreté)</option>' +
      '<option value="minor" ' + (dec.conductSeverity === 'minor' ? 'selected' : '') + '>Faute légère (−10 pts propreté)</option>' +
      '<option value="major" ' + (dec.conductSeverity === 'major' ? 'selected' : '') + '>Faute importante (−20 pts propreté)</option>' +
      '<option value="severe" ' + (dec.conductSeverity === 'severe' ? 'selected' : '') + '>Faute grave / mise en danger (−35 pts propreté)</option>' +
      '<option value="dq" ' + (dec.conductSeverity === 'dq' ? 'selected' : '') + '>DQ comportementale (−50 pts propreté)</option>' +
      '</select></label>' +
      '<div style="display:flex;flex-direction:column;justify-content:end;gap:6px;font-size:0.82rem">' +
      '<label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" name="conductReturned" ' + (dec.conductReturned ? 'checked' : '') + ' /> Attente / position rendue validée (réduit de moitié hors faute grave)</label>' +
      '<label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" name="conductIntentional" ' + (dec.conductIntentional ? 'checked' : '') + ' /> Acte volontaire retenu (aucune atténuation)</label>' +
      '</div>' +
      '</div>' +
      '<label class="field">Motif officiel de la décision (publié dans le registre et synchronisé dans les résultats)' +
      '<textarea name="reason" required placeholder="Ex : Freinage tardif au virage 1 causant une collision avec perte de places…">' + esc(dec.reason || '') + '</textarea></label>' +
      '<div style="margin-top:10px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
      '<button type="submit" class="btn btn-red">✅ Valider le verdict &amp; synchroniser les classements</button>' +
      '<span class="muted" style="font-size:0.78rem">Met à jour immédiatement le classement du championnat et le Global, et rend la décision publique.</span>' +
      '</div>' +
      '</form>';
  }

  function renderDecisionsTab() {
    var ov = state.overview;
    var decided = (ov.cases || []).filter(function (c) {
      return c.status === 'decided' || c.status === 'dismissed';
    });
    return '<div class="card">' +
      '<h2><span>Registre public des décisions rendues</span> <span class="pill pill-decided">' + decided.length + ' décision(s)</span></h2>' +
      '<p class="note">Toutes les décisions clôturées par la Commission sont publiques. Les réclamations encore en attente d’examen demeurent strictement confidentielles jusqu’au verdict.</p>' +
      (decided.length
        ? decided.map(function (c) { return renderCaseCard(c, { allowJudge: state.stewardSession.authenticated }); }).join('')
        : '<p class="note">Aucune décision clôturée dans le registre pour le moment.</p>') +
      '</div>';
  }

  function renderProtestTab() {
    var ov = state.overview;
    var isSteward = state.stewardSession.authenticated;
    var isPilot = state.pilotSession.authenticated;
    var catalog = ov.catalog || [];

    // Filtrer les événements accessibles au pilote connecté (ceux où il apparaît dans les résultats)
    var eligibleEvents = catalog;
    if (!isSteward && isPilot) {
      eligibleEvents = catalog.filter(function (ev) {
        return (ev.drivers || []).some(function (d) { return d.id === state.pilotSession.driverId; });
      });
    }

    var myPrivateCases = (ov.cases || []).filter(function (c) {
      return c.status === 'pending' || c.status === 'in_review';
    });

    var formHtml = '';
    if (!isPilot && !isSteward) {
      formHtml = '<div class="card">' +
        '<h2>Déposer une réclamation</h2>' +
        '<p class="note">Pour déposer une réclamation officielle ou consulter l’avancement de tes réclamations en attente, connecte-toi ci-dessus dans l’encadré <b>Connexion Pilote (Nom + SteamID64)</b>.</p>' +
        '</div>';
    } else if (!eligibleEvents.length) {
      formHtml = '<div class="card">' +
        '<h2>Déposer une réclamation</h2>' +
        '<p class="note">Aucun événement avec résultats importés disponible pour déposer un dossier.</p>' +
        '</div>';
    } else {
      if (!eligibleEvents.some(function (e) { return e.slug === state.protestEventSlug; })) {
        state.protestEventSlug = eligibleEvents[0].slug;
        state.protestSessionKey = '';
      }
      var selectedEv = eligibleEvents.find(function (e) { return e.slug === state.protestEventSlug; }) || eligibleEvents[0];
      var sessionOpts = ['<option value="">— Choisir la manche / session concernée —</option>'];
      (selectedEv.rounds || []).forEach(function (r) {
        (r.sessions || []).forEach(function (s) {
          var k = r.roundIndex + ':' + s.sessionIndex;
          sessionOpts.push('<option value="' + esc(k) + '" ' + (state.protestSessionKey === k ? 'selected' : '') + '>' + esc(s.label) + '</option>');
        });
      });
      if (isSteward) {
        sessionOpts.push('<option value="none" ' + (state.protestSessionKey === 'none' ? 'selected' : '') + '>Hors session (pénalité de points championnat uniquement)</option>');
      }

      // Liste des pilotes de la session choisie (ou de tout l'événement)
      var candidateDrivers = selectedEv.drivers || [];
      if (state.protestSessionKey && state.protestSessionKey !== 'none') {
        var sp = state.protestSessionKey.split(':');
        var rObj = (selectedEv.rounds || [])[Number(sp[0])];
        var sObj = rObj && (rObj.sessions || [])[Number(sp[1])];
        if (sObj && Array.isArray(sObj.drivers) && sObj.drivers.length) {
          candidateDrivers = sObj.drivers;
        }
      }
      var respondentOpts = ['<option value="">— Sélectionner le pilote visé —</option>'];
      candidateDrivers.forEach(function (d) {
        if (!isSteward && isPilot && d.id === state.pilotSession.driverId) return;
        respondentOpts.push('<option value="' + esc(d.id) + '">' + esc(d.name) + (d.team ? ' (' + esc(d.team) + ')' : '') + '</option>');
      });

      var complainantField = '';
      if (isSteward) {
        var compOpts = ['<option value="">Direction de course (auto-saisine d’office)</option>'];
        (selectedEv.drivers || []).forEach(function (d) {
          compOpts.push('<option value="' + esc(d.id) + '">Réclamation au nom de : ' + esc(d.name) + '</option>');
        });
        complainantField = '<label class="field">Origine du dossier<select name="complainantId">' + compOpts.join('') + '</select></label>';
      }

      formHtml = '<div class="card">' +
        '<h2>' + (isSteward ? '⚖️ Ouvrir un dossier / Réclamation ou Auto-saisine' : '✍️ Déposer une réclamation officielle') + '</h2>' +
        '<p class="note">Ta réclamation restera <b>strictement confidentielle</b> (visible uniquement par toi, le pilote concerné et les commissaires) tant qu’elle n’aura pas été jugée.</p>' +
        '<form id="create-case-form">' +
        '<div class="form-grid" style="margin-bottom:12px">' +
        '<label class="field">Événement / Championnat<select name="eventSlug" id="protest-event-select">' +
        eligibleEvents.map(function (e) {
          return '<option value="' + esc(e.slug) + '" ' + (e.slug === selectedEv.slug ? 'selected' : '') + '>' + esc(e.name) + '</option>';
        }).join('') +
        '</select></label>' +
        '<label class="field">Manche &amp; Session<select name="sessionKey" id="protest-session-select" required>' + sessionOpts.join('') + '</select></label>' +
        complainantField +
        '<label class="field">Pilote impliqué / visé<select name="respondentId" id="protest-respondent-select" required>' + respondentOpts.join('') + '</select></label>' +
        '<label class="field">Tour / Chrono / Virage<input type="text" name="lapOrTime" placeholder="Ex : Tour 4, virage 2 (12:34 replay)" maxlength="120" /></label>' +
        '<label class="field">Lien vidéo / preuve (optionnel)<input type="url" name="evidenceUrl" placeholder="https://youtu.be/… ou clip Discord" /></label>' +
        '</div>' +
        '<label class="field">Description factuelle de l’incident (10 caractères min.)' +
        '<textarea name="description" required minlength="10" placeholder="Décris factuellement l’action en piste sans animosité (contexte, contact, perte de temps ou de places, attente éventuelle)…"></textarea></label>' +
        '<div style="margin-top:12px"><button type="submit" class="btn btn-red">📨 Transmettre à la Commission</button></div>' +
        '</form>' +
        '</div>';
    }

    var pendingListHtml = '';
    if (isPilot || isSteward) {
      pendingListHtml = '<div class="card">' +
        '<h2><span>🔒 Dossiers confidentiels en cours d’instruction</span> <span class="pill pill-pending">' + myPrivateCases.length + '</span></h2>' +
        '<p class="note">' + (isSteward
          ? 'Vue complète Commissaire de tous les dossiers en attente.'
          : 'Seuls les dossiers en attente où tu es plaignant ou directement visé apparaissent ici.') + '</p>' +
        (myPrivateCases.length
          ? myPrivateCases.map(function (c) { return renderCaseCard(c, { allowJudge: isSteward }); }).join('')
          : '<p class="note">Aucun dossier en attente ne te concerne actuellement.</p>') +
        '</div>';
    }

    return formHtml + pendingListHtml;
  }

  function renderStewardTab() {
    if (!state.stewardSession.authenticated) {
      return '<div class="card"><h2>Bureau des Commissaires</h2><p class="note">Connecte-toi en tant que Commissaire ci-dessus pour accéder à cet espace.</p></div>';
    }
    var ov = state.overview;
    var pendingCases = (ov.cases || []).filter(function (c) {
      return c.status === 'pending' || c.status === 'in_review';
    });

    // Récapitulatif rapide de toutes les alertes de seuil actives (Championnat + Global)
    var activeChampAlerts = [];
    Object.keys(ov.warnings.byEvent || {}).forEach(function (slug) {
      var evW = ov.warnings.byEvent[slug];
      (evW.drivers || []).forEach(function (d) {
        if (d.alertReached) {
          activeChampAlerts.push({ eventSlug: slug, eventName: evW.name, driver: d });
        }
      });
    });
    var activeGlobalAlerts = (ov.warnings.global.drivers || []).filter(function (d) { return d.alertReached; });

    var alertsPanel = '<div class="card steward-card">' +
      '<h2><span>🚨 Alertes de cumul d’avertissements &amp; Réglage des seuils</span></h2>' +
      '<p class="note">Mode <b>Alerte visuelle + décision manuelle</b> : lorsqu’un pilote atteint un seuil, il apparaît ci-dessous pour examen par les commissaires. Aucune sanction automatique n’est appliquée sans validation humaine.</p>' +
      '<form id="steward-settings-form" class="form-grid" style="align-items:end;margin-bottom:14px;padding:12px;background:var(--panel-2);border-radius:5px">' +
      '<label class="field">Seuil d’alerte par Championnat<small>Nombre d’avertissements sur un même événement</small>' +
      '<input type="number" min="1" max="50" name="championshipWarningThreshold" value="' + esc(ov.settings.championshipWarningThreshold) + '" required /></label>' +
      '<label class="field">Seuil d’alerte Global GDSP<small>Nombre d’avertissements cumulés tous événements confondus</small>' +
      '<input type="number" min="1" max="100" name="globalWarningThreshold" value="' + esc(ov.settings.globalWarningThreshold) + '" required /></label>' +
      '<div><button type="submit" class="btn">💾 Enregistrer les seuils</button></div>' +
      '</form>';

    if (activeChampAlerts.length || activeGlobalAlerts.length) {
      alertsPanel += '<h3>Pilotes ayant atteint un seuil d’avertissements</h3><div class="table-wrap"><table><thead><tr><th>Portée</th><th>Événement</th><th>Pilote</th><th>Compteur</th><th>Action Commissaire</th></tr></thead><tbody>';
      activeChampAlerts.forEach(function (item) {
        alertsPanel += '<tr class="row-alert"><td><span class="pill pill-alert">Championnat</span></td><td><b>' + esc(item.eventName) + '</b></td><td><b>' + esc(item.driver.name) + '</b></td><td>' + renderWarningDots(item.driver.warnings, item.driver.threshold) + '</td>' +
          '<td><button type="button" class="btn btn-red btn-sm" data-action="prefill-inquiry" data-event="' + esc(item.eventSlug) + '" data-driver="' + esc(item.driver.driverId) + '">Ouvrir un dossier de sanction</button></td></tr>';
      });
      activeGlobalAlerts.forEach(function (d) {
        alertsPanel += '<tr class="row-alert"><td><span class="pill pill-alert">GLOBAL GDSP</span></td><td>Tous événements (' + d.eventsCount + ')</td><td><b>' + esc(d.name) + '</b></td><td>' + renderWarningDots(d.warnings, d.threshold) + '</td>' +
          '<td><span class="muted">Choisir l’événement concerné pour statuer</span></td></tr>';
      });
      alertsPanel += '</tbody></table></div>';
    } else {
      alertsPanel += '<p class="note" style="color:var(--green);font-weight:700">✓ Aucun pilote n’a actuellement atteint le seuil d’alerte Championnat ou Global.</p>';
    }
    alertsPanel += '</div>';

    var queuePanel = '<div class="card">' +
      '<h2><span>File d’instruction des réclamations en attente</span> <span class="pill pill-pending">' + pendingCases.length + ' à traiter</span></h2>' +
      (pendingCases.length
        ? pendingCases.map(function (c) { return renderCaseCard(c, { allowJudge: true }); }).join('')
        : '<p class="note">Aucune réclamation en attente de jugement.</p>') +
      '</div>';

    return alertsPanel + queuePanel;
  }

  function renderContent() {
    var el = document.getElementById('tab-content');
    if (!el) return;
    if (state.loading) {
      el.innerHTML = '<div class="card"><p class="note">Chargement du portail de la Commission…</p></div>';
      return;
    }
    if (state.error) {
      el.innerHTML = '<div class="card"><h2>Service temporairement indisponible</h2><p class="note" style="color:var(--red)">' + esc(state.error) + '</p><button type="button" class="btn" id="retry-load-btn">Réessayer</button></div>';
      return;
    }
    if (state.activeTab === 'global') el.innerHTML = renderGlobalTab();
    else if (state.activeTab === 'decisions') el.innerHTML = renderDecisionsTab();
    else if (state.activeTab === 'protest') el.innerHTML = renderProtestTab();
    else if (state.activeTab === 'steward') el.innerHTML = renderStewardTab();
    else el.innerHTML = renderChampionshipTab();
  }

  function renderAll() {
    renderAuthBoxes();
    renderKpis();
    renderTabs();
    renderContent();
  }

  // --- Gestionnaires d'événements délégués ---
  document.addEventListener('click', async function (ev) {
    var btn = ev.target.closest('[data-action]');
    if (!btn) {
      if (ev.target && ev.target.id === 'retry-load-btn') refreshAll();
      return;
    }
    var action = btn.getAttribute('data-action');
    if (action === 'go-tab') {
      state.activeTab = btn.getAttribute('data-tab') || 'championship';
      renderTabs();
      renderContent();
    } else if (action === 'pilot-logout') {
      await apiRequest('/api/commission/pilot/logout', { method: 'POST', role: 'pilot' });
      setFeedback('ok', 'Session Pilote déconnectée.');
      await refreshAll();
    } else if (action === 'steward-logout') {
      await apiRequest('/api/commission/steward/logout', { method: 'POST', role: 'steward' });
      if (state.activeTab === 'steward') state.activeTab = 'championship';
      setFeedback('ok', 'Session Commissaire déconnectée.');
      await refreshAll();
    } else if (action === 'toggle-judge') {
      var cid = btn.getAttribute('data-case-id');
      state.openJudgeCaseId = state.openJudgeCaseId === cid ? '' : cid;
      renderContent();
    } else if (action === 'mark-review') {
      var rid = btn.getAttribute('data-case-id');
      var r = await apiRequest('/api/commission/cases/' + encodeURIComponent(rid) + '/judge', {
        method: 'POST',
        role: 'steward',
        body: { action: 'in_review' }
      });
      var j = await r.json().catch(function () { return {}; });
      if (!r.ok) return setFeedback('err', j.error || 'Action refusée.');
      setFeedback('ok', 'Dossier marqué « En cours d’instruction ».');
      await refreshAll();
    } else if (action === 'delete-case') {
      var did = btn.getAttribute('data-case-id');
      if (!window.confirm('Supprimer définitivement ce dossier ? Si une sanction y était liée, elle sera aussi retirée du classement.')) return;
      var delRes = await apiRequest('/api/commission/cases/' + encodeURIComponent(did), {
        method: 'DELETE',
        role: 'steward'
      });
      var delJson = await delRes.json().catch(function () { return {}; });
      if (!delRes.ok) return setFeedback('err', delJson.error || 'Suppression refusée.');
      setFeedback('ok', 'Dossier supprimé.');
      await refreshAll();
    } else if (action === 'prefill-inquiry') {
      state.protestEventSlug = btn.getAttribute('data-event') || state.selectedEventSlug;
      state.protestSessionKey = 'none';
      state.activeTab = 'protest';
      renderTabs();
      renderContent();
      var respSel = document.getElementById('protest-respondent-select');
      if (respSel) respSel.value = btn.getAttribute('data-driver') || '';
    }
  });

  document.addEventListener('change', function (ev) {
    if (ev.target && ev.target.id === 'champ-event-select') {
      state.selectedEventSlug = ev.target.value;
      renderKpis();
      renderTabs();
      renderContent();
    } else if (ev.target && ev.target.id === 'protest-event-select') {
      state.protestEventSlug = ev.target.value;
      state.protestSessionKey = '';
      renderContent();
    } else if (ev.target && ev.target.id === 'protest-session-select') {
      var prevResp = (document.getElementById('protest-respondent-select') || {}).value || '';
      state.protestSessionKey = ev.target.value;
      renderContent();
      var nextResp = document.getElementById('protest-respondent-select');
      if (nextResp && prevResp) nextResp.value = prevResp;
    }
  });

  document.addEventListener('submit', async function (ev) {
    var form = ev.target;
    if (!form || !form.tagName || form.tagName !== 'FORM') return;

    if (form.id === 'pilot-login-form') {
      ev.preventDefault();
      var fd = new FormData(form);
      var r = await apiRequest('/api/commission/pilot/login', {
        method: 'POST',
        body: { name: fd.get('name'), steamId: fd.get('steamId') }
      });
      var j = await r.json().catch(function () { return {}; });
      if (!r.ok) return setFeedback('err', j.error || 'Connexion Pilote refusée.');
      setFeedback('ok', 'Bienvenue ' + (j.pilot && j.pilot.name || '') + ' ! Tu peux maintenant déposer ou suivre tes réclamations.');
      await refreshAll();
    } else if (form.id === 'steward-login-form') {
      ev.preventDefault();
      var sfd = new FormData(form);
      var sr = await apiRequest('/api/commission/steward/login', {
        method: 'POST',
        body: { username: sfd.get('username'), password: sfd.get('password') }
      });
      var sj = await sr.json().catch(function () { return {}; });
      if (!sr.ok) return setFeedback('err', sj.error || 'Connexion Commissaire refusée.');
      state.activeTab = 'steward';
      setFeedback('ok', 'Connecté en tant que Commissaire (' + (sj.user || '') + ').');
      await refreshAll();
    } else if (form.id === 'create-case-form') {
      ev.preventDefault();
      var cfd = new FormData(form);
      var sessKey = String(cfd.get('sessionKey') || '');
      var payload = {
        eventSlug: cfd.get('eventSlug'),
        respondentId: cfd.get('respondentId'),
        complainantId: cfd.get('complainantId') || '',
        origin: state.stewardSession.authenticated && !cfd.get('complainantId') ? 'steward_inquiry' : 'pilot_protest',
        lapOrTime: cfd.get('lapOrTime') || '',
        evidenceUrl: cfd.get('evidenceUrl') || '',
        description: cfd.get('description') || ''
      };
      if (sessKey && sessKey !== 'none' && sessKey.includes(':')) {
        var parts = sessKey.split(':');
        payload.roundIndex = Number(parts[0]);
        payload.sessionIndex = Number(parts[1]);
      }
      var cr = await apiRequest('/api/commission/cases', {
        method: 'POST',
        role: state.stewardSession.authenticated && (!state.pilotSession.authenticated || payload.origin === 'steward_inquiry') ? 'steward' : 'pilot',
        body: payload
      });
      var cj = await cr.json().catch(function () { return {}; });
      if (!cr.ok) return setFeedback('err', cj.error || 'Enregistrement impossible.');
      form.reset();
      if (state.stewardSession.authenticated) {
        state.openJudgeCaseId = cj.case.id;
        state.activeTab = 'steward';
      }
      setFeedback('ok', 'Dossier #' + cj.case.caseNumber + ' transmis à la Commission.');
      await refreshAll();
    } else if (form.classList.contains('pilot-response-form')) {
      ev.preventDefault();
      var caseId = form.getAttribute('data-case-id');
      var rfd = new FormData(form);
      var rr = await apiRequest('/api/commission/cases/' + encodeURIComponent(caseId) + '/response', {
        method: 'POST',
        role: 'pilot',
        body: { respondentNote: rfd.get('respondentNote') }
      });
      var rj = await rr.json().catch(function () { return {}; });
      if (!rr.ok) return setFeedback('err', rj.error || 'Impossible d’enregistrer ta réponse.');
      setFeedback('ok', 'Observation enregistrée pour les commissaires.');
      await refreshAll();
    } else if (form.classList.contains('judge-case-form')) {
      ev.preventDefault();
      var jCaseId = form.getAttribute('data-case-id');
      var jfd = new FormData(form);
      var jBody = {
        verdictType: jfd.get('verdictType'),
        sanctionedDriverId: jfd.get('sanctionedDriverId'),
        timeAdd: Number(jfd.get('timeAdd') || 0),
        pointsDelta: Number(jfd.get('pointsDelta') || 0),
        warning: jfd.get('warning') === 'on',
        dq: jfd.get('dq') === 'on',
        dnf: jfd.get('dnf') === 'on',
        dns: jfd.get('dns') === 'on',
        conductSeverity: jfd.get('conductSeverity') || '',
        conductReturned: jfd.get('conductReturned') === 'on',
        conductIntentional: jfd.get('conductIntentional') === 'on',
        reason: jfd.get('reason') || ''
      };
      var jr = await apiRequest('/api/commission/cases/' + encodeURIComponent(jCaseId) + '/judge', {
        method: 'POST',
        role: 'steward',
        body: jBody
      });
      var jj = await jr.json().catch(function () { return {}; });
      if (!jr.ok) return setFeedback('err', jj.error || 'Jugement refusé.');
      state.openJudgeCaseId = '';
      var alertSuffix = '';
      if (jj.warningStatus && ((jj.warningStatus.championship && jj.warningStatus.championship.alertReached) || (jj.warningStatus.global && jj.warningStatus.global.alertReached))) {
        alertSuffix = ' ⚠️ ALERTE SEUIL : ce pilote a atteint le plafond d’avertissements !';
      }
      setFeedback('ok', 'Verdict du dossier #' + jj.case.caseNumber + ' publié et synchronisé avec les classements.' + alertSuffix);
      await refreshAll();
    } else if (form.id === 'steward-settings-form') {
      ev.preventDefault();
      var tfd = new FormData(form);
      var tr = await apiRequest('/api/commission/settings', {
        method: 'PUT',
        role: 'steward',
        body: {
          championshipWarningThreshold: Number(tfd.get('championshipWarningThreshold')),
          globalWarningThreshold: Number(tfd.get('globalWarningThreshold'))
        }
      });
      var tj = await tr.json().catch(function () { return {}; });
      if (!tr.ok) return setFeedback('err', tj.error || 'Mise à jour des seuils refusée.');
      setFeedback('ok', 'Seuils d’alerte enregistrés (Championnat : ' + tj.settings.championshipWarningThreshold + ', Global : ' + tj.settings.globalWarningThreshold + ').');
      await refreshAll();
    }
  });

  refreshAll();
})();
