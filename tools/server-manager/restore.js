'use strict';
// Restauration d'une sauvegarde de préréglage (server_cfg.ini, entry_list.ini
// et, s'il a été sauvegardé, le message d'accueil CM qui porte les options et
// scripts CSP). Avant d'écraser quoi que ce soit, l'état courant est lui-même
// sauvegardé : une restauration reste donc réversible.
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {readFiles}=require('./presets');
const {inspect}=require('./draft');
const {inspectEntries}=require('./entry-list');
const {saveBackup}=require('./backups');
const {welcomeTargets}=require('./welcome-store');
const IDS=Object.freeze({local1:'SERVER_00',local2:'SERVER_01'});
const NAME=/^(local1|local2)-(\d{13})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FILES=Object.freeze({'server_cfg.ini':1024*1024,'entry_list.ini':1024*1024,'cm_welcome.txt':2039});
const LIST_LIMIT=60;
async function realDir(p){
 if(typeof p!=='string'||!path.isAbsolute(p))throw Error('Dossier de sauvegarde non configuré.');
 const st=await fs.lstat(p);if(!st.isDirectory()||st.isSymbolicLink())throw Error('Dossier de sauvegarde non sûr.');
 return fs.realpath(p);
}
async function readSmall(file,max){
 const st=await fs.lstat(file).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
 if(!st)return null;
 if(!st.isFile()||st.isSymbolicLink()||st.size>max)throw Error('Sauvegarde invalide ou non sûre.');
 const data=await fs.readFile(file);
 if(data.length>max||data.includes(0))throw Error('Sauvegarde invalide ou non sûre.');
 new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);
 return data;
}
async function listBackups(backupRoot,id){
 if(!Object.hasOwn(IDS,id))throw Error('Serveur inconnu.');
 let root;
 try{root=await realDir(backupRoot);}catch(e){if(e.code==='ENOENT')return [];throw e;}
 const items=[];
 for(const entry of await fs.readdir(root,{withFileTypes:true})){
  const m=entry.name.match(NAME);
  if(!m||m[1]!==id||!entry.isDirectory()||entry.isSymbolicLink())continue;
  const dir=path.join(root,entry.name),files=[];
  for(const file of Object.keys(FILES)){const st=await fs.lstat(path.join(dir,file)).catch(()=>null);if(st&&st.isFile()&&!st.isSymbolicLink())files.push(file);}
  if(!files.includes('server_cfg.ini')||!files.includes('entry_list.ini'))continue;
  items.push({name:entry.name,createdAt:new Date(Number(m[2])).toISOString(),withCsp:files.includes('cm_welcome.txt')});
 }
 return items.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.name.localeCompare(a.name)).slice(0,LIST_LIMIT);
}
async function writeVerified(target,data){
 const st=await fs.lstat(target).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
 if(st&&(!st.isFile()||st.isSymbolicLink()))throw Error('Fichier du préréglage non sûr.');
 const temp=path.join(path.dirname(target),`.gdsp-restore-${crypto.randomUUID()}.tmp`);
 const h=await fs.open(temp,'wx',st?st.mode&0o777:0o644);
 try{await h.writeFile(data);await h.sync();}finally{await h.close();}
 try{await fs.rename(temp,target);}finally{await fs.rm(temp,{force:true}).catch(()=>{});}
 const back=await fs.readFile(target);
 if(!back.equals(data))throw Error('Restauration non vérifiée après écriture.');
}
// checkState(id) doit confirmer : Windows, Content Manager fermé, serveur arrêté.
async function restoreBackup({root,backupRoot,publicRoot,id,name,confirmation},{checkState}={}){
 if(!Object.hasOwn(IDS,id)||confirmation!==id)throw Error('Confirmation du serveur nécessaire.');
 const m=typeof name==='string'&&name.match(NAME);
 if(!m||m[1]!==id)throw Error('Sauvegarde introuvable pour ce serveur.');
 if(typeof checkState!=='function')throw Error('Vérification des processus indisponible.');
 const realBackup=await realDir(backupRoot);
 const dir=path.join(realBackup,name);
 const dst=await fs.lstat(dir).catch(()=>null);
 if(!dst||!dst.isDirectory()||dst.isSymbolicLink())throw Error('Sauvegarde introuvable pour ce serveur.');
 if(await fs.lstat(path.join(realBackup,`${id}.start-pending`)).catch(()=>null))throw Error('Un lancement précédent n’a pas encore été vérifié.');
 // Un marqueur `.pending` signale une écriture interrompue : la restauration
 // est justement le moyen d'en sortir. Sinon on le crée comme verrou.
 const marker=path.join(realBackup,`${id}.pending`);
 let ownMarker=false;
 try{await fs.mkdir(marker,{mode:0o700});ownMarker=true;}catch(e){if(e.code!=='EEXIST')throw e;}
 let started=false;
 try{
  if(!(await checkState(id)))throw Error('Ferme Content Manager et arrête le serveur avant toute modification.');
  const saved={};
  for(const [file,max] of Object.entries(FILES))saved[file]=await readSmall(path.join(dir,file),max);
  if(!saved['server_cfg.ini']||!saved['entry_list.ini'])throw Error('Sauvegarde incomplète.');
  const configText=saved['server_cfg.ini'].toString('utf8'),entryText=saved['entry_list.ini'].toString('utf8');
  inspect(configText);inspectEntries(entryText); // une sauvegarde illisible n'est jamais réinstallée
  const server=await fs.realpath(root),presetDir=path.join(server,'presets',IDS[id]);
  const targets=[[path.join(presetDir,'server_cfg.ini'),saved['server_cfg.ini']],[path.join(presetDir,'entry_list.ini'),saved['entry_list.ini']]];
  let welcome=null;
  if(saved['cm_welcome.txt']){
   welcome=await welcomeTargets(root,id,configText);
   targets.push([welcome.localPath,saved['cm_welcome.txt']],[welcome.livePath,saved['cm_welcome.txt']]);
  }
  // Filet de sécurité : l'état actuel part en sauvegarde avant d'être remplacé.
  const current=await readFiles(root,id);
  let currentWelcome;
  if(welcome){const b=await readSmall(welcome.localPath,FILES['cm_welcome.txt']);if(b)currentWelcome=b;}
  const safety=await saveBackup({backupRoot:realBackup,publicRoot,id,config:Buffer.from(current.config,'utf8'),entry:Buffer.from(current.entry,'utf8'),...(currentWelcome?{welcome:currentWelcome}:{})});
  if(!(await checkState(id)))throw Error('Ferme Content Manager et arrête le serveur avant toute modification.');
  started=true;
  for(const [target,data] of targets)await writeVerified(target,data);
  const verify=await readFiles(root,id);
  if(verify.config!==configText||verify.entry!==entryText)throw Error('Restauration non vérifiée après écriture.');
  await fs.rm(marker,{recursive:true,force:true});
  return {ok:true,restored:name,withCsp:Boolean(welcome),safetyBackup:safety.name};
 }catch(e){
  // Rien n'a été écrit : on rend le verrou. Sinon le marqueur reste et la
  // sauvegarde de sécurité permet de recommencer.
  if(!started&&ownMarker)await fs.rm(marker,{recursive:true,force:true}).catch(()=>{});
  if(started){const f=Error('Restauration interrompue : relance-la depuis la même sauvegarde.');f.code='RECOVERY_REQUIRED';throw f;}
  throw e;
 }
}
module.exports={listBackups,restoreBackup};
