'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process');const {once}=require('node:events');
const root=path.resolve(__dirname,'..');
test('Inventaire, mods et journal : réservés à l’admin, anciennes routes des préréglages retirées',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gdsp-cm-api-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 for(const [p,track] of [['SERVER_00','sugo'],['SERVER_01','monza']]){
  const d=path.join(dir,'presets',p);await fs.mkdir(d,{recursive:true});
  await fs.writeFile(path.join(d,'server_cfg.ini'),`[SERVER]\nNAME=Nom\nTRACK=${track}\nUDP_PORT=9600\nPASSWORD=top-secret\n`);
  await fs.writeFile(path.join(d,'entry_list.ini'),'[CAR_0]\nMODEL=car_a\nSKIN=red\nGUID=secret-guid\n');
 }
 await fs.mkdir(path.join(dir,'game-content','cars','car_a','skins','red'),{recursive:true});
 await fs.mkdir(path.join(dir,'game-content','tracks','monza'),{recursive:true});
 const sock=net.createServer();sock.listen(0,'127.0.0.1');await once(sock,'listening');const port=sock.address().port;await new Promise(r=>sock.close(r));
 const child=spawn(process.execPath,['app.js'],{cwd:root,env:{...process.env,PORT:String(port),LIVE_TIMING_ENABLED:'0',EVENTS_SOURCE:'local',ADMIN_PASSWORD:'test-password',ADMIN_USERNAME:'admin',GDSP_AC_SERVER_ROOT:dir,GDSP_AC_CONTENT_ROOT:path.join(dir,'game-content'),GDSP_CM_IMPORT_ROOT:path.join(dir,'imports'),GDSP_AC_BACKUP_ROOT:path.join(dir,'backups')},stdio:['ignore','pipe','pipe']});
 t.after(()=>child.kill('SIGKILL'));
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('démarrage trop long')),15000);child.stdout.on('data',d=>{if(String(d).includes('démarré')){clearTimeout(timer);resolve()}});child.on('exit',()=>{clearTimeout(timer);reject(Error('serveur arrêté'))})});
 const base=`http://127.0.0.1:${port}`;
 assert.equal((await fetch(base+'/api/server-manager/inventory')).status,401);
 const login=await fetch(base+'/api/admin/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'admin',password:'test-password'})});const auth=await login.json();assert.ok(auth.token);
 const headers={authorization:'Bearer '+auth.token};
 const inventory=await (await fetch(base+'/api/server-manager/inventory',{headers})).json();assert.equal(inventory.cars[0].id,'car_a');assert.equal(inventory.tracks[0].id,'monza');
 const jsonHeaders={...headers,'content-type':'application/json'};
 // Anciennes routes de la page Serveurs : disparues, et rien n'est écrit dans les préréglages.
 for(const [method,route] of [['GET','presets/local1'],['GET','presets/local1/csp'],['GET','presets/local1/backups'],['GET','presets/local1/race-results'],['GET','presets/local1/missing-content'],['GET','state'],['GET','capabilities'],['POST','presets/local1/save'],['POST','presets/local1/start'],['POST','presets/local1/stop'],['POST','presets/local1/restore'],['POST','presets/local1/race2/save']])
  assert.equal((await fetch(base+'/api/server-manager/'+route,{method,headers:jsonHeaders,body:method==='POST'?'{"confirmation":"local1"}':undefined})).status,404,route);
 assert.match(await fs.readFile(path.join(dir,'presets','SERVER_00','server_cfg.ini'),'utf8'),/TRACK=sugo/);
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
 assert.equal((await fetch(base+'/api/rc/servers/local1/start',{method:'POST',headers:jsonHeaders,body:JSON.stringify({confirmation:'local1',eventId:'x'})})).status,503);
 // Journal : les écritures refusées sont notées, pas les requêtes sans connexion.
 assert.equal((await fetch(base+'/api/server-manager/audit')).status,401);
 let journal=[];
 const expected=['start','mod-extract','mod-install','mod-rollback'];const complete=()=>expected.every(a=>journal.some(e=>e.action===a));
 for(let i=0;i<100&&!complete();i++){journal=(await (await fetch(base+'/api/server-manager/audit',{headers})).json()).entries;if(!complete())await new Promise(r=>setTimeout(r,50));}
 const actions=journal.map(e=>e.action);
 assert.ok(expected.every(a=>actions.includes(a)),actions.join(','));
 assert.ok(journal.every(e=>e.result==='refus'));
 assert.equal(journal.find(e=>e.action==='start').server,'local1');
 assert.match(journal.find(e=>e.action==='mod-extract').detail.error,/désactivée/);
 assert.equal(journal.filter(e=>e.action==='mod-extract').length,1);
 assert.doesNotMatch(JSON.stringify(journal),/top-secret|secret-guid/);
});
