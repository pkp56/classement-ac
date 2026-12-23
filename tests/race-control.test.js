'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const net=require('node:net');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const path=require('node:path');
const root=path.resolve(__dirname,'..');

test('Page et script CSP publics sont disponibles sans modification du serveur AC',async t=>{
  const sock=net.createServer();sock.listen(0,'127.0.0.1');await once(sock,'listening');const port=sock.address().port;await new Promise(r=>sock.close(r));
  const child=spawn(process.execPath,['app.js'],{cwd:root,env:{...process.env,PORT:String(port),LIVE_TIMING_ENABLED:'false'},stdio:['ignore','pipe','pipe']});t.after(()=>child.kill('SIGKILL'));
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('démarrage trop long')),15000);child.stdout.on('data',d=>{if(String(d).includes('démarré')){clearTimeout(timer);resolve()}});child.on('exit',()=>{clearTimeout(timer);reject(Error('serveur arrêté'))})});
  const base=`http://127.0.0.1:${port}`;
  // L'ancien configurateur renvoie vers GDSP Race Control ; ses fichiers ont disparu.
  const old=await fetch(base+'/race-control.html',{redirect:'manual'});assert.equal(old.status,302);assert.equal(old.headers.get('location'),'/race-control/app.html');
  const page=await fetch(base+'/race-control/app.html');assert.equal(page.status,200);assert.match(await page.text(),/race-control\/rc-console\.js/);
  assert.equal((await fetch(base+'/race-control/configurator.js')).status,404);
  const encoder=await fetch(base+'/race-control/encoder.js');assert.equal(encoder.status,200);
  const lua=await fetch(base+'/csp/rolling_start.lua');assert.equal(lua.status,200);assert.match(lua.headers.get('content-type'),/^text\/plain/);assert.match(await lua.text(),/^-- GDSP Rolling Start & Race Control/);
});

test('Encodeur : section [SCRIPT_n] configurable, sans doublon possible', () => {
  const sandbox = { window: {}, console };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'race-control/encoder.js'), 'utf8'), sandbox);
  const enc = sandbox.window.GDSPRaceEncoder;

  // Sans option, comportement historique : [SCRIPT_1].
  assert.match(enc.buildCspExtraOptionsIni({}), /^\[SCRIPT_1\]\n/);
  assert.match(enc.buildCspExtraOptionsIni({}, { section: 4 }), /^\[SCRIPT_4\]\n/);
  // Une seule section générée : le serveur refuse deux [SCRIPT_n] identiques.
  const block = enc.buildCspExtraOptionsIni({ paceKmh: 95 }, { section: 6 });
  assert.equal((block.match(/^\[SCRIPT_\d+\]/gm) || []).length, 1);
  assert.doesNotMatch(block, /\[SCRIPT_1\]/);
  // Bornes : 1..99, entier, repli sur 1 si illisible.
  assert.equal(enc.sanitizeScriptSection('0'), 1);
  assert.equal(enc.sanitizeScriptSection('500'), 99);
  assert.equal(enc.sanitizeScriptSection('abc'), 1);
  assert.equal(enc.sanitizeScriptSection('3.9'), 3);
  assert.equal(enc.sanitizeScriptSection(undefined), 1);
});

