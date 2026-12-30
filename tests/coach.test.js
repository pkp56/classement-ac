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
  const html=widget.coachView(c);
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

test('coach : les textes venant des résultats sont échappés',()=>{
  const drivers=field();drivers[3].name='<img src=x onerror=1>';drivers[4].base=[30800,30800,31000];
  const c=coachFor([{...cup([race('2026-12-17T21:00:00+01:00',drivers)]),name:'<b>Coupe</b>'}],ME,{now:Date.parse('2026-12-30')});
  const html=widget.coachView(c)+widget.loginView({name:'"><script>',steamId:''},'<img>');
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
