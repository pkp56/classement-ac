'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {once}=require('node:events');
const {mountJsonBodyLimits}=require('../tools/lib/json-body-limits');

test('données événement : 20 Mio, autres API : 10 Mio',async t=>{
  const app=express();
  mountJsonBodyLimits(app);
  app.use((req,res)=>res.json({length:req.body.galleryImages[0].src.length}));
  app.use((err,req,res,next)=>res.status(err.status||500).json({error:err.type}));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  const body=n=>JSON.stringify({galleryImages:[{src:'a'.repeat(n)}]});
  const send=(path,method,payload)=>fetch(base+path,{method,headers:{'content-type':'application/json'},body:payload});
  const medium=body(11*1024*1024),tooLarge=body(20*1024*1024);
  for(const [path,method] of [['/api/events/cup/data','POST'],['/api/events/cup','PUT'],['/api/events','POST'],['/api/save-championship','POST']]){
    const res=await send(path,method,medium);assert.equal(res.status,200,method+' '+path);assert.equal((await res.json()).length,11*1024*1024);
  }
  let res=await send('/api/events/cup/data','POST',tooLarge);assert.equal(res.status,413);
  for(const [path,method] of [['/api/other','POST'],['/api/events/cup/ah-link','POST'],['/api/events/cup','POST']]){
    res=await send(path,method,medium);assert.equal(res.status,413,method+' '+path);
  }
});

test('appel non authentifié : plafond public, même sur les routes événement',async t=>{
  const app=express();
  mountJsonBodyLimits(app,{trusted:req=>req.headers.authorization==='Bearer ok'});
  app.use((req,res)=>res.json({length:req.body.galleryImages[0].src.length}));
  app.use((err,req,res,next)=>res.status(err.status||500).json({error:err.type}));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  const body=n=>JSON.stringify({galleryImages:[{src:'a'.repeat(n)}]});
  const send=(auth,payload)=>fetch(base+'/api/events/cup/data',{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:auth}:{})},body:payload});
  assert.equal((await send('',body(100*1024))).status,200);
  assert.equal((await send('',body(1024*1024))).status,413);
  assert.equal((await send('Bearer faux',body(1024*1024))).status,413);
  assert.equal((await send('Bearer ok',body(1024*1024))).status,200);
});
