'use strict';
// Opérations pures, sans écriture disque. Conserve toutes les lignes non ciblées.
function parse(text){
  if(typeof text!=='string'||text.length>1024*1024)throw new Error('Liste invalide ou trop volumineuse');
  const lines=text.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g).filter(Boolean),slots=new Map();let current=null;
  for(let i=0;i<lines.length;i++){
    const body=lines[i].replace(/(?:\r\n|\n|\r)$/,'');
    const header=body.match(/^\uFEFF?\s*\[([^\]]+)\]\s*(?:[;#].*)?$/);
    if(header){
      if(current)current.end=i;
      const name=header[1].trim().toUpperCase(),match=name.match(/^CAR_(\d+)$/);
      if(match){const id=Number(match[1]);if(!Number.isSafeInteger(id)||id>999||slots.has(id))throw new Error('Place ambiguë');current={id,fields:new Map(),start:i,end:lines.length};slots.set(id,current);}else current=null;
      continue;
    }
    if(!current)continue;
    const m=body.match(/^(\s*([^=;#]+?)\s*=)(.*)$/);if(!m)continue;
    const key=m[2].trim().toUpperCase();if(current.fields.has(key))throw new Error('Champ de place dupliqué');
    current.fields.set(key,{value:m[3],prefix:m[1],ending:lines[i].slice(body.length),index:i});
  }
  return {lines,slots};
}
function skinParts(raw){
 if(!raw)return {id:'',suffix:''};
 const match=raw.match(/^([^/\r\n\x00-\x1f]*)(\/[a-zA-Z0-9_\-=]+)?$/);
 if(!match)return null;
 const id=match[1].trim(),suffix=match[2]||'';
 if(id&&!/^[a-zA-Z0-9_. -]{1,120}$/.test(id))return null;
 return {id,suffix};
}
const SAFE_SKIN=/^[a-zA-Z0-9_. -]{0,120}$/;
const SAFE_MODEL=/^[a-zA-Z0-9_. -]{1,120}$/;
function isSafeId(v,allowEmpty=false){
 if(typeof v!=='string')return false;
 if(v==='')return allowEmpty;
 if(v==='.'||v==='..'||v.includes('..')||v!==v.trim())return false;
 return allowEmpty?SAFE_SKIN.test(v):SAFE_MODEL.test(v);
}
function inspectEntries(text){
 const {slots}=parse(text);
 return [...slots.values()].sort((a,b)=>a.id-b.id).map(slot=>{
   const rawSkin=slot.fields.get('SKIN')?.value.trim()||'',parts=skinParts(rawSkin);
   return {id:slot.id,model:slot.fields.get('MODEL')?.value.trim()||'',skin:parts?.id||'',cspSkin:!!parts?.suffix,skinEditable:!!parts,reserved:!!(slot.fields.get('GUID')?.value.trim())};
 });
}
function renumberRemainingSlots(parsed){
 const nl=parsed.lines.some(l=>l.endsWith('\r\n'))?'\r\n':'\n';
 const headerIndices=[];
 for(let i=0;i<parsed.lines.length;i++){
   const body=parsed.lines[i].replace(/(?:\r\n|\n|\r)$/,'');
   const header=body.match(/^(\uFEFF?\s*)\[CAR_(\d+)\](\s*(?:[;#].*)?)$/i);
   if(header)headerIndices.push({i,prefix:header[1],comment:header[3],ending:parsed.lines[i].slice(body.length)||nl});
 }
 headerIndices.forEach((h,newId)=>{
   parsed.lines[h.i]=`${h.prefix}[CAR_${newId}]${h.comment}${h.ending}`;
 });
}
function patchEntries(text,changes){
 if(!Array.isArray(changes)||changes.length===0||changes.length>200)throw new Error('Modifications invalides');
 const parsed=parse(text),seenExisting=new Set(),seenAdditions=new Set(),removals=[],additions=[];
 for(const change of changes){
   const id=change?.id;
   if(!Number.isSafeInteger(id)||id<0||id>999)throw new Error('Place absente ou dupliquée');
   if(change.operation==='add'){
     if(seenAdditions.has(id)||!isSafeId(change.model,false)||!isSafeId(change.skin,true))throw Error('Nouvelle place invalide');
     seenAdditions.add(id);
     additions.push(change);continue;
   }
   const slot=parsed.slots.get(id);
   if(!slot||seenExisting.has(id))throw new Error('Place absente ou dupliquée');
   seenExisting.add(id);
   if(change.operation==='remove'){
     const forceClean=change.force===true;
     const allowed=new Set(['MODEL','SKIN','GUID','DRIVERNAME','TEAM','SPECTATOR_MODE','BALLAST','RESTRICTOR','FIXED_SETUP','AI']);
     for(const [key,entry] of slot.fields){
       const v=entry.value.trim();
       // On protège toujours un vrai GUID pilote réservé
       if(key==='GUID'&&v)throw Error('Place contenant des données à conserver (GUID pilote réservé) : suppression refusée');
       if(!forceClean){
         if(!allowed.has(key)||(['DRIVERNAME','TEAM'].includes(key)&&v)||(['BALLAST','RESTRICTOR','SPECTATOR_MODE'].includes(key)&&v&&!/^0(?:\.0+)?$/.test(v))||(key==='SKIN'&&(!skinParts(v)||skinParts(v).suffix)))throw Error('Place contenant des données à conserver : suppression refusée');
       }
     }
     if(!forceClean){
       for(const line of parsed.lines.slice(slot.start+1,slot.end))if(line.trim()&&!/^\s*[^=;#]+?\s*=/.test(line))throw Error('Place contenant des données à conserver : suppression refusée');
     }
     removals.push(slot);continue;
   }
   if(change.operation!=null)throw Error('Opération de place invalide');
   const rawSkin=slot.fields.get('SKIN')?.value.trim()||'',parts=skinParts(rawSkin);
   const forceEdit=change.force===true;
   if(!parts&&!forceEdit)throw Error('Options CSP de place ambiguës');
   if(parts?.suffix&&!forceEdit&&Object.hasOwn(change,'model')&&change.model!==slot.fields.get('MODEL')?.value.trim())throw Error('Voiture avec options CSP : changement non pris en charge');
   for(const [name,key] of [['model','MODEL'],['skin','SKIN']]){
     if(!Object.hasOwn(change,name))continue;
     const value=change[name];if(!isSafeId(value,name==='skin'))throw new Error('Identifiant de voiture ou skin invalide');
     const entry=slot.fields.get(key);
     if(!entry){
       if(key==='SKIN'){
         const nl=text.includes('\r\n')?'\r\n':'\n';
         parsed.lines.splice(slot.end,0,`SKIN=${value}${nl}`);
         for(const s of parsed.slots.values()){if(s.start>=slot.end)s.start++;if(s.end>=slot.end)s.end++;for(const f of s.fields.values())if(f.index>=slot.end)f.index++;}
         continue;
       }
       throw new Error('Champ absent : '+key);
     }
     const preservedSuffix=(name==='skin'&&!forceEdit&&parts)?parts.suffix:'';
     parsed.lines[entry.index]=entry.prefix+value+preservedSuffix+entry.ending;
   }
 }
 const ids=[...parsed.slots.keys()].sort((a,b)=>a-b);
 if(ids.some((id,i)=>id!==i))throw Error('Numérotation des places non continue');
 const removeIds=removals.map(s=>s.id).sort((a,b)=>b-a);
 const hasForceRemove=changes.some(c=>c&&c.operation==='remove'&&c.force===true);
 if(!hasForceRemove&&removeIds.some((id,i)=>id!==ids.length-1-i))throw Error('Seules les dernières places peuvent être supprimées');
 additions.sort((a,b)=>a.id-b.id);
 const remainingCount=ids.length-removeIds.length;
 if(additions.some((c,i)=>c.id!==remainingCount+i))throw Error('Numérotation de nouvelle place invalide');
 for(const slot of removals.sort((a,b)=>b.start-a.start))parsed.lines.splice(slot.start,slot.end-slot.start);
 if(removals.length)renumberRemainingSlots(parsed);
 let result=parsed.lines.join('');
 const nl=text.includes('\r\n')?'\r\n':'\n';
 for(const c of additions){
   if(result&&!/[\r\n]$/.test(result))result+=nl;
   result+=`[CAR_${c.id}]${nl}MODEL=${c.model}${nl}SKIN=${c.skin}${nl}SPECTATOR_MODE=0${nl}DRIVERNAME=${nl}TEAM=${nl}GUID=${nl}BALLAST=0${nl}RESTRICTOR=0${nl}`;
 }
 return result;
}
// Grille d'une course 2 : réordonne les places (`order` = anciens numéros dans
// l'ordre voulu), renumérote CAR_0..n-1 et réserve au besoin une place au pilote
// qui l'occupait (GUID et nom), sans toucher aux autres lignes du bloc
// (voiture, skin et options CSP, ballast...). Les lignes avant la première
// place sont gardées.
function reorderSlots(text,order,reservations=new Map()){
 const parsed=parse(text),ids=[...parsed.slots.keys()].sort((a,b)=>a-b);
 if(ids.some((id,i)=>id!==i))throw Error('Numérotation des places non continue');
 if(!Array.isArray(order)||order.length!==ids.length||new Set(order).size!==ids.length||order.some(id=>!parsed.slots.has(id)))throw Error('Ordre des places incomplet');
 const nl=parsed.lines.some(l=>l.endsWith('\r\n'))?'\r\n':'\n';
 const sorted=ids.map(id=>parsed.slots.get(id)).sort((a,b)=>a.start-b.start);
 for(let i=1;i<sorted.length;i++)if(sorted[i-1].end!==sorted[i].start)throw Error('Liste des places entrecoupée : réordonnement refusé');
 const head=parsed.lines.slice(0,sorted[0].start),tail=parsed.lines.slice(sorted[sorted.length-1].end);
 const blocks=order.map((id,index)=>{
  const slot=parsed.slots.get(id),block=parsed.lines.slice(slot.start,slot.end);
  if(block.length&&!/[\r\n]$/.test(block[block.length-1]))block[block.length-1]+=nl;
  block[0]=block[0].replace(/\[CAR_\d+\]/i,'[CAR_'+index+']');
  const booking=reservations.get(id);
  if(booking){
   const current=slot.fields.get('GUID')?.value.trim()||'';
   if(current&&current!==booking.guid)throw Error('Place réservée à un autre pilote');
   for(const [key,value] of [['GUID',booking.guid],['DRIVERNAME',booking.name]]){
    if(!value)continue;
    const field=slot.fields.get(key);
    if(field){if(!field.value.trim())block[field.index-slot.start]=field.prefix+value+(field.ending||nl);}
    else block.splice(1,0,key+'='+value+nl);
   }
  }
  return block;
 });
 return [...head,...blocks.flat(),...tail].join('');
}
module.exports={inspectEntries,patchEntries,reorderSlots,parseEntries:parse};
