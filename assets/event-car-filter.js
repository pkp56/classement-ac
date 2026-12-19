/* Vues sportives par événement : les données sources restent inchangées. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.GDSPEventCarFilter=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const normalize=value=>typeof value==='string'?value.trim().toLowerCase():'';
  const nameKey=value=>typeof value==='string'?value.trim().toLocaleLowerCase('fr'):'';
  const excludedRoles=new Set(['staff','streamer','guest','removed']);
  function entrantId(name){
    const key=nameKey(name);let h=2166136261;
    for(let i=0;i<key.length;i++){h^=key.charCodeAt(i);h=Math.imul(h,16777619);}
    return 'ah-entrant-'+('00000000'+(h>>>0).toString(16)).slice(-8)+key.slice(0,4);
  }
  function resultNames(data){
    const names=new Map();
    for(const session of (Array.isArray(data?.sessions)?data.sessions:[]))for(const r of (Array.isArray(session?.results)?session.results:[])){
      const name=nameKey(r?.name);if(!name||r.id==null||String(r.id)==='')continue;
      if(!names.has(name))names.set(name,new Set());names.get(name).add(String(r.id));
    }
    return names;
  }
  function entrantKey(entry,names){
    const name=nameKey(entry?.name),ids=names.get(name);
    if(ids&&ids.size===1)return [...ids][0];
    return name?entrantId(name):'';
  }
  function roleOf(id,name,names,roles){
    if(!roles||typeof roles!=='object')return 'pilot';
    const key=id==null?'':String(id);
    if(key&&Object.prototype.hasOwnProperty.call(roles,key))return roles[key];
    const n=nameKey(name),matches=names.get(n),alias=n?entrantId(n):'';
    if(alias&&key&&(key===alias||(matches&&matches.size===1&&matches.has(key)))&&Object.prototype.hasOwnProperty.call(roles,alias))return roles[alias];
    return 'pilot';
  }
  function participants(data){
    const names=resultNames(data),roles=data?.participantRoles,byId=new Map();
    for(const s of (Array.isArray(data?.sessions)?data.sessions:[]))for(const r of (Array.isArray(s?.results)?s.results:[])){
      if(!r||r.id==null||String(r.id)===''||!nameKey(r.name))continue;
      const id=String(r.id);if(!byId.has(id))byId.set(id,{id,name:r.name,role:roleOf(id,r.name,names,roles)});
    }
    for(const e of (Array.isArray(data?.ahEntrants)?data.ahEntrants:[])){
      const id=entrantKey(e,names);if(!id||byId.has(id))continue;
      byId.set(id,{id,name:e.name,role:roleOf(id,e.name,names,roles),ambiguous:(names.get(nameKey(e.name))?.size||0)>1});
    }
    return [...byId.values()].sort((a,b)=>a.name.localeCompare(b.name,'fr',{sensitivity:'base'})||a.id.localeCompare(b.id));
  }
  function classify(result,allowedModels){
    const allowed=Array.isArray(allowedModels)?allowedModels.map(normalize).filter(Boolean):[];
    const model=normalize(result&&result.model);
    if(!allowed.length)return 'unfiltered';
    if(!model)return 'unknown';
    return allowed.includes(model)?'allowed':'excluded';
  }
  function filterSessions(sessions,allowedModels,roles,names){
    names=names||resultNames({sessions});
    return (Array.isArray(sessions)?sessions:[]).map(session=>{
      if(!session||typeof session!=='object')return session;
      const all=Array.isArray(session.results)?session.results:[];
      const isExcluded=r=>r&&(classify(r,allowedModels)==='excluded'||excludedRoles.has(roleOf(r.id,r.name,names,roles)));
      const excluded=new Set(all.filter(r=>isExcluded(r)&&r.id!=null).map(r=>String(r.id)));
      return {...session,
        results:all.filter(r=>!isExcluded(r)).map(r=>r&&typeof r==='object'?{...r}:r),
        ...(Array.isArray(session.laps)?{laps:session.laps.filter(l=>!l||l.id==null||!excluded.has(String(l.id)))}:{})};
    });
  }
  function hasFilters(data){
    return !!(Array.isArray(data?.eligibleCarModels)&&data.eligibleCarModels.some(normalize)||data?.participantRoles&&typeof data.participantRoles==='object'&&Object.values(data.participantRoles).some(role=>excludedRoles.has(role)));
  }
  function eventView(event){
    if(!event||typeof event!=='object'||!event.data||typeof event.data!=='object')return event;
    const data=event.data,allowed=data.eligibleCarModels,roles=data.participantRoles;
    if(!hasFilters(data))return event;
    const names=resultNames(data);
    const view={...data,sessions:filterSessions(data.sessions,allowed,roles,names)};
    if(Array.isArray(data.ahEntrants))view.ahEntrants=data.ahEntrants.filter(e=>!e||(classify({model:e.car},allowed)!=='excluded'&&!excludedRoles.has(roleOf(entrantKey(e,names),e.name,names,roles))));
    return {...event,data:view};
  }
  return {classify,filterSessions,eventView,hasFilters,participants};
});
