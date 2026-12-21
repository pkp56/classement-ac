'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const ics=require('../tools/lib/ics-calendar');

const event={
  slug:'lola-cup',name:'Lola Cup, saison 1',kind:'championship',updated_at:'2026-12-01T10:00:00Z',
  data:{
    eventInfo:{schedule:'Mercredi 21 h; briefing 20 h 45'},
    sessions:[
      {date:'2026-10-21T21:20:00+02:00',track:'mid_ohio',type:'QUALIFY'},
      {date:'2026-10-21T21:40:00+02:00',track:'mid_ohio',type:'RACE'},
      {date:'2026-10-21T22:30:00+02:00',track:'mid_ohio',type:'RACE'}
    ],
    customCalendar:{
      '2027-01-13':{trackId:'ks_red_bull_ring',trackName:'Österreichring 1979'},
      '2027-02-10':['spa','monza'],
      'pas-une-date':'nurburgring'
    }
  }
};

test('Les manches importées ont une heure, les manches planifiées une journée entière',()=>{
  const rounds=ics.eventRounds(event);
  assert.deepEqual(rounds.map(r=>r.day),['2026-10-21','2027-01-13','2027-02-10']);
  assert.equal(rounds[0].start.toISOString(),'2026-10-21T19:20:00.000Z');
  assert.equal(rounds[0].end.toISOString(),'2026-10-21T21:30:00.000Z');
  assert.deepEqual(rounds[0].tracks,['Mid-Ohio']);
  assert.equal(rounds[1].start,null);
  assert.deepEqual(rounds[2].tracks,['Spa','Monza']);
});

test('Calendrier d’un événement conforme RFC 5545',()=>{
  const body=ics.buildEventCalendar(event,{origin:'https://gdsp.example'});
  assert.ok(body.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'));
  assert.ok(body.endsWith('END:VCALENDAR\r\n'));
  assert.equal(body.split('\r\n').filter(l=>l==='BEGIN:VEVENT').length,3);
  assert.match(body,/DTSTART:20261021T192000Z\r\nDTEND:20261021T213000Z/);
  assert.match(body,/DTSTART;VALUE=DATE:20270113\r\nDTEND;VALUE=DATE:20270114/);
  assert.match(body,/UID:lola-cup-20270113@gdsp/);
  assert.match(body,/SUMMARY:Lola Cup\\, saison 1 · Manche 2 · Österreichring 1979/);
  assert.match(body.replace(/\r\n /g,''),/Horaire : Mercredi 21 h\\; briefing 20 h 45/);
  assert.match(body,/URL:https:\/\/gdsp\.example\/evenements\/lola-cup/);
  assert.doesNotMatch(body,/nurburgring/i);
  for(const line of body.split('\r\n'))assert.ok(Buffer.byteLength(line,'utf8')<=75,line);
  // Aucune ligne nue (\n sans \r) : certains agendas refusent le fichier.
  assert.doesNotMatch(body.replace(/\r\n/g,''),/[\r\n]/);
});

test('Pliage des lignes longues sans couper un caractère',()=>{
  const folded=ics.foldLine('DESCRIPTION:'+'é'.repeat(100));
  const parts=folded.split('\r\n ');
  assert.ok(parts.length>1);
  for(const part of parts)assert.ok(Buffer.byteLength(part,'utf8')<=75);
  assert.equal(parts.join(''),'DESCRIPTION:'+'é'.repeat(100));
});

test('Le calendrier global ignore les événements supprimés et archivés',()=>{
  const body=ics.buildGlobalCalendar([
    event,
    {slug:'vieux',name:'Archive',kind:'archive',data:{customCalendar:{'2027-03-01':'spa'}}},
    {slug:'supprime',name:'[DELETED]',data:{customCalendar:{'2027-03-02':'spa'}}},
    {slug:'open-hiver',name:'Open <Hiver>',kind:'open',data:{customCalendar:{'2027-03-03':'spa'}}}
  ]);
  assert.equal(body.split('\r\n').filter(l=>l==='BEGIN:VEVENT').length,4);
  assert.match(body,/X-WR-CALNAME:GDSP · Toutes les manches/);
  assert.doesNotMatch(body,/vieux|supprime/);
  assert.match(body,/Open <Hiver>/);
});

test('Échappement des caractères spéciaux',()=>{
  assert.equal(ics.escapeText('a,b;c\\d\ne'),'a\\,b\\;c\\\\d\\ne');
});
