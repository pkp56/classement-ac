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
  assert.deepEqual(h.wins[0],{id:h.wins[0].id,name:'Thomas PONGE',wins:2,fastest:h.wins[0].fastest,poles:h.wins[0].poles,races:h.wins[0].races});
  assert.ok(h.wins[0].races>=2&&h.wins[0].races<=7);assert.ok(h.starts.length>=h.wins.length);assert.ok(h.starts.every((x,i)=>!i||h.starts[i-1].races>=x.races),'du plus au moins de courses');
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
  assert.match(html,/GDSP Cup Series<\/b><span class="hof-title-line"><b>&lt;i&gt;S&lt;\/i&gt; · 2025<\/b> &lt;x&gt;/);assert.match(html,/Mid Ohio/,'circuit lisible');assert.match(html,/GDSP Super Series<\/b><span class="muted">Aucun titre archivé/);assert.match(html,/1:31\.417/);assert.match(html,/Aucune pole enregistré|Aucune pole|Aucun/);
});

test('palmarès : onglets Courses et Progression',()=>{
  const base={races:1,winners:1,tracks:1,wins:[],poles:[],fastest:[],champions:[],records:[]};
  const html=hofView({...base,starts:[{id:'1',name:'Al',races:12}],progression:[{id:'1',name:'<b>Al</b>',from:50,to:61.26,gain:11.3,count:12}]},'');
  assert.match(html,/data-hof-panel="races" hidden/);assert.match(html,/<b class="hof-count">12<\/b>/);
  assert.match(html,/data-hof-panel="gain" hidden/);assert.match(html,/50\.0 → 61\.3 \/ 100/);assert.match(html,/<b class="hof-count">\+11\.3<\/b>/);assert.doesNotMatch(html,/<b>Al<\/b><\/b>/);
  assert.match(hofView({...base,progression:null},''),/Progression indisponible/);
});

test('progression : premier point de la courbe de la fiche, 10 courses minimum, gains seulement',()=>{
  const G=require('../assets/global-rating');
  const mk=(id,n,score)=>Array.from({length:n},(_,i)=>({id,name:id,team:'',key:id+i,ts:1e12+i*864e5,date:new Date(1e12+i*864e5).toISOString(),label:'C'+i,weight:1,conduct:{reviewed:false,auto:true,score:score(i)},axes:{regularite:score(i),proprete:score(i),vitesse:score(i),resultats:score(i)}}));
  const all=[...mk('monte',12,i=>30+i*4),...mk('descend',12,i=>80-i*4),...mk('court',9,i=>20+i*8),...mk('masque',12,i=>i*8)],hidden={masque:true};
  const at=(ts,id)=>all.filter(r=>r.ts<=ts&&(!id||r.id===id)),ratings=G.aggregate(all,{minRaces:5,hidden});
  const rows=G.progression(ratings,at,{minRaces:5,hidden});
  assert.deepEqual(rows.map(r=>r.id),['monte']);
  const curve=G.profileTrend('monte',at,{minRaces:5,hidden});
  assert.equal(rows[0].from,curve[0].score);assert.equal(rows[0].to,curve[curve.length-1].score);assert.equal(rows[0].count,12);
});

test('menu : administration en tête, seulement une fois connecté en admin',()=>{
  const on=menuView({authenticated:true},false),off=menuView({authenticated:false},true),unknown=menuView(null,false);
  assert.match(on,/href="#service=admin"/);assert.match(on,/href="\/race-control\/app\.html"/);assert.match(on,/href="#service=telemetry"/);
  assert.ok(on.indexOf('#service=admin')<on.indexOf('/commission'),'administration en premier');
  for(const html of [on,off,unknown])assert.match(html,/href="\/commission"/);
  for(const html of [off,unknown])assert.doesNotMatch(html,/#service=|race-control/);
  assert.match(on,/Connecté · admin/);assert.match(off,/data-install/);assert.doesNotMatch(on,/data-install/);
});

test('accueil : bandeau du direct seulement quand une session tourne',()=>{
  assert.equal(liveBanner({enabled:false}),'');assert.equal(liveBanner({enabled:true,status:{status:'offline'}}),'');
  const html=liveBanner({enabled:true,status:{status:'Course'},server:{name:'CM <1>',track:'ks_red_bull_ring'}});
  assert.match(html,/href="#live"/);assert.match(html,/CM &lt;1&gt; · ks red bull ring/);
});

test('classement pilotes : mon pilote mis en avant',()=>{
  const r={id:'S:1',name:'Alice',team:'',level:2,count:6,provisional:false,conductReviewed:0,windowCount:6,score:70};
  const html=views.globalList({ratings:[r,{...r,id:'S:2',name:'Bob'}]},{myId:'S:1'});
  assert.equal((html.match(/global-row is-mine/g)||[]).length,1);assert.equal((html.match(/MOI/g)||[]).length,1);
  assert.doesNotMatch(views.globalList({ratings:[r]}),/is-mine/);
});

test('onglet Pilotes : podium, filtres de niveau, ma position, sans équipe, tous les pilotes',()=>{
  const mk=(i,level)=>({id:'S:'+i,name:'Pilote '+i,team:'Écurie secrète '+i,level,count:6,provisional:true,conductReviewed:0,windowCount:6,score:90-i});
  const ratings=Array.from({length:14},(_,i)=>mk(i+1,i<3?1:2));
  const everyone=()=>[...ratings.map(r=>({id:r.id,name:r.name,count:r.count})),{id:'S:99',name:'Zoé',count:2}];
  const html=views.globalList({ratings,everyone},{myId:'S:5'});
  assert.doesNotMatch(html,/Écurie secrète/,'aucune équipe dans le Global');
  assert.match(html,/class="panel podium"/);assert.match(html,/podium-step podium-1/);
  assert.match(html,/data-level-filter="1" aria-pressed="false">N1 Élite · 3/);assert.match(html,/data-level-filter="2" aria-pressed="false">N2 Confirmé · 11/);
  assert.match(html,/class="my-position"[^>]*><span class="my-position-rank"><b>5ᵉ<\/b><small>sur 14<\/small>/);
  assert.equal((html.match(/on-podium/g)||[]).length,3);assert.equal((html.match(/row-extra/g)||[]).length,2);assert.match(html,/Afficher les 2 suivants/);
  assert.match(html,/data-global-panel="all" hidden/);assert.match(html,/Zoé<\/strong><\/span><small>Pas encore classé · 2 courses sur 5/);
  assert.match(html,/placeholder="Rechercher un pilote"/);
});

test('fiche Global : en-tête sans équipe, rang, palmarès et équipe par course dans l’historique',()=>{
  const r={id:'S:1',name:'Alice',team:'Équipe Global',level:2,count:7,provisional:true,conductReviewed:0,conductPending:0,windowCount:7,retainedCount:7,score:76,details:{regularite:53,proprete:100,vitesse:83,resultats:70},window:[],jokers:[]};
  const rows=[{date:'2026-10-21',track:'mid_ohio',eventName:'Lola',eventSlug:'lola',team:'Ecurie A',position:1,grid:1,delta:0,collisions:0,best:91000,fastest:true},{date:'2026-10-14',track:'sebring',eventName:'Lola',eventSlug:'lola',team:'Ecurie A',position:5,grid:22,delta:17,collisions:0,best:92000}];
  const html=views.profile(r,r,rows,{global:true,rank:5,total:23,highlights:{rivals:[],bestPodium:1,bestTop:2}});
  const hero=html.split('profile-jump')[0];
  assert.doesNotMatch(hero,/Équipe Global|Ecurie A/);assert.match(hero,/Niveau 2 · Confirmé · 1 événement/);assert.match(hero,/<b>5ᵉ<\/b><small>sur 23/);assert.match(hero,/Provisoire · 7 \/ 40 courses/);assert.match(hero,/<!--profile-actions-->/);
  assert.match(html,/<div class="palmares-tiles"><div><b>1<\/b><small>victoire<\/small><\/div><div><b>1<\/b><small>podium<\/small><\/div><div><b>1<\/b><small>pole<\/small><\/div><div><b>1<\/b><small>meilleur tour<\/small>/);
  assert.match(html,/Δ \+17 · Ecurie A/);assert.match(html,/class="race-result"[^>]*><b>P5<\/b><small class="up">▲ \+17/);
});

test('profil Global : tous les pilotes et meilleurs tours sur les vraies données',()=>{
  const mobile={console,Map,Set,Date,Math,Promise};mobile.window=mobile;vm.createContext(mobile);
  for(const file of ['assets/global-rating.js','assets/entrant-roles.js','assets/trueskill-rating.js','assets/trueskill-gdsp.js','mobile/profile-engine.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),mobile);
  const computed=mobile.gdspMobileProfiles.global([{slug:'lola',name:'Lola',kind:'championship',points_config:{},data:{sessions:lolaSessions()}}],{});
  const all=computed.everyone();assert.ok(all.length>=computed.ratings.length);assert.ok(all.every(x=>x.count>=1));
  const ponge=computed.ratings.find(r=>r.name==='Thomas PONGE'),rows=computed.history(ponge.id);
  assert.ok(rows.some(r=>r.fastest));assert.ok(rows.every(r=>typeof r.team==='string'));
});

test('tendances depuis la dernière manche : flèches dans la liste, ma position et la fiche ; bandes GDSP',()=>{
  const mk=(i)=>({id:'S:'+i,name:'P'+i,level:2,count:6,provisional:false,conductReviewed:6,windowCount:6,score:90-i});
  const ratings=[1,2,3,4,5].map(mk),byId={'S:1':0,'S:2':2,'S:3':-1,'S:4':null,'S:5':4};
  const html=views.globalList({ratings,rankTrend:()=>({since:'2026-09-21',byId})},{myId:'S:5'});
  assert.match(html,/<span class="trend up"><span aria-hidden="true">▲ 2<\/span><span class="sr-only">en hausse de 2 places depuis la dernière manche/);
  assert.match(html,/<span class="trend down"><span aria-hidden="true">▼ 1<\/span>/);assert.match(html,/<span class="trend new">nouveau<\/span>/);assert.match(html,/<span class="trend flat">/);
  assert.match(html,/5 \/ 100|· <span class="trend up"><span aria-hidden="true">▲ 4 places<\/span>/);
  assert.doesNotMatch(views.globalList({ratings}),/class="trend/,'sans données, pas de flèche');
  const r={...mk(1),details:{regularite:50,proprete:50,vitesse:50,resultats:50},window:[],jokers:[],retainedCount:6};
  assert.match(views.profile(r,r,[],{global:true,rank:5,total:23,trend:3}),/sur 23 <span class="trend up"><span aria-hidden="true">▲ 3<\/span>/);
  const src=fs.readFileSync(path.join(__dirname,'../mobile/mobile.js'),'utf8');
  assert.match(src,/<section class="hero" aria-label="Gentlemen Drivers Project">\$\{GDSP_STRIPES\}/);assert.match(src,/<section class="event-hero">\$\{GDSP_STRIPES\}/);assert.match(src,/class="event-card gdsp-band"/);
});

test('tendances calculées sur les vraies données (classement d’avant la dernière manche)',()=>{
  const mobile={console,Map,Set,Date,Math,Promise};mobile.window=mobile;vm.createContext(mobile);
  for(const file of ['assets/global-rating.js','assets/entrant-roles.js','assets/trueskill-rating.js','assets/trueskill-gdsp.js','mobile/profile-engine.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),mobile);
  const computed=mobile.gdspMobileProfiles.global([{slug:'lola',name:'Lola',kind:'championship',points_config:{},data:{sessions:lolaSessions()}}],{});
  const t=computed.rankTrend();assert.match(t.since,/^\d{4}-\d{2}-\d{2}$/);
  assert.equal(Object.keys(t.byId).sort().join(),computed.ratings.map(r=>r.id).sort().join());assert.ok(Object.values(t.byId).some(v=>Number.isInteger(v)),'au moins une tendance chiffrée');
  assert.ok(Object.values(t.byId).every(v=>v===null||Number.isInteger(v)));
});

test('maquette : en cours, événement, direct, palmarès et recherche', async()=>{
  const m=require('../mobile/mobile');
  // Palmarès : quatre séries listées, saison en cours « à décerner », badge de manche sur les records.
  const html=m.hofView({races:1,winners:1,tracks:1,wins:[],poles:[],fastest:[],champions:[],current:[{event:'Lola',kind:'championship',leader:'PONGE',next:6}],records:[{track:'mid_ohio',round:4,best:91417,name:'Bo',event:'E'}]},'');
  assert.match(html,/À décerner/);assert.match(html,/Leader : <b>PONGE<\/b> avant la M6/);assert.match(html,/<span class="round-badge">M4<\/span>/);
  for(const s of ['GDSP World Series','GDSP Cup Series','Courses annuelles'])assert.match(html,new RegExp(s+'<\\/b><span class="muted">Aucun titre archivé'));
  assert.match(html,/class="hof-cup"/);
  // Direct : classement compact trié, MOI et STAND, serveurs en boutons.
  const live=m.liveView({status:{status:'online'},server:{name:'CM 1',track:'ks_red_bull_ring'},cars:[{connected:true,position:2,name:'Kimy',laps:11,gap:'+1.0',inPit:true},{connected:true,position:1,name:'Ponge',laps:12,gap:'leader'}]},'',null,null,true,'Kimy');
  assert.ok(live.indexOf('Ponge')<live.indexOf('Kimy <span'),'trié par position');assert.match(live,/MOI<\/span> <span class="pill pit-pill">STAND/);assert.match(live,/<div class="live-laps"><b>12<\/b>/);
  const html2=fs.readFileSync(path.join(__dirname,'../mobile/index.html'),'utf8');assert.match(html2,/href="#search" data-nav="search"/);
  const src=fs.readFileSync(path.join(__dirname,'../mobile/mobile.js'),'utf8');
  assert.match(src,/data-live-pick/);assert.match(src,/class="rule-tiles"/);assert.match(src,/class="cal-num">M\$\{i\+1\}/);assert.match(src,/function homeEventCard/);assert.match(src,/function searchView/);
});

test('règlement : tous les formats de manche (règlement + calendrier) et barème en grille', ()=>{
  const m=require('../mobile/mobile');
  assert.equal(typeof m.sportingFormats,'function');
  const ev={slug:'x',kind:'championship',points_config:{pointsScale:[25,18,15]},data:{eventInfo:{sportingStructured:{formats:['2 × 30 minutes','1 × 1 heure']}},roundFormats:{'2027-01-10':'3 × 20 minutes','2027-02-10':'2 × 30 minutes'},trackFormats:{'2027-03-01|spa/':'1 × 1 heure'}}};
  assert.equal(m.sportingFormats(ev).join(' | '),'2 × 30 minutes | 1 × 1 heure | 3 × 20 minutes');
  const html=m.structuredSportingPanel(ev);
  assert.doesNotMatch(html,/<b>Qualification<\/b>/);
  const quali=m.structuredSportingPanel({slug:'x',kind:'cup',points_config:{},data:{eventInfo:{sportingStructured:{formats:['2 × 20 minutes','15 minutes qualif']}}}});
  assert.match(quali,/<small>Qualification<\/small><b>15 min<\/b><\/div><div><small>Format<\/small><b>2 × 20 min</);
  assert.match(quali,/<b>Qualification<\/b><span>15 minutes<\/span><\/div><div class="rule-row"><b>Manche<\/b><span>2 × 20 minutes</);
  assert.match(html,/Manche<\/b><span>2 × 30 minutes · 1 × 1 heure · 3 × 20 minutes/);
  assert.match(html,/<div class="rule-row rule-row-wide"><b>Distribution des points<\/b><span class="points-scale"><span><small>P1<\/small>25<\/span><span><small>P2<\/small>18<\/span><span><small>P3<\/small>15<\/span><\/span>/);
});
