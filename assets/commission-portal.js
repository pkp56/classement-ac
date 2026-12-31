/* Portail Commission de course GDSP — Vue épurée Pilotes, Décisions d'archive & Bureau Commissaire. */
(function () {
  'use strict';

  var state = {
    loading: true,
    error: '',
    feedback: null,
    archiveDecisionsOnly: false, // true quand l'événement demandé est archivé ou view=decisions
    archiveEventSlug: '',
    activeTab: 'tracking',       // 'tracking' | 'decisions' | 'protest' | 'steward'
    trackingScope: 'championship', // 'championship' | 'global'
    decisionsFilterSlug: '',     // '' = tous événements, sinon slug
    selectedEventSlug: '',
    openAuthDrawer: '',          // '' | 'pilot' | 'steward'
    stewardSession: { authenticated: false },
    pilotSession: { authenticated: false },
    overview: null,
    openJudgeCaseId: '',
    protestEventSlug: '',
    protestSessionKey: '',
    protestDraft: null,          // champs préremplis depuis un incident
    incidents: { loaded: false, loading: false, error: '', items: [], selected: '' }
  };

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Grille de sanctions type : un modèle préremplit le formulaire de jugement,
  // le commissaire garde la main sur chaque champ avant de valider. Les valeurs
  // sont une base de travail à ajuster au règlement GDSP.
  var SANCTION_PRESETS = [
    { id: 'racing', label: 'Fait de course', verdictType: 'racing_incident', timeAdd: 0, pointsDelta: 0, warning: false, dq: false, conductSeverity: 'clean',
      reason: 'Fait de course : aucun pilote n’est majoritairement responsable de l’incident.' },
    { id: 'warning', label: 'Avertissement simple', verdictType: 'sanction', timeAdd: 0, pointsDelta: 0, warning: true, dq: false, conductSeverity: 'warning',
      reason: 'Avertissement : comportement à corriger, sans conséquence sur le résultat.' },
    { id: 'grid', label: 'Position de départ non respectée', verdictType: 'sanction', timeAdd: 10, pointsDelta: 0, warning: false, dq: false, conductSeverity: 'minor',
      reason: 'Départ hors de la position de qualification avec gain de places : +10 s.' },
    { id: 'yellow', label: 'Dépassement sous drapeau jaune, place non rendue', verdictType: 'sanction', timeAdd: 5, pointsDelta: 0, warning: false, dq: false, conductSeverity: 'minor',
      reason: 'Dépassement sous drapeau jaune d’un pilote non impliqué, place non rendue : +5 s.' },
    { id: 'rejoin', label: 'Retour en piste dangereux', verdictType: 'sanction', timeAdd: 5, pointsDelta: 0, warning: false, dq: false, conductSeverity: 'minor',
      reason: 'Retour en piste sans précaution, gênant un concurrent : +5 s.' },
    { id: 'blue', label: 'Gêne d’un pilote qui prend un tour', verdictType: 'sanction', timeAdd: 5, pointsDelta: 0, warning: false, dq: false, conductSeverity: 'minor',
      reason: 'Dépassement d’un pilote plus rapide rendu difficile sans raison : +5 s.' },
    { id: 'contact', label: 'Accrochage avec perte de position', verdictType: 'sanction', timeAdd: 10, pointsDelta: 0, warning: true, dq: false, conductSeverity: 'major',
      reason: 'Contact évitable ayant fait perdre une ou plusieurs positions au concurrent : +10 s et avertissement.' },
    { id: 'severe', label: 'Accrochage grave / conduite dangereuse', verdictType: 'sanction', timeAdd: 20, pointsDelta: 0, warning: true, dq: false, conductSeverity: 'severe',
      reason: 'Conduite dangereuse ayant provoqué un accident : +20 s et avertissement.' },
    { id: 'dq', label: 'Acte volontaire', verdictType: 'sanction', timeAdd: 0, pointsDelta: 0, warning: true, dq: true, conductSeverity: 'dq', conductIntentional: true,
      reason: 'Contact volontaire : disqualification de la course.' }
  ];

  function applySanctionPreset(form, presetId) {
    var preset = SANCTION_PRESETS.filter(function (p) { return p.id === presetId; })[0];
    if (!form || !preset) return;
    var set = function (name, value) {
      var el = form.elements[name];
      if (!el) return;
      if (el.type === 'checkbox') el.checked = !!value;
      else el.value = value;
    };
    set('verdictType', preset.verdictType);
    set('timeAdd', preset.timeAdd);
    set('pointsDelta', preset.pointsDelta);
    set('warning', preset.warning);
    set('dq', preset.dq);
    set('conductSeverity', preset.conductSeverity);
    set('conductIntentional', !!preset.conductIntentional);
    // Le motif n'est remplacé que s'il est vide ou vient d'un autre modèle.
    var reason = form.elements.reason;
    var fromPreset = SANCTION_PRESETS.some(function (p) { return p.reason === (reason && reason.value); });
    if (reason && (!reason.value.trim() || fromPreset)) reason.value = preset.reason;
  }

  function fmtDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (!isFinite(d.getTime())) return esc(String(iso).slice(0, 10));
    return d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function fmtShortDate(iso) {
    if (!iso) return '';
    var s = String(iso).slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      var p = s.split('-');
      return p[2] + '/' + p[1] + '/' + p[0];
    }
    return esc(s);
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
    var fetcher = (window.gdspAuth && typeof window.gdspAuth.fetch === 'function')
      ? window.gdspAuth.fetch
      : window.fetch.bind(window);
    return fetcher(path, opts);
  }

  async function refreshAll() {
    state.loading = true;
    state.error = '';
    try {
      var params = new URLSearchParams(window.location.search);
      var qEvent = params.get('event') || '';
      var qView = params.get('view') || '';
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
      var activeCatalog = catalog.filter(function (e) { return e.commissionMode !== 'archive'; });
      var requestedEv = qEvent ? catalog.find(function (e) { return e.slug === qEvent; }) : null;

      // Mode "Décisions uniquement" automatique pour un événement archivé (sauf accès direct ?tab=steward)
      if (requestedEv && (requestedEv.commissionMode === 'archive' || qView === 'decisions') && qTab !== 'steward') {
        state.archiveDecisionsOnly = true;
        state.archiveEventSlug = requestedEv.slug;
      } else if (qEvent && !requestedEv && qView === 'decisions') {
        state.archiveDecisionsOnly = true;
        state.archiveEventSlug = qEvent;
      }

      if (!state.selectedEventSlug) {
        if (requestedEv && requestedEv.commissionMode !== 'archive') {
          state.selectedEventSlug = requestedEv.slug;
        } else {
          var firstChamp = activeCatalog.find(function (e) { return e.kind === 'championship'; }) || activeCatalog[0] || catalog[0];
          state.selectedEventSlug = firstChamp ? firstChamp.slug : '';
        }
      }
      if (!state.protestEventSlug) {
        state.protestEventSlug = (requestedEv && requestedEv.commissionMode !== 'archive')
          ? requestedEv.slug
          : (activeCatalog[0] ? activeCatalog[0].slug : '');
      }

      if (qTab) {
        if (qTab === 'global') {
          state.activeTab = 'tracking';
          state.trackingScope = 'global';
        } else if (qTab === 'championship' || qTab === 'tracking') {
          state.activeTab = 'tracking';
          state.trackingScope = 'championship';
        } else if (['decisions', 'protest', 'steward'].includes(qTab)) {
          state.activeTab = qTab;
          if (qTab === 'steward' && !state.stewardSession.authenticated) {
            state.openAuthDrawer = 'steward';
          }
        }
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
    if (!state.stewardSession.authenticated) state.incidents = { loaded: false, loading: false, error: '', items: [], selected: '' };
    else if (!state.error) await loadIncidents();
  }

  // Incidents relevés en course. Seul leur panneau est redessiné : un jugement en cours de saisie reste intact.
  function renderIncidentsBody() {
    var inc = state.incidents;
    if (inc.error) return '<p class="note" style="color:var(--red)">Incidents indisponibles : ' + esc(inc.error) + '</p>';
    if (!inc.loaded) return '<p class="note">Chargement des incidents…</p>';
    return window.gdspIncidents.render({
      items: inc.items,
      scripts: inc.scripts,
      selected: inc.selected,
      cases: state.overview && state.overview.cases,
      selectAttrs: 'id="incident-race-select"',
      copyClass: 'btn btn-ghost btn-sm',
      copyAttrs: 'data-action="copy-incidents-tv"',
      action: function (it) {
        return '<button type="button" class="btn btn-red" data-action="open-incident" data-id="' + esc(it.id) + '">Ouvrir un dossier</button>';
      }
    });
  }

  function drawIncidents() {
    var el = document.getElementById('incidents-body');
    if (el) el.innerHTML = renderIncidentsBody();
  }

  async function loadIncidents() {
    var inc = state.incidents;
    if (inc.loading) return;
    inc.loading = true;
    try {
      var r = await apiRequest('/api/commission/incidents');
      var j = await r.json().catch(function () { return {}; });
      if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
      inc.items = Array.isArray(j.items) ? j.items : [];
      inc.scripts = j.scripts;
      inc.error = '';
      inc.loaded = true;
    } catch (e) {
      inc.error = e.message || 'erreur réseau';
    }
    inc.loading = false;
    // Lien « Ouvrir un dossier » de l'Administration : /commission?tab=steward&incident=…
    var params = new URLSearchParams(window.location.search);
    var wanted = params.get('incident');
    if (wanted && !inc.error) {
      params.delete('incident');
      var qs = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (qs ? '?' + qs : ''));
      if (openIncident(wanted)) return;
      setFeedback('err', 'Cet incident n’est plus disponible.');
    }
    drawIncidents();
  }

  function openIncident(id) {
    var it = state.incidents.items.find(function (x) { return x.id === id; });
    var draft = it && window.gdspIncidents.caseDraft(it);
    if (!draft) return false;
    state.archiveDecisionsOnly = false;
    state.protestEventSlug = draft.eventSlug;
    state.protestSessionKey = draft.sessionKey;
    state.protestDraft = Object.assign({ fromIncident: true }, draft);
    state.activeTab = 'protest';
    renderTabs();
    renderContent();
    var form = document.getElementById('create-case-form');
    if (form && form.scrollIntoView) form.scrollIntoView({ block: 'center' });
    return true;
  }

  function renderWarningDots(count, threshold) {
    var maxDots = Math.max(threshold, Math.min(count, 10));
    var dots = [];
    for (var i = 0; i < maxDots; i++) {
      var cls = 'warn-dot';
      if (i < count) cls += count >= threshold ? ' over' : ' on';
      dots.push('<span class="' + cls + '"></span>');
    }
    return '<span class="warn-meter"><span class="warn-dots">' + dots.join('') + '</span> <span>' + count + '/' + threshold + '</span></span>';
  }

  function formatVerdictSummary(decision) {
    if (!decision) return '<span class="pill pill-pending">En attente</span>';
    if (decision.verdictType === 'no_further_action') {
      return '<span class="pill pill-dismissed">Sans suite</span>';
    }
    if (decision.verdictType === 'racing_incident') {
      return '<span class="pill pill-decided">Fait de course</span>';
    }
    var parts = [];
    if (decision.warning) parts.push('Avertissement');
    if (decision.timeAdd) parts.push((decision.timeAdd > 0 ? '+' : '') + decision.timeAdd + ' s');
    if (decision.pointsDelta) parts.push((decision.pointsDelta > 0 ? '+' : '') + decision.pointsDelta + ' pt(s)');
    if (decision.dq) parts.push('DQ');
    if (decision.dnf) parts.push('DNF');
    if (decision.dns) parts.push('DNS');
    if (decision.conductSeverity && decision.conductSeverity !== 'clean') {
      var sevLabels = { warning: 'Propreté −5', minor: 'Propreté −10', major: 'Propreté −20', severe: 'Propreté −35', dq: 'Propreté −50' };
      parts.push(sevLabels[decision.conductSeverity] || ('Propreté ' + decision.conductSeverity));
    } else if (decision.conductSeverity === 'clean') {
      parts.push('Propreté 100/100');
    }
    return '<span class="pill pill-alert">' + esc(parts.join(' · ') || 'Sanction') + '</span>';
  }

  function formatLegacyDecisionBadge(leg) {
    var parts = [];
    if (leg.warning) parts.push('Avertissement');
    if (leg.timeAdd) parts.push((leg.timeAdd > 0 ? '+' : '') + leg.timeAdd + ' s');
    if (leg.pointsDelta) parts.push((leg.pointsDelta > 0 ? '+' : '') + leg.pointsDelta + ' pt(s)');
    if (leg.dq) parts.push('DQ');
    if (leg.dnf) parts.push('DNF');
    if (leg.dns) parts.push('DNS');
    if (!parts.length && leg.conduct) parts.push('Examen propreté');
    return '<span class="pill pill-alert">' + esc(parts.join(' · ') || 'Décision') + '</span>';
  }

  function renderLegacyDecisionCard(leg) {
    return '<article class="case-box decided">' +
      '<div class="case-head">' +
      '<div>' +
      '<strong>' + esc(leg.driverName) + '</strong> ' +
      '<span class="case-meta">· ' + esc(leg.eventName) + ' · ' + esc(leg.sessionLabel) +
      (leg.date ? ' (' + fmtShortDate(leg.date) + ')' : '') + '</span>' +
      '</div>' +
      '<div>' + formatLegacyDecisionBadge(leg) + '</div>' +
      '</div>' +
      (leg.note ? '<div style="font-size:0.87rem">' + esc(leg.note) + '</div>' : '<div class="case-meta">Décision appliquée au classement officiel.</div>') +
      '</article>';
  }

  function renderHeaderLinks() {
    var el = document.getElementById('header-links');
    if (!el) return;
    if (state.archiveDecisionsOnly && state.archiveEventSlug) {
      el.innerHTML =
        '<a class="btn btn-header" href="/evenements/' + encodeURIComponent(state.archiveEventSlug) + '">← Retour à l’événement</a>' +
        '<button type="button" class="btn btn-header" data-action="exit-archive-mode">Portail Commission</button>';
      return;
    }
    var backHref = state.selectedEventSlug ? '/evenements/' + encodeURIComponent(state.selectedEventSlug) : '/';
    el.innerHTML =
      '<a class="btn btn-header" href="' + esc(backHref) + '">← Événement</a>' +
      '<a class="btn btn-header" href="/">Accueil GDSP</a>';
  }

  function renderSessionBar() {
    var barWrap = document.getElementById('session-bar-wrap');
    var drawerWrap = document.getElementById('auth-drawer-wrap');
    if (!barWrap || !drawerWrap) return;

    if (state.archiveDecisionsOnly) {
      barWrap.innerHTML = '';
      drawerWrap.innerHTML = '';
      return;
    }

    var leftHtml = '';
    if (state.pilotSession.authenticated) {
      var myPending = ((state.overview && state.overview.cases) || []).filter(function (c) {
        return (c.status === 'pending' || c.status === 'in_review') &&
          (c.complainantId === state.pilotSession.driverId || c.respondentId === state.pilotSession.driverId);
      }).length;
      leftHtml =
        '<span class="pill pill-decided">🏎️ ' + esc(state.pilotSession.name) + '</span>' +
        (myPending > 0 ? '<span class="muted">' + myPending + ' dossier(s) en cours</span>' : '') +
        '<button type="button" class="btn btn-red btn-sm" data-action="go-tab" data-tab="protest">✍️ Réclamation</button>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-action="pilot-logout">Déconnexion</button>';
    } else {
      leftHtml =
        '<span class="muted">Espace pilote :</span>' +
        '<button type="button" class="btn btn-sm" data-action="toggle-auth" data-drawer="pilot">' +
        (state.openAuthDrawer === 'pilot' ? 'Fermer' : '🏎️ Connexion Pilote (Réclamation)') +
        '</button>';
    }

    var rightHtml = '';
    if (state.stewardSession.authenticated) {
      var allPending = (state.overview && state.overview.stats && state.overview.stats.pendingTotal) || 0;
      rightHtml =
        '<span class="pill pill-alert">⚖️ ' + esc(state.stewardSession.user) + '</span>' +
        '<button type="button" class="btn btn-red btn-sm" data-action="go-tab" data-tab="steward">Instruire (' + allPending + ')</button>' +
        (state.stewardSession.via === 'steward-cookie'
          ? '<button type="button" class="btn btn-ghost btn-sm" data-action="steward-logout">Quitter</button>'
          : '<a class="btn btn-ghost btn-sm" href="/admin">Admin →</a>');
    } else {
      rightHtml =
        '<button type="button" class="btn btn-ghost btn-sm" data-action="toggle-auth" data-drawer="steward">' +
        (state.openAuthDrawer === 'steward' ? 'Fermer' : '⚖️ Commissaire') +
        '</button>';
    }

    barWrap.innerHTML =
      '<div class="session-bar">' +
      '<div class="session-bar-group">' + leftHtml + '</div>' +
      '<div class="session-bar-group">' + rightHtml + '</div>' +
      '</div>';

    if (state.openAuthDrawer === 'pilot' && !state.pilotSession.authenticated) {
      drawerWrap.innerHTML =
        '<div class="auth-drawer">' +
        '<form id="pilot-login-form" class="form-grid" style="align-items:end">' +
        '<label class="field">Nom de pilote<input type="text" name="name" required maxlength="100" autocomplete="nickname" /></label>' +
        '<label class="field">SteamID64 (17 chiffres)<input type="text" name="steamId" required maxlength="120" inputmode="numeric" autocomplete="off" placeholder="7656119…" /></label>' +
        '<div><button type="submit" class="btn btn-red" style="width:100%">Se connecter</button></div>' +
        '</form>' +
        '<p class="note">La même connexion que pour les votes et « Mon coach ». Ton nom comme dans les résultats. Ton SteamID64 se trouve dans Steam : clic sur ton pseudo en haut à droite, puis « Détails du compte ».</p>' +
        '</div>';
    } else if (state.openAuthDrawer === 'steward' && !state.stewardSession.authenticated) {
      drawerWrap.innerHTML =
        '<div class="auth-drawer steward">' +
        '<form id="steward-login-form" class="form-grid" style="align-items:end">' +
        '<label class="field">Identifiant commissaire<input type="text" name="username" placeholder="Identifiant" required autocomplete="username" /></label>' +
        '<label class="field">Mot de passe<input type="password" name="password" placeholder="Mot de passe" required autocomplete="current-password" /></label>' +
        '<div><button type="submit" class="btn btn-red" style="width:100%">Accès Commissaire</button></div>' +
        '</form>' +
        '</div>';
    } else {
      drawerWrap.innerHTML = '';
    }
  }

  function renderTabs() {
    var el = document.getElementById('main-tabs');
    if (!el) return;
    if (!state.overview || state.archiveDecisionsOnly) {
      el.innerHTML = '';
      el.style.display = state.archiveDecisionsOnly ? 'none' : '';
      return;
    }
    el.style.display = '';
    var ov = state.overview;
    var curEvWarn = ov.warnings.byEvent[state.selectedEventSlug];
    var champAlerts = curEvWarn ? curEvWarn.alertsCount : 0;
    var globAlerts = ov.warnings.global.alertsCount || 0;
    var totalAlerts = champAlerts + globAlerts;
    var pendingVisible = (ov.cases || []).filter(function (c) { return c.status === 'pending' || c.status === 'in_review'; }).length;

    var items = [
      {
        id: 'tracking',
        label: 'Suivi des avertissements',
        badge: totalAlerts > 0 ? '⚠️ ' + totalAlerts : '',
        danger: totalAlerts > 0
      },
      {
        id: 'decisions',
        label: 'Décisions',
        badge: String(ov.stats.decidedTotal || 0),
        danger: false
      },
      {
        id: 'protest',
        label: state.stewardSession.authenticated ? 'Nouveau dossier' : 'Réclamations',
        badge: pendingVisible > 0 && !state.stewardSession.authenticated ? String(pendingVisible) : '',
        danger: false
      }
    ];
    if (state.stewardSession.authenticated) {
      items.push({
        id: 'steward',
        label: '⚖️ Commissaires',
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

  function renderArchiveDecisionsOnlyView() {
    var ov = state.overview;
    var slug = state.archiveEventSlug;
    var evCat = (ov.catalog || []).find(function (e) { return e.slug === slug; });
    var evTitle = evCat ? evCat.name : slug;

    var decidedCases = (ov.cases || []).filter(function (c) {
      return c.eventSlug === slug && (c.status === 'decided' || c.status === 'dismissed');
    });
    var legacyList = (ov.legacyDecisionsByEvent && ov.legacyDecisionsByEvent[slug]) || [];
    var totalCount = decidedCases.length + legacyList.length;

    var bodyHtml = '';
    if (!totalCount) {
      bodyHtml = '<p class="note">Aucune décision de Commission n’a été rendue sur cet événement.</p>';
    } else {
      bodyHtml =
        decidedCases.map(function (c) { return renderCaseCard(c, { compact: true, allowJudge: false }); }).join('') +
        legacyList.map(renderLegacyDecisionCard).join('');
    }

    return '<div class="card">' +
      '<h2><span>Décisions de Commission — ' + esc(evTitle) + '</span> ' +
      '<span class="pill pill-decided">' + totalCount + ' décision' + (totalCount > 1 ? 's' : '') + '</span></h2>' +
      bodyHtml +
      '</div>';
  }

  function renderTrackingTab() {
    var ov = state.overview;
    var activeCatalog = (ov.catalog || []).filter(function (e) { return e.commissionMode !== 'archive'; });
    var scopeToggleHtml =
      '<div class="scope-toggle" role="tablist" aria-label="Portée du suivi">' +
      '<button type="button" class="' + (state.trackingScope === 'championship' ? 'active' : '') + '" data-action="set-scope" data-scope="championship">Par Championnat</button>' +
      '<button type="button" class="' + (state.trackingScope === 'global' ? 'active' : '') + '" data-action="set-scope" data-scope="global">Cumul Global</button>' +
      '</div>';

    if (state.trackingScope === 'global') {
      var g = ov.warnings.global;
      var gRows = g.drivers.length ? g.drivers.map(function (d) {
        var detailsList = (d.warningDetails || []).map(function (det) {
          return '<div>• <b>' + esc(det.eventName) + '</b> (' + esc(det.sessionLabel) + ')' +
            (det.note ? ' — ' + esc(det.note) : '') + '</div>';
        }).join('');
        return '<tr class="' + (d.alertReached ? 'row-alert' : '') + '">' +
          '<td><b>' + esc(d.name) + '</b>' + (d.team ? '<br><small class="muted">' + esc(d.team) + '</small>' : '') + '</td>' +
          '<td>' + renderWarningDots(d.warnings, g.threshold) + '</td>' +
          '<td>' + (d.alertReached
            ? '<span class="pill pill-alert">⚠️ Seuil atteint</span>'
            : (d.warnings > 0 ? '<span class="pill pill-warn">' + d.eventsCount + ' évén.</span>' : '<span class="muted">0</span>')) +
          '</td>' +
          '<td>' + (d.timePenaltiesSec > 0 ? '+' + d.timePenaltiesSec + ' s' : '—') + '</td>' +
          '<td>' + (d.dqCount > 0 ? '<b style="color:var(--red)">' + d.dqCount + ' DQ</b>' : '—') + '</td>' +
          '<td>' + (detailsList || '<span class="muted">Hors avertissement</span>') + '</td>' +
          '</tr>';
      }).join('') : '<tr><td colspan="6" class="muted">Aucun avertissement enregistré au Global.</td></tr>';

      return '<div class="card">' +
        '<h2><span>Suivi Global GDSP</span> ' + scopeToggleHtml + '</h2>' +
        '<p class="note">Seuil d’alerte Global : <b>' + esc(g.threshold) + ' avertissements</b> cumulés (décision manuelle de la Commission).</p>' +
        '<div class="table-wrap"><table><thead><tr>' +
        '<th>Pilote</th><th>Avertissements</th><th>Statut</th><th>Temps</th><th>DQ</th><th>Détail</th>' +
        '</tr></thead><tbody>' + gRows + '</tbody></table></div>' +
        '</div>';
    }

    if (!activeCatalog.length) {
      return '<div class="card"><h2><span>Suivi par Championnat</span> ' + scopeToggleHtml + '</h2><p class="note">Aucun championnat actif avec Commission en cours.</p></div>';
    }
    if (!activeCatalog.some(function (e) { return e.slug === state.selectedEventSlug; })) {
      state.selectedEventSlug = activeCatalog[0].slug;
    }

    var evWarn = ov.warnings.byEvent[state.selectedEventSlug] || {
      name: state.selectedEventSlug,
      threshold: ov.settings.championshipWarningThreshold,
      alertsCount: 0,
      drivers: []
    };
    var optionsHtml = activeCatalog.map(function (e) {
      var w = ov.warnings.byEvent[e.slug];
      var suffix = w && w.alertsCount > 0 ? ' (⚠️ ' + w.alertsCount + ')' : (w && w.totalWarnings > 0 ? ' (' + w.totalWarnings + ' avert.)' : '');
      return '<option value="' + esc(e.slug) + '" ' + (e.slug === state.selectedEventSlug ? 'selected' : '') + '>' + esc(e.name + suffix) + '</option>';
    }).join('');

    var rowsHtml = evWarn.drivers.length ? evWarn.drivers.map(function (d) {
      var detailsList = (d.warningDetails || []).map(function (det) {
        return '<div>• <b>' + esc(det.sessionLabel) + '</b>' +
          (det.note ? ' — ' + esc(det.note) : '') + '</div>';
      }).join('');
      return '<tr class="' + (d.alertReached ? 'row-alert' : '') + '">' +
        '<td><b>' + esc(d.name) + '</b>' + (d.team ? '<br><small class="muted">' + esc(d.team) + '</small>' : '') + '</td>' +
        '<td>' + renderWarningDots(d.warnings, evWarn.threshold) + '</td>' +
        '<td>' + (d.alertReached
          ? '<span class="pill pill-alert">⚠️ Seuil atteint</span>'
          : (d.warnings > 0 ? '<span class="pill pill-warn">Actif</span>' : '<span class="muted">0</span>')) +
        '</td>' +
        '<td>' + (d.timePenaltiesSec > 0 ? '+' + d.timePenaltiesSec + ' s' : '—') + '</td>' +
        '<td>' + (d.pointsDelta !== 0 ? (d.pointsDelta > 0 ? '+' : '') + d.pointsDelta + ' pt(s)' : '—') + '</td>' +
        '<td>' + (detailsList || '<span class="muted">Sanction sans avertissement</span>') +
        (state.stewardSession.authenticated && d.alertReached
          ? '<div style="margin-top:4px"><button type="button" class="btn btn-red btn-sm" data-action="prefill-inquiry" data-event="' + esc(state.selectedEventSlug) + '" data-driver="' + esc(d.driverId) + '">Sanctionner</button></div>'
          : '') +
        '</td>' +
        '</tr>';
    }).join('') : '<tr><td colspan="6" class="muted">Aucun avertissement ni pénalité sur ce championnat.</td></tr>';

    return '<div class="card">' +
      '<h2><span>Suivi des avertissements</span> ' + scopeToggleHtml + '</h2>' +
      '<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:12px">' +
      '<select id="champ-event-select" aria-label="Choisir le championnat" style="max-width:360px;font-weight:700">' + optionsHtml + '</select>' +
      '<span class="note" style="margin:0">Alerte à <b>' + esc(evWarn.threshold) + ' avertissements</b>.</span>' +
      '</div>' +
      '<div class="table-wrap"><table><thead><tr>' +
      '<th>Pilote</th><th>Avertissements</th><th>Statut</th><th>Temps</th><th>Points</th><th>Détail</th>' +
      '</tr></thead><tbody>' + rowsHtml + '</tbody></table></div>' +
      '</div>';
  }

  function renderCaseCard(c, options) {
    options = options || {};
    var isPending = c.status === 'pending' || c.status === 'in_review';
    var boxCls = isPending ? 'pending' : (c.status === 'dismissed' ? 'dismissed' : 'decided');
    var statusPill = c.status === 'pending'
      ? '<span class="pill pill-pending">En attente</span>'
      : c.status === 'in_review'
        ? '<span class="pill pill-review">En instruction</span>'
        : formatVerdictSummary(c.decision);

    var canRespondAsPilot = state.pilotSession.authenticated &&
      isPending &&
      c.respondentId === state.pilotSession.driverId;

    var html = '<article class="case-box ' + boxCls + '">' +
      '<div class="case-head">' +
      '<div>' +
      '<strong>#' + esc(c.caseNumber) + ' — ' + esc(c.respondentName) + '</strong> ' +
      '<span class="case-meta">· ' + esc(c.eventName || c.eventSlug) + ' · ' + esc(c.sessionLabel || 'Classement') +
      (c.lapOrTime ? ' (' + esc(c.lapOrTime) + ')' : '') + '</span>' +
      (!options.compact
        ? '<div class="case-meta">' + fmtDate(c.createdAt) + ' · ' +
          (c.origin === 'steward_inquiry' ? 'Direction de course' : ('Réclamation de ' + esc(c.complainantName))) + '</div>'
        : '') +
      '</div>' +
      '<div>' + statusPill + '</div>' +
      '</div>';

    if (!options.compact || !c.decision) {
      html += '<div style="font-size:0.87rem;white-space:pre-line">' + esc(c.description) + '</div>';
    }
    if (c.evidenceUrl && !options.compact) {
      html += '<div style="margin-top:4px"><a href="' + esc(c.evidenceUrl) + '" target="_blank" rel="noopener noreferrer" style="color:var(--red);font-weight:700;font-size:0.8rem">🎬 Preuve vidéo ↗</a></div>';
    }
    if (c.respondentNote && !options.compact) {
      html += '<div style="margin-top:6px;padding:6px 10px;background:#f7f3e8;border-left:3px solid var(--gold);font-size:0.82rem"><b>Réponse de ' + esc(c.respondentName) + ' :</b> ' + esc(c.respondentNote) + '</div>';
    }

    if (c.decision) {
      html += '<div class="verdict-banner">' +
        '<b>Décision :</b> ' + esc(c.decision.reason) +
        (c.decision.sanctionedDriverName && c.decision.sanctionedDriverName !== c.respondentName
          ? ' <span class="muted">(' + esc(c.decision.sanctionedDriverName) + ')</span>'
          : '') +
        '</div>';
    }

    var responseClosed = isPending && c.responseDeadline && Date.parse(c.responseDeadline) < Date.now();
    if (isPending && c.responseDeadline && !options.compact) {
      html += '<div class="case-meta" style="margin-top:4px">⏱️ Réponse du pilote mis en cause ' +
        (responseClosed ? 'close depuis le ' : 'possible jusqu’au ') + fmtDate(c.responseDeadline) + '</div>';
    }
    if (canRespondAsPilot && !responseClosed) {
      html += '<form class="pilot-response-form" data-case-id="' + esc(c.id) + '" style="margin-top:8px">' +
        '<label class="field">Ton explication / lien vidéo' +
        '<textarea name="respondentNote" rows="2" placeholder="Ton point de vue pour les commissaires…">' + esc(c.respondentNote || '') + '</textarea></label>' +
        '<div style="margin-top:6px"><button type="submit" class="btn btn-sm">Envoyer ma réponse</button></div>' +
        '</form>';
    }

    if (options.allowJudge && state.stewardSession.authenticated) {
      var isOpen = state.openJudgeCaseId === c.id;
      html += '<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">' +
        '<button type="button" class="btn btn-red btn-sm" data-action="toggle-judge" data-case-id="' + esc(c.id) + '">' +
        (isOpen ? 'Fermer' : (c.decision ? '✏️ Modifier' : '⚖️ Juger')) +
        '</button>' +
        (c.status === 'pending' ? '<button type="button" class="btn btn-ghost btn-sm" data-action="mark-review" data-case-id="' + esc(c.id) + '">En instruction</button>' : '') +
        '<button type="button" class="btn btn-ghost btn-sm" style="color:var(--red)" data-action="delete-case" data-case-id="' + esc(c.id) + '">Supprimer</button>' +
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
      warnBanner = '<div class="status-msg ' + (isAlert ? 'err' : 'ok') + '" style="margin-bottom:10px">' +
        '📊 Cumul ' + esc(c.respondentName) + ' : <b>' + cCount + '/' + cThresh + '</b> sur ce championnat · <b>' + gCount + '/' + gThresh + '</b> au Global.' +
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
      '<label class="field" style="margin-bottom:10px">Modèle de décision (préremplit le formulaire)' +
      '<select name="sanctionPreset" data-sanction-preset>' +
      '<option value="">— Choisir un modèle ou remplir à la main —</option>' +
      SANCTION_PRESETS.map(function (p) {
        var detail = p.dq ? 'DQ' : [p.timeAdd ? '+' + p.timeAdd + ' s' : '', p.warning ? 'avertissement' : ''].filter(Boolean).join(', ');
        return '<option value="' + esc(p.id) + '">' + esc(p.label) + (detail ? ' (' + esc(detail) + ')' : '') + '</option>';
      }).join('') +
      '</select></label>' +
      '<div class="form-grid">' +
      '<label class="field">Verdict' +
      '<select name="verdictType">' +
      '<option value="sanction" ' + (dec.verdictType === 'sanction' || !dec.verdictType ? 'selected' : '') + '>Sanction / Avertissement</option>' +
      '<option value="racing_incident" ' + (dec.verdictType === 'racing_incident' ? 'selected' : '') + '>Fait de course</option>' +
      '<option value="no_further_action" ' + (dec.verdictType === 'no_further_action' ? 'selected' : '') + '>Sans suite</option>' +
      '</select></label>' +
      '<label class="field">Pilote concerné' +
      '<select name="sanctionedDriverId">' + driverOptions + '</select></label>' +
      '<label class="field">Pénalité temps (s)' +
      '<input type="number" step="1" name="timeAdd" value="' + esc(dec.timeAdd || 0) + '" /></label>' +
      '<label class="field">Points Championnat' +
      '<input type="number" step="0.5" name="pointsDelta" value="' + esc(dec.pointsDelta || 0) + '" /></label>' +
      '</div>' +
      '<div style="display:flex;gap:14px;flex-wrap:wrap;margin:10px 0;padding:8px 10px;background:#fff;border:1px solid var(--border);border-radius:4px">' +
      '<label style="display:inline-flex;align-items:center;gap:6px;font-weight:700;font-size:0.82rem"><input type="checkbox" name="warning" ' + (dec.warning ? 'checked' : '') + ' /> ⚠️ +1 Avertissement</label>' +
      '<label style="display:inline-flex;align-items:center;gap:6px;font-weight:700;font-size:0.82rem;color:var(--red)"><input type="checkbox" name="dq" ' + (dec.dq ? 'checked' : '') + ' /> 🏴 DQ</label>' +
      '<label style="display:inline-flex;align-items:center;gap:6px;font-size:0.82rem"><input type="checkbox" name="dnf" ' + (dec.dnf ? 'checked' : '') + ' /> DNF</label>' +
      '<label style="display:inline-flex;align-items:center;gap:6px;font-size:0.82rem"><input type="checkbox" name="dns" ' + (dec.dns ? 'checked' : '') + ' /> DNS</label>' +
      '</div>' +
      '<div class="form-grid" style="margin-bottom:10px">' +
      '<label class="field">Propreté (Global)' +
      '<select name="conductSeverity">' +
      '<option value="" ' + (!dec.conductSeverity ? 'selected' : '') + '>— Non qualifiée —</option>' +
      '<option value="clean" ' + (dec.conductSeverity === 'clean' ? 'selected' : '') + '>Aucune faute (100/100)</option>' +
      '<option value="warning" ' + (dec.conductSeverity === 'warning' ? 'selected' : '') + '>Avertissement (−5)</option>' +
      '<option value="minor" ' + (dec.conductSeverity === 'minor' ? 'selected' : '') + '>Faute légère (−10)</option>' +
      '<option value="major" ' + (dec.conductSeverity === 'major' ? 'selected' : '') + '>Faute importante (−20)</option>' +
      '<option value="severe" ' + (dec.conductSeverity === 'severe' ? 'selected' : '') + '>Faute grave (−35)</option>' +
      '<option value="dq" ' + (dec.conductSeverity === 'dq' ? 'selected' : '') + '>DQ conduite (−50)</option>' +
      '</select></label>' +
      '<div style="display:flex;flex-direction:column;justify-content:end;gap:4px;font-size:0.8rem">' +
      '<label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" name="conductReturned" ' + (dec.conductReturned ? 'checked' : '') + ' /> Attente / place rendue (÷2)</label>' +
      '<label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" name="conductIntentional" ' + (dec.conductIntentional ? 'checked' : '') + ' /> Acte volontaire</label>' +
      '</div>' +
      '</div>' +
      '<label class="field">Motif de la décision' +
      '<textarea name="reason" required placeholder="Motif publié et synchronisé dans les résultats…">' + esc(dec.reason || '') + '</textarea></label>' +
      '<div style="margin-top:8px"><button type="submit" class="btn btn-red">✅ Valider &amp; synchroniser</button></div>' +
      '</form>';
  }

  function renderDecisionsTab() {
    var ov = state.overview;
    var catalog = ov.catalog || [];
    var filterSlug = state.decisionsFilterSlug;

    var decided = (ov.cases || []).filter(function (c) {
      if (c.status !== 'decided' && c.status !== 'dismissed') return false;
      return !filterSlug || c.eventSlug === filterSlug;
    });

    var legacyItems = [];
    var legByEv = ov.legacyDecisionsByEvent || {};
    Object.keys(legByEv).forEach(function (slug) {
      if (filterSlug && slug !== filterSlug) return;
      (legByEv[slug] || []).forEach(function (item) { legacyItems.push(item); });
    });

    var totalCount = decided.length + legacyItems.length;
    var filterOpts = '<option value="">Tous les événements</option>' +
      catalog.map(function (e) {
        return '<option value="' + esc(e.slug) + '" ' + (e.slug === filterSlug ? 'selected' : '') + '>' + esc(e.name) + '</option>';
      }).join('');

    return '<div class="card">' +
      '<h2><span>Décisions rendues</span> <span class="pill pill-decided">' + totalCount + '</span></h2>' +
      '<div style="margin-bottom:12px;max-width:340px">' +
      '<select id="decisions-filter-select" aria-label="Filtrer par événement">' + filterOpts + '</select>' +
      '</div>' +
      (totalCount
        ? decided.map(function (c) { return renderCaseCard(c, { allowJudge: state.stewardSession.authenticated }); }).join('') +
          legacyItems.map(renderLegacyDecisionCard).join('')
        : '<p class="note">Aucune décision publiée pour cette sélection.</p>') +
      '</div>';
  }

  function renderProtestTab() {
    var ov = state.overview;
    var isSteward = state.stewardSession.authenticated;
    var isPilot = state.pilotSession.authenticated;
    var catalog = ov.catalog || [];

    // Les pilotes ne peuvent déposer que sur des événements actifs (ni Open, ni Fiesta, ni Archive)
    var eligibleEvents = isSteward
      ? catalog
      : catalog.filter(function (ev) {
          if (ev.commissionMode === 'archive') return false;
          return !isPilot || (ev.drivers || []).some(function (d) { return d.id === state.pilotSession.driverId; });
        });

    var myPrivateCases = (ov.cases || []).filter(function (c) {
      return c.status === 'pending' || c.status === 'in_review';
    });

    var formHtml = '';
    if (!isPilot && !isSteward) {
      formHtml = '<div class="card">' +
        '<h2>Déposer une réclamation</h2>' +
        '<p class="note">Connecte-toi avec ton nom de pilote et ton SteamID pour déposer une réclamation ou suivre tes dossiers en cours.</p>' +
        '<button type="button" class="btn" data-action="toggle-auth" data-drawer="pilot">🏎️ Se connecter en tant que Pilote</button>' +
        '</div>';
    } else if (!eligibleEvents.length) {
      formHtml = '<div class="card">' +
        '<h2>Déposer une réclamation</h2>' +
        '<p class="note">Aucun championnat actif disponible pour un dépôt de réclamation.</p>' +
        '</div>';
    } else {
      if (!eligibleEvents.some(function (e) { return e.slug === state.protestEventSlug; })) {
        state.protestEventSlug = eligibleEvents[0].slug;
        state.protestSessionKey = '';
      }
      var selectedEv = eligibleEvents.find(function (e) { return e.slug === state.protestEventSlug; }) || eligibleEvents[0];
      var sessionOpts = ['<option value="">— Choisir la session —</option>'];
      var nowMs = Date.now();
      (selectedEv.rounds || []).forEach(function (r) {
        // Délai de réclamation dépassé : session grisée pour les pilotes (les commissaires gardent la main).
        var closed = !isSteward && r.protestDeadline && Date.parse(r.protestDeadline) < nowMs;
        (r.sessions || []).forEach(function (s) {
          var k = r.roundIndex + ':' + s.sessionIndex;
          sessionOpts.push('<option value="' + esc(k) + '" ' + (state.protestSessionKey === k && !closed ? 'selected' : '') + (closed ? ' disabled' : '') + '>' + esc(s.label) + (closed ? ' — délai dépassé' : '') + '</option>');
        });
      });
      var deadlineNote = '';
      var protestHours = Number(ov.settings && ov.settings.protestDeadlineHours) || 0;
      if (protestHours > 0) {
        var selRound = state.protestSessionKey && state.protestSessionKey !== 'none'
          ? (selectedEv.rounds || [])[Number(state.protestSessionKey.split(':')[0])]
          : null;
        deadlineNote = selRound && selRound.protestDeadline
          ? '<p class="note">⏱️ Réclamations sur cette manche jusqu’au <b>' + fmtDate(selRound.protestDeadline) + '</b>' +
            (Date.parse(selRound.protestDeadline) < nowMs ? ' (délai dépassé' + (isSteward ? ', dossier d’office toujours possible' : '') + ')' : '') + '.</p>'
          : '<p class="note">⏱️ Délai de réclamation : ' + esc(protestHours) + ' h après la dernière session de la manche.</p>';
      }
      if (isSteward) {
        sessionOpts.push('<option value="none" ' + (state.protestSessionKey === 'none' ? 'selected' : '') + '>Hors session (points championnat)</option>');
      }

      var draft = state.protestDraft && state.protestDraft.eventSlug === selectedEv.slug ? state.protestDraft : {};
      var candidateDrivers = selectedEv.drivers || [];
      if (state.protestSessionKey && state.protestSessionKey !== 'none') {
        var sp = state.protestSessionKey.split(':');
        var rObj = (selectedEv.rounds || [])[Number(sp[0])];
        var sObj = rObj && (rObj.sessions || [])[Number(sp[1])];
        if (sObj && Array.isArray(sObj.drivers) && sObj.drivers.length) {
          candidateDrivers = sObj.drivers;
        }
      }
      var respondentOpts = ['<option value="">— Pilote concerné —</option>'];
      candidateDrivers.forEach(function (d) {
        if (!isSteward && isPilot && d.id === state.pilotSession.driverId) return;
        respondentOpts.push('<option value="' + esc(d.id) + '"' + (draft.respondentId === d.id ? ' selected' : '') + '>' + esc(d.name) + '</option>');
      });

      var complainantField = '';
      if (isSteward) {
        var compOpts = ['<option value="">Direction de course (d’office)</option>'];
        (selectedEv.drivers || []).forEach(function (d) {
          compOpts.push('<option value="' + esc(d.id) + '">Plaignant : ' + esc(d.name) + '</option>');
        });
        complainantField = '<label class="field">Origine<select name="complainantId">' + compOpts.join('') + '</select></label>';
      }

      formHtml = '<div class="card">' +
        '<h2>' + (isSteward ? '⚖️ Ouvrir un dossier' : '✍️ Nouvelle réclamation') + '</h2>' +
        '<p class="note">Confidentiel jusqu’au verdict des commissaires.</p>' +
        (draft.fromIncident ? '<p class="note"><b>Prérempli depuis un incident relevé en course.</b> Vérifie au replay et corrige avant d’envoyer.</p>' : '') +
        deadlineNote +
        '<form id="create-case-form">' +
        '<div class="form-grid" style="margin-bottom:10px">' +
        '<label class="field">Championnat<select name="eventSlug" id="protest-event-select">' +
        eligibleEvents.map(function (e) {
          return '<option value="' + esc(e.slug) + '" ' + (e.slug === selectedEv.slug ? 'selected' : '') + '>' + esc(e.name) + '</option>';
        }).join('') +
        '</select></label>' +
        '<label class="field">Session<select name="sessionKey" id="protest-session-select" required>' + sessionOpts.join('') + '</select></label>' +
        complainantField +
        '<label class="field">Pilote visé<select name="respondentId" id="protest-respondent-select" required>' + respondentOpts.join('') + '</select></label>' +
        '<label class="field">Tour / Repère replay<input type="text" name="lapOrTime" placeholder="Ex : Tour 4, virage 2" maxlength="120" value="' + esc(draft.lapOrTime) + '" /></label>' +
        '<label class="field">Lien vidéo (optionnel)<input type="url" name="evidenceUrl" placeholder="https://…" /></label>' +
        '</div>' +
        '<label class="field">Description factuelle' +
        '<textarea name="description" required minlength="10" rows="' + (draft.fromIncident ? 9 : 3) + '" placeholder="Décris brièvement le fait de course…">' + esc(draft.description) + '</textarea></label>' +
        '<div style="margin-top:10px"><button type="submit" class="btn btn-red">📨 Envoyer</button></div>' +
        '</form>' +
        '</div>';
    }

    var pendingListHtml = '';
    if (isPilot || isSteward) {
      pendingListHtml = '<div class="card">' +
        '<h2><span>🔒 Dossiers en cours</span> <span class="pill pill-pending">' + myPrivateCases.length + '</span></h2>' +
        (myPrivateCases.length
          ? myPrivateCases.map(function (c) { return renderCaseCard(c, { allowJudge: isSteward }); }).join('')
          : '<p class="note">Aucun dossier en attente.</p>') +
        '</div>';
    }

    return formHtml + pendingListHtml;
  }

  function renderStewardTab() {
    if (!state.stewardSession.authenticated) {
      return '<div class="card"><h2>Espace Commissaires</h2><p class="note">Connexion Commissaire requise.</p></div>';
    }
    var ov = state.overview;
    var pendingCases = (ov.cases || []).filter(function (c) {
      return c.status === 'pending' || c.status === 'in_review';
    });

    var activeChampAlerts = [];
    Object.keys(ov.warnings.byEvent || {}).forEach(function (slug) {
      var evW = ov.warnings.byEvent[slug];
      if (evW.kind === 'archive') return;
      (evW.drivers || []).forEach(function (d) {
        if (d.alertReached) activeChampAlerts.push({ eventSlug: slug, eventName: evW.name, driver: d });
      });
    });
    var activeGlobalAlerts = (ov.warnings.global.drivers || []).filter(function (d) { return d.alertReached; });

    var alertsPanel = '<div class="card steward-card">' +
      '<h2><span>🚨 Seuils d’avertissements &amp; délais</span></h2>' +
      '<form id="steward-settings-form" class="form-grid" style="align-items:end;margin-bottom:12px;padding:10px;background:var(--panel-2);border-radius:5px">' +
      '<label class="field">Seuil Championnat<input type="number" min="1" max="50" name="championshipWarningThreshold" value="' + esc(ov.settings.championshipWarningThreshold) + '" required /></label>' +
      '<label class="field">Seuil Global<input type="number" min="1" max="100" name="globalWarningThreshold" value="' + esc(ov.settings.globalWarningThreshold) + '" required /></label>' +
      '<label class="field">Délai de réclamation (h, 0 = aucun)<input type="number" min="0" max="720" step="1" name="protestDeadlineHours" value="' + esc(ov.settings.protestDeadlineHours != null ? ov.settings.protestDeadlineHours : 48) + '" required /></label>' +
      '<label class="field">Délai de réponse (h, 0 = aucun)<input type="number" min="0" max="720" step="1" name="responseDeadlineHours" value="' + esc(ov.settings.responseDeadlineHours != null ? ov.settings.responseDeadlineHours : 48) + '" required /></label>' +
      '<div><button type="submit" class="btn">💾 Enregistrer</button></div>' +
      '</form>';

    if (activeChampAlerts.length || activeGlobalAlerts.length) {
      alertsPanel += '<div class="table-wrap"><table><thead><tr><th>Portée</th><th>Événement</th><th>Pilote</th><th>Cumul</th><th></th></tr></thead><tbody>';
      activeChampAlerts.forEach(function (item) {
        alertsPanel += '<tr class="row-alert"><td><span class="pill pill-alert">Champ.</span></td><td><b>' + esc(item.eventName) + '</b></td><td><b>' + esc(item.driver.name) + '</b></td><td>' + renderWarningDots(item.driver.warnings, item.driver.threshold) + '</td>' +
          '<td><button type="button" class="btn btn-red btn-sm" data-action="prefill-inquiry" data-event="' + esc(item.eventSlug) + '" data-driver="' + esc(item.driver.driverId) + '">Ouvrir dossier</button></td></tr>';
      });
      activeGlobalAlerts.forEach(function (d) {
        alertsPanel += '<tr class="row-alert"><td><span class="pill pill-alert">Global</span></td><td>' + d.eventsCount + ' évén.</td><td><b>' + esc(d.name) + '</b></td><td>' + renderWarningDots(d.warnings, d.threshold) + '</td><td></td></tr>';
      });
      alertsPanel += '</tbody></table></div>';
    } else {
      alertsPanel += '<p class="note" style="margin:0;color:var(--green);font-weight:600">✓ Aucun pilote au seuil d’alerte.</p>';
    }
    alertsPanel += '</div>';

    var queuePanel = '<div class="card">' +
      '<h2><span>Réclamations à instruire</span> <span class="pill pill-pending">' + pendingCases.length + '</span></h2>' +
      (pendingCases.length
        ? pendingCases.map(function (c) { return renderCaseCard(c, { allowJudge: true }); }).join('')
        : '<p class="note">Aucune réclamation en attente.</p>') +
      '</div>';

    var incidentsPanel = '<div class="card steward-card">' +
      '<h2><span>Incidents relevés en course</span></h2>' +
      '<p class="note">Relevés automatiques, pour aider à trouver les moments à revoir. Aucune sanction n’est appliquée : la décision reste aux commissaires. Les plus graves et les cas à vérifier sont en premier.</p>' +
      '<div id="incidents-body">' + renderIncidentsBody() + '</div></div>';

    return queuePanel + incidentsPanel + alertsPanel;
  }

  function renderContent() {
    var el = document.getElementById('tab-content');
    if (!el) return;
    if (state.loading) {
      el.innerHTML = '<div class="card"><p class="note">Chargement…</p></div>';
      return;
    }
    if (state.error) {
      el.innerHTML = '<div class="card"><h2>Indisponible</h2><p class="note" style="color:var(--red)">' + esc(state.error) + '</p><button type="button" class="btn" id="retry-load-btn">Réessayer</button></div>';
      return;
    }
    if (state.archiveDecisionsOnly) {
      el.innerHTML = renderArchiveDecisionsOnlyView();
      return;
    }
    if (state.activeTab === 'decisions') el.innerHTML = renderDecisionsTab();
    else if (state.activeTab === 'protest') el.innerHTML = renderProtestTab();
    else if (state.activeTab === 'steward') el.innerHTML = renderStewardTab();
    else el.innerHTML = renderTrackingTab();
  }

  function renderAll() {
    renderHeaderLinks();
    renderSessionBar();
    renderTabs();
    renderContent();
  }

  document.addEventListener('click', async function (ev) {
    var btn = ev.target.closest('[data-action]');
    if (!btn) {
      if (ev.target && ev.target.id === 'retry-load-btn') refreshAll();
      return;
    }
    var action = btn.getAttribute('data-action');
    if (action === 'go-tab') {
      state.activeTab = btn.getAttribute('data-tab') || 'tracking';
      renderTabs();
      renderContent();
    } else if (action === 'set-scope') {
      state.trackingScope = btn.getAttribute('data-scope') === 'global' ? 'global' : 'championship';
      renderContent();
    } else if (action === 'toggle-auth') {
      var targetDrawer = btn.getAttribute('data-drawer') || '';
      state.openAuthDrawer = state.openAuthDrawer === targetDrawer ? '' : targetDrawer;
      renderSessionBar();
    } else if (action === 'exit-archive-mode') {
      state.archiveDecisionsOnly = false;
      if (window.history && window.history.replaceState) {
        window.history.replaceState({}, '', '/commission');
      }
      renderAll();
    } else if (action === 'pilot-logout') {
      await apiRequest('/api/pilot/logout', { method: 'POST', role: 'pilot' });
      setFeedback('ok', 'Session Pilote fermée.');
      await refreshAll();
    } else if (action === 'steward-logout') {
      await apiRequest('/api/commission/steward/logout', { method: 'POST', role: 'steward' });
      if (state.activeTab === 'steward') state.activeTab = 'tracking';
      setFeedback('ok', 'Session Commissaire fermée.');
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
      setFeedback('ok', 'Dossier marqué en instruction.');
      await refreshAll();
    } else if (action === 'delete-case') {
      var did = btn.getAttribute('data-case-id');
      if (!window.confirm('Supprimer ce dossier et retirer toute sanction liée ?')) return;
      var delRes = await apiRequest('/api/commission/cases/' + encodeURIComponent(did), {
        method: 'DELETE',
        role: 'steward'
      });
      var delJson = await delRes.json().catch(function () { return {}; });
      if (!delRes.ok) return setFeedback('err', delJson.error || 'Suppression refusée.');
      setFeedback('ok', 'Dossier supprimé.');
      await refreshAll();
    } else if (action === 'copy-incidents-tv') {
      await window.gdspIncidents.copyTv(btn, state.incidents.items, state.incidents.selected);
    } else if (action === 'open-incident') {
      openIncident(btn.getAttribute('data-id'));
    } else if (action === 'prefill-inquiry') {
      state.protestDraft = null;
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
      renderHeaderLinks();
      renderTabs();
      renderContent();
    } else if (ev.target && ev.target.id === 'decisions-filter-select') {
      state.decisionsFilterSlug = ev.target.value;
      renderContent();
    } else if (ev.target && ev.target.id === 'incident-race-select') {
      state.incidents.selected = ev.target.value;
      drawIncidents();
    } else if (ev.target && ev.target.id === 'protest-event-select') {
      state.protestDraft = null;
      state.protestEventSlug = ev.target.value;
      state.protestSessionKey = '';
      renderContent();
    } else if (ev.target && ev.target.hasAttribute && ev.target.hasAttribute('data-sanction-preset')) {
      applySanctionPreset(ev.target.form, ev.target.value);
    } else if (ev.target && ev.target.id === 'protest-session-select') {
      // Changer de session redessine le formulaire : ce qui est déjà saisi est gardé.
      var typed = ev.target.form.elements;
      state.protestDraft = {
        fromIncident: !!(state.protestDraft && state.protestDraft.fromIncident),
        eventSlug: state.protestEventSlug,
        respondentId: typed.respondentId.value,
        lapOrTime: typed.lapOrTime.value,
        description: typed.description.value
      };
      state.protestSessionKey = ev.target.value;
      renderContent();
    }
  });

  document.addEventListener('submit', async function (ev) {
    var form = ev.target;
    if (!form || !form.tagName || form.tagName !== 'FORM') return;

    if (form.id === 'pilot-login-form') {
      ev.preventDefault();
      var pfd = new FormData(form);
      var typedId = String(pfd.get('steamId') || '').trim();
      var pr = await apiRequest('/api/pilot/login', {
        method: 'POST',
        body: { name: String(pfd.get('name') || '').trim(), steamId: (typedId.match(/7656119\d{10}/) || [typedId])[0] }
      });
      var pj = await pr.json().catch(function () { return {}; });
      if (!pr.ok) return setFeedback('err', pj.error || 'Connexion impossible.');
      state.openAuthDrawer = '';
      setFeedback('ok', 'Connecté : ' + ((pj.pilot && pj.pilot.name) || '') + '.');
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
      state.openAuthDrawer = '';
      state.activeTab = 'steward';
      setFeedback('ok', 'Connecté Commissaire (' + (sj.user || '') + ').');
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
      state.protestDraft = null;
      if (state.stewardSession.authenticated) {
        state.openJudgeCaseId = cj.case.id;
        state.activeTab = 'steward';
      }
      setFeedback('ok', 'Dossier #' + cj.case.caseNumber + ' transmis.');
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
      if (!rr.ok) return setFeedback('err', rj.error || 'Enregistrement refusé.');
      setFeedback('ok', 'Réponse enregistrée.');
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
        alertSuffix = ' ⚠️ Seuil d’avertissements atteint pour ce pilote.';
      }
      setFeedback('ok', 'Verdict #' + jj.case.caseNumber + ' publié et synchronisé.' + alertSuffix);
      await refreshAll();
    } else if (form.id === 'steward-settings-form') {
      ev.preventDefault();
      var tfd = new FormData(form);
      var tr = await apiRequest('/api/commission/settings', {
        method: 'PUT',
        role: 'steward',
        body: {
          championshipWarningThreshold: Number(tfd.get('championshipWarningThreshold')),
          globalWarningThreshold: Number(tfd.get('globalWarningThreshold')),
          protestDeadlineHours: Number(tfd.get('protestDeadlineHours')),
          responseDeadlineHours: Number(tfd.get('responseDeadlineHours'))
        }
      });
      var tj = await tr.json().catch(function () { return {}; });
      if (!tr.ok) return setFeedback('err', tj.error || 'Mise à jour refusée.');
      setFeedback('ok', 'Seuils et délais mis à jour.');
      await refreshAll();
    }
  });

  // Retour de la connexion Steam : message, puis adresse nettoyée.
  (function steamLoginFeedback() {
    var params = new URLSearchParams(window.location.search);
    var code = params.get('pilot');
    if (!code) return;
    var messages = {
      ok: ['ok', 'Connecté avec Steam.'],
      cancel: ['err', 'Connexion Steam annulée.'],
      unknown: ['err', 'Ce compte Steam n’a encore pris le départ d’aucune session importée sur le portail.'],
      expired: ['err', 'La connexion a expiré : réessaie.'],
      invalid: ['err', 'Steam n’a pas confirmé la connexion : réessaie.'],
      rate: ['err', 'Trop de tentatives de connexion. Réessaie dans quelques minutes.'],
      https: ['err', 'Utilise HTTPS pour te connecter.'],
      'steam-unavailable': ['err', 'Steam ne répond pas pour le moment. Réessaie dans quelques instants.']
    };
    var m = messages[code] || ['err', 'Connexion Pilote impossible. Réessaie.'];
    setFeedback(m[0], m[1]);
    params.delete('pilot');
    var qs = params.toString();
    try { window.history.replaceState(null, '', window.location.pathname + (qs ? '?' + qs : '') + window.location.hash); } catch (_) {}
  })();

  refreshAll();
})();
