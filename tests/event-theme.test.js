'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const T=require('../assets/event-theme.js');
const root=path.join(__dirname,'..');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');

// Image synthétique : 60 % bleu nuit, 25 % crème, 10 % orange, 5 % rouge.
function pixels(){
  const parts=[[[14,32,58],60],[[240,228,200],25],[[230,140,40],10],[[190,30,30],5]],out=[];
  for(const [[r,g,b],n] of parts)for(let i=0;i<n*40;i++)out.push(r,g,b,255);
  return Uint8ClampedArray.from(out);
}

test('extractPalette tire fond sombre, fond clair et deux couleurs vives de l’affiche',()=>{
  const p=T.extractPalette(pixels());
  assert.equal(p.enabled,true);
  assert.ok(T.contrast(p.ink,'#ffffff')>7,'fond sombre bien sombre');
  assert.ok(T.contrast(p.paper,'#000000')>12,'fond clair bien clair');
  const hue=h=>{const [r,g,b]=[1,3,5].map(i=>parseInt(h.slice(i,i+2),16));return r>g&&g>b&&g>r*0.35?'orange':r>g*2&&r>b*2?'rouge':'autre';};
  assert.deepEqual([hue(p.red),hue(p.accent)].sort(),['orange','rouge'],'les deux teintes vives de l’affiche : '+p.red+' '+p.accent);
  assert.ok(T.contrast(p.red,'#ffffff')>=4.5,'texte blanc lisible sur la couleur forte');
});

test('normalizeTheme corrige les couleurs illisibles et rejette les valeurs invalides',()=>{
  assert.equal(T.normalizeTheme(null),null);
  assert.equal(T.normalizeTheme({enabled:false,ink:'#000000'}),null);
  const t=T.normalizeTheme({ink:'#8899aa',accent:'#204060',red:'#ffcccc',paper:'#777777',font:'nope'});
  assert.ok(T.contrast(t.ink,t.paper)>=7,'texte sombre sur fond clair');
  assert.ok(T.contrast(t.red,'#ffffff')>=4.5,'texte blanc sur couleur forte');
  assert.ok(T.contrast(t.accentOnInk,t.ink)>=4.5,'accent lisible sur le bandeau');
  assert.equal(t.font,'gdsp');
  const bad=T.normalizeTheme({ink:'red;}body{display:none',accent:'url(x)'});
  assert.equal(bad.ink,T.DEFAULT.ink);
  assert.ok(!/[;{}]/.test(T.cssVars({ink:'red;}body{display:none'}).replace(/;--t-/g,'').replace(/;$/,'')),'pas d’injection CSS');
});

test('cssVars donne les variables et la police choisie',()=>{
  const css=T.cssVars({enabled:true,ink:'#102a32',accent:'#d7a347',red:'#9c3021',paper:'#f8f2e4',font:'racing'});
  assert.match(css,/--t-ink:#[0-9a-f]{6}/);
  assert.match(css,/--t-font:'GDSP Racing'/);
  assert.match(T.cssVars({font:'italic'}),/--t-font-style:italic/);
  assert.equal(T.cssVars({enabled:false}),'');
});

test('les polices proposées sont auto-hébergées avec leur licence',()=>{
  for(const f of ['barlow-condensed-800-italic.woff2','racing-sans-one.woff2','alfa-slab-one.woff2','OFL-racing-sans-one.txt','OFL-alfa-slab-one.txt'])
    assert.ok(fs.existsSync(path.join(root,'assets/fonts',f)),f);
  for(const css of [read('assets/site.css'),read('mobile/mobile.css')]){
    for(const fam of ['GDSP Barlow Italic','GDSP Racing','GDSP Slab'])assert.ok(css.includes(`font-family:'${fam}'`),fam);
    assert.match(css,/body\.ev-themed/);
  }
});

test('le thème est chargé, enregistré et appliqué sur PC et appli',()=>{
  const site=read('site.js'),admin=read('assets/site-admin.js'),mobile=read('mobile/mobile.js');
  assert.match(read('index.html'),/event-theme\.js\?v=1/);
  assert.match(read('mobile/index.html'),/event-theme\.js\?v=1/);
  assert.match(read('mobile/sw.js'),/'\/assets\/event-theme\.js\?v=1'/);
  assert.match(site,/for\(const key of \['eventTheme',/,'clé conservée par saveRemote');
  assert.match(site,/function applyEventTheme\(\)/);
  assert.match(site,/applyEventTheme\(\);/);
  assert.match(mobile,/applyEventTheme\(themedEvent\)/);
  assert.match(admin,/function renderEventThemeEditor\(slug\)/);
  assert.match(admin,/renderEventThemeEditor\(currentSlug\)/);
  assert.match(admin,/Revenir au thème GDSP/);
  assert.match(admin,/data\.eventTheme=theme/);
});
