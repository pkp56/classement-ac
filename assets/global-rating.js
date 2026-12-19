/* GDSP Global v2 — calcul pur partagé par le navigateur et les tests. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.GDSPGlobalRating=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const AXES=['regularite','proprete','vitesse','resultats'];
  const SEVERITIES=Object.freeze({warning:5,minor:10,major:20,severe:35,dq:50});
  // Détection automatique GDSP (Global, en secours de la Commission) :
  // chaque cut +2 ; choc arrière à fort delta de vitesse : secondes perdues par la
  // victime ÷ 2 ; côte à côte et touchettes < 1,5 s : 0. La rentrée dangereuse de
  // la voiture heurtée n'est pas détectable ici : seule la Commission tranche.
  function autoConduct(detail){
    const cuts=Math.max(0,Number(detail&&detail.cuts)||0);
    const lossSec=Math.max(0,Number(detail&&detail.lossSec)||0);
    const incidents=Array.isArray(detail&&detail.incidents)?detail.incidents.length:0;
    const cutPoints=cuts*2,collisionPoints=lossSec/2;
    return {score:Math.max(0,100-cutPoints-collisionPoints),auto:true,cuts,lossSec,cutPoints,collisionPoints,incidents,deduction:cutPoints+collisionPoints};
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
          races.set(key,{key,ts,date:session.date,label,participants,index});
        });
      }
    }
    const ordered=[...races.values()].sort((a,b)=>a.ts-b.ts||String(b.key).localeCompare(String(a.key)));
    const rivals=new Map();let firstWin=null,firstPodium=null,podiumStreak=0,topStreak=0,bestPodium=0,bestTop=0;
    const finished=x=>x&&!x._dq&&!x.comDQ&&!x.comDNS&&!x.comDNF&&!x.disqualified;
    for(const race of ordered){
      const own=race.participants[race.index],ok=finished(own),position=race.index+1;
      if(ok&&position===1&&!firstWin)firstWin={date:race.date,label:race.label};
      if(ok&&position<=3&&!firstPodium)firstPodium={date:race.date,label:race.label,position};
      podiumStreak=ok&&position<=3?podiumStreak+1:0;topStreak=ok&&position<=5?topStreak+1:0;
      bestPodium=Math.max(bestPodium,podiumStreak);bestTop=Math.max(bestTop,topStreak);
      if(!ok)continue;
      race.participants.forEach((other,i)=>{
        if(i===race.index||!other.id||hidden[other.id]||!finished(other))return;
        let rival=rivals.get(other.id);
        if(!rival){rival={id:other.id,name:other.name||'Pilote',common:0,ahead:0,behind:0,ties:0};rivals.set(other.id,rival);}
        rival.name=other.name||rival.name;rival.common++;
        if(own.laps===other.laps&&Number.isFinite(own._t)&&own._t===other._t)rival.ties++;
        else if(race.index<i)rival.ahead++;else rival.behind++;
      });
    }
    return {firstWin,firstPodium,bestPodium,bestTop,races:ordered.length,rivals:[...rivals.values()].sort((a,b)=>b.common-a.common||a.name.localeCompare(b.name,'fr')||String(a.id).localeCompare(String(b.id)))};
  }
  // Médiane descriptive des scores Global déjà calculés, sans recalcul ni pondération.
  function profileMedians(ratings){
    return Object.fromEntries(AXES.map(key=>{
      const values=(Array.isArray(ratings)?ratings:[]).map(r=>r?.details?.[key]).filter(Number.isFinite).sort((a,b)=>a-b);
      const count=values.length,mid=Math.floor(count/2);
      return [key,{count,value:count<2?null:count%2?values[mid]:(values[mid-1]+values[mid])/2}];
    }));
  }
  return {SEVERITIES,conduct,autoConduct,percentile,aggregate,reviewSignature,profileHighlights,profileMedians};
});
