'use strict';
// PROTOTYPE à valider en jeu : deux courses de durées différentes SANS
// redémarrer le serveur. AC n'a qu'une section [RACE] ; avec
// REVERSED_GRID_RACE_POSITIONS il relance cette même séance avec la grille
// inversée, à la même durée. Le protocole plugin UDP permet de changer la
// durée ou les tours d'une séance pendant que le serveur tourne
// (ACSP_SET_SESSION_INFO). À la fin de la course 1, on passe donc la séance
// de course au format de la course 2 ; à la fin de la course 2 (ou dès
// qu'une autre séance commence), on remet le format d'origine.
// Rien ne garantit qu'acServer applique le changement à la course inversée :
// tester d'abord sur CM2 en format court.
const { encode } = require('./acsp');

const TYPE_RACE = 3;

function checkFormat(format) {
  if (!format) return null;
  const mode = format.mode === 'laps' ? 'laps' : format.mode === 'time' ? 'time' : null;
  const value = Number(format.value);
  if (!mode || !Number.isInteger(value) || value <= 0 || (mode === 'laps' ? value > 1000 : value > 1440)) throw new Error('Format de la course 2 invalide : minutes (1 à 1440) ou tours (1 à 1000)');
  return { mode, value };
}

class Race2Length {
  constructor(collector, { log = () => {} } = {}) {
    this.collector = collector;
    this.log = log;
    this.format = null;
    this.race = null;       // dernière séance de course vue (format d'origine)
    this.ended = 0;         // courses terminées depuis la dernière séance non-course
    this.applied = false;   // format de la course 2 actuellement envoyé
    this.last = null;       // dernière action, pour l'écran admin
    this.onPacket = packet => { try { this.handle(packet); } catch (e) { this.note('erreur', e.message); } };
    collector.on('packet', this.onPacket);
  }

  configure(format) {
    this.format = checkFormat(format);
    if (!this.format && this.applied) this.restore('désactivé');
    this.note(this.format ? 'activé' : 'désactivé', this.format ? this.describe(this.format) : '');
    return this.state();
  }

  /** Serveur relancé : oublier la course précédente, sans rien lui envoyer. */
  reset() { this.race = null; this.ended = 0; this.applied = false; }

  describe(f) { return f.mode === 'laps' ? f.value + ' tours' : f.value + ' min'; }

  note(action, detail) {
    this.last = { at: new Date().toISOString(), action, detail };
    this.log(action + (detail ? ' : ' + detail : ''));
  }

  state() {
    return {
      enabled: !!this.format,
      format: this.format,
      race: this.race && { index: this.race.index, name: this.race.name, timeMinutes: this.race.timeMinutes, laps: this.race.laps },
      racesEnded: this.ended,
      applied: this.applied,
      last: this.last
    };
  }

  send(info) {
    const ok = this.collector.send(encode.setSessionInfo(info));
    if (ok === false) throw new Error('Envoi UDP impossible : serveur non connecté');
  }

  apply() {
    if (!this.format || !this.race) return;
    const f = this.format;
    this.send({
      index: this.race.index, name: this.race.name, type: TYPE_RACE,
      laps: f.mode === 'laps' ? f.value : 0,
      timeSeconds: f.mode === 'time' ? f.value * 60 : 0,
      waitSeconds: this.race.waitTimeMinutes * 60
    });
    this.applied = true;
    this.note('course 2 réglée', this.describe(f));
  }

  restore(reason) {
    if (!this.race || !this.applied) return;
    this.send({
      index: this.race.index, name: this.race.name, type: TYPE_RACE,
      laps: this.race.laps, timeSeconds: this.race.timeMinutes * 60, waitSeconds: this.race.waitTimeMinutes * 60
    });
    this.applied = false;
    this.note('format d’origine remis', reason);
  }

  handle(packet) {
    const { typeName, payload } = packet;
    if (typeName === 'new_session' || typeName === 'session_info') {
      if (payload.sessionIndex !== payload.currentSessionIndex) return;
      if (payload.type === TYPE_RACE) {
        // On ne mémorise le format d'origine que lorsqu'il n'a pas été changé par nous.
        if (!this.applied) this.race = { index: payload.sessionIndex, name: payload.name || '', timeMinutes: payload.timeMinutes, laps: payload.laps, waitTimeMinutes: payload.waitTimeMinutes };
      } else if (typeName === 'new_session') {
        if (this.applied) this.restore('nouvelle séance ' + payload.type);
        this.ended = 0;
      }
      return;
    }
    if (typeName === 'end_session') {
      if (!this.race) return;
      const current = this.collector.state && this.collector.state.session;
      if (current && current.type !== 'race') return;
      this.ended++;
      if (!this.format) return;
      if (this.ended === 1) this.apply();
      else if (this.applied) { this.restore('fin de la course 2'); this.ended = 0; }
    }
  }

  close() { this.collector.off('packet', this.onPacket); }
}

module.exports = { Race2Length, checkFormat };
