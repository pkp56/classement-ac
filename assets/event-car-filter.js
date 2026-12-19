/* Filtre optionnel des modèles autorisés, sans modifier les résultats source. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.GDSPEventCarFilter=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const normalize=value=>typeof value==='string'?value.trim().toLowerCase():'';
  function classify(result,allowedModels){
    const allowed=Array.isArray(allowedModels)?allowedModels.map(normalize).filter(Boolean):[];
    const model=normalize(result&&result.model);
    if(!allowed.length)return 'unfiltered';
    if(!model)return 'unknown';
    return allowed.includes(model)?'allowed':'excluded';
  }
  function filterSessions(sessions,allowedModels){
    return (Array.isArray(sessions)?sessions:[]).map(session=>{
      if(!session||typeof session!=='object')return session;
      const all=Array.isArray(session.results)?session.results:[];
      const excluded=new Set(all.filter(r=>r&&classify(r,allowedModels)==='excluded'&&r.id!=null).map(r=>String(r.id)));
      return {...session,
        results:all.filter(r=>!r||classify(r,allowedModels)!=='excluded').map(r=>r&&typeof r==='object'?{...r}:r),
        ...(Array.isArray(session.laps)?{laps:session.laps.filter(l=>!l||l.id==null||!excluded.has(String(l.id)))}:{})};
    });
  }
  function eventView(event){
    if(!event||typeof event!=='object'||!event.data||typeof event.data!=='object')return event;
    const data=event.data,allowed=data.eligibleCarModels;
    if(!Array.isArray(allowed)||!allowed.some(normalize))return event;
    const view={...data,sessions:filterSessions(data.sessions,allowed)};
    if(Array.isArray(data.ahEntrants))view.ahEntrants=data.ahEntrants.filter(e=>!e||classify({model:e.car},allowed)!=='excluded');
    return {...event,data:view};
  }
  return {classify,filterSessions,eventView};
});
