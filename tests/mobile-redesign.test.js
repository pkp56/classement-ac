'use strict';
// Refonte mobile : accueil (prochaine manche, dernière course, direct), palmarès et menu.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const {nextRound,lastRace,hallOfFame,hofView,menuView,liveBanner,lapTime}=require('../mobile/mobile');
const views=require('../mobile/profile-views');

function engine(){
  const sandbox={console};sandbox.window=sandbox;vm.createContext(sandbox);
  for(const file of ['assets/event-car-filter.js','mobile/results-engine.js','patches-v71.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),sandbox);
  return ev=>sandbox.gdspMobileResults.calculate(ev);
}
const lolaSessions=()=>JSON.parse(fs.readFileSync(path.join(__dirname,'../data/data.json'),'utf8'));

test('accueil : prochaine manche à venir la plus proche, manches courues ignorées',()=>{
  const a={slug:'a',name:'A',data:{customCalendar:{'2027-01-10':{trackName:'Monza'},'2026-12-01':{trackName:'Spa'}}}};
  const b={slug:'b',name:'B',data:{customCalendar:{'2027-01-05':{trackName:'Imola'}},sessions:[{date:'2027-01-05T20:00:00',track:'imola',type:'RACE',results:[]}]}};
  const found=nextRound([a,b],'2026-12-21');
  assert.equal(found.ev.slug,'a');assert.equal(found.round.label,'Monza');assert.equal(found.number,2);assert.equal(found.total,2);
  assert.equal(nextRound([b],'2026-12-21'),null,'manche déjà importée : pas à venir');
});

test('accueil : podium de la dernière course calculée avec les décisions',()=>{
  const calc=engine();
  const found=lastRace(calc({slug:'lola-t290-gdsp-championnat-2026',kind:'championship',points_config:{},data:{sessions:lolaSessions()}}));
  assert.equal(found.round.track,'mid_ohio');assert.equal(found.race,2);
  assert.equal(found.top.map(p=>p.name).join('|'),'Streetbike|Thomas PONGE|LeNainPosteur');
  assert.equal(lastRace({rounds:[]}),null);
});

test('palmarès : victoires, poles, meilleurs tours et records comme le Hall of Fame du site',()=>{
  const calc=engine();
  const h=hallOfFame([{slug:'lola-t290-gdsp-championnat-2026',name:'Lola',kind:'championship',points_config:{},data:{sessions:lolaSessions()}}],calc);
  assert.equal(h.races,7);assert.equal(h.tracks,4);assert.equal(h.winners,6);
  assert.deepEqual(h.wins[0],{id:h.wins[0].id,name:'Thomas PONGE',wins:2,fastest:h.wins[0].fastest,poles:h.wins[0].poles});
  assert.equal(h.poles[0].name,'Thomas PONGE');assert.equal(h.poles[0].poles,2);
  const mid=h.records.find(r=>r.track==='mid_ohio');assert.equal(mid.name,'51R Sherman');assert.equal(lapTime(mid.best),'1:31.417');
  assert.deepEqual(h.champions,[],'saison en cours : aucun titre');
  // Saison archivée avec sa catégorie d'origine : un titre.
  const archived=hallOfFame([{slug:'old',name:'Coupe 2025',kind:'archive',points_config:{originalKind:'cup'},data:{sessions:lolaSessions()}}],calc);
  assert.equal(archived.champions.length,1);assert.equal(archived.champions[0].kind,'cup');assert.ok(archived.champions[0].winners.length>=1);
  // Un événement en erreur est ignoré sans casser le palmarès.
  assert.equal(hallOfFame([{slug:'x'}],()=>{throw new Error('x');}).races,0);
});

test('palmarès : rendu échappé, onglets et pilote mis en avant',()=>{
  const html=hofView({races:1,winners:1,tracks:1,wins:[{id:'1',name:'<b>Al</b>',wins:3}],poles:[],fastest:[],champions:[{event:'<i>S</i>',kind:'cup',day:'2025-05-01',winners:['<x>']}],records:[{track:'mid_ohio',best:91417,name:'Bo',event:'E'}]},'<b>Al</b>');
  assert.doesNotMatch(html,/<b>Al<\/b>|<i>S<\/i>|<x>/);assert.match(html,/&lt;b&gt;Al&lt;\/b&gt;/);
  assert.match(html,/hof-row is-mine/);assert.match(html,/MOI/);
  assert.match(html,/data-hof-tab="wins" aria-pressed="true"/);assert.match(html,/data-hof-panel="poles" hidden/);
  assert.match(html,/GDSP Cup Series · 2025/);assert.match(html,/1:31\.417/);assert.match(html,/Aucune pole enregistré|Aucune pole|Aucun/);
});

test('menu : accès administration en tête, état de connexion affiché',()=>{
  const on=menuView({authenticated:true},false),off=menuView({authenticated:false},true),unknown=menuView(null,false);
  for(const html of [on,off,unknown]){
    assert.match(html,/href="#service=admin"/);assert.match(html,/href="#service=servers"/);assert.match(html,/href="#service=telemetry"/);
    assert.match(html,/href="\/commission"/);assert.ok(html.indexOf('#service=admin')<html.indexOf('/commission'),'administration en premier');
  }
  assert.match(on,/Connecté · admin/);assert.match(off,/Non connecté/);assert.match(off,/data-install/);assert.doesNotMatch(on,/data-install/);
});

test('accueil : bandeau du direct seulement quand une session tourne',()=>{
  assert.equal(liveBanner({enabled:false}),'');assert.equal(liveBanner({enabled:true,status:{status:'offline'}}),'');
  const html=liveBanner({enabled:true,status:{status:'Course'},server:{name:'CM <1>',track:'ks_red_bull_ring'}});
  assert.match(html,/href="#live"/);assert.match(html,/CM &lt;1&gt; · ks red bull ring/);
});

test('classement pilotes : mon pilote mis en avant',()=>{
  const r={id:'S:1',name:'Alice',team:'',level:2,count:6,provisional:false,conductReviewed:0,windowCount:6,score:70};
  const html=views.globalList({ratings:[r,{...r,id:'S:2',name:'Bob'}]},{myId:'S:1'});
  assert.equal((html.match(/event-card is-mine/g)||[]).length,1);assert.equal((html.match(/MOI/g)||[]).length,1);
  assert.doesNotMatch(views.globalList({ratings:[r]}),/is-mine/);
});
