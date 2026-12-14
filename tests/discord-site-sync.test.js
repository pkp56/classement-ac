'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MARKER_PREFIX, slugChannelName, eventUrl, calendarEntries, standingsRows, infoEmbed, standingsEmbed
} = require('../tools/discord-site-sync');

const event = {
  slug: 'championnat-2026', name: 'Championnat GDSP 2026', kind: 'championship',
  data: {
    eventInfo: { car: 'Lola T290', briefing: 'Bienvenue sur la grille.', formatText: 'Qualifications puis course.' },
    customCalendar: { '2026-07-18': { track: 'Spa' }, '2026-03-05': 'Monza' },
    standings: [{ name: 'Pilote A', points: 42 }, { driver: 'Pilote B', totalPoints: 36 }]
  }
};

test('Discord category names are safe and slug-like', () => {
  assert.equal(slugChannelName('Été GDSP #1'), 'ete-gdsp-1');
  assert.equal(slugChannelName(''), 'evenement');
});

test('event link uses encoded slug and configured site origin', () => {
  assert.equal(eventUrl('https://example.test/', 'cup-2026'), 'https://example.test/evenements/cup-2026');
  assert.equal(eventUrl('https://example.test', 'un slug'), 'https://example.test/evenements/un%20slug');
});

test('calendar and standings adapt site data into concise entries', () => {
  assert.deepEqual(calendarEntries(event.data).map(item => item.date), ['2026-03-05', '2026-07-18']);
  assert.deepEqual(standingsRows(event.data), [
    { position: 1, name: 'Pilote A', points: 42 },
    { position: 2, name: 'Pilote B', points: 36 }
  ]);
});

test('embeds include event details, link, standings and stable update markers', () => {
  const info = infoEmbed(event, 'https://example.test');
  assert.equal(info.url, 'https://example.test/evenements/championnat-2026');
  assert.match(info.description, /Bienvenue/);
  assert.ok(info.fields.some(field => field.name === 'Voiture' && field.value === 'Lola T290'));
  assert.equal(info.footer.text, `${MARKER_PREFIX}championnat-2026:infos`);

  const ranking = standingsEmbed(event, 'https://example.test');
  assert.match(ranking.description, /Pilote A.*42 pts/);
  assert.equal(ranking.footer.text, `${MARKER_PREFIX}championnat-2026:classement`);
});

test('missing standings fall back to a link instead of inventing data', () => {
  const embed = standingsEmbed({ ...event, data: {} }, 'https://example.test');
  assert.match(embed.description, /disponible sur la page/);
});
