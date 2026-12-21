'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const store=require('../tools/commission/store');

test('Réglages : délais par défaut à 48 h, 0 accepté, bornes respectées',()=>{
  const d=store.normalizeSettings({});
  assert.equal(d.protestDeadlineHours,48);
  assert.equal(d.responseDeadlineHours,48);
  assert.equal(store.normalizeSettings({protestDeadlineHours:0}).protestDeadlineHours,0);
  assert.equal(store.normalizeSettings({protestDeadlineHours:5000}).protestDeadlineHours,720);
  assert.equal(store.normalizeSettings({protestDeadlineHours:'abc'},{protestDeadlineHours:24}).protestDeadlineHours,24);
  // Un ancien fichier sans délais garde les valeurs par défaut, pas 0.
  assert.equal(store.normalizeSettings({championshipWarningThreshold:4}).protestDeadlineHours,48);
  assert.equal(store.normalizeSettings({championshipWarningThreshold:4}).championshipWarningThreshold,4);
});

test('Délai de réclamation : depuis le départ de la dernière session de la manche',()=>{
  const [round]=store.groupEventRounds([
    {date:'2026-10-07T20:30:00Z',type:'QUALIFY'},
    {date:'2026-10-07T21:40:00Z',type:'RACE'},
    {date:'2026-10-07T21:00:00Z',type:'RACE'}
  ]);
  assert.equal(store.roundProtestDeadline(round,48),'2026-10-09T21:40:00.000Z');
  assert.equal(store.roundProtestDeadline(round,0),'');
  assert.equal(store.roundProtestDeadline({sessions:[{date:'pas une date'}]},48),'');
});

test('Délai de réponse : depuis le dépôt du dossier',()=>{
  assert.equal(store.caseResponseDeadline({createdAt:'2026-12-01T10:00:00.000Z'},72),'2026-12-04T10:00:00.000Z');
  assert.equal(store.caseResponseDeadline({createdAt:'2026-12-01T10:00:00.000Z'},0),'');
});

test('FileCommissionStore : les délais sont enregistrés et relus',async()=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gdsp-deadlines-'));
  try{
    const file=path.join(dir,'store.json');
    const a=await new store.FileCommissionStore(file).init();
    assert.equal((await a.getSettings()).protestDeadlineHours,48);
    await a.updateSettings({championshipWarningThreshold:3,globalWarningThreshold:5,protestDeadlineHours:24,responseDeadlineHours:0},'juge');
    const b=await new store.FileCommissionStore(file).init();
    const s=await b.getSettings();
    assert.equal(s.protestDeadlineHours,24);
    assert.equal(s.responseDeadlineHours,0);
    assert.equal(s.updatedBy,'juge');
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
