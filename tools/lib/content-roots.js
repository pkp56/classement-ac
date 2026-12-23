'use strict';
// Source unique des dossiers `content` d'Assetto Corsa lus côté serveurs CM :
// inventaire, aperçu, enregistrement, mods manquants, carte du live et stands.
// Aucun chemin ne vient d'une requête HTTP.
//
// - principal : GDSP_AC_CONTENT_ROOT, sinon `content` à côté de GDSP_AC_SERVER_ROOT ;
// - complémentaires : GDSP_AC_EXTRA_CONTENT_ROOT, liste séparée par `;`. Une
//   racine configurée mais absente rend l'inventaire indisponible ;
// - facultatifs : AC_CONTENT_ROOTS, seulement s'il est renseigné, ignorés
//   s'ils sont absents du PC. Sans cette variable, le catalogue des
//   événements (tools/lib/local-mods.js) garde ses propres chemins par défaut
//   (Steam, D:\content, E:\content) : la gestion CM n'en ajoute aucun.
const path=require('node:path');
function splitList(value){return String(value||'').split(';').map(s=>s.trim()).filter(Boolean);}
function sameKey(p){const r=path.resolve(p);return process.platform==='win32'?r.toLowerCase():r;}
function unique(list){
  const seen=new Set(),out=[];
  for(const p of list){if(!p||!path.isAbsolute(p))continue;const k=sameKey(p);if(seen.has(k))continue;seen.add(k);out.push(p);}
  return out;
}
function contentRoots(env=process.env){
  const serverRoot=String(env.GDSP_AC_SERVER_ROOT||'').trim();
  const configured=String(env.GDSP_AC_CONTENT_ROOT||'').trim();
  const primary=configured||(serverRoot&&path.isAbsolute(serverRoot)?path.join(serverRoot,'..','content'):'');
  return {
    primary:path.isAbsolute(primary)?primary:'',
    extra:splitList(env.GDSP_AC_EXTRA_CONTENT_ROOT),
    optional:env.AC_CONTENT_ROOTS?splitList(env.AC_CONTENT_ROOTS).filter(p=>path.isAbsolute(p)):[]
  };
}
// Toutes les racines, dédoublonnées, dans l'ordre de priorité (mods manquants).
function allContentRoots(env=process.env){
  const {primary,extra,optional}=contentRoots(env);
  return unique([primary,...extra,...optional]);
}
// Racines où un circuit doit être trouvé de façon univoque (carte du live,
// stands) : principal et complémentaires, chaque élément de la liste séparé.
function trackContentRoots(env=process.env){
  const {primary,extra}=contentRoots(env);
  return unique([primary,...extra]);
}
// Dossiers où un mod peut être installé : ceux de la gestion CM et ceux du catalogue
// des événements (Steam, D:\content, E:\content par défaut). Une jonction du dossier
// principal n'est suivie que vers l'un d'eux. Les dossiers absents sont ignorés à l'usage.
function modStorageRoots(env=process.env){
  return unique([...allContentRoots(env),...require('./local-mods').configuredRoots(env)]);
}
module.exports={contentRoots,allContentRoots,modStorageRoots,trackContentRoots,splitList};
