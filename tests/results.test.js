const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/m2-c2.json'), 'utf8'));
const patchSource = fs.readFileSync(path.join(root, 'patches-v71.js'), 'utf8');
const siteSource = require('./site-source').readSiteSource();
const mancheStart = siteSource.indexOf('function manche(){');
const mancheEnd = siteSource.indexOf('// Performance ratings', mancheStart);
assert.ok(mancheStart >= 0 && mancheEnd > mancheStart, 'manche() renderer must be present in site.js');
const mancheSource = siteSource.slice(mancheStart, mancheEnd);
const jokerHelpersStart = siteSource.indexOf('function shouldDropWorstJoker()');
const jokerHelpersEnd = siteSource.indexOf('// ---------- Helpers génériques ----------', jokerHelpersStart);
assert.ok(jokerHelpersStart >= 0 && jokerHelpersEnd > jokerHelpersStart, 'joker helpers must be present in site.js');
const jokerHelpersSource = siteSource.slice(jokerHelpersStart, jokerHelpersEnd);
// Drapeaux de nationalité utilisés par manche() : liste des codes + helpers driverNationality/driverFlag.
const flagCodesStart = siteSource.indexOf('const eventFlagCodes=');
const flagCodesEnd = siteSource.indexOf('\n', flagCodesStart);
const flagHelpersStart = siteSource.indexOf('function driverNationality(id){');
// driverNationality(), countryLabel() et driverFlag() se suivent ; on s'arrête à la fin de driverFlag().
const flagHelpersEnd = siteSource.indexOf('\n}\n', siteSource.indexOf('function driverFlag(id){', flagHelpersStart)) + 3;
assert.ok(flagCodesStart >= 0 && flagCodesEnd > flagCodesStart && flagHelpersStart >= 0 && flagHelpersEnd > flagHelpersStart, 'driver flag helpers must be present in site.js');
const flagHelpersSource = siteSource.slice(flagCodesStart, flagCodesEnd) + '\n' + siteSource.slice(flagHelpersStart, flagHelpersEnd);

function makeContext() {
  const priorRound = {
    date: '2026-09-09T21:37:00+02:00',
    track: 'mt-tremblant_69',
    type: 'QUALIFY',
    results: []
  };
  const initialSessions = [priorRound, ...fixture.sessions];
  const sandbox = {
    console,
    localStorage: { setItem() {}, getItem() { return null; } },
    sessionStorage: { setItem() {}, getItem() { return null; }, removeItem() {} },
    prompt() { return '0'; },
    confirm() { return false; },
    window: null
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  const prelude = `
    let sessions = ${JSON.stringify(initialSessions)};
    let penMap = ${JSON.stringify(fixture.penMap)};
    let eventContext = {slug:${JSON.stringify(fixture.event.slug)},pointsConfig:${JSON.stringify(fixture.event.points_config)}};
    let page = 'hub', round = 1, sessionIndex = 2, eventtab = 'resultats';
    let backendMulti = true;
    let globalDriverRegistry = {};
    const DEFAULT_POINTS = {pointsScale:[41,38,35,32,30,28,26,24,22,20,18,17,16,15,14,13,12,11,10,9,8,7,6,5,4,3,2,1],polePoints:1,doubleLongRaces:true,longRaceMinutes:60,minPercentDistance:.75,jokerCount:8,globalCoef:1};
    function track(x){return x;}
    function rounds(){const m=new Map();for(const s of sessions)if(s&&s.date){const d=String(s.date).slice(0,10);if(!m.has(d))m.set(d,[]);m.get(d).push(s);}const order={QUALIFY:0,RACE:1,PRACTICE:2};return [...m.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([date,list],i)=>{list.sort((a,b)=>(order[a.type]??9)-(order[b.type]??9)||String(a.date||'').localeCompare(String(b.date||'')));return {date,sessions:list,track:track(list[0].track),number:i+1};});}
    function findSessionIdx(sess){const rs=rounds();for(let i=0;i<rs.length;i++){const j=rs[i].sessions.indexOf(sess);if(j>=0)return [i,j];}return [-1,-1];}
    function pointsConfig(){return Object.assign({},DEFAULT_POINTS,eventContext&&eventContext.pointsConfig||{});}
    function allDrivers(){const m=new Map();for(const s of sessions)for(const r of s.results||[])if(!m.has(r.id))m.set(r.id,{...r});return [...m.values()];}
    function saveState(){}
    function render(){}
    function addAdjustment(rj,sj,id,timeAdd,dq,warning,note){penMap[rj+':'+sj+':'+id]={timeAdd,dq,warning,note};}
    async function loadEvent(){return {slug:eventContext.slug};}
    async function loadRemoteLegacy(){return {ok:true};}
    function head(){return '';}
    function hub(){return '<hub>';}
    function esc(x){return String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
    function date(x){return String(x);}
    function fmt(t){if(!t||t<0||t>99999999)return '—';const m=Math.floor(t/60000),s=((t%60000)/1000).toFixed(3);return m+':'+s.padStart(6,'0');}
    function tabs(){return '';}
    function table(headers,rows){return '<table><thead><tr>'+headers.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+(rows||[]).join('')+'</tbody></table>';}
  `;
  vm.runInContext(prelude, sandbox);
  vm.runInContext(jokerHelpersSource, sandbox);
  vm.runInContext(flagHelpersSource, sandbox);
  vm.runInContext(patchSource, sandbox);
  vm.runInContext(mancheSource, sandbox);
  return sandbox;
}

test('default boot stays on the home page; event groups and penalties use lexical app state', async () => {
  const ctx = makeContext();
  await vm.runInContext('loadEvent()', ctx);

  assert.equal(vm.runInContext('page', ctx), 'hub', 'the results patch must not redirect the home page');
  assert.equal(vm.runInContext('rounds().length', ctx), 2);
  assert.deepEqual(Array.from(vm.runInContext('rounds()[1].sessions.map(s=>s.type)', ctx)), ['QUALIFY', 'RACE', 'RACE']);

  const beforeTime = vm.runInContext("rounds()[1].sessions[2].results.find(r=>r.name==='Karl74').time", ctx);
  assert.equal(beforeTime, 1531653);
  assert.equal(vm.runInContext("rounds()[1].sessions[2].results.find(r=>r.name==='Karl74').penaltyTime", ctx), 0);
  assert.equal(vm.runInContext("rounds()[1].sessions[2].results.find(r=>r.name==='51R Sherman').hasPenalty", ctx), false);

  const cfg = vm.runInContext('pointsConfig()', ctx);
  assert.equal(cfg.doubleLongRaces, true, 'the Lola championship keeps its one-race double-points rule');
});

test('M2 C2 results show commission penalties and the expected adjusted gaps', async () => {
  const ctx = makeContext();
  await vm.runInContext('loadEvent()', ctx);
  const html = vm.runInContext('manche()', ctx);
  assert.match(html, /<th>Pénal\.<\/th>/);
  assert.match(html, /<th>Pts<\/th>/);
  assert.doesNotMatch(html, /driver-flag/, 'sans nationalité saisie, aucune colonne ni image de drapeau');
  // Nationalité saisie pour un pilote : drapeau local devant son nom, rien pour les autres.
  const karlId = vm.runInContext("allDrivers().find(d=>d.name==='Karl74').id", ctx);
  vm.runInContext(`eventContext.data={driverNationalities:{${JSON.stringify(karlId)}:'fr',autre:'ZZ'}};`, ctx);
  const flagged = vm.runInContext('manche()', ctx);
  assert.equal((flagged.match(/class="driver-flag"/g)||[]).length,(flagged.match(/<b>Karl74<\/b>/g)||[]).length, 'un drapeau par ligne de Karl74 uniquement');
  assert.match(flagged, /<img class="driver-flag" src="\/assets\/flags\/fr\.svg" alt="Drapeau : France" title="France" loading="lazy"><b>Karl74<\/b>/);
  assert.doesNotMatch(flagged, /flags\/zz\.svg/);
  vm.runInContext('delete eventContext.data;', ctx);

  const rows = [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map(match => match[1]);
  const rowOf = name => rows.find(row => row.includes(`<b>${name}</b>`));
  const expected = [
    ['Karl74', 10, '+5s', '+22.098 s', 20],
    ['Thomas PONGE', 12, '+5s', '+29.413 s', 17],
    ['Yohana.L', 21, '+30s', '+56.270 s', 8],
    ['Pikoupok', 23, '+10s', '+99.865 s', 6],
    ['51R Sherman', 11, '—', '+26.478 s', 18]
  ];
  for (const [name, position, penalty, gap, pts] of expected) {
    const row = rowOf(name);
    assert.ok(row, `missing results row for ${name}`);
    if (position !== null) assert.match(row, new RegExp(`class="pos">0*${position}<\\/td>`));
    assert.ok(row.includes(`class="${penalty === '—' ? 'muted' : 'penalty'}">${penalty}</td>`), `${name}: missing ${penalty}`);
    assert.ok(row.includes(`<td>${gap}</td>`), `${name}: missing expected gap ${gap}`);
    assert.ok(row.includes(`<td><b>${pts}</b></td>`), `${name}: missing expected points ${pts}`);
  }
});

test('overall calculation applies Commission repeatedly without changing source times', async () => {
  const ctx = makeContext();
  await vm.runInContext('loadEvent()', ctx);
  const first = vm.runInContext('calculate()', ctx);
  const karlTime1 = vm.runInContext("rounds()[1].sessions[2].results.find(r=>r.name==='Karl74')._t", ctx);
  const second = vm.runInContext('calculate()', ctx);
  const karlTime2 = vm.runInContext("rounds()[1].sessions[2].results.find(r=>r.name==='Karl74')._t", ctx);

  assert.ok(first.some(d => d.name === 'Karl74'));
  assert.ok(second.some(d => d.name === 'Yohana.L'));
  assert.equal(karlTime1, 1536653);
  assert.equal(karlTime2, karlTime1);
  assert.equal(vm.runInContext("rounds()[1].sessions[2].results.find(r=>r.name==='Karl74').time", ctx), 1531653);
});

test('qualification time penalties are displayed/sorted without compounding on rerender', async () => {
  const ctx = makeContext();
  await vm.runInContext('loadEvent()', ctx);
  const result = vm.runInContext(`
    const q=rounds()[1].sessions[0];
    const id=q.results[0].id;
    penMap['1:0:'+id]={timeAdd:5,dq:false,warning:false};
    const original=q.results[0].best;
    const first=sortSession(q).find(r=>r.id===id)._adjustedBest;
    const second=sortSession(q).find(r=>r.id===id)._adjustedBest;
    ({original,stored:q.results[0].best,first,second})
  `, ctx);
  assert.equal(result.stored, result.original);
  assert.equal(result.first, result.original + 5000);
  assert.equal(result.second, result.first);
});

test('the Lola Joker excludes exactly the weakest round while other events keep their configured count', () => {
  const ctx = makeContext();
  assert.equal(vm.runInContext('jokerTotal([10,20,30,40,50])', ctx), 140);
  assert.equal(vm.runInContext('jokerTotal([56,41,70,61,50])', ctx), 237, 'the lowest of the five displayed rounds is excluded');
  assert.equal(vm.runInContext('jokerTabLabel()', ctx), 'Pilotes · Joker');
  assert.match(vm.runInContext('jokerDescription()', ctx), /plus faible total de manche est écarté/);

  const other = vm.runInContext(`
    eventContext={slug:'open-test',pointsConfig:{jokerCount:2}};
    ({total:jokerTotal([10,20,30,40,50]),label:jokerTabLabel()})
  `, ctx);
  assert.equal(other.total, 90);
  assert.equal(other.label, 'Pilotes · 2 meilleures manches');
});

test('the pole point is awarded once to qualifying P1, not to a race grid leader', () => {
  const ctx = makeContext();
  vm.runInContext(`
    sessions = [
      {date:'2026-11-11T20:00:00Z',track:'test_track',type:'QUALIFY',results:[
        {id:'qual-pole',name:'Qualifying pole',team:'',laps:4,best:90000,time:400000,grid:20},
        {id:'race1-grid',name:'Race one grid P1',team:'',laps:4,best:91000,time:401000,grid:1},
        {id:'race2-grid',name:'Race two grid P1',team:'',laps:4,best:92000,time:402000,grid:2}
      ]},
      {date:'2026-11-11T21:00:00Z',track:'test_track',type:'RACE',results:[
        {id:'race1-grid',name:'Race one grid P1',team:'',laps:10,best:100000,time:1000000,grid:1},
        {id:'qual-pole',name:'Qualifying pole',team:'',laps:10,best:101000,time:1010000,grid:2},
        {id:'race2-grid',name:'Race two grid P1',team:'',laps:10,best:102000,time:1020000,grid:3}
      ]},
      {date:'2026-11-11T22:00:00Z',track:'test_track',type:'RACE',results:[
        {id:'race2-grid',name:'Race two grid P1',team:'',laps:10,best:100000,time:1000000,grid:1},
        {id:'race1-grid',name:'Race one grid P1',team:'',laps:10,best:101000,time:1010000,grid:2},
        {id:'qual-pole',name:'Qualifying pole',team:'',laps:10,best:102000,time:1020000,grid:3}
      ]}
    ];
    penMap = {};
  `, ctx);

  const scores = vm.runInContext('calculate().map(d=>({id:d.id,points:d.rounds[0]}))', ctx);
  const pointsFor = id => scores.find(d => d.id === id).points;
  assert.equal(pointsFor('qual-pole'), 74, 'qualifying P1 receives one pole point');
  assert.equal(pointsFor('race1-grid'), 79, 'race-one grid P1 receives no pole point');
  assert.equal(pointsFor('race2-grid'), 76, 'race-two grid P1 receives no pole point');

  const [qual, race1, race2] = Array.from(vm.runInContext('rounds()[0].sessions.map(s=>Array.from(sessionPoints(s)))', ctx))
    .map(entries => Object.fromEntries(entries));
  assert.deepEqual(qual, { 'qual-pole': 1, 'race1-grid': 0, 'race2-grid': 0 });
  assert.deepEqual(race1, { 'race1-grid': 41, 'qual-pole': 38, 'race2-grid': 35 });
  assert.deepEqual(race2, { 'race2-grid': 41, 'race1-grid': 38, 'qual-pole': 35 });

  vm.runInContext(`
    sessions = [
      {date:'2026-10-07T21:37:00Z',track:'endurance_track',type:'QUALIFY',results:[
        {id:'pole',name:'Pole driver',team:'',laps:4,best:90000,time:400000,grid:1},
        {id:'short',name:'Short runner',team:'',laps:4,best:91000,time:401000,grid:2}
      ]},
      {date:'2026-10-07T22:52:00Z',track:'endurance_track',type:'RACE',results:[
        {id:'pole',name:'Pole driver',team:'',laps:20,best:95000,time:2000000,grid:1},
        {id:'short',name:'Short runner',team:'',laps:10,best:96000,time:1000000,grid:2}
      ]}
    ];
  `, ctx);
  const [endQual, endRace] = Array.from(vm.runInContext('rounds()[0].sessions.map(s=>Array.from(sessionPoints(s)))', ctx))
    .map(entries => Object.fromEntries(entries));
  assert.deepEqual(endQual, { pole: 2, short: 0 });
  assert.deepEqual(endRace, { pole: 82, short: 0 });
});

test('the event barème fastest-lap bonus is awarded per race to the fastest lap among classed drivers only', () => {
  const ctx = makeContext();
  vm.runInContext(`
    eventContext.pointsConfig = {pointsScale:[10,8,6],polePoints:1,fastestLapPoints:1,doubleLongRaces:false,minPercentDistance:0.75,jokerCount:0,globalCoef:1};
    sessions = [
      {date:'2026-11-11T20:00:00Z',track:'test_track',type:'QUALIFY',results:[
        {id:'a',name:'Driver A',team:'',laps:4,best:90000,time:400000,grid:1},
        {id:'b',name:'Driver B',team:'',laps:4,best:91000,time:401000,grid:2},
        {id:'c',name:'Driver C',team:'',laps:4,best:92000,time:402000,grid:3}
      ]},
      {date:'2026-11-11T21:00:00Z',track:'test_track',type:'RACE',results:[
        {id:'a',name:'Driver A',team:'',laps:10,best:99000,time:1000000,grid:1},
        {id:'b',name:'Driver B',team:'',laps:10,best:100000,time:1010000,grid:2},
        {id:'c',name:'Driver C',team:'',laps:10,best:101000,time:1020000,grid:3}
      ]},
      {date:'2026-11-11T22:00:00Z',track:'test_track',type:'RACE',results:[
        {id:'b',name:'Driver B',team:'',laps:10,best:100000,time:1000000,grid:1},
        {id:'c',name:'Driver C',team:'',laps:10,best:102000,time:1010000,grid:2},
        {id:'a',name:'Driver A',team:'',laps:4,best:98000,time:400000,grid:3}
      ]}
    ];
    penMap = {};
  `, ctx);

  // Course 1 : A gagne avec le meilleur tour → 10 + 1. Course 2 : A a le meilleur tour absolu
  // mais n'est pas classée (4 tours < 75 % de 10) → le bonus reste attribué au meilleur tour des classés (B).
  const [race1, race2] = Array.from(vm.runInContext('rounds()[0].sessions.slice(1).map(s=>Array.from(sessionPoints(s)))', ctx))
    .map(entries => Object.fromEntries(entries));
  assert.deepEqual(race1, { a: 11, b: 8, c: 6 });
  assert.deepEqual(race2, { b: 11, c: 8, a: 0 });

  // Championnat : pole A +1, course 1 (A 11, B 8, C 6), course 2 (B 11, C 8).
  const totals = Object.fromEntries(vm.runInContext('calculate().map(d=>[d.id,d.rounds[0]])', ctx));
  assert.deepEqual(totals, { a: 12, b: 19, c: 14 });

  // Sans l'option (0 ou absente) : comportement inchangé, aucun point du meilleur tour.
  vm.runInContext('eventContext.pointsConfig = {...eventContext.pointsConfig, fastestLapPoints: 0};', ctx);
  const [r1, r2] = Array.from(vm.runInContext('rounds()[0].sessions.slice(1).map(s=>Array.from(sessionPoints(s)))', ctx))
    .map(entries => Object.fromEntries(entries));
  assert.deepEqual(r1, { a: 10, b: 8, c: 6 });
  assert.deepEqual(r2, { b: 10, c: 8, a: 0 });
});

test('championship point bonuses and deductions apply to both total and Joker without being dropped as a round', async () => {
  const ctx = makeContext();
  await vm.runInContext('loadEvent()', ctx);

  const baseline = vm.runInContext("calculate().find(d=>d.name==='Karl74')", ctx);
  assert.ok(baseline, 'Karl74 must be present in standings');

  vm.runInContext(`
    const karl = allDrivers().find(d => d.name === 'Karl74');
    penMap['champ:' + karl.id + ':1'] = { driverId: karl.id, pointsDelta: -10, note: 'Sanction Commission' };
    penMap['champ:' + karl.id + ':2'] = { driverId: karl.id, pointsDelta: 3, note: 'Bonus fair-play' };
  `, ctx);

  const adjusted = vm.runInContext("calculate().find(d=>d.name==='Karl74')", ctx);
  assert.equal(adjusted.pointsAdj, -7);
  assert.equal(adjusted.total, baseline.total - 7);
  assert.equal(adjusted.joker, baseline.joker - 7);
});
