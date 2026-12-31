/* Fiches des incidents relevés en course : espace Commissaire et Administration.
   Purement consultatif : ces fiches n'appliquent jamais de sanction. */
(function (root) {
  'use strict';

  var SHAPES = { rear: 'choc arrière', side: 'flanc contre flanc', nose_side: 'avant dans le flanc', corner: 'angle contre angle', head_on: 'face à face' };
  var OUTCOMES = {
    returned: 'Place rendue par le fautif (à confirmer)',
    retaken: 'Place reprise par la victime',
    kept: 'Place gagnée et gardée',
    behind: 'Fautif resté derrière'
  };
  var SEVERITIES = { light: 'Léger', medium: 'Moyen', heavy: 'Lourd' };
  var SESSIONS = { race: 'Course', qualify: 'Qualification', practice: 'Essais' };

  var CSS = '.inc-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,330px),1fr));gap:12px;margin:10px 0}' +
    '.inc-card{background:#fff;color:#102a32;border:1px solid #bdb09a;border-left:5px solid #586260;border-radius:6px;padding:12px 14px;display:flex;flex-direction:column;gap:7px;min-width:0;overflow-wrap:anywhere}' +
    '.inc-card.heavy{border-left-color:#9c3021}.inc-card.check{border-left-color:#b57314}' +
    '.inc-top{display:flex;gap:6px;flex-wrap:wrap;align-items:center}' +
    '.inc-time{font-size:1.12rem;font-weight:800;margin-right:auto}' +
    '.inc-tag{font-size:.74rem;font-weight:700;border-radius:99px;padding:2px 9px;background:#e8e4da;color:#3f4745}' +
    '.inc-tag.heavy{background:#9c3021;color:#fff}.inc-tag.check{background:#f5e2ba;color:#6b4206}' +
    '.inc-race{font-size:.82rem;color:#586260}' +
    '.inc-who{font-size:1rem;line-height:1.35}' +
    '.inc-facts{margin:0;padding-left:18px;font-size:.88rem;line-height:1.5}' +
    '.inc-good{color:#2b6a43;font-weight:700}' +
    '.inc-foot{margin-top:auto;padding-top:4px;font-size:.82rem;color:#586260}' +
    '.inc-group{margin:16px 0 0;font-size:1rem}' +
    '.inc-filter{display:block;max-width:560px;font-weight:700;font-size:.85rem}' +
    '.inc-filter select{display:block;width:100%;min-height:42px;margin-top:4px}' +
    '.inc-drivers{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0;padding:0;list-style:none;font-size:.84rem}' +
    '.inc-drivers li{background:#f1e8d3;color:#102a32;border:1px solid #bdb09a;border-radius:5px;padding:4px 9px}';

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(v) { return typeof v === 'number' && isFinite(v); }
  function two(n) { return (n < 10 ? '0' : '') + n; }

  function raceClock(ms) {
    if (!num(ms)) return '';
    var s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
    return (h ? h + ':' + two(m) : String(m)) + ':' + two(s % 60);
  }
  function paris(iso, opts) {
    var d = new Date(iso);
    return isFinite(d.getTime()) ? d.toLocaleString('fr-FR', Object.assign({ timeZone: 'Europe/Paris' }, opts)) : '';
  }
  function dayLabel(iso) { return paris(iso, { day: '2-digit', month: '2-digit', year: 'numeric' }); }
  function hourLabel(iso) { return paris(iso, { hour: '2-digit', minute: '2-digit' }); }

  function sessionWord(it) {
    return { race: 'de course', qualify: 'de qualification', practice: 'd’essais' }[it.sessionType] || 'de séance';
  }
  // « 12:34 de course » : temps écoulé depuis le début de la séance, à retrouver dans le replay.
  function timeText(it) {
    var c = raceClock(it.sessionTimeMs);
    return c ? c + ' ' + sessionWord(it) : 'Reçu à ' + hourLabel(it.receivedAt);
  }
  function placeText(it) {
    var d = it.detail || {}, out = [];
    if (num(d.lap)) out.push('tour ' + (d.lap + 1));
    if (num(d.spline)) out.push('à ' + Math.round(d.spline * 100) + ' % du tour');
    return out.join(', ');
  }
  function raceText(it) {
    var r = it.race || {};
    if (r.linked) return r.eventName + ' · ' + r.label + ' · ' + dayLabel(r.date);
    return (SESSIONS[it.sessionType] || 'Séance') + ' du ' + dayLabel(it.receivedAt) + (it.track ? ' · ' + it.track : '');
  }
  // Liste déroulante : date et course d'abord, seules visibles sur un téléphone.
  function optionText(it) {
    var r = it.race || {};
    return r.linked ? dayLabel(r.date) + ' · ' + r.label + ' · ' + r.eventName : raceText(it);
  }
  function whoText(it) {
    if (it.status === 'both') return 'Responsabilité partagée : ' + it.aggressor + ' et ' + it.victim;
    if (it.contact === false) return 'À vérifier : retour en piste de ' + it.aggressor + ' devant ' + it.victim;
    if (it.review) return 'À vérifier : ' + it.aggressor + ' présumé fautif, ' + it.victim + ' touché';
    return it.aggressor + ' présumé fautif, ' + it.victim + ' touché';
  }
  function facts(it) {
    var d = it.detail || {}, out = [];
    if (it.reasonLabel) out.push(it.reasonLabel.charAt(0).toUpperCase() + it.reasonLabel.slice(1));
    if (SHAPES[d.shape] && String(it.reasonLabel || '').toLowerCase().indexOf(SHAPES[d.shape]) < 0) out.push('Forme du contact : ' + SHAPES[d.shape]);
    if (it.contact !== false && it.relSpeedKmh > 0) out.push('Vitesse du choc : ' + Math.round(it.relSpeedKmh) + ' km/h');
    if (num(d.speedA) && num(d.speedB)) out.push(it.aggressor + ' à ' + Math.round(d.speedA) + ' km/h, ' + it.victim + ' à ' + Math.round(d.speedB) + ' km/h');
    if (d.offA) out.push(it.aggressor + ' sort de la piste');
    if (d.offB) out.push(it.victim + ' sort de la piste');
    if (it.victimSlowSec >= 1) out.push(it.victim + ' ralenti pendant ' + Math.round(it.victimSlowSec) + ' s');
    if (OUTCOMES[it.outcome]) out.push(OUTCOMES[it.outcome]);
    return out;
  }

  function rank(it) {
    if (it.severity === 'heavy') return 0;
    if (it.review) return 1;
    if (it.status === 'both') return 5;
    return it.severity === 'medium' ? 2 : it.severity === 'light' ? 4 : 3;
  }
  function sortItems(items) {
    return items.slice().sort(function (a, b) {
      return rank(a) - rank(b) || (a.sessionTimeMs || 0) - (b.sessionTimeMs || 0);
    });
  }
  // Une entrée par course, la plus récente d'abord (les incidents arrivent du plus récent au plus ancien).
  function groups(items) {
    var map = new Map();
    (items || []).forEach(function (it) {
      var key = (it.race && it.race.key) || '';
      if (!map.has(key)) map.set(key, { key: key, label: raceText(it), option: optionText(it), items: [] });
      map.get(key).items.push(it);
    });
    return Array.from(map.values());
  }

  // Champs du dossier préremplis ; le commissaire relit et corrige tout avant d'envoyer.
  function caseDraft(it) {
    var r = it.race || {};
    if (!r.canOpenCase) return null;
    var place = placeText(it);
    return {
      eventSlug: r.eventSlug,
      sessionKey: r.roundIndex + ':' + r.sessionIndex,
      // Responsabilité partagée : le commissaire choisit lui-même le pilote visé.
      respondentId: it.status === 'both' ? '' : it.aggressorId || '',
      lapOrTime: (timeText(it) + (place ? ', ' + place : '')).slice(0, 120),
      description: 'Relevé automatique, à vérifier au replay. ' + whoText(it) + '.\n- ' + facts(it).join('\n- ')
    };
  }
  function existingCase(it, cases) {
    var draft = caseDraft(it);
    if (!draft) return null;
    return (cases || []).find(function (c) {
      return c.eventSlug === draft.eventSlug && c.roundIndex === it.race.roundIndex && c.sessionIndex === it.race.sessionIndex && c.lapOrTime === draft.lapOrTime;
    }) || null;
  }

  // options.action(it) : HTML du bouton d'ouverture, fourni par la page.
  function card(it, options) {
    var cls = it.severity === 'heavy' ? 'heavy' : it.review ? 'check' : '';
    var place = placeText(it), hour = hourLabel(it.receivedAt);
    var known = existingCase(it, options.cases);
    var foot = known ? 'Dossier #' + esc(known.caseNumber) + ' déjà ouvert.'
      : it.race && it.race.canOpenCase ? options.action(it)
      : it.race && it.race.linked ? 'Pas de Commission sur cet événement.'
      : it.sessionType === 'practice' ? 'Essais : pas de dossier.'
      : 'Dossier possible après l’import des résultats de cette séance.';
    return '<article class="inc-card ' + cls + '">' +
      '<div class="inc-top"><span class="inc-time">' + esc(timeText(it)) + '</span>' +
      (it.review ? '<span class="inc-tag check">À vérifier</span>' : '') +
      (SEVERITIES[it.severity] ? '<span class="inc-tag ' + (it.severity === 'heavy' ? 'heavy' : '') + '">' + SEVERITIES[it.severity] + '</span>' : '') + '</div>' +
      '<div class="inc-race">' + esc(raceText(it)) + (place ? '<br>' + esc(place.charAt(0).toUpperCase() + place.slice(1)) : '') + (hour ? (place ? ' · ' : '<br>') + 'vers ' + esc(hour) : '') + '</div>' +
      '<div class="inc-who"><b>' + esc(whoText(it)) + '</b></div>' +
      '<ul class="inc-facts">' + facts(it).map(function (f) {
        return '<li' + (f === OUTCOMES.returned ? ' class="inc-good"' : '') + '>' + esc(f) + '</li>';
      }).join('') + '</ul>' +
      '<div class="inc-foot">' + foot + '</div></article>';
  }

  function driverSummary(items) {
    var map = new Map();
    function row(name) { if (!map.has(name)) map.set(name, { name: name, fault: 0, check: 0, returned: 0 }); return map.get(name); }
    items.forEach(function (it) {
      if (it.status !== 'fault') return;
      row(it.aggressor)[it.review ? 'check' : 'fault']++;
      if (it.outcome === 'returned') row(it.aggressor).returned++;
    });
    return Array.from(map.values()).sort(function (a, b) { return b.fault - a.fault || b.check - a.check || a.name.localeCompare(b.name, 'fr'); });
  }

  // selected : clé d'une course, '*' pour toutes ; sinon la course la plus récente.
  function shownGroups(all, selected) {
    var shown = selected === '*' ? all : all.filter(function (g) { return g.key === selected; });
    return shown.length ? shown : all.slice(0, 1);
  }

  // Liste d'une course pour l'appli de replay GDSP TV (fenêtre « GDSP TV Incidents »).
  function tvList(items, selected) {
    var g = shownGroups(groups(items), selected)[0];
    return JSON.stringify({
      gdsp: 'incidents', race: g ? g.label : '',
      items: (g ? g.items : []).map(function (it) {
        var d = it.detail || {};
        return {
          a: it.aggressor, b: it.victim, t: num(it.sessionTimeMs) ? it.sessionTimeMs / 1000 : undefined,
          lap: num(d.lap) ? d.lap : undefined, s: num(d.spline) ? d.spline : undefined,
          label: it.reasonLabel || '', check: !!it.review
        };
      })
    });
  }
  async function copyTv(button, items, selected) {
    try {
      await root.navigator.clipboard.writeText(tvList(items, selected));
      button.textContent = '✓ Copié : colle dans GDSP TV Incidents';
    } catch (_) {
      button.textContent = 'Copie refusée par le navigateur';
    }
  }

  // Dernier signe de vie du script : une liste vide n'a pas le même sens s'il ne tourne pas.
  function scriptText(scripts) {
    var s = (scripts || [])[0];
    if (!s) return 'Aucun signe du script de propreté reçu : il n’est pas chargé sur le serveur, ou personne n’a roulé depuis sa mise à jour.';
    return 'Script de propreté actif' + (s.serverName ? ' sur ' + s.serverName : '') + (s.track ? ' (' + s.track + ')' : '') +
      ', vu le ' + dayLabel(s.lastAt) + ' à ' + hourLabel(s.lastAt) +
      (s.drivers && s.drivers.length ? ', pilotes : ' + s.drivers.join(', ') : '') + '.';
  }

  function render(options) {
    var all = groups(options.items);
    var status = '<p class="note">' + esc(scriptText(options.scripts)) + '</p>';
    if (!all.length) return '<p class="note">Aucun incident relevé pour l’instant.</p>' + status;
    var shown = shownGroups(all, options.selected);
    var current = options.selected === '*' ? '*' : shown[0].key;
    var drivers = driverSummary([].concat.apply([], shown.map(function (g) { return g.items; })));
    return '<style>' + CSS + '</style>' + status +
      '<label class="inc-filter">Course<select ' + options.selectAttrs + '>' +
      all.map(function (g) {
        return '<option value="' + esc(g.key) + '"' + (g.key === current ? ' selected' : '') + '>' + esc(g.option) + ' (' + g.items.length + ')</option>';
      }).join('') + '<option value="*"' + (current === '*' ? ' selected' : '') + '>Toutes les courses</option></select></label>' +
      (current === '*' ? '' : '<p><button type="button" class="' + options.copyClass + '" ' + options.copyAttrs + '>📋 Copier pour GDSP TV</button></p>') +
      (drivers.length ? '<ul class="inc-drivers">' + drivers.map(function (d) {
        return '<li><b>' + esc(d.name) + '</b> : ' + [d.fault ? d.fault + ' faute' + (d.fault > 1 ? 's présumées' : ' présumée') : '', d.check ? d.check + ' à vérifier' : '',
          d.returned ? d.returned + ' place' + (d.returned > 1 ? 's rendues' : ' rendue') : ''].filter(Boolean).join(', ') + '</li>';
      }).join('') + '</ul>' : '') +
      shown.map(function (g) {
        return (shown.length > 1 ? '<h3 class="inc-group">' + esc(g.label) + '</h3>' : '') +
          '<div class="inc-list">' + sortItems(g.items).map(function (it) { return card(it, options); }).join('') + '</div>';
      }).join('');
  }

  root.gdspIncidents = { render: render, tvList: tvList, copyTv: copyTv, caseDraft: caseDraft, timeText: timeText, raceText: raceText, sortItems: sortItems };
})(typeof window !== 'undefined' ? window : globalThis);
