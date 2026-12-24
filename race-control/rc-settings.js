/* GDSP Race Control — réglages du script rolling_start.lua dans un événement.
   Un bloc par sujet ; un champ ne s'affiche que s'il sert avec les autres choix.
   Valeurs par défaut et modèles : race-control/encoder.js (GDSPRaceEncoder). Listes de
   choix : mêmes valeurs que le Lua (contrôlées par tools/race-control/presets.js). */
(function () {
  'use strict';
  const YES_NO = [['1', 'Oui'], ['0', 'Non']];
  const PEN = [['drive_through', 'Drive-through'], ['stop_and_go', 'Stop & go'], ['time_penalty', 'Temps ajouté'], ['slow_cut', 'Coupure des gaz'], ['teleport_pits', 'Retour au stand'], ['warn', 'Avertissement seulement']];
  const ESC = [['stop_and_go', 'Stop & go'], ['black_flag', 'Drapeau noir (DQ)'], ['teleport_pits', 'Retour au stand'], ['time_penalty', 'Temps ajouté en fin de course'], ['none', 'Aucune']];

  const rolling = c => Number(c.enabled) === 1;
  const short = c => c.startLength === 'short';
  const pairs = c => c.formationMode === '2x2';
  const ghost = c => c.aiPaceMode === 'ghost';
  const aiCar = c => c.aiPaceMode === 'grid' || c.aiPaceMode === 'any';
  const jump = c => Number(c.jumpEnabled) === 1;
  const cuts = c => Number(c.cutEnabled) === 1;

  // Champ : [clé, libellé, type, choix | {min,max,step}, condition d'affichage]
  const SECTIONS = [
    {
      id: 'start', title: 'Départ', on: ['enabled', 'Départ lancé', 'Départ arrêté'], when: rolling,
      hint: c => rolling(c) ? 'En course, la formation part toute seule à l’extinction des feux et le vert tombe quand le leader passe la ligne.' : 'Départ arrêté aux feux d’Assetto Corsa. Les pénalités restent actives.',
      fields: [
        ['formationMode', 'Formation', 'enum', [['2x2', 'Double file (2x2)'], ['1x1', 'File indienne (1x1)']]],
        ['startLength', 'Longueur de formation', 'enum', [['full', 'Tour complet'], ['short', 'Départ court']]],
        ['formationLaps', 'Tours de formation', 'num', { min: 1, max: 5, step: 1 }, c => !short(c)],
        ['shortMode', 'Vert donné selon', 'enum', [['distance', 'La distance parcourue'], ['spline', 'Un point du circuit'], ['timer', 'La durée']], short],
        ['shortDistanceM', 'Distance avant le vert (m)', 'num', { min: 80, max: 5000, step: 10 }, c => short(c) && c.shortMode === 'distance'],
        ['shortGreenSpline', 'Point du vert (0 à 1)', 'num', { min: 0.01, max: 0.98, step: 0.01 }, c => short(c) && c.shortMode === 'spline'],
        ['shortSec', 'Durée avant le vert (s)', 'num', { min: 5, max: 300, step: 1 }, c => short(c) && c.shortMode === 'timer'],
        ['paceKmh', 'Vitesse de formation (km/h)', 'num', { min: 40, max: 180, step: 1 }],
        ['greenTrigger', 'Drapeau vert', 'enum', [['both', 'Automatique + admin'], ['auto', 'Automatique seul'], ['manual', 'Admin seul']]],
        ['penaltyMode', 'Dépassement ou excès de vitesse en formation', 'enum', [['warn', 'Avertissement'], ['slow', 'Ralentissement'], ['drive', 'Drive-through'], ['off', 'Aucune sanction']]]
      ],
      fine: [
        ['poleSide', 'Côté de la pole', 'enum', [['left', 'Gauche'], ['right', 'Droite']], pairs],
        ['targetGapM', 'Écart entre voitures (m)', 'num', { min: 6, max: 60, step: 1 }],
        ['limiterMode', 'Limiteur', 'enum', [['limiter', 'Doux'], ['hard', 'Strict'], ['off', 'Aucun (alertes seulement)']]],
        ['catchupKmh', 'Vitesse en plus pour rattraper (km/h)', 'num', { min: 0, max: 100, step: 1 }, c => (short(c) || ghost(c)) && c.limiterMode !== 'hard'],
        ['fastKmh', 'Début du tour : vitesse maxi (km/h)', 'num', { min: 40, max: 200, step: 1 }, c => !short(c) && !ghost(c)],
        ['fastPct', 'Début du tour : longueur (% du tour)', 'num', { min: 25, max: 100, step: 1 }, c => !short(c) && !ghost(c)],
        ['slowKmh', 'Fin du tour : vitesse de regroupement (km/h)', 'num', { min: 30, max: 150, step: 1 }, c => !short(c) && !ghost(c)],
        ['speedTolKmh', 'Tolérance de vitesse (km/h)', 'num', { min: 1, max: 30, step: 1 }],
        ['laneTolNorm', 'Tolérance de file (0,05 à 0,5)', 'num', { min: 0.05, max: 0.5, step: 0.01 }, pairs],
        ['rowAlignTolM', 'Avance tolérée du 2e sur la pole (m)', 'num', { min: 2, max: 25, step: 1 }, pairs],
        ['launchGraceSec', 'Tolérance au démarrage de la grille (s)', 'num', { min: 0, max: 20, step: 1 }],
        ['slowSec', 'Durée du ralentissement (s)', 'num', { min: 1, max: 15, step: 1 }, c => ['slow', 'drive'].includes(c.penaltyMode) || (jump(c) && c.jumpPenaltyType === 'slow_cut')],
        ['autoGreenAt', 'Vert automatique à', 'enum', [['line', 'La fin de la formation'], ['zone', '85 % de la formation']], short],
        ['maxFormationSec', 'Durée maxi de formation (s, 0 = sans)', 'num', { min: 0, max: 600, step: 10 }, short],
        ['allowP1Green', 'Le leader peut lancer le vert', 'enum', YES_NO],
        ['everySession', 'Départ lancé aussi en essais et qualif', 'bool']
      ]
    },
    {
      id: 'pace', title: 'Pace car', show: rolling,
      hint: c => ghost(c) ? 'Le fantôme roule à la vitesse de formation. Tous les pilotes doivent avoir installé ce modèle.' : '',
      fields: [
        ['aiPaceMode', 'Type', 'enum', [['off', 'Aucune (safety car humaine)'], ['ghost', 'Voiture fantôme'], ['grid', 'Voiture IA de la grille'], ['any', 'Voiture reconnue par son nom']]],
        ['aiPaceModel', 'Modèle du pace car', 'car', null, c => ghost(c) || aiCar(c)],
        ['aiPaceName', 'Nom reconnu en piste', 'text', { max: 40 }, aiCar],
        ['aiPaceKmh', 'Vitesse du pace car (km/h)', 'num', { min: 30, max: 180, step: 1 }, aiCar],
        ['aiPaceFollow', 'Allure du pace car', 'enum', [['1', 'Suit la vitesse des pilotes'], ['0', 'Fixe']], aiCar],
        ['aiPaceLeadM', 'Avance sur le peloton (m)', 'num', { min: 10, max: 200, step: 1 }, c => ghost(c) || aiCar(c)],
        ['aiPaceInLap', 'En fin de formation', 'enum', [['1', 'Rentre au stand'], ['0', 'Reste en piste']], c => ghost(c) || aiCar(c)],
        ['safetyCarKey', 'Mots-clés safety car (voiture ou pilote)', 'text', { max: 40 }, c => c.aiPaceMode === 'off'],
        ['scFallback', 'Qui mène sans safety car en piste', 'enum', [['admin', 'Admin / Race Control'], ['p1', 'Leader + admin'], ['off', 'Safety car / commissaire seulement']], c => c.aiPaceMode === 'off']
      ],
      fine: [
        ['aiPaceDriver', 'Qui pilote le pace car', 'enum', [['local', 'La voiture locale'], ['remote', 'Chaque client (expérimental)']], aiCar],
        ['aiPaceDryRun', 'Mode test (aucun pilotage)', 'enum', [['0', 'Non'], ['1', 'Oui']], aiCar]
      ]
    },
    {
      id: 'jump', title: 'Faux départ', on: ['jumpEnabled', 'Détection activée', 'Détection coupée'], when: jump,
      hint: c => !jump(c) ? '' : rolling(c) ? 'Départ lancé : passer la ligne avant le leader, ou doubler juste avant le vert.' : 'Départ arrêté : bouger avant l’extinction des feux.',
      fields: [
        ['jumpPenaltyType', 'Pénalité', 'enum', PEN],
        ['jumpTimePenaltySec', 'Temps ajouté (s)', 'num', { min: 5, max: 180, step: 1 }, c => ['time_penalty', 'teleport_pits'].includes(c.jumpPenaltyType)],
        ['jumpStandingTolM', 'Mouvement toléré feux allumés (m)', 'num', { min: 0.2, max: 3, step: 0.1 }, c => !rolling(c)],
        ['jumpStandingMaxKmh', 'Vitesse tolérée feux allumés (km/h)', 'num', { min: 2, max: 15, step: 1 }, c => !rolling(c)]
      ]
    },
    {
      id: 'cuts', title: 'Cuts', on: ['cutEnabled', 'Cuts activés', 'Cuts désactivés'], when: cuts,
      fields: [
        ['cutWheelsMin', 'Ce qui compte comme un cut', 'enum', [['4', '4 roues dehors, ou une ligne franchie'], ['3', '3 roues dehors, ou une ligne franchie'], ['2', '2 roues dehors, ou une ligne franchie'], ['5', 'Seulement mes lignes de cut']]],
        ['cutMaxBeforePenalty', 'Cuts tolérés avant pénalité', 'num', { min: 0, max: 15, step: 1 }],
        ['cutPenaltyType', 'Pénalité', 'enum', PEN],
        ['cutSlowSec', 'Durée de coupure des gaz (s)', 'num', { min: 1, max: 15, step: 1 }, c => c.cutPenaltyType === 'slow_cut'],
        ['cutEverySession', 'Compter aussi en essais et qualif', 'bool']
      ],
      fine: [
        ['cutUseKunosInvalid', 'Sortie de piste jugée par', 'enum', [['0', 'Les roues dehors'], ['1', 'Le tour invalidé par AC']], c => String(c.cutWheelsMin) !== '5'],
        ['cutMinDurationSec', 'Durée mini hors piste (s)', 'num', { min: 0.1, max: 2, step: 0.05 }, c => String(c.cutWheelsMin) !== '5'],
        ['cutMinSpeedKmh', 'Vitesse mini pour compter (km/h)', 'num', { min: 10, max: 120, step: 1 }],
        ['cutCooldownSec', 'Délai anti-double comptage (s)', 'num', { min: 1, max: 15, step: 0.5 }],
        ['cutRepeatEvery', 'Puis pénalité tous les N cuts (0 = même quota)', 'num', { min: 0, max: 10, step: 1 }],
        ['cutDisabledZones', 'Virages sans cut (plages 0-1, ex. 0.120-0.180,0.540-0.600)', 'text', { max: 4000 }]
      ]
    },
    {
      id: 'serve', title: 'Purge des pénalités',
      hint: () => 'Les mêmes règles pour les cuts, le faux départ et la formation.',
      fields: [
        ['cutServeLaps', 'À purger dans les X tours', 'num', { min: 1, max: 10, step: 1 }],
        ['cutStopGoSec', 'Durée du stop & go (s)', 'num', { min: 3, max: 60, step: 1 }],
        ['cutEscPenalty', '2e pénalité si non purgée', 'enum', ESC],
        ['cutFinishTimeSec', 'Temps ajouté si non purgée à l’arrivée (s)', 'num', { min: 5, max: 180, step: 1 }],
        ['cutTimePenaltySec', 'Pénalité « temps ajouté » (s)', 'num', { min: 2, max: 120, step: 1 }, c => c.cutEscPenalty === 'time_penalty' || (cuts(c) && ['time_penalty', 'teleport_pits'].includes(c.cutPenaltyType))]
      ]
    },
    {
      id: 'hud', title: 'Affichage en jeu',
      fields: [
        ['showStartBanner', 'Bandeau de départ', 'bool'],
        ['showCutCounter', 'Compteur de cuts', 'bool'],
        ['debug', 'Mode débogage', 'bool']
      ]
    }
  ];

  // Un seul champ pour plusieurs réglages du script : la valeur est recopiée.
  const SAME = {
    cutServeLaps: ['jumpServeLaps', 'driveLaps'],
    cutStopGoSec: ['jumpStopGoSec', 'cutEscStopGoSec', 'jumpEscStopGoSec'],
    cutEscPenalty: ['jumpEscPenalty'],
    everySession: ['autoFormation']
  };
  // Sans effet dans le script ou remplacés : toujours la valeur d'origine.
  const FIXED = ['oneToGoSpline', 'accelZoneStart', 'greenLineSpline', 'bunchM', 'hideHudWhenAppOpen', 'jumpRollingCatch'];

  const sectionFields = s => s.fields.concat(s.fine || []);
  const fields = () => SECTIONS.flatMap(sectionFields);

  // Réglages enregistrés → page. notes : champs réunis dont les valeurs différaient.
  function load(saved, defaults) {
    const cfg = { ...defaults, ...(saved || {}) }, notes = [];
    if (rolling(cfg) && Number(cfg.jumpRollingCatch) === 0) cfg.jumpEnabled = 0;
    for (const [key, others] of Object.entries(SAME)) {
      if (key !== 'everySession' && others.some(k => String(cfg[k]) !== String(cfg[key]))) notes.push(fields().find(f => f[0] === key)[1]);
    }
    return { cfg: expand(cfg, defaults), notes };
  }
  // Page → réglages complets du script.
  function expand(cfg, defaults) {
    const out = { ...defaults, ...cfg };
    for (const [key, others] of Object.entries(SAME)) for (const k of others) out[k] = out[key];
    for (const k of FIXED) out[k] = defaults[k];
    return out;
  }

  window.GDSPRcSettings = { SECTIONS, SAME, FIXED, fields, load, expand };
})();
