'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
test('nom GDSP : Gentlemen Drivers Project sur le site, mobile, fiches et métadonnées',()=>{
  for(const file of ['site.js','seo.js','app.js','index.html','mobile/mobile.js','mobile/index.html','mobile/manifest.webmanifest','commission.html','live-timing.html','telemetry.html']){
    const content=read(file);
    assert.doesNotMatch(content,/Gentleman(?:\s+|\s*&nbsp;\s*|<br\s*\/?\s*>)Drivers(?:\s+|\s*&nbsp;\s*|<br\s*\/?\s*>)Project/i,file);
    assert.match(content,/Gentlemen(?:\s+|\s*&nbsp;\s*|<br\s*\/?\s*>)Drivers(?:\s+|\s*&nbsp;\s*|<br\s*\/?\s*>)Project/i,file);
  }
  const seo=require('../seo');
  assert.match(seo.homeContent([]),/Gentlemen Drivers Project/);
  assert.match(seo.eventContent({name:'Course',data:{}}),/organisé par Gentlemen Drivers Project/);
  assert.equal(JSON.parse(read('mobile/manifest.webmanifest')).name,'GDSP · Gentlemen Drivers Project');
  assert.match(read('site.js'),/l’esprit gentleman driver/i,'le terme générique reste correct au singulier');
});
test('Live et télémétrie : même logo que l’accueil du site',()=>{
  const logo=/<img[^>]*src="(\/assets\/logo\.png)"/;
  for(const file of ['live-timing.html','telemetry.html'])assert.equal(read(file).match(logo)?.[1],read('index.html').match(logo)?.[1],file);
});
