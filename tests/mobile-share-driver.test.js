'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const {icsFor,eventDetail,afterTitle,shareButton,liveView}=require('../mobile/mobile');

test('agenda : fichier .ics d’une journée entière, texte échappé, lien vers l’événement',()=>{
  const ics=icsFor({slug:'cup',name:'Cup, <saison>; 2027'},{day:'2027-01-14',label:'Monza · GP'},{schedule:'Jeudi 21h\nBriefing 20h45'},'https://gdsp.example',Date.parse('2026-12-21T10:00:00Z'));
  assert.match(ics,/^BEGIN:VCALENDAR\r\n/);assert.match(ics,/END:VCALENDAR\r\n$/);
  assert.match(ics,/DTSTART;VALUE=DATE:20270114\r\n/);assert.match(ics,/DTEND;VALUE=DATE:20270115\r\n/);
  assert.match(ics,/DTSTAMP:20261221T100000Z\r\n/);
  assert.match(ics,/SUMMARY:Cup\\, <saison>\\; 2027 · Monza · GP\r\n/);
  assert.match(ics,/DESCRIPTION:Rendez-vous : Jeudi 21h\\nBriefing 20h45\\nhttps:\/\/gdsp\.example\/mobile\/#event=cup\r\n/);
  assert.match(ics,/UID:20270114-cup-monza-gp@gdsp\r\n/);
  assert.equal(icsFor({slug:'Bad Slug',name:'x'},{day:'2027-01-14'},{},''),'');
  assert.equal(icsFor({slug:'cup',name:'x'},{day:'demain'},{},''),'');
});

test('événement : bouton Partager et « Agenda » seulement pour les manches à venir',()=>{
  const future=new Date(Date.now()+20*864e5).toISOString().slice(0,10),past='2020-03-01';
  const html=eventDetail({slug:'cup',name:'Cup <A>',kind:'cup',data:{customCalendar:{[future]:{trackName:'Spa'},[past]:{trackName:'Imola'}}}});
  assert.match(html,/<div class="page-actions"><button type="button" class="btn secondary share-btn" data-share data-share-title="Cup &lt;A&gt;">Partager<\/button><\/div>/);
  assert.equal((html.match(/📅 Agenda/g)||[]).length,1,'une seule manche future');
  assert.match(html,new RegExp(`download="gdsp-cup-${future}\\.ics"`));
  assert.match(html,/href="data:text\/calendar;charset=utf-8,BEGIN%3AVCALENDAR/);
  assert.doesNotMatch(html,/<A>/);
  const done=eventDetail({slug:'cup',name:'Cup',kind:'cup',data:{sessions:[{date:future+'T20:00:00Z',track:'spa',type:'RACE',results:[]}]}});
  assert.doesNotMatch(done,/📅 Agenda/,'manche déjà courue : pas d’agenda');
});

test('afterTitle insère sous le premier titre, shareButton échappe le titre',()=>{
  assert.equal(afterTitle('<a></a><h1>T</h1><p>x</p>','<i>+</i>'),'<a></a><h1>T</h1><i>+</i><p>x</p>');
  assert.equal(afterTitle('<p>sans titre</p>','<i>+</i>'),'<p>sans titre</p><i>+</i>');
  assert.match(shareButton('"><script>'),/data-share-title="&quot;&gt;&lt;script&gt;"/);
});

function browser(store){
  const listeners={},content={innerHTML:'',querySelector(){return null;},addEventListener(name,fn){listeners['content:'+name]=fn;}};
  const sandbox={document:{getElementById:id=>id==='content'?content:null,body:null,querySelectorAll:()=>[]},location:{hash:'#home',origin:'https://gdsp.example',href:'https://gdsp.example/mobile/#home'},
    window:{addEventListener:(k,fn)=>{listeners[k]=fn},confirm:()=>true},navigator:{onLine:true},
    localStorage:{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)},
    fetch:async url=>({ok:true,status:200,json:async()=>url==='/api/events'?{events:[]}:{}}),URL,URLSearchParams,Date,Intl,Promise,Set,Map,setTimeout:()=>1,clearTimeout:()=>{}};
  sandbox.AbortController=AbortController;
  sandbox.window.GDSPEntrantRoles=require('../assets/entrant-roles');
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../mobile/mobile.js'),'utf8'),sandbox);
  return {sandbox,content,listeners};
}
const tick=()=>new Promise(r=>setImmediate(r));

test('mon pilote : choix mémorisé sur le téléphone, carte à l’accueil, retrait possible',async()=>{
  const store=new Map(),b=browser(store);await tick();
  assert.doesNotMatch(b.content.innerHTML,/Mon pilote/,'rien tant qu’aucun pilote n’est choisi');
  const button={dataset:{myDriver:'S:76561198000000001',myDriverName:'Alice <A>'},textContent:'',attrs:{},setAttribute(k,v){this.attrs[k]=v},closest(sel){return sel==='[data-my-driver]'?this:null}};
  await b.listeners['content:click']({target:button});
  assert.deepEqual(JSON.parse(store.get('gdsp_my_driver')),{id:'S:76561198000000001',name:'Alice <A>'});
  assert.equal(button.attrs['aria-pressed'],'true');assert.match(button.textContent,/Mon pilote · retirer/);
  await b.listeners.hashchange();
  assert.match(b.content.innerHTML,/<div class="eyebrow">Mon pilote<\/div><div class="my-driver-id"><span class="avatar" aria-hidden="true">AA<\/span><h2>Alice &lt;A&gt;<\/h2>/);
  assert.match(b.content.innerHTML,/href="#global-driver=S%3A76561198000000001"/);
  await b.listeners['content:click']({target:button});
  assert.equal(store.has('gdsp_my_driver'),false);assert.equal(button.attrs['aria-pressed'],'false');
  store.set('gdsp_my_driver','{"id":"","name":"x"}');await b.listeners.hashchange();
  assert.doesNotMatch(b.content.innerHTML,/Mon pilote/,'valeur invalide ignorée');
});

test('direct : mon pilote mis en avant avec les écarts devant et derrière, seulement si le nom est unique',()=>{
  const cars=[
    {connected:true,position:1,name:'Bob',laps:5,gapMs:0,gap:'leader'},
    {connected:true,position:2,name:'Alice <A>',laps:5,gapMs:1250,lastLap:'1:42.100',bestLap:'1:41.900',gap:'+1.250'},
    {connected:true,position:3,name:'Chris',laps:5,gapMs:64000,gap:'+1:04.000'},
    {connected:false,position:4,name:'Absent',laps:2}
  ];
  const html=liveView({status:{status:'online'},server:{name:'GDSP',track:'Spa'},cars},'','',null,true,'alice <a>');
  assert.match(html,/<section class="panel live-mine"><div class="card-head"><div class="eyebrow">Mon pilote<\/div><span class="muted">Alice &lt;A&gt;<\/span><\/div>/);assert.match(html,/<b class="live-mine-pos">P2<\/b>/);
  assert.match(html,/<small>Devant · P1<\/small><b>1\.3 s<\/b><span>Bob<\/span>/);
  assert.match(html,/<small>Derrière · P3<\/small><b>1:02\.8 s<\/b><span>Chris<\/span>/);
  assert.equal((html.match(/result-row is-mine/g)||[]).length,1);
  assert.doesNotMatch(liveView({cars},'','',null,true,''),/live-mine|is-mine/,'aucun pilote choisi');
  assert.doesNotMatch(liveView({cars},'','',null,true,'Inconnu'),/live-mine|is-mine/,'pilote absent du direct');
  const twins=[...cars,{connected:true,position:5,name:'ALICE <A>',laps:1}];
  assert.doesNotMatch(liveView({cars:twins},'','',null,true,'Alice <A>'),/live-mine|is-mine/,'nom ambigu : pas de mise en avant');
});
