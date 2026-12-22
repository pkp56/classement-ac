'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../mobile/mobile.js'),'utf8');
// Écrans d'administration chargés à la demande par mobile.js (Plus → Serveurs / Administration).
const adminSource=fs.readFileSync(path.join(__dirname,'../mobile/mobile-admin.js'),'utf8');
function browser(fetch){
  const listeners={},content={innerHTML:'',querySelector(){return null;},addEventListener(name,fn){listeners['content:'+name]=fn;}},output={innerHTML:'',textContent:''};
  const nav=['home','events','live','more'].map(value=>({dataset:{nav:value},attrs:{},setAttribute(k,v){this.attrs[k]=v},removeAttribute(k){delete this.attrs[k]}}));
  const subnavAnchors=['detail','pilots','car','circuit','replay'].map(s=>({dataset:{sub:s},href:'',attrs:{},setAttribute(k,v){this.attrs[k]=v},removeAttribute(k){delete this.attrs[k]}}));
  const bodyClasses=new Set();
  const body={classList:{add(c){bodyClasses.add(c)},remove(c){bodyClasses.delete(c)},toggle(c,force){if(force)bodyClasses.add(c);else bodyClasses.delete(c)},contains(c){return bodyClasses.has(c)}}};
  const subnav={hidden:true,querySelectorAll:sel=>sel==='a[data-sub]'?subnavAnchors:[]};
  const sandbox={document:{getElementById:id=>id==='content'?content:(id==='update-output'||id==='server-output')?output:id==='event-subnav'?subnav:null,body,querySelectorAll:()=>nav},location:{hash:'#home',origin:'https://gdsp.example'},window:{addEventListener:(k,fn)=>{listeners[k]=fn},confirm:()=>true},navigator:{onLine:true,serviceWorker:{register:()=>Promise.resolve()}},fetch,URL,URLSearchParams,Date,Intl,Promise,Set,Map,setTimeout:()=>1,clearTimeout:()=>{}};
  sandbox.AbortController=AbortController;
  sandbox.window.GDSPEntrantRoles=require('../assets/entrant-roles');
  sandbox.window.gdspMobileProfileViews=require('../mobile/profile-views');
  sandbox.window.gdspMobileEventViews=require('../mobile/event-views');
  sandbox.window.gdspMobileResults={calculate:()=>({standings:[],rounds:[]})};
  vm.createContext(sandbox);vm.runInContext(adminSource,sandbox);vm.runInContext(source,sandbox);
  return {sandbox,content,output,listeners,nav,subnav,subnavAnchors,body};
}
const reply=(value,status=200)=>({ok:status>=200&&status<300,status,json:async()=>value});
const tick=()=>new Promise(r=>setImmediate(r));
test('mobile : accueil, choix événement, données distinctes et live',async()=>{
  const calls=[];
  const b=browser(async url=>{
    calls.push(url);
    if(url==='/api/events')return reply({events:[{slug:'cup',name:'Coupe',kind:'cup'},{slug:'old',name:'Old',kind:'archive'}]});
    if(url==='/api/events/cup')return reply({slug:'cup',name:'Coupe',kind:'cup',data:{eventInfo:{briefing:'Bienvenue'},ahEntrants:[{name:'Alice',car:'car_id'}]}});
    if(url==='/api/live/status')return reply({enabled:false,status:{status:'offline'}});
    throw Error('unexpected '+url);
  });
  await tick();assert.match(b.content.innerHTML,/La passion de la course/);assert.match(b.content.innerHTML,/Coupe/);assert.doesNotMatch(b.content.innerHTML,/>Old</);
  b.sandbox.location.hash='#event=cup';await b.listeners.hashchange();assert.match(b.content.innerHTML,/Bienvenue/);assert.match(b.content.innerHTML,/Alice/);assert.equal(b.nav[1].attrs['aria-current'],'page');
  b.sandbox.location.hash='#live';await b.listeners.hashchange();assert.match(b.content.innerHTML,/Direct indisponible/);
  // La page événement charge en parallèle les valeurs par défaut de mise en page (taille des livrées des engagés)
  // et l'annuaire des pilotes (drapeaux).
  // L'accueil complète ensuite le bandeau du direct et la prochaine manche (requêtes non bloquantes).
  for(const url of ['/api/events','/api/events/cup','/api/layout-settings','/api/global-drivers','/api/live/config','/api/live/status'])assert.ok(calls.includes(url),url);
  assert.ok(calls.indexOf('/api/layout-settings')>calls.indexOf('/api/events'));
});
test('mobile : archives visibles et vues événement sans cadre intégré',async()=>{
  const b=browser(async url=>url==='/api/events'?reply({events:[
    {slug:'cup',name:'Cup',kind:'cup'},
    {slug:'lola-t290-2026',name:'Ancienne Lola',kind:'championship'},
    {slug:'lola-t290-gdsp-championnat-2026',name:'Lola archivée',kind:'archive'},
    {slug:'deleted',name:'Effacé',points_config:{_deleted:true}}
  ]}):url==='/api/events/cup'?reply({slug:'cup',name:'Cup',data:{eventInfo:{car:'Alfa'}}}):reply({enabled:false,status:{status:'offline'}}));
  await tick();assert.doesNotMatch(b.content.innerHTML,/Lola archivée|Ancienne Lola|Effacé/);
  b.sandbox.location.hash='#events';await b.listeners.hashchange();
  assert.match(b.content.innerHTML,/Archives/);assert.match(b.content.innerHTML,/Lola archivée/);
  assert.doesNotMatch(b.content.innerHTML,/Ancienne Lola|Effacé/);
  b.sandbox.location.hash='#detail=cup';await b.listeners.hashchange();
  assert.match(b.content.innerHTML,/Résultats & classement/);assert.doesNotMatch(b.content.innerHTML,/<iframe/);
  assert.equal(b.nav[1].attrs['aria-current'],'page');
  b.sandbox.location.hash='#car=cup';await b.listeners.hashchange();
  assert.match(b.content.innerHTML,/Fiche voiture/);assert.match(b.content.innerHTML,/Alfa/);assert.doesNotMatch(b.content.innerHTML,/<iframe/);
  b.sandbox.location.hash='#circuit=cup';await b.listeners.hashchange();
  assert.match(b.content.innerHTML,/Fiches circuit/);assert.doesNotMatch(b.content.innerHTML,/<iframe/);
  // Barre d'événement : visible avec le bon repère sur les pages d'événement
  assert.equal(b.subnav.hidden,false);
  assert.deepEqual(b.subnavAnchors.map(a=>a.href),['#detail=cup','#pilots=cup','#car=cup','#circuit=cup','#replay=cup']);
  assert.equal(b.subnavAnchors[3].attrs['aria-current'],'page');assert.equal(b.body.classList.contains('has-event-subnav'),true);
  b.sandbox.location.hash='#detail=cup';await b.listeners.hashchange();
  assert.equal(b.subnavAnchors[0].attrs['aria-current'],'page');assert.equal(b.subnavAnchors[3].attrs['aria-current'],undefined);
  b.sandbox.location.hash='#circuit=cup';await b.listeners.hashchange();
  b.sandbox.location.hash='#service=admin';await b.listeners.hashchange();
  assert.equal(b.subnav.hidden,true);assert.equal(b.body.classList.contains('has-event-subnav'),false);
  assert.doesNotMatch(b.content.innerHTML,/href="\/admin"/);assert.match(b.content.innerHTML,/Administration mobile complète/);assert.doesNotMatch(b.content.innerHTML,/<iframe/);
  assert.equal(b.nav[3].attrs['aria-current'],'page');
// La mise à jour du PC est affichée dans Administration, pas dans Plus
  assert.match(b.content.innerHTML,/Mise à jour du PC serveur/);
  b.sandbox.location.hash='#more';await b.listeners.hashchange();
  assert.doesNotMatch(b.content.innerHTML,/Mise à jour du PC serveur/);assert.match(b.content.innerHTML,/href="#service=admin"/);assert.match(b.content.innerHTML,/Mise à jour du site/);
  b.sandbox.location.hash='#service=live';await b.listeners.hashchange();
  assert.match(b.content.innerHTML,/En direct · /);assert.doesNotMatch(b.content.innerHTML,/<iframe/);
  assert.equal(b.nav[2].attrs['aria-current'],'page');
});
test('administration mobile : le panneau CM est intégré et aucun basculement vers /admin PC n’est proposé',()=>{
  const source=adminSource;
  assert.match(source,/mobile-cm-editor/);
  assert.match(source,/data-mobile-cm-load/);
  assert.match(source,/api\/server-manager\/presets\/.*\/preview/);
  assert.match(source,/data-mobile-add-scripts/);
  assert.match(source,/data-mobile-cm-preflight/);
  assert.match(source,/mobileCmPreflight\(button\)/);
  assert.doesNotMatch(source,/Outils complets d’administration ne sont pas encore adaptés/);
  assert.doesNotMatch(source,/href="\/admin" target="_blank"/);
  const appSource=fs.readFileSync(path.join(__dirname,'../app.js'),'utf8');
  const siteSource=require('./site-source').readSiteSource();
  assert.match(appSource,/\['\/admin','\/mobile\/admin'\]/);
  assert.match(appSource,/\/mobile\/admin\.css/);
  assert.match(siteSource,/\['\/admin','\/mobile\/admin'\]\.includes\(window\.location\.pathname\)/);
  assert.match(siteSource,/\+\(general\?renderPcUpdateCard\(\):''\)/);
  assert.match(siteSource,/MISE À JOUR · PC SERVEUR/);
  assert.match(siteSource,/checkCmPreflight\(this\)/);
  assert.match(siteSource,/Options CSP d’accueil/);
  assert.match(siteSource,/Il ne peut pas lire les cases de réglage affichées dans Content Manager/);
});
test('global mobile : chargement de tous les événements et refus d’un classement partiel',async()=>{
  let fail=false;const events=[{slug:'one',name:'One',kind:'cup'},{slug:'two',name:'Two',kind:'archive'}];
  const b=browser(async url=>{
    if(url==='/api/events')return reply({events});if(url==='/api/global-exclusions')return reply({ids:{hidden:true}});if(url==='/api/global-drivers')return reply({drivers:{}});
    if(url==='/api/events/one')return reply({...events[0],data:{sessions:[]}});
    if(url==='/api/events/two')return fail?reply({},503):reply({...events[1],data:{sessions:[]}});
    throw Error(url);
  });
  let input;b.sandbox.window.gdspMobileProfiles={global:(ev,hidden)=>{input={ev,hidden};return {ratings:[],history:()=>[]};}};
  await tick();b.sandbox.location.hash='#global';await b.listeners.hashchange();assert.match(b.content.innerHTML,/Classement Global · tous événements/);assert.equal(input.ev.length,2);assert.equal(input.hidden.hidden,true);
  fail=true;b.sandbox.location.hash='#global-driver=un';await b.listeners.hashchange();assert.match(b.content.innerHTML,/tous les événements n’ont pas pu être chargés/);assert.doesNotMatch(b.content.innerHTML,/Pas encore assez de données/);
});
test('fiches pilotes : itinéraire événement et identifiant encodé',async()=>{
  const b=browser(async url=>url==='/api/events'?reply({events:[]}):reply({slug:'cup',name:'Cup',data:{}}));
  const driver={id:'a&b',name:'Alice',team:'Team'};
  b.sandbox.window.gdspMobileProfiles={event:()=>({drivers:[driver],ratings:[],history:()=>[]})};
  await tick();b.sandbox.location.hash='#pilots=cup';await b.listeners.hashchange();assert.match(b.content.innerHTML,/#driver=cup&amp;id=a%26b/);
  b.sandbox.location.hash='#driver=cup&id=a%26b';await b.listeners.hashchange();assert.match(b.content.innerHTML,/Alice/);assert.match(b.content.innerHTML,/Aucune course enregistrée/);assert.doesNotMatch(b.content.innerHTML,/<iframe/);
});
test('télémétrie mobile : session obligatoire et synthèse protégée sans cadre',async()=>{
  const b=browser(async()=>reply({events:[]}));await tick();let authenticated=false,reads=0;
  b.sandbox.window.gdspAuth={session:async()=>({authenticated}),fetch:async url=>{assert.equal(url,'/api/telemetry/summary');reads++;return reply({rows:3,cars:[{car:'Alfa <GT>',track:'Spa',laps:3,bestLapMs:93200,fuelPerLap:2.3}]});}};
  b.sandbox.location.hash='#service=telemetry';await b.listeners.hashchange();
  assert.match(b.content.innerHTML,/Connecte-toi/);assert.equal(reads,0);
  authenticated=true;await b.listeners.hashchange();assert.equal(reads,1);assert.match(b.content.innerHTML,/Alfa &lt;GT&gt;/);assert.match(b.content.innerHTML,/1:33.200/);assert.match(b.content.innerHTML,/2.3 L/);assert.doesNotMatch(b.content.innerHTML,/<iframe/);
});
test('direct mobile : sélecteur de serveur CM1/CM2 transmis aux requêtes',async()=>{
  const urls=[];
  const b=browser(async url=>{
    urls.push(url);
    if(url==='/api/live/config')return reply({localSources:[{id:'local1',name:'Serveur CM 1'},{id:'local2',name:'Serveur CM 2'}],httpSources:[]});
    if(url.startsWith('/api/live/snapshot')){const two=url.includes('local2');return reply({status:{status:'online'},server:{name:two?'CM2':'CM1',track:'Spa'},session:{},cars:[],events:[]});}
    return reply({events:[]});
  });
  await tick();
  b.sandbox.location.hash='#service=live';await b.listeners.hashchange();
  assert.match(b.content.innerHTML,/data-live-source/);assert.match(b.content.innerHTML,/Serveur CM 2/);assert.match(b.content.innerHTML,/CM1/);
  assert.ok(urls.includes('/api/live/snapshot')); // aucune source forcée par défaut
  const select={value:'local2',matches:sel=>sel==='[data-live-source]'};
  await b.listeners['content:change']({target:select});
  await tick();await tick();await tick();await tick(); // le listener change n'attend pas show()
  assert.ok(urls.includes('/api/live/snapshot?source=local2'));
  b.sandbox.location.hash='#live';await b.listeners.hashchange();
  assert.match(b.content.innerHTML,/data-live-source/); // sélecteur aussi dans l'onglet Direct
});
test('mobile : erreur de réseau visible, aucune donnée ancienne présentée',async()=>{
  const b=browser(async()=>{throw Error('offline')});b.sandbox.navigator.onLine=false;await tick();
  assert.match(b.content.innerHTML,/hors ligne/);assert.match(b.content.innerHTML,/Réessayer/);
});
test('mobile : confirmation explicite, clé jamais conservée dans la page après envoi',async()=>{
  const calls=[],target='b'.repeat(40),key='C'.repeat(43);
  const b=browser(async()=>reply({events:[]}));await tick();
  b.sandbox.window.gdspAuth={session:async()=>({authenticated:true}),fetch:async(url,options)=>{
    calls.push([url,options]);
    if(url==='/api/admin/mobile-update')return reply({enabled:true,pending:false});
    if(url==='/api/admin/mobile-update/check')return reply({available:true,target});
    if(url==='/api/admin/mobile-update/apply')return reply({queued:true});
    throw Error(url);
  }};
  b.sandbox.location.hash='#service=admin';await b.listeners.hashchange();assert.match(b.content.innerHTML,/Vérifier les mises à jour/);
  const button={disabled:false,closest(selector){return selector==='[data-update-check]'?this:null}};
  await b.listeners['content:click']({target:button});assert.match(b.output.innerHTML,/Installer cette version/);
  assert.doesNotMatch(b.output.innerHTML,new RegExp(key));
  const form={id:'mobile-update-form',elements:{key:{value:key}}};
  await b.listeners['content:submit']({target:form,preventDefault(){}});
  assert.equal(form.elements.key.value,'');assert.match(b.output.textContent,/Demande transmise/);
  assert.deepEqual(JSON.parse(calls.find(([url])=>url==='/api/admin/mobile-update/apply')[1].body),{target,key});
  assert.doesNotMatch(b.output.textContent,new RegExp(key));
});
test('gestion serveur mobile : authentification, état des deux serveurs et commande ciblée',async()=>{
  const calls=[];const b=browser(async url=>url==='/api/events'?reply({events:[]}):reply({}));await tick();
  b.sandbox.window.gdspAuth={session:async()=>({authenticated:true}),fetch:async(url,options)=>{
    calls.push([url,options]);
    if(url==='/api/server-manager/state')return reply({available:true,servers:{local1:'running',local2:'stopped'},pending:{local1:false,local2:true}});
    if(url==='/api/server-manager/presets/local2/reconcile-stopped')return reply({accepted:true,message:'Blocage retiré.'});
    throw Error(url);
  }};
  b.sandbox.location.hash='#service=servers';await b.listeners.hashchange();
  assert.match(b.content.innerHTML,/Gestion des serveurs/);assert.match(b.content.innerHTML,/En cours/);assert.match(b.content.innerHTML,/Arrêté/);assert.match(b.content.innerHTML,/Démarrage en attente/);
  const button={disabled:false,dataset:{serverId:'local2',serverAction:'reconcile'},closest(selector){return selector==='[data-server-action]'?this:null}};
  await b.listeners['content:click']({target:button});
  assert.ok(calls.some(([url,options])=>url==='/api/server-manager/presets/local2/reconcile-stopped'&&JSON.parse(options.body).confirmation==='local2'));
  assert.match(b.output.textContent,/Blocage retiré/);
});

test('mobile : onglet Replay — une vidéo par course lue dans l’application, rien d’inventé sans vidéo',async()=>{
  const b=browser(async url=>{
    if(url==='/api/events/cup')return reply({slug:'cup',name:'Cup',kind:'cup',data:{}});
    if(url==='/api/videos')return reply({files:[
      {name:'cup-m1-course-2.mp4',slug:'cup',round:1,course:2,size:52428800,url:'/api/videos/cup-m1-course-2.mp4'},
      {name:'other-m1-course-1.mp4',slug:'other',round:1,course:1,size:1,url:'/api/videos/other-m1-course-1.mp4'},
      {name:'piege',slug:'cup',round:1,course:1,size:1,url:'https://evil.invalid/piege.mp4'}
    ]});
    throw Error('unexpected '+url);
  });
  b.sandbox.window.gdspMobileResults={calculate:()=>({standings:[],rounds:[{number:1,date:'2026-11-05',track:'monza',sessions:[{type:'RACE',results:[]},{type:'RACE',results:[]}]}]})};
  await tick();
  b.sandbox.location.hash='#replay=cup';await b.listeners.hashchange();
  const html=b.content.innerHTML;
  assert.match(html,/Replays vidéo/);assert.match(html,/1 vidéo disponible/);
  assert.equal((html.match(/<video /g)||[]).length,1,'un lecteur par vidéo disponible');
  assert.match(html,/<video controls preload="metadata" playsinline src="\/api\/videos\/cup-m1-course-2\.mp4"/);
  assert.equal((html.match(/Vidéo à venir/g)||[]).length,1,'la course sans vidéo reste annoncée');
  assert.doesNotMatch(html,/evil\.invalid|other-m1-course-1/,'jamais de vidéo d’un autre événement ni d’URL externe');
  assert.doesNotMatch(html,/<iframe/);
  assert.equal(b.nav[1].attrs['aria-current'],'page');assert.equal(b.subnav.hidden,false);
  assert.equal(b.subnavAnchors[4].attrs['aria-current'],'page');
  // Sans vidéo (ou API indisponible) : message explicite, aucun lecteur vide
  b.sandbox.fetch=async url=>url==='/api/events/cup'?reply({slug:'cup',name:'Cup',kind:'cup',data:{}}):reply({ok:false},500);
  b.sandbox.location.hash='#event=cup';await b.listeners.hashchange();
  b.sandbox.location.hash='#replay=cup';await b.listeners.hashchange();
  assert.match(b.content.innerHTML,/Aucune vidéo pour le moment/);assert.doesNotMatch(b.content.innerHTML,/<video /);
});

test('fiches pilotes : l’annuaire global des nationalités est chargé une seule fois et affiche les drapeaux',async()=>{
  const calls=[];
  const b=browser(async url=>{
    calls.push(url);
    if(url==='/api/global-drivers')return reply({drivers:{'a&b':{name:'Alice',nationality:'fr'},ghost:{nationality:'ZZ'}}});
    return reply({slug:'cup',name:'Cup',data:{}});
  });
  const driver={id:'a&b',name:'Alice',team:'Team'};
  b.sandbox.window.gdspMobileProfiles={event:()=>({drivers:[driver],ratings:[],history:()=>[]})};
  await tick();b.sandbox.location.hash='#pilots=cup';await b.listeners.hashchange();
  assert.match(b.content.innerHTML,/<img class="driver-flag" src="\/assets\/flags\/fr\.svg" alt="Drapeau : France" title="France" loading="lazy"><strong>Alice<\/strong>/);
  b.sandbox.location.hash='#driver=cup&id=a%26b';await b.listeners.hashchange();
  assert.match(b.content.innerHTML,/<h1 class="page-title"><img class="driver-flag large" src="\/assets\/flags\/fr\.svg"[^>]*>Alice<\/h1>/);
  assert.equal(calls.filter(u=>u==='/api/global-drivers').length,1,'annuaire chargé une seule fois par session');
  // Indisponible : aucun drapeau, la fiche s'affiche quand même (les vues sont des modules partagés : on repart d'un annuaire vide).
  require('../mobile/profile-views').setGlobalDrivers({});require('../mobile/event-views').setGlobalDrivers({});
  const c=browser(async url=>{if(url==='/api/global-drivers')return reply({error:'ko'},503);return reply({slug:'cup',name:'Cup',data:{}});});
  c.sandbox.window.gdspMobileProfiles={event:()=>({drivers:[driver],ratings:[],history:()=>[]})};
  await tick();c.sandbox.location.hash='#pilots=cup';await c.listeners.hashchange();
  assert.match(c.content.innerHTML,/<strong>Alice<\/strong>/);assert.doesNotMatch(c.content.innerHTML,/driver-flag/);assert.doesNotMatch(c.content.innerHTML,/Chargement…/);
});

test('fiche pilote mobile : raccourcis tactiles sans changer de page ni exposer de sélecteur libre',async()=>{
 const b=browser(async()=>reply({events:[]}));await tick();let scroll=0,focus=0;
 const original=b.sandbox.document.getElementById;
 b.sandbox.document.getElementById=id=>id==='mobile-profile-rythme'?{scrollIntoView:()=>scroll++,focus:()=>focus++}:original(id);
 const button={dataset:{profileJump:'mobile-profile-rythme'}};
 await b.listeners['content:click']({target:{closest:s=>s==='[data-profile-jump]'?button:null}});
 assert.equal(scroll,1);assert.equal(focus,1);assert.equal(b.sandbox.location.hash,'#home');
 button.dataset.profileJump='../../unsafe';await b.listeners['content:click']({target:{closest:s=>s==='[data-profile-jump]'?button:null}});
 assert.equal(scroll,1,'une cible étrangère à la fiche est refusée');
});
