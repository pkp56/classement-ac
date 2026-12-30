'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {once}=require('node:events');
const {mountAdminSession}=require('../tools/lib/admin-session');
const {mountCommissionRoutes,mayOpenAdmin}=require('../tools/commission/api');
const {pseudonymizeGuid}=require('../tools/commission/store');
const {createPollStore}=require('../tools/round-polls/store');
const {view}=require('../assets/pilot-login');

const ORGA='76561190000000001',PILOT='76561190000000002';
async function harness(t){
  const env={ADMIN_USERNAME:'staff',ADMIN_PASSWORD:'local-test-only',JWT_SECRET:'pilot-login-tests-long-secret-0123456789',ADMIN_PILOT_IDS:pseudonymizeGuid(ORGA)};
  const before=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
  t.after(()=>{for(const [k,v] of Object.entries(before))if(v===undefined)delete process.env[k];else process.env[k]=v;});
  const race={slug:'spa',name:'Spa',kind:'cup',data:{sessions:[{type:'RACE',date:'2026-01-01T20:00:00Z',track:'spa',results:[
    {id:pseudonymizeGuid(ORGA),name:'Orga-1'},{id:pseudonymizeGuid(PILOT),name:'Élodie B'}]}]}};
  const app=express();app.set('trust proxy','loopback');app.use(express.json());
  mountAdminSession(app,{allowLogin:req=>mayOpenAdmin(req)});
  mountCommissionRoutes(app,{getCommissionStore:async()=>null,loadFullEvents:async()=>[race],saveEventData:async()=>null,pollStore:createPollStore(),loadEvent:async()=>null});
  app.post('/api/admin/login',(_req,res)=>res.json({bearer:true}));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const base=`http://127.0.0.1:${server.address().port}`;
  // Visiteur venu d'Internet : HTTPS derrière le proxy du serveur.
  const web={'X-Forwarded-Proto':'https','X-Forwarded-For':'203.0.113.7','Content-Type':'application/json'};
  const post=(p,body,headers={})=>fetch(base+p,{method:'POST',headers:{...web,...headers},body:JSON.stringify(body)});
  const get=(p,cookie='')=>fetch(base+p,{headers:{...web,cookie}}).then(r=>r.json());
  const login=async(name,steamId)=>{const r=await post('/api/pilot/login',{name,steamId});return {status:r.status,body:await r.json(),cookie:(r.headers.getSetCookie()[0]||'').split(';')[0]};};
  return {base,post,get,login};
}

test('connexion pilote : une session pour tout, droit admin réservé à la liste',async t=>{
  const h=await harness(t);
  assert.deepEqual(await h.get('/api/pilot/session'),{authenticated:false});
  assert.equal((await h.login('Bob',PILOT)).status,401);
  const pilot=await h.login('elodie b',PILOT),orga=await h.login('orga-1',ORGA);
  assert.match(pilot.cookie,/^__Host-gdsp_voter=/);
  assert.equal((await h.get('/api/pilot/session',pilot.cookie)).canAdmin,false);
  const me=await h.get('/api/pilot/session',orga.cookie);assert.equal(me.canAdmin,true);assert.equal(me.name,'Orga-1');
  assert.equal((await h.get('/api/commission/session',pilot.cookie)).pilot.authenticated,true);
  assert.equal((await h.get('/api/coach/me',pilot.cookie)).authenticated,true);
  assert.deepEqual(await h.get('/api/pilot/polls'),{events:[]});
  const out=await h.post('/api/pilot/logout',{},{cookie:pilot.cookie});
  assert.match(out.headers.getSetCookie().join('\n'),/__Host-gdsp_voter=;[\s\S]*__Host-gdsp_pilot=;/);
});

test('connexion admin : pilote autorisé ET mot de passe, contrôlés par le serveur',async t=>{
  const h=await harness(t),pilot=await h.login('Élodie B',PILOT),orga=await h.login('Orga-1',ORGA);
  const admin=(body,cookie='',extra={'X-GDSP-Session':'cookie'})=>h.post('/api/admin/login',body,{...(cookie?{cookie}:{}),...extra});
  const good={username:'staff',password:'local-test-only'};
  for(const c of ['',pilot.cookie]){
    const r=await admin(good,c);assert.equal(r.status,403);assert.equal((await r.json()).code,'pilot-required');
    assert.equal((await admin(good,c,{})).status,403,'la connexion par jeton Bearer ne contourne pas la règle');
  }
  assert.equal((await admin({password:'faux'},orga.cookie)).status,401);
  const ok=await admin({password:'local-test-only'},orga.cookie);assert.equal(ok.status,200);assert.equal((await ok.json()).user,'staff');
  // Accès de secours sur le PC du serveur : le mot de passe suffit.
  const local=await fetch(h.base+'/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json','X-GDSP-Session':'cookie'},body:JSON.stringify(good)});
  assert.equal(local.status,200);
});

test('bandeau : bouton, menu pilote et entrée admin selon les droits',()=>{
  assert.match(view({authenticated:false},false,false,false),/Se connecter/);
  const plain=view({authenticated:true,name:'<Bob>',canAdmin:false},false,false,true);
  assert.match(plain,/&lt;Bob&gt;/);assert.doesNotMatch(plain,/<Bob>|admin/);
  assert.match(view({authenticated:true,name:'Orga',canAdmin:true},false,false,true),/data-pilot="admin-in"/);
  const on=view({authenticated:true,name:'Orga',canAdmin:true},true,true,true);
  assert.match(on,/data-pilot="admin"/);assert.match(on,/data-pilot="admin-out"/);assert.doesNotMatch(on,/admin-in/);
});

test('Race Control et télémétrie : un seul formulaire connecte le pilote puis l’admin',async()=>{
  const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),root=path.join(__dirname,'..');
  const read=f=>fs.readFileSync(path.join(root,f),'utf8'),calls=[];let refuse='';
  const window={location:{href:'https://gdsp.test/x',origin:'https://gdsp.test'},fetch:async(url,o={})=>{
    if(o.method==='POST')calls.push([url,JSON.parse(o.body)]);
    const body=url===refuse?{error:'refusé'}:url==='/api/pilot/session'?{authenticated:true,canAdmin:true}:{authenticated:true,csrfToken:'c'};
    return new Response(JSON.stringify(body),{status:url===refuse?401:200});
  }};
  vm.runInNewContext(read('assets/admin-session.js'),{window,URL,Headers,localStorage:{removeItem(){}},sessionStorage:{removeItem(){}}});
  await window.gdspAuth.adminLogin({name:' Orga-1 ',steamId:'https://steamcommunity.com/profiles/'+ORGA,password:'p'});
  assert.deepEqual(calls,[['/api/pilot/login',{name:'Orga-1',steamId:ORGA}],['/api/admin/login',{password:'p'}]]);
  // Pilote déjà connecté, ou secours sur le PC du serveur : mot de passe seul.
  calls.length=0;await window.gdspAuth.adminLogin({name:'',steamId:'',password:'p'});
  assert.deepEqual(calls.map(c=>c[0]),['/api/admin/login']);
  // Pilote refusé : le mot de passe n'est pas envoyé.
  calls.length=0;refuse='/api/pilot/login';
  await assert.rejects(window.gdspAuth.adminLogin({name:'x',steamId:'y',password:'p'}),/refusé/);assert.equal(calls.length,1);
  const box={hidden:false,querySelectorAll:()=>[]};await window.gdspAuth.pilotFields(box);assert.equal(box.hidden,true);
  assert.match(read('race-control/app.html'),/id="loginPilot"[\s\S]*name="steamId"/);assert.match(read('race-control/rc-console.js'),/gdspAuth\.adminLogin\(/);
  assert.match(read('telemetry.html'),/id="pilotFields"[\s\S]*gdspAuth\.adminLogin\(/);
});
