'use strict';

const { Client, GatewayIntentBits, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { synchronizeGuild } = require('./discord-site-sync');

const token = String(process.env.DISCORD_BOT_TOKEN || '').trim();
const guildId = String(process.env.DISCORD_GUILD_ID || '').trim();
const siteUrl = String(process.env.DISCORD_SITE_URL || process.env.PUBLIC_SITE_URL || '').trim().replace(/\/+$/, '');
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

async function registerCommand(guild) {
  const existing = await guild.commands.fetch();
  const current = existing.find(item => item.name === command.name);
  if (current) await current.edit(command.toJSON());
  else await guild.commands.create(command.toJSON());
}

async function fetchSiteEvents() {
  const response = await fetch(`${siteUrl}/api/events`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Le site répond HTTP ${response.status} sur /api/events.`);
  const payload = await response.json();
  if (!Array.isArray(payload.events)) throw new Error('Réponse inattendue de /api/events (liste events absente).');
  const events = await Promise.all(payload.events.map(async listed => {
    const response = await fetch(`${siteUrl}/api/events/${encodeURIComponent(listed.slug)}`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Impossible de lire l'événement « ${listed.name || listed.slug} » (HTTP ${response.status}).`);
    return response.json();
  }));
  return events;
}

client.once('ready', async () => {
  try {
    const guild = await client.guilds.fetch(guildId);
    await registerCommand(guild);
    console.log(`Bot GDSP connecté sous ${client.user.tag}; commande /site-sync prête dans ${guild.name}.`);
  } catch (error) {
    console.error('Démarrage du bot impossible :', error.message);
    process.exitCode = 1;
    await client.destroy();
  }
});

client.on('interactionCreate', async interaction => {
  if (!interaction.isChatInputCommand() || interaction.commandName !== 'site-sync') return;
  if (interaction.guildId !== guildId) {
    await interaction.reply({ content: 'Cette commande n’est pas configurée sur ce serveur.', ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  try {
    const events = await fetchSiteEvents();
    const result = await synchronizeGuild({ guild: interaction.guild, events, siteUrl, botUserId: client.user.id });
    await interaction.editReply(`Synchronisation terminée : **${events.length} événement(s)**, **${result.created} création(s)** et **${result.updated} mise(s) à jour**. Les salons absents du site ne sont pas supprimés.`);
  } catch (error) {
    console.error('Synchronisation Discord échouée :', error);
    await interaction.editReply(`Échec de la synchronisation : ${String(error.message || error).slice(0, 1500)}`);
  }
});

client.login(token).catch(error => {
  console.error('Connexion Discord impossible :', error.message);
  process.exitCode = 1;
});
