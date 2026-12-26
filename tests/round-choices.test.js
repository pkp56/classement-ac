'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const rc=require('../assets/round-choices');
const ics=require('../tools/lib/ics-calendar');

// Extrait de l'affiche Ford Escort RS1600 : 3A/3B puis 4A/4B/4C.
function fordData(extra={}){
  return {
    customCalendar:{
      '2027-02-10':[{trackId:'zandvoort85',trackName:'Zandvoort 1985'}],
      '2027-03-10':[{trackId:'thruxton',trackName:'Thruxton 1970’s'},{trackId:'goodwood',layoutId:'60s',trackName:'Goodwood 1960’s'}],
      '2027-03-24':[{trackId:'watkins',trackName:'Watkins Glen 1975'},{trackId:'brands',trackName:'Brands Hatch'},{trackId:'kameno',trackName:'Kameno 70’s'}]
    },
    roundChoices:{
      '2027-03-10':{options:{'thruxton/':{code:'3a',next:['4A','4B']},'goodwood/60s':{code:'3B',next:['4B','4C']}}},
      '2027-03-24':{options:{'watkins/':{code:'4A'},'brands/':{code:'4B'},'kameno/':{code:'4C'}}}
    },
    ...extra
  };
}

test('manches au choix : codes nettoyés, rien de retenu = tout reste ouvert',()=>{
  const states=rc.choiceStates(fordData());
  assert.deepEqual([...states.keys()],['2027-03-10','2027-03-24']);
  const m3=states.get('2027-03-10');
  assert.equal(m3.options[0].code,'3A');
  assert.equal(Object.values(m3.states).join(),'open,open');
  assert.equal(Object.values(states.get('2027-03-24').states).join(),'open,open,open');
});

test('manches au choix : le circuit retenu ferme les branches qu’il n’ouvre pas',()=>{
  const data=fordData();data.roundChoices['2027-03-10'].chosen='GOODWOOD/60s';
  const states=rc.choiceStates(data);
  assert.equal(JSON.stringify(states.get('2027-03-10').states),JSON.stringify({'thruxton/':'dropped','goodwood/60s':'chosen'}));
  assert.equal(JSON.stringify(states.get('2027-03-24').states),JSON.stringify({'watkins/':'out','brands/':'open','kameno/':'open'}));
});

test('manches au choix : un seul circuit ou une date inconnue ne fait pas une manche au choix',()=>{
  const data=fordData({roundChoices:{'2027-02-10':{options:{}},'bad':{}}});
  assert.equal(rc.roundChoice(data,'2027-02-10'),null);
  assert.equal(rc.choiceDays(data).length,0);
});

test('mobile : une manche au choix reste une seule manche du calendrier',()=>{
  const m=require('../mobile/mobile.js');
  const rows=m.calendar(fordData());
  assert.equal(rows.length,3,'M1, M3 au choix, M4 au choix');
  assert.equal(rows[1].label,'Au choix : Thruxton 1970’s ou Goodwood 1960’s');
  const data=fordData();data.roundChoices['2027-03-10'].chosen='thruxton/';
  const picked=m.calendar(data);
  assert.equal(picked[1].label,'Thruxton 1970’s');
  assert.equal(picked[2].label,'Au choix : Watkins Glen 1975 ou Brands Hatch');
  const html=m.choiceOptions(data,picked[2]);
  assert.match(html,/is-out[^>]*><b>4C<\/b> Kameno/);
  assert.match(html,/Hors parcours/);
  // Sans réglage : chaque circuit compte comme une manche (règle d'origine).
  assert.equal(m.calendar({customCalendar:fordData().customCalendar}).length,6);
});

test('mobile : le circuit couru remplace les options une fois la manche importée',()=>{
  const m=require('../mobile/mobile.js');
  const data=fordData({sessions:[{date:'2027-03-10T20:00:00Z',type:'RACE',track:'goodwood',trackConfig:'60s',results:[]}]});
  const rows=m.calendar(data);
  assert.equal(rows.length,3);
  assert.equal(rows[1].done,true);
  assert.equal(rows[1].label,'Goodwood 1960’s');
});

test('agenda .ics : la manche au choix annonce ses options puis le circuit retenu',()=>{
  const ev={slug:'ford-rs1600',name:'Ford RS1600',data:fordData()};
  const rounds=ics.eventRounds(ev);
  assert.equal(rounds.length,3);
  assert.deepEqual(rounds[1].tracks,['Au choix : Thruxton 1970’s ou Goodwood 1960’s']);
  ev.data.roundChoices['2027-03-10'].chosen='goodwood/60s';
  assert.deepEqual(ics.eventRounds(ev)[1].tracks,['Goodwood 1960’s']);
  assert.deepEqual(ics.eventRounds(ev)[2].tracks,['Au choix : Brands Hatch ou Kameno 70’s']);
});

test('mobile fiche circuit : option de la manche au choix et son état', ()=>{
  const views=require('../mobile/event-views.js');
  const data=fordData({circuitRounds:[
    {name:'Thruxton 1970’s',trackId:'thruxton',date:'2027-03-10',round:3},
    {name:'Goodwood 1960’s',trackId:'goodwood',layoutId:'60s',date:'2027-03-10',round:3}]});
  data.roundChoices['2027-03-10'].chosen='goodwood/60s';
  const html=views.circuitView({slug:'ford-rs1600',name:'Ford',data},null);
  assert.match(html,/M3 · option 3A/);
  assert.match(html,/is-choice is-dropped/);
  assert.match(html,/is-choice is-chosen/);
  assert.match(html,/Autres options : 3B Goodwood 1960’s \(retenue\)/);
});
