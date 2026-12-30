const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const ROOT=path.resolve(__dirname,'..');
async function server(t,env={}){
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'gdsp-safety-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const exclusions=path.join(temp,'exclusions.json'),drivers=path.join(temp,'drivers.json'),layout=path.join(temp,'layout.json');
  const reservation=http.createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
  const port=reservation.address().port;await new Promise(r=>reservation.close(r));
  const child=spawn(process.execPath,['app.js'],{cwd:ROOT,env:{...process.env,PORT:String(port),EVENTS_SOURCE:'local',DATABASE_URL:'',EVENTS_DATABASE_URL:'',ADMIN_USERNAME:'staff',ADMIN_PASSWORD:'test-password-only',JWT_SECRET:'test-secret-local-with-enough-characters',GLOBAL_EXCLUSIONS_FILE:exclusions,GLOBAL_DRIVERS_FILE:drivers,LAYOUT_SETTINGS_FILE:layout,LIVE_TIMING_ENABLED:'0',LIVE_MIRROR_FILE:'off',TELEMETRY_ENABLED:'0',TELEMETRY_DATABASE_URL:'',TELEMETRY_STORE_FILE:path.join(temp,'telemetry.json'),...env}});
  t.after(()=>{child.kill()});
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('startup timeout')),10000);
    child.on('exit',code=>{clearTimeout(timer);reject(Error('exit '+code))});
    child.stdout.on('data',s=>{if(String(s).includes('démarré')){clearTimeout(timer);resolve()}});
  });
  const url='http://127.0.0.1:'+port;
  const call=(p,opts={})=>fetch(url+p,opts);
  const login=async()=>{
    const r=await call('/api/admin/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'staff',password:'test-password-only'})});
    assert.equal(r.status,200);return (await r.json()).token;
  };
  return {call,login,exclusions,drivers,layout,url};
}
test('local : exclusions lisibles, écriture authentifiée atomique et erreur de fichier visible',async t=>{
  const {call,login,exclusions}=await server(t);
  let r=await call('/api/global-exclusions');assert.equal(r.status,200);assert.deepEqual((await r.json()).ids,{});
  assert.equal((await call('/api/global-exclusions',{method:'PUT',headers:{'content-type':'application/json'},body:'{"ids":{"p1":true}}'})).status,401);
  const token=await login();const headers={'content-type':'application/json',authorization:'Bearer '+token};
  assert.equal((await call('/api/global-exclusions',{method:'PUT',headers,body:'{"ids":{"p1":true,"notbool":"true"}}'})).status,200);
  assert.deepEqual((await (await call('/api/global-exclusions')).json()).ids,{p1:true});
  assert.equal((await call('/api/global-exclusions',{method:'PUT',headers,body:'{"ids":{"p2":true}}'})).status,200);
  assert.deepEqual(JSON.parse(await fs.readFile(exclusions+'.bak','utf8')).ids,{p1:true});
  await fs.writeFile(exclusions,'broken json');
  r=await call('/api/global-exclusions');assert.equal(r.status,503);assert.equal((await r.json()).code,'exclusions-unavailable');
});
test('local : aucun proxy implicite, routes retirées explicites et readiness distincte du live',async t=>{
  let requests=0;const backend=http.createServer((req,res)=>{requests++;res.end('Service Suspended')});
  backend.listen(0,'127.0.0.1');await once(backend,'listening');t.after(()=>backend.close());
  const {call}=await server(t,{BACKEND_URL:'http://127.0.0.1:'+backend.address().port});
  for(const p of ['/api/events','/api/championship','/api/health']){
    const r=await call(p);assert.equal(r.status,503,p);assert.match(r.headers.get('content-type'),/json/);
  }
  assert.equal((await call('/api/state')).status,410);
  const state=await call('/api/live/state');assert.equal(state.status,200);assert.equal((await state.json()).enabled,false);
  assert.equal((await call('/api/save-championship')).status,405);
  for(const p of ['/health','/healthz']){const r=await call(p);assert.equal(r.status,200);assert.equal((await r.json()).backend,undefined);}
  assert.equal(requests,0,'pas de retour au backend suspendu');
});
test('proxy AssettoHosting : les trois routes rejettent les origines forgées sans requête sortante',async t=>{
  const {call,url,login}=await server(t);
  const target='http://fr2.assettohosting.com@127.0.0.1:'+new URL(url).port+'/healthz';
  const params=new URLSearchParams({server:target,uuid:'a'.repeat(36),eventId:'ev1',rawType:'RACE'});
  // Sans session admin : aucun relais public vers AssettoHosting.
  for(const p of ['/api/ah-practice?track=x&from=2026-01-01&to=2026-01-02','/api/ah-scan','/api/ah-championships','/api/ah-fetch?url='+encodeURIComponent(target),'/api/ah-championship-sessions?'+params,'/api/ah-championship-session-json?'+params]){
    const res=await call(p);assert.equal(res.status,401,p);
  }
  const auth={headers:{authorization:'Bearer '+(await login())}};
  let r=await call('/api/ah-fetch?url='+encodeURIComponent(target),auth);
  assert.equal(r.status,400);assert.match((await r.json()).error,/non autorisée/);
  r=await call('/api/ah-practice?'+new URLSearchParams({server:target,track:'x',from:'2026-01-01',to:'2026-01-02'}),auth);assert.equal(r.status,400);
  r=await call('/api/ah-practice?track=x&from=2026-01-03&to=2026-01-02',auth);assert.equal(r.status,400);
  assert.equal((await call('/data/ah-practice.json')).status,404);
  for(const route of ['/api/ah-championship-sessions','/api/ah-championship-session-json']){
    r=await call(route+'?'+params,auth);assert.equal(r.status,400,route);assert.match((await r.json()).error,/non autorisé/);
  }
});
test('mise à jour mobile : authentification navigateur et CSRF obligatoires, désactivée par défaut',async t=>{
  const {call,login,url}=await server(t);
  const token=await login();
  assert.equal((await call('/api/admin/mobile-update',{headers:{authorization:'Bearer '+token}})).status,401);
  assert.equal((await call('/api/admin/mobile-update/check',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:'{}'})).status,401);
  const logged=await call('/api/admin/login',{method:'POST',headers:{'content-type':'application/json','x-gdsp-session':'cookie',origin:url},body:JSON.stringify({username:'staff',password:'test-password-only'})});
  assert.equal(logged.status,200);const csrf=(await logged.json()).csrfToken,cookie=logged.headers.get('set-cookie').split(';')[0];
  const status=await call('/api/admin/mobile-update',{headers:{cookie}});assert.equal(status.status,200);assert.deepEqual(await status.json(),{enabled:false});
  const base={method:'POST',headers:{cookie,'content-type':'application/json'},body:'{}'};
  assert.equal((await call('/api/admin/mobile-update/check',base)).status,403);
  assert.equal((await call('/api/admin/mobile-update/check',{...base,headers:{...base.headers,'x-gdsp-csrf':csrf,origin:'https://attacker.example'}})).status,403);
  assert.equal((await call('/api/admin/mobile-update/check',{...base,headers:{...base.headers,'x-gdsp-csrf':csrf,origin:url}})).status,503);
  assert.equal((await call('/data/mobile-updates/request.json')).status,404);
});
test('mise à jour mobile : clé indépendante, essais limités même avec session administrateur',async t=>{
  const crypto=require('node:crypto'),key=crypto.randomBytes(32).toString('base64url');
  const hash=crypto.createHash('sha256').update(key).digest('hex');
  const {call,url}=await server(t,{GDSP_MOBILE_UPDATE_ENABLED:'1',GDSP_MOBILE_UPDATE_KEY_HASH:hash});
  const login=await call('/api/admin/login',{method:'POST',headers:{'content-type':'application/json','x-gdsp-session':'cookie',origin:url},body:JSON.stringify({username:'staff',password:'test-password-only'})});
  const csrf=(await login.json()).csrfToken,cookie=login.headers.get('set-cookie').split(';')[0];
  const headers={cookie,origin:url,'content-type':'application/json','x-gdsp-csrf':csrf};
  const post=k=>call('/api/admin/mobile-update/apply',{method:'POST',headers,body:JSON.stringify({target:'a'.repeat(40),key:k})});
  for(let i=0;i<5;i++)assert.equal((await post('x'.repeat(43))).status,403);
  assert.equal((await post(key)).status,429);
});
test('application mobile : coque et manifeste publics, aucune redirection hors origine',async t=>{
  const {call}=await server(t);
  const page=await call('/mobile/');assert.equal(page.status,200);assert.match(await page.text(),/GDSP · Mobile/);
  const manifest=await call('/mobile/manifest.webmanifest');assert.equal(manifest.status,200);assert.equal((await manifest.json()).start_url,'/mobile/');
  const sw=await call('/mobile/sw.js');assert.equal(sw.status,200);assert.match(sw.headers.get('cache-control'),/no-cache/);
});
test('les drapeaux locaux sont servis en SVG aux visiteurs',async t=>{
  const {call}=await server(t);
  const response=await call('/assets/flags/it.svg');
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/^image\/svg\+xml/);
  assert.match(await response.text(),/<svg/);
  assert.equal((await call('/assets/flags/zz.svg')).status,404);
});
test('aperçus de skin AH : rejettent les origines et chemins forgés',async t=>{
  const {call,url}=await server(t);
  const forged='http://fr2.assettohosting.com@127.0.0.1:'+new URL(url).port;
  for(const args of [
    {server:forged,model:'car',skin:'blue'},
    {server:'https://fr2.assettohosting.com:50648',model:'../secret',skin:'blue'},
    {server:'https://fr2.assettohosting.com:50648',model:'car',skin:'../secret'}
  ])assert.equal((await call('/api/ah-skin-preview?'+new URLSearchParams(args))).status,400);
});
test('aperçu AssettoHosting : réservé aux administrateurs et origine exacte obligatoire',async t=>{
  const {call,login}=await server(t);
  const path='/api/admin/ah-championship-preview?server='+encodeURIComponent('https://fr2.assettohosting.com@127.0.0.1:10000')+'&uuid=11111111-1111-1111-1111-111111111111';
  assert.equal((await call(path)).status,401);
  const token=await login();
  assert.equal((await call(path,{headers:{authorization:'Bearer '+token}})).status,400);
});
test('télémétrie : quota appliqué avant authentification et parse JSON',async t=>{
  const {call}=await server(t,{TELEMETRY_ENABLED:'1',TELEMETRY_TOKEN:'test-token',TELEMETRY_RATE_LIMIT_PER_MINUTE:'3'});
  const options={method:'POST',headers:{'content-type':'application/json'},body:'{}'};
  assert.equal((await call('/api/telemetry/push',options)).status,401);
  assert.equal((await call('/api/telemetry/push',{...options,body:'{invalid'})).status,400);
  assert.equal((await call('/api/telemetry/push',options)).status,401);
  const limited=await call('/api/telemetry/push',options);
  assert.equal(limited.status,429);assert.ok(Number(limited.headers.get('retry-after'))>0);
  assert.equal(limited.headers.get('cache-control'),'no-store');assert.equal((await limited.json()).code,'telemetry-rate-limited');
  assert.equal((await call('/healthz')).status,200);
});
test('télémétrie : limite de taille JSON et texte, enveloppe contrôlée',async t=>{
  const {call}=await server(t,{TELEMETRY_ENABLED:'1',TELEMETRY_TOKEN:'test-token'});
  function post(body,type){return call('/api/telemetry/push',{method:'POST',headers:{'content-type':type,'x-telemetry-token':'test-token'},body})}
  const big=JSON.stringify({track:'x'.repeat(270000)});
  for(const type of ['application/json','text/plain']){
    const r=await post(big,type);assert.equal(r.status,413,type);assert.match(r.headers.get('content-type'),/json/);
  }
  for(const body of [JSON.stringify({kind:'ping',track:'a'.repeat(161)}),JSON.stringify({kind:'measurement-poll',driver:[]})]){
    const r=await post(body,'text/plain');assert.equal(r.status,400);assert.equal((await r.json()).code,'telemetry-invalid-payload');
  }
  const ping=await post(JSON.stringify({kind:'ping',track:'essai',driver:{guid:'123',name:'Pilote'},car:'voiture'}),'text/plain');assert.equal(ping.status,200);
});
test('écritures locales refusées sans authentification, y compris reset, import et API inconnue',async t=>{
  const {call,login}=await server(t);
  const writes=[['POST','/api/save-championship'],['POST','/api/events'],['POST','/api/events/test-cup/data'],['PUT','/api/events/test-cup'],['DELETE','/api/events/test-cup'],['POST','/api/admin/reset'],['POST','/api/admin/circuits/import'],['POST','/api/admin/circuits/import-local'],['POST','/api/admin/local-mods/scan'],['POST','/api/results']];
  for(const [method,p] of writes){const r=await call(p,{method,headers:{'content-type':'application/json',authorization:'Bearer forged'},body:'{"confirmation":"REINIT_CHAMPIONNAT"}'});assert.equal(r.status,401,method+' '+p);}
  const token=await login(),headers={'content-type':'application/json',authorization:'Bearer '+token};
  assert.equal((await call('/api/admin/reset',{method:'POST',headers,body:'{}'})).status,400);
  assert.equal((await call('/api/admin/reset',{method:'POST',headers,body:'{"confirmation":"REINIT_CHAMPIONNAT"}'})).status,503);
  assert.equal((await call('/api/events',{method:'POST',headers,body:'{"slug":"test-cup","name":"Test"}'})).status,503);
});
test('headers compatibles inline, PDF stable, fichiers internes interdits et erreurs JSON',async t=>{
  const {call}=await server(t);
  const r=await call('/');assert.equal(r.status,503); // pas de DB dans ce scénario de test
  assert.equal(r.headers.get('x-content-type-options'),'nosniff');assert.equal(r.headers.get('x-powered-by'),null);
  assert.equal(r.headers.get('referrer-policy'),'strict-origin-when-cross-origin');
  const csp=r.headers.get('content-security-policy');assert.match(csp,/object-src 'none'/);assert.doesNotMatch(csp,/script-src/);
  assert.equal(r.headers.get('strict-transport-security'),null);
  const https=await call('/healthz',{headers:{'x-forwarded-proto':'https'}});assert.equal(https.headers.get('strict-transport-security'),'max-age=86400');
  for(const p of ['/tools/events/api.js','/%74ools/events/api.js','/assets/..%2ftools/events/api.js','/data/%67lobal-exclusions.json','/tools/lib/local-mods.js','/app.js','/.git/config','/data/global-exclusions.json','/data/global-drivers.json','/data/%67lobal-drivers.json','/data/layout-settings.json','/data/telemetry-store.json','/data/live-history.json'])assert.equal((await call(p)).status,404,p);
  const pdf=await call('/docs/reglement-piste-gdsp-v2024-12.pdf');assert.equal(pdf.status,200);assert.match(pdf.headers.get('content-type'),/application\/pdf/);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,4).toString(),'%PDF');
  const bad=await call('/api/events',{method:'POST',headers:{'content-type':'application/json'},body:'{invalid'});assert.equal(bad.status,400);assert.equal((await bad.json()).code,'request-error');
});
test('mode backend explicite : login reste possible et 503 distant est normalisé',async t=>{
  const backend=http.createServer((req,res)=>{
    req.resume();req.on('end',()=>{
      res.setHeader('content-type','application/json');
      if(req.url==='/api/admin/login')return res.end('{"token":"example"}');
      if(req.url==='/api/admin/verify')return res.end('{"ok":true}');
      res.statusCode=503;res.setHeader('content-type','text/html');res.end('Service Suspended by owner');
    });
  });backend.listen(0,'127.0.0.1');await once(backend,'listening');t.after(()=>backend.close());
  const {call}=await server(t,{EVENTS_SOURCE:'backend',BACKEND_URL:'http://127.0.0.1:'+backend.address().port});
  const login=await call('/api/admin/login',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});assert.equal(login.status,200);assert.equal((await login.json()).token,'example');
  const response=await call('/api/events');assert.equal(response.status,503);assert.equal((await response.json()).code,'upstream-unavailable');
});

test('reset local : sauvegarde obligatoire avant écriture, métadonnées conservées',async()=>{
  const {resetWithBackup}=require('../tools/events/reset');
  const calls=[],previous={slug:'cup',data:{sessions:[1],penMap:{x:1},posterImage:'image',modSelection:{cars:[{id:'car'}]}}};
  const store={get:async()=>previous,saveData:async(slug,data,user)=>{calls.push('write');assert.equal(data.sessions.length,0);assert.deepEqual(data.penMap,{});assert.equal(data.posterImage,'image');assert.equal(data.modSelection.cars[0].id,'car');return {updated_at:'now'};}};
  await resetWithBackup({store,slug:'cup',user:'admin',backup:async data=>{assert.equal(data,previous);calls.push('backup')}});
  assert.deepEqual(calls,['backup','write']);
  calls.length=0;
  await assert.rejects(resetWithBackup({store,slug:'cup',user:'admin',backup:async()=>{throw Error('disk full')}}),/disk full/);
  assert.deepEqual(calls,[]);
});

test('session navigateur réelle : login HTTPS, exclusions protégées CSRF et lecture télémétrie',async t=>{
  const {call}=await server(t);
  const open=cookie=>call('/api/admin/login',{method:'POST',headers:{'content-type':'application/json','x-gdsp-session':'cookie','x-forwarded-proto':'https',cookie},body:'{"username":"staff","password":"test-password-only"}'});
  assert.equal((await open('')).status,403,'réservé aux pilotes autorisés');
  // Session d'un pilote autorisé, signée comme par le serveur.
  const secret=require('node:crypto').createHmac('sha256',require('../tools/events/api').jwtSecret({JWT_SECRET:'test-secret-local-with-enough-characters'})).update('gdsp-commission-voter-v2').digest('hex');
  const login=await open('__Host-gdsp_voter='+require('jsonwebtoken').sign({role:'voter',driverId:'6842a9f87656',name:'Pikoupok'},secret,{expiresIn:60}));
  assert.equal(login.status,200);const j=await login.json();assert.equal(j.token,undefined);assert.equal(j.authenticated,true);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const headers={cookie,'x-forwarded-proto':'https','content-type':'application/json'};
  const body='{"ids":{"test-pilot":true}}';
  const blocked=await call('/api/global-exclusions',{method:'PUT',headers,body});assert.equal(blocked.status,403);
  assert.deepEqual((await(await call('/api/global-exclusions')).json()).ids,{});
  const saved=await call('/api/global-exclusions',{method:'PUT',headers:{...headers,'x-gdsp-csrf':j.csrfToken},body});assert.equal(saved.status,200);
  assert.deepEqual((await(await call('/api/global-exclusions')).json()).ids,{'test-pilot':true});
  const verified=await call('/api/admin/verify',{headers});assert.equal(verified.status,200);assert.equal((await verified.json()).user,'staff');
  const telemetry=await call('/api/telemetry/catalog',{headers});assert.notEqual(telemetry.status,401);assert.notEqual(telemetry.status,403);
  const noCsrf=await call('/api/admin/reset',{method:'POST',headers,body:'{"confirmation":"REINIT_CHAMPIONNAT"}'});assert.equal(noCsrf.status,403);
});

test('local : annuaire pilotes lisible par tous, écriture administrateur validée et atomique, fichier illisible signalé',async t=>{
  const {call,login,drivers}=await server(t);
  let r=await call('/api/global-drivers');assert.equal(r.status,200);const empty=await r.json();assert.deepEqual(empty.drivers,{});assert.equal(empty.source,'local');assert.equal(empty.updated_at,null);
  // Sans identifiant : 401, fichier non créé.
  const headers={'content-type':'application/json'};
  assert.equal((await call('/api/global-drivers',{method:'PUT',headers,body:'{"drivers":{"alice":{"nationality":"fr"}}}'})).status,401);
  await assert.rejects(fs.readFile(drivers),'ENOENT');
  const token=await login();const auth={...headers,authorization:'Bearer '+token};
  // Corps invalide : 400.
  assert.equal((await call('/api/global-drivers',{method:'PUT',headers:auth,body:'{"ids":{}}'})).status,400);
  assert.equal((await call('/api/global-drivers',{method:'PUT',headers:auth,body:'{"drivers":[1]}'})).status,400);
  // Entrées invalides écartées (code hors liste, sans drapeau local, identifiant trop long, entrée non objet) et signalées.
  r=await call('/api/global-drivers',{method:'PUT',headers:auth,body:JSON.stringify({drivers:{
    alice:{name:' Alice ',nationality:' fr '},bob:{nationality:'BE'},lower:{nationality:'fr'},
    nocode:{name:'No Code'},zz:{nationality:'ZZ'},weird:'FR',['x'.repeat(121)]:{nationality:'fr'}
  }})});
  assert.equal(r.status,200);const saved=await r.json();
  assert.equal(saved.count,3);assert.equal(saved.source,'local');assert.ok(Date.parse(saved.updated_at));
  assert.deepEqual([...saved.rejected].sort(),['nocode','weird','zz','x'.repeat(121)].sort());
  const stored=(await (await call('/api/global-drivers')).json()).drivers;
  assert.deepEqual(stored.alice,{nationality:'FR',name:'Alice',updated_at:stored.alice.updated_at});assert.ok(Date.parse(stored.alice.updated_at));
  assert.equal(stored.lower.nationality,'FR','code normalisé en majuscules');
  assert.deepEqual(Object.keys(stored).sort(),['alice','bob','lower']);
  const onDisk=JSON.parse(await fs.readFile(drivers,'utf8'));assert.equal(onDisk.drivers.bob.nationality,'BE');assert.equal(onDisk.updated_by,'staff');
  // Remplacement complet + sauvegarde .bak de l'état précédent.
  assert.equal((await call('/api/global-drivers',{method:'PUT',headers:auth,body:'{"drivers":{"carol":{"name":"Carol","nationality":"it"}}}'})).status,200);
  assert.deepEqual(Object.keys((await (await call('/api/global-drivers')).json()).drivers),['carol']);
  assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(drivers+'.bak','utf8')).drivers).sort(),['alice','bob','lower']);
  assert.ok((await fs.readdir(path.dirname(drivers))).every(f=>!f.endsWith('.tmp')),'aucun fichier temporaire résiduel');
  // Fichier illisible : 503 explicite, code documenté, rien n'est réécrit.
  await fs.writeFile(drivers,'broken json');
  r=await call('/api/global-drivers');assert.equal(r.status,503);assert.equal((await r.json()).code,'drivers-unavailable');
  assert.equal(await fs.readFile(drivers,'utf8'),'broken json');
});

test('local : mise en page (vignettes PNG, grille Pilotes, vignettes du site) — lecture de tous, écriture administrateur bornée, fichier illisible signalé',async t=>{
  const {call,login,layout}=await server(t);
  const headers={'content-type':'application/json'};
  let r=await call('/api/layout-settings');assert.equal(r.status,200);let j=await r.json();
  assert.deepEqual(j.png,{podiumThumbW:150,podiumThumbH:80,tableThumbW:100});assert.deepEqual(j.pilots,{columns:5,ratio:2.4,padding:14});assert.deepEqual(j.site,{sheetCarW:500,rankingThumbW:140,entrantsThumbW:128});assert.equal(j.updated_at,null);assert.equal(j.rules.png.podiumThumbW.min,80);assert.equal(j.rules.site.sheetCarW.min,200);assert.equal(j.rules.site.rankingThumbW.max,500);
  assert.equal((await call('/api/layout-settings',{method:'PUT',headers,body:'{"png":{"tableThumbW":80}}'})).status,401);
  await assert.rejects(fs.readFile(layout),'ENOENT');
  const token=await login();const auth={...headers,authorization:'Bearer '+token};
  // Hors bornes / non numériques / groupe invalide : 400 avec message, rien d'écrit.
  for(const body of ['{"png":{"podiumThumbW":500}}','{"pilots":{"columns":"beaucoup"}}','{"pilots":{"ratio":0.5}}','{"png":[]}','{"pilots":{"padding":-1}}','{"site":{"rankingThumbW":9999}}','{"site":{"rankingThumbW":501}}','{"site":{"sheetCarW":"large"}}','{"site":{"entrantsThumbW":10}}','{"site":[]}']){
    r=await call('/api/layout-settings',{method:'PUT',headers:auth,body});assert.equal(r.status,400,body);assert.equal((await r.json()).code,'invalid-layout');
  }
  await assert.rejects(fs.readFile(layout),'ENOENT');
  // Valeurs valides (partielles : les autres gardent leur défaut), arrondis, fichier + horodatage.
  r=await call('/api/layout-settings',{method:'PUT',headers:auth,body:JSON.stringify({png:{podiumThumbW:'199.6',podiumThumbH:60},pilots:{columns:4,ratio:1.85,padding:0},site:{sheetCarW:'640.4',rankingThumbW:100}})});
  assert.equal(r.status,200);j=await r.json();assert.equal(j.ok,true);
  assert.deepEqual(j.png,{podiumThumbW:200,podiumThumbH:60,tableThumbW:100});assert.deepEqual(j.pilots,{columns:4,ratio:1.9,padding:0});assert.deepEqual(j.site,{sheetCarW:640,rankingThumbW:100,entrantsThumbW:128});assert.ok(Date.parse(j.updated_at));
  const onDisk=JSON.parse(await fs.readFile(layout,'utf8'));assert.equal(onDisk.pilots.columns,4);assert.equal(onDisk.site.rankingThumbW,100);assert.equal(onDisk.updated_by,'staff');
  j=await (await call('/api/layout-settings')).json();assert.equal(j.png.podiumThumbW,200);assert.equal(j.pilots.ratio,1.9);assert.equal(j.rules.pilots.ratio.step,0.1);
  // Valeur hors bornes dans le fichier : défaut à la lecture (jamais de mise en page cassée), pas d'erreur 503.
  await fs.writeFile(layout,JSON.stringify({png:{podiumThumbW:9999},pilots:{columns:3},site:{entrantsThumbW:72}}));
  j=await (await call('/api/layout-settings')).json();assert.equal(j.png.podiumThumbW,150);assert.equal(j.pilots.columns,3);assert.equal(j.site.entrantsThumbW,72);assert.equal(j.site.rankingThumbW,140);
  await fs.writeFile(layout,'broken');r=await call('/api/layout-settings');assert.equal(r.status,503);assert.equal((await r.json()).code,'layout-unavailable');
  assert.equal((await call('/api/layout-settings',{method:'PUT',headers:auth,body:'{}'})).status,200,'réenregistrement possible après fichier illisible');
  // Miniature des classements : jusqu'à 500 px (borne haute demandée), 501 refusé (voir plus haut).
  r=await call('/api/layout-settings',{method:'PUT',headers:auth,body:JSON.stringify({site:{rankingThumbW:500}})});assert.equal(r.status,200);j=await r.json();assert.equal(j.site.rankingThumbW,500);
  j=await (await call('/api/layout-settings')).json();assert.equal(j.site.rankingThumbW,500);assert.equal(j.png.podiumThumbW,150,'les autres groupes absents reprennent leur défaut');
});
