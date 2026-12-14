'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Client, GatewayIntentBits, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { synchronizeGuild, KIND_LABELS, filterEvents, ensureGlobalChannel, publishGlobalSnapshot } = require('./discord-site-sync');
const { getGuildConfig, saveGuildConfig, resetGuildConfig } = require('./discord-bot-config');
const { SiteCardRenderer } = require('./discord-site-cards');
const { latestSundayKey, isSundayBeforeNoon, zonedParts } = require('./discord-weekly-schedule');

const token = String(process.env.DISCORD_BOT_TOKEN || '').trim();
const guildId = String(process.env.DISCORD_GUILD_ID || '').trim();
const siteUrl = String(process.env.DISCORD_SITE_URL || process.env.PUBLIC_SITE_URL || '').trim().replace(/\/+$/, '');
const timezone = String(process.env.DISCORD_TIMEZONE || 'Europe/Amsterdam').trim();
const scheduleStatePath = path.join(__dirname, '..', 'data', 'discord-global-schedule.json');
if (!token || !guildId || !siteUrl) {
  console.error('Configuration manquante : renseigne DISCORD_BOT_TOKEN, DISCORD_GUILD_ID et DISCORD_SITE_URL (ou PUBLIC_SITE_URL).');
  process.exit(1);
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const command = new SlashCommandBuilder()
  .setName('site-sync')
  .setDescription('Crée ou met à jour les salons GDSP avec les informations du site')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
  .setDMPermission(false);
const kindChoices = [
  ['all', 'Tous les événements'], ['championship', 'Championnats'], ['endurance', 'Endurance'],
  ['cup', 'Cup'], ['open', 'Open'], ['fiesta', 'Fiesta'], ['trackday', 'Trackday'], ['archive', 'Archives']
];
const themeChoices = [['gdsp', 'Or GDSP'], ['bleu', 'Bleu'], ['violet', 'Violet'], ['vert', 'Vert']];
const layoutChoices = [['detaille', 'Détaillée'], ['compact', 'Compacte']];

const configCommand = new SlashCommandBuilder()
  .setName('site-config')
  .setDescription('Configure les événements et la présentation des salons GDSP')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
  .setDMPermission(false)
  .addSubcommand(sub => sub.setName('afficher').setDescription('Affiche les réglages actuels'))
  .addSubcommand(sub => sub.setName('evenements').setDescription('Choisit les événements à synchroniser')
    .addStringOption(option => option.setName('type').setDescription('Type d’événement à inclure')
      .setRequired(true).addChoices(...kindChoices.map(([value, name]) => ({ name, value }))))
  )
  .addSubcommand(sub => sub.setName('contenu').setDescription('Choisit les informations affichées')
    .addBooleanOption(option => option.setName('briefing').setDescription('Afficher la présentation / le briefing'))
    .addBooleanOption(option => option.setName('voiture').setDescription('Afficher la voiture'))
    .addBooleanOption(option => option.setName('format').setDescription('Afficher le format de course'))
    .addBooleanOption(option => option.setName('calendrier').setDescription('Afficher le calendrier'))
    .addBooleanOption(option => option.setName('classement').setDescription('Afficher les lignes de classement'))
  )
  .addSubcommand(sub => sub.setName('style').setDescription('Choisit les couleurs et la densité des fiches')
    .addStringOption(option => option.setName('couleur').setDescription('Couleur des fiches')
      .addChoices(...themeChoices.map(([value, name]) => ({ name, value }))))
    .addStringOption(option => option.setName('mise-en-page').setDescription('Niveau de détail')
      .addChoices(...layoutChoices.map(([value, name]) => ({ name, value }))))
  )
  .addSubcommand(sub => sub.setName('reinitialiser').setDescription('Rétablit les réglages par défaut'));

async function registerCommands(guild) {
  const definitions = [command, configCommand];
  const existing = await guild.commands.fetch();
  for (const definition of definitions) {
    const current = existing.find(item => item.name === definition.name);
    if (current) await current.edit(definition.toJSON());
    else await guild.commands.create(definition.toJSON());
  }
}

async function fetchSiteEvents() {
  const response = await fetch(`${siteUrl}/api/events`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Le site répond HTTP ${response.status} sur /api/events.`);
  const payload = await response.json();
  if (!Array.isArray(payload.events)) throw new Error('Réponse inattendue de /api/events (liste events absente).');
  return Promise.all(payload.events.map(async listed => {
    const response = await fetch(`${siteUrl}/api/events/${encodeURIComponent(listed.slug)}`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Impossible de lire l'événement « ${listed.name || listed.slug} » (HTTP ${response.status}).`);
    const event = await response.json();
    if (!event.event_date && listed.event_date) event.event_date = listed.event_date;
    return event;
  }));
}

function configSummary(config) {
  const content = config.content;
  const kindLabel = config.kind === 'all' ? 'Tous les événements' : (KIND_LABELS[config.kind] || config.kind);
  const themeLabel = themeChoices.find(([value]) => value === config.theme)?.[1] || 'Or GDSP';
  const layoutLabel = layoutChoices.find(([value]) => value === config.layout)?.[1] || 'Détaillée';
  const selected = [
    content.briefing && 'briefing', content.car && 'voiture', content.format && 'format',
    content.calendar && 'calendrier', content.standings && 'classement'
  ].filter(Boolean);
  return `**Événements :** ${kindLabel}\n**Informations :** ${selected.length ? selected.join(', ') : 'aucune (seuls les liens restent)'}\n**Style :** ${themeLabel}, ${layoutLabel}`;
}
function requireManageChannels(interaction) {
  return !!interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels);
}
async function handleConfigCommand(interaction) {
  const subcommand = interaction.options.getSubcommand();
  let config = getGuildConfig(guildId);
  if (subcommand === 'afficher') {
    await interaction.reply({ content: configSummary(config), ephemeral: true });
    return;
  }
  if (subcommand === 'reinitialiser') {
    config = resetGuildConfig(guildId);
    await interaction.reply({ content: `Réglages réinitialisés.\n${configSummary(config)}\nRelance /site-sync pour mettre à jour les salons existants.`, ephemeral: true });
    return;
  }
  if (subcommand === 'evenements') {
    config.kind = interaction.options.getString('type', true);
    config = saveGuildConfig(guildId, config);
    await interaction.reply({ content: `Filtre enregistré : **${config.kind === 'all' ? 'tous les événements' : KIND_LABELS[config.kind]}**. Relance /site-sync pour appliquer le réglage.`, ephemeral: true });
    return;
  }
  if (subcommand === 'contenu') {
    const names = { briefing: 'briefing', voiture: 'car', format: 'format', calendrier: 'calendar', classement: 'standings' };
    let changed = false;
    for (const [optionName, configName] of Object.entries(names)) {
      const value = interaction.options.getBoolean(optionName);
      if (value !== null) {
        config.content[configName] = value;
        changed = true;
      }
    }
    if (!changed) {
      await interaction.reply({ content: 'Choisis au moins une option (oui/non) à modifier.', ephemeral: true });
      return;
    }
    config = saveGuildConfig(guildId, config);
    await interaction.reply({ content: `Contenu enregistré.\n${configSummary(config)}\nRelance /site-sync pour appliquer les changements.`, ephemeral: true });
    return;
  }
  if (subcommand === 'style') {
    const theme = interaction.options.getString('couleur');
    const layout = interaction.options.getString('mise-en-page');
    if (!theme && !layout) {
      await interaction.reply({ content: 'Choisis une couleur et/ou une mise en page.', ephemeral: true });
      return;
    }
    if (theme) config.theme = theme;
    if (layout) config.layout = layout;
    config = saveGuildConfig(guildId, config);
    await interaction.reply({ content: `Style enregistré.\n${configSummary(config)}\nRelance /site-sync pour appliquer les changements.`, ephemeral: true });
  }
}

function readScheduleState() {
  try {
    const data = JSON.parse(fs.readFileSync(scheduleStatePath, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}
function saveScheduleState(state) {
  fs.mkdirSync(path.dirname(scheduleStatePath), { recursive: true });
  const temporary = `${scheduleStatePath}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, scheduleStatePath);
}
let globalAttemptAt = 0;
async function checkWeeklyGlobal() {
  const weekKey = latestSundayKey(new Date(), timezone);
  if (!weekKey) return;
  let state = readScheduleState();
  if (!state.lastGlobalWeek) {
    const localParts = zonedParts(new Date(), timezone);
    if (localParts.weekday !== 'Sun') {
      state.lastGlobalWeek = weekKey;
      saveScheduleState(state);
      return;
    }
  }
  if (String(state.lastGlobalWeek || '') >= weekKey || Date.now() - globalAttemptAt < 15 * 60 * 1000) return;
  globalAttemptAt = Date.now();
  let renderer;
  try {
    const guild = await client.guilds.fetch(guildId);
    renderer = new SiteCardRenderer(siteUrl, { timezone });
    const card = await renderer.renderGlobal();
    if (!card) throw new Error('Le site ne fournit pas de fiche Global (PNG) pour le moment.');
    const result = await publishGlobalSnapshot({ guild, siteUrl, botUserId: client.user.id, card, weekKey });
    state.lastGlobalWeek = weekKey;
    saveScheduleState(state);
    console.log(result.alreadyPublished
      ? `Fiche Global ${weekKey} déjà présente; historique conservé.`
      : `Fiche Global publiée dans #classement-global pour la semaine ${weekKey}.`);
  } catch (error) {
    console.error('Publication hebdomadaire du Global échouée :', error.message);
  } finally {
    if (renderer) await renderer.close().catch(() => {});
  }
}
function startWeeklyGlobalSchedule() {
  checkWeeklyGlobal().catch(error => console.error('Planification Global :', error.message));
  const timer = setInterval(() => checkWeeklyGlobal().catch(error => console.error('Planification Global :', error.message)), 60 * 1000);
  timer.unref();
}

client.once('ready', async () => {
  try {
    const guild = await client.guilds.fetch(guildId);
    await registerCommands(guild);
    await ensureGlobalChannel(guild, siteUrl);
    console.log(`Bot GDSP connecté sous ${client.user.tag}; commandes /site-sync et /site-config prêtes dans ${guild.name}.`);
    startWeeklyGlobalSchedule();
  } catch (error) {
    console.error('Démarrage du bot impossible :', error.message);
    process.exitCode = 1;
    await client.destroy();
  }
});

client.on('interactionCreate', async interaction => {
  if (!interaction.isChatInputCommand() || !['site-sync', 'site-config'].includes(interaction.commandName)) return;
  if (interaction.guildId !== guildId) {
    await interaction.reply({ content: 'Cette commande n’est pas configurée sur ce serveur.', ephemeral: true });
    return;
  }
  if (!requireManageChannels(interaction)) {
    await interaction.reply({ content: 'Il faut la permission « Gérer les salons » pour utiliser cette commande.', ephemeral: true });
    return;
  }
  if (interaction.commandName === 'site-config') {
    try {
      await handleConfigCommand(interaction);
    } catch (error) {
      console.error('Configuration Discord échouée :', error);
      const reply = { content: `Impossible d’enregistrer les réglages : ${String(error.message || error).slice(0, 1200)}`, ephemeral: true };
      if (interaction.replied || interaction.deferred) await interaction.followUp(reply);
      else await interaction.reply(reply);
    }
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  let renderer;
  try {
    const events = await fetchSiteEvents();
    const config = getGuildConfig(guildId);
    const selected = filterEvents(events, config);
    renderer = new SiteCardRenderer(siteUrl, { timezone });
    await renderer.start();
    const renderedBySlug = {};
    const renderWarnings = [];
    for (const event of selected) {
      try {
        renderedBySlug[event.slug] = await renderer.renderEvent(event.slug);
      } catch (error) {
        console.error(`Génération des fiches PNG de ${event.slug} :`, error.message);
        renderWarnings.push(`${event.name} : ${String(error.message || error).slice(0, 120)}`);
        renderedBySlug[event.slug] = {};
      }
    }
    const result = await synchronizeGuild({ guild: interaction.guild, events, siteUrl, botUserId: client.user.id, config, renderedBySlug });
    const warnings = [...result.warnings, ...renderWarnings].slice(0, 3);
    const extra = warnings.length ? `\n⚠ ${warnings.join('\n⚠ ')}` : '';
    await interaction.editReply(`Synchronisation terminée : **${result.events} événement(s)** (${result.archives} année(s) d’archives), **${result.cardsPosted} fiche(s) PNG** mise(s) à jour, **${result.created} création(s)** et **${result.updated} mise(s) à jour**. Les fiches sont jointes comme images, pas comme liens.\n${configSummary(config)}${extra}`);
  } catch (error) {
    console.error('Synchronisation Discord échouée :', error);
    const detail = /Executable doesn't exist|browserType\.launch/i.test(String(error.message || error))
      ? 'Chromium manque sur cet ordinateur. Dans le dossier du projet, lance `npx playwright install chromium`, puis redémarre le bot.'
      : String(error.message || error).slice(0, 1200);
    await interaction.editReply(`Échec de la synchronisation : ${detail}`);
  } finally {
    if (renderer) await renderer.close().catch(() => {});
  }
});

client.login(token).catch(error => {
  console.error('Connexion Discord impossible :', error.message);
  process.exitCode = 1;
});
