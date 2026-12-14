'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MARKER_PREFIX, slugChannelName, eventUrl, calendarEntries, standingsRows, infoEmbed, standingsEmbed,
  eventOccurredDate, archiveYear, groupArchivedEvents, imageEmbed, posterBuffer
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

test('archive events group by year and sort chronologically', () => {
  const grouped = groupArchivedEvents([
    { slug: 'late', name: 'Fin 2026', kind: 'archive', event_date: '2026-11-10' },
    { slug: 'old', name: 'Début 2025', kind: 'archive', data: { sessions: [{ date: '2025-02-03T18:00:00Z' }] } },
    { slug: 'early', name: 'Début 2026', kind: 'archive', event_date: '2026-01-08' },
    { slug: 'no-date', name: 'Sans date', kind: 'archive' }
  ]);
  assert.deepEqual(grouped.map(group => group.year), ['2025', '2026', 'Sans-date']);
  assert.deepEqual(grouped[1].events.map(item => item.slug), ['early', 'late']);
  assert.equal(eventOccurredDate(grouped[0].events[0]), '2025-02-03');
  assert.equal(archiveYear(grouped[2].events[0]), 'Sans-date');
});

test('PNG embed displays an attached image, not a site link', () => {
  const embed = imageEmbed('Course 1', 'event-course.png', 'sync-marker');
  assert.deepEqual(embed.image, { url: 'attachment://event-course.png' });
  assert.equal(embed.footer.text, 'sync-marker');
});

test('site poster data URLs are converted to image attachments', async () => {
  const poster = await posterBuffer('data:image/png;base64,aGVsbG8=', 'https://example.test');
  assert.equal(poster.filename, 'affiche.png');
  assert.equal(poster.buffer.toString(), 'hello');
  assert.equal(await posterBuffer('https://other.example/poster.png', 'https://example.test'), null);
});
