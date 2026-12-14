'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_CONFIG = Object.freeze({
  kind: 'all',
  content: Object.freeze({ briefing: true, car: true, format: true, calendar: true, standings: true }),
  theme: 'gdsp',
  layout: 'detaille'
});
const VALID_KINDS = Object.freeze(['all', 'championship', 'endurance', 'cup', 'open', 'fiesta', 'trackday', 'archive']);
const VALID_THEMES = Object.freeze(['gdsp', 'bleu', 'violet', 'vert']);
const VALID_LAYOUTS = Object.freeze(['detaille', 'compact']);

function normalizeConfig(raw = {}) {
  const content = raw.content && typeof raw.content === 'object' ? raw.content : {};
  return {
    kind: VALID_KINDS.includes(raw.kind) ? raw.kind : DEFAULT_CONFIG.kind,
    content: {
      briefing: typeof content.briefing === 'boolean' ? content.briefing : true,
      car: typeof content.car === 'boolean' ? content.car : true,
      format: typeof content.format === 'boolean' ? content.format : true,
      calendar: typeof content.calendar === 'boolean' ? content.calendar : true,
      standings: typeof content.standings === 'boolean' ? content.standings : true
    },
    theme: VALID_THEMES.includes(raw.theme) ? raw.theme : DEFAULT_CONFIG.theme,
    layout: VALID_LAYOUTS.includes(raw.layout) ? raw.layout : DEFAULT_CONFIG.layout
  };
}

function configFilePath(root = path.resolve(__dirname, '..')) {
  return path.join(root, 'data', 'discord-bot-settings.json');
}
function readAll(filePath = configFilePath()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && parsed.guilds && typeof parsed.guilds === 'object' ? parsed.guilds : {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error(`Impossible de lire les réglages Discord (${error.message}).`);
  }
}
function getGuildConfig(guildId, filePath = configFilePath()) {
  const all = readAll(filePath);
  return normalizeConfig(all[String(guildId)] || {});
}
function saveGuildConfig(guildId, config, filePath = configFilePath()) {
  const all = readAll(filePath);
  all[String(guildId)] = normalizeConfig(config);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ version: 1, guilds: all }, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, filePath);
  return all[String(guildId)];
}
function resetGuildConfig(guildId, filePath = configFilePath()) {
  return saveGuildConfig(guildId, DEFAULT_CONFIG, filePath);
}

module.exports = { DEFAULT_CONFIG, VALID_KINDS, VALID_THEMES, VALID_LAYOUTS, normalizeConfig, configFilePath, getGuildConfig, saveGuildConfig, resetGuildConfig };
