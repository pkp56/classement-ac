'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const views=require('../mobile/event-views');

test('résultats mobiles : vrai classement, points, sanctions et absence de cadre PC',()=>{
  const ev={slug:'cup',name:'Cup <script>',data:{}};
  const computed={standings:[{name:'Alice',team:'A',total:42}],rounds:[{number:1,date:'2026-09-23',track:'riverside',sessions:[{type:'RACE',results:[{name:'Alice',laps:5,finalTime:123000,points:41},{name:'Bob',laps:4,comDQ:true,points:0}]}]}]};
  const html=views.resultView(ev,computed);
  assert.match(html,/Cup &lt;script&gt;/);assert.match(html,/Alice/);assert.match(html,/42/);assert.match(html,/41/);assert.match(html,/DQ/);assert.match(html,/2:03\.000/);assert.doesNotMatch(html,/<iframe/);
  assert.match(views.resultView(ev,{standings:[],rounds:[]}),/Aucune qualification ni course importée/);
});

test('résultats mobiles : le classement Joker n’est affiché que si l’événement l’active',()=>{
  const ev={slug:'cup',name:'Cup',data:{}};
  const computed={standings:[{name:'Alice',team:'A',total:42,joker:30}],rounds:[],jokerEnabled:false};
  const html=views.resultView(ev,computed);
  assert.match(html,/Alice/);
  assert.doesNotMatch(html,/Classement Joker/);
  assert.match(views.resultView(ev,{...computed,jokerEnabled:true}),/Classement Joker/);
  // Ancien moteur sans indicateur : comportement précédent conservé.
  assert.match(views.resultView(ev,{standings:computed.standings,rounds:[]}),/Classement Joker/);
});

test('fiche voiture mobile : données de l’événement, livrées locales sûres et traduction',()=>{
  const image='assets/mod-previews/'+'a'.repeat(64)+'.jpg';
  const ev={slug:'cup',name:'Cup',data:{sheetTranslations:{'car:alfa':'Description française'},carSheets:[{id:'alfa',name:'Alfa <GT>',brand:'Alfa',year:1967,metadataAvailable:true,specs:{bhp:'180 bhp',weight:'700 kg'},liveries:[{image,name:'Écurie'},{image:'https://evil.invalid/x',name:'Intrus'}],powerCurve:[{rpm:1000,value:10}]}]}};
  const html=views.carView(ev);
  assert.match(html,/Alfa &lt;GT&gt;/);assert.match(html,/180 bhp/);assert.match(html,/Description française/);assert.match(html,/data-livery-select/);assert.match(html,/1000 tr\/min/);
  assert.doesNotMatch(html,/evil\.invalid|<iframe/);assert.match(html,new RegExp('/assets/mod-previews/'+'a'.repeat(64)));
  assert.match(views.carView({slug:'lola-t290-gdsp-championnat-2026',name:'Lola',data:{}}),/Lola T290/);
});

test('fiche circuit mobile : fiche importée prioritaire et date réelle des sessions',()=>{
  const ev={slug:'lola-t290-gdsp-championnat-2026',name:'Lola',data:{sessions:[{track:'spa',date:'2026-09-09T21:00:00Z'}],circuitRounds:[{round:1,id:'spa',name:'Spa à jour',driverFolder:'spa',lengthStr:'7 km'}]}};
  const base={rounds:[{round:1,id:'spa',name:'Spa ancien',driverFolder:'spa',date:'2025-01-01',outline:{path:'M0 0 L10 10',viewBox:'0 0 100 100'}}]};
  const html=views.circuitView(ev,base);
  assert.match(html,/Spa à jour/);assert.doesNotMatch(html,/Spa ancien/);assert.match(html,/9 septembre 2026/);assert.match(html,/7 km/);assert.match(html,/<svg/);assert.doesNotMatch(html,/<iframe/);
  base.rounds[0].outline.path='M0 0" onload="alert(1)';assert.doesNotMatch(views.circuitView(ev,base),/<svg/);
});

test('replays vidéo mobiles : une vidéo par course, URLs locales uniquement, course sans vidéo annoncée',()=>{
  const ev={slug:'cup',name:'Cup <b>',data:{}};
  const computed={standings:[],rounds:[
    {number:1,date:'2026-11-05',track:'monza',sessions:[{type:'QUALIFY',results:[]},{type:'RACE',results:[]},{type:'RACE',results:[]}]},
    {number:2,date:'2026-11-19',track:'spa',sessions:[{type:'RACE',results:[]},{type:'RACE',results:[]}]}
  ]};
  const videos=[
    {slug:'cup',round:1,course:1,size:52428800,url:'/api/videos/cup-m1-course-1.mp4'},
    {slug:'cup',round:2,course:2,size:1073741824,url:'/api/videos/cup-m2-course-2.mp4'},
    {slug:'autre',round:1,course:1,size:1,url:'/api/videos/autre-m1-course-1.mp4'},
    {slug:'cup',round:2,course:1,size:1,url:'https://evil.invalid/x.mp4'},
    {slug:'cup',round:1,course:2,size:1,url:'/api/videos/../../etc/passwd.mp4'}
  ];
  const html=views.replayView(ev,computed,videos);
  assert.match(html,/Cup &lt;b&gt;/);
  assert.equal((html.match(/<video /g)||[]).length,2);
  assert.match(html,/<video controls preload="metadata" playsinline src="\/api\/videos\/cup-m1-course-1\.mp4"/);
  assert.match(html,/<video controls preload="metadata" playsinline src="\/api\/videos\/cup-m2-course-2\.mp4"/);
  assert.equal((html.match(/Vidéo à venir/g)||[]).length,2,'les deux courses sans vidéo');
  assert.match(html,/50 Mo/);assert.match(html,/1\.00 Go/);
  assert.doesNotMatch(html,/evil\.invalid|autre-m1-course-1|etc\/passwd/);
  assert.match(html,/\/api\/replays\/cup-m2-course-1\.acreplay/,'le replay Assetto Corsa reste proposé');
  assert.doesNotMatch(html,/<iframe/);
  assert.match(views.replayView(ev,{standings:[],rounds:[]},[]),/Aucune manche importée/);
  assert.match(views.replayView(ev,computed,[]),/Aucune vidéo pour le moment/);
  assert.equal(views.formatBytes(512),'1 Ko');assert.equal(views.formatBytes(1572864),'1.5 Mo');assert.equal(views.formatBytes(0),'—');
});

test('résultats mobiles : drapeau de nationalité devant le pilote (classement et résultats de session), rien sans saisie',()=>{
  const ev={slug:'cup',name:'Cup',data:{driverNationalities:{alice:'fr'}}};
  const computed={standings:[{id:'alice',name:'Alice',team:'A',total:42},{id:'bob',name:'Bob',team:'B',total:30}],rounds:[{number:1,date:'2026-09-23',track:'riverside',sessions:[{type:'RACE',results:[{id:'alice',name:'Alice',team:'A',laps:5,finalTime:123000,points:10},{id:'bob',name:'Bob',team:'B',laps:5,finalTime:124000,points:8}]}]}]};
  const html=views.resultView(ev,computed);
  assert.ok((html.match(/driver-flag/g)||[]).length>=2,'classement + résultat de course : Alice porte le drapeau dans chaque tableau');
  assert.doesNotMatch(html,/<img class="driver-flag" src="\/(?!assets\/flags\/[a-z]{2}\.svg")/,'seuls les SVG locaux du dossier flags sont utilisés');
  assert.match(html,/<img class="driver-flag" src="\/assets\/flags\/fr\.svg" alt="Drapeau : France" title="France" loading="lazy"><a class="driver-link" href="#driver=cup&amp;id=alice">Alice<\/a>/);
  assert.doesNotMatch(html,/flags\/[a-z]{2}\.svg"[^>]*><a class="driver-link" href="#driver=cup&amp;id=bob">/);
  const legacy=views.resultView({slug:'cup',name:'Cup',data:{}},computed);
  assert.doesNotMatch(legacy,/driver-flag/,'événement sans nationalité : rendu inchangé');
});

test('résultats mobiles : l’annuaire global des nationalités prime sur la saisie de l’événement',()=>{
  const ev={slug:'cup',name:'Cup',data:{driverNationalities:{alice:'fr'}}};
  const computed={standings:[{id:'alice',name:'Alice',team:'A',total:42},{id:'bob',name:'Bob',team:'B',total:30}],rounds:[{number:1,date:'2026-09-23',track:'riverside',sessions:[{type:'RACE',results:[{id:'alice',name:'Alice',team:'A',laps:5,finalTime:123000,points:10},{id:'bob',name:'Bob',team:'B',laps:5,finalTime:124000,points:8}]}]}]};
  views.setGlobalDrivers({alice:{nationality:'be'},bob:{nationality:'ZZ'}});
  const html=views.resultView(ev,computed);
  assert.match(html,/<img class="driver-flag" src="\/assets\/flags\/be\.svg" alt="Drapeau : Belgique" title="Belgique" loading="lazy"><a class="driver-link" href="#driver=cup&amp;id=alice">Alice<\/a>/);
  assert.doesNotMatch(html,/flags\/fr\.svg/,'l’annuaire prime sur l’événement');assert.doesNotMatch(html,/flags\/zz\.svg/);
  views.setGlobalDrivers({});
  assert.match(views.resultView(ev,computed),/<img class="driver-flag" src="\/assets\/flags\/fr\.svg"[^>]*><a class="driver-link" href="#driver=cup&amp;id=alice">Alice<\/a>/,'retombée sur l’événement');
});
