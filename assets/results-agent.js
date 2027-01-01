// ---------- Agent résultats (Administration → Agent résultats) ----------
// Le serveur repère les nouvelles sessions AssettoHosting ; cet écran prépare le
// brouillon avec les MÊMES fonctions que l'import habituel et le classement public
// (importSessionJson, calculate). Rien n'est enregistré avant « Publier ».
let resultsAgentState=null,resultsAgentLoading=false,resultsAgentBusy=false,resultsAgentDraft=null,resultsAgentMessage='';
function resultsAgentRerender(){if(adminAuth&&page==='admin'){try{renderKeepingInput();}catch(_){}}}
function resultsAgentAccept(d){
  const list=x=>Array.isArray(x)?x:[];
  resultsAgentState={lastCheck:d.lastCheck||null,targets:Number(d.targets)||0,errors:list(d.errors),pending:list(d.pending),ignored:list(d.ignored),published:list(d.published)};
}
async function resultsAgentCall(path,body){
  const r=body===undefined?await apiGet('/api/admin/results-agent'+path):await apiPost('/api/admin/results-agent'+path,body);
  const d=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(d.error||'HTTP '+r.status);
  resultsAgentAccept(d);
}
function loadResultsAgent(){
  if(resultsAgentState||resultsAgentLoading||!backendMulti)return;
  resultsAgentLoading=true;
  resultsAgentCall('').catch(e=>{resultsAgentAccept({});resultsAgentState.failed=e.message;})
    .finally(()=>{resultsAgentLoading=false;resultsAgentRerender();});
}
async function resultsAgentRun(label,task){
  if(resultsAgentBusy)return;
  resultsAgentBusy=true;resultsAgentMessage=label;resultsAgentRerender();
  try{resultsAgentMessage=await task()||'';}
  catch(e){resultsAgentMessage='✗ '+e.message;}
  finally{resultsAgentBusy=false;resultsAgentRerender();}
}
function resultsAgentCheck(){
  return resultsAgentRun('Vérification des serveurs en cours…',async()=>{await resultsAgentCall('/check',{});return resultsAgentState.pending.length?'':'✓ Aucune nouvelle session.';});
}
function resultsAgentIgnore(slug,key,ignored){
  return resultsAgentRun('Enregistrement…',async()=>{await resultsAgentCall('/ignore',{slug,key,ignored});resultsAgentDraft=null;});
}
function resultsAgentStandings(){
  return calculate().map(d=>({id:d.id,name:d.name,total:d.total})).sort((a,b)=>b.total-a.total||a.name.localeCompare(b.name));
}
// Les pénalités sont rangées par numéro de manche et de session : on relève à quelle
// session chacune s'applique, pour détecter tout décalage avant d'enregistrer.
function resultsAgentPenaltyTargets(){
  const rs=rounds(),out={};
  for(const k of Object.keys(penMap||{})){
    const m=/^(\d+):(\d+):/.exec(k);if(!m)continue;
    const s=rs[+m[1]]?.sessions[+m[2]];
    out[k]=s?sessionSlotKey(s.date,s.type):'';
  }
  return out;
}
function resultsAgentShifted(before){
  const after=resultsAgentPenaltyTargets();
  return Object.keys(before).filter(k=>before[k]!==after[k]).length;
}
function resultsAgentAnomalies(s,known,entrantNames,hasReference){
  const out=[],rows=s.results||[],norm=x=>String(x||'').trim().toLowerCase();
  const label=s.type==='QUALIFY'?'Qualif':'Course';
  const unknown=[],renamed=[];
  for(const r of rows){
    if(known.ids.has(r.id))continue;
    if(known.names.has(norm(r.name)))renamed.push(r.name);
    else if(hasReference&&!entrantNames.has(norm(r.name)))unknown.push(r.name);
  }
  if(unknown.length)out.push(`Pilote inconnu de cet événement : ${unknown.join(', ')}`);
  if(renamed.length)out.push(`Même nom qu’un pilote connu mais autre compte Steam : ${renamed.join(', ')}`);
  const count=(list)=>[...list.reduce((m,x)=>m.set(x,(m.get(x)||0)+1),new Map())].filter(([,n])=>n>1).map(([x])=>x);
  const dup=count(rows.map(r=>r.id)).map(id=>rows.find(r=>r.id===id).name);
  if(dup.length)out.push(`Pilote présent deux fois : ${dup.join(', ')}`);
  const names=list=>list.map(r=>r.name).join(', ');
  const dq=rows.filter(r=>r.disqualified);
  if(dq.length)out.push(`Disqualifié par le serveur : ${names(dq)}`);
  if(s.type==='RACE'){
    const absent=rows.filter(r=>!r.disqualified&&!(r.laps>0)),dnf=rows.filter(r=>!r.disqualified&&r.laps>0&&r.comDNF);
    if(absent.length)out.push(`Aucun tour bouclé : ${names(absent)}`);
    if(dnf.length)out.push(`Abandon ou distance insuffisante : ${names(dnf)}`);
    const classed=rows.length-dq.length-absent.length-dnf.length;
    if(classed<3||classed<rows.length/2)out.push(`Course peut-être incomplète : ${classed} classé(s) sur ${rows.length}`);
  }
  return out.map(x=>label+' · '+x);
}
function resultsAgentSummary(s,raceNumber,standings){
  const ok=(s.results||[]).filter(r=>!r.disqualified&&!r._dq&&!r.comDNF&&!r.comDNS&&r.laps>0);
  if(!ok.length)return '';
  const lines=[`${track(s.track)} — course ${raceNumber}`];
  lines.push(`${ok[0].name} s’impose`+(ok[1]?` devant ${ok[1].name}`:'')+(ok[2]?` et ${ok[2].name}`:'')+` (${ok.length} classé${ok.length>1?'s':''}, ${ok[0].laps} tours).`);
  const fast=ok.filter(r=>r.best>0&&r.best<99999999).sort((a,b)=>a.best-b.best)[0];
  if(fast)lines.push(`Meilleur tour : ${fast.name} en ${fmt(fast.best)}.`);
  // Course 2 : la grille peut être inversée, les places gagnées n'y veulent rien dire.
  if(raceNumber===1){
    const up=ok.map((r,i)=>({name:r.name,gain:r.grid>0?r.grid-(i+1):0,from:r.grid,to:i+1})).sort((a,b)=>b.gain-a.gain)[0];
    if(up&&up.gain>=3)lines.push(`Plus belle remontée : ${up.name}, de P${up.from} à P${up.to}.`);
  }
  if(standings&&standings.length>1&&standings[0].total>0)lines.push(`Au classement : ${standings.slice(0,3).map((d,i)=>`${i+1}. ${d.name} (${d.total} pts)`).join(', ')}.`);
  return lines.join('\n');
}
// Ajoute les sessions du brouillon aux données chargées ; renvoie ce qui a changé.
function resultsAgentApply(files){
  const penBefore=resultsAgentPenaltyTargets(),keys=[];
  for(const f of files){
    if(findExistingSessionIndex(f.date,f.type,f.track)>=0)throw new Error('Une session a été importée entre-temps. Relance la vérification.');
    if(!importSessionJson(f.text,f.key,{silent:true}))throw new Error('Session illisible : '+f.key.replace('T',' à ').replace('|',' · '));
    keys.push(f.key);
  }
  return {keys,shifted:resultsAgentShifted(penBefore)};
}
function resultsAgentPrepare(slug){
  return resultsAgentRun('Préparation du brouillon…',async()=>{
    const items=resultsAgentState.pending.filter(x=>x.slug===slug);
    if(!items.length)return '';
    resultsAgentDraft=null;
    if(!await loadEvent(slug))throw new Error('Impossible de charger cet événement.');
    const files=[];
    for(const it of items){
      const r=await apiGet('/api/ah-championship-session-json?'+new URLSearchParams({server:it.server,uuid:it.uuid,eventId:it.eventId,rawType:it.rawType}));
      if(!r.ok)throw new Error('AssettoHosting ne répond pas (HTTP '+r.status+').');
      files.push({key:it.key,date:it.date,type:it.type,track:it.track,text:await r.text()});
    }
    const norm=x=>String(x||'').trim().toLowerCase(),saved=sessions.slice();
    const pilots=allDrivers(),known={ids:new Set(pilots.map(d=>d.id)),names:new Set(pilots.map(d=>norm(d.name)))};
    const entrants=(eventContext?.data?.ahEntrants||[]).map(x=>norm(x&&x.name)).filter(Boolean);
    const before=resultsAgentStandings();
    try{
      const {keys,shifted}=resultsAgentApply(files);
      const after=resultsAgentStandings(),anomalies=[],summaries=[];
      const hasReference=pilots.length>0||entrants.length>0;
      for(const r of rounds()){
        const races=r.sessions.filter(s=>s.type==='RACE');
        for(const s of r.sessions.filter(s=>keys.includes(sessionSlotKey(s.date,s.type)))){
          anomalies.push(...resultsAgentAnomalies(s,known,new Set(entrants),hasReference));
          if(s.type==='RACE')summaries.push({s,n:races.indexOf(s)+1});
        }
        if(races.some(s=>keys.includes(sessionSlotKey(s.date,s.type)))&&!qualifyingWindow()&&!r.sessions.some(s=>s.type==='QUALIFY'))anomalies.push('Aucune qualification pour cette manche : pas de point de pole');
      }
      resultsAgentDraft={slug,files,keys,shifted,anomalies,before,after,sessions:items,
        summary:summaries.map((x,i)=>resultsAgentSummary(x.s,x.n,i===summaries.length-1?after:null)).filter(Boolean).join('\n\n')};
    }finally{sessions.length=0;sessions.push(...saved);circuitsCache=null;}
    return '';
  });
}
function resultsAgentPublish(){
  const draft=resultsAgentDraft;
  if(!draft||draft.shifted)return;
  if(!confirm(`Publier ${draft.keys.length} session(s) sur le site ? Le classement public sera mis à jour.`))return;
  return resultsAgentRun('Publication en cours…',async()=>{
    // Toujours repartir des données du serveur, au cas où un autre admin a travaillé entre-temps.
    if(!await loadEvent(draft.slug))throw new Error('Impossible de recharger l’événement. Rien n’a été publié.');
    try{
      const {keys,shifted}=resultsAgentApply(draft.files);
      if(shifted)throw new Error('Des pénalités seraient décalées. Rien n’a été publié.');
      saveState({remote:false});
      await saveRemote();
      resultsAgentDraft=null;
      await resultsAgentCall('/published',{slug:draft.slug,keys}).catch(()=>{});
      return `✓ ${keys.length} session(s) publiée(s).`;
    }catch(e){await loadEvent(draft.slug);saveState({remote:false});throw e;}
  });
}
function resultsAgentUndo(index){
  const p=resultsAgentState&&resultsAgentState.published[index];
  if(!p||!confirm('Retirer du site les sessions de cette publication ? Elles reviendront dans la liste à valider.'))return;
  return resultsAgentRun('Annulation en cours…',async()=>{
    if(!await loadEvent(p.slug))throw new Error('Impossible de charger l’événement. Rien n’a été modifié.');
    try{
      const penBefore=resultsAgentPenaltyTargets();
      const keep=sessions.filter(s=>!p.keys.includes(sessionSlotKey(s.date,s.type))),removed=sessions.length-keep.length;
      if(removed){
        sessions.length=0;sessions.push(...keep);
        if(resultsAgentShifted(penBefore))throw new Error('Des pénalités dépendent de ces sessions. Retire-les d’abord dans « Pénalités & points ».');
        saveState({remote:false});
        await saveRemote();
      }
      await resultsAgentCall('/undone',{slug:p.slug,at:p.at});
      await resultsAgentCall('/check',{});
      return removed?`✓ ${removed} session(s) retirée(s).`:'Ces sessions n’étaient déjà plus sur le site.';
    }catch(e){await loadEvent(p.slug);saveState({remote:false});throw e;}
  });
}
async function resultsAgentCopy(){
  try{await navigator.clipboard.writeText(document.getElementById('results-agent-summary').value);adminNotice('Résumé copié.');}
  catch(_){document.getElementById('results-agent-summary')?.select?.();}
}
function resultsAgentWhen(iso){return iso?new Date(iso).toLocaleString('fr-FR',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):'jamais';}
function resultsAgentDraftHtml(d){
  const rankBefore=new Map(d.before.map((x,i)=>[x.id,i+1])),ptsBefore=new Map(d.before.map(x=>[x.id,x.total]));
  const rows=d.after.map((x,i)=>{
    const old=rankBefore.get(x.id),move=old?old-(i+1):null,gain=x.total-(ptsBefore.get(x.id)||0);
    return `<tr><td>${i+1}</td><td><b>${esc(x.name)}</b></td><td>${move===null?'nouveau':move>0?'▲ '+move:move<0?'▼ '+(-move):'='}</td><td>${ptsBefore.get(x.id)||0}</td><td>${gain>0?'+'+gain:gain}</td><td><b>${x.total}</b></td></tr>`;
  });
  return `<div class="panel" style="margin:12px 0"><h3>Brouillon · rien n’est encore publié</h3>`
    +(d.shifted?`<p class="note" role="alert" style="color:#9c3021"><b>Publication bloquée :</b> ajouter ces sessions décalerait ${d.shifted} pénalité(s) déjà saisie(s). Note-les, retire-les dans « Pénalités &amp; points », publie, puis ressaisis-les.</p>`:'')
    +`<h4>Points à vérifier</h4>${d.anomalies.length?`<ul class="note">${d.anomalies.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`:'<p class="note">✓ Aucune anomalie repérée.</p>'}`
    +`<h4>Classement après publication</h4>${table(['Pos.','Pilote','Places','Avant','Gain','Total'],rows)}`
    +(d.summary?`<h4>Résumé</h4><textarea id="results-agent-summary" rows="8" style="width:100%;box-sizing:border-box" aria-label="Résumé de la course">${esc(d.summary)}</textarea><button type="button" class="btn secondary small" onclick="resultsAgentCopy()">Copier le résumé</button><p class="note">À copier où tu veux : le résumé n’est pas publié sur le site.</p>`:'')
    +`<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px"><button type="button" class="btn" onclick="resultsAgentPublish()" ${d.shifted||resultsAgentBusy?'disabled':''}>Publier</button><button type="button" class="btn secondary" onclick="resultsAgentDraft=null;render()">Fermer sans publier</button></div></div>`;
}
function resultsAgentBanner(){
  loadResultsAgent();
  const n=resultsAgentState?resultsAgentState.pending.length:0;
  if(!n||adminTab==='resultsagent')return '';
  return `<p class="note" role="status" style="border-left:4px solid #d8a347;padding:8px 12px"><b>Agent résultats :</b> ${n} session(s) à valider. <button type="button" class="btn small" onclick="adminOpenTool('resultsagent')">Voir</button></p>`;
}
function renderResultsAgentPanel(){
  loadResultsAgent();
  const s=resultsAgentState,intro='<h2>Agent résultats</h2><p class="note">Il surveille les championnats AssettoHosting liés à tes événements et prépare les nouvelles sessions. Rien n’est publié sans ta validation.</p>';
  if(!s)return intro+'<p class="note">Chargement…</p>';
  const off=resultsAgentBusy?'disabled':'',q=x=>esc(String(x).replace(/['\\]/g,''));
  const groups=new Map();for(const x of s.pending){if(!groups.has(x.slug))groups.set(x.slug,[]);groups.get(x.slug).push(x);}
  const line=(x,ignored)=>`<li>${x.type==='QUALIFY'?'Qualif':'Course'} · ${esc(track(x.track))} · ${esc(resultsAgentWhen(x.date))} · ${Number(x.drivers)||0} pilotes <button type="button" class="btn secondary small" ${off} onclick="resultsAgentIgnore('${q(x.slug)}','${q(x.key)}',${!ignored})">${ignored?'Rétablir':'Ignorer'}</button></li>`;
  return intro
    +`<p class="note">Dernière vérification : <b>${esc(resultsAgentWhen(s.lastCheck))}</b> · ${s.targets} événement(s) suivi(s).</p><button type="button" class="btn secondary" ${off} onclick="resultsAgentCheck()">Vérifier maintenant</button>`
    +(resultsAgentMessage?`<p class="note" role="status"><b>${esc(resultsAgentMessage)}</b></p>`:'')
    +(s.failed?`<p class="note" role="alert" style="color:#9c3021">✗ ${esc(s.failed)}</p>`:'')
    +s.errors.map(e=>`<p class="note" style="color:#9c3021">✗ ${esc(e.name)} : ${esc(e.error)}</p>`).join('')
    +(s.lastCheck&&!s.targets?'<p class="note">Aucun événement lié : relie-le dans « Importer les résultats → Liaison AssettoHosting ».</p>':'')
    +([...groups].map(([slug,items])=>`<div class="admin-round"><b>${esc(items[0].name)}</b><ul class="note">${items.map(x=>line(x,false)).join('')}</ul><button type="button" class="btn small" ${off} onclick="resultsAgentPrepare('${q(slug)}')">Préparer le brouillon</button>${resultsAgentDraft&&resultsAgentDraft.slug===slug?resultsAgentDraftHtml(resultsAgentDraft):''}</div>`).join('')||'<p class="note">Aucune session à valider.</p>')
    +(s.ignored.length?`<details><summary>Sessions ignorées (${s.ignored.length})</summary><ul class="note">${s.ignored.map(x=>line(x,true)).join('')}</ul></details>`:'')
    +(s.published.length?`<details><summary>Publications récentes</summary><ul class="note">${s.published.slice(0,10).map((p,i)=>`<li>${esc(p.name)} · ${p.keys.length} session(s) · ${esc(resultsAgentWhen(p.at))} <button type="button" class="btn secondary small" ${off} onclick="resultsAgentUndo(${i})">Annuler</button></li>`).join('')}</ul></details>`:'');
}
