'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { encode, REQUEST } = require('../tools/live-timing/acsp');
const { Race2Length } = require('../tools/live-timing/race2-length');

test('SET_SESSION_INFO suit le format Kunos (index, nom, type, tours, durée, attente)', () => {
  const b = encode.setSessionInfo({ index: 2, name: 'Course', type: 3, laps: 0, timeSeconds: 1500, waitSeconds: 60 });
  assert.equal(b[0], REQUEST.SET_SESSION_INFO);
  assert.equal(b[0], 205);
  assert.equal(b[1], 2);
  assert.equal(b[2], 6);
  assert.equal(b.readUInt32LE(3), 'C'.codePointAt(0));
  const tail = b.subarray(3 + 6 * 4);
  assert.equal(tail[0], 3);
  assert.equal(tail.readUInt32LE(1), 0);
  assert.equal(tail.readUInt32LE(5), 1500);
  assert.equal(tail.readUInt32LE(9), 60);
  assert.equal(b.length, 3 + 24 + 13);
  assert.throws(() => encode.setSessionInfo({ index: 300, type: 3 }), /invalide/);
});

function fakeCollector() {
  const c = new EventEmitter();
  c.sent = [];
  c.state = { session: null };
  c.send = buf => { c.sent.push(buf); return true; };
  c.session = (type, extra = {}) => {
    const payload = { sessionIndex: type === 3 ? 2 : type - 1, currentSessionIndex: type === 3 ? 2 : type - 1, type, name: type === 3 ? 'Course' : 'Séance', timeMinutes: 15, laps: 0, waitTimeMinutes: 1, ...extra };
    c.state.session = { type: type === 3 ? 'race' : 'practice' };
    c.emit('packet', { typeName: 'new_session', payload });
  };
  c.end = () => c.emit('packet', { typeName: 'end_session', payload: {} });
  return c;
}
const timeOf = buf => buf.readUInt32LE(buf.length - 8);

test('course 1 finie : format course 2 envoyé ; course 2 finie : format d’origine remis', () => {
  const c = fakeCollector();
  const r = new Race2Length(c);
  r.configure({ mode: 'time', value: 25 });
  c.session(1); c.end();
  c.session(2); c.end();
  assert.equal(c.sent.length, 0);
  c.session(3);
  c.end();
  assert.equal(c.sent.length, 1);
  assert.equal(timeOf(c.sent[0]), 25 * 60);
  c.session(3, { timeMinutes: 25 });
  assert.equal(r.state().race.timeMinutes, 15);
  c.end();
  assert.equal(c.sent.length, 2);
  assert.equal(timeOf(c.sent[1]), 15 * 60);
  assert.equal(r.state().applied, false);
});

test('sans course inversée, une nouvelle séance remet le format d’origine', () => {
  const c = fakeCollector();
  const r = new Race2Length(c);
  r.configure({ mode: 'laps', value: 12 });
  c.session(3); c.end();
  assert.equal(c.sent[0].readUInt32LE(c.sent[0].length - 12), 12);
  c.session(1);
  assert.equal(c.sent.length, 2);
  assert.equal(timeOf(c.sent[1]), 15 * 60);
  assert.equal(r.state().applied, false);
});

test('désactivé : rien n’est envoyé ; format invalide refusé', () => {
  const c = fakeCollector();
  const r = new Race2Length(c);
  c.session(3); c.end(); c.session(3); c.end();
  assert.equal(c.sent.length, 0);
  assert.throws(() => r.configure({ mode: 'time', value: 0 }), /invalide/);
  assert.throws(() => r.configure({ mode: 'heures', value: 2 }), /invalide/);
});
