'use strict';
// Sauvegarde expérimentale : l'utilisateur doit fermer CM et arrêter l'instance.
// Le marqueur durable bloque toute nouvelle écriture après une interruption.
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {readFiles}=require('./presets');
const {prepare}=require('./plan');
const {patchIni}=require('./ini');
const {patchEntries}=require('./entry-list');
const {saveBackup}=require('./backups');
const {inventory}=require('./inventory');
const IDS=Object.freeze({local1:'SERVER_00',local2:'SERVER_01'});
function inside(parent,child){const rel=path.relative(parent,child);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));}
async function writeTemp(dir,name,text,mode){
 const file=path.join(dir,`.gdsp-${name}-${crypto.randomUUID()}.tmp`);
 const h=await fs.open(file,'wx',mode);
 try{await h.writeFile(text,'utf8');await h.sync();}catch(e){await h.close();await fs.rm(file,{force:true}).catch(()=>{});throw e;}
 await h.close();return file;
}
async function stageReplacement(target,name,original,next){
 const stat=await fs.lstat(target),dir=path.dirname(target),mode=stat.mode&0o777;
 const file=await writeTemp(dir,name,next,mode);
 try{
  const rollbackFile=await writeTemp(dir,name+'-rollback',original,mode);
  return {file,rollbackFile,target,original,next};
 }catch(e){await fs.rm(file,{force:true}).catch(()=>{});throw e;}
}
async function save(args,{checkState,loadInventory=inventory,replace=fs.rename}={}){
 const {root,contentRoot,extraContentRoot,optionalContentRoots,backupRoot,publicRoot,id,confirmation,configRevision,entryRevision,configChanges=[],entryChanges=[],weatherChanges=[],raceMode,cspConfig,welcomeRevision,grid}=args;
 if(!Object.hasOwn(IDS,id)||confirmation!==id)throw Error('Confirmation du serveur nécessaire.');
 if(![root,contentRoot,backupRoot,publicRoot].every(x=>typeof x==='string'&&path.isAbsolute(x)))throw Error('Chemins non configurés.');
 if(typeof checkState!=='function')throw Error('Vérification des processus indisponible.');
 const backupStat=await fs.lstat(backupRoot);
 if(!backupStat.isDirectory()||backupStat.isSymbolicLink())throw Error('Dossier de sauvegarde non sûr.');
 const [realBackup,realPublic,realServer]=await Promise.all([fs.realpath(backupRoot),fs.realpath(publicRoot),fs.realpath(root)]);
 if(inside(realPublic,realBackup)||inside(realServer,realBackup)||inside(realBackup,realServer)||inside(realPublic,realServer))throw Error('Dossier de sauvegarde non sûr.');
 const marker=path.join(realBackup,`${id}.pending`);
 try{await fs.mkdir(marker,{mode:0o700});}catch(e){if(e.code==='EEXIST')throw Error('Une opération est en cours ou nécessite une restauration manuelle.');throw e;}
 let changed=false,temps=[],files=null,plan=null,welcome=null;
 try{
  if(await require('./pending-store').store(realBackup).has(id))throw Error('Un lancement précédent n’a pas encore été vérifié.');
  const state=await checkState(id);
  if(!state)throw Error('Ferme Content Manager et arrête le serveur avant toute modification.');
  files=await readFiles(root,id);const inv=await loadInventory(contentRoot,extraContentRoot,optionalContentRoots);
  const hasCsp=cspConfig!==undefined;
  welcome=hasCsp?await require('./welcome-store').readWelcome(root,id,files.config):null;
  const nextWelcome=hasCsp?require('./welcome-store').prepareWelcome(welcome,welcomeRevision,cspConfig):null;
  plan=prepare({...files,inventory:inv,configRevision,entryRevision,configChanges,entryChanges,weatherChanges,raceMode,hasCsp,grid});
  plan.cspChanged=hasCsp&&nextWelcome!==welcome.local;
  if(!plan.configChanges.length&&!plan.slotChanges.length&&!plan.weatherChanges.length&&!plan.raceChange&&!plan.cspChanged&&!plan.gridChanged)throw Error('Aucune modification effective.');
  const configAfterFields=configChanges.length?patchIni(files.config,configChanges):files.config;
  const configAfterWeather=weatherChanges.length?require('./weather').patchWeather(configAfterFields,weatherChanges):configAfterFields;
  const nextConfig=raceMode?require('./race-mode').patchRaceMode(configAfterWeather,raceMode):configAfterWeather;
  const nextEntry=grid?require('./entry-list').reorderSlots(files.entry,grid.order,grid.reservations):entryChanges.length?patchEntries(files.entry,entryChanges):files.entry;
  const backup=await saveBackup({backupRoot:realBackup,publicRoot:realPublic,id,config:Buffer.from(files.config,'utf8'),entry:Buffer.from(files.entry,'utf8'),...(plan.cspChanged?{welcome:Buffer.from(welcome.local,'utf8')}:{})});
  // Le nom permet une restauration manuelle, sans divulguer de chemin dans l'API.
  const manifest=await fs.open(path.join(marker,'backup.txt'),'wx',0o600);
  try{await manifest.writeFile(backup.name+'\n','utf8');await manifest.sync();}finally{await manifest.close();}
  const dir=path.join(realServer,'presets',IDS[id]);
  if(nextConfig!==files.config)temps.push(await stageReplacement(path.join(dir,'server_cfg.ini'),'config',files.config,nextConfig));
  if(nextEntry!==files.entry)temps.push(await stageReplacement(path.join(dir,'entry_list.ini'),'entry',files.entry,nextEntry));
  if(plan.cspChanged){
    for(const target of [welcome.localPath,welcome.livePath])temps.push(await stageReplacement(target,'welcome',welcome.local,nextWelcome));
  }
  if(!(await checkState(id)))throw Error('Ferme Content Manager et arrête le serveur avant toute modification.');
  const fresh=await readFiles(root,id);
  if(fresh.config!==files.config||fresh.entry!==files.entry)throw Error('Les fichiers ont changé : recharge avant de modifier.');
  if(plan.cspChanged){const current=await require('./welcome-store').readWelcome(root,id,fresh.config);if(current.revision!==welcome.revision)throw Error('Le message CSP a changé : recharge avant de modifier');}
  // L'interruption entre les deux renommages exige une restauration manuelle.
  // Conserver le marqueur dès qu'un renommage peut avoir eu lieu.
  changed=true;
  for(const temp of temps)await replace(temp.file,temp.target);
  const verify=await readFiles(root,id);
  if(verify.config!==nextConfig||verify.entry!==nextEntry)throw Error('Vérification après écriture échouée.');
  if(plan.cspChanged){const written=await require('./welcome-store').readWelcome(root,id,verify.config);if(written.local!==nextWelcome)throw Error('Vérification CSP après écriture échouée.');}
  await fs.rm(marker,{recursive:true});changed=false;
  return {ok:true,backupCreated:true,plan};
 }catch(e){
  if(changed){
   let restored=true;
   try{
    // Restaurer uniquement les cibles dont le contenu est celui écrit par cette
    // opération. Une modification externe inattendue reste intacte et exige un
    // arbitrage manuel plutôt que d'être écrasée.
    for(const item of temps){
     const current=await fs.readFile(item.target,'utf8');
     if(current===item.original)continue;
     if(current!==item.next){restored=false;break;}
     await replace(item.rollbackFile,item.target);item.rollbackFile='';
    }
    if(restored){
     const verify=await readFiles(root,id);
     restored=verify.config===files.config&&verify.entry===files.entry;
     if(restored&&plan.cspChanged){const welcomeRestored=await require('./welcome-store').readWelcome(root,id,verify.config);restored=welcomeRestored.local===welcome.local;}
    }
   }catch(_){restored=false;}
   if(restored){changed=false;await fs.rm(marker,{recursive:true,force:true}).catch(()=>{});throw e;}
   const failure=Error('Écriture non confirmée : restauration manuelle nécessaire avant toute nouvelle modification.');failure.code='RECOVERY_REQUIRED';throw failure;
  }
  throw e;
 }finally{
  for(const temp of temps){await fs.rm(temp.file,{force:true}).catch(()=>{});if(temp.rollbackFile)await fs.rm(temp.rollbackFile,{force:true}).catch(()=>{});}
  if(!changed)await fs.rm(marker,{recursive:true,force:true}).catch(()=>{});
 }
}
module.exports={save};
