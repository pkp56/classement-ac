const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/m2-c2.json'), 'utf8'));
const siteSource = require('./site-source').readSiteSource();
// index.html et sa feuille de style principale (anciennement en ligne dans la page).
const indexSource = fs.readFileSync(path.join(root, 'index.html'), 'utf8') + '\n' + fs.readFileSync(path.join(root, 'assets', 'site.css'), 'utf8');
const patchSource = fs.readFileSync(path.join(root, 'patches-v71.js'), 'utf8');

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}

function makeBrowser(extraEvents = [], extraFetch = null, browserOptions = {}) {
  const elements = new Map();
  const storage = new Map();
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, { id, innerHTML: '', textContent: '', style: {}, value: '' });
    return elements.get(id);
  };
  const priorRound = {
    date: '2026-09-09T21:37:00+02:00', track: 'mt-tremblant_69', type: 'QUALIFY',
    results: [], laps: [], events: []
  };
  const event = {
    slug: fixture.event.slug,
    name: 'International Series Lola T290 - GDSP - Championnat',
    kind: 'championship',
    points_config: fixture.event.points_config,
    updated_at: '2026-11-01T12:00:00Z',
    data: { sessions: [priorRound, ...fixture.sessions], penMap: { ...fixture.penMap }, manualDrivers: null, customCalendar: null }
  };
  // Comme le vrai /api/events : start_date / end_date = première / dernière date de session ou de calendrier.
  const listDates = ev => {
    const data = ev.data || {};
    const sess = (Array.isArray(data.sessions) ? data.sessions : []).map(x => String((x && x.date) || '').slice(0, 10)).filter(d => /^\d{4}-\d\d-\d\d$/.test(d));
    const cal = Object.keys(data.customCalendar && typeof data.customCalendar === 'object' ? data.customCalendar : {}).map(k => String(k).slice(0, 10)).filter(d => /^\d{4}-\d\d-\d\d$/.test(d));
    const days = [...sess, ...cal].sort();
    return { start_date: days.length ? days[0] : null, end_date: days.length ? days[days.length - 1] : null, event_date: days.length ? days[days.length - 1] : null };
  };
  const events = [
    {
      slug: event.slug, name: event.name, kind: event.kind,
      points_config: event.points_config, updated_at: event.updated_at, ...listDates(event)
    },
    ...extraEvents.map(ev => ({ ...listDates(ev), ...ev }))
  ];
  const calls = [];
  const sandbox = {
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    document: { getElementById, querySelectorAll() { return []; }, readyState: 'complete' },
    localStorage: {
      getItem(k) { return storage.has(k) ? storage.get(k) : null; },
      setItem(k, v) { storage.set(k, String(v)); },
      removeItem(k) { storage.delete(k); }
    },
    sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    fetch: async (url, opts = {}) => {
      calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
      if (extraFetch) {
        const custom = await extraFetch(url, opts);
        if (custom) return custom;
      }
      if (url === '/api/global-exclusions') return response({ ids: {} });
      if (url === '/api/global-drivers' && (!opts.method || opts.method === 'GET')) return response({ drivers: {} });
      if (url === '/api/layout-settings' && (!opts.method || opts.method === 'GET')) return response({});
      if (url === '/api/events') return response({ events });
      if (url === '/api/events/' + encodeURIComponent(event.slug)) return response(event);
      return response({ ok: true }, 200);
    },
    alert() {},
    scrollTo() {},
    prompt() { return '0'; },
    confirm() { return true; },
    setTimeout, clearTimeout, setInterval, clearInterval,
    AbortController, URL, URLSearchParams, Blob, Date, Math, Map, Set, Promise
  };
  Object.assign(sandbox, browserOptions);
  sandbox.window = sandbox;
  sandbox.gdspAuth = {fetch:(...args)=>sandbox.fetch(...args),session:async()=>({authenticated:!!browserOptions.authenticatedSession})};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root,'assets/global-rating.js'),'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root,'assets/entrant-roles.js'),'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root,'assets/event-car-filter.js'),'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root,'assets/trueskill-rating.js'),'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root,'assets/trueskill-gdsp.js'),'utf8'), sandbox);
  vm.runInContext(siteSource, sandbox);
  vm.runInContext(patchSource, sandbox);
  return { sandbox, getElementById, calls, storage };
}

test('moteur mobile : mêmes classements et points par session que le site PC', async () => {
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  const event=JSON.parse(vm.runInContext('JSON.stringify({slug:eventContext.slug,points_config:eventContext.pointsConfig,data:eventContext.data})',sandbox));
  const expected=JSON.parse(vm.runInContext(`JSON.stringify((()=>{const rows=calculate().sort((a,b)=>b.total-a.total||a.name.localeCompare(b.name));return {standings:rows.map(({id,total,joker,meritTotal})=>({id,total,joker,meritTotal})),points:rounds().map(r=>r.sessions.filter(s=>s.type==='QUALIFY'||s.type==='RACE').map(s=>Array.from(sessionPoints(s).entries())))};})())`,sandbox));
  const mobile={console,Map,Set,Date,Math,Promise};mobile.window=mobile;vm.createContext(mobile);
  vm.runInContext(fs.readFileSync(path.join(root,'mobile/results-engine.js'),'utf8'),mobile);
  vm.runInContext(patchSource,mobile);
  const result=mobile.gdspMobileResults.calculate(event);
  const actual=JSON.parse(JSON.stringify({standings:result.standings.map(({id,total,joker,meritTotal})=>({id,total,joker,meritTotal})),points:result.rounds.map(r=>r.sessions.map(s=>s.results.map(p=>[p.id,p.points])))}));
  assert.deepEqual(actual.standings,expected.standings);
  for(let i=0;i<actual.points.length;i++)for(let j=0;j<actual.points[i].length;j++){
    assert.deepEqual(Object.fromEntries(actual.points[i][j]),Object.fromEntries(expected.points[i][j]));
  }
});

test('moteur mobile : sanctions, changements de pilote et barème personnalisé restent identiques au PC', async () => {
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext(`eventContext.slug='test-cup'; eventContext.pointsConfig={pointsScale:[30,20,10],polePoints:2,doubleLongRaces:false,jokerCount:1};
    const firstRace=rounds()[1].sessions.findIndex(s=>s.type==='RACE');
    const ids=rounds()[1].sessions[firstRace].results.map(r=>r.id);
    penMap={['1:'+firstRace+':'+ids[0]]:{timeAdd:30},['1:'+firstRace+':'+ids[1]]:{dq:true},['1:'+firstRace+':'+ids[2]]:{dnf:true},['1:'+firstRace+':'+ids[3]]:{dns:true},['points:'+ids[0]]:{pointsAdd:-3}};
    sessions.forEach(s=>s.results.forEach(r=>{if(r.id===ids[0]){r.name='Nouveau Nom';r.team='Nouvelle équipe';}}));`,sandbox);
  const event=JSON.parse(vm.runInContext('JSON.stringify({slug:eventContext.slug,points_config:eventContext.pointsConfig,data:{sessions,penMap}})',sandbox));
  const before=JSON.stringify(event);
  const expected=JSON.parse(vm.runInContext(`JSON.stringify((()=>{const ds=calculate().sort((a,b)=>b.total-a.total||a.name.localeCompare(b.name));return {standings:ds.map(({id,name,team,total,joker,meritTotal})=>({id,name,team,total,joker,meritTotal})),sessions:rounds().map(r=>r.sessions.filter(s=>s.type==='QUALIFY'||s.type==='RACE').map(s=>s.results.map(p=>({id:p.id,comDQ:p.comDQ,comDNF:p.comDNF,comDNS:p.comDNS,finalTime:p.finalTime}))))};})())`,sandbox));
  const mobile={console,Map,Set,Date,Math,Promise};mobile.window=mobile;vm.createContext(mobile);
  vm.runInContext(fs.readFileSync(path.join(root,'mobile/results-engine.js'),'utf8'),mobile);vm.runInContext(patchSource,mobile);
  const out=mobile.gdspMobileResults.calculate(event);
  const actual=JSON.parse(JSON.stringify({standings:out.standings.map(({id,name,team,total,joker,meritTotal})=>({id,name,team,total,joker,meritTotal})),sessions:out.rounds.map(r=>r.sessions.map(s=>s.results.map(p=>({id:p.id,comDQ:p.comDQ,comDNF:p.comDNF,comDNS:p.comDNS,finalTime:p.finalTime}))))}));
  assert.deepEqual(actual,expected);assert.equal(JSON.stringify(event),before);
});

test('profils mobiles : copies des fonctions PC contrôlées et classements identiques', async () => {
  const mobileSource=fs.readFileSync(path.join(root,'mobile/profile-engine.js'),'utf8');
  for(const [start,end] of [['const FAULT_SIDE_Z=','// Encadré « Analyse du rythme'],['function globalLevelForScore(','function globalRatingStatus('],['function performanceRatings(){','function ratingCard('],['function eventGlobalWeight(','// ---------- Points config']]){
    const part=siteSource.slice(siteSource.indexOf(start),siteSource.indexOf(end));
    assert.ok(part.length>100&&mobileSource.includes(part),'La copie mobile doit suivre les règles PC : '+start);
  }
  const {sandbox}=makeBrowser();await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  const original=JSON.parse(vm.runInContext('JSON.stringify({slug:eventContext.slug,name:eventContext.name,kind:eventContext.kind,points_config:eventContext.pointsConfig,data:eventContext.data})',sandbox));
  // Plusieurs week-ends construits à partir de vraies sessions de fixture :
  // >= 5 courses, joker, poids, exclusion et sanctions Commission.
  const prototype=original.data.sessions.filter(s=>s.type==='RACE'||s.type==='QUALIFY');
  original.data.sessions=Array.from({length:6},(_,i)=>prototype.map(s=>({...s,date:`2026-${String(i+1).padStart(2,'0')}-10T${s.type==='RACE'?'21:00:00':'20:00:00'}Z`}))).flat();
  const id=original.data.sessions.find(s=>s.results.length).results[0].id;
  original.data.penMap={['0:1:'+id]:{timeAdd:3},['1:1:'+id]:{conduct:{version:1,reviewed:true,incidents:[{severity:'minor',returned:true}],reason:'Examen'}}};
  const other=JSON.parse(JSON.stringify(original));other.slug='test-cup';other.name='Cup';other.kind='cup';other.points_config={globalCoef:0.75};
  other.data.sessions=other.data.sessions.map(s=>({...s,date:s.date.replace('2026-','2025-')}));
  const excluded=JSON.parse(JSON.stringify(other));excluded.slug='fiesta';excluded.kind='fiesta';excluded.points_config={globalCoef:0};
  const all=[original,other,excluded],before=JSON.stringify(all);sandbox.testEvents=JSON.parse(before);sandbox.testHidden={};
  vm.runInContext('events=testEvents;globalHidden=testHidden',sandbox);
  const expected=JSON.parse(vm.runInContext('JSON.stringify(globalPerformanceRatings())',sandbox));assert.ok(expected.length>0);
  const mobile={console,Map,Set,Date,Math,Promise};mobile.window=mobile;vm.createContext(mobile);
  vm.runInContext(fs.readFileSync(path.join(root,'assets/global-rating.js'),'utf8'),mobile);vm.runInContext(fs.readFileSync(path.join(root,'assets/entrant-roles.js'),'utf8'),mobile);vm.runInContext(fs.readFileSync(path.join(root,'assets/trueskill-rating.js'),'utf8'),mobile);vm.runInContext(fs.readFileSync(path.join(root,'assets/trueskill-gdsp.js'),'utf8'),mobile);vm.runInContext(mobileSource,mobile);
  const computed=mobile.gdspMobileProfiles.global(all,{});
  assert.deepEqual(JSON.parse(JSON.stringify(computed.ratings)),expected);assert.equal(JSON.stringify(all),before);
  sandbox.testPilot=expected[0].id;
  const pcReperes=JSON.parse(vm.runInContext("JSON.stringify(summarizeGlobalProfileRaces(globalPerformanceRatings().find(x=>x.id===testPilot).window,globalProfileRaceFacts(testPilot)))",sandbox));
  assert.deepEqual(JSON.parse(JSON.stringify(computed.reperes(expected[0].id))),pcReperes,'les repères mobiles reprennent les calculs du site');
  const rythme=computed.rhythm(expected[0].id);assert.ok(rythme.length>0);
  assert.ok(rythme.every((x,i)=>!i||!Number.isFinite(x.ts)||rythme[i-1].ts>=x.ts),'manches mobiles triées de la plus récente à la plus ancienne');
  const pcRythme=vm.runInContext("buildRythmeCard(testPilot,collectAllRaces(),{showEvent:true})",sandbox);
  for(const row of rythme.filter(x=>x.valid)){
    if(row.gapSec!=null)assert.ok(pcRythme.includes('+'+row.gapSec.toFixed(2)+' s'),'écart moyen identique au site');
    if(row.bestMs!=null){sandbox.bestMs=row.bestMs;assert.ok(pcRythme.includes(vm.runInContext('fmt(bestMs)',sandbox)),'meilleur tour identique au site');}
  }

  assert.ok(computed.trueskill,'le mobile calcule aussi l’indice TrueSkill expérimental');
  const pcTrueSkill=JSON.parse(vm.runInContext(`JSON.stringify((()=>{const courses=GDSPTrueSkillAdapter.buildCourses(events,{groupSessionsByDate,sortSessionForPerf,eventGlobalWeight});return GDSPTrueSkill.replay(courses,{beta:5.5,minRaces:5,hidden:globalHidden});})())`,sandbox));
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(computed.trueskill.all))),JSON.stringify(pcTrueSkill.all),'parité PC/mobile de l’indice TrueSkill à l’identique');
  const pcRatings=JSON.parse(vm.runInContext('JSON.stringify((()=>{const courses=GDSPTrueSkillAdapter.buildCourses(events,{groupSessionsByDate,sortSessionForPerf,eventGlobalWeight});return GDSPTrueSkill.replay(courses,{beta:5.5,minRaces:5,hidden:globalHidden}).ratings.map(r=>[r.id,r.races,r.conservative]);})())',sandbox));
  assert.ok(pcRatings.length>0);
  const hidden={[expected[0].id]:true};sandbox.testHidden=hidden;vm.runInContext('globalHidden=testHidden',sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(mobile.gdspMobileProfiles.global(all,hidden).ratings)),JSON.parse(vm.runInContext('JSON.stringify(globalPerformanceRatings())',sandbox)));
  sandbox.testEvent=JSON.parse(JSON.stringify(original));vm.runInContext('sessions=testEvent.data.sessions;penMap=testEvent.data.penMap;eventContext={slug:testEvent.slug,pointsConfig:testEvent.points_config}',sandbox);
  const expectedEvent=JSON.parse(vm.runInContext('JSON.stringify(performanceRatings())',sandbox));
  const eventResult=mobile.gdspMobileProfiles.event(original);
  assert.deepEqual(JSON.parse(JSON.stringify(eventResult.ratings)),expectedEvent);
  assert.ok(eventResult.history(id).length>=6);assert.ok(computed.history(id).length>=6);
});

test('inscriptions de service : séparées des pilotes sans toucher aux données ou résultats', async () => {
  const {sandbox}=makeBrowser();await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext(`eventContext.data.ahEntrants=[{name:'Broadcast',car:'camera'},{name:'PaceCar',car:'safety'},{name:'Alice',team:'A',car:'lola'}];sessions=[];`,sandbox);
  const before=vm.runInContext('JSON.stringify(eventContext.data)',sandbox);
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(eventDrivers().map(x=>x.name))',sandbox)),['Alice']);
  const html=vm.runInContext('eventHome()',sandbox);assert.match(html,/Véhicules de service/);assert.match(html,/Broadcast/);assert.match(html,/PaceCar/);
  assert.equal(vm.runInContext('JSON.stringify(eventContext.data)',sandbox),before);
  const mobile={console,Map,Set,Date,Math,Promise};mobile.window=mobile;vm.createContext(mobile);
  vm.runInContext(fs.readFileSync(path.join(root,'assets/entrant-roles.js'),'utf8'),mobile);vm.runInContext(fs.readFileSync(path.join(root,'assets/global-rating.js'),'utf8'),mobile);vm.runInContext(fs.readFileSync(path.join(root,'mobile/profile-engine.js'),'utf8'),mobile);
  const ev=JSON.parse(vm.runInContext('JSON.stringify({slug:eventContext.slug,name:eventContext.name,points_config:eventContext.pointsConfig,data:eventContext.data})',sandbox));ev.data.sessions=[];
  assert.deepEqual(JSON.parse(JSON.stringify(mobile.gdspMobileProfiles.event(ev).drivers.map(d=>d.name))),['Alice']);
  ev.data.sessions=[{type:'RACE',date:'2026-01-01',results:[{id:'b1',name:'Broadcast',laps:1,time:10000}],laps:[],events:[]}];
  const result=mobile.gdspMobileProfiles.event(ev);assert.equal(result.drivers.find(d=>d.name==='Broadcast').serviceInResults,'Broadcast');
  assert.equal(ev.data.sessions[0].results.length,1,'un résultat déjà enregistré ne doit pas être modifié');
});

test('Administration / Pilotes : suppression explicite retire un pilote des inscriptions et des résultats', async () => {
  const custom={slug:'delete-driver',name:'Coupe à supprimer',kind:'cup',updated_at:'2026-11-20T12:00:00Z',points_config:{pointsScale:[10,8]},data:{
    sessions:[
      {type:'QUALIFY',date:'2026-11-01T20:00:00Z',track:'spa',results:[{id:'alice',name:'Alice',team:'A',grid:1,laps:5,best:90000,time:500000},{id:'bob',name:'Bob',team:'B',grid:2,laps:5,best:91000,time:510000}],laps:[{id:'alice',time:90000},{id:'bob',time:91000}],events:[{type:'COLLISION_WITH_CAR',aid:'alice',a:'Alice',bid:'bob',b:'Bob',timestamp:123}]},
      {type:'RACE',date:'2026-11-01T21:00:00Z',track:'spa',results:[{id:'alice',name:'Alice',team:'A',grid:1,laps:12,best:89000,time:1200000},{id:'bob',name:'Bob',team:'B',grid:2,laps:12,best:90000,time:1210000}],laps:[{id:'alice',time:89000},{id:'bob',time:90000}],events:[]}
    ],
    penMap:{'0:0:alice':{timeAdd:3},'0:0:bob':{timeAdd:6},'champ:alice:1':{driverId:'alice',driverName:'Alice',pointsDelta:-2,note:'sanction'},'champ:bob:1':{driverId:'bob',driverName:'Bob',pointsDelta:2,note:'bonus'}},
    manualDrivers:{alice:{name:'Alice',team:'A modifiée'},bob:{name:'Bob',team:'B'}},
    driverPhotos:{alice:'data:image/png;base64,AAAA',bob:'data:image/png;base64,BBBB'},
    ahEntrants:[{name:'Alice',team:'A',car:'car_a'},{name:'Bob',team:'B',car:'car_b'},{name:'Charlie',team:'C',car:'car_c'}]
  }};
  let typed='Alice';
  const {sandbox,getElementById,calls}=makeBrowser([custom],(url,opts={})=>{
    if(url==='/api/events/delete-driver'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(custom)));
    if(url==='/api/events/delete-driver/data'&&opts.method==='POST'){custom.data=JSON.parse(opts.body);return response({ok:true});}
    return null;
  },{prompt:()=>typed,confirm:()=>true});
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("switchEvent('delete-driver')",sandbox);
  vm.runInContext('adminAuth=true;adminToken=\'tok\';adminUser=\'Admin\';adminTab=\'drivers\';page=\'admin\';render()',sandbox);
  assert.match(getElementById('app').innerHTML,/Supprimer/);assert.match(getElementById('app').innerHTML,/Inscrits sans résultat/);
  vm.runInContext('globalThis.exportEventBackup=function(){window.__backupCalled=true}',sandbox);
  await vm.runInContext("deleteDriverFromEvent('alice')",sandbox);
  assert.equal(sandbox.__backupCalled,true,'une sauvegarde doit être déclenchée avant suppression');
  let saved=calls.filter(c=>c.url==='/api/events/delete-driver/data'&&c.method==='POST').at(-1).body;
  assert.ok(!saved.sessions.flatMap(s=>s.results).some(r=>r.id==='alice'),'Alice retirée des résultats');
  assert.ok(!saved.sessions.flatMap(s=>s.laps).some(l=>l.id==='alice'),'Alice retirée des tours');
  assert.ok(saved.sessions.flatMap(s=>s.events).some(e=>e.aid==='alice'&&e.bid==='bob'),'le journal brut est conservé');
  assert.deepEqual(saved.ahEntrants.map(e=>e.name),['Bob','Charlie']);assert.ok(!saved.driverPhotos.alice);assert.equal(saved.driverPhotos.bob,'data:image/png;base64,BBBB');
  assert.ok(!saved.manualDrivers.alice);assert.equal(saved.manualDrivers.bob.team,'B');
  assert.deepEqual(Object.keys(saved.penMap),['0:0:bob','champ:bob:1']);
  typed='Charlie';
  await vm.runInContext("deleteDriverFromEvent(entrantOnlyDeletionCandidates()[0].id)",sandbox);
  saved=calls.filter(c=>c.url==='/api/events/delete-driver/data'&&c.method==='POST').at(-1).body;
  assert.deepEqual(saved.ahEntrants.map(e=>e.name),['Bob'],'un inscrit sans résultat peut être retiré');assert.ok(!saved.sessions.flatMap(s=>s.results).some(r=>r.id==='alice'),'les résultats précédents restent nettoyés');
});

test('Replays .acreplay : l’administration mène à la page d’envoi et l’onglet Replay public l’annonce aux admins', async () => {
  const {sandbox}=makeBrowser();await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  const run=src=>vm.runInContext(src,sandbox);
  run("adminAuth=true;adminUser='staff';page='admin';adminTab='general'");

  // Raccourci dans les outils du paddock + écran dédié.
  assert.match(run('admin()'),/Replays \.acreplay/);
  run("adminTab='replays';eventContext=null");
  const html=run('admin()');
  assert.match(html,/Ouvrir la page Replays et l’envoi/);
  assert.match(html,/href="\/replays"/);
  assert.match(html,/REPLAY_MAX_UPLOAD_BYTES/);
  assert.match(html,/Envoi du replay|Envoyer le replay/);
  assert.doesNotMatch(html,/Sélectionne un championnat ou un open/);

  // L'onglet Replay d'un événement rappelle l'envoi aux admins connectés seulement.
  run("eventContext={slug:'champ-1',name:'Champ',kind:'championship',data:{}};currentSlug='champ-1';page='replay'");
  assert.match(run('eventReplayTab()'),/Fichiers \.acreplay de cet événement[\s\S]+href="\/replays"/);
  run("adminAuth=false");
  assert.doesNotMatch(run('eventReplayTab()'),/Fichiers \.acreplay de cet événement/);
});

test('ancien lien /admin?tool=servers : ouvre l’onglet Serveurs & Race Control', async () => {
  // Session administrateur préexistante : le lien direct doit viser l'onglet,
  // et sans session la page de connexion reste la première étape.
  const {sandbox,getElementById}=makeBrowser([],null,{location:{pathname:'/admin',search:'?tool=servers'},authenticatedSession:true});
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(vm.runInContext('page',sandbox),'admin');
  assert.equal(vm.runInContext('adminTab',sandbox),'race-control');
  assert.match(getElementById('app').innerHTML,/href="\/race-control\/app\.html"/);
  // Le lien ne sert qu'aux écrans connus ; un onglet inconnu n'est pas retenu.
  assert.equal(vm.runInContext("adminToolFromQuery('?tool=telemetry')",sandbox),'telemetry');
  assert.equal(vm.runInContext("adminToolFromQuery('?tool=<script>')",sandbox),'');
  assert.equal(vm.runInContext("adminToolFromQuery('')",sandbox),'');

  // Un onglet inconnu ne détourne pas l'ouverture de l'administration.
  const {sandbox:other}=makeBrowser([],null,{location:{pathname:'/admin',search:'?tool=inconnu'},authenticatedSession:true});
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(vm.runInContext('adminTab',other),'desk');
});

test('l’onglet Serveurs & Race Control propose le lien direct copiable vers cet écran', async () => {
  const {sandbox}=makeBrowser([],null,{location:{pathname:'/admin',search:''},origin:'https://gdsp.example'});
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("adminAuth=true;adminTab='race-control';page='admin'",sandbox);
  const html=vm.runInContext('admin()',sandbox);
  assert.match(html,/cm-links-card/);
  assert.match(html,/Copier le lien/);
  assert.match(html,/id="cm-race-control-direct-status"/);
  // Le lien complet est recalculé depuis l'origine, sans toucher à l'URL affichée.
  sandbox.location.origin='https://gdsp.example';
  assert.equal(vm.runInContext("adminToolDirectLink('race-control')",sandbox),'https://gdsp.example/admin?tool=race-control');

  // L'URL suit l'onglet ouvert : ?tool= pour les écrans directs, aucun paramètre sinon.
  const replaced=[];
  sandbox.location.pathname='/admin';sandbox.location.search='';
  sandbox.history={replaceState:(state,title,url)=>{replaced.push(url);sandbox.location.search=String(url).includes('?')?'?'+String(url).split('?')[1]:'';}};
  vm.runInContext("adminTabs('telemetry')",sandbox);
  assert.equal(replaced.at(-1),'/admin?tool=telemetry');
  vm.runInContext("adminTabs('desk')",sandbox);
  assert.equal(replaced.at(-1),'/admin');
  // Hors administration, l'URL des événements n'est jamais réécrite.
  sandbox.location.pathname='/evenements/'+sandbox.events?.[0]?.slug;
  const before=replaced.length;
  vm.runInContext("adminTabs('race-control')",sandbox);
  assert.equal(replaced.length,before);
});

test('un lien événement reste prioritaire malgré une session administrateur', async () => {
  const slug=fixture.event.slug;
  const {sandbox}=makeBrowser([],url=>url==='/api/admin/verify'?response({ok:true,user:'Admin'}):null,{location:{pathname:'/evenements/'+slug+'/voiture'},authenticatedSession:true});
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(vm.runInContext('adminAuth',sandbox),true);
  assert.equal(vm.runInContext('page',sandbox),'voiture');
  assert.equal(vm.runInContext('currentSlug',sandbox),slug);
});

test('le lien direct /admin ouvre la connexion quand aucune session ne préexiste', async () => {
  const {sandbox,getElementById}=makeBrowser([],null,{location:{pathname:'/admin'}});
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(vm.runInContext('page',sandbox),'admin');
  assert.match(getElementById('app').innerHTML,/id="adminuser"/);
  assert.match(getElementById('app').innerHTML,/id="adminpass"/);
});

test('site opens at the GDSP home, then Results renders the loaded championship and commission column', async () => {
  const { sandbox, getElementById } = makeBrowser();
  // Let the app's async bootstrap finish its list fetch and background event preload.
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(vm.runInContext('page', sandbox), 'hub');
  assert.match(getElementById('app').innerHTML, /La passion<br>en piste\./i);
  assert.match(getElementById('app').innerHTML, /En cours/);
  assert.doesNotMatch(getElementById('app').innerHTML, /live-banner/);
  assert.doesNotMatch(getElementById('app').innerHTML, /Cups & trophées/);

  await vm.runInContext("round=1;sessionIndex=2;go('manches')", sandbox);
  const resultHtml = getElementById('app').innerHTML;
  assert.equal(vm.runInContext('page', sandbox), 'manches');
  assert.doesNotMatch(resultHtml, /Aucune manche importée/);
  assert.match(resultHtml, /<th>Pénal\.<\/th>/);
  assert.match(resultHtml, /<th>Pts<\/th>/);
  assert.match(resultHtml, /<td><b>41<\/b><\/td>/);
  assert.match(resultHtml, /Karl74/);
  assert.match(resultHtml, /\+22\.098 s/);

  vm.runInContext('sessionIndex=0;render()', sandbox);
  const qualHtml = getElementById('app').innerHTML;
  assert.match(qualHtml, /<th>Pts<\/th>/);
  assert.match(qualHtml, /<td><b>1<\/b><\/td>/);
  assert.match(qualHtml, /<td class="muted">0<\/td>/);

  vm.runInContext("addAdjustment(1,2,'fixture-dnf',0,false,false,'Abandon',{dnf:true})", sandbox);
  assert.equal(vm.runInContext("penMap['1:2:fixture-dnf'].dnf", sandbox), true);
  assert.equal(vm.runInContext("penMap['1:2:fixture-dnf'].timeAdd", sandbox), 0);

  await vm.runInContext("go('classement')", sandbox);
  vm.runInContext("showrank('joker')", sandbox);
  const jokerHtml = getElementById('app').innerHTML;
  assert.match(jokerHtml, /Pilotes · Joker/);
  assert.doesNotMatch(jokerHtml, /8 meilleures manches/);
  assert.match(jokerHtml, /plus faible total de manche est écarté/);
  assert.match(jokerHtml, /Total Joker/);
});

test('duplicate legacy Lola event is suppressed and tombstoned when deleted', async () => {
  const legacyDup = {
    slug: 'lola-t290-2026',
    name: 'International Series Lola T290 — 2026',
    kind: 'championship',
    points_config: {},
    updated_at: '2026-11-01T12:00:00Z'
  };
  const archiveEv = {
    slug: 'open-archive-1',
    name: 'Open Archive Test',
    kind: 'archive',
    points_config: {},
    updated_at: '2026-10-01T12:00:00Z'
  };
  const { sandbox, getElementById, calls } = makeBrowser([legacyDup, archiveEv]);
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));

  const slugs = Array.from(vm.runInContext('events.map(e=>e.slug)', sandbox));
  assert.ok(!slugs.includes('lola-t290-2026'), 'legacy Lola duplicate must be hidden automatically');
  assert.doesNotMatch(getElementById('event-switcher').innerHTML, /Lola T290 — 2026/);
  assert.doesNotMatch(getElementById('app').innerHTML, /Lola T290 — 2026/);

  // Also verify explicit deletion writes the persistent _deleted tombstone for lola-t290-2026
  vm.runInContext("adminAuth=true;adminToken='tok';", sandbox);
  await vm.runInContext("deleteEvent('lola-t290-2026')", sandbox);
  const putCall = calls.find(c => c.url === '/api/events/lola-t290-2026' && c.method === 'PUT');
  assert.ok(putCall && putCall.body.pointsConfig._deleted === true, 'PUT tombstone must mark pointsConfig._deleted');
});

test('Administration → Événements can rename an event without changing its URL slug',async()=>{
  const {sandbox,getElementById,calls}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const slug=fixture.event.slug,newName='International Series Lola T290 — Saison de démonstration';
  sandbox.prompt=()=>newName;
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';page='admin';render()",sandbox);
  await vm.runInContext(`renameEvent(${JSON.stringify(slug)})`,sandbox);
  const put=calls.find(call=>call.url==='/api/events/'+slug&&call.method==='PUT');
  assert.equal(put.body.name,newName);
  assert.equal(vm.runInContext('eventContext.name',sandbox),newName);
  assert.equal(vm.runInContext(`events.find(event=>event.slug===${JSON.stringify(slug)}).name`,sandbox),newName);
  assert.match(getElementById('app').innerHTML,/Modifier le titre/);
  assert.match(getElementById('app').innerHTML,/International Series Lola T290 — Saison de démonstration/);
});

test('Commission tab lets admin add and remove championship points for a driver', async () => {
  const { sandbox, getElementById } = makeBrowser();
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));

  const karlBefore = vm.runInContext("calculate().find(d=>d.name==='Karl74').total", sandbox);
  const karlId = vm.runInContext("allDrivers().find(d=>d.name==='Karl74').id", sandbox);

  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='adjust';page='admin';render()", sandbox);
  const commHtml = getElementById('app').innerHTML;
  assert.match(commHtml, /\+ Ajouter des points/);
  assert.match(commHtml, /− Enlever des points/);

  getElementById('champ-pts-driver').value = karlId;
  getElementById('champ-pts-delta').value = '5';
  getElementById('champ-pts-note').value = 'Pénalité championnat';
  vm.runInContext('submitChampPointsAdj(-1)', sandbox);

  assert.equal(vm.runInContext("calculate().find(d=>d.name==='Karl74').total", sandbox), karlBefore - 5);
  assert.match(getElementById('app').innerHTML, /-5 pts/);
  assert.match(getElementById('app').innerHTML, /Pénalité championnat/);

  getElementById('champ-pts-driver').value = karlId;
  getElementById('champ-pts-delta').value = '2';
  getElementById('champ-pts-note').value = 'Bonus';
  vm.runInContext('submitChampPointsAdj(1)', sandbox);

  assert.equal(vm.runInContext("calculate().find(d=>d.name==='Karl74').total", sandbox), karlBefore - 3);

  await vm.runInContext("go('classement')", sandbox);
  const rankHtml = getElementById('app').innerHTML;
  assert.match(rankHtml, /<th>Ajust\.<\/th>/);
  assert.match(rankHtml, /<td class="penalty">-3<\/td>/);

  // Removing both adjustments restores original total and hides Ajust. column
  vm.runInContext("Object.keys(penMap).filter(k=>k.startsWith('champ:')).forEach(k=>removeAdjustment(k))", sandbox);
  assert.equal(vm.runInContext("calculate().find(d=>d.name==='Karl74').total", sandbox), karlBefore);
  assert.doesNotMatch(getElementById('app').innerHTML, /<th>Ajust\.<\/th>/);
});

test('event driver profile and global driver profile render ? tooltip icons, Δ rythme, and Analyse du rythme card', async () => {
  const makeWeekend = (idx) => ([
    {
      type: 'QUALIFY',
      date: `2026-06-0${idx}T19:30:00Z`,
      track: 'riverside',
      results: [
        { id: 'd1', name: 'Karl74', team: 'GDSP', laps: 4, best: 89800 },
        { id: 'd2', name: 'Pistol', team: 'GDSP', laps: 4, best: 90600 },
        { id: 'd3', name: 'Sherman', team: 'GDSP', laps: 4, best: 91000 }
      ],
      laps: [],
      events: []
    },
    {
      type: 'RACE',
      date: `2026-06-0${idx}T20:00:00Z`,
      track: 'riverside',
      results: [
        { id: 'd1', name: 'Karl74', team: 'GDSP', grid: 2, laps: 10, best: 90100, time: 905000 },
        { id: 'd2', name: 'Pistol', team: 'GDSP', grid: 1, laps: 10, best: 90400, time: 908000 },
        { id: 'd3', name: 'Sherman', team: 'GDSP', grid: 3, laps: 10, best: 90800, time: 912000 }
      ],
      laps: [
        { id: 'd1', time: 96000, cuts: 0 }, { id: 'd1', time: 90100, cuts: 0 }, { id: 'd1', time: 90300, cuts: 0 }, { id: 'd1', time: 90500, cuts: 0 },
        { id: 'd2', time: 97000, cuts: 0 }, { id: 'd2', time: 90400, cuts: 0 }, { id: 'd2', time: 90700, cuts: 0 }, { id: 'd2', time: 91000, cuts: 0 },
        { id: 'd3', time: 98000, cuts: 0 }, { id: 'd3', time: 90800, cuts: 0 }, { id: 'd3', time: 91100, cuts: 0 }, { id: 'd3', time: 91500, cuts: 0 }
      ],
      events: []
    }
  ]);
  const multiRaceEv = {
    slug: 'gt-open-2026',
    name: 'GT Open 2026',
    kind: 'championship',
    points_config: { expectedRounds: 5 },
    data: { sessions: [1, 2, 3, 4, 5].flatMap(makeWeekend) }
  };

  const { sandbox, getElementById } = makeBrowser(
    [multiRaceEv],
    url => (url === '/api/events/gt-open-2026' ? response(multiRaceEv) : null)
  );
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));

  // 1) Event driver profile (Pilotes -> Karl74)
  await vm.runInContext("loadEvent('gt-open-2026')", sandbox);
  vm.runInContext("driverId='d1';page='pilotes';render()", sandbox);
  const eventProfileHtml = getElementById('app').innerHTML;
  for (const label of [
    'Régularité',
    'Propreté',
    'Vitesse au tour',
    'Résultats',
    'Analyse du rythme',
    'Race consistency &amp; meilleur tour week-end',
    'Meilleur WE',
    'Moy. course',
    'Pit/exclu',
    'Courses enregistrées',
    'Meilleur résultat brut',
    'Places gagnées / course',
    'Collisions / course',
    'Delta',
    'Collisions brutes',
    'Δ rythme',
    'Méthode iRacing',
    'fort delta de vitesse'
  ]) {
    assert.ok(
      eventProfileHtml.includes(label) && eventProfileHtml.includes('class="gdsp-i">?</i>'),
      `Event driver profile should render ${label}`
    );
  }
  assert.match(eventProfileHtml, /1:29\.800<span style="[^"]*">Q<\/span>/);
  const eventTipCount = (eventProfileHtml.match(/class="gdsp-i">\?<\/i>/g) || []).length;
  assert.ok(eventTipCount >= 15, `Expected at least 15 ? icons on event driver profile, got ${eventTipCount}`);

  // 2) Global ranking & Global driver profile (Global -> Karl74)
  await vm.runInContext("go('global')", sandbox);
  const globalRankHtml = getElementById('app').innerHTML;
  assert.match(globalRankHtml, /Profil <span class="gdsp-tip/);
  assert.match(globalRankHtml, /class="gdsp-tip global-profile-bar/);
  assert.match(globalRankHtml, /Indice TrueSkill — expérimental/);
  assert.match(globalRankHtml, /n’entre jamais|ne remplace pas le classement officiel/);

  await vm.runInContext("globalDriverId='d1';go('gpilote')", sandbox);
  const globalProfileHtml = getElementById('app').innerHTML;
  assert.match(globalProfileHtml, /Indice TrueSkill — expérimental/);
  assert.match(globalProfileHtml,/Repères en course/);
  assert.match(globalProfileHtml,/Arrivées top 5/);
  assert.match(globalProfileHtml,/Évolution du score/);
  assert.match(globalProfileHtml,/Reconstitution avec les données et décisions actuelles/);
  assert.match(globalProfileHtml,/<svg class="global-trend-chart"/);
  assert.match(globalProfileHtml,/Voir le détail des 1 point/);
  const medians=JSON.parse(vm.runInContext('JSON.stringify(GDSPGlobalRating.profileMedians(globalPerformanceRatings()))',sandbox));
  assert.match(globalProfileHtml,new RegExp(`Médiane du peloton : ${medians.regularite.value.toFixed(0)} / 100 · ${medians.regularite.count} pilotes`));
  assert.match(globalProfileHtml,/profils provisoires inclus/);
  assert.equal((globalProfileHtml.match(/class="global-median-marker"/g)||[]).length,4);
  assert.match(globalProfileHtml,/Courses sans incident détecté/);
  assert.equal(vm.runInContext("globalPerformanceRatings().find(x=>x.id==='d1').window.every(x=>globalProfileRaceFacts('d1').has(x.key))",sandbox),true,'chaque course de la fenêtre correspond à un résultat corrigé');
  const historyIndex=globalProfileHtml.indexOf('Historique toutes compétitions');
  const auditIndex=globalProfileHtml.indexOf('<summary>Calcul du Global · 40 courses + 3 jokers</summary>');
  const skillIndex=globalProfileHtml.indexOf('<summary>Indice TrueSkill — expérimental</summary>');
  assert.ok(historyIndex>=0&&auditIndex>historyIndex&&skillIndex>auditIndex,'les deux encadrés suivent l’historique');
  assert.equal((globalProfileHtml.match(/<details class="panel drv-global-detail"/g)||[]).length,2);
  assert.doesNotMatch(globalProfileHtml,/<details class="panel drv-global-detail"[^>]*\sopen(?:\s|>)/,'les deux détails sont fermés par défaut');
  assert.match(globalProfileHtml,/Propreté \/ 100/,'le détail du calcul reste disponible');
  const globalRatings = vm.runInContext('globalPerformanceRatings()', sandbox);
  assert.ok(globalRatings.length > 0);
  const mobileViews=require('../mobile/profile-views');
  const mobileRating=JSON.parse(vm.runInContext("JSON.stringify(globalPerformanceRatings().find(x=>x.id==='d1'))",sandbox));
  const mobileSkill=JSON.parse(vm.runInContext('JSON.stringify(trueSkillExperiment())',sandbox));
  const mobileProfile=mobileViews.profile({id:'d1',name:'Karl74'},mobileRating,[],{global:true,trueskill:mobileSkill});
  const mobileHistory=mobileProfile.indexOf('Historique en course');
  const mobileAudit=mobileProfile.indexOf('<summary>Calcul du Global · 40 courses + 3 jokers</summary>');
  const mobileTrueSkill=mobileProfile.indexOf('<summary>Indice TrueSkill — expérimental</summary>');
  assert.ok(mobileHistory>=0&&mobileAudit>mobileHistory&&mobileTrueSkill>mobileAudit,'mobile : encadrés après l’historique');
  assert.equal((mobileProfile.match(/<details class="session-detail profile-global-detail"/g)||[]).length,2);
  assert.doesNotMatch(mobileProfile,/<details class="session-detail profile-global-detail"[^>]*\sopen(?:\s|>)/);
  assert.match(mobileProfile,/Détail des courses retenues/,'mobile : données toujours accessibles');
  for (const rating of globalRatings) {
    const d = rating.details;
    assert.ok(Math.abs(rating.score - (d.regularite + d.proprete + d.vitesse + d.resultats) / 4) < 1e-9);
  }
  assert.doesNotMatch(globalProfileHtml, /Régularité inter-événements|<b>Progression<\/b>/);
  assert.match(globalProfileHtml, /Quatre critères · un niveau/);
  for (const cls of ['drv-hero', 'drv-roundel', 'drv-global-level', 'drv-kpis', 'drv-perf-grid', 'drv-portrait-grid']) {
    assert.ok(globalProfileHtml.includes(cls), `Global profile includes ${cls}`);
  }
  assert.match(globalProfileHtml, /class="drv-global-stamp"><strong>\d+<\/strong><span>courses<br>enregistrées<\/span>/);
  assert.match(globalProfileHtml, /class="drv-global-stamp"><strong>(Élite|Confirmé|Intermédiaire|Débutant)<\/strong><span class="drv-global-stamp-score">\d+ \/ 100<\/span>/);
  const heroStyles=indexSource;
  assert.match(heroStyles,/\.drv-global-stamp\{[^}]*background:#f5efdf;[^}]*color:#102b32/);
  assert.match(heroStyles,/@media\(max-width:600px\)\{\.drv-global-stamp\{/);
  const kpiAt=globalProfileHtml.indexOf('class="drv-kpis drv-kpis-global"');
  const highlightsAt=globalProfileHtml.indexOf('Palmarès &amp; rivaux');
  const performanceAt=globalProfileHtml.indexOf('Profil de performance &amp; rythme');
  assert.ok(kpiAt>=0&&highlightsAt>kpiAt&&performanceAt>highlightsAt,'palmarès et rivaux suivent les indicateurs');
  assert.equal((globalProfileHtml.slice(kpiAt,highlightsAt).match(/class="drv-kpi /g)||[]).length,5);
  assert.match(heroStyles,/\.drv-kpis\.drv-kpis-global\{grid-template-columns:repeat\(5,minmax\(0,1fr\)\)/);
  assert.match(heroStyles,/\.drv-kpis,\.drv-kpis\.drv-kpis-global\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(heroStyles,/\.drv-kpis,\.drv-kpis\.drv-kpis-global\{grid-template-columns:1fr/);
  assert.match(globalProfileHtml, /class="lvl-badge"[^>]*width="180"/);
  assert.doesNotMatch(globalProfileHtml, /Voiture engagée/);
  assert.match(globalProfileHtml, /Choisir un pilote Global/);
  for (const label of [
    'Niveau GLOBAL',
    'Rythme',
    'Propreté',
    'Vitesse au tour',
    'Résultats',
    'Analyse du rythme',
    'Race consistency &amp; meilleur tour week-end',
    'GT Open 2026 · Riverside',
    'Courses',
    'Meilleur',
    'Pos. moy.',
    'Δ départ',
    'Coll./course',
    'Δ rythme'
  ]) {
    assert.ok(
      globalProfileHtml.includes(label),
      `Global driver profile should include ${label}`
    );
  }
  assert.match(globalProfileHtml, /1:29\.800<span style="[^"]*">Q<\/span>/);
  const globalTipCount = (globalProfileHtml.match(/class="gdsp-i">\?<\/i>/g) || []).length;
  assert.ok(globalTipCount >= 17, `Expected at least 17 ? icons on global driver profile, got ${globalTipCount}`);
});

test('restored formulas compute iRacing consistency, weekend Q/R best lap, Option 3 fouls, and v45 results accurately', async () => {
  const { sandbox } = makeBrowser();
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));

  // 1) raceConsistencyMs: ignores Lap 1 (110s) and pit lap (125s > 90s + 21s), best=90000, non-best=[90400, 90800] -> avg gap = 600 ms
  const cons = vm.runInContext(
    'raceConsistencyMs([{time:110000},{time:90000},{time:125000},{time:90400},{time:90800}])',
    sandbox
  );
  assert.equal(cons, 600);

  // 2) scoreResultsV45: 2 drivers -> 55 / 45, 28 drivers -> 100 / 0, DNF/DQ -> 0
  assert.equal(vm.runInContext('scoreResultsV45(2, 1, false)', sandbox), 55);
  assert.equal(vm.runInContext('scoreResultsV45(2, 2, false)', sandbox), 45);
  assert.equal(vm.runInContext('scoreResultsV45(28, 1, false)', sandbox), 100);
  assert.equal(vm.runInContext('scoreResultsV45(28, 28, false)', sandbox), 0);
  assert.equal(vm.runInContext('scoreResultsV45(20, 3, true)', sandbox), 0);

  // 3) weekendBestLaps: picks Q if faster, R if faster
  const bestEntries = Array.from(vm.runInContext(`
    Array.from(weekendBestLaps({
      sessions: [
        { type: 'QUALIFY', results: [{ id: 'a', best: 89500, laps: 3 }, { id: 'b', best: 91000, laps: 3 }] },
        { type: 'RACE', results: [{ id: 'a', best: 90100, laps: 10, time: 910000 }, { id: 'b', best: 90200, laps: 10, time: 912000 }] }
      ]
    }).entries())
  `, sandbox));
  const bestObj = Object.fromEntries(bestEntries.map(([k, v]) => [k, { best: v.best, bestSession: v.bestSession }]));
  assert.deepEqual(bestObj, {
    a: { best: 89500, bestSession: 'Q' },
    b: { best: 90200, bestSession: 'R' }
  });

  // 4) raceFoulScores (Option 3):
  // - Driver A rear-ends Driver B (X=0.8, Z=0.2) at ts=200; B loses 4.0s on lap (94.0s vs 90.0s pace) => A gets +2.0 fault pts, B gets 0
  // - Driver B & C touch side-by-side (|Z|=1.3 >= 1.0) => 0-0 even if C loses 5s
  // - Driver C has 2 cuts => +2.0 fault pts
  const foulEntries = Array.from(vm.runInContext(`
    Array.from(raceFoulScores({
      results: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }],
      laps: [
        { id: 'a', time: 95000, cuts: 0, timestamp: 100 }, { id: 'a', time: 90000, cuts: 0, timestamp: 190 }, { id: 'a', time: 90500, cuts: 0, timestamp: 280 },
        { id: 'b', time: 95000, cuts: 0, timestamp: 100 }, { id: 'b', time: 90000, cuts: 0, timestamp: 190 }, { id: 'b', time: 94000, cuts: 0, timestamp: 284 },
        { id: 'c', time: 95000, cuts: 1, timestamp: 100 }, { id: 'c', time: 90000, cuts: 1, timestamp: 190 }, { id: 'c', time: 95000, cuts: 0, timestamp: 285 }
      ],
      events: [
        { type: 'COLLISION_WITH_CAR', aid: 'a', bid: 'b', timestamp: 200, RelPosition: { X: 0.8, Y: 0, Z: 0.2 } },
        { type: 'COLLISION_WITH_CAR', aid: 'b', bid: 'a', timestamp: 200, RelPosition: { X: -0.8, Y: 0, Z: -0.2 } },
        { type: 'COLLISION_WITH_CAR', aid: 'b', bid: 'c', timestamp: 210, RelPosition: { X: 0.6, Y: 0, Z: 1.3 } },
        { type: 'COLLISION_WITH_CAR', aid: 'c', bid: 'b', timestamp: 210, RelPosition: { X: -0.6, Y: 0, Z: -1.3 } }
      ]
    }).entries())
  `, sandbox));
  const fouls = Object.fromEntries(foulEntries);
  assert.equal(fouls.a, 2);
  assert.equal(fouls.b, 0);
  assert.equal(fouls.c, 2);
});

test('Administration / Événements lets admin insert, persist across saves, and remove an event poster on Event Accueil (omitted from Classements)', async () => {
  const upcomingEv = {
    slug: 'alfa-romeo-cup-2026',
    name: 'Alfa Romeo Cup',
    kind: 'championship',
    points_config: { expectedRounds: 3 },
    updated_at: '2026-11-08T12:00:00Z',
    data: { sessions: [], penMap: {} }
  };
  let savedUpcomingData = { ...upcomingEv.data };
  let savedUpcomingCfg = { ...upcomingEv.points_config };

  const { sandbox, getElementById, calls } = makeBrowser(
    [upcomingEv],
    (url, opts = {}) => {
      if (url === '/api/events/alfa-romeo-cup-2026' && (!opts.method || opts.method === 'GET')) {
        return response({ ...upcomingEv, points_config: savedUpcomingCfg, data: savedUpcomingData });
      }
      if (url === '/api/events/alfa-romeo-cup-2026/data' && opts.method === 'POST') {
        savedUpcomingData = JSON.parse(opts.body);
        return response({ ok: true });
      }
      if (url === '/api/events/alfa-romeo-cup-2026' && opts.method === 'PUT') {
        const b = JSON.parse(opts.body);
        if (b.pointsConfig) savedUpcomingCfg = b.pointsConfig;
        return response({ ok: true });
      }
      return null;
    }
  );
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));

  // 1) Open Administration -> Événements and verify the poster upload button is rendered
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';page='admin';render()", sandbox);
  const eventsAdminHtml = getElementById('app').innerHTML;
  assert.match(eventsAdminHtml, /Insérer une affiche/);
  assert.match(eventsAdminHtml, /Alfa Romeo Cup/);

  // 2) Upload a poster on the current Lola championship AND on the upcoming Alfa Romeo Cup
  const lolaSlug = fixture.event.slug;
  const sampleDataUrl = 'data:image/jpeg;base64,dGVzdHBvc3Rlcg==';
  sandbox.__posterFileEvent = { target: { files: [{ dataUrl: sampleDataUrl }] } };
  vm.runInContext(`triggerEventPosterUpload('${lolaSlug}')`, sandbox);
  await vm.runInContext('handleEventPosterFile(__posterFileEvent)', sandbox);

  // Verify Lola's existing sessions were preserved when saving posterImage
  const lolaDataPost = calls.find(c => c.url === `/api/events/${lolaSlug}/data` && c.method === 'POST');
  assert.ok(lolaDataPost, 'POST /data should be called for Lola');
  assert.equal(lolaDataPost.body.posterImage, sampleDataUrl);
  assert.ok(Array.isArray(lolaDataPost.body.sessions) && lolaDataPost.body.sessions.length >= 2, 'existing sessions must be preserved');

  // Verify subsequent saveRemote() keeps posterImage intact
  await vm.runInContext('saveRemote()', sandbox);
  const lastLolaPost = calls.filter(c => c.url === `/api/events/${lolaSlug}/data` && c.method === 'POST').at(-1);
  assert.equal(lastLolaPost.body.posterImage, sampleDataUrl);

  // Verify Event Accueil sub-tab renders the poster, while Classements no longer displays it
  await vm.runInContext("go('event')", sandbox);
  assert.match(getElementById('app').innerHTML, /class="event-poster-img"/);
  assert.ok(getElementById('app').innerHTML.includes(sampleDataUrl));
  await vm.runInContext("go('classement')", sandbox);
  assert.doesNotMatch(getElementById('app').innerHTML, /class="event-poster-img"/);
  vm.runInContext("showrank('merite')", sandbox);
  assert.doesNotMatch(getElementById('app').innerHTML, /class="event-poster-img"/);

  // 3) Upload poster for upcoming Alfa Romeo Cup (0 sessions) and switch to it (opens on Event Accueil)
  vm.runInContext("triggerEventPosterUpload('alfa-romeo-cup-2026')", sandbox);
  await vm.runInContext('handleEventPosterFile(__posterFileEvent)', sandbox);
  assert.equal(savedUpcomingCfg.hasPoster, true);
  await vm.runInContext("switchEvent('alfa-romeo-cup-2026')", sandbox);
  assert.equal(vm.runInContext('page', sandbox), 'event');
  assert.match(getElementById('app').innerHTML, /class="event-poster-img"/);
  assert.match(getElementById('app').innerHTML, /Affiche — Alfa Romeo Cup/);

  // 4) Removing the poster clears it from Event Accueil and server state
  sandbox.confirm = () => true;
  await vm.runInContext("removeEventPoster('alfa-romeo-cup-2026')", sandbox);
  assert.doesNotMatch(getElementById('app').innerHTML, /class="event-poster-img"/);
  assert.equal(savedUpcomingData.posterImage, undefined);
});

test('Pilotes redesigned driver sheet renders 70s racing roundel, Lola livery, KPI cards, 2-col performance & rythme, signed portrait, and podium/delta pills', async () => {
  const { sandbox, getElementById } = makeBrowser();
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));

  // 1) Pilotes list on active Lola championship displays Lola T290 livery thumbnails
  await vm.runInContext("go('pilotes')", sandbox);
  const listHtml = getElementById('app').innerHTML;
  assert.match(listHtml, /\/assets\/tofusan\.jpg\?v=6/);
  assert.match(listHtml, /\/assets\/karl\.jpg\?v=6/);

  // 2) Open Tofusan (#21) driver profile sheet
  const tofuId = vm.runInContext("allDrivers().find(d=>d.name==='Tofusan').id", sandbox);
  vm.runInContext(`driverId=${JSON.stringify(tofuId)};render()`, sandbox);
  const sheetHtml = getElementById('app').innerHTML;

  assert.match(sheetHtml, /class="drv-topbar"/);
  assert.match(sheetHtml, /← Tous les pilotes/);
  assert.match(sheetHtml, /#21 · Tofusan/);
  assert.match(sheetHtml, /<div class="drv-roundel">21<\/div>/);
  assert.match(sheetHtml, /N° 21/);
  assert.match(sheetHtml, /\/assets\/tofusan\.jpg\?v=6/);
  assert.match(sheetHtml, /Arrivée moy\./);
  assert.match(sheetHtml, /class="drv-kpis"/);
  assert.match(sheetHtml, /class="drv-perf-grid"/);
  assert.match(sheetHtml, /class="drv-score-badge"/);
  assert.match(sheetHtml, /class="drv-bar-mid"/);
  assert.match(sheetHtml, /class="panel drv-portrait-card drv-portrait-pos"/);
  assert.match(sheetHtml, /class="panel drv-portrait-card drv-portrait-axe"/);
  assert.match(sheetHtml, /podium-pill p[123]/);
  assert.match(sheetHtml, /delta-pill (up|down|eq)/);
});

test('Unified Event tab includes Circuit and Voiture, and persists rich Accueil content, editable sporting rules, and gallery', async () => {
  const lolaSlug = fixture.event.slug;
  let storedLolaData = null;
  const upcomingEv = {
    slug: 'alfa-gta-2026',
    name: 'Coppa Alfa Romeo GTA',
    kind: 'championship',
    points_config: { expectedRounds: 5, globalCoef: 1.0 },
    updated_at: '2026-11-08T15:00:00Z',
    data: { sessions: [], penMap: {} }
  };

  const { sandbox, getElementById, calls } = makeBrowser(
    [upcomingEv],
    (url, opts = {}) => {
      if (url === `/api/events/${lolaSlug}` && (!opts.method || opts.method === 'GET') && storedLolaData) {
        return response({
          slug: lolaSlug,
          name: 'International Series Lola T290 - GDSP - Championnat',
          kind: 'championship',
          points_config: fixture.event.points_config,
          updated_at: '2026-11-08T15:00:00Z',
          data: storedLolaData
        });
      }
      if (url === `/api/events/${lolaSlug}/data` && opts.method === 'POST') {
        storedLolaData = JSON.parse(opts.body);
        return response({ ok: true });
      }
      if (url === '/api/events/alfa-gta-2026' && (!opts.method || opts.method === 'GET')) {
        return response(upcomingEv);
      }
      return null;
    }
  );
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));

  // 1) Top navbar shows 1 unified Event tab bearing the active event's name (not separate Classements/Résultats/Pilotes top buttons)
  const navHtml = getElementById('nav').innerHTML;
  assert.match(navHtml, /class="nav-event-tab/);
  assert.match(navHtml, /International Series Lola T290 - GDSP - Championnat/);
  assert.doesNotMatch(navHtml, />CLASSEMENTS<\/button>/);
  assert.doesNotMatch(navHtml, />RÉSULTATS<\/button>/);
  assert.match(navHtml, /onclick="go\('global'\)">PILOTES<\/button>/);

  // 2) Every event exposes Circuit and Voiture alongside its existing tabs.
  await vm.runInContext("go('event')", sandbox);
  const evHomeHtml = getElementById('app').innerHTML;
  assert.match(evHomeHtml, /class="ev-shell"/);
  assert.match(evHomeHtml, /<div class="ev-banner"><svg class="gdsp-stripes"[^>]*aria-hidden="true"/);
  assert.doesNotMatch(evHomeHtml, /ev-banner-right|ev-back-hub|Changer d’événement|Changer d'événement/);
  assert.match(evHomeHtml, /Accueil <span class="ev-subtab-badge">Affiche &amp; Infos<\/span>/);
  assert.match(evHomeHtml, /Résultats <span class="ev-subtab-badge">/);
  assert.match(evHomeHtml, /Circuit <span class="ev-subtab-badge">/);
  assert.match(evHomeHtml, /Médias <span class="ev-subtab-badge">/);
  assert.match(evHomeHtml, /Voiture <span class="ev-subtab-badge">/);
  assert.match(evHomeHtml, /Pilotes <span class="ev-subtab-badge">/);
  assert.match(evHomeHtml, /Calendrier des manches/);
  assert.match(evHomeHtml, /Podium provisoire/);

  // 3) Admin can customize rich text, rule lines, links, calendar, and gallery; saves preserve them.
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';page='admin';render()", sandbox);
  getElementById('evinfo-car').value = 'Lola T290 · 1972';
  getElementById('evinfo-schedule').value = 'Mercredi 21h15';
  getElementById('evinfo-briefing').value = 'Briefing spécial championnat historique. [Consignes](https://example.com/briefing).';
  getElementById('evinfo-format').value = '4 sprints + 2 endurances · https://example.com/format';
  getElementById('evinfo-rules').value = 'https://example.com/reglement.pdf';
  getElementById('evinfo-skins').value = 'https://example.com/skins.zip';
  getElementById('evinfo-registration').value = 'https://example.org/inscription';
  getElementById('evinfo-discord').value = 'https://discord.gg/kDZXwRgRS';
  getElementById('evinfo-rules-count').value = '2';
  getElementById('evinfo-rule-label-0').value = 'Distance minimale';
  getElementById('evinfo-rule-value-0').value = '75 % pour marquer';
  getElementById('evinfo-rule-label-1').value = 'Règlement particulier';
  getElementById('evinfo-rule-value-1').value = '[Lire le règlement](https://example.com/reglement-sportif)';
  await vm.runInContext('saveEventInfoForm()', sandbox);

  const galDataUrl = 'data:image/jpeg;base64,Z2FsbGVyeWltZw==';
  getElementById('evgal-caption').value = 'Départ à Riverside';
  assert.match(getElementById('app').innerHTML, /id="event-gallery-input"[^>]*\bmultiple\b/);
  sandbox.__galFileEvent = { target: { files: Array.from({length:9}, (_,i) => ({ dataUrl: galDataUrl, name: `photo-${i}.jpg` })) } };
  await vm.runInContext('handleEventGalleryFile(__galFileEvent)', sandbox);
  assert.equal(storedLolaData.galleryImages.length, 9);
  assert.ok(storedLolaData.galleryImages.every((g,i) => g.caption === 'Départ à Riverside' && g.src === galDataUrl && g.filename === `photo-${i}.jpg`));
  assert.match(getElementById('app').innerHTML, /Galerie \(9\)/);
  const beforeFailedImport=JSON.stringify(storedLolaData.galleryImages);
  sandbox.__badGalleryEvent={target:{files:[{dataUrl:galDataUrl},{dataUrl:'data:text/html;base64,AAAA'}]}};
  await vm.runInContext('handleEventGalleryFile(__badGalleryEvent)',sandbox);
  assert.equal(JSON.stringify(storedLolaData.galleryImages),beforeFailedImport,'un fichier invalide ne doit pas enregistrer une partie du lot');
  assert.match(getElementById('event-poster-status').textContent,/Import non enregistré/);

  vm.runInContext("customCalendar={'2026-11-25':{track:'road_atlanta'}}", sandbox);
  await vm.runInContext('saveRemote()', sandbox);

  const lastPost = calls.filter(c => c.url === `/api/events/${lolaSlug}/data` && c.method === 'POST').at(-1);
  assert.equal(lastPost.body.eventInfo.briefing, 'Briefing spécial championnat historique. [Consignes](https://example.com/briefing).');
  assert.deepEqual(lastPost.body.eventInfo.sportingRules,[
    {label:'Distance minimale',value:'75 % pour marquer'},
    {label:'Règlement particulier',value:'[Lire le règlement](https://example.com/reglement-sportif)'}
  ]);
  assert.equal(lastPost.body.galleryImages.length, 9);
  assert.equal(lastPost.body.galleryImages[0].caption, 'Départ à Riverside');

  await vm.runInContext("go('event')", sandbox);
  const updatedEvHome = getElementById('app').innerHTML;
  assert.match(updatedEvHome, /<a class="ev-register" href="https:\/\/example.org\/inscription" target="_blank"/);
  assert.match(updatedEvHome,/Inscriptions<svg aria-hidden="true"/);
  assert.match(updatedEvHome, /Briefing spécial championnat historique\./);
  assert.match(updatedEvHome, /href="https:\/\/example\.com\/briefing"[^>]*>[\s\S]{0,600}?Consignes<\/span><\/a>/);
  assert.match(updatedEvHome, /class="ev-link-pill"/,'les liens du briefing deviennent des pastilles avec icône');
  assert.match(updatedEvHome, /href="https:\/\/example\.com\/format"/);
  assert.match(updatedEvHome, /Distance minimale/);
  assert.match(updatedEvHome, /href="https:\/\/example\.com\/reglement-sportif"[^>]*>[\s\S]{0,600}?Lire le règlement<\/span><\/a>/);
  assert.match(updatedEvHome, /Mercredi 21h15/);
  assert.match(updatedEvHome, /Règlement de l&#39;événement/);
  assert.match(updatedEvHome, /Pack Skins \/ Téléchargement/);
  // Les liens de l'accueil utilisent des icônes SVG dessinées au trait, plus d'emoji.
  assert.match(updatedEvHome, /<i class="ev-link-ico "><img class="gdsp-icon " src="\/assets\/icons\/book\.svg"/);
  assert.match(updatedEvHome, /<i class="ev-link-ico gold"><img class="gdsp-icon " src="\/assets\/icons\/palette\.svg"/,'les skins utilisent le pictogramme palette');
  assert.doesNotMatch(updatedEvHome, /📘|🎨|💬|⚖️/);
  assert.doesNotMatch(updatedEvHome, /Galerie de l'événement/);
  vm.runInContext("setEventSubTab('galerie')",sandbox);
  const galleryHtml=getElementById('app').innerHTML;
  assert.match(galleryHtml,/Galerie de l'événement/);
  assert.match(galleryHtml,/Départ à Riverside/);
  assert.match(galleryHtml,/openPosterLightbox/);
  vm.runInContext("setEventSubTab('event')",sandbox);
  assert.match(updatedEvHome, /road_atlanta/);
  assert.match(updatedEvHome, /À VENIR/);

  // 4) Sub-tab navigation inside Event Shell & dynamic top nav label when switching events
  vm.runInContext("setEventSubTab('classement')", sandbox);
  assert.equal(vm.runInContext('page', sandbox), 'classement');
  assert.match(getElementById('app').innerHTML, /Classement général/);
  assert.match(getElementById('app').innerHTML, /Classements <span class="ev-subtab-badge">/);

  vm.runInContext('openEventRoundResult(1)', sandbox);
  assert.equal(vm.runInContext('page', sandbox), 'manches');
  assert.equal(vm.runInContext('round', sandbox), 1);

  for(let i=0;i<9;i++)await vm.runInContext('removeEventGalleryImage(0)', sandbox);
  assert.equal(storedLolaData.galleryImages, undefined);

  await vm.runInContext("switchEvent('alfa-gta-2026')", sandbox);
  assert.equal(vm.runInContext('page', sandbox), 'event');
  assert.match(getElementById('nav').innerHTML, /Coppa Alfa Romeo GTA/);
  assert.match(getElementById('app').innerHTML, /CHAMPIONNAT À VENIR/);
});




test('Administration / Événements : le barème du championnat (échelle, pole, meilleur tour) pilote les classements, l\'encadré public et les lignes du règlement',async()=>{
  const {sandbox,getElementById,calls}=makeBrowser();
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';page='admin';render()",sandbox);
  const adminHtml=getElementById('app').innerHTML;
  assert.match(adminHtml,/Barème du championnat/);
  assert.match(adminHtml,/id="evpts-scale"/);
  assert.match(adminHtml,/id="evpts-pole"/);
  assert.match(adminHtml,/id="evpts-fastest-lap"/);
  assert.match(adminHtml,/id="evpts-joker"/);
  assert.match(adminHtml,/id="evpts-coef"/);
  assert.match(adminHtml,/Enregistrer le barème/);
  assert.match(adminHtml,/Régénérer les lignes du règlement depuis le barème/);
  // Le formulaire affiche le barème enregistré de l'événement (et non le barème par défaut du site).
  const renderedScale=vm.runInContext('pointsConfig().pointsScale.join(", ")',sandbox);
  assert.ok(adminHtml.includes('id="evpts-scale" type="text" value="'+renderedScale+'"'),'le formulaire affiche le barème fusionné de l\'événement');

  // Situation de la capture : le règlement saisi (13-11-9-…, pole +1, meilleur tour +1) ne correspond pas au
  // barème encore appliqué (41/38/35… par défaut, sans point du meilleur tour) → l'administration le signale.
  vm.runInContext("eventContext.data.eventInfo={sportingRules:[{label:'Catégorie',value:'Alfa Romeo Giulietta Spider Racer'},{label:'Distribution des points',value:'13 - 11 - 9 - 7 - 6 - 5 - 4 - 3 - 2 - 1'},{label:'Bonus Pole Qualif',value:'+1 point'},{label:'Meilleur Temps en course',value:'+1 Point'}]};render()",sandbox);
  const warned=getElementById('app').innerHTML;
  assert.match(warned,/Règlement affiché ≠ barème appliqué/);
  assert.match(warned,/13 - 11 - 9 - 7 - 6 - 5 - 4 - 3 - 2 - 1/);
  assert.match(warned,/41 - 38 - 35 - 32 - 30/);

  // Barème de la capture (Cup Giulietta Spider Racer) : 13-11-9-…-1, pole +1, meilleur tour +1, Global ×0.75.
  getElementById('evpts-scale').value='13, 11, 9, 7, 6, 5, 4, 3, 2, 1';
  getElementById('evpts-pole').value='1';
  getElementById('evpts-fastest-lap').value='1';
  getElementById('evpts-minpct').value='75';
  getElementById('evpts-joker').value='0';
  getElementById('evpts-coef').value='0.75';
  getElementById('evpts-double').checked=true;
  await vm.runInContext('saveEventPointsConfigForm()',sandbox);
  const put=calls.filter(c=>c.method==='PUT'&&c.url==='/api/events/'+fixture.event.slug).at(-1);
  assert.ok(put,'le barème est enregistré via PUT /api/events/<slug>');
  const cfg=put.body.pointsConfig;
  assert.deepEqual(cfg.pointsScale,[13,11,9,7,6,5,4,3,2,1]);
  assert.equal(cfg.polePoints,1);
  assert.equal(cfg.fastestLapPoints,1);
  assert.equal(cfg.minPercentDistance,0.75);
  assert.equal(cfg.jokerCount,0);
  assert.equal(cfg.globalCoef,0.75);
  assert.equal(cfg.doubleLongRaces,true);
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(pointsConfig())',sandbox)),cfg,'pointsConfig() suit le barème enregistré');
  assert.match(getElementById('event-points-status').textContent,/Barème enregistré/);
  assert.match(getElementById('event-points-status').textContent,/meilleur tour en course/);
  assert.doesNotMatch(getElementById('app').innerHTML,/Règlement affiché ≠ barème appliqué/,'le règlement saisi correspond désormais au barème appliqué');

  // Les points par course suivent l'échelle de l'événement (13 en tête, plus jamais 41) et le +1 meilleur tour
  // est attribué à un seul pilote classé par course.
  const race=JSON.parse(vm.runInContext(`JSON.stringify((()=>{const race=rounds()[1].sessions.find(s=>s.type==='RACE');const withFl=new Map(sessionPoints(race));const saved=eventContext.pointsConfig;eventContext.pointsConfig={...saved,fastestLapPoints:0};const without=new Map(sessionPoints(race));eventContext.pointsConfig=saved;const diffs=[];for(const [id,p] of withFl){if((without.get(id)||0)!==p)diffs.push([id,p-(without.get(id)||0)]);}return {max:Math.max(...withFl.values()),maxWithout:Math.max(...without.values()),diffs};})())`,sandbox));
  assert.equal(race.maxWithout,13,'la 1re place vaut 13 points (échelle de l\'événement), pas 41');
  assert.deepEqual(race.diffs,[[race.diffs[0][0],1]]);
  assert.ok(race.max===13||race.max===14,'la meilleure valeur de la course reste dans l\'échelle de l\'événement (13, ou 13 + 1 meilleur tour)');

  // La page publique de l'événement montre le barème appliqué : coefficient, bonus du meilleur tour et lignes du règlement.
  vm.runInContext("go('event')",sandbox);
  const evHome=getElementById('app').innerHTML;
  assert.match(evHome,/Coefficient Global<\/span><strong>×0\.75<\/strong><small>\+1 pt pole · \+1 pt meilleur tour · 75 % distance min\./);
  assert.match(evHome,/Format &amp; Barème<\/h2><p class="note">Manches à course unique \(1h\) à points doublés · \+1 pt pole en qualification · \+1 pt meilleur tour en course · 75 % de distance minimale pour marquer des points\./);
  assert.match(evHome,/Meilleur Temps en course/);
  assert.match(evHome,/13 - 11 - 9 - 7 - 6 - 5 - 4 - 3 - 2 - 1/);

  // Les lignes du règlement sportif se régénèrent depuis le barème réellement appliqué.
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';page='admin';render()",sandbox);
  vm.runInContext('regenerateSportingRulesFromPoints()',sandbox);
  const rulesHtml=getElementById('evinfo-sporting-rules').innerHTML;
  assert.match(rulesHtml,/value="Distribution des points"/);
  assert.match(rulesHtml,/value="13 - 11 - 9 - 7 - 6 - 5 - 4 - 3 - 2 - 1"/);
  assert.match(rulesHtml,/value="Bonus Pole Qualif"/);
  assert.match(rulesHtml,/value="\+1 point"/);
  assert.match(rulesHtml,/value="Meilleur Temps en course"/);
  assert.match(rulesHtml,/<input type="hidden" id="evinfo-rules-count" value="6">/);
  assert.match(rulesHtml,/value="Règle Joker"/);
  assert.match(getElementById('event-points-status').textContent,/régénérées depuis le barème/);
});

test('barème importé d\'un championnat AssettoHosting : le bonus BestLap devient le point du meilleur tour, sauf valeur GDSP explicite',async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  const fl=cfg=>JSON.parse(vm.runInContext(`eventContext.pointsConfig=${JSON.stringify(cfg)};JSON.stringify(pointsConfig().fastestLapPoints)`,sandbox));
  assert.equal(fl({pointsScale:[13,11,9],polePoints:1,bestLapPoints:1}),1,'BestLap AH = +1 pt meilleur tour appliqué au championnat');
  assert.equal(fl({pointsScale:[13,11,9],polePoints:1,bestLapPoints:1,fastestLapPoints:0}),1,'la valeur par défaut 0 ne masque pas le bonus AH');
  assert.equal(fl({pointsScale:[13,11,9],polePoints:1,bestLapPoints:1,fastestLapPoints:2}),2,'une valeur GDSP explicite reste prioritaire');
  assert.equal(fl({pointsScale:[13,11,9],polePoints:1}),0,'sans bonus AH ni GDSP : aucun point du meilleur tour');
  assert.equal(fl({pointsScale:[13,11,9],polePoints:1,bestLapPoints:0}),0,'BestLap AH à 0 : aucun point du meilleur tour');
});

test('Classement Joker activable ou non par événement : onglet, équipes, règlement et éditeur du barème',async()=>{
  const {sandbox,getElementById,calls}=makeBrowser();
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  // Lola (héritage) : le Joker reste actif sans réglage explicite.
  await vm.runInContext("go('classement')",sandbox);
  assert.match(getElementById('app').innerHTML,/Pilotes · Joker/);
  vm.runInContext("ranktab='equipes';render()",sandbox);
  assert.match(getElementById('app').innerHTML,/<th>Total Joker<\/th>/);

  // Règle par défaut : Lola ou jokerCount>0 → actif ; sinon (dont Opens/Fiestas/Trackdays) → inactif ; réglage explicite prioritaire.
  const rule=JSON.parse(vm.runInContext(`JSON.stringify([
    jokerEnabledFor({slug:'lola-t290-gdsp-championnat-2026',kind:'championship'},{jokerCount:0}),
    jokerEnabledFor({slug:'giulietta-cup',kind:'cup'},{jokerCount:5}),
    jokerEnabledFor({slug:'giulietta-cup',kind:'cup'},{jokerCount:0}),
    jokerEnabledFor({slug:'open-spa',kind:'open'},{jokerCount:0}),
    jokerEnabledFor({slug:'giulietta-cup',kind:'cup'},{jokerCount:0,jokerEnabled:true}),
    jokerEnabledFor({slug:'giulietta-cup',kind:'cup'},{jokerCount:5,jokerEnabled:false})
  ])`,sandbox));
  assert.deepEqual(rule,[true,true,false,false,true,false]);
  vm.runInContext("ranktab='pilotes'",sandbox);

  // Éditeur du barème : décocher « Classement Joker activé » → PUT jokerEnabled:false, nombre de manches conservé.
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';page='admin';render()",sandbox);
  assert.match(getElementById('app').innerHTML,/id="evpts-joker-on"[^>]*checked/);
  getElementById('evpts-scale').value='41, 38, 35';
  getElementById('evpts-joker').value='5';
  getElementById('evpts-joker-on').checked=false;
  await vm.runInContext('saveEventPointsConfigForm()',sandbox);
  const put=calls.filter(c=>c.method==='PUT'&&c.url==='/api/events/'+fixture.event.slug).at(-1);
  assert.equal(put.body.pointsConfig.jokerEnabled,false);
  assert.equal(put.body.pointsConfig.jokerCount,5);
  assert.equal(vm.runInContext('jokerEnabled()',sandbox),false);

  // Onglet Joker masqué, un lien « joker » retombe sur Pilotes, les équipes totalisent toutes les manches, règlement « Sans Joker ».
  vm.runInContext("ranktab='joker'",sandbox);
  await vm.runInContext("go('classement')",sandbox);
  let html=getElementById('app').innerHTML;
  assert.doesNotMatch(html,/Pilotes · Joker/);
  assert.match(html,/<h2>Classement général<\/h2>/);
  vm.runInContext("ranktab='equipes';render()",sandbox);
  html=getElementById('app').innerHTML;
  assert.match(html,/<th>Total<\/th>/);
  assert.doesNotMatch(html,/Total Joker/);
  assert.match(html,/toutes manches comprises/);
  const rules=JSON.parse(vm.runInContext("JSON.stringify(defaultSportingRules(eventContext,getEventInfo(eventContext),pointsConfig()))",sandbox));
  assert.deepEqual(rules.find(r=>r.label==='Règle Joker'),{label:'Règle Joker',value:'Sans Joker'});
  vm.runInContext("ranktab='pilotes'",sandbox);
});

test('Classements : la colonne Voiture affiche la livrée (skin) du pilote au lieu du nom du modèle',async()=>{
  const {sandbox,getElementById}=makeBrowser();
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext(`
    eventContext.slug='giulietta-cup';eventContext.kind='cup';
    eventContext.data={...eventContext.data,ahServer:'https://fr2.assettohosting.com:50648',
      ahEntrants:[{name:'Tofusan',car:'alfa_romeo_giulietta_spider',skin:'gara_01',team:''}]};
    sessions.forEach(s=>s.results.forEach(r=>{r.__modelBefore=r.model;r.model='alfa_romeo_giulietta_spider';}));
    ranktab='pilotes';`,sandbox);
  await vm.runInContext("go('classement')",sandbox);
  const html=getElementById('app').innerHTML;
  assert.match(html,/<th>Voiture<\/th>/);
  assert.doesNotMatch(html,/<th>Modèle<\/th>/);
  // Pilote dont la livrée est connue (inscrits AssettoHosting) : aperçu de la livrée, repli sur le modèle si l'image échoue.
  assert.match(html,/<img class="car-thumb" src="\/api\/ah-skin-preview\?server=https%3A%2F%2Ffr2\.assettohosting\.com%3A50648&amp;model=alfa_romeo_giulietta_spider&amp;skin=gara_01" alt="Voiture de Tofusan" loading="lazy" onerror="this\.hidden=true;this\.nextElementSibling\.hidden=false"><span class="muted" hidden>alfa_romeo_giulietta_spider<\/span>/);
  // Pilote sans livrée connue : nom du modèle, jamais une image inventée.
  assert.match(html,/<span class="muted">alfa_romeo_giulietta_spider<\/span>/);
  assert.ok((html.match(/<img class="car-thumb"/g)||[]).length>=1);

  // Livrée importée dans la fiche voiture (carSheets) : image locale prioritaire sur l'aperçu AH.
  const liveryImage='assets/mod-previews/'+'a'.repeat(64)+'.jpg';
  vm.runInContext(`eventContext.data.carSheets=[{id:'alfa_romeo_giulietta_spider',liveries:[{id:'gara_01',image:${JSON.stringify(liveryImage)},name:'Gara 01'}]}];ranktab='joker';`,sandbox);
  await vm.runInContext("go('classement')",sandbox);
  assert.match(getElementById('app').innerHTML,new RegExp('<img class="car-thumb" src="/assets/mod-previews/a{64}\\.jpg" alt="Voiture de Tofusan" loading="lazy">'));

  // Onglet Joker et Trophée du mérite : pas de colonneVoiture côté équipes.
  vm.runInContext("ranktab='equipes';render()",sandbox);
  const teams=getElementById('app').innerHTML;
  assert.doesNotMatch(teams,/<th>Voiture<\/th>/);
  assert.doesNotMatch(teams,/car-thumb/);
  // Le fixture est partagé entre les tests : ne pas laisser les modèles modifiés.
  vm.runInContext("sessions.forEach(s=>s.results.forEach(r=>{if(r.__modelBefore===undefined)delete r.model;else r.model=r.__modelBefore;delete r.__modelBefore;}))",sandbox);
});

test('Création d’événement : le classement Joker est activé ou non à la création, le nombre de manches n’est demandé que s’il est activé',async()=>{
  const {sandbox,calls}=makeBrowser([],(url,opts)=>{
    if(url==='/api/events'&&opts.method==='POST')return response({error:'Arrêt du scénario de test après capture'},409);
    return null;
  });
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("localModsCatalog={scannedAt:'2026-11-11',sources:[],cars:[],tracks:[]};adminAuth=true",sandbox);
  const prompts=[];sandbox.prompt=()=>prompts.shift()??null;
  // Sans Joker (Annuler) : aucun prompt de nombre de manches, jokerCount 0.
  sandbox.confirm=()=>false;
  prompts.push('Cup Giulietta','cup','giulietta-cup','0.75','13,11,9,7,6,5,4,3,2,1');
  await vm.runInContext('createEventPrompt()',sandbox);
  let body=calls.find(c=>c.url==='/api/events'&&c.method==='POST').body;
  assert.equal(body.pointsConfig.jokerEnabled,false);
  assert.equal(body.pointsConfig.jokerCount,0);
  assert.deepEqual(body.pointsConfig.pointsScale,[13,11,9,7,6,5,4,3,2,1]);
  // Avec Joker (OK) : le nombre de meilleures manches est demandé puis enregistré.
  calls.length=0;
  sandbox.confirm=()=>true;
  prompts.length=0;prompts.push('Cup Deux','cup','cup-deux','0.75','13,11,9','5');
  await vm.runInContext('createEventPrompt()',sandbox);
  body=calls.find(c=>c.url==='/api/events'&&c.method==='POST').body;
  assert.equal(body.pointsConfig.jokerEnabled,true);
  assert.equal(body.pointsConfig.jokerCount,5);
  // Plateau coché dans l'événement ouvert : repris seulement si la case est cochée (décochée par défaut).
  vm.runInContext("currentSlug='lola-t290';eventContext={slug:'lola-t290',name:'Lola T290',data:{}};readLocalModSelection=()=>({version:1,cars:[{id:'lola',name:'Lola T290'}],track:null,tracks:[{id:'spa',trackId:'spa',name:'Spa'}]});importSelectedLiveries=async()=>{};requestLocalCircuitImport=async()=>({})",sandbox);
  const labels=[];
  sandbox.confirm=label=>{labels.push(label);return /Joker|1 heure/.test(label)?false:false;};
  calls.length=0;prompts.length=0;prompts.push('Open Trois','open','open-trois','0.5','10,8');
  await vm.runInContext('createEventPrompt()',sandbox);
  assert.match(labels.at(-1),/Reprendre le plateau de « Lola T290 » \(1 voiture · Spa\)/);
  body=calls.find(c=>c.url==='/api/events'&&c.method==='POST').body;
  assert.equal(body.data?.modSelection,undefined);
  sandbox.confirm=label=>/Reprendre le plateau/.test(label);
  calls.length=0;prompts.length=0;prompts.push('Open Quatre','open','open-quatre','0.5','10,8');
  await vm.runInContext('createEventPrompt()',sandbox);
  body=calls.find(c=>c.url==='/api/events'&&c.method==='POST').body;
  assert.equal(body.data.modSelection.cars[0].id,'lola');
});

test('moteur mobile : le classement Joker suit le même réglage par événement que le site',()=>{
  const mobile={console,Map,Set,Date,Math,Promise};mobile.window=mobile;vm.createContext(mobile);
  vm.runInContext(fs.readFileSync(path.join(root,'mobile/results-engine.js'),'utf8'),mobile);vm.runInContext(patchSource,mobile);
  const flag=cfg=>mobile.gdspMobileResults.calculate({slug:'giulietta-cup',kind:'cup',points_config:cfg,data:{sessions:[],penMap:{}}}).jokerEnabled;
  assert.equal(flag({jokerCount:5}),true);
  assert.equal(flag({jokerCount:0}),false,'sans nombre de manches ni réglage explicite, pas de Joker');
  assert.equal(flag({jokerCount:0,jokerEnabled:true}),true);
  assert.equal(flag({jokerCount:5,jokerEnabled:false}),false);
  assert.equal(mobile.gdspMobileResults.calculate({slug:'lola-t290-gdsp-championnat-2026',kind:'championship',points_config:{jokerCount:0},data:{sessions:[],penMap:{}}}).jokerEnabled,true);
  assert.equal(mobile.gdspMobileResults.calculate({slug:'open-spa',kind:'open',points_config:{jokerCount:0},data:{sessions:[],penMap:{}}}).jokerEnabled,false);
});

test('Règlement sportif → barème : « Enregistrer la présentation » propose d’appliquer la distribution, la pole et le meilleur tour saisis aux classements',async()=>{
  const {sandbox,getElementById,calls}=makeBrowser();
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';page='admin';render()",sandbox);
  // Lignes saisies comme dans la capture : le barème appliqué est encore 41/38/35 sans point du meilleur tour.
  const rows=[['Catégorie','Alfa Romeo Giulietta Spider Racer'],['Distribution des points','13 - 11 - 9 - 7 - 6 - 5 - 4 - 3 - 2 - 1'],['Bonus Pole Qualif','+1 point'],['Meilleur Temps en course','+1 Point']];
  getElementById('evinfo-rules-count').value=String(rows.length);
  rows.forEach(([label,value],i)=>{getElementById('evinfo-rule-label-'+i).value=label;getElementById('evinfo-rule-value-'+i).value=value;});
  const confirms=[];sandbox.confirm=q=>{confirms.push(q);return true;};
  await vm.runInContext('saveEventInfoForm()',sandbox);
  assert.equal(confirms.length,1,'une seule proposition, avec le résumé des règles détectées');
  assert.match(confirms[0],/échelle 13\/11\/9… \(10 places\)/);
  assert.match(confirms[0],/pole \+1/);
  assert.match(confirms[0],/meilleur tour en course \+1/);
  const put=calls.filter(c=>c.method==='PUT'&&c.url==='/api/events/'+fixture.event.slug).at(-1);
  assert.ok(put,'le barème déduit du règlement est enregistré');
  assert.deepEqual(put.body.pointsConfig.pointsScale,[13,11,9,7,6,5,4,3,2,1]);
  assert.equal(put.body.pointsConfig.polePoints,1);
  assert.equal(put.body.pointsConfig.fastestLapPoints,1);
  assert.equal(vm.runInContext('pointsConfig().fastestLapPoints',sandbox),1);
  // Les points du meilleur tour sont désormais intégrés au championnat : un seul pilote classé par course reçoit le bonus.
  const fl=JSON.parse(vm.runInContext(`JSON.stringify((()=>{const race=rounds()[1].sessions.find(s=>s.type==='RACE');const withFl=new Map(sessionPoints(race));const saved=eventContext.pointsConfig;eventContext.pointsConfig={...saved,fastestLapPoints:0};const without=new Map(sessionPoints(race));eventContext.pointsConfig=saved;const diffs=[];for(const [id,p] of withFl){if((without.get(id)||0)!==p)diffs.push(p-(without.get(id)||0));}return diffs;})())`,sandbox));
  assert.deepEqual(fl,[1]);
  assert.match(getElementById('event-points-status').textContent,/Règlement appliqué au barème : .*meilleur tour en course \+1/);
  // La présentation elle-même a bien été enregistrée.
  const post=calls.filter(c=>c.url==='/api/events/'+fixture.event.slug+'/data'&&c.method==='POST').at(-1);
  assert.deepEqual(post.body.eventInfo.sportingRules.map(r=>r.label),rows.map(r=>r[0]));
  // Sans divergence (règlement identique au barème), aucune proposition.
  confirms.length=0;
  vm.runInContext("adminTab='events';page='admin';render()",sandbox);
  getElementById('evinfo-rules-count').value='1';
  getElementById('evinfo-rule-label-0').value='Bonus Pole Qualif';
  getElementById('evinfo-rule-value-0').value='+1 point';
  await vm.runInContext('saveEventInfoForm()',sandbox);
  assert.equal(confirms.length,0,'pas de proposition quand le règlement correspond au barème');
});

test('parseSportingRulesToPoints : seules les règles clairement décrites sont lues (échelle complète, pole, meilleur tour, distance, 1 h, Joker)',async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  const parse=(rows,cfg)=>JSON.parse(vm.runInContext(`JSON.stringify((()=>{const r=parseSportingRulesToPoints(${JSON.stringify(rows)},Object.assign({pointsScale:[41,38,35],polePoints:1,fastestLapPoints:0,doubleLongRaces:false,minPercentDistance:0.75,jokerCount:0,jokerEnabled:false},${JSON.stringify(cfg||{})}));return r?{cfg:{pointsScale:r.cfg.pointsScale,polePoints:r.cfg.polePoints,fastestLapPoints:r.cfg.fastestLapPoints,doubleLongRaces:r.cfg.doubleLongRaces,minPercentDistance:r.cfg.minPercentDistance,jokerCount:r.cfg.jokerCount,jokerEnabled:r.cfg.jokerEnabled},changes:r.changes}:null;})())`,sandbox));
  assert.deepEqual(parse([{label:'Top 5 barème',value:'41 · 38 · 35 · 32 · 30 pts…'}]),null,'un aperçu « Top 5 » tronqué ne remplace jamais l’échelle');
  assert.deepEqual(parse([{label:'Catégorie',value:'Alfa Romeo Giulietta Spider Racer 1961 13 - 11'}]),null,'une ligne qui n’est pas une règle de barème est ignorée');
  assert.deepEqual(parse([
    {label:'Distribution des points',value:'13 - 11 - 9 - 7 - 6 - 5 - 4 - 3 - 2 - 1'},
    {label:'Bonus Pole Qualif',value:'+1 point'},
    {label:'Meilleur Temps en course',value:'+1 Point'},
    {label:'Distance minimale',value:'75 % pour marquer'},
    {label:'Course longue (1h)',value:'Points doublés (×2)'},
    {label:'Règle Joker',value:'Sans Joker'}
  ]),{cfg:{pointsScale:[13,11,9,7,6,5,4,3,2,1],polePoints:1,fastestLapPoints:1,doubleLongRaces:true,minPercentDistance:0.75,jokerCount:0,jokerEnabled:false},
       changes:['échelle 13/11/9… (10 places)','pole +1','meilleur tour en course +1','distance minimale 75 %','course unique 1 h ×2','sans Joker']});
  assert.deepEqual(parse([{label:'Bonus Pole Qualif',value:'Aucun'},{label:'Meilleur tour',value:'Aucun'},{label:'Règle Joker',value:'5 meilleures manches'}]),
    {cfg:{pointsScale:[41,38,35],polePoints:0,fastestLapPoints:0,doubleLongRaces:false,minPercentDistance:0.75,jokerCount:5,jokerEnabled:true},changes:['pole +0','meilleur tour en course +0','Joker : 5 meilleures manches']});
  assert.deepEqual(parse([{label:'Course longue (1h)',value:'Barème standard'},{label:'Règle Joker',value:'Toutes les manches'}]),
    {cfg:{pointsScale:[41,38,35],polePoints:1,fastestLapPoints:0,doubleLongRaces:false,minPercentDistance:0.75,jokerCount:0,jokerEnabled:true},changes:['course unique 1 h ×1','Joker : toutes les manches']});
  // Bouton « Appliquer les lignes du règlement au barème » : lit la saisie en cours du formulaire.
  const {sandbox:sandbox2,getElementById,calls}=makeBrowser();
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';page='admin';render()",sandbox2);
  assert.match(getElementById('app').innerHTML,/Appliquer les lignes du règlement au barème/);
  getElementById('evinfo-rules-count').value='2';
  getElementById('evinfo-rule-label-0').value='Distribution des points';getElementById('evinfo-rule-value-0').value='13 - 11 - 9 - 7 - 6 - 5 - 4 - 3 - 2 - 1';
  getElementById('evinfo-rule-label-1').value='Meilleur Temps en course';getElementById('evinfo-rule-value-1').value='+1 Point';
  await vm.runInContext('applySportingRulesFromEditor()',sandbox2);
  const put=calls.filter(c=>c.method==='PUT'&&c.url==='/api/events/'+fixture.event.slug).at(-1);
  assert.deepEqual(put.body.pointsConfig.pointsScale,[13,11,9,7,6,5,4,3,2,1]);
  assert.equal(put.body.pointsConfig.fastestLapPoints,1);
  assert.match(getElementById('event-points-status').textContent,/Règlement appliqué au barème/);
  // Rien d'exploitable : aucun PUT, message explicite.
  calls.length=0;
  getElementById('evinfo-rules-count').value='1';
  getElementById('evinfo-rule-label-0').value='Départ';getElementById('evinfo-rule-value-0').value='19h30';
  getElementById('evinfo-rules-count').value='1';
  await vm.runInContext('applySportingRulesFromEditor()',sandbox2);
  assert.equal(calls.filter(c=>c.method==='PUT').length,0);
  assert.match(getElementById('event-points-status').textContent,/Rien à appliquer/);
});

test('Point du meilleur tour : rappel du barème sur les Classements, badge sur les Résultats et diagnostic administrateur',async()=>{
  const {sandbox,getElementById}=makeBrowser();
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext(`eventContext.pointsConfig={...pointsConfig(),pointsScale:[13,11,9,7,6,5,4,3,2,1],polePoints:1,fastestLapPoints:1,doubleLongRaces:false,jokerCount:0};`,sandbox);
  // Classements : le barème réellement appliqué est rappelé sous le titre.
  await vm.runInContext("go('classement')",sandbox);
  const rankHtml=getElementById('app').innerHTML;
  assert.match(rankHtml,/<b>Barème appliqué :<\/b> échelle 13\/11\/9\/7\/6… \(10 places\) · pole \+1 · meilleur tour en course \+1 · 75 % de distance · /);
  // Résultats : le détenteur du meilleur tour (parmi les classés) porte un badge +1, un seul par course.
  vm.runInContext("round=rounds().findIndex(r=>r.sessions.some(s=>s.type==='RACE'))",sandbox);
  const raceIdx=JSON.parse(vm.runInContext("JSON.stringify(rounds()[round].sessions.map((s,i)=>s.type==='RACE'?i:-1).filter(i=>i>=0))",sandbox));
  const holders=[];
  for(const idx of raceIdx){
    vm.runInContext(`sessionIndex=${idx};eventtab='resultats';go('manches')`,sandbox);
    const html=getElementById('app').innerHTML;
    assert.equal((html.match(/\+\d+ meilleur tour<\/span>/g)||[]).length,1,'une seule ligne prime par course');
    holders.push(html.match(/<b>([^<]+)<\/b><\/td><td>[^<]*<\/td><td>[^<]*<\/td><td>[^<]*<\/td><td>[^<]*<span class="tag"[^>]*>\+1 meilleur tour/)?.[1]||'');
    assert.equal((html.match(/title="Meilleur tour en course : \+1 pt au championnat/g)||[]).length,1);
  }
  // Diagnostic administrateur : mêmes pilotes, même bonus, course par course.
  const diag=vm.runInContext('fastestLapDiagnosis()',sandbox);
  assert.match(diag,/^Barème : meilleur tour en course = \+1 pt par course \(parmi les pilotes classés\)\. /);
  assert.equal((diag.match(/→ \+1 pt/g)||[]).length,raceIdx.length);
  for(const name of holders)if(name)assert.ok(diag.includes(name),'le détenteur '+name+' est nommé dans le diagnostic');
  // Bonus à 0 : aucun badge, le diagnostic et le rappel du barème le disent.
  vm.runInContext("eventContext.pointsConfig={...pointsConfig(),fastestLapPoints:0}",sandbox);
  vm.runInContext(`sessionIndex=${raceIdx[0]};go('manches')`,sandbox);
  assert.doesNotMatch(getElementById('app').innerHTML,/meilleur tour<\/span>/);
  assert.match(vm.runInContext('fastestLapDiagnosis()',sandbox),/bonus à 0 dans le barème/);
  await vm.runInContext("go('classement')",sandbox);
  assert.match(getElementById('app').innerHTML,/meilleur tour en course aucun · 75 % de distance/);
});

test('Nationalité des pilotes : saisie administrateur par code pays, drapeau sur les Classements, Résultats, Pilotes et la fiche',async()=>{
  const custom={slug:'flags-cup',name:'Coupe Drapeaux',kind:'cup',updated_at:'2026-11-20T12:00:00Z',points_config:{pointsScale:[10,8,6]},data:{
    sessions:[{type:'RACE',date:'2026-11-01T21:00:00Z',track:'spa',results:[{id:'alice',name:'Alice',team:'A',grid:1,laps:12,best:89000,time:1200000},{id:'bob',name:'Bob',team:'B',grid:2,laps:12,best:90000,time:1210000}],laps:[{id:'alice',time:89000},{id:'bob',time:90000}],events:[]}],
    penMap:{},driverNationalities:{alice:' fr ',bob:'ZZ',carol:42},
    ahEntrants:[{name:'Charlie',team:'C',car:'car_c'}]
  }};
  // Annuaire global servi par le serveur (fichier data/global-drivers.json) : les saisies vont ici, jamais dans l'événement.
  const registry={drivers:{}};
  const {sandbox,getElementById,calls}=makeBrowser([custom],(url,opts={})=>{
    if(url==='/api/events/flags-cup'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(custom)));
    if(url==='/api/events/flags-cup/data'&&opts.method==='POST'){custom.data=JSON.parse(opts.body);return response({ok:true});}
    if(url==='/api/global-drivers'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(registry)));
    if(url==='/api/global-drivers'&&opts.method==='PUT'){registry.drivers=JSON.parse(opts.body).drivers;return response({ok:true});}
    return null;
  });
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("switchEvent('flags-cup')",sandbox);
  const run=src=>vm.runInContext(src,sandbox);
  // Annuaire global chargé au démarrage + saisies antérieures stockées dans l'événement : normalisées, sinon ignorées.
  assert.equal(JSON.stringify(run('globalDriverRegistry')),'{}');
  assert.equal(run("driverNationality('alice')"),'FR','saisie antérieure de l’événement toujours lue');assert.equal(run("driverNationality('bob')"),'','code hors liste ignoré');assert.equal(run("driverNationality('carol')"),'','valeur non textuelle ignorée');assert.equal(run("driverNationality('inconnu')"),'');
  registry.drivers.alice={name:'Alice',nationality:'it'};
  await run('loadGlobalDrivers()');
  assert.equal(run("driverNationality('alice')"),'IT','l’annuaire global prime sur la saisie de l’événement');assert.equal(run('globalDriverRegistry.alice.name'),'Alice');
  registry.drivers.alice={nationality:'XX'};await run('loadGlobalDrivers()');
  assert.equal(JSON.stringify(run('globalDriverRegistry')),'{}','entrée invalide écartée à la lecture');
  const flag='<img class="driver-flag" src="/assets/flags/fr.svg" alt="Drapeau : France" title="France" loading="lazy">';
  assert.equal(run("driverFlag('alice')"),flag);assert.equal(run("driverFlag('bob')"),'');assert.equal(run("driverFlag('inconnu')"),'');
  assert.equal(run("countryLabel('BE')"),'Belgique');
  // Classements : drapeau devant le nom, dans chaque tableau ; rien pour Bob.
  await run("go('classement')");
  let html=getElementById('app').innerHTML;
  assert.ok(html.includes('<td>'+flag+'<b>Alice</b>'),'classement : drapeau devant Alice');assert.ok(html.includes('<td><b>Bob</b>'),'classement : pas de drapeau pour Bob');
  assert.doesNotMatch(html,/flags\/zz\.svg/,'aucun drapeau pour un code hors liste');
  // Résultats de la course : même drapeau devant le nom.
  run('openEventRoundResult(0)');
  html=getElementById('app').innerHTML;
  assert.ok(html.includes('<td>'+flag+'<b>Alice</b>'),'résultats : drapeau devant Alice');assert.ok(html.includes('<td><b>Bob</b>'),'résultats : pas de drapeau pour Bob');
  // Pilotes : vignette et fiche.
  run("driverId='';page='pilotes';render()");
  html=getElementById('app').innerHTML;
  assert.ok(html.includes('<h3>'+flag+'Alice</h3>'),'vignette pilote : drapeau');assert.ok(html.includes('<h3>Bob</h3>'),'vignette pilote : pas de drapeau pour Bob');
  run("driverId='alice';page='pilotes';render()");
  html=getElementById('app').innerHTML;
  assert.ok(html.includes('<h1>'+flag+'Alice</h1><div class="drv-team-line">France · A</div>'),'fiche pilote : drapeau et pays');
  // Administration / Pilotes & équipes : drapeau seul et renvoi vers l'Annuaire, aucune saisie ici.
  run("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='drivers';page='admin';render()");
  html=getElementById('app').innerHTML;
  assert.doesNotMatch(html,/aria-label="Nationalité de/,'la nationalité ne se saisit plus dans Pilotes & équipes');
  assert.ok(html.includes(flag),'drapeau d’Alice affiché');assert.match(html,/adminOpenTool\('driverdir'\)/);
  assert.match(html,/aria-label="Équipe de Alice"/,'équipe modifiable sur le même écran');
  // Annuaire pilotes : champ code pays avec suggestions, valeur courante, bouton dédié.
  run("adminTab='driverdir';render()");await new Promise(r=>setImmediate(r));run('render()');
  html=getElementById('app').innerHTML;
  assert.match(html,/<datalist id="adm-nationality-options"><option value="AC">[^<]+<\/option>/);assert.match(html,/<option value="FR">France<\/option><option value="GA">Gabon<\/option>/);assert.match(html,/<option value="GB">Royaume-Uni<\/option>/);assert.equal((html.match(/<option value="[A-Z]{2}">/g)||[]).length,vm.runInContext('eventFlagCodes.size',sandbox),'une suggestion par code pays');
  assert.match(html,/aria-label="Nationalité de Alice"[^>]*list="adm-nationality-options"[^>]*value="FR"/);assert.match(html,/aria-label="Nationalité de Bob"[^>]*value=""/);
  assert.ok((html.match(/saveDriverNationality\(this\)/g)||[]).length>=2,'un bouton Nationalité par pilote');
  assert.match(html,/indépendante des événements/,'le texte explique que la saisie est globale');
  // Enregistrement : code saisi normalisé, écrit dans l'annuaire global (PUT /api/global-drivers) — jamais dans l'événement.
  const dataSaves=()=>calls.filter(c=>c.url.endsWith('/data')).length;
  sandbox.button={parentElement:{dataset:{id:'alice'},querySelector:()=>({value:' be '})}};
  await run('saveDriverNationality(button)');
  assert.deepEqual(calls.findLast(c=>c.url==='/api/global-drivers'&&c.method==='PUT').body.drivers.alice,{nationality:'BE',name:'Alice'});
  assert.deepEqual(registry.drivers.alice,{nationality:'BE',name:'Alice'});
  assert.equal(run("driverNationality('alice')"),'BE');assert.equal(run("driverFlag('alice')"),flag.replace('fr.svg','be.svg').replace(/France/g,'Belgique'));
  assert.match(getElementById('event-poster-status').textContent,/Nationalité enregistrée pour Alice \(Belgique\)/);
  assert.equal(custom.data.driverNationalities.alice,' fr ','les données de l’événement ne sont pas modifiées');assert.equal(dataSaves(),0);
  // Retrait : champ vidé → entrée supprimée de l'annuaire ; la saisie antérieure de l'événement redevient visible.
  sandbox.button={parentElement:{dataset:{id:'alice'},querySelector:()=>({value:''})}};
  await run('saveDriverNationality(button)');
  assert.ok(!('alice' in calls.findLast(c=>c.url==='/api/global-drivers'&&c.method==='PUT').body.drivers),'entrée retirée de l’annuaire');
  assert.equal(run("driverNationality('alice')"),'FR','retombée sur la saisie antérieure de l’événement');
  // Inscrit AssettoHosting sans résultat : même champ, calé sur l'identifiant de sa fiche pilote.
  const charlieId=run("eventDrivers().find(d=>d.name==='Charlie').id");
  assert.match(charlieId,/^ah-entrant-/);
  run("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='driverdir';page='admin';render()");
  html=getElementById('app').innerHTML;
  assert.match(html,new RegExp('<label data-driver-id="'+charlieId.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'"[^>]*><input aria-label="Nationalité de Charlie"'));
  const deletionRow={dataset:{id:'ah-entrant:charlie'},querySelector:()=>({value:' ch '})};
  sandbox.button={parentElement:deletionRow,closest:sel=>sel==='[data-driver-id]'?{dataset:{driverId:charlieId},querySelector:()=>({value:' ch '})}:deletionRow};
  await run('saveDriverNationality(button)');
  assert.deepEqual(registry.drivers[charlieId],{nationality:'CH',name:'Charlie'},'identifiant de fiche pilote + nom conservés');assert.equal(dataSaves(),0,'aucune écriture dans l’événement');
  assert.equal(run("driverNationality("+JSON.stringify(charlieId)+")"),'CH');assert.ok(run('driverGrid(eventDrivers())').includes('<h3><img class="driver-flag" src="/assets/flags/ch.svg" alt="Drapeau : Suisse" title="Suisse" loading="lazy">Charlie</h3>'),'vignette de l’inscrit : drapeau');
  run("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='driverdir';page='admin';render()");
  assert.match(getElementById('app').innerHTML,new RegExp('aria-label="Nationalité de Charlie"[^>]*value="CH"'));
  // Code invalide : rien n'est enregistré, message explicite.
  const before=calls.filter(c=>c.url==='/api/global-drivers'&&c.method==='PUT').length;
  sandbox.button={parentElement:{dataset:{id:'alice'},querySelector:()=>({value:'XX'})}};
  await run('saveDriverNationality(button)');
  assert.equal(calls.filter(c=>c.url==='/api/global-drivers'&&c.method==='PUT').length,before,'aucune sauvegarde pour un code invalide');
  assert.match(getElementById('event-poster-status').textContent,/Code pays invalide pour Alice/);
  // Échec serveur : message d'erreur, bandeau d'alerte avec relecture / nouvel envoi, liste locale conservée.
  const failing=makeBrowser([custom],(url,opts={})=>{
    if(url==='/api/events/flags-cup'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(custom)));
    if(url==='/api/global-drivers'&&opts.method==='PUT')return response({error:'ko'},500);
    return null;
  });
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("switchEvent('flags-cup');adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='drivers';page='admin';render()",failing.sandbox);
  failing.sandbox.button={parentElement:{dataset:{id:'alice'},querySelector:()=>({value:' be '})}};
  await vm.runInContext('saveDriverNationality(button)',failing.sandbox);
  assert.match(failing.getElementById('event-poster-status').textContent,/non enregistrée sur le serveur/);
  assert.match(failing.getElementById('app').innerHTML,/sauvegarde serveur non confirmée/,'bandeau d’alerte');
  assert.match(failing.getElementById('app').innerHTML,/Réessayer la sauvegarde locale vers le serveur/);
  assert.equal(vm.runInContext("driverNationality('alice')",failing.sandbox),'BE','la saisie locale reste affichée');
});

test('Annuaire pilotes (Administration → Outils du paddock) : tous les pilotes de tous les événements, nationalité globale, filtre',async()=>{
  const custom={slug:'flags-cup',name:'Coupe Drapeaux',kind:'cup',updated_at:'2026-11-20T12:00:00Z',points_config:{pointsScale:[10,8,6]},data:{
    sessions:[{type:'RACE',date:'2026-11-01T21:00:00Z',track:'spa',results:[{id:'alice',name:'Alice',team:'A',grid:1,laps:12,best:89000,time:1200000},{id:'bob',name:'Bob',team:'B',grid:2,laps:12,best:90000,time:1210000}],laps:[],events:[]}],
    penMap:{},ahEntrants:[{name:'Charlie',team:'C',car:'car_c'},{name:'Alice',team:'A',car:'car_a'},{name:'GDSP Broadcast',team:'',car:'svc'}]
  }};
  const registry={drivers:{bob:{name:'Bob',nationality:'BE'}}};
  const {sandbox,getElementById,calls}=makeBrowser([custom],(url,opts={})=>{
    if(url==='/api/events/flags-cup'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(custom)));
    if(url==='/api/global-drivers'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(registry)));
    if(url==='/api/global-drivers'&&opts.method==='PUT'){registry.drivers=JSON.parse(opts.body).drivers;return response({ok:true});}
    return null;
  });
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  const run=src=>vm.runInContext(src,sandbox);
  run("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='driverdir';page='admin';render()");
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  let html=getElementById('app').innerHTML;
  assert.match(html,/<h2>Annuaire des pilotes<\/h2>/);assert.match(html,/indépendante des événements/);assert.match(html,/Sauvegarde complète/);
  assert.match(html,/<option value="FR">France<\/option>/);assert.doesNotMatch(html,/Chargement des événements/,'tous les événements sont chargés');
  run("filterDriverDirectory('ali')");
  // La liste est l'union des pilotes de tous les événements du catalogue (données chargées à la demande).
  const names=JSON.parse(JSON.stringify(run('allEventsDriverDirectory().map(d=>d.name)')));
  for(const name of ['Alice','Bob','Charlie'])assert.ok(names.includes(name),'annuaire : '+name);
  assert.ok(names.length>3,'pilotes de l’autre événement du catalogue également listés');assert.ok(calls.some(c=>c.url==='/api/events/flags-cup'),'données de chaque événement chargées');
  assert.ok(!names.includes('GDSP Broadcast'),'inscrits de service exclus');
  const directory=JSON.parse(JSON.stringify(run('allEventsDriverDirectory()')));
  const alice=directory.find(d=>d.name==='Alice'),charlie=directory.find(d=>d.name==='Charlie');
  assert.deepEqual([...alice.events],['flags-cup']);assert.equal(charlie.id,run("'ah-entrant-'+shaShort('charlie')"),'même identifiant synthétique que la fiche pilote (eventDrivers)');
  assert.ok(html.includes('<td><img class="driver-flag" src="/assets/flags/be.svg" alt="Drapeau : Belgique" title="Belgique" loading="lazy"><b>Bob</b></td>'),'drapeau de l’annuaire devant le nom');
  assert.match(html,new RegExp('aria-label="Nationalité de Bob"[^>]*value="BE"'));assert.match(html,new RegExp('aria-label="Nationalité de Alice"[^>]*value=""'));
  assert.ok(html.includes(directory.length+' pilote(s) · 1 nationalité(s) renseignée(s)'),'compteur');
  assert.ok(html.includes('id="adm-driverdir-rows"'),'corps de table filtrable');
  // Enregistrement depuis l'annuaire (aucun événement courant sélectionné) : identifiant et nom conservés.
  const row={dataset:{},querySelector:()=>({value:' it '})};
  sandbox.button={parentElement:row,closest:sel=>sel==='[data-driver-id]'?{dataset:{driverId:alice.id,driverName:'Alice'},querySelector:()=>({value:' it '})}:row};
  await run('saveDriverNationality(button)');
  assert.deepEqual(registry.drivers[alice.id],{nationality:'IT',name:'Alice'});assert.equal(run('globalDriverRegistry['+JSON.stringify(alice.id)+'].nationality'),'IT');
  assert.match(getElementById('event-poster-status').textContent,/Nationalité enregistrée pour Alice \(Italie\)/);
  run("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='driverdir';page='admin';render()");
  html=getElementById('app').innerHTML;
  assert.ok(html.includes('<td><img class="driver-flag" src="/assets/flags/it.svg" alt="Drapeau : Italie" title="Italie" loading="lazy"><b>Alice</b></td>'));
  // Le drapeau de l'annuaire s'affiche aussi sur le Classement global et la fiche globale (inter-événements).
  assert.equal(run("driverFlag("+JSON.stringify(alice.id)+")"),'<img class="driver-flag" src="/assets/flags/it.svg" alt="Drapeau : Italie" title="Italie" loading="lazy">');
  assert.ok(calls.filter(c=>c.url.endsWith('/data')).length===0,'l’annuaire n’écrit jamais dans un événement');
});

test('Les liens des encadrés sont cliquables sans laisser passer du HTML ou un protocole dangereux',async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const html=vm.runInContext("renderEventRichText('Ligne 1\\n[Consignes](https://example.com/rules) et https://example.com/format. [Refusé](javascript:alert(1)) <img src=x onerror=alert(1)>')",sandbox);
  assert.match(html,/<br>/);
  assert.match(html,/href="https:\/\/example\.com\/rules"/);
  assert.match(html,/href="https:\/\/example\.com\/format"/);
  assert.doesNotMatch(html,/href="javascript:/i);
  // Aucune image injectée par le texte : seules les icônes du site (assets/icons) sont des <img>.
  // Aucune image injectée par le texte : seules les icônes du site (assets/icons) sont des <img>.
  assert.doesNotMatch(html,/<img\b(?![^>]*class="gdsp-icon " src="\/assets\/icons\/[a-z-]+\.svg")/i);
  assert.match(html,/&lt;img/);
});

test('Commission round selector retains the displayed selection after switching and rerendering', async () => {
  const { sandbox } = makeBrowser();
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(vm.runInContext('rounds().length >= 2', sandbox));
  // Each call to rounds() returns fresh objects, as in the administration render.
  for (const index of [0, 1, 0, 1]) {
    vm.runInContext(`selectedRaceAdj=${index}`, sandbox);
    const html = vm.runInContext('renderAdjPanel(rounds()[selectedRaceAdj])', sandbox);
    const select = html.match(/<select[^>]*>([\s\S]*?)<\/select>/)[1];
    assert.match(select, new RegExp(`<option value="${index}" selected>`));
    assert.equal((select.match(/ selected/g) || []).length, 1);
    const expectedTrack = vm.runInContext('esc(track(rounds()[selectedRaceAdj].track))', sandbox);
    assert.ok(select.includes(`selected>Manche ${index + 1} · ${expectedTrack}</option>`));
  }
});


test('Global levels follow fixed displayed-score bands rather than population quartiles', async () => {
  const { sandbox } = makeBrowser();
  await new Promise(resolve => setTimeout(resolve, 0));
  for (const [score, level] of [[0,4],[40,4],[40.49,4],[40.5,3],[41,3],[60,3],[60.5,2],[61,2],[80,2],[80.5,1],[81,1],[100,1]]) {
    assert.equal(vm.runInContext(`globalLevelForScore(${score})`, sandbox), level, `score ${score}`);
  }
  const ratings = vm.runInContext('globalPerformanceRatings()', sandbox);
  for (const driver of ratings) {
    const score = Math.round(driver.score);
    assert.equal(driver.level, score >= 81 ? 1 : score >= 61 ? 2 : score >= 41 ? 3 : 4);
  }
});


test('Permanent event landing URL restores the intended event and supports Back to home', async () => {
  const handlers = {};
  const location = {pathname:'/evenements/'+encodeURIComponent(fixture.event.slug)};
  const history = {state:null,pushState(state,_title,path){this.state=state;location.pathname=path},replaceState(state,_title,path){this.state=state;location.pathname=path}};
  const {sandbox,getElementById}=makeBrowser([],null,{location,history,addEventListener(type,fn){handlers[type]=fn}});
  await new Promise(resolve=>setTimeout(resolve,0));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(vm.runInContext('page',sandbox),'event');
  assert.equal(vm.runInContext('currentSlug',sandbox),fixture.event.slug);
  assert.match(getElementById('app').innerHTML,/ev-shell/);
  // Ancienne entrée / lien direct sans état : l'URL seule décide la page.
  location.pathname='/';history.state=null;await handlers.popstate();
  assert.equal(vm.runInContext('page',sandbox),'hub');
  assert.match(getElementById('app').innerHTML,/href="\/evenements\//);
  await sandbox.switchEvent(fixture.event.slug);
  assert.equal(location.pathname,'/evenements/'+encodeURIComponent(fixture.event.slug));
  location.pathname='/evenements/'+encodeURIComponent(fixture.event.slug)+'/voiture';history.state=null;
  await handlers.popstate();
  assert.equal(vm.runInContext('page',sandbox),'voiture');
  assert.match(getElementById('app').innerHTML,/FICHE VOITURE/);
});

test('Temporary events outage preserves GDSP hub, Global navigation and admin login; retry recovers', async () => {
  let offline=true;
  const {sandbox,getElementById,calls}=makeBrowser([],url=>{
    if(url==='/api/events'&&offline)return response({error:'Unavailable'},503);
  });
  await new Promise(resolve=>setTimeout(resolve,0));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(vm.runInContext('backendMulti',sandbox),true);
  assert.match(getElementById('nav').innerHTML,/PILOTES/);
  assert.match(getElementById('app').innerHTML,/Connexion au serveur interrompue/);
  assert.match(getElementById('app').innerHTML,/La passion<br>en piste\./);
  assert.equal(calls.filter(c=>c.url==='/api/events').length,2);
  await sandbox.go('admin');
  assert.match(getElementById('app').innerHTML,/id="adminuser"/);
  assert.match(getElementById('app').innerHTML,/id="adminpass"/);
  offline=false;await sandbox.retryBackend();
  assert.equal(vm.runInContext('backendError',sandbox),'');
  assert.ok(vm.runInContext('events.length',sandbox)>0);
  assert.equal(calls.some(c=>c.url==='/api/championship'),false);
});

test('Cold-start events failure retries successfully without falling back to Lola legacy',async()=>{
  let attempts=0;
  const {sandbox,getElementById}=makeBrowser([],url=>{
    if(url==='/api/events'&&attempts++===0)return response({},502);
  });
  await new Promise(resolve=>setTimeout(resolve,0));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(vm.runInContext('backendMulti',sandbox),true);
  assert.equal(vm.runInContext('backendError',sandbox),'');
  assert.match(getElementById('app').innerHTML,/La passion<br>en piste\./);
});

test('Malformed events response is an outage, not a successful empty catalog or legacy detection',async()=>{
  const {sandbox}=makeBrowser([],url=>url==='/api/events'?response({unexpected:true}):null);
  await new Promise(resolve=>setTimeout(resolve,0));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(vm.runInContext('backendMulti',sandbox),true);
  assert.ok(vm.runInContext('backendError',sandbox));
});

test("L'onglet LIVE est détecté avant le premier rendu (pas seulement après navigation)", () => {
  const src=require('./site-source').readSiteSource();
  const boot=src.indexOf('// ---------- BOOTSTRAP ----------');
  assert.ok(boot>0,'bootstrap introuvable');
  const after=src.slice(boot);
  const iDetect=after.indexOf('detectLiveTiming()');
  const iFirstRender=after.indexOf('render()');
  assert.ok(iDetect>0 && iFirstRender>0,'appels introuvables dans le bootstrap');
  assert.ok(iDetect<iFirstRender, "detectLiveTiming doit précéder le premier render (onglet LIVE visible tout de suite)");
  // La détection n'accepte pas n'importe quelle réponse 200 : elle exige du JSON.
  assert.match(src,/content-type[^\n]*json/i);
});

test('Global v2 exposes its window and pending commission without changing sporting standings', async()=>{
  const {sandbox,getElementById}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext(`loadEvent(${JSON.stringify(fixture.event.slug)})`,sandbox);
  vm.runInContext("adminAuth=true;adminTab='adjust';selectedRaceAdj=1;page='admin';render()",sandbox);
  assert.match(getElementById('app').innerHTML,/Propreté :/);
  assert.match(getElementById('app').innerHTML,/qualifie chaque incident/);
  const before=JSON.stringify(vm.runInContext('calculate().map(d=>({id:d.id,total:d.total}))',sandbox));
  vm.runInContext("globalThis.conductKey=Object.keys(penMap).find(k=>/^\\d+:\\d+:/.test(k));globalThis.originalAdj=JSON.stringify(penMap[conductKey]);",sandbox);
  const prompts=['1','3','Contact responsable, attente validée sur replay'];
  sandbox.prompt=()=>prompts.shift()??null;
  sandbox.confirm=text=>!text.includes('acte volontaire');
  await vm.runInContext("adminToken='tok';qualifyConduct(conductKey)",sandbox);
  assert.equal(vm.runInContext('penMap[conductKey].conduct.incidents[0].severity',sandbox),'major');
  assert.equal(vm.runInContext('penMap[conductKey].conduct.incidents[0].returned',sandbox),true);
  assert.equal(vm.runInContext('penMap[conductKey].conduct.incidents[0].intentional',sandbox),false);
  const after=JSON.stringify(vm.runInContext('calculate().map(d=>({id:d.id,total:d.total}))',sandbox));
  assert.equal(after,before);
  const old=JSON.parse(vm.runInContext('originalAdj',sandbox));
  for(const [k,v] of Object.entries(old))assert.equal(JSON.stringify(vm.runInContext(`penMap[conductKey][${JSON.stringify(k)}]`,sandbox)),JSON.stringify(v));
});

test('Commission qualification is cancelled atomically and unauthenticated calls cannot change it', async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext(`loadEvent(${JSON.stringify(fixture.event.slug)})`,sandbox);
  vm.runInContext("globalThis.testKey=Object.keys(penMap).find(k=>/^\\d+:\\d+:/.test(k));globalThis.beforeReview=JSON.stringify(penMap);adminAuth=true",sandbox);
  sandbox.prompt=()=>null;
  await vm.runInContext('qualifyConduct(testKey)',sandbox);
  assert.equal(vm.runInContext('JSON.stringify(penMap)===beforeReview',sandbox),true);
  vm.runInContext('adminAuth=false',sandbox);
  sandbox.prompt=()=>{throw Error('No prompt without authentication')};
  await vm.runInContext('qualifyConduct(testKey)',sandbox);
});

test('Catalogue local : menus même sans événements, variantes et sélections historiques conservées',async()=>{
  const catalog={scannedAt:'2026-11-11T12:00:00Z',sources:[{id:'source-1',path:'D:\\content',status:'available'}],cars:[{id:'lola',name:'Lola <test>',brand:'Lola',source:'source-1',metadataAvailable:true}],tracks:[{id:'spa/short',trackId:'spa',layoutId:'short',name:'Spa court',source:'source-1',metadataAvailable:true}],warnings:[]};
  const {sandbox,getElementById}=makeBrowser([],url=>url.startsWith('/api/admin/local-mods')?response(catalog):null);
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("adminAuth=true;adminTab='events';page='admin';events=[];render()",sandbox);
  assert.match(getElementById('app').innerHTML,/Actualiser les voitures et circuits/);
  assert.match(getElementById('app').innerHTML,/Créer un événement/);
  await vm.runInContext('loadLocalMods(true)',sandbox);
  assert.match(getElementById('app').innerHTML,/Lola &lt;test&gt;/);
  assert.match(getElementById('app').innerHTML,/spa\/short/);
  vm.runInContext("eventContext={data:{modSelection:{cars:[{id:'missing',name:'Ancienne voiture'}],track:{id:'old/layout',trackId:'old',layoutId:'layout',name:'Ancien tracé'}}}};render()",sandbox);
  assert.match(getElementById('app').innerHTML,/disponibilité à vérifier/);
  getElementById('local-mod-cars').selectedOptions=[{value:'missing'}];
  getElementById('local-mod-track').value='old/layout';
  const selection=vm.runInContext('readLocalModSelection()',sandbox);
  assert.equal(selection.cars[0].id,'missing');assert.equal(selection.track.layoutId,'layout');
  sandbox.document.querySelectorAll=selector=>selector==='#local-mod-cars input[data-local-car-id]'?[
    {value:'lola',checked:false},{value:'missing',checked:true}
  ]:[];
  const checkboxSelection=vm.runInContext('readLocalModSelection()',sandbox);
  assert.deepEqual(Array.from(checkboxSelection.cars,car=>car.id),['missing'],'la sélection par cases à cocher doit conserver uniquement les voitures cochées');
});

test('Catalogue local : sélection et calendrier persistés sans effacer les sessions ou la commission',async()=>{
  let remote=null;
  const catalog={scannedAt:'2026-11-11T12:00:00Z',sources:[],cars:[{id:'lola',name:'Lola T290',brand:'Lola',category:'race',year:'1972',country:'Great Britain',author:'ACTK',version:'v2.1',url:'http://www.assetto-fr.tk',description:"Lola's historic prototype.\n\nLucas fuel injection.",tags:['#ACL Prototypes','rwd'],specs:{bhp:'260 bhp',torque:'230Nm',weight:'610kg',topspeed:'280+km/h',pwratio:'2.41kg/cv'},powerCurve:[[0,0],[8000,247.245],[9000,260]],torqueCurve:[[0,0],[7000,230],[9000,209.09]],metadataAvailable:true}],tracks:[{id:'spa/short',trackId:'spa',layoutId:'short',name:'Spa court'}],warnings:[]};
  const {sandbox,getElementById,calls}=makeBrowser([], (url,opts)=>{
    if(url.startsWith('/api/admin/local-mods'))return response(catalog);
    if(url==='/api/admin/circuits/import-local')return response({ok:true,round:{
      id:'local:2027-03-10:spa/short',date:'2027-03-10',name:'Spa court fiche',shortName:'Spa court',round:1,label:'M1',
      driverFolder:'spa',trackId:'spa',layoutId:'short',layout:'Short',country:'Belgique',countryCode:'BEL',status:'upcoming',source:'Mod local Assetto Corsa',
      officialLength:'4.260 km',officialLengthM:4260,lengthM:4258,lengthStr:'4,258 km',width:'10 m',year:'2026',author:'GDSP',version:'1.0',
      outline:{path:'M34 34 L500 80 Z',viewBox:'0 0 1000 560',start:{x:34,y:34},sectors:[],corners:[]},profile:{path:'M0 100 L1000 0',min:0,max:100,delta:100},profiles:{},
      sectorSplits:[{label:'S1',from:0,to:4258}],surfaces:[{key:'ROAD',label:'Asphalte',grip:99,valid:true,pit:false,note:'Surface de course principale'}],
      surfaceFile:'short/data/surfaces.ini',overlaysFile:'short/overlays.ini',description:'Circuit local',tags:['historic'],trackUrl:'https://example.com/spa',
      importWarnings:['surfaces.ini absent du mod sélectionné'],importedFiles:['short/ai/fast_lane.ai','ui/short/ui_track.json']
    },warnings:['surfaces.ini absent du mod sélectionné']});
    if(remote&&url==='/api/events/'+fixture.event.slug)return response(remote);
    if(remote&&url==='/api/events/'+fixture.event.slug+'/data'&&opts.method==='POST'){
      remote.data=JSON.parse(opts.body);return response({ok:true});
    }
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext(`loadEvent(${JSON.stringify(fixture.event.slug)})`,sandbox);
  remote={slug:fixture.event.slug,data:JSON.parse(vm.runInContext('JSON.stringify(eventContext.data)',sandbox))};
  const driveFiche={id:'drive-existing-round',round:7,label:'M7',name:'Fiche conservée depuis Drive',source:'Google Drive'};
  remote.data.circuitRounds=[driveFiche];
  vm.runInContext(`eventContext.data.circuitRounds=${JSON.stringify([driveFiche])}`,sandbox);
  const originalSessions=JSON.stringify(remote.data.sessions),originalPen=JSON.stringify(remote.data.penMap);
  vm.runInContext("adminAuth=true;adminToken='tok';adminTab='events';page='admin'",sandbox);
  await vm.runInContext('loadLocalMods(true)',sandbox);
  getElementById('local-mod-cars').selectedOptions=[{value:'lola'}];getElementById('local-mod-track').value='spa/short';
  await vm.runInContext('saveLocalModSelection()',sandbox);
  assert.equal(remote.data.modSelection.track.layoutId,'short');
  assert.equal(remote.data.eventInfo.car,'Lola T290');
  assert.equal(remote.data.carSheets[0].specs.bhp,'260 bhp');
  assert.equal(remote.data.carSheets[0].specs.torque,'230Nm');
  assert.equal(remote.data.carSheets[0].year,'1972');
  assert.equal(remote.data.carSheets[0].country,'Great Britain');
  assert.equal(remote.data.carSheets[0].url,'http://www.assetto-fr.tk');
  assert.deepEqual(remote.data.carSheets[0].powerCurve,[{rpm:0,value:0},{rpm:8000,value:247.245},{rpm:9000,value:260}]);
  assert.deepEqual(remote.data.carSheets[0].torqueCurve,[{rpm:0,value:0},{rpm:7000,value:230},{rpm:9000,value:209.09}]);
  assert.equal(JSON.stringify(remote.data.sessions),originalSessions);assert.equal(JSON.stringify(remote.data.penMap),originalPen);
  getElementById('local-mod-cars').selectedOptions=[{value:'lola'}];getElementById('local-mod-track').value='spa/short';getElementById('local-mod-date').value='2027-03-10';
  await vm.runInContext('addLocalModRound()',sandbox);
  assert.equal(remote.data.customCalendar['2027-03-10'].layout,'short');
  assert.equal(remote.data.circuitRounds[0].name,'Fiche conservée depuis Drive');
  assert.equal(remote.data.circuitRounds[0].source,'Google Drive');
  assert.equal(remote.data.circuitRounds[1].name,'Spa court fiche');
  assert.equal(remote.data.circuitRounds[1].round,8,'la fiche locale ne remplace ni la fiche Drive ni les six fiches statiques Lola');
  assert.equal(remote.data.circuitRounds[1].officialLengthM,4260);
  assert.equal(remote.data.circuitRounds[1].surfaces[0].label,'Asphalte');
  assert.equal(remote.data.circuitRounds[1].importedFiles[0],'short/ai/fast_lane.ai');
  await vm.runInContext('saveRemote()',sandbox);
  const saved=calls.filter(c=>c.url.endsWith('/data')&&c.method==='POST').at(-1).body;
  assert.equal(saved.modSelection.track.id,'spa/short');
  assert.equal(saved.customCalendar['2027-03-10'].trackName,'Spa court');
  assert.equal(saved.circuitRounds[0].name,'Fiche conservée depuis Drive');
  assert.equal(saved.circuitRounds[1].name,'Spa court fiche');
  assert.equal(saved.circuitRounds[1].officialLength,'4.260 km');
  assert.equal(saved.circuitRounds[1].officialLengthM,4260);
  assert.equal(saved.circuitRounds[1].description,'Circuit local');
  assert.deepEqual(Array.from(saved.circuitRounds[1].tags),['historic']);
  assert.equal(saved.circuitRounds[1].trackUrl,'https://example.com/spa');
  assert.deepEqual(Array.from(saved.circuitRounds[1].surfaces, row=>row.label),['Asphalte']);
  assert.deepEqual(Array.from(saved.circuitRounds[1].importWarnings),['surfaces.ini absent du mod sélectionné']);
  await vm.runInContext("setEventSubTab('voiture')",sandbox);
  const carSheetHtml=getElementById('app').innerHTML;
  assert.match(carSheetHtml,/FICHE VOITURE/);
  assert.match(carSheetHtml,/Lola T290/);
  assert.match(carSheetHtml,/260 bhp/);
  assert.match(carSheetHtml,/610kg/);
  assert.match(carSheetHtml,/Great Britain/);
  assert.match(carSheetHtml,/1972/);
  assert.match(carSheetHtml,/Courbes moteur/);
  assert.match(carSheetHtml,/Puissance moteur/);
  assert.match(carSheetHtml,/Couple moteur/);
  assert.match(carSheetHtml,/230 Nm/);
  assert.match(carSheetHtml,/href="http:\/\/www\.assetto-fr\.tk"/);
  assert.match(carSheetHtml,/Lucas fuel injection/);
  assert.match(carSheetHtml,/Afficher les 3 valeurs/);
});

test('Manche locale sans fast_lane.ai : l’entrée calendrier est conservée sans fausse fiche Circuit',async()=>{
  let remote=null;
  const catalog={scannedAt:'2026-11-11T12:00:00Z',sources:[],cars:[],tracks:[{id:'track/layout',trackId:'track',layoutId:'layout',name:'Circuit incomplet'}],warnings:[]};
  const {sandbox,getElementById}=makeBrowser([], (url,opts)=>{
    if(url.startsWith('/api/admin/local-mods'))return response(catalog);
    if(url==='/api/admin/circuits/import-local')return response({ok:true,round:null,warnings:['fast_lane.ai absent du mod sélectionné : fiche technique non importée']});
    if(remote&&url==='/api/events/'+fixture.event.slug)return response(remote);
    if(remote&&url==='/api/events/'+fixture.event.slug+'/data'&&opts.method==='POST'){
      remote.data=JSON.parse(opts.body);return response({ok:true});
    }
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext(`loadEvent(${JSON.stringify(fixture.event.slug)})`,sandbox);
  remote={slug:fixture.event.slug,data:JSON.parse(vm.runInContext('JSON.stringify(eventContext.data)',sandbox))};
  vm.runInContext("adminAuth=true;adminToken='tok'",sandbox);
  await vm.runInContext('loadLocalMods(true)',sandbox);
  getElementById('local-mod-cars').selectedOptions=[];
  getElementById('local-mod-track').value='track/layout';
  getElementById('local-mod-date').value='2027-04-01';
  await vm.runInContext('addLocalModRound()',sandbox);
  assert.equal(remote.data.customCalendar['2027-04-01'].track,'track');
  assert.equal(remote.data.circuitRounds,undefined);
});

test('Création depuis le catalogue : identifiants, calendrier et fiche locale inclus dans le POST initial',async()=>{
  const image='assets/mod-previews/'+'f'.repeat(64)+'.jpg';
  const {sandbox,getElementById,calls}=makeBrowser([], (url,opts)=>{
    if(url==='/api/admin/cars/import-liveries')return response({liveries:[{name:'GT Racing',image,number:'12'}]});
    if(url==='/api/admin/circuits/import-local')return response({ok:true,round:{
      id:'local:2027-04-01:track/layout',name:'Circuit variante · fiche',date:'2027-04-01',round:1,label:'M1',
      driverFolder:'track',trackId:'track',layoutId:'layout',status:'upcoming',officialLength:'3200',officialLengthM:3200,
      description:'Circuit historique',tags:['historic'],trackUrl:'https://example.com/track',
      surfaces:[{key:'ROAD',label:'Asphalte',grip:99,valid:true,pit:false,note:'Surface de course principale'}],
      importWarnings:['fast_lane.ai absent'],importedFiles:['ui/layout/ui_track.json']
    },warnings:['fast_lane.ai absent']});
    if(url==='/api/events'&&opts.method==='POST')return response({error:'Arrêt du scénario de test après capture'},409);
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  sandbox.initialCatalog={scannedAt:'2026-11-11',sources:[],cars:[{id:'car',name:'Voiture GT',brand:'Constructeur',category:'GT historique',year:'1974',specs:{bhp:'250 ch',weight:'900 kg'},metadataAvailable:true}],tracks:[{id:'track/layout',trackId:'track',layoutId:'layout',name:'Circuit variante'}],warnings:[]};
  vm.runInContext('localModsCatalog=initialCatalog;adminAuth=true',sandbox);
  getElementById('local-mod-cars').selectedOptions=[{value:'car'}];
  getElementById('local-mod-track').value='track/layout';getElementById('local-mod-date').value='2027-04-01';
  const prompts=['Nouvel open','open','nouvel-open','0.5','25,18,15','0'];sandbox.prompt=()=>prompts.shift();
  await vm.runInContext('createEventPrompt()',sandbox);
  const body=calls.find(c=>c.url==='/api/events'&&c.method==='POST').body;
  assert.equal(body.data.modSelection.cars[0].id,'car');assert.equal(body.data.modSelection.cars[0].name,'Voiture GT');assert.equal(body.data.modSelection.track.layoutId,'layout');
  assert.equal(body.data.eventInfo.car,'Voiture GT');
  assert.equal(body.data.carSheets[0].specs.bhp,'250 ch');
  assert.equal(body.data.carSheets[0].category,'GT historique');
  assert.equal(body.data.carSheets[0].liveries[0].image,image);
  assert.equal(body.data.customCalendar['2027-04-01'].track,'track');
  assert.equal(body.data.circuitRounds[0].name,'Circuit variante · fiche');
  assert.equal(body.data.circuitRounds[0].round,1);
  assert.equal(body.data.circuitRounds[0].officialLengthM,3200);
  assert.equal(body.data.circuitRounds[0].description,'Circuit historique');
  assert.deepEqual(Array.from(body.data.circuitRounds[0].tags),['historic']);
  assert.equal(body.data.circuitRounds[0].surfaces[0].label,'Asphalte');
  assert.deepEqual(Array.from(body.data.circuitRounds[0].importedFiles),['ui/layout/ui_track.json']);
});

test('Événement non-Lola : Circuit est créé dès la sélection même sans fast_lane.ai, et Voiture reste accessible sans plateau',async()=>{
  const cup={slug:'gt-open-2027',name:'GT Open 2027',kind:'open',points_config:{},data:{
    modSelection:{version:1,cars:[],track:{id:'spa/gp',trackId:'spa',layoutId:'gp',name:'Spa Grand Prix',country:'Belgique'}}
  }};
  const {sandbox,getElementById}=makeBrowser([cup],url=>url==='/api/events/gt-open-2027'?response(cup):null);
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("loadEvent('gt-open-2027')",sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  vm.runInContext("page='event';render()",sandbox);
  const homeHtml=getElementById('app').innerHTML;
  assert.match(homeHtml,/Résultats <span class="ev-subtab-badge">/);
  assert.match(homeHtml,/Voiture <span class="ev-subtab-badge">À définir/);
  await vm.runInContext("setEventSubTab('circuit')",sandbox);
  const circuitHtml=getElementById('app').innerHTML;
  assert.match(circuitHtml,/Circuit <span class="ev-subtab-badge">M1/);
  assert.match(circuitHtml,/Résultats <span class="ev-subtab-badge">/);
  assert.match(circuitHtml,/Spa Grand Prix/);
  assert.match(circuitHtml,/Fiche technique partielle/);
  assert.match(circuitHtml,/fast_lane\.ai/);
  await vm.runInContext("setEventSubTab('voiture')",sandbox);
  assert.match(getElementById('app').innerHTML,/Aucune voiture n’est encore associée/);
});

test('Circuit : la manche planifiée sans fiche locale conserve sa variante et les dates répétées',async()=>{
  const cup={slug:'historic-open-2027',name:'Historic Open 2027',kind:'open',points_config:{},data:{
    customCalendar:{
      '2027-04-01':{track:'spa',layout:'gp',trackName:'Spa Grand Prix'},
      '2027-05-01':{track:'spa',layout:'gp',trackName:'Spa Grand Prix'}
    },
    modSelection:{version:1,cars:[],track:{id:'spa/gp',trackId:'spa',layoutId:'gp',name:'Spa Grand Prix'}}
  }};
  const {sandbox}=makeBrowser([cup],url=>url==='/api/events/historic-open-2027'?response(cup):null);
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("loadEvent('historic-open-2027')",sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  const circuitRounds=vm.runInContext('circuitsCache.rounds',sandbox);
  assert.equal(circuitRounds.length,2,'deux dates sur le même tracé doivent donner deux manches');
  assert.deepEqual(Array.from(circuitRounds,round=>round.date),['2027-04-01','2027-05-01']);
  assert.ok(circuitRounds.every(round=>round.layoutId==='gp'&&round.technicalUnavailable));
});

test('Circuit local partiel : affiche les métadonnées et la fiche technique partielle, sans carte vide ni bandeau de sources',async()=>{
  const {sandbox,getElementById}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext(`eventContext={slug:'local-track-open',name:'Open circuit local',kind:'open',pointsConfig:{},data:{}};currentSlug='local-track-open';page='circuit';circuitsCache={totalCount:1,completedCount:0,seasonBest:null,rounds:[{
    id:'local:undated:test-track/gp',round:1,label:'M1',name:'Test Track GP',shortName:'Test Track',status:'upcoming',date:null,country:'France',countryCode:'FRA',city:'Hillion',layout:'Grand Prix',layoutKey:'gp',trackId:'test-track',layoutId:'gp',driverFolder:'test-track',
    direction:'clockwise',pitboxes:'24',width:'10 m',year:'2026',author:'GDSP',version:'1.0',format:'À confirmer',source:'Mod local Assetto Corsa',driveName:'test-track',officialLength:'4.260 km',officialLengthM:4260,lengthM:null,lengthStr:'4,260 km (ui_track.json)',elevation:null,outline:null,profile:null,profiles:{},sectorSplits:[{label:'S1',from:0,to:2130},{label:'S2',from:2130,to:4260}],sectorFractions:[{label:'S1',from:0,to:0.5},{label:'S2',from:0.5,to:1}],sectorCount:2,cornerCount:0,surfaces:[{key:'ROAD',label:'Asphalte',grip:99,valid:true,pit:false,note:'Surface de course principale'}],surfaceFile:'gp/data/surfaces.ini',overlaysFile:'gp/overlays.ini',technicalUnavailable:true,description:'Description <img src=x onerror=alert(1)>',tags:['historique','mod local'],trackUrl:'https://example.com/track',importWarnings:['fast_lane.ai absent : tracé non dessiné'],importedFiles:['ui/gp/ui_track.json','gp/data/surfaces.ini']
  }]};render()`,sandbox);
  const html=getElementById('app').innerHTML;
  assert.match(html,/Fiche technique partielle/);
  assert.match(html,/Tracé indisponible/);
  assert.match(html,/Description &lt;img/);
  assert.doesNotMatch(html,/<img src=x/);
  assert.match(html,/href="https:\/\/example\.com\/track"/);
  // Le bandeau « Sources de la fiche » (fichiers importés, avertissements) n'est plus affiché dans l'onglet public.
  assert.doesNotMatch(html,/Sources de la fiche/);
  assert.doesNotMatch(html,/ui\/gp\/ui_track\.json/);
  assert.match(html,/fast_lane\.ai/);
  assert.match(html,/Asphalte/);
  assert.match(html,/4\.260 km/);
  vm.runInContext("setCircMode('sectors')",sandbox);
  const sectorHtml=getElementById('app').innerHTML;
  assert.match(sectorHtml,/Bornes lues dans les fichiers locaux disponibles/);
  assert.match(sectorHtml,/2 130 m/);
  assert.match(sectorHtml,/m annoncés/);
});

test('Circuit : résultats QUALIFY/RACE importés font passer la manche à Disputée sans recalculer les classements',async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const fiche={
    id:'local:2027-04-14:spa/gp',round:1,label:'M1',name:'Spa Grand Prix',shortName:'Spa',
    driverFolder:'spa',trackId:'spa',layoutId:'gp',date:'2027-04-14',status:'upcoming',
    layout:'Grand Prix',layoutKey:'gp',country:'Belgique',city:'Spa',countryCode:'BEL',
    direction:'clockwise',pitboxes:24,width:'10 m',lengthM:7000,lengthStr:'7,000 km',
    elevation:{min:0,max:100,delta:100},profile:{path:'M0 100 L1000 0',closed:'M0 100 L1000 0 L1000 120 L0 120 Z',min:0,max:100,delta:100},
    outline:{path:'M34 34 L500 80 L34 34 Z',viewBox:'0 0 1000 560',start:{x:34,y:34},sectors:[],corners:[]},
    profiles:{},sectorSplits:[{label:'S1',from:0,to:7000}],surfaces:[],stats:null,format:null,
    source:'Mod local Assetto Corsa',hero:null
  };
  const sessions=[
    {date:'2027-04-14T20:00:00Z',track:'spa',type:'QUALIFY',results:[{id:'p1',name:'Pilote test',best:90000}]},
    {date:'2027-04-14T21:00:00Z',track:'spa',type:'RACE',results:[{id:'p1',name:'Pilote test',best:91000,time:100000}]}
  ];
  vm.runInContext(`eventContext={slug:'spa-cup',name:'Open de Spa',kind:'open',pointsConfig:{},data:{circuitRounds:[${JSON.stringify(fiche)}]}};currentSlug='spa-cup';sessions.length=0;sessions.push(...${JSON.stringify(sessions)});circuitsCache=null;circuitsError=''`,sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  assert.equal(vm.runInContext('circuitsCache.rounds[0].status',sandbox),'done');
  assert.equal(vm.runInContext('circuitsCache.rounds[0].resultsImported',sandbox),true);
  assert.equal(vm.runInContext('circuitsCache.completedCount',sandbox),1);
  const html=vm.runInContext('circuit()',sandbox);
  assert.match(html,/Disputée/);
  assert.match(html,/Résultats disponibles/);
  // Onglet Circuit : ni bandeau « Sources de la fiche » au-dessus des pastilles, ni bandeau « MANCHE » en dessous.
  assert.doesNotMatch(html,/Sources de la fiche/);
  assert.doesNotMatch(html,/cir-select/);
  assert.match(html,/<div class="cir-roundbar">/);
  // La fiche affiche désormais les temps réellement importés (meilleur tour par session),
  // au lieu d'un simple renvoi vers l'onglet Résultats.
  assert.doesNotMatch(html,/disponibles dans l’onglet Résultats/);
  assert.match(html,/Qualification/);
  assert.match(html,/Pilote test/);
  assert.doesNotMatch(html,/Manche<\/small>à venir/i);
  assert.doesNotMatch(html,/n'a pas encore été disputée/);
  vm.runInContext("sessions.splice(0,sessions.length,{date:'2027-04-14T21:00:00Z',track:'spa',type:'PRACTICE',results:[{id:'p1',name:'Pilote test'}]});circuitsCache=null",sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  assert.equal(vm.runInContext('circuitsCache.rounds[0].status',sandbox),'upcoming','PRACTICE ne suffit pas à déclarer une manche disputée');
  const upcoming=vm.runInContext('circuit()',sandbox);
  assert.match(upcoming,/Cal\.<\/i> 14 avril 2027/);
  assert.match(upcoming,/À venir · 14 avril 2027/);
  vm.runInContext("eventContext.data.circuitRounds[0].date=null;eventContext.data.customCalendar={'2027-04-14':{track:'spa',layout:'gp'}};circuitsCache=null",sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  assert.match(vm.runInContext('circuit()',sandbox),/Cal\.<\/i> 14 avril 2027/);
  assert.equal(vm.runInContext("circuitDateLabel({status:'upcoming'})",sandbox),'Date à confirmer');
});

test('Global incomplet : garde les données en mémoire, propose un nouvel essai sans faux classement',async()=>{
  const extra={slug:'offline-cup',name:'Cup indisponible',kind:'archive'};
  const {sandbox}=makeBrowser([extra],url=>url==='/api/events/offline-cup'?response({error:'unavailable'},503):null);
  await new Promise(resolve=>setImmediate(resolve));
  const html=await vm.runInContext('globalRanking()',sandbox);
  assert.match(html,/Aucun classement partiel/);assert.match(html,/Réessayer/);
  assert.equal(vm.runInContext("events.find(e=>e.slug==='offline-cup').__loaded",sandbox),false);
});

test('Exclusions indisponibles : secours visible et échec de sauvegarde annoncé',async()=>{
  const {sandbox,getElementById}=makeBrowser([],url=>url==='/api/global-exclusions'?response({error:'unavailable'},503):null);
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext('loadGlobalHidden()',sandbox);
  assert.match(vm.runInContext('exclusionsStatus()',sandbox),/copie locale/);
  const alerts=[];sandbox.alert=message=>alerts.push(message);
  vm.runInContext('adminAuth=true',sandbox);
  await vm.runInContext('saveGlobalHidden()',sandbox);
  assert.match(alerts[0],/sauvegarde serveur non confirmée/);
});

test('Le jeton administrateur n’est plus écrit dans localStorage',()=>{
  assert.doesNotMatch(siteSource,/localStorage\.setItem\(['"]gdsp_admin_token/);
  assert.doesNotMatch(siteSource,/sessionStorage\.(getItem|setItem)\(['"]gdsp_admin_token/);
  assert.match(siteSource,/gdspAuth/);
  const telemetry=fs.readFileSync(path.join(root,'telemetry.html'),'utf8');
  assert.doesNotMatch(telemetry,/localStorage\.setItem\(STORAGE_KEY/);
  assert.doesNotMatch(telemetry,/sessionStorage\.(getItem|setItem)\(STORAGE_KEY/);
  assert.match(telemetry,/gdspAuth/);
  assert.doesNotMatch(siteSource,/cdn\.discordapp\.com[^"\s]*Reglement_Piste_GDSP/);
  assert.match(siteSource,/\/docs\/reglement-piste-gdsp-v2024-12\.pdf/);
});

test('cookie existant : rétablit l’interface administrateur au chargement, sans jeton stocké',async()=>{
  const {sandbox}=makeBrowser([],null,{authenticatedSession:true});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(vm.runInContext('adminAuth',sandbox),true);
  assert.equal(vm.runInContext('adminToken',sandbox),true);
  assert.equal(vm.runInContext('page',sandbox),'hub','ouvrir le site mène à l’accueil, admin compris');
  assert.doesNotMatch(siteSource,/Authorization.*Bearer/);
});

test('actualiser garde la vue affichée, sans forcer l’administration',async()=>{
  const boot=async(pathname,state,authenticatedSession)=>{
    const location={pathname,search:'',hash:'',href:'https://gdsp.example'+pathname,origin:'https://gdsp.example'};
    const history={state,pushState(s){this.state=s;},replaceState(s){this.state=s;}};
    const {sandbox}=makeBrowser([],null,{authenticatedSession,location,history,addEventListener(){}});
    for(let i=0;i<6;i++){await new Promise(r=>setTimeout(r,0));await new Promise(r=>setImmediate(r));}
    return vm.runInContext("[page,ranktab,adminTab].join('/')",sandbox);
  };
  const slug=fixture.event.slug,st=(page,more)=>({v:1,slug,page,ranktab:'pilotes',adminTab:'desk',...more});
  assert.equal(await boot('/',st('trophees'),true),'trophees/pilotes/desk');
  assert.equal(await boot('/',st('admin',{adminTab:'rounds'}),true),'admin/pilotes/rounds');
  assert.equal(await boot('/',st('admin'),false),'hub/pilotes/desk','session expirée');
  assert.equal(await boot('/admin',st('annuaire'),true),'annuaire/pilotes/desk');
  assert.equal(await boot('/admin',null,true),'admin/pilotes/desk');
  assert.equal(await boot('/evenements/'+slug,st('classement',{ranktab:'equipes'}),true),'classement/equipes/desk');
  // Admin ouvert depuis un événement : l'adresse reste celle de l'événement.
  assert.equal(await boot('/evenements/'+slug,st('admin',{adminTab:'practice'}),true),'admin/pilotes/practice');
  assert.equal(await boot('/evenements/'+slug,st('admin'),false),'event/pilotes/desk');
});

test('les tableaux débordants sont signalés et accessibles au clavier uniquement sur mobile',async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const makeWrap=(scrollWidth,clientWidth)=>{
    const attrs=new Map(),classes=new Set();
    return{
      scrollWidth,clientWidth,
      classList:{toggle(name,on){if(on)classes.add(name);else classes.delete(name)},contains(name){return classes.has(name)}},
      setAttribute(name,value){attrs.set(name,String(value))},
      getAttribute(name){return attrs.has(name)?attrs.get(name):null},
      removeAttribute(name){attrs.delete(name)}
    };
  };
  const overflowing=makeWrap(620,340),fitting=makeWrap(340,340);
  sandbox.document.querySelectorAll=selector=>selector==='#app .table-wrap'?[overflowing,fitting]:[];
  sandbox.matchMedia=query=>({matches:query==='(max-width: 800px)'});

  vm.runInContext('updateTableScrollHints()',sandbox);
  assert.equal(overflowing.classList.contains('has-overflow'),true);
  assert.equal(overflowing.getAttribute('role'),'region');
  assert.equal(overflowing.getAttribute('tabindex'),'0');
  assert.match(overflowing.getAttribute('aria-label'),/Faites glisser/);
  assert.equal(fitting.classList.contains('has-overflow'),false);
  assert.equal(fitting.getAttribute('role'),null);

  sandbox.matchMedia=()=>({matches:false});
  vm.runInContext('updateTableScrollHints()',sandbox);
  assert.equal(overflowing.classList.contains('has-overflow'),false);
  assert.equal(overflowing.getAttribute('role'),null);
  assert.equal(overflowing.getAttribute('tabindex'),null);
});

test('traduction par événement : original conservé, sauvegarde ordinaire et retour à l’original', async()=>{
  const {sandbox,calls}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const run=code=>vm.runInContext(code,sandbox);
  await run(`loadEvent(${JSON.stringify(fixture.event.slug)})`);
  run(`adminAuth=true;adminToken='test';eventContext.data.carSheets=[{id:'gt',description:'English text'}];`);
  const button={parentElement:{querySelector:()=>({dataset:{key:'car:gt'},value:'Texte français <b>'})}};
  await sandbox.saveSheetTranslation(button);
  assert.match(run('carSheet()'),/Texte français &lt;b&gt;/);
  assert.equal(run('eventCarSheets()[0].description'),'English text');
  await run('saveRemote()');
  assert.equal(calls.at(-1).body.sheetTranslations['car:gt'],'Texte français <b>');
  button.parentElement.querySelector=()=>({dataset:{key:'car:gt'},value:' '});
  await sandbox.saveSheetTranslation(button);
  assert.match(run('carSheet()'),/English text/);
});

for(const drive of [false,true])test(`actualisation ${drive?'Drive':'locale'} en place, puis source absente`,async()=>{
  const slug='open-test',url='/api/events/'+slug;
  const old={id:'fiche',name:'GP',round:2,date:'2027-05-01',status:'done',...(drive?{driveFolderId:'dossier'}:{trackId:'test',layoutId:'gp'})};
  const ev={slug,name:'Open',data:{sessions:[],penMap:{},circuitRounds:[old],sheetTranslations:{'track:fiche':'Traduction'}}};
  let available=true,writes=0;
  const {sandbox,calls}=makeBrowser([],async(path,opts)=>{
    if(path===url)return response(ev);
    if(path===url+'/data'){ev.data=JSON.parse(opts.body);writes++;return response({ok:true});}
    if(path==='/api/admin/circuits/import'+(drive?'':'-local'))return response(available?{round:{name:'GP actualisé',description:'New text',status:'upcoming',date:null},files:{},warnings:[]}:{round:null,warnings:['Circuit absent']});
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext(`loadEvent('${slug}')`,sandbox);
  vm.runInContext("adminAuth=true;adminToken='test'",sandbox);
  await sandbox.refreshEventCircuit(0,{});
  assert.equal(writes,1);
  assert.deepEqual(ev.data.circuitRounds.map(r=>[r.id,r.round,r.date,r.status,r.description]),[['fiche',2,'2027-05-01','done','New text']]);
  const args=calls.find(c=>c.url.startsWith('/api/admin/circuits/import')).body;
  assert.equal(drive?args.driveUrl:args.layoutId,drive?'dossier':'gp');
  assert.equal(ev.data.sheetTranslations['track:fiche'],'Traduction');
  available=false;
  await sandbox.refreshEventCircuit(0,{});
  assert.equal(writes,1,'un échec ne doit pas remplacer la fiche');
});

test('Onglets du tracé : splits et positions réels survivent à la sauvegarde, sans mélanger les variantes',async()=>{
  const {sandbox,calls}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const run=src=>vm.runInContext(src,sandbox);
  const fiche=JSON.parse(fs.readFileSync(path.join(root,'data/circuits.json'))).rounds[0];
  const raw={TrackName:fiche.driverFolder,TrackConfig:fiche.layoutKey,Cars:[{CarId:0,Driver:{Name:'Alice',Guid:'aa'}},{CarId:1,Driver:{Name:'Bob',Guid:'bb'}}],Result:[{CarId:0},{CarId:1}]};
  const lap=(CarId,Sectors,Cuts=0)=>({CarId,Sectors,Cuts,LapTime:Sectors.reduce((a,b)=>a+b,0)});
  const event={Type:'COLLISION_WITH_CAR',CarId:0,OtherCarId:1,ImpactSpeed:30};
  const rows=[
    {...raw,Type:'QUALIFY',Laps:[lap(0,[24000,31000,25000]),lap(0,[900,900,900],1)]},
    {...raw,Type:'RACE',Laps:[lap(1,[25000,27000,26000])],Events:[{...event,RelPosition:{X:1,Z:2}},{...event,WorldPosition:{X:10,Z:20}}]},
    {...raw,TrackConfig:'other',Type:'RACE',Laps:[lap(1,[1000,1000,1000])]},
  ];
  run('sessions=[];adminToken="ok"');
  rows.forEach((r,i)=>{sandbox.json=JSON.stringify({...r,Date:`2026-09-09T2${i}:00:00Z`});assert.equal(run('importSessionJson(json,"",{silent:true})'),true)});
  await run('saveRemote()');
  sandbox.saved=calls.findLast(c=>c.body?.sessions)?.body.sessions;
  sandbox.fixtureRound=fiche;
  run(`sessions=saved; circuitsCache={rounds:[fixtureRound]};eventContext={name:'Open',data:{}};page='circuit';setCircMode('sectors')`);
  const html=run('circuit()');
  assert.match(html,/S1<\/td><td>0:24\.000<\/td><td>Alice<small>Qualification/);
  assert.match(html,/S2<\/td><td>0:27\.000<\/td><td>Bob<small>Course/);
  assert.match(html,/S3<\/td><td>0:25\.000<\/td><td>Alice/);
  run("setCircMode('collisions')");
  const collisions=run('circuit()');
  assert.match(collisions,/Position indisponible/);
  assert.equal((collisions.match(/<g class="cir-crash /g)||[]).length,1);
  assert.match(collisions,/<text [^>]+>2<\/text><title>Alice \/ Bob/);
});

test('Direction de course : espaces distincts, imports conservés et miniatures propres à l’événement',async()=>{
  const {sandbox,calls}=makeBrowser();await new Promise(r=>setImmediate(r));
  const run=src=>vm.runInContext(src,sandbox);
  run("adminAuth=true;adminToken='ok';adminTab='desk';page='admin'");
  assert.match(run('admin()'),/Événement sélectionné[\s\S]+Administration générale[\s\S]+Télémétrie/);
  assert.match(run('admin()'),/Pilotes[\s\S]+Équipes/);
  // Ménage : un seul écran Pilotes & équipes, tuiles Pénalités & points et Vidéos, plus de tuile Équipes séparée.
  assert.match(run('admin()'),/<b>Pilotes &amp; équipes<\/b>|<b>Pilotes & équipes<\/b>/);
  assert.doesNotMatch(run('admin()'),/adminOpenTool\('teams'\)/);
  assert.match(run('admin()'),/<b>Pénalités & points<\/b>[\s\S]+adminOpenTool\('videos'\)/);
  assert.match(run('admin()'),/<b>Circuits<\/b>/);
  run("adminTab='teams'");assert.match(run('admin()'),/<h2>Pilotes &amp; équipes<\/h2>/);run("adminTab='desk'");
  // Race Control est un onglet permanent du menu (sans événement requis).
  assert.match(run('admin()'),/adminTabs\('race-control'\)/);
  assert.match(run('admin()'),/Télémétrie[\s\S]+Serveurs & Race Control/);
  const savedEvent=run("eventContext");
  run("adminTab='race-control';eventContext=null");
  assert.match(run('admin()'),/href="\/race-control\/app\.html"[^>]*>Ouvrir GDSP Race Control/);
  assert.doesNotMatch(run('admin()'),/race-control\.html|adminTabs\('servers'\)/);
  assert.match(run('admin()'),/ACCÈS DIRECT[\s\S]+cm-race-control-direct-link">\/admin\?tool=race-control</);
  assert.doesNotMatch(run('admin()'),/Sélectionne un championnat ou un open/);
  sandbox.savedEvent=savedEvent;run("eventContext=savedEvent");
  run("adminTab='import'");assert.match(run('admin()'),/ahImport\(\)[\s\S]+bulkImport\(event\)/);
  const id=run('allDrivers()[0].id');sandbox.id=id;
  const src='data:image/jpeg;base64,dGVzdA==';sandbox.file={files:[{type:'image/jpeg',size:10,dataUrl:src}]};
  await run('updateDriverPhoto(id,file)');await run('saveRemote()');
  assert.equal(calls.filter(c=>c.url.endsWith('/data')).at(-1).body.driverPhotos[id],src);
  assert.ok(run('driverGrid(allDrivers())').includes(src));
  run("eventContext={slug:'autre',name:'Autre',kind:'open',data:{}};");assert.equal(run('driverPhoto(id)'),'');
});

test('Direction de course : enregistrer une équipe conserve le nom et les résultats du pilote',async()=>{
  const {sandbox,calls}=makeBrowser();await new Promise(r=>setImmediate(r));
  const run=src=>vm.runInContext(src,sandbox);run("adminAuth=true;adminToken='ok';adminTab='teams';page='admin'");
  const driver=run('allDrivers()[0]');sandbox.button={parentElement:{dataset:{id:driver.id},querySelector:()=>({value:'  Écurie Armor  '})}};
  await run('saveDriverTeam(button)');const post=calls.findLast(c=>c.url.endsWith('/data'));
  assert.deepEqual(post.body.manualDrivers[driver.id],{name:driver.name,team:'Écurie Armor'});
  assert.equal(run('allDrivers()[0].team'),'Écurie Armor');assert.ok(post.body.sessions.length);
});

test('Gestion du paddock : onglet Circuit retiré, 2 onglets dans Événements et thème du site appliqué',async()=>{
  const {sandbox}=makeBrowser();await new Promise(r=>setImmediate(r));
  const run=src=>vm.runInContext(src,sandbox);
  run("adminAuth=true;adminToken='ok';adminTab='general';page='admin'");
  const generalHtml=run('admin()');
  assert.match(generalHtml,/class="adm-shell"[\s\S]*class="adm-banner"[\s\S]*class="adm-nav"/);
  assert.match(generalHtml,/Événements[\s\S]+Exclusions globales/);assert.doesNotMatch(generalHtml,/Serveurs AssettoHosting/);
  assert.doesNotMatch(generalHtml,/adminOpenTool\('circuits'\)/);
  run("adminTab='events'");
  const catalogHtml=run('admin()');
  assert.match(catalogHtml,/id="adm-ev-tab-catalog"[^>]*aria-selected="true"/);
  assert.match(catalogHtml,/id="adm-ev-panel-catalog"[^>]*>/);
  assert.doesNotMatch(catalogHtml,/id="adm-ev-panel-catalog"[^>]*hidden/);
  assert.match(catalogHtml,/id="adm-ev-panel-editor"[^>]*hidden/);
  assert.match(catalogHtml,/Catalogue des événements[\s\S]+(Modifier l’événement|Nouvel événement)/);
  run("openEventsSubTab('editor')");
  const editorHtml=run('admin()');
  assert.match(editorHtml,/id="adm-ev-tab-editor"[^>]*aria-selected="true"/);
  assert.match(editorHtml,/id="adm-ev-panel-catalog"[^>]*hidden/);
  assert.doesNotMatch(editorHtml,/id="adm-ev-panel-editor"[^>]*hidden/);
  assert.match(editorHtml,/Préparer le plateau et le circuit[\s\S]+Onglet Accueil public/);
  const paddockCss=fs.readFileSync(path.join(root,'assets/admin-paddock.css'),'utf8');
  assert.match(paddockCss,/var\(--ink\)/);
  assert.match(paddockCss,/Impact/);
  assert.match(paddockCss,/\.adm-tabpanel\[hidden\]\s*\{\s*display:none/);
  assert.doesNotMatch(paddockCss,/#213b36|Georgia/);
});

test('Event kinds endurance, cup, fiesta, trackday : hub, switcher, poids Global et menu Accueil public', async () => {
  const mkRace = (date, trackName, bestMs) => ({
    date,
    track: trackName,
    type: 'RACE',
    results: [
      { id: 'd1', name: 'Pilote Un', laps: 10, time: 900000, best: bestMs },
      { id: 'd2', name: 'Pilote Deux', laps: 10, time: 910000, best: bestMs + 500 }
    ],
    laps: [
      { id: 'd1', time: bestMs + 2000 }, { id: 'd1', time: bestMs }, { id: 'd1', time: bestMs + 100 }, { id: 'd1', time: bestMs + 200 },
      { id: 'd2', time: bestMs + 2500 }, { id: 'd2', time: bestMs + 500 }, { id: 'd2', time: bestMs + 700 }, { id: 'd2', time: bestMs + 900 }
    ]
  });
  const baseEvents = [
    { slug: 'champ-1', name: 'Champ Principale', kind: 'championship', points_config: { globalCoef: 1 }, updated_at: '2026-11-01T10:00:00Z',
      data: { sessions: [mkRace('2026-10-01T20:00:00Z', 'spa', 90000), mkRace('2026-10-08T20:00:00Z', 'monza', 91000), mkRace('2026-10-15T20:00:00Z', 'imola', 92000)] } },
    { slug: 'endur-1', name: 'Endurance 2h', kind: 'endurance', points_config: { globalCoef: 1 }, updated_at: '2026-11-02T10:00:00Z',
      data: { sessions: [mkRace('2026-10-22T20:00:00Z', 'lemans', 180000)] } },
    { slug: 'cup-1', name: 'Porsche Cup', kind: 'cup', points_config: { globalCoef: 0.75 }, updated_at: '2026-11-03T10:00:00Z',
      data: { sessions: [mkRace('2026-10-29T20:00:00Z', 'mugello', 95000)] } },
    { slug: 'open-1', name: 'Open Estival', kind: 'open', points_config: { globalCoef: 0.5 }, updated_at: '2026-11-04T10:00:00Z',
      data: { sessions: [] } },
    { slug: 'fiesta-1', name: 'Fiesta Fun', kind: 'fiesta', points_config: { globalCoef: 0 }, updated_at: '2026-11-05T10:00:00Z',
      data: { sessions: [mkRace('2026-11-01T20:00:00Z', 'brands', 85000)] } },
    { slug: 'trackday-1', name: 'Trackday Libre', kind: 'trackday', points_config: { globalCoef: 0 }, updated_at: '2026-11-06T10:00:00Z',
      data: { sessions: [mkRace('2026-11-02T20:00:00Z', 'zandvoort', 86000)] } }
  ];
  const { sandbox, getElementById, calls } = makeBrowser(baseEvents, (url, opts = {}) => {
    const match = url.match(/^\/api\/events\/([^/]+)$/);
    if (!match) return null;
    const slug = decodeURIComponent(match[1]);
    const ev = baseEvents.find(e => e.slug === slug);
    if (!ev) return null;
    if (opts.method === 'PUT') {
      const body = JSON.parse(opts.body);
      if (body.kind) {
        ev.kind = body.kind;
        const map = { championship: 1, endurance: 1, cup: 0.75, open: 0.5, fiesta: 0, trackday: 0 };
        if (body.kind !== 'archive') ev.points_config = { ...(ev.points_config || {}), globalCoef: map[body.kind] };
      }
      return response({ status: 'ok', event: ev });
    }
    return response(ev);
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));

  const hubHtml = getElementById('app').innerHTML;
  // Accueil : cartes « En cours » / « À venir » (par catégorie), plus de sections par type ni de bandeau live.
  // Fixture : toutes les manches sont passées depuis plus de 30 jours (date système 2026-12-15), sauf
  // « Open Estival » sans manche → à venir ; les 5 autres sont terminées (visibles jusqu'à archivage).
  assert.match(hubHtml, /En cours<\/div><strong>00<\/strong>/);
  assert.match(hubHtml, /À venir<\/div><strong>01<\/strong>/);
  assert.match(hubHtml, /1 open/);
  assert.doesNotMatch(hubHtml, /eyebrow">En cours</);   // section masquée quand vide
  assert.match(hubHtml, /eyebrow">À venir<[\s\S]*Open Estival[\s\S]*eyebrow">Terminés<[\s\S]*Porsche Cup/);
  assert.doesNotMatch(hubHtml, /Cups & trophées|Championnats en cours|Endurances<\/|live-banner/);
  assert.match(hubHtml, /coeff 0\.75/);
  assert.match(hubHtml, /coeff 0\.0/);
  const switcherHtml = getElementById('event-switcher').innerHTML;
  assert.match(switcherHtml, /optgroup label="GDSP World Series"[\s\S]+optgroup label="GDSP Cup Series"[\s\S]+optgroup label="Opens"[\s\S]+optgroup label="Fiestas"[\s\S]+optgroup label="Trackdays"/);

  // Fiesta & Trackday (globalCoef = 0) are excluded from Global (5 races total from champ-1 + endur-1 + cup-1, not 7)
  const ratings = vm.runInContext('globalPerformanceRatings()', sandbox);
  assert.equal(ratings[0].count, 5);

  // Admin: Événement courant · Onglet Accueil public exposes the kind selector and updates via PUT
  await vm.runInContext("loadEvent('open-1')", sandbox);
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';eventsSubTab='editor';page='admin';render()", sandbox);
  const editorHtml = getElementById('app').innerHTML;
  assert.match(editorHtml, /id="evinfo-kind"/);
  // Éditeur en onglets : Infos visible, les autres parties masquées mais présentes (un seul Enregistrer).
  for (const t of ['infos','plateau','regles','visuels','videos']) assert.match(editorHtml, new RegExp(`data-edtab-btn="${t}"`));
  assert.match(editorHtml, /data-edtab-btn="infos" aria-selected="true"/);
  assert.match(editorHtml, /data-edtab="infos">Sorte d’événement/);
  assert.match(editorHtml, /data-edtab="regles" hidden>Précision format sportif/);
  assert.match(editorHtml, /data-edtab="visuels" hidden><div id="evlay-section"/);
  assert.match(editorHtml, /data-edtab="regles" hidden>[\s\S]*Barème du championnat/);
  assert.match(editorHtml, /id="evinfo-format"/);
  const blocks=[{dataset:{edtab:'infos'},hidden:false},{dataset:{edtab:'regles'},hidden:true},{dataset:{edtab:'infos regles'},hidden:false}];
  const btns=['infos','regles'].map(id=>({dataset:{edtabBtn:id},attrs:{},setAttribute(k,v){this.attrs[k]=v;}}));
  const realGet=sandbox.document.getElementById;
  sandbox.document.getElementById=id=>id==='adm-ev-panel-editor'?{querySelectorAll:sel=>sel==='[data-edtab]'?blocks:btns}:realGet(id);
  vm.runInContext("openEditorTab('regles')", sandbox);
  assert.deepEqual(blocks.map(b=>b.hidden),[true,false,false]);
  assert.equal(btns[1].attrs['aria-selected'],'true');assert.equal(btns[0].attrs['aria-selected'],'false');
  sandbox.document.getElementById=realGet;
  vm.runInContext("openEditorTab('infos')", sandbox);
  assert.match(editorHtml, /value="endurance"[^>]*>GDSP World Series — poids Global ×1\.0/);
  assert.match(editorHtml, /value="cup"[^>]*>GDSP Cup Series — poids Global ×0\.75/);
  assert.match(editorHtml, /value="fiesta"[^>]*>Fiesta — poids Global ×0\.0/);
  assert.match(editorHtml, /value="trackday"[^>]*>Trackday — poids Global ×0\.0/);

  await vm.runInContext("changeCurrentEventKind('cup')", sandbox);
  const putCall = calls.filter(c => c.url === '/api/events/open-1' && c.method === 'PUT').at(-1);
  assert.deepEqual(putCall.body, { kind: 'cup' });
  assert.equal(vm.runInContext('eventContext.kind', sandbox), 'cup');
  assert.equal(vm.runInContext('eventContext.pointsConfig.globalCoef', sandbox), 0.75);
});

test('Fiche Voiture Kunos : logo importé, métadonnées skins/skin.ini et import manuel de fichiers AC', async () => {
  const logo='assets/mod-previews/'+'a'.repeat(64)+'.png';
  const image='assets/mod-previews/'+'b'.repeat(64)+'.jpg';
  let remote={slug:'alfa-gta',name:'Alfa GTA Classic',kind:'cup',points_config:{},data:{
    carSheets:[{id:'ks_alfa_romeo_giulia_gta',name:'Alfa Romeo Giulia GTA',brand:'Alfa Romeo',year:'Années 1970',country:'Italie',author:'Kunos Simulazioni',logo,liveries:[{image,name:'Misano Red',team:'',number:''}],specs:{},metadataSource:'skins',metadataAvailable:true}]
  }};
  const {sandbox,getElementById,calls}=makeBrowser([remote],(url,opts)=>{
    if(url==='/api/events/alfa-gta'&&(!opts||!opts.method||opts.method==='GET'))return response(remote);
    if(url==='/api/events/alfa-gta/data'&&opts.method==='POST'){
      remote={...remote,data:opts.body};
      return response({ok:true});
    }
    if(url==='/api/admin/cars/import-liveries')return response({liveries:[{name:'Misano Red',image,number:''}],logo});
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("loadEvent('alfa-gta')",sandbox);
  vm.runInContext("page='voiture';render()",sandbox);
  const html=getElementById('app').innerHTML;
  assert.match(html,/Alfa Romeo Giulia GTA/);
  assert.match(html,/Kunos Simulazioni/);
  assert.match(html,/Années 1970/);
  assert.match(html,/car-sheet-logo/);
  assert.match(html,/skin\.ini/);
  // Les mentions techniques sous les valeurs et la note de source ui_car.json ont disparu.
  assert.doesNotMatch(html,/Marque du mod/);
  assert.doesNotMatch(html,/Classe du mod/);
  assert.doesNotMatch(html,/Données importées du fichier/);
  assert.doesNotMatch(html,/>ui_car\.json</);

  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';page='admin';render()",sandbox);
  assert.doesNotMatch(getElementById('app').innerHTML,/car-files-import|track-files-import/);
});

test('Fiche Circuit estimée depuis cameras.ini sans imports manuels', async () => {
  let remote={slug:'prague-cup',name:'Prague Cup',kind:'cup',points_config:{},data:{
    circuitRounds:[{
      id:'local:undated:prague',round:1,label:'M1',name:'Prague',shortName:'Prague',trackId:'prague',layoutId:'',
      country:'République tchèque',city:'Prague',author:'Kavoriken, leBluem',version:'1.6',year:'2021',
      lengthM:5522,lengthStr:'5,522 km',elevation:{min:-73.9,max:-2.5,delta:71.4},
      outline:{path:'M0 0 L10 10 Z',viewBox:'0 0 100 100',samples:[],sectors:[],corners:[{id:1,dist:120,norm:0.1}]},
      profile:{path:'M0 10 L10 5',closed:'M0 10 L10 5 L10 120 L0 120 Z',min:-73.9,max:-2.5,delta:71.4},
      profiles:{default:{path:'M0 10 L10 5',closed:'M0 10 L10 5 L10 120 L0 120 Z',min:-73.9,max:-2.5,delta:71.4}},
      sectorSplits:[{label:'S1',from:0,to:1841},{label:'S2',from:1841,to:3681},{label:'S3',from:3681,to:5522}],
      surfaces:[{key:'COBBLE',label:'Pavés',grip:null,valid:true,note:'Détecté dans ext_config.ini'}],
      approximateOutline:true,outlineSource:'cameras.ini',technicalUnavailable:false,status:'upcoming'
    }]
  }};
  const {sandbox,getElementById}=makeBrowser([remote],(url)=>{
    if(url==='/api/events/prague-cup')return response(remote);
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("loadEvent('prague-cup')",sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  vm.runInContext("page='circuit';render()",sandbox);
  const html=getElementById('app').innerHTML;
  assert.match(html,/tracé estimé depuis cameras\.ini/);
  assert.match(html,/5,522 km/);
  assert.match(html,/Pavés/);
});

test('Manche multi-circuits : calendrier, fiches Circuit, résultats et administration', async () => {
  const catalog={scannedAt:'2026-11-19T12:00:00Z',sources:[],cars:[],tracks:[
    {id:'spa/short',trackId:'spa',layoutId:'short',name:'Spa court',country:'Belgique',length:'4.26 km',metadataAvailable:true},
    {id:'monza/gp',trackId:'monza',layoutId:'gp',name:'Monza GP',country:'Italie',length:'5.79 km',metadataAvailable:true}
  ],warnings:[]};
  let remote={
    slug:'multi-circuit-cup',name:'Multi Circuit Cup',kind:'cup',points_config:{},
    data:{
      sessions:[
        {date:'2027-03-10T20:00:00Z',type:'RACE',track:'spa',results:[{id:'p1',name:'Alice',team:'Red',best:90000,laps:10,totalTime:900000,grid:1}]},
        {date:'2027-03-10T21:00:00Z',type:'RACE',track:'monza',results:[{id:'p1',name:'Alice',team:'Red',best:105000,laps:10,totalTime:1050000,grid:1}]}
      ],
      penMap:{}
    }
  };
  const {sandbox,getElementById}=makeBrowser([remote],(url,opts)=>{
    if(url==='/api/events/multi-circuit-cup'&&(!opts||!opts.method||opts.method==='GET'))return response(remote);
    if(url==='/api/events/multi-circuit-cup/data'&&opts.method==='POST'){
      remote={...remote,data:JSON.parse(opts.body)};
      return response({ok:true});
    }
    if(url.startsWith('/api/admin/local-mods'))return response(catalog);
    if(url==='/api/admin/circuits/import-local'){
      const body=JSON.parse(opts.body);
      const isMonza=body.trackId==='monza';
      return response({ok:true,round:{
        id:`local:${body.date||'undated'}:${body.trackId}/${body.layoutId}`,
        date:body.date||null,
        name:isMonza?'Monza GP':'Spa court',
        shortName:isMonza?'Monza':'Spa',
        round:body.round||1,
        label:`M${body.round||1}`,
        trackId:body.trackId,localTrackId:body.trackId,
        layoutId:body.layoutId,localLayoutId:body.layoutId,
        lengthM:isMonza?5793:4260,lengthStr:isMonza?'5,793 km':'4,260 km',
        elevation:{min:0,max:20,delta:20},
        outline:{path:'M0 0 L10 10 Z',viewBox:'0 0 100 100',samples:[],sectors:[],corners:[]},
        profile:{path:'M0 10 L10 5',closed:'M0 10 L10 5 L10 120 L0 120 Z',min:0,max:20,delta:20},
        sectorSplits:[{label:'S1',from:0,to:2000}],surfaces:[],status:'upcoming'
      },warnings:[]});
    }
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("loadEvent('multi-circuit-cup')",sandbox);

  // 1. rounds() regroupe les 2 sessions du 2027-03-10 et expose les 2 circuits
  const rs=vm.runInContext('rounds()',sandbox);
  assert.equal(rs.length,1);
  assert.equal(rs[0].tracks.length,2);
  assert.match(rs[0].track,/spa/i);
  assert.match(rs[0].track,/monza/i);

  // 2. Ajout de 2 circuits dans la même manche via queueLocalModTrack + addLocalModRound
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';page='admin'",sandbox);
  await vm.runInContext('loadLocalMods(true)',sandbox);
  getElementById('local-mod-track').value='spa/short';
  vm.runInContext('queueLocalModTrack()',sandbox);
  getElementById('local-mod-track').value='monza/gp';
  getElementById('local-mod-date').value='2027-03-10';
  await vm.runInContext('addLocalModRound()',sandbox);

  assert.equal(remote.data.customCalendar['2027-03-10'].tracks.length,2);
  assert.equal(remote.data.circuitRounds.length,2);
  assert.equal(remote.data.circuitRounds[0].round,1);
  assert.equal(remote.data.circuitRounds[1].round,1,'les 2 circuits partagent le même numéro de manche M1');

  // 3. Onglet Circuit affiche les 2 pastilles M1 · 1/2 et M1 · 2/2 et bascule bien vers le 2e circuit
  vm.runInContext('circuitsCache=null',sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  vm.runInContext("page='circuit';setCircuitRound(1)",sandbox);
  assert.match(getElementById('app').innerHTML,/M1 · 1\/2/);
  assert.match(getElementById('app').innerHTML,/M1 · 2\/2/);
  assert.match(getElementById('app').innerHTML,/4,260 km/);
  vm.runInContext('setCircuitRound(2)',sandbox);
  assert.match(getElementById('app').innerHTML,/5,793 km/);

  // 4. Depuis la 2e fiche circuit, openCircuitRoundResult(1) ouvre directement la 2e session (Monza)
  vm.runInContext('openCircuitRoundResult(1)',sandbox);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(vm.runInContext('round',sandbox),0);
  assert.equal(vm.runInContext('sessionIndex',sandbox),1);
  assert.match(getElementById('app').innerHTML,/<h2>[^<]*Monza/i);

  // 5. Ajout d'une manche planifiée multi-circuits par addRound / addCircuitToPlannedRound / removeCircuitFromPlannedRound
  let prompts=['2027-04-14','spa_1970, monza',''];
  sandbox.prompt=()=>prompts.shift()??null;
  await vm.runInContext('addRound()',sandbox);
  assert.equal(vm.runInContext("customCalendar['2027-04-14'].tracks.length",sandbox),2);
  prompts=['mugello'];
  await vm.runInContext("addCircuitToPlannedRound('2027-04-14')",sandbox);
  assert.equal(vm.runInContext("customCalendar['2027-04-14'].tracks.length",sandbox),3);
  await vm.runInContext("removeCircuitFromPlannedRound('2027-04-14',1)",sandbox);
  assert.deepEqual(Array.from(vm.runInContext("customCalendar['2027-04-14'].tracks.map(t=>t.trackId)",sandbox)),['spa_1970','mugello']);
});

test('Import automatique AH : actualise collisions et meilleurs temps sur des sessions déjà importées', async () => {
  const existingSession={
    date:'2026-10-21T19:55:00.000Z',
    track:'mid_ohio',
    type:'RACE',
    results:[{id:'p1',name:'Alice',team:'Red',model:'lola',grid:1,laps:5,best:0,time:450000},{id:'p2',name:'Bob',team:'Blue',model:'lola',grid:2,laps:5,best:0,time:455000}],
    laps:[{id:'p1',time:91200,cuts:0}],
    events:[{a:'Alice',b:'Bob',aid:'p1',bid:'p2',speed:12}]
  };
  let remote={
    slug:'ah-refresh-cup',name:'AH Refresh Cup',kind:'cup',points_config:{},
    data:{
      ahServer:'https://fr2.assettohosting.com:50648',
      ahUuid:'11111111-1111-1111-1111-111111111111',
      eligibleCarModels:['lola'],
      sessions:[existingSession],
      penMap:{'0:0:p1':{timeAdd:5000,note:'Avantage'}},
      circuitRounds:[{
        id:'local:2026-10-21:mid_ohio',round:1,label:'M1',name:'Mid-Ohio',shortName:'Mid-Ohio',
        trackId:'mid_ohio',localTrackId:'mid_ohio',date:'2026-10-21',lengthM:3634,lengthStr:'3,634 km',
        outline:{path:'M0 0 L10 10 Z',viewBox:'0 0 100 100',worldProjection:{originX:50,originY:50,scale:0.1},samples:[],sectors:[],corners:[]},
        profile:{path:'M0 10 L10 5',closed:'M0 10 L10 5 L10 120 L0 120 Z',min:0,max:10,delta:10},
        sectorSplits:[{label:'S1',from:0,to:1200},{label:'S2',from:1200,to:2400},{label:'S3',from:2400,to:3634}],
        surfaces:[],status:'done'
      }]
    }
  };
  const ahExportJson={
    Type:'RACE',
    Date:'2026-10-21T21:55:00+02:00',
    TrackName:'mid_ohio',
    TrackConfig:'chicane',
    Cars:[
      {CarId:0,Driver:{Name:'Alice',Guid:'aa',Team:'Red'}},
      {CarId:1,Driver:{Name:'Bob',Guid:'bb',Team:'Blue'}}
    ],
    Result:[
      {CarId:0,GridPosition:1,NumLaps:5,BestLap:999999999,TotalTime:450000},
      {CarId:1,GridPosition:2,NumLaps:5,BestLap:91800,TotalTime:455000}
    ],
    Laps:[
      {CarId:0,LapTime:90500,Sectors:[28000,32000,30500],Cuts:0,Timestamp:1792610800},
      {CarId:0,LapTime:89000,Sectors:[27000,31500,30500],Cuts:1,Timestamp:1792610900},
      {CarId:1,LapTime:91800,Sectors:[28500,32500,30800],Cuts:0,Timestamp:1792610810}
    ],
    Events:[
      {
        Type:'COLLISION_WITH_CAR',CarId:0,OtherCarId:1,ImpactSpeed:28.5,Timestamp:1792610726,
        WorldPosition:{X:100,Y:0,Z:200},RelPosition:{X:0.9,Y:0,Z:0.1}
      }
    ]
  };
  const {sandbox,getElementById,calls}=makeBrowser([remote],(url,opts)=>{
    if(url==='/api/events/ah-refresh-cup'&&(!opts||!opts.method||opts.method==='GET'))return response(remote);
    if(url==='/api/events/ah-refresh-cup/data'&&opts.method==='POST'){
      remote={...remote,data:JSON.parse(opts.body)};
      return response({ok:true});
    }
    if(url.startsWith('/api/ah-championship-sessions')){
      return response({
        championship:'AH Refresh Cup',events:1,
        items:[{source:'export',server:'https://fr2.assettohosting.com:50648',eventId:'ev1',rawType:'RACE',sessionType:'RACE',date:'2026-10-21T19:55:00.000Z',track:'mid_ohio',eventName:'Manche 1'}]
      });
    }
    if(url.startsWith('/api/ah-championship-session-json')){
      return {ok:true,status:200,json:async()=>ahExportJson,text:async()=>JSON.stringify(ahExportJson)};
    }
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("loadEvent('ah-refresh-cup')",sandbox);
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='import';page='admin';render()",sandbox);
  // Comme dans le vrai DOM, render remplace le panneau et son élément de résultat.
  let visibleResult=getElementById('ah-result');
  const originalGet=sandbox.document.getElementById;
  sandbox.document.getElementById=id=>id==='ah-result'?visibleResult:originalGet(id);
  sandbox.replaceImportResult=()=>{visibleResult={id:'ah-result',innerHTML:'',style:{}};};
  vm.runInContext('const originalRenderForImportTest=render; render=function(){originalRenderForImportTest();replaceImportResult()}',sandbox);

  await vm.runInContext('ahImport()',sandbox);
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(visibleResult.innerHTML,/Import terminé/);
  assert.match(visibleResult.innerHTML,/Sauvegarde serveur confirmée/);

  const sessFetch=calls.find(c=>c.url.startsWith('/api/ah-championship-session-json'));
  assert.ok(sessFetch,'la session déjà importée est bien re-téléchargée');
  assert.equal(remote.data.sessions.length,1,'aucun doublon créé malgré le décalage horaire +02:00 vs Z');
  assert.deepEqual(remote.data.eligibleCarModels,['lola'],'le filtre est conservé après réimportation');
  const updated=remote.data.sessions[0];
  assert.equal(updated.trackConfig,'chicane');
  assert.deepEqual(updated.events[0].WorldPosition,{X:100,Z:200});
  assert.deepEqual(updated.events[0].RelPosition,{X:0.9,Y:0,Z:0.1});
  assert.equal(updated.results[0].best,90500,'meilleur tour propre recalculé depuis Laps quand BestLap vaut 999999999');
  assert.equal(updated.results[1].best,91800);
  assert.deepEqual(updated.laps[0].sectors,[28000,32000,30500]);
  assert.deepEqual(remote.data.penMap['0:0:p1'],{timeAdd:5000,note:'Avantage'});
  assert.match(visibleResult.innerHTML,/0 nouvelle\(s\), 1 actualisée\(s\)/);

  // Vérifier que l'onglet Circuit expose bien le meilleur tour calculé et la collision géolocalisée
  vm.runInContext('circuitsCache=null',sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  vm.runInContext("page='circuit';setCircMode('collisions')",sandbox);
  const cirHtml=getElementById('app').innerHTML;
  assert.match(cirHtml,/1:30\.500/);
  assert.match(cirHtml,/class="cir-crash hard"/);
});

test('Import automatique AH : recalibre worldProjection manquant et met à jour les meilleurs secteurs même sur tracé unique',async()=>{
  const existingSession={
    date:'2026-11-18T20:55:00.000Z',
    track:'charade_test',
    trackConfig:'gp',
    type:'RACE',
    results:[
      {id:'p1',name:'Alice',team:'Red',grid:1,laps:5,best:95000,time:480000},
      {id:'p2',name:'Bob',team:'Blue',grid:2,laps:5,best:96000,time:485000}
    ],
    laps:[{id:'p1',time:95000,cuts:0}],
    events:[{type:'COLLISION_WITH_CAR',a:'Alice',b:'Bob',aid:'p1',bid:'p2',speed:32.1}]
  };
  let remote={
    slug:'open-charade',
    name:'Open Charade',
    kind:'open',
    points_config:{scale:[25,18,15],pole:1,bestLap:1,minPct:75,ignoreWorst:0},
    data:{
      ahServer:'https://fr5.assettohosting.com:50648',
      ahUuid:'22222222-2222-2222-2222-222222222222',
      sessions:[existingSession],
      circuitRounds:[{
        id:'local:2026-11-18:charade_test',round:1,label:'M1',name:'Charade',shortName:'Charade',
        trackId:'charade_test',localTrackId:'charade_test',localLayoutId:'',date:'2026-11-18',
        lengthM:3521,lengthStr:'3,521 km',
        outline:{path:'M0 0 L100 100 Z',viewBox:'0 0 1000 560',samples:[],sectors:[],corners:[]},
        profile:{path:'M0 10 L10 5',closed:'M0 10 L10 5 L10 120 L0 120 Z',min:0,max:10,delta:10},
        sectorSplits:[{label:'S1',from:0,to:1174},{label:'S2',from:1174,to:2347},{label:'S3',from:2347,to:3521}],
        surfaces:[],status:'done'
      }]
    }
  };
  const ahExportJson={
    Type:'RACE',
    Date:'2026-11-18T21:55:00+01:00',
    TrackName:'charade_test',
    TrackConfig:'gp',
    Cars:[
      {CarId:0,Driver:{Name:'Alice',Guid:'aa',Team:'Red'}},
      {CarId:1,Driver:{Name:'Bob',Guid:'bb',Team:'Blue'}}
    ],
    Result:[
      {CarId:0,GridPosition:1,NumLaps:5,BestLap:91200,TotalTime:460000},
      {CarId:1,GridPosition:2,NumLaps:5,BestLap:91900,TotalTime:465000}
    ],
    Laps:[
      {CarId:0,LapTime:91200,Sectors:[28100,32400,30700],Cuts:0,Timestamp:1795035300},
      {CarId:1,LapTime:91900,Sectors:[28500,31900,31500],Cuts:0,Timestamp:1795035310}
    ],
    Events:[
      {
        Type:'COLLISION_WITH_CAR',CarId:0,OtherCarId:1,ImpactSpeed:32.1,Timestamp:1795035250,
        WorldPosition:{X:120,Y:0,Z:240},RelPosition:{X:0.5,Y:0,Z:0.2}
      }
    ]
  };
  const {sandbox,getElementById,calls}=makeBrowser([remote],(url,opts)=>{
    if(url==='/api/events/open-charade'&&(!opts||!opts.method||opts.method==='GET'))return response(remote);
    if(url==='/api/events/open-charade/data'&&opts.method==='POST'){
      remote={...remote,data:JSON.parse(opts.body)};
      return response({ok:true});
    }
    if(url.startsWith('/api/ah-championship-sessions')){
      assert.match(url,/refresh=1/);
      return response({
        championship:'Open Charade',events:1,
        items:[{source:'export',server:'https://fr5.assettohosting.com:50648',eventId:'ev1',rawType:'RACE',sessionType:'RACE',date:'2026-11-18T20:55:00.000Z',track:'charade_test',eventName:'Manche 1'}]
      });
    }
    if(url.startsWith('/api/ah-championship-session-json')){
      assert.match(url,/refresh=1/);
      return {ok:true,status:200,json:async()=>ahExportJson,text:async()=>JSON.stringify(ahExportJson)};
    }
    if(url==='/api/admin/circuits/import-local'&&opts.method==='POST'){
      return response({
        round:{
          id:'local:2026-11-18:charade_test',round:1,name:'Charade',trackId:'charade_test',localTrackId:'charade_test',localLayoutId:'',
          outline:{path:'M0 0 L100 100 Z',viewBox:'0 0 1000 560',worldProjection:{originX:40,originY:60,scale:0.25},samples:[],sectors:[],corners:[]}
        }
      });
    }
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("loadEvent('open-charade')",sandbox);
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='import';page='admin';render()",sandbox);

  await vm.runInContext('ahImport()',sandbox);
  assert.ok(remote.data.circuitRounds[0].outline.worldProjection,'worldProjection doit être sauvegardé automatiquement');
  assert.ok(calls.some(c=>c.url==='/api/events/open-charade/data'&&c.method==='POST'),'la sauvegarde serveur est attendue avant la fin de ahImport');
  assert.match(getElementById('ah-result').innerHTML,/Sauvegarde serveur confirmée/);
  assert.match(getElementById('ah-result').innerHTML,/recalibrée/);

  await vm.runInContext('circuitsData()',sandbox);
  vm.runInContext("page='circuit';setCircMode('collisions')",sandbox);
  const colHtml=getElementById('app').innerHTML;
  assert.match(colHtml,/class="cir-crash hard"/,'la collision doit être placée sur le tracé');
  assert.doesNotMatch(colHtml,/Position indisponible/);

  vm.runInContext("setCircMode('sectors')",sandbox);
  const secHtml=getElementById('app').innerHTML;
  assert.match(secHtml,/S1<\/td><td>0:28\.100<\/td><td>Alice/);
  assert.match(secHtml,/S2<\/td><td>0:31\.900<\/td><td>Bob/);
  assert.match(secHtml,/S3<\/td><td>0:30\.700<\/td><td>Alice/);
});

test('Carte des collisions : explique l’absence de repère GPS quand worldProjection manque encore',async()=>{
  const remote={
    slug:'open-noproj',
    name:'Open Sans GPS',
    kind:'open',
    points_config:{scale:[25,18],pole:1,bestLap:1,minPct:75,ignoreWorst:0},
    data:{
      sessions:[{
        date:'2026-11-18T20:55:00.000Z',track:'charade_test',trackConfig:'gp',type:'RACE',
        results:[{id:'p1',name:'Alice',laps:5,best:91200},{id:'p2',name:'Bob',laps:5,best:91900}],
        laps:[{id:'p1',time:91200,sectors:[28100,32400,30700],cuts:0}],
        events:[{type:'COLLISION_WITH_CAR',a:'Alice',b:'Bob',aid:'p1',bid:'p2',speed:22,WorldPosition:{X:120,Z:240}}]
      }],
      circuitRounds:[{
        id:'local:2026-11-18:charade_test',round:1,label:'M1',name:'Charade',shortName:'Charade',
        trackId:'charade_test',localTrackId:'charade_test',localLayoutId:'',date:'2026-11-18',
        lengthM:3521,lengthStr:'3,521 km',
        outline:{path:'M0 0 L100 100 Z',viewBox:'0 0 1000 560',samples:[],sectors:[],corners:[]},
        sectorSplits:[{label:'S1',from:0,to:1174},{label:'S2',from:1174,to:2347},{label:'S3',from:2347,to:3521}],
        surfaces:[],status:'done'
      }]
    }
  };
  const {sandbox,getElementById}=makeBrowser([remote],(url,opts)=>{
    if(url==='/api/events/open-noproj'&&(!opts||!opts.method||opts.method==='GET'))return response(remote);
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("loadEvent('open-noproj')",sandbox);
  vm.runInContext("adminAuth=true;adminToken='tok'",sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  vm.runInContext("page='circuit';setCircMode('collisions')",sandbox);
  const html=getElementById('app').innerHTML;
  assert.match(html,/Tracé importé sans repère GPS/);
  assert.match(html,/Position indisponible \(tracé sans repère GPS\)/);
  assert.match(html,/refreshCircuitRoundFromInspector/);
});




test('Actualiser événement AH : choix, aperçu, application sélective et conservation des données',async()=>{
  const server='https://fr2.assettohosting.com:50648';
  const uuid='11111111-1111-1111-1111-111111111111';
  let remote={slug:'cup-sync',name:'Cup locale',kind:'cup',updated_at:'2026-11-20T10:00:00Z',points_config:{pointsScale:[10,8],globalCoef:0.75},data:{
    sessions:[{date:'2026-11-01',track:'spa',type:'RACE',results:[{id:'a',name:'Alice',team:'A',laps:2,best:90000,time:200000}],laps:[],events:[]}],
    penMap:{'0:0:a':{timeAdd:2}},posterImage:'data:image/png;base64,AAAA',
    eventInfo:{car:'Voiture choisie',briefing:'Texte personnel',formatText:'Format personnel'},
    customCalendar:{'2026-12-10':{track:'spa'}}
  }};
  const summary={server,uuid,name:'Cup AH',briefing:'Texte AH',car:'modele_ah',formatText:'Course : 15 min',registrationUrl:server+'/championship/'+uuid,
    entrantsAvailable:true,entrants:[{name:'Pilote B',team:'Bleu',car:'modele_ah'},{name:'Broadcast',car:'camera'},{name:'PaceCar',car:'safety'}],rounds:[{name:'Manche',date:'2026-12-01',track:'monza',layout:'junior',format:'Course : 15 min'},{name:'Sans date',date:'',track:'spa',layout:''}],points:{pointsScale:[13,11],polePoints:1},note:''};
  const listed=[{server,uuid:'22222222-2222-2222-2222-222222222222',name:'Autre source',progress:0},{server,uuid,name:'Cup AH',progress:0}];
  const {sandbox,getElementById,calls}=makeBrowser([remote],(url,opts)=>{
    if(url.startsWith('/api/ah-championships?'))return response({items:listed,errors:[]});
    if(url.startsWith('/api/admin/ah-championship-preview?'))return response(summary);
    if(url==='/api/events/cup-sync'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(remote)));
    if(url==='/api/events/cup-sync'&&opts.method==='PUT'){
      const body=JSON.parse(opts.body);remote={...remote,...(body.name?{name:body.name}:{}),...(body.pointsConfig?{points_config:body.pointsConfig}:{}),data:body.data,updated_at:'2026-11-20T10:01:00Z'};
      return response({event:remote});
    }
    if(url==='/api/events/cup-sync/data'&&opts.method==='POST'){remote={...remote,data:JSON.parse(opts.body)};return response({ok:true});}
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("loadEvent('cup-sync')",sandbox);
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';page='admin';render()",sandbox);
  assert.match(getElementById('app').innerHTML,/Actualiser depuis AssettoHosting/);
  await vm.runInContext('scanCurrentEventAH()',sandbox);
  assert.match(getElementById('ah-current-sync').innerHTML,/Autre source/);
  getElementById('ah-current-choice').value='1';
  await vm.runInContext('previewCurrentEventAH()',sandbox);
  assert.match(getElementById('ah-current-preview').innerHTML,/date non renseignée/);
  assert.match(getElementById('ah-current-preview').innerHTML,/Texte personnel/);
  assert.match(getElementById('ah-current-preview').innerHTML,/1 pilote\(s\), 2 service\(s\)/);
  assert.ok(!calls.some(c=>c.url==='/api/events/cup-sync'&&c.method==='PUT'),'aucune écriture avant confirmation');
  for(const key of ['link','format','entrants','calendar','points'])getElementById('ah-sync-'+key).checked=true;
  await vm.runInContext('applyCurrentEventAH()',sandbox);
  assert.equal(remote.name,'Cup locale');
  assert.equal(remote.data.eventInfo.briefing,'Texte personnel');
  assert.equal(remote.data.eventInfo.car,'Voiture choisie');
  assert.equal(remote.data.eventInfo.formatText,'Course : 15 min');
  assert.equal(remote.data.ahUuid,uuid);
  assert.equal(remote.data.ahEntrants[0].name,'Pilote B');
  assert.deepEqual(remote.data.ahEntrants.map(x=>x.name),['Pilote B','Broadcast','PaceCar']);
  assert.equal(remote.data.sessions.length,1);assert.equal(remote.data.penMap['0:0:a'].timeAdd,2);
  assert.equal(remote.data.customCalendar['2026-12-01'].track,'monza');
  assert.ok(remote.data.customCalendar['2026-12-10']);assert.equal(Object.keys(remote.data.customCalendar).length,2);
  assert.deepEqual(remote.points_config.pointsScale,[13,11]);assert.equal(remote.points_config.globalCoef,0.75);
  assert.equal(remote.data.posterImage,'data:image/png;base64,AAAA');
  vm.runInContext("page='event';render()",sandbox);
  assert.match(getElementById('app').innerHTML,/Pilote B/);
  await vm.runInContext('saveRemote()',sandbox);
  assert.equal(remote.data.ahEntrants[0].name,'Pilote B','une sauvegarde ultérieure conserve les inscrits');
});

test('Actualiser événement AH : refuse un aperçu périmé ou une source différente',async()=>{
  const server='https://fr2.assettohosting.com:50648',uuid='11111111-1111-1111-1111-111111111111';
  let remote={slug:'cup-conflict',name:'Cup',kind:'cup',updated_at:'v1',points_config:{},data:{sessions:[],penMap:{},eventInfo:{briefing:'Origine'}}};
  const summary={server,uuid,name:'Cup AH',briefing:'Nouveau',car:'',formatText:'',registrationUrl:'',entrants:[],rounds:[],points:null,note:''};
  const alerts=[];
  const {sandbox,getElementById,calls}=makeBrowser([remote],(url,opts)=>{
    if(url.startsWith('/api/ah-championships?'))return response({items:[{server,uuid,name:'Cup AH',progress:0}],errors:[]});
    if(url.startsWith('/api/admin/ah-championship-preview?'))return response(summary);
    if(url==='/api/events/cup-conflict'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(remote)));
    return null;
  },{alert:msg=>alerts.push(msg)});
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("loadEvent('cup-conflict')",sandbox);
  vm.runInContext("adminAuth=true;adminToken='tok'",sandbox);
  await vm.runInContext('scanCurrentEventAH()',sandbox);
  getElementById('ah-current-choice').value='0';
  await vm.runInContext('previewCurrentEventAH()',sandbox);
  getElementById('ah-sync-briefing').checked=true;
  getElementById('ah-current-choice').value='1';
  await vm.runInContext('applyCurrentEventAH()',sandbox);
  assert.match(alerts.pop(),/source a changé/);
  getElementById('ah-current-choice').value='0';
  remote={...remote,updated_at:'v2',data:{...remote.data,eventInfo:{briefing:'Modification concurrente'}}};
  await vm.runInContext('applyCurrentEventAH()',sandbox);
  assert.match(alerts.pop(),/a changé depuis la comparaison/);
  assert.ok(!calls.some(c=>c.url==='/api/events/cup-conflict'&&c.method==='PUT'));
});

test('Livrées AH : engagés sans résultats, fiches pilote et voiture, conservation sans confusion',async()=>{
  const server='https://fr2.assettohosting.com:50648';
  let remote={slug:'skin-cup',name:'Cup',kind:'cup',points_config:{},data:{sessions:[],penMap:{},ahEntrantsServer:server,ahEntrants:[{name:'Alice',team:'GDSP',car:'alfa',skin:'blue'}]}};
  const {sandbox,getElementById}=makeBrowser([remote],(url,opts)=>{
    if(url==='/api/events/skin-cup'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(remote)));
    if(url==='/api/events/skin-cup/data'&&opts.method==='POST'){remote={...remote,data:JSON.parse(opts.body)};return response({ok:true});}
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));await vm.runInContext("loadEvent('skin-cup')",sandbox);
  vm.runInContext("page='pilotes';render()",sandbox);
  let html=getElementById('app').innerHTML;
  assert.match(html,/Alice/);assert.match(html,/api\/ah-skin-preview\?/);assert.match(html,/model=alfa/);assert.match(html,/skin=blue/);
  vm.runInContext("driverId=eventDrivers()[0].id;render()",sandbox);
  html=getElementById('app').innerHTML;assert.match(html,/Aperçu de la voiture de Alice/);assert.match(html,/skin=blue/);
  vm.runInContext("page='voiture';render()",sandbox);
  html=getElementById('app').innerHTML;assert.match(html,/gdsp-liveries/);assert.match(html,/skin=blue/);
  vm.runInContext("adminToken='token'",sandbox);await vm.runInContext('saveRemote()',sandbox);
  assert.equal(remote.data.ahEntrantsServer,server);assert.equal(remote.data.ahEntrants[0].skin,'blue');
  assert.equal(vm.runInContext("driverSkin({name:'Alice'})",sandbox).includes('skin=blue'),true);
  vm.runInContext("eventContext.data.ahEntrants.push({name:'Alice',car:'autre',skin:'rouge'})",sandbox);
  assert.equal(vm.runInContext("driverSkin({name:'Alice'})",sandbox),'','homonymes : aucune livrée attribuée arbitrairement');
});

test('validation des liens : refuse les URL externes sans protocole', () => {
  const source = siteSource.match(/function isSafeHttpUrl\(u\)\{[\s\S]*?\n\}/)[0];
  const validate = vm.runInNewContext('(' + source + ')');
  for (const value of ['//example.com/path', '///example.com', 'javascript:alert(1)', '/\\example.com']) assert.equal(validate(value), false, value);
  for (const value of ['/docs/reglement.pdf', '/live-timing?source=test', 'https://example.com/path', 'http://example.com']) assert.equal(validate(value), true, value);
});

test('Circuit : quatre courses le même jour restent une manche et distinguent les variantes', async () => {
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const fiches=['', 'prague_short', 'prague_rev', 'prague_short_rev'].map((layout,i)=>({
    id:'local:undated:prague/'+layout,round:i+1,label:'M'+(i+1),name:'Prague '+(layout||'normal'),
    trackId:'prague',driverFolder:'prague',layoutId:layout,localLayoutId:layout,status:'upcoming',date:null
  }));
  const races=fiches.map((f,i)=>({date:`2026-04-22T${20+i}:00:00Z`,track:'prague',trackConfig:f.layoutId,type:'RACE',results:[{id:'p',name:'Pilote',laps:1,time:100000}]}));
  vm.runInContext(`eventContext={slug:'prague',name:'Prague',kind:'archive',data:{circuitRounds:${JSON.stringify(fiches)}}};sessions.splice(0,sessions.length,...${JSON.stringify(races)});circuitsCache=null;circuitsError=''`,sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  const data=vm.runInContext('circuitsCache',sandbox);
  assert.equal(vm.runInContext('rounds().length',sandbox),1);
  assert.equal(vm.runInContext('rounds()[0].sessions.length',sandbox),4);
  assert.equal(data.totalCount,1);
  assert.equal(data.completedCount,1);
  assert.deepEqual(Array.from(data.rounds,r=>[r.round,r.label,r.date,r.status]),fiches.map(()=>[1,'M1','2026-04-22','done']));
  for(let i=0;i<4;i++){
    vm.runInContext(`openCircuitRoundResult(${i})`,sandbox);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(vm.runInContext('sessionIndex',sandbox),i);
  }
});

test('Circuit : variante et jour ambigus ne sont jamais attribués au hasard', async () => {
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const fiches=[{name:'Prague',trackId:'prague',layoutId:'',round:1,status:'upcoming'},
    {name:'Prague Short',trackId:'prague',layoutId:'prague_short',round:2,status:'upcoming'}];
  const race={date:'2026-04-22T20:00:00Z',track:'prague',type:'RACE',results:[{id:'p'}]};
  vm.runInContext(`eventContext={slug:'prague',name:'Prague',kind:'archive',data:{circuitRounds:${JSON.stringify(fiches)}}};sessions.splice(0,sessions.length,${JSON.stringify(race)});circuitsCache=null;circuitsError=''`,sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  assert.ok(vm.runInContext("circuitsCache.rounds.every(r=>r.status==='unconfirmed'&&r.date==='2026-04-22'&&r.round===1&&!r.resultsImported)",sandbox));
  assert.match(vm.runInContext('circuitStatusLabel(circuitsCache.rounds[0])',sandbox),/À vérifier/);
  vm.runInContext("eventContext.data.circuitRounds=[eventContext.data.circuitRounds[0]];sessions.push({...sessions[0],date:'2026-05-01T20:00:00Z'});circuitsCache=null",sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  assert.notEqual(vm.runInContext('circuitsCache.rounds[0].status',sandbox),'done');
  assert.ok(!vm.runInContext('circuitsCache.rounds[0].date',sandbox));
});

test('Commission : incidents réciproques et décor sont conservés sans modifier les sanctions',async()=>{
  const {sandbox,calls}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const raw={Type:'RACE',Date:'2026-11-04T22:42:00+01:00',TrackName:'mexico',
    Cars:[{CarId:0,Driver:{Guid:'alice',Name:'Alice'}},{CarId:1,Driver:{Guid:'bob',Name:'Bob'}}],
    Result:[{CarId:0,TotalTime:100000,NumLaps:1,BestLap:100000},{CarId:1,TotalTime:101000,NumLaps:1,BestLap:101000}],Laps:[],
    Events:[
      {Type:'COLLISION_WITH_CAR',CarId:0,OtherCarId:1,Timestamp:1793826722,ImpactSpeed:12,WorldPosition:{X:1,Z:2}},
      {Type:'COLLISION_WITH_CAR',CarId:1,OtherCarId:0,Timestamp:1793826723,ImpactSpeed:10,WorldPosition:{X:2,Z:3}},
      {Type:'COLLISION_WITH_ENV',CarId:0,Timestamp:1793826730,AfterSessionEnd:true,WorldPosition:{X:4,Z:5}}
    ]};
  vm.runInContext(`sessions=[];penMap={'0:0:alice':{timeAdd:5,note:'Commission'}};currentSlug='test';eventContext={slug:'test',name:'Test',data:{}};adminAuth=true;adminToken='token';adminTab='adjust';page='admin'`,sandbox);
  assert.equal(vm.runInContext(`importSessionJson(${JSON.stringify(JSON.stringify(raw))},'course.json',{silent:true})`,sandbox),true);
  assert.equal(vm.runInContext('sessions[0].events.length',sandbox),2,'les calculs sportifs gardent seulement les contacts entre voitures');
  assert.equal(vm.runInContext('sessions[0].incidentEvents.length',sandbox),3);
  const html=vm.runInContext('admin()',sandbox);
  assert.match(html,/Journal des incidents/);assert.match(html,/Décor/);assert.match(html,/Correspondance possible : #2/);
  assert.match(html,/après session/);assert.match(html,/Vitesse indisponible/);
  assert.equal(vm.runInContext("penMap['0:0:alice'].timeAdd",sandbox),5);
  vm.runInContext("commissionIncidentPilot=sessions[0].incidentEvents[0].aid",sandbox);
  assert.match(vm.runInContext('admin()',sandbox),/3 signalement\(s\) affiché/);
  await vm.runInContext('saveRemote()',sandbox);
  const saved=calls.filter(c=>c.url==='/api/events/test/data'&&c.method==='POST').at(-1).body;
  assert.equal(saved.sessions[0].incidentEvents.length,3);
  assert.equal(saved.sessions[0].incidentEvents[2].afterSessionEnd,true);
  assert.equal(saved.sessions[0].events.length,2);
  const partial={...raw,Events:null};
  vm.runInContext(`importSessionJson(${JSON.stringify(JSON.stringify(partial))},'course.json',{silent:true})`,sandbox);
  assert.equal(vm.runInContext('sessions[0].incidentEvents.length',sandbox),3,'une actualisation incomplète ne détruit pas le journal');
});

test('Commission : rapprochements prudents et anciens imports partiels',async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext(`adminAuth=true;eventContext={slug:'x',name:'X',data:{}};sessions=[{type:'RACE',date:'2026-11-04T20:00:00Z',track:'x',results:[],events:[
    {type:'COLLISION_WITH_CAR',aid:'a',bid:'b',a:'<Alice>',b:'Bob',timestamp:100,WorldPosition:{X:0,Z:0}},
    {type:'COLLISION_WITH_CAR',aid:'b',bid:'a',a:'Bob',b:'<Alice>',timestamp:101,WorldPosition:{X:100,Z:0}},
    {type:'COLLISION_WITH_CAR',aid:'b',bid:'a',a:'Bob',b:'<Alice>',timestamp:null,WorldPosition:{X:0,Z:0}}
  ]}];commissionIncidentSession='';commissionIncidentPilot=''`,sandbox);
  const html=vm.runInContext('renderCommissionIncidents(rounds())',sandbox);
  assert.match(html,/Archive partielle/);assert.match(html,/&lt;Alice&gt;/);assert.doesNotMatch(html,/<Alice>/);
  assert.doesNotMatch(html,/Correspondance possible : #/);
  assert.match(html,/Heure indisponible/);
  vm.runInContext("commissionIncidentPilot='b'",sandbox);
  assert.match(vm.runInContext('renderCommissionIncidents(rounds())',sandbox),/3 signalement\(s\) affiché/);
});

test('Commission : filtrage par session et pilote, suggestions non destructives',async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const row=(a,b,t,x)=>({type:'COLLISION_WITH_CAR',aid:a,bid:b,a,b,timestamp:t,WorldPosition:{X:x,Z:0},speed:5});
  const group=[row('Alice','Bob',1793826722,0),row('Bob','Alice',1793826723,1),row('Bob','Alice',1793826724,2),row('Charlie','David',1793826750,1)];
  vm.runInContext(`adminAuth=true;eventContext={slug:'x',name:'X',data:{}};sessions=[{type:'RACE',date:'2026-11-04T20:00:00Z',track:'x',results:[],incidentEvents:${JSON.stringify(group)}},{type:'RACE',date:'2026-11-04T21:00:00Z',track:'y',results:[],incidentEvents:[{type:'COLLISION_WITH_ENV',aid:'c',a:'Charlie',timestamp:1793826723}]}];commissionIncidentSession='0:0';commissionIncidentPilot='Alice'`,sandbox);
  const html=vm.runInContext('renderCommissionIncidents(rounds())',sandbox);
  assert.match(html,/3 signalement\(s\) affiché\(s\) sur 4/);
  assert.match(html,/Correspondance possible : #2, #3/);
  assert.equal(vm.runInContext('sessions[0].incidentEvents.length',sandbox),4);
  vm.runInContext("commissionIncidentSession='0:1';commissionIncidentPilot=''",sandbox);
  const other=vm.runInContext('renderCommissionIncidents(rounds())',sandbox);
  assert.match(other,/1 signalement\(s\) affiché\(s\) sur 1/);assert.match(other,/Décor/);
  vm.runInContext('adminAuth=false',sandbox);
  assert.equal(vm.runInContext('renderCommissionIncidents(rounds())',sandbox),'');
});

test('Analyse après-course : tours ordonnés, secteurs et régularité sans toucher aux résultats', async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  const race={type:'RACE',date:'2026-11-04T21:00:00Z',track:'mexico',results:[
    {id:'a',name:'Alice',laps:5,time:500000,best:90000},{id:'b',name:'Bob',laps:2,time:200000,best:95000}
  ],laps:[
    {id:'a',time:91000,cuts:0,sectors:[30000,null,61000],timestamp:103},
    {id:'a',time:110000,cuts:0,sectors:[40000,40000,30000],timestamp:100},
    {id:'a',time:90000,cuts:0,sectors:[29000,31000,30000],timestamp:102},
    {id:'a',time:85000,cuts:1,sectors:[10000,30000,45000],timestamp:101},
    {id:'a',time:125000,cuts:0,sectors:[45000,45000,35000],timestamp:104},
    {id:'b',time:95000,cuts:0,timestamp:100}
  ]};
  vm.runInContext(`eventContext={slug:'test',name:'Test',kind:'open',data:{}};backendMulti=true;sessions=${JSON.stringify([race])};round=0;sessionIndex=0;eventtab='analyse';analysisDriverId='a';penMap={}`,sandbox);
  const before=vm.runInContext('JSON.stringify(sessions)',sandbox);
  const html=vm.runInContext('manche()',sandbox);
  assert.match(html,/Analyse après-course/);assert.match(html,/5 tour\(s\) enregistré\(s\) sur 5/);
  assert.match(html,/\+1\.000 s \(2 tours retenus\)/);assert.match(html,/S1 : 0:29\.000/);assert.doesNotMatch(html,/S1 : 0:10\.000/);
  assert.match(html,/S1 0:30\.000 · S2 — · S3 1:01\.000/);assert.match(html,/Coupé \(1\)/);
  assert.match(html,/Graphiques de positions et d’écarts non disponibles/);
  assert.equal(vm.runInContext('JSON.stringify(sessions)',sandbox),before);
  const bob=vm.runInContext("raceAnalysisDriver(sessions[0],sessions[0].results[1])",sandbox);
  assert.equal(bob.consistency,null);assert.equal(bob.complete,false);
  vm.runInContext("analysisDriverId='b'",sandbox);
  assert.match(vm.runInContext('manche()',sandbox),/Historique incomplet ou ordre non vérifiable/);
});

test('Analyse après-course : ordre ambigu et secteurs absents ne sont pas inventés', async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  const race={type:'RACE',date:'2026-11-04T21:00:00Z',track:'x',results:[{id:'a',name:'<Alice>',laps:3,time:300000}],laps:[
    {id:'a',time:90000,cuts:0,sectors:[30000,null,30000],timestamp:100},
    {id:'a',time:91000,cuts:0,sectors:[30000,31000,30000],timestamp:100},
    {id:'a',time:92000,cuts:0}
  ]};
  vm.runInContext(`sessions=${JSON.stringify([race])};analysisDriverId='a'`,sandbox);
  const before=vm.runInContext('JSON.stringify(sessions)',sandbox);
  const html=vm.runInContext('renderRaceAnalysis(sessions[0])',sandbox);
  assert.match(html,/Historique incomplet ou ordre non vérifiable/);assert.match(html,/Indisponible/);
  assert.match(html,/&lt;Alice&gt;/);assert.doesNotMatch(html,/<Alice>/);
  assert.match(html,/S1 0:30\.000 · S2 — · S3 0:30\.000/);
  assert.equal(vm.runInContext('JSON.stringify(sessions)',sandbox),before);
});

test('Import et sauvegarde : un secteur absent ne décale pas les suivants',async()=>{
  const {sandbox,calls}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  const raw={Type:'RACE',Date:'2026-11-04T20:00:00Z',TrackName:'x',Cars:[{CarId:0,Driver:{Guid:'a',Name:'Alice'}}],Result:[{CarId:0,TotalTime:90000,NumLaps:1,BestLap:90000}],Laps:[{CarId:0,LapTime:90000,Cuts:0,Timestamp:100,Sectors:[30000,0,30000]}]};
  vm.runInContext("sessions=[];currentSlug='test';eventContext={slug:'test',name:'Test',data:{}};adminAuth=true;adminToken='token'",sandbox);
  assert.equal(vm.runInContext(`importSessionJson(${JSON.stringify(JSON.stringify(raw))},'course.json',{silent:true})`,sandbox),true);
  assert.deepEqual(Array.from(vm.runInContext('sessions[0].laps[0].sectors',sandbox)),[30000,null,30000]);
  await vm.runInContext('saveRemote()',sandbox);
  const saved=calls.filter(c=>c.url==='/api/events/test/data'&&c.method==='POST').at(-1).body;
  assert.deepEqual(saved.sessions[0].laps[0].sectors,[30000,null,30000]);
});

test('Import automatique : aucun scan global ni sauvegarde pour un événement non lié', async () => {
  const {sandbox,getElementById,calls}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("currentSlug='open-sugo';ahConfig=null;adminToken='tok';",sandbox);
  const before=vm.runInContext('JSON.stringify({sessions,penMap})',sandbox);
  const start=calls.length;
  await vm.runInContext('ahImport()',sandbox);
  assert.match(getElementById('ah-result').innerHTML,/Import automatique indisponible/);
  assert.match(getElementById('ah-result').innerHTML,/fichiers JSON manuellement/);
  assert.deepEqual(calls.slice(start),[]);
  assert.equal(vm.runInContext('JSON.stringify({sessions,penMap})',sandbox),before);
  // La protection couvre également le mode historique et les liens incomplets.
  for(const setup of ["currentSlug='';ahConfig=null", "currentSlug='open-sugo';ahConfig={server:'https://example.org'}"]){
    vm.runInContext(setup,sandbox);
    const count=calls.length;
    await vm.runInContext('ahImport()',sandbox);
    assert.equal(calls.length,count);
  }
});

test('Liaison AH manuelle : confirmation, conservation des sessions et décisions, puis import lié', async () => {
  const champ={server:'https://fr2.assettohosting.com:50648',uuid:'11111111-1111-1111-1111-111111111111',name:'Open #5 Charade'};
  let remote={slug:'open-charade',name:'Open #5 Charade',kind:'open',points_config:{},data:{sessions:[{date:'2026-09-02',type:'RACE',track:'charade',results:[],laps:[],events:[]}],penMap:{'0:0:p':{timeAdd:5}},extra:'conservé'}};
  const {sandbox,getElementById,calls}=makeBrowser([remote],(url,opts)=>{
    if(url==='/api/events/open-charade')return response(remote);
    if(url==='/api/ah-championships')return response({items:[champ],errors:[]});
    if(url==='/api/events/open-charade/ah-link') {remote={...remote,data:{...remote.data,ahServer:champ.server,ahUuid:champ.uuid}};return response({status:'ok'});}
    if(url.startsWith('/api/ah-championship-sessions'))return response({championship:champ.name,items:[],events:1});
    return null;
  });
  await new Promise(r=>setImmediate(r));
  await vm.runInContext("loadEvent('open-charade')",sandbox);
  vm.runInContext("adminAuth=true;adminToken='tok';adminTab='import';page='admin';render()",sandbox);
  const before=JSON.stringify(remote.data);
  await vm.runInContext('ahLinkScan()',sandbox);
  assert.match(getElementById('ah-link-result').innerHTML,/Open #5 Charade/);
  getElementById('ah-link-choice').value='0';
  sandbox.confirm=()=>false;
  await vm.runInContext('ahLinkSave()',sandbox);
  assert.equal(JSON.stringify(remote.data),before);
  assert.equal(calls.filter(c=>c.url.endsWith('/ah-link')).length,0);
  sandbox.confirm=()=>true;
  await vm.runInContext('ahLinkSave()',sandbox);
  assert.equal(remote.data.sessions.length,1);
  assert.equal(remote.data.penMap['0:0:p'].timeAdd,5);
  assert.equal(remote.data.extra,'conservé');
  assert.equal(vm.runInContext('ahConfig.uuid',sandbox),champ.uuid);
  assert.equal(calls.filter(c=>c.url.startsWith('/api/ah-championship-sessions')).length,0,'la liaison ne lance aucun import');
  await vm.runInContext('ahImport()',sandbox);
  assert.ok(calls.some(c=>c.url.includes('/api/ah-championship-sessions?')&&c.url.includes(champ.uuid)));
  assert.match(getElementById('ah-result').innerHTML,/aucune session récupérable/);
  await vm.runInContext("loadEvent('open-charade')",sandbox);
  assert.equal(vm.runInContext('ahConfig.uuid',sandbox),champ.uuid,'la liaison persiste au rechargement');
});

test('Miniatures Lola manquantes : visuels du classement, alias Christophe et priorité aux images personnalisées', async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("eventContext={slug:ACTIVE_LOLA_SLUG,name:'Lola',data:{driverPhotos:{custom:'data:image/jpeg;base64,dGVzdA=='}}}",sandbox);
  for(const [name,file] of [['Kami_Kaze31','kami'],['Tx3Rony68z','rony'],['Pikoupok','pikoupok'],['thibjedi','thibjedi'],['[APR] Christophe','holden'],['Christophe [APR]','holden']]){
    sandbox.testName=name;
    assert.match(vm.runInContext("car(testName,'id')",sandbox),new RegExp('/assets/'+file+'\\.jpg'));
    assert.ok(fs.existsSync(path.join(root,'assets',file+'.jpg')));
  }
  sandbox.testName='Pikoupok';
  assert.equal(vm.runInContext('number(testName)',sandbox),'—','ne pas inventer de numéro');
  assert.match(vm.runInContext("car(testName,'custom')",sandbox),/data:image\/jpeg;base64/);
  vm.runInContext("eventContext={slug:'autre-event',name:'Autre',data:{}}",sandbox);
  assert.doesNotMatch(vm.runInContext("car(testName,'id')",sandbox),/pikoupok\.jpg/);
});

test('Événement clôturé : nombre de pilotes sans lien d’inscription et titre « Podium » sans « provisoire »',async()=>{
  const {sandbox}=makeBrowser();await new Promise(r=>setImmediate(r));
  const run=src=>vm.runInContext(src,sandbox);
  run("eventContext={slug:'test',name:'Test',kind:'archive',data:{eventInfo:{registrationUrl:'https://example.org/inscription'}}}; rounds=()=>[]; allDrivers=()=>[{id:'a'},{id:'b'}]");
  const homeEmpty=run('eventHome()');
  const card=()=>run('eventHome()').match(/<div class="ev-kpi gold">[\s\S]*?<\/div>/)[0];
  assert.match(card(),/Pilotes engagés<\/span><strong>2<\/strong>/);
  assert.doesNotMatch(card(),/ev-register|Inscriptions|<svg/);
  assert.doesNotMatch(homeEmpty,/Podium provisoire/i);
  assert.match(homeEmpty,/<h2[^>]*>Podium<\/h2>/);
  // Avec manches et résultats, l'événement archivé affiche « Podium » (sans « provisoire »), alors qu'un événement actif affiche « Podium provisoire »
  run("sessions=[{type:'RACE',date:'2026-08-19T21:00:00Z',track:'nurburgring1967',results:[{id:'p1',name:'Alexou33',team:'APR',laps:5,time:500000,best:98000}],laps:[]}]; rounds=()=>{const m=groupSessionsByDate(sessions);return m.map((g,i)=>({date:g.date,sessions:g.sessions,track:g.sessions[0].track,number:i+1}));}; allDrivers=()=>[{id:'p1',name:'Alexou33',team:'APR'}]");
  const archivedWithResults=run('eventHome()');
  assert.match(archivedWithResults,/<h2[^>]*>Podium<\/h2>/);
  assert.doesNotMatch(archivedWithResults,/Podium provisoire/i);
  run("eventContext.kind='championship'; rounds=()=>[]; allDrivers=()=>[]");
  assert.match(card(),/ev-register/);
  run("allDrivers=()=>[{id:'a'}]");assert.match(card(),/<strong>1<\/strong>[\s\S]*ev-register/);
});

test('Accueil événement : tableau des inscrits avec image de livrée (sans nom de voiture/livrée), sans changer les données ou le classement',async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const localImg='assets/mod-previews/'+'a'.repeat(64)+'.png';
  const html=vm.runInContext(`
    eventContext={slug:'test-table',name:'Cup',kind:'cup',data:{
      ahEntrantsServer:'fr2',
      ahEntrants:[
        {name:'Alice <img src=x>',team:'Équipe & Co',car:'alfa_romeo_giulietta_spider',skin:'188_kant-1'},
        {name:'Claire',team:'Scuderia',car:'alfa_romeo_giulietta_spider',skin:'local_skin'},
        {name:'Bob',team:'',car:'',skin:''}
      ],
      carSheets:[{id:'alfa_romeo_giulietta_spider',name:'Alfa Romeo Giulietta Spider Racer',liveries:[{id:'local_skin',image:'${localImg}',name:'Local'}]}]
    }};
    rounds=()=>[];allDrivers=()=>[];
    eventHome();
  `,sandbox);
  const panel=html.match(/<section class="panel ev-entrants"[\s\S]*?<\/section>/)[0];
  assert.match(panel,/3 engagés/);
  assert.match(panel,/<table aria-label="Pilotes engagés">/);
  assert.match(panel,/<th scope="col">Pilote<\/th>/);
  assert.match(panel,/<th scope="col">Équipe<\/th>/);
  assert.match(panel,/<th scope="col">Livrée<\/th>/);
  assert.doesNotMatch(panel,/Voiture \/ livrée/);
  assert.match(panel,/<th scope="row">Alice &lt;img src=x&gt;<\/th>/);
  assert.match(panel,/Équipe &amp; Co/);
  assert.match(panel,/src="\/api\/ah-skin-preview\?server=fr2&amp;model=alfa_romeo_giulietta_spider&amp;skin=188_kant-1"/);
  assert.match(panel,new RegExp('src="/'+localImg+'"'));
  assert.doesNotMatch(panel,/Alfa Romeo Giulietta Spider Racer/);
  assert.doesNotMatch(panel,/188 kant 1/);
  assert.equal((panel.match(/Non renseignée/g)||[]).length,1);
  assert.match(panel,/>Aperçu indisponible<\/span><\/td>/);
  assert.doesNotMatch(panel,/<img src=x>/);
  assert.match(panel,/tabindex="0" role="region"/);
  assert.match(panel,/distincte des résultats et du classement/);
  assert.equal(vm.runInContext('eventContext.data.ahEntrants[0].car',sandbox),'alfa_romeo_giulietta_spider');
});

test('Accueil événement : « Pilotes engagés » montre la photo dédiée du pilote comme les classements, sinon la livrée importée, sinon l’aperçu AssettoHosting',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  const localImg='assets/mod-previews/'+'b'.repeat(64)+'.jpg';
  const html=vm.runInContext(`
    eventContext={slug:'ent-photos',name:'Cup',kind:'cup',data:{
      ahEntrantsServer:'fr2',
      ahEntrants:[{name:'Alice',team:'A',car:'alfa',skin:'gara'},{name:'Bob',team:'B',car:'alfa',skin:'gara'},{name:'Chloé',team:'C',car:'alfa',skin:'other'},{name:'Double',team:'D',car:'alfa',skin:'gara'}],
      carSheets:[{id:'alfa',liveries:[{id:'gara',image:${JSON.stringify(localImg)},name:'Gara'}]}],
      driverPhotos:{alice:'data:image/png;base64,QUJD',double:'data:image/png;base64,QUJD'},
      driverNationalities:{alice:'FR'}
    }};
    allDrivers=()=>[{id:'alice',name:'Alice',team:'A'},{id:'bob',name:'Bob',team:'B'},{id:'d1',name:'Double',team:'D'},{id:'d2',name:'Double',team:'D'}];
    rounds=()=>[];eventHome();`,sandbox);
  const panel=html.match(/<section class="panel ev-entrants"[\s\S]*?<\/section>/)[0];
  const row=name=>{const m=panel.match(new RegExp('<th scope="row">(?:<img[^>]*>)?'+name+'<\\/(?:th|tr)>[\\s\\S]*?<\\/tr>'));assert.ok(m,'ligne '+name);return m[0];};
  // Alice : photo dédiée (même visuel que la colonne Voiture des classements), avant la livrée importée et l'aperçu AH.
  // Drapeau du pilote devant son nom (annuaire/saisie de l'événement), rien pour un pilote sans nationalité.
  assert.match(row('Alice'),/<th scope="row"><img class="driver-flag" src="\/assets\/flags\/fr\.svg" alt="Drapeau : France" title="France" loading="lazy">Alice<\/th>/);
  assert.match(row('Bob'),/<th scope="row">Bob<\/th>/);
  assert.match(row('Alice'),/<img class="ev-entrant-skin" src="data:image\/png;base64,QUJD" alt="Livrée de Alice"/);
  assert.match(vm.runInContext("car('Alice','alice')",sandbox),/src="data:image\/png;base64,QUJD"/);
  // Bob (sans photo) : livrée importée de la fiche voiture ; Chloé : aperçu AssettoHosting ; « Double » (nom ambigu dans les résultats) : pas de photo.
  assert.match(row('Bob'),new RegExp('<img class="ev-entrant-skin" src="/'+localImg+'" alt="Livrée de Bob"'));
  assert.match(row('Chloé'),/<img class="ev-entrant-skin" src="\/api\/ah-skin-preview\?server=fr2&amp;model=alfa&amp;skin=other" alt="Livrée de Chloé"/);
  assert.match(row('Double'),new RegExp('<img class="ev-entrant-skin" src="/'+localImg+'" alt="Livrée de Double"'));
  assert.doesNotMatch(panel,/background:#fff|border:1px solid/);
  const index=indexSource;
  assert.match(index,/\.ev-entrant-skin\{[^}]*mix-blend-mode:multiply\}/,'livrée sans cadre blanc, fond fondu comme les classements');
});

test('Accueil événement : repli propre sans image de livrée disponible, aucun tableau si liste vide',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  const html=vm.runInContext("eventContext={slug:'fallback',name:'Cup',kind:'cup',data:{ahEntrants:[{name:'Bob',car:'alfa_romeo_giulietta_spider'}]}};rounds=()=>[];allDrivers=()=>[];eventHome()",sandbox);
  assert.match(html,/Aperçu indisponible/);
  assert.doesNotMatch(html,/alfa_romeo_giulietta_spider/);
  assert.doesNotMatch(html,/Alfa romeo giulietta spider/);
  assert.doesNotMatch(vm.runInContext('eventContext.data.ahEntrants=[];eventHome()',sandbox),/id="ev-entrants-title"/);
});

test('Sélecteur d’événements PC : archives classées par date réelle et séparateur d’année affiché une seule fois par année',async()=>{
  const {sandbox,getElementById}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext(`
    backendMulti=true;
    events=[
      {slug:'champ-actif',name:'Championnat Actif',kind:'championship',updated_at:'2026-11-20T10:00:00Z'},
      {slug:'arch-2025-mai',name:'Archive Mai 2025',kind:'archive',updated_at:'2026-11-25T12:00:00Z',event_date:'2025-05-10'},
      {slug:'arch-2026-mars',name:'Archive Mars 2026 (modifiée récemment)',kind:'archive',updated_at:'2026-11-25T11:00:00Z',event_date:'2026-03-18'},
      {slug:'arch-2026-oct',name:'Archive Octobre 2026',kind:'archive',updated_at:'2026-10-15T10:00:00Z',event_date:'2026-10-14'},
      {slug:'arch-2025-nov',name:'Archive Nov 2025',kind:'archive',updated_at:'2025-11-20T10:00:00Z',event_date:'2025-11-19'},
      {slug:'arch-2026-juin',name:'Archive Juin 2026',kind:'archive',updated_at:'2026-11-24T10:00:00Z',data:{sessions:[{date:'2026-06-21T20:00:00Z'}]}},
      {slug:'arch-2027-fev',name:'Archive Fév 2027',kind:'archive',updated_at:'2027-02-15T10:00:00Z',event_date:'2027-02-14'}
    ];
    renderEventSwitcher();
  `,sandbox);
  const swHtml=getElementById('event-switcher').innerHTML;
  const archiveGroup=swHtml.match(/<optgroup label="Archives">([\s\S]*?)<\/optgroup>/)[1];
  const entries=[...archiveGroup.matchAll(/<option value="([^"]*)"([^>]*)>([^<]*)<\/option>/g)].map(m=>({val:m[1],attrs:m[2],text:m[3]}));
  assert.deepEqual(entries.map(e=>e.val||e.text),[
    '── 2027 ──','arch-2027-fev',
    '── 2026 ──','arch-2026-oct','arch-2026-juin','arch-2026-mars',
    '── 2025 ──','arch-2025-nov','arch-2025-mai'
  ]);
  assert.ok(entries.filter(e=>!e.val).every(e=>/\bdisabled\b/.test(e.attrs)),'les lignes d’année ne sont pas sélectionnables');
});

test('Briefing : drapeaux Unicode lisibles sur Windows, sans remplacer IT dans le texte ni exposer du HTML',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  const html=vm.runInContext("renderEventRichText('Monza 🇮🇹\\nSpa 🇧🇪 et IT. <img src=x> [France 🇫🇷](https://example.com) 🇿🇿')",sandbox);
  assert.match(html,/<img class="event-country-flag" src="\/assets\/flags\/it\.svg" alt="Drapeau : Italie">/);
  assert.match(html,/\/assets\/flags\/be\.svg/);
  // Le lien devient une pastille avec icône, mais le libellé garde ses drapeaux.
  assert.match(html,/<a class="ev-link-pill" href="https:\/\/example\.com"[^>]*>[\s\S]{0,600}?France <img class="event-country-flag" src="\/assets\/flags\/fr\.svg"/);
  assert.match(html,/ et IT\./);
  assert.match(html,/🇿🇿/,'un code non pris en charge reste du texte');
  assert.match(html,/&lt;img src=x&gt;/);
  assert.doesNotMatch(html,/<img src=x>/);
  for(const code of vm.runInContext('[...eventFlagCodes]',sandbox))assert.ok(fs.existsSync(path.join(root,'assets/flags',code.toLowerCase()+'.svg')),code);
});

test('Analyse après-course : graphique SVG tour par tour tracé uniquement quand tous les pilotes ont un historique complet',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  const completeRace={
    type:'RACE',date:'2026-11-10T21:00:00Z',track:'spa',
    results:[
      {id:'a',name:'Alice',laps:3,time:272000,best:90000},
      {id:'b',name:'Bob',laps:3,time:274000,best:90500}
    ],
    laps:[
      {id:'a',time:92000,cuts:0,timestamp:100},{id:'b',time:91000,cuts:0,timestamp:99},
      {id:'a',time:90000,cuts:0,timestamp:200},{id:'b',time:92000,cuts:0,timestamp:201},
      {id:'a',time:90000,cuts:0,timestamp:300},{id:'b',time:91000,cuts:0,timestamp:302}
    ]
  };
  vm.runInContext(`eventContext={slug:'test',name:'Test',kind:'open',data:{}};backendMulti=true;sessions=${JSON.stringify([completeRace])};round=0;sessionIndex=0;eventtab='analyse';analysisDriverId='a';penMap={}`,sandbox);
  const html=vm.runInContext('manche()',sandbox);
  assert.match(html,/Évolution des positions tour par tour/);
  assert.match(html,/aria-label="Graphique d’évolution des positions tour par tour"/);
  assert.match(html,/aria-label="Chronos tour par tour du pilote sélectionné"/);
  assert.match(html,/Leader/);
});

test('Fiches Discord PNG (Manche complète, Classement et Global) : vrai logo /assets/logo.png et résultat complet au-delà de 10 pilotes',async()=>{
  let loadedLogoSrc=null;
  const loadedSrcs=[];
  let drawnLogo=false;
  let drawnSkin=false;
  const skinDraws=[];
  const flagDraws=[];
  const texts=[];
  let downloadedName=null;
  let canvasHeight=0;
  class FakeImage{
    constructor(){this.naturalWidth=36;this.naturalHeight=36;this._src='';}
    set src(v){this._src=v;loadedSrcs.push(v);if(v==='/assets/logo.png')loadedLogoSrc=v;setImmediate(()=>this.onload&&this.onload());}
    get src(){return this._src;}
  }
  // Les SVG de drapeaux sont relus depuis le disque (texte) : le générateur fixe width/height puis charge une data URL.
  const flagSvg=name=>fs.readFileSync(path.join(root,'assets','flags',name+'.svg'),'utf8');
  // Nationalités (annuaire global servi au démarrage) : Pilote 1 français, Pilote 2 belge, les autres sans saisie.
  const {sandbox}=makeBrowser([],(url,opts={})=>{
    const m=/^\/assets\/flags\/([a-z]{2})\.svg$/.exec(url);
    if(m)return {ok:true,status:200,text:async()=>flagSvg(m[1])};
    if(url==='/api/global-drivers'&&(!opts.method||opts.method==='GET'))return response({drivers:{p1:{nationality:'fr'},p2:{nationality:'be'}}});
    return null;
  },{Image:FakeImage});
  sandbox.document.createElement=tag=>{
    if(tag==='canvas'){
      const c={
        width:0,height:0,
        getContext(){
          return {
            fillStyle:'',strokeStyle:'',lineWidth:1,font:'',textAlign:'left',
            fillRect(){},strokeRect(){},fillText(text,x){texts.push({text:String(text),x});},
            save(){},restore(){},beginPath(){},rect(){},clip(){},
            drawImage(img,...rest){if(img&&img.src==='/assets/logo.png')drawnLogo=true;if(img&&typeof img.src==='string'&&img.src.startsWith('data:image/png;base64,SKIN')){drawnSkin=true;skinDraws.push({dx:rest[0],dy:rest[1],dw:rest[2],dh:rest[3]});}if(img&&typeof img.src==='string'&&img.src.startsWith('data:image/svg+xml'))flagDraws.push({dx:rest[0],dy:rest[1],dw:rest[2],dh:rest[3],svg:decodeURIComponent(img.src.split(',').slice(1).join(','))});}
          };
        },
        toDataURL(){canvasHeight=c.height;return 'data:image/png;base64,AAAA';}
      };
      return c;
    }
    if(tag==='a'){
      return {href:'',download:'',click(){downloadedName=this.download;}};
    }
    return {style:{}};
  };
  await new Promise(resolve=>setImmediate(resolve));

  // 14 pilotes pour vérifier que le Top 10 est bien remplacé par le résultat complet (14 lignes)
  const results=Array.from({length:14},(_,i)=>({
    id:'p'+(i+1),name:'Pilote '+(i+1),team:i%2===0?'Team Or':'Team Argent',
    laps:i===13?9:10,time:900000+i*1500,best:i===1?88900:89500+i*100
  }));
  const race1={type:'RACE',date:'2026-11-05T21:00:00Z',track:'monza',results,laps:[]};
  const race2={type:'RACE',date:'2026-11-12T21:00:00Z',track:'spa',results,laps:[]};
  const race3={type:'RACE',date:'2026-11-19T21:00:00Z',track:'imola',results,laps:[]};
  const race4={type:'RACE',date:'2026-11-26T21:00:00Z',track:'mugello',results,laps:[]};
  const race5={type:'RACE',date:'2026-12-03T21:00:00Z',track:'silverstone',results,laps:[]};
  const fiveRaces=[race1,race2,race3,race4,race5];
  vm.runInContext(`currentSlug='open-monza';eventContext={slug:'open-monza',name:'Open Monza',kind:'championship',data:{sessions:${JSON.stringify(fiveRaces)},penMap:{}}};events=[{slug:'open-monza',name:'Open Monza',kind:'championship',__loaded:true,data:eventContext.data}];backendMulti=true;sessions=${JSON.stringify(fiveRaces)};round=0;sessionIndex=0;eventtab='resultats';penMap={}`,sandbox);

  // 1) Manche : bouton et résultat complet (14 pilotes) + vrai logo GDSP dessiné
  const mancheHtml=vm.runInContext('manche()',sandbox);
  assert.match(mancheHtml,/downloadSessionPodiumCard\(\)/);
  assert.match(mancheHtml,/Fiche Résultat complet \(Discord PNG\)/);
  const sessionCard=JSON.parse(vm.runInContext('JSON.stringify(buildSessionPodiumCardData())',sandbox));
  assert.equal(sessionCard.eventTitle,'Open Monza');
  assert.equal(sessionCard.rows.length,14);
  assert.equal(sessionCard.rows[0].gap,'Vainqueur');
  assert.equal(sessionCard.rows[1].gap,'+1.500 s');
  assert.equal(sessionCard.rows[13].gap,'+1 t');
  assert.deepEqual(sessionCard.bestLap,{name:'Pilote 2',time:'1:28.900'});
  assert.equal(sessionCard.filename,'open-monza-m1-c1.png');
  // Nationalités (annuaire global) : drapeau local + nom du pays pour les pilotes renseignés seulement.
  assert.equal(sessionCard.rows[0].flagSrc,'/assets/flags/fr.svg');assert.equal(sessionCard.rows[0].country,'France');
  assert.equal(sessionCard.rows[1].flagSrc,'/assets/flags/be.svg');assert.equal(sessionCard.rows[1].country,'Belgique');
  assert.equal(sessionCard.rows[2].flagSrc,'');assert.equal(sessionCard.rows[2].country,'');
  await vm.runInContext('downloadSessionPodiumCard()',sandbox);
  assert.equal(loadedLogoSrc,'/assets/logo.png');
  assert.equal(drawnLogo,true);
  assert.equal(downloadedName,'open-monza-m1-c1.png');
  assert.ok(canvasHeight>675,'La hauteur du canvas s’adapte aux 14 pilotes');
  // Drapeaux : SVG relu, dimensions explicites ajoutées (canvas Safari), data URL chargée, dessinée au podium et dans le tableau.
  const flagSrcs=loadedSrcs.filter(src=>src.startsWith('data:image/svg+xml'));
  assert.equal(flagSrcs.length,2,'un SVG par nationalité (fr, be)');assert.ok(flagSrcs.every(src=>decodeURIComponent(src).includes('width="36" height="36"')),'dimensions explicites injectées');
  assert.equal(flagDraws.length,4,'podium (P1, P2) + tableau (2 lignes)');assert.ok(flagDraws.every(f=>f.dw===f.dh&&f.dw>0));
  assert.deepEqual(flagDraws.filter(f=>f.dx===126).map(f=>f.dw),[26,26],'podium : drapeaux 26×26 avant le nom');
  assert.deepEqual(flagDraws.filter(f=>f.dx===594).map(f=>f.dw),[22,22],'tableau : drapeaux 22×22 avant le nom');
  assert.match(flagDraws[0].svg,/<svg[^>]*viewBox="0 0 36 36"[^>]*width="36" height="36">/);
  // Noms décalés d'une colonne (alignement), pays ajouté à la ligne d'équipe du podium.
  assert.ok(texts.some(t=>t.text==='Pilote 1'&&t.x===158),'podium : nom après le drapeau');assert.ok(texts.some(t=>t.text==='France · Team Or'&&t.x===158),'podium : pays · équipe');
  assert.ok(texts.some(t=>t.text==='Pilote 3'&&t.x===622),'tableau : colonne drapeau réservée, noms alignés (pilote sans drapeau compris)');
  assert.ok(texts.filter(t=>t.text==='Pilote 1'&&t.x===126).length===0,'aucun nom sous le drapeau');

  // 2) Classement (pilotes et équipes) : la colonne « Leader / écart au
  // leader » est remplacée par la miniature du skin (skinColumn).
  vm.runInContext("ranktab='pilotes'",sandbox);
  const rankHtml=vm.runInContext('ranking()',sandbox);
  assert.match(rankHtml,/downloadRankingDiscordCard\(\)/);
  const rankCard=JSON.parse(vm.runInContext('JSON.stringify(buildRankingDiscordCardData())',sandbox));
  assert.equal(rankCard.rows.length,14);
  assert.equal(rankCard.filename,'open-monza-classement-pilotes.png');
  assert.equal(rankCard.skinColumn,true);
  assert.ok(rankCard.rows.every(row=>!('meta' in row)&&'skinSrc' in row),'Aucune colonne Leader dans les lignes du classement');
  assert.ok(!JSON.stringify(rankCard.rows).includes('Leader'),'Plus aucune mention Leader dans le PNG classement');
  assert.equal(sessionCard.skinColumn,undefined,'La fiche manche garde sa colonne écart');
  vm.runInContext("ranktab='equipes'",sandbox);
  const teamCard=JSON.parse(vm.runInContext('JSON.stringify(buildRankingDiscordCardData())',sandbox));
  assert.equal(teamCard.rows.length,2);
  assert.equal(teamCard.filename,'open-monza-classement-equipes.png');
  assert.equal(teamCard.skinColumn,true);
  assert.ok(teamCard.rows.every(row=>row.skinSrc===''),'Équipes : encadré à initiales, pas de skin unique');
  // Miniatures admin des pilotes : elles doivent alimenter skinSrc puis
  // être chargées et dessinées par le générateur PNG.
  const photos=Object.fromEntries(Array.from({length:14},(_,i)=>['p'+(i+1),'data:image/png;base64,SKIN'+String.fromCharCode(65+i)+'AAA']));
  vm.runInContext(`ranktab='pilotes';eventContext.data.driverPhotos=${JSON.stringify(photos)}`,sandbox);
  const rankCardSkin=JSON.parse(vm.runInContext('JSON.stringify(buildRankingDiscordCardData())',sandbox));
  assert.equal(rankCardSkin.rows.find(row=>row.name==='Pilote 1').flagSrc,'/assets/flags/fr.svg','classement : drapeau par identifiant de l’annuaire');
  assert.equal(rankCardSkin.rows.find(row=>row.name==='Pilote 1').skinSrc,'data:image/png;base64,SKINAAAA');
  assert.ok(rankCardSkin.rows.every(row=>row.skinSrc.startsWith('data:image/png;base64,SKIN')),'Chaque pilote a sa miniature');
  await vm.runInContext('downloadRankingDiscordCard()',sandbox);
  assert.ok(loadedSrcs.includes('data:image/png;base64,SKINAAAA'),'La miniature du skin est chargée pour le PNG');
  assert.equal(drawnSkin,true,'La miniature du skin est dessinée dans le PNG classement');
  // Podium : grande vignette « contain » (encadré 150×80, image contenue,
  // voiture entière), jamais un recadrage « cover » qui tronquerait nez et queue.
  // Tableau : petits bandeaux « cover » (100×22 pour 14 lignes, image débordante recadrée).
  // Image de test carrée 36×36 : « contain » dans 150×80 → 74×74 centré (x=344+38) ;
  // « cover » dans 100×28 (lignes de 40 px) → 100×100 recadré (x=1002). Ancien podium : 36×36 seulement.
  const containDraws=skinDraws.filter(s=>s.dx===382);
  const coverDraws=skinDraws.filter(s=>s.dx===1002);
  assert.equal(containDraws.length,3,'Podium : 3 grandes vignettes (contain)');
  assert.ok(containDraws.every(s=>s.dw===74&&s.dh===74),'Podium : image contenue dans 150×80 (74×74 pour un carré, 2× l’ancienne vignette)');
  assert.deepEqual(containDraws.map(s=>s.dy),[204,316,428],'Podium : vignettes centrées verticalement dans chaque carte');
  assert.equal(coverDraws.length,14,'Tableau : 14 bandeaux cover');
  assert.ok(coverDraws.every(s=>s.dw===100&&s.dh===100),'Tableau : image 100×100 recadrée en bandeau 100×22');
  assert.deepEqual(coverDraws.map(s=>s.dy).slice(0,2),[170,210],'Tableau : bandeaux centrés dans chaque ligne (40 px, encadré 100×28)');
  assert.equal(downloadedName,'open-monza-classement-pilotes.png');

  // 3) Global
  const globalHtml=vm.runInContext('globalRankingSync()',sandbox);
  assert.match(globalHtml,/downloadGlobalDiscordCard\(\)/);
  const globalCard=JSON.parse(vm.runInContext('JSON.stringify(buildGlobalDiscordCardData())',sandbox));
  assert.equal(globalCard.rows.length,14);
  assert.ok(globalCard.rows.some(row=>row.flagSrc==='/assets/flags/be.svg'&&row.country==='Belgique'),'global : drapeau de l’annuaire inter-événements');
  assert.ok(teamCard.rows.every(row=>row.flagSrc===undefined&&row.country===undefined),'équipes : pas de drapeau');
  assert.match(globalCard.filename,/^gdsp-global-\d{4}-\d{2}-\d{2}\.png$/);
});

test('Fiches Discord PNG : drapeau SVG — repli chargement direct si le texte est illisible, null si image indisponible',async()=>{
  class FakeImage{constructor(){this._src='';}set src(v){this._src=v;setImmediate(()=>{if(v.includes('FAIL'))this.onerror&&this.onerror();else this.onload&&this.onload();});}get src(){return this._src;}}
  // fetch sans text() (réponse inattendue) → chargement direct du SVG du dossier flags.
  const {sandbox}=makeBrowser([],null,{Image:FakeImage});
  await new Promise(r=>setImmediate(r));
  const direct=await vm.runInContext("loadDiscordFlagImage('/assets/flags/it.svg')",sandbox);
  assert.equal(direct&&direct.src,'/assets/flags/it.svg');
  // Image en échec → null (la carte se dessine sans drapeau, jamais bloquée).
  assert.equal(await vm.runInContext("loadDiscordFlagImage('/assets/flags/FAIL.svg')",sandbox),null);
  assert.equal(await vm.runInContext("loadDiscordFlagImage('')",sandbox),null);
  const noImage=makeBrowser();await new Promise(r=>setImmediate(r));
  noImage.sandbox.Image=undefined;
  assert.equal(await vm.runInContext("loadDiscordFlagImage('/assets/flags/it.svg')",noImage.sandbox),null);
  // Aucune nationalité : aucune image de drapeau chargée.
  vm.runInContext("globalDriverRegistry={}",sandbox);
  const map=await vm.runInContext("loadDiscordFlagImages([{flagSrc:''},{name:'x'}])",sandbox);
  assert.equal(map.size,0);
  assert.equal(vm.runInContext("discordFlagSrc('inconnu')",sandbox),'');
});

test('Mise en page (Administration → Outils du paddock) : vignettes des fiches PNG et grille Pilotes réglables, aperçus, enregistrement serveur',async()=>{
  const photos=Object.fromEntries(['alice','bob'].map(id=>[id,'data:image/png;base64,SKIN'+id.toUpperCase()]));
  const custom={slug:'layout-cup',name:'Coupe Mise en page',kind:'cup',updated_at:'2026-11-20T12:00:00Z',points_config:{pointsScale:[10,8,6]},data:{
    sessions:[{type:'RACE',date:'2026-11-01T21:00:00Z',track:'spa',results:[{id:'alice',name:'Alice',team:'A',grid:1,laps:12,best:89000,time:1200000},{id:'bob',name:'Bob',team:'B',grid:2,laps:12,best:90000,time:1210000}],laps:[],events:[]}],
    penMap:{},driverPhotos:photos
  }};
  let server={};
  class FakeImage{constructor(){this.naturalWidth=36;this.naturalHeight=36;this._src='';}set src(v){this._src=v;setImmediate(()=>this.onload&&this.onload());}get src(){return this._src;}}
  const skinDraws=[],boxFills=[];let lastCtx=null;
  const {sandbox,getElementById,calls}=makeBrowser([custom],(url,opts={})=>{
    if(url==='/api/events/layout-cup'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(custom)));
    if(url==='/api/layout-settings'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(server)));
    if(url==='/api/layout-settings'&&opts.method==='PUT'){server=JSON.parse(opts.body);return response({ok:true,...server});}
    return null;
  },{Image:FakeImage});
  sandbox.document.createElement=tag=>{
    if(tag==='canvas')return {width:0,height:0,getContext(){return lastCtx={fillStyle:'',strokeStyle:'',lineWidth:1,font:'',textAlign:'left',globalCompositeOperation:'source-over',fillRect(...r){if(this.fillStyle==='#e9e1cf')boxFills.push(r);},strokeRect(){},fillText(){},save(){},restore(){},beginPath(){},rect(){},clip(){},drawImage(img,...rest){if(img&&typeof img.src==='string'&&img.src.startsWith('data:image/png;base64,SKIN'))skinDraws.push({dx:rest[0],dy:rest[1],dw:rest[2],dh:rest[3],op:this.globalCompositeOperation});}};},toDataURL(){return 'data:image/png;base64,AAAA';}};
    if(tag==='a')return {href:'',download:'',click(){}};
    return {style:{}};
  };
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  const run=src=>vm.runInContext(src,sandbox);
  await run("switchEvent('layout-cup')");
  // Valeurs par défaut tant que le serveur n'a rien enregistré.
  assert.equal(run('layoutSettings.png.podiumThumbW'),150);assert.equal(run('layoutSettings.pilots.columns'),5);
  const rootVars={};sandbox.document.documentElement={style:{setProperty:(k,v)=>{rootVars[k]=String(v);}}};
  run("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='layout';page='admin';render()");
  let html=getElementById('app').innerHTML;
  assert.match(html,/<h2>Mise en page par défaut<\/h2>/);assert.match(html,/Fiches Discord PNG/);assert.match(html,/Grille Pilotes du site/);assert.match(html,/Événements → Création &amp; modification d'événement → Mise en page des vignettes/);
  assert.match(html,/id="lay-podium-w"[^>]*value="150"/);assert.match(html,/id="lay-podium-h"[^>]*value="80"/);assert.match(html,/id="lay-table-w"[^>]*value="100"/);
  assert.match(html,/id="lay-pilots-cols"[^>]*value="5"/);assert.match(html,/id="lay-pilots-ratio"[^>]*value="2\.4"/);assert.match(html,/id="lay-pilots-pad"[^>]*value="14"/);
  assert.match(html,/id="lay-pilots-preview" style="--pilot-cols:5;--pilot-ratio:2\.4;--pilot-pad:14px"/);
  assert.match(html,/<div class="pilot-grid" id="drivers">[\s\S]*Alice/,'aperçu de la grille avec les vignettes de l’événement');
  // Vignettes du site (fiche pilote, classements, pilotes engagés) : champs + aperçu aux dimensions choisies ; variables CSS posées sur <html>.
  assert.match(html,/Vignettes du site \(hors grille Pilotes\)/);
  assert.equal(run('LAYOUT_RULES.site.rankingThumbW.max'),500);
  assert.match(html,/id="lay-site-sheet-w"[^>]*value="500"/);assert.match(html,/id="lay-site-rank-w" min="60" max="500" step="1" value="140"/);assert.match(html,/id="lay-site-entrants-w"[^>]*value="128"/);
  assert.match(html,/id="lay-site-preview" style="--car-thumb-w:140px;--car-thumb-h:38px;--drv-car-max-w:500px;--drv-car-max-h:175px;--entrant-skin-w:128px;--entrant-skin-h:72px"/);
  assert.equal((html.match(/<img class="(?:driver-car|car-thumb|ev-entrant-skin)"/g)||[]).length,3,'aperçu : une vignette par emplacement');
  assert.deepEqual(rootVars,{'--pilot-cols':'5','--pilot-ratio':'2.4','--pilot-pad':'14px','--drv-car-max-w':'500px','--drv-car-max-h':'175px','--car-thumb-w':'140px','--car-thumb-h':'38px','--entrant-skin-w':'128px','--entrant-skin-h':'72px'});
  getElementById('lay-site-rank-w').value='100';const sitePrev=getElementById('lay-site-preview');sitePrev.style.setProperty=(k,v)=>{sitePrev.style[k]=String(v);};run("applySiteLayoutPreview('lay-')");
  assert.equal(sitePrev.style['--car-thumb-w'],'100px');assert.equal(sitePrev.style['--car-thumb-h'],'27px','hauteur au ratio actuel 140×38');
  assert.equal(rootVars['--car-thumb-w'],'140px','l’aperçu ne touche pas au site tant que rien n’est enregistré');
  // Aperçu PNG : valeurs des champs (non enregistrées) appliquées à la fiche, sans téléchargement.
  getElementById('lay-podium-w').value='200';getElementById('lay-podium-h').value='90';getElementById('lay-table-w').value='120';
  await run('previewDiscordCardPng()');
  assert.equal(getElementById('lay-png-preview').src,'data:image/png;base64,AAAA');assert.equal(getElementById('lay-png-preview').hidden,false);
  assert.match(getElementById('lay-png-status').textContent,/Aperçu à jour \(non enregistré\)/);
  assert.ok(calls.every(c=>c.method!=='PUT'),'l’aperçu n’enregistre rien');
  // Vignettes fondues dans le fond de la fiche (mode « multiply », comme les vignettes du site) : plus de rectangle blanc
  // ni de cadre autour des skins ; le mode de fusion est rétabli après chaque vignette.
  assert.ok(skinDraws.length>=4&&skinDraws.every(d=>d.op==='multiply'),'chaque vignette est dessinée en « multiply »');
  assert.equal(boxFills.length,0,'aucun encadré beige derrière une vignette présente');
  assert.equal(lastCtx.globalCompositeOperation,'source-over');
  // Podium : vignette 200×90 collée au bord droit (x=294), image « contain » centrée ; tableau : bandeaux 120 px (x=982).
  const contain=skinDraws.filter(d=>d.dx===352);
  assert.equal(contain.length,2,'podium : 2 vignettes (Alice, Bob)');assert.ok(contain.every(d=>d.dw===84&&d.dh===84),'podium : image centrée dans 200×90 (x=294)');
  const cover=skinDraws.filter(d=>d.dx===982);
  assert.equal(cover.length,2,'tableau : 2 bandeaux');assert.ok(cover.every(d=>d.dw===120),'tableau : bandeaux 120 px, bord droit inchangé');
  // Aperçu grille : les variables suivent le champ, sans réenregistrer.
  getElementById('lay-pilots-cols').value='4';const prevEl=getElementById('lay-pilots-preview');prevEl.style.setProperty=(k,v)=>{prevEl.style[k]=String(v);};run('applyPilotPreview()');
  assert.equal(prevEl.style['--pilot-cols'],'4');
  // Enregistrement : champs bornés envoyés au serveur ; champ hors bornes (40 colonnes) ignoré (valeur actuelle conservée).
  getElementById('lay-pilots-cols').value='40';getElementById('lay-pilots-ratio').value='1.8';getElementById('lay-pilots-pad').value='';
  await run('saveLayoutSettingsAdmin()');
  const put=calls.findLast(c=>c.url==='/api/layout-settings'&&c.method==='PUT');
  assert.deepEqual(put.body,{png:{podiumThumbW:200,podiumThumbH:90,tableThumbW:120},pilots:{columns:5,ratio:1.8,padding:14},site:{sheetCarW:500,rankingThumbW:100,entrantsThumbW:128}});
  assert.deepEqual(server.png,{podiumThumbW:200,podiumThumbH:90,tableThumbW:120});
  assert.equal(run('layoutSettings.png.podiumThumbW'),200);assert.equal(run('layoutSettings.pilots.ratio'),1.8);
  assert.equal(rootVars['--car-thumb-w'],'100px','variable CSS du site mise à jour après enregistrement');assert.equal(rootVars['--car-thumb-h'],'27px');
  assert.match(getElementById('lay-status').textContent,/enregistrée et appliquée/);
  html=getElementById('app').innerHTML;assert.match(html,/id="lay-podium-w"[^>]*value="200"/);assert.match(html,/id="lay-pilots-preview" style="--pilot-cols:5;--pilot-ratio:1\.8;--pilot-pad:14px"/);
  // La fiche générée utilise désormais les réglages enregistrés.
  skinDraws.length=0;
  await run('downloadRankingDiscordCard()');
  assert.ok(skinDraws.some(d=>d.dx===352&&d.dw===84),'fiche : vignette du podium aux nouvelles dimensions');
  // Réinitialisation : champs par défaut, aperçu recalculé, rien d'enregistré.
  run("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='layout';page='admin';render()");
  run('resetLayoutSettingsAdmin()');
  assert.equal(getElementById('lay-podium-w').value,'150');assert.equal(getElementById('lay-pilots-ratio').value,'2.4');assert.equal(getElementById('lay-pilots-preview').style['--pilot-cols'],'5');
  assert.equal(getElementById('lay-site-rank-w').value,'140');
  assert.match(getElementById('lay-status').textContent,/à enregistrer/);
  // Échec serveur : message explicite, réglages précédents conservés.
  getElementById('lay-podium-w').value='180';
  const failing=makeBrowser([custom],(url,opts={})=>{
    if(url==='/api/events/layout-cup'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(custom)));
    if(url==='/api/layout-settings'&&opts.method==='PUT')return response({error:'Sauvegarde impossible.'},500);
    return null;
  });
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  const frun=src=>vm.runInContext(src,failing.sandbox);
  await frun("switchEvent('layout-cup')");await frun("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='layout';page='admin';render()");
  failing.getElementById('lay-podium-w').value='180';
  await frun('saveLayoutSettingsAdmin()');
  assert.match(failing.getElementById('lay-status').textContent,/Non enregistré : Mise en page non enregistrée/);
  assert.equal(frun('layoutSettings.png.podiumThumbW'),150);assert.match(failing.getElementById('app').innerHTML,/Relire le serveur/);
  // Réglages serveur chargés au démarrage (valeurs hors bornes ignorées) ; CSS de la grille piloté par variables.
  const booted=makeBrowser([],(url,opts={})=>url==='/api/layout-settings'&&(!opts.method||opts.method==='GET')?response({png:{podiumThumbW:'180'},pilots:{columns:4,ratio:99}}):null);
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(layoutSettings)',booted.sandbox)),{png:{podiumThumbW:180,podiumThumbH:80,tableThumbW:100},pilots:{columns:4,ratio:2.4,padding:14},site:{sheetCarW:500,rankingThumbW:140,entrantsThumbW:128}});
  // Hors bornes : défaut (site.rankingThumbW 9999 → 140).
  const booted2=makeBrowser([],(url,opts={})=>url==='/api/layout-settings'&&(!opts.method||opts.method==='GET')?response({site:{rankingThumbW:500,entrantsThumbW:9999}}):null);
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(layoutSettings.site)',booted2.sandbox)),{sheetCarW:500,rankingThumbW:500,entrantsThumbW:128},'miniature des classements acceptée jusqu’à 500 px');
  const css=fs.readFileSync(path.join(root,'assets/pilot-grid.css'),'utf8'),index=indexSource;
  assert.match(css,/repeat\(var\(--pilot-cols,5\),minmax\(0,1fr\)\)/);assert.match(css,/aspect-ratio:var\(--pilot-ratio,2\.4\)/);assert.match(css,/padding:var\(--pilot-pad,14px\)/);
  assert.match(index,/pilot-grid\.css\?v=2/);
  // Les trois vignettes du site sont pilotées par les variables CSS posées sur <html> (valeurs actuelles en repli).
  assert.match(index,/\.car-thumb\{width:var\(--car-thumb-w,140px\);height:var\(--car-thumb-h,38px\);object-fit:contain;mix-blend-mode:multiply\}/);
  assert.match(index,/\.drv-car-stage \.driver-car\{max-width:var\(--drv-car-max-w,500px\);max-height:var\(--drv-car-max-h,175px\)/);
  assert.match(index,/\.ev-entrant-skin\{display:block;width:var\(--entrant-skin-w,128px\);height:var\(--entrant-skin-h,72px\);object-fit:contain;mix-blend-mode:multiply\}/);
});

test('Mise en page par événement : Création & modification d’événement → Mise en page des vignettes, enregistrée avec l’événement (prime sur les valeurs par défaut)',async()=>{
  const photos=Object.fromEntries(['alice','bob'].map(id=>[id,'data:image/png;base64,SKIN'+id.toUpperCase()]));
  const custom={slug:'layout-cup',name:'Coupe Mise en page',kind:'cup',updated_at:'2026-11-20T12:00:00Z',points_config:{pointsScale:[10,8,6]},data:{
    sessions:[{type:'RACE',date:'2026-11-01T21:00:00Z',track:'spa',results:[{id:'alice',name:'Alice',team:'A',grid:1,laps:12,best:89000,time:1200000},{id:'bob',name:'Bob',team:'B',grid:2,laps:12,best:90000,time:1210000}],laps:[],events:[]}],
    penMap:{},driverPhotos:photos
  }};
  // Valeurs par défaut du serveur (tous événements) : tableau 90 px. L'événement posera ses propres réglages.
  const serverLayout={png:{tableThumbW:90}};
  class FakeImage{constructor(){this.naturalWidth=36;this.naturalHeight=36;this._src='';}set src(v){this._src=v;setImmediate(()=>this.onload&&this.onload());}get src(){return this._src;}}
  const skinDraws=[];
  const {sandbox,getElementById,calls}=makeBrowser([custom],(url,opts={})=>{
    if(url==='/api/events/layout-cup'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(custom)));
    if(url==='/api/events/layout-cup/data'&&opts.method==='POST'){custom.data=JSON.parse(opts.body);return response({ok:true});}
    if(url==='/api/layout-settings'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(serverLayout)));
    return null;
  },{Image:FakeImage});
  sandbox.document.createElement=tag=>{
    if(tag==='canvas')return {width:0,height:0,getContext(){return {fillStyle:'',strokeStyle:'',lineWidth:1,font:'',textAlign:'left',fillRect(){},strokeRect(){},fillText(){},save(){},restore(){},beginPath(){},rect(){},clip(){},drawImage(img,...rest){if(img&&typeof img.src==='string'&&img.src.startsWith('data:image/png;base64,SKIN'))skinDraws.push({dx:rest[0],dy:rest[1],dw:rest[2],dh:rest[3]});}};},toDataURL(){return 'data:image/png;base64,AAAA';}};
    if(tag==='a')return {href:'',download:'',click(){}};
    return {style:{}};
  };
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  const run=src=>vm.runInContext(src,sandbox);
  const rootVars={};sandbox.document.documentElement={style:{setProperty:(k,v)=>{rootVars[k]=String(v);}}};
  await run("switchEvent('layout-cup')");
  // Sans réglage propre : valeurs par défaut du serveur (tableau 90) + défauts intégrés ailleurs.
  assert.deepEqual(JSON.parse(run('JSON.stringify(effectiveLayout())')),{png:{podiumThumbW:150,podiumThumbH:80,tableThumbW:90},pilots:{columns:5,ratio:2.4,padding:14},site:{sheetCarW:500,rankingThumbW:140,entrantsThumbW:128}});
  assert.equal(rootVars['--car-thumb-w'],'140px','site : vignette des classements aux valeurs par défaut');
  run("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';eventsSubTab='editor';page='admin';render()");
  let html=getElementById('app').innerHTML;
  assert.match(html,/Mise en page des vignettes · cet événement/);assert.match(html,/enregistrés <b>avec cet événement<\/b>/);
  assert.match(html,/<span class="tag ">Valeurs par défaut<\/span>/);
  assert.match(html,/id="evlay-podium-w"[^>]*value="150"/);assert.match(html,/id="evlay-table-w"[^>]*value="90"/,'champ pré-rempli avec la valeur par défaut du serveur');assert.match(html,/id="evlay-pilots-cols"[^>]*value="5"/);
  assert.match(html,/id="evlay-pilots-preview" style="--pilot-cols:5;--pilot-ratio:2\.4;--pilot-pad:14px"/);assert.match(html,/<div class="pilot-grid" id="drivers">[\s\S]*Alice/);
  assert.match(html,/Vignettes du site \(hors grille Pilotes\)/);assert.match(html,/id="evlay-site-sheet-w"[^>]*value="500"/);assert.match(html,/id="evlay-site-rank-w"[^>]*value="140"/);assert.match(html,/id="evlay-site-entrants-w"[^>]*value="128"/);
  assert.match(html,/id="evlay-site-preview" style="--car-thumb-w:140px;--car-thumb-h:38px;--drv-car-max-w:500px;--drv-car-max-h:175px;--entrant-skin-w:128px;--entrant-skin-h:72px"/);
  assert.match(html,/onclick="resetEventLayoutForm\(\)" disabled/,'pas de réglage propre : retour désactivé');
  // Aperçu PNG avec les champs (non enregistrés) : podium 180×80 collé au bord droit (x=314).
  getElementById('evlay-podium-w').value='180';getElementById('evlay-pilots-cols').value='4';getElementById('evlay-site-rank-w').value='100';getElementById('evlay-site-sheet-w').value='600';
  const sitePrev=getElementById('evlay-site-preview');sitePrev.style.setProperty=(k,v)=>{sitePrev.style[k]=String(v);};run("applySiteLayoutPreview('evlay-')");
  assert.equal(sitePrev.style['--car-thumb-w'],'100px');assert.equal(sitePrev.style['--drv-car-max-w'],'600px');assert.equal(sitePrev.style['--drv-car-max-h'],'210px');
  assert.equal(rootVars['--car-thumb-w'],'140px','rien d’appliqué au site avant enregistrement');
  await run('previewEventDiscordCardPng()');
  assert.equal(getElementById('evlay-png-preview').src,'data:image/png;base64,AAAA');assert.match(getElementById('evlay-png-status').textContent,/Aperçu à jour \(non enregistré\)/);
  assert.ok(skinDraws.some(d=>d.dx===367&&d.dw===74),'aperçu : vignette du podium 180 px (image centrée)');
  const prevEl=getElementById('evlay-pilots-preview');prevEl.style.setProperty=(k,v)=>{prevEl.style[k]=String(v);};run('applyEventPilotPreview()');
  assert.equal(prevEl.style['--pilot-cols'],'4');
  // Enregistrement : stocké dans data.layout de l'événement (POST /data), jamais dans les réglages globaux.
  await run('saveEventLayoutForm()');
  const post=calls.findLast(c=>c.url==='/api/events/layout-cup/data'&&c.method==='POST');
  assert.deepEqual(post.body.layout,{png:{podiumThumbW:180,podiumThumbH:80,tableThumbW:90},pilots:{columns:4,ratio:2.4,padding:14},site:{sheetCarW:600,rankingThumbW:100,entrantsThumbW:128}});
  assert.ok(calls.every(c=>c.url!=='/api/layout-settings'||c.method==='GET'),'les valeurs par défaut globales ne sont pas modifiées');
  assert.equal(run('effectiveLayout().png.podiumThumbW'),180);assert.equal(run('effectiveLayout().pilots.columns'),4);
  assert.equal(rootVars['--car-thumb-w'],'100px','site : vignette des classements de cet événement');assert.equal(rootVars['--car-thumb-h'],'27px');assert.equal(rootVars['--drv-car-max-w'],'600px');
  assert.match(getElementById('event-poster-status').textContent,/Mise en page enregistrée pour cet événement/);
  html=getElementById('app').innerHTML;
  assert.match(html,/<span class="tag live">Réglages propres à cet événement<\/span>/);assert.match(html,/id="evlay-podium-w"[^>]*value="180"/);assert.match(html,/id="evlay-pilots-cols"[^>]*value="4"/);
  assert.match(html,/id="evlay-site-preview" style="--car-thumb-w:100px;--car-thumb-h:27px;--drv-car-max-w:600px;--drv-car-max-h:210px;--entrant-skin-w:128px;--entrant-skin-h:72px"/,'aperçu du site aux réglages enregistrés de l’événement');
  // La fiche générée pour cet événement utilise ses réglages ; un autre événement garde les valeurs par défaut.
  skinDraws.length=0;await run('downloadRankingDiscordCard()');
  assert.ok(skinDraws.some(d=>d.dx===367&&d.dw===74),'fiche : podium 180 px');
  assert.ok(skinDraws.filter(d=>d.dy>=160&&d.dw===90).length===2,'fiche : miniatures du tableau à 90 px (valeur par défaut conservée)');
  vm.runInContext("eventContext={slug:'autre',name:'Autre',kind:'open',data:{}}",sandbox);
  assert.equal(run('effectiveLayout().png.podiumThumbW'),150,'autre événement sans réglage : valeurs par défaut');
  run('refreshEventLayout()');assert.equal(rootVars['--car-thumb-w'],'140px','autre événement : vignettes du site aux valeurs par défaut');
  await run("switchEvent('layout-cup')");
  // Retour aux valeurs par défaut : data.layout retiré de l'événement.
  run("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';eventsSubTab='editor';page='admin';render()");
  await run('resetEventLayoutForm()');
  assert.ok(!('layout' in custom.data),'réglage propre retiré');assert.equal(run('effectiveLayout().png.podiumThumbW'),150);assert.equal(run('effectiveLayout().png.tableThumbW'),90);
  assert.equal(rootVars['--car-thumb-w'],'140px','site : retour aux valeurs par défaut');assert.equal(rootVars['--entrant-skin-w'],'128px');
  html=getElementById('app').innerHTML;assert.match(html,/<span class="tag ">Valeurs par défaut<\/span>/);
  // Échec serveur : message explicite, réglages courants conservés.
  getElementById('evlay-podium-w').value='170';
  sandbox.__failLayout=true;
  const failing=makeBrowser([custom],(url,opts={})=>{
    if(url==='/api/events/layout-cup'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(custom)));
    if(url==='/api/events/layout-cup/data'&&opts.method==='POST')return response({error:'ko'},500);
    return null;
  });
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  const frun=src=>vm.runInContext(src,failing.sandbox);
  await frun("switchEvent('layout-cup')");await frun("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';eventsSubTab='editor';page='admin';render()");
  failing.getElementById('evlay-podium-w').value='170';
  await frun('saveEventLayoutForm()');
  assert.match(failing.getElementById('evlay-status').textContent,/Non enregistré :/);
  assert.equal(frun('effectiveLayout().png.podiumThumbW'),150);
});

test('Historique du navigateur : chaque onglet, fiche et page est une entrée ; Retour / Avant retrouvent la vue exacte',async()=>{
  const listeners={},entries=[];let index=-1,sandboxRef=null;
  const hist={
    get state(){return index>=0?entries[index].state:null;},
    pushState(state,_,url){entries.splice(index+1);entries.push({state,url:url||null});index++;if(url&&sandboxRef.location)sandboxRef.location.pathname=url;},
    replaceState(state,_,url){if(index<0){entries.push({state,url:url||null});index=0;}else entries[index]={state,url:url||entries[index].url};if(url&&sandboxRef.location)sandboxRef.location.pathname=url;},
    back(){if(index<=0)return Promise.resolve();index--;const e=entries[index];if(e.url&&sandboxRef.location)sandboxRef.location.pathname=e.url;return listeners.popstate();},
    forward(){if(index>=entries.length-1)return Promise.resolve();index++;const e=entries[index];if(e.url&&sandboxRef.location)sandboxRef.location.pathname=e.url;return listeners.popstate();}
  };
  const slug=fixture.event.slug,start='/evenements/'+slug;
  const other={slug:'history-other',name:'Autre événement',kind:'open',updated_at:'2026-11-20T12:00:00Z',points_config:{pointsScale:[10,8,6]},data:{sessions:[],penMap:{},ahEntrants:[]}};
  const browser=makeBrowser([other],(url,opts={})=>url==='/api/events/history-other'&&(!opts.method||opts.method==='GET')?response(JSON.parse(JSON.stringify(other))):null,{
    location:{pathname:start,search:'',hash:'',href:'https://gdsp.example'+start,origin:'https://gdsp.example'},
    history:hist,
    addEventListener(type,fn){listeners[type]=fn;}
  });
  sandboxRef=browser.sandbox;
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  const run=src=>vm.runInContext(src,browser.sandbox);
  assert.equal(typeof listeners.popstate,'function','gestionnaire popstate installé');
  // Chargement direct : l'état de la page (accueil de l'événement) reprend l'entrée initiale, sans doublon.
  assert.equal(entries.length,1);assert.equal(entries[0].state.page,'event');assert.equal(entries[0].state.slug,slug);
  // Onglets, sous-onglets et fiches : une entrée chacun ; même onglet recliqué : rien.
  run("setEventSubTab('classement')");assert.equal(entries.length,2);assert.equal(entries[1].state.page,'classement');assert.equal(entries[1].url,start);
  run("ranktab='equipes';render()");assert.equal(entries.length,3);assert.equal(entries[2].state.ranktab,'equipes');
  run("setEventSubTab('circuit')");assert.equal(entries.length,4);assert.equal(entries[3].state.page,'circuit');assert.equal(entries[3].url,start+'/circuit');assert.equal(browser.sandbox.location.pathname,start+'/circuit');
  run("setEventSubTab('circuit')");run("render()");assert.equal(entries.length,4,'ni re-clic ni rafraîchissement ne créent une entrée');
  // Retour : Classements puis son sous-onglet Équipes, puis l'accueil de l'événement ; Avant remonte.
  await hist.back();assert.equal(entries.length,4,'Retour n’ajoute jamais d’entrée');assert.equal(run('page'),'classement');assert.equal(run('ranktab'),'equipes');assert.equal(browser.sandbox.location.pathname,start);
  await hist.back();assert.equal(run('page'),'classement');assert.equal(run('ranktab'),'pilotes');
  await hist.back();assert.equal(run('page'),'event');
  await hist.forward();assert.equal(run('page'),'classement');assert.equal(run('ranktab'),'pilotes');
  await hist.forward();assert.equal(run('ranktab'),'equipes');
  // Hub puis retour : URL '/' pour l'accueil, retour sur l'événement et son onglet.
  // (Avant s'est arrêté au sous-onglet Équipes : l'entrée « Circuit » qui suivait est remplacée, comme dans un navigateur.)
  await run("go('accueil')");assert.equal(entries.length,4);assert.equal(entries[3].state.page,'hub');assert.equal(entries[3].url,'/');assert.equal(browser.sandbox.location.pathname,'/');
  await run("go('accueil')");assert.equal(entries.length,4,'Accueil déjà affiché : pas de doublon');
  await hist.back();assert.equal(run('page'),'classement');assert.equal(run('ranktab'),'equipes');assert.equal(browser.sandbox.location.pathname,start);
  // Changement d'événement puis Retour : revient à l'événement et à l'onglet précédents.
  await run("switchEvent('history-other')");assert.equal(entries.length,4);assert.equal(entries[3].state.slug,'history-other');assert.equal(entries[3].state.page,'event');assert.equal(browser.sandbox.location.pathname,'/evenements/history-other');
  await run("switchEvent('history-other')");assert.equal(entries.length,4,'même événement re-sélectionné : pas de doublon');
  await hist.back();assert.equal(run('eventContext.slug'),slug);assert.equal(run('page'),'classement');assert.equal(run('ranktab'),'equipes');assert.equal(browser.sandbox.location.pathname,start);
  // Administration : chaque espace est une entrée, Retour revient à la page publique précédente.
  run("adminAuth=true;adminToken='tok';adminUser='Admin';go('admin')".replace("go('admin')","page='admin';adminTab='events';eventsSubTab='editor';render()"));
  assert.equal(entries.length,4);assert.equal(entries[3].state.page,'admin');assert.equal(entries[3].state.adminTab,'events');assert.equal(entries[3].state.eventsSubTab,'editor');
  run("adminTabs('layout')");assert.equal(entries.length,5);assert.equal(entries[4].state.adminTab,'layout');
  await hist.back();assert.equal(run('adminTab'),'events');assert.equal(run('eventsSubTab'),'editor');
  await hist.back();assert.equal(run('page'),'classement');assert.equal(run('ranktab'),'equipes');
  // Ancienne entrée sans état (ou lien direct) : repli sur l'URL, sans ajout d'entrée.
  entries[index]={state:null,url:start+'/circuit'};browser.sandbox.location.pathname=start+'/circuit';await listeners.popstate();
  assert.equal(run('page'),'circuit');assert.equal(run('eventContext.slug'),slug);assert.equal(entries.length,5);
  entries[index]={state:null,url:start+'/galerie'};browser.sandbox.location.pathname=start+'/galerie';await listeners.popstate();
  assert.equal(run('page'),'galerie');assert.equal(run('eventContext.slug'),slug);assert.equal(entries.length,5,'le retour sur la galerie ne crée pas d’entrée');
});

test('Administration : pont consultatif cleanliness.lua, sauvegarde complète 1 clic et message 429 anti brute-force',async()=>{
  const {sandbox,getElementById}=makeBrowser([],(url)=>{
    if(url.startsWith('/api/admin/login')){
      return {ok:false,status:429,headers:{get:h=>h.toLowerCase()==='retry-after'?'600':null},async json(){return {error:'Trop de tentatives.'};}};
    }
    if(url.startsWith('/api/admin/cleanliness-advisory')){
      return response({advisoryOnly:true,total:1,drivers:[{driver:'PiloteB',aggressorCount:1,victimCount:0,sharedCount:0,totalContacts:1}],items:[{receivedAt:'2026-11-20T20:01:00Z',status:'fault',review:true,severity:'heavy',aggressor:'PiloteC',victim:'PiloteA',reasonLabel:'dépasseur présumé fautif',relSpeedKmh:46},{receivedAt:'2026-11-20T20:00:00Z',status:'fault',aggressor:'PiloteB',victim:'PiloteA',reasonLabel:'Choc arrière',relSpeedKmh:28.4,track:'spa',serverName:'GDSP #1'}]});
    }
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  const alerts=[];
  sandbox.alert=msg=>alerts.push(msg);
  getElementById('adminuser').value='staff';
  getElementById('adminpass').value='wrong';
  await vm.runInContext('adminLogin()',sandbox);
  assert.match(alerts[0]||'',/10 min/);
  assert.match(getElementById('admin-login-status').textContent,/600 s/);

  vm.runInContext("adminAuth=true;adminToken=true;adminUser='staff';adminTab='adjust';",sandbox);
  await vm.runInContext('loadCleanlinessAdvisory()',sandbox);
  const adjustHtml=vm.runInContext('admin()',sandbox);
  assert.match(adjustHtml,/Pont consultatif <code>cleanliness\.lua<\/code> → Commission/);
  assert.match(adjustHtml,/Strictement consultatif/);
  assert.match(adjustHtml,/PiloteB/);

  assert.match(adjustHtml,/À vérifier : PiloteC présumé fautif \/ PiloteA/);
  assert.match(adjustHtml,/<b>Lourd<\/b><br>46\.0 km\/h/);

  vm.runInContext("adminTab='fullbackup';",sandbox);
  const backupHtml=vm.runInContext('admin()',sandbox);
  assert.match(backupHtml,/Archive JSON complète du portail \(1 clic\)/);
  assert.match(backupHtml,/downloadFullPortalBackup\(\)/);
});

test('Actualiser événement AH : scanne GDSP #1 et GDSP #2, filtre par serveur et actualise depuis GDSP #2',async()=>{
  const srv1='https://fr2.assettohosting.com:50648';
  const srv2='https://fr5.assettohosting.com:50145';
  const uuid1='11111111-1111-1111-1111-111111111111';
  const uuid2='22222222-2222-2222-2222-222222222222';
  let remote={slug:'open-r32',name:'Open #7 GDSP - Nissan R32 Sugo Sportsland',kind:'open',updated_at:'2026-11-30T10:00:00Z',points_config:{},data:{sessions:[],penMap:{},eventInfo:{}}};
  const listed=[
    {server:srv1,uuid:uuid1,name:'Champ GDSP #1',progress:50},
    {server:srv2,uuid:uuid2,name:'Open #7 R32 Sugo',progress:0}
  ];
  const summary2={server:srv2,uuid:uuid2,name:'Open #7 R32 Sugo',briefing:'Briefing depuis GDSP #2',car:'ks_nissan_skyline_r32',formatText:'Course : 45 min',registrationUrl:srv2+'/championship/'+uuid2,entrantsAvailable:true,entrants:[{name:'Pilote R32',team:'JECS',car:'ks_nissan_skyline_r32',skin:'calsonic'}],rounds:[{name:'Manche 1',date:'',track:'nurburgring1967',layout:'sudschleife',format:'Course : 45 min'}],points:null,note:''};
  const {sandbox,getElementById}=makeBrowser([remote],(url,opts)=>{
    if(url.startsWith('/api/ah-championships?'))return response({items:listed,errors:[]});
    if(url.startsWith('/api/admin/ah-championship-preview?')){
      assert.match(url,/fr5\.assettohosting\.com%3A50145/);
      return response(summary2);
    }
    if(url==='/api/admin/circuits/import-local'&&opts.method==='POST'){
      const body=JSON.parse(opts.body);
      assert.equal(body.trackId,'nurburgring1967');
      assert.equal(body.layoutId,'sudschleife');
      return response({round:{id:'local:undated:nurburgring1967/sudschleife',name:'Nürburgring 1967 Sudschleife',trackId:'nurburgring1967',layoutId:'sudschleife',localTrackId:'nurburgring1967',localLayoutId:'sudschleife',country:'Allemagne',lengthStr:'7,747 km',technicalUnavailable:false}});
    }
    if(url==='/api/events/open-r32'&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(remote)));
    if(url==='/api/events/open-r32'&&opts.method==='PUT'){
      const body=JSON.parse(opts.body);
      remote={...remote,data:body.data,updated_at:'2026-11-30T10:05:00Z'};
      return response({event:remote});
    }
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("loadEvent('open-r32')",sandbox);
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';page='admin';render()",sandbox);
  await vm.runInContext('scanCurrentEventAH()',sandbox);
  const syncBox=getElementById('ah-current-sync');
  assert.match(syncBox.innerHTML,/GDSP #1 &amp; GDSP #2/);
  assert.match(syncBox.innerHTML,/\[GDSP #1\] Champ GDSP #1/);
  assert.match(syncBox.innerHTML,/\[GDSP #2\] Open #7 R32 Sugo/);

  // Filtrer uniquement GDSP #2
  vm.runInContext(`changeCurrentEventAHServer(${JSON.stringify(srv2)})`,sandbox);
  assert.doesNotMatch(syncBox.innerHTML,/\[GDSP #1\] Champ GDSP #1/);
  assert.match(syncBox.innerHTML,/\[GDSP #2\] Open #7 R32 Sugo/);

  // Choisir l'événement de GDSP #2 (index 1 dans state.items) et appliquer (y compris le circuit d'une manche sans date !)
  getElementById('ah-current-choice').value='1';
  await vm.runInContext('previewCurrentEventAH()',sandbox);
  assert.match(getElementById('ah-current-preview').innerHTML,/Briefing depuis GDSP #2/);
  assert.match(getElementById('ah-current-preview').innerHTML,/Circuit\(s\) \/ tracé\(s\)/);
  assert.match(getElementById('ah-current-preview').innerHTML,/nurburgring1967 \/ sudschleife/);
  getElementById('ah-sync-link').checked=true;
  getElementById('ah-sync-briefing').checked=true;
  getElementById('ah-sync-circuit').checked=true;
  getElementById('ah-sync-entrants').checked=true;
  await vm.runInContext('applyCurrentEventAH()',sandbox);
  assert.equal(remote.data.ahServer,srv2);
  assert.equal(remote.data.ahUuid,uuid2);
  assert.equal(remote.data.ahEntrantsServer,srv2);
  assert.equal(remote.data.eventInfo.briefing,'Briefing depuis GDSP #2');
  assert.equal(remote.data.modSelection.track.trackId,'nurburgring1967');
  assert.equal(remote.data.modSelection.track.layoutId,'sudschleife');
  assert.equal(remote.data.circuitRounds[0].name,'Nürburgring 1967 Sudschleife');
});

test('Commission sur les pages événement : absente sur Open et Fiesta, absente de l’accueil sur Archive et bouton Décisions uniquement', async () => {
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setTimeout(resolve,0));
  await new Promise(resolve=>setImmediate(resolve));

  // 1) Championnat actif : Commission présente dans les sous-onglets ET sur l'accueil événement
  vm.runInContext("eventContext={slug:'champ-1',name:'Champ Actif',kind:'championship',data:{}};currentSlug='champ-1';penMap={};page='event'",sandbox);
  const champShell=vm.runInContext('renderEventShell()',sandbox);
  const champHome=vm.runInContext('eventHome()',sandbox);
  assert.match(champShell,/href="\/commission\?event=champ-1"/);
  assert.match(champShell,/Suivi &amp; Réclamations/);
  assert.match(champHome,/Commission de course/);

  // 2) Open et Fiesta : aucun bouton Commission ni dans les sous-onglets, ni sur l'accueil
  for(const kind of ['open','fiesta','trackday']){
    vm.runInContext(`eventContext={slug:'ev-${kind}',name:'Ev ${kind}',kind:${JSON.stringify(kind)},data:{}};currentSlug='ev-${kind}';penMap={};page='event'`,sandbox);
    const shell=vm.runInContext('renderEventShell()',sandbox);
    const homeHtml=vm.runInContext('eventHome()',sandbox);
    assert.doesNotMatch(shell,/\/commission/);
    assert.doesNotMatch(homeHtml,/Commission de course/);
  }

  // 3) Championnat avec option noCommission cochée : aucun bouton Commission
  vm.runInContext("eventContext={slug:'champ-nocomm',name:'Champ Sans Comm',kind:'championship',data:{eventInfo:{noCommission:true}}};currentSlug='champ-nocomm';penMap={};page='event'",sandbox);
  assert.doesNotMatch(vm.runInContext('renderEventShell()',sandbox),/\/commission/);
  assert.doesNotMatch(vm.runInContext('eventHome()',sandbox),/Commission de course/);

  // 4) Événement archivé / clôturé : PAS de Commission sur l'accueil événement, et le bouton sous-onglet pointe vers view=decisions
  vm.runInContext("eventContext={slug:'arch-2025',name:'Saison 2025',kind:'archive',data:{}};currentSlug='arch-2025';penMap={'0:0:drv1':{timeAdd:10,warning:true}};page='event'",sandbox);
  const archHome=vm.runInContext('eventHome()',sandbox);
  const archShell=vm.runInContext('renderEventShell()',sandbox);
  assert.doesNotMatch(archHome,/Commission de course/);
  assert.doesNotMatch(archHome,/\/commission/);
  assert.match(archShell,/href="\/commission\?event=arch-2025&amp;view=decisions"/);
  assert.match(archShell,/1 décision/);
});


test('Onglet Replay des événements : une vidéo MP4 par course, lecture intégrée, et envoi MP4 depuis l’administration', async () => {
  const videos={files:[
    {name:'champ-1-m1-course-1.mp4',slug:'champ-1',round:1,course:1,size:52428800,modified:'2026-12-01T20:00:00.000Z',url:'/api/videos/champ-1-m1-course-1.mp4'},
    {name:'champ-1-m2-course-2.mp4',slug:'champ-1',round:2,course:2,size:104857600,modified:'2026-12-01T20:00:00.000Z',url:'/api/videos/champ-1-m2-course-2.mp4'},
    {name:'autre-m1-course-1.mp4',slug:'autre',round:1,course:1,size:1,modified:'2026-12-01T20:00:00.000Z',url:'/api/videos/autre-m1-course-1.mp4'}
  ]};
  const {sandbox}=makeBrowser([],(url)=>{
    if(url==='/api/videos')return response(videos);
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  await new Promise(resolve=>setImmediate(resolve));
  // Deux manches importées, deux courses chacune (qualification + course 1 + course 2).
  vm.runInContext(`
    sessions=[
      {type:'QUALIFY',date:'2026-11-05T20:00:00+02:00',track:'monza',results:[],laps:[]},
      {type:'RACE',date:'2026-11-05T21:00:00+02:00',track:'monza',results:[],laps:[]},
      {type:'RACE',date:'2026-11-05T22:30:00+02:00',track:'monza',results:[],laps:[]},
      {type:'RACE',date:'2026-11-19T21:00:00+02:00',track:'spa',results:[],laps:[]},
      {type:'RACE',date:'2026-11-19T22:30:00+02:00',track:'spa',results:[],laps:[]}
    ];
    eventContext={slug:'champ-1',name:'Champ Vidéos',kind:'championship',data:{}};currentSlug='champ-1';penMap={};eventVideosCache=null;eventVideosPending=null;page='event'
  `,sandbox);
  await vm.runInContext('loadEventVideos()',sandbox);
  assert.equal(vm.runInContext('eventVideoCount()',sandbox),2,'Seules les vidéos de l’événement courant comptent');

  // Sous-onglet Replay avec le nombre de vidéos, et lien direct /evenements/<slug>/replay
  const shell=vm.runInContext("page='replay';renderEventShell()",sandbox);
  assert.match(shell,/setEventSubTab\('replay'\)/);
  assert.match(shell,/Replay <span class="ev-subtab-badge"><img class="gdsp-icon " src="\/assets\/icons\/play\.svg"/);
  assert.match(shell,/<img class="gdsp-icon " src="\/assets\/icons\/play\.svg"[^>]*> 2<\/span>/);
  assert.equal(vm.runInContext("eventSubTabUrl('replay')",sandbox),'/evenements/champ-1/replay');
  assert.equal(vm.runInContext("isEventPage('replay')",sandbox),true);

  // Onglet : un lecteur par vidéo présente, un encadré « à venir » par course sans vidéo, jamais l'autre événement
  const tab=vm.runInContext("page='replay';eventReplayTab()",sandbox);
  assert.equal((tab.match(/<video /g)||[]).length,2);
  assert.match(tab,/<video controls preload="metadata" playsinline src="\/api\/videos\/champ-1-m1-course-1\.mp4"/);
  assert.match(tab,/<video controls preload="metadata" playsinline src="\/api\/videos\/champ-1-m2-course-2\.mp4"/);
  assert.equal((tab.match(/Vidéo à venir/g)||[]).length,2);
  assert.doesNotMatch(tab,/autre-m1-course-1/);
  assert.match(tab,/>50 Mo</);
  assert.match(tab,/>100 Mo</);
  assert.match(tab,/\/api\/replays\/champ-1-m2-course-1\.acreplay/,'Le replay Assetto Corsa reste proposé à côté de la vidéo');

  // Accueil : bouton ▶ uniquement pour les courses qui ont une vidéo
  const home=vm.runInContext("page='event';eventHome()",sandbox);
  assert.equal((home.match(/>▶ Course \d+<\/a>/g)||[]).length,2);
  assert.match(home,/href="\/evenements\/champ-1\/replay"[^>]*>▶ Course 1<\/a>/);

  // Administration : section d'envoi MP4, une ligne par course (2 manches × 2 courses) + ligne libre
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';eventsSubTab='editor';page='admin'",sandbox);
  const adminHtml=vm.runInContext('renderEventsAdmin()',sandbox);
  assert.match(adminHtml,/Vidéos des courses \(MP4\)/);
  assert.equal((adminHtml.match(/triggerEventVideoUpload\(\d,\d\)/g)||[]).length,4);
  assert.match(adminHtml,/triggerEventVideoUpload\(2,2\)/);
  assert.match(adminHtml,/triggerFreeEventVideoUpload\(\)/);
  assert.match(adminHtml,/<input type="file" id="event-video-input" accept="video\/mp4,\.mp4"/);
  assert.match(adminHtml,/go\('replay'\)/);
});

test('Accueil PC : pas de bandeau live au-dessus du héros, cartes En cours / À venir par catégorie et section En cours', async () => {
  // Trois situations : manche passée + manche à venir → en cours ; première manche à venir → à venir ;
  // dernière manche passée depuis plus de 30 jours → terminé (section « Terminés »).
  const past = d => ({ date: d + 'T20:00:00Z', track: 'spa', type: 'RACE', results: [], laps: [] });
  const extraEvents = [
    { slug: 'live-1', name: 'Champ En Cours', kind: 'championship', points_config: {}, updated_at: '2026-11-20T10:00:00Z',
      data: { sessions: [past('2026-11-04'), past('2026-12-02')], customCalendar: { '2027-01-14': {}, '2027-01-21': {} } } },
    { slug: 'next-1', name: 'Cup À Venir', kind: 'cup', points_config: {}, updated_at: '2026-11-01T10:00:00Z',
      data: { sessions: [], customCalendar: { '2027-02-04': {} } } },
    { slug: 'done-1', name: 'Endurance Terminée', kind: 'endurance', points_config: {}, updated_at: '2026-09-01T10:00:00Z',
      data: { sessions: [past('2026-08-05'), past('2026-08-12')] } },
    { slug: 'live-2', name: 'Fiesta En Cours', kind: 'fiesta', points_config: {}, updated_at: '2026-12-10T10:00:00Z',
      data: { sessions: [past('2026-12-09')] } }
  ];
  // Annuaire global chargé au démarrage : le compteur Pilotes est affiché dès l'ouverture (b).
  const registry = { a: { nationality: 'FR' }, b: { nationality: 'BE' }, c: { nationality: 'CH' } };
  const { sandbox, getElementById } = makeBrowser(extraEvents, (url, opts = {}) => {
    if (url === '/api/global-drivers' && (!opts.method || opts.method === 'GET')) return { ok: true, status: 200, json: async () => ({ drivers: registry }), headers: { get: () => null } };
    return null;
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));
  const hubHtml = getElementById('app').innerHTML;

  // (b) Compteur Pilotes : annuaire global (3 pilotes) affiché sans attendre le chargement des événements.
  assert.match(hubHtml, /Pilotes<\/div><strong>03<\/strong><small class="hub-stat-sub">annuaire GDSP<\/small>/);

  // (a) Le bandeau « Live » au-dessus du héros a disparu ; le bouton LIVE de l'en-tête reste.
  assert.doesNotMatch(hubHtml, /live-banner/);
  assert.doesNotMatch(siteSource, /function liveInfoBanner\(/);
  // Le bouton LIVE de l'en-tête est rendu par site.js (nav-live), le bandeau de l'accueil n'existe plus.
  assert.match(siteSource, /class="nav-link nav-live"[^>]*>\<span class="nav-live-dot">\<\/span>LIVE/);

  // (c) Cartes : 2 en cours (championnat + fiesta), 1 à venir (cup) ; plus de cartes Championnats / Événements.
  assert.match(hubHtml, /En cours<\/div><strong>02<\/strong><small class="hub-stat-sub">1 GDSP Super Series · 1 fiesta<\/small>/);
  assert.match(hubHtml, /À venir<\/div><strong>01<\/strong><small class="hub-stat-sub">1 GDSP Cup Series<\/small>/);
  assert.doesNotMatch(hubHtml, /hub-stat-lbl">(Championnats|Événements)</);

  // (d) Sous le héros : sections En cours (avec leur catégorie) / À venir / Terminés, plus de « Cups & trophées ».
  assert.match(hubHtml, /eyebrow">En cours<[\s\S]*Champ En Cours[\s\S]*Fiesta En Cours[\s\S]*eyebrow">À venir<[\s\S]*Cup À Venir[\s\S]*<details class="hub-finished"><summary>Saisons terminées · 2<\/summary>[\s\S]*eyebrow">Terminés<[\s\S]*Endurance Terminée/);
  assert.doesNotMatch(hubHtml, /Cups & trophées|Championnats en cours/);
  // Chaque carte montre sa catégorie et, pour un événement à venir, sa 1re manche.
  assert.match(hubHtml, /tag live">GDSP SUPER SERIES[\s\S]{0,200}?Champ En Cours/);
  assert.match(hubHtml, /tag cup">GDSP CUP SERIES[\s\S]{0,200}?Cup À Venir[\s\S]{0,200}?hub-card-when soon">4 févr\. 2027 · 1re manche/);
  assert.match(hubHtml, /Champ En Cours[\s\S]{0,300}?Prochaine manche le 21 janv\. 2027/);

  // Le bandeau bleu du bas (pied de page) reste identique à l'original.
  assert.match(indexSource, /<footer class="footer">GDSP — Gentlemen Drivers Project · Classements et résultats communautaires\. <a href="\/mobile\/">Version mobile installable<\/a>/);
  assert.doesNotMatch(indexSource, /footer-col|footer-discord|footer-inner/);
  assert.match(indexSource, /site\.js\?v=271/);
});

test('Page Global et profil pilote : le sur-titre ne reprend jamais le nom de l’événement courant', async () => {
  const { sandbox, getElementById } = makeBrowser();
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));
  // Un événement « courant » existe (préchargé au démarrage) : il ne doit pas titrer les pages globales.
  await vm.runInContext("backendMulti=true;eventContext={slug:'cup-x',name:'Cup De Test',kind:'cup',data:{sessions:[]}}", sandbox);
  const eyebrow = html => (html.match(/<div class="eyebrow">([^<]*)<\/div>/) || [])[1];
  assert.equal(eyebrow(vm.runInContext("head('global','Classement pilotes')", sandbox)), 'GDSP / Pilotes · tous les événements');
  assert.equal(eyebrow(vm.runInContext("head('classements','Classement')", sandbox)), 'CUP · Cup De Test');
  assert.equal(eyebrow(vm.runInContext("head('résultats','Les manches')", sandbox)), 'CUP · Cup De Test');
  // Rendu réel de la page Global : même sur-titre, sans le nom de l'événement.
  await vm.runInContext("go('global')", sandbox);
  const html = getElementById('app').innerHTML;
  assert.equal(eyebrow(html), 'GDSP / Pilotes · tous les événements');
  assert.match(html, /Classement pilotes/);
  assert.match(html, /<h1>Classement pilotes <span class="gdsp-tip gdsp-tip-left"/);
  assert.match(html, /40 dernières courses disputées · 37 retenues dès 40 participations/);
  assert.doesNotMatch(html, /<p class="note"[^>]*><b>40 dernières courses/);
});

test('Page Résultats d’un événement : pas de phrase d’introduction, menus déroulants GDSP et podium mis en avant', async () => {
  const { sandbox } = makeBrowser();
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));
  const html = vm.runInContext("round=1;sessionIndex=2;eventtab='resultats';manche()", sandbox);
  // La phrase « Toutes les sessions importées, regroupées par date. » a disparu de l'en-tête.
  assert.doesNotMatch(html, /Toutes les sessions importées/);
  assert.match(html, /<h1>Les manches<\/h1><div class="controls ev-result-controls">/);
  // Les deux sélecteurs (manche, session) sont identifiés et stylés par .ev-result-controls.
  assert.match(html, /<select aria-label="Manche" onchange="round=\+this\.value;sessionIndex=0;eventtab='resultats';render\(\)">/);
  assert.match(html, /<select aria-label="Session" onchange="sessionIndex=\+this\.value;eventtab='resultats';render\(\)">/);
  assert.match(indexSource, /\.ev-result-controls select\{[^}]*background:#132d35/);
  assert.match(indexSource, /\.ev-result-controls select:hover\{[^}]*border-color:#d7a347/);
  // Podium : 3 cartes (1er, 2e, 3e) au-dessus du tableau, avec temps / écarts et points.
  const podium = html.slice(html.indexOf('class="ev-podium"'), html.indexOf('<p class="note">Classement officiel'));
  assert.match(podium, /ev-podium-card p1[\s\S]*?ev-podium-pos">1<small>er<\/small>/);
  assert.match(podium, /ev-podium-card p2[\s\S]*?ev-podium-pos">2<small>e<\/small>/);
  assert.match(podium, /ev-podium-card p3[\s\S]*?ev-podium-pos">3<small>e<\/small>/);
  assert.match(podium, /Temps de course <b>\d+:\d\d\.\d\d\d<\/b>/);
  assert.match(podium, /Écart au vainqueur <b>\+\d+\.\d{3} s<\/b>/);
  assert.match(podium, /ev-podium-pts">\+\d+ pts?/);
  assert.match(indexSource, /\.ev-podium\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(indexSource, /\.ev-podium-card\.p1\{border-top-color:#d7a347/);
  assert.match(indexSource, /site\.js\?v=271/);
});

test('Analyse après-course : un pilote abandonné descend en dernière position (pointillé, marque ✕) et les libellés ne se chevauchent plus', async () => {
  const { sandbox } = makeBrowser();
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setImmediate(resolve));
  // 5 pilotes, 5 tours : « Rentrant » abandonne après 2 tours (moins de 75 % de la distance) ;
  // « Lappé » termine avec 4 tours (à un tour du leader, donc classé avant l'abandonné).
  const mkLaps = (id, count, base) => Array.from({ length: count }, (_, i) => ({ id, time: 90000 + base * 1000 + i * 10, timestamp: 1000000 + i * 95000 + base * 500, sectors: [30000, 30000, 30000 + base * 1000] }));
  const session = {
    type: 'RACE', track: 'spa', raceStart: 0,
    results: [
      { id: 'a', name: 'Alice', team: 'T1', laps: 5, time: 450000, best: 90000 },
      { id: 'b', name: 'Bob', team: 'T2', laps: 5, time: 455000, best: 90500 },
      { id: 'c', name: 'Chloé', team: 'T3', laps: 5, time: 460000, best: 91000 },
      { id: 'l', name: 'Lappé', team: 'T4', laps: 4, time: 0, best: 89500 },
      { id: 'r', name: 'Rentrant', team: 'T5', laps: 2, time: 0, best: 89000 }
    ],
    laps: [...mkLaps('a', 5, 0), ...mkLaps('b', 5, 5), ...mkLaps('c', 5, 9), ...mkLaps('l', 4, 2), ...mkLaps('r', 2, 1)]
  };
  sandbox.__sess = JSON.parse(JSON.stringify(session));
  const html = vm.runInContext('renderRaceAnalysis(__sess)', sandbox);
  assert.match(html, /Évolution des positions tour par tour/);
  assert.match(html, /Un pilote abandonné \(marqué ✕\)/);
  // Trajet après abandon en pointillé, avec la marque ✕ au dernier tour complété.
  assert.match(html, /<polyline[^>]*stroke-dasharray="5 4"[^>]*points="[^"]*"/);
  assert.match(html, /font-weight="700" fill="#[0-9a-f]+">✕<\/text>/);
  // Le dernier point du trajet en pointillé est sur la ligne P5 (dernière position), sous le pilote à un tour.
  const dashed = (html.match(/<polyline[^>]*stroke-dasharray="5 4"[^>]*points="([^"]*)"/) || [])[1];
  assert.ok(dashed, 'trajet en pointillé introuvable');
  const lastDashY = Number(dashed.trim().split(' ').pop().split(',')[1]);
  const gridLine = pos => html.match(new RegExp('y1="([\\d.]+)"[^>]*\\/><text[^>]*>P' + pos + '<\\/text>'));
  const p5 = gridLine(5), p4 = gridLine(4);
  assert.ok(p5 && p4, 'lignes P4 / P5 introuvables');
  assert.ok(Math.abs(lastDashY - Number(p5[1])) < 0.6, `fin du trajet ${lastDashY} ≠ P5 ${p5[1]}`);
  const labels = [...html.matchAll(/<text x="723\.0" y="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].map(m => ({ y: Number(m[1]), name: m[2] }));
  assert.equal(labels.length, 5);
  // « Lappé » (à un tour) termine P4 ; « Rentrant » (abandon) reste en P5, sous lui.
  const lappe = labels.find(l => l.name === 'Lappé'), rentree = labels.find(l => l.name === 'Rentrant');
  assert.ok(Math.abs(lappe.y - (Number(p4[1]) + 4)) < 0.6, 'libellé du pilote à un tour pas en P4');
  assert.ok(Math.abs(rentree.y - (Number(p5[1]) + 4)) < 0.6, 'libellé de l’abandonné pas en dernière position');
  const ys = labels.map(l => l.y).sort((x, y) => x - y);
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i] - ys[i - 1] >= 12.5, `libellés trop proches : ${ys.join(', ')}`);
});

test('Onglet Circuit : replay de la course sur la carte (positions, lecture, suivi d\'un pilote)', async () => {
  const slug='replay-cup';
  const replayName=slug+'-m1-course-1.acreplay';
  const remote={slug,name:'Replay Cup',kind:'cup',points_config:{},data:{
    circuitRounds:[{id:'local:replay',round:1,label:'M1',name:'Mont-Tremblant',shortName:'Mt-Tremblant',trackId:'mt-tremblant_69',layoutId:'',
      country:'Canada',city:'Mont-Tremblant',lengthM:4200,lengthStr:'4,200 km',
      outline:{path:'M0 0 L900 0 L900 500 L0 500 Z',viewBox:'0 0 1000 560',samples:[],sectors:[],corners:[]},
      profile:{path:'M0 10 L10 5',closed:'M0 10 L10 5 L10 120 L0 120 Z',min:-10,max:10,delta:20},
      profiles:{default:{path:'M0 10 L10 5',closed:'M0 10 L10 5 L10 120 L0 120 Z',min:-10,max:10,delta:20}},
      sectorSplits:[],surfaces:[],approximateOutline:false,outlineSource:'fast_lane.ai',technicalUnavailable:false,status:'done'}]
  }};
  const positions={v:1,intervalMs:33,frames:31,durationMs:990,stepMs:495,stepFrames:15,track:{id:'mt-tremblant_69',layout:''},
    line:{bounds:{minX:-5,maxX:105,minZ:-5,maxZ:55},points:[[0,0],[100,0],[100,50],[0,50],[0,0]],lengthM:300},
    cars:[{name:'Alice',team:'GDSP',nation:'FRA',carId:'lola_t290',livery:'0',samples:[[0,0,0],[50,50,1.5],[100,50,3]],laps:[0,0,1],lapTimes:[90000]},
          {name:'Bob',team:'',nation:'BEL',carId:'lola_t290',livery:'0',samples:[[10,10,0],null,[90,10,2]],laps:[0,0,1],lapTimes:[90000]}]};
  const {sandbox,getElementById}=makeBrowser([remote],url=>{
    if(url==='/api/events/'+slug)return response(remote);
    if(url==='/api/replays')return response({files:[{name:replayName}]});
    if(url==='/api/replays/'+encodeURIComponent(replayName)+'/positions.json')return response(positions);
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext('loadEvent('+JSON.stringify(slug)+')',sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  vm.runInContext("page='circuit';render()",sandbox);
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("page='circuit';render()",sandbox);

  const html=getElementById('app').innerHTML;
  assert.match(html,/Replay de la course/);
  assert.match(html,/cir-replay-car/);
  assert.match(html,/Alice/);
  assert.match(html,/cir-replay-chip/);
  assert.doesNotMatch(html,/Analyse du replay en cours/);

  // La carte épouse le tracé : repère monde (x → droite, z → bas) ramené à l'origine, viewBox
  // ajusté aux bornes du circuit avec une marge de 8 %, et rapport largeur/hauteur appliqué
  // au panneau pour qu'un circuit paysage occupe toute la largeur de la page.
  const proj=JSON.parse(vm.runInContext('JSON.stringify((()=>{const p=circuitReplayProjector(circuitReplayData.get('+JSON.stringify(replayName)+').data);return {a:[p.x(0,0),p.y(0,0)],b:[p.x(100,50),p.y(100,50)],viewBox:p.viewBox,road:p.road,maxDim:p.maxDim,rotate:p.rotate,ratio:p.ratio};})())',sandbox));
  assert.deepEqual(proj.a,[5,5]);
  assert.deepEqual(proj.b,[105,55],'x → droite, z → bas, sans changement d\'échelle');
  assert.equal(proj.rotate,0,'un circuit paysage n\'est pas tourné');
  assert.equal(proj.ratio,'1.6443','rapport du panneau = celui du viewBox, marges comprises');
  const vb=proj.viewBox.split(' ').map(Number);
  assert.ok(vb[0]<0&&vb[1]<0&&vb[2]>110&&vb[3]>60,'le viewBox couvre le circuit et sa marge');
  assert.ok(proj.road>=proj.maxDim*0.025,'tracé large, proportionnel au circuit');
  assert.match(html,new RegExp('cir-replay-track" d="[^"]*" stroke-width="'+proj.road.toFixed(1)+'"'),'la largeur du tracé est appliquée');
  assert.match(html,new RegExp('--cir-ar:'+proj.ratio),'le rapport largeur/hauteur est appliqué au panneau');

  // Circuit plus haut que large (Monza) : quart de tour pour occuper la largeur en paysage.
  const portrait=JSON.parse(vm.runInContext(`JSON.stringify((()=>{const p=circuitReplayProjector({line:{bounds:{minX:0,maxX:100,minZ:0,maxZ:300}},cars:[]});return {rotate:p.rotate,ratio:p.ratio,viewBox:p.viewBox,a:[p.x(0,0),p.y(0,0)],b:[p.x(100,300),p.y(100,300)]};})())`,sandbox));
  assert.equal(portrait.rotate,-90,'quart de tour');
  assert.deepEqual(portrait.a,[0,100]);
  assert.deepEqual(portrait.b,[300,0]);
  assert.equal(portrait.ratio,'2.3514','le circuit devenu paysage remplit la largeur');
  assert.ok(portrait.viewBox.split(' ').map(Number)[2]>300,'le viewBox est payé en largeur');

  // Interpolation entre deux échantillons (pas de saut à 2 Hz) et masquage hors piste.
  const mid=JSON.parse(vm.runInContext('JSON.stringify(circuitReplaySampleAt(circuitReplayData.get('+JSON.stringify(replayName)+').data.cars[0],250,495))',sandbox));
  assert.ok(mid.x>20&&mid.x<30&&mid.z>20&&mid.z<30,'position interpolée à mi-chemin (pas de saut)');
  assert.equal(mid.lap,0);
  assert.equal(vm.runInContext('circuitReplaySampleAt(circuitReplayData.get('+JSON.stringify(replayName)+').data.cars[1],495,495)===null',sandbox),true,'Bob hors piste : aucun point');

  // Cap : calculé depuis le déplacement (l'orientation brute du replay reste brute), et
  // conservé quand la voiture ne bouge plus.
  const dirs=JSON.parse(vm.runInContext('JSON.stringify(circuitReplayHeadings(circuitReplayData.get('+JSON.stringify(replayName)+').data.cars[0]))',sandbox));
  assert.ok(Math.abs(dirs[0]-Math.PI/4)<1e-6,'cap diagonal au premier échantillon');
  assert.ok(Math.abs(dirs[1])<1e-6,'cap vers la droite ensuite');
  assert.ok(Math.abs(dirs[2])<1e-6,'cap conservé quand la voiture s\'arrête');
  assert.ok(Math.abs(vm.runInContext('circuitReplayHeadingAt(circuitReplayHeadings(circuitReplayData.get('+JSON.stringify(replayName)+').data.cars[0]),247.5,495)',sandbox)-Math.PI/8)<1e-3,'cap interpolé entre deux échantillons');

  // Montage du lecteur : les voitures sont placées, celle suivie est marquée.
  const fakeCars=[0,1].map(()=>({attrs:{},cls:new Set(),setAttribute(k,v){this.attrs[k]=v;},classList:{toggle(k,on){if(on)fakeCars[0].cls.add(k);}}}));
  const fakeBodies=[0,1].map(()=>({attrs:{},setAttribute(k,v){this.attrs[k]=v;}}));
  const svg={closest:()=>({dataset:{replay:replayName}}),querySelectorAll:sel=>sel==='.cir-replay-body'?fakeBodies:fakeCars,cls:new Set(),classList:{toggle(k,on){if(on)svg.cls.add(k);else svg.cls.delete(k);}}};
  const original=sandbox.document.getElementById;
  sandbox.document.getElementById=id=>id==='cir-replay-svg'?svg:original(id);
  vm.runInContext('circuitReplayMount();circuitReplaySeek(990);circuitReplayToggleFollow(0)',sandbox);
  assert.equal(vm.runInContext('circuitReplayFollow',sandbox),'0');
  assert.equal(vm.runInContext('circuitReplayTimeMs',sandbox),990);
  assert.match(fakeCars[0].attrs.transform,/^translate\(-?\d/,'la miniature est posée à la position de la voiture');
  assert.match(fakeBodies[0].attrs.transform,/^rotate\([\d.-]+\) scale\(/,'la miniature tourne dans le sens du déplacement');
  assert.equal(fakeCars[0].attrs.visibility,'visible');
  assert.equal(fakeCars[1].attrs.visibility,'visible','Bob est revenu en piste à la fin');
  // Au milieu (t = 495 ms), Bob est hors piste : sa voiture est masquée.
  fakeCars[1].attrs={};
  vm.runInContext('circuitReplaySeek(495)',sandbox);
  assert.equal(fakeCars[1].attrs.visibility,'hidden','Bob hors piste : masqué');
  assert.ok(svg.cls.has('following'),'les autres voitures sont atténuées quand on suit un pilote');
  sandbox.document.getElementById=original;

  // Circuit vertical (quart de tour) : les voitures doivent rester sur le tracé, c'est-à-dire
  // être posées avec les deux coordonnées projetées (x et z), pas avec une seule.
  const portraitData={v:1,intervalMs:33,frames:31,durationMs:990,stepMs:495,stepFrames:15,track:{id:'monza',layout:'gp'},
    line:{bounds:{minX:0,maxX:100,minZ:0,maxZ:300},points:[[0,0],[100,0],[100,300],[0,300],[0,0]],lengthM:800},
    cars:[{name:'Alice',samples:[[50,20,0],[50,150,0],[50,280,0]],laps:[0,0,1],lapTimes:[90000]}]};
  const carsP=[{attrs:{},cls:new Set(),setAttribute(k,v){this.attrs[k]=v;},classList:{toggle(k,on){if(on)carsP[0].cls.add(k);else carsP[0].cls.delete(k);}}}], bodiesP=[{attrs:{},setAttribute(k,v){this.attrs[k]=v;}}];
  const svgP={closest:()=>({dataset:{replay:'portrait.acreplay'}}),querySelectorAll:sel=>sel==='.cir-replay-body'?bodiesP:carsP,cls:new Set(),classList:{toggle(){}}};
  vm.runInContext(`circuitReplayData.set('portrait.acreplay',{state:'ready',data:${JSON.stringify(portraitData)}})`,sandbox);
  sandbox.document.getElementById=id=>id==='cir-replay-svg'?svgP:original(id);
  vm.runInContext('circuitReplayMount();circuitReplaySeek(0)',sandbox);
  const m=/^translate\((-?[\d.]+) (-?[\d.]+)\)$/.exec(carsP[0].attrs.transform||'');
  assert.ok(m,'position projetée valide : '+(carsP[0].attrs.transform||''));
  const [tx,ty]=[Number(m[1]),Number(m[2])];
  const vbP=JSON.parse(vm.runInContext(`JSON.stringify((()=>{const p=circuitReplayProjector(circuitReplayData.get('portrait.acreplay').data);return {vb:p.viewBox};})())`,sandbox)).vb.split(' ').map(Number);
  assert.ok(tx>=vbP[0]&&tx<=vbP[0]+vbP[2]&&ty>=vbP[1]&&ty<=vbP[1]+vbP[3],'la voiture est dans le cadrage');
  assert.ok(Math.abs(tx-20)<0.6&&Math.abs(ty-50)<0.6,'la voiture est sur la ligne du tracé (x=50, z=20 → 20, 50)');
  sandbox.document.getElementById=original;
});

test('Onglet Circuit : meilleurs temps par session et meilleurs secteurs de la manche, sans les encadrés inutiles', async () => {
  const slug='timing-cup';
  const remote={slug,name:'Timing Cup',kind:'cup',points_config:{},data:{
    circuitRounds:[{id:'local:timing',round:1,label:'M1',name:'Monza',shortName:'Monza',trackId:'monza',layoutId:'gp',
      country:'Italie',city:'Monza',lengthM:5793,lengthStr:'5,793 km',date:'2026-12-10',status:'done',
      outline:{path:'M34 280 C34 100 300 34 500 34 C700 34 966 100 966 280 C966 460 700 526 500 526 C300 526 34 460 34 280 Z',viewBox:'0 0 1000 560',samples:[],sectors:[],corners:[]},
      profile:{path:'M0 10 L10 5',closed:'M0 10 L10 5 L10 120 L0 120 Z',min:0,max:20,delta:20},
      profiles:{default:{path:'M0 10 L10 5',closed:'M0 10 L10 5 L10 120 L0 120 Z',min:0,max:20,delta:20}},
      sectorSplits:[],surfaces:[],approximateOutline:false,outlineSource:'fast_lane.ai',technicalUnavailable:false},
      {id:'local:timing-m2',round:2,label:'M2',name:'Spa',shortName:'Spa',trackId:'spa',layoutId:'gp',
       country:'Belgique',city:'Spa',lengthM:7004,lengthStr:'7,004 km',date:'2026-12-17',status:'done',
       outline:{path:'M34 280 C34 100 300 34 500 34 C700 34 966 100 966 280 C966 460 700 526 500 526 C300 526 34 460 34 280 Z',viewBox:'0 0 1000 560',samples:[],sectors:[],corners:[]},
       profile:{path:'M0 10 L10 5',closed:'M0 10 L10 5 L10 120 L0 120 Z',min:0,max:20,delta:20},
       profiles:{default:{path:'M0 10 L10 5',closed:'M0 10 L10 5 L10 120 L0 120 Z',min:0,max:20,delta:20}},
       sectorSplits:[],surfaces:[],approximateOutline:false,outlineSource:'fast_lane.ai',technicalUnavailable:false},
      {id:'local:timing-m3',round:3,label:'M3',name:'Monza',shortName:'Monza',trackId:'monza',layoutId:'gp',
       country:'Italie',city:'Monza',lengthM:5793,lengthStr:'5,793 km',date:'2026-12-24',status:'upcoming',
       outline:{path:'M34 280 C34 100 300 34 500 34 C700 34 966 100 966 280 C966 460 700 526 500 526 C300 526 34 460 34 280 Z',viewBox:'0 0 1000 560',samples:[],sectors:[],corners:[]},
       profile:{path:'M0 10 L10 5',closed:'M0 10 L10 5 L10 120 L0 120 Z',min:0,max:20,delta:20},
       profiles:{default:{path:'M0 10 L10 5',closed:'M0 10 L10 5 L10 120 L0 120 Z',min:0,max:20,delta:20}},
       sectorSplits:[],surfaces:[],approximateOutline:false,outlineSource:'fast_lane.ai',technicalUnavailable:false}],
    sessions:[
      {date:'2026-12-10T20:00:00Z',track:'monza',trackConfig:'gp',type:'QUALIFY',
        results:[{id:'a',name:'Alice',best:67965},{id:'b',name:'Bob',best:68120}],
        laps:[{id:'a',time:67965,cuts:0,sectors:[22000,23000,22965]},{id:'b',time:68120,cuts:0,sectors:[22100,23100,22920]}]},
      {date:'2026-12-10T21:00:00Z',track:'monza',trackConfig:'gp',type:'RACE',
        results:[{id:'b',name:'Bob',best:68500},{id:'a',name:'Alice',best:68700}],
        laps:[{id:'b',time:68500,cuts:0,sectors:[22150,23050,23300]},{id:'a',time:68700,cuts:0,sectors:[22400,22900,23400]}]},
      {date:'2026-12-17T20:00:00Z',track:'spa',trackConfig:'gp',type:'RACE',
        results:[{id:'c',name:'Chloé',best:65000}],
        laps:[{id:'c',time:65000,cuts:0,sectors:[21000,22000,22000]}]}
    ]}};
  const {sandbox,getElementById}=makeBrowser([remote],url=>{
    if(url==='/api/events/'+slug)return response(remote);
    return null;
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext('loadEvent('+JSON.stringify(slug)+')',sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  vm.runInContext("page='circuit';render()",sandbox);
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("page='circuit';render()",sandbox);
  const html=getElementById('app').innerHTML;

  // Les encadrés jugés inutiles ont disparu.
  assert.doesNotMatch(html,/Extrait de/);
  assert.doesNotMatch(html,/Rappel Direction de course/);
  assert.doesNotMatch(html,/À confirmer/);
  assert.doesNotMatch(html,/Sessions importées/);
  assert.doesNotMatch(html,/ne recalcule pas les statistiques/);
  assert.doesNotMatch(html,/Calendrier/);

  // Meilleur tour de chaque session, avec le pilote.
  assert.match(html,/Qualification/);
  assert.match(html,/Course 1/);
  assert.match(html,/1:07\.965/,'meilleur tour de la qualification');
  assert.match(html,/1:08\.500/,'meilleur tour de la course');
  // Meilleurs secteurs de la manche (qualification + courses), avec le pilote.
  assert.match(html,/Meilleurs secteurs/);
  assert.match(html,/Secteur 1[\s\S]{0,80}?0:22\.000[\s\S]{0,80}?Alice/,'S1 par Alice');
  assert.match(html,/Secteur 2[\s\S]{0,80}?0:22\.900[\s\S]{0,80}?Alice/,'S2 par Alice');
  assert.match(html,/Secteur 3[\s\S]{0,80}?0:22\.920[\s\S]{0,80}?Bob/,'S3 par Bob');
  // Le bouton vers les résultats reste.
  assert.match(html,/Voir les résultats/);

  // Une manche à venir n'affiche pas de « tour le plus rapide » : le meilleur tour de
  // l'événement vient d'une autre manche et ferait croire que celle-ci a été courue.
  vm.runInContext("setCircuitRound(3)",sandbox);
  const future=vm.runInContext('circuit()',sandbox);
  assert.match(future,/n'a pas encore été disputée/);
  assert.doesNotMatch(future,/Tour le plus rapide/);
  assert.doesNotMatch(future,/1:07\.965/);

  // Le meilleur tour affiché est celui du circuit consulté, jamais celui d'un autre tracé :
  // Spa (M2) est plus rapide (1:05.000) que Monza (1:07.965).
  assert.match(html,/Meilleur tour[\s\S]{0,120}?1:07\.965/,'Monza affiche son propre meilleur tour');
  assert.doesNotMatch(html,/1:05\.000/,'Monza n\'affiche pas le meilleur tour de Spa');
  vm.runInContext("setCircuitRound(2)",sandbox);
  const spa=vm.runInContext('circuit()',sandbox);
  assert.match(spa,/Meilleur tour[\s\S]{0,120}?1:05\.000/,'Spa affiche son meilleur tour');
  assert.match(spa,/Chloé/,'avec le pilote qui l\'a réalisé');
  assert.doesNotMatch(spa,/1:07\.965/,'Spa n\'affiche pas le meilleur tour de Monza');
});

test('Briefing : les liens internet deviennent des pastilles avec icône, et l\'administration permet de les insérer', async () => {
  const {sandbox,getElementById}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const html=vm.runInContext(`renderEventRichText(${JSON.stringify('🖥️ [Serveur] <https://acstuff.club/s/q:race/online/join?ip=1.2.3.4&httpPort=28648>\n⏱️ [Live Timing] <https://fr2.assettohosting.com:50648/live-timing>\nCircuit : Monza <https://www.overtake.gg/downloads/monza.1/>')})`,sandbox);
  assert.match(html,/class="ev-link-pill"/);
  assert.equal((html.match(/class="ev-link-pill"/g)||[]).length,3,'trois liens, trois pastilles');
  assert.doesNotMatch(html,/>https:\/\/acstuff/,'l\'adresse brute n\'est plus affichée comme texte');
  assert.doesNotMatch(html,/🖥|⏱/,'l\'emoji qui précédait le lien est retiré');
  assert.match(html,/>Serveur<\/span>/);
  assert.match(html,/>Live Timing<\/span>/,'le libellé Discord « [Live Timing] <url> » est conservé');
  // « Circuit : … <url> » : icône circuit (drapeau) et libellé court, même sans libellé saisi.
  assert.match(html,/<img class="gdsp-icon " src="\/assets\/icons\/flag\.svg"[^>]*><span>Télécharger<\/span>/,'un lien de circuit sans libellé reçoit l\'icône circuit et un libellé court');
  const typed=vm.runInContext(`renderEventRichText(${JSON.stringify('Voiture : Alfa Romeo Giulietta Spider https://mega.nz/file/EXkVjTDI\nCircuit : 1 - Monza Junior 1966\n2 - Vallelunga Club Skin 70\'s https://www.overtake.gg/downloads/x.2/\n[Voiture] <https://example.com/mod>\nSkins : https://example.com/skins.zip\nLe serveur : https://example.com/s')})`,sandbox);
  const pills=[...typed.matchAll(/<img class="gdsp-icon " src="\/assets\/icons\/([a-z-]+)\.svg"[^>]*><span>([^<]*)<\/span>/g)]
    .map(m=>m[1]+' | '+m[2]);
  assert.deepEqual(pills,[
    'car | Télécharger',      // « Voiture : … <url> » → icône voiture
    'flag | Télécharger',     // ligne numérotée sous « Circuit : » → icône circuit
    'car | Voiture',          // [Voiture] <url>
    'download | Skins',       // « Skins : <url> » → téléchargement
    'server | Serveur'        // « Le serveur : <url> » → serveur
  ]);

  // L'administration propose un bouton d'insertion par type de lien.
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='events';page='admin';render()",sandbox);
  const admin=getElementById('app').innerHTML;
  assert.match(admin,/class="ev-link-insert"/);
  for(const key of ['serveur','timing','inscription','circuit','voiture']){
    assert.ok(admin.includes(`insertBriefingLink('${key}')`),'bouton d\'insertion '+key);
  }
});

test('Accueil événement : le nom du vainqueur de manche affiche une vraie icône trophée (pas le code SVG en texte)', async () => {
  const {sandbox,getElementById}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const race={type:'RACE',date:'2026-11-10T21:00:00Z',track:'ks_monza66',results:[{id:'a',name:'Alice',laps:3,time:272000,best:90000}],laps:[]};
  vm.runInContext(`eventContext={slug:'test',name:'Test',kind:'championship',data:{}};backendMulti=true;sessions=${JSON.stringify([race])};round=0;sessionIndex=0;`,sandbox);
  await vm.runInContext("go('event')",sandbox);
  const html=getElementById('app').innerHTML;
  const row=html.slice(html.indexOf('ev-cal-row'),html.indexOf('ev-cal-row')+2500);
  assert.match(row,/<img class="gdsp-icon ev-win-ico" src="\/assets\/icons\/trophy\.svg"/,'icône trophée en HTML');
  assert.doesNotMatch(row,/&lt;svg/,'le code SVG ne doit pas être affiché comme texte');
  assert.match(row,/<img class="gdsp-icon ev-win-ico"[^>]*> Alice</,'le nom du vainqueur suit l\'icône');
  assert.doesNotMatch(html,/&lt;img class="gdsp-icon/,'aucune icône échappée dans la page événement');
  // Chaque pictogramme déclaré existe bien dans assets/icons, et les icônes sont décoratives.
  const icons=vm.runInContext('GDSP_ICONS',sandbox);
  for(const [name,file] of Object.entries(icons)){
    assert.ok(fs.existsSync(path.join(root,'assets/icons',file+'.svg')),'pictogramme '+name);
    assert.match(vm.runInContext(`gdspIcon('${name}')`,sandbox),new RegExp(`^<img class="gdsp-icon " src="/assets/icons/${file}\\.svg" alt="" aria-hidden="true"`));
  }
  assert.equal(vm.runInContext("gdspIcon('inconnu')",sandbox),'','une icône inconnue ne produit rien');
});

test('Annuaire et Hall of Fame : toutes les participations, résultats et titres archivés fiables', async()=>{
  const {sandbox,getElementById}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext(`events=[
    {slug:'serie',name:'GDSP Cup Series 2025',kind:'archive',__loaded:true,points_config:{originalKind:'cup',pointsScale:[25,18],doubleLongRaces:false,polePoints:0,fastestLapPoints:0,jokerEnabled:false},data:{penMap:{},sessions:[
      {date:'2025-01-01',type:'QUALIFY',track:'monza',results:[{id:'a',name:'Alice',laps:3,best:90000},{id:'b',name:'Bob',laps:3,best:91000}]},
      {date:'2025-01-01',type:'RACE',track:'monza',results:[{id:'a',name:'Alice',laps:10,time:900000,best:91000},{id:'b',name:'Bob',laps:10,time:910000,best:90000}]}
    ]}},
    {slug:'open',name:'Open Cup 2025',kind:'archive',__loaded:true,points_config:{jokerEnabled:false},data:{sessions:[{date:'2025-02-01',type:'RACE',track:'monza',results:[{id:'c',name:'Claire',laps:1,time:100000,best:100000}]}]}},
    {slug:'fiesta',name:'Fiesta',kind:'fiesta',__loaded:true,points_config:{globalCoef:0},data:{sessions:[{date:'2025-03-01',type:'RACE',track:'monza',results:[{id:'d',name:'Denis',laps:1,time:100000,best:100000}]}]}},
    {slug:'current',name:'GDSP Super Series',kind:'championship',__loaded:true,data:{sessions:[]}}
  ]; backendMulti=true;`,sandbox);
  assert.deepEqual(Array.from(vm.runInContext('directoryDrivers().map(x=>x.name)',sandbox)),['Alice','Bob','Claire','Denis']);
  const html=vm.runInContext('pilotDirectory()',sandbox);
  assert.match(html,/Denis/);assert.match(html,/go\('gpilote'\)/);
  vm.runInContext("globalDriverId='d';page='gpilote';render()",sandbox);
  assert.match(getElementById('app').innerHTML,/Denis/);
  assert.match(getElementById('app').innerHTML,/Participations/);
  const data=vm.runInContext('hallOfFameData()',sandbox);
  assert.equal(data.counts.find(x=>x.id==='a').wins,1);
  assert.equal(data.counts.find(x=>x.id==='a').poles,1);
  assert.equal(data.counts.find(x=>x.id==='b').fastest,1);
  assert.ok(data.counts.find(x=>x.id==='a').races>=1);
  assert.match(vm.runInContext('hallOfFame()',sandbox),/Le plus de courses[\s\S]*Meilleure progression/);
  assert.equal(data.champions.length,1);
  assert.equal(data.champions[0].winners[0].name,'Alice');
  vm.runInContext("events[0].points_config.fastestLapPoints=20",sandbox);
  assert.equal(vm.runInContext('hallOfFameData().champions[0].winners[0].name',sandbox),'Bob','bonus meilleur tour appliqué');
  vm.runInContext("events[0].points_config.fastestLapPoints=0;events[0].points_config.jokerEnabled=true;events[0].points_config.jokerCount=1",sandbox);
  assert.equal(vm.runInContext('hallOfFameData().champions[0].winners[0].name',sandbox),'Alice','classement joker utilisé');
  vm.runInContext("events[0].points_config.originalKind='annual'",sandbox);
  assert.equal(vm.runInContext('hallOfFameData().champions[0].winners[0].name',sandbox),'Alice','une course annuelle archivée figure au palmarès');
  vm.runInContext("events[0].kind='annual';events[0].name='Annual Prague Contest';events[0].updated_at='2025-01-01'",sandbox);
  assert.match(vm.runInContext('hub()',sandbox),/Annual Prague Contest/,'les courses annuelles figurent à l’accueil');
  assert.equal(vm.runInContext("eventKindMeta('annual').coef",sandbox),1);
  vm.runInContext("events[0].kind='archive'",sandbox);
  vm.runInContext("events[0].points_config.originalKind='open'",sandbox);
  assert.equal(vm.runInContext('hallOfFameData().champions.length',sandbox),0,'les opens archivés sont exclus');
  vm.runInContext("events[0].points_config.originalKind='cup';adminAuth=true;adminTab='events';eventsSubTab='catalog';page='admin';render()",sandbox);
  assert.match(getElementById('app').innerHTML,/Catégorie d’origine/);
  assert.match(getElementById('app').innerHTML,/GDSP Cup Series/);
  await vm.runInContext("setArchiveOriginalKind('serie','championship')",sandbox);
  assert.equal(vm.runInContext("events[0].points_config.originalKind",sandbox),'championship');
  vm.runInContext("events[0].points_config.originalKind='cup';eventContext={slug:'courant'};sessions=[{date:'2026-01-01',results:[]}];penMap={test:{warning:true}}",sandbox);
  const before=vm.runInContext('JSON.stringify({sessions,penMap,eventContext,events})',sandbox);
  vm.runInContext('hallOfFameData()',sandbox);
  assert.equal(vm.runInContext('JSON.stringify({sessions,penMap,eventContext,events})',sandbox),before,'aucune mutation des données ou de l’événement affiché');
  vm.runInContext("events.push({slug:'incomplet',__loaded:false});page='trophees';render()",sandbox);
  assert.match(getElementById('app').innerHTML,/Données temporairement indisponibles/,'pas de palmarès partiel');
  assert.match(indexSource,/\.footer a,\.footer a:visited\{color:#fff\}/);
  assert.match(getElementById('nav').innerHTML,/HALL OF FAME/);
});

test('Classement pilotes : trois jokers affichés dans la fiche, explications dans le titre',async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const html=vm.runInContext(`globalRatingAudit({sportingProvisional:false,retainedCount:37,windowCount:40,conductReviewed:0,conductAuto:40,conductPending:0,returned:0,jokers:[{label:'A'},{label:'B'},{label:'C'}],window:[]})`,sandbox);
  assert.match(html,/40 courses atteintes/);
  assert.match(html,/Jokers sportifs : A, B, C/);
  assert.match(html,/Leur propreté reste comptée/);
});

test('Classement pilotes : tableau unique, filtres et recherche cumulables sans perdre les positions',async()=>{
  const {sandbox,getElementById}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext(`backendMulti=true;globalRankLevel=0;globalRankQuery='';globalPerformanceRatings=()=>[
    {id:'a',name:'Élodie <test>',team:'Rouge',level:1,score:90,count:40,retainedCount:37,windowCount:40,provisional:false,conductReviewed:4,conductAuto:36,details:{regularite:80,proprete:90,vitesse:70,resultats:80}},
    {id:'b',name:'Bob',team:'Bleu',level:2,score:75,count:10,retainedCount:10,windowCount:10,provisional:true,conductReviewed:0,conductAuto:10,details:{regularite:70,proprete:80,vitesse:70,resultats:80}}
  ];`,sandbox);
  const html=vm.runInContext('globalRankingSync()',sandbox);
  assert.match(html,/global-ranking-layout/);assert.match(html,/global-rank-search/);
  assert.match(html,/Élodie &lt;test&gt;/);assert.doesNotMatch(html,/<test>/);
  assert.match(html,/37\/40 retenues/);assert.match(html,/downloadGlobalDiscordCard\(\)/);
  assert.equal((html.match(/data-global-rank-row/g)||[]).length,2);
  const rows=[{dataset:{level:'1',name:'Élodie <test>',team:'Rouge'}},{dataset:{level:'2',name:'Bob',team:'Bleu'}}];
  const buttons=[0,1,2,3,4].map(n=>({dataset:{globalRankFilter:String(n)},setAttribute(k,v){this[k]=v}}));
  sandbox.document.querySelectorAll=sel=>sel==='[data-global-rank-row]'?rows:sel==='[data-global-rank-filter]'?buttons:[];
  getElementById('global-rank-search').value='elodie';
  vm.runInContext('filterGlobalRanking(1)',sandbox);
  assert.equal(rows[0].hidden,false);assert.equal(rows[1].hidden,true);
  assert.equal(buttons[1]['aria-pressed'],'true');
  assert.equal(getElementById('global-rank-count').textContent,'1 pilote affiché');
  vm.runInContext('filterGlobalRanking(2)',sandbox);
  assert.equal(rows[0].hidden,true);assert.equal(rows[1].hidden,true);
  assert.equal(getElementById('global-rank-empty').hidden,false);
  getElementById('global-rank-search').value='bleu';
  vm.runInContext('filterGlobalRanking(0)',sandbox);
  assert.equal(rows[1].hidden,false,'la recherche couvre aussi l’équipe');
  vm.runInContext('globalRankLevel=1;globalRankQuery="elodie"',sandbox);
  const restored=vm.runInContext('globalRankingSync()',sandbox);
  assert.match(restored,/data-level="2"[^>]*hidden/,'le filtre reste actif après un rendu');
  assert.match(restored,/class="pos">2<\/td>/,'la position reste celle du classement général');
});

test('Accueil : texte validé, nouvelle photo et voiles éclaircis sur PC et mobile',async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const html=vm.runInContext('hub()',sandbox);
  assert.match(html,/La passion<br>en piste\.<br><em>De belles courses, entre gentlemen\.<\/em>/);
  assert.match(html,/Bienvenue chez GDSP, une communauté de pilotes/);
  assert.match(html,/<a class="hub-discord-btn" href="https:\/\/discord\.gg\/esbscS5GVA" target="_blank" rel="noopener">discord\.gg\/esbscS5GVA<\/a>/);
  assert.equal(vm.runInContext('getEventInfo({data:{}}).discordUrl',sandbox),'https://discord.gg/kDZXwRgRS','le lien par défaut des événements reste inchangé');
  assert.match(html,/rouler avec respect et prendre du plaisir ensemble/);
  assert.match(html,/À bientôt sur la piste/);
  assert.match(html,/hero-gdsp\.webp\?v=3/);
  assert.match(html,/hero-gdsp\.jpg\?v=2/);
  assert.match(html,/rgba\(14,34,40,\.42\) 0%/);
  assert.match(html,/rgba\(14,34,40,\.55\),rgba\(14,34,40,\.24\)/);
  assert.match(html,/background:rgba\(14,34,40,\.50\)!important/);
  const webp=fs.readFileSync(path.join(root,'hero-gdsp.webp'));
  const jpg=fs.readFileSync(path.join(root,'hero-gdsp.jpg'));
  assert.equal(webp.toString('ascii',0,4),'RIFF');assert.equal(webp.toString('ascii',8,12),'WEBP');
  assert.equal(jpg.readUInt16BE(0),0xffd8);
});

test('Accueil : les photos des galeries remplacent l’image du héros, qui reste le repli',async()=>{
  const photos=[{slug:'cup-a',event:'Cup <A>',key:'a'.repeat(32),caption:'Départ "1"'},{slug:'cup-b',event:'Cup B',key:'b'.repeat(32),caption:''}];
  const settle=async()=>{for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));};
  const boot=async reply=>{
    const {sandbox}=makeBrowser([],async url=>url==='/api/gallery-photos'?reply:null);
    const run=code=>vm.runInContext(code,sandbox);
    await settle();
    run("page='hub';render()");await settle();
    return run;
  };
  let run=await boot({ok:true,status:200,json:async()=>({photos})});
  let html=run('hub()');
  assert.match(html,/<div class="hero hub-hero" id="hub-hero">/);
  assert.match(html,/class="hub-slide on" src="\/api\/gallery-photos\/cup-[ab]\/(a{32}|b{32})"/);
  assert.match(html,/href="\/evenements\/cup-[ab]\/galerie"/);
  assert.match(html,/Mettre le défilement en pause/);
  assert.doesNotMatch(html,/Cup <A>|Départ "1"/);
  run('toggleHomePhotos()');
  assert.equal(run('homePhotoTimer'),null,'en pause, plus aucun changement programmé');
  assert.match(run('hub()'),/Reprendre le défilement/);
  // Une photo illisible est oubliée ; sans plus aucune photo, l’image GDSP revient.
  run(`dropHomePhoto('${'a'.repeat(32)}')`);
  html=run('hub()');assert.match(html,/cup-b/);assert.doesNotMatch(html,/Photo suivante/,'une seule photo : pas de défilement');
  run(`dropHomePhoto('${'b'.repeat(32)}')`);
  assert.match(run('hub()'),/class="hero hub-hero hub-hero-default"/);
  for(const reply of [{ok:true,status:200,json:async()=>({photos:[]})},{ok:false,status:503,json:async()=>({})}]){
    run=await boot(reply);html=run('hub()');
    assert.match(html,/class="hero hub-hero hub-hero-default"/);assert.doesNotMatch(html,/<img class="hub-slide/);
  }
});

test('Navigation événement regroupée : accueil, résultats, médias et galerie directe',async()=>{
  const slug=fixture.event.slug,path='/evenements/'+slug+'/galerie';
  const {sandbox,getElementById}=makeBrowser([],null,{location:{pathname:path,search:'',hash:'',href:'https://gdsp.example'+path,origin:'https://gdsp.example'}});
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  const run=src=>vm.runInContext(src,sandbox);
  assert.equal(run('page'),'galerie','un lien direct ouvre la galerie');
  assert.equal(run("eventSubTabUrl('galerie')"),path);
  let html=getElementById('app').innerHTML;
  assert.match(html,/Médias <span class="ev-subtab-badge">Replay &amp; Galerie/);
  assert.match(html,/Aucune image dans la galerie pour le moment/);
  assert.match(html,/setEventSubTab\('replay'\)/);assert.match(html,/setEventSubTab\('galerie'\)/);
  const subnav=()=>getElementById('app').innerHTML.match(/<div class="ev-subtabs ev-secondary-tabs"[^>]*>[\s\S]*?<\/div>/)[0];
  assert.doesNotMatch(subnav(),/setEventSubTab\('classement'\)/,'les autres sous-rubriques ne sont pas affichées dans Médias');
  run("eventContext.data.galleryImages=[{src:'data:image/jpeg;base64,Z2FsbGVyeWltZw==',caption:'Départ <Rapide>'},{src:'javascript:alert(1)',caption:'mauvais'}];render()");
  html=getElementById('app').innerHTML;
  assert.match(html,/Départ &lt;Rapide&gt;/);assert.match(html,/openPosterLightbox/);
  assert.doesNotMatch(html,/javascript:alert/);
  run("setEventSubTab('event')");html=getElementById('app').innerHTML;
  assert.doesNotMatch(subnav(),/setEventSubTab\('classement'\)/);assert.match(subnav(),/setEventSubTab\('pilotes'\)/);assert.match(subnav(),/setEventSubTab\('voiture'\)/);assert.match(subnav(),/setEventSubTab\('circuit'\)/);
  assert.doesNotMatch(html,/Départ &lt;Rapide&gt;/,'la galerie est dans Médias, pas dupliquée dans Accueil');
  run("setEventSubTab('manches')");html=getElementById('app').innerHTML;
  assert.match(subnav(),/setEventSubTab\('classement'\)/);assert.match(subnav(),/setEventSubTab\('manches'\)/);assert.doesNotMatch(subnav(),/setEventSubTab\('circuit'\)/);
  assert.match(html,/aria-label="Sous-rubriques Résultats"/);
  assert.match(html,/<button type="button" class="ev-subtab active" onclick="setEventSubTab\('classement'\)">Résultats/,'rubrique Résultats active sur les résultats de manche');
  run("setEventSubTab('classement')");html=getElementById('app').innerHTML;
  assert.match(subnav(),/Classements <span class="ev-subtab-badge">/);
  assert.doesNotMatch(subnav(),/setEventSubTab\('circuit'\)/);
  assert.match(html,/href="\/commission\?event=/,'lien Commission existant conservé');
  run("setEventSubTab('manches')");
  run("round=1;setEventSubTab('circuit')");
  assert.equal(sandbox.localStorage.getItem('gdsp_circuit_round'),'2','la manche des résultats est conservée pour le circuit');
  run("localStorage.setItem('gdsp_circuit_round','1');setEventSubTab('manches')");
  assert.equal(run('round'),0,'la manche du circuit est conservée pour les résultats');
});

test('Filtre modèles : annuaire et palmarès utilisent une vue sans modifier les résultats bruts',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext(`events=[{slug:'filtre-test',kind:'open',points_config:{},data:{eligibleCarModels:['lola'],sessions:[{date:'2026-01-01',type:'RACE',track:'test',results:[{id:'sc',name:'Safety',model:'pace',laps:5,time:5000,best:1000},{id:'ok',name:'Alice',model:'lola',laps:5,time:6000,best:1200},{id:'unknown',name:'Inconnu',laps:4,time:7000,best:1300}],laps:[],events:[]}],penMap:{}}}]`,sandbox);
  const result=JSON.parse(vm.runInContext(`JSON.stringify({names:directoryDrivers().map(d=>d.id),hall:hallOfFameData(),raw:events[0].data.sessions[0].results.map(x=>x.id)})`,sandbox));
  assert.deepEqual(result.names.sort(),['ok','unknown']);
  assert.deepEqual(result.raw,['sc','ok','unknown']);
});

test('Voitures admises : enregistrement, vues événement et conservation des données brutes',async()=>{
  const slug=fixture.event.slug;
  const raw={sessions:[{date:'2026-01-01T20:00:00Z',type:'RACE',track:'spa',results:[{id:'kent',name:'Kent Service',model:'pace',laps:5,time:500000,best:100000},{id:'alice',name:'Alice Course',model:'lola',laps:5,time:510000,best:102000},{id:'bob',name:'Bob Inconnu',laps:4,time:550000,best:110000}],laps:[{id:'kent',time:100000},{id:'alice',time:102000}],events:[]}],penMap:{},ahEntrants:[{name:'Kent Service',car:'pace'},{name:'Alice Course',car:'lola'}]};
  let stored=JSON.parse(JSON.stringify(raw));
  const {sandbox,calls}=makeBrowser([], (url,opts)=>{
    if(url==='/api/events/'+slug&&(!opts.method||opts.method==='GET'))return response({slug,name:'Lola',kind:'championship',points_config:{},data:JSON.parse(JSON.stringify(stored))});
    if(url==='/api/events/'+slug+'/data'&&opts.method==='POST'){stored=JSON.parse(opts.body);return response({ok:true});}
  });
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext(`loadEvent('${slug}')`,sandbox);
  vm.runInContext("adminAuth=true;adminToken=true",sandbox);
  const editor=vm.runInContext('renderEligibleCarsEditor()',sandbox);
  assert.match(editor,/data-eligible-model="lola"/);assert.match(editor,/data-eligible-model="pace"/);assert.match(editor,/1 ligne\(s\) de résultats sans modèle/);
  sandbox.document.querySelectorAll=selector=>selector==='[data-eligible-model]'?[{checked:true,dataset:{eligibleModel:'lola'}},{checked:false,dataset:{eligibleModel:'pace'}}]:[];
  await vm.runInContext('saveEligibleCars()',sandbox);
  assert.deepEqual(stored.eligibleCarModels,['lola']);assert.equal(stored.sessions[0].results.length,3);
  for(const page of ['pilotes','classement','manches']){
    const html=vm.runInContext(`page='${page}';renderEventShell()`,sandbox);
    assert.doesNotMatch(html,/Kent Service/,page);assert.match(html,/Alice Course/,page);assert.match(html,/Bob Inconnu/,page);
  }
  assert.equal(vm.runInContext('sessions[0].results.length',sandbox),3,'les résultats source restent complets');
  await vm.runInContext('saveRemote()',sandbox);
  assert.deepEqual(stored.eligibleCarModels,['lola']);assert.equal(stored.sessions[0].results.length,3,'une sauvegarde ultérieure garde tous les résultats');
  sandbox.document.querySelectorAll=()=>[];
  await vm.runInContext('saveEligibleCars()',sandbox);
  assert.equal(stored.eligibleCarModels,undefined);
  const html=vm.runInContext("page='pilotes';renderEventShell()",sandbox);
  assert.match(html,/Kent Service/,'le filtre se désactive sans perte de données');
  assert.ok(calls.some(c=>c.url==='/api/events/'+slug+'/data'&&c.method==='POST'));
});

test('Voitures admises : parité résultats PC/mobile et pilote présent sur une autre manche',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  const race=(day,model)=>({date:`2026-01-0${day}T20:00:00Z`,type:'RACE',track:'spa',results:[{id:'kent',name:'Kent',model,laps:5,time:500000,best:100000},{id:'alice',name:'Alice',model:'lola',laps:5,time:510000,best:102000},{id:'unknown',name:'Inconnu',laps:4,time:550000,best:110000}],laps:[],events:[]});
  const ev={slug:'test-cup',name:'Cup',kind:'cup',points_config:{globalCoef:1,doubleLongRaces:false},data:{eligibleCarModels:['lola'],sessions:[race(1,'pace'),race(2,'lola')],penMap:{}}};
  sandbox.testEvent=ev;
  const pc=JSON.parse(vm.runInContext(`JSON.stringify((()=>{const prev={sessions,eventContext,penMap};try{const view=sportingEvent(testEvent);sessions=view.data.sessions;penMap=view.data.penMap;eventContext={slug:view.slug,kind:view.kind,pointsConfig:view.points_config,data:view.data};return calculate().map(d=>({id:d.id,total:d.total,rounds:d.rounds})).sort((a,b)=>a.id.localeCompare(b.id));}finally{sessions=prev.sessions;eventContext=prev.eventContext;penMap=prev.penMap;}})())`,sandbox));
  const mobile={console,Map,Set,Date,Math,Promise};mobile.window=mobile;vm.createContext(mobile);
  vm.runInContext(fs.readFileSync(path.join(root,'assets/event-car-filter.js'),'utf8'),mobile);
  vm.runInContext(fs.readFileSync(path.join(root,'mobile/results-engine.js'),'utf8'),mobile);vm.runInContext(patchSource,mobile);
  const result=mobile.gdspMobileResults.calculate(ev);
  const actual=JSON.parse(JSON.stringify(result.standings.map(d=>({id:d.id,total:d.total,rounds:d.rounds})).sort((a,b)=>a.id.localeCompare(b.id))));
  assert.deepEqual(actual,pc);assert.deepEqual(Array.from(result.rounds[0].sessions[0].results,r=>r.id).sort(),['alice','unknown']);
  assert.ok(result.rounds[1].sessions[0].results.some(r=>r.id==='kent'));
  assert.equal(ev.data.sessions[0].results.length,3);
});

test('Voitures admises : Global mobile et PC concordent et historique ignore la voiture de service',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  const base=JSON.parse(vm.runInContext('JSON.stringify({slug:eventContext.slug,name:eventContext.name,kind:eventContext.kind,points_config:eventContext.pointsConfig,data:eventContext.data})',sandbox));
  const proto=base.data.sessions.filter(s=>s.type==='RACE'||s.type==='QUALIFY');
  const id=proto.find(s=>s.type==='RACE'&&s.results.length).results[0].id;
  base.data.sessions=Array.from({length:6},(_,i)=>proto.map(s=>({...s,date:`2026-${String(i+1).padStart(2,'0')}-10T${s.type==='RACE'?'21:00:00':'20:00:00'}Z`,results:s.results.map(r=>({...r,model:r.id===id&&i===0?'pace':'lola'}))}))).flat();
  base.data.eligibleCarModels=['lola'];base.data.penMap={};
  const before=JSON.stringify(base);sandbox.testEvents=[base];sandbox.testHidden={};
  vm.runInContext('events=testEvents;globalHidden=testHidden',sandbox);
  const pc=JSON.parse(vm.runInContext('JSON.stringify(globalPerformanceRatings())',sandbox));
  const mobile={console,Map,Set,Date,Math,Promise};mobile.window=mobile;vm.createContext(mobile);
  for(const file of ['assets/event-car-filter.js','assets/global-rating.js','assets/entrant-roles.js','assets/trueskill-rating.js','assets/trueskill-gdsp.js','mobile/profile-engine.js'])vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),mobile);
  const out=mobile.gdspMobileProfiles.global([base],{});
  assert.deepEqual(JSON.parse(JSON.stringify(out.ratings)),pc);
  assert.ok(pc.some(r=>r.id===id),'le pilote reste classé grâce aux autres manches');
  const pcHistory=JSON.parse(vm.runInContext(`JSON.stringify(collectAllRaces().flatMap(rd=>rd.sessions.filter(s=>s.type==='RACE'&&s.results.some(r=>r.id===${JSON.stringify(id)})).map(s=>s.date)))`,sandbox));
  assert.ok(pcHistory.length>0);assert.ok(pcHistory.every(d=>!d.startsWith('2026-01')));
  assert.equal(JSON.stringify(base),before);
});

test('Réimportation : un modèle connu est conservé quand le nouvel export ne le fournit pas',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  const race={Type:'RACE',Date:'2027-01-01T20:00:00Z',TrackName:'spa',Cars:[{CarId:1,Model:'lola',Driver:{Name:'Alice',Guid:'123'}}],Result:[{CarId:1,NumLaps:4,BestLap:90000,TotalTime:400000}],Laps:[],Events:[]};
  sandbox.race=JSON.stringify(race);
  assert.equal(vm.runInContext("importSessionJson(race,'race.json',{silent:true})",sandbox),true);
  race.Cars[0].Model='';sandbox.race=JSON.stringify(race);
  assert.equal(vm.runInContext("importSessionJson(race,'race.json',{silent:true})",sandbox),true);
  assert.equal(vm.runInContext("sessions.find(s=>s.date==='2027-01-01T20:00:00Z').results[0].model",sandbox),'lola');
});

test('Participants : rôles réversibles, sauvegarde brute, vues ordinateur et mobile',async()=>{
  const slug=fixture.event.slug;
  let stored={eligibleCarModels:['lola'],sessions:[{date:'2026-01-01',type:'RACE',track:'spa',results:[{id:'kent',name:'Kent le Ace',model:'lola',laps:5,time:500000,best:100000},{id:'alice',name:'Alice',model:'lola',laps:5,time:510000,best:102000}],laps:[{id:'kent',time:100000},{id:'alice',time:102000}],events:[]}],penMap:{},ahEntrants:[{name:'Kent le Ace',car:'lola'},{name:'Alice',car:'lola'}]};
  const {sandbox}=makeBrowser([], (url,opts)=>{
    if(url==='/api/events/'+slug&&(!opts.method||opts.method==='GET'))return response({slug,name:'Lola',kind:'championship',points_config:{},data:JSON.parse(JSON.stringify(stored))});
    if(url==='/api/events/'+slug+'/data'&&opts.method==='POST'){stored=JSON.parse(opts.body);return response({ok:true});}
  });
  await new Promise(resolve=>setImmediate(resolve));await vm.runInContext(`loadEvent('${slug}')`,sandbox);
  vm.runInContext("adminAuth=true;adminToken=true",sandbox);
  const editor=vm.runInContext('renderEventParticipantsEditor()',sandbox);
  assert.match(editor,/Kent le Ace/);assert.match(editor,/>Staff<\/option>/);assert.match(editor,/>Streamer<\/option>/);assert.match(editor,/>Guest<\/option>/);assert.match(editor,/>Retirer<\/button>/);
  sandbox.document.querySelectorAll=selector=>selector==='[data-participant-id]'?[{dataset:{participantId:'kent'},value:'staff'},{dataset:{participantId:'alice'},value:'pilot'}]:[];
  await vm.runInContext('saveEventParticipants()',sandbox);
  assert.equal(stored.participantRoles.kent,'staff');assert.deepEqual(stored.eligibleCarModels,['lola']);assert.equal(stored.sessions[0].results.length,2);
  for(const page of ['event','pilotes','classement','manches']){
    const html=vm.runInContext(`page='${page}';renderEventShell()`,sandbox);
    assert.doesNotMatch(html,/Kent le Ace/,page);assert.match(html,/Alice/,page);
  }
  const mobile={console,Map,Set,Date,Math,Promise};mobile.window=mobile;vm.createContext(mobile);
  for(const file of ['assets/event-car-filter.js','mobile/results-engine.js','patches-v71.js'])vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),mobile);
  const ev={slug,kind:'championship',points_config:{},data:stored};
  const mobileResult=mobile.gdspMobileResults.calculate(ev);
  assert.deepEqual(Array.from(mobileResult.standings,x=>x.id),['alice']);
  await vm.runInContext('saveRemote()',sandbox);
  assert.equal(stored.participantRoles.kent,'staff');assert.equal(stored.sessions[0].results.length,2);
  sandbox.document.querySelectorAll=selector=>selector==='[data-participant-id]'?[{dataset:{participantId:'kent'},value:'pilot'},{dataset:{participantId:'alice'},value:'pilot'}]:[];
  await vm.runInContext('saveEventParticipants()',sandbox);
  assert.match(vm.runInContext("page='pilotes';renderEventShell()",sandbox),/Kent le Ace/);
});

test('Participants : le rôle ne concerne que son événement et reste cohérent dans le Global mobile',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  const base=JSON.parse(vm.runInContext('JSON.stringify({slug:eventContext.slug,name:eventContext.name,kind:eventContext.kind,points_config:eventContext.pointsConfig,data:eventContext.data})',sandbox));
  const proto=base.data.sessions.filter(s=>s.type==='RACE'||s.type==='QUALIFY');
  const id=proto.find(s=>s.type==='RACE'&&s.results.length).results[0].id;
  const make=(slug,start,role)=>({...base,slug,data:{...base.data,penMap:{},participantRoles:role?{[id]:role}:{},sessions:Array.from({length:6},(_,i)=>proto.map(s=>({...s,date:`${start}-${String(i+1).padStart(2,'0')}-10T${s.type==='RACE'?'21:00:00':'20:00:00'}Z`}))).flat()}});
  const first=make('filtre-role-a','2025','staff'),second=make('filtre-role-b','2026',null),input=[first,second],before=JSON.stringify(input);
  sandbox.testEvents=input;sandbox.testHidden={};vm.runInContext('events=testEvents;globalHidden=testHidden',sandbox);
  const pc=JSON.parse(vm.runInContext('JSON.stringify(globalPerformanceRatings())',sandbox));
  const mobile={console,Map,Set,Date,Math,Promise};mobile.window=mobile;vm.createContext(mobile);
  for(const file of ['assets/event-car-filter.js','assets/global-rating.js','assets/entrant-roles.js','assets/trueskill-rating.js','assets/trueskill-gdsp.js','mobile/profile-engine.js'])vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),mobile);
  const out=mobile.gdspMobileProfiles.global(input,{});
  assert.deepEqual(JSON.parse(JSON.stringify(out.ratings)),pc);assert.ok(pc.some(r=>r.id===id));
  const history=JSON.parse(vm.runInContext(`JSON.stringify(collectAllRaces().flatMap(rd=>rd.sessions.filter(s=>s.type==='RACE'&&s.results.some(r=>r.id===${JSON.stringify(id)})).map(s=>s.date)))`,sandbox));
  assert.ok(history.length>0);assert.ok(history.every(d=>d.startsWith('2026-')));
  assert.equal(JSON.stringify(input),before);
});

test('Règlement structuré : sauvegarde atomique, lignes libres et barème réellement appliqué',async()=>{
  const slug='structured-cup';let remote={slug,name:'Coupe',kind:'cup',points_config:{pointsScale:[41,38],polePoints:1,fastestLapPoints:0,doubleLongRaces:false,jokerCount:3,globalCoef:0.75},data:{sessions:[{date:'2026-01-01',type:'RACE',results:[],laps:[]}],penMap:{},participantRoles:{abc:'staff'},eventInfo:{briefing:'Texte conservé',sportingRules:[{label:'Voiture',value:'Ancienne Lola'},{label:'Départ',value:'Lancé'}]}}};
  const {sandbox,getElementById,calls}=makeBrowser([remote],(url,opts)=>{
    if(url==='/api/events/'+slug&&(!opts.method||opts.method==='GET'))return response(JSON.parse(JSON.stringify(remote)));
    if(url==='/api/events/'+slug&&opts.method==='PUT'){const body=JSON.parse(opts.body);remote={...remote,kind:body.kind,points_config:body.pointsConfig,data:body.data};return response({event:{slug,kind:remote.kind,points_config:remote.points_config}});}
  });
  await new Promise(resolve=>setImmediate(resolve));await vm.runInContext(`loadEvent('${slug}')`,sandbox);
  vm.runInContext("adminAuth=true;adminToken=true;adminTab='events';page='admin'",sandbox);
  const editor=vm.runInContext('renderStructuredSportingEditor(eventContext)',sandbox);
  assert.match(editor,/Événement &amp; voiture/);assert.match(editor,/Ancienne Lola/);assert.match(editor,/value="Départ"/,'les lignes personnalisées historiques sont proposées');assert.match(editor,/Ajouter un 04 libre/);assert.match(editor,/Aperçu public/);
  const set=(id,v)=>{getElementById(id).value=v;};
  for(const [id,v] of Object.entries({'sr-kind':'cup','sr-car':'Lola T290','sr-format-count':'2','sr-format-0':'2 × 25 minutes','sr-format-1':'custom','sr-format-1-custom':'1 × 75 minutes','sr-scale':'13, 11, 9','sr-pole':'2','sr-fast':'1','sr-joker':'on','sr-extra-count':'1','sr-extra-label-0':'Départ','sr-extra-value-0':'Lancé','sr-free-title':'Conditions','sr-free-count':'1','sr-free-label-0':'Météo','sr-free-value-0':'Variable'}))set(id,v);
  getElementById('sr-double').checked=true;getElementById('sr-free-area').hidden=false;
  await vm.runInContext('saveStructuredSportingRules()',sandbox);
  const puts=calls.filter(c=>c.url==='/api/events/'+slug&&c.method==='PUT');assert.equal(puts.length,1,'les métadonnées et données sont envoyées ensemble');
  assert.deepEqual(remote.points_config.pointsScale,[13,11,9]);assert.equal(remote.points_config.polePoints,2);assert.equal(remote.points_config.fastestLapPoints,1);assert.equal(remote.points_config.doubleLongRaces,true);
  assert.deepEqual(remote.data.participantRoles,{abc:'staff'});assert.equal(remote.data.sessions.length,1);assert.equal(remote.data.eventInfo.briefing,'Texte conservé');assert.equal(remote.data.eventInfo.sportingRules[1].value,'Lancé','les anciennes lignes restent sauvegardées');
  assert.equal(remote.data.eventInfo.sportingStructured.long,'1 × 75 minutes');assert.deepEqual(JSON.parse(JSON.stringify(remote.data.eventInfo.sportingStructured.formats)),['2 × 25 minutes','1 × 75 minutes']);assert.equal(remote.data.eventInfo.sportingStructured.free.rows[0].value,'Variable');
  const rows=JSON.parse(vm.runInContext('JSON.stringify(eventSportingRules(eventContext,getEventInfo(eventContext),pointsConfig()))',sandbox));
  assert.ok(rows.some(r=>r.label==='Manche'&&r.value.includes('1 × 75 minutes')));assert.ok(rows.some(r=>r.label==='Conditions · Météo'&&r.value==='Variable'));
  assert.equal(vm.runInContext('sportingRulesMismatch(eventContext,pointsConfig())',sandbox),'');
  const mobile=require('../mobile/mobile');const html=mobile.eventDetail(remote);
  assert.match(html,/Conditions · Météo/);assert.match(html,/Variable/);assert.match(html,/<span class="points-scale"><span><small>P1<\/small>13<\/span><span><small>P2<\/small>11<\/span>/);assert.match(html,/\+2 point/);
  set('sr-scale','-1, 3');const before=calls.filter(c=>c.method==='PUT').length;await vm.runInContext('saveStructuredSportingRules()',sandbox);assert.equal(calls.filter(c=>c.method==='PUT').length,before,'un barème invalide n’est pas sauvegardé');
});

test('Règlement structuré : ancienne présentation sauvegardée sans supprimer la rubrique structurée',async()=>{
  const {sandbox,getElementById,calls}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("adminAuth=true;adminToken=true;eventContext.data.eventInfo={briefing:'Avant',sportingStructured:{standard:'2 × 25 minutes',extra:[{label:'Départ',value:'Lancé'}],free:{title:'Divers',rows:[{label:'Météo',value:'Variable'}]}},sportingRules:[{label:'Ancien',value:'Conservé'}]}",sandbox);
  // Le faux GET renvoie les données par défaut ; le formulaire réinjecte néanmoins les données déjà ouvertes.
  getElementById('evinfo-briefing').value='Après';getElementById('evinfo-rules-count').value='0';
  await vm.runInContext('saveEventInfoForm()',sandbox);
  const post=calls.filter(c=>c.method==='POST'&&c.url==='/api/events/'+fixture.event.slug+'/data').at(-1);
  assert.equal(post.body.eventInfo.sportingStructured.free.rows[0].value,'Variable');
});

test('Règlement structuré : aperçu actualisé, suppression du 04 et échec sans modification locale',async()=>{
  const slug='fail-cup';const ev={slug,name:'Coupe',kind:'cup',points_config:{pointsScale:[25,18],polePoints:1,fastestLapPoints:0,doubleLongRaces:false},data:{sessions:[],penMap:{},eventInfo:{briefing:'Existant'}}};
  const {sandbox,getElementById,calls}=makeBrowser([ev],(url,opts)=>{
    if(url==='/api/events/'+slug&&(!opts.method||opts.method==='GET'))return response(ev);
    if(url==='/api/events/'+slug&&opts.method==='PUT')return response({error:'Indisponible'},500);
  });
  await new Promise(resolve=>setImmediate(resolve));await vm.runInContext(`loadEvent('${slug}')`,sandbox);vm.runInContext('adminAuth=true;adminToken=true',sandbox);
  const set=(id,value)=>{getElementById(id).value=value;};
  for(const [id,v] of Object.entries({'sr-kind':'cup','sr-car':'<Lola>','sr-format-count':'1','sr-format-0':'custom','sr-format-0-custom':'3 × 15 min','sr-scale':'25,18','sr-pole':'1','sr-fast':'0','sr-joker':'off','sr-extra-count':'1','sr-extra-label-0':'Pénalité','sr-extra-value-0':'Aucune','sr-free-count':'1','sr-free-label-0':'Météo','sr-free-value-0':'Pluie','sr-free-title':'Conditions'}))set(id,v);
  getElementById('sr-double').checked=false;getElementById('sr-free-area').hidden=false;
  vm.runInContext('updateStructuredPreview()',sandbox);const preview=getElementById('sr-preview-rows').innerHTML;
  assert.match(preview,/&lt;Lola&gt;/);assert.match(preview,/3 × 15 min/);assert.match(preview,/Conditions · Météo/);
  vm.runInContext('toggleStructuredFree(false)',sandbox);assert.doesNotMatch(getElementById('sr-preview-rows').innerHTML,/Conditions · Météo/);
  await vm.runInContext('saveStructuredSportingRules()',sandbox);
  assert.match(getElementById('sr-status').textContent,/Non enregistré.*Indisponible/);
  assert.equal(vm.runInContext("eventContext.data.eventInfo.sportingStructured",sandbox),undefined);
  assert.equal(calls.filter(c=>c.url==='/api/events/'+slug&&c.method==='PUT').length,1);
});


test('Global profile race landmarks use the rating window and valid finish/grid and conduct data', () => {
  const {sandbox}=makeBrowser();
  const result=JSON.parse(vm.runInContext(`JSON.stringify(summarizeGlobalProfileRaces([
    {key:'a',conduct:{auto:true,cuts:0,incidents:0}},
    {key:'b',conduct:{auto:true,cuts:1,incidents:0}},
    {key:'c',conduct:{reviewed:true}},
    {key:'d',conduct:{pending:true}},
    {key:'e',conduct:{auto:true,cuts:0,incidents:1}},
    {key:'f',conduct:{auto:true,cuts:0,incidents:0}}
  ],new Map([
    ['a',{position:2,grid:5,finished:true}],['b',{position:4,grid:0,finished:true}],
    ['c',{position:3,grid:8,finished:false}],['d',{position:1,grid:3,finished:true}],
    ['e',{position:5,grid:4,finished:true}],['f',{position:6,grid:7,finished:true}]
  ])))`,sandbox));
  assert.deepEqual(result,{count:6,top5:4,gridKnown:4,gained:3,bestStreak:2,auto:4,cleanAuto:2});
  const empty=JSON.parse(vm.runInContext('JSON.stringify(summarizeGlobalProfileRaces([],new Map()))',sandbox));
  assert.deepEqual(empty,{count:0,top5:0,gridKnown:0,gained:0,bestStreak:0,auto:0,cleanAuto:0});
});

test('palmarès et rivaux Global : courses admissibles, décisions, égalités et parité mobile', async () => {
  const race=(day,a=100000,b=102000)=>({type:'RACE',date:`2026-01-0${day}T20:00:00Z`,track:'spa',results:[
    {id:'a',name:'Alice',laps:10,time:a,best:90000},
    {id:'b',name:'Bob <test>',laps:10,time:b,best:91000},
    {id:'c',name:'Chloé',laps:10,time:104000,best:92000}
  ],laps:[],events:[]});
  const ev={slug:'cup',name:'Coupe',kind:'cup',data:{sessions:[race(1),race(2,101000,100000),race(3),race(4,100000,100000),race(5),race(5)],penMap:{'2:0:a':{dnf:true},'4:0:b':{dq:true},'4:1:b':{dq:true}}}};
  const excluded={slug:'fiesta',name:'Fiesta',kind:'fiesta',data:{sessions:[race(6)]}};
  const {sandbox}=makeBrowser([ev,excluded],url=>url==='/api/events/cup'?response(ev):url==='/api/events/fiesta'?response(excluded):null);
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext(`events=${JSON.stringify([ev,excluded])};globalHidden={c:true}`,sandbox);
  const highlights=JSON.parse(vm.runInContext("JSON.stringify(globalProfileHighlights('a'))",sandbox));
  assert.equal(highlights.races,5,'les doublons et événements sans poids sont exclus');
  assert.deepEqual(highlights.firstWin,{date:'2026-01-01T20:00:00Z',label:'Coupe · M1 C1'});
  assert.deepEqual(highlights.firstPodium,{date:'2026-01-01T20:00:00Z',label:'Coupe · M1 C1',position:1});
  assert.equal(highlights.bestPodium,2);assert.equal(highlights.bestTop,2);
  assert.deepEqual(highlights.rivals,[{id:'b',name:'Bob <test>',common:3,close:3,ahead:1,behind:1,ties:1}]);
  const html=vm.runInContext("globalProfileHighlightsHtml('a',[{id:'b'}])",sandbox);
  assert.match(html,/Palmarès personnel/);assert.match(html,/Arrivées les plus proches/);assert.match(html,/3 arrivée\(s\) à 2 places ou moins/);
  assert.match(html,/Bob &lt;test&gt;/);assert.doesNotMatch(html,/Bob <test>/);
  assert.match(html,/1 ex æquo/);assert.match(html,/data-pid="b"/);
  const mobile={console,Map,Set,Date,Math,Promise};mobile.window=mobile;vm.createContext(mobile);
  for(const file of ['assets/event-car-filter.js','assets/global-rating.js','assets/entrant-roles.js','mobile/profile-engine.js'])vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),mobile);
  mobile.input=[ev,excluded];
  const actual=JSON.parse(vm.runInContext("JSON.stringify(gdspMobileProfiles.global(input,{c:true}).highlights('a'))",mobile));
  assert.deepEqual(actual,highlights);
  const views=require('../mobile/profile-views');
  const htmlMobile=views.profile({id:'a',name:'Alice'},null,[],{global:true,highlights,ratedIds:['b']});
  assert.match(htmlMobile,/Palmarès personnel/);assert.match(htmlMobile,/#global-driver=b/);assert.match(htmlMobile,/Bob &lt;test&gt;/);assert.doesNotMatch(htmlMobile,/Bob <test>/);
  assert.match(htmlMobile,/1 ex æquo/);assert.match(htmlMobile,/3 arrivée\(s\) à 2 places ou moins/);
  const empty=JSON.parse(vm.runInContext("JSON.stringify(globalProfileHighlights('inconnu'))",sandbox));
  assert.equal(empty.firstWin,null);assert.equal(empty.firstPodium,null);assert.deepEqual(empty.rivals,[]);
});

test('courbe Global : pas de données futures du même week-end, parité mobile et score final',async()=>{
  const makeRace=(day,time,aBest,bBest)=>({type:'RACE',date:`2026-03-0${day}T${time}:00:00Z`,track:'spa',results:[
    {id:'a',name:'Alice',laps:10,time:100000,best:aBest},{id:'b',name:'Bob',laps:10,time:102000,best:bBest}
  ],laps:[],events:[]});
  const sessions=[1,2,3,4,5].map(d=>makeRace(d,'20',100000,90000));
  sessions.push(makeRace(5,'21',80000,90000));
  const ev={slug:'cup',name:'Coupe',kind:'cup',data:{sessions,penMap:{'4:1:a':{conduct:{version:1,reviewed:true,incidents:[{severity:'minor'}]}}}}};
  const {sandbox}=makeBrowser([ev],url=>url==='/api/events/cup'?response(ev):null);
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  sandbox.testEv=ev;vm.runInContext('events=[testEv];globalHidden={}',sandbox);
  const fifth=Date.parse('2026-03-05T20:00:00Z'),sixth=Date.parse('2026-03-05T21:00:00Z');
  sandbox.cut5=fifth;sandbox.cut6=sixth;
  assert.equal(vm.runInContext("globalPerformanceRecords(cut5,'a').find(r=>r.ts===cut5).axes.vitesse",sandbox),0);
  assert.equal(vm.runInContext("globalPerformanceRecords(cut6,'a').find(r=>r.ts===cut5).axes.vitesse",sandbox),100,'le meilleur tour ultérieur ne vaut qu’aux dates suivantes');
  const before=JSON.parse(vm.runInContext("JSON.stringify(GDSPGlobalRating.profileTrend('a',globalPerformanceRecords))",sandbox));
  assert.equal(before.length,2);assert.equal(before[0].count,5);assert.equal(before[1].count,6);
  assert.equal(before.at(-1).score,vm.runInContext("globalPerformanceRatings().find(r=>r.id==='a').score",sandbox));
  const mobile={console,Map,Set,Date,Math,Promise};mobile.window=mobile;vm.createContext(mobile);
  for(const file of ['assets/event-car-filter.js','assets/global-rating.js','assets/entrant-roles.js','mobile/profile-engine.js'])vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),mobile);
  mobile.testEv=ev;
  const mobileTrend=JSON.parse(vm.runInContext("JSON.stringify(gdspMobileProfiles.global([testEv],{}).trend('a'))",mobile));
  assert.deepEqual(mobileTrend,before);
  vm.runInContext("testEv.data.sessions[5].results[0].best=70000",sandbox);
  const after=JSON.parse(vm.runInContext("JSON.stringify(GDSPGlobalRating.profileTrend('a',globalPerformanceRecords))",sandbox));
  assert.deepEqual(after[0],before[0],'modifier une course future ne modifie pas le point précédent');
  vm.runInContext("testEv.data.sessions.push({type:'QUALIFY',date:'2026-03-05T22:00:00Z',track:'spa',results:[{id:'a',name:'Alice',laps:4,best:60000},{id:'b',name:'Bob',laps:4,best:90000}],laps:[]})",sandbox);
  const last=vm.runInContext("GDSPGlobalRating.profileTrend('a',globalPerformanceRecords).at(-1).score",sandbox);
  assert.equal(last,after.at(-1).score,'une qualification postérieure ne modifie pas la courbe reconstituée');
});

test('Race consistency : huit résultats visibles puis défilement sans perdre de lignes',()=>{
  const {sandbox}=makeBrowser();
  const rounds=Array.from({length:10},(_,i)=>({eventName:'Événement '+i,track:'spa',roundIndex:0,penMap:{},sessions:[{type:'RACE',date:'2026-01-01',track:'spa',results:[{id:'a',name:'Alice',laps:3,best:90000,time:280000}],laps:[{id:'a',time:95000},{id:'a',time:90000},{id:'a',time:91000}]}]}));
  sandbox.testRounds=rounds;
  const short=vm.runInContext("buildRythmeCard('a',testRounds.slice(0,8),{showEvent:true})",sandbox);
  assert.doesNotMatch(short,/rythme-table-scroll|faites défiler/);
  const long=vm.runInContext("buildRythmeCard('a',testRounds,{showEvent:true})",sandbox);
  assert.match(long,/class="rythme-table-scroll" role="region"[^>]*tabindex="0"/);
  assert.match(long,/10 résultats · faites défiler/);
  assert.equal((long.match(/<tr>/g)||[]).length,11,'en-tête et dix lignes conservés');
  assert.match(long,/Événement 0/);assert.match(long,/Événement 9/);
  assert.match(indexSource,/\.rythme-table-scroll\{overflow:auto;max-height:var\(--rythme-scroll-height,32rem\)/);
  assert.match(indexSource,/\.rythme-table-scroll \.rythme-table th\{position:sticky/);
  let eighthBottom=510,wrapTop=100,scrollTop=0;const properties={};
  const fake={querySelector:s=>s==='tbody tr:nth-child(8)'?{getBoundingClientRect:()=>({bottom:eighthBottom})}:null,getBoundingClientRect:()=>({top:wrapTop}),get scrollTop(){return scrollTop},style:{setProperty:(k,v)=>properties[k]=v}};
  sandbox.document.querySelectorAll=s=>s==='#app .rythme-table-scroll'?[fake]:[];
  vm.runInContext('updateTableScrollHints()',sandbox);
  assert.equal(properties['--rythme-scroll-height'],'411px');
  eighthBottom=560;vm.runInContext('updateRythmeScrollHeights()',sandbox);
  assert.equal(properties['--rythme-scroll-height'],'461px','le recalcul tient compte des libellés à la largeur courante');
  scrollTop=100;eighthBottom=460;vm.runInContext('updateRythmeScrollHeights()',sandbox);
  assert.equal(properties['--rythme-scroll-height'],'461px','la hauteur reste stable lorsque le tableau est déjà défilé');
});

test('fiches pilotes : Race consistency et historique triés du plus récent au plus ancien',async()=>{
  const race=(dt,track)=>({type:'RACE',date:dt,track,results:[{id:'a',name:'Alice',laps:10,time:900000,best:90000},{id:'b',name:'Bob',laps:10,time:905000,best:91000}],laps:[{id:'a',time:95000},{id:'a',time:90000},{id:'a',time:91000}],events:[]});
  const a1=race('2026-01-01T20:00:00Z','circuitancien'),a2=race('2026-03-01T18:00:00Z','circuitmatin'),a3=race('2026-03-01T21:00:00Z','circuitsoir');
  const b1=race('2026-02-01T20:00:00Z','circuitfevrier'),b2=race('2026-03-01T19:00:00Z','circuitentredeux');
  const eventA={slug:'event-a',name:'Compétition A',kind:'cup',data:{sessions:[a2,a1,a3],penMap:{}}};
  const eventB={slug:'event-b',name:'Compétition B',kind:'cup',data:{sessions:[b2,b1],penMap:{}}};
  const {sandbox}=makeBrowser();await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  sandbox.ea=eventA;sandbox.eb=eventB;
  vm.runInContext("events=[ea,eb];globalHidden={};globalDriverId='a';sessions=ea.data.sessions;penMap={};backendMulti=false;eventContext={slug:'event-a',name:'Compétition A',data:ea.data};driverId='a'",sandbox);
  const ratingsBefore=vm.runInContext('JSON.stringify(globalPerformanceRatings())',sandbox);
  const global=vm.runInContext('globalDriverProfile()',sandbox);
  const hist=global.split('Historique toutes compétitions')[1].split('Calcul du Global')[0];
  const order=['circuitsoir','circuitentredeux','circuitmatin','circuitfevrier','circuitancien'].map(name=>hist.indexOf(name));
  assert.ok(order.every(x=>x>=0),JSON.stringify(order));assert.deepEqual(order,[...order].sort((x,y)=>x-y),'l’historique Global suit aussi les heures pour deux courses le même jour');
  const event=vm.runInContext('drivers()',sandbox).split('Historique en course')[1];
  const eventOrder=['circuitsoir','circuitmatin','circuitancien'].map(name=>event.indexOf(name));
  assert.ok(eventOrder.every(x=>x>=0),JSON.stringify(eventOrder));assert.deepEqual(eventOrder,[...eventOrder].sort((x,y)=>x-y),'l’historique événement est trié sans dépendre de l’ordre importé');
  assert.equal(vm.runInContext('JSON.stringify(globalPerformanceRatings())',sandbox),ratingsBefore,'le classement et ses scores ne sont pas modifiés');
  const rounds=[{eventName:'Ancienne manche',date:'2026-01-01',track:'ancien',sessions:[a1]},
    {eventName:'Dernière manche',date:'2026-03-01',track:'recent',sessions:[a3]},
    {eventName:'Manche du milieu',date:'2026-02-01',track:'milieu',sessions:[b1]}];
  sandbox.testRounds=rounds;
  const before=JSON.stringify(rounds);
  const table=vm.runInContext("buildRythmeCard('a',testRounds,{showEvent:true})",sandbox);
  assert.ok(table.indexOf('Dernière manche')<table.indexOf('Manche du milieu'));
  assert.ok(table.indexOf('Manche du milieu')<table.indexOf('Ancienne manche'));
  assert.equal(JSON.stringify(rounds),before,'les données en entrée ne sont pas modifiées');
  assert.equal(vm.runInContext("newestFirst('invalide','2026-01-01')",sandbox),1,'les dates inconnues suivent les dates valides');
});

test('Galerie : classement par circuit des manches à partir du nom de fichier, sans perdre les autres photos',async()=>{
  const {sandbox,getElementById}=makeBrowser();
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  const run=src=>vm.runInContext(src,sandbox);
  run(`eventContext.data.sessions=[{date:'2026-01-01',track:'mid_ohio',type:'RACE',results:[]},{date:'2026-02-01',track:'spa',type:'RACE',results:[]}];
  sessions=eventContext.data.sessions;
  eventContext.data.customCalendar={'2026-03-01':{track:'riverside',trackName:'Riverside'},'2026-04-01':{track:'spa_francorchamps',trackName:'Spa Francorchamps'}};
  eventContext.data.galleryImages=[
    {src:'https://example.com/1.jpg',filename:'course_MID-OHIO_01.JPG',caption:'Ohio'},
    {src:'https://example.com/2.jpg',filename:'RIVERSIDE-02.jpg',caption:'River'},
    {src:'https://example.com/3.jpg',filename:'spa_francorchamps_03.jpg',caption:'Francorchamps'},
    {src:'https://example.com/4.jpg',filename:'spa_04.jpg',caption:'Spa'},
    {src:'https://example.com/5.jpg',filename:'espace.jpg',caption:'Pas Spa'},
    {src:'https://example.com/6.jpg',caption:'Ancienne image'},
    {src:'javascript:alert(1)',filename:'spa.jpg',caption:'Dangereux'}];`);
  const before=run('JSON.stringify(eventContext.data.galleryImages)');
  const html=run('eventGalleryTab()');
  assert.match(html,/<h3>Mid-Ohio <span class="muted">\(1\)/);
  assert.match(html,/<h3>Riverside <span class="muted">\(1\)/);
  assert.match(html,/<h3>Spa Francorchamps <span class="muted">\(1\)/);
  assert.match(html,/<h3>spa <span class="muted">\(1\)/);
  assert.match(html,/<h3>Autres photos <span class="muted">\(2\)/);
  assert.ok(html.indexOf('Ohio')<html.indexOf('River'));assert.match(html,/Ancienne image/);assert.match(html,/Pas Spa/);
  assert.doesNotMatch(html,/javascript:alert/);assert.equal(run('JSON.stringify(eventContext.data.galleryImages)'),before);
  assert.equal(run("galleryCircuitForFilename('spa.jpg',eventGalleryCircuits({data:{sessions:[{date:'1',track:'spa'},{date:'2',track:'other'}],customCalendar:{'3':{track:'other',trackName:'spa'}}}}))"),null,'correspondance ambiguë non classée');
});

test('rivaux Global : proximité à l’arrivée prioritaire sur la fréquence, résultats terminés uniquement',()=>{
  const rating=require('../assets/global-rating');
  const make=(n,ids)=>({type:'RACE',date:`2026-01-0${n}T20:00:00Z`,track:'spa',results:ids.map((id,i)=>({id,name:id,laps:10,_t:1000+i}))});
  const sessions=[make(1,['a','b','x','c']),make(2,['a','b','x','c']),make(3,['a','x','y','c']),make(4,['a','x','y','c'])];
  sessions[1].results[1].comDNF=true;
  const groupSessionsByDate=arr=>arr.map(s=>({sessions:[s]}));
  const sortSessionForPerf=s=>s.results;
  const output=rating.profileHighlights([{slug:'cup',name:'Cup',data:{sessions}}],'a',{groupSessionsByDate,sortSessionForPerf,eventGlobalWeight:()=>1,hidden:{x:true,y:true}});
  assert.deepEqual(output.rivals.map(r=>[r.id,r.close,r.common,r.ahead]),[['b',1,1,1],['c',0,4,4]]);
});

test('palmarès Global : trois voitures et circuits les plus utilisés, inconnus et départs abandonnés',()=>{
  const rating=require('../assets/global-rating');
  const races=[['spa','lola'],['spa','lola'],['monza','alfa'],['monza','alfa'],['spa','porsche'],['riverside','ford'],['','']].map(([track,model],i)=>({type:'RACE',date:`2026-01-0${i+1}T20:00:00Z`,track,results:[{id:'a',name:'Alice',model,laps:5,comDNF:i===1}]}));
  const data={sessions:races,carSheets:[{id:'lola',name:'Lola <T290>'}],modSelection:{cars:[{id:'alfa',name:'Alfa GTA'}]}};
  const out=rating.profileHighlights([{slug:'cup',name:'Cup',data}], 'a',{groupSessionsByDate:s=>s.map(x=>({sessions:[x]})),sortSessionForPerf:s=>s.results,eventGlobalWeight:()=>1});
  assert.deepEqual(out.cars,{total:4,unknown:1,inferred:0,top:[{id:'alfa',name:'Alfa GTA',count:2},{id:'lola',name:'Lola <T290>',count:2},{id:'ford',name:'ford',count:1}]});
  assert.deepEqual(out.tracks,{total:3,unknown:1,top:[{id:'spa',name:'spa',count:3},{id:'monza',name:'monza',count:2},{id:'riverside',name:'Riverside',count:1}]});
  const {sandbox}=makeBrowser();sandbox.__usage=out;
  const html=vm.runInContext("globalProfileHighlights=()=>__usage;globalProfileHighlightsHtml('a',[])",sandbox);
  assert.match(html,/Voitures les plus utilisées · 4 différents/);assert.match(html,/Lola &lt;T290&gt; · 2 courses/);assert.doesNotMatch(html,/Lola <T290>/);
  assert.match(html,/Circuits les plus fréquentés · 3 différents/);assert.match(html,/Données incomplètes · 1 course non identifiée/);
  const mobile=require('../mobile/profile-views').profile({id:'a',name:'Alice'},null,[],{global:true,highlights:out,ratedIds:[]});
  assert.match(mobile,/Lola &lt;T290&gt; · 2 courses/);assert.match(mobile,/Circuits les plus fréquentés · 3 différents/);assert.match(mobile,/Données incomplètes · 1 course non identifiée/);
  assert.match(mobile,/Les abandons comptent/);
});

test('palmarès voitures : modèle depuis les engagés seulement si identité non ambiguë et sans contradiction',()=>{
  const rating=require('../assets/global-rating');
  const race=(day,model='',name='Alice',team='Red',other=[])=>({type:'RACE',date:`2026-01-0${day}T20:00:00Z`,track:'spa',results:[{id:'a',name,team,model,laps:5},...other]});
  const calc=data=>rating.profileHighlights([{slug:'cup',name:'Cup',data}], 'a',{groupSessionsByDate:s=>s.map(x=>({sessions:[x]})),sortSessionForPerf:s=>s.results,eventGlobalWeight:()=>1});
  const data={sessions:[race(1),race(2,'lola')],ahEntrants:[{name:'Alice',team:'Red',car:'lola'}],carSheets:[{id:'lola',name:'Lola T290'}]};
  const before=JSON.stringify(data),out=calc(data);
  assert.deepEqual(out.cars,{total:1,unknown:0,inferred:1,top:[{id:'lola',name:'Lola T290',count:2,inferred:1}]});assert.equal(JSON.stringify(data),before);
  for(const bad of [
    {...data,carSheets:[],ahEntrants:[]},
    {...data,carSheets:[],ahEntrants:[...data.ahEntrants,{name:'Alice',car:'lola'}]},
    {...data,carSheets:[],ahEntrants:[{name:'Alice',team:'Blue',car:'lola'}]},
    {...data,ahEntrants:[{name:'Alice',team:'Red',car:'alfa'}]},
    {...data,carSheets:[],sessions:[race(1,'','Alice','Red',[{id:'b',name:'Alice',laps:5}]),race(2,'lola')]}
  ]){const r=calc(bad);assert.equal(r.cars.unknown,1);assert.equal(r.cars.inferred,0);assert.equal(r.cars.total,1);}
  const {sandbox}=makeBrowser();sandbox.__usage=out;
  const html=vm.runInContext("globalProfileHighlights=()=>__usage;globalProfileHighlightsHtml('a',[])",sandbox);
  assert.match(html,/Lola T290 · 2 courses · estimation/);assert.match(html,/ne confirment pas la voiture réellement conduite/);
  const mobile=require('../mobile/profile-views').profile({id:'a',name:'Alice'},null,[],{global:true,highlights:out,ratedIds:[]});
  assert.match(mobile,/Lola T290 · 2 courses · estimation/);assert.match(mobile,/ne confirment pas la voiture réellement conduite/);
});

test('palmarès : un modèle unique configuré complète les courses, sans deviner les autres événements',()=>{
  const rating=require('../assets/global-rating');
  const r=(model='')=>({type:'RACE',date:'2026-01-01T20:00:00Z',track:'spa',results:[{id:'a',name:'Alice',laps:5,model}]});
  const calc=data=>rating.profileHighlights([{slug:'event',data}], 'a',{groupSessionsByDate:s=>s.map(x=>({sessions:[x]})),sortSessionForPerf:s=>s.results,eventGlobalWeight:()=>1});
  const mono={sessions:[r()],modSelection:{cars:[{id:'lola',name:'Lola T290'}]}};
  const before=JSON.stringify(mono),result=calc(mono);
  assert.deepEqual(result.cars,{total:1,unknown:0,inferred:1,top:[{id:'lola',name:'Lola T290',count:1,inferred:1}]});assert.equal(JSON.stringify(mono),before);
  assert.equal(calc({sessions:[r()],carSheets:[{id:'lola',name:'Lola'}]}).cars.top[0].id,'lola');
  for(const ambiguous of [
    {sessions:[r()],modSelection:{cars:[{id:'lola'},{id:'alfa'}]}},
    {sessions:[r()],eligibleCarModels:['lola']},
    {sessions:[r()],eventInfo:{car:'Lola T290'}},
    {sessions:[r(),{...r('alfa'),date:'2026-01-02T20:00:00Z'}],modSelection:{cars:[{id:'lola'}]}},
    {sessions:[r()],modSelection:{cars:[{id:'lola'}]},ahEntrants:[{name:'Bob',car:'alfa'}]},
    {sessions:[r()],modSelection:{cars:[{id:'lola'}]},carSheets:[{id:'alfa'}]}
  ])assert.equal(calc(ambiguous).cars.unknown,1);
});

test('Administration / Tours d’essais : total par pilote, engagés absents et texte Discord', async () => {
  const custom={slug:'essais',name:'Coupe essais',kind:'cup',updated_at:'2026-11-20T12:00:00Z',points_config:{},data:{sessions:[],penMap:{},
    ahEntrants:[{name:'Alice'},{name:'Bob'},{name:'Chloé'},{name:'Broadcast'}],
    customCalendar:{'2020-01-01':'spa','2099-02-10':{trackId:'zandvoort',layoutId:'1985',trackName:'Zandvoort 1985'}}}};
  const calls=[];
  const {sandbox,getElementById}=makeBrowser([custom],url=>{
    if(url==='/api/events/essais')return response(JSON.parse(JSON.stringify(custom)));
    if(url.startsWith('/api/ah-practice?')){
      calls.push(new URLSearchParams(url.split('?')[1]));
      return response({drivers:[{name:'Alice',valid:11,total:14,sessions:3,entrant:false},{name:'Bob',valid:6,total:9,sessions:1,entrant:false},{name:'Zoé',valid:2,total:2,sessions:1,entrant:false}],
        sessions:calls.length*2,last:'2099-02-09T23:29',remaining:calls.length===1?2:0,failed:0,warnings:[],infos:[],others:[]});
    }
    return null;
  });
  const settle=async()=>{for(let i=0;i<4;i++){await new Promise(r=>setTimeout(r,0));await new Promise(r=>setImmediate(r));}};
  await settle();
  await vm.runInContext("switchEvent('essais')",sandbox);
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='practice';page='admin';render()",sandbox);
  let html=getElementById('app').innerHTML;
  assert.match(html,/value="2099-01-27"/);assert.match(html,/value="2099-02-10"/);
  await vm.runInContext('loadPracticeLaps()',sandbox);await settle();
  assert.equal(calls.length,2,'rappelle le serveur tant qu’il reste des sessions');
  assert.equal(calls[0].get('track'),'zandvoort');assert.equal(calls[0].get('layout'),'1985');
  html=getElementById('app').innerHTML;
  assert.match(html,/1 \/ 3<\/b> pilotes/);assert.match(html,/11 \/ 10/);assert.match(html,/6 \/ 10/);
  assert.match(html,/sans être engagés : Zoé \(2\)/);assert.doesNotMatch(html,/data-practice="[ok]+"><td><b>Broadcast/);
  const text=vm.runInContext('practiceDiscordText()',sandbox);
  assert.match(text,/validés\*\*\nAlice : 11\/10/);assert.match(text,/Départ des stands\*\*\nBob : 6\/10\nChloé : 0\/10/);assert.doesNotMatch(text,/provisoire/);
  vm.runInContext("setPracticeField('min','5')",sandbox);
  assert.match(getElementById('app').innerHTML,/2 \/ 3<\/b> pilotes/);
});

test('Administration / Qualifs étalées : une seule qualification dans la manche, pole et sanctions conservées', async () => {
  const res=(id,name,t)=>({id,name,team:'',grid:1,laps:12,best:89000,time:t});
  const custom={slug:'ford',name:'Ford',kind:'cup',updated_at:'2026-11-20T12:00:00Z',points_config:{pointsScale:[10,8],polePoints:3},data:{
    qualifyingWindow:{enabled:true,days:7,minLaps:10},
    sessions:[{type:'RACE',date:'2027-02-10T20:30:00Z',track:'zandvoort',results:[res('alice','Alice',1200000),res('bob','Bob',1210000)],laps:[],events:[]}],
    penMap:{'0:0:bob':{note:'avertissement',warning:true}},ahEntrants:[{name:'Alice'},{name:'Bob'},{name:'Chloé'}],
    customCalendar:{'2027-02-10':'zandvoort'}}};
  const calls=[],saves=[];
  const {sandbox,getElementById}=makeBrowser([custom],(url,opts)=>{
    if(url==='/api/events/ford')return response(JSON.parse(JSON.stringify(custom)));
    if(url==='/api/events/ford/data'){saves.push(JSON.parse(opts.body));return response({ok:true});}
    if(url.startsWith('/api/ah-practice?')){
      calls.push(new URLSearchParams(url.split('?')[1]));
      return response({type:'QUALIFY',found:{track:'zandvoort',layout:''},drivers:[{id:'alice',name:'Alice',valid:12,total:14,sessions:3,best:81000},{id:'bob',name:'Bob',valid:6,total:9,sessions:1,best:80000},{id:'zoe',name:'Zoé',valid:20,total:20,sessions:1,best:70000}],
        sessions:5,last:'2027-02-09T21:29',remaining:0,failed:0,warnings:[],infos:[],others:[]});
    }
    return null;
  });
  const settle=async()=>{for(let i=0;i<4;i++){await new Promise(r=>setTimeout(r,0));await new Promise(r=>setImmediate(r));}};
  await settle();
  await vm.runInContext("switchEvent('ford')",sandbox);
  vm.runInContext("confirm=()=>true;adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='practice';page='admin';render()",sandbox);
  await vm.runInContext('loadPracticeLaps()',sandbox);await settle();
  assert.deepEqual(['type','from','to'].map(k=>calls[0].get(k)),['QUALIFY','2027-02-03','2027-02-09']);
  assert.match(getElementById('app').innerHTML,/Enregistrer la qualification dans la manche/);
  assert.match(vm.runInContext('practiceDiscordText()',sandbox),/Grille de départ\*\*\n1\. Alice[^]*Départ des stands[^]*Bob : 6\/10[^]*Chloé : 0\/10/);
  for(let i=0;i<2;i++){await vm.runInContext('saveRoundQualifying()',sandbox);await settle();}
  const saved=saves.at(-1);
  assert.deepEqual(saved.sessions.map(s=>s.type).sort(),['QUALIFY','RACE'],'réenregistrer remplace');
  const q=saved.sessions.find(s=>s.type==='QUALIFY');
  assert.deepEqual(q.results.map(r=>[r.name,r.best,r.validLaps,!!r.pitStart]),[['Bob',80000,6,true],['Alice',81000,12,false]]);
  assert.deepEqual(Object.keys(saved.penMap),['0:1:bob'],'la sanction suit la course');
  assert.deepEqual(saved.qualifyingWindow,custom.data.qualifyingWindow);
  assert.equal(vm.runInContext('rounds().length',sandbox),1);
  assert.equal(vm.runInContext("calculate().find(d=>d.id==='bob').total",sandbox),(8+3)*2,'pole au meilleur temps');
  assert.match(vm.runInContext("round=0;sessionIndex=0;manche()",sandbox),/<b>Bob<\/b> <span class="tag" title="6 tours valides">Départ des stands/);
  assert.equal(vm.runInContext(`importSessionJson(JSON.stringify({Type:'QUALIFY',Date:'2027-02-08T20:00:00Z',TrackName:'zandvoort',Cars:[],Laps:[],Result:[]}),'x',{silent:true})`,sandbox),false);
});

test('Administration / Après la course : étapes d’une manche lues sur le site', async () => {
  const res=(id,name,team,t)=>({id,name,team,grid:1,laps:12,best:89000,time:t});
  const custom={slug:'after-race',name:'Coupe après course',kind:'cup',updated_at:'2026-11-20T12:00:00Z',points_config:{pointsScale:[10,8]},data:{
    sessions:[
      {type:'QUALIFY',date:'2026-10-07T20:00:00Z',track:'spa',results:[res('alice','Alice','A',500000),res('bob','Bob','B',510000)],laps:[],events:[]},
      {type:'RACE',date:'2026-10-07T20:30:00Z',track:'spa',results:[res('alice','Alice','A',1200000),res('bob','Bob','B',1210000)],laps:[],events:[]},
      {type:'RACE',date:'2026-10-07T21:30:00Z',track:'spa',results:[res('bob','Bob','B',1200000),res('alice','Alice','A',1210000)],laps:[],events:[]}
    ],
    penMap:{},
    customCalendar:{'2026-10-07':'spa','2026-10-21':{trackId:'monza',trackName:'Monza'},'2099-01-01':'imola'}
  }};
  const {sandbox,getElementById,storage}=makeBrowser([custom],url=>{
    if(url==='/api/events/after-race')return response(JSON.parse(JSON.stringify(custom)));
    if(url==='/api/admin/videos')return response({files:[{slug:'after-race',round:1,course:1,name:'after-race-m1-course-1.mp4',size:10}],maxUploadBytes:0});
    if(url==='/api/replays')return response({files:[{name:'after-race-m1-course-1.acreplay'},{name:'after-race-m1-course-2.acreplay'},{name:'autre-m1-course-1.acreplay'}]});
    if(url==='/api/commission/overview')return response({catalog:[{slug:'after-race',rounds:[{roundIndex:0,date:'2026-10-07',protestDeadline:'2026-10-09T21:30:00.000Z'}]}],
      cases:[{eventSlug:'after-race',roundIndex:0,status:'pending'},{eventSlug:'after-race',roundIndex:0,status:'decided'}]});
    return null;
  });
  await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext("switchEvent('after-race')",sandbox);
  vm.runInContext("adminAuth=true;adminToken='tok';adminUser='Admin';adminTab='afterrace';page='admin';render()",sandbox);
  for(let i=0;i<4;i++){await new Promise(resolve=>setTimeout(resolve,0));await new Promise(resolve=>setImmediate(resolve));}
  let html=getElementById('app').innerHTML;
  assert.match(html,/Après la course/);
  // Manche passée sans résultats proposée ; manche future absente.
  assert.match(html,/M2 · Monza · 2026-10-21 \(à importer\)/);
  assert.doesNotMatch(html,/2099-01-01/);
  // Par défaut : la dernière manche passée (sans résultats) → seule l'étape import est à faire.
  assert.match(html,/data-step="results" data-state="todo"/);
  assert.match(html,/data-step="videos" data-state="wait"/);
  vm.runInContext("selectAfterRaceRound('2026-10-07')",sandbox);
  html=getElementById('app').innerHTML;
  assert.match(html,/data-step="results" data-state="done"/);
  assert.match(html,/3 sessions dont 2 courses/);
  assert.match(html,/data-step="videos" data-state="todo"/);assert.match(html,/1 \/ 2 vidéos en ligne/);
  assert.match(html,/data-step="replays" data-state="done"/);
  assert.match(html,/data-step="commission" data-state="todo"/);assert.match(html,/1 dossier à juger/);
  assert.match(html,/data-step="discord" data-state="todo"/);
  assert.match(html,/afterRaceSessionCard\(0,1\)/);assert.match(html,/afterRaceSessionCard\(0,2\)/);
  assert.match(html,/2 \/ 5<\/b> étapes terminées/);
  vm.runInContext("toggleAfterRaceDiscord('2026-10-07',true)",sandbox);
  assert.equal(storage.get('gdsp_after_race_discord:after-race:2026-10-07'),'1');
  assert.match(getElementById('app').innerHTML,/data-step="discord" data-state="done"/);
  // Le bouton d'accès figure dans les actions rapides de l'événement.
  assert.match(vm.runInContext('adminWorkspace()',sandbox),/adminOpenTool\('afterrace'\)/);
});

test('Administration : saisie conservée au rendu, modifications non enregistrées, recherche', () => {
  const {sandbox,getElementById}=makeBrowser();
  const field=(o)=>Object.assign({tagName:'INPUT',type:'text',value:'',defaultValue:'',checked:false,defaultChecked:false,dataset:{},getAttribute:()=>null,focus(){this.focused=true;},setSelectionRange(a,b){this.sel=[a,b];}},o);
  const rootOf=list=>({querySelectorAll:()=>list,contains:el=>list.includes(el)});
  // Avant le rendu : titre modifié (focus dedans), résumé inchangé, case cochée.
  const before=[field({id:'ed-name',value:'Coupe 2027 bis',defaultValue:'Coupe 2027',selectionStart:4,selectionEnd:4}),field({id:'ed-summary',value:'x',defaultValue:'x'}),field({id:'ed-public',type:'checkbox',checked:true,defaultChecked:false}),field({id:'ed-date',value:'2027-01-02',defaultValue:'2026-12-01'})];
  sandbox.__root=rootOf(before);sandbox.document.activeElement=before[0];
  const state=vm.runInContext('captureAdminForm(__root)',sandbox);
  assert.equal(state.saved.size,3);
  // Après le rendu : nouveaux éléments, mêmes valeurs d'origine sauf la date (enregistrée entre-temps).
  const after=[field({id:'ed-name',value:'Coupe 2027',defaultValue:'Coupe 2027'}),field({id:'ed-summary',value:'x',defaultValue:'x'}),field({id:'ed-public',type:'checkbox'}),field({id:'ed-date',value:'2027-02-03',defaultValue:'2027-02-03'})];
  sandbox.__root=rootOf(after);sandbox.__state=state;
  assert.equal(vm.runInContext('restoreAdminForm(__root,__state)',sandbox),2);
  assert.equal(after[0].value,'Coupe 2027 bis');assert.equal(after[0].focused,true);assert.deepEqual(after[0].sel,[4,4]);
  assert.equal(after[2].checked,true);
  assert.equal(after[3].value,'2027-02-03');
  // Éditeur modifié : changer d'onglet demande confirmation ; refus = on reste.
  sandbox.document.getElementById=id=>id==='adm-ev-panel-editor'?rootOf([field({id:'ed-name',value:'A',defaultValue:'B'})]):getElementById(id);
  vm.runInContext("adminAuth=true;page='admin';adminTab='events';eventsSubTab='editor'",sandbox);
  let asked=0;sandbox.confirm=()=>{asked++;return false;};
  vm.runInContext("adminTabs('globalexc')",sandbox);
  assert.equal(asked,1);assert.equal(vm.runInContext('adminTab',sandbox),'events');
  vm.runInContext("openEventsSubTab('catalog')",sandbox);
  assert.equal(asked,2);assert.equal(vm.runInContext('eventsSubTab',sandbox),'editor');
  sandbox.confirm=()=>{asked++;return true;};
  vm.runInContext("adminTabs('globalexc')",sandbox);
  assert.equal(vm.runInContext('adminTab',sandbox),'globalexc');
  // Recherche dans Exclusions globales, sans redessiner l'écran.
  assert.match(vm.runInContext('renderGlobalExclusions()',sandbox),/filterAdminRows\(this,'tbody tr'\)/);
  const rows=[{textContent:'Alice Team A',hidden:false},{textContent:'Bob Team B',hidden:false}],count={textContent:''};
  sandbox.__input={value:'bob',closest:()=>({querySelectorAll:()=>rows,querySelector:()=>count})};
  vm.runInContext("filterAdminRows(__input,'tbody tr')",sandbox);
  assert.deepEqual(rows.map(r=>r.hidden),[true,false]);assert.equal(count.textContent,'1 résultat');
  // Textes à jour : plus de Render / Neon / GitHub Pages.
  assert.doesNotMatch(siteSource,/Render\/Neon|GitHub Pages|variables d'environnement Render/);
});

test('Administration : messages et questions dans la page, repli sur les fenêtres sans page réelle', async () => {
  const {sandbox}=makeBrowser();
  const adminSrc=fs.readFileSync(path.join(root,'assets/site-admin.js'),'utf8');
  // Plus aucun alert()/prompt() direct dans le code d'administration, hors repli.
  assert.equal((adminSrc.match(/(?<![\w.$])alert\(/g)||[]).length,1);
  assert.equal((adminSrc.match(/(?<![\w.$])prompt\(/g)||[]).length,2);
  const alerts=[];sandbox.alert=m=>alerts.push(m);
  vm.runInContext("adminNotice('❌ Erreur test')",sandbox);
  assert.deepEqual(alerts,['❌ Erreur test']);
  assert.equal(vm.runInContext("adminNoticeKind('❌ Erreur')",sandbox),'error');
  assert.equal(vm.runInContext("adminNoticeKind('Ajustement enregistré.')",sandbox),'ok');
  // Repli : un champ masqué (when) n'est pas demandé, nullOk vaut vide, Annuler sur un champ obligatoire annule tout.
  const asked=[];const answers=['Nom','',null];
  sandbox.prompt=(label,def)=>{asked.push([label,def]);return answers.shift();};sandbox.confirm=()=>false;
  sandbox.__form=await vm.runInContext(`adminForm({title:'T',fields:[{key:'name',label:'Nom',required:true},{key:'slug',label:'Id',value:v=>v.name.toLowerCase()},{key:'on',label:'Activer',type:'checkbox'},{key:'n',label:'Nombre',when:v=>v.on},{key:'x',label:'Bonus',nullOk:true}]})`,sandbox);
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(__form)',sandbox)),{name:'Nom',slug:'',on:false,n:'',x:''});
  assert.equal(asked[1][1],'nom');assert.equal(asked.length,3);
  sandbox.prompt=()=>null;
  assert.equal(await vm.runInContext(`adminAsk('Titre ?','a')`,sandbox),null);
});

test('Après la course : Commission sans dossier, délai encore ouvert puis passé', () => {
  const {sandbox}=makeBrowser();
  const steps=now=>JSON.parse(vm.runInContext(`JSON.stringify(afterRaceSteps({item:{date:'2026-10-07',number:1,imported:true,round:{sessions:[{type:'RACE'}]}},slug:'x',
    commission:{catalog:[{slug:'x',rounds:[{roundIndex:0,date:'2026-10-07',protestDeadline:'2026-10-09T21:00:00.000Z'}]}],cases:[]},now:${now}}))`,sandbox));
  assert.equal(steps(Date.parse('2026-10-08T12:00:00Z')).find(s=>s.id==='commission').state,'open');
  assert.equal(steps(Date.parse('2026-10-10T12:00:00Z')).find(s=>s.id==='commission').state,'done');
  const none=JSON.parse(vm.runInContext(`JSON.stringify(afterRaceSteps({item:{date:'2026-10-07',number:1,imported:true,round:{sessions:[{type:'RACE'}]}},slug:'x',commission:{catalog:[],cases:[]}}))`,sandbox));
  assert.equal(none.find(s=>s.id==='commission').state,'none');
});

test('Règlement structuré : formats de manche en liste (ajout, suppression, affichage public et mobile)',async()=>{
  const {sandbox,getElementById}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("adminAuth=true;adminToken=true",sandbox);
  const old=vm.runInContext("renderStructuredFormatRows(structuredInitialFormats({standard:'2 × 25 minutes',long:'Aucune'}))",sandbox);
  assert.match(old,/id="sr-format-count" value="1"/,'ancien règlement : un seul format quand la manche longue vaut Aucune');assert.doesNotMatch(old,/Supprimer/,'le dernier format ne peut pas être supprimé');
  const three=vm.runInContext("renderStructuredFormatRows(structuredInitialFormats({formats:['3 × 20 minutes','2 × 30 minutes','1 × 1 heure']}))",sandbox);
  assert.match(three,/value="3"/);assert.match(three,/Format 3/);assert.equal((three.match(/removeStructuredFormat\(/g)||[]).length,3);
  const set=(id,v)=>{getElementById(id).value=v;};
  set('sr-format-count','2');set('sr-format-0','3 × 20 minutes');set('sr-format-1','2 × 30 minutes');
  vm.runInContext('addStructuredFormat()',sandbox);
  assert.match(getElementById('sr-formats-rows').innerHTML,/Format 3/);
  set('sr-format-count','3');set('sr-format-2','custom');set('sr-format-2-custom','1 h 00');
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(readStructuredFormats())',sandbox)),['3 × 20 minutes','2 × 30 minutes','1 h 00']);
  vm.runInContext('removeStructuredFormat(1)',sandbox);
  assert.doesNotMatch(getElementById('sr-formats-rows').innerHTML,/2 × 30 minutes" selected/);
  const rows=JSON.parse(vm.runInContext("JSON.stringify(structuredRulesRows({slug:'x',kind:'championship',data:{eventInfo:{car:'Escort',sportingStructured:{formats:['3 × 20 minutes','2 × 30 minutes','1 h 00'],standard:'3 × 20 minutes',long:'2 × 30 minutes'}}}},{car:'Escort'},pointsConfig()))",sandbox));
  assert.equal(rows.find(r=>r.label==='Manche').value,'3 × 20 minutes · 2 × 30 minutes · 1 h 00');
  const mobile=require('../mobile/mobile');
  const html=mobile.eventDetail({slug:'x',name:'X',kind:'championship',points_config:{},data:{sessions:[],eventInfo:{car:'Escort',sportingStructured:{formats:['3 × 20 minutes','2 × 30 minutes','1 h 00']}}}});
  assert.match(html,/3 × 20 minutes · 2 × 30 minutes · 1 h 00/);assert.doesNotMatch(html,/Longue :/);
});

test('Affiche : deuxième affiche à côté, taille et position réglables',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  const png='data:image/png;base64,iVBORw0KGgo=';
  vm.runInContext(`eventContext.data.posterImage='${png}';delete eventContext.data.posterImage2;delete eventContext.data.posterLayout`,sandbox);
  const single=vm.runInContext('renderEventPosterBlock()',sandbox);
  assert.match(single,/width:100%;margin-left:auto;margin-right:auto/);assert.doesNotMatch(single,/event-poster-duo/);
  vm.runInContext(`eventContext.data.posterImage2='${png}';eventContext.data.posterLayout={size:70,align:'left',side:'left'}`,sandbox);
  const duo=vm.runInContext('renderEventPosterBlock()',sandbox);
  assert.match(duo,/event-poster-duo/);assert.match(duo,/width:70%;margin-left:0;margin-right:auto/);assert.match(duo,/event-poster-row rev/);
  assert.equal((duo.match(/<img /g)||[]).length,2);
  assert.deepEqual(JSON.parse(vm.runInContext("JSON.stringify(eventPosterLayout({data:{posterLayout:{size:5,align:'x',side:'y'}}}))",sandbox)),{size:30,align:'center',side:'right'});
  vm.runInContext("eventContext.data.posterImage2='javascript:alert(1)'",sandbox);
  assert.doesNotMatch(vm.runInContext('renderEventPosterBlock()',sandbox),/event-poster-duo/,'une source non sûre est ignorée');
});

test('Format par manche : affiché au calendrier (PC et mobile) et conservé par la sauvegarde des résultats',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("eventContext.data.roundFormats={'2027-02-10':'3 × 20 minutes'};eventContext.data.posterLayout={size:80};eventContext.data.rankRanking={enabled:true};eventContext.data.posterImage2='data:image/png;base64,iVBORw0KGgo='",sandbox);
  assert.equal(vm.runInContext("roundFormatFor('2027-02-10T20:00:00')",sandbox),'3 × 20 minutes');
  assert.equal(vm.runInContext("roundFormatFor('2027-02-11')",sandbox),'');
  vm.runInContext("customCalendar={'2027-02-10':[{track:'spa_1970'}]}",sandbox);
  vm.runInContext("page='event';render()",sandbox);
  assert.match(vm.runInContext("document.getElementById('app').innerHTML",sandbox),/3 × 20 minutes · Programmée/);
  vm.runInContext("adminToken=true;adminAuth=true",sandbox);
  await vm.runInContext('saveRemote()',sandbox);
  const data=JSON.parse(vm.runInContext('JSON.stringify(eventContext.data)',sandbox));
  assert.equal(data.roundFormats['2027-02-10'],'3 × 20 minutes');assert.equal(data.posterLayout.size,80);assert.equal(data.rankRanking.enabled,true);assert.ok(data.posterImage2);
  const mobile=require('../mobile/mobile');
  const html=mobile.eventDetail({slug:'x',name:'X',kind:'championship',points_config:{},data:{sessions:[],customCalendar:{'2027-02-10':[{track:'spa_1970'}]},roundFormats:{'2027-02-10':'3 × 20 minutes'},eventInfo:{}}});
  assert.match(html,/3 × 20 minutes/);
});

test('Calendrier : circuit choisi dans le catalogue et date modifiable',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("adminAuth=true;adminToken=true;customCalendar=null;localModsCatalog={scannedAt:'2026-12-22',tracks:[{id:'zandvoort_1975',trackId:'zandvoort_1975',layoutId:'',name:'Zandvoort 1975',country:'Pays-Bas',length:'4.2 km'}]};eventContext.data.roundFormats={}",sandbox);
  let answers=['2027-02-10','zandvoort_1975','3 × 20 minutes'];sandbox.prompt=()=>answers.shift()??null;
  await vm.runInContext('addRound()',sandbox);
  const entry=JSON.parse(vm.runInContext("JSON.stringify(calendarRoundTracks(customCalendar['2027-02-10']))",sandbox));
  assert.equal(entry[0].trackName,'Zandvoort 1975','le nom du catalogue est repris');
  assert.equal(vm.runInContext("roundFormatFor('2027-02-10')",sandbox),'3 × 20 minutes');
  answers=['2027-02-17'];await vm.runInContext("movePlannedRound('2027-02-10')",sandbox);
  assert.equal(vm.runInContext("!!customCalendar['2027-02-10']",sandbox),false);
  assert.equal(vm.runInContext("calendarRoundTracks(customCalendar['2027-02-17'])[0].trackId",sandbox),'zandvoort_1975');
  assert.equal(vm.runInContext("roundFormatFor('2027-02-17')",sandbox),'3 × 20 minutes','le format suit la date');
});

test('Calendrier : nom de manche affiché (PC, admin, mobile), conservé et déplacé avec la date',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("adminAuth=true;adminToken=true;customCalendar={'2027-02-10':[{track:'zandvoort_1975'}]};eventContext.data.roundNames={'2027-02-10':'Grand Prix des Pays-Bas'}",sandbox);
  vm.runInContext("page='event';render()",sandbox);
  assert.match(vm.runInContext("document.getElementById('app').innerHTML",sandbox),/Grand Prix des Pays-Bas/);
  await vm.runInContext('saveRemote()',sandbox);
  assert.equal(vm.runInContext("eventContext.data.roundNames['2027-02-10']",sandbox),'Grand Prix des Pays-Bas');
  sandbox.prompt=()=> '2027-02-24';await vm.runInContext("movePlannedRound('2027-02-10')",sandbox);
  assert.equal(vm.runInContext("roundNameFor('2027-02-24')",sandbox),'Grand Prix des Pays-Bas');
  const mobile=require('../mobile/mobile');
  const html=mobile.eventDetail({slug:'x',name:'X',kind:'championship',points_config:{},data:{sessions:[],customCalendar:{'2027-02-10':[{track:'zandvoort_1975'}]},roundNames:{'2027-02-10':'Grand Prix des Pays-Bas'},eventInfo:{}}});
  assert.match(html,/Grand Prix des Pays-Bas/);
});

test('Calendrier : fiche Circuit sans manche listée et supprimable, retirée avec sa manche',async()=>{
  const {sandbox}=makeBrowser();await new Promise(resolve=>setImmediate(resolve));
  sandbox.confirm=()=>true;
  vm.runInContext("adminAuth=true;adminToken=true;sessions.length=0;customCalendar={'2027-03-03':[{track:'spa_1970'}]};eventContext.data.circuitRounds=[{name:'Zandvoort 1975',trackId:'zandvoort_1975',round:1,label:'M1',date:'2027-02-10'},{name:'Spa 1970',trackId:'spa_1970',round:2,label:'M2',date:'2027-03-03'}]",sandbox);
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(orphanCircuitFiches().map(o=>o.row.name))',sandbox)),['Zandvoort 1975']);
  vm.runInContext("adminTab='rounds';page='admin';render()",sandbox);
  vm.runInContext('removeCircuitFiche(orphanCircuitFiches()[0].index)',sandbox);
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(eventContext.data.circuitRounds.map(r=>r.name))',sandbox)),['Spa 1970']);
  vm.runInContext("removePlannedRound('2027-03-03')",sandbox);
  assert.equal(vm.runInContext('(eventContext.data.circuitRounds||[]).length',sandbox),0,'la fiche part avec sa manche');
});

test('Calendrier : chaque circuit ajouté à une manche reçoit sa fiche Circuit',async()=>{
  const imported=[];
  const {sandbox}=makeBrowser(undefined,(url,opts)=>{
    if(url==='/api/admin/circuits/import-local'&&opts.method==='POST'){const b=JSON.parse(opts.body);imported.push(b.trackId);return response({round:{id:'local:'+b.date+':'+b.trackId,name:b.trackId.toUpperCase(),trackId:b.trackId,date:b.date}});}
  });
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("adminAuth=true;adminToken=false;backendMulti=true;currentSlug=currentSlug||'x';sessions.length=0;customCalendar={'2027-03-10':[{track:'rj_goodwood_circuit'}]};eventContext.data.circuitRounds=[{id:'local:2027-03-10:rj_goodwood_circuit',name:'Goodwood',trackId:'rj_goodwood_circuit',round:3,label:'M3',date:'2027-03-10'}];localModsCatalog={scannedAt:'2026-12-22',tracks:[{id:'thruxton',trackId:'thruxton',layoutId:'',name:'Thruxton'}]}",sandbox);
  sandbox.prompt=()=> 'thruxton';
  await vm.runInContext("addCircuitToPlannedRound('2027-03-10')",sandbox);
  assert.deepEqual(imported,['thruxton']);
  const rows=JSON.parse(vm.runInContext('JSON.stringify(eventContext.data.circuitRounds.map(r=>[r.trackId,r.round]))',sandbox));
  assert.deepEqual(rows,[['rj_goodwood_circuit',3],['thruxton',3]],'la 2e fiche rejoint la même manche');
});

test('Calendrier : le bouton ↻ relit une fiche Circuit et dit pourquoi elle reste partielle',async()=>{
  const notices=[];
  const {sandbox}=makeBrowser(undefined,(url,opts)=>{
    if(url==='/api/admin/circuits/import-local'&&opts.method==='POST')return response({error:'Circuit absent du PC serveur : laguna60s'},404);
  });
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("adminAuth=true;adminToken=false;backendMulti=true;currentSlug=currentSlug||'x';customCalendar={'2027-04-07':[{track:'a'},{track:'laguna60s'}]}",sandbox);
  sandbox.adminNotice=m=>notices.push(m);
  vm.runInContext('adminNotice=globalThis.adminNotice',sandbox);
  await vm.runInContext("reimportCalendarFiche('2027-04-07',1)",sandbox);
  assert.match(notices.join('\n'),/laguna60s : Circuit absent du PC serveur/);
});

test('Calendrier : un format par circuit dans une manche à plusieurs circuits',async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("eventContext={slug:'x',name:'X',kind:'open',pointsConfig:{},data:{customCalendar:{'2027-03-10':[{trackId:'rj_goodwood',trackName:'Goodwood'},{trackId:'thruxton',trackName:'Thruxton'}]},roundFormats:{'2027-03-10':'Sprint'},trackFormats:{'2027-03-10|thruxton/':'Endurance'}}}",sandbox);
  assert.equal(vm.runInContext("trackFormatFor('2027-03-10','thruxton','')",sandbox),'Endurance');
  assert.equal(vm.runInContext("trackFormatFor('2027-03-10','rj_goodwood','')",sandbox),'Sprint');
  assert.equal(vm.runInContext("roundFormatSummary('2027-03-10')",sandbox),'Goodwood : Sprint · Thruxton : Endurance');
  vm.runInContext("eventContext.data.trackFormats={}",sandbox);
  assert.equal(vm.runInContext("roundFormatSummary('2027-03-10')",sandbox),'Sprint');
});

test('Calendrier : la fiche d’un circuit remplacé dans sa manche disparaît',async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const f=(t,n)=>({id:'local:2027-01-21:'+t,round:3,label:'M3',name:n,trackId:t,localTrackId:t,date:'2027-01-21',status:'upcoming'});
  vm.runInContext(`eventContext={slug:'x',name:'X',kind:'open',pointsConfig:{},data:{circuitRounds:${JSON.stringify([f('pt_bihoku_highland','Bihoku Highland'),f('vdc_bikernieki','VDC Bikernieki 2022')])}}};customCalendar={'2027-01-21':[{trackId:'vdc_bikernieki',trackName:'VDC Bikernieki 2022'}]};eventContext.data.customCalendar=customCalendar;currentSlug='x';sessions.length=0;circuitsCache=null;circuitsError=''`,sandbox);
  await vm.runInContext('circuitsData()',sandbox);
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(circuitsCache.rounds.map(r=>r.name))',sandbox)),['VDC Bikernieki 2022']);
  vm.runInContext('adminAuth=true;adminToken=false',sandbox);
  await vm.runInContext('loadAdminCode()',sandbox);
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(orphanCircuitFiches().map(o=>o.row.name))',sandbox)),['Bihoku Highland']);
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(adminSheetRounds(eventContext.data).map(r=>r.name))',sandbox)),['VDC Bikernieki 2022']);
});

test('« C’est moi » : choix partagé avec le mobile, mis en avant et effaçable',async()=>{
  const {sandbox}=makeBrowser();
  await new Promise(resolve=>setImmediate(resolve));
  const run=code=>vm.runInContext(code,sandbox);
  run("localStorage.removeItem('gdsp_my_driver')");
  assert.equal(run('myDriverHome()'),'');assert.equal(run("myDriverMark('a')"),'');
  assert.match(run("myDriverButton('a','<b>Al</b>')"),/data-name="&lt;b&gt;Al[^>]*aria-pressed="false"[^>]*>☆ C’est moi/);
  sandbox.btn={dataset:{pid:'a',name:'<b>Al</b>'},setAttribute(k,v){this[k]=v;}};
  run('toggleMyDriver(btn)');
  assert.deepEqual(JSON.parse(run("localStorage.getItem('gdsp_my_driver')")),{id:'a',name:'<b>Al</b>'},'même format que l’application mobile');
  assert.equal(sandbox.btn['aria-pressed'],'true');assert.match(run("myDriverMark('a')"),/MOI/);assert.equal(run("myDriverMark('b')"),'');
  assert.match(run('myDriverHome()'),/&lt;b&gt;Al/);assert.doesNotMatch(run('myDriverHome()'),/<b>Al/);
  run('toggleMyDriver(btn)');assert.equal(run('readMyDriver()'),null);assert.match(sandbox.btn.textContent,/C’est moi/);
  run("localStorage.setItem('gdsp_my_driver','{abîmé')");assert.equal(run('readMyDriver()'),null);
  run("localStorage.removeItem('gdsp_my_driver')");
});
