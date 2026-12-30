'use strict';
/*
 * Votes des sondages « manche au choix des pilotes ».
 *
 * Un vote par pilote (identifiant pilote du portail, déjà pseudonymisé) et par
 * manche ; un pilote peut changer d'avis tant que le sondage est ouvert. Les
 * votes vivent dans un petit fichier JSON hors Git : le site ne publie que les
 * totaux par option, jamais qui a voté quoi.
 */
const fs = require('node:fs');
const path = require('node:path');

const MAX_EVENTS = 50;
const MAX_DAYS = 40;
const MAX_VOTERS = 500;
const SLUG = /^[a-z0-9][a-z0-9-]{1,60}$/;
const DAY = /^\d{4}-\d\d-\d\d$/;
const KEY = /^[^\s/]{1,120}\/[^\s]{0,120}$/;

function createPollStore({ file } = {}) {
  let votes = {};
  if (file) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw.votes === 'object' && !Array.isArray(raw.votes)) votes = raw.votes;
    } catch (_) { votes = {}; }
  }
  function persist() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, votes }));
    fs.renameSync(tmp, file);
  }
  function dayVotes(slug, day) {
    const ev = votes[slug];
    const list = ev && ev[day];
    return list && typeof list === 'object' ? list : {};
  }
  /** Totaux par option (clé « circuit/config ») et vote du pilote donné. */
  function tally(slug, day, driverId = '') {
    const list = dayVotes(slug, day), counts = {};
    let total = 0;
    for (const v of Object.values(list)) {
      if (!v || typeof v.option !== 'string') continue;
      counts[v.option] = (counts[v.option] || 0) + 1;
      total += 1;
    }
    const mine = driverId && list[driverId] ? list[driverId].option : '';
    return { counts, total, mine };
  }
  function vote(slug, day, driverId, option, now = Date.now()) {
    if (!SLUG.test(slug) || !DAY.test(day) || !driverId || !KEY.test(option)) throw new Error('Vote invalide.');
    if (!votes[slug] && Object.keys(votes).length >= MAX_EVENTS) throw new Error('Trop de sondages enregistrés.');
    const ev = votes[slug] || (votes[slug] = {});
    if (!ev[day] && Object.keys(ev).length >= MAX_DAYS) throw new Error('Trop de sondages pour cet événement.');
    const list = ev[day] || (ev[day] = {});
    if (!list[driverId] && Object.keys(list).length >= MAX_VOTERS) throw new Error('Sondage complet.');
    list[String(driverId).slice(0, 80)] = { option, at: new Date(now).toISOString() };
    persist();
    return tally(slug, day, driverId);
  }
  function withdraw(slug, day, driverId) {
    const list = dayVotes(slug, day);
    if (list[driverId]) { delete list[driverId]; persist(); }
    return tally(slug, day, driverId);
  }
  /** Efface tous les votes d'une manche et rend leur nombre. */
  function reset(slug, day) {
    const count = Object.keys(dayVotes(slug, day)).length;
    if (count) { delete votes[slug][day]; persist(); }
    return count;
  }
  return { tally, vote, withdraw, reset };
}

/** Option en tête, ou '' en cas d'égalité ou sans vote. */
function leader(counts) {
  let best = '', top = 0, tie = false;
  for (const [key, n] of Object.entries(counts || {})) {
    if (n > top) { best = key; top = n; tie = false; } else if (n === top) tie = true;
  }
  return top > 0 && !tie ? best : '';
}

module.exports = { createPollStore, leader };
