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

// ---------- Helpers génériques ----------
const labelsLegacy={accueil:'Accueil',classement:'Classements',manches:'Résultats',pilotes:'Pilotes',admin:'Administration'};
const labelsHub={accueil:'Accueil',global:'Pilotes',classement:'Classements',manches:'Résultats',pilotes:'Pilotes',admin:'Administration'};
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
// Écussons de niveau GDSP (fond transparent, plus hauts que larges)
const LVL_BADGES={1:'lvl1-elite',2:'lvl2-confirme',3:'lvl3-inter',4:'lvl4-debut'};
function levelBadge(level,size){const badge=LVL_BADGES[level];return badge?`<picture style="width:${size}px;height:${size}px;display:inline-block;vertical-align:middle"><source type="image/webp" srcset="/assets/${badge}.webp?v=29"><img class="lvl-badge" src="/assets/${badge}.png?v=29" alt="Niveau ${level}" width="${size}" height="${size}" loading="lazy" style="width:${size}px;height:${size}px"></picture>`:`<span class="tag lvl lvl-${level}">${level}</span>`}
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
    +(adminAuth?`<button class="nav-admin ${activeTop==='admin'?'active':''}" onclick="go('admin')">ADMINISTRATION</button>`:'');
  renderEventSwitcher();
  if(typeof GDSPPilot!=='undefined')GDSPPilot.paint();
}
// Bouton « Se connecter » du bandeau (assets/pilot-login.js). L'administration n'apparaît
// dans le bandeau qu'une fois la session admin ouverte ; l'adresse /admin reste valable.
function mountPilotAccount(){
  if(typeof GDSPPilot==='undefined')return;
  GDSPPilot.mount(document.getElementById('pilot-account'),{
    admin:()=>adminAuth,
    mayLeaveAdmin:()=>page!=='admin'||typeof confirmLeaveAdminEditor!=='function'||confirmLeaveAdminEditor(),
    open:(action,value)=>{
      if(action==='fiche'||action==='coach'){globalDriverId=value;return go('gpilote');}
      if(action==='vote')return switchEvent(value);
      if(action==='admin')return go('admin');
    },
    onAdmin:j=>{adminToken=true;adminAuth=true;adminUser=j.user||'Direction de course';loadAdminCode().catch(()=>{});},
    onAdminOut:()=>{adminToken=null;adminAuth=false;adminUser='';if(page==='admin'){page='hub';window.scrollTo(0,0);}render();},
    onChange:()=>{if(page!=='admin')render();}
  });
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
  // Éditeur d'événement avec des modifications non enregistrées : demander avant de partir.
  if(page==='admin'&&x!=='admin'&&typeof confirmLeaveAdminEditor==='function'&&!confirmLeaveAdminEditor())return;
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
  if(!backendMulti||!events.length){sw.innerHTML='';return}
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
  sw.innerHTML=`<span aria-hidden="true">Event ▾</span><select aria-label="Choisir un event" title="Choisir un event" onchange="switchEvent(this.value)"><option value="">— Changer d’événement —</option>${groups.map(grp).join('')}</select>`;
}

async function switchEvent(slug){
  if(!slug){goHome();return} // choix "— Changer…" vide → retour accueil GDSP
  await loadEvent(slug);
  page='event'; // ouvrir sur l'onglet Accueil de l'événement sélectionné
  round=0;sessionIndex=1;driverId='';compareA='';compareB='';ranktab='pilotes';
  render();window.scrollTo(0,0);
}

// ---------- API helpers ----------
// no-cache : toujours revalidé auprès du serveur, mais un 304 évite de
// retélécharger un événement inchangé. Les routes privées restent en no-store côté serveur.
async function apiGet(path,opts){const r=await authFetch(path,Object.assign({cache:'no-cache',headers:{}},opts||{}));return r}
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
  // Session admin ou lien /admin : précharger les outils pendant le reste du démarrage.
  if(adminToken||(window.location&&['/admin','/mobile/admin'].includes(window.location.pathname)))loadAdminCode().catch(()=>{});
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
// Format choisi pour une manche (ex. « 3 × 20 minutes »), par date AAAA-MM-JJ.
// Nom donné à une manche (ex. « Grand Prix des Pays-Bas »), par date AAAA-MM-JJ.
function roundNameFor(dateKey,ev){
  const map=(ev||eventContext)?.data?.roundNames,key=String(dateKey||'').slice(0,10);
  const v=map&&typeof map==='object'?map[key]:'';
  return typeof v==='string'?v.trim().slice(0,120):'';
}
// Même signe partout dans les formats : « 3 x 20 minutes » ou « 3*20 minutes » → « 3 × 20 minutes ».
function cleanFormat(value){
  return String(value||'').trim().slice(0,100).replace(/(\d)\s*[x*×]\s*(?=\d)/gi,'$1 × ');
}
// Deux écritures d'un même format ont la même clé : « 1 × 1 heure » et « 1 x 60 min ».
function formatKey(value){
  return cleanFormat(value).toLocaleLowerCase('fr').replace(/(\d+)\s*h(?:eures?)?\s*(\d{2})?(?![\p{L}\d])/gu,(_,h,m)=>(Number(h)*60+Number(m||0))+' min').replace(/(\d)\s*(?:minutes?|mins?|mn)(?![\p{L}])/gu,'$1min').replace(/\s+/g,'');
}
function roundFormatFor(dateKey,ev){
  const map=(ev||eventContext)?.data?.roundFormats,key=String(dateKey||'').slice(0,10);
  const v=map&&typeof map==='object'?map[key]:'';
  return typeof v==='string'?cleanFormat(v):'';
}
// Format propre à un circuit d'une manche à plusieurs circuits (data.trackFormats,
// clé « AAAA-MM-JJ|circuit/config »), sinon celui de la manche.
function trackFormatKey(dateKey,trackId,layoutId){
  return String(dateKey||'').slice(0,10)+'|'+String(trackId||'').toLowerCase()+'/'+String(layoutId||'').toLowerCase();
}
function ownTrackFormat(dateKey,trackId,layoutId,ev){
  const map=(ev||eventContext)?.data?.trackFormats;
  const v=map&&typeof map==='object'?map[trackFormatKey(dateKey,trackId,layoutId)]:'';
  return typeof v==='string'?cleanFormat(v):'';
}
function trackFormatFor(dateKey,trackId,layoutId,ev){
  return ownTrackFormat(dateKey,trackId,layoutId,ev)||roundFormatFor(dateKey,ev);
}
// Texte du format d'une manche : « Goodwood : Sprint · Thruxton : Endurance »
// dès qu'un circuit a son propre format, sinon le format de la manche.
function roundFormatSummary(dateKey,ev){
  const key=String(dateKey||'').slice(0,10);
  const cal=(ev||eventContext)?.data?.customCalendar||(!ev?customCalendar:null);
  const tracks=calendarRoundTracks(cal?.[key]);
  if(tracks.length>1&&tracks.some(t=>ownTrackFormat(key,t.trackId,t.layoutId,ev))){
    return tracks.map(t=>(t.trackName||track(t.trackId||t.id))+' : '+(trackFormatFor(key,t.trackId,t.layoutId,ev)||'format à préciser')).join(' · ');
  }
  return roundFormatFor(key,ev);
}
// Manche au choix des pilotes (assets/round-choices.js) : un seul circuit sera couru.
function roundChoiceFor(dateKey,ev){
  const lib=typeof GDSPRoundChoices!=='undefined'?GDSPRoundChoices:null;
  const ctx=ev||eventContext,d=ctx&&ctx.data;if(!lib||!d)return null;
  const cal=(ctx===eventContext&&customCalendar)||d.customCalendar;
  return lib.roundChoice({...d,customCalendar:cal},dateKey);
}
function roundChoiceOptionName(o){return o.name||track(o.trackId)}
// Intitulé : le circuit retenu, sinon « Au choix : A ou B » (options encore possibles).
function roundChoiceLabel(choice){
  const picked=choice.options.find(o=>o.key===choice.chosen);
  if(picked)return roundChoiceOptionName(picked);
  const open=choice.options.filter(o=>choice.states[o.key]==='open');
  return 'Au choix : '+(open.length?open:choice.options).map(roundChoiceOptionName).join(' ou ');
}
function roundChoiceChips(choice,ev){
  if(!choice)return '';
  const labels=GDSPRoundChoices.STATE_LABELS;
  return `<div class="round-choice-opts">${choice.options.map(o=>{const st=choice.states[o.key]||'open',fmt=trackFormatFor(choice.day,o.trackId,o.layoutId,ev);return `<span class="round-choice-opt is-${st}">${o.code?`<b>${esc(o.code)}</b> `:''}${esc(roundChoiceOptionName(o))}${fmt?' · '+esc(fmt):''}${st==='open'?'':` <em>${esc(labels[st])}</em>`}</span>`;}).join('')}</div>`;
}
// Emplacement du sondage (rempli par assets/round-poll-widget.js).
function roundPollSlot(choice,ev){
  const d=(ev||eventContext)?.data;if(!choice||!d?.roundChoices?.[choice.day]?.poll)return '';
  const opts=choice.options.map(o=>({key:o.key,name:roundChoiceOptionName(o),code:o.code}));
  return `<div class="round-poll-slot" data-round-poll="${esc(choice.day)}" data-chosen="${esc(choice.chosen)}" data-options="${esc(JSON.stringify(opts))}" hidden></div>`;
}
function calendarRoundLabel(entry){
  const list=calendarRoundTracks(entry);
  if(!list.length)return 'Circuit à annoncer';
  return list.map(t=>t.trackName||track(t.trackId||t.id)).filter(Boolean).join(' · ')||'Circuit à annoncer';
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
// applyCommissionToArr() et sortSession() sont définis par patches-v71.js
// (moteur de résultats partagé avec le mobile), chargé après ce fichier.
function tabs(items,active,fn){return `<div class="tabs">${items.map(([id,label])=>`<button class="${id===active?'active':''}" onclick="${fn}('${id}')">${label}</button>`).join('')}</div>`}
function showrank(x){ranktab=x;render()}function showevent(x){eventtab=x;render()}

// ---------- Photos de l'accueil ----------
// L'image du héros fait défiler les photos des galeries d'événements, dans un
// ordre aléatoire. Sans photo (ou serveur injoignable) : image GDSP habituelle.
const HOME_PHOTO_DELAY=7000,HOME_PHOTOS_TTL=300000;
let homePhotos=null,homePhotosAt=0,homePhotosPending=null,homePhotoIndex=0,homePhotoTimer=null,homePhotoRequest=0;
let homePhotoPaused=typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;
function homePhotoUrl(p){return '/api/gallery-photos/'+encodeURIComponent(p.slug)+'/'+encodeURIComponent(p.key);}
function homeHeroClass(){return 'hero hub-hero'+(backendError||(homePhotos&&!homePhotos.length)?' hub-hero-default':'');}
function homePhotoSlide(){
  const p=homePhotos&&homePhotos[homePhotoIndex];
  return p?`<img class="hub-slide on" src="${homePhotoUrl(p)}" alt="" onerror="dropHomePhoto('${esc(p.key)}')">`:'';
}
function homePhotoBar(){
  const p=homePhotos&&homePhotos[homePhotoIndex];
  if(!p)return '';
  const many=homePhotos.length>1;
  return `<a class="hub-photo-link" href="/evenements/${encodeURIComponent(p.slug)}/galerie" title="Voir la galerie" onclick="if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();openHomePhotoGallery('${esc(p.slug)}')">📷 &nbsp;${esc(p.event)}${p.caption?' · '+esc(p.caption):''}</a>`
    +(many?`<span class="hub-photo-ctl"><button type="button" aria-label="Photo précédente" onclick="stepHomePhoto(-1)">‹</button><button type="button" aria-label="${homePhotoPaused?'Reprendre le défilement':'Mettre le défilement en pause'}" onclick="toggleHomePhotos()">${homePhotoPaused?'▶':'❚❚'}</button><button type="button" aria-label="Photo suivante" onclick="stepHomePhoto(1)">›</button></span>`:'');
}
function updateHomePhotoBar(){const bar=document.getElementById('hub-photo-bar');if(bar)bar.innerHTML=homePhotoBar();}
// Remise à jour du héros sans refaire la page (les règlements dépliés le restent).
function paintHomePhotos(){
  const hero=document.getElementById('hub-hero'),slides=document.getElementById('hub-slides');
  if(!hero||!slides)return;
  hero.className=homeHeroClass();slides.innerHTML=homePhotoSlide();
  updateHomePhotoBar();
}
async function loadHomePhotos(){
  if(homePhotosPending||Date.now()-homePhotosAt<HOME_PHOTOS_TTL)return;
  homePhotosPending=(async()=>{
    let list=null;
    try{
      const r=await apiGet('/api/gallery-photos');
      if(r.ok){const body=await r.json();list=Array.isArray(body.photos)?body.photos:[];}
    }catch(e){}
    homePhotosPending=null;
    if(!list){if(!homePhotos){homePhotos=[];paintHomePhotos();}return;}
    homePhotosAt=Date.now();
    list=list.filter(p=>p&&p.slug&&p.key&&!isEventMarkedDeleted({slug:p.slug,name:p.event}));
    // Même contenu qu'avant : on garde l'ordre et la photo affichée.
    const ids=a=>a.map(p=>p.slug+'/'+p.key).sort().join();
    if(homePhotos&&ids(homePhotos)===ids(list))return;
    for(let i=list.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[list[i],list[j]]=[list[j],list[i]];}
    homePhotos=list;homePhotoIndex=0;homePhotoRequest++;
    paintHomePhotos();scheduleHomePhoto();
  })();
  return homePhotosPending;
}
function startHomePhotos(){loadHomePhotos();scheduleHomePhoto();}
function scheduleHomePhoto(){
  clearTimeout(homePhotoTimer);homePhotoTimer=null;
  if(homePhotoPaused||page!=='hub'&&page!=='accueil'||!homePhotos||homePhotos.length<2)return;
  homePhotoTimer=setTimeout(()=>{if(document.hidden)scheduleHomePhoto();else stepHomePhoto(1);},HOME_PHOTO_DELAY);
}
function stepHomePhoto(delta){
  clearTimeout(homePhotoTimer);
  if(!homePhotos||homePhotos.length<2||page!=='hub'&&page!=='accueil')return;
  const index=(homePhotoIndex+delta+homePhotos.length)%homePhotos.length,photo=homePhotos[index],request=++homePhotoRequest;
  const img=document.createElement('img');
  img.className='hub-slide';img.alt='';
  // L'ancienne photo reste affichée tant que la suivante n'est pas chargée.
  img.onload=()=>{
    const slides=document.getElementById('hub-slides');
    if(request!==homePhotoRequest||!slides)return;
    homePhotoIndex=index;
    const old=[...slides.children];
    slides.appendChild(img);void img.offsetWidth;img.classList.add('on');
    setTimeout(()=>old.forEach(x=>x.remove()),1300);
    updateHomePhotoBar();scheduleHomePhoto();
  };
  img.onerror=()=>{if(request===homePhotoRequest)dropHomePhoto(photo.key);};
  img.src=homePhotoUrl(photo);
}
// Photo retirée entre-temps ou illisible : on l'oublie.
function dropHomePhoto(key){
  const shown=homePhotos[homePhotoIndex];
  homePhotos=homePhotos.filter(p=>p.key!==key);
  if(shown&&shown.key!==key){homePhotoIndex=homePhotos.indexOf(shown);updateHomePhotoBar();}
  else{homePhotoIndex=0;paintHomePhotos();}
  scheduleHomePhoto();
}
function toggleHomePhotos(){homePhotoPaused=!homePhotoPaused;updateHomePhotoBar();scheduleHomePhoto();}
async function openHomePhotoGallery(slug){
  await loadEvent(slug);
  round=0;sessionIndex=1;driverId='';page='galerie';
  render();window.scrollTo(0,0);
}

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
  <div class="${homeHeroClass()}" id="hub-hero">
    <div class="hub-slides" id="hub-slides" aria-hidden="true">${homePhotoSlide()}</div>
    <div class="hero-text hub-hero-text">
      <div class="hero-masthead">GENTLEMEN &nbsp; DRIVERS &nbsp; PROJECT</div>
      <h1>La passion<br>en piste.<br><em>De belles courses, entre gentlemen.</em></h1>
      <div class="hero-lede">Bienvenue chez GDSP, une communauté de pilotes réunis autour du plaisir de rouler, de se dépasser et de partager de belles batailles en piste.</div>
      <p>Sur <b>Assetto Corsa</b>, nous donnons rendez-vous aux passionnés de voitures historiques et vintage pour des championnats, des cups, des courses d’endurance et des événements ouverts à tous.</p>
      <p>Que vous veniez chercher la compétition ou simplement une bonne soirée entre passionnés, une même règle nous rassemble : <b>rouler avec respect et prendre du plaisir ensemble.</b></p>
      <div class="hero-sign">— À bientôt sur la piste !</div>
      <div class="hub-photo-bar" id="hub-photo-bar">${homePhotoBar()}</div>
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
    .hero.hub-hero-default{
      background:#132d35 url('/hero-gdsp.jpg?v=2') center/cover!important;
      background:#132d35 image-set(url('/hero-gdsp.webp?v=3') type('image/webp'),url('/hero-gdsp.jpg?v=2') type('image/jpeg')) center/cover!important;
    }
    .hero.hub-hero{
      position:relative;min-height:560px;
      grid-template-columns:65% 35%!important;
      overflow:hidden;color:#f7ecd5;
    }
    /* Photos des galeries, en fondu enchaîné sous les voiles */
    .hub-slides{position:absolute;inset:0;z-index:0;overflow:hidden}
    .hub-slide{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity 1.2s ease}
    .hub-slide.on{opacity:1}
    @media (prefers-reduced-motion:reduce){.hub-slide{transition:none}}
    .hub-photo-bar{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-top:26px;min-height:30px;font-size:12px}
    .hub-photo-link{color:#f7ecd5;text-decoration:none;background:rgba(14,34,40,.6);padding:7px 11px;border-radius:2px}
    .hub-photo-link:hover{text-decoration:underline}
    .hub-photo-ctl{display:flex;gap:4px}
    .hub-photo-ctl button{width:30px;height:30px;padding:0;border:1px solid #d8a34780;background:rgba(14,34,40,.6);color:#f7ecd5;font-size:12px;line-height:1;cursor:pointer;border-radius:2px}
    .hub-photo-ctl button:hover{background:#d8a34740}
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
    /* Ombre : le texte reste lisible même sur une photo très claire */
    .hub-hero-text p,.hero-lede{text-shadow:0 1px 3px #000a}
    .hub-hero:not(.hub-hero-default) .hub-hero-text{background:linear-gradient(90deg,rgba(14,34,40,.74),rgba(14,34,40,.6) 60%,transparent)}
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
      .hub-hero:not(.hub-hero-default) .hub-hero-text{background:rgba(14,34,40,.62)!important}
    }
  </style>
  ${myDriverHome()}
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
  const rows=drivers.map(d=>`<tr><td><button class="pilot-directory-link" data-pid="${esc(d.id)}" onclick="globalDriverId=this.dataset.pid;go('gpilote')">${driverFlag(d.id)}${esc(d.name)}</button>${myDriverMark(d.id)}</td></tr>`);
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
  const add=(r,key)=>{if(!r||r.id==null||!r.name)return;const id=String(r.id);if(!counts.has(id))counts.set(id,{id,name:r.name,wins:0,fastest:0,poles:0,races:0});counts.get(id)[key]++;};
  for(const ev of events){
    const data=sportingEvent(ev).data||{}, sess=Array.isArray(data.sessions)?data.sessions:[], pm=data.penMap||{};
    for(const [ri,rd] of groupSessionsByDate(sess).entries())rd.sessions.forEach((session,si)=>{
      if(session.type!=='RACE'&&session.type!=='QUALIFY')return;
      const sorted=sortSessionForPerf(session,ri,si,pm,ev.points_config?.minPercentDistance??0.75);
      if(session.type==='QUALIFY'){
        add(sorted.find(x=>!x._dq&&(x.laps||0)>=2&&x._adjustedBest<1e17),'poles');
      }else{
        // Participation : même règle que les fiches pilotes (parti en course, abandon et disqualification compris).
        const started=new Set((session.laps||[]).map(l=>l?.id));
        sorted.filter(x=>!x.comDNS&&((x.laps||0)>0||started.has(x.id))).forEach(x=>add(x,'races'));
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
// « Mon pilote » : même mémoire que l'application mobile, uniquement dans ce navigateur (rien d'envoyé).
const MY_DRIVER_KEY='gdsp_my_driver';
function readMyDriver(){
  try{const v=JSON.parse(localStorage.getItem(MY_DRIVER_KEY)||'null');
    return v&&typeof v.id==='string'&&v.id&&v.id.length<=500&&typeof v.name==='string'&&v.name.trim()&&v.name.length<=200?{id:v.id,name:v.name.trim()}:null;}
  catch(_){return null;}
}
function isMyDriver(id){return readMyDriver()?.id===String(id);}
function myDriverMark(id){return isMyDriver(id)?' <span class="mine-pill">MOI</span>':'';}
function myDriverButton(id,name){
  const mine=isMyDriver(id);
  return `<button type="button" class="btn secondary my-driver-btn" data-pid="${esc(id)}" data-name="${esc(name)}" aria-pressed="${mine}" onclick="toggleMyDriver(this)">${mine?'★ Mon pilote · retirer':'☆ C’est moi'}</button>`;
}
function toggleMyDriver(button){
  const {pid,name}=button.dataset;
  try{if(isMyDriver(pid))localStorage.removeItem(MY_DRIVER_KEY);else localStorage.setItem(MY_DRIVER_KEY,JSON.stringify({id:pid,name}));}
  catch(_){button.textContent='Mémorisation impossible sur ce navigateur';return;}
  const mine=isMyDriver(pid);button.setAttribute('aria-pressed',String(mine));button.textContent=mine?'★ Mon pilote · retirer':'☆ C’est moi';
}
// Onglets « La fiche » et « Mon coach » (assets/coach.js) ; sans ce script, la fiche reste entière.
function driverCoachTabs(id,html){return typeof GDSPCoach==='undefined'?html:GDSPCoach.wrap(id,html);}
function mountDriverCoach(){
  if(page==='gpilote'&&typeof GDSPCoach!=='undefined')GDSPCoach.mount(app,{openDriver:id=>{globalDriverId=id;go('gpilote');}});
}
function myDriverHome(){
  const me=readMyDriver();if(!me)return '';
  return `<section class="panel my-driver-card"><div><div class="eyebrow">Mon pilote</div><h2>${esc(me.name)}</h2></div><div class="my-driver-rank" id="my-driver-rank" role="status"><p class="note">Classement global : chargement…</p></div><div class="my-driver-actions"><button type="button" class="btn" data-pid="${esc(me.id)}" onclick="globalDriverId=this.dataset.pid;go('gpilote')">Ma fiche pilote</button> <button type="button" class="btn secondary" onclick="go('global')">Classement</button></div></section>`;
}
// Le rang demande les données de tous les événements : il est complété après l'affichage de l'accueil.
async function fillMyDriverHome(){
  const me=readMyDriver();if(!me||!document.getElementById('my-driver-rank'))return;
  let html;
  try{
    if(!await loadAllEventsData())throw new Error('Événements incomplets');
    const ratings=globalPerformanceRatings(),index=ratings.findIndex(r=>r.id===me.id),r=ratings[index];
    if(!r)html=`<p class="note">Pas encore au classement global (${GLOBAL_MIN_RACES} courses minimum).</p>`;
    else{
      const done=[...globalProfileRaceFacts(me.id).values()].filter(x=>x.finished),wins=done.filter(x=>x.position===1).length,podiums=done.filter(x=>x.position<=3).length;
      const tile=(value,label)=>`<div><b>${value}</b><small>${label}</small></div>`;
      html=levelBadge(r.level,72)+tile(index===0?'1er':(index+1)+'ᵉ',`Global · sur ${ratings.length}`)+tile(r.score.toFixed(0),'score / 100')+tile(r.count,'courses')+tile(wins,`victoire${wins>1?'s':''}`)+tile(podiums,`podium${podiums>1?'s':''}`);
    }
  }catch(e){console.error('Mon pilote :',e);html='<p class="note">Classement global indisponible pour le moment.</p>';}
  const target=document.getElementById('my-driver-rank');
  if(target&&(page==='hub'||page==='accueil'))target.innerHTML=html;
}
const HOF_LIMIT=20;
function hallOfFameProgression(){
  try{return GDSPGlobalRating.progression(globalPerformanceRatings(),globalPerformanceRecords,{minRaces:GLOBAL_MIN_RACES,hidden:globalHidden});}
  catch(e){console.error('Progression du Hall of Fame :',e);return [];}
}
function hallOfFame(){
  const data=hallOfFameData();
  const list=(title,key,limit=Infinity)=>{
    const rows=data.counts.filter(x=>x[key]>0).sort((a,b)=>b[key]-a[key]||a.name.localeCompare(b.name,'fr')).slice(0,limit).map(x=>`<tr><td><button class="pilot-directory-link" data-pid="${esc(x.id)}" onclick="globalDriverId=this.dataset.pid;go('gpilote')">${driverFlag(x.id)}${esc(x.name)}</button>${myDriverMark(x.id)}</td><td>${x[key]}</td></tr>`);
    return `<div class="panel"><h2>${title}</h2>${rows.length?table(['Pilote','Total'],rows):'<p class="note">Aucun résultat disponible.</p>'}</div>`;
  };
  const pilot=x=>`<button class="pilot-directory-link" data-pid="${esc(x.id)}" onclick="globalDriverId=this.dataset.pid;go('gpilote')">${driverFlag(x.id)}${esc(x.name)}</button>${myDriverMark(x.id)}`;
  const progress=hallOfFameProgression().slice(0,HOF_LIMIT).map(x=>`<tr><td>${pilot(x)}</td><td>${x.from.toFixed(1)}</td><td>${x.to.toFixed(1)}</td><td><b>+${x.gain.toFixed(1)}</b></td></tr>`);
  const champions=data.champions.map(c=>`<tr><td>${esc(c.event)}</td><td>${c.winners.map(w=>`<button class="pilot-directory-link" data-pid="${esc(w.id)}" onclick="globalDriverId=this.dataset.pid;go('gpilote')">${esc(w.name)}</button>${myDriverMark(w.id)}`).join(', ')}</td></tr>`);
  return `${head('global','Hall of Fame','Les performances et les titres GDSP.')}<div class="grid">${list('Victoires','wins')}${list('Meilleurs tours en course','fastest')}${list('Meilleures qualifications','poles')}${list('Le plus de courses','races',HOF_LIMIT)}<div class="panel"><h2>Meilleure progression</h2>${progress.length?table(['Pilote','Départ','Actuel','Gain'],progress):'<p class="note">Aucune progression mesurable pour le moment.</p>'}<p class="note">Score Global après les 5 premières courses, comparé au score actuel. 10 courses minimum. La courbe complète est sur la fiche du pilote.</p></div><div class="panel"><h2>Vainqueurs des séries</h2>${champions.length?table(['Saison','Pilote'],champions):'<p class="note">Aucun titre archivé identifiable pour le moment.</p>'}</div></div><p class="note">Statistiques calculées à partir des résultats importés, décisions de course comprises. Titres : séries et courses annuelles archivées dont la catégorie d’origine est renseignée, hors opens. Classement Joker utilisé lorsqu’il est activé. « Le plus de courses » et « Meilleure progression » : ${HOF_LIMIT} premiers.</p>`;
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
    return `<tr data-global-rank-row ${isMyDriver(d.id)?'class="is-mine" ':''}data-level="${d.level}" data-name="${esc(d.name)}" data-team="${esc(d.team||'')}" ${shown?'':'hidden'}><td class="pos">${i+1}</td><td><div class="global-pilot">${levelBadge(d.level,52)}<div><button type="button" class="global-pilot-link" data-pid="${esc(d.id)}" onclick="globalDriverId=this.dataset.pid;go('gpilote')">${driverFlag(d.id)}${esc(d.name)}</button>${myDriverMark(d.id)}<small>Voir la fiche pilote ↗</small></div></div></td><td><span class="global-level global-level-${d.level}">${names[d.level]||'—'}</span></td><td><b>${d.count}</b><small class="global-detail">${d.retainedCount}/${d.windowCount} retenues</small></td><td><b class="global-score">${d.score.toFixed(0)}</b> <small>/ 100</small><small class="global-detail">${d.provisional?'Provisoire / partiel':'Confirmé'} · ${d.conductReviewed} examen(s) · ${d.conductAuto||0} auto</small></td><td><div class="global-profile-bars">${bars}</div></td></tr>`;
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

// ---------- Classements ----------
// calculate() est défini par patches-v71.js (moteur de résultats partagé).
function meritRows(){let rs=rounds(),ds=calculate();ds.sort((a,b)=>b.meritTotal-a.meritTotal||a.name.localeCompare(b.name));const isL=!eventContext||eventContext.slug===LEGACY_DEFAULT_SLUG||eventContext.slug===ACTIVE_LOLA_SLUG;const carCol=isL?'Voiture':'Modèle';return table(['Pos.','N°','Pilote',carCol,...rs.map(x=>'M'+x.number),'Total mérite'],ds.map((d,i)=>`<tr><td class="pos">${i+1}</td><td>${number(d.name)}</td><td>${driverFlag(d.id)}<b>${esc(d.name)}</b><br><span class="muted">${esc(d.team)}</span></td><td>${car(d.name,d.id)}</td>${d.merit.map(p=>`<td>${p}</td>`).join('')}<td><b>${d.meritTotal}</b></td></tr>`))}
// ---------- Classement par rang (catégories issues du niveau Global) ----------
// Deux catégories : rangs 1-2 (Élite & Confirmé) et rangs 3-4 (Intermédiaire &
// Débutant), d'après le niveau Global du moment (recalculé en continu).
// L'organisation peut forcer la catégorie d'un pilote (data.rankRanking.overrides).
// Ce classement a son propre Joker ; le classement général compte tout.
const RANK_GROUPS=[
  {id:'haut',label:'Rangs 1-2 · Élite & Confirmé',levels:[1,2]},
  {id:'bas',label:'Rangs 3-4 · Intermédiaire & Débutant',levels:[3,4]}
];
function rankNameKey(name){return String(name||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLocaleLowerCase('fr');}
function rankRankingConfig(ev){
  const ctx=ev||eventContext;
  const c=ctx&&ctx.data&&ctx.data.rankRanking;
  return c&&typeof c==='object'&&c.enabled?c:null;
}
// Niveaux Global actuels, indexés par identifiant et par nom. null tant que
// tous les événements ne sont pas chargés (le Global en a besoin).
let rankLevelsMemo={key:'',value:null};
function rankLiveLevels(){
  if(!backendMulti)return {byId:{},byName:{}};
  if(events.some(ev=>!ev.__loaded))return null;
  const key=events.map(ev=>ev.slug+'@'+(ev.updated_at||'')).join('|')+'#'+Object.keys(globalHidden||{}).length;
  if(rankLevelsMemo.key===key&&rankLevelsMemo.value)return rankLevelsMemo.value;
  const value={byId:{},byName:{}};
  for(const r of globalPerformanceRatings()){value.byId[r.id]=r.level;value.byName[rankNameKey(r.name)]=r.level;}
  rankLevelsMemo={key,value};
  return value;
}
// Catégorie d'un pilote : choix de l'organisation (par nom), sinon niveau Global
// actuel (identifiant puis nom), sinon rangs 3-4 (pas encore de niveau Global).
function rankEntryFor(cfg,levels,id,name){
  const key=rankNameKey(name),manual=cfg.overrides&&cfg.overrides[key];
  const found=levels?(levels.byId[id]??levels.byName[key]):undefined;
  const level=Number.isInteger(found)?found:null;
  if(manual==='haut'||manual==='bas')return {group:manual,level,manual:true};
  return {group:level&&level<=2?'haut':'bas',level,manual:false};
}
function rankJokerTotal(roundScores,count){
  const scores=(Array.isArray(roundScores)?roundScores:[]).filter(Number.isFinite);
  const keep=Number(count)>0?Math.min(Number(count),scores.length):scores.length;
  return [...scores].sort((a,b)=>b-a).slice(0,keep).reduce((sum,n)=>sum+n,0);
}
function rankRankingGroups(ds,cfg,levels){
  const count=Number(cfg.jokerCount)||0;
  return RANK_GROUPS.map(g=>({...g,drivers:ds.map(d=>({...d,rank:rankEntryFor(cfg,levels,d.id,d.name),rankTotal:rankJokerTotal(d.rounds,count)+(d.pointsAdj||0)}))
    .filter(d=>d.rank.group===g.id)
    .sort((a,b)=>b.rankTotal-a.rankTotal||b.total-a.total||a.name.localeCompare(b.name))}));
}
let rankLevelsLoading=false,rankLevelsFailed=false;
function retryRankLevels(){rankLevelsFailed=false;render();}
function rankRankingHtml(ds,r,cfg){
  const levels=rankLiveLevels();
  if(!levels){
    if(rankLevelsFailed)return '<p class="note" role="alert">Niveaux Global indisponibles : tous les événements n’ont pas pu être chargés. <button class="btn secondary small" onclick="retryRankLevels()">Réessayer</button></p>';
    if(!rankLevelsLoading){
      rankLevelsLoading=true;
      loadAllEventsData().catch(()=>false).finally(()=>{rankLevelsLoading=false;rankLevelsFailed=events.some(ev=>!ev.__loaded);if(ranktab==='rang')render();});
    }
    return '<p class="note">Calcul des niveaux Global…</p>';
  }
  const count=Number(cfg.jokerCount)||0;
  const hasAdj=ds.some(d=>d.pointsAdj);
  const sections=rankRankingGroups(ds,cfg,levels).map(g=>`<h3 style="margin-top:18px">${esc(g.label)} <span class="muted" style="font-size:13px;font-weight:400">· ${g.drivers.length} pilote${g.drivers.length>1?'s':''}</span></h3>`
    +(g.drivers.length?table(['Pos.','N°','Pilote','Voiture',...r.map(x=>'M'+x.number),...(hasAdj?['Ajust.']:[]),count?`Total (${count} meill.)`:'Total'],
      g.drivers.map((d,i)=>`<tr><td class="pos">${i+1}</td><td>${number(d.name)}</td><td>${driverFlag(d.id)}${d.rank.level?levelBadge(d.rank.level,22)+' ':''}<b>${esc(d.name)}</b><br><span class="muted">${esc(d.team)}</span></td><td>${car(d.name,d.id)}</td>${d.rounds.map(p=>`<td>${p}</td>`).join('')}${hasAdj?pointsAdjCell(d.pointsAdj):''}<td><b>${d.rankTotal}</b></td></tr>`))
      :'<p class="note">Aucun pilote dans cette catégorie pour le moment.</p>')).join('');
  return `<p class="note">Catégories d'après le niveau Global actuel : rangs 1-2 ensemble, rangs 3-4 ensemble. Un pilote peut changer de catégorie si son niveau évolue ; un pilote sans niveau Global court en rangs 3-4, sauf choix de l'organisation. ${count?`Les ${count} meilleures manches comptent pour ce classement ; le classement général garde toutes les manches.`:'Toutes les manches comptent.'}</p>${sections}`;
}
function ranking(){
  if(backendMulti&&!eventContext)return hub();
  const jokerOn=jokerEnabled();
  if(ranktab==='joker'&&!jokerOn)ranktab='pilotes';
  const rankCfg=rankRankingConfig();
  if(ranktab==='rang'&&!rankCfg)ranktab='pilotes';
  let ds=calculate(),r=rounds(),value=ranktab==='joker'?'joker':'total';
  let tabshtml=tabs([['pilotes','Pilotes'],...(jokerOn?[['joker',jokerTabLabel()]]:[]),['equipes','Équipes'],...(rankCfg?[['rang','Par rang']]:[]),['merite','Trophée du mérite']],ranktab,'showrank');
  const shareRankBtn=`<button type="button" class="btn secondary small" onclick="downloadRankingDiscordCard()">📸 Fiche Classement (Discord PNG)</button>`;
  if(ranktab==='merite')return `${head('classements','La course aux points','Pilotes, équipes et Trophée du mérite.')}${tabshtml}<div class="panel"><div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap"><h2>Trophée du mérite</h2>${shareRankBtn}</div><p class="note">Course terminée, meilleur tour en course, meilleur temps en course qu'en qualification, progression depuis la grille, résultat meilleur que son classement général à partir de la manche 2, et absence de pénalité post-course. Les manches d'une heure rapportent le double.</p>${meritRows()}</div>`;
  if(ranktab==='rang')return `${head('classements','La course aux points','Pilotes, équipes et classement par rang.')}${tabshtml}<div class="panel"><h2>Classement par rang</h2>${rankRankingHtml(ds,r,rankCfg)}</div>`;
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
  if(/\/api\/setups\//.test(h)||/\bsetups?\b/.test(l))return 'download';
  if(/live.?timing/.test(h)||/live.?timing|chronos?/.test(l))return 'stopwatch';
  if(/acstuff\.club|assettohosting\.com\/s\/|\/join\?ip=/.test(h)||/serveur|server/.test(l))return 'server';
  if(/\/championship\/|inscription|register/.test(h+l))return 'ticket';
  if(/\bvoitures?\b|\bmod\b/.test(l))return 'car';
  if(/\bcircuits?\b|\bpiste\b|\btrack\b/.test(l))return 'flag';
  if(/overtake\.gg|mega\.nz|drive\.google|download|\.zip\b/.test(h)||/skin|telecharg|télécharg/.test(l))return 'download';
  if(/discord\.gg|discord\.com/.test(h))return 'chat';
  return 'link';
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
  // Setup gardé sur le site : adresse relative, valable aussi si le site change de nom.
  href=String(href).replace(/^https?:\/\/[^/]+(?=\/api\/setups\/)/i,'');
  icon=icon||eventLinkIcon(href,label);
  return `<a class="ev-link-pill" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(label||href)}">${gdspIcon(icon)}<span>${renderEventFlags(esc(label||href))}</span></a>`;
}
function renderEventRichText(value){
  const input=String(value??'').replace(/\r\n?/g,'\n');
  // Formes reconnues : [libellé](url), [libellé] <url> (style Discord) et URL seule.
  const pattern=/\[([^\]\n]{1,120})\]\s*\(?\s*<?(https?:\/\/[^)\s>]+)>?(?:\s*\))?|<?(https?:\/\/[^\s<>"']+)>?/gi;
  const addText=text=>renderEventFlags(esc(text)).replace(/\n/g,'<br>');
  // Un emoji placé juste avant le lien ferait doublon avec l'icône de la pastille.
  const trimEmoji=text=>text.replace(/[\u{1F000}-\u{1FAFF}\u2190-\u21FF\u2300-\u23FF\u2600-\u27BF\u2B00-\u2BFF\u{FE0F}\u200D]+\s*$/u,'');
  let html='',offset=0,match;
  while((match=pattern.exec(input))){
    // Des liens qui se suivent restent côte à côte, même écrits sur des lignes séparées.
    // Un setup suit le nom du circuit : le drapeau écrit juste avant reste.
    const gap=input.slice(offset,match.index),between=/\/api\/setups\//.test(match[2]||match[3]||'')?gap:trimEmoji(gap);
    html+=offset&&!between.trim()?' ':addText(between);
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
// Accueil d'un événement : le briefing ouvre la colonne de gauche, le règlement celle de droite ; les autres
// encadrés vont là où les deux colonnes finissent à la même hauteur (hauteurs estimées en pixels).
function textHeightEstimate(value,perLine){
  const text=String(value||'').replace(/\]\s*\(?\s*<?https?:\/\/[^\s)>]+>?\s*\)?/g,']');
  return text.split('\n').reduce((sum,line)=>sum+Math.max(1,Math.ceil(line.length/perLine)),0)*21;
}
function balanceEventColumns(left,right,blocks){
  const list=blocks.filter(b=>b.html),fixed=list.reduce((mask,b,i)=>mask|(b.side==='left'?1<<i:0),0);
  // Écart de hauteur entre les colonnes : positif quand celle de gauche dépasse.
  const gapOf=mask=>list.reduce((gap,b,i)=>gap+(mask&(1<<i)?b.height:-b.height),left.height-right.height);
  // La disposition habituelle est gardée tant qu'une autre ne fait pas gagner au moins 80 px de vide.
  let best=fixed,bestGap=Math.abs(gapOf(fixed))-80;
  for(let mask=0;mask<1<<list.length;mask++)if(Math.abs(gapOf(mask))<bestGap){best=mask;bestGap=Math.abs(gapOf(mask));}
  const column=(first,onLeft)=>`<div class="ev-stack">${first.html}${list.filter((_,i)=>!!(best&(1<<i))===onLeft).map(b=>b.html).join('')}</div>`;
  return {gap:gapOf(best),html:`<div class="ev-two-col ev-stacks">${column(left,true)}${column(right,false)}</div>`};
}
// Briefing trop long pour être équilibré par les autres encadrés : il passe sur toute la largeur, en deux colonnes de texte.
function eventHomeColumns({briefing,rules,links,podium,calendar}){
  const others=[calendar,links,podium].filter(b=>b&&b.html),plan=balanceEventColumns(briefing,rules,others);
  if(plan.gap<=300||!others.length)return plan.html;
  const [first,...rest]=links.html?[links,podium,calendar]:[podium,calendar];
  return `<div class="ev-briefing-wide">${briefing.html}</div>`+balanceEventColumns(rules,first,rest.filter(Boolean)).html;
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
      .map(([dt,val])=>{const choice=roundChoiceFor(dt,ev),picked=choice&&choice.options.find(o=>o.key===choice.chosen);return {date:dt,track:choice?roundChoiceLabel(choice):calendarRoundLabel(val),choice,format:choice?(picked?trackFormatFor(dt,picked.trackId,picked.layoutId,ev):''):roundFormatSummary(dt,ev)};})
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
  const icsSlug=ev.slug||currentSlug||'';
  if(icsSlug&&ev.kind!=='archive'){
    // Calendrier .ics des manches : import direct (iPhone, Outlook) ou abonnement Google Agenda.
    const icsPath='/evenements/'+encodeURIComponent(icsSlug)+'/calendrier.ics';
    linksArr.push({icon:'calendar',tint:'gold',label:'Ajouter à mon agenda',hint:'Toutes les manches (.ics)',url:icsPath,ext:false});
    const icsHost=typeof location!=='undefined'&&location&&location.host?location.host:'';
    if(icsHost)linksArr.push({icon:'calendar',tint:'',label:"S'abonner dans Google Agenda",hint:'Mise à jour automatique',url:'https://calendar.google.com/calendar/render?cid='+encodeURIComponent('webcal://'+icsHost+icsPath),ext:true});
  }
  if(eventCommissionMode(ev)==='active'){
    linksArr.push({icon:'scale',tint:'red',label:'Commission de course',hint:'Suivi & réclamations',url:'/commission?event='+encodeURIComponent(ev.slug||currentSlug||''),ext:false});
  }

  const sportingRows=eventSportingRules(ev,infoObj,cfg);
  const briefingPanel=`<div class="panel"><div class="eyebrow">Présentation de l'événement</div><h2 style="margin-top:4px">Briefing &amp; Infos pratiques</h2>`
    +`<p class="note" style="font-size:14px;color:#3d4745">${renderEventRichText(infoObj.briefing)}</p>`
    +`<p class="note" style="margin-top:10px"><b>${gdspIcon('calendar')} Rendez-vous :</b> ${renderEventRichText(infoObj.schedule)}</p>`
    +`</div>`;
  const linksPanel=linksArr.length?`<div class="panel"><div class="eyebrow">Accès rapide</div><h2 style="margin-top:4px">Liens utiles</h2><div class="ev-links">${linksArr.map(l=>`<a class="ev-link-item" href="${esc(l.url)}"${l.ext?' target="_blank" rel="noopener"':''}><span class="ev-link-main"><i class="ev-link-ico ${l.tint||''}">${gdspIcon(l.icon)}</i><span>${esc(l.label)}</span></span><small>${esc(l.hint)} ${l.ext?'↗':'→'}</small></a>`).join('')}</div></div>`:'';
  const rulesPanel=`<div class="panel"><div class="eyebrow">Règlement sportif</div><h2 style="margin-top:4px">Format &amp; Barème</h2>`
    +(ev.data?.eventInfo?.sportingStructured?'':`<p class="note">${renderEventRichText(infoObj.formatText)}</p>`)
    +(sportingRows.length?`<ul class="ev-spec-list">${sportingRows.map(row=>`<li><span>${esc(row.label)}</span><b>${renderEventRichText(row.value)}</b></li>`).join('')}</ul>`:`<p class="note">Aucune ligne de règlement sportif configurée.</p>`)
    +`</div>`;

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
    calRows.push(`<div class="ev-cal-row done"><div class="ev-cal-num">M${r.number}</div><div><b>${roundNameFor(r.date,ev)?esc(roundNameFor(r.date,ev))+'</b> <span class="muted">· '+esc(r.track)+'</span><b>':esc(r.track)}</b> &nbsp; <span class="muted">· ${roundFormatSummary(r.date,ev)?esc(roundFormatSummary(r.date,ev))+' · ':''}${esc(fmtLbl)}</span><div class="muted" style="margin-top:2px">${date(r.date)}${winTxt?` &nbsp;·&nbsp; <span style="color:#3b6341;font-weight:700;display:inline-flex;align-items:center;gap:4px">${winTxt}</span>`:''}</div></div><div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end"><button type="button" class="btn secondary small" onclick="openEventRoundResult(${idx})">Résultats →</button>${replayLinks}</div></div>`);
  });
  plannedExtras.forEach((p,idx)=>{
    const mNum=rs.length+idx+1;
    calRows.push(`<div class="ev-cal-row"><div class="ev-cal-num">M${mNum}</div><div><b>${roundNameFor(p.date,ev)?esc(roundNameFor(p.date,ev))+'</b> <span class="muted">· '+esc(p.track)+'</span><b>':esc(p.track)}</b> &nbsp; <span class="muted">· ${p.format?esc(p.format)+' · ':''}${p.choice&&!p.choice.chosen?'Au choix des pilotes':'Programmée'}</span><div class="muted" style="margin-top:2px">${date(p.date)}</div>${roundChoiceChips(p.choice,ev)}</div><div><span class="tag" style="background:#efe6d0;color:#6d726c">À VENIR</span></div>${roundPollSlot(p.choice,ev)}</div>`);
  });

  // Un long calendrier prend toute la largeur, sous les colonnes, avec ses manches sur deux colonnes.
  const wideCalendar=calRows.length>4||plannedExtras.some(p=>p.choice);
  const calendarPanel=`<div class="panel${wideCalendar?' ev-cal-wide':''}"><div class="eyebrow">Programme de la saison</div><h2 style="margin-top:4px">Calendrier des manches</h2>${calRows.length?`<div class="ev-cal-list">${calRows.join('')}</div>`:`<p class="note">Aucune manche programmée ou importée pour l'instant.</p>`}</div>`;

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
    podiumPanel=`<div class="panel"><div class="eyebrow">Inscriptions &amp; Départ</div><h2 style="margin-top:4px">Événement à venir</h2><div data-practice-times="${esc(ev.slug||currentSlug||'')}" hidden></div><p class="note" data-practice-empty>Aucune session n'a encore été disputée sur cet événement. Dès que la première manche sera importée, le podium provisoire, les résultats et les fiches pilotes apparaîtront automatiquement ici.</p><div style="margin-top:16px"><a class="btn" href="${esc(infoObj.discordUrl||'https://discord.gg/kDZXwRgRS')}" target="_blank" rel="noopener">Rejoindre sur Discord ↗</a></div></div>`;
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
  const columns=eventHomeColumns({
    briefing:{html:briefingPanel,height:160+textHeightEstimate(infoObj.briefing,88)},
    rules:{html:rulesPanel,height:115+sportingRows.reduce((sum,row)=>sum+20+18*Math.ceil((row.label.length+row.value.length)/52),0)},
    links:{html:linksPanel,side:'right',height:115+65*linksArr.length},
    podium:{html:podiumPanel,side:'right',height:270},
    calendar:wideCalendar?null:{html:calendarPanel,side:'left',height:115+62*Math.max(1,calRows.length)}
  });
  return `<div class="ev-home-wrap"><div class="ev-home-poster">${posterBlock}${adminPosterHint}</div>${kpisHtml}${columns}${wideCalendar?calendarPanel:''}${entrantsPanel}${servicesPanel}</div>`;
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
// Bandes GDSP du titre d'événement : même dessin que GDSP_STRIPES de mobile/mobile.js.
const GDSP_STRIPES='<svg class="gdsp-stripes" viewBox="0 0 170 200" aria-hidden="true" focusable="false"><path d="M60 0h22L12 200H-10z" fill="#c8352a"/><path d="M90 0h20L40 200H20z" fill="#e99a2c"/><path d="M118 0h20L68 200H48z" fill="#f4ecd8" opacity=".85"/><path d="M146 0h24L100 200H76z" fill="#1d7a73"/></svg>';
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
    +`<div class="ev-banner">${GDSP_STRIPES}<div><div class="ev-banner-kicker">${badgeHtml}<span style="font-size:11px;letter-spacing:1.8px;color:#d7a347;font-weight:700;text-transform:uppercase">Espace événement GDSP</span></div><h1>${esc(ev.name)}</h1><div class="ev-banner-meta">${rs.length?`${rs.length} manche(s) importée(s) · ${ds.length} pilote(s) engagé(s)`:'Saison en préparation · Inscriptions sur l’accueil de l’événement'} · Coefficient Global ×${formatGlobalCoef(cfg.globalCoef??eventKindMeta(ev.kind).coef)}</div></div>`
    +`</div>`
    +`<div class="ev-subtabs ev-primary-tabs" aria-label="Rubriques de l’événement">`
    +`<button type="button" class="ev-subtab ${activeGroup==='accueil'?'active':''}" onclick="setEventSubTab('event')">Accueil <span class="ev-subtab-badge">Affiche &amp; Infos</span></button>`
    +`<button type="button" class="ev-subtab ${activeGroup==='resultats'?'active':''}" onclick="setEventSubTab('classement')">Résultats <span class="ev-subtab-badge">${rs.length} M.</span></button>`
    +`<button type="button" class="ev-subtab ${activeGroup==='media'?'active':''}" onclick="setEventSubTab('replay')">Médias <span class="ev-subtab-badge">Replay &amp; Galerie</span></button>`
    +commTabHtml
    +`</div>`
    +`<div class="ev-subtabs ev-secondary-tabs" aria-label="Sous-rubriques ${activeGroup==='resultats'?'Résultats':activeGroup==='media'?'Médias':'Accueil'}">`
    +(activeGroup==='accueil'
      ?`<span class="ev-secondary-label">Accueil</span><button type="button" class="ev-subtab ${activeSub==='event'?'active':''}" onclick="setEventSubTab('event')">Accueil</button><button type="button" class="ev-subtab ${activeSub==='pilotes'?'active':''}" onclick="setEventSubTab('pilotes')">Pilotes <span class="ev-subtab-badge">${eventDrivers().length}</span></button><button type="button" class="ev-subtab ${activeSub==='voiture'?'active':''}" onclick="setEventSubTab('voiture')">Voiture <span class="ev-subtab-badge">${esc(carTabBadge())}</span></button><button type="button" class="ev-subtab ${activeSub==='circuit'?'active':''}" onclick="setEventSubTab('circuit')">Circuit <span class="ev-subtab-badge">${esc(circuitBadgeLabel())}</span></button>`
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
// Fiche d'un circuit qui n'est plus dans la manche de sa date (circuit
// remplacé ou retiré dans Gérer les manches) : elle n'est plus affichée.
function staleCircuitFiche(row,data){
  if(!row||typeof row!=='object')return false;
  const d=String(row.date||'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(d))return false;
  const cal=(data&&eventContext&&data===eventContext.data&&customCalendar)||(data&&data.customCalendar)||null;
  const tracks=calendarRoundTracks(cal&&cal[d]);if(!tracks.length)return false;
  const tid=String(row.localTrackId||row.trackId||row.driverFolder||'').toLowerCase();if(!tid)return false;
  return !tracks.some(t=>String(t.trackId||'').toLowerCase()===tid);
}
function importedCircuitRounds(){
  const d = (eventContext && eventContext.data) || {};
  const list = d.circuitRounds;
  return Array.isArray(list) ? list.filter(r => r && typeof r === 'object' && r.name && !staleCircuitFiche(r, d)) : [];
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
// Option de manche au choix que représente une fiche Circuit (null sinon).
function circuitChoiceOf(r){
  const day=String(r&&r.date||'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return null;
  const choice=roundChoiceFor(day);if(!choice)return null;
  const tid=String(r.trackId||r.localTrackId||r.driverFolder||'').toLowerCase(),lid=String(r.layoutId||r.localLayoutId||'').toLowerCase();
  const opt=choice.options.find(o=>o.trackId.toLowerCase()===tid&&(!lid||!o.layoutId||o.layoutId.toLowerCase()===lid))||choice.options.find(o=>o.trackId.toLowerCase()===tid);
  return opt?{choice,opt,state:choice.states[opt.key]||'open'}:null;
}
const CIRCUIT_CHOICE_STATE={open:'Au choix',chosen:'Retenue',dropped:'Non retenue',out:'Hors parcours'};
// Format court comme sur l'affiche : « 3 × 20 minutes » → 3×20, « 1 × 1 heure » → 1h00.
function shortRoundFormat(f){
  const v=String(f||'').trim();if(!v)return '';
  const m=v.match(/^(\d+)\s*[×x]\s*(\d+)\s*(min|minutes?|h|heures?)\b/i);
  if(!m)return v.length>14?v.slice(0,13)+'…':v;
  return /^h/i.test(m[3])?(m[1]==='1'?m[2]+'h00':m[1]+'×'+m[2]+'h'):m[1]+'×'+m[2];
}
function circuitRoundFormat(r){
  return r&&r.date?trackFormatFor(String(r.date).slice(0,10),r.trackId||r.localTrackId||r.driverFolder,r.layoutId||r.localLayoutId):'';
}
// Programme du championnat façon affiche : une ligne par manche, une carte par
// circuit (options côte à côte), badge de format, « Ouvre 4A · 4B » sous l'option.
function circuitChoiceTree(rounds,idx){
  const groups=[];
  rounds.forEach((r,i)=>{let g=groups.find(x=>x.round===r.round);if(!g){g={round:r.round,label:r.label,items:[]};groups.push(g);}g.items.push({r,i,c:circuitChoiceOf(r)});});
  if(!groups.some(g=>g.items.some(it=>it.c)))return '';
  const byCode=(a,b)=>String(a.c?.opt.code||'').localeCompare(String(b.c?.opt.code||''),'fr',{numeric:true});
  const num=label=>String(label||'').replace(/^M/i,'');
  const rows=groups.map((g,gi)=>{
    g.items.sort(byCode);
    const cards=g.items.map(it=>{
      const st=it.c?it.c.state:(it.r.status==='done'?'done':'single');
      const code=it.c&&it.c.opt.code?it.c.opt.code:num(g.label);
      const fmt=circuitRoundFormat(it.r),short=shortRoundFormat(fmt);
      const where=[it.r.country,it.r.city].map(v=>String(v||'').trim()).find(v=>v&&!/^à confirmer$/i.test(v))||'';
      const next=it.c&&it.c.opt.next.length?'Ouvre '+it.c.opt.next.join(' · '):'';
      const tag=it.c?CIRCUIT_CHOICE_STATE[it.c.state]:(it.r.status==='done'?'Disputée':'');
      return `<button type="button" class="cir-prog-card is-${st}${it.i===idx?' selected':''}" onclick="setCircuitRound(${it.i+1})" title="${esc(it.r.name)}${fmt?' · '+esc(fmt):''}">`
        +`<span class="cir-prog-head"><b>Manche ${esc(code)}</b>${tag?`<em>${esc(tag)}</em>`:''}</span>`
        +`<span class="cir-prog-body"><span class="cir-prog-name"><b>${esc(it.r.shortName||it.r.name)}</b>${where?`<small>${esc(where)}</small>`:''}</span>${short?`<span class="cir-prog-fmt" aria-label="Format ${esc(fmt)}">${esc(short)}</span>`:''}</span>`
        +`<span class="cir-prog-foot">${esc(circuitDateLabel(it.r))}${next?' · '+esc(next):''}</span></button>`;
    }).join('');
    return `<div class="cir-prog-row${g.items.length>1?' is-choice':''}">${g.items.some(it=>it.c)&&g.items.length>1?`<div class="cir-prog-choice">${esc(g.label)} · ${g.items.some(it=>it.c&&it.c.state==='chosen')?'circuit retenu':'au choix des pilotes'}</div>`:''}<div class="cir-prog-cards">${cards}</div></div>${gi+1<groups.length?'<div class="cir-prog-arrow" aria-hidden="true">▼</div>':''}`;
  }).join('');
  return `<div class="cir-prog"><div class="cir-prog-title"><span class="eyebrow">Programme du championnat</span><small>Format de course : 3×20, 2×30 ou 1h00 · « Ouvre » : options possibles à la manche suivante</small></div>${rows}</div>`;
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
  // Manche au choix : un seul bloc, une option par circuit (code de l'affiche, état).
  const choiceGroupDone = new Set();
  const calendar = rounds.map((r, i) => {
    const info = circuitChoiceOf(r);
    if (info) {
      if (choiceGroupDone.has(r.round)) return '';
      choiceGroupDone.add(r.round);
      const opts = rounds.map((x, j) => ({ x, j, c: circuitChoiceOf(x) })).filter(o => o.x.round === r.round && o.c).sort((a, b) => String(a.c.opt.code || '').localeCompare(String(b.c.opt.code || ''), 'fr', { numeric: true }));
      const head = info.choice.chosen ? 'circuit retenu' : 'au choix des pilotes';
      return `<div class="cir-round-group"><div class="cir-round-group-head"><b>${esc(r.label)}</b> · ${esc(head)} · ${esc(circuitDateLabel(r))}</div><div class="cir-round-group-opts">`
        + opts.map(o => `<button type="button" class="cir-round-opt is-${o.c.state}${o.j === idx ? ' selected' : ''}" onclick="setCircuitRound(${o.j + 1})" title="${esc(o.x.name)}"><b>${esc(o.c.opt.code || r.label)}${shortRoundFormat(circuitRoundFormat(o.x)) ? ` <i class="cir-pill-fmt">${esc(shortRoundFormat(circuitRoundFormat(o.x)))}</i>` : ''}</b><span>${esc(o.x.shortName || o.x.name)}</span><span class="cir-round-state">${esc(CIRCUIT_CHOICE_STATE[o.c.state])}</span></button>`).join('')
        + `</div></div>`;
    }
    const cls = ['cir-round-pill',
      r.status === 'done' ? 'done' : 'next',
      i === idx ? 'selected' : ''].filter(Boolean).join(' ');
    const peers = rounds.filter(item => item.round === r.round);
    const peerLabel = peers.length > 1 ? `${r.label} · ${peers.indexOf(r) + 1}/${peers.length}` : r.label;
    return `<button type="button" class="${cls}" onclick="setCircuitRound(${i + 1})" title="${esc(r.name)}">`
      + `<b>${esc(peerLabel)}${shortRoundFormat(circuitRoundFormat(r)) ? ` <i class="cir-pill-fmt">${esc(shortRoundFormat(circuitRoundFormat(r)))}</i>` : ''}</b><span>${esc(r.shortName || r.name)}</span>`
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
    ['Coordonnées GPS', round.gps || 'Non communiquées'],
    ['Places aux stands',round.pitboxes||'—'],
    ['Lieu',[round.city,round.country].filter(Boolean).join(', ')||'—'],
    ['Largeur',/^\d+(?:[.,]\d+)?$/.test(round.width)?round.width+' m':round.width||'—'],
    ['Auteur du mod', round.author || 'Non communiqué']
  ];
  const ficheFormat = round.date ? trackFormatFor(round.date, round.trackId || round.localTrackId || round.driverFolder, round.layoutId || round.localLayoutId) : '';
  if (ficheFormat) heroMeta.push(['Format', ficheFormat]);
  const statusChip = `<span class="cir-status ${isDone ? 'done' : ''}">${circuitStatusLabel(round)}</span>`;
  // Manche au choix : les autres options de la manche, pour comparer, et le sondage s'il est ouvert.
  const heroChoice = circuitChoiceOf(round);
  const choiceCompare = heroChoice ? (() => {
    const opts = rounds.map((x, j) => ({ x, j, c: circuitChoiceOf(x) })).filter(o => o.x.round === round.round && o.c).sort((a, b) => String(a.c.opt.code || '').localeCompare(String(b.c.opt.code || ''), 'fr', { numeric: true }));
    const val = (x, key) => key === 'len' ? (x.lengthStr || (x.officialLengthM ? nb(x.officialLengthM, 0) + ' m' : '—')) : key === 'pits' ? (x.pitboxes || '—') : (trackFormatFor(x.date, x.trackId || x.localTrackId || x.driverFolder, x.layoutId || x.localLayoutId) || '—');
    return `<div class="cir-panel cir-choice-compare"><div class="eyebrow">${esc(round.label)} · ${heroChoice.choice.chosen ? 'circuit retenu' : 'au choix des pilotes'}</div><h3>Comparer les options</h3>`
      + `<div class="table-wrap"><table><thead><tr><th>Option</th><th>Circuit</th><th>Longueur</th><th>Stands</th><th>Format</th><th>État</th></tr></thead><tbody>`
      + opts.map(o => `<tr class="is-${o.c.state}${o.j === idx ? ' is-current' : ''}"><td><b>${esc(o.c.opt.code || '—')}</b></td><td>${o.j === idx ? `<b>${esc(o.x.name)}</b>` : `<button type="button" class="link-btn" onclick="setCircuitRound(${o.j + 1})">${esc(o.x.name)}</button>`}</td><td>${esc(val(o.x, 'len'))}</td><td>${esc(val(o.x, 'pits'))}</td><td>${esc(val(o.x, 'fmt'))}</td><td>${esc(CIRCUIT_CHOICE_STATE[o.c.state])}</td></tr>`).join('')
      + `</tbody></table></div>${roundPollSlot(heroChoice.choice)}</div>`;
  })() : '';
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

  return technicalNotice+circuitChoiceTree(rounds,idx)+`<div class="cir-roundbar">${calendar}</div>`
    + (variantButtons?`<div class="cir-toolbar">${variantButtons}</div>`:'')
    + `<div class="cir-hero cir-hero-photo" style="${heroStyle}">`
      + `<div class="cir-hero-txt"><div>`
        + `<div class="cir-kicker"><span class="cir-flag">${esc(round.label)}</span>${statusChip}<span class="cir-eyebrow">${heroChoice?esc((heroChoice.opt.code?'Option '+heroChoice.opt.code+' · ':'')+(heroChoice.state==='open'?'au choix des pilotes':CIRCUIT_CHOICE_STATE[heroChoice.state].toLowerCase())):[round.city||round.country,round.country].filter((v,i,a)=>v&&a.indexOf(v)===i).map(esc).join(' · ')}${round.year ? ' · ' + esc(round.year) : ''}</span></div>`
        + `<h2>${esc(round.name)}</h2>`
        + `<div class="cir-hero-sub">${esc(round.layout)} · ${round.direction === 'clockwise' ? 'sens horaire' : 'sens anti-horaire'}</div>`
        + `<dl class="cir-hero-meta">${heroMeta.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`
      + `</div>`
      + `<div class="cir-hero-actions"><button type="button" class="btn" onclick="setCircMode('corners')">Track guide &amp; virages</button>`
        + `<span class="cir-date-chip"><i>${isDone ? 'Course' : 'Cal.'}</i> ${esc(circuitDateLabel(round))}</span>${winnerLine}</div>`
      + `</div>`
      + `<div class="cir-map-badge">${circuitMap(round, activeProfile, 'corners', { compact: true })}<span>${esc(round.label)} · ${esc(round.shortName)}</span></div>`
    + `</div>`
    + choiceCompare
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
    ?rows.map((x,i)=>`<tr><td class="pos">${String(i+1).padStart(2,'0')}</td><td>${driverFlag(x.id)}<b>${esc(x.name)}</b>${x.pitStart?` <span class="tag" title="${esc(x.validLaps??0)} tours valides">Départ des stands</span>`:''}</td><td>${esc(x.team)||'—'}</td><td>${x.laps??'—'}</td><td>${fmt(x._adjustedBest??x.best)}</td>${penaltyCell(x)}${pointsCell(x)}</tr>`)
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
  ctx.fillText(trunc(String(card.title||'Gentlemen Drivers Project').toUpperCase(),52),titleX,82);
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
  ctx.fillText(trunc(card.footerBoxSub||'gdsp.duckdns.org · Gentlemen Drivers Project',54),60,618);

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
  const eventTitle=String(eventContext?.name||'Gentlemen Drivers Project');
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
    footerBoxSub:'gdsp.duckdns.org · Gentlemen Drivers Project',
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
  const eventTitle=String(eventContext?.name||'Gentlemen Drivers Project');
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
    footerBoxSub:'gdsp.duckdns.org · Gentlemen Drivers Project',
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
    footerBoxSub:'gdsp.duckdns.org · Gentlemen Drivers Project',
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
        // Qualification étalée sur plusieurs jours : tours valides et départ des stands.
        if(Number.isFinite(r.validLaps))rr.validLaps=r.validLaps;
        if(r.pitStart)rr.pitStart=true;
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
  // Clés ajoutées depuis (2e affiche, mise en page, classement par rang, formats
  // par manche) : sans elles, une sauvegarde des résultats les effacerait.
  if(baseData.posterImage2)payload.posterImage2=baseData.posterImage2;
  for(const key of ['eventTheme','posterLayout','rankRanking','roundChoices','roundFormats','roundNames','trackFormats','qualifyingWindow'])if(baseData[key]&&typeof baseData[key]==='object'&&!Array.isArray(baseData[key]))payload[key]=baseData[key];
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


// Onglets atteignables par un lien direct /admin?tool=… (mêmes entrées que le
// menu Administration) : les liens partagés n'ouvrent que ces écrans connus.
const ADMIN_LINK_TOOLS=['desk','general','telemetry','race-control'];
// Lit /admin?tool=race-control et renvoie l'onglet demandé, sinon ''. L'ancien
// onglet « servers » est remplacé par GDSP Race Control.
function adminToolFromQuery(search){
  try{
    const value=new URLSearchParams(String(search||'')).get('tool');
    return value==='servers'?'race-control':ADMIN_LINK_TOOLS.includes(value)?value:'';
  }catch(_){return '';}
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
function exclusionsStatus(){
  return globalExclusionsWarning?`<div class="panel" role="alert"><p>${esc(globalExclusionsWarning)}</p><button class="btn secondary" onclick="loadGlobalHidden().then(()=>render())">Relire le serveur</button>${adminAuth?'<button class="btn secondary" onclick="saveGlobalHidden().then(()=>render())">Réessayer la sauvegarde locale vers le serveur</button>':''}</div>`:'';
}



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
function getEventPoster2(evOrCtx){
  const v=evOrCtx&&evOrCtx.data&&evOrCtx.data.posterImage2;
  return isSafePosterSrc(v)?v.trim():'';
}
function eventPosterLayout(evOrCtx){
  const raw=(evOrCtx&&evOrCtx.data&&evOrCtx.data.posterLayout)||{};
  const size=Math.round(Number(raw.size));
  return {size:Number.isFinite(size)?Math.min(100,Math.max(30,size)):100,align:['left','center','right'].includes(raw.align)?raw.align:'center',side:raw.side==='left'?'left':'right'};
}
// Deux affiches côte à côte : chaque image prend une largeur proportionnelle à
// son format, pour que les deux aient la même hauteur.
function fitPosterPair(img){
  const w=img&&img.naturalWidth,h=img&&img.naturalHeight;
  if(w&&h&&img.style)img.style.flexGrow=String(w/h);
}
function renderEventPosterBlock(){
  const src=getEventPoster(eventContext);
  if(!src)return '';
  const name=eventContext&&eventContext.name;
  const alt=name?`Affiche — ${name}`:"Affiche de l'événement";
  const src2=getEventPoster2(eventContext),lay=eventPosterLayout(eventContext);
  const margin=lay.align==='left'?'margin-left:0;margin-right:auto':lay.align==='right'?'margin-left:auto;margin-right:0':'margin-left:auto;margin-right:auto';
  const style=`width:${lay.size}%;${margin}`;
  const img=(s,a)=>`<img class="event-poster-img" src="${esc(s)}" alt="${esc(a)}" onload="fitPosterPair(this)" onclick="openPosterLightbox(this.src,this.alt)">`;
  if(src2){
    const alt2=name?`Affiche 2 — ${name}`:"Deuxième affiche de l'événement";
    return `<div class="event-poster-wrap event-poster-duo" style="${style}"><div class="event-poster-row${lay.side==='left'?' rev':''}">${img(src,alt)}${img(src2,alt2)}</div><span class="event-poster-hint">🔍 Cliquer pour agrandir</span></div>`;
  }
  return `<div class="event-poster-wrap" style="${style}"><img class="event-poster-img" src="${esc(src)}" alt="${esc(alt)}" onclick="openPosterLightbox(this.src,this.alt)"><span class="event-poster-hint">🔍 Cliquer pour agrandir</span></div>`;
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

// Durée d'une qualification écrite parmi les formats de manche (« 15 minutes qualif »), sinon ''.
function qualifyingFromFormat(value){
  const text=String(value||'').trim();if(!/qualif/i.test(text))return '';
  const rest=text.replace(/\(?(?:de\s+)?qualif[a-zà-ÿ]*\.?\)?/gi,'').replace(/^[\s:·–-]+|[\s:·–-]+$/g,'');
  return /^\d+\s*(?:min(?:ute)?s?|mn|h(?:eure)?s?|tours?)$/i.test(rest)?rest:'';
}
// Format de qualification du règlement ; à défaut, celui rangé dans les formats de manche par un ancien réglage.
function sportingQualifying(st){
  if(typeof st?.qualifying==='string')return st.qualifying.trim().slice(0,100);
  return (Array.isArray(st?.formats)?st.formats:[st?.standard,st?.long]).map(qualifyingFromFormat).find(Boolean)||'';
}
function structuredRulesRows(ev,info,cfg){
  const st=ev?.data?.eventInfo?.sportingStructured;if(!st||typeof st!=='object')return null;
  // Formats du règlement, puis ceux attribués aux manches ou aux circuits du calendrier (sans doublon).
  const seen=new Set(),formats=[],addFormat=v=>{const f=cleanFormat(v),key=formatKey(f);if(!f||f==='Aucune'||qualifyingFromFormat(f)||seen.has(key))return;seen.add(key);formats.push(f);};
  (Array.isArray(st.formats)?st.formats.slice(0,6):[st.standard,st.long]).forEach(addFormat);
  for(const map of [ev.data.roundFormats,ev.data.trackFormats])if(map&&typeof map==='object'&&!Array.isArray(map))Object.values(map).slice(0,60).forEach(addFormat);
  const raw=ev.data.eventInfo, format=formats.slice(0,8).join(' · ');
  const rows=[{label:'Événement',value:eventKindMeta(ev.kind).label},{label:'Voiture',value:raw.car||info.car}];
  const qualifying=sportingQualifying(st);
  if(qualifying)rows.push({label:'Qualification',value:qualifying});
  if(format)rows.push({label:'Manche',value:format});
  rows.push({label:'Distribution des points',value:(cfg.pointsScale||DEFAULT_POINTS.pointsScale).join(' - ')},{label:'Manche à course unique',value:cfg.doubleLongRaces!==false?'Points doublés (×2)':'Barème standard'},{label:'Bonus Pole Qualif',value:cfg.polePoints?'+'+cfg.polePoints+' point(s)':'Aucun'},{label:'Meilleur Temps en course',value:cfg.fastestLapPoints?'+'+cfg.fastestLapPoints+' point(s)':'Aucun'});
  const isLola=['lola-t290-gdsp-championnat-2026','lola-t290-2026'].includes(ev.slug);
  rows.push({label:'Règle Joker',value:!jokerEnabledFor(ev,cfg)?'Sans Joker':isLola?'1 pire manche décomptée':Number(cfg.jokerCount)>0?cfg.jokerCount+' meilleures manches':'Toutes les manches'});
  const clean=arr=>(Array.isArray(arr)?arr:[]).slice(0,12).filter(r=>r&&typeof r==='object').map(r=>({label:String(r.label||'').trim().slice(0,100),value:String(r.value||'').trim().slice(0,500)})).filter(r=>r.label||r.value);
  rows.push(...clean(st.extra));
  if(st.free&&typeof st.free==='object')for(const r of clean(st.free.rows))rows.push({label:(String(st.free.title||'Rubrique libre').trim()+' · '+r.label).slice(0,150),value:r.value});
  return rows;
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

// Les traductions appartiennent à l'événement, pas au catalogue ni au mod.
function sheetTextKey(kind,row){
  return kind+':'+(kind==='car'?row.id:(row.driveFolderId||row.id||row.name));
}
function sheetDescription(kind,row){
  return eventContext?.data?.sheetTranslations?.[sheetTextKey(kind,row)]||row.description||'';
}
let eventSheetTab='settings',adminCircuitBase=null,adminCircuitError='';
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
  const usage=(label,stats)=>`<div><b>${label} · ${stats.total} ${stats.total>1?'différents':'différent'}</b><span>${stats.top.length?stats.top.map((item,i)=>`${i+1}. ${esc(item.name)} · ${item.count} course${item.count>1?'s':''}${item.inferred?' · estimation':''}`).join('<br>'):'Aucune donnée disponible'}${stats.unknown?`<br><small>Données incomplètes · ${stats.unknown} course${stats.unknown>1?'s':''} non identifiée${stats.unknown>1?'s':''}</small>`:''}</span></div>`;
  const rivals=data.rivals.filter(x=>x.close>0).slice(0,5).map(x=>`<div class="global-rival"><div>${ranked.has(x.id)?`<button class="pilot-directory-link" data-pid="${esc(x.id)}" onclick="globalDriverId=this.dataset.pid;go('gpilote')">${esc(x.name)}</button>`:`<b>${esc(x.name)}</b>`}<small>${x.close} arrivée(s) à 2 places ou moins · ${x.common} course(s) terminée(s) ensemble</small></div><span><b>${x.ahead}</b> devant · <b>${x.behind}</b> derrière${x.ties?' · '+x.ties+' ex æquo':''}</span></div>`).join('');
  return `<div class="section-head"><div><div class="eyebrow">Toutes compétitions admissibles</div><h2>Palmarès &amp; rivaux</h2></div></div><div class="global-highlights-grid"><section class="panel"><div class="eyebrow">Courses enregistrées</div><h3>Palmarès personnel</h3><div class="global-achievements">${achievement('Première victoire enregistrée',data.firstWin)}${achievement('Premier podium enregistré',data.firstPodium)}${usage('Voitures les plus utilisées',data.cars)}${usage('Circuits les plus fréquentés',data.tracks)}<div><b>Meilleure série podiums</b><span>${data.bestPodium} course(s) consécutive(s)</span></div><div><b>Meilleure série top 5</b><span>${data.bestTop} course(s) consécutive(s)</span></div></div></section><section class="panel"><div class="eyebrow">Face-à-face</div><h3>Arrivées les plus proches</h3><p class="note">Courses terminées par les deux pilotes après décisions Commission. Classés selon le nombre d’arrivées à 2 places ou moins ; cela ne confirme pas une bataille en piste.</p>${rivals||'<p class="note">Pas encore d’arrivée à 2 places ou moins avec un autre pilote.</p>'}</section></div><details class="note"><summary>À propos des données</summary>Les estimations utilisent les engagements ou une voiture unique configurée pour l’événement. Elles ne confirment pas la voiture réellement conduite. Les abandons comptent pour les voitures et circuits, mais interrompent les séries.</details>`;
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
    return `${head('global',esc(pilot.name),'Fiche pilote')}<button class="btn secondary" onclick="go('annuaire')">← Tous les pilotes</button> ${myDriverButton(pilot.id,pilot.name)}${driverCoachTabs(pilot.id,`<div class="panel"><h2>Participations</h2><p class="note">Pas encore classé au classement pilotes.</p>${table(['Date','Événement','Circuit','Session','Meilleur tour'],entries)}</div>`)}`;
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
  return `<div class="drv-topbar"><button class="btn secondary" onclick="go('global')">← Retour au classement pilotes</button>${myDriverButton(id,r.name)}<div class="drv-quick-switch"><span class="label">Fiche pilote Global</span><select aria-label="Choisir un pilote Global" onchange="globalDriverId=this.value;render()">${ratings.map(x=>`<option value="${esc(x.id)}" ${x.id===id?'selected':''}>${esc(x.name)}</option>`).join('')}</select></div></div>
    <div class="drv-hero"><div class="drv-hero-id"><div class="drv-hero-eyebrow">GLOBAL GDSP · TOUS ÉVÉNEMENTS</div><div class="drv-id-main"><div class="drv-roundel drv-roundel-txt">${esc(initials)}</div><div><h1>${driverFlag(id)}${esc(r.name)}</h1><div class="drv-team-line">${[driverNationality(id)?countryLabel(driverNationality(id)):'','Profil inter-événements · Classement pilotes'].filter(Boolean).join(' · ')}</div></div></div><div class="drv-hero-stamps"><span class="drv-global-stamp"><strong>${races.length}</strong><span>courses<br>enregistrées</span></span><span class="drv-global-stamp"><strong>${esc(levelLabels[r.level]||'')}</strong><span class="drv-global-stamp-score">${r.score.toFixed(0)} / 100</span></span></div></div>
    <div class="drv-hero-car drv-global-level"><div class="drv-car-head"><span class="label">Niveau GLOBAL ${gdspTip(PROFILE_TIPS.niveauGlobal,'gdsp-tip-left')}</span><span class="drv-car-num">${esc(levelLabels[r.level]||'')}</span></div><div class="drv-car-stage">${levelBadge(r.level,180)}</div><div class="drv-car-foot"><span>Score <b>${r.score.toFixed(0)} / 100</b></span><span>Arrivée moy. ${gdspTip(PROFILE_TIPS.avgPos,'gdsp-tip-right')} <b>P${avgPos.toFixed(1)}</b></span></div></div></div>
${driverCoachTabs(id,`    <div class="drv-kpis drv-kpis-global">${kpi('Courses '+gdspTip(PROFILE_TIPS.courses,'gdsp-tip-left'),races.length,'Tous événements confondus')}${kpi('Meilleur '+gdspTip(PROFILE_TIPS.bestPos),'P'+bestPos,`${wins} victoire(s) · ${podiums} podium(s)`,'kpi-gold')}${kpi('Pos. moy. '+gdspTip(PROFILE_TIPS.avgPos),'P'+avgPos.toFixed(1),'Position moyenne en course')}${kpi('Δ départ '+gdspTip(PROFILE_TIPS.delta),signed(avgDelta!==null?avgDelta.toFixed(1):null),'Grille départ − position d’arrivée','kpi-green')}${kpi('Coll./course '+gdspTip(PROFILE_TIPS.collisions,'gdsp-tip-right'),avgColl.toFixed(1),'Contacts serveur enregistrés','kpi-red')}</div>
    ${globalProfileHighlightsHtml(id,ratings)}
    <div class="section-head"><div><div class="eyebrow">Évaluation GLOBALE</div><h2>Profil de performance &amp; rythme</h2></div></div>
    <div class="drv-perf-grid"><div class="panel"><div class="eyebrow">Quatre critères · un niveau</div><h2>Niveau et profil</h2>${bars}<p class="global-median-note">Trait vertical : médiane des pilotes classés Global, pilote affiché et profils provisoires inclus. La moitié des valeurs se situe à ce niveau ou en dessous, et l’autre à ce niveau ou au-dessus. Les axes sans données utilisent la valeur neutre 50. Aucun effet sur le score.</p>${globalProfileRaceStatsHtml(r,id)}</div>${rythmeHtml}</div>
    <section class="panel global-trend">${GDSPGlobalRating.profileTrendMarkup(GDSPGlobalRating.profileTrend(id,globalPerformanceRecords,{minRaces:GLOBAL_MIN_RACES,hidden:globalHidden}))}</section>
    <div class="section-head"><div><div class="eyebrow">Analyse</div><h2>Portrait inter-événements</h2></div></div>
    <div class="drv-portrait-grid">${portrait(positives,true)}${portrait(weaknesses,false)}</div>
    <div class="section-head"><div><div class="eyebrow">Carnet de route</div><h2>Historique toutes compétitions</h2></div><span class="muted">${races.length} départ(s)</span></div>
    <div class="panel driver-hist-wrap">${table(['Date','Événement','Circuit','Grille','Arr.',`Δ ${gdspTip(PROFILE_TIPS.delta)}`,`Coll. ${gdspTip(PROFILE_TIPS.collisions)}`,'Meilleur',`Δ rythme ${gdspTip(PROFILE_TIPS.sigma,'gdsp-tip-right')}`],raceRows)}</div>${globalRatingAudit(r)}${trueSkillPilotHtml(id)}`)}`;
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
// Outils d'administration (assets/site-admin.js) :
// chargés seulement quand la page Administration s'affiche, jamais pour un
// simple visiteur. Le fichier définit admin() et les fonctions de ses onclick.
const ADMIN_CODE_FILES=['/assets/site-admin.js?v=46'];
let adminCodePromise=null,adminCodeError='';
function loadAdminCode(){
  if(window.__gdspAdminCode)return Promise.resolve();
  if(adminCodePromise)return adminCodePromise;
  const load=src=>new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src=src;script.onload=resolve;
    script.onerror=()=>{script.remove();reject(new Error('Fichier introuvable : '+src.split('?')[0]))};
    document.head.appendChild(script);
  });
  adminCodePromise=Promise.all(ADMIN_CODE_FILES.map(load)).then(()=>{
    if(!window.__gdspAdminCode)throw new Error('Outils d’administration incomplets.');
    adminCodeError='';
  }).catch(error=>{adminCodePromise=null;adminCodeError=error.message||'Chargement impossible.';throw error});
  return adminCodePromise;
}
function retryAdminCode(){adminCodeError='';render();}
function adminView(){
  if(window.__gdspAdminCode)return admin();
  if(adminCodeError)return `<div class="panel" role="alert"><h2>Outils d’administration indisponibles</h2><p>${esc(adminCodeError)}</p><button class="btn" onclick="retryAdminCode()">Réessayer</button></div>`;
  loadAdminCode().then(()=>{if(page==='admin')render()},()=>{if(page==='admin')render()});
  return '<div class="panel"><p class="note">Chargement des outils d’administration…</p></div>';
}
function eventSubTabUrl(tab){return navUrl({page:tab,slug:(eventContext&&eventContext.slug)||currentSlug||''});}
function render(){
  renderView();
  navSync();
}
// Thème tiré de l'affiche : seulement sur les pages d'un événement qui l'a activé.
function applyEventTheme(){
  const body=document.body;if(!body||!body.classList)return;
  const T=typeof window!=='undefined'&&window.GDSPEventTheme;
  const vars=T&&isEventPage(page)&&eventContext?T.cssVars(eventContext.data&&eventContext.data.eventTheme):'';
  body.classList.toggle('ev-themed',!!vars);
  let tag=document.getElementById&&document.getElementById('ev-theme-vars');
  if(!vars){if(tag)tag.textContent='';return}
  if(!tag&&document.createElement&&document.head){tag=document.createElement('style');tag.id='ev-theme-vars';document.head.appendChild(tag)}
  if(tag)tag.textContent='body.ev-themed{'+vars+'}';
}
function renderView(){
  refreshEventLayout();
  applyEventTheme();
  // Keep landing metadata consistent after in-app navigation as well as direct loads.
  if(document.querySelector&&window.location){
    const isLanding=isEventPage(page)&&eventContext;
    const title=isLanding?eventContext.name+' | GDSP Assetto Corsa':'GDSP — Open et championnat Assetto Corsa historique & vintage';
    if(isLanding||page==='hub'||page==='accueil'){
      document.title=title;
      const description=document.querySelector('meta[name="description"]');
      if(description)description.content=isLanding?String(eventContext.data?.eventInfo?.briefing||'Calendrier et présentation de '+eventContext.name+' — Gentlemen Drivers Project.').slice(0,180):'GDSP : open et championnat Assetto Corsa, simracing historique et vintage. Retrouvez les calendriers, résultats et classements.';
      const canonical=document.querySelector('link[rel="canonical"]');
      if(canonical)canonical.href=new URL(isLanding?'/evenements/'+encodeURIComponent(eventContext.slug):'/',canonical.href).href;
    }
  }
  nav();
  if(backendError){
    const warning=`<div class="panel" role="alert"><h2>Connexion au serveur interrompue</h2><p>${esc(backendError)}</p><button class="btn secondary" onclick="retryBackend()">Réessayer</button><button class="btn secondary" onclick="go('admin')">Administration</button></div>`;
    app.innerHTML=warning+(page==='admin'?adminView():hub());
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
    app.innerHTML=globalDriverProfile();updateTableScrollHints();mountDriverCoach();return;
  }
  if(page==='hub'&&backendMulti){app.innerHTML=hub();updateTableScrollHints();startHomePhotos();fillMyDriverHome();return}
  // En mode multi, 'accueil' = LA PAGE D'ACCUEIL GDSP (hero 65/35, Règlements, Stats, Discord)
  if(page==='accueil'&&backendMulti){app.innerHTML=hub();updateTableScrollHints();startHomePhotos();fillMyDriverHome();return}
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
    if(page==='event'&&typeof GDSPPracticeTimes!=='undefined')GDSPPracticeTimes.mount(app);
    if((page==='event'||page==='circuit')&&currentSlug&&typeof GDSPRoundPoll!=='undefined'){const slug=currentSlug;GDSPRoundPoll.mount(app,slug,{next:'/evenements/'+slug+(page==='circuit'?'/circuit':''),onFinalized:()=>{if(currentSlug===slug)loadEvent(slug).then(()=>{if(page==='event'&&currentSlug===slug)render();}).catch(()=>{});}});}
    if(page==='circuit')circuitReplayMount();else circuitReplayLeave();
    return;
  }
  const renderers={accueil:home,global:()=>pilotNav('global')+globalRankingSync(),annuaire:pilotDirectory,trophees:hallOfFame,admin:adminView};
  app.innerHTML=(renderers[page]||home)();
  updateTableScrollHints();
}
// URL dédiée aux fiches Circuit et Voiture (lien direct et navigation Retour).

// ---------- BOOTSTRAP ----------
mountPilotAccount();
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
  // Session admin ou lien /admin : précharger les outils pendant le reste du démarrage.
  if(adminToken||(window.location&&['/admin','/mobile/admin'].includes(window.location.pathname)))loadAdminCode().catch(()=>{});
  await detectBackend();
  // Détection du live timing avant le premier rendu : sinon l'onglet LIVE
  // n'apparaît qu'après une navigation (l'utilisateur croit qu'il manque).
  await detectLiveTiming().catch(()=>{});
  // État courant du live timing (démo / direct / hors ligne), utilisé par la page
  // LIVE. Jamais bloquant : si l'appel échoue, le bouton LIVE de l'en-tête suffit.
  authFetch('/api/live/status',{cache:'no-store'}).then(r=>r.ok?r.json():null)
    .then(j=>{if(j&&j.status){window.__gdspLive=j;if(page==='hub'||page==='accueil')render()}})
    .catch(()=>{});

  let reloaded=null;
  if(backendMulti){
    // Sans vue à retrouver, on commence sur l'accueil GDSP. L'événement par
    // défaut est préchargé en arrière-plan pour que Résultats réponde vite.
    const last=localStorage.getItem('gdsp_last_event');
    if(last&&!events.some(e=>e.slug===last))localStorage.removeItem('gdsp_last_event');
    const target=events.find(e=>e.slug===last)||events.find(e=>e.kind==='championship')||events.find(e=>e.kind!=='archive')||events[0];
    if(adminToken&&!backendError){
      try{
        const auth=await apiGet('/api/admin/verify');
        const info=await auth.json().catch(()=>({}));
        if(!auth.ok||!info.ok)throw new Error('Session administrateur invalide');
        adminAuth=true;adminUser=info.user||'Direction de course';
      }catch(e){
        adminToken=null;adminAuth=false;adminUser='';
        localStorage.removeItem('gdsp_admin_token');sessionStorage.removeItem('gdsp_admin_token');
      }
    }
    // Un lien direct vers un événement reste prioritaire, même si une session
    // administrateur est ouverte (notamment depuis l'application mobile).
    const path=window.location?window.location.pathname:'/';
    // Actualiser garde la vue : le navigateur conserve l'état de l'entrée d'historique.
    // Sans état (site ouvert normalement), tout le monde arrive sur l'accueil, admin compris.
    const saved=window.history&&window.history.state;
    if(saved&&saved.v===1&&saved.page)reloaded=saved;
    const match=path.match(/^\/evenements\/([^/]+)(?:\/(circuit|voiture|replay|galerie))?\/?$/);
    if(match){
      try{
        const slug=decodeURIComponent(match[1]);await loadEvent(slug);page=match[2]||'event';
        if(reloaded&&reloaded.slug===slug&&(reloaded.page!=='admin'||adminAuth))navRestore(reloaded);
      }catch(error){return} // Preserve the server's error page rather than showing another event.
    }else if(reloaded&&!isEventPage(reloaded.page)&&!['hub','accueil'].includes(reloaded.page)&&(reloaded.page!=='admin'||adminAuth)){
      const slug=events.some(e=>e.slug===reloaded.slug)?reloaded.slug:target&&target.slug;
      if(slug&&!eventContext)await loadEvent(slug).catch(()=>{});
      navRestore(reloaded);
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
  // (/admin reste dans l'adresse quand on passe à Pilotes ou Hall of Fame : la vue l'emporte.)
  if(window.location&&(window.location.pathname==='/mobile/admin'||(window.location.pathname==='/admin'&&(!reloaded||reloaded.page==='admin')))){
    page='admin';
    const linkedTool=adminToolFromQuery(window.location.search);
    if(linkedTool)adminTab=linkedTool;
    if(window.location.pathname==='/mobile/admin'){
      document.body.classList.add('mobile-admin');
      const back=document.getElementById('mobile-admin-back');if(back)back.hidden=false;
    }
  }
  // Ces pages ont besoin des données de tous les événements.
  if(backendMulti&&['global','gpilote','annuaire','trophees'].includes(page))return go(page);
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
