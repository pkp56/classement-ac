'use strict';
// Liste blanche des fichiers que le site sert depuis le dossier du dépôt.
// Tout le reste (notes internes, sauvegardes, exports, fichiers posés à la main
// sur le PC, code serveur) répond 404, même si un nouveau fichier apparaît.
// Ajouter ici un dossier ou un fichier racine quand une page en a besoin.
const PUBLIC_DIRS=['assets','mobile','race-control','csp','docs','maquette-circuit'];
const PUBLIC_ROOT_FILE=/^\/(?:[a-z0-9-]+\.html|site\.js|patches-v\d+\.js|hero-gdsp\.(?:jpg|webp)|intro\.(?:jpg|webp|png))$/i;
const PUBLIC_DATA_FILE=/^\/data\/(?:data|circuits|championship)\.json$/i;
const PUBLIC_EXT=/\.(?:html|js|css|json|png|jpe?g|webp|gif|svg|ico|pdf|lua|webmanifest|woff2?)$/i;

function isPublicFile(urlPath){
  let p;
  try{p=decodeURIComponent(String(urlPath||'')).replace(/\\/g,'/')}catch(_){return false}
  if(!p.startsWith('/')||p.includes('\0'))return false;
  const parts=p.split('/').slice(1);
  // Pas de remontée, pas de fichiers ou dossiers cachés.
  if(parts.some(s=>s==='..'||s.startsWith('.')))return false;
  if(parts.length===1&&PUBLIC_DIRS.includes(parts[0]))return true; // /mobile → redirection vers /mobile/
  if(p.endsWith('/'))return PUBLIC_DIRS.includes(parts[0])&&parts.length===2; // index d'un dossier public (ex. /mobile/)
  if(!PUBLIC_EXT.test(p))return false;
  if(PUBLIC_ROOT_FILE.test(p)||PUBLIC_DATA_FILE.test(p))return true;
  return parts.length>1&&PUBLIC_DIRS.includes(parts[0]);
}
module.exports={isPublicFile,PUBLIC_DIRS};
