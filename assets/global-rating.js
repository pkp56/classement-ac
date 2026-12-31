/* GDSP Global v2 — calcul pur partagé par le navigateur et les tests. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.GDSPGlobalRating=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const AXES=['regularite','proprete','vitesse','resultats'];
  const SEVERITIES=Object.freeze({warning:5,minor:10,major:20,severe:35,dq:50});
  // Détection automatique GDSP (Global, en secours de la Commission) : chaque choc
  // arrière retire autant qu'une faute légère, importante ou grave de la Commission,
  // selon le temps perdu par la victime. Côte à côte et touchettes < 1,5 s : 0.
  // Les cuts restent affichés mais ne retirent rien : ils ne sont relevés que dans
  // quelques courses. La rentrée dangereuse de la voiture heurtée n'est pas
  // détectable ici : seule la Commission tranche.
  function collisionPenalty(lossSec){
    return !(lossSec>=1.5)?0:lossSec<5?SEVERITIES.minor:lossSec<15?SEVERITIES.major:SEVERITIES.severe;
  }
  function autoConduct(detail){
    const cuts=Math.max(0,Number(detail&&detail.cuts)||0);
    const lossSec=Math.max(0,Number(detail&&detail.lossSec)||0);
    const incidents=Array.isArray(detail&&detail.incidents)?detail.incidents:[];
    const deduction=incidents.reduce((sum,x)=>sum+collisionPenalty(Number(x&&x.lossSec)),0);
    return {score:Math.max(0,100-deduction),auto:true,cuts,lossSec,incidents:incidents.length,deduction};
  }
  function conduct(adjustment,auto){
    const a=adjustment||{},review=a.conduct;
    if(review&&review.version===1&&review.reviewed===true&&Array.isArray(review.incidents)){
      let deduction=0,returned=0;
      for(const incident of review.incidents){
        if(!incident||!Object.hasOwn(SEVERITIES,incident.severity))return {score:null,reviewed:false,pending:true,returned:0};
        let points=SEVERITIES[incident.severity];
        if(incident.returned===true){
          returned++;
          if(incident.severity!=='severe'&&incident.severity!=='dq'&&incident.intentional!==true)points/=2;
        }
        deduction+=points;
      }
      return {score:Math.max(0,100-deduction),reviewed:true,pending:false,returned,reason:String(review.reason||'')};
    }
    // DNF/DNS, pénalités techniques et corrections de points ne prouvent pas
    // une faute de conduite. Une décision non qualifiée n'est jamais convertie —
    // même pas via la détection automatique.
    const pending=!!(a.warning||a.dq||Number(a.timeAdd)!==0&&Number.isFinite(Number(a.timeAdd)));
    if(pending)return {score:null,reviewed:false,pending:true,returned:0};
    if(auto&&Number.isFinite(auto.score))return {score:auto.score,reviewed:false,pending:false,returned:0,auto:true,cuts:auto.cuts||0,lossSec:auto.lossSec||0,incidents:auto.incidents||0};
    return {score:100,reviewed:false,pending:false,returned:0};
  }
  function reviewSignature(value){
    if(Array.isArray(value))return '['+value.map(reviewSignature).join(',')+']';
    if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+reviewSignature(value[k])).join(',')+'}';
    return JSON.stringify(value);
  }
  function percentile(entries,key){
    const valid=entries.filter(e=>Number.isFinite(e[key]));
    return entries.map(e=>{
      if(valid.length<2||!Number.isFinite(e[key]))return null;
      const better=valid.filter(x=>x[key]<e[key]).length;
      const equal=valid.filter(x=>x[key]===e[key]).length;
      return 100*(1-(better+(equal-1)/2)/(valid.length-1));
    });
  }
  function average(values,fallback=50){
    const valid=values.filter(Number.isFinite);
    return valid.length?valid.reduce((a,b)=>a+b,0)/valid.length:fallback;
  }
  function weightedAverage(entries,fallback=50){
    let sum=0,totalWeight=0;
    for(const e of entries){
      if(!e||!Number.isFinite(e.value))continue;
      const w=e.weight==null?1:Number(e.weight);
      if(!Number.isFinite(w)||w<=0)continue;
      sum+=e.value*w;
      totalWeight+=w;
    }
    return totalWeight>0?sum/totalWeight:fallback;
  }
  function aggregate(records,{minRaces=5,hidden={}}={}){
    const byPilot=new Map();
    for(const r of records){
      if(!r.id||!Number.isFinite(r.ts)||r.dns||r.started===false)continue;
      const w=r.weight==null?1:Number(r.weight);
      if(!Number.isFinite(w)||w<=0)continue;
      if(!byPilot.has(r.id))byPilot.set(r.id,new Map());
      // Un identifiant stable évite de compter deux fois une session importée.
      byPilot.get(r.id).set(r.key,r);
    }
    const output=[];
    for(const [id,unique] of byPilot){
      const all=[...unique.values()].sort((a,b)=>b.ts-a.ts||String(a.key).localeCompare(String(b.key)));
      if(all.length<minRaces||hidden[id])continue;
      const window=all.slice(0,40);
      const rawScore=r=>average(AXES.map(k=>Number.isFinite(r.axes[k])?r.axes[k]:50));
      // Trois moins bonnes courses au score global ; en cas d'égalité, les plus anciennes.
      const jokers=window.length===40?[...window].sort((a,b)=>rawScore(a)-rawScore(b)||a.ts-b.ts||String(a.key).localeCompare(String(b.key))).slice(0,3):[];
      const jokerSet=new Set(jokers);
      const retained=window.filter(r=>!jokerSet.has(r));
      const details=Object.fromEntries(AXES.map(k=>[k,weightedAverage((k==='proprete'?window:retained).map(r=>({value:r.axes[k],weight:r.weight})))]));
      // Toute la propreté des quarante courses reste : un joker sportif ne gomme
      // ni la sanction, ni une décision encore à qualifier.
      const score=average(AXES.map(k=>details[k]));
      const pending=window.filter(r=>r.conduct.pending).length;
      const reviewed=window.filter(r=>r.conduct.reviewed).length;
      const autoCount=window.filter(r=>r.conduct.auto).length;
      const evaluated=reviewed+autoCount+window.filter(r=>Number.isFinite(r.axes.proprete)&&!r.conduct.reviewed&&!r.conduct.auto).length;
      const missing=window.some(r=>['regularite','vitesse'].some(k=>!Number.isFinite(r.axes[k])));
      output.push({id,name:all[0].name||'?',team:all[0].team||'',score,details:{...details,progression:50},
        count:all.length,windowCount:window.length,retainedCount:retained.length,
        provisional:window.length<40||pending>0||evaluated<window.length||missing,
        sportingProvisional:window.length<40,conductPending:pending,conductReviewed:reviewed,conductAuto:autoCount,
        returned:window.reduce((s,r)=>s+(r.conduct.returned||0),0),trend:0,
        joker:jokers.length?{key:jokers[0].key,label:jokers[0].label,date:jokers[0].date}:null,
        jokers:jokers.map(r=>({key:r.key,label:r.label,date:r.date})),
        window:window.map(r=>({key:r.key,label:r.label,date:r.date,axes:r.axes,conduct:r.conduct,joker:jokerSet.has(r)}))});
    }
    return output.sort((a,b)=>b.score-a.score||a.name.localeCompare(b.name));
  }
  // Palmarès et face-à-face descriptifs sur toutes les courses admissibles au
  // Global (pas seulement les 40 dernières), sans toucher au score officiel.
  function profileHighlights(events,id,{groupSessionsByDate,sortSessionForPerf,eventGlobalWeight,hidden={}}){
    const races=new Map();
    for(const ev of events){
      if(!(eventGlobalWeight(ev)>0))continue;
      const data=ev.data||{},pm=data.penMap||{},minPct=ev.points_config?.minPercentDistance??0.75;
      for(const [ri,rd] of groupSessionsByDate(Array.isArray(data.sessions)?data.sessions:[]).entries()){
        let number=0;
        rd.sessions.forEach((session,si)=>{
          if(session.type!=='RACE')return;
          number++;
          const ts=Date.parse(session.date);if(!Number.isFinite(ts))return;
          const sorted=sortSessionForPerf(session,ri,si,pm,minPct);
          const participants=sorted.filter(x=>!x.comDNS&&((x.laps||0)>0||(session.laps||[]).some(l=>l.id===x.id)));
          const index=participants.findIndex(x=>x.id===id);if(index<0)return;
          const label=`${ev.name||ev.slug} · M${ri+1} C${number}`;
          const key=`${ev.slug}:${session.date}:${session.track}:${session.type}`;
          races.set(key,{key,ts,date:session.date,label,participants,index,track:session.track,data});
        });
      }
    }
    const ordered=[...races.values()].sort((a,b)=>a.ts-b.ts||String(b.key).localeCompare(String(a.key)));
    const rivals=new Map(),cars=new Map(),tracks=new Map();let unknownCars=0,unknownTracks=0,inferredCars=0;
    const countUsage=(map,id,name,inferred=false)=>{const key=id.trim().toLowerCase();const old=map.get(key);if(old){old.count++;if(inferred)old.inferred=(old.inferred||0)+1;if(old.name===old.id&&name)old.name=name;}else map.set(key,{id:id.trim(),name:name||id.trim(),count:1,...(inferred?{inferred:1}:{})});};
    // Une inscription peut avoir changé après la course : on l'utilise seulement
    // comme indication, si l'identité et le modèle ne sont pas contradictoires.
    const entrantCache=new WeakMap(),norm=v=>typeof v==='string'?v.trim().toLocaleLowerCase('fr'):'';
    function entrantModel(data,driver){
      let cache=entrantCache.get(data);if(!cache){cache=new Map();entrantCache.set(data,cache);}
      const cacheKey=String(driver.id)+'\0'+norm(driver.name)+'\0'+norm(driver.team);
      if(cache.has(cacheKey))return cache.get(cacheKey);
      const name=norm(driver.name),entries=(Array.isArray(data.ahEntrants)?data.ahEntrants:[]).filter(e=>e&&norm(e.name)===name);
      const identities=new Set(),models=new Set();
      for(const session of (Array.isArray(data.sessions)?data.sessions:[]))for(const row of (Array.isArray(session?.results)?session.results:[])){
        if(!row)continue;
        if(name&&norm(row.name)===name&&row.id!=null)identities.add(String(row.id));
        if(String(row.id)===String(driver.id)&&norm(row.model))models.add(norm(row.model));
      }
      const entry=entries[0],model=typeof entry?.car==='string'?entry.car.trim():'';
      const safe=name&&entries.length===1&&identities.size===1&&identities.has(String(driver.id))&&model&&(!norm(driver.team)||!norm(entry.team)||norm(driver.team)===norm(entry.team))&&[...models].every(m=>m===norm(model));
      const result=safe?model:'';cache.set(cacheKey,result);return result;
    }
    const singleModelCache=new WeakMap();
    function singleEventModel(data){
      if(singleModelCache.has(data))return singleModelCache.get(data);
      const selected=Array.isArray(data.modSelection?.cars)?data.modSelection.cars:[];
      const sheets=Array.isArray(data.carSheets)?data.carSheets:[];
      // Seule une sélection explicite unique fait foi ; un filtre de résultats,
      // un nom d'événement ou une description libre ne prouvent pas la formule.
      const list=selected.length?selected:sheets;
      const ids=new Map();for(const car of list){const id=typeof car?.id==='string'?car.id.trim():'';if(id)ids.set(norm(id),id);}
      let model=list.length&&ids.size===1&&list.every(c=>norm(c?.id))?[...ids.values()][0]:'';
      if(model){
        const competing=[...selected,...sheets].some(c=>norm(c?.id)&&norm(c.id)!==norm(model));
        const contradictory=(Array.isArray(data.sessions)?data.sessions:[]).some(s=>(Array.isArray(s?.results)?s.results:[]).some(r=>norm(r?.model)&&norm(r.model)!==norm(model)));
        const entrantContradiction=(Array.isArray(data.ahEntrants)?data.ahEntrants:[]).some(e=>norm(e?.car)&&norm(e.car)!==norm(model));
        if(competing||contradictory||entrantContradiction)model='';
      }
      singleModelCache.set(data,model);return model;
    }
    let firstWin=null,firstPodium=null,podiumStreak=0,topStreak=0,bestPodium=0,bestTop=0;
    const finished=x=>x&&!x._dq&&!x.comDQ&&!x.comDNS&&!x.comDNF&&!x.disqualified;
    for(const race of ordered){
      const own=race.participants[race.index],ok=finished(own),position=race.index+1;
      // Les départs enregistrés comptent aussi en cas d'abandon.
      const recorded=typeof own.model==='string'?own.model.trim():'';
      const model=recorded||entrantModel(race.data,own)||singleEventModel(race.data),inferred=!!model&&!recorded;
      if(inferred)inferredCars++;
      const trackId=typeof race.track==='string'?race.track.trim():'';
      if(model){
        const sheet=(Array.isArray(race.data.carSheets)?race.data.carSheets:[]).find(c=>String(c?.id||'').toLowerCase()===model.toLowerCase());
        const selection=(Array.isArray(race.data.modSelection?.cars)?race.data.modSelection.cars:[]).find(c=>String(c?.id||'').toLowerCase()===model.toLowerCase());
        countUsage(cars,model,String(sheet?.name||selection?.name||model),inferred);
      }else unknownCars++;
      if(trackId){
        const circuit=(Array.isArray(race.data.circuitRounds)?race.data.circuitRounds:[]).find(c=>[c?.trackId,c?.localTrackId,c?.driverFolder].some(v=>String(v||'').toLowerCase()===trackId.toLowerCase()));
        const known={'mt-tremblant_69':'Mont-Tremblant','riverside':'Riverside','sebring_90s':'Sebring','mid_ohio':'Mid-Ohio'};
        countUsage(tracks,trackId,String(circuit?.name||known[trackId.toLowerCase()]||trackId));
      }else unknownTracks++;
      if(ok&&position===1&&!firstWin)firstWin={date:race.date,label:race.label};
      if(ok&&position<=3&&!firstPodium)firstPodium={date:race.date,label:race.label,position};
      podiumStreak=ok&&position<=3?podiumStreak+1:0;topStreak=ok&&position<=5?topStreak+1:0;
      bestPodium=Math.max(bestPodium,podiumStreak);bestTop=Math.max(bestTop,topStreak);
      if(!ok)continue;
      race.participants.forEach((other,i)=>{
        if(i===race.index||!other.id||hidden[other.id]||!finished(other))return;
        let rival=rivals.get(other.id);
        if(!rival){rival={id:other.id,name:other.name||'Pilote',common:0,close:0,ahead:0,behind:0,ties:0};rivals.set(other.id,rival);}
        rival.name=other.name||rival.name;rival.common++;
        if(Math.abs(race.index-i)<=2)rival.close++;
        if(own.laps===other.laps&&Number.isFinite(own._t)&&own._t===other._t)rival.ties++;
        else if(race.index<i)rival.ahead++;else rival.behind++;
      });
    }
    const usage=(map,unknown)=>({total:map.size,unknown,top:[...map.values()].sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'fr')||a.id.localeCompare(b.id)).slice(0,3)});
    return {firstWin,firstPodium,bestPodium,bestTop,races:ordered.length,cars:{...usage(cars,unknownCars),inferred:inferredCars},tracks:usage(tracks,unknownTracks),rivals:[...rivals.values()].sort((a,b)=>b.close-a.close||b.common-a.common||a.name.localeCompare(b.name,'fr')||String(a.id).localeCompare(String(b.id)))};
  }
  // Médiane descriptive des scores Global déjà calculés, sans recalcul ni pondération.
  function profileMedians(ratings){
    return Object.fromEntries(AXES.map(key=>{
      const values=(Array.isArray(ratings)?ratings:[]).map(r=>r?.details?.[key]).filter(Number.isFinite).sort((a,b)=>a-b);
      const count=values.length,mid=Math.floor(count/2);
      return [key,{count,value:count<2?null:count%2?values[mid]:(values[mid-1]+values[mid])/2}];
    }));
  }
  // Les données d'aujourd'hui sont réévaluées à chaque instant, en excluant les
  // sessions futures (y compris pour le meilleur tour de week-end).
  function profileTrend(id,recordsAt,{minRaces=5,hidden={}}={}){
    if(hidden[id])return [];
    const unique=new Map();
    for(const r of recordsAt(Infinity,id))if(r.id===id&&Number.isFinite(r.ts)&&!r.dns&&r.started!==false&&Number.isFinite(Number(r.weight??1))&&Number(r.weight??1)>0)unique.set(r.key,r);
    const times=[...new Set([...unique.values()].map(r=>r.ts))].sort((a,b)=>a-b);
    const points=[];let seen=0;
    for(const ts of times){
      const atTime=[...unique.values()].filter(r=>r.ts===ts).sort((a,b)=>String(b.key).localeCompare(String(a.key)));
      seen+=atTime.length;if(seen<minRaces)continue;
      const records=recordsAt(ts,id),rating=aggregate(records,{minRaces,hidden}).find(r=>r.id===id);
      if(!rating)continue;
      const last=atTime[atTime.length-1];
      points.push({ts,date:last.date,label:last.label,sameTime:atTime.length,score:rating.score,count:rating.count,provisional:rating.provisional});
    }
    return points;
  }
  // Hall of Fame : écart entre le premier point de la courbe de chaque pilote
  // (sa 5e course) et son score Global actuel. Dix courses minimum pour que la courbe ait un sens.
  function progression(ratings,recordsAt,{minRaces=5,minCount=10,hidden={}}={}){
    const byPilot=new Map();
    for(const r of recordsAt(Infinity)){
      if(hidden[r.id]||!Number.isFinite(r.ts)||r.dns||r.started===false)continue;
      const weight=Number(r.weight??1);if(!Number.isFinite(weight)||weight<=0)continue;
      if(!byPilot.has(r.id))byPilot.set(r.id,new Map());byPilot.get(r.id).set(r.key,r.ts);
    }
    const rows=[];
    for(const rating of Array.isArray(ratings)?ratings:[]){
      const times=[...(byPilot.get(rating.id)?.values()||[])].sort((a,b)=>a-b);
      if(times.length<Math.max(minCount,minRaces))continue;
      const start=aggregate(recordsAt(times[minRaces-1],rating.id),{minRaces,hidden}).find(r=>r.id===rating.id);
      if(!start||!Number.isFinite(rating.score))continue;
      const gain=Math.round((rating.score-start.score)*10)/10;
      if(gain>0)rows.push({id:rating.id,name:rating.name,from:start.score,to:rating.score,gain,count:times.length});
    }
    return rows.sort((a,b)=>b.gain-a.gain||a.name.localeCompare(b.name,'fr'));
  }
  function profileTrendMarkup(points){
    const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const date=v=>{const d=new Date(v);return Number.isFinite(d.getTime())?new Intl.DateTimeFormat('fr-FR',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(d):'Date inconnue';};
    const valid=(Array.isArray(points)?points:[]).filter(p=>Number.isFinite(p.score)&&Number.isFinite(p.ts));
    const note='<p class="global-trend-note">Reconstitution avec les données et décisions actuelles ; aucune session future utilisée à chaque point. Cinq courses minimum. Une session ajoutée après la dernière course peut faire différer le dernier point du score actuel.</p>';
    if(!valid.length)return `<div class="eyebrow">Reconstitution · score Global</div><h2>Évolution du score</h2>${note}<p>Pas assez de courses admissibles pour tracer la courbe.</p>`;
    const shown=valid.slice(-120),x=i=>shown.length===1?332:44+i*576/(shown.length-1),y=p=>16+(100-Math.max(0,Math.min(100,p.score)))*1.2;
    const line=shown.map((p,i)=>`${x(i).toFixed(1)},${y(p).toFixed(1)}`).join(' ');
    const description=p=>`${date(p.date)} · ${p.label}${p.sameTime>1?' et '+(p.sameTime-1)+' autre(s) course(s) au même instant':''} · ${p.score.toFixed(1)} / 100 · ${p.count} course(s)${p.provisional?' · provisoire ou partiel':''}`;
    const dots=shown.map((p,i)=>`<circle cx="${x(i).toFixed(1)}" cy="${y(p).toFixed(1)}" r="4" tabindex="0" aria-label="${escape(description(p))}"><title>${escape(description(p))}</title></circle>`).join('');
    const rows=valid.slice().reverse().map(p=>`<tr><td>${escape(date(p.date))}</td><td>${escape(p.label)}${p.sameTime>1?' · '+(p.sameTime-1)+' autre(s) course(s) au même instant':''}</td><td>${p.score.toFixed(1)} / 100${p.provisional?' · Provisoire / partiel':''}</td><td>${p.count}</td></tr>`).join('');
    return `<div class="eyebrow">Reconstitution · score Global</div><h2>Évolution du score</h2>${note}<p class="global-trend-note">${shown.length<valid.length?`Graphique : ${shown.length} derniers points. `:''}De gauche à droite : ordre chronologique des courses ; échelle de 0 à 100. Survole ou sélectionne un point pour le détail.</p><svg class="global-trend-chart" viewBox="0 0 640 160" role="img" aria-label="Évolution reconstituée du score Global, de 0 à 100"><g class="global-trend-grid"><line x1="44" y1="16" x2="620" y2="16"/><line x1="44" y1="76" x2="620" y2="76"/><line x1="44" y1="136" x2="620" y2="136"/><text x="5" y="20">100</text><text x="12" y="80">50</text><text x="19" y="140">0</text></g>${shown.length>1?`<polyline class="global-trend-line" points="${line}"/>`:''}<g class="global-trend-dots">${dots}</g></svg><details class="global-trend-details"><summary>Voir le détail des ${valid.length} point(s)</summary><div class="global-trend-table-wrap"><table><thead><tr><th>Date</th><th>Course</th><th>Score Global</th><th>Courses</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
  }
  return {SEVERITIES,conduct,autoConduct,percentile,aggregate,reviewSignature,profileHighlights,profileMedians,profileTrend,progression,profileTrendMarkup};
});
