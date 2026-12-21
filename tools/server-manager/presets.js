'use strict';
// Catalogue strictement en lecture seule. Rien ne peut démarrer ou arrêter un
// processus, ni modifier les fichiers. Le chemin est choisi côté administrateur
// système, jamais à partir des données d'une requête HTTP.
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const draft=require('./draft');
const {inspectEntries}=require('./entry-list');
const {inspectExtra}=require('./ini');
const IDS=Object.freeze({local1:'SERVER_00',local2:'SERVER_01'});
const MAX=1024*1024;
// Messages précis, sans chemin ni contenu : l'administrateur doit savoir quoi
// corriger quand un préréglage est refusé.
function refuse(message){const e=new Error(message);e.code='PRESET_UNREADABLE';return e;}
async function checkedRead(dir,filename){
 const target=path.join(dir,filename);
 const st=await fs.lstat(target).catch(e=>{if(e.code==='ENOENT')throw refuse(filename+' absent du préréglage');throw refuse(filename+' inaccessible ('+e.code+')');});
 if(st.isSymbolicLink())throw refuse(filename+' est un lien ou une jonction : non pris en charge');
 if(!st.isFile())throw refuse(filename+' n’est pas un fichier');
 if(st.size>MAX)throw refuse(filename+' dépasse 1 Mo');
 const data=await fs.readFile(target);
 if(data.length>MAX)throw refuse(filename+' dépasse 1 Mo');
 if(data.includes(0))throw refuse(filename+' contient des octets nuls (fichier UTF-16 ou binaire ?) : réenregistre-le en UTF-8');
 try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);}
 catch(_){throw refuse(filename+' n’est pas en UTF-8 : réenregistre-le en UTF-8 depuis Content Manager');}
}
async function readFiles(root,id){
 if(typeof root!=='string'||!path.isAbsolute(root))throw new Error('Chemin serveur non configuré');
 if(!Object.hasOwn(IDS,id))throw new Error('Serveur inconnu');
 const serverRoot=await fs.realpath(root).catch(()=>{throw refuse('Dossier du serveur AC introuvable (GDSP_AC_SERVER_ROOT)');});
 const presetsPath=path.join(serverRoot,'presets'),presetPath=path.join(presetsPath,IDS[id]);
 for(const [p,label] of [[presetsPath,'presets'],[presetPath,'presets\\'+IDS[id]]]){
   const stat=await fs.lstat(p).catch(e=>{if(e.code==='ENOENT')throw refuse('Dossier '+label+' introuvable');throw refuse('Dossier '+label+' inaccessible ('+e.code+')');});
   if(stat.isSymbolicLink())throw refuse('Dossier '+label+' est un lien ou une jonction : non pris en charge');
   if(!stat.isDirectory())throw refuse(label+' n’est pas un dossier');
 }
 const config=await checkedRead(presetPath,'server_cfg.ini'),entry=await checkedRead(presetPath,'entry_list.ini');
 return {config,entry};
}
async function readPreset(root,id){
 const {config,entry}=await readFiles(root,id);
 let safe,extra,slots;
 try{safe=draft.inspect(config);extra=inspectExtra(config);}catch(e){throw refuse('server_cfg.ini : '+e.message);}
 try{slots=inspectEntries(entry);}catch(e){throw refuse('entry_list.ini : '+e.message);}
 return {id,revision:safe.revision,entryRevision:crypto.createHash('sha256').update(entry,'utf8').digest('hex'),settings:safe.settings,extra,slots};
}
module.exports={readPreset,readFiles};
