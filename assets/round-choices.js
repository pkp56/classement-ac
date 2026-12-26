/* Manches à options (« au choix des pilotes »).
 *
 * Une manche peut proposer plusieurs circuits le même jour (data.customCalendar) :
 * sans réglage, chaque circuit compte comme une manche. Quand l'admin la déclare
 * « au choix » (data.roundChoices), un seul circuit sera couru :
 *
 *   data.roundChoices = {
 *     'AAAA-MM-JJ': {
 *       options: { 'circuit/config': { code: '3A', next: ['4A', '4B'] } },
 *       chosen: 'circuit/config'            // vide tant que rien n'est décidé
 *     }
 *   }
 *
 * `code` reprend l'affiche (3A, 3B…) et `next` les options que celle-ci ouvre à
 * la manche à choix suivante (l'arbre du championnat). Une option qu'aucun choix
 * précédent ne permet plus d'atteindre est « hors parcours ». Rien ici ne touche
 * aux résultats : seuls les circuits réellement courus ont des sessions.
 */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.GDSPRoundChoices=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const DAY=/^\d{4}-\d\d-\d\d$/;
  const text=v=>v==null?'':String(v).trim();
  const isMap=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
  const cleanCode=v=>text(v).toUpperCase().replace(/[^0-9A-Z]/g,'').slice(0,6);
  /** Clé d'un circuit : « circuit/config » en minuscules (comme data.trackFormats). */
  function trackKey(trackId,layoutId){
    return text(trackId).toLowerCase()+'/'+text(layoutId).toLowerCase();
  }
  /** Circuits programmés d'un jour, dans l'ordre, sans doublon. */
  function dayTracks(data,day){
    const entry=isMap(data?.customCalendar)?data.customCalendar[day]:null;
    if(!entry)return [];
    const list=Array.isArray(entry)?entry:(Array.isArray(entry.tracks)&&entry.tracks.length?entry.tracks:[entry]);
    const out=[],seen=new Set();
    for(const item of list){
      let trackId='',layoutId='',name='';
      if(typeof item==='string'){const parts=item.trim().split('/');trackId=parts[0]||'';layoutId=parts.slice(1).join('/');}
      else if(item&&typeof item==='object'){
        const raw=text(item.id||item.trackId||item.track),parts=raw.split('/');
        trackId=text(item.trackId||item.track||parts[0]);
        layoutId=text(item.layoutId!=null?item.layoutId:(item.layout!=null?item.layout:parts.slice(1).join('/')));
        name=text(item.trackName||item.name);
      }
      if(!trackId)continue;
      const key=trackKey(trackId,layoutId);
      if(seen.has(key))continue;
      seen.add(key);out.push({key,trackId,layoutId,name});
    }
    return out;
  }
  /** Réglage nettoyé d'une manche à choix, ou null (il faut au moins 2 circuits). */
  function choiceConfig(data,day){
    day=text(day).slice(0,10);
    if(!DAY.test(day)||!isMap(data?.roundChoices)||!isMap(data.roundChoices[day]))return null;
    const tracks=dayTracks(data,day);
    if(tracks.length<2)return null;
    const raw=data.roundChoices[day],opts=isMap(raw.options)?raw.options:{};
    const options=tracks.map(t=>{
      const o=isMap(opts[t.key])?opts[t.key]:{};
      const next=(Array.isArray(o.next)?o.next:[]).map(cleanCode).filter(Boolean).slice(0,12);
      return {...t,code:cleanCode(o.code),next:[...new Set(next)]};
    });
    const chosen=text(raw.chosen).toLowerCase();
    return {day,options,chosen:options.some(o=>o.key===chosen)?chosen:''};
  }
  /** Jours « au choix » de l'événement, triés. */
  function choiceDays(data){
    if(!isMap(data?.roundChoices))return [];
    return Object.keys(data.roundChoices).map(d=>text(d).slice(0,10)).filter(d=>choiceConfig(data,d)).sort();
  }
  /**
   * État de chaque option, jour par jour :
   * chosen (retenue), dropped (une autre est retenue), out (hors parcours), open.
   * Une manche dont l'option retenue (ou les options encore possibles) n'ouvre
   * rien de précis laisse toutes les options suivantes ouvertes.
   */
  function choiceStates(data){
    const result=new Map();
    let allowed=null;// null : tout est possible
    for(const day of choiceDays(data)){
      const cfg=choiceConfig(data,day);
      const alive=new Set(cfg.options.filter(o=>!allowed||!o.code||allowed.has(o.code)).map(o=>o.key));
      const states={};
      for(const o of cfg.options)states[o.key]=cfg.chosen?(o.key===cfg.chosen?'chosen':'dropped'):(alive.has(o.key)?'open':'out');
      result.set(day,{...cfg,states});
      const live=cfg.options.filter(o=>states[o.key]==='chosen'||states[o.key]==='open');
      allowed=live.length&&live.every(o=>o.next.length)?new Set(live.flatMap(o=>o.next)):null;
    }
    return result;
  }
  /** Une manche à choix avec l'état de ses options, ou null. */
  function roundChoice(data,day){
    return choiceStates(data).get(text(day).slice(0,10))||null;
  }
  const STATE_LABELS={chosen:'Retenue',dropped:'Non retenue',out:'Hors parcours',open:'Au choix'};
  return {trackKey,dayTracks,choiceConfig,choiceDays,choiceStates,roundChoice,cleanCode,STATE_LABELS};
});
