'use strict';

const { chromium } = require('playwright');

function decodeDataUrl(dataUrl) {
  const match = /^data:image\/(png|jpe?g|webp|gif);base64,([a-z0-9+/=\s]+)$/i.exec(String(dataUrl || ''));
  if (!match) return null;
  return { buffer: Buffer.from(match[2].replace(/\s+/g, ''), 'base64'), mimeType: `image/${match[1].toLowerCase().replace('jpg', 'jpeg')}` };
}
function bufferFromCardData(card) {
  const decoded = decodeDataUrl(card && card.dataUrl);
  if (!decoded) return null;
  return { key: card.key, title: card.title, filename: card.filename, buffer: decoded.buffer, mimeType: decoded.mimeType };
}

class SiteCardRenderer {
  constructor(siteUrl, options = {}) {
    this.siteUrl = String(siteUrl || '').replace(/\/+$/, '');
    this.timezone = options.timezone || 'Europe/Amsterdam';
    this.browser = null;
  }
  async start() {
    if (!this.browser) this.browser = await chromium.launch({ headless: true });
    return this;
  }
  async newPage() {
    if (!this.browser) await this.start();
    const context = await this.browser.newContext({ locale: 'fr-FR', timezoneId: this.timezone });
    const page = await context.newPage();
    page.setDefaultTimeout(45000);
    return { context, page };
  }
  async renderEvent(slug) {
    const { context, page } = await this.newPage();
    try {
      const url = `${this.siteUrl}/evenements/${encodeURIComponent(slug)}`;
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(expected => typeof buildSessionPodiumCardData === 'function' &&
        typeof buildRankingDiscordCardData === 'function' && typeof renderDiscordCardPng === 'function' &&
        typeof currentSlug !== 'undefined' && currentSlug === expected && typeof eventContext !== 'undefined' && !!eventContext,
      slug, { timeout: 60000 });
      const raw = await page.evaluate(async () => {
        const cards = [];
        const rs = rounds();
        for (let ri = 0; ri < rs.length; ri++) {
          for (let si = 0; si < rs[ri].sessions.length; si++) {
            const session = rs[ri].sessions[si];
            if (session.type !== 'RACE') continue;
            round = ri;
            sessionIndex = si;
            const card = buildSessionPodiumCardData();
            if (!card) continue;
            const dataUrl = await renderDiscordCardPng(card, { preview: true });
            if (dataUrl) cards.push({
              key: `result-${ri + 1}-${si + 1}`,
              title: `${card.roundLabel} · ${card.trackLabel}`,
              filename: card.filename,
              dataUrl
            });
          }
        }
        const rankingTabs = ['pilotes', ...(typeof jokerEnabled === 'function' && jokerEnabled() ? ['joker'] : []), 'equipes', 'merite'];
        for (const tab of rankingTabs) {
          ranktab = tab;
          const card = buildRankingDiscordCardData();
          if (!card) continue;
          const dataUrl = await renderDiscordCardPng(card, { preview: true });
          if (dataUrl) cards.push({ key: `ranking-${tab}`, title: card.eyebrow || card.title, filename: card.filename, dataUrl });
        }
        return {
          cards,
          poster: typeof getEventPoster === 'function' ? getEventPoster(eventContext) : '',
          name: eventContext.name,
          kind: eventContext.kind,
          data: eventContext.data || {},
          pointsConfig: eventContext.pointsConfig || {}
        };
      });
      return { ...raw, cards: raw.cards.map(bufferFromCardData).filter(Boolean) };
    } finally {
      await context.close();
    }
  }
  async renderGlobal() {
    const { context, page } = await this.newPage();
    try {
      await page.goto(this.siteUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => typeof buildGlobalDiscordCardData === 'function' &&
        typeof loadAllEventsData === 'function' && typeof backendMulti !== 'undefined' && backendMulti === true,
      null, { timeout: 60000 });
      const raw = await page.evaluate(async () => {
        const complete = await loadAllEventsData();
        if (!complete) throw new Error('Le site n’a pas pu charger tous les événements pour calculer le Global.');
        const card = buildGlobalDiscordCardData();
        if (!card) return null;
        const dataUrl = await renderDiscordCardPng(card, { preview: true });
        return dataUrl ? { filename: card.filename, title: card.title, dataUrl } : null;
      });
      return bufferFromCardData(raw && { ...raw, key: 'global' });
    } finally {
      await context.close();
    }
  }
  async close() {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
    }
  }
}

module.exports = { SiteCardRenderer, decodeDataUrl, bufferFromCardData };
