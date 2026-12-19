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

test('Rôles événement : staff, streamer, guest et retiré sont exclus sans effacer les sources',()=>{
  const source={slug:'cup',data:{participantRoles:{a:'staff',b:'streamer',c:'guest',d:'removed'},eligibleCarModels:['lola'],sessions:[{type:'RACE',results:[{id:'a',name:'Staff',model:'lola'},{id:'b',name:'Streamer',model:'lola'},{id:'c',name:'Guest',model:'lola'},{id:'d',name:'Retiré',model:'lola'},{id:'e',name:'Pilote',model:'lola'},{id:'f',name:'Autre voiture',model:'pace'},{id:'g',name:'Inconnu'}],laps:[{id:'a'},{id:'e'}],events:[{aid:'a',bid:'e'}]}],ahEntrants:[{name:'Staff',car:'lola'},{name:'Pilote',car:'lola'}]}};
  const before=JSON.stringify(source),view=filter.eventView(source);
  assert.deepEqual(view.data.sessions[0].results.map(r=>r.id),['e','g']);
  assert.deepEqual(view.data.sessions[0].laps.map(r=>r.id),['e']);
  assert.deepEqual(view.data.ahEntrants.map(r=>r.name),['Pilote']);
  assert.deepEqual(view.data.sessions[0].events,source.data.sessions[0].events);
  assert.equal(JSON.stringify(source),before);
  const restored={...source,data:{...source.data,participantRoles:{}}};
  assert.ok(filter.eventView(restored).data.sessions[0].results.some(r=>r.id==='a'));
});

test('Une inscription sans résultat conserve son rôle après import sans confondre les homonymes',()=>{
  const data={sessions:[],ahEntrants:[{name:'Kent le Ace',car:'lola'}]};
  const participant=filter.participants(data)[0];assert.match(participant.id,/^ah-entrant-/);
  data.participantRoles={[participant.id]:'staff'};
  assert.equal(filter.eventView({data}).data.ahEntrants.length,0);
  data.sessions=[{results:[{id:'real-id',name:'Kent le Ace',model:'lola'}]}];
  assert.equal(filter.participants(data)[0].role,'staff');
  assert.equal(filter.eventView({data}).data.sessions[0].results.length,0,'le rôle suit l’inscription après import');
  data.participantRoles['real-id']='pilot';
  assert.equal(filter.eventView({data}).data.sessions[0].results.length,1,'Pilote rétablit le résultat');
  delete data.participantRoles['real-id'];
  data.sessions[0].results.push({id:'other-id',name:'Kent le Ace',model:'lola'});
  assert.equal(filter.eventView({data}).data.sessions[0].results.length,2,'aucun homonyme n’est exclu par supposition');
  assert.ok(filter.participants(data).some(p=>p.ambiguous));
});

test('Sans identifiant le résultat reste visible plutôt que risquer une exclusion par homonymie',()=>{
  const data={sessions:[],ahEntrants:[{name:'Kent'}]};const alias=filter.participants(data)[0].id;
  data.participantRoles={[alias]:'staff'};
  data.sessions=[{results:[{name:'Kent',model:'lola'}]}];
  assert.equal(filter.eventView({data}).data.sessions[0].results.length,1);
});
