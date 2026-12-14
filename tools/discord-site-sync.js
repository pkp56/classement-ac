'use strict';

const { normalizeConfig } = require('./discord-bot-config');
const { decodeDataUrl } = require('./discord-site-cards');

const KIND_LABELS = Object.freeze({
  championship: 'Championnat', endurance: 'Endurance', cup: 'Cup', open: 'Open',
  fiesta: 'Fiesta', trackday: 'Trackday', archive: 'Archive'
});
const THEME_COLORS = Object.freeze({ gdsp: 0xD9A441, bleu: 0x4B78A8, violet: 0x8B5CF6, vert: 0x2E9D69 });
const MARKER_PREFIX = 'gdsp-site-sync:';
const GLOBAL_CHANNEL_NAME = 'classement-global';

function cleanText(value, max = 1000) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}
function slugChannelName(value) {
  return cleanText(value, 90).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90) || 'evenement';
}
function safeFilename(value, max = 100) {
  return cleanText(value, 240).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, max) || 'gdsp-image.png';
}
function eventUrl(siteUrl, slug) {
  return `${String(siteUrl).replace(/\/+$/, '')}/evenements/${encodeURIComponent(slug)}`;
}
function eventOccurredDate(event = {}) {
  const direct = String(event.event_date || event.eventDate || '').slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(direct)) return direct;
  const sessionDates = (Array.isArray(event.data?.sessions) ? event.data.sessions : [])
    .map(session => String(session?.date || '').slice(0, 10)).filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
  if (sessionDates.length) return sessionDates[sessionDates.length - 1];
  const calendarDates = Object.keys(event.data?.customCalendar && typeof event.data.customCalendar === 'object' ? event.data.customCalendar : {})
    .filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
  return calendarDates.at(-1) || '';
}
function archiveYear(event) {
  return eventOccurredDate(event).slice(0, 4) || 'Sans-date';
}
function sortArchivedEvents(events) {
  return (Array.isArray(events) ? events : []).slice().sort((a, b) => {
    const da = eventOccurredDate(a), db = eventOccurredDate(b);
    if (!da && db) return 1;
    if (da && !db) return -1;
    return da.localeCompare(db) || String(a.name || '').localeCompare(String(b.name || ''), 'fr');
  });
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
function infoEmbed(event, siteUrl, rawConfig = {}, options = {}) {
  const config = normalizeConfig(rawConfig);
  const data = event.data || {};
  const info = data.eventInfo || {};
  const url = eventUrl(siteUrl, event.slug);
  const fields = [{ name: 'Type', value: KIND_LABELS[event.kind] || cleanText(event.kind, 80) || 'Événement', inline: true }];
  if (config.content.car && info.car) fields.push({ name: 'Voiture', value: cleanText(info.car, 200), inline: true });
  if (config.content.format && info.formatText) fields.push({ name: 'Format', value: cleanText(info.formatText, 1000), inline: false });
  const briefing = config.content.briefing ? cleanText(info.briefing || info.description, config.layout === 'compact' ? 650 : 3000) : '';
  const calendar = config.content.calendar ? calendarEntries(data) : [];
  const calendarText = calendar.length
    ? calendar.map(item => `• **${cleanText(item.date, 30)}**${item.label ? ` — ${cleanText(item.label, 100)}` : ''}`).join('\n').slice(0, 1000)
    : '';
  if (config.layout === 'compact') {
    const details = fields.map(field => `**${field.name} :** ${field.value}`).join(' · ').slice(0, 1000);
    fields.length = 0;
    if (details) fields.push({ name: 'En bref', value: details, inline: false });
  }
  if (calendarText) fields.push({ name: 'Calendrier', value: calendarText, inline: false });
  const embed = {
    color: THEME_COLORS[config.theme],
    title: `${options.date ? `${options.date} · ` : ''}${cleanText(event.name, options.date ? 230 : 256) || 'Événement GDSP'}`,
    url,
    description: briefing || 'Retrouvez les informations à jour sur la page de cet événement.',
    fields,
    footer: { text: `${MARKER_PREFIX}${event.slug}:infos` }
  };
  if (options.posterFilename) embed.image = { url: `attachment://${options.posterFilename}` };
  return embed;
}
function standingsEmbed(event, siteUrl, rawConfig = {}) {
  const config = normalizeConfig(rawConfig);
  const rows = config.content.standings ? standingsRows(event.data || {}) : [];
  const description = !config.content.standings
    ? 'L’affichage du classement est désactivé. Modifie ce réglage avec `/site-config contenu`.'
    : rows.length
      ? rows.slice(0, config.layout === 'compact' ? 5 : 15)
        .map(row => `**${row.position}.** ${row.name}${row.points !== undefined && row.points !== null ? ` — ${cleanText(row.points, 20)} pts` : ''}`).join('\n').slice(0, 4000)
      : 'Le classement détaillé est disponible sur la page de l’événement.';
  return {
    color: THEME_COLORS[config.theme],
    title: `Classement — ${cleanText(event.name, 210)}`,
    url: eventUrl(siteUrl, event.slug),
    description,
    footer: { text: `${MARKER_PREFIX}${event.slug}:classement` }
  };
}
function imageEmbed(title, filename, marker, color = 0xD9A441) {
  return {
    color,
    title: cleanText(title, 256) || 'Fiche GDSP',
    image: { url: `attachment://${filename}` },
    footer: { text: marker }
  };
}
async function posterBuffer(poster, siteUrl) {
  const decoded = decodeDataUrl(poster);
  if (decoded) {
    const ext = decoded.mimeType === 'image/jpeg' ? 'jpg' : decoded.mimeType.split('/')[1];
    return { buffer: decoded.buffer, filename: `affiche.${ext}` };
  }
  if (typeof poster !== 'string' || !poster.trim()) return null;
  try {
    const target = new URL(poster, siteUrl);
    if (target.origin !== new URL(siteUrl).origin || !/^https?:$/.test(target.protocol)) return null;
    const response = await fetch(target, { signal: AbortSignal.timeout(10000), redirect: 'error' });
    const mimeType = String(response.headers.get('content-type') || '').split(';')[0].toLowerCase();
    if (!response.ok || !/^image\/(png|jpeg|webp|gif)$/.test(mimeType)) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > 8 * 1024 * 1024) return null;
    const ext = mimeType === 'image/jpeg' ? 'jpg' : mimeType.split('/')[1];
    return { buffer, filename: `affiche.${ext}` };
  } catch (_) {
    return null;
  }
}
function filterEvents(events, rawConfig = {}) {
  const config = normalizeConfig(rawConfig);
  return (Array.isArray(events) ? events : []).filter(event => event && /^[a-z0-9][a-z0-9-]{1,60}$/.test(String(event.slug || '')) &&
    (config.kind === 'all' || event.kind === config.kind));
}
function groupArchivedEvents(events) {
  const groups = new Map();
  for (const event of sortArchivedEvents(events)) {
    const year = archiveYear(event);
    if (!groups.has(year)) groups.set(year, []);
    groups.get(year).push(event);
  }
  return [...groups.entries()].map(([year, items]) => ({ year, events: items }));
}

async function findOwnedMessage(channel, botUserId, predicate) {
  const messages = await channel.messages.fetch({ limit: 100 });
  return messages.find(message => message.author.id === botUserId && predicate(message)) || null;
}
async function upsertEmbed(channel, embed, botUserId, poster = null, marker = null) {
  const expectedMarker = marker || (embed.footer && embed.footer.text);
  const previous = await findOwnedMessage(channel, botUserId, message =>
    message.embeds.some(item => item.footer && item.footer.text === expectedMarker));
  const files = poster ? [{ attachment: poster.buffer, name: poster.filename }] : [];
  const payload = { embeds: [embed], files };
  if (previous) {
    payload.attachments = [];
    return previous.edit(payload);
  }
  return channel.send(payload);
}
async function upsertImage(channel, card, event, botUserId, dateLabel = '', color = THEME_COLORS.gdsp) {
  const filename = safeFilename(`${event.slug}-${card.filename}`);
  const marker = `${MARKER_PREFIX}${event.slug}:card:${card.key}`;
  const embed = imageEmbed(`${dateLabel ? `${dateLabel} · ` : ''}${event.name} — ${card.title}`, filename, marker, color);
  const previous = await findOwnedMessage(channel, botUserId, message =>
    message.embeds.some(item => item.footer && item.footer.text === marker));
  const file = { attachment: card.buffer, name: filename };
  if (previous) return previous.edit({ embeds: [embed], files: [file], attachments: [] });
  return channel.send({ embeds: [embed], files: [file] });
}
function eventCategoryName(event) {
  if (event.kind === 'archive') return `📚 Archives ${archiveYear(event)}`.slice(0, 100);
  return `🏁 ${slugChannelName(event.slug)}`.slice(0, 100);
}
async function getOrCreateCategory(guild, name) {
  let category = guild.channels.cache.find(channel => channel.type === 4 && channel.name === name);
  if (!category) category = await guild.channels.create({ name, type: 4, reason: 'Organisation des événements GDSP depuis le site' });
  return category;
}
async function getOrCreateTextChannel(guild, category, name, topic, reason) {
  let channel = guild.channels.cache.find(item => item.type === 0 && item.parentId === category.id && item.name === name);
  if (!channel && name === 'info') {
    channel = guild.channels.cache.find(item => item.type === 0 && item.parentId === category.id && item.name === 'infos');
    if (channel) await channel.setName('info', 'Harmonisation des salons GDSP');
  }
  if (!channel) channel = await guild.channels.create({ name, type: 0, parent: category.id, topic: String(topic || '').slice(0, 1024), reason });
  else if (channel.topic !== String(topic || '').slice(0, 1024)) await channel.setTopic(String(topic || '').slice(0, 1024), 'Mise à jour GDSP');
  return channel;
}
async function ensureEventChannels(guild, event, siteUrl) {
  const category = await getOrCreateCategory(guild, eventCategoryName(event));
  const topic = eventUrl(siteUrl, event.slug);
  const infoChannel = await getOrCreateTextChannel(guild, category, 'info', `${topic} · Présentation & affiche`, 'Informations événement GDSP');
  const rankingChannel = await getOrCreateTextChannel(guild, category, 'classement', `${topic} · Résultats et fiches PNG`, 'Résultats événement GDSP');
  return { infoChannel, rankingChannel };
}
async function ensureArchiveYearChannels(guild, year, siteUrl) {
  const category = await getOrCreateCategory(guild, `📚 Archives ${year}`.slice(0, 100));
  return {
    infoChannel: await getOrCreateTextChannel(guild, category, 'info', `${siteUrl}/evenements/ · Événements archivés ${year}`, 'Index des événements archivés GDSP'),
    rankingChannel: await getOrCreateTextChannel(guild, category, 'classement', `${siteUrl}/evenements/ · Fiches PNG archivées ${year}`, 'Classements archivés GDSP')
  };
}
async function attachPoster(channel, event, siteUrl, config, botUserId, poster) {
  const date = eventOccurredDate(event);
  const filename = poster ? safeFilename(`${event.slug}-affiche.${poster.filename.split('.').pop()}`) : null;
  const embed = infoEmbed(event, siteUrl, config, { date, posterFilename: filename });
  const attachment = poster ? { buffer: poster.buffer, filename } : null;
  if (attachment && attachment.filename !== poster.filename) attachment.filename = filename;
  return upsertEmbed(channel, embed, botUserId, attachment, `${MARKER_PREFIX}${event.slug}:infos`);
}

async function synchronizeGuild({ guild, events, siteUrl, botUserId, config: rawConfig = {}, renderedBySlug = {} }) {
  const config = normalizeConfig(rawConfig);
  const selected = filterEvents(events, config);
  const active = selected.filter(event => event.kind !== 'archive');
  const archivedGroups = groupArchivedEvents(selected.filter(event => event.kind === 'archive'));
  let created = 0;
  let updated = 0;
  let cardsPosted = 0;
  const warnings = [];

  for (const event of active) {
    const channels = await ensureEventChannels(guild, event, siteUrl);
    const rendered = renderedBySlug[event.slug] || {};
    const poster = await posterBuffer(rendered.poster || event.data?.posterImage || event.points_config?.posterImage, siteUrl);
    const oldInfo = await findOwnedMessage(channels.infoChannel, botUserId, message => message.embeds.some(embed => embed.footer?.text === `${MARKER_PREFIX}${event.slug}:infos`));
    await attachPoster(channels.infoChannel, event, siteUrl, config, botUserId, poster);
    if (oldInfo) updated += 1; else created += 1;
    const cards = (Array.isArray(rendered.cards) ? rendered.cards : []).filter(card => config.content.standings || !String(card.key).startsWith('ranking-'));
    if (!cards.length) warnings.push(`${event.name} : aucune fiche de résultat PNG disponible.`);
    for (const card of cards) {
      const previous = await findOwnedMessage(channels.rankingChannel, botUserId, message => message.embeds.some(embed => embed.footer?.text === `${MARKER_PREFIX}${event.slug}:card:${card.key}`));
      await upsertImage(channels.rankingChannel, card, event, botUserId, eventOccurredDate(event), THEME_COLORS[config.theme]);
      if (previous) updated += 1; else created += 1;
      cardsPosted += 1;
    }
  }

  for (const group of archivedGroups) {
    const channels = await ensureArchiveYearChannels(guild, group.year, siteUrl);
    for (const event of group.events) {
      const rendered = renderedBySlug[event.slug] || {};
      const poster = await posterBuffer(rendered.poster || event.data?.posterImage || event.points_config?.posterImage, siteUrl);
      const oldInfo = await findOwnedMessage(channels.infoChannel, botUserId, message => message.embeds.some(embed => embed.footer?.text === `${MARKER_PREFIX}${event.slug}:infos`));
      await attachPoster(channels.infoChannel, event, siteUrl, config, botUserId, poster);
      if (oldInfo) updated += 1; else created += 1;
      const cards = (Array.isArray(rendered.cards) ? rendered.cards : []).filter(card => config.content.standings || !String(card.key).startsWith('ranking-'));
      if (!cards.length) warnings.push(`${event.name} : aucune fiche de résultat PNG disponible.`);
      for (const card of cards) {
        const previous = await findOwnedMessage(channels.rankingChannel, botUserId, message => message.embeds.some(embed => embed.footer?.text === `${MARKER_PREFIX}${event.slug}:card:${card.key}`));
        await upsertImage(channels.rankingChannel, card, event, botUserId, eventOccurredDate(event), THEME_COLORS[config.theme]);
        if (previous) updated += 1; else created += 1;
        cardsPosted += 1;
      }
    }
  }
  return { created, updated, events: selected.length, archives: archivedGroups.length, cardsPosted, warnings };
}

async function ensureGlobalChannel(guild, siteUrl) {
  let channel = guild.channels.cache.find(item => item.type === 0 && item.name === GLOBAL_CHANNEL_NAME && !item.parentId);
  if (!channel) channel = await guild.channels.create({ name: GLOBAL_CHANNEL_NAME, type: 0, topic: `${siteUrl}/ · Fiches historiques du classement Global`, reason: 'Historique Global GDSP' });
  return channel;
}
async function publishGlobalSnapshot({ guild, siteUrl, botUserId, card, weekKey }) {
  if (!card || !card.buffer) throw new Error('La fiche PNG du classement Global est indisponible.');
  const channel = await ensureGlobalChannel(guild, siteUrl);
  const marker = `${MARKER_PREFIX}global:${weekKey}`;
  const existing = await findOwnedMessage(channel, botUserId, message => message.embeds.some(embed => embed.footer?.text === marker));
  if (existing) return { channel, message: existing, alreadyPublished: true };
  const filename = safeFilename(`gdsp-global-${weekKey}.png`);
  const embed = imageEmbed(`Classement GLOBAL · semaine du ${weekKey}`, filename, marker, THEME_COLORS.gdsp);
  const message = await channel.send({
    content: `Fiche hebdomadaire du classement GLOBAL — ${weekKey}`,
    embeds: [embed],
    files: [{ attachment: card.buffer, name: filename }]
  });
  return { channel, message, alreadyPublished: false };
}

module.exports = {
  KIND_LABELS, THEME_COLORS, MARKER_PREFIX, GLOBAL_CHANNEL_NAME, cleanText, slugChannelName, safeFilename,
  eventUrl, eventOccurredDate, archiveYear, sortArchivedEvents, groupArchivedEvents, calendarEntries,
  standingsRows, infoEmbed, standingsEmbed, imageEmbed, posterBuffer, filterEvents, groupArchivedEvents,
  upsertEmbed, upsertImage, synchronizeGuild, ensureGlobalChannel, publishGlobalSnapshot
};
