/* =========================================================================
 * GDSP — outils d'administration du site PC
 * Chargé à la demande par loadAdminCode() (site.js), seulement quand la
 * page Administration s'affiche : un simple visiteur ne le télécharge pas.
 * Fonctions et états restent globaux, comme dans site.js, pour les onclick.
 * =========================================================================*/

let commissionIncidentSession='', commissionIncidentPilot='';
// Diagnostic administrateur : qui reçoit le point du meilleur tour, course par course.
function fastestLapDiagnosis(){
  const cfg=pointsConfig(),fl=Math.max(0,Number(cfg.fastestLapPoints)||0);
  const parts=[];
  rounds().forEach((r,j)=>{
    (r.sessions||[]).forEach((s,sj)=>{
      if(!s||s.type!=='RACE')return;
      const h=raceFastestLapHolder(s);
      const who=h.id?(allDrivers().find(d=>d.id===h.id)||{}).name||'pilote':'';
      parts.push(`M${j+1} · course ${sj}: `+(h.id
        ?`${who} (${fmt(h.best)}) → ${fl?'+'+fl+' pt':'bonus à 0 dans le barème'}`
        :(h.winnerLaps?(h.anyBest?'aucun pilote classé avec un meilleur tour':'aucun meilleur tour enregistré (champ « best » absent)'):'aucun classé')));
    });
  });
  return `Barème : meilleur tour en course = ${fl?'+'+fl+' pt par course (parmi les pilotes classés)':'aucun'}. `+(parts.length?parts.join(' · '):'Aucune course importée.');
}
function markEventSlugDeleted(slug,deleted){
  if(!slug)return;
  if(deleted)deletedEventSlugs[slug]=true;
  else delete deletedEventSlugs[slug];
  try{localStorage.setItem('gdsp_deleted_events',JSON.stringify(deletedEventSlugs));}catch(e){}
}
function mergeCalendarRoundTracks(existing,incoming){
  const merged=[];
  const seen=new Set();
  for(const item of [...calendarRoundTracks(existing),...(Array.isArray(incoming)?incoming:[incoming]).map(normalizeCalendarTrackEntry).filter(Boolean)]){
    const key=item.trackId.toLowerCase()+'/'+(item.layoutId||'').toLowerCase();
    if(seen.has(key))continue;
    seen.add(key);
    merged.push(item);
  }
  if(!merged.length)return null;
  const first=merged[0];
  const label=merged.map(t=>t.trackName||track(t.trackId||t.id)).filter(Boolean).join(' · ');
  return {
    track:first.trackId,
    layout:first.layoutId,
    trackName:label||first.trackName||first.trackId,
    tracks:merged
  };
}
// Libellé court d'un lien sans texte : « Serveur », « Live timing », « Inscription »… plutôt
// que l'adresse brute.
// Boutons d'insertion de liens dans le briefing de l'événement (administration).
const BRIEFING_LINKS=[
  {key:'serveur',icon:'server',label:'Serveur',hint:'Adresse du serveur de course'},
  {key:'timing',icon:'stopwatch',label:'Live Timing',hint:'Adresse du live timing'},
  {key:'inscription',icon:'ticket',label:'Inscription',hint:'Adresse du championnat AssettoHosting'},
  {key:'circuit',icon:'flag',label:'Circuit',hint:'Adresse de téléchargement du circuit'},
  {key:'voiture',icon:'car',label:'Voiture',hint:'Adresse de téléchargement du mod'}
];
async function insertBriefingLink(key){
  const def=BRIEFING_LINKS.find(item=>item.key===key);
  const area=document.getElementById('evinfo-briefing');
  if(!def||!area)return;
  const url=await adminAsk(def.hint+' (https://…)','',{title:'Lien '+def.label,submit:'Insérer'});
  if(!url)return;
  const token=`[${def.label}] <${url.trim()}>`;
  const start=area.selectionStart??area.value.length,end=area.selectionEnd??start;
  const before=area.value.slice(0,start),after=area.value.slice(end);
  const separator=before&&!/\s$/.test(before)?' ':'';
  area.value=before+separator+token+after;
  area.focus();
  const caret=(before+separator+token).length;
  try{area.setSelectionRange(caret,caret);}catch(_){/* champ non focusable */}
}
function pseudonymizeGuid(guid){return shaShort(String(guid||''))}
function saveState(opts={}){
  const cached=events.find(e=>e.slug===currentSlug);
  if(cached)cached.data={...(cached.data||{}),sessions,penMap,manualDrivers,customCalendar};
  circuitsCache=null;circuitsError='';
  localStorage.setItem('gdsp_sessions',JSON.stringify(sessions));
  localStorage.setItem('gdsp_penalties',JSON.stringify(penMap));
  if(manualDrivers)localStorage.setItem('gdsp_drivers',JSON.stringify(manualDrivers));
  if(customCalendar)localStorage.setItem('gdsp_calendar',JSON.stringify(customCalendar));
  if(adminToken&&opts.remote!==false)saveRemote().catch(e=>console.warn('auto-save failed',e));
}
let adminLoginErrorMsg='';
async function adminLogin(){
  const u=(document.getElementById('adminuser')||{}).value||'gdspadmin';const p=document.getElementById('adminpass').value;
  adminLoginErrorMsg='';
  try{
    const r=await apiPost('/api/admin/login',{username:u,password:p});
    if(r.status===429){
      const retrySec=Math.max(1,Number(r.headers?.get?.('Retry-After'))||900);
      const mins=Math.ceil(retrySec/60);
      const j=await r.json().catch(()=>({}));
      adminLoginErrorMsg=`Protection anti brute-force active : trop de tentatives depuis cette adresse. Réessayez dans environ ${mins} minute${mins>1?'s':''} (${retrySec} s).`;
      const box=document.getElementById('admin-login-status');if(box){box.textContent=adminLoginErrorMsg;box.style.display='block';}
      adminNotice(j.error?`${j.error} (attente : ~${mins} min)`:adminLoginErrorMsg);
      return;
    }
    if(r.status>=500){adminNotice('Serveur de connexion temporairement indisponible. Réessayez dans quelques instants.');return}
    const j=await r.json();
    if(!r.ok||!j.authenticated){
      adminLoginErrorMsg=j.error||j.message||'Identifiant ou mot de passe incorrect.';
      const box=document.getElementById('admin-login-status');if(box){box.textContent=adminLoginErrorMsg;box.style.display='block';}
      adminNotice(adminLoginErrorMsg);
      return;
    }
    adminToken=true;
    // Le cookie HttpOnly est géré par le navigateur ; aucun JWT stocké ici.
    localStorage.removeItem('gdsp_admin_token');

    adminAuth=true;
    adminUser=j.user||'Direction de course';
    if(backendError)await detectBackend();
    if(j.warning)adminNotice('⚠ Connexion en mode secours :\n\n'+j.warning);
    try{
      if(backendMulti){
        const slugToLoad=currentSlug||(events.find(e=>e.kind==='championship')||events.find(e=>e.kind!=='archive')||events[0]||{}).slug;
        if(slugToLoad)await loadEvent(slugToLoad);
      }else await loadRemoteLegacy();
    }catch(e){}
    render()
  }catch(e){adminNotice('Erreur de connexion : '+e.message)}
}
async function adminLogout(){
  try{
    const r=await apiPost('/api/admin/logout',{});
    if(!r.ok)throw Error('HTTP '+r.status);
    adminToken=null;adminAuth=false;adminUser='';render();
  }catch(e){adminNotice('Déconnexion non confirmée. Réessaie avant de quitter ce poste.');}
}
async function doSaveRemote(){
  const el=document.getElementById('save-status');
  function say(txt,c){if(el){el.textContent=txt;el.style.color=c||'#586260'}console.log('[save]',txt)}
  say('Envoi en cours…');
  try{const j=await saveRemote();say('✓ Sauvegarde envoyée au serveur ('+new Date(j.updatedAt||Date.now()).toLocaleString('fr-FR')+').','#3b6341')}
  catch(e){say('✗ Échec : '+e.message,'#9c3021');console.error(e)}
}
// Import JSON (partagé entre import auto AH et import manuel JSON)
function sessionSlotKey(dateVal,typeVal){
  if(!dateVal)return '';
  const t=String(typeVal||'').toUpperCase();
  const d=new Date(dateVal);
  if(isFinite(d))return d.toISOString().slice(0,16)+'|'+t;
  return String(dateVal)+'|'+t;
}
function findExistingSessionIndex(dateVal,typeVal,trackVal){
  const t=String(typeVal||'').toUpperCase();
  const exact=sessions.findIndex(x=>x&&x.date===dateVal&&String(x.type||'').toUpperCase()===t);
  if(exact>=0)return exact;
  const targetKey=sessionSlotKey(dateVal,t);
  if(!targetKey)return -1;
  const normTrack=normalizeCircuitTrackName(trackVal||'');
  return sessions.findIndex(x=>{
    if(!x||sessionSlotKey(x.date,x.type)!==targetKey)return false;
    if(!normTrack||!x.track)return true;
    return normalizeCircuitTrackName(x.track)===normTrack;
  });
}
function importSessionJson(text,fileName,opts){
  opts=opts||{};
  let j;
  try{j=JSON.parse(text)}catch(e){if(!opts.silent)adminNotice('Fichier JSON invalide : '+e.message);return false}
  try{
    function driverFrom(obj){const drv=obj.Driver||obj.driver||{};const guid=drv.Guid||obj.DriverGuid||obj.Guid||'';const name=clean(drv.Name||obj.DriverName||'').trim();return {id:pseudonymizeGuid(guid||name+'|'+(obj.CarId||obj.Model||Math.random())),name,team:clean(drv.Team||obj.Team||'')||'',skin:clean(obj.Skin||name||''),model:obj.Model||obj.CarModel}}
    function clean(v){return String(v||'').replace(/7656119\d{10}/g,m=>pseudonymizeGuid(m))}
    function toArr(x){
      if(Array.isArray(x))return x;
      if(x&&typeof x==='object'){const out=[];for(const k in x){if(x[k]&&typeof x[k]==='object')out.push(x[k])}return out}
      return [];
    }
    // Si le JSON est un export AH "Results" object imbriqué (Sessions.Events.Sessions.Results), extraire automatiquement
    if(!j.Type&&j.Results){j=j.Results}
    if(!j.Type){if(!opts.silent)adminNotice('Ce fichier JSON ne semble pas être un résultat de session Assetto Corsa (champ Type/Date manquant). Utilise un fichier /results/download/*.json ou l\'export session AH.');return false}
    if(j.Type==='PRACTICE'){if(!opts.silent)adminNotice('Les sessions PRACTICE ne sont pas importées.');return false}
    // Qualifs étalées : une session isolée créerait une fausse manche à sa date.
    if(j.Type==='QUALIFY'&&qualifyingWindow()){if(!opts.silent)adminNotice('Qualifs étalées sur plusieurs jours : crée la qualification dans « Qualifs & tours valides », pas session par session.');return false}
    // Filtre "test"
    const serverName=String(j.ServerName||j.Name||''), trackName=String(j.TrackName||'');
    if(/\btest\b/i.test(serverName+' '+trackName)){if(!opts.silent)adminNotice('Session ignorée (nom contient "test").');return false}
    if(!j.Date){if(!opts.silent)adminNotice('Date manquante dans le JSON, session ignorée.');return false}

    const cars={};toArr(j.Cars).forEach(c=>{if(c&&c.CarId!=null)cars[c.CarId]=driverFrom(c)});
    const pickMeta=(obj)=>{
      const byCar=obj&&obj.CarId!=null?cars[obj.CarId]:null;
      const hasObjDriver=obj&&(obj.DriverGuid||obj.DriverName||obj.Driver);
      if(byCar&&(byCar.name||!hasObjDriver))return byCar;
      return hasObjDriver?driverFrom(obj):byCar;
    };
    const laps=toArr(j.Laps).map(l=>{
      if(!l)return null;
      const meta=pickMeta(l);
      if(!meta)return null;
      const time=Number(l.LapTime??l.time);
      if(!Number.isFinite(time)||time<=0)return null;
      const lp={id:meta.id,time,cuts:l.Cuts||0};
      const secs=(Array.isArray(l.Sectors)?l.Sectors:toArr(l.Sectors)).map(v=>{const n=Number(v);return v!=null&&Number.isFinite(n)&&n>0?n:null});
      if(secs.some(n=>n!==null))lp.sectors=secs;
      if(l.Timestamp!=null)lp.timestamp=l.Timestamp;
      return lp;
    }).filter(Boolean);
    const cleanBestById=new Map();
    for(const l of laps){
      if(l.cuts>0||!(l.time>0&&l.time<99999999))continue;
      const cur=cleanBestById.get(l.id);
      if(cur==null||l.time<cur)cleanBestById.set(l.id,l.time);
    }

    const results=toArr(j.Result).map(r=>{
      if(!r)return null;
      const meta=pickMeta(r)||driverFrom(r);
      if(meta.model==='dodge_monaco_police'||/broadcast/i.test(meta.name))return null;
      const rawBest=Number(r.BestLap);
      const lapBest=cleanBestById.get(meta.id);
      const best=(Number.isFinite(rawBest)&&rawBest>0&&rawBest<99999999)
        ?((lapBest!=null&&lapBest<rawBest)?lapBest:rawBest)
        :(lapBest??0);
      return {id:meta.id,name:meta.name,team:meta.team||'',skin:meta.skin||'',model:meta.model||'',grid:(typeof r.GridPosition==='number')?r.GridPosition:null,laps:r.NumLaps||0,best,time:r.TotalTime,disqualified:!!r.Disqualified,hasPenalty:!!r.HasPenalty,penaltyTime:r.PenaltyTime||0,lapPenalty:r.LapPenalty||0};
    }).filter(Boolean);
    if(!results.length){if(!opts.silent)adminNotice('Aucun pilote dans ce fichier, session ignorée.');return false}

    const events=toArr(j.Events).filter(e=>e&&(e.Type||e.type)==='COLLISION_WITH_CAR').map(e=>{
      const a=cars[e.CarId]||(e.Driver?driverFrom({Driver:e.Driver,CarId:e.CarId}):null);
      const b=cars[e.OtherCarId]||(e.OtherDriver?driverFrom({Driver:e.OtherDriver,CarId:e.OtherCarId}):null);
      if(!a||!b)return null;
      const speed=Number.isFinite(Number(e.ImpactSpeed??e.speed))?Number(e.ImpactSpeed??e.speed):0;
      const ts=e.Timestamp??e.timestamp;
      const ev={type:'COLLISION_WITH_CAR',a:a.name,b:b.name,aid:a.id,bid:b.id,speed,timestamp:ts};
      const wp=contactPosition(e);
      if(wp)ev.WorldPosition=wp;
      if(e.RelPosition||e.relPos)ev.RelPosition=e.RelPosition||e.relPos;
      return ev;
    }).filter(Boolean);

    // Journal séparé des données sportives : garde aussi les contacts avec le
    // décor et ne modifie ni les classements ni les décisions de commission.
    const incidentEvents=toArr(j.Events).filter(e=>e&&['COLLISION_WITH_CAR','COLLISION_WITH_ENV'].includes(e.Type||e.type)).map(e=>{
      const type=e.Type||e.type;
      const a=cars[e.CarId]||(e.Driver?driverFrom({Driver:e.Driver,CarId:e.CarId}):null);
      if(!a)return null;
      const b=type==='COLLISION_WITH_CAR'?(cars[e.OtherCarId]||(e.OtherDriver?driverFrom({Driver:e.OtherDriver,CarId:e.OtherCarId}):null)):null;
      const speed=e.ImpactSpeed??e.speed;
      const row={type,aid:a.id,a:a.name,bid:b?.id||'',b:b?.name||'',
        speed:speed!=null&&Number.isFinite(Number(speed))?Number(speed):null,
        timestamp:e.Timestamp??e.timestamp??null};
      const pos=contactPosition(e);if(pos)row.WorldPosition=pos;
      if(typeof e.AfterSessionEnd==='boolean')row.afterSessionEnd=e.AfterSessionEnd;
      return row;
    }).filter(Boolean);

    let raceStart=null;
    if(j.Type==='RACE'){const c=[];laps.forEach(l=>{if(typeof l.timestamp==='number'&&typeof l.time==='number'&&l.time>40000&&l.time<600000)c.push(l.timestamp-l.time/1000)});if(c.length)raceStart=Math.min(...c)}

    const idx=findExistingSessionIndex(j.Date,j.Type,j.TrackName);
    const prev=idx>=0?sessions[idx]:null;
    let finalResults=results,finalLaps=laps,finalEvents=events;
    if(prev){
      const prevResById=new Map((prev.results||[]).map(r=>[r.id,r]));
      finalResults=results.map(r=>{
        const pr=prevResById.get(r.id),next={...r};
        // Un export incomplet ne doit pas faire disparaître le modèle déjà connu :
        // cela rendrait le filtre des voitures inefficace après une réimportation.
        if(!next.model&&pr?.model)next.model=pr.model;
        if(!(Number.isFinite(next.best)&&next.best>0&&next.best<99999999)&&pr&&Number.isFinite(pr.best)&&pr.best>0&&pr.best<99999999)next.best=pr.best;
        return next;
      });
      if(!finalLaps.length&&Array.isArray(prev.laps)&&prev.laps.length)finalLaps=prev.laps;
      else if(finalLaps.length&&!finalLaps.some(l=>Array.isArray(l.sectors)&&l.sectors.length)&&Array.isArray(prev.laps)&&prev.laps.some(l=>Array.isArray(l.sectors)&&l.sectors.length)){
        finalLaps=prev.laps;
      }
      if(!finalEvents.length&&Array.isArray(prev.events)&&prev.events.length)finalEvents=prev.events;
      else if(finalEvents.length&&Array.isArray(prev.events)&&prev.events.length){
        finalEvents=finalEvents.map(ev=>{
          if(ev.WorldPosition&&ev.RelPosition)return ev;
          const match=prev.events.find(pe=>{
            if(!pe)return false;
            const samePair=(pe.aid===ev.aid&&pe.bid===ev.bid)||(pe.aid===ev.bid&&pe.bid===ev.aid)||(pe.a===ev.a&&pe.b===ev.b)||(pe.a===ev.b&&pe.b===ev.a);
            if(!samePair)return false;
            return ev.timestamp==null||pe.timestamp==null||Math.abs(Number(pe.timestamp)-Number(ev.timestamp))<=2.5;
          });
          if(!match)return ev;
          const merged={...ev};
          if(!merged.WorldPosition&&contactPosition(match))merged.WorldPosition=contactPosition(match);
          if(!merged.RelPosition&&(match.RelPosition||match.relPos))merged.RelPosition=match.RelPosition||match.relPos;
          return merged;
        });
      }
    }
    const sess={
      date:(prev&&prev.date)||j.Date,
      track:j.TrackName||(prev&&prev.track)||'',
      trackConfig:j.TrackConfig??(prev&&prev.trackConfig),
      type:j.Type,
      results:finalResults,
      laps:finalLaps,
      events:finalEvents,
      // Un export incomplet ne doit pas effacer un journal déjà sauvegardé.
      ...(incidentEvents.length ? {incidentEvents} :
        (prev&&Array.isArray(prev.incidentEvents) ? {incidentEvents:prev.incidentEvents} :
          (j.Events!=null && !(prev&&prev.events&&prev.events.length) ? {incidentEvents:[]} : {}))),
      raceStart:raceStart??(prev?prev.raceStart:null)
    };
    if(idx>=0)sessions[idx]=sess;else sessions.push(sess);
    sessions.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    circuitsCache=null;circuitsError='';
    if(opts.outMeta){
      opts.outMeta.updated=idx>=0;
      opts.outMeta.eventsCount=finalEvents.length;
      opts.outMeta.positionedEvents=finalEvents.filter(e=>!!contactPosition(e)).length;
      opts.outMeta.bestLapsCount=finalResults.filter(r=>Number.isFinite(r.best)&&r.best>0&&r.best<99999999).length;
      opts.outMeta.sectorsLapsCount=finalLaps.filter(l=>Array.isArray(l.sectors)&&l.sectors.length).length;
    }
    if(!opts.silent){saveState();adminNotice(`Import réussi : ${j.Type} du ${sess.date} (${finalResults.length} pilotes).`);render()}
    return true;
  }catch(err){console.error('import error',err);if(!opts.silent)adminNotice('Erreur d\'import : '+err.message);return false}
}
function handleImport(ev){
  const f=ev.target.files[0];if(!f)return;
  const out=document.getElementById('ah-result');
  if(out)out.innerHTML='<p class="note">Lecture du fichier…</p>';
  const r=new FileReader();
  r.onload=e=>{
    const ok=importSessionJson(e.target.result,f.name);
    if(out&&ok)out.innerHTML=`<p class="note">✅ Fichier <b>${esc(f.name)}</b> importé avec succès. N'oublie pas d'enregistrer.</p>`;
    if(ok){saveState();render()}
    ev.target.value='';
  };
  r.readAsText(f);
}
async function bulkImport(ev){
  const fs=Array.from(ev.target.files||[]);
  if(!fs.length)return;
  const out=document.getElementById('ah-result');
  if(out)out.innerHTML=`<p class="note">Import de ${fs.length} fichier(s) en cours…</p>`;
  let ok=0,errs=[];
  for(const f of fs){
    const txt=await new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result);r.onerror=()=>rej(r.error);r.readAsText(f)});
    try{
      if(importSessionJson(txt,f.name,{silent:true}))ok++;
      else errs.push(f.name+' : format invalide ou ignoré');
    }catch(e){errs.push(f.name+' : '+e.message)}
  }
  const backfill=await backfillCircuitWorldProjection();
  let saveMsg='';
  if(ok>0||backfill.refreshed>0){
    saveState({remote:false});
    if(adminToken){
      try{await saveRemote();saveMsg=' Sauvegarde serveur confirmée.';}
      catch(e){saveMsg=' ⚠ Échec sauvegarde serveur : '+e.message;}
    }
  }
  render();
  const warnProj=backfill.missing?`<p class="note" style="color:#8a5a14">⚠ ${backfill.missing} fiche(s) circuit sans repère GPS (<code>worldProjection</code>) : actualise la fiche circuit depuis un serveur local ou Google Drive pour afficher les collisions sur le tracé.</p>`:'';
  const resultOut=document.getElementById('ah-result');
  if(resultOut)resultOut.innerHTML=`<p class="note"><b>Import terminé :</b> ${ok} fichier(s) importé(s), ${errs.length} erreur(s).${esc(saveMsg)}</p>${warnProj}${errs.length?`<ul class="note" style="font-family:monospace;font-size:11px">${errs.map(x=>'<li>✗ '+esc(x)+'</li>').join('')}</ul>`:''}`;
  ev.target.value='';
}
// Qualification explicite ; aucun parsing automatique des commentaires anciens.
async function qualifyConduct(key){
  if(!adminAuth)return;
  const [rj,sj,id]=String(key).split(':');
  const session=rounds()[Number(rj)]?.sessions[Number(sj)];
  const driver=session?.results.find(r=>r.id===id);
  if(!session||session.type!=='RACE'||!driver)return adminNotice('Course ou pilote introuvable.');
  const existing=penMap[key]||{};
  const answer=await adminAsk(`Propreté — ${driver.name}\nDécision existante : ${existing.note||'(aucune)'}\n\nNombre d’incidents distincts à qualifier (0 = course examinée, aucune faute retenue). Ne compte pas deux fois avertissement et temps pour un même incident.\nAnnuler : aucune modification.`,String(existing.conduct?.incidents?.length??1));
  if(answer===null)return;
  const count=Number(answer);
  if(answer.trim()===''||!Number.isInteger(count)||count<0||count>20)return adminNotice('Nombre entier attendu entre 0 et 20.');
  const codes=['warning','minor','major','severe','dq'],incidents=[];
  for(let i=0;i<count;i++){
    const choice=await adminAsk(`Incident ${i+1}/${count} : gravité. Une DQ technique n’est pas une faute de conduite.`,'3',{type:'choice',options:[{value:'1',label:'1 · Avertissement (−5)'},{value:'2',label:'2 · Légère (−10)'},{value:'3',label:'3 · Importante (−20)'},{value:'4',label:'4 · Grave / mise en danger (−35)'},{value:'5',label:'5 · DQ pour comportement (−50)'}]});
    if(choice===null)return;
    const severity=codes[Number(choice)-1];
    if(!severity||!/^([1-5])$/.test(choice.trim()))return adminNotice('Choix invalide : aucune modification.');
    const returned=confirm(`Incident ${i+1} : attente / position rendue explicitement validée ?\nOK = oui ; Annuler = non. Ce n’est pas une détection automatique.`);
    const intentional=confirm(`Incident ${i+1} : acte volontaire retenu par la commission ?\nOK = oui ; Annuler = non.\nPas d’atténuation pour acte volontaire, faute grave ou DQ de conduite.`);
    incidents.push({severity,returned,intentional});
  }
  const reason=await adminAsk('Motif de l’examen (obligatoire). Précise la responsabilité, la règle, les exceptions et les éventuels doublons. Les fautes non liées à la conduite peuvent être examinées avec 0 incident.',existing.conduct?.reason||'');
  if(reason===null)return;
  if(!reason.trim())return adminNotice('Motif obligatoire : aucune modification.');
  const review={version:1,reviewed:true,incidents,reason:reason.trim(),reviewedAt:new Date().toISOString(),reviewedBy:adminUser||'Commission'};
  const next={...existing,conduct:review};
  const preview=GDSPGlobalRating.conduct(next);
  if(!confirm(`Enregistrer pour ${driver.name} : propreté ${preview.score}/100 ?\nLes sanctions sportives existantes restent inchangées.\n${reason}`))return;
  penMap[key]=next;
  saveState({remote:false});
  try{
    await saveRemote();
    const response=await apiGet(backendMulti&&currentSlug?'/api/events/'+encodeURIComponent(currentSlug):'/api/championship');
    if(!response.ok)throw new Error('Vérification de sauvegarde impossible');
    const saved=await response.json();
    const persisted=(saved.data||saved.championship||saved).penMap?.[key]?.conduct;
    if(GDSPGlobalRating.reviewSignature(persisted)!==GDSPGlobalRating.reviewSignature(review))throw new Error('Le serveur ne restitue pas la qualification enregistrée. Vérifier la conservation du champ conduct dans le backend.');
    adminNotice('Examen de propreté enregistré et relu sur le serveur.');
  }
  catch(error){adminNotice('Examen conservé localement, mais sauvegarde serveur échouée : '+error.message+'. Réessaie avec Données → Enregistrer sur le serveur avant de fermer la page.');}
  render();
}
function clearConduct(key){
  if(!adminAuth||!penMap[key]?.conduct||!confirm('Retirer uniquement la qualification de propreté ? Les sanctions sportives restent.'))return;
  delete penMap[key].conduct;
  if(!penMap[key].warning&&!penMap[key].dq&&!penMap[key].dnf&&!penMap[key].dns&&!penMap[key].timeAdd&&!penMap[key].note)delete penMap[key];
  saveState();render();
}
function exportEventBackup(){
  const payload={slug:currentSlug||LEGACY_DEFAULT_SLUG,name:eventContext?.name||'GDSP',kind:eventContext?.kind||'championship',points_config:pointsConfig(),
    data:{...(eventContext?.data||{}),sessions,penMap,manualDrivers,customCalendar},exportedAt:new Date().toISOString()};
  const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download=(currentSlug||'gdsp')+'_sauvegarde-complete.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function addAdjustment(roundKey,sessionIdx,drvId,timeAdd,dq,warning,note,opts){
  if(penMap[`${roundKey}:${sessionIdx}:${drvId}`]?.conduct&&!confirm('Modifier la sanction invalidera son examen de propreté. Il faudra la qualifier à nouveau. Continuer ?'))return;
  const adj={timeAdd:+timeAdd||0,dq:!!dq,warning:!!warning,note:note||''};
  if(opts&&(opts.dnf||opts.dns)){
    adj.timeAdd=0;adj.dq=false;adj.warning=false;
    if(opts.dnf)adj.dnf=true;
    if(opts.dns)adj.dns=true;
  }
  penMap[`${roundKey}:${sessionIdx}:${drvId}`]=adj;
  saveState();render();
}
function addChampionshipPoints(drvId,pointsDelta,note){
  const delta=Number(pointsDelta);
  if(!drvId||!Number.isFinite(delta)||delta===0)return false;
  const drv=allDrivers().find(x=>x.id===drvId);
  const uid=Date.now().toString(36)+Math.random().toString(36).slice(2,6);
  penMap[`champ:${drvId}:${uid}`]={
    driverId:drvId,
    driverName:drv?drv.name:'',
    pointsDelta:delta,
    note:(note||'').trim()
  };
  saveState();render();
  return true;
}
function submitChampPointsAdj(sign){
  const drvEl=document.getElementById('champ-pts-driver');
  const ptsEl=document.getElementById('champ-pts-delta');
  const noteEl=document.getElementById('champ-pts-note');
  const drvId=drvEl?drvEl.value:'';
  if(!drvId){adminNotice('Sélectionne d\'abord un pilote.');return;}
  const raw=ptsEl?Number(String(ptsEl.value||'').replace(',','.')):NaN;
  if(!Number.isFinite(raw)||raw===0){adminNotice('Saisis un nombre de points non nul (ex : 5).');return;}
  const delta=(sign===1)?Math.abs(raw):(sign===-1)?-Math.abs(raw):raw;
  const note=noteEl?noteEl.value:'';
  addChampionshipPoints(drvId,delta,note);
}
function removeAdjustment(key){delete penMap[key];saveState();render()}
// Circuits proposés dans les menus du calendrier : catalogue des mods du PC serveur.
async function calendarTrackCatalog(){
  if(!localModsCatalog&&adminAuth){
    try{const r=await apiGet('/api/admin/local-mods');const d=await r.json().catch(()=>null);if(r.ok&&d)localModsCatalog=d;}catch(_){}
  }
  // Le catalogue vit en mémoire du serveur : après chaque redémarrage (mise à
  // jour du site), il faut le relire. On lance l'analyse ici plutôt que de
  // laisser le menu vide.
  if(adminAuth&&(!localModsCatalog||!localModsCatalog.scannedAt)){
    adminNotice('Analyse des circuits du PC serveur…');
    try{const r=await apiPost('/api/admin/local-mods/scan',{});const d=await r.json().catch(()=>null);if(r.ok&&d)localModsCatalog=d;}catch(_){}
  }
  const list=Array.isArray(localModsCatalog?.tracks)?localModsCatalog.tracks.filter(t=>t&&t.id):[];
  return list.slice().sort((x,y)=>String(x.name||x.id).localeCompare(String(y.name||y.id),'fr'));
}
function calendarTrackFields(catalog,label){
  const options=[...catalog.map(t=>({value:t.id,label:(t.name||t.id)+(t.name&&t.name!==t.id?' · '+t.id:'')})),{value:'__other',label:'Autre circuit (nom du dossier)…'}];
  return [
    {key:'track',label,type:'select',value:catalog.length?catalog[0].id:'__other',options},
    {key:'other',label:'Nom du dossier du circuit (plusieurs : séparés par des virgules)',placeholder:'ex. spa_1970 ou ks_monza66/junior',when:v=>v.track==='__other'}
  ];
}
function calendarTrackEntries(form,catalog){
  const pick=String(form.track||'').trim(),found=catalog.find(t=>t.id===pick);
  if(found)return [{id:found.id,trackId:found.trackId,layoutId:found.layoutId||'',trackName:found.name||'',country:found.country||'',length:found.length||''}];
  const raw=pick==='__other'?String(form.other||''):pick;
  return raw.split(',').map(x=>x.trim()).filter(Boolean).map(t=>({track:t}));
}
// Fiche Circuit de chaque circuit ajouté au calendrier, lue depuis le mod du
// PC serveur (comme « Ajouter la manche sélectionnée » de Plateau). Sans elle,
// seul l'emplacement « fiche partielle » apparaissait dans l'onglet Circuit.
async function importCalendarFiches(day,entries){
  const out={count:0,issues:[]};
  if(!backendMulti||!eventContext||!Array.isArray(entries)||!entries.length)return out;
  eventContext.data=eventContext.data||{};
  const number=nextCircuitRoundNumber(eventContext.data,day);
  for(const e of entries){
    const trackId=String(e.trackId||e.track||'').split('/')[0];if(!trackId)continue;
    const layoutId=String(e.layoutId||(String(e.track||'').includes('/')?String(e.track).split('/').slice(1).join('/'):''));
    const label=e.trackName||trackId+(layoutId?' / '+layoutId:'');
    try{
      const imp=await requestLocalCircuitImport({id:trackId+(layoutId?'/'+layoutId:''),trackId,layoutId,name:e.trackName||''},day,number);
      if(imp?.round){
        upsertLocalCircuitRound(eventContext.data,{...imp.round,round:number,label:`M${number}`});out.count++;
        if(imp.round.technicalUnavailable)out.issues.push(`${label} : fiche partielle (${localCircuitImportIssue(imp,'')})`);
      }else out.issues.push(`${label} : ${localCircuitImportIssue(imp,'')}`);
    }catch(error){out.issues.push(`${label} : ${error.message||String(error)}`);}
  }
  if(out.count){circuitsCache=null;circuitsError='';}
  return out;
}
// Dit, circuit par circuit, ce que le PC serveur n'a pas pu lire.
function calendarFicheNotice(result,okMessage){
  if(result.issues.length)adminNotice('Fiche Circuit incomplète :\n'+result.issues.join('\n'));
  else if(okMessage&&result.count)adminNotice(okMessage);
}
// Relit la fiche d'un circuit déjà au calendrier (bouton ↻ de Gérer les manches).
async function reimportCalendarFiche(dateKey,trackIndex){
  const entry=calendarRoundTracks(customCalendar?.[dateKey])[trackIndex];
  if(!entry)return;
  const result=await importCalendarFiches(String(dateKey).slice(0,10),[entry]);
  saveState();render();
  calendarFicheNotice(result,'✓ Fiche Circuit complète relue sur le PC serveur.');
}
async function addRound(){
  const catalog=await calendarTrackCatalog();
  const today=new Date().toISOString().slice(0,10);
  const form=await adminForm({title:'Ajouter une manche',submit:'Ajouter',intro:catalog.length?'':'Catalogue des circuits indisponible : saisis le nom du dossier du circuit.',fields:[
    {key:'d',label:'Date de la manche',type:'date',value:today,required:true},
    ...calendarTrackFields(catalog,'Circuit'),
    {key:'fmt',label:'Format de la manche',type:'select',value:'',options:[{value:'',label:'Non précisé (modifiable ensuite)'},...eventRoundFormatChoices().map(v=>({value:v,label:v}))]}]});
  if(!form)return;
  const d=String(form.d||'').trim().slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(d)){adminNotice('Choisis une date valide.');return;}
  const entries=calendarTrackEntries(form,catalog);
  if(!entries.length){adminNotice('Choisis un circuit.');return;}
  customCalendar=customCalendar||{};
  customCalendar[d]=mergeCalendarRoundTracks(customCalendar[d],entries);
  const fmt=String(form.fmt||'').trim().slice(0,100);
  if(fmt&&eventContext){eventContext.data=eventContext.data||{};eventContext.data.roundFormats={...(eventContext.data.roundFormats||{}),[d]:fmt};}
  const fiches=await importCalendarFiches(d,entries);
  saveState();render();
  calendarFicheNotice(fiches);
}
// Change la date d'une manche programmée (son format suit).
async function movePlannedRound(dateKey){
  if(!customCalendar||!customCalendar[dateKey])return;
  const form=await adminForm({title:'Date de la manche',submit:'Enregistrer',fields:[{key:'d',label:'Nouvelle date',type:'date',value:String(dateKey).slice(0,10),required:true}]});
  if(!form)return;
  const d=String(form.d||'').trim().slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(d)){adminNotice('Choisis une date valide.');return;}
  if(d===dateKey)return;
  const entry=customCalendar[dateKey];delete customCalendar[dateKey];
  customCalendar[d]=mergeCalendarRoundTracks(customCalendar[d],calendarRoundTracks(entry));
  const formats=eventContext?.data?.roundFormats;
  if(formats&&typeof formats==='object'&&formats[String(dateKey).slice(0,10)]){const next={...formats};if(!next[d])next[d]=next[String(dateKey).slice(0,10)];delete next[String(dateKey).slice(0,10)];eventContext.data.roundFormats=next;}
  const names=eventContext?.data?.roundNames,oldKey=String(dateKey).slice(0,10);
  if(names&&typeof names==='object'&&names[oldKey]){const next={...names};if(!next[d])next[d]=next[oldKey];delete next[oldKey];eventContext.data.roundNames=next;}
  const rc=eventContext?.data?.roundChoices;
  if(rc&&typeof rc==='object'&&rc[oldKey]){const next={...rc};if(!next[d])next[d]=next[oldKey];delete next[oldKey];eventContext.data.roundChoices=next;}
  const tf=eventContext?.data?.trackFormats;
  if(tf&&typeof tf==='object'){const next={};for(const [k,v] of Object.entries(tf))next[k.startsWith(oldKey+'|')?d+k.slice(oldKey.length):k]=v;eventContext.data.trackFormats=next;}
  saveState();render();
}
// Formats proposés pour une manche : ceux du règlement, sinon les formats courants.
function eventRoundFormatChoices(){
  const st=eventContext?.data?.eventInfo?.sportingStructured;
  const list=st?structuredInitialFormats(st).filter(Boolean):[];
  return list.length?list:STRUCTURED_FORMAT_PRESETS.slice();
}
async function setRoundFormat(dateKey){
  const key=String(dateKey||'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(key)||!currentSlug)return;
  const current=roundFormatFor(key),choices=eventRoundFormatChoices();
  const options=[{value:'',label:'Non précisé'},...choices.map(v=>({value:v,label:v})),{value:'custom',label:'Autre format…'}];
  const form=await adminForm({title:'Format de la manche du '+date(key),submit:'Enregistrer',fields:[
    {key:'f',label:'Format',type:'select',value:!current?'':choices.includes(current)?current:'custom',options},
    {key:'c',label:'Autre format (si « Autre format… »)',value:choices.includes(current)?'':current,placeholder:'ex. 2 × 40 minutes'}]});
  if(!form)return;
  const value=(form.f==='custom'?String(form.c||''):String(form.f||'')).trim().slice(0,100);
  try{
    await saveEventHomePatch(currentSlug,data=>{const map=data.roundFormats&&typeof data.roundFormats==='object'&&!Array.isArray(data.roundFormats)?{...data.roundFormats}:{};if(value)map[key]=value;else delete map[key];data.roundFormats=map;},value?'✓ Format enregistré.':'✓ Format retiré.');
    render();
  }catch(e){adminNotice('Erreur : '+(e.message||e));}
}
// Format d'un seul circuit d'une manche (bouton « Format » à côté du circuit).
async function setTrackFormat(dateKey,trackIndex){
  const key=String(dateKey||'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(key)||!currentSlug)return;
  const t=calendarRoundTracks(customCalendar?.[dateKey]||customCalendar?.[key])[trackIndex];if(!t)return;
  const name=t.trackName||track(t.trackId||t.id),fkey=trackFormatKey(key,t.trackId,t.layoutId);
  const current=ownTrackFormat(key,t.trackId,t.layoutId),choices=eventRoundFormatChoices(),roundFmt=roundFormatFor(key);
  const options=[{value:'',label:roundFmt?'Format de la manche ('+roundFmt+')':'Format de la manche'},...choices.map(v=>({value:v,label:v})),{value:'custom',label:'Autre format…'}];
  const form=await adminForm({title:'Format à '+name,submit:'Enregistrer',fields:[
    {key:'f',label:'Format sur ce circuit',type:'select',value:!current?'':choices.includes(current)?current:'custom',options},
    {key:'c',label:'Autre format (si « Autre format… »)',value:choices.includes(current)?'':current,placeholder:'ex. 2 × 40 minutes'}]});
  if(!form)return;
  const value=(form.f==='custom'?String(form.c||''):String(form.f||'')).trim().slice(0,100);
  try{
    await saveEventHomePatch(currentSlug,data=>{const map=data.trackFormats&&typeof data.trackFormats==='object'&&!Array.isArray(data.trackFormats)?{...data.trackFormats}:{};if(value)map[fkey]=value;else delete map[fkey];data.trackFormats=map;},value?'✓ Format du circuit enregistré.':'✓ Ce circuit reprend le format de la manche.');
    render();
  }catch(e){adminNotice('Erreur : '+(e.message||e));}
}
// Manche au choix des pilotes (data.roundChoices, voir assets/round-choices.js).
function roundChoicesPatch(key,change,okMessage){
  return saveEventHomePatch(currentSlug,data=>{
    const all=data.roundChoices&&typeof data.roundChoices==='object'&&!Array.isArray(data.roundChoices)?{...data.roundChoices}:{};
    const cur=all[key]&&typeof all[key]==='object'?{...all[key],options:{...(all[key].options||{})}}:{options:{},chosen:''};
    const next=change(cur);
    if(next)all[key]=next;else delete all[key];
    data.roundChoices=all;
    if(eventContext&&eventContext.slug===currentSlug){eventContext.data=eventContext.data||{};eventContext.data.roundChoices=all;}
  },okMessage);
}
async function toggleRoundChoice(dateKey){
  const key=String(dateKey||'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(key)||!currentSlug)return;
  const on=!!eventContext?.data?.roundChoices?.[key];
  if(on&&!confirm('Repasser en manches séparées ? Chaque circuit de cette date comptera de nouveau comme une manche.'))return;
  try{await roundChoicesPatch(key,cur=>on?null:cur,on?'✓ Chaque circuit compte de nouveau comme une manche.':'✓ Manche au choix des pilotes : un seul de ces circuits sera couru.');render();}
  catch(e){adminNotice('Erreur : '+(e.message||e));}
}
async function setRoundChoiceCode(dateKey,trackIndex){
  const key=String(dateKey||'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(key)||!currentSlug)return;
  const t=calendarRoundTracks(customCalendar?.[dateKey]||customCalendar?.[key])[trackIndex];if(!t)return;
  const tkey=GDSPRoundChoices.trackKey(t.trackId,t.layoutId),opt=eventContext?.data?.roundChoices?.[key]?.options?.[tkey]||{};
  const form=await adminForm({title:'Option '+(t.trackName||track(t.trackId)),submit:'Enregistrer',intro:"Code de l'affiche (ex. 3A) et options qu'il ouvre à la manche au choix suivante (ex. 4A, 4B). Laisse « Ouvre » vide si tout reste possible.",fields:[
    {key:'code',label:'Code',value:opt.code||'',placeholder:'ex. 3A',nullOk:true},
    {key:'next',label:'Ouvre (codes séparés par des virgules)',value:Array.isArray(opt.next)?opt.next.join(', '):'',placeholder:'ex. 4A, 4B',nullOk:true}]});
  if(!form)return;
  const code=GDSPRoundChoices.cleanCode(form.code),next=[...new Set(String(form.next||'').split(/[,;\s]+/).map(GDSPRoundChoices.cleanCode).filter(Boolean))].slice(0,12);
  try{await roundChoicesPatch(key,cur=>{cur.options[tkey]={code,next};return cur;},'✓ Option enregistrée.');render();}
  catch(e){adminNotice('Erreur : '+(e.message||e));}
}
async function pickRoundChoice(dateKey,trackIndex){
  const key=String(dateKey||'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(key)||!currentSlug)return;
  const t=calendarRoundTracks(customCalendar?.[dateKey]||customCalendar?.[key])[trackIndex];if(!t)return;
  const tkey=GDSPRoundChoices.trackKey(t.trackId,t.layoutId),was=String(eventContext?.data?.roundChoices?.[key]?.chosen||'').toLowerCase();
  const undo=was===tkey;
  try{await roundChoicesPatch(key,cur=>({...cur,chosen:undo?'':tkey,chosenBy:undo?'':'admin'}),undo?'✓ Choix annulé : les options sont de nouveau ouvertes.':'✓ '+(t.trackName||track(t.trackId))+' retenu pour cette manche.');render();}
  catch(e){adminNotice('Erreur : '+(e.message||e));}
}
// Sondage des pilotes sur une manche au choix : date et heure de clôture.
async function setRoundChoicePoll(dateKey){
  const key=String(dateKey||'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(key)||!currentSlug)return;
  const cur=eventContext?.data?.roundChoices?.[key]?.poll,at=cur&&Date.parse(cur.closesAt);
  const pad=n=>String(n).padStart(2,'0'),when=Number.isFinite(at)?new Date(at):new Date(Date.parse(key+'T12:00:00')-3*864e5);
  const form=await adminForm({title:'Sondage des pilotes',submit:'Enregistrer',intro:"Les pilotes connectés avec Steam votent jusqu'à la clôture (un vote chacun, modifiable). À la clôture, l'option en tête est retenue ; en cas d'égalité ou sans vote, c'est toi qui retiens un circuit. Laisse la date vide pour retirer le sondage.",fields:[
    {key:'d',label:'Clôture : date',type:'date',value:when.getFullYear()+'-'+pad(when.getMonth()+1)+'-'+pad(when.getDate()),nullOk:true},
    {key:'t',label:'Clôture : heure',type:'time',value:pad(when.getHours())+':'+pad(when.getMinutes()),nullOk:true}]});
  if(!form)return;
  const d=String(form.d||'').trim();
  let closesAt='';
  if(d){const ms=Date.parse(d+'T'+(String(form.t||'').trim()||'21:00'));if(!Number.isFinite(ms)){adminNotice('Date ou heure invalide.');return;}closesAt=new Date(ms).toISOString();}
  try{await roundChoicesPatch(key,c=>{const next={...c};if(closesAt)next.poll={closesAt};else delete next.poll;return next;},closesAt?'✓ Sondage ouvert jusqu’au '+new Date(closesAt).toLocaleString('fr-FR',{dateStyle:'long',timeStyle:'short'})+'.':'✓ Sondage retiré.');render();}
  catch(e){adminNotice('Erreur : '+(e.message||e));}
}
async function setRoundName(dateKey){
  const key=String(dateKey||'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(key)||!currentSlug)return;
  const form=await adminForm({title:'Nom de la manche du '+date(key),submit:'Enregistrer',intro:'Laisse vide pour afficher le nom du circuit.',fields:[{key:'n',label:'Nom de la manche',value:roundNameFor(key),placeholder:'ex. Grand Prix des Pays-Bas',nullOk:true}]});
  if(!form)return;
  const value=String(form.n||'').trim().slice(0,120);
  try{
    await saveEventHomePatch(currentSlug,data=>{const map=data.roundNames&&typeof data.roundNames==='object'&&!Array.isArray(data.roundNames)?{...data.roundNames}:{};if(value)map[key]=value;else delete map[key];data.roundNames=map;},value?'✓ Nom enregistré.':'✓ Nom retiré.');
    render();
  }catch(e){adminNotice('Erreur : '+(e.message||e));}
}
async function addCircuitToPlannedRound(dateKey){
  if(!dateKey)return;
  const catalog=await calendarTrackCatalog();
  const form=await adminForm({title:'Ajouter un circuit à cette manche',submit:'Ajouter',fields:calendarTrackFields(catalog,'Circuit')});
  if(!form)return;
  const entries=calendarTrackEntries(form,catalog);
  if(!entries.length)return;
  customCalendar=customCalendar||{};
  customCalendar[dateKey]=mergeCalendarRoundTracks(customCalendar[dateKey],entries);
  const fiches=await importCalendarFiches(String(dateKey).slice(0,10),entries);
  saveState();render();
  calendarFicheNotice(fiches);
}
function removeCircuitFromPlannedRound(dateKey,trackIndex){
  if(!customCalendar||!dateKey||!customCalendar[dateKey])return;
  const list=calendarRoundTracks(customCalendar[dateKey]);
  if(list.length<=1){removePlannedRound(dateKey);return;}
  const [gone]=list.splice(trackIndex,1);
  customCalendar[dateKey]=mergeCalendarRoundTracks(null,list);
  // La fiche Circuit du circuit retiré part avec lui.
  const d=String(dateKey).slice(0,10),tid=String(gone?.trackId||'').toLowerCase();
  if(tid&&Array.isArray(eventContext?.data?.circuitRounds))eventContext.data.circuitRounds=eventContext.data.circuitRounds.filter(r=>!(r&&String(r.date||'').slice(0,10)===d&&String(r.localTrackId||r.trackId||r.driverFolder||'').toLowerCase()===tid));
  saveState();render();
}
// Fiches Circuit (data.circuitRounds) sans manche au calendrier : souvent la
// fiche « M1 » créée avec l'événement quand la manche a été retirée ou déplacée.
function orphanCircuitFiches(){
  const rows=Array.isArray(eventContext?.data?.circuitRounds)?eventContext.data.circuitRounds:[];
  const dates=new Set([...rounds().map(r=>String(r.date||'').slice(0,10)),...Object.keys(customCalendar||{}).map(d=>String(d).slice(0,10))]);
  const total=rounds().length+Object.keys(customCalendar||{}).length;
  return rows.map((row,index)=>({row,index})).filter(({row})=>{
    if(!row||typeof row!=='object')return false;
    const d=String(row.date||'').slice(0,10);
    if(/^\d{4}-\d{2}-\d{2}$/.test(d))return !dates.has(d)||staleCircuitFiche(row,eventContext.data);
    const n=Number(row.round);return !(Number.isInteger(n)&&n>0&&n<=total);
  });
}
function removeCircuitFiche(index){
  const rows=Array.isArray(eventContext?.data?.circuitRounds)?eventContext.data.circuitRounds.slice():[];
  const row=rows[index];if(!row)return;
  if(!confirm(`Supprimer la fiche Circuit « ${row.name||row.trackId||'circuit'} »${row.label?' ('+row.label+')':''} ?`))return;
  rows.splice(index,1);
  eventContext.data.circuitRounds=rows;
  circuitsCache=null;circuitsError='';
  saveState();render();
}
function removePlannedRound(dateKey){
  if(!customCalendar||!dateKey)return;
  delete customCalendar[dateKey];
  // La fiche Circuit de cette date part avec la manche (sinon elle reste en « M1 »).
  const day=String(dateKey).slice(0,10),fiches=eventContext?.data?.circuitRounds;
  if(Array.isArray(fiches)&&!rounds().some(r=>String(r.date||'').slice(0,10)===day)){
    const kept=fiches.filter(f=>String(f?.date||'').slice(0,10)!==day);
    if(kept.length!==fiches.length){eventContext.data.circuitRounds=kept;circuitsCache=null;circuitsError='';}
  }
  if(!Object.keys(customCalendar).length){customCalendar=null;localStorage.removeItem('gdsp_calendar');}
  saveState();render();
}
async function resetChampionship(){
  if(!confirm("Réinitialiser TOUT cet événement ? Tous les résultats seront effacés."))return;
  const remote=confirm("Effacer aussi la sauvegarde sur le serveur ?");
  try{
    if(remote){
      if(!adminToken){adminNotice("Connexion admin requise.");return}
      // Use event-aware reset via saving empty payload to event data
      const empty={sessions:[],penMap:{},manualDrivers:null,customCalendar:null};
      let path=backendMulti&&currentSlug?'/api/events/'+encodeURIComponent(currentSlug)+'/data':'/api/save-championship';
      const r=await apiPost(path,empty);
      if(!r.ok){const t=await r.text();adminNotice('Échec reset : '+t);return}
    }
  }catch(e){adminNotice('Erreur : '+e.message);return}
  sessions.length=0;penMap={};manualDrivers=null;customCalendar=null;selectedRaceAdj=null;driverId='';compareA='';compareB='';round=0;sessionIndex=0;
  localStorage.removeItem('gdsp_sessions');localStorage.removeItem('gdsp_penalties');localStorage.removeItem('gdsp_drivers');localStorage.removeItem('gdsp_calendar');
  localStorage.setItem('gdsp_reset','1');
  render();
}
function resetRound(n){if(!confirm(`Effacer la manche ${n+1} ?`))return;sessions=sessions.filter(s=>{const r=rounds().find(x=>x.sessions.includes(s));return !r||r.number!==n+1});saveState();render()}
function exportData(){const blob=new Blob([JSON.stringify(sessions,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=(currentSlug||'gdsp')+'_export.json';a.click()}
const normalizePilotName=value=>String(value||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('fr').replace(/[^a-z0-9]+/g,' ').trim();
const entrantDeletionId=name=>'ah-entrant:'+encodeURIComponent(normalizePilotName(name));
function findDeletionCandidate(id){
  const sessionDriver=allDrivers().find(d=>d.id===id);if(sessionDriver)return sessionDriver;
  if(!String(id||'').startsWith('ah-entrant:'))return null;
  const entrant=(eventContext?.data?.ahEntrants||[]).find(e=>e&&String(e.name||'').trim()&&entrantDeletionId(e.name)===id);
  return entrant?{id,name:String(entrant.name).trim(),team:String(entrant.team||'').trim(),model:String(entrant.car||'').trim(),skin:String(entrant.skin||'').trim(),entrantOnly:true}:null;
}
function entrantOnlyDeletionCandidates(){
  const sessionNames=new Set(allDrivers().map(d=>normalizePilotName(d.name))),seen=new Set();
  return (eventContext?.data?.ahEntrants||[]).reduce((out,e)=>{
    const name=String(e?.name||'').trim(),key=normalizePilotName(name);
    if(!key||sessionNames.has(key)||seen.has(key))return out;seen.add(key);
    out.push({id:entrantDeletionId(name),name,team:String(e.team||'').trim(),model:String(e.car||'').trim(),skin:String(e.skin||'').trim(),entrantOnly:true});return out;
  },[]);
}
function driverDeletionSummary(id){
  const driver=findDeletionCandidate(id);if(!driver)return null;
  const driverName=normalizePilotName(driver.name),data=eventContext?.data||{};
  const resultRows=sessions.reduce((n,s)=>n+((s.results||[]).filter(r=>r&&r.id===id).length),0);
  const lapRows=sessions.reduce((n,s)=>n+((s.laps||[]).filter(l=>l&&l.id===id).length),0);
  const adjustmentRows=Object.entries(penMap||{}).filter(([key,value])=>key.endsWith(':'+id)||key.startsWith('champ:'+id+':')||value?.driverId===id).length;
  const entrants=(Array.isArray(data.ahEntrants)?data.ahEntrants:[]).filter(e=>normalizePilotName(e?.name)===driverName).length;
  const photo=data.driverPhotos&&Object.prototype.hasOwnProperty.call(data.driverPhotos,id)?1:0;
  return {driver,resultRows,lapRows,adjustmentRows,entrants,photo};
}
async function deleteDriverFromEvent(id){
  if(!adminAuth){adminNotice('Connexion administrateur requise.');return}
  const summary=driverDeletionSummary(id);if(!summary){adminNotice('Pilote introuvable dans cet événement.');return}
  const {driver}=summary,eventName=eventContext?.name||'cet événement';
  const counts=`${summary.resultRows} ligne(s) de résultats, ${summary.lapRows} tour(s) chronométré(s), ${summary.adjustmentRows} pénalité(s) / ajustement(s), ${summary.entrants} inscription(s), ${summary.photo} miniature(s)`;
  const typed=await adminAsk(`Supprimer définitivement « ${driver.name} » de « ${eventName} » ?\n\nSeront retirés : ${counts}.\nLes journaux d'incidents bruts seront conservés comme éléments pour les autres pilotes.\n\nUne sauvegarde sera téléchargée avant la suppression. Tape le nom exact du pilote pour confirmer.`);
  if(typed===null)return;
  if(normalizePilotName(typed)!==normalizePilotName(driver.name)){adminNotice('Nom différent : aucune suppression effectuée.');return}
  if(!confirm('Dernière confirmation : cette action modifiera le classement de l’événement. Continuer ?'))return;
  exportEventBackup();
  const driverName=normalizePilotName(driver.name),data=eventContext?.data||{};
  for(const session of sessions){
    if(Array.isArray(session.results))session.results=session.results.filter(r=>!r||r.id!==id);
    if(Array.isArray(session.laps))session.laps=session.laps.filter(l=>!l||l.id!==id);
  }
  for(const key of Object.keys(penMap||{}))if(key.endsWith(':'+id)||key.startsWith('champ:'+id+':')||penMap[key]?.driverId===id)delete penMap[key];
  const nextManual={...(manualDrivers||{})};delete nextManual[id];manualDrivers=Object.keys(nextManual).length?nextManual:null;
  if(eventContext){
    const nextData={...data};
    if(Array.isArray(nextData.ahEntrants))nextData.ahEntrants=nextData.ahEntrants.filter(e=>normalizePilotName(e?.name)!==driverName);
    if(nextData.driverPhotos&&typeof nextData.driverPhotos==='object'){
      const nextPhotos={...nextData.driverPhotos};delete nextPhotos[id];if(Object.keys(nextPhotos).length)nextData.driverPhotos=nextPhotos;else delete nextData.driverPhotos;
    }
    nextData.sessions=sessions;nextData.penMap=penMap;nextData.manualDrivers=manualDrivers;nextData.customCalendar=customCalendar;
    eventContext={...eventContext,data:nextData};
    const cached=events.find(e=>e.slug===currentSlug);if(cached)cached.data=Object.assign({},cached.data||{},nextData);
  }
  try{
    saveState({remote:false});
    if(manualDrivers)localStorage.setItem('gdsp_drivers',JSON.stringify(manualDrivers));else localStorage.removeItem('gdsp_drivers');
    await saveRemote();
    adminNotice('Pilote supprimé de l’événement. La sauvegarde préalable a été téléchargée.');
  }catch(err){
    adminNotice('Pilote supprimé localement, mais la sauvegarde serveur a échoué : '+(err?.message||err)+'. Réessaie « Enregistrer sur le serveur ».');
  }
  driverId='';compareA=compareA===id?'':compareA;compareB=compareB===id?'':compareB;render();
}
async function editDriver(id){const d=allDrivers().find(x=>x.id===id);if(!d)return;const form=await adminForm({title:'Modifier le pilote',submit:'Enregistrer',fields:[{key:'name',label:'Nom du pilote :',value:d.name,required:true},{key:'team',label:'Équipe :',value:d.team||''}]});if(!form)return;const name=String(form.name).trim(),team=String(form.team||'').trim();if(!name)return;manualDrivers=manualDrivers||{};manualDrivers[id]={name,team:team||''};sessions.forEach(s=>s.results.forEach(r=>{if(r.id===id){r.name=name;r.team=team||''}}));saveState();render()}
// Télémétrie & BoP : application séparée (schéma `telemetry`, aucune clé
// étrangère vers le championnat). Cette page ne fait que renvoyer vers elle :
// mélanger les mesures de test avec le classement global serait une faute.
function renderTelemetryAdmin(){
  return `<h2>Télémétrie &amp; balance des performances</h2>`
    +`<p class="note">Les mesures de test des voitures vivent dans une application séparée : base séparée (<code>telemetry</code>), pages et API distinctes. Elles ne touchent ni le classement global, ni les fiches pilotes, ni les événements du championnat.</p>`
    +`<div class="panel" style="margin-top:14px"><h3>Ouvrir l'application</h3>`
    +`<p class="note">Mesures réelles envoyées par le script CSP poussé aux pilotes (rien à installer côté pilote), filtrables par voiture, circuit et pilote, et rapport de course 20 / 30 / 45 minutes en CSV, Markdown et HTML.</p>`
    +`<p><a class="btn" href="/telemetry" target="_blank" rel="noopener">Ouvrir la télémétrie →</a></p>`
    +`<p class="note" style="margin-top:14px">Le script se déclare côté serveur AC, dans <code>csp_extra_options.ini</code> :<br>`
    +`<code>[SCRIPT_2]</code><br><code>SCRIPT = '${esc(location.origin)}/csp/telemetry.lua?guid={SteamID}'</code><br><code>REQUIRED = 0</code></p>`
    +`<p class="note">Si l'écran affiche <b>« carburant NON LU »</b> après quelques tours, c'est le message du script qu'il faut transmettre : il indique exactement ce que la version de CSP n'expose pas.</p></div>`;
}
let pcUpdateCandidate=null;
function renderPcUpdateCard(){
  return `<section class="cm-card pc-update-card"><span class="cm-step">MISE À JOUR · PC SERVEUR</span><h3>Mettre à jour GDSP depuis le PC</h3><p>Vérifie la branche principale. La mise à jour du dépôt installe ensemble les fichiers PC et mobile ; une sauvegarde est créée avant le redémarrage.</p><button type="button" class="btn secondary" onclick="checkPcSiteUpdate(this)">Vérifier les mises à jour</button><div id="pc-site-update-status" class="note" role="status" aria-live="polite"></div></section>`;
}
async function checkPcSiteUpdate(button){
  const status=document.getElementById('pc-site-update-status');if(!status)return;
  button.disabled=true;status.textContent='Vérification de la branche principale…';pcUpdateCandidate=null;
  try{
    const response=await apiPost('/api/admin/mobile-update/check',{}),data=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(data.error||'Vérification indisponible.');
    if(!/^[a-f0-9]{40}$/.test(data.target))throw Error('Révision reçue invalide.');
    if(!data.available){status.textContent='Le PC est déjà à jour.';return;}
    pcUpdateCandidate=data.target;
    status.innerHTML=`<p>Version disponible : <b>${esc(data.target.slice(0,12))}</b>. Le site PC et mobile sera brièvement interrompu pendant la sauvegarde et le redémarrage.</p><form onsubmit="applyPcSiteUpdate(event)"><label>Clé de mise à jour <input name="key" type="password" autocomplete="off" required minlength="43" maxlength="43"></label><button class="btn" type="submit">Sauvegarder et installer</button></form><p class="note">N’installe pas de mise à jour pendant une course ou pendant qu’un autre administrateur modifie le site.</p>`;
  }catch(error){status.textContent=error.message||'Vérification indisponible.';}
  finally{button.disabled=false;}
}
async function applyPcSiteUpdate(event){
  event.preventDefault();const form=event.currentTarget,status=document.getElementById('pc-site-update-status');
  if(!pcUpdateCandidate||!form.elements.key.value)return;
  if(!confirm('Créer une sauvegarde puis installer la version '+pcUpdateCandidate.slice(0,12)+' ? Le site sera temporairement interrompu.'))return;
  const target=pcUpdateCandidate,key=form.elements.key.value;form.elements.key.value='';pcUpdateCandidate=null;
  status.textContent='Demande envoyée. Le PC sauvegarde puis installe la mise à jour…';
  try{const response=await apiPost('/api/admin/mobile-update/apply',{target,key}),data=await response.json().catch(()=>({}));if(!response.ok)throw Error(data.error||'Demande non confirmée.');status.textContent='Demande transmise. Le PC va redémarrer ; vérifie ensuite la version PC et mobile.';}
  catch(error){status.textContent='Demande non confirmée : '+(error.message||'erreur inconnue')+'. Si le site redémarre, attends et consulte l’état avant de réessayer.';}
}
// Replays .acreplay : l'écran d'envoi vit sur /replays (liste des fichiers du
// serveur + téléversement). L'administration ne fait que l'expliquer et y mener.
function renderReplaysAdmin(){
  return `<h2>Replays .acreplay</h2>`
    +`<p class="note">Les replays Assetto Corsa (<code>.acreplay</code>) sont des fichiers volumineux conservés sur le disque du serveur, hors base de données. L’envoi et la liste se font sur une page dédiée, avec ta session administrateur.</p>`
    +`<div class="panel" style="margin:14px 0"><div class="eyebrow">Envoi depuis ce PC</div><h3 style="margin:6px 0">Téléverser un replay</h3>`
    +`<ol class="note" style="margin:8px 0 12px 18px;line-height:1.7"><li>Ouvre la page <b>Replays</b> ci-dessous (session administrateur requise).</li><li>Choisis l’<b>événement</b>, la <b>manche</b> et la <b>course</b>.</li><li>Sélectionne le fichier <code>.acreplay</code> puis « Envoyer le replay ».</li></ol>`
    +`<p class="note" style="margin:0 0 12px">Le site renomme le fichier <code>&lt;événement&gt;-m&lt;manche&gt;-course-&lt;course&gt;.acreplay</code> : aucun renommage manuel. La limite est de 2 Go par fichier (variable <code>REPLAY_MAX_UPLOAD_BYTES</code>).</p>`
    +`<p><a class="btn" href="/replays" target="_blank" rel="noopener">Ouvrir la page Replays et l’envoi →</a></p></div>`
    +`<div class="panel"><div class="eyebrow">Côté serveur</div><h3 style="margin:6px 0">Où vont les fichiers</h3>`
    +`<p class="note" style="margin:0 0 8px">La page /replays indique en direct si les nouveaux envois sont autorisés. Le dossier dépend de <code>REPLAY_DIR</code> (Windows : <code>E:\\gdspreplay</code> par défaut ; sinon <code>data/replays/</code>).</p>`
    +`<p class="note" style="margin:0">Le bouton « activer / désactiver les nouveaux envois » est sur la page Replays ; il ne supprime aucun fichier existant, qui restent téléchargeables depuis l’onglet Replay des événements.</p></div>`;
}
// Carte « Accès direct » d'un onglet d'administration : un lien /admin?tool=…
// rouvre cet écran après connexion, sans passer par le menu.
function adminToolDirectLink(tool){
  const origin=(typeof location!=='undefined'&&location&&location.origin&&location.origin!=='null')?String(location.origin):'';
  const safe=ADMIN_LINK_TOOLS.includes(tool)?tool:'race-control';
  return (origin||'')+'/admin?tool='+safe;
}
function renderAdminToolLinksCard(tool,{idPrefix='cm-race-control',title='Lien vers cet écran',hint='',extra=''}={}){
  const prefix=esc(idPrefix),link='/admin?tool='+esc(tool);
  return `<section class="cm-card cm-links-card"><span class="cm-step">ACCÈS DIRECT</span><h3>${esc(title)}</h3>`
    +`<p>Un raccourci pour rouvrir cette page après connexion : <code>${link}</code>. Le lien n’ouvre que cet onglet d’administration, aucune donnée ni commande serveur.</p>`
    +`<div class="cm-actions"><button type="button" class="btn secondary small" onclick="copyAdminToolLink('${esc(tool)}','${prefix}',this)">Copier le lien</button><code id="${prefix}-direct-link">${link}</code></div>`
    +`<p class="note" style="margin-top:10px" role="status" id="${prefix}-direct-status"></p>`
    +`<p class="note" style="margin-top:10px">${esc(extra||'Aucun réglage n’est appliqué depuis ce lien : il ouvre l’écran, rien de plus.')}</p></section>`;
}
function renderRaceControlLinksCard(){
  return renderAdminToolLinksCard('race-control',{idPrefix:'cm-race-control',extra:'GDSP Race Control s’ouvre dans un nouvel onglet. Teste toute modification hors course officielle.'});
}
function copyAdminToolLink(tool,prefix,button){
  const link=adminToolDirectLink(tool),status=document.getElementById(prefix+'-direct-status'),shown=document.getElementById(prefix+'-direct-link');
  // Repli sans presse-papiers : le lien complet devient sélectionnable sur place,
  // pour un copier manuel qui ne dépend d'aucune permission navigateur.
  const done=ok=>{
    if(!ok&&shown){shown.textContent=link;if(window.getSelection&&document.createRange){const range=document.createRange();range.selectNodeContents(shown);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);}}
    if(status)status.textContent=ok?'Lien copié : '+link:(shown?'Lien sélectionné : copie-le avec Ctrl+C.':'Lien : '+link);
    if(button){const before=button.textContent;button.textContent=ok?'Copié !':(shown?'Ctrl+C':before);setTimeout(()=>{button.textContent=before},1400)}
  };
  try{
    if(navigator.clipboard?.writeText)navigator.clipboard.writeText(link).then(()=>done(true),()=>done(false));
    else done(false);
  }catch(_){done(false)}
}
// L'URL garde l'onglet ouvert quand il vient d'un lien direct (/admin?tool=…) :
// un rechargement ou un favori retombe sur le même écran, sans toucher aux
// liens vers un événement.
function syncAdminToolUrl(tool){
  if(!window.history||!window.location)return;
  const path=window.location.pathname;
  if(!['/admin','/mobile/admin'].includes(path))return;
  // Onglet hors lien direct : l'ancien ?tool= est retiré pour ne pas rouvrir
  // le mauvais écran au rechargement.
  const linked=['telemetry','race-control','general'].includes(tool);
  window.history.replaceState({},'',linked?path+'?tool='+encodeURIComponent(tool):path);
}
function adminTabs(x){if(x!==adminTab&&!confirmLeaveAdminEditor())return;adminTab=x;syncAdminToolUrl(x);render()}
// Event creation (multi only)
async function createEventPrompt(){
  const defaultScale='41,38,35,32,30,28,26,24,22,20,18,17,16,15,14,13,12,11,10,9,8,7,6,5,4,3,2,1';
  const slugOf=v=>String(v.name||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
  // Plateau coché dans l'éditeur (circuit, voitures, date) : repris seulement si on le demande.
  const openEv=currentSlug&&eventContext?(eventContext.name||currentSlug):'';
  const plateau=readLocalModSelection();
  const plateauTracks=plateau?(Array.isArray(plateau.tracks)&&plateau.tracks.length?plateau.tracks:(plateau.track?[plateau.track]:[])):[];
  const hasPlateau=!!plateau&&(plateau.cars.length>0||plateauTracks.length>0);
  const plateauSummary=hasPlateau?[plateau.cars.length?plateau.cars.length+' voiture'+(plateau.cars.length>1?'s':''):'',plateauTracks.map(t=>t.name||t.trackId).join(', ')].filter(Boolean).join(' · '):'';
  const form=await adminForm({title:'Nouvel événement',submit:'Créer l’événement',
    intro:openEv?`Un nouvel événement est créé à côté des autres. « ${openEv} » n’est pas modifié.`:'Un nouvel événement est créé à côté des autres.',
    fields:[
      {key:'name',label:'Nom du championnat/open (ex: Open de Spa 2026) ?',required:true,placeholder:'Open de Spa 2026'},
      {key:'kind',label:'Catégorie de l’événement',type:'select',value:'open',options:EVENT_KINDS.map(k=>({value:k.id,label:k.label}))},
      {key:'slug',label:'Identifiant URL (lettres minuscules, chiffres, tirets, ex: open-spa-2026) ?',value:slugOf,required:true},
      {key:'coef',label:'Coefficient global (rempli selon la catégorie : 1 = Super Series, World Series et course annuelle, 0.75 = Cup Series, 0.5 = Open, 0 = Fiesta et Trackday)',value:v=>String(eventKindMeta(String(v.kind||'open').trim().toLowerCase()).coef)},
      {key:'scale',label:'Barème (points de la 1re à la 28e place, séparés par des virgules) ?',value:defaultScale},
      {key:'long2',label:'Les courses d\'1 heure (une seule course par manche) donnent-elles le double de points ? OK=oui',type:'checkbox'},
      {key:'jokerOn',label:'Activer le classement Joker (meilleures manches retenues) ? OK=oui, Annuler = sans Joker',type:'checkbox'},
      {key:'joker',label:'Nombre de meilleures manches retenues pour le Joker (0 = toutes les manches) ?',value:'5',type:'number',nullOk:true,when:v=>!!v.jokerOn},
      {key:'fastestLap',label:'Bonus meilleur tour en course : points ajoutés au championnat par course (0 = aucun, 1 = +1 pt) ?',value:'0',type:'number',nullOk:true},
      ...(hasPlateau?[{key:'reusePlateau',type:'checkbox',value:!openEv,
        label:(openEv?`Reprendre le plateau de « ${openEv} »`:'Reprendre le plateau coché')+` (${plateauSummary})`,
        hint:'Circuit, voitures et date cochés dans l’onglet Plateau.'}]:[])
    ]});
  if(!form)return;
  const name=String(form.name||'').trim();if(!name)return;
  const kind=String(form.kind||'').trim().toLowerCase();
  if(!EVENT_KIND_MAP[kind])return adminNotice('Type invalide.');
  const slugIn=String(form.slug||'').trim();if(!slugIn)return;
  const defaultCoef=eventKindMeta(kind).coef;
  const coefS=String(form.coef??'');
  const parsedCoef=Number(coefS.replace(',','.').trim());
  const globalCoef=(coefS.trim()!==''&&Number.isFinite(parsedCoef)&&parsedCoef>=0)?parsedCoef:defaultCoef;
  const scale=String(form.scale??'').split(/[,;\s–-]+/).filter(Boolean).map(Number).filter(x=>Number.isFinite(x)&&x>=0).slice(0,28);
  if(!scale.length)return adminNotice('Barème invalide : indique au moins une valeur de points.');
  const long2=!!form.long2,jokerOn=!!form.jokerOn;
  const joker=jokerOn?(+form.joker||0):0;
  const fastestLap=Math.max(0,Math.round(+form.fastestLap||0));
  const cfg={pointsScale:scale,polePoints:1,fastestLapPoints:fastestLap,doubleLongRaces:long2,longRaceMinutes:60,minPercentDistance:0.75,jokerCount:joker,jokerEnabled:jokerOn,globalCoef};
  // Lire les cases au dernier moment : elles représentent exactement le plateau
  // choisi pour ce nouvel événement, sans dépendre d'une ancienne sélection.
  const reuse=hasPlateau&&!!form.reusePlateau;
  const chosenMods=reuse?plateau:{version:1,cars:[],track:null,tracks:[]};
  const chosenTracks=Array.isArray(chosenMods.tracks)&&chosenMods.tracks.length?chosenMods.tracks:(chosenMods.track?[chosenMods.track]:[]);
  const plannedDate=reuse?(document.getElementById('local-mod-date')?.value||''):'';

  const localImports=[];
  let localCircuitError='';
  if(chosenTracks.length){
    const statusEl=document.getElementById('event-poster-status');
    if(statusEl){statusEl.style.color='#132d35';statusEl.textContent='⏳ Lecture des fichiers locaux du circuit…';}
    for(const trk of chosenTracks){
      try{localImports.push(await requestLocalCircuitImport(trk,plannedDate,1));}
      catch(error){if(!localCircuitError)localCircuitError=error.message||String(error);}
    }
  }

  try{await importSelectedLiveries(chosenMods.cars);}catch(error){return adminNotice('Création interrompue : '+error.message);}
  markEventSlugDeleted(slugIn,false);
  const initialData={};
  if(chosenMods&&(chosenMods.cars.length||chosenTracks.length)){
    initialData.modSelection=chosenMods;
    if(chosenMods.cars.length){
      initialData.eventInfo={car:chosenMods.cars.map(c=>c.name).join(' / ')};
      initialData.carSheets=chosenMods.cars.map(localCarSnapshot);
    }
    if(plannedDate&&chosenTracks.length){
      initialData.customCalendar={[plannedDate]:mergeCalendarRoundTracks(null,chosenTracks.map(t=>({track:t.trackId,layout:t.layoutId,trackName:t.name})))};
    }
    const importedRounds=localImports.filter(x=>x&&x.round).map(x=>({...x.round,round:1,label:'M1'}));
    if(importedRounds.length){
      initialData.circuitRounds=importedRounds;
    }
  }
  const r=await apiPost('/api/events',{slug:slugIn,name,kind,pointsConfig:cfg,data:initialData});
  const j=await r.json().catch(()=>({}));
  if(!r.ok)return adminNotice('Erreur : '+(j.error||r.status));
  localModQueuedTracks=[];localModQueuedSlug=slugIn;
  // Reload events list
  const lst=await apiGet('/api/events');const lj=await lst.json().catch(()=>({}));if(Array.isArray(lj.events))events=filterEventsList(lj.events);
  await switchEvent(slugIn);
  let message='Événement créé. Tu peux maintenant importer ses JSON.';
  if(chosenTracks.length){
    const firstImport=localImports.find(x=>x&&x.round)||localImports[0]||null;
    if(firstImport?.round){
      const countTxt=localImports.filter(x=>x&&x.round).length>1?`${localImports.filter(x=>x&&x.round).length} fiches Circuit importées automatiquement pour M1.`:(firstImport.round.technicalUnavailable?'Une fiche Circuit partielle avec les métadonnées disponibles a été enregistrée.':'La fiche Circuit locale a été importée automatiquement.');
      message=`Événement créé. ${countTxt}${localCircuitImportDetails(firstImport)} Tu peux maintenant importer les résultats JSON.`;
    }else{
      const warning=localCircuitImportIssue(firstImport,localCircuitError);
      message=`Événement créé. La fiche Circuit n’a pas pu être importée (${warning}).${plannedDate?' L’entrée au calendrier est conservée.':''}`;
    }
  }
  adminNotice(message);
}
async function renameEvent(slug){
  if(!adminAuth||!backendMulti||!slug)return;
  const listed=events.find(e=>e.slug===slug);
  const currentName=(listed&&listed.name)||(eventContext&&eventContext.slug===slug&&eventContext.name)||slug;
  const entered=await adminAsk('Nouveau titre de l’événement (son identifiant URL ne changera pas) :',currentName,{title:'Renommer l’événement',submit:'Renommer'});
  if(entered===null)return;
  const name=String(entered).trim();
  if(!name||name.length>120){adminNotice('Le titre doit contenir entre 1 et 120 caractères.');return;}
  try{
    const response=await apiPut('/api/events/'+encodeURIComponent(slug),{name});
    const result=await response.json().catch(()=>({}));
    if(!response.ok){adminNotice(result.error||('HTTP '+response.status));return;}
    if(listed){listed.name=name;listed.updated_at=new Date().toISOString();}
    else events.push({slug,name,kind:'championship',updated_at:new Date().toISOString()});
    if(currentSlug===slug&&eventContext&&eventContext.slug===slug)eventContext.name=name;
    render();
    const status=document.getElementById('event-poster-status');
    if(status)status.textContent=`✓ Titre mis à jour : ${name} (identifiant URL conservé : ${slug}).`;
  }catch(error){adminNotice('Modification du titre impossible : '+(error.message||error));}
}
async function deleteEvent(slug){
  if(!backendMulti||!slug)return;
  const evObj=events.find(e=>e.slug===slug)||(eventContext&&eventContext.slug===slug?eventContext:{slug,name:slug});
  if(!confirm(`Supprimer DÉFINITIVEMENT "${evObj.name||slug}" du serveur ? Cette action est irréversible.`))return;
  const hdrs={'Content-Type':'application/json'};
  if(slug===LEGACY_DEFAULT_SLUG){
    // L'événement legacy ("International Series Lola T290 — 2026") est recréé au démarrage du backend
    // si sa ligne est absente de PostgreSQL (ON CONFLICT DO NOTHING). On conserve donc une tombe
    // (_deleted:true) en base et on vide l'ancienne table championship pour qu'il ne revienne jamais.
    const tombCfg=Object.assign({},DEFAULT_POINTS,{_deleted:true});
    const putRes=await authFetch('/api/events/'+encodeURIComponent(slug),{
      method:'PUT',headers:hdrs,body:JSON.stringify({kind:'archive',pointsConfig:tombCfg})
    }).catch(()=>null);
    await apiPost('/api/events/'+encodeURIComponent(slug)+'/data',{_deleted:true,sessions:[],penMap:{},manualDrivers:null,customCalendar:null}).catch(()=>null);
    await apiPost('/api/save-championship',{_reset:true,_deleted:true,sessions:[],penMap:{},manualDrivers:null,customCalendar:null}).catch(()=>null);
    if(!putRes||putRes.status===404){
      const delRes=await authFetch('/api/events/'+encodeURIComponent(slug),{method:'DELETE',headers:{}});
      if(!delRes.ok&&delRes.status!==404){
        const dj=await delRes.json().catch(()=>({}));
        return adminNotice('Erreur : '+(dj.error||delRes.status));
      }
    }else if(!putRes.ok){
      const pj=await putRes.json().catch(()=>({}));
      return adminNotice('Erreur : '+(pj.error||putRes.status));
    }
  }else{
    const r=await authFetch('/api/events/'+encodeURIComponent(slug),{method:'DELETE',headers:{}});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)return adminNotice('Erreur : '+(j.error||r.status));
  }
  markEventSlugDeleted(slug,true);
  if(localStorage.getItem('gdsp_last_event')===slug)localStorage.removeItem('gdsp_last_event');
  events=events.filter(e=>e.slug!==slug);
  if(currentSlug===slug){
    const next=events.find(e=>e.kind==='championship')||events.find(e=>e.kind!=='archive')||events[0];
    if(next){
      try{await loadEvent(next.slug)}catch(e){currentSlug=null;eventContext=null;sessions.length=0;penMap={};}
    }else{
      currentSlug=null;eventContext=null;sessions.length=0;penMap={};
    }
  }
  if(page!=='admin')page='accueil';
  render();
}
async function deleteCurrentEvent(){
  if(!backendMulti||!currentSlug)return;
  await deleteEvent(currentSlug);
}
async function toggleGlobalHidden(id,hide){
  if(!adminAuth)return;
  if(hide)globalHidden[id]=true;else delete globalHidden[id];
  await saveGlobalHidden();render();
}
async function saveGlobalDrivers(){
  if(!adminAuth)return false;
  localStorage.setItem('gdsp_global_drivers',JSON.stringify(globalDriverRegistry));
  try{
    const r=await apiPut('/api/global-drivers',{drivers:globalDriverRegistry});
    if(!r.ok)throw Error('HTTP '+r.status);
    globalDriversWarning='';return true;
  }catch(e){
    globalDriversWarning='Nationalités modifiées localement, mais sauvegarde serveur non confirmée. Réessaie avant de fermer cette page.';
    return false;
  }
}
async function toggleGlobalDriverReload(){await loadGlobalDrivers();render()}
function globalDriversStatus(){
  return globalDriversWarning?`<div class="panel" role="alert"><p>${esc(globalDriversWarning)}</p><button class="btn secondary" onclick="toggleGlobalDriverReload()">Relire le serveur</button>${adminAuth?'<button class="btn secondary" onclick="saveGlobalDrivers().then(()=>render())">Réessayer la sauvegarde locale vers le serveur</button>':''}</div>`:'';
}
// Tous les pilotes de tous les événements (résultats + inscrits AssettoHosting), par identifiant :
// l'identifiant des résultats est le même d'un événement à l'autre pour un même pilote ; les inscrits
// sans résultat ont l'identifiant synthétique des fiches pilotes (eventDrivers()).
function allEventsDriverDirectory(){
  const map=new Map(),names=new Set();
  for(const ev of events){
    const data=ev&&ev.data&&typeof ev.data==='object'?ev.data:{},manual=data.manualDrivers&&typeof data.manualDrivers==='object'?data.manualDrivers:{};
    for(const s of (Array.isArray(data.sessions)?data.sessions:[]))for(const r of ((s&&Array.isArray(s.results))?s.results:[])){
      if(!r||typeof r.id!=='string'||!r.id||r.id.length>120)continue;
      const m=manual[r.id],entry=map.get(r.id)||{id:r.id,name:'',team:'',events:[]};
      entry.name=m&&m.name?String(m.name):(r.name?String(r.name):entry.name);
      if(entry.name)names.add(entry.name.trim().toLocaleLowerCase('fr'));
      if(!entry.events.includes(ev.slug))entry.events.push(ev.slug);
      if((m&&m.team)||r.team)entry.team=String((m&&m.team)||r.team||'');
      map.set(r.id,entry);
    }
  }
  for(const ev of events){
    const data=ev&&ev.data&&typeof ev.data==='object'?ev.data:{},entrants=GDSPEntrantRoles.drivers(Array.isArray(data.ahEntrants)?data.ahEntrants:[]);
    for(const e of entrants){
      const name=String(e&&e.name||'').trim(),key=name.toLocaleLowerCase('fr');
      if(!name||names.has(key))continue;
      const id='ah-entrant-'+shaShort(key),entry=map.get(id)||{id,name,team:String(e.team||''),events:[]};
      if(!entry.events.includes(ev.slug))entry.events.push(ev.slug);
      map.set(id,entry);
    }
  }
  return [...map.values()].sort((a,b)=>a.name.localeCompare(b.name,'fr'));
}
function eventNameOf(slug){const ev=events.find(x=>x.slug===slug);return ev&&ev.name?ev.name:slug}
function filterDriverDirectory(query){
  const q=String(query||'').trim().toLocaleLowerCase('fr');
  for(const row of document.querySelectorAll('#adm-driverdir-rows tr[data-search]'))row.hidden=!!q&&!row.dataset.search.includes(q);
}
function renderDriverDirectory(){
  const loading=!!events.length&&events.some(ev=>!ev.__loaded);
  if(loading)loadAllEventsData().then(ok=>{if(adminTab==='driverdir'&&ok)renderKeepingInput()}).catch(()=>{});
  const drivers=allEventsDriverDirectory(),withFlag=drivers.filter(d=>driverNationality(d.id)).length;
  const rows=drivers.map(d=>`<tr data-search="${esc((d.name+' '+(d.team||'')+' '+d.id).toLocaleLowerCase('fr'))}"><td>${driverFlag(d.id)}<b>${esc(d.name)}</b></td><td>${d.team?esc(d.team):'<span class="muted">—</span>'}</td><td>${d.events.map(s=>esc(eventNameOf(s))).join(' · ')}</td><td>${driverNationalityField(d)}</td></tr>`).join('');
  return `${globalDriversStatus()}<h2>Annuaire des pilotes</h2><p class="note">Tous les pilotes de tous les événements, dans une liste <b>indépendante des événements</b>. Les résultats Assetto Corsa / AssettoHosting ne contiennent aucune nationalité : renseigne le code pays (deux lettres, ex. FR, BE, IT, CH, CA, GB, US) puis <b>🌍 Nationalité</b> ; le drapeau s'affiche partout (classements, résultats, vignettes, fiches, site et mobile). Un champ vidé retire le drapeau. La liste est <b>sauvegardée sur le serveur</b> et partagée entre les administrateurs.</p>${loading?'<p class="note">Chargement des événements… la liste se complète automatiquement.</p>':''}<p class="note">${drivers.length} pilote(s) · ${withFlag} nationalité(s) renseignée(s)</p>${driverNationalityDatalist()}<p class="controls"><input type="search" aria-label="Filtrer l’annuaire" placeholder="Filtrer par nom, équipe ou identifiant" oninput="filterDriverDirectory(this.value)"></p>${drivers.length?`<div class="table-wrap"><table><thead><tr><th>Pilote</th><th>Équipe</th><th>Événements</th><th>Nationalité</th></tr></thead><tbody id="adm-driverdir-rows">${rows}</tbody></table></div>`:'<p class="note">Aucun pilote : importe d’abord des résultats ou des inscrits AssettoHosting.</p>'}`;
}
async function saveLayoutSettings(settings){
  if(!adminAuth)return false;
  try{
    const r=await apiPut('/api/layout-settings',settings);
    if(!r.ok){const j=await r.json().catch(()=>({}));throw Error(j.error||('HTTP '+r.status));}
    const j=await r.json().catch(()=>({}));
    applyLayoutSettings(j);layoutSettingsWarning='';return true;
  }catch(e){layoutSettingsWarning='Mise en page non enregistrée : '+(e&&e.message?e.message:e);return false;}
}
function layoutSettingsStatus(){
  return layoutSettingsWarning?`<div class="panel" role="alert"><p>${esc(layoutSettingsWarning)}</p><button class="btn secondary" onclick="loadLayoutSettings().then(()=>render())">Relire le serveur</button></div>`:'';
}
// Aperçu de la grille Pilotes : vraies vignettes si un événement est sélectionné, sinon tuiles d'exemple.
function pilotGridPreviewHtml(){
  let tiles='';
  try{if(eventContext)tiles=driverGrid(eventDrivers());}catch(_){tiles='';}
  if(tiles)return tiles;
  const demo=[['Alan','Écurie GDSP #1','alan'],['Alexou','Indépendant','alexou'],['Arthur','Écurie GDSP #2','arthur'],['Assassins','Syndicate','assassins'],['Cheucheu','BièreFrite','cheucheu'],['Jim Zplouch','Jaune piscé','alan']];
  return `<div class="pilot-grid" id="drivers">${demo.map(([name,team,img],i)=>`<article class="driver pilot-tile"><div class="pilot-visual"><img loading="lazy" src="/assets/${img}.jpg?v=6" alt="Voiture de ${esc(name)}"><span class="pilot-number">${i+1}</span></div><div class="pilot-body"><h3>${esc(name)}</h3><div class="pilot-team">${esc(team)}</div><div class="pilot-stats"><div><span>Championnat</span><strong>P${i+1}</strong></div><div><span>Points</span><strong>${Math.max(0,30-i*4)}</strong></div></div></div></article>`).join('')}</div>`;
}
function layoutNumberField(id,label,value,rule,handler){
  return `<label class="adm-layout-field"><span>${esc(label)} <small>${rule.min}–${rule.max}</small></span><input type="number" id="${id}" min="${rule.min}" max="${rule.max}" step="${rule.step||1}" value="${esc(value)}" ${handler}></label>`;
}
function renderLayoutAdmin(){
  const p=layoutSettings.png,g=layoutSettings.pilots;
  return `${layoutSettingsStatus()}<h2>Mise en page par défaut</h2><p class="note">Taille des vignettes dans les <b>fiches Discord PNG</b> (podium et tableau), dans la <b>grille Pilotes</b> et dans les autres tableaux et fiches du site (fiche pilote, classements, pilotes engagés) : ce sont les <b>valeurs par défaut de tous les événements</b> (enregistrées sur le serveur, appliquées à tous les visiteurs). Chaque événement peut avoir les siennes : <b>Événements → Création &amp; modification d'événement → Mise en page des vignettes</b>. Les aperçus suivent les champs avant enregistrement.</p><div class="grid admin-grid" style="grid-template-columns:repeat(2,minmax(0,1fr))"><div class="panel"><h3>Fiches Discord PNG</h3><p class="note">Vignette du podium (P1–P3) et miniatures du tableau complet ; le bord droit reste fixe, les noms s'adaptent.</p><div class="adm-layout-fields">${layoutNumberField('lay-podium-w','Podium · largeur (px)',p.podiumThumbW,LAYOUT_RULES.png.podiumThumbW,'onchange="previewDiscordCardPng()"')}${layoutNumberField('lay-podium-h','Podium · hauteur (px)',p.podiumThumbH,LAYOUT_RULES.png.podiumThumbH,'onchange="previewDiscordCardPng()"')}${layoutNumberField('lay-table-w','Tableau · largeur (px)',p.tableThumbW,LAYOUT_RULES.png.tableThumbW,'onchange="previewDiscordCardPng()"')}</div><p class="controls"><button type="button" class="btn secondary small" onclick="previewDiscordCardPng()">🔄 Aperçu de la fiche</button> <span class="note" id="lay-png-status" style="display:inline"></span></p><div class="adm-layout-preview"><img id="lay-png-preview" alt="Aperçu de la fiche Discord PNG" hidden></div></div><div class="panel"><h3>Grille Pilotes du site</h3><p class="note">Vignettes par ligne, format (largeur ÷ hauteur) et marge autour de la voiture.</p><div class="adm-layout-fields">${layoutNumberField('lay-pilots-cols','Vignettes par ligne',g.columns,LAYOUT_RULES.pilots.columns,'oninput="applyPilotPreview()"')}${layoutNumberField('lay-pilots-ratio','Format (largeur ÷ hauteur)',g.ratio,LAYOUT_RULES.pilots.ratio,'oninput="applyPilotPreview()"')}${layoutNumberField('lay-pilots-pad','Marge autour de la voiture (px)',g.padding,LAYOUT_RULES.pilots.padding,'oninput="applyPilotPreview()"')}</div><div class="adm-layout-preview" id="lay-pilots-preview" style="--pilot-cols:${g.columns};--pilot-ratio:${g.ratio};--pilot-pad:${g.padding}px">${pilotGridPreviewHtml()}</div></div>${siteLayoutPanelHtml('lay-',layoutSettings)}</div><p class="controls"><button type="button" class="btn" onclick="saveLayoutSettingsAdmin()">Enregistrer la mise en page</button> <button type="button" class="btn secondary" onclick="resetLayoutSettingsAdmin()">Valeurs par défaut</button> <span class="note" id="lay-status" role="status"></span></p>`;
}
// Identifiants des champs de mise en page : préfixe 'lay-' (Outils du paddock) ou 'evlay-' (événement).
const LAYOUT_FIELD_IDS={png:{podiumThumbW:'podium-w',podiumThumbH:'podium-h',tableThumbW:'table-w'},pilots:{columns:'pilots-cols',ratio:'pilots-ratio',padding:'pilots-pad'},site:{sheetCarW:'site-sheet-w',rankingThumbW:'site-rank-w',entrantsThumbW:'site-entrants-w'}};
function layoutFormIds(prefix){const out={};for(const [g,keys] of Object.entries(LAYOUT_FIELD_IDS)){out[g]={};for(const [k,suffix] of Object.entries(keys))out[g][k]=prefix+suffix;}return out;}
// Panneau « Vignettes du site » (fiche pilote, classements, pilotes engagés) + aperçu aux dimensions choisies.
function siteThumbsPreviewHtml(settings,prefix){
  const s=sanitizeLayoutSettings(settings).site;
  const sheet=siteThumbBox('sheetCarW',s.sheetCarW),rank=siteThumbBox('rankingThumbW',s.rankingThumbW),ent=siteThumbBox('entrantsThumbW',s.entrantsThumbW);
  let sample='';
  try{const d=eventDrivers().find(x=>discordSkinSrc(x));if(d)sample=discordSkinSrc(d);}catch(_){}
  if(!sample)sample='/assets/alan.jpg?v=6';
  const img=cls=>`<img class="${cls}" src="${esc(sample)}" alt="" loading="lazy" onerror="this.hidden=true">`;
  return `<div class="adm-thumbs-preview" id="${prefix}site-preview" style="--car-thumb-w:${rank.w}px;--car-thumb-h:${rank.h}px;--drv-car-max-w:${sheet.w}px;--drv-car-max-h:${sheet.h}px;--entrant-skin-w:${ent.w}px;--entrant-skin-h:${ent.h}px">`
    +`<figure style="width:${sheet.w}px"><span>Fiche pilote · Voiture engagée (max ${sheet.w}×${sheet.h})</span><div class="drv-car-stage" style="min-height:0;padding:0">${img('driver-car')}</div></figure>`
    +`<figure><span>Classements · Voiture (${rank.w}×${rank.h})</span>${img('car-thumb')}</figure>`
    +`<figure><span>Accueil · Pilotes engagés · Livrée (${ent.w}×${ent.h})</span>${img('ev-entrant-skin')}</figure></div>`;
}
function siteLayoutPanelHtml(prefix,settings){
  const ids=layoutFormIds(prefix),s=sanitizeLayoutSettings(settings).site,rules=LAYOUT_RULES.site;
  const f=(key,label)=>layoutNumberField(ids.site[key],label,s[key],rules[key],`oninput="applySiteLayoutPreview('${prefix}')"`);
  return `<div class="panel" style="grid-column:1 / -1"><h3>Vignettes du site (hors grille Pilotes)</h3><p class="note">Taille de la voiture dans la <b>fiche pilote</b> (« Voiture engagée »), de la miniature <b>Voiture</b> des <b>classements</b> et de la <b>livrée</b> du tableau <b>Pilotes engagés</b> de l'accueil de l'événement. Une largeur par vignette, la hauteur garde la proportion actuelle ; l'aperçu suit les champs.</p><div class="adm-layout-fields">${f('sheetCarW','Fiche pilote · largeur max de la voiture (px)')}${f('rankingThumbW','Classements · miniature Voiture (px)')}${f('entrantsThumbW','Pilotes engagés · livrée (px)')}</div>${siteThumbsPreviewHtml(settings,prefix)}</div>`;
}
// Aperçu des vignettes du site : préfixe 'lay-' (Outils du paddock) ou 'evlay-' (événement).
function applySiteLayoutPreview(prefix){
  const el=document.getElementById((prefix||'lay-')+'site-preview');
  applySiteLayoutVars(el,prefix==='evlay-'?eventLayoutFormSettings():layoutFormSettings());
}
function readLayoutForm(){
  const ids=layoutFormIds('lay-'),v=id=>{const el=typeof document!=='undefined'&&document.getElementById?document.getElementById(id):null;return el&&el.value!==undefined&&el.value!==''?Number(el.value):NaN;};
  const out={};for(const g of Object.keys(ids)){out[g]={};for(const k of Object.keys(ids[g]))out[g][k]=v(ids[g][k]);}
  return out;
}
// Champs vides ou hors bornes : valeur actuelle conservée (le serveur refuserait).
function layoutFormSettings(){
  const form=readLayoutForm(),out=JSON.parse(JSON.stringify(layoutSettings));
  for(const [g,rules] of Object.entries(LAYOUT_RULES))for(const [k,r] of Object.entries(rules)){const n=form[g][k];if(Number.isFinite(n)&&n>=r.min&&n<=r.max)out[g][k]=r.step?Math.round(n*10)/10:Math.round(n);}
  return out;
}
function applyPilotPreview(){
  const el=typeof document!=='undefined'&&document.getElementById?document.getElementById('lay-pilots-preview'):null;
  applyPilotLayoutVars(el,layoutFormSettings());
}
async function previewDiscordCardPng(){
  const status=document.getElementById('lay-png-status'),img=document.getElementById('lay-png-preview');
  const settings=layoutFormSettings();
  const card=(typeof buildRankingDiscordCardData==='function'&&buildRankingDiscordCardData())||(typeof buildSessionPodiumCardData==='function'&&buildSessionPodiumCardData());
  if(!card){if(status)status.textContent='Aucune fiche à prévisualiser : sélectionne un événement avec des résultats.';return;}
  if(status)status.textContent='Aperçu…';
  const url=await renderDiscordCardPng(card,{preview:true,png:settings.png});
  if(url&&img){img.src=url;img.hidden=false;}
  if(status)status.textContent=url?'Aperçu à jour (non enregistré).':'Aperçu indisponible sur ce navigateur.';
}
async function saveLayoutSettingsAdmin(){
  const status=document.getElementById('lay-status'),settings=layoutFormSettings();
  if(status)status.textContent='Enregistrement…';
  const ok=await saveLayoutSettings(settings);
  render();
  const el=document.getElementById('lay-status');
  if(el)el.textContent=ok?'Mise en page enregistrée et appliquée à tous les visiteurs.':'Non enregistré : '+(layoutSettingsWarning||'réessaie.');
}
function resetLayoutSettingsAdmin(){
  const ids=layoutFormIds('lay-');
  for(const [g,rules] of Object.entries(LAYOUT_RULES))for(const k of Object.keys(rules)){const el=document.getElementById(ids[g][k]);if(el)el.value=String(rules[k].def);}
  applyPilotPreview();applySiteLayoutPreview('lay-');
  const status=document.getElementById('lay-status');if(status)status.textContent='Valeurs par défaut rétablies dans les champs (à enregistrer).';
}
// ---------- Admin : import de circuits depuis Google Drive ----------
// Le dossier Drive doit être partagé « tout le monde disposant du lien ».
// Aucune clé API Google n'est requise.
const CIR_IMPORT_KEY='gdsp_circuit_import_draft';
function circuitImportDraft(){
  try{return JSON.parse(localStorage.getItem(CIR_IMPORT_KEY)||'null')||{}}catch(e){return {}}
}
function circuitsAdminSet(field,value){
  const d=circuitImportDraft();d[field]=value;
  try{localStorage.setItem(CIR_IMPORT_KEY,JSON.stringify(d))}catch(e){}
}
function renderCircuitsAdmin(){
  const draft=circuitImportDraft();
  return `<div class="controls" style="margin-top:0"><button type="button" class="btn secondary small" onclick="adminOpenTool('refresh')">← Circuits</button></div><h2>Secours manuel &amp; correction de fiche Circuit</h2>
  <p class="note">L’import automatique depuis les mods locaux reste prioritaire à la création d’un événement ou d’une manche. Cet outil Drive est conservé comme <b>solution de secours</b> si le mod n’est pas présent sur le PC serveur, et pour <b>corriger ou remplacer une fiche</b> existante. Partagez le dossier en « Tout le monde disposant du lien », puis collez son adresse. Fichiers lus : <code>fast_lane.ai</code>, <code>surfaces.ini</code>, <code>overlays.ini</code> et <code>ui_track.json</code>.</p>
  <div class="grid" style="grid-template-columns:1fr;gap:14px;margin-top:14px">
    <div class="panel">
      <h3>1 · Dossier du circuit</h3>
      <input id="cir-drive-url" type="text" class="admin-input" style="width:100%"
        placeholder="https://drive.google.com/drive/folders/…"
        value="${esc(draft.driveUrl||'')}" oninput="circuitsAdminSet('driveUrl',this.value)">
      <div style="display:flex;gap:10px;margin-top:10px;flex-wrap:wrap">
        <input id="cir-name" type="text" class="admin-input" style="flex:2;min-width:200px"
          placeholder="Nom du circuit (ex. Watkins Glen 1971)"
          value="${esc(draft.name||'')}" oninput="circuitsAdminSet('name',this.value)">
        <input id="cir-round" type="number" min="1" max="99" class="admin-input" style="flex:0 0 120px"
          placeholder="Manche n°"
          value="${esc(draft.round||'')}" oninput="circuitsAdminSet('round',this.value)">
      </div>
      <div style="margin-top:12px"><button class="btn" onclick="circuitImportRun()">📥 Analyser le dossier Drive</button></div>
      <div id="cir-import-result" style="margin-top:12px"></div>
    </div>
    <div class="panel">
      <h3>2 · Enregistrement</h3>
      <p class="note">L’analyse produit une fiche complète. « Ajouter à l’onglet Circuit » l’enregistre dans l’événement courant (sans redéploiement) ; le même numéro de manche ou le même nom remplace sa fiche actuelle. « Télécharger » sert à archiver le JSON ou à préparer une modification du calendrier statique.</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn" onclick="circuitImportSave()">💾 Ajouter à l'onglet Circuit</button>
        <button class="btn secondary" onclick="circuitImportDownload()">⬇ Télécharger le JSON</button>
        <button class="btn secondary" onclick="circuitImportReset()">Réinitialiser</button>
      </div>
      <p class="note" style="margin-top:10px">La manche est enregistrée dans l'événement courant (<b>${esc((eventContext&&eventContext.name)||'aucun événement sélectionné')}</b>) : elle est visible par tous les visiteurs, sans redéploiement.</p>
      <div id="cir-save-result" style="margin-top:10px"></div>
    </div>
    <div class="panel">
      <h3>Fichiers attendus dans le dossier</h3>
      <ul class="note">
        <li><code>fast_lane.ai</code> — <b>obligatoire</b> : tracé, profil d'altitude, virages.</li>
        <li><code>surfaces.ini</code> — grip et validité des surfaces.</li>
        <li><code>overlays.ini</code> — bornes de secteurs.</li>
        <li><code>ui_track.json</code> — nom et identifiant du circuit.</li>
      </ul>
      <p class="note">Le dossier doit contenir ces fichiers directement (pas dans un sous-dossier).</p>
    </div>
  </div>`;
}
async function circuitImportRun(){
  const box=document.getElementById('cir-import-result');
  const draft=circuitImportDraft();
  const url=(draft.driveUrl||'').trim();
  if(!url){if(box)box.innerHTML=`<p class="note" style="color:#9c3021">Collez d'abord l'adresse du dossier Drive.</p>`;return}
  if(box)box.innerHTML=`<p class="note">Lecture du dossier Drive… (quelques secondes)</p>`;
  try{
    const r=await authFetch('/api/admin/circuits/import',{
      method:'POST',
      headers:Object.assign({'Content-Type':'application/json'},{}),
      body:JSON.stringify({driveUrl:url,name:(draft.name||'').trim()||undefined,round:draft.round?Number(draft.round):undefined})
    });
    const payload=await r.json().catch(()=>({error:'Réponse illisible du serveur'}));
    if(!r.ok) throw new Error(payload.error||('HTTP '+r.status));
    circuitImportShow(payload);
  }catch(e){
    if(box)box.innerHTML=`<p class="note" style="color:#9c3021">✗ ${esc(e.message)}</p>`;
  }
}
function circuitImportShow(payload){
  try{localStorage.setItem(CIR_IMPORT_KEY+'_result',JSON.stringify(payload))}catch(e){}
  const r=payload.round||{};
  const box=document.getElementById('cir-import-result');
  if(!box)return;
  const files=Object.entries(payload.files||{}).map(([k,v])=>`<li><code>${esc(v.name)}</code> — ${esc({line:'tracé',surfaces:'surfaces',overlays:'secteurs',ui:'métadonnées'}[k]||k)}</li>`).join('');
  const warn=(payload.warnings||[]).length
    ? `<ul class="note" style="color:#8a6a1f">${payload.warnings.map(w=>`<li>⚠ ${esc(w)}</li>`).join('')}</ul>`
    : `<p class="note" style="color:#3b6341">✓ Tous les fichiers attendus ont été lus.</p>`;
  box.innerHTML=`<div class="panel" style="background:#fbf7ee">
    <h3 style="margin-top:0">Résultat</h3>
    <table class="cir-surfaces" style="width:100%"><tbody>
      <tr><td class="muted">Circuit</td><td><b>${esc(r.name||'—')}</b></td></tr>
      <tr><td class="muted">Longueur</td><td><b>${nb(r.lengthM||0,0)} m</b></td></tr>
      <tr><td class="muted">Dénivelé</td><td><b>${frNum((r.elevation&&r.elevation.max)-(r.elevation&&r.elevation.min)||0,1)} m</b></td></tr>
      <tr><td class="muted">Virages</td><td><b>${r.cornerCount||0}</b></td></tr>
      <tr><td class="muted">Secteurs</td><td><b>${r.sectorCount||(r.sectorSplits||[]).length||3}</b></td></tr>
      <tr><td class="muted">Surfaces</td><td><b>${(r.surfaces||[]).length}</b></td></tr>
    </tbody></table>
    ${files?`<p class="note" style="margin-top:10px">Fichiers lus :</p><ul class="note">${files}</ul>`:''}
    ${warn}
  </div>`;
}
function circuitImportDownload(){
  let payload=null;
  try{payload=JSON.parse(localStorage.getItem(CIR_IMPORT_KEY+'_result')||'null')}catch(e){}
  const box=document.getElementById('cir-save-result');
  if(!payload||!payload.round){if(box)box.innerHTML=`<p class="note" style="color:#9c3021">Lancez d'abord une analyse.</p>`;return}
  const blob=new Blob([JSON.stringify(payload.round,null,2)],{type:'application/json'});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download='manche-'+(payload.round.round||'nouvelle')+'-'+String(payload.round.name||'circuit').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')+'.json';
  document.body.appendChild(a);a.click();
  setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},1000);
  if(box)box.innerHTML=`<p class="note" style="color:#3b6341">✓ Fichier téléchargé. Ajoutez-le à <code>data/circuits.json</code> (tableau <code>rounds</code>) puis committez.</p>`;
}
async function circuitImportSave(){
  const box=document.getElementById('cir-save-result');
  const say=(txt,color)=>{if(box)box.innerHTML=`<p class="note" style="color:${color||'#586260'}">${txt}</p>`};
  let payload=null;
  try{payload=JSON.parse(localStorage.getItem(CIR_IMPORT_KEY+'_result')||'null')}catch(e){}
  if(!payload||!payload.round){say('Lancez d\'abord une analyse du dossier Drive.','#9c3021');return}
  if(!adminToken){say('Connexion administrateur requise.','#9c3021');return}
  if(!eventContext||!currentSlug){say('Sélectionnez d\'abord un événement (championnat) dans le menu.','#9c3021');return}
  const incoming=payload.round;
  say('Enregistrement en cours…');
  try{
    // On relit l'état serveur pour ne pas écraser une manche ajoutée entre-temps.
    const r=await apiGet('/api/events/'+encodeURIComponent(currentSlug));
    if(!r.ok)throw new Error('Impossible de relire l\'événement (HTTP '+r.status+')');
    const ev=await r.json();
    const data=Object.assign({},(ev&&ev.data)||eventContext.data||{});
    const existing=Array.isArray(data.circuitRounds)?data.circuitRounds.slice():[];
    // Remplacement par numéro de manche, sinon par nom.
    const sameRound=r=>Number.isFinite(Number(incoming.round))&&Number.isFinite(Number(r.round))&&Number(r.round)===Number(incoming.round);
    const sameName=r=>String(r.name||'').toLowerCase()===String(incoming.name||'').toLowerCase();
    const idx=existing.findIndex(r=>sameRound(r)||sameName(r));
    let added=true;
    if(idx>=0){existing[idx]=Object.assign({},existing[idx],incoming);added=false}
    else existing.push(incoming);
    existing.sort((a,b)=>(Number(a.round)||999)-(Number(b.round)||999));
    data.circuitRounds=existing;

    const put=await authFetch('/api/events/'+encodeURIComponent(currentSlug)+'/data',{
      method:'POST',
      headers:Object.assign({'Content-Type':'application/json'},{}),
      body:JSON.stringify(data)
    });
    if(!put.ok){
      let msg='HTTP '+put.status;
      try{const j=await put.json();msg=j.error||j.message||msg}catch(e){}
      throw new Error(msg);
    }
    // Mise à jour locale : la manche apparaît sans rechargement.
    eventContext.data=data;
    circuitsCache=null;circuitsError='';
    try{localStorage.removeItem(CIR_IMPORT_KEY+'_result')}catch(e){}
    say(added?'✓ Manche ajoutée à l\'onglet Circuit.':'✓ Manche mise à jour dans l\'onglet Circuit.','#3b6341');
    setTimeout(()=>{circuitsData().then(()=>renderKeepingInput())},600);
  }catch(e){
    say('✗ Échec : '+esc(e.message),'#9c3021');
  }
}
function circuitImportReset(){
  try{localStorage.removeItem(CIR_IMPORT_KEY);localStorage.removeItem(CIR_IMPORT_KEY+'_result')}catch(e){}
  render();
}
function renderGlobalExclusions(){
  const pilots=new Map();
  allDrivers().forEach(d=>pilots.set(d.id,{name:d.name,team:d.team||''}));
  const ratings=globalPerformanceRatings();
  ratings.forEach(r=>{if(!pilots.has(r.id))pilots.set(r.id,{name:r.name,team:r.team||''})});
  const arr=[...pilots.entries()].map(([id,d])=>({id,name:d.name,team:d.team,hidden:!!globalHidden[id]})).sort((a,b)=>Number(b.hidden)-Number(a.hidden)||a.name.localeCompare(b.name));
  const rows=arr.map(d=>`<tr>
    <td><b>${esc(d.name)}</b>${d.team?`<br><span class="muted">${esc(d.team)}</span>`:''}</td>
    <td>${d.hidden?'<span class="tag archive">exclu</span>':'<span class="tag live">classé</span>'}</td>
    <td>${d.hidden
      ?`<button class="btn secondary small" onclick="toggleGlobalHidden(this.dataset.id,false)" data-id="${esc(d.id)}">Réintégrer</button>`
      :`<button class="btn secondary small" onclick="toggleGlobalHidden(this.dataset.id,true)" data-id="${esc(d.id)}">Exclure du Global</button>`}</td>
  </tr>`).join('');
  return `${exclusionsStatus()}<h2>Classement GLOBAL · pilotes exclus</h2>
    <p class="note">Exclut des pilotes du Classement pilotes (invités, organisateurs, remplaçants, faux comptes). Les autres classements (par événement) ne sont pas affectés. La liste est <b>sauvegardée sur le serveur</b> et partagée entre tous les administrateurs (une copie locale dans le navigateur sert de secours si le serveur est indisponible).</p>
    <p class="note"><b>${Object.keys(globalHidden).length}</b> pilote(s) exclu(s).</p>
    ${adminListFilter('tbody tr','Rechercher un pilote…')}
    ${table(['Pilote','Statut','Action'],rows)}`;
}
async function setEventKind(slug,kind,opts={}){
  const meta=EVENT_KIND_MAP[kind];
  if(!meta){adminNotice('Type invalide.');return false;}
  const label=kind==='archive'?'clôturer':`passer en ${meta.label.toLowerCase()}`;
  if(!opts.skipConfirm&&!confirm(`Valider pour ${label} cet événement ?`))return false;
  try{
    const r=await apiPut('/api/events/'+encodeURIComponent(slug),{kind});
    const j=await r.json().catch(()=>({}));
    if(!r.ok){adminNotice(j.error||'Erreur.');return false;}
    const updatedEv=j.event||null;
    const ev=events.find(e=>e.slug===slug);
    if(ev){
      ev.kind=updatedEv?.kind||kind;
      if(updatedEv?.points_config)ev.points_config=updatedEv.points_config;
      else if(kind!=='archive')ev.points_config={...(ev.points_config||{}),globalCoef:meta.coef};
      ev.updated_at=updatedEv?.updated_at||new Date().toISOString();
    }
    // Recharger le listing
    const lr=await apiGet('/api/events');const lj=await lr.json().catch(()=>({}));
    if(Array.isArray(lj.events))events=filterEventsList(lj.events);
    if(currentSlug===slug){
      // Mettre à jour eventContext sans perdre eventContext.data
      const ec=events.find(e=>e.slug===slug);
      const prevData=(eventContext&&eventContext.slug===slug&&eventContext.data)?eventContext.data:{};
      const nextPts=updatedEv?.points_config||ec?.points_config||(kind!=='archive'?{...(eventContext?.pointsConfig||{}),globalCoef:meta.coef}:(eventContext?.pointsConfig||{}));
      if(ec){eventContext={slug:ec.slug,name:ec.name,kind:ec.kind,pointsConfig:nextPts,data:ec.data||prevData};}
      else if(eventContext&&eventContext.slug===slug){eventContext={...eventContext,kind,pointsConfig:nextPts};}
    }
    render();
    return true;
  }catch(e){adminNotice('Erreur : '+e.message);return false;}
}
async function changeCurrentEventKind(kind){
  if(!adminAuth||!currentSlug)return false;
  if(!EVENT_KIND_MAP[kind]){adminNotice('Type invalide.');return false;}
  if(eventContext&&eventContext.kind===kind)return true;
  const statusEl=document.getElementById('event-poster-status');
  if(statusEl){statusEl.style.color='#132d35';statusEl.textContent='⏳ Mise à jour de la sorte d’événement…';}
  const ok=await setEventKind(currentSlug,kind,{skipConfirm:true});
  const afterStatus=document.getElementById('event-poster-status');
  if(ok&&afterStatus){
    const meta=eventKindMeta(kind);
    afterStatus.style.color='#3b6341';
    afterStatus.textContent=kind==='archive'
      ?'✓ Événement archivé.'
      :`✓ Sorte d’événement enregistrée : ${meta.label} (poids Global ×${formatGlobalCoef(meta.coef)}).`;
  }
  return ok;
}
// ---------- Affiche d'événement (page Classements) ----------
let pendingPosterSlug=null,pendingPosterKey='posterImage';
function saveLocalPosterEntry(slug,dataUrl){
  if(!slug)return;
  try{
    const m=loadLocalPosterMap();
    if(dataUrl)m[slug]=dataUrl;else delete m[slug];
    localStorage.setItem('gdsp_event_posters',JSON.stringify(m));
  }catch(e){}
}
function hasEventPoster(ev){
  if(!ev)return false;
  if(getEventPoster(ev))return true;
  if(currentSlug&&ev.slug===currentSlug&&getEventPoster(eventContext))return true;
  const cfg=ev.points_config||ev.pointsConfig||{};
  return !!cfg.hasPoster;
}
function compressPosterImage(file,thumbnail=false){
  return new Promise((resolve,reject)=>{
    if(!file)return reject(new Error('Aucun fichier sélectionné.'));
    if(typeof file.dataUrl==='string'&&isSafePosterSrc(file.dataUrl))return resolve(file.dataUrl);
    if(typeof FileReader==='undefined')return reject(new Error('Lecture de fichier non supportée.'));
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error('Impossible de lire le fichier image.'));
    reader.onload=()=>{
      const rawDataUrl=String(reader.result||'');
      if(!isSafePosterSrc(rawDataUrl))return reject(new Error("Format d'image non reconnu (utilise PNG, JPG ou WEBP)."));
      if(typeof Image==='undefined'||typeof document==='undefined'||!document.createElement){
        return resolve(rawDataUrl);
      }
      const probeCanvas=document.createElement('canvas');
      if(!probeCanvas||typeof probeCanvas.getContext!=='function')return resolve(rawDataUrl);
      const img=new Image();
      img.onerror=()=>resolve(rawDataUrl);
      img.onload=()=>{
        try{
          const origW=img.naturalWidth||img.width||1400;
          const origH=img.naturalHeight||img.height||950;
          const encodeAt=(maxSide,quality)=>{
            let w=origW,h=origH;
            if(w>maxSide||h>maxSide){
              const ratio=Math.min(maxSide/w,maxSide/h);
              w=Math.max(1,Math.round(w*ratio));
              h=Math.max(1,Math.round(h*ratio));
            }
            const c=document.createElement('canvas');
            c.width=w;c.height=h;
            const ctx=c.getContext('2d');
            if(!ctx)return rawDataUrl;
            ctx.fillStyle='#f4ecd8';
            ctx.fillRect(0,0,w,h);
            ctx.drawImage(img,0,0,w,h);
            return c.toDataURL('image/jpeg',quality);
          };
          if(thumbnail)return resolve(encodeAt(320,0.80));
          let out=encodeAt(1600,0.86);
          if(out.length>750000)out=encodeAt(1400,0.78);
          if(out.length>750000)out=encodeAt(1200,0.72);
          resolve(isSafePosterSrc(out)?out:rawDataUrl);
        }catch(err){resolve(rawDataUrl);}
      };
      img.src=rawDataUrl;
    };
    reader.readAsDataURL(file);
  });
}
function triggerEventPosterUpload(slug,second){
  pendingPosterSlug=slug||currentSlug;pendingPosterKey=second?'posterImage2':'posterImage';
  const inp=document.getElementById('event-poster-input');
  if(!inp){adminNotice("Champ d'import d'affiche introuvable.");return;}
  inp.value='';
  if(typeof inp.click==='function')inp.click();
}
async function handleEventPosterFile(ev){
  const file=ev&&ev.target&&ev.target.files&&ev.target.files[0];
  const slug=pendingPosterSlug||currentSlug;
  if(!file||!slug)return;
  const statusEl=document.getElementById('event-poster-status');
  if(statusEl){statusEl.style.color='#132d35';statusEl.textContent="⏳ Optimisation et envoi de l'affiche sur le serveur…";}
  try{
    const dataUrl=await compressPosterImage(file);
    if(pendingPosterKey==='posterImage2')await saveEventPoster2(slug,dataUrl);
    else await saveEventPoster(slug,dataUrl);
  }catch(e){
    if(statusEl){statusEl.style.color='#9c3021';statusEl.textContent='✗ '+(e.message||e);}
    else adminNotice('Erreur : '+(e.message||e));
  }
}
async function saveEventPoster(slug,dataUrl){
  if(!slug)throw new Error('Événement non spécifié.');
  if(dataUrl&&!isSafePosterSrc(dataUrl))throw new Error('Image invalide.');
  let evName=slug;
  const listed=events.find(x=>x.slug===slug);
  if(listed&&listed.name)evName=listed.name;
  else if(eventContext&&eventContext.slug===slug&&eventContext.name)evName=eventContext.name;

  if(backendMulti){
    const getRes=await apiGet('/api/events/'+encodeURIComponent(slug));
    if(!getRes.ok)throw new Error("Impossible de charger l'événement ("+getRes.status+').');
    const remoteEv=await getRes.json();
    const nextData=Object.assign({},remoteEv.data||{});
    if(!Array.isArray(nextData.sessions))nextData.sessions=[];
    if(!nextData.penMap||typeof nextData.penMap!=='object')nextData.penMap={};
    if(dataUrl)nextData.posterImage=dataUrl;
    else delete nextData.posterImage;

    const postRes=await apiPost('/api/events/'+encodeURIComponent(slug)+'/data',nextData);
    if(!postRes.ok){
      const pj=await postRes.json().catch(()=>({}));
      throw new Error(pj.error||pj.message||('HTTP '+postRes.status));
    }
    const nextCfg=Object.assign({},remoteEv.points_config||(listed&&listed.points_config)||{});
    if(dataUrl)nextCfg.hasPoster=true;
    else delete nextCfg.hasPoster;
    delete nextCfg.posterImage;
    await apiPut('/api/events/'+encodeURIComponent(slug),{pointsConfig:nextCfg}).catch(()=>null);

    if(listed){
      listed.points_config=nextCfg;
      listed.updated_at=new Date().toISOString();
      if(listed.data)listed.data=nextData;
    }
    if(currentSlug===slug&&eventContext){
      eventContext.pointsConfig=nextCfg;
      eventContext.data=Object.assign({},eventContext.data||{},nextData);
      if(!dataUrl&&eventContext.data)delete eventContext.data.posterImage;
    }
  }else{
    if(!eventContext)eventContext={slug:LEGACY_DEFAULT_SLUG,name:evName,kind:'championship',pointsConfig:DEFAULT_POINTS,data:{}};
    if(!eventContext.data)eventContext.data={};
    if(dataUrl)eventContext.data.posterImage=dataUrl;
    else delete eventContext.data.posterImage;
    if(adminToken)await saveRemote();
  }
  saveLocalPosterEntry(slug,dataUrl||'');
  render();
  const statusEl=document.getElementById('event-poster-status');
  if(statusEl){
    statusEl.style.color='#3b6341';
    statusEl.textContent=dataUrl
      ?`✓ Affiche enregistrée pour « ${evName} » (affichée dans l'onglet Accueil de l'événement). Tu peux en tirer les couleurs de la page : « Proposer depuis l’affiche » dans Thème de la page.`
      :`✓ Affiche retirée pour « ${evName} ».`;
  }
}
async function removeEventPoster(slug){
  const listed=events.find(x=>x.slug===slug);
  const label=(listed&&listed.name)||(eventContext&&eventContext.slug===slug&&eventContext.name)||slug;
  if(!confirm(`Retirer l'affiche officielle pour « ${label} » ?`))return;
  try{
    await saveEventPoster(slug,'');
  }catch(e){
    adminNotice('Erreur : '+(e.message||e));
  }
}
// Deuxième affiche (ex. programme à côté d'une affiche paysage) et mise en page.
async function saveEventPoster2(slug,dataUrl){
  if(dataUrl&&!isSafePosterSrc(dataUrl))throw new Error('Image invalide.');
  await saveEventHomePatch(slug,data=>{if(dataUrl)data.posterImage2=dataUrl;else delete data.posterImage2;},dataUrl?'✓ Deuxième affiche enregistrée.':'✓ Deuxième affiche retirée.');
  render();
}
async function removeEventPoster2(slug){
  if(!confirm('Retirer la deuxième affiche ?'))return;
  try{await saveEventPoster2(slug,'');}catch(e){adminNotice('Erreur : '+(e.message||e));}
}
function readPosterLayoutForm(){
  const v=id=>document.getElementById(id)?.value;
  return eventPosterLayout({data:{posterLayout:{size:v('poster-size'),align:v('poster-align'),side:v('poster-side')}}});
}
function previewPosterLayout(){
  const lay=readPosterLayoutForm(),out=document.getElementById('poster-size-value');if(out)out.textContent=lay.size+' %';
  const wrap=document.querySelector('.ev-home-poster .event-poster-wrap');if(!wrap)return;
  wrap.style.width=lay.size+'%';wrap.style.marginLeft=lay.align==='left'?'0':'auto';wrap.style.marginRight=lay.align==='right'?'0':'auto';
  const row=wrap.querySelector('.event-poster-row');if(row&&row.classList)row.classList.toggle('rev',lay.side==='left');
}
async function savePosterLayout(slug){
  const lay=readPosterLayoutForm(),status=document.getElementById('poster-layout-status');
  try{await saveEventHomePatch(slug,data=>{data.posterLayout=lay;},'✓ Mise en page enregistrée.');if(status)status.textContent='✓ Mise en page enregistrée.';}
  catch(e){if(status)status.textContent='✗ '+(e.message||e);else adminNotice('Erreur : '+(e.message||e));}
}
function renderPosterLayoutEditor(slug){
  const safe=esc(String(slug||'')).replace(/'/g,'&#39;'),poster2=getEventPoster2(eventContext),lay=eventPosterLayout(eventContext);
  const opt=(val,label,cur)=>`<option value="${val}" ${cur===val?'selected':''}>${label}</option>`;
  return `<div class="admin-poster-layout" data-edtab="infos"${edTabAttr('infos')} style="margin:0 0 16px;padding:12px;border:1px solid var(--line);background:#fbf7ee"><div class="eyebrow">Affiches · page Accueil</div>
    <p class="note" style="margin:6px 0 10px">Une affiche en paysage laisse de la place : ajoute une 2e affiche (programme, plateau…) à côté. Les deux s’affichent à la même hauteur, et l’une sous l’autre sur téléphone.</p>
    ${poster2?`<img src="${esc(poster2)}" alt="Aperçu 2e affiche" style="display:block;max-width:220px;width:100%;height:auto;border:1px solid var(--line);margin-bottom:10px">`:''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px"><button type="button" class="btn secondary small" onclick="triggerEventPosterUpload('${safe}',true)">🖼️ ${poster2?'Changer':'Ajouter'} la 2e affiche</button>${poster2?`<button type="button" class="btn secondary small" onclick="removeEventPoster2('${safe}')">Retirer la 2e affiche</button>`:''}</div>
    <div class="admin-evhome-grid" oninput="previewPosterLayout()" onchange="previewPosterLayout()">
      <label>Taille · <span id="poster-size-value">${lay.size} %</span><input id="poster-size" data-nodirty type="range" min="30" max="100" step="5" value="${lay.size}"></label>
      <label>Position<select id="poster-align" data-nodirty>${opt('left','À gauche',lay.align)}${opt('center','Centrée',lay.align)}${opt('right','À droite',lay.align)}</select></label>
      <label>Place de la 2e affiche<select id="poster-side" data-nodirty>${opt('right','À droite de l’affiche',lay.side)}${opt('left','À gauche de l’affiche',lay.side)}</select></label>
    </div>
    <button type="button" class="btn small" onclick="savePosterLayout('${safe}')">Enregistrer la mise en page</button> <span id="poster-layout-status" class="note" role="status"></span></div>`;
}
// Thème de la page Événement tiré de l'affiche (data.eventTheme, module assets/event-theme.js).
const EVENT_THEME_FIELDS=[['ink','Fond sombre','Bandeau, en-têtes'],['accent','Couleur vive','Filets, repères'],['red','Couleur forte','Badges, boutons'],['paper','Fond clair','Cartes']];
function renderEventThemeEditor(slug){
  const T=typeof window!=='undefined'&&window.GDSPEventTheme;if(!T)return '';
  const safe=esc(String(slug||'')).replace(/'/g,'&#39;'),raw=eventContext&&eventContext.data&&eventContext.data.eventTheme;
  const cur=Object.assign({},T.DEFAULT,raw&&typeof raw==='object'?raw:{}),on=!!(raw&&raw.enabled!==false),poster=getEventPoster(eventContext);
  const color=k=>/^#[0-9a-f]{6}$/i.test(String(cur[k]||''))?String(cur[k]).toLowerCase():T.DEFAULT[k];
  return `<div class="admin-event-theme" data-edtab="infos"${edTabAttr('infos')} style="margin:0 0 16px;padding:12px;border:1px solid var(--line);background:#fbf7ee"><div class="eyebrow">Thème de la page · tiré de l’affiche</div>
    <p class="note" style="margin:6px 0 10px">Les couleurs et la police des titres de l’affiche habillent la page de l’événement, sur PC et dans l’appli. Le reste du site garde le thème GDSP. Une couleur trop pâle ou trop sombre est corrigée pour rester lisible.</p>
    <label style="display:flex;align-items:center;gap:8px;flex-direction:row;cursor:pointer"><input id="theme-enabled" data-nodirty type="checkbox" ${on?'checked':''} style="width:auto;margin:0"> <b>Activer le thème sur la page de l’événement</b></label>
    <div class="theme-swatches" oninput="previewEventTheme()" onchange="previewEventTheme()">
      ${EVENT_THEME_FIELDS.map(([k,label,hint])=>`<label title="${esc(hint)}">${esc(label)}<input id="theme-${k}" data-nodirty type="color" value="${color(k)}"><small class="muted" style="font-weight:400">${esc(hint)}</small></label>`).join('')}
      <label>Police des titres<select id="theme-font" data-nodirty>${Object.entries(T.FONTS).map(([id,f])=>`<option value="${id}" ${cur.font===id?'selected':''}>${esc(f.label)}</option>`).join('')}</select></label>
    </div>
    <div id="theme-preview" class="theme-preview" style="${T.cssVars({...cur,enabled:true})}"><div class="theme-preview-banner"><small>Championnat · Assetto Corsa</small><b>${esc(eventContext&&eventContext.name||'Événement')}</b></div><div class="theme-preview-body"><span class="tp-tab">Classement</span><span class="tp-badge">3×20</span><span class="tp-accent">Manche 2</span></div></div>
    <p id="theme-contrast" class="note" role="status" style="margin:0 0 8px"></p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">${poster?`<button type="button" class="btn secondary small" onclick="suggestEventTheme()">🎨 Proposer depuis l’affiche</button>`:'<span class="note">Ajoute une affiche pour en tirer les couleurs automatiquement.</span>'}
      <button type="button" class="btn small" onclick="saveEventTheme('${safe}')">Enregistrer le thème</button>
      ${raw?`<button type="button" class="btn secondary small" onclick="resetEventTheme('${safe}')">Revenir au thème GDSP</button>`:''}
      <span id="theme-status" class="note" role="status"></span></div></div>`;
}
function readEventThemeForm(){
  const field=id=>document.getElementById(id),theme={enabled:!!(field('theme-enabled')&&field('theme-enabled').checked)};
  for(const [k] of EVENT_THEME_FIELDS){const v=String(field('theme-'+k)&&field('theme-'+k).value||'').toLowerCase();if(/^#[0-9a-f]{6}$/.test(v))theme[k]=v;}
  theme.font=String(field('theme-font')&&field('theme-font').value||'gdsp');
  return theme;
}
function previewEventTheme(){
  const T=window.GDSPEventTheme,box=document.getElementById('theme-preview');if(!T||!box)return;
  const theme=readEventThemeForm(),norm=T.normalizeTheme({...theme,enabled:true});
  box.setAttribute('style',T.cssVars({...theme,enabled:true}));
  const fixed=['ink','red','paper'].filter(k=>theme[k]&&norm[k]!==theme[k]);
  if(norm.accentOnInk!==norm.accent)fixed.push('accent');
  const note=document.getElementById('theme-contrast');
  if(note)note.textContent=fixed.length?'Ajusté pour la lisibilité : '+fixed.map(k=>EVENT_THEME_FIELDS.find(f=>f[0]===k)[1].toLowerCase()).join(', ')+' (l’aperçu montre le rendu final).':'';
}
// Lit l'affiche dans un petit canevas et en tire 4 couleurs.
function suggestEventTheme(){
  const T=window.GDSPEventTheme,src=getEventPoster(eventContext),status=document.getElementById('theme-status');
  if(!T||!src)return;
  const img=new Image();
  img.onload=()=>{
    try{
      const scale=Math.min(1,160/Math.max(img.naturalWidth||1,img.naturalHeight||1)),w=Math.max(1,Math.round((img.naturalWidth||1)*scale)),h=Math.max(1,Math.round((img.naturalHeight||1)*scale));
      const c=document.createElement('canvas');c.width=w;c.height=h;const ctx=c.getContext('2d');ctx.drawImage(img,0,0,w,h);
      const pal=T.extractPalette(ctx.getImageData(0,0,w,h).data);
      for(const [k] of EVENT_THEME_FIELDS){const el=document.getElementById('theme-'+k);if(el&&pal[k])el.value=pal[k];}
      const on=document.getElementById('theme-enabled');if(on)on.checked=true;
      previewEventTheme();
      if(status){status.style.color='#3b6341';status.textContent='Couleurs proposées depuis l’affiche. Ajuste si besoin puis enregistre.';}
    }catch(e){if(status){status.style.color='#9c3021';status.textContent='✗ Lecture de l’affiche impossible : '+(e.message||e);}}
  };
  img.onerror=()=>{if(status){status.style.color='#9c3021';status.textContent='✗ Affiche illisible.';}};
  img.src=src;
}
async function saveEventTheme(slug){
  const theme=readEventThemeForm(),status=document.getElementById('theme-status');
  try{
    await saveEventHomePatch(slug,data=>{data.eventTheme=theme;},theme.enabled?'✓ Thème enregistré : il habille maintenant la page de l’événement.':'✓ Thème enregistré (désactivé).');
    adminNotice(theme.enabled?'Thème enregistré.':'Thème enregistré (désactivé).');
  }catch(e){if(status){status.style.color='#9c3021';status.textContent='✗ '+(e.message||e);}else adminNotice('Erreur : '+(e.message||e));}
}
async function resetEventTheme(slug){
  try{
    await saveEventHomePatch(slug,data=>{delete data.eventTheme;},'✓ Retour au thème GDSP.');
    adminNotice('Retour au thème GDSP.');
  }catch(e){adminNotice('Erreur : '+(e.message||e));}
}
// Éditeur structuré : les anciennes lignes restent stockées tant qu'on ne les modifie pas.
function structuredRuleExtras(info){
  const rows=Array.isArray(info?.sportingRules)?info.sportingRules:[];
  return rows.filter(r=>r&&!/^(catégorie|categorie|voiture|distribution des points|course longue \(1h\)|bonus pole qualif|meilleur temps en course|règle joker|regle joker)$/i.test(String(r.label||'').trim())).slice(0,12);
}
function renderStructuredFreeRows(group,rows){
  const list=Array.isArray(rows)?rows.slice(0,12):[];
  return `<input type="hidden" id="sr-${group}-count" value="${list.length}">`+list.map((r,i)=>`<div class="admin-rule-row"><label>Intitulé<input id="sr-${group}-label-${i}" maxlength="100" value="${esc(r.label||'')}" placeholder="Intitulé libre"></label><label>Valeur<input id="sr-${group}-value-${i}" maxlength="500" value="${esc(r.value||'')}" placeholder="Texte ou lien"></label><button type="button" class="btn secondary small" onclick="removeStructuredRule('${group}',${i})">Retirer</button></div>`).join('');
}
function readStructuredFreeRows(group){
  const field=id=>document.getElementById(id),count=Number(field(`sr-${group}-count`)?.value||0);
  return Array.from({length:Math.min(12,Math.max(0,count))},(_,i)=>({label:String(field(`sr-${group}-label-${i}`)?.value||'').trim().slice(0,100),value:String(field(`sr-${group}-value-${i}`)?.value||'').trim().slice(0,500)}));
}
function addStructuredRule(group){const rows=readStructuredFreeRows(group);if(rows.length>=12)return adminNotice('Maximum 12 lignes par rubrique.');rows.push({label:'',value:''});document.getElementById('sr-'+group+'-rows').innerHTML=renderStructuredFreeRows(group,rows);updateStructuredPreview();}
function removeStructuredRule(group,index){const rows=readStructuredFreeRows(group);rows.splice(index,1);document.getElementById('sr-'+group+'-rows').innerHTML=renderStructuredFreeRows(group,rows);updateStructuredPreview();}
function toggleStructuredFree(show){const area=document.getElementById('sr-free-area'),add=document.getElementById('sr-add-free');if(area)area.hidden=!show;if(add)add.hidden=show;updateStructuredPreview();}
function toggleStructuredFormat(group){const field=document.getElementById('sr-'+group+'-custom-wrap'),sel=document.getElementById('sr-'+group);if(field&&sel)field.hidden=sel.value!=='custom';updateStructuredPreview();}
const STRUCTURED_FORMAT_PRESETS=['3 × 20 minutes','2 × 20 minutes','2 × 25 minutes','1 × 25 minutes','2 × 30 minutes','1 × 45 minutes','1 × 60 minutes','1 × 1 heure','1 × 90 minutes','1 × 2 heures'],STRUCTURED_FORMAT_MAX=6;
function structuredFormatField(group,label,value,options){
  const known=!value||options.includes(value),selection=known?(value||''):'custom';
  return `<label>${label}<select id="sr-${group}" onchange="toggleStructuredFormat('${group}')"><option value="">À renseigner</option>${options.map(v=>`<option value="${esc(v)}" ${selection===v?'selected':''}>${esc(v)}</option>`).join('')}<option value="custom" ${selection==='custom'?'selected':''}>Personnalisé…</option></select></label><label id="sr-${group}-custom-wrap" ${selection==='custom'?'':'hidden'}>Format personnalisé<input id="sr-${group}-custom" maxlength="100" value="${selection==='custom'?esc(value):''}"></label>`;
}
function structuredInitialFormats(st){
  const list=Array.isArray(st?.formats)?st.formats:[st?.standard,st?.long&&st.long!=='Aucune'?st.long:''];
  const clean=list.map(v=>String(v||'').trim().slice(0,100)).filter(Boolean).slice(0,STRUCTURED_FORMAT_MAX);
  return clean.length?clean:[''];
}
function renderStructuredFormatRows(formats){
  const list=(Array.isArray(formats)&&formats.length?formats:['']).slice(0,STRUCTURED_FORMAT_MAX);
  return `<input type="hidden" id="sr-format-count" value="${list.length}">`+list.map((v,i)=>`<div class="admin-rule-row">${structuredFormatField('format-'+i,'Format '+(i+1),v,STRUCTURED_FORMAT_PRESETS)}${list.length>1?`<button type="button" class="btn secondary small" style="align-self:end;justify-self:start" onclick="removeStructuredFormat(${i})">Supprimer</button>`:''}</div>`).join('');
}
function readStructuredFormats(){
  const value=id=>String(document.getElementById(id)?.value||'').trim(),count=Number(value('sr-format-count')||0);
  return Array.from({length:Math.min(STRUCTURED_FORMAT_MAX,Math.max(0,count))},(_,i)=>(value('sr-format-'+i)==='custom'?value('sr-format-'+i+'-custom'):value('sr-format-'+i)).slice(0,100));
}
function redrawStructuredFormats(list){const el=document.getElementById('sr-formats-rows');if(el)el.innerHTML=renderStructuredFormatRows(list);updateStructuredPreview();}
function addStructuredFormat(){const list=readStructuredFormats();if(list.length>=STRUCTURED_FORMAT_MAX)return adminNotice('Maximum '+STRUCTURED_FORMAT_MAX+' formats de manche.');list.push('');redrawStructuredFormats(list);}
function removeStructuredFormat(index){const list=readStructuredFormats();if(list.length<=1)return;list.splice(index,1);redrawStructuredFormats(list);}
function updateStructuredPreview(){
  const el=document.getElementById('sr-preview-rows');if(!el)return;
  const value=id=>String(document.getElementById(id)?.value||'').trim(),kind=value('sr-kind');
  const rows=[{label:'Événement',value:eventKindMeta(kind).label},{label:'Voiture',value:value('sr-car')||'À renseigner'}];
  const format=readStructuredFormats().filter(Boolean).join(' · ');if(format)rows.push({label:'Manche',value:format});
  rows.push({label:'Barème',value:value('sr-scale').replace(/[,;]+/g,' - ')||'À renseigner'},{label:'Manche à course unique',value:document.getElementById('sr-double')?.checked?'Points doublés ×2':'Barème standard'},{label:'Qualification',value:Number(value('sr-pole'))?'+'+value('sr-pole')+' point(s)':'Aucun bonus'},{label:'Meilleur tour',value:Number(value('sr-fast'))?'+'+value('sr-fast')+' point(s)':'Aucun bonus'},{label:'Joker',value:value('sr-joker')==='on'?'Activé':'Désactivé'});
  rows.push(...readStructuredFreeRows('extra').filter(r=>r.label||r.value));
  const free=document.getElementById('sr-free-area');if(free&&!free.hidden)for(const r of readStructuredFreeRows('free').filter(r=>r.label||r.value))rows.push({label:(value('sr-free-title')||'Rubrique libre')+' · '+r.label,value:r.value});
  el.innerHTML=rows.map(r=>`<div class="sporting-preview-row"><span>${esc(r.label)}</span><b>${esc(r.value)}</b></div>`).join('');
}
function renderStructuredSportingEditor(ev){
  const info=ev?.data?.eventInfo||{},st=info.sportingStructured||{},cfg=pointsConfig(),free=st.free&&typeof st.free==='object'?st.free:null;
  const oldCar=(Array.isArray(info.sportingRules)?info.sportingRules:[]).find(r=>/^(voiture|catégorie|categorie)$/i.test(String(r?.label||'').trim()));
  const car=info.car||oldCar?.value||getEventInfo(ev).car;
  const extra=Array.isArray(st.extra)?st.extra:structuredRuleExtras(info);
  const lola=ev.slug===ACTIVE_LOLA_SLUG;
  const initial=structuredRulesRows({...ev,data:{...(ev.data||{}),eventInfo:{...info,car,sportingStructured:{...st,extra,free}}}},getEventInfo(ev),cfg)||[];
  return `<div class="sporting-layout"><div class="sporting-editor" oninput="updateStructuredPreview()" onchange="updateStructuredPreview()"><div class="sporting-editor-head"><div class="eyebrow">Configuration</div><h3>Règlement sportif</h3><p class="note">Les points enregistrés ici sont appliqués aux classements. Les formats et lignes libres sont descriptifs.</p></div>
    <div class="sporting-section"><h4><span>01</span> Événement &amp; voiture</h4><div class="admin-evhome-grid"><label>Type d’événement<select id="sr-kind">${EVENT_KINDS.map(k=>`<option value="${k.id}" ${ev.kind===k.id?'selected':''}>${esc(k.label)}</option>`).join('')}</select></label><label>Voiture / catégorie<input id="sr-car" maxlength="200" value="${esc(car)}"></label></div></div>
    <div class="sporting-section"><h4><span>02</span> Format des manches</h4><p class="note">Un ou plusieurs formats possibles selon les manches (ex. 3 × 20 min, 2 × 30 min, 1 h).</p><div id="sr-formats-rows" class="admin-sporting-rules">${renderStructuredFormatRows(structuredInitialFormats(st))}</div><button type="button" class="btn secondary small" onclick="addStructuredFormat()">+ Ajouter un format</button></div>
    <div class="sporting-section"><h4><span>03</span> Distribution des points</h4><div class="admin-evhome-grid"><label style="grid-column:1/-1">Barème · de la 1re à la dernière place<input id="sr-scale" value="${esc((cfg.pointsScale||DEFAULT_POINTS.pointsScale).join(', '))}"></label><label>Points qualification · pole<input id="sr-pole" type="number" min="0" max="20" step="1" value="${Number(cfg.polePoints)||0}"></label><label>Points meilleur tour en course<input id="sr-fast" type="number" min="0" max="20" step="1" value="${Number(cfg.fastestLapPoints)||0}"></label><label>Joker<select id="sr-joker"><option value="on" ${jokerEnabledFor(ev,cfg)?'selected':''}>Activé${lola?' · 1 pire manche décomptée':''}</option><option value="off" ${!jokerEnabledFor(ev,cfg)?'selected':''}>Désactivé</option></select><small>Le nombre de manches retenues reste réglable dans le barème ci-dessous.</small></label><label style="flex-direction:row;align-items:center"><input id="sr-double" type="checkbox" ${cfg.doubleLongRaces!==false?'checked':''} ${lola?'disabled':''}> Points doublés ×2 pour une manche à course unique</label></div>${lola?'<p class="note">Le double barème est imposé pour ce championnat Lola historique.</p>':''}<div id="sr-extra-rows" class="admin-sporting-rules">${renderStructuredFreeRows('extra',extra)}</div><button type="button" class="btn secondary small" onclick="addStructuredRule('extra')">+ Ajouter une ligne libre</button></div>
    <div class="sporting-section" id="sr-free-area" ${free?'':'hidden'}><h4><span>04</span> Rubrique libre</h4><div class="admin-evhome-grid"><label style="grid-column:1/-1">Titre de la rubrique<input id="sr-free-title" maxlength="100" value="${esc(free?.title||'')}"></label></div><div id="sr-free-rows" class="admin-sporting-rules">${renderStructuredFreeRows('free',free?.rows||[])}</div><button type="button" class="btn secondary small" onclick="addStructuredRule('free')">+ Ajouter une ligne libre</button> <button type="button" class="btn secondary small" onclick="toggleStructuredFree(false)">Retirer le 04</button></div><button type="button" id="sr-add-free" class="btn secondary small" ${free?'hidden':''} onclick="toggleStructuredFree(true)">+ Ajouter un 04 libre</button>
    <div style="margin-top:16px"><button type="button" class="btn small" onclick="saveStructuredSportingRules()">Enregistrer le règlement</button> <span id="sr-status" class="note" role="status"></span></div></div><aside class="sporting-preview"><div class="sporting-preview-head"><div class="eyebrow">Aperçu public</div><h3>Règlement sportif</h3></div><div id="sr-preview-rows">${initial.map(r=>`<div class="sporting-preview-row"><span>${esc(r.label)}</span><b>${esc(r.value)}</b></div>`).join('')}</div><p class="note">Aperçu indicatif avant enregistrement.</p></aside></div>`;
}
async function saveStructuredSportingRules(){
  if(!adminAuth||!currentSlug)return adminNotice('Session administrateur requise.');
  const get=id=>document.getElementById(id),value=id=>String(get(id)?.value||'').trim(),kind=value('sr-kind');
  const scaleText=value('sr-scale'),parts=scaleText.split(/[,;\s–-]+/).filter(Boolean);
  if(!EVENT_KIND_MAP[kind]||/(^|[,;])\s*[-–]\s*\d/.test(scaleText)||!parts.length||parts.length>28||parts.some(x=>!/^\d+$/.test(x)||Number(x)>10000)){adminNotice('Vérifie le type et le barème : 1 à 28 nombres positifs ou nuls.');return;}
  const pole=value('sr-pole'),fast=value('sr-fast');if(!/^\d+$/.test(pole)||!/^\d+$/.test(fast)||Number(pole)>20||Number(fast)>20){adminNotice('Les bonus doivent être des nombres entiers entre 0 et 20.');return;}
  const formats=readStructuredFormats().filter(Boolean);
  const freeArea=get('sr-free-area'),free=freeArea&&!freeArea.hidden?{title:value('sr-free-title').slice(0,100)||'Rubrique libre',rows:readStructuredFreeRows('free').filter(r=>r.label||r.value)}:null;
  const st={formats,standard:formats[0]||'',long:formats[1]||'',extra:readStructuredFreeRows('extra').filter(r=>r.label||r.value),free};
  const slug=currentSlug,car=value('sr-car').slice(0,200),isLola=slug===ACTIVE_LOLA_SLUG;
  try{
    const r=await apiGet('/api/events/'+encodeURIComponent(slug));if(!r.ok)throw Error('Chargement de l’événement impossible.');
    const remote=await r.json();if(!remote||remote.slug!==slug)throw Error('Événement invalide.');
    const cfg={...DEFAULT_POINTS,...(remote.points_config||{}),pointsScale:parts.map(Number),polePoints:Number(pole),fastestLapPoints:Number(fast),jokerEnabled:value('sr-joker')==='on',doubleLongRaces:isLola?true:!!get('sr-double')?.checked};
    if(cfg.bestLapPoints!==undefined)cfg.bestLapPoints=cfg.fastestLapPoints;
    if(kind!==remote.kind&&kind!=='archive')cfg.globalCoef=eventKindMeta(kind).coef;
    const data={...(remote.data||{}),eventInfo:{...(remote.data?.eventInfo||{}),car,sportingStructured:st}};
    const resp=await apiPut('/api/events/'+encodeURIComponent(slug),{kind,pointsConfig:cfg,data});const out=await resp.json().catch(()=>({}));if(!resp.ok)throw Error(out.error||('HTTP '+resp.status));
    const finalCfg=out.event?.points_config||cfg;
    if(eventContext&&currentSlug===slug)eventContext={...eventContext,kind,pointsConfig:finalCfg,data};
    const listed=events.find(e=>e.slug===slug);if(listed){listed.kind=kind;listed.points_config=finalCfg;listed.data=data;}
    render();const status=get('sr-status');if(status)status.textContent='✓ Règlement et barème enregistrés.';
  }catch(err){const status=get('sr-status');if(status){status.textContent='✗ Non enregistré : '+(err.message||err);status.style.color='#9c3021';}else adminNotice('Non enregistré : '+(err.message||err));}
}
function renderEventSportingRuleRows(rows){
  const rules=Array.isArray(rows)?rows.slice(0,12):[];
  return `<input type="hidden" id="evinfo-rules-count" value="${rules.length}">`
    +rules.map((row,index)=>`<div class="admin-rule-row"><label>Intitulé<input id="evinfo-rule-label-${index}" type="text" maxlength="100" value="${esc(row&&row.label||'')}" placeholder="Ex. Départ"></label><label>Règle / valeur<input id="evinfo-rule-value-${index}" type="text" maxlength="500" value="${esc(row&&row.value||'')}" placeholder="Texte ou lien Markdown"></label><button type="button" class="btn secondary small" aria-label="Retirer cette ligne" onclick="removeEventSportingRule(${index})">Retirer</button></div>`).join('');
}
function readEventSportingRulesEditor(){
  const countEl=document.getElementById('evinfo-rules-count');
  if(!countEl)return null;
  const count=Number(countEl.value);
  if(!Number.isInteger(count)||count<0)return null;
  const value=id=>{const el=document.getElementById(id);return el&&typeof el.value==='string'?el.value.trim():'';};
  return Array.from({length:Math.min(count,12)},(_,index)=>({
    label:value(`evinfo-rule-label-${index}`).slice(0,100),
    value:value(`evinfo-rule-value-${index}`).slice(0,500)
  }));
}
function addEventSportingRule(){
  const rows=readEventSportingRulesEditor();
  if(!rows)return;
  if(rows.length>=12){adminNotice('Maximum 12 lignes de règlement sportif.');return;}
  rows.push({label:'',value:''});
  const box=document.getElementById('evinfo-sporting-rules');
  if(box){box.innerHTML=renderEventSportingRuleRows(rows);const field=document.getElementById(`evinfo-rule-label-${rows.length-1}`);if(field&&field.focus)field.focus();}
}
function removeEventSportingRule(index){
  const rows=readEventSportingRulesEditor();
  if(!rows)return;
  if(index<0||index>=rows.length)return;
  rows.splice(index,1);
  const box=document.getElementById('evinfo-sporting-rules');
  if(box)box.innerHTML=renderEventSportingRuleRows(rows);
}
function eventLayoutFormIds(){return layoutFormIds('evlay-');}
// ---------- Classement par rang : réglage par événement ----------
let rankAdminLevelsLoading=false;
function renderRankRankingEditor(){
  const raw=eventContext&&eventContext.data&&eventContext.data.rankRanking;
  const cfg=raw&&typeof raw==='object'?raw:{};
  const levels=rankLiveLevels();
  if(!levels&&!rankAdminLevelsLoading){
    rankAdminLevelsLoading=true;
    loadAllEventsData().catch(()=>false).finally(()=>{rankAdminLevelsLoading=false;if(page==='admin'&&rankLiveLevels())render();});
  }
  const drivers=(typeof eventDrivers==='function'?eventDrivers():[]).slice().sort((a,b)=>String(a.name).localeCompare(String(b.name)));
  const rows=drivers.map(d=>{
    const e=rankEntryFor(cfg,levels,d.id,d.name),key=rankNameKey(d.name),manual=cfg.overrides&&cfg.overrides[key]||'';
    const auto=levels?(e.level&&e.level<=2?'1-2':'3-4'):'…';
    const levelCell=!levels?'<span class="muted">Calcul…</span>':e.level?levelBadge(e.level,20)+' Niveau '+e.level:'<span class="muted">Sans niveau</span>';
    return `<tr><td>${esc(d.name)}</td><td>${levelCell}</td><td><select data-rank-override="${esc(key)}" aria-label="Catégorie de ${esc(d.name)}"><option value=""${manual?'':' selected'}>Automatique (${auto})</option><option value="haut"${manual==='haut'?' selected':''}>Rangs 1-2</option><option value="bas"${manual==='bas'?' selected':''}>Rangs 3-4</option></select></td></tr>`;
  }).join('');
  return `<div id="rank-ranking-section" style="margin-top:18px;padding-top:14px;border-top:1px dashed #d8ccb4">
    <div class="adm-subhead"><div><div class="eyebrow">Classements · cet événement</div><h3>Classement par rang (niveau Global)</h3></div><span class="tag ${cfg.enabled?'live':''}">${cfg.enabled?'Affiché':'Désactivé'}</span></div>
    <p class="note">Ajoute l’onglet « Par rang » aux Classements : rangs 1-2 (Élite &amp; Confirmé) ensemble, rangs 3-4 (Intermédiaire &amp; Débutant) ensemble. La catégorie suit le <b>niveau Global actuel</b> de chaque pilote. Un pilote sans niveau Global court en rangs 3-4. Tu peux forcer la catégorie d’un pilote ci-dessous.</p>
    <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">
      <label style="display:flex;align-items:center;gap:8px;flex-direction:row;cursor:pointer"><input id="rank-enabled" type="checkbox" ${cfg.enabled?'checked':''} style="width:auto;margin:0"> Afficher le classement par rang</label>
      <label style="display:flex;align-items:center;gap:8px;flex-direction:row">Joker de ce classement : meilleures manches retenues <input id="rank-joker" type="number" min="0" max="30" step="1" value="${esc(String(Number(cfg.jokerCount)||0))}" style="width:70px"> <small class="muted">(0 = toutes)</small></label>
    </div>
    ${rows?`<details style="margin-top:8px"${Object.keys(cfg.overrides||{}).length?' open':''}><summary>Catégorie des pilotes de l’événement (${drivers.length})</summary><div class="table-wrap"><table><thead><tr><th>Pilote</th><th>Niveau Global actuel</th><th>Catégorie</th></tr></thead><tbody>${rows}</tbody></table></div></details>`:'<p class="note">Les pilotes apparaîtront ici après la première importation ou l’inscription.</p>'}
    <div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <button type="button" class="btn small" onclick="saveRankRanking()">💾 Enregistrer le classement par rang</button>
      <span id="rank-status" class="muted" role="status"></span>
    </div>
  </div>`;
}
async function saveRankRanking(){
  if(!adminAuth||!currentSlug)return adminNotice('Session administrateur requise.');
  const setStatus=(text,error)=>{const el=document.getElementById('rank-status');if(el){el.textContent=text;el.style.color=error?'var(--red)':'';}};
  const enabled=!!document.getElementById('rank-enabled')?.checked;
  const jokerCount=Math.max(0,Math.min(30,Math.round(Number(document.getElementById('rank-joker')?.value)||0)));
  // Seuls les pilotes affichés sont modifiés ; les autres choix enregistrés restent.
  const edits=[...document.querySelectorAll('[data-rank-override]')].map(el=>[el.dataset.rankOverride,el.value]);
  setStatus('Enregistrement…');
  try{
    await saveEventHomePatch(currentSlug,data=>{
      const prev=data.rankRanking&&typeof data.rankRanking==='object'?data.rankRanking:{};
      const overrides={...(prev.overrides&&typeof prev.overrides==='object'?prev.overrides:{})};
      for(const [key,value] of edits){if(value==='haut'||value==='bas')overrides[key]=value;else delete overrides[key];}
      data.rankRanking={...prev,enabled,jokerCount,overrides};
    },enabled?'✓ Classement par rang enregistré.':'✓ Classement par rang désactivé.');
    setStatus('✓ Enregistré.');
  }catch(e){setStatus('✗ Non enregistré : '+(e&&e.message?e.message:e),true);}
}
function renderEventLayoutEditor(){
  const own=eventContext&&eventContext.data&&eventContext.data.layout&&typeof eventContext.data.layout==='object'?eventContext.data.layout:null;
  const cur=effectiveLayout(),g=cur.pilots;
  const field=(group,key,label,handler)=>{const id=eventLayoutFormIds()[group][key],r=LAYOUT_RULES[group][key];return layoutNumberField(id,label,cur[group][key],r,handler);};
  return `<div id="evlay-section" style="margin-top:18px;padding-top:14px;border-top:1px dashed #d8ccb4">
    <div class="adm-subhead"><div><div class="eyebrow">Mise en page des vignettes · cet événement</div><h3>Fiches Discord PNG, grille Pilotes &amp; vignettes du site</h3></div><span class="tag ${own?'live':''}">${own?'Réglages propres à cet événement':'Valeurs par défaut'}</span></div>
    <p class="note">Les vignettes peuvent différer d'un événement à l'autre : ces réglages sont enregistrés <b>avec cet événement</b> et remplacent les valeurs par défaut (Outils du paddock → Mise en page par défaut). Aperçus : la fiche PNG se dessine avec les champs ci-dessous ; la grille suit la saisie.</p>
    <div class="grid admin-grid" style="grid-template-columns:repeat(2,minmax(0,1fr))"><div class="panel"><h3>Fiches Discord PNG</h3><div class="adm-layout-fields">${field('png','podiumThumbW','Podium · largeur (px)','onchange="previewEventDiscordCardPng()"')}${field('png','podiumThumbH','Podium · hauteur (px)','onchange="previewEventDiscordCardPng()"')}${field('png','tableThumbW','Tableau · largeur (px)','onchange="previewEventDiscordCardPng()"')}</div><p class="controls"><button type="button" class="btn secondary small" onclick="previewEventDiscordCardPng()">🔄 Aperçu de la fiche</button> <span class="note" id="evlay-png-status" style="display:inline"></span></p><div class="adm-layout-preview"><img id="evlay-png-preview" alt="Aperçu de la fiche Discord PNG" hidden></div></div><div class="panel"><h3>Grille Pilotes du site</h3><div class="adm-layout-fields">${field('pilots','columns','Vignettes par ligne','oninput="applyEventPilotPreview()"')}${field('pilots','ratio','Format (largeur ÷ hauteur)','oninput="applyEventPilotPreview()"')}${field('pilots','padding','Marge autour de la voiture (px)','oninput="applyEventPilotPreview()"')}</div><div class="adm-layout-preview" id="evlay-pilots-preview" style="--pilot-cols:${g.columns};--pilot-ratio:${g.ratio};--pilot-pad:${g.padding}px">${pilotGridPreviewHtml()}</div></div>${siteLayoutPanelHtml('evlay-',cur)}</div>
    <div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button type="button" class="btn small" onclick="saveEventLayoutForm()">💾 Enregistrer la mise en page de cet événement</button><button type="button" class="btn secondary small" onclick="resetEventLayoutForm()" ${own?'':'disabled'}>↩ Revenir aux valeurs par défaut</button><span class="note" id="evlay-status" role="status"></span></div>
  </div>`;
}
function eventLayoutFormSettings(){
  const ids=eventLayoutFormIds(),out=JSON.parse(JSON.stringify(effectiveLayout()));
  const v=id=>{const el=document.getElementById(id);return el&&el.value!==undefined&&el.value!==''?Number(el.value):NaN;};
  for(const [group,rules] of Object.entries(LAYOUT_RULES))for(const [key,r] of Object.entries(rules)){const n=v(ids[group][key]);if(Number.isFinite(n)&&n>=r.min&&n<=r.max)out[group][key]=r.step?Math.round(n*10)/10:Math.round(n);}
  return out;
}
function applyEventPilotPreview(){
  const el=document.getElementById('evlay-pilots-preview');
  applyPilotLayoutVars(el,eventLayoutFormSettings());
}
async function previewEventDiscordCardPng(){
  const status=document.getElementById('evlay-png-status'),img=document.getElementById('evlay-png-preview');
  const card=(typeof buildRankingDiscordCardData==='function'&&buildRankingDiscordCardData())||(typeof buildSessionPodiumCardData==='function'&&buildSessionPodiumCardData());
  if(!card){if(status)status.textContent='Aucune fiche à prévisualiser : importe d’abord des résultats.';return;}
  if(status)status.textContent='Aperçu…';
  const url=await renderDiscordCardPng(card,{preview:true,layout:eventLayoutFormSettings()});
  if(url&&img){img.src=url;img.hidden=false;}
  if(status)status.textContent=url?'Aperçu à jour (non enregistré).':'Aperçu indisponible sur ce navigateur.';
}
async function saveEventLayoutForm(){
  if(!adminAuth)return;
  const slug=currentSlug||LEGACY_DEFAULT_SLUG,status=document.getElementById('evlay-status');
  if(status)status.textContent='Enregistrement…';
  try{
    const settings=eventLayoutFormSettings();
    await saveEventHomePatch(slug,data=>{data.layout=settings;},'✓ Mise en page enregistrée pour cet événement (fiches PNG et grille Pilotes).');
    refreshEventLayout();
    const el=document.getElementById('evlay-status');if(el)el.textContent='Enregistré avec l’événement.';
  }catch(e){
    refreshEventLayout();render();
    const el=document.getElementById('evlay-status');if(el){el.style.color='var(--red)';el.textContent='Non enregistré : '+(e&&e.message?e.message:e);}
  }
}
async function resetEventLayoutForm(){
  if(!adminAuth)return;
  const slug=currentSlug||LEGACY_DEFAULT_SLUG,status=document.getElementById('evlay-status');
  if(status)status.textContent='Enregistrement…';
  try{
    await saveEventHomePatch(slug,data=>{delete data.layout;},'✓ Cet événement revient aux valeurs par défaut de mise en page.');
    refreshEventLayout();
    const el=document.getElementById('evlay-status');if(el)el.textContent='Valeurs par défaut réappliquées.';
  }catch(e){
    refreshEventLayout();render();
    const el=document.getElementById('evlay-status');if(el){el.style.color='var(--red)';el.textContent='Non enregistré : '+(e&&e.message?e.message:e);}
  }
}
async function saveEventInfoForm(){
  if(!currentSlug&&backendMulti)return;
  const slug=currentSlug||LEGACY_DEFAULT_SLUG;
  const val=id=>{const el=document.getElementById(id);return el&&typeof el.value==='string'?el.value.trim():'';};
  const selectedKind=val('evinfo-kind');
  if(backendMulti&&adminAuth&&selectedKind&&EVENT_KIND_MAP[selectedKind]&&eventContext&&eventContext.kind!==selectedKind){
    const ok=await setEventKind(slug,selectedKind,{skipConfirm:true});
    if(!ok)return;
  }
  const noCommEl=document.getElementById('evinfo-no-commission');
  const info={
    ...(eventContext?.data?.eventInfo||{}),
    car:val('evinfo-car'),
    schedule:val('evinfo-schedule'),
    briefing:val('evinfo-briefing'),
    formatText:val('evinfo-format'),
    rulesUrl:val('evinfo-rules'),
    skinsUrl:val('evinfo-skins'),
    registrationUrl:val('evinfo-registration'),
    discordUrl:val('evinfo-discord'),
    ...(noCommEl&&noCommEl.checked?{noCommission:true}:{})
  };
  if(!noCommEl||!noCommEl.checked)delete info.noCommission;
  const ruleDraft=readEventSportingRulesEditor();
  const oldRules=eventContext?.data?.eventInfo?.sportingRules;
  const defaultRules=defaultSportingRules(eventContext,{...getEventInfo(eventContext),car:info.car||getEventInfo(eventContext).car},pointsConfig());
  info.sportingRules=ruleDraft===null
    ?(Array.isArray(oldRules)?oldRules:defaultRules)
    :ruleDraft.filter(row=>row.label||row.value);
  for(const k of ['rulesUrl','skinsUrl','discordUrl','registrationUrl']){
    if(info[k]&&!isSafeHttpUrl(info[k])){
      adminNotice('URL invalide pour '+k+' (doit commencer par https://, http:// ou /).');
      return;
    }
  }
  const hasAny=Object.values(info).some(Boolean);
  try{
    await saveEventHomePatch(slug,d=>{
      if(hasAny)d.eventInfo=info;
      else delete d.eventInfo;
    },'✓ Informations de l’onglet Accueil événement enregistrées.');
    // Le règlement saisi décrit un autre barème que celui appliqué aux classements :
    // proposer de l'appliquer (distribution, pole, meilleur tour…) plutôt que de laisser
    // la page publique afficher une règle qui n'est pas calculée.
    const divergence=info.sportingStructured?'':sportingRulesMismatch(eventContext,pointsConfig());
    const parsed=divergence?parseSportingRulesToPoints(info.sportingRules,pointsConfig()):null;
    if(parsed&&confirm('Le règlement sportif enregistré décrit un barème différent de celui appliqué aux classements :\n\n'+parsed.changes.join(' · ')+'\n\nAppliquer ces règles au barème des classements (Général, Joker, équipes, mobile, fiches Discord) ? OK = oui')){
      const applied=await applySportingRulesToPoints(info.sportingRules,{rerender:true});
      if(applied)return;
    }
  }catch(e){
    const statusEl=document.getElementById('event-poster-status');
    if(statusEl){statusEl.style.color='#9c3021';statusEl.textContent='✗ '+(e.message||e);}
    else adminNotice('Erreur : '+(e.message||e));
  }
}
function triggerEventGalleryUpload(){
  const inp=document.getElementById('event-gallery-input');
  if(!inp){adminNotice("Champ d'import galerie introuvable.");return;}
  inp.value='';
  if(typeof inp.click==='function')inp.click();
}
async function handleEventGalleryFile(ev){
  const files=Array.from(ev&&ev.target&&ev.target.files||[]);
  const slug=currentSlug||LEGACY_DEFAULT_SLUG;
  if(!files.length||!slug)return;
  const capEl=document.getElementById('evgal-caption');
  const caption=capEl&&typeof capEl.value==='string'?capEl.value.trim():'';
  const statusEl=document.getElementById('event-poster-status');
  if(statusEl){statusEl.style.color='#132d35';statusEl.textContent='⏳ Préparation des images (0 / '+files.length+')…';}
  try{
    // Traitement séquentiel pour limiter la mémoire, puis enregistrement unique :
    // si un fichier échoue aucune image du lot ne sera enregistrée partiellement.
    const images=[];
    for(const file of files){
      const dataUrl=await compressPosterImage(file);
      images.push({src:dataUrl,caption,filename:String(file.name||'').slice(0,255)});
      if(statusEl)statusEl.textContent='⏳ Préparation des images ('+images.length+' / '+files.length+')…';
    }
    await saveEventHomePatch(slug,d=>{
      const cur=Array.isArray(d.galleryImages)?d.galleryImages.slice():[];
      d.galleryImages=cur.concat(images);
    },'✓ '+images.length+' image'+(images.length>1?'s ajoutées':' ajoutée')+' à la galerie.');
  }catch(e){
    const message=e&&e.message?e.message:String(e);
    const detail=/HTTP 413|payload too large|entity too large/i.test(message)?'Les données de l’événement dépassent la taille acceptée par le serveur.':message;
    if(statusEl){statusEl.style.color='#9c3021';statusEl.textContent='✗ Import non enregistré : '+detail;}
    else adminNotice('Import non enregistré : '+detail);
  }
}
async function removeEventGalleryImage(idx){
  const slug=currentSlug||LEGACY_DEFAULT_SLUG;
  if(!slug)return;
  try{
    await saveEventHomePatch(slug,d=>{
      const cur=Array.isArray(d.galleryImages)?d.galleryImages.slice():[];
      cur.splice(idx,1);
      if(cur.length)d.galleryImages=cur;
      else delete d.galleryImages;
    },'✓ Image retirée de la galerie.');
  }catch(e){
    adminNotice('Erreur : '+(e.message||e));
  }
}
// Catalogue local : métadonnées uniquement, jamais les fichiers des mods.
let localModsCatalog=null,localModsBusy=false,localModsMessage='',localModQueuedTracks=[],localModQueuedSlug=null;
function syncLocalModQueueScope(){
  if(localModQueuedSlug!==currentSlug){localModQueuedTracks=[];localModQueuedSlug=currentSlug;}
}
async function loadLocalMods(scan=false){
  if(!adminAuth||localModsBusy)return;
  localModsBusy=true;localModsMessage='';render();
  try{
    const response=scan?await apiPost('/api/admin/local-mods/scan',{}):await apiGet('/api/admin/local-mods');
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||('HTTP '+response.status));
    localModsCatalog=data;
    localModsMessage=data.scannedAt?'Catalogue chargé. Les mods absents ne seront pas retirés des événements déjà enregistrés.':'Clique sur Actualiser pour analyser les dossiers du PC serveur.';
  }catch(error){localModsMessage='Erreur : '+error.message;}
  finally{localModsBusy=false;renderKeepingInput();}
}
function localModChoices(){
  syncLocalModQueueScope();
  const saved=eventContext?.data?.modSelection||{};
  const cars=[...(localModsCatalog?.cars||[])],tracks=[...(localModsCatalog?.tracks||[])];
  for(const car of saved.cars||[])if(!cars.some(x=>x.id===car.id))cars.push({...car,unavailable:true});
  const savedTracks=Array.isArray(saved.tracks)&&saved.tracks.length?saved.tracks:(saved.track?[saved.track]:[]);
  for(const st of savedTracks)if(st&&!tracks.some(x=>x.id===st.id))tracks.push({...st,unavailable:true});
  return {cars,tracks,saved};
}
function selectedLocalCarIds(){
  const checkboxes=typeof document.querySelectorAll==='function'
    ?Array.from(document.querySelectorAll('#local-mod-cars input[data-local-car-id]')||[]):[];
  if(checkboxes.length)return new Set(checkboxes.filter(input=>input.checked).map(input=>input.value));
  const legacy=document.getElementById('local-mod-cars');
  return new Set(Array.from(legacy&&legacy.selectedOptions||[],option=>option.value));
}
function updateLocalModCount(){
  const count=document.getElementById('local-mod-car-count');
  if(count)count.textContent=String(selectedLocalCarIds().size);
}
function readLocalModSelection(){
  syncLocalModQueueScope();
  const carsBox=document.getElementById('local-mod-cars'),trackSelect=document.getElementById('local-mod-track');
  if(!carsBox||!trackSelect)return null;
  const choices=localModChoices(),ids=selectedLocalCarIds();
  const toSnapshot=t=>({id:t.id,trackId:t.trackId,layoutId:t.layoutId,name:t.name,country:t.country||'',length:t.length||'',metadataAvailable:t.metadataAvailable===true});
  const pickedTracks=[],seenTracks=new Set();
  for(const qt of localModQueuedTracks){
    const found=choices.tracks.find(item=>item.id===qt.id)||qt;
    if(found&&!seenTracks.has(found.id)){seenTracks.add(found.id);pickedTracks.push(toSnapshot(found));}
  }
  if(trackSelect.value&&!seenTracks.has(trackSelect.value)){
    const found=choices.tracks.find(item=>item.id===trackSelect.value);
    if(found){seenTracks.add(found.id);pickedTracks.push(toSnapshot(found));}
  }
  return {
    version:1,
    cars:choices.cars.filter(car=>ids.has(car.id)).map(localCarSnapshot),
    track:pickedTracks[0]||null,
    tracks:pickedTracks
  };
}
function queueLocalModTrack(){
  syncLocalModQueueScope();
  const trackSelect=document.getElementById('local-mod-track');
  if(!trackSelect||!trackSelect.value)return;
  const {tracks}=localModChoices();
  const found=tracks.find(item=>item.id===trackSelect.value);
  if(!found)return;
  if(!localModQueuedTracks.some(x=>x.id===found.id)){
    localModQueuedTracks.push({id:found.id,trackId:found.trackId,layoutId:found.layoutId,name:found.name,country:found.country||'',length:found.length||'',metadataAvailable:found.metadataAvailable===true});
  }
  trackSelect.value='';
  render();
}
function unqueueLocalModTrack(idx){
  syncLocalModQueueScope();
  localModQueuedTracks.splice(idx,1);
  render();
}
function localCircuitImportDetails(result){
  const warnings=Array.isArray(result?.warnings)?result.warnings:[];
  const completeness=result?.round?.technicalUnavailable
    ?' Les métadonnées disponibles sont conservées, mais le tracé ou le profil technique manque.'
    :'';
  return completeness+(warnings.length?` Avertissements : ${warnings.slice(0,2).join(' ; ')}${warnings.length>2?'…':''}`:'');
}
function nextCircuitRoundNumber(data,dateKey){
  const cleanDate=dateKey?String(dateKey).slice(0,10):'';
  const rows=Array.isArray(data?.circuitRounds)?data.circuitRounds:[];
  const cached=circuitsCache&&Array.isArray(circuitsCache.rounds)?circuitsCache.rounds:[];
  if(cleanDate){
    const sameDateFiche=[...rows,...cached].find(row=>row&&String(row.date||'').slice(0,10)===cleanDate&&Number.isInteger(Number(row.round))&&Number(row.round)>0);
    if(sameDateFiche)return Number(sameDateFiche.round);
  }
  let highest=isLolaEvent()?6:0;
  rows.forEach(row=>{const n=Number(row&&row.round);if(Number.isInteger(n)&&n>highest)highest=n;});
  cached.forEach(row=>{const n=Number(row&&row.round);if(Number.isInteger(n)&&n>highest)highest=n;});
  return highest+1;
}
function upsertLocalCircuitRound(data,incoming){
  if(!data||!incoming||!incoming.name)return;
  const rows=Array.isArray(data.circuitRounds)?data.circuitRounds.slice():[];
  const index=incoming.id?rows.findIndex(row=>row&&row.id===incoming.id):-1;
  if(index>=0)rows[index]={...rows[index],...incoming};
  else rows.push(incoming);
  rows.sort((a,b)=>(Number(a.round)||999)-(Number(b.round)||999)||String(a.date||'').localeCompare(String(b.date||'')));
  data.circuitRounds=rows;
}
function filterLocalModOptions(input,selectId){
  const query=input.value.toLocaleLowerCase('fr');
  const select=document.getElementById(selectId);
  if(!select)return;
  const rows=typeof select.querySelectorAll==='function'?Array.from(select.querySelectorAll('.local-mod-car-option')||[]):[];
  if(rows.length){
    rows.forEach(row=>{
      const check=row.querySelector('input[type="checkbox"]');
      row.hidden=!!query&&!(check&&check.checked)&&!row.textContent.toLocaleLowerCase('fr').includes(query);
    });
    return;
  }
  if(select.options)for(const option of select.options)option.hidden=!!option.value&&!option.selected&&!option.textContent.toLocaleLowerCase('fr').includes(query);
}
async function importSelectedLiveries(cars){
  for(const car of cars){
    const res=await apiPost('/api/admin/cars/import-liveries',{id:car.id});
    if(!res.ok)throw Error('Import des livrées impossible : '+car.name+' (HTTP '+res.status+')');
    const {liveries,logo}=await res.json();
    const saved=eventContext?.data?.carSheets?.find(row=>row.id===car.id);
    if(Array.isArray(liveries))car.liveries=liveries;
    else if(!car.liveries?.length&&saved?.liveries)car.liveries=saved.liveries;
    if(logo)car.logo=logo;
    else if(!car.logo&&saved?.logo)car.logo=saved.logo;
  }
}
async function saveLocalModSelection(){
  if(!adminAuth||!currentSlug)return;
  const selected=readLocalModSelection();if(!selected)return;
  const slug=currentSlug;
  const selectedTracks=Array.isArray(selected.tracks)&&selected.tracks.length?selected.tracks:(selected.track?[selected.track]:[]);
  try{
    await importSelectedLiveries(selected.cars);
    const importedSheets=[];
    for(const trk of selectedTracks){
      const imported=await requestLocalCircuitImport(trk,null,null);
      if(imported?.round)importedSheets.push(imported.round);
    }
    await saveEventHomePatch(slug,data=>{
      const previousCars=Array.isArray(data.modSelection?.cars)?data.modSelection.cars:[];
      const previousName=previousCars.map(car=>car.name).filter(Boolean).join(' / ');
      const previousSheets=Array.isArray(data.carSheets)?data.carSheets:[];
      const oldPool=[...(Array.isArray(data.modSelection?.trackSheets)?data.modSelection.trackSheets:[]),...(data.modSelection?.trackSheet?[data.modSelection.trackSheet]:[])];
      const finalTrackSheets=selectedTracks.map(trk=>{
        const fresh=importedSheets.find(s=>s.trackId===trk.trackId&&(s.layoutId||'')===(trk.layoutId||''));
        const old=oldPool.find(s=>s&&s.trackId===trk.trackId&&(s.layoutId||'')===(trk.layoutId||''));
        if(fresh&&!(fresh.technicalUnavailable&&old?.outline))return fresh;
        return old||fresh||null;
      }).filter(Boolean);
      if(finalTrackSheets.length){
        selected.trackSheet=finalTrackSheets[0];
        selected.trackSheets=finalTrackSheets;
      }else if(selected.track&&selected.track.id===data.modSelection?.track?.id&&data.modSelection?.trackSheet){
        selected.trackSheet=data.modSelection.trackSheet;
      }
      data.modSelection=selected;
      circuitsCache=null;circuitsError='';
      if(selected.cars.length){
        data.eventInfo={...(data.eventInfo||{}),car:selected.cars.map(car=>car.name).join(' / ')};
        data.carSheets=selected.cars.map(car=>{
          const fresh=localCarSnapshot(car);
          const old=previousSheets.find(sheet=>sheet&&sheet.id===fresh.id);
          return !fresh.metadataAvailable&&old?old:fresh;
        });
      }else{
        delete data.carSheets;
        if(data.eventInfo&&data.eventInfo.car===previousName){
          delete data.eventInfo.car;
          if(!Object.values(data.eventInfo).some(Boolean))delete data.eventInfo;
        }
      }
    },'✓ Sélection des voitures, fiche(s) locale(s) et circuit(s) enregistrés pour cet événement.');
    localModQueuedTracks=[];
  }catch(error){adminNotice('Enregistrement impossible : '+error.message);}
}
async function clearEventSavedMods(){
  if(!adminAuth||!currentSlug)return;
  const evName=eventContext?.name||currentSlug;
  if(!confirm(`Vider sur le serveur toutes les voitures et tous les circuits enregistrés pour « ${evName} » (sélection modSelection, fiches Voitures carSheets et fiches Circuits circuitRounds) ?\n\nLes résultats de course, le classement et tes fichiers Assetto Corsa sur le disque ne seront PAS touchés.`))return;
  try{
    await saveEventHomePatch(currentSlug,data=>{
      const prevCars=Array.isArray(data.modSelection?.cars)?data.modSelection.cars:[];
      const prevCarLabel=prevCars.map(c=>c&&c.name).filter(Boolean).join(' / ');
      delete data.modSelection;
      delete data.carSheets;
      delete data.circuitRounds;
      if(data.eventInfo&&prevCarLabel&&data.eventInfo.car===prevCarLabel){
        delete data.eventInfo.car;
        if(!Object.values(data.eventInfo).some(Boolean))delete data.eventInfo;
      }
    },`✓ Voitures et circuits enregistrés vidés sur le serveur pour « ${evName} ».`);
    localModQueuedTracks=[];
    circuitsCache=null;circuitsError='';
    render();
  }catch(error){adminNotice('Impossible de vider la sélection enregistrée : '+(error.message||error));}
}
async function addLocalModRound(){
  if(!adminAuth||!currentSlug)return;
  const selected=readLocalModSelection(),day=document.getElementById('local-mod-date')?.value;
  const selectedTracks=selected?(Array.isArray(selected.tracks)&&selected.tracks.length?selected.tracks:(selected.track?[selected.track]:[])):[];
  if(!selectedTracks.length||!/^\d{4}-\d{2}-\d{2}$/.test(day||''))return adminNotice('Choisis au moins un circuit et une date.');
  const existing=eventContext?.data?.customCalendar?.[day];
  const existingTracks=calendarRoundTracks(existing);
  const incomingEntries=selectedTracks.map(t=>({id:t.id,trackId:t.trackId,layoutId:t.layoutId,trackName:t.name,country:t.country||'',length:t.length||''}));
  const hasNewTracks=existingTracks.length>0&&incomingEntries.some(inc=>!existingTracks.some(old=>old.trackId.toLowerCase()===inc.trackId.toLowerCase()&&(old.layoutId||'').toLowerCase()===(inc.layoutId||'').toLowerCase()));
  if(existing){
    const msg=hasNewTracks
      ?`Une manche est déjà prévue le ${day} (${calendarRoundLabel(existing)}). Ajouter ce(s) circuit(s) à la même manche ?`
      :'Remplacer la manche prévue à cette date ?';
    if(!confirm(msg))return;
  }

  const targetRoundNumber=nextCircuitRoundNumber(eventContext?.data,day);
  const localImports=[];
  let localImportError='';
  for(const t of selectedTracks){
    try{localImports.push(await requestLocalCircuitImport(t,day,targetRoundNumber));}
    catch(error){if(!localImportError)localImportError=error.message||String(error);}
  }
  const primaryImport=localImports.find(x=>x&&x.round)||localImports[0]||null;
  const importIssue=localCircuitImportIssue(primaryImport,localImportError);
  const importedCount=localImports.filter(x=>x&&x.round).length;
  const savedMessage=importedCount
    ?(importedCount>1
      ?`✓ Manche mise à jour au calendrier avec ${importedCount} fiches Circuit.${localCircuitImportDetails(primaryImport)}`
      :primaryImport.round.technicalUnavailable
        ?`✓ Manche ajoutée au calendrier avec une fiche Circuit partielle.${localCircuitImportDetails(primaryImport)}`
        :`✓ Manche ajoutée au calendrier et fiche Circuit locale importée.${localCircuitImportDetails(primaryImport)}`)
    :`✓ Manche ajoutée au calendrier. Fiche Circuit indisponible : ${importIssue}`;

  const previousCalendar=customCalendar;
  try{
    await saveEventHomePatch(currentSlug,data=>{
      const mergedEntry=hasNewTracks
        ?mergeCalendarRoundTracks(data.customCalendar?.[day],incomingEntries)
        :mergeCalendarRoundTracks(null,incomingEntries);
      data.customCalendar={...(data.customCalendar||{}),[day]:mergedEntry};
      customCalendar=data.customCalendar;
      const number=nextCircuitRoundNumber(data,day);
      for(const imp of localImports){
        if(imp?.round){
          upsertLocalCircuitRound(data,{...imp.round,round:number,label:`M${number}`});
          circuitsCache=null;circuitsError='';
        }
      }
    },savedMessage);
    customCalendar=eventContext.data.customCalendar;
    localModQueuedTracks=[];
  }catch(error){customCalendar=previousCalendar;adminNotice('Ajout impossible : '+error.message);}
}
function renderLocalModsPanel(){
  const {cars,tracks,saved}=localModChoices();
  const statuses={available:'Accessible',missing:'Absent (ignoré)',unreadable:'Lecture refusée / erreur','not-scanned':'Pas encore analysé'};
  const sourceName=id=>{const p=localModsCatalog?.sources?.find(s=>s.id===id)?.path||'';return /^[a-z]:/i.test(p)?p.slice(0,2):(id||'catalogue local');};
  const suffix=item=>item.unavailable?' — disponibilité à vérifier':(' — '+sourceName(item.source)+(item.metadataAvailable?'':' · nom de dossier'));
  const selectedCount=(saved.cars||[]).length;
  const queueHtml=localModQueuedTracks.length
    ?`<div id="local-mod-track-queue" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">${localModQueuedTracks.map((qt,qi)=>`<span class="tag" style="display:inline-flex;align-items:center;gap:6px">${esc(qt.name||qt.id)} <button type="button" onclick="unqueueLocalModTrack(${qi})" aria-label="Retirer ${esc(qt.name||qt.id)}" style="background:none;border:none;color:inherit;cursor:pointer;font-weight:700;padding:0">✕</button></span>`).join('')}</div>`
    :'';
  return `<section class="adm-subpanel"><div class="adm-subhead"><div><div class="eyebrow">Mods installés · catalogue du PC serveur</div><h3>Préparer le plateau et le circuit</h3></div><div class="controls" style="margin:0"><button type="button" class="btn secondary small" onclick="loadLocalMods(false)" ${localModsBusy?'disabled':''}>Charger le catalogue</button><button type="button" class="btn small" onclick="loadLocalMods(true)" ${localModsBusy?'disabled':''}>${localModsBusy?'Analyse en cours…':'Actualiser les voitures et circuits'}</button></div></div><p class="note" style="margin-top:0">Lecture seule des dossiers configurés. Aucun mod n’est téléchargé, déplacé ou configuré. Les disques absents sont ignorés ; les premières sources ont priorité sur les doublons.</p>
    <p class="note" role="status">${esc(localModsMessage)}</p>
    ${localModsCatalog?`<p class="note">${localModsCatalog.cars.length} voitures · ${localModsCatalog.tracks.length} circuits / variantes${localModsCatalog.scannedAt?' · analysés le '+esc(new Date(localModsCatalog.scannedAt).toLocaleString('fr-FR')):''}</p><ul class="note">${localModsCatalog.sources.map(s=>`<li>${esc(s.path)} : ${esc(statuses[s.status]||s.status)}</li>`).join('')}</ul>${localModsCatalog.warnings.length?`<details><summary>Avertissements de lecture (${localModsCatalog.warnings.length})</summary><ul class="note">${localModsCatalog.warnings.map(w=>'<li>'+esc(w)+'</li>').join('')}</ul></details>`:''}`:''}
    <div class="grid local-mod-selection-grid"><div><label for="local-mod-car-search">Voitures à engager (<span id="local-mod-car-count">${selectedCount}</span> sélectionnée(s))</label><input id="local-mod-car-search" type="search" placeholder="Rechercher une voiture…" oninput="filterLocalModOptions(this,'local-mod-cars')"><div id="local-mod-cars" class="local-mod-car-list" role="group" aria-label="Voitures de l’événement">${cars.length?cars.map(car=>`<label class="local-mod-car-option"><input type="checkbox" data-local-car-id value="${esc(car.id)}" ${(saved.cars||[]).some(item=>item.id===car.id)?'checked':''} onchange="updateLocalModCount()"><span><b>${esc(car.name)}</b><small>${esc(car.brand||car.category||'Voiture')} · ${esc(car.id)}${suffix(car)}</small></span></label>`).join(''):'<span class="note">Aucune voiture chargée. Clique sur « Actualiser » pour analyser les mods installés.</span>'}</div><p class="note">Coche simplement une ou plusieurs voitures : cette sélection sera reprise lors de la création de l’événement.</p></div>
      <div style="display:flex;flex-direction:column;gap:10px"><label style="display:flex;flex-direction:column;gap:5px;font-size:12px;font-weight:700;color:#586260">Circuit(s) / variante(s) de la manche<input type="search" placeholder="Rechercher un circuit…" oninput="filterLocalModOptions(this,'local-mod-track')"><select id="local-mod-track" aria-label="Circuit et variante" style="width:100%"><option value="">— Sans circuit sélectionné —</option>${tracks.map(track=>`<option value="${esc(track.id)}" ${saved.track?.id===track.id?'selected':''}>${esc(track.name+' ['+track.id+']'+suffix(track))}</option>`).join('')}</select></label><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button type="button" class="btn secondary small" onclick="queueLocalModTrack()">+ Ajouter ce circuit à la manche</button><span class="note" style="margin:0">Permet d’associer plusieurs circuits à une même manche.</span></div>${queueHtml}<label style="display:flex;flex-direction:column;gap:5px;font-size:12px;font-weight:700;color:#586260">Date de la manche (optionnelle à la création)<input type="date" id="local-mod-date" style="background:#fbf7ec;border:1px solid #b3a78e"></label></div></div>
    <p class="note">À la création d’un événement ou d’une manche, la fiche Circuit est importée automatiquement lorsque les fichiers techniques du mod sont disponibles. Tu peux ajouter plusieurs circuits sur une même date en les ajoutant à la liste ou en cliquant à nouveau sur « Ajouter la manche sélectionnée » avec la même date.</p>
    <div class="controls" style="margin-bottom:0">${currentSlug?`<button type="button" class="btn" onclick="saveLocalModSelection()">Enregistrer la sélection · ${esc(eventContext?.name||currentSlug)}</button><button type="button" class="btn secondary" onclick="addLocalModRound()">Ajouter la manche sélectionnée</button><button type="button" class="btn secondary" onclick="clearEventSavedMods()">🧹 Vider voitures &amp; circuits enregistrés</button>`:''}<button type="button" class="btn secondary" onclick="createEventPrompt()">+ Créer un événement avec cette sélection</button></div></section>`;
}
async function openEventSheetTab(tab){
  eventSheetTab=tab;render();
  if(tab==='settings'||!isLolaEvent()||adminCircuitBase)return;
  try{
    const res=await apiGet('/data/circuits.json');
    if(!res.ok)throw new Error('HTTP '+res.status);
    const base=await res.json();
    if(!Array.isArray(base.rounds))throw new Error('Calendrier invalide');
    adminCircuitBase=base.rounds;adminCircuitError='';
  }catch(e){adminCircuitError=e.message;}
  render();
}
function adminSheetRounds(data){
  const merged=mergeCircuitRounds(isLolaEvent()?(adminCircuitBase||[]):[],(data.circuitRounds||[]).filter(r=>!staleCircuitFiche(r,data)));
  return merged.concat(eventCircuitPlaceholders(merged,data));
}
function renderEventSheetTools(showNav=true){
  if(!currentSlug||!eventContext||eventSheetTab==='settings')return '';
  const nav=!showNav?'':`<div class="controls" style="margin-top:0"><button type="button" class="btn secondary small" onclick="openEventSheetTab('settings')">← Retour à la gestion des événements</button></div>`;
  if(isLolaEvent()&&!adminCircuitBase)return nav+`<p class="note">${adminCircuitError?'Calendrier indisponible : '+esc(adminCircuitError)+'. Cliquez à nouveau sur l’onglet pour réessayer.':'Chargement du calendrier…'}</p>`;
  const data=eventContext.data||{},rows=adminSheetRounds(data);
  const heading=`<h3>${esc(eventContext.name)}</h3><p id="event-poster-status" class="note" role="status"></p>`;
  if(eventSheetTab==='refresh')return nav+heading+'<p class="note">Relire les fichiers du circuit et publier la fiche de cette manche, sans ajouter de manche au calendrier.</p>'+ (rows.map((r,i)=>{
    const source=r.driveFolderId?'Drive':r.localTrackId||r.trackId?'Mod local':'';
    return `<div class="admin-round" style="margin-bottom:10px"><b>${esc(r.label)} · ${esc(r.name)}</b> ${esc(r.date||'')} · ${source?`<button type="button" class="btn secondary small" onclick="refreshEventCircuit(${i},this)">Actualiser depuis ${source}</button>`:'Source inconnue : utilise le secours Drive depuis la fiche Circuit.'}</div>`;
  }).join('')||'<p class="note">Aucune manche associée.</p>');
  const entries=[...eventCarSheets(eventContext).map(r=>['car',r]),...rows.map(r=>['track',r])];
  const seen=new Set();
  const forms=entries.map(([kind,r])=>{
    const key=sheetTextKey(kind,r),value=data.sheetTranslations?.[key]||'';
    if(seen.has(key)||(!r.description&&!value))return '';seen.add(key);
    return `<section class="admin-round" style="margin-bottom:12px"><h3>${kind==='car'?'Voiture':'Circuit'} · ${esc(r.name)}</h3><details open><summary>Texte original du mod</summary><p style="white-space:pre-wrap">${esc(r.description||'')}</p></details><label>Traduction française<textarea class="admin-input" style="display:block;width:100%" rows="5" maxlength="6000" data-key="${esc(key)}">${esc(value)}</textarea></label><button type="button" class="btn" style="margin-top:8px" onclick="saveSheetTranslation(this)">Enregistrer la traduction</button></section>`;
  }).join('');
  return nav+heading+'<p class="note">La fiche publique affiche le français. Videz le champ pour revenir au texte original.</p>'+(forms||'<p class="note">Aucune description importée à traduire.</p>');
}
async function saveSheetTranslation(button){
  if(!adminAuth||!currentSlug)return;
  const field=button.parentElement.querySelector('textarea'),key=field.dataset.key,value=field.value.trim().slice(0,6000);
  button.disabled=true;
  try{
    await saveEventHomePatch(currentSlug,data=>{
      const texts={...data.sheetTranslations};
      if(value)texts[key]=value;else delete texts[key];
      data.sheetTranslations=texts;
    },'Traduction enregistrée.');
  }catch(e){adminNotice('Traduction non enregistrée : '+e.message);}finally{button.disabled=false;}
}
async function refreshEventCircuit(index,button){
  if(!adminAuth||!currentSlug)return;
  const slug=currentSlug,old=adminSheetRounds(eventContext.data)[index];
  if(!old)return;
  button.disabled=true;button.textContent='Lecture en cours…';
  try{
    let result;
    if(old.driveFolderId){
      const res=await apiPost('/api/admin/circuits/import',{driveUrl:old.driveFolderId,round:old.round});
      result=await res.json();if(!res.ok)throw new Error(result.error||'Import Drive impossible');
    }else{
      result=await requestLocalCircuitImport({trackId:old.localTrackId||old.trackId,layoutId:old.localLayoutId||old.layoutId||'',name:old.name},old.date,old.round);
    }
    if(!result.round)throw new Error(localCircuitImportIssue(result));
    if(old.outline&&result.round.technicalUnavailable)throw new Error('Tracé illisible : la fiche complète existante est conservée.');
    await saveEventHomePatch(slug,data=>{
      const target=currentSlug===slug&&adminSheetRounds(data).find(r=>r.round===old.round);
      if(!target||sheetTextKey('track',target)!==sheetTextKey('track',old)||target.date!==old.date)throw new Error('La manche a changé. Rechargez l’événement.');
      const rows=[...(data.circuitRounds||[])];
      let i=rows.findIndex(r=>old.id&&r.id===old.id);
      if(i<0)i=rows.findIndex(r=>Number(r.round)===old.round&&sheetTextKey('track',r)===sheetTextKey('track',old));
      if(i<0&&rows.filter(r=>Number(r.round)===old.round).length<=1)i=rows.findIndex(r=>Number(r.round)===old.round);
      if(i<0)i=rows.findIndex(r=>!Number(r.round)&&sheetTextKey('track',r)===sheetTextKey('track',old)&&r.name===old.name);
      const fresh={...result.round,round:old.round,label:target.label,technicalUnavailable:!!result.round.technicalUnavailable,
        sectorFractions:result.round.sectorFractions||[],importWarnings:result.warnings||[],importedFiles:Object.values(result.files||{}).map(f=>f.name)};
      for(const k of ['date','dateLabel','status','winner','stats','format','id'])if(target[k]!=null)fresh[k]=target[k];
      if(!fresh.hero&&target.hero)fresh.hero=target.hero;
      if(Array.isArray(target.profiles)&&target.profiles.length){
        fresh.layoutKey=target.layoutKey;
        fresh.profiles=target.profiles.map(p=>p.key!==target.layoutKey?p:{...p,lengthM:fresh.lengthM,lengthStr:fresh.lengthStr,elevation:fresh.elevation,outline:fresh.outline,profile:fresh.profile});
      }
      if(i<0)rows.push(fresh);else rows[i]={...rows[i],...fresh};
      data.circuitRounds=rows;
    },'Fiche actualisée.'+localCircuitImportDetails(result));
    if(currentSlug===slug){circuitsCache=null;circuitsError='';}
  }catch(e){adminNotice('Fiche non actualisée : '+e.message);}finally{button.disabled=false;button.textContent='Actualiser depuis '+(old.driveFolderId?'Drive':'Mod local');}
}
async function backfillCircuitWorldProjection(){
  const data=eventContext&&eventContext.data;
  if(!data||typeof data!=='object'||!adminToken)return {refreshed:0,missing:0};
  const candidates=[];
  if(Array.isArray(data.circuitRounds))candidates.push(...data.circuitRounds);
  if(data.modSelection?.trackSheet)candidates.push(data.modSelection.trackSheet);
  if(Array.isArray(data.modSelection?.trackSheets))candidates.push(...data.modSelection.trackSheets);
  const need=candidates.filter(r=>r&&r.outline&&r.outline.path&&!r.outline.worldProjection&&(r.driveFolderId||r.localTrackId||r.trackId));
  if(!need.length)return {refreshed:0,missing:0};
  const cache=new Map();
  let refreshed=0,missing=0;
  for(const row of need){
    const key=row.driveFolderId?('drive:'+row.driveFolderId):('local:'+(row.localTrackId||row.trackId)+':'+(row.localLayoutId||row.layoutId||''));
    if(!cache.has(key)){
      try{
        const res=await fetchCircuitRoundRefresh(row);
        cache.set(key,res&&res.round&&!res.round.technicalUnavailable&&res.round.outline&&res.round.outline.worldProjection?res.round:null);
      }catch(_){
        cache.set(key,null);
      }
    }
    const fresh=cache.get(key);
    if(fresh){
      row.outline=fresh.outline;
      if(Array.isArray(row.profiles)&&row.profiles.length){
        row.profiles=row.profiles.map(p=>(p&&(!row.layoutKey||p.key===row.layoutKey))?{...p,outline:fresh.outline}:p);
      }
      refreshed++;
    }else{
      missing++;
    }
  }
  if(refreshed>0){circuitsCache=null;circuitsError='';}
  return {refreshed,missing};
}
function openEventsSubTab(tab){if(tab!=='editor'&&eventsSubTab==='editor'&&!confirmLeaveAdminEditor())return;eventsSubTab=tab==='editor'?'editor':'catalog';render();}
async function editAdminEvent(slug){
  if(!slug)return;
  if(currentSlug!==slug&&!await loadEvent(slug)){adminNotice('Impossible de charger cet événement.');return;}
  eventSheetTab='settings';eventsSubTab='editor';render();
}
async function selectEditorEvent(slug){
  if(!slug)return;
  if(slug!==currentSlug&&!confirmLeaveAdminEditor()){render();return;}
  if(!await loadEvent(slug)){adminNotice('Impossible de charger cet événement.');render();return;}
  round=0;sessionIndex=0;selectedRaceAdj=null;commissionIncidentSession='';commissionIncidentPilot='';driverId='';compareA='';compareB='';
  eventsSubTab='editor';render();
}
async function setArchiveOriginalKind(slug,kind){
  if(!adminAuth||!slug||!kind)return;
  try{
    const r=await apiPut('/api/events/'+encodeURIComponent(slug),{originalKind:kind});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(j.error||'Erreur de sauvegarde');
    const ev=events.find(e=>e.slug===slug);
    if(ev)ev.points_config=j.event?.points_config||{...(ev.points_config||{}),originalKind:kind};
    if(eventContext?.slug===slug)eventContext.pointsConfig=ev?.points_config||eventContext.pointsConfig;
    render();
  }catch(e){adminNotice('Catégorie non enregistrée : '+e.message);render();}
}
function renderEventParticipantsEditor(){
  if(!eventContext||!currentSlug)return '';
  const data={...(eventContext.data||{}),sessions};
  const participants=GDSPEventCarFilter.participants(data);
  const roles=[['pilot','Pilote'],['staff','Staff'],['streamer','Streamer'],['guest','Guest'],['removed','Retiré']];
  const rows=participants.map(p=>`<div class="adm-driver"><b>${esc(p.name)}</b>${p.ambiguous?'<span class="note">Nom partagé : inscription à vérifier séparément.</span>':''}<select data-participant-id="${esc(p.id)}" aria-label="Rôle de ${esc(p.name)}">${roles.map(([id,label])=>`<option value="${id}" ${p.role===id?'selected':''}>${label}</option>`).join('')}</select><button type="button" class="btn secondary small" onclick="this.parentElement.querySelector('select').value='removed'">Retirer</button></div>`).join('');
  const unidentified=sessions.reduce((n,s)=>n+(Array.isArray(s?.results)?s.results:[]).filter(r=>r&&(r.id==null||String(r.id)==='')).length,0);
  return `<section class="adm-subpanel"><h3>Participants de l’événement</h3><p class="note">Seuls les pilotes comptent dans les résultats et classements de cet événement. Staff, Streamer, Guest et Retiré sont exclus, sans effacer les données. Pour rétablir une personne, choisis Pilote et enregistre.</p>${unidentified?`<p class="note" role="alert">⚠ ${unidentified} ligne(s) sans identifiant ne peuvent pas être attribuées à un participant automatiquement.</p>`:''}${rows||'<p class="note">Aucun participant détecté.</p>'}<button type="button" class="btn small" onclick="saveEventParticipants()">Enregistrer les participants</button></section>`;
}
async function saveEventParticipants(){
  if(!adminAuth||!currentSlug){adminNotice('Connexion administrateur requise.');return}
  const allowed=new Set(['pilot','staff','streamer','guest','removed']);
  const entries=[...document.querySelectorAll('[data-participant-id]')].map(el=>[el.dataset.participantId,el.value]).filter(([id,role])=>id&&allowed.has(role));
  try{await saveEventHomePatch(currentSlug,data=>{
    const roles=Object.assign(Object.create(null),data.participantRoles&&typeof data.participantRoles==='object'&&!Array.isArray(data.participantRoles)?data.participantRoles:{});
    for(const [id,role] of entries)roles[id]=role;
    data.participantRoles=roles;
  },'Participants enregistrés.');}
  catch(e){adminNotice('Enregistrement impossible : '+(e.message||e));}
}
function renderEligibleCarsEditor(){
  if(!eventContext||!currentSlug)return '';
  const data=eventContext.data||{},selected=Array.isArray(data.eligibleCarModels)?data.eligibleCarModels:[];
  const available=new Set(selected.filter(x=>typeof x==='string'&&x.trim()));
  let unknown=0;
  for(const s of sessions)for(const r of (s.results||[])){
    if(r&&typeof r.model==='string'&&r.model.trim())available.add(r.model.trim());
    else if(r)unknown++;
  }
  for(const e of (Array.isArray(data.ahEntrants)?data.ahEntrants:[]))if(typeof e?.car==='string'&&e.car.trim())available.add(e.car.trim());
  for(const c of (Array.isArray(data.modSelection?.cars)?data.modSelection.cars:[]))if(typeof c?.id==='string'&&c.id.trim())available.add(c.id.trim());
  const norm=x=>String(x).trim().toLowerCase();
  const models=[...available].sort((a,b)=>a.localeCompare(b));
  const options=models.map(model=>`<label style="display:flex;align-items:center;gap:8px"><input type="checkbox" data-eligible-model="${esc(model)}" ${selected.some(v=>norm(v)===norm(model))?'checked':''}> <code>${esc(model)}</code></label>`).join('');
  return `<section class="adm-subpanel"><h3>Voitures admises aux résultats</h3><p class="note">Coche les modèles de course de cet événement. Aucun modèle coché : tous les résultats sont conservés. Les résultats d’un modèle non coché ne comptent pas dans les classements ; les données sources restent conservées. Les modèles inconnus restent comptés.</p>${options||'<p class="note">Aucun modèle détecté : importe d’abord des résultats ou sélectionne des voitures.</p>'}${unknown?`<p class="note" role="alert">⚠ ${unknown} ligne(s) de résultats sans modèle identifié restent comptées.</p>`:''}<button type="button" class="btn small" onclick="saveEligibleCars()">Enregistrer les voitures admises</button></section>`;
}
async function saveEligibleCars(){
  if(!adminAuth||!currentSlug){adminNotice('Connexion administrateur requise.');return}
  const models=[...document.querySelectorAll('[data-eligible-model]')].filter(el=>el.checked).map(el=>el.dataset.eligibleModel).filter(Boolean);
  try{await saveEventHomePatch(currentSlug,data=>{if(models.length)data.eligibleCarModels=models;else delete data.eligibleCarModels;},'Voitures admises enregistrées.');}
  catch(e){adminNotice('Enregistrement impossible : '+(e.message||e));}
}
function renderEventsAdmin(){
  const sheetTools=renderEventSheetTools();
  if(sheetTools&&eventSheetTab!=='settings')return sheetTools;

  const fileInput=`<input type="file" id="event-poster-input" accept="image/*" style="display:none" onchange="handleEventPosterFile(event)"><input type="file" id="event-gallery-input" accept="image/*" multiple style="display:none" onchange="handleEventGalleryFile(event)">`;
  const activeEv=currentSlug&&eventContext?eventContext:null;
  const safeCurrentSlug=activeEv?String(activeEv.slug||currentSlug||'').replace(/'/g,"\\'"):'';
  const isCatalog=eventsSubTab!=='editor';
  const subTabs=`${fileInput}<div class="adm-subtabs" role="tablist" aria-label="Gestion des événements">
    <button type="button" role="tab" id="adm-ev-tab-catalog" aria-selected="${isCatalog}" aria-controls="adm-ev-panel-catalog" onclick="openEventsSubTab('catalog')">Catalogue des événements <span class="adm-subtabs-badge">${events.length}</span></button>
    <button type="button" role="tab" id="adm-ev-tab-editor" aria-selected="${!isCatalog}" aria-controls="adm-ev-panel-editor" onclick="openEventsSubTab('editor')">${activeEv?'Modifier l’événement':'Nouvel événement'} <span class="adm-subtabs-badge">${activeEv?esc(activeEv.name||currentSlug||''):'Nouveau'}</span></button>
  </div><div id="event-poster-status" class="note" role="status" style="margin:10px 0 0"></div>`;

  const row=(e)=>{
    const safe=e.slug.replace(/'/g,"\\'");
    const isCurrent=currentSlug===e.slug;
    const tag = eventKindTagHtml(e.kind,{admin:true});
    const posterOn=hasEventPoster(e);
    let actions;
    if(e.kind==='archive'){
      const original=e.points_config?.originalKind||'';
      actions=`<label>Catégorie d’origine <select aria-label="Catégorie d’origine de ${esc(e.name)}" data-slug="${esc(e.slug)}" onchange="setArchiveOriginalKind(this.dataset.slug,this.value)"><option value="">À renseigner</option>${EVENT_KINDS.filter(k=>k.id!=='archive').map(k=>`<option value="${k.id}" ${original===k.id?'selected':''}>${esc(k.label)}</option>`).join('')}</select></label>
               <button class="btn secondary small" onclick="setEventKind('${safe}','championship')">Réactiver en GDSP Super Series</button>
               <button class="btn secondary small" onclick="setEventKind('${safe}','open')">Réactiver en open</button>`;
    }else{
      actions=`<button class="btn secondary small" onclick="setEventKind('${safe}','archive')">🏁 Clôturer (archiver)</button>`;
    }
    const posterBtns=posterOn
      ?`<button class="btn secondary small" onclick="triggerEventPosterUpload('${safe}')">🖼️ Changer l'affiche</button><button class="btn secondary small" onclick="removeEventPoster('${safe}')" title="Retirer l'affiche">✕ Affiche</button>`
      :`<button class="btn secondary small" onclick="triggerEventPosterUpload('${safe}')">🖼️ Insérer une affiche</button>`;
    return `<tr class="${isCurrent?'adm-ev-current-row':''}">
      <td>${tag}</td>
      <td><b>${esc(e.name)}</b>${isCurrent?' <span class="tag" style="margin-left:6px">▶ En cours</span>':''}<br><span class="muted" style="font-size:12px">${esc(e.slug)}</span></td>
      <td>${e.points_config&&e.points_config.globalCoef!=null?'×'+formatGlobalCoef(e.points_config.globalCoef):'—'}</td>
      <td>${posterOn?'<span class="tag live">✓ Active</span>':'<span class="muted">—</span>'}</td>
      <td>${new Date(e.updated_at).toLocaleDateString('fr-FR')}</td>
      <td style="text-align:right">
        <div class="adm-ev-actions">
          <button class="btn small" onclick="editAdminEvent('${safe}')">Éditer</button>
          <button class="btn secondary small" onclick="switchEvent('${safe}')">Ouvrir</button>
          <button class="btn secondary small" onclick="renameEvent('${safe}')">Modifier le titre</button>
          ${posterBtns}
          ${actions}
          <button class="btn secondary small" style="border-color:var(--red);color:var(--red)" onclick="deleteEvent('${safe}')">Supprimer</button>
        </div>
      </td>
    </tr>`;
  };
  const catalogPanel=`<div id="adm-ev-panel-catalog" class="adm-tabpanel" role="tabpanel" aria-labelledby="adm-ev-tab-catalog"${isCatalog?'':' hidden'}>
    <div class="adm-events-topbar" style="margin-top:0">
      <div class="adm-events-topbar-actions">
        <button type="button" class="btn" onclick="createEventPrompt()">+ Créer un événement</button>
        ${activeEv?`<button type="button" class="btn secondary" onclick="openEventsSubTab('editor')">Modifier l’événement courant →</button>`:''}
      </div>
      ${activeEv?`<div class="adm-active-pill">Événement courant : <b>${esc(activeEv.name||currentSlug||'')}</b></div>`:''}
    </div>
    <section class="adm-subpanel-light" style="margin-top:0">
      <div class="adm-subhead"><div><div class="eyebrow">Catalogue · ${events.length} événement(s)</div><h3>Championnats, endurances, cups, opens et archives</h3></div></div>
      ${events.length?table(['Type','Événement','Coeff','Affiche','Mis à jour','Actions'],events.map(row)):'<p class="note">Aucun événement enregistré pour le moment.</p>'}
    </section>
    <section class="adm-subpanel-light">
      <div class="adm-subhead"><div><div class="eyebrow">AssettoHosting · GDSP #1 et GDSP #2</div><h3>Créer un événement depuis AssettoHosting</h3></div><button type="button" class="btn secondary small" onclick="ahScanChamps()">🔍 Scanner les serveurs AH</button></div>
      <p class="note" style="margin:0">Liste les championnats et opens des deux serveurs avec leur barème (PRACTICE et événements « test » filtrés). « + Créer » ajoute l’événement au portail ; ses sessions s’importent ensuite depuis « Importer les résultats ».</p>
      <div id="ah-champs-result"></div>
    </section>
  </div>`;

  const currentPoster=getEventPoster(eventContext);
  const rawInfo=(eventContext&&eventContext.data&&eventContext.data.eventInfo)||{};
  const currentInfo=getEventInfo(eventContext);
  const sportingRulesForEditor=Array.isArray(rawInfo.sportingRules)?rawInfo.sportingRules:defaultSportingRules(eventContext,currentInfo,pointsConfig());
  const gallery=getEventGallery(eventContext);
  const evHomeEditor=activeEv?`<section class="adm-subpanel">
    <div class="adm-subhead">
      <div><div class="eyebrow">Événement courant · Onglet Accueil public</div><h3>${esc(eventContext.name||currentSlug||'')}</h3></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="btn secondary small" onclick="scanCurrentEventAH()">⟳ Actualiser depuis AssettoHosting</button>
        <button type="button" class="btn secondary small" onclick="go('event')">Voir l'Accueil événement →</button>
        <button type="button" class="btn secondary small" onclick="openEventSheetTab('translation')">🌐 Traduire les fiches</button>
        ${currentPoster?`<button type="button" class="btn secondary small" onclick="removeEventPoster('${safeCurrentSlug}')">Retirer l'affiche</button>`:''}
      </div>
    </div>
    <div id="ah-current-sync" aria-live="polite"></div>
    ${currentPoster?`<img data-edtab="infos"${edTabAttr('infos')} src="${esc(currentPoster)}" alt="Aperçu affiche" style="display:block;max-width:440px;width:100%;height:auto;border:1px solid var(--line);margin-bottom:14px">`:''}
    ${currentPoster?renderPosterLayoutEditor(currentSlug):''}
    ${renderEventThemeEditor(currentSlug)}
    <div class="admin-evhome-grid">
      <label style="grid-column:1 / -1" data-edtab="infos"${edTabAttr('infos')}>Sorte d’événement (poids dans Global)
        <select id="evinfo-kind" data-nodirty aria-label="Sorte d’événement" onchange="changeCurrentEventKind(this.value)">
          ${EVENT_KINDS.map(k=>`<option value="${k.id}" ${(eventContext.kind||'championship')===k.id?'selected':''}>${esc(k.label)}${k.id==='archive'?' (saison terminée)':` — poids Global ×${formatGlobalCoef(k.coef)}`}</option>`).join('')}
        </select>
        <small>Modifie immédiatement le type affiché et le coefficient dans le classement Global (actuel : ×${formatGlobalCoef(pointsConfig().globalCoef??eventKindMeta(eventContext.kind).coef)}).</small>
      </label>
      <label style="grid-column:1 / -1;display:flex;align-items:center;gap:8px;flex-direction:row;cursor:pointer" data-edtab="infos"${edTabAttr('infos')}>
        <input id="evinfo-no-commission" type="checkbox" ${rawInfo.noCommission||NO_COMMISSION_KINDS.has(eventContext.kind)?'checked':''} ${NO_COMMISSION_KINDS.has(eventContext.kind)?'disabled':''} style="width:auto;margin:0">
        <span><b>Sans Commission de course</b> <small class="muted">(${NO_COMMISSION_KINDS.has(eventContext.kind)?'automatique pour les Opens, Fiestas et Trackdays':'masque Commission sur l’événement et désactive les réclamations'})</small></span>
      </label>
      <label data-edtab="infos"${edTabAttr('infos')}>Voiture / Catégorie<input id="evinfo-car" type="text" value="${esc(rawInfo.car||'')}" placeholder="Ex : Lola T290 · Prototypes historiques"></label>
      <label data-edtab="infos"${edTabAttr('infos')}>Horaires / Rendez-vous<input id="evinfo-schedule" type="text" value="${esc(rawInfo.schedule||'')}" placeholder="Ex : Mercredi 21h00 · Essais 20h30"></label>
      <label style="grid-column:1 / -1" data-edtab="infos"${edTabAttr('infos')}>Présentation / Briefing de l'événement<textarea id="evinfo-briefing" rows="14" style="field-sizing:content;min-height:280px;max-height:75vh;line-height:1.5;resize:vertical" placeholder="Texte d'accueil affiché sur l'onglet Accueil de l'événement…">${esc(rawInfo.briefing||'')}</textarea></label>
      <p class="note" style="grid-column:1 / -1;margin:0" data-edtab="infos"${edTabAttr('infos')}>Les liens des encadrés s'affichent comme des pastilles avec icône (serveur, live timing, inscription, circuit, voiture). Utilisez les boutons ci-dessous, ou écrivez <code>[Libellé] &lt;https://…&gt;</code>.</p>
      <div class="ev-link-insert" style="grid-column:1 / -1" data-edtab="infos"${edTabAttr('infos')}><span class="muted" style="font-size:11px">Insérer un lien :</span>${BRIEFING_LINKS.map(item=>`<button type="button" class="btn secondary small" onclick="insertBriefingLink('${item.key}')" title="${esc(item.hint)}">${gdspIcon(item.icon)}${esc(item.label)}</button>`).join('')}</div>
      <label style="grid-column:1 / -1" data-edtab="regles"${edTabAttr('regles')}>Précision format sportif (optionnel)<input id="evinfo-format" type="text" value="${esc(rawInfo.formatText||'')}" placeholder="Laisser vide pour le résumé automatique du barème"></label>
      <div style="grid-column:1 / -1" data-edtab="regles"${edTabAttr('regles')}>${renderStructuredSportingEditor(eventContext)}<details style="margin-top:12px"><summary>Anciennes lignes du règlement (conservées)</summary><p class="note">Les lignes historiques restent enregistrées. Le nouveau règlement structuré prend leur place à l’affichage après son enregistrement.</p><div id="evinfo-sporting-rules" class="admin-sporting-rules">${renderEventSportingRuleRows(sportingRulesForEditor)}</div><button type="button" class="btn secondary small" style="margin-top:8px" onclick="addEventSportingRule()">+ Ajouter une ligne de règlement</button></details></div>
      <div style="grid-column:1 / -1" data-edtab="regles"${edTabAttr('regles')}>${renderRankRankingEditor()}</div>
      <label data-edtab="infos"${edTabAttr('infos')}>Lien Règlement PDF (optionnel)<input id="evinfo-rules" type="text" value="${esc(rawInfo.rulesUrl||'')}" placeholder="https://..."></label>
      <label data-edtab="infos"${edTabAttr('infos')}>Lien Pack Skins / Mod (optionnel)<input id="evinfo-skins" type="text" value="${esc(rawInfo.skinsUrl||'')}" placeholder="https://..."></label>
      <label data-edtab="infos"${edTabAttr('infos')}>Lien d’inscription (encadré Pilotes engagés)<input id="evinfo-registration" type="text" value="${esc(rawInfo.registrationUrl||'')}" placeholder="https://…"><small>Si vide, l’icône ouvre le lien Discord.</small></label>
      <label data-edtab="infos"${edTabAttr('infos')}>Lien Discord (optionnel)<input id="evinfo-discord" type="text" value="${esc(rawInfo.discordUrl||'')}" placeholder="https://discord.gg/kDZXwRgRS"></label>
    </div>
    <div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap" data-edtab="regles"${edTabAttr('regles')}>
      <button type="button" class="btn secondary small" onclick="saveEventInfoForm()">💾 Enregistrer les lignes du règlement</button>
    </div>
    <div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap" data-edtab="infos"${edTabAttr('infos')}>
      <button type="button" class="btn small" onclick="saveEventInfoForm()">💾 Enregistrer les infos</button>
      <span class="muted">Astuce : pour ajouter des manches « À venir » au calendrier, utilise l'onglet <b>Manches</b>.</span>
    </div>
    <div data-edtab="visuels"${edTabAttr('visuels')}>${renderEventLayoutEditor()}
    <div style="margin-top:18px;padding-top:14px;border-top:1px dashed #d8ccb4">
      <div class="eyebrow">Autres images · Galerie (${gallery.length})</div><p class="note">Les photos sont regroupées par circuit quand le nom du fichier correspond à une manche. Les anciennes photos sans nom de fichier restent dans « Autres photos ».</p>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px">
        <input id="evgal-caption" type="text" class="admin-input" placeholder="Légende optionnelle pour les images sélectionnées…" style="min-width:240px">
        <button type="button" class="btn secondary small" onclick="triggerEventGalleryUpload()">📷 Ajouter des images à la galerie</button>
      </div>
      ${gallery.length?`<div class="admin-gal-thumbs">${gallery.map((g,idx)=>`<div class="admin-gal-thumb"><button type="button" class="admin-gal-del" title="Retirer" onclick="removeEventGalleryImage(${idx})">✕</button><img src="${esc(g.src)}" alt="${esc(g.caption||'Photo')}"><div class="muted" style="font-size:10px;margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(g.caption||'Sans légende')}</div></div>`).join('')}</div>`:''}
    </div></div>
  </section>`:'';

  const editorPanel=`<div id="adm-ev-panel-editor" class="adm-tabpanel" role="tabpanel" aria-labelledby="adm-ev-tab-editor"${isCatalog?' hidden':''}>
    <div class="adm-events-topbar" style="margin-top:0">
      <div class="adm-events-topbar-actions">
        ${activeEv?'':`<button type="button" class="btn" onclick="createEventPrompt()">+ Créer un événement</button>`}
        ${events.length?`<select data-nodirty aria-label="Événement à modifier" onchange="selectEditorEvent(this.value)"><option value="">— Événement à modifier —</option>${events.map(e=>`<option value="${esc(e.slug)}" ${e.slug===currentSlug?'selected':''}>${esc(e.name)}</option>`).join('')}</select>`:''}
        ${activeEv?`<button type="button" class="btn secondary" onclick="triggerEventPosterUpload('${safeCurrentSlug}')">🖼️ ${hasEventPoster(activeEv)?'Changer':'Insérer'} l'affiche</button>
        <button type="button" class="btn secondary" style="border-color:var(--red);color:var(--red)" onclick="deleteCurrentEvent()">Supprimer l'événement courant</button>`:''}
      </div>
    </div>
    ${activeEv?editorTabsBar():''}
    <div data-edtab="plateau"${edTabAttr('plateau')}>${renderLocalModsPanel()}</div>${evHomeEditor}<div data-edtab="plateau"${edTabAttr('plateau')}>${renderEventParticipantsEditor()}${renderEligibleCarsEditor()}</div><div data-edtab="regles"${edTabAttr('regles')}>${renderEventPointsEditor()}</div><div data-edtab="videos"${edTabAttr('videos')}>${renderEventVideosAdmin()}</div>
  </div>`;

  return subTabs+catalogPanel+editorPanel;
}
// ---------- Barème du championnat : la règle réellement appliquée aux classements ----------
// points_config de l'événement (échelle, pole, meilleur tour, course longue, distance,
// joker, coefficient) pilote Général, Joker, équipes, résultats par session et fiches
// Discord. Les « lignes du règlement sportif » sont des textes d'affichage : on peut les
// régénérer depuis ce barème pour que la page publique montre exactement la règle appliquée.
function renderEventPointsEditor(){
  if(!currentSlug||!eventContext)return '';
  const cfg=pointsConfig();
  const scale=(Array.isArray(cfg.pointsScale)?cfg.pointsScale:[]).join(', ');
  const coef=cfg.globalCoef??eventKindMeta(eventContext.kind).coef;
  return `<section class="adm-subpanel">
    <div class="adm-subhead">
      <div><div class="eyebrow">Événement courant · Classements</div><h3>Barème du championnat</h3></div>
      <button type="button" class="btn secondary small" onclick="go('classement')">Voir le classement →</button>
    </div>
    <p class="note" style="margin:0">C'est ce barème qui calcule les classements (Général, Joker, équipes), les points par session et les fiches Discord. Une valeur modifiée recalcule immédiatement tout l'événement.</p>
    ${sportingRulesMismatch(eventContext,cfg)?`<p class="note" role="alert" style="margin:8px 0 0;color:#9c3021"><b>⚠ Règlement affiché ≠ barème appliqué.</b> ${esc(sportingRulesMismatch(eventContext,cfg))}</p>`:''}
    <div class="admin-evhome-grid" id="evpts-form">
      <label style="grid-column:1 / -1">Distribution des points (de la 1re à la dernière place, séparés par des virgules)<input id="evpts-scale" type="text" value="${esc(scale)}" placeholder="Ex : 13, 11, 9, 7, 6, 5, 4, 3, 2, 1"></label>
      <label>Bonus pole qualification (pts)<input id="evpts-pole" type="number" min="0" max="20" step="1" value="${Number(cfg.polePoints)||0}"></label>
      <label>Meilleur tour en course (pts par course, 0 = aucun)<input id="evpts-fastest-lap" type="number" min="0" max="20" step="1" value="${Number(cfg.fastestLapPoints)||0}"></label>
      <label>Distance minimale pour marquer (%)<input id="evpts-minpct" type="number" min="10" max="100" step="1" value="${Math.round((cfg.minPercentDistance||0.75)*100)}"></label>
      <label>Joker : meilleures manches retenues (0 = toutes)<input id="evpts-joker" type="number" min="0" max="99" step="1" value="${Number(cfg.jokerCount)||0}"></label>
      <label style="grid-column:1 / -1;display:flex;align-items:center;gap:8px;cursor:pointer"><input id="evpts-joker-on" type="checkbox" ${jokerEnabledFor(eventContext,cfg)?'checked':''} style="width:auto;margin:0"><span><b>Classement Joker activé</b> <small class="muted">(onglet « ${esc(jokerTabLabel())} » des Classements${shouldDropWorstJoker()?' · 1 pire manche décomptée':''} ; décoché = pas d'onglet Joker, cumuls sur toutes les manches)</small></span></label>
      <label>Coefficient Global<input id="evpts-coef" type="number" min="0" max="2" step="0.05" value="${esc(coef)}"></label>
      <label style="grid-column:1 / -1;display:flex;align-items:center;gap:8px;cursor:pointer"><input id="evpts-double" type="checkbox" ${cfg.doubleLongRaces!==false?'checked':''} style="width:auto;margin:0"><span><b>Course unique d'1 h : points doublés</b> <small class="muted">(barème, pole et meilleur tour ×2)</small></span></label>
    </div>
    <div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <button type="button" class="btn small" onclick="saveEventPointsConfigForm()">💾 Enregistrer le barème</button>
      <button type="button" class="btn secondary small" onclick="regenerateSportingRulesFromPoints()">🔄 Régénérer les lignes du règlement depuis le barème</button>
      <span class="muted">Puis « 💾 Enregistrer les lignes du règlement » pour publier les lignes régénérées.</span>
      <button type="button" class="btn secondary small" onclick="applySportingRulesFromEditor()">📥 Appliquer les lignes du règlement au barème</button>
      <button type="button" class="btn secondary small" onclick="setEventPointsStatus(fastestLapDiagnosis(),false)">🔍 Qui reçoit le point du meilleur tour ?</button>
      <span class="muted">Lit la distribution des points, la pole, le meilleur tour, la distance, la course 1 h et le Joker saisis dans « Lignes du règlement sportif ».</span>
    </div>
    <p id="event-points-status" class="note" role="status" style="color:#132d35"></p>
  </section>`;
}
// Compare les lignes du règlement sportif affichées sur la page publique avec le barème
// réellement appliqué : signale une distribution des points ou un bonus divergent.
function sportingRulesMismatch(ev,cfg){
  if(ev?.data?.eventInfo?.sportingStructured)return '';
  const rows=Array.isArray(ev&&ev.data&&ev.data.eventInfo&&ev.data.eventInfo.sportingRules)?ev.data.eventInfo.sportingRules:[];
  if(!rows.length)return '';
  const scale=Array.isArray(cfg&&cfg.pointsScale)?cfg.pointsScale:DEFAULT_POINTS.pointsScale;
  const nums=v=>(String(v||'').match(/\d+(?:[.,]\d+)?/g)||[]).map(x=>Number(String(x).replace(',','.')));
  const row=re=>rows.find(r=>r&&re.test(String(r.label||'')));
  const dist=row(/distribution|bar[eè]me|points/i);
  if(dist){
    const shown=nums(dist.value);
    if(shown.length&&shown.some((x,i)=>x!==Number(scale[i]||0))){
      return `Le règlement affiche « ${String(dist.value).trim().slice(0,90)} » alors que les classements appliquent ${scale.slice(0,Math.max(shown.length,5)).join(' - ')}${scale.length>Math.max(shown.length,5)?'…':''}. Corrige le barème ci-dessous ou régénère les lignes du règlement.`;
    }
  }
  const bonus=(re,applied,what)=>{
    const r=row(re);
    if(!r)return '';
    const shown=nums(r.value);
    if((shown.length?shown[0]:0)!==(Number(applied)||0)){
      return `Le règlement affiche « ${String(r.label).trim()} : ${String(r.value).trim().slice(0,60)} » alors que ${Number(applied)||0?`le barème applique +${applied} pt`:`aucun point n'est appliqué`} (${what}). Corrige le barème ci-dessous ou régénère les lignes du règlement.`;
    }
    return '';
  };
  return bonus(/pole|p[oô]le/i,cfg&&cfg.polePoints,'Bonus pole qualification')
    ||bonus(/meilleur (temps|tour)|fastest/i,cfg&&cfg.fastestLapPoints,'Meilleur tour en course');
}
// Relit les « lignes du règlement sportif » comme un barème : distribution des points,
// bonus pole, meilleur temps/tour en course, distance minimale, course unique 1 h, Joker.
// Ne change que les règles clairement décrites ; renvoie null si rien n'est exploitable.
function parseSportingRulesToPoints(rows,cfg){
  const next=Object.assign({},cfg||pointsConfig());
  const nums=v=>(String(v||'').match(/\d+(?:[.,]\d+)?/g)||[]).map(x=>Number(String(x).replace(',','.')));
  const changes=[];
  for(const row of Array.isArray(rows)?rows:[]){
    if(!row||typeof row!=='object')continue;
    const label=String(row.label||'').trim(),value=String(row.value||'').trim();
    const none=/\baucun|\bnon\b|\bjamais/i.test(value)&&!nums(value).length;
    if(/distribution|bar[eè]me/i.test(label)&&!/top\s*\d/i.test(label)&&!/…|\.\./.test(value)){
      const scale=nums(value).filter(n=>Number.isInteger(n)&&n>=0).slice(0,28);
      if(scale.length){next.pointsScale=scale;changes.push('échelle '+scale.slice(0,3).join('/')+(scale.length>3?'…':'')+' ('+scale.length+' places)');}
    }else if(/pole|p[oô]le/i.test(label)){
      const n=none?0:nums(value)[0];
      if(n!=null&&n>=0){next.polePoints=n;changes.push('pole +'+n);}
    }else if(/meilleur (temps|tour)|fastest/i.test(label)){
      const n=none?0:nums(value)[0];
      if(n!=null&&n>=0){next.fastestLapPoints=n;changes.push('meilleur tour en course +'+n);}
    }else if(/distance/i.test(label)&&/%|pour ?cent/i.test(value)){
      const n=nums(value)[0];
      if(n>=10&&n<=100){next.minPercentDistance=Math.round(n)/100;changes.push('distance minimale '+n+' %');}
    }else if(/course (longue|unique)|1 ?h\b/i.test(label)){
      if(/doubl/i.test(value)){next.doubleLongRaces=true;changes.push('course unique 1 h ×2');}
      else if(/standard|simple|normal|^non\b/i.test(value)){next.doubleLongRaces=false;changes.push('course unique 1 h ×1');}
    }else if(/joker/i.test(label)){
      if(/sans joker/i.test(value)){next.jokerEnabled=false;changes.push('sans Joker');}
      else{
        const m=value.match(/(\d+)\s+meilleures? manches/i);
        if(m){next.jokerCount=Math.max(0,+m[1]);next.jokerEnabled=true;changes.push('Joker : '+m[1]+' meilleures manches');}
        else if(/toutes les manches/i.test(value)){next.jokerCount=0;next.jokerEnabled=true;changes.push('Joker : toutes les manches');}
      }
    }
  }
  return changes.length?{cfg:next,changes}:null;
}
async function applySportingRulesToPoints(rows,opts){
  opts=opts||{};
  if(!adminAuth||!currentSlug){if(!opts.silent)adminNotice('Session administrateur requise.');return false;}
  const parsed=parseSportingRulesToPoints(rows,pointsConfig());
  if(!parsed){
    if(!opts.silent)setEventPointsStatus('Rien à appliquer : les lignes du règlement ne décrivent ni distribution des points, ni pole, ni meilleur tour, ni distance, ni Joker.',true);
    return false;
  }
  const r=await apiPut('/api/events/'+encodeURIComponent(currentSlug),{pointsConfig:parsed.cfg});
  if(!r.ok){
    const j=await r.json().catch(()=>({}));
    setEventPointsStatus('✗ Barème non appliqué : '+(j.error||('HTTP '+r.status)),true);
    return false;
  }
  eventContext.pointsConfig=parsed.cfg;
  const listed=events.find(e=>e.slug===currentSlug);if(listed)listed.points_config=parsed.cfg;
  const msg='✓ Règlement appliqué au barème : '+parsed.changes.join(' · ')+'. Classements recalculés.';
  if(opts.rerender)render();
  setEventPointsStatus(msg,false);
  return true;
}
// Bouton de l'éditeur du barème : lit les lignes telles que saisies (non enregistrées)
// sans recharger la page, pour ne pas perdre la saisie de la présentation.
async function applySportingRulesFromEditor(){
  const draft=readEventSportingRulesEditor();
  const rows=draft===null?(eventContext?.data?.eventInfo?.sportingRules||[]):draft;
  return applySportingRulesToPoints(rows,{rerender:draft===null});
}
function setEventPointsStatus(text,error){
  const el=document.getElementById&&document.getElementById('event-points-status');
  if(!el)return;
  el.style.color=error?'#9c3021':'#132d35';el.textContent=text;
}
async function saveEventPointsConfigForm(){
  if(!adminAuth||!currentSlug)return adminNotice('Session administrateur requise.');
  const field=id=>document.getElementById(id);
  const value=id=>{const el=field(id);return el&&typeof el.value==='string'?el.value.trim():'';};
  // Accepte « 13, 11, 9 », « 13 11 9 » ou la forme du règlement « 13 - 11 - 9 ».
  const scale=value('evpts-scale').split(/[,;\s–-]+/).filter(Boolean).map(Number).filter(x=>Number.isFinite(x)&&x>=0).slice(0,28);
  if(!scale.length){setEventPointsStatus('Indique au moins une valeur de points (ex : 13, 11, 9, 7, 6, 5, 4, 3, 2, 1).',true);return;}
  const num=(id,min,max,fallback)=>{const n=Number(value(id));return value(id)===''?fallback:(Number.isFinite(n)&&n>=min&&n<=max?n:fallback);};
  const cfg=pointsConfig();
  const nextCfg=Object.assign({},cfg,{
    pointsScale:scale,
    polePoints:Math.round(num('evpts-pole',0,20,Number(cfg.polePoints)||0)),
    fastestLapPoints:Math.round(num('evpts-fastest-lap',0,20,Number(cfg.fastestLapPoints)||0)),
    minPercentDistance:Math.round(num('evpts-minpct',10,100,Math.round((cfg.minPercentDistance||0.75)*100)))/100,
    jokerCount:Math.round(num('evpts-joker',0,99,Number(cfg.jokerCount)||0)),
    jokerEnabled:!!(field('evpts-joker-on')&&field('evpts-joker-on').checked),
    globalCoef:num('evpts-coef',0,2,Number(cfg.globalCoef??eventKindMeta(eventContext.kind).coef)),
    doubleLongRaces:!!(field('evpts-double')&&field('evpts-double').checked)
  });
  // Un événement créé depuis AssettoHosting porte aussi bestLapPoints : le garder aligné.
  if(nextCfg.bestLapPoints!==undefined)nextCfg.bestLapPoints=nextCfg.fastestLapPoints;
  const r=await apiPut('/api/events/'+encodeURIComponent(currentSlug),{pointsConfig:nextCfg});
  if(!r.ok){const j=await r.json().catch(()=>({}));return setEventPointsStatus('✗ Barème non enregistré : '+(j.error||('HTTP '+r.status)),true);}
  eventContext.pointsConfig=nextCfg;
  const listed=events.find(e=>e.slug===currentSlug);if(listed)listed.points_config=nextCfg;
  const fl=`, meilleur tour en course +${nextCfg.fastestLapPoints}${nextCfg.fastestLapPoints?'':' (aucun)'}`;
  const jk=`, ${nextCfg.jokerEnabled?'Joker activé ('+(nextCfg.jokerCount?nextCfg.jokerCount+' meilleures manches':'toutes les manches')+')':'sans Joker'}`;
  const okMsg=`✓ Barème enregistré : ${scale.length} places${scale.length?' ('+scale.slice(0,3).join('/')+'…)':''}, pole +${nextCfg.polePoints}${fl}${jk}. Classements recalculés.`;
  setEventPointsStatus(okMsg,false);
  render();
  setEventPointsStatus(okMsg,false);
}
function regenerateSportingRulesFromPoints(){
  // Remplit les champs des lignes du règlement avec les valeurs dérivées du barème
  // enregistré ; l'administrateur valide ensuite avec « Enregistrer les lignes du règlement ».
  const box=document.getElementById&&document.getElementById('evinfo-sporting-rules');
  if(!box){adminNotice('Zone des lignes du règlement introuvable.');return;}
  const info=getEventInfo(eventContext);
  const rows=defaultSportingRules(eventContext,info,pointsConfig());
  box.innerHTML=renderEventSportingRuleRows(rows);
  setEventPointsStatus('Lignes du règlement régénérées depuis le barème : vérifie-les puis clique sur « 💾 Enregistrer les lignes du règlement ».',false);
}
// ---------- Vidéos des courses (MP4) : envoi depuis l'administration ----------
// Une vidéo par course, nommée par le serveur `<slug>-m<manche>-course-<course>.mp4`,
// lue dans l'onglet Replay de l'événement. L'envoi passe par XMLHttpRequest pour
// suivre la progression (fichiers volumineux), avec le nonce CSRF de la session.
let adminVideosCache=null,adminVideosPending=null,pendingVideoTarget=null;
function adminVideosFor(slug){return adminVideosCache&&adminVideosCache.slug===slug&&Array.isArray(adminVideosCache.files)?adminVideosCache.files:[]}
async function loadAdminVideos(force){
  const slug=currentSlug;
  if(!slug||!adminAuth)return;
  if(adminVideosPending&&adminVideosPending.slug===slug)return adminVideosPending.promise;
  if(!force&&adminVideosCache&&adminVideosCache.slug===slug&&!adminVideosCache.error)return;
  const entry={slug,promise:null};
  entry.promise=(async()=>{
    try{
      const r=await authFetch('/api/admin/videos',{cache:'no-store'});
      if(!r.ok)throw new Error('HTTP '+r.status);
      const d=await r.json();
      adminVideosCache={slug,files:Array.isArray(d.files)?d.files.filter(f=>f&&f.slug===slug):[],maxUploadBytes:Number(d.maxUploadBytes)||0,directory:String(d.directory||'')};
    }catch(e){adminVideosCache={slug,files:[],error:e.message||'liste indisponible'};}
    finally{adminVideosPending=null;}
    if(adminAuth&&currentSlug===slug&&page==='admin'&&((adminTab==='events'&&eventsSubTab==='editor')||adminTab==='afterrace')){try{renderKeepingInput();}catch(_){}}
  })();
  adminVideosPending=entry;
  return entry.promise;
}
function setEventVideoStatus(text,error){
  const el=document.getElementById&&document.getElementById('event-video-status');
  if(!el)return;
  if(error===undefined){el.textContent=text;return;}
  el.style.color=error?'#9c3021':'#132d35';el.textContent=text;
}
function renderEventVideosAdmin(){
  if(!currentSlug||!eventContext)return '';
  const slug=currentSlug,rs=rounds();
  const loaded=!!(adminVideosCache&&adminVideosCache.slug===slug);
  if(!loaded)loadAdminVideos(false);
  const files=adminVideosFor(slug);
  const limit=loaded&&adminVideosCache.maxUploadBytes?formatVideoBytes(adminVideosCache.maxUploadBytes):'4 Go';
  const row=(round,course)=>{
    const video=files.find(v=>Number(v.round)===Number(round)&&Number(v.course)===Number(course));
    return `<tr><td><b>M${round}</b></td><td>Course ${course}</td><td>${video?`<span class="tag live">✓ ${formatVideoBytes(video.size)}</span> <span class="muted" style="font-size:12px">${esc(video.name)}</span>`:'<span class="muted">—</span>'}</td><td style="text-align:right;white-space:nowrap"><button type="button" class="btn secondary small" onclick="triggerEventVideoUpload(${round},${course})">${video?'🔄 Remplacer':'🎬 Choisir un MP4…'}</button>${video?` <button type="button" class="btn secondary small" style="border-color:var(--red);color:var(--red)" title="Supprimer la vidéo" onclick="removeEventVideo('${esc(video.name)}')">✕</button>`:''}</td></tr>`;
  };
  const rows=[];
  rs.forEach(r=>r.sessions.filter(s=>s.type==='RACE').forEach((_,i)=>rows.push(row(r.number,i+1))));
  return `<section class="adm-subpanel">
    <div class="adm-subhead">
      <div><div class="eyebrow">Événement courant · Onglet Replay public</div><h3>Vidéos des courses (MP4)</h3></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn secondary small" onclick="loadAdminVideos(true)">⟳ Actualiser la liste</button><button type="button" class="btn secondary small" onclick="go('replay')">Voir l'onglet Replay →</button></div>
    </div>
    <p class="note" style="margin:0">Une vidéo par course (deux par manche), lue directement dans l'onglet <b>Replay</b> de l'événement. Le serveur nomme le fichier <code>${esc(slug)}-m&lt;manche&gt;-course-&lt;course&gt;.mp4</code> ; aucun renommage n'est nécessaire avant l'envoi. Limite : <b>${limit}</b> par fichier · MP4 H.264 recommandé (lecture intégrée au navigateur, sans conversion serveur).${loaded&&adminVideosCache.directory?` Dossier serveur : <code>${esc(adminVideosCache.directory)}</code>.`:''}</p>
    <p id="event-video-status" class="note" role="status" style="color:#132d35">${loaded?(adminVideosCache.error?'Liste indisponible : '+esc(adminVideosCache.error):`${files.length} vidéo${files.length>1?'s':''} en ligne`):'Chargement de la liste des vidéos…'}</p>
    <progress id="event-video-progress" hidden style="width:100%"></progress>
    <input type="file" id="event-video-input" accept="video/mp4,.mp4" style="display:none" onchange="handleEventVideoFile(event)">
    ${table(['Manche','Course','Vidéo','Action'],rows.length?rows:[`<tr><td colspan="4" class="muted">Aucune course importée pour le moment : utilise la ligne « Autre manche » ci-dessous.</td></tr>`])}
    <div class="admin-round" style="margin-top:10px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <b>${rows.length?'Autre manche':'Manche à renseigner'}</b>
      <label>Manche <input id="event-video-free-round" type="number" min="1" max="99" value="${rows.length?rs.length+1:1}" class="admin-input" style="width:84px"></label>
      <label>Course <select id="event-video-free-course" class="admin-input"><option value="1">Course 1</option><option value="2" selected>Course 2</option><option value="3">Course 3</option></select></label>
      <button type="button" class="btn secondary small" onclick="triggerFreeEventVideoUpload()">🎬 Choisir un MP4…</button>
    </div>
  </section>`;
}
function triggerEventVideoUpload(round,course){
  if(!adminAuth){adminNotice('Session administrateur requise.');return;}
  pendingVideoTarget={round:Number(round),course:Number(course)};
  const inp=document.getElementById('event-video-input');
  if(!inp){adminNotice("Champ d'envoi des vidéos introuvable.");return;}
  inp.value='';
  if(typeof inp.click==='function')inp.click();
}
function triggerFreeEventVideoUpload(){
  const r=Number(document.getElementById&&document.getElementById('event-video-free-round')?.value),c=Number(document.getElementById&&document.getElementById('event-video-free-course')?.value);
  if(!Number.isInteger(r)||r<1||r>99||!Number.isInteger(c)||c<1||c>10){setEventVideoStatus('Manche ou course invalide.',true);return;}
  triggerEventVideoUpload(r,c);
}
async function handleEventVideoFile(ev){
  const file=ev&&ev.target&&ev.target.files&&ev.target.files[0];
  const target=pendingVideoTarget;
  if(!file||!target)return;
  if(!/\.mp4$/i.test(file.name)){setEventVideoStatus('Choisis un fichier .mp4.',true);return;}
  try{
    await uploadEventVideo(file,target.round,target.course);
    adminVideosCache=null;eventVideosCache=null;
    if(page==='admin')render();
  }catch(e){setEventVideoStatus('✗ '+(e.message||e),true);}
}
function uploadEventVideo(file,round,course){
  return new Promise(async(resolve,reject)=>{
    const slug=currentSlug;
    if(!slug||!adminAuth)return reject(new Error('Événement ou session administrateur manquant.'));
    let csrf='';
    try{const s=await window.gdspAuth.session();csrf=(s&&s.csrfToken)||'';}catch(_){}
    const target=`${slug}-m${round}-course-${course}.mp4`;
    const data=new FormData();
    data.append('eventSlug',slug);data.append('round',String(round));data.append('course',String(course));
    data.append('video',file,target);
    const progress=document.getElementById('event-video-progress');
    const xhr=new XMLHttpRequest();
    xhr.open('POST','/api/admin/videos/upload');
    xhr.withCredentials=true;
    if(csrf)xhr.setRequestHeader('X-GDSP-CSRF',csrf);
    xhr.upload.onprogress=e=>{
      if(!e.lengthComputable)return;
      const pct=Math.round(e.loaded/e.total*100);
      setEventVideoStatus(`⏳ Envoi de ${target} · ${pct} % (${formatVideoBytes(e.loaded)} / ${formatVideoBytes(e.total)})`);
      if(progress){progress.hidden=false;progress.max=e.total;progress.value=e.loaded;}
    };
    xhr.onerror=()=>reject(new Error('Envoi interrompu : vérifie la connexion, puis réessaie.'));
    xhr.onload=()=>{
      let j={};try{j=JSON.parse(xhr.responseText);}catch(_){}
      if(xhr.status>=200&&xhr.status<300){setEventVideoStatus(`✓ Vidéo enregistrée : ${j.name||target} (${formatVideoBytes(j.size)}). Publication immédiate dans l'onglet Replay.`,false);resolve(j);}
      else reject(new Error(j.error||('HTTP '+xhr.status)));
    };
    xhr.onloadend=()=>{if(progress)progress.hidden=true;};
    setEventVideoStatus(`⏳ Envoi de ${target} en cours…`);
    xhr.send(data);
  });
}
async function removeEventVideo(name){
  if(!name||!adminAuth)return;
  if(!confirm('Supprimer cette vidéo ? Elle disparaîtra immédiatement de l\'onglet Replay.'))return;
  try{
    const r=await authFetch('/api/admin/videos/'+encodeURIComponent(name),{method:'DELETE',headers:{}});
    if(!r.ok){const j=await r.json().catch(()=>({}));throw new Error(j.error||('HTTP '+r.status));}
    adminVideosCache=null;eventVideosCache=null;
    setEventVideoStatus('Vidéo supprimée.');
    if(page==='admin')render();
  }catch(e){setEventVideoStatus('✗ '+(e.message||e),true);}
}
function renderChampPointsPanel(){
  const ds=allDrivers();
  if(!ds.length)return `<div class="adm-subpanel"><div class="eyebrow">Points au championnat</div><p class="note" style="margin:6px 0 0">Importe au moins une session pour pouvoir attribuer ou retirer des points à un pilote.</p></div>`;
  return `<div class="adm-subpanel">
    <div class="eyebrow">Classement général &amp; Joker</div>
    <h3 style="margin:4px 0 8px">Points au championnat (bonus / pénalité)</h3>
    <p class="note" style="margin:0 0 12px">Choisis un pilote, indique le nombre de points puis clique sur <b>+ Ajouter des points</b> ou <b>− Enlever des points</b>. L'ajustement s'applique directement au cumul du championnat (général et Joker).</p>
    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
      <select id="champ-pts-driver" style="min-width:220px"><option value="">— Choisir un pilote —</option>${ds.map(d=>`<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')}</select>
      <input id="champ-pts-delta" type="number" step="any" min="0.5" placeholder="Nb de points (ex : 5)" class="admin-input" style="min-width:165px;max-width:185px">
      <input id="champ-pts-note" type="text" placeholder="Motif / note (ex : sanction Commission, bonus…)" class="admin-input" style="flex:1;min-width:220px">
      <button class="btn" style="background:#3b6341" onclick="submitChampPointsAdj(1)">+ Ajouter des points</button>
      <button class="btn" onclick="submitChampPointsAdj(-1)">− Enlever des points</button>
    </div>
  </div>`;
}
const adminEventTools=[['practice','Qualifs & tours valides','Tours valides avant une manche et qualifs sur plusieurs jours (AssettoHosting).'],['afterrace','Après la course','Résultats, vidéos, replays, Commission et Discord d’une manche.'],['import','Importer les résultats','Import automatique AssettoHosting ou JSON manuels.'],['refresh','Circuits','Actualiser une fiche depuis le mod, secours Drive.'],['rounds','Gérer les manches','Calendrier, résultats et manches à venir.']];
const adminManagement=[['drivers','Pilotes & équipes','Équipes, miniatures, inscrits'],['adjust','Pénalités & points','Ajustements manuels, relevés Race Control'],['videos','Vidéos des courses','MP4 de l’onglet Replay'],['data','Sauvegardes','Données de cet événement']];
const adminGeneralTools=[['events','Événements','Championnats, opens et fiches'],['replays','Replays .acreplay','Ouvre la page d’envoi /replays'],['globalexc','Exclusions globales','Règles communes'],['driverdir','Annuaire pilotes','Nationalités · tous événements'],['layout','Mise en page par défaut','Vignettes · tous événements'],['fullbackup','Sauvegarde complète','Archive JSON 1 clic & sécurité']];
async function chooseAdminEvent(slug){
  if(!slug)return;
  if(slug!==currentSlug&&!confirmLeaveAdminEditor()){render();return;}
  if(!await loadEvent(slug)){adminNotice('Impossible de charger cet événement.');render();return}
  round=0;sessionIndex=0;selectedRaceAdj=null;commissionIncidentSession='';commissionIncidentPilot='';driverId='';compareA='';compareB='';
  adminTabs('desk');
  // L'URL suit l'événement choisi (lien direct après rechargement) sans toucher à l'entrée d'historique.
  if(window.history&&window.location&&window.history.state)try{window.history.replaceState(window.history.state,'','/evenements/'+encodeURIComponent(slug))}catch(_){}
}
function adminWorkspace(){
  const general=adminTab==='general'||adminGeneralTools.some(([id])=>id===adminTab),telemetry=adminTab==='telemetry',raceControl=adminTab==='race-control';
  const current=raceControl?'race-control':telemetry?'telemetry':general?'general':'desk';
  const hasEvent=!!eventContext||!backendMulti;
  // Race Control figure dans le menu : l'écran existait mais n'était atteignable
  // par aucun bouton (seulement en tapant /admin?tool=race-control).
  const nav=[['desk','Événement sélectionné'],...(backendMulti?[['general','Administration générale']]:[]),['telemetry','Télémétrie'],['race-control','Serveurs & Race Control']];
  const buttons=(items,compact=false)=>`<div class="adm-actions ${compact?'compact':''}">${items.map(([id,title,desc],i)=>`<button type="button" aria-pressed="${adminTab===id}" onclick="adminOpenTool('${id}')"><small>${String(i+1).padStart(2,'0')} /</small><b>${title}</b><span>${desc}</span></button>`).join('')}</div>`;
  return `${head('paddock / administration','Direction de course','')}<div class="adm-user"><span>Connecté : <b>${esc(adminUser)}</b></span><button class="btn secondary small" onclick="adminLogout()">Déconnexion</button></div>`
    +`<div class="adm-shell"><div class="adm-banner"><div><div class="eyebrow">${raceControl?'Serveurs CM1 et CM2':telemetry?'Télémétrie / Station de mesure':adminTab==='replays'?'Replays .acreplay / Envoi':general?'Administration générale':'Événement sélectionné'}</div><h2>${raceControl?'Race Control':telemetry?'Mur des stands':adminTab==='replays'?'Replays .acreplay':general?'Gestion du paddock':esc(eventContext?.name||(hasEvent?'Championnat':'Choisir un événement'))}</h2></div>`
    +(!general&&!telemetry&&!raceControl&&backendMulti?`<div class="adm-banner-right"><label>Changer d’événement <select onchange="chooseAdminEvent(this.value)"><option value="">Choisir…</option>${events.map(e=>`<option value="${esc(e.slug)}" ${e.slug===currentSlug?'selected':''}>${esc(e.name)}</option>`).join('')}</select></label></div>`:'')
    +`</div><nav class="adm-nav" aria-label="Espaces d’administration">${nav.map(([id,title])=>`<button class="${current===id?'active':''}" aria-pressed="${current===id}" onclick="adminTabs('${id}')">${title}</button>`).join('')}</nav></div>`
    +(general?renderPcUpdateCard():'')
    +((telemetry||raceControl)?'':general?`<div class="adm-group-title"><h3>Outils du paddock</h3></div>${buttons(adminGeneralTools)}`:hasEvent?`<div class="adm-group-title"><h3>Actions rapides</h3></div>${buttons(adminEventTools)}<div class="adm-group-title"><h3>Gestion de l’événement</h3></div>${buttons(adminManagement,true)}`:'');
}
async function adminOpenTool(id){
  if(id!==adminTab&&!confirmLeaveAdminEditor())return;
  // Replays : la page /replays fait l'envoi et la liste, inutile de passer par un écran intermédiaire.
  if(id==='replays'&&typeof location!=='undefined'&&location.assign){location.assign('/replays');return;}
  if(id==='videos'){afterRaceOpenVideos();return;}
  if(id==='events')eventSheetTab='settings';
  adminTab=id;
  if(id==='refresh')await openEventSheetTab('refresh');else render();
  document.getElementById('admin-tool')?.scrollIntoView?.({block:'start'});
}
// Champ administrateur : l'identifiant porté par le champ est celui des fiches pilotes
// (les inscrits AssettoHosting sans résultat ont un identifiant de suppression différent).
function driverNationalityField(d,pageId){
  const did=pageId||d.id;
  return `<label data-driver-id="${esc(did)}" data-driver-name="${esc(d.name)}" style="display:inline-flex;align-items:center;gap:6px">${driverFlag(did)}<input aria-label="Nationalité de ${esc(d.name)}" class="admin-input adm-nationality" list="adm-nationality-options" maxlength="2" placeholder="Pays (FR, BE…)" value="${esc(driverNationality(did))}" style="width:7em"><button type="button" class="btn secondary small" onclick="saveDriverNationality(this)" title="Enregistre la nationalité : drapeau affiché dans les classements, résultats et fiche pilote">🌍 Nationalité</button></label>`;
}
function entrantPageDriverId(name){
  const key=normalizePilotName(name),found=eventDrivers().find(x=>normalizePilotName(x.name)===key);
  return found?found.id:'';
}
function driverNationalityDatalist(){
  return `<datalist id="adm-nationality-options">${[...eventFlagCodes].sort().map(code=>`<option value="${code}">${esc(countryLabel(code))}</option>`).join('')}</datalist>`;
}
async function saveDriverNationality(button){
  if(!adminAuth)return;
  const field=typeof button.closest==='function'?button.closest('[data-driver-id]'):null;
  const row=field||(typeof button.closest==='function'&&button.closest('[data-id]'))||button.parentElement;
  const id=(field&&field.dataset.driverId)||(row&&row.dataset.id);
  if(!id||typeof id!=='string'||id.length>120)return;
  const known=eventDrivers().find(x=>x.id===id);
  const name=(field&&field.dataset.driverName)||(known&&known.name)||'';
  const input=row.querySelector?row.querySelector('.adm-nationality'):null;
  const raw=String((input&&input.value)||'').trim().toUpperCase();
  const code=raw&&/^[A-Z]{2}$/.test(raw)&&eventFlagCodes.has(raw)?raw:'';
  const status=()=>document.getElementById('event-poster-status');
  if(raw&&!code){
    const el=status();if(el){el.style.color='var(--red)';el.textContent='Code pays invalide pour '+(name||'ce pilote')+' : deux lettres (ex. FR, BE, IT, CH, CA, GB, US).';}
    return;
  }
  // Comme les exclusions globales : la modification est conservée localement même si le serveur ne
  // confirme pas (bandeau d'alerte + bouton « Réessayer la sauvegarde locale vers le serveur »).
  const previous=globalDriverRegistry[id];
  if(code)globalDriverRegistry[id]={nationality:code,...(name?{name}:previous&&previous.name?{name:previous.name}:{})};else delete globalDriverRegistry[id];
  button.disabled=true;
  const saved=await saveGlobalDrivers();
  render();
  const el=status();
  if(el){
    el.style.color=saved?'#3b6341':'var(--red)';
    el.textContent=saved?(code?'Nationalité enregistrée pour '+(name||'ce pilote')+' ('+countryLabel(code)+') : drapeau affiché dans tous les événements.':'Nationalité retirée pour '+(name||'ce pilote')+'.'):'Nationalité non enregistrée sur le serveur : '+(globalDriversWarning||'réessaie.');
  }
}
async function updateDriverPhoto(id,input){
  const slug=currentSlug,file=input?.files?.[0];
  if(!adminAuth||!slug||!allDrivers().some(d=>d.id===id)||(input&&!file))return;
  if(!input&&!confirm('Rétablir la miniature par défaut pour cet événement ?'))return;
  try{
    let src='';
    if(file){
      if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>8*1024*1024)throw new Error('Choisis une image JPG, PNG ou WebP de moins de 8 Mo.');
      src=await compressPosterImage(file,true);
      if(src.length>100000)throw new Error('Image trop volumineuse après réduction.');
    }
    await saveEventHomePatch(slug,data=>{
      const photos={...data.driverPhotos};if(src)photos[id]=src;else delete photos[id];data.driverPhotos=photos;
    },'Miniature enregistrée.');
  }catch(err){adminNotice('Miniature non enregistrée : '+err.message)}finally{if(input)input.value=''}
}
// Pilotes & équipes : un seul écran (l'ancien onglet « Équipes » y mène aussi).
// La nationalité est globale : elle se modifie dans l'Annuaire pilotes, ici on
// n'affiche que le drapeau avec un lien.
function driverNationalityBadge(d,pageId){
  const did=pageId||d.id,flag=driverFlag(did);
  return `<span class="muted" style="display:inline-flex;align-items:center;gap:4px">${flag||'<span title="Nationalité non renseignée">—</span>'}<button type="button" class="btn secondary small" onclick="adminOpenTool('driverdir')" title="La nationalité se modifie dans l’Annuaire pilotes (tous événements)">🌍 Annuaire</button></span>`;
}
function adminRoster(){
  const drivers=allDrivers().sort((a,b)=>a.name.localeCompare(b.name,'fr'));
  const groups=[...new Set(drivers.map(d=>d.team).filter(Boolean))],entrantOnly=entrantOnlyDeletionCandidates();
  return `${globalDriversStatus()}<h2>Pilotes &amp; équipes</h2><p class="note">Équipe : choisis une équipe existante ou saisis un nouveau nom, puis « Enregistrer » ; un champ vide correspond à un pilote indépendant. La miniature voiture est propre au pilote et à cet événement. La nationalité est globale (tous événements) : elle se modifie dans l’<b>Annuaire pilotes</b>. Supprimer retire le pilote des inscrits et des résultats de cet événement.</p><p id="event-poster-status" role="status"></p>`
    +(drivers.length||entrantOnly.length?'':'<p>Aucun pilote : importe d’abord une session.</p>')
    +(drivers.length+entrantOnly.length>8?adminListFilter('.adm-driver','Rechercher un pilote ou une équipe…'):'')
    +`<datalist id="adm-team-options">${groups.map(t=>`<option value="${esc(t)}"></option>`).join('')}</datalist>`
    +drivers.map(d=>`<div class="adm-driver" data-id="${esc(d.id)}"><b>${esc(d.name)}</b>${car(d.name,d.id)}`
      +`<input aria-label="Équipe de ${esc(d.name)}" class="admin-input adm-team-input" list="adm-team-options" maxlength="120" placeholder="Pilote indépendant" value="${esc(d.team)}"><button class="btn secondary small" onclick="saveDriverTeam(this)" title="Enregistrer l’équipe">Enregistrer l’équipe</button>`
      +`${driverNationalityBadge(d)}<button class="btn secondary small" onclick="editDriver(this.parentElement.dataset.id)" title="Renommer le pilote">Renommer</button><button class="btn secondary small" style="border-color:var(--red);color:var(--red)" onclick="deleteDriverFromEvent(this.parentElement.dataset.id)">Supprimer</button>${currentSlug?`<label>Miniature <input type="file" accept="image/jpeg,image/png,image/webp" onchange="updateDriverPhoto(this.closest('[data-id]').dataset.id,this)"></label>${driverPhoto(d.id)?'<button class="btn secondary small" onclick="updateDriverPhoto(this.parentElement.dataset.id,null)">Rétablir</button>':''}`:''}</div>`).join('')
    +(entrantOnly.length?`<div class="adm-subpanel"><h3 style="margin-top:16px">Inscrits sans résultat</h3><p class="note">Ces inscriptions n’ont aucune ligne de résultat. La suppression retire l’inscription ; les éventuels résultats d’autres événements ne sont pas touchés.</p>${entrantOnly.map(d=>`<div class="adm-driver" data-id="${esc(d.id)}"><b>${esc(d.name)}</b><span class="muted">${esc(d.team||'Indépendant')} · ${esc(d.model||'voiture non renseignée')}</span>${driverNationalityBadge(d,entrantPageDriverId(d.name))}<button class="btn secondary small" style="border-color:var(--red);color:var(--red)" onclick="deleteDriverFromEvent(this.parentElement.dataset.id)">Supprimer</button></div>`).join('')}</div>`:'');
}
async function saveDriverTeam(button){
  if(!adminAuth)return;
  const slug=currentSlug,row=button.parentElement,id=row.dataset.id,d=allDrivers().find(x=>x.id===id);
  if(!d)return;
  const team=(row.querySelector('input.adm-team-input')||row.querySelector('input')).value.trim().slice(0,120),edit={name:d.name,team};
  const apply=list=>(list||[]).forEach(s=>(s.results||[]).forEach(r=>{if(r.id===id)r.team=team}));
  button.disabled=true;
  try{
    if(backendMulti){
      await saveEventHomePatch(slug,data=>{data.manualDrivers={...data.manualDrivers,[id]:edit};apply(data.sessions)});
      if(currentSlug!==slug)return;
    }
    manualDrivers={...manualDrivers,[id]:edit};apply(sessions);
    if(!backendMulti)saveState();render();
    const status=document.getElementById('event-poster-status');if(status)status.textContent='Équipe enregistrée pour '+d.name+'.';
  }catch(err){adminNotice('Équipe non enregistrée : '+err.message)}finally{button.disabled=false}
}
function admin(){
  if(!adminAuth){return `${head('administration','Direction de course','Accès direction de course.')}<div class="panel"><h2>Connexion direction de course</h2><p class="note">Identifiant et mot de passe configurés dans le fichier <code>.env</code> du serveur (<code>ADMIN_USERNAME</code> / <code>ADMIN_PASSWORD</code>). Les classements restent consultables librement. Protection anti brute-force active (limite par IP).</p><p id="admin-login-status" role="alert" style="display:${adminLoginErrorMsg?'block':'none'};color:#9c3021;font-weight:700;background:#f7e6db;border-left:4px solid #9c3021;padding:10px 12px;margin:10px 0">${esc(adminLoginErrorMsg)}</p><div style="display:flex;gap:10px;align-items:center;max-width:520px;flex-wrap:wrap"><input id="adminuser" type="text" placeholder="Identifiant" class="admin-input" style="min-width:140px"><input id="adminpass" type="password" placeholder="Mot de passe" style="flex:1;min-width:200px" class="admin-input" onkeydown="if(event.key==='Enter')adminLogin()"><button class="btn" onclick="adminLogin()">Entrer</button></div></div>`}
  // Anciens onglets fusionnés : un lien ou un historique ancien retombe sur le bon écran.
  if(adminTab==='ah')adminTab='events';
  if(adminTab==='teams')adminTab='drivers';
  const workspace=adminWorkspace();
  if(backendMulti&&!eventContext&&!['telemetry','race-control','general','circuits',...adminGeneralTools.map(t=>t[0])].includes(adminTab))return workspace+'<p class="panel">Sélectionne un championnat ou un open pour gérer ses résultats.</p>';
  if(['desk','general'].includes(adminTab))return workspace;
  const rs=rounds();
  const allDrv=allDrivers();
  const adjList=Object.entries(penMap).map(([k,v])=>{
    const safeKey=esc(String(k).replace(/'/g,"\\'"));
    if(v&&Number.isFinite(Number(v.pointsDelta))&&Number(v.pointsDelta)!==0){
      const pts=Number(v.pointsDelta);
      const did=v.driverId||(k.startsWith('champ:')?k.split(':')[1]:k.split(':')[2]);
      const drv=allDrv.find(x=>x.id===did);
      const drvName=(drv&&drv.name)||v.driverName||'(pilote)';
      const txt=(pts>0?'+':'')+pts+' pt'+(Math.abs(pts)>1?'s':'');
      const badge=pts<0?`<span class="penalty">${esc(txt)}</span>`:`<span style="color:#3b6341;font-weight:700">${esc(txt)}</span>`;
      return `<tr><td><span class="tag live">Championnat</span></td><td>Classement général</td><td><b>${esc(drvName)}</b></td><td>${badge}</td><td>${esc(v.note||'')}</td><td><button class="btn secondary small" onclick="removeAdjustment('${safeKey}')">Retirer</button></td></tr>`;
    }
    const [rj,sj,did]=k.split(':');const ri=+rj,si=+sj,r=rs[ri],s=r&&r.sessions[si];const drv=s&&s.results.find(x=>x.id===did);const raceCount=r?r.sessions.slice(0,si+1).filter(x=>x.type==='RACE').length:0;let label=v.conduct?'Examen propreté':'';if(v.dq)label='DQ';else if(v.dns)label='DNS';else if(v.dnf)label='DNF';else if(typeof v.timeAdd==='number'&&v.timeAdd!==0)label=(v.timeAdd>0?'+':'')+v.timeAdd+' s';else if(v.warning)label='Avertissement';return `<tr><td>${r?'M'+r.number:'—'}</td><td>${s?(s.type==='QUALIFY'?'Qualif':'Course '+raceCount):'—'}</td><td>${esc(drv?drv.name:'(pilote)')}</td><td>${label}</td><td>${esc(v.note||'')}</td><td><button class="btn secondary small" onclick="removeAdjustment('${safeKey}')">Retirer</button></td></tr>`;
  });
  const importedDateSet=new Set(rs.map(r=>String(r.date).slice(0,10)));
  const plannedRoundCards=(customCalendar&&typeof customCalendar==='object')
    ?Object.entries(customCalendar)
      .filter(([dt,val])=>dt&&val&&!importedDateSet.has(String(dt).slice(0,10)))
      .sort(([a],[b])=>a.localeCompare(b))
      .map(([dt,val],idx)=>{
        const safeDt=esc(String(dt).replace(/'/g,"\\'"));
        const tracksList=calendarRoundTracks(val),choice=roundChoiceFor(dt);
        const smallBtn='background:none;border:1px solid currentColor;border-radius:3px;color:inherit;cursor:pointer;font-size:10px;padding:0 4px';
        const choiceBtns=(t,ti)=>{if(!choice)return '';const o=choice.options.find(x=>x.key===GDSPRoundChoices.trackKey(t.trackId,t.layoutId));if(!o)return '';const st=choice.states[o.key];return `<button type="button" onclick="setRoundChoiceCode('${safeDt}',${ti})" title="Code de l'affiche et options ouvertes ensuite" style="${smallBtn}">${o.code?esc(o.code)+(o.next.length?' → '+esc(o.next.join(', ')):''):'Code'}</button> <button type="button" onclick="pickRoundChoice('${safeDt}',${ti})" title="${st==='chosen'?'Annuler ce choix':'Retenir ce circuit'}" style="${smallBtn};${st==='chosen'?'background:#102a32;color:#fff;border-color:#102a32':''}">${st==='chosen'?'Retenu ✓':st==='out'?'Hors parcours':st==='dropped'?'Non retenu':'Retenir'}</button> `;};
        const chips=tracksList.length>1
          ?`<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">${tracksList.map((t,ti)=>`<span class="tag" style="display:inline-flex;align-items:center;gap:5px">${esc(t.trackName||track(t.trackId||t.id))} ${choiceBtns(t,ti)}${tracksList.length>1?`<button type="button" onclick="setTrackFormat('${safeDt}',${ti})" title="Format sur ce circuit" style="background:none;border:1px solid currentColor;border-radius:3px;color:inherit;cursor:pointer;font-size:10px;padding:0 4px">${ownTrackFormat(dt,t.trackId,t.layoutId)?esc(ownTrackFormat(dt,t.trackId,t.layoutId)):'Format'}</button>`:''} <button type="button" onclick="reimportCalendarFiche('${safeDt}',${ti})" aria-label="Relire la fiche Circuit" title="Relire la fiche Circuit sur le PC serveur" style="background:none;border:none;color:inherit;cursor:pointer;font-weight:700;padding:0">↻</button> <button type="button" onclick="removeCircuitFromPlannedRound('${safeDt}',${ti})" aria-label="Retirer ce circuit" style="background:none;border:none;color:inherit;cursor:pointer;font-weight:700;padding:0">✕</button></span>`).join('')}</div>`
          :'';
        return `<div class="admin-round" style="border-style:dashed"><b>Manche ${rs.length+idx+1} · ${esc(roundNameFor(dt)||(choice?roundChoiceLabel(choice):calendarRoundLabel(val)))}${roundNameFor(dt)?' <span class="muted" style="font-weight:400">('+esc((choice?roundChoiceLabel(choice):calendarRoundLabel(val)))+')</span>':''} <span class="tag" style="margin-left:6px">À VENIR</span></b><div class="muted">${date(dt)} · Date prévisionnelle${roundFormatFor(dt)?' · '+esc(roundFormatFor(dt)):''}</div>${chips}<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><button class="btn secondary small" onclick="addCircuitToPlannedRound('${safeDt}')">+ Ajouter un circuit</button><button class="btn secondary small" onclick="setRoundFormat('${safeDt}')">Format</button><button class="btn secondary small" onclick="movePlannedRound('${safeDt}')">Date</button><button class="btn secondary small" onclick="setRoundName('${safeDt}')">Nom</button>${tracksList.length>1?`<button class="btn secondary small" onclick="toggleRoundChoice('${safeDt}')" title="Un seul de ces circuits sera couru, au choix des pilotes">${choice?'✓ Au choix des pilotes':'Au choix des pilotes'}</button>`:''}${choice?`<button class="btn secondary small" onclick="setRoundChoicePoll('${safeDt}')">${eventContext?.data?.roundChoices?.[String(dt).slice(0,10)]?.poll?'Sondage ✓':'Sondage'}</button>`:''}<button class="btn secondary small" onclick="removePlannedRound('${safeDt}')">Retirer</button></div>${choice?`<p class="muted" style="margin:6px 0 0;font-size:12px">Une seule manche : seul le circuit retenu sera couru et comptera.${(()=>{const pl=eventContext?.data?.roundChoices?.[String(dt).slice(0,10)];const at=pl&&pl.poll&&Date.parse(pl.poll.closesAt);return Number.isFinite(at)?` Sondage ${choice.chosen?'terminé':at>Date.now()?'ouvert jusqu’au '+esc(new Date(at).toLocaleString('fr-FR',{dateStyle:'medium',timeStyle:'short'})):'clos'}${choice.chosen?' · retenu par '+(pl.chosenBy==='sondage'?'le sondage':'l’admin'):''} : votes visibles sur la page de l’événement.`:'';})()}</p>`:''}</div>`;
      }).join('')
    :'';
  const roundCards=rs.map((r,i)=>{
    const races=r.sessions.filter(s=>s.type==='RACE').length;
    const quals=r.sessions.filter(s=>s.type==='QUALIFY').length;
    const info=quals?`${races} course(s) · ${quals} qualif`:`${races} course(s)`;
    return `<div class="admin-round"><b>Manche ${r.number} · ${esc(roundNameFor(r.date)||r.track)}${roundNameFor(r.date)?' <span class="muted" style="font-weight:400">('+esc(r.track)+')</span>':''}</b><div class="muted">${date(r.date)} · ${info}${roundFormatFor(r.date)?' · '+esc(roundFormatFor(r.date)):''}</div><div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><button class="btn secondary small" onclick="openAdj(${i})">Pénalités</button><button class="btn secondary small" onclick="setRoundFormat('${esc(String(r.date||'').slice(0,10))}')">Format</button><button class="btn secondary small" onclick="setRoundName('${esc(String(r.date||'').slice(0,10))}')">Nom</button><button class="btn secondary small" onclick="resetRound(${i})">Effacer</button></div></div>`;
  }).join('')+plannedRoundCards;
  return `${workspace}<div class="panel" id="admin-tool">${adminTab==='practice'?renderPracticePanel():adminTab==='afterrace'?renderAfterRacePanel():adminTab==='import'?`<h2>Importer des résultats</h2><p class="note">Import automatique uniquement pour un événement lié à un championnat AssettoHosting. Sinon, importe ses fichiers JSON manuellement. <b>PRACTICE ignorés</b>, sessions dont le nom contient « test » ignorées, sessions déjà importées actualisées (collisions &amp; meilleurs temps).</p><div class="panel" style="margin:12px 0"><h3>Liaison AssettoHosting</h3><p class="note">${ahConfig?`Lien actuel : ${esc(ahConfig.server)} · ${esc(ahConfig.uuid)}.`:'Aucun lien enregistré pour cet événement.'} Choisis manuellement le championnat ou l’Open correspondant ; la liaison seule ne lance aucun import et ne supprime aucune donnée.</p><button class="btn secondary" onclick="ahLinkScan()">🔍 Choisir un événement AssettoHosting</button><div id="ah-link-result"></div></div><div style="margin:12px 0"><button class="btn" onclick="ahImport()">📥 Importer / actualiser automatiquement les résultats</button></div><div id="ah-result"></div><div class="grid" style="margin-top:16px"><div class="panel"><h3>Importer un fichier JSON</h3><p class="note">Import manuel si besoin (un ou plusieurs).</p><input type="file" accept=".json" onchange="handleImport(event)"><br><input type="file" accept=".json" multiple onchange="bulkImport(event)" style="margin-top:8px"></div><div class="panel"><h3>Règles de filtrage automatique</h3><ul class="note"><li>QUALIFY et RACE importés.</li><li>PRACTICE systématiquement ignorés.</li><li>Toute session dont le nom (serveur/piste) contient « test » est ignorée.</li><li>Les sessions déjà importées sont réimportées pour récupérer ou actualiser leurs données de collisions et de meilleurs temps (sans doublon et en conservant les pénalités Commission).</li></ul></div></div>${currentSlug?`<p class="note" style="margin-top:12px">Ces résultats iront dans <b>${esc(eventContext.name)}</b>.</p>`:''}`:adminTab==='rounds'?`<h2>Calendrier et manches</h2><p class="note">${rs.length} manches chargées.</p><div class="grid admin-grid">${roundCards}<div class="admin-round dashed"><button class="btn secondary" onclick="addRound()">+ Ajouter une manche au calendrier</button></div></div>${(()=>{const orphans=orphanCircuitFiches();return orphans.length?`<h3 style="margin-top:22px">Fiches Circuit sans manche</h3><p class="note">Ces fiches apparaissent dans l’onglet Circuit de l’événement mais ne correspondent à aucune manche du calendrier (souvent la fiche créée avec l’événement).</p><div class="grid admin-grid">${orphans.map(({row,index})=>`<div class="admin-round" style="border-style:dashed"><b>${esc(row.label||('M'+(row.round||'?')))} · ${esc(row.name||row.trackId||'Circuit')}</b><div class="muted">${row.date?date(String(row.date).slice(0,10)):'Sans date'}</div><div style="display:flex;gap:8px;margin-top:8px"><button class="btn secondary small" onclick="removeCircuitFiche(${index})">Supprimer la fiche</button></div></div>`).join('')}</div>`:'';})()}`:adminTab==='adjust'?`<h2>Pénalités &amp; points</h2><p class="note">Ajustements de points au championnat (+ / −), pénalités temps en course (reclassement automatique), DNF/DNS/DQ ou avertissements. Les réclamations et les décisions des commissaires se traitent dans le <a href="/commission?event=${encodeURIComponent(currentSlug||'')}">portail Commission</a>, qui reporte ses verdicts ici automatiquement.</p><div class="panel" style="margin:12px 0;border-left:4px solid #9c3021;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap"><div><b>⚖️ Portail complet Commission de course (Pilotes &amp; Commissaires)</b><p class="note" style="margin:4px 0 0">Ouvre l’outil dédié pour instruire les réclamations privées déposées par les pilotes (Nom + SteamID), suivre les cumuls d’avertissements (Championnat &amp; Global) avec alertes de seuil, et synchroniser directement les décisions.</p></div><a class="btn" href="/commission${currentSlug?'?event='+encodeURIComponent(currentSlug)+'&tab=steward':'?tab=steward'}">Ouvrir le Portail Commission →</a></div>${renderCleanlinessAdvisoryPanel()}${renderRaceControlPenaltiesPanel()}${renderCommissionIncidents(rs)}${renderChampPointsPanel()}${selectedRaceAdj!==null&&rs[selectedRaceAdj]?renderAdjPanel(rs[selectedRaceAdj]):rs.length?`<div class="controls"><select onchange="selectedRaceAdj=this.value===''?null:+this.value;render()"><option value="">— Choisir une manche pour ajuster un résultat de course —</option>${rs.map((x,i)=>`<option value="${i}">Manche ${x.number} · ${esc(track(x.track))}</option>`).join('')}</select></div>`:`<p class="note">Aucune manche importée pour les pénalités de course.</p>`}${table(['Manche','Session','Pilote','Ajustement','Note',''],adjList)}`:adminTab==='drivers'?adminRoster():adminTab==='refresh'?`<h2>Circuits</h2>`+renderEventSheetTools(false)+`<div class="adm-subpanel-light" style="margin-top:14px"><h3>Mod absent du PC serveur ?</h3><p class="note">Secours manuel : lire le circuit depuis un dossier Google Drive partagé, ou corriger une fiche à la main.</p><button type="button" class="btn secondary small" onclick="adminTabs('circuits')">Ouvrir le secours Drive →</button></div>`:adminTab==='events'?`<h2>Gestion des championnats & opens</h2><p class="note">Liste de tous les événements configurés. Un événement <b>clôturé</b> bascule dans les <b>Archives</b> et n'apparaît plus sur la page d'accueil. Les classements et résultats restent accessibles depuis la section Archives et depuis le classement GLOBAL.</p>${renderEventsAdmin()}`:adminTab==='circuits'?renderCircuitsAdmin():adminTab==='globalexc'?renderGlobalExclusions():adminTab==='driverdir'?renderDriverDirectory():adminTab==='layout'?renderLayoutAdmin():adminTab==='fullbackup'?renderFullBackupAdmin():adminTab==='replays'?renderReplaysAdmin():adminTab==='telemetry'?renderTelemetryAdmin():adminTab==='race-control'?`<h2>GDSP Race Control</h2><p class="note">Prépare tes événements serveur (circuit, voitures, séances, météo, règles, script de départ lancé), lance et arrête CM1 et CM2, installe et partage les mods, et lis les journaux.</p><p><a class="btn" href="/race-control/app.html" target="_blank" rel="noopener">Ouvrir GDSP Race Control →</a></p>${renderRaceControlLinksCard()}`
:`<h2>Données et sauvegarde</h2><p class="note">Les modifications sont sauvegardées dans la base PostgreSQL du PC serveur.</p><div id="save-status" class="note" style="margin:8px 0"></div><div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn" onclick="exportData()">Exporter les sessions</button><button class="btn secondary" onclick="exportEventBackup()">Sauvegarde complète de cet événement</button><button class="btn secondary" onclick="adminOpenTool('fullbackup')" title="Tous les événements : Administration générale → Sauvegarde complète">Tout le portail →</button><button class="btn" onclick="doSaveRemote()">Enregistrer sur le serveur</button><button class="btn secondary" onclick="if(confirm('Recharger la dernière sauvegarde serveur ?')){(backendMulti&&currentSlug?loadEvent(currentSlug):loadRemoteLegacy()).then(()=>render())}">Recharger depuis le serveur</button><button class="btn secondary" onclick="resetChampionship()">Vider cet événement</button></div><p class="note" style="margin-top:12px">${currentSlug?`Événement courant : <b>${esc(eventContext.name)}</b> · `:''}Sessions chargées : ${sessions.length}.</p>`}</div>`;
}
let cleanlinessAdvisoryState={loaded:false,loading:false,error:'',items:[],drivers:[],total:0,trackFilter:''};
// Journal des pénalités Race Control (rolling_start.lua) : appliquées en jeu
// quand le jeu le permet, et toujours signalées ici. Temps ajoutés et
// disqualifications n'existent que dans le script : à reporter par la Commission.
let rcPenaltyState={loaded:false,loading:false,error:'',items:[]};
const RC_PEN_ACTIONS={issued:'Pénalité donnée',served:'Purgée',time:'Temps ajouté',dq:'Disqualification',warning:'Avertissement',slowdown:'Coupure des gaz'};
const RC_PEN_KINDS={drive_through:'drive-through',stop_and_go:'stop & go',teleport_pits:'retour aux stands',black_flag:'drapeau noir',slow_cut:'ralentissement',time_penalty:'temps',warn:'avertissement'};
const RC_PEN_REASONS={cut:'cuts',jump:'faux départ',formation:'formation',escalated:'2e pénalité',admin:'direction de course'};
async function loadRaceControlPenalties(){
  if(rcPenaltyState.loading)return;
  rcPenaltyState.loading=true;rcPenaltyState.error='';render();
  try{
    const r=await fetch('/api/race-control/penalties?limit=200',{cache:'no-store'});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(j.error||'HTTP '+r.status);
    rcPenaltyState={loaded:true,loading:false,error:'',items:Array.isArray(j.items)?j.items:[]};
  }catch(e){rcPenaltyState={...rcPenaltyState,loaded:true,loading:false,error:e.message};}
  render();
}
function renderRaceControlPenaltiesPanel(){
  if(!adminAuth)return '';
  const st=rcPenaltyState;
  const rows=(st.items||[]).slice(0,80).map(it=>{
    const dt=it.receivedAt?new Date(it.receivedAt).toLocaleString('fr-FR',{timeZone:'Europe/Paris',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
    const what=(RC_PEN_ACTIONS[it.action]||it.action)+(it.penalty&&it.action!=='time'?' · '+(RC_PEN_KINDS[it.penalty]||it.penalty):'')+(it.action==='time'?' +'+it.value+' s':'');
    const flag=it.needsCommission?' <span class="penalty">à reporter</span>':'';
    const ctx=[it.track,it.server].filter(Boolean).join(' · ')||'—';
    return `<tr><td>${esc(dt)}</td><td><b>${esc(it.driver)}</b></td><td>${esc(what)}${flag}<br><small class="muted">${esc(RC_PEN_REASONS[it.reason]||'')}${it.why?' — '+esc(it.why):''}</small></td><td>${esc(String(it.lap))}</td><td>${esc(String(it.cuts))}</td><td>${esc(ctx)}</td></tr>`;
  });
  const toReport=(st.items||[]).filter(it=>it.needsCommission).length;
  return `<div class="panel" style="border-left:4px solid #1b6588"><h3>Pénalités Race Control (<code>rolling_start.lua</code>)</h3>`
    +`<p class="note">Les pénalités données en jeu par le script (cuts, faux départs, formation, direction de course). Le jeu applique les passages aux stands ; <b>les temps ajoutés et les disqualifications n’existent que dans le script</b> et sont marqués « à reporter » : la Commission les saisit elle-même dans les résultats ci-dessous. Rien n’est modifié automatiquement.</p>`
    +`<p><button type="button" class="btn secondary small" onclick="loadRaceControlPenalties()" ${st.loading?'disabled':''}>${st.loading?'Chargement…':(st.loaded?'🔄 Actualiser':'📥 Charger les pénalités Race Control')}</button></p>`
    +(st.error?`<p class="note" style="color:#9c3021">Indisponible : ${esc(st.error)}</p>`:'')
    +(st.loaded?(rows.length?`<p class="note"><b>${st.items.length}</b> entrée(s), dont <b>${toReport}</b> à reporter.</p>${table(['Reçu (Paris)','Pilote','Pénalité','Tour','Cuts','Circuit / Serveur'],rows)}`:`<p class="note">Aucune pénalité reçue pour l’instant.</p>`):'')
    +`</div>`;
}
async function loadCleanlinessAdvisory(){
  if(!adminAuth||cleanlinessAdvisoryState.loading)return;
  cleanlinessAdvisoryState.loading=true;cleanlinessAdvisoryState.error='';render();
  try{
    const q=cleanlinessAdvisoryState.trackFilter?'?track='+encodeURIComponent(cleanlinessAdvisoryState.trackFilter):'';
    const r=await authFetch('/api/admin/cleanliness-advisory'+q,{cache:'no-store'});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(j.error||'HTTP '+r.status);
    cleanlinessAdvisoryState={...cleanlinessAdvisoryState,loaded:true,loading:false,items:Array.isArray(j.items)?j.items:[],drivers:Array.isArray(j.drivers)?j.drivers:[],total:Number(j.total)||0};
  }catch(e){
    cleanlinessAdvisoryState={...cleanlinessAdvisoryState,loaded:true,loading:false,error:e.message};
  }
  render();
}
async function clearCleanlinessAdvisoryLog(){
  if(!adminAuth||!confirm('Vider le journal consultatif cleanliness.lua ? Aucune donnée d’événement ni du Global ne sera modifiée.'))return;
  try{
    const r=await authFetch('/api/admin/cleanliness-advisory',{method:'DELETE'});
    if(!r.ok)throw new Error('HTTP '+r.status);
    cleanlinessAdvisoryState={...cleanlinessAdvisoryState,loaded:true,items:[],drivers:[],total:0,error:''};
    render();
  }catch(e){adminNotice('Nettoyage impossible : '+e.message);}
}
function renderCleanlinessAdvisoryPanel(){
  if(!adminAuth)return '';
  const st=cleanlinessAdvisoryState;
  const drvRows=(st.drivers||[]).slice(0,15).map(d=>`<tr><td><b>${esc(d.driver)}</b></td><td>${d.aggressorCount>0?`<span class="penalty">${d.aggressorCount}</span>`:'0'}</td><td>${d.victimCount}</td><td>${d.sharedCount}</td><td>${d.reviewCount||0}</td><td>${d.totalContacts}</td></tr>`);
  const itemRows=(st.items||[]).slice(0,40).map((it,idx)=>{
    const dt=it.receivedAt?new Date(it.receivedAt).toLocaleString('fr-FR',{timeZone:'Europe/Paris',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—';
    const verdictTxt=it.review?`À vérifier : ${it.aggressor} présumé fautif / ${it.victim}`:it.status==='both'?`Incident partagé : ${it.aggressor} / ${it.victim}`:`Agresseur présumé : ${it.aggressor} → Agressé : ${it.victim}`;
    const ctx=[it.track,it.serverName].filter(Boolean).join(' · ')||'—';
    const spd=it.relSpeedKmh>0?it.relSpeedKmh.toFixed(1)+' km/h':'—'; // 0 : anciens relevés sans vitesse
    const sev={light:'Léger',medium:'Moyen',heavy:'Lourd'}[it.severity]||'';
    return `<tr><td>#${idx+1}</td><td>${esc(dt)}</td><td><b>${esc(verdictTxt)}</b><br><small class="muted">${esc(it.reasonLabel||'')}</small></td><td>${sev?`<b>${sev}</b><br>`:''}${esc(spd)}</td><td>${esc(ctx)}</td></tr>`;
  });
  return `<div class="panel" style="border-left:4px solid #cd9a42"><h3>Pont consultatif <code>cleanliness.lua</code> → Commission</h3>`
    +`<p class="note"><b>Strictement consultatif (lecture seule) :</b> les contacts détectés en piste par le script CSP <code>cleanliness.lua</code> sont résumés ici pour éclairer les commissaires. <b>Aucun point, aucune sanction et aucun score du classement Global officiel ne sont modifiés automatiquement</b> tant qu’un commissaire ne saisit pas lui-même une décision ci-dessous.</p>`
    +`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px"><button type="button" class="btn secondary small" onclick="loadCleanlinessAdvisory()" ${st.loading?'disabled':''}>${st.loading?'Chargement…':(st.loaded?'🔄 Actualiser les relevés':'📥 Charger les relevés cleanliness.lua')}</button>`
    +`<input type="text" class="admin-input" style="max-width:210px" placeholder="Filtrer par circuit (optionnel)" value="${esc(st.trackFilter)}" onchange="cleanlinessAdvisoryState.trackFilter=this.value.trim()">`
    +(st.loaded&&st.total>0?`<button type="button" class="btn secondary small" onclick="clearCleanlinessAdvisoryLog()">Vider ce journal consultatif</button>`:'')
    +`</div>`
    +(st.error?`<p class="note" style="color:#9c3021">Indisponible : ${esc(st.error)}</p>`:'')
    +(st.loaded?(st.total===0?`<p class="note">Aucun contact consultatif reçu depuis <code>cleanliness.lua</code> pour ce filtre.</p>`
      :`<p class="note"><b>${st.total}</b> contact(s) consultatif(s) reçu(s). Synthèse indicative par pilote :</p>${table(['Pilote','Agresseur présumé','Agressé','Partagé','À vérifier','Contacts'],drvRows)}<details style="margin-top:10px"><summary style="cursor:pointer;font-weight:700">Détail chronologique des ${itemRows.length} derniers contacts</summary>${table(['#','Reçu (Paris)','Analyse FIA / FFSA indicative','Gravité','Circuit / Serveur'],itemRows)}</details>`):'')
    +`</div>`;
}
let adminSecurityStatusState={loaded:false,loading:false,error:'',data:null};
async function loadAdminSecurityStatus(){
  if(!adminAuth||adminSecurityStatusState.loading)return;
  adminSecurityStatusState.loading=true;adminSecurityStatusState.error='';render();
  try{
    const r=await authFetch('/api/admin/security-status',{cache:'no-store'});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(j.error||'HTTP '+r.status);
    adminSecurityStatusState={loaded:true,loading:false,error:'',data:j};
  }catch(e){adminSecurityStatusState={loaded:true,loading:false,error:e.message,data:null};}
  render();
}
async function downloadFullPortalBackup(){
  const statusEl=document.getElementById('full-backup-status')||document.getElementById('save-status');
  if(statusEl){statusEl.textContent='Préparation de la sauvegarde complète du portail…';statusEl.style.color='#586260';}
  try{
    const r=await authFetch('/api/admin/full-backup',{cache:'no-store'});
    if(!r.ok){
      const j=await r.json().catch(()=>({}));
      throw new Error(j.error||'HTTP '+r.status);
    }
    const textBody=await r.text();
    const parsed=JSON.parse(textBody);
    const stamp=(parsed.createdAt||new Date().toISOString()).slice(0,10);
    const url=URL.createObjectURL(new Blob([textBody],{type:'application/json'}));
    const a=document.createElement('a');
    a.href=url;a.download=`gdsp-sauvegarde-complete-${stamp}.json`;
    a.click();
    setTimeout(()=>URL.revokeObjectURL(url),2000);
    if(statusEl){statusEl.textContent=`✓ Archive téléchargée (${parsed.eventsCount||0} événement(s) + exclusions Global).`;statusEl.style.color='#3b6341';}
  }catch(e){
    if(statusEl){statusEl.textContent='✗ Échec de la sauvegarde complète : '+e.message;statusEl.style.color='#9c3021';}
    else adminNotice('Échec de la sauvegarde complète : '+e.message);
  }
}
function renderFullBackupAdmin(){
  const sec=adminSecurityStatusState;
  const secData=sec.data;
  const secRows=(secData?.recentEvents||[]).slice(0,12).map(ev=>`<tr><td>${esc(new Date(ev.at).toLocaleString('fr-FR'))}</td><td><b>${esc(ev.event)}</b></td><td><code>${esc(ev.ip||'—')}</code></td><td>${esc(ev.user||ev.reason||(ev.retryAfterSec?ev.retryAfterSec+'s':''))}</td></tr>`);
  return `<h2>Sauvegarde complète & sécurité</h2>`
    +`<div class="panel" style="margin-bottom:16px"><h3>Archive JSON complète du portail (1 clic)</h3><p class="note">Télécharge sur ton poste une archive JSON unique et datée regroupant <b>tous les événements PostgreSQL</b> (sessions, résultats, décisions Commission, calendriers, fiches voitures/circuits), les <b>exclusions du classement Global</b> et le journal consultatif <code>cleanliness.lua</code>. Aucun secret serveur (mot de passe ou clé JWT) n’y figure.</p><button type="button" class="btn" onclick="downloadFullPortalBackup()">💾 Télécharger la sauvegarde complète (JSON)</button><p id="full-backup-status" class="note" role="status" style="margin-top:10px"></p></div>`
    +`<div class="panel"><h3>Protection connexion Direction de course</h3><p class="note">Limitation anti brute-force active sur <code>/api/admin/login</code> (cookies <code>HttpOnly</code> + jeton CSRF mémoire + quota par adresse IP).</p><button type="button" class="btn secondary small" onclick="loadAdminSecurityStatus()" ${sec.loading?'disabled':''}>${sec.loading?'Lecture…':'🔍 Consulter le journal de sécurité'}</button>`
    +(sec.error?`<p class="note" style="color:#9c3021">${esc(sec.error)}</p>`:'')
    +(secData?`<p class="note" style="margin-top:10px">Plafond : <b>${secData.maxAttempts}</b> tentatives / <b>${Math.round(secData.windowSeconds/60)} min</b> · IP suivies : <b>${secData.trackedIps}</b> · IP actuellement bloquées : <b>${secData.blockedIps}</b>.</p>${secRows.length?table(['Horodatage','Événement','IP','Détail'],secRows):'<p class="note">Aucune tentative récente enregistrée depuis le démarrage.</p>'}`:'')
    +`</div>`;
}
// Suggestions uniquement : deux enregistrements réciproques, à moins de deux
// secondes et proches sur la carte. Aucun événement brut n'est supprimé.
function commissionIncidentSuggestions(rows){
  const buckets=new Map(), out=new Map();
  const key=(a,b,t)=>JSON.stringify([a,b,t]);
  const second=e=>typeof e.timestamp==='number'&&Number.isFinite(e.timestamp)&&e.timestamp>0?Math.floor(e.timestamp):null;
  rows.forEach((e,i)=>{
    const t=second(e);
    if(e.type!=='COLLISION_WITH_CAR'||!e.aid||!e.bid||e.aid===e.bid||t===null||!contactPosition(e))return;
    const k=key(e.aid,e.bid,t), list=buckets.get(k)||[];list.push(i);buckets.set(k,list);
  });
  rows.forEach((e,i)=>{
    const t=second(e),pos=contactPosition(e);
    if(e.type!=='COLLISION_WITH_CAR'||!e.aid||!e.bid||t===null||!pos)return;
    const matches=[];
    for(let n=t-2;n<=t+2;n++)for(const j of buckets.get(key(e.bid,e.aid,n))||[]){
      const other=rows[j],p=contactPosition(other);
      if(Math.abs(e.timestamp-other.timestamp)<=2 && Math.hypot(pos.X-p.X,pos.Z-p.Z)<=25)matches.push(j);
    }
    if(matches.length)out.set(i,matches);
  });
  return out;
}
function commissionIncidentTime(value){
  if(typeof value!=='number'||!Number.isFinite(value)||value<1000000000||value>=10000000000)return 'Heure indisponible';
  const d=new Date(value*1000);
  if(!Number.isFinite(d.getTime()))return 'Heure indisponible';
  return d.toLocaleString('fr-FR',{timeZone:'Europe/Paris',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'})+' (Paris)';
}
function renderCommissionIncidents(rs){
  if(!adminAuth)return '';
  const options=[];
  rs.forEach((r,ri)=>r.sessions.forEach((s,si)=>{
    if(!['RACE','QUALIFY'].includes(s.type))return;
    const n=r.sessions.slice(0,si+1).filter(x=>x.type===s.type).length;
    options.push({key:ri+':'+si,s,label:`M${r.number} · ${s.type==='RACE'?'Course':'Qualification'} ${n} · ${track(s.track)||r.track} · ${r.date}`});
  }));
  if(!options.length)return '<div class="panel"><h3>Journal des incidents</h3><p class="note">Aucune session importée.</p></div>';
  const selected=options.find(o=>o.key===commissionIncidentSession)||options[0];
  const hasFull=Array.isArray(selected.s.incidentEvents);
  const rows=hasFull?selected.s.incidentEvents:(selected.s.events||[]);
  const pilots=new Map();
  rows.forEach(e=>{if(e.aid&&e.a)pilots.set(e.aid,e.a);if(e.bid&&e.b)pilots.set(e.bid,e.b)});
  const pilot=pilots.has(commissionIncidentPilot)?commissionIncidentPilot:'';
  const suggestions=commissionIncidentSuggestions(rows);
  const visible=rows.map((e,i)=>({e,i})).filter(({e})=>!pilot||e.aid===pilot||e.bid===pilot);
  const cells=visible.map(({e,i})=>{
    const pos=contactPosition(e);
    const location=pos?`X ${pos.X.toFixed(1)} · Z ${pos.Z.toFixed(1)}`:'Position indisponible';
    const other=e.type==='COLLISION_WITH_ENV'?'Décor':(e.b||'Autre pilote inconnu');
    const speed=typeof e.speed==='number'&&Number.isFinite(e.speed)?e.speed.toFixed(1)+' km/h':'Vitesse indisponible';
    const proposed=suggestions.get(i);
    const hint=proposed?.length?`Correspondance possible : ${proposed.map(j=>'#'+(j+1)).join(', ')} (à vérifier)`:'—';
    return `<tr><td>#${i+1}</td><td>${esc(commissionIncidentTime(e.timestamp))}${e.afterSessionEnd===true?' · après session':''}</td><td>${esc(e.a||'Pilote inconnu')}</td><td>${esc(other)}</td><td>${esc(speed)}</td><td>${esc(location)}</td><td>${esc(hint)}</td></tr>`;
  });
  return `<div class="panel"><h3>Journal des incidents</h3><p class="note">Signalements bruts du serveur : aucune responsabilité ni sanction n’est attribuée. Les rapprochements sont indicatifs ; tous les signalements restent visibles.</p>`
    +(!hasFull?'<p class="note">Archive partielle : seuls les contacts entre voitures déjà conservés sont affichés. Réimporte la session pour récupérer les autres incidents, si la source les fournit.</p>':'')
    +`<div class="controls"><label>Session <select aria-label="Session des incidents" onchange="commissionIncidentSession=this.value;commissionIncidentPilot='';render()">${options.map(o=>`<option value="${esc(o.key)}" ${o.key===selected.key?'selected':''}>${esc(o.label)}</option>`).join('')}</select></label>`
    +`<label>Pilote <select aria-label="Filtrer les incidents par pilote" onchange="commissionIncidentPilot=this.value;render()"><option value="">Tous les pilotes</option>${[...pilots].sort((a,b)=>a[1].localeCompare(b[1],'fr')).map(([id,name])=>`<option value="${esc(id)}" ${id===pilot?'selected':''}>${esc(name)}</option>`).join('')}</select></label></div>`
    +`<p class="note">${visible.length} signalement(s) affiché(s) sur ${rows.length}. L’heure est affichée à Paris lorsqu’elle est disponible.</p>`
    +(cells.length?table(['#','Date et heure','Pilote','Autre / décor','Vitesse','Position monde','Rapprochement possible'],cells):'<p class="note">Aucun signalement disponible pour ce filtre.</p>')+'</div>';
}
function renderAdjPanel(r){
  const rs=rounds();
  // rounds() recrée ses objets : retrouver la manche par sa date, pas sa référence.
  const curIdx=rs.findIndex(x=>x.date===r.date);
  const switcher=(i)=>`selectedRaceAdj=${i};render()`;
  // Compter correctement les courses (RACE) — pas juste length-1 (certaines manches n'ont pas de qualif).
  const racesCount=r.sessions.filter(s=>s.type==='RACE').length;
  const quaysCount=r.sessions.filter(s=>s.type==='QUALIFY').length;
  let html=`<div class="controls"><select onchange="${switcher('Number(this.value)')}">${rs.map((x,i)=>`<option value="${i}" ${i===curIdx?'selected':''}>Manche ${x.number} · ${esc(track(x.track))}</option>`).join('')}</select></div><p class="note">${racesCount} course(s)${quaysCount?' · '+quaysCount+' qualif':''}. Sélectionne un pilote pour ajuster son résultat ou examiner sa propreté. <b>Propreté Global :</b> qualifie chaque incident, ou indique 0 si aucune faute de conduite n’est retenue. Les anciennes sanctions ne sont jamais converties automatiquement. Les incidents de Real Penalty ne sont pas évalués sans journaux.</p><div class="grid">`;
  r.sessions.forEach((s,sj)=>{
    if(s.type!=='RACE')return;
    const raceNum=r.sessions.slice(0,sj+1).filter(x=>x.type==='RACE').length;
    const rIdx=r.number-1;
    html+=`<div class="panel"><h3>Course ${raceNum}${r.tracks&&r.tracks.length>1?' · '+esc(track(s.track)):''}</h3>${table(['Pos.','Pilote','Ajuster'],s.results.map((p,i)=>`<tr><td class="pos">${i+1}</td><td>${esc(p.name)}</td><td><button class="btn secondary small" onclick="openAdjForm(${rIdx},${sj},'${String(p.id).replace(/'/g,"\\'")}')">Modifier</button> <button type="button" class="btn secondary small" data-conduct-key="${esc(`${rIdx}:${sj}:${p.id}`)}" onclick="qualifyConduct(this.dataset.conductKey)">Propreté : ${penMap[`${rIdx}:${sj}:${p.id}`]?.conduct?.reviewed?'examinée':'à examiner'}</button>${penMap[`${rIdx}:${sj}:${p.id}`]?.conduct?` <button class="btn secondary small" data-conduct-key="${esc(`${rIdx}:${sj}:${p.id}`)}" onclick="clearConduct(this.dataset.conductKey)">Annuler l’examen</button>`:''}</td></tr>`))}</div>`;
  });
  return html+'</div>';
}
function openAdj(roundIdx){selectedRaceAdj=roundIdx;adminTab='adjust';render()}
async function openAdjForm(rj,sj,did){
  const NOTE_DEFAULT={'2':'Abandon','3':'Absent'};
  const form=await adminForm({title:'Ajustement',submit:'Appliquer',fields:[
    {key:'kind',label:'Type d’ajustement',type:'choice',value:'1',options:[{value:'1',label:'Pénalité temps'},{value:'2',label:'DNF non-classé (<75%)'},{value:'3',label:'DNS (absent)'},{value:'4',label:'DQ (drapeau noir)'},{value:'5',label:'Avertissement'}]},
    {key:'seconds',label:'Ajustement temps en secondes ?',type:'number',value:'0',when:v=>String(v.kind||'1')==='1'},
    {key:'note',label:'Note / motif ?',value:v=>NOTE_DEFAULT[String(v.kind)]||'',when:v=>String(v.kind)!=='5'}
  ]});
  if(!form)return;
  const choice=String(form.kind||'').trim(),note=String(form.note||'').trim();
  if(!choice||choice==='0')return;
  if(choice==='2')return addAdjustment(rj,sj,did,0,false,false,note||'Abandon',{dnf:true});
  if(choice==='3')return addAdjustment(rj,sj,did,0,false,false,note||'Absent',{dns:true});
  if(choice==='4')return addAdjustment(rj,sj,did,0,true,false,note);
  if(choice==='5')return addAdjustment(rj,sj,did,0,false,true,'');
  if(choice!=='1')return adminNotice('Choix invalide : aucune modification.');
  addAdjustment(rj,sj,did,+form.seconds||0,false,false,note);
}
// ---------- AssettoHosting auto-import ----------
// ---------- AH championship discovery ----------
let ahChampsCache=null;
// Actualisation explicite d'un événement existant. Aucun export AH brut n'est
// stocké : l'API renvoie une projection limitée et l'admin choisit les champs.
let ahCurrentSync=null;
const AH_CURRENT_SERVERS=[
  {url:'https://fr2.assettohosting.com:50648',label:'GDSP #1 (fr2:50648)',short:'GDSP #1'},
  {url:'https://fr5.assettohosting.com:50145',label:'GDSP #2 (fr5:50145)',short:'GDSP #2'}
];
function ahCurrentServerShort(serverUrl){
  const norm=String(serverUrl||'').replace(/\/+$/,'');
  const found=AH_CURRENT_SERVERS.find(s=>s.url===norm);
  return found?found.short:(norm.replace(/^https?:\/\//,'')||'AH');
}
function renderCurrentEventAHPanel(){
  const state=ahCurrentSync,out=document.getElementById('ah-current-sync');
  if(!state||!out||state.slug!==currentSlug)return;
  const srvFilter=state.serverFilter||'';
  const filtered=srvFilter?state.items.filter(c=>c.server===srvFilter):state.items;
  const linkedServer=String(eventContext?.data?.ahServer||'').replace(/\/+$/,'');
  const linkedUuid=eventContext?.data?.ahUuid||'';
  const serverTitle=srvFilter?ahCurrentServerShort(srvFilter):'GDSP #1 & GDSP #2';
  const warning=state.hasErrors?'<p class="note" style="color:#9c3021">Liste peut-être incomplète : certains championnats ou l’un des serveurs sont indisponibles. Réessaie si le tien manque.</p>':'';
  const serverOptions=`<option value="" ${srvFilter===''?'selected':''}>Tous les serveurs (GDSP #1 &amp; GDSP #2)</option>`
    +AH_CURRENT_SERVERS.map(s=>`<option value="${esc(s.url)}" ${srvFilter===s.url?'selected':''}>${esc(s.label)}</option>`).join('');
  out.innerHTML=`<div class="panel" style="margin:12px 0"><h4>Actualiser « ${esc(eventContext.name)} » depuis ${esc(serverTitle)}</h4>${warning}`
    +`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px"><label for="ah-current-server">Serveur AssettoHosting</label><select id="ah-current-server" onchange="changeCurrentEventAHServer(this.value)">${serverOptions}</select></div>`
    +(filtered.length?`<label for="ah-current-choice">Championnat AssettoHosting à utiliser</label><select id="ah-current-choice"><option value="">— Choisir le championnat source —</option>${filtered.map(c=>{const idx=state.items.indexOf(c);const isLinked=linkedServer===c.server&&linkedUuid===c.uuid;return `<option value="${idx}" ${isLinked?'selected':''}>[${esc(ahCurrentServerShort(c.server))}] ${esc(c.name)} · progression ${esc(String(c.progress??'—'))} %</option>`;}).join('')}</select> <button type="button" class="btn secondary small" onclick="previewCurrentEventAH()">Comparer les informations</button><p class="note">Choisis le serveur et le championnat source ; l’événement GDSP sélectionné reste la destination. Rien n’est enregistré avant confirmation.</p>`:'<p class="note">Aucun championnat trouvé sur ce serveur.</p>')
    +`<div id="ah-current-preview"></div></div>`;
}
function changeCurrentEventAHServer(serverUrl){
  if(!ahCurrentSync||ahCurrentSync.slug!==currentSlug)return;
  ahCurrentSync.serverFilter=String(serverUrl||'').replace(/\/+$/,'');
  ahCurrentSync.preview=null;
  ahCurrentSync.index=-1;
  renderCurrentEventAHPanel();
}
async function scanCurrentEventAH(){
  if(!adminAuth||!currentSlug)return;
  const slug=currentSlug,out=document.getElementById('ah-current-sync');
  if(!out)return;
  ahCurrentSync=null;
  out.innerHTML='<p class="note">Lecture des championnats GDSP #1 et GDSP #2…</p>';
  try{
    const r=await apiGet('/api/ah-championships?refresh=1');
    const j=await r.json();if(!r.ok)throw Error(j.error||'HTTP '+r.status);
    if(!Array.isArray(j.items))throw Error('Réponse de la liste invalide.');
    if(currentSlug!==slug)return;
    const allowed=new Set(AH_CURRENT_SERVERS.map(s=>s.url));
    const items=j.items.filter(c=>c&&allowed.has(String(c.server||'').replace(/\/+$/,''))&&/^[0-9a-f-]{36}$/i.test(c.uuid)&&c.name)
      .map(c=>({...c,server:String(c.server).replace(/\/+$/,'')}));
    ahCurrentSync={slug,items,serverFilter:'',hasErrors:Array.isArray(j.errors)&&j.errors.length>0};
    renderCurrentEventAHPanel();
  }catch(e){if(currentSlug===slug)out.innerHTML=`<p class="note" style="color:#9c3021">Impossible de lire AssettoHosting : ${esc(e.message)}</p>`;}
}
function extractAHPreviewTracks(roundsList){
  const out=[],seen=new Set();
  for(const r of (Array.isArray(roundsList)?roundsList:[])){
    const trackId=String(r?.track||'').trim();
    if(!trackId)continue;
    const layoutId=String(r?.layout||'').trim();
    const id=layoutId?`${trackId}/${layoutId}`:trackId;
    const key=id.toLowerCase();
    if(seen.has(key))continue;
    seen.add(key);
    const label=layoutId?`${trackId} / ${layoutId}`:trackId;
    out.push({id,trackId,layoutId,name:trackId,label,date:String(r?.date||'').slice(0,10)});
  }
  return out;
}
function describeCurrentEventTracks(evData){
  const d=evData||{};
  const labels=[],seen=new Set();
  const push=(t,l,fallback)=>{
    const raw=t?(l?`${t} / ${l}`:t):(fallback||'');
    if(!raw)return;
    const k=raw.toLowerCase();
    if(seen.has(k))return;
    seen.add(k);
    labels.push(raw);
  };
  const modTracks=Array.isArray(d.modSelection?.tracks)&&d.modSelection.tracks.length?d.modSelection.tracks:(d.modSelection?.track?[d.modSelection.track]:[]);
  modTracks.forEach(t=>push(t?.trackId||t?.id,t?.layoutId,t?.name));
  (Array.isArray(d.circuitRounds)?d.circuitRounds:[]).forEach(r=>push(r?.localTrackId||r?.trackId,r?.localLayoutId||r?.layoutId,r?.name));
  Object.values(d.customCalendar||{}).forEach(v=>{
    for(const entry of calendarRoundTracks(v))push(entry.trackId,entry.layoutId,entry.trackName);
  });
  return labels.join(' | ');
}
async function previewCurrentEventAH(){
  const state=ahCurrentSync,choice=document.getElementById('ah-current-choice');
  const out=document.getElementById('ah-current-preview');
  if(!state||!out||state.slug!==currentSlug)return;
  const index=choice&&choice.value!==''?Number(choice.value):-1;
  const item=Number.isInteger(index)?state.items[index]:null;
  if(!item){out.textContent='Choisis d’abord un championnat.';return;}
  out.innerHTML='<p class="note">Lecture du championnat et comparaison…</p>';
  try{
    const qs=new URLSearchParams({server:item.server,uuid:item.uuid});
    const [pr,er]=await Promise.all([apiGet('/api/admin/ah-championship-preview?'+qs),apiGet('/api/events/'+encodeURIComponent(state.slug))]);
    const p=await pr.json(),ev=await er.json();
    if(!pr.ok)throw Error(p.error||'Aperçu indisponible.');
    if(!er.ok||ev.slug!==state.slug)throw Error('Événement GDSP indisponible.');
    if(ahCurrentSync!==state||currentSlug!==state.slug||!choice||choice.value!==String(index))return;
    if(p.server!==item.server||p.uuid!==item.uuid||!Array.isArray(p.entrants)||!Array.isArray(p.rounds))throw Error('Aperçu invalide.');
    state.preview=p;state.event=ev;state.index=index;
    const info=ev.data?.eventInfo||{};
    const itemRow=(key,label,oldValue,newValue,checked=false)=>`<label style="display:block;margin:10px 0;padding:8px;background:#f8f2e4"><input type="checkbox" id="ah-sync-${key}" ${checked?'checked':''}> <b>${esc(label)}</b><br><small>Actuel : ${esc(oldValue||'—')}<br>AssettoHosting : ${esc(newValue||'—')}</small></label>`;
    const dated=p.rounds.filter(r=>r.date&&r.track);
    const ahTracks=extractAHPreviewTracks(p.rounds);
    const list=p.rounds.map(r=>[r.name,r.track+(r.layout?' / '+r.layout:''),r.date||'date non renseignée',r.format].filter(Boolean).join(' · ')).join(' | ');
    let html='<p class="note">Coche uniquement les données à appliquer. Les autres, les affiches, les pénalités et les résultats restent inchangés.</p>';
    const currentLinkLabel=ev.data?.ahUuid?`${ahCurrentServerShort(ev.data?.ahServer)} · ${ev.data.ahUuid}`:'Aucune';
    html+=itemRow('link','Lier la source pour les prochains imports',currentLinkLabel,`${ahCurrentServerShort(p.server)} · ${p.name}`);
    if(p.name)html+=itemRow('name','Nom de l’événement',ev.name,p.name);
    if(p.briefing)html+=itemRow('briefing','Présentation',info.briefing,p.briefing);
    if(p.car)html+=itemRow('car','Voiture / catégorie (identifiant du mod)',info.car,p.car);
    if(ahTracks.length)html+=itemRow('circuit','Circuit(s) / tracé(s) (onglet Circuit + fiche locale si installée)',describeCurrentEventTracks(ev.data),ahTracks.map(t=>t.label).join(' | '));
    if(p.formatText)html+=itemRow('format','Format sportif',info.formatText,p.formatText);
    if(p.registrationUrl)html+=itemRow('registration','Lien d’inscription',info.registrationUrl,p.registrationUrl);
    if(p.entrantsAvailable){
      const old=ev.data?.ahEntrants||[],drivers=GDSPEntrantRoles.drivers(p.entrants),services=GDSPEntrantRoles.services(p.entrants);
      const details=p.entrants.length?p.entrants.map(x=>[x.name,x.team,x.car,x.skin,GDSPEntrantRoles.serviceRole(x)?'service · '+GDSPEntrantRoles.serviceRole(x):'pilote'].filter(Boolean).join(' · ')).join(' | '):'Aucun engagé';
      html+=itemRow('entrants','Liste des engagés et leurs skins (sans modifier les classements)',`${GDSPEntrantRoles.drivers(old).length} pilote(s), ${GDSPEntrantRoles.services(old).length} service(s)`,`${drivers.length} pilote(s), ${services.length} service(s) · ${details}`);
      if(services.length)html+='<p class="note">Les inscriptions de service sont conservées et affichées séparément, sans modifier les résultats. Vérifie les noms proposés avant de confirmer.</p>';
    }
    if(dated.length)html+=itemRow('calendar','Ajouter les manches datées au calendrier',`${Object.keys(ev.data?.customCalendar||{}).length} date(s)`,dated.map(r=>`${r.date} : ${r.track}${r.layout?' / '+r.layout:''}`).join(' | '));
    if(p.points)html+=itemRow('points','Barème — peut modifier les classements',JSON.stringify(ev.points_config||{}),JSON.stringify(p.points));
    html+=`<p class="note"><b>Manches détectées :</b> ${esc(list||'aucune')}. Les manches sans date ne sont pas ajoutées automatiquement au calendrier, mais leur circuit peut être associé via la case « Circuit(s) / tracé(s) ».${p.note?' '+esc(p.note):''}</p>`
      +'<p class="note">Les résultats existants ne sont pas modifiés ici. Pour les actualiser, utilise ensuite « Importer les résultats » de cet événement.</p>'
      +'<button type="button" class="btn small" onclick="applyCurrentEventAH()">Appliquer les cases cochées</button>';
    out.innerHTML=html;
  }catch(e){if(ahCurrentSync===state&&currentSlug===state.slug)out.innerHTML=`<p class="note" style="color:#9c3021">Aperçu impossible : ${esc(e.message)}</p>`;}
}
async function applyCurrentEventAH(){
  const state=ahCurrentSync,p=state?.preview,original=state?.event;
  if(!state||!p||!original||state.slug!==currentSlug||!adminAuth||state.busy)return;
  if(document.getElementById('ah-current-choice')?.value!==String(state.index)){adminNotice('Le championnat source a changé. Compare de nouveau avant d’appliquer.');return;}
  const checked=key=>!!document.getElementById('ah-sync-'+key)?.checked;
  const keys=['link','name','briefing','car','circuit','format','registration','entrants','calendar','points'].filter(checked);
  if(!keys.length){adminNotice('Coche au moins une donnée à appliquer.');return;}
  if(!confirm('Appliquer les données cochées à « '+original.name+' » ? Les modifications non enregistrées dans ce formulaire seront perdues. Les résultats et pénalités seront conservés.'))return;
  state.busy=true;
  try{
    const get=await apiGet('/api/events/'+encodeURIComponent(state.slug));
    const latest=await get.json();if(!get.ok||latest.slug!==state.slug)throw Error('Impossible de relire l’événement.');
    if(ahCurrentSync!==state||currentSlug!==state.slug||document.getElementById('ah-current-choice')?.value!==String(state.index))throw Error('L’événement ou la source sélectionnée a changé : recommence la comparaison.');
    const fingerprint=e=>JSON.stringify([e.name,e.kind,e.updated_at,e.points_config,e.data]);
    if(fingerprint(latest)!==fingerprint(original))throw Error('L’événement a changé depuis la comparaison. Recharge l’aperçu avant de réessayer.');
    const data={...(latest.data||{})},info={...(data.eventInfo||{})};
    const selected=key=>keys.includes(key);
    if(selected('link')){data.ahServer=p.server;data.ahUuid=p.uuid;}
    if(selected('briefing')&&p.briefing)info.briefing=p.briefing;
    if(selected('car')&&p.car)info.car=p.car;
    if(selected('format')&&p.formatText)info.formatText=p.formatText;
    if(selected('registration')&&p.registrationUrl)info.registrationUrl=p.registrationUrl;
    if(keys.some(k=>['briefing','car','format','registration'].includes(k)))data.eventInfo=info;
    if(selected('entrants')&&p.entrantsAvailable){data.ahEntrants=p.entrants;data.ahEntrantsServer=p.server;}
    if(selected('circuit')){
      const ahTracks=extractAHPreviewTracks(p.rounds);
      if(ahTracks.length){
        const prevMod=(data.modSelection&&typeof data.modSelection==='object')?{...data.modSelection}:{version:1,cars:[]};
        const trackSnapshots=ahTracks.map(t=>({id:t.id,trackId:t.trackId,layoutId:t.layoutId,name:t.name,country:'',length:'',metadataAvailable:false}));
        const importedSheets=[];
        for(let ti=0;ti<ahTracks.length;ti++){
          const trk=ahTracks[ti];
          const roundNum=ti+1;
          try{
            const imp=await requestLocalCircuitImport(trk,trk.date||null,roundNum);
            if(imp&&imp.round){
              if(!imp.round.technicalUnavailable)trackSnapshots[ti].metadataAvailable=true;
              if(imp.round.name)trackSnapshots[ti].name=imp.round.name;
              if(imp.round.country)trackSnapshots[ti].country=imp.round.country;
              if(imp.round.lengthStr)trackSnapshots[ti].length=imp.round.lengthStr;
              importedSheets.push(imp.round);
              upsertLocalCircuitRound(data,{...imp.round,round:roundNum,label:`M${roundNum}`});
            }
          }catch(_){/* Mod absent en local : le placeholder modSelection reste conservé */}
        }
        prevMod.track=trackSnapshots[0]||null;
        prevMod.tracks=trackSnapshots;
        if(importedSheets.length){
          prevMod.trackSheet=importedSheets[0];
          prevMod.trackSheets=importedSheets;
        }
        data.modSelection=prevMod;
        circuitsCache=null;circuitsError='';
      }
    }
    if(selected('calendar')){
      const calendar={...(data.customCalendar||{})};
      for(const r of p.rounds){
        if(!r.date||!r.track)continue;
        calendar[r.date]=mergeCalendarRoundTracks(calendar[r.date],[{trackId:r.track,layoutId:r.layout,trackName:r.track}]);
      }
      data.customCalendar=calendar;
    }
    const body={data};
    if(selected('name')&&p.name)body.name=p.name;
    if(selected('points')&&p.points)body.pointsConfig={...(latest.points_config||{}),...p.points};
    const result=await apiPut('/api/events/'+encodeURIComponent(state.slug),body);
    const response=await result.json().catch(()=>({}));if(!result.ok)throw Error(response.error||'HTTP '+result.status);
    const listed=events.find(e=>e.slug===state.slug);
    if(listed){
      if(body.name)listed.name=body.name;
      if(body.pointsConfig)listed.points_config=body.pointsConfig;
      if(listed.data)listed.data=data;
      if(response.event?.updated_at)listed.updated_at=response.event.updated_at;
    }
    ahCurrentSync=null;
    const reloaded=await loadEvent(state.slug);
    render();
    if(!reloaded)adminNotice('Mise à jour enregistrée, mais le rechargement a échoué. Recharge la page.');
    else adminNotice('Mise à jour enregistrée pour « '+reloaded.name+' ». Les résultats et pénalités n’ont pas été modifiés.');
  }catch(e){adminNotice('Actualisation impossible : '+e.message);}
  finally{state.busy=false;}
}
async function ahScanChamps(){
  const out=document.getElementById('ah-champs-result');
  if(out)out.innerHTML='<p class="note">Scan des serveurs AssettoHosting en cours… (peut prendre 10-20s, les serveurs doivent être réveillés)</p>';
  try{
    const r=await apiGet('/api/ah-championships');
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error((j.error||'HTTP '+r.status)+'');
    if(!Array.isArray(j.items))throw new Error('Réponse inattendue (items non tableau): '+JSON.stringify(j).slice(0,200));
    ahChampsCache=j.items;
    renderAhChamps();
  }catch(e){if(out)out.innerHTML=`<p class="note" style="color:#9c3021">✗ ${esc(e.message)}</p>`;console.error('ah-scan',e)}
}
function renderAhChamps(){
  const out=document.getElementById('ah-champs-result');if(!out||!ahChampsCache)return;
  try{
  if(!Array.isArray(ahChampsCache)){out.innerHTML='<p class="note">Réponse invalide du serveur.</p>';return}
  if(!ahChampsCache.length){out.innerHTML='<p class="note">Aucun championnat trouvé.</p>';return}
  const existing=new Set(events.map(e=>e.slug));
  const rows=ahChampsCache.map(c=>{
    try{
      const exists=events.some(e=>e.slug===c.slug);
      const tag=eventKindTagHtml(c.kind||'championship');
      const scale=Array.isArray(c.pointsScale)?c.pointsScale:[];
      const prog=Number.isFinite(c.progress)?c.progress.toFixed(0):'—';
      const nev=Number.isFinite(c.numEvents)?c.numEvents:0;
      return `<tr>
        <td>${tag}</td>
        <td><b>${esc(c.name||'?')}</b><br><span class="muted">${esc(String(c.server||'').replace('https://',''))}</span></td>
        <td>${prog}</td>
        <td>${nev}</td>
        <td>${scale.slice(0,5).join('/')}${scale.length>5?'…':''}</td>
        <td>${exists?'<span class="tag archive">déjà présent</span>':`<button class="btn secondary small" data-ah-server="${esc(c.server)}" data-ah-uuid="${esc(c.uuid)}" data-ah-slug="${esc(c.slug)}" onclick="ahCreateEventFromBtn(this)">+ Créer</button>`}</td>
      </tr>`;
    }catch(e){return `<tr><td colspan="6" class="muted">Erreur ligne : ${esc(e.message)}</td></tr>`}
  });
  out.innerHTML=`<p class="note">${ahChampsCache.length} championnats/opens détectés. Les championnats de type « test » et doublons ont été filtrés. Clique sur « Créer » pour ajouter un événement dans le portail avec son barème.</p>${table(['','Nom','Progression','Manches','Barème (places)',''],rows)}`;
  }catch(e){out.innerHTML='<p class="note" style="color:#9c3021">✗ '+esc(e.message)+'<br><pre style="font-size:11px;overflow:auto">'+esc(e.stack||'')+'</pre></p>'}
}
async function ahCreateEventFromBtn(btn){
  if(btn.disabled)return;
  const server=btn.dataset.ahServer, uuid=btn.dataset.ahUuid, slug=btn.dataset.ahSlug;
  const oldText=btn.textContent;
  btn.disabled=true;btn.textContent='⏳ Création…';
  try{
    // Vérifie d'abord que le backend répond (sinon ça va rester bloqué en erreur silencieuse)
    const h=await authFetch('/api/events',{cache:'no-store'}).catch(()=>null);
    if(!h||!h.ok||!/json/i.test(h.headers.get('content-type')||'')){
      adminNotice("❌ Le serveur GDSP ne répond pas (API des événements introuvable).\n\nVérifie que le site Node (app.js) et sa base tournent sur le PC serveur, puis réessaie.\n\nLes autres pages (classements, résultats, GLOBAL) restent consultables normalement.");
      return;
    }
    if(!adminAuth||!adminToken){
      adminNotice("Tu dois être connecté en tant qu'administrateur pour créer un événement.");
      return;
    }
    await ahCreateEvent(server,uuid,slug);
  }catch(e){
    adminNotice('Erreur : '+e.message);
  }finally{
    btn.disabled=false;btn.textContent=oldText;
  }
}
async function ahCreateEvent(server,uuid,slug){
  try{
    // 1. Créer l'event via le backend en récupérant le barème depuis le cache
    const c=ahChampsCache.find(x=>x.uuid===uuid);if(!c)return;
    const cfg={
      pointsScale:c.pointsScale,
      polePoints:c.polePoints,
      bestLapPoints:c.bestLapPoints,
      mostLapsLed:c.mostLapsLedPoints,
      doubleLongRaces:false,
      longRaceMinutes:60,
      minPercentDistance:(c.minDistancePct/100)||0.75,
      jokerCount:c.ignoreWorst>0?c.numEvents-c.ignoreWorst:c.numEvents,
      jokerEnabled:(c.ignoreWorst>0?c.numEvents-c.ignoreWorst:c.numEvents)>0,
      globalCoef:eventKindMeta(c.kind||'championship').coef,
      secondRaceMultiplier:c.secondRaceMultiplier||1
    };
    // Normalise le slug généré par AH (caractères non autorisés)
    const safeSlug=String(c.slug||'').toLowerCase()
      .replace(/[^a-z0-9]+/g,'-')
      .replace(/^-+|-+$/g,'')
      .slice(0,60);
    if(!/^[a-z0-9][a-z0-9-]{1,60}$/.test(safeSlug)){
      throw new Error('Slug généré invalide ("'+c.slug+'"). Renomme le championnat sur AH puis rescane.');
    }
    markEventSlugDeleted(safeSlug,false);
    const r=await apiPost('/api/events',{slug:safeSlug,name:c.name,kind:c.kind,pointsConfig:cfg,data:{ahServer:c.server,ahUuid:c.uuid}});
    let j={};
    try{j=await r.json()}catch(e){
      const text=await r.text().catch(()=>'');
      throw new Error('Réponse inattendue du serveur (HTTP '+r.status+')'+(text?' : '+text.slice(0,200):''));
    }
    if(!r.ok)throw new Error(j.error||'Erreur HTTP '+r.status+' lors de la création.');
    // Sauvegarder le lien AH aussi en local
    try{localStorage.setItem('gdsp_ah_map',JSON.stringify(Object.assign({},JSON.parse(localStorage.getItem('gdsp_ah_map')||'{}'),{[safeSlug]:{server:c.server,uuid:c.uuid}})))}catch(e){}
    // Recharger events
    const lr=await apiGet('/api/events');
    let lj={};try{lj=await lr.json()}catch(e){}
    if(Array.isArray(lj.events))events=filterEventsList(lj.events);
    adminNotice('✅ Événement créé : '+c.name+' (slug: '+safeSlug+').\n\nTu peux maintenant le sélectionner dans le menu et y importer ses résultats.');
    await switchEvent(safeSlug);
    render();
  }catch(e){adminNotice('❌ Erreur création événement : '+e.message)}
}
// La sélection est explicite : deux événements peuvent avoir des noms proches.
let ahLinkChoices=null;
async function ahLinkScan(){
  const slug=currentSlug;
  const out=document.getElementById('ah-link-result');
  if(!slug||!adminAuth||!adminToken){if(out)out.textContent='Sélectionne un événement et connecte-toi comme administrateur.';return;}
  ahLinkChoices=null;
  if(out)out.textContent='Recherche des événements AssettoHosting…';
  try{
    const r=await apiGet('/api/ah-championships');
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
    if(!Array.isArray(j.items))throw new Error('Liste AssettoHosting invalide.');
    if(currentSlug!==slug)return;
    const target=document.getElementById('ah-link-result');if(!target)return;
    const choices=j.items.filter(c=>c&&typeof c.name==='string'&&typeof c.server==='string'&&typeof c.uuid==='string');
    ahLinkChoices={slug,items:choices};
    const warning=Array.isArray(j.errors)&&j.errors.length?'<p class="note">⚠ Certains serveurs n’ont pas répondu : la liste peut être incomplète.</p>':'';
    if(!choices.length){target.innerHTML=warning+'<p class="note">Aucun événement disponible. Réessaie plus tard ou importe les JSON manuellement.</p>';return;}
    target.innerHTML=warning+'<p class="note">Vérifie le nom et le serveur avant de confirmer. Cela ne nettoie pas les sessions déjà présentes.</p>'+
      '<label>Événement AssettoHosting <select id="ah-link-choice"><option value="">— Sélectionner —</option>'+choices.map((c,i)=>`<option value="${i}">${esc(c.name)}${c.inactive?' · inactif':''} · ${esc(c.server)} · ${esc(c.uuid)}</option>`).join('')+'</select></label> <button class="btn secondary" onclick="ahLinkSave()">Lier à cet événement GDSP</button>';
  }catch(e){if(currentSlug===slug){const target=document.getElementById('ah-link-result');if(target)target.innerHTML=`<p class="note" style="color:#9c3021">Erreur : ${esc(e.message)}</p>`;}}
}
async function ahLinkSave(){
  const select=document.getElementById('ah-link-choice');
  const value=select&&select.value;
  const list=ahLinkChoices;
  if(!adminAuth||!adminToken||!list||currentSlug!==list.slug||!/^\d+$/.test(value||'')){adminNotice('Sélectionne un événement AssettoHosting pour l’événement courant.');return;}
  const c=list.items[Number(value)];if(!c)return;
  const slug=list.slug, name=eventContext&&eventContext.name||slug;
  if(!confirm(`Lier « ${name} » à « ${c.name} » sur ${c.server} ?\n\nVérifie cette correspondance. Aucun résultat ne sera importé ni supprimé maintenant.`))return;
  try{
    const r=await apiPost('/api/events/'+encodeURIComponent(slug)+'/ah-link',{server:c.server,uuid:c.uuid});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
    // Ne pas modifier le contexte d'un autre événement si l'utilisateur a navigué.
    if(currentSlug===slug&&eventContext){
      ahConfig={server:c.server,uuid:c.uuid};
      eventContext.data=Object.assign({},eventContext.data,{ahServer:c.server,ahUuid:c.uuid});
      render();
      const target=document.getElementById('ah-link-result');
      if(target)target.innerHTML=`<p class="note">✓ Liaison enregistrée avec ${esc(c.name)}. Aucun import n’a été lancé ; les anciennes sessions restent inchangées.</p>`;
    }
    try{const map=JSON.parse(localStorage.getItem('gdsp_ah_map')||'{}');map[slug]={server:c.server,uuid:c.uuid};localStorage.setItem('gdsp_ah_map',JSON.stringify(map));}catch(_){}
    ahLinkChoices=null;
  }catch(e){adminNotice('Échec de la liaison : '+e.message);}
}
async function ahImport(){
  const out=document.getElementById('ah-result');
  if(out){out.innerHTML='<p class="note">Scan des serveurs AssettoHosting en cours…</p>'}
  try{
    // Ne jamais importer un scan global dans un événement : il mélange les
    // résultats de championnats et opens différents, même après confirmation.
    if(!currentSlug||!ahConfig||!ahConfig.server||!ahConfig.uuid){
      if(out)out.innerHTML='<p class="note" style="color:#9c3021">Import automatique indisponible : cet événement n’est pas lié à un championnat AssettoHosting. Pour éviter de mélanger les événements, importe uniquement ses fichiers JSON manuellement. Ne supprime pas cet événement pour le recréer.</p>';
      return;
    }
    const endpoint=`/api/ah-championship-sessions?server=${encodeURIComponent(ahConfig.server)}&uuid=${encodeURIComponent(ahConfig.uuid)}&refresh=1`;
    const r=await apiGet(endpoint);
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
    let items=(j.items||[]).map(x=>({...x,_type:x.sessionType||x.rawType||x.type}));
    // Filtres:
    // 1) Enlever PRACTICE
    items=items.filter(x=>x._type!=='PRACTICE');
    if(qualifyingWindow())items=items.filter(x=>x._type!=='QUALIFY');
    // 2) Enlever celles qui contiennent "test" en mot entier dans le nom/serveur/url (insensible à la casse)
    const isTest=x=>/\btest\b/i.test((x.eventName||'')+' '+(x.sessionName||'')+' '+(x.filename||'')+' '+(x.server||''));
    items=items.filter(x=>!isTest(x));
    // 3) Identifier les nouvelles sessions et celles déjà importées (à actualiser pour collisions & meilleurs temps)
    const existing=new Set(sessions.filter(s=>s&&s.date).map(s=>sessionSlotKey(s.date,s.type)).filter(Boolean));
    const validItems=items.filter(x=>x.date&&isFinite(new Date(x.date)));
    const newItems=validItems.filter(x=>!existing.has(sessionSlotKey(x.date,x._type)));
    const alreadyItems=validItems.filter(x=>existing.has(sessionSlotKey(x.date,x._type)));
    const evLabel=esc(j.championship||'');
    const missingCount=Array.isArray(j.diagnostics?.missing)?j.diagnostics.missing.length:0;
    if(ahConfig && out){
      if(items.length===0){
        out.innerHTML=`<p class="note">Événement lié à <b>${evLabel}</b> (${j.events||0} manches côté AH), mais <b>aucune session récupérable automatiquement</b> dans l’export. Les résultats absents ou non identifiables doivent être importés manuellement si tu possèdes leurs fichiers JSON.</p>`;
        return;
      }
      out.innerHTML=`<p class="note">Événement lié à <b>${evLabel}</b> (${j.events||0} manches côté AH, ${items.length} sessions récupérables depuis l'archive AH). ${newItems.length} nouvelle(s), ${alreadyItems.length} déjà importée(s) (actualisation collisions &amp; meilleurs temps). ${missingCount?missingCount+' session(s) sans résultat identifiable ignorée(s) : import JSON manuel si disponible.':''}</p>`;
    }
    if(!validItems.length){
      const msg=`✅ Aucune session QUALIFY/RACE récupérable depuis AssettoHosting (PRACTICE ignorées).`;
      if(out)out.innerHTML=(ahConfig?out.innerHTML:'')+`<p class="note">${msg}</p>`;
      return;
    }
    if(out)out.innerHTML+=(ahConfig?'':`<p class="note">Récupération et actualisation de ${validItems.length} session(s) en cours (${newItems.length} nouvelle(s), ${alreadyItems.length} déjà importée(s))…</p>`);
    let added=0,updated=0,err=0,details=[];
    for(const it of validItems){
      try{
        let fr,txt,fname=it.filename||(it.rawType+'_'+(it.date||'').slice(0,10));
        if(it.source==='export'){
          const qs=new URLSearchParams({server:it.server,uuid:ahConfig.uuid,eventId:it.eventId,rawType:it.rawType,refresh:'1'}).toString();
          fr=await apiGet('/api/ah-championship-session-json?'+qs);
        }else{
          fr=await apiGet('/api/ah-fetch?refresh=1&url='+encodeURIComponent(it.url));
        }
        if(!fr.ok)throw new Error('HTTP '+fr.status);
        txt=await fr.text();
        const meta={};
        if(importSessionJson(txt,fname,{silent:true,outMeta:meta})){
          const statsTxt=`${meta.positionedEvents||0}/${meta.eventsCount||0} collision(s) positionnée(s), ${meta.sectorsLapsCount||0} tour(s) avec secteurs, ${meta.bestLapsCount||0} meilleur(s) temps`;
          if(meta.updated){updated++;details.push(`↻ ${it._type} ${it.track||''} ${it.eventName?'('+it.eventName+') ':''}— actualisée (${statsTxt})`)}
          else{added++;details.push(`+ ${it._type} ${it.track||''} ${it.eventName?'('+it.eventName+') ':''}— ${statsTxt}`)}
        }
        else{err++;details.push(`✗ erreur parsing ${fname}`)}
      }catch(e){err++;details.push(`✗ ${it._type} ${it.eventName||''}: ${e.message}`)}
    }
    const backfill=await backfillCircuitWorldProjection();
    let saveNote='';
    if(added>0||updated>0||backfill.refreshed>0){
      saveState({remote:false});
      if(adminToken){
        try{await saveRemote();saveNote=' Sauvegarde serveur confirmée.';}
        catch(e){saveNote=` <span style="color:#9c3021">⚠ Échec sauvegarde serveur : ${esc(e.message)}</span>`;}
      }
    }
    render();
    const projNote=backfill.refreshed?`<p class="note">🧭 ${backfill.refreshed} fiche(s) circuit recalibrée(s) pour le placement GPS des collisions.</p>`:''
      +(backfill.missing?`<p class="note" style="color:#8a5a14">⚠ ${backfill.missing} fiche(s) circuit sans repère GPS (<code>worldProjection</code>) : actualise la fiche circuit depuis un serveur local ou Google Drive pour afficher les collisions sur le tracé.</p>`:'');
    const resultOut=document.getElementById('ah-result');
    if(resultOut)resultOut.innerHTML+=`<p class="note"><b>Import terminé :</b> ${added} nouvelle(s), ${updated} actualisée(s) (collisions &amp; meilleurs temps), ${err} erreur(s).${saveNote}</p>${missingCount?`<p class="note">⚠ ${missingCount} session(s) sans résultat identifiable ignorée(s) : import JSON manuel si disponible.</p>`:''}${projNote}<ul class="note" style="font-family:monospace;font-size:11px">${details.map(d=>'<li>'+esc(d)+'</li>').join('')}</ul>`;
  }catch(e){if(out)out.innerHTML=`<p class="note" style="color:#9c3021">✗ Erreur : ${esc(e.message)}</p>`}
}
window.__gdspAdminCode=true;

// ---------- Assistant « Après la course » ----------
// Un écran par manche qui rassemble les étapes d'après-course : résultats,
// vidéos MP4, replays .acreplay, Commission et fiches Discord. L'état de chaque
// étape est lu sur le site (rien à cocher à la main), sauf la publication sur
// Discord, que le site ne peut pas voir : elle est mémorisée dans ce navigateur.
let afterRaceRoundKey='',afterRaceReplays=null,afterRaceReplaysPending=false,afterRaceCommission=null,afterRaceCommissionPending=false;
function afterRaceRerender(){if(adminAuth&&page==='admin'&&adminTab==='afterrace'){try{renderKeepingInput();}catch(_){}}}
function loadAfterRaceReplays(force){
  if(afterRaceReplaysPending||(!force&&afterRaceReplays&&!afterRaceReplays.error))return;
  afterRaceReplaysPending=true;
  (async()=>{
    try{
      const r=await authFetch('/api/replays',{cache:'no-store'});
      if(!r.ok)throw new Error('HTTP '+r.status);
      const d=await r.json();
      afterRaceReplays={files:Array.isArray(d.files)?d.files:[]};
    }catch(e){afterRaceReplays={files:[],error:e.message||'liste indisponible'};}
    finally{afterRaceReplaysPending=false;}
    afterRaceRerender();
  })();
}
function loadAfterRaceCommission(force){
  if(afterRaceCommissionPending||(!force&&afterRaceCommission&&!afterRaceCommission.error))return;
  afterRaceCommissionPending=true;
  (async()=>{
    try{
      const r=await authFetch('/api/commission/overview',{cache:'no-store'});
      if(!r.ok)throw new Error('HTTP '+r.status);
      afterRaceCommission=await r.json();
    }catch(e){afterRaceCommission={error:e.message||'indisponible'};}
    finally{afterRaceCommissionPending=false;}
    afterRaceRerender();
  })();
}
function refreshAfterRace(){loadAdminVideos(true);loadAfterRaceReplays(true);loadAfterRaceCommission(true);}
// Manches proposées : manches importées, puis dates du calendrier déjà passées
// (ou du jour) sans résultats, pour pouvoir commencer par l'import.
function afterRaceRounds(today){
  const day=today||new Date().toISOString().slice(0,10);
  const rs=rounds(),imported=new Set(rs.map(r=>r.date));
  const list=rs.map((r,i)=>({key:r.date,date:r.date,index:i,number:r.number,track:r.track,round:r,imported:true}));
  const cal=customCalendar&&typeof customCalendar==='object'?customCalendar:{};
  for(const [k,v] of Object.entries(cal)){
    const d=String(k).slice(0,10);
    if(!/^\d{4}-\d\d-\d\d$/.test(d)||imported.has(d)||d>day)continue;
    list.push({key:d,date:d,index:-1,number:0,track:calendarRoundLabel(v),round:null,imported:false});
  }
  list.sort((a,b)=>a.date.localeCompare(b.date));
  // Numéro de manche des fichiers (vidéos, replays) : celui des manches importées.
  list.forEach((x,i)=>{x.number=x.imported?x.round.number:i+1;});
  return list;
}
function afterRaceDiscordKey(slug,date){return 'gdsp_after_race_discord:'+slug+':'+date;}
function afterRaceDiscordDone(slug,date){try{return localStorage.getItem(afterRaceDiscordKey(slug,date))==='1';}catch(_){return false;}}
function toggleAfterRaceDiscord(date,checked){
  try{if(checked)localStorage.setItem(afterRaceDiscordKey(currentSlug,date),'1');else localStorage.removeItem(afterRaceDiscordKey(currentSlug,date));}catch(_){}
  render();
}
function selectAfterRaceRound(key){afterRaceRoundKey=String(key||'');render();}
function afterRaceSessionCard(roundIndex,sessIndex){round=roundIndex;sessionIndex=sessIndex;return downloadSessionPodiumCard();}
function afterRaceOpenVideos(){eventSheetTab='settings';eventsSubTab='editor';editorTab='videos';adminTab='events';render();setTimeout(()=>{try{document.getElementById('event-video-status')?.scrollIntoView?.({block:'center'});}catch(_){}},60);}
// Étapes d'une manche, calculées à partir des données chargées : testable sans DOM.
function afterRaceSteps({item,slug,videos=[],replays=null,commission=null,discordDone=false,now=Date.now()}){
  const races=item.round?item.round.sessions.filter(s=>s.type==='RACE'):[];
  const courses=races.length;
  const steps=[];
  steps.push({id:'results',title:'Résultats importés',
    state:item.imported&&courses?'done':'todo',
    detail:item.imported?(courses?`${item.round.sessions.length} session${item.round.sessions.length>1?'s':''} dont ${courses} course${courses>1?'s':''}`:'Aucune course dans les sessions importées'):'Pas encore importés depuis AssettoHosting'});
  const roundNo=item.number;
  const vids=videos.filter(v=>Number(v.round)===roundNo);
  steps.push({id:'videos',title:'Vidéos des courses (MP4)',
    state:!courses?'wait':vids.length>=courses?'done':'todo',
    detail:!courses?'Après l’import des résultats':`${Math.min(vids.length,courses)} / ${courses} vidéo${courses>1?'s':''} en ligne`});
  const prefix=`${slug}-m${roundNo}-course-`;
  const reps=replays&&Array.isArray(replays.files)?replays.files.filter(f=>String(f.name||'').startsWith(prefix)&&/\.acreplay$/i.test(f.name)):[];
  steps.push({id:'replays',title:'Replays .acreplay',
    state:!courses?'wait':replays==null?'loading':replays.error?'unknown':reps.length>=courses?'done':'todo',
    detail:!courses?'Après l’import des résultats':replays==null?'Chargement…':replays.error?'Liste indisponible':`${Math.min(reps.length,courses)} / ${courses} replay${courses>1?'s':''} envoyé${courses>1?'s':''}`});
  let comState='loading',comDetail='Chargement…',comDeadline='';
  if(commission&&commission.error){comState='unknown';comDetail='Données Commission indisponibles';}
  else if(commission){
    const cat=(commission.catalog||[]).find(e=>e.slug===slug);
    if(!cat){comState='none';comDetail='Pas de Commission pour cet événement';}
    else{
      const cr=(cat.rounds||[]).find(r=>r.date===item.date);
      comDeadline=cr&&cr.protestDeadline||'';
      const open=(commission.cases||[]).filter(c=>c.eventSlug===slug&&(c.status==='pending'||c.status==='in_review')&&(cr?Number(c.roundIndex)===Number(cr.roundIndex):false));
      const deadlinePassed=comDeadline?Date.parse(comDeadline)<now:true;
      comState=open.length?'todo':(!item.imported?'wait':deadlinePassed?'done':'open');
      comDetail=(open.length?`${open.length} dossier${open.length>1?'s':''} à juger`:'Aucun dossier en cours')
        +(comDeadline?` · réclamations ${deadlinePassed?'closes depuis':'ouvertes jusqu’au'} ${new Date(comDeadline).toLocaleString('fr-FR',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}`:'');
    }
  }
  steps.push({id:'commission',title:'Commission de course',state:comState,detail:comDetail,deadline:comDeadline});
  steps.push({id:'discord',title:'Fiches Discord publiées',
    state:!courses?'wait':discordDone?'done':'todo',
    detail:!courses?'Après l’import des résultats':discordDone?'Marqué comme publié sur ce navigateur':'Télécharge les fiches puis coche une fois publiées'});
  return steps;
}
function renderAfterRacePanel(){
  if(!currentSlug||!eventContext)return '<h2>Après la course</h2><p class="note">Choisis d’abord un événement.</p>';
  loadAdminVideos(false);loadAfterRaceReplays(false);loadAfterRaceCommission(false);
  const list=afterRaceRounds();
  if(!list.length)return '<h2>Après la course</h2><p class="note">Aucune manche courue ou passée pour cet événement. Le calendrier se remplit dans « Gérer les manches ».</p>';
  let item=list.find(x=>x.key===afterRaceRoundKey);
  if(!item){item=list[list.length-1];afterRaceRoundKey=item.key;}
  const slug=currentSlug;
  const videosLoaded=adminVideosCache&&adminVideosCache.slug===slug;
  const steps=afterRaceSteps({item,slug,videos:videosLoaded?adminVideosFor(slug):[],replays:afterRaceReplays,commission:afterRaceCommission,discordDone:afterRaceDiscordDone(slug,item.date)});
  if(!videosLoaded){const v=steps.find(s=>s.id==='videos');if(v.state!=='wait'){v.state='loading';v.detail='Chargement…';}}
  const done=steps.filter(s=>s.state==='done'||s.state==='none').length;
  const icon={done:'✓',todo:'!',open:'⏱',wait:'…',loading:'…',unknown:'?',none:'–'};
  const color={done:'#3b6341',todo:'#9c3021',open:'#a77c25',wait:'#7a8380',loading:'#7a8380',unknown:'#7a8380',none:'#7a8380'};
  const races=item.round?item.round.sessions.map((s,i)=>({s,i})).filter(x=>x.s.type==='RACE'):[];
  const actions={
    results:`<button type="button" class="btn small ${item.imported?'secondary':''}" onclick="adminOpenTool('import')">${item.imported?'Réimporter':'Importer les résultats'}</button>`,
    videos:races.length?`<button type="button" class="btn small secondary" onclick="afterRaceOpenVideos()">Envoyer les vidéos</button>`:'',
    replays:races.length?`<a class="btn small secondary" href="/replays">Envoyer les replays</a>`:'',
    commission:steps.find(s=>s.id==='commission').state==='none'?'':`<a class="btn small secondary" href="/commission?event=${encodeURIComponent(slug)}">Ouvrir la Commission</a>`,
    discord:races.length?`<span style="display:inline-flex;gap:6px;flex-wrap:wrap;align-items:center">${races.map((x,n)=>`<button type="button" class="btn small secondary" onclick="afterRaceSessionCard(${item.index},${x.i})">📸 Course ${n+1}</button>`).join('')}<button type="button" class="btn small secondary" onclick="downloadRankingDiscordCard()">📸 Classement</button><label style="display:inline-flex;gap:6px;align-items:center;font-size:13px"><input type="checkbox" ${afterRaceDiscordDone(slug,item.date)?'checked':''} onchange="toggleAfterRaceDiscord('${esc(item.date)}',this.checked)"> Publié</label></span>`:''
  };
  const dateLabel=new Date(item.date+'T12:00:00Z').toLocaleDateString('fr-FR',{weekday:'long',day:'numeric',month:'long'});
  return `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap"><div><h2>Après la course</h2><p class="note" style="margin:0">Tout ce qu’il reste à faire pour une manche, au même endroit. L’état est lu sur le site ; seule la publication Discord se coche à la main.</p></div>`
    +`<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><label>Manche <select onchange="selectAfterRaceRound(this.value)">${list.map(x=>`<option value="${esc(x.key)}" ${x.key===item.key?'selected':''}>M${x.number} · ${esc(x.track||'Circuit')} · ${esc(x.date)}${x.imported?'':' (à importer)'}</option>`).join('')}</select></label><button type="button" class="btn secondary small" onclick="refreshAfterRace()">⟳ Actualiser</button></div></div>`
    +`<p style="margin:14px 0 8px"><b>Manche ${item.number}</b> · ${esc(item.track||'Circuit')} · ${esc(dateLabel)} — <b>${done} / ${steps.length}</b> étapes terminées</p>`
    +`<ol class="after-race-steps" style="list-style:none;margin:0;padding:0;display:grid;gap:8px">${steps.map(s=>`<li data-step="${s.id}" data-state="${s.state}" style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:10px 12px;border:1px solid rgba(19,45,53,.15);border-left:4px solid ${color[s.state]};background:#fff;border-radius:4px"><div style="display:flex;gap:10px;align-items:center"><span aria-hidden="true" style="display:inline-grid;place-items:center;width:26px;height:26px;border-radius:50%;background:${color[s.state]};color:#fff;font-weight:700">${icon[s.state]}</span><div><b>${esc(s.title)}</b><div class="muted" style="font-size:13px">${esc(s.detail)}</div></div></div><div>${actions[s.id]||''}</div></li>`).join('')}</ol>`;
}

// ---------- Qualifs étalées et tours valides obligatoires ----------
// data.qualifyingWindow {enabled,days,minLaps} : les qualifs tournent en boucle les
// jours précédant la course ; le site en fait une seule qualification par manche.
function qualifyingWindow(){
  const q=eventContext?.data?.qualifyingWindow;
  if(!q||typeof q!=='object'||!q.enabled)return null;
  const int=(v,def,max)=>{const n=Math.round(Number(v));return n>=1&&n<=max?n:def;};
  return {days:int(q.days,7,31),minLaps:int(q.minLaps,10,500)};
}
async function setQualifyingMode(enabled){
  if(!currentSlug)return;
  try{
    await saveEventHomePatch(currentSlug,data=>{data.qualifyingWindow={days:7,minLaps:10,...(data.qualifyingWindow||{}),enabled:!!enabled};},enabled?'✓ Les qualifs sont lues sur les jours avant la course.':'✓ Les essais libres sont lus.');
    practiceState.key='';
  }catch(e){adminNotice('Erreur : '+(e.message||e));}
  render();
}
// Range la qualification dans la manche (date de la course) sans décaler les
// sanctions déjà posées, repérées par « manche:session:pilote ».
function placeRoundQualifying(session){
  const slots=()=>{const m=new Map();rounds().forEach((r,ri)=>r.sessions.forEach((s,si)=>m.set(s,ri+':'+si)));return m;};
  const before=slots(),day=session.date.slice(0,10);
  const old=sessions.filter(s=>s&&s.type==='QUALIFY'&&String(s.date).slice(0,10)===day);
  const kept=sessions.filter(s=>!old.includes(s));
  sessions.length=0;sessions.push(...kept,session);
  sessions.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  const after=slots(),moved=new Map();
  for(const [s,slot] of before)moved.set(slot,after.get(old.includes(s)?session:s));
  const next={};
  for(const [k,v] of Object.entries(penMap||{})){
    const m=k.match(/^(\d+:\d+):(.*)$/s),slot=m&&moved.get(m[1]);
    next[slot?slot+':'+m[2]:k]=v;
  }
  penMap=next;circuitsCache=null;circuitsError='';
  return old.length>0;
}
function buildRoundQualifying(){
  const s=practiceState,r=s.result,item=practiceRounds().find(x=>x.key===s.key);
  if(!item||!r||r.type!=='QUALIFY'||!r.sessions)return null;
  const results=practiceRows(r,eventContext?.data?.ahEntrants).list.filter(d=>d.id&&d.total>0&&d.model!=='dodge_monaco_police')
    .sort((a,b)=>(a.best||Infinity)-(b.best||Infinity)||a.name.localeCompare(b.name,'fr'))
    .map(d=>({id:d.id,name:d.name,team:d.team||'',skin:d.skin||'',model:d.model||'',grid:null,laps:d.total,best:d.best||0,time:d.best||0,validLaps:d.valid,...(d.valid<s.min?{pitStart:true}:{})}));
  if(!results.length)return null;
  // Midi : la manche porte la date de la course quel que soit le fuseau.
  return {date:item.date+'T12:00:00Z',type:'QUALIFY',track:r.found?.track||item.trackId,trackConfig:r.found?.layout||'',results,laps:[],events:[],incidentEvents:[],raceStart:null,
    qualifyingWindow:{from:s.from,to:s.to,sessions:r.sessions,minLaps:s.min}};
}
async function saveRoundQualifying(){
  const session=buildRoundQualifying();if(!session)return;
  const round=rounds().find(x=>x.date===session.date.slice(0,10)),has=type=>!!round?.sessions.some(s=>s.type===type);
  const ask=[];
  if(practiceIncomplete(practiceState.result))ask.push('Le décompte est encore provisoire (sessions non lues).');
  if(has('QUALIFY'))ask.push('La qualification déjà enregistrée pour cette manche sera remplacée.');
  else if(has('RACE'))ask.push('Les courses de cette manche sont déjà importées : les sanctions seront recalées, mais vérifie les dossiers Commission déjà ouverts sur cette manche.');
  if(ask.length&&!confirm(ask.join('\n')+'\n\nEnregistrer la qualification ?'))return;
  const saved={sessions:[...sessions],penMap};
  placeRoundQualifying(session);
  try{
    saveState({remote:false});await saveRemote();
    adminNotice('✓ Qualification enregistrée dans la manche ('+session.results.length+' pilotes).');
  }catch(e){
    sessions.length=0;sessions.push(...saved.sessions);penMap=saved.penMap;saveState({remote:false});
    adminNotice('Qualification non enregistrée : '+(e.message||e));
  }
  render();
}
// Le serveur additionne les tours valides (sans coupe) de chaque pilote sur toutes
// les sessions du circuit : AssettoHosting en crée une toutes les 1 à 2 h.
let practiceState={slug:'',key:'',from:'',to:'',min:10,loading:false,result:null,error:'',run:0};
function practiceShiftDay(day,delta){const d=new Date(day+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+delta);return d.toISOString().slice(0,10);}
// Circuits du calendrier, puis manches importées absentes du calendrier.
function practiceRounds(){
  const out=[],seen=new Set();
  const add=(d,trackId,layoutId,label)=>{
    const key=[d,trackId,layoutId].join('|');
    if(!/^\d{4}-\d\d-\d\d$/.test(d)||!trackId||seen.has(key))return;
    seen.add(key);out.push({key,date:d,trackId,layoutId,label});
  };
  for(const [k,v] of Object.entries(customCalendar&&typeof customCalendar==='object'?customCalendar:{}))
    for(const t of calendarRoundTracks(v))add(String(k).slice(0,10),t.trackId,t.layoutId||'',t.trackName||track(t.trackId));
  for(const r of rounds())if(!out.some(x=>x.date===r.date)){
    const [id,...layout]=String(r.sessions[0]?.track||r.track||'').split('/');
    add(String(r.date||'').slice(0,10),id,layout.join('/'),r.track);
  }
  return out.sort((a,b)=>a.date.localeCompare(b.date));
}
function practiceSelect(key){
  const item=practiceRounds().find(x=>x.key===key);if(!item)return;
  const q=qualifyingWindow();
  practiceState={...practiceState,slug:currentSlug,key,from:practiceShiftDay(item.date,q?-q.days:-14),to:q?practiceShiftDay(item.date,-1):item.date,min:q?q.minLaps:practiceState.min,loading:false,result:null,error:'',run:practiceState.run+1};
}
function selectPracticeRound(key){practiceSelect(String(key||''));render();}
function setPracticeField(name,value){
  if(name==='min')practiceState.min=Math.min(500,Math.max(1,Math.round(Number(value))||10));
  else if(/^\d{4}-\d\d-\d\d$/.test(value)&&(name==='from'||name==='to')){practiceState[name]=value;practiceState.result=null;practiceState.loading=false;practiceState.run++;}
  render();
}
function practiceRerender(){if(adminAuth&&page==='admin'&&adminTab==='practice'){try{renderKeepingInput();}catch(_){}}}
async function loadPracticeLaps(){
  const item=practiceRounds().find(x=>x.key===practiceState.key);
  if(!item||practiceState.loading)return;
  const run=++practiceState.run,mine=()=>practiceState.run===run;
  practiceState.loading=true;practiceState.error='';practiceState.result=null;render();
  try{
    const params=new URLSearchParams({type:qualifyingWindow()?'QUALIFY':'PRACTICE',track:item.trackId,layout:item.layoutId,from:practiceState.from,to:practiceState.to});
    if(ahConfig?.server&&ahConfig?.uuid){params.set('server',ahConfig.server);params.set('uuid',ahConfig.uuid);}
    // Lecture par lots : le serveur rend la main toutes les 20 s environ.
    for(let lot=0;lot<100;lot++){
      const r=await apiGet('/api/ah-practice?'+params);
      const d=await r.json().catch(()=>({}));
      if(!mine())return;
      if(!r.ok)throw new Error(d.error||'HTTP '+r.status);
      const left=practiceState.result?practiceState.result.remaining:Infinity;
      practiceState.result=d;
      if(!d.remaining||d.remaining>=left)break;
      practiceRerender();
    }
  }catch(e){if(mine())practiceState.error=e.message||'indisponible';}
  finally{if(mine()){practiceState.loading=false;practiceRerender();}}
}
// Pilotes à afficher : sans liste d'engagés connue, tous ceux qui ont roulé.
function practiceRows(result,entrants){
  const key=v=>normalizePilotName(v),rows=GDSPEntrantRoles.drivers(result?.drivers).map(d=>({...d}));
  if(!rows.some(d=>d.entrant))for(const e of GDSPEntrantRoles.drivers(entrants)){
    if(!key(e.name))continue;
    const row=rows.find(d=>key(d.name)===key(e.name));
    if(row)row.entrant=true;else rows.push({name:e.name,valid:0,total:0,sessions:0,entrant:true});
  }
  const known=rows.some(d=>d.entrant);
  const list=rows.filter(d=>!known||d.entrant).sort((a,b)=>b.valid-a.valid||a.name.localeCompare(b.name,'fr'));
  return {known,list,extra:known?rows.filter(d=>!d.entrant):[]};
}
function practiceIncomplete(result){return !!(result&&(result.remaining||result.failed||result.warnings?.length));}
function practiceDiscordText(){
  const item=practiceRounds().find(x=>x.key===practiceState.key),{list}=practiceRows(practiceState.result,eventContext?.data?.ahEntrants),min=practiceState.min;
  const day=d=>d.split('-').reverse().slice(0,2).join('/'),line=d=>`${d.name.replace(/([\\*_~`|>])/g,'\\$1')} : ${d.valid}/${min}`;
  const ok=list.filter(d=>d.valid>=min),ko=list.filter(d=>d.valid<min);
  if(practiceState.result?.type==='QUALIFY'){
    const timed=list.filter(d=>d.best).sort((a,b)=>a.best-b.best),row=(d,i)=>`${i+1}. ${line(d).replace(/ : [^:]*$/,'')} · ${fmt(d.best)}`;
    const grid=timed.filter(d=>d.valid>=min),pit=[...timed.filter(d=>d.valid<min),...list.filter(d=>!d.best)];
    return [`**Qualifications · ${item?.label||''} · du ${day(practiceState.from)} au ${day(practiceState.to)}**`,
      ...(practiceIncomplete(practiceState.result)?['⚠️ Classement provisoire']:[]),
      ...(grid.length?['','🏁 **Grille de départ**',...grid.map(row)]:[]),
      ...(pit.length?['',`🚧 **Départ des stands** (moins de ${min} tours valides)`,...pit.map(d=>line(d)+(d.best?' · '+fmt(d.best):''))]:[])].join('\n');
  }
  return [`**Tours d’essais · ${item?.label||''} · du ${day(practiceState.from)} au ${day(practiceState.to)}**`,
    ...(practiceIncomplete(practiceState.result)?['⚠️ Décompte provisoire']:[]),
    ...(ok.length?['',`✅ **${min} tours validés**`,...ok.map(line)]:[]),
    ...(ko.length?['','🚧 **Départ des stands**',...ko.map(line)]:[])].join('\n');
}
async function copyPracticeDiscord(){
  try{await navigator.clipboard.writeText(practiceDiscordText());adminNotice('Liste copiée : colle-la dans Discord.');}
  catch(_){adminNotice('Copie impossible dans ce navigateur : sélectionne le texte sous le tableau.');}
}
function renderPracticePanel(){
  const title='<h2>Qualifs &amp; tours valides</h2>';
  if(!currentSlug||!eventContext)return title+'<p class="note">Choisis d’abord un événement.</p>';
  const list=practiceRounds();
  if(!list.length)return title+'<p class="note">Aucune manche au calendrier. Ajoute-la dans « Gérer les manches ».</p>';
  if(practiceState.slug!==currentSlug||!list.some(x=>x.key===practiceState.key)){
    const today=new Date().toISOString().slice(0,10);
    practiceSelect((list.find(x=>x.date>=today)||list[list.length-1]).key);
  }
  const mode=qualifyingWindow(),s=practiceState,r=s.result,day=d=>d.split('-').reverse().slice(0,2).join('/');
  let body='';
  if(s.error)body=`<p class="note" style="color:#9c3021">✗ ${esc(s.error)}</p>`;
  else if(s.loading)body=`<p class="note" role="status">Lecture des sessions AssettoHosting…${r?` encore ${r.remaining} à lire.`:' La première lecture peut prendre plusieurs minutes.'}</p>`;
  else if(r){
    const {known,list:rows,extra}=practiceRows(r,eventContext.data?.ahEntrants),quali=r.type==='QUALIFY',ok=rows.filter(d=>d.valid>=s.min).length;
    const notes=[...(r.warnings||[])];
    if(quali)rows.sort((a,b)=>(b.valid>=s.min)-(a.valid>=s.min)||(a.best||Infinity)-(b.best||Infinity)||a.name.localeCompare(b.name,'fr'));
    if(r.failed)notes.push(`${r.failed} session(s) illisible(s) : relance le calcul.`);
    if(r.remaining)notes.push(`${r.remaining} session(s) pas encore lue(s) : relance le calcul.`);
    if(!known&&rows.length)notes.push('Aucune liste d’engagés connue : seuls les pilotes qui ont roulé apparaissent.');
    body=`<p class="note"><b>${r.sessions}</b> session(s) ${r.type==='QUALIFY'?'de qualification':'d’essais'} additionnée(s) sur ce circuit${r.last?`, la dernière commencée le ${day(r.last.slice(0,10))} à ${esc(r.last.slice(11))}`:''}. La session en cours sur le serveur n’est comptée qu’une fois terminée.</p>`
      +notes.map(n=>`<p class="note" style="color:#8a5a14">⚠ ${esc(n)}</p>`).join('')+(r.infos||[]).map(n=>`<p class="note">${esc(n)}</p>`).join('')
      +(!r.sessions&&r.others?.length?`<p class="note">Circuits trouvés sur cette période : ${r.others.map(o=>`<code>${esc(o.name)}</code> (${o.count})`).join(', ')}. Circuit cherché : <code>${esc(s.key.split('|').slice(1).filter(Boolean).join('/'))}</code>.</p>`:'')
      +(rows.length&&(r.sessions||known)?`<p><b>${ok} / ${rows.length}</b> pilotes ont leurs ${s.min} tours valides.</p><div class="table-wrap"><table><thead><tr>${quali?'<th>Grille</th>':''}<th>Pilote</th>${quali?'<th>Meilleur tour</th>':''}<th>Tours valides</th><th>Tours bouclés</th><th>Sessions</th><th>Départ</th></tr></thead><tbody>${rows.map((d,i)=>`<tr data-practice="${d.valid>=s.min?'ok':'ko'}">${quali?`<td class="pos">${d.valid>=s.min?String(i+1).padStart(2,'0'):'—'}</td>`:''}<td><b>${esc(d.name)}</b></td>${quali?`<td>${d.best?fmt(d.best):'—'}</td>`:''}<td style="color:${d.valid>=s.min?'#3b6341':'#9c3021'}"><b>${d.valid} / ${s.min}</b></td><td>${d.total}</td><td>${d.sessions}</td><td>${d.valid>=s.min?'✓ Sur la grille':'<b style="color:#9c3021">Départ des stands</b>'}</td></tr>`).join('')}</tbody></table></div>
        ${extra.length?`<p class="note">Ont roulé sans être engagés : ${extra.map(d=>`${esc(d.name)} (${d.valid})`).join(', ')}.</p>`:''}
        ${quali&&buildRoundQualifying()?`<button type="button" class="btn" style="margin-top:10px" onclick="saveRoundQualifying()">Enregistrer la qualification dans la manche</button> `:''}<button type="button" class="btn${quali?' secondary':''}" style="margin-top:10px" onclick="copyPracticeDiscord()">Copier pour Discord</button><details style="margin-top:10px"><summary>Voir le texte</summary><pre style="white-space:pre-wrap">${esc(practiceDiscordText())}</pre></details>`:'');
  }
  return `${title}<p class="note">${mode?`Le site lit toutes les sessions Qualify AssettoHosting du circuit sur les ${mode.days} jours avant la course et garde le meilleur tour valide (sans coupe) de chaque pilote. Clique sur « Enregistrer » une fois les qualifs closes : la manche reçoit une seule qualification, qui donne le point de pole. Les sessions Qualify isolées ne sont plus importées pour cet événement.`:'Total des tours valides (sans coupe) de chaque pilote, sur toutes les sessions Practice AssettoHosting du circuit.'} Les pilotes sont reconnus par leur compte Steam.</p>
    <label style="display:flex;gap:8px;align-items:center;margin:10px 0"><input type="checkbox" data-nodirty ${mode?'checked':''} onchange="setQualifyingMode(this.checked)"> <span>Qualifs étalées sur les jours avant la course (réglage de tout l’événement)</span></label>
    <div style="display:flex;gap:12px;align-items:end;flex-wrap:wrap;margin:12px 0"><label>Manche<br><select data-nodirty onchange="selectPracticeRound(this.value)">${list.map(x=>`<option value="${esc(x.key)}" ${x.key===s.key?'selected':''}>${esc(x.date)} · ${esc(x.label)}</option>`).join('')}</select></label>
    <label>Du<br><input type="date" data-nodirty value="${esc(s.from)}" onchange="setPracticeField('from',this.value)"></label><label>Au (inclus)<br><input type="date" data-nodirty value="${esc(s.to)}" onchange="setPracticeField('to',this.value)"></label>
    <label>Tours exigés<br><input type="number" data-nodirty min="1" max="500" style="width:90px" value="${s.min}" onchange="setPracticeField('min',this.value)"></label>
    <button type="button" class="btn" ${s.loading?'disabled':''} onclick="loadPracticeLaps()">${s.loading?'Calcul en cours…':'Calculer'}</button></div>${body}`;
}

// ---------- Saisie préservée et modifications non enregistrées ----------
// Un chargement en arrière-plan (liste des vidéos, catalogue des mods…) redessine
// l'écran entier : sans précaution, un texte en cours de saisie disparaissait.
// On relève ce que l'utilisateur a modifié (valeur différente de la valeur
// d'origine du champ) et on le remet après le rendu, avec le focus et le défilement.
function adminFieldKey(el){
  return el.id?'#'+el.id:(el.name?'n:'+el.name:(el.getAttribute&&el.getAttribute('aria-label')?'a:'+el.getAttribute('aria-label'):(el.dataset&&el.dataset.participantId?'p:'+el.dataset.participantId:'')));
}
function adminFieldDirty(el,forLeave){
  if(!el||el.type==='file'||el.type==='button'||el.type==='submit')return false;
  // Champs de recherche et sélecteurs de navigation : conservés au rendu, mais pas « à enregistrer ».
  if(forLeave&&(el.type==='search'||(el.dataset&&el.dataset.nodirty!==undefined)))return false;
  if(el.type==='checkbox'||el.type==='radio')return el.checked!==el.defaultChecked;
  if(el.tagName==='SELECT')return [...el.options].some(o=>o.selected!==o.defaultSelected);
  return el.value!==el.defaultValue;
}
function adminFormFields(root){
  return root&&root.querySelectorAll?[...root.querySelectorAll('input,textarea,select')]:[];
}
function captureAdminForm(root){
  const saved=new Map();
  const seen=new Map();
  for(const el of adminFormFields(root)){
    const base=adminFieldKey(el);if(!base)continue;
    const n=seen.get(base)||0;seen.set(base,n+1);
    if(!adminFieldDirty(el))continue;
    saved.set(base+'|'+n,{value:el.value,checked:el.checked,defaultValue:el.defaultValue,defaultChecked:el.defaultChecked,select:el.tagName==='SELECT'});
  }
  const active=typeof document!=='undefined'?document.activeElement:null;
  let focus=null;
  if(active&&root&&root.contains&&root.contains(active)){
    const base=adminFieldKey(active);
    if(base){const same=adminFormFields(root).filter(el=>adminFieldKey(el)===base);focus={key:base+'|'+same.indexOf(active),start:active.selectionStart,end:active.selectionEnd};}
  }
  return {saved,focus,scrollY:typeof window!=='undefined'?window.scrollY:0};
}
function restoreAdminForm(root,state){
  if(!state||!root)return 0;
  const seen=new Map();let restored=0;
  for(const el of adminFormFields(root)){
    const base=adminFieldKey(el);if(!base)continue;
    const n=seen.get(base)||0;seen.set(base,n+1);
    const key=base+'|'+n,item=state.saved.get(key);
    // Valeur d'origine changée entre-temps (enregistrement, autre événement) : on ne remet rien.
    if(item&&(el.type==='checkbox'||el.type==='radio'?el.defaultChecked===item.defaultChecked:(item.select||el.defaultValue===item.defaultValue))){
      if(el.type==='checkbox'||el.type==='radio')el.checked=item.checked;else el.value=item.value;
      restored++;
    }
    if(state.focus&&state.focus.key===key&&el.focus){
      try{el.focus({preventScroll:true});if(state.focus.start!=null&&el.setSelectionRange)el.setSelectionRange(state.focus.start,state.focus.end);}catch(_){}
    }
  }
  if(typeof window!=='undefined'&&window.scrollTo&&state.scrollY)try{window.scrollTo(0,state.scrollY);}catch(_){}
  return restored;
}
// Rendu déclenché par un chargement en arrière-plan : la saisie en cours est conservée.
function renderKeepingInput(){
  const root=typeof document!=='undefined'&&document.getElementById?document.getElementById('app'):null;
  const state=captureAdminForm(root);
  render();
  restoreAdminForm(root,state);
}
// Éditeur d'événement : modifications pas encore enregistrées ?
function adminEditorDirty(){
  if(typeof document==='undefined'||!document.getElementById||page!=='admin'||adminTab!=='events')return false;
  return adminFormFields(document.getElementById('adm-ev-panel-editor')).some(el=>adminFieldDirty(el,true));
}
function confirmLeaveAdminEditor(){
  return !adminEditorDirty()||confirm('Des modifications de l’éditeur d’événement ne sont pas enregistrées. Les abandonner ?');
}
if(typeof window!=='undefined'&&window.addEventListener&&!window.__gdspAdminUnloadGuard){
  window.__gdspAdminUnloadGuard=true;
  window.addEventListener('beforeunload',e=>{if(adminEditorDirty()){e.preventDefault();e.returnValue='';}});
}
// Recherche dans une liste longue, sans redessiner l'écran.
function filterAdminRows(input,selector){
  const q=String(input.value||'').trim().toLowerCase();
  const root=input.closest?input.closest('#admin-tool')||document:document;
  let shown=0;
  root.querySelectorAll(selector).forEach(row=>{const hit=!q||row.textContent.toLowerCase().includes(q);row.hidden=!hit;if(hit)shown++;});
  const out=root.querySelector('[data-filter-count]');if(out)out.textContent=q?shown+' résultat'+(shown>1?'s':''):'';
}
function adminListFilter(selector,placeholder){
  return `<div style="display:flex;gap:10px;align-items:center;margin:8px 0 12px"><input type="search" data-nodirty class="admin-input" style="max-width:320px" placeholder="${esc(placeholder||'Rechercher un pilote ou une équipe…')}" aria-label="${esc(placeholder||'Rechercher')}" oninput="filterAdminRows(this,'${selector}')"><span class="muted" data-filter-count></span></div>`;
}

// ---------- Éditeur d'événement en onglets ----------
// Tous les champs restent dans la page (un seul « Enregistrer » lit Infos et Règlement
// ensemble) : changer d'onglet masque ou affiche des blocs, sans redessiner l'écran.
const EDITOR_TABS=[
  {id:'infos',label:'Infos',hint:'Type, présentation, liens, affiche'},
  {id:'plateau',label:'Plateau',hint:'Circuit, mods, participants, voitures admises'},
  {id:'regles',label:'Règlement',hint:'Format sportif et barème'},
  {id:'visuels',label:'Vignettes',hint:'Fiches Discord, grille Pilotes, galerie'},
  {id:'videos',label:'Vidéos',hint:'MP4 des courses'}
];
let editorTab='infos';
function edTabAttr(tabs){return String(tabs).split(' ').includes(editorTab)?'':' hidden';}
function editorTabsBar(){
  return `<div class="adm-subtabs adm-edtabs" role="tablist" aria-label="Parties de l’éditeur">${EDITOR_TABS.map(t=>`<button type="button" role="tab" data-edtab-btn="${t.id}" aria-selected="${t.id===editorTab}" title="${esc(t.hint)}" onclick="openEditorTab('${t.id}')">${esc(t.label)}</button>`).join('')}</div>`;
}
function openEditorTab(tab){
  if(!EDITOR_TABS.some(t=>t.id===tab))tab='infos';
  editorTab=tab;
  const root=typeof document!=='undefined'&&document.getElementById?document.getElementById('adm-ev-panel-editor'):null;
  if(!root||!root.querySelectorAll){render();return;}
  root.querySelectorAll('[data-edtab]').forEach(el=>{el.hidden=!String(el.dataset.edtab).split(' ').includes(tab);});
  root.querySelectorAll('[data-edtab-btn]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.edtabBtn===tab)));
}

// ---------- Messages et questions dans la page (au lieu des fenêtres du navigateur) ----------
// Les messages s'affichent en bas de l'écran et disparaissent seuls ; les questions
// s'ouvrent dans un panneau de la page avec de vrais champs. Sans page réelle (tests,
// très vieux navigateur), on retombe sur alert/prompt/confirm.
function adminHasDom(){
  return typeof document!=='undefined'&&!!document.body&&typeof document.createElement==='function';
}
function adminNoticeKind(text){
  return /^\s*(❌|⚠)|erreur|impossible|échec|échoué|invalide|refus|introuvable|interrompu/i.test(text)?'error':(/^\s*✅|enregistré|terminé|créé|ajouté|supprimé|publié/i.test(text)?'ok':'info');
}
function adminNotice(message,kind){
  const text=String(message==null?'':message);
  if(!adminHasDom()){alert(text);return;}
  let box=document.getElementById('adm-toasts');
  if(!box){box=document.createElement('div');box.id='adm-toasts';box.className='adm-toasts';box.setAttribute('role','status');box.setAttribute('aria-live','polite');document.body.appendChild(box);}
  const k=kind||adminNoticeKind(text);
  const toast=document.createElement('div');
  toast.className='adm-toast adm-toast-'+k;
  const body=document.createElement('div');body.className='adm-toast-text';body.textContent=text;
  const close=document.createElement('button');close.type='button';close.className='adm-toast-close';close.setAttribute('aria-label','Fermer');close.textContent='✕';
  close.addEventListener('click',()=>toast.remove());
  toast.append(body,close);box.appendChild(toast);
  while(box.children.length>4)box.firstChild.remove();
  const ms=k==='error'?15000:Math.min(12000,4500+text.length*40);
  setTimeout(()=>toast.remove(),ms);
}
// Formulaire dans la page. fields : [{key,label,type:'text'|'number'|'textarea'|'select'|'checkbox'|'choice',
// value (ou fonction des valeurs déjà saisies),options:[{value,label}],hint,required,when(valeurs)}].
// Renvoie les valeurs, ou null si l'utilisateur annule.
function adminForm({title='',intro='',fields=[],submit='Valider',cancel='Annuler',danger=false}={}){
  const vals={};
  const initial=f=>typeof f.value==='function'?f.value(vals):f.value;
  if(!adminHasDom()){
    for(const f of fields){
      if(f.when&&!f.when(vals)){vals[f.key]=f.type==='checkbox'?false:'';continue;}
      const label=[title&&f===fields[0]?title:'',f.label,f.hint&&f.type!=='checkbox'?f.hint:''].filter(Boolean).join('\n');
      if(f.type==='checkbox'){vals[f.key]=!!confirm(label);continue;}
      if(f.type==='choice'){const ans=prompt(label+'\n'+(f.options||[]).map(o=>o.value+'='+o.label).join('\n'),initial(f)??'');if(ans===null)return Promise.resolve(null);vals[f.key]=String(ans).trim();continue;}
      const ans=prompt(label,initial(f)??'');
      if(ans===null&&f.nullOk){vals[f.key]='';continue;}
      if(ans===null||(f.required&&!String(ans).trim()))return Promise.resolve(null);
      vals[f.key]=ans;
    }
    return Promise.resolve(vals);
  }
  return new Promise(resolve=>{
    const prevFocus=document.activeElement;
    const back=document.createElement('div');back.className='adm-dialog-backdrop';
    const dlg=document.createElement('form');dlg.className='adm-dialog';dlg.setAttribute('role','dialog');dlg.setAttribute('aria-modal','true');
    if(title){const h=document.createElement('h3');h.textContent=title;dlg.appendChild(h);dlg.setAttribute('aria-label',title);}
    if(intro){const p=document.createElement('p');p.className='adm-dialog-intro';p.textContent=intro;dlg.appendChild(p);}
    const inputs=new Map(),rows=new Map(),touched=new Set();
    const read=()=>{for(const f of fields){const el=inputs.get(f.key);if(!el)continue;vals[f.key]=f.type==='checkbox'?el.checked:(f.type==='choice'?el.dataset.value||'':el.value);}return vals;};
    const sync=()=>{read();for(const f of fields){const row=rows.get(f.key);if(f.when)row.hidden=!f.when(vals);if(typeof f.value==='function'&&!touched.has(f.key)){const el=inputs.get(f.key);const v=f.value(vals);if(el&&el.value!==v)el.value=v??'';}}};
    for(const f of fields){
      const row=document.createElement('label');row.className='adm-dialog-field'+(f.type==='checkbox'?' adm-dialog-check':'');
      const span=document.createElement('span');span.textContent=f.label||'';
      let el;
      if(f.type==='textarea'){el=document.createElement('textarea');el.rows=f.rows||4;}
      else if(f.type==='select'){el=document.createElement('select');for(const o of f.options||[]){const opt=document.createElement('option');opt.value=o.value;opt.textContent=o.label;el.appendChild(opt);}}
      else if(f.type==='choice'){
        el=document.createElement('div');el.className='adm-dialog-choices';el.setAttribute('role','radiogroup');
        for(const o of f.options||[]){const b=document.createElement('button');b.type='button';b.className='btn secondary small';b.textContent=o.label;b.dataset.choice=o.value;
          b.addEventListener('click',()=>{el.dataset.value=o.value;el.querySelectorAll('button').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));sync();});el.appendChild(b);}
      }
      else{el=document.createElement('input');el.type=['number','checkbox','date','time'].includes(f.type)?f.type:'text';if(f.step)el.step=f.step;}
      if(f.placeholder&&'placeholder' in el)el.placeholder=f.placeholder;
      const v=initial(f);
      if(f.type==='checkbox')el.checked=!!v;
      else if(f.type==='choice'){if(v!=null&&v!==''){el.dataset.value=String(v);el.querySelectorAll('button').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.choice===String(v))));}}
      else el.value=v??'';
      el.addEventListener('input',()=>{touched.add(f.key);sync();});el.addEventListener('change',()=>{touched.add(f.key);sync();});
      if(f.type==='checkbox')row.append(el,span);else row.append(span,el);
      if(f.hint){const s=document.createElement('small');s.textContent=f.hint;row.appendChild(s);}
      inputs.set(f.key,el);rows.set(f.key,row);dlg.appendChild(row);
    }
    const err=document.createElement('p');err.className='adm-dialog-error';err.setAttribute('role','alert');dlg.appendChild(err);
    const bar=document.createElement('div');bar.className='adm-dialog-actions';
    const ok=document.createElement('button');ok.type='submit';ok.className='btn small'+(danger?' adm-dialog-danger':'');ok.textContent=submit;
    const no=document.createElement('button');no.type='button';no.className='btn secondary small';no.textContent=cancel;
    bar.append(no,ok);dlg.appendChild(bar);back.appendChild(dlg);document.body.appendChild(back);
    const done=result=>{back.remove();document.removeEventListener('keydown',onKey,true);try{prevFocus&&prevFocus.focus&&prevFocus.focus();}catch(_){}resolve(result);};
    const onKey=e=>{if(e.key==='Escape'){e.preventDefault();done(null);}};
    document.addEventListener('keydown',onKey,true);
    no.addEventListener('click',()=>done(null));
    back.addEventListener('mousedown',e=>{if(e.target===back)done(null);});
    dlg.addEventListener('submit',e=>{
      e.preventDefault();read();
      const missing=fields.find(f=>f.required&&!(f.when&&!f.when(vals))&&!String(vals[f.key]??'').trim());
      if(missing){err.textContent='« '+missing.label+' » est obligatoire.';(inputs.get(missing.key).focus||(()=>{})).call(inputs.get(missing.key));return;}
      const out={};for(const f of fields)out[f.key]=f.when&&!f.when(vals)?(f.type==='checkbox'?false:''):vals[f.key];
      done(out);
    });
    sync();
    const first=[...inputs.values()].find(el=>el.tagName!=='DIV');
    setTimeout(()=>{try{(first||ok).focus();if(first&&first.select&&first.tagName==='INPUT'&&first.type==='text')first.select();}catch(_){}},0);
  });
}
// Une seule question : renvoie le texte saisi ou null (comme prompt).
async function adminAsk(message,defaultValue='',opts={}){
  const res=await adminForm({title:opts.title||'',fields:[{key:'v',label:message,type:opts.type||(String(message).length>140||opts.multiline?'textarea':'text'),value:defaultValue,options:opts.options,required:opts.required,hint:opts.hint}],submit:opts.submit||'Valider'});
  return res?res.v:null;
}
