'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
test('Live : deux tableaux distincts, carte récente et archive sans tableau en direct',async()=>{
 const page=fs.readFileSync(path.join(__dirname,'../live-timing.html'),'utf8');
 const code=page.slice(page.lastIndexOf('<script>')+8,page.lastIndexOf('</script>')).replace('})();',"window.__liveTest={render:render,history:function(v){viewingHistory=v;}};})();");
 const elements=new Map(),get=id=>{if(!elements.has(id))elements.set(id,{id,innerHTML:'',textContent:'',style:{},dataset:{},value:'',listeners:{},addEventListener(type,fn){this.listeners[type]=fn;}});return elements.get(id);};
 const storage={};
 class Source{addEventListener(){} close(){}}
 const blank={status:{status:'waiting',mode:'offline'},server:{},session:{},cars:[],events:[],updatedAt:new Date().toISOString()};
 const response=data=>({ok:true,json:async()=>data});
 const sandbox={localStorage:{getItem:k=>storage[k]||null,setItem:(k,v)=>{storage[k]=v;}},document:{getElementById:get},location:{search:'',origin:'https://example.test',href:'https://example.test/live-timing'},history:{replaceState(){}},navigator:{},URL,URLSearchParams,EventSource:Source,setInterval(){},setTimeout(){},clearInterval(){},console,fetch:async url=>response(url.includes('/api/live/map')?{available:true,track:'monza',layout:'gp',sourceTrack:'monza',sourceLayout:'gp',path:'M0 0 L100 100 Z',projection:{scale:1,originX:20,originY:30}}:url.includes('/api/live/config')?{localSources:[],httpSources:[]}:url.includes('/api/live/sessions')?{history:true,sessions:[]}:url.includes('/api/live/sectors')?{drivers:[]}:blank)};
 sandbox.window=sandbox;vm.createContext(sandbox);vm.runInContext(code,sandbox);await new Promise(r=>setImmediate(r));
 const live={status:{status:'live',mode:'acsp'},server:{name:'CM2',track:'monza',trackConfig:'gp'},session:{type:'practice'},updatedAt:new Date().toISOString(),events:[],bestLaps:[],cars:[{name:'Alice',connected:true,worldPosition:{x:10,z:20},laps:1},{name:'Bob',connected:false,laps:2}],storedTimes:[{name:'Alice',model:'lola',laps:1,connected:true},{name:'Bob',model:'alfa',laps:2,connected:false,bestLap:'1:30.000',averageLapMs:95000}]};
 sandbox.__liveTest.render(live);await new Promise(r=>setImmediate(r));
 assert.match(get('standings').innerHTML,/Alice/);assert.doesNotMatch(get('standings').innerHTML,/Bob/);
 assert.match(get('storedStandings').innerHTML,/Bob/);assert.doesNotMatch(get('storedStandings').innerHTML,/Alice/);
 assert.match(get('storedStandings').innerHTML,/1:35.000/);assert.doesNotMatch(get('storedStandings').innerHTML,/Tour en cours|Delta|Écart|Dernier tour/);
 get('columnSettings').listeners.change({target:{dataset:{id:'delta',action:'visible'},checked:false}});
 get('columnSettings').listeners.change({target:{dataset:{id:'driver',action:'width'},value:'220'}});
 get('columnSettings').listeners.click({target:{dataset:{id:'driver',action:'up'}}});
 sandbox.__liveTest.render(live);assert.doesNotMatch(get('standings').innerHTML,/<th>Delta<\/th>/);assert.match(get('standings').innerHTML,/data-column="driver"[\s\S]*?data-column="position"/);assert.match(get('standings').innerHTML,/width:220px/);assert.match(storage['gdsp-live-columns-v1'],/220/);
 assert.match(get('trackMap').innerHTML,/cx="30.0" cy="50.0"/);assert.match(get('trackMap').innerHTML,/Alice/);assert.doesNotMatch(get('trackMap').innerHTML,/Bob/);
 sandbox.__liveTest.render({...live,cars:live.cars.concat({name:'Voiture #3',driverIdentified:false,connected:false})});assert.equal(get('kDriversSub').textContent,'1 parti(s)');
 const row=(name,model,bestLapMs,bestLap)=>({name,model,laps:1,connected:false,bestLapMs,bestLap});
 const twice={...live,storedTimes:[row('Bob','alfa',null,null),row('Bob','lola',120119,'2:00.119'),row('bob ','alfa',116325,'1:56.325'),row('Carl','alfa',118000,'1:58.000')]};
 sandbox.__liveTest.render(twice);assert.equal(get('kBest').textContent,'1:56.325');assert.equal(get('kBestSub').textContent,'bob  · 1 tour');
 sandbox.__liveTest.render({...twice,bestLaps:[{name:'Alice',bestLap:'1:55.000',bestLapMs:115000,laps:3}]});assert.equal(get('kBest').textContent,'1:55.000');assert.equal(get('kBestSub').textContent,'Alice · 3 tours');
 sandbox.__liveTest.render(live);assert.equal(get('kBest').textContent,'—');assert.equal(get('kBestSub').textContent,'personne');
 sandbox.__liveTest.render(twice);assert.equal(get('storedCount').textContent,'2 pilotes');
 assert.match(get('storedStandings').innerHTML,/1:56\.325[\s\S]*1:58\.000/);assert.doesNotMatch(get('storedStandings').innerHTML,/2:00\.119/);
 sandbox.__liveTest.history(true);sandbox.__liveTest.render(twice);assert.match(get('storedStandings').innerHTML,/2:00\.119/);sandbox.__liveTest.history(false);
 sandbox.__liveTest.history(true);sandbox.__liveTest.render(live);
 assert.equal(get('liveStandingsPanel').style.display,'none');assert.equal(get('liveSidebar').style.display,'none');assert.match(get('storedStandings').innerHTML,/Alice/);assert.match(get('storedStandings').innerHTML,/Bob/);
});

test('En-têtes : déplacement et redimensionnement persistent malgré les mises à jour du direct',async()=>{
 const page=fs.readFileSync(path.join(__dirname,'../live-timing.html'),'utf8');
 const code=page.slice(page.lastIndexOf('<script>')+8,page.lastIndexOf('</script>')).replace('})();',"window.__liveTest={render:render};})();");
 const elements=new Map(),get=id=>{if(!elements.has(id))elements.set(id,{innerHTML:'',textContent:'',style:{},dataset:{},listeners:{},addEventListener(type,fn){this.listeners[type]=fn;},contains(){return true;},setPointerCapture(){this.captured=true;},hasPointerCapture(){return this.captured;},releasePointerCapture(){this.captured=false;},querySelector(){return this.table;},querySelectorAll(){return this.cols;}});return elements.get(id);};
 let hit=null;const storage={};class Source{addEventListener(){} close(){}}
 const blank={status:{status:'waiting',mode:'offline'},server:{},session:{},cars:[],events:[],updatedAt:new Date().toISOString()};
 const sandbox={localStorage:{getItem:k=>storage[k]||null,setItem:(k,v)=>{storage[k]=v;}},document:{getElementById:get,elementFromPoint(){return hit;}},location:{search:'',origin:'https://example.test',href:'https://example.test/live-timing'},history:{replaceState(){}},navigator:{},URL,URLSearchParams,EventSource:Source,setInterval(){},setTimeout(){},clearInterval(){},console,fetch:async url=>({ok:true,json:async()=>url.includes('/api/live/config')?{localSources:[],httpSources:[]}:url.includes('/api/live/sessions')?{history:true,sessions:[]}:url.includes('/api/live/sectors')?{drivers:[]}:blank})};
 sandbox.window=sandbox;vm.createContext(sandbox);vm.runInContext(code,sandbox);await new Promise(r=>setImmediate(r));
 const live={...blank,cars:[{name:'Alice',connected:true}]};sandbox.__liveTest.render(live);
 const panel=get('standings');panel.table={style:{}};panel.cols=Array.from({length:15},()=>({style:{}}));
 function header(id){return {dataset:{column:id},classList:{add(){},remove(){}},getBoundingClientRect(){return {left:100,width:100};},closest(selector){return selector==='th[data-column]'?this:null;}};}
 const driver=header('driver'),position=header('position');hit=position;
 const event=(target,x,y=0)=>({target,clientX:x,clientY:y,pointerId:1,isPrimary:true,pointerType:'mouse',button:0,preventDefault(){}});
 panel.listeners.pointerdown(event(driver,200));const previous=panel.innerHTML;sandbox.__liveTest.render({...live,cars:[{name:'Alice nouvelle',connected:true}]});assert.equal(panel.innerHTML,previous);
 panel.listeners.pointermove(event(driver,110));panel.listeners.pointerup(event(driver,110));
 assert.match(panel.innerHTML,/Alice nouvelle/);assert.match(panel.innerHTML,/data-column="driver"[\s\S]*?data-column="position"/);
 assert.equal(JSON.parse(storage['gdsp-live-columns-v1'])[0].id,'driver');
 const handle={closest(selector){return selector==='th[data-column]'?driver:selector==='.column-resize'?this:null;}};
 panel.listeners.pointerdown(event(handle,200));panel.listeners.pointermove(event(handle,270));assert.equal(panel.cols[0].style.width,'250px');panel.listeners.pointerup(event(handle,270));
 assert.equal(JSON.parse(storage['gdsp-live-columns-v1'])[0].width,250);assert.match(panel.innerHTML,/width:250px/);
 panel.listeners.pointerdown(event(handle,200));panel.listeners.pointermove(event(handle,900));panel.listeners.pointercancel(event(handle,900));assert.equal(JSON.parse(storage['gdsp-live-columns-v1'])[0].width,250);assert.match(panel.innerHTML,/width:250px/);
});

test('Visiteurs : aucun détail technique ; administrateur connecté : affichage complet',async()=>{
 const page=fs.readFileSync(path.join(__dirname,'../live-timing.html'),'utf8');
 for(const id of ['pitHint','copyCmd'])assert.match(page,new RegExp('class="[^"]*admin-only[^"]*" id="'+id+'"'));
 assert.match(page,/<div class="panel admin-only"[^>]*>\s*<h3>Diagnostic/);
 assert.equal((page.match(/<details class="admin-only"[^>]*><summary>Nettoyer/g)||[]).length,2);
 const code=page.slice(page.lastIndexOf('<script>')+8,page.lastIndexOf('</script>')).replace('})();',"window.__liveTest={render:render};})();");
 const run=async session=>{
  const elements=new Map(),classes=new Set(),get=id=>{if(!elements.has(id))elements.set(id,{innerHTML:'',textContent:'',style:{},dataset:{},addEventListener(){}});return elements.get(id);};
  class Source{addEventListener(){} close(){}}
  const offline={status:{status:'offline',mode:'acsp',error:'EADDRINUSE',udp:{host:'127.0.0.1'}},server:{},session:{},cars:[],updatedAt:new Date().toISOString(),events:[{kind:'error',text:'Erreur UDP : EADDRINUSE'},{kind:'info',text:'Écoute ACSP sur UDP 12000'},{kind:'session',text:'Fin de session — C:\\AC\\results\\race.json'},{kind:'lap',text:'Alice — tour 1:30.000'}]};
  const sandbox={localStorage:{getItem:()=>null,setItem(){}},document:{getElementById:get,body:{classList:{add:c=>classes.add(c)}}},location:{search:'',origin:'https://example.test',href:'https://example.test/live-timing'},history:{replaceState(){}},navigator:{},URL,URLSearchParams,EventSource:Source,setInterval(){},setTimeout(){},console,gdspAuth:{session},fetch:async url=>({ok:true,headers:{get:()=>'application/json'},json:async()=>url.includes('/api/live/config')?{localSources:[],httpSources:[{index:0,url:'http://203.0.113.7:8081',name:'Serveur 1'}],udp:{listenPort:12000,serverPort:12001}}:url.includes('/api/live/sessions')?{history:true,sessions:[]}:offline})};
  sandbox.window=sandbox;vm.createContext(sandbox);vm.runInContext(code,sandbox);await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));
  return {get,classes};
 };
 for(const session of [async()=>({authenticated:false}),async()=>{throw Error('panne');}]){
  const {get,classes}=await run(session);
  assert.equal(classes.has('is-admin'),false);
  assert.equal(get('bannerTitle').textContent,'Pas de direct pour le moment');assert.doesNotMatch(get('bannerBody').innerHTML,/UDP|server_cfg|EADDRINUSE/);
  assert.match(get('feed').innerHTML,/Alice/);assert.match(get('feed').innerHTML,/Fin de session</);assert.doesNotMatch(get('feed').innerHTML,/UDP|results/);
  assert.match(get('sourceSelect').innerHTML,/Serveur 1/);assert.doesNotMatch(get('sourceSelect').innerHTML,/203\.0\.113\.7/);
 }
 const {get,classes}=await run(async()=>({authenticated:true,csrfToken:'x'}));
 assert.equal(classes.has('is-admin'),true);assert.match(get('bannerBody').innerHTML,/server_cfg\.ini/);
 assert.match(get('feed').innerHTML,/Erreur UDP/);assert.match(get('feed').innerHTML,/race\.json/);assert.match(get('sourceSelect').innerHTML,/203\.0\.113\.7/);
});
