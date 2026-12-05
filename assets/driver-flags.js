/* Drapeaux de nationalité des pilotes (partagé site PC / mobile).
 * Source : saisie administrateur par événement, `data.driverNationalities[driverId] = 'FR'`
 * (code ISO 3166-1 alpha-2). Les résultats Assetto Corsa / AssettoHosting ne transportent
 * aucune nationalité : rien n'est deviné, un pilote sans saisie n'a pas de drapeau.
 * Les images viennent du dossier local assets/flags (Twemoji), jamais d'un CDN. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.GDSPDriverFlags=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  // Même liste que `eventFlagCodes` dans site.js (test de parité : tests/driver-flags.test.js).
  const codes=new Set('AC AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CP CQ CR CU CV CW CX CY CZ DE DG DJ DK DM DO DZ EA EC EE EG EH ER ES ET EU FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU IC ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TA TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM UN US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'.split(' '));
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  // Normalise une saisie (ou une valeur stockée) en code pays valide, sinon ''.
  function normalize(value){
    if(typeof value!=='string')return '';
    const code=value.trim().toUpperCase();
    return /^[A-Z]{2}$/.test(code)&&codes.has(code)?code:'';
  }
  // Nom du pays en français (Intl disponible navigateurs récents et Node >= 12).
  function label(code){
    const c=normalize(code);
    if(!c)return '';
    try{return new Intl.DisplayNames(['fr'],{type:'region'}).of(c)||c;}catch(_){return c;}
  }
  // Chemin du SVG local (toujours /assets/flags/<cc>.svg, jamais externe).
  function src(code){
    const c=normalize(code);
    return c?'/assets/flags/'+c.toLowerCase()+'.svg':'';
  }
  // <img> du drapeau, ou '' si le code est invalide / absent.
  function img(value,options){
    const c=normalize(value);
    if(!c)return '';
    const name=label(c),large=!!(options&&options.large);
    return '<img class="driver-flag'+(large?' large':'')+'" src="'+src(c)+'" alt="'+esc('Drapeau : '+name)+'" title="'+esc(name)+'" loading="lazy">';
  }
  // Annuaire global (serveur /api/global-drivers) : { id: { name?, nationality } }.
  // Garde uniquement les entrées valides (code pays à deux lettres de la liste).
  function sanitizeRegistry(map){
    const out={};
    for(const [id,entry] of Object.entries(map&&typeof map==='object'&&!Array.isArray(map)?map:{})){
      if(typeof id!=='string'||!id||id.length>120||!entry||typeof entry!=='object'||Array.isArray(entry))continue;
      const code=normalize(entry.nationality);
      if(!code)continue;
      out[id]={nationality:code};
      if(typeof entry.name==='string'&&entry.name.trim())out[id].name=entry.name.trim().slice(0,120);
    }
    return out;
  }
  return {codes,normalize,label,src,img,sanitizeRegistry};
});
