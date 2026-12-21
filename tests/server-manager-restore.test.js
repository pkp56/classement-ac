'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {listBackups,restoreBackup}=require('../tools/server-manager/restore');
const {saveBackup}=require('../tools/server-manager/backups');
const {encodeWelcome}=require('../tools/server-manager/csp-welcome');
const {findSkinPreview}=require('../tools/server-manager/skin-preview');
const CONFIG='[SERVER]\nNAME=GDSP\nTRACK=monza\nCARS=lola_t290\nMAX_CLIENTS=2\nWELCOME_MESSAGE=cfg/welcome_SERVER_00.txt\n[DATA]\nWELCOME_PATH=presets/SERVER_00/cm_welcome.txt\n';
const ENTRY='[CAR_0]\nMODEL=lola_t290\nSKIN=rouge\n\n[CAR_1]\nMODEL=lola_t290\nSKIN=bleu\n';
async function fixture(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gdsp-restore-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const root=path.join(dir,'server'),preset=path.join(root,'presets','SERVER_00'),cfg=path.join(root,'cfg'),backupRoot=path.join(dir,'backups'),publicRoot=path.join(dir,'site');
 for(const d of [preset,cfg,backupRoot,publicRoot])await fs.mkdir(d,{recursive:true});
 const welcome=encodeWelcome('Bienvenue','[SCRIPT_1]\nSCRIPT=https://gdsp.duckdns.org/csp/rolling_start.lua\n');
 await fs.writeFile(path.join(preset,'server_cfg.ini'),CONFIG);await fs.writeFile(path.join(preset,'entry_list.ini'),ENTRY);
 await fs.writeFile(path.join(preset,'cm_welcome.txt'),welcome);await fs.writeFile(path.join(cfg,'welcome_SERVER_00.txt'),welcome);
 const saved=await saveBackup({backupRoot,publicRoot,id:'local1',config:Buffer.from(CONFIG),entry:Buffer.from(ENTRY),welcome:Buffer.from(welcome)});
 return {dir,root,preset,cfg,backupRoot,publicRoot,welcome,name:saved.name};
}
async function damage(f){
 await fs.writeFile(path.join(f.preset,'server_cfg.ini'),CONFIG.replace('monza','spa'));
 await fs.writeFile(path.join(f.preset,'entry_list.ini'),'[CAR_0]\nMODEL=lola_t290\nSKIN=vert\n');
 await fs.writeFile(path.join(f.preset,'cm_welcome.txt'),'casse');await fs.writeFile(path.join(f.cfg,'welcome_SERVER_00.txt'),'casse');
}
test('restauration : INI et message CSP (scripts Lua compris) remis à l’identique, état courant sauvegardé avant',async t=>{
 const f=await fixture(t);
 const list=await listBackups(f.backupRoot,'local1');
 assert.equal(list.length,1);assert.equal(list[0].name,f.name);assert.equal(list[0].withCsp,true);
 assert.deepEqual(await listBackups(f.backupRoot,'local2'),[]);
 await damage(f);
 const result=await restoreBackup({root:f.root,backupRoot:f.backupRoot,publicRoot:f.publicRoot,id:'local1',name:f.name,confirmation:'local1'},{checkState:async()=>true});
 assert.equal(result.ok,true);assert.equal(result.withCsp,true);
 assert.equal(await fs.readFile(path.join(f.preset,'server_cfg.ini'),'utf8'),CONFIG);
 assert.equal(await fs.readFile(path.join(f.preset,'entry_list.ini'),'utf8'),ENTRY);
 assert.equal(await fs.readFile(path.join(f.preset,'cm_welcome.txt'),'utf8'),f.welcome);
 assert.equal(await fs.readFile(path.join(f.cfg,'welcome_SERVER_00.txt'),'utf8'),f.welcome);
 // L'état endommagé a été sauvegardé avant : la restauration est réversible.
 const safety=path.join(f.backupRoot,result.safetyBackup);
 assert.match(await fs.readFile(path.join(safety,'server_cfg.ini'),'utf8'),/TRACK=spa/);
 assert.equal(await fs.readFile(path.join(safety,'cm_welcome.txt'),'utf8'),'casse');
 await assert.rejects(fs.access(path.join(f.backupRoot,'local1.pending')));
 assert.equal((await listBackups(f.backupRoot,'local1')).length,2);
});
test('restauration refusée sans rien écrire : confirmation, CM ouvert, lancement en attente, nom forgé',async t=>{
 const f=await fixture(t);await damage(f);
 const args={root:f.root,backupRoot:f.backupRoot,publicRoot:f.publicRoot,id:'local1',name:f.name,confirmation:'local1'};
 await assert.rejects(restoreBackup({...args,confirmation:'local2'},{checkState:async()=>true}),/Confirmation/);
 await assert.rejects(restoreBackup(args,{checkState:async()=>false}),/Ferme Content Manager/);
 await assert.rejects(restoreBackup({...args,name:'../'+f.name},{checkState:async()=>true}),/introuvable/);
 await assert.rejects(restoreBackup({...args,name:f.name.replace('local1','local2')},{checkState:async()=>true}),/introuvable/);
 await fs.mkdir(path.join(f.backupRoot,'local1.start-pending'));
 await assert.rejects(restoreBackup(args,{checkState:async()=>true}),/lancement précédent/);
 assert.match(await fs.readFile(path.join(f.preset,'server_cfg.ini'),'utf8'),/TRACK=spa/);
 await assert.rejects(fs.access(path.join(f.backupRoot,'local1.pending')),'le verrou est rendu');
});
test('restauration après une écriture interrompue : le marqueur .pending est levé une fois les fichiers vérifiés',async t=>{
 const f=await fixture(t);await damage(f);
 await fs.mkdir(path.join(f.backupRoot,'local1.pending'));await fs.writeFile(path.join(f.backupRoot,'local1.pending','backup.txt'),f.name+'\n');
 await restoreBackup({root:f.root,backupRoot:f.backupRoot,publicRoot:f.publicRoot,id:'local1',name:f.name,confirmation:'local1'},{checkState:async()=>true});
 await assert.rejects(fs.access(path.join(f.backupRoot,'local1.pending')));
 assert.equal(await fs.readFile(path.join(f.preset,'server_cfg.ini'),'utf8'),CONFIG);
});
test('vignettes de skins : première racine qui a la vignette, identifiants stricts, sans vignette = null',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gdsp-skin-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const a=path.join(dir,'a'),b=path.join(dir,'b');
 await fs.mkdir(path.join(a,'cars','lola_t290','skins','rouge'),{recursive:true});
 await fs.mkdir(path.join(b,'cars','lola_t290','skins','rouge'),{recursive:true});
 await fs.writeFile(path.join(b,'cars','lola_t290','skins','rouge','preview.jpg'),'JPEG');
 const found=await findSkinPreview([a,b],'lola_t290','rouge');
 assert.equal(found.type,'image/jpeg');assert.equal(found.file,await fs.realpath(path.join(b,'cars','lola_t290','skins','rouge','preview.jpg')));
 assert.equal(await findSkinPreview([a],'lola_t290','rouge'),null);
 assert.equal(await findSkinPreview([a,b],'../lola_t290','rouge'),null);
 assert.equal(await findSkinPreview([a,b],'lola_t290','..'),null);
});
test('éditeur : vignette de skin affichée par place, pointant sur la route admin',()=>{
 const vm=require('node:vm'),sandbox={window:{}};
 vm.runInNewContext(require('node:fs').readFileSync(path.join(__dirname,'../assets/server-manager-editor.js'),'utf8'),sandbox);
 const editor=sandbox.window.gdspServerEditor;
 const html=editor.render({id:'local1',revision:'r',entryRevision:'e',settings:{SERVER:{CARS:'lola_t290',TRACK:'monza'}},extra:{sessions:{},weather:{}},slots:[{id:0,model:'lola_t290',skin:'rouge vif'}]},{cars:[{id:'lola_t290',skins:['rouge vif']}],tracks:[]},null);
 assert.match(html,/data-cm-skin-thumb="0"/);
 assert.match(html,/\/api\/server-manager\/skin-preview\?car=lola_t290&amp;skin=rouge%20vif/);
});
