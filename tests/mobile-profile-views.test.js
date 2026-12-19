'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const views=require('../mobile/profile-views');
const rating={id:'ID&1',name:'<Alice>',team:'Team',level:2,score:68.4,count:10,windowCount:10,retainedCount:9,conductReviewed:1,conductPending:1,provisional:true,sportingProvisional:false,details:{regularite:40,proprete:50,vitesse:80,resultats:90},joker:{label:'Course <A>'},jokers:[{label:'Course <A>'},{label:'Course <B>'},{label:'Course <C>'}],window:[{label:'Course <A>',date:'2026-01-01',joker:true,axes:{proprete:null},conduct:{pending:true}}]};
const history=[{date:'2026-01-01',track:'spa',eventName:'Coupe <A>',eventSlug:'cup',position:2,grid:4,delta:2,collisions:1,best:90000,weekendBest:88000,weekendSession:'Q',consistency:1500}];
test('global : cartes accessibles, recherche, statut provisoire et sécurité',()=>{
 const html=views.globalList({ratings:[rating]});assert.match(html,/\/assets\/lvl2-confirme\.webp\?v=27/);assert.match(html,/alt="Niveau 2 · Confirmé"/);assert.match(html,/&lt;Alice&gt;/);assert.doesNotMatch(html,/<Alice>/);assert.match(html,/#global-driver=ID%261/);assert.match(html,/Provisoire \/ partiel/);assert.match(html,/data-driver-search/);assert.match(html,/5 courses/);assert.match(html,/<details class="global-info">/);assert.match(html,/40 dernières courses/);assert.doesNotMatch(html,/<iframe/);
});
test('fiche globale : audit, joker, propreté non qualifiée et historique',()=>{
 const html=views.profile(rating,rating,history,{global:true});assert.match(html,/\/assets\/lvl2-confirme\.png\?v=26/);assert.match(html,/Course &lt;A&gt;/);assert.match(html,/Course &lt;B&gt;/);assert.match(html,/Course &lt;C&gt;/);assert.match(html,/Jokers sportifs/);assert.match(html,/Décision à qualifier/);assert.match(html,/indisponible/);assert.match(html,/1:28.000/);assert.match(html,/\+1.50 s/);assert.match(html,/href="#event=cup"/);assert.doesNotMatch(html,/<iframe/);
});
test('visuel pilote : correspondance unique et chemins locaux contrôlés',()=>{
 const d={id:'id1',name:'Alice',team:'A',model:'alfa',skin:'racing'};
 const ev={data:{ahServer:'https://example.test:1234',ahEntrants:[{name:'Alice',team:'A',car:'alfa',skin:'racing'}],carSheets:[{id:'alfa',liveries:[{id:'racing',image:'assets/mod-previews/'+'b'.repeat(64)+'.jpg'}]}]}};
 assert.equal(views.driverImage(ev,d,[d]),'/assets/mod-previews/'+'b'.repeat(64)+'.jpg');
 ev.data.carSheets=[];assert.match(views.driverImage(ev,d,[d]),/^\/api\/ah-skin-preview\?/);
 ev.data.ahEntrants[0].car='../secret';assert.equal(views.driverImage(ev,d,[d]),'');
 ev.data.ahEntrants=[{name:'Alice',car:'other',skin:'x'},{name:'Alice',car:'other2',skin:'y'}];
 assert.match(views.driverImage(ev,d,[d]),/model=alfa/);
});
test('fiche événement : pilote sans course, saisies dangereuses et retour',()=>{
 const ev={slug:'cup',name:'Cup'};const d={id:'a&b',name:'Alice <img>',team:'A'};
 const list=views.eventList(ev,{drivers:[d]});assert.match(list,/#driver=cup&amp;id=a%26b/);assert.doesNotMatch(list,/<img>/);
 const html=views.profile(d,null,[],{slug:'cup',eventName:ev.name,photo:'data:image/png;base64,xyz" onerror="alert(1)'});assert.match(html,/Niveau à déterminer/);assert.match(html,/Aucune course enregistrée/);assert.doesNotMatch(html,/<img|onerror/);assert.match(html,/#pilots=cup/);
});

test('nationalité pilote (mobile) : drapeau dans la liste et la fiche, rien sans saisie, jamais sur le profil global',()=>{
  const d={id:'a&b',name:'Alice',team:'A'};
  const ev={slug:'cup',name:'Cup',data:{driverNationalities:{'a&b':'fr',other:'zz'}}};
  const list=views.eventList(ev,{drivers:[d,{id:'other',name:'Other',team:''}]});
  assert.match(list,/<img class="driver-flag" src="\/assets\/flags\/fr\.svg" alt="Drapeau : France" title="France" loading="lazy"><strong>Alice<\/strong>/);
  assert.equal((list.match(/driver-flag/g)||[]).length,1,'code invalide → pas de drapeau');
  const html=views.profile(d,null,[],{slug:'cup',eventName:ev.name,event:ev});
  assert.match(html,/<h1 class="page-title"><img class="driver-flag large" src="\/assets\/flags\/fr\.svg"[^>]*>Alice<\/h1><p>France · A<\/p>/);
  const none=views.profile({id:'x',name:'Noe',team:''},null,[],{slug:'cup',eventName:ev.name,event:ev});
  assert.doesNotMatch(none,/driver-flag/);assert.match(none,/<p>Pilote indépendant<\/p>/);
  const legacy=views.profile(d,null,[],{slug:'cup',eventName:ev.name});
  assert.doesNotMatch(legacy,/driver-flag/,'ancien appel sans événement : pas de drapeau, pas d’erreur');
  const global=views.profile(rating,rating,history,{global:true,event:ev});
  assert.doesNotMatch(global,/driver-flag/,'la nationalité est propre à un événement : jamais sur le profil global');
  const injected=views.profile({id:'e',name:'Eve',team:''},null,[],{slug:'cup',eventName:'Cup',event:{slug:'cup',name:'Cup',data:{driverNationalities:{e:'fr" onerror="alert(1)'}}}});
  assert.doesNotMatch(injected,/onerror|driver-flag/);
});

test('nationalité pilote (mobile) : l’annuaire global prime sur l’événement et s’applique au profil global',()=>{
  const d={id:'a&b',name:'Alice',team:'A'};
  const ev={slug:'cup',name:'Cup',data:{driverNationalities:{'a&b':'fr'}}};
  views.setGlobalDrivers({'a&b':{name:'Alice',nationality:'be'},bad:{nationality:'ZZ'},bad2:'fr'});
  const list=views.eventList(ev,{drivers:[d]});
  assert.match(list,/\/assets\/flags\/be\.svg" alt="Drapeau : Belgique" title="Belgique" loading="lazy"><strong>Alice/);
  assert.equal((list.match(/driver-flag/g)||[]).length,1);
  const html=views.profile(d,null,[],{slug:'cup',eventName:ev.name,event:ev});
  assert.match(html,/<h1 class="page-title"><img class="driver-flag large" src="\/assets\/flags\/be\.svg"[^>]*>Alice<\/h1><p>Belgique · A<\/p>/);
  // Profil inter-événements : le drapeau vient de l'annuaire (commun à tous les événements).
  const global=views.profile(rating,rating,history,{global:true});
  assert.doesNotMatch(global,/driver-flag/,'sans entrée dans l’annuaire : rien');
  views.setGlobalDrivers({[rating.id]:{nationality:'it'}});
  assert.match(views.profile(rating,rating,history,{global:true}),/<h1 class="page-title"><img class="driver-flag large" src="\/assets\/flags\/it\.svg"[^>]*>/);
  assert.match(views.globalList({ratings:[rating]}),/<div class="global-driver-name"><img class="driver-flag" src="\/assets\/flags\/it\.svg"[^>]*><strong>/);
  // Annuaire vidé : retombée sur la saisie antérieure de l'événement, rien sur le profil global.
  views.setGlobalDrivers({});
  assert.match(views.eventList(ev,{drivers:[d]}),/\/assets\/flags\/fr\.svg" alt="Drapeau : France" title="France" loading="lazy"><strong>Alice/);
  assert.doesNotMatch(views.profile(rating,rating,history,{global:true}),/driver-flag/);
});

test('fiche globale mobile : médianes visibles, indisponibilité et aucune médiane sur événement',()=>{
 const medians={regularite:{value:50,count:4},proprete:{value:75.5,count:4},vitesse:{value:0,count:2},resultats:{value:null,count:1}};
 const html=views.profile(rating,rating,history,{global:true,medians});
 assert.match(html,/Médiane du peloton : 50 \/ 100 · 4 pilotes/);
 assert.match(html,/Médiane du peloton : 76 \/ 100 · 4 pilotes/);
 assert.match(html,/Médiane du peloton : 0 \/ 100 · 2 pilotes/);
 assert.match(html,/Médiane indisponible · moins de 2 pilotes/);
 assert.equal((html.match(/class="global-median-marker"/g)||[]).length,3);
 assert.match(html,/profils provisoires inclus/);
 const event=views.profile(rating,rating,history,{global:false,slug:'cup',eventName:'Cup',medians});
 assert.doesNotMatch(event,/Médiane du peloton|global-median-marker|profils provisoires inclus/);
});

test('fiche mobile : courbe Global et tableau détaillé, absents de la fiche événement',()=>{
 const {profileTrendMarkup}=require('../assets/global-rating');
 const trendHtml=profileTrendMarkup([{ts:Date.parse('2026-01-01'),date:'2026-01-01',label:'Course <Cup>',sameTime:1,score:62.7,count:5,provisional:true}]);
 const html=views.profile(rating,rating,history,{global:true,trendHtml});
 assert.match(html,/Évolution du score/);assert.match(html,/global-trend-chart/);
 assert.match(html,/Course &lt;Cup&gt;/);assert.doesNotMatch(html,/Course <Cup>/);
 assert.match(html,/62\.7 \/ 100/);assert.match(html,/Provisoire \/ partiel/);assert.match(html,/Voir le détail des 1 point/);
 const event=views.profile(rating,rating,history,{global:false,slug:'cup',trendHtml});
 assert.doesNotMatch(event,/global-trend-chart|Évolution du score/);
});

test('historique mobile : plus récent d’abord même si les événements sont mélangés',()=>{
 const rows=[
  {...history[0],date:'2026-03-01T18:00:00Z',track:'matin'},
  {...history[0],date:'2026-01-01T20:00:00Z',track:'ancien'},
  {...history[0],date:'2026-03-01T21:00:00Z',track:'soir'},
  {...history[0],date:'invalide',track:'inconnu'},
  {...history[0],date:'2026-02-01T20:00:00Z',track:'milieu'}
 ];
 const before=JSON.stringify(rows);
 for(const options of [{global:true},{global:false,slug:'cup'}]){
  const html=views.profile(rating,rating,rows,options).split('Historique en course')[1];
  const order=['soir','matin','milieu','ancien','inconnu'].map(x=>html.indexOf('>'+x+'</h3>'));
  assert.ok(order.every(x=>x>=0),JSON.stringify(order));assert.deepEqual(order,[...order].sort((a,b)=>a-b));
 }
 assert.equal(JSON.stringify(rows),before);
});

test('fiche mobile lisible : accès rapides, repères Global, rythme défilant et historique replié',()=>{
 const rhythm=Array.from({length:10},(_,i)=>({eventName:'Cup <A>',track:'spa',bestMs:90000,avgMs:92000,gapSec:1.5,tag:'Q',valid:true,laps:12,pits:1}));
 const reperes={count:10,top5:7,gained:4,gridKnown:8,bestStreak:3,auto:8,cleanAuto:6};
 const html=views.profile(rating,rating,history,{global:true,rhythm,reperes,highlights:{rivals:[],bestPodium:0,bestTop:0}});
 assert.match(html,/aria-label="Sections de la fiche pilote"/);
 for(const target of ['scores','rythme','palmares','historique']){
  assert.match(html,new RegExp(`data-profile-jump="mobile-profile-${target}"`));assert.match(html,new RegExp(`id="mobile-profile-${target}"`));
 }
 assert.match(html,/Repères en course/);assert.match(html,/7 \/ 10/);assert.match(html,/grille connue · 50 %/);
 assert.match(html,/Courses sans incident détecté/);assert.match(html,/6 \/ 8 · 75 %/);
 assert.match(html,/Race consistency/);assert.match(html,/10 manches · fais défiler/);
 assert.match(html,/class="profile-rhythm-scroll is-scrollable" role="region"[^>]+tabindex="0"/);
 assert.equal((html.match(/class="profile-rhythm-row"/g)||[]).length,10);
 assert.match(html,/Cup &lt;A&gt;/);assert.doesNotMatch(html,/Cup <A>/);
 assert.match(html,/Moy\. 1:32\.000/);assert.match(html,/Δ rythme \+1\.50 s/);
 assert.match(html,/<section class="panel race-card profile-race-card"><details><summary>/);
 assert.match(html,/Comprendre la propreté/);
 const fewer=views.profile(rating,rating,history,{global:true,rhythm:rhythm.slice(0,8)});
 assert.doesNotMatch(fewer,/profile-rhythm-scroll is-scrollable|fais défiler pour voir la suite/);
 assert.doesNotMatch(fewer,/Repères en course/,'aucune statistique inventée sans données');
 const event=views.profile(rating,rating,history,{global:false,slug:'cup',rhythm,reperes});
 assert.doesNotMatch(event,/Repères en course/,'les repères Global ne s’appliquent pas aux fiches événement');
});
