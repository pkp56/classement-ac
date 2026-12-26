/* Thème d'un événement tiré de son affiche.
 *
 * data.eventTheme = { enabled, ink, accent, red, paper, font }
 *   ink    : fond sombre (bandeau, en-têtes)      accent : couleur vive (repères, flèches)
 *   red    : couleur forte (badges, boutons)      paper  : fond clair des cartes
 *   font   : 'gdsp' | 'italic' | 'racing' | 'slab'
 * Les couleurs sont proposées à partir de l'affiche (extractPalette), puis
 * corrigées pour rester lisibles (contraste WCAG ≥ 4,5 pour le texte).
 */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.GDSPEventTheme=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const HEX=/^#[0-9a-f]{6}$/i;
  const FONTS={
    gdsp:{label:'GDSP (condensée)',css:"'GDSP Barlow',Impact,'Arial Narrow',sans-serif",style:'normal'},
    italic:{label:'Rétro italique',css:"'GDSP Barlow Italic','GDSP Barlow',Impact,'Arial Narrow',sans-serif",style:'italic'},
    racing:{label:'Course années 70',css:"'GDSP Racing',Impact,'Arial Narrow',sans-serif",style:'normal'},
    slab:{label:'Affiche à empattements',css:"'GDSP Slab',Rockwell,Georgia,serif",style:'normal'}
  };
  const DEFAULT={ink:'#102a32',accent:'#d7a347',red:'#9c3021',paper:'#f8f2e4'};
  const rgb=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16));
  const hex=c=>'#'+c.map(v=>Math.max(0,Math.min(255,Math.round(v))).toString(16).padStart(2,'0')).join('');
  function lum(h){const c=rgb(h).map(v=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);});return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2];}
  function contrast(a,b){const x=lum(a),y=lum(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);}
  function toHsl([r,g,b]){r/=255;g/=255;b/=255;const mx=Math.max(r,g,b),mn=Math.min(r,g,b),l=(mx+mn)/2;let h=0,s=0;if(mx!==mn){const d=mx-mn;s=l>0.5?d/(2-mx-mn):d/(mx+mn);h=mx===r?(g-b)/d+(g<b?6:0):mx===g?(b-r)/d+2:(r-g)/d+4;h/=6;}return [h,s,l];}
  function fromHsl([h,s,l]){if(!s)return [l*255,l*255,l*255];const q=l<0.5?l*(1+s):l+s-l*s,p=2*l-q;const f=t=>{if(t<0)t+=1;if(t>1)t-=1;return t<1/6?p+(q-p)*6*t:t<1/2?q:t<2/3?p+(q-p)*(2/3-t)*6:p;};return [f(h+1/3)*255,f(h)*255,f(h-1/3)*255];}
  /** Fonce (ou éclaircit) fg jusqu'au contraste voulu sur bg. */
  function ensureContrast(fg,bg,min){
    if(!HEX.test(fg)||!HEX.test(bg))return fg;
    let [h,s,l]=toHsl(rgb(fg));const darker=lum(bg)>0.4;
    for(let i=0;i<40&&contrast(hex(fromHsl([h,s,l])),bg)<min;i++)l=darker?Math.max(0,l-0.025):Math.min(1,l+0.025);
    return hex(fromHsl([h,s,l]));
  }
  /**
   * Couleurs dominantes d'une image (pixels RGBA, ex. getImageData().data).
   * Regroupe par cases de 32 niveaux, garde les teintes fréquentes et distinctes.
   */
  function extractPalette(pixels){
    const buckets=new Map();
    for(let i=0;i+3<pixels.length;i+=16){// 1 pixel sur 4
      if(pixels[i+3]<200)continue;
      const k=(pixels[i]>>5)<<6|(pixels[i+1]>>5)<<3|(pixels[i+2]>>5);
      const b=buckets.get(k)||{n:0,r:0,g:0,b:0};b.n++;b.r+=pixels[i];b.g+=pixels[i+1];b.b+=pixels[i+2];buckets.set(k,b);
    }
    const colors=[...buckets.values()].filter(b=>b.n>3).sort((a,b)=>b.n-a.n).slice(0,40).map(b=>{const c=[b.r/b.n,b.g/b.n,b.b/b.n];return {hex:hex(c),n:b.n,hsl:toHsl(c)};});
    if(!colors.length)return {...DEFAULT};
    const pick=(list,score)=>list.slice().sort((a,b)=>score(b)-score(a))[0];
    const dark=pick(colors.filter(c=>c.hsl[2]<0.32),c=>c.n*(1+c.hsl[1]))||pick(colors,c=>-c.hsl[2]);
    const light=pick(colors.filter(c=>c.hsl[2]>0.72),c=>c.n*(1.2-c.hsl[1]))||pick(colors,c=>c.hsl[2]);
    const vivid=colors.filter(c=>c.hsl[1]>0.35&&c.hsl[2]>0.2&&c.hsl[2]<0.75);
    // Couleur forte : la teinte vive la plus présente et la plus profonde (texte blanc dessus).
    const deep=vivid.filter(c=>c.hsl[2]<0.6),deepStrong=deep.filter(c=>c.hsl[1]>0.55);
    const red=pick(deepStrong.length?deepStrong:deep,c=>c.n*c.hsl[1]*(1-c.hsl[2]))||{hex:'#9c3021',hsl:toHsl(rgb('#9c3021'))};
    // Couleur vive : une autre teinte franche, plutôt lumineuse (filets, repères sur le bandeau).
    const far=c=>{const d=Math.abs(c.hsl[0]-red.hsl[0]);return Math.min(d,1-d)>0.03||c.hsl[2]-red.hsl[2]>0.15;};
    const others=vivid.filter(far),strong=others.filter(c=>c.hsl[1]>0.55&&c.hsl[2]>0.4&&c.hsl[2]<0.72);
    const accent=pick(strong.length?strong:others,c=>c.n*c.hsl[1]*c.hsl[2])||{hex:DEFAULT.accent};
    const n=normalizeTheme({ink:dark.hex,accent:accent.hex,red:red.hex,paper:light.hex});
    return {enabled:true,ink:n.ink,accent:n.accent,red:n.red,paper:n.paper,font:'gdsp'};
  }
  /** Thème nettoyé et lisible, ou null si désactivé / invalide. */
  function normalizeTheme(raw){
    if(!raw||typeof raw!=='object'||raw.enabled===false)return null;
    const t={};
    for(const k of ['ink','accent','red','paper'])t[k]=HEX.test(String(raw[k]||''))?String(raw[k]).toLowerCase():DEFAULT[k];
    // Fond clair vraiment clair, fond sombre vraiment sombre.
    {const [h,s,l]=toHsl(rgb(t.paper));if(l<0.9||s>0.55)t.paper=hex(fromHsl([h,Math.min(s,0.55),Math.max(l,0.92)]));}
    t.ink=ensureContrast(t.ink,t.paper,7);
    t.red=ensureContrast(t.red,'#ffffff',4.5);
    t.accentOnInk=ensureContrast(t.accent,t.ink,4.5);
    t.accentOnPaper=ensureContrast(t.accent,t.paper,3);
    t.font=FONTS[raw.font]?raw.font:'gdsp';
    return t;
  }
  /** Déclarations CSS (variables) à poser sur le conteneur de la page. */
  function cssVars(raw){
    const t=normalizeTheme(raw);if(!t)return '';
    const f=FONTS[t.font];
    return `--t-ink:${t.ink};--t-accent:${t.accentOnInk};--t-accent-paper:${t.accentOnPaper};--t-red:${t.red};--t-paper:${t.paper};--t-font:${f.css};--t-font-style:${f.style}`;
  }
  return {FONTS,DEFAULT,contrast,ensureContrast,extractPalette,normalizeTheme,cssVars};
});
