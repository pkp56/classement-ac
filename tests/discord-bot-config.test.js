'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DEFAULT_CONFIG, normalizeConfig, getGuildConfig, saveGuildConfig, resetGuildConfig } = require('../tools/discord-bot-config');
const { filterEvents, infoEmbed, standingsEmbed } = require('../tools/discord-site-sync');

const sampleEvents = [
  { slug: 'championnat-2026', kind: 'championship' },
  { slug: 'open-2026', kind: 'open' },
  { slug: 'archived', kind: 'archive' }
];

test('Discord configuration defaults and rejects unsupported values', () => {
  assert.deepEqual(normalizeConfig({}), DEFAULT_CONFIG);
  assert.equal(normalizeConfig({ kind: 'bad', theme: 'unknown', layout: 'unknown' }).kind, 'all');
  assert.equal(normalizeConfig({ content: { car: false } }).content.car, false);
  assert.equal(normalizeConfig({ content: { car: 'false' } }).content.car, true);
});

test('configuration is saved per guild and reset to defaults', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdsp-discord-config-'));
  const file = path.join(dir, 'config.json');
  try {
    assert.deepEqual(getGuildConfig('guild-a', file), DEFAULT_CONFIG);
    saveGuildConfig('guild-a', { kind: 'open', theme: 'bleu', content: { car: false } }, file);
    saveGuildConfig('guild-b', { kind: 'archive' }, file);
    assert.equal(getGuildConfig('guild-a', file).kind, 'open');
    assert.equal(getGuildConfig('guild-a', file).content.car, false);
    assert.equal(getGuildConfig('guild-b', file).kind, 'archive');
    assert.equal(resetGuildConfig('guild-a', file).kind, 'all');
    assert.equal(getGuildConfig('guild-b', file).kind, 'archive');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('event filter selects only the chosen site event kind', () => {
  assert.deepEqual(filterEvents(sampleEvents, { kind: 'open' }).map(event => event.slug), ['open-2026']);
  assert.deepEqual(filterEvents(sampleEvents).map(event => event.slug), sampleEvents.map(event => event.slug));
});

test('content, color and layout settings affect the embeds', () => {
  const event = {
    slug: 'championnat-2026', name: 'Championnat 2026', kind: 'championship',
    data: { eventInfo: { briefing: 'Briefing privé', car: 'Lola T290', formatText: 'Deux courses' }, standings: [{ name: 'Pilote A', points: 12 }] }
  };
  const settings = { content: { briefing: false, car: false, format: false, calendar: false }, theme: 'violet', layout: 'compact' };
  const info = infoEmbed(event, 'https://example.test', settings);
  assert.equal(info.color, 0x8B5CF6);
  assert.doesNotMatch(info.description, /Briefing privé/);
  assert.ok(info.fields.every(field => !/Lola|Deux courses/.test(field.value)));
  const standings = standingsEmbed(event, 'https://example.test', { content: { standings: false } });
  assert.match(standings.description, /désactivé/);
});
