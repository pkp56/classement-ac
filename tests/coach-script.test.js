'use strict';
/*
 * Script en ligne « GDSP Coach » (csp/gdsp_coach.lua), exécuté sous Lua avec un
 * faux jeu : un pilote tourne, le script envoie ses tours, le site les range et
 * en tire un bilan. Ne remplace pas un essai en jeu.
 */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {once}=require('node:events');
const express=require('express');
const {lua,lauxlib,lualib,to_luastring,to_jsstring}=require('fengari');
const {createLapStore,check}=require('../tools/coach/laps');
const {mountCoachRoutes}=require('../tools/coach/api');
const {pseudonymizeGuid}=require('../tools/commission/store');
const widget=require('../assets/coach');

const GUID='76561190000000001',ME=pseudonymizeGuid(GUID),OTHER='76561190000000002';
const GAME=`
script, posts, stored, drawn = {}, {}, {}, {}
status, mouse, held, wheel, message = 200, {x=0,y=0}, false, 0, nil
local strict = { __index = function(_, k) error("'"..k.."' is not a member of the struct") end }
vec2 = function(x,y) return {x=x,y=y} end
rgbm = function(r,g,b,m) return {r=r,g=g,b=b,m=m} end
car = setmetatable({ position={x=0,y=0,z=0}, speedKmh=0, gas=0, brake=0, lapTimeMs=0, previousLapTimeMs=0, isInPitlane=false, isInPit=false, isLapValid=true, driverName='x' }, strict)
sim = setmetatable({ raceSessionType=1, isReplayActive=false }, strict)
ac = {
  getDriverName=function() return 'Élodie "B"' end, getCarID=function() return 'lola_t290' end,
  getTrackID=function() return 'ks_test' end, getTrackLayout=function() return 'gp' end, getTrackName=function() return 'Test GP' end,
  storage=function(t) return setmetatable({}, {__index=function(_,k) if stored[k]~=nil then return stored[k] end return t[k] end, __newindex=function(_,k,v) stored[k]=v end}) end,
}
web = { post=function(url,a,b,c)
  local body, cb = type(a)=='string' and a or b, type(a)=='string' and b or c
  if status==nil then waiting=cb return end
  posts[#posts+1]={url=url,body=body}
  cb(nil,{status=status})
end }
ui = {
  windowSize=function() return vec2(1920,1080) end, mousePos=function() return mouse end, mouseDown=function() return held end, mouseWheel=function() return wheel end,
  drawRectFilled=function(a,b) if not drawn.box then drawn.box={a.x,a.y,b.x,b.y} end end,
  dwriteDrawText=function(t) drawn.text=t end,
}
-- Même circuit rond de 1200 m que tests/coach.test.js : deux virages, à 400 et 900 m.
local s, clock = 1100, 20000
function drive(laps, slow1, slow2, brakes1, onFrame)
  local R, done = 1200/(2*math.pi), 0
  while done < laps do
    local k = math.abs(s-400) < math.abs(s-900) and 1 or 2
    local d = (k==1 and 400 or 900) - s
    local pull = math.max(0, 1-math.abs(d)/100)
    local v = 130-(130-(k==1 and slow1 or slow2))*pull
    local off = pull>0 and d>0
    car.position={x=R*math.cos(s/R),y=0,z=R*math.sin(s/R)}
    car.speedKmh=v; car.gas=off and 0 or 1; car.brake=(off and d>20 and (k==2 or brakes1)) and 0.7 or 0; car.lapTimeMs=clock
    if onFrame then onFrame(done, s) end
    script.update(0.008)
    s=s+v/3.6*0.008; clock=clock+8
    if s>=1200 then s=s-1200; car.previousLapTimeMs=clock; clock=0; done=done+1 end
  end
end
function draw() drawn={}; script.drawUI() end
`;
const SOURCE=fs.readFileSync(path.join(__dirname,'..','csp','gdsp_coach.lua'),'utf8');
function game({guid=GUID}={}){
  const L=lauxlib.luaL_newstate();lualib.luaL_openlibs(L);
  const run=code=>{if(lauxlib.luaL_dostring(L,to_luastring(code))!==lua.LUA_OK)throw new Error(to_jsstring(lua.lua_tostring(L,-1)));};
  const get=expr=>{run(`__r=tostring(${expr})`);lua.lua_getglobal(L,to_luastring('__r'));const v=to_jsstring(lua.lua_tostring(L,-1));lua.lua_pop(L,1);return v;};
  run(GAME);
  // Comme servi par le site : la configuration arrive APRÈS le corps du script.
  run(SOURCE+`\n__GDSP_COACH__ = { url = "https://site.test/api/coach/laps", token = "abc", guid = "${guid}" }\n`);
  const laps=()=>Array.from({length:Number(get('#posts'))},(_,i)=>JSON.parse(get(`posts[${i+1}].body`))).filter(p=>p.kind==='lap');
  return {run,get,laps};
}
const tmp=t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'laps-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};

test('script coach : tours propres envoyés, tours sales, stands et course ignorés',()=>{
  const g=game();g.run('drive(4,80,60,true)');
  const laps=g.laps();
  assert.equal(laps.length,2,'ni le tour de sortie, ni le dernier tour (chrono pas encore confirmé)');
  assert.equal(JSON.parse(g.get('posts[1].body')).name,'Élodie "B"','le premier message dit qui est connecté');
  assert.equal(g.get('posts[1].url'),'https://site.test/api/coach/laps?token=abc');
  assert.deepEqual([laps[0].guid,laps[0].name,laps[0].track,laps[0].layout,laps[0].trackName,laps[0].car,laps[0].session],[GUID,'Élodie "B"','ks_test','gp','Test GP','lola_t290','practice']);
  for(const l of laps)assert.deepEqual(check(l),{ok:true});
  assert.ok(laps[0].points.length<20000,String(laps[0].points.length));
  const count=code=>{const x=game();x.run(code);return x.laps().length;};
  assert.equal(count('drive(4,80,60,true,function(n,s) car.isLapValid = not (n==1 and s>600) end)'),1,'coupe de piste');
  assert.equal(count('drive(4,80,60,true,function(n,s) car.isInPitlane = n==1 and s>1000 end)'),1,'passage aux stands');
  assert.equal(count('drive(4,80,60,true,function(n,s) if n==1 and s>500 and s<520 then car.position={x=900,y=0,z=0} end end)'),1,'téléportation');
  assert.equal(count('sim.raceSessionType=3 drive(4,80,60,true)'),0,'course');
  assert.equal(count('sim.isReplayActive=true drive(4,80,60,true)'),0,'replay regardé en jeu');
});

test('script coach : bandeau « gdspcoach ok », déplacé, agrandi, gardé et jamais hors écran',()=>{
  const g=game(),box=()=>{g.run('draw()');return [1,2,3,4].map(i=>Number(g.get(`drawn.box[${i}]`)));};
  box();assert.equal(g.get('drawn.text'),'gdspcoach ...');
  g.run('script.update(0.02)');const a=box();assert.equal(g.get('drawn.text'),'gdspcoach ok');
  const at=(x,y,down)=>{g.run(`mouse={x=${x},y=${y}} held=${down}`);return box();};
  at(a[0]+10,a[1]+5,false);at(a[0]+10,a[1]+5,true);const b=at(a[0]-290,a[1]-395,true);at(0,0,false);
  assert.ok(Math.abs(b[0]-(a[0]-300))<1&&Math.abs(b[1]-(a[1]-400))<1,'déplacé avec la souris');
  at(b[2]-2,b[3]-2,false);at(b[2]-2,b[3]-2,true);const c=at(b[2]+58,b[3]+28,true);at(0,0,false);
  assert.ok(c[2]-c[0]>(b[2]-b[0])*1.5,'agrandi par le coin');assert.ok(Math.abs(c[0]-b[0])<1&&Math.abs(c[1]-b[1])<1,'le coin haut gauche ne bouge pas');
  assert.ok(Number(g.get('stored.scale'))>1.5);assert.deepEqual(box(),c,'position gardée');
  // Clic commencé ailleurs : le bandeau ne bouge pas.
  at(5,5,true);at(c[0]+20,c[1]+10,true);assert.deepEqual(at(c[0]+200,c[1]+90,true),c);at(0,0,false);
  g.run('wheel=1');assert.ok(at(c[0]+10,c[1]+5,false)[2]-c[0]>c[2]-c[0]);g.run('wheel=0');
  g.run('stored.x=9 stored.y=-3');const d=box();assert.ok(d[0]>=0&&d[1]>=0&&d[2]<=1920&&d[3]<=1080);
});

test('script coach : site injoignable, « ok » retiré puis tours renvoyés',()=>{
  const g=game();
  g.run('status=503 drive(3,80,60,true) draw()');assert.equal(g.get('drawn.text'),'gdspcoach ...');
  const before=g.laps();assert.ok(before.length>=1);
  g.run('status=200 drive(2,80,60,true) draw()');assert.equal(g.get('drawn.text'),'gdspcoach ok');
  const sent=g.laps();assert.ok(new Set(sent.map(l=>l.points)).size>=3);assert.ok(sent.slice(before.length).some(l=>l.points===before[0].points),'le tour refusé est renvoyé');
  const silent=game({guid:''});silent.run('drive(3,80,60,true) draw()');
  assert.equal(silent.get('#posts'),'0');assert.equal(silent.get('drawn.text'),'gdspcoach ...','sans SteamID, pas de « ok »');
});

test('coach, essais : du jeu au bilan, puis face à chaque pilote',async t=>{
  const store=createLapStore({dir:tmp(t)}),slow=game(),fast=game({guid:OTHER});
  slow.run('drive(3,80,60,true)');
  for(const l of slow.laps())assert.deepEqual(await store.add(l),{ok:true});
  let r=await store.report(ME);
  assert.deepEqual([r.status,r.done,r.need,r.track],['short',1,3,'Test GP']);
  assert.match(widget.practiceView(r),/Encore 2 tours réguliers/);
  slow.run('drive(4,80,60,true)');
  const laps=slow.laps();for(const l of laps)await store.add(l);
  assert.equal((await store.add(laps[1])).duplicate,true);
  r=await store.report(ME);
  assert.deepEqual([r.status,r.field,r.corners.length,r.cards.length],['ready',1,2,0]);
  assert.ok(Math.abs(r.ideal-r.bestLap)<60,`${r.ideal} ${r.bestLap}`);
  assert.match(widget.practiceView(r),/Personne d’autre/);
  fast.run('drive(6,92,60,false)');
  for(const l of fast.laps())await store.add({...l,name:'Rapide <b>'});
  r=await store.report(ME);
  assert.equal(r.field,2);assert.deepEqual(r.cards.map(c=>[c.n,c.rival,c.code]),[[1,'Rapide <b>','T1']]);
  assert.match(r.cards[0].why,/Tu freines ici à chaque tour\. Rapide <b> n’y freine presque jamais et passe à 92 km\/h au plus lent, toi à 8[01]/);
  const sent=JSON.stringify(r);assert.doesNotMatch(sent,/7656119/);assert.ok(!sent.includes(pseudonymizeGuid(OTHER))&&!sent.includes(ME),'aucun identifiant');
  assert.deepEqual(r.rivals.map(x=>[x.name,x.me]),[['Rapide <b>',false],['',true]]);assert.equal(r.rivals[0].delta.length,2);assert.ok(r.rivals[0].delta[0]>.1&&r.rivals[0].cards.length===1);
  assert.equal(r.top.time,r.bestLap);assert.ok(r.top.corners[0].loss>.1);assert.equal(r.rivals[0].top.delta.length,2);assert.equal(r.rivals[0].top.cards[0].rival,'Rapide <b>');
  const duel=widget.rivalsView(r,0);assert.match(duel,/Tu es 2e sur 2 pilotes/);assert.match(duel,/Tu perds 0,\d\d s par tour face à Rapide &lt;b&gt;/);assert.doesNotMatch(duel,/NaN|undefined|Rapide <b>/);assert.equal(widget.rivalsView(r,1),'');
  // Le circuit de la prochaine manche passe avant le dernier essayé ailleurs.
  for(const l of laps)await store.add({...l,track:'autre',trackName:'Autre',points:l.points});
  assert.equal((await store.report(ME,{tracks:['ks_test/gp']})).track,'Test GP');assert.equal((await store.report(ME)).track,'Autre');
  // Après la course, les mêmes essais restent dans l'historique, même une fois les tours effacés.
  const today=new Date().toLocaleDateString('sv'),old=createLapStore({dir:store.dir,now:()=>Date.now()+2*86400000});
  assert.equal((await old.before(ME,{day:today,track:'ks_test'})).rivals.length,2);
  for(const d of fs.readdirSync(store.dir))if(d!=='_bilans')fs.rmSync(path.join(store.dir,d),{recursive:true});
  assert.equal((await createLapStore({dir:store.dir,now:()=>Date.now()+90*86400000}).before(ME,{day:today,track:'ks_test'})).total,r.total);
  assert.equal((await old.before(ME,{day:'../..',track:'ks_test'})).status,'none');
  for(const l of [...laps.map(x=>[x]),...fast.laps().map(x=>[x,'Rapide <b>'])])await store.add({...l[0],...(l[1]?{name:l[1]}:{})});
  const html=widget.practiceView(r);assert.match(html,/Un virage te coûte/);assert.doesNotMatch(html,/NaN|undefined/);
  // Une course a suivi : le replay prend le relais.
  assert.equal((await store.report(ME,{since:Date.now()+1000})).status,'none');
  assert.equal((await store.report('inconnu')).status,'none');
  // Meilleur temps d'essais de chaque pilote, pour la page de l'événement.
  const near={session:'practice',from:Date.now()-60000,to:Date.now()+60000},times=await store.times({...near,same:(x,y)=>x==='ks_test'&&y==='gp'});
  assert.deepEqual(times.map(x=>x.id).sort(),[ME,pseudonymizeGuid(OTHER)].sort());assert.ok(times.every(x=>x.best>30000&&x.model==='lola_t290'));
  assert.equal((await store.times({...near,session:'qualify',same:()=>true})).length,0);
  // Route : réservée au pilote connecté.
  const app=express();let who={ok:false};
  mountCoachRoutes(app,{loadFullEvents:async()=>[],resolvePilotAuth:()=>who,laps:()=>store});
  const server=app.listen(0);await once(server,'listening');t.after(()=>server.close());
  const call=async()=>(await fetch(`http://127.0.0.1:${server.address().port}/api/coach/practice`)).json();
  assert.deepEqual(await call(),{authenticated:false});
  who={ok:true,driverId:ME,name:'x'};assert.equal((await call()).practice.cards.length,1);
});

test('coach, essais : tours refusés et nombre de tours borné',async t=>{
  const g=game();g.run('drive(3,80,60,true)');const lap=g.laps()[0],dir=tmp(t),store=createLapStore({dir});
  const bad=x=>check({...lap,...x}).error;
  for(const x of [{guid:'123'},{track:'../etc'},{track:'..'},{car:''},{session:'race'},{time:3},{time:lap.time+5000},{points:'1,2'},{points:lap.points.split(';').slice(0,200).join(';')},{points:lap.points.replace(/;(\d+),/g,';1,')}])assert.ok(bad(x),JSON.stringify(x).slice(0,60));
  assert.ok(check(null).error);assert.equal((await store.add({...lap,guid:'x'})).ok,false);
  for(let i=0;i<25;i++)await store.add({...lap,time:lap.time+(i*37)%50});
  const [combo]=fs.readdirSync(dir);assert.equal(combo,'ks_test~gp~lola_t290');
  const saved=JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync(path.join(dir,combo,ME+'.json.gz'))));
  // Vue admin : pilotes, dernier refus et connexion, sans SteamID.
  store.ping({kind:'ping',name:'Zoé'});
  const seen=await store.overview();
  assert.deepEqual([seen.total,seen.pilots[0].name,seen.pilots[0].track,seen.pilots[0].laps],[1,'Élodie "B"','Test GP',saved.laps.length]);
  assert.deepEqual([seen.journal[0].kind,seen.journal[0].name],['ping','Zoé']);
  assert.ok(seen.journal.some(x=>x.kind==='refused'&&x.error)&&seen.journal.some(x=>x.kind==='lap'&&x.time)&&seen.journal.length<=60);
  assert.ok(!JSON.stringify(seen).includes(GUID));
  assert.ok(saved.laps.length<=15&&saved.laps.length>=10);assert.ok(!JSON.stringify(saved).includes(GUID));
});
