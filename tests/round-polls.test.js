'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {once}=require('node:events');
const express=require('express');
const {createPollStore,leader}=require('../tools/round-polls/store');
const {mountRoundPollRoutes}=require('../tools/round-polls/api');

function fordEvent(poll){
  return {slug:'ford-rs1600',name:'Ford',data:{
    customCalendar:{'2027-03-10':[{trackId:'thruxton',trackName:'Thruxton'},{trackId:'goodwood',trackName:'Goodwood'}]},
    roundChoices:{'2027-03-10':{options:{'thruxton/':{code:'3A'},'goodwood/':{code:'3B'}},poll}}
  }};
}

async function harness(t,{closesAt,now}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'polls-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'round-polls.json');
  let ev=fordEvent({closesAt});const saves=[];
  const store=createPollStore({file});
  const app=express();app.use(express.json());
  // Pilote « connecté » selon l'en-tête X-Test-Pilot ; CSRF vérifié par l'appli réelle.
  const pilotOf=req=>req.headers['x-test-pilot']?{ok:true,driverId:String(req.headers['x-test-pilot']),name:'P '+req.headers['x-test-pilot'],csrfToken:'c'}:{ok:false};
  mountRoundPollRoutes(app,{store,now,checkAdmin:req=>req.headers['x-test-admin']==='1',
    loadEvent:async slug=>slug===ev.slug?JSON.parse(JSON.stringify(ev)):null,
    saveEventData:async(slug,data)=>{saves.push(data);ev={...ev,data};},
    resolvePilotAuth:pilotOf,
    verifyPilotWrite:(req,res)=>{const p=pilotOf(req);if(!p.ok){res.status(401).json({error:'Connexion Pilote requise'});return null;}return p;}});
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const base=`http://127.0.0.1:${server.address().port}/api/round-polls/ford-rs1600`;
  const vote=(who,option)=>fetch(base+'/2027-03-10/vote',{method:'POST',headers:{'Content-Type':'application/json',...(who?{'X-Test-Pilot':who}:{})},body:JSON.stringify({option})});
  return {base,vote,saves,file,get ev(){return ev;}};
}

test('sondage : leader sans égalité', ()=>{
  assert.equal(leader({a:2,b:1}),'a');
  assert.equal(leader({a:2,b:2}),'');
  assert.equal(leader({}),'');
});

test('sondage : un vote par pilote, modifiable, totaux seulement', async t=>{
  const clock={t:Date.parse('2027-03-01T12:00:00Z')};
  const h=await harness(t,{closesAt:'2027-03-07T20:00:00Z',now:()=>clock.t});
  assert.equal((await h.vote('',"thruxton/")).status,401);
  assert.equal((await h.vote('a','thruxton/')).status,200);
  assert.equal((await h.vote('b','thruxton/')).status,200);
  let r=await (await h.vote('a','goodwood/')).json();// a change d'avis
  assert.deepEqual(r.poll.counts,{'thruxton/':1,'goodwood/':1});
  assert.equal(r.poll.mine,'goodwood/');
  assert.equal((await h.vote('c','monza/')).status,400);
  const view=await (await fetch(h.base,{headers:{'X-Test-Pilot':'b'}})).json();
  assert.equal(view.polls['2027-03-10'].status,'open');
  assert.equal(view.polls['2027-03-10'].mine,'thruxton/');
  assert.doesNotMatch(JSON.stringify(view),/"a"|"b"/,'pas de liste des votants');
  assert.doesNotMatch(fs.readFileSync(h.file,'utf8'),/Thruxton/);
});

test('sondage : à la clôture l’option en tête est retenue, une égalité laisse l’admin trancher', async t=>{
  const clock={t:Date.parse('2027-03-01T12:00:00Z')};
  const h=await harness(t,{closesAt:'2027-03-07T20:00:00Z',now:()=>clock.t});
  await h.vote('a','goodwood/');await h.vote('b','goodwood/');await h.vote('c','thruxton/');
  clock.t=Date.parse('2027-03-08T00:00:00Z');
  assert.equal((await h.vote('d','thruxton/')).status,409);
  const view=await (await fetch(h.base)).json();
  assert.equal(view.polls['2027-03-10'].status,'closed');
  assert.equal(view.polls['2027-03-10'].chosen,'goodwood/');
  assert.equal(view.polls['2027-03-10'].chosenBy,'sondage');
  assert.equal(h.saves.length,1);
  await fetch(h.base);
  assert.equal(h.saves.length,1,'une seule écriture');

  const clock2={t:Date.parse('2027-03-01T12:00:00Z')};
  const tie=await harness(t,{closesAt:'2027-03-07T20:00:00Z',now:()=>clock2.t});
  await tie.vote('a','goodwood/');await tie.vote('b','thruxton/');
  clock2.t=Date.parse('2027-03-08T00:00:00Z');
  const v2=await (await fetch(tie.base)).json();
  assert.equal(v2.polls['2027-03-10'].chosen,'');
  assert.equal(tie.saves.length,0);
});

test('sondage : un circuit retenu par l’admin ferme le sondage', async t=>{
  const h=await harness(t,{closesAt:'2099-01-01T00:00:00Z',now:()=>Date.now()});
  h.ev.data.roundChoices['2027-03-10'].chosen='thruxton/';
  assert.equal((await h.vote('a','goodwood/')).status,409);
});

test('connexion Steam : retour vers la page du sondage, jamais vers un autre site', async t=>{
  const {mountCommissionRoutes}=require('../tools/commission/api');
  const app=express();app.use(express.json());
  mountCommissionRoutes(app,{env:{JWT_SECRET:'x'.repeat(40)},getCommissionStore:async()=>null,loadFullEvents:async()=>[],saveEventData:async()=>null});
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const base=`http://127.0.0.1:${server.address().port}/api/commission/pilot/steam`;
  const ok=await fetch(base+'?next='+encodeURIComponent('/mobile/#event=ford-rs1600'),{redirect:'manual'});
  assert.match(String(ok.headers.get('set-cookie')),/gdsp_dev_steam_next=%2Fmobile%2F%23event%3Dford-rs1600/);
  for(const bad of ['https://evil.example/','//evil.example','/evenements/../admin','/admin']){
    const r=await fetch(base+'?next='+encodeURIComponent(bad),{redirect:'manual'});
    assert.doesNotMatch(String(r.headers.get('set-cookie')),/steam_next=[^;]/,bad);
  }
});

test('connexion Steam : un échec ramène aussi à la page du sondage, avec la raison', async t=>{
  const {mountCommissionRoutes}=require('../tools/commission/api');
  const app=express();app.use(express.json());
  mountCommissionRoutes(app,{env:{JWT_SECRET:'x'.repeat(40)},getCommissionStore:async()=>null,loadFullEvents:async()=>[],saveEventData:async()=>null,
    fetch:async()=>({ok:true,text:async()=>'ns:x\nis_valid:true\n'})});
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const base=`http://127.0.0.1:${server.address().port}/api/commission/pilot/steam`;
  const go=async(next,extra)=>{
    const start=await fetch(base+(next?'?next='+encodeURIComponent(next):''),{redirect:'manual'});
    const cookie=start.headers.getSetCookie().map(c=>c.split(';')[0]).filter(c=>!c.endsWith('=')).join('; ');
    const back=new URL(new URL(start.headers.get('location')).searchParams.get('openid.return_to'));
    const id='https://steamcommunity.com/openid/id/76561190000000001';
    const q={'openid.ns':'http://specs.openid.net/auth/2.0','openid.mode':'id_res','openid.claimed_id':id,'openid.identity':id,'openid.op_endpoint':'https://steamcommunity.com/openid/login','openid.return_to':back.href,...extra};
    const url=new URL(back);for(const [k,v] of Object.entries(q))url.searchParams.set(k,v);
    return (await fetch(url,{headers:{cookie},redirect:'manual'})).headers.get('location');
  };
  assert.equal(await go('/evenements/ford-rs1600/circuit'),'/evenements/ford-rs1600/circuit?pilot=unknown');
  assert.equal(await go('/mobile/#event=ford-rs1600',{'openid.mode':'cancel'}),'/mobile/?pilot=cancel#event=ford-rs1600');
  assert.equal(await go(''),'/commission?pilot=unknown');
  const plain=await fetch(base,{redirect:'manual'});
  assert.match(plain.headers.getSetCookie().join('\n'),/gdsp_dev_steam_next=;/,'oublie le retour d’une tentative abandonnée');
});

test('sondage : connexion nom + SteamID64, valable aussi en Commission', async t=>{
  const {mountCommissionRoutes}=require('../tools/commission/api');
  const {pseudonymizeGuid}=require('../tools/commission/store');
  const steamId='76561190000000001',ev=fordEvent({closesAt:'2099-01-01T00:00:00Z'});
  const past={slug:'spa',name:'Spa',kind:'cup',data:{sessions:[{type:'RACE',date:'2026-01-01T20:00:00Z',track:'spa',results:[{id:pseudonymizeGuid(steamId),name:'Élodie B'}]}]}};
  const app=express();app.use(express.json());
  mountCommissionRoutes(app,{env:{JWT_SECRET:'x'.repeat(40)},getCommissionStore:async()=>null,loadFullEvents:async()=>[past],saveEventData:async()=>null,
    pollStore:createPollStore(),loadEvent:async slug=>slug===ev.slug?ev:null});
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const base=`http://127.0.0.1:${server.address().port}`;
  const post=(p,body,headers={})=>fetch(base+p,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  assert.equal((await post('/api/round-polls/login',{name:'Bob',steamId})).status,401);
  assert.equal((await post('/api/round-polls/login',{name:'Élodie B',steamId:'123'})).status,401);
  assert.equal((await post('/api/round-polls/login',{name:'Élodie B',steamId},{Origin:'https://evil.example'})).status,403);
  const ok=await post('/api/round-polls/login',{name:'elodie b',steamId});assert.equal(ok.status,200);
  const cookie=ok.headers.getSetCookie()[0].split(';')[0];assert.match(cookie,/^gdsp_dev_voter=/);
  const state=await (await fetch(base+'/api/round-polls/ford-rs1600',{headers:{cookie}})).json();
  assert.equal(state.pilot.name,'Élodie B');assert.equal(state.pilot.via,'steamid');
  const vote='/api/round-polls/ford-rs1600/2027-03-10/vote';
  assert.equal((await post(vote,{option:'goodwood/'},{cookie})).status,403,'CSRF exigé');
  const voted=await post(vote,{option:'goodwood/'},{cookie,'X-GDSP-Commission-CSRF':state.pilot.csrfToken});
  assert.equal((await voted.json()).poll.mine,'goodwood/');
  // Une seule connexion : le même cookie ouvre la Commission ; recopié dans le cookie Steam, il ne vaut rien.
  const commission=async c=>(await (await fetch(base+'/api/commission/session',{headers:{cookie:c}})).json()).pilot.authenticated;
  assert.equal(await commission(cookie),true);assert.equal(await commission(cookie.replace('gdsp_dev_voter','gdsp_dev_pilot')),false);
  assert.match((await post('/api/round-polls/logout',{},{cookie})).headers.getSetCookie()[0],/gdsp_dev_voter=;/);
});

test('sondage : seul l’admin vide les votes, et un circuit retenu par le sondage est libéré', async t=>{
  const clock={t:Date.parse('2027-03-01T12:00:00Z')};
  const h=await harness(t,{closesAt:'2027-03-07T20:00:00Z',now:()=>clock.t});
  const url=h.base.replace('/api/round-polls/','/api/admin/round-polls/')+'/2027-03-10/reset';
  const reset=admin=>fetch(url,{method:'POST',headers:admin?{'X-Test-Admin':'1'}:{'X-Test-Pilot':'a'}});
  const poll=async()=>(await (await fetch(h.base)).json()).polls['2027-03-10'];
  await h.vote('a','thruxton/');await h.vote('b','thruxton/');
  assert.equal((await reset(false)).status,401);assert.equal((await poll()).total,2);
  assert.deepEqual(await (await reset(true)).json(),{ok:true,removed:2,released:false});
  assert.equal((await poll()).total,0);assert.doesNotMatch(fs.readFileSync(h.file,'utf8'),/thruxton/);
  assert.equal((await h.vote('a','goodwood/')).status,200,'on peut revoter');
  clock.t=Date.parse('2027-03-08T12:00:00Z');
  assert.equal((await poll()).chosen,'goodwood/');
  assert.equal((await (await reset(true)).json()).released,true);
  const after=await poll();assert.equal(after.chosen,'');assert.equal(after.status,'closed');
});
