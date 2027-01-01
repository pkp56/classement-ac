'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const express=require('express');
const {coachFor}=require('../tools/coach/engine');
const {mountCommissionRoutes}=require('../tools/commission/api');
const {pseudonymizeGuid}=require('../tools/commission/store');
const {createPollStore}=require('../tools/round-polls/store');
const widget=require('../assets/coach');
const {ADVICE,situation,createNotebook}=require('../tools/coach/advice');

const steamId='76561190000000001',ME=pseudonymizeGuid(steamId);
const T0=1790000000;
// Course de 10 tours : base = [s1,s2,s3] par pilote, extra = {tour: ms perdues dans le secteur 1}.
function race(date,drivers,{events=[],track='spa'}={}){
  const laps=[],results=[];
  for(const d of drivers){
    let at=T0,total=0;
    for(let n=1;n<=10;n++){
      const sectors=[d.base[0]+(n===1?d.first||0:0)+(d.extra?.[n]||0)+(n%3)*40,d.base[1],d.base[2]],time=sectors.reduce((a,b)=>a+b,0);
      at+=time/1000;total+=time;laps.push({id:d.id,time,sectors,cuts:0,timestamp:at});
    }
    results.push({id:d.id,name:d.name,grid:d.grid,laps:10,time:total,best:Math.min(...laps.filter(l=>l.id===d.id).map(l=>l.time))});
  }
  results.sort((a,b)=>a.time-b.time);
  return {type:'RACE',date,track,results,laps,events};
}
const field=(mine={})=>[
  {id:'a',name:'Ana',grid:3,first:1000,base:[30000,30000,30000]},
  {id:'b',name:'Bob',grid:2,first:2000,base:[30100,30100,30200]},
  {id:'c',name:'Cat',grid:4,first:3000,base:[30300,30300,30300]},
  {id:'d',name:'Dan',grid:5,first:3500,base:[30600,30600,30600]},
  {id:ME,name:'Élodie B',grid:1,first:4000,base:[30050,30050,30500],...mine}
];
// Deux chocs contre le même mur (tours 4 et 7), dans le secteur 1.
const wallAt=n=>({type:'COLLISION_WITH_ENV',a:'Élodie B',aid:ME,speed:60,timestamp:T0+4+90.64*(n-1)+(n>4?20:0)+5,WorldPosition:{X:100+n,Z:50}});
const crash=()=>race('2026-12-17T21:00:00+01:00',field({extra:{4:20000,7:20000}}),{events:[wallAt(4),wallAt(7)]});
const cup=(sessions,extra={})=>({slug:'cup',name:'Coupe',kind:'cup',points_config:{},data:{sessions,...extra}});

test('coach : tours perdus sur un choc, même endroit, secteur et place estimée',()=>{
  const c=coachFor([cup([crash()])],ME,{now:Date.parse('2026-12-30'),name:'Élodie B'});
  const r=c.races[0];
  assert.deepEqual(r.slow.map(x=>[x.lap,x.cause,x.sector]),[[4,'wall',1],[7,'wall',1]]);
  assert.ok(Math.abs(r.incidentLoss-40000)<300,String(r.incidentLoss));
  assert.deepEqual(r.spot,{laps:[4,7],sector:1});
  assert.equal(r.position,5);assert.equal(r.start,-3);assert.equal(r.without,3);
  assert.match(c.title,/^Tu as le rythme\. Ce sont les sorties dans le mur/);
  assert.match(c.summary,/40 secondes.*3e place/);
  assert.equal(c.goals[0].key,'incidents');assert.ok(c.goals.some(g=>g.key==='start'));assert.ok(c.goals.length<=3);
  const worst=[...r.sectors.list].sort((a,b)=>b.loss-a.loss)[0];
  assert.equal(worst.number,3);assert.equal(Math.round(worst.loss),500);
  assert.match(c.exercise.title,/secteur 3/);
});

test('coach : un arrêt au stand sans choc n’est pas compté comme un incident',()=>{
  const c=coachFor([cup([race('2026-12-17T21:00:00+01:00',field({extra:{5:40000}}))])],ME,{now:Date.parse('2026-12-30')});
  assert.equal(c.races[0].slow[0].cause,'');assert.equal(c.races[0].incidentLoss,0);
  assert.ok(!c.goals.some(g=>g.key==='incidents'));
  assert.match(widget.coachView(c),/aucun choc enregistré/);
});

test('coach : objectifs vérifiés à la course suivante, prochaine manche et course sans secteurs',()=>{
  const clean=race('2026-12-24T21:00:00+01:00',field({first:0}),{track:'monza'});
  for(const l of clean.laps)delete l.sectors;
  const next=cup([],{customCalendar:{'2027-01-07':{track:'spa',layout:'',trackName:'Spa 1966'}},ahEntrants:[{name:'élodie b'}]});
  const soon={...cup([],{customCalendar:{'2027-01-02':{track:'imola',trackName:'Imola'}}}),slug:'autre'};
  const c=coachFor([cup([crash(),clean]),{...next,slug:'suite'},soon],ME,{now:Date.parse('2026-12-30'),name:'Élodie B'});
  assert.equal(c.day.track,'Monza');assert.equal(c.reviewDay,'2026-12-17');
  assert.equal(c.review.find(r=>/choc/.test(r.title)).met,true);
  assert.equal(c.races[0].sectors,null);assert.equal(c.exercise,null);
  assert.equal(c.next.track,'Spa 1966');assert.equal(c.next.entered,true,'l’événement où il est inscrit passe avant');
  assert.equal(c.next.seen,1);
  const html=widget.coachView(c)+widget.nextView(c,null)+widget.generalView(null,c);
  assert.match(html,/Tes objectifs précédents/);assert.match(html,/Course après course/);
  assert.doesNotMatch(html,/Secteur \d/);assert.match(html,/Spa 1966, 7 janvier/);assert.doesNotMatch(html,/undefined|NaN|null/);
});

test('coach : événements masqués, sans poids ou sans course ignorés',()=>{
  const now=Date.parse('2026-12-30');
  assert.equal(coachFor([cup([crash()],{_deleted:true})],ME,{now}).empty,true);
  assert.equal(coachFor([{...cup([crash()]),kind:'trackday'}],ME,{now}).empty,true);
  assert.equal(coachFor([cup([crash()])],'inconnu',{now}).empty,true);
  assert.match(widget.coachView({empty:true}),/Aucune course/);
});

test('coach : chaque pilote connecté (nom + SteamID64) ne reçoit que son bilan',async t=>{
  let loads=0,fail=false;const ev=cup([crash()]);
  const app=express();app.use(express.json());
  mountCommissionRoutes(app,{env:{JWT_SECRET:'x'.repeat(40)},getCommissionStore:async()=>null,saveEventData:async()=>null,
    loadFullEvents:async()=>{loads++;if(fail)throw new Error('base arrêtée');return [ev];},pollStore:createPollStore(),loadEvent:async()=>null});
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const base=`http://127.0.0.1:${server.address().port}`,me=(cookie='')=>fetch(base+'/api/coach/me?id=a',{headers:{cookie}});
  const anon=await me();assert.deepEqual(await anon.json(),{authenticated:false});assert.equal(anon.headers.get('cache-control'),'no-store');
  const login=await fetch(base+'/api/round-polls/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'elodie b',steamId})});
  const cookie=login.headers.getSetCookie()[0].split(';')[0];
  assert.deepEqual(await (await me(cookie+'x')).json(),{authenticated:false},'jeton modifié refusé');
  loads=0;fail=true;assert.equal((await me(cookie)).status,503);
  fail=false;loads=0;
  const [a,b]=await Promise.all([me(cookie),me(cookie)]).then(l=>Promise.all(l.map(r=>r.json())));
  assert.equal(a.pilot.id,ME);assert.equal(a.coach.races[0].position,5);assert.deepEqual(a,b);assert.equal(loads,1,'une seule lecture des événements');
});

test('coach : historique, soirée rouverte telle qu’elle était et bilan général',async t=>{
  const {mountCoachRoutes}=require('../tools/coach/api');
  const dates=['2026-11-05','2026-11-12','2026-11-19'],sessions=dates.map(d=>({...crash(),date:d+'T21:00:00+01:00'}));
  const events=[{...cup(sessions),name:'<b>Coupe</b>'}],corner=(loss,speed)=>({loss,speed});
  const app=express();let who={ok:false};
  mountCoachRoutes(app,{loadFullEvents:async()=>events,resolvePilotAuth:()=>who,corners:()=>({get:async()=>({status:'none'})})});
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const get=async p=>{const r=await fetch(`http://127.0.0.1:${server.address().port}/api/coach/${p}`);return [r.status,await r.json()];};
  for(const p of ['history','evening','corners'])assert.deepEqual(await get(p),[200,{authenticated:false}],p);
  who={ok:true,driverId:ME,name:'Élodie B'};
  const [,h]=await get('history');
  assert.deepEqual(h.evenings.map(e=>e.day.date.slice(0,10)),dates);assert.equal(h.building,false);assert.equal(h.evenings[0].goals,0);assert.ok(h.evenings[1].goals>0);
  const [,first]=await get('evening?key='+encodeURIComponent(h.evenings[0].key)),[,last]=await get('evening');
  // Même bilan que si les courses suivantes n'avaient pas eu lieu.
  const alone=coachFor([{...cup(sessions.slice(0,1)),name:'<b>Coupe</b>'}],ME,{});
  assert.deepEqual(first.coach,JSON.parse(JSON.stringify({...alone,next:null})));assert.equal(last.coach.follow.length,3);
  assert.equal((await get('evening?key=x'))[0],404);
  assert.deepEqual([h.general.status,h.general.races,h.general.bad[0].key,h.general.priority.title],['ready',3,'incidents','Finir sans choc']);
  const {generalFor}=require('../tools/coach/general'),race=(loss,x={})=>({laps:20,incidentLoss:loss,consistency:900,fieldConsistency:800,start:-1,...x});
  const g=generalFor([{day:dates[0],track:'<i>A',races:[race(30000),race(0)],corners:[{status:'ready',total:2,corners:[corner(.3,60),corner(.3,70),corner(.1,120)]}]},
    {day:dates[1],track:'B',races:[race(20000),race(0)],corners:[{status:'none'},{status:'ready',total:1,corners:[corner(.3,60),corner(.1,120),corner(.1,130)]}]}]);
  assert.deepEqual(g.good.map(x=>x.key),['trend','class']);assert.deepEqual(g.bad.map(x=>x.key),['incidents','regularity','start']);
  assert.equal(g.title,'Tu progresses en vitesse. Les chocs te coûtent le plus.');assert.match(g.priority.text,/autant que 25 tours/);
  assert.equal(generalFor([]).status,'short');
  const html=widget.generalView(g,last.coach)+widget.historyView(h.evenings)+widget.generalView(generalFor([]),{empty:true})+widget.nextView({empty:true,next:null},{status:'none'});
  assert.match(html,/&lt;i&gt;A/);assert.doesNotMatch(html,/<i>A|<b>Coupe|NaN|undefined|null/);
});

test('coach : les textes venant des résultats sont échappés',()=>{
  const drivers=field();drivers[3].name='<img src=x onerror=1>';drivers[4].base=[30800,30800,31000];
  const c=coachFor([{...cup([race('2026-12-17T21:00:00+01:00',drivers)]),name:'<b>Coupe</b>'}],ME,{now:Date.parse('2026-12-30')});
  const html=widget.coachView(c)+widget.nextView(c,{status:'short',track:'<img>',bestLap:90000,need:3,done:1})+widget.loginView({name:'"><script>',steamId:''},'<img>');
  assert.match(html,/&lt;img/);assert.doesNotMatch(html,/<img|<script|<b>Coupe/);
  assert.match(widget.wrap('a"b','<p>fiche</p>'),/data-coach="a&quot;b"/);
});

test('coach : 52 conseils, codes uniques, une situation pour chaque objectif',()=>{
  const codes=Object.values(ADVICE).flatMap(l=>Object.keys(l));
  assert.equal(codes.length,52);assert.equal(new Set(codes).size,52);
  const day=(hits,extra={})=>[{slow:hits.map(([lap,cause,lost])=>({lap,cause,lost})),incidentLoss:hits.reduce((a,h)=>a+(h[1]?h[2]:0),0),spot:null,...extra}];
  const of=(...a)=>situation('incidents',day(...a));
  assert.equal(of([[4,'wall',9000],[7,'wall',9000]],{spot:{laps:[4,7]}}),'wallSameSpot');
  assert.equal(of([[4,'wall',9000]]),'wallSingle');
  assert.equal(of([[4,'contact',6000],[5,'wall',9000]]),'wallAgain');
  assert.equal(of([[2,'contact',9000]]),'contactEarly');
  assert.equal(of([[8,'contact',9000],[2,'contact',4000]]),'contactLate');
  assert.equal(of([[2,'contact',9000],[4,'contact',5000],[8,'contact',5000]]),'contactMany');
  for(const [grid,want] of [[4,'startFront'],[6,'startMiddle'],[9,'startBack']])assert.equal(situation('start',[{start:-3,grid,count:12}]),want);
  assert.equal(situation('regularity',day([[4,'',9000]])),'regularity','un seul arrêt au stand ne suffit pas');
  assert.equal(situation('regularity',day([[4,'',9000],[8,'',9000]])),'regularitySlowLaps');
});

test('coach : le conseil change d’une course à l’autre et reste le même entre deux visites',()=>{
  const dates=['2026-11-05','2026-11-12','2026-11-19','2026-11-26','2026-12-03'];
  const run=n=>coachFor([cup(dates.slice(0,n).map(d=>({...crash(),date:d+'T21:00:00+01:00'})))],ME,{now:Date.parse('2026-12-30')}).goals.find(g=>g.key==='incidents');
  const codes=dates.map((_,i)=>run(i+1).code);
  assert.deepEqual([...codes.slice(0,4)].sort(),['M1','M2','M3','M4'],'toute la liste avant de recommencer');
  assert.equal(codes[4],codes[0]);assert.equal(run(3).code,codes[2]);
  assert.equal(run(1).how,ADVICE.wallSameSpot[codes[0]]);
  // Sans secteurs, pas de conseil qui parle d'un secteur.
  for(const seed of ['a','b','c','d','e'])assert.notEqual(createNotebook(seed)('pace',[{sectors:null}]).code,'V2');
});

// Circuit de 1 200 m avec deux virages (creux de vitesse à 400 et 900 m), une image toutes les 20 ms.
const {analyzeCars,speedDips,createCornerStore,buildCorners}=require('../tools/coach/corners');
const {cornersFor,lapError}=require('../tools/coach/corner-advice');
function drive({laps=6,slow=[80,60],brakes=[true,true],jump=0}={}){
  const R=1200/(2*Math.PI),out=[];let s=1100,clock=20000;
  for(let lap=0;lap<=laps+1;){
    const near=[400,900].map(a=>Math.abs(s-a)),k=near[0]<near[1]?0:1,d=[400,900][k]-s,pull=Math.max(0,1-Math.abs(d)/100),v=130-(130-slow[k])*pull,off=pull>0&&d>0;
    const a=s/R,wobble=jump&&out.length%40<3?jump:0;
    out.push(R*Math.cos(a)+wobble,R*Math.sin(a),v,off?0:1,off&&brakes[k]&&d>20?1:0,clock);
    s+=v/3.6*.02;clock+=20;if(s>=1200){s-=1200;clock=0;lap++;}
  }
  return Float32Array.from(out);
}
const driven=specs=>analyzeCars(specs.map(({name,...o})=>({name,data:drive(o)})),20);
const officialOf=(data,ids)=>({results:data.cars.map(c=>({id:ids[c.name],name:c.name})),laps:data.cars.flatMap(c=>[c.laps[0]+9000,...c.laps].map(time=>({id:ids[c.name],time})))});

test('coach, virages : trouvés tout seuls, tours exacts et conseil selon les pédales',()=>{
  const data=driven([{name:'Moi',slow:[80,60]},{name:'Vite',slow:[90,60],brakes:[false,true]},{name:'Lent',slow:[70,55]}]);
  assert.equal(data.corners.length,2);
  assert.ok(Math.abs(data.corners[0].apex-400)<8&&Math.abs(data.corners[1].apex-900)<8,JSON.stringify(data.corners));
  const session=officialOf(data,{Moi:'m',Vite:'v',Lent:'l'}),me=cornersFor(data,session,'m');
  assert.equal(me.status,'ready');assert.equal(me.field,3);
  assert.deepEqual(me.cards.map(c=>[c.n,c.rival,c.code]),[[1,'Vite','T1']]);
  assert.match(me.cards[0].why,/90 km\/h au plus lent, toi à 80/);
  assert.ok(Math.abs(me.ideal-me.bestLap)<=25,`${me.ideal} ${me.bestLap}`);
  assert.equal(cornersFor(data,session,'v').cards.length,0);
  assert.equal(cornersFor(data,session,'absent').status,'short');
  // Résultats d'une autre course : aucune mesure affichée.
  assert.equal(cornersFor(data,{...session,laps:session.laps.map(l=>({...l,time:l.time+2000}))},'m').status,'mismatch');
  const html=widget.cornersView([{course:1,...me}]);
  assert.match(html,/Un virage te coûte/);assert.match(html,/Essaie sans le frein/);assert.doesNotMatch(html,/NaN|undefined/);
  assert.match(widget.cornersView([{course:1,...cornersFor(data,session,'v')}]),/au niveau des meilleurs/);
});

test('coach, virages : choix entre tour habituel et meilleur tour',async t=>{
  // « Moi » roule d'habitude à 80 km/h dans le premier virage, une seule fois à 88.
  const car=(name,slows,brakes)=>{const parts=slows.map(s=>drive({laps:1,slow:[s,60],brakes})),data=Float32Array.from(parts.flatMap(p=>[...p]));return {name,data};};
  const data=analyzeCars([car('Moi',[80,80,80,88,80]),car('Vite',[90,90,90,90,90],[false,true])],20),session=officialOf(data,{Moi:'m',Vite:'v'});
  const r=cornersFor(data,session,'m');assert.equal(r.status,'ready');
  assert.equal(r.top.time,Math.min(...data.cars[0].laps));
  assert.ok(r.top.corners[0].loss<r.corners[0].loss-.05,`${r.top.corners[0].loss} ${r.corners[0].loss}`);
  assert.match(r.cards[0].why,/à chaque tour/);for(const c of r.top.cards)assert.doesNotMatch(c.why,/à chaque tour|presque jamais/);
  const html=widget.cornersView([{course:1,...r}]);assert.match(html,/data-coach-base="usual" aria-pressed="true"/);assert.match(html,/par tour/);
  const kept=globalThis.sessionStorage;t.after(()=>{globalThis.sessionStorage=kept;});
  globalThis.sessionStorage={getItem:k=>k==='gdsp_coach_base'?'top':null,setItem(){},removeItem(){}};
  const best=widget.cornersView([{course:1,...r}]);assert.match(best,/data-coach-base="top" aria-pressed="true"/);assert.match(best,/Ton meilleur tour propre/);assert.doesNotMatch(best,/NaN|undefined/);
  // Mesures déjà rangées, sans meilleur tour : ancien affichage, sans bouton, et recalcul en arrière-plan.
  const {top,...old}=r;assert.doesNotMatch(widget.cornersView([{course:1,...old}]),/data-coach-base|Ton meilleur tour propre/);
  const fs=require('node:fs'),path=require('node:path'),dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'coach-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let runs=0;const name='a-m1-course-1.acreplay',compute=async()=>({corners:[],cars:[runs++?{name:'x',top:{}}:{name:'x'}]}),store=createCornerStore({dir,compute,log(){}});
  fs.writeFileSync(path.join(dir,name),'x');await store.build(name);
  const first=await store.get(name);assert.equal(first.status,'ready');assert.equal(first.data.cars[0].top,undefined);
  await store.build(name);assert.ok((await store.get(name)).data.cars[0].top);assert.equal(runs,2);
});

test('coach, virages : une connexion qui saute n’est pas comparée',()=>{
  const data=driven([{name:'Moi'},{name:'<b>Saute</b>',slow:[95,75]},{name:'Vite',slow:[90,60]}]),session=officialOf(data,{Moi:'m','<b>Saute</b>':'s',Vite:'v'});
  let n=0;session.laps.forEach(l=>{if(l.id==='s')l.time+=[150,-150][n++%2];});
  const me=cornersFor(data,session,'m');
  assert.deepEqual(me.unsure,['<b>Saute</b>']);assert.ok(me.corners.every(c=>c.rival==='Vite'));
  assert.equal(cornersFor(data,session,'s').status,'unsure');
  assert.doesNotMatch(widget.cornersView([{course:1,...me}]),/<b>Saute/);
  assert.equal(lapError([70000,71000,72000],[80000,70010,71010,72010]),10);
  assert.deepEqual(speedDips([...Array(50).fill(100),98,97,96,...Array(50).fill(100)]),[],'petit ralentissement ignoré');
});

test('coach, virages : calcul en arrière-plan, gardé sur disque, refait si le replay change',async t=>{
  const fs=require('node:fs'),path=require('node:path'),dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'coach-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let runs=0;const make=()=>createCornerStore({dir,compute:async()=>({corners:[],cars:[],run:++runs}),log(){}}),store=make(),file=path.join(dir,'a-m1-course-1.acreplay');
  assert.equal((await store.get('a-m1-course-1.acreplay')).status,'none');
  fs.writeFileSync(file,'x');
  const states=await Promise.all([store.get('a-m1-course-1.acreplay'),store.get('a-m1-course-1.acreplay')]);
  assert.deepEqual(states.map(s=>s.status),['building','building']);
  await store.build('a-m1-course-1.acreplay');const kept=runs;
  assert.equal((await make().get('a-m1-course-1.acreplay')).status,'ready');assert.equal(runs,kept);
  fs.writeFileSync(file,'xyz');assert.equal((await store.get('a-m1-course-1.acreplay')).status,'building');
  // Vrai calcul, vrai fil séparé, sur un fichier qui n'est pas un replay : échec propre, sans boucle.
  await store.build('a-m1-course-1.acreplay');
  const real=createCornerStore({dir,log(){}});fs.writeFileSync(path.join(dir,'b-m1-course-1.acreplay'),'pas un replay');
  await assert.rejects(real.build('b-m1-course-1.acreplay'),/illisible/);
  assert.equal((await real.get('b-m1-course-1.acreplay')).status,'failed');
  // Replay effacé pour faire de la place : les mesures restent.
  fs.rmSync(file);assert.equal((await make().get('a-m1-course-1.acreplay')).status,'ready');
  assert.throws(()=>buildCorners(path.join(dir,'b-m1-course-1.acreplay')),/illisible/);
});

test('coach et sondages : connexion pilote possible dans un navigateur connecté en admin',()=>{
  // Session admin ouverte : le serveur refuse tout envoi sans jeton CSRF, que seul gdspAuth.fetch ajoute.
  for(const file of ['coach.js','round-poll-widget.js']){
    const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../assets',file),'utf8');
    assert.match(source,/root\.gdspAuth\.fetch\(\.\.\.a\)/,file);
    assert.doesNotMatch(source,/(?<![.\w])fetch\([^;]*method:'POST'/,file+' : envoi sans jeton admin');
  }
});
