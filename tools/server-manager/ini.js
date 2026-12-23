'use strict';
// Content Manager peut encoder ses options CSP dans le circuit
// (csp/<version>/../<circuit>) : retrouve l'identifiant réel, null si ambigu.
function isSafeIdentifier(v){
  return typeof v==='string'&&v.length>=1&&v.length<=120&&v!=='.'&&v!=='..'&&!v.includes('..')&&v===v.trim()&&/^[a-zA-Z0-9_. -]+$/.test(v);
}
function trackParts(raw){
  if(isSafeIdentifier(raw))return {prefix:'',id:raw};
  const match=raw.match(/^(csp\/\d+\/\.\.\/(?:[a-zA-Z0-9_-]+\/\.\.\/)?)([a-zA-Z0-9_. -]+)$/);
  if(match&&isSafeIdentifier(match[2]))return {prefix:match[1],id:match[2]};
  return null;
}
module.exports={trackParts};
