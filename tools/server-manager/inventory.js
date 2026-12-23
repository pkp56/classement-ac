'use strict';
// Inventaire local : aucun téléchargement ni modification de contenu.
const fs=require('node:fs/promises');
const path=require('node:path');
const LIMIT=5000;
function isValidFolderName(name){
  return typeof name==='string'&&name.length>=1&&name.length<=120&&name!=='.'&&name!=='..'&&!name.includes('..')&&name===name.trim()&&/^[a-zA-Z0-9_. -]+$/.test(name);
}
async function directories(parent){
 let items;
 try{items=await fs.readdir(parent,{withFileTypes:true});}
 catch(e){if(e.code==='ENOENT')return [];throw e;}
 return items.filter(e=>e.isDirectory()&&!e.isSymbolicLink()&&isValidFolderName(e.name)).map(e=>e.name).sort((a,b)=>a.localeCompare(b,'fr')).slice(0,LIMIT);
}
async function directory(parent,name){
 const p=path.join(parent,name);
 try{const s=await fs.lstat(p);return s.isDirectory()&&!s.isSymbolicLink()?p:null;}
 catch(e){if(e.code==='ENOENT')return null;throw e;}
}
// Mods rangés sur un autre disque : jonctions suivies seulement vers `linkRoots`.
async function linkedDirectories(parent,kind,linkRoots){
 const homes=[];
 for(const r of linkRoots){const dir=await fs.realpath(path.join(r,kind)).catch(()=>null);if(dir)homes.push(dir);}
 if(!homes.length)return new Map();
 const out=new Map();
 for(const e of await fs.readdir(parent,{withFileTypes:true})){
  if(!e.isSymbolicLink()||!isValidFolderName(e.name))continue;
  const real=await fs.realpath(path.join(parent,e.name)).catch(()=>null);
  if(real&&homes.some(h=>path.relative(path.join(h,e.name),real)===''))out.set(e.name,real);
 }
 return out;
}
async function scan(contentRoot,requireBoth=false,linkRoots=[]){
 if(typeof contentRoot!=='string'||!path.isAbsolute(contentRoot))throw new Error('Chemin contenu non configuré');
 const root=await fs.realpath(contentRoot),carsRoot=await directory(root,'cars'),tracksRoot=await directory(root,'tracks');
 if(requireBoth&&(!carsRoot||!tracksRoot))throw new Error('Dossiers cars ou tracks indisponibles dans le contenu complémentaire');
 const cars=[];
 if(carsRoot){
  const links=await linkedDirectories(carsRoot,'cars',linkRoots);
  for(const id of [...await directories(carsRoot),...links.keys()]){
    const carDir=links.get(id)||await directory(carsRoot,id);if(!carDir)continue;
    const skinsDir=await directory(carDir,'skins');
    cars.push({id,skins:skinsDir?await directories(skinsDir):[]});
  }
 }
 const tracks=[];
 if(tracksRoot){
  const links=await linkedDirectories(tracksRoot,'tracks',linkRoots);
  for(const id of [...await directories(tracksRoot),...links.keys()]){
    const trackDir=links.get(id)||await directory(tracksRoot,id);if(!trackDir)continue;
    // Un layout est retenu seulement quand son fichier modèles existe. Les
    // autres dossiers (textures, data, ui...) ne sont pas des configurations.
    const entries=await fs.readdir(trackDir,{withFileTypes:true});
    const layouts=entries.filter(e=>e.isFile()&&!e.isSymbolicLink()&&/^models_[a-zA-Z0-9_. -]+\.ini$/i.test(e.name))
      .map(e=>e.name.slice(7,-4)).filter(isValidFolderName).sort((a,b)=>a.localeCompare(b,'fr'));
    tracks.push({id,layouts:[...new Set(layouts)]});
  }
 }
 return {cars,tracks};
}
function mergeScans(scanList){
 const carMap=new Map(),trackMap=new Map();
 for(const part of scanList){
   for(const item of part.cars){
     const prior=carMap.get(item.id);
     if(prior)prior.skins=[...new Set([...prior.skins,...item.skins])].sort((x,y)=>x.localeCompare(y,'fr'));
     else carMap.set(item.id,{...item,skins:[...item.skins]});
   }
   for(const item of part.tracks){
     const prior=trackMap.get(item.id);
     if(prior)prior.layouts=[...new Set([...prior.layouts,...item.layouts])].sort((x,y)=>x.localeCompare(y,'fr'));
     else trackMap.set(item.id,{...item,layouts:[...item.layouts]});
   }
 }
 return {
   cars:[...carMap.values()].sort((x,y)=>x.id.localeCompare(y.id,'fr')),
   tracks:[...trackMap.values()].sort((x,y)=>x.id.localeCompare(y.id,'fr'))
 };
}
async function inventory(contentRoot,extraRoot='',optionalRoots=[],linkRoots=[]){
 const parts=[await scan(contentRoot,false,linkRoots)];
 if(extraRoot){
   for(const r of String(extraRoot).split(';').map(s=>s.trim()).filter(Boolean)){
     parts.push(await scan(r,true));
   }
 }
 if(Array.isArray(optionalRoots)){
   for(const r of optionalRoots){
     if(typeof r!=='string'||!path.isAbsolute(r))continue;
     try{parts.push(await scan(r,false));}catch(_){/* racine optionnelle absente : ignorée */}
   }
 }
 return parts.length===1&&!linkRoots.length?parts[0]:mergeScans(parts);
}
module.exports={inventory,isValidFolderName};
