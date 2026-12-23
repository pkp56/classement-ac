// Serveur GDSP : pages, événements PostgreSQL locaux et API de course.
// L’ancien backend ne sert que si EVENTS_SOURCE=backend est choisi explicitement.

const express = require('express');
const compression = require('compression');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');

const app = express();
app.disable('x-powered-by');
// Caddy installé sur ce PC : seul le proxy loopback peut déclarer HTTPS.
app.set('trust proxy', process.env.TRUST_PROXY || 'loopback');
app.use(require('./tools/lib/web-security').securityHeaders);
// Réduit le volume des réponses texte/JSON, y compris le flux live (SSE).
// Les clients SSE sont flushés à chaque événement plus bas pour ne pas retarder l'affichage.
app.use(compression());

const PORT = Number(process.env.PORT || 10000);
const BACKEND_URL = (process.env.BACKEND_URL || process.env.GDSP_API_URL || 'https://gdsp-render-backend.onrender.com').replace(/\/+$/,'');
const ROOT = __dirname;

// Fichiers interdits au public
const FORBIDDEN = /(^|\/)(?:\.env|node_modules|\.git|\.github|package\.json|package-lock\.json|README\.md|render\.yaml|\.gitignore|\.gitattributes|app\.js|seo\.js|tests?\/|backups?\/)/i;
// Avant tout parseur global : même une requête JSON invalide ou sans jeton
// consomme le quota et ne peut pas allouer le plafond général de 10 Mio.
const telemetryGuard = require('./tools/telemetry/ingress-guard');
app.use('/api/telemetry/push', telemetryGuard.createRateLimiter({limit:telemetryGuard.rateLimitFromEnv(process.env.TELEMETRY_RATE_LIMIT_PER_MINUTE)}));
app.use('/api/telemetry/push', express.json({ limit: telemetryGuard.BODY_LIMIT }));
app.use('/api/cleanliness/push', express.json({ limit: '64kb' }));
app.use('/api/race-control/status', express.json({ limit: '32kb' }));
app.use('/api/race-control/penalty', express.json({ limit: '32kb' }));
require('./tools/lib/json-body-limits').mountJsonBodyLimits(app,{trusted:req=>{
  if(require('./tools/lib/admin-session').hasAdminSession(req))return true;
  // Ancien backend : ses jetons ne se vérifient pas ici, il les contrôle lui-même.
  if(eventsSource()==='backend'&&/^Bearer\s+\S/.test(String(req.headers.authorization||'')))return true;
  if(req.path==='/api/live/push'){
    const expected=livePushToken(),given=String(req.get('X-Live-Token')||'').trim()||String(req.get('Authorization')||'').replace(/^Bearer\s+/i,'').trim();
    return !!expected&&safeEqual(given,expected);
  }
  return false;
}});
require('./tools/lib/admin-session').mountAdminSession(app,{source:()=>eventsSource()});
app.use((req, res, next) => {
  let publicPath;
  try{publicPath=decodeURIComponent(req.path).replace(/\\/g,'/')}catch(e){return res.status(400).json({error:'URL invalide.'});}
  if (FORBIDDEN.test(publicPath)||/(^|\/)\.|^\/tools(?:\/|$)|^\/data\/(?:global-exclusions|global-drivers|layout-settings|telemetry-store|cleanliness-advisory|commission-store|live-history|mobile-updates|cm-missing-content)(?:\.|\/|$)|\.(?:bak|log|sql|sqlite|db|pem|key|pfx)$/i.test(publicPath)) return res.sendStatus(404);
  next();
});

// --- PROXY API générique ---
function proxyRequest(req, res, opts = {}) {
  let target;
  try { target = new URL(opts.path || req.url, BACKEND_URL); } catch(e) { return res.status(400).end('URL invalide'); }
  const headers = Object.assign({}, req.headers);
  // Nettoyer les headers qui ne doivent pas être relayés
  delete headers.host;
  delete headers.connection;
  delete headers.origin;
  delete headers.referer;
  delete headers.cookie;
  delete headers['x-gdsp-csrf'];
  delete headers['x-gdsp-session'];
  delete headers['content-length'];
  delete headers['transfer-encoding'];
  delete headers['accept-encoding']; // évite les problèmes de décompression
  headers.host = target.host; // important pour HTTPS / Cloudflare
  const chunks = [];
  const send = (body) => {
    if (body && body.length) headers['content-length'] = Buffer.byteLength(body);
    else delete headers['content-length'];
    const method=(opts.method||req.method||'GET').toUpperCase();
    const proto = target.protocol === 'https:' ? https : http;
    const upTimeout=(method==='GET'||method==='HEAD')?25000:90000;
    const upstream = proto.request({
      protocol: target.protocol, hostname: target.hostname, port: target.port,
      path: target.pathname + target.search,
      method,
      headers,
      timeout: upTimeout,
      rejectUnauthorized: true,
    }, (upRes) => {
      if((upRes.statusCode||502)>=500&&req.path.startsWith('/api/')){
        upRes.resume();res.set('Retry-After','30');
        return res.status(503).json({error:'Le service distant est indisponible. Les données ne sont pas modifiées.',code:'upstream-unavailable'});
      }
      const responseHeaders={...upRes.headers};
      for(const key of ['content-security-policy','strict-transport-security','x-frame-options','x-content-type-options','referrer-policy','permissions-policy','x-powered-by'])delete responseHeaders[key];
      res.writeHead(upRes.statusCode || 502, responseHeaders);
      upRes.pipe(res);
    });
    upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
    upstream.on('error', (e) => {
      console.error('proxy error:', method, opts.path||req.url, '->', e.message);
      if (!res.headersSent) res.status(503).json({ error: 'Service distant indisponible. Réessaie dans quelques instants.', code:'upstream-unavailable' });
      else if (!res.writableEnded) res.end();
    });
    if (body) upstream.write(body);
    upstream.end();
  };
  if (opts.method) { send(opts.body); return; }
  if(req.method==='GET'||req.method==='HEAD'){send(null);return;}
  // Si le body a déjà été parsé par express.json() (pour nos endpoints POST locaux),
  // rawBody est disponible sur req. Sinon on lit le flux.
  if (req.rawBody && req.rawBody.length) { send(req.rawBody); return; }
  if (req.body && typeof req.body === 'object' && !req._bodyConsumed) {
    // body parsé: le resérialiser pour le relayer
    send(JSON.stringify(req.body));
    return;
  }
  req.on('data', c => chunks.push(c));
  req.on('end', () => send(chunks.length ? Buffer.concat(chunks) : null));
  req.on('error', () => { if (!res.headersSent) res.sendStatus(500); });
}

function proxyJson(opts, cb) {
  const target = new URL(opts.path, BACKEND_URL);
  const headers = Object.assign({}, opts.headers||{});
  headers['content-type']='application/json';
  headers['content-length']=Buffer.byteLength(opts.body||'{}');
  const proto = target.protocol==='https:'?https:http;
  const up = proto.request(target,{method:opts.method,headers,timeout:60000},(upRes)=>{
    const buf=[];upRes.on('data',c=>buf.push(c));upRes.on('end',()=>{cb(upRes.statusCode, Buffer.concat(buf).toString('utf8'), upRes.headers)});
  });
  up.on('error',e=>cb(0,'',{}));
  up.write(opts.body||'{}');up.end();
}

// /health et /healthz sont locaux ; /api/health vérifie aussi les dépendances.

// --- PROXY AssettoHosting pour import automatique ---
const ahSecurity = require('./tools/lib/assettohosting-fetch');
const AH_SERVERS = [...new Set((process.env.AH_SERVERS || ahSecurity.DEFAULT_SERVERS).split(',').map(s=>s.trim()).filter(Boolean).flatMap(s=>{
  try{return ahSecurity.configuredServers(s)}
  catch(_){console.warn('AssettoHosting : origine AH_SERVERS invalide ignorée.');return []}
}))];
const ahClient = ahSecurity.createAssettoHostingFetcher(AH_SERVERS);
const ahImageClient = ahSecurity.createAssettoHostingFetcher(AH_SERVERS,{maxBody:3*1024*1024});
const ahFetch = (url, timeoutMs=15000) => ahClient.fetch(url, timeoutMs);

function parisLocalToUtcDate(year, month, day, hour, minute){
  const utcGuess=Date.UTC(year,month-1,day,hour,minute,0);
  try{
    const fmt=new Intl.DateTimeFormat('en-US',{
      timeZone:'Europe/Paris',
      year:'numeric',month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',second:'2-digit',
      hour12:false
    });
    const parts=Object.fromEntries(fmt.formatToParts(new Date(utcGuess)).map(p=>[p.type,p.value]));
    const parisHour=Number(parts.hour)==24?0:Number(parts.hour);
    const asUtc=Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day),parisHour,Number(parts.minute),0);
    return new Date(utcGuess-(asUtc-utcGuess));
  }catch(_){
    return new Date(utcGuess);
  }
}

async function ahListResults(serverUrl){
  const r=await ahFetch(serverUrl.replace(/\/+$/,'')+'/results');
  if(r.status!==200)throw new Error('HTTP '+r.status);
  const html=r.body.toString('utf8');
  // Extract href="/results/download/XXXX.json"
  const re=/href="\/results\/download\/([^"]+\.json)"/g;
  const out=[];let m;
  while((m=re.exec(html))!==null){
    const filename=m[1];
    const parts=filename.replace(/\.json$/,'').split('_');
    if(parts.length<5)continue;
    const [y,mo,d,h,mi,...rest]=parts;
    const type=rest.pop().toUpperCase();
    const serverName=rest.join('_');
    const dObj=parisLocalToUtcDate(+y,+mo,+d,+h,+mi);
    if(!isFinite(dObj))continue;
    out.push({filename,url:serverUrl.replace(/\/+$/,'')+'/results/download/'+filename,type,date:dObj.toISOString(),sessionName:serverName});
  }
  return out;
}

// Outils d'import AssettoHosting : utilisés seulement par l'administration.
// Réservés à l'admin pour que le site ne serve pas de relais public vers AH
// (chaque appel déclenche des requêtes sortantes depuis le PC serveur).
app.use(['/api/ah-scan','/api/ah-fetch','/api/ah-championships','/api/ah-championship-sessions','/api/ah-championship-session-json'],async(req,res,next)=>{
  const verdict=await verifyAdminDetail(req);
  if(verdict==='ok')return next();
  res.set('Cache-Control','no-store');
  return res.status(verdict==='denied'?401:503).json({error:verdict==='denied'?'Connexion administrateur requise.':'Vérification administrateur indisponible.'});
});
app.get('/api/ah-scan', async(req,res)=>{
  try{
    let all=[];
    for(const srv of AH_SERVERS){
      try{
        const items=(await ahListResults(srv)).map(x=>({server:srv,...x}));
        all=all.concat(items);
      }catch(e){all.push({server:srv,error:e.message})}
    }
    res.json({servers:AH_SERVERS,items:all.filter(x=>!x.error),errors:all.filter(x=>x.error)});
  }catch(e){res.status(502).json({error:e.message})}
});

app.get('/api/ah-fetch', async(req,res)=>{
  const url=String(req.query.url||'');
  try{ahClient.authorize(url)}catch(_){return res.status(400).json({error:'URL non autorisée.'})}
  try{
    const r=await ahFetch(url,20000);
    res.set('Cache-Control','private, no-store');
    res.set('Content-Type','application/json');
    res.status(r.status).send(r.body);
  }catch(e){res.status(502).json({error:e.message})}
});

async function ahListChampionships(serverUrl){
  const r=await ahFetch(serverUrl.replace(/\/+$/,'')+'/championships');
  if(r.status!==200)throw new Error('HTTP '+r.status+' /championships');
  const html=r.body.toString('utf8');
  const re=/href="(\/championship\/[0-9a-f-]+)(?:\/export)?"/g;
  const uuids=new Set();let m;
  while((m=re.exec(html))!==null){
    const path=m[1];
    if(/export/.test(m[0]))continue;
    const uuid=path.split('/').pop();
    if(/^[0-9a-f-]{36}$/.test(uuid))uuids.add(uuid);
  }
  return [...uuids];
}

const AH_CHAMP_CACHE=new Map();
async function ahFetchChampionship(serverUrl,uuid,opts){
  const key=serverUrl.replace(/\/+$/,'')+'|'+uuid;
  const cached=AH_CHAMP_CACHE.get(key);
  if(!(opts&&opts.refresh)&&cached&&Date.now()-cached.ts<30000)return cached.data;
  const r=await ahFetch(serverUrl.replace(/\/+$/,'')+'/championship/'+uuid+'/export');
  if(r.status!==200)throw new Error('HTTP '+r.status);
  const data=JSON.parse(r.body.toString('utf8'));
  AH_CHAMP_CACHE.set(key,{ts:Date.now(),data});
  return data;
}

// Liste tous les championnats sur les serveurs, avec méta + barème + sessions connues
app.get('/api/ah-championships', async(req,res)=>{
  const selected=String(req.query.server||'').replace(/\/+$/,'');
  if(selected){try{ahClient.authorize(selected,true)}catch(_){return res.status(400).json({error:'Serveur non autorisé.'})}}
  const requestedServers=selected?[selected]:AH_SERVERS;
  try{
    const out=[];
    for(const srv of requestedServers){
      try{
        const uuids=await ahListChampionships(srv);
        for(const uuid of uuids){
          try{
            const j=await ahFetchChampionship(srv,uuid,{refresh:req.query.refresh==='1'});
            const name=(j.Name||'').trim();
            const lname=name.toLowerCase();
            // Filtres: test/duplicate/practice servers
            if(/\btest\b|ser.?test|duplicate/i.test(name))continue;
            const pts=((j.Classes||[])[0]||{}).Points||{};
            const scale=(pts.Places||[]).map(x=>+x||0).filter(x=>x>0);
            const events=(j.Events||{});
            // AH stores sessions in an object keyed by type? Actually dict of event ID -> event, events contain .Sessions object
            let eventList=[];
            if(typeof events==='object'){
              for(const k in events){const ev=events[k];if(ev&&ev.ID)eventList.push(ev)}
            }
            // Lister résultats /results/download correspondant aux dates des events (on ne télécharge pas ici, on calcule juste le nombre)
            let qual=0, race=0;
            function countSession(s){
              const nm=((s&&s.Results&&s.Results.Type)||(s&&s.SessionConfig&&s.SessionConfig.name)||'').toUpperCase();
              if(/PRACTICE/i.test(nm))return;
              if(/QUALIF|QUALIFY/i.test(nm)){qual++;return;}
              race++;
            }
            eventList.forEach(ev=>{
              const sess=ev.Sessions||{};
              if(typeof sess==='object'){
                if(sess.QUALIFY)qual++;
                ['RACE','RACEx2','RACE2','RACE_2','RACE3','RACE_3'].forEach(k=>{if(sess[k])race++});
              }
              // Parcourir aussi RaceWeekend.Sessions (format ACSR open)
              const rw=ev.RaceWeekend;
              if(rw&&Array.isArray(rw.Sessions)){
                rw.Sessions.forEach(s=>countSession(s));
              }
            });
            out.push({
              server:srv,uuid,name,inactive:!!j.IsInactive,
              progress:j.Stats?.Progress||0,
              numEvents:j.Stats?.NumEvents||0,
              numEntrants:j.Stats?.NumEntrants||0,
              kind:/open/i.test(name)?'open':'championship',
              pointsScale:scale,
              polePoints: +pts.PolePosition||0,
              bestLapPoints: +pts.BestLap||0,
              mostLapsLedPoints: +pts.MostLapsLed||0,
              secondRaceMultiplier: +pts.SecondRaceMultiplier||1,
              minDistancePct: +pts.RequiredRaceTimePercentage||0,
              ignoreWorst: +j.IgnoreXWorstEvents||0,
              qualSessions:qual, raceSessions:race,
              created:j.Created, updated:j.Updated,
              // Suggested slug
              slug:suggestSlug(name,j.Created)
            });
          }catch(e){out.push({server:srv,error:'Un championnat n’a pas pu être chargé.'})}
        }
      }catch(e){out.push({server:srv,error:e.message})}
    }
    res.json({servers:requestedServers,items:out.filter(x=>!x.error),errors:out.filter(x=>x.error)});
  }catch(e){res.status(502).json({error:e.message})}
});

function suggestSlug(name,created){
  const y=(created||'').slice(0,4);
  const base=name.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')
    .replace(/-gdup?-?/g,'-')
    .replace(/^open-?/,'')
    .replace(/^international-series-/,'')
    .replace(/^championnat-/,'')
    .slice(0,50);
  return (base+'-'+y).replace(/-+/g,'-').replace(/^-+|-+$/g,'');
}

// Liste des JSON de résultats appartenant spécifiquement à un championnat (filtre par fenêtre de dates des Events + type)
// Liste les sessions d'un championnat en lisant directement l'export /championship/<uuid>/export.
// L'export AH contient les résultats complets (Cars/Result/Laps/Events) pour TOUTES les sessions
// passées, y compris les championnats archivés dont les JSON /results/download ont été purgés.
app.get('/api/ah-championship-sessions', async(req,res)=>{
  const server=String(req.query.server||'').replace(/\/+$/,'');
  const uuid=String(req.query.uuid||'');
  try{ahClient.authorize(server,true)}catch(_){return res.status(400).json({error:'Serveur non autorisé.'})}
  if(!/^[0-9a-f-]{36}$/i.test(uuid))return res.status(400).json({error:'UUID invalide.'});
  try{
    const champ=await ahFetchChampionship(server,uuid,{refresh:req.query.refresh==='1'});
    const items=[];
    const diagnostics={ignored:[],missing:[]};
    const events=champ.Events||[];
    const evList=Array.isArray(events)?events:Object.values(events);
    // Type → sessionType
    function toSessionType(rawType,sess){
      const name=((sess&&sess.SessionConfig&&sess.SessionConfig.name)||rawType||'').toUpperCase();
      if(/QUALIF|QUALIFY|Q$/i.test(name))return 'QUALIFY';
      if(/PRACTICE/i.test(name))return 'PRACTICE';
      return 'RACE';
    }
    function rawLabel(sess,fallback){
      const n=(sess&&sess.SessionConfig&&sess.SessionConfig.name)||fallback||'';
      return n;
    }
    function safeIso(d){
      if(!d)return null;
      const t=new Date(d);
      return isFinite(t)?t.toISOString():null;
    }
    function pushSession(ev,evId,sess,rawType){
      if(!sess)return;
      const rObj=sess.Results||{};
      const hasFull=Array.isArray(rObj.Result) && rObj.Result.length>0;
      const date=(rObj.Date)||sess.StartedTime||sess.CompletedTime||ev.StartedTime||null;
      const track=rObj.TrackName||(ev.RaceSetup&&ev.RaceSetup.Track)||null;
      const sessionType=toSessionType(rawType,sess);
      const iso=safeIso(date);
      if(!iso && !hasFull){return;} // pas de date et pas de résultats → rien à matcher
      const item={
        source: hasFull?'export':'url',
        eventId:evId,eventName:ev.Name||champ.Name||'',
        rawType,
        sessionType,
        rawLabel:rawLabel(sess,rawType),
        date:iso,
        track,
        server,url:null,filename:null
      };
      if(sessionType==='PRACTICE'){diagnostics.ignored.push({reason:'practice',item});return;}
      items.push(item);
    }
    evList.forEach(ev=>{
      const evId=ev.ID||'';
      // 1) Sessions au format simple : ev.Sessions.{QUALIFY,RACE,RACEx2,RACE2,RACE_2,RACE3}
      const sess=ev.Sessions||{};
      ['QUALIFY','RACE','RACEx2','RACE2','RACE_2','RACE3','RACE_3'].forEach(rt=>{
        pushSession(ev,evId,sess[rt],rt);
      });
      // 2) Sessions au format RaceWeekend (week-end ACSR : ev.RaceWeekend.Sessions[i])
      const rw=ev.RaceWeekend;
      if(rw&&Array.isArray(rw.Sessions)){
        rw.Sessions.forEach((s,i)=>{
          // Utiliser un rawType spécial "RW:<i>" pour pointer directement dans RaceWeekend.Sessions[i]
          const rawType='RW:'+i;
          // Déterminer le nom d'affichage (SessionConfig.name ou Results.Type)
          const lbl=(s.Results&&s.Results.Type)||(s.SessionConfig&&s.SessionConfig.name)||('Session '+(i+1));
          // Stocker aussi le nom pour affichage
          const fakeSess={...s,__rwIndex:i,SessionConfig:{name:lbl}};
          const rObj=s.Results||{};
          const hasFull=Array.isArray(rObj.Result) && rObj.Result.length>0;
          const date=(rObj.Date)||s.StartedTime||s.CompletedTime||ev.StartedTime||null;
          const track=rObj.TrackName||(ev.RaceSetup&&ev.RaceSetup.Track)||null;
          const sessionType=(/QUALIF|QUALIFY/i.test(lbl))?'QUALIFY':(/PRACTICE/i.test(lbl)?'PRACTICE':'RACE');
          if(sessionType==='PRACTICE'){diagnostics.ignored.push({reason:'practice (rw)',rawType});return;}
          const iso=safeIso(date);
          if(!iso && !hasFull){return;}
          items.push({
            source: hasFull?'export':'url',
            eventId:evId, eventName:ev.Name||champ.Name||'',
            rawType, sessionType,
            rawLabel:lbl,
            rwIndex:i,
            date:iso,
            track,server,url:null,filename:null
          });
        });
      }
    });
    const final=require('./tools/lib/ah-session-safety').retainVerifiedSessions(items,diagnostics);
    res.json({server,uuid,championship:champ.Name,events:evList.length,items:final,diagnostics});
  }catch(e){res.status(502).json({error:e.message})}
});

// Récupère les résultats d'une session directement depuis l'export AH (même format que /results/download/*.json)
app.get('/api/ah-championship-session-json', async(req,res)=>{
  const server=String(req.query.server||'').replace(/\/+$/,'');
  const uuid=String(req.query.uuid||'');
  const eventId=String(req.query.eventId||'');
  const rawType=String(req.query.rawType||'');
  try{ahClient.authorize(server,true)}catch(_){return res.status(400).json({error:'Serveur non autorisé.'})}
  if(!/^[0-9a-f-]{36}$/i.test(uuid))return res.status(400).json({error:'UUID invalide.'});
  if(!/^[0-9a-zA-Z_-]+$/.test(eventId))return res.status(400).json({error:'eventId invalide.'});
  // Accepter QUALIFY/RACE/RACEx2/RACE2/RACE_2/RACE3/RW:<index>
  if(!/^(QUALIFY|RACE|RACEx2|RACE2|RACE_2|RACE3|RACE_3|RW:\d+)$/.test(rawType))return res.status(400).json({error:'rawType invalide.'});
  try{
    const champ=await ahFetchChampionship(server,uuid,{refresh:req.query.refresh==='1'});
    const evObj=champ.Events&&(champ.Events[eventId]||(Array.isArray(champ.Events)?champ.Events.find(e=>e&&e.ID===eventId):Object.values(champ.Events).find(e=>e&&e.ID===eventId)));
    if(!evObj)return res.status(404).json({error:'Event introuvable.'});
    let s=null;
    if(rawType.startsWith('RW:')){
      const idx=parseInt(rawType.slice(3),10);
      const rw=evObj.RaceWeekend;
      if(rw&&Array.isArray(rw.Sessions)&&rw.Sessions[idx])s=rw.Sessions[idx];
    }else{
      s=evObj.Sessions&&evObj.Sessions[rawType];
    }
    if(!s)return res.status(404).json({error:'Session introuvable (ni simple, ni RaceWeekend).'});
    const rObj=s.Results;
    if(!rObj||!Array.isArray(rObj.Result))return res.status(404).json({error:'Session sans résultats dans l\'export.'});
    res.set('Cache-Control','no-store');
    res.set('Content-Type','application/json');
    res.send(JSON.stringify(rObj));
  }catch(e){res.status(502).json({error:e.message})}
});

// Endpoint de réinitialisation TOTALE (doit être déclaré AVANT le générique /api/*) :
// 1) sauvegarde un championnat VIDE mais valide (avec une clé _reset pour satisfaire isNonEmptyObject) ;
// 2) efface aussi l'ancienne table drivers/penalties via PUT /api/results ;
// 3) renvoie le résultat agrégé au frontend.
// ---------- GLOBAL EXCLUSIONS (partagées entre tous les admins/navigateurs) ----------
// Les exclusions du Classement GLOBAL sont stockées dans un fichier JSON sur le serveur
// (pas uniquement dans localStorage du navigateur de l'admin).
const GLOBAL_EXC_PATH = process.env.GLOBAL_EXCLUSIONS_FILE ? path.resolve(process.env.GLOBAL_EXCLUSIONS_FILE) : path.join(ROOT, 'data', 'global-exclusions.json');
function readGlobalExc(){
  try{
    const j=JSON.parse(fs.readFileSync(GLOBAL_EXC_PATH,'utf8'));
    const ids=Object.create(null);
    if(Array.isArray(j)){for(const id of j)if(typeof id==='string'&&id.length<=120)ids[id]=true;return ids;}
    if(!j||!j.ids||typeof j.ids!=='object'||Array.isArray(j.ids))throw Error('invalid-exclusions');
    for(const [id,hidden] of Object.entries(j.ids))if(id.length<=120&&hidden===true)ids[id]=true;
    return ids;
  }catch(e){if(e.code==='ENOENT')return {};throw e;}
}
function writeGlobalExc(ids){
  const payload={ids,updated_at:new Date().toISOString(),updated_by:process.env.ADMIN_USERNAME||'admin'};
  fs.mkdirSync(path.dirname(GLOBAL_EXC_PATH),{recursive:true});
  const tmp=GLOBAL_EXC_PATH+'.'+require('crypto').randomUUID()+'.tmp';
  try{
    if(fs.existsSync(GLOBAL_EXC_PATH))fs.copyFileSync(GLOBAL_EXC_PATH,GLOBAL_EXC_PATH+'.bak');
    fs.writeFileSync(tmp,JSON.stringify(payload,null,2),'utf8');
    fs.renameSync(tmp,GLOBAL_EXC_PATH);
  }finally{try{fs.unlinkSync(tmp)}catch(e){if(e.code!=='ENOENT')console.error('exclusions: nettoyage temporaire impossible');}}
}
app.get('/api/global-exclusions',(_req,res)=>{
  try{res.json({ids:readGlobalExc(),source:'local'});}
  catch(e){res.set('Retry-After','30');res.status(503).json({error:'Exclusions temporairement illisibles. Aucune modification effectuée.',code:'exclusions-unavailable'});}
});
// ---------- ANNUAIRE PILOTES (nationalités, commun à tous les événements) ----------
// Même principe que les exclusions : un fichier JSON sur le serveur, partagé entre tous les
// administrateurs et navigateurs. Les résultats Assetto Corsa / AssettoHosting ne contiennent
// aucune nationalité : chaque entrée vient d'une saisie administrateur (code pays ISO 3166-1
// alpha-2, doit avoir un drapeau local assets/flags/<code>.svg).
const GLOBAL_DRIVERS_PATH = process.env.GLOBAL_DRIVERS_FILE ? path.resolve(process.env.GLOBAL_DRIVERS_FILE) : path.join(ROOT, 'data', 'global-drivers.json');
const COUNTRY_CODE_RE = /^[A-Z]{2}$/;
function hasLocalFlag(code){
  try { return COUNTRY_CODE_RE.test(code) && fs.existsSync(path.join(ROOT, 'assets', 'flags', code.toLowerCase() + '.svg')); }
  catch (_) { return false; }
}
// Entrée valide : { id: { name?, nationality } } — toute entrée invalide est ignorée (jamais renvoyée).
function cleanGlobalDrivers(input){
  const out = Object.create(null);
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [id, entry] of Object.entries(input)) {
    if (typeof id !== 'string' || !id || id.length > 120) continue;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const code = String(entry.nationality || '').trim().toUpperCase();
    if (!hasLocalFlag(code)) continue;
    const clean = { nationality: code };
    if (typeof entry.name === 'string' && entry.name.trim()) clean.name = entry.name.trim().slice(0, 120);
    if (typeof entry.updated_at === 'string' && entry.updated_at.length <= 40) clean.updated_at = entry.updated_at;
    out[id] = clean;
  }
  return out;
}
function readGlobalDrivers(){
  const j = JSON.parse(fs.readFileSync(GLOBAL_DRIVERS_PATH,'utf8'));
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw Error('invalid-drivers');
  const drivers = cleanGlobalDrivers(j.drivers);
  return { drivers, updated_at: typeof j.updated_at === 'string' ? j.updated_at : null };
}
function writeGlobalDrivers(drivers){
  const now = new Date().toISOString();
  for (const entry of Object.values(drivers)) entry.updated_at = now;
  const payload = { drivers, updated_at: now, updated_by: process.env.ADMIN_USERNAME || 'admin' };
  fs.mkdirSync(path.dirname(GLOBAL_DRIVERS_PATH), { recursive: true });
  const tmp = GLOBAL_DRIVERS_PATH + '.' + require('crypto').randomUUID() + '.tmp';
  try {
    if (fs.existsSync(GLOBAL_DRIVERS_PATH)) fs.copyFileSync(GLOBAL_DRIVERS_PATH, GLOBAL_DRIVERS_PATH + '.bak');
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, GLOBAL_DRIVERS_PATH);
  } finally { try { fs.unlinkSync(tmp) } catch (e) { if (e.code !== 'ENOENT') console.error('annuaire pilotes: nettoyage temporaire impossible'); } }
  return payload;
}
app.get('/api/global-drivers',(_req,res)=>{
  try{ const j = readGlobalDrivers(); res.json({ drivers: j.drivers, updated_at: j.updated_at, source: 'local' }); }
  catch(e){ if(e.code==='ENOENT')return res.json({ drivers: {}, updated_at: null, source: 'local' }); res.set('Retry-After','30');res.status(503).json({ error: 'Annuaire des pilotes temporairement illisible. Aucune modification effectuée.', code: 'drivers-unavailable' }); }
});
// ---------- MISE EN PAGE (vignettes fiches PNG + grille Pilotes), réglages partagés ----------
// Petits réglages numériques validés (bornes ci-dessous), lus par tous les visiteurs et
// modifiés par les administrateurs depuis « Administration → Outils du paddock → Mise en page ».
const LAYOUT_SETTINGS_PATH = process.env.LAYOUT_SETTINGS_FILE ? path.resolve(process.env.LAYOUT_SETTINGS_FILE) : path.join(ROOT, 'data', 'layout-settings.json');
const LAYOUT_RULES = {
  png: {
    podiumThumbW: { min: 80, max: 200, def: 150, label: 'largeur de la vignette du podium' },
    podiumThumbH: { min: 40, max: 90,  def: 80,  label: 'hauteur de la vignette du podium' },
    tableThumbW:  { min: 60, max: 160, def: 100, label: 'largeur des miniatures du tableau' }
  },
  pilots: {
    columns: { min: 2, max: 8, def: 5,   label: 'nombre de vignettes par ligne' },
    ratio:   { min: 1.4, max: 3.4, def: 2.4, step: 0.1, label: 'format de la vignette (largeur ÷ hauteur)' },
    padding: { min: 0, max: 40, def: 14,  label: 'marge autour de la voiture (px)' }
  },
  // Vignettes du site hors grille Pilotes : fiche pilote, colonne Voiture des classements, livrée de « Pilotes engagés ».
  site: {
    sheetCarW:      { min: 200, max: 900, def: 500, label: 'largeur maximale de la voiture dans la fiche pilote (px)' },
    rankingThumbW:  { min: 60,  max: 500, def: 140, label: 'largeur de la miniature Voiture des classements (px)' },
    entrantsThumbW: { min: 64,  max: 240, def: 128, label: 'largeur de la livrée dans Pilotes engagés (px)' }
  }
};
function layoutDefaults(){
  const out = {};
  for (const group of Object.keys(LAYOUT_RULES)) out[group] = {};
  for (const [group, rules] of Object.entries(LAYOUT_RULES)) for (const [key, rule] of Object.entries(rules)) out[group][key] = rule.def;
  return out;
}
// Valeurs absentes = défaut ; hors bornes ou non numériques = refusées (400 à l'écriture, défaut à la lecture).
function cleanLayoutSettings(input, strict){
  const out = layoutDefaults(), errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) { if (strict) errors.push('Corps invalide : objet { png: {…}, pilots: {…}, site: {…} } attendu.'); return { settings: out, errors }; }
  for (const [group, rules] of Object.entries(LAYOUT_RULES)) {
    const given = input[group];
    if (given === undefined || given === null) continue;
    if (typeof given !== 'object' || Array.isArray(given)) { errors.push(`${group} doit être un objet.`); continue; }
    for (const [key, rule] of Object.entries(rules)) {
      if (given[key] === undefined || given[key] === null || given[key] === '') continue;
      const n = Number(given[key]);
      if (!Number.isFinite(n)) { errors.push(`${group}.${key} (${rule.label}) doit être un nombre.`); continue; }
      if (n < rule.min || n > rule.max) { errors.push(`${group}.${key} (${rule.label}) doit être entre ${rule.min} et ${rule.max}.`); continue; }
      out[group][key] = rule.step ? Math.round(n * 10) / 10 : Math.round(n);
    }
  }
  return { settings: out, errors };
}
function readLayoutSettings(){
  try {
    const j = JSON.parse(fs.readFileSync(LAYOUT_SETTINGS_PATH, 'utf8'));
    return { settings: cleanLayoutSettings(j, false).settings, updated_at: typeof (j && j.updated_at) === 'string' ? j.updated_at : null };
  } catch (e) { if (e.code === 'ENOENT') return { settings: layoutDefaults(), updated_at: null }; throw e; }
}
app.get('/api/layout-settings', (_req, res) => {
  try { const j = readLayoutSettings(); res.set('Cache-Control', 'no-store').json({ ...j.settings, updated_at: j.updated_at, rules: LAYOUT_RULES, source: 'local' }); }
  catch (e) { res.set('Retry-After', '30'); res.status(503).json({ error: 'Réglages de mise en page temporairement illisibles. Valeurs par défaut utilisées.', code: 'layout-unavailable' }); }
});
app.put('/api/layout-settings', async (req, res) => {
  if (!(await verifyAdmin(req))) return res.status(401).json({ error: 'Connexion administrateur requise.' });
  const { settings, errors } = cleanLayoutSettings(req.body, true);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 'invalid-layout' });
  const payload = { ...settings, updated_at: new Date().toISOString(), updated_by: process.env.ADMIN_USERNAME || 'admin' };
  try {
    fs.mkdirSync(path.dirname(LAYOUT_SETTINGS_PATH), { recursive: true });
    const tmp = LAYOUT_SETTINGS_PATH + '.' + require('crypto').randomUUID() + '.tmp';
    try { fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8'); fs.renameSync(tmp, LAYOUT_SETTINGS_PATH); }
    finally { try { fs.unlinkSync(tmp); } catch (e) { if (e.code !== 'ENOENT') console.error('mise en page: nettoyage temporaire impossible'); } }
  } catch (e) { console.error('layout settings save failed:', e.message); return res.status(503).json({ error: 'Sauvegarde des réglages impossible. Réessaie ; ne ferme pas la page.', code: 'save-failed' }); }
  res.set('Cache-Control', 'no-store').json({ ok: true, ...settings, updated_at: payload.updated_at, source: 'local' });
});
// --- Événements & authentification, servis par CE service -------------------
// L'API des événements vivait dans un service séparé (gdsp-render-backend).
// Elle est reprise ici : même base PostgreSQL, mêmes tables, même contrat JSON.
// Ce qui change : plus de proxy, plus de CORS, et un seul système de jetons.
const eventsApi = require('./tools/events/api');
let eventsStorePromise = null;
function getEventsStore(){
  if(!eventsStorePromise){
    eventsStorePromise = eventsApi.openEventStore().catch(err=>{
      // Sans base, on répond 503 sur les routes d'événements ; le proxy peut
      // encore prendre le relais si EVENTS_SOURCE=backend.
      console.error('événements: base indisponible —', err.message);
      eventsStorePromise = null;
      throw err;
    });
  }
  return eventsStorePromise;
}
// 'local' (défaut) = ce service. 'backend' = ancien service, le temps de la bascule.
function eventsSource(env){return String((env||process.env).EVENTS_SOURCE||'local').toLowerCase()==='backend'?'backend':'local'}
function checkAdminAuth(req){
  // Jeton = JWT HS256 signé par /api/admin/login (8 h). On ne compare plus le
  // mot de passe en clair : un jeton du backend restait incomparable avec le
  // mot de passe local, ce qui déconnectait un admin pourtant valide.
  const check=eventsApi.verifyAdminToken(req.headers.authorization);
  return check.ok;
}
// Connexion administrateur : locale, avec jeton JWT. L'ancien service backend
// n'est plus interrogé pour ça — c'était la source d'un jeton incomparable avec
// le mot de passe local (connexion réussie puis 401 partout).
//   EVENTS_SOURCE=backend → on garde l'ancien comportement en secours.
// Vérification détaillée : « refusé » et « backend injoignable » ne sont pas la
// même chose. Confondre les deux fait afficher « reconnecte-toi » à un admin
// dont les identifiants sont bons, simplement parce que le backend dormait.
//   'ok'          → jeton accepté (mot de passe local ou backend)
//   'denied'      → le backend a explicitement refusé (401/403)
//   'unavailable' → pas de réponse (réseau, timeout, 5xx)
async function verifyAdminDetail(req){
  if(checkAdminAuth(req)) return 'ok';
  // Sans jeton du tout, inutile d'interroger le backend : c'est un refus net.
  if(!/^Bearer\s+\S/.test(String(req.headers.authorization||''))) return 'denied';
  // En source locale, un jeton non signé par ce service est simplement refusé :
  // inutile de réveiller un backend qui ne sert plus les événements.
  if(eventsSource()==='local') return 'denied';
  try{
    const {status} = await new Promise((resolve,reject)=>{
      const target=new URL('/api/admin/verify', BACKEND_URL);
      const hdrs=Object.assign({}, req.headers);
      delete hdrs.host;delete hdrs.connection;delete hdrs.origin;delete hdrs.referer;delete hdrs.cookie;delete hdrs['x-gdsp-csrf'];delete hdrs['content-length'];
      const proto=target.protocol==='https:'?https:http;
      // Même tolérance que le login : sur Render free tier, le backend peut
      // mettre 20-30 s à sortir de veille. Un délai de 8 s faisait échouer une
      // session pourtant valide dès que le service était froid.
      const up=proto.request({method:'GET',hostname:target.hostname,port:target.port,path:target.pathname+target.search,headers:hdrs,timeout:60000},(upRes)=>{
        // consume body
        upRes.on('data',()=>{});
        upRes.on('end',()=>resolve({status:upRes.statusCode||0}));
      });
      up.on('timeout',()=>up.destroy(new Error('timeout')));
      up.on('error',reject);
      up.end();
    });
    if(status>=200&&status<300)return 'ok';
    if(status===401||status===403)return 'denied';
    return 'unavailable';
  }catch(e){
    return 'unavailable';
  }
}
async function verifyAdmin(req){
  return (await verifyAdminDetail(req)) === 'ok';
}
// Porte d'entrée des routes admin de la télémétrie : refuse (401) seulement si
// le jeton est réellement rejeté ; sinon 503 avec la raison, pour que la page
// puisse dire « le service démarre » plutôt que « reconnecte-toi ».
async function telemetryAdmin(req,res){
  const verdict = await verifyAdminDetail(req);
  if(verdict==='ok') return true;
  // Pas de base d'événements : le jeton n'a pas pu être signé localement, et
  // il n'y a rien à lire. Autant le dire clairement, pas « reconnecte-toi ».
  if(verdict==='denied' && !eventsApi.adminUsers().length){
    res.status(503).json({
      error:'Aucun compte administrateur configuré sur ce service (ADMIN_PASSWORD absent).',
      code:'auth-not-configured'
    });
    return false;
  }
  if(verdict==='denied'){
    res.status(401).json({error:'Connexion administrateur requise.',code:'denied'});
    return false;
  }
  res.status(503).json({
    error:'Service d\'administration en cours de démarrage ou injoignable (Render). Réessaie dans quelques instants.',
    code:'unavailable'
  });
  return false;
}
// Mise à jour Windows opt-in : uniquement session navigateur locale validée et
// protégée CSRF, sans commande ni chemin choisis par le client.
const mobileUpdateLib=require('./tools/lib/mobile-update');
const mobileUpdate=mobileUpdateLib.createMobileUpdate({
  root:ROOT,enabled:()=>process.platform==='win32'&&eventsSource()==='local'&&process.env.GDSP_MOBILE_UPDATE_ENABLED==='1'&&/^[0-9a-f]{64}$/.test(process.env.GDSP_MOBILE_UPDATE_KEY_HASH||'')
});
const mobileUpdateAttempts=new Map();
async function mobileUpdateAuth(req,res){
  if(!req.adminCookie||!(await verifyAdmin(req))){res.status(401).json({error:'Connexion administrateur sécurisée requise.'});return false;}
  res.set('Cache-Control','no-store');return true;
}
app.get('/api/admin/mobile-update',async(req,res)=>{
  if(!await mobileUpdateAuth(req,res))return;
  try{res.json(await mobileUpdate.status());}catch(_){res.status(503).json({error:'État indisponible.'});}
});
app.post('/api/admin/mobile-update/check',async(req,res)=>{
  if(!await mobileUpdateAuth(req,res))return;
  try{res.json(await mobileUpdate.check());}catch(e){res.status(e.status||503).json({error:e.status?e.message:'Vérification indisponible.'});}
});
app.post('/api/admin/mobile-update/apply',async(req,res)=>{
  if(!await mobileUpdateAuth(req,res))return;
  const body=req.body;
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==2||typeof body.target!=='string'||typeof body.key!=='string')return res.status(400).json({error:'Demande invalide.'});
  const now=Date.now();for(const [ip,entry] of mobileUpdateAttempts)if(entry.until<=now)mobileUpdateAttempts.delete(ip);
  const ip=req.ip,entry=mobileUpdateAttempts.get(ip);
  if(entry&&entry.count>=5)return res.set('Retry-After',String(Math.ceil((entry.until-now)/1000))).status(429).json({error:'Trop de tentatives. Réessaie plus tard.'});
  if(!mobileUpdateLib.verifyUpdateKey(body.key,process.env.GDSP_MOBILE_UPDATE_KEY_HASH||'')){
    if(!entry&&mobileUpdateAttempts.size>=1000)return res.status(429).json({error:'Trop de tentatives. Réessaie plus tard.'});
    if(entry)entry.count++;else mobileUpdateAttempts.set(ip,{count:1,until:now+15*60*1000});
    return res.status(403).json({error:'Clé de mise à jour incorrecte ou fonction désactivée.'});
  }
  mobileUpdateAttempts.delete(ip);
  try{res.status(202).json(await mobileUpdate.request(body.target));}catch(e){res.status(e.status||503).json({error:e.status?e.message:'Demande indisponible.'});}
});
// Projection minimale : jamais exposer l'export AH complet (mots de passe,
// options du serveur et identifiants pilotes) à travers ce nouvel aperçu.
// Aperçus publics uniquement : origine AH autorisée et chemin figé, jamais une URL arbitraire.
app.get('/api/ah-skin-preview',async(req,res)=>{
  const server=String(req.query.server||'').replace(/\/+$/,'');
  const model=req.query.model,skin=req.query.skin;
  try{ahImageClient.authorize(server,true)}catch(_){return res.status(400).end();}
  const safe=require('./tools/lib/local-circuits').safeSegment;
  if(!safe(model)||!safe(skin))return res.status(400).end();
  try{
    const url=server+'/content/cars/'+encodeURIComponent(model)+'/skins/'+encodeURIComponent(skin)+'/preview.jpg';
    const image=await ahImageClient.fetch(url,10000);
    if(image.status!==200||image.body.length<3||!image.body.subarray(0,3).equals(Buffer.from([255,216,255])))return res.status(404).end();
    res.set({'Cache-Control':'public, max-age=3600','X-Content-Type-Options':'nosniff','Content-Type':'image/jpeg'});
    return res.send(image.body);
  }catch(_){return res.status(502).end();}
});
app.get('/api/admin/ah-championship-preview',async(req,res)=>{
  const verdict=await verifyAdminDetail(req);
  if(verdict!=='ok')return res.status(verdict==='denied'?401:503).json({error:verdict==='denied'?'Connexion administrateur requise.':'Vérification administrateur indisponible.'});
  const server=String(req.query.server||'').replace(/\/+$/,'');
  const uuid=String(req.query.uuid||'');
  try{ahClient.authorize(server,true)}catch(_){return res.status(400).json({error:'Serveur non autorisé.'})}
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid))return res.status(400).json({error:'Identifiant de championnat invalide.'});
  try{
    const raw=await ahFetchChampionship(server,uuid,{refresh:true});
    res.set('Cache-Control','no-store');
    res.json(require('./tools/lib/assettohosting-preview').summarizeChampionship(raw,server,uuid));
  }catch(e){console.error('AssettoHosting : aperçu indisponible —',e.message);res.status(502).json({error:'Impossible de récupérer le championnat AssettoHosting. Réessaie.'})}
});
app.put('/api/global-exclusions', async (req,res)=>{
  if(!(await verifyAdmin(req))) return res.status(401).json({error:'Connexion administrateur requise.'});
  const body=req.body||{};
  const ids=body.ids;
  if(!ids || typeof ids!=='object'||Array.isArray(ids)) return res.status(400).json({error:'ids doit être un objet { id: true }.'});
  // Valider que toutes les clés sont des chaînes courtes et que les valeurs sont booléennes
  const clean=Object.create(null);
  for(const k of Object.keys(ids)){
    if(typeof k!=='string'||k.length>120) continue;
    if(ids[k]===true) clean[k]=true;
  }
  try{writeGlobalExc(clean)}catch(e){return res.status(503).json({error:'Sauvegarde des exclusions impossible. Réessaie ; ne ferme pas la page.',code:'save-failed'});}
  res.json({ok:true, count:Object.keys(clean).length, updated_at:new Date().toISOString(), source:'local'});
});
// Annuaire pilotes : remplacement complet de la liste (même contrat que les exclusions).
// Les entrées sans code pays valide ou sans drapeau local sont écartées et signalées.
app.put('/api/global-drivers', async (req,res)=>{
  if(!(await verifyAdmin(req))) return res.status(401).json({error:'Connexion administrateur requise.'});
  const body=req.body||{};
  const input=body.drivers;
  if(!input || typeof input!=='object'||Array.isArray(input)) return res.status(400).json({error:'drivers doit être un objet { id: { name, nationality } }.'});
  if(Object.keys(input).length>5000) return res.status(400).json({error:'Trop de pilotes (5000 max).'});
  const clean=cleanGlobalDrivers(input);
  const rejected=Object.keys(input).filter(id=>!Object.prototype.hasOwnProperty.call(clean,id));
  try{ const payload=writeGlobalDrivers(clean);res.json({ ok:true, count:Object.keys(clean).length, rejected, updated_at:payload.updated_at, source:'local' }); }
  catch(e){ return res.status(503).json({ error:'Sauvegarde de l\'annuaire pilotes impossible. Réessaie ; ne ferme pas la page.', code:'save-failed' }); }
});

// Endpoint de réinitialisation TOTALE (doit être déclaré AVANT le générique /api/*) :
// 1) sauvegarde un championnat VIDE mais valide (avec une clé _reset pour satisfaire isNonEmptyObject) ;
// 2) efface aussi l'ancienne table drivers/penalties via PUT /api/results ;
// 3) renvoie le résultat agrégé au frontend.
app.all('/api/admin/reset', async(req,res)=>{
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  if(req.method!=='POST')return res.set('Allow','POST').status(405).json({error:'Utiliser POST.'});
  const body=req.body||{};
  if(body.confirmation!=='REINIT_CHAMPIONNAT')return res.status(400).json({error:'Confirmation manquante.'});
  if(eventsSource()!=='local')return proxyRequest(req,res);
  const slug=typeof body.slug==='string'?body.slug:null;
  if(slug&&!eventsApi.validSlug(slug))return res.status(400).json({error:'Identifiant événement invalide.'});
  try{
    const store=await getEventsStore();
    if(!store)return res.status(503).json({error:'Base des événements non configurée.',code:'events-unavailable'});
    const user=eventsApi.verifyAdminToken(req.headers.authorization).user||'admin';
    await require('./tools/events/reset').resetWithBackup({store,slug,user,backup:async previous=>{
      const dir=path.join(ROOT,'backups','events');fs.mkdirSync(dir,{recursive:true});
      const name=(slug||'legacy')+'-'+Date.now()+'-'+require('crypto').randomUUID()+'.json';
      fs.writeFileSync(path.join(dir,name),JSON.stringify(previous,null,2),'utf8');
    }});
    res.json({status:'ok',source:'local',backupCreated:true});
  }catch(e){console.error('reset local:',e.message);if(e.status===404)return res.status(404).json({error:'Événement introuvable.'});res.status(503).json({error:'Réinitialisation non confirmée. Vérifier les données avant de réessayer.',code:'reset-failed'});}
});
// --- IMPORT DE CIRCUIT DEPUIS UN DOSSIER DRIVE PARTAGÉ PAR LIEN ---
// Protégé par le mot de passe admin (même Bearer que le reste de l'admin).
// Le dossier doit être partagé « tout le monde disposant du lien » : aucune
// clé API Google n'est nécessaire.
let driveImportModule = null;
function driveImport() {
  if (!driveImportModule) driveImportModule = require('./tools/lib/drive-circuits');
  return driveImportModule;
}
app.post('/api/admin/circuits/import', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!(await verifyAdmin(req))) return res.status(401).json({ error: 'Connexion administrateur requise.' });
  const { driveUrl, name, round } = req.body || {};
  if (!driveUrl || typeof driveUrl !== 'string') {
    return res.status(400).json({ error: "Indiquez l'URL ou l'identifiant du dossier Google Drive." });
  }
  try {
    const mod = driveImport();
    const result = await mod.importFromDrive(driveUrl, {
      name: typeof name === 'string' ? name.trim() : undefined,
      round: Number.isFinite(Number(round)) ? Number(round) : undefined
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    const status = error.status === 400 || error.status === 403 || error.status === 422 ? error.status : 502;
    res.status(status).json({ error: error.message || 'Import du circuit impossible.' });
  }
});

// --- LIVE TIMING (serveur AC dédié) ---
// Deux modes, la page /live-timing est la même :
//  • local : le serveur AC tourne sur la même machine que le site, on lit son
//    interface de plugin en UDP (ACSP v4) — voir tools/live-timing/collector.js ;
//  • push  : le serveur AC tourne sur un PC distant, tools/live-timing/agent.js
//    pousse un instantané par seconde vers POST /api/live/push (simple HTTP,
//    aucun port entrant à ouvrir sur le PC).
// Doc : tools/live-timing/README.md. Réglage : LIVE_PUSH_TOKEN.
let liveTiming = null;
let liveTimingSecond = null;
let livePush = null;
let liveHttpSources = null;
const liveClients = new Set();
// Sources HTTP distantes : serveurs AC publics qu'on ne possède pas, lus via
// leur port HTTP (/INFO + /ENTRY). Une URL, un « ip:port » ou un lien acstuff
// séparés par des virgules. Ex. LIVE_HTTP_SOURCES=http://82.66.165.242:16835
function normalizeLiveSource(raw){
  let v=String(raw||'').trim();
  if(!v)return null;
  const acstuff=/[?&]ip=([^&]+)(?:[^#]*?[?&]httpPort=(\d+))?/i.exec(v);
  if(acstuff){
    const ip=decodeURIComponent(acstuff[1]);
    const port=acstuff[2];
    v=`http://${ip}${port?':'+port:''}`;
  }
  // Autre schéma (ftp:, ws:…) : ce n'est pas un serveur AC. Sinon « ftp://x »
  // devenait « http://ftp » et passait pour une adresse valide.
  if(/^[a-z][a-z0-9+.-]*:\/\//i.test(v)&&!/^https?:\/\//i.test(v))return null;
  if(!/^https?:\/\//i.test(v))v='http://'+v;
  try{
    const u=new URL(v);
    if(!/^https?:$/.test(u.protocol))return null;
    return u.origin.replace(/\/+$/,'');
  }catch(e){return null;}
}
// Capture enregistrée d'un serveur que le site ne peut pas joindre directement
// (filtrage d'IP côté serveur AC). Rejouée à l'identique, signalée comme telle.
function liveMirrorFile(){
  const p=require('path');
  const f=String(process.env.LIVE_MIRROR_FILE||'').trim();
  // « off » désactive explicitement la capture (utile pour n'afficher que du direct).
  if(/^(off|0|none|false)$/i.test(f))return null;
  if(f)return p.resolve(f);
  // Par défaut : la capture livrée dans le dépôt, si elle existe. Cela permet
  // au site publié d'afficher un serveur sans aucune variable d'environnement.
  const def=p.join(__dirname,'data','live-mirror.json');
  try{require('fs').accessSync(def);return def}catch(e){return null}
}
let liveMirrorSource=null,liveMirrorMtime=0;
function getLiveMirror(){
  const file=liveMirrorFile();
  if(!file)return null;
  try{
    const mtime=require('fs').statSync(file).mtimeMs;
    if(!liveMirrorSource||mtime!==liveMirrorMtime){
      const {MirrorHttpSource}=require('./tools/live-timing/http-source');
      liveMirrorSource=new MirrorHttpSource({file,label:'Capture'});
      liveMirrorMtime=mtime;
      console.log('live-timing: capture chargée —',file);
    }
  }catch(e){
    if(!liveMirrorSource){
      console.error('live-timing: capture illisible —',e.message);
      return null;
    }
  }
  return liveMirrorSource;
}
function liveMirrorConfig(){
  const m=getLiveMirror();
  if(!m)return {enabled:false};
  return {enabled:true,sourceUrl:m.url||null,capturedAt:m.capturedAt?new Date(m.capturedAt).toISOString():null};
}
function liveSourceUrls(){
  return String(process.env.LIVE_HTTP_SOURCES||'')
    .split(',')
    .map(normalizeLiveSource)
    .filter(Boolean)
    .slice(0,5);
}
function getLiveHttpSources(){
  if(!liveHttpSources){
    const {RemoteHttpSource}=require('./tools/live-timing/http-source');
    liveHttpSources=liveSourceUrls().map((url,i)=>new RemoteHttpSource({url,intervalMs:Number(process.env.LIVE_HTTP_INTERVAL_MS||3000),label:'Serveur '+(i+1)}));
    for(const src of liveHttpSources){
      try{src.start()}catch(e){console.error('live-timing: source distante',src.url,'—',e.message)}
    }
  }
  return liveHttpSources;
}
if(liveTimingEnabled()&&liveSourceUrls().length){
  try{getLiveHttpSources()}catch(e){console.error('live-timing: sources HTTP indisponibles —',e.message)}
}
function liveTimingEnabled(){
  return String(process.env.LIVE_TIMING_ENABLED||'1') !== '0';
}
function livePushToken(){return String(process.env.LIVE_PUSH_TOKEN||'').trim()}
function getLivePush(){
  if(!livePush){
    const {PushHub}=require('./tools/live-timing/push-hub');
    livePush=new PushHub();
  }
  return livePush;
}
function getLiveTiming(){
  if(!liveTiming){
    const {LiveTimingCollector}=require('./tools/live-timing/collector');
    liveTiming=new LiveTimingCollector();
    liveTiming.on('event',entry=>broadcastLive('log',entry,'local1'));
    liveTiming.on('beforeSessionChange',snap=>recordLiveHistory(snap,'local1'));
    liveTiming.on('packet',packet=>{if(['lap_completed','new_session','session_info','new_connection','car_info','closed_connection'].includes(packet.typeName))recordLiveHistory(liveTiming.snapshot(),'local1',packet.typeName==='lap_completed'||packet.typeName==='closed_connection')});
    liveTiming.start();
  }
  return liveTiming;
}
function secondLiveConfig(){
  const listen=Number(process.env.AC_SECOND_LISTEN_PORT), plugin=Number(process.env.AC_SECOND_PLUGIN_PORT);
  if(!Number.isInteger(listen)||!Number.isInteger(plugin)||listen<1||listen>65535||plugin<1||plugin>65535||listen===plugin)return null;
  const used=[Number(process.env.AC_LISTEN_PORT||12000),Number(process.env.AC_PLUGIN_PORT||12001)];
  if(used.includes(listen)||used.includes(plugin))return null;
  return {listenPort:listen,pluginPort:plugin,host:'127.0.0.1',label:process.env.AC_SECOND_LABEL||'Serveur CM 2',httpUrl:process.env.AC_SECOND_HTTP_URL||''};
}
function getSecondLiveTiming(){
  const cfg=secondLiveConfig();if(!cfg)return null;
  if(!liveTimingSecond){
    const {LiveTimingCollector}=require('./tools/live-timing/collector');
    liveTimingSecond=new LiveTimingCollector(cfg);
    liveTimingSecond.on('event',entry=>broadcastLive('log',entry,'local2'));
    liveTimingSecond.on('beforeSessionChange',snap=>recordLiveHistory(snap,'local2'));
    liveTimingSecond.on('packet',packet=>{if(['lap_completed','new_session','session_info','new_connection','car_info','closed_connection'].includes(packet.typeName))recordLiveHistory(liveTimingSecond.snapshot(),'local2',packet.typeName==='lap_completed'||packet.typeName==='closed_connection')});
  }
  return liveTimingSecond;
}
function broadcastLive(event,payload,source){
  const frame='event: '+event+'\ndata: '+JSON.stringify(payload)+'\n\n';
  for(const client of liveClients){
    // Le flux d'une source ne reçoit jamais les messages d'une autre.
    const defaultIsLocal=!getLivePush().current()&&!getLiveMirror()&&!liveSourceUrls().length;
    if(source==='local1' ? !(client.source==='local1'||(client.source===''&&defaultIsLocal)) :
       source==='local2' ? client.source!=='local2' : client.source!=='')continue;
    try{client.res.write(frame);if(typeof client.res.flush==='function')client.res.flush()}catch(e){/* client parti */}
  }
}
// Historique persistant : chaque séance vue (agent push, UDP, source HTTP)
// est conservée en base — le direct ne survit pas à un redémarrage, l'historique
// oui. Le miroir (capture rejouée) n'est jamais enregistré.
let liveHistoryPromise=null;
const liveRecorders=new Map();
let liveHistoryQueue=Promise.resolve();
function queueLiveHistory(job){
  const next=liveHistoryQueue.then(job);
  liveHistoryQueue=next.catch(e=>console.error('live-history:',e.message));
  return next;
}
async function getLiveHistory(){
  if(!liveHistoryPromise)liveHistoryPromise=require('./tools/live-timing/history').openLiveHistory().catch(e=>{console.error('live-history: indisponible —',e.message);return null;});
  return liveHistoryPromise;
}
async function getLiveRecorder(source){
  if(!liveRecorders.has(source)){
    const store=await getLiveHistory();
    if(!store)return null;
    const {LiveHistoryRecorder}=require('./tools/live-timing/history');
    if(!liveRecorders.has(source))liveRecorders.set(source,new LiveHistoryRecorder(store,{writeIntervalMs:10000,source}));
  }
  return liveRecorders.get(source);
}
function recordLiveHistory(snap,source='auto',force=false){
  // Les données locales en repli HTTP peuvent contenir une ancienne photo ACSP.
  if((source==='local1'||source==='local2')&&snap?.status?.mode!=='acsp')return;
  // Une copie fige la photo avant que le collecteur ne réinitialise sa session.
  const frozen=JSON.parse(JSON.stringify(snap));
  queueLiveHistory(async()=>{const recorder=await getLiveRecorder(source);if(recorder)await recorder.record(frozen,Date.now(),force);}).catch(()=>{});
}
if(liveTimingEnabled()){
  setInterval(()=>{
    try{
      recordLiveHistory(liveSnapshot('local1'),'local1');
      if(secondLiveConfig())recordLiveHistory(liveSnapshot('local2'),'local2');
      if(getLivePush().current()||getLiveMirror()||liveSourceUrls().length)recordLiveHistory(liveSnapshot(),'auto');
    }catch(e){console.error('live-history:',e.message)}
  },10000).unref();
}
// Priorité : source HTTP demandée > agent qui pousse > écoute UDP locale.
function resolveLiveSource(param){
  const list=getLiveHttpSources();
  if(!list.length)return null;
  const raw=param==null?'' : String(param);
  if(!raw)return list[0];
  if(/^\d+$/.test(raw)){
    const i=Number(raw);
    return list[i]||null;
  }
  const wanted=normalizeLiveSource(raw);
  return list.find(src=>src.url===wanted)||null;
}
// Priorité : source explicitement demandée (?source=) > agent qui pousse >
// source HTTP configurée > écoute UDP locale. L'agent a la priorité sur les
// sources HTTP : c'est lui qui voit le serveur quand l'hébergeur est filtré.
function liveSnapshot(sourceIndex){
  if(sourceIndex==='local1')return getLiveTiming().snapshot();
  if(sourceIndex==='local2'){const second=getSecondLiveTiming();return second?second.snapshot():{status:{status:'offline',mode:'error',error:'Deuxième serveur non configuré.'},server:{},session:{},cars:[],events:[]};}
  if(sourceIndex!=null&&sourceIndex!==''){
    const remote=resolveLiveSource(sourceIndex);
    if(remote)return remote.snapshot();
    return {status:{status:'offline',mode:'error',error:'Source inconnue.'},server:{},session:{},cars:[],events:[]};
  }
  const pushed=getLivePush().current();
  if(pushed)return pushed;
  const mirror=getLiveMirror();
  if(mirror)return mirror.snapshot();
  const list=getLiveHttpSources();
  if(list.length)return list[0].snapshot();
  try{return getLiveTiming().snapshot()}catch(e){
    return {status:{status:'offline',mode:'error',error:e.message},server:{},session:{},cars:[],events:[]};
  }
}
if(liveTimingEnabled()){
  try{getLiveTiming();getSecondLiveTiming()}catch(e){console.error('live-timing: démarrage impossible —',e.message)}
}
function safeEqual(a,b){
  const A=Buffer.from(String(a||'')),B=Buffer.from(String(b||''));
  if(!A.length||A.length!==B.length)return false;
  let diff=0;for(let i=0;i<A.length;i++)diff|=A[i]^B[i];
  return diff===0;
}
app.get('/api/live/config',(req,res)=>{
  res.set('Cache-Control','no-store');
  res.json({
    enabled:liveTimingEnabled(),
    push:{enabled:!!livePushToken(),endpoint:'/api/live/push'},
    udp:{listenPort:Number(process.env.AC_LISTEN_PORT||12000),serverPort:Number(process.env.AC_PLUGIN_PORT||12001)},
    localSources:[{id:'local1',name:process.env.AC_SERVER_LABEL||'Serveur CM 1'},...(secondLiveConfig()?[{id:'local2',name:secondLiveConfig().label}]:[])],
    httpSources:liveSourceUrls().map((url,i)=>({index:i,url,name:'Serveur '+(i+1)})),
    mirror:liveMirrorConfig()
  });
});
app.get(['/api/live/status','/api/live/state'],(req,res)=>{
  if(req.path==='/api/live/state')res.set('Deprecation','true');
  res.set('Cache-Control','no-store');
  if(!liveTimingEnabled())return res.json({enabled:false,status:{status:'offline',mode:'disabled'},server:{},session:{},cars:[]});
  res.json({enabled:true,...liveSnapshot(req.query.source)});
});
app.get('/api/live/map',async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
    const snap=liveSnapshot(req.query.source),root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
    if(snap.status?.mode!=='acsp'||!path.isAbsolute(root))return res.json({available:false,reason:'Carte disponible uniquement pour un collecteur local actif.'});
    const map=await require('./tools/live-timing/track-map').trackMap(require('./tools/lib/content-roots').trackContentRoots(),snap.server?.track,snap.server?.trackConfig);
    res.json({available:true,...map,sourceTrack:snap.server.track,sourceLayout:snap.server.trackConfig||''});
  }catch(e){res.json({available:false,reason:'Géométrie de circuit indisponible ou ambiguë.'});}
});
app.get('/api/live/snapshot',(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!liveTimingEnabled())return res.status(503).json({error:'Live timing désactivé.'});
  res.json(liveSnapshot(req.query.source));
});
// Réception des instantanés poussés par un agent (PC distant).
// Auth : en-tête X-Live-Token (ou ?token=) comparé à LIVE_PUSH_TOKEN.
app.post('/api/live/push',(req,res)=>{
  res.set('Cache-Control','no-store');
  const expected=livePushToken();
  if(!expected)return res.status(503).json({error:'Le mode push n\'est pas activé sur ce site (LIVE_PUSH_TOKEN manquant).'});
  // En-tête seulement : un jeton dans l'URL finit dans les journaux (Caddy, proxy).
  const given=String(req.get('X-Live-Token')||'').trim()||String(req.get('Authorization')||'').replace(/^Bearer\s+/i,'').trim();
  if(!safeEqual(given,expected))return res.status(401).json({error:'Jeton invalide.'});
  const result=getLivePush().publish(req.body);
  if(!result.ok)return res.status(400).json({error:result.error});
  broadcastLive('snapshot',getLivePush().current());
  recordLiveHistory(getLivePush().current());
  res.json({ok:true,at:new Date(result.at).toISOString()});
});
// Historique des séances : lecture publique (comme le direct), la plus
// récente d'abord. ?id= renvoie la séance complète (classement, fil).
app.get('/api/live/sessions', async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
    const store=await getLiveHistory();
    if(!store)return res.json({sessions:[],history:false});
    if(req.query.id!=null&&req.query.id!==''){
      const row=await store.get(req.query.id);
      if(!row)return res.status(404).json({error:'séance inconnue'});
      return res.json({session:row});
    }
    res.json({sessions:await store.list(Number(req.query.limit)||50,Number(req.query.offset)||0),history:true});
  }catch(e){res.status(503).json({error:e.message})}
});
// Nettoyage proposé puis confirmé, jamais sur la seule heure affichée.
app.get('/api/live/duplicate-archives',async(req,res)=>{
  res.set('Cache-Control','no-store');if(!(await telemetryAdmin(req,res)))return;
  try{const result=await queueLiveHistory(async()=>{const store=await getLiveHistory();if(!store)throw new Error('Historique indisponible.');return require('./tools/live-timing/history-duplicates').preview(store);});res.json(result);}
  catch(e){res.status(503).json({error:e.message});}
});
app.post('/api/live/duplicate-archives',async(req,res)=>{
  res.set('Cache-Control','no-store');if(!(await telemetryAdmin(req,res)))return;
  try{const result=await queueLiveHistory(async()=>{const store=await getLiveHistory();if(!store)throw new Error('Historique indisponible.');return require('./tools/live-timing/history-duplicates').remove(store,req.body?.groups,process.env.GDSP_AC_BACKUP_ROOT,ROOT);});res.json(result);}
  catch(e){res.status(400).json({error:e.message});}
});
// Nettoyage explicite des seules séances closes identifiées sans tour.
app.get('/api/live/empty-archives',async(req,res)=>{
  res.set('Cache-Control','no-store');if(!(await telemetryAdmin(req,res)))return;
  try{const result=await queueLiveHistory(async()=>{const store=await getLiveHistory();if(!store)throw new Error('Historique indisponible.');return require('./tools/live-timing/history-cleanup').preview(store);});res.json(result);}
  catch(e){res.status(503).json({error:e.message});}
});
app.post('/api/live/empty-archives',async(req,res)=>{
  res.set('Cache-Control','no-store');if(!(await telemetryAdmin(req,res)))return;
  try{const result=await queueLiveHistory(async()=>{const store=await getLiveHistory();if(!store)throw new Error('Historique indisponible.');return require('./tools/live-timing/history-cleanup').remove(store,req.body?.items,process.env.GDSP_AC_BACKUP_ROOT,ROOT);});res.json(result);}
  catch(e){res.status(400).json({error:e.message});}
});
// Plafond de spectateurs du direct : chaque connexion garde une minuterie
// d'une seconde. Valeurs larges (plusieurs onglets, pilotes derrière une même box).
const LIVE_STREAM_MAX_CLIENTS=Math.max(1,Number(process.env.LIVE_STREAM_MAX_CLIENTS)||500);
const LIVE_STREAM_MAX_PER_IP=Math.max(1,Number(process.env.LIVE_STREAM_MAX_PER_IP)||20);
app.get('/api/live/stream',(req,res)=>{
  if(!liveTimingEnabled())return res.status(503).end();
  const ip=String(req.ip||'');
  let sameIp=0;for(const c of liveClients)if(c.ip===ip)sameIp++;
  if(liveClients.size>=LIVE_STREAM_MAX_CLIENTS||sameIp>=LIVE_STREAM_MAX_PER_IP)return res.set('Retry-After','30').status(503).end();
  res.writeHead(200,{
    'Content-Type':'text/event-stream; charset=utf-8',
    'Cache-Control':'no-store',
    'Connection':'keep-alive',
    'X-Accel-Buffering':'no'
  });
  res.write('retry: 3000\n\n');
  const push=()=>{try{res.write('event: snapshot\ndata: '+JSON.stringify(liveSnapshot(req.query.source))+'\n\n');if(typeof res.flush==='function')res.flush()}catch(e){/* client parti */}};
  push();
  const timer=setInterval(push,1000);
  const client={res,ip,source:String(req.query.source||'')};
  liveClients.add(client);
  req.on('close',()=>{clearInterval(timer);liveClients.delete(client)});
});
// Commandes admin (chat, kick, changement de session) : mêmes règles d'auth que le reste.
// En mode push elles sont impossibles : le PC n'est pas joignable depuis le site.
app.post('/api/live/command',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!liveTimingEnabled())return res.status(503).json({error:'Live timing désactivé.'});
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const source=String(req.query.source||req.body&&req.body.source||'');
  if(source&&source!=='local1'&&source!=='local2')return res.status(409).json({error:'Source distante ou inconnue : aucune commande possible.'});
  if(!source&&getLivePush().current())return res.status(409).json({error:'Serveur distant : les commandes doivent être envoyées depuis le PC qui héberge acServer.'});
  if(!source&&(getLiveMirror()||liveSourceUrls().length))return res.status(409).json({error:'Source automatique distante ou capture : aucune commande possible.'});
  const {action,message,carId}=req.body||{};
  const allowed=['chat','kick','next-session','restart-session'];
  if(!allowed.includes(action))return res.status(400).json({error:'Action inconnue.'});
  try{
    const collector=source==='local2'?getSecondLiveTiming():getLiveTiming();
    if(!collector)return res.status(409).json({error:'Serveur sélectionné indisponible.'});
    const ok=collector.command(action,{message,carId});
    res.json({ok});
  }catch(e){res.status(502).json({error:e.message})}
});
// PROTOTYPE course 2 de durée différente sans redémarrage (plugin UDP
// SET_SESSION_INFO, voir tools/live-timing/race2-length.js). Réglage en
// mémoire : il disparaît au redémarrage du site. À valider sur CM2.
const liveRace2={};
function liveRace2For(source){
  if(liveRace2[source])return liveRace2[source];
  const collector=source==='local2'?getSecondLiveTiming():getLiveTiming();
  if(!collector)return null;
  const {Race2Length}=require('./tools/live-timing/race2-length');
  liveRace2[source]=new Race2Length(collector,{log:msg=>broadcastLive('log',{at:new Date().toISOString(),kind:'session',message:'Course 2 : '+msg},source)});
  return liveRace2[source];
}
async function liveRace2Guard(req,res){
  res.set('Cache-Control','no-store');
  if(!liveTimingEnabled()){res.status(503).json({error:'Live timing désactivé.'});return null;}
  if(!(await verifyAdmin(req))){res.status(401).json({error:'Connexion administrateur requise.'});return null;}
  const source=String(req.query.source||req.body&&req.body.source||'');
  if(source!=='local1'&&source!=='local2'){res.status(400).json({error:'Serveur inconnu.'});return null;}
  if(getLivePush().current()||getLiveMirror()||liveSourceUrls().length){res.status(409).json({error:'Source distante : réglage possible seulement depuis le PC qui héberge acServer.'});return null;}
  const controller=liveRace2For(source);
  if(!controller){res.status(409).json({error:'Serveur sélectionné indisponible pour le live.'});return null;}
  return controller;
}
app.get('/api/live/race2-length',async(req,res)=>{
  const controller=await liveRace2Guard(req,res);if(!controller)return;
  res.json(controller.state());
});
app.post('/api/live/race2-length',async(req,res)=>{
  const controller=await liveRace2Guard(req,res);if(!controller)return;
  const body=req.body||{};
  try{res.json(controller.configure(body.enabled===true?{mode:body.mode,value:body.value}:null));}
  catch(e){res.status(400).json({error:/^(Format de la course 2|Envoi UDP|Séance|Valeur de séance)/.test(e.message)?e.message:'Réglage refusé.'});}
});
app.get('/live-timing',(req,res)=>res.sendFile(path.join(ROOT,'live-timing.html')));
app.get('/live-timing.html',(req,res)=>res.redirect(301,'/live-timing'+(req.originalUrl.includes('?')?req.originalUrl.slice(req.originalUrl.indexOf('?')):'')));

// Gestion des deux serveurs CM : lecture, aperçu, contrôle de processus et
// écriture ciblée des préréglages. Toutes les actions sont réservées à l'admin;
// le contrôle et l'écriture exigent chacun leur activation explicite sous Windows.
app.get('/api/server-manager/presets/:id/csp',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const id=req.params.id;if(!['local1','local2'].includes(id))return res.status(404).json({error:'Serveur inconnu.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  if(!path.isAbsolute(root))return res.status(503).json({error:'Lecture des serveurs non configurée.'});
  try{
    const files=await require('./tools/server-manager/presets').readFiles(root,id);
    const welcome=await require('./tools/server-manager/welcome-store').readWelcome(root,id,files.config);
    res.json({available:true,config:welcome.decoded.config||'',revision:welcome.revision});
  }catch(e){res.json({available:false,reason:'Message CSP non disponible ou chemins non pris en charge. Vérifie les options dans Content Manager.'});}
});
// Dossiers de contenu : une seule source (tools/lib/content-roots.js) pour
// l'inventaire, l'aperçu, l'enregistrement, les mods manquants et le live.
const cmContent=()=>require('./tools/lib/content-roots').contentRoots();
function cmOptionalContentRoots(){return cmContent().optional;}
function cmExtraContentRoots(){return cmContent().extra.join(';');}
// Messages métier non sensibles (aucun chemin disque, secret, port ou GUID)
// renvoyés lisiblement à l'administrateur lors d'un aperçu ou d'un enregistrement.
function isSafeServerManagerError(msg){
  if(typeof msg!=='string'||!msg||msg.length>300)return false;
  if(/[\\/]|\b[A-Za-z]:/.test(msg))return false;
  return /^(Confirmation du serveur nécessaire\.|Ferme Content Manager et arrête le serveur avant toute modification\.|Les fichiers ont changé : recharge avant de modifier\.|La configuration a changé : recharge avant de modifier\.|Le message CSP a changé : recharge avant de modifier|Les messages CM et serveur diffèrent : vérifier dans CM|Message CM non configuré|Message CM indisponible ou non sûr|Message CM invalide|Chemin du message CM non pris en charge|Message CSP trop long|Configuration CSP invalide|Configuration CSP illisible|Séparateur CSP ambigu|Message d’accueil invalide ou trop long|Une opération est en cours ou nécessite une restauration manuelle\.|Un lancement précédent n’a pas encore été vérifié\.|Aucune modification effective\.|Aucune modification à préparer|Chemins non configurés\.?|Dossier de sauvegarde non sûr\.?|Inventaire du contenu indisponible|Circuit introuvable dans le contenu installé|Configuration de circuit introuvable|Voiture introuvable dans le contenu installé|Skin introuvable pour cette voiture|Une voiture des places .*|Le nombre de places .*|Liste des voitures du serveur indisponible.*|Voiture autorisée introuvable dans le contenu installé|Circuit avec configuration CSP.*|Nom géré par Content Manager : modification non prise en charge|Météo WeatherFX : changement du type non pris en charge|Durée inactive pour une course en tours : utiliser Content Manager|Changement de mode de course : utiliser Content Manager|Mode de course ambigu|Modifications de course contradictoires|Annule les modifications de la météo à supprimer|Paramètre non autorisé|Paramètre absent.*|Paramètre demandé plusieurs fois|Valeur invalide|Valeur booléenne invalide|Valeur entière attendue|Valeur météo invalide|Identifiant météo invalide|Grille inversée invalide|État de session invalide|Identifiant invalide|Liste de voitures invalide|Valeur numérique invalide|Place absente ou dupliquée|Nouvelle place invalide|Identifiant de voiture ou skin invalide|Place contenant des données à conserver.*|Seules les dernières places peuvent être supprimées|Numérotation des places non continue|Numérotation de nouvelle place invalide|Options CSP de place ambiguës|Voiture avec options CSP : changement non pris en charge)/.test(msg);
}
// Journal des opérations CM (repris du GDSP Race Manager) : chaque écriture ou
// commande authentifiée est notée dans <dossier de sauvegarde>/audit.jsonl,
// réussie ou refusée, avec le message d'erreur. Les aperçus et lectures ne le
// sont pas, ni les requêtes sans connexion (401).
let cmAuditInstance=null,cmAuditRoot='';
function cmAudit(){
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  const backupRoot=path.isAbsolute(root)?cmBackupRoot(root):'';
  if(!path.isAbsolute(backupRoot))return null;
  if(!cmAuditInstance||cmAuditRoot!==backupRoot){cmAuditInstance=require('./tools/server-manager/audit').createAudit({dataRoot:backupRoot});cmAuditRoot=backupRoot;}
  return cmAuditInstance;
}
app.use(['/api/server-manager','/api/rc'],(req,res,next)=>{
  const {actionFor,detailFor}=require('./tools/server-manager/audit');
  const action=['POST','PUT','DELETE'].includes(req.method)?actionFor(req.method,req.path):null;
  if(!action)return next();
  const server=(String(req.path).match(/^\/(?:presets|servers)\/(local1|local2)\//)||[])[1]||null;
  const send=res.json.bind(res);let responseBody=null;
  res.json=body=>{responseBody=body;return send(body);};
  res.on('finish',()=>{
    if(res.statusCode===401)return;
    const audit=cmAudit();if(!audit)return;
    audit.write({user:'admin',action,server,result:res.statusCode<400?'ok':'refus',detail:detailFor(req.body,action,responseBody,req.path),ip:req.ip}).catch(()=>{});
  });
  next();
});
app.get('/api/server-manager/audit',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const audit=cmAudit();
  if(!audit)return res.json({entries:[],configured:false});
  try{res.json({entries:await audit.read({limit:req.query.limit||100}),configured:true});}
  catch(_){res.status(503).json({error:'Journal indisponible.'});}
});
app.post('/api/server-manager/presets/:id/preview',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  if(!['local1','local2'].includes(req.params.id))return res.status(404).json({error:'Serveur inconnu.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  const content=cmContent().primary;
  if(!path.isAbsolute(root)||!path.isAbsolute(content))return res.status(503).json({error:'Lecture des serveurs non configurée.'});
  try{
    const files=await require('./tools/server-manager/presets').readFiles(root,req.params.id);
    const inventory=await require('./tools/server-manager/inventory').inventory(content,cmExtraContentRoots(),cmOptionalContentRoots());
    const body=req.body||{},hasCsp=body.cspConfig!==undefined;
    const welcome=hasCsp?await require('./tools/server-manager/welcome-store').readWelcome(root,req.params.id,files.config):null;
    const next=hasCsp?require('./tools/server-manager/welcome-store').prepareWelcome(welcome,body.welcomeRevision,body.cspConfig):null;
    const result=require('./tools/server-manager/plan').prepare({...files,inventory,configRevision:body.configRevision,entryRevision:body.entryRevision,configChanges:body.configChanges,entryChanges:body.entryChanges,weatherChanges:body.weatherChanges,raceMode:body.raceMode,hasCsp});
    result.cspChanged=hasCsp&&next!==welcome.local;
    res.json(result);
  }catch(e){
    const msg=String(e&&e.message||'');
    res.status(400).json({error:isSafeServerManagerError(msg)?msg:'Aperçu impossible : paramètres invalides ou fichiers indisponibles. Aucun fichier modifié.'});
  }
});
let cmOperationBusy=false,cmController=null;
async function cmExclusive(fn){
  if(cmOperationBusy)throw Error('Une opération serveur est déjà en cours.');
  cmOperationBusy=true;try{return await fn();}finally{cmOperationBusy=false;}
}
function getCmController(root,backupRoot){
  if(!cmController)cmController=new (require('./tools/server-manager/controller').ServerController)(root,require('./tools/server-manager/windows-adapter').createWindowsAdapter(),require('./tools/server-manager/pending-store').store(backupRoot));
  return cmController;
}
// --- GDSP Race Control : événements serveur, lancement/arrêt de CM1-CM2 avec journal ---
require('./tools/race-control-engine/routes').mountRaceControlEngine(app,{
  verifyAdmin,
  exclusive:cmExclusive,
  dataDir:process.env.RC_ENGINE_DIR?path.resolve(process.env.RC_ENGINE_DIR):path.join(ROOT,'data','race-control-engine'),
  serverRoot:()=>String(process.env.GDSP_AC_SERVER_ROOT||'').trim(),
  sourceRoots:()=>require('./tools/lib/content-roots').allContentRoots(),
  controlEnabled:()=>process.env.GDSP_CM_CONTROL_ENABLED==='1',
  publicOrigin:req=>resolvePublicScriptOrigin(req),
  serveScript:(req,res,opts)=>sendRaceScript(req,res,opts),
  // Deuxième course d'une autre durée : réglée au lancement, oubliée si l'événement n'en veut pas.
  setRace2Format:(id,format)=>{
    if(!format){const old=liveRace2[id];if(old){old.reset();old.configure(null);}return;}
    if(!liveTimingEnabled()||getLivePush().current()||getLiveMirror()||liveSourceUrls().length)throw Error('live timing local inactif');
    const controller=liveRace2For(id);
    if(!controller)throw Error('live timing absent pour ce serveur');
    controller.reset();controller.configure(format);
  },
  presetConfig:async id=>{
    const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
    if(!root||!path.isAbsolute(root))return null;
    try{return (await require('./tools/server-manager/presets').readFiles(root,id)).config;}catch(_){return null;}
  }
});
app.post('/api/server-manager/presets/:id/reconcile-stopped',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const {id}=req.params;
  if(!['local1','local2'].includes(id))return res.status(404).json({error:'Serveur inconnu.'});
  if(process.env.GDSP_CM_CONTROL_ENABLED!=='1'||process.platform!=='win32')return res.status(503).json({error:'Contrôle désactivé : essais Windows requis.'});
  if(req.body?.confirmation!==id)return res.status(400).json({error:'Confirmation du serveur nécessaire.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  const defaultBackupRoot=root&&path.isAbsolute(root)?path.resolve(root,'..','gdsp-cm-backups'):'';
  const backupRoot=String(process.env.GDSP_AC_BACKUP_ROOT||defaultBackupRoot||'').trim();
  if(!path.isAbsolute(root)||!path.isAbsolute(backupRoot))return res.status(503).json({error:'Configuration du contrôle incomplète.'});
  try{
    const result=await cmExclusive(()=>getCmController(root,backupRoot).clearStoppedPending(id,id));
    res.json(result);
  }catch(e){
    const safeMessages=['Une opération serveur est déjà en cours.','Ce serveur est déjà en marche.','Identification ambiguë : aucune action autorisée.'];
    res.status(409).json({error:safeMessages.includes(e.message)?e.message:'Déblocage refusé. Vérifie l’état du serveur avant toute action.'});
  }
});
app.post('/api/server-manager/presets/:id/:action(start|stop)',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const {id,action}=req.params;
  if(!['local1','local2'].includes(id))return res.status(404).json({error:'Serveur inconnu.'});
  if(process.env.GDSP_CM_CONTROL_ENABLED!=='1'||process.platform!=='win32')return res.status(503).json({error:'Contrôle désactivé : essais Windows requis.'});
  if(req.body?.confirmation!==id)return res.status(400).json({error:'Confirmation du serveur nécessaire.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  const defaultBackupRoot=root&&path.isAbsolute(root)?path.resolve(root,'..','gdsp-cm-backups'):'';
  const backupRoot=String(process.env.GDSP_AC_BACKUP_ROOT||defaultBackupRoot||'').trim();
  if(!path.isAbsolute(root)||!path.isAbsolute(backupRoot))return res.status(503).json({error:'Configuration du contrôle incomplète.'});
  try{
    await fs.promises.mkdir(backupRoot,{recursive:true,mode:0o700});
    const result=await cmExclusive(async()=>{
      const controller=getCmController(root,backupRoot);
      if(action==='start'){
        if(req.body?.directLaunch!==true)throw Error('Confirme le lancement direct.');
        if(!(await require('./tools/server-manager/windows-safety').canEdit(root,id)))throw Error('Ferme Content Manager et arrête le serveur avant tout lancement.');
        await require('./tools/server-manager/presets').readPreset(root,id);
        const collector=liveTimingEnabled()?liveTiming:null;
        const mode=await require('./tools/server-manager/direct-launch').assertDirectLaunchSafe(root,id,{allowWithoutCmPlugin:req.body?.withoutCmPlugin===true,collector});
        const result=await controller.start(id,id);
        if(mode.withoutCmPlugin)result.message='Lancement demandé sans le plugin CM : vérifier l’état, le live et le lobby. Les fonctions CM ne sont pas garanties.';
        return result;
      }
      return controller[action](id,id);
    });
    res.json(result);
  }catch(e){
    if(e.code==='CM_PLUGIN_TEST_CONFIRM')return res.status(409).json({error:'Le plugin CM ne sera pas lance. Confirmation supplementaire requise.',code:e.code});
    const safe=/^(Une opération serveur est déjà en cours\.|Ce serveur est déjà en marche\.|Un lancement précédent n’a pas encore été vérifié\.|Lancement en attente : arrêt impossible à identifier\.|Ce serveur ne tourne pas ou son identité est incertaine\.|Identification ambiguë : aucune action autorisée\.|Une sauvegarde nécessite une restauration manuelle\.|Ferme Content Manager et arrête le serveur avant tout lancement\.|Confirme le lancement direct\.|Le plugin CM est actif ou ambigu : lancement depuis Content Manager nécessaire\.|Configuration wrapper CM détectée : lancement depuis Content Manager nécessaire\.)$/;
    res.status(409).json({error:safe.test(e.message)?e.message:'Commande non confirmée. Vérifie l’état du serveur avant toute autre action.'});
  }
});
// Écriture désactivée par défaut. À n'activer qu'après configuration du dossier
// privé et essais Windows ; CM doit rester fermé pendant toute l'opération.
app.post('/api/server-manager/presets/:id/save',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const id=req.params.id;if(!['local1','local2'].includes(id))return res.status(404).json({error:'Serveur inconnu.'});
  if(process.env.GDSP_CM_WRITES_ENABLED!=='1'||process.platform!=='win32')return res.status(503).json({error:'Enregistrement désactivé : configuration et essais Windows requis.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  const contentRoot=cmContent().primary;
  const defaultBackupRoot=root&&path.isAbsolute(root)?path.resolve(root,'..','gdsp-cm-backups'):'';
  const backupRoot=String(process.env.GDSP_AC_BACKUP_ROOT||defaultBackupRoot||'').trim();
  if(!backupRoot||!path.isAbsolute(backupRoot))return res.status(503).json({error:'Dossier de sauvegarde non configuré : renseigne GDSP_AC_BACKUP_ROOT dans .env.'});
  const body=req.body||{};
  if(body.confirmation!==id||body.cmClosed!==true)return res.status(400).json({error:'Confirme le serveur et la fermeture de Content Manager.'});
  try{
    await fs.promises.mkdir(backupRoot,{recursive:true,mode:0o700});
    const result=await cmExclusive(()=>require('./tools/server-manager/save').save({root,contentRoot,extraContentRoot:cmExtraContentRoots(),optionalContentRoots:cmOptionalContentRoots(),backupRoot,publicRoot:ROOT,id,confirmation:body.confirmation,configRevision:body.configRevision,entryRevision:body.entryRevision,configChanges:body.configChanges,entryChanges:body.entryChanges,weatherChanges:body.weatherChanges,raceMode:body.raceMode,cspConfig:body.cspConfig,welcomeRevision:body.welcomeRevision},{checkState:serverId=>require('./tools/server-manager/windows-safety').canEdit(root,serverId)}));
    res.json(result);
  }catch(e){
    if(e.code==='RECOVERY_REQUIRED')return res.status(500).json({error:'Écriture non confirmée : restauration manuelle nécessaire avant toute nouvelle modification.',code:e.code});
    const msg=String(e&&e.message||'');
    res.status(400).json({error:isSafeServerManagerError(msg)?msg:'Enregistrement refusé : vérifie la configuration et le brouillon. Aucun fichier modifié.'});
  }
});
// Course 2 au format différent (lot 4 du Race Manager, version manuelle) : après
// la course 1, serveur arrêté et CM fermé, le préréglage est réécrit pour la
// course 2 (séances coupées, durée ou tours, grille tirée des résultats). Le
// lancement reste fait par l'administrateur, depuis CM ou le site.
const CM_RACE2_ERRORS=/^(Ce résultat|Résultat|Fichier de résultats|Format de la course 2|La liste des places a changé|La place \d+ est réservée|Pilote sans identifiant|Place réservée|Inversion de grille|Critère de grille|Numérotation des places|Liste des places entrecoupée|Ordre des places|Session de course|Grille de course 2|Le préréglage a changé|Mode de course|Limite de course)/;
function cmRace2Error(res,e,fallback){
  if(e.code==='RECOVERY_REQUIRED')return res.status(500).json({error:'Écriture non confirmée : restauration manuelle nécessaire avant toute nouvelle modification.',code:e.code});
  const msg=String(e&&e.message||'');
  res.status(400).json({error:(CM_RACE2_ERRORS.test(msg)||isSafeServerManagerError(msg))&&!/[\\/]|\b[A-Za-z]:/.test(msg)?msg:fallback});
}
function cmRace2Args(id,body){
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  return {root,id,resultsDir:path.join(root,'results'),file:String(body.file||''),raceMode:body.raceMode&&{mode:String(body.raceMode.mode||''),value:String(body.raceMode.value||'')},reverse:Number(body.reverse||0),sort:body.sort==='bestlap'?'bestlap':'finish'};
}
app.get('/api/server-manager/presets/:id/race-results',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const id=req.params.id;if(!['local1','local2'].includes(id))return res.status(404).json({error:'Serveur inconnu.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  if(!path.isAbsolute(root))return res.status(503).json({error:'Lecture des serveurs non configurée sur le PC serveur.'});
  try{res.json({results:await require('./tools/server-manager/race-results').listRaceResults(path.join(root,'results')),writesEnabled:process.env.GDSP_CM_WRITES_ENABLED==='1'&&process.platform==='win32'});}
  catch(_){res.status(503).json({error:'Résultats indisponibles.'});}
});
app.post('/api/server-manager/presets/:id/race2/preview',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const id=req.params.id;if(!['local1','local2'].includes(id))return res.status(404).json({error:'Serveur inconnu.'});
  const args=cmRace2Args(id,req.body||{});
  if(!path.isAbsolute(args.root))return res.status(503).json({error:'Lecture des serveurs non configurée sur le PC serveur.'});
  try{
    const prepared=await require('./tools/server-manager/race2').prepareRace2(args);
    res.json({configRevision:prepared.configRevision,entryRevision:prepared.entryRevision,...prepared.summary});
  }catch(e){cmRace2Error(res,e,'Aperçu impossible : résultat ou préréglage illisible. Aucun fichier modifié.');}
});
app.post('/api/server-manager/presets/:id/race2/save',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const id=req.params.id;if(!['local1','local2'].includes(id))return res.status(404).json({error:'Serveur inconnu.'});
  if(process.env.GDSP_CM_WRITES_ENABLED!=='1'||process.platform!=='win32')return res.status(503).json({error:'Enregistrement désactivé : configuration et essais Windows requis.'});
  const body=req.body||{},args=cmRace2Args(id,body);
  if(!path.isAbsolute(args.root))return res.status(503).json({error:'Lecture des serveurs non configurée sur le PC serveur.'});
  const backupRoot=cmBackupRoot(args.root);
  if(!path.isAbsolute(backupRoot))return res.status(503).json({error:'Dossier de sauvegarde non configuré : renseigne GDSP_AC_BACKUP_ROOT dans .env.'});
  if(body.confirmation!==id||body.cmClosed!==true)return res.status(400).json({error:'Confirme le serveur et la fermeture de Content Manager.'});
  try{
    await fs.promises.mkdir(backupRoot,{recursive:true,mode:0o700});
    const result=await cmExclusive(async()=>{
      const prepared=await require('./tools/server-manager/race2').prepareRace2(args);
      // Ce qui est écrit doit être exactement ce que l'aperçu a montré.
      if(prepared.configRevision!==body.configRevision||prepared.entryRevision!==body.entryRevision)throw Error('Le préréglage a changé depuis l’aperçu : relance l’aperçu.');
      return require('./tools/server-manager/save').save({root:args.root,contentRoot:cmContent().primary,extraContentRoot:cmExtraContentRoots(),optionalContentRoots:cmOptionalContentRoots(),backupRoot,publicRoot:ROOT,id,confirmation:id,configRevision:prepared.configRevision,entryRevision:prepared.entryRevision,configChanges:prepared.configChanges,raceMode:prepared.raceMode,grid:prepared.grid},{checkState:serverId=>require('./tools/server-manager/windows-safety').canEdit(args.root,serverId)});
    });
    res.json({ok:true,backupCreated:result.backupCreated});
  }catch(e){cmRace2Error(res,e,'Enregistrement refusé : aucun fichier modifié.');}
});
app.get('/api/server-manager/inventory',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  if(!root||!path.isAbsolute(root))return res.status(503).json({error:'Lecture des serveurs non configurée sur le PC serveur.'});
  const content=cmContent().primary;
  if(!path.isAbsolute(content))return res.status(503).json({error:'Contenu Assetto Corsa non configuré.'});
  try{res.json(await require('./tools/server-manager/inventory').inventory(content,cmExtraContentRoots(),cmOptionalContentRoots()));}
  catch(e){res.status(503).json({error:'Inventaire des voitures et circuits indisponible.'});}
});
// Réglages du PC serveur, pour que l'interface grise d'avance les boutons qui
// seraient refusés (et dise pourquoi). Aucun chemin n'est renvoyé.
app.get('/api/server-manager/capabilities',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim(),rootOk=path.isAbsolute(root);
  const windows=process.platform==='win32';
  const backupRoot=rootOk?cmBackupRoot(root):'';
  res.json({
    windows,
    serverRoot:rootOk,
    backupRoot:path.isAbsolute(backupRoot),
    writes:process.env.GDSP_CM_WRITES_ENABLED==='1',
    control:process.env.GDSP_CM_CONTROL_ENABLED==='1',
    canWrite:windows&&rootOk&&process.env.GDSP_CM_WRITES_ENABLED==='1'&&path.isAbsolute(backupRoot),
    canControl:windows&&rootOk&&process.env.GDSP_CM_CONTROL_ENABLED==='1'
  });
});
app.get('/api/server-manager/state',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  if(!root||!path.isAbsolute(root))return res.status(503).json({error:'Lecture des serveurs non configurée sur le PC serveur.'});
  const state=await require('./tools/server-manager/process-state').readProcessState(root);
  if(state.available){
    const defaultBackupRoot=path.isAbsolute(root)?path.resolve(root,'..','gdsp-cm-backups'):'';
    const backupRoot=String(process.env.GDSP_AC_BACKUP_ROOT||defaultBackupRoot||'').trim();
    if(path.isAbsolute(backupRoot)){
      try{const pending=require('./tools/server-manager/pending-store').store(backupRoot);state.pending={local1:await pending.has('local1'),local2:await pending.has('local2')};}
      catch(_){state.pending={local1:null,local2:null};}
    }
  }
  res.json(state);
});
app.get('/api/server-manager/presets/:id',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  if(!['local1','local2'].includes(req.params.id))return res.status(404).json({error:'Serveur inconnu.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  if(!root||!path.isAbsolute(root))return res.status(503).json({error:'Lecture des préréglages non configurée sur le PC serveur.'});
  try{
    const result=await require('./tools/server-manager/presets').readPreset(root,req.params.id);
    res.json(result);
  }catch(e){
    // Raison précise (fichier, lien, encodage, clé en double), jamais de chemin complet.
    const msg=String(e&&e.message||'');
    const safe=e&&e.code==='PRESET_UNREADABLE'&&msg.length<=200&&!/\b[A-Za-z]:|\/|\.\./.test(msg);
    res.status(503).json({error:safe?'Préréglage illisible : '+msg.replace(/\.$/,'')+'. Aucun fichier modifié.':'Préréglage indisponible ou illisible. Aucun fichier modifié.'});
  }
});

// Sauvegardes d'un préréglage : liste (lecture seule) et restauration. La
// restauration suit les mêmes conditions que l'enregistrement et sauvegarde
// d'abord l'état courant ; le message CSP (scripts compris) est remis tel quel.
app.get('/api/server-manager/presets/:id/backups',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const id=req.params.id;if(!['local1','local2'].includes(id))return res.status(404).json({error:'Serveur inconnu.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  if(!path.isAbsolute(root))return res.status(503).json({error:'Lecture des serveurs non configurée sur le PC serveur.'});
  try{res.json({backups:await require('./tools/server-manager/restore').listBackups(cmBackupRoot(root),id),writesEnabled:process.env.GDSP_CM_WRITES_ENABLED==='1'&&process.platform==='win32'});}
  catch(e){res.status(503).json({error:'Liste des sauvegardes indisponible.'});}
});
const CM_RESTORE_ERRORS=/^(Confirmation du serveur nécessaire\.|Sauvegarde introuvable pour ce serveur\.|Sauvegarde incomplète\.|Sauvegarde invalide ou non sûre\.|Un lancement précédent|Ferme Content Manager|Dossier de sauvegarde|Fichier du préréglage non sûr\.|Message CM non configuré|Chemin du message|Une opération serveur est déjà en cours\.)/;
app.post('/api/server-manager/presets/:id/restore',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const id=req.params.id;if(!['local1','local2'].includes(id))return res.status(404).json({error:'Serveur inconnu.'});
  if(process.env.GDSP_CM_WRITES_ENABLED!=='1'||process.platform!=='win32')return res.status(503).json({error:'Restauration désactivée : configuration et essais Windows requis.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  if(!path.isAbsolute(root))return res.status(503).json({error:'Lecture des serveurs non configurée sur le PC serveur.'});
  const body=req.body||{};
  if(body.confirmation!==id||body.cmClosed!==true)return res.status(400).json({error:'Confirme le serveur et la fermeture de Content Manager.'});
  try{
    const result=await cmExclusive(()=>require('./tools/server-manager/restore').restoreBackup({root,backupRoot:cmBackupRoot(root),publicRoot:ROOT,id,name:String(body.name||''),confirmation:body.confirmation},{checkState:serverId=>require('./tools/server-manager/windows-safety').canEdit(root,serverId)}));
    res.json(result);
  }catch(e){
    if(e.code==='RECOVERY_REQUIRED')return res.status(500).json({error:e.message,code:e.code});
    const msg=String(e&&e.message||'');
    res.status(400).json({error:CM_RESTORE_ERRORS.test(msg)?msg:'Restauration refusée : aucun fichier modifié.'});
  }
});
// Vignette d'un skin installé (preview.jpg/png), pour choisir visuellement.
app.get('/api/server-manager/skin-preview',async(req,res)=>{
  if(!(await verifyAdmin(req)))return res.status(401).end();
  try{
    const found=await require('./tools/server-manager/skin-preview').findSkinPreview(require('./tools/lib/content-roots').allContentRoots(),String(req.query.car||''),String(req.query.skin||''));
    if(!found)return res.status(404).end();
    res.set({'Content-Type':found.type,'Cache-Control':'private, max-age=300','X-Content-Type-Options':'nosniff'});
    return res.sendFile(found.file);
  }catch(_){return res.status(404).end();}
});

// --- INSTALLATION DE MODS (repris du GDSP Race Manager) ---
// L'administrateur dépose ses .zip dans le dossier d'imports du PC, ou les envoie
// par morceaux depuis GDSP Race Control (mods/upload.js). Extraire n'écrit que dans ce dossier ; installer, remplacer ou annuler
// écrit dans le content principal : Windows, interrupteur d'écriture, CM fermé
// et les deux serveurs arrêtés. Un remplacement sauvegarde d'abord l'ancienne
// version (empreinte par fichier) et s'annule depuis l'historique.
function cmImportRoot(root){
  const configured=String(process.env.GDSP_CM_IMPORT_ROOT||'').trim();
  if(configured)return path.isAbsolute(configured)?configured:'';
  return root&&path.isAbsolute(root)?path.resolve(root,'..','gdsp-cm-imports'):'';
}
function cmModsContext(){
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  if(!path.isAbsolute(root))return null;
  return {root,importRoot:cmImportRoot(root),contentRoot:cmContent().primary,backupRoot:cmBackupRoot(root)};
}
function cmModsWritable(){return process.env.GDSP_CM_WRITES_ENABLED==='1'&&process.platform==='win32';}
function cmModsError(res,e,fallback){
  const system=e&&(e.syscall||/^E[A-Z]+$/.test(String(e.code||'')));
  const msg=String(e&&e.message||'');
  res.status(400).json({error:!system&&msg?msg:fallback});
}
async function assertCmContentInstallable(ctx){
  if(!path.isAbsolute(ctx.importRoot))throw Error('Dossier d’imports non configuré.');
  if(!path.isAbsolute(ctx.contentRoot))throw Error('Contenu Assetto Corsa non configuré.');
  if(!path.isAbsolute(ctx.backupRoot))throw Error('Dossier de sauvegarde non configuré.');
  const pending=require('./tools/server-manager/pending-store').store(ctx.backupRoot);
  for(const id of ['local1','local2']){
    if(await pending.has(id))throw Error('Un lancement précédent n’a pas encore été vérifié.');
    if(!(await require('./tools/server-manager/windows-safety').canEdit(ctx.root,id)))throw Error('Ferme Content Manager et arrête les deux serveurs avant d’installer un mod.');
  }
  await fs.promises.mkdir(ctx.backupRoot,{recursive:true});
}
app.get('/api/server-manager/content/imports',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const ctx=cmModsContext();
  if(!ctx)return res.status(503).json({error:'Lecture des serveurs non configurée sur le PC serveur.'});
  const mods=require('./tools/server-manager/mods/imports');
  try{
    const ready=path.isAbsolute(ctx.importRoot)&&fs.existsSync(ctx.importRoot);
    const winrar=await require('./tools/server-manager/mods/winrar').findWinRar();
    res.json({
      importRoot:ctx.importRoot,importRootReady:ready,writesEnabled:cmModsWritable(),winrar:{ready:winrar.ready,version:winrar.version||'',reason:winrar.reason||''},
      archives:ready?await mods.listArchives(ctx.importRoot,winrar):[],
      imports:ready?await mods.markInstalled(await mods.listImports(ctx.importRoot),ctx.contentRoot):[],
      history:path.isAbsolute(ctx.backupRoot)?await require('./tools/server-manager/mods/mod-replace').listHistory({dataRoot:ctx.backupRoot}):[]
    });
  }catch(e){cmModsError(res,e,'Liste des imports indisponible.');}
});
require('./tools/server-manager/mods/upload').mountModUploads(app,{verifyAdmin,writable:cmModsWritable,context:cmModsContext,exclusive:cmExclusive,onError:cmModsError,winrar:()=>require('./tools/server-manager/mods/winrar').findWinRar()});
app.post('/api/server-manager/content/extract',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  if(!cmModsWritable())return res.status(503).json({error:'Installation de mods désactivée : configuration et essais Windows requis.'});
  const ctx=cmModsContext();
  if(!ctx||!path.isAbsolute(ctx.importRoot))return res.status(503).json({error:'Dossier d’imports non configuré.'});
  const file=String(req.body?.file||'');
  if(!file||req.body?.confirmation!==file)return res.status(400).json({error:'Confirme l’archive à extraire.'});
  try{res.json(await cmExclusive(async()=>require('./tools/server-manager/mods/imports').extractImport({importRoot:ctx.importRoot,file,winrar:await require('./tools/server-manager/mods/winrar').findWinRar()})));}
  catch(e){cmModsError(res,e,'Extraction refusée : archive intacte.');}
});
app.post('/api/server-manager/content/install',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  if(!cmModsWritable())return res.status(503).json({error:'Installation de mods désactivée : configuration et essais Windows requis.'});
  const ctx=cmModsContext();
  if(!ctx)return res.status(503).json({error:'Lecture des serveurs non configurée sur le PC serveur.'});
  const body=req.body||{};
  const folder=String(body.folder||''),kind=String(body.kind||''),id=String(body.id||'');
  if(!['cars','tracks'].includes(kind))return res.status(400).json({error:'Type de mod inconnu.'});
  if(!id||body.confirmation!==id||body.cmClosed!==true)return res.status(400).json({error:'Confirme le mod et la fermeture de Content Manager.'});
  try{
    const result=await cmExclusive(async()=>{
      await assertCmContentInstallable(ctx);
      const args={importRoot:ctx.importRoot,contentRoot:ctx.contentRoot,folder,kind,id};
      if(body.replace===true)return require('./tools/server-manager/mods/mod-replace').replace({...args,backupRoot:ctx.backupRoot,dataRoot:ctx.backupRoot});
      return {replaced:false,...await require('./tools/server-manager/mods/imports').install(args)};
    });
    res.json(result);
  }catch(e){cmModsError(res,e,'Installation refusée : contenu inchangé.');}
});
app.post('/api/server-manager/content/rollback',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  if(!cmModsWritable())return res.status(503).json({error:'Installation de mods désactivée : configuration et essais Windows requis.'});
  const ctx=cmModsContext();
  if(!ctx)return res.status(503).json({error:'Lecture des serveurs non configurée sur le PC serveur.'});
  const body=req.body||{};
  const historyId=String(body.historyId||'');
  if(!historyId||body.confirmation!==historyId||body.cmClosed!==true)return res.status(400).json({error:'Confirme le retour arrière et la fermeture de Content Manager.'});
  try{
    res.json(await cmExclusive(async()=>{
      await assertCmContentInstallable(ctx);
      return require('./tools/server-manager/mods/mod-replace').rollback({contentRoot:ctx.contentRoot,backupRoot:ctx.backupRoot,dataRoot:ctx.backupRoot,historyId});
    }));
  }catch(e){cmModsError(res,e,'Retour arrière refusé.');}
});

// --- DISTRIBUTION DES MODS MANQUANTS POUR CONTENT MANAGER ("Install missing content") ---
function cmContentRootsFor(){return require('./tools/lib/content-roots').allContentRoots();}
// cm_content/content.json est lu par Content Manager dans le préréglage : on ne
// l'écrit ou ne le supprime qu'aux mêmes conditions que les INI (Windows,
// interrupteur d'écriture, CM fermé, serveur arrêté, aucun blocage en attente),
// après sauvegarde dans le dossier privé.
function cmBackupRoot(root){
  const fallback=root&&path.isAbsolute(root)?path.resolve(root,'..','gdsp-cm-backups'):'';
  return String(process.env.GDSP_AC_BACKUP_ROOT||fallback||'').trim();
}
async function assertCmContentJsonWritable(root,ids,backupRoot){
  if(process.platform!=='win32')throw Error('Écriture de cm_content/content.json disponible uniquement sous Windows.');
  if(!path.isAbsolute(backupRoot))throw Error('Dossier de sauvegarde non configuré.');
  const pending=require('./tools/server-manager/pending-store').store(backupRoot);
  for(const id of ids){
    if(await pending.has(id))throw Error('Un lancement précédent n’a pas encore été vérifié.');
    await pending.assertSafe(id);
    if(!(await require('./tools/server-manager/windows-safety').canEdit(root,id)))throw Error('Ferme Content Manager et arrête le serveur avant d’écrire cm_content/content.json, ou décoche l’écriture automatique.');
  }
}
const CM_CONTENT_JSON_ERRORS=/^(Une opération serveur est déjà en cours\.|Écriture de cm_content|Dossier de sauvegarde|Un lancement précédent|Une sauvegarde nécessite|Ferme Content Manager|Fichier cm_content|Dossier cm_content|Sauvegarde de cm_content|Vérification de cm_content)/;
function cmModCacheDir(){
  return process.env.GDSP_CM_MODS_CACHE_DIR
    ?path.resolve(process.env.GDSP_CM_MODS_CACHE_DIR)
    :require('./tools/server-manager/missing-content').defaultCacheDir(ROOT);
}
function resolvePublicBaseUrl(req){
  const cfg=String(process.env.PUBLIC_SITE_URL||'').trim().replace(/\/+$/,'');
  if(cfg)return cfg;
  const host=(req.get('x-forwarded-host')||req.get('host')||'').split(',')[0].trim();
  const proto=String(req.get('x-forwarded-proto')||req.protocol||'https').split(',')[0].trim()||'https';
  return host?`${proto}://${host}`:'https://gdsp.duckdns.org';
}
app.get('/api/server-manager/presets/:id/missing-content',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const id=req.params.id;if(!['local1','local2'].includes(id))return res.status(404).json({error:'Serveur inconnu.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  if(!root||!path.isAbsolute(root))return res.status(503).json({error:'Lecture des serveurs non configurée sur le PC serveur.'});
  const contentRoots=cmContentRootsFor();
  if(!contentRoots.length)return res.status(503).json({error:'Contenu Assetto Corsa non configuré.'});
  try{
    const status=await require('./tools/server-manager/missing-content').inspectServerMods({
      serverRoot:root,contentRoots,cacheDir:cmModCacheDir(),serverId:id,publicSiteUrl:resolvePublicBaseUrl(req)
    });
    res.json(status);
  }catch(e){res.status(503).json({error:'Inspection des mods du serveur indisponible.'});}
});
app.post('/api/server-manager/presets/:id/missing-content/publish',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const id=req.params.id;if(!['local1','local2'].includes(id))return res.status(404).json({error:'Serveur inconnu.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  if(!root||!path.isAbsolute(root))return res.status(503).json({error:'Lecture des serveurs non configurée sur le PC serveur.'});
  const contentRoots=cmContentRootsFor();
  if(!contentRoots.length)return res.status(503).json({error:'Contenu Assetto Corsa non configuré.'});
  // Écriture seulement sur demande explicite (case cochée) et interrupteur actif.
  const wantCmJson=req.body?.writeCmContentJson===true&&process.env.GDSP_CM_WRITES_ENABLED==='1';
  const backupRoot=cmBackupRoot(root);
  try{
    const result=await cmExclusive(async()=>{
      if(wantCmJson)await assertCmContentJsonWritable(root,[id],backupRoot);
      return require('./tools/server-manager/missing-content').publishServerMods({
        serverRoot:root,contentRoots,cacheDir:cmModCacheDir(),serverId:id,
        publicSiteUrl:resolvePublicBaseUrl(req),writeCmContentJson:wantCmJson,backupRoot,publicRoot:ROOT
      });
    });
    res.json(result);
  }catch(e){
    const msg=String(e&&e.message||'');
    res.status(400).json({error:(CM_CONTENT_JSON_ERRORS.test(msg)||/^(Ce mod dépasse|Ce mod contient trop|Dossier du mod)/.test(msg))?msg:'Préparation des archives ZIP impossible.'});
  }
});
app.delete('/api/server-manager/presets/:id/missing-content',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const id=req.params.id;if(!['local1','local2','all'].includes(id))return res.status(404).json({error:'Serveur inconnu.'});
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  const removeCmJson=req.query.removeCmJson==='1'&&process.env.GDSP_CM_WRITES_ENABLED==='1';
  const backupRoot=cmBackupRoot(root);
  try{
    const result=await cmExclusive(async()=>{
      if(removeCmJson)await assertCmContentJsonWritable(root,id==='all'?['local1','local2']:[id],backupRoot);
      return require('./tools/server-manager/missing-content').clearPublishedServerMods({
        serverRoot:root,cacheDir:cmModCacheDir(),serverId:id,removeCmContentJson:removeCmJson,backupRoot,publicRoot:ROOT
      });
    });
    res.json(result);
  }catch(e){
    const msg=String(e&&e.message||'');
    res.status(400).json({error:CM_CONTENT_JSON_ERRORS.test(msg)?msg:'Impossible de vider les archives ZIP publiées.'});
  }
});
app.get('/api/public/cm-mods/:serverId/:kind(cars|tracks)/:modFile',async(req,res)=>{
  const serverId=String(req.params.serverId||'');
  const kind=req.params.kind==='cars'?'car':'track';
  const rawFile=String(req.params.modFile||'');
  if(!rawFile.toLowerCase().endsWith('.zip'))return res.status(404).end();
  const modId=rawFile.slice(0,-4);
  const root=String(process.env.GDSP_AC_SERVER_ROOT||'').trim();
  if(!root||!path.isAbsolute(root))return res.status(404).end();
  try{
    const found=await require('./tools/server-manager/missing-content').resolvePublishedModZip({
      serverRoot:root,cacheDir:cmModCacheDir(),serverId,kind,id:modId
    });
    if(!found)return res.status(404).end();
    res.set({
      'Content-Type':'application/zip',
      'Content-Disposition':`attachment; filename="${found.filename}"`,
      'Cache-Control':'public, max-age=300',
      'X-Content-Type-Options':'nosniff'
    });
    return res.sendFile(found.path);
  }catch(_){return res.status(404).end();}
});

// --- TÉLÉMÉTRIE & BoP (application séparée, schéma `telemetry`) --------------
// Rien de ce qui suit ne lit ni n'écrit dans le championnat : ni les événements,
// ni les classements, ni les fiches pilotes. Le schéma `telemetry` est créé par
// tools/telemetry/store.js et n'a aucune clé étrangère hors de lui-même.
//
//   POST /api/telemetry/push        reçoit les tours du script CSP (jeton)
//   GET  /api/telemetry/catalog     valeurs réellement présentes (admin)
//   GET  /api/telemetry/summary     agrégat filtrable voiture/circuit/pilote
//   GET  /api/telemetry/report      CSV, Markdown ou HTML     (admin)
//   PUT  /api/telemetry/pit-profile mesures pit-lane du circuit (admin)
//   GET  /telemetry                 page de consultation        (admin)
//
// Le script CSP est servi par le site lui-même : l'URL du script dans
// csp_extra_options.ini pointe donc ici, et le jeton y est injecté.
let telemetryService = null;
let telemetryLoading = null;
function telemetryToken(){return String(process.env.TELEMETRY_TOKEN||'').trim()}
function telemetryEnabled(){
  return String(process.env.TELEMETRY_ENABLED||'1') !== '0';
}
function getTelemetry(){
  if(!telemetryService && !telemetryLoading){
    telemetryLoading = (async()=>{
      const { createTelemetryService } = require('./tools/telemetry/api');
      telemetryService = await createTelemetryService();
      return telemetryService;
    })().catch(err=>{
      // Un échec d'ouverture de la base ne doit jamais faire tomber le site :
      // c'est un module annexe, le classement doit rester en ligne.
      console.error('télémétrie: ouverture impossible —', err.message);
      telemetryLoading = null;
      throw err;
    });
  }
  return telemetryLoading || Promise.resolve(telemetryService);
}
function telemetryFilters(q){
  return {
    car: q.car ? String(q.car) : undefined,
    track: q.track ? String(q.track) : undefined,
    trackConfig: q.trackConfig ? String(q.trackConfig) : undefined,
    driver: q.driver ? String(q.driver) : undefined,
    campaign: q.campaign ? String(q.campaign) : undefined,
    serverName: q.serverName ? String(q.serverName) : undefined,
    byDriver: q.byDriver === '1' || q.byDriver === 'true'
  };
}
// Secteurs publics du direct : seules les valeurs CSP de ce serveur/circuit
// sont renvoyées. Les identifiants Steam ne quittent jamais le service.
app.get('/api/live/sectors',(req,res)=>{
  res.set('Cache-Control','no-store');
  const serverName=String(req.query.serverName||'').trim().slice(0,120);
  const track=String(req.query.track||'').trim().slice(0,160);
  if(!serverName||!track||!telemetryService||typeof telemetryService.liveSectorTimes!=='function'){
    return res.json({drivers:[]});
  }
  try{
    res.json({drivers:telemetryService.liveSectorTimes({serverName,track})});
  }catch(e){
    console.error('live-timing: lecture des secteurs impossible —',e.message);
    res.json({drivers:[]});
  }
});
// Sérialise une table plate en LUA (et non en JSON). Les valeurs sont des
// chaînes ou des nombres : les chaînes passent par JSON.stringify, dont
// l'échappement est un sous-ensemble valide de celui de Lua ("…", \" \\ \n).
function luaTable(obj){
  const parts=[];
  for(const key of Object.keys(obj)){
    const value=obj[key];
    if(value===undefined||value===null)continue;
    const v=typeof value==='number'
      ? (Number.isFinite(value)?String(value):'0')
      : JSON.stringify(String(value));
    parts.push(`${key} = ${v}`);
  }
  return `{ ${parts.join(', ')} }`;
}
// --- Race Control : 4 préréglages modifiables depuis /race-control.html ---
// L'URL choisie dans AssettoHosting détermine la copie servie. Le fichier Lua
// servi n'est jamais réécrit : les valeurs sont injectées à la volée.
const racePresets = require('./tools/race-control/presets');
const RACE_PRESETS_FILE = process.env.RC_PRESETS_FILE
  ? path.resolve(process.env.RC_PRESETS_FILE)
  : path.join(ROOT,'data','race-control-presets.json');
const racePresetStore = racePresets.createPresetStore({file:RACE_PRESETS_FILE});
// Cache mémoire du source : le fichier ne change qu'au déploiement.
let racePresetSource=null;
function racePresetLua(){
  if(racePresetSource===null)racePresetSource=fs.readFileSync(path.join(ROOT,'csp','rolling_start.lua'),'utf8');
  return racePresetSource;
}
const raceStatusStore=require('./tools/race-control/status').createStatusStore({
  file:process.env.RC_STATUS_FILE?path.resolve(process.env.RC_STATUS_FILE):path.join(ROOT,'data','race-control-status.json')
});
function sendRacePreset(req,res,slot){
  const preset=racePresetStore.get(slot)||{slot,name:'',label:'',config:{}};
  sendRaceScript(req,res,{slot,label:preset.label||preset.name,config:preset.config||{}});
}
// Copie servie du script : emplacement 1-4 (slot) ou événement GDSP Race Control (slot 0).
function sendRaceScript(req,res,{slot=0,label='',config={},track='',layout='',cutLines=''}){
  res.set('Cache-Control','no-cache');
  res.type('text/plain; charset=utf-8');
  try{
    const origin=resolvePublicScriptOrigin(req);
    // Fin du script servi : emplacement, empreinte des réglages et adresse où le
    // script renvoie ce qu'il applique (page « En place »).
    // Pace car fantôme : le site indique le fichier 3D du modèle choisi s'il l'a.
    const pace=config.aiPaceMode==='ghost'?require('./tools/race-control/pace-kn5').findPaceKn5(require('./tools/lib/content-roots').allContentRoots(),config.aiPaceModel):null;
    const pit=config.aiPaceMode==='ghost'&&track?require('./tools/race-control/pace-pit').findPacePit(require('./tools/lib/content-roots').allContentRoots(),track,layout):null;
    const trailer=racePresets.servedTrailer({slot,label,config,
      statusUrl:origin?origin+'/api/race-control/status':'',penaltyUrl:origin?origin+'/api/race-control/penalty':'',pace,pit,cutLines});
    res.send(racePresets.injectOverrides(racePresetLua(),config,{slot,label})+trailer);
  }catch(e){
    console.error('race-control preset: injection impossible —',e.message);
    // Repli utile : le script brut garde ses valeurs par défaut plutôt qu'un 500
    // qui empêcherait le serveur AC de charger le départ lancé.
    res.send(racePresetLua());
  }
}
app.get('/csp/rolling_start.lua',(req,res)=>sendRacePreset(req,res,1));
app.get('/csp/rolling_start/:preset.lua',(req,res)=>{
  const slot=racePresets.slotFromName(req.params.preset);
  if(slot===null)return res.status(404).type('text/plain').send('-- préréglage inconnu (p1 à p4)');
  sendRacePreset(req,res,slot);
});
// Lecture publique : la page Race Control affiche les 4 préréglages sans session.
app.get('/api/race-control/presets',(_req,res)=>{
  res.set('Cache-Control','no-store');
  const store=racePresetStore.read();
  res.json({presets:store.presets.map(({error,...p})=>({...p,configHash:racePresets.configHash(p.config),url:p.slot===1?'/csp/rolling_start.lua':'/csp/rolling_start/p'+p.slot+'.lua',error:error||undefined}))});
});
// Page « En place » : le script envoie ce qu'il applique vraiment (un pilote par
// serveur, toutes les 30 s). Pas de jeton : le script est public, un secret y
// serait lisible par tous. Les données reçues sont validées, bornées et limitées
// à un envoi toutes les 5 s par adresse ; elles restent déclaratives.
app.post('/api/race-control/status',express.text({type:()=>true,limit:'32kb'}),(req,res)=>{
  res.set('Cache-Control','no-store');
  let body=req.body;
  if(typeof body==='string'){try{body=JSON.parse(body)}catch(_){return res.status(400).json({error:'JSON invalide.'})}}
  const result=raceStatusStore.record(body,{ip:String(req.ip||'')});
  if(!result.ok)return res.status(result.status||400).json({error:result.error});
  res.json({ok:true});
});
app.get('/api/race-control/status',(_req,res)=>{
  res.set('Cache-Control','no-store');
  res.json({servers:raceStatusStore.list()});
});
// Journal des pénalités : chaque pilote envoie les siennes. Consultatif : la
// Commission reporte elle-même temps ajoutés et disqualifications.
const racePenaltyJournal=require('./tools/race-control/penalties').createPenaltyJournal({
  file:process.env.RC_PENALTIES_FILE?path.resolve(process.env.RC_PENALTIES_FILE):path.join(ROOT,'data','race-control-penalties.json')
});
app.post('/api/race-control/penalty',express.text({type:()=>true,limit:'32kb'}),(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!racePenaltyJournal.allowRate(req.ip))return res.set('Retry-After','60').status(429).json({error:'Trop d’envois.'});
  let body=req.body;
  if(typeof body==='string'){try{body=JSON.parse(body)}catch(_){return res.status(400).json({error:'JSON invalide.'})}}
  const result=racePenaltyJournal.record(body);
  if(!result.ok)return res.status(400).json({error:result.error});
  res.json({ok:true,added:result.added});
});
app.get('/api/race-control/penalties',(req,res)=>{
  res.set('Cache-Control','no-store');
  res.json({items:racePenaltyJournal.list({limit:Number(req.query.limit)||200})});
});
app.put('/api/race-control/presets/:slot',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  const body=req.body&&typeof req.body==='object'?req.body:{};
  if(body.config!==undefined&&(body.config===null||typeof body.config!=='object'||Array.isArray(body.config))){
    return res.status(400).json({error:'Le champ config doit être un objet clé/valeur.'});
  }
  const result=racePresetStore.save(req.params.slot,{name:body.name,label:body.label,config:body.config});
  if(!result.ok)return res.status(result.status||400).json({error:result.error});
  res.json({preset:{...result.preset,url:result.preset.slot===1?'/csp/rolling_start.lua':'/csp/rolling_start/p'+result.preset.slot+'.lua'},warnings:result.warnings||[]});
});
function resolvePublicScriptOrigin(req){
  const configured=String(process.env.PUBLIC_SITE_URL||'').trim().replace(/\/+$/,'');
  if(configured)return configured;
  const proto=/^https$/i.test(req.protocol)?'https':'http';
  const rawHost=String(req.get('host')||'').split(',')[0].trim();
  const fwdHost=String(req.get('x-forwarded-host')||'').split(',')[0].trim();
  const trustedHost=(fwdHost&&req.hostname&&fwdHost.replace(/:\d+$/,'').toLowerCase()===String(req.hostname).toLowerCase())?fwdHost:rawHost;
  if(!/^(?:\[[a-fA-F0-9:]+\]|[a-zA-Z0-9.-]+)(?::\d{1,5})?$/.test(trustedHost))return '';
  return `${proto}://${trustedHost}`;
}
// Le script CSP est servi ici pour que le serveur AC n'ait qu'une seule URL à
// déclarer, et pour que le jeton ne soit pas écrit en clair dans le dépôt.
app.get('/csp/telemetry.lua',(req,res)=>{
  res.set('Cache-Control','no-store');
  res.type('text/plain; charset=utf-8');
  const file=path.join(ROOT,'csp','gdsp_telemetry.lua');
  fs.readFile(file,'utf8',(err,src)=>{
    if(err)return res.status(404).send('-- script absent');
    const origin=resolvePublicScriptOrigin(req);
    const injected={
      // L'URL est déduite de la requête : le script marche donc aussi bien sur
      // l'hébergeur qu'en local, sans paramètre à écrire à la main.
      url:origin?origin+'/api/telemetry/push':'',
      token:telemetryToken(),
      campaign:String(process.env.TELEMETRY_CAMPAIGN||'campagne'),
      intervalSec:Number(process.env.TELEMETRY_INTERVAL_SEC||5)||5
    };
    // Guid du pilote : illisible dans l'API CSP (en jeu, TOUS les champs
    // candidats de car/sim lèvent — voir « champs refusés » à l'écran). La
    // substitution documentée {SteamID} dans l'URL du script est la source
    // fiable : le serveur de jeu écrit
    //   SCRIPT = '…/csp/telemetry.lua?guid={SteamID}'
    // et CSP remplace avant de télécharger. Le circuit peut passer par là
    // aussi. Valeurs strictement validées avant injection : rien d'arbitraire
    // ne doit entrer dans le script servi.
    const qGuid=String(req.query.guid||'').trim();
    if(/^\d{6,32}$/.test(qGuid))injected.guid=qGuid;
    const qTrack=String(req.query.track||'').trim();
    if(/^[a-zA-Z0-9_-]{1,64}$/.test(qTrack))injected.track=qTrack;
    const head='-- GDSP télémétrie — copie servie par le site le '+new Date().toISOString().slice(0,10)+'\n';
    // Cette table est du LUA, pas du JSON : `{ url = "…" }`, jamais `{"url":"…"}`.
    // Une seule faute de syntaxe ici et CSP rejette le script ENTIER
    // (« Failed to parse … '}' expected near ':' ») : plus de télémétrie du tout,
    // sans message d'erreur côté pilote.
    res.send(head+src+`\n__GDSP_TELEMETRY__ = ${luaTable(injected)}\n`);
  });
});
app.post('/api/telemetry/push', express.text({type:()=>true,limit:telemetryGuard.BODY_LIMIT}), async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!telemetryEnabled())return res.status(503).json({error:'Télémétrie désactivée sur ce site.'});
  const expected=telemetryToken();
  if(expected){
    const given=String(req.get('X-Telemetry-Token')||req.query.token||'').trim();
    if(!safeEqual(given,expected))return res.status(401).json({error:'Jeton de télémétrie invalide.'});
  }else if(String(process.env.TELEMETRY_ALLOW_OPEN||'')!=='1'){
    // Sans jeton et sans autorisation explicite, on refuse : des chiffres
    // anonymes pourrissent un BoP sans qu'on sache d'où ils viennent.
    return res.status(503).json({error:'TELEMETRY_TOKEN non configuré sur ce site.'});
  }
  // Le POST « nu » de CSP part sans AUCUN en-tête custom : pas de
  // Content-Type JSON, le corps arrive ici en texte brut et on le décode
  // soi-même. (Avec Content-Type JSON, express.json() a déjà consommé le
  // corps — drapeau _body — et ce middleware ne rejoue rien.)
  let payload=req.body;
  if(typeof payload==='string'){
    const raw=payload.replace(/^\uFEFF/,'').trim();
    if(!raw)return res.status(400).json({error:'corps absent'});
    try{payload=JSON.parse(raw)}catch(e){return res.status(400).json({error:'corps JSON illisible'})}
  }
  const envelopeError=telemetryGuard.validateEnvelope(payload);
  if(envelopeError)return res.status(400).json({error:envelopeError,code:'telemetry-invalid-payload'});
  try{
    const service=await getTelemetry();
    // Canal de retour CSP : le client envoie un battement toutes les quelques
    // secondes. Une capacité de session distincte protège les échanges après
    // enregistrement, mais le jeton global public ne prouve pas l'identité.
    if(payload && payload.kind==='measurement-poll'){
      const command=await service.pollPitMeasurement(payload);
      return res.type('text/plain; charset=utf-8').send(command);
    }
    const result=await service.ingest(payload);
    if(!result.ok)return res.status(400).json(result);
    res.json({ok:true,added:result.added,duplicates:result.duplicates,skipped:result.skipped||0,sessionId:result.sessionId});
  }catch(e){
    console.error('télémétrie: envoi refusé —',e.message);
    // Base muette : indisponibilité temporaire, pas un bug du payload.
    res.status(e.code==='GDSP_TELEMETRY_TIMEOUT'?503:500).json({error:e.message});
  }
});
app.get('/api/telemetry/catalog', async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await telemetryAdmin(req,res)))return undefined;
  try{
    const service=await getTelemetry();
    res.json({enabled:telemetryEnabled(),...await service.catalog()});
  }catch(e){res.status(503).json({error:e.message})}
});
app.get('/api/telemetry/summary', async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await telemetryAdmin(req,res)))return undefined;
  try{
    const service=await getTelemetry();
    const filters=telemetryFilters(req.query);
    const summary=await service.summary(filters);
    // En mode automatique, le circuit affiché vient de la séance télémétrique
    // la plus récente, pas de la première voiture (qui peut être la plus rapide
    // sur une ancienne piste). Un filtre explicite reste prioritaire.
    const recentSessions=await service.listSessions();
    const configSpecified=Object.prototype.hasOwnProperty.call(req.query,'trackConfig')||filters.trackConfig!=null;
    const detectedSession=recentSessions.find(session=>
      (!filters.track||session.track===filters.track)
      && (!configSpecified||(session.trackConfig||null)===(filters.trackConfig||null))
      && (!filters.campaign||session.campaign===filters.campaign)
      && (!filters.serverName||session.serverName===filters.serverName))||null;
    const fallbackCar=summary.cars.find(car=>
      (!filters.track||car.track===filters.track)
      && (!configSpecified||(car.trackConfig||null)===(filters.trackConfig||null)))||null;
    const track=filters.track||(detectedSession&&detectedSession.track)||(fallbackCar&&fallbackCar.track)||undefined;
    const trackConfig=configSpecified
      ? filters.trackConfig||null
      : detectedSession&&detectedSession.track===track
        ? detectedSession.trackConfig||null
        : fallbackCar&&fallbackCar.track===track
          ? fallbackCar.trackConfig||null
          : null;
    const pitContext=track?{
      track,
      trackConfig,
      source:detectedSession&&detectedSession.track===track?'derniere-seance':'donnees-enregistrees',
      startedAt:detectedSession&&detectedSession.track===track?detectedSession.startedAt:null,
      sessionId:detectedSession&&detectedSession.track===track?detectedSession.id:null
    }:null;
    res.json({...summary,pitContext,pitProfile:await service.pitProfile(track,trackConfig)});
  }catch(e){res.status(503).json({error:e.message})}
});
app.get('/api/telemetry/report', async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await telemetryAdmin(req,res)))return undefined;
  try{
    const service=await getTelemetry();
    const filters=telemetryFilters(req.query);
    const report=await service.report(filters,{campaign:req.query.campaign});
    const format=String(req.query.format||'csv').toLowerCase();
    const base=`bop-${req.query.campaign||'telemetrie'}-${new Date().toISOString().slice(0,10)}`;
    if(format==='html'){
      res.set('Content-Disposition',`inline; filename="${base}.html"`);
      return res.type('text/html; charset=utf-8').send(report.files.html);
    }
    if(format==='md'||format==='markdown'){
      res.set('Content-Disposition',`attachment; filename="${base}.md"`);
      return res.type('text/markdown; charset=utf-8').send(report.files.markdown);
    }
    res.set('Content-Disposition',`attachment; filename="${base}.csv"`);
    res.type('text/csv; charset=utf-8').send(report.files.csv);
  }catch(e){res.status(503).json({error:e.message})}
});
// Gestion des séances enregistrées (page /telemetry) : corriger un circuit
// mal enregistré (config périmée avant la lecture jeu), nettoyer un essai
// raté. Admin uniquement : ces mains là touchent aux données de tout le monde.
app.get('/api/telemetry/sessions', async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await telemetryAdmin(req,res)))return undefined;
  try{
    const service=await getTelemetry();
    const all=await service.listSessions();
    const server=String(req.query.serverName||'');
    res.json({sessions:server?all.filter(s=>s.serverName===server):all});
  }catch(e){res.status(503).json({error:e.message})}
});
app.patch('/api/telemetry/sessions/:id', async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await telemetryAdmin(req,res)))return undefined;
  try{
    const service=await getTelemetry();
    const result=await service.updateSession(req.params.id,req.body||{});
    if(!result.ok)return res.status(400).json({error:result.error});
    res.json(result);
  }catch(e){res.status(503).json({error:e.message})}
});
app.delete('/api/telemetry/sessions/:id', async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await telemetryAdmin(req,res)))return undefined;
  try{
    const service=await getTelemetry();
    const result=await service.deleteSession(req.params.id);
    if(!result.ok)return res.status(404).json({error:result.error});
    res.json(result);
  }catch(e){res.status(503).json({error:e.message})}
});
app.put('/api/telemetry/pit-profile', async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await telemetryAdmin(req,res)))return undefined;
  const track=String((req.body&&req.body.track)||'').trim();
  if(!track)return res.status(400).json({error:'Indique le circuit.'});
  try{
    const service=await getTelemetry();
    const saved=await service.savePitProfile(track,req.body||{});
    res.json({ok:true,pitProfile:saved});
  }catch(e){res.status(400).json({error:e.message})}
});
app.get('/api/telemetry/measurement-clients', async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await telemetryAdmin(req,res)))return undefined;
  try{
    const service=await getTelemetry();
    res.json({clients:service.measurementClientList()});
  }catch(e){res.status(503).json({error:e.message})}
});
app.post('/api/telemetry/measurements', async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await telemetryAdmin(req,res)))return undefined;
  try{
    const service=await getTelemetry();
    const result=service.startPitMeasurement(req.body||{});
    if(!result.ok)return res.status(400).json({error:result.error});
    res.status(202).json(result);
  }catch(e){res.status(503).json({error:e.message})}
});
app.get('/api/telemetry/measurements/:id', async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!(await telemetryAdmin(req,res)))return undefined;
  try{
    const service=await getTelemetry();
    const measurement=service.pitMeasurement(req.params.id);
    if(!measurement)return res.status(404).json({error:'Mesure inconnue.'});
    res.json({measurement});
  }catch(e){res.status(503).json({error:e.message})}
});
app.get('/telemetry',(req,res)=>res.sendFile(path.join(ROOT,'telemetry.html')));
app.get('/telemetry.html',(req,res)=>res.redirect(301,'/telemetry'+(req.originalUrl.includes('?')?req.originalUrl.slice(req.originalUrl.indexOf('?')):'')));

// --- ÉVÉNEMENTS : servis ici (EVENTS_SOURCE=local, le défaut) ---------------
// Ces routes sont déclarées AVANT le proxy : elles gagnent. Avec
// EVENTS_SOURCE=backend, le proxy reprend la main et l'ancien service répond —
// c'est le retour en arrière en une variable d'environnement, sans redéploiement
// de code.
if(eventsSource()==='local'){
  eventsApi.mountEventRoutes(app,{getStore:getEventsStore,authorizeAhServer:server=>ahClient.authorize(server,true)});
}

// Catalogue et import des mods du PC hébergeant Node : lecture seule, administrateurs.
const localMods = require('./tools/lib/local-mods');
const localModRoots = localMods.configuredRoots();
const authorizeLocalMods = async(req,res)=>{
  const status=await verifyAdminDetail(req);
  if(status==='ok')return true;
  res.status(status==='denied'?401:503).json({error:status==='denied'?'Connexion administrateur requise.':'Vérification administrateur indisponible.'});
  return false;
};
app.post('/api/admin/cars/import-liveries',async(req,res)=>{
  if(!await authorizeLocalMods(req,res))return;
  const id=req.body?.id;
  if(!require('./tools/lib/local-circuits').safeSegment(id))return res.status(400).json({error:'Identifiant de voiture invalide.'});
  try{
    const modPreviews=require('./tools/lib/mod-previews');
    const [liveries,logo]=await Promise.all([
      modPreviews.importLiveries(localModRoots,id),
      modPreviews.importCarLogo(localModRoots,id)
    ]);
    res.json({liveries,logo});
  }
  catch{res.status(500).json({error:'Lecture des aperçus de livrées impossible.'});}
});
localMods.mountLocalMods(app,{roots:localModRoots,authorize:authorizeLocalMods});
require('./tools/lib/local-circuits').mountLocalCircuitImport(app,{
  roots:localModRoots,
  authorize:authorizeLocalMods
});

// Pont consultatif cleanliness.lua → Commission (/admin) : lecture seule pour
// les commissaires, sans aucune écriture dans les événements ni dans le Global.
const cleanlinessAdvisory = require('./tools/lib/cleanliness-advisory').createCleanlinessAdvisoryStore({
  filePath: process.env.CLEANLINESS_ADVISORY_FILE ? path.resolve(process.env.CLEANLINESS_ADVISORY_FILE) : path.join(ROOT, 'data', 'cleanliness-advisory.json')
});
function cleanlinessToken(){
  const explicit = String(process.env.CLEANLINESS_TOKEN || '').trim();
  if (explicit) return explicit;
  const tel = String(process.env.TELEMETRY_TOKEN || '').trim();
  if (!tel) return '';
  // Séparation cryptographique : ne jamais réutiliser ni exposer TELEMETRY_TOKEN brut sur un autre service.
  return require('crypto').createHmac('sha256', tel).update('gdsp-cleanliness-v1').digest('hex').slice(0, 32);
}
app.post('/api/cleanliness/push', express.text({type:()=>true,limit:'64kb'}), (req,res)=>{
  res.set('Cache-Control','no-store');
  if(!cleanlinessAdvisory.allowRate(req.ip||req.socket?.remoteAddress))return res.set('Retry-After','60').status(429).json({error:'Trop de signalements consultatifs.',code:'cleanliness-rate-limited'});
  const expected=cleanlinessToken();
  if(expected){
    const given=String(req.get('X-Cleanliness-Token')||req.query.token||'').trim();
    if(!safeEqual(given,expected))return res.status(401).json({error:'Jeton de propreté invalide.'});
  }else if(String(process.env.CLEANLINESS_ALLOW_OPEN||'')!=='1'){
    return res.status(503).json({error:'CLEANLINESS_TOKEN (ou TELEMETRY_TOKEN pour dérivation dédiée) non configuré sur ce site.'});
  }
  let payload=req.body;
  if(typeof payload==='string'){
    const raw=payload.replace(/^\uFEFF/,'').trim();
    if(!raw)return res.status(400).json({error:'corps absent'});
    try{payload=JSON.parse(raw);}catch(_){return res.status(400).json({error:'corps JSON illisible'});}
  }
  const result=cleanlinessAdvisory.record(payload);
  if(!result.ok)return res.status(400).json({error:result.error});
  res.json({ok:true,duplicate:result.duplicate,advisoryOnly:true});
});
app.get('/api/admin/cleanliness-advisory', async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!await authorizeLocalMods(req,res))return;
  res.json(cleanlinessAdvisory.list({track:req.query.track,serverName:req.query.serverName,limit:req.query.limit}));
});
app.delete('/api/admin/cleanliness-advisory', async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!await authorizeLocalMods(req,res))return;
  res.json(cleanlinessAdvisory.clear());
});

// --- Commission de course (suivi Championnat & Global, portails Commissaire & Pilote) ---
const commissionStoreLib = require('./tools/commission/store');
const commissionApi = require('./tools/commission/api');
let commissionStorePromise = null;
function getCommissionStore(){
  if(!commissionStorePromise){
    commissionStorePromise = commissionStoreLib.openCommissionStore().catch(err=>{
      console.error('commission: stockage indisponible —', err.message);
      commissionStorePromise = null;
      throw err;
    });
  }
  return commissionStorePromise;
}
async function loadCommissionFullEvents(){
  if(eventsSource()==='backend'){
    const catRes=await fetch(new URL('/api/events',BACKEND_URL),{signal:AbortSignal.timeout(15000),redirect:'error'});
    if(!catRes.ok)throw Error('Impossible de lister les événements distants.');
    const cat=await catRes.json();
    const items=Array.isArray(cat.events)?cat.events:[];
    return Promise.all(items.map(async it=>{
      const evRes=await fetch(new URL('/api/events/'+encodeURIComponent(it.slug),BACKEND_URL),{signal:AbortSignal.timeout(20000),redirect:'error'});
      if(!evRes.ok)throw Error('Impossible de lire '+it.slug);
      return evRes.json();
    }));
  }
  const store=await getEventsStore();
  if(!store)throw Error('Base PostgreSQL des événements non configurée.');
  const items=await store.list();
  const loaded=await Promise.all(items.map(it=>store.get(it.slug)));
  return loaded.filter(Boolean);
}
async function saveCommissionEventData(slug, evData, user){
  if(eventsSource()==='backend'){
    const token=eventsApi.signAdminToken(user||'commission');
    const upRes=await fetch(new URL('/api/events/'+encodeURIComponent(slug)+'/data',BACKEND_URL),{
      method:'POST',
      headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},
      body:JSON.stringify(evData),
      signal:AbortSignal.timeout(25000),
      redirect:'error'
    });
    if(!upRes.ok)throw Error('Sauvegarde événement distante refusée (HTTP '+upRes.status+').');
    return upRes.json().catch(()=>({ok:true}));
  }
  const store=await getEventsStore();
  if(!store)throw Error('Base PostgreSQL des événements non configurée.');
  const saved=await store.saveData(slug, evData, user||'commission');
  if(!saved)throw Error('Événement introuvable lors de la synchronisation du classement.');
  return saved;
}
commissionApi.mountCommissionRoutes(app, {
  getCommissionStore,
  loadFullEvents: loadCommissionFullEvents,
  saveEventData: saveCommissionEventData,
  checkAdminAuth
});
app.get('/commission',(_req,res)=>{res.set('Cache-Control','no-cache');res.sendFile(path.join(ROOT,'commission.html'));});
app.get('/commission.html',(req,res)=>res.redirect(301,'/commission'+(req.originalUrl.includes('?')?req.originalUrl.slice(req.originalUrl.indexOf('?')):'')));

// Sauvegarde complète en 1 clic depuis /admin (tous les événements + exclusions Global).
app.get('/api/admin/full-backup', async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!await authorizeLocalMods(req,res))return;
  try{
    let fullEvents=[];
    if(eventsSource()==='backend'){
      const catRes=await fetch(new URL('/api/events',BACKEND_URL),{signal:AbortSignal.timeout(15000),redirect:'error'});
      if(!catRes.ok)throw Error('Impossible de lister les événements distants.');
      const cat=await catRes.json();
      const items=Array.isArray(cat.events)?cat.events:[];
      fullEvents=await Promise.all(items.map(async it=>{
        const evRes=await fetch(new URL('/api/events/'+encodeURIComponent(it.slug),BACKEND_URL),{signal:AbortSignal.timeout(20000),redirect:'error'});
        if(!evRes.ok)throw Error('Impossible de lire '+it.slug);
        return evRes.json();
      }));
    }else{
      const store=await getEventsStore();
      if(!store)return res.status(503).json({error:'Base PostgreSQL des événements non configurée sur ce serveur.'});
      const items=await store.list();
      fullEvents=await Promise.all(items.map(async it=>{
        const ev=await store.get(it.slug);
        if(!ev)throw Error('Événement introuvable pendant la sauvegarde : '+it.slug);
        return ev;
      }));
    }
    const exclusions=readGlobalExc();
    let commissionBackup=null;
    try{const cs=await getCommissionStore();if(cs)commissionBackup=await cs.exportBackup();}catch(_){}
    const createdAt=new Date().toISOString();
    const stamp=createdAt.slice(0,10);
    const archive={
      format:'gdsp-full-backup-v1',
      createdAt,
      source:eventsSource(),
      eventsCount:fullEvents.length,
      events:fullEvents,
      globalExclusions:{ids:exclusions},
      globalDrivers:(()=>{try{return readGlobalDrivers().drivers}catch(_){return null}})(),
      layoutSettings:(()=>{try{return readLayoutSettings().settings}catch(_){return null}})(),
      cleanlinessAdvisory:cleanlinessAdvisory.list({limit:500}),
      commission:commissionBackup
    };
    res.set('Content-Disposition',`attachment; filename="gdsp-sauvegarde-complete-${stamp}.json"`);
    res.type('application/json; charset=utf-8').send(JSON.stringify(archive,null,2));
  }catch(e){
    console.error('full-backup:',e.message);
    res.status(503).json({error:'Sauvegarde complète indisponible : '+e.message});
  }
});

app.get('/api/health',async(_req,res)=>{
  let timer;
  try{
    const check=(async()=>{
      if(eventsSource()==='backend'){
        const response=await fetch(new URL('/api/events',BACKEND_URL),{signal:AbortSignal.timeout(4000),redirect:'error'});
        if(!response.ok){if(response.body)await response.body.cancel();throw Error('remote-unavailable');}
        const data=await response.json();
        if(!Array.isArray(data.events))throw Error('remote-invalid');
      }else{
        const store=await getEventsStore();if(!store)throw Error('not-configured');
        await store.pool.query('SELECT 1');
      }
    })();
    await Promise.race([check,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),5000)})]);
    res.json({ok:true,service:'gdsp',events:{source:eventsSource(),status:'available'},live:{enabled:liveTimingEnabled(),note:'Un serveur de course absent ne signifie pas que le site est en panne.'}});
  }catch(e){res.set('Retry-After','30');res.status(503).json({ok:false,service:'gdsp',events:{source:eventsSource(),status:e.message==='not-configured'?'not-configured':'unavailable'},error:'Service événements indisponible. Vérifier la configuration et la base sur le PC serveur.'});}
  finally{clearTimeout(timer);}
});
app.get('/api/state',(_req,res)=>res.status(410).json({error:'Ancienne route retirée. Utiliser /api/events ou /api/championship.',code:'retired-endpoint'}));
app.all('/api/save-championship',(req,res,next)=>{if(req.method==='POST'&&eventsSource()==='backend')return next();res.set('Allow','POST').status(405).json({error:'Utiliser POST pour enregistrer le championnat.'});});
// --- Replays Assetto Corsa locaux ---
// Les replays restent sur le disque de la machine qui héberge CE serveur.
// Sur Windows, configurer REPLAY_DIR=E:\\gdspreplay dans l'environnement.
const REPLAY_DIR = path.resolve(process.env.REPLAY_DIR || (process.platform === 'win32' ? 'E:\\gdspreplay' : path.join(ROOT,'data','replays')));
const REPLAY_SETTINGS_FILE = path.join(ROOT,'data','replays-settings.json');
const multer = require('multer');
const replayUpload = multer({
  storage: multer.diskStorage({
    destination(_req,_file,cb){fs.promises.mkdir(REPLAY_DIR,{recursive:true}).then(()=>cb(null,REPLAY_DIR),cb)},
    filename(_req,_file,cb){cb(null,`.upload-${require('crypto').randomUUID()}.tmp`)}
  }),
  limits:{fileSize:Number(process.env.REPLAY_MAX_UPLOAD_BYTES||2147483648),files:1}
});
function replaySetting(){
  try { const s=JSON.parse(fs.readFileSync(REPLAY_SETTINGS_FILE,'utf8')); return {enabled:s.enabled===true}; }
  catch(_){ return {enabled:false}; }
}
function replayFilenameSafe(name){return typeof name==='string' && /^[a-zA-Z0-9][a-zA-Z0-9 _().-]{0,180}\.acreplay$/i.test(name);}
app.get('/api/replays',async(_req,res)=>{
  const setting=replaySetting();
  res.set('Cache-Control','no-store');
  try{
    const entries=await fs.promises.readdir(REPLAY_DIR,{withFileTypes:true});
    const files=[];
    for(const entry of entries){
      if(!entry.isFile()||!replayFilenameSafe(entry.name))continue;
      const full=path.join(REPLAY_DIR,entry.name);
      const st=await fs.promises.stat(full);
      files.push({name:entry.name,size:st.size,modified:st.mtime.toISOString(),url:'/api/replays/'+encodeURIComponent(entry.name)});
    }
    files.sort((a,b)=>b.modified.localeCompare(a.modified));
    res.json({enabled:setting.enabled,files:files.slice(0,500)});
  }catch(err){
    if(err.code==='ENOENT')return res.json({enabled:setting.enabled,files:[],warning:'Dossier de replays introuvable sur le serveur.'});
    console.error('Replay listing failed:',err.message);res.status(500).json({error:'Impossible de lire le dossier des replays.'});
  }
});
app.get('/api/replays/:name',async(req,res)=>{
  let name;try{name=decodeURIComponent(req.params.name)}catch(_){return res.sendStatus(400)}
  if(!replayFilenameSafe(name))return res.sendStatus(404);
  const full=path.join(REPLAY_DIR,name);
  try{
    const st=await fs.promises.lstat(full);
    if(!st.isFile()||st.isSymbolicLink())return res.sendStatus(404);
    res.set('Cache-Control','private, no-store');res.type('application/octet-stream');
    res.download(full,name);
  }catch(_){res.sendStatus(404)}
});
// Positions des voitures extraites des replays (.acreplay) : replay de la course sur la
// carte de l'onglet Circuit. Fichier dérivé construit à la demande (ou juste après l'envoi).
const replayPositions=require('./tools/lib/replay-positions').mountReplayPositions(app,{dir:REPLAY_DIR,roots:localModRoots});
app.get('/api/admin/replays/settings',async(req,res)=>{
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  res.set('Cache-Control','no-store').json({...replaySetting(),directory:REPLAY_DIR});
});
app.put('/api/admin/replays/settings',async(req,res)=>{
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  if(!req.body||typeof req.body.enabled!=='boolean')return res.status(400).json({error:'Le champ enabled doit être booléen.'});
  try{
    await fs.promises.mkdir(path.dirname(REPLAY_SETTINGS_FILE),{recursive:true});
    await fs.promises.writeFile(REPLAY_SETTINGS_FILE,JSON.stringify({enabled:req.body.enabled,updatedAt:new Date().toISOString()},null,2)+'\n',{mode:0o600});
    res.set('Cache-Control','no-store').json({enabled:req.body.enabled,directory:REPLAY_DIR});
  }catch(err){console.error('Replay settings save failed:',err.message);res.status(500).json({error:'Impossible d’enregistrer le réglage.'})}
});
// Un envoi refusé (plafond, coupure) ne doit laisser aucun fichier temporaire :
// ils s'accumuleraient dans REPLAY_DIR, hors de la liste publique mais sur le
// disque du serveur. Seuls les noms `.upload-<uuid>.tmp` de cet envoi partent.
async function removeReplayTempUploads(req){
  const candidate=req&&req.file&&req.file.path?req.file.path:null;
  const all=[];
  if(candidate)all.push(candidate);
  try{
    const entries=await fs.promises.readdir(REPLAY_DIR,{withFileTypes:true});
    for(const entry of entries){
      if(entry.isFile()&&/^\.upload-[0-9a-f-]{36}\.tmp$/i.test(entry.name))all.push(path.join(REPLAY_DIR,entry.name));
    }
  }catch(_){}
  for(const file of all){try{await fs.promises.unlink(file)}catch(_){}}
}
app.post('/api/admin/replays/upload',async(req,res,next)=>{
  if(!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
  if(!replaySetting().enabled)return res.status(409).json({error:'Les nouveaux envois de replays sont désactivés.'});
  replayUpload.single('replay')(req,res,async err=>{
    if(err){
      // Même fuite que pour les vidéos : un replay trop gros refusé par multer
      // laissait son `.upload-*.tmp` dans REPLAY_DIR.
      await removeReplayTempUploads(req);
      const status=err.code==='LIMIT_FILE_SIZE'?413:400;
      return res.status(status).json({error:err.message||'Envoi du replay impossible.'});
    }
    if(!req.file)return res.status(400).json({error:'Choisis un fichier .acreplay.'});
    try{
      const slug=String(req.body?.eventSlug||''),round=Number(req.body?.round),course=Number(req.body?.course);
      if(!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,100}$/.test(slug)||!Number.isInteger(round)||round<1||round>99||!Number.isInteger(course)||course<1||course>10)return res.status(400).json({error:'Événement, manche ou course invalide.'});
      const name=`${slug}-m${round}-course-${course}.acreplay`;
      if(!replayFilenameSafe(name)||String(req.file.originalname)!==name)return res.status(400).json({error:'Le nom de replay ne correspond pas aux informations choisies.'});
      const target=path.join(REPLAY_DIR,name);
      try{const old=await fs.promises.lstat(target);if(!old.isFile()||old.isSymbolicLink())return res.status(409).json({error:'La cible de replay est invalide.'})}catch(e){if(e.code!=='ENOENT')throw e}
      await fs.promises.copyFile(req.file.path,target);
      // Analyse en arrière-plan : les positions seront prêtes avant la première visite de l'onglet Circuit.
      replayPositions.build(name).catch(e=>console.error('Replay positions build failed:',e.message));
      res.status(201).json({ok:true,name,size:req.file.size});
    }catch(e){console.error('Replay upload failed:',e.message);if(!res.headersSent)res.status(500).json({error:'Impossible d’enregistrer le replay.'})}
    finally{await fs.promises.unlink(req.file.path).catch(()=>{})}
  });
});
app.get('/replays',(_req,res)=>{res.set('X-Robots-Tag','noindex, follow').set('Cache-Control','no-store').sendFile(path.join(ROOT,'replays.html'));});
// --- Vidéos de course (MP4) : onglet Replay des événements, une vidéo par course ---
// Même convention de nommage que les replays (`<slug>-m<manche>-course-<course>.mp4`),
// fichiers gardés hors du JSON de l'événement. Dossier : VIDEO_DIR sur le PC
// serveur (Windows : E:\gdspvideo par défaut), plafond : VIDEO_MAX_UPLOAD_BYTES.
const eventVideos=require('./tools/lib/event-videos').createEventVideos({
  dir:process.env.VIDEO_DIR||(process.platform==='win32'?'E:\\gdspvideo':path.join(ROOT,'data','videos')),
  maxUploadBytes:process.env.VIDEO_MAX_UPLOAD_BYTES
});
eventVideos.mount(app,{verifyAdmin});
app.all('/api/*', async(req,res)=>{
  if(eventsSource()==='backend'){
    if(!['GET','HEAD','OPTIONS'].includes(req.method)&&!(req.method==='POST'&&req.path==='/api/admin/login')&&!(await verifyAdmin(req)))return res.status(401).json({error:'Connexion administrateur requise.'});
    return proxyRequest(req,res);
  }
  // Pas de repli implicite sur un hébergement retiré ou suspendu.
  if(!['GET','HEAD','OPTIONS'].includes(req.method)&&!checkAdminAuth(req))return res.status(401).json({error:'Connexion administrateur requise.'});
  res.status(404).json({error:'Route API locale inconnue.',code:'unknown-endpoint'});
});
app.use(require('./tools/lib/web-security').apiErrors);

function tryParse(s){try{return JSON.parse(s)}catch(e){return s}}

// Point d'entrée HTML
const INDEX_PATH = path.join(ROOT, 'index.html');
// Gardée en mémoire et relue seulement si index.html change (mise à jour du
// site sans redémarrage) : plus de lecture disque à chaque visite.
let indexCache={mtimeMs:-1,size:-1,html:''};
function getIndex() {
  const stat=fs.statSync(INDEX_PATH);
  if(stat.mtimeMs!==indexCache.mtimeMs||stat.size!==indexCache.size){
    const html=fs.readFileSync(INDEX_PATH, 'utf8')
      .replace(/window\.GDSP_API_URL\s*=\s*window\.GDSP_API_URL\s*\|\|\s*"[^"]*"/g,
               `window.GDSP_API_URL=window.GDSP_API_URL||""`);
    indexCache={mtimeMs:stat.mtimeMs,size:stat.size,html};
  }
  return indexCache.html;
}
const seo = require('./seo');
// Production origin; PUBLIC_SITE_URL can override it when migrating to a custom domain.
const PUBLIC_SITE_URL = seo.siteOrigin(process.env.PUBLIC_SITE_URL || seo.DEFAULT_SITE_URL);
const publicJsonCache = new Map();
/**
 * Lecture JSON pour le rendu serveur (accueil, page événement, sitemap).
 *
 * En source locale, on interroge la base : le site n'a plus besoin d'un second
 * service pour afficher son propre catalogue. Le mode backend est explicite ;
 * une base locale absente ou en panne ne provoque pas un changement de source.
 */
async function publicJson(apiPath) {
  const cached = publicJsonCache.get(apiPath);
  if (cached && cached.until > Date.now()) return cached.value;
  const value = eventsSource()==='local'?await publicJsonLocal(apiPath):await publicJsonRemote(apiPath);
  publicJsonCache.set(apiPath, { value, until: Date.now() + 60000 });
  return value;
}

/** Catalogue et fiche événement, lus directement dans la base locale. */
async function publicJsonLocal(apiPath) {
  const store = await getEventsStore();
  if (!store) throw new Error('aucune base configurée');
  const match = /^\/api\/events(?:\/([^/?]+))?/.exec(apiPath);
  if (!match) throw new Error('route inconnue en local : ' + apiPath);
  if (match[1]) {
    const event = await store.get(decodeURIComponent(match[1]));
    if (!event) {
      const err = new Error('Not found');
      err.status = 404;
      throw err;
    }
    return event;
  }
  return { events: await store.list() };
}

async function publicJsonRemote(apiPath) {
  const url = new URL(apiPath, BACKEND_URL);
  const value = await new Promise((resolve,reject) => {
    const req = (url.protocol==='https:'?https:http).get(url,{timeout:10000},response=>{
      const parts=[];
      response.on('data',part=>parts.push(part));
      response.on('error',reject);
      response.on('end',()=>{
        if(response.statusCode===404){const err=new Error('Not found');err.status=404;return reject(err)}
        if(response.statusCode!==200)return reject(new Error('Backend unavailable'));
        try{resolve(JSON.parse(Buffer.concat(parts).toString('utf8')))}catch(err){reject(err)}
      });
    });
    req.on('timeout',()=>req.destroy(new Error('Backend timeout')));
    req.on('error',reject);
  });
  return value;
}
function sendPublicPage(res, options) {
  res.set('Cache-Control','no-cache');
  res.type('html').send(seo.renderPage(getIndex(), options));
}
function publicFailure(res,error) {
  const status=error.status===404?404:503;
  res.set('Cache-Control','no-store');
  if(status===503)res.set('Retry-After','60');
  res.status(status).type('html').send(seo.renderPage(getIndex(),{
    title:status===404?'Événement introuvable | GDSP':'GDSP — temporairement indisponible',
    description:'Gentlemen Drivers Project',noindex:true,interactive:false,
    content:`<div class="panel"><h1>${status===404?'Événement introuvable':'Chargement temporairement indisponible'}</h1><p>Réessayez dans quelques instants.</p><a href="/">Accueil GDSP</a></div>`
  }));
}
// Une seule URL pour l'accueil ; destination relative fixe, sans redirection externe.
app.get('/index.html',(req,res)=>res.redirect(301,'/'+(req.originalUrl.includes('?')?req.originalUrl.slice(req.originalUrl.indexOf('?')):'')));
app.get('/', async (_req,res)=>{
  try {
    const result=await publicJson('/api/events');
    const events=filterPublicCatalogEvents(result.events);
    sendPublicPage(res,{title:'GDSP — Open et championnat Assetto Corsa historique & vintage',description:'GDSP : open et championnat Assetto Corsa, simracing historique et vintage. Retrouvez les calendriers, résultats et classements.',content:seo.homeContent(events),canonical:PUBLIC_SITE_URL?PUBLIC_SITE_URL+'/':null});
  }catch(error){publicFailure(res,error)}
});
// Calendriers .ics : abonnement aux manches depuis Google Agenda, Android, iPhone ou Outlook.
const icsCalendar=require('./tools/lib/ics-calendar');
function sendIcs(res,filename,body){
  res.set('Cache-Control','public, max-age=900');
  res.set('Content-Disposition','inline; filename="'+filename+'"');
  res.type('text/calendar; charset=utf-8').send(body);
}
app.get('/evenements/:slug/calendrier.ics',async(req,res)=>{
  try {
    const ev=await publicJson('/api/events/'+encodeURIComponent(req.params.slug));
    if(!ev||!ev.slug||!ev.name||filterPublicCatalogEvents([ev]).length===0){const err=new Error('Not found');err.status=404;throw err;}
    sendIcs(res,'gdsp-'+String(ev.slug).replace(/[^a-z0-9-]+/gi,'-')+'.ics',icsCalendar.buildEventCalendar(ev,{origin:PUBLIC_SITE_URL}));
  }catch(error){
    res.set('Cache-Control','no-store');
    if(error.status===404)return res.status(404).type('text').send('Événement introuvable.');
    res.set('Retry-After','60');res.status(503).type('text').send('Calendrier temporairement indisponible.');
  }
});
app.get('/calendrier.ics',async(_req,res)=>{
  try {
    const result=await publicJson('/api/events');
    if(!Array.isArray(result.events))throw new Error('Invalid event catalog');
    const visible=filterPublicCatalogEvents(result.events).filter(ev=>ev.kind!=='archive');
    const full=[];
    for(const ev of visible){
      try{full.push(await publicJson('/api/events/'+encodeURIComponent(ev.slug)));}
      catch(error){if(error.status!==404)throw error;}
    }
    sendIcs(res,'gdsp-calendrier.ics',icsCalendar.buildGlobalCalendar(full,{origin:PUBLIC_SITE_URL}));
  }catch(_error){
    res.set('Cache-Control','no-store');res.set('Retry-After','60');
    res.status(503).type('text').send('Calendrier temporairement indisponible.');
  }
});
app.get(['/evenements/:slug','/evenements/:slug/circuit','/evenements/:slug/voiture','/evenements/:slug/replay','/evenements/:slug/galerie'],async(req,res)=>{
  try {
    const ev=await publicJson('/api/events/'+encodeURIComponent(req.params.slug));
    if(!ev.slug||!ev.name)throw new Error('Invalid event data');
    sendPublicPage(res,{title:ev.name+' | GDSP Assetto Corsa',description:String(ev.data?.eventInfo?.briefing||'Calendrier et présentation de '+ev.name+' — Gentlemen Drivers Project.').slice(0,180),content:seo.eventContent(ev),canonical:PUBLIC_SITE_URL?PUBLIC_SITE_URL+seo.eventPath(ev.slug):null});
  }catch(error){publicFailure(res,error)}
});
app.get('/robots.txt',(_req,res)=>res.type('text').send('User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin\n'+(PUBLIC_SITE_URL?'Sitemap: '+PUBLIC_SITE_URL+'/sitemap.xml\n':'')));
const LEGACY_DUPLICATE_LOLA_SLUG='lola-t290-2026';
const ACTIVE_LOLA_CHAMP_SLUG='lola-t290-gdsp-championnat-2026';
function filterPublicCatalogEvents(rawList){
  const list=Array.isArray(rawList)?rawList:[];
  const isDeleted=ev=>!ev||typeof ev.slug!=='string'||!ev.slug||Boolean(
    ev._deleted||ev.name==='[DELETED]'||ev.points_config?._deleted||ev.pointsConfig?._deleted||ev.data?._deleted
  );
  const hasActiveLola=list.some(ev=>ev&&ev.slug===ACTIVE_LOLA_CHAMP_SLUG&&!isDeleted(ev));
  return list.filter(ev=>!isDeleted(ev)&&!(hasActiveLola&&ev.slug===LEGACY_DUPLICATE_LOLA_SLUG));
}
let lastSitemapEventPaths=[];
function renderSitemapXml(paths){
  const body='<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    +paths.map(p=>'  <url><loc>'+seo.escapeHtml(PUBLIC_SITE_URL+p)+'</loc></url>').join('\n')
    +'\n</urlset>\n';
  return body;
}
app.get(['/sitemap.xml','/sitemap-gdsp.xml'],async(_req,res)=>{
  if(!PUBLIC_SITE_URL)return res.status(503).type('text').send('PUBLIC_SITE_URL must be configured.');
  try {
    const result=await publicJson('/api/events');
    if(!Array.isArray(result.events))throw new Error('Invalid event catalog');
    const visible=filterPublicCatalogEvents(result.events);
    lastSitemapEventPaths=[...new Set(visible.map(ev=>seo.eventPath(ev.slug)))];
  }catch(error){
    // A sleeping/unavailable backend must not prevent Google from reading the sitemap.
    // Retain the last successful list, or the home URL alone on a fresh server.
    console.warn('Sitemap: using fallback URL list because the event catalog is unavailable.');
  }
  const paths=['/',...lastSitemapEventPaths];
  res.set('Cache-Control','public, max-age=300');
  res.type('application/xml; charset=utf-8').send(renderSitemapXml(paths));
});
app.get(['/healthz','/health'], (_req, res) => {
  res.set('Cache-Control','no-store');
  res.status(200).json({ ok:true, service:'gdsp-frontend' });
});
// Scripts CSP publics : versions suivies dans le dépôt, sans configuration secrète.
// rolling_start.lua est servi plus haut avec le préréglage Race Control 1.
app.get('/csp/rollingstart.lua',(_req,res)=>{res.set('Cache-Control','no-cache');res.type('text/plain; charset=utf-8').sendFile(path.join(ROOT,'csp','rollingstart.lua'));});
app.get('/csp/cleanliness.lua',(req,res)=>{
  res.set('Cache-Control','no-store');
  res.type('text/plain; charset=utf-8');
  const file=path.join(ROOT,'csp','cleanliness.lua');
  fs.readFile(file,'utf8',(err,src)=>{
    if(err)return res.status(404).send('-- script absent');
    const origin=resolvePublicScriptOrigin(req);
    const injected={url:origin?origin+'/api/cleanliness/push':'',token:cleanlinessToken()};
    res.send(`__GDSP_CLEANLINESS_NET__ = ${luaTable(injected)}\n`+src);
  });
});
// Entrées d’administration sans indexation. /mobile/admin reprend tous les
// outils administrateur avec la coque et les styles tactiles dédiés.
app.get(['/admin','/mobile/admin'],(req,res)=>{
  res.set('X-Robots-Tag','noindex, follow');res.set('Cache-Control','no-store');
  let html=getIndex();
  if(req.path==='/mobile/admin')html=html.replace('</head>','<link rel="stylesheet" href="/mobile/admin.css?v=1"></head>');
  res.type('html').send(html);
});
// Liste blanche (tools/lib/public-files.js) : seul ce que les pages chargent est
// servi. La liste noire FORBIDDEN plus haut reste une seconde barrière.
const {isPublicFile}=require('./tools/lib/public-files');
const publicStatic=express.static(ROOT,{dotfiles:'deny',etag:true,maxAge:'1h',setHeaders(res,filePath){
  if(/data\.json$/i.test(filePath)||/\.(?:html|js)$/i.test(filePath))res.set('Cache-Control','no-cache');
}});
app.use((req,res,next)=>isPublicFile(req.path)?publicStatic(req,res,next):next());
app.get('*',(_req,res)=>{
  res.set('Cache-Control','no-store');res.set('X-Robots-Tag','noindex, follow');
  res.status(404).type('html').send(seo.renderPage(getIndex(),{
    title:'Page introuvable | GDSP',description:'Cette adresse ne correspond à aucune page GDSP.',
    noindex:true,interactive:false,
    content:'<div class="panel"><h1>Page introuvable</h1><p>Cette adresse n’existe pas ou n’est plus disponible.</p><p><a href="/">Revenir à l’accueil GDSP</a></p></div>'
  }));
});
// Caddy est sur la même machine : Node n'écoute que la boucle locale par défaut,
// pour qu'on ne puisse pas le joindre en HTTP clair sans passer par Caddy.
// HOST=0.0.0.0 rétablit l'écoute sur toutes les interfaces si un besoin l'exige.
const HOST=String(process.env.HOST||'127.0.0.1').trim()||'127.0.0.1';
const gdspServer=app.listen(PORT,HOST,()=>console.log(`GDSP frontend démarré sur ${HOST}:${PORT}. API proxifiée vers : ${BACKEND_URL}`));
// Replays (.acreplay) et vidéos MP4 : Node limite par défaut à 5 min la réception
// d'une requête, ce qui couperait un envoi volumineux sur une connexion lente.
gdspServer.requestTimeout=Number(process.env.UPLOAD_REQUEST_TIMEOUT_MS||30*60*1000);
