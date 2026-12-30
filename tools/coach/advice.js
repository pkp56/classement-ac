'use strict';
/*
 * Conseils de « Mon coach », relus et validés par lucien le 30/12/2026.
 * Une liste par situation ; le code (M1, C3…) sert à retrouver un conseil et ne change pas.
 * Pour modifier un conseil, changer seulement son texte. Pour en ajouter un, prendre un nouveau code.
 */
const ADVICE = {
  // Chocs contre le décor
  wallSameSpot: {
    M1: 'Tu as tapé plusieurs fois au même endroit. Aux essais, passe-le dix fois de suite à 90 % avant d’accélérer le rythme.',
    M2: 'Choisis un repère fixe avant ce virage, un panneau ou une marque au sol, et freine toujours au même point.',
    M3: 'À cet endroit, entre un peu moins vite et cherche une bonne sortie. Tu perdras bien moins qu’avec un choc.',
    M4: 'Regarde le replay de tes deux chocs et compare-les à un tour réussi. Cherche ce qui change avant le virage.'
  },
  wallSingle: {
    M5: 'Aux essais, trouve ta limite progressivement : gagne un peu à chaque tour, sans tout tenter d’un coup.',
    M6: 'Quand tu sens que tu arrives trop vite, freine droit et accepte de rater la corde. Un virage raté coûte moins cher qu’un mur.',
    M7: 'Garde une petite marge près des murs en course. Le chrono se cherche aux essais.'
  },
  wallAgain: {
    M8: 'Après un choc, prends un tour pour vérifier le comportement de la voiture avant de reprendre ton rythme.',
    M9: 'Ne cherche pas à rattraper le temps perdu en un tour. Reprends tes repères habituels, un virage après l’autre.'
  },
  // Contacts avec d'autres pilotes
  contactEarly: {
    C1: 'Le peloton est serré dans les premiers tours. Freine un peu plus tôt que d’habitude, car tout le monde ralentit davantage.',
    C2: 'Laisse assez d’espace pour voir le point de freinage devant toi, pas seulement la voiture qui te précède.',
    C3: 'Ne force pas un dépassement dans les trois premiers tours. Les places viendront quand le peloton se sera étiré.',
    C4: 'Si vous êtes deux de front à l’entrée du virage, laisse une largeur de voiture jusqu’à la sortie.'
  },
  contactLate: {
    C5: 'Prépare ton dépassement sur la sortie du virage précédent, pas sur un freinage tardif.',
    C6: 'Suis la voiture légèrement décalé. Tu verras mieux son freinage et tu garderas une issue.',
    C7: 'Si l’autre est plus rapide, laisse-le passer proprement et suis-le. Tu perdras moins de temps qu’en te battant.',
    C8: 'Avant d’attaquer, observe-le pendant deux tours et repère l’endroit où tu es nettement plus rapide.'
  },
  contactMany: {
    C9: 'Fixe-toi une règle pour la prochaine course : si la place n’est pas gagnée avant le freinage, tu attends le virage suivant.',
    C10: 'Aux essais, roule quelques tours derrière un autre pilote. Suivre de près sans toucher, ça s’entraîne aussi.',
    C11: 'Regarde le replay de chaque contact et note où tu étais au moment de freiner. Tu verras vite s’il y a une habitude à changer.'
  },
  // Places perdues au premier tour, selon la place sur la grille
  startFront: {
    D1: 'Entraîne ton départ : cinq de suite aux essais, jusqu’à avoir toujours le même démarrage.',
    D2: 'Au premier freinage, couvre l’intérieur si tu es attaqué, puis soigne ta sortie.',
    D3: 'Tu pars avec des pilotes de ton niveau. Perdre une place au départ n’est pas grave, un accrochage si.',
    D4: 'Avant la course, fais quelques tours avec les pneus froids. Tu connaîtras l’adhérence du premier tour.'
  },
  startMiddle: {
    D5: 'Choisis avant le départ de quel côté tu veux aborder le premier virage, et tiens-toi à ton choix.',
    D6: 'Au milieu du peloton, freine plus tôt et garde de l’élan en sortie. Beaucoup de places se gagnent là.',
    D7: 'Regarde deux ou trois voitures plus loin. Tu verras le ralentissement avant qu’il arrive sur toi.'
  },
  startBack: {
    D8: 'Pars pour éviter les incidents, pas pour doubler. Des places se libèrent souvent devant.',
    D9: 'Laisse un écart au premier virage et garde une sortie possible si ça bloque devant toi.',
    D10: 'Travaille ta qualification : partir plus haut t’éviterait une bonne partie du trafic.'
  },
  regularity: {
    R1: 'Aux essais, enchaîne dix tours en visant toujours le même temps, même s’il est lent. Accélère ensuite.',
    R2: 'Garde un seul repère de freinage par virage et ne le change pas pendant tout le relais.',
    R3: 'Roule à 95 % pendant un relais complet. Tu seras peut-être surpris par ton temps moyen.',
    R4: 'Note le virage que tu rates le plus souvent et consacre-lui ta prochaine séance d’essais.'
  },
  regularitySlowLaps: {
    R5: 'Certains tours sont très lents sans choc. Si ce n’était pas un arrêt au stand, cherche au replay la sortie ou le tête-à-queue.',
    R6: 'Si la voiture part souvent de l’arrière, remets les gaz plus progressivement en sortie de virage.'
  },
  fade: {
    F1: 'Fais au moins un relais aussi long que la course avant la prochaine manche.',
    F2: 'Pars un peu en dessous de ton rythme maximal. Tes pneus et ta concentration dureront plus longtemps.',
    F3: 'Quand la voiture glisse davantage, freine un peu plus tôt au lieu de forcer sur le volant.',
    F4: 'En fin de course, regarde ton écart avec le pilote derrière. S’il est stable, inutile de prendre des risques.'
  },
  cuts: {
    K1: 'Repère le virage où tu dépasses le plus souvent les limites, et entre un peu moins vite à cet endroit.',
    K2: 'Un cut en sortie vient souvent d’une entrée trop rapide. Ralentis plus tôt et accélère plus tôt.',
    K3: 'Aux essais, refais chaque tour où tu coupes : le bon chrono est celui qui compte.'
  },
  ideal: {
    S1: 'Tu sais déjà faire chaque secteur vite. Aux essais, enchaîne des tours complets, même après une petite erreur.',
    S2: 'Soigne le dernier virage du secteur précédent : il donne ta vitesse pour toute la suite.',
    S3: 'Ne regarde pas ton chrono pendant le tour. Lis-le seulement sur la ligne d’arrivée.'
  },
  pace: {
    V1: 'Demande au pilote devant toi de rouler ensemble aux essais, et compare vos points de freinage.',
    V2: 'Regarde son replay dans le secteur où tu perds le plus, puis essaie une seule chose à la fois.',
    V3: 'Cherche d’abord la vitesse en sortie des virages qui mènent aux lignes droites. C’est là qu’on gagne le plus.'
  },
  finish: {
    A1: 'Objectif simple pour la prochaine manche : voir l’arrivée, quelle que soit la place.',
    A2: 'Si l’abandon vient d’un souci technique, fais un relais complet la veille avec ta configuration de course.'
  },
  steady: {
    P1: 'Garde la même préparation et vise une place de mieux à la prochaine manche.'
  }
};

const lostBy = (hits, cause) => hits.filter(x => x.cause === cause).reduce((a, x) => a + x.lost, 0);

/** Situation d'un objectif, d'après les courses de la soirée (voir analyzeRace dans engine.js). */
function situation(key, day) {
  if (key === 'incidents') {
    // La course où les chocs ont coûté le plus cher décide.
    const race = [...day].sort((a, b) => b.incidentLoss - a.incidentLoss)[0], hits = race.slow.filter(x => x.cause);
    if (lostBy(hits, 'wall') >= lostBy(hits, 'contact')) {
      if (race.spot) return 'wallSameSpot';
      return hits.some((x, i) => i > 0 && x.lap - hits[i - 1].lap <= 2) ? 'wallAgain' : 'wallSingle';
    }
    const contacts = hits.filter(x => x.cause === 'contact');
    if (contacts.length >= 3) return 'contactMany';
    return [...contacts].sort((a, b) => b.lost - a.lost)[0].lap <= 3 ? 'contactEarly' : 'contactLate';
  }
  if (key === 'start') {
    const race = day.filter(r => r.start != null).sort((a, b) => a.start - b.start)[0], share = race.grid / race.count;
    return share <= 1 / 3 ? 'startFront' : share <= 2 / 3 ? 'startMiddle' : 'startBack';
  }
  if (key === 'regularity') return day.some(r => r.slow.filter(x => !x.cause).length >= 2) ? 'regularitySlowLaps' : 'regularity';
  return key;
}

/** Un conseil n'est proposé que si le bilan contient ce dont il parle. */
function fits(code, day) {
  if (code === 'M4') return day.some(r => r.spot && r.spot.laps.length === 2);
  if (code === 'V2') return day.some(r => r.sectors);
  return true;
}

/**
 * Carnet de conseils d'un pilote : choisit celui qu'il a reçu il y a le plus longtemps
 * (ou jamais). Rejoué depuis sa première course, le choix est donc stable d'une
 * visite à l'autre, sans rien enregistrer, et ne répète pas celui de la fois d'avant.
 */
function createNotebook(seed = '') {
  const given = new Map();
  const shift = [...String(seed)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  let turn = 0;
  return (key, day) => {
    const list = ADVICE[situation(key, day)], codes = Object.keys(list).filter(code => fits(code, day)), n = codes.length;
    const order = codes.map((_, i) => codes[(i + shift) % n]); // tous les pilotes ne commencent pas par le même
    const code = order.reduce((best, c) => ((given.get(c) ?? -1) < (given.get(best) ?? -1) ? c : best));
    given.set(code, turn++);
    return { code, text: list[code] };
  };
}

module.exports = { ADVICE, situation, createNotebook };
