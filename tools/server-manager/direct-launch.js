'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {readFiles}=require('./presets');
const {inspectDirectLaunch,inspectPluginTest}=require('./ini');
async function assertWrapperSafeForDirectLaunch(dir){
 const wrapperFile=path.join(dir,'cm_wrapper_params.json');
 let st;
 try{st=await fs.lstat(wrapperFile);}catch(e){if(e.code==='ENOENT')return;throw e;}
 if(!st.isFile()||st.isSymbolicLink()||st.size>65536)throw Error('Configuration wrapper CM détectée : lancement depuis Content Manager nécessaire.');
 let parsed=null;
 try{parsed=JSON.parse(await fs.readFile(wrapperFile,'utf8'));}catch(_){throw Error('Configuration wrapper CM détectée : lancement depuis Content Manager nécessaire.');}
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('Configuration wrapper CM détectée : lancement depuis Content Manager nécessaire.');
 // `detailsMode === 1` correspond à `ViaNameIdentifier` ("Via ID in name") :
 // aucun processus wrapper HTTP n'est requis au lancement d'acServer.exe.
 if(parsed.enabled===false||parsed.detailsMode===1)return;
 throw Error('Configuration wrapper CM détectée : lancement depuis Content Manager nécessaire.');
}
async function assertDirectLaunchSafe(root,id,{allowWithoutCmPlugin=false,collector=null}={}){
 const {config}=await readFiles(root,id);
 const dir=path.join(await fs.realpath(root),'presets',id==='local1'?'SERVER_00':'SERVER_01');
 await assertWrapperSafeForDirectLaunch(dir);
 if(!inspectDirectLaunch(config)){
  const available=id==='local1'&&collector?.bindState==='listening'&&inspectPluginTest(config,collector.options);
  if(!available)throw Error('Le plugin CM est actif ou ambigu : lancement depuis Content Manager nécessaire.');
  if(!allowWithoutCmPlugin){const e=Error('Essai sans plugin CM : confirmation supplementaire necessaire.');e.code='CM_PLUGIN_TEST_CONFIRM';throw e;}
  return {withoutCmPlugin:true};
 }
 return {withoutCmPlugin:false};
}
module.exports={assertDirectLaunchSafe};
