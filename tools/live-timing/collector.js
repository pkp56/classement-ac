'use strict';
/*
 * Collecteur "live timing" pour un serveur Assetto Corsa dédié.
 *
 * Il se comporte comme un plugin ACSP : il écoute en UDP les événements envoyés
 * par acServer (connexions, tours bouclés, positions temps réel, chat...) et
 * reconstruit un classement en direct, exposé en JSON + SSE par app.js.
 *
 * Configuration serveur (server_cfg.ini) :
 *   [SERVER]
 *   UDP_PLUGIN_ADDRESS    = 127.0.0.1:12000   ; notre port d'écoute
 *   UDP_PLUGIN_LOCAL_PORT = 12001             ; port d'écoute d'acServer
 *
 * Variables d'environnement lues par app.js :
 *   LIVE_TIMING_ENABLED     1 pour activer (défaut 1)
 *   AC_HOST                 127.0.0.1 (IP du serveur AC, même machine en général)
 *   AC_PLUGIN_PORT          12001 (UDP_PLUGIN_LOCAL_PORT)
 *   AC_LISTEN_PORT          12000 (port UDP_PLUGIN_ADDRESS)
 *   AC_HTTP_URL             http://127.0.0.1:8081 (facultatif : résumé /INFO)
 *   AC_REALTIME_MS          500 (fréquence des positions)
 *   AC_SERVER_LABEL         nom affiché si acServer ne le fournit pas
 */

const crypto = require('crypto');
const dgram = require('dgram');
const http = require('http');
const https = require('https');
const { EventEmitter } = require('events');
const { parsePacket, encode, SESSION_TYPE } = require('./acsp');
const {loadPitGeometry, updatePit} = require('./pit-detection');
const { readSavedTimes, writeSavedTimes } = require('./saved-times');

const STALE_AFTER_MS = 8000;      // plus de paquet depuis 8 s → liaison perdue
// Une voiture en piste envoie sa position en continu : au-delà de ce silence, on
// redemande au serveur si elle est toujours occupée.
const SILENT_CAR_MS = 15000;
// La version reçue juste après notre démarrage n'annonce pas un redémarrage du serveur.
const STARTUP_GRACE_MS = 5000;
// Écart toléré entre deux débuts de séance pour reconnaître la même séance.
const SAME_SESSION_MS = 10000;
const RESUMED_FIELDS = ['laps', 'lastLapMs', 'lastLapCuts', 'bestLapMs', 'totalMs', 'topSpeedKmh', 'pitStops'];
// Sans réponse à autant de relances (une par battement), la place suivante n'existe pas.
const SCAN_RETRIES = 2;
const MAX_EVENTS = 60;
const MAX_COLLISIONS = 30;

function fmtMs(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const total = Math.round(ms);
  const m = Math.floor(total / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const millis = total % 1000;
  const ss = String(s).padStart(2, '0');
  const mmm = String(millis).padStart(3, '0');
  return m > 0 ? `${m}:${ss}.${mmm}` : `${s}.${mmm}`;
}

/**
 * Construit le classement (partie pure, testable).
 *
 * L'ACSP ne transmet pas les écarts officiels : on les estime à partir de la
 * progression (tours + position normalisée) et du meilleur tour de référence.
 * C'est la méthode utilisée par la plupart des outils (stracker, ptracker).
 */
function computeStandings(state, now = Date.now()) {
  const cars = [...state.cars.values()];
  const connected = cars.filter(c => c.connected);
  const referenceLapMs = connected.reduce(
    (best, c) => (c.bestLapMs && c.bestLapMs < best ? c.bestLapMs : best),
    Infinity
  );
  const ref = Number.isFinite(referenceLapMs) ? referenceLapMs : null;
  const leadProgress = connected.reduce(
    (max, c) => Math.max(max, c.laps + (c.spline || 0)),
    0
  );

  const rows = cars.map(c => {
    const progress = c.laps + (c.spline || 0);
    const estGapMs = ref && c.connected ? Math.round((leadProgress - progress) * ref) : null;
    const speedKmh = c.speedKmh;
    return {
      carId: c.carId,
      name: c.name || `Voiture #${c.carId}`,
      driverIdentified: !!String(c.name || '').trim(),
      team: c.team || '',
      model: c.model || '',
      skin: c.skin || '',
      connected: c.connected,
      laps: c.laps || 0,
      spline: Number((c.spline || 0).toFixed(4)),
      progress: Number(progress.toFixed(4)),
      lastLapMs: c.lastLapMs || null,
      lastLap: fmtMs(c.lastLapMs),
      bestLapMs: c.bestLapMs || null,
      bestLap: fmtMs(c.bestLapMs),
      lastLapCuts: c.lastLapCuts || 0,
      bestLapCuts: c.bestLapCuts || 0,
      totalMs: c.totalMs || 0,
      gear: c.gear ?? null,
      rpm: c.rpm ?? null,
      speedKmh: speedKmh != null ? Math.round(speedKmh) : null,
      topSpeedKmh: Number.isFinite(c.topSpeedKmh) ? Math.round(c.topSpeedKmh) : null,
      worldPosition: c.connected && c.pos && c.lastUpdateAt && now-c.lastUpdateAt<5000 && [c.pos.x,c.pos.z].every(Number.isFinite) ? {x:c.pos.x,z:c.pos.z} : null,
      inPit: !!c.inPit && !!c.lastUpdateAt && now-c.lastUpdateAt<5000,
      pitState: c.lastUpdateAt && now-c.lastUpdateAt<5000 ? (c.pitState || 'unknown') : 'unknown',
      pitStops: c.pitTrackingAvailable ? (c.pitStops || 0) : null,
      gapMs: estGapMs,
      gap: estGapMs == null ? '' : estGapMs === 0 ? 'leader' : '+' + fmtMs(estGapMs),
      gapEstimated: true,
      lastSeenMs: c.lastUpdateAt ? Math.max(0, now - c.lastUpdateAt) : null,
      currentLapMs: c.lapStartedAt && c.connected ? Math.max(0, now - c.lapStartedAt) : null
    };
  });

  rows.sort((a, b) => {
    if (a.connected !== b.connected) return a.connected ? -1 : 1;
    if (b.progress !== a.progress) return b.progress - a.progress;
    return (a.bestLapMs || Infinity) - (b.bestLapMs || Infinity);
  });

  let leaderGapMs = 0;
  rows.forEach((row, i) => {
    row.position = i + 1;
    if (i === 0) {
      row.intervalMs = null;
      row.interval = row.gap;
      return;
    }
    const ahead = rows[i - 1];
    row.intervalMs = row.gapMs != null && ahead.gapMs != null ? Math.max(0, row.gapMs - ahead.gapMs) : null;
    row.interval = row.intervalMs == null ? '' : '+' + fmtMs(row.intervalMs);
    if (row.gapMs != null) leaderGapMs = Math.max(leaderGapMs, row.gapMs);
  });

  const bestLaps = rows
    .filter(r => r.bestLapMs)
    .sort((a, b) => a.bestLapMs - b.bestLapMs)
    .map((r, i) => ({ rank: i + 1, name: r.name, team: r.team, bestLap: r.bestLap, bestLapMs: r.bestLapMs, laps: r.laps }));

  return { rows, bestLaps, referenceLapMs: ref };
}

class LiveTimingCollector extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = {
      host: options.host || process.env.AC_HOST || '127.0.0.1',
      pluginPort: Number(options.pluginPort || process.env.AC_PLUGIN_PORT || 12001),
      listenPort: Number(options.listenPort || process.env.AC_LISTEN_PORT || 12000),
      realtimeMs: Number(options.realtimeMs || process.env.AC_REALTIME_MS || 500),
      httpUrl: String(options.httpUrl != null ? options.httpUrl : (process.env.AC_HTTP_URL || '')).replace(/\/+$/, ''),
      label: options.label || process.env.AC_SERVER_LABEL || 'Serveur Assetto Corsa',
      // Serveur distant : seuls les paquets venant de cette adresse sont lus.
      allowFrom: options.allowFrom || null,
      // Fichier où garder les temps quand le site redémarre (facultatif).
      savedTimesFile: options.savedTimesFile || null,
      autoStart: options.autoStart !== false
    };
    this.socket = null;
    this.timers = [];
    this.startedAt = null;
    this.lastPacketAt = null;
    this.lastHttpAt = null;
    this.httpInfo = null;
    this.httpError = null;
    this.error = null;
    this.sendError = null;
    this.ignoredFrom = null;
    this.bindState = 'idle';
    this.pitGeometry = null;
    this.pitGeometryKey = null;
    this.reset();
    this.pendingTimes = this.options.savedTimesFile ? readSavedTimes(this.options.savedTimesFile) : null;
    this.timesOnDisk = !!this.pendingTimes; // à remplacer si le circuit a changé entre-temps
    if (this.options.autoStart) this.start();
  }

  reset() {
    this.savedTimes = new Map();
    this.resumeCars = new Map();
    this.timesModels = null;    // voitures du serveur quand ces temps ont été faits
    this.serverModels = null;   // voitures du serveur en ce moment, une fois lues
    this.carScan = null;
    this.driverSerial = 0;
    this.lapEpoch = 0;
    this.sessionObservedLaps = 0;
    this.serverRestarted = false;
    this.state = {
      protocolVersion: null,
      serverName: null,
      track: null,
      trackConfig: null,
      weather: null,
      ambientTemp: null,
      roadTemp: null,
      session: null,
      sessionStartedAt: null,
      sessionElapsedMs: null,
      cars: new Map(),
      events: [],
      collisions: [],
      packetCount: 0,
      packetTypes: {}
    };
  }

  loadPitForTrack(track, layout) {
    const key=JSON.stringify([track,layout||'']);
    if(this.pitGeometryKey===key)return;
    this.pitGeometryKey=key; this.pitGeometry=null;
    const contentRoots=require('../lib/content-roots'),roots=contentRoots.trackContentRoots();
    if(!roots.length)return;
    loadPitGeometry(roots,track,layout||'',contentRoots.modStorageRoots()).then(geometry=>{
      if(this.pitGeometryKey===key)this.pitGeometry=geometry;
    }).catch(()=>{});
  }

  log(kind, text, extra = {}) {
    const entry = { at: new Date().toISOString(), kind, text, ...extra };
    this.state.events.unshift(entry);
    if (this.state.events.length > MAX_EVENTS) this.state.events.length = MAX_EVENTS;
    this.emit('event', entry);
    return entry;
  }

  car(carId) {
    let c = this.state.cars.get(carId);
    if (!c) {
      c = {
        carId, name: null, team: null, model: null, skin: null, guid: null,
        connected: false, instance: ++this.driverSerial,
        spline: 0, laps: 0, lastLapMs: null, lastLapCuts: 0,
        bestLapMs: null, bestLapCuts: 0, totalMs: 0,
        pos: null, gear: null, rpm: null, speedKmh: null,
        inPit: false, slowSince: null, pitStops: 0, pitTrackingAvailable: false,
        lapStartedAt: null, lastUpdateAt: null, infoRequestedAt: 0
      };
      this.state.cars.set(carId, c);
    }
    return c;
  }

  resultKey(car) {
    if(!car || !car.model || !car.name) return null;
    // Jamais fusionner deux noms identiques sans identité stable.
    return JSON.stringify([car.guid ? 'guid:'+car.guid : 'instance:'+car.instance,car.model]);
  }

  rememberLap(car, lapTimeMs, cuts, lapCount) {
    if(!Number.isFinite(lapTimeMs)||lapTimeMs<=0)return;
    const key=this.resultKey(car);if(!key)return;
    let row=this.savedTimes.get(key);
    if(!row){row={name:car.name,team:car.team||'',model:car.model,laps:0,totalLapMs:0,lastLapMs:null,bestLapMs:null,topSpeedKmh:null,pitStops:car.pitTrackingAvailable ? (car.pitStops||0) : null,identityUncertain:!car.guid,lastToken:null};this.savedTimes.set(key,row);}
    const token=Number.isFinite(lapCount) ? [this.lapEpoch,car.instance,lapCount,lapTimeMs].join(':') : null;
    if(token && token===row.lastToken)return;
    row.lastToken=token;row.name=car.name;row.team=car.team||row.team;row.laps++;
    row.totalLapMs+=lapTimeMs;row.lastLapMs=lapTimeMs;row.lastLapCuts=cuts||0;
    if(!cuts && lapTimeMs>0 && (!row.bestLapMs||lapTimeMs<row.bestLapMs))row.bestLapMs=lapTimeMs;
    if(Number.isFinite(car.topSpeedKmh))row.topSpeedKmh=Math.max(row.topSpeedKmh||0,car.topSpeedKmh);
    return true;
  }

  /** Temps relus au démarrage : repris dès que le serveur confirme le même circuit. */
  restoreTimes(data) {
    if (!data) return;
    this.pendingTimes = data;
    if (this.state.session) this.applyPendingTimes();
  }

  applyPendingTimes() {
    const data = this.pendingTimes, state = this.state;
    this.pendingTimes = null;
    if (!data || data.track !== state.track || (data.trackConfig || '') !== (state.trackConfig || '')) return;
    const restored = data.times.map(([key, row]) => {
      // Sans identifiant Steam, « instance:3 » désignerait une autre voiture après redémarrage.
      const [id, model] = JSON.parse(key);
      return [id.startsWith('instance:') ? JSON.stringify(['instance:avant-' + crypto.randomUUID(), model]) : key, { ...row, lastToken: null }];
    });
    this.savedTimes = new Map([...restored, ...this.savedTimes]);
    this.timesModels = Array.isArray(data.models) ? data.models : null;
    // Même séance encore en cours : les pilotes en piste retrouvent aussi leur ligne.
    if (data.sessionIndex === state.session.index && Math.abs(data.sessionStartedAt - state.sessionStartedAt) < SAME_SESSION_MS) {
      this.resumeCars = new Map(data.cars.map(c => [JSON.stringify([c.guid, c.model]), c]));
    }
    this.checkModels();
  }

  /** Lit les voitures du serveur, place après place : chaque réponse demande la suivante. */
  startCarScan() {
    this.serverModels = null;
    this.carScan = { next: 0, models: new Set(), silent: 0 };
    this.send(encode.getCarInfo(0));
  }

  advanceCarScan(carId, model) {
    const scan = this.carScan;
    if (!scan || carId !== scan.next) return;
    if (model) scan.models.add(model);
    scan.next++; scan.silent = 0;
    if (scan.next > 255) this.finishCarScan(); else this.send(encode.getCarInfo(scan.next));
  }

  continueCarScan() {
    const scan = this.carScan;
    if (!scan) return;
    if (scan.silent++ < SCAN_RETRIES || !scan.models.size) this.send(encode.getCarInfo(scan.next));
    else this.finishCarScan();
  }

  finishCarScan() {
    this.serverModels = [...this.carScan.models].sort();
    this.carScan = null;
    this.checkModels();
  }

  /** Les temps ne valent que pour les mêmes voitures : sinon ils sont effacés. */
  checkModels() {
    const now = this.serverModels, before = this.timesModels;
    if (!now) return;
    if (before) {
      if (JSON.stringify(before) !== JSON.stringify(now)) { this.savedTimes.clear(); this.resumeCars.clear(); }
    } else {
      // Liste d'avant inconnue (archive) : garder les voitures encore présentes.
      for (const [key, row] of this.savedTimes) if (!now.includes(row.model)) this.savedTimes.delete(key);
    }
    this.timesModels = now;
    this.saveTimes();
  }

  /** Rend ses temps de la séance à un pilote reconnu après un redémarrage du site. */
  resumeCar(car) {
    const key = JSON.stringify([car.guid, car.model]), saved = this.resumeCars.get(key);
    if (!car.guid || !saved) return;
    this.resumeCars.delete(key);
    if (!car.lastLapMs) for (const field of RESUMED_FIELDS) if (saved[field] != null) car[field] = saved[field];
  }

  saveTimes() {
    const file = this.options.savedTimesFile, state = this.state;
    if (!file || !state.session || !state.track) return;
    if (!this.savedTimes.size && !this.timesOnDisk) return;
    this.timesOnDisk = true;
    writeSavedTimes(file, {
      track: state.track, trackConfig: state.trackConfig,
      sessionIndex: state.session.index, sessionStartedAt: state.sessionStartedAt,
      models: this.timesModels,
      times: [...this.savedTimes],
      cars: [...state.cars.values()].filter(c => c.connected && c.guid && c.lastLapMs)
        .map(c => Object.fromEntries(['guid', 'model', ...RESUMED_FIELDS].map(f => [f, c[f] ?? null])))
    });
  }

  storedResults() {
    const active=new Set();for(const car of this.state.cars.values())if(car.connected){const key=this.resultKey(car);if(key)active.add(key);if(car.model)active.add(JSON.stringify(['instance:'+car.instance,car.model]));}
    return [...this.savedTimes.entries()].map(([key,row])=>({
      name:row.name,team:row.team,model:row.model,laps:row.laps,averageLapMs:row.laps ? Math.round(row.totalLapMs / row.laps) : null,lastLapMs:row.lastLapMs,lastLap:fmtMs(row.lastLapMs),
      bestLapMs:row.bestLapMs,bestLap:fmtMs(row.bestLapMs),lastLapCuts:row.lastLapCuts||0,pitStops:row.pitStops,topSpeedKmh:row.topSpeedKmh==null?null:Math.round(row.topSpeedKmh),
      identityUncertain:row.identityUncertain,connected:active.has(key)
    })).sort((a,b)=>(a.bestLapMs||Infinity)-(b.bestLapMs||Infinity)||a.name.localeCompare(b.name));
  }

  start() {
    if (this.socket) return this;
    this.startedAt = Date.now();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.socket = socket;
    socket.on('error', err => {
      this.error = err.message;
      this.bindState = 'error';
      this.log('error', 'Erreur UDP : ' + err.message);
      try { socket.close(); } catch (e) { /* déjà fermé */ }
      this.socket = null;
    });
    socket.on('message', (buf, rinfo) => this.handleDatagram(buf, rinfo));
    socket.bind(this.options.listenPort, '0.0.0.0', () => {
      this.bindState = 'listening';
      this.log('info', `Écoute ACSP sur UDP ${this.options.listenPort} (émission vers ${this.options.host}:${this.options.pluginPort})`);
      this.emit('status', this.statusSnapshot());
      this.requestSessionInfo();
      this.send(Buffer.from([0x38])); // demande la version du protocole
    });
    // Sonde régulièrement la session, y compris quand aucun pilote ne roule.
    this.timers.push(setInterval(() => this.heartbeat(), 5000));
    if (this.options.httpUrl) {
      this.pollHttp();
      this.timers.push(setInterval(() => this.pollHttp(), 3000));
    }
    return this;
  }

  stop() {
    this.timers.forEach(t => clearInterval(t));
    this.timers = [];
    if (this.socket) {
      try { this.socket.close(); } catch (e) { /* ignore */ }
      this.socket = null;
    }
  }

  heartbeat() {
    // Une session vide peut rester silencieuse plus de 8 s. Une sonde toutes
    // les 5 s maintient l'état live tant que le serveur répond, sans masquer
    // une véritable interruption (le statut dépend toujours des paquets reçus).
    this.requestSessionInfo();
    this.continueCarScan();
    // Un départ peut nous échapper (serveur coupé, paquet perdu) : la réponse
    // CAR_INFO dit si la place est encore occupée.
    const now = Date.now();
    for (const car of this.state.cars.values()) {
      if (car.connected && now - (car.lastUpdateAt || 0) > SILENT_CAR_MS) this.requestCarInfo(car.carId);
    }
  }

  send(buf) {
    if (!this.socket) return false;
    try {
      // Avec un rappel, une coupure réseau passagère ne ferme pas l'écoute.
      this.socket.send(buf, 0, buf.length, this.options.pluginPort, this.options.host, err => {
        this.sendError = err ? 'Envoi UDP impossible : ' + err.message : null;
      });
      return true;
    } catch (e) {
      this.log('error', 'Envoi UDP impossible : ' + e.message);
      return false;
    }
  }

  requestSessionInfo() { return this.send(encode.getSessionInfo(-1)); }

  requestCarInfo(carId) {
    const car = this.state.cars.get(carId);
    const now = Date.now();
    if (car && now - (car.infoRequestedAt || 0) < 3000) return;
    if (car) car.infoRequestedAt = now;
    this.send(encode.getCarInfo(carId));
  }

  handleDatagram(buf, rinfo) {
    if (this.options.allowFrom && (!rinfo || rinfo.address !== this.options.allowFrom)) {
      this.ignoredFrom = { address: rinfo && rinfo.address || '?', at: Date.now() };
      return;
    }
    let packet;
    try {
      packet = parsePacket(buf);
    } catch (err) {
      this.log('error', `Paquet ACSP illisible (${buf.length} o) : ${err.message}`);
      return;
    }
    this.lastPacketAt = Date.now();
    this.error = null;
    this.state.packetCount += 1;
    this.state.packetTypes[packet.typeName] = (this.state.packetTypes[packet.typeName] || 0) + 1;
    this.apply(packet, rinfo);
    this.emit('packet', packet);
  }

  apply(packet, rinfo) {
    const { typeName, payload } = packet;
    const state = this.state;
    switch (typeName) {
      case 'version': {
        state.protocolVersion = payload.protocolVersion;
        // acServer envoie sa version en démarrant. S'il a été coupé, il n'a pas
        // annoncé le départ des pilotes : leurs places sont vidées à la séance
        // qui suit, une fois la précédente archivée.
        if (!this.startedAt || Date.now() - this.startedAt > STARTUP_GRACE_MS) this.serverRestarted = true;
        this.log('info', `acServer connecté (protocole ACSP v${payload.protocolVersion})`);
        break;
      }
      case 'new_session':
      case 'session_info': {
        // Une nouvelle manche commence si l'index change, ou si le chrono de
        // session repart de zéro (même index relancé, LOOP_MODE par exemple).
        const previousIndex = state.session ? state.session.index : null;
        const previousElapsed = state.sessionElapsedMs;
        const restarted = previousElapsed != null && payload.elapsedMs + 2000 < previousElapsed;
        const trackChanged=!!(state.track && payload.track && (state.track!==payload.track || (state.trackConfig||'')!==(payload.trackConfig||'')));
        const changed = !state.session || previousIndex !== payload.sessionIndex || restarted || trackChanged || this.serverRestarted;
        if(changed && state.session) this.emit('beforeSessionChange',this.snapshot());
        if(changed) { this.lapEpoch++; this.sessionObservedLaps = 0; this.resumeCars.clear(); }
        if(this.serverRestarted) { state.cars.clear(); this.serverRestarted = false; }
        if(state.track && payload.track && (state.track!==payload.track || (state.trackConfig||'')!==(payload.trackConfig||''))) { this.savedTimes.clear(); this.timesModels = null; }
        state.sessionElapsedMs = payload.elapsedMs;
        state.serverName = payload.serverName || state.serverName;
        state.track = payload.track || state.track;
        state.trackConfig = payload.track ? (payload.trackConfig || null) : state.trackConfig;
        if(state.track) this.loadPitForTrack(state.track,state.trackConfig);
        state.weather = payload.weather || state.weather;
        state.ambientTemp = payload.ambientTemp;
        state.roadTemp = payload.roadTemp;
        state.session = {
          index: payload.sessionIndex,
          currentIndex: payload.currentSessionIndex,
          count: payload.sessionCount,
          type: SESSION_TYPE[payload.type] || 'session',
          name: payload.name || '',
          timeMinutes: payload.timeMinutes,
          laps: payload.laps,
          waitTimeMinutes: payload.waitTimeMinutes,
          elapsedMs: payload.elapsedMs
        };
        // Certains serveurs renvoient un elapsedMs constant dans SESSION_INFO.
        // Ne pas faire reculer le chronomètre à chaque réponse périodique.
        if (changed || !state.sessionStartedAt) state.sessionStartedAt = Date.now() - Math.max(0, payload.elapsedMs || 0);
        if (changed) {
          // Nouvelle session : remise à zéro des compteurs de la manche,
          // les identités des pilotes sont conservées.
          for (const car of state.cars.values()) {
            car.laps = 0; car.totalMs = 0; car.lastLapMs = null; car.lastLapCuts = 0;
            car.bestLapMs = null; car.bestLapCuts = 0; car.lapStartedAt = null;
            car.pitStops = 0; car.spline = 0; car.inPit=false; car.pitState='unknown'; car.pitCandidate=null; car.slowSince=null; car.pitLast=null; car.pitStopRecorded=false; car.pitTrackingAvailable=false;
          }
          this.log('session', `Session ${state.session.type} : ${state.session.name || state.track || ''}`);
        }
        if (this.pendingTimes) this.applyPendingTimes();
        if (changed) { this.saveTimes(); this.startCarScan(); }
        // Les positions temps réel n'arrivent que si on les demande.
        this.send(encode.setRealtimeInterval(this.options.realtimeMs));
        break;
      }
      case 'end_session': {
        this.log('session', 'Fin de session' + (payload.reportFile ? ` — ${payload.reportFile}` : ''));
        break;
      }
      case 'new_connection': {
        let car = this.car(payload.carId);
        if(!car.connected || (payload.driverGuid && car.guid && payload.driverGuid!==car.guid)){state.cars.delete(payload.carId);car=this.car(payload.carId);}
        car.connected = true;
        car.name = payload.driverName || car.name;
        car.guid = payload.driverGuid || car.guid;
        car.model = payload.model || car.model;
        car.skin = payload.skin || car.skin;
        car.lastUpdateAt = Date.now();
        this.log('driver', `${car.name || 'Pilote #' + payload.carId} rejoint le serveur`, { carId: payload.carId });
        this.requestCarInfo(payload.carId);
        break;
      }
      case 'closed_connection': {
        const car = this.car(payload.carId);
        if(payload.driverGuid && car.guid && payload.driverGuid!==car.guid) break;
        car.connected = false;
        if (payload.driverName) car.name = payload.driverName;
        this.log('driver', `${car.name || 'Pilote #' + payload.carId} quitte le serveur`, { carId: payload.carId });
        this.saveTimes();
        break;
      }
      case 'car_info': {
        let car = this.car(payload.carId);
        if(payload.isConnected && payload.driverGuid && car.guid && payload.driverGuid!==car.guid){state.cars.delete(payload.carId);car=this.car(payload.carId);}
        if (payload.driverName) car.name = payload.driverName;
        if (payload.team) car.team = payload.team;
        if (payload.model) car.model = payload.model;
        if (payload.skin) car.skin = payload.skin;
        if (payload.driverGuid) {
          // Promouvoir seulement la même instance continue ; ne pas fusionner
          // par nom ni écraser une éventuelle entrée connue précédemment.
          if(!car.guid && car.model){
            const from=JSON.stringify(['instance:'+car.instance,car.model]),to=JSON.stringify(['guid:'+payload.driverGuid,car.model]);
            const row=this.savedTimes.get(from);
            if(row&&!this.savedTimes.has(to)){this.savedTimes.delete(from);row.identityUncertain=false;this.savedTimes.set(to,row);}
          }
          car.guid = payload.driverGuid;
        }
        car.connected = payload.isConnected;
        if (car.connected) this.resumeCar(car);
        this.advanceCarScan(payload.carId, payload.model);
        break;
      }
      case 'client_loaded': {
        const car = this.car(payload.carId);
        car.lastUpdateAt = Date.now();
        if (!car.name) this.requestCarInfo(payload.carId);
        break;
      }
      case 'car_update': {
        const car = this.car(payload.carId);
        const previousSpline = car.spline;
        car.spline = Number.isFinite(payload.spline) ? payload.spline : car.spline;
        car.pos = payload.pos;
        car.gear = payload.gear;
        car.rpm = payload.engineRpm;
        const v = payload.velocity;
        car.speedKmh = v && [v.x,v.y,v.z].every(Number.isFinite) ? Math.hypot(v.x,v.y,v.z)*3.6 : null;
        if(Number.isFinite(car.speedKmh))car.topSpeedKmh=Math.max(car.topSpeedKmh||0,car.speedKmh);
        const existing=this.savedTimes.get(this.resultKey(car));if(existing&&Number.isFinite(car.topSpeedKmh))existing.topSpeedKmh=Math.max(existing.topSpeedKmh||0,car.topSpeedKmh);
        car.connected = true;
        car.lastUpdateAt = Date.now();
        car.pitTrackingAvailable = !!this.pitGeometry && !!car.pos && [car.pos.x,car.pos.y,car.pos.z,car.speedKmh].every(Number.isFinite);
        if (updatePit(car, this.pitGeometry, car.pos, car.speedKmh, Date.now())) {
          car.pitStops = (car.pitStops || 0) + 1;
          const stored=this.savedTimes.get(this.resultKey(car));if(stored)stored.pitStops=(stored.pitStops||0)+1;
          this.log('pit', `${car.name || 'Voiture #' + car.carId} arrêt probable aux stands`, { carId: car.carId });
        }
        if (previousSpline > 0.9 && car.spline < 0.1 && !car.lapStartedAt) car.lapStartedAt = Date.now();
        if (!car.name) this.requestCarInfo(payload.carId);
        break;
      }
      case 'lap_completed': {
        const now = Date.now();
        const author = this.car(payload.carId);
        const valid = !payload.cuts;
        author.lastLapMs = payload.lapTimeMs;
        author.lastLapCuts = payload.cuts || 0;
        author.totalMs = (author.totalMs || 0) + payload.lapTimeMs;
        author.lapStartedAt = now;
        if (valid && (!author.bestLapMs || payload.lapTimeMs < author.bestLapMs)) {
          author.bestLapMs = payload.lapTimeMs;
          author.bestLapCuts = 0;
        }
        for (const entry of payload.cars) {
          const car = this.car(entry.carId);
          const before = car.laps;
          car.laps = entry.laps;
          if (entry.carId === payload.carId) {
            car.laps = Math.max(entry.laps, before);
          }
          if (entry.completed) car.connected = true;
          if (!car.name) this.requestCarInfo(entry.carId);
        }
        if(this.rememberLap(author,payload.lapTimeMs,payload.cuts,payload.cars.find(e=>e.carId===payload.carId)?.laps))this.sessionObservedLaps++;
        this.saveTimes();
        this.log('lap', `${author.name || 'Voiture #' + payload.carId} — tour ${fmtMs(payload.lapTimeMs)}${payload.cuts ? ' (coupures)' : ''}`, { carId: payload.carId });
        break;
      }
      case 'chat': {
        const car = this.car(payload.carId);
        // Les messages CSP chiffrés commencent par "RP>" : on ne les affiche pas.
        if (!/^[A-Z]{2}>/.test(payload.message)) {
          this.log('chat', `${car.name || 'Serveur'} : ${payload.message}`.slice(0, 240));
        }
        break;
      }
      case 'client_event': {
        const c = payload;
        if (this.state.collisions.length >= MAX_COLLISIONS) this.state.collisions.shift();
        this.state.collisions.push({
          at: new Date().toISOString(),
          carId: c.carId,
          targetCarId: c.targetCarId ?? null,
          kind: c.kind,
          speedKmh: Math.round(c.speedKmh || 0)
        });
        break;
      }
      case 'error': {
        this.log('error', 'acServer : ' + payload.message);
        // Demander une place qui n'existe pas n'est pas une panne du serveur.
        if (!this.carScan) this.error = payload.message;
        break;
      }
      default:
        break;
    }
    void rinfo;
  }

  pollHttp() {
    const url = this.options.httpUrl;
    if (!url) return;
    let target;
    try { target = new URL(url + '/INFO'); } catch (e) { return; }
    const proto = target.protocol === 'https:' ? https : http;
    const req = proto.get(target, { timeout: 4000, headers: { Accept: 'application/json' } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) { this.httpError = 'HTTP ' + res.statusCode; return; }
        try {
          const info = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          this.httpInfo = info;
          this.httpError = null;
          this.lastHttpAt = Date.now();
          if (!this.state.serverName && info.name) this.state.serverName = String(info.name).replace(/\s*ℹ\d+$/, '');
          if (!this.state.track && info.track) this.state.track = info.track;
        } catch (e) {
          this.httpError = 'Réponse /INFO illisible';
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', err => { this.httpError = err.message; });
  }

  statusSnapshot() {
    const now = Date.now();
    const since = this.lastPacketAt ? now - this.lastPacketAt : null;
    const acspLive = since != null && since < STALE_AFTER_MS;
    let mode = 'offline';
    let status = 'waiting';
    if (acspLive) { mode = 'acsp'; status = 'live'; }
    else if (this.lastHttpAt && now - this.lastHttpAt < 10000) { mode = 'http'; status = 'http'; }
    return {
      status,
      mode,
      listening: !!this.socket,
      udp: { listenPort: this.options.listenPort, serverPort: this.options.pluginPort, host: this.options.host, bound: this.bindState },
      lastPacketAgoMs: since,
      lastHttpAgoMs: this.lastHttpAt ? now - this.lastHttpAt : null,
      error: this.error || this.sendError || this.httpError || null,
      startedAt: this.startedAt ? new Date(this.startedAt).toISOString() : null
    };
  }

  snapshot() {
    const now = Date.now();
    const status = this.statusSnapshot();
    const { rows, bestLaps, referenceLapMs } = computeStandings(this.state, now);
    const session = this.state.session || {};
    const remainingMs = (() => {
      if (!this.state.sessionStartedAt) return null;
      const totalMs = Number.isFinite(session.timeMinutes) ? session.timeMinutes * 60000 : null;
      if (!totalMs) return null;
      return Math.max(0, this.state.sessionStartedAt + totalMs - now);
    })();
    return {
      status,
      server: {
        name: this.state.serverName || (this.httpInfo && this.httpInfo.name) || this.options.label,
        track: this.state.track || (this.httpInfo && this.httpInfo.track) || null,
        trackConfig: this.state.trackConfig || null,
        pitGeometryAvailable: !!this.pitGeometry,
        weather: this.state.weather || null,
        ambientTemp: this.state.ambientTemp ?? null,
        roadTemp: this.state.roadTemp ?? null,
        protocolVersion: this.state.protocolVersion,
        httpClients: this.httpInfo ? this.httpInfo.clients ?? null : null,
        httpMaxClients: this.httpInfo ? this.httpInfo.maxclients ?? null : null,
        passwordProtected: this.httpInfo ? !!this.httpInfo.pass : null
      },
      session: {
        type: session.type || null,
        name: session.name || null,
        index: session.index ?? null,
        count: session.count ?? null,
        laps: session.laps || 0,
        timeMinutes: session.timeMinutes || 0,
        waitTimeMinutes: session.waitTimeMinutes || 0,
        elapsedMs: this.state.sessionStartedAt ? now - this.state.sessionStartedAt : null,
        remainingMs,
        remaining: remainingMs == null ? null : fmtMs(remainingMs),
        elapsed: this.state.sessionStartedAt ? fmtMs(now - this.state.sessionStartedAt) : null
      },
      cars: rows,
      storedTimes: this.storedResults(),
      sessionObservedLaps: this.sessionObservedLaps,
      bestLaps,
      referenceLapMs,
      events: this.state.events,
      collisions: this.state.collisions.slice(-10).reverse(),
      updatedAt: new Date(now).toISOString(),
      serverTimeMs: now
    };
  }

  command(name, args = {}) {
    switch (name) {
      case 'chat': return this.send(encode.broadcastChat(String(args.message || '').slice(0, 200)));
      case 'kick': return this.send(encode.kickUser(Number(args.carId)));
      case 'next-session': return this.send(encode.nextSession());
      case 'restart-session': return this.send(encode.restartSession());
      default: return false;
    }
  }
}

module.exports = { LiveTimingCollector, computeStandings, fmtMs, STALE_AFTER_MS };
