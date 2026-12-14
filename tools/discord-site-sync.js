'use strict';

const KIND_LABELS = Object.freeze({
  championship: 'Championnat', endurance: 'Endurance', cup: 'Cup', open: 'Open',
  fiesta: 'Fiesta', trackday: 'Trackday', archive: 'Archive'
});
const MARKER_PREFIX = 'gdsp-site-sync:';

function cleanText(value, max = 1000) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}
function slugChannelName(value) {
  return cleanText(value, 90).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90) || 'evenement';
}
function eventUrl(siteUrl, slug) {
  return `${String(siteUrl).replace(/\/+$/, '')}/evenements/${encodeURIComponent(slug)}`;
}
function calendarEntries(data = {}) {
  const items = Array.isArray(data.sessions) ? data.sessions : [];
  const custom = data.customCalendar && typeof data.customCalendar === 'object' ? data.customCalendar : {};
  const normalized = items.map(item => ({ date: item && (item.date || item.datetime), label: item && (item.name || item.title || item.track || item.circuit) }))
    .concat(Object.entries(custom).map(([date, value]) => ({ date, label: typeof value === 'string' ? value : value && (value.name || value.title || value.track || value.circuit) })));
  return normalized.filter(item => item.date).sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(0, 10);
}
function standingsRows(data = {}) {
  const possible = [data.standings, data.championship && data.championship.standings, data.results && data.results.standings];
  const rows = possible.find(Array.isArray) || [];
  return rows.slice(0, 15).map((row, index) => {
    if (Array.isArray(row)) return { position: index + 1, name: cleanText(row[0], 80), points: row[1] };
    return {
      position: row.position ?? row.rank ?? row.place ?? index + 1,
      name: cleanText(row.name || row.driver || row.pilot || row.username, 80),
      points: row.points ?? row.totalPoints ?? row.score
    };
  }).filter(row => row.name);
}
function infoEmbed(event, siteUrl) {
  const data = event.data || {};
  const info = data.eventInfo || {};
  const url = eventUrl(siteUrl, event.slug);
  const fields = [{ name: 'Type', value: KIND_LABELS[event.kind] || cleanText(event.kind, 80) || 'Événement', inline: true }];
  if (info.car) fields.push({ name: 'Voiture', value: cleanText(info.car, 200), inline: true });
  if (info.formatText) fields.push({ name: 'Format', value: cleanText(info.formatText, 1000), inline: false });
  const briefing = cleanText(info.briefing || info.description, 3000);
  const calendar = calendarEntries(data);
  const calendarText = calendar.length
    ? calendar.map(item => `• **${cleanText(item.date, 30)}**${item.label ? ` — ${cleanText(item.label, 100)}` : ''}`).join('\n').slice(0, 1000)
    : '';
  if (calendarText) fields.push({ name: 'Calendrier', value: calendarText, inline: false });
  return {
    color: 0xD9A441,
    title: cleanText(event.name, 256) || 'Événement GDSP',
    url,
    description: briefing || 'Retrouvez la présentation, le calendrier et les informations à jour sur le site GDSP.',
    fields,
    footer: { text: `${MARKER_PREFIX}${event.slug}:infos` }
  };
}
function standingsEmbed(event, siteUrl) {
  const rows = standingsRows(event.data || {});
  const description = rows.length
    ? rows.map(row => `**${row.position}.** ${row.name}${row.points !== undefined && row.points !== null ? ` — ${cleanText(row.points, 20)} pts` : ''}`).join('\n').slice(0, 4000)
    : 'Le classement détaillé est disponible sur la page de l’événement.';
  return {
    color: 0x4B78A8,
    title: `Classement — ${cleanText(event.name, 210)}`,
    url: eventUrl(siteUrl, event.slug),
    description,
    footer: { text: `${MARKER_PREFIX}${event.slug}:classement` }
  };
}

async function synchronizeGuild({ guild, events, siteUrl, botUserId }) {
  let created = 0;
  let updated = 0;
  for (const event of events) {
    if (!event || !/^[a-z0-9][a-z0-9-]{1,60}$/.test(String(event.slug || ''))) continue;
    const categoryName = `🏁 ${slugChannelName(event.slug)}`.slice(0, 100);
    let category = guild.channels.cache.find(channel => channel.type === 4 && channel.name === categoryName);
    if (!category) {
      category = await guild.channels.create({ name: categoryName, type: 4, reason: 'Synchronisation GDSP depuis le site' });
      created += 1;
    }
    for (const spec of [
      { name: 'infos', label: 'infos', embed: infoEmbed(event, siteUrl) },
      { name: 'classement', label: 'classement', embed: standingsEmbed(event, siteUrl) }
    ]) {
      let channel = guild.channels.cache.find(item => item.type === 0 && item.parentId === category.id && item.name === spec.name);
      if (!channel) {
        channel = await guild.channels.create({
          name: spec.name,
          type: 0,
          parent: category.id,
          topic: `${eventUrl(siteUrl, event.slug)} · ${MARKER_PREFIX}${event.slug}:${spec.label}`,
          reason: 'Synchronisation GDSP depuis le site'
        });
        created += 1;
      } else {
        const nextTopic = `${eventUrl(siteUrl, event.slug)} · ${MARKER_PREFIX}${event.slug}:${spec.label}`.slice(0, 1024);
        if (channel.topic !== nextTopic) await channel.setTopic(nextTopic, 'Mise à jour depuis le site GDSP');
      }
      const marker = `${MARKER_PREFIX}${event.slug}:${spec.label}`;
      const existing = (await channel.messages.fetch({ limit: 50 })).find(message => message.author.id === botUserId &&
        message.embeds.some(item => item.footer && item.footer.text === marker));
      if (existing) {
        await existing.edit({ embeds: [spec.embed] });
        updated += 1;
      } else {
        await channel.send({ embeds: [spec.embed] });
        created += 1;
      }
    }
  }
  return { created, updated, events: events.length };
}

module.exports = { KIND_LABELS, MARKER_PREFIX, cleanText, slugChannelName, eventUrl, calendarEntries, standingsRows, infoEmbed, standingsEmbed, synchronizeGuild };
