'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const filter=require('../assets/event-car-filter');
test('Le filtre est facultatif et conserve les modèles inconnus',()=>{
  assert.equal(filter.classify({model:'pace'},[]),'unfiltered');
  assert.equal(filter.classify({model:''},['lola']),'unknown');
  assert.equal(filter.classify({},['lola']),'unknown');
  assert.equal(filter.classify({model:' LOLA '},['lola']),'allowed');
  assert.equal(filter.classify({model:'pace'},['lola']),'excluded');
});
test('Filtrage par session sans modification des sources et réversible',()=>{
  const raw=[{date:'2026-01-01',results:[{id:'a',model:'pace'},{id:'b',model:'lola'},{id:'c'}],laps:[{id:'a'},{id:'b'},{id:'c'}],events:[{a:'a',b:'b'}]},{date:'2026-02-01',results:[{id:'a',model:'lola'}]}];
  const before=JSON.stringify(raw),filtered=filter.filterSessions(raw,['lola']);
  assert.deepEqual(filtered[0].results.map(r=>r.id),['b','c']);
  assert.deepEqual(filtered[0].laps.map(l=>l.id),['b','c']);
  assert.deepEqual(filtered[0].events,raw[0].events,'les incidents restent disponibles');
  assert.equal(filtered[1].results[0].id,'a','le même pilote reste admis dans une autre voiture');
  assert.equal(JSON.stringify(raw),before);
  assert.deepEqual(filter.filterSessions(raw,[]),raw);
});
test('Vue mobile : filtre par événement sans altérer les données enregistrées',()=>{
  const mobile=require('../mobile/mobile');
  const raw={slug:'lola',data:{eligibleCarModels:['lola'],sessions:[{results:[{id:'kent',model:'pace'},{id:'a',model:'lola'},{id:'b'}],laps:[]}],ahEntrants:[{name:'Kent',car:'pace'},{name:'Alice',car:'lola'},{name:'Inconnu'}]}};
  const before=JSON.stringify(raw),view=mobile.filteredEvent(raw);
  assert.deepEqual(view.data.sessions[0].results.map(r=>r.id),['a','b']);
  assert.deepEqual(view.data.ahEntrants.map(r=>r.name),['Alice','Inconnu']);
  assert.equal(JSON.stringify(raw),before);
  const disabled={...raw,data:{...raw.data,eligibleCarModels:[]}};
  assert.equal(mobile.filteredEvent(disabled),disabled);
});
