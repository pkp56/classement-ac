'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { latestSundayKey, isSundayBeforeNoon } = require('../tools/discord-weekly-schedule');

test('Global schedule is due at noon Sunday in the configured timezone', () => {
  assert.equal(isSundayBeforeNoon(new Date('2026-12-20T10:59:00Z'), 'Europe/Amsterdam'), true);
  assert.equal(latestSundayKey(new Date('2026-12-20T10:59:00Z'), 'Europe/Amsterdam'), null);
  assert.equal(latestSundayKey(new Date('2026-12-20T11:00:00Z'), 'Europe/Amsterdam'), '2026-12-20');
});

test('missed Sunday resolves to the latest Sunday, including daylight-saving time', () => {
  assert.equal(latestSundayKey(new Date('2026-06-17T08:00:00Z'), 'Europe/Amsterdam'), '2026-06-14');
  assert.equal(latestSundayKey(new Date('2026-12-21T09:00:00Z'), 'Europe/Amsterdam'), '2026-12-20');
});
