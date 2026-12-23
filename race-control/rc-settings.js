/* GDSP Race Control — réglages du script rolling_start.lua dans un événement.
   Une douzaine de réglages clés, le reste sous « Avancé ». Valeurs par défaut et
   modèles : race-control/encoder.js (GDSPRaceEncoder). Listes de choix : mêmes
   valeurs que le Lua (contrôlées côté serveur par tools/race-control/presets.js). */
(function () {
  'use strict';
  const YES_NO = [['1', 'Oui'], ['0', 'Non']];
  const PEN = [['drive_through', 'Drive-through'], ['stop_and_go', 'Stop & go'], ['time_penalty', 'Temps ajouté'], ['slow_cut', 'Coupure des gaz'], ['teleport_pits', 'Retour au stand'], ['warn', 'Avertissement seulement']];
  const ESC = [['stop_and_go', 'Stop & go'], ['black_flag', 'Drapeau noir (DQ)'], ['teleport_pits', 'Retour au stand'], ['time_penalty', 'Temps ajouté en fin de course'], ['none', 'Aucune']];

  // [clé, libellé, type, choix | {min,max,step}]
  const KEY = [
    ['enabled', 'Départ lancé (sinon départ arrêté, pénalités gardées)', 'bool'],
    ['autoFormation', 'Formation lancée toute seule (sans !yellow)', 'bool'],
    ['formationMode', 'Formation', 'enum', [['2x2', 'Double file (2x2)'], ['1x1', 'File indienne (1x1)']]],
    ['startLength', 'Longueur de formation', 'enum', [['full', 'Tour complet'], ['short', 'Départ court']]],
    ['formationLaps', 'Tours de formation', 'num', { min: 1, max: 5, step: 1 }],
    ['paceKmh', 'Vitesse de formation (km/h)', 'num', { min: 40, max: 180, step: 1 }],
    ['greenTrigger', 'Drapeau vert', 'enum', [['both', 'Automatique + admin'], ['auto', 'Automatique seul'], ['manual', 'Admin seul']]],
    ['jumpEnabled', 'Détecter les départs anticipés', 'bool'],
    ['jumpPenaltyType', 'Pénalité de départ anticipé', 'enum', PEN],
    ['aiPaceMode', 'Pace car', 'enum', [['off', 'Aucune (safety car humaine)'], ['grid', 'Voiture IA de la grille'], ['any', 'Toute voiture qui correspond au nom'], ['ghost', 'Voiture fantôme (à installer par les pilotes)']]],
    ['aiPaceModel', 'Modèle du pace car fantôme', 'car']
  ];
  const ADVANCED = [
    ['Départ', [
      ['everySession', 'Départ lancé aussi en essais et qualif', 'bool'],
      ['poleSide', 'Côté de la pole', 'enum', [['left', 'Gauche'], ['right', 'Droite']]],
      ['shortMode', 'Départ court : déclencheur', 'enum', [['distance', 'Distance parcourue'], ['spline', 'Point fixe du circuit'], ['timer', 'Durée']]],
      ['shortDistanceM', 'Départ court : distance avant le vert (m)', 'num', { min: 80, max: 5000, step: 10 }],
      ['shortGreenSpline', 'Départ court : point du vert (0 à 1)', 'num', { min: 0.01, max: 0.98, step: 0.01 }],
      ['shortSec', 'Départ court : durée avant le vert (s)', 'num', { min: 5, max: 300, step: 1 }],
      ['limiterMode', 'Limiteur', 'enum', [['limiter', 'Doux'], ['hard', 'Strict'], ['off', 'Aucun (alertes seulement)']]],
      ['catchupKmh', 'Bonus pour rattraper (+ km/h)', 'num', { min: 0, max: 100, step: 1 }],
      ['fastKmh', 'Phase 1 : vitesse maxi (km/h)', 'num', { min: 40, max: 200, step: 1 }],
      ['fastPct', 'Phase 1 : longueur (% du tour)', 'num', { min: 25, max: 100, step: 1 }],
      ['slowKmh', 'Phase 2 : vitesse de regroupement (km/h)', 'num', { min: 30, max: 150, step: 1 }],
      ['bunchM', 'Groupe considéré comme regroupé (m)', 'num', { min: 20, max: 300, step: 1 }],
      ['targetGapM', 'Écart entre voitures (m)', 'num', { min: 6, max: 60, step: 1 }],
      ['speedTolKmh', 'Tolérance de vitesse (km/h)', 'num', { min: 1, max: 30, step: 1 }],
      ['rowAlignTolM', 'Tolérance d’alignement des rangées (m)', 'num', { min: 2, max: 25, step: 1 }],
      ['laneTolNorm', 'Tolérance de file (0,05 à 0,5)', 'num', { min: 0.05, max: 0.5, step: 0.01 }],
      ['oneToGoSpline', 'Point « 1 tour à faire » (0 à 1)', 'num', { min: 0.1, max: 0.96, step: 0.01 }],
      ['accelZoneStart', 'Début de la zone d’accélération (0 à 1)', 'num', { min: 0.2, max: 0.995, step: 0.005 }],
      ['greenLineSpline', 'Position de la ligne du vert (0 à 1)', 'num', { min: 0, max: 0.999, step: 0.001 }],
      ['autoGreenAt', 'Vert automatique à', 'enum', [['line', 'La ligne'], ['zone', 'L’entrée de la zone d’accélération']]],
      ['allowP1Green', 'Le leader peut lancer le vert', 'enum', YES_NO],
      ['launchGraceSec', 'Délai de grâce au lancement (s)', 'num', { min: 0, max: 20, step: 1 }],
      ['maxFormationSec', 'Durée maxi de formation (s, 0 = sans)', 'num', { min: 0, max: 600, step: 10 }]
    ]],
    ['Faux départ', [
      ['jumpStandingTolM', 'Mouvement toléré feux allumés (m)', 'num', { min: 0.2, max: 3, step: 0.1 }],
      ['jumpStandingMaxKmh', 'Vitesse tolérée feux allumés (km/h)', 'num', { min: 2, max: 15, step: 1 }],
      ['jumpRollingCatch', 'Pénalité aussi en départ lancé', 'enum', YES_NO],
      ['jumpStopGoSec', 'Durée du stop & go (s)', 'num', { min: 3, max: 60, step: 1 }],
      ['jumpServeLaps', 'À purger dans les X tours', 'num', { min: 1, max: 10, step: 1 }],
      ['jumpEscPenalty', '2e pénalité si non purgée', 'enum', ESC],
      ['jumpEscStopGoSec', 'Durée du 2e stop & go (s)', 'num', { min: 3, max: 60, step: 1 }],
      ['jumpTimePenaltySec', 'Temps ajouté (s)', 'num', { min: 5, max: 180, step: 1 }]
    ]],
    ['Safety car et pace car', [
      ['scFallback', 'Qui mène sans safety car en piste', 'enum', [['admin', 'Admin / Race Control'], ['p1', 'Leader + admin'], ['off', 'Safety car / commissaire seulement']]],
      ['safetyCarKey', 'Mots-clés safety car (voiture ou pilote)', 'text', { max: 40 }],
      ['aiPaceName', 'Pace car : nom reconnu en piste', 'text', { max: 40 }],
      ['aiPaceKmh', 'Pace car : vitesse (km/h)', 'num', { min: 30, max: 180, step: 1 }],
      ['aiPaceLeadM', 'Pace car : avance sur le peloton (m)', 'num', { min: 10, max: 200, step: 1 }],
      ['aiPaceInLap', 'Pace car en fin de formation', 'enum', [['1', 'Rentre au stand'], ['0', 'Reste en piste']]],
      ['aiPaceFollow', 'Vitesse du pace car', 'enum', [['1', 'Suit la vitesse des pilotes'], ['0', 'Fixe']]],
      ['aiPaceDriver', 'Qui pilote le pace car', 'enum', [['local', 'La voiture locale'], ['remote', 'Chaque client (expérimental)']]],
      ['aiPaceDryRun', 'Mode test (aucun pilotage)', 'enum', [['0', 'Non'], ['1', 'Oui']]]
    ]],
    ['Affichage', [
      ['hideHudWhenAppOpen', 'Masquer le HUD quand l’appli CM est ouverte', 'bool'],
      ['showStartBanner', 'Bandeau de départ', 'bool'],
      ['showCutCounter', 'Compteur de cuts', 'bool'],
      ['penaltyMode', 'Sanction de formation', 'enum', [['warn', 'Avertissement'], ['slow', 'Ralentissement'], ['drive', 'Drive-through'], ['off', 'Aucune']]],
      ['slowSec', 'Durée du ralentissement (s)', 'num', { min: 1, max: 15, step: 1 }],
      ['driveLaps', 'Drive-through à faire dans les X tours', 'num', { min: 1, max: 10, step: 1 }],
      ['debug', 'Mode débogage', 'bool']
    ]]
  ];

  // Cuts : un bouton marche/arrêt, trois choix, et la durée de la pénalité choisie
  // (dernier élément = pénalité pour laquelle le champ s'affiche).
  const CUTS = [
    ['cutWheelsMin', 'Ce qui compte comme un cut', 'enum', [['4', '4 roues dehors, ou une ligne franchie'], ['3', '3 roues dehors, ou une ligne franchie'], ['2', '2 roues dehors, ou une ligne franchie'], ['5', 'Seulement mes lignes de cut']]],
    ['cutMaxBeforePenalty', 'Cuts tolérés avant pénalité', 'num', { min: 0, max: 15, step: 1 }],
    ['cutPenaltyType', 'Pénalité', 'enum', PEN],
    ['cutStopGoSec', 'Durée du stop & go (s)', 'num', { min: 3, max: 60, step: 1 }, 'stop_and_go'],
    ['cutSlowSec', 'Durée de coupure des gaz (s)', 'num', { min: 1, max: 15, step: 1 }, 'slow_cut'],
    ['cutTimePenaltySec', 'Temps ajouté (s)', 'num', { min: 2, max: 120, step: 1 }, 'time_penalty'],
    ['cutEverySession', 'Compter aussi en essais et qualif', 'bool']
  ];
  const CUTS_FINE = [
    ['cutUseKunosInvalid', 'Sortie de piste jugée par', 'enum', [['0', 'Les roues dehors'], ['1', 'Le tour invalidé par AC']]],
    ['cutMinDurationSec', 'Durée mini hors piste (s)', 'num', { min: 0.1, max: 2, step: 0.05 }],
    ['cutMinSpeedKmh', 'Vitesse mini pour compter (km/h)', 'num', { min: 10, max: 120, step: 1 }],
    ['cutCooldownSec', 'Délai anti-double comptage (s)', 'num', { min: 1, max: 15, step: 0.5 }],
    ['cutRepeatEvery', 'Puis pénalité tous les N cuts (0 = même quota)', 'num', { min: 0, max: 10, step: 1 }],
    ['cutServeLaps', 'À purger dans les X tours', 'num', { min: 1, max: 10, step: 1 }],
    ['cutEscPenalty', '2e pénalité si non purgée', 'enum', ESC],
    ['cutEscStopGoSec', 'Durée du 2e stop & go (s)', 'num', { min: 3, max: 60, step: 1 }],
    ['cutFinishTimeSec', 'Temps ajouté si non purgée à l’arrivée (s)', 'num', { min: 5, max: 180, step: 1 }],
    ['cutDisabledZones', 'Virages sans cut (plages 0-1, ex. 0.120-0.180,0.540-0.600)', 'text', { max: 4000 }]
  ];

  window.GDSPRcSettings = { KEY, CUTS, CUTS_FINE, ADVANCED };
})();
