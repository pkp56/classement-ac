'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process');const {once}=require('node:events');
const root=path.resolve(__dirname,'..');
test('La consultation des préréglages exige un admin et sépare les deux serveurs',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gdsp-cm-api-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 for(const [p,track] of [['SERVER_00','sugo'],['SERVER_01','monza']]){
  const d=path.join(dir,'presets',p);await fs.mkdir(d,{recursive:true});
  await fs.writeFile(path.join(d,'server_cfg.ini'),`[SERVER]\nNAME=Nom\nTRACK=${track}\nUDP_PORT=9600\nPASSWORD=top-secret\n`);
  await fs.writeFile(path.join(d,'entry_list.ini'),'[CAR_0]\nMODEL=car_a\nSKIN=red\nGUID=secret-guid\n');
 }
 const welcome=require('../tools/server-manager/csp-welcome').encodeWelcome('Bienvenue pilote','[SCRIPT_2]\nSCRIPT=https://example.org/telemetry.lua\n');
 await fs.mkdir(path.join(dir,'cfg'));await fs.writeFile(path.join(dir,'cfg','welcome_SERVER_00.txt'),welcome);await fs.writeFile(path.join(dir,'presets','SERVER_00','cm_welcome.txt'),welcome);
 await fs.appendFile(path.join(dir,'presets','SERVER_00','server_cfg.ini'),'WELCOME_MESSAGE=cfg/welcome_SERVER_00.txt\n[DATA]\nWELCOME_PATH=presets/SERVER_00/cm_welcome.txt\n');
 await fs.mkdir(path.join(dir,'game-content','cars','car_a','skins','red'),{recursive:true});
 await fs.mkdir(path.join(dir,'game-content','tracks','monza'),{recursive:true});
 const sock=net.createServer();sock.listen(0,'127.0.0.1');await once(sock,'listening');const port=sock.address().port;await new Promise(r=>sock.close(r));
 const child=spawn(process.execPath,['app.js'],{cwd:root,env:{...process.env,PORT:String(port),LIVE_TIMING_ENABLED:'0',EVENTS_SOURCE:'local',ADMIN_PASSWORD:'test-password',ADMIN_USERNAME:'admin',GDSP_AC_SERVER_ROOT:dir,GDSP_AC_CONTENT_ROOT:path.join(dir,'game-content'),GDSP_CM_IMPORT_ROOT:path.join(dir,'imports'),GDSP_AC_BACKUP_ROOT:path.join(dir,'backups')},stdio:['ignore','pipe','pipe']});
 t.after(()=>child.kill('SIGKILL'));
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('démarrage trop long')),15000);child.stdout.on('data',d=>{if(String(d).includes('démarré')){clearTimeout(timer);resolve()}});child.on('exit',()=>{clearTimeout(timer);reject(Error('serveur arrêté'))})});
 const base=`http://127.0.0.1:${port}`;
 assert.equal((await fetch(base+'/api/server-manager/presets/local1')).status,401);
 assert.equal((await fetch(base+'/api/server-manager/inventory')).status,401);
 assert.equal((await fetch(base+'/api/server-manager/presets/local1/csp')).status,401);
 const login=await fetch(base+'/api/admin/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'admin',password:'test-password'})});const auth=await login.json();assert.ok(auth.token);
 const headers={authorization:'Bearer '+auth.token};
 const inventory=await (await fetch(base+'/api/server-manager/inventory',{headers})).json();assert.equal(inventory.cars[0].id,'car_a');assert.equal(inventory.tracks[0].id,'monza');
 const first=await fetch(base+'/api/server-manager/presets/local1',{headers}),second=await fetch(base+'/api/server-manager/presets/local2',{headers});
 assert.equal(first.status,200);assert.equal(second.status,200);const text=await first.text();assert.doesNotMatch(text,/top-secret|secret-guid|9600/);assert.equal(JSON.parse(text).settings.SERVER.TRACK,'sugo');assert.equal((await second.json()).settings.SERVER.TRACK,'monza');
 const preset=JSON.parse(text),payload={configRevision:preset.revision,entryRevision:preset.entryRevision,configChanges:[{section:'SERVER',key:'TRACK',value:'monza'}],entryChanges:[]};
 const route=base+'/api/server-manager/presets/local1/preview',jsonHeaders={...headers,'content-type':'application/json'};
 assert.equal((await fetch(route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)})).status,401);
 const csp=await (await fetch(base+'/api/server-manager/presets/local1/csp',{headers})).json();assert.equal(csp.available,true);assert.match(csp.config,/SCRIPT_2/);assert.doesNotMatch(JSON.stringify(csp),/Bienvenue pilote/);
 const cspOnly={configRevision:preset.revision,entryRevision:preset.entryRevision,configChanges:[],entryChanges:[],cspConfig:csp.config+'REQUIRED=0\n',welcomeRevision:csp.revision};
 const cp=await fetch(route,{method:'POST',headers:jsonHeaders,body:JSON.stringify(cspOnly)});assert.equal(cp.status,200);assert.equal((await cp.json()).cspChanged,true);
 assert.equal(await fs.readFile(path.join(dir,'presets','SERVER_00','cm_welcome.txt'),'utf8'),welcome);
 const preview=await fetch(route,{method:'POST',headers:jsonHeaders,body:JSON.stringify(payload)});assert.equal(preview.status,200);
 const output=await preview.text();assert.doesNotMatch(output,/top-secret|secret-guid|9600/);assert.match(output,/monza/);
 const stale=await fetch(route,{method:'POST',headers:jsonHeaders,body:JSON.stringify({...payload,entryRevision:'stale'})});assert.equal(stale.status,400);assert.match((await stale.json()).error,/changé/);
 const blocked=await fetch(route,{method:'POST',headers:jsonHeaders,body:JSON.stringify({...payload,configChanges:[{section:'SERVER',key:'UDP_PORT',value:'1'}]})});assert.equal(blocked.status,400);
 assert.match(await fs.readFile(path.join(dir,'presets','SERVER_00','server_cfg.ini'),'utf8'),/TRACK=sugo/);
 assert.match(await fs.readFile(path.join(dir,'presets','SERVER_01','server_cfg.ini'),'utf8'),/TRACK=monza/);
 assert.equal((await fetch(base+'/api/server-manager/presets/other',{headers})).status,404);
 const saveRoute=base+'/api/server-manager/presets/local1/save';
 assert.equal((await fetch(saveRoute,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)})).status,401);
 assert.equal((await fetch(saveRoute,{method:'POST',headers:jsonHeaders,body:JSON.stringify(payload)})).status,503);
 assert.equal((await fetch(base+'/api/server-manager/presets/local1/start',{method:'POST',headers:jsonHeaders,body:JSON.stringify({confirmation:'local1'})})).status,503);
 assert.equal((await fetch(base+'/api/server-manager/presets/local2/stop',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,401);
 assert.equal((await fetch(base+'/api/server-manager/presets/local1',{method:'POST',headers})).status,404);
 // Réglages exposés à l'interface : sans Windows ni interrupteurs, rien n'est autorisé, aucun chemin.
 assert.equal((await fetch(base+'/api/server-manager/capabilities')).status,401);
 const caps=await (await fetch(base+'/api/server-manager/capabilities',{headers})).json();
 assert.equal(caps.serverRoot,true);assert.equal(caps.canControl,false);assert.equal(caps.canWrite,false);assert.doesNotMatch(JSON.stringify(caps),/gdsp-cm-api|[\\/]/);
 // Sauvegardes : liste admin seulement, restauration fermée sans interrupteur ni Windows.
 assert.equal((await fetch(base+'/api/server-manager/presets/local1/backups')).status,401);
 const backups=await fetch(base+'/api/server-manager/presets/local1/backups',{headers});assert.equal(backups.status,200);
 const listed=await backups.json();assert.deepEqual(listed.backups,[]);assert.equal(listed.writesEnabled,false);
 assert.equal((await fetch(base+'/api/server-manager/presets/local1/restore',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,401);
 assert.equal((await fetch(base+'/api/server-manager/presets/local1/restore',{method:'POST',headers:jsonHeaders,body:JSON.stringify({name:'x',confirmation:'local1',cmClosed:true})})).status,503);
 // Vignettes : admin seulement, 404 sans vignette ou identifiant invalide.
 assert.equal((await fetch(base+'/api/server-manager/skin-preview?car=car_a&skin=red')).status,401);
 assert.equal((await fetch(base+'/api/server-manager/skin-preview?car=car_a&skin=red',{headers})).status,404);
 await fs.writeFile(path.join(dir,'game-content','cars','car_a','skins','red','preview.jpg'),'JPEGDATA');
 const thumb=await fetch(base+'/api/server-manager/skin-preview?car=car_a&skin=red',{headers});assert.equal(thumb.status,200);
 assert.match(thumb.headers.get('content-type'),/image\/jpeg/);assert.equal(thumb.headers.get('x-content-type-options'),'nosniff');
 assert.equal((await fetch(base+'/api/server-manager/skin-preview?car=..&skin=red',{headers})).status,404);
 // Imports de mods : liste admin seulement, écritures fermées sans interrupteur ni Windows.
 assert.equal((await fetch(base+'/api/server-manager/content/imports')).status,401);
 const noImports=await (await fetch(base+'/api/server-manager/content/imports',{headers})).json();
 assert.equal(noImports.importRootReady,false);assert.deepEqual(noImports.archives,[]);assert.equal(noImports.writesEnabled,false);
 await fs.mkdir(path.join(dir,'imports'));await fs.writeFile(path.join(dir,'imports','mon-mod.zip'),require('./helpers/zip-helpers').carZip('ks_mod_car'));await fs.writeFile(path.join(dir,'imports','autre.7z'),'7z');
 const imports=await (await fetch(base+'/api/server-manager/content/imports',{headers})).json();
 assert.deepEqual(imports.archives.map(a=>[a.file,a.supported]),[['autre.7z',false],['mon-mod.zip',true]]);assert.deepEqual(imports.history,[]);
 for(const [route,body] of [['extract',{file:'mon-mod.zip',confirmation:'mon-mod.zip'}],['install',{folder:'mon-mod',kind:'cars',id:'ks_mod_car',confirmation:'ks_mod_car',cmClosed:true}],['rollback',{historyId:'x',confirmation:'x',cmClosed:true}]]){
  assert.equal((await fetch(base+'/api/server-manager/content/'+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})).status,401,route);
  assert.equal((await fetch(base+'/api/server-manager/content/'+route,{method:'POST',headers:jsonHeaders,body:JSON.stringify(body)})).status,503,route);
 }
 // Envoi d'un .zip : même barrière, et rien n'est écrit.
 const envoi=base+'/api/server-manager/content/upload?name=x.zip&size=100&offset=0';
 for(const [h,code] of [[{},401],[headers,503]]){
  assert.equal((await fetch(envoi,{headers:h})).status,code);
  assert.equal((await fetch(envoi,{method:'PUT',headers:{...h,'content-type':'application/octet-stream'},body:Buffer.alloc(100)})).status,code);
  assert.equal((await fetch(base+'/api/server-manager/content/upload/finish',{method:'POST',headers:{...h,'content-type':'application/json'},body:'{"name":"x.zip","size":100}'})).status,code);
 }
 assert.deepEqual((await fs.readdir(path.join(dir,'imports'))).sort(),['autre.7z','mon-mod.zip']);
 // Journal : les écritures refusées sont notées, pas les requêtes sans connexion ni les aperçus.
 assert.equal((await fetch(base+'/api/server-manager/audit')).status,401);
 let journal=[];
 const expected=['save','start','restore','mod-extract','mod-install','mod-rollback'];const complete=()=>expected.every(a=>journal.some(e=>e.action===a));
 for(let i=0;i<100&&!complete();i++){journal=(await (await fetch(base+'/api/server-manager/audit',{headers})).json()).entries;if(!complete())await new Promise(r=>setTimeout(r,50));}
 const actions=journal.map(e=>e.action);
 assert.ok(actions.includes('restore')&&actions.includes('mod-rollback')&&actions.includes('save'),actions.join(','));
 assert.ok(journal.every(e=>e.result==='refus'));assert.ok(!actions.includes('preview'));
 assert.equal(journal.find(e=>e.action==='restore').server,'local1');
 assert.match(journal.find(e=>e.action==='mod-extract').detail.error,/désactivée/);
 assert.equal(journal.filter(e=>e.action==='mod-extract').length,1);
 assert.doesNotMatch(JSON.stringify(journal),/top-secret|secret-guid/);
 // Course 2 : liste et aperçu admin, écriture fermée sans interrupteur ni Windows.
 assert.equal((await fetch(base+'/api/server-manager/presets/local1/race-results')).status,401);
 assert.deepEqual((await (await fetch(base+'/api/server-manager/presets/local1/race-results',{headers})).json()).results,[]);
 await fs.mkdir(path.join(dir,'results'));
 await fs.writeFile(path.join(dir,'results','2026_12_20_RACE.json'),JSON.stringify({Type:'RACE',TrackName:'sugo',TrackConfig:'',Result:[{CarId:0,DriverGuid:'secret-guid',DriverName:'Pilote',CarModel:'car_a',TotalTime:900000}]}));
 const races=await (await fetch(base+'/api/server-manager/presets/local1/race-results',{headers})).json();assert.equal(races.results[0].file,'2026_12_20_RACE.json');
 await fs.appendFile(path.join(dir,'presets','SERVER_00','server_cfg.ini'),'[RACE]\nNAME=Course\nLAPS=0\nTIME=15\n');
 const r2body={file:'2026_12_20_RACE.json',raceMode:{mode:'time',value:'25'},reverse:0};
 assert.equal((await fetch(base+'/api/server-manager/presets/local1/race2/preview',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(r2body)})).status,401);
 const r2=await fetch(base+'/api/server-manager/presets/local1/race2/preview',{method:'POST',headers:jsonHeaders,body:JSON.stringify(r2body)});
 const r2text=await r2.text();assert.equal(r2.status,200,r2text);assert.match(r2text,/Pilote/);assert.doesNotMatch(r2text,/secret-guid|top-secret|9600/);
 const bad=await fetch(base+'/api/server-manager/presets/local1/race2/preview',{method:'POST',headers:jsonHeaders,body:JSON.stringify({...r2body,file:'../x.json'})});assert.equal(bad.status,400);assert.match((await bad.json()).error,/invalide/);
 assert.equal((await fetch(base+'/api/server-manager/presets/local1/race2/save',{method:'POST',headers:jsonHeaders,body:JSON.stringify({...r2body,confirmation:'local1',cmClosed:true})})).status,503);
});
