'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {once}=require('node:events');
const express=require('express');
const {mountSetups,cleanName}=require('../tools/lib/setups');
const src=fs.readFileSync(path.join(__dirname,'..','assets','site-admin.js'),'utf8');
const {briefingSetupLines,addBriefingSetup}=new Function(src.slice(src.indexOf('function briefingSetupLines('),src.indexOf('// Le fichier d\'abord'))+';return {briefingSetupLines,addBriefingSetup};')();
const INI='[FUEL]\r\nVALUE=30\r\n\r\n[PRESSURE_LF]\r\nVALUE=24\r\n';

test('setups : envoi réservé à l’admin, contrôlé, puis téléchargement public',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'setups-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let admin=true;const app=express();mountSetups(app,{dir,verifyAdmin:async()=>admin});
  const server=app.listen(0);await once(server,'listening');t.after(()=>server.close());
  const B=`http://127.0.0.1:${server.address().port}`,send=(name,body)=>fetch(`${B}/api/admin/setups?name=${encodeURIComponent(name)}`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body});
  const r=await send('Skoda été – Horsma (sec).ini',INI),j=await r.json();
  assert.equal(r.status,201);assert.match(j.path,/^\/api\/setups\/[0-9a-f]{12}-[A-Za-z0-9%._-]+\.ini$/);
  assert.equal((await (await send('Skoda été – Horsma (sec).ini',INI)).json()).path,j.path,'même fichier, même adresse');
  const got=await fetch(B+j.path);assert.equal(await got.text(),INI);
  assert.match(got.headers.get('content-disposition'),/^attachment; filename="Skoda ete - Horsma -sec\.ini"/);assert.equal(got.headers.get('x-content-type-options'),'nosniff');
  assert.equal((await send('pack.zip',Buffer.from([0x50,0x4b,3,4,1,2]))).status,201);
  for(const [n,b] of [['a.exe',INI],['a.ini','<html>'],['a.ini',''],['a.zip','pas un zip'],['a.ini',INI+'x'.repeat(300000)]])assert.equal((await send(n,b)).status,400,n);
  assert.equal((await send('gros.zip',Buffer.alloc(6*1024*1024,1))).status,413);
  for(const n of ['..%2f..%2fpackage.json','x.ini','000000000000-absent.ini'])assert.equal((await fetch(B+'/api/setups/'+n)).status,404,n);
  admin=false;assert.equal((await send('b.ini',INI)).status,401);
  assert.equal(cleanName('..\\..\\é.INI'),'e.ini');assert.equal(cleanName('sans extension'),null);
});

test('briefing : le setup se place au bout de la ligne du circuit choisi',()=>{
  const text="Présentation\n1 - Jeudi 07/01 - Horsma Club 🇫🇮  \n2 - Jeudi 14/01 - Vake\n\nQualifications - 15 mins Circuit :\nCircuit : 1 - Monza <https://www.overtake.gg/downloads/monza.1/>";
  assert.deepEqual(briefingSetupLines(text),[{index:1,label:'1 - Jeudi 07/01 - Horsma Club 🇫🇮'},{index:2,label:'2 - Jeudi 14/01 - Vake'},{index:5,label:'Circuit : 1 - Monza'}]);
  assert.equal(briefingSetupLines('Monza\n\nSpa').length,2,'aucune liste : toutes les lignes');
  const out=addBriefingSetup(text,1,'https://site.test/api/setups/a.ini').split('\n');
  assert.equal(out[1],'1 - Jeudi 07/01 - Horsma Club 🇫🇮 [Setup] <https://site.test/api/setups/a.ini>');assert.equal(out[2],text.split('\n')[2]);
  assert.equal(addBriefingSetup('A',-1,'u'),'A\n[Setup] <u>');assert.equal(addBriefingSetup('',-1,'u'),'[Setup] <u>');
});
