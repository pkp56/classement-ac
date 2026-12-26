(function () {
  'use strict';
  var STORAGE_KEY = 'gdsp_admin_token';
  localStorage.removeItem(STORAGE_KEY);
  sessionStorage.removeItem(STORAGE_KEY);
  var token = false;
  var authFetch = window.gdspAuth.fetch;
  var catalog = null;
  var pitAutoMode = true;
  var pitFormDirty = false;
  var pitSessions = [];
  var refreshTimer = null;
  var measurementTimer = null;
  var measurementClients = [];
  var activeMeasurementId = '';
  var activeMeasurementStatus = null;
  var measurementBusy = false;
  var refreshSequence = 0;

  function $(id) { return document.getElementById(id); }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function fmtLap(ms) {
    if (ms == null || !isFinite(ms) || ms <= 0) return '—';
    var t = Math.round(ms), m = Math.floor(t / 60000), s = Math.floor((t % 60000) / 1000);
    var mm = String(t % 1000).padStart(3, '0');
    return m > 0 ? m + ':' + String(s).padStart(2, '0') + '.' + mm : s + '.' + mm;
  }
  function num(v, d) {
    if (v == null || !isFinite(v)) return '—';
    return Number(v).toFixed(d == null ? 2 : d).replace('.', ',');
  }
  function headers(extra) {
    var h = Object.assign({ 'Accept': 'application/json' }, extra || {});
    return h;
  }
  function query() {
    var p = new URLSearchParams();
    ['fServer:serverName', 'fCar:car', 'fTrack:track', 'fDriver:driver', 'fCampaign:campaign', 'fByDriver:byDriver'].forEach(function (pair) {
      var parts = pair.split(':');
      var v = $(parts[0]).value;
      if (v) p.set(parts[1], v);
    });
    return p;
  }
  function showLogin(msg) {
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
    if (measurementTimer) { clearInterval(measurementTimer); measurementTimer = null; }
    $('loginPanel').style.display = '';
    $('app').style.display = 'none';
    $('logoutBtn').style.display = 'none';
    $('loginError').textContent = msg || '';
    $('stateText').textContent = 'Non connecté';
  }
  function showApp() {
    $('loginPanel').style.display = 'none';
    $('app').style.display = '';
    $('logoutBtn').style.display = '';
    $('stateText').textContent = 'Connecté · actualisation automatique 60 s';
    if (!refreshTimer) refreshTimer = window.setInterval(refresh, 60000);
    if (!measurementTimer) measurementTimer = window.setInterval(refreshMeasurementState, 3000);
    refreshMeasurementState();
  }

  function fillSelect(id, values, labels) {
    var el = $(id);
    var current = el.value;
    if(id==='fServer' && current && values.indexOf(current)<0)values=values.concat([current]);
    el.innerHTML = '<option value="">' + (id === 'fCar' ? 'Toutes' : id === 'fTrack' ? 'Tous' : id === 'fCampaign' ? 'Toutes' : 'Tous') + '</option>' +
      values.map(function (v) {
        var label = (labels && labels[v]) || v;
        return '<option value="' + esc(v) + '"' + (v === current ? ' selected' : '') + '>' + esc(label) + '</option>';
      }).join('');
  }

  function fillPitConfigOptions(track, preferredConfig) {
    var select = $('pTrackConfig');
    var current = select.value;
    var configs = pitSessions.filter(function (session) { return session.track === track; })
      .map(function (session) { return session.trackConfig; })
      .filter(function (config) { return !!config; });
    configs = Array.from(new Set(configs)).sort(function (a, b) { return String(a).localeCompare(String(b), 'fr'); });
    if (preferredConfig && configs.indexOf(preferredConfig) < 0) configs.push(preferredConfig);
    var latest = pitSessions.find(function (session) { return session.track === track; });
    var chosen = preferredConfig !== undefined
      ? (preferredConfig || '')
      : (current === '' || configs.indexOf(current) >= 0 ? current : (latest ? latest.trackConfig || '' : ''));
    select.innerHTML = '<option value="">Sans configuration (générique)</option>' + configs.map(function (config) {
      return '<option value="' + esc(config) + '">' + esc(config) + '</option>';
    }).join('');
    select.value = chosen;
  }

  function updatePitTrackOptions(sessions) {
    pitSessions = Array.isArray(sessions) ? sessions : [];
    var tracks = (catalog && catalog.tracks ? catalog.tracks : []).concat(
      pitSessions.map(function (session) { return session.track; })
    );
    tracks = Array.from(new Set(tracks.filter(Boolean))).sort(function (a, b) { return String(a).localeCompare(String(b), 'fr'); });
    $('pitTrackOptions').innerHTML = tracks.map(function (track) {
      return '<option value="' + esc(track) + '"></option>';
    }).join('');
    fillPitConfigOptions($('pTrack').value, undefined);
  }

  function setAutoPitContext(context) {
    if (!pitAutoMode) return;
    if (!context || !context.track) {
      $('pTrack').value = '';
      fillPitConfigOptions('', '');
      $('pitDetectionStatus').innerHTML = 'Aucun circuit détecté pour le moment. Le premier tour reçu par le serveur le sélectionnera automatiquement.';
      return;
    }
    $('pTrack').value = context.track;
    fillPitConfigOptions(context.track, context.trackConfig || '');
    var config = context.trackConfig ? ' · ' + esc(context.trackConfig) : '';
    var date = context.startedAt ? ' · séance du ' + esc(new Date(context.startedAt).toLocaleString('fr-FR')) : '';
    var source = context.source === 'derniere-seance' ? 'Circuit détecté automatiquement' : 'Circuit trouvé dans les données enregistrées';
    $('pitDetectionStatus').innerHTML = '<span class="ok">' + source + ' : <b>' + esc(context.track) + '</b>' + config + '</span>' + date +
      ' · pit-lane partagé par toutes les voitures de cette configuration.';
  }

  function loadCatalog() {
    return authFetch('/api/telemetry/catalog', { cache: 'no-store', headers: headers() })
      .then(function (r) { return r.json(); })
      .then(function (c) {
        catalog = c;
        fillSelect('fServer', c.servers || []);
        fillSelect('fCar', c.cars || []);
        fillSelect('fTrack', c.tracks || []);
        fillSelect('fDriver', c.drivers || [], c.driverNames || {});
        fillSelect('fCampaign', c.campaigns || []);
        updatePitTrackOptions(pitSessions);
      });
  }

  function renderKpis(rows, summary) {
    var cars = (summary.cars || []);
    var withFuel = cars.filter(function (c) { return c.fuelPerLap != null; }).length;
    var withWear = cars.filter(function (c) { return c.tyreWearPerLap != null; }).length;
    var last = cars.map(function (c) { return c.lastLapAt; }).filter(Boolean).sort().pop();
    // Un couple sans conso ni usure n'est pas comparable : on le dit au lieu de
    // le compter comme une voiture de plus.
    var comparable = cars.filter(function (c) { return c.fuelPerLap != null && c.tyreWearPerLap != null; }).length;
    $('kpis').innerHTML = [
      kpi('Tours mesurés', rows, 'sur les filtres actifs'),
      kpi('Voitures comparables', comparable, cars.length + ' au total · ' + withFuel + ' avec conso · ' + withWear + ' avec usure'),
      kpi('Pilotes', (catalog && catalog.drivers ? catalog.drivers.length : '—'), 'identités distinctes'),
      kpi('Dernier tour', last ? new Date(last).toLocaleString('fr-FR') : '—', 'arrivée la plus récente')
    ].join('');
  }
  function kpi(label, value, sub) {
    return '<div class="kpi"><span class="label">' + esc(label) + '</span><strong>' + esc(value) + '</strong><small>' + esc(sub) + '</small></div>';
  }

  function renderCars(summary) {
    var cars = summary.cars || [];
    if (!cars.length) {
      $('cars').innerHTML = '<div class="empty">Aucun tour enregistré pour ces filtres. Dès qu\'un pilote roule sur le serveur équipé du script, ses tours apparaissent ici — sans qu\'il ait installé quoi que ce soit.</div>';
      return;
    }
    var html = '<table><thead><tr>' +
      '<th>Voiture</th><th>Circuit</th><th>Tours</th><th>Meilleur</th><th>Médian</th><th>Régularité</th>' +
      '<th>L/tour</th><th>Gomme %/tour</th><th>Réservoir</th><th>Autonomie ess.</th><th>Autonomie gomme</th><th>Vit. max</th><th>Pit-lane commun au circuit</th>' +
      '</tr></thead><tbody>';
    cars.forEach(function (c) {
      var fuelStint = (c.fuelPerLap && c.fuelCapacity) ? c.fuelCapacity / c.fuelPerLap : null;
      var tyreStint = c.tyreWearPerLap ? 100 / c.tyreWearPerLap : null;
      html += '<tr>' +
        '<td><b>' + esc(c.car) + '</b>' + (c.unidentified ? ' <span class="muted">· non identifiée (bug corrigé)</span>' : '') + (c.driver ? ' <span class="muted">· ' + esc(c.driverName || c.driver) + '</span>' : '') + '</td>' +
        '<td>' + esc(c.track || '—') + (c.trackConfig ? ' <span class="muted">· ' + esc(c.trackConfig) + '</span>' : '') + '</td>' +
        '<td>' + c.laps + '</td>' +
        '<td>' + fmtLap(c.bestLapMs) + '</td>' +
        '<td>' + fmtLap(c.medianLapMs) + '</td>' +
        '<td>' + (c.stdevMs != null ? num(c.stdevMs / 1000, 3) + ' s' : '—') + '</td>' +
        '<td>' + num(c.fuelPerLap, 3) + '</td>' +
        '<td>' + num(c.tyreWearPerLap, 2) + '</td>' +
        '<td>' + num(c.fuelCapacity, 1) + '</td>' +
        '<td>' + (fuelStint ? num(fuelStint, 1) + ' tr' : '—') + '</td>' +
        '<td>' + (tyreStint ? num(tyreStint, 1) + ' tr' : '—') + '</td>' +
        '<td>' + (c.speedMaxKmh != null ? c.speedMaxKmh : '—') + '</td>' +
        '<td>' + (c.pitLaneLossMs != null
          ? num(c.pitLaneLossMs / 1000, 1) + ' s' + (c.pitLaneSource && c.pitLaneSource.indexOf('automatique') >= 0
            ? ' <span class="muted">· ' + c.pitLaneSamples + ' passage(s), toutes voitures</span>'
            : ' <span class="muted">· partagé</span>')
          : '—') + '</td>' +
        '</tr>';
    });
    html += '</tbody></table>';
    $('cars').innerHTML = html;
  }

  function renderBanner(summary) {
    var missing = [];
    var cars = summary.cars || [];
    if (!cars.length) {
      $('banner').innerHTML = '<div class="banner"><b>Aucune donnée encore.</b> Déclare le script dans <code>csp_extra_options.ini</code> du serveur (' +
        '<code>[SCRIPT_2]</code> → <code>' + esc(location.origin) + '/csp/telemetry.lua</code>), puis roule quelques tours. ' +
        'La procédure pas-à-pas est dans <code>tools/telemetry/README.md</code>.</div>';
      return;
    }
    if (cars.some(function (c) { return c.fuelPerLap == null; })) missing.push('consommation (carburant)');
    if (cars.some(function (c) { return c.tyreWearPerLap == null; })) missing.push('usure des pneus');
    if (!summary.pitProfile) missing.push('mesures pit-lane du circuit');
    if (!missing.length) {
      $('banner').innerHTML = '<div class="banner"><b>Mesures complètes.</b> Le rapport peut simuler les arrêts et comparer les voitures à distance égale.</div>';
      return;
    }
    $('banner').innerHTML = '<div class="banner bad"><b>Mesures incomplètes : ' + esc(missing.join(' · ')) + '.</b> ' +
      'Les tours sont bien enregistrés (le chrono est fiable), mais un calcul de BoP sans ces valeurs comparerait des voitures sur une partie de la réalité seulement. ' +
      'Le script CSP affiche en jeu ce qu\'il a réussi à lire : <code>Télémétrie GDSP · carburant lu · pneus lus</code>.</div>';
  }

  function loadSessions() {
    var requestedServer=$('fServer').value;
    return authFetch('/api/telemetry/sessions?' + new URLSearchParams({serverName:requestedServer}), { cache: 'no-store', headers: headers() })
      .then(function (r) { return r.ok ? r.json() : { sessions: null }; })
      .then(function (j) {
        var sessions = j && Array.isArray(j.sessions) ? j.sessions : null;
        if(requestedServer===$('fServer').value)renderSessions(sessions);
        return sessions;
      })
      .catch(function () { if(requestedServer===$('fServer').value)renderSessions(null); return null; });
  }
  function renderSessions(list) {
    var box = $('sessions');
    if (!Array.isArray(list)) { box.innerHTML = '<div class="empty">Liste indisponible.</div>'; return; }
    if (!list.length) { box.innerHTML = '<div class="empty">Aucune séance enregistrée pour l\'instant.</div>'; return; }
    var html = '<table><thead><tr><th>Début</th><th>Circuit</th><th>Type</th><th>Campagne</th>' +
      '<th>Serveur</th><th>Tours</th><th>Pilotes</th><th></th></tr></thead><tbody>';
    list.forEach(function (row) {
      var debut = row.startedAt ? new Date(row.startedAt).toLocaleString('fr-FR') : '—';
      html += '<tr data-id="' + row.id + '">' +
        '<td>' + esc(debut) + '</td>' +
        '<td><b>' + esc(row.track) + '</b>' + (row.trackConfig ? ' <span class="muted">· ' + esc(row.trackConfig) + '</span>' : '') + '</td>' +
        '<td>' + esc(row.sessionType || '—') + '</td>' +
        '<td>' + esc(row.campaign || '—') + '</td>' +
        '<td>' + esc(row.serverName || '—') + '</td>' +
        '<td>' + row.laps + '</td>' +
        '<td>' + row.drivers + '</td>' +
        '<td><button class="ghost act-edit" title="Corriger le circuit, le type, la campagne…">Corriger</button> ' +
        '<button class="ghost act-del" title="Supprimer la séance et ses tours">Supprimer</button></td>' +
        '</tr>';
    });
    html += '</tbody></table>';
    box.innerHTML = html;
  }
  function sessionEditRow(row) {
    var tr = document.createElement('tr');
    tr.className = 'edit-row';
    tr.innerHTML = '<td colspan="8"><div class="filters" style="grid-template-columns:repeat(3,1fr)">' +
      '<label>Circuit<input data-k="track" type="text" value="' + esc(row.track || '') + '" placeholder="oesterreichring1979"></label>' +
      '<label>Config<input data-k="trackConfig" type="text" value="' + esc(row.trackConfig || '') + '" placeholder="(vide si aucune)"></label>' +
      '<label>Type<input data-k="sessionType" type="text" value="' + esc(row.sessionType || '') + '" placeholder="practice / qualify / race"></label>' +
      '<label>Campagne<input data-k="campaign" type="text" value="' + esc(row.campaign || '') + '"></label>' +
      '<label>Serveur<input data-k="serverName" type="text" value="' + esc(row.serverName || '') + '"></label>' +
      '<label>Notes<input data-k="notes" type="text" value="' + esc(row.notes || '') + '"></label>' +
      '</div><div style="margin-top:8px"><button class="act-save">Enregistrer</button> ' +
      '<button class="ghost act-cancel">Annuler</button> <span class="note"></span></div></td>';
    return tr;
  }
  function patchSession(id, body, noteEl) {
    return authFetch('/api/telemetry/sessions/' + id, {
      method: 'PATCH', headers: headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body)
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.j && res.j.error || 'HTTP erreur');
        return res;
      });
  }

  function refresh() {
    var q = query().toString();
    var sequence=++refreshSequence;
    return Promise.all([
      loadCatalog().catch(function () {}),
      loadSessions(),
      authFetch('/api/telemetry/summary?' + q, { cache: 'no-store', headers: headers() }).then(function (r) {
        if (r.status === 401) throw new Error('auth');
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) throw new Error(j.error || ('Lecture impossible (HTTP ' + r.status + ').'));
          if (!j || !Array.isArray(j.cars)) throw new Error('Réponse télémétrie incomplète.');
          return j;
        });
      })
    ]).then(function (res) {
      // Les séances sont renvoyées les plus récentes d'abord; le circuit auto
      // est choisi à partir du contexte détecté par le serveur.
      if(sequence!==refreshSequence)return;
      var summary = res[2];
      if (Array.isArray(res[1])) updatePitTrackOptions(res[1]);
      showApp();
      renderBanner(summary);
      renderKpis(summary.rows, summary);
      renderCars(summary);
      if (!pitFormDirty) {
        if (pitAutoMode) {
          setAutoPitContext(summary.pitContext);
          renderPit(summary.pitProfile, summary.pitContext);
        } else {
          setManualPitContextStatus();
          loadPitProfileForSelected();
        }
      }
      renderLinks();
    }).catch(function (e) {
      if(sequence!==refreshSequence)return;
      if (e.message === 'auth') {
        token = '';
        sessionStorage.removeItem(STORAGE_KEY);
        $('loginHint').textContent = 'Session expirée ou refusée : reconnecte-toi en HTTPS.';
        showLogin('Connexion refusée par ce service.');
      } else {
        $('banner').innerHTML = '<div class="banner bad">Lecture impossible : ' + esc(e.message) + '</div>';
        $('cars').innerHTML = '<div class="empty">Données indisponibles pour le moment.</div>';
      }
    });
  }

  function setManualPitContextStatus() {
    var track = $('pTrack').value.trim();
    var config = $('pTrackConfig').value;
    if (!track) {
      $('pitDetectionStatus').textContent = 'Choisis un circuit ou réactive la détection automatique.';
      return;
    }
    $('pitDetectionStatus').innerHTML = 'Circuit sélectionné manuellement : <b>' + esc(track) + '</b>'
      + (config ? ' · ' + esc(config) : ' · configuration générique')
      + ' · une seule valeur pit-lane est partagée par toutes les voitures.';
  }

  function loadPitProfileForSelected() {
    var track = $('pTrack').value.trim();
    if (!track) { renderPit(null, null); return Promise.resolve(); }
    var params = new URLSearchParams();
    params.set('track', track);
    // La présence d'une configuration vide signifie explicitement « générique ».
    params.set('trackConfig', $('pTrackConfig').value || '');
    return authFetch('/api/telemetry/summary?' + params.toString(), { cache: 'no-store', headers: headers() })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) throw new Error(j.error || ('Lecture impossible (HTTP ' + r.status + ').'));
          return j;
        });
      })
      .then(function (summary) { renderPit(summary.pitProfile, summary.pitContext); })
      .catch(function (error) {
        $('pitState').innerHTML = '<span class="bad">Profil pit-lane indisponible : ' + esc(error.message) + '</span>';
      });
  }

  function renderPit(pit, context) {
    var track = context && context.track || $('pTrack').value.trim();
    var config = context && context.trackConfig || $('pTrackConfig').value;
    $('pPit').value = pit && pit.manual_pit_lane_loss_ms != null ? (pit.manual_pit_lane_loss_ms / 1000).toFixed(1) : '';
    $('pRefuel').value = pit && pit.manual_refuel_rate_lps != null ? pit.manual_refuel_rate_lps : '';
    $('pTyre').value = pit && pit.manual_tyre_change_ms != null ? (pit.manual_tyre_change_ms / 1000).toFixed(1) : '';
    if (pit) {
      var message = pit.manual_pit_lane_loss_ms != null
        ? '<span class="ok">Valeur pit-lane manuelle prioritaire</span>'
        : pit.automatic_pit_lane_loss_ms != null
          ? '<span class="ok">Temps pit-lane estimé automatiquement (anciennes mesures comprises)</span>'
          : '<span class="ok">Profil partiel enregistré</span>';
      if (pit.automatic_pit_lane_loss_ms != null) {
        message += ' · médiane ' + num(pit.automatic_pit_lane_loss_ms / 1000, 1) + ' s sur '
          + pit.pit_lane_samples + ' passage(s), toutes voitures confondues';
      }
      if (pit.refuel_rate_lps != null) {
        message += ' · débit ' + num(pit.refuel_rate_lps, 3) + ' L/s ('
          + (pit.manual_refuel_rate_lps != null ? 'saisie manuelle prioritaire' : 'mesure CSP') + ')';
        if (pit.manual_refuel_rate_lps != null && pit.automatic_refuel_rate_lps != null) {
          message += ' · mesure CSP ' + num(pit.automatic_refuel_rate_lps, 3) + ' L/s';
        }
      }
      if (pit.tyre_change_ms != null) {
        message += ' · pneus ' + num(pit.tyre_change_ms / 1000, 2) + ' s ('
          + (pit.manual_tyre_change_ms != null ? 'saisie manuelle prioritaire' : 'mesure CSP') + ')';
        if (pit.manual_tyre_change_ms != null && pit.automatic_tyre_change_ms != null) {
          message += ' · mesure CSP ' + num(pit.automatic_tyre_change_ms / 1000, 2) + ' s';
        }
      }
      message += ' pour <b>' + esc(track || '—') + '</b>' + (config ? ' · ' + esc(config) : '') + '.';
      var missingService = [];
      if (pit.refuel_rate_lps == null) missingService.push('débit d’essence');
      if (pit.tyre_change_ms == null) missingService.push('changement de gommes');
      if (missingService.length) message += ' Mesure manquante : ' + missingService.join(' et ') + '.';
      $('pitState').innerHTML = message;
    } else {
      $('pitState').innerHTML = '<span class="bad">Aucune mesure pit-lane</span> pour ce contexte : un passage détecté ou une saisie manuelle est nécessaire.';
    }
  }

  function measurementIsActive(measurement) {
    return !!measurement && (measurement.status === 'queued' || measurement.status === 'running');
  }
  function selectedMeasurementClient() {
    var key = $('pitMeasureClient').value;
    return measurementClients.find(function (client) { return client.sessionKey === key; }) || null;
  }
  function updateMeasurementButtons() {
    var ready = !!selectedMeasurementClient() && !measurementBusy
      && !measurementIsActive(activeMeasurementStatus);
    var liters = Number($('pitMeasureLiters').value);
    $('measureTyreBtn').disabled = !ready;
    $('measureRefuelBtn').disabled = !ready || !isFinite(liters) || liters < 0.1 || liters > 200;
  }
  function renderMeasurementClients(clients) {
    measurementClients = Array.isArray(clients) ? clients.filter(function(c){return !$('fServer').value || c.serverName === $('fServer').value;}) : [];
    var select = $('pitMeasureClient');
    var previous = select.value;
    var chosen = measurementClients.some(function (client) { return client.sessionKey === previous })
      ? previous : '';
    if (!chosen) {
      var track = $('pTrack').value.trim();
      var config = $('pTrackConfig').value || null;
      var matching = measurementClients.find(function (client) {
        return client.track === track && (client.trackConfig || null) === config;
      });
      if (matching) chosen = matching.sessionKey;
      else if (measurementClients.length === 1) chosen = measurementClients[0].sessionKey;
    }
    select.innerHTML = '<option value="">' + (measurementClients.length ? 'Choisir une session CSP…' : 'Aucune session connectée') + '</option>' +
      measurementClients.map(function (client) {
        var person = client.driverName || client.driverGuid || 'Pilote';
        var car = client.car ? ' · ' + client.car : '';
        var context = client.track + (client.trackConfig ? ' · ' + client.trackConfig : '');
        var server = client.serverName ? ' — ' + client.serverName : '';
        return '<option value="' + esc(client.sessionKey) + '">' + esc(person + car + ' · ' + context + server) + '</option>';
      }).join('');
    select.value = chosen;
    $('pitMeasurementClientsState').textContent = measurementClients.length
      ? measurementClients.length + ' session(s) CSP active(s) — présence actualisée toutes les 3 s.'
      : 'Aucune session CSP connectée. Ouvre le jeu sur le serveur équipé du script; la session apparaîtra sous quelques secondes.';
    updateMeasurementButtons();
  }
  function applyMeasurementContext(measurement) {
    if (!measurement || !measurement.track || pitFormDirty) return;
    pitAutoMode = false;
    $('pTrack').value = measurement.track;
    fillPitConfigOptions(measurement.track, measurement.trackConfig || '');
    setManualPitContextStatus();
    loadPitProfileForSelected();
  }
  function renderPitMeasurement(measurement) {
    var previousStatus = activeMeasurementStatus && activeMeasurementStatus.status;
    activeMeasurementStatus = measurement || null;
    var box = $('pitMeasurementState');
    if (measurement && measurement.status === 'completed' && previousStatus !== 'completed' && !pitFormDirty) {
      loadPitProfileForSelected();
    }
    if (!measurement) {
      box.textContent = measurementClients.length
        ? 'Prêt : sélectionne la session de jeu à mesurer.'
        : 'En attente d’une session de jeu avec le script CSP actif…';
      updateMeasurementButtons();
      return;
    }
    if (measurement.status === 'completed') {
      if (measurement.type === 'tyre') {
        box.innerHTML = '<span class="ok">Mesure enregistrée :</span> service pneus '
          + num(measurement.result && measurement.result.serviceDurationMs / 1000, 2) + ' s · roulage pit-lane '
          + num(measurement.pitLaneDurationMs / 1000, 1) + ' s sur '
          + '<b>' + esc(measurement.track) + '</b>'
          + (measurement.trackConfig ? ' · ' + esc(measurement.trackConfig) : ' · configuration générique') + '.';
      } else {
        var result = measurement.result || {};
        box.innerHTML = '<span class="ok">Mesure enregistrée :</span> '
          + num(result.fuelAddedL, 2) + ' L · service ' + num(result.serviceDurationMs / 1000, 2) + ' s · roulage pit-lane '
          + num(measurement.pitLaneDurationMs / 1000, 1) + ' s · débit '
          + num(result.refuelRateLps, 3) + ' L/s sur <b>' + esc(measurement.track) + '</b>'
          + (measurement.trackConfig ? ' · ' + esc(measurement.trackConfig) : ' · configuration générique') + '.';
      }
    } else if (measurement.status === 'failed' || measurement.status === 'cancelled') {
      box.innerHTML = '<span class="bad">Mesure non enregistrée :</span> ' + esc(measurement.error || 'procédure interrompue');
    } else {
      var phases = {
        queued: 'commande en attente du script CSP',
        before_lap: 'effectuez un tour complet avant les stands',
        wait_pit_entry: 'tour avant validé — rejoignez la pit-lane au limiteur de 80 ou 120 km/h',
        pit_lane: 'entrée pit-lane détectée — rejoignez le box',
        service: 'arrêt détecté — effectuez uniquement le service demandé',
        wait_pit_exit: 'service confirmé — sortez de la pit-lane',
        after_lap: 'sortie confirmée — effectuez un tour complet après l’arrêt'
      };
      box.innerHTML = '<b>Procédure en cours :</b> ' + esc(phases[measurement.phase] || measurement.phase)
        + ' · ' + esc(measurement.driverName || 'Pilote') + ' · ' + esc(measurement.track)
        + (measurement.trackConfig ? ' / ' + esc(measurement.trackConfig) : '');
    }
    updateMeasurementButtons();
  }
  function refreshMeasurementState() {
    if (!token || measurementBusy) return Promise.resolve();
    measurementBusy = true;
    var clientsRequest = authFetch('/api/telemetry/measurement-clients', {
      cache: 'no-store', headers: headers()
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401) throw new Error('auth');
        if (!r.ok) throw new Error(j.error || ('Sessions CSP indisponibles (HTTP ' + r.status + ').'));
        return j.clients || [];
      });
    });
    var statusRequest = Promise.resolve(null);
    if (activeMeasurementId && !activeMeasurementStatus ||
        activeMeasurementId && measurementIsActive(activeMeasurementStatus)) {
      statusRequest = authFetch('/api/telemetry/measurements/' + encodeURIComponent(activeMeasurementId), {
        cache: 'no-store', headers: headers()
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (r.status === 401) throw new Error('auth');
          if (r.status === 404) return {
            id: activeMeasurementId, status: 'failed', phase: 'failed',
            error: 'État de procédure perdu (redémarrage du serveur); aucune mesure n’a été enregistrée.'
          };
          if (!r.ok) throw new Error(j.error || ('État de mesure indisponible (HTTP ' + r.status + ').'));
          return j.measurement || null;
        });
      });
    }
    return Promise.all([clientsRequest, statusRequest]).then(function (result) {
      renderMeasurementClients(result[0]);
      if (result[1]) renderPitMeasurement(result[1]);
      else if (!activeMeasurementStatus || !measurementIsActive(activeMeasurementStatus)) {
        renderPitMeasurement(activeMeasurementStatus);
      }
    }).catch(function (error) {
      if (error.message === 'auth') {
        token = '';
        sessionStorage.removeItem(STORAGE_KEY);
        showLogin('Connexion refusée par ce service.');
      } else {
        $('pitMeasurementClientsState').innerHTML = '<span class="bad">' + esc(error.message) + '</span>';
      }
    }).then(function () {
      measurementBusy = false;
      updateMeasurementButtons();
    });
  }
  function startPitMeasurement(type) {
    var client = selectedMeasurementClient();
    if (!client || measurementBusy || measurementIsActive(activeMeasurementStatus)) return;
    var body = { sessionKey: client.sessionKey, type: type };
    if (type === 'refuel') {
      body.liters = Number($('pitMeasureLiters').value);
      if (!isFinite(body.liters) || body.liters < 0.1 || body.liters > 200) {
        $('pitMeasurementState').innerHTML = '<span class="bad">Indique un volume compris entre 0,1 et 200 L.</span>';
        return;
      }
    }
    measurementBusy = true;
    updateMeasurementButtons();
    $('pitMeasurementState').textContent = 'Armement de la procédure sur la session choisie…';
    authFetch('/api/telemetry/measurements', {
      method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401) throw new Error('auth');
        if (!r.ok) throw new Error(j.error || ('Commande refusée (HTTP ' + r.status + ').'));
        return j.measurement;
      });
    }).then(function (measurement) {
      activeMeasurementId = measurement.id;
      activeMeasurementStatus = measurement;
      applyMeasurementContext(measurement);
      renderPitMeasurement(measurement);
    }).catch(function (error) {
      if (error.message === 'auth') {
        token = '';
        sessionStorage.removeItem(STORAGE_KEY);
        showLogin('Connexion refusée par ce service.');
      } else {
        $('pitMeasurementState').innerHTML = '<span class="bad">' + esc(error.message) + '</span>';
      }
    }).then(function () {
      measurementBusy = false;
      updateMeasurementButtons();
      refreshMeasurementState();
    });
  }

  // Télécharger les rapports avec le cookie de session, sans secret dans l'URL.
  var reportUrls = { csv: '', md: '', html: '' };
  function renderLinks() {
    var q = query().toString();
    reportUrls.csv = '/api/telemetry/report?' + q + '&format=csv';
    reportUrls.md = '/api/telemetry/report?' + q + '&format=md';
    reportUrls.html = '/api/telemetry/report?' + q + '&format=html';
    $('reportState').innerHTML = 'Le rapport ne contient que les mesures réelles ; les voitures dont il manque une valeur apparaissent signalées, jamais complétées.';
  }
  function fetchReport(kind) {
    var url = reportUrls[kind];
    if (!url) return;
    $('reportState').innerHTML = 'Préparation du rapport…';
    authFetch(url, { cache: 'no-store', headers: headers() })
      .then(function (r) {
        if (r.status === 401) throw new Error('auth');
        if (!r.ok) return r.json().then(function (j) { throw new Error(j.error || ('erreur ' + r.status)); });
        return r.blob().then(function (blob) { return { blob: blob, kind: kind }; });
      })
      .then(function (out) {
        if (out.kind === 'html') { window.open(URL.createObjectURL(out.blob), '_blank'); }
        else {
          var a = document.createElement('a');
          a.href = URL.createObjectURL(out.blob);
          a.download = 'bop-' + new Date().toISOString().slice(0, 10) + '.' + out.kind;
          document.body.appendChild(a); a.click(); document.body.removeChild(a);
        }
        $('reportState').innerHTML = 'Rapport récupéré (' + new Date().toLocaleTimeString('fr-FR') + ').';
      })
      .catch(function (e) {
        if (e.message === 'auth') { token = ''; sessionStorage.removeItem(STORAGE_KEY); showLogin('Session expirée, reconnecte-toi.'); return; }
        $('reportState').innerHTML = '<span class="bad">Rapport indisponible : ' + esc(e.message) + '</span>';
      });
  }

  $('loginBtn').addEventListener('click', function () {
    $('loginError').textContent = '';
    $('loginHint').textContent = '';
    authFetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: $('user').value, password: $('pass').value })
    }).then(function (r) {
      return r.json().catch(function () { return {}; })
        .then(function (j) { return { ok: r.ok, status: r.status, j: j }; });
    })
      .then(function (res) {
        if (!res.ok || !res.j.authenticated) {
          throw new Error(res.status === 401
            ? 'Identifiants refusés par le serveur.'
            : (res.j.error || ('Connexion impossible (HTTP ' + res.status + ').')));
        }
        token = true;

        // Vérifier la session avant d'afficher les données privées.
        return verifySession(res.j);
      })
      .catch(function (e) {
        if (e.message === 'auth') return;   // déjà expliqué par verifySession
        $('loginError').textContent = e.message;
      });
  });
  $('logoutBtn').addEventListener('click', function () {
    authFetch('/api/admin/logout', {method:'POST'}).then(function(r){
      if(!r.ok)throw Error('Déconnexion non confirmée. Réessaie.');
      token=false;showLogin('Déconnecté.');
    }).catch(function(e){$('banner').textContent=e.message;});
  });
  $('reloadBtn').addEventListener('click', refresh);
  // Gestion des séances : corriger / supprimer, sans recharger la page.
  $('sessions').addEventListener('click', function (e) {
    var btn = e.target.closest('button');
    if (!btn) return;
    var tr = btn.closest('tr');
    if (!tr) return;
    // Ligne d'édition (sans data-id) : ses propres boutons.
    if (tr.className === 'edit-row') {
      if (btn.classList.contains('act-cancel')) { tr.parentNode.removeChild(tr); return; }
      if (btn.classList.contains('act-save')) {
        var body = {};
        tr.querySelectorAll('input[data-k]').forEach(function (input) { body[input.getAttribute('data-k')] = input.value; });
        var note = tr.querySelector('.note');
        var main = tr.previousSibling;
        var mainId = main && main.getAttribute ? main.getAttribute('data-id') : null;
        if (!mainId) return;
        patchSession(mainId, body, note)
          .then(function () { refresh(); })
          .catch(function (err) { if (note) note.textContent = err.message; });
      }
      return;
    }
    // Ligne de séance (avec data-id).
    var id = tr.getAttribute('data-id');
    if (!id) return;
    if (btn.classList.contains('act-del')) {
      var cells = tr.querySelectorAll('td');
      var label = (cells[1] ? cells[1].textContent : '') + ' — ' + (cells[0] ? cells[0].textContent : '');
      if (!window.confirm('Supprimer définitivement la séance ' + label.trim() + ' et TOUS ses tours ?')) return;
      authFetch('/api/telemetry/sessions/' + id, { method: 'DELETE', headers: headers() })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          if (!res.ok) throw new Error(res.j && res.j.error || 'refusé');
          refresh();
        })
        .catch(function (err) { window.alert('Suppression impossible : ' + err.message); });
      return;
    }
    if (btn.classList.contains('act-edit')) {
      if (tr.nextSibling && tr.nextSibling.className === 'edit-row') tr.parentNode.removeChild(tr.nextSibling);
      else {
        authFetch('/api/telemetry/sessions', { cache: 'no-store', headers: headers() })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            var row = (j.sessions || []).find(function (x) { return String(x.id) === String(id); });
            if (row) tr.insertAdjacentElement('afterend', sessionEditRow(row));
          });
      }
      return;
    }
  });
  $('dlCsv').addEventListener('click', function (e) { e.preventDefault(); fetchReport('csv'); });
  $('dlMd').addEventListener('click', function (e) { e.preventDefault(); fetchReport('md'); });
  $('dlHtml').addEventListener('click', function (e) { e.preventDefault(); fetchReport('html'); });
  ['fServer', 'fCar', 'fTrack', 'fDriver', 'fCampaign', 'fByDriver'].forEach(function (id) {
    $(id).addEventListener('change', function(){if(id==='fServer'){renderMeasurementClients([]);$('cars').innerHTML='<div class="empty">Chargement du serveur sélectionné…</div>';renderLinks();}refresh();refreshMeasurementState();});
  });
  $('pTrack').addEventListener('input', function () {
    pitAutoMode = false;
    pitFormDirty = true;
    setManualPitContextStatus();
  });
  $('pTrack').addEventListener('change', function () {
    pitAutoMode = false;
    pitFormDirty = false;
    var latest = pitSessions.find(function (session) { return session.track === $('pTrack').value.trim(); });
    fillPitConfigOptions($('pTrack').value.trim(), latest ? latest.trackConfig || '' : '');
    setManualPitContextStatus();
    loadPitProfileForSelected();
  });
  $('pTrackConfig').addEventListener('change', function () {
    pitAutoMode = false;
    pitFormDirty = false;
    setManualPitContextStatus();
    loadPitProfileForSelected();
  });
  ['pPit', 'pRefuel', 'pTyre'].forEach(function (id) {
    $(id).addEventListener('input', function () { pitFormDirty = true; });
  });
  $('pitAutoBtn').addEventListener('click', function () {
    pitAutoMode = true;
    pitFormDirty = false;
    refresh();
  });
  $('pitMeasureClient').addEventListener('change', function () {
    var client = selectedMeasurementClient();
    if (!client) { updateMeasurementButtons(); return; }
    applyMeasurementContext(client);
    updateMeasurementButtons();
  });
  $('pitMeasureLiters').addEventListener('input', updateMeasurementButtons);
  $('measureTyreBtn').addEventListener('click', function () { startPitMeasurement('tyre'); });
  $('measureRefuelBtn').addEventListener('click', function () { startPitMeasurement('refuel'); });
  $('pitBtn').addEventListener('click', function () {
    var body = {
      track: $('pTrack').value.trim(),
      trackConfig: $('pTrackConfig').value,
      pitLaneLossMs: Math.round(Number($('pPit').value) * 1000),
      refuelRateLps: Number($('pRefuel').value),
      tyreChangeMs: Math.round(Number($('pTyre').value) * 1000)
    };
    if (!body.track) { $('pitState').innerHTML = '<span class="bad">Indiquez ou détectez un circuit.</span>'; return; }
    authFetch('/api/telemetry/pit-profile', {
      method: 'PUT', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body)
    }).then(function (r) { return r.json(); })
      .then(function (j) {
        if (j.error) throw new Error(j.error);
        pitFormDirty = false;
        $('pitState').innerHTML = '<span class="ok">Enregistré.</span> Le profil est partagé sur ce circuit/configuration.';
        refresh();
      })
      .catch(function (e) { $('pitState').innerHTML = '<span class="bad">' + esc(e.message) + '</span>'; });
  });
  $('pass').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('loginBtn').click(); });

  // Vérifie la session serveur, sans confondre expiration et indisponibilité réseau.
  function verifySession(login) {
    return authFetch('/api/admin/verify', { cache: 'no-store', headers: headers() })
      .then(function (r) {
        if (r.ok) {
          return r.json().then(function (j) {
            if (!j || !j.ok) throw new Error('auth-401');
            $('loginHint').textContent = '';
            return refresh();
          });
        }
        if (r.status === 401) throw new Error('auth-401');
        if (r.status === 502 || r.status === 504) throw new Error('auth-wake');
        throw new Error('Vérification impossible (HTTP ' + r.status + ').');
      })
      .catch(function (e) {
        if (e.message === 'auth-401') {
          token = '';
          sessionStorage.removeItem(STORAGE_KEY);
          $('loginHint').textContent = 'Session expirée ou refusée. Reconnecte-toi en HTTPS.';
          showLogin('Session expirée ou refusée.');
          throw new Error('auth');
        }
        if (e.message === 'auth-wake') {
          throw new Error('Le service est temporairement indisponible. Réessaie dans un instant.');
        }
        if (e instanceof TypeError) {
          throw new Error('Service injoignable. Réessaie dans un instant.');
        }
        throw e;
      });
  }

  // La session HttpOnly est partagée avec le site, sans lire le cookie.
  window.gdspAuth.session().then(function(state){
    if(!state.authenticated){showLogin('');return;}
    token=true;return verifySession(null);
  }).catch(function(e){showLogin(e.message==='auth'?'Session expirée. Reconnecte-toi.':e.message);});
})();
