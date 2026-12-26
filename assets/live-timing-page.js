(function () {
  var $ = function (id) { return document.getElementById(id); };
  var last = null;
  var socket = null;
  var siteConfig = null;
  var isAdmin = false;
  var sectorRows = [];
  var sectorContext = '';
  var sectorLastFetchAt = 0;
  var sectorRequestInFlight = false;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function hhmmss(ms) {
    if (ms == null || !isFinite(ms)) return '—';
    var t = Math.max(0, Math.round(ms / 1000));
    var h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    return (h ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }
  function sessionLabel(s) {
    if (!s || !s.type) return '—';
    var names = { practice: 'Essais', qualify: 'Qualifications', race: 'Course', booking: 'Réservation' };
    var lbl = names[s.type] || s.type;
    if (s.laps) lbl += ' · ' + s.laps + ' tours';
    else if (s.timeMinutes) lbl += ' · ' + s.timeMinutes + ' min';
    return lbl;
  }

  function render(d) {
    last = d;
    var st = d.status || {};
    var live = st.status === 'live';
    var http = st.status === 'http';
    var stale = st.status === 'stale';
    var remote = st.mode === 'http-remote';
    var mirror = st.mode === 'mirror';
    $('dot').className = 'dot ' + (live ? 'live' : mirror ? 'http' : stale ? 'http' : http ? 'http' : 'offline');
    $('stateText').textContent = live
      ? (st.mode === 'push' ? 'Direct (PC distant)' : st.mode === 'demo' ? 'Démonstration' : remote ? 'Direct (lecture seule)' : 'Direct')
      : mirror ? 'Capture enregistrée'
      : stale ? (remote ? 'Serveur injoignable' : 'Instantané périmé')
      : http ? 'Serveur joignable (résumé)' : 'Hors ligne';
    if (viewingHistory) $('stateText').textContent = 'Archive · dernière photo observée';
    if (!isAdmin && !viewingHistory) $('stateText').textContent = live ? (st.mode === 'demo' ? 'Démonstration' : 'Direct')
      : mirror ? 'Relevé enregistré' : stale ? 'Direct interrompu' : http ? 'Serveur en ligne' : 'Hors ligne';
    $('clock').textContent = new Date(d.updatedAt).toLocaleTimeString('fr-FR');

    $('kServer').textContent = (d.server && d.server.name) || '—';
    var track = d.server && d.server.track ? d.server.track + (d.server.trackConfig ? ' · ' + d.server.trackConfig : '') : 'circuit inconnu';
    $('kTrack').textContent = track;
    $('pitHint').textContent = d.server && d.server.pitGeometryAvailable === true ? 'Stands : estimation par lignes AI et plateau 80/120 ; passages ou arrêts peuvent être manqués.' : 'Stands : géométrie indisponible ou non confirmée ; PIT ne peut pas être estimé.';
    $('kSession').textContent = sessionLabel(d.session);
    $('kSessionSub').textContent = d.session.remaining ? 'reste ' + d.session.remaining : d.session.elapsed ? 'écoulé ' + d.session.elapsed : 'en attente';
    $('kDrivers').textContent = String((d.cars || []).filter(function (c) { return c.connected; }).length);
    var others = (d.cars || []).length - (d.cars || []).filter(function (c) { return c.connected; }).length;
    $('kDriversSub').textContent = others > 0 ? others + ' parti(s)' : 'tous en piste';
    var best = (d.bestLaps || [])[0];
    $('kBest').textContent = best ? best.bestLap : '—';
    $('kBestSub').textContent = best ? best.name + ' · ' + best.laps + ' tours' : 'personne';
    $('kWeather').textContent = d.server && d.server.weather ? d.server.weather : (d.server && d.server.ambientTemp != null ? d.server.ambientTemp + '°C' : '—');
    $('kTemp').textContent = d.server && d.server.roadTemp != null ? 'air ' + d.server.ambientTemp + '° / piste ' + d.server.roadTemp + '°' : '—';

    $('liveGrid').style.gridTemplateColumns = viewingHistory ? 'minmax(0,1fr)' : '';
    $('liveStandingsPanel').style.display = viewingHistory ? 'none' : '';
    $('liveSidebar').style.display = viewingHistory ? 'none' : '';
    $('liveKpis').style.display = viewingHistory ? 'none' : '';
    renderStandings(d);
    renderStored(d);
    renderTrackMap(d);
    renderBest(d);
    maybeLoadSectorTimes(d);
    renderFeed(d);
    renderDiag(d);
    renderCaptureNote(st);
    $('banner').style.display = (live || http || stale || mirror) ? 'none' : 'block';
    if (!live && !http && !mirror) renderBanner(d, st);
  }

  function renderCaptureNote(st) {
    var el = $('captureNote');
    if (!el) return;
    if (!st || st.mode !== 'mirror') { el.style.display = 'none'; return; }
    var ago = st.capturedAgoMs;
    var when = st.capturedAt ? new Date(st.capturedAt).toLocaleString('fr-FR') : '—';
    var agoTxt = ago == null ? '' : ago < 60000 ? 'il y a ' + Math.round(ago / 1000) + ' s'
      : ago < 3600000 ? 'il y a ' + Math.round(ago / 60000) + ' min'
      : 'il y a ' + Math.round(ago / 3600000) + ' h';
    if (!isAdmin) {
      el.innerHTML = '<b>Relevé enregistré</b> le ' + esc(when) + (agoTxt ? ' (' + esc(agoTxt) + ')' : '') + '. Ce n\'est pas du direct.';
      el.style.display = 'block';
      return;
    }
    el.innerHTML =
      '<b>Capture enregistrée</b> de <code>' + esc(st.sourceUrl || '') + '</code> — ' + esc(when) + ' (' + esc(agoTxt) + '). ' +
      'Ce n\'est pas du direct : l\'hébergeur du site ne peut pas joindre cette adresse. ' +
      'Pour du vrai direct, fais tourner <code>node tools/live-timing/agent.js</code> sur un PC.';
    el.style.display = 'block';
  }

  function renderBanner(d, st) {
    if (!isAdmin) {
      $('bannerTitle').textContent = 'Pas de direct pour le moment';
      $('bannerBody').innerHTML = '<p>La page se mettra à jour toute seule dès que le serveur répondra. Les séances passées restent disponibles dans l\'historique, plus bas.</p>';
      $('banner').style.display = 'block';
      return;
    }
    var cfg = siteConfig || {};
    if (st.mode === 'http-remote') {
      $('bannerTitle').textContent = 'Ce serveur public ne répond pas au site';
      $('bannerBody').innerHTML =
        '<p>Cette page lit le serveur à distance via son port HTTP : <code>' + esc(st.sourceUrl || '') + '/INFO</code> et <code>/ENTRY</code>.</p>' +
        (st.error ? '<p>Dernière erreur : <code>' + esc(st.error) + '</code></p>' : '') +
        (st.hint ? '<p><b>' + esc(st.hint) + '</b></p>' : '') +
        '<p class="muted" style="font-size:12px">Pour vérifier depuis ton PC : ouvre <code>' + esc(st.sourceUrl || '') + '/INFO</code> dans un navigateur — tu dois voir du JSON. ' +
        'Si ça marche chez toi mais pas ici, le serveur filtre les adresses de datacenter : ' +
        'lance l\'agent (<code>node tools/live-timing/agent.js</code>) sur un PC, il poussera les mêmes données au site.</p>';
      $('banner').style.display = 'block';
      $('copyCmd').style.display = 'none';
      return;
    }
    $('copyCmd').style.display = '';
    var pushOn = !activeSource && cfg.push && cfg.push.enabled;
    var udp = st.udp || cfg.udp || {};
    $('bannerTitle').textContent = st.error ? 'La liaison avec le serveur est en erreur' : "Le site n'arrive pas encore à lire le serveur";
    var html = '';
    if (pushOn) {
      // Site déployé ailleurs : le PC du serveur AC doit pousser les données.
      html +=
        '<p><b>Le site est hébergé à distance.</b> Ton PC ne peut pas être contacté directement : c\'est lui qui envoie les données, une fois par seconde, vers <code>' + esc(location.origin) + '/api/live/push</code>.</p>' +
        '<p>Sur le PC qui héberge le serveur AC :</p>' +
        '<p>1. dans <code>server_cfg.ini</code> → <code>[SERVER]</code> :<br><code>UDP_PLUGIN_ADDRESS = 127.0.0.1:' + esc(udp.listenPort || 12000) + '</code><br><code>UDP_PLUGIN_LOCAL_PORT = ' + esc(udp.serverPort || 12001) + '</code></p>' +
        '<p>2. lancer l\'agent (Windows : dans <code>server</code>, avec Node installé) :</p>' +
        '<p><code>set SITE_URL=' + esc(location.origin) + '</code><br><code>set PUSH_TOKEN=le-jeton-du-site</code><br><code>node tools/live-timing/agent.js</code></p>' +
        '<p class="muted" style="font-size:12px">Le jeton est la variable <code>LIVE_PUSH_TOKEN</code> du site ; il faut la même valeur dans l\'agent. Aucun port entrant à ouvrir sur le PC.</p>';
    } else {
      html +=
        '<p>Le collecteur local écoute en <b>UDP ' + esc(udp.listenPort) + '</b> et envoie ses requêtes vers <b>' + esc(st.udp && st.udp.host || '127.0.0.1') + ':' + esc(udp.serverPort) + '</b>.' +
        (st.error ? ' Dernière erreur : <code>' + esc(st.error) + '</code>.' : ' Aucun paquet reçu pour l\'instant.') + '</p>' +
        '<p>Dans <code>server_cfg.ini</code> → <code>[SERVER]</code>, le serveur dédié doit contenir :</p>' +
        '<p><code>UDP_PLUGIN_ADDRESS = 127.0.0.1:' + esc(udp.listenPort) + '</code><br><code>UDP_PLUGIN_LOCAL_PORT = ' + esc(udp.serverPort) + '</code></p>' +
        '<p>Puis redémarrer acServer. La page se connecte seule dès les premiers paquets.</p>' +
        '<p class="muted" style="font-size:12px">Si le serveur AC tourne sur un <b>autre PC</b> que le site, active le mode « push » : définis <code>LIVE_PUSH_TOKEN</code> sur le site et lance <code>node tools/live-timing/agent.js</code> sur le PC du serveur.</p>';
    }
    $('bannerBody').innerHTML = html;
    $('copyCmd').dataset.text = 'UDP_PLUGIN_ADDRESS=127.0.0.1:' + (udp.listenPort || 12000) + '\nUDP_PLUGIN_LOCAL_PORT=' + (udp.serverPort || 12001);
    $('copyCmd').textContent = pushOn ? 'Copier les deux lignes INI' : 'Copier la config serveur';
  }

  function formatTimingMs(ms) {
    ms = Number(ms);
    if (!isFinite(ms) || ms <= 0) return '—';
    var total = Math.round(ms);
    var minutes = Math.floor(total / 60000);
    var seconds = Math.floor((total % 60000) / 1000);
    var millis = String(total % 1000).padStart(3, '0');
    return minutes ? minutes + ':' + String(seconds).padStart(2, '0') + '.' + millis : seconds + '.' + millis;
  }
  function normalizeDriverName(name) {
    return String(name || '').trim().toLocaleLowerCase();
  }
  function normalizeCarId(car) {
    return String(car || '').trim().toLocaleLowerCase();
  }
  function sectorRecordFor(name, car) {
    var status = last && last.status ? last.status.status : '';
    if (viewingHistory || (status && status !== 'live' && status !== 'http')) return null;
    var wanted = normalizeDriverName(name);
    var wantedCar = normalizeCarId(car);
    if (!wanted || !wantedCar) return null;
    var matches = sectorRows.filter(function (r) {
      return normalizeDriverName(r.driverName) === wanted && normalizeCarId(r.car) === wantedCar;
    });
    // Un nom/voiture partagé entre plusieurs GUID n'identifie pas un pilote
    // avec certitude : on préfère laisser vide plutôt que mal attribuer.
    return matches.length === 1 ? matches[0] : null;
  }
  function bestLapTimeFor(car, timing) {
    var candidates = [car && car.bestLapMs, timing && timing.bestLapMs].map(Number).filter(function (ms) {
      return isFinite(ms) && ms > 0;
    });
    return candidates.length ? Math.min.apply(Math, candidates) : null;
  }
  function bestLapLabel(car, timing) {
    var ms = bestLapTimeFor(car, timing);
    return ms != null ? formatTimingMs(ms) : (car && car.bestLap) || '—';
  }
  function sumSectorTimes(values) {
    if (!Array.isArray(values) || !values.length || values.some(function (v) { return !(Number(v) > 0); })) return null;
    return values.reduce(function (sum, v) { return sum + Number(v); }, 0);
  }
  function renderSectorChips(values, bestValues) {
    if (!Array.isArray(values) || !values.length || !values.some(function (v) { return Number(v) > 0; })) return '';
    return '<span class="sector-chips">' + values.map(function (ms, i) {
      var isBest = Number(ms) > 0 && Array.isArray(bestValues) && Number(bestValues[i]) > 0 && Math.abs(Number(ms) - Number(bestValues[i])) <= 1;
      return '<span class="sector-chip' + (isBest ? ' pb' : '') + '"><i>S' + (i + 1) + '</i> ' + esc(formatTimingMs(ms)) + '</span>';
    }).join('') + '</span>';
  }
  function sectorText(values) {
    if (!Array.isArray(values) || !values.length || !values.some(function (v) { return Number(v) > 0; })) return '';
    return values.map(function (ms, i) { return 'S' + (i + 1) + ' ' + formatTimingMs(ms); }).join(' · ');
  }

  function maybeLoadSectorTimes(d) {
    if (viewingHistory) return;
    var status = d && d.status ? d.status.status : '';
    if (status && status !== 'live' && status !== 'http') return;
    var server = d && d.server ? d.server : {};
    var serverName = String(server.name || '').trim();
    var track = String(server.track || '').trim();
    if (!serverName || !track) return;
    var context = serverName + '|' + track;
    if (context !== sectorContext) {
      sectorContext = context;
      sectorRows = [];
      sectorLastFetchAt = 0;
    }
    if (sectorRequestInFlight || Date.now() - sectorLastFetchAt < 5000) return;
    sectorLastFetchAt = Date.now();
    sectorRequestInFlight = true;
    var params = new URLSearchParams({ serverName: serverName, track: track });
    fetch('/api/live/sectors?' + params.toString(), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : { drivers: [] }; })
      .then(function (j) {
        if (context !== sectorContext) return;
        sectorRows = Array.isArray(j.drivers) ? j.drivers : [];
        if (last && !viewingHistory) {
          renderStandings(last);
          renderStored(last);
          renderBest(last);
        }
      })
      .catch(function () { sectorRows = []; })
      .finally(function () { sectorRequestInFlight = false; });
  }

  var columnDefs = [
    ['position','#',70],['driver','Pilote',180],['tyres','Pneus',90],['current','Tour en cours',130],['delta','Delta',90],['laps','Tours',75],['gap','Écart',90],['interval','Interv.',90],['last','Dernier',150],['best','Meilleur tour',150],['potential','Potentiel',150],['pits','Arrêts estimés',135],['speed','Vit.',80],['topSpeed','Vitesse max.',120],['ping','Ping',80]
  ];
  var columnKey = 'gdsp-live-columns-v1';
  function defaultColumns(){return columnDefs.map(function(d){return {id:d[0],visible:true,width:d[2]};});}
  function loadColumns(){
    try {
      var saved=JSON.parse(localStorage.getItem(columnKey)), defaults=defaultColumns();
      if(!Array.isArray(saved))return defaults;
      var seen={}, result=[];
      saved.forEach(function(c){var def=defaults.find(function(d){return d.id===c.id;});if(!def||seen[c.id])return;seen[c.id]=true;result.push({id:def.id,visible:typeof c.visible==='boolean'?c.visible:true,width:Number.isFinite(c.width)?Math.max(60,Math.min(500,Math.round(c.width))):def.width});});
      defaults.forEach(function(c){if(!seen[c.id])result.push(c);});return result;
    } catch(e){return defaultColumns();}
  }
  var columns=loadColumns();
  function columnLabel(id){return columnDefs.find(function(d){return d[0]===id;})[1];}
  function drawColumnSettings(){
    $('columnSettings').innerHTML=columns.map(function(c,i){return '<div class="column-row"><label><input type="checkbox" data-action="visible" data-id="'+c.id+'" '+(c.visible?'checked':'')+'> '+esc(columnLabel(c.id))+'</label><button type="button" data-action="up" data-id="'+c.id+'" aria-label="Monter '+esc(columnLabel(c.id))+'" '+(i===0?'disabled':'')+'>↑</button><button type="button" data-action="down" data-id="'+c.id+'" aria-label="Descendre '+esc(columnLabel(c.id))+'" '+(i===columns.length-1?'disabled':'')+'>↓</button><input type="number" min="60" max="500" step="10" value="'+c.width+'" data-action="width" data-id="'+c.id+'" aria-label="Largeur '+esc(columnLabel(c.id))+' en pixels"><span>px</span></div>';}).join('');
  }
  function saveColumns(){try{localStorage.setItem(columnKey,JSON.stringify(columns));}catch(e){} if(last&&!viewingHistory)renderStandings(last);}
  $('columnSettings').addEventListener('change',function(e){
    var t=e.target, c=columns.find(function(c){return c.id===t.dataset.id;});if(!c)return;
    if(t.dataset.action==='visible')c.visible=t.checked;
    if(t.dataset.action==='width'){var n=Number(t.value);if(Number.isFinite(n)&&t.value!=='')c.width=Math.max(60,Math.min(500,Math.round(n)));}
    drawColumnSettings();saveColumns();
  });
  $('columnSettings').addEventListener('click',function(e){
    var t=e.target, i=columns.findIndex(function(c){return c.id===t.dataset.id;});if(i<0)return;
    var j=t.dataset.action==='up'?i-1:t.dataset.action==='down'?i+1:i;
    if(j<0||j>=columns.length||i===j)return;var tmp=columns[i];columns[i]=columns[j];columns[j]=tmp;drawColumnSettings();saveColumns();
  });
  $('resetColumns').addEventListener('click',function(){columns=defaultColumns();drawColumnSettings();saveColumns();});
  drawColumnSettings();

  // Le conteneur reste en place pendant les rafraîchissements du direct :
  // capturer le pointeur ici et différer le rendu du tableau pendant le geste.
  var columnGesture = null;
  var standingsElement = $('standings');
  function headerAt(x,y){
    var el=document.elementFromPoint(x,y);
    var header=el && el.closest('th[data-column]');
    return header && standingsElement.contains(header) ? header : null;
  }
  function clearDropMarker(){
    if(columnGesture && columnGesture.marker){columnGesture.marker.classList.remove('drop-before','drop-after');columnGesture.marker=null;}
  }
  standingsElement.addEventListener('pointerdown',function(e){
    if(columnGesture || !e.isPrimary || (e.pointerType==='mouse' && e.button!==0))return;
    var header=e.target.closest('th[data-column]');
    if(!header || !standingsElement.contains(header))return;
    var col=columns.find(function(c){return c.id===header.dataset.column;});if(!col)return;
    var resizing=!!e.target.closest('.column-resize');
    columnGesture={pointerId:e.pointerId,id:col.id,mode:resizing?'resize':'move',startX:e.clientX,startY:e.clientY,width:col.width,previewWidth:col.width,header:header,marker:null,target:null,after:false,moved:false};
    standingsElement.setPointerCapture(e.pointerId);e.preventDefault();
  });
  standingsElement.addEventListener('pointermove',function(e){
    var g=columnGesture;if(!g || g.pointerId!==e.pointerId)return;
    if(g.mode==='resize'){
      g.previewWidth=Math.max(60,Math.min(500,Math.round(g.width+e.clientX-g.startX)));
      var visible=columns.filter(function(c){return c.visible;}), index=visible.findIndex(function(c){return c.id===g.id;});
      var table=standingsElement.querySelector('table'), cols=standingsElement.querySelectorAll('col');
      if(table && cols[index]){cols[index].style.width=g.previewWidth+'px';table.style.width=(visible.reduce(function(n,c){return n+c.width;},0)-g.width+g.previewWidth)+'px';}
      return;
    }
    if(!g.moved && Math.hypot(e.clientX-g.startX,e.clientY-g.startY)<5)return;
    g.moved=true;g.header.classList.add('drag-source');clearDropMarker();g.target=null;
    var target=headerAt(e.clientX,e.clientY);
    if(target && target.dataset.column!==g.id){
      g.target=target.dataset.column;g.after=e.clientX>=target.getBoundingClientRect().left+target.getBoundingClientRect().width/2;
      g.marker=target;target.classList.add(g.after?'drop-after':'drop-before');
    }
  });
  function finishColumnGesture(e,cancelled){
    var g=columnGesture;if(!g || g.pointerId!==e.pointerId)return;
    clearDropMarker();g.header.classList.remove('drag-source');
    if(!cancelled && g.mode==='resize'){
      var col=columns.find(function(c){return c.id===g.id;});if(col)col.width=g.previewWidth;
    } else if(!cancelled && g.mode==='move' && g.moved && g.target){
      var from=columns.findIndex(function(c){return c.id===g.id;});
      if(from>=0){var moved=columns.splice(from,1)[0],to=columns.findIndex(function(c){return c.id===g.target;});columns.splice(to+(g.after?1:0),0,moved);}
    }
    columnGesture=null;
    if(standingsElement.hasPointerCapture(e.pointerId))standingsElement.releasePointerCapture(e.pointerId);
    drawColumnSettings();
    if(cancelled){if(last&&!viewingHistory)renderStandings(last);}else saveColumns();
  }
  standingsElement.addEventListener('pointerup',function(e){finishColumnGesture(e,false);});
  standingsElement.addEventListener('pointercancel',function(e){finishColumnGesture(e,true);});
  standingsElement.addEventListener('lostpointercapture',function(e){finishColumnGesture(e,true);});

  function renderStandings(d) {
    if(columnGesture)return;
    var cars = Array.isArray(d.cars) ? d.cars.filter(function(c){return c.connected === true;}) : [];
    $('rowCount').textContent = cars.length + (cars.length > 1 ? ' voitures' : ' voiture');
    if (!cars.length) { $('standings').innerHTML = '<div class="empty">Aucune voiture connectée pour le moment.</div>'; return; }
    var visible=columns.filter(function(c){return c.visible;});
    if(!visible.length){$('standings').innerHTML='<div class="empty">Sélectionnez au moins une colonne.</div>';return;}
    var fastestLapMs=cars.reduce(function(f,c){var ms=bestLapTimeFor(c,sectorRecordFor(c.name,c.model));return ms!=null&&ms<f?ms:f;},Infinity);
    var html='<table style="width:'+visible.reduce(function(n,c){return n+c.width;},0)+'px"><colgroup>'+visible.map(function(c){return '<col style="width:'+c.width+'px">';}).join('')+'</colgroup><thead><tr>'+visible.map(function(c){return '<th data-column="'+c.id+'" title="Faire glisser pour déplacer">'+esc(columnLabel(c.id))+'<span class="column-resize" title="Tirer pour redimensionner" aria-hidden="true"></span></th>';}).join('')+'</tr></thead><tbody>';
    cars.forEach(function(c){
      var timing=sectorRecordFor(c.name,c.model), bestSectors=timing&&timing.bestSectorsMs;
      var currentBestLapMs=bestLapTimeFor(c,timing);
      var cls=[c.inPit?'pit':'',currentBestLapMs!=null&&currentBestLapMs===fastestLapMs?'best':''].join(' ').trim();
      var lastLap=c.lastLap||(timing&&timing.lastLapMs?formatTimingMs(timing.lastLapMs):'—');
      var potentialMs=timing&&timing.potentialLapMs!=null?timing.potentialLapMs:sumSectorTimes(bestSectors);
      var cells={
        position:'<td class="pos">'+(c.position==null?'—':esc(c.position))+'</td>',
        driver:'<td class="driver-cell"><span class="drv"><b>'+esc(c.name)+'</b><span>'+esc(c.team||c.model||'')+'</span></span>'+(c.pitState==='stopped'?'<small> · arrêt estimé</small>':c.pitState==='lane'?'<small> · voie estimée</small>':'')+'</td>',
        tyres:'<td>—</td>',current:'<td>'+(c.currentLapMs!=null?esc(formatTimingMs(c.currentLapMs)):'—')+'</td>',delta:'<td>—</td>',
        laps:'<td>'+esc(c.laps||0)+'</td>',gap:'<td>'+esc(c.gap==='leader'?'—':c.gap)+'</td>',interval:'<td class="muted">'+esc(c.position===1?'':c.interval||'')+'</td>',
        last:'<td class="lap-cell"><span class="time-main">'+esc(lastLap)+(c.lastLapCuts?' c':'')+'</span>'+renderSectorChips(timing&&timing.lastSectorsMs,bestSectors)+'</td>',
        best:'<td class="lap-cell best-cell"><span class="time-main">'+esc(bestLapLabel(c,timing))+'</span>'+renderSectorChips(timing&&timing.bestLapSectorsMs,bestSectors)+'</td>',
        potential:'<td class="potential-cell"><span class="time-main">'+(potentialMs!=null?esc(formatTimingMs(potentialMs)):'—')+'</span>'+renderSectorChips(bestSectors,bestSectors)+'</td>',
        pits:'<td>'+(c.pitStops!=null?esc(c.pitStops):'—')+'</td>',speed:'<td>'+(c.speedKmh!=null?esc(c.speedKmh):'—')+'</td>',topSpeed:'<td>'+(c.topSpeedKmh!=null?esc(c.topSpeedKmh):'—')+'</td>',ping:'<td>—</td>'
      };
      html+='<tr class="'+cls+'">'+visible.map(function(col){return cells[col.id];}).join('')+'</tr>';
    });
    $('standings').innerHTML=html+'</tbody></table>';
  }

  var mapContext = '', mapData = null, mapLoading = false;
  function mapUnavailable(reason) { $('trackMap').textContent = isAdmin ? reason : 'Carte indisponible pour le moment.'; }
  function renderTrackMap(d) {
    if (viewingHistory) return;
    var server=d.server||{}, status=d.status||{};
    if (status.mode !== 'acsp' || !server.track) { mapUnavailable('Carte indisponible : positions locales non reçues.'); return; }
    var context=activeSource+'|'+server.track+'|'+(server.trackConfig||'');
    if(context!==mapContext){
      mapContext=context;mapData=null;mapLoading=true;
      fetch('/api/live/map'+(activeSource?'?source='+encodeURIComponent(activeSource):''),{cache:'no-store'})
        .then(function(r){return r.json();}).then(function(result){if(mapContext!==context)return;if(result.available && (result.sourceTrack!==server.track || result.sourceLayout!==(server.trackConfig||'')))result={available:false};mapData=result;mapLoading=false;if(last&&!viewingHistory)renderTrackMap(last);})
        .catch(function(){if(mapContext===context){mapData={available:false};mapLoading=false;if(last&&!viewingHistory)renderTrackMap(last);}});
    }
    if(mapLoading){$('trackMap').textContent='Chargement du tracé…';return;}
    if(!mapData || !mapData.available){mapUnavailable('Carte indisponible : géométrie de cette variante introuvable ou ambiguë.');return;}
    var p=mapData.projection;
    if(!p || ![p.scale,p.originX,p.originY].every(Number.isFinite)){mapUnavailable('Projection du circuit indisponible.');return;}
    var html='<svg role="img" aria-label="Carte du circuit et positions en direct" viewBox="0 0 1000 560" style="width:100%;display:block;background:#f6f1e5">'+
      '<path d="'+esc(mapData.path)+'" fill="none" stroke="#8b8f89" stroke-width="13" stroke-linejoin="round"/><path d="'+esc(mapData.path)+'" fill="none" stroke="#fff" stroke-width="6" stroke-linejoin="round"/>';
    (d.cars||[]).forEach(function(car){
      var pos=car.worldPosition;if(!car.connected || !pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.z))return;
      var x=pos.x*p.scale+p.originX,y=pos.z*p.scale+p.originY;
      if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>1000||y<0||y>560)return;
      html+='<g><circle cx="'+x.toFixed(1)+'" cy="'+y.toFixed(1)+'" r="8" fill="#ac372e" stroke="#fff" stroke-width="3"/><text x="'+(x+10).toFixed(1)+'" y="'+(y-10).toFixed(1)+'" font-size="17" fill="#152a2d" paint-order="stroke" stroke="#fff" stroke-width="4">'+esc(car.name||'Pilote')+'</text></g>';
    });
    $('trackMap').innerHTML=html+'</svg><div class="timing-hint admin-only">Position ACSP récente sur la ligne AI locale. Les positions non reçues ne sont pas affichées.</div>';
  }

  function renderStored(d) {
    var rows = Array.isArray(d.storedTimes) ? d.storedTimes : (Array.isArray(d.cars) ? d.cars.filter(function(c){return c.laps > 0 || c.bestLapMs;}) : []);
    if (!viewingHistory) rows = rows.filter(function(c){return c.connected === false;});
    $('storedCount').textContent = rows.length + (rows.length > 1 ? ' pilotes' : ' pilote');
    if (!rows.length) { $('storedStandings').innerHTML = '<div class="empty">Aucun temps conservé pour le moment.</div>'; return; }
    rows = rows.slice().sort(function(a,b){return (a.bestLapMs||Infinity)-(b.bestLapMs||Infinity);});
    var html = '<table><thead><tr><th>Pilote</th><th>Voiture</th><th>Pneus</th><th>Moyenne des tours reçus</th><th>Meilleur tour</th><th>Potentiel</th><th>Tours observés</th><th>Arrêts observés</th><th>Vitesse max.</th><th>Ping</th></tr></thead><tbody>';
    rows.forEach(function(c){
      // Aucun secteur CSP n'est archivé : ne pas attribuer ceux d'un autre pilote.
      var potential = '—';
      html += '<tr><td><b>' + esc(c.name || 'Pilote inconnu') + '</b>' + (c.identityUncertain ? ' <small>(identité non confirmée)</small>' : '') + '</td>' +
        '<td>' + esc(c.model || '—') + '</td><td>—</td><td>' + (Number.isFinite(c.averageLapMs) && c.averageLapMs > 0 ? esc(formatTimingMs(c.averageLapMs)) : '—') + '</td><td>' + esc(c.bestLap || '—') + '</td><td>' + esc(potential) + '</td>' +
        '<td>' + (c.laps != null && Number.isFinite(Number(c.laps)) ? Number(c.laps) : '—') + '</td><td>' + (c.pitStops != null ? esc(c.pitStops) : '—') + '</td><td>' + (c.topSpeedKmh != null ? esc(c.topSpeedKmh) + ' km/h' : '—') + '</td><td>—</td></tr>';
    });
    $('storedStandings').innerHTML = html + '</tbody></table>';
  }

  function renderBest(d) {
    var cars = Array.isArray(d.cars) ? d.cars : [];
    if (!cars.length && Array.isArray(d.bestLaps)) {
      cars = d.bestLaps.map(function (lap) {
        return { name: lap.name, team: lap.team, model: lap.model || '', bestLap: lap.bestLap, bestLapMs: lap.bestLapMs };
      });
    }
    var list = cars.map(function (car) {
      var timing = sectorRecordFor(car.name, car.model);
      var bestLapMs = bestLapTimeFor(car, timing);
      return { car: car, timing: timing, bestLapMs: bestLapMs, bestLap: bestLapLabel(car, timing) };
    }).filter(function (row) { return row.bestLapMs != null; })
      .sort(function (a, b) { return a.bestLapMs - b.bestLapMs; });
    if (!list.length) { $('bestLaps').innerHTML = '<div class="empty">Pas encore de tour bouclé.</div>'; return; }
    $('bestLaps').innerHTML = '<ol>' + list.slice(0, 8).map(function (row) {
      var car = row.car;
      var timing = row.timing;
      var details = [];
      if (car.model) details.push(car.model);
      if (timing && timing.potentialLapMs != null) details.push('Potentiel ' + formatTimingMs(timing.potentialLapMs));
      var sectorDetails = timing && sectorText(timing.bestSectorsMs);
      if (sectorDetails) details.push(sectorDetails);
      return '<li><span class="best-racer"><span>' + esc(car.name) + '</span>' +
        (details.length ? '<small>' + esc(details.join(' · ')) + '</small>' : '') +
        '</span><b>' + esc(row.bestLap) + '</b></li>';
    }).join('') + '</ol>';
  }

  // Fil des visiteurs : la vie de la course, sans les messages techniques du
  // collecteur ni le chemin du fichier de résultats en fin de session.
  function feedEvents(events) {
    if (isAdmin) return events;
    return events.filter(function (e) { return e.kind !== 'info' && e.kind !== 'error'; }).map(function (e) {
      return e.kind === 'session' && /^Fin de session/.test(e.text) ? Object.assign({}, e, { text: 'Fin de session' }) : e;
    });
  }
  function renderFeed(d) {
    var ev = feedEvents(d.events || []);
    if (!ev.length) { $('feed').innerHTML = '<div class="empty">Aucun événement.</div>'; return; }
    $('feed').innerHTML = '<ul>' + ev.map(function (e) {
      var t = new Date(e.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      return '<li class="k-' + esc(e.kind) + '"><time>' + esc(t) + '</time><span>' + esc(e.text) + '</span></li>';
    }).join('') + '</ul>';
  }

  function renderDiag(d) {
    var st = d.status || {}, udp = st.udp || {};
    // Capture enregistrée : diagnostic dédié (pas d'UDP ni de protocole à
    // afficher, ce serait trompeur).
    if (st.mode === 'mirror') {
      var capLine = '<b>Source :</b> capture de <code>' + esc(st.sourceUrl || '—') + '</code> lue en <code>' + esc(location.origin) + '/api/live/snapshot</code>';
      var errLine = st.remoteError ? '<br><b>Lecture directe :</b> impossible (' + esc(st.remoteError) + ')' : '';
      $('diag').innerHTML = capLine + errLine +
        '<br><b>Direct :</b> à activer avec l\'agent (voir la note en haut de page).';
      return;
    }
    var lines = [
      '<b>Liaison :</b> ' + esc(st.mode === 'push' ? 'agent distant' : st.mode === 'http-remote' ? 'HTTP public (lecture seule)' : st.mode || '—') +
        (st.mode === 'push'
          ? ' · reçu il y a ' + (st.receivedAgoMs != null ? Math.round(st.receivedAgoMs / 1000) + ' s' : '—') + (st.pushedFrom ? ' depuis ' + esc(st.pushedFrom) : '')
          : ' · écoute UDP ' + esc(udp.listenPort) + ' (' + esc(udp.bound) + ') → ' + esc(udp.host) + ':' + esc(udp.serverPort)),
      '<b>Dernier paquet :</b> ' + (st.lastPacketAgoMs == null ? 'aucun' : (st.lastPacketAgoMs / 1000).toFixed(1) + ' s'),
      '<b>Résumé HTTP :</b> ' + (st.lastHttpAgoMs == null ? 'non configuré' : (st.lastHttpAgoMs / 1000).toFixed(1) + ' s'),
      st.mode === 'http-remote'
        ? '<b>Source :</b> ' + esc(st.sourceUrl || '—') + ' · relu il y a ' + (st.lastOkAgoMs != null ? Math.round(st.lastOkAgoMs / 1000) + ' s' : '—')
        : '<b>Protocole :</b> ACSP v' + esc(d.server.protocolVersion == null ? '?' : d.server.protocolVersion)
    ];
    if (d.referenceLapMs) lines.push('<b>Écarts :</b> estimés sur un tour de référence de ' + (d.referenceLapMs / 1000).toFixed(3) + ' s');
    if (st.error) lines.push('<b>Erreur :</b> ' + esc(st.error));
    $('diag').innerHTML = lines.join('<br>');
  }

  var lastSnapshotAt = 0;
  var activeSource = new URLSearchParams(location.search).get('source') || '';
  function streamUrl() {
    return '/api/live/stream' + (activeSource ? '?source=' + encodeURIComponent(activeSource) : '');
  }
  function statusUrl() {
    return '/api/live/status' + (activeSource ? '?source=' + encodeURIComponent(activeSource) : '');
  }
  function renderSources(cfg) {
    var local = (cfg && cfg.localSources) || [];
    var remote = (cfg && cfg.httpSources) || [];
    var sel = $('sourceSelect');
    if (local.length < 2 && !remote.length) { sel.style.display = 'none'; return; }
    var rows = [{id:'',name:'Source automatique'}].concat(local).concat(remote.map(function(s){return {id:String(s.index),name:isAdmin?s.name+' · '+s.url.replace(/^https?:\/\//,''):s.name};}));
    sel.innerHTML=rows.map(function(s){return '<option value="'+esc(s.id)+'"'+(s.id===activeSource?' selected':'')+'>'+esc(s.name)+'</option>';}).join('');
    sel.style.display = '';
  }
  // --- historique persistant -------------------------------------------------
  var viewingHistory = false;
  function fmtWhen(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
  }
  var historyOffset = 0, historyPageSize = 100, historyRequest = 0;
  function loadHistory() {
    var request = ++historyRequest;
    fetch('/api/live/sessions?limit=' + historyPageSize + '&offset=' + historyOffset, { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) { if (request === historyRequest) renderHistory(j); })
      .catch(function () { if (request !== historyRequest) return; $('history').innerHTML = '<div class="empty">Historique indisponible.</div>'; });
  }
  function renderHistory(j) {
    if (!j || !j.history) { $('history').innerHTML = '<div class="empty">Historique non actif sur ce site.</div>'; return; }
    var list = j.sessions || [];
    if (!list.length) { $('history').innerHTML = '<div class="empty">Aucune séance sur cette page.</div>' + (historyOffset ? '<button type="button" class="hprev">← Plus récentes</button>' : ''); return; }
    var html = '<label for="historySelect">Séance archivée ou en cours</label> <select id="historySelect" style="max-width:100%;padding:8px"><option value="">— Choisir une séance —</option>';
    list.forEach(function (row) {
      var models = row.archive_models || (row.snapshot && row.snapshot.archiveModels) || (row.classification || []).map(function(c){return c.model;}).filter(Boolean);
      models = Array.from(new Set(models));
      var source = row.archive_source || (row.snapshot && row.snapshot.archiveSource);
      var sourceLabel = source === 'local1' ? 'CM1 · ' : source === 'local2' ? 'CM2 · ' : '';
      var label = fmtWhen(row.started_at) + ' · ' + sourceLabel + (row.server_name || 'Serveur inconnu') + ' · ' + (row.track || 'Circuit inconnu') + (row.track_config ? ' / ' + row.track_config : '') + ' · ' + (row.session_type || 'séance inconnue') + ' · ' + (models.length ? models.join(', ') : 'voitures non identifiées');
      html += '<option value="' + esc(row.id) + '">' + esc(label) + '</option>';
    });
    html += '</select> <button type="button" class="hopen" style="font:inherit;padding:8px;cursor:pointer">Ouvrir</button> <button type="button" class="hrefresh" style="font:inherit;padding:8px;cursor:pointer">Actualiser la liste</button><button type="button" class="hprev" ' + (historyOffset ? '' : 'disabled') + '>← Plus récentes</button> <button type="button" class="hnext" ' + (list.length < historyPageSize ? 'disabled' : '') + '>Plus anciennes →</button><p class="note admin-only">Une interruption peut laisser la fin d’une séance inconnue.</p>';
    $('history').innerHTML = html;
  }
  var duplicateCandidates=[];
  $('previewDuplicateArchives').addEventListener('click',function(){
    duplicateCandidates=[];var result=$('duplicateArchivesResult');result.textContent='Recherche…';
    window.gdspAuth.fetch('/api/live/duplicate-archives',{cache:'no-store'})
      .then(function(r){return r.json().then(function(j){if(!r.ok)throw Error(j.error||'Recherche impossible');return j;});})
      .then(function(j){duplicateCandidates=j.groups||[];var html='<p>'+Number(j.count||0)+' archive(s) proposée(s) à la suppression.</p>';
        if(duplicateCandidates.length){html+='<ul>'+duplicateCandidates.map(function(g){return '<li>'+esc(fmtWhen(g.started_at))+' · '+esc(g.source)+' · '+esc(g.server_name)+' · '+esc(g.track)+' / '+esc(g.track_config||'')+' · '+esc(g.session_type)+' : conserver ID '+esc(g.keep.id)+', supprimer ID '+g.remove.map(function(r){return esc(r.id);}).join(', ')+'</li>';}).join('')+'</ul><button type="button" id="deleteDuplicateArchives">Confirmer la suppression des doublons listés</button>';}
        result.innerHTML=html;
      }).catch(function(e){result.textContent=e.message;});
  });
  $('duplicateArchivesResult').addEventListener('click',function(e){
    if(!e.target.closest('#deleteDuplicateArchives') || !duplicateCandidates.length)return;
    if(!window.confirm('Sauvegarder les archives listées puis supprimer les doublons proposés ?'))return;
    var result=$('duplicateArchivesResult');result.textContent='Sauvegarde et suppression…';
    window.gdspAuth.fetch('/api/live/duplicate-archives',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({groups:duplicateCandidates})})
      .then(function(r){return r.json().then(function(j){if(!r.ok)throw Error(j.error||'Suppression impossible');return j;});})
      .then(function(j){duplicateCandidates=[];result.textContent=j.deleted+' archive(s) supprimée(s). Sauvegarde privée : '+j.backup;historyOffset=0;loadHistory();})
      .catch(function(e){duplicateCandidates=[];result.textContent=e.message+' Relance la recherche avant de réessayer.';});
  });
  var emptyCandidates=[];
  $('previewEmptyArchives').addEventListener('click',function(){
    emptyCandidates=[];var result=$('emptyArchivesResult');result.textContent='Recherche…';
    window.gdspAuth.fetch('/api/live/empty-archives',{cache:'no-store'})
      .then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||'Recherche impossible');return j;});})
      .then(function(j){
        emptyCandidates=j.items||[];
        var html='<p>'+j.count+' archive(s) sans tour détectée(s)'+(j.count>emptyCandidates.length?' ; les 500 premières sont proposées':'')+'.</p>';
        if(emptyCandidates.length){html+='<ul>'+emptyCandidates.map(function(row){return '<li>'+esc(fmtWhen(row.started_at))+' · '+esc(row.source||'source inconnue')+' · '+esc(row.server_name||'serveur inconnu')+' · '+esc(row.track||'circuit inconnu')+' · '+esc(row.session_type||'séance inconnue')+' (ID '+esc(row.id)+')</li>';}).join('')+'</ul><button type="button" id="deleteEmptyArchives">Confirmer la suppression des '+emptyCandidates.length+' archives listées</button>';}
        result.innerHTML=html;
      }).catch(function(e){result.textContent=e.message+' Connecte-toi comme administrateur sur la page Télémétrie, puis réessaie.';});
  });
  $('emptyArchivesResult').addEventListener('click',function(e){
    if(!e.target.closest('#deleteEmptyArchives') || !emptyCandidates.length)return;
    var btn=e.target;btn.disabled=true;
    window.gdspAuth.fetch('/api/live/empty-archives',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({items:emptyCandidates})})
      .then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||'Suppression impossible');return j;});})
      .then(function(j){emptyCandidates=[];$('emptyArchivesResult').textContent=j.deleted+' archive(s) supprimée(s). Sauvegarde privée : '+j.backup;historyOffset=0;loadHistory();})
      .catch(function(e){emptyCandidates=[];$('emptyArchivesResult').textContent=e.message+' Relance la recherche avant de réessayer.';});
  });
  function openHistory(id) {
    fetch('/api/live/sessions?id=' + encodeURIComponent(id), { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.session) throw new Error('séance inconnue');
        viewingHistory = true;
        sectorRows = []; sectorContext = '';
        var row = j.session;
        render(row.snapshot || {});
        $('historyBanner').style.display = '';
        $('historyBanner').innerHTML =
          '<b>Archives — séance du ' + esc(fmtWhen(row.started_at)) + '</b> · ' +
          esc(row.server_name || 'serveur inconnu') + ' · ' + esc(row.track || 'circuit inconnu') +
          ' <button id="backLive" style="font:inherit;padding:3px 10px;cursor:pointer;margin-left:10px">Retour au direct</button>';
        $('backLive').addEventListener('click', backToLive);
        try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
      })
      .catch(function (e) { $('historyBanner').style.display = ''; $('historyBanner').textContent = 'Séance introuvable (' + e.message + ').'; });
  }
  function backToLive() {
    viewingHistory = false;
    $('historyBanner').style.display = 'none';
    lastSnapshotAt = 0;
    sectorRows = [];
    sectorContext = '';
    sectorLastFetchAt = 0;
    fetchLiveJson(statusUrl()).then(render).catch(showLiveError);
  }
  $('history').addEventListener('click', function (e) {
    var btn = e.target.closest('button.hopen');
    if (btn) { var id = $('historySelect') && $('historySelect').value; if (id) openHistory(id); }
    if (e.target.closest('button.hrefresh')) loadHistory();
    if (e.target.closest('button.hprev') && historyOffset>0) { historyOffset=Math.max(0,historyOffset-historyPageSize); loadHistory(); }
    if (e.target.closest('button.hnext')) { historyOffset+=historyPageSize; loadHistory(); }
  });

  function showLiveError() {
    if (viewingHistory) return;
    $('stateText').textContent = 'Données indisponibles — nouvelle tentative en cours';
    $('bannerTitle').textContent = 'Le service de direct ne répond pas';
    $('bannerBody').textContent = 'Impossible de charger les données. Cela ne permet pas de savoir si une course est en cours. Réessayez avec le bouton ci-dessous.';
    $('banner').style.display = 'block';
    $('copyCmd').style.display = 'none';
  }
  function fetchLiveJson(url) {
    return fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok || !/json/i.test(r.headers.get('content-type') || '')) throw new Error('Service indisponible');
      return r.json();
    });
  }

  function connect() {
    if (socket) { try { socket.close(); } catch (e) {} }
    var es = new EventSource(streamUrl());
    socket = es;
    es.addEventListener('snapshot', function (ev) {
      if(socket!==es)return;
      lastSnapshotAt = Date.now();
      if (viewingHistory) return;   // les archives restent affichées tant qu'on les regarde
      try { render(JSON.parse(ev.data)); } catch (e) { console.error(e); }
    });
    es.addEventListener('log', function (ev) {
      if(socket!==es)return;
      // Les événements arrivent aussi par le flux : on les ajoute tout de suite
      // au fil pour un retour immédiat, sans attendre la photo suivante.
      if (!last || viewingHistory) return;
      try {
        var entry = JSON.parse(ev.data);
        last.events = [entry].concat(last.events || []).slice(0, 60);
        renderFeed(last);
      } catch (e) {}
    });
    es.addEventListener('error', function () {
      if(socket!==es)return;
      // Si le flux est coupé (proxy, onglet en veille), on basculera sur le
      // rafraîchissement périodique ci-dessous.
      if (!lastSnapshotAt) $('stateText').textContent = 'Connexion au flux…';
    });
  }
  // Filet de sécurité : si aucun événement SSE depuis 4 s (proxy qui bufferise,
  // onglet réveillé…), on rafraîchit par requête simple.
  setInterval(function () {
    if (viewingHistory) return;
    if (Date.now() - lastSnapshotAt < 4000) return;
    fetchLiveJson(statusUrl()).then(function (d) {
      lastSnapshotAt = Date.now();
      render(d);
    }).catch(showLiveError);
  }, 3000);

  $('reload').addEventListener('click', function () {
    if (viewingHistory) { loadHistory(); return; }
    fetchLiveJson(statusUrl()).then(render).catch(showLiveError);
    connect();
  });
  $('copyCmd').addEventListener('click', function () {
    var text = this.dataset.text || '';
    if (navigator.clipboard) navigator.clipboard.writeText(text);
    this.textContent = 'Copié !';
    var btn = this;
    setTimeout(function () { btn.textContent = 'Copier la config serveur'; }, 1600);
  });

  // Session admin : même cookie que le reste du site. Sans réponse, la page
  // garde l'affichage visiteur ; les routes d'administration restent protégées.
  if (window.gdspAuth) window.gdspAuth.session().then(function (s) {
    if (!s || s.authenticated !== true) return;
    isAdmin = true;
    document.body.classList.add('is-admin');
    if (siteConfig) renderSources(siteConfig);
    if (last) render(last);
  }).catch(function () {});
  fetch('/api/live/config').then(function (r) { return r.json(); }).then(function (c) {
    siteConfig = c;
    renderSources(c);
  }).catch(function () {});
  fetchLiveJson(statusUrl()).then(render).catch(showLiveError);
  connect();
  loadHistory();
  $('sourceSelect').addEventListener('change', function () {
    activeSource = this.value;
    var url = new URL(location.href);
    url.searchParams.set('source', activeSource);
    history.replaceState({}, '', url);
    lastSnapshotAt = 0; last = null; sectorContext = ''; sectorRows = []; viewingHistory = false;
    render({status:{status:'offline'},server:{},session:{},cars:[],events:[],updatedAt:new Date().toISOString()});
    var requested=activeSource;
    fetchLiveJson(statusUrl()).then(function(data){if(activeSource===requested)render(data);}).catch(function(){if(activeSource===requested)showLiveError();});
    connect();
  });
})();
