/* GDSP front — multi-championnat avec rétrocompatibilité backend legacy.
 * Si le backend expose /api/events → mode multi avec hub et sélecteur d'événement.
 * Sinon (backend actuel en ligne) → mode legacy, exactement comme avant. */

// ---------- Global state ----------
const LEGACY_DEFAULT_SLUG = 'lola-t290-2026';
const ACTIVE_LOLA_SLUG = 'lola-t290-gdsp-championnat-2026';
const GLOBAL_MIN_RACES = 5;           // nombre minimum de courses pour être classé au Global
let globalHidden = {};                // id -> true : pilote exclu du classement global par l'admin
let deletedEventSlugs = {};           // slug -> true : événements supprimés par l'admin
let backendError = '';
let backendMulti = null;          // null=pending, true=multi, false=legacy
let events = [];                  // liste des événements (multi seulement)
let currentSlug = null;
let eventContext = null;          // {slug,name,kind,pointsConfig,data}
let ahConfig = null;              // {server, uuid} when event is bound to an AH championship
let page='accueil', ranktab='pilotes', eventtab='resultats', round=0, sessionIndex=1, driverId='', globalDriverId='', compareA='', compareB='';
let sessions=[], penMap={}, manualDrivers=null, customCalendar=null;
let analysisDriverId='';
let adminAuth=false, adminUser='', adminTab='desk', selectedRaceAdj=null;
let commissionIncidentSession='', commissionIncidentPilot='';
// Les anciens jetons persistants ne sont plus réutilisés : reconnexion requise.
localStorage.removeItem('gdsp_admin_token');
sessionStorage.removeItem('gdsp_admin_token');
// Indicateur d’interface uniquement : aucun secret dans le JavaScript.
let adminToken=null;
const authFetch=(...args)=>window.gdspAuth.fetch(...args);
const app=document.getElementById('app');

// ---------- Sortes d'événements et poids Global ----------
const EVENT_KINDS=[
  {id:'championship',label:'GDSP Super Series',plural:'GDSP Super Series',hubTitle:'GDSP Super Series',tag:'GDSP SUPER SERIES',banner:'GDSP SUPER SERIES · EN COURS',upcoming:'GDSP SUPER SERIES · À VENIR',cls:'live',coef:1},
  {id:'endurance',label:'GDSP World Series',plural:'GDSP World Series',hubTitle:'GDSP World Series',tag:'GDSP WORLD SERIES',banner:'GDSP WORLD SERIES · EN COURS',upcoming:'GDSP WORLD SERIES · À VENIR',cls:'endurance',coef:1},
  {id:'cup',label:'GDSP Cup Series',plural:'GDSP Cup Series',hubTitle:'GDSP Cup Series',tag:'GDSP CUP SERIES',banner:'GDSP CUP SERIES · EN COURS',upcoming:'GDSP CUP SERIES · À VENIR',cls:'cup',coef:0.75},
  {id:'annual',label:'Course annuelle',plural:'Courses annuelles',hubTitle:'Courses annuelles',tag:'COURSE ANNUELLE',banner:'COURSE ANNUELLE · EN COURS',upcoming:'COURSE ANNUELLE · À VENIR',cls:'cup',coef:1},
  {id:'open',label:'Open',plural:'Opens',hubTitle:'Opens & week-ends',tag:'OPEN',banner:'OPEN GDSP',upcoming:'OPEN À VENIR',cls:'open',coef:0.5},
  {id:'fiesta',label:'Fiesta',plural:'Fiestas',hubTitle:'Fiestas',tag:'FIESTA',banner:'FIESTA GDSP',upcoming:'FIESTA À VENIR',cls:'fiesta',coef:0},
  {id:'trackday',label:'Trackday',plural:'Trackdays',hubTitle:'Trackdays',tag:'TRACKDAY',banner:'TRACKDAY GDSP',upcoming:'TRACKDAY À VENIR',cls:'trackday',coef:0},
  {id:'archive',label:'Archive',plural:'Archives',hubTitle:'Saisons archivées',tag:'ARCHIVE',banner:'SAISON ARCHIVÉE',upcoming:'SAISON ARCHIVÉE',cls:'archive',coef:1}
];
const EVENT_KIND_MAP=Object.fromEntries(EVENT_KINDS.map(k=>[k.id,k]));
function eventKindMeta(kind){return EVENT_KIND_MAP[kind]||EVENT_KIND_MAP.championship;}
function eventKindTagHtml(kind,opts={}){
  const m=eventKindMeta(kind);
  let txt=m.tag;
  if(opts.banner)txt=opts.upcoming&&m.upcoming?m.upcoming:m.banner;
  else if(opts.admin&&kind==='archive')txt='ARCHIVÉ';
  return `<span class="tag ${m.cls}">${txt}</span>`;
}
function formatGlobalCoef(val){
  const n=Number(val);
  if(!Number.isFinite(n))return '1.0';
  return Number.isInteger(n*10)?n.toFixed(1):String(n);
}
const NO_COMMISSION_KINDS=new Set(['open','fiesta','trackday']);
function eventCommissionMode(ev){
  const ctx=ev||eventContext;
  if(!ctx||typeof ctx!=='object')return 'none';
  const kind=String(ctx.kind||'championship').toLowerCase();
  if(NO_COMMISSION_KINDS.has(kind))return 'none';
  if(ctx.data&&ctx.data.eventInfo&&ctx.data.eventInfo.noCommission===true)return 'none';
  if(kind==='archive')return 'archive';
  return 'active';
}
function countEventDecisions(pm){
  if(!pm||typeof pm!=='object')return 0;
  let n=0;
  for(const k in pm){
    const a=pm[k];
    if(!a||typeof a!=='object')continue;
    if(k.startsWith('champ:')){if(Number(a.pointsDelta))n++;continue;}
    if(a.warning||a.dq||a.dnf||a.dns||(typeof a.timeAdd==='number'&&a.timeAdd!==0)||a.conduct)n++;
  }
  return n;
}
function eventGlobalWeight(ev){
  const raw=ev&&ev.points_config&&ev.points_config.globalCoef;
  if(raw!==undefined&&raw!==null&&raw!==''){
    const n=Number(raw);
    if(Number.isFinite(n)&&n>=0)return n;
  }
  return eventKindMeta(ev&&ev.kind).coef;
}

// ---------- Points config par défaut (Lola T290 2026) ----------
const DEFAULT_POINTS = {
  pointsScale: [41,38,35,32,30,28,26,24,22,20,18,17,16,15,14,13,12,11,10,9,8,7,6,5,4,3,2,1],
  polePoints: 1,
  // Meilleur tour en course : points ajoutés au championnat (0 = aucun).
  fastestLapPoints: 0,
  doubleLongRaces: true,
  longRaceMinutes: 60,
  minPercentDistance: 0.75,
  jokerCount: 5,
  globalCoef: 1.0
};
function pointsConfig(){
  const ev=eventContext&&eventContext.pointsConfig||{};
  const cfg=Object.assign({},DEFAULT_POINTS,ev);
  // Barème importé depuis un championnat AssettoHosting : son bonus « BestLap » est le point
  // du meilleur tour, appliqué tant que l'événement ne définit pas lui-même fastestLapPoints.
  if(!(Number(cfg.fastestLapPoints)>0)&&Number(ev.bestLapPoints)>0)cfg.fastestLapPoints=Number(ev.bestLapPoints);
  return cfg;
}
function shouldDropWorstJoker(){
  const slug=eventContext&&eventContext.slug;
  return slug==='lola-t290-gdsp-championnat-2026'||slug==='lola-t290-2026';
}
// Le classement Joker est activé ou non par événement (réglage explicite du barème).
// Sans réglage explicite : activé pour le Lola (pire manche décomptée) ou si un nombre
// de meilleures manches est configuré ; désactivé pour les Opens, Fiestas et Trackdays.
const JOKERLESS_KINDS=['open','fiesta','trackday'];
function jokerEnabledFor(ev,cfg){
  const c=cfg||{};
  if(typeof c.jokerEnabled==='boolean')return c.jokerEnabled;
  const slug=ev&&ev.slug;
  if(!slug||slug===LEGACY_DEFAULT_SLUG||slug===ACTIVE_LOLA_SLUG)return true;
  if(ev&&JOKERLESS_KINDS.includes(ev.kind))return false;
  return Number(c.jokerCount)>0;
}
function jokerEnabled(){
  return jokerEnabledFor(eventContext||{slug:LEGACY_DEFAULT_SLUG},pointsConfig());
}
function jokerTotal(roundScores){
  const scores=Array.isArray(roundScores)?roundScores.filter(Number.isFinite):[];
  const configured=Number(pointsConfig().jokerCount)||0;
  const keep=shouldDropWorstJoker()
    ?(scores.length>1?scores.length-1:scores.length)
    :(configured>0?Math.min(configured,scores.length):scores.length);
  return [...scores].sort((a,b)=>b-a).slice(0,keep).reduce((sum,n)=>sum+n,0);
}
function jokerTabLabel(){
  if(shouldDropWorstJoker())return 'Pilotes · Joker';
  const count=Number(pointsConfig().jokerCount)||0;
  return `Pilotes · ${count||'toutes'} meilleures manches`;
}
function jokerDescription(){
  if(shouldDropWorstJoker())return 'Le plus faible total de manche est écarté du cumul Joker dès que deux manches sont disponibles ; toutes les manches restent affichées.';
  const count=Number(pointsConfig().jokerCount)||0;
  return count?`Les ${count} meilleurs totaux de manche sont conservés.`:'Toutes les manches sont conservées.';
}
// Résumé lisible du barème réellement appliqué aux classements de cet événement.
function appliedBaremeLabel(){
  const cfg=pointsConfig();
  const scale=Array.isArray(cfg.pointsScale)?cfg.pointsScale:DEFAULT_POINTS.pointsScale;
  return [
    `échelle ${scale.slice(0,5).join('/')}… (${scale.length} places)`,
    `pole +${Number(cfg.polePoints)||0}`,
    `meilleur tour en course ${Number(cfg.fastestLapPoints)>0?'+'+cfg.fastestLapPoints:'aucun'}`,
    `${Math.round((cfg.minPercentDistance||0.75)*100)} % de distance`,
    cfg.doubleLongRaces!==false?'course unique 1 h ×2':'course unique 1 h ×1',
    jokerEnabled()?`Joker : ${Number(cfg.jokerCount)>0?cfg.jokerCount+' meilleures manches':'toutes les manches'}`:'sans Joker'
  ].join(' · ');
}
// Détenteur du meilleur tour en course parmi les pilotes classés (même règle que le moteur).
function raceFastestLapHolder(s){
  if(!s||s.type!=='RACE')return null;
  const cfg=pointsConfig(),minPct=cfg.minPercentDistance||0.75;
  const arr=typeof sortSession==='function'?sortSession(s):(s.results||[]);
  const isDQ=p=>p._dq||p.comDNS||p.comDQ||p.disqualified;
  const timed=p=>Number.isFinite(p._t)&&p._t<1e18;
  let wl=0,wt=1e18;
  for(const x of arr){if(isDQ(x)||!timed(x))continue;const L=x.laps||0;if(L>wl||(L===wl&&x._t<wt)){wl=L;wt=x._t;}}
  const anyBest=arr.some(x=>Number.isFinite(x.best)&&x.best>0);
  const pts=Math.max(0,Number(cfg.fastestLapPoints)||0);
  if(!wl)return {id:null,best:0,anyBest,pts,winnerLaps:0};
  const ml=Math.max(1,Math.ceil(wl*minPct));
  let best=Infinity,id=null;
  for(const x of arr){if(isDQ(x)||!timed(x)||(x.laps||0)<ml)continue;if(Number.isFinite(x.best)&&x.best>0&&x.best<best){best=x.best;id=x.id;}}
  return {id,best:Number.isFinite(best)?best:0,anyBest,pts,winnerLaps:wl};
}
// Diagnostic administrateur : qui reçoit le point du meilleur tour, course par course.
function fastestLapDiagnosis(){
  const cfg=pointsConfig(),fl=Math.max(0,Number(cfg.fastestLapPoints)||0);
  const parts=[];
  rounds().forEach((r,j)=>{
    (r.sessions||[]).forEach((s,sj)=>{
      if(!s||s.type!=='RACE')return;
      const h=raceFastestLapHolder(s);
      const who=h.id?(allDrivers().find(d=>d.id===h.id)||{}).name||'pilote':'';
      parts.push(`M${j+1} · course ${sj}: `+(h.id
        ?`${who} (${fmt(h.best)}) → ${fl?'+'+fl+' pt':'bonus à 0 dans le barème'}`
        :(h.winnerLaps?(h.anyBest?'aucun pilote classé avec un meilleur tour':'aucun meilleur tour enregistré (champ « best » absent)'):'aucun classé')));
    });
  });
  return `Barème : meilleur tour en course = ${fl?'+'+fl+' pt par course (parmi les pilotes classés)':'aucun'}. `+(parts.length?parts.join(' · '):'Aucune course importée.');
}

// ---------- Helpers génériques ----------
const labelsLegacy={accueil:'Accueil',classement:'Classements',manches:'Résultats',pilotes:'Pilotes',admin:'Administration'};
const labelsHub={accueil:'Accueil',global:'Pilotes',classement:'Classements',manches:'Résultats',pilotes:'Pilotes',admin:'Administration'};
function pageKey(){
  if(!backendMulti)return page;
  // 'accueil' et 'hub' désignent tous les deux la page d'accueil du championnat courant
  if(page==='accueil'||page==='hub')return 'accueil';
  return page;
}
function labels(){return backendMulti?labelsHub:labelsLegacy}
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

// --- Icônes SVG inline --------------------------------------------------------------
// Dessinées au trait, à la couleur du texte : elles remplacent les emoji des liens et des
// libellés, pour un rendu net à toutes les tailles et cohérent avec la charte GDSP.
// Icônes du site : pictogrammes plats Fluent Emoji (Microsoft, licence MIT, voir assets/icons/LICENSE),
// enregistrés dans /assets/icons et affichés en <img> pour être mis en cache par le navigateur.
const GDSP_ICONS={
  book:'book',            // règlement : livre ouvert
  palette:'palette',      // pack de skins : palette
  download:'download',    // téléchargement : corbeille de réception
  chat:'chat',            // Discord : bulle de dialogue
  scale:'scale',          // commission : balance
  calendar:'calendar',    // rendez-vous : calendrier
  trophy:'trophy',        // vainqueur : trophée
  play:'play',            // replay : bouton lecture
  server:'server',        // serveur : écran
  stopwatch:'stopwatch',  // live timing : chronomètre
  ticket:'ticket',        // inscription : ticket
  flag:'flag',            // circuit : drapeau à damier
  car:'car',              // voiture : voiture de course
  link:'link'             // lien générique
};
function gdspIcon(name,cls=''){
  const file=GDSP_ICONS[name];
  return file?`<img class="gdsp-icon ${cls}" src="/assets/icons/${file}.svg" alt="" aria-hidden="true" decoding="async">`:'';
}
const date=x=>new Date(x).toLocaleDateString('fr-FR',{day:'numeric',month:'long',year:'numeric'});
function signed(x){return x===null||x===undefined||!isFinite(x)?'—':`${x>0?'+':''}${Number(x).toFixed(1)}`}
function track(x){return ({'mt-tremblant_69':'Mont-Tremblant','riverside':'Riverside','sebring_90s':'Sebring','mid_ohio':'Mid-Ohio'})[x]||x}
// Level badge images (circular pin style, one car per GDSP championship/open)
const LVL_BADGES={1:{webp:'/assets/lvl1-elite.webp',png:'/assets/lvl1-elite.png'},2:{webp:'/assets/lvl2-confirme.webp',png:'/assets/lvl2-confirme.png'},3:{webp:'/assets/lvl3-inter.webp',png:'/assets/lvl3-inter.png'},4:{webp:'/assets/lvl4-debut.webp',png:'/assets/lvl4-debut.png'}};
function levelBadge(level,size){const badge=LVL_BADGES[level];return badge?`<picture style="width:${size}px;height:${size}px;display:inline-block;vertical-align:middle"><source type="image/webp" srcset="${badge.webp}?v=27"><img class="lvl-badge" src="${badge.png}?v=26" alt="Niveau ${level}" width="${size}" height="${size}" loading="lazy" style="width:${size}px;height:${size}px;border-radius:50%;display:inline-block;vertical-align:middle"></picture>`:`<span class="tag lvl lvl-${level}">${level}</span>`}
const PROFILE_TIPS={
  regularite:`<b>Régularité (Race Consistency)</b><br>Écart moyen entre chaque tour et le <b>meilleur tour</b> du pilote sur la course (en secondes).<br>Le 1<sup>er</sup> tour et les tours aux stands / lents (&gt; 21 s plus lent que le meilleur tour) sont exclus.<br>Plus l'écart moyen est petit, plus le score est élevé.<br><i>Méthode iRacing — best minus average non-best.</i>`,
  regulariteGlobal:`<b>Rythme (Race Consistency)</b><br>Écart moyen entre chaque tour et le <b>meilleur tour</b> du pilote sur chaque course (1<sup>er</sup> tour et tours &gt; +21 s exclus), comparé au plateau de chaque course.<br>Moyenne sur les courses retenues parmi les 40 dernières participations, sans pondération temporelle.`,
  propreteGlobal:`<b>Propreté GLOBAL</b><br>Examen Commission en priorité : avertissement 5, légère 10, importante 20, grave 35, DQ de conduite 50 ; attente / place rendue validée : retrait ÷ 2, sauf faute grave, DQ de conduite ou acte volontaire.<br><b>Sinon, détection automatique GDSP</b> : chaque cut +2 (pénalité serveur à partir de 3 cuts en double course / 5 en format 1 h) ; choc arrière à fort delta de vitesse avec ≥ 1,5 s perdue pour la victime → retrait = secondes perdues ÷ 2 ; côte à côte → non comptabilisé ; touchette &lt; 1,5 s → 0.<br><b>Sauf si la voiture heurtée (A) revenait en piste dangereusement</b> — auquel cas la faute est à A : non détectable automatiquement, seule la Commission tranche à l’examen.<br>Les 40 courses restent prises en compte, même les jokers. Une décision non qualifiée : donnée indisponible, jamais convertie. Axe entièrement absent = 50 (neutre). Real Penalty non importé.`,
  proprete:`<b>Propreté</b><br>Détection automatique des incidents en course (Option 3) :<br>• <b>Choc arrière</b> : la voiture qui tape de l’arrière avec un fort delta de vitesse est fautive. Si la victime perd ≥ 1,5 s sur son rythme : retrait = (secondes perdues) ÷ 2 au pilote responsable.<br>• <b>Sauf si la voiture heurtée (A) revient en piste dangereusement</b> après une sortie : la faute est alors attribuée à la voiture A (rentrée dangereuse). Non détectable automatiquement — laissé à l’appréciation de la Commission, qui peut corriger l’examen.<br>• <b>Touchette</b> &lt; 1,5 s de perte pour l’adversaire → 0.<br>• <b>Côte à côte</b> / choc latéral (|Z| ≥ 1,0 m) → non comptabilisé pour les deux pilotes.<br>• <b>Choc arrière franc</b> : |X| ≥ 0,4 m et |Z| &lt; 1,0 m.<br>• <b>Cuts de piste</b> : +1 point par cut. Le serveur pénalise à partir de <b>3 cuts en double course</b> (2 × 25 min) et <b>5 cuts en format 1 h</b> ; les cuts comptent avant toute pénalité serveur.<br>100 = aucun incident responsable détecté. La propreté GLOBAL repose sur les décisions Commission (examen incident par incident), la détection sert d’indication.`,
  vitesse:`<b>Vitesse au tour</b><br>Basé sur le <b>meilleur tour du week-end</b> (meilleur temps entre <b>Q</b>ualification et toutes les courses <b>R</b> de la manche).<br>Le badge <b>Q</b> ou <b>R</b> dans l'encadré Analyse du rythme indique où ce meilleur temps a été réalisé.<br>100 = pilote le plus rapide du plateau sur le week-end.`,
  resultats:`<b>Résultats</b><br>Basé sur la position finale après pénalités Commission :<br>• 1 pilote → 50 · 2 pilotes : 55 / 45<br>• Entre 2 et 28 pilotes : l'écart entre le 1<sup>er</sup> et le dernier augmente linéairement de 10 à 100 pts (milieu = 50)<br>• 28+ pilotes : 100 au vainqueur, 0 au dernier (linéaire)<br>• DNF / DNS / DQ → <b>0</b>.<br>Arrondi à 1 décimale.`,
  progression:`<b>Progression</b><br>Pente de régression linéaire du classement par week-end en fonction du temps, toutes compétitions confondues.<br>100 = plus forte amélioration ; 0 = plus forte régression.<br>Moins de 3 week-ends → 50 (neutre).`,
  scoreEvent:`<b>Score &amp; Niveau événement</b><br>Moyenne sur 100 des quatre critères (Régularité, Propreté, Vitesse au tour, Résultats) calculés par week-end sur cet événement.<br>Répartition en 4 niveaux par quartiles (Niveau 4 = top 25 % sur l'événement). Minimum 2 manches exploitables.`,
  niveauGlobal:`<b>Niveau GLOBAL Discord</b><br>Niveau selon le score GLOBAL arrondi : 0–40 Débutant · 41–60 Intermédiaire · 61–80 Confirmé · 81–100 Élite. Score sur les 40 dernières courses disputées, tous événements confondus. Dès 40 : 37 meilleures retenues pour rythme, vitesse et résultats ; propreté sur les 40.<br>Minimum 5 courses pour apparaître ; provisoire avant 40, données partielles tant que les examens de propreté sont incomplets.`,
  courses:`<b>Courses disputées</b><br>Nombre de sessions de course (RACE) enregistrées pour ce pilote.`,
  bestPos:`<b>Meilleur résultat</b><br>Meilleure position obtenue à l'arrivée d'une course (après pénalités Commission).`,
  avgPos:`<b>Position moyenne</b><br>Moyenne des positions d'arrivée sur l'ensemble des courses disputées.`,
  delta:`<b>Places gagnées / course (Δ)</b><br>Écart entre la position sur la grille de départ et la position finale à l'arrivée (Grille − Arrivée).<br>Positif = places gagnées en course ; négatif = places perdues.`,
  collisions:`<b>Collisions</b><br>Contacts voiture-contre-voiture enregistrés par le serveur Assetto Corsa durant la course (donnée brute serveur).`,
  sigma:`<b>Δ rythme (Race Consistency)</b><br>Écart moyen au meilleur tour du pilote sur la course (en secondes), en excluant le 1<sup>er</sup> tour et les tours aux stands / lents (&gt; +21 s).<br>Plus cette valeur est petite, plus le rythme du pilote a été régulier.`,
  meilleurWE:`<b>Meilleur tour du week-end</b><br>Meilleur chrono absolu signé par le pilote sur la manche, entre la Qualification (badge vert <b>Q</b>) et les Courses (badge rouge <b>R</b>).`,
  pitExclu:`<b>Tours exclus (Pit / lents)</b><br>Nombre de tours écartés du calcul de régularité au-delà du 1<sup>er</sup> tour : passages aux stands ou grosses sorties (&gt; 21 s plus lent que le meilleur tour).`,
  quatreCriteres:`<b>4 critères (0–100)</b><br>De gauche à droite : <b>Rythme</b>, <b>Propreté</b>, <b>Vitesse</b> et <b>Résultats</b>.<br>Survole chaque mini-barre pour voir le détail du critère.`
};
function gdspTip(html,mod=''){return `<span class="gdsp-tip${mod?' '+mod:''}" tabindex="0"><i class="gdsp-i">?</i><span class="gdsp-bubble">${html}</span></span>`}

function isEventPage(p){return p==='event'||p==='classement'||p==='manches'||p==='pilotes'||p==='circuit'||p==='voiture'||p==='replay'||p==='galerie'||p==='decisions'}
function nav(){
  const activeTop=(page==='gpilote'||page==='global'||page==='annuaire')?'global'
    :(page==='hub'||page==='accueil')?'accueil'
    :isEventPage(page)?'event'
    :page;
  const evObj=(eventContext&&eventContext.name?eventContext:null)
    ||events.find(e=>e.slug===currentSlug)
    ||events.find(e=>e.kind==='championship')
    ||events.find(e=>e.kind!=='archive')
    ||events[0];
  const evTabName=(evObj&&evObj.name)?evObj.name:'International Series Lola T290';
  const navCommSlug=currentSlug&&eventCommissionMode(eventContext||evObj)==='active'?currentSlug:'';
  document.getElementById('nav').innerHTML=
    `<button class="${activeTop==='accueil'?'active':''}" onclick="go('accueil')">ACCUEIL</button>`
    +(backendMulti?`<button class="${activeTop==='global'?'active':''}" onclick="go('global')">PILOTES</button>`:'')
    +(backendMulti?`<button class="${activeTop==='trophees'?'active':''}" onclick="go('trophees')">HALL OF FAME</button>`:'')
    +`<button class="nav-event-tab ${activeTop==='event'?'active':''}" onclick="go('event')"><span class="nav-ev-kicker">Événement</span><span class="nav-ev-title">${esc(navEventTitle(evTabName))}</span></button>`
    +(hasLiveTiming?`<a class="nav-link nav-live" href="/live-timing" title="Suivi en direct d'un serveur Assetto Corsa"><span class="nav-live-dot"></span>LIVE</a>`:'')
    +`<a class="nav-link" href="/commission${navCommSlug?'?event='+encodeURIComponent(navCommSlug):''}" title="Commission de course : suivi des avertissements, décisions et réclamations">COMMISSION</a>`
    +`<button class="${activeTop==='admin'?'active':''}" onclick="go('admin')">ADMINISTRATION</button>`;
  renderEventSwitcher();
}
// Onglet LIVE. Par défaut TOUJOURS visible : la page /live-timing explique
// elle-même ce qu'il faut faire si aucun serveur n'est branché, et le lien
// reste utile sur une machine où le live n'est pas encore configuré.
// LIVE_TIMING_NAV=auto → ne l'afficher que si /api/live/config répond.
const LIVE_NAV_MODE=String((window.GDSP_LIVE_NAV||'always')).toLowerCase();
let hasLiveTiming=LIVE_NAV_MODE==='auto'?null:true;
async function detectLiveTiming(){
  if(hasLiveTiming!==null)return hasLiveTiming;
  try{
    // Certains hébergements statiques répondent 200 avec le HTML du site sur
    // toute URL : on n'accepte qu'une vraie réponse JSON.
    const r=await authFetch('/api/live/config',{cache:'no-store',headers:{Accept:'application/json'}});
    if(!r.ok)throw new Error('HTTP '+r.status);
    const type=String(r.headers.get('content-type')||'');
    if(!/json/i.test(type))throw new Error('pas du JSON');
    const j=await r.json();
    hasLiveTiming=!!j&&j.enabled!==false;
  }catch(e){hasLiveTiming=false}
  return hasLiveTiming;
}
// ---------- Historique du navigateur (Retour / Avant) ----------
// Chaque changement de vue — page, onglet d'événement, sous-onglet des Classements ou des
// Résultats, fiche pilote, espace d'administration, événement sélectionné — devient une entrée
// d'historique portant l'état complet : Retour et Avant retrouvent la vue exacte, pas seulement
// la dernière URL d'événement. Un rendu qui ne change pas la vue (chargement de données,
// actualisation, même onglet cliqué deux fois) n'ajoute rien ; la première entrée du chargement
// est reprise (remplacée) plutôt que dupliquée. Les URL publiques restent celles du serveur :
// '/', '/evenements/<slug>' et '/evenements/<slug>/(circuit|voiture|replay|galerie)'.
let navHold=false;
function navSnapshot(){
  return {v:1,slug:(eventContext&&eventContext.slug)||currentSlug||'',page,ranktab,eventtab,driverId,globalDriverId,eventSheetTab,adminTab,eventsSubTab};
}
function navSame(a,b){
  if(!a||!b||a.v!==1||b.v!==1)return false;
  for(const k of ['slug','page','ranktab','eventtab','driverId','globalDriverId','eventSheetTab','adminTab','eventsSubTab'])if(String(a[k]||'')!==String(b[k]||''))return false;
  return true;
}
function navUrl(s){
  if((s.page==='hub'||s.page==='accueil')&&backendMulti)return '/';
  if(isEventPage(s.page)&&s.slug)return '/evenements/'+encodeURIComponent(s.slug)+((s.page==='circuit'||s.page==='voiture'||s.page==='replay'||s.page==='galerie')?'/'+s.page:'');
  return null;
}
function navRestore(st){
  const str=v=>typeof v==='string'?v:'';
  page=str(st.page)||'accueil';ranktab=str(st.ranktab)||'pilotes';eventtab=str(st.eventtab)||'resultats';
  driverId=str(st.driverId);globalDriverId=str(st.globalDriverId);eventSheetTab=str(st.eventSheetTab)||'settings';
  adminTab=str(st.adminTab)||'desk';eventsSubTab=st.eventsSubTab==='editor'?'editor':'catalog';
}
// Après chaque rendu : la vue courante devient l'entrée courante de l'historique.
function navSync(){
  if(navHold||!window.history||typeof window.history.pushState!=='function')return;
  const st=navSnapshot(),cur=window.history.state;
  if(navSame(st,cur))return;
  const url=navUrl(st)||(window.location?window.location.pathname+(window.location.search||'')+(window.location.hash||''):null);
  try{if(cur)window.history.pushState(st,'',url);else window.history.replaceState(st,'',url);}catch(_){}
}
async function go(x){
  // Pré-charger un événement par défaut si on va sur une page événementielle (event/classement/manches/pilotes)
  // sans avoir d'eventContext (ex: on arrive sur un lien profond, ou on clique sur l'onglet Événement depuis le hub).
  const eventPages=['event','classement','manches','pilotes','circuit','voiture','replay','galerie'];
  if(backendMulti && eventPages.includes(x) && !eventContext){
    const last=localStorage.getItem('gdsp_last_event');
    const target=events.find(e=>e.slug===last)||events.find(e=>e.kind==='championship')||events.find(e=>e.kind!=='archive')||events[0];
    if(target){
      app.innerHTML=`<div class="panel"><p class="note">Chargement du championnat…</p></div>`;
      nav();
      try{await loadEvent(target.slug)}catch(e){}
    }
  }
  if(x==='event'||x==='classement'||x==='manches'||x==='circuit'||x==='voiture'||x==='replay'||x==='galerie')driverId='';
  page=x;window.scrollTo(0,0);
  // 'accueil' et 'hub' = la VRAIE page d'accueil GDSP (hero 65/35, Règlements, Stats, Discord) en mode multi
  if((x==='accueil'||x==='hub')&&backendMulti){page='hub';render();return}
  if(['global','gpilote','annuaire','trophees'].includes(x)&&backendMulti){
    app.innerHTML=`<div class="panel"><p class="note">Chargement des données de tous les événements…</p></div>`;
    nav();
    try{await loadAllEventsData();render()}
    catch(e){
      console.error('go global error:',e);
      app.innerHTML=`<div class="panel"><p class="note" style="color:#9c3021">✗ Erreur de chargement : ${esc(e.message||e)}</p></div>`;
    }
    return;
  }
  render();
}
// Retour à la page d'accueil GDSP (appelé par le logo GDSP et le bouton Accueil)
function goHome(){go('accueil')}
function setEventSubTab(tab){
  if(!isEventPage(tab))return;
  if(page==='circuit'&&tab==='manches'&&rounds().length)round=Math.max(0,Math.min(rounds().length-1,circuitRound()-1));
  if(page==='manches'&&tab==='circuit')localStorage.setItem(CIRCUIT_ROUND_KEY,String(round+1));
  if(tab!=='pilotes')driverId='';
  page=tab;
  render();
}
function openEventRoundResult(rIdx){
  const rs=rounds();
  round=(rIdx>=0&&rIdx<rs.length)?rIdx:0;
  sessionIndex=(rs[round]&&rs[round].sessions.length>1)?1:0;
  eventtab='resultats';
  driverId='';
  page='manches';
  render();
  window.scrollTo(0,0);
}
function openEventDriver(did){
  if(!did)return;
  driverId=did;
  page='pilotes';
  render();
  window.scrollTo(0,0);
}

function renderEventSwitcher(){
  const sw=document.getElementById('event-switcher');
  const tr=document.getElementById('topRight');
  if(!backendMulti){sw.innerHTML='';tr.textContent='INTERNATIONAL SERIES · LOLA T290';return}
  if(!events.length){sw.innerHTML='';tr.textContent='GDSP';return}
  // L'événement courant est affiché ; sur la page d'accueil hub → "GENTLEMAN DRIVERS PROJECT"
  const ev=events.find(e=>e.slug===currentSlug);
  if(['global','gpilote','annuaire','trophees'].includes(page)){
    tr.textContent=page==='trophees'?'HALL OF FAME':'PILOTES';
  }else if(page==='hub'){
    tr.textContent='GENTLEMAN DRIVERS PROJECT';
  }else{
    const nameOf=x=>x&&typeof x.name==='string'?x.name:'';
    tr.textContent=ev?nameOf(ev).toUpperCase():(events[0]?nameOf(events[0]).toUpperCase():'GDSP');
  }
  // Sélecteur toujours visible pour pouvoir changer d'événement depuis n'importe quelle page
  const groups=EVENT_KINDS.map(k=>{
    const arr=events.filter(e=>e.kind===k.id);
    return {id:k.id,label:k.plural,arr:k.id==='archive'?sortArchivesByEventDate(arr):arr};
  });
  const grp=(g)=>{
    if(!g.arr.length)return '';
    if(g.id==='archive'){
      const yearGroups=groupArchivesByYear(g.arr);
      const opts=[];
      for(const yg of yearGroups){
        if(yg.year)opts.push(`<option value="" disabled class="archive-year-sep">── ${esc(yg.year)} ──</option>`);
        else if(yearGroups.length>1)opts.push(`<option value="" disabled class="archive-year-sep">── Sans date ──</option>`);
        for(const e of yg.items)opts.push(`<option value="${esc(e.slug)}" ${e.slug===currentSlug?'selected':''}>${esc(e.name)}</option>`);
      }
      return `<optgroup label="${g.label}">${opts.join('')}</optgroup>`;
    }
    return `<optgroup label="${g.label}">${g.arr.map(e=>`<option value="${esc(e.slug)}" ${e.slug===currentSlug?'selected':''}>${esc(e.name)}</option>`).join('')}</optgroup>`;
  };
  // N'afficher le sélecteur que s'il y a plusieurs événements (ou au moins un + archives)
  const totalEvents=groups.reduce((s,g)=>s+g.arr.length,0);
  if(totalEvents<2){sw.innerHTML='';return}
  sw.innerHTML=`<select onchange="switchEvent(this.value)"><option value="">— Changer d’événement —</option>${groups.map(grp).join('')}</select>`;
}

async function switchEvent(slug){
  if(!slug){goHome();return} // choix "— Changer…" vide → retour accueil GDSP
  await loadEvent(slug);
  page='event'; // ouvrir sur l'onglet Accueil de l'événement sélectionné
  round=0;sessionIndex=1;driverId='';compareA='';compareB='';ranktab='pilotes';
  render();window.scrollTo(0,0);
}

// ---------- API helpers ----------
async function apiGet(path,opts){const r=await authFetch(path,Object.assign({cache:'no-store',headers:{}},opts||{}));return r}
async function apiPost(path,body){
  const headers={'Content-Type':'application/json'};
  const r=await authFetch(path,{method:'POST',headers,body:body?JSON.stringify(body):undefined});
  if(r.status===401){adminToken=null;adminAuth=false;localStorage.removeItem('gdsp_admin_token');sessionStorage.removeItem('gdsp_admin_token');render()}
  return r;
}
async function apiPut(path,body){
  const headers={'Content-Type':'application/json'};
  const r=await authFetch(path,{method:'PUT',headers,body:body?JSON.stringify(body):undefined});
  if(r.status===401){adminToken=null;adminAuth=false;localStorage.removeItem('gdsp_admin_token');sessionStorage.removeItem('gdsp_admin_token');render()}
  return r;
}

function isEventMarkedDeleted(ev){
  if(!ev||!ev.slug)return true;
  if(ev._deleted||ev.name==='[DELETED]')return true;
  if(ev.points_config&&ev.points_config._deleted)return true;
  if(ev.pointsConfig&&ev.pointsConfig._deleted)return true;
  if(ev.data&&ev.data._deleted)return true;
  if(deletedEventSlugs&&deletedEventSlugs[ev.slug])return true;
  return false;
}
function extractEventOccurredDay(ev){
  if(!ev||typeof ev!=='object')return '';
  const direct=String(ev.event_date||ev.eventDate||'').slice(0,10);
  if(/^\d{4}-\d{2}-\d{2}$/.test(direct))return direct;
  const sessDays=(Array.isArray(ev.data?.sessions)?ev.data.sessions:[])
    .map(s=>String(s?.date||'').slice(0,10)).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  if(sessDays.length)return sessDays[sessDays.length-1];
  const calDays=Object.keys(ev.data?.customCalendar&&typeof ev.data.customCalendar==='object'?ev.data.customCalendar:{})
    .map(k=>String(k).slice(0,10)).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  if(calDays.length)return calDays[calDays.length-1];
  return '';
}
function sortArchivesByEventDate(list){
  return (Array.isArray(list)?list:[]).slice().sort((a,b)=>{
    const da=extractEventOccurredDay(a),db=extractEventOccurredDay(b);
    if(da!==db){if(!da)return 1;if(!db)return -1;return db.localeCompare(da);}
    return String(a?.name||'').localeCompare(String(b?.name||''),'fr');
  });
}
function extractEventYear(ev){
  const day=extractEventOccurredDay(ev);
  return /^\d{4}/.test(day)?day.slice(0,4):'';
}
function groupArchivesByYear(list){
  const sorted=sortArchivesByEventDate(list);
  const groups=[];const byKey=new Map();
  for(const ev of sorted){
    const year=extractEventYear(ev);
    const key=year||'unknown';
    let g=byKey.get(key);
    if(!g){g={year,items:[]};byKey.set(key,g);groups.push(g);}
    g.items.push(ev);
  }
  return groups;
}
function filterEventsList(rawList){
  const list=Array.isArray(rawList)?rawList:[];
  const hasActiveLola=list.some(e=>e&&e.slug===ACTIVE_LOLA_SLUG&&!isEventMarkedDeleted(e));
  return list.filter(e=>{
    if(isEventMarkedDeleted(e))return false;
    // Masquer le doublon historique auto-recréé par le backend ("International Series Lola T290 — 2026")
    // dès que le vrai championnat Lola T290 existe.
    if(hasActiveLola&&e.slug===LEGACY_DEFAULT_SLUG)return false;
    return true;
  });
}
function loadDeletedEventSlugs(){
  try{deletedEventSlugs=JSON.parse(localStorage.getItem('gdsp_deleted_events')||'{}')||{};}
  catch(e){deletedEventSlugs={};}
}
function markEventSlugDeleted(slug,deleted){
  if(!slug)return;
  if(deleted)deletedEventSlugs[slug]=true;
  else delete deletedEventSlugs[slug];
  try{localStorage.setItem('gdsp_deleted_events',JSON.stringify(deletedEventSlugs));}catch(e){}
}

async function hydrateMissingArchiveDates(){
  if(!backendMulti)return;
  const missing=events.filter(e=>e&&e.kind==='archive'&&!extractEventOccurredDay(e)&&!e.__dateProbed);
  if(!missing.length)return;
  await Promise.all(missing.map(async ev=>{
    ev.__dateProbed=true;
    try{
      const r=await apiGet('/api/events/'+encodeURIComponent(ev.slug));
      if(!r.ok)return;
      const j=await r.json();
      if(j&&j.data&&typeof j.data==='object'){
        ev.data=ev.data||{...j.data};
        const d=extractEventOccurredDay({data:j.data});
        if(d)ev.event_date=d;
      }
    }catch(_){}
  }));
}
async function detectBackend(){
  // Legacy mode must be explicitly requested; outages must never change the site.
  if(window.GDSP_LEGACY_MODE===true){backendMulti=false;backendError='';return}
  backendMulti=true;
  backendError='';
  for(let attempt=0;attempt<2;attempt++){
    try{
      const r=await authFetch('/api/events',{cache:'no-store'});
      if(!r.ok)throw new Error('HTTP '+r.status);
      const j=await r.json();
      if(!Array.isArray(j.events))throw new Error('Réponse événements invalide');
      events=filterEventsList(j.events);
      backendError='';
      hydrateMissingArchiveDates().then(()=>{renderEventSwitcher();if(page==='hub')render();}).catch(()=>{});
      return;
    }catch(error){backendError='Le serveur des événements est temporairement indisponible. Les données ne sont pas modifiées.'}
  }
}
async function retryBackend(){
  try{const state=await window.gdspAuth.session();adminToken=state.authenticated?true:null;}catch(e){adminToken=null;}
  await detectBackend();
  await detectLiveTiming().catch(()=>{});
  if(!backendError){
    const match=window.location&&window.location.pathname.match(/^\/evenements\/([^/]+)(?:\/(circuit|voiture|replay|galerie))?\/?$/);
    const target=match?decodeURIComponent(match[1]):currentSlug;
    if(target){try{await loadEvent(target);if(match)page=match[2]||'event'}catch(error){backendError='Impossible de charger cet événement. Réessayez.'}}
  }
  render();
}

async function loadEvent(slug){
  if(!backendMulti){
    // Legacy: charge /api/championship dans sessions+penMap (comme avant)
    return loadRemoteLegacy();
  }
  if(!slug)return null;
  if(deletedEventSlugs&&deletedEventSlugs[slug])return null;
  if(slug===LEGACY_DEFAULT_SLUG&&events.some(e=>e.slug===ACTIVE_LOLA_SLUG))return null;
  try{
    const r=await apiGet('/api/events/'+encodeURIComponent(slug));
    if(!r.ok)return null;
    const ev=await r.json();
    if(!ev||!ev.slug||!ev.name||isEventMarkedDeleted(ev)){console.warn('loadEvent: event invalide ou supprimé',ev);return null}
    eventContext={slug:ev.slug,name:ev.name,kind:ev.kind||'championship',pointsConfig:ev.points_config||{},data:ev.data||{}};
    if(currentSlug!==ev.slug)eventSheetTab='settings';
    currentSlug=ev.slug;
    // Les manches importées vivent dans l'événement : on recharge le calendrier.
    circuitsCache=null;circuitsError='';
    const d=ev.data||{};
    let _ah=(d.ahServer&&d.ahUuid)?{server:d.ahServer,uuid:d.ahUuid}:null;
    if(!_ah){try{const m=JSON.parse(localStorage.getItem('gdsp_ah_map')||'{}');_ah=m[ev.slug]||null}catch(e){}}
    ahConfig=_ah;
    localStorage.setItem('gdsp_last_event',ev.slug);
    sessions.length=0;
    if(Array.isArray(d.sessions))sessions.push(...d.sessions);
    penMap=(d.penMap&&typeof d.penMap==='object')?d.penMap:{};
    manualDrivers=d.manualDrivers||null;
    customCalendar=d.customCalendar||null;
    if(manualDrivers)sessions.forEach(s=>(s.results||[]).forEach(r=>{
      const edit=manualDrivers[r.id];
      if(edit){r.name=edit.name;r.team=edit.team||'';}
    }));
    return ev;
  }catch(e){console.warn('loadEvent failed',e);return null}
}

// Legacy loader (keep working with old backend)
async function loadRemoteLegacy(){
  try{
    const r=await apiGet('/api/championship');
    if(!r.ok)return null;
    const j=await r.json();
    const c=j.championship||{};
    if(Array.isArray(c.sessions)){
      sessions.length=0;
      if(c.sessions.length)sessions.push(...c.sessions);
      else{penMap={};manualDrivers=null;customCalendar=null}
    }
    if(c.penMap&&typeof c.penMap==='object')penMap=c.penMap;else penMap={};
    if('manualDrivers' in c)manualDrivers=c.manualDrivers;
    if('customCalendar' in c)customCalendar=c.customCalendar;
    eventContext={slug:LEGACY_DEFAULT_SLUG,name:'International Series Lola T290 — 2026',kind:'championship',pointsConfig:DEFAULT_POINTS,data:c};
    currentSlug=LEGACY_DEFAULT_SLUG;
    return j;
  }catch(e){console.warn('legacy load failed',e);return null}
}

// ---------- Navigation / rounds / drivers ----------
function rounds(){
  const byDate=new Map();
  sessions.filter(s=>s&&s.date).forEach(s=>{
    const key=String(s.date).slice(0,10);
    if(!byDate.has(key))byDate.set(key,[]);
    byDate.get(key).push(s);
  });
  const typeOrder={QUALIFY:0,RACE:1,PRACTICE:2};
  return [...byDate.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([d,list],i)=>{
    list.sort((a,b)=>(typeOrder[a.type]??9)-(typeOrder[b.type]??9)||String(a.date||'').localeCompare(String(b.date||'')));
    const tracks=[...new Set(list.map(s=>track(s.track)).filter(Boolean))];
    return{date:d,sessions:list,track:tracks.join(' · ')||track(list[0].track),tracks,number:i+1};
  });
}
function normalizeCalendarTrackEntry(item){
  if(typeof item==='string'){
    const raw=item.trim();
    if(!raw)return null;
    const parts=raw.split('/');
    const trackId=parts[0]||'';
    const layoutId=parts.length>1?parts.slice(1).join('/'):'';
    return {id:raw,trackId,layoutId,trackName:'',country:'',length:''};
  }
  if(!item||typeof item!=='object')return null;
  const rawId=String(item.id||item.trackId||item.track||'').trim();
  const parts=rawId.split('/');
  const trackId=String(item.trackId||item.track||parts[0]||'').trim();
  const layoutId=String(item.layoutId!=null?item.layoutId:(item.layout!=null?item.layout:(parts.length>1?parts.slice(1).join('/'):''))).trim();
  if(!trackId)return null;
  const id=rawId&&rawId.includes('/')?rawId:(trackId+(layoutId?'/'+layoutId:''));
  return {
    id,
    trackId,
    layoutId,
    trackName:String(item.trackName||item.name||'').trim(),
    country:String(item.country||'').trim(),
    length:String(item.length||'').trim()
  };
}
function calendarRoundTracks(entry){
  if(!entry)return [];
  const rawList=Array.isArray(entry)?entry:(Array.isArray(entry.tracks)&&entry.tracks.length?entry.tracks:[entry]);
  const out=[],seen=new Set();
  for(const item of rawList){
    const norm=normalizeCalendarTrackEntry(item);
    if(!norm)continue;
    const key=norm.trackId.toLowerCase()+'/'+(norm.layoutId||'').toLowerCase();
    if(seen.has(key))continue;
    seen.add(key);
    out.push(norm);
  }
  return out;
}
function calendarRoundLabel(entry){
  const list=calendarRoundTracks(entry);
  if(!list.length)return 'Circuit à annoncer';
  return list.map(t=>t.trackName||track(t.trackId||t.id)).filter(Boolean).join(' · ')||'Circuit à annoncer';
}
function mergeCalendarRoundTracks(existing,incoming){
  const merged=[];
  const seen=new Set();
  for(const item of [...calendarRoundTracks(existing),...(Array.isArray(incoming)?incoming:[incoming]).map(normalizeCalendarTrackEntry).filter(Boolean)]){
    const key=item.trackId.toLowerCase()+'/'+(item.layoutId||'').toLowerCase();
    if(seen.has(key))continue;
    seen.add(key);
    merged.push(item);
  }
  if(!merged.length)return null;
  const first=merged[0];
  const label=merged.map(t=>t.trackName||track(t.trackId||t.id)).filter(Boolean).join(' · ');
  return {
    track:first.trackId,
    layout:first.layoutId,
    trackName:label||first.trackName||first.trackId,
    tracks:merged
  };
}
function allDrivers(){let map=new Map;for(const s of sessions)for(const r of s.results){if(!map.has(r.id))map.set(r.id,{...r});}return [...map.values()].sort((a,b)=>a.name.localeCompare(b.name))}
function info(){return ''}
function head(k,t,desc=''){
  // Les pages globales (classement Global, profil pilote) couvrent tous les événements :
  // elles ne portent jamais le nom de l'événement courant dans leur sur-titre.
  const prefix = k!=='global' && backendMulti && eventContext && eventContext.name ? (eventContext.kind||'').toUpperCase()+' · '+eventContext.name : '';
  const eye = prefix ? prefix : (k==='global' ? 'GDSP / Pilotes · tous les événements' : 'GDSP / '+k);
  return `<div class="eyebrow">${esc(eye)}</div><h1>${t}</h1>${desc?`<p class="note">${desc}</p>`:''}`;
}
function table(headers,rows){
  try{
    const hs=Array.isArray(headers)?headers:[];
    let rs=[];
    if(Array.isArray(rows))rs=rows;
    else if(typeof rows==='string')rs=[rows];
    else if(rows)rs=[String(rows)];
    const head=hs.map(x=>`<th>${x==null?'':x}</th>`).join('');
    const body=rs.length?rs.join(''):'<tr><td colspan="8">Aucune donnée disponible.</td></tr>';
    return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
  }catch(e){return `<p class="note" style="color:#9c3021">Erreur tableau : ${esc(e.message)}</p>`}
}
function fmt(t){if(!t||t<0||t>99999999)return '—';let m=Math.floor(t/60000),s=((t%60000)/1000).toFixed(3);return `${m}:${s.padStart(6,'0')}`}

// ---------- Pénalités / tri ----------
function findSessionIdx(sess){const rs=rounds();for(let i=0;i<rs.length;i++){const j=rs[i].sessions.indexOf(sess);if(j>=0)return [i,j]}return [-1,-1]}
function applyCommissionToArr(arr,sess,rIdx,sIdx){
  arr.forEach(y=>{y.comTimeAdd=0;y.comDQ=false;y.comWarning=false});
  const rk=rIdx>=0?rIdx+':'+sIdx+':':null;
  for(const k in penMap){
    if(rk&&!k.startsWith(rk))continue;
    const [rj,sj,did]=k.split(':');
    if(rk&&(rj!=rIdx||sj!=sIdx))continue;
    const rs2=rounds();
    if(!rk){const r=rs2[+rj];if(!r||r.sessions[+sj]!==sess)continue}
    const y=arr.find(x=>x.id===did);if(!y)continue;
    const adj=penMap[k];
    if(adj.dq)y.comDQ=true;
    else if(typeof adj.timeAdd==='number'&&adj.timeAdd!==0)y.comTimeAdd=(y.comTimeAdd||0)+adj.timeAdd*1000;
    if(adj.warning)y.comWarning=true;
  }
  return arr;
}
function sortSession(sess){
  if(!sess)return [];
  const [rIdx,sIdx]=findSessionIdx(sess);
  let arr=sess.results.map(x=>{
    let y=({...x});
    let base=y.time;if(!Number.isFinite(base))base=10**18;
    let serverNs=Number(y.penaltyTime)||0;
    let et=base+serverNs/1e6;
    if(y.lapPenalty)et=10**18;
    if(Number.isFinite(y.efftime))et=y.efftime;
    y._eff=et;return y;
  });
  applyCommissionToArr(arr,sess,rIdx,sIdx);
  function effDQ(x){return x.disqualified||x.comDQ}
  if(sess.type==='QUALIFY'){
    arr.sort((a,b)=>{
      const ab=Number.isFinite(a.best)&&a.best>0&&a.best<99999999?a.best:10**18;
      const bb=Number.isFinite(b.best)&&b.best>0&&b.best<99999999?b.best:10**18;
      return ab-bb;
    });return arr;
  }
  arr.forEach(x=>{x._t=x._eff+(x.comTimeAdd||0);x._dq=effDQ(x)});
  arr.sort((a,b)=>(a._dq?1:0)-(b._dq?1:0)||b.laps-a.laps||a._t-b._t);
  return arr;
}
function tabs(items,active,fn){return `<div class="tabs">${items.map(([id,label])=>`<button class="${id===active?'active':''}" onclick="${fn}('${id}')">${label}</button>`).join('')}</div>`}
function showrank(x){ranktab=x;render()}function showevent(x){eventtab=x;render()}

// ---------- Pages ----------
// Hub page (only shown in multi mode)
function hub(){
  const __hubInner=(()=>{
  const byKind=(k)=>events.filter(e=>e.kind===k);
  const champs=byKind('championship'), endurances=byKind('endurance'), cups=byKind('cup'), annuals=byKind('annual'), opens=byKind('open'), fiestas=byKind('fiesta'), trackdays=byKind('trackday'), archives=sortArchivesByEventDate(byKind('archive'));
  const active=[...champs,...endurances,...cups,...annuals,...opens,...fiestas,...trackdays];
  // En cours / À venir / Terminé : « à venir » = rien disputé (calendrier à venir, ou rien d'importé ni
  // planifié) ; « en cours » = a disputé une manche ET (manche à venir OU dernière manche il y a moins de
  // 30 jours) ; sinon « terminé » (saison finie, encore visible jusqu'à son archivage par l'admin).
  const today=new Date().toISOString().slice(0,10);
  const DAY=864e5;
  const eventDays=e=>{
    const sess=(Array.isArray(e.data?.sessions)?e.data.sessions:[]).map(x=>String(x?.date||'').slice(0,10)).filter(d=>/^\d{4}-\d\d-\d\d$/.test(d));
    const cal=Object.keys(e.data?.customCalendar&&typeof e.data.customCalendar==='object'?e.data.customCalendar:{}).map(k=>String(k).slice(0,10)).filter(d=>/^\d{4}-\d\d-\d\d$/.test(d));
    return [...sess,...cal].sort();
  };
  const fmtDay=d=>new Date(d+'T12:00:00Z').toLocaleDateString('fr-FR',{day:'numeric',month:'short',year:'numeric'});
  const DAY_RE=/^\d{4}-\d\d-\d\d$/;
  const eventWindow=e=>{
    // start_date / end_date viennent de /api/events (disponibles dès l'ouverture, sans charger les données)
    const start=String(e.start_date||'').slice(0,10), end=String(e.end_date||'').slice(0,10);
    if(DAY_RE.test(start)&&DAY_RE.test(end))return{start,end};
    if(DAY_RE.test(start))return{start,end:start};
    const last=String(e.event_date||'').slice(0,10);
    if(DAY_RE.test(last))return{start:last,end:last};   // ancienne API : seulement la dernière date
    const days=eventDays(e);                            // données déjà en mémoire
    return days.length?{start:days[0],end:days[days.length-1]}:{start:'',end:''};
  };
  const isRunning=e=>{
    const w=eventWindow(e);
    if(!w.start||w.start>today)return false;         // rien de disputé ni planifié, ou 1re manche à venir
    if(w.end>=today)return true;                     // déjà commencé, encore une manche à venir
    if(w.end>=new Date(Date.now()-30*DAY).toISOString().slice(0,10))return true; // terminé depuis peu
    return !!e.updated_at&&new Date(e.updated_at).getTime()>Date.now()-30*DAY; // saison récente encore active
  };
  const pending=e=>{const w=eventWindow(e);return !w.start||w.start>today;};
  function card(e){
    const tag = eventKindTagHtml(e.kind);
    const coef = (e.points_config&&e.points_config.globalCoef!=null)?`<span class="coef">coeff ${formatGlobalCoef(e.points_config.globalCoef)}</span>`:'';
    const w=eventWindow(e);
    const nextRound=w.end&&w.end>=today?(w.start>today?`${fmtDay(w.start)} · 1re manche`:`Prochaine manche le ${fmtDay(w.end)}`):'';
    return `<a class="event-card" style="display:block;text-decoration:none;color:inherit" href="/evenements/${encodeURIComponent(e.slug)}" onclick="if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();switchEvent('${esc(e.slug)}')">${coef}${tag}<h3>${esc(e.name)}</h3>${nextRound?`<p class="hub-card-when${e.start_date>today?' soon':''}">${nextRound}</p>`:''}<p class="note">Mis à jour le ${new Date(e.updated_at).toLocaleDateString('fr-FR')}</p><span class="label">Ouvrir →</span></a>`;
  }
  const section=(title,arr)=>arr.length?`<div class="section-head"><div><div class="eyebrow">${title}</div><h2>${arr.length} événement${arr.length>1?'s':''}</h2></div></div><div class="cardlist">${arr.map(card).join('')}</div>`:'';

  const reglesDiscord = `
    <ol style="padding-left:20px;line-height:1.65">
      <li>Soyez respectueux. Les commentaires racistes, vulgaires, offensants… sont bannis de ce Discord.</li>
      <li>Toute forme de spam est interdite. La promotion et publicité pour vos évènements/channels/discords n'est autorisée que dans le channel dédié et sous validation d'un administrateur.</li>
      <li>Tout le monde est le bienvenue, peu importe l'âge et le niveau en piste de chacun. Cependant, en intégrant cette communauté, vous acceptez de vous plier aux règles de bienséance et de savoir-vivre.</li>
      <li>Il n'y a pas de questions bêtes, mais généralement vous avez déjà toutes les réponses devant vos yeux : lisez attentivement les règlements et informations disponibles sur le Discord. Si vous ne trouvez pas la réponse, n'hésitez pas à contacter un membre du Staff.</li>
      <li>Merci de respecter les délais : skins, inscriptions, changements divers et variés. Hors délai, le staff se donne le droit de rejeter une demande.</li>
      <li>La distribution des mods payants est strictement interdite dans ce Discord.</li>
      <li>Les personnes qui s'inscrivent à un championnat/événement sont priées de s'y tenir. Si vous ne respectez pas ce principe, les sanctions sont les suivantes :
        <ul style="list-style:none;padding-left:14px;margin-top:6px">
          <li>2 absences consécutives non prévenues lors d'un championnat → <b>disqualification du championnat</b>.</li>
          <li>2 disqualifications de championnat pour absence → <b>expulsé du Discord Gentlemen Drivers Project</b>.</li>
          <li>2 absences non prévenues pour des évènements hors championnats → votre inscription ne sera pas prioritaire et vous ne roulerez que s'il y a de la place.</li>
        </ul>
      </li>
    </ol>
    <p class="note" style="margin-top:10px">Nous pouvons comprendre que chacun a une vie et des contraintes, mais l'organisation d'évènements demande du temps et de l'énergie. Par respect pour le staff, veillez à faire acte de présence ou à signaler vos absences.</p>`;

  const reglesPiste = `
    <ol style="padding-left:20px;line-height:1.65">
      <li>Tous les pilotes acceptent de suivre le règlement de piste donné sous format PDF ci-dessous. Ce règlement suit les principes de base, il peut y avoir des manques ou des oublis. Mais le bon-sens et le respect en piste primeront toujours.</li>
      <li>Le staff se donne le droit de disqualifier ou d'expulser un pilote dont le comportement est jugé dangereux, anti-sportif ou problématique lors d'une session entraînement, qualification et course.</li>
      <li>Les pilotes sont responsables de leur connexion et de leur matériel. Le Staff se donne la liberté de mettre des avertissements aux pilotes dont la connexion ou le matériel peut poser problème. Si la situation ne change pas après avertissement(s), le Staff se donnera également le droit de disqualifier un pilote.</li>
      <li>Les plaintes sont à déposer dans le channel dédié. Merci de ne pas encombrer les channels informatifs et de discussion inutilement.</li>
      <li>Le redémarrage d'une course ou d'un serveur doit rester exceptionnel. Il ne sera accordé qu'à la demande de la majorité des pilotes et selon certaines conditions : bug serveur, problème de connexion, mauvaise mise en place d'un évènement, etc.</li>
    </ol>`;

  const started=active.filter(isRunning);
  const upcoming=active.filter(pending);
  const finished=active.filter(e=>!started.includes(e)&&!upcoming.includes(e));
  const KIND_NAMES={championship:['GDSP Super Series','GDSP Super Series'],endurance:['GDSP World Series','GDSP World Series'],cup:['GDSP Cup Series','GDSP Cup Series'],annual:['course annuelle','courses annuelles'],open:['open','opens'],fiesta:['fiesta','fiestas'],trackday:['trackday','trackdays']};
  const kindSummary=arr=>{const n={};for(const e of arr)n[e.kind]=(n[e.kind]||0)+1;return Object.entries(n).map(([k,c])=>c>1?`${c} ${(KIND_NAMES[k]||[k,k+'s'])[1]}`:`1 ${(KIND_NAMES[k]||[k,k])[0]}`).join(' · ');};
  // Pilotes : annuaire global (chargé au démarrage) → nombre affiché dès l'ouverture ; pilotes classés
  // au Global (≥ 5 courses) en précision lorsque les données des événements sont déjà en mémoire.
  const pilotsCount=Object.keys(globalDriverRegistry||{}).length;
  const ratedCount=events.some(e=>e.__loaded)?globalPerformanceRatings().length:0;

  return `
  <div class="hero hub-hero">
    <div class="hero-text hub-hero-text">
      <div class="hero-masthead">GENTLEMAN &nbsp; DRIVERS &nbsp; PROJECT</div>
      <h1>La passion<br>en piste.<br><em>De belles courses, entre gentlemen.</em></h1>
      <div class="hero-lede">Bienvenue chez GDSP, une communauté de pilotes réunis autour du plaisir de rouler, de se dépasser et de partager de belles batailles en piste.</div>
      <p>Sur <b>Assetto Corsa</b>, nous donnons rendez-vous aux passionnés de voitures historiques et vintage pour des championnats, des cups, des courses d’endurance et des événements ouverts à tous.</p>
      <p>Que vous veniez chercher la compétition ou simplement une bonne soirée entre passionnés, une même règle nous rassemble : <b>rouler avec respect et prendre du plaisir ensemble.</b></p>
      <div class="hero-sign">— À bientôt sur la piste !</div>
    </div>

    <div class="hero-side hub-hero-side">
      <div class="hub-actions">
        <button class="hub-link-global" onclick="go('global')">
          <span>🏆 &nbsp; Classement pilotes<small style="display:block;font-weight:400;font-size:11px;margin-top:2px;letter-spacing:0">Niveau pilote tous événements</small></span><span>↗</span>
        </button>
        <a class="hub-link-global" href="/commission" style="text-decoration:none;margin-top:8px;background:#173a45">
          <span>⚖️ &nbsp; Commission de course<small style="display:block;font-weight:400;font-size:11px;margin-top:2px;letter-spacing:0">Suivi avertissements, décisions &amp; réclamations</small></span><span>↗</span>
        </a>
      </div>

      <div>
        <h3 class="hub-side-h">📘 &nbsp; Règlements</h3>
        <div class="hub-rules">
          <details class="hub-rule">
            <summary>Règlement Discord<span class="chev"></span></summary>
            <div class="hub-rule-body">${reglesDiscord.replace(/style="[^"]*"/g,'')}</div>
          </details>
          <details class="hub-rule">
            <summary>Règlement piste<span class="chev"></span></summary>
            <div class="hub-rule-body">${reglesPiste.replace(/style="[^"]*"/g,'')}
              <div style="margin-top:10px"><a class="hub-pdf" href="/docs/reglement-piste-gdsp-v2024-12.pdf" target="_blank" rel="noopener">📎 Règlement de piste (PDF · version décembre 2024) ↗</a></div>
            </div>
          </details>
        </div>
      </div>

      <div>
        <h3 class="hub-side-h">📊 &nbsp; En un coup d'œil</h3>
        <div class="hub-stats">
          <div class="hub-stat-card"><div class="hub-stat-lbl">En cours</div><strong>${String(started.length).padStart(2,'0')}</strong><small class="hub-stat-sub">${esc(kindSummary(started)||'Aucun événement démarré')}</small></div>
          <div class="hub-stat-card"><div class="hub-stat-lbl">À venir</div><strong>${String(upcoming.length).padStart(2,'0')}</strong><small class="hub-stat-sub">${esc(kindSummary(upcoming)||'Rien d\'annoncé')}</small></div>
          <div class="hub-stat-card"><div class="hub-stat-lbl">Archives</div><strong>${String(archives.length).padStart(2,'0')}</strong><small class="hub-stat-sub">saisons passées</small></div>
          <div class="hub-stat-card"><div class="hub-stat-lbl">Pilotes</div><strong>${pilotsCount?String(pilotsCount).padStart(2,'0'):'—'}</strong><small class="hub-stat-sub">annuaire GDSP${ratedCount?` · ${ratedCount} classés Global`:''}</small></div>
        </div>
      </div>

      <div class="hub-where">
        <h3 class="hub-side-h">📍 &nbsp; Où nous trouver</h3>
        <p>Inscriptions, livrées, plaintes et annonces se passent sur le Discord.</p>
        <a class="hub-discord-btn" href="https://discord.gg/esbscS5GVA" target="_blank" rel="noopener">discord.gg/esbscS5GVA</a>
      </div>
    </div>
  </div>

  <style>
    /* HERO LAYOUT — 65 / 35 ratio */
    .hero.hub-hero{
      background:#132d35 url('/hero-gdsp.jpg?v=2') center/cover!important;
      background:#132d35 image-set(url('/hero-gdsp.webp?v=3') type('image/webp'),url('/hero-gdsp.jpg?v=2') type('image/jpeg')) center/cover!important;
      position:relative;min-height:560px;
      grid-template-columns:65% 35%!important;
      overflow:hidden;color:#f7ecd5;
    }
    /* Overlay: diagonal darkening from left-deep to right-deep (photo visible center-left, readable panels both sides) */
    .hero.hub-hero::before{
      content:"";position:absolute;inset:0;pointer-events:none;z-index:1;
      background:linear-gradient(100deg,rgba(14,34,40,.42) 0%,rgba(14,34,40,.20) 40%,rgba(14,34,40,.30) 55%,rgba(14,34,40,.70) 100%);
    }
    .hero.hub-hero::after{
      content:"";position:absolute;inset:0;pointer-events:none;z-index:1;opacity:.07;mix-blend-mode:multiply;
      background-image:radial-gradient(circle at 1px 1px,#000 1px,transparent 1.2px);
      background-size:3px 3px;
    }
    .hub-hero-text{position:relative;z-index:2;padding:56px 48px 52px 44px;
      background:linear-gradient(90deg,rgba(14,34,40,.55),rgba(14,34,40,.24) 75%,transparent)}
    .hub-hero-side{
      position:relative;z-index:2;padding:42px 34px;display:flex;flex-direction:column;gap:20px;
      background:linear-gradient(180deg,rgba(14,34,40,.35),rgba(14,34,40,.68));
      border-left:1px solid #d8a34740;
    }
    /* Masthead & title */
    .hero-masthead{display:inline-block;font-family:'Bebas Neue',sans-serif;letter-spacing:4px;font-size:13px;color:#d8a347;
      border-top:1px solid #d8a347;border-bottom:1px solid #d8a347;padding:8px 0;margin-bottom:18px}
    .hub-hero h1{font-family:'Bebas Neue',sans-serif;letter-spacing:2px;line-height:.95;margin:0;
      font-size:clamp(36px,5.2vw,70px);text-shadow:1px 1px 0 #0008}
    .hub-hero h1 em{font-family:'Playfair Display',serif;font-style:italic;font-weight:700;color:#d8a347;
      display:block;font-size:.42em;letter-spacing:1px;margin-top:10px;line-height:1.2}
    .hero-lede{font-size:15px;color:#e8dfc5;margin:22px 0 14px;max-width:540px;line-height:1.7;border-left:3px solid #d8a347;padding-left:14px}
    .hub-hero-text p{line-height:1.65;color:#d1cbbd;max-width:540px;margin:8px 0;font-size:14px}
    .hero-sign{font-family:'Playfair Display',serif;font-style:italic;color:#d8a347;margin-top:18px;font-size:15px}

    /* Side headings */
    .hub-side-h{font-family:'Bebas Neue',sans-serif;letter-spacing:2px;font-size:15px;color:#d8a347;
      margin:0 0 8px;text-transform:uppercase;border-bottom:1px solid #d8a34760;padding-bottom:6px;font-weight:400}

    /* Actions */
    .hub-actions{display:flex;flex-direction:column;gap:8px}
    .hub-link-discord,.hub-link-global{
      display:flex;justify-content:space-between;align-items:center;gap:10px;width:100%;
      padding:11px 14px;border:none;font-weight:700;font-size:13px;letter-spacing:.4px;cursor:pointer;
      border-radius:2px;font-family:inherit;text-align:left;text-decoration:none;
    }
    .hub-link-discord{background:#5865F2;color:#fff}
    .hub-link-discord:hover{background:#4752c4}
    .hub-link-global{background:transparent;color:#f7ecd5;border:2px solid #d8a347}
    .hub-link-global:hover{background:#d8a34720}
    .hub-link-discord small,.hub-link-global small{color:#e8dfc5}

    /* Rules */
    .hub-rules{display:flex;flex-direction:column;gap:2px}
    .hub-rule{border-top:1px dashed #d8a34755;padding-top:6px}
    .hub-rule summary{cursor:pointer;list-style:none;display:flex;justify-content:space-between;align-items:center;
      color:#f7ecd5;font-weight:600;font-size:14px;user-select:none;padding:8px 0}
    .hub-rule summary::-webkit-details-marker{display:none}
    .hub-rule .chev{font-family:monospace;color:#d8a347;font-size:16px}
    .hub-rule[open] .chev::before{content:"−"}
    .hub-rule:not([open]) .chev::before{content:"+"}
    .hub-rule-body{color:#d1cbbd;font-size:13px;line-height:1.6;padding:4px 0 8px}
    .hub-rule-body ol{padding-left:18px;margin:6px 0}
    .hub-rule-body ol li{margin:4px 0}
    .hub-rule-body ul{list-style:none;padding-left:12px;margin:6px 0;font-size:12px;color:#bfb5a0}
    .hub-rule-body .note{font-size:12px;color:#a9a28f;margin-top:8px;font-style:italic}
    .hub-pdf{display:inline-block;margin-top:10px;padding:6px 12px;border:1px solid #d8a347;color:#f7ecd5;font-size:12px;font-weight:600;text-decoration:none}
    .hub-pdf:hover{background:#d8a34720}

    /* Stats */
    .hub-stats{display:grid;grid-template-columns:1fr 1fr;gap:10px}
    .hub-stat-card{background:rgba(247,236,213,.06);border:1px solid #d8a34740;padding:12px 14px;border-left:3px solid #d8a347}
    .hub-stat-lbl{font-size:10px;letter-spacing:2px;color:#c9bfab;font-weight:700;text-transform:uppercase}
    .hub-stat-card strong{font-family:'Bebas Neue',sans-serif;font-size:28px;color:#f7ecd5;letter-spacing:1px;display:block;line-height:1;margin-top:4px}
    .hub-stat-sub{display:block;margin-top:6px;font-size:10.5px;line-height:1.4;color:#bdb29c;letter-spacing:.2px}
    .hub-card-when{margin:4px 0 0;font-size:12px;font-weight:700;letter-spacing:.5px;color:#a93828}
    .hub-card-when.soon{color:#2d6a4f}
    .hub-finished{margin-top:26px}
    .hub-finished>summary{cursor:pointer;font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#6d726c;padding:10px 0;border-top:1px solid var(--line);list-style:none}
    .hub-finished>summary::-webkit-details-marker{display:none}
    .hub-finished>summary::before{content:'+ ';}
    .hub-finished[open]>summary::before{content:'− ';}
    .hub-finished[open]>summary{color:var(--red)}

    /* Where */
    .hub-where p{font-size:13px;color:#d1cbbd;line-height:1.6;margin:6px 0 10px}
    .hub-discord-btn{display:inline-block;padding:9px 16px;background:#5865F2;color:#fff;font-weight:700;font-size:13px;border-radius:2px;letter-spacing:.5px;text-decoration:none}
    .hub-discord-btn:hover{background:#4752c4}

    /* Hub sections (below hero) */
    #hub-sections details summary{padding:10px 0;border-top:1px solid #d9cfb5;cursor:pointer;display:flex;align-items:center;gap:12px;list-style:none;user-select:none}
    #hub-sections details summary::-webkit-details-marker{display:none}
    #hub-sections details[open] > summary .chev::before{content:"−"}
    #hub-sections details:not([open]) > summary .chev::before{content:"+"}
    #hub-sections details .chev{font-family:monospace;font-size:22px;color:#d8a347;margin-left:8px}

    @media (max-width:960px){
      .hero.hub-hero{grid-template-columns:1fr!important}
      .hub-hero-side{padding:28px 26px;border-left:none!important;border-top:1px solid #d8a34740}
      .hub-hero-text{padding:34px 26px!important;background:rgba(14,34,40,.50)!important}
    }
  </style>
  <div id="hub-sections" style="margin-top:32px">
    ${section('En cours',started)}
    ${section('À venir',upcoming)}
    ${finished.length?`<details class="hub-finished"><summary>Saisons terminées · ${finished.length}</summary>${section('Terminés',finished)}</details>`:''}
    ${archives.length?`<details style="margin-top:42px"><summary style="cursor:pointer;display:flex;align-items:center;gap:12px;user-select:none;list-style:none"><div class="eyebrow">Saisons archivées</div><h2 style="margin:4px 0 0;font-size:22px;font-family:'Bebas Neue',sans-serif;letter-spacing:1px;color:#5d5b56">${archives.length} saison${archives.length>1?'s':''} terminée${archives.length>1?'s':''}</h2><span class="chev" style="font-family:monospace;font-size:22px;color:#d8a347;margin-left:8px"></span></summary><div style="margin-top:14px">${groupArchivesByYear(archives).map((yg,_,allY)=>`${yg.year?`<div class="archive-year-divider" role="separator" aria-label="Année ${esc(yg.year)}"><span>${esc(yg.year)}</span></div>`:(allY.length>1?`<div class="archive-year-divider" role="separator"><span>Sans date</span></div>`:'')}<div class="cardlist">${yg.items.map(card).join('')}</div>`).join('')}</div></details>`:''}
    ${(!events.length)?'<p class="note">Aucun événement configuré pour l\'instant.</p>':''}
  </div>`;  })();
  return __hubInner;
}

// Pages pilotes et palmarès : données issues des sessions de tous les événements.
function sportingEvent(ev){return GDSPEventCarFilter.eventView(ev)}
function pilotNav(active){return `<div class="controls"><button class="btn ${active==='global'?'':'secondary'}" onclick="go('global')">Classement pilotes</button> <button class="btn ${active==='annuaire'?'':'secondary'}" onclick="go('annuaire')">Tous les pilotes</button></div>`;}
function directoryDrivers(){
  const found=new Map();
  for(const source of events)for(const session of (sportingEvent(source).data?.sessions||[]))for(const r of (Array.isArray(session.results)?session.results:[])){
    if(r.id==null||!String(r.id)||!r.name)continue;
    found.set(String(r.id),{id:String(r.id),name:String(r.name)});
  }
  return [...found.values()].sort((a,b)=>a.name.localeCompare(b.name,'fr',{sensitivity:'base'}));
}
function pilotDirectory(){
  const drivers=directoryDrivers();
  const rows=drivers.map(d=>`<tr><td><button class="pilot-directory-link" data-pid="${esc(d.id)}" onclick="globalDriverId=this.dataset.pid;go('gpilote')">${driverFlag(d.id)}${esc(d.name)}</button></td></tr>`);
  return `${pilotNav('annuaire')}${head('global','Tous les pilotes','Tous les pilotes présents dans les résultats, classés ou non.')}<div class="panel">${drivers.length?table(['Pilote'],rows):'<p class="note">Aucun pilote dans les résultats importés.</p>'}</div>`;
}
// Exécute le même moteur que la page Classements sur des copies, puis restaure l'événement ouvert.
function archivedEventStandings(ev){
  const previous={sessions,penMap,eventContext};
  try{
    const data=sportingEvent(ev).data||{}, manual=data.manualDrivers||{};
    sessions=(Array.isArray(data.sessions)?data.sessions:[]).filter(x=>x&&typeof x==='object').map(x=>({...x,results:(Array.isArray(x.results)?x.results:[]).filter(Boolean).map(r=>manual[r.id]?{...r,...manual[r.id]}:{...r})}));
    penMap=data.penMap||{};
    eventContext={slug:ev.slug,name:ev.name,kind:ev.points_config?.originalKind||ev.kind,pointsConfig:ev.points_config||{},data};
    return calculate();
  }finally{sessions=previous.sessions;penMap=previous.penMap;eventContext=previous.eventContext;}
}
function hallOfFameData(){
  const counts=new Map(), champions=[];
  const add=(r,key)=>{if(!r||r.id==null||!r.name)return;const id=String(r.id);if(!counts.has(id))counts.set(id,{id,name:r.name,wins:0,fastest:0,poles:0});counts.get(id)[key]++;};
  for(const ev of events){
    const data=sportingEvent(ev).data||{}, sess=Array.isArray(data.sessions)?data.sessions:[], pm=data.penMap||{};
    for(const [ri,rd] of groupSessionsByDate(sess).entries())rd.sessions.forEach((session,si)=>{
      if(session.type!=='RACE'&&session.type!=='QUALIFY')return;
      const sorted=sortSessionForPerf(session,ri,si,pm,ev.points_config?.minPercentDistance??0.75);
      if(session.type==='QUALIFY'){
        add(sorted.find(x=>!x._dq&&(x.laps||0)>=2&&x._adjustedBest<1e17),'poles');
      }else{
        const finishers=sorted.filter(x=>!x._dq&&!x.comDNS&&!x.comDNF&&x._t<1e17&&(x.laps||0)>0);
        add(finishers[0],'wins');
        const fastest=finishers.filter(x=>Number.isFinite(x.best)&&x.best>0).sort((a,b)=>a.best-b.best)[0];
        add(fastest,'fastest');
      }
    });
    // La catégorie d'origine doit être confirmée, notamment pour les anciennes archives.
    const origin=ev.points_config?.originalKind;
    if(ev.kind==='archive'&&['championship','cup','endurance','annual'].includes(origin)&&sess.some(x=>x.type==='RACE')){
      const standings=archivedEventStandings(ev);
      const value=jokerEnabledFor({...ev,kind:origin},ev.points_config||{})?'joker':'total';
      const max=Math.max(0,...standings.map(x=>Number(x[value])||0));
      if(max>0)champions.push({event:ev.name||ev.slug,winners:standings.filter(x=>x[value]===max)});
    }

  }
  return {counts:[...counts.values()],champions};
}
function hallOfFame(){
  const data=hallOfFameData();
  const list=(title,key)=>{
    const rows=data.counts.filter(x=>x[key]>0).sort((a,b)=>b[key]-a[key]||a.name.localeCompare(b.name,'fr')).map(x=>`<tr><td><button class="pilot-directory-link" data-pid="${esc(x.id)}" onclick="globalDriverId=this.dataset.pid;go('gpilote')">${driverFlag(x.id)}${esc(x.name)}</button></td><td>${x[key]}</td></tr>`);
    return `<div class="panel"><h2>${title}</h2>${rows.length?table(['Pilote','Total'],rows):'<p class="note">Aucun résultat disponible.</p>'}</div>`;
  };
  const champions=data.champions.map(c=>`<tr><td>${esc(c.event)}</td><td>${c.winners.map(w=>`<button class="pilot-directory-link" data-pid="${esc(w.id)}" onclick="globalDriverId=this.dataset.pid;go('gpilote')">${esc(w.name)}</button>`).join(', ')}</td></tr>`);
  return `${head('global','Hall of Fame','Les performances et les titres GDSP.')}<div class="grid">${list('Victoires','wins')}${list('Meilleurs tours en course','fastest')}${list('Meilleures qualifications','poles')}<div class="panel"><h2>Vainqueurs des séries</h2>${champions.length?table(['Saison','Pilote'],champions):'<p class="note">Aucun titre archivé identifiable pour le moment.</p>'}</div></div><p class="note">Statistiques calculées à partir des résultats importés, décisions de course comprises. Titres : séries et courses annuelles archivées dont la catégorie d’origine est renseignée, hors opens. Classement Joker utilisé lorsqu’il est activé.</p>`;
}

// Global ranking across all events — shown only in multi mode, built on demand
// Charge les data de tous les événements qui n'ont pas encore leurs sessions en mémoire
// (classement global, annuaire pilotes). Renvoie false si un événement n'a pas pu être chargé.
async function loadAllEventsData(){
  const needFetch=events.filter(ev=>!ev.__loaded);
  if(needFetch.length){
    const results=await Promise.all(needFetch.map(ev=>{
      const ctl=new AbortController();
      const to=setTimeout(()=>ctl.abort(),20000);
      return apiGet('/api/events/'+encodeURIComponent(ev.slug),{signal:ctl.signal})
        .then(r=>{clearTimeout(to);if(!r.ok)return null;return r.json().catch(()=>null)})
        .catch(e=>{clearTimeout(to);console.warn('load event failed:',ev.slug,e.message);return null});
    }));
    needFetch.forEach((ev,i)=>{
      const j=results[i];
      if(j&&j.slug){ev.data=j.data||{};ev.points_config=j.points_config||ev.points_config;ev.updated_at=j.updated_at||ev.updated_at}
      ev.__loaded=!!(j&&j.slug);
    });
  }
  return !events.some(ev=>!ev.__loaded);
}
async function globalRanking(){
  await loadAllEventsData();
  if(events.some(ev=>!ev.__loaded))return `<div class="panel" role="alert"><h2>Classement temporairement indisponible</h2><p>Tous les événements n’ont pas pu être chargés. Aucun classement partiel n’est présenté comme complet.</p><button class="btn secondary" onclick="go('global')">Réessayer</button></div>`;
  try{return globalRankingSync()}
  catch(e){console.error('globalRankingSync error:',e);return `<div class="panel"><p class="note" style="color:#9c3021">✗ Erreur lors du calcul : ${esc(e.message)}</p><pre style="font-size:11px;overflow:auto">${esc(e.stack||'')}</pre></div>`}
}
let globalRankLevel=0,globalRankQuery='';
function globalRankMatches(level,name,team,selected,query){
  const normalize=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('fr');
  return (!selected||Number(level)===Number(selected))&&normalize(name+' '+(team||'')).includes(normalize(query).trim());
}
function filterGlobalRanking(level){
  if(level!==undefined)globalRankLevel=Number(level)||0;
  const input=document.getElementById('global-rank-search');
  globalRankQuery=input?input.value:'';
  let count=0;
  document.querySelectorAll('[data-global-rank-row]').forEach(row=>{
    const shown=globalRankMatches(row.dataset.level,row.dataset.name,row.dataset.team,globalRankLevel,globalRankQuery);
    row.hidden=!shown;if(shown)count++;
  });
  document.querySelectorAll('[data-global-rank-filter]').forEach(button=>button.setAttribute('aria-pressed',String(Number(button.dataset.globalRankFilter)===globalRankLevel)));
  const result=document.getElementById('global-rank-count');if(result)result.textContent=count+' pilote'+(count>1?'s':'')+' affiché'+(count>1?'s':'');
  const empty=document.getElementById('global-rank-empty');if(empty)empty.hidden=count!==0;
}
function globalRankingSync(){
  if(!backendMulti)return ranking();
  const ratings=globalPerformanceRatings();
  const classementTip=`Niveau GDSP de 1 à 4, calculé sur les résultats de tous les événements.<br><b>40 dernières courses disputées · 37 retenues dès 40 participations.</b> Les trois moins bonnes courses sont des jokers pour le rythme, la vitesse et les résultats ; leur propreté reste comptée. Propreté : examen Commission prioritaire, sinon détection automatique (cuts +2, choc arrière = pertes ÷ 2, côte à côte non compté). Pondération selon le coefficient de chaque événement, sans pondération temporelle. Minimum ${GLOBAL_MIN_RACES} courses ; provisoire avant 40, ou si les données sont partielles. Sans sanction connue ne signifie pas course certifiée propre. <b>Real Penalty : DT / Stop &amp; Go non évalués sans journaux.</b>`;
  const classementTitle='Classement pilotes '+gdspTip(classementTip,'gdsp-tip-left');
  if(!ratings.length)return `${head('global',classementTitle)}<div class="panel"><p class="note">Pas encore assez de données pour évaluer les pilotes. Il faut au moins <b>${GLOBAL_MIN_RACES} courses RACE</b> par pilote, tous championnats/opens confondus.</p></div>`;
  const labels={regularite:'Rythme',proprete:'Propreté',vitesse:'Vitesse',resultats:'Résultats'};
  const tips={regularite:PROFILE_TIPS.regulariteGlobal,proprete:PROFILE_TIPS.propreteGlobal,vitesse:PROFILE_TIPS.vitesse,resultats:PROFILE_TIPS.resultats};
  const names={1:'Élite',2:'Confirmé',3:'Intermédiaire',4:'Débutant'};
  const filters=[{level:0,name:'Tous les pilotes'},...[1,2,3,4].map(level=>({level,name:names[level]}))].map(({level,name})=>{
    const count=level?ratings.filter(d=>d.level===level).length:ratings.length;
    return `<button type="button" class="global-filter global-filter-${level}" data-global-rank-filter="${level}" aria-pressed="${globalRankLevel===level}" onclick="filterGlobalRanking(${level})"><span class="global-filter-dot"></span><b>${name}</b><span class="global-filter-count">${count}</span></button>`;
  }).join('');
  let visible=0;
  const rows=ratings.map((d,i)=>{
    const shown=globalRankMatches(d.level,d.name,d.team,globalRankLevel,globalRankQuery);if(shown)visible++;
    const bars=Object.keys(labels).map(k=>{
      const v=Number.isFinite(d.details[k])?d.details[k]:0;
      const tip=`<b>${labels[k]} : ${v.toFixed(0)} / 100</b><br>${(tips[k]||'').replace(/^<b>[^<]*<\/b><br>/,'')}`;
      return `<span class="gdsp-tip global-profile-bar global-profile-${k}" tabindex="0" aria-label="${labels[k]} : ${v.toFixed(0)} sur 100"><i style="height:${Math.max(2,Math.min(100,v))}%"></i><span class="gdsp-bubble">${tip}</span></span>`;
    }).join('');
    return `<tr data-global-rank-row data-level="${d.level}" data-name="${esc(d.name)}" data-team="${esc(d.team||'')}" ${shown?'':'hidden'}><td class="pos">${i+1}</td><td><div class="global-pilot">${levelBadge(d.level,38)}<div><button type="button" class="global-pilot-link" data-pid="${esc(d.id)}" onclick="globalDriverId=this.dataset.pid;go('gpilote')">${driverFlag(d.id)}${esc(d.name)}</button><small>Voir la fiche pilote ↗</small></div></div></td><td><span class="global-level global-level-${d.level}">${names[d.level]||'—'}</span></td><td><b>${d.count}</b><small class="global-detail">${d.retainedCount}/${d.windowCount} retenues</small></td><td><b class="global-score">${d.score.toFixed(0)}</b> <small>/ 100</small><small class="global-detail">${d.provisional?'Provisoire / partiel':'Confirmé'} · ${d.conductReviewed} examen(s) · ${d.conductAuto||0} auto</small></td><td><div class="global-profile-bars">${bars}</div></td></tr>`;
  });
  return `${exclusionsStatus()}${head('global',classementTitle)}
    <div class="global-ranking-layout"><aside class="global-rank-sidebar"><div class="global-side-head"><span>CLASSEMENT GDSP</span><h2>Explorer les niveaux</h2><p>Choisissez un niveau pour filtrer le classement.</p></div><div class="global-filters">${filters}</div><p class="global-side-note">Les niveaux reflètent le score global calculé sur les dernières courses.</p></aside>
    <section class="global-ranking-panel global-rank-wrap"><div class="global-ranking-head"><div><h2>Les pilotes classés</h2><p>Du score le plus élevé au plus bas</p></div><div class="global-ranking-actions"><label class="global-search-label"><span class="global-visually-hidden">Rechercher un pilote</span><input id="global-rank-search" type="search" placeholder="Rechercher un pilote…" value="${esc(globalRankQuery)}" oninput="filterGlobalRanking()"></label><button type="button" class="btn global-discord" onclick="downloadGlobalDiscordCard()">Fiche Discord ↗</button></div></div>
    ${table(['Pos.','Pilote','Niveau','Courses','Score',`Profil ${gdspTip(PROFILE_TIPS.quatreCriteres,'gdsp-tip-right')}`],rows)}<p id="global-rank-empty" class="global-empty" ${visible?'hidden':''}>Aucun pilote trouvé.</p><div class="global-ranking-footer"><span id="global-rank-count" aria-live="polite">${visible} pilote${visible>1?'s':''} affiché${visible>1?'s':''}</span><span>${ratings.length} pilote${ratings.length>1?'s':''} classé${ratings.length>1?'s':''}</span></div><div class="global-ranking-legend"><b>PROFIL</b> &nbsp; Rythme · Propreté · Vitesse · Résultats — survolez ou sélectionnez les barres pour le détail.</div></section></div>${trueSkillSectionHtml()}`;
}

// ---------- Méthodes de calcul de performance (Régularité iRacing, Vitesse Q+R, Propreté Option 3, Résultats v45) ----------
const FAULT_SIDE_Z=1.0;      // |Z| >= 1.0 m → choc latéral / côte à côte → 0-0
const FAULT_REAR_X=0.4;      // |X| >= 0.4 m → choc avant/arrière franc
const FAULT_LOSS_MIN=1.5;    // perte minimale de la victime (en s) pour compter la faute
const FAULT_DIVISOR=2;       // points de faute = secondes perdues / 2
const FAULT_CUT_WEIGHT=1;    // +1 point par cut de piste
const PIT_SLOW_MS=21000;     // tour > meilleur tour + 21 s considéré comme tour stand / sortie

function groupSessionsByDate(sessList){
  const m={};
  (sessList||[]).filter(s=>s&&s.date).forEach(s=>(m[String(s.date).slice(0,10)]??=[]).push(s));
  return Object.entries(m).sort((a,b)=>a[0].localeCompare(b[0])).map(([dt,ss],idx)=>({
    date:dt,sessions:ss,ts:new Date(ss[0].date||dt).getTime(),roundIndex:idx
  }));
}

// Régularité (Race Consistency type iRacing) : moyenne(tour - best) en ms, 1er tour et tours > best+21s exclus.
function raceConsistencyMs(lapsRaw){
  const all=(lapsRaw||[]).map(l=>Number(l&&(Number.isFinite(l.LapTime)?l.LapTime:l.time))).filter(t=>Number.isFinite(t)&&t>0&&t<600000);
  if(all.length<3)return null;
  const rest=all.slice(1);
  const best1=Math.min(...rest);
  if(!Number.isFinite(best1)||best1<=0)return null;
  const nonPit=rest.filter(t=>t-best1<=PIT_SLOW_MS);
  if(nonPit.length<2)return null;
  const best2=Math.min(...nonPit);
  const nonBest=nonPit.filter(t=>t>best2);
  if(nonBest.length===0)return 0;
  return nonBest.reduce((a,t)=>a+(t-best2),0)/nonBest.length;
}

// Barème v45 du critère Résultats (variable selon la taille de grille N ; DNF/DNS/DQ = 0).
function scoreResultsV45(N,P,isOut){
  if(isOut)return 0.0;
  if(N<=1)return 50.0;
  const pos=Math.max(1,Math.min(N,P));
  const amplitude=N>=28?100:10+(90*(N-2)/26);
  const s=Math.max(0,Math.min(100,50+amplitude*(N+1-2*pos)/(2*(N-1))));
  return Math.round(s*10)/10;
}

// Tri d'une session en appliquant les décisions Commission de son événement (sans muter la source).
function sortSessionForPerf(sess,rIdx,sIdx,evPenMap,minPct=0.75){
  if(!sess||!Array.isArray(sess.results))return [];
  const arr=sess.results.map(r=>({...r,comTimeAdd:0,comDQ:false,comDNF:false,comDNS:false,comWarning:false}));
  if(evPenMap&&typeof evPenMap==='object'&&rIdx>=0&&sIdx>=0){
    const prefix=`${rIdx}:${sIdx}:`;
    for(const k in evPenMap){
      if(!k.startsWith(prefix))continue;
      const did=k.slice(prefix.length);
      const y=arr.find(x=>x.id===did);if(!y)continue;
      const adj=evPenMap[k];if(!adj)continue;
      if(adj.dq)y.comDQ=true;
      if(adj.dns)y.comDNS=true;
      if(adj.dnf)y.comDNF=true;
      if(adj.warning)y.comWarning=true;
      if(typeof adj.timeAdd==='number'&&adj.timeAdd!==0)y.comTimeAdd+=(adj.timeAdd*1000);
    }
  }
  if(sess.type==='QUALIFY'){
    arr.forEach(x=>{
      x._dq=!!(x.disqualified||x.comDQ||x.comDNS);
      const b=Number.isFinite(x.best)&&x.best>0?x.best:1e18;
      x._adjustedBest=b<1e17?Math.max(1,b+(x.comTimeAdd||0)):1e18;
    });
    arr.sort((a,b)=>{
      const aOk=!a._dq&&(a.laps||0)>=2&&a._adjustedBest<1e17;
      const bOk=!b._dq&&(b.laps||0)>=2&&b._adjustedBest<1e17;
      if(aOk!==bOk)return aOk?-1:1;
      return a._adjustedBest-b._adjustedBest||(b.laps||0)-(a.laps||0);
    });
    return arr;
  }
  arr.forEach(x=>{
    const base=Number.isFinite(x.time)&&x.time>0?x.time:1e18;
    x._eff=base;
    x._t=base<1e17?base+(x.comTimeAdd||0):1e18;
    x._dq=!!(x.disqualified||x.comDQ||x.comDNS);
    if(x._dq||x.comDNF||(x.laps||0)<=0)x._t=1e18;
  });
  const maxLaps=Math.max(0,...arr.filter(x=>!x._dq&&!x.comDNS).map(x=>x.laps||0));
  const minLaps=Math.ceil(maxLaps*(Number.isFinite(minPct)?minPct:0.75));
  arr.forEach(x=>{
    if(!x._dq&&!x.comDNS&&(x.laps||0)<minLaps){x.comDNF=true;x._t=1e18;}
  });
  let wl=0,wt=1e18;
  for(const x of arr){
    if(x._dq||x.comDNS||x.comDNF||x._t>=1e17)continue;
    const L=x.laps||0;
    if(L>wl||(L===wl&&x._t<wt)){wl=L;wt=x._t;}
  }
  const fin=[],cls=[],nc=[],dq=[];
  for(const x of arr){
    if(x._dq||x.comDNS){dq.push(x);continue;}
    if(x.comDNF||x._t>=1e17||(x.laps||0)<minLaps){x.comDNF=true;nc.push(x);continue;}
    if(wl>0&&wt<1e17&&x._t>=wt)fin.push(x);
    else if(wl>0&&(x.laps||0)>=minLaps)cls.push(x);
    else{x.comDNF=true;nc.push(x);}
  }
  fin.sort((a,b)=>(b.laps||0)-(a.laps||0)||a._t-b._t);
  cls.sort((a,b)=>(b.laps||0)-(a.laps||0)||b._t-a._t);
  nc.sort((a,b)=>(b.laps||0)-(a.laps||0)||a._t-b._t);
  dq.sort((a,b)=>(b.laps||0)-(a.laps||0));
  return [...fin,...cls,...nc,...dq];
}

// Option 3 : score de fautes sur une course (cuts + chocs arrière causant >= 1,5 s de perte à la victime).
// Analyse des incidents en course (règle GDSP) : détail par pilote.
// - Cuts de piste : comptage brut depuis les tours (Cuts Assetto Corsa).
//   Événement : +1 point par cut ; Global : +2 via GDSPGlobalRating.autoConduct.
//   Le serveur pénalise à partir de 3 cuts en double course et 5 en format 1 h.
// - Choc arrière avec fort delta de vitesse (|X| >= 0,4 m, |Z| < 1,0 m) :
//   faute de la voiture arrière si la victime perd >= 1,5 s sur son rythme ;
//   sinon l'incident n'est pas attribué. Une rentrée dangereuse de la voiture
//   heurtée après une sortie n'est PAS détectable automatiquement : la Commission
//   tranche via l'examen — la détection reste indicative dans tous les cas.
// - Côte à côte / choc latéral (|Z| >= 1,0 m) : non comptabilisé.
// - Touchette < 1,5 s de perte pour la victime : non comptabilisée.
function foulBreakdown(race){
  const lapsById={};
  const byCarId={},byName={};
  (race.results||[]).forEach(r=>{
    if(!r)return;
    if(r.CarId!=null&&r.id)byCarId[r.CarId]=r.id;
    if(r.DriverName&&r.id)byName[String(r.DriverName).trim().toLowerCase()]=r.id;
    if(r.name&&r.id)byName[String(r.name).trim().toLowerCase()]=r.id;
  });
  (race.laps||[]).forEach(l=>{
    if(!l)return;
    const lid=l.id||(l.CarId!=null?byCarId[l.CarId]:null);
    if(!lid)return;
    if(!lapsById[lid])lapsById[lid]=[];
    lapsById[lid].push(l);
  });
  function driverPaceMs(id){
    const ls=(lapsById[id]||[]).map(l=>Number(Number.isFinite(l.LapTime)?l.LapTime:l.time)).filter(t=>Number.isFinite(t)&&t>0&&t<600000);
    if(ls.length<3)return null;
    const rest=ls.slice(1);
    const best=Math.min(...rest);
    const nonPit=rest.filter(t=>t-best<=PIT_SLOW_MS);
    return nonPit.length>=2?Math.min(...nonPit):best;
  }
  function resolveId(ev,which){
    const cid=ev[which==='a'?'CarId':'OtherCarId'];
    if(cid!=null&&byCarId[cid])return byCarId[cid];
    const idKey=which==='a'?'aid':'bid',nKey=which==='a'?'a':'b';
    if(ev[idKey])return ev[idKey];
    const nm=ev[nKey];
    if(nm){const k=String(nm).trim().toLowerCase();if(byName[k])return byName[k];}
    return null;
  }
  function evTsSec(ev){
    const raw=Number.isFinite(ev.Timestamp)?ev.Timestamp:ev.timestamp;
    if(!Number.isFinite(raw))return null;
    return raw>1e11?raw/1000:raw;
  }
  function lapTsSec(l){
    const raw=Number.isFinite(l.Timestamp)?l.Timestamp:l.timestamp;
    if(!Number.isFinite(raw))return null;
    return raw>1e11?raw/1000:raw;
  }
  const details=new Map();
  const touch=id=>{if(!id)return null;if(!details.has(id))details.set(id,{cuts:0,lossSec:0,incidents:[]});return details.get(id);};

  // 1) Cuts de piste
  (race.results||[]).forEach(r=>{
    if(!r||!r.id)return;
    let c=0;
    (lapsById[r.id]||[]).forEach(l=>{
      const v=Number.isFinite(l.cuts)?l.cuts:(Number.isFinite(l.Cuts)?l.Cuts:0);
      c+=Math.max(0,v);
    });
    const d=touch(r.id);if(d&&c>0)d.cuts+=c;
  });

  // 2) Collisions voiture-contre-voiture (Option 3)
  const evs=(race.events||[]).filter(e=>e&&(e.type==='COLLISION_WITH_CAR'||e.Type==='COLLISION_WITH_CAR'||(!e.type&&!e.Type&&(e.a||e.aid||e.CarId!=null))));
  const seenPairs=new Set();
  for(let i=0;i<evs.length;i++){
    const a=evs[i];
    const aid=resolveId(a,'a'),bid=resolveId(a,'b');
    if(!aid||!bid||aid===bid)continue;
    const tsA=evTsSec(a);
    let b=null;
    for(let j=i+1;j<evs.length;j++){
      const o=evs[j];
      const oid=resolveId(o,'a'),ooid=resolveId(o,'b');
      if(!oid||!ooid)continue;
      const tsO=evTsSec(o);
      const closeEnough=(tsA==null||tsO==null)?true:Math.abs(tsO-tsA)<=2.5;
      if(((oid===aid&&ooid===bid)||(oid===bid&&ooid===aid))&&closeEnough){b=o;break;}
    }
    const pairKey=[aid,bid].sort().join('-')+':'+(tsA!=null?Math.round(tsA):i);
    if(seenPairs.has(pairKey))continue;
    seenPairs.add(pairKey);

    let rp=a.RelPosition||a.relPos||null;
    let refAid=aid,refBid=bid;
    if((!rp||rp.X==null||rp.Z==null)&&b&&(b.RelPosition||b.relPos)){
      rp=b.RelPosition||b.relPos;
      refAid=resolveId(b,'a');refBid=resolveId(b,'b');
    }
    if(!rp||rp.X==null||rp.Z==null)continue;
    const rx=Number(rp.X),rz=Number(rp.Z);
    if(!Number.isFinite(rx)||!Number.isFinite(rz))continue;
    if(Math.abs(rz)>=FAULT_SIDE_Z)continue; // côte à côte → non comptabilisé

    let culpritId=null,victimId=null;
    if(rx>=FAULT_REAR_X){culpritId=refAid;victimId=refBid;}
    else if(rx<=-FAULT_REAR_X){culpritId=refBid;victimId=refAid;}
    if(!culpritId||!victimId)continue;

    const vLaps=lapsById[victimId]||[];
    if(!vLaps.length)continue;
    let victimLap=null;
    if(tsA!=null){
      for(const L of vLaps){
        const lts=lapTsSec(L);
        if(lts!=null&&lts>=tsA-5){victimLap=L;break;}
      }
    }
    if(!victimLap)victimLap=vLaps[vLaps.length-1];
    const vPaceMs=driverPaceMs(victimId);
    const lapRaw=victimLap&&(Number.isFinite(victimLap.LapTime)?victimLap.LapTime:victimLap.time);
    if(!Number.isFinite(lapRaw)||lapRaw<=0||!Number.isFinite(vPaceMs)||vPaceMs<=0)continue;
    const lapSec=lapRaw>1000?lapRaw/1000:lapRaw;
    const paceSec=vPaceMs>1000?vPaceMs/1000:vPaceMs;
    const lossSec=lapSec-paceSec;
    if(lossSec>=FAULT_LOSS_MIN){const d=touch(culpritId);d.lossSec+=lossSec;d.incidents.push({lossSec});}
  }
  return details;
}

// Option 3 : score de fautes sur une course (cuts +1 chacun ; pertes de la victime ÷ 2).
function raceFoulScores(race){
  const breakdown=foulBreakdown(race);
  const scores=new Map();
  (race.results||[]).forEach(r=>{if(r&&r.id)scores.set(r.id,0);});
  for(const [id,d] of breakdown)scores.set(id,FAULT_CUT_WEIGHT*d.cuts+d.lossSec/FAULT_DIVISOR);
  return scores;
}

// Meilleur tour du week-end (Q + R) : Map<id, {best, bestSession:'Q'|'R'}>
function weekendBestLaps(rd,rIdx=-1,evPenMap=null){
  const best=new Map();
  (rd.sessions||[]).forEach((s,sIdx)=>{
    if(!s||(s.type!=='RACE'&&s.type!=='QUALIFY'))return;
    const sorted=sortSessionForPerf(s,rIdx,sIdx,evPenMap);
    const tag=s.type==='QUALIFY'?'Q':'R';
    for(const r of sorted){
      if(!r||!r.id||r._dq||r.comDNS)continue;
      const rawBest=(s.type==='QUALIFY'&&Number.isFinite(r._adjustedBest)&&r._adjustedBest<1e17)?r._adjustedBest:r.best;
      const b=Number.isFinite(rawBest)&&rawBest>0&&rawBest<600000?rawBest:null;
      if(b==null)continue;
      const cur=best.get(r.id);
      if(!cur||b<cur.best)best.set(r.id,{best:b,bestSession:tag});
    }
  });
  return best;
}

// Encadré « Analyse du rythme — Race consistency & meilleur tour week-end » (utilisé dans Pilotes et Global)
// Présentation uniquement : les dates inconnues restent à la fin et les
// égalités conservent l'ordre d'origine ; aucun calcul ne dépend de ce tri.
function newestFirst(a,b){
  const ts=v=>typeof v==='number'?v:Date.parse(v);
  const x=ts(a),y=ts(b),xn=Number.isFinite(x),yn=Number.isFinite(y);
  if(xn!==yn)return xn?-1:1;
  return xn?(y-x):0;
}
function buildRythmeCard(targetDriverId,roundsList,opts={}){
  if(!targetDriverId||!Array.isArray(roundsList)||!roundsList.length)return '';
  const list=[];
  roundsList.forEach(rd=>{
    const raceSessions=(rd.sessions||[]).filter(s=>s&&s.type==='RACE');
    if(!raceSessions.length)return;
    const rIdx=typeof rd.roundIndex==='number'?rd.roundIndex:-1;
    const evPen=rd.penMap||null;
    const bestMap=weekendBestLaps(rd,rIdx,evPen);
    const b=bestMap.get(targetDriverId);
    const participated=b||raceSessions.some(s=>(s.results||[]).some(r=>r&&r.id===targetDriverId));
    if(!participated)return;

    let totalLaps=0,totalPits=0,gapSum=0,gapCount=0,cleanSumMs=0,cleanCount=0,bestPos=null;
    (rd.sessions||[]).forEach((s,sIdx)=>{
      if(!s||s.type!=='RACE')return;
      const sorted=sortSessionForPerf(s,rIdx,sIdx,evPen);
      const pos=sorted.findIndex(r=>r&&r.id===targetDriverId)+1;
      if(pos>0&&(bestPos==null||pos<bestPos))bestPos=pos;

      const myLaps=(s.laps||[]).filter(l=>l&&l.id===targetDriverId&&Number.isFinite(l.time)&&l.time>0&&l.time<600000).map(l=>l.time);
      totalLaps+=myLaps.length;
      if(myLaps.length<3)return;
      const rest=myLaps.slice(1);
      const best1=Math.min(...rest);
      const nonPit=rest.filter(t=>t-best1<=PIT_SLOW_MS);
      totalPits+=(rest.length-nonPit.length);
      if(nonPit.length<2)return;
      const consMs=raceConsistencyMs(myLaps.map(t=>({time:t})));
      if(consMs!=null){gapSum+=consMs/1000;gapCount++;}
      nonPit.forEach(t=>{cleanSumMs+=t;cleanCount++;});
    });

    const label=(opts.showEvent&&rd.eventName?esc(rd.eventName)+' · ':'')+esc(track(rd.track||(rd.sessions[0]&&rd.sessions[0].track)||''));
    const dates=raceSessions.filter(s=>(s.results||[]).some(r=>r&&r.id===targetDriverId)).map(s=>Date.parse(s.date)).filter(Number.isFinite);
    const sortDate=dates.length?Math.max(...dates):Date.parse(rd.date);
    const weekendBestMs=b?b.best:null;
    const weekendTag=b?b.bestSession:null;
    const gapSec=gapCount?gapSum/gapCount:null;
    const avgRaceMs=cleanCount?cleanSumMs/cleanCount:(weekendBestMs!=null&&gapSec!=null?weekendBestMs+gapSec*1000:null);
    if(weekendBestMs==null&&gapSec==null){
      list.push({label,sortDate,valid:false,laps:totalLaps});
      return;
    }
    list.push({label,sortDate,valid:true,laps:totalLaps,bestMs:weekendBestMs,tag:weekendTag,avgMs:avgRaceMs,gapSec,pits:totalPits,pos:bestPos});
  });
  if(!list.some(x=>x.valid))return '';
  const tagStyle='display:inline-block;font-size:9px;font-weight:700;padding:1px 5px;border-radius:3px;margin-left:5px;vertical-align:middle;font-family:Arial,sans-serif;line-height:1.3';
  const qStyle=tagStyle+';background:#3b6341;color:#f7ecd5';
  const rStyle=tagStyle+';background:#9c3021;color:#f7ecd5';
  const rows=list.slice().sort((a,b)=>newestFirst(a.sortDate,b.sortDate)).map(x=>{
    if(!x.valid)return `<tr><td>${x.label}</td><td colspan="5" class="muted" style="text-align:center">tours insuffisants (${x.laps})</td></tr>`;
    const tagHtml=x.tag?`<span style="${x.tag==='Q'?qStyle:rStyle}">${x.tag}</span>`:'';
    return `<tr><td>${x.label}${x.pos?` <span class="muted">· P${x.pos}</span>`:''}</td><td>${x.bestMs!=null?fmt(x.bestMs)+tagHtml:'—'}</td><td>${x.avgMs!=null?fmt(x.avgMs):'—'}</td><td><b>${x.gapSec!=null?'+'+x.gapSec.toFixed(2)+' s':'—'}</b></td><td>${x.laps} t.</td><td>${x.pits}</td></tr>`;
  }).join('');
  const tableHtml=`<table class="rythme-table"><thead><tr><th>Manche</th><th>Meilleur WE ${gdspTip(PROFILE_TIPS.meilleurWE)}</th><th>Moy. course</th><th>Δ rythme ${gdspTip(PROFILE_TIPS.sigma)}</th><th>Tours</th><th>Pit/exclu ${gdspTip(PROFILE_TIPS.pitExclu,'gdsp-tip-right')}</th></tr></thead><tbody>${rows}</tbody></table>`;
  const tableSection=list.length>8?`<div class="rythme-table-scroll" role="region" aria-label="Tableau Race consistency, défilement pour voir tous les résultats" tabindex="0">${tableHtml}</div><p class="rythme-scroll-note">${list.length} résultats · faites défiler le tableau pour voir la suite.</p>`:tableHtml;
  return `<div class="panel rythme-wrap" style="margin-top:16px"><div class="eyebrow">Analyse du rythme</div><h2>Race consistency &amp; meilleur tour week-end</h2>`
    +`<p class="note">Meilleur tour du week-end (qualification <span style="${qStyle}">Q</span> ou course <span style="${rStyle}">R</span>). Δ rythme = écart moyen au meilleur tour en course (1<sup>er</sup> tour et tours aux stands &gt; +21 s exclus).</p>`
    +tableSection+'</div>';
}

// Indice TrueSkill expérimental (voir GDSP-GLOBAL-TRUESKILL.md). Parallèle au Global v2 :
// n’entre jamais dans le score officiel, les sanctions ou les championnats.
const TRUESKILL_BETA=5.5; // à valider par benchmark walk-forward, pas un optimum publié
const TRUESKILL_MIN_RACES=5;
function trueSkillExperiment(){
  if(typeof GDSPTrueSkill==='undefined'||typeof GDSPTrueSkillAdapter==='undefined')return {error:'moteur TrueSkill non chargé'};
  try{
    const courses=GDSPTrueSkillAdapter.buildCourses(events.map(sportingEvent),{groupSessionsByDate,sortSessionForPerf,eventGlobalWeight});
    return GDSPTrueSkill.replay(courses,{beta:TRUESKILL_BETA,minRaces:TRUESKILL_MIN_RACES,hidden:globalHidden});
  }catch(e){
    console.error('Indice TrueSkill expérimental :',e);
    return {error:e.message||'calcul impossible'};
  }
}
function trueSkillSkippedNote(result){
  const skipped=(result.diagnostics&&result.diagnostics.skipped)||[];
  if(!skipped.length)return '';
  const items=skipped.slice(0,8).map(x=>`<li>${esc(x.key||x.date||'course')} — ${esc(x.reason||'ignorée')}</li>`).join('');
  return `<details style="margin-top:8px"><summary class="muted" style="cursor:pointer">${skipped.length} course(s) ignorée(s) — raisons</summary><ul class="note" style="margin-top:6px">${items}</ul></details>`;
}
// Infobulles TrueSkill (même mécanisme que PROFILE_TIPS).
const TRUESKILL_TIPS={
  mu:`<b>μ — compétence estimée</b><br>Moyenne de la distribution de niveau du pilote, recalculée après chaque course admissible, dans l’ordre chronologique.<br>Départ à 25. Gagner contre un plateau plus faible monte μ moins que gagner contre un plateau plus fort.`,
  sigma:`<b>σ — incertitude</b><br>Largeur de la distribution de niveau. Elle diminue à chaque course rejouée et remonte légèrement si le pilote rate une course (dérive γ).<br>Petit σ = niveau bien établi.`,
  indice:`<b>Indice = μ − 3σ</b><br>Estimation prudente : compétence moyenne moins trois fois l’incertitude.<br>Favorise les pilotes réguliers et établis sans écraser les progrès des rookies ; c’est la valeur affichée publiquement.`,
  courses:`<b>Courses notées</b><br>Courses RACE réellement prises en compte : coefficient Global &gt; 0, résultats après corrections Commission, services / DNS / DNF non qualifiés exclus.<br>Minimum 5 courses pour apparaître ; provisoire avant 10.`,
  confiance:`<b>Confiance</b><br>Élevée si σ ≤ 3 · moyenne si σ ≤ 5 · faible sinon.<br>Une confiance faible ne veut pas dire pilote faible : la dispersion des résultats est encore inconnue.`,
  statut:`<b>Statut</b><br>Provisoire avant 10 courses (l’indice peut encore bouger fortement). Confirmé à partir de 10.`,
  poids:`<b>Coefficient Global</b><br>Chaque course informe d’autant plus qu’elle est officielle : β course = β / √w.<br>Championnat / endurance (w = 1) informent pleinement ; Cup (0,75) et Open (0,5) réduisent la mise à jour ; Fiesta / Trackday (0) : ignorées.`,
  beta:`<b>β — aléa de performance</b><br>Écart-type de la performance autour du niveau réel. β = 5,5 : valeur GDSP proposée (à valider par benchmark walk-forward).<br>Plus β est grand, plus une course peut donner une « performance hors niveau » sans conséquence.`
};
function trueSkillTip(key){return gdspTip(TRUESKILL_TIPS[key],'gdsp-tip-right')}
function trueSkillSectionHtml(){
  const result=trueSkillExperiment();
  if(result.error)return `<div class="panel" style="margin-top:24px"><h2>Indice TrueSkill — expérimental</h2><p class="note">Indice indisponible : ${esc(result.error)}. Le classement officiel n’est pas affecté.</p></div>`;
  if(!result.ratings.length)return `<details class="panel" style="margin-top:24px"><summary><b>Indice TrueSkill — expérimental</b></summary><p class="note">Indice indisponible : pas assez de courses par pilote (minimum ${TRUESKILL_MIN_RACES}). ${result.diagnostics.coursesUsed} course(s) rejouée(s), ${result.diagnostics.coursesSkipped} ignorée(s).</p>${trueSkillSkippedNote(result)}</details>`;
  const rows=result.ratings.map((r,i)=>`<tr><td class="pos">${i+1}</td><td><b>${esc(r.name)}</b><br><small class="muted">${esc(r.team||'')}</small></td><td><b>${r.conservative.toFixed(1)}</b></td><td>${r.sigma.toFixed(2)}</td><td>${r.races}</td><td>${esc(r.confidence)}</td><td>${r.provisional?'Provisoire':'Confirmé'}</td></tr>`).join('');
  return `<details class="panel trueskill-wrap" style="margin-top:24px"><summary><b>Indice TrueSkill — expérimental</b> <span class="muted">(μ − 3σ)</span></summary><p class="note">Indicateur parallèle de niveau, calculé sur les ${result.diagnostics.coursesUsed} course(s) RACE admissibles et auditables, coefficient Global &gt; 0, résultats après corrections Commission. <b>Il ne remplace pas le classement officiel, ne sert à aucune sanction et ne modifie aucun score.</b> β = ${TRUESKILL_BETA} ${trueSkillTip('beta')} · coefficient Global ${trueSkillTip('poids')} · Minimum ${TRUESKILL_MIN_RACES} courses · provisoire avant 10. Moteur TrueSkill (Herbrich, Minka, Graepel) : chaque course met à jour la distribution de compétence par un passage de messages bayésien chronologique.</p>${table(['#','Pilote',`Indice ${trueSkillTip('indice')}`,`σ ${trueSkillTip('sigma')}`,`Courses ${trueSkillTip('courses')}`,`Confiance ${trueSkillTip('confiance')}`,`Statut ${trueSkillTip('statut')}`],rows)}${trueSkillSkippedNote(result)}</details>`;
}
function trueSkillPilotHtml(id){
  const result=trueSkillExperiment();
  if(result.error)return '';
  const r=(result.all||[]).find(x=>x.id===id);
  if(!r)return `<details class="panel drv-global-detail" style="margin-top:16px"><summary>Indice TrueSkill — expérimental</summary><p class="note">Ce pilote n’a pas encore assez de courses admissibles pour un indice. Le classement officiel n’est pas affecté.</p></details>`;
  const last=r.history[r.history.length-1];
  const delta=last?(last.deltaMu>=0?'+':'')+last.deltaMu.toFixed(2):'—';
  return `<details class="panel drv-global-detail" style="margin-top:16px"><summary>Indice TrueSkill — expérimental</summary><p class="note">μ = ${r.mu.toFixed(2)} ${trueSkillTip('mu')} · σ = ${r.sigma.toFixed(2)} ${trueSkillTip('sigma')} · indice conservateur μ − 3σ = <b>${r.conservative.toFixed(1)}</b> ${trueSkillTip('indice')} · ${r.races} course(s) admissible(s) ${trueSkillTip('courses')} · confiance ${esc(r.confidence)} ${trueSkillTip('confiance')}${r.provisional?` · <b>provisoire</b> (&lt; 10 courses) ${trueSkillTip('statut')}`:''}. Dernière course : Δμ ${esc(delta)} ${trueSkillTip('mu')}.</p><p class="note">Cet indice expérimental n’entre pas dans le classement officiel et ne sert à aucune sanction. DNF non qualifiés, DNS et services exclus ; décisions Commission sportives incluses (DQ classée en bas).</p></details>`;
}

// Global : quarante dernières courses effectivement disputées, trois jokers sportifs.
function globalLevelForScore(score){
  const displayedScore=Math.round(score);
  return displayedScore>=81?1:displayedScore>=61?2:displayedScore>=41?3:4;
}
function globalPerformanceRecords(cutoff=Infinity,onlyId=null){
  const records=[];
  for(const ev of events.map(sportingEvent)){
    const weight=eventGlobalWeight(ev);
    if(!(weight>0))continue;
    const data=ev.data||{},pm=data.penMap||{};
    const evSessions=Array.isArray(data.sessions)?data.sessions:[];
    const minPct=ev.points_config?.minPercentDistance??0.75;
    for(const [ri,rd] of groupSessionsByDate(evSessions).entries()){
      // Conserver les indices de sessions pour les décisions Commission ; les
      // sessions postérieures ne doivent pas influencer le meilleur tour passé.
      const available=cutoff===Infinity?rd:{...rd,sessions:rd.sessions.map(s=>s&&Number.isFinite(Date.parse(s.date))&&Date.parse(s.date)<=cutoff?s:null)};
      if(onlyId&&!available.sessions.some(s=>s&&s.type==='RACE'&&(s.results||[]).some(r=>r&&r.id===onlyId)))continue;
      const best=weekendBestLaps(available,ri,pm);
      let raceNumber=0;
      rd.sessions.forEach((session,si)=>{
        if(session.type!=='RACE')return;
        raceNumber++;
        if(cutoff!==Infinity&&(!Number.isFinite(Date.parse(session.date))||Date.parse(session.date)>cutoff))return;
        if(onlyId&&!(session.results||[]).some(r=>r&&r.id===onlyId))return;
        const sorted=sortSessionForPerf(session,ri,si,pm,minPct);
        const participants=sorted.filter(r=>!r.comDNS&&((r.laps||0)>0||(session.laps||[]).some(l=>l.id===r.id)));
        // Propreté Global : Commission d'abord ; sinon détection automatique GDSP.
        const foulDetails=foulBreakdown({...session,results:sorted});
        const entries=participants.map(r=>({id:r.id,
          consistency:raceConsistencyMs((session.laps||[]).filter(l=>l.id===r.id)),
          best:best.get(r.id)?.best??null}));
        const consistency=GDSPGlobalRating.percentile(entries,'consistency');
        const speed=GDSPGlobalRating.percentile(entries,'best');
        participants.forEach((r,i)=>{
          if(onlyId&&r.id!==onlyId)return;
          const review=GDSPGlobalRating.conduct(pm[`${ri}:${si}:${r.id}`],GDSPGlobalRating.autoConduct(foulDetails.get(r.id)));
          const label=`${ev.name||ev.slug} · M${ri+1} C${raceNumber}`;
          records.push({id:r.id,name:r.name,team:r.team,key:`${ev.slug}:${session.date}:${session.track}:${session.type}`,
            ts:Date.parse(session.date),date:session.date,label,weight,conduct:review,
            axes:{regularite:consistency[i],proprete:review.score,vitesse:speed[i],
              resultats:scoreResultsV45(participants.length,i+1,!!(r._dq||r.comDQ||r.comDNF||r.disqualified))}});
        });
      });
    }
  }
  return records;
}
function globalPerformanceRatings(){
  const list=GDSPGlobalRating.aggregate(globalPerformanceRecords(),{minRaces:GLOBAL_MIN_RACES,hidden:globalHidden});
  list.forEach(r=>r.level=globalLevelForScore(r.score));
  return list;
}
function globalRatingStatus(r){
  return `${r.sportingProvisional?'Provisoire':'40 courses atteintes'} · ${r.retainedCount}/${r.windowCount} retenues · propreté Commission ${r.conductReviewed}/${r.windowCount} · détection auto ${r.conductAuto||0}/${r.windowCount}${r.conductPending?' · '+r.conductPending+' décision(s) à qualifier':''}`;
}
function globalRatingAudit(r){
  return `<details class="panel drv-global-detail" style="margin:16px 0"><summary>Calcul du Global · 40 courses + 3 jokers</summary><p class="note">${esc(globalRatingStatus(r))}. ${r.jokers?.length?'Jokers sportifs : '+r.jokers.map(j=>esc(j.label)).join(', ')+'. Leur propreté reste comptée.':'Aucun joker avant 40 courses.'} Propreté : examen Commission en priorité ; sinon détection automatique GDSP — chaque cut +2 (pénalité serveur à partir de 3 cuts en double course / 5 en format 1 h), choc arrière à fort delta de vitesse avec ≥ 1,5 s perdue pour la victime : retrait = secondes perdues ÷ 2, côte à côte non comptabilisée. Une rentrée dangereuse de la voiture heurtée après une sortie n’est pas détectable automatiquement : la Commission tranche à l’examen. Une décision non qualifiée est indisponible, pas une faute nulle. Aucun incident détecté ni examen : 100, aucun retrait connu. Un axe sans données utilise 50 (neutre). Real Penalty : journaux non importés, DT / Stop & Go non évalués.</p><p class="note">${r.returned} restitution(s) / attente(s) validée(s) dans la fenêtre. Les qualificatifs de niveau restent indicatifs tant que les données sont partielles.</p>${table(['Course','Date','Retenue','Propreté / 100','Examen'],r.window.map(x=>`<tr><td>${esc(x.label)}</td><td>${date(x.date)}</td><td>${x.joker?'Joker sportif':'Oui'}</td><td>${Number.isFinite(x.axes.proprete)?x.axes.proprete.toFixed(1):'Indisponible'}</td><td>${x.conduct.pending?'Décision à qualifier':x.conduct.reviewed?'Examinée : '+esc(x.conduct.reason||''):x.conduct.auto?'Détection auto'+(x.conduct.cuts?' · '+x.conduct.cuts+' cut(s)':'')+(x.conduct.incidents?' · '+x.conduct.incidents+' choc(s)':'')+(!x.conduct.cuts&&!x.conduct.incidents?' · aucun incident':''):'Détection auto (100)'}</td></tr>`))}</details>`;
}

// Compute standings for an event without touching global sessions/penMap
function computeEventStandings(sArr,penMapArg,cfg){
  const sess=sArr.map(s=>({...s,results:s.results.map(r=>({...r}))}));
  // Group rounds by date
  const rMap={};sess.filter(s=>s&&s.date).forEach(s=>(rMap[s.date.slice(0,10)]??=[]).push(s));
  const rs=Object.entries(rMap).sort().map(([d,s],i)=>({date:d,sessions:s,track:s[0].track,number:i+1}));
  const scale=cfg.pointsScale||DEFAULT_POINTS.pointsScale;
  const minPct=cfg.minPercentDistance??0.75;
  const doubleLong=cfg.doubleLongRaces!==false;
  const longMin=cfg.longRaceMinutes||60;
  const pole=cfg.polePoints||0;
  const map=new Map();
  for(const s of sess)for(const r of s.results){if(!map.has(r.id))map.set(r.id,{id:r.id,name:r.name,team:r.team||'',eventTotal:0,wins:0,podiums:0,rounds:[]})}
  // Apply penalties
  function applyPens(sessObj,rIdx,sIdx){
    sessObj.results.forEach(y=>{y.comTimeAdd=0;y.comDQ=false});
    for(const k in penMapArg){
      const [rj,sj,did]=k.split(':');
      if(+rj!==rIdx||+sj!==sIdx)continue;
      const y=sessObj.results.find(x=>x.id===did);if(!y)continue;
      const adj=penMapArg[k];
      if(adj.dq)y.comDQ=true;
      else if(typeof adj.timeAdd==='number'&&adj.timeAdd!==0)y.comTimeAdd=(y.comTimeAdd||0)+adj.timeAdd*1000;
    }
  }
  for(let j=0;j<rs.length;j++){
    const r=rs[j];
    const races=r.sessions.filter(s=>s.type==='RACE');
    // Heuristic: 1 race = endurance/double points
    const isLong=races.length===1&&doubleLong;
    const mult=isLong?2:1;
    let poleId=null;
    for(let si=0;si<r.sessions.length;si++){
      const s=r.sessions[si];
      applyPens(s,j,si);
      if(s.type==='QUALIFY'){
        const qPole=s.results.filter(p=>!p.disqualified&&!p.comDQ&&(p.laps||0)>=2&&Number.isFinite(p.best)&&p.best>0)
          .sort((a,b)=>(a.best+(a.comTimeAdd||0))-(b.best+(b.comTimeAdd||0)))[0];
        poleId=qPole?qPole.id:null;
      }
      if(s.type==='RACE'){
        // Sort
        const arr=s.results.map(x=>{
          let base=Number.isFinite(x.time)?x.time:10**18;
          let sn=Number(x.penaltyTime)||0;let et=base+sn/1e6;
          if(x.lapPenalty)et=10**18;
          return {...x,_eff:et};
        });
        arr.forEach(x=>{x._t=x._eff+(x.comTimeAdd||0);x._dq=x.disqualified||x.comDQ});
        arr.sort((a,b)=>(a._dq?1:0)-(b._dq?1:0)||b.laps-a.laps||a._t-b._t);
        const win=arr.find(p=>!p._dq&&Number.isFinite(p._t));
        let cls=0;
        arr.forEach((p,i)=>{
          const d=map.get(p.id);if(!d)return;
          let pts=0;
          const finished=!p._dq&&win&&Number.isFinite(p._t)&&p._t>=win._t&&p.laps>=win.laps*minPct;
          if(finished){
            cls++;
            pts=(scale[cls-1]||0)*mult;
            if(cls===1)d.wins++;
            if(cls<=3)d.podiums++;
          }
          d.eventTotal+=pts;
          if(d.rounds.length<=j)d.rounds.push(0);
          d.rounds[j]+=pts;
        });
      }
    }
    if(poleId&&pole){
      const d=map.get(poleId);
      if(d){d.eventTotal+=pole*mult;if(d.rounds.length<=j)d.rounds.push(0);d.rounds[j]+=pole*mult;}
    }
  }
  const ptsAdj=championshipPointsMap(penMapArg);
  ptsAdj.forEach((delta,did)=>{
    const d=map.get(did);
    if(d)d.eventTotal+=delta;
  });
  return [...map.values()];
}

// Home for legacy mode OR when an event is loaded (becomes that event's "home")
function home(){
  if(backendMulti&&!eventContext)return hub();
  if(backendMulti&&eventContext&&!events.find(e=>e.slug===eventContext.slug)){
    // eventContext périmé (ex: événement supprimé) → retour au hub
    eventContext=null;currentSlug=null;return hub();
  }
  let rs=rounds(),last=rs.at(-1);
  const isLola=!eventContext||eventContext.slug===LEGACY_DEFAULT_SLUG;
  // Hero original Lola T290
  if(isLola){
    return `<div class="hero"><div class="hero-text"><div class="eyebrow" style="color:#d7a347">● &nbsp; LE CHAMPIONNAT HISTORIQUE GDSP</div><h1>International<br>Series <em>Lola T290</em></h1><p>Six manches, une voiture de légende et l’esprit gentleman driver. Revivez le championnat comme si vous y étiez.</p><button class="btn" onclick="go('manches')">Explorer les résultats &nbsp; ↗</button></div><div class="hero-image"></div></div><div class="stats"><div class="stat"><span class="label">Manches prévues</span><strong>06</strong></div><div class="stat"><span class="label">Manches importées</span><strong>${String(rs.length).padStart(2,'0')}</strong></div><div class="stat"><span class="label">Pilotes dans les fichiers</span><strong>${allDrivers().length}</strong></div><div class="stat"><span class="label">Voitures sur le serveur</span><strong>30 max.</strong></div></div>${info()}<div class="section-head"><div><div class="eyebrow">Le carnet de course</div><h2>Au cœur de la saison</h2></div></div><div class="grid"><div class="panel"><div class="eyebrow">Dernière manche importée</div><h2>${last?esc(last.track):'—'}</h2><p class="note">${last?`${date(last.date)} · ${last.sessions.length-1} course(s) · Manche ${last.number}`:'Aucune session importée.'}</p>${last?`<button class="btn secondary" onclick="round=${rs.length-1};sessionIndex=1;go('manches')">Voir les résultats →</button>`:''}</div><div class="panel"><div class="eyebrow">La formule</div><h2>Un retour aux années 70</h2><p class="note">Quatre manches en 2 × 25 minutes, deux manches d’une heure, un calendrier évolutif et une seule ambition : faire vivre la compétition historique.</p><span class="tag">ASSETTO CORSA</span> &nbsp; <span class="tag">LOLA T290</span></div></div>`;
  }
  // Hero générique pour les autres événements (opens, autres championnats)
  const evName=eventContext.name||'Événement';
  return `<div class="hero"><div class="hero-text"><div class="eyebrow" style="color:#d7a347">● &nbsp; ${esc((eventContext.kind||'').toUpperCase())} GDSP</div><h1>${esc(evName)}</h1><p>Saison en cours, classements, résultats course par course et profils pilotes.</p><button class="btn" onclick="go('manches')">Explorer les résultats &nbsp; ↗</button></div><div class="hero-image"></div></div><div class="stats"><div class="stat"><span class="label">Manches importées</span><strong>${String(rs.length).padStart(2,'0')}</strong></div><div class="stat"><span class="label">Pilotes</span><strong>${allDrivers().length}</strong></div><div class="stat"><span class="label">Coefficient global</span><strong>×${formatGlobalCoef(pointsConfig().globalCoef??1)}</strong></div><div class="stat"><span class="label">Type</span><strong>${esc(eventKindMeta(eventContext.kind).label)}</strong></div></div><div class="section-head"><div><div class="eyebrow">Le carnet de course</div><h2>Au cœur de la saison</h2></div></div><div class="grid"><div class="panel"><div class="eyebrow">Dernière manche importée</div><h2>${last?esc(last.track):'—'}</h2><p class="note">${last?`${date(last.date)} · ${last.sessions.length-1} course(s) · Manche ${last.number}`:'Aucune session importée.'}</p>${last?`<button class="btn secondary" onclick="round=${rs.length-1};sessionIndex=1;go('manches')">Voir les résultats →</button>`:''}</div><div class="panel"><div class="eyebrow">Barème appliqué</div><h2>${(pointsConfig().pointsScale||[]).slice(0,5).join('/')}…</h2><p class="note">${pointsConfig().doubleLongRaces?'Points doublés pour les courses d’1h. ':''}+${pointsConfig().polePoints||0} pt pôle · ${pointsConfig().fastestLapPoints?`+${pointsConfig().fastestLapPoints} pt meilleur tour · `:''}${Math.round((pointsConfig().minPercentDistance||0.75)*100)}% de distance · coeff ×${formatGlobalCoef(pointsConfig().globalCoef??1)}.</p><span class="tag">ASSETTO CORSA</span></div></div>`;
}

// Liveries (Lola T290 2026 — gardé en dur, d'autres championnats pourront avoir leurs propres visuels plus tard)
const liveries=[['pistol','pistol','01'],['kimy','kimy','07'],['zplouch','jim','08'],['streetbike','streetbike','09'],['fmherrou','fmherrou','10'],['lenain','lenain','11'],['ponge','thomas','13'],['yohana','yohana','14'],['tofusan','tofusan','21'],['holden','holden','23'],['assassin','assassins','25'],['elouan','elouan','27'],['harryth','harry','28'],['jenkweed','jenkweed','29'],['erwann','erwann','30'],['arthur maus','arthur','31'],['alexou','alexou','33'],['orthopedux','victor','35'],['superslipos','superslipos','42'],['51r gilles','gilles','55'],['51r sherman','sherman','56'],['richard','richard','66'],['cheucheu','cheucheu','69'],['karl74','karl','74'],['neutraliz','neutraliz','77'],['alan mc','alan','84'],['pierre','pierre','86'],['kant-1','kant','88'],['[apr] christophe','holden','23'],['christophe [apr]','holden','23'],['christophe legendre','holden','23'],['kami_kaze31','kami',''],['tx3rony68z','rony',''],['pikoupok','pikoupok',''],['thibjedi','thibjedi','']];
function livery(name){return liveries.find(x=>(name||'').toLocaleLowerCase('fr').includes(x[0]))}
function car(name,id){
  // Classements : miniature de la livrée (skin) du pilote — photo dédiée, livrée importée
  // de la fiche voiture ou aperçu AssettoHosting — à défaut le nom du modèle.
  const d=Object.assign({id,name},allDrivers().find(x=>x.id===id)||{});
  const src=discordSkinSrc(d);
  if(src){
    const remote=String(src).startsWith('/api/ah-skin-preview?');
    return `<img class="car-thumb" src="${esc(src)}" alt="Voiture de ${esc(name)}" loading="lazy"${remote?' onerror="this.hidden=true;this.nextElementSibling.hidden=false"':''}>`
      +(remote?`<span class="muted" hidden>${esc(carModel(name)||'Aperçu indisponible')}</span>`:'');
  }
  const isLola=!eventContext||eventContext.slug===LEGACY_DEFAULT_SLUG||eventContext.slug===ACTIVE_LOLA_SLUG;
  if(!isLola)return `<span class="muted">${esc(carModel(name)||'—')}</span>`;
  return '<span class="muted">Visuel à ajouter</span>';
}
function carModel(name){
  // find model from current event sessions
  for(const s of sessions){for(const r of (s.results||[])){if(r.name===name)return r.model||''}}
  return '';
}
function number(name){let l=livery(name);return l&&l[2]?`<span class="race-number">${esc(l[2])}</span>`:'—'}

// Per-event points helper using current pointsConfig()
function baseFull(place,multiplier){
  const sc=pointsConfig().pointsScale||DEFAULT_POINTS.pointsScale;
  return (sc[place-1]||0)*multiplier;
}

function championshipPointsMap(pm){
  if(typeof window!=='undefined'&&typeof window.championshipPointsAdjustments==='function'){
    return window.championshipPointsAdjustments(pm);
  }
  const out=new Map();
  if(!pm||typeof pm!=='object')return out;
  for(const k in pm){
    const a=pm[k];
    if(!a||typeof a!=='object')continue;
    const delta=Number(a.pointsDelta);
    if(!Number.isFinite(delta)||delta===0)continue;
    const did=a.driverId||(k.startsWith('champ:')?k.split(':')[1]:k.split(':')[2]);
    if(!did)continue;
    out.set(did,(out.get(did)||0)+delta);
  }
  return out;
}
function pointsAdjCell(val){
  const n=Number(val)||0;
  if(!n)return '<td class="muted">—</td>';
  if(n<0)return `<td class="penalty">${n}</td>`;
  return `<td style="color:#3b6341;font-weight:700">+${n}</td>`;
}

// ---------- Classements (adapté au barème courant) ----------
function calculate(){
  sessions.forEach(s=>s.results.forEach(r=>{
    delete r.comPenalty;delete r.comDQ;delete r.comWarning;delete r.adjustment;r.comTimeAdd=0;
  }));
  const warnCount=new Map();
  for(const k in penMap){const adj=penMap[k];const did=k.split(':')[2];if(adj.warning)warnCount.set(did,(warnCount.get(did)||0)+1)}
  sessions.forEach(race=>{
    if(race.type!=='RACE')return;
    race.results.forEach(p=>{
      let base;
      if(Number.isFinite(p._eff))base=p._eff;
      else{let serverNs=Number(p.penaltyTime)||0;let bt=Number.isFinite(p.time)?p.time:10**18;base=bt+serverNs/1e6;if(p.lapPenalty)base=10**18}
      p.finalTime=base+(p.comTimeAdd||0);p.finalDQ=p.disqualified||p.comDQ;
    });
  });
  let rs=rounds(),ds=allDrivers(),map=new Map(ds.map(d=>[d.id,{...d,rounds:Array(rs.length).fill(0),merit:Array(rs.length).fill(0),details:[],warnings:warnCount.get(d.id)||0}]));
  const cfg=pointsConfig();
  const sc=cfg.pointsScale||DEFAULT_POINTS.pointsScale;
  const polePts=cfg.polePoints||0;
  const doubleLong=cfg.doubleLongRaces!==false;
  const longMin=cfg.longRaceMinutes||60;
  const minPct=cfg.minPercentDistance||0.75;
  function effDQ(p){return p.finalDQ||p.disqualified||p.comDQ}
  function raceTime(p){return p.finalTime!=null?p.finalTime:p.time}
  function raceWin(race){return race.results.find(r=>!effDQ(r)&&Number.isFinite(raceTime(r)))}
  function finishStatus(race,p){
    if(effDQ(p))return {full:false};
    let win=raceWin(race);if(!win)return {full:false};
    let wl=win.laps,winEff=raceTime(win),eff=raceTime(p);
    let finished=Number.isFinite(eff)&&Number.isFinite(winEff)&&eff>=winEff;
    return {full:finished&&p.laps>=wl*minPct};
  }
  function fastestOfRace(race){
    let b=Infinity,bid=null;
    race.results.forEach(p=>{let s=finishStatus(race,p);if(s.full&&Number.isFinite(p.best)&&p.best>0&&p.best<b){b=p.best;bid=p.id}});
    return bid;
  }
  for(let r of rs)for(let sess of r.sessions){if(sess.type==='RACE'||sess.type==='QUALIFY')sess.results=sortSession(sess)}
  for(let j=0;j<rs.length;j++){
    let r=rs[j],races=r.sessions.filter(s=>s.type==='RACE'),qual=r.sessions.find(s=>s.type==='QUALIFY'),multiplier=races.length===1&&doubleLong?2:1;
    const qPole=qual&&qual.results.find(p=>{
      const best=Number.isFinite(p._adjustedBest)?p._adjustedBest:p.best;
      return !p.disqualified&&!p.comDQ&&!p.comDNS&&!p.comDNF&&!p._dq&&(p.laps||0)>=2&&Number.isFinite(best)&&best>0&&best<1e17;
    });
    for(let race of races){
      let clsIdx=0;
      race.results.forEach((p,i)=>{
        let d=map.get(p.id);if(!d)return;
        let s=finishStatus(race,p),pts=0,place=i+1;
        if(s.full){clsIdx++;pts=(sc[clsIdx-1]||0)*multiplier}
        if(effDQ(p))pts=0;
        d.rounds[j]+=pts;
        if(pts>0){
          let mm=2*multiplier;
          if(typeof p.grid==='number'&&p.grid>0){let gain=p.grid-place;if(gain>=6)mm+=3*multiplier;else if(gain>=4)mm+=2*multiplier;else if(gain>=2)mm+=1*multiplier}
          d.merit[j]+=mm;
        }
      });
    }
    if(qPole&&polePts){
      const d=map.get(qPole.id);
      if(d)d.rounds[j]+=polePts*multiplier;
    }
  }
  let before=new Map;map.forEach(d=>before.set(d.id,0));
  for(let j=0;j<rs.length;j++){
    let r=rs[j],races=r.sessions.filter(s=>s.type==='RACE'),multiplier=races.length===1&&doubleLong?2:1;
    let sorted=[...before.entries()].sort((a,b)=>b[1]-a[1]);
    sorted.forEach(([id])=>{let cur=before.get(id);before.set(id,sorted.findIndex(([,p])=>p===cur)+1)});
    let qBest={};const qual=r.sessions.find(s=>s.type==='QUALIFY');if(qual)qual.results.forEach(p=>{if(Number.isFinite(p.best)&&p.best>0)qBest[p.id]=p.best});
    for(let race of races){
      let fid=fastestOfRace(race);
      race.results.forEach((p,i)=>{
        let d=map.get(p.id);if(!d)return;let s=finishStatus(race,p);if(!s.full)return;
        if(p.id===fid)d.merit[j]+=1*multiplier;
        if(qBest[p.id]&&Number.isFinite(p.best)&&p.best<qBest[p.id])d.merit[j]+=1*multiplier;
        if(j>0){let prev=before.get(p.id);if(typeof prev==='number'){let better=prev-(i+1);if(better>3)d.merit[j]+=2*multiplier;else if(better>=3)d.merit[j]+=1*multiplier}}
        if(!p.hasPenalty&&!p.penaltyTime&&!p.lapPenalty&&!p.disqualified&&!p.comDQ&&!(p.comTimeAdd>0))d.merit[j]+=1*multiplier;
      });
    }
    map.forEach(d=>before.set(d.id,(before.get(d.id)||0)+d.rounds[j]));
  }
  const ptsAdj=championshipPointsMap(penMap);
  return [...map.values()].map(d=>{
    const pointsAdj=ptsAdj.get(d.id)||0;
    return {...d,pointsAdj,total:d.rounds.reduce((a,b)=>a+b,0)+pointsAdj,joker:jokerTotal(d.rounds)+pointsAdj,meritTotal:d.merit.reduce((a,b)=>a+b,0)};
  });
}
function meritRows(){let rs=rounds(),ds=calculate();ds.sort((a,b)=>b.meritTotal-a.meritTotal||a.name.localeCompare(b.name));const isL=!eventContext||eventContext.slug===LEGACY_DEFAULT_SLUG||eventContext.slug===ACTIVE_LOLA_SLUG;const carCol=isL?'Voiture':'Modèle';return table(['Pos.','N°','Pilote',carCol,...rs.map(x=>'M'+x.number),'Total mérite'],ds.map((d,i)=>`<tr><td class="pos">${i+1}</td><td>${number(d.name)}</td><td>${driverFlag(d.id)}<b>${esc(d.name)}</b><br><span class="muted">${esc(d.team)}</span></td><td>${car(d.name,d.id)}</td>${d.merit.map(p=>`<td>${p}</td>`).join('')}<td><b>${d.meritTotal}</b></td></tr>`))}
function ranking(){
  if(backendMulti&&!eventContext)return hub();
  const jokerOn=jokerEnabled();
  if(ranktab==='joker'&&!jokerOn)ranktab='pilotes';
  let ds=calculate(),r=rounds(),value=ranktab==='joker'?'joker':'total';
  let tabshtml=tabs([['pilotes','Pilotes'],...(jokerOn?[['joker',jokerTabLabel()]]:[]),['equipes','Équipes'],['merite','Trophée du mérite']],ranktab,'showrank');
  const shareRankBtn=`<button type="button" class="btn secondary small" onclick="downloadRankingDiscordCard()">📸 Fiche Classement (Discord PNG)</button>`;
  if(ranktab==='merite')return `${head('classements','La course aux points','Pilotes, équipes et Trophée du mérite.')}${tabshtml}<div class="panel"><div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap"><h2>Trophée du mérite</h2>${shareRankBtn}</div><p class="note">Course terminée, meilleur tour en course, meilleur temps en course qu'en qualification, progression depuis la grille, résultat meilleur que son classement général à partir de la manche 2, et absence de pénalité post-course. Les manches d'une heure rapportent le double.</p>${meritRows()}</div>`;
  let rows;
  if(ranktab==='equipes'){
    let teams=new Map;
    ds.forEach(d=>{let t=(d.team||'').trim();if(!t||/indépendant/i.test(t))return;let key=t.toLocaleLowerCase('fr');if(!teams.has(key))teams.set(key,{name:t,rounds:Array(r.length).fill(0),pointsAdj:0,count:0});let team=teams.get(key);team.count++;team.pointsAdj+=(d.pointsAdj||0);for(let j=0;j<r.length;j++)team.rounds[j]+=d.rounds[j]});
    const hasTeamAdj=[...teams.values()].some(t=>t.pointsAdj);
    let arr=[...teams.values()].map(t=>({...t,total:t.rounds.reduce((a,b)=>a+b,0)+t.pointsAdj,joker:jokerTotal(t.rounds)+t.pointsAdj})).sort((a,b)=>jokerOn?(b.joker-a.joker):(b.total-a.total));
    rows=table(['Pos.','Équipe issue des fichiers','Pilotes',...r.map(x=>'M'+x.number),...(hasTeamAdj?['Ajust.']:[]),jokerOn?'Total Joker':'Total'],arr.map((t,i)=>`<tr><td class="pos">${i+1}</td><td><b>${esc(t.name)}</b></td><td>${t.count}</td>${t.rounds.map(p=>`<td>${p}</td>`).join('')}${hasTeamAdj?pointsAdjCell(t.pointsAdj):''}<td><b>${jokerOn?t.joker:t.total}</b></td></tr>`));
  }else{
    ds.sort((a,b)=>b[value]-a[value]||a.name.localeCompare(b.name));
    const carHead='Voiture';
    const hasAdj=ds.some(d=>d.pointsAdj);
    rows=table(['Pos.','N°','Pilote',carHead,...r.map(x=>'M'+x.number),...(hasAdj?['Ajust.']:[]),ranktab==='joker'?'Total Joker':'Total'],ds.map((d,i)=>`<tr><td class="pos">${i+1}</td><td>${number(d.name)}</td><td>${driverFlag(d.id)}<b>${esc(d.name)}</b><br><span class="muted">${esc(d.team)}</span></td><td>${car(d.name,d.id)}</td>${d.rounds.map(p=>`<td>${p}</td>`).join('')}${hasAdj?pointsAdjCell(d.pointsAdj):''}<td><b>${d[value]}</b></td></tr>`));
  }
  return `${head('classements','La course aux points','Pilotes et équipes selon le barème de cet événement.')}${tabshtml}<div class="panel"><div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap"><h2>${({pilotes:'Classement général',joker:'Classement Joker',equipes:'Classement équipes'})[ranktab]}</h2>${shareRankBtn}</div><p class="note">${ranktab==='equipes'?(jokerOn?`Points des pilotes cumulés par équipe ; ${jokerDescription()}`:'Points des pilotes cumulés par équipe, toutes manches comprises.'):ranktab==='joker'?jokerDescription():'Tous les résultats sont cumulés.'}</p><p class="note" style="margin-top:-8px"><b>Barème appliqué :</b> ${esc(appliedBaremeLabel())}.</p>${rows}</div>`;
}

// ---------- Espace Événement unifié (Accueil événement + Classements + Résultats + Pilotes) ----------
function isSafeHttpUrl(u){
  if(typeof u!=='string')return false;
  const s=u.trim();
  if(!s)return false;
  return /^https?:\/\/[^\s"'<>]+$/i.test(s)||/^\/(?!\/)[a-z0-9_\-./?=&]+$/i.test(s);
}
function getEventInfo(evCtx){
  const ctx=evCtx||eventContext||{};
  const raw=(ctx.data&&ctx.data.eventInfo&&typeof ctx.data.eventInfo==='object')?ctx.data.eventInfo:{};
  const isLola=!ctx.slug||ctx.slug===LEGACY_DEFAULT_SLUG||ctx.slug===ACTIVE_LOLA_SLUG;
  let detectedModel='';
  for(const s of sessions){
    for(const r of (s.results||[])){
      if(r&&r.model){detectedModel=r.model;break;}
    }
    if(detectedModel)break;
  }
  const cfg=pointsConfig();
  const defaultCar=isLola?'Lola T290 · Prototypes historiques':(detectedModel||`${eventKindMeta(ctx.kind).label} · Assetto Corsa`);
  const defaultSchedule='Mercredi soir · Informations & briefing sur le Discord GDSP';
  const defaultBriefing=isLola
    ?`Six manches historiques, l'esprit Gentleman Driver et tout le suivi du championnat réunis au même endroit : affiche officielle, calendrier, ${ctx.kind==='archive'?'podium':'podium provisoire'}, classements, résultats et fiches pilotes.`
    :"Retrouvez sur cette page l'affiche officielle, les informations pratiques, le calendrier des manches et l'accès direct aux classements, résultats et fiches pilotes de l'événement.";
  const defaultFormat=`${cfg.doubleLongRaces!==false?'Manches à course unique (1h) à points doublés · ':''}${cfg.polePoints?'+'+cfg.polePoints+' pt pole en qualification · ':''}${Number(cfg.fastestLapPoints)>0?'+'+cfg.fastestLapPoints+' pt meilleur tour en course · ':''}${Math.round((cfg.minPercentDistance||0.75)*100)} % de distance minimale pour marquer des points.`;
  return {
    car:String(raw.car||'').trim()||(ctx.data?.modSelection?.cars||[]).map(c=>c.name).join(' / ')||defaultCar,
    schedule:String(raw.schedule||'').trim()||defaultSchedule,
    briefing:String(raw.briefing||'').trim()||defaultBriefing,
    formatText:String(raw.formatText||'').trim()||defaultFormat,
    rulesUrl:isSafeHttpUrl(raw.rulesUrl)?raw.rulesUrl.trim():'',
    skinsUrl:isSafeHttpUrl(raw.skinsUrl)?raw.skinsUrl.trim():'',
    registrationUrl:isSafeHttpUrl(raw.registrationUrl)?raw.registrationUrl.trim():'',
    discordUrl:isSafeHttpUrl(raw.discordUrl)?raw.discordUrl.trim():'https://discord.gg/kDZXwRgRS'
  };
}
// Windows n'affiche pas toujours les emojis de drapeaux : images locales
// Twemoji seulement pour les codes présents, sans modifier les données enregistrées.
const eventFlagCodes=new Set('AC AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CP CQ CR CU CV CW CX CY CZ DE DG DJ DK DM DO DZ EA EC EE EG EH ER ES ET EU FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU IC ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TA TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM UN US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'.split(' '));
function renderEventFlags(escaped){
  return escaped.replace(/[\u{1f1e6}-\u{1f1ff}]{2}/gu,flag=>{
    const code=Array.from(flag,c=>String.fromCharCode(c.codePointAt(0)-0x1f1e6+65)).join('');
    if(!eventFlagCodes.has(code))return flag;
    let country=code;
    try{country=new Intl.DisplayNames(['fr'],{type:'region'}).of(code)||code;}catch(_){}
    return `<img class="event-country-flag" src="/assets/flags/${code.toLowerCase()}.svg" alt="${esc('Drapeau : '+country)}">`;
  });
}
// Icône d'un lien selon son adresse ou son libellé : serveur, live timing, inscription,
// circuit, voiture, ou lien générique.
function eventLinkIcon(href,label){
  const h=String(href||'').toLowerCase(),l=String(label||'').toLowerCase();
  if(/live.?timing/.test(h)||/live.?timing|chronos?/.test(l))return 'stopwatch';
  if(/acstuff\.club|assettohosting\.com\/s\/|\/join\?ip=/.test(h)||/serveur|server/.test(l))return 'server';
  if(/\/championship\/|inscription|register/.test(h+l))return 'ticket';
  if(/\bvoitures?\b|\bmod\b/.test(l))return 'car';
  if(/\bcircuits?\b|\bpiste\b|\btrack\b/.test(l))return 'flag';
  if(/overtake\.gg|mega\.nz|drive\.google|download|\.zip\b/.test(h)||/skin|telecharg|télécharg/.test(l))return 'download';
  if(/discord\.gg|discord\.com/.test(h))return 'chat';
  return 'link';
}
// Libellé court d'un lien sans texte : « Serveur », « Live timing », « Inscription »… plutôt
// que l'adresse brute.
// Boutons d'insertion de liens dans le briefing de l'événement (administration).
const BRIEFING_LINKS=[
  {key:'serveur',icon:'server',label:'Serveur',hint:'Adresse du serveur de course'},
  {key:'timing',icon:'stopwatch',label:'Live Timing',hint:'Adresse du live timing'},
  {key:'inscription',icon:'ticket',label:'Inscription',hint:'Adresse du championnat AssettoHosting'},
  {key:'circuit',icon:'flag',label:'Circuit',hint:'Adresse de téléchargement du circuit'},
  {key:'voiture',icon:'car',label:'Voiture',hint:'Adresse de téléchargement du mod'}
];
function insertBriefingLink(key){
  const def=BRIEFING_LINKS.find(item=>item.key===key);
  const area=document.getElementById('evinfo-briefing');
  if(!def||!area)return;
  const url=window.prompt(def.hint+' (https://…)');
  if(!url)return;
  const token=`[${def.label}] <${url.trim()}>`;
  const start=area.selectionStart??area.value.length,end=area.selectionEnd??start;
  const before=area.value.slice(0,start),after=area.value.slice(end);
  const separator=before&&!/\s$/.test(before)?' ':'';
  area.value=before+separator+token+after;
  area.focus();
  const caret=(before+separator+token).length;
  try{area.setSelectionRange(caret,caret);}catch(_){/* champ non focusable */}
}
function eventLinkLabel(href,ctx){
  const h=String(href||'').toLowerCase();
  const icon=eventLinkIcon(h,ctx||'');
  if(icon==='stopwatch')return 'Live timing';
  if(icon==='server')return 'Serveur';
  if(icon==='ticket')return 'Inscription';
  if(icon==='download')return /skin/.test(String(ctx||''))?'Skins':'Téléchargement';
  if(icon==='chat')return 'Discord';
  try{return new URL(href).hostname.replace(/^www\./,'');}catch(_){return 'Lien';}
}
// Type de lien déduit du texte qui précède une URL seule : la ligne « Voiture : … <url> »,
// ou une ligne numérotée qui suit un en-tête « Circuit : … » (sans ligne vide entre les deux).
function eventLinkContext(before){
  const lines=String(before||'').split('\n');
  const types='voitures?|circuits?|piste|serveurs?|live[\\s-]?timing|inscriptions?|skins?';
  const norm=v=>v.toLowerCase().replace(/[\s-]+/g,' ');
  const same=String(lines[lines.length-1]||'');
  const head=new RegExp('^\\s*('+types+')\\b\\s*[:=]','i');
  const own=same.match(head);
  if(own)return norm(own[1]);
  // Ligne numérotée (ou puce) : on remonte jusqu'à l'en-tête « Circuit : », « Voiture : »… du même paragraphe.
  if(/^\s*(\d{1,2}\s*[.)-]|[-•*])\s*/.test(same)||!same.trim()){
    for(let i=lines.length-2;i>=0;i--){
      const line=lines[i].trim();
      if(!line)break;
      const m=line.match(head);
      if(m)return norm(m[1]);
    }
    return '';
  }
  const any=same.match(new RegExp('\\b('+types+')\\b','i'));
  return any?norm(any[1]):'';
}
function eventLinkPill(href,label,icon){
  icon=icon||eventLinkIcon(href,label);
  return `<a class="ev-link-pill" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(label||href)}">${gdspIcon(icon)}<span>${renderEventFlags(esc(label||href))}</span></a>`;
}
function renderEventRichText(value){
  const input=String(value??'').replace(/\r\n?/g,'\n');
  // Formes reconnues : [libellé](url), [libellé] <url> (style Discord) et URL seule.
  const pattern=/\[([^\]\n]{1,120})\]\s*\(?\s*<?(https?:\/\/[^)\s>]+)>?\s*\)?|<?(https?:\/\/[^\s<>"']+)>?/gi;
  const addText=text=>renderEventFlags(esc(text)).replace(/\n/g,'<br>');
  // Un emoji placé juste avant le lien ferait doublon avec l'icône de la pastille.
  const trimEmoji=text=>text.replace(/[\u{1F000}-\u{1FAFF}\u2190-\u21FF\u2300-\u23FF\u2600-\u27BF\u2B00-\u2BFF\u{FE0F}\u200D]+\s*$/u,'');
  let html='',offset=0,match;
  while((match=pattern.exec(input))){
    html+=addText(trimEmoji(input.slice(offset,match.index)));
    const label=match[1],raw=match[2]||match[3]||'';
    const href=raw.replace(/[.,!?;:]+$/,'');
    if(!isSafeHttpUrl(href))html+=addText(match[0]);
    else if(label!==undefined)html+=eventLinkPill(href,label);
    else{
      // URL sans libellé : l'icône et le libellé viennent du texte qui précède (« Voiture : », « Circuit : »…).
      const ctx=eventLinkContext(input.slice(0,match.index));
      const label=/^(voiture|circuit|piste)$/.test(ctx)?'Télécharger':eventLinkLabel(href,ctx);
      html+=eventLinkPill(href,label,ctx?eventLinkIcon(href,ctx):null)+addText(raw.slice(href.length));
    }
    offset=pattern.lastIndex;
  }
  return html+addText(input.slice(offset));
}
function defaultSportingRules(ev,infoObj,cfg){
  const points=cfg&&Array.isArray(cfg.pointsScale)?cfg.pointsScale:DEFAULT_POINTS.pointsScale;
  const jokerless=!!(ev&&JOKERLESS_KINDS.includes(ev.kind));
  const joker=jokerEnabledFor(ev,cfg)&&!jokerless
    ?(shouldDropWorstJoker()?'1 pire manche décomptée':(Number(cfg&&cfg.jokerCount)>0?`${cfg.jokerCount} meilleures manches`:'Toutes les manches'))
    :(jokerless?`Sans Joker (${eventKindMeta(ev.kind).label.toLowerCase()})`:'Sans Joker');
  return [
    {label:'Catégorie',value:infoObj.car},
    {label:'Distribution des points',value:points.join(' - ')},
    {label:'Course longue (1h)',value:cfg&&cfg.doubleLongRaces!==false?'Points doublés (×2)':'Barème standard'},
    {label:'Bonus Pole Qualif',value:cfg&&cfg.polePoints?'+'+cfg.polePoints+' point'+(Number(cfg.polePoints)>1?'s':''):'Aucun'},
    {label:'Meilleur Temps en course',value:Number(cfg&&cfg.fastestLapPoints)>0?'+'+cfg.fastestLapPoints+' point'+(Number(cfg.fastestLapPoints)>1?'s':''):'Aucun'},
    {label:'Règle Joker',value:joker}
  ];
}
function eventSportingRules(ev,infoObj,cfg){
  const saved=ev&&ev.data&&ev.data.eventInfo&&ev.data.eventInfo.sportingRules;
  const structured=structuredRulesRows(ev,infoObj,cfg);
  const source=structured||(Array.isArray(saved)?saved:defaultSportingRules(ev,infoObj,cfg));
  return source.slice(0,40).filter(row=>row&&typeof row==='object').map(row=>({
    label:String(row.label||'').trim().slice(0,100),
    value:String(row.value||'').trim().slice(0,500)
  })).filter(row=>row.label||row.value);
}
function getEventGallery(evCtx){
  const ctx=evCtx||eventContext;
  const arr=(ctx&&ctx.data&&Array.isArray(ctx.data.galleryImages))?ctx.data.galleryImages:[];
  return arr.filter(g=>g&&isSafePosterSrc(g.src)).map(g=>({src:g.src.trim(),caption:String(g.caption||'').trim(),filename:String(g.filename||'').trim()}));
}
function eventHome(){
  if(backendMulti&&!eventContext)return hub();
  const ev=eventContext||{slug:LEGACY_DEFAULT_SLUG,name:'International Series Lola T290',kind:'championship',pointsConfig:DEFAULT_POINTS,data:{}};
  // Liste des vidéos (boutons ▶ du calendrier) chargée en arrière-plan.
  if(!eventVideosCache||eventVideosCache.slug!==eventVideoSlug())loadEventVideos();
  const infoObj=getEventInfo(ev);
  const rs=rounds();
  const ds=allDrivers();
  const allAhEntrants=Array.isArray(ev.data?.ahEntrants)?ev.data.ahEntrants.filter(e=>e&&typeof e.name==='string'&&e.name.trim()).slice(0,500):[];
  const ahEntrants=GDSPEntrantRoles.drivers(allAhEntrants),serviceEntrants=GDSPEntrantRoles.services(allAhEntrants);
  const cfg=pointsConfig();
  const posterBlock=renderEventPosterBlock();
  const adminPosterHint=(!posterBlock&&adminAuth&&currentSlug)
    ?`<div class="panel" style="margin-bottom:22px;text-align:center;background:#f4ecd8"><p class="note" style="margin:0 0 10px">Aucune affiche officielle n'est encore enregistrée pour <b>${esc(ev.name)}</b>.</p><button type="button" class="btn secondary small" onclick="adminTab='events';go('admin')">🖼️ Ajouter une affiche dans Administration → Événements</button></div>`
    :'';

  const importedDates=new Set(rs.map(r=>String(r.date).slice(0,10)));
  const plannedExtras=(customCalendar&&typeof customCalendar==='object')
    ?Object.entries(customCalendar)
      .filter(([dt,val])=>dt&&val&&!importedDates.has(String(dt).slice(0,10)))
      .sort(([a],[b])=>a.localeCompare(b))
      .map(([dt,val])=>({date:dt,track:calendarRoundLabel(val)}))
    :[];
  const isLola=!ev.slug||ev.slug===LEGACY_DEFAULT_SLUG||ev.slug===ACTIVE_LOLA_SLUG;
  const totalExpected=Number(cfg.expectedRounds)||(isLola?Math.max(6,rs.length+plannedExtras.length):(rs.length+plannedExtras.length));

  const carParts=infoObj.car.split('·');
  const carMain=(carParts[0]||'Assetto Corsa').trim();
  const carSub=(carParts.slice(1).join('·')||'Assetto Corsa').trim();

  const registerLink=`<a class="ev-register" href="${esc(infoObj.registrationUrl||infoObj.discordUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Ouvrir les inscriptions (nouvel onglet)">Inscriptions<svg aria-hidden="true" width="22" height="18" viewBox="0 0 24 18"><path fill="#d7a347" stroke="#765623" d="M2 3h20v4a2 2 0 0 0 0 4v4H2v-4a2 2 0 0 0 0-4z"/><path stroke="#765623" stroke-dasharray="2 1" d="M16 4v10"/></svg></a>`;
  const kpisHtml=`<div class="ev-kpis">`
    +`<div class="ev-kpi"><span class="label">Progression saison</span><strong>${totalExpected?`${String(rs.length).padStart(2,'0')} / ${String(totalExpected).padStart(2,'0')}`:String(rs.length).padStart(2,'0')}</strong><small>${rs.length?`${rs.length} manche(s) disputée(s)`:'Coup d’envoi à venir'}</small></div>`
    +`<div class="ev-kpi gold"><span class="label">Pilotes engagés</span>${ev.kind==='archive'?`<strong>${ds.length}</strong><small>Classés ou ayant pris un départ</small>`:`<strong>${ahEntrants.length||ds.length||registerLink}</strong>${ahEntrants.length||ds.length?registerLink:''}<small>${ahEntrants.length?'Engagés AssettoHosting':ds.length?'Classés ou ayant pris un départ':infoObj.registrationUrl?'Accéder aux inscriptions':'Ouvertes sur le Discord GDSP'}</small>`}</div>`
    +`<div class="ev-kpi green"><span class="label">Voiture / Plateau</span><strong style="font-size:21px;line-height:1.2">${esc(carMain)}</strong><small>${esc(carSub)}</small></div>`
    +`<div class="ev-kpi red"><span class="label">Coefficient Global</span><strong>×${formatGlobalCoef(cfg.globalCoef??eventKindMeta(ev.kind).coef)}</strong><small>${cfg.polePoints?`+${cfg.polePoints} pt pole · `:''}${Number(cfg.fastestLapPoints)>0?`+${cfg.fastestLapPoints} pt meilleur tour · `:''}${Math.round((cfg.minPercentDistance||0.75)*100)} % distance min.</small></div>`
    +`</div>`;

  const linksArr=[];
  if(infoObj.rulesUrl)linksArr.push({icon:'book',tint:'',label:"Règlement de l'événement",hint:'Consulter le document',url:infoObj.rulesUrl,ext:true});
  if(infoObj.skinsUrl)linksArr.push({icon:'palette',tint:'gold',label:'Pack Skins / Téléchargement',hint:'Ressources événement',url:infoObj.skinsUrl,ext:true});
  if(infoObj.discordUrl)linksArr.push({icon:'chat',tint:'',label:'Salon Discord GDSP',hint:'Inscriptions, briefing & annonces',url:infoObj.discordUrl,ext:true});
  if(eventCommissionMode(ev)==='active'){
    linksArr.push({icon:'scale',tint:'red',label:'Commission de course',hint:'Suivi & réclamations',url:'/commission?event='+encodeURIComponent(ev.slug||currentSlug||''),ext:false});
  }

  const sportingRows=eventSportingRules(ev,infoObj,cfg);
  const infoGridHtml=`<div class="ev-two-col">`
    +`<div class="panel"><div class="eyebrow">Présentation de l'événement</div><h2 style="margin-top:4px">Briefing &amp; Infos pratiques</h2>`
    +`<p class="note" style="font-size:14px;color:#3d4745">${renderEventRichText(infoObj.briefing)}</p>`
    +`<p class="note" style="margin-top:10px"><b>${gdspIcon('calendar')} Rendez-vous :</b> ${renderEventRichText(infoObj.schedule)}</p>`
    +(linksArr.length?`<div class="ev-links">${linksArr.map(l=>`<a class="ev-link-item" href="${esc(l.url)}"${l.ext?' target="_blank" rel="noopener"':''}><span class="ev-link-main"><i class="ev-link-ico ${l.tint||''}">${gdspIcon(l.icon)}</i><span>${esc(l.label)}</span></span><small>${esc(l.hint)} ${l.ext?'↗':'→'}</small></a>`).join('')}</div>`:'')
    +`</div>`
    +`<div class="panel"><div class="eyebrow">Règlement sportif</div><h2 style="margin-top:4px">Format &amp; Barème</h2>`
    +(ev.data?.eventInfo?.sportingStructured?'':`<p class="note">${renderEventRichText(infoObj.formatText)}</p>`)
    +(sportingRows.length?`<ul class="ev-spec-list">${sportingRows.map(row=>`<li><span>${esc(row.label)}</span><b>${renderEventRichText(row.value)}</b></li>`).join('')}</ul>`:`<p class="note">Aucune ligne de règlement sportif configurée.</p>`)
    +`</div></div>`;

  const calRows=[];
  rs.forEach((r,idx)=>{
    const races=r.sessions.filter(s=>s.type==='RACE');
    const fmtLbl=(races.length===1&&cfg.doubleLongRaces!==false)?'Endurance (points ×2)':`${races.length} course${races.length>1?'s':''}`;
    let winTxt='';
    if(races[0]){
      const sorted=sortSession(races[0]);
      const win=sorted.find(x=>!x._dq&&!x.comDNF&&!x.comDNS);
      if(win&&win.name)winTxt=`${gdspIcon('trophy','ev-win-ico')} ${esc(win.name)}`;
    }
    const replayLinks=races.map((_,raceIdx)=>{
      const replayName=`${ev.slug||currentSlug}-m${r.number}-course-${raceIdx+1}.acreplay`;
      const video=eventVideoFor(r.number,raceIdx+1);
      return `${video?`<a class="btn secondary small" href="/evenements/${encodeURIComponent(ev.slug||currentSlug)}/replay" aria-label="Regarder la vidéo de la course ${raceIdx+1} de la manche ${r.number}">▶ Course ${raceIdx+1}</a>`:''}<a class="btn secondary small" href="/api/replays/${encodeURIComponent(replayName)}" aria-label="Télécharger la course ${raceIdx+1} de la manche ${r.number}">Course ${raceIdx+1} ↓</a>`;
    }).join('');
    calRows.push(`<div class="ev-cal-row done"><div class="ev-cal-num">M${r.number}</div><div><b>${esc(r.track)}</b> &nbsp; <span class="muted">· ${esc(fmtLbl)}</span><div class="muted" style="margin-top:2px">${date(r.date)}${winTxt?` &nbsp;·&nbsp; <span style="color:#3b6341;font-weight:700;display:inline-flex;align-items:center;gap:4px">${winTxt}</span>`:''}</div></div><div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end"><button type="button" class="btn secondary small" onclick="openEventRoundResult(${idx})">Résultats →</button>${replayLinks}</div></div>`);
  });
  plannedExtras.forEach((p,idx)=>{
    const mNum=rs.length+idx+1;
    calRows.push(`<div class="ev-cal-row"><div class="ev-cal-num">M${mNum}</div><div><b>${esc(p.track)}</b> &nbsp; <span class="muted">· Programmée</span><div class="muted" style="margin-top:2px">${date(p.date)}</div></div><div><span class="tag" style="background:#efe6d0;color:#6d726c">À VENIR</span></div></div>`);
  });

  const calendarPanel=`<div class="panel"><div class="eyebrow">Programme de la saison</div><h2 style="margin-top:4px">Calendrier des manches</h2>${calRows.length?`<div>${calRows.join('')}</div>`:`<p class="note">Aucune manche programmée ou importée pour l'instant.</p>`}</div>`;

  const isArchived=ev.kind==='archive';
  let podiumPanel='';
  if(rs.length>0&&ds.length>0){
    const standings=calculate().slice().sort((a,b)=>b.total-a.total||a.name.localeCompare(b.name));
    const top3=standings.slice(0,3);
    const meritLeader=standings.slice().sort((a,b)=>b.meritTotal-a.meritTotal||a.name.localeCompare(b.name))[0];
    podiumPanel=`<div class="panel"><div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap"><div><div class="eyebrow">Situation au championnat</div><h2 style="margin-top:4px">${isArchived?'Podium':'Podium provisoire'}</h2></div><button type="button" class="btn small" onclick="setEventSubTab('classement')">Classement complet →</button></div>`
      +`<div style="margin-top:12px">${top3.map((p,i)=>`<div class="ev-podium-row" data-did="${esc(p.id)}" onclick="openEventDriver(this.dataset.did)"><div style="display:flex;align-items:center;gap:12px"><span class="podium-pill p${i+1}">P${i+1}</span><div><b>${esc(p.name)}</b>${number(p.name)!=='—'?' &nbsp;'+number(p.name):''}<div class="muted">${esc(p.team||'Pilote indépendant')} · Joker : ${p.joker} pts</div></div></div><div style="text-align:right"><strong style="font-family:Impact,sans-serif;font-size:24px;color:var(--ink)">${p.total} <small style="font-family:Arial;font-size:11px;color:#6d726c">PTS</small></strong></div></div>`).join('')}</div>`
      +(meritLeader&&meritLeader.meritTotal>0?`<div style="margin-top:14px;padding:11px 14px;background:#efe6d0;border-left:4px solid #d7a347;font-size:12px;display:flex;justify-content:space-between;align-items:center;gap:8px"><span>🎖 <b>Leader Trophée du mérite :</b> ${esc(meritLeader.name)} (${meritLeader.meritTotal} pts)</span><a style="color:var(--red);font-weight:700;cursor:pointer" onclick="ranktab='merite';setEventSubTab('classement')">Voir →</a></div>`:'')
      +`</div>`;
  }else if(isArchived){
    podiumPanel=`<div class="panel"><div class="eyebrow">Saison clôturée</div><h2 style="margin-top:4px">Podium</h2><p class="note">Aucune session enregistrée sur cet événement archivé.</p></div>`;
  }else{
    podiumPanel=`<div class="panel"><div class="eyebrow">Inscriptions &amp; Départ</div><h2 style="margin-top:4px">Événement à venir</h2><p class="note">Aucune session n'a encore été disputée sur cet événement. Dès que la première manche sera importée, le podium provisoire, les résultats et les fiches pilotes apparaîtront automatiquement ici.</p><div style="margin-top:16px"><a class="btn" href="${esc(infoObj.discordUrl||'https://discord.gg/kDZXwRgRS')}" target="_blank" rel="noopener">Rejoindre sur Discord ↗</a></div></div>`;
  }

  const entrantsPanel=ahEntrants.length?`<section class="panel ev-entrants" aria-labelledby="ev-entrants-title"><div class="ev-entrants-heading"><div><div class="eyebrow">AssettoHosting · Inscriptions</div><h2 id="ev-entrants-title">Pilotes engagés</h2></div><span class="ev-entrants-count">${ahEntrants.length} engagé${ahEntrants.length>1?'s':''}</span></div><p class="note ev-entrants-note">Liste relevée lors de la dernière actualisation, distincte des résultats et du classement.</p><p class="ev-entrants-scroll-hint">Faites défiler le tableau pour voir toutes les colonnes →</p><div class="ev-entrants-scroll" tabindex="0" role="region" aria-label="Tableau des pilotes engagés"><table aria-label="Pilotes engagés"><thead><tr><th scope="col">Pilote</th><th scope="col">Équipe</th><th scope="col">Livrée</th></tr></thead><tbody>${ahEntrants.map(d=>{
    const skinSrc=entrantSkinImage(d,ev);
    const liveryCell=skinSrc
      ?`<img class="ev-entrant-skin" src="${esc(skinSrc)}" alt="Livrée de ${esc(d.name)}" loading="lazy" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span class="ev-entrants-empty" hidden>Aperçu indisponible</span>`
      :`<span class="ev-entrants-empty">Aperçu indisponible</span>`;
    // Drapeau du pilote (annuaire global, sinon saisie de l'événement) devant son nom, comme dans les classements.
    const known=driverForEntrant(d);
    return `<tr><th scope="row">${known?driverFlag(known.id):''}${esc(d.name)}</th><td>${d.team?esc(d.team):'<span class="ev-entrants-empty">Non renseignée</span>'}</td><td class="ev-entrants-livery-cell">${liveryCell}</td></tr>`;
  }).join('')}</tbody></table></div></section>`:'';
  const servicesPanel=serviceEntrants.length?`<section class="panel"><h2>Véhicules de service</h2><p class="note">Ces inscriptions sont conservées mais ne sont pas comptées parmi les engagés : ${serviceEntrants.map(e=>esc(e.name)+' ('+esc(GDSPEntrantRoles.serviceRole(e))+')').join(', ')}. Les résultats et classements restent inchangés.</p></section>`:'';
  return `<div class="ev-home-wrap"><div class="ev-home-poster">${posterBlock}${adminPosterHint}</div>${kpisHtml}${infoGridHtml}<div class="ev-two-col">${calendarPanel}${podiumPanel}</div>${entrantsPanel}${servicesPanel}</div>`;
}
function ahSkinImage(entrant,ctx=eventContext){
  const data=ctx?.data||{},server=data.ahEntrantsServer||data.ahServer;
  const valid=s=>typeof s==='string'&&s.length>0&&s.length<=128&&s===s.trim()&&!/[\\/\0<>:"|?*]/.test(s)&&!/^\.+$/.test(s)&&!/[. ]$/.test(s);
  if(!server||!valid(entrant?.car)||!valid(entrant?.skin))return '';
  return '/api/ah-skin-preview?'+new URLSearchParams({server,model:entrant.car,skin:entrant.skin});
}
// Pilote connu (résultats) correspondant à un inscrit AssettoHosting, sans ambiguïté de nom.
function driverForEntrant(entrant){
  if(!entrant||!entrant.name)return null;
  const norm=s=>String(s||'').trim().toLocaleLowerCase('fr');
  const found=allDrivers().filter(d=>norm(d.name)===norm(entrant.name));
  if(found.length!==1)return null;
  const e=entrantForDriver(found[0]);
  if(!e||norm(e.car)!==norm(entrant.car)||norm(e.skin)!==norm(entrant.skin))return null;
  return found[0];
}
function entrantSkinImage(entrant,ctx=eventContext){
  // Même visuel que les classements et la fiche pilote : photo dédiée du pilote d'abord,
  // puis livrée importée dans la fiche voiture, puis aperçu AssettoHosting.
  if(ctx===eventContext){
    const d=driverForEntrant(entrant);
    if(d){const photo=driverPhoto(d.id);if(photo)return photo;}
  }
  const model=entrant?.car,skin=entrant?.skin;
  const sheets=Array.isArray(ctx?.data?.carSheets)?ctx.data.carSheets:[];
  const local=sheets.find(c=>c&&(c.id===model||c.name===model))?.liveries?.find(l=>l&&l.id===skin&&isSafeCarMedia(l.image));
  if(local)return localMediaSrc(local.image);
  return ahSkinImage({car:model,skin},ctx);
}
function entrantForDriver(d){
  const norm=s=>String(s||'').trim().toLocaleLowerCase('fr');
  const matches=(eventContext?.data?.ahEntrants||[]).filter(e=>norm(e.name)===norm(d.name));
  const resultMatches=allDrivers().filter(r=>norm(r.name)===norm(d.name));
  return matches.length===1&&resultMatches.length<=1&&(!d.team||!matches[0].team||norm(d.team)===norm(matches[0].team))?matches[0]:null;
}
function driverSkin(d){
  const e=entrantForDriver(d),model=e?.car||d.model,skin=e?.skin||d.skin;
  const local=(eventContext?.data?.carSheets||[]).find(c=>c.id===model)?.liveries?.find(l=>l.id===skin&&isSafeCarMedia(l.image));
  if(local)return localMediaSrc(local.image);
  return ahSkinImage({car:model,skin});
}
function eventDrivers(){
  const ds=allDrivers(),names=new Set(ds.map(d=>String(d.name||'').trim().toLocaleLowerCase('fr')));
  // Les résultats restent intacts ; seules les inscriptions de service
  // reconnues avec certitude ne créent pas de fiche pilote supplémentaire.
  const entrants=GDSPEntrantRoles.drivers(eventContext?.data?.ahEntrants);
  for(const e of entrants){
    const name=String(e?.name||'').trim(),key=name.toLocaleLowerCase('fr');
    if(!name||names.has(key))continue;
    names.add(key);ds.push({id:'ah-entrant-'+shaShort(key),name,team:e.team||''});
  }
  return ds.sort((a,b)=>a.name.localeCompare(b.name));
}
function eventCarSheets(evCtx){
  const ctx=evCtx||eventContext||{},data=ctx.data||{},driverEntrants=GDSPEntrantRoles.drivers(data.ahEntrants);
  const enrich=cars=>{
    const models=[...new Set(driverEntrants.map(e=>e.car).filter(Boolean))];
    const extras=models.filter(id=>!cars.some(c=>c.id===id||c.name===id)).map(id=>localCarSnapshot({id,name:id}));
    return [...cars,...extras].slice(0,12).map(car=>{
      const entries=driverEntrants.filter(e=>e.car===car.id||e.car===car.name);
      const remote=entries.map(e=>({image:ahSkinImage(e,ctx),name:e.name,team:e.team||'',number:''})).filter(e=>e.image);
      return {...car,liveries:[...remote,...(car.liveries||[])].slice(0,80)};
    });
  };
  if(Array.isArray(data.carSheets)&&data.carSheets.length)return enrich(data.carSheets.slice(0,12).map(localCarSnapshot));
  const selected=data.modSelection&&Array.isArray(data.modSelection.cars)?data.modSelection.cars:[];
  if(selected.length)return enrich(selected.slice(0,12).map(localCarSnapshot));
  const manual=String(data.eventInfo&&data.eventInfo.car||'').trim();
  if(manual)return enrich(manual.split(/\s*\/\s*/).filter(Boolean).slice(0,12).map((name,index)=>({
    id:'event-car-'+(index+1),name,brand:'',category:'',year:'',author:'',version:'',description:'',tags:[],specs:{},metadataAvailable:false
  })));
  const models=[...new Set(driverEntrants.map(e=>e.car).filter(Boolean))].slice(0,12);
  if(models.length)return enrich(models.map(id=>localCarSnapshot({id,name:id})));
  const isLola=!ctx.slug||ctx.slug===LEGACY_DEFAULT_SLUG||ctx.slug===ACTIVE_LOLA_SLUG;
  return isLola?[{id:'lola-t290',name:'Lola T290',brand:'Lola',category:'Prototypes historiques',year:'',author:'',version:'',description:'',tags:[],specs:{},metadataAvailable:false}]:[];
}
function carTabBadge(){
  const cars=eventCarSheets(eventContext);
  return cars.length?`${cars.length} modèle${cars.length>1?'s':''}`:'À définir';
}
function localMediaSrc(src){
  const s=String(src||'').trim();
  if(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(s)||s.startsWith('/api/ah-skin-preview?'))return s;
  return '/'+s.replace(/^\/+/,'');
}
function liveryGallery(car){
  const rows=car.liveries;
  return `<gdsp-liveries aria-label="Livrées de ${esc(car.name)}"><img loading="lazy" src="${esc(localMediaSrc(rows[0].image))}" alt="${esc(rows[0].name)}" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><p data-image-missing hidden>Aperçu de livrée indisponible.</p><div><small>LIVRÉES · <span data-count>1 / ${rows.length}</span></small><select aria-label="Choisir une livrée">${rows.map(s=>`<option data-image="${esc(localMediaSrc(s.image))}">${esc([s.number?'N° '+s.number:'',s.name,s.team&&s.team!==s.name?s.team:''].filter(Boolean).join(' · '))}</option>`).join('')}</select>${rows.length>1?`<div role="group" aria-label="Diaporama"><button type="button" data-step="-1" aria-label="Livrée précédente">←</button><button type="button" data-play>Pause</button><button type="button" data-step="1" aria-label="Livrée suivante">→</button></div>`:''}</div></gdsp-liveries>`;
}
function carSheet(){
  if(backendMulti&&!eventContext)return hub();
  const ev=eventContext||{slug:LEGACY_DEFAULT_SLUG,name:'International Series Lola T290',kind:'championship',data:{}};
  const cars=eventCarSheets(ev);
  if(!cars.length)return `<div class="section-head"><div><div class="eyebrow">Événement GDSP</div><h1>Fiche Voiture</h1></div></div><div class="cir-empty"><b>Aucune voiture n’est encore associée à cet événement.</b><br>La fiche apparaîtra dès qu’une voiture sera cochée dans Administration → Événements.</div>${adminAuth?`<p style="margin-top:12px"><button type="button" class="btn secondary" onclick="adminTab='events';go('admin')">Configurer le plateau →</button></p>`:''}`;
  const labels={bhp:'Puissance',torque:'Couple',weight:'Poids',topspeed:'Vitesse maximale',acceleration:'Accélération',pwratio:'Rapport poids / puissance',range:'Autonomie'};
  const numberText=value=>Number(value).toLocaleString('fr-FR',{maximumFractionDigits:1});
  return `<div class="car-sheet-list">${cars.map((car,index)=>{
    const initials=String(car.brand||car.name||'AC').trim().split(/\s+/).map(part=>part[0]).slice(0,3).join('').toUpperCase();
    const specs=Object.entries(car.specs||{}).filter(([key,value])=>labels[key]&&value);
    const heroMeta=[['Constructeur',car.brand||'Non précisé'],['Catégorie',car.category||'Non précisée'],['Année',car.year||'Non précisée'],['Pays',car.country||'Non précisé'],['Auteur du mod',car.author||'Non communiqué'],['Version',car.version||'Non précisée']];
    // Pas de mention de source sous les valeurs : « Marque du mod », « ui_car.json » ou
    // « Classe du mod » n'apportent rien au lecteur.
    const specKpi=(label,value,cls='')=>`<div class="cir-kpi ${cls}"><span>${label}</span><strong>${esc(value||'—')}</strong></div>`;
    const carText=sheetDescription('car',car);
    const description=carText?`<div class="cir-panel"><div class="eyebrow">Présentation du mod</div><h3>Description</h3><p class="cir-src">${renderEventRichText(carText)}</p></div>`:'';
    const tags=car.tags&&car.tags.length?`<div class="car-sheet-tags">${car.tags.map(tag=>`<span class="tag">${esc(tag)}</span>`).join('')}</div>`:'';
    const curveCard=(key,title,unit,color)=>{
      const points=(Array.isArray(car[key])?car[key]:[]).filter(point=>point&&Number.isFinite(point.rpm)&&Number.isFinite(point.value));
      if(points.length<2)return '';
      const ordered=points.slice().sort((a,b)=>a.rpm-b.rpm);
      const minRpm=ordered[0].rpm,maxRpm=ordered[ordered.length-1].rpm;
      const peak=ordered.reduce((best,point)=>point.value>best.value?point:best,ordered[0]);
      const maxValue=Math.max(0,...ordered.map(point=>point.value));
      const yMax=Math.max(1,Math.ceil(maxValue/5))*5;
      const left=52,right=620,top=16,bottom=170,plotHeight=bottom-top;
      const xAt=rpm=>left+(rpm-minRpm)/(maxRpm-minRpm||1)*(right-left);
      const yAt=value=>bottom-value/yMax*plotHeight;
      const grid=[0,0.5,1].map(fraction=>{
        const y=top+plotHeight*fraction,value=yMax*(1-fraction);
        return `<g class="car-curve-gridline"><line x1="${left}" y1="${y}" x2="${right}" y2="${y}"/><text x="${left-8}" y="${y+4}" text-anchor="end">${esc(numberText(value))}</text></g>`;
      }).join('');
      const coordinates=ordered.map(point=>`${xAt(point.rpm).toFixed(2)},${yAt(point.value).toFixed(2)}`).join(' ');
      const curveId=`car-curve-${index}-${key}`;
      return `<div class="car-curve-card"><div class="car-curve-head"><h4>${title}</h4><span>${ordered.length} points</span></div><p class="car-curve-peak"><b>Pic : ${esc(numberText(peak.value))} ${unit}</b> à ${esc(numberText(peak.rpm))} tr/min</p><svg class="car-curve-svg" viewBox="0 0 640 210" role="img" aria-label="${esc(title+' de '+car.name)}"><title id="${curveId}">${esc(title+' de '+car.name)}</title>${grid}<polyline points="${coordinates}" fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${xAt(peak.rpm).toFixed(2)}" cy="${yAt(peak.value).toFixed(2)}" r="4" fill="${color}"/><text class="car-curve-xlabel" x="${left}" y="202">${esc(numberText(minRpm))}</text><text class="car-curve-xlabel" x="${right}" y="202" text-anchor="end">${esc(numberText(maxRpm))} tr/min</text></svg><details class="car-curve-details"><summary>Afficher les ${ordered.length} valeurs</summary><div class="table-wrap"><table class="cir-surfaces car-curve-table"><thead><tr><th>tr/min</th><th>${unit}</th></tr></thead><tbody>${ordered.map(point=>`<tr><td>${esc(numberText(point.rpm))}</td><td>${esc(numberText(point.value))}</td></tr>`).join('')}</tbody></table></div></details></div>`;
    };
    const curveCards=[curveCard('powerCurve','Puissance moteur','bhp','#9c3021'),curveCard('torqueCurve','Couple moteur','Nm','#315b66')].filter(Boolean);
    const curveBlock=curveCards.length?`<div class="cir-panel car-curves-panel"><div class="eyebrow">Données moteur</div><h3>Courbes moteur</h3><div class="car-curves-grid">${curveCards.join('')}</div></div>`:'';
    const modLink=car.url?`<p class="cir-src"><a href="${esc(car.url)}" target="_blank" rel="noopener noreferrer">Page du mod ↗</a></p>`:'';
    const logoBadge=car.logo?`<img class="car-sheet-logo" src="${esc(localMediaSrc(car.logo))}" alt="Logo ${esc(car.brand||car.name)}">`:'';
    const metadataNotice=car.metadataAvailable
      ?(car.metadataSource==='data'
        ?`<p class="cir-src">Données extraites des fichiers locaux (<code>data/</code>, <code>skin.ini</code>, <code>logo.png</code>) du véhicule.</p>`
        :car.metadataSource==='skins'||car.metadataSource==='kunos'
        ?`<p class="cir-src">Données extraites des fichiers locaux Assetto Corsa (<code>logo.png</code>, <code>skin.ini</code>, <code>ui_skin.json</code>, livrées et identification Kunos).</p>`
        :'')
      :`<div class="cir-empty">Les métadonnées <code>ui_car.json</code> ne sont pas disponibles pour cette voiture. La fiche conserve le modèle et les informations renseignées dans l’événement ; les caractéristiques restent à compléter.</div>`;
    return `<section class="car-sheet-card"><div class="cir-hero car-sheet-hero"><div class="cir-hero-txt"><div><div class="cir-kicker"><span class="cir-flag">${cars.length>1?'Voiture '+(index+1):'Plateau engagé'}</span>${logoBadge}<span class="cir-status">${esc(car.brand||'Mod Assetto Corsa')}</span></div><h2>${esc(car.name)}</h2><div class="cir-hero-sub">${esc([car.brand,car.category,car.year].filter(Boolean).join(' · ')||'Fiche du véhicule engagé')}</div><dl class="cir-hero-meta">${heroMeta.map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl></div><div class="cir-hero-actions"><span class="cir-date-chip"><i>MOD</i> Assetto Corsa local</span><span class="cir-winner"><small>Modèle</small>${esc(car.id||car.name)}</span></div></div>${car.liveries?.length?liveryGallery(car):`<div class="car-sheet-mark">${car.logo?`<img class="car-sheet-logo-lg" src="${esc(localMediaSrc(car.logo))}" alt="Logo ${esc(car.brand||car.name)}">`:`<b>${esc(initials)}</b>`}<span>FICHE VOITURE</span></div>`}</div>`
      +`<div class="cir-kpis">${specKpi('Constructeur',car.brand||car.name)}${specKpi('Puissance',car.specs?.bhp,'gold')}${specKpi('Poids',car.specs?.weight,'green')}${specKpi('Catégorie',car.category,'red')}</div>`
      +`${metadataNotice}${tags}${description}${curveBlock}`
      +`<div class="cir-cols"><div class="cir-panel"><div class="eyebrow">Fiche technique</div><h3>Caractéristiques du mod</h3>${specs.length?`<div class="table-wrap"><table class="cir-surfaces"><tbody>${specs.map(([key,value])=>`<tr><td class="muted"><b>${esc(labels[key])}</b></td><td>${esc(value)}</td></tr>`).join('')}</tbody></table></div>`:`<div class="cir-empty">Aucune caractéristique technique n’est renseignée dans le mod.</div>`}</div><div class="cir-panel"><div class="eyebrow">Événement</div><h3>Voiture engagée</h3><div class="cir-optimal"><span>Événement</span><b>${esc(ev.name||'GDSP')}</b></div>${modLink}</div></div></section>`;
  }).join('')}</div>`;
}

// Les noms sont comparés par mots entiers, sans tenir compte des accents ou séparateurs.
function galleryNameKey(value){
  return String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
}
function eventGalleryCircuits(ev){
  const data=ev?.data||{}, candidates=[];
  for(const session of (Array.isArray(data.sessions)?data.sessions:[])){
    if(session&&session.date&&session.track)candidates.push({date:String(session.date).slice(0,10),id:String(session.track),name:track(String(session.track))});
  }
  for(const [date,value] of Object.entries(data.customCalendar||{})){
    for(const entry of calendarRoundTracks(value))candidates.push({date,id:entry.trackId,name:entry.trackName||track(entry.trackId)});
  }
  candidates.sort((a,b)=>a.date.localeCompare(b.date));
  const byId=new Map();
  for(const item of candidates){
    const key=galleryNameKey(item.id);if(!key)continue;
    if(!byId.has(key))byId.set(key,{name:item.name,aliases:new Set()});
    const circuit=byId.get(key);
    for(const alias of [item.id,item.name,track(item.id)]){const normalized=galleryNameKey(alias);if(normalized&&normalized.length>=3)circuit.aliases.add(normalized);}
  }
  return [...byId.values()];
}
function galleryCircuitForFilename(filename,circuits){
  const name=' '+galleryNameKey(String(filename||'').replace(/\.[^.]+$/, ''))+' ';
  let best=null,bestLength=0,ambiguous=false;
  for(const circuit of circuits){
    for(const alias of circuit.aliases){
      if(!name.includes(' '+alias+' '))continue;
      if(alias.length>bestLength){best=circuit;bestLength=alias.length;ambiguous=false;}
      else if(alias.length===bestLength&&best!==circuit)ambiguous=true;
    }
  }
  return ambiguous?null:best;
}
// Galerie de l'événement, accessible depuis Médias.
function eventGalleryTab(){
  const ev=eventContext||{},gallery=getEventGallery(ev),circuits=eventGalleryCircuits(ev);
  const heading=`<div class="section-head" style="margin-top:10px"><div><div class="eyebrow">En piste &amp; dans les stands</div><h2>Galerie de l'événement</h2></div>${gallery.length?'<span class="muted">Cliquer sur une image pour agrandir</span>':''}</div>`;
  if(!gallery.length)return heading+`<div class="panel"><p class="note">Aucune image dans la galerie pour le moment.</p></div>`;
  const groups=new Map(circuits.map(c=>[c,[]])),others=[];
  for(const image of gallery){const circuit=galleryCircuitForFilename(image.filename,circuits);(circuit?groups.get(circuit):others).push(image);}
  const renderGroup=(title,images)=>`<section><h3>${esc(title)} <span class="muted">(${images.length})</span></h3><div class="ev-gallery">${images.map(g=>{
    const cap=g.caption||ev.name||'Image événement';
    return `<div class="ev-gal-card" onclick="openPosterLightbox(this.dataset.src,this.dataset.cap)" data-src="${esc(g.src)}" data-cap="${esc(cap)}"><div class="ev-gal-img-wrap"><img src="${esc(g.src)}" alt="${esc(cap)}" loading="lazy"></div>${g.caption?`<div class="ev-gal-cap"><b>📷</b> ${esc(g.caption)}</div>`:''}</div>`;
  }).join('')}</div></section>`;
  return heading+circuits.filter(c=>groups.get(c).length).map(c=>renderGroup(c.name,groups.get(c))).join('')+(others.length?renderGroup('Autres photos',others):'');
}

// ---------- Onglet Replay : vidéos MP4, une par course ----------
// Fichiers `<slug>-m<manche>-course-<course>.mp4` servis par /api/videos (lecture
// en flux avec Range). La liste est chargée à l'ouverture de l'événement, pour
// l'accueil (boutons ▶ du calendrier) et l'onglet Replay.
let eventVideosCache=null,eventVideosPending=null;
function formatVideoBytes(bytes){
  const n=Number(bytes)||0;
  if(n<=0)return '—';
  if(n<1024*1024)return Math.max(1,Math.round(n/1024))+' Ko';
  if(n<1024*1024*1024)return (n/(1024*1024)).toFixed(n<10*1024*1024?1:0)+' Mo';
  return (n/(1024*1024*1024)).toFixed(2)+' Go';
}
function eventVideoSlug(){return (eventContext&&eventContext.slug)||currentSlug||''}
function eventVideos(){
  const slug=eventVideoSlug();
  return eventVideosCache&&eventVideosCache.slug===slug&&Array.isArray(eventVideosCache.files)?eventVideosCache.files:[];
}
function eventVideoFor(round,course){return eventVideos().find(v=>v&&Number(v.round)===Number(round)&&Number(v.course)===Number(course))||null}
function eventVideoCount(){return eventVideos().length}
function eventReplayBadge(){const n=eventVideoCount();return n?`${gdspIcon('play')} ${n}`:gdspIcon('play')}
async function loadEventVideos(){
  const slug=eventVideoSlug();
  if(!slug||typeof fetch!=='function')return;
  if(eventVideosPending&&eventVideosPending.slug===slug)return eventVideosPending.promise;
  const entry={slug,promise:null};
  entry.promise=(async()=>{
    try{
      const r=await fetch('/api/videos',{cache:'no-store'});
      if(!r.ok)throw new Error('HTTP '+r.status);
      const d=await r.json();
      if(!Array.isArray(d.files))throw new Error('Liste des vidéos invalide.');
      eventVideosCache={slug,files:d.files.filter(f=>f&&f.slug===slug&&typeof f.url==='string')};
    }catch(_){eventVideosCache={slug,files:[],error:true};}
    finally{eventVideosPending=null;}
    if(eventVideoSlug()===slug&&(page==='event'||page==='replay')){try{render();}catch(_){}}
  })();
  eventVideosPending=entry;
  return entry.promise;
}
function eventReplayTab(){
  const ev=eventContext||{},slug=eventVideoSlug(),rs=rounds();
  if(!eventVideosCache||eventVideosCache.slug!==slug)loadEventVideos();
  const loaded=!!(eventVideosCache&&eventVideosCache.slug===slug);
  const total=eventVideoCount();
  const adminReplays=adminAuth?`<div class="panel" style="margin:10px 0"><div class="eyebrow">Administration</div><h3 style="margin:6px 0">Fichiers .acreplay de cet événement</h3><p class="note" style="margin:0 0 10px">L'envoi d'un replay Assetto Corsa se fait sur la page <b>Replays</b> : elle liste les fichiers du serveur et permet de les téléverser (session administrateur). Le nom du fichier est construit automatiquement à partir de l'événement, de la manche et de la course.</p><a class="btn secondary small" href="/replays" target="_blank" rel="noopener">Ouvrir l'envoi des replays .acreplay →</a></div>`:'';
  const intro=`<div class="section-head" style="margin-top:10px"><div><div class="eyebrow">Replays vidéo</div><h2>Revivre les courses</h2></div><span class="muted">${loaded?(total?`${total} vidéo${total>1?'s':''} disponible${total>1?'s':''} · lecture intégrée`:'Aucune vidéo disponible pour le moment'):'Chargement des vidéos…'}</span></div>${adminReplays}`;
  if(!rs.length)return intro+`<div class="panel"><p class="note">Aucune manche importée pour cet événement : les vidéos apparaissent ici, une par course, dès qu'elles sont ajoutées dans l'administration.</p></div>`;
  const blocks=rs.map(r=>{
    const races=r.sessions.filter(s=>s.type==='RACE');
    if(!races.length)return '';
    const cards=races.map((_,i)=>{
      const video=eventVideoFor(r.number,i+1);
      const replayName=`${slug}-m${r.number}-course-${i+1}.acreplay`;
      return `<div class="ev-replay-card"><div class="ev-replay-head"><b>Course ${i+1}</b>${video?`<span class="muted">${formatVideoBytes(video.size)}</span>`:'<span class="muted">—</span>'}</div>`
        +(video
          ?`<video controls preload="metadata" playsinline src="${esc(video.url)}" title="${esc((ev.name||slug)+` · Manche ${r.number} · Course ${i+1}`)}"></video>`
          :`<div class="ev-replay-empty"><span>${gdspIcon('play')}</span>Vidéo à venir</div>`)
        +`<div class="ev-replay-actions">${video?`<a class="btn secondary small" href="${esc(video.url)}" download="${esc(video.name)}">Télécharger la vidéo ↓</a>`:''}<a class="btn secondary small" href="/api/replays/${encodeURIComponent(replayName)}" aria-label="Télécharger le replay Assetto Corsa de la course ${i+1}">Replay .acreplay ↓</a></div></div>`;
    }).join('');
    return `<section class="ev-replay-round"><div class="ev-replay-round-head"><span class="ev-cal-num">M${r.number}</span><div><b>${esc(r.track)}</b> <span class="muted">· ${date(r.date)} · ${races.length} course${races.length>1?'s':''}</span></div></div><div class="ev-replay-grid">${cards}</div></section>`;
  }).join('');
  return intro+(blocks||`<div class="panel"><p class="note">Aucune course enregistrée pour le moment.</p></div>`);
}

function renderEventShell(){
  const previousSessions=sessions,previousContext=eventContext;
  try{
    if(eventContext){
      const view=sportingEvent({...eventContext,data:{...(eventContext.data||{}),sessions}});
      sessions=view.data.sessions;
      eventContext=view;
    }
    return renderEventShellContent();
  }finally{sessions=previousSessions;eventContext=previousContext;}
}
function renderEventShellContent(){
  if(backendMulti&&!eventContext)return hub();
  const ev=eventContext||{slug:LEGACY_DEFAULT_SLUG,name:'International Series Lola T290',kind:'championship'};
  const rs=rounds();
  const ds=allDrivers();
  const cfg=pointsConfig();
  const badgeHtml=ev.kind==='championship'&&rs.length===0
    ?'<span class="tag" style="background:#d7a347;color:#102a32">CHAMPIONNAT À VENIR</span>'
    :eventKindTagHtml(ev.kind,{banner:true,upcoming:rs.length===0});

  const commMode=eventCommissionMode(ev);
  const evSlugEnc=encodeURIComponent(ev.slug||currentSlug||'');
  let commTabHtml='';
  if(commMode==='archive'){
    const decCount=countEventDecisions(penMap);
    commTabHtml=`<a class="ev-subtab" style="text-decoration:none" href="/commission?event=${evSlugEnc}&amp;view=decisions">${gdspIcon('scale')} Commission <span class="ev-subtab-badge">${decCount?`${decCount} décision${decCount>1?'s':''}`:'Décisions'}</span></a>`;
  }else if(commMode==='active'){
    commTabHtml=`<a class="ev-subtab" style="text-decoration:none" href="/commission?event=${evSlugEnc}">${gdspIcon('scale')} Commission <span class="ev-subtab-badge">Suivi &amp; Réclamations</span></a>`;
  }

  const activeSub=['classement','manches','pilotes','circuit','voiture','replay','galerie'].includes(page)?page:'event';
  const activeGroup=['classement','manches'].includes(activeSub)?'resultats':['replay','galerie'].includes(activeSub)?'media':'accueil';
  const subBody=activeSub==='classement'?ranking():activeSub==='manches'?manche():activeSub==='pilotes'?drivers():activeSub==='circuit'?circuit():activeSub==='voiture'?carSheet():activeSub==='replay'?eventReplayTab():activeSub==='galerie'?eventGalleryTab():eventHome();

  return `<div class="ev-shell">`
    +`<div class="ev-banner"><div><div class="ev-banner-kicker">${badgeHtml}<span style="font-size:11px;letter-spacing:1.8px;color:#d7a347;font-weight:700;text-transform:uppercase">Espace événement GDSP</span></div><h1>${esc(ev.name)}</h1><div class="ev-banner-meta">${rs.length?`${rs.length} manche(s) importée(s) · ${ds.length} pilote(s) engagé(s)`:'Saison en préparation · Inscriptions sur l’accueil de l’événement'} · Coefficient Global ×${formatGlobalCoef(cfg.globalCoef??eventKindMeta(ev.kind).coef)}</div></div>`
    +`</div>`
    +`<div class="ev-subtabs ev-primary-tabs" aria-label="Rubriques de l’événement">`
    +`<button type="button" class="ev-subtab ${activeGroup==='accueil'?'active':''}" onclick="setEventSubTab('event')">Accueil <span class="ev-subtab-badge">Affiche &amp; Infos</span></button>`
    +`<button type="button" class="ev-subtab ${activeGroup==='resultats'?'active':''}" onclick="setEventSubTab('classement')">Résultats <span class="ev-subtab-badge">${rs.length} M.</span></button>`
    +`<button type="button" class="ev-subtab ${activeGroup==='media'?'active':''}" onclick="setEventSubTab('replay')">Médias <span class="ev-subtab-badge">Replay &amp; Galerie</span></button>`
    +commTabHtml
    +`</div>`
    +`<div class="ev-subtabs ev-secondary-tabs" aria-label="Sous-rubriques ${activeGroup==='resultats'?'Résultats':activeGroup==='media'?'Médias':'Accueil'}">`
    +(activeGroup==='accueil'
      ?`<span class="ev-secondary-label">Accueil</span><button type="button" class="ev-subtab ${activeSub==='event'?'active':''}" onclick="setEventSubTab('event')">Accueil</button><button type="button" class="ev-subtab ${activeSub==='pilotes'?'active':''}" onclick="setEventSubTab('pilotes')">Pilotes <span class="ev-subtab-badge">${ds.length||0}</span></button><button type="button" class="ev-subtab ${activeSub==='voiture'?'active':''}" onclick="setEventSubTab('voiture')">Voiture <span class="ev-subtab-badge">${esc(carTabBadge())}</span></button><button type="button" class="ev-subtab ${activeSub==='circuit'?'active':''}" onclick="setEventSubTab('circuit')">Circuit <span class="ev-subtab-badge">${esc(circuitBadgeLabel())}</span></button>`
      :activeGroup==='resultats'
        ?`<span class="ev-secondary-label">Résultats</span><button type="button" class="ev-subtab ${activeSub==='classement'?'active':''}" onclick="setEventSubTab('classement')">Classements <span class="ev-subtab-badge">${ds.length||0}</span></button><button type="button" class="ev-subtab ${activeSub==='manches'?'active':''}" onclick="setEventSubTab('manches')">Résultats <span class="ev-subtab-badge">${rs.length} M.</span></button>`
        :`<span class="ev-secondary-label">Médias</span><button type="button" class="ev-subtab ${activeSub==='replay'?'active':''}" onclick="setEventSubTab('replay')">Replay <span class="ev-subtab-badge">${eventReplayBadge()}</span></button><button type="button" class="ev-subtab ${activeSub==='galerie'?'active':''}" onclick="setEventSubTab('galerie')">Galerie <span class="ev-subtab-badge">${getEventGallery(ev).length}</span></button>`)
    +`</div></div>`
    +`<div class="ev-subcontent">${subBody}</div>`;
}

// ---------- Onglet Circuit (section championnat) ----------
// Une fiche par manche : M1 Mont-Tremblant → M6 Österreichring.
// La manche affichée est choisie par le bandeau de manches (ou l'URL #M4).
const CIRCUIT_ROUND_KEY = 'gdsp_circuit_round';
const CIRCUIT_ALT_KEY = 'gdsp_circuit_alt';
let circuitsCache = null, circuitsError = '', circuitsPending = null;

/** Manche sélectionnée (numéro), bornée au calendrier chargé. */
function circuitRound(){
  const data = circuitsCache;
  const total = (data && data.rounds && data.rounds.length) || 6;
  const raw = Number(localStorage.getItem(CIRCUIT_ROUND_KEY));
  if (!Number.isFinite(raw) || raw < 1) return 1;
  return Math.min(total, Math.round(raw));
}
function setCircuitRound(n){
  const total = (circuitsCache && circuitsCache.rounds && circuitsCache.rounds.length) || 6;
  const val = Math.max(1, Math.min(total, Number(n) || 1));
  localStorage.setItem(CIRCUIT_ROUND_KEY, String(val));
  render();
}
/** Variante affichée : seulement pour les circuits qui en ont plusieurs. */
function circuitAlt(){
  return localStorage.getItem(CIRCUIT_ALT_KEY) === 'no_chicane' ? 'no_chicane' : 'chicane';
}
function setCircuitAlt(key){
  localStorage.setItem(CIRCUIT_ALT_KEY, key === 'no_chicane' ? 'no_chicane' : 'chicane');
  render();
}
/**
 * Manches ajoutées depuis l'administration (import Drive ou mods locaux).
 * Elles vivent dans l'événement (`data.circuitRounds`), donc elles sont
 * persistées en PostgreSQL et partagées par tous les visiteurs, alors que
 * `data/circuits.json` est un fichier statique du dépôt.
 */
function importedCircuitRounds(){
  const d = (eventContext && eventContext.data) || {};
  const list = d.circuitRounds;
  return Array.isArray(list) ? list.filter(r => r && typeof r === 'object' && r.name) : [];
}
/**
 * Fusionne les manches statiques et importées.
 * Une manche importée portant le même numéro remplace la statique.
 */
function mergeCircuitRounds(base, extra){
  const byRound = new Map();
  const key = r => (Number.isFinite(Number(r && r.round)) && Number(r.round) > 0)
    ? 'n' + Number(r.round)
    : 'k' + String((r && (r.id || r.name)) || '');
  const sameFiche = (a, b) => {
    if (!a || !b) return false;
    if (a.id && b.id && a.id === b.id) return true;
    const aT = String(a.trackId || a.localTrackId || a.driverFolder || '').toLowerCase();
    const bT = String(b.trackId || b.localTrackId || b.driverFolder || '').toLowerCase();
    const aL = String(a.layoutId || a.localLayoutId || '').toLowerCase();
    const bL = String(b.layoutId || b.localLayoutId || '').toLowerCase();
    const aD = String(a.date || '').slice(0, 10), bD = String(b.date || '').slice(0, 10);
    return !!aT && aT === bT && aL === bL && (!aD || !bD || aD === bD);
  };
  for (const r of base) byRound.set(key(r), r);
  const extraCountByRound = new Map();
  for (const r of extra) {
    const n = Number(r && r.round);
    if (Number.isFinite(n) && n > 0) extraCountByRound.set(n, (extraCountByRound.get(n) || 0) + 1);
  }
  extra.forEach((r, idx) => {
    const k = key(r);
    const existing = byRound.get(k);
    const n = Number(r && r.round);
    if (!existing) {
      byRound.set(k, { ...r, imported: true });
      return;
    }
    if ((!existing.imported && (extraCountByRound.get(n) || 0) === 1) || sameFiche(existing, r)) {
      byRound.set(k, { ...existing, ...r, imported: true });
      return;
    }
    for (const [ek, ev] of byRound.entries()) {
      if (sameFiche(ev, r)) {
        byRound.set(ek, { ...ev, ...r, imported: true });
        return;
      }
    }
    const uniqueKey = `${k}:${String((r && (r.id || r.trackId || r.name)) || idx)}`;
    byRound.set(uniqueKey, { ...r, imported: true });
  });
  const hasRound = r => Number.isFinite(Number(r && r.round)) && Number(r.round) > 0;
  const sorted = [...byRound.values()].sort((a, b) => {
    const ra = Number(a.round), rb = Number(b.round);
    if (hasRound(a) && hasRound(b) && ra !== rb) return ra - rb;
    // Les manches sans numéro passent après celles qui en ont un.
    if (hasRound(a) !== hasRound(b)) return hasRound(a) ? -1 : 1;
    const da = String(a.date || ''), db = String(b.date || '');
    if (da !== db) return da.localeCompare(db);
    if (hasRound(a) && hasRound(b) && ra === rb) return 0;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
  // Numérotation finale : on garde le numéro fourni, sinon on prend le premier
  // numéro libre (jamais M1 si M1 existe déjà).
  const used = new Set(sorted.filter(hasRound).map(r => Number(r.round)));
  let next = 1;
  return sorted.map(r => {
    let n = Number(r.round);
    if (!hasRound(r)) { while (used.has(next)) next++; n = next; used.add(n); }
    return { ...r, round: n, label: r.label || `M${n}` };
  });
}
function eventCircuitPlaceholders(existingRounds,data=eventContext?.data||{}){
  const found=[];
  const calendar=data.customCalendar&&typeof data.customCalendar==='object'?data.customCalendar:(customCalendar||{});
  const sameTrack=(a,b)=>{
    const aTrack=String(a.trackId||a.driverFolder||a.localTrackId||'').toLowerCase();
    const bTrack=String(b.trackId||b.driverFolder||b.localTrackId||'').toLowerCase();
    const aLayout=String(a.layoutId||a.localLayoutId||'').toLowerCase();
    const bLayout=String(b.layoutId||b.localLayoutId||'').toLowerCase();
    const aDate=String(a.date||'').slice(0,10),bDate=String(b.date||'').slice(0,10);
    return !!aTrack&&aTrack===bTrack&&(!aLayout||!bLayout||aLayout===bLayout)&&(!aDate||!bDate||aDate===bDate);
  };
  const add=(candidate)=>{
    const trackId=String(candidate.trackId||candidate.track||'').trim();
    const id=String(candidate.id||trackId+(candidate.layoutId?'/'+candidate.layoutId:''));
    if(!trackId||!id)return;
    const item={...candidate,id,trackId,layoutId:String(candidate.layoutId||''),name:String(candidate.name||candidate.trackName||id),date:String(candidate.date||'').slice(0,10)};
    const duplicate=found.find(old=>sameTrack(old,item));
    if(duplicate){
      for(const key of ['layoutId','name','date','country','length'])if(!duplicate[key]&&item[key])duplicate[key]=item[key];
      return;
    }
    found.push(item);
  };
  Object.entries(calendar).sort(([a],[b])=>String(a).localeCompare(String(b))).forEach(([day,value])=>{
    if(!value||typeof value!=='object')return;
    for(const entry of calendarRoundTracks(value)){
      add({id:entry.id,trackId:entry.trackId,layoutId:entry.layoutId,name:entry.trackName||entry.trackId,date:day,country:entry.country||'',length:entry.length||''});
    }
  });
  const selectedTracks=Array.isArray(data.modSelection?.tracks)&&data.modSelection.tracks.length
    ?data.modSelection.tracks
    :(data.modSelection?.track&&typeof data.modSelection.track==='object'?[data.modSelection.track]:[]);
  for(const selected of selectedTracks){
    if(!selected||typeof selected!=='object')continue;
    const rawId=String(selected.id||selected.trackId||'');
    const parts=rawId.split('/');
    const trackId=String(selected.trackId||parts[0]||'');
    const layoutId=String(selected.layoutId||(parts.length>1?parts.slice(1).join('/'):''));
    add({...selected,id:rawId||trackId+(layoutId?'/'+layoutId:''),trackId,layoutId,name:selected.name||rawId});
  }
  const pending=found.filter(candidate=>!existingRounds.some(round=>{
    if(sameTrack(round,candidate))return true;
    return candidate.date&&String(round.date||'').slice(0,10)===candidate.date&&!(round.trackId||round.driverFolder||round.localTrackId);
  }));
  const roundByDate=new Map();
  existingRounds.forEach(row=>{
    const d=String(row?.date||'').slice(0,10);
    const n=Number(row?.round);
    if(d&&Number.isFinite(n)&&n>0&&!roundByDate.has(d))roundByDate.set(d,n);
  });
  let next=existingRounds.reduce((max,row)=>Math.max(max,Number(row&&row.round)||0),0)+1;
  const sheetsPool=[...(Array.isArray(data.modSelection?.trackSheets)?data.modSelection.trackSheets:[]),...(data.modSelection?.trackSheet?[data.modSelection.trackSheet]:[])];
  return pending.sort((a,b)=>a.date.localeCompare(b.date)||a.name.localeCompare(b.name,'fr')).map(candidate=>{
    const number=candidate.date&&roundByDate.has(candidate.date)?roundByDate.get(candidate.date):next++;
    if(candidate.date&&!roundByDate.has(candidate.date))roundByDate.set(candidate.date,number);
    const sheet=sheetsPool.find(s=>s&&s.trackId===candidate.trackId&&(s.layoutId||'')===candidate.layoutId);
    if(sheet){
      return {...sheet,id:`selection:${candidate.date||'undated'}:${candidate.id}`,round:number,label:`M${number}`,date:candidate.date||null};
    }
    return {
      id:`selection:${candidate.date||'undated'}:${candidate.id}`,round:number,label:`M${number}`,
      name:candidate.name,shortName:candidate.name,date:candidate.date||null,status:'upcoming',
      trackId:candidate.trackId,layoutId:candidate.layoutId,layout:candidate.layoutId||'Configuration à confirmer',
      driverFolder:candidate.trackId,localTrackId:candidate.trackId,localLayoutId:candidate.layoutId,
      country:String(candidate.country||''),lengthStr:String(candidate.length||''),source:'Catalogue local Assetto Corsa',
      metadataAvailable:false,technicalUnavailable:true
    };
  });
}
async function circuitsData(){
  if (circuitsCache) return circuitsCache;
  if (circuitsError) return null;
  let base = null, err = '';
  // Le calendrier statique décrit uniquement Lola T290 ; les autres événements
  // n'affichent que leurs fiches importées et leurs sélections de circuit.
  if (isLolaEvent()) {
    try {
      const r = await authFetch('/data/circuits.json', { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      base = await r.json();
      if (!base || !Array.isArray(base.rounds)) throw new Error('Données circuit incomplètes');
    } catch (e) {
      err = e && e.message ? e.message : String(e);
    }
  }
  const extra = importedCircuitRounds();
  const merged = mergeCircuitRounds((base && base.rounds) || [], extra);
  // Une ancienne fiche importée sans date peut déjà avoir sa manche au calendrier.
  // Ne l’associer que si le couple circuit/variante identifie une seule manche.
  const planned=Object.entries(eventContext?.data?.customCalendar||customCalendar||{});
  for(const r of merged){
    if(r.date||r.dateLabel||r.status==='done')continue;
    const matches=(row,entry)=>{
      const [id,layout]=String(entry?.trackId||entry?.track||'').split('/');
      const variant=entry?.layoutId||entry?.layout||layout||'';
      const rowVariant=row.layoutId||row.layoutKey||'';
      return (!variant||!rowVariant||variant===rowVariant)&&circuitTrackAliases(row).some(alias=>
        [id,entry?.trackName].some(value=>value&&normalizeCircuitTrackName(value)===alias));
    };
    const days=planned.filter(([,entry])=>matches(r,entry));
    if(days.length===1&&merged.filter(row=>matches(row,days[0][1])).length===1)r.date=days[0][0];
  }
  const placeholders=eventCircuitPlaceholders(merged);
  const allRounds=merged.concat(placeholders).sort((a,b)=>(Number(a.round)||999)-(Number(b.round)||999));
  if (isLolaEvent()&&!base&&!allRounds.length&&err) { circuitsError=err; return null; }
  const sessionRounds=rounds();
  const withResults=allRounds.map(r=>{
    const resultGroup=circuitRoundResultsGroup(r,allRounds,sessionRounds);
    if(!resultGroup){
      // Si les résultats ne permettent pas de distinguer les variantes, on peut
      // rattacher les fiches à la journée commune sans prétendre qu'une variante
      // précise a été disputée. Plusieurs journées restent ambiguës.
      const possible=!r.date ? sessionRounds.filter(group=>group.sessions.some(session=>
        circuitSessionGroupHasResults({sessions:[session]}) &&
        circuitTrackAliases(r).includes(normalizeCircuitTrackName(session.track)))) : [];
      if(possible.length===1 && r.status!=='done'){
        const number=sessionRounds.indexOf(possible[0])+1;
        return {...r,status:'unconfirmed',date:possible[0].date,round:number,label:`M${number}`};
      }
      return r;
    }
    const number=sessionRounds.findIndex(group=>group.date===resultGroup.date)+1;
    return {...r,status:'done',resultsImported:true,date:r.date||String(resultGroup.date||'').slice(0,10),
      ...(number>0?{round:number,label:`M${number}`}: {})};
  });
  let computedBest=null;
  for(const s of sessions){
    if(!s||!['QUALIFY','RACE'].includes(s.type))continue;
    const drivers=new Map((s.results||[]).map(r=>[r.id,r.name]));
    for(const r of s.results||[]){
      if(Number.isFinite(r.best)&&r.best>0&&r.best<99999999&&(!computedBest||r.best<computedBest.ms)){
        computedBest={ms:r.best,time:fmt(r.best),driver:r.name||'',track:track(s.track||'')};
      }
    }
    for(const l of s.laps||[]){
      if(!l||l.cuts>0||!(l.time>0&&l.time<99999999))continue;
      if(!computedBest||l.time<computedBest.ms){
        computedBest={ms:l.time,time:fmt(l.time),driver:drivers.get(l.id)||'',track:track(s.track||'')};
      }
    }
  }
  const baseBest=(base&&base.seasonBest&&Number.isFinite(base.seasonBest.ms))?base.seasonBest:null;
  const seasonBest=baseBest&&(!computedBest||baseBest.ms<=computedBest.ms)?baseBest:(computedBest||base?.seasonBest||null);
  const j = {
    ...(base || {}),
    seasonBest,
    rounds: withResults,
    totalCount: new Set(withResults.map(r=>r.round)).size,
    completedCount: new Set(withResults.filter(r => r.status === 'done').map(r=>r.round)).size
  };
  circuitsCache = j; circuitsError = '';
  return j;
}
/** Ouvre les résultats importés de la manche circuit affichée (appariement par date). */
function openCircuitRoundResult(idx){
  const data=circuitsCache;
  const r=data&&data.rounds&&data.rounds[idx];
  const rs=rounds();
  const target=circuitRoundIndex(r);
  if(target<0)return;
  const aliases=circuitTrackAliases(r);
  const targetRound=rs[target];
  let targetSess=(targetRound&&targetRound.sessions.length>1)?1:0;
  if(targetRound&&aliases.length){
    const matchedRace=targetRound.sessions.findIndex(s=>s.type==='RACE'&&circuitSessionMatches(r,s,data.rounds));
    const matchedAny=targetRound.sessions.findIndex(s=>circuitSessionMatches(r,s,data.rounds));
    if(matchedRace>=0)targetSess=matchedRace;
    else if(matchedAny>=0)targetSess=matchedAny;
    else return; // Ne pas ouvrir une autre variante par défaut.
  }
  // `round` est une propriété réservée de window : on passe par la navigation
  // standard (go) puis on sélectionne la manche.
  const apply=()=>{ round=target; sessionIndex=targetSess; render(); window.scrollTo(0,0); };
  Promise.resolve(go('manches')).then(apply,apply);
}
// Correspondance entre le dossier du mod (JSON AH / Drive) et les libellés
// de piste des sessions importées.
const CIRCUIT_TRACK_ALIASES = {
  'mt-tremblant_69': ['mont-tremblant', 'mt-tremblant_69', 'mont tremblant'],
  'riverside': ['riverside'],
  'sebring_90s': ['sebring', 'sebring_90s'],
  'mid_ohio': ['mid-ohio', 'mid ohio'],
  '6thgpmexico67': ['6thgpmexico67', 'mexico'],
  'oesterreichring1979': ['oesterreichring1979', 'oesterreichring']
};
function normalizeCircuitTrackName(value){
  return String(value||'').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'');
}
function circuitTrackAliases(r){
  if(!r)return [];
  const folder=String(r.driverFolder||r.trackId||'').trim().toLowerCase();
  const known=CIRCUIT_TRACK_ALIASES[folder]||[];
  return [...new Set([...known,r.driverFolder,r.trackId,r.localTrackId,r.localLayoutId,r.track,r.name,r.shortName]
    .map(normalizeCircuitTrackName).filter(Boolean))];
}
/** Associe une session à une fiche par circuit et, si possible, variante.
 * Les anciens imports sans TrackConfig restent ambigus si plusieurs variantes
 * du même circuit existent : ne jamais attribuer leurs résultats au hasard. */
function circuitSessionMatches(r, session, all){
  const name=normalizeCircuitTrackName(session.track);
  if(!name || !circuitTrackAliases(r).includes(name))return false;
  const candidates=all.filter(item=>circuitTrackAliases(item).includes(name));
  const config=session.trackConfig;
  if(config!==undefined && config!==null){
    const norm=normalizeCircuitTrackName(config);
    const exact=candidates.filter(item=>normalizeCircuitTrackName(item.localLayoutId??item.layoutId??item.layoutKey??'')===norm);
    if(exact.length)return exact.includes(r);
    // Un export peut porter une configuration non reconnue : pas de supposition.
    if(candidates.length>1 || norm)return false;
  }
  const variants=new Set(candidates.map(item=>normalizeCircuitTrackName(item.localLayoutId??item.layoutId??item.layoutKey??'')));
  return variants.size<=1;
}
function circuitRoundSessions(r,circuitList,sessionRounds){
  if(!r)return [];
  const rs=Array.isArray(sessionRounds)?sessionRounds:rounds();
  const all=Array.isArray(circuitList)?circuitList:[r];
  const day=String(r.date||'').slice(0,10);
  const matched=rs.filter(g=>!day||String(g.date||'').slice(0,10)===day).map(g=>{
    const matching=(g.sessions||[]).filter(s=>circuitSessionMatches(r,s,all));
    return matching.length?{...g,sessions:matching,track:track(matching[0].track)}:null;
  }).filter(Boolean);
  // Une fiche non datée ne désigne pas une manche si le même tracé a été
  // utilisé plusieurs jours distincts.
  return !day && matched.length>1 ? [] : matched;
}
function circuitSessionGroupHasResults(group){
  return (group&&group.sessions||[]).some(session=>
    ['QUALIFY','RACE'].includes(String(session.type||'').toUpperCase())
    &&Array.isArray(session.results)&&session.results.length>0
  );
}
function circuitRoundResultsGroup(r,circuitList,sessionRounds){
  return circuitRoundSessions(r,circuitList,sessionRounds).find(circuitSessionGroupHasResults)||null;
}
function circuitRoundHasResults(r,circuitList,sessionRounds){
  return !!circuitRoundResultsGroup(r,circuitList,sessionRounds);
}
/** Retrouve l'index de la manche importée correspondant à une fiche circuit. */
function circuitRoundIndex(r){
  if(!r)return -1;
  const rs=rounds();
  if(r.date){
    const d=String(r.date).slice(0,10);
    const byDate=rs.findIndex(x=>String(x.date||'').slice(0,10)===d);
    if(byDate>=0)return byDate;
  }
  const aliases=circuitTrackAliases(r);
  return rs.findIndex(x=>aliases.includes(normalizeCircuitTrackName(x.track)));
}
function circuitCountryCode(country){
  return ({ 'Autriche': 'AUT', 'Canada': 'CAN', 'U.S.A.': 'USA', 'USA': 'USA', 'Mexique': 'MEX' })[country] || '—';
}
/** Entier formaté à la française (séparateur d'espace insécable). */
const nb = (v, d = 0) => (v == null || !Number.isFinite(Number(v))) ? '—' : Number(v).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const frNum = (v, d = 1) => (v == null || !Number.isFinite(Number(v))) ? '—' : Number(v).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });

function circuitElevSvg(profile){
  const p = profile && profile.profile;
  if (!p) return '';
  return `<svg viewBox="0 0 1000 120" preserveAspectRatio="none" aria-hidden="true">`
    + `<line class="base" x1="0" y1="119" x2="1000" y2="119"/>`
    + `<path class="area" d="${p.closed}"/>`
    + `<path class="line" d="${p.path}"/></svg>`;
}

// Les coordonnées relatives décrivent le point d’impact sur la voiture, pas sur le tracé.
function contactPosition(event){
  const p=event&&(event.WorldPosition||event.worldPosition);
  if(!p||typeof p!=='object')return null;
  const x=Number(p.X??p.x),z=Number(p.Z??p.z);
  return Number.isFinite(x)&&Number.isFinite(z) ? {X:x,Z:z} : null;
}
function projectContact(event,outline){
  const pos=contactPosition(event), p=outline?.worldProjection;
  if(!pos||!p)return null;
  const x=p.originX+p.scale*pos.X, y=p.originY+p.scale*pos.Z;
  return Number.isFinite(x)&&Number.isFinite(y)?{x,y}:null;
}
function circuitSessionStats(round,profile,allRounds,source,mode){
  const norm=normalizeCircuitTrackName;
  const trackNames=r=>[r.driverFolder,r.localTrackId,r.trackId,r.track,r.shortName,r.name,...(CIRCUIT_TRACK_ALIASES[r.driverFolder]||[])].map(norm).filter(Boolean);
  const aliases=new Set(trackNames(round));
  const layout=r=>r.localLayoutId??r.layoutId??(r.layoutKey||null);
  const key=profile.key??layout(round);
  const variants=new Set(allRounds.filter(r=>trackNames(r).some(t=>aliases.has(t)))
    .flatMap(r=>[layout(r),...(Array.isArray(r.profiles)?r.profiles.map(p=>p.key):[])]).filter(k=>k!=null).map(norm));
  const records=[],contacts=[];
  for(const session of source){
    if(!['QUALIFY','RACE'].includes(session.type)||!aliases.has(norm(session.track)))continue;
    const normCfg=session.trackConfig!=null?norm(session.trackConfig):null;
    const normKey=key!=null?norm(key):null;
    if(normCfg!=null && normKey!=null){
      if(normCfg!==normKey && (variants.size>1 || (normCfg!=='' && normKey!=='')))continue;
    }else if(variants.size>1){
      // Ancien import sans variante : ne pas attribuer un record à deux tracés.
      continue;
    }
    const drivers=new Map((session.results||[]).map(r=>[r.id,r.name]));
    const label=session.type==='RACE'?'Course':'Qualification';
    if(mode==='sectors')for(const lap of session.laps||[]){
      if(!drivers.has(lap.id)||lap.cuts>0||!(lap.time>0)||!Array.isArray(lap.sectors))continue;
      lap.sectors.forEach((ms,i)=>{
        const msVal=Number(ms);
        if(Number.isFinite(msVal)&&msVal>0&&msVal<=lap.time&&(!records[i]||msVal<records[i].ms))
          records[i]={ms:msVal,name:drivers.get(lap.id),label};
      });
    }
    if(mode==='collisions')for(const event of session.events||[]){
      if((event.type && event.type!=='COLLISION_WITH_CAR')||!(event.a||event.aid)||!(event.b||event.bid))continue;
      contacts.push({a:event.a||drivers.get(event.aid)||'Pilote inconnu',b:event.b||drivers.get(event.bid)||'Pilote inconnu',speed:event.speed,
        point:projectContact(event,profile.outline||round.outline),label});
    }
  }
  return {records,contacts};
}

/**
 * Tracé interactif.
 * mode = corners | collisions | sectors
 */
function circuitMap(round, profile, mode, opts = {}){
  const o = (profile && profile.outline) || round.outline || {};
  if (!o.path) return '';
  const compact = !!opts.compact;
  const corners = (o.corners || []).map(c =>
    `<g class="cir-pin" data-corner="${Number(c.id)}" tabindex="0" role="button" data-name="${esc(c.name||'Virage '+c.id)}" data-from="${Number(c.from??Math.max(0,c.norm-.009))}" data-to="${Number(c.to??Math.min(1,c.norm+.009))}" data-norm="${Number(c.norm)||0}" data-x="${Number(c.x)}" data-y="${Number(c.y)}" aria-label="${esc((c.name||'Virage '+c.id)+' · '+Math.round(c.dist)+' m'+(Number.isFinite(c.altitude)?' · altitude '+c.altitude+' m':''))}"><circle cx="${c.x}" cy="${c.y}" r="13"/>`
    + `<text x="${c.x}" y="${c.y + 4.5}" text-anchor="middle">${c.id}</text>`
    + `<title>Virage ${c.id}${c.name ? ' · ' + esc(c.name) : ''} · ${Math.round(c.dist)} m</title></g>`).join('');
  const sectorDots = (o.sectors || []).map(s =>
    `<circle class="cir-sector-dot" cx="${s.x}" cy="${s.y}" r="8"><title>${esc(s.label || 'Secteur')} · ${Math.round(s.dist || 0)} m</title></circle>`).join('');
  const crashPins = (opts.contacts || []).map((c, i) => !c.point ? '' :
    `<g class="cir-crash ${c.speed > 25 ? 'hard' : ''}"><circle cx="${c.point.x}" cy="${c.point.y}" r="${c.speed > 25 ? 11 : 8}"/>`
    + `<text x="${c.point.x}" y="${c.point.y + 4}" text-anchor="middle">${i + 1}</text>`
    + `<title>${esc(c.a)} / ${esc(c.b)} · ${Number.isFinite(c.speed)?frNum(c.speed,1)+' km/h · ':''}${esc(c.label)}</title></g>`).join('');
  const pins = mode === 'collisions' ? crashPins : (mode === 'sectors' ? '' : corners);
  return `<svg viewBox="${o.viewBox || '0 0 1000 560'}" role="${compact?'img':'group'}" aria-label="Tracé ${esc(round.name)}">`
    + `<path class="cir-map-glow" d="${o.path}"/>`
    + `<path class="cir-map-outline" d="${o.path}"/>`
    + `<path class="cir-map-center" d="${o.path}"/>`
    + (compact ? '' : sectorDots)
    + (compact ? '' : pins)
    + (compact?'':`<g transform="translate(${Number(o.start?.x)||0} ${Number(o.start?.y)||0})"><title>Départ / arrivée</title><path d="M0 0v-29" stroke="#fff2d9" stroke-width="2"/><rect x="1" y="-29" width="20" height="12" fill="#f4ecd8"/><path fill="#17292c" d="M1 -29h5v6H1z M11 -29h5v6h-5z M6 -23h5v6H6z M16 -23h5v6h-5z"/></g>`)

    + `</svg>`;
}

function circMode(){
  const m = localStorage.getItem('gdsp_circuit_mode');
  return ['corners', 'collisions', 'sectors'].includes(m) ? m : 'corners';
}
function setCircMode(mode){
  localStorage.setItem('gdsp_circuit_mode', ['corners', 'collisions', 'sectors'].includes(mode) ? mode : 'corners');
  render();
}
function navEventTitle(name){
  return String(name || '').replace(/\s+/g, ' ').trim() || 'Championnat';
}
/* L'onglet Circuit fait partie de l'espace de chaque événement, même avant
 * l'import d'une fiche : la page explique alors comment renseigner le tracé. */
function hasCircuitData(){
  return !(typeof backendMulti!=='undefined'&&backendMulti&&!eventContext);
}
function isLolaEvent(){
  const slug = eventContext && eventContext.slug;
  return !slug || slug === LEGACY_DEFAULT_SLUG || slug === ACTIVE_LOLA_SLUG;
}
/** Badge de l'onglet : manche en cours de consultation + ville. */
function circuitBadgeLabel(){
  const data = circuitsCache;
  if (!data || !data.rounds || !data.rounds.length) return 'À VENIR';
  const r = data.rounds[circuitRound() - 1] || data.rounds[0];
  // Un circuit importé peut n'avoir ni ville ni pays : on n'affiche pas « M1 · ».
  const where = String(r.city || r.country || '').trim().toUpperCase();
  return where ? `${r.label} · ${where}` : String(r.label || 'À VENIR');
}
function circuitStatusLabel(round){
  return round.status === 'done' ? 'Disputée' : round.status === 'unconfirmed' ? 'À vérifier' : 'À venir';
}
function circuitDateLabel(round){
  if (round.dateLabel) return round.dateLabel;
  const day=String(round.date||'').slice(0,10);
  if(/^\d{4}-\d{2}-\d{2}$/.test(day)){
    const d=new Date(day+'T00:00:00Z');
    if(Number.isFinite(d.getTime())&&d.toISOString().startsWith(day))return d.toLocaleDateString('fr-FR',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'});
  }
  return 'Date à confirmer';
}

// ---------- Replay de la course sur la carte du circuit (.acreplay → positions) ----------
// Le serveur extrait du replay Assetto Corsa un échantillon de positions toutes les 500 ms
// (`GET /api/replays/<nom>/positions.json`) ; le navigateur le rejoue sur le tracé du circuit,
// avec la même projection que la fiche (VIEW 1000×560, marge 34) pour que les deux se superposent.
const CIRCUIT_VIEW={w:1000,h:560,pad:34};
let circuitReplayList={slug:'',names:null};          // noms des .acreplay disponibles (liste /api/replays)
const circuitReplayData=new Map();                   // nom du replay → {state:'loading'|'ready'|'error', data, error}
let circuitReplayCourse=1,circuitReplayFollow='',circuitReplayPlaying=false,circuitReplayTimeMs=0,circuitReplayRate=1;
let circuitReplayRaf=0,circuitReplayLastTs=0,circuitReplayView=null,circuitReplayMounted='';

function circuitReplayName(round,course){return `${eventVideoSlug()}-m${round&&round.round!=null?round.round:''}-course-${course}.acreplay`;}
function circuitReplayCourses(round){
  if(circuitReplayList.slug!==eventVideoSlug()||!circuitReplayList.names)return [];
  const names=circuitReplayList.names;
  return [1,2,3,4,5].filter(c=>names.includes(circuitReplayName(round,c)));
}
function loadCircuitReplayList(){
  const slug=eventVideoSlug();
  if(!slug||circuitReplayList.slug===slug)return;
  circuitReplayList={slug,names:null};
  apiGet('/api/replays').then(r=>r.ok?r.json():null).then(j=>{
    circuitReplayList={slug,names:Array.isArray(j&&j.files)?j.files.map(f=>f&&f.name).filter(Boolean):[]};
    if(page==='circuit')render();
  }).catch(()=>{circuitReplayList={slug,names:[]};});
}
function loadCircuitReplayPositions(name){
  if(circuitReplayData.has(name))return;
  circuitReplayData.set(name,{state:'loading'});
  apiGet('/api/replays/'+encodeURIComponent(name)+'/positions.json')
    .then(r=>r.ok?r.json():r.json().catch(()=>null).then(j=>Promise.reject(new Error((j&&j.error)||('HTTP '+r.status)))))
    .then(data=>{circuitReplayData.set(name,{state:'ready',data});if(page==='circuit')render();})
    .catch(e=>{circuitReplayData.set(name,{state:'error',error:e.message||'Analyse impossible'});if(page==='circuit')render();});
}
function fmtReplayClock(ms){const s=Math.max(0,Math.round(ms/1000));return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;}
function fmtReplayDuration(ms){const s=Math.max(0,Math.round(ms/1000));return s>=60?`${Math.floor(s/60)} min ${s%60} s`:`${s} s`;}
function circuitReplayProjector(data){
  let b=data.line&&data.line.bounds?data.line.bounds:null;
  if(!b){
    b={minX:Infinity,maxX:-Infinity,minZ:Infinity,maxZ:-Infinity};
    for(const car of data.cars)for(const s of car.samples){if(!s)continue;b.minX=Math.min(b.minX,s[0]);b.maxX=Math.max(b.maxX,s[0]);b.minZ=Math.min(b.minZ,s[1]);b.maxZ=Math.max(b.maxZ,s[1]);}
    if(!Number.isFinite(b.minX))b={minX:0,maxX:1,minZ:0,maxZ:1};
  }
  // Le tracé est dessiné dans le repère monde d'Assetto Corsa (x → droite, z → bas), ramené à
  // l'origine. Un circuit plus haut que large (Monza, par exemple) est tourné d'un quart de tour
  // pour occuper la largeur de la page en paysage : c'est le seul cas où l'orientation change.
  const w=Math.max(1,(b.maxX-b.minX)||1),h=Math.max(1,(b.maxZ-b.minZ)||1);
  const quarter=h>w;
  const x=quarter?(px,pz)=>pz-b.minZ:(px)=>px-b.minX;
  const y=quarter?(px,pz)=>b.maxX-px:(px,pz)=>pz-b.minZ;
  const W=quarter?h:w,H=quarter?w:h;
  const margin=Math.max(W,H)*0.08;
  const maxDim=Math.max(W,H);
  const road=Math.max(6,maxDim*0.030);          // largeur de la route, proportionnelle au circuit
  const carLen=Math.max(7,maxDim*0.024);        // longueur d'une voiture à l'écran
  return {
    bounds:b,w:W,h:H,margin,maxDim,road,carLen,
    x,y,rotate:quarter?-90:0,scale:1,
    viewBox:`${(-margin).toFixed(1)} ${(-margin).toFixed(1)} ${(W+2*margin).toFixed(1)} ${(H+2*margin).toFixed(1)}`,
    // Rapport appliqué au panneau : celui du viewBox (marges comprises), pour que le tracé
    // remplisse exactement le panneau quand il est en paysage.
    ratio:((W+2*margin)/(H+2*margin)).toFixed(4)
  };
}
// Cap d'une voiture à chaque échantillon : direction du déplacement vers l'échantillon suivant
// (en radians, atan2(dz, dx), comme la projection x → droite, z → bas). Quand la voiture est
// à l'arrêt ou hors piste, on garde le dernier cap connu.
function circuitReplayHeadings(car){
  const s=car.samples,n=s.length,out=new Array(n).fill(null);
  for(let k=0;k<n-1;k++){
    const a=s[k],b=s[k+1];
    if(!a||!b)continue;
    const dx=b[0]-a[0],dz=b[1]-a[1];
    if(dx*dx+dz*dz<1)continue;
    out[k]=Math.atan2(dz,dx);
  }
  let last=null;
  for(let k=0;k<n;k++){if(out[k]==null)out[k]=last;else last=out[k];}
  if(!n)return out;
  // Les échantillons qui précèdent le premier déplacement prennent le premier cap connu.
  let first=null;
  for(let k=0;k<n;k++){if(out[k]!=null){first=out[k];break;}}
  if(first!=null)for(let k=0;k<n&&out[k]==null;k++)out[k]=first;
  return out;
}
function circuitReplayHeadingAt(dirs,t,stepMs){
  if(!dirs.length)return 0;
  const k=Math.max(0,t)/stepMs,i=Math.min(dirs.length-1,Math.floor(k)),j=Math.min(dirs.length-1,i+1);
  const a=dirs[i],b=dirs[j];
  if(a==null)return b==null?0:b;
  if(b==null||j===i)return a;
  let dh=b-a;if(dh>Math.PI)dh-=2*Math.PI;if(dh<-Math.PI)dh+=2*Math.PI;
  const f=Math.min(1,k-i);
  return a+dh*f;
}
function circuitReplaySampleAt(car,t,stepMs){
  const k=Math.max(0,t)/stepMs,i=Math.min(car.samples.length-1,Math.floor(k)),j=Math.min(car.samples.length-1,i+1),f=k-i;
  const a=car.samples[i],b=car.samples[j];
  // Un échantillon null = voiture hors piste (non connectée) : on ne l'affiche pas,
  // et on ne « devine » pas sa position entre deux échantillons valides.
  if(!a)return null;
  if(!b||f>=1)return {x:a[0],z:a[1],h:a[2],lap:car.laps[i]};
  let dh=b[2]-a[2];if(dh>Math.PI)dh-=2*Math.PI;if(dh<-Math.PI)dh+=2*Math.PI;
  return {x:a[0]+(b[0]-a[0])*f,z:a[1]+(b[1]-a[1])*f,h:a[2]+dh*f,lap:f<0.5?car.laps[i]:car.laps[j]};
}
function circuitReplayMapHtml(data){
  const proj=circuitReplayProjector(data);
  const trackPath=data.line?data.line.points.map((p,i)=>`${i?'L':'M'}${proj.x(p[0],p[1]).toFixed(1)} ${proj.y(p[0],p[1]).toFixed(1)}`).join(' '):'';
  const startAngle=data.line&&data.line.points.length>1?Math.atan2(proj.y(data.line.points[1][0],data.line.points[1][1])-proj.y(data.line.points[0][0],data.line.points[0][1]),proj.x(data.line.points[1][0],data.line.points[1][1])-proj.x(data.line.points[0][0],data.line.points[0][1]))*180/Math.PI:0;
  const start=data.line?`<g class="cir-replay-start" transform="translate(${proj.x(data.line.points[0][0],data.line.points[0][1]).toFixed(1)} ${proj.y(data.line.points[0][0],data.line.points[0][1]).toFixed(1)}) rotate(${(startAngle+90).toFixed(1)})"><line x1="${(-proj.road*0.55).toFixed(1)}" y1="0" x2="${(proj.road*0.55).toFixed(1)}" y2="0" stroke-width="${Math.max(1,proj.road*0.14).toFixed(1)}"/></g>`:'';
  const carColor=i=>RACE_CHART_PALETTE[i%RACE_CHART_PALETTE.length];
  const carSvg=(c,i)=>`<g class="cir-replay-car" data-i="${i}" visibility="hidden"><title>${esc(c.name||'Pilote')}</title>`
      +`<g class="cir-replay-body" transform="scale(${proj.carLen.toFixed(1)})">`
      +`<rect class="cir-replay-wheel" x="-0.34" y="-0.36" width="0.20" height="0.10" rx="0.04"/>`
      +`<rect class="cir-replay-wheel" x="-0.34" y="0.26" width="0.20" height="0.10" rx="0.04"/>`
      +`<rect class="cir-replay-wheel" x="0.14" y="-0.36" width="0.20" height="0.10" rx="0.04"/>`
      +`<rect class="cir-replay-wheel" x="0.14" y="0.26" width="0.20" height="0.10" rx="0.04"/>`
      +`<path class="cir-replay-shell" fill="${carColor(i)}" d="M0.5 0 L0.30 -0.24 L-0.40 -0.24 Q-0.5 -0.24 -0.5 -0.13 L-0.5 0.13 Q-0.5 0.24 -0.40 0.24 L0.30 0.24 Z"/>`
      +`<ellipse class="cir-replay-cockpit" cx="-0.04" cy="0" rx="0.15" ry="0.12"/>`
      +`</g>`
      +`<text class="cir-replay-label" x="0" y="${(proj.carLen*0.92).toFixed(1)}" text-anchor="middle" font-size="${(proj.carLen*0.78).toFixed(1)}">${esc(String(c.name||'Pilote').slice(0,16))}</text>`
      +`</g>`;
  const cars=data.cars.map(carSvg).join('');
  const chips=data.cars.map((c,i)=>`<button type="button" class="cir-replay-chip ${circuitReplayFollow===String(i)?'active':''}" style="--c:${carColor(i)}" onclick="circuitReplayToggleFollow(${i})" title="Suivre ${esc(c.name)}"><i></i>${esc(c.name)}</button>`).join('');
  const noLine=data.line?'':'<div class="cir-replay-noline">Tracé du circuit indisponible (fast_lane.ai absent du serveur) : seuls les déplacements sont affichés.</div>';
  const trackPaths=trackPath
    ?`<path class="cir-replay-glow" d="${trackPath}" stroke-width="${(proj.road*1.35).toFixed(1)}"/>`
      +`<path class="cir-replay-track" d="${trackPath}" stroke-width="${proj.road.toFixed(1)}"/>`
      +`<path class="cir-replay-center" d="${trackPath}" stroke-width="${Math.max(1,proj.road*0.09).toFixed(1)}" stroke-dasharray="${(proj.road*0.55).toFixed(1)} ${(proj.road*0.45).toFixed(1)}"/>`
    :'';
  return `<div class="cir-replay-stage" style="--cir-ar:${proj.ratio}">${noLine}<svg id="cir-replay-svg" viewBox="${proj.viewBox}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Replay de la course sur le circuit">${trackPaths}${start}${cars}</svg><span class="cir-map-tag">REPLAY · ${esc(data.track.id||'')}${data.track.layout?' · '+esc(data.track.layout):''}</span></div>`
    +`<div class="cir-replay-controls"><button type="button" class="btn small" id="cir-replay-play" onclick="circuitReplayTogglePlay()">▶ Lecture</button>`
    +`<span id="cir-replay-time" class="cir-replay-time">0:00 / ${fmtReplayClock(data.durationMs)}</span>`
    +`<input id="cir-replay-slider" type="range" min="0" max="${Math.max(1,data.durationMs)}" step="${data.stepMs}" value="${Math.min(circuitReplayTimeMs,data.durationMs)}" oninput="circuitReplaySeek(+this.value)" aria-label="Position dans la course">`
    +`<select id="cir-replay-rate" onchange="circuitReplayRate=+this.value" aria-label="Vitesse de lecture">${[0.5,1,2,4,8].map(r=>`<option value="${r}" ${r===circuitReplayRate?'selected':''}>${r}×</option>`).join('')}</select>`
    +`<span id="cir-replay-lap" class="cir-replay-lap"></span></div>`
    +`<div class="cir-replay-chips">${chips}</div>`;
}
function circuitReplayBlock(round){
  loadCircuitReplayList();
  const courses=circuitReplayCourses(round);
  if(!courses.length)return '';
  if(!courses.includes(circuitReplayCourse))circuitReplayCourse=courses[0];
  const name=circuitReplayName(round,circuitReplayCourse);
  loadCircuitReplayPositions(name);
  const st=circuitReplayData.get(name);
  const tabs=courses.length>1?`<div class="cir-replay-courses">${courses.map(c=>`<button type="button" class="${c===circuitReplayCourse?'active':''}" onclick="circuitReplayCourse=${c};circuitReplayTimeMs=0;circuitReplayPlaying=false;render()">Course ${c}</button>`).join('')}</div>`:'';
  let body;
  if(!st||st.state==='loading')body=`<div class="cir-replay-wait">Analyse du replay en cours… <span class="muted">(une seule fois, quelques secondes pour un fichier volumineux)</span></div>`;
  else if(st.state==='error')body=`<div class="cir-replay-wait">Replay indisponible : ${esc(st.error)}</div>`;
  else body=circuitReplayMapHtml(st.data);
  const meta=st&&st.state==='ready'?`${st.data.cars.length} voiture${st.data.cars.length>1?'s':''} · ${fmtReplayDuration(st.data.durationMs)} · extrait du replay Assetto Corsa`:'';
  return `<div class="cir-section-head"><div><div class="eyebrow">Replay de la course</div><h2>Revivre la course sur le tracé</h2></div><div class="cir-map-legend big">${esc(meta)}</div></div>${tabs}<div class="cir-replay" data-replay="${esc(name)}">${body}</div>`;
}
function circuitReplayDraw(){
  const v=circuitReplayView;if(!v)return;
  const t=Math.min(circuitReplayTimeMs,v.data.durationMs);
  v.cars.forEach((el,i)=>{
    const car=v.data.cars[i];if(!car)return;
    const p=circuitReplaySampleAt(car,t,v.data.stepMs);
    if(!p){el.setAttribute('visibility','hidden');return;}
    el.setAttribute('visibility','visible');
    const deg=circuitReplayHeadingAt(v.dirs[i],t,v.data.stepMs)*180/Math.PI+v.proj.rotate;
    el.setAttribute('transform',`translate(${v.proj.x(p.x,p.z).toFixed(1)} ${v.proj.y(p.x,p.z).toFixed(1)})`);
    if(v.bodies[i])v.bodies[i].setAttribute('transform',`rotate(${deg.toFixed(1)}) scale(${v.proj.carLen.toFixed(1)})`);
    el.classList.toggle('followed',circuitReplayFollow===String(i));
    if(circuitReplayFollow===String(i)&&v.lap)v.lap.textContent=p.lap?`Tour ${p.lap}`:'';
  });
  if(v.svg)v.svg.classList.toggle('following',!!circuitReplayFollow);
  if(v.time)v.time.textContent=`${fmtReplayClock(t)} / ${fmtReplayClock(v.data.durationMs)}`;
  if(v.slider&&document.activeElement!==v.slider)v.slider.value=String(Math.round(t));
}
function circuitReplayUpdatePlayButton(){const b=document.getElementById('cir-replay-play');if(b)b.textContent=circuitReplayPlaying?'⏸ Pause':'▶ Lecture';}
function circuitReplayTick(ts){
  if(!circuitReplayPlaying){circuitReplayRaf=0;return;}
  if(!circuitReplayLastTs)circuitReplayLastTs=ts;
  const dt=Math.min(250,ts-circuitReplayLastTs);circuitReplayLastTs=ts;
  const v=circuitReplayView;
  if(v){
    circuitReplayTimeMs+=dt*circuitReplayRate;
    if(circuitReplayTimeMs>=v.data.durationMs){circuitReplayTimeMs=v.data.durationMs;circuitReplayPlaying=false;circuitReplayUpdatePlayButton();}
    circuitReplayDraw();
  }
  circuitReplayRaf=circuitReplayPlaying&&typeof requestAnimationFrame==='function'?requestAnimationFrame(circuitReplayTick):0;
}
function circuitReplayTogglePlay(){
  const v=circuitReplayView;if(!v)return;
  if(!circuitReplayPlaying&&circuitReplayTimeMs>=v.data.durationMs)circuitReplayTimeMs=0;
  circuitReplayPlaying=!circuitReplayPlaying;circuitReplayLastTs=0;circuitReplayUpdatePlayButton();
  if(circuitReplayPlaying&&!circuitReplayRaf&&typeof requestAnimationFrame==='function')circuitReplayRaf=requestAnimationFrame(circuitReplayTick);
}
function circuitReplaySeek(ms){
  const max=circuitReplayView?circuitReplayView.data.durationMs:ms;
  circuitReplayTimeMs=Math.max(0,Math.min(ms,max));circuitReplayLastTs=0;circuitReplayDraw();
}
function circuitReplayToggleFollow(i){
  circuitReplayFollow=circuitReplayFollow===String(i)?'':String(i);
  document.querySelectorAll('.cir-replay-chip').forEach((c,k)=>c.classList.toggle('active',circuitReplayFollow===String(k)));
  circuitReplayDraw();
}
function circuitReplayLeave(){
  circuitReplayPlaying=false;circuitReplayView=null;
  if(circuitReplayRaf&&typeof cancelAnimationFrame==='function')cancelAnimationFrame(circuitReplayRaf);
  circuitReplayRaf=0;
}
function circuitReplayMount(){
  const svg=document.getElementById('cir-replay-svg');
  if(!svg||typeof svg.closest!=='function'){circuitReplayLeave();return;}
  const name=svg.closest('.cir-replay').dataset.replay,st=circuitReplayData.get(name);
  if(!st||st.state!=='ready'){circuitReplayLeave();return;}
  const data=st.data;
  // Changement de replay (autre manche ou autre course) : on repart du début, sans suivi.
  if(circuitReplayMounted!==name){circuitReplayMounted=name;circuitReplayTimeMs=0;circuitReplayPlaying=false;circuitReplayFollow='';}
  if(circuitReplayTimeMs>data.durationMs)circuitReplayTimeMs=0;
  circuitReplayView={data,proj:circuitReplayProjector(data),dirs:data.cars.map(circuitReplayHeadings),cars:[...svg.querySelectorAll('.cir-replay-car')],bodies:[...svg.querySelectorAll('.cir-replay-body')],svg,time:document.getElementById('cir-replay-time'),lap:document.getElementById('cir-replay-lap'),slider:document.getElementById('cir-replay-slider')};
  circuitReplayDraw();circuitReplayUpdatePlayButton();
  if(circuitReplayPlaying&&!circuitReplayRaf&&typeof requestAnimationFrame==='function')circuitReplayRaf=requestAnimationFrame(circuitReplayTick);
}

function circuit(){
  if (backendMulti && !eventContext) return hub();
  if (!hasCircuitData()) return eventHome();
  const cfg = pointsConfig();
  const data = circuitsCache;
  if (!data) {
    return `<div class="eyebrow">Programme de la saison</div><h1>Circuit</h1>`
      + `<div class="cir-wait">${circuitsError ? `La fiche circuit n'a pas pu être chargée (${esc(circuitsError)}).` : 'Chargement de la fiche circuit…'}</div>`;
  }

  const rounds = data.rounds || [];
  if(!rounds.length)return `<div class="section-head"><div><div class="eyebrow">Reconnaissance &amp; direction de course</div><h1>Fiche Circuit</h1></div></div><div class="cir-empty"><b>Aucun tracé n’est encore associé à cet événement.</b><br>L’onglet est prêt : sélectionne un circuit dans Administration → Événements, ou importe une fiche Drive de secours.</div>${adminAuth?`<div class="controls" style="margin-top:12px"><button type="button" class="btn secondary" onclick="adminTab='events';go('admin')">Choisir un circuit →</button><button type="button" class="btn secondary" onclick="adminTab='circuits';go('admin')">Importer / corriger une fiche →</button></div>`:''}`;
  const idx = Math.max(0, Math.min(rounds.length - 1, circuitRound() - 1));
  const round = rounds[idx];
  const alt = circuitAlt();
  const variants = round.profiles || [];
  const activeProfile = variants.length
    ? (variants.find(p => p.key === alt) || variants[0])
    : round;
  const mode = circMode();
  const isDone = round.status === 'done';
  // Meilleur tour de cette manche, donc de ce circuit : le meilleur tour de l'événement
  // peut venir d'un autre tracé et n'a rien à faire sur la fiche du circuit.
  const timing=circuitRoundTiming(round,rounds);
  const roundBest=timing&&timing.rows.length?timing.rows.reduce((best,row)=>row.ms<best.ms?row:best):null;
  const technicalNotice=round.technicalUnavailable
    ?`<div class="cir-empty" style="margin-bottom:14px"><b>Fiche technique partielle.</b> Les métadonnées disponibles sont conservées. Sans <code>fast_lane.ai</code>, le tracé et le profil altimétrique ne peuvent pas être dessinés. ${adminAuth?`<button type="button" class="btn secondary small" style="margin-left:8px" onclick="adminTab='circuits';go('admin')">Compléter avec le secours Drive →</button>`:''}</div>`
    :'';
  // --- Bandeau des manches : une pastille cliquable par circuit (plusieurs possibles par manche) ---
  const calendar = rounds.map((r, i) => {
    const cls = ['cir-round-pill',
      r.status === 'done' ? 'done' : 'next',
      i === idx ? 'selected' : ''].filter(Boolean).join(' ');
    const peers = rounds.filter(item => item.round === r.round);
    const peerLabel = peers.length > 1 ? `${r.label} · ${peers.indexOf(r) + 1}/${peers.length}` : r.label;
    return `<button type="button" class="${cls}" onclick="setCircuitRound(${i + 1})" title="${esc(r.name)}">`
      + `<b>${esc(peerLabel)}</b><span>${esc(r.shortName || r.name)}</span>`
      + `<span class="cir-round-state">${esc(circuitStatusLabel(r))} · ${esc(circuitDateLabel(r))}</span></button>`;
  }).join('');

  // --- Variantes (Österreichring uniquement) ---
  const variantButtons = variants.length > 1
    ? `<div class="cir-variants" role="group" aria-label="Variante du tracé">`
      + variants.map(v => `<button type="button" class="${v.key === activeProfile.key ? 'active' : ''}" onclick="setCircuitAlt('${esc(v.key)}')" title="${esc(v.lengthStr || '')}">${v.key === 'no_chicane' ? 'Sans chicane' : 'Avec chicane'}</button>`).join('')
      + `</div>`
    : '';

  // --- Hero ---
  const heroImage = (round.heroByVariant && round.heroByVariant[activeProfile.key]) || round.hero || null;
  // Les aperçus importés comme les photos historiques sont des chemins relatifs.
  const heroStyle = heroImage && /^[a-zA-Z0-9_./-]+$/.test(heroImage) && !heroImage.startsWith('/') && !heroImage.includes('..')
    ? `background-image:linear-gradient(90deg,#0f252c 0%,#0f252cf2 38%,#0f252c66 58%,#0f252c22 78%),url('/${esc(heroImage)}')`
    : 'background-image:linear-gradient(135deg,#0f252c 0%,#143a44 60%,#1c5a63 100%)';
  const heroMeta = [
    ['Plateau', isLolaEvent() ? 'Lola T290' : ((eventContext && eventContext.name) || '—')],
    ['Configuration', round.layout || 'Non précisée'],
    ['Longueur annoncée',round.officialLengthM?nb(round.officialLengthM,0)+' m':round.officialLength||'—'],
    ['Largeur',/^\d+(?:[.,]\d+)?$/.test(round.width)?round.width+' m':round.width||'—'],
    ['Places aux stands',round.pitboxes||'—'],
    ['Lieu',[round.city,round.country].filter(Boolean).join(', ')||'—'],
    ['Coordonnées GPS', round.gps || 'Non communiquées'],
    ['Auteur du mod', round.author || 'Non communiqué']
  ];
  const statusChip = `<span class="cir-status ${isDone ? 'done' : ''}">${circuitStatusLabel(round)}</span>`;
  const winnerLine = round.winner
    ? `<span class="cir-winner"><small>Vainqueur</small>${esc(round.winner)}</span>`
    : isDone
      ? `<span class="cir-winner"><small>Manche</small>${round.resultsImported?'Résultats disponibles':'Disputée'}</span>`
      : `<span class="cir-winner"><small>Manche</small>${round.status === 'unconfirmed'?'à vérifier':'à venir'}</span>`;

  // --- KPI ---
  const capacity = round.pitboxes ? `${round.pitboxes} stands` : '—';
  const elev = activeProfile.elevation;
  const kpis = `<div class="cir-kpis">`
    + `<div class="cir-kpi"><span>Longueur du tracé</span><strong>${esc(activeProfile.lengthStr || round.lengthStr)}</strong><small>${esc(round.layout)} · ${esc(round.width || '')}</small></div>`
    + `<div class="cir-kpi gold"><span>Dénivelé sur un tour</span><strong>${elev ? frNum(elev.delta, 1) + ' m' : '—'}</strong><small>Alt. ${elev ? frNum(elev.min, 1) + ' m → ' + frNum(elev.max, 1) + ' m' : '—'}</small></div>`
    + `<div class="cir-kpi green"><span>Capacité des stands</span><strong>${esc(capacity)}</strong><small>${isLolaEvent() ? 'Grille Lola T290 du championnat' : 'Places en grille'}</small></div>`
    + `<div class="cir-kpi red"><span>Meilleur tour</span><strong>${isDone && roundBest ? fmt(roundBest.ms) : '—'}</strong><small>${isDone && roundBest ? esc(roundBest.driver) : (isDone ? 'Aucun tour enregistré' : 'À venir')}</small></div>`
    + `</div>`;

  // --- Inspecteur (3 modes) ---
  const activeOutline=activeProfile.outline||round.outline;
  const hasWorldProjection=!!(activeOutline&&activeOutline.worldProjection);
  const {records,contacts}=mode==='corners'?{}:circuitSessionStats(round,activeProfile,rounds,sessions,mode);
  const inspector = mode === 'collisions' ? (() => {
    const canRefresh=adminAuth&&(round.driveFolderId||round.localTrackId||round.trackId);
    const refreshBanner=(contacts.length&&!hasWorldProjection)
      ?`<div class="cir-empty" style="margin-bottom:10px">Tracé importé sans repère GPS : les collisions apparaissent dans la liste mais ne peuvent pas encore être placées sur la carte.${canRefresh?`<div style="margin-top:8px"><button type="button" class="btn secondary small" onclick="refreshCircuitRoundFromInspector(${idx},this)">Actualiser la fiche circuit (${round.driveFolderId?'Drive':'Mod local'})</button></div>`:' Actualise la fiche circuit depuis un serveur local ou Google Drive.'}</div>`
      :'';
    return `<div class="cir-inspector"><div class="eyebrow">Contacts serveur</div><h3>Carte des collisions</h3>`
      + refreshBanner
      + (!contacts.length?`<div class="cir-empty">Aucun contact entre voitures enregistré pour ce tracé.</div>`:
        `<ul class="cir-crash-list">${contacts.map((c,i)=>`<li><span class="cir-crash-num ${c.speed>25?'hard':''}">${i+1}</span>`
          + `<span><b>${esc(c.a)}</b> / ${esc(c.b)}<small>${c.label}${c.point?'':(hasWorldProjection?' · Position indisponible (absente du fichier)':' · Position indisponible (tracé sans repère GPS)')}</small></span>`
          + `<b class="cir-speed">${Number.isFinite(c.speed)?frNum(c.speed,1)+' km/h':''}</b></li>`).join('')}</ul>`)+`</div>`;
  })() : mode === 'sectors' ? (() => {
    const measuredSplits = Array.isArray(round.sectorSplits) ? round.sectorSplits : [];
    const fractionalSplits = Array.isArray(round.sectorFractions) ? round.sectorFractions : [];
    const useMeters = measuredSplits.length > 0;
    const sourceSplits = useMeters ? measuredSplits : fractionalSplits;
    const totalLength = Number(round.lengthM || round.officialLengthM) || null;
    const rows = sourceSplits.map((split, i) => {
      const from = Number(split.from) || 0;
      const to = Number(split.to) || 0;
      const fromM = useMeters ? from : (totalLength ? Math.round(from * totalLength) : null);
      const toM = useMeters ? to : (totalLength ? Math.round(to * totalLength) : null);
      const share = useMeters && totalLength ? (to - from) / totalLength * 100 : (to - from) * 100;
      const distance = fromM == null || toM == null
        ? `${frNum(from * 100, 0)} % → ${frNum(to * 100, 0)} % du tour`
        : `${nb(fromM, 0)} m → ${nb(toM, 0)} m`;
      const distanceValue = fromM == null || toM == null ? '—' : `${nb(toM - fromM, 0)} m`;
      return `<tr><td><b>${esc(split.label || `Secteur ${i + 1}`)}</b><small>${distance}</small></td>`
        + `<td class="cir-sector-time">${frNum(share, 0)} %</td><td class="muted">${distanceValue}</td></tr>`;
    }).join('');
    const hasSectors = sourceSplits.length > 0;
    const sectorSource = round.technicalUnavailable
      ? (hasSectors ? 'Bornes lues dans les fichiers locaux disponibles ; aucun tracé n’est présent pour placer les repères.' : 'Découpage indisponible sans le fichier overlays.ini.')
      : (round.overlaysFile && !round.estimatedSectors ? `Bornes issues du fichier <code>${esc(round.overlaysFile)}</code> du mod.` : 'Découpage estimé en trois tiers du tour.');
    const lengthLabel = round.lengthM
      ? `${nb(round.lengthM, 0)} m mesurés`
      : (round.officialLengthM ? `${nb(round.officialLengthM, 0)} m annoncés` : 'Mesure indisponible');
    return `<div class="cir-inspector"><div class="eyebrow">Chronométrie</div><h3>Records par secteur</h3>`
      + (records.length?`<table class="cir-sector-table"><thead><tr><th>Secteur</th><th>Meilleur temps</th><th>Pilote</th></tr></thead><tbody>${Array.from({length:Math.max(sourceSplits.length,records.length)},(_,i)=>{
        const r=records[i];return `<tr><td>S${i+1}</td><td>${r?fmt(r.ms):'—'}</td><td>${r?esc(r.name)+'<small>'+r.label+'</small>':'—'}</td></tr>`;
      }).join('')}</tbody></table>`:`<div class="cir-empty">Aucun chrono de secteur valide dans les qualifications et courses importées.</div>`)
      + `<h4>Découpage des secteurs</h4>`
      + `<p class="cir-src">${sectorSource}</p>`
      + (hasSectors
        ? `<table class="cir-sector-table"><tbody>${rows}</tbody></table>`
        : `<div class="cir-empty">Pas de secteurs disponibles pour ce circuit.</div>`)
      + `<div class="cir-optimal"><span>Longueur du tracé</span><b>${lengthLabel}</b></div></div>`;
  })() : (() => {
    const corners = (round.outline && round.outline.corners) || [];
    const named = round.namedCorners;
    if (named && named.length) {
      return `<div class="cir-inspector"><div class="eyebrow">Repères du tracé</div><h3>Points du circuit</h3><ul class="cir-sections">`
        + named.map((s, i) => `<li><span class="cir-sec-num">${String(i + 1).padStart(2, '0')}</span>`
          + `<span class="cir-sec-name">${esc(s.name)}<small>${esc([s.type, s.gear ? `rapport ${s.gear}` : '', s.dist != null ? `à ${String(s.dist).replace('.', ',')} km` : ''].filter(Boolean).join(' · '))}</small></span>`
          + `<span class="cir-sec-data"><b>${s.alt != null ? frNum(s.alt, 1) + ' m' : '—'}</b><span>${s.slope != null ? (s.slope > 0 ? '+' : '') + frNum(s.slope, 1) + ' %' : ''}</span></span></li>`).join('')
        + `</ul></div>`;
    }
    if (!corners.length) {
      const missingLine = round.technicalUnavailable
        ? 'Le fichier fast_lane.ai est absent ou illisible : aucun repère de virage ne peut être calculé.'
        : 'Aucun virage détecté sur la ligne rapide de ce mod.';
      return `<div class="cir-inspector"><div class="eyebrow">Repères du tracé</div><h3>Points du circuit</h3>`
        + `<div class="cir-empty">${missingLine}</div></div>`;
    }
    const cornerSource = round.approximateOutline
      ? `repères relevés sur le tracé estimé (<code>${esc(round.outlineSource || 'cameras.ini')}</code>)`
      : `${round.hasNamedSections?'repères (sections.ini)':'virages'} relevés sur la ligne rapide (<code>fast_lane.ai</code>)`;
    return `<div class="cir-inspector"><div class="eyebrow">Repères du tracé</div><h3>Points du circuit</h3>`
      + `<p class="cir-src">${corners.length} ${cornerSource}, numérotés depuis la ligne de départ.</p>`
      + `<ul class="cir-sections">${corners.map(c => `<li><span class="cir-sec-num">${String(c.id).padStart(2, '0')}</span>`
        + `<span class="cir-sec-name">${esc(c.name||'Virage '+c.id)}<small>à ${nb(c.dist, 0)} m de la ligne</small></span>`
        + `<span class="cir-sec-data"><b>${frNum(c.norm * 100, 0)} %</b><span>du tour</span></span></li>`).join('')}</ul></div>`;
  })();

  // --- Carte + profil altimétrique ---
  const markerLabel=round.hasNamedSections?'repères':'virages';
  const cornerCount = (round.outline && round.outline.corners || []).length;
  const tabs = [
    ['corners', `${round.hasNamedSections?'Repères':'Virages'} & secteurs (${cornerCount})`],
    ['collisions', 'Carte des collisions'],
    ['sectors', 'Records par secteur']
  ].map(([k, l]) => `<button type="button" class="${mode === k ? 'active' : ''}" onclick="setCircMode('${k}')">${l}</button>`).join('');

  // `round.outline.sectors` ne contient que les bornes INTERNES (S1/S2… sur un
  // tour en 3 secteurs). Le nombre de secteurs est donc pins + 1, et l'on se
  // fie à `sectorSplits` (source de vérité) quand il est disponible.
  const sectorPins = (round.outline && round.outline.sectors) || [];
  const partialSectorPins = !sectorPins.length && round.technicalUnavailable && Array.isArray(round.sectorSplits)
    ? round.sectorSplits.slice(0, -1).map(split => ({ label: split.label, dist: split.to }))
    : [];
  const displayedSectorPins = sectorPins.length ? sectorPins : partialSectorPins;
  const sectorCount = Array.isArray(round.sectorSplits) && round.sectorSplits.length
    ? round.sectorSplits.length
    : (displayedSectorPins.length ? displayedSectorPins.length + 1 : 0);
  const sectorLegend = `<div class="cir-map-legend">`
    + (displayedSectorPins.length
        ? displayedSectorPins.map((s, i) => `<span class="lg lg-${(i % 3) + 1}">${esc(s.label || 'Secteur')} · ${nb(s.dist, 0)} m</span>`).join('')
        : `<span class="lg lg-1">Départ / arrivée</span>`)
    + `</div></div>`;

  const trace=activeProfile.outline||round.outline;
  const scrub=trace?.path?`<div class="tour-controls"><button type="button" class="btn secondary small" data-play>▶ Lire le tour</button><label class="cir-scrub">Explorer le tour <input type="range" min="0" max="1000" value="0" data-length="${Number(activeProfile.lengthM||round.lengthM)||0}" data-samples="${esc(JSON.stringify(trace.samples||[]))}" data-bounds="${esc(JSON.stringify((trace.sectors||[]).map(s=>s.at)))}"></label>${mode==='corners'&&trace.corners?.length?`<select aria-label="Choisir un repère" data-jump><option value="">Choisir un repère…</option>${trace.corners.map((c,i)=>`<option value="${i}">${esc(c.name||'Virage '+c.id)}</option>`).join('')}</select>`:''}</div>`:'';
  const traceTag = round.approximateOutline
    ? `tracé estimé depuis ${esc(round.outlineSource || 'cameras.ini')}`
    : 'tracé extrait du fast_lane.ai';
  const mapBlock = `<gdsp-track-guide class="cir-map-block">`
    + `<div class="cir-map-head"><div class="cir-map-tabs">${tabs}</div>`
    + sectorLegend
    + `<div class="cir-map-stage"><div class="cir-map-tag">${round.direction === 'clockwise' ? 'Sens horaire' : 'Sens anti-horaire'} · ${traceTag}</div>`
    + `${round.outline&&round.outline.path?circuitMap(round, activeProfile, mode, {contacts}):'<div class="cir-empty">Tracé indisponible : le fichier <code>fast_lane.ai</code> manque ou est illisible.</div>'}`
    + `<div class="cir-map-hint">${cornerCount} ${markerLabel} · ${round.lengthM?nb(round.lengthM,0)+' m mesurés':'mesure indisponible'}</div></div>`
    + `${round.outline?.path?`<div class="cir-readout">${scrub}<output>Survolez le tracé ou le profil, ou déplacez le curseur.</output></div>`:''}<div class="cir-elev"><div class="cir-elev-top"><span>Profil altimétrique sur un tour</span><b>${elev ? frNum(elev.delta, 1) + " m d'amplitude" : '—'}</b></div>${elev?circuitElevSvg(activeProfile):'<div class="cir-empty">Profil indisponible sans le tracé fast_lane.ai.</div>'}</div>`
    + `</gdsp-track-guide>`;

  // --- Briefing surfaces ---
  const surfaceRows = round.surfaces || [];
  const surfaces = surfaceRows.map(s => `<tr><td><b>${esc(s.label)}</b></td><td>${s.grip != null ? frNum(s.grip, 0) + ' %' : '—'}</td>`
    + `<td><span class="cir-pill ${s.valid ? 'ok' : 'no'}">${s.valid ? 'Valide' : 'Cut'}</span></td><td class="muted">${esc(s.note)}</td></tr>`).join('');
  const briefing = `<div class="cir-panel"><h3>Briefing pilotes &amp; track limits</h3>`
    + (surfaceRows.length
      ? `<div class="table-wrap"><table class="cir-surfaces"><thead><tr><th>Surface</th><th>Adhérence</th><th>Statut</th><th>Comportement</th></tr></thead><tbody>${surfaces}</tbody></table></div>`
      : `<div class="cir-empty">Les surfaces de ce circuit ne sont pas disponibles.</div>`)
    + `</div>`;

  // --- Chronométrie / meilleurs temps de la manche ---
  const lapRows = (() => {
    if(timing&&(timing.rows.length||timing.sectors.length)){
      const sessionRows=timing.rows.map(r=>`<tr><td><b>${esc(r.label)}</b></td><td><span class="cir-partial">${fmt(r.ms)}</span></td><td>${esc(r.driver||'—')}</td></tr>`).join('');
      const sectorRows=timing.sectors.map(r=>`<tr><td><b class="s${Math.min(3,r.index+1)}">Secteur ${r.index+1}</b></td><td><span class="cir-partial">${fmt(r.ms)}</span></td><td>${esc(r.driver||'—')}</td></tr>`).join('');
      return (sessionRows?`<div class="table-wrap"><table class="cir-surfaces"><thead><tr><th>Session</th><th>Meilleur tour</th><th>Pilote</th></tr></thead><tbody>${sessionRows}</tbody></table></div>`:'')
        +(sectorRows?`<div class="eyebrow" style="margin:14px 0 6px">Meilleurs secteurs · qualification et courses confondues</div><div class="table-wrap"><table class="cir-surfaces"><thead><tr><th>Secteur</th><th>Temps</th><th>Pilote</th></tr></thead><tbody>${sectorRows}</tbody></table></div>`:'');
    }
    if(round.resultsImported)return `<div class="cir-empty">Les temps de cette manche seront affichés ici dès qu'un tour valide est importé.</div>`;
    if(isDone)return `<div class="cir-empty">Cette manche est disputée, mais aucune synthèse chronométrique n'est disponible dans la fiche.</div>`;
    if(round.status==='unconfirmed')return `<div class="cir-empty">Des résultats existent pour cette journée, mais la configuration de ce circuit n'est pas identifiée avec certitude. Vérifie les fichiers de résultats importés.</div>`;
    return `<div class="cir-empty">Cette manche n'a pas encore été disputée : les chronos seront publiés après la course.</div>`;
  })();

  const sectorsTable = `<div class="cir-panel"><div class="eyebrow">Chronométrie &amp; repères de la manche</div><h3>${esc(round.label)} · ${esc(circuitDateLabel(round))}</h3>`
    + lapRows
    // Le meilleur tour n'a de sens que pour une manche disputée : sur une manche à venir,
    // le « tour le plus rapide » de l'événement (souvent réalisé sur un autre circuit)
    // donnerait l'impression que la manche a déjà été courue.
    + (isDone && roundBest ? `<div class="cir-optimal"><span>Tour le plus rapide · ${esc(roundBest.driver)}</span><b>${fmt(roundBest.ms)}</b></div>` : '')
    + (round.status==='unconfirmed' ? '' : `<div class="cir-link"><button type="button" class="btn secondary small" onclick="openCircuitRoundResult(${idx})">Voir les résultats →</button></div>`) + `</div>`;

  // --- Détail technique de la manche ---
  const officialLengthLabel=round.officialLengthM
    ?`${nb(round.officialLengthM,0)} m${round.officialLength?` (${round.officialLength})`:''}`
    :(round.officialLength||'Non indiquée');
  const techRows = [
    ['Manche', `${round.label} · ${round.name}`],
    ['Configuration du mod', round.layout + (round.layoutKey ? ` (${round.layoutKey})` : '')],
    ['Longueur annoncée (ui_track.json)', officialLengthLabel],
    ['Longueur mesurée (fast_lane.ai)', round.lengthM ? `${nb(round.lengthM, 0)} m` : 'Non mesurée'],
    ['Largeur', round.width || '—'],
    ['Sens de rotation', round.direction === 'clockwise' ? 'Horaire' : 'Anti-horaire'],
    ['Stands', round.pitboxes ? `${round.pitboxes} places` : '—'],
    ['Pays / code', round.countryCode ? `${round.country} (${round.countryCode})` : (round.country || '—')],
    ['Ville', round.city || '—'],
    ['Coordonnées', round.gps || '—'],
    ['Année du tracé', round.year || 'Non précisée'],
    ['Auteur du mod', round.author || 'Non communiqué'],
    ['Version du mod', round.version || 'Non précisée'],
    ['Dossier du mod', round.driveName || '—'],
    ['Source du tracé', round.source || '—']
  ];
  const tech = `<div class="cir-panel"><div class="eyebrow">Fiche technique</div><h3>Informations de la manche</h3>`
    + `<div class="table-wrap"><table class="cir-surfaces"><tbody>`
    + techRows.map(([k, v]) => `<tr><td class="muted" style="white-space:nowrap">${esc(k)}</td><td><b>${esc(v)}</b></td></tr>`).join('')
    + `</tbody></table></div></div>`;
  const trackTags=Array.isArray(round.tags)?round.tags.filter(Boolean):[];
  const trackUrl=isSafeHttpUrl(round.trackUrl)?round.trackUrl:'';
  const circuitText=sheetDescription('track',round);
  const metadataPanel=(circuitText||trackTags.length||trackUrl)
    ?`<div class="cir-panel"><div class="eyebrow">Métadonnées du mod</div><h3>À propos du circuit</h3>${circuitText?`<p class="cir-src">${renderEventRichText(circuitText)}</p>`:''}${trackTags.length?`<div class="car-sheet-tags">${trackTags.map(tag=>`<span class="tag">${esc(tag)}</span>`).join('')}</div>`:''}${trackUrl?`<a class="btn secondary small" href="${esc(trackUrl)}" target="_blank" rel="noopener noreferrer">Page du mod ↗</a>`:''}</div>`
    :'';

  return technicalNotice+`<div class="cir-roundbar">${calendar}</div>`
    + (variantButtons?`<div class="cir-toolbar">${variantButtons}</div>`:'')
    + `<div class="cir-hero cir-hero-photo" style="${heroStyle}">`
      + `<div class="cir-hero-txt"><div>`
        + `<div class="cir-kicker"><span class="cir-flag">${esc(round.label)}</span>${statusChip}<span class="cir-eyebrow">${esc(round.city || round.country || '')} · ${esc(round.country || '')}${round.year ? ' · ' + esc(round.year) : ''}</span></div>`
        + `<h2>${esc(round.name)}</h2>`
        + `<div class="cir-hero-sub">${esc(round.layout)} · ${round.direction === 'clockwise' ? 'sens horaire' : 'sens anti-horaire'}</div>`
        + `<dl class="cir-hero-meta">${heroMeta.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`
      + `</div>`
      + `<div class="cir-hero-actions"><button type="button" class="btn" onclick="setCircMode('corners')">Track guide &amp; virages</button>`
        + `<span class="cir-date-chip"><i>${isDone ? 'Course' : 'Cal.'}</i> ${esc(circuitDateLabel(round))}</span>${winnerLine}</div>`
      + `</div>`
      + `<div class="cir-map-badge">${circuitMap(round, activeProfile, 'corners', { compact: true })}<span>${esc(round.label)} · ${esc(round.shortName)}</span></div>`
    + `</div>`
    + kpis
    + `<div class="cir-section-head"><div><div class="eyebrow">Reconnaissance &amp; direction de course</div><h2>Carte télémétrique &amp; profil altimétrique</h2></div>`
      + `<div class="cir-map-legend big">${sectorCount ? `Chronométrie · ${sectorCount} secteurs (${round.estimatedSectors?'estimation':esc(round.overlaysFile || 'overlays.ini')})` : 'Pas de découpage officiel par secteur'}</div></div>`
    + `<div class="cir-map-grid">${mapBlock}${inspector}</div>`
    + circuitReplayBlock(round)
    + `<div class="cir-cols">${briefing}${sectorsTable}</div>`
    + `<div class="cir-cols" style="grid-template-columns:1fr">${tech}</div>`
    + (metadataPanel?`<div class="cir-cols" style="grid-template-columns:1fr">${metadataPanel}</div>`:'');
}

// --- Chronométrie d'une manche depuis les sessions importées -------------------------
// Meilleur tour de chaque session (qualification, course 1, course 2…) et meilleurs
// secteurs de la manche, qualification et courses confondues, avec le pilote qui les a
// réalisés. Lecture seule : aucune session n'est modifiée.
function circuitRoundTiming(round, circuitList){
  let group=circuitRoundResultsGroup(round, circuitList||[round]);
  // Un export peut porter une configuration (TrackConfig) inconnue de la fiche : la manche
  // n'est alors pas rattachée à la fiche, mais ses temps restent ceux de ce tracé, ce jour-là.
  // On les reprend pour la chronométrie, sans toucher au rattachement de la manche.
  if(!group){
    const day=String(round&&round.date||'').slice(0,10);
    const aliases=circuitTrackAliases(round);
    const sessions=(rounds()||[]).filter(g=>!day||String(g.date||'').slice(0,10)===day)
      .reduce((list,g)=>list.concat((g.sessions||[]).filter(session=>aliases.includes(normalizeCircuitTrackName(session.track)))),[]);
    if(sessions.length)group={sessions};
  }
  if(!group)return null;
  const cleanLap=l=>l&&!(Number(l.cuts)>0)&&Number(l.time)>0&&Number(l.time)<99999999;
  const rows=[];
  const sectors=[];
  let raceIndex=0;
  for(const session of group.sessions||[]){
    const type=String(session.type||'').toUpperCase();
    if(!['QUALIFY','RACE'].includes(type))continue;
    const drivers=new Map((session.results||[]).map(r=>[r.id,r.name]));
    let best=null;
    for(const lap of session.laps||[]){
      if(!cleanLap(lap))continue;
      if(!best||lap.time<best.ms)best={ms:Number(lap.time),driver:drivers.get(lap.id)||''};
      (Array.isArray(lap.sectors)?lap.sectors:[]).forEach((value,index)=>{
        const ms=Number(value);
        if(!Number.isFinite(ms)||ms<=0||ms>=Number(lap.time))return;
        if(!sectors[index]||ms<sectors[index].ms)sectors[index]={ms,driver:drivers.get(lap.id)||''};
      });
    }
    // Repli sur les résultats de la session quand le détail des tours manque.
    if(!best)for(const r of session.results||[]){
      const ms=Number(r.best);
      if(Number.isFinite(ms)&&ms>0&&ms<99999999&&(!best||ms<best.ms))best={ms,driver:r.name||''};
    }
    if(best)rows.push({label:type==='QUALIFY'?'Qualification':`Course ${++raceIndex}`,...best});
  }
  return {rows,sectors:sectors.map((item,index)=>item?{index,...item}:null).filter(Boolean)};
}

// Analyse descriptive uniquement : aucune mutation des sessions ni des points.
function raceAnalysisDriver(session,driver){
  const raw=(session.laps||[]).filter(l=>l&&l.id===driver.id);
  const timestamp=l=>typeof l.timestamp==='number'&&Number.isFinite(l.timestamp)?l.timestamp:null;
  const times=raw.map(timestamp);
  const ordered=raw.length>0&&times.every(t=>t!==null)&&new Set(times).size===times.length;
  const laps=ordered?[...raw].sort((a,b)=>timestamp(a)-timestamp(b)):[...raw];
  const complete=ordered&&Number.isInteger(driver.laps)&&driver.laps>0&&driver.laps===laps.length;
  const clean=l=>Number.isFinite(Number(l.time))&&Number(l.time)>0&&Number(l.time)<600000&&Number(l.cuts||0)===0;
  const cleanLaps=laps.filter(clean);
  const best=cleanLaps.length?Math.min(...cleanLaps.map(l=>Number(l.time))):null;
  const sectorBest=[];
  cleanLaps.forEach(l=>(Array.isArray(l.sectors)?l.sectors:[]).forEach((v,i)=>{
    const n=Number(v);if(v==null||!Number.isFinite(n)||n<=0||n>Number(l.time))return;
    if(sectorBest[i]==null||n<sectorBest[i])sectorBest[i]=n;
  }));
  let consistency=null, sample=0;
  if(complete){
    const rest=laps.slice(1).filter(clean);
    if(rest.length>=2){
      const base=Math.min(...rest.map(l=>Number(l.time)));
      const usable=rest.filter(l=>Number(l.time)-base<=PIT_SLOW_MS);
      if(usable.length>=2){
        const nonBest=usable.map(l=>Number(l.time)).filter(t=>t>base);
        sample=usable.length;
        consistency=nonBest.length?nonBest.reduce((sum,t)=>sum+t-base,0)/nonBest.length:0;
      }
    }
  }
  return {laps,ordered,complete,best,sectorBest,consistency,sample};
}
const RACE_CHART_PALETTE=['#9c3021','#102a32','#cd9a42','#3b6341','#2c5f78','#7a4b2a','#5c4d7d','#8a5d1c','#2f6d5d','#7d3b4d','#4e6a2d','#425066'];
function buildRaceLapCharts(session,selected,selectedAnalysis,comparison){
  const active=(comparison||[]).filter(({d})=>Number(d.laps||0)>0);
  let posHtml='';
  if(active.length>=2&&active.every(({a})=>a.complete&&a.laps.every(l=>Number.isFinite(Number(l.time))&&Number(l.time)>0&&Number(l.time)<600000))){
    const maxLaps=Math.max(...active.map(({a})=>a.laps.length));
    if(maxLaps>=2){
      const cumByDriver=new Map();
      active.forEach(({d,a})=>{
        const cum=[];let sum=0;
        a.laps.forEach(l=>{sum+=Number(l.time);cum.push({cum:sum,ts:Number(l.timestamp||0)});});
        cumByDriver.set(d.id,cum);
      });
      const posByDriver=new Map(),gapByDriver=new Map();
      const nDriversAll=active.length;
      active.forEach(({d})=>{posByDriver.set(d.id,[]);gapByDriver.set(d.id,[]);});
      // Abandons : décision de commission (DNF / DNS) ou moins de 75 % de la distance du leader.
      // Après son dernier tour complété, l'abandonné descend en bas du classement (en pointillé) :
      // les pilotes encore en piste le précèdent tous, et le premier abandonné est le dernier.
      const classifiedRows=new Map((sortSession(session)||[]).map(x=>[x.id,x]));
      const retireeInfo=new Map();
      const leaderLaps=Math.max(...active.map(({d})=>Number(d.laps||0)));
      active.forEach(({d})=>{
        const laps=Number(d.laps||0),row=classifiedRows.get(d.id);
        const forced=!!(row&&(row.comDNF||row.comDNS));
        const short=laps<Math.ceil(leaderLaps*0.75);
        if((forced||short)&&laps<leaderLaps)retireeInfo.set(d.id,{lastLap:laps-1});
      });
      for(let lapIdx=0;lapIdx<maxLaps;lapIdx++){
        const atLap=active.filter(({d})=>cumByDriver.get(d.id).length>lapIdx).map(({d})=>({id:d.id,...cumByDriver.get(d.id)[lapIdx]}));
        atLap.sort((x,y)=>(x.cum-y.cum)||(x.ts-y.ts)||String(x.id).localeCompare(String(y.id)));
        const leaderCum=atLap[0]?.cum||0;
        atLap.forEach((row,rank)=>{
          posByDriver.get(row.id)[lapIdx]=rank+1;
          gapByDriver.get(row.id)[lapIdx]=(row.cum-leaderCum)/1000;
        });
        // Pilotes terminant à un tour ou plus (non abandonnés) : juste derrière ceux encore en piste,
        // classés par nombre de tours puis par temps cumulé — ils gardent ainsi leur place au classement final.
        const lapped=active.filter(({d})=>!retireeInfo.has(d.id)&&cumByDriver.get(d.id).length<=lapIdx);
        lapped.sort((a,b)=>Number(b.d.laps||0)-Number(a.d.laps||0)||(()=>{const la=cumByDriver.get(a.d.id),lb=cumByDriver.get(b.d.id);return (la[la.length-1]?.cum||0)-(lb[lb.length-1]?.cum||0);})()||String(a.d.id).localeCompare(String(b.d.id)));
        lapped.forEach(({d},i)=>{posByDriver.get(d.id)[lapIdx]=atLap.length+i+1;});
        // Abandonnés : tout en bas, quel que soit le nombre de pilotes encore en piste (le premier abandonné en dernier).
        const gone=active.filter(({d})=>{const r=retireeInfo.get(d.id);return r&&r.lastLap<lapIdx;});
        gone.sort((a,b)=>{
          const ra=retireeInfo.get(a.d.id),rb=retireeInfo.get(b.d.id);
          const ca=(cumByDriver.get(a.d.id)[ra.lastLap]||{}).cum||0,cb=(cumByDriver.get(b.d.id)[rb.lastLap]||{}).cum||0;
          return rb.lastLap-ra.lastLap||cb-ca||String(a.d.id).localeCompare(String(b.d.id));
        });
        gone.forEach(({d},i)=>{posByDriver.get(d.id)[lapIdx]=nDriversAll-gone.length+i+1;});
      }
      const nDrivers=nDriversAll;
      const W=880,H=Math.max(260,Math.min(480,70+nDrivers*18)),padL=46,padR=165,padT=24,padB=34;
      const plotW=W-padL-padR,plotH=H-padT-padB;
      const xAt=lapIdx=>padL+(maxLaps<=1?0:(lapIdx/(maxLaps-1))*plotW);
      const yAt=pos=>padT+((pos-1)/Math.max(1,nDrivers-1))*plotH;
      let grid='';
      for(let p=1;p<=nDrivers;p++){
        const y=yAt(p).toFixed(1);
        grid+=`<line x1="${padL}" y1="${y}" x2="${W-padR}" y2="${y}" stroke="#e2d8c3" stroke-width="1"/><text x="${padL-8}" y="${(Number(y)+4).toFixed(1)}" text-anchor="end" font-size="11" fill="#5c6863">P${p}</text>`;
      }
      const step=maxLaps>20?Math.ceil(maxLaps/12):1;
      for(let l=0;l<maxLaps;l+=step){
        const x=xAt(l).toFixed(1);
        grid+=`<text x="${x}" y="${H-10}" text-anchor="middle" font-size="11" fill="#5c6863">T${l+1}</text>`;
      }
      if((maxLaps-1)%step!==0){
        grid+=`<text x="${xAt(maxLaps-1).toFixed(1)}" y="${H-10}" text-anchor="middle" font-size="11" fill="#5c6863">T${maxLaps}</text>`;
      }
      let lines='';
      const labelList=[];
      // Tracer le pilote sélectionné en dernier pour qu'il ressorte au premier plan.
      const orderedDrivers=[...active.filter(x=>x.d.id!==selected.id),...active.filter(x=>x.d.id===selected.id)];
      orderedDrivers.forEach(({d})=>{
        const idx=active.findIndex(x=>x.d.id===d.id);
        const isSel=d.id===selected.id;
        const color=isSel?'#9c3021':RACE_CHART_PALETTE[(idx+1)%RACE_CHART_PALETTE.length];
        const positions=posByDriver.get(d.id)||[];
        const retiree=retireeInfo.get(d.id);
        const pts=[],dashPts=[];let lastX=padL,lastY=padT;
        positions.forEach((pos,lapIdx)=>{
          if(!pos)return;
          lastX=xAt(lapIdx);lastY=yAt(pos);
          (retiree&&lapIdx>retiree.lastLap?dashPts:pts).push(`${lastX.toFixed(1)},${lastY.toFixed(1)}`);
        });
        if(!pts.length)return;
        const opacity=isSel?'1':'0.42';
        const sw=isSel?'3.2':'1.7';
        lines+=`<polyline fill="none" stroke="${color}" stroke-width="${sw}" stroke-opacity="${opacity}" stroke-linejoin="round" stroke-linecap="round" points="${pts.join(' ')}"/>`;
        if(dashPts.length){
          lines+=`<polyline fill="none" stroke="${color}" stroke-width="${sw}" stroke-opacity="${opacity}" stroke-linejoin="round" stroke-linecap="round" stroke-dasharray="5 4" points="${pts[pts.length-1]} ${dashPts.join(' ')}"/>`;
          const [rx,ry]=pts[pts.length-1].split(',').map(Number);
          lines+=`<circle cx="${rx}" cy="${ry}" r="5" fill="#fffdf7" stroke="${color}" stroke-width="1.6"/><text x="${rx}" y="${(ry+3.5).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="${color}">✕</text>`;
        }
        if(isSel){
          positions.forEach((pos,lapIdx)=>{
            if(!pos)return;
            lines+=`<circle cx="${xAt(lapIdx).toFixed(1)}" cy="${yAt(pos).toFixed(1)}" r="3.6" fill="${color}" stroke="#fffdf7" stroke-width="1.2"/>`;
          });
        }
        labelList.push({y:lastY,name:String(d.name||'Pilote').slice(0,20),isSel});
      });
      // Les libellés de droite ne se chevauchent jamais : espacement minimal de 13 px, dans les limites du tracé.
      let labels='';
      if(labelList.length){
        labelList.sort((a,b)=>a.y-b.y);
        for(let i=1;i<labelList.length;i++)if(labelList[i].y-labelList[i-1].y<13)labelList[i].y=labelList[i-1].y+13;
        const overflow=labelList[labelList.length-1].y-(H-padB+4);
        if(overflow>0)labelList.forEach(l=>{l.y-=overflow;});
        labelList.forEach(l=>{
          labels+=`<text x="${(W-padR+8).toFixed(1)}" y="${(l.y+4).toFixed(1)}" font-size="${l.isSel?'12':'10.5'}" font-weight="${l.isSel?'700':'400'}" fill="${l.isSel?'#9c3021':'#3d4a47'}">${esc(l.name)}</text>`;
        });
      }
      const selGaps=gapByDriver.get(selected.id)||[];
      const finalGap=selGaps.length?selGaps[selGaps.length-1]:null;
      const gapNote=finalGap!=null?`Écart cumulé au leader en fin de relais pour <b>${esc(selected.name||'Pilote')}</b> : <b>${finalGap===0?'Leader':'+'+finalGap.toFixed(3)+' s'}</b> (hors pénalités d’après-course).`:'';
      posHtml=`<h3>Évolution des positions tour par tour</h3><p class="note">Positions en piste reconstituées à chaque passage sur la ligne (pilote sélectionné mis en évidence). Un pilote abandonné (marqué ✕) est replacé en fin de classement dès son abandon, le premier abandonné en dernière position (trajet en pointillé). ${gapNote}</p>`
        +`<div style="overflow-x:auto;background:#fbf7ec;border:1px solid var(--line);padding:10px;margin-bottom:14px"><svg role="img" aria-label="Graphique d’évolution des positions tour par tour" viewBox="0 0 ${W} ${H}" style="width:100%;min-width:560px;height:auto;display:block">${grid}${lines}${labels}</svg></div>`;
    }
  }
  if(!posHtml){
    posHtml=`<p class="note">Graphiques de positions et d’écarts non disponibles : leur fiabilité doit être vérifiée avant affichage (historique tour par tour incomplet ou non ordonné sur au moins un pilote).</p>`;
  }

  let paceHtml='';
  if(selectedAnalysis&&selectedAnalysis.complete&&selectedAnalysis.laps.length>=2){
    const validLaps=selectedAnalysis.laps.map((l,i)=>({lap:i+1,t:Number(l.time),cuts:Number(l.cuts||0)})).filter(x=>Number.isFinite(x.t)&&x.t>0&&x.t<600000);
    if(validLaps.length>=2){
      const minT=Math.min(...validLaps.map(x=>x.t));
      const capT=Math.min(Math.max(...validLaps.map(x=>x.t)),minT+25000);
      const span=Math.max(1000,capT-minT);
      const W=880,H=190,padL=58,padR=24,padT=18,padB=30;
      const plotW=W-padL-padR,plotH=H-padT-padB;
      const xAt=idx=>padL+(validLaps.length<=1?0:(idx/(validLaps.length-1))*plotW);
      const yAt=t=>padT+plotH-(Math.min(capT,Math.max(minT,t))-minT)/span*plotH;
      const pts=validLaps.map((x,i)=>`${xAt(i).toFixed(1)},${yAt(x.t).toFixed(1)}`).join(' ');
      const bestY=yAt(selectedAnalysis.best||minT).toFixed(1);
      const dots=validLaps.map((x,i)=>{
        const cx=xAt(i).toFixed(1),cy=yAt(x.t).toFixed(1);
        const col=x.cuts>0?'#cd9a42':(selectedAnalysis.best&&x.t===selectedAnalysis.best?'#3b6341':'#102a32');
        return `<circle cx="${cx}" cy="${cy}" r="3.8" fill="${col}" stroke="#fff" stroke-width="1.2"><title>T${x.lap} : ${fmt(x.t)}${x.cuts>0?' (coupé)':''}</title></circle>`;
      }).join('');
      const xLabels=validLaps.filter((_,i)=>validLaps.length<=18||i%2===0||i===validLaps.length-1).map((x)=>{
        const idx=validLaps.indexOf(x);
        return `<text x="${xAt(idx).toFixed(1)}" y="${H-8}" text-anchor="middle" font-size="10.5" fill="#5c6863">T${x.lap}</text>`;
      }).join('');
      paceHtml=`<h3>Rythme tour par tour · ${esc(selected.name||'Pilote')}</h3><p class="note">Vert : meilleur tour propre · Or : tour avec coupe signalée · Échelle plafonnée à +25 s pour préserver la lisibilité des relais.</p>`
        +`<div style="overflow-x:auto;background:#fbf7ec;border:1px solid var(--line);padding:10px;margin-bottom:14px"><svg role="img" aria-label="Chronos tour par tour du pilote sélectionné" viewBox="0 0 ${W} ${H}" style="width:100%;min-width:520px;height:auto;display:block">`
        +`<line x1="${padL}" y1="${bestY}" x2="${W-padR}" y2="${bestY}" stroke="#3b6341" stroke-dasharray="4 3" stroke-width="1.2"/>`
        +`<text x="${padL-6}" y="${(Number(bestY)+4).toFixed(1)}" text-anchor="end" font-size="10" fill="#3b6341">${fmt(selectedAnalysis.best||minT)}</text>`
        +`<text x="${padL-6}" y="${padT+8}" text-anchor="end" font-size="10" fill="#5c6863">${fmt(capT)}</text>`
        +`<polyline fill="none" stroke="#102a32" stroke-width="2" points="${pts}"/>${dots}${xLabels}</svg></div>`;
    }
  }
  return paceHtml+posHtml;
}
function renderRaceAnalysis(session){
  const drivers=(session.results||[]).filter(r=>r&&r.id);
  if(!drivers.length)return '<h2>Analyse après-course</h2><p class="note">Aucun pilote disponible pour cette session.</p>';
  const selected=drivers.find(d=>d.id===analysisDriverId)||drivers[0];
  const a=raceAnalysisDriver(session,selected);
  const count=a.laps.length;
  const options=drivers.map(d=>`<option value="${esc(d.id)}" ${d.id===selected.id?'selected':''}>${esc(d.name||'Pilote inconnu')}</option>`).join('');
  const bestSectors=a.sectorBest.map((n,i)=>n==null?'':`S${i+1} : ${fmt(n)}`).filter(Boolean).join(' · ')||'Indisponibles';
  const consistency=a.consistency==null?'Indisponible':`+${(a.consistency/1000).toFixed(3)} s (${a.sample} tours retenus)`;
  const comparison=drivers.map(d=>({d,a:raceAnalysisDriver(session,d)}));
  const comparisonRows=comparison.map(({d,a})=>`<tr><td>${esc(d.name||'Pilote inconnu')}</td><td>${a.best==null?'—':fmt(a.best)}</td><td>${a.consistency==null?'Indisponible':`+${(a.consistency/1000).toFixed(3)} s`}</td><td>${a.consistency==null?'—':a.sample}</td></tr>`);
  const lapRows=a.laps.map((lap,i)=>{
    const cuts=Number(lap.cuts||0),valid=Number.isFinite(Number(lap.time))&&Number(lap.time)>0&&Number(lap.time)<600000;
    const status=!valid?'Temps indisponible':cuts>0?`Coupé (${cuts})`:'Sans coupe enregistrée';
    const sectors=(Array.isArray(lap.sectors)?lap.sectors:[]).map((v,j)=>`S${j+1} ${v!=null&&Number.isFinite(Number(v))&&Number(v)>0&&Number(v)<=Number(lap.time)?fmt(Number(v)):'—'}`).join(' · ')||'Indisponibles';
    return `<tr><td>${a.complete?i+1:'—'}</td><td>${valid?fmt(Number(lap.time)):'—'}</td><td>${esc(sectors)}</td><td>${esc(status)}</td></tr>`;
  });
  const chartsHtml=buildRaceLapCharts(session,selected,a,comparison);
  return `<h2>Analyse après-course</h2><p class="note">Données de la session sélectionnée, sans incidence sur les points ni les décisions de commission.</p>`
    +`<div class="controls"><label>Pilote <select aria-label="Pilote à analyser" onchange="analysisDriverId=this.value;render()">${options}</select></label></div>`
    +`<p><b>${esc(selected.name||'Pilote inconnu')}</b> · ${count} tour(s) enregistré(s)${Number.isInteger(selected.laps)?` sur ${selected.laps} annoncé(s) au résultat`:''}.</p>`
    +(!a.complete?'<p class="note">Historique incomplet ou ordre non vérifiable : les numéros de tour et la régularité ne sont pas déduits. Réimporte la session si la source contient davantage de données.</p>':'')
    +`<p><b>Meilleur tour sans coupe enregistrée :</b> ${a.best==null?'Indisponible':fmt(a.best)}<br><b>Meilleurs secteurs sans coupe enregistrée :</b> ${esc(bestSectors)}<br><b>Écart de régularité :</b> ${esc(consistency)}</p>`
    +`<p class="note">Régularité : sur un historique complet et ordonné, on retire le premier tour, les tours coupés ou invalides et ceux à plus de 21 secondes du meilleur tour restant ; on calcule ensuite l’écart moyen au meilleur, sans compter les tours égaux à ce meilleur. Un minimum de deux tours retenus est nécessaire. Un tour lent n’est pas forcément un arrêt aux stands. Ce calcul descriptif peut différer du score Global.</p>`
    +chartsHtml
    +`<h3>Comparaison de régularité</h3>${table(['Pilote','Meilleur tour propre','Écart moyen','Tours retenus'],comparisonRows)}`
    +`<h3>Tour par tour</h3>${lapRows.length?table(['Tour','Temps','Secteurs','Statut'],lapRows):'<p class="note">Aucun tour disponible dans cette session.</p>'}`;
}

// ---------- Pages Manches / Pilotes ----------
function manche(){
  if(backendMulti&&!eventContext)return hub();
  const rs=rounds();
  if(round>=rs.length)round=0;
  const r=rs[round];
  if(!r)return `${head('résultats','Les manches','')}<p class="note">Aucune manche importée.</p>`;
  if(sessionIndex<0||sessionIndex>=r.sessions.length)sessionIndex=0;
  const s=r.sessions[sessionIndex];
  if(!s)return `${head('résultats','Les manches','')}<p class="note">Aucune session disponible pour cette manche.</p>`;

  const rows=sortSession(s);
  const ptsMap=typeof sessionPoints==='function'?sessionPoints(s):new Map();
  const flHolder=s.type==='RACE'?raceFastestLapHolder(s):null;
  const winner=s.type==='RACE'?rows.find(x=>!x._dq&&!x.comDNF&&!x.comDNS&&Number.isFinite(x._t)&&x._t<1e17):null;
  function penaltyLabel(x){
    const tags=[];
    if(x.comDQ||x.disqualified)tags.push('DQ');
    else if(x.comDNS)tags.push('DNS');
    else if(x.comDNF)tags.push('DNF');
    if(Number.isFinite(x.comTimeAdd)&&x.comTimeAdd!==0){
      const sec=x.comTimeAdd/1000;
      const value=Number.isInteger(sec)?Math.abs(sec).toFixed(0):Math.abs(sec).toFixed(1);
      tags.push((sec>0?'+':sec<0?'-':'')+value+'s');
    }
    if(x.comWarning)tags.push('Aver.');
    return tags.join(', ');
  }
  function penaltyCell(x){
    const label=penaltyLabel(x);
    return `<td class="${label?'penalty':'muted'}">${label?esc(label):'—'}</td>`;
  }
  function pointsCell(x){
    const pts=ptsMap.get(x.id)||0;
    return pts>0?`<td><b>${pts}</b></td>`:'<td class="muted">0</td>';
  }
  function gapTo(a,b){
    if(!a||!b||a._dq||b._dq||a.comDNF||a.comDNS||b.comDNF||b.comDNS)return '—';
    if(!Number.isFinite(a._t)||!Number.isFinite(b._t)||a._t>=1e17||b._t>=1e17)return '—';
    if(a.laps!==b.laps)return a.laps<b.laps?`+${b.laps-a.laps} t`:'—';
    const delta=(a._t-b._t)/1000;
    return delta>0?'+'+delta.toFixed(3)+' s':'—';
  }

  const resultrows=s.type==='QUALIFY'
    ?rows.map((x,i)=>`<tr><td class="pos">${String(i+1).padStart(2,'0')}</td><td>${driverFlag(x.id)}<b>${esc(x.name)}</b></td><td>${esc(x.team)||'—'}</td><td>${x.laps??'—'}</td><td>${fmt(x._adjustedBest??x.best)}</td>${penaltyCell(x)}${pointsCell(x)}</tr>`)
    :rows.map((x,i)=>`<tr><td class="pos">${String(i+1).padStart(2,'0')}</td><td>${driverFlag(x.id)}<b>${esc(x.name)}</b></td><td>${esc(x.team)||'—'}</td><td>${x.grid??'—'}</td><td>${x.laps??'—'}</td><td>${fmt(x.best)}${flHolder&&flHolder.id===x.id&&flHolder.pts>0?` <span class="tag" title="Meilleur tour en course : +${flHolder.pts} pt au championnat (barème de l'événement)">+${flHolder.pts} meilleur tour</span>`:''}</td>${penaltyCell(x)}<td>${i===0&&winner?'Tête':gapTo(x,winner)}</td><td>${i===0?'—':gapTo(x,rows[i-1])}</td>${pointsCell(x)}</tr>`);

  function raceClock(ts,start){
    if(typeof ts!=='number'||typeof start!=='number')return '—';
    const sec=Math.max(0,ts-start),h=Math.floor(sec/3600),m=Math.floor((sec%3600)/60),s=Math.floor(sec%60),ms=Math.floor((sec%1)*10);
    return (h?String(h).padStart(2,'0')+':':'')+String(m).padStart(2,'0')+':'+String(s).padStart(2,'0');
  }
  const eventrows=(s.events||[]).filter(e=>e.a&&e.b).map((e,i)=>`<tr><td>${i+1}</td><td><b>${esc(e.a)}</b></td><td>${esc(e.b)}</td><td>${typeof e.speed==='number'?e.speed.toFixed(1)+' km/h':'—'}</td><td>${raceClock(e.timestamp,s.raceStart)}</td></tr>`);
  const headers=s.type==='QUALIFY'
    ?['Pos.','Pilote','Équipe','Tours','Meilleur tour','Pénal.','Pts']
    :['Pos.','Pilote','Équipe','Grille','Tours','Meilleur tour','Pénal.','Écart / tête','Écart / préc.','Pts'];
  // Podium mis en avant : les 3 premiers classés (hors DQ / DNF / DNS) de la session.
  const classified=x=>!x._dq&&!x.comDNF&&!x.comDNS&&Number.isFinite(x._t)&&x._t<1e17;
  const podiumDrivers=s.type==='QUALIFY'
    ?rows.filter(x=>Number.isFinite(x._adjustedBest??x.best)&&(x._adjustedBest??x.best)<1e17).slice(0,3)
    :rows.filter(classified).slice(0,3);
  const raceTotal=ms=>ms>=3600000?raceClock(ms,0):fmt(ms);
  const podiumHtml=podiumDrivers.length?`<div class="ev-podium" aria-label="Podium">${podiumDrivers.map((x,i)=>{
    const p=i+1,lead=podiumDrivers[0];
    const pts=ptsMap.get(x.id)||0;
    const fl=flHolder&&flHolder.id===x.id&&flHolder.pts>0;
    const time=s.type==='QUALIFY'
      ?`Meilleur tour <b>${fmt(x._adjustedBest??x.best)}</b>`
      :(p===1?`Temps de course <b>${raceTotal(x._t)}</b>`:`Écart au vainqueur <b>${gapTo(x,lead)}</b>`);
    return `<div class="ev-podium-card p${p}">${pts>0?`<span class="ev-podium-pts">+${pts} pt${pts>1?'s':''}</span>`:''}<div class="ev-podium-pos">${p}<small>${p===1?'er':'e'}</small></div><div class="ev-podium-name">${driverFlag(x.id)}<span>${esc(x.name)}</span></div><div class="ev-podium-team">${esc(x.team||'—')}${fl?` <span class="tag" title="Meilleur tour en course">meilleur tour</span>`:''}</div><div class="ev-podium-time">${time}</div></div>`;
  }).join('')}</div>`:'';
  const shareBtn=rows.length?`<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap"><h2>${esc(track(s.track)||r.track)} · ${s.type==='QUALIFY'?'Qualification':'Course'}</h2><button type="button" class="btn secondary small" onclick="downloadSessionPodiumCard()">📸 Fiche Résultat complet (Discord PNG)</button></div>`:`<h2>${esc(track(s.track)||r.track)} · ${s.type==='QUALIFY'?'Qualification':'Course'}</h2>`;
  return `${head('résultats','Les manches')}<div class="controls ev-result-controls"><select aria-label="Manche" onchange="round=+this.value;sessionIndex=0;eventtab='resultats';render()">${rs.map((x,i)=>`<option value="${i}" ${i===round?'selected':''}>Manche ${i+1} · ${esc(x.track)}</option>`).join('')}</select><select aria-label="Session" onchange="sessionIndex=+this.value;eventtab='resultats';render()">${r.sessions.map((x,i)=>`<option value="${i}" ${i===sessionIndex?'selected':''}>${x.type==='QUALIFY'?'Qualification':'Course '+r.sessions.slice(0,i+1).filter(y=>y.type==='RACE').length}${r.tracks&&r.tracks.length>1?' · '+esc(track(x.track)):''}</option>`).join('')}</select><span class="tag">${date(r.date)}</span></div>${tabs([['resultats','Résultats'],...(s.type==='RACE'?[['analyse','Analyse après-course'],['collisions','Collisions entre pilotes']]:[])],eventtab,'showevent')}<div class="panel">${s.type==='RACE'&&eventtab==='analyse'?renderRaceAnalysis(s):eventtab==='collisions'?`<h2>Incidents enregistrés</h2><p class="note">Événements bruts entre voitures en course, sans attribution de responsabilité.</p>${table(['#','Pilote','Autre pilote','Vitesse','Temps de course'],eventrows)}`:`${shareBtn}${podiumHtml}<p class="note">Classement officiel : meilleur tour pour les qualifications, ordre d'arrivée (avec pénalités Commission) pour les courses.</p>${table(headers,resultrows)}`}</div>`;
}

let __gdspLogoImgPromise=null;
function loadGdspLogoImage(){
  if(__gdspLogoImgPromise)return __gdspLogoImgPromise;
  if(typeof Image==='undefined')return Promise.resolve(null);
  __gdspLogoImgPromise=new Promise(resolve=>{
    try{
      const img=new Image();
      img.crossOrigin='anonymous';
      img.onload=()=>resolve(img);
      img.onerror=()=>{__gdspLogoImgPromise=null;resolve(null);};
      img.src='/assets/logo.png';
    }catch(_){resolve(null);}
  });
  return __gdspLogoImgPromise;
}

// Miniature du skin d'un pilote pour les fiches Discord PNG.
// Même priorité que les vignettes du site : miniature admin
// (driverPhotos), puis skin de l'engagé (carSheets / aperçu AH),
// puis visuel historique Lola T290. Chaîne vide = aucun visuel
// (la carte dessine alors un encadré à initiales).
function discordSkinSrc(d){
  if(!d)return '';
  try{const photo=typeof driverPhoto==='function'?driverPhoto(d.id):'';if(photo)return photo;}catch(_){}
  try{const skin=typeof driverSkin==='function'?driverSkin(d):'';if(skin)return skin;}catch(_){}
  try{
    const isLola=!eventContext||eventContext.slug===LEGACY_DEFAULT_SLUG||eventContext.slug===ACTIVE_LOLA_SLUG;
    if(isLola&&typeof livery==='function'){
      const liv=livery(d.name);
      if(liv&&liv[1])return `/assets/${liv[1]}.jpg?v=6`;
    }
  }catch(_){}
  return '';
}
function loadDiscordSkinImage(src){
  if(!src||typeof Image==='undefined')return Promise.resolve(null);
  return new Promise(resolve=>{
    let settled=false,timer=null;
    const finish=value=>{if(settled)return;settled=true;if(timer)clearTimeout(timer);resolve(value);};
    try{
      const img=new Image();
      img.crossOrigin='anonymous';
      img.onload=()=>finish(img);
      img.onerror=()=>finish(null);
      timer=setTimeout(()=>finish(null),4000);
      img.src=src;
    }catch(_){finish(null);}
  });
}
async function loadDiscordSkinImages(rows){
  const map=new Map();
  const srcs=[...new Set((rows||[]).map(row=>row&&row.skinSrc).filter(Boolean))];
  if(!srcs.length||typeof Image==='undefined')return map;
  await Promise.all(srcs.map(async src=>{map.set(src,await loadDiscordSkinImage(src));}));
  return map;
}

// Drapeau de nationalité (annuaire pilotes) pour les fiches Discord PNG :
// SVG local assets/flags/<code>.svg, chaîne vide si aucune nationalité saisie.
function discordFlagSrc(id){
  const code=typeof driverNationality==='function'?driverNationality(id):'';
  return code?`/assets/flags/${code.toLowerCase()}.svg`:'';
}
// Certains navigateurs (Safari) ne dessinent pas sur un canvas un SVG sans
// dimensions explicites : on lit le texte, on fixe width/height (viewBox) et
// on charge une data URL. En cas d'échec, chargement direct ; repli (null) à 4 s.
function loadDiscordFlagImage(src){
  if(!src||typeof Image==='undefined')return Promise.resolve(null);
  return new Promise(resolve=>{
    let settled=false;
    const finish=value=>{if(settled)return;settled=true;clearTimeout(timer);resolve(value);};
    const timer=setTimeout(()=>finish(null),4000);
    const load=url=>{
      try{
        const img=new Image();img.crossOrigin='anonymous';
        img.onload=()=>finish(img);
        img.onerror=()=>{if(url!==src)load(src);else finish(null);};
        img.src=url;
      }catch(_){finish(null);}
    };
    if(typeof fetch!=='function')return load(src);
    fetch(src,{cache:'force-cache'})
      .then(r=>r&&r.ok?r.text():Promise.reject(Error('HTTP')))
      .then(text=>{
        const svg=String(text||'');
        if(!/<svg[\s>]/i.test(svg))throw Error('svg');
        const vb=svg.match(/viewBox=["']\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i);
        const w=vb&&Number(vb[3])>0?Math.round(Number(vb[3])):36,h=vb&&Number(vb[4])>0?Math.round(Number(vb[4])):36;
        const sized=svg.replace(/<svg\b([^>]*)>/i,(m,attrs)=>(/\swidth=/i.test(attrs)&&/\sheight=/i.test(attrs))?m:`<svg${attrs} width="${w}" height="${h}">`);
        load('data:image/svg+xml;charset=utf-8,'+encodeURIComponent(sized));
      })
      .catch(()=>load(src));
  });
}
async function loadDiscordFlagImages(rows){
  const map=new Map();
  const srcs=[...new Set((rows||[]).map(row=>row&&row.flagSrc).filter(Boolean))];
  if(!srcs.length||typeof Image==='undefined')return map;
  await Promise.all(srcs.map(async src=>{map.set(src,await loadDiscordFlagImage(src));}));
  return map;
}
async function renderDiscordCardPng(card,options){
  const preview=!!(options&&options.preview);
  if(!card||!Array.isArray(card.rows)||!card.rows.length){if(!preview)alert('Aucun résultat disponible pour générer la carte.');return preview?'':undefined;}
  // Tailles des vignettes : réglage « Mise en page » (ou valeurs du formulaire pour l'aperçu).
  const pngLay=Object.assign({},(options&&options.layout?sanitizeLayoutSettings(options.layout):effectiveLayout()).png,(options&&options.png)||{});
  const podiumW=Math.max(80,Math.min(200,Number(pngLay.podiumThumbW)||150)),podiumH=Math.max(40,Math.min(90,Number(pngLay.podiumThumbH)||80)),tableW=Math.max(60,Math.min(160,Number(pngLay.tableThumbW)||100));
  const logoImg=await loadGdspLogoImage();
  const skinImages=card.skinColumn?await loadDiscordSkinImages(card.rows):new Map();
  // Drapeaux de nationalité : colonne réservée dès qu'un pilote en a un (alignement des noms).
  const flagImages=await loadDiscordFlagImages(card.rows);
  const flagColumn=card.rows.some(row=>row&&row.flagSrc);
  const canvas=document.createElement('canvas');
  const W=1280;
  const rowCount=card.rows.length;
  const rowH=rowCount>28?30:(rowCount>18?34:40);
  const tablePadV=16;
  const tableH=Math.max(438,rowCount*rowH+tablePadV);
  const H=Math.max(675,192+tableH+45);
  canvas.width=W;canvas.height=H;
  const ctx=canvas.getContext&&canvas.getContext('2d');
  if(!ctx){alert('Canvas 2D indisponible sur ce navigateur.');return;}
  const trunc=(str,max)=>{const s=String(str||'');return s.length>max?s.slice(0,max-1)+'…':s;};

  // Miniature du skin (remplace la colonne « Leader / écart au leader »
  // sur les fiches classement) : recadrage « cover » dans le bandeau du
  // tableau, « contain » (voiture entière, sans tronquer nez/queue) pour la
  // vignette du podium ; repli sur un encadré à initiales si l'image est
  // absente ou illisible. Les aperçus AssettoHosting sont des JPEG sur fond
  // blanc : la vignette est fondue dans le fond de la fiche (mode « multiply »,
  // l'équivalent de mix-blend-mode:multiply des vignettes du site), sans
  // rectangle blanc ni cadre autour de la voiture.
  const blendSupported=()=>{try{ctx.globalCompositeOperation='multiply';return ctx.globalCompositeOperation==='multiply';}catch(_){return false;}};
  const drawSkinThumb=(img,x,y,w,h,label,fit='cover')=>{
    const iw=img&&(img.naturalWidth||img.width),ih=img&&(img.naturalHeight||img.height);
    if(iw&&ih){
      let dw,dh,dx,dy;
      if(fit==='contain'){
        const pad=3,innerW=Math.max(1,w-pad*2),innerH=Math.max(1,h-pad*2);
        const scale=Math.min(innerW/iw,innerH/ih);
        dw=iw*scale;dh=ih*scale;dx=x+(w-dw)/2;dy=y+(h-dh)/2;
      }else{
        const scale=Math.max(w/iw,h/ih);dw=iw*scale;dh=ih*scale;
        dx=x-(dw-w)/2;dy=y-(dh-h)/2;
      }
      const canClip=typeof ctx.save==='function'&&typeof ctx.beginPath==='function'&&typeof ctx.rect==='function'&&typeof ctx.clip==='function'&&typeof ctx.restore==='function';
      if(canClip){ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();}
      const blend=blendSupported();
      try{ctx.drawImage(img,dx,dy,dw,dh);}catch(_){}
      if(blend)ctx.globalCompositeOperation='source-over';
      if(canClip){try{ctx.restore();}catch(_){}}
    }else{
      ctx.fillStyle='#e9e1cf';ctx.fillRect(x,y,w,h);
      ctx.strokeStyle='#ded3bd';ctx.lineWidth=1;ctx.strokeRect(x,y,w,h);
      const initials=String(label||'').trim().split(/[\s._-]+/).filter(Boolean).slice(0,2).map(part=>part[0].toUpperCase()).join('')||'—';
      ctx.font=`bold ${Math.max(10,Math.round(h*0.42))}px Arial, sans-serif`;
      ctx.fillStyle='#8a8f8a';ctx.textAlign='center';
      ctx.fillText(initials,x+w/2,y+h/2+Math.round(h*0.15));
      ctx.textAlign='left';
    }
  };

  // Drapeau carré (SVG Twemoji), léger filet pour se détacher du papier.
  const drawFlag=(img,x,y,size)=>{
    if(!img)return false;
    try{ctx.drawImage(img,x,y,size,size);}catch(_){return false;}
    try{ctx.strokeStyle='#cbbfa8';ctx.lineWidth=1;ctx.strokeRect(x+0.5,y+0.5,size-1,size-1);}catch(_){}
    return true;
  };

  // Fond papier GDSP + bandeau encre supérieur
  ctx.fillStyle='#f4ecd8';ctx.fillRect(0,0,W,H);
  ctx.fillStyle='#102a32';ctx.fillRect(0,0,W,132);
  ctx.fillStyle='#9c3021';ctx.fillRect(0,132,W,6);
  ctx.fillStyle='#cd9a42';ctx.fillRect(0,138,W,3);

  // Vrai logo blason GDSP à gauche (/assets/logo.png) avec repli vectoriel fidèle si indisponible
  if(logoImg&&(logoImg.naturalWidth||logoImg.width)){
    const lh=102;
    const lw=Math.round(lh*((logoImg.naturalWidth||138)/(logoImg.naturalHeight||161)));
    ctx.drawImage(logoImg,38,15,lw,lh);
  }else{
    ctx.fillStyle='#f4ecd8';ctx.fillRect(38,16,88,100);
    ctx.strokeStyle='#102a32';ctx.lineWidth=3;ctx.strokeRect(41,19,82,94);
    ctx.fillStyle='#102a32';ctx.fillRect(44,22,76,32);
    ctx.font='bold 22px Georgia, serif';ctx.fillStyle='#f4ecd8';ctx.fillText('GDSP',51,46);
    const cols=['#c92a22','#dd8b28','#efe4cb','#166968'];
    cols.forEach((col,i)=>{ctx.fillStyle=col;ctx.fillRect(44+i*19,56,19,54);});
  }
  const titleX=146;
  ctx.font='bold 12px Arial, sans-serif';ctx.fillStyle='#d59c43';
  ctx.fillText(trunc(card.eyebrow||'',58),titleX,44);
  ctx.font='bold 31px Impact, Arial Narrow, sans-serif';ctx.fillStyle='#ffffff';
  ctx.fillText(trunc(String(card.title||'Gentleman Drivers Project').toUpperCase(),52),titleX,82);
  ctx.font='14px Arial, sans-serif';ctx.fillStyle='#dcd2bc';
  ctx.fillText(trunc(card.subtitle||'',78),titleX,109);

  // Colonne gauche : Podium (P1, P2, P3) + encadré récapitulatif
  const podColors=['#cd9a42','#8b9396','#a5673f'];
  const podLabels=['1ER','2E','3E'];
  ctx.font='bold 14px Arial, sans-serif';ctx.fillStyle='#9c3021';
  ctx.fillText(card.podiumHeading||'PODIUM OFFICIEL',40,176);
  for(let i=0;i<3;i++){
    const row=card.rows[i];
    const y=192+i*112;
    ctx.fillStyle='#fbf7ec';ctx.fillRect(40,y,470,98);
    ctx.strokeStyle='#ded3bd';ctx.lineWidth=1.5;ctx.strokeRect(40,y,470,98);
    ctx.fillStyle=podColors[i];ctx.fillRect(40,y,10,98);
    ctx.font='bold 28px Impact, Arial Narrow, sans-serif';ctx.fillStyle=podColors[i];
    ctx.fillText(podLabels[i],62,y+44);
    if(row){
      const nameX=126+(flagColumn?32:0),podiumX=494-podiumW;
      if(row.flagSrc)drawFlag(flagImages.get(row.flagSrc)||null,126,y+20,26);
      // Place laissée au texte : bord droit fixe (494), largeur de vignette réglable.
      const podTextW=card.skinColumn?podiumX-nameX:364;
      const nameChars=Math.max(10,Math.min(23,Math.floor(podTextW/11.7))),subChars=Math.max(12,Math.min(32,Math.floor(podTextW/6.6)));
      ctx.font='bold 21px Arial, sans-serif';ctx.fillStyle='#102a32';
      ctx.fillText(trunc(row.name,nameChars),nameX,y+38);
      ctx.font='13px Arial, sans-serif';ctx.fillStyle='#5c6863';
      ctx.fillText(trunc([row.country,row.sub].filter(Boolean).join(' · '),subChars),nameX,y+62);
      ctx.font='bold 14px Arial, sans-serif';ctx.fillStyle='#9c3021';
      // Fiches classement : plus de « Leader / écart au leader » au
      // podium non plus, seulement les points et la miniature du skin.
      const podStat=card.skinColumn?(row.right||'—'):[row.meta,row.right].filter(Boolean).join('  ·  ');
      ctx.fillText(trunc(podStat,36),nameX,y+84);
      // Grande vignette du podium (réglable, 150×80 par défaut), en « contain » : la voiture
      // entière reste visible (le « cover » tronquait nez et queue du skin).
      if(card.skinColumn)drawSkinThumb(skinImages.get(row.skinSrc)||null,podiumX,y+Math.round((98-podiumH)/2),podiumW,podiumH,row.name,'contain');
    }else{
      ctx.font='italic 16px Arial, sans-serif';ctx.fillStyle='#8a8f8a';
      ctx.fillText('—',126,y+52);
    }
  }

  // Encadré récapitulatif sous le podium (Meilleur tour / Infos classement / Infos Global)
  ctx.fillStyle='#102a32';ctx.fillRect(40,536,470,94);
  ctx.fillStyle='#cd9a42';ctx.fillRect(40,536,6,94);
  ctx.font='bold 12px Arial, sans-serif';ctx.fillStyle='#e8b35c';
  ctx.fillText(trunc(card.footerBoxTitle||'RÉCAPITULATIF',44),60,564);
  ctx.font='bold 20px Arial, sans-serif';ctx.fillStyle='#ffffff';
  ctx.fillText(trunc(card.footerBoxValue||'—',34),60,596);
  ctx.font='12px Arial, sans-serif';ctx.fillStyle='#cbbfa8';
  ctx.fillText(trunc(card.footerBoxSub||'gdsp.duckdns.org · Gentleman Drivers Project',54),60,618);

  // Colonne droite : Résultat complet (100 % des pilotes / équipes classés)
  const rightX=540,rightW=700;
  ctx.font='bold 14px Arial, sans-serif';ctx.fillStyle='#9c3021';
  ctx.fillText(trunc(`${card.tableHeading||'RÉSULTAT COMPLET'} (${rowCount})`,54),rightX,176);
  ctx.fillStyle='#fbf7ec';ctx.fillRect(rightX,192,rightW,tableH);
  ctx.strokeStyle='#ded3bd';ctx.lineWidth=1.5;ctx.strokeRect(rightX,192,rightW,tableH);

  const fontPos=rowH<=30?'bold 13px Impact, Arial Narrow, sans-serif':'bold 15px Impact, Arial Narrow, sans-serif';
  const fontName=rowH<=30?'bold 13px Arial, sans-serif':'bold 14px Arial, sans-serif';
  const fontMeta=rowH<=30?'12px Arial, sans-serif':'13px Arial, sans-serif';
  const fontRight=rowH<=30?'bold 12px Arial, sans-serif':'bold 13px Arial, sans-serif';

  card.rows.forEach((row,idx)=>{
    const ry=192+Math.round(tablePadV/2)+idx*rowH;
    if(idx%2===1){ctx.fillStyle='#f3ead6';ctx.fillRect(rightX+2,ry,rightW-4,rowH-1);}
    if(row.accent){ctx.fillStyle=row.accent;ctx.fillRect(rightX+2,ry,4,rowH-1);}
    const textY=ry+Math.round(rowH*0.66);
    ctx.font=fontPos;ctx.fillStyle=idx<3?'#9c3021':'#102a32';
    ctx.fillText(String(row.pos).padStart(2,'0'),rightX+16,textY);
    const flagSize=Math.min(22,rowH-8),nameX=rightX+54+(flagColumn?flagSize+6:0);
    if(row.flagSrc)drawFlag(flagImages.get(row.flagSrc)||null,rightX+54,ry+Math.round((rowH-flagSize)/2),flagSize);
    ctx.font=fontName;ctx.fillStyle='#102a32';
    ctx.fillText(trunc(row.name,26),nameX,textY);
    if(row.sub){
      ctx.font=fontMeta;ctx.fillStyle='#6d726c';
      ctx.fillText(trunc(row.sub,18),rightX+290,textY);
    }
    if(card.skinColumn){
      // La colonne « Leader / écart au leader » est remplacée par la
      // miniature du skin du pilote (encadré à initiales si absente).
      const thumbW=tableW,thumbH=Math.max(16,rowH-12),thumbX=rightX+562-thumbW;
      drawSkinThumb(skinImages.get(row.skinSrc)||null,thumbX,ry+Math.round((rowH-thumbH)/2),thumbW,thumbH,row.name);
    }else{
      ctx.font=fontMeta;ctx.fillStyle='#4a5450';
      ctx.fillText(trunc(row.meta||'',20),rightX+445,textY);
    }
    ctx.font=fontRight;ctx.fillStyle=row.rightMuted?'#7a827e':'#3b6341';
    ctx.textAlign='right';
    ctx.fillText(trunc(row.right||'—',16),rightX+rightW-18,textY);
    ctx.textAlign='left';
  });

  if(preview)return canvas.toDataURL?canvas.toDataURL('image/png'):'';
  const trigger=href=>{const a=document.createElement('a');a.href=href;a.download=card.filename||'gdsp-card.png';a.click();};
  if(canvas.toBlob){
    canvas.toBlob(blob=>{
      if(!blob){trigger(canvas.toDataURL('image/png'));return;}
      const url=URL.createObjectURL(blob);trigger(url);setTimeout(()=>URL.revokeObjectURL(url),2000);
    },'image/png');
  }else{
    trigger(canvas.toDataURL('image/png'));
  }
}

function buildSessionPodiumCardData(){
  const rs=rounds();
  const r=rs[round]||rs[0];
  if(!r)return null;
  const s=r.sessions[sessionIndex]||r.sessions[0];
  if(!s)return null;
  const rows=sortSession(s);
  if(!rows.length)return null;
  const ptsMap=typeof sessionPoints==='function'?sessionPoints(s):new Map();
  const isQual=s.type==='QUALIFY';
  const raceNumber=isQual?0:r.sessions.slice(0,r.sessions.indexOf(s)+1).filter(y=>y.type==='RACE').length||1;
  const sessionLabel=isQual?'QUALIFICATION':`COURSE ${raceNumber}`;
  const winner=!isQual?rows.find(x=>!x._dq&&!x.comDNF&&!x.comDNS&&Number.isFinite(x._t)&&x._t<1e17):null;
  let bestLapRow=null;
  rows.forEach(x=>{
    const b=isQual?(x._adjustedBest??x.best):x.best;
    if(Number.isFinite(b)&&b>0&&(!bestLapRow||b<bestLapRow.ms))bestLapRow={name:x.name||'Pilote',ms:b};
  });
  function rowGap(x,i){
    if(x._dq||x.comDQ||x.disqualified)return 'DQ';
    if(x.comDNS)return 'DNS';
    if(x.comDNF)return 'DNF';
    if(isQual)return fmt(x._adjustedBest??x.best);
    if(i===0&&winner)return 'Vainqueur';
    if(!winner||!Number.isFinite(x._t)||x._t>=1e17)return '—';
    if(x.laps!==winner.laps)return x.laps<winner.laps?`+${winner.laps-x.laps} t`:'—';
    const d=(x._t-winner._t)/1000;
    return d>0?`+${d.toFixed(3)} s`:'—';
  }
  const allRows=rows.map((x,i)=>{
    const pts=ptsMap.get(x.id)||0;
    const gap=rowGap(x,i);
    return {
      pos:i+1,
      flagSrc:discordFlagSrc(x.id),
      country:x.id?countryLabel(driverNationality(x.id)):'',
      name:String(x.name||'Pilote'),
      team:String(x.team||'Indépendant'),
      sub:String(x.team||'Indépendant'),
      gap,
      meta:gap,
      best:fmt(isQual?(x._adjustedBest??x.best):x.best),
      pts,
      right:pts>0?`${pts} pts`:'—',
      rightMuted:!(pts>0)
    };
  });
  const eventTitle=String(eventContext?.name||'Gentleman Drivers Project');
  const trackLabel=String(track(s.track)||r.track||'Circuit');
  const roundLabel=`MANCHE ${r.number||round+1} · ${sessionLabel}`;
  const dateStr=date(r.date);
  const fileSafe=(currentSlug||'gdsp')+'-m'+(r.number||round+1)+'-'+(isQual?'qualif':'c'+raceNumber)+'.png';
  const bestLap=bestLapRow?{name:bestLapRow.name,time:fmt(bestLapRow.ms)}:null;
  return {
    eventTitle,trackLabel,roundLabel,dateStr,isQual,
    top:allRows,
    rows:allRows,
    bestLap,
    eyebrow:roundLabel,
    title:eventTitle,
    subtitle:`${trackLabel}  ·  ${dateStr}`,
    podiumHeading:'PODIUM OFFICIEL',
    tableHeading:'RÉSULTAT COMPLET',
    footerBoxTitle:'MEILLEUR TOUR EN PISTE',
    footerBoxValue:bestLap?`${bestLap.name}  —  ${bestLap.time}`:'Indisponible',
    footerBoxSub:'gdsp.duckdns.org · Gentleman Drivers Project',
    filename:fileSafe.replace(/[^a-z0-9._-]+/gi,'-').toLowerCase()
  };
}

function downloadSessionPodiumCard(){
  const card=buildSessionPodiumCardData();
  if(!card){alert('Aucun résultat disponible pour générer la carte.');return;}
  return renderDiscordCardPng(card);
}

function buildRankingDiscordCardData(){
  const ds=calculate(),rs=rounds();
  if(!ds.length)return null;
  const eventTitle=String(eventContext?.name||'Gentleman Drivers Project');
  const tabKey=ranktab||'pilotes';
  const roundCountLabel=`${rs.length} manche${rs.length>1?'s':''} disputée${rs.length>1?'s':''}`;
  let rows=[],eyebrow='CLASSEMENT OFFICIEL',tableHeading='CLASSEMENT COMPLET',footerTitle='SITUATION DU CHAMPIONNAT',footerVal=roundCountLabel;
  if(tabKey==='equipes'){
    const teams=new Map();
    ds.forEach(d=>{
      const t=(d.team||'').trim();if(!t||/indépendant/i.test(t))return;
      const key=t.toLocaleLowerCase('fr');
      if(!teams.has(key))teams.set(key,{name:t,rounds:Array(rs.length).fill(0),pointsAdj:0,count:0});
      const team=teams.get(key);team.count++;team.pointsAdj+=(d.pointsAdj||0);
      for(let j=0;j<rs.length;j++)team.rounds[j]+=d.rounds[j];
    });
    const arr=[...teams.values()].map(t=>({...t,total:t.rounds.reduce((a,b)=>a+b,0)+t.pointsAdj,joker:jokerTotal(t.rounds)+t.pointsAdj})).sort((a,b)=>b.joker-a.joker||a.name.localeCompare(b.name));
    if(!arr.length)return null;
    // Une équipe n'a pas de skin unique : encadré à initiales à la
    // place de l'ancienne colonne « Leader / écart au leader ».
    rows=arr.map((t,i)=>({
      pos:i+1,
      name:t.name,
      sub:`${t.count} pilote${t.count>1?'s':''}`,
      skinSrc:'',
      pts:t.joker,
      right:`${t.joker} pts`,
      rightMuted:!(t.joker>0)
    }));
    eyebrow='CLASSEMENT ÉQUIPES';
    tableHeading='CLASSEMENT ÉQUIPES COMPLET';
    footerVal=`${arr.length} équipe${arr.length>1?'s':''} · ${roundCountLabel}`;
  }else if(tabKey==='merite'){
    const arr=ds.slice().sort((a,b)=>b.meritTotal-a.meritTotal||a.name.localeCompare(b.name));
    rows=arr.map((d,i)=>({
      pos:i+1,
      flagSrc:discordFlagSrc(d.id),
      country:countryLabel(driverNationality(d.id)),
      name:d.name,
      sub:String(d.team||'Indépendant'),
      skinSrc:discordSkinSrc(d),
      pts:d.meritTotal,
      right:`${d.meritTotal} pts`,
      rightMuted:!(d.meritTotal>0)
    }));
    eyebrow='TROPHÉE DU MÉRITE';
    tableHeading='CLASSEMENT MÉRITE COMPLET';
    footerVal=`${arr.length} pilote${arr.length>1?'s':''} · ${roundCountLabel}`;
  }else{
    const isJoker=tabKey==='joker';
    const valKey=isJoker?'joker':'total';
    const arr=ds.slice().sort((a,b)=>b[valKey]-a[valKey]||a.name.localeCompare(b.name));
    rows=arr.map((d,i)=>{
      const val=d[valKey];
      return {
        pos:i+1,
        flagSrc:discordFlagSrc(d.id),
        country:countryLabel(driverNationality(d.id)),
        name:d.name,
        sub:String(d.team||'Indépendant'),
        skinSrc:discordSkinSrc(d),
        pts:val,
        right:`${val} pts`,
        rightMuted:!(val>0)
      };
    });
    eyebrow=isJoker?`CLASSEMENT ${jokerTabLabel().toUpperCase()}`:'CLASSEMENT GÉNÉRAL PILOTES';
    tableHeading=isJoker?'CLASSEMENT JOKER COMPLET':'CLASSEMENT GÉNÉRAL COMPLET';
    footerVal=`${arr.length} pilote${arr.length>1?'s':''} · ${roundCountLabel}`;
  }
  const fileSafe=((currentSlug||'gdsp')+'-classement-'+tabKey+'.png').replace(/[^a-z0-9._-]+/gi,'-').toLowerCase();
  return {
    eventTitle,tabKey,rows,
    skinColumn:true,
    eyebrow,
    title:eventTitle,
    subtitle:`${eyebrow}  ·  ${roundCountLabel}`,
    podiumHeading:tabKey==='equipes'?'PODIUM ÉQUIPES':'PODIUM DU CHAMPIONNAT',
    tableHeading,
    footerBoxTitle:footerTitle,
    footerBoxValue:footerVal,
    footerBoxSub:'gdsp.duckdns.org · Gentleman Drivers Project',
    filename:fileSafe
  };
}

function downloadRankingDiscordCard(){
  const card=buildRankingDiscordCardData();
  if(!card){alert('Aucun classement disponible pour générer la carte.');return;}
  return renderDiscordCardPng(card);
}

function buildGlobalDiscordCardData(){
  const ratings=globalPerformanceRatings();
  if(!ratings.length)return null;
  const lvlNames={1:'Niv. 1 · Élite',2:'Niv. 2 · Confirmé',3:'Niv. 3 · Intermédiaire',4:'Niv. 4 · Débutant'};
  const lvlColors={1:'#d7a347',2:'#9c3021',3:'#3b6341',4:'#6d726c'};
  const tierCounts={1:0,2:0,3:0,4:0};
  const rows=ratings.map((d,i)=>{
    tierCounts[d.level]=(tierCounts[d.level]||0)+1;
    const det=d.details||{};
    return {
      pos:i+1,
      flagSrc:discordFlagSrc(d.id),
      country:countryLabel(driverNationality(d.id)),
      name:String(d.name||'Pilote'),
      level:d.level,
      sub:lvlNames[d.level]||'Niv. 4',
      meta:`${d.count} c. · R${Math.round(det.regularite||0)} P${Math.round(det.proprete||0)} V${Math.round(det.vitesse||0)}`,
      score:Math.round(d.score),
      right:`${d.score.toFixed(0)} / 100`,
      rightMuted:false,
      accent:lvlColors[d.level]||'#6d726c'
    };
  });
  const dateLabel=new Date().toISOString().slice(0,10);
  return {
    rows,
    eyebrow:'CLASSEMENT GLOBAL INTER-ÉVÉNEMENTS',
    title:'CLASSEMENT GLOBAL GDSP',
    subtitle:`40 dernières courses disputées (3 jokers dès 40)  ·  ${ratings.length} pilote${ratings.length>1?'s':''} classé${ratings.length>1?'s':''}`,
    podiumHeading:'TOP 3 GLOBAL GDSP',
    tableHeading:'CLASSEMENT GLOBAL COMPLET',
    footerBoxTitle:'RÉPARTITION DES NIVEAUX',
    footerBoxValue:`N1: ${tierCounts[1]}  ·  N2: ${tierCounts[2]}  ·  N3: ${tierCounts[3]}  ·  N4: ${tierCounts[4]}`,
    footerBoxSub:'gdsp.duckdns.org · Gentleman Drivers Project',
    filename:`gdsp-global-${dateLabel}.png`
  };
}

function downloadGlobalDiscordCard(){
  const card=buildGlobalDiscordCardData();
  if(!card){alert('Aucun pilote classé dans le Global pour générer la carte.');return;}
  return renderDiscordCardPng(card);
}

// Performance ratings (par week-end : Régularité iRacing, Propreté Option 3, Vitesse Q+R, Résultats v45)
function performanceRatings(){
  const pilots=new Map();
  const pct=(arr,id,key,lower=true)=>{
    const eligible=arr.filter(x=>Number.isFinite(x[key])),item=eligible.find(x=>x.id===id);
    if(!item||eligible.length<2)return null;
    const better=eligible.filter(x=>lower?x[key]<item[key]:x[key]>item[key]).length,
          equal=eligible.filter(x=>x[key]===item[key]).length;
    return 100*(1-(better+(equal-1)/2)/(eligible.length-1));
  };
  const pctFoul=(arr,id,key)=>{
    const eligible=arr.filter(x=>Number.isFinite(x[key])),item=eligible.find(x=>x.id===id);
    if(!item)return null;
    if(item[key]<=0)return 100;
    if(eligible.length<2)return null;
    const better=eligible.filter(x=>x[key]<item[key]).length,
          equal=eligible.filter(x=>x[key]===item[key]).length;
    return 100*(1-(better+(equal-1)/2)/(eligible.length-1));
  };
  const cfg=pointsConfig();
  const minPct=typeof cfg.minPercentDistance==='number'?cfg.minPercentDistance:0.75;
  const evRounds=groupSessionsByDate(sessions);
  evRounds.forEach((rd,rIdx)=>{
    const raceSessions=[];
    rd.sessions.forEach((s,sIdx)=>{if(s&&s.type==='RACE')raceSessions.push({s,sIdx});});
    if(!raceSessions.length)return;
    const bestMap=weekendBestLaps(rd,rIdx,penMap);
    const pilotAgg=new Map();
    for(const {s,sIdx} of raceSessions){
      const sorted=sortSessionForPerf(s,rIdx,sIdx,penMap,minPct);
      const N=sorted.length;
      const lapsById={};
      (s.laps||[]).forEach(l=>{if(!l||!l.id)return;if(!lapsById[l.id])lapsById[l.id]=[];lapsById[l.id].push(l);});
      const foulScores=raceFoulScores({...s,results:sorted});
      sorted.forEach((r,idx)=>{
        if(!r||!r.id)return;
        const myLaps=(lapsById[r.id]||[]).filter(l=>Number.isFinite(l.time)&&l.time>0&&l.time<600000);
        const consistency=raceConsistencyMs(myLaps);
        const isOut=!!(r._dq||r.comDQ||r.comDNS||r.disqualified||r.comDNF);
        const resScore=scoreResultsV45(N,idx+1,isOut);
        const fouls=foulScores.get(r.id)??0;
        if(!pilotAgg.has(r.id))pilotAgg.set(r.id,{id:r.id,n:0,consS:0,consN:0,foulS:0,foulN:0,resS:0,resN:0});
        const p=pilotAgg.get(r.id);
        p.n++;
        if(consistency!=null){p.consS+=consistency;p.consN++;}
        p.foulS+=fouls;p.foulN++;
        p.resS+=resScore;p.resN++;
      });
    }
    const entries=[];
    for(const [id,p] of pilotAgg){
      const b=bestMap.get(id);
      entries.push({
        id,
        raceCount:p.n,
        regularity:p.consN?p.consS/p.consN:null,
        foul:p.foulN?p.foulS/p.foulN:0,
        best:b?b.best:null,
        bestSession:b?b.bestSession:null,
        resScore:p.resN?p.resS/p.resN:0
      });
    }
    for(const e of entries){
      const v={
        regularite:pct(entries,e.id,'regularity',true),
        proprete:pctFoul(entries,e.id,'foul'),
        vitesse:pct(entries,e.id,'best',true),
        resultats:e.resScore
      };
      if(v.regularite===null&&v.vitesse===null&&v.proprete===null)continue;
      for(const k in v)if(v[k]===null)v[k]=50;
      if(!pilots.has(e.id))pilots.set(e.id,{items:[],races:0});
      const rec=pilots.get(e.id);
      rec.items.push(v);
      rec.races+=(e.raceCount||1);
    }
  });
  const out=[];
  for(const [id,rec] of pilots){
    const items=rec.items;
    if(rec.races<2&&items.length<2)continue;
    const average=key=>items.reduce((a,x)=>a+x[key],0)/items.length;
    const details={regularite:average('regularite'),proprete:average('proprete'),vitesse:average('vitesse'),resultats:average('resultats')};
    const score=Object.values(details).reduce((a,b)=>a+b,0)/4;
    out.push({id,score,details,count:rec.races});
  }
  out.sort((a,b)=>b.score-a.score);
  for(let i=0;i<out.length;i++){const rank=out.findIndex(x=>Math.abs(x.score-out[i].score)<1e-9);out[i].level=4-Math.min(3,Math.floor(rank*4/out.length));}
  return out;
}
function ratingCard(id){
  let ratings=performanceRatings(),r=ratings.find(x=>x.id===id);
  if(!r)return `<div class="panel drv-rating-card"><div class="eyebrow">Évaluation de performance ${gdspTip(PROFILE_TIPS.scoreEvent,'gdsp-tip-left')}</div><h2>Niveau à déterminer</h2><p class="note">Au moins deux courses exploitables sont nécessaires pour établir les quatre jauges de performance.</p></div>`;
  let labels={regularite:'Régularité',proprete:'Propreté',vitesse:'Vitesse au tour',resultats:'Résultats'},
      tips={regularite:PROFILE_TIPS.regularite,proprete:PROFILE_TIPS.proprete,vitesse:PROFILE_TIPS.vitesse,resultats:PROFILE_TIPS.resultats},
      bars=Object.entries(r.details).map(([k,v])=>{
        const cls=v>=70?'g-hi':v>=45?'g-mid':'g-lo';
        const w=Math.max(2,Math.min(100,v)).toFixed(1);
        return `<div class="drv-gauge"><div class="drv-gauge-top"><span><b>${labels[k]}</b>${tips[k]?gdspTip(tips[k],'gdsp-tip-left'):''}</span><span class="drv-gauge-val">${v.toFixed(0)} <small>/ 100</small></span></div><div class="drv-bar"><span class="drv-bar-mid" title="Repère 50 / 100"></span><i class="${cls}" style="width:${w}%"></i></div></div>`;
      }).join('');
  return `<div class="panel drv-rating-card"><div class="drv-rating-head"><div><div class="eyebrow">Évaluation de performance · provisoire</div><h2>Niveau ${r.level} <span style="font-family:Arial;font-size:13px;color:#6d726c">/ 4</span> ${gdspTip(PROFILE_TIPS.scoreEvent,'gdsp-tip-left')}</h2><p class="note" style="margin:4px 0 0">${r.count} course(s) exploitables · ${ratings.length} pilotes évalués</p></div><div class="drv-score-badge"><strong>${r.score.toFixed(1)}</strong><span>Score / 100</span></div></div>${bars}<div class="drv-gauge-legend"><span><i class="dot dot-hi"></i>≥ 70 Point fort</span><span><i class="dot dot-mid"></i>45–69 Solide</span><span><i class="dot dot-lo"></i>&lt; 45 À travailler</span><span>┆ Repère 50</span></div></div>`;
}
function plotHistory(metrics,mode){if(!metrics.length)return '<p class="note">Aucune course disponible.</p>';let w=700,h=190,left=42,right=20,top=16,bottom=42,vals=metrics.map(m=>mode==='position'?m.position:m.collisions),max=Math.max(mode==='position'?5:1,...vals),x=i=>left+(metrics.length===1?(w-left-right)/2:i*(w-left-right)/(metrics.length-1)),y=v=>mode==='position'?top+(v-1)*(h-top-bottom)/Math.max(max-1,1):top+(max-v)*(h-top-bottom)/max;let line=vals.map((v,i)=>`${x(i)},${y(v)}`).join(' '),ticks=[1,Math.ceil(max/2),max].filter((v,i,a)=>a.indexOf(v)===i);let grid=ticks.map(t=>`<line x1="${left}" y1="${y(t)}" x2="${w-right}" y2="${y(t)}" stroke="#d8cdbb"/><text x="${left-8}" y="${y(t)+4}" text-anchor="end" font-size="11" fill="#69756e">${t}</text>`).join('');let points=vals.map((v,i)=>`<circle cx="${x(i)}" cy="${y(v)}" r="5" fill="#9c3021"><title>${esc(track(metrics[i].race.track))} — ${date(metrics[i].race.date)} : ${v}</title></circle><text x="${x(i)}" y="${h-17}" text-anchor="middle" font-size="10" fill="#69756e">C${i+1}</text>`).join('');return `<svg viewBox="0 0 ${w} ${h}" role="img" style="width:100%;height:auto;display:block">${grid}<polyline fill="none" stroke="#a83729" stroke-width="2.5" points="${line}"/>${points}</svg><p class="note">${metrics.map((m,i)=>`C${i+1} : ${esc(track(m.race.track))} · ${date(m.race.date)}`).join(' &nbsp; / &nbsp; ')}</p>`}
function drivers(){
  if(backendMulti&&!eventContext)return hub();
  let ds=eventDrivers();
  if(driverId){
    let d=ds.find(x=>x.id===driverId);if(!d){driverId='';return drivers()}
    const evRounds=groupSessionsByDate(sessions).map(rd=>({...rd,penMap}));
    let races=sessions.filter(s=>s.type==='RACE'&&s.results.some(x=>x.id===driverId));
    let metrics=races.map(s=>{
      const [rIdx,sIdx]=findSessionIdx(s);
      const sorted=sortSessionForPerf(s,rIdx,sIdx,penMap);
      let index=sorted.findIndex(x=>x.id===driverId),r=sorted[index]||s.results.find(x=>x.id===driverId);
      if(index<0)index=s.results.findIndex(x=>x.id===driverId);
      let name=(r.name||'').trim().toLowerCase();
      let collisions=(s.events||[]).filter(e=>[e.a,e.b].some(x=>String(x||'').trim().toLowerCase()===name)).length;
      return {race:s,result:r,position:index+1,delta:typeof r.grid==='number'&&r.grid>0?r.grid-(index+1):null,collisions};
    });
    let known=metrics.filter(x=>x.delta!==null),avgDelta=known.length?known.reduce((n,x)=>n+x.delta,0)/known.length:null,avgColl=metrics.length?metrics.reduce((n,x)=>n+x.collisions,0)/metrics.length:null,avgPos=metrics.length?metrics.reduce((n,x)=>n+x.position,0)/metrics.length:null;
    let positives=[],weaknesses=[];
    if(known.length>=2){if(avgDelta>0.5)positives.push(`Progression moyenne de ${signed(avgDelta)} place(s) entre le départ et l'arrivée.`);else if(avgDelta<-.5)weaknesses.push(`Recul moyen de ${Math.abs(avgDelta).toFixed(1)} place(s) entre le départ et l'arrivée.`);else positives.push('Positions de départ globalement conservées en course.')}
    if(metrics.length>=2){if(avgColl<1)positives.push("Moins d'un événement de collision enregistré par course en moyenne.");else if(avgColl>=3)weaknesses.push("Plusieurs événements de collision enregistrés par course en moyenne.");if(avgPos<=5)positives.push('Position moyenne à l’arrivée dans les cinq premiers.')}
    let desc=arr=>arr.length?arr.map(x=>`<li>${esc(x)}</li>`).join(''):'<li>Pas assez de données.</li>';
    const isLolaProf=!eventContext||eventContext.slug===LEGACY_DEFAULT_SLUG||eventContext.slug===ACTIVE_LOLA_SLUG;
    const l=isLolaProf?livery(d.name):null;
    const initials=(d.name||'').trim().split(/[\s._-]+/).filter(Boolean).slice(0,2).map(w=>w[0].toUpperCase()).join('')||'—';
    const roundelHtml=l&&l[2]?`<div class="drv-roundel">${esc(l[2])}</div>`:`<div class="drv-roundel drv-roundel-txt">${esc(initials)}</div>`;
    let carVisual,carNumLabel,carFootLeft;
    if(!isLolaProf){
      const md=races[0]&&races[0].results.find(r=>r.id===driverId);
      const modelName=md&&md.model?md.model:(eventContext&&eventContext.name?eventContext.name:'Modèle engagé');
      carVisual=`<div class="drv-car-placeholder">${esc(modelName)}</div>`;
      carNumLabel=md&&md.model?esc(md.model):'Engagé';
      carFootLeft=esc((eventContext&&eventContext.name)||'GDSP');
    }else{
      carVisual=l?`<img class="driver-car" src="/assets/${l[1]}.jpg?v=6" alt="Voiture${l[2]?' numéro '+esc(l[2]):''} de ${esc(d.name)}">`:'<div class="drv-car-placeholder">Visuel de voiture à ajouter</div>';
      carNumLabel=l&&l[2]?`N° ${esc(l[2])}`:'N° —';
      carFootLeft='Lola T290 · International Series';
    }
    const photo=driverPhoto(d.id)||driverSkin(d);if(photo)carVisual=`<img class="driver-car" src="${esc(photo)}" alt="Aperçu de la voiture de ${esc(d.name)}" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><div class="drv-car-placeholder" hidden>Aperçu de livrée indisponible</div>`;
    const rPerf=performanceRatings().find(x=>x.id===driverId);
    const lvlStamp=rPerf?`<span class="drv-lvl-stamp"><b>Niveau ${rPerf.level} / 4</b> · ${rPerf.score.toFixed(1)} / 100</span>`:`<span class="drv-lvl-stamp">Niveau à déterminer · ${races.length} course(s)</span>`;
    const heroEye=backendMulti&&eventContext&&eventContext.name?`${(eventContext.kind||'').toUpperCase()} · ${eventContext.name}`:'GDSP · Fiche pilote engagé';
    const bestPosVal=races.length?Math.min(...metrics.map(m=>m.position)):null;
    const winsCount=metrics.filter(m=>m.position===1).length;
    const podiumsCount=metrics.filter(m=>m.position<=3).length;
    const roundsDisputed=evRounds.filter(rd=>(rd.sessions||[]).some(s=>s&&s.type==='RACE'&&(s.results||[]).some(r=>r&&r.id===driverId))).length;
    const totalColl=metrics.reduce((n,m)=>n+m.collisions,0);
    const deltaDisplay=avgDelta===null?'—':(avgDelta>0.05?'▲ '+signed(avgDelta):avgDelta<-0.05?'▼ '+signed(avgDelta):'= '+signed(avgDelta));
    const deltaCls=avgDelta===null?'':(avgDelta>0.05?'kpi-val-pos':avgDelta<-0.05?'kpi-val-neg':'');
    const quickOpts=ds.map(x=>{
      const xl=isLolaProf?livery(x.name):null;
      return `<option value="${esc(x.id)}" ${x.id===driverId?'selected':''}>${xl&&xl[2]?'#'+esc(xl[2])+' · ':''}${esc(x.name)}</option>`;
    }).join('');
    let rows=metrics.slice().sort((a,b)=>newestFirst(a.race.date,b.race.date)).map(m=>{
      const s=m.race,r=m.result;
      let times=(s.laps||[]).filter(x=>x.id===driverId&&x.time>0&&x.time<600000);
      const consMs=raceConsistencyMs(times);
      const posHtml=m.position<=3?`<span class="podium-pill p${m.position}">P${m.position}</span>`:`<span class="pos">P${m.position}</span>`;
      const deltaHtml=m.delta===null?'<span class="muted">—</span>':(m.delta>0?`<span class="delta-pill up">▲ +${m.delta}</span>`:m.delta<0?`<span class="delta-pill down">▼ ${m.delta}</span>`:'<span class="delta-pill eq">= 0</span>');
      const collHtml=m.collisions===0?'<span class="coll-zero">0</span>':(m.collisions>=3?`<span class="penalty">${m.collisions}</span>`:String(m.collisions));
      return `<tr><td class="hist-mono">${date(s.date)}</td><td><b>${esc(track(s.track))}</b></td><td class="hist-mono">${r.grid?'P'+r.grid:'—'}</td><td>${posHtml}</td><td>${deltaHtml}</td><td class="hist-mono">${collHtml}</td><td class="hist-mono">${fmt(r.best)}</td><td class="hist-mono"><b>${consMs!=null?'+'+(consMs/1000).toFixed(2)+' s':'—'}</b></td></tr>`;
    });
    const rythmeHtml=buildRythmeCard(driverId,evRounds,{showEvent:false})||'<div class="panel rythme-wrap"><div class="eyebrow">Analyse du rythme</div><h2>Race consistency &amp; meilleur tour week-end</h2><p class="note">Pas encore assez de tours chronométrés pour analyser la régularité sur cet événement.</p></div>';
    return `<div class="drv-topbar"><button class="btn secondary" onclick="driverId='';render()">← Tous les pilotes</button><div class="drv-quick-switch"><span class="label">Fiche pilote</span><select aria-label="Choisir un pilote" onchange="driverId=this.value;render()">${quickOpts}</select></div></div>`
      +`<div class="drv-hero"><div class="drv-hero-id"><div class="drv-hero-eyebrow">${esc(heroEye)}</div><div class="drv-id-main">${roundelHtml}<div><h1>${driverFlag(d.id)}${esc(d.name)}</h1><div class="drv-team-line">${[driverNationality(d.id)?countryLabel(driverNationality(d.id)):'',esc(d.team)||'Pilote indépendant'].filter(Boolean).join(' · ')}</div></div></div><div class="drv-hero-stamps">${lvlStamp}</div></div>`
      +`<div class="drv-hero-car"><div class="drv-car-head"><span class="label">Voiture engagée</span><span class="drv-car-num">${carNumLabel}</span></div><div class="drv-car-stage">${carVisual}</div><div class="drv-car-foot"><span>${carFootLeft}</span><span>Arrivée moy. ${gdspTip(PROFILE_TIPS.avgPos,'gdsp-tip-right')} <b>${avgPos!==null?'P'+avgPos.toFixed(1):'—'}</b></span></div></div></div>`
      +`<div class="drv-kpis">`
      +`<div class="drv-kpi"><span class="label">Courses enregistrées ${gdspTip(PROFILE_TIPS.courses,'gdsp-tip-left')}</span><strong>${races.length}</strong><span class="drv-kpi-sub">${roundsDisputed} manche(s) disputée(s)</span></div>`
      +`<div class="drv-kpi kpi-gold"><span class="label">Meilleur résultat brut ${gdspTip(PROFILE_TIPS.bestPos)}</span><strong class="${bestPosVal===1?'kpi-val-gold':''}">${bestPosVal!==null?'P'+bestPosVal:'—'}</strong><span class="drv-kpi-sub">${races.length?`${winsCount} victoire(s) · ${podiumsCount} podium(s)`:'Aucune course enregistrée'}</span></div>`
      +`<div class="drv-kpi kpi-green"><span class="label">Places gagnées / course ${gdspTip(PROFILE_TIPS.delta)}</span><strong class="${deltaCls}">${deltaDisplay}</strong><span class="drv-kpi-sub">Grille départ − position d’arrivée</span></div>`
      +`<div class="drv-kpi kpi-red"><span class="label">Collisions / course ${gdspTip(PROFILE_TIPS.collisions,'gdsp-tip-right')}</span><strong>${avgColl===null?'—':avgColl.toFixed(1)}</strong><span class="drv-kpi-sub">${totalColl} contact(s) serveur au total</span></div>`
      +`</div>`
      +`<div class="section-head"><div><div class="eyebrow">Quatre critères · un niveau</div><h2>Profil de performance &amp; rythme</h2></div></div>`
      +`<div class="drv-perf-grid">${ratingCard(driverId)}${rythmeHtml}</div>`
      +`<div class="section-head"><div><div class="eyebrow">Analyse</div><h2>Portrait du pilote</h2></div></div>`
      +`<div class="drv-portrait-grid"><div class="panel drv-portrait-card drv-portrait-pos"><div class="drv-portrait-head"><span class="drv-portrait-ico pos">✓</span><div><div class="eyebrow" style="color:#3b6341">Points forts</div><h3>Ce qui fonctionne en piste</h3></div></div><ul class="drv-portrait-list">${desc(positives)}</ul></div><div class="panel drv-portrait-card drv-portrait-axe"><div class="drv-portrait-head"><span class="drv-portrait-ico axe">↗</span><div><div class="eyebrow">Axes de progression</div><h3>Points de vigilance</h3></div></div><ul class="drv-portrait-list">${desc(weaknesses)}</ul></div></div>`
      +`<div class="section-head"><div><div class="eyebrow">Carnet de route</div><h2>Historique en course</h2></div><span class="muted">${races.length} départ(s)</span></div>`
      +`<div class="panel driver-hist-wrap">${table(['Date','Circuit','Départ','Arrivée',`Delta ${gdspTip(PROFILE_TIPS.delta)}`,`Collisions brutes ${gdspTip(PROFILE_TIPS.collisions)}`,'Meilleur tour',`Δ rythme ${gdspTip(PROFILE_TIPS.sigma,'gdsp-tip-right')}`],rows)}</div>`;
  }
  return `${head('pilotes','Les engagés','Pilotes présents dans cet événement.')}<div class="panel"><div class="eyebrow">Face à face</div><h2>Comparer deux pilotes</h2><div class="controls"><select onchange="compareA=this.value;render()"><option value="">Choisir un pilote</option>${ds.map(d=>`<option value="${d.id}" ${compareA===d.id?'selected':''}>${esc(d.name)}</option>`).join('')}</select><select onchange="compareB=this.value;render()"><option value="">Choisir un autre pilote</option>${ds.map(d=>`<option value="${d.id}" ${compareB===d.id?'selected':''}>${esc(d.name)}</option>`).join('')}</select></div>${comparison()}</div><div class="controls"><input id="search" placeholder="Rechercher un pilote..." oninput="filterDrivers(this.value)"></div>${driverGrid(ds)}`;
}
function driverGrid(ds){
  const standings=calculate().sort((a,b)=>b.total-a.total||a.name.localeCompare(b.name));
  const isLola=!eventContext||eventContext.slug===LEGACY_DEFAULT_SLUG||eventContext.slug===ACTIVE_LOLA_SLUG;
  return `<div class="pilot-grid" id="drivers">${ds.map(d=>{
    const l=isLola?livery(d.name):null;
    const image=driverPhoto(d.id)||driverSkin(d)||(l?`/assets/${l[1]}.jpg?v=6`:'');
    const rank=standings.findIndex(x=>x.id===d.id),standing=standings[rank];
    const initials=d.name.trim().split(/\s+/).slice(0,2).map(w=>w[0]).join('').toUpperCase();
    return `<article class="driver pilot-tile" data-name="${esc(d.name.toLowerCase())}" data-did="${esc(d.id)}">
      <div class="pilot-visual">${image?`<img loading="lazy" src="${esc(image)}" alt="Voiture de ${esc(d.name)}" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span class="pilot-initials" hidden>${esc(initials)}</span>`:`<span class="pilot-initials">${esc(initials)}</span>`}<span class="pilot-number">${l?esc(l[2]):'—'}</span><span class="pilot-series">${isLola?'LOLA T290':'GDSP'}</span></div>
      <div class="pilot-body"><h3>${driverFlag(d.id)}${esc(d.name)}</h3><div class="pilot-team">${esc(d.team)||'Pilote indépendant'}</div><div class="pilot-stats"><div><span>Championnat</span><strong>${rank>=0?'P'+(rank+1):'—'}</strong></div><div><span>Points</span><strong>${standing?esc(String(standing.total)):'—'}</strong></div></div><button type="button" aria-label="Voir la fiche de ${esc(d.name)}" onclick="driverId=this.closest('[data-did]').dataset.did;render()">Voir la fiche <span aria-hidden="true">↗</span></button></div></article>`;
  }).join('')}</div>`;
}
function comparison(){if(!compareA||!compareB)return '<p class="note">Sélectionnez deux pilotes.</p>';let list=calculate(),a=list.find(x=>x.id===compareA),b=list.find(x=>x.id===compareB);if(!a||!b)return '';function stats(x){let rr=sessions.filter(s=>s.type==='RACE').flatMap(s=>s.results.map((r,i)=>({r,i})).filter(y=>y.r.id===x.id));let valid=rr.filter(y=>typeof y.r.grid==='number'&&y.r.grid>0);let delta=valid.length?(valid.reduce((n,y)=>n+y.r.grid-(y.i+1),0)/valid.length).toFixed(1):'—';let collisions=sessions.filter(s=>s.type==='RACE').reduce((n,s)=>{let r=s.results.find(z=>z.id===x.id);if(!r)return n;let name=(r.name||'').trim().toLowerCase();return n+(s.events||[]).filter(e=>[e.a,e.b].some(v=>String(v||'').trim().toLowerCase()===name)).length},0);return {courses:rr.length,best:rr.length?Math.min(...rr.map(y=>y.i+1)):'—',avg:rr.length?(rr.reduce((n,y)=>n+y.i+1,0)/rr.length).toFixed(1):'—',delta,collisions:rr.length?(collisions/rr.length).toFixed(1):'—'}}let aa=stats(a),bb=stats(b);return table(['Indicateur',esc(a.name),esc(b.name)],[['Courses',aa.courses,bb.courses],['Meilleure position brute',aa.best,bb.best],['Position moyenne brute',aa.avg,bb.avg],['Delta moyen départ-arrivée',aa.delta,bb.delta],['Collisions brutes par course',aa.collisions,bb.collisions],['Points',a.total.toFixed?a.total.toFixed(0):a.total,b.total.toFixed?b.total.toFixed(0):b.total]].map(r=>`<tr>${r.map(x=>`<td>${x}</td>`).join('')}</tr>`))}
function filterDrivers(q){q=(q||'').toLowerCase();document.querySelectorAll('#drivers .driver').forEach(el=>{el.style.display=el.dataset.name.includes(q)?'':'none'})}

// ---------- Sauvegarde / admin ----------
function shaShort(input){let h=2166136261;for(let i=0;i<input.length;i++){h^=input.charCodeAt(i);h=Math.imul(h,16777619)}return ('00000000'+(h>>>0).toString(16)).slice(-8)+input.slice(0,4)}
function pseudonymizeGuid(guid){return shaShort(String(guid||''))}
function saveState(opts={}){
  const cached=events.find(e=>e.slug===currentSlug);
  if(cached)cached.data={...(cached.data||{}),sessions,penMap,manualDrivers,customCalendar};
  circuitsCache=null;circuitsError='';
  localStorage.setItem('gdsp_sessions',JSON.stringify(sessions));
  localStorage.setItem('gdsp_penalties',JSON.stringify(penMap));
  if(manualDrivers)localStorage.setItem('gdsp_drivers',JSON.stringify(manualDrivers));
  if(customCalendar)localStorage.setItem('gdsp_calendar',JSON.stringify(customCalendar));
  if(adminToken&&opts.remote!==false)saveRemote().catch(e=>console.warn('auto-save failed',e));
}
let adminLoginErrorMsg='';
async function adminLogin(){
  const u=(document.getElementById('adminuser')||{}).value||'gdspadmin';const p=document.getElementById('adminpass').value;
  adminLoginErrorMsg='';
  try{
    const r=await apiPost('/api/admin/login',{username:u,password:p});
    if(r.status===429){
      const retrySec=Math.max(1,Number(r.headers?.get?.('Retry-After'))||900);
      const mins=Math.ceil(retrySec/60);
      const j=await r.json().catch(()=>({}));
      adminLoginErrorMsg=`Protection anti brute-force active : trop de tentatives depuis cette adresse. Réessayez dans environ ${mins} minute${mins>1?'s':''} (${retrySec} s).`;
      const box=document.getElementById('admin-login-status');if(box){box.textContent=adminLoginErrorMsg;box.style.display='block';}
      alert(j.error?`${j.error} (attente : ~${mins} min)`:adminLoginErrorMsg);
      return;
    }
    if(r.status>=500){alert('Serveur de connexion temporairement indisponible. Réessayez dans quelques instants.');return}
    const j=await r.json();
    if(!r.ok||!j.authenticated){
      adminLoginErrorMsg=j.error||j.message||'Identifiant ou mot de passe incorrect.';
      const box=document.getElementById('admin-login-status');if(box){box.textContent=adminLoginErrorMsg;box.style.display='block';}
      alert(adminLoginErrorMsg);
      return;
    }
    adminToken=true;
    // Le cookie HttpOnly est géré par le navigateur ; aucun JWT stocké ici.
    localStorage.removeItem('gdsp_admin_token');

    adminAuth=true;
    adminUser=j.user||'Direction de course';
    if(backendError)await detectBackend();
    if(j.warning)alert('⚠ Connexion en mode secours :\n\n'+j.warning);
    try{
      if(backendMulti){
        const slugToLoad=currentSlug||(events.find(e=>e.kind==='championship')||events.find(e=>e.kind!=='archive')||events[0]||{}).slug;
        if(slugToLoad)await loadEvent(slugToLoad);
      }else await loadRemoteLegacy();
    }catch(e){}
    render()
  }catch(e){alert('Erreur de connexion : '+e.message)}
}
async function adminLogout(){
  try{
    const r=await apiPost('/api/admin/logout',{});
    if(!r.ok)throw Error('HTTP '+r.status);
    adminToken=null;adminAuth=false;adminUser='';render();
  }catch(e){alert('Déconnexion non confirmée. Réessaie avant de quitter ce poste.');}
}
async function doSaveRemote(){
  const el=document.getElementById('save-status');
  function say(txt,c){if(el){el.textContent=txt;el.style.color=c||'#586260'}console.log('[save]',txt)}
  say('Envoi en cours…');
  try{const j=await saveRemote();say('✓ Sauvegarde envoyée au serveur ('+new Date(j.updatedAt||Date.now()).toLocaleString('fr-FR')+').','#3b6341')}
  catch(e){say('✗ Échec : '+e.message,'#9c3021');console.error(e)}
}
async function saveRemote(){
  if(!adminToken)throw new Error('Non connecté administrateur.');
  // Minifier le payload : les données tour-par-tour (laps) représentent 90%+ de la taille.
  // Conserver les splits et les coordonnées monde nécessaires aux onglets du tracé.
  const minSessions=sessions.map(ss=>{
    const o={...ss};
    if(Array.isArray(o.laps)){
      o.laps=o.laps.map(l=>{
        const lp={id:l.id,time:l.time,cuts:l.cuts||0};
        if(Array.isArray(l.sectors))lp.sectors=l.sectors;
        if(l.timestamp!=null)lp.timestamp=l.timestamp;
        else if(l.Timestamp!=null)lp.timestamp=l.Timestamp;
        return lp;
      });
    }
    if(Array.isArray(o.events)){
      o.events=o.events.map(e=>{
        const ev={type:e.type||'COLLISION_WITH_CAR',aid:e.aid,bid:e.bid,speed:e.speed,a:e.a,b:e.b,timestamp:e.timestamp};
        if(contactPosition(e))ev.WorldPosition=contactPosition(e);
        if(e.RelPosition||e.relPos)ev.RelPosition=e.RelPosition||e.relPos;
        return ev;
      });
    }
    if(Array.isArray(o.results)){
      o.results=o.results.map(r=>{
        const rr={id:r.id,name:r.name,team:r.team||'',grid:r.grid,laps:r.laps,best:r.best,time:r.time};
        if(r.model)rr.model=r.model;
        if(r.skin)rr.skin=r.skin;
        if(r.disqualified)rr.disqualified=true;
        if(r.hasPenalty)rr.hasPenalty=true;
        if(r.penaltyTime)rr.penaltyTime=r.penaltyTime;
        if(r.lapPenalty)rr.lapPenalty=r.lapPenalty;
        return rr;
      });
    }
    return o;
  });
  const baseData=(eventContext&&eventContext.data&&typeof eventContext.data==='object')?eventContext.data:{};
  const payload={};
  if(baseData.ahServer)payload.ahServer=baseData.ahServer;
  if(baseData.ahUuid)payload.ahUuid=baseData.ahUuid;
  if(Array.isArray(baseData.ahEntrants))payload.ahEntrants=baseData.ahEntrants;
  if(baseData.ahEntrantsServer)payload.ahEntrantsServer=baseData.ahEntrantsServer;
  if(baseData.posterImage)payload.posterImage=baseData.posterImage;
  if(Array.isArray(baseData.galleryImages)&&baseData.galleryImages.length)payload.galleryImages=baseData.galleryImages;
  if(baseData.eventInfo&&typeof baseData.eventInfo==='object')payload.eventInfo=baseData.eventInfo;
  if(baseData.modSelection&&typeof baseData.modSelection==='object')payload.modSelection=baseData.modSelection;
  if(Array.isArray(baseData.eligibleCarModels))payload.eligibleCarModels=baseData.eligibleCarModels;
  if(baseData.participantRoles&&typeof baseData.participantRoles==='object'&&!Array.isArray(baseData.participantRoles))payload.participantRoles=baseData.participantRoles;
  if(baseData.driverPhotos)payload.driverPhotos=baseData.driverPhotos;
  if(baseData.sheetTranslations)payload.sheetTranslations=baseData.sheetTranslations;
  if(Array.isArray(baseData.carSheets)&&baseData.carSheets.length)payload.carSheets=baseData.carSheets;
  // Fiches circuit importées (Drive ou mod local) : sans cette ligne, chaque
  // sauvegarde de l'événement les effacerait.
  if(Array.isArray(baseData.circuitRounds)&&baseData.circuitRounds.length)payload.circuitRounds=baseData.circuitRounds;
  Object.assign(payload,{sessions:minSessions,penMap,manualDrivers,customCalendar});
  if(eventContext)eventContext.data=Object.assign({},baseData,payload);
  let path;
  if(backendMulti&&currentSlug)path='/api/events/'+encodeURIComponent(currentSlug)+'/data';
  else path='/api/save-championship';
  const r=await apiPost(path,payload);
  let j={};try{j=await r.json()}catch(e){}
  if(!r.ok)throw new Error(j.error||j.message||('HTTP '+r.status));
  return j;
}

// Import JSON (partagé entre import auto AH et import manuel JSON)
function sessionSlotKey(dateVal,typeVal){
  if(!dateVal)return '';
  const t=String(typeVal||'').toUpperCase();
  const d=new Date(dateVal);
  if(isFinite(d))return d.toISOString().slice(0,16)+'|'+t;
  return String(dateVal)+'|'+t;
}
function findExistingSessionIndex(dateVal,typeVal,trackVal){
  const t=String(typeVal||'').toUpperCase();
  const exact=sessions.findIndex(x=>x&&x.date===dateVal&&String(x.type||'').toUpperCase()===t);
  if(exact>=0)return exact;
  const targetKey=sessionSlotKey(dateVal,t);
  if(!targetKey)return -1;
  const normTrack=normalizeCircuitTrackName(trackVal||'');
  return sessions.findIndex(x=>{
    if(!x||sessionSlotKey(x.date,x.type)!==targetKey)return false;
    if(!normTrack||!x.track)return true;
    return normalizeCircuitTrackName(x.track)===normTrack;
  });
}
function importSessionJson(text,fileName,opts){
  opts=opts||{};
  let j;
  try{j=JSON.parse(text)}catch(e){if(!opts.silent)alert('Fichier JSON invalide : '+e.message);return false}
  try{
    function driverFrom(obj){const drv=obj.Driver||obj.driver||{};const guid=drv.Guid||obj.DriverGuid||obj.Guid||'';const name=clean(drv.Name||obj.DriverName||'').trim();return {id:pseudonymizeGuid(guid||name+'|'+(obj.CarId||obj.Model||Math.random())),name,team:clean(drv.Team||obj.Team||'')||'',skin:clean(obj.Skin||name||''),model:obj.Model||obj.CarModel}}
    function clean(v){return String(v||'').replace(/7656119\d{10}/g,m=>pseudonymizeGuid(m))}
    function toArr(x){
      if(Array.isArray(x))return x;
      if(x&&typeof x==='object'){const out=[];for(const k in x){if(x[k]&&typeof x[k]==='object')out.push(x[k])}return out}
      return [];
    }
    // Si le JSON est un export AH "Results" object imbriqué (Sessions.Events.Sessions.Results), extraire automatiquement
    if(!j.Type&&j.Results){j=j.Results}
    if(!j.Type){if(!opts.silent)alert('Ce fichier JSON ne semble pas être un résultat de session Assetto Corsa (champ Type/Date manquant). Utilise un fichier /results/download/*.json ou l\'export session AH.');return false}
    if(j.Type==='PRACTICE'){if(!opts.silent)alert('Les sessions PRACTICE ne sont pas importées.');return false}
    // Filtre "test"
    const serverName=String(j.ServerName||j.Name||''), trackName=String(j.TrackName||'');
    if(/\btest\b/i.test(serverName+' '+trackName)){if(!opts.silent)alert('Session ignorée (nom contient "test").');return false}
    if(!j.Date){if(!opts.silent)alert('Date manquante dans le JSON, session ignorée.');return false}

    const cars={};toArr(j.Cars).forEach(c=>{if(c&&c.CarId!=null)cars[c.CarId]=driverFrom(c)});
    const pickMeta=(obj)=>{
      const byCar=obj&&obj.CarId!=null?cars[obj.CarId]:null;
      const hasObjDriver=obj&&(obj.DriverGuid||obj.DriverName||obj.Driver);
      if(byCar&&(byCar.name||!hasObjDriver))return byCar;
      return hasObjDriver?driverFrom(obj):byCar;
    };
    const laps=toArr(j.Laps).map(l=>{
      if(!l)return null;
      const meta=pickMeta(l);
      if(!meta)return null;
      const time=Number(l.LapTime??l.time);
      if(!Number.isFinite(time)||time<=0)return null;
      const lp={id:meta.id,time,cuts:l.Cuts||0};
      const secs=(Array.isArray(l.Sectors)?l.Sectors:toArr(l.Sectors)).map(v=>{const n=Number(v);return v!=null&&Number.isFinite(n)&&n>0?n:null});
      if(secs.some(n=>n!==null))lp.sectors=secs;
      if(l.Timestamp!=null)lp.timestamp=l.Timestamp;
      return lp;
    }).filter(Boolean);
    const cleanBestById=new Map();
    for(const l of laps){
      if(l.cuts>0||!(l.time>0&&l.time<99999999))continue;
      const cur=cleanBestById.get(l.id);
      if(cur==null||l.time<cur)cleanBestById.set(l.id,l.time);
    }

    const results=toArr(j.Result).map(r=>{
      if(!r)return null;
      const meta=pickMeta(r)||driverFrom(r);
      if(meta.model==='dodge_monaco_police'||/broadcast/i.test(meta.name))return null;
      const rawBest=Number(r.BestLap);
      const lapBest=cleanBestById.get(meta.id);
      const best=(Number.isFinite(rawBest)&&rawBest>0&&rawBest<99999999)
        ?((lapBest!=null&&lapBest<rawBest)?lapBest:rawBest)
        :(lapBest??0);
      return {id:meta.id,name:meta.name,team:meta.team||'',skin:meta.skin||'',model:meta.model||'',grid:(typeof r.GridPosition==='number')?r.GridPosition:null,laps:r.NumLaps||0,best,time:r.TotalTime,disqualified:!!r.Disqualified,hasPenalty:!!r.HasPenalty,penaltyTime:r.PenaltyTime||0,lapPenalty:r.LapPenalty||0};
    }).filter(Boolean);
    if(!results.length){if(!opts.silent)alert('Aucun pilote dans ce fichier, session ignorée.');return false}

    const events=toArr(j.Events).filter(e=>e&&(e.Type||e.type)==='COLLISION_WITH_CAR').map(e=>{
      const a=cars[e.CarId]||(e.Driver?driverFrom({Driver:e.Driver,CarId:e.CarId}):null);
      const b=cars[e.OtherCarId]||(e.OtherDriver?driverFrom({Driver:e.OtherDriver,CarId:e.OtherCarId}):null);
      if(!a||!b)return null;
      const speed=Number.isFinite(Number(e.ImpactSpeed??e.speed))?Number(e.ImpactSpeed??e.speed):0;
      const ts=e.Timestamp??e.timestamp;
      const ev={type:'COLLISION_WITH_CAR',a:a.name,b:b.name,aid:a.id,bid:b.id,speed,timestamp:ts};
      const wp=contactPosition(e);
      if(wp)ev.WorldPosition=wp;
      if(e.RelPosition||e.relPos)ev.RelPosition=e.RelPosition||e.relPos;
      return ev;
    }).filter(Boolean);

    // Journal séparé des données sportives : garde aussi les contacts avec le
    // décor et ne modifie ni les classements ni les décisions de commission.
    const incidentEvents=toArr(j.Events).filter(e=>e&&['COLLISION_WITH_CAR','COLLISION_WITH_ENV'].includes(e.Type||e.type)).map(e=>{
      const type=e.Type||e.type;
      const a=cars[e.CarId]||(e.Driver?driverFrom({Driver:e.Driver,CarId:e.CarId}):null);
      if(!a)return null;
      const b=type==='COLLISION_WITH_CAR'?(cars[e.OtherCarId]||(e.OtherDriver?driverFrom({Driver:e.OtherDriver,CarId:e.OtherCarId}):null)):null;
      const speed=e.ImpactSpeed??e.speed;
      const row={type,aid:a.id,a:a.name,bid:b?.id||'',b:b?.name||'',
        speed:speed!=null&&Number.isFinite(Number(speed))?Number(speed):null,
        timestamp:e.Timestamp??e.timestamp??null};
      const pos=contactPosition(e);if(pos)row.WorldPosition=pos;
      if(typeof e.AfterSessionEnd==='boolean')row.afterSessionEnd=e.AfterSessionEnd;
      return row;
    }).filter(Boolean);

    let raceStart=null;
    if(j.Type==='RACE'){const c=[];laps.forEach(l=>{if(typeof l.timestamp==='number'&&typeof l.time==='number'&&l.time>40000&&l.time<600000)c.push(l.timestamp-l.time/1000)});if(c.length)raceStart=Math.min(...c)}

    const idx=findExistingSessionIndex(j.Date,j.Type,j.TrackName);
    const prev=idx>=0?sessions[idx]:null;
    let finalResults=results,finalLaps=laps,finalEvents=events;
    if(prev){
      const prevResById=new Map((prev.results||[]).map(r=>[r.id,r]));
      finalResults=results.map(r=>{
        const pr=prevResById.get(r.id),next={...r};
        // Un export incomplet ne doit pas faire disparaître le modèle déjà connu :
        // cela rendrait le filtre des voitures inefficace après une réimportation.
        if(!next.model&&pr?.model)next.model=pr.model;
        if(!(Number.isFinite(next.best)&&next.best>0&&next.best<99999999)&&pr&&Number.isFinite(pr.best)&&pr.best>0&&pr.best<99999999)next.best=pr.best;
        return next;
      });
      if(!finalLaps.length&&Array.isArray(prev.laps)&&prev.laps.length)finalLaps=prev.laps;
      else if(finalLaps.length&&!finalLaps.some(l=>Array.isArray(l.sectors)&&l.sectors.length)&&Array.isArray(prev.laps)&&prev.laps.some(l=>Array.isArray(l.sectors)&&l.sectors.length)){
        finalLaps=prev.laps;
      }
      if(!finalEvents.length&&Array.isArray(prev.events)&&prev.events.length)finalEvents=prev.events;
      else if(finalEvents.length&&Array.isArray(prev.events)&&prev.events.length){
        finalEvents=finalEvents.map(ev=>{
          if(ev.WorldPosition&&ev.RelPosition)return ev;
          const match=prev.events.find(pe=>{
            if(!pe)return false;
            const samePair=(pe.aid===ev.aid&&pe.bid===ev.bid)||(pe.aid===ev.bid&&pe.bid===ev.aid)||(pe.a===ev.a&&pe.b===ev.b)||(pe.a===ev.b&&pe.b===ev.a);
            if(!samePair)return false;
            return ev.timestamp==null||pe.timestamp==null||Math.abs(Number(pe.timestamp)-Number(ev.timestamp))<=2.5;
          });
          if(!match)return ev;
          const merged={...ev};
          if(!merged.WorldPosition&&contactPosition(match))merged.WorldPosition=contactPosition(match);
          if(!merged.RelPosition&&(match.RelPosition||match.relPos))merged.RelPosition=match.RelPosition||match.relPos;
          return merged;
        });
      }
    }
    const sess={
      date:(prev&&prev.date)||j.Date,
      track:j.TrackName||(prev&&prev.track)||'',
      trackConfig:j.TrackConfig??(prev&&prev.trackConfig),
      type:j.Type,
      results:finalResults,
      laps:finalLaps,
      events:finalEvents,
      // Un export incomplet ne doit pas effacer un journal déjà sauvegardé.
      ...(incidentEvents.length ? {incidentEvents} :
        (prev&&Array.isArray(prev.incidentEvents) ? {incidentEvents:prev.incidentEvents} :
          (j.Events!=null && !(prev&&prev.events&&prev.events.length) ? {incidentEvents:[]} : {}))),
      raceStart:raceStart??(prev?prev.raceStart:null)
    };
    if(idx>=0)sessions[idx]=sess;else sessions.push(sess);
    sessions.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    circuitsCache=null;circuitsError='';
    if(opts.outMeta){
      opts.outMeta.updated=idx>=0;
      opts.outMeta.eventsCount=finalEvents.length;
      opts.outMeta.positionedEvents=finalEvents.filter(e=>!!contactPosition(e)).length;
      opts.outMeta.bestLapsCount=finalResults.filter(r=>Number.isFinite(r.best)&&r.best>0&&r.best<99999999).length;
      opts.outMeta.sectorsLapsCount=finalLaps.filter(l=>Array.isArray(l.sectors)&&l.sectors.length).length;
    }
    if(!opts.silent){saveState();alert(`Import réussi : ${j.Type} du ${sess.date} (${finalResults.length} pilotes).`);render()}
    return true;
  }catch(err){console.error('import error',err);if(!opts.silent)alert('Erreur d\'import : '+err.message);return false}
}
function handleImport(ev){
  const f=ev.target.files[0];if(!f)return;
  const out=document.getElementById('ah-result');
  if(out)out.innerHTML='<p class="note">Lecture du fichier…</p>';
  const r=new FileReader();
  r.onload=e=>{
    const ok=importSessionJson(e.target.result,f.name);
    if(out&&ok)out.innerHTML=`<p class="note">✅ Fichier <b>${esc(f.name)}</b> importé avec succès. N'oublie pas d'enregistrer.</p>`;
    if(ok){saveState();render()}
    ev.target.value='';
  };
  r.readAsText(f);
}
async function bulkImport(ev){
  const fs=Array.from(ev.target.files||[]);
  if(!fs.length)return;
  const out=document.getElementById('ah-result');
  if(out)out.innerHTML=`<p class="note">Import de ${fs.length} fichier(s) en cours…</p>`;
  let ok=0,errs=[];
  for(const f of fs){
    const txt=await new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result);r.onerror=()=>rej(r.error);r.readAsText(f)});
    try{
      if(importSessionJson(txt,f.name,{silent:true}))ok++;
      else errs.push(f.name+' : format invalide ou ignoré');
    }catch(e){errs.push(f.name+' : '+e.message)}
  }
  const backfill=await backfillCircuitWorldProjection();
  let saveMsg='';
  if(ok>0||backfill.refreshed>0){
    saveState({remote:false});
    if(adminToken){
      try{await saveRemote();saveMsg=' Sauvegarde serveur confirmée.';}
      catch(e){saveMsg=' ⚠ Échec sauvegarde serveur : '+e.message;}
    }
  }
  render();
  const warnProj=backfill.missing?`<p class="note" style="color:#8a5a14">⚠ ${backfill.missing} fiche(s) circuit sans repère GPS (<code>worldProjection</code>) : actualise la fiche circuit depuis un serveur local ou Google Drive pour afficher les collisions sur le tracé.</p>`:'';
  const resultOut=document.getElementById('ah-result');
  if(resultOut)resultOut.innerHTML=`<p class="note"><b>Import terminé :</b> ${ok} fichier(s) importé(s), ${errs.length} erreur(s).${esc(saveMsg)}</p>${warnProj}${errs.length?`<ul class="note" style="font-family:monospace;font-size:11px">${errs.map(x=>'<li>✗ '+esc(x)+'</li>').join('')}</ul>`:''}`;
  ev.target.value='';
}
// Qualification explicite ; aucun parsing automatique des commentaires anciens.
async function qualifyConduct(key){
  if(!adminAuth)return;
  const [rj,sj,id]=String(key).split(':');
  const session=rounds()[Number(rj)]?.sessions[Number(sj)];
  const driver=session?.results.find(r=>r.id===id);
  if(!session||session.type!=='RACE'||!driver)return alert('Course ou pilote introuvable.');
  const existing=penMap[key]||{};
  const answer=prompt(`Propreté — ${driver.name}\nDécision existante : ${existing.note||'(aucune)'}\n\nNombre d’incidents distincts à qualifier (0 = course examinée, aucune faute retenue). Ne compte pas deux fois avertissement et temps pour un même incident.\nAnnuler : aucune modification.`,String(existing.conduct?.incidents?.length??1));
  if(answer===null)return;
  const count=Number(answer);
  if(answer.trim()===''||!Number.isInteger(count)||count<0||count>20)return alert('Nombre entier attendu entre 0 et 20.');
  const codes=['warning','minor','major','severe','dq'],incidents=[];
  for(let i=0;i<count;i++){
    const choice=prompt(`Incident ${i+1}/${count}\n1=Avertissement (−5)\n2=Légère (−10)\n3=Importante (−20)\n4=Grave / mise en danger (−35)\n5=DQ pour comportement (−50)\nUne DQ technique n’est pas une faute de conduite.`, '3');
    if(choice===null)return;
    const severity=codes[Number(choice)-1];
    if(!severity||!/^([1-5])$/.test(choice.trim()))return alert('Choix invalide : aucune modification.');
    const returned=confirm(`Incident ${i+1} : attente / position rendue explicitement validée ?\nOK = oui ; Annuler = non. Ce n’est pas une détection automatique.`);
    const intentional=confirm(`Incident ${i+1} : acte volontaire retenu par la commission ?\nOK = oui ; Annuler = non.\nPas d’atténuation pour acte volontaire, faute grave ou DQ de conduite.`);
    incidents.push({severity,returned,intentional});
  }
  const reason=prompt('Motif de l’examen (obligatoire). Précise la responsabilité, la règle, les exceptions et les éventuels doublons. Les fautes non liées à la conduite peuvent être examinées avec 0 incident.',existing.conduct?.reason||'');
  if(reason===null)return;
  if(!reason.trim())return alert('Motif obligatoire : aucune modification.');
  const review={version:1,reviewed:true,incidents,reason:reason.trim(),reviewedAt:new Date().toISOString(),reviewedBy:adminUser||'Commission'};
  const next={...existing,conduct:review};
  const preview=GDSPGlobalRating.conduct(next);
  if(!confirm(`Enregistrer pour ${driver.name} : propreté ${preview.score}/100 ?\nLes sanctions sportives existantes restent inchangées.\n${reason}`))return;
  penMap[key]=next;
  saveState({remote:false});
  try{
    await saveRemote();
    const response=await apiGet(backendMulti&&currentSlug?'/api/events/'+encodeURIComponent(currentSlug):'/api/championship');
    if(!response.ok)throw new Error('Vérification de sauvegarde impossible');
    const saved=await response.json();
    const persisted=(saved.data||saved.championship||saved).penMap?.[key]?.conduct;
    if(GDSPGlobalRating.reviewSignature(persisted)!==GDSPGlobalRating.reviewSignature(review))throw new Error('Le serveur ne restitue pas la qualification enregistrée. Vérifier la conservation du champ conduct dans le backend.');
    alert('Examen de propreté enregistré et relu sur le serveur.');
  }
  catch(error){alert('Examen conservé localement, mais sauvegarde serveur échouée : '+error.message+'. Réessaie avec Données → Enregistrer sur le serveur avant de fermer la page.');}
  render();
}
function clearConduct(key){
  if(!adminAuth||!penMap[key]?.conduct||!confirm('Retirer uniquement la qualification de propreté ? Les sanctions sportives restent.'))return;
  delete penMap[key].conduct;
  if(!penMap[key].warning&&!penMap[key].dq&&!penMap[key].dnf&&!penMap[key].dns&&!penMap[key].timeAdd&&!penMap[key].note)delete penMap[key];
  saveState();render();
}
function exportEventBackup(){
  const payload={slug:currentSlug||LEGACY_DEFAULT_SLUG,name:eventContext?.name||'GDSP',kind:eventContext?.kind||'championship',points_config:pointsConfig(),
    data:{...(eventContext?.data||{}),sessions,penMap,manualDrivers,customCalendar},exportedAt:new Date().toISOString()};
  const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download=(currentSlug||'gdsp')+'_sauvegarde-complete.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function addAdjustment(roundKey,sessionIdx,drvId,timeAdd,dq,warning,note,opts){
  if(penMap[`${roundKey}:${sessionIdx}:${drvId}`]?.conduct&&!confirm('Modifier la sanction invalidera son examen de propreté. Il faudra la qualifier à nouveau. Continuer ?'))return;
  const adj={timeAdd:+timeAdd||0,dq:!!dq,warning:!!warning,note:note||''};
  if(opts&&(opts.dnf||opts.dns)){
    adj.timeAdd=0;adj.dq=false;adj.warning=false;
    if(opts.dnf)adj.dnf=true;
    if(opts.dns)adj.dns=true;
  }
  penMap[`${roundKey}:${sessionIdx}:${drvId}`]=adj;
  saveState();render();
}
function addChampionshipPoints(drvId,pointsDelta,note){
  const delta=Number(pointsDelta);
  if(!drvId||!Number.isFinite(delta)||delta===0)return false;
  const drv=allDrivers().find(x=>x.id===drvId);
  const uid=Date.now().toString(36)+Math.random().toString(36).slice(2,6);
  penMap[`champ:${drvId}:${uid}`]={
    driverId:drvId,
    driverName:drv?drv.name:'',
    pointsDelta:delta,
    note:(note||'').trim()
  };
  saveState();render();
  return true;
}
function submitChampPointsAdj(sign){
  const drvEl=document.getElementById('champ-pts-driver');
  const ptsEl=document.getElementById('champ-pts-delta');
  const noteEl=document.getElementById('champ-pts-note');
  const drvId=drvEl?drvEl.value:'';
  if(!drvId){alert('Sélectionne d\'abord un pilote.');return;}
  const raw=ptsEl?Number(String(ptsEl.value||'').replace(',','.')):NaN;
  if(!Number.isFinite(raw)||raw===0){alert('Saisis un nombre de points non nul (ex : 5).');return;}
  const delta=(sign===1)?Math.abs(raw):(sign===-1)?-Math.abs(raw):raw;
  const note=noteEl?noteEl.value:'';
  addChampionshipPoints(drvId,delta,note);
}
function removeAdjustment(key){delete penMap[key];saveState();render()}
function addRound(){
  const d=prompt('Date (AAAA-MM-JJ) ?','2026-11-18');if(!d)return;
  const raw=prompt('Circuit(s) séparés par des virgules (ex: spa_1970 ou spa_1970, monza) ?','spa_1970');if(!raw)return;
  const entries=raw.split(',').map(s=>s.trim()).filter(Boolean).map(t=>({track:t}));
  if(!entries.length)return;
  customCalendar=customCalendar||{};
  customCalendar[d]=mergeCalendarRoundTracks(customCalendar[d],entries);
  saveState();render();
}
function addCircuitToPlannedRound(dateKey){
  if(!dateKey)return;
  const raw=prompt('Ajouter un ou plusieurs circuits à cette manche (séparés par des virgules) :','');
  if(!raw)return;
  const entries=raw.split(',').map(s=>s.trim()).filter(Boolean).map(t=>({track:t}));
  if(!entries.length)return;
  customCalendar=customCalendar||{};
  customCalendar[dateKey]=mergeCalendarRoundTracks(customCalendar[dateKey],entries);
  saveState();render();
}
function removeCircuitFromPlannedRound(dateKey,trackIndex){
  if(!customCalendar||!dateKey||!customCalendar[dateKey])return;
  const list=calendarRoundTracks(customCalendar[dateKey]);
  if(list.length<=1){removePlannedRound(dateKey);return;}
  list.splice(trackIndex,1);
  customCalendar[dateKey]=mergeCalendarRoundTracks(null,list);
  saveState();render();
}
function removePlannedRound(dateKey){
  if(!customCalendar||!dateKey)return;
  delete customCalendar[dateKey];
  if(!Object.keys(customCalendar).length){customCalendar=null;localStorage.removeItem('gdsp_calendar');}
  saveState();render();
}

async function resetChampionship(){
  if(!confirm("Réinitialiser TOUT cet événement ? Tous les résultats seront effacés."))return;
  const remote=confirm("Effacer aussi la sauvegarde sur le serveur ?");
  try{
    if(remote){
      if(!adminToken){alert("Connexion admin requise.");return}
      // Use event-aware reset via saving empty payload to event data
      const empty={sessions:[],penMap:{},manualDrivers:null,customCalendar:null};
      let path=backendMulti&&currentSlug?'/api/events/'+encodeURIComponent(currentSlug)+'/data':'/api/save-championship';
      const r=await apiPost(path,empty);
      if(!r.ok){const t=await r.text();alert('Échec reset : '+t);return}
    }
  }catch(e){alert('Erreur : '+e.message);return}
  sessions.length=0;penMap={};manualDrivers=null;customCalendar=null;selectedRaceAdj=null;driverId='';compareA='';compareB='';round=0;sessionIndex=0;
  localStorage.removeItem('gdsp_sessions');localStorage.removeItem('gdsp_penalties');localStorage.removeItem('gdsp_drivers');localStorage.removeItem('gdsp_calendar');
  localStorage.setItem('gdsp_reset','1');
  render();
}
function resetRound(n){if(!confirm(`Effacer la manche ${n+1} ?`))return;sessions=sessions.filter(s=>{const r=rounds().find(x=>x.sessions.includes(s));return !r||r.number!==n+1});saveState();render()}
function exportData(){const blob=new Blob([JSON.stringify(sessions,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=(currentSlug||'gdsp')+'_export.json';a.click()}
const normalizePilotName=value=>String(value||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('fr').replace(/[^a-z0-9]+/g,' ').trim();
const entrantDeletionId=name=>'ah-entrant:'+encodeURIComponent(normalizePilotName(name));
function findDeletionCandidate(id){
  const sessionDriver=allDrivers().find(d=>d.id===id);if(sessionDriver)return sessionDriver;
  if(!String(id||'').startsWith('ah-entrant:'))return null;
  const entrant=(eventContext?.data?.ahEntrants||[]).find(e=>e&&String(e.name||'').trim()&&entrantDeletionId(e.name)===id);
  return entrant?{id,name:String(entrant.name).trim(),team:String(entrant.team||'').trim(),model:String(entrant.car||'').trim(),skin:String(entrant.skin||'').trim(),entrantOnly:true}:null;
}
function entrantOnlyDeletionCandidates(){
  const sessionNames=new Set(allDrivers().map(d=>normalizePilotName(d.name))),seen=new Set();
  return (eventContext?.data?.ahEntrants||[]).reduce((out,e)=>{
    const name=String(e?.name||'').trim(),key=normalizePilotName(name);
    if(!key||sessionNames.has(key)||seen.has(key))return out;seen.add(key);
    out.push({id:entrantDeletionId(name),name,team:String(e.team||'').trim(),model:String(e.car||'').trim(),skin:String(e.skin||'').trim(),entrantOnly:true});return out;
  },[]);
}
function driverDeletionSummary(id){
  const driver=findDeletionCandidate(id);if(!driver)return null;
  const driverName=normalizePilotName(driver.name),data=eventContext?.data||{};
  const resultRows=sessions.reduce((n,s)=>n+((s.results||[]).filter(r=>r&&r.id===id).length),0);
  const lapRows=sessions.reduce((n,s)=>n+((s.laps||[]).filter(l=>l&&l.id===id).length),0);
  const adjustmentRows=Object.entries(penMap||{}).filter(([key,value])=>key.endsWith(':'+id)||key.startsWith('champ:'+id+':')||value?.driverId===id).length;
  const entrants=(Array.isArray(data.ahEntrants)?data.ahEntrants:[]).filter(e=>normalizePilotName(e?.name)===driverName).length;
  const photo=data.driverPhotos&&Object.prototype.hasOwnProperty.call(data.driverPhotos,id)?1:0;
  return {driver,resultRows,lapRows,adjustmentRows,entrants,photo};
}
async function deleteDriverFromEvent(id){
  if(!adminAuth){alert('Connexion administrateur requise.');return}
  const summary=driverDeletionSummary(id);if(!summary){alert('Pilote introuvable dans cet événement.');return}
  const {driver}=summary,eventName=eventContext?.name||'cet événement';
  const counts=`${summary.resultRows} ligne(s) de résultats, ${summary.lapRows} tour(s) chronométré(s), ${summary.adjustmentRows} pénalité(s) / ajustement(s), ${summary.entrants} inscription(s), ${summary.photo} miniature(s)`;
  const typed=prompt(`Supprimer définitivement « ${driver.name} » de « ${eventName} » ?\n\nSeront retirés : ${counts}.\nLes journaux d'incidents bruts seront conservés comme éléments pour les autres pilotes.\n\nUne sauvegarde sera téléchargée avant la suppression. Tape le nom exact du pilote pour confirmer.`);
  if(typed===null)return;
  if(normalizePilotName(typed)!==normalizePilotName(driver.name)){alert('Nom différent : aucune suppression effectuée.');return}
  if(!confirm('Dernière confirmation : cette action modifiera le classement de l’événement. Continuer ?'))return;
  exportEventBackup();
  const driverName=normalizePilotName(driver.name),data=eventContext?.data||{};
  for(const session of sessions){
    if(Array.isArray(session.results))session.results=session.results.filter(r=>!r||r.id!==id);
    if(Array.isArray(session.laps))session.laps=session.laps.filter(l=>!l||l.id!==id);
  }
  for(const key of Object.keys(penMap||{}))if(key.endsWith(':'+id)||key.startsWith('champ:'+id+':')||penMap[key]?.driverId===id)delete penMap[key];
  const nextManual={...(manualDrivers||{})};delete nextManual[id];manualDrivers=Object.keys(nextManual).length?nextManual:null;
  if(eventContext){
    const nextData={...data};
    if(Array.isArray(nextData.ahEntrants))nextData.ahEntrants=nextData.ahEntrants.filter(e=>normalizePilotName(e?.name)!==driverName);
    if(nextData.driverPhotos&&typeof nextData.driverPhotos==='object'){
      const nextPhotos={...nextData.driverPhotos};delete nextPhotos[id];if(Object.keys(nextPhotos).length)nextData.driverPhotos=nextPhotos;else delete nextData.driverPhotos;
    }
    nextData.sessions=sessions;nextData.penMap=penMap;nextData.manualDrivers=manualDrivers;nextData.customCalendar=customCalendar;
    eventContext={...eventContext,data:nextData};
    const cached=events.find(e=>e.slug===currentSlug);if(cached)cached.data=Object.assign({},cached.data||{},nextData);
  }
  try{
    saveState({remote:false});
    if(manualDrivers)localStorage.setItem('gdsp_drivers',JSON.stringify(manualDrivers));else localStorage.removeItem('gdsp_drivers');
    await saveRemote();
    alert('Pilote supprimé de l’événement. La sauvegarde préalable a été téléchargée.');
  }catch(err){
    alert('Pilote supprimé localement, mais la sauvegarde serveur a échoué : '+(err?.message||err)+'. Réessaie « Enregistrer sur le serveur ».');
  }
  driverId='';compareA=compareA===id?'':compareA;compareB=compareB===id?'':compareB;render();
}
function editDriver(id){const d=allDrivers().find(x=>x.id===id);if(!d)return;const name=prompt('Nom du pilote :',d.name);if(name===null)return;const team=prompt('Équipe :',d.team||'');if(team===null)return;manualDrivers=manualDrivers||{};manualDrivers[id]={name,team:team||''};sessions.forEach(s=>s.results.forEach(r=>{if(r.id===id){r.name=name;r.team=team||''}}));saveState();render()}
// Télémétrie & BoP : application séparée (schéma `telemetry`, aucune clé
// étrangère vers le championnat). Cette page ne fait que renvoyer vers elle :
// mélanger les mesures de test avec le classement global serait une faute.
function renderTelemetryAdmin(){
  return `<h2>Télémétrie &amp; balance des performances</h2>`
    +`<p class="note">Les mesures de test des voitures vivent dans une application séparée : base séparée (<code>telemetry</code>), pages et API distinctes. Elles ne touchent ni le classement global, ni les fiches pilotes, ni les événements du championnat.</p>`
    +`<div class="panel" style="margin-top:14px"><h3>Ouvrir l'application</h3>`
    +`<p class="note">Mesures réelles envoyées par le script CSP poussé aux pilotes (rien à installer côté pilote), filtrables par voiture, circuit et pilote, et rapport de course 20 / 30 / 45 minutes en CSV, Markdown et HTML.</p>`
    +`<p><a class="btn" href="/telemetry" target="_blank" rel="noopener">Ouvrir la télémétrie →</a></p>`
    +`<p class="note" style="margin-top:14px">Le script se déclare côté serveur AC, dans <code>csp_extra_options.ini</code> :<br>`
    +`<code>[SCRIPT_2]</code><br><code>SCRIPT = '${esc(location.origin)}/csp/telemetry.lua?guid={SteamID}'</code><br><code>REQUIRED = 0</code></p>`
    +`<p class="note">Si l'écran affiche <b>« carburant NON LU »</b> après quelques tours, c'est le message du script qu'il faut transmettre : il indique exactement ce que la version de CSP n'expose pas.</p></div>`;
}
const CM_SERVER_SCRIPTS=[
  {id:'rollingstart',section:'SCRIPT_1',file:'rollingstart.lua',query:'',title:'rollingstart.lua',label:'Départ lancé (rolling start)',desc:'Mise en mouvement progressive et synchronisée au signal de départ de la course (vitesse configurable, retour propre en cas de redémarrage).'},
  {id:'telemetry',section:'SCRIPT_2',file:'telemetry.lua',query:'?guid={SteamID}',title:'telemetry.lua',label:'Télémétrie & BoP',desc:'Collecte carburant, usure pneus et chronos tour par tour vers le module Télémétrie GDSP avec substitution automatique du SteamID (?guid={SteamID}).'},
  {id:'cleanliness',section:'SCRIPT_3',file:'cleanliness.lua',query:'',title:'cleanliness.lua',label:'Classement de propreté',desc:'Détection des collisions et attribution agresseur / agressé selon les règles FIA / FFSA (droit au virage, déport sous freinage, évitement, sortie forcée) — lecture seule.'}
];
let cmScriptsPanelOpen=false;
let cmScriptsSelected={rollingstart:true,telemetry:true,cleanliness:true};
function cmScriptsBaseOrigin(){
  const loc=(typeof location!=='undefined'&&location&&location.origin)?String(location.origin):'';
  if(loc&&!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(loc)&&loc!=='null')return loc.replace(/\/+$/,'');
  return 'https://gdsp.duckdns.org';
}
function buildCmServerScriptsIni(selectedMap,origin,startIndex=1){
  const base=(origin||cmScriptsBaseOrigin()).replace(/\/+$/,'');
  const chosen=CM_SERVER_SCRIPTS.filter(s=>!selectedMap||selectedMap[s.id]!==false);
  const firstIdx=Math.max(1,Number(startIndex)||1);
  return chosen.map((s,idx)=>`[SCRIPT_${firstIdx+idx}]\nSCRIPT = '${base}/csp/${s.file}${s.query||''}'\nREQUIRED = 0`).join('\n\n')+(chosen.length?'\n':'');
}
function renderCmScriptsCatalog(){
  const origin=cmScriptsBaseOrigin();
  const chosenList=CM_SERVER_SCRIPTS.filter(s=>cmScriptsSelected[s.id]!==false);
  const activeCount=chosenList.length;
  const ini=buildCmServerScriptsIni(cmScriptsSelected,origin);
  const cards=CM_SERVER_SCRIPTS.map(s=>{
    const activeIdx=chosenList.findIndex(x=>x.id===s.id);
    const active=activeIdx>=0;
    const dynSection=active?`SCRIPT_${activeIdx+1}`:s.section;
    const url=`${origin}/csp/${s.file}${s.query||''}`;
    return `<div class="cm-script-item${active?' is-active':''}" data-cm-script-card="${esc(s.id)}">`
      +`<div class="cm-script-head"><div><span class="cm-step">[${esc(dynSection)}] · ${esc(s.label)}</span><h4><code>${esc(s.title)}</code></h4></div>`
      +`<span class="cm-script-badge ${active?'active':'available'}">${active?'Actif dans le bloc':'Disponible'}</span></div>`
      +`<p>${esc(s.desc)}</p>`
      +`<p class="cm-script-url"><a href="/csp/${esc(s.file)}" target="_blank" rel="noopener"><code>${esc(url)}</code> ↗</a></p>`
      +`<div class="cm-actions"><button type="button" class="btn ${active?'secondary':''} small" onclick="toggleCmServerScript('${esc(s.id)}')">${active?'Retirer du bloc':'Ajouter au serveur'}</button></div>`
      +`</div>`;
  }).join('');
  return `<section class="cm-scripts-section" id="cm-scripts-section"><div class="cm-scripts-top"><div><span class="cm-step">03 / SCRIPTS CSP SERVEUR</span><h3>Scripts serveur Assetto Corsa (CSP)</h3>`
    +`<p>Ajoute les scripts CSP hébergés sur le site (<code>rollingstart.lua</code>, <code>telemetry.lua</code>, <code>cleanliness.lua</code>) à la configuration <code>csp_extra_options.ini</code> du serveur.</p></div>`
    +`<div class="cm-actions"><button type="button" class="btn" id="cm-open-scripts-btn" onclick="openCmServerScripts()">${cmScriptsPanelOpen?'Afficher / générer les 3 scripts':'Ajouter les scripts serveur'}</button></div></div>`
    +`<div id="cm-scripts-body"${cmScriptsPanelOpen?'':' hidden'}>`
    +`<div class="cm-scripts-grid">${cards}</div>`
    +`<div class="cm-actions"><button type="button" class="btn" onclick="activateAllCmServerScripts()">Activer les 3 scripts et générer le bloc</button>`
    +`<button type="button" class="btn secondary" onclick="copyCmServerScriptsIni()">Copier le bloc INI</button>`
    +`<button type="button" class="btn secondary" onclick="injectCmServerScriptsDraft()">Insérer dans le brouillon CM ouvert</button>`
    +`<span id="cm-scripts-feedback" class="note" role="status" aria-live="polite"></span></div>`
    +`<div class="cm-scripts-output"><label for="cm-scripts-ini"><b>Bloc <code>csp_extra_options.ini</code> généré</b> (${activeCount}/3 script${activeCount>1?'s':''} sélectionné${activeCount>1?'s':''})</label>`
    +`<textarea id="cm-scripts-ini" class="admin-input cm-scripts-textarea" rows="12" readonly onclick="this.select()">${esc(ini||'; Aucun script sélectionné.\n')}</textarea>`
    +`<p class="cm-warning" style="margin:10px 0 0"><b>À faire côté serveur :</b> collez ce bloc dans le fichier <code>cfg/csp_extra_options.ini</code> (ou dans les <i>Extra options CSP</i> Content Manager) de votre serveur Assetto Corsa, en conservant vos autres sections éventuelles, puis <b>rechargez / redémarrez le serveur</b> pour que les scripts prennent effet.</p></div>`
    +`</div></section>`;
}
function refreshCmScriptsDom(){
  const host=document.getElementById('cm-scripts-section');
  if(!host){render();return;}
  host.outerHTML=renderCmScriptsCatalog();
}
function openCmServerScripts(){
  cmScriptsPanelOpen=true;
  if(!CM_SERVER_SCRIPTS.some(s=>cmScriptsSelected[s.id]!==false)){
    cmScriptsSelected={rollingstart:true,telemetry:true,cleanliness:true};
  }
  refreshCmScriptsDom();
}
function toggleCmServerScript(id){
  if(!CM_SERVER_SCRIPTS.some(s=>s.id===id))return;
  cmScriptsPanelOpen=true;
  cmScriptsSelected[id]=!(cmScriptsSelected[id]!==false);
  refreshCmScriptsDom();
}
function activateAllCmServerScripts(){
  cmScriptsPanelOpen=true;
  cmScriptsSelected={rollingstart:true,telemetry:true,cleanliness:true};
  refreshCmScriptsDom();
  const fb=document.getElementById('cm-scripts-feedback');
  if(fb)fb.textContent='Bloc généré avec les 3 scripts.';
}
async function copyCmServerScriptsIni(){
  const ta=document.getElementById('cm-scripts-ini'),fb=document.getElementById('cm-scripts-feedback');
  const text=ta?ta.value:buildCmServerScriptsIni(cmScriptsSelected);
  if(ta){ta.focus();ta.select();}
  try{
    if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(text);}
    else if(document.execCommand){document.execCommand('copy');}
    if(fb)fb.textContent='Bloc csp_extra_options.ini copié dans le presse-papiers.';
  }catch(_){
    if(fb)fb.textContent=' Texte sélectionné : utilisez Ctrl+C pour copier.';
  }
}
function injectCmServerScriptsDraft(){
  const fb=document.getElementById('cm-scripts-feedback');
  const cspInput=document.querySelector('#cm-server-result [data-cm-csp], #cm-server-result [data-cm-csp-draft]');
  if(!cspInput){
    if(fb)fb.textContent='Charge d’abord un préréglage via « Consulter » ci-dessus, ou copie directement le bloc dans csp_extra_options.ini.';
    return;
  }
  const chosen=CM_SERVER_SCRIPTS.filter(s=>cmScriptsSelected[s.id]!==false);
  if(!chosen.length){if(fb)fb.textContent='Sélectionne au moins un script à insérer.';return;}
  const existing=String(cspInput.value||'').replace(/\r\n?/g,'\n');
  // Découper en sections INI afin de retirer proprement nos anciens blocs catalogue
  // sans jamais écraser un autre [SCRIPT_N] (ex. rolling_start.lua de Race Control)
  // et renuméroter tous les [SCRIPT_1..N] de façon contiguë.
  const rawBlocks=[];
  let cur={header:null,name:'',lines:[]};
  for(const line of existing.split('\n')){
    const m=line.match(/^\s*\[([^\]]+)\]\s*$/);
    if(m){
      if(cur.header!==null||cur.lines.some(l=>l.trim()))rawBlocks.push(cur);
      cur={header:line,name:m[1].trim(),lines:[]};
    }else cur.lines.push(line);
  }
  if(cur.header!==null||cur.lines.some(l=>l.trim()))rawBlocks.push(cur);
  const catalogRe=/\/csp\/(?:rollingstart|telemetry|cleanliness)\.lua\b/i;
  let hasFullRaceControl=false;
  const nonScriptBlocks=[],keptScriptBodies=[];
  for(const b of rawBlocks){
    if(/^SCRIPT_\d+$/i.test(b.name)){
      const bodyText=b.lines.join('\n');
      if(catalogRe.test(bodyText))continue;
      if(/\/csp\/rolling_start\.lua\b/i.test(bodyText))hasFullRaceControl=true;
      keptScriptBodies.push(bodyText.trim());
    }else{
      nonScriptBlocks.push((b.header?b.header+'\n':'')+b.lines.join('\n'));
    }
  }
  const effectiveMap={...cmScriptsSelected};
  let skippedRollingStart=false;
  if(hasFullRaceControl&&effectiveMap.rollingstart!==false){
    effectiveMap.rollingstart=false;
    skippedRollingStart=true;
  }
  const generated=buildCmServerScriptsIni(effectiveMap,undefined,keptScriptBodies.length+1).trim();
  const preservedScripts=keptScriptBodies.map((body,idx)=>`[SCRIPT_${idx+1}]\n${body}`).join('\n\n');
  const nonScriptPrefix=nonScriptBlocks.map(s=>s.trim()).filter(Boolean).join('\n\n');
  const parts=[nonScriptPrefix,preservedScripts,generated].filter(Boolean);
  cspInput.value=parts.join('\n\n')+(parts.length?'\n':'');
  const conflictNote=skippedRollingStart?' (rolling_start.lua Race Control déjà présent et conservé en [SCRIPT_1] sans doublon rollingstart.lua)':'';
  if(fb)fb.textContent=(cspInput.hasAttribute('data-cm-csp-draft')?'Bloc préparé dans la zone CSP locale ci-dessus. Copie-le ensuite dans Content Manager : GDSP ne peut pas enregistrer ce fichier sur le serveur.':'Bloc inséré dans le brouillon Extra options CSP ci-dessus (non enregistré tant que tu ne confirmes pas).')+conflictNote;
}
function formatModBytes(bytes){
  const n=Number(bytes)||0;
  if(n<=0)return '—';
  if(n<1024*1024)return (n/1024).toFixed(1)+' Ko';
  return (n/(1024*1024)).toFixed(1)+' Mo';
}
let cmMissingContentState=null;
function renderCmMissingContentPanel(){
  return `<details class="cm-card cm-settings-panel" style="margin-top:14px"><summary><span class="cm-step">03 / INSTALL MISSING CONTENT (CONTENT MANAGER)</span><h3>Téléchargement direct des mods par les pilotes</h3></summary><div class="cm-settings-content"><p>Permet aux pilotes qui rejoignent le serveur depuis Content Manager d’installer automatiquement la voiture et le circuit manquants (bouton <b>Install missing content</b> dans CM). Les contenus officiels Kunos/DLC sont automatiquement exclus.</p><div class="cm-actions" style="flex-wrap:wrap;gap:8px"><button type="button" class="btn secondary small" onclick="inspectCmMissingContent()">🔍 Vérifier les mods du serveur sélectionné</button><button type="button" class="btn small" onclick="publishCmMissingContent()">📦 Empaqueter &amp; publier les ZIP + <code>cm_content/content.json</code></button><button type="button" class="btn secondary small" onclick="clearCmMissingContent('selected')">🗑 Vider les ZIP de ce serveur</button><button type="button" class="btn secondary small" onclick="clearCmMissingContent('all')">🗑 Vider tous les ZIP (CM 1 &amp; CM 2)</button><label style="display:inline-flex;align-items:center;gap:6px;font-size:12px"><input type="checkbox" id="cm-write-content-json" checked> Écrire / nettoyer automatiquement <code>cm_content/content.json</code> dans le préréglage CM</label></div><div id="cm-missing-content-out" class="note" style="margin-top:10px" role="status">Sélectionne Serveur CM 1 ou CM 2 ci-dessus puis clique sur « Vérifier » ou « Empaqueter &amp; publier ».</div></div></details>`;
}
function renderCmMissingContentDetails(data){
  const items=Array.isArray(data?.items)?data.items:[];
  if(!items.length)return '<p class="note">Aucun circuit ou voiture détecté dans ce préréglage.</p>';
  const rows=items.map(it=>{
    const kindLbl=it.kind==='track'?'Circuit':'Voiture';
    let statusBadge='';
    if(it.kunosOfficial||it.reason?.includes('Kunos'))statusBadge='<span class="tag" style="background:#efe6d0;color:#6d726c">Officiel Kunos (ignoré)</span>';
    else if(it.published||it.downloadable)statusBadge=`<span class="tag live">ZIP publié (${esc(formatModBytes(it.sizeBytes))})</span>`;
    else if(it.installed===false||it.reason==='non installé')statusBadge='<span class="tag" style="background:#f8d7da;color:#842029">Introuvable sur ce PC</span>';
    else statusBadge='<span class="tag" style="background:#e7dec9;color:#102a32">Prêt à empaqueter</span>';
    return `<tr><td>${kindLbl}</td><td><code>${esc(it.id)}</code>${it.layout?` <small class="muted">/ ${esc(it.layout)}</small>`:''}</td><td>${esc(it.version||'— (aucune)')}</td><td>${statusBadge}</td></tr>`;
  }).join('');
  const det=data?.cmDetails||{};
  const jsonObj=data?.contentJson||{};
  const urlList=[];
  if(jsonObj.track?.url)urlList.push({label:'Circuit',id:items.find(x=>x.kind==='track')?.id||'track',url:jsonObj.track.url});
  for(const [carId,entry] of Object.entries(jsonObj.cars||{})){
    if(entry?.url)urlList.push({label:'Voiture',id:carId,url:entry.url});
  }
  let detailsBanner='';
  if(urlList.length){
    if(det.detailsActiveInServerName){
      detailsBanner=`<div style="margin-top:10px;padding:10px 12px;background:#e5f2e7;border-left:4px solid #3b6341;font-size:12.5px"><b>✓ Partage des détails Content Manager actif sur ce préréglage</b> (${det.mode==='wrapper'?'mode Wrapper HTTP':'mode Via ID in name'}). Si tu viens de modifier les voitures ou le circuit, ouvre <b>Content Manager → SERVEUR → onglet Details</b> (raccourci <code>Ctrl+Alt+F7</code> si l’onglet est rogné à droite de <code>ADVANCED</code>), clique sur <b>Enregistrer / Save</b> puis relance le serveur pour actualiser l’identifiant partagé aux pilotes.</div>`;
    }else{
      detailsBanner=`<div style="margin-top:10px;padding:10px 12px;background:#fff4db;border-left:4px solid #c97a16;font-size:12.5px;line-height:1.55"><b>⚠ Pourquoi le bouton « Install missing content » reste inactif côté pilote (badge <code>Kunos</code>) :</b><br>Un serveur officiel Kunos (<code>acServer.exe</code>) ne transmet pas tout seul les liens de téléchargement aux joueurs avant la connexion (une section <code>[CONTENT]</code> dans les Extra options CSP n’est pas lue dans le navigateur de serveurs de CM).<br><b>Pour activer le bouton « Install missing content » en 3 clics dans Content Manager :</b><ol style="margin:6px 0 0 18px;padding:0"><li>Ferme le serveur s’il tourne, puis ouvre <b>Content Manager → SERVEUR → préréglages</b> et sélectionne ce préréglage (${data?.serverId==='local2'?'Serveur 2 / SERVER_01':'Serveur 1 / SERVER_00'}).</li><li>Ouvre le 7<sup>e</sup> onglet <b>Details</b> : <b>attention, sur écran large l’onglet <code>DETAILS</code> est souvent rogné hors du bord droit juste après <code>ADVANCED</code> ! Appuie directement sur <code>Ctrl+Alt+F7</code></b> dans Content Manager (ou réduis légèrement la fenêtre / passe en non-maximisé) pour l’ouvrir.</li><li>Coche <b>Provide extra details about the server…</b> et laisse sélectionné <b>Via ID in name (recommended)</b> : les URLs GDSP ci-dessous sont déjà pré-remplies automatiquement dans <code>cm_content/content.json</code> !</li><li>Clique sur <b>Enregistrer / Save</b> (ou <code>Ctrl+S</code>) dans Content Manager : CM publie alors la fiche <code>content.json</code> et ajoute un court suffixe <code>x:…</code> au nom du serveur, puis lance le serveur (depuis CM ou ici).</li></ol><small style="display:block;margin-top:4px;color:#5d5b56">Alternative AssettoServer : si tu utilises <code>AssettoServer</code>, active simplement <code>EnableServerDetails: true</code> dans <code>cfg/extra_cfg.yml</code> (le fichier <code>cm_content/content.json</code> est déjà prêt).</small></div>`;
    }
  }
  const urlsHtml=urlList.length
    ?`<div style="margin-top:10px"><label style="display:block;font-weight:bold;font-size:12px;margin-bottom:4px">Liens directs enregistrés dans <code>cm_content/content.json</code> ${det.cmContentJsonExists?'<span class="tag" style="background:#e5f2e7;color:#2b5430">Fichier écrit sur le PC</span>':''} :</label><div style="display:flex;flex-direction:column;gap:4px">${urlList.map(u=>`<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;background:#faf7ef;border:1px solid #d9cdb8;padding:5px 8px;font-size:12px"><b style="min-width:58px">${esc(u.label)}</b> <code>${esc(u.id)}</code> <input type="text" readonly class="admin-input" value="${esc(u.url)}" onclick="this.select()" style="flex:1;min-width:220px;font-family:monospace;font-size:11.5px;padding:3px 6px"></div>`).join('')}</div><details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px;font-weight:bold">Voir le JSON généré (<code>cm_content/content.json</code>)</summary><textarea id="cm-missing-content-json" class="admin-input" rows="7" readonly style="margin-top:6px;font-family:monospace;font-size:12px">${esc(JSON.stringify(jsonObj,null,2))}</textarea><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px"><button type="button" class="btn secondary small" onclick="copyCmMissingContentJson()">📋 Copier content.json</button></div></details></div>`
    :'<p class="note" style="margin-top:8px">Aucun mod tiers publié pour l’instant (ou uniquement du contenu officiel Kunos). Clique sur « Empaqueter &amp; publier les ZIP » pour générer les archives et écrire <code>cm_content/content.json</code>.</p>';
  return `<table style="width:100%;margin-top:8px"><thead><tr><th>Type</th><th>Identifiant</th><th>Version</th><th>Statut</th></tr></thead><tbody>${rows}</tbody></table>${detailsBanner}${urlsHtml}`;
}
async function inspectCmMissingContent(){
  const id=document.getElementById('cm-server-select')?.value||'local1';
  const out=document.getElementById('cm-missing-content-out');if(!out)return;
  out.textContent='Vérification des mods du serveur…';
  try{
    const r=await apiGet('/api/server-manager/presets/'+encodeURIComponent(id)+'/missing-content');
    const data=await r.json();
    if(!r.ok)throw Error(data.error||'Inspection indisponible.');
    cmMissingContentState=data;
    out.innerHTML=renderCmMissingContentDetails(data);
  }catch(e){out.textContent=e.message||'Inspection indisponible.';}
}
async function publishCmMissingContent(){
  const id=document.getElementById('cm-server-select')?.value||'local1';
  const out=document.getElementById('cm-missing-content-out');if(!out)return;
  const checkbox=document.getElementById('cm-write-content-json');
  const writeJson=checkbox?!!checkbox.checked:true;
  out.textContent='Empaquetage ZIP des mods en cours (peut prendre quelques secondes selon la taille du circuit/voiture)…';
  try{
    const r=await apiPost('/api/server-manager/presets/'+encodeURIComponent(id)+'/missing-content/publish',{writeCmContentJson:writeJson});
    const data=await r.json();
    if(!r.ok)throw Error(data.error||'Empaquetage impossible.');
    cmMissingContentState=data;
    const msg=data.cmContentWritten
      ?'<p class="note" style="color:#3b6341"><b>✓ Archives ZIP publiées et fichier <code>cm_content/content.json</code> écrit dans le préréglage CM.</b> Il ne te reste plus qu’à activer <i>Provide extra details about the server… (Via ID in name)</i> puis cliquer sur <b>Save</b> dans Content Manager (voir encadré ci-dessous).</p>'
      :'<p class="note" style="color:#3b6341"><b>✓ Archives ZIP générées et publiées sur ton serveur GDSP.</b> (Active <code>GDSP_CM_WRITES_ENABLED=1</code> ou coche la case ci-dessus pour écrire automatiquement <code>cm_content/content.json</code> dans le préréglage.)</p>';
    out.innerHTML=msg+renderCmMissingContentDetails(data);
  }catch(e){out.textContent='Erreur : '+(e.message||'Empaquetage impossible.');}
}
async function clearCmMissingContent(scope){
  const selectedId=document.getElementById('cm-server-select')?.value||'local1';
  const targetId=scope==='all'?'all':selectedId;
  const label=scope==='all'?'les deux serveurs (CM 1 & CM 2)':(selectedId==='local1'?'Serveur CM 1':'Serveur CM 2');
  if(!confirm(`Supprimer toutes les archives ZIP de voitures et circuits enregistrées sur le serveur web pour ${label} ?\n(Tes dossiers d’installation Assetto Corsa content/cars et content/tracks restent évidemment intacts.)`))return;
  const out=document.getElementById('cm-missing-content-out');if(!out)return;
  const checkbox=document.getElementById('cm-write-content-json');
  const removeCmJson=checkbox?!!checkbox.checked:true;
  out.textContent='Suppression des archives ZIP publiées…';
  try{
    const url='/api/server-manager/presets/'+encodeURIComponent(targetId)+'/missing-content'+(removeCmJson?'?removeCmJson=1':'');
    const r=await authFetch(url,{method:'DELETE'});
    const data=await r.json().catch(()=>({}));
    if(!r.ok)throw Error(data.error||'Suppression impossible.');
    cmMissingContentState=null;
    out.innerHTML=`<p class="note" style="color:#3b6341"><b>✓ Archives ZIP vidées pour ${esc(label)}</b> (${esc(formatModBytes(data.freedBytes||0))} libérés${data.cmJsonRemoved?`, ${data.cmJsonRemoved} fichier(s) cm_content/content.json nettoyé(s)`:''}). Aucun mod n’est plus proposé en téléchargement.</p>`;
  }catch(e){out.textContent='Erreur : '+(e.message||'Suppression impossible.');}
}
async function copyCmMissingContentJson(){
  const ta=document.getElementById('cm-missing-content-json');
  if(!ta)return;
  ta.focus();ta.select();
  try{
    if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(ta.value);
    else if(document.execCommand)document.execCommand('copy');
  }catch(_){/* ignore */}
}
async function copyCmMissingContentIni(){
  const ta=document.getElementById('cm-missing-content-ini');
  if(!ta)return;
  ta.focus();ta.select();
  try{
    if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(ta.value);
    else if(document.execCommand)document.execCommand('copy');
  }catch(_){/* ignore */}
}
function injectCmMissingContentDraft(){
  const ini=String(cmMissingContentState?.cspContentIni||document.getElementById('cm-missing-content-ini')?.value||'').trim();
  const cspInput=document.querySelector('#cm-server-result [data-cm-csp], #cm-server-result [data-cm-csp-draft]');
  if(!ini)return alert('Publie d’abord les archives ZIP pour obtenir le bloc [CONTENT].');
  if(!cspInput)return alert('Clique d’abord sur « Consulter » ci-dessus pour ouvrir le brouillon du serveur, ou colle directement le bloc dans csp_extra_options.ini.');
  const existing=String(cspInput.value||'').replace(/\r\n?/g,'\n');
  const kept=[];let skip=false;
  for(const line of existing.split('\n')){
    if(/^;\s*---\s*Install missing content/i.test(line))continue;
    const m=line.match(/^\s*\[([^\]]+)\]\s*$/);
    if(m)skip=m[1].trim().toUpperCase()==='CONTENT';
    if(!skip)kept.push(line);
  }
  const prefix=kept.join('\n').trim();
  cspInput.value=(prefix?prefix+'\n\n':'')+ini+'\n';
  alert(cspInput.hasAttribute('data-cm-csp-draft')?'Bloc [CONTENT] préparé dans la zone CSP locale. Copie-le ensuite dans Content Manager.':'Bloc [CONTENT] inséré dans le brouillon Extra options CSP (pense à vérifier et enregistrer le brouillon).');
}
async function refreshCmInventoryButton(btn){
  const statusEl=document.getElementById('cm-inventory-quick-status');
  if(btn)btn.disabled=true;
  if(statusEl)statusEl.textContent='Lecture des dossiers cars et tracks…';
  try{
    const r=await apiGet('/api/server-manager/inventory');
    const data=await r.json();
    if(!r.ok)throw Error(data.error||'Inventaire indisponible.');
    // Si un brouillon est déjà ouvert, déclencher aussi son bouton interne pour rafraîchir ses menus sans perdre la saisie
    const innerBtn=document.getElementById('cm-refresh-inventory-btn');
    if(innerBtn)innerBtn.click();
    if(statusEl)statusEl.textContent=`✓ Inventaire à jour : ${(data.cars||[]).length} voiture(s) et ${(data.tracks||[]).length} circuit(s) détectés.`;
  }catch(e){
    if(statusEl)statusEl.textContent=e.message||'Inventaire indisponible.';
  }finally{if(btn)btn.disabled=false;}
}
function resetCmPresetView(){
  cmPresetRequest++;
  const res=document.getElementById('cm-server-result');
  if(res)res.textContent='';
  const slot=document.getElementById('cm-scripts-standalone-slot');
  if(slot&&!document.getElementById('cm-scripts-section'))slot.innerHTML=renderCmScriptsCatalog();
}
let pcUpdateCandidate=null;
function renderPcUpdateCard(){
  return `<section class="cm-card pc-update-card"><span class="cm-step">MISE À JOUR · PC SERVEUR</span><h3>Mettre à jour GDSP depuis le PC</h3><p>Vérifie la branche principale. La mise à jour du dépôt installe ensemble les fichiers PC et mobile ; une sauvegarde est créée avant le redémarrage.</p><button type="button" class="btn secondary" onclick="checkPcSiteUpdate(this)">Vérifier les mises à jour</button><div id="pc-site-update-status" class="note" role="status" aria-live="polite"></div></section>`;
}
async function checkPcSiteUpdate(button){
  const status=document.getElementById('pc-site-update-status');if(!status)return;
  button.disabled=true;status.textContent='Vérification de la branche principale…';pcUpdateCandidate=null;
  try{
    const response=await apiPost('/api/admin/mobile-update/check',{}),data=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(data.error||'Vérification indisponible.');
    if(!/^[a-f0-9]{40}$/.test(data.target))throw Error('Révision reçue invalide.');
    if(!data.available){status.textContent='Le PC est déjà à jour.';return;}
    pcUpdateCandidate=data.target;
    status.innerHTML=`<p>Version disponible : <b>${esc(data.target.slice(0,12))}</b>. Le site PC et mobile sera brièvement interrompu pendant la sauvegarde et le redémarrage.</p><form onsubmit="applyPcSiteUpdate(event)"><label>Clé de mise à jour <input name="key" type="password" autocomplete="off" required minlength="43" maxlength="43"></label><button class="btn" type="submit">Sauvegarder et installer</button></form><p class="note">N’installe pas de mise à jour pendant une course ou pendant qu’un autre administrateur modifie le site.</p>`;
  }catch(error){status.textContent=error.message||'Vérification indisponible.';}
  finally{button.disabled=false;}
}
async function applyPcSiteUpdate(event){
  event.preventDefault();const form=event.currentTarget,status=document.getElementById('pc-site-update-status');
  if(!pcUpdateCandidate||!form.elements.key.value)return;
  if(!confirm('Créer une sauvegarde puis installer la version '+pcUpdateCandidate.slice(0,12)+' ? Le site sera temporairement interrompu.'))return;
  const target=pcUpdateCandidate,key=form.elements.key.value;form.elements.key.value='';pcUpdateCandidate=null;
  status.textContent='Demande envoyée. Le PC sauvegarde puis installe la mise à jour…';
  try{const response=await apiPost('/api/admin/mobile-update/apply',{target,key}),data=await response.json().catch(()=>({}));if(!response.ok)throw Error(data.error||'Demande non confirmée.');status.textContent='Demande transmise. Le PC va redémarrer ; vérifie ensuite la version PC et mobile.';}
  catch(error){status.textContent='Demande non confirmée : '+(error.message||'erreur inconnue')+'. Si le site redémarre, attends et consulte l’état avant de réessayer.';}
}
// Replays .acreplay : l'écran d'envoi vit sur /replays (liste des fichiers du
// serveur + téléversement). L'administration ne fait que l'expliquer et y mener.
function renderReplaysAdmin(){
  return `<h2>Replays .acreplay</h2>`
    +`<p class="note">Les replays Assetto Corsa (<code>.acreplay</code>) sont des fichiers volumineux conservés sur le disque du serveur, hors base de données. L’envoi et la liste se font sur une page dédiée, avec ta session administrateur.</p>`
    +`<div class="panel" style="margin:14px 0"><div class="eyebrow">Envoi depuis ce PC</div><h3 style="margin:6px 0">Téléverser un replay</h3>`
    +`<ol class="note" style="margin:8px 0 12px 18px;line-height:1.7"><li>Ouvre la page <b>Replays</b> ci-dessous (session administrateur requise).</li><li>Choisis l’<b>événement</b>, la <b>manche</b> et la <b>course</b>.</li><li>Sélectionne le fichier <code>.acreplay</code> puis « Envoyer le replay ».</li></ol>`
    +`<p class="note" style="margin:0 0 12px">Le site renomme le fichier <code>&lt;événement&gt;-m&lt;manche&gt;-course-&lt;course&gt;.acreplay</code> : aucun renommage manuel. La limite est de 2 Go par fichier (variable <code>REPLAY_MAX_UPLOAD_BYTES</code>).</p>`
    +`<p><a class="btn" href="/replays" target="_blank" rel="noopener">Ouvrir la page Replays et l’envoi →</a></p></div>`
    +`<div class="panel"><div class="eyebrow">Côté serveur</div><h3 style="margin:6px 0">Où vont les fichiers</h3>`
    +`<p class="note" style="margin:0 0 8px">La page /replays indique en direct si les nouveaux envois sont autorisés. Le dossier dépend de <code>REPLAY_DIR</code> (Windows : <code>E:\\gdspreplay</code> par défaut ; sinon <code>data/replays/</code>).</p>`
    +`<p class="note" style="margin:0">Le bouton « activer / désactiver les nouveaux envois » est sur la page Replays ; il ne supprime aucun fichier existant, qui restent téléchargeables depuis l’onglet Replay des événements.</p></div>`;
}
// Carte « Accès direct » d'un onglet d'administration : un lien /admin?tool=…
// rouvre cet écran après connexion, sans passer par le menu.
function adminToolDirectLink(tool){
  const origin=(typeof location!=='undefined'&&location&&location.origin&&location.origin!=='null')?String(location.origin):'';
  const safe=ADMIN_LINK_TOOLS.includes(tool)?tool:'servers';
  return (origin||'')+'/admin?tool='+safe;
}
// Rétrocompatibilité : l'ancien nom servait uniquement à l'onglet Serveurs CM.
function adminServersDirectLink(){return adminToolDirectLink('servers')}
function renderAdminToolLinksCard(tool,{idPrefix='cm-servers',title='Lien vers cet écran',hint='',extra=''}={}){
  const prefix=esc(idPrefix),link='/admin?tool='+esc(tool);
  return `<section class="cm-card cm-links-card"><span class="cm-step">ACCÈS DIRECT</span><h3>${esc(title)}</h3>`
    +`<p>Un raccourci pour rouvrir cette page après connexion : <code>${link}</code>. Le lien n’ouvre que cet onglet d’administration, aucune donnée ni commande serveur.</p>`
    +`<div class="cm-actions"><button type="button" class="btn secondary small" onclick="copyAdminToolLink('${esc(tool)}','${prefix}',this)">Copier le lien</button><code id="${prefix}-direct-link">${link}</code></div>`
    +`<p class="note" style="margin-top:10px" role="status" id="${prefix}-direct-status"></p>`
    +`<p class="note" style="margin-top:10px">${esc(extra||'Aucun réglage n’est appliqué depuis ce lien : il ouvre l’écran, rien de plus.')}</p></section>`;
}
function renderServersLinksCard(){
  return renderAdminToolLinksCard('servers',{idPrefix:'cm-servers',extra:'Le reste est ici : préréglages, état des serveurs, contenu manquant et scripts CSP. Aucune commande n’est lancée sans confirmation.'});
}
function renderRaceControlLinksCard(){
  return renderAdminToolLinksCard('race-control',{idPrefix:'cm-race-control',extra:'Le configurateur ci-dessus s’ouvre dans un nouvel onglet. Teste toute modification hors course officielle.'});
}
function copyAdminToolLink(tool,prefix,button){
  const link=adminToolDirectLink(tool),status=document.getElementById(prefix+'-direct-status'),shown=document.getElementById(prefix+'-direct-link');
  // Repli sans presse-papiers : le lien complet devient sélectionnable sur place,
  // pour un copier manuel qui ne dépend d'aucune permission navigateur.
  const done=ok=>{
    if(!ok&&shown){shown.textContent=link;if(window.getSelection&&document.createRange){const range=document.createRange();range.selectNodeContents(shown);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);}}
    if(status)status.textContent=ok?'Lien copié : '+link:(shown?'Lien sélectionné : copie-le avec Ctrl+C.':'Lien : '+link);
    if(button){const before=button.textContent;button.textContent=ok?'Copié !':(shown?'Ctrl+C':before);setTimeout(()=>{button.textContent=before},1400)}
  };
  try{
    if(navigator.clipboard?.writeText)navigator.clipboard.writeText(link).then(()=>done(true),()=>done(false));
    else done(false);
  }catch(_){done(false)}
}
function renderServersAdmin(){
  return `<div class="cm-dashboard"><div class="cm-intro"><div><span class="cm-kicker">GESTION LOCALE · ASSETTO CORSA</span><h2>Serveurs Content Manager</h2><p>Consulte les préréglages et prépare tes changements en brouillon.</p></div></div><div class="cm-dashboard-grid"><section class="cm-card"><span class="cm-step">01 / CONFIGURATION</span><h3>Choisir un serveur</h3><p>Charge son préréglage pour modifier le circuit, les séances et les options.</p><div class="cm-actions" style="flex-wrap:wrap;gap:8px"><label for="cm-server-select" class="cm-sr-only">Serveur sélectionné</label><select id="cm-server-select" onchange="resetCmPresetView()"><option value="local1">Serveur CM 1</option><option value="local2">Serveur CM 2</option></select><button type="button" class="btn" onclick="loadCmPreset()">Consulter</button><button type="button" class="btn secondary" onclick="refreshCmInventoryButton(this)">⟳ Actualiser voitures &amp; circuits</button></div><div id="cm-inventory-quick-status" class="note" style="margin-top:8px" role="status"></div></section><section class="cm-card"><span class="cm-step">02 / CONTRÔLE</span><h3>État des serveurs</h3><p>Vérifie les deux instances avant toute commande.</p><button type="button" class="btn secondary" onclick="loadCmStatus()">Vérifier l’état des serveurs</button><div id="cm-server-status" class="cm-status" role="status">État non vérifié</div><button type="button" class="btn secondary" onclick="checkCmPreflight(this)">Vérifier la configuration avant démarrage</button><div id="cm-preflight" class="cm-preflight" role="status" aria-live="polite"></div><div class="cm-actions"><button type="button" class="btn secondary" onclick="cmControl('start')">Démarrer le serveur sélectionné</button><button type="button" class="btn secondary" onclick="cmControl('stop')">Arrêter le serveur sélectionné</button><button type="button" class="btn secondary" onclick="cmRecoverStopped()">Débloquer un lancement en attente (serveur arrêté)</button></div></section></div>${renderServersLinksCard()}${renderCmMissingContentPanel()}<div id="cm-scripts-standalone-slot">${renderCmScriptsCatalog()}</div><p class="cm-warning"><b>Prudence :</b> le lancement direct acServer peut différer d’un lancement depuis Content Manager et ne garantit pas le chargement de toutes ses options ou fonctions. L’arrêt cible le processus identifié. Vérifie l’état après chaque commande. Toute modification de préréglage nécessite une confirmation et une sauvegarde.</p><div id="cm-server-result"></div></div>`;
}
async function checkCmPreflight(button){
  const id=document.getElementById('cm-server-select')?.value,target=document.getElementById('cm-preflight');
  if(!['local1','local2'].includes(id)||!target)return;
  const name=id==='local1'?'Serveur CM 1 · SERVER_00':'Serveur CM 2 · SERVER_01';
  button.disabled=true;target.innerHTML='<p>Vérification de la racine, du préréglage et de l’état du serveur…</p>';
  let presetOk=false,state=null,csp=null,error='';
  try{
    const [presetResponse,stateResponse,cspResponse]=await Promise.all([
      apiGet('/api/server-manager/presets/'+id),apiGet('/api/server-manager/state'),apiGet('/api/server-manager/presets/'+id+'/csp')
    ]);
    const preset=await presetResponse.json().catch(()=>({}));state=await stateResponse.json().catch(()=>({}));csp=await cspResponse.json().catch(()=>({}));
    presetOk=presetResponse.ok&&preset?.id===id;
    if(!presetOk)error=preset.error||'Préréglage illisible.';
    else if(!stateResponse.ok||!state.available)error=state.error||state.reason||'État du processus indisponible.';
  }catch(e){error=e.message||'Vérification indisponible.';}
  const processState=state?.servers?.[id],stateLabel=processState==='stopped'?'Arrêté':processState==='running'?'En cours':'Inconnu';
  const lines=[
    `<li class="${presetOk?'ok':'warn'}"><b>${presetOk?'✓':'!'} ${esc(name)}</b> · ${presetOk?'fichiers du préréglage lisibles':esc(error||'lecture impossible')}</li>`,
    `<li class="${state?.available?'ok':'warn'}"><b>${state?.available?'✓':'!'} Racine GDSP ${state?.available?'configurée; chemin masqué':'indisponible ou non configurée'}</b>${state?.available?' · lecture du processus disponible':''}</li>`,
    `<li class="${processState==='stopped'?'ok':'warn'}"><b>${processState==='stopped'?'✓':'!'} Serveur : ${esc(stateLabel)}</b>${processState==='running'?' · arrête-le avant toute modification du préréglage.':''}</li>`,
    `<li class="${csp?.available?'ok':'warn'}"><b>${csp?.available?'✓':'!'} Options CSP d’accueil</b> · ${csp?.available?'fichier reconnu':'non confirmées par GDSP; vérifie dans Content Manager'}</li>`
  ];
  lines.push('<li class="manual"><b>Réglages CM à confirmer manuellement :</b> la capture montre « Update server’s data automatically before starting server » coché, « Copy server configuration to cfg folder before starting » décoché et « Search for missing content » sur « Original and ported ». GDSP ne lit pas ces cases : vérifie qu’elles correspondent au comportement voulu.</li>');
  target.innerHTML=`<div class="cm-preflight-title">Contrôle préalable · ${esc(name)}</div><ul>${lines.join('')}</ul><p class="note">GDSP vérifie les fichiers lisibles et l’état du processus. Il ne peut pas lire les cases de réglage affichées dans Content Manager.</p>`;
  button.disabled=false;
}
let cmStatusRequest=0;
async function loadCmStatus(){
  const el=document.getElementById('cm-server-status');if(!el)return;
  const request=++cmStatusRequest;el.textContent='Vérification…';
  try{
    const r=await apiGet('/api/server-manager/state');const data=await r.json();
    if(request!==cmStatusRequest||!document.getElementById('cm-server-status'))return;
    const target=document.getElementById('cm-server-status');
    if(!r.ok||!data.available){target.textContent=data.error||data.reason||'État indisponible.';return;}
    const label=(id,s)=>{
      const state=s==='running'?'en cours':s==='stopped'?'arrêté':'état inconnu';
      return state+(data.pending?.[id]&&s==='stopped'?' · démarrage en attente : utiliser le déblocage après vérification':'');
    };
    target.textContent='Serveur CM 1 : '+label('local1',data.servers?.local1)+' · Serveur CM 2 : '+label('local2',data.servers?.local2);
  }catch(e){if(request===cmStatusRequest&&document.getElementById('cm-server-status'))document.getElementById('cm-server-status').textContent='Vérification indisponible.';}
}
async function cmRecoverStopped(){
  const id=document.getElementById('cm-server-select')?.value;
  if(!['local1','local2'].includes(id))return;
  const name=id==='local1'?'Serveur CM 1':'Serveur CM 2';
  if(!confirm('Le site va revérifier '+name+' sur le PC. Le blocage ne sera retiré que si le serveur est identifié comme arrêté. Continuer ?'))return;
  const el=document.getElementById('cm-server-status');if(el)el.textContent='Vérification et déblocage…';
  try{
    const r=await apiPost('/api/server-manager/presets/'+encodeURIComponent(id)+'/reconcile-stopped',{confirmation:id});
    const data=await r.json();if(!r.ok)throw Error(data.error||'Déblocage refusé.');
    if(el)el.textContent=data.message;
  }catch(e){if(el)el.textContent=e.message||'Déblocage refusé.';}
}
async function cmControl(action){
  const id=document.getElementById('cm-server-select')?.value;
  if(!['local1','local2'].includes(id)||!['start','stop'].includes(action))return;
  const name=id==='local1'?'Serveur CM 1':'Serveur CM 2';
  const warning=action==='start'?'Démarrer '+name+' directement avec acServer ? Ferme d’abord Content Manager. Ce démarrage peut omettre des options ou services CM.':'Arrêter '+name+' maintenant ?';
  if(!confirm(warning))return;
  const el=document.getElementById('cm-server-status');if(el)el.textContent='Commande en cours…';
  try{
    const endpoint='/api/server-manager/presets/'+encodeURIComponent(id)+'/'+action;
    let r=await apiPost(endpoint,{confirmation:id,directLaunch:action==='start'});
    let data=await r.json();
    if(action==='start'&&data.code==='CM_PLUGIN_TEST_CONFIRM'){
      if(!confirm('Essai exceptionnel pour '+name+' : le plugin interne Content Manager NE sera PAS lancé. Ses fonctions peuvent manquer. Les ports et les fichiers ne seront pas modifiés. Continuer pour ce lancement seulement ?')){if(el)el.textContent='Lancement annulé.';return;}
      if(document.getElementById('cm-server-select')?.value!==id){if(el)el.textContent='Sélection modifiée : lancement annulé.';return;}
      r=await apiPost(endpoint,{confirmation:id,directLaunch:true,withoutCmPlugin:true});data=await r.json();
    }
    if(!r.ok)throw Error(data.error||'Commande non confirmée.');
    if(el)el.textContent=data.message;
  }catch(e){if(el)el.textContent=e.message||'Commande non confirmée.';}
}
let cmPresetRequest=0;
async function loadCmPreset(){
  const select=document.getElementById('cm-server-select'),result=document.getElementById('cm-server-result');
  if(!select||!result)return;
  const id=select.value,request=++cmPresetRequest;result.textContent='Chargement…';
  try{
    const r=await apiGet('/api/server-manager/presets/'+encodeURIComponent(id));
    const data=await r.json();
    if(!document.getElementById('cm-server-result')||request!==cmPresetRequest||document.getElementById('cm-server-select')?.value!==id)return;
    if(!r.ok)throw Error(data.error||'Préréglage indisponible.');
    let inventory=null;
    try{const ir=await apiGet('/api/server-manager/inventory');if(ir.ok)inventory=await ir.json();}catch(e){/* brouillon possible sans inventaire */}
    try{const cr=await apiGet('/api/server-manager/presets/'+encodeURIComponent(id)+'/csp');if(cr.ok)data.cspWelcome=await cr.json();}catch(e){/* indisponible */}
    if(request!==cmPresetRequest||document.getElementById('cm-server-select')?.value!==id)return;
    const target=document.getElementById('cm-server-result');if(!target)return;
    if(!window.gdspServerEditor)throw Error('Interface indisponible. Recharge la page.');
    target.innerHTML=window.gdspServerEditor.render(data,inventory,eventContext);
    const cspPanel=[...target.querySelectorAll('details.cm-settings-panel')].find(panel=>panel.querySelector('summary')?.textContent.includes('Options CSP et scripts'));
    const cspContent=cspPanel?.querySelector('.cm-settings-content');
    if(cspContent){
      const standaloneSlot=document.getElementById('cm-scripts-standalone-slot');
      if(standaloneSlot)standaloneSlot.innerHTML='';
      cspContent.insertAdjacentHTML('beforeend',renderCmScriptsCatalog());
    }
    window.gdspServerEditor.attach(target,inventory,data,async body=>{
      const response=await apiPost('/api/server-manager/presets/'+encodeURIComponent(id)+'/preview',body);
      const result=await response.json();if(!response.ok)throw Error(result.error||'Vérification impossible.');return result;
    },async body=>{
      const response=await apiPost('/api/server-manager/presets/'+encodeURIComponent(id)+'/save',body);
      const result=await response.json();if(!response.ok)throw Error(result.error||'Enregistrement impossible.');return result;
    },id,eventContext,async()=>{
      const ir=await apiGet('/api/server-manager/inventory');
      const fresh=await ir.json();if(!ir.ok)throw Error(fresh.error||'Inventaire indisponible.');return fresh;
    });
  }catch(e){if(request===cmPresetRequest&&document.getElementById('cm-server-select')?.value===id){const el=document.getElementById('cm-server-result');if(el)el.textContent=e.message;}}
}
// L'URL garde l'onglet ouvert quand il vient d'un lien direct (/admin?tool=…) :
// un rechargement ou un favori retombe sur le même écran, sans toucher aux
// liens vers un événement.
function syncAdminToolUrl(tool){
  if(!window.history||!window.location)return;
  const path=window.location.pathname;
  if(!['/admin','/mobile/admin'].includes(path))return;
  // Onglet hors lien direct : l'ancien ?tool= est retiré pour ne pas rouvrir
  // le mauvais écran au rechargement.
  const linked=['servers','telemetry','race-control','general'].includes(tool);
  window.history.replaceState({},'',linked?path+'?tool='+encodeURIComponent(tool):path);
}
function adminTabs(x){cmPresetRequest++;cmStatusRequest++;adminTab=x;syncAdminToolUrl(x);render()}
// Onglets atteignables par un lien direct /admin?tool=… (mêmes entrées que le
// menu Administration) : les liens partagés n'ouvrent que ces écrans connus.
const ADMIN_LINK_TOOLS=['desk','general','telemetry','servers','race-control'];
// Lit /admin?tool=servers et renvoie l'onglet demandé, sinon ''.
function adminToolFromQuery(search){
  try{
    const value=new URLSearchParams(String(search||'')).get('tool');
    return ADMIN_LINK_TOOLS.includes(value)?value:'';
  }catch(_){return '';}
}

// Event creation (multi only)
async function createEventPrompt(){
  const name=prompt('Nom du championnat/open (ex: Open de Spa 2026) ?');if(!name)return;
  const kindIn=prompt('Type : "championship", "endurance", "cup", "annual", "open", "fiesta", "trackday" ou "archive" ?','open');
  if(!kindIn)return;
  const kind=kindIn.trim().toLowerCase();
  if(!EVENT_KIND_MAP[kind])return alert('Type invalide.');
  const slugIn=prompt('Identifiant URL (lettres minuscules, chiffres, tirets, ex: open-spa-2026) ?',name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,''));if(!slugIn)return;
  const defaultCoef=eventKindMeta(kind).coef;
  const coefS=prompt('Coefficient global (1 = championnat/endurance/course annuelle, 0.75 = cup, 0.5 = open, 0 = fiesta/trackday) ?',String(defaultCoef));
  if(coefS===null)return;
  const parsedCoef=Number(String(coefS).replace(',','.').trim());
  const globalCoef=(String(coefS).trim()!==''&&Number.isFinite(parsedCoef)&&parsedCoef>=0)?parsedCoef:defaultCoef;
  const scaleS=prompt('Barème (points de la 1re à la 28e place, séparés par des virgules) ?','41,38,35,32,30,28,26,24,22,20,18,17,16,15,14,13,12,11,10,9,8,7,6,5,4,3,2,1');
  if(scaleS===null)return;
  const scale=String(scaleS).split(/[,;\s–-]+/).filter(Boolean).map(Number).filter(x=>Number.isFinite(x)&&x>=0).slice(0,28);
  if(!scale.length)return alert('Barème invalide : indique au moins une valeur de points.');
  const long2=confirm('Les courses d\'1 heure (une seule course par manche) donnent-elles le double de points ? OK=oui');
  const jokerOn=confirm('Activer le classement Joker (meilleures manches retenues) ? OK=oui, Annuler = sans Joker');
  const joker=jokerOn?(+prompt('Nombre de meilleures manches retenues pour le Joker (0 = toutes les manches) ?','5')||0):0;
  const fastestLap=Math.max(0,Math.round(+prompt('Bonus meilleur tour en course : points ajoutés au championnat par course (0 = aucun, 1 = +1 pt) ?','0')||0));
  const cfg={pointsScale:scale,polePoints:1,fastestLapPoints:fastestLap,doubleLongRaces:long2,longRaceMinutes:60,minPercentDistance:0.75,jokerCount:joker,jokerEnabled:jokerOn,globalCoef};
  // Lire les cases au dernier moment : elles représentent exactement le plateau
  // choisi pour ce nouvel événement, sans dépendre d'une ancienne sélection.
  const chosenMods=readLocalModSelection()||{version:1,cars:[],track:null,tracks:[]};
  const chosenTracks=Array.isArray(chosenMods.tracks)&&chosenMods.tracks.length?chosenMods.tracks:(chosenMods.track?[chosenMods.track]:[]);
  const plannedDate=document.getElementById('local-mod-date')?.value||'';

  const localImports=[];
  let localCircuitError='';
  if(chosenTracks.length){
    const statusEl=document.getElementById('event-poster-status');
    if(statusEl){statusEl.style.color='#132d35';statusEl.textContent='⏳ Lecture des fichiers locaux du circuit…';}
    for(const trk of chosenTracks){
      try{localImports.push(await requestLocalCircuitImport(trk,plannedDate,1));}
      catch(error){if(!localCircuitError)localCircuitError=error.message||String(error);}
    }
  }

  try{await importSelectedLiveries(chosenMods.cars);}catch(error){return alert('Création interrompue : '+error.message);}
  markEventSlugDeleted(slugIn,false);
  const initialData={};
  if(chosenMods&&(chosenMods.cars.length||chosenTracks.length)){
    initialData.modSelection=chosenMods;
    if(chosenMods.cars.length){
      initialData.eventInfo={car:chosenMods.cars.map(c=>c.name).join(' / ')};
      initialData.carSheets=chosenMods.cars.map(localCarSnapshot);
    }
    if(plannedDate&&chosenTracks.length){
      initialData.customCalendar={[plannedDate]:mergeCalendarRoundTracks(null,chosenTracks.map(t=>({track:t.trackId,layout:t.layoutId,trackName:t.name})))};
    }
    const importedRounds=localImports.filter(x=>x&&x.round).map(x=>({...x.round,round:1,label:'M1'}));
    if(importedRounds.length){
      initialData.circuitRounds=importedRounds;
    }
  }
  const r=await apiPost('/api/events',{slug:slugIn,name,kind,pointsConfig:cfg,data:initialData});
  const j=await r.json().catch(()=>({}));
  if(!r.ok)return alert('Erreur : '+(j.error||r.status));
  localModQueuedTracks=[];localModQueuedSlug=slugIn;
  // Reload events list
  const lst=await apiGet('/api/events');const lj=await lst.json().catch(()=>({}));if(Array.isArray(lj.events))events=filterEventsList(lj.events);
  await switchEvent(slugIn);
  let message='Événement créé. Tu peux maintenant importer ses JSON.';
  if(chosenTracks.length){
    const firstImport=localImports.find(x=>x&&x.round)||localImports[0]||null;
    if(firstImport?.round){
      const countTxt=localImports.filter(x=>x&&x.round).length>1?`${localImports.filter(x=>x&&x.round).length} fiches Circuit importées automatiquement pour M1.`:(firstImport.round.technicalUnavailable?'Une fiche Circuit partielle avec les métadonnées disponibles a été enregistrée.':'La fiche Circuit locale a été importée automatiquement.');
      message=`Événement créé. ${countTxt}${localCircuitImportDetails(firstImport)} Tu peux maintenant importer les résultats JSON.`;
    }else{
      const warning=localCircuitImportIssue(firstImport,localCircuitError);
      message=`Événement créé. La fiche Circuit n’a pas pu être importée (${warning}).${plannedDate?' L’entrée au calendrier est conservée.':''}`;
    }
  }
  alert(message);
}
async function renameEvent(slug){
  if(!adminAuth||!backendMulti||!slug)return;
  const listed=events.find(e=>e.slug===slug);
  const currentName=(listed&&listed.name)||(eventContext&&eventContext.slug===slug&&eventContext.name)||slug;
  const entered=prompt('Nouveau titre de l’événement (son identifiant URL ne changera pas) :',currentName);
  if(entered===null)return;
  const name=String(entered).trim();
  if(!name||name.length>120){alert('Le titre doit contenir entre 1 et 120 caractères.');return;}
  try{
    const response=await apiPut('/api/events/'+encodeURIComponent(slug),{name});
    const result=await response.json().catch(()=>({}));
    if(!response.ok){alert(result.error||('HTTP '+response.status));return;}
    if(listed){listed.name=name;listed.updated_at=new Date().toISOString();}
    else events.push({slug,name,kind:'championship',updated_at:new Date().toISOString()});
    if(currentSlug===slug&&eventContext&&eventContext.slug===slug)eventContext.name=name;
    render();
    const status=document.getElementById('event-poster-status');
    if(status)status.textContent=`✓ Titre mis à jour : ${name} (identifiant URL conservé : ${slug}).`;
  }catch(error){alert('Modification du titre impossible : '+(error.message||error));}
}
async function deleteEvent(slug){
  if(!backendMulti||!slug)return;
  const evObj=events.find(e=>e.slug===slug)||(eventContext&&eventContext.slug===slug?eventContext:{slug,name:slug});
  if(!confirm(`Supprimer DÉFINITIVEMENT "${evObj.name||slug}" du serveur ? Cette action est irréversible.`))return;
  const hdrs={'Content-Type':'application/json'};
  if(slug===LEGACY_DEFAULT_SLUG){
    // L'événement legacy ("International Series Lola T290 — 2026") est recréé au démarrage du backend
    // si sa ligne est absente de PostgreSQL (ON CONFLICT DO NOTHING). On conserve donc une tombe
    // (_deleted:true) en base et on vide l'ancienne table championship pour qu'il ne revienne jamais.
    const tombCfg=Object.assign({},DEFAULT_POINTS,{_deleted:true});
    const putRes=await authFetch('/api/events/'+encodeURIComponent(slug),{
      method:'PUT',headers:hdrs,body:JSON.stringify({kind:'archive',pointsConfig:tombCfg})
    }).catch(()=>null);
    await apiPost('/api/events/'+encodeURIComponent(slug)+'/data',{_deleted:true,sessions:[],penMap:{},manualDrivers:null,customCalendar:null}).catch(()=>null);
    await apiPost('/api/save-championship',{_reset:true,_deleted:true,sessions:[],penMap:{},manualDrivers:null,customCalendar:null}).catch(()=>null);
    if(!putRes||putRes.status===404){
      const delRes=await authFetch('/api/events/'+encodeURIComponent(slug),{method:'DELETE',headers:{}});
      if(!delRes.ok&&delRes.status!==404){
        const dj=await delRes.json().catch(()=>({}));
        return alert('Erreur : '+(dj.error||delRes.status));
      }
    }else if(!putRes.ok){
      const pj=await putRes.json().catch(()=>({}));
      return alert('Erreur : '+(pj.error||putRes.status));
    }
  }else{
    const r=await authFetch('/api/events/'+encodeURIComponent(slug),{method:'DELETE',headers:{}});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)return alert('Erreur : '+(j.error||r.status));
  }
  markEventSlugDeleted(slug,true);
  if(localStorage.getItem('gdsp_last_event')===slug)localStorage.removeItem('gdsp_last_event');
  events=events.filter(e=>e.slug!==slug);
  if(currentSlug===slug){
    const next=events.find(e=>e.kind==='championship')||events.find(e=>e.kind!=='archive')||events[0];
    if(next){
      try{await loadEvent(next.slug)}catch(e){currentSlug=null;eventContext=null;sessions.length=0;penMap={};}
    }else{
      currentSlug=null;eventContext=null;sessions.length=0;penMap={};
    }
  }
  if(page!=='admin')page='accueil';
  render();
}
async function deleteCurrentEvent(){
  if(!backendMulti||!currentSlug)return;
  await deleteEvent(currentSlug);
}

let globalExclusionsWarning='';
async function saveGlobalHidden(){
  if(!adminAuth)return false;
  localStorage.setItem('gdsp_global_hidden',JSON.stringify(globalHidden));
  try{
    const r=await apiPut('/api/global-exclusions',{ids:globalHidden});
    if(!r.ok)throw Error('HTTP '+r.status);
    globalExclusionsWarning='';return true;
  }catch(e){
    globalExclusionsWarning='Exclusions modifiées localement, mais sauvegarde serveur non confirmée. Réessaie avant de fermer cette page.';
    alert(globalExclusionsWarning);return false;
  }
}
async function loadGlobalHidden(){
  try{
    const r=await authFetch('/api/global-exclusions',{cache:'no-store'});
    if(!r.ok)throw Error('HTTP '+r.status);
    const j=await r.json();
    if(!j||!j.ids||typeof j.ids!=='object'||Array.isArray(j.ids))throw Error('Format invalide');
    globalHidden=j.ids;globalExclusionsWarning='';
    localStorage.setItem('gdsp_global_hidden',JSON.stringify(globalHidden));return;
  }catch(e){globalExclusionsWarning='Exclusions serveur indisponibles : copie locale utilisée, classement potentiellement incomplet.';}
  try{globalHidden=JSON.parse(localStorage.getItem('gdsp_global_hidden')||'{}')}catch(e){globalHidden={}}
}
async function toggleGlobalHidden(id,hide){
  if(!adminAuth)return;
  if(hide)globalHidden[id]=true;else delete globalHidden[id];
  await saveGlobalHidden();render();
}
// ---------- Annuaire pilotes : nationalités communes à tous les événements ----------
// Liste globale (aucune nationalité dans les résultats AC/AH : saisie administrateur),
// sauvegardée sur le serveur (/api/global-drivers) et partagée entre les administrateurs.
let globalDriverRegistry={},globalDriversWarning='';
function sanitizeGlobalDrivers(map){
  const out={};
  for(const [id,entry] of Object.entries(map&&typeof map==='object'&&!Array.isArray(map)?map:{})){
    if(typeof id!=='string'||!id||id.length>120||!entry||typeof entry!=='object'||Array.isArray(entry))continue;
    const code=String(entry.nationality||'').trim().toUpperCase();
    if(!/^[A-Z]{2}$/.test(code)||!eventFlagCodes.has(code))continue;
    out[id]={nationality:code};
    if(typeof entry.name==='string'&&entry.name.trim())out[id].name=entry.name.trim().slice(0,120);
  }
  return out;
}
async function loadGlobalDrivers(){
  try{
    const r=await authFetch('/api/global-drivers',{cache:'no-store'});
    if(!r.ok)throw Error('HTTP '+r.status);
    const j=await r.json();
    if(!j||!j.drivers||typeof j.drivers!=='object'||Array.isArray(j.drivers))throw Error('Format invalide');
    globalDriverRegistry=sanitizeGlobalDrivers(j.drivers);globalDriversWarning='';
    localStorage.setItem('gdsp_global_drivers',JSON.stringify(globalDriverRegistry));return;
  }catch(e){globalDriversWarning='Annuaire pilotes serveur indisponible : copie locale utilisée, drapeaux potentiellement incomplets.';}
  try{globalDriverRegistry=sanitizeGlobalDrivers(JSON.parse(localStorage.getItem('gdsp_global_drivers')||'{}'))}catch(e){globalDriverRegistry={}}
}
async function saveGlobalDrivers(){
  if(!adminAuth)return false;
  localStorage.setItem('gdsp_global_drivers',JSON.stringify(globalDriverRegistry));
  try{
    const r=await apiPut('/api/global-drivers',{drivers:globalDriverRegistry});
    if(!r.ok)throw Error('HTTP '+r.status);
    globalDriversWarning='';return true;
  }catch(e){
    globalDriversWarning='Nationalités modifiées localement, mais sauvegarde serveur non confirmée. Réessaie avant de fermer cette page.';
    return false;
  }
}
async function toggleGlobalDriverReload(){await loadGlobalDrivers();render()}
function globalDriversStatus(){
  return globalDriversWarning?`<div class="panel" role="alert"><p>${esc(globalDriversWarning)}</p><button class="btn secondary" onclick="toggleGlobalDriverReload()">Relire le serveur</button>${adminAuth?'<button class="btn secondary" onclick="saveGlobalDrivers().then(()=>render())">Réessayer la sauvegarde locale vers le serveur</button>':''}</div>`:'';
}
// Tous les pilotes de tous les événements (résultats + inscrits AssettoHosting), par identifiant :
// l'identifiant des résultats est le même d'un événement à l'autre pour un même pilote ; les inscrits
// sans résultat ont l'identifiant synthétique des fiches pilotes (eventDrivers()).
function allEventsDriverDirectory(){
  const map=new Map(),names=new Set();
  for(const ev of events){
    const data=ev&&ev.data&&typeof ev.data==='object'?ev.data:{},manual=data.manualDrivers&&typeof data.manualDrivers==='object'?data.manualDrivers:{};
    for(const s of (Array.isArray(data.sessions)?data.sessions:[]))for(const r of ((s&&Array.isArray(s.results))?s.results:[])){
      if(!r||typeof r.id!=='string'||!r.id||r.id.length>120)continue;
      const m=manual[r.id],entry=map.get(r.id)||{id:r.id,name:'',team:'',events:[]};
      entry.name=m&&m.name?String(m.name):(r.name?String(r.name):entry.name);
      if(entry.name)names.add(entry.name.trim().toLocaleLowerCase('fr'));
      if(!entry.events.includes(ev.slug))entry.events.push(ev.slug);
      if((m&&m.team)||r.team)entry.team=String((m&&m.team)||r.team||'');
      map.set(r.id,entry);
    }
  }
  for(const ev of events){
    const data=ev&&ev.data&&typeof ev.data==='object'?ev.data:{},entrants=GDSPEntrantRoles.drivers(Array.isArray(data.ahEntrants)?data.ahEntrants:[]);
    for(const e of entrants){
      const name=String(e&&e.name||'').trim(),key=name.toLocaleLowerCase('fr');
      if(!name||names.has(key))continue;
      const id='ah-entrant-'+shaShort(key),entry=map.get(id)||{id,name,team:String(e.team||''),events:[]};
      if(!entry.events.includes(ev.slug))entry.events.push(ev.slug);
      map.set(id,entry);
    }
  }
  return [...map.values()].sort((a,b)=>a.name.localeCompare(b.name,'fr'));
}
function eventNameOf(slug){const ev=events.find(x=>x.slug===slug);return ev&&ev.name?ev.name:slug}
function filterDriverDirectory(query){
  const q=String(query||'').trim().toLocaleLowerCase('fr');
  for(const row of document.querySelectorAll('#adm-driverdir-rows tr[data-search]'))row.hidden=!!q&&!row.dataset.search.includes(q);
}
function renderDriverDirectory(){
  const loading=!!events.length&&events.some(ev=>!ev.__loaded);
  if(loading)loadAllEventsData().then(ok=>{if(adminTab==='driverdir'&&ok)render()}).catch(()=>{});
  const drivers=allEventsDriverDirectory(),withFlag=drivers.filter(d=>driverNationality(d.id)).length;
  const rows=drivers.map(d=>`<tr data-search="${esc((d.name+' '+(d.team||'')+' '+d.id).toLocaleLowerCase('fr'))}"><td>${driverFlag(d.id)}<b>${esc(d.name)}</b></td><td>${d.team?esc(d.team):'<span class="muted">—</span>'}</td><td>${d.events.map(s=>esc(eventNameOf(s))).join(' · ')}</td><td>${driverNationalityField(d)}</td></tr>`).join('');
  return `${globalDriversStatus()}<h2>Annuaire des pilotes</h2><p class="note">Tous les pilotes de tous les événements, dans une liste <b>indépendante des événements</b>. Les résultats Assetto Corsa / AssettoHosting ne contiennent aucune nationalité : renseigne le code pays (deux lettres, ex. FR, BE, IT, CH, CA, GB, US) puis <b>🌍 Nationalité</b> ; le drapeau s'affiche partout (classements, résultats, vignettes, fiches, site et mobile). Un champ vidé retire le drapeau. La liste est <b>sauvegardée sur le serveur</b> et partagée entre les administrateurs.</p>${loading?'<p class="note">Chargement des événements… la liste se complète automatiquement.</p>':''}<p class="note">${drivers.length} pilote(s) · ${withFlag} nationalité(s) renseignée(s)</p>${driverNationalityDatalist()}<p class="controls"><input type="search" aria-label="Filtrer l’annuaire" placeholder="Filtrer par nom, équipe ou identifiant" oninput="filterDriverDirectory(this.value)"></p>${drivers.length?`<div class="table-wrap"><table><thead><tr><th>Pilote</th><th>Équipe</th><th>Événements</th><th>Nationalité</th></tr></thead><tbody id="adm-driverdir-rows">${rows}</tbody></table></div>`:'<p class="note">Aucun pilote : importe d’abord des résultats ou des inscrits AssettoHosting.</p>'}`;
}
// ---------- Mise en page : vignettes des fiches PNG et de la grille Pilotes ----------
// Réglages numériques bornés, servis par /api/layout-settings (lecteurs : tous les visiteurs,
// écriture : administrateurs). Variables CSS --pilot-* lues par assets/pilot-grid.css.
const LAYOUT_RULES={png:{podiumThumbW:{min:80,max:200,def:150,label:'largeur de la vignette du podium'},podiumThumbH:{min:40,max:90,def:80,label:'hauteur de la vignette du podium'},tableThumbW:{min:60,max:160,def:100,label:'largeur des miniatures du tableau'}},pilots:{columns:{min:2,max:8,def:5,label:'nombre de vignettes par ligne'},ratio:{min:1.4,max:3.4,def:2.4,step:0.1,label:'format de la vignette (largeur ÷ hauteur)'},padding:{min:0,max:40,def:14,label:'marge autour de la voiture'}},site:{sheetCarW:{min:200,max:900,def:500,label:'largeur maximale de la voiture dans la fiche pilote (px)'},rankingThumbW:{min:60,max:500,def:140,label:'largeur de la miniature Voiture des classements (px)'},entrantsThumbW:{min:64,max:240,def:128,label:'largeur de la livrée dans Pilotes engagés (px)'}}};
function layoutDefaults(){const out={};for(const [g,rules] of Object.entries(LAYOUT_RULES)){out[g]={};for(const [k,r] of Object.entries(rules))out[g][k]=r.def;}return out;}
let layoutSettings=layoutDefaults(),layoutSettingsWarning='';
// Valeurs absentes = défaut ; hors bornes ou non numériques = défaut (le serveur refuse à l'écriture).
function sanitizeLayoutSettings(input){
  const out=layoutDefaults();
  for(const [g,rules] of Object.entries(LAYOUT_RULES)){
    const given=input&&typeof input==='object'?input[g]:null;
    if(!given||typeof given!=='object'||Array.isArray(given))continue;
    for(const [k,r] of Object.entries(rules)){
      if(given[k]===undefined||given[k]===null||given[k]==='')continue;
      const n=Number(given[k]);
      if(!Number.isFinite(n)||n<r.min||n>r.max)continue;
      out[g][k]=r.step?Math.round(n*10)/10:Math.round(n);
    }
  }
  return out;
}
function applyPilotLayoutVars(target,settings){
  const g=(settings||layoutSettings).pilots;
  if(target&&typeof target.style.setProperty==='function'){target.style.setProperty('--pilot-cols',String(g.columns));target.style.setProperty('--pilot-ratio',String(g.ratio));target.style.setProperty('--pilot-pad',String(g.padding)+'px');}
}
// Vignettes du site hors grille Pilotes : voiture de la fiche pilote (« Voiture engagée »),
// miniature « Voiture » des classements, livrée du tableau « Pilotes engagés ». Une largeur par
// vignette ; la hauteur garde la proportion actuelle (500×175, 140×38, 128×72).
function siteThumbBox(key,width){
  const ratio={sheetCarW:175/500,rankingThumbW:38/140,entrantsThumbW:72/128}[key]||1;
  const w=Math.max(0,Math.round(Number(width)||0));
  return {w,h:Math.max(1,Math.round(w*ratio))};
}
function applySiteLayoutVars(target,settings){
  if(!target||typeof target.style.setProperty!=='function')return;
  const given=(settings||layoutSettings).site||{};
  for(const [key,wVar,hVar] of [['sheetCarW','--drv-car-max-w','--drv-car-max-h'],['rankingThumbW','--car-thumb-w','--car-thumb-h'],['entrantsThumbW','--entrant-skin-w','--entrant-skin-h']]){
    const rule=LAYOUT_RULES.site[key],n=Number(given[key]);
    const box=siteThumbBox(key,Number.isFinite(n)&&n>=rule.min&&n<=rule.max?n:rule.def);
    target.style.setProperty(wVar,box.w+'px');target.style.setProperty(hVar,box.h+'px');
  }
}
function applyLayoutSettings(settings){
  layoutSettings=sanitizeLayoutSettings(settings);
  refreshEventLayout();
}
// Réglages de l'événement courant : data.layout de l'événement prime, sinon les valeurs par
// défaut du serveur (Administration → Outils du paddock → Mise en page par défaut), sinon les
// valeurs intégrées. Les vignettes peuvent ainsi différer d'un événement à l'autre.
function eventLayoutSettings(evCtx){
  const d=evCtx&&evCtx.data&&typeof evCtx.data==='object'?evCtx.data.layout:null;
  return sanitizeLayoutSettings(Object.assign({},layoutSettings,d&&typeof d==='object'?d:{}));
}
function effectiveLayout(){return eventLayoutSettings(eventContext);}
function refreshEventLayout(){
  try{const settings=effectiveLayout(),root=document.documentElement;applyPilotLayoutVars(root,settings);applySiteLayoutVars(root,settings);}catch(_){}
}
async function loadLayoutSettings(){
  try{
    const r=await authFetch('/api/layout-settings',{cache:'no-store'});
    if(!r.ok)throw Error('HTTP '+r.status);
    const j=await r.json();
    if(!j||typeof j!=='object')throw Error('Format invalide');
    applyLayoutSettings(j);layoutSettingsWarning='';return;
  }catch(e){layoutSettingsWarning='Réglages de mise en page serveur indisponibles : valeurs par défaut utilisées.';applyLayoutSettings(layoutDefaults());}
}
async function saveLayoutSettings(settings){
  if(!adminAuth)return false;
  try{
    const r=await apiPut('/api/layout-settings',settings);
    if(!r.ok){const j=await r.json().catch(()=>({}));throw Error(j.error||('HTTP '+r.status));}
    const j=await r.json().catch(()=>({}));
    applyLayoutSettings(j);layoutSettingsWarning='';return true;
  }catch(e){layoutSettingsWarning='Mise en page non enregistrée : '+(e&&e.message?e.message:e);return false;}
}
function layoutSettingsStatus(){
  return layoutSettingsWarning?`<div class="panel" role="alert"><p>${esc(layoutSettingsWarning)}</p><button class="btn secondary" onclick="loadLayoutSettings().then(()=>render())">Relire le serveur</button></div>`:'';
}
// Aperçu de la grille Pilotes : vraies vignettes si un événement est sélectionné, sinon tuiles d'exemple.
function pilotGridPreviewHtml(){
  let tiles='';
  try{if(eventContext)tiles=driverGrid(eventDrivers());}catch(_){tiles='';}
  if(tiles)return tiles;
  const demo=[['Alan','Écurie GDSP #1','alan'],['Alexou','Indépendant','alexou'],['Arthur','Écurie GDSP #2','arthur'],['Assassins','Syndicate','assassins'],['Cheucheu','BièreFrite','cheucheu'],['Jim Zplouch','Jaune piscé','alan']];
  return `<div class="pilot-grid" id="drivers">${demo.map(([name,team,img],i)=>`<article class="driver pilot-tile"><div class="pilot-visual"><img loading="lazy" src="/assets/${img}.jpg?v=6" alt="Voiture de ${esc(name)}"><span class="pilot-number">${i+1}</span></div><div class="pilot-body"><h3>${esc(name)}</h3><div class="pilot-team">${esc(team)}</div><div class="pilot-stats"><div><span>Championnat</span><strong>P${i+1}</strong></div><div><span>Points</span><strong>${Math.max(0,30-i*4)}</strong></div></div></div></article>`).join('')}</div>`;
}
function layoutNumberField(id,label,value,rule,handler){
  return `<label class="adm-layout-field"><span>${esc(label)} <small>${rule.min}–${rule.max}</small></span><input type="number" id="${id}" min="${rule.min}" max="${rule.max}" step="${rule.step||1}" value="${esc(value)}" ${handler}></label>`;
}
function renderLayoutAdmin(){
  const p=layoutSettings.png,g=layoutSettings.pilots;
  return `${layoutSettingsStatus()}<h2>Mise en page par défaut</h2><p class="note">Taille des vignettes dans les <b>fiches Discord PNG</b> (podium et tableau), dans la <b>grille Pilotes</b> et dans les autres tableaux et fiches du site (fiche pilote, classements, pilotes engagés) : ce sont les <b>valeurs par défaut de tous les événements</b> (enregistrées sur le serveur, appliquées à tous les visiteurs). Chaque événement peut avoir les siennes : <b>Événements → Création &amp; modification d'événement → Mise en page des vignettes</b>. Les aperçus suivent les champs avant enregistrement.</p><div class="grid admin-grid" style="grid-template-columns:repeat(2,minmax(0,1fr))"><div class="panel"><h3>Fiches Discord PNG</h3><p class="note">Vignette du podium (P1–P3) et miniatures du tableau complet ; le bord droit reste fixe, les noms s'adaptent.</p><div class="adm-layout-fields">${layoutNumberField('lay-podium-w','Podium · largeur (px)',p.podiumThumbW,LAYOUT_RULES.png.podiumThumbW,'onchange="previewDiscordCardPng()"')}${layoutNumberField('lay-podium-h','Podium · hauteur (px)',p.podiumThumbH,LAYOUT_RULES.png.podiumThumbH,'onchange="previewDiscordCardPng()"')}${layoutNumberField('lay-table-w','Tableau · largeur (px)',p.tableThumbW,LAYOUT_RULES.png.tableThumbW,'onchange="previewDiscordCardPng()"')}</div><p class="controls"><button type="button" class="btn secondary small" onclick="previewDiscordCardPng()">🔄 Aperçu de la fiche</button> <span class="note" id="lay-png-status" style="display:inline"></span></p><div class="adm-layout-preview"><img id="lay-png-preview" alt="Aperçu de la fiche Discord PNG" hidden></div></div><div class="panel"><h3>Grille Pilotes du site</h3><p class="note">Vignettes par ligne, format (largeur ÷ hauteur) et marge autour de la voiture.</p><div class="adm-layout-fields">${layoutNumberField('lay-pilots-cols','Vignettes par ligne',g.columns,LAYOUT_RULES.pilots.columns,'oninput="applyPilotPreview()"')}${layoutNumberField('lay-pilots-ratio','Format (largeur ÷ hauteur)',g.ratio,LAYOUT_RULES.pilots.ratio,'oninput="applyPilotPreview()"')}${layoutNumberField('lay-pilots-pad','Marge autour de la voiture (px)',g.padding,LAYOUT_RULES.pilots.padding,'oninput="applyPilotPreview()"')}</div><div class="adm-layout-preview" id="lay-pilots-preview" style="--pilot-cols:${g.columns};--pilot-ratio:${g.ratio};--pilot-pad:${g.padding}px">${pilotGridPreviewHtml()}</div></div>${siteLayoutPanelHtml('lay-',layoutSettings)}</div><p class="controls"><button type="button" class="btn" onclick="saveLayoutSettingsAdmin()">Enregistrer la mise en page</button> <button type="button" class="btn secondary" onclick="resetLayoutSettingsAdmin()">Valeurs par défaut</button> <span class="note" id="lay-status" role="status"></span></p>`;
}
// Identifiants des champs de mise en page : préfixe 'lay-' (Outils du paddock) ou 'evlay-' (événement).
const LAYOUT_FIELD_IDS={png:{podiumThumbW:'podium-w',podiumThumbH:'podium-h',tableThumbW:'table-w'},pilots:{columns:'pilots-cols',ratio:'pilots-ratio',padding:'pilots-pad'},site:{sheetCarW:'site-sheet-w',rankingThumbW:'site-rank-w',entrantsThumbW:'site-entrants-w'}};
function layoutFormIds(prefix){const out={};for(const [g,keys] of Object.entries(LAYOUT_FIELD_IDS)){out[g]={};for(const [k,suffix] of Object.entries(keys))out[g][k]=prefix+suffix;}return out;}
// Panneau « Vignettes du site » (fiche pilote, classements, pilotes engagés) + aperçu aux dimensions choisies.
function siteThumbsPreviewHtml(settings,prefix){
  const s=sanitizeLayoutSettings(settings).site;
  const sheet=siteThumbBox('sheetCarW',s.sheetCarW),rank=siteThumbBox('rankingThumbW',s.rankingThumbW),ent=siteThumbBox('entrantsThumbW',s.entrantsThumbW);
  let sample='';
  try{const d=eventDrivers().find(x=>discordSkinSrc(x));if(d)sample=discordSkinSrc(d);}catch(_){}
  if(!sample)sample='/assets/alan.jpg?v=6';
  const img=cls=>`<img class="${cls}" src="${esc(sample)}" alt="" loading="lazy" onerror="this.hidden=true">`;
  return `<div class="adm-thumbs-preview" id="${prefix}site-preview" style="--car-thumb-w:${rank.w}px;--car-thumb-h:${rank.h}px;--drv-car-max-w:${sheet.w}px;--drv-car-max-h:${sheet.h}px;--entrant-skin-w:${ent.w}px;--entrant-skin-h:${ent.h}px">`
    +`<figure style="width:${sheet.w}px"><span>Fiche pilote · Voiture engagée (max ${sheet.w}×${sheet.h})</span><div class="drv-car-stage" style="min-height:0;padding:0">${img('driver-car')}</div></figure>`
    +`<figure><span>Classements · Voiture (${rank.w}×${rank.h})</span>${img('car-thumb')}</figure>`
    +`<figure><span>Accueil · Pilotes engagés · Livrée (${ent.w}×${ent.h})</span>${img('ev-entrant-skin')}</figure></div>`;
}
function siteLayoutPanelHtml(prefix,settings){
  const ids=layoutFormIds(prefix),s=sanitizeLayoutSettings(settings).site,rules=LAYOUT_RULES.site;
  const f=(key,label)=>layoutNumberField(ids.site[key],label,s[key],rules[key],`oninput="applySiteLayoutPreview('${prefix}')"`);
  return `<div class="panel" style="grid-column:1 / -1"><h3>Vignettes du site (hors grille Pilotes)</h3><p class="note">Taille de la voiture dans la <b>fiche pilote</b> (« Voiture engagée »), de la miniature <b>Voiture</b> des <b>classements</b> et de la <b>livrée</b> du tableau <b>Pilotes engagés</b> de l'accueil de l'événement. Une largeur par vignette, la hauteur garde la proportion actuelle ; l'aperçu suit les champs.</p><div class="adm-layout-fields">${f('sheetCarW','Fiche pilote · largeur max de la voiture (px)')}${f('rankingThumbW','Classements · miniature Voiture (px)')}${f('entrantsThumbW','Pilotes engagés · livrée (px)')}</div>${siteThumbsPreviewHtml(settings,prefix)}</div>`;
}
// Aperçu des vignettes du site : préfixe 'lay-' (Outils du paddock) ou 'evlay-' (événement).
function applySiteLayoutPreview(prefix){
  const el=document.getElementById((prefix||'lay-')+'site-preview');
  applySiteLayoutVars(el,prefix==='evlay-'?eventLayoutFormSettings():layoutFormSettings());
}
function readLayoutForm(){
  const ids=layoutFormIds('lay-'),v=id=>{const el=typeof document!=='undefined'&&document.getElementById?document.getElementById(id):null;return el&&el.value!==undefined&&el.value!==''?Number(el.value):NaN;};
  const out={};for(const g of Object.keys(ids)){out[g]={};for(const k of Object.keys(ids[g]))out[g][k]=v(ids[g][k]);}
  return out;
}
// Champs vides ou hors bornes : valeur actuelle conservée (le serveur refuserait).
function layoutFormSettings(){
  const form=readLayoutForm(),out=JSON.parse(JSON.stringify(layoutSettings));
  for(const [g,rules] of Object.entries(LAYOUT_RULES))for(const [k,r] of Object.entries(rules)){const n=form[g][k];if(Number.isFinite(n)&&n>=r.min&&n<=r.max)out[g][k]=r.step?Math.round(n*10)/10:Math.round(n);}
  return out;
}
function applyPilotPreview(){
  const el=typeof document!=='undefined'&&document.getElementById?document.getElementById('lay-pilots-preview'):null;
  applyPilotLayoutVars(el,layoutFormSettings());
}
async function previewDiscordCardPng(){
  const status=document.getElementById('lay-png-status'),img=document.getElementById('lay-png-preview');
  const settings=layoutFormSettings();
  const card=(typeof buildRankingDiscordCardData==='function'&&buildRankingDiscordCardData())||(typeof buildSessionPodiumCardData==='function'&&buildSessionPodiumCardData());
  if(!card){if(status)status.textContent='Aucune fiche à prévisualiser : sélectionne un événement avec des résultats.';return;}
  if(status)status.textContent='Aperçu…';
  const url=await renderDiscordCardPng(card,{preview:true,png:settings.png});
  if(url&&img){img.src=url;img.hidden=false;}
  if(status)status.textContent=url?'Aperçu à jour (non enregistré).':'Aperçu indisponible sur ce navigateur.';
}
async function saveLayoutSettingsAdmin(){
  const status=document.getElementById('lay-status'),settings=layoutFormSettings();
  if(status)status.textContent='Enregistrement…';
  const ok=await saveLayoutSettings(settings);
  render();
  const el=document.getElementById('lay-status');
  if(el)el.textContent=ok?'Mise en page enregistrée et appliquée à tous les visiteurs.':'Non enregistré : '+(layoutSettingsWarning||'réessaie.');
}
function resetLayoutSettingsAdmin(){
  const ids=layoutFormIds('lay-');
  for(const [g,rules] of Object.entries(LAYOUT_RULES))for(const k of Object.keys(rules)){const el=document.getElementById(ids[g][k]);if(el)el.value=String(rules[k].def);}
  applyPilotPreview();applySiteLayoutPreview('lay-');
  const status=document.getElementById('lay-status');if(status)status.textContent='Valeurs par défaut rétablies dans les champs (à enregistrer).';
}
function exclusionsStatus(){
  return globalExclusionsWarning?`<div class="panel" role="alert"><p>${esc(globalExclusionsWarning)}</p><button class="btn secondary" onclick="loadGlobalHidden().then(()=>render())">Relire le serveur</button>${adminAuth?'<button class="btn secondary" onclick="saveGlobalHidden().then(()=>render())">Réessayer la sauvegarde locale vers le serveur</button>':''}</div>`:'';
}
// ---------- Admin : import de circuits depuis Google Drive ----------
// Le dossier Drive doit être partagé « tout le monde disposant du lien ».
// Aucune clé API Google n'est requise.
const CIR_IMPORT_KEY='gdsp_circuit_import_draft';
function circuitImportDraft(){
  try{return JSON.parse(localStorage.getItem(CIR_IMPORT_KEY)||'null')||{}}catch(e){return {}}
}
function circuitsAdminSet(field,value){
  const d=circuitImportDraft();d[field]=value;
  try{localStorage.setItem(CIR_IMPORT_KEY,JSON.stringify(d))}catch(e){}
}
function renderCircuitsAdmin(){
  const draft=circuitImportDraft();
  return `<h2>Secours manuel &amp; correction de fiche Circuit</h2>
  <p class="note">L’import automatique depuis les mods locaux reste prioritaire à la création d’un événement ou d’une manche. Cet outil Drive est conservé comme <b>solution de secours</b> si le mod n’est pas présent sur le PC serveur, et pour <b>corriger ou remplacer une fiche</b> existante. Partagez le dossier en « Tout le monde disposant du lien », puis collez son adresse. Fichiers lus : <code>fast_lane.ai</code>, <code>surfaces.ini</code>, <code>overlays.ini</code> et <code>ui_track.json</code>.</p>
  <div class="grid" style="grid-template-columns:1fr;gap:14px;margin-top:14px">
    <div class="panel">
      <h3>1 · Dossier du circuit</h3>
      <input id="cir-drive-url" type="text" class="admin-input" style="width:100%"
        placeholder="https://drive.google.com/drive/folders/…"
        value="${esc(draft.driveUrl||'')}" oninput="circuitsAdminSet('driveUrl',this.value)">
      <div style="display:flex;gap:10px;margin-top:10px;flex-wrap:wrap">
        <input id="cir-name" type="text" class="admin-input" style="flex:2;min-width:200px"
          placeholder="Nom du circuit (ex. Watkins Glen 1971)"
          value="${esc(draft.name||'')}" oninput="circuitsAdminSet('name',this.value)">
        <input id="cir-round" type="number" min="1" max="99" class="admin-input" style="flex:0 0 120px"
          placeholder="Manche n°"
          value="${esc(draft.round||'')}" oninput="circuitsAdminSet('round',this.value)">
      </div>
      <div style="margin-top:12px"><button class="btn" onclick="circuitImportRun()">📥 Analyser le dossier Drive</button></div>
      <div id="cir-import-result" style="margin-top:12px"></div>
    </div>
    <div class="panel">
      <h3>2 · Enregistrement</h3>
      <p class="note">L’analyse produit une fiche complète. « Ajouter à l’onglet Circuit » l’enregistre dans l’événement courant (sans redéploiement) ; le même numéro de manche ou le même nom remplace sa fiche actuelle. « Télécharger » sert à archiver le JSON ou à préparer une modification du calendrier statique.</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn" onclick="circuitImportSave()">💾 Ajouter à l'onglet Circuit</button>
        <button class="btn secondary" onclick="circuitImportDownload()">⬇ Télécharger le JSON</button>
        <button class="btn secondary" onclick="circuitImportReset()">Réinitialiser</button>
      </div>
      <p class="note" style="margin-top:10px">La manche est enregistrée dans l'événement courant (<b>${esc((eventContext&&eventContext.name)||'aucun événement sélectionné')}</b>) : elle est visible par tous les visiteurs, sans redéploiement.</p>
      <div id="cir-save-result" style="margin-top:10px"></div>
    </div>
    <div class="panel">
      <h3>Fichiers attendus dans le dossier</h3>
      <ul class="note">
        <li><code>fast_lane.ai</code> — <b>obligatoire</b> : tracé, profil d'altitude, virages.</li>
        <li><code>surfaces.ini</code> — grip et validité des surfaces.</li>
        <li><code>overlays.ini</code> — bornes de secteurs.</li>
        <li><code>ui_track.json</code> — nom et identifiant du circuit.</li>
      </ul>
      <p class="note">Le dossier doit contenir ces fichiers directement (pas dans un sous-dossier).</p>
    </div>
  </div>`;
}
async function circuitImportRun(){
  const box=document.getElementById('cir-import-result');
  const draft=circuitImportDraft();
  const url=(draft.driveUrl||'').trim();
  if(!url){if(box)box.innerHTML=`<p class="note" style="color:#9c3021">Collez d'abord l'adresse du dossier Drive.</p>`;return}
  if(box)box.innerHTML=`<p class="note">Lecture du dossier Drive… (quelques secondes)</p>`;
  try{
    const r=await authFetch('/api/admin/circuits/import',{
      method:'POST',
      headers:Object.assign({'Content-Type':'application/json'},{}),
      body:JSON.stringify({driveUrl:url,name:(draft.name||'').trim()||undefined,round:draft.round?Number(draft.round):undefined})
    });
    const payload=await r.json().catch(()=>({error:'Réponse illisible du serveur'}));
    if(!r.ok) throw new Error(payload.error||('HTTP '+r.status));
    circuitImportShow(payload);
  }catch(e){
    if(box)box.innerHTML=`<p class="note" style="color:#9c3021">✗ ${esc(e.message)}</p>`;
  }
}
function circuitImportShow(payload){
  try{localStorage.setItem(CIR_IMPORT_KEY+'_result',JSON.stringify(payload))}catch(e){}
  const r=payload.round||{};
  const box=document.getElementById('cir-import-result');
  if(!box)return;
  const files=Object.entries(payload.files||{}).map(([k,v])=>`<li><code>${esc(v.name)}</code> — ${esc({line:'tracé',surfaces:'surfaces',overlays:'secteurs',ui:'métadonnées'}[k]||k)}</li>`).join('');
  const warn=(payload.warnings||[]).length
    ? `<ul class="note" style="color:#8a6a1f">${payload.warnings.map(w=>`<li>⚠ ${esc(w)}</li>`).join('')}</ul>`
    : `<p class="note" style="color:#3b6341">✓ Tous les fichiers attendus ont été lus.</p>`;
  box.innerHTML=`<div class="panel" style="background:#fbf7ee">
    <h3 style="margin-top:0">Résultat</h3>
    <table class="cir-surfaces" style="width:100%"><tbody>
      <tr><td class="muted">Circuit</td><td><b>${esc(r.name||'—')}</b></td></tr>
      <tr><td class="muted">Longueur</td><td><b>${nb(r.lengthM||0,0)} m</b></td></tr>
      <tr><td class="muted">Dénivelé</td><td><b>${frNum((r.elevation&&r.elevation.max)-(r.elevation&&r.elevation.min)||0,1)} m</b></td></tr>
      <tr><td class="muted">Virages</td><td><b>${r.cornerCount||0}</b></td></tr>
      <tr><td class="muted">Secteurs</td><td><b>${r.sectorCount||(r.sectorSplits||[]).length||3}</b></td></tr>
      <tr><td class="muted">Surfaces</td><td><b>${(r.surfaces||[]).length}</b></td></tr>
    </tbody></table>
    ${files?`<p class="note" style="margin-top:10px">Fichiers lus :</p><ul class="note">${files}</ul>`:''}
    ${warn}
  </div>`;
}
function circuitImportDownload(){
  let payload=null;
  try{payload=JSON.parse(localStorage.getItem(CIR_IMPORT_KEY+'_result')||'null')}catch(e){}
  const box=document.getElementById('cir-save-result');
  if(!payload||!payload.round){if(box)box.innerHTML=`<p class="note" style="color:#9c3021">Lancez d'abord une analyse.</p>`;return}
  const blob=new Blob([JSON.stringify(payload.round,null,2)],{type:'application/json'});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download='manche-'+(payload.round.round||'nouvelle')+'-'+String(payload.round.name||'circuit').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')+'.json';
  document.body.appendChild(a);a.click();
  setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},1000);
  if(box)box.innerHTML=`<p class="note" style="color:#3b6341">✓ Fichier téléchargé. Ajoutez-le à <code>data/circuits.json</code> (tableau <code>rounds</code>) puis committez.</p>`;
}
async function circuitImportSave(){
  const box=document.getElementById('cir-save-result');
  const say=(txt,color)=>{if(box)box.innerHTML=`<p class="note" style="color:${color||'#586260'}">${txt}</p>`};
  let payload=null;
  try{payload=JSON.parse(localStorage.getItem(CIR_IMPORT_KEY+'_result')||'null')}catch(e){}
  if(!payload||!payload.round){say('Lancez d\'abord une analyse du dossier Drive.','#9c3021');return}
  if(!adminToken){say('Connexion administrateur requise.','#9c3021');return}
  if(!eventContext||!currentSlug){say('Sélectionnez d\'abord un événement (championnat) dans le menu.','#9c3021');return}
  const incoming=payload.round;
  say('Enregistrement en cours…');
  try{
    // On relit l'état serveur pour ne pas écraser une manche ajoutée entre-temps.
    const r=await apiGet('/api/events/'+encodeURIComponent(currentSlug));
    if(!r.ok)throw new Error('Impossible de relire l\'événement (HTTP '+r.status+')');
    const ev=await r.json();
    const data=Object.assign({},(ev&&ev.data)||eventContext.data||{});
    const existing=Array.isArray(data.circuitRounds)?data.circuitRounds.slice():[];
    // Remplacement par numéro de manche, sinon par nom.
    const sameRound=r=>Number.isFinite(Number(incoming.round))&&Number.isFinite(Number(r.round))&&Number(r.round)===Number(incoming.round);
    const sameName=r=>String(r.name||'').toLowerCase()===String(incoming.name||'').toLowerCase();
    const idx=existing.findIndex(r=>sameRound(r)||sameName(r));
    let added=true;
    if(idx>=0){existing[idx]=Object.assign({},existing[idx],incoming);added=false}
    else existing.push(incoming);
    existing.sort((a,b)=>(Number(a.round)||999)-(Number(b.round)||999));
    data.circuitRounds=existing;

    const put=await authFetch('/api/events/'+encodeURIComponent(currentSlug)+'/data',{
      method:'POST',
      headers:Object.assign({'Content-Type':'application/json'},{}),
      body:JSON.stringify(data)
    });
    if(!put.ok){
      let msg='HTTP '+put.status;
      try{const j=await put.json();msg=j.error||j.message||msg}catch(e){}
      throw new Error(msg);
    }
    // Mise à jour locale : la manche apparaît sans rechargement.
    eventContext.data=data;
    circuitsCache=null;circuitsError='';
    try{localStorage.removeItem(CIR_IMPORT_KEY+'_result')}catch(e){}
    say(added?'✓ Manche ajoutée à l\'onglet Circuit.':'✓ Manche mise à jour dans l\'onglet Circuit.','#3b6341');
    setTimeout(()=>{circuitsData().then(()=>render())},600);
  }catch(e){
    say('✗ Échec : '+esc(e.message),'#9c3021');
  }
}
function circuitImportReset(){
  try{localStorage.removeItem(CIR_IMPORT_KEY);localStorage.removeItem(CIR_IMPORT_KEY+'_result')}catch(e){}
  render();
}

function renderGlobalExclusions(){
  const pilots=new Map();
  allDrivers().forEach(d=>pilots.set(d.id,{name:d.name,team:d.team||''}));
  const ratings=globalPerformanceRatings();
  ratings.forEach(r=>{if(!pilots.has(r.id))pilots.set(r.id,{name:r.name,team:r.team||''})});
  const arr=[...pilots.entries()].map(([id,d])=>({id,name:d.name,team:d.team,hidden:!!globalHidden[id]})).sort((a,b)=>Number(b.hidden)-Number(a.hidden)||a.name.localeCompare(b.name));
  const rows=arr.map(d=>`<tr>
    <td><b>${esc(d.name)}</b>${d.team?`<br><span class="muted">${esc(d.team)}</span>`:''}</td>
    <td>${d.hidden?'<span class="tag archive">exclu</span>':'<span class="tag live">classé</span>'}</td>
    <td>${d.hidden
      ?`<button class="btn secondary small" onclick="toggleGlobalHidden(this.dataset.id,false)" data-id="${esc(d.id)}">Réintégrer</button>`
      :`<button class="btn secondary small" onclick="toggleGlobalHidden(this.dataset.id,true)" data-id="${esc(d.id)}">Exclure du Global</button>`}</td>
  </tr>`).join('');
  return `${exclusionsStatus()}<h2>Classement GLOBAL · pilotes exclus</h2>
    <p class="note">Exclut des pilotes du Classement pilotes (invités, organisateurs, remplaçants, faux comptes). Les autres classements (par événement) ne sont pas affectés. La liste est <b>sauvegardée sur le serveur</b> et partagée entre tous les administrateurs (une copie locale dans le navigateur sert de secours si le serveur est indisponible).</p>
    <p class="note"><b>${Object.keys(globalHidden).length}</b> pilote(s) exclu(s).</p>
    ${table(['Pilote','Statut','Action'],rows)}`;
}
async function setEventKind(slug,kind,opts={}){
  const meta=EVENT_KIND_MAP[kind];
  if(!meta){alert('Type invalide.');return false;}
  const label=kind==='archive'?'clôturer':`passer en ${meta.label.toLowerCase()}`;
  if(!opts.skipConfirm&&!confirm(`Valider pour ${label} cet événement ?`))return false;
  try{
    const r=await apiPut('/api/events/'+encodeURIComponent(slug),{kind});
    const j=await r.json().catch(()=>({}));
    if(!r.ok){alert(j.error||'Erreur.');return false;}
    const updatedEv=j.event||null;
    const ev=events.find(e=>e.slug===slug);
    if(ev){
      ev.kind=updatedEv?.kind||kind;
      if(updatedEv?.points_config)ev.points_config=updatedEv.points_config;
      else if(kind!=='archive')ev.points_config={...(ev.points_config||{}),globalCoef:meta.coef};
      ev.updated_at=updatedEv?.updated_at||new Date().toISOString();
    }
    // Recharger le listing
    const lr=await apiGet('/api/events');const lj=await lr.json().catch(()=>({}));
    if(Array.isArray(lj.events))events=filterEventsList(lj.events);
    if(currentSlug===slug){
      // Mettre à jour eventContext sans perdre eventContext.data
      const ec=events.find(e=>e.slug===slug);
      const prevData=(eventContext&&eventContext.slug===slug&&eventContext.data)?eventContext.data:{};
      const nextPts=updatedEv?.points_config||ec?.points_config||(kind!=='archive'?{...(eventContext?.pointsConfig||{}),globalCoef:meta.coef}:(eventContext?.pointsConfig||{}));
      if(ec){eventContext={slug:ec.slug,name:ec.name,kind:ec.kind,pointsConfig:nextPts,data:ec.data||prevData};}
      else if(eventContext&&eventContext.slug===slug){eventContext={...eventContext,kind,pointsConfig:nextPts};}
    }
    render();
    return true;
  }catch(e){alert('Erreur : '+e.message);return false;}
}
async function changeCurrentEventKind(kind){
  if(!adminAuth||!currentSlug)return false;
  if(!EVENT_KIND_MAP[kind]){alert('Type invalide.');return false;}
  if(eventContext&&eventContext.kind===kind)return true;
  const statusEl=document.getElementById('event-poster-status');
  if(statusEl){statusEl.style.color='#132d35';statusEl.textContent='⏳ Mise à jour de la sorte d’événement…';}
  const ok=await setEventKind(currentSlug,kind,{skipConfirm:true});
  const afterStatus=document.getElementById('event-poster-status');
  if(ok&&afterStatus){
    const meta=eventKindMeta(kind);
    afterStatus.style.color='#3b6341';
    afterStatus.textContent=kind==='archive'
      ?'✓ Événement archivé.'
      :`✓ Sorte d’événement enregistrée : ${meta.label} (poids Global ×${formatGlobalCoef(meta.coef)}).`;
  }
  return ok;
}

// ---------- Affiche d'événement (page Classements) ----------
let pendingPosterSlug=null;

function isSafePosterSrc(src){
  if(typeof src!=='string')return false;
  const s=src.trim();
  if(!s)return false;
  if(/^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(s))return true;
  if(/^(\/[a-z0-9_\-./?=&]+|https?:\/\/[^\s"'<>]+)$/i.test(s))return true;
  return false;
}
function loadLocalPosterMap(){
  try{return JSON.parse(localStorage.getItem('gdsp_event_posters')||'{}')||{};}
  catch(e){return {};}
}
function saveLocalPosterEntry(slug,dataUrl){
  if(!slug)return;
  try{
    const m=loadLocalPosterMap();
    if(dataUrl)m[slug]=dataUrl;else delete m[slug];
    localStorage.setItem('gdsp_event_posters',JSON.stringify(m));
  }catch(e){}
}
function getEventPoster(evOrCtx){
  const target=evOrCtx||eventContext;
  if(!target)return '';
  const fromData=target.data&&target.data.posterImage;
  if(isSafePosterSrc(fromData))return fromData.trim();
  const cfg=target.pointsConfig||target.points_config||{};
  if(isSafePosterSrc(cfg.posterImage))return cfg.posterImage.trim();
  const slug=target.slug||currentSlug;
  if(slug){
    const local=loadLocalPosterMap()[slug];
    if(isSafePosterSrc(local))return local.trim();
  }
  return '';
}
function hasEventPoster(ev){
  if(!ev)return false;
  if(getEventPoster(ev))return true;
  if(currentSlug&&ev.slug===currentSlug&&getEventPoster(eventContext))return true;
  const cfg=ev.points_config||ev.pointsConfig||{};
  return !!cfg.hasPoster;
}
function renderEventPosterBlock(){
  const src=getEventPoster(eventContext);
  if(!src)return '';
  const alt=eventContext&&eventContext.name?`Affiche — ${eventContext.name}`:"Affiche de l'événement";
  return `<div class="event-poster-wrap"><img class="event-poster-img" src="${esc(src)}" alt="${esc(alt)}" onclick="openPosterLightbox(this.src,this.alt)"><span class="event-poster-hint">🔍 Cliquer pour agrandir</span></div>`;
}
function openPosterLightbox(src,alt){
  if(!isSafePosterSrc(src))return;
  const box=document.getElementById('poster-lightbox');
  const img=document.getElementById('poster-lightbox-img');
  if(!box||!img)return;
  img.src=src;
  img.alt=alt||"Affiche de l'événement";
  if(box.classList&&box.classList.add)box.classList.add('open');
  else box.className='poster-lightbox open';
}
function closePosterLightbox(){
  const box=document.getElementById('poster-lightbox');
  const img=document.getElementById('poster-lightbox-img');
  if(!box)return;
  if(box.classList&&box.classList.remove)box.classList.remove('open');
  else box.className='poster-lightbox';
  if(img)img.src='';
}
if(typeof document!=='undefined'&&document.addEventListener){
  document.addEventListener('keydown',ev=>{if(ev&&ev.key==='Escape')closePosterLightbox();});
}
function compressPosterImage(file,thumbnail=false){
  return new Promise((resolve,reject)=>{
    if(!file)return reject(new Error('Aucun fichier sélectionné.'));
    if(typeof file.dataUrl==='string'&&isSafePosterSrc(file.dataUrl))return resolve(file.dataUrl);
    if(typeof FileReader==='undefined')return reject(new Error('Lecture de fichier non supportée.'));
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error('Impossible de lire le fichier image.'));
    reader.onload=()=>{
      const rawDataUrl=String(reader.result||'');
      if(!isSafePosterSrc(rawDataUrl))return reject(new Error("Format d'image non reconnu (utilise PNG, JPG ou WEBP)."));
      if(typeof Image==='undefined'||typeof document==='undefined'||!document.createElement){
        return resolve(rawDataUrl);
      }
      const probeCanvas=document.createElement('canvas');
      if(!probeCanvas||typeof probeCanvas.getContext!=='function')return resolve(rawDataUrl);
      const img=new Image();
      img.onerror=()=>resolve(rawDataUrl);
      img.onload=()=>{
        try{
          const origW=img.naturalWidth||img.width||1400;
          const origH=img.naturalHeight||img.height||950;
          const encodeAt=(maxSide,quality)=>{
            let w=origW,h=origH;
            if(w>maxSide||h>maxSide){
              const ratio=Math.min(maxSide/w,maxSide/h);
              w=Math.max(1,Math.round(w*ratio));
              h=Math.max(1,Math.round(h*ratio));
            }
            const c=document.createElement('canvas');
            c.width=w;c.height=h;
            const ctx=c.getContext('2d');
            if(!ctx)return rawDataUrl;
            ctx.fillStyle='#f4ecd8';
            ctx.fillRect(0,0,w,h);
            ctx.drawImage(img,0,0,w,h);
            return c.toDataURL('image/jpeg',quality);
          };
          if(thumbnail)return resolve(encodeAt(320,0.80));
          let out=encodeAt(1600,0.86);
          if(out.length>750000)out=encodeAt(1400,0.78);
          if(out.length>750000)out=encodeAt(1200,0.72);
          resolve(isSafePosterSrc(out)?out:rawDataUrl);
        }catch(err){resolve(rawDataUrl);}
      };
      img.src=rawDataUrl;
    };
    reader.readAsDataURL(file);
  });
}
function triggerEventPosterUpload(slug){
  pendingPosterSlug=slug||currentSlug;
  const inp=document.getElementById('event-poster-input');
  if(!inp){alert("Champ d'import d'affiche introuvable.");return;}
  inp.value='';
  if(typeof inp.click==='function')inp.click();
}
async function handleEventPosterFile(ev){
  const file=ev&&ev.target&&ev.target.files&&ev.target.files[0];
  const slug=pendingPosterSlug||currentSlug;
  if(!file||!slug)return;
  const statusEl=document.getElementById('event-poster-status');
  if(statusEl){statusEl.style.color='#132d35';statusEl.textContent="⏳ Optimisation et envoi de l'affiche sur le serveur…";}
  try{
    const dataUrl=await compressPosterImage(file);
    await saveEventPoster(slug,dataUrl);
  }catch(e){
    if(statusEl){statusEl.style.color='#9c3021';statusEl.textContent='✗ '+(e.message||e);}
    else alert('Erreur : '+(e.message||e));
  }
}
async function saveEventPoster(slug,dataUrl){
  if(!slug)throw new Error('Événement non spécifié.');
  if(dataUrl&&!isSafePosterSrc(dataUrl))throw new Error('Image invalide.');
  let evName=slug;
  const listed=events.find(x=>x.slug===slug);
  if(listed&&listed.name)evName=listed.name;
  else if(eventContext&&eventContext.slug===slug&&eventContext.name)evName=eventContext.name;

  if(backendMulti){
    const getRes=await apiGet('/api/events/'+encodeURIComponent(slug));
    if(!getRes.ok)throw new Error("Impossible de charger l'événement ("+getRes.status+').');
    const remoteEv=await getRes.json();
    const nextData=Object.assign({},remoteEv.data||{});
    if(!Array.isArray(nextData.sessions))nextData.sessions=[];
    if(!nextData.penMap||typeof nextData.penMap!=='object')nextData.penMap={};
    if(dataUrl)nextData.posterImage=dataUrl;
    else delete nextData.posterImage;

    const postRes=await apiPost('/api/events/'+encodeURIComponent(slug)+'/data',nextData);
    if(!postRes.ok){
      const pj=await postRes.json().catch(()=>({}));
      throw new Error(pj.error||pj.message||('HTTP '+postRes.status));
    }
    const nextCfg=Object.assign({},remoteEv.points_config||(listed&&listed.points_config)||{});
    if(dataUrl)nextCfg.hasPoster=true;
    else delete nextCfg.hasPoster;
    delete nextCfg.posterImage;
    await apiPut('/api/events/'+encodeURIComponent(slug),{pointsConfig:nextCfg}).catch(()=>null);

    if(listed){
      listed.points_config=nextCfg;
      listed.updated_at=new Date().toISOString();
      if(listed.data)listed.data=nextData;
    }
    if(currentSlug===slug&&eventContext){
      eventContext.pointsConfig=nextCfg;
      eventContext.data=Object.assign({},eventContext.data||{},nextData);
      if(!dataUrl&&eventContext.data)delete eventContext.data.posterImage;
    }
  }else{
    if(!eventContext)eventContext={slug:LEGACY_DEFAULT_SLUG,name:evName,kind:'championship',pointsConfig:DEFAULT_POINTS,data:{}};
    if(!eventContext.data)eventContext.data={};
    if(dataUrl)eventContext.data.posterImage=dataUrl;
    else delete eventContext.data.posterImage;
    if(adminToken)await saveRemote();
  }
  saveLocalPosterEntry(slug,dataUrl||'');
  render();
  const statusEl=document.getElementById('event-poster-status');
  if(statusEl){
    statusEl.style.color='#3b6341';
    statusEl.textContent=dataUrl
      ?`✓ Affiche enregistrée pour « ${evName} » (affichée dans l'onglet Accueil de l'événement).`
      :`✓ Affiche retirée pour « ${evName} ».`;
  }
}
async function removeEventPoster(slug){
  const listed=events.find(x=>x.slug===slug);
  const label=(listed&&listed.name)||(eventContext&&eventContext.slug===slug&&eventContext.name)||slug;
  if(!confirm(`Retirer l'affiche officielle pour « ${label} » ?`))return;
  try{
    await saveEventPoster(slug,'');
  }catch(e){
    alert('Erreur : '+(e.message||e));
  }
}

async function saveEventHomePatch(slug,mutator,okMessage){
  if(!slug)throw new Error('Événement non spécifié.');
  let evName=slug;
  const listed=events.find(x=>x.slug===slug);
  if(listed&&listed.name)evName=listed.name;
  else if(eventContext&&eventContext.slug===slug&&eventContext.name)evName=eventContext.name;

  if(backendMulti){
    const getRes=await apiGet('/api/events/'+encodeURIComponent(slug));
    if(!getRes.ok)throw new Error("Impossible de charger l'événement ("+getRes.status+').');
    const remoteEv=await getRes.json();
    const nextData=Object.assign({},remoteEv.data||{});
    if(!Array.isArray(nextData.sessions))nextData.sessions=[];
    if(!nextData.penMap||typeof nextData.penMap!=='object')nextData.penMap={};
    mutator(nextData);
    const postRes=await apiPost('/api/events/'+encodeURIComponent(slug)+'/data',nextData);
    if(!postRes.ok){
      const pj=await postRes.json().catch(()=>({}));
      throw new Error(pj.error||pj.message||('HTTP '+postRes.status));
    }
    if(listed){
      listed.updated_at=new Date().toISOString();
      if(listed.data)listed.data=nextData;
    }
    if(currentSlug===slug&&eventContext){
      // Les données renvoyées par le serveur font foi : une clé absente (ex. `layout` retiré,
      // galleryImages / eventInfo supprimés) disparaît aussi du contexte local.
      eventContext.data=Object.assign({},nextData);
    }
  }else{
    if(!eventContext)eventContext={slug:LEGACY_DEFAULT_SLUG,name:evName,kind:'championship',pointsConfig:DEFAULT_POINTS,data:{}};
    if(!eventContext.data)eventContext.data={};
    mutator(eventContext.data);
    if(adminToken)await saveRemote();
  }
  render();
  const statusEl=document.getElementById('event-poster-status');
  if(statusEl&&okMessage){
    statusEl.style.color='#3b6341';
    statusEl.textContent=okMessage;
  }
}

// Éditeur structuré : les anciennes lignes restent stockées tant qu'on ne les modifie pas.
function structuredRuleExtras(info){
  const rows=Array.isArray(info?.sportingRules)?info.sportingRules:[];
  return rows.filter(r=>r&&!/^(catégorie|categorie|voiture|distribution des points|course longue \(1h\)|bonus pole qualif|meilleur temps en course|règle joker|regle joker)$/i.test(String(r.label||'').trim())).slice(0,12);
}
function structuredRulesRows(ev,info,cfg){
  const st=ev?.data?.eventInfo?.sportingStructured;if(!st||typeof st!=='object')return null;
  const raw=ev.data.eventInfo, format=[st.standard,st.long&&st.long!=='Aucune'?'Longue : '+st.long:''].filter(Boolean).join(' · ');
  const rows=[{label:'Événement',value:eventKindMeta(ev.kind).label},{label:'Voiture',value:raw.car||info.car}];
  if(format)rows.push({label:'Manche',value:format});
  rows.push({label:'Distribution des points',value:(cfg.pointsScale||DEFAULT_POINTS.pointsScale).join(' - ')},{label:'Manche à course unique',value:cfg.doubleLongRaces!==false?'Points doublés (×2)':'Barème standard'},{label:'Bonus Pole Qualif',value:cfg.polePoints?'+'+cfg.polePoints+' point(s)':'Aucun'},{label:'Meilleur Temps en course',value:cfg.fastestLapPoints?'+'+cfg.fastestLapPoints+' point(s)':'Aucun'});
  const isLola=['lola-t290-gdsp-championnat-2026','lola-t290-2026'].includes(ev.slug);
  rows.push({label:'Règle Joker',value:!jokerEnabledFor(ev,cfg)?'Sans Joker':isLola?'1 pire manche décomptée':Number(cfg.jokerCount)>0?cfg.jokerCount+' meilleures manches':'Toutes les manches'});
  const clean=arr=>(Array.isArray(arr)?arr:[]).slice(0,12).filter(r=>r&&typeof r==='object').map(r=>({label:String(r.label||'').trim().slice(0,100),value:String(r.value||'').trim().slice(0,500)})).filter(r=>r.label||r.value);
  rows.push(...clean(st.extra));
  if(st.free&&typeof st.free==='object')for(const r of clean(st.free.rows))rows.push({label:(String(st.free.title||'Rubrique libre').trim()+' · '+r.label).slice(0,150),value:r.value});
  return rows;
}
function renderStructuredFreeRows(group,rows){
  const list=Array.isArray(rows)?rows.slice(0,12):[];
  return `<input type="hidden" id="sr-${group}-count" value="${list.length}">`+list.map((r,i)=>`<div class="admin-rule-row"><label>Intitulé<input id="sr-${group}-label-${i}" maxlength="100" value="${esc(r.label||'')}" placeholder="Intitulé libre"></label><label>Valeur<input id="sr-${group}-value-${i}" maxlength="500" value="${esc(r.value||'')}" placeholder="Texte ou lien"></label><button type="button" class="btn secondary small" onclick="removeStructuredRule('${group}',${i})">Retirer</button></div>`).join('');
}
function readStructuredFreeRows(group){
  const field=id=>document.getElementById(id),count=Number(field(`sr-${group}-count`)?.value||0);
  return Array.from({length:Math.min(12,Math.max(0,count))},(_,i)=>({label:String(field(`sr-${group}-label-${i}`)?.value||'').trim().slice(0,100),value:String(field(`sr-${group}-value-${i}`)?.value||'').trim().slice(0,500)}));
}
function addStructuredRule(group){const rows=readStructuredFreeRows(group);if(rows.length>=12)return alert('Maximum 12 lignes par rubrique.');rows.push({label:'',value:''});document.getElementById('sr-'+group+'-rows').innerHTML=renderStructuredFreeRows(group,rows);updateStructuredPreview();}
function removeStructuredRule(group,index){const rows=readStructuredFreeRows(group);rows.splice(index,1);document.getElementById('sr-'+group+'-rows').innerHTML=renderStructuredFreeRows(group,rows);updateStructuredPreview();}
function toggleStructuredFree(show){const area=document.getElementById('sr-free-area'),add=document.getElementById('sr-add-free');if(area)area.hidden=!show;if(add)add.hidden=show;updateStructuredPreview();}
function toggleStructuredFormat(group){const field=document.getElementById('sr-'+group+'-custom-wrap'),sel=document.getElementById('sr-'+group);if(field&&sel)field.hidden=sel.value!=='custom';updateStructuredPreview();}
function structuredFormatField(group,label,value,options){
  const known=!value||options.includes(value),selection=known?(value||''):'custom';
  return `<label>${label}<select id="sr-${group}" onchange="toggleStructuredFormat('${group}')"><option value="">À renseigner</option>${options.map(v=>`<option value="${esc(v)}" ${selection===v?'selected':''}>${esc(v)}</option>`).join('')}<option value="custom" ${selection==='custom'?'selected':''}>Personnalisé…</option></select></label><label id="sr-${group}-custom-wrap" ${selection==='custom'?'':'hidden'}>Format personnalisé<input id="sr-${group}-custom" maxlength="100" value="${selection==='custom'?esc(value):''}"></label>`;
}
function updateStructuredPreview(){
  const el=document.getElementById('sr-preview-rows');if(!el)return;
  const value=id=>String(document.getElementById(id)?.value||'').trim(),kind=value('sr-kind');
  const fmt=id=>value('sr-'+id)==='custom'?value('sr-'+id+'-custom'):value('sr-'+id);
  const standard=fmt('standard'),long=fmt('long');
  const rows=[{label:'Événement',value:eventKindMeta(kind).label},{label:'Voiture',value:value('sr-car')||'À renseigner'}];
  const format=[standard,long&&long!=='Aucune'?'Longue : '+long:''].filter(Boolean).join(' · ');if(format)rows.push({label:'Manche',value:format});
  rows.push({label:'Barème',value:value('sr-scale').replace(/[,;]+/g,' - ')||'À renseigner'},{label:'Manche à course unique',value:document.getElementById('sr-double')?.checked?'Points doublés ×2':'Barème standard'},{label:'Qualification',value:Number(value('sr-pole'))?'+'+value('sr-pole')+' point(s)':'Aucun bonus'},{label:'Meilleur tour',value:Number(value('sr-fast'))?'+'+value('sr-fast')+' point(s)':'Aucun bonus'},{label:'Joker',value:value('sr-joker')==='on'?'Activé':'Désactivé'});
  rows.push(...readStructuredFreeRows('extra').filter(r=>r.label||r.value));
  const free=document.getElementById('sr-free-area');if(free&&!free.hidden)for(const r of readStructuredFreeRows('free').filter(r=>r.label||r.value))rows.push({label:(value('sr-free-title')||'Rubrique libre')+' · '+r.label,value:r.value});
  el.innerHTML=rows.map(r=>`<div class="sporting-preview-row"><span>${esc(r.label)}</span><b>${esc(r.value)}</b></div>`).join('');
}
function renderStructuredSportingEditor(ev){
  const info=ev?.data?.eventInfo||{},st=info.sportingStructured||{},cfg=pointsConfig(),free=st.free&&typeof st.free==='object'?st.free:null;
  const oldCar=(Array.isArray(info.sportingRules)?info.sportingRules:[]).find(r=>/^(voiture|catégorie|categorie)$/i.test(String(r?.label||'').trim()));
  const car=info.car||oldCar?.value||getEventInfo(ev).car;
  const extra=Array.isArray(st.extra)?st.extra:structuredRuleExtras(info);
  const lola=ev.slug===ACTIVE_LOLA_SLUG;
  const initial=structuredRulesRows({...ev,data:{...(ev.data||{}),eventInfo:{...info,car,sportingStructured:{...st,extra,free}}}},getEventInfo(ev),cfg)||[];
  return `<div class="sporting-layout"><div class="sporting-editor" oninput="updateStructuredPreview()" onchange="updateStructuredPreview()"><div class="sporting-editor-head"><div class="eyebrow">Configuration</div><h3>Règlement sportif</h3><p class="note">Les points enregistrés ici sont appliqués aux classements. Les formats et lignes libres sont descriptifs.</p></div>
    <div class="sporting-section"><h4><span>01</span> Événement &amp; voiture</h4><div class="admin-evhome-grid"><label>Type d’événement<select id="sr-kind">${EVENT_KINDS.map(k=>`<option value="${k.id}" ${ev.kind===k.id?'selected':''}>${esc(k.label)}</option>`).join('')}</select></label><label>Voiture / catégorie<input id="sr-car" maxlength="200" value="${esc(car)}"></label></div></div>
    <div class="sporting-section"><h4><span>02</span> Format des manches</h4><div class="admin-evhome-grid">${structuredFormatField('standard','Manche classique',st.standard||'',['2 × 25 minutes','1 × 25 minutes','2 × 20 minutes','2 × 30 minutes','1 × 45 minutes','1 × 60 minutes'])}${structuredFormatField('long','Manche longue',st.long||'',['1 × 1 heure','1 × 90 minutes','1 × 2 heures','Aucune'])}</div></div>
    <div class="sporting-section"><h4><span>03</span> Distribution des points</h4><div class="admin-evhome-grid"><label style="grid-column:1/-1">Barème · de la 1re à la dernière place<input id="sr-scale" value="${esc((cfg.pointsScale||DEFAULT_POINTS.pointsScale).join(', '))}"></label><label>Points qualification · pole<input id="sr-pole" type="number" min="0" max="20" step="1" value="${Number(cfg.polePoints)||0}"></label><label>Points meilleur tour en course<input id="sr-fast" type="number" min="0" max="20" step="1" value="${Number(cfg.fastestLapPoints)||0}"></label><label>Joker<select id="sr-joker"><option value="on" ${jokerEnabledFor(ev,cfg)?'selected':''}>Activé${lola?' · 1 pire manche décomptée':''}</option><option value="off" ${!jokerEnabledFor(ev,cfg)?'selected':''}>Désactivé</option></select><small>Le nombre de manches retenues reste réglable dans le barème ci-dessous.</small></label><label style="flex-direction:row;align-items:center"><input id="sr-double" type="checkbox" ${cfg.doubleLongRaces!==false?'checked':''} ${lola?'disabled':''}> Points doublés ×2 pour une manche à course unique</label></div>${lola?'<p class="note">Le double barème est imposé pour ce championnat Lola historique.</p>':''}<div id="sr-extra-rows" class="admin-sporting-rules">${renderStructuredFreeRows('extra',extra)}</div><button type="button" class="btn secondary small" onclick="addStructuredRule('extra')">+ Ajouter une ligne libre</button></div>
    <div class="sporting-section" id="sr-free-area" ${free?'':'hidden'}><h4><span>04</span> Rubrique libre</h4><div class="admin-evhome-grid"><label style="grid-column:1/-1">Titre de la rubrique<input id="sr-free-title" maxlength="100" value="${esc(free?.title||'')}"></label></div><div id="sr-free-rows" class="admin-sporting-rules">${renderStructuredFreeRows('free',free?.rows||[])}</div><button type="button" class="btn secondary small" onclick="addStructuredRule('free')">+ Ajouter une ligne libre</button> <button type="button" class="btn secondary small" onclick="toggleStructuredFree(false)">Retirer le 04</button></div><button type="button" id="sr-add-free" class="btn secondary small" ${free?'hidden':''} onclick="toggleStructuredFree(true)">+ Ajouter un 04 libre</button>
    <div style="margin-top:16px"><button type="button" class="btn small" onclick="saveStructuredSportingRules()">Enregistrer le règlement</button> <span id="sr-status" class="note" role="status"></span></div></div><aside class="sporting-preview"><div class="sporting-preview-head"><div class="eyebrow">Aperçu public</div><h3>Règlement sportif</h3></div><div id="sr-preview-rows">${initial.map(r=>`<div class="sporting-preview-row"><span>${esc(r.label)}</span><b>${esc(r.value)}</b></div>`).join('')}</div><p class="note">Aperçu indicatif avant enregistrement.</p></aside></div>`;
}
async function saveStructuredSportingRules(){
  if(!adminAuth||!currentSlug)return alert('Session administrateur requise.');
  const get=id=>document.getElementById(id),value=id=>String(get(id)?.value||'').trim(),kind=value('sr-kind');
  const scaleText=value('sr-scale'),parts=scaleText.split(/[,;\s–-]+/).filter(Boolean);
  if(!EVENT_KIND_MAP[kind]||/(^|[,;])\s*[-–]\s*\d/.test(scaleText)||!parts.length||parts.length>28||parts.some(x=>!/^\d+$/.test(x)||Number(x)>10000)){alert('Vérifie le type et le barème : 1 à 28 nombres positifs ou nuls.');return;}
  const pole=value('sr-pole'),fast=value('sr-fast');if(!/^\d+$/.test(pole)||!/^\d+$/.test(fast)||Number(pole)>20||Number(fast)>20){alert('Les bonus doivent être des nombres entiers entre 0 et 20.');return;}
  const getFormat=id=>(value('sr-'+id)==='custom'?value('sr-'+id+'-custom'):value('sr-'+id)).slice(0,100);
  const freeArea=get('sr-free-area'),free=freeArea&&!freeArea.hidden?{title:value('sr-free-title').slice(0,100)||'Rubrique libre',rows:readStructuredFreeRows('free').filter(r=>r.label||r.value)}:null;
  const st={standard:getFormat('standard'),long:getFormat('long'),extra:readStructuredFreeRows('extra').filter(r=>r.label||r.value),free};
  const slug=currentSlug,car=value('sr-car').slice(0,200),isLola=slug===ACTIVE_LOLA_SLUG;
  try{
    const r=await apiGet('/api/events/'+encodeURIComponent(slug));if(!r.ok)throw Error('Chargement de l’événement impossible.');
    const remote=await r.json();if(!remote||remote.slug!==slug)throw Error('Événement invalide.');
    const cfg={...DEFAULT_POINTS,...(remote.points_config||{}),pointsScale:parts.map(Number),polePoints:Number(pole),fastestLapPoints:Number(fast),jokerEnabled:value('sr-joker')==='on',doubleLongRaces:isLola?true:!!get('sr-double')?.checked};
    if(cfg.bestLapPoints!==undefined)cfg.bestLapPoints=cfg.fastestLapPoints;
    if(kind!==remote.kind&&kind!=='archive')cfg.globalCoef=eventKindMeta(kind).coef;
    const data={...(remote.data||{}),eventInfo:{...(remote.data?.eventInfo||{}),car,sportingStructured:st}};
    const resp=await apiPut('/api/events/'+encodeURIComponent(slug),{kind,pointsConfig:cfg,data});const out=await resp.json().catch(()=>({}));if(!resp.ok)throw Error(out.error||('HTTP '+resp.status));
    const finalCfg=out.event?.points_config||cfg;
    if(eventContext&&currentSlug===slug)eventContext={...eventContext,kind,pointsConfig:finalCfg,data};
    const listed=events.find(e=>e.slug===slug);if(listed){listed.kind=kind;listed.points_config=finalCfg;listed.data=data;}
    render();const status=get('sr-status');if(status)status.textContent='✓ Règlement et barème enregistrés.';
  }catch(err){const status=get('sr-status');if(status){status.textContent='✗ Non enregistré : '+(err.message||err);status.style.color='#9c3021';}else alert('Non enregistré : '+(err.message||err));}
}

function renderEventSportingRuleRows(rows){
  const rules=Array.isArray(rows)?rows.slice(0,12):[];
  return `<input type="hidden" id="evinfo-rules-count" value="${rules.length}">`
    +rules.map((row,index)=>`<div class="admin-rule-row"><label>Intitulé<input id="evinfo-rule-label-${index}" type="text" maxlength="100" value="${esc(row&&row.label||'')}" placeholder="Ex. Départ"></label><label>Règle / valeur<input id="evinfo-rule-value-${index}" type="text" maxlength="500" value="${esc(row&&row.value||'')}" placeholder="Texte ou lien Markdown"></label><button type="button" class="btn secondary small" aria-label="Retirer cette ligne" onclick="removeEventSportingRule(${index})">Retirer</button></div>`).join('');
}
function readEventSportingRulesEditor(){
  const countEl=document.getElementById('evinfo-rules-count');
  if(!countEl)return null;
  const count=Number(countEl.value);
  if(!Number.isInteger(count)||count<0)return null;
  const value=id=>{const el=document.getElementById(id);return el&&typeof el.value==='string'?el.value.trim():'';};
  return Array.from({length:Math.min(count,12)},(_,index)=>({
    label:value(`evinfo-rule-label-${index}`).slice(0,100),
    value:value(`evinfo-rule-value-${index}`).slice(0,500)
  }));
}
function addEventSportingRule(){
  const rows=readEventSportingRulesEditor();
  if(!rows)return;
  if(rows.length>=12){alert('Maximum 12 lignes de règlement sportif.');return;}
  rows.push({label:'',value:''});
  const box=document.getElementById('evinfo-sporting-rules');
  if(box){box.innerHTML=renderEventSportingRuleRows(rows);const field=document.getElementById(`evinfo-rule-label-${rows.length-1}`);if(field&&field.focus)field.focus();}
}
function removeEventSportingRule(index){
  const rows=readEventSportingRulesEditor();
  if(!rows)return;
  if(index<0||index>=rows.length)return;
  rows.splice(index,1);
  const box=document.getElementById('evinfo-sporting-rules');
  if(box)box.innerHTML=renderEventSportingRuleRows(rows);
}
function eventLayoutFormIds(){return layoutFormIds('evlay-');}
function renderEventLayoutEditor(){
  const own=eventContext&&eventContext.data&&eventContext.data.layout&&typeof eventContext.data.layout==='object'?eventContext.data.layout:null;
  const cur=effectiveLayout(),g=cur.pilots;
  const field=(group,key,label,handler)=>{const id=eventLayoutFormIds()[group][key],r=LAYOUT_RULES[group][key];return layoutNumberField(id,label,cur[group][key],r,handler);};
  return `<div id="evlay-section" style="margin-top:18px;padding-top:14px;border-top:1px dashed #d8ccb4">
    <div class="adm-subhead"><div><div class="eyebrow">Mise en page des vignettes · cet événement</div><h3>Fiches Discord PNG, grille Pilotes &amp; vignettes du site</h3></div><span class="tag ${own?'live':''}">${own?'Réglages propres à cet événement':'Valeurs par défaut'}</span></div>
    <p class="note">Les vignettes peuvent différer d'un événement à l'autre : ces réglages sont enregistrés <b>avec cet événement</b> et remplacent les valeurs par défaut (Outils du paddock → Mise en page par défaut). Aperçus : la fiche PNG se dessine avec les champs ci-dessous ; la grille suit la saisie.</p>
    <div class="grid admin-grid" style="grid-template-columns:repeat(2,minmax(0,1fr))"><div class="panel"><h3>Fiches Discord PNG</h3><div class="adm-layout-fields">${field('png','podiumThumbW','Podium · largeur (px)','onchange="previewEventDiscordCardPng()"')}${field('png','podiumThumbH','Podium · hauteur (px)','onchange="previewEventDiscordCardPng()"')}${field('png','tableThumbW','Tableau · largeur (px)','onchange="previewEventDiscordCardPng()"')}</div><p class="controls"><button type="button" class="btn secondary small" onclick="previewEventDiscordCardPng()">🔄 Aperçu de la fiche</button> <span class="note" id="evlay-png-status" style="display:inline"></span></p><div class="adm-layout-preview"><img id="evlay-png-preview" alt="Aperçu de la fiche Discord PNG" hidden></div></div><div class="panel"><h3>Grille Pilotes du site</h3><div class="adm-layout-fields">${field('pilots','columns','Vignettes par ligne','oninput="applyEventPilotPreview()"')}${field('pilots','ratio','Format (largeur ÷ hauteur)','oninput="applyEventPilotPreview()"')}${field('pilots','padding','Marge autour de la voiture (px)','oninput="applyEventPilotPreview()"')}</div><div class="adm-layout-preview" id="evlay-pilots-preview" style="--pilot-cols:${g.columns};--pilot-ratio:${g.ratio};--pilot-pad:${g.padding}px">${pilotGridPreviewHtml()}</div></div>${siteLayoutPanelHtml('evlay-',cur)}</div>
    <div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button type="button" class="btn small" onclick="saveEventLayoutForm()">💾 Enregistrer la mise en page de cet événement</button><button type="button" class="btn secondary small" onclick="resetEventLayoutForm()" ${own?'':'disabled'}>↩ Revenir aux valeurs par défaut</button><span class="note" id="evlay-status" role="status"></span></div>
  </div>`;
}
function eventLayoutFormSettings(){
  const ids=eventLayoutFormIds(),out=JSON.parse(JSON.stringify(effectiveLayout()));
  const v=id=>{const el=document.getElementById(id);return el&&el.value!==undefined&&el.value!==''?Number(el.value):NaN;};
  for(const [group,rules] of Object.entries(LAYOUT_RULES))for(const [key,r] of Object.entries(rules)){const n=v(ids[group][key]);if(Number.isFinite(n)&&n>=r.min&&n<=r.max)out[group][key]=r.step?Math.round(n*10)/10:Math.round(n);}
  return out;
}
function applyEventPilotPreview(){
  const el=document.getElementById('evlay-pilots-preview');
  applyPilotLayoutVars(el,eventLayoutFormSettings());
}
async function previewEventDiscordCardPng(){
  const status=document.getElementById('evlay-png-status'),img=document.getElementById('evlay-png-preview');
  const card=(typeof buildRankingDiscordCardData==='function'&&buildRankingDiscordCardData())||(typeof buildSessionPodiumCardData==='function'&&buildSessionPodiumCardData());
  if(!card){if(status)status.textContent='Aucune fiche à prévisualiser : importe d’abord des résultats.';return;}
  if(status)status.textContent='Aperçu…';
  const url=await renderDiscordCardPng(card,{preview:true,layout:eventLayoutFormSettings()});
  if(url&&img){img.src=url;img.hidden=false;}
  if(status)status.textContent=url?'Aperçu à jour (non enregistré).':'Aperçu indisponible sur ce navigateur.';
}
async function saveEventLayoutForm(){
  if(!adminAuth)return;
  const slug=currentSlug||LEGACY_DEFAULT_SLUG,status=document.getElementById('evlay-status');
  if(status)status.textContent='Enregistrement…';
  try{
    const settings=eventLayoutFormSettings();
    await saveEventHomePatch(slug,data=>{data.layout=settings;},'✓ Mise en page enregistrée pour cet événement (fiches PNG et grille Pilotes).');
    refreshEventLayout();
    const el=document.getElementById('evlay-status');if(el)el.textContent='Enregistré avec l’événement.';
  }catch(e){
    refreshEventLayout();render();
    const el=document.getElementById('evlay-status');if(el){el.style.color='var(--red)';el.textContent='Non enregistré : '+(e&&e.message?e.message:e);}
  }
}
async function resetEventLayoutForm(){
  if(!adminAuth)return;
  const slug=currentSlug||LEGACY_DEFAULT_SLUG,status=document.getElementById('evlay-status');
  if(status)status.textContent='Enregistrement…';
  try{
    await saveEventHomePatch(slug,data=>{delete data.layout;},'✓ Cet événement revient aux valeurs par défaut de mise en page.');
    refreshEventLayout();
    const el=document.getElementById('evlay-status');if(el)el.textContent='Valeurs par défaut réappliquées.';
  }catch(e){
    refreshEventLayout();render();
    const el=document.getElementById('evlay-status');if(el){el.style.color='var(--red)';el.textContent='Non enregistré : '+(e&&e.message?e.message:e);}
  }
}
async function saveEventInfoForm(){
  if(!currentSlug&&backendMulti)return;
  const slug=currentSlug||LEGACY_DEFAULT_SLUG;
  const val=id=>{const el=document.getElementById(id);return el&&typeof el.value==='string'?el.value.trim():'';};
  const selectedKind=val('evinfo-kind');
  if(backendMulti&&adminAuth&&selectedKind&&EVENT_KIND_MAP[selectedKind]&&eventContext&&eventContext.kind!==selectedKind){
    const ok=await setEventKind(slug,selectedKind,{skipConfirm:true});
    if(!ok)return;
  }
  const noCommEl=document.getElementById('evinfo-no-commission');
  const info={
    ...(eventContext?.data?.eventInfo||{}),
    car:val('evinfo-car'),
    schedule:val('evinfo-schedule'),
    briefing:val('evinfo-briefing'),
    formatText:val('evinfo-format'),
    rulesUrl:val('evinfo-rules'),
    skinsUrl:val('evinfo-skins'),
    registrationUrl:val('evinfo-registration'),
    discordUrl:val('evinfo-discord'),
    ...(noCommEl&&noCommEl.checked?{noCommission:true}:{})
  };
  if(!noCommEl||!noCommEl.checked)delete info.noCommission;
  const ruleDraft=readEventSportingRulesEditor();
  const oldRules=eventContext?.data?.eventInfo?.sportingRules;
  const defaultRules=defaultSportingRules(eventContext,{...getEventInfo(eventContext),car:info.car||getEventInfo(eventContext).car},pointsConfig());
  info.sportingRules=ruleDraft===null
    ?(Array.isArray(oldRules)?oldRules:defaultRules)
    :ruleDraft.filter(row=>row.label||row.value);
  for(const k of ['rulesUrl','skinsUrl','discordUrl','registrationUrl']){
    if(info[k]&&!isSafeHttpUrl(info[k])){
      alert('URL invalide pour '+k+' (doit commencer par https://, http:// ou /).');
      return;
    }
  }
  const hasAny=Object.values(info).some(Boolean);
  try{
    await saveEventHomePatch(slug,d=>{
      if(hasAny)d.eventInfo=info;
      else delete d.eventInfo;
    },'✓ Informations de l’onglet Accueil événement enregistrées.');
    // Le règlement saisi décrit un autre barème que celui appliqué aux classements :
    // proposer de l'appliquer (distribution, pole, meilleur tour…) plutôt que de laisser
    // la page publique afficher une règle qui n'est pas calculée.
    const divergence=info.sportingStructured?'':sportingRulesMismatch(eventContext,pointsConfig());
    const parsed=divergence?parseSportingRulesToPoints(info.sportingRules,pointsConfig()):null;
    if(parsed&&confirm('Le règlement sportif enregistré décrit un barème différent de celui appliqué aux classements :\n\n'+parsed.changes.join(' · ')+'\n\nAppliquer ces règles au barème des classements (Général, Joker, équipes, mobile, fiches Discord) ? OK = oui')){
      const applied=await applySportingRulesToPoints(info.sportingRules,{rerender:true});
      if(applied)return;
    }
  }catch(e){
    const statusEl=document.getElementById('event-poster-status');
    if(statusEl){statusEl.style.color='#9c3021';statusEl.textContent='✗ '+(e.message||e);}
    else alert('Erreur : '+(e.message||e));
  }
}

function triggerEventGalleryUpload(){
  const inp=document.getElementById('event-gallery-input');
  if(!inp){alert("Champ d'import galerie introuvable.");return;}
  inp.value='';
  if(typeof inp.click==='function')inp.click();
}
async function handleEventGalleryFile(ev){
  const files=Array.from(ev&&ev.target&&ev.target.files||[]);
  const slug=currentSlug||LEGACY_DEFAULT_SLUG;
  if(!files.length||!slug)return;
  const capEl=document.getElementById('evgal-caption');
  const caption=capEl&&typeof capEl.value==='string'?capEl.value.trim():'';
  const statusEl=document.getElementById('event-poster-status');
  if(statusEl){statusEl.style.color='#132d35';statusEl.textContent='⏳ Préparation des images (0 / '+files.length+')…';}
  try{
    // Traitement séquentiel pour limiter la mémoire, puis enregistrement unique :
    // si un fichier échoue aucune image du lot ne sera enregistrée partiellement.
    const images=[];
    for(const file of files){
      const dataUrl=await compressPosterImage(file);
      images.push({src:dataUrl,caption,filename:String(file.name||'').slice(0,255)});
      if(statusEl)statusEl.textContent='⏳ Préparation des images ('+images.length+' / '+files.length+')…';
    }
    await saveEventHomePatch(slug,d=>{
      const cur=Array.isArray(d.galleryImages)?d.galleryImages.slice():[];
      d.galleryImages=cur.concat(images);
    },'✓ '+images.length+' image'+(images.length>1?'s ajoutées':' ajoutée')+' à la galerie.');
  }catch(e){
    const message=e&&e.message?e.message:String(e);
    const detail=/HTTP 413|payload too large|entity too large/i.test(message)?'Les données de l’événement dépassent la taille acceptée par le serveur.':message;
    if(statusEl){statusEl.style.color='#9c3021';statusEl.textContent='✗ Import non enregistré : '+detail;}
    else alert('Import non enregistré : '+detail);
  }
}
async function removeEventGalleryImage(idx){
  const slug=currentSlug||LEGACY_DEFAULT_SLUG;
  if(!slug)return;
  try{
    await saveEventHomePatch(slug,d=>{
      const cur=Array.isArray(d.galleryImages)?d.galleryImages.slice():[];
      cur.splice(idx,1);
      if(cur.length)d.galleryImages=cur;
      else delete d.galleryImages;
    },'✓ Image retirée de la galerie.');
  }catch(e){
    alert('Erreur : '+(e.message||e));
  }
}

// Catalogue local : métadonnées uniquement, jamais les fichiers des mods.
let localModsCatalog=null,localModsBusy=false,localModsMessage='',localModQueuedTracks=[],localModQueuedSlug=null;
function syncLocalModQueueScope(){
  if(localModQueuedSlug!==currentSlug){localModQueuedTracks=[];localModQueuedSlug=currentSlug;}
}
async function loadLocalMods(scan=false){
  if(!adminAuth||localModsBusy)return;
  localModsBusy=true;localModsMessage='';render();
  try{
    const response=scan?await apiPost('/api/admin/local-mods/scan',{}):await apiGet('/api/admin/local-mods');
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||('HTTP '+response.status));
    localModsCatalog=data;
    localModsMessage=data.scannedAt?'Catalogue chargé. Les mods absents ne seront pas retirés des événements déjà enregistrés.':'Clique sur Actualiser pour analyser les dossiers du PC serveur.';
  }catch(error){localModsMessage='Erreur : '+error.message;}
  finally{localModsBusy=false;render();}
}
function localModChoices(){
  syncLocalModQueueScope();
  const saved=eventContext?.data?.modSelection||{};
  const cars=[...(localModsCatalog?.cars||[])],tracks=[...(localModsCatalog?.tracks||[])];
  for(const car of saved.cars||[])if(!cars.some(x=>x.id===car.id))cars.push({...car,unavailable:true});
  const savedTracks=Array.isArray(saved.tracks)&&saved.tracks.length?saved.tracks:(saved.track?[saved.track]:[]);
  for(const st of savedTracks)if(st&&!tracks.some(x=>x.id===st.id))tracks.push({...st,unavailable:true});
  return {cars,tracks,saved};
}
function localCarCurveSnapshot(value,metric){
  if(!Array.isArray(value))return [];
  return value.slice(0,120).map(point=>{
    const rpm=Array.isArray(point)?point[0]:point&&typeof point==='object'?point.rpm:undefined;
    const reading=Array.isArray(point)?point[1]:point&&typeof point==='object'
      ?(point.value??point[metric]??point.power??point.torque??point.bhp)
      :undefined;
    const x=typeof rpm==='number'?rpm:(typeof rpm==='string'&&rpm.trim()?Number(rpm):NaN);
    const y=typeof reading==='number'?reading:(typeof reading==='string'&&reading.trim()?Number(reading):NaN);
    return Number.isFinite(x)&&x>=0&&x<=20000&&Number.isFinite(y)&&y>=0&&y<=10000
      ?{rpm:x,value:y}
      :null;
  }).filter(Boolean).sort((a,b)=>a.rpm-b.rpm);
}
function isSafeCarMedia(value){
  const s=String(value||'').trim();
  if(/^assets\/mod-previews\/[0-9a-f]{64}\.(?:jpg|png)$/.test(s))return true;
  return s.length<=450000&&/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(s);
}
function localCarSnapshot(car){
  const source=car&&typeof car==='object'?car:{};
  const specs=source.specs&&typeof source.specs==='object'?source.specs:{};
  const allowedSpecs=['bhp','torque','weight','topspeed','acceleration','pwratio','range'];
  const safeSpecs={};
  allowedSpecs.forEach(key=>{if(typeof specs[key]==='string'&&specs[key].trim())safeSpecs[key]=specs[key].trim().slice(0,100);});
  const url=String(source.url||'').trim().slice(0,500);
  const logo=isSafeCarMedia(source.logo)?String(source.logo).trim():'';
  const metadataSource=String(source.metadataSource||'').trim().slice(0,40);
  return {
    id:String(source.id||'').slice(0,128),name:String(source.name||source.id||'Voiture').trim().slice(0,300),
    brand:String(source.brand||'').trim().slice(0,200),category:String(source.category||'').trim().slice(0,200),
    year:String(source.year||'').trim().slice(0,32),country:String(source.country||'').trim().slice(0,120),
    author:String(source.author||'').trim().slice(0,200),version:String(source.version||'').trim().slice(0,80),
    url:/^https?:\/\//i.test(url)&&isSafeHttpUrl(url)?url:'',
    description:String(source.description||'').trim().slice(0,4000),
    tags:Array.isArray(source.tags)?source.tags.slice(0,12).map(tag=>String(tag||'').trim().slice(0,80)).filter(Boolean):[],
    ...(logo?{logo}:{}),
    liveries:(Array.isArray(source.liveries)?source.liveries:[]).slice(0,80).filter(s=>s&&isSafeCarMedia(s.image)).map(s=>({id:String(s.id||'').slice(0,128),image:String(s.image).trim(),name:String(s.name||'Livrée').slice(0,120),team:String(s.team||'').slice(0,120),number:String(s.number||'').slice(0,16)})),
    specs:safeSpecs,
    powerCurve:localCarCurveSnapshot(source.powerCurve,'power'),
    torqueCurve:localCarCurveSnapshot(source.torqueCurve,'torque'),
    ...(metadataSource?{metadataSource}:{}),
    metadataAvailable:source.metadataAvailable===true
  };
}
function selectedLocalCarIds(){
  const checkboxes=typeof document.querySelectorAll==='function'
    ?Array.from(document.querySelectorAll('#local-mod-cars input[data-local-car-id]')||[]):[];
  if(checkboxes.length)return new Set(checkboxes.filter(input=>input.checked).map(input=>input.value));
  const legacy=document.getElementById('local-mod-cars');
  return new Set(Array.from(legacy&&legacy.selectedOptions||[],option=>option.value));
}
function updateLocalModCount(){
  const count=document.getElementById('local-mod-car-count');
  if(count)count.textContent=String(selectedLocalCarIds().size);
}
function readLocalModSelection(){
  syncLocalModQueueScope();
  const carsBox=document.getElementById('local-mod-cars'),trackSelect=document.getElementById('local-mod-track');
  if(!carsBox||!trackSelect)return null;
  const choices=localModChoices(),ids=selectedLocalCarIds();
  const toSnapshot=t=>({id:t.id,trackId:t.trackId,layoutId:t.layoutId,name:t.name,country:t.country||'',length:t.length||'',metadataAvailable:t.metadataAvailable===true});
  const pickedTracks=[],seenTracks=new Set();
  for(const qt of localModQueuedTracks){
    const found=choices.tracks.find(item=>item.id===qt.id)||qt;
    if(found&&!seenTracks.has(found.id)){seenTracks.add(found.id);pickedTracks.push(toSnapshot(found));}
  }
  if(trackSelect.value&&!seenTracks.has(trackSelect.value)){
    const found=choices.tracks.find(item=>item.id===trackSelect.value);
    if(found){seenTracks.add(found.id);pickedTracks.push(toSnapshot(found));}
  }
  return {
    version:1,
    cars:choices.cars.filter(car=>ids.has(car.id)).map(localCarSnapshot),
    track:pickedTracks[0]||null,
    tracks:pickedTracks
  };
}
function queueLocalModTrack(){
  syncLocalModQueueScope();
  const trackSelect=document.getElementById('local-mod-track');
  if(!trackSelect||!trackSelect.value)return;
  const {tracks}=localModChoices();
  const found=tracks.find(item=>item.id===trackSelect.value);
  if(!found)return;
  if(!localModQueuedTracks.some(x=>x.id===found.id)){
    localModQueuedTracks.push({id:found.id,trackId:found.trackId,layoutId:found.layoutId,name:found.name,country:found.country||'',length:found.length||'',metadataAvailable:found.metadataAvailable===true});
  }
  trackSelect.value='';
  render();
}
function unqueueLocalModTrack(idx){
  syncLocalModQueueScope();
  localModQueuedTracks.splice(idx,1);
  render();
}
async function requestLocalCircuitImport(track,dateKey,roundNumber){
  const id=String(track?.id||'');
  const trackId=String(track?.trackId||id.split('/')[0]||'');
  const layoutId=String(track?.layoutId||(id.includes('/')?id.slice(id.indexOf('/')+1):''));
  const response=await apiPost('/api/admin/circuits/import-local',{
    trackId,layoutId,name:track?.name||'',date:dateKey||undefined,round:roundNumber||undefined
  });
  const result=await response.json().catch(()=>({error:'Réponse illisible du serveur'}));
  if(!response.ok)throw new Error(result.error||('HTTP '+response.status));
  return result&&typeof result==='object'?result:{};
}
function localCircuitImportIssue(result,error){
  if(error)return String(error);
  const warnings=Array.isArray(result?.warnings)?result.warnings:[];
  return warnings.find(w=>/fast_lane|circuit absent/i.test(String(w)))||warnings[0]||'Fichiers techniques du circuit indisponibles.';
}
function localCircuitImportDetails(result){
  const warnings=Array.isArray(result?.warnings)?result.warnings:[];
  const completeness=result?.round?.technicalUnavailable
    ?' Les métadonnées disponibles sont conservées, mais le tracé ou le profil technique manque.'
    :'';
  return completeness+(warnings.length?` Avertissements : ${warnings.slice(0,2).join(' ; ')}${warnings.length>2?'…':''}`:'');
}
function nextCircuitRoundNumber(data,dateKey){
  const cleanDate=dateKey?String(dateKey).slice(0,10):'';
  const rows=Array.isArray(data?.circuitRounds)?data.circuitRounds:[];
  const cached=circuitsCache&&Array.isArray(circuitsCache.rounds)?circuitsCache.rounds:[];
  if(cleanDate){
    const sameDateFiche=[...rows,...cached].find(row=>row&&String(row.date||'').slice(0,10)===cleanDate&&Number.isInteger(Number(row.round))&&Number(row.round)>0);
    if(sameDateFiche)return Number(sameDateFiche.round);
  }
  let highest=isLolaEvent()?6:0;
  rows.forEach(row=>{const n=Number(row&&row.round);if(Number.isInteger(n)&&n>highest)highest=n;});
  cached.forEach(row=>{const n=Number(row&&row.round);if(Number.isInteger(n)&&n>highest)highest=n;});
  return highest+1;
}
function upsertLocalCircuitRound(data,incoming){
  if(!data||!incoming||!incoming.name)return;
  const rows=Array.isArray(data.circuitRounds)?data.circuitRounds.slice():[];
  const index=incoming.id?rows.findIndex(row=>row&&row.id===incoming.id):-1;
  if(index>=0)rows[index]={...rows[index],...incoming};
  else rows.push(incoming);
  rows.sort((a,b)=>(Number(a.round)||999)-(Number(b.round)||999)||String(a.date||'').localeCompare(String(b.date||'')));
  data.circuitRounds=rows;
}
function filterLocalModOptions(input,selectId){
  const query=input.value.toLocaleLowerCase('fr');
  const select=document.getElementById(selectId);
  if(!select)return;
  const rows=typeof select.querySelectorAll==='function'?Array.from(select.querySelectorAll('.local-mod-car-option')||[]):[];
  if(rows.length){
    rows.forEach(row=>{
      const check=row.querySelector('input[type="checkbox"]');
      row.hidden=!!query&&!(check&&check.checked)&&!row.textContent.toLocaleLowerCase('fr').includes(query);
    });
    return;
  }
  if(select.options)for(const option of select.options)option.hidden=!!option.value&&!option.selected&&!option.textContent.toLocaleLowerCase('fr').includes(query);
}
async function importSelectedLiveries(cars){
  for(const car of cars){
    const res=await apiPost('/api/admin/cars/import-liveries',{id:car.id});
    if(!res.ok)throw Error('Import des livrées impossible : '+car.name+' (HTTP '+res.status+')');
    const {liveries,logo}=await res.json();
    const saved=eventContext?.data?.carSheets?.find(row=>row.id===car.id);
    if(Array.isArray(liveries))car.liveries=liveries;
    else if(!car.liveries?.length&&saved?.liveries)car.liveries=saved.liveries;
    if(logo)car.logo=logo;
    else if(!car.logo&&saved?.logo)car.logo=saved.logo;
  }
}
async function saveLocalModSelection(){
  if(!adminAuth||!currentSlug)return;
  const selected=readLocalModSelection();if(!selected)return;
  const slug=currentSlug;
  const selectedTracks=Array.isArray(selected.tracks)&&selected.tracks.length?selected.tracks:(selected.track?[selected.track]:[]);
  try{
    await importSelectedLiveries(selected.cars);
    const importedSheets=[];
    for(const trk of selectedTracks){
      const imported=await requestLocalCircuitImport(trk,null,null);
      if(imported?.round)importedSheets.push(imported.round);
    }
    await saveEventHomePatch(slug,data=>{
      const previousCars=Array.isArray(data.modSelection?.cars)?data.modSelection.cars:[];
      const previousName=previousCars.map(car=>car.name).filter(Boolean).join(' / ');
      const previousSheets=Array.isArray(data.carSheets)?data.carSheets:[];
      const oldPool=[...(Array.isArray(data.modSelection?.trackSheets)?data.modSelection.trackSheets:[]),...(data.modSelection?.trackSheet?[data.modSelection.trackSheet]:[])];
      const finalTrackSheets=selectedTracks.map(trk=>{
        const fresh=importedSheets.find(s=>s.trackId===trk.trackId&&(s.layoutId||'')===(trk.layoutId||''));
        const old=oldPool.find(s=>s&&s.trackId===trk.trackId&&(s.layoutId||'')===(trk.layoutId||''));
        if(fresh&&!(fresh.technicalUnavailable&&old?.outline))return fresh;
        return old||fresh||null;
      }).filter(Boolean);
      if(finalTrackSheets.length){
        selected.trackSheet=finalTrackSheets[0];
        selected.trackSheets=finalTrackSheets;
      }else if(selected.track&&selected.track.id===data.modSelection?.track?.id&&data.modSelection?.trackSheet){
        selected.trackSheet=data.modSelection.trackSheet;
      }
      data.modSelection=selected;
      circuitsCache=null;circuitsError='';
      if(selected.cars.length){
        data.eventInfo={...(data.eventInfo||{}),car:selected.cars.map(car=>car.name).join(' / ')};
        data.carSheets=selected.cars.map(car=>{
          const fresh=localCarSnapshot(car);
          const old=previousSheets.find(sheet=>sheet&&sheet.id===fresh.id);
          return !fresh.metadataAvailable&&old?old:fresh;
        });
      }else{
        delete data.carSheets;
        if(data.eventInfo&&data.eventInfo.car===previousName){
          delete data.eventInfo.car;
          if(!Object.values(data.eventInfo).some(Boolean))delete data.eventInfo;
        }
      }
    },'✓ Sélection des voitures, fiche(s) locale(s) et circuit(s) enregistrés pour cet événement.');
    localModQueuedTracks=[];
  }catch(error){alert('Enregistrement impossible : '+error.message);}
}
async function clearEventSavedMods(){
  if(!adminAuth||!currentSlug)return;
  const evName=eventContext?.name||currentSlug;
  if(!confirm(`Vider sur le serveur toutes les voitures et tous les circuits enregistrés pour « ${evName} » (sélection modSelection, fiches Voitures carSheets et fiches Circuits circuitRounds) ?\n\nLes résultats de course, le classement et tes fichiers Assetto Corsa sur le disque ne seront PAS touchés.`))return;
  try{
    await saveEventHomePatch(currentSlug,data=>{
      const prevCars=Array.isArray(data.modSelection?.cars)?data.modSelection.cars:[];
      const prevCarLabel=prevCars.map(c=>c&&c.name).filter(Boolean).join(' / ');
      delete data.modSelection;
      delete data.carSheets;
      delete data.circuitRounds;
      if(data.eventInfo&&prevCarLabel&&data.eventInfo.car===prevCarLabel){
        delete data.eventInfo.car;
        if(!Object.values(data.eventInfo).some(Boolean))delete data.eventInfo;
      }
    },`✓ Voitures et circuits enregistrés vidés sur le serveur pour « ${evName} ».`);
    localModQueuedTracks=[];
    circuitsCache=null;circuitsError='';
    render();
  }catch(error){alert('Impossible de vider la sélection enregistrée : '+(error.message||error));}
}
async function addLocalModRound(){
  if(!adminAuth||!currentSlug)return;
  const selected=readLocalModSelection(),day=document.getElementById('local-mod-date')?.value;
  const selectedTracks=selected?(Array.isArray(selected.tracks)&&selected.tracks.length?selected.tracks:(selected.track?[selected.track]:[])):[];
  if(!selectedTracks.length||!/^\d{4}-\d{2}-\d{2}$/.test(day||''))return alert('Choisis au moins un circuit et une date.');
  const existing=eventContext?.data?.customCalendar?.[day];
  const existingTracks=calendarRoundTracks(existing);
  const incomingEntries=selectedTracks.map(t=>({id:t.id,trackId:t.trackId,layoutId:t.layoutId,trackName:t.name,country:t.country||'',length:t.length||''}));
  const hasNewTracks=existingTracks.length>0&&incomingEntries.some(inc=>!existingTracks.some(old=>old.trackId.toLowerCase()===inc.trackId.toLowerCase()&&(old.layoutId||'').toLowerCase()===(inc.layoutId||'').toLowerCase()));
  if(existing){
    const msg=hasNewTracks
      ?`Une manche est déjà prévue le ${day} (${calendarRoundLabel(existing)}). Ajouter ce(s) circuit(s) à la même manche ?`
      :'Remplacer la manche prévue à cette date ?';
    if(!confirm(msg))return;
  }

  const targetRoundNumber=nextCircuitRoundNumber(eventContext?.data,day);
  const localImports=[];
  let localImportError='';
  for(const t of selectedTracks){
    try{localImports.push(await requestLocalCircuitImport(t,day,targetRoundNumber));}
    catch(error){if(!localImportError)localImportError=error.message||String(error);}
  }
  const primaryImport=localImports.find(x=>x&&x.round)||localImports[0]||null;
  const importIssue=localCircuitImportIssue(primaryImport,localImportError);
  const importedCount=localImports.filter(x=>x&&x.round).length;
  const savedMessage=importedCount
    ?(importedCount>1
      ?`✓ Manche mise à jour au calendrier avec ${importedCount} fiches Circuit.${localCircuitImportDetails(primaryImport)}`
      :primaryImport.round.technicalUnavailable
        ?`✓ Manche ajoutée au calendrier avec une fiche Circuit partielle.${localCircuitImportDetails(primaryImport)}`
        :`✓ Manche ajoutée au calendrier et fiche Circuit locale importée.${localCircuitImportDetails(primaryImport)}`)
    :`✓ Manche ajoutée au calendrier. Fiche Circuit indisponible : ${importIssue}`;

  const previousCalendar=customCalendar;
  try{
    await saveEventHomePatch(currentSlug,data=>{
      const mergedEntry=hasNewTracks
        ?mergeCalendarRoundTracks(data.customCalendar?.[day],incomingEntries)
        :mergeCalendarRoundTracks(null,incomingEntries);
      data.customCalendar={...(data.customCalendar||{}),[day]:mergedEntry};
      customCalendar=data.customCalendar;
      const number=nextCircuitRoundNumber(data,day);
      for(const imp of localImports){
        if(imp?.round){
          upsertLocalCircuitRound(data,{...imp.round,round:number,label:`M${number}`});
          circuitsCache=null;circuitsError='';
        }
      }
    },savedMessage);
    customCalendar=eventContext.data.customCalendar;
    localModQueuedTracks=[];
  }catch(error){customCalendar=previousCalendar;alert('Ajout impossible : '+error.message);}
}
function renderLocalModsPanel(){
  const {cars,tracks,saved}=localModChoices();
  const statuses={available:'Accessible',missing:'Absent (ignoré)',unreadable:'Lecture refusée / erreur','not-scanned':'Pas encore analysé'};
  const sourceName=id=>{const p=localModsCatalog?.sources?.find(s=>s.id===id)?.path||'';return /^[a-z]:/i.test(p)?p.slice(0,2):(id||'catalogue local');};
  const suffix=item=>item.unavailable?' — disponibilité à vérifier':(' — '+sourceName(item.source)+(item.metadataAvailable?'':' · nom de dossier'));
  const selectedCount=(saved.cars||[]).length;
  const queueHtml=localModQueuedTracks.length
    ?`<div id="local-mod-track-queue" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">${localModQueuedTracks.map((qt,qi)=>`<span class="tag" style="display:inline-flex;align-items:center;gap:6px">${esc(qt.name||qt.id)} <button type="button" onclick="unqueueLocalModTrack(${qi})" aria-label="Retirer ${esc(qt.name||qt.id)}" style="background:none;border:none;color:inherit;cursor:pointer;font-weight:700;padding:0">✕</button></span>`).join('')}</div>`
    :'';
  return `<section class="adm-subpanel"><div class="adm-subhead"><div><div class="eyebrow">Mods installés · catalogue du PC serveur</div><h3>Préparer le plateau et le circuit</h3></div><div class="controls" style="margin:0"><button type="button" class="btn secondary small" onclick="loadLocalMods(false)" ${localModsBusy?'disabled':''}>Charger le catalogue</button><button type="button" class="btn small" onclick="loadLocalMods(true)" ${localModsBusy?'disabled':''}>${localModsBusy?'Analyse en cours…':'Actualiser les voitures et circuits'}</button></div></div><p class="note" style="margin-top:0">Lecture seule des dossiers configurés. Aucun mod n’est téléchargé, déplacé ou configuré. Les disques absents sont ignorés ; les premières sources ont priorité sur les doublons.</p>
    <p class="note" role="status">${esc(localModsMessage)}</p>
    ${localModsCatalog?`<p class="note">${localModsCatalog.cars.length} voitures · ${localModsCatalog.tracks.length} circuits / variantes${localModsCatalog.scannedAt?' · analysés le '+esc(new Date(localModsCatalog.scannedAt).toLocaleString('fr-FR')):''}</p><ul class="note">${localModsCatalog.sources.map(s=>`<li>${esc(s.path)} : ${esc(statuses[s.status]||s.status)}</li>`).join('')}</ul>${localModsCatalog.warnings.length?`<details><summary>Avertissements de lecture (${localModsCatalog.warnings.length})</summary><ul class="note">${localModsCatalog.warnings.map(w=>'<li>'+esc(w)+'</li>').join('')}</ul></details>`:''}`:''}
    <div class="grid local-mod-selection-grid"><div><label for="local-mod-car-search">Voitures à engager (<span id="local-mod-car-count">${selectedCount}</span> sélectionnée(s))</label><input id="local-mod-car-search" type="search" placeholder="Rechercher une voiture…" oninput="filterLocalModOptions(this,'local-mod-cars')"><div id="local-mod-cars" class="local-mod-car-list" role="group" aria-label="Voitures de l’événement">${cars.length?cars.map(car=>`<label class="local-mod-car-option"><input type="checkbox" data-local-car-id value="${esc(car.id)}" ${(saved.cars||[]).some(item=>item.id===car.id)?'checked':''} onchange="updateLocalModCount()"><span><b>${esc(car.name)}</b><small>${esc(car.brand||car.category||'Voiture')} · ${esc(car.id)}${suffix(car)}</small></span></label>`).join(''):'<span class="note">Aucune voiture chargée. Clique sur « Actualiser » pour analyser les mods installés.</span>'}</div><p class="note">Coche simplement une ou plusieurs voitures : cette sélection sera reprise lors de la création de l’événement.</p></div>
      <div style="display:flex;flex-direction:column;gap:10px"><label style="display:flex;flex-direction:column;gap:5px;font-size:12px;font-weight:700;color:#586260">Circuit(s) / variante(s) de la manche<input type="search" placeholder="Rechercher un circuit…" oninput="filterLocalModOptions(this,'local-mod-track')"><select id="local-mod-track" aria-label="Circuit et variante" style="width:100%"><option value="">— Sans circuit sélectionné —</option>${tracks.map(track=>`<option value="${esc(track.id)}" ${saved.track?.id===track.id?'selected':''}>${esc(track.name+' ['+track.id+']'+suffix(track))}</option>`).join('')}</select></label><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button type="button" class="btn secondary small" onclick="queueLocalModTrack()">+ Ajouter ce circuit à la manche</button><span class="note" style="margin:0">Permet d’associer plusieurs circuits à une même manche.</span></div>${queueHtml}<label style="display:flex;flex-direction:column;gap:5px;font-size:12px;font-weight:700;color:#586260">Date de la manche (optionnelle à la création)<input type="date" id="local-mod-date" style="background:#fbf7ec;border:1px solid #b3a78e"></label></div></div>
    <p class="note">À la création d’un événement ou d’une manche, la fiche Circuit est importée automatiquement lorsque les fichiers techniques du mod sont disponibles. Tu peux ajouter plusieurs circuits sur une même date en les ajoutant à la liste ou en cliquant à nouveau sur « Ajouter la manche sélectionnée » avec la même date.</p>
    <div class="controls" style="margin-bottom:0">${currentSlug?`<button type="button" class="btn" onclick="saveLocalModSelection()">Enregistrer la sélection · ${esc(eventContext?.name||currentSlug)}</button><button type="button" class="btn secondary" onclick="addLocalModRound()">Ajouter la manche sélectionnée</button><button type="button" class="btn secondary" onclick="clearEventSavedMods()">🧹 Vider voitures &amp; circuits enregistrés</button>`:''}<button type="button" class="btn secondary" onclick="createEventPrompt()">+ Créer un événement avec cette sélection</button></div></section>`;
}

// Les traductions appartiennent à l'événement, pas au catalogue ni au mod.
function sheetTextKey(kind,row){
  return kind+':'+(kind==='car'?row.id:(row.driveFolderId||row.id||row.name));
}
function sheetDescription(kind,row){
  return eventContext?.data?.sheetTranslations?.[sheetTextKey(kind,row)]||row.description||'';
}
let eventSheetTab='settings',adminCircuitBase=null,adminCircuitError='';
async function openEventSheetTab(tab){
  eventSheetTab=tab;render();
  if(tab==='settings'||!isLolaEvent()||adminCircuitBase)return;
  try{
    const res=await apiGet('/data/circuits.json');
    if(!res.ok)throw new Error('HTTP '+res.status);
    const base=await res.json();
    if(!Array.isArray(base.rounds))throw new Error('Calendrier invalide');
    adminCircuitBase=base.rounds;adminCircuitError='';
  }catch(e){adminCircuitError=e.message;}
  render();
}
function adminSheetRounds(data){
  const merged=mergeCircuitRounds(isLolaEvent()?(adminCircuitBase||[]):[],data.circuitRounds||[]);
  return merged.concat(eventCircuitPlaceholders(merged,data));
}
function renderEventSheetTools(showNav=true){
  if(!currentSlug||!eventContext||eventSheetTab==='settings')return '';
  const nav=!showNav?'':`<div class="controls" style="margin-top:0"><button type="button" class="btn secondary small" onclick="openEventSheetTab('settings')">← Retour à la gestion des événements</button></div>`;
  if(isLolaEvent()&&!adminCircuitBase)return nav+`<p class="note">${adminCircuitError?'Calendrier indisponible : '+esc(adminCircuitError)+'. Cliquez à nouveau sur l’onglet pour réessayer.':'Chargement du calendrier…'}</p>`;
  const data=eventContext.data||{},rows=adminSheetRounds(data);
  const heading=`<h3>${esc(eventContext.name)}</h3><p id="event-poster-status" class="note" role="status"></p>`;
  if(eventSheetTab==='refresh')return nav+heading+'<p class="note">Relire les fichiers du circuit et publier la fiche de cette manche, sans ajouter de manche au calendrier.</p>'+ (rows.map((r,i)=>{
    const source=r.driveFolderId?'Drive':r.localTrackId||r.trackId?'Mod local':'';
    return `<div class="admin-round" style="margin-bottom:10px"><b>${esc(r.label)} · ${esc(r.name)}</b> ${esc(r.date||'')} · ${source?`<button type="button" class="btn secondary small" onclick="refreshEventCircuit(${i},this)">Actualiser depuis ${source}</button>`:'Source inconnue : utilise le secours Drive depuis la fiche Circuit.'}</div>`;
  }).join('')||'<p class="note">Aucune manche associée.</p>');
  const entries=[...eventCarSheets(eventContext).map(r=>['car',r]),...rows.map(r=>['track',r])];
  const seen=new Set();
  const forms=entries.map(([kind,r])=>{
    const key=sheetTextKey(kind,r),value=data.sheetTranslations?.[key]||'';
    if(seen.has(key)||(!r.description&&!value))return '';seen.add(key);
    return `<section class="admin-round" style="margin-bottom:12px"><h3>${kind==='car'?'Voiture':'Circuit'} · ${esc(r.name)}</h3><details open><summary>Texte original du mod</summary><p style="white-space:pre-wrap">${esc(r.description||'')}</p></details><label>Traduction française<textarea class="admin-input" style="display:block;width:100%" rows="5" maxlength="6000" data-key="${esc(key)}">${esc(value)}</textarea></label><button type="button" class="btn" style="margin-top:8px" onclick="saveSheetTranslation(this)">Enregistrer la traduction</button></section>`;
  }).join('');
  return nav+heading+'<p class="note">La fiche publique affiche le français. Videz le champ pour revenir au texte original.</p>'+(forms||'<p class="note">Aucune description importée à traduire.</p>');
}
async function saveSheetTranslation(button){
  if(!adminAuth||!currentSlug)return;
  const field=button.parentElement.querySelector('textarea'),key=field.dataset.key,value=field.value.trim().slice(0,6000);
  button.disabled=true;
  try{
    await saveEventHomePatch(currentSlug,data=>{
      const texts={...data.sheetTranslations};
      if(value)texts[key]=value;else delete texts[key];
      data.sheetTranslations=texts;
    },'Traduction enregistrée.');
  }catch(e){alert('Traduction non enregistrée : '+e.message);}finally{button.disabled=false;}
}
async function refreshEventCircuit(index,button){
  if(!adminAuth||!currentSlug)return;
  const slug=currentSlug,old=adminSheetRounds(eventContext.data)[index];
  if(!old)return;
  button.disabled=true;button.textContent='Lecture en cours…';
  try{
    let result;
    if(old.driveFolderId){
      const res=await apiPost('/api/admin/circuits/import',{driveUrl:old.driveFolderId,round:old.round});
      result=await res.json();if(!res.ok)throw new Error(result.error||'Import Drive impossible');
    }else{
      result=await requestLocalCircuitImport({trackId:old.localTrackId||old.trackId,layoutId:old.localLayoutId||old.layoutId||'',name:old.name},old.date,old.round);
    }
    if(!result.round)throw new Error(localCircuitImportIssue(result));
    if(old.outline&&result.round.technicalUnavailable)throw new Error('Tracé illisible : la fiche complète existante est conservée.');
    await saveEventHomePatch(slug,data=>{
      const target=currentSlug===slug&&adminSheetRounds(data).find(r=>r.round===old.round);
      if(!target||sheetTextKey('track',target)!==sheetTextKey('track',old)||target.date!==old.date)throw new Error('La manche a changé. Rechargez l’événement.');
      const rows=[...(data.circuitRounds||[])];
      let i=rows.findIndex(r=>old.id&&r.id===old.id);
      if(i<0)i=rows.findIndex(r=>Number(r.round)===old.round&&sheetTextKey('track',r)===sheetTextKey('track',old));
      if(i<0&&rows.filter(r=>Number(r.round)===old.round).length<=1)i=rows.findIndex(r=>Number(r.round)===old.round);
      if(i<0)i=rows.findIndex(r=>!Number(r.round)&&sheetTextKey('track',r)===sheetTextKey('track',old)&&r.name===old.name);
      const fresh={...result.round,round:old.round,label:target.label,technicalUnavailable:!!result.round.technicalUnavailable,
        sectorFractions:result.round.sectorFractions||[],importWarnings:result.warnings||[],importedFiles:Object.values(result.files||{}).map(f=>f.name)};
      for(const k of ['date','dateLabel','status','winner','stats','format','id'])if(target[k]!=null)fresh[k]=target[k];
      if(!fresh.hero&&target.hero)fresh.hero=target.hero;
      if(Array.isArray(target.profiles)&&target.profiles.length){
        fresh.layoutKey=target.layoutKey;
        fresh.profiles=target.profiles.map(p=>p.key!==target.layoutKey?p:{...p,lengthM:fresh.lengthM,lengthStr:fresh.lengthStr,elevation:fresh.elevation,outline:fresh.outline,profile:fresh.profile});
      }
      if(i<0)rows.push(fresh);else rows[i]={...rows[i],...fresh};
      data.circuitRounds=rows;
    },'Fiche actualisée.'+localCircuitImportDetails(result));
    if(currentSlug===slug){circuitsCache=null;circuitsError='';}
  }catch(e){alert('Fiche non actualisée : '+e.message);}finally{button.disabled=false;button.textContent='Actualiser depuis '+(old.driveFolderId?'Drive':'Mod local');}
}
async function fetchCircuitRoundRefresh(old){
  if(!old)return null;
  if(old.driveFolderId){
    const res=await apiPost('/api/admin/circuits/import',{driveUrl:old.driveFolderId,round:old.round});
    const result=await res.json().catch(()=>({}));
    if(!res.ok)throw new Error(result.error||'Import Drive impossible');
    return result;
  }
  const trackId=old.localTrackId||old.trackId;
  if(!trackId)return null;
  return requestLocalCircuitImport({trackId,layoutId:old.localLayoutId||old.layoutId||'',name:old.name},old.date,old.round);
}
async function backfillCircuitWorldProjection(){
  const data=eventContext&&eventContext.data;
  if(!data||typeof data!=='object'||!adminToken)return {refreshed:0,missing:0};
  const candidates=[];
  if(Array.isArray(data.circuitRounds))candidates.push(...data.circuitRounds);
  if(data.modSelection?.trackSheet)candidates.push(data.modSelection.trackSheet);
  if(Array.isArray(data.modSelection?.trackSheets))candidates.push(...data.modSelection.trackSheets);
  const need=candidates.filter(r=>r&&r.outline&&r.outline.path&&!r.outline.worldProjection&&(r.driveFolderId||r.localTrackId||r.trackId));
  if(!need.length)return {refreshed:0,missing:0};
  const cache=new Map();
  let refreshed=0,missing=0;
  for(const row of need){
    const key=row.driveFolderId?('drive:'+row.driveFolderId):('local:'+(row.localTrackId||row.trackId)+':'+(row.localLayoutId||row.layoutId||''));
    if(!cache.has(key)){
      try{
        const res=await fetchCircuitRoundRefresh(row);
        cache.set(key,res&&res.round&&!res.round.technicalUnavailable&&res.round.outline&&res.round.outline.worldProjection?res.round:null);
      }catch(_){
        cache.set(key,null);
      }
    }
    const fresh=cache.get(key);
    if(fresh){
      row.outline=fresh.outline;
      if(Array.isArray(row.profiles)&&row.profiles.length){
        row.profiles=row.profiles.map(p=>(p&&(!row.layoutKey||p.key===row.layoutKey))?{...p,outline:fresh.outline}:p);
      }
      refreshed++;
    }else{
      missing++;
    }
  }
  if(refreshed>0){circuitsCache=null;circuitsError='';}
  return {refreshed,missing};
}
async function refreshCircuitRoundFromInspector(idx,button){
  if(!adminAuth||!currentSlug)return;
  const slug=currentSlug,old=circuitsCache&&Array.isArray(circuitsCache.rounds)?circuitsCache.rounds[idx]:null;
  if(!old)return;
  const prevLabel=button?button.textContent:'';
  if(button){button.disabled=true;button.textContent='Actualisation…';}
  try{
    const result=await fetchCircuitRoundRefresh(old);
    if(!result||!result.round)throw new Error(localCircuitImportIssue(result));
    if(old.outline&&result.round.technicalUnavailable)throw new Error('Tracé illisible : la fiche complète existante est conservée.');
    await saveEventHomePatch(slug,data=>{
      const rows=Array.isArray(data.circuitRounds)?[...data.circuitRounds]:[];
      let i=rows.findIndex(r=>old.id&&r.id===old.id);
      if(i<0)i=rows.findIndex(r=>Number(r.round)===Number(old.round)&&sheetTextKey('track',r)===sheetTextKey('track',old));
      if(i<0)i=rows.findIndex(r=>(r.localTrackId||r.trackId||r.driverFolder)===(old.localTrackId||old.trackId||old.driverFolder)&&(r.localLayoutId||r.layoutId||'')===(old.localLayoutId||old.layoutId||''));
      if(i>=0){
        const cur={...rows[i],outline:result.round.outline};
        if(result.round.elevation)cur.elevation=result.round.elevation;
        if(result.round.profile)cur.profile=result.round.profile;
        if(Array.isArray(cur.profiles)&&cur.profiles.length){
          cur.profiles=cur.profiles.map(p=>p.key!==cur.layoutKey?p:{...p,outline:result.round.outline,elevation:result.round.elevation||p.elevation,profile:result.round.profile||p.profile});
        }
        rows[i]=cur;
        data.circuitRounds=rows;
      }else{
        const fresh={...result.round,round:old.round,label:old.label||`M${old.round||1}`};
        for(const k of ['date','dateLabel','status','winner','stats','format','id'])if(old[k]!=null)fresh[k]=old[k];
        rows.push(fresh);
        data.circuitRounds=rows;
      }
      if(data.modSelection?.trackSheet&&(data.modSelection.trackSheet.trackId===(old.localTrackId||old.trackId))){
        data.modSelection.trackSheet={...data.modSelection.trackSheet,outline:result.round.outline};
      }
      if(Array.isArray(data.modSelection?.trackSheets)){
        data.modSelection.trackSheets=data.modSelection.trackSheets.map(s=>s&&s.trackId===(old.localTrackId||old.trackId)&&(s.layoutId||'')===(old.localLayoutId||old.layoutId||'')?{...s,outline:result.round.outline}:s);
      }
    },'Fiche circuit actualisée.');
    if(currentSlug===slug){circuitsCache=null;circuitsError='';await circuitsData();render();}
  }catch(e){
    alert('Fiche non actualisée : '+e.message);
  }finally{
    if(button){button.disabled=false;button.textContent=prevLabel;}
  }
}

let eventsSubTab='catalog';
function openEventsSubTab(tab){eventsSubTab=tab==='editor'?'editor':'catalog';render();}
async function editAdminEvent(slug){
  if(!slug)return;
  if(currentSlug!==slug&&!await loadEvent(slug)){alert('Impossible de charger cet événement.');return;}
  eventSheetTab='settings';eventsSubTab='editor';render();
}
async function selectEditorEvent(slug){
  if(!slug)return;
  if(!await loadEvent(slug)){alert('Impossible de charger cet événement.');render();return;}
  round=0;sessionIndex=0;selectedRaceAdj=null;commissionIncidentSession='';commissionIncidentPilot='';driverId='';compareA='';compareB='';
  eventsSubTab='editor';render();
}

async function setArchiveOriginalKind(slug,kind){
  if(!adminAuth||!slug||!kind)return;
  try{
    const r=await apiPut('/api/events/'+encodeURIComponent(slug),{originalKind:kind});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(j.error||'Erreur de sauvegarde');
    const ev=events.find(e=>e.slug===slug);
    if(ev)ev.points_config=j.event?.points_config||{...(ev.points_config||{}),originalKind:kind};
    if(eventContext?.slug===slug)eventContext.pointsConfig=ev?.points_config||eventContext.pointsConfig;
    render();
  }catch(e){alert('Catégorie non enregistrée : '+e.message);render();}
}

function renderEventParticipantsEditor(){
  if(!eventContext||!currentSlug)return '';
  const data={...(eventContext.data||{}),sessions};
  const participants=GDSPEventCarFilter.participants(data);
  const roles=[['pilot','Pilote'],['staff','Staff'],['streamer','Streamer'],['guest','Guest'],['removed','Retiré']];
  const rows=participants.map(p=>`<div class="adm-driver"><b>${esc(p.name)}</b>${p.ambiguous?'<span class="note">Nom partagé : inscription à vérifier séparément.</span>':''}<select data-participant-id="${esc(p.id)}" aria-label="Rôle de ${esc(p.name)}">${roles.map(([id,label])=>`<option value="${id}" ${p.role===id?'selected':''}>${label}</option>`).join('')}</select><button type="button" class="btn secondary small" onclick="this.parentElement.querySelector('select').value='removed'">Retirer</button></div>`).join('');
  const unidentified=sessions.reduce((n,s)=>n+(Array.isArray(s?.results)?s.results:[]).filter(r=>r&&(r.id==null||String(r.id)==='')).length,0);
  return `<section class="adm-subpanel"><h3>Participants de l’événement</h3><p class="note">Seuls les pilotes comptent dans les résultats et classements de cet événement. Staff, Streamer, Guest et Retiré sont exclus, sans effacer les données. Pour rétablir une personne, choisis Pilote et enregistre.</p>${unidentified?`<p class="note" role="alert">⚠ ${unidentified} ligne(s) sans identifiant ne peuvent pas être attribuées à un participant automatiquement.</p>`:''}${rows||'<p class="note">Aucun participant détecté.</p>'}<button type="button" class="btn small" onclick="saveEventParticipants()">Enregistrer les participants</button></section>`;
}
async function saveEventParticipants(){
  if(!adminAuth||!currentSlug){alert('Connexion administrateur requise.');return}
  const allowed=new Set(['pilot','staff','streamer','guest','removed']);
  const entries=[...document.querySelectorAll('[data-participant-id]')].map(el=>[el.dataset.participantId,el.value]).filter(([id,role])=>id&&allowed.has(role));
  try{await saveEventHomePatch(currentSlug,data=>{
    const roles=Object.assign(Object.create(null),data.participantRoles&&typeof data.participantRoles==='object'&&!Array.isArray(data.participantRoles)?data.participantRoles:{});
    for(const [id,role] of entries)roles[id]=role;
    data.participantRoles=roles;
  },'Participants enregistrés.');}
  catch(e){alert('Enregistrement impossible : '+(e.message||e));}
}
function renderEligibleCarsEditor(){
  if(!eventContext||!currentSlug)return '';
  const data=eventContext.data||{},selected=Array.isArray(data.eligibleCarModels)?data.eligibleCarModels:[];
  const available=new Set(selected.filter(x=>typeof x==='string'&&x.trim()));
  let unknown=0;
  for(const s of sessions)for(const r of (s.results||[])){
    if(r&&typeof r.model==='string'&&r.model.trim())available.add(r.model.trim());
    else if(r)unknown++;
  }
  for(const e of (Array.isArray(data.ahEntrants)?data.ahEntrants:[]))if(typeof e?.car==='string'&&e.car.trim())available.add(e.car.trim());
  for(const c of (Array.isArray(data.modSelection?.cars)?data.modSelection.cars:[]))if(typeof c?.id==='string'&&c.id.trim())available.add(c.id.trim());
  const norm=x=>String(x).trim().toLowerCase();
  const models=[...available].sort((a,b)=>a.localeCompare(b));
  const options=models.map(model=>`<label style="display:flex;align-items:center;gap:8px"><input type="checkbox" data-eligible-model="${esc(model)}" ${selected.some(v=>norm(v)===norm(model))?'checked':''}> <code>${esc(model)}</code></label>`).join('');
  return `<section class="adm-subpanel"><h3>Voitures admises aux résultats</h3><p class="note">Coche les modèles de course de cet événement. Aucun modèle coché : tous les résultats sont conservés. Les résultats d’un modèle non coché ne comptent pas dans les classements ; les données sources restent conservées. Les modèles inconnus restent comptés.</p>${options||'<p class="note">Aucun modèle détecté : importe d’abord des résultats ou sélectionne des voitures.</p>'}${unknown?`<p class="note" role="alert">⚠ ${unknown} ligne(s) de résultats sans modèle identifié restent comptées.</p>`:''}<button type="button" class="btn small" onclick="saveEligibleCars()">Enregistrer les voitures admises</button></section>`;
}
async function saveEligibleCars(){
  if(!adminAuth||!currentSlug){alert('Connexion administrateur requise.');return}
  const models=[...document.querySelectorAll('[data-eligible-model]')].filter(el=>el.checked).map(el=>el.dataset.eligibleModel).filter(Boolean);
  try{await saveEventHomePatch(currentSlug,data=>{if(models.length)data.eligibleCarModels=models;else delete data.eligibleCarModels;},'Voitures admises enregistrées.');}
  catch(e){alert('Enregistrement impossible : '+(e.message||e));}
}
function renderEventsAdmin(){
  const sheetTools=renderEventSheetTools();
  if(sheetTools&&eventSheetTab!=='settings')return sheetTools;

  const fileInput=`<input type="file" id="event-poster-input" accept="image/*" style="display:none" onchange="handleEventPosterFile(event)"><input type="file" id="event-gallery-input" accept="image/*" multiple style="display:none" onchange="handleEventGalleryFile(event)">`;
  const activeEv=currentSlug&&eventContext?eventContext:null;
  const safeCurrentSlug=activeEv?String(activeEv.slug||currentSlug||'').replace(/'/g,"\\'"):'';
  const isCatalog=eventsSubTab!=='editor';
  const subTabs=`${fileInput}<div class="adm-subtabs" role="tablist" aria-label="Gestion des événements">
    <button type="button" role="tab" id="adm-ev-tab-catalog" aria-selected="${isCatalog}" aria-controls="adm-ev-panel-catalog" onclick="openEventsSubTab('catalog')">Catalogue des événements <span class="adm-subtabs-badge">${events.length}</span></button>
    <button type="button" role="tab" id="adm-ev-tab-editor" aria-selected="${!isCatalog}" aria-controls="adm-ev-panel-editor" onclick="openEventsSubTab('editor')">Création &amp; modification d’événement <span class="adm-subtabs-badge">${activeEv?esc(activeEv.name||currentSlug||''):'Nouveau'}</span></button>
  </div><div id="event-poster-status" class="note" role="status" style="margin:10px 0 0"></div>`;

  const row=(e)=>{
    const safe=e.slug.replace(/'/g,"\\'");
    const isCurrent=currentSlug===e.slug;
    const tag = eventKindTagHtml(e.kind,{admin:true});
    const posterOn=hasEventPoster(e);
    let actions;
    if(e.kind==='archive'){
      const original=e.points_config?.originalKind||'';
      actions=`<label>Catégorie d’origine <select aria-label="Catégorie d’origine de ${esc(e.name)}" data-slug="${esc(e.slug)}" onchange="setArchiveOriginalKind(this.dataset.slug,this.value)"><option value="">À renseigner</option>${EVENT_KINDS.filter(k=>k.id!=='archive').map(k=>`<option value="${k.id}" ${original===k.id?'selected':''}>${esc(k.label)}</option>`).join('')}</select></label>
               <button class="btn secondary small" onclick="setEventKind('${safe}','championship')">Réactiver en GDSP Super Series</button>
               <button class="btn secondary small" onclick="setEventKind('${safe}','open')">Réactiver en open</button>`;
    }else{
      actions=`<button class="btn secondary small" onclick="setEventKind('${safe}','archive')">🏁 Clôturer (archiver)</button>`;
    }
    const posterBtns=posterOn
      ?`<button class="btn secondary small" onclick="triggerEventPosterUpload('${safe}')">🖼️ Changer l'affiche</button><button class="btn secondary small" onclick="removeEventPoster('${safe}')" title="Retirer l'affiche">✕ Affiche</button>`
      :`<button class="btn secondary small" onclick="triggerEventPosterUpload('${safe}')">🖼️ Insérer une affiche</button>`;
    return `<tr class="${isCurrent?'adm-ev-current-row':''}">
      <td>${tag}</td>
      <td><b>${esc(e.name)}</b>${isCurrent?' <span class="tag" style="margin-left:6px">▶ En cours</span>':''}<br><span class="muted" style="font-size:12px">${esc(e.slug)}</span></td>
      <td>${e.points_config&&e.points_config.globalCoef!=null?'×'+formatGlobalCoef(e.points_config.globalCoef):'—'}</td>
      <td>${posterOn?'<span class="tag live">✓ Active</span>':'<span class="muted">—</span>'}</td>
      <td>${new Date(e.updated_at).toLocaleDateString('fr-FR')}</td>
      <td style="text-align:right">
        <div class="adm-ev-actions">
          <button class="btn small" onclick="editAdminEvent('${safe}')">Éditer</button>
          <button class="btn secondary small" onclick="switchEvent('${safe}')">Ouvrir</button>
          <button class="btn secondary small" onclick="renameEvent('${safe}')">Modifier le titre</button>
          ${posterBtns}
          ${actions}
          <button class="btn secondary small" style="border-color:var(--red);color:var(--red)" onclick="deleteEvent('${safe}')">Supprimer</button>
        </div>
      </td>
    </tr>`;
  };
  const catalogPanel=`<div id="adm-ev-panel-catalog" class="adm-tabpanel" role="tabpanel" aria-labelledby="adm-ev-tab-catalog"${isCatalog?'':' hidden'}>
    <div class="adm-events-topbar" style="margin-top:0">
      <div class="adm-events-topbar-actions">
        <button type="button" class="btn" onclick="openEventsSubTab('editor')">+ Créer ou modifier un événement</button>
        ${activeEv?`<button type="button" class="btn secondary" onclick="triggerEventPosterUpload('${safeCurrentSlug}')">🖼️ ${hasEventPoster(activeEv)?'Changer':'Insérer'} l'affiche</button>`:''}
      </div>
      ${activeEv?`<div class="adm-active-pill">Événement courant : <b>${esc(activeEv.name||currentSlug||'')}</b></div>`:''}
    </div>
    <section class="adm-subpanel-light" style="margin-top:0">
      <div class="adm-subhead"><div><div class="eyebrow">Catalogue · ${events.length} événement(s)</div><h3>Championnats, endurances, cups, opens et archives</h3></div></div>
      ${events.length?table(['Type','Événement','Coeff','Affiche','Mis à jour','Actions'],events.map(row)):'<p class="note">Aucun événement enregistré pour le moment.</p>'}
    </section>
  </div>`;

  const currentPoster=getEventPoster(eventContext);
  const rawInfo=(eventContext&&eventContext.data&&eventContext.data.eventInfo)||{};
  const currentInfo=getEventInfo(eventContext);
  const sportingRulesForEditor=Array.isArray(rawInfo.sportingRules)?rawInfo.sportingRules:defaultSportingRules(eventContext,currentInfo,pointsConfig());
  const gallery=getEventGallery(eventContext);
  const evHomeEditor=activeEv?`<section class="adm-subpanel">
    <div class="adm-subhead">
      <div><div class="eyebrow">Événement courant · Onglet Accueil public</div><h3>${esc(eventContext.name||currentSlug||'')}</h3></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="btn secondary small" onclick="scanCurrentEventAH()">⟳ Actualiser depuis AssettoHosting</button>
        <button type="button" class="btn secondary small" onclick="go('event')">Voir l'Accueil événement →</button>
        <button type="button" class="btn secondary small" onclick="openEventSheetTab('translation')">🌐 Traduire les fiches</button>
        ${currentPoster?`<button type="button" class="btn secondary small" onclick="removeEventPoster('${safeCurrentSlug}')">Retirer l'affiche</button>`:''}
      </div>
    </div>
    <div id="ah-current-sync" aria-live="polite"></div>
    ${currentPoster?`<img src="${esc(currentPoster)}" alt="Aperçu affiche" style="display:block;max-width:440px;width:100%;height:auto;border:1px solid var(--line);margin-bottom:14px">`:''}
    <div class="admin-evhome-grid">
      <label style="grid-column:1 / -1">Sorte d’événement (poids dans Global)
        <select id="evinfo-kind" aria-label="Sorte d’événement" onchange="changeCurrentEventKind(this.value)">
          ${EVENT_KINDS.map(k=>`<option value="${k.id}" ${(eventContext.kind||'championship')===k.id?'selected':''}>${esc(k.label)}${k.id==='archive'?' (saison terminée)':` — poids Global ×${formatGlobalCoef(k.coef)}`}</option>`).join('')}
        </select>
        <small>Modifie immédiatement le type affiché et le coefficient dans le classement Global (actuel : ×${formatGlobalCoef(pointsConfig().globalCoef??eventKindMeta(eventContext.kind).coef)}).</small>
      </label>
      <label style="grid-column:1 / -1;display:flex;align-items:center;gap:8px;flex-direction:row;cursor:pointer">
        <input id="evinfo-no-commission" type="checkbox" ${rawInfo.noCommission||NO_COMMISSION_KINDS.has(eventContext.kind)?'checked':''} ${NO_COMMISSION_KINDS.has(eventContext.kind)?'disabled':''} style="width:auto;margin:0">
        <span><b>Sans Commission de course</b> <small class="muted">(${NO_COMMISSION_KINDS.has(eventContext.kind)?'automatique pour les Opens, Fiestas et Trackdays':'masque Commission sur l’événement et désactive les réclamations'})</small></span>
      </label>
      <label>Voiture / Catégorie<input id="evinfo-car" type="text" value="${esc(rawInfo.car||'')}" placeholder="Ex : Lola T290 · Prototypes historiques"></label>
      <label>Horaires / Rendez-vous<input id="evinfo-schedule" type="text" value="${esc(rawInfo.schedule||'')}" placeholder="Ex : Mercredi 21h00 · Essais 20h30"></label>
      <label style="grid-column:1 / -1">Présentation / Briefing de l'événement<textarea id="evinfo-briefing" rows="3" placeholder="Texte d'accueil affiché sur l'onglet Accueil de l'événement…">${esc(rawInfo.briefing||'')}</textarea></label>
      <p class="note" style="grid-column:1 / -1;margin:0">Les liens des encadrés s'affichent comme des pastilles avec icône (serveur, live timing, inscription, circuit, voiture). Utilisez les boutons ci-dessous, ou écrivez <code>[Libellé] &lt;https://…&gt;</code>.</p>
      <div class="ev-link-insert" style="grid-column:1 / -1"><span class="muted" style="font-size:11px">Insérer un lien :</span>${BRIEFING_LINKS.map(item=>`<button type="button" class="btn secondary small" onclick="insertBriefingLink('${item.key}')" title="${esc(item.hint)}">${gdspIcon(item.icon)}${esc(item.label)}</button>`).join('')}</div>
      <label style="grid-column:1 / -1">Précision format sportif (optionnel)<input id="evinfo-format" type="text" value="${esc(rawInfo.formatText||'')}" placeholder="Laisser vide pour le résumé automatique du barème"></label>
      <div style="grid-column:1 / -1">${renderStructuredSportingEditor(eventContext)}<details style="margin-top:12px"><summary>Anciennes lignes du règlement (conservées)</summary><p class="note">Les lignes historiques restent enregistrées. Le nouveau règlement structuré prend leur place à l’affichage après son enregistrement.</p><div id="evinfo-sporting-rules" class="admin-sporting-rules">${renderEventSportingRuleRows(sportingRulesForEditor)}</div><button type="button" class="btn secondary small" style="margin-top:8px" onclick="addEventSportingRule()">+ Ajouter une ligne de règlement</button></details></div>
      <label>Lien Règlement PDF (optionnel)<input id="evinfo-rules" type="text" value="${esc(rawInfo.rulesUrl||'')}" placeholder="https://..."></label>
      <label>Lien Pack Skins / Mod (optionnel)<input id="evinfo-skins" type="text" value="${esc(rawInfo.skinsUrl||'')}" placeholder="https://..."></label>
      <label>Lien d’inscription (encadré Pilotes engagés)<input id="evinfo-registration" type="text" value="${esc(rawInfo.registrationUrl||'')}" placeholder="https://…"><small>Si vide, l’icône ouvre le lien Discord.</small></label>
      <label>Lien Discord (optionnel)<input id="evinfo-discord" type="text" value="${esc(rawInfo.discordUrl||'')}" placeholder="https://discord.gg/kDZXwRgRS"></label>
    </div>
    <div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <button type="button" class="btn small" onclick="saveEventInfoForm()">💾 Enregistrer la présentation</button>
      <span class="muted">Astuce : pour ajouter des manches « À venir » au calendrier, utilise l'onglet <b>Manches</b>.</span>
    </div>
    ${renderEventLayoutEditor()}
    <div style="margin-top:18px;padding-top:14px;border-top:1px dashed #d8ccb4">
      <div class="eyebrow">Autres images · Galerie (${gallery.length})</div><p class="note">Les photos sont regroupées par circuit quand le nom du fichier correspond à une manche. Les anciennes photos sans nom de fichier restent dans « Autres photos ».</p>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px">
        <input id="evgal-caption" type="text" class="admin-input" placeholder="Légende optionnelle pour les images sélectionnées…" style="min-width:240px">
        <button type="button" class="btn secondary small" onclick="triggerEventGalleryUpload()">📷 Ajouter des images à la galerie</button>
      </div>
      ${gallery.length?`<div class="admin-gal-thumbs">${gallery.map((g,idx)=>`<div class="admin-gal-thumb"><button type="button" class="admin-gal-del" title="Retirer" onclick="removeEventGalleryImage(${idx})">✕</button><img src="${esc(g.src)}" alt="${esc(g.caption||'Photo')}"><div class="muted" style="font-size:10px;margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(g.caption||'Sans légende')}</div></div>`).join('')}</div>`:''}
    </div>
  </section>`:'';

  const editorPanel=`<div id="adm-ev-panel-editor" class="adm-tabpanel" role="tabpanel" aria-labelledby="adm-ev-tab-editor"${isCatalog?' hidden':''}>
    <div class="adm-events-topbar" style="margin-top:0">
      <div class="adm-events-topbar-actions">
        <button type="button" class="btn" onclick="createEventPrompt()">+ Créer un événement</button>
        ${events.length?`<select aria-label="Événement à modifier" onchange="selectEditorEvent(this.value)"><option value="">— Événement à modifier —</option>${events.map(e=>`<option value="${esc(e.slug)}" ${e.slug===currentSlug?'selected':''}>${esc(e.name)}</option>`).join('')}</select>`:''}
        ${activeEv?`<button type="button" class="btn secondary" onclick="triggerEventPosterUpload('${safeCurrentSlug}')">🖼️ ${hasEventPoster(activeEv)?'Changer':'Insérer'} l'affiche</button>
        <button type="button" class="btn secondary" onclick="openEventSheetTab('translation')">🌐 Traductions des fiches</button>
        <button type="button" class="btn secondary" style="border-color:var(--red);color:var(--red)" onclick="deleteCurrentEvent()">Supprimer l'événement courant</button>`:''}
      </div>
    </div>
    ${renderLocalModsPanel()}${evHomeEditor}${renderEventParticipantsEditor()}${renderEligibleCarsEditor()}${renderEventPointsEditor()}${renderEventVideosAdmin()}
  </div>`;

  return subTabs+catalogPanel+editorPanel;
}

// ---------- Barème du championnat : la règle réellement appliquée aux classements ----------
// points_config de l'événement (échelle, pole, meilleur tour, course longue, distance,
// joker, coefficient) pilote Général, Joker, équipes, résultats par session et fiches
// Discord. Les « lignes du règlement sportif » sont des textes d'affichage : on peut les
// régénérer depuis ce barème pour que la page publique montre exactement la règle appliquée.
function renderEventPointsEditor(){
  if(!currentSlug||!eventContext)return '';
  const cfg=pointsConfig();
  const scale=(Array.isArray(cfg.pointsScale)?cfg.pointsScale:[]).join(', ');
  const coef=cfg.globalCoef??eventKindMeta(eventContext.kind).coef;
  return `<section class="adm-subpanel">
    <div class="adm-subhead">
      <div><div class="eyebrow">Événement courant · Classements</div><h3>Barème du championnat</h3></div>
      <button type="button" class="btn secondary small" onclick="go('classement')">Voir le classement →</button>
    </div>
    <p class="note" style="margin:0">C'est ce barème qui calcule les classements (Général, Joker, équipes), les points par session et les fiches Discord. Une valeur modifiée recalcule immédiatement tout l'événement.</p>
    ${sportingRulesMismatch(eventContext,cfg)?`<p class="note" role="alert" style="margin:8px 0 0;color:#9c3021"><b>⚠ Règlement affiché ≠ barème appliqué.</b> ${esc(sportingRulesMismatch(eventContext,cfg))}</p>`:''}
    <div class="admin-evhome-grid" id="evpts-form">
      <label style="grid-column:1 / -1">Distribution des points (de la 1re à la dernière place, séparés par des virgules)<input id="evpts-scale" type="text" value="${esc(scale)}" placeholder="Ex : 13, 11, 9, 7, 6, 5, 4, 3, 2, 1"></label>
      <label>Bonus pole qualification (pts)<input id="evpts-pole" type="number" min="0" max="20" step="1" value="${Number(cfg.polePoints)||0}"></label>
      <label>Meilleur tour en course (pts par course, 0 = aucun)<input id="evpts-fastest-lap" type="number" min="0" max="20" step="1" value="${Number(cfg.fastestLapPoints)||0}"></label>
      <label>Distance minimale pour marquer (%)<input id="evpts-minpct" type="number" min="10" max="100" step="1" value="${Math.round((cfg.minPercentDistance||0.75)*100)}"></label>
      <label>Joker : meilleures manches retenues (0 = toutes)<input id="evpts-joker" type="number" min="0" max="99" step="1" value="${Number(cfg.jokerCount)||0}"></label>
      <label style="grid-column:1 / -1;display:flex;align-items:center;gap:8px;cursor:pointer"><input id="evpts-joker-on" type="checkbox" ${jokerEnabledFor(eventContext,cfg)?'checked':''} style="width:auto;margin:0"><span><b>Classement Joker activé</b> <small class="muted">(onglet « ${esc(jokerTabLabel())} » des Classements${shouldDropWorstJoker()?' · 1 pire manche décomptée':''} ; décoché = pas d'onglet Joker, cumuls sur toutes les manches)</small></span></label>
      <label>Coefficient Global<input id="evpts-coef" type="number" min="0" max="2" step="0.05" value="${esc(coef)}"></label>
      <label style="grid-column:1 / -1;display:flex;align-items:center;gap:8px;cursor:pointer"><input id="evpts-double" type="checkbox" ${cfg.doubleLongRaces!==false?'checked':''} style="width:auto;margin:0"><span><b>Course unique d'1 h : points doublés</b> <small class="muted">(barème, pole et meilleur tour ×2)</small></span></label>
    </div>
    <div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <button type="button" class="btn small" onclick="saveEventPointsConfigForm()">💾 Enregistrer le barème</button>
      <button type="button" class="btn secondary small" onclick="regenerateSportingRulesFromPoints()">🔄 Régénérer les lignes du règlement depuis le barème</button>
      <span class="muted">Puis « 💾 Enregistrer la présentation » pour publier les lignes régénérées.</span>
      <button type="button" class="btn secondary small" onclick="applySportingRulesFromEditor()">📥 Appliquer les lignes du règlement au barème</button>
      <button type="button" class="btn secondary small" onclick="setEventPointsStatus(fastestLapDiagnosis(),false)">🔍 Qui reçoit le point du meilleur tour ?</button>
      <span class="muted">Lit la distribution des points, la pole, le meilleur tour, la distance, la course 1 h et le Joker saisis dans « Lignes du règlement sportif ».</span>
    </div>
    <p id="event-points-status" class="note" role="status" style="color:#132d35"></p>
  </section>`;
}
// Compare les lignes du règlement sportif affichées sur la page publique avec le barème
// réellement appliqué : signale une distribution des points ou un bonus divergent.
function sportingRulesMismatch(ev,cfg){
  if(ev?.data?.eventInfo?.sportingStructured)return '';
  const rows=Array.isArray(ev&&ev.data&&ev.data.eventInfo&&ev.data.eventInfo.sportingRules)?ev.data.eventInfo.sportingRules:[];
  if(!rows.length)return '';
  const scale=Array.isArray(cfg&&cfg.pointsScale)?cfg.pointsScale:DEFAULT_POINTS.pointsScale;
  const nums=v=>(String(v||'').match(/\d+(?:[.,]\d+)?/g)||[]).map(x=>Number(String(x).replace(',','.')));
  const row=re=>rows.find(r=>r&&re.test(String(r.label||'')));
  const dist=row(/distribution|bar[eè]me|points/i);
  if(dist){
    const shown=nums(dist.value);
    if(shown.length&&shown.some((x,i)=>x!==Number(scale[i]||0))){
      return `Le règlement affiche « ${String(dist.value).trim().slice(0,90)} » alors que les classements appliquent ${scale.slice(0,Math.max(shown.length,5)).join(' - ')}${scale.length>Math.max(shown.length,5)?'…':''}. Corrige le barème ci-dessous ou régénère les lignes du règlement.`;
    }
  }
  const bonus=(re,applied,what)=>{
    const r=row(re);
    if(!r)return '';
    const shown=nums(r.value);
    if((shown.length?shown[0]:0)!==(Number(applied)||0)){
      return `Le règlement affiche « ${String(r.label).trim()} : ${String(r.value).trim().slice(0,60)} » alors que ${Number(applied)||0?`le barème applique +${applied} pt`:`aucun point n'est appliqué`} (${what}). Corrige le barème ci-dessous ou régénère les lignes du règlement.`;
    }
    return '';
  };
  return bonus(/pole|p[oô]le/i,cfg&&cfg.polePoints,'Bonus pole qualification')
    ||bonus(/meilleur (temps|tour)|fastest/i,cfg&&cfg.fastestLapPoints,'Meilleur tour en course');
}
// Relit les « lignes du règlement sportif » comme un barème : distribution des points,
// bonus pole, meilleur temps/tour en course, distance minimale, course unique 1 h, Joker.
// Ne change que les règles clairement décrites ; renvoie null si rien n'est exploitable.
function parseSportingRulesToPoints(rows,cfg){
  const next=Object.assign({},cfg||pointsConfig());
  const nums=v=>(String(v||'').match(/\d+(?:[.,]\d+)?/g)||[]).map(x=>Number(String(x).replace(',','.')));
  const changes=[];
  for(const row of Array.isArray(rows)?rows:[]){
    if(!row||typeof row!=='object')continue;
    const label=String(row.label||'').trim(),value=String(row.value||'').trim();
    const none=/\baucun|\bnon\b|\bjamais/i.test(value)&&!nums(value).length;
    if(/distribution|bar[eè]me/i.test(label)&&!/top\s*\d/i.test(label)&&!/…|\.\./.test(value)){
      const scale=nums(value).filter(n=>Number.isInteger(n)&&n>=0).slice(0,28);
      if(scale.length){next.pointsScale=scale;changes.push('échelle '+scale.slice(0,3).join('/')+(scale.length>3?'…':'')+' ('+scale.length+' places)');}
    }else if(/pole|p[oô]le/i.test(label)){
      const n=none?0:nums(value)[0];
      if(n!=null&&n>=0){next.polePoints=n;changes.push('pole +'+n);}
    }else if(/meilleur (temps|tour)|fastest/i.test(label)){
      const n=none?0:nums(value)[0];
      if(n!=null&&n>=0){next.fastestLapPoints=n;changes.push('meilleur tour en course +'+n);}
    }else if(/distance/i.test(label)&&/%|pour ?cent/i.test(value)){
      const n=nums(value)[0];
      if(n>=10&&n<=100){next.minPercentDistance=Math.round(n)/100;changes.push('distance minimale '+n+' %');}
    }else if(/course (longue|unique)|1 ?h\b/i.test(label)){
      if(/doubl/i.test(value)){next.doubleLongRaces=true;changes.push('course unique 1 h ×2');}
      else if(/standard|simple|normal|^non\b/i.test(value)){next.doubleLongRaces=false;changes.push('course unique 1 h ×1');}
    }else if(/joker/i.test(label)){
      if(/sans joker/i.test(value)){next.jokerEnabled=false;changes.push('sans Joker');}
      else{
        const m=value.match(/(\d+)\s+meilleures? manches/i);
        if(m){next.jokerCount=Math.max(0,+m[1]);next.jokerEnabled=true;changes.push('Joker : '+m[1]+' meilleures manches');}
        else if(/toutes les manches/i.test(value)){next.jokerCount=0;next.jokerEnabled=true;changes.push('Joker : toutes les manches');}
      }
    }
  }
  return changes.length?{cfg:next,changes}:null;
}
async function applySportingRulesToPoints(rows,opts){
  opts=opts||{};
  if(!adminAuth||!currentSlug){if(!opts.silent)alert('Session administrateur requise.');return false;}
  const parsed=parseSportingRulesToPoints(rows,pointsConfig());
  if(!parsed){
    if(!opts.silent)setEventPointsStatus('Rien à appliquer : les lignes du règlement ne décrivent ni distribution des points, ni pole, ni meilleur tour, ni distance, ni Joker.',true);
    return false;
  }
  const r=await apiPut('/api/events/'+encodeURIComponent(currentSlug),{pointsConfig:parsed.cfg});
  if(!r.ok){
    const j=await r.json().catch(()=>({}));
    setEventPointsStatus('✗ Barème non appliqué : '+(j.error||('HTTP '+r.status)),true);
    return false;
  }
  eventContext.pointsConfig=parsed.cfg;
  const listed=events.find(e=>e.slug===currentSlug);if(listed)listed.points_config=parsed.cfg;
  const msg='✓ Règlement appliqué au barème : '+parsed.changes.join(' · ')+'. Classements recalculés.';
  if(opts.rerender)render();
  setEventPointsStatus(msg,false);
  return true;
}
// Bouton de l'éditeur du barème : lit les lignes telles que saisies (non enregistrées)
// sans recharger la page, pour ne pas perdre la saisie de la présentation.
async function applySportingRulesFromEditor(){
  const draft=readEventSportingRulesEditor();
  const rows=draft===null?(eventContext?.data?.eventInfo?.sportingRules||[]):draft;
  return applySportingRulesToPoints(rows,{rerender:draft===null});
}
function setEventPointsStatus(text,error){
  const el=document.getElementById&&document.getElementById('event-points-status');
  if(!el)return;
  el.style.color=error?'#9c3021':'#132d35';el.textContent=text;
}
async function saveEventPointsConfigForm(){
  if(!adminAuth||!currentSlug)return alert('Session administrateur requise.');
  const field=id=>document.getElementById(id);
  const value=id=>{const el=field(id);return el&&typeof el.value==='string'?el.value.trim():'';};
  // Accepte « 13, 11, 9 », « 13 11 9 » ou la forme du règlement « 13 - 11 - 9 ».
  const scale=value('evpts-scale').split(/[,;\s–-]+/).filter(Boolean).map(Number).filter(x=>Number.isFinite(x)&&x>=0).slice(0,28);
  if(!scale.length){setEventPointsStatus('Indique au moins une valeur de points (ex : 13, 11, 9, 7, 6, 5, 4, 3, 2, 1).',true);return;}
  const num=(id,min,max,fallback)=>{const n=Number(value(id));return value(id)===''?fallback:(Number.isFinite(n)&&n>=min&&n<=max?n:fallback);};
  const cfg=pointsConfig();
  const nextCfg=Object.assign({},cfg,{
    pointsScale:scale,
    polePoints:Math.round(num('evpts-pole',0,20,Number(cfg.polePoints)||0)),
    fastestLapPoints:Math.round(num('evpts-fastest-lap',0,20,Number(cfg.fastestLapPoints)||0)),
    minPercentDistance:Math.round(num('evpts-minpct',10,100,Math.round((cfg.minPercentDistance||0.75)*100)))/100,
    jokerCount:Math.round(num('evpts-joker',0,99,Number(cfg.jokerCount)||0)),
    jokerEnabled:!!(field('evpts-joker-on')&&field('evpts-joker-on').checked),
    globalCoef:num('evpts-coef',0,2,Number(cfg.globalCoef??eventKindMeta(eventContext.kind).coef)),
    doubleLongRaces:!!(field('evpts-double')&&field('evpts-double').checked)
  });
  // Un événement créé depuis AssettoHosting porte aussi bestLapPoints : le garder aligné.
  if(nextCfg.bestLapPoints!==undefined)nextCfg.bestLapPoints=nextCfg.fastestLapPoints;
  const r=await apiPut('/api/events/'+encodeURIComponent(currentSlug),{pointsConfig:nextCfg});
  if(!r.ok){const j=await r.json().catch(()=>({}));return setEventPointsStatus('✗ Barème non enregistré : '+(j.error||('HTTP '+r.status)),true);}
  eventContext.pointsConfig=nextCfg;
  const listed=events.find(e=>e.slug===currentSlug);if(listed)listed.points_config=nextCfg;
  const fl=`, meilleur tour en course +${nextCfg.fastestLapPoints}${nextCfg.fastestLapPoints?'':' (aucun)'}`;
  const jk=`, ${nextCfg.jokerEnabled?'Joker activé ('+(nextCfg.jokerCount?nextCfg.jokerCount+' meilleures manches':'toutes les manches')+')':'sans Joker'}`;
  const okMsg=`✓ Barème enregistré : ${scale.length} places${scale.length?' ('+scale.slice(0,3).join('/')+'…)':''}, pole +${nextCfg.polePoints}${fl}${jk}. Classements recalculés.`;
  setEventPointsStatus(okMsg,false);
  render();
  setEventPointsStatus(okMsg,false);
}
function regenerateSportingRulesFromPoints(){
  // Remplit les champs des lignes du règlement avec les valeurs dérivées du barème
  // enregistré ; l'administrateur valide ensuite avec « Enregistrer la présentation ».
  const box=document.getElementById&&document.getElementById('evinfo-sporting-rules');
  if(!box){alert('Zone des lignes du règlement introuvable.');return;}
  const info=getEventInfo(eventContext);
  const rows=defaultSportingRules(eventContext,info,pointsConfig());
  box.innerHTML=renderEventSportingRuleRows(rows);
  setEventPointsStatus('Lignes du règlement régénérées depuis le barème : vérifie-les puis clique sur « 💾 Enregistrer la présentation ».',false);
}

// ---------- Vidéos des courses (MP4) : envoi depuis l'administration ----------
// Une vidéo par course, nommée par le serveur `<slug>-m<manche>-course-<course>.mp4`,
// lue dans l'onglet Replay de l'événement. L'envoi passe par XMLHttpRequest pour
// suivre la progression (fichiers volumineux), avec le nonce CSRF de la session.
let adminVideosCache=null,adminVideosPending=null,pendingVideoTarget=null;
function adminVideosFor(slug){return adminVideosCache&&adminVideosCache.slug===slug&&Array.isArray(adminVideosCache.files)?adminVideosCache.files:[]}
async function loadAdminVideos(force){
  const slug=currentSlug;
  if(!slug||!adminAuth)return;
  if(adminVideosPending&&adminVideosPending.slug===slug)return adminVideosPending.promise;
  if(!force&&adminVideosCache&&adminVideosCache.slug===slug&&!adminVideosCache.error)return;
  const entry={slug,promise:null};
  entry.promise=(async()=>{
    try{
      const r=await authFetch('/api/admin/videos',{cache:'no-store'});
      if(!r.ok)throw new Error('HTTP '+r.status);
      const d=await r.json();
      adminVideosCache={slug,files:Array.isArray(d.files)?d.files.filter(f=>f&&f.slug===slug):[],maxUploadBytes:Number(d.maxUploadBytes)||0,directory:String(d.directory||'')};
    }catch(e){adminVideosCache={slug,files:[],error:e.message||'liste indisponible'};}
    finally{adminVideosPending=null;}
    if(adminAuth&&currentSlug===slug&&page==='admin'&&adminTab==='events'&&eventsSubTab==='editor'){try{render();}catch(_){}}
  })();
  adminVideosPending=entry;
  return entry.promise;
}
function setEventVideoStatus(text,error){
  const el=document.getElementById&&document.getElementById('event-video-status');
  if(!el)return;
  if(error===undefined){el.textContent=text;return;}
  el.style.color=error?'#9c3021':'#132d35';el.textContent=text;
}
function renderEventVideosAdmin(){
  if(!currentSlug||!eventContext)return '';
  const slug=currentSlug,rs=rounds();
  const loaded=!!(adminVideosCache&&adminVideosCache.slug===slug);
  if(!loaded)loadAdminVideos(false);
  const files=adminVideosFor(slug);
  const limit=loaded&&adminVideosCache.maxUploadBytes?formatVideoBytes(adminVideosCache.maxUploadBytes):'4 Go';
  const row=(round,course)=>{
    const video=files.find(v=>Number(v.round)===Number(round)&&Number(v.course)===Number(course));
    return `<tr><td><b>M${round}</b></td><td>Course ${course}</td><td>${video?`<span class="tag live">✓ ${formatVideoBytes(video.size)}</span> <span class="muted" style="font-size:12px">${esc(video.name)}</span>`:'<span class="muted">—</span>'}</td><td style="text-align:right;white-space:nowrap"><button type="button" class="btn secondary small" onclick="triggerEventVideoUpload(${round},${course})">${video?'🔄 Remplacer':'🎬 Choisir un MP4…'}</button>${video?` <button type="button" class="btn secondary small" style="border-color:var(--red);color:var(--red)" title="Supprimer la vidéo" onclick="removeEventVideo('${esc(video.name)}')">✕</button>`:''}</td></tr>`;
  };
  const rows=[];
  rs.forEach(r=>r.sessions.filter(s=>s.type==='RACE').forEach((_,i)=>rows.push(row(r.number,i+1))));
  return `<section class="adm-subpanel">
    <div class="adm-subhead">
      <div><div class="eyebrow">Événement courant · Onglet Replay public</div><h3>Vidéos des courses (MP4)</h3></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn secondary small" onclick="loadAdminVideos(true)">⟳ Actualiser la liste</button><button type="button" class="btn secondary small" onclick="go('replay')">Voir l'onglet Replay →</button></div>
    </div>
    <p class="note" style="margin:0">Une vidéo par course (deux par manche), lue directement dans l'onglet <b>Replay</b> de l'événement. Le serveur nomme le fichier <code>${esc(slug)}-m&lt;manche&gt;-course-&lt;course&gt;.mp4</code> ; aucun renommage n'est nécessaire avant l'envoi. Limite : <b>${limit}</b> par fichier · MP4 H.264 recommandé (lecture intégrée au navigateur, sans conversion serveur).${loaded&&adminVideosCache.directory?` Dossier serveur : <code>${esc(adminVideosCache.directory)}</code>.`:''}</p>
    <p id="event-video-status" class="note" role="status" style="color:#132d35">${loaded?(adminVideosCache.error?'Liste indisponible : '+esc(adminVideosCache.error):`${files.length} vidéo${files.length>1?'s':''} en ligne`):'Chargement de la liste des vidéos…'}</p>
    <progress id="event-video-progress" hidden style="width:100%"></progress>
    <input type="file" id="event-video-input" accept="video/mp4,.mp4" style="display:none" onchange="handleEventVideoFile(event)">
    ${table(['Manche','Course','Vidéo','Action'],rows.length?rows:[`<tr><td colspan="4" class="muted">Aucune course importée pour le moment : utilise la ligne « Autre manche » ci-dessous.</td></tr>`])}
    <div class="admin-round" style="margin-top:10px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <b>${rows.length?'Autre manche':'Manche à renseigner'}</b>
      <label>Manche <input id="event-video-free-round" type="number" min="1" max="99" value="${rows.length?rs.length+1:1}" class="admin-input" style="width:84px"></label>
      <label>Course <select id="event-video-free-course" class="admin-input"><option value="1">Course 1</option><option value="2" selected>Course 2</option><option value="3">Course 3</option></select></label>
      <button type="button" class="btn secondary small" onclick="triggerFreeEventVideoUpload()">🎬 Choisir un MP4…</button>
    </div>
  </section>`;
}
function triggerEventVideoUpload(round,course){
  if(!adminAuth){alert('Session administrateur requise.');return;}
  pendingVideoTarget={round:Number(round),course:Number(course)};
  const inp=document.getElementById('event-video-input');
  if(!inp){alert("Champ d'envoi des vidéos introuvable.");return;}
  inp.value='';
  if(typeof inp.click==='function')inp.click();
}
function triggerFreeEventVideoUpload(){
  const r=Number(document.getElementById&&document.getElementById('event-video-free-round')?.value),c=Number(document.getElementById&&document.getElementById('event-video-free-course')?.value);
  if(!Number.isInteger(r)||r<1||r>99||!Number.isInteger(c)||c<1||c>10){setEventVideoStatus('Manche ou course invalide.',true);return;}
  triggerEventVideoUpload(r,c);
}
async function handleEventVideoFile(ev){
  const file=ev&&ev.target&&ev.target.files&&ev.target.files[0];
  const target=pendingVideoTarget;
  if(!file||!target)return;
  if(!/\.mp4$/i.test(file.name)){setEventVideoStatus('Choisis un fichier .mp4.',true);return;}
  try{
    await uploadEventVideo(file,target.round,target.course);
    adminVideosCache=null;eventVideosCache=null;
    if(page==='admin')render();
  }catch(e){setEventVideoStatus('✗ '+(e.message||e),true);}
}
function uploadEventVideo(file,round,course){
  return new Promise(async(resolve,reject)=>{
    const slug=currentSlug;
    if(!slug||!adminAuth)return reject(new Error('Événement ou session administrateur manquant.'));
    let csrf='';
    try{const s=await window.gdspAuth.session();csrf=(s&&s.csrfToken)||'';}catch(_){}
    const target=`${slug}-m${round}-course-${course}.mp4`;
    const data=new FormData();
    data.append('eventSlug',slug);data.append('round',String(round));data.append('course',String(course));
    data.append('video',file,target);
    const progress=document.getElementById('event-video-progress');
    const xhr=new XMLHttpRequest();
    xhr.open('POST','/api/admin/videos/upload');
    xhr.withCredentials=true;
    if(csrf)xhr.setRequestHeader('X-GDSP-CSRF',csrf);
    xhr.upload.onprogress=e=>{
      if(!e.lengthComputable)return;
      const pct=Math.round(e.loaded/e.total*100);
      setEventVideoStatus(`⏳ Envoi de ${target} · ${pct} % (${formatVideoBytes(e.loaded)} / ${formatVideoBytes(e.total)})`);
      if(progress){progress.hidden=false;progress.max=e.total;progress.value=e.loaded;}
    };
    xhr.onerror=()=>reject(new Error('Envoi interrompu : vérifie la connexion, puis réessaie.'));
    xhr.onload=()=>{
      let j={};try{j=JSON.parse(xhr.responseText);}catch(_){}
      if(xhr.status>=200&&xhr.status<300){setEventVideoStatus(`✓ Vidéo enregistrée : ${j.name||target} (${formatVideoBytes(j.size)}). Publication immédiate dans l'onglet Replay.`,false);resolve(j);}
      else reject(new Error(j.error||('HTTP '+xhr.status)));
    };
    xhr.onloadend=()=>{if(progress)progress.hidden=true;};
    setEventVideoStatus(`⏳ Envoi de ${target} en cours…`);
    xhr.send(data);
  });
}
async function removeEventVideo(name){
  if(!name||!adminAuth)return;
  if(!confirm('Supprimer cette vidéo ? Elle disparaîtra immédiatement de l\'onglet Replay.'))return;
  try{
    const r=await authFetch('/api/admin/videos/'+encodeURIComponent(name),{method:'DELETE',headers:{}});
    if(!r.ok){const j=await r.json().catch(()=>({}));throw new Error(j.error||('HTTP '+r.status));}
    adminVideosCache=null;eventVideosCache=null;
    setEventVideoStatus('Vidéo supprimée.');
    if(page==='admin')render();
  }catch(e){setEventVideoStatus('✗ '+(e.message||e),true);}
}

function renderChampPointsPanel(){
  const ds=allDrivers();
  if(!ds.length)return `<div class="adm-subpanel"><div class="eyebrow">Points au championnat</div><p class="note" style="margin:6px 0 0">Importe au moins une session pour pouvoir attribuer ou retirer des points à un pilote.</p></div>`;
  return `<div class="adm-subpanel">
    <div class="eyebrow">Classement général &amp; Joker</div>
    <h3 style="margin:4px 0 8px">Points au championnat (bonus / pénalité)</h3>
    <p class="note" style="margin:0 0 12px">Choisis un pilote, indique le nombre de points puis clique sur <b>+ Ajouter des points</b> ou <b>− Enlever des points</b>. L'ajustement s'applique directement au cumul du championnat (général et Joker).</p>
    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
      <select id="champ-pts-driver" style="min-width:220px"><option value="">— Choisir un pilote —</option>${ds.map(d=>`<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')}</select>
      <input id="champ-pts-delta" type="number" step="any" min="0.5" placeholder="Nb de points (ex : 5)" class="admin-input" style="min-width:165px;max-width:185px">
      <input id="champ-pts-note" type="text" placeholder="Motif / note (ex : sanction Commission, bonus…)" class="admin-input" style="flex:1;min-width:220px">
      <button class="btn" style="background:#3b6341" onclick="submitChampPointsAdj(1)">+ Ajouter des points</button>
      <button class="btn" onclick="submitChampPointsAdj(-1)">− Enlever des points</button>
    </div>
  </div>`;
}

const adminEventTools=[['import','Importer les résultats','Import automatique AssettoHosting ou JSON manuels.'],['refresh','Actualiser un circuit','Relire le mod et publier la fiche du tracé.'],['rounds','Gérer les manches','Calendrier, résultats et manches à venir.']];
const adminManagement=[['drivers','Pilotes','Engagés et miniatures voiture'],['teams','Équipes','Affectations des pilotes'],['adjust','Commission','Décisions et pénalités'],['data','Sauvegardes','Données de cet événement']];
const adminGeneralTools=[['events','Événements','Championnats, opens et fiches'],['replays','Replays .acreplay','Envoi et liste des fichiers'],['ah','Serveurs AssettoHosting','Découverte automatique'],['globalexc','Exclusions globales','Règles communes'],['driverdir','Annuaire pilotes','Nationalités · tous événements'],['layout','Mise en page par défaut','Vignettes · tous événements'],['fullbackup','Sauvegarde complète','Archive JSON 1 clic & sécurité']];
async function chooseAdminEvent(slug){
  if(!slug)return;
  if(!await loadEvent(slug)){alert('Impossible de charger cet événement.');render();return}
  round=0;sessionIndex=0;selectedRaceAdj=null;commissionIncidentSession='';commissionIncidentPilot='';driverId='';compareA='';compareB='';
  adminTabs('desk');
  // L'URL suit l'événement choisi (lien direct après rechargement) sans toucher à l'entrée d'historique.
  if(window.history&&window.location&&window.history.state)try{window.history.replaceState(window.history.state,'','/evenements/'+encodeURIComponent(slug))}catch(_){}
}
function adminWorkspace(){
  const general=adminTab==='general'||adminGeneralTools.some(([id])=>id===adminTab),telemetry=adminTab==='telemetry',raceControl=adminTab==='race-control',servers=adminTab==='servers';
  const current=servers?'servers':raceControl?'race-control':telemetry?'telemetry':general?'general':'desk';
  const hasEvent=!!eventContext||!backendMulti;
  // Race Control figure dans le menu : l'écran existait mais n'était atteignable
  // par aucun bouton (seulement en tapant /admin?tool=race-control).
  const nav=[['desk','Événement sélectionné'],...(backendMulti?[['general','Administration générale']]:[]),['telemetry','Télémétrie'],['race-control','Race Control'],['servers','Serveurs CM']];
  const buttons=(items,compact=false)=>`<div class="adm-actions ${compact?'compact':''}">${items.map(([id,title,desc],i)=>`<button type="button" aria-pressed="${adminTab===id}" onclick="adminOpenTool('${id}')"><small>${String(i+1).padStart(2,'0')} /</small><b>${title}</b><span>${desc}</span></button>`).join('')}</div>`;
  return `${head('paddock / administration','Direction de course','')}<div class="adm-user"><span>Connecté : <b>${esc(adminUser)}</b></span><button class="btn secondary small" onclick="adminLogout()">Déconnexion</button></div>`
    +`<div class="adm-shell"><div class="adm-banner"><div><div class="eyebrow">${servers?'Serveurs CM / Consultation':raceControl?'Race Control / Configuration':telemetry?'Télémétrie / Station de mesure':adminTab==='replays'?'Replays .acreplay / Envoi':general?'Administration générale':'Événement sélectionné'}</div><h2>${servers?'Serveurs CM':raceControl?'Race Control':telemetry?'Mur des stands':adminTab==='replays'?'Replays .acreplay':general?'Gestion du paddock':esc(eventContext?.name||(hasEvent?'Championnat':'Choisir un événement'))}</h2></div>`
    +(!general&&!telemetry&&!raceControl&&!servers&&backendMulti?`<div class="adm-banner-right"><label>Changer d’événement <select onchange="chooseAdminEvent(this.value)"><option value="">Choisir…</option>${events.map(e=>`<option value="${esc(e.slug)}" ${e.slug===currentSlug?'selected':''}>${esc(e.name)}</option>`).join('')}</select></label></div>`:'')
    +`</div><nav class="adm-nav" aria-label="Espaces d’administration">${nav.map(([id,title])=>`<button class="${current===id?'active':''}" aria-pressed="${current===id}" onclick="adminTabs('${id}')">${title}</button>`).join('')}</nav></div>`
    +(general?renderPcUpdateCard():'')
    +((telemetry||raceControl||servers)?'':general?`<div class="adm-group-title"><h3>Outils du paddock</h3></div>${buttons(adminGeneralTools)}`:hasEvent?`<div class="adm-group-title"><h3>Actions rapides</h3></div>${buttons(adminEventTools)}<div class="adm-group-title"><h3>Gestion de l’événement</h3></div>${buttons(adminManagement,true)}`:'');
}
async function adminOpenTool(id){
  if(id==='events')eventSheetTab='settings';
  adminTab=id;
  if(id==='refresh')await openEventSheetTab('refresh');else render();
  document.getElementById('admin-tool')?.scrollIntoView?.({block:'start'});
}
function driverPhoto(id){
  const src=eventContext?.data?.driverPhotos?.[id];
  return typeof src==='string'&&/^data:image\/(?:jpeg|png|webp);base64,/i.test(src)&&isSafePosterSrc(src)?src:'';
}
// Nationalité des pilotes : saisie administrateur par événement (code ISO 3166-1 alpha-2),
// rendue avec les drapeaux locaux (assets/flags). Les résultats Assetto Corsa / AssettoHosting
// ne contiennent aucune nationalité : rien n'est deviné, un pilote sans saisie n'a pas de drapeau.
function driverNationality(id){
  const g=globalDriverRegistry&&globalDriverRegistry[id];
  if(g&&typeof g==='object')return g.nationality;
  // Saisies enregistrées dans l'événement avant l'annuaire global : toujours lues.
  const n=eventContext&&eventContext.data&&eventContext.data.driverNationalities&&eventContext.data.driverNationalities[id];
  if(typeof n!=='string')return '';
  const code=n.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code)&&eventFlagCodes.has(code)?code:'';
}
function countryLabel(code){
  try{return new Intl.DisplayNames(['fr'],{type:'region'}).of(code)||code;}catch(_){return code;}
}
function driverFlag(id){
  const code=driverNationality(id);
  if(!code)return '';
  const label=countryLabel(code);
  return `<img class="driver-flag" src="/assets/flags/${code.toLowerCase()}.svg" alt="${esc('Drapeau : '+label)}" title="${esc(label)}" loading="lazy">`;
}
// Champ administrateur : l'identifiant porté par le champ est celui des fiches pilotes
// (les inscrits AssettoHosting sans résultat ont un identifiant de suppression différent).
function driverNationalityField(d,pageId){
  const did=pageId||d.id;
  return `<label data-driver-id="${esc(did)}" data-driver-name="${esc(d.name)}" style="display:inline-flex;align-items:center;gap:6px">${driverFlag(did)}<input aria-label="Nationalité de ${esc(d.name)}" class="admin-input adm-nationality" list="adm-nationality-options" maxlength="2" placeholder="Pays (FR, BE…)" value="${esc(driverNationality(did))}" style="width:7em"><button type="button" class="btn secondary small" onclick="saveDriverNationality(this)" title="Enregistre la nationalité : drapeau affiché dans les classements, résultats et fiche pilote">🌍 Nationalité</button></label>`;
}
function entrantPageDriverId(name){
  const key=normalizePilotName(name),found=eventDrivers().find(x=>normalizePilotName(x.name)===key);
  return found?found.id:'';
}
function driverNationalityDatalist(){
  return `<datalist id="adm-nationality-options">${[...eventFlagCodes].sort().map(code=>`<option value="${code}">${esc(countryLabel(code))}</option>`).join('')}</datalist>`;
}
async function saveDriverNationality(button){
  if(!adminAuth)return;
  const field=typeof button.closest==='function'?button.closest('[data-driver-id]'):null;
  const row=field||(typeof button.closest==='function'&&button.closest('[data-id]'))||button.parentElement;
  const id=(field&&field.dataset.driverId)||(row&&row.dataset.id);
  if(!id||typeof id!=='string'||id.length>120)return;
  const known=eventDrivers().find(x=>x.id===id);
  const name=(field&&field.dataset.driverName)||(known&&known.name)||'';
  const input=row.querySelector?row.querySelector('.adm-nationality'):null;
  const raw=String((input&&input.value)||'').trim().toUpperCase();
  const code=raw&&/^[A-Z]{2}$/.test(raw)&&eventFlagCodes.has(raw)?raw:'';
  const status=()=>document.getElementById('event-poster-status');
  if(raw&&!code){
    const el=status();if(el){el.style.color='var(--red)';el.textContent='Code pays invalide pour '+(name||'ce pilote')+' : deux lettres (ex. FR, BE, IT, CH, CA, GB, US).';}
    return;
  }
  // Comme les exclusions globales : la modification est conservée localement même si le serveur ne
  // confirme pas (bandeau d'alerte + bouton « Réessayer la sauvegarde locale vers le serveur »).
  const previous=globalDriverRegistry[id];
  if(code)globalDriverRegistry[id]={nationality:code,...(name?{name}:previous&&previous.name?{name:previous.name}:{})};else delete globalDriverRegistry[id];
  button.disabled=true;
  const saved=await saveGlobalDrivers();
  render();
  const el=status();
  if(el){
    el.style.color=saved?'#3b6341':'var(--red)';
    el.textContent=saved?(code?'Nationalité enregistrée pour '+(name||'ce pilote')+' ('+countryLabel(code)+') : drapeau affiché dans tous les événements.':'Nationalité retirée pour '+(name||'ce pilote')+'.'):'Nationalité non enregistrée sur le serveur : '+(globalDriversWarning||'réessaie.');
  }
}
async function updateDriverPhoto(id,input){
  const slug=currentSlug,file=input?.files?.[0];
  if(!adminAuth||!slug||!allDrivers().some(d=>d.id===id)||(input&&!file))return;
  if(!input&&!confirm('Rétablir la miniature par défaut pour cet événement ?'))return;
  try{
    let src='';
    if(file){
      if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>8*1024*1024)throw new Error('Choisis une image JPG, PNG ou WebP de moins de 8 Mo.');
      src=await compressPosterImage(file,true);
      if(src.length>100000)throw new Error('Image trop volumineuse après réduction.');
    }
    await saveEventHomePatch(slug,data=>{
      const photos={...data.driverPhotos};if(src)photos[id]=src;else delete photos[id];data.driverPhotos=photos;
    },'Miniature enregistrée.');
  }catch(err){alert('Miniature non enregistrée : '+err.message)}finally{if(input)input.value=''}
}
function adminRoster(teams){
  const drivers=allDrivers().sort((a,b)=>a.name.localeCompare(b.name,'fr'));
  const groups=[...new Set(drivers.map(d=>d.team).filter(Boolean))],entrantOnly=entrantOnlyDeletionCandidates();
  return `${teams?'':globalDriversStatus()}<h2>${teams?'Équipes':'Pilotes'}</h2><p class="note">${teams?'Choisis une équipe existante ou saisis un nouveau nom. Un champ vide correspond à un pilote indépendant.':'La miniature voiture est propre au pilote et à cet événement ; la nationalité (code pays à deux lettres, ex. FR, BE, IT) est enregistrée dans l’annuaire global des pilotes (tous événements) et affiche le drapeau dans les classements, résultats et fiches. Supprimer retire le pilote des inscrits et des résultats de cet événement.'}</p><p id="event-poster-status" role="status"></p>`
    +(drivers.length||(!teams&&entrantOnly.length)?'':'<p>Aucun pilote : importe d’abord une session.</p>')
    +(teams?`<datalist id="adm-team-options">${groups.map(t=>`<option value="${esc(t)}"></option>`).join('')}</datalist>`:driverNationalityDatalist())
    +drivers.map(d=>`<div class="adm-driver" data-id="${esc(d.id)}"><b>${esc(d.name)}</b>`+(teams?`<input aria-label="Équipe de ${esc(d.name)}" class="admin-input" list="adm-team-options" maxlength="120" value="${esc(d.team)}"><button class="btn small" onclick="saveDriverTeam(this)">Enregistrer</button>`:
    `${car(d.name,d.id)} <span>${esc(d.team||'Pilote indépendant')}</span>${driverNationalityField(d)}<button class="btn secondary small" onclick="editDriver(this.parentElement.dataset.id)">Modifier</button><button class="btn secondary small" style="border-color:var(--red);color:var(--red)" onclick="deleteDriverFromEvent(this.parentElement.dataset.id)">Supprimer</button>${currentSlug?`<label>Miniature <input type="file" accept="image/jpeg,image/png,image/webp" onchange="updateDriverPhoto(this.closest('[data-id]').dataset.id,this)"></label>${driverPhoto(d.id)?'<button class="btn secondary small" onclick="updateDriverPhoto(this.parentElement.dataset.id,null)">Rétablir</button>':''}`:''}`)+'</div>').join('')
    +((!teams&&entrantOnly.length)?`<div class="adm-subpanel"><h3 style="margin-top:16px">Inscrits sans résultat</h3><p class="note">Ces inscriptions n’ont aucune ligne de résultat. La suppression retire l’inscription ; les éventuels résultats d’autres événements ne sont pas touchés.</p>${entrantOnly.map(d=>`<div class="adm-driver" data-id="${esc(d.id)}"><b>${esc(d.name)}</b><span class="muted">${esc(d.team||'Indépendant')} · ${esc(d.model||'voiture non renseignée')}</span>${driverNationalityField(d,entrantPageDriverId(d.name))}<button class="btn secondary small" style="border-color:var(--red);color:var(--red)" onclick="deleteDriverFromEvent(this.parentElement.dataset.id)">Supprimer</button></div>`).join('')}</div>`:'');
}
async function saveDriverTeam(button){
  if(!adminAuth)return;
  const slug=currentSlug,row=button.parentElement,id=row.dataset.id,d=allDrivers().find(x=>x.id===id);
  if(!d)return;
  const team=row.querySelector('input').value.trim().slice(0,120),edit={name:d.name,team};
  const apply=list=>(list||[]).forEach(s=>(s.results||[]).forEach(r=>{if(r.id===id)r.team=team}));
  button.disabled=true;
  try{
    if(backendMulti){
      await saveEventHomePatch(slug,data=>{data.manualDrivers={...data.manualDrivers,[id]:edit};apply(data.sessions)});
      if(currentSlug!==slug)return;
    }
    manualDrivers={...manualDrivers,[id]:edit};apply(sessions);
    if(!backendMulti)saveState();render();
    const status=document.getElementById('event-poster-status');if(status)status.textContent='Équipe enregistrée pour '+d.name+'.';
  }catch(err){alert('Équipe non enregistrée : '+err.message)}finally{button.disabled=false}
}

function admin(){
  if(!adminAuth){return `${head('administration','Direction de course','Accès direction de course.')}<div class="panel"><h2>Connexion direction de course</h2><p class="note">Identifiant et mot de passe configurés dans les variables d'environnement Render (<code>ADMIN_USERNAME</code> / <code>ADMIN_PASSWORD</code>). Les classements restent consultables librement. Protection anti brute-force active (limite par IP).</p><p id="admin-login-status" role="alert" style="display:${adminLoginErrorMsg?'block':'none'};color:#9c3021;font-weight:700;background:#f7e6db;border-left:4px solid #9c3021;padding:10px 12px;margin:10px 0">${esc(adminLoginErrorMsg)}</p><div style="display:flex;gap:10px;align-items:center;max-width:520px;flex-wrap:wrap"><input id="adminuser" type="text" placeholder="Identifiant" class="admin-input" style="min-width:140px"><input id="adminpass" type="password" placeholder="Mot de passe" style="flex:1;min-width:200px" class="admin-input" onkeydown="if(event.key==='Enter')adminLogin()"><button class="btn" onclick="adminLogin()">Entrer</button></div></div>`}
  const workspace=adminWorkspace();
  if(backendMulti&&!eventContext&&!['telemetry','race-control','servers','general','circuits',...adminGeneralTools.map(t=>t[0])].includes(adminTab))return workspace+'<p class="panel">Sélectionne un championnat ou un open pour gérer ses résultats.</p>';
  if(['desk','general'].includes(adminTab))return workspace;
  const rs=rounds();
  const allDrv=allDrivers();
  const adjList=Object.entries(penMap).map(([k,v])=>{
    const safeKey=esc(String(k).replace(/'/g,"\\'"));
    if(v&&Number.isFinite(Number(v.pointsDelta))&&Number(v.pointsDelta)!==0){
      const pts=Number(v.pointsDelta);
      const did=v.driverId||(k.startsWith('champ:')?k.split(':')[1]:k.split(':')[2]);
      const drv=allDrv.find(x=>x.id===did);
      const drvName=(drv&&drv.name)||v.driverName||'(pilote)';
      const txt=(pts>0?'+':'')+pts+' pt'+(Math.abs(pts)>1?'s':'');
      const badge=pts<0?`<span class="penalty">${esc(txt)}</span>`:`<span style="color:#3b6341;font-weight:700">${esc(txt)}</span>`;
      return `<tr><td><span class="tag live">Championnat</span></td><td>Classement général</td><td><b>${esc(drvName)}</b></td><td>${badge}</td><td>${esc(v.note||'')}</td><td><button class="btn secondary small" onclick="removeAdjustment('${safeKey}')">Retirer</button></td></tr>`;
    }
    const [rj,sj,did]=k.split(':');const ri=+rj,si=+sj,r=rs[ri],s=r&&r.sessions[si];const drv=s&&s.results.find(x=>x.id===did);const raceCount=r?r.sessions.slice(0,si+1).filter(x=>x.type==='RACE').length:0;let label=v.conduct?'Examen propreté':'';if(v.dq)label='DQ';else if(v.dns)label='DNS';else if(v.dnf)label='DNF';else if(typeof v.timeAdd==='number'&&v.timeAdd!==0)label=(v.timeAdd>0?'+':'')+v.timeAdd+' s';else if(v.warning)label='Avertissement';return `<tr><td>${r?'M'+r.number:'—'}</td><td>${s?(s.type==='QUALIFY'?'Qualif':'Course '+raceCount):'—'}</td><td>${esc(drv?drv.name:'(pilote)')}</td><td>${label}</td><td>${esc(v.note||'')}</td><td><button class="btn secondary small" onclick="removeAdjustment('${safeKey}')">Retirer</button></td></tr>`;
  });
  const importedDateSet=new Set(rs.map(r=>String(r.date).slice(0,10)));
  const plannedRoundCards=(customCalendar&&typeof customCalendar==='object')
    ?Object.entries(customCalendar)
      .filter(([dt,val])=>dt&&val&&!importedDateSet.has(String(dt).slice(0,10)))
      .sort(([a],[b])=>a.localeCompare(b))
      .map(([dt,val],idx)=>{
        const safeDt=esc(String(dt).replace(/'/g,"\\'"));
        const tracksList=calendarRoundTracks(val);
        const chips=tracksList.length>1
          ?`<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">${tracksList.map((t,ti)=>`<span class="tag" style="display:inline-flex;align-items:center;gap:5px">${esc(t.trackName||track(t.trackId||t.id))} <button type="button" onclick="removeCircuitFromPlannedRound('${safeDt}',${ti})" aria-label="Retirer ce circuit" style="background:none;border:none;color:inherit;cursor:pointer;font-weight:700;padding:0">✕</button></span>`).join('')}</div>`
          :'';
        return `<div class="admin-round" style="border-style:dashed"><b>Manche ${rs.length+idx+1} · ${esc(calendarRoundLabel(val))} <span class="tag" style="margin-left:6px">À VENIR</span></b><div class="muted">${date(dt)} · Date prévisionnelle</div>${chips}<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><button class="btn secondary small" onclick="addCircuitToPlannedRound('${safeDt}')">+ Ajouter un circuit</button><button class="btn secondary small" onclick="removePlannedRound('${safeDt}')">Retirer</button></div></div>`;
      }).join('')
    :'';
  const roundCards=rs.map((r,i)=>{
    const races=r.sessions.filter(s=>s.type==='RACE').length;
    const quals=r.sessions.filter(s=>s.type==='QUALIFY').length;
    const info=quals?`${races} course(s) · ${quals} qualif`:`${races} course(s)`;
    return `<div class="admin-round"><b>Manche ${r.number} · ${esc(r.track)}</b><div class="muted">${date(r.date)} · ${info}</div><div style="display:flex;gap:8px;margin-top:8px"><button class="btn secondary small" onclick="openAdj(${i})">Pénalités</button><button class="btn secondary small" onclick="resetRound(${i})">Effacer</button></div></div>`;
  }).join('')+plannedRoundCards;
  return `${workspace}<div class="panel" id="admin-tool">${adminTab==='import'?`<h2>Importer des résultats</h2><p class="note">Import automatique uniquement pour un événement lié à un championnat AssettoHosting. Sinon, importe ses fichiers JSON manuellement. <b>PRACTICE ignorés</b>, sessions dont le nom contient « test » ignorées, sessions déjà importées actualisées (collisions &amp; meilleurs temps).</p><div class="panel" style="margin:12px 0"><h3>Liaison AssettoHosting</h3><p class="note">${ahConfig?`Lien actuel : ${esc(ahConfig.server)} · ${esc(ahConfig.uuid)}.`:'Aucun lien enregistré pour cet événement.'} Choisis manuellement le championnat ou l’Open correspondant ; la liaison seule ne lance aucun import et ne supprime aucune donnée.</p><button class="btn secondary" onclick="ahLinkScan()">🔍 Choisir un événement AssettoHosting</button><div id="ah-link-result"></div></div><div style="margin:12px 0"><button class="btn" onclick="ahImport()">📥 Importer / actualiser automatiquement les résultats</button></div><div id="ah-result"></div><div class="grid" style="margin-top:16px"><div class="panel"><h3>Importer un fichier JSON</h3><p class="note">Import manuel si besoin (un ou plusieurs).</p><input type="file" accept=".json" onchange="handleImport(event)"><br><input type="file" accept=".json" multiple onchange="bulkImport(event)" style="margin-top:8px"></div><div class="panel"><h3>Règles de filtrage automatique</h3><ul class="note"><li>QUALIFY et RACE importés.</li><li>PRACTICE systématiquement ignorés.</li><li>Toute session dont le nom (serveur/piste) contient « test » est ignorée.</li><li>Les sessions déjà importées sont réimportées pour récupérer ou actualiser leurs données de collisions et de meilleurs temps (sans doublon et en conservant les pénalités Commission).</li></ul></div></div>${currentSlug?`<p class="note" style="margin-top:12px">Ces résultats iront dans <b>${esc(eventContext.name)}</b>.</p>`:''}`:adminTab==='rounds'?`<h2>Calendrier et manches</h2><p class="note">${rs.length} manches chargées.</p><div class="grid admin-grid">${roundCards}<div class="admin-round dashed"><button class="btn secondary" onclick="addRound()">+ Ajouter une manche au calendrier</button></div></div>`:adminTab==='adjust'?`<h2>Commission</h2><p class="note">Ajustements de points au championnat (+ / −), pénalités temps en course (reclassement automatique), DNF/DNS/DQ ou avertissements.</p><div class="panel" style="margin:12px 0;border-left:4px solid #9c3021;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap"><div><b>⚖️ Portail complet Commission de course (Pilotes &amp; Commissaires)</b><p class="note" style="margin:4px 0 0">Ouvre l’outil dédié pour instruire les réclamations privées déposées par les pilotes (Nom + SteamID), suivre les cumuls d’avertissements (Championnat &amp; Global) avec alertes de seuil, et synchroniser directement les décisions.</p></div><a class="btn" href="/commission${currentSlug?'?event='+encodeURIComponent(currentSlug)+'&tab=steward':'?tab=steward'}">Ouvrir le Portail Commission →</a></div>${renderCleanlinessAdvisoryPanel()}${renderCommissionIncidents(rs)}${renderChampPointsPanel()}${selectedRaceAdj!==null&&rs[selectedRaceAdj]?renderAdjPanel(rs[selectedRaceAdj]):rs.length?`<div class="controls"><select onchange="selectedRaceAdj=this.value===''?null:+this.value;render()"><option value="">— Choisir une manche pour ajuster un résultat de course —</option>${rs.map((x,i)=>`<option value="${i}">Manche ${x.number} · ${esc(track(x.track))}</option>`).join('')}</select></div>`:`<p class="note">Aucune manche importée pour les pénalités de course.</p>`}${table(['Manche','Session','Pilote','Ajustement','Note',''],adjList)}`:adminTab==='drivers'||adminTab==='teams'?adminRoster(adminTab==='teams'):adminTab==='refresh'?renderEventSheetTools(false):adminTab==='events'?`<h2>Gestion des championnats & opens</h2><p class="note">Liste de tous les événements configurés. Un événement <b>clôturé</b> bascule dans les <b>Archives</b> et n'apparaît plus sur la page d'accueil. Les classements et résultats restent accessibles depuis la section Archives et depuis le classement GLOBAL.</p>${renderEventsAdmin()}`:adminTab==='ah'?`<h2>Découverte automatique depuis AssettoHosting</h2><p class="note">Scanne les deux serveurs GDSP (fr2:50648 et fr5:50145), récupère la liste des championnats/opens avec leur barème. Les PRACTICE et événements « test » sont filtrés. Clique sur « Créer » pour ajouter un événement dans le portail avec son barème, puis va sur l'onglet Imports de cet événement pour importer ses sessions.</p><div style="margin:12px 0"><button class="btn" onclick="ahScanChamps()">🔍 Scanner les serveurs AH</button></div><div id="ah-champs-result"><p class="note">Clique sur « Scanner » pour commencer.</p></div>`:adminTab==='circuits'?renderCircuitsAdmin():adminTab==='globalexc'?renderGlobalExclusions():adminTab==='driverdir'?renderDriverDirectory():adminTab==='layout'?renderLayoutAdmin():adminTab==='fullbackup'?renderFullBackupAdmin():adminTab==='replays'?renderReplaysAdmin():adminTab==='telemetry'?renderTelemetryAdmin():adminTab==='servers'?renderServersAdmin():adminTab==='race-control'?`<h2>Race Control</h2><p class="note">Configure le départ, les limites de piste et les pénalités en jeu. La configuration est à appliquer manuellement au serveur choisi ; teste-la hors course officielle.</p><p><a class="btn" href="/race-control.html" target="_blank" rel="noopener">Ouvrir le configurateur Race Control →</a></p>${renderRaceControlLinksCard()}`
:`<h2>Données et sauvegarde</h2><p class="note">Les modifications sont sauvegardées en PostgreSQL (Render/Neon).</p><div id="save-status" class="note" style="margin:8px 0"></div><div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn" onclick="exportData()">Exporter les sessions</button><button class="btn secondary" onclick="exportEventBackup()">Sauvegarde complète de cet événement</button><button class="btn secondary" onclick="downloadFullPortalBackup()">💾 Sauvegarde complète du portail (1 clic)</button><button class="btn" onclick="doSaveRemote()">Enregistrer sur le serveur</button><button class="btn secondary" onclick="if(confirm('Recharger la dernière sauvegarde serveur ?')){(backendMulti&&currentSlug?loadEvent(currentSlug):loadRemoteLegacy()).then(()=>render())}">Recharger depuis le serveur</button><button class="btn secondary" onclick="resetChampionship()">Vider cet événement</button></div><p class="note" style="margin-top:12px">${currentSlug?`Événement courant : <b>${esc(eventContext.name)}</b> · `:''}Sessions chargées : ${sessions.length}.</p>`}</div>`;
}

let cleanlinessAdvisoryState={loaded:false,loading:false,error:'',items:[],drivers:[],total:0,trackFilter:''};
async function loadCleanlinessAdvisory(){
  if(!adminAuth||cleanlinessAdvisoryState.loading)return;
  cleanlinessAdvisoryState.loading=true;cleanlinessAdvisoryState.error='';render();
  try{
    const q=cleanlinessAdvisoryState.trackFilter?'?track='+encodeURIComponent(cleanlinessAdvisoryState.trackFilter):'';
    const r=await authFetch('/api/admin/cleanliness-advisory'+q,{cache:'no-store'});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(j.error||'HTTP '+r.status);
    cleanlinessAdvisoryState={...cleanlinessAdvisoryState,loaded:true,loading:false,items:Array.isArray(j.items)?j.items:[],drivers:Array.isArray(j.drivers)?j.drivers:[],total:Number(j.total)||0};
  }catch(e){
    cleanlinessAdvisoryState={...cleanlinessAdvisoryState,loaded:true,loading:false,error:e.message};
  }
  render();
}
async function clearCleanlinessAdvisoryLog(){
  if(!adminAuth||!confirm('Vider le journal consultatif cleanliness.lua ? Aucune donnée d’événement ni du Global ne sera modifiée.'))return;
  try{
    const r=await authFetch('/api/admin/cleanliness-advisory',{method:'DELETE'});
    if(!r.ok)throw new Error('HTTP '+r.status);
    cleanlinessAdvisoryState={...cleanlinessAdvisoryState,loaded:true,items:[],drivers:[],total:0,error:''};
    render();
  }catch(e){alert('Nettoyage impossible : '+e.message);}
}
function renderCleanlinessAdvisoryPanel(){
  if(!adminAuth)return '';
  const st=cleanlinessAdvisoryState;
  const drvRows=(st.drivers||[]).slice(0,15).map(d=>`<tr><td><b>${esc(d.driver)}</b></td><td>${d.aggressorCount>0?`<span class="penalty">${d.aggressorCount}</span>`:'0'}</td><td>${d.victimCount}</td><td>${d.sharedCount}</td><td>${d.totalContacts}</td></tr>`);
  const itemRows=(st.items||[]).slice(0,40).map((it,idx)=>{
    const dt=it.receivedAt?new Date(it.receivedAt).toLocaleString('fr-FR',{timeZone:'Europe/Paris',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—';
    const verdictTxt=it.status==='both'?`Incident partagé : ${it.aggressor} / ${it.victim}`:`Agresseur présumé : ${it.aggressor} → Agressé : ${it.victim}`;
    const ctx=[it.track,it.serverName].filter(Boolean).join(' · ')||'—';
    const spd=typeof it.relSpeedKmh==='number'?it.relSpeedKmh.toFixed(1)+' km/h':'—';
    return `<tr><td>#${idx+1}</td><td>${esc(dt)}</td><td><b>${esc(verdictTxt)}</b><br><small class="muted">${esc(it.reasonLabel||'')}</small></td><td>${esc(spd)}</td><td>${esc(ctx)}</td></tr>`;
  });
  return `<div class="panel" style="border-left:4px solid #cd9a42"><h3>Pont consultatif <code>cleanliness.lua</code> → Commission</h3>`
    +`<p class="note"><b>Strictement consultatif (lecture seule) :</b> les contacts détectés en piste par le script CSP <code>cleanliness.lua</code> sont résumés ici pour éclairer les commissaires. <b>Aucun point, aucune sanction et aucun score du classement Global officiel ne sont modifiés automatiquement</b> tant qu’un commissaire ne saisit pas lui-même une décision ci-dessous.</p>`
    +`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px"><button type="button" class="btn secondary small" onclick="loadCleanlinessAdvisory()" ${st.loading?'disabled':''}>${st.loading?'Chargement…':(st.loaded?'🔄 Actualiser les relevés':'📥 Charger les relevés cleanliness.lua')}</button>`
    +`<input type="text" class="admin-input" style="max-width:210px" placeholder="Filtrer par circuit (optionnel)" value="${esc(st.trackFilter)}" onchange="cleanlinessAdvisoryState.trackFilter=this.value.trim()">`
    +(st.loaded&&st.total>0?`<button type="button" class="btn secondary small" onclick="clearCleanlinessAdvisoryLog()">Vider ce journal consultatif</button>`:'')
    +`</div>`
    +(st.error?`<p class="note" style="color:#9c3021">Indisponible : ${esc(st.error)}</p>`:'')
    +(st.loaded?(st.total===0?`<p class="note">Aucun contact consultatif reçu depuis <code>cleanliness.lua</code> pour ce filtre.</p>`
      :`<p class="note"><b>${st.total}</b> contact(s) consultatif(s) reçu(s). Synthèse indicative par pilote :</p>${table(['Pilote','Agresseur présumé','Agressé','Partagé','Contacts'],drvRows)}<details style="margin-top:10px"><summary style="cursor:pointer;font-weight:700">Détail chronologique des ${itemRows.length} derniers contacts</summary>${table(['#','Reçu (Paris)','Analyse FIA / FFSA indicative','Vitesse rel.','Circuit / Serveur'],itemRows)}</details>`):'')
    +`</div>`;
}

let adminSecurityStatusState={loaded:false,loading:false,error:'',data:null};
async function loadAdminSecurityStatus(){
  if(!adminAuth||adminSecurityStatusState.loading)return;
  adminSecurityStatusState.loading=true;adminSecurityStatusState.error='';render();
  try{
    const r=await authFetch('/api/admin/security-status',{cache:'no-store'});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(j.error||'HTTP '+r.status);
    adminSecurityStatusState={loaded:true,loading:false,error:'',data:j};
  }catch(e){adminSecurityStatusState={loaded:true,loading:false,error:e.message,data:null};}
  render();
}
async function downloadFullPortalBackup(){
  const statusEl=document.getElementById('full-backup-status')||document.getElementById('save-status');
  if(statusEl){statusEl.textContent='Préparation de la sauvegarde complète du portail…';statusEl.style.color='#586260';}
  try{
    const r=await authFetch('/api/admin/full-backup',{cache:'no-store'});
    if(!r.ok){
      const j=await r.json().catch(()=>({}));
      throw new Error(j.error||'HTTP '+r.status);
    }
    const textBody=await r.text();
    const parsed=JSON.parse(textBody);
    const stamp=(parsed.createdAt||new Date().toISOString()).slice(0,10);
    const url=URL.createObjectURL(new Blob([textBody],{type:'application/json'}));
    const a=document.createElement('a');
    a.href=url;a.download=`gdsp-sauvegarde-complete-${stamp}.json`;
    a.click();
    setTimeout(()=>URL.revokeObjectURL(url),2000);
    if(statusEl){statusEl.textContent=`✓ Archive téléchargée (${parsed.eventsCount||0} événement(s) + exclusions Global).`;statusEl.style.color='#3b6341';}
  }catch(e){
    if(statusEl){statusEl.textContent='✗ Échec de la sauvegarde complète : '+e.message;statusEl.style.color='#9c3021';}
    else alert('Échec de la sauvegarde complète : '+e.message);
  }
}
function renderFullBackupAdmin(){
  const sec=adminSecurityStatusState;
  const secData=sec.data;
  const secRows=(secData?.recentEvents||[]).slice(0,12).map(ev=>`<tr><td>${esc(new Date(ev.at).toLocaleString('fr-FR'))}</td><td><b>${esc(ev.event)}</b></td><td><code>${esc(ev.ip||'—')}</code></td><td>${esc(ev.user||ev.reason||(ev.retryAfterSec?ev.retryAfterSec+'s':''))}</td></tr>`);
  return `<h2>Sauvegarde complète & sécurité</h2>`
    +`<div class="panel" style="margin-bottom:16px"><h3>Archive JSON complète du portail (1 clic)</h3><p class="note">Télécharge sur ton poste une archive JSON unique et datée regroupant <b>tous les événements PostgreSQL</b> (sessions, résultats, décisions Commission, calendriers, fiches voitures/circuits), les <b>exclusions du classement Global</b> et le journal consultatif <code>cleanliness.lua</code>. Aucun secret serveur (mot de passe ou clé JWT) n’y figure.</p><button type="button" class="btn" onclick="downloadFullPortalBackup()">💾 Télécharger la sauvegarde complète (JSON)</button><p id="full-backup-status" class="note" role="status" style="margin-top:10px"></p></div>`
    +`<div class="panel"><h3>Protection connexion Direction de course</h3><p class="note">Limitation anti brute-force active sur <code>/api/admin/login</code> (cookies <code>HttpOnly</code> + jeton CSRF mémoire + quota par adresse IP).</p><button type="button" class="btn secondary small" onclick="loadAdminSecurityStatus()" ${sec.loading?'disabled':''}>${sec.loading?'Lecture…':'🔍 Consulter le journal de sécurité'}</button>`
    +(sec.error?`<p class="note" style="color:#9c3021">${esc(sec.error)}</p>`:'')
    +(secData?`<p class="note" style="margin-top:10px">Plafond : <b>${secData.maxAttempts}</b> tentatives / <b>${Math.round(secData.windowSeconds/60)} min</b> · IP suivies : <b>${secData.trackedIps}</b> · IP actuellement bloquées : <b>${secData.blockedIps}</b>.</p>${secRows.length?table(['Horodatage','Événement','IP','Détail'],secRows):'<p class="note">Aucune tentative récente enregistrée depuis le démarrage.</p>'}`:'')
    +`</div>`;
}
// Suggestions uniquement : deux enregistrements réciproques, à moins de deux
// secondes et proches sur la carte. Aucun événement brut n'est supprimé.
function commissionIncidentSuggestions(rows){
  const buckets=new Map(), out=new Map();
  const key=(a,b,t)=>JSON.stringify([a,b,t]);
  const second=e=>typeof e.timestamp==='number'&&Number.isFinite(e.timestamp)&&e.timestamp>0?Math.floor(e.timestamp):null;
  rows.forEach((e,i)=>{
    const t=second(e);
    if(e.type!=='COLLISION_WITH_CAR'||!e.aid||!e.bid||e.aid===e.bid||t===null||!contactPosition(e))return;
    const k=key(e.aid,e.bid,t), list=buckets.get(k)||[];list.push(i);buckets.set(k,list);
  });
  rows.forEach((e,i)=>{
    const t=second(e),pos=contactPosition(e);
    if(e.type!=='COLLISION_WITH_CAR'||!e.aid||!e.bid||t===null||!pos)return;
    const matches=[];
    for(let n=t-2;n<=t+2;n++)for(const j of buckets.get(key(e.bid,e.aid,n))||[]){
      const other=rows[j],p=contactPosition(other);
      if(Math.abs(e.timestamp-other.timestamp)<=2 && Math.hypot(pos.X-p.X,pos.Z-p.Z)<=25)matches.push(j);
    }
    if(matches.length)out.set(i,matches);
  });
  return out;
}
function commissionIncidentTime(value){
  if(typeof value!=='number'||!Number.isFinite(value)||value<1000000000||value>=10000000000)return 'Heure indisponible';
  const d=new Date(value*1000);
  if(!Number.isFinite(d.getTime()))return 'Heure indisponible';
  return d.toLocaleString('fr-FR',{timeZone:'Europe/Paris',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'})+' (Paris)';
}
function renderCommissionIncidents(rs){
  if(!adminAuth)return '';
  const options=[];
  rs.forEach((r,ri)=>r.sessions.forEach((s,si)=>{
    if(!['RACE','QUALIFY'].includes(s.type))return;
    const n=r.sessions.slice(0,si+1).filter(x=>x.type===s.type).length;
    options.push({key:ri+':'+si,s,label:`M${r.number} · ${s.type==='RACE'?'Course':'Qualification'} ${n} · ${track(s.track)||r.track} · ${r.date}`});
  }));
  if(!options.length)return '<div class="panel"><h3>Journal des incidents</h3><p class="note">Aucune session importée.</p></div>';
  const selected=options.find(o=>o.key===commissionIncidentSession)||options[0];
  const hasFull=Array.isArray(selected.s.incidentEvents);
  const rows=hasFull?selected.s.incidentEvents:(selected.s.events||[]);
  const pilots=new Map();
  rows.forEach(e=>{if(e.aid&&e.a)pilots.set(e.aid,e.a);if(e.bid&&e.b)pilots.set(e.bid,e.b)});
  const pilot=pilots.has(commissionIncidentPilot)?commissionIncidentPilot:'';
  const suggestions=commissionIncidentSuggestions(rows);
  const visible=rows.map((e,i)=>({e,i})).filter(({e})=>!pilot||e.aid===pilot||e.bid===pilot);
  const cells=visible.map(({e,i})=>{
    const pos=contactPosition(e);
    const location=pos?`X ${pos.X.toFixed(1)} · Z ${pos.Z.toFixed(1)}`:'Position indisponible';
    const other=e.type==='COLLISION_WITH_ENV'?'Décor':(e.b||'Autre pilote inconnu');
    const speed=typeof e.speed==='number'&&Number.isFinite(e.speed)?e.speed.toFixed(1)+' km/h':'Vitesse indisponible';
    const proposed=suggestions.get(i);
    const hint=proposed?.length?`Correspondance possible : ${proposed.map(j=>'#'+(j+1)).join(', ')} (à vérifier)`:'—';
    return `<tr><td>#${i+1}</td><td>${esc(commissionIncidentTime(e.timestamp))}${e.afterSessionEnd===true?' · après session':''}</td><td>${esc(e.a||'Pilote inconnu')}</td><td>${esc(other)}</td><td>${esc(speed)}</td><td>${esc(location)}</td><td>${esc(hint)}</td></tr>`;
  });
  return `<div class="panel"><h3>Journal des incidents</h3><p class="note">Signalements bruts du serveur : aucune responsabilité ni sanction n’est attribuée. Les rapprochements sont indicatifs ; tous les signalements restent visibles.</p>`
    +(!hasFull?'<p class="note">Archive partielle : seuls les contacts entre voitures déjà conservés sont affichés. Réimporte la session pour récupérer les autres incidents, si la source les fournit.</p>':'')
    +`<div class="controls"><label>Session <select aria-label="Session des incidents" onchange="commissionIncidentSession=this.value;commissionIncidentPilot='';render()">${options.map(o=>`<option value="${esc(o.key)}" ${o.key===selected.key?'selected':''}>${esc(o.label)}</option>`).join('')}</select></label>`
    +`<label>Pilote <select aria-label="Filtrer les incidents par pilote" onchange="commissionIncidentPilot=this.value;render()"><option value="">Tous les pilotes</option>${[...pilots].sort((a,b)=>a[1].localeCompare(b[1],'fr')).map(([id,name])=>`<option value="${esc(id)}" ${id===pilot?'selected':''}>${esc(name)}</option>`).join('')}</select></label></div>`
    +`<p class="note">${visible.length} signalement(s) affiché(s) sur ${rows.length}. L’heure est affichée à Paris lorsqu’elle est disponible.</p>`
    +(cells.length?table(['#','Date et heure','Pilote','Autre / décor','Vitesse','Position monde','Rapprochement possible'],cells):'<p class="note">Aucun signalement disponible pour ce filtre.</p>')+'</div>';
}
function renderAdjPanel(r){
  const rs=rounds();
  // rounds() recrée ses objets : retrouver la manche par sa date, pas sa référence.
  const curIdx=rs.findIndex(x=>x.date===r.date);
  const switcher=(i)=>`selectedRaceAdj=${i};render()`;
  // Compter correctement les courses (RACE) — pas juste length-1 (certaines manches n'ont pas de qualif).
  const racesCount=r.sessions.filter(s=>s.type==='RACE').length;
  const quaysCount=r.sessions.filter(s=>s.type==='QUALIFY').length;
  let html=`<div class="controls"><select onchange="${switcher('Number(this.value)')}">${rs.map((x,i)=>`<option value="${i}" ${i===curIdx?'selected':''}>Manche ${x.number} · ${esc(track(x.track))}</option>`).join('')}</select></div><p class="note">${racesCount} course(s)${quaysCount?' · '+quaysCount+' qualif':''}. Sélectionne un pilote pour ajuster son résultat ou examiner sa propreté. <b>Propreté Global :</b> qualifie chaque incident, ou indique 0 si aucune faute de conduite n’est retenue. Les anciennes sanctions ne sont jamais converties automatiquement. Les incidents de Real Penalty ne sont pas évalués sans journaux.</p><div class="grid">`;
  r.sessions.forEach((s,sj)=>{
    if(s.type!=='RACE')return;
    const raceNum=r.sessions.slice(0,sj+1).filter(x=>x.type==='RACE').length;
    const rIdx=r.number-1;
    html+=`<div class="panel"><h3>Course ${raceNum}${r.tracks&&r.tracks.length>1?' · '+esc(track(s.track)):''}</h3>${table(['Pos.','Pilote','Ajuster'],s.results.map((p,i)=>`<tr><td class="pos">${i+1}</td><td>${esc(p.name)}</td><td><button class="btn secondary small" onclick="openAdjForm(${rIdx},${sj},'${String(p.id).replace(/'/g,"\\'")}')">Modifier</button> <button type="button" class="btn secondary small" data-conduct-key="${esc(`${rIdx}:${sj}:${p.id}`)}" onclick="qualifyConduct(this.dataset.conductKey)">Propreté : ${penMap[`${rIdx}:${sj}:${p.id}`]?.conduct?.reviewed?'examinée':'à examiner'}</button>${penMap[`${rIdx}:${sj}:${p.id}`]?.conduct?` <button class="btn secondary small" data-conduct-key="${esc(`${rIdx}:${sj}:${p.id}`)}" onclick="clearConduct(this.dataset.conductKey)">Annuler l’examen</button>`:''}</td></tr>`))}</div>`;
  });
  return html+'</div>';
}
function openAdj(roundIdx){selectedRaceAdj=roundIdx;adminTab='adjust';render()}
function openAdjForm(rj,sj,did){
  const choice=String(prompt('Ajustement :\n1=Pénalité temps\n2=DNF non-classé (<75%)\n3=DNS (absent)\n4=DQ\n5=Avertissement\n0=Annuler','1')||'').trim();
  if(!choice||choice==='0')return;
  if(choice==='2'){
    if(!confirm('DNF non-classé (<75%) ?'))return;
    addAdjustment(rj,sj,did,0,false,false,prompt('Note ?','Abandon')||'Abandon',{dnf:true});return;
  }
  if(choice==='3'){
    if(!confirm('DNS (absent) ?'))return;
    addAdjustment(rj,sj,did,0,false,false,prompt('Note ?','Absent')||'Absent',{dns:true});return;
  }
  if(choice==='4'){
    if(!confirm('DQ (drapeau noir) ?'))return;
    addAdjustment(rj,sj,did,0,true,false,prompt('Note ?','')||'');return;
  }
  if(choice==='5'){
    if(!confirm('Avertissement sans sanction ?'))return;
    addAdjustment(rj,sj,did,0,false,true,'');return;
  }
  const ta=prompt('Ajustement temps en secondes ?','0');
  if(ta===null)return;
  addAdjustment(rj,sj,did,+ta||0,false,false,prompt('Note / motif ?','')||'');
}

// ---------- AssettoHosting auto-import ----------
// ---------- AH championship discovery ----------
let ahChampsCache=null;
// Actualisation explicite d'un événement existant. Aucun export AH brut n'est
// stocké : l'API renvoie une projection limitée et l'admin choisit les champs.
let ahCurrentSync=null;
const AH_CURRENT_SERVERS=[
  {url:'https://fr2.assettohosting.com:50648',label:'GDSP #1 (fr2:50648)',short:'GDSP #1'},
  {url:'https://fr5.assettohosting.com:50145',label:'GDSP #2 (fr5:50145)',short:'GDSP #2'}
];
function ahCurrentServerLabel(serverUrl){
  const norm=String(serverUrl||'').replace(/\/+$/,'');
  const found=AH_CURRENT_SERVERS.find(s=>s.url===norm);
  return found?found.label:(norm.replace(/^https?:\/\//,'')||'AssettoHosting');
}
function ahCurrentServerShort(serverUrl){
  const norm=String(serverUrl||'').replace(/\/+$/,'');
  const found=AH_CURRENT_SERVERS.find(s=>s.url===norm);
  return found?found.short:(norm.replace(/^https?:\/\//,'')||'AH');
}
function renderCurrentEventAHPanel(){
  const state=ahCurrentSync,out=document.getElementById('ah-current-sync');
  if(!state||!out||state.slug!==currentSlug)return;
  const srvFilter=state.serverFilter||'';
  const filtered=srvFilter?state.items.filter(c=>c.server===srvFilter):state.items;
  const linkedServer=String(eventContext?.data?.ahServer||'').replace(/\/+$/,'');
  const linkedUuid=eventContext?.data?.ahUuid||'';
  const serverTitle=srvFilter?ahCurrentServerShort(srvFilter):'GDSP #1 & GDSP #2';
  const warning=state.hasErrors?'<p class="note" style="color:#9c3021">Liste peut-être incomplète : certains championnats ou l’un des serveurs sont indisponibles. Réessaie si le tien manque.</p>':'';
  const serverOptions=`<option value="" ${srvFilter===''?'selected':''}>Tous les serveurs (GDSP #1 &amp; GDSP #2)</option>`
    +AH_CURRENT_SERVERS.map(s=>`<option value="${esc(s.url)}" ${srvFilter===s.url?'selected':''}>${esc(s.label)}</option>`).join('');
  out.innerHTML=`<div class="panel" style="margin:12px 0"><h4>Actualiser « ${esc(eventContext.name)} » depuis ${esc(serverTitle)}</h4>${warning}`
    +`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px"><label for="ah-current-server">Serveur AssettoHosting</label><select id="ah-current-server" onchange="changeCurrentEventAHServer(this.value)">${serverOptions}</select></div>`
    +(filtered.length?`<label for="ah-current-choice">Championnat AssettoHosting à utiliser</label><select id="ah-current-choice"><option value="">— Choisir le championnat source —</option>${filtered.map(c=>{const idx=state.items.indexOf(c);const isLinked=linkedServer===c.server&&linkedUuid===c.uuid;return `<option value="${idx}" ${isLinked?'selected':''}>[${esc(ahCurrentServerShort(c.server))}] ${esc(c.name)} · progression ${esc(String(c.progress??'—'))} %</option>`;}).join('')}</select> <button type="button" class="btn secondary small" onclick="previewCurrentEventAH()">Comparer les informations</button><p class="note">Choisis le serveur et le championnat source ; l’événement GDSP sélectionné reste la destination. Rien n’est enregistré avant confirmation.</p>`:'<p class="note">Aucun championnat trouvé sur ce serveur.</p>')
    +`<div id="ah-current-preview"></div></div>`;
}
function changeCurrentEventAHServer(serverUrl){
  if(!ahCurrentSync||ahCurrentSync.slug!==currentSlug)return;
  ahCurrentSync.serverFilter=String(serverUrl||'').replace(/\/+$/,'');
  ahCurrentSync.preview=null;
  ahCurrentSync.index=-1;
  renderCurrentEventAHPanel();
}
async function scanCurrentEventAH(){
  if(!adminAuth||!currentSlug)return;
  const slug=currentSlug,out=document.getElementById('ah-current-sync');
  if(!out)return;
  ahCurrentSync=null;
  out.innerHTML='<p class="note">Lecture des championnats GDSP #1 et GDSP #2…</p>';
  try{
    const r=await apiGet('/api/ah-championships?refresh=1');
    const j=await r.json();if(!r.ok)throw Error(j.error||'HTTP '+r.status);
    if(!Array.isArray(j.items))throw Error('Réponse de la liste invalide.');
    if(currentSlug!==slug)return;
    const allowed=new Set(AH_CURRENT_SERVERS.map(s=>s.url));
    const items=j.items.filter(c=>c&&allowed.has(String(c.server||'').replace(/\/+$/,''))&&/^[0-9a-f-]{36}$/i.test(c.uuid)&&c.name)
      .map(c=>({...c,server:String(c.server).replace(/\/+$/,'')}));
    ahCurrentSync={slug,items,serverFilter:'',hasErrors:Array.isArray(j.errors)&&j.errors.length>0};
    renderCurrentEventAHPanel();
  }catch(e){if(currentSlug===slug)out.innerHTML=`<p class="note" style="color:#9c3021">Impossible de lire AssettoHosting : ${esc(e.message)}</p>`;}
}
function extractAHPreviewTracks(roundsList){
  const out=[],seen=new Set();
  for(const r of (Array.isArray(roundsList)?roundsList:[])){
    const trackId=String(r?.track||'').trim();
    if(!trackId)continue;
    const layoutId=String(r?.layout||'').trim();
    const id=layoutId?`${trackId}/${layoutId}`:trackId;
    const key=id.toLowerCase();
    if(seen.has(key))continue;
    seen.add(key);
    const label=layoutId?`${trackId} / ${layoutId}`:trackId;
    out.push({id,trackId,layoutId,name:trackId,label,date:String(r?.date||'').slice(0,10)});
  }
  return out;
}
function describeCurrentEventTracks(evData){
  const d=evData||{};
  const labels=[],seen=new Set();
  const push=(t,l,fallback)=>{
    const raw=t?(l?`${t} / ${l}`:t):(fallback||'');
    if(!raw)return;
    const k=raw.toLowerCase();
    if(seen.has(k))return;
    seen.add(k);
    labels.push(raw);
  };
  const modTracks=Array.isArray(d.modSelection?.tracks)&&d.modSelection.tracks.length?d.modSelection.tracks:(d.modSelection?.track?[d.modSelection.track]:[]);
  modTracks.forEach(t=>push(t?.trackId||t?.id,t?.layoutId,t?.name));
  (Array.isArray(d.circuitRounds)?d.circuitRounds:[]).forEach(r=>push(r?.localTrackId||r?.trackId,r?.localLayoutId||r?.layoutId,r?.name));
  Object.values(d.customCalendar||{}).forEach(v=>{
    for(const entry of calendarRoundTracks(v))push(entry.trackId,entry.layoutId,entry.trackName);
  });
  return labels.join(' | ');
}
async function previewCurrentEventAH(){
  const state=ahCurrentSync,choice=document.getElementById('ah-current-choice');
  const out=document.getElementById('ah-current-preview');
  if(!state||!out||state.slug!==currentSlug)return;
  const index=choice&&choice.value!==''?Number(choice.value):-1;
  const item=Number.isInteger(index)?state.items[index]:null;
  if(!item){out.textContent='Choisis d’abord un championnat.';return;}
  out.innerHTML='<p class="note">Lecture du championnat et comparaison…</p>';
  try{
    const qs=new URLSearchParams({server:item.server,uuid:item.uuid});
    const [pr,er]=await Promise.all([apiGet('/api/admin/ah-championship-preview?'+qs),apiGet('/api/events/'+encodeURIComponent(state.slug))]);
    const p=await pr.json(),ev=await er.json();
    if(!pr.ok)throw Error(p.error||'Aperçu indisponible.');
    if(!er.ok||ev.slug!==state.slug)throw Error('Événement GDSP indisponible.');
    if(ahCurrentSync!==state||currentSlug!==state.slug||!choice||choice.value!==String(index))return;
    if(p.server!==item.server||p.uuid!==item.uuid||!Array.isArray(p.entrants)||!Array.isArray(p.rounds))throw Error('Aperçu invalide.');
    state.preview=p;state.event=ev;state.index=index;
    const info=ev.data?.eventInfo||{};
    const itemRow=(key,label,oldValue,newValue,checked=false)=>`<label style="display:block;margin:10px 0;padding:8px;background:#f8f2e4"><input type="checkbox" id="ah-sync-${key}" ${checked?'checked':''}> <b>${esc(label)}</b><br><small>Actuel : ${esc(oldValue||'—')}<br>AssettoHosting : ${esc(newValue||'—')}</small></label>`;
    const dated=p.rounds.filter(r=>r.date&&r.track);
    const ahTracks=extractAHPreviewTracks(p.rounds);
    const list=p.rounds.map(r=>[r.name,r.track+(r.layout?' / '+r.layout:''),r.date||'date non renseignée',r.format].filter(Boolean).join(' · ')).join(' | ');
    let html='<p class="note">Coche uniquement les données à appliquer. Les autres, les affiches, les pénalités et les résultats restent inchangés.</p>';
    const currentLinkLabel=ev.data?.ahUuid?`${ahCurrentServerShort(ev.data?.ahServer)} · ${ev.data.ahUuid}`:'Aucune';
    html+=itemRow('link','Lier la source pour les prochains imports',currentLinkLabel,`${ahCurrentServerShort(p.server)} · ${p.name}`);
    if(p.name)html+=itemRow('name','Nom de l’événement',ev.name,p.name);
    if(p.briefing)html+=itemRow('briefing','Présentation',info.briefing,p.briefing);
    if(p.car)html+=itemRow('car','Voiture / catégorie (identifiant du mod)',info.car,p.car);
    if(ahTracks.length)html+=itemRow('circuit','Circuit(s) / tracé(s) (onglet Circuit + fiche locale si installée)',describeCurrentEventTracks(ev.data),ahTracks.map(t=>t.label).join(' | '));
    if(p.formatText)html+=itemRow('format','Format sportif',info.formatText,p.formatText);
    if(p.registrationUrl)html+=itemRow('registration','Lien d’inscription',info.registrationUrl,p.registrationUrl);
    if(p.entrantsAvailable){
      const old=ev.data?.ahEntrants||[],drivers=GDSPEntrantRoles.drivers(p.entrants),services=GDSPEntrantRoles.services(p.entrants);
      const details=p.entrants.length?p.entrants.map(x=>[x.name,x.team,x.car,x.skin,GDSPEntrantRoles.serviceRole(x)?'service · '+GDSPEntrantRoles.serviceRole(x):'pilote'].filter(Boolean).join(' · ')).join(' | '):'Aucun engagé';
      html+=itemRow('entrants','Liste des engagés et leurs skins (sans modifier les classements)',`${GDSPEntrantRoles.drivers(old).length} pilote(s), ${GDSPEntrantRoles.services(old).length} service(s)`,`${drivers.length} pilote(s), ${services.length} service(s) · ${details}`);
      if(services.length)html+='<p class="note">Les inscriptions de service sont conservées et affichées séparément, sans modifier les résultats. Vérifie les noms proposés avant de confirmer.</p>';
    }
    if(dated.length)html+=itemRow('calendar','Ajouter les manches datées au calendrier',`${Object.keys(ev.data?.customCalendar||{}).length} date(s)`,dated.map(r=>`${r.date} : ${r.track}${r.layout?' / '+r.layout:''}`).join(' | '));
    if(p.points)html+=itemRow('points','Barème — peut modifier les classements',JSON.stringify(ev.points_config||{}),JSON.stringify(p.points));
    html+=`<p class="note"><b>Manches détectées :</b> ${esc(list||'aucune')}. Les manches sans date ne sont pas ajoutées automatiquement au calendrier, mais leur circuit peut être associé via la case « Circuit(s) / tracé(s) ».${p.note?' '+esc(p.note):''}</p>`
      +'<p class="note">Les résultats existants ne sont pas modifiés ici. Pour les actualiser, utilise ensuite « Importer les résultats » de cet événement.</p>'
      +'<button type="button" class="btn small" onclick="applyCurrentEventAH()">Appliquer les cases cochées</button>';
    out.innerHTML=html;
  }catch(e){if(ahCurrentSync===state&&currentSlug===state.slug)out.innerHTML=`<p class="note" style="color:#9c3021">Aperçu impossible : ${esc(e.message)}</p>`;}
}
async function applyCurrentEventAH(){
  const state=ahCurrentSync,p=state?.preview,original=state?.event;
  if(!state||!p||!original||state.slug!==currentSlug||!adminAuth||state.busy)return;
  if(document.getElementById('ah-current-choice')?.value!==String(state.index)){alert('Le championnat source a changé. Compare de nouveau avant d’appliquer.');return;}
  const checked=key=>!!document.getElementById('ah-sync-'+key)?.checked;
  const keys=['link','name','briefing','car','circuit','format','registration','entrants','calendar','points'].filter(checked);
  if(!keys.length){alert('Coche au moins une donnée à appliquer.');return;}
  if(!confirm('Appliquer les données cochées à « '+original.name+' » ? Les modifications non enregistrées dans ce formulaire seront perdues. Les résultats et pénalités seront conservés.'))return;
  state.busy=true;
  try{
    const get=await apiGet('/api/events/'+encodeURIComponent(state.slug));
    const latest=await get.json();if(!get.ok||latest.slug!==state.slug)throw Error('Impossible de relire l’événement.');
    if(ahCurrentSync!==state||currentSlug!==state.slug||document.getElementById('ah-current-choice')?.value!==String(state.index))throw Error('L’événement ou la source sélectionnée a changé : recommence la comparaison.');
    const fingerprint=e=>JSON.stringify([e.name,e.kind,e.updated_at,e.points_config,e.data]);
    if(fingerprint(latest)!==fingerprint(original))throw Error('L’événement a changé depuis la comparaison. Recharge l’aperçu avant de réessayer.');
    const data={...(latest.data||{})},info={...(data.eventInfo||{})};
    const selected=key=>keys.includes(key);
    if(selected('link')){data.ahServer=p.server;data.ahUuid=p.uuid;}
    if(selected('briefing')&&p.briefing)info.briefing=p.briefing;
    if(selected('car')&&p.car)info.car=p.car;
    if(selected('format')&&p.formatText)info.formatText=p.formatText;
    if(selected('registration')&&p.registrationUrl)info.registrationUrl=p.registrationUrl;
    if(keys.some(k=>['briefing','car','format','registration'].includes(k)))data.eventInfo=info;
    if(selected('entrants')&&p.entrantsAvailable){data.ahEntrants=p.entrants;data.ahEntrantsServer=p.server;}
    if(selected('circuit')){
      const ahTracks=extractAHPreviewTracks(p.rounds);
      if(ahTracks.length){
        const prevMod=(data.modSelection&&typeof data.modSelection==='object')?{...data.modSelection}:{version:1,cars:[]};
        const trackSnapshots=ahTracks.map(t=>({id:t.id,trackId:t.trackId,layoutId:t.layoutId,name:t.name,country:'',length:'',metadataAvailable:false}));
        const importedSheets=[];
        for(let ti=0;ti<ahTracks.length;ti++){
          const trk=ahTracks[ti];
          const roundNum=ti+1;
          try{
            const imp=await requestLocalCircuitImport(trk,trk.date||null,roundNum);
            if(imp&&imp.round){
              if(!imp.round.technicalUnavailable)trackSnapshots[ti].metadataAvailable=true;
              if(imp.round.name)trackSnapshots[ti].name=imp.round.name;
              if(imp.round.country)trackSnapshots[ti].country=imp.round.country;
              if(imp.round.lengthStr)trackSnapshots[ti].length=imp.round.lengthStr;
              importedSheets.push(imp.round);
              upsertLocalCircuitRound(data,{...imp.round,round:roundNum,label:`M${roundNum}`});
            }
          }catch(_){/* Mod absent en local : le placeholder modSelection reste conservé */}
        }
        prevMod.track=trackSnapshots[0]||null;
        prevMod.tracks=trackSnapshots;
        if(importedSheets.length){
          prevMod.trackSheet=importedSheets[0];
          prevMod.trackSheets=importedSheets;
        }
        data.modSelection=prevMod;
        circuitsCache=null;circuitsError='';
      }
    }
    if(selected('calendar')){
      const calendar={...(data.customCalendar||{})};
      for(const r of p.rounds){
        if(!r.date||!r.track)continue;
        calendar[r.date]=mergeCalendarRoundTracks(calendar[r.date],[{trackId:r.track,layoutId:r.layout,trackName:r.track}]);
      }
      data.customCalendar=calendar;
    }
    const body={data};
    if(selected('name')&&p.name)body.name=p.name;
    if(selected('points')&&p.points)body.pointsConfig={...(latest.points_config||{}),...p.points};
    const result=await apiPut('/api/events/'+encodeURIComponent(state.slug),body);
    const response=await result.json().catch(()=>({}));if(!result.ok)throw Error(response.error||'HTTP '+result.status);
    const listed=events.find(e=>e.slug===state.slug);
    if(listed){
      if(body.name)listed.name=body.name;
      if(body.pointsConfig)listed.points_config=body.pointsConfig;
      if(listed.data)listed.data=data;
      if(response.event?.updated_at)listed.updated_at=response.event.updated_at;
    }
    ahCurrentSync=null;
    const reloaded=await loadEvent(state.slug);
    render();
    if(!reloaded)alert('Mise à jour enregistrée, mais le rechargement a échoué. Recharge la page.');
    else alert('Mise à jour enregistrée pour « '+reloaded.name+' ». Les résultats et pénalités n’ont pas été modifiés.');
  }catch(e){alert('Actualisation impossible : '+e.message);}
  finally{state.busy=false;}
}
async function ahScanChamps(){
  const out=document.getElementById('ah-champs-result');
  if(out)out.innerHTML='<p class="note">Scan des serveurs AssettoHosting en cours… (peut prendre 10-20s, les serveurs doivent être réveillés)</p>';
  try{
    const r=await apiGet('/api/ah-championships');
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error((j.error||'HTTP '+r.status)+'');
    if(!Array.isArray(j.items))throw new Error('Réponse inattendue (items non tableau): '+JSON.stringify(j).slice(0,200));
    ahChampsCache=j.items;
    renderAhChamps();
  }catch(e){if(out)out.innerHTML=`<p class="note" style="color:#9c3021">✗ ${esc(e.message)}</p>`;console.error('ah-scan',e)}
}
function renderAhChamps(){
  const out=document.getElementById('ah-champs-result');if(!out||!ahChampsCache)return;
  try{
  if(!Array.isArray(ahChampsCache)){out.innerHTML='<p class="note">Réponse invalide du serveur.</p>';return}
  if(!ahChampsCache.length){out.innerHTML='<p class="note">Aucun championnat trouvé.</p>';return}
  const existing=new Set(events.map(e=>e.slug));
  const rows=ahChampsCache.map(c=>{
    try{
      const exists=events.some(e=>e.slug===c.slug);
      const tag=eventKindTagHtml(c.kind||'championship');
      const scale=Array.isArray(c.pointsScale)?c.pointsScale:[];
      const prog=Number.isFinite(c.progress)?c.progress.toFixed(0):'—';
      const nev=Number.isFinite(c.numEvents)?c.numEvents:0;
      return `<tr>
        <td>${tag}</td>
        <td><b>${esc(c.name||'?')}</b><br><span class="muted">${esc(String(c.server||'').replace('https://',''))}</span></td>
        <td>${prog}</td>
        <td>${nev}</td>
        <td>${scale.slice(0,5).join('/')}${scale.length>5?'…':''}</td>
        <td>${exists?'<span class="tag archive">déjà présent</span>':`<button class="btn secondary small" data-ah-server="${esc(c.server)}" data-ah-uuid="${esc(c.uuid)}" data-ah-slug="${esc(c.slug)}" onclick="ahCreateEventFromBtn(this)">+ Créer</button>`}</td>
      </tr>`;
    }catch(e){return `<tr><td colspan="6" class="muted">Erreur ligne : ${esc(e.message)}</td></tr>`}
  });
  out.innerHTML=`<p class="note">${ahChampsCache.length} championnats/opens détectés. Les championnats de type « test » et doublons ont été filtrés. Clique sur « Créer » pour ajouter un événement dans le portail avec son barème.</p>${table(['','Nom','Progression','Manches','Barème (places)',''],rows)}`;
  }catch(e){out.innerHTML='<p class="note" style="color:#9c3021">✗ '+esc(e.message)+'<br><pre style="font-size:11px;overflow:auto">'+esc(e.stack||'')+'</pre></p>'}
}
async function ahCreateEventFromBtn(btn){
  if(btn.disabled)return;
  const server=btn.dataset.ahServer, uuid=btn.dataset.ahUuid, slug=btn.dataset.ahSlug;
  const oldText=btn.textContent;
  btn.disabled=true;btn.textContent='⏳ Création…';
  try{
    // Vérifie d'abord que le backend répond (sinon ça va rester bloqué en erreur silencieuse)
    const h=await authFetch('/api/events',{cache:'no-store'}).catch(()=>null);
    if(!h||!h.ok||!/json/i.test(h.headers.get('content-type')||'')){
      alert("❌ Le backend n'est pas joignable (API introuvable).\n\nLe frontend est actuellement servi en mode statique (GitHub Pages ou preview) sans proxy API. Pour créer des événements via AH, il faut déployer le serveur Node (app.js) sur Render avec le backend, ou utiliser le serveur local.\n\nLes autres pages (classements, résultats, GLOBAL) restent consultables normalement.");
      return;
    }
    if(!adminAuth||!adminToken){
      alert("Tu dois être connecté en tant qu'administrateur pour créer un événement.");
      return;
    }
    await ahCreateEvent(server,uuid,slug);
  }catch(e){
    alert('Erreur : '+e.message);
  }finally{
    btn.disabled=false;btn.textContent=oldText;
  }
}
async function ahCreateEvent(server,uuid,slug){
  try{
    // 1. Créer l'event via le backend en récupérant le barème depuis le cache
    const c=ahChampsCache.find(x=>x.uuid===uuid);if(!c)return;
    const cfg={
      pointsScale:c.pointsScale,
      polePoints:c.polePoints,
      bestLapPoints:c.bestLapPoints,
      mostLapsLed:c.mostLapsLedPoints,
      doubleLongRaces:false,
      longRaceMinutes:60,
      minPercentDistance:(c.minDistancePct/100)||0.75,
      jokerCount:c.ignoreWorst>0?c.numEvents-c.ignoreWorst:c.numEvents,
      jokerEnabled:(c.ignoreWorst>0?c.numEvents-c.ignoreWorst:c.numEvents)>0,
      globalCoef:eventKindMeta(c.kind||'championship').coef,
      secondRaceMultiplier:c.secondRaceMultiplier||1
    };
    // Normalise le slug généré par AH (caractères non autorisés)
    const safeSlug=String(c.slug||'').toLowerCase()
      .replace(/[^a-z0-9]+/g,'-')
      .replace(/^-+|-+$/g,'')
      .slice(0,60);
    if(!/^[a-z0-9][a-z0-9-]{1,60}$/.test(safeSlug)){
      throw new Error('Slug généré invalide ("'+c.slug+'"). Renomme le championnat sur AH puis rescane.');
    }
    markEventSlugDeleted(safeSlug,false);
    const r=await apiPost('/api/events',{slug:safeSlug,name:c.name,kind:c.kind,pointsConfig:cfg,data:{ahServer:c.server,ahUuid:c.uuid}});
    let j={};
    try{j=await r.json()}catch(e){
      const text=await r.text().catch(()=>'');
      throw new Error('Réponse inattendue du serveur (HTTP '+r.status+')'+(text?' : '+text.slice(0,200):''));
    }
    if(!r.ok)throw new Error(j.error||'Erreur HTTP '+r.status+' lors de la création.');
    // Sauvegarder le lien AH aussi en local
    try{localStorage.setItem('gdsp_ah_map',JSON.stringify(Object.assign({},JSON.parse(localStorage.getItem('gdsp_ah_map')||'{}'),{[safeSlug]:{server:c.server,uuid:c.uuid}})))}catch(e){}
    // Recharger events
    const lr=await apiGet('/api/events');
    let lj={};try{lj=await lr.json()}catch(e){}
    if(Array.isArray(lj.events))events=filterEventsList(lj.events);
    alert('✅ Événement créé : '+c.name+' (slug: '+safeSlug+').\n\nTu peux maintenant le sélectionner dans le menu et y importer ses résultats.');
    await switchEvent(safeSlug);
    render();
  }catch(e){alert('❌ Erreur création événement : '+e.message)}
}

// La sélection est explicite : deux événements peuvent avoir des noms proches.
let ahLinkChoices=null;
async function ahLinkScan(){
  const slug=currentSlug;
  const out=document.getElementById('ah-link-result');
  if(!slug||!adminAuth||!adminToken){if(out)out.textContent='Sélectionne un événement et connecte-toi comme administrateur.';return;}
  ahLinkChoices=null;
  if(out)out.textContent='Recherche des événements AssettoHosting…';
  try{
    const r=await apiGet('/api/ah-championships');
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
    if(!Array.isArray(j.items))throw new Error('Liste AssettoHosting invalide.');
    if(currentSlug!==slug)return;
    const target=document.getElementById('ah-link-result');if(!target)return;
    const choices=j.items.filter(c=>c&&typeof c.name==='string'&&typeof c.server==='string'&&typeof c.uuid==='string');
    ahLinkChoices={slug,items:choices};
    const warning=Array.isArray(j.errors)&&j.errors.length?'<p class="note">⚠ Certains serveurs n’ont pas répondu : la liste peut être incomplète.</p>':'';
    if(!choices.length){target.innerHTML=warning+'<p class="note">Aucun événement disponible. Réessaie plus tard ou importe les JSON manuellement.</p>';return;}
    target.innerHTML=warning+'<p class="note">Vérifie le nom et le serveur avant de confirmer. Cela ne nettoie pas les sessions déjà présentes.</p>'+
      '<label>Événement AssettoHosting <select id="ah-link-choice"><option value="">— Sélectionner —</option>'+choices.map((c,i)=>`<option value="${i}">${esc(c.name)}${c.inactive?' · inactif':''} · ${esc(c.server)} · ${esc(c.uuid)}</option>`).join('')+'</select></label> <button class="btn secondary" onclick="ahLinkSave()">Lier à cet événement GDSP</button>';
  }catch(e){if(currentSlug===slug){const target=document.getElementById('ah-link-result');if(target)target.innerHTML=`<p class="note" style="color:#9c3021">Erreur : ${esc(e.message)}</p>`;}}
}
async function ahLinkSave(){
  const select=document.getElementById('ah-link-choice');
  const value=select&&select.value;
  const list=ahLinkChoices;
  if(!adminAuth||!adminToken||!list||currentSlug!==list.slug||!/^\d+$/.test(value||'')){alert('Sélectionne un événement AssettoHosting pour l’événement courant.');return;}
  const c=list.items[Number(value)];if(!c)return;
  const slug=list.slug, name=eventContext&&eventContext.name||slug;
  if(!confirm(`Lier « ${name} » à « ${c.name} » sur ${c.server} ?\n\nVérifie cette correspondance. Aucun résultat ne sera importé ni supprimé maintenant.`))return;
  try{
    const r=await apiPost('/api/events/'+encodeURIComponent(slug)+'/ah-link',{server:c.server,uuid:c.uuid});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
    // Ne pas modifier le contexte d'un autre événement si l'utilisateur a navigué.
    if(currentSlug===slug&&eventContext){
      ahConfig={server:c.server,uuid:c.uuid};
      eventContext.data=Object.assign({},eventContext.data,{ahServer:c.server,ahUuid:c.uuid});
      render();
      const target=document.getElementById('ah-link-result');
      if(target)target.innerHTML=`<p class="note">✓ Liaison enregistrée avec ${esc(c.name)}. Aucun import n’a été lancé ; les anciennes sessions restent inchangées.</p>`;
    }
    try{const map=JSON.parse(localStorage.getItem('gdsp_ah_map')||'{}');map[slug]={server:c.server,uuid:c.uuid};localStorage.setItem('gdsp_ah_map',JSON.stringify(map));}catch(_){}
    ahLinkChoices=null;
  }catch(e){alert('Échec de la liaison : '+e.message);}
}

async function ahImport(){
  const out=document.getElementById('ah-result');
  if(out){out.innerHTML='<p class="note">Scan des serveurs AssettoHosting en cours…</p>'}
  try{
    // Ne jamais importer un scan global dans un événement : il mélange les
    // résultats de championnats et opens différents, même après confirmation.
    if(!currentSlug||!ahConfig||!ahConfig.server||!ahConfig.uuid){
      if(out)out.innerHTML='<p class="note" style="color:#9c3021">Import automatique indisponible : cet événement n’est pas lié à un championnat AssettoHosting. Pour éviter de mélanger les événements, importe uniquement ses fichiers JSON manuellement. Ne supprime pas cet événement pour le recréer.</p>';
      return;
    }
    const endpoint=`/api/ah-championship-sessions?server=${encodeURIComponent(ahConfig.server)}&uuid=${encodeURIComponent(ahConfig.uuid)}&refresh=1`;
    const r=await apiGet(endpoint);
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
    let items=(j.items||[]).map(x=>({...x,_type:x.sessionType||x.rawType||x.type}));
    // Filtres:
    // 1) Enlever PRACTICE
    items=items.filter(x=>x._type!=='PRACTICE');
    // 2) Enlever celles qui contiennent "test" en mot entier dans le nom/serveur/url (insensible à la casse)
    const isTest=x=>/\btest\b/i.test((x.eventName||'')+' '+(x.sessionName||'')+' '+(x.filename||'')+' '+(x.server||''));
    items=items.filter(x=>!isTest(x));
    // 3) Identifier les nouvelles sessions et celles déjà importées (à actualiser pour collisions & meilleurs temps)
    const existing=new Set(sessions.filter(s=>s&&s.date).map(s=>sessionSlotKey(s.date,s.type)).filter(Boolean));
    const validItems=items.filter(x=>x.date&&isFinite(new Date(x.date)));
    const newItems=validItems.filter(x=>!existing.has(sessionSlotKey(x.date,x._type)));
    const alreadyItems=validItems.filter(x=>existing.has(sessionSlotKey(x.date,x._type)));
    const evLabel=esc(j.championship||'');
    const missingCount=Array.isArray(j.diagnostics?.missing)?j.diagnostics.missing.length:0;
    if(ahConfig && out){
      if(items.length===0){
        out.innerHTML=`<p class="note">Événement lié à <b>${evLabel}</b> (${j.events||0} manches côté AH), mais <b>aucune session récupérable automatiquement</b> dans l’export. Les résultats absents ou non identifiables doivent être importés manuellement si tu possèdes leurs fichiers JSON.</p>`;
        return;
      }
      out.innerHTML=`<p class="note">Événement lié à <b>${evLabel}</b> (${j.events||0} manches côté AH, ${items.length} sessions récupérables depuis l'archive AH). ${newItems.length} nouvelle(s), ${alreadyItems.length} déjà importée(s) (actualisation collisions &amp; meilleurs temps). ${missingCount?missingCount+' session(s) sans résultat identifiable ignorée(s) : import JSON manuel si disponible.':''}</p>`;
    }
    if(!validItems.length){
      const msg=`✅ Aucune session QUALIFY/RACE récupérable depuis AssettoHosting (PRACTICE ignorées).`;
      if(out)out.innerHTML=(ahConfig?out.innerHTML:'')+`<p class="note">${msg}</p>`;
      return;
    }
    if(out)out.innerHTML+=(ahConfig?'':`<p class="note">Récupération et actualisation de ${validItems.length} session(s) en cours (${newItems.length} nouvelle(s), ${alreadyItems.length} déjà importée(s))…</p>`);
    let added=0,updated=0,err=0,details=[];
    for(const it of validItems){
      try{
        let fr,txt,fname=it.filename||(it.rawType+'_'+(it.date||'').slice(0,10));
        if(it.source==='export'){
          const qs=new URLSearchParams({server:it.server,uuid:ahConfig.uuid,eventId:it.eventId,rawType:it.rawType,refresh:'1'}).toString();
          fr=await apiGet('/api/ah-championship-session-json?'+qs);
        }else{
          fr=await apiGet('/api/ah-fetch?refresh=1&url='+encodeURIComponent(it.url));
        }
        if(!fr.ok)throw new Error('HTTP '+fr.status);
        txt=await fr.text();
        const meta={};
        if(importSessionJson(txt,fname,{silent:true,outMeta:meta})){
          const statsTxt=`${meta.positionedEvents||0}/${meta.eventsCount||0} collision(s) positionnée(s), ${meta.sectorsLapsCount||0} tour(s) avec secteurs, ${meta.bestLapsCount||0} meilleur(s) temps`;
          if(meta.updated){updated++;details.push(`↻ ${it._type} ${it.track||''} ${it.eventName?'('+it.eventName+') ':''}— actualisée (${statsTxt})`)}
          else{added++;details.push(`+ ${it._type} ${it.track||''} ${it.eventName?'('+it.eventName+') ':''}— ${statsTxt}`)}
        }
        else{err++;details.push(`✗ erreur parsing ${fname}`)}
      }catch(e){err++;details.push(`✗ ${it._type} ${it.eventName||''}: ${e.message}`)}
    }
    const backfill=await backfillCircuitWorldProjection();
    let saveNote='';
    if(added>0||updated>0||backfill.refreshed>0){
      saveState({remote:false});
      if(adminToken){
        try{await saveRemote();saveNote=' Sauvegarde serveur confirmée.';}
        catch(e){saveNote=` <span style="color:#9c3021">⚠ Échec sauvegarde serveur : ${esc(e.message)}</span>`;}
      }
    }
    render();
    const projNote=backfill.refreshed?`<p class="note">🧭 ${backfill.refreshed} fiche(s) circuit recalibrée(s) pour le placement GPS des collisions.</p>`:''
      +(backfill.missing?`<p class="note" style="color:#8a5a14">⚠ ${backfill.missing} fiche(s) circuit sans repère GPS (<code>worldProjection</code>) : actualise la fiche circuit depuis un serveur local ou Google Drive pour afficher les collisions sur le tracé.</p>`:'');
    const resultOut=document.getElementById('ah-result');
    if(resultOut)resultOut.innerHTML+=`<p class="note"><b>Import terminé :</b> ${added} nouvelle(s), ${updated} actualisée(s) (collisions &amp; meilleurs temps), ${err} erreur(s).${saveNote}</p>${missingCount?`<p class="note">⚠ ${missingCount} session(s) sans résultat identifiable ignorée(s) : import JSON manuel si disponible.</p>`:''}${projNote}<ul class="note" style="font-family:monospace;font-size:11px">${details.map(d=>'<li>'+esc(d)+'</li>').join('')}</ul>`;
  }catch(e){if(out)out.innerHTML=`<p class="note" style="color:#9c3021">✗ Erreur : ${esc(e.message)}</p>`}
}

// Collecte toutes les manches RACE de tous les événements chargés, groupées par date.
function collectAllRaces(includeAll=false){
  const out=[];
  for(const ev of events.map(sportingEvent)){
    if(!includeAll&&!(eventGlobalWeight(ev)>0))continue;
    const d=ev.data||{};
    const evSessions=Array.isArray(d.sessions)?d.sessions:[];
    const evPenMap=d.penMap||{};
    const evRounds=groupSessionsByDate(evSessions);
    evRounds.forEach((rd,rIdx)=>{
      out.push({
        date:rd.date,
        sessions:rd.sessions,
        roundIndex:rIdx,
        penMap:evPenMap,
        track:track(rd.sessions[0]&&rd.sessions[0].track),
        eventName:ev.name,
        eventKind:ev.kind,
        eventSlug:ev.slug
      });
    });
  }
  out.sort((a,b)=>a.date.localeCompare(b.date));
  out.forEach((r,i)=>r.number=i+1);
  return out;
}

// Repères descriptifs : même fenêtre et mêmes résultats corrigés que le Global.
// Les jokers sont inclus : ils restent des courses réellement disputées.
function globalProfileRaceFacts(id){
  const facts=new Map();
  for(const ev of events.map(sportingEvent)){
    if(!(eventGlobalWeight(ev)>0))continue;
    const data=ev.data||{},pm=data.penMap||{},minPct=ev.points_config?.minPercentDistance??0.75;
    for(const [ri,rd] of groupSessionsByDate(Array.isArray(data.sessions)?data.sessions:[]).entries()){
      rd.sessions.forEach((session,si)=>{
        if(session.type!=='RACE')return;
        const participants=sortSessionForPerf(session,ri,si,pm,minPct).filter(x=>!x.comDNS&&((x.laps||0)>0||(session.laps||[]).some(l=>l.id===x.id)));
        const index=participants.findIndex(x=>x.id===id);if(index<0)return;
        const result=participants[index];
        const finished=!(result._dq||result.comDQ||result.comDNF||result.disqualified);
        const key=`${ev.slug}:${session.date}:${session.track}:${session.type}`;
        facts.set(key,{position:index+1,grid:result.grid,finished});
      });
    }
  }
  return facts;
}
function summarizeGlobalProfileRaces(window,facts){
  let top5=0,gridKnown=0,gained=0,streak=0,bestStreak=0,auto=0,cleanAuto=0;
  for(const race of window){
    const fact=facts.get(race.key);
    const isTop=!!(fact&&fact.finished&&fact.position<=5);
    if(isTop){top5++;streak++;bestStreak=Math.max(bestStreak,streak);}else streak=0;
    if(fact&&fact.finished&&Number.isInteger(fact.grid)&&fact.grid>0){gridKnown++;if(fact.position<fact.grid)gained++;}
    const c=race.conduct||{};
    if(c.auto){auto++;if(!c.cuts&&!c.incidents)cleanAuto++;}
  }
  return {count:window.length,top5,gridKnown,gained,bestStreak,auto,cleanAuto};
}
function globalProfileRaceStatsHtml(r,id){
  const s=summarizeGlobalProfileRaces(r.window,globalProfileRaceFacts(id));
  const pct=(n,d)=>d?`${Math.round(100*n/d)} %`:'—';
  const tip=(text)=>gdspTip(text,'gdsp-tip-left');
  return `<div class="global-race-reperes"><div class="global-race-reperes-head"><div><div class="eyebrow">En complément</div><h3>Repères en course</h3></div><span>${s.count} dernières courses admissibles</span></div>
    <div class="global-race-reperes-grid">
      <div><b>Arrivées top 5 ${tip('Courses de la fenêtre terminées dans les cinq premiers après décisions sportives ; abandons et disqualifications exclus.')}</b><strong>${s.top5} <small>/ ${s.count} courses</small></strong><small>${pct(s.top5,s.count)} des courses</small></div>
      <div><b>Places gagnées ${tip('Courses terminées où la position d’arrivée est meilleure que la grille ; seules les grilles connues et arrivées exploitables sont retenues.')}</b><strong>${s.gained} <small>/ ${s.gridKnown} courses</small></strong><small>sur grille connue · ${pct(s.gained,s.gridKnown)}</small></div>
      <div><b>Meilleure série top 5 ${tip('Plus grand nombre de courses consécutives terminées dans le top 5 au sein de la fenêtre.')}</b><strong>${s.bestStreak} <small>courses</small></strong><small>consécutives dans la fenêtre</small></div>
      <div><b>Analyses Commission ${tip('Courses de la fenêtre dont la propreté a été qualifiée par la Commission. Les autres courses ne sont pas nécessairement examinées.')}</b><strong>${r.conductReviewed} <small>/ ${s.count} courses</small></strong><small>${s.auto} détection(s) auto · ${r.conductPending} à qualifier</small></div>
    </div><div class="global-race-clean"><div class="eyebrow">Détection automatique uniquement</div><div class="global-race-clean-head"><b>Courses sans incident détecté ${tip('Parmi les courses traitées automatiquement : aucune coupe ni collision détectée. Cela ne prouve pas l’absence de faute. Hors examens Commission et décisions à qualifier.')}</b><strong>${s.cleanAuto} <small>/ ${s.auto}</small></strong></div><div class="bar"><i style="width:${s.auto?100*s.cleanAuto/s.auto:0}%"></i></div><p>${pct(s.cleanAuto,s.auto)} des courses analysées automatiquement · hors examens Commission et décisions à qualifier.</p></div>
    <p class="global-race-note">Ces repères sont descriptifs : ils ne modifient ni les quatre jauges ni le score Global. Les dénominateurs indiquent les données disponibles.</p></div>`;
}

function globalProfileHighlights(id){
  return GDSPGlobalRating.profileHighlights(events.map(sportingEvent),id,{groupSessionsByDate,sortSessionForPerf,eventGlobalWeight,hidden:globalHidden});
}
function globalProfileHighlightsHtml(id,ratings){
  const data=globalProfileHighlights(id),ranked=new Set(ratings.map(x=>x.id));
  const achievement=(label,item)=>`<div><b>${label}</b><span>${item?`${date(item.date)} · ${esc(item.label)}${item.position?' · P'+item.position:''}`:'Pas encore enregistrée'}</span></div>`;
  const usage=(label,stats)=>`<div><b>${label} · ${stats.total} ${stats.total>1?'différents':'différent'}</b><span>${stats.top.length?stats.top.map((item,i)=>`${i+1}. ${esc(item.name)} · ${item.count} course(s)${item.inferred?` (dont ${item.inferred} déduite(s) des engagés)`:''}`).join('<br>'):'Aucune donnée disponible'}${stats.unknown?`<br>${stats.unknown} course(s) sans identification`: ''}${stats.inferred?`<br>Voitures déduites de la liste des engagés, non confirmées par les résultats.`:''}</span></div>`;
  const rivals=data.rivals.filter(x=>x.close>0).slice(0,5).map(x=>`<div class="global-rival"><div>${ranked.has(x.id)?`<button class="pilot-directory-link" data-pid="${esc(x.id)}" onclick="globalDriverId=this.dataset.pid;go('gpilote')">${esc(x.name)}</button>`:`<b>${esc(x.name)}</b>`}<small>${x.close} arrivée(s) à 2 places ou moins · ${x.common} course(s) terminée(s) ensemble</small></div><span><b>${x.ahead}</b> devant · <b>${x.behind}</b> derrière${x.ties?' · '+x.ties+' ex æquo':''}</span></div>`).join('');
  return `<div class="section-head"><div><div class="eyebrow">Toutes compétitions admissibles</div><h2>Palmarès &amp; rivaux</h2></div></div><div class="global-highlights-grid"><section class="panel"><div class="eyebrow">Courses enregistrées</div><h3>Palmarès personnel</h3><div class="global-achievements">${achievement('Première victoire enregistrée',data.firstWin)}${achievement('Premier podium enregistré',data.firstPodium)}${usage('Voitures les plus utilisées',data.cars)}${usage('Circuits les plus fréquentés',data.tracks)}<div><b>Meilleure série podiums</b><span>${data.bestPodium} course(s) consécutive(s)</span></div><div><b>Meilleure série top 5</b><span>${data.bestTop} course(s) consécutive(s)</span></div></div></section><section class="panel"><div class="eyebrow">Face-à-face</div><h3>Arrivées les plus proches</h3><p class="note">Courses terminées par les deux pilotes après décisions Commission. Classés selon le nombre d’arrivées à 2 places ou moins ; cela ne confirme pas une bataille en piste.</p>${rivals||'<p class="note">Pas encore d’arrivée à 2 places ou moins avec un autre pilote.</p>'}</section></div><p class="note">Courses Global admissibles enregistrées, toutes périodes ; les départs avec abandon ou disqualification comptent pour les voitures et circuits. Un abandon ou une disqualification interrompt la série. Ces repères ne modifient pas le classement.</p>`;
}

// Fiche pilote GLOBALE (tous championnats/opens confondus)
function globalDriverProfile(){
  const id=globalDriverId;
  const ratings=globalPerformanceRatings();
  const r=ratings.find(x=>x.id===id);
  const allRounds=collectAllRaces(!r);
  const races=[];
  for(const rd of allRounds){
    rd.sessions.forEach((s,sIdx)=>{
      if(!s||s.type!=='RACE')return;
      const sorted=sortSessionForPerf(s,rd.roundIndex,sIdx,rd.penMap);
      const idx=sorted.findIndex(x=>x.id===id);if(idx<0)return;
      const res=sorted[idx];
      const name=(res.name||'').trim().toLowerCase();
      const collisions=(s.events||[]).filter(e=>[e.a,e.b].some(v=>String(v||'').trim().toLowerCase()===name)).length;
      const laps=(s.laps||[]).filter(l=>l.id===id&&Number.isFinite(l.time)&&l.time>0&&l.time<600000);
      races.push({round:rd,session:s,result:res,position:idx+1,
        delta:(typeof res.grid==='number'&&res.grid>0)?res.grid-(idx+1):null,collisions,laps,eventName:rd.eventName});
    });
  }
  if(!r||!races.length){
    const pilot=directoryDrivers().find(x=>String(x.id)===String(id));
    if(!pilot)return `${head('global','Profil pilote','')}<div class="panel">Pilote introuvable.</div>`;
    const entries=[];
    for(const ev of events.map(sportingEvent))for(const session of (ev.data?.sessions||[])){
      const result=(session.results||[]).find(x=>String(x.id)===String(id));
      if(result)entries.push(`<tr><td>${date(session.date)}</td><td>${esc(ev.name||'')}</td><td>${esc(track(session.track))}</td><td>${session.type==='RACE'?'Course':session.type==='QUALIFY'?'Qualification':esc(session.type||'Session')}</td><td>${fmt(result.best)}</td></tr>`);
    }
    return `${head('global',esc(pilot.name),'Fiche pilote')}<button class="btn secondary" onclick="go('annuaire')">← Tous les pilotes</button><div class="panel"><h2>Participations</h2><p class="note">Pas encore classé au classement pilotes.</p>${table(['Date','Événement','Circuit','Session','Meilleur tour'],entries)}</div>`;
  }
  const validD=races.filter(x=>x.delta!==null);
  const avgDelta=validD.length?validD.reduce((n,x)=>n+x.delta,0)/validD.length:null;
  const avgColl=races.length?races.reduce((n,x)=>n+x.collisions,0)/races.length:null;
  const avgPos=races.length?races.reduce((n,x)=>n+x.position,0)/races.length:null;
  const positives=[],weaknesses=[];
  if(avgPos!==null&&avgPos<=5)positives.push(`Position moyenne dans le top ${Math.ceil(avgPos)} sur ${races.length} courses tous championnats confondus.`);
  if(avgDelta!==null&&avgDelta>1)positives.push(`Progression moyenne de ${signed(avgDelta.toFixed(1))} place(s) entre le départ et l'arrivée.`);
  else if(avgDelta!==null&&avgDelta<-1)weaknesses.push(`Recul moyen de ${Math.abs(avgDelta).toFixed(1)} place(s) entre le départ et l'arrivée.`);
  if(avgColl<1)positives.push("Moins d'un incident de collision enregistré par course en moyenne.");
  else if(avgColl>=3)weaknesses.push("Plusieurs incidents de collision par course en moyenne.");
  if(r.details.progression>=60)positives.push("Tendance à la progression dans le temps.");
  else if(r.details.progression<=40)weaknesses.push("Tendance à la régression récente.");
  if(r.details.proprete>=65&&r.conductReviewed===r.windowCount)positives.push("Propreté évaluée par la commission sur toute la fenêtre récente.");
  if(r.details.regularite>=65)positives.push("Régularité de rythme solide (faible écart moyen au meilleur tour).");
  if(r.details.vitesse>=65)positives.push("Vitesse au tour parmi les plus rapides du plateau.");
  if(r.details.regularite<=40)weaknesses.push("Rythme irrégulier entre les tours.");
  if(!positives.length)positives.push("En cours d'évaluation.");
  if(!weaknesses.length)weaknesses.push("Continue sur cette lancée.");
  const lbl={regularite:'Rythme',proprete:'Propreté',vitesse:'Vitesse au tour',resultats:'Résultats'};
  const gTips={regularite:PROFILE_TIPS.regulariteGlobal,proprete:PROFILE_TIPS.propreteGlobal,vitesse:PROFILE_TIPS.vitesse,resultats:PROFILE_TIPS.resultats,progression:PROFILE_TIPS.progression};
  const medians=GDSPGlobalRating.profileMedians(ratings);
  const bars=Object.keys(lbl).map(k=>{const v=r.details[k],m=medians[k],known=Number.isFinite(m.value);return `<div style="margin:10px 0"><div style="display:flex;justify-content:space-between;align-items:center;font-size:13px"><span><b>${lbl[k]||k}</b>${gTips[k]?gdspTip(gTips[k],'gdsp-tip-left'):''}</span><span>${v.toFixed(0)} / 100</span></div><div class="bar global-median-bar" style="margin-top:6px"><i style="width:${v.toFixed(1)}%"></i>${known?`<span class="global-median-marker" style="left:${Math.max(0,Math.min(100,m.value))}%" aria-hidden="true"></span>`:''}</div><div class="global-median-label">${known?`Médiane du peloton : ${m.value.toFixed(0)} / 100 · ${m.count} pilotes`:'Médiane indisponible · moins de 2 pilotes'}</div></div>`;}).join('');
  const rythmeHtml=buildRythmeCard(id,allRounds,{showEvent:true});
  const raceRows=races.slice().sort((a,b)=>newestFirst(a.session.date,b.session.date)).map(x=>{
    const consMs=raceConsistencyMs(x.laps);
    return `<tr><td>${date(x.session.date)}</td><td>${esc(x.eventName)}</td><td>${esc(track(x.session.track))}</td><td>${x.result.grid??'—'}</td><td class="pos">${x.position}</td><td>${x.delta===null?'—':(x.delta>0?'+':'')+x.delta.toFixed(1)}</td><td>${x.collisions}</td><td>${fmt(x.result.best)}</td><td>${consMs!=null?'+'+(consMs/1000).toFixed(2)+' s':'—'}</td></tr>`;
  }).join('');
  const levelLabels={1:'Élite',2:'Confirmé',3:'Intermédiaire',4:'Débutant'};
  const initials=r.name.trim().split(/\s+/).map(x=>x[0]).slice(0,2).join('').toUpperCase();
  const bestPos=Math.min(...races.map(x=>x.position));
  const wins=races.filter(x=>x.position===1).length;
  const podiums=races.filter(x=>x.position<=3).length;
  const kpi=(label,value,sub,cls='')=>`<div class="drv-kpi ${cls}"><span class="label">${label}</span><strong>${value}</strong><span class="drv-kpi-sub">${sub}</span></div>`;
  const portrait=(items,positive)=>`<div class="panel drv-portrait-card ${positive?'drv-portrait-pos':'drv-portrait-axe'}"><div class="drv-portrait-head"><span class="drv-portrait-ico ${positive?'pos':'axe'}">${positive?'✓':'↗'}</span><div><div class="eyebrow">${positive?'Points forts':'Axes de progression'}</div><h3>${positive?'Ce qui fonctionne en piste':'Points de vigilance'}</h3></div></div><ul class="drv-portrait-list">${items.map(x=>'<li>'+esc(x)+'</li>').join('')}</ul></div>`;
  return `<div class="drv-topbar"><button class="btn secondary" onclick="go('global')">← Retour au classement pilotes</button><div class="drv-quick-switch"><span class="label">Fiche pilote Global</span><select aria-label="Choisir un pilote Global" onchange="globalDriverId=this.value;render()">${ratings.map(x=>`<option value="${esc(x.id)}" ${x.id===id?'selected':''}>${esc(x.name)}</option>`).join('')}</select></div></div>
    <div class="drv-hero"><div class="drv-hero-id"><div class="drv-hero-eyebrow">GLOBAL GDSP · TOUS ÉVÉNEMENTS</div><div class="drv-id-main"><div class="drv-roundel drv-roundel-txt">${esc(initials)}</div><div><h1>${driverFlag(id)}${esc(r.name)}</h1><div class="drv-team-line">${[driverNationality(id)?countryLabel(driverNationality(id)):'','Profil inter-événements · Classement pilotes'].filter(Boolean).join(' · ')}</div></div></div><div class="drv-hero-stamps"><span class="drv-global-stamp"><strong>${races.length}</strong><span>courses<br>enregistrées</span></span><span class="drv-global-stamp"><strong>${esc(levelLabels[r.level]||'')}</strong><span class="drv-global-stamp-score">${r.score.toFixed(0)} / 100</span></span></div></div>
    <div class="drv-hero-car drv-global-level"><div class="drv-car-head"><span class="label">Niveau GLOBAL ${gdspTip(PROFILE_TIPS.niveauGlobal,'gdsp-tip-left')}</span><span class="drv-car-num">${esc(levelLabels[r.level]||'')}</span></div><div class="drv-car-stage">${levelBadge(r.level,180)}</div><div class="drv-car-foot"><span>Score <b>${r.score.toFixed(0)} / 100</b></span><span>Arrivée moy. ${gdspTip(PROFILE_TIPS.avgPos,'gdsp-tip-right')} <b>P${avgPos.toFixed(1)}</b></span></div></div></div>
    <div class="drv-kpis drv-kpis-global">${kpi('Courses '+gdspTip(PROFILE_TIPS.courses,'gdsp-tip-left'),races.length,'Tous événements confondus')}${kpi('Meilleur '+gdspTip(PROFILE_TIPS.bestPos),'P'+bestPos,`${wins} victoire(s) · ${podiums} podium(s)`,'kpi-gold')}${kpi('Pos. moy. '+gdspTip(PROFILE_TIPS.avgPos),'P'+avgPos.toFixed(1),'Position moyenne en course')}${kpi('Δ départ '+gdspTip(PROFILE_TIPS.delta),signed(avgDelta!==null?avgDelta.toFixed(1):null),'Grille départ − position d’arrivée','kpi-green')}${kpi('Coll./course '+gdspTip(PROFILE_TIPS.collisions,'gdsp-tip-right'),avgColl.toFixed(1),'Contacts serveur enregistrés','kpi-red')}</div>
    ${globalProfileHighlightsHtml(id,ratings)}
    <div class="section-head"><div><div class="eyebrow">Évaluation GLOBALE</div><h2>Profil de performance &amp; rythme</h2></div></div>
    <div class="drv-perf-grid"><div class="panel"><div class="eyebrow">Quatre critères · un niveau</div><h2>Niveau et profil</h2>${bars}<p class="global-median-note">Trait vertical : médiane des pilotes classés Global, pilote affiché et profils provisoires inclus. La moitié des valeurs se situe à ce niveau ou en dessous, et l’autre à ce niveau ou au-dessus. Les axes sans données utilisent la valeur neutre 50. Aucun effet sur le score.</p>${globalProfileRaceStatsHtml(r,id)}</div>${rythmeHtml}</div>
    <section class="panel global-trend">${GDSPGlobalRating.profileTrendMarkup(GDSPGlobalRating.profileTrend(id,globalPerformanceRecords,{minRaces:GLOBAL_MIN_RACES,hidden:globalHidden}))}</section>
    <div class="section-head"><div><div class="eyebrow">Analyse</div><h2>Portrait inter-événements</h2></div></div>
    <div class="drv-portrait-grid">${portrait(positives,true)}${portrait(weaknesses,false)}</div>
    <div class="section-head"><div><div class="eyebrow">Carnet de route</div><h2>Historique toutes compétitions</h2></div><span class="muted">${races.length} départ(s)</span></div>
    <div class="panel driver-hist-wrap">${table(['Date','Événement','Circuit','Grille','Arr.',`Δ ${gdspTip(PROFILE_TIPS.delta)}`,`Coll. ${gdspTip(PROFILE_TIPS.collisions)}`,'Meilleur',`Δ rythme ${gdspTip(PROFILE_TIPS.sigma,'gdsp-tip-right')}`],raceRows)}</div>${globalRatingAudit(r)}${trueSkillPilotHtml(id)}`;
}

// ---------- INDICATION DES TABLEAUX DÉFILANTS SUR MOBILE ----------
const MOBILE_TABLE_SCROLL_LABEL='Tableau défilant horizontalement. Faites glisser pour consulter toutes les colonnes.';
// Huit lignes réelles, même si leurs libellés occupent plusieurs lignes ou que
// la fenêtre change de largeur. Les lignes suivantes restent dans le tableau.
function updateRythmeScrollHeights(){
  if(!document.querySelectorAll)return;
  for(const wrap of document.querySelectorAll('#app .rythme-table-scroll')){
    const eighth=wrap.querySelector('tbody tr:nth-child(8)');
    if(!eighth||!wrap.getBoundingClientRect||!eighth.getBoundingClientRect)continue;
    const height=eighth.getBoundingClientRect().bottom-wrap.getBoundingClientRect().top+(wrap.scrollTop||0);
    if(Number.isFinite(height)&&height>0)wrap.style.setProperty('--rythme-scroll-height',Math.ceil(height+1)+'px');
  }
}
function updateTableScrollHints(){
  if(!document.querySelectorAll)return;
  updateRythmeScrollHeights();
  const isNarrow=typeof window.matchMedia==='function'
    ?window.matchMedia('(max-width: 800px)').matches
    :Number(window.innerWidth)<=800;
  for(const wrap of document.querySelectorAll('#app .table-wrap')){
    if(!wrap.classList||typeof wrap.setAttribute!=='function'||typeof wrap.getAttribute!=='function')continue;
    const overflowing=isNarrow&&Number(wrap.scrollWidth)>Number(wrap.clientWidth)+1;
    wrap.classList.toggle('has-overflow',overflowing);
    const enhanced=wrap.getAttribute('data-gdsp-scroll-enhanced')==='true';
    if(overflowing){
      wrap.setAttribute('data-gdsp-scroll-enhanced','true');
      wrap.setAttribute('role','region');
      wrap.setAttribute('aria-label',MOBILE_TABLE_SCROLL_LABEL);
      wrap.setAttribute('tabindex','0');
    }else if(enhanced){
      wrap.removeAttribute('data-gdsp-scroll-enhanced');
      if(wrap.getAttribute('role')==='region')wrap.removeAttribute('role');
      if(wrap.getAttribute('aria-label')===MOBILE_TABLE_SCROLL_LABEL)wrap.removeAttribute('aria-label');
      if(wrap.getAttribute('tabindex')==='0')wrap.removeAttribute('tabindex');
    }
  }
}
let tableScrollHintFrame=null;
function scheduleTableScrollHints(){
  if(typeof window.requestAnimationFrame==='function'){
    if(tableScrollHintFrame!==null)return;
    tableScrollHintFrame=window.requestAnimationFrame(()=>{tableScrollHintFrame=null;updateTableScrollHints()});
  }else setTimeout(updateTableScrollHints,0);
}
if(typeof window.addEventListener==='function')window.addEventListener('resize',scheduleTableScrollHints,{passive:true});

// ---------- RENDER ----------
function eventSubTabUrl(tab){return navUrl({page:tab,slug:(eventContext&&eventContext.slug)||currentSlug||''});}
function render(){
  renderView();
  navSync();
}
function renderView(){
  refreshEventLayout();
  // Keep landing metadata consistent after in-app navigation as well as direct loads.
  if(document.querySelector&&window.location){
    const isLanding=isEventPage(page)&&eventContext;
    const title=isLanding?eventContext.name+' | GDSP Assetto Corsa':'GDSP — Open et championnat Assetto Corsa historique & vintage';
    if(isLanding||page==='hub'||page==='accueil'){
      document.title=title;
      const description=document.querySelector('meta[name="description"]');
      if(description)description.content=isLanding?String(eventContext.data?.eventInfo?.briefing||'Calendrier et présentation de '+eventContext.name+' — Gentleman Drivers Project.').slice(0,180):'GDSP : open et championnat Assetto Corsa, simracing historique et vintage. Retrouvez les calendriers, résultats et classements.';
      const canonical=document.querySelector('link[rel="canonical"]');
      if(canonical)canonical.href=new URL(isLanding?'/evenements/'+encodeURIComponent(eventContext.slug):'/',canonical.href).href;
    }
  }
  nav();
  if(backendError){
    const warning=`<div class="panel" role="alert"><h2>Connexion au serveur interrompue</h2><p>${esc(backendError)}</p><button class="btn secondary" onclick="retryBackend()">Réessayer</button><button class="btn secondary" onclick="go('admin')">Administration</button></div>`;
    app.innerHTML=warning+(page==='admin'?admin():hub());
    updateTableScrollHints();
    return;
  }
  if(backendMulti&&['global','gpilote','annuaire','trophees'].includes(page)&&events.some(ev=>!ev.__loaded)){
    app.innerHTML=`<div class="panel" role="alert"><h2>Données temporairement indisponibles</h2><p>Certains événements n’ont pas pu être chargés.</p><button class="btn secondary" onclick="go('${page}')">Réessayer</button></div>`;return;
  }
  if(backendMulti&&page==='gpilote'){
    // Sécurité : si les données ne sont pas encore chargées, passer par go('gpilote')
    const anyLoaded=events.some(ev=>ev.__loaded);
    if(!anyLoaded){go('gpilote');return}
    app.innerHTML=globalDriverProfile();updateTableScrollHints();return;
  }
  if(page==='hub'&&backendMulti){app.innerHTML=hub();updateTableScrollHints();return}
  // En mode multi, 'accueil' = LA PAGE D'ACCUEIL GDSP (hero 65/35, Règlements, Stats, Discord)
  if(page==='accueil'&&backendMulti){app.innerHTML=hub();updateTableScrollHints();return}
  if(isEventPage(page)){
    if((page==='event'||page==='circuit'||page==='voiture')&&!circuitsCache&&!circuitsError){
      const started=!circuitsPending;
      if(started)circuitsPending=circuitsData().finally(()=>{
        circuitsPending=null;
        if(page==='event'||page==='circuit'||page==='voiture')render();
      });
      if(page==='circuit'){
        app.innerHTML=`<div class="panel"><p class="note">Chargement de la fiche circuit…</p></div>`;
        if(!started)circuitsPending.then(()=>{if(page==='circuit')render()});
        return;
      }
    }
    app.innerHTML=renderEventShell();updateTableScrollHints();
    if(page==='circuit')circuitReplayMount();else circuitReplayLeave();
    return;
  }
  const renderers={accueil:home,global:()=>pilotNav('global')+globalRankingSync(),annuaire:pilotDirectory,trophees:hallOfFame,admin};
  app.innerHTML=(renderers[page]||home)();
  updateTableScrollHints();
}
// URL dédiée aux fiches Circuit et Voiture (lien direct et navigation Retour).

// ---------- BOOTSTRAP ----------
(async()=>{
  // Migrate legacy penMap local storage
  loadDeletedEventSlugs();
  let penMapRaw=JSON.parse(localStorage.getItem('gdsp_penalties')||'{}');
  await loadGlobalHidden();
  await loadGlobalDrivers();
  await loadLayoutSettings();
  for(const k in penMapRaw){if('pts' in penMapRaw[k]&&!('timeAdd' in penMapRaw[k])&&!('warning' in penMapRaw[k]))delete penMapRaw[k]}
  penMap=penMapRaw;
  manualDrivers=JSON.parse(localStorage.getItem('gdsp_drivers')||'null');
  customCalendar=JSON.parse(localStorage.getItem('gdsp_calendar')||'null');
  let storedSessions=JSON.parse(localStorage.getItem('gdsp_sessions')||'null');
  if(storedSessions&&Array.isArray(storedSessions)&&storedSessions.length)sessions=storedSessions;

  try{const state=await window.gdspAuth.session();adminToken=state.authenticated?true:null;}catch(e){adminToken=null;}
  await detectBackend();
  // Détection du live timing avant le premier rendu : sinon l'onglet LIVE
  // n'apparaît qu'après une navigation (l'utilisateur croit qu'il manque).
  await detectLiveTiming().catch(()=>{});
  // État courant du live timing (démo / direct / hors ligne), utilisé par la page
  // LIVE. Jamais bloquant : si l'appel échoue, le bouton LIVE de l'en-tête suffit.
  authFetch('/api/live/status',{cache:'no-store'}).then(r=>r.ok?r.json():null)
    .then(j=>{if(j&&j.status){window.__gdspLive=j;if(page==='hub'||page==='accueil')render()}})
    .catch(()=>{});

  if(backendMulti){
    // Les visiteurs commencent toujours sur l'accueil GDSP. L'événement par
    // défaut est préchargé en arrière-plan pour que Résultats réponde vite.
    const last=localStorage.getItem('gdsp_last_event');
    if(last&&!events.some(e=>e.slug===last))localStorage.removeItem('gdsp_last_event');
    const target=events.find(e=>e.slug===last)||events.find(e=>e.kind==='championship')||events.find(e=>e.kind!=='archive')||events[0];
    if(adminToken&&!backendError){
      try{
        const auth=await apiGet('/api/admin/verify');
        const info=await auth.json().catch(()=>({}));
        if(!auth.ok||!info.ok)throw new Error('Session administrateur invalide');
        adminAuth=true;adminUser=info.user||'Direction de course';page='admin';
      }catch(e){
        adminToken=null;adminAuth=false;adminUser='';
        localStorage.removeItem('gdsp_admin_token');sessionStorage.removeItem('gdsp_admin_token');
      }
    }
    // Un lien direct vers un événement reste prioritaire, même si une session
    // administrateur est ouverte (notamment depuis l'application mobile).
    const path=window.location?window.location.pathname:'/';
    const match=path.match(/^\/evenements\/([^/]+)(?:\/(circuit|voiture|replay|galerie))?\/?$/);
    if(match){
      try{await loadEvent(decodeURIComponent(match[1]));page=match[2]||'event'}
      catch(error){return} // Preserve the server's error page rather than showing another event.
    }else if(adminAuth){
      if(target&&!eventContext)await loadEvent(target.slug);
    }else{
      page='hub';
      if(target&&!eventContext)loadEvent(target.slug).catch(()=>{});
    }
  }else{
    // Legacy mode: same behaviour as before
    page='accueil';
    const isReset=localStorage.getItem('gdsp_reset')==='1';
    try{
      if(isReset){
        sessions.length=0;
        try{const remote=await loadRemoteLegacy();const cs=remote&&remote.championship&&remote.championship.sessions;if(Array.isArray(cs)&&cs.length)localStorage.removeItem('gdsp_reset')}catch(e){}
      }else{
        if(!sessions.length){try{const r=await authFetch('/data/data.json',{cache:'no-store'});if(r.ok){const base=await r.json();if(Array.isArray(base)&&base.length)sessions.push(...base)}}catch(e){}}
        try{
          const remote=await loadRemoteLegacy();
          if(remote){
            const cs=(remote.championship&&remote.championship.sessions)||null;
            if(Array.isArray(cs)){
              if(cs.length===0){sessions.length=0;penMap={};manualDrivers=null;customCalendar=null;localStorage.setItem('gdsp_reset','1')}
              else{sessions.length=0;sessions.push(...cs);localStorage.setItem('gdsp_reset','')}
            }
          }
        }catch(e){console.warn('serveur indisponible',e)}
        if(manualDrivers)sessions.forEach(s=>s.results.forEach(r=>{if(manualDrivers[r.id]){r.name=manualDrivers[r.id].name;r.team=manualDrivers[r.id].team||''}}));
      }
      if(adminToken){try{const r=await apiGet('/api/admin/verify');const j=await r.json().catch(()=>({}));if(!r.ok||!j.ok)throw new Error('bad token');adminAuth=true;adminUser=j.user||'Direction de course';page='admin';const linkedTool=adminToolFromQuery(window.location&&window.location.search);if(linkedTool)adminTab=linkedTool}catch(e){adminToken=null;adminAuth=false;localStorage.removeItem('gdsp_admin_token');sessionStorage.removeItem('gdsp_admin_token')}}
    }catch(e){app.innerHTML='Erreur de rendu : '+e.message}
  }
  // Lien direct vers l'administration : afficher aussi le formulaire de
  // connexion lorsque la session n'est pas encore authentifiée.
  if(window.location&&['/admin','/mobile/admin'].includes(window.location.pathname)){
    page='admin';
    const linkedTool=adminToolFromQuery(window.location.search);
    if(linkedTool)adminTab=linkedTool;
    if(window.location.pathname==='/mobile/admin'){
      document.body.classList.add('mobile-admin');
      const back=document.getElementById('mobile-admin-back');if(back)back.hidden=false;
    }
  }
  render();
})();

// Retour / Avant : la vue exacte de l'entrée d'historique est reconstituée (état complet enregistré
// avec l'entrée ; anciennes entrées et liens directs : URL seule), sans jamais ajouter d'entrée.
if(window.addEventListener)window.addEventListener('popstate',async()=>{
  navHold=true;
  try{
    const st=window.history&&window.history.state;
    const match=window.location.pathname.match(/^\/evenements\/([^/]+)(?:\/(circuit|voiture|replay|galerie))?\/?$/);
    if(st&&st.v===1){
      const slug=String(st.slug||'');
      if(slug&&(!eventContext||eventContext.slug!==slug)){try{await loadEvent(decodeURIComponent(slug))}catch(error){window.location.reload();return}}
      navRestore(st);
      render();
    }else if(match){
      try{await loadEvent(decodeURIComponent(match[1]));page=match[2]||'event';driverId='';render()}
      catch(error){window.location.reload()}
    }else if(window.location.pathname==='/'){page='hub';render()}
  }finally{navHold=false;}
});
