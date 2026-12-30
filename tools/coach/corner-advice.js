'use strict';
/*
 * « Virage par virage » : compare un pilote au plus rapide de chaque virage et
 * en tire au plus trois virages à travailler, avec des règles fixes.
 *
 * Un pilote ne sert de comparaison que si ses tours lus dans le replay tombent
 * sur ceux des résultats officiels : une connexion qui saute fausse ses vitesses.
 */
const CARD_MIN = 0.05;        // s par tour : en dessous, rien à travailler
const CARDS = 3;
const MAX_LAP_ERROR = 60;     // ms d'écart médian avec les tours officiels
const MIN_LAPS = 3;

const fr = (n, digits = 0) => Math.abs(n).toFixed(digits).replace('.', ',');
const key = name => String(name || '').normalize('NFC').trim().toLowerCase();
const median = list => { const a = [...list].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };

/** Écart médian entre les tours du replay et les tours officiels, quel que soit le tour où le replay commence. */
function lapError(replay, official) {
  let best = Infinity;
  for (let shift = 1 - replay.length; shift < official.length; shift++) {
    const gaps = [];
    for (let i = 0; i < replay.length; i++) if (official[i + shift] != null) gaps.push(Math.abs(replay[i] - official[i + shift]));
    if (gaps.length >= Math.min(MIN_LAPS, replay.length) && gaps.length >= replay.length * 0.6) best = Math.min(best, median(gaps));
  }
  return best;
}

/** Une situation par virage, dans l'ordre où elle se voit le mieux sur les courbes. */
function advise(me, other, name) {
  const slower = other.slow - me.slow, never = other.braking <= 0.2, always = me.braking >= 0.8;
  const speeds = slower >= 1.5 ? ` et passe à ${fr(other.slow)} km/h au plus lent, toi à ${fr(me.slow)}` : '';
  if (always && never) return slower >= 1.5
    ? { code: 'T1', title: 'Essaie sans le frein', why: `Tu freines ici à chaque tour. ${name} n’y freine presque jamais${speeds}.`, how: 'Aux essais, lâche l’accélérateur un peu plus tôt et ne touche pas au frein. Regarde ta vitesse au milieu du virage.' }
    : { code: 'T2', title: 'Lâcher suffit peut-être', why: `Au plus lent, vos vitesses sont proches. ${name} n’y freine presque jamais. Toi, tu freines à chaque tour, sur ${fr(me.braked)} m.`, how: 'Aux essais, fais cinq tours sans toucher au frein à ce virage, puis compare tes temps.' };
  if (me.braking <= 0.2 && other.braking >= 0.8) return { code: 'T3', title: 'Un coup de frein peut aider', why: `${name} freine ici à chaque tour, sur ${fr(other.braked)} m. Toi, presque jamais.`, how: 'Aux essais, garde les gaz un peu plus longtemps, puis donne un coup de frein court avant de tourner.' };
  const brakes = me.brake != null && other.brake != null, later = brakes ? other.brake - me.brake : 0;
  if (brakes && later >= 6) return { code: 'T4', title: 'Freine un peu plus tard', why: `Tu freines ${fr(later)} m avant ${name}${slower >= 1.5 ? `, qui passe quand même à ${fr(other.slow)} km/h au plus lent, contre ${fr(me.slow)} pour toi` : ''}.`, how: `Aux essais, recule ton repère de ${fr(Math.max(3, later / 2))} m seulement. Garde-le trois tours avant de reculer encore.` };
  if (brakes && later <= -6 && slower >= 1.5) return { code: 'T5', title: 'Freine un peu plus tôt', why: `Tu freines ${fr(later)} m après ${name}, mais tu passes à ${fr(me.slow)} km/h au plus lent, contre ${fr(other.slow)}.`, how: 'Aux essais, avance ton repère de quelques mètres et relâche le frein en douceur pour garder de la vitesse.' };
  if (slower >= 1.5) return { code: 'T6', title: `Garde ${fr(slower)} km/h de plus`, why: `${brakes ? 'Vous freinez presque au même endroit. ' : ''}Au plus lent, ${name} passe à ${fr(other.slow)} km/h, toi à ${fr(me.slow)}.`, how: `Garde ton repère${brakes ? ' de freinage et appuie un peu moins fort' : ' et lâche moins longtemps l’accélérateur'}. Cherche la vitesse au milieu du virage, pas à l’entrée.` };
  const full = me.full != null && other.full != null ? me.full - other.full : 0;
  if (full >= 6) return { code: 'T7', title: 'Remets les gaz plus tôt', why: `${name} est à fond ${fr(full)} m avant toi à la sortie.`, how: 'Aux essais, tourne un peu plus tard pour redresser le volant plus tôt, puis accélère à fond d’un seul geste.' };
  if (other.exit - me.exit >= 1.5) return { code: 'T8', title: 'Soigne la sortie', why: `${name} sort du virage à ${fr(other.exit)} km/h, toi à ${fr(me.exit)}.`, how: 'Utilise toute la largeur de la piste en sortie et n’accélère que si tu peux rester à fond.' };
  const entry = me.entry - other.entry, exit = me.time - other.time - entry, where = entry > exit * 2 ? ' Tu perds surtout avant le milieu du virage.' : exit > entry * 2 ? ' Tu perds surtout après le milieu du virage.' : '';
  return { code: 'T9', title: 'Compare ta trajectoire', why: `Tes vitesses et tes pédales ressemblent à celles de ${name}.${where} L’écart vient sans doute de la trajectoire.`, how: `Regarde le replay depuis la voiture de ${name} à ce virage, puis depuis la tienne.` };
}

/** `data` : mesures du replay ; `session` : la course officielle ; `id` : le pilote. */
function cornersFor(data, session, id) {
  const official = new Map();
  for (const l of session.laps || []) if (Number.isFinite(l?.time)) (official.get(l.id) || official.set(l.id, []).get(l.id)).push(l.time);
  const byName = new Map((session.results || []).filter(Boolean).map(r => [key(r.name), r.id]));
  const cars = (data.cars || []).map(c => { const who = byName.get(key(c.name)); return { ...c, id: who, sure: who != null && lapError(c.laps, official.get(who) || []) <= MAX_LAP_ERROR }; });
  const me = cars.find(c => c.id === id);
  if (!data.corners?.length || !cars.some(c => c.sure)) return { status: 'mismatch' };
  if (!me) return { status: 'short' };
  if (!me.sure) return { status: 'unsure' };
  const most = Math.max(...cars.filter(c => c.sure).map(c => c.clean));
  const field = cars.filter(c => c.sure && (c === me || c.clean >= most * 0.6));
  if (field.length < 2) return { status: 'alone' };
  const corners = data.corners.map((c, k) => {
    const rival = field.filter(o => o !== me).reduce((a, b) => b.corners[k].time < a.corners[k].time ? b : a);
    const next = data.corners[k + 1];
    return { n: k + 1, zone: [c.brakeFrom, Math.min(c.apex + 55, next ? next.brakeFrom : data.length)], apex: c.apex, loss: Math.max(0, Number((me.corners[k].time - rival.corners[k].time).toFixed(3))), rival: rival.name, car: rival };
  });
  const focus = corners.filter(c => c.loss >= CARD_MIN).sort((a, b) => b.loss - a.loss).slice(0, CARDS);
  const trace = (car, from, to) => ({ speed: car.speed.slice(from, to), brake: car.brake.slice(from, to), lift: car.lift.slice(from, to) });
  const cards = focus.map(c => {
    const k = c.n - 1, from = Math.max(0, Math.floor((data.corners[k].brakeFrom - 30) / data.step)), to = Math.min(me.speed.length, Math.ceil((Math.min(c.apex + 100, data.corners[k].to) + 1) / data.step));
    return { n: c.n, loss: c.loss, rival: c.rival, ...advise(me.corners[k], c.car.corners[k], c.rival), from: from * data.step, step: data.step, apex: c.apex, me: trace(me, from, to), other: trace(c.car, from, to) };
  });
  const bestLap = Math.min(...(official.get(id) || []).slice(1));
  return {
    status: 'ready', length: data.length, pathStep: data.pathStep, path: data.path, laps: me.clean, field: field.length,
    unsure: cars.filter(c => c.id != null && !c.sure).map(c => c.name),
    corners: corners.map(({ car, ...c }) => c), total: Number(corners.reduce((s, c) => s + c.loss, 0).toFixed(3)), cards,
    ideal: Math.round(me.corners.reduce((s, c) => s + c.best, 0) * 1000), bestLap: Number.isFinite(bestLap) ? bestLap : null
  };
}

module.exports = { cornersFor, advise, lapError };
