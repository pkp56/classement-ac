'use strict';
// Lecture d'une entry_list.ini en mémoire, sans écriture disque.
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
module.exports={parseEntries:parse};
