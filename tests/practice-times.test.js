'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const express=require('express');
const {createPracticeTimes,practiceRound}=require('../tools/lib/practice-times');
const {createPracticeReader}=require('../tools/lib/ah-practice');
const {pseudonymizeGuid}=require('../tools/commission/store');
const widget=require('../assets/practice-times');

const SRV='https://fr5.assettohosting.com:50145',NOW=Date.parse('2027-01-03T12:00:00Z'),steam=n=>'7656119'+String(n).padStart(10,'0');
const lap=(n,name,LapTime,Cuts=0)=>({CarId:n,DriverGuid:steam(n),DriverName:name,LapTime,Cuts});
const session=(Laps,x={})=>({Type:'PRACTICE',TrackName:'horsma',TrackConfig:'club',Cars:[{CarId:1,Model:'skoda'},{CarId:2,Model:'skoda'},{CarId:3,Model:'autre'}],Laps,...x});
const event=(x={},kind='cup')=>({slug:'skoda',name:'Skoda',kind,data:{ahServer:SRV,sessions:[],ahEntrants:[{name:'Alice',car:'Skoda'}],customCalendar:{'2027-01-07':{track:'horsma',layout:'club',trackName:'Horsma <b>'},'2027-01-14':{track:'vake',layout:''}},...x}});
function setup(files,ev=event(),more={}){
  const calls=[],reader=createPracticeReader({now:()=>NOW,fetch:async url=>{
    calls.push(url);if(more.down)throw new Error('panne');
    const f=url.split('/').pop().replace('.json','');
    return {status:200,body:Buffer.from(url.includes('/download/')?JSON.stringify(files[f]):Object.keys(files).map(k=>`<a href="/results/download/${k}.json">x</a>`).join(''))};
  }});
  const clock={t:NOW};
  return {calls,clock,times:createPracticeTimes({loadEvent:async()=>ev,reader,servers:[SRV],authorize(){},now:()=>clock.t,log(){},...more})};
}

test('essais : meilleur tour valide de chaque pilote, AssettoHosting et GDSP Coach réunis',async t=>{
  const files={
    '2027_1_2_21_00_PRACTICE':session([lap(1,'Alice <i>',90000),lap(1,'Alice <i>',80000,1),lap(2,'Bob',91000),lap(3,'Autre voiture',60000)]),
    '2027_1_1_21_00_PRACTICE':session([lap(1,'Alice',89500)]),
    '2027_1_1_19_00_PRACTICE':session([lap(2,'Bob',50000)],{TrackConfig:'long'}),
    '2026_11_1_19_00_PRACTICE':session([lap(2,'Bob',50000)])};
  const asked=[],s=setup(files,event(),{coachTimes:async q=>{asked.push(q);return [{id:pseudonymizeGuid(steam(2)),name:'Bob',model:'skoda',best:88000}];}});
  const out=await s.times.get('skoda');
  assert.deepEqual(out.tracks,[{name:'Horsma <b>',kind:'practice',drivers:[{name:'Bob',best:88000},{name:'Alice <i>',best:89500}]}]);
  assert.deepEqual(asked,[{track:'horsma',layout:'club',type:'PRACTICE',from:'2026-12-08',to:'2027-01-03'}]);
  const html=widget.view(out);
  assert.match(html,/Meilleurs temps des essais/);assert.match(html,/1:28\.000/);assert.match(html,/\+1,500/);assert.match(html,/7 janvier/);assert.doesNotMatch(html,/<i>|Horsma <b>|NaN|undefined/);
  assert.equal(widget.view({status:'ready',tracks:[]}),'');
  assert.match(widget.view({day:'2027-01-07',tracks:[{name:'x',kind:'qualify',drivers:Array.from({length:12},(_,i)=>({name:'p'+i,best:90000+i}))}]}),/des qualifs[\s\S]*Voir les 2 autres/);
  // Mille visites ne font pas mille demandes à AssettoHosting.
  const before=s.calls.length;await Promise.all(Array.from({length:20},()=>s.times.get('skoda')));assert.equal(s.calls.length,before);
  // Route publique, sans identifiant.
  const app=express();s.times.mount(app);const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const base=`http://127.0.0.1:${server.address().port}/api/practice-times/`,r=await fetch(base+'skoda'),body=await r.text();
  assert.equal(r.status,200);assert.doesNotMatch(body,/7656119|"id"/);assert.equal((await fetch(base+'..%2fx')).status,404);
});

test('essais : manche concernée, qualifs étalées et événement déjà couru',async()=>{
  const day=(d,k)=>practiceRound(event(d,k),'2027-01-03')?.day;
  assert.equal(day({}),'2027-01-07');assert.equal(day({},'archive'),undefined);
  assert.equal(practiceRound(event(),'2027-01-10').day,'2027-01-07','course pas encore importée');
  assert.equal(day({customCalendar:{}}),undefined);
  const next=practiceRound(event({sessions:[{date:'2027-01-07T21:00:00+01:00'}]}),'2027-01-08');
  assert.deepEqual([next.day,next.from],['2027-01-14','2027-01-08']);
  const files={'2027_1_2_21_00_PRACTICE':session([lap(1,'Alice',80000)]),'2027_1_2_22_00_QUALIFY':session([lap(1,'Alice',90000)],{Type:'QUALIFY'})};
  const quali=await setup(files,event({qualifyingWindow:{enabled:true,days:7}})).times.get('skoda');
  assert.deepEqual([quali.tracks[0].kind,quali.tracks[0].drivers[0].best],['qualify',90000]);
});

test('essais : AssettoHosting en panne ou lent, la page reste utilisable',async()=>{
  const down=setup({},event(),{down:true}),out=await down.times.get('skoda');
  assert.deepEqual([out.status,out.partial,out.tracks],['ready',true,[]]);
  let coach=[{id:'a',name:'Alice',model:'skoda',best:90000}];
  const flaky=setup({},event(),{down:true,coachTimes:async()=>coach});
  assert.equal((await flaky.times.get('skoda')).tracks.length,1);
  coach=[];flaky.clock.t+=6*60000;flaky.times.get('skoda');await new Promise(r=>setTimeout(r,20));
  assert.equal((await flaky.times.get('skoda')).tracks.length,1,'les temps connus restent affichés');
  let free;const slow=setup({},event(),{waitMs:5,coachTimes:()=>new Promise(r=>{free=r;})});
  assert.equal((await slow.times.get('skoda')).status,'loading');free([]);
  await new Promise(r=>setTimeout(r,20));assert.equal((await slow.times.get('skoda')).status,'ready');
});
