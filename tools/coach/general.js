'use strict';
/*
 * « En général » : ce qui revient d'une course à l'autre chez un pilote, avec
 * des règles fixes. Chaque point annoncé repose sur au moins 3 courses, ou sur
 * au moins deux soirées mesurées virage par virage.
 */
const RACES = 20;             // courses les plus récentes prises en compte
const MIN_RACES = 3;
const MIN_CORNERS = 3;        // virages d'un même type pour en parler
const POINTS = 3;             // points affichés de chaque côté
const EVENINGS = 5;
const CLASSES = [
  { key: 'slow', name: 'Virages lents', range: 'moins de 75 km/h', short: 'les virages lents', is: v => v < 75 },
  { key: 'medium', name: 'Virages moyens', range: '75 à 95 km/h', short: 'les virages moyens', is: v => v >= 75 && v < 95 },
  { key: 'fast', name: 'Virages rapides', range: 'plus de 95 km/h', short: 'les virages rapides', is: v => v >= 95 }
];
const avg = list => list.reduce((a, b) => a + b, 0) / list.length;
const fr = (n, digits = 2) => n.toFixed(digits).replace('.', ',');

/** `evenings` : [{ day, track, races: [bilan de course], corners: [virages de chaque course mesurée] }], de la plus ancienne à la plus récente. */
function generalFor(evenings) {
  let left = RACES;
  const recent = [];
  for (const e of [...evenings].reverse()) { if (left <= 0) break; recent.unshift(e); left -= e.races.length; }
  const races = recent.flatMap(e => e.races), ready = e => e.corners.filter(c => c.status === 'ready');
  const measured = recent.filter(e => ready(e).length), all = measured.flatMap(e => ready(e).flatMap(r => r.corners)).filter(c => Number.isFinite(c.speed));
  const base = { races: races.length, measured: measured.reduce((n, e) => n + ready(e).length, 0), good: [], bad: [], classes: [], trend: [], priority: null };
  if (races.length < MIN_RACES) return { ...base, status: 'short', need: MIN_RACES };

  const good = [], bad = [];
  // Écart par tour dans les virages, soirée après soirée.
  const trend = measured.slice(-EVENINGS).map(e => ({ day: e.day, track: e.track, loss: avg(ready(e).map(r => r.total)) }));
  const [first, last] = [trend[0], trend[trend.length - 1]];
  if (trend.length >= 2 && first.loss >= 0.1) {
    const text = `Tu perdais ${fr(first.loss)} s par tour à ${first.track}${trend.length > 2 ? `, puis ${trend.slice(1, -1).map(t => `${fr(t.loss)} à ${t.track}`).join(', ')}` : ''} et ${fr(last.loss)} à ${last.track}.`;
    if (last.loss <= first.loss * 0.85) good.push({ key: 'trend', value: fr(last.loss) + ' s', title: 'Tu te rapproches des meilleurs', text });
    else if (last.loss >= first.loss * 1.15) bad.push({ key: 'trend', value: fr(last.loss) + ' s', title: 'L’écart avec les meilleurs grandit', text });
  }
  const classes = CLASSES.map(({ is, ...c }) => { const list = all.filter(x => is(x.speed)); return { ...c, count: list.length, loss: list.length ? avg(list.map(x => x.loss)) : 0 }; }).filter(c => c.count >= MIN_CORNERS);
  const order = [...classes].sort((a, b) => a.loss - b.loss), best = order[0], worst = order[order.length - 1];
  const clear = order.length >= 2 && worst.loss >= 0.05 && worst.loss >= best.loss * 1.3;
  if (clear) good.push({ key: 'class', value: fr(best.loss) + ' s', title: best.name.replace('Virages', 'Les virages'), text: `C’est là que tu perds le moins : ${fr(best.loss)} s par virage, contre ${fr(worst.loss)} dans ${worst.short}.` });

  const timed = races.filter(r => r.laps >= 4), hits = timed.filter(r => r.incidentLoss >= 1000);
  if (timed.length >= MIN_RACES) {
    const share = hits.length / timed.length, cost = hits.length ? avg(hits.map(r => r.incidentLoss)) / 1000 : 0;
    if (share >= 0.4) bad.push({ key: 'incidents', value: Math.round(cost) + ' s', cost, title: 'Les chocs', text: `Tu perds du temps sur un choc dans ${hits.length} courses sur ${timed.length}, ${Math.round(cost)} s en moyenne.` });
    else if (share <= 0.2) good.push({ key: 'incidents', value: `${timed.length - hits.length}/${timed.length}`, title: 'Des courses propres', text: `Dans ${timed.length - hits.length} courses sur ${timed.length}, tu n’as pas perdu de temps sur un choc.` });
  }
  const regular = races.filter(r => r.consistency != null && r.fieldConsistency != null), uneven = regular.filter(r => r.consistency > r.fieldConsistency).length;
  if (regular.length >= MIN_RACES) {
    if (uneven / regular.length >= 0.6) bad.push({ key: 'regularity', value: `${uneven}/${regular.length}`, title: 'La régularité', text: `Dans ${uneven} courses sur ${regular.length}, tes tours varient plus que ceux du milieu du plateau.` });
    else if (uneven / regular.length <= 0.4) good.push({ key: 'regularity', value: `${regular.length - uneven}/${regular.length}`, title: 'La régularité', text: `Dans ${regular.length - uneven} courses sur ${regular.length}, tu es au moins aussi régulier que le milieu du plateau.` });
  }
  const starts = races.filter(r => r.start != null), lost = starts.filter(r => r.start < 0).length;
  if (starts.length >= MIN_RACES) {
    if (lost / starts.length >= 0.5) bad.push({ key: 'start', value: `${lost}/${starts.length}`, title: 'Le premier tour', text: `Tu perds des places au premier tour dans ${lost} courses sur ${starts.length}.` });
    else if (lost / starts.length <= 0.3) good.push({ key: 'start', value: `${starts.length - lost}/${starts.length}`, title: 'Le premier tour', text: `Tu gardes ou tu gagnes des places au premier tour dans ${starts.length - lost} courses sur ${starts.length}.` });
  }
  if (clear) bad.push({ key: 'class', value: fr(worst.loss) + ' s', title: worst.name.replace('Virages', 'Les virages'), text: `C’est là que tu perds le plus : ${fr(worst.loss)} s par virage et par tour, face au plus rapide.` });

  // Un choc coûte bien plus que le reste : il passe devant.
  const rank = ['incidents', 'regularity', 'start', 'trend', 'class'];
  bad.sort((a, b) => rank.indexOf(a.key) - rank.indexOf(b.key));
  const up = { trend: 'Tu progresses en vitesse.', class: `Tu es à l’aise dans ${best?.short}.`, incidents: 'Tes courses sont propres.', regularity: 'Tu es régulier.', start: 'Tu pars bien.' };
  const down = { incidents: 'Les chocs te coûtent le plus.', regularity: 'Il te manque de la régularité.', start: 'Tu perds des places au départ.', trend: 'L’écart dans les virages grandit.', class: `Ta réserve est dans ${worst?.short}.` };
  const main = bad[0], strong = good.find(g => g.key !== main?.key);
  const gap = last?.loss, laps = gap >= 0.05 && main?.cost ? Math.round(main.cost / gap) : 0;
  const priority = !main ? null : {
    incidents: { title: 'Finir sans choc', text: (laps >= 2 ? `Dans les virages, tu lâches environ ${fr(gap, 1)} s par tour face aux meilleurs. Un choc te coûte en moyenne autant que ${laps} tours de cet écart. ` : '') + 'Garde une marge aux endroits où tu as déjà touché.' },
    regularity: { title: 'Répéter le même tour', text: 'Choisis un rythme que tu peux tenir dix tours de suite, avec les mêmes repères de freinage. La vitesse viendra ensuite.' },
    start: { title: 'Passer le premier tour', text: 'Freine un peu plus tôt au premier virage et garde une place à l’intérieur ou à l’extérieur pour laisser passer l’accordéon.' },
    trend: { title: 'Rouler plus avant la course', text: 'Fais au moins trois tours réguliers aux essais : tes virages les plus coûteux s’affichent alors dans « Manche à venir ».' },
    class: { title: `Travailler ${worst?.short}`, text: 'C’est le même type de virage qui te coûte le plus sur chaque circuit. Commence par ceux-là aux essais.' }
  }[main.key];
  const clean = ({ cost, ...x }) => x;
  return { ...base, status: 'ready', title: [strong && up[strong.key], main && down[main.key]].filter(Boolean).join(' ') || 'Rien ne ressort nettement pour le moment.', good: good.slice(0, POINTS).map(clean), bad: bad.slice(0, POINTS).map(clean), classes, trend, priority };
}

module.exports = { generalFor };
