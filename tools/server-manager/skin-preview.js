'use strict';
// Vignette d'un skin installé : content/cars/<voiture>/skins/<skin>/preview.jpg
// (ou .png). Aucun lien symbolique suivi, identifiants stricts, 4 Mo maximum.
const fs=require('node:fs/promises');
const path=require('node:path');
const {isValidFolderName}=require('./inventory');
const PREVIEWS=[['preview.jpg','image/jpeg'],['preview.png','image/png']];
const MAX=4*1024*1024;
function inside(parent,child){const rel=path.relative(parent,child);return rel!==''&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel);}
async function plainDir(p){const st=await fs.lstat(p).catch(()=>null);return Boolean(st&&st.isDirectory()&&!st.isSymbolicLink());}
// Première racine (ordre de priorité) qui contient la vignette.
async function findSkinPreview(roots,car,skin){
 if(!isValidFolderName(String(car||''))||!isValidFolderName(String(skin||'')))return null;
 for(const configured of roots||[]){
  if(typeof configured!=='string'||!path.isAbsolute(configured))continue;
  let root;try{root=await fs.realpath(configured);}catch(_){continue;}
  const parts=[path.join(root,'cars'),path.join(root,'cars',car),path.join(root,'cars',car,'skins'),path.join(root,'cars',car,'skins',skin)];
  let ok=true;for(const p of parts)if(!(await plainDir(p))){ok=false;break;}
  if(!ok)continue;
  for(const [name,type] of PREVIEWS){
   const file=path.join(parts[3],name),st=await fs.lstat(file).catch(()=>null);
   if(!st||!st.isFile()||st.isSymbolicLink()||st.size<1||st.size>MAX)continue;
   const real=await fs.realpath(file);
   if(!inside(root,real))continue;
   return {file:real,type,size:st.size};
  }
 }
 return null;
}
module.exports={findSkinPreview,MAX};
