'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const net=require('node:net');
const zlib=require('node:zlib');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const path=require('node:path');
const root=path.resolve(__dirname,'..');

test('Configurateur CSP initialise et génère les paramètres choisis sans requête réseau',async()=>{
  const html=fs.readFileSync(path.join(root,'race-control.html'),'utf8');
  const elements={};
  for(const match of html.matchAll(/<(input|select|textarea|button|div|span|p)[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const tag=match[0], id=match[2];
    // Les boutons radio gardent l'état coché déclaré dans le HTML : le mode de
    // snippet par défaut fait partie du contrat de la page.
    const kind=/type="radio"/.test(tag)?'radio':(/type="checkbox"/.test(tag)?'checkbox':'text');
    elements[id]={value:'',checked:kind!=='text'&&/\bchecked\b/.test(tag),type:kind,classList:{toggle(){},remove(){}},style:{},addEventListener(type,fn){this[type]=fn;},appendChild(){},replaceChildren(){},select(){}};
  }
  const document={getElementById:id=>elements[id]||null,createElement:()=>({style:{},appendChild(){},addEventListener(){}}),querySelectorAll:()=>[]};
  // Le mode de snippet se lit via getElementById('snippetModeMinimal').checked :
  // un seul bouton radio coché à la fois, comme dans le navigateur.
  for(const radio of ['snippetModeMinimal','snippetModeSnapshot']){
    if(elements[radio]) elements[radio].addEventListener('change',()=>{
      for(const other of ['snippetModeMinimal','snippetModeSnapshot']) if(elements[other]) elements[other].checked=(other===radio);
    });
  }
  const context={window:{},document,URL,console,setTimeout,clearTimeout,Blob,TextEncoder,CompressionStream,Response,btoa,navigator:{clipboard:{writeText:async()=>{}}}};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root,'race-control/encoder.js'),'utf8'),context);
  context.GDSPRaceEncoder=context.window.GDSPRaceEncoder;
  vm.runInContext(fs.readFileSync(path.join(root,'race-control/configurator.js'),'utf8'),context);
  assert.equal(elements.scriptUrl.value,'https://gdsp.duckdns.org/csp/rolling_start.lua');
  assert.match(elements.iniOut.value,/SCRIPT=https:\/\/gdsp\.duckdns\.org\/csp\/rolling_start\.lua/);
  elements.autoFormation.checked=true;
  elements.cutEnabled.checked=false;
  vm.runInContext('generateOutputs()',context);
  assert.match(elements.iniOut.value,/\nautoFormation=1\n/);
  assert.match(elements.iniOut.value,/\ncutEnabled=0\n/);
  elements.welcomeText.value='Bienvenue à tous';
  await vm.runInContext('updateMotd(document.getElementById("iniOut").value, ++motdGeneration)',context);
  const motd=elements.motdOut.value;
  assert.match(motd,/Bienvenue à tous\t+\$CSP0:/);
  const decoded=zlib.inflateSync(Buffer.from(motd.split('$CSP0:')[1],'base64')).toString('utf8');
  assert.equal(decoded,elements.iniOut.value);
  assert.equal(elements.copyMotdBtn.disabled,false);
  assert.match(elements.motdSizeBadge.textContent,new RegExp('^'+Buffer.byteLength(motd)+' / 2039'));
  elements.welcomeText.value='à'.repeat(1000);
  await vm.runInContext('updateMotd(document.getElementById("iniOut").value, ++motdGeneration)',context);
  assert.equal(elements.copyMotdBtn.disabled,true);
  assert.match(elements.motdError.textContent,/trop long/);
  elements.scriptUrl.value='https://test.invalid/\n[EVIL]';
  vm.runInContext('generateOutputs()',context);
  assert.equal(elements.iniOut.value,'');
  assert.ok(elements.configError.textContent);
});

test('Page et script CSP publics sont disponibles sans modification du serveur AC',async t=>{
  const sock=net.createServer();sock.listen(0,'127.0.0.1');await once(sock,'listening');const port=sock.address().port;await new Promise(r=>sock.close(r));
  const child=spawn(process.execPath,['app.js'],{cwd:root,env:{...process.env,PORT:String(port),LIVE_TIMING_ENABLED:'false'},stdio:['ignore','pipe','pipe']});t.after(()=>child.kill('SIGKILL'));
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('démarrage trop long')),15000);child.stdout.on('data',d=>{if(String(d).includes('démarré')){clearTimeout(timer);resolve()}});child.on('exit',()=>{clearTimeout(timer);reject(Error('serveur arrêté'))})});
  const base=`http://127.0.0.1:${port}`;
  const page=await fetch(base+'/race-control.html');assert.equal(page.status,200);assert.match(await page.text(),/race-control\/configurator\.js/);
  const js=await fetch(base+'/race-control/configurator.js');assert.equal(js.status,200);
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

test('Configurateur : le bloc AssettoHosting copie la seule section, jamais le nom du snippet', () => {
  const html = fs.readFileSync(path.join(root, 'race-control.html'), 'utf8');
  const elements = {};
  for (const match of html.matchAll(/<(input|select|textarea|button|div|span|p)[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const tag = match[0], id = match[2];
    const kind = /type="radio"/.test(tag) ? 'radio' : (/type="checkbox"/.test(tag) ? 'checkbox' : 'text');
    // État coché déclaré dans le HTML : le mode de snippet par défaut en dépend.
    elements[id] = { value: '', checked: kind !== 'text' && /\bchecked\b/.test(tag), type: kind, classList: { toggle() {}, remove() {} }, style: {}, addEventListener(type, fn) { this[type] = fn; }, appendChild() {}, replaceChildren() {}, select() {} };
  }
  // Un seul bouton radio coché, comme dans le navigateur.
  for (const radio of ['snippetModeMinimal', 'snippetModeSnapshot']) {
    if (elements[radio]) elements[radio].addEventListener('change', () => {
      for (const other of ['snippetModeMinimal', 'snippetModeSnapshot']) if (elements[other]) elements[other].checked = (other === radio);
    });
  }
  const document = { getElementById: id => elements[id] || null, createElement: () => ({ style: {}, appendChild() {}, addEventListener() {} }), querySelectorAll: () => [] };
  const context = { window: {}, document, URL, console, setTimeout, clearTimeout, Blob, TextEncoder, CompressionStream, Response, btoa, navigator: { clipboard: { writeText: async () => {} } } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, 'race-control/encoder.js'), 'utf8'), context);
  context.GDSPRaceEncoder = context.window.GDSPRaceEncoder;
  vm.runInContext(fs.readFileSync(path.join(root, 'race-control/configurator.js'), 'utf8'), context);

  // Le configurateur réinitialise l'URL au chargement : reposer le nom et la
  // section comme un utilisateur devant la page vierge.
  elements.snippetName.value = 'GDSP Rolling Start';
  elements.scriptSection.value = '1';
  vm.runInContext('generateOutputs()', context);
  assert.match(html, /id="snippetName"[^>]*value="GDSP Rolling Start"/);
  assert.match(html, /id="scriptSection"[^>]*value="1"/);
  // Par défaut, snippet MINIMAL : la section et l'URL, aucune valeur figée dans
  // AssettoHosting — donc un emplacement modifié sur le site s'applique seul.
  // Le bloc copié est EXACTEMENT le contenu du champ « Section » : le nom du
  // snippet appartient à un autre champ du panneau et ne doit pas y figurer.
  assert.equal(elements.snippetOut.value, '[SCRIPT_1]\nSCRIPT=https://gdsp.duckdns.org/csp/rolling_start.lua\n');
  assert.doesNotMatch(elements.snippetOut.value, /Nom du snippet/);
  assert.doesNotMatch(elements.snippetOut.value, /paceKmh=/, 'aucune valeur figée en mode minimal');
  assert.ok(elements.iniOut.value.split('\n').length > 20, 'le bloc complet reste disponible séparément');

  // Changement de section : le bloc, le MOTD et le bouton suivent (toujours minimal).
  elements.scriptSection.value = '4';
  vm.runInContext('generateOutputs()', context);
  assert.match(elements.iniOut.value, /^\[SCRIPT_4\]\n/);
  assert.match(elements.snippetOut.value, /\[SCRIPT_4\]/);
  assert.doesNotMatch(elements.snippetOut.value, /\[SCRIPT_1\]/);
  assert.equal(elements.copyIniBtn.textContent, 'Copier [SCRIPT_4]');

  // Mode instantané : la totalité des valeurs est figée dans le snippet.
  elements.snippetModeMinimal.checked = false;
  elements.snippetModeSnapshot.checked = true;
  vm.runInContext('renderSnippetOutput()', context);
  assert.match(elements.snippetOut.value, /^\[SCRIPT_4\]\nSCRIPT=https:\/\/gdsp\.duckdns\.org\/csp\/rolling_start\.lua\n/);
  assert.doesNotMatch(elements.snippetOut.value, /Nom du snippet/);
  assert.match(elements.snippetOut.value, /paceKmh=/);
  assert.doesNotMatch(elements.snippetOut.value, /^;/m, 'aucun commentaire dans le bloc INI');
  elements.snippetModeMinimal.checked = true;
  elements.snippetModeSnapshot.checked = false;
  vm.runInContext('renderSnippetOutput()', context);

  // Section illisible : ramenée à 1 et réaffichée telle quelle.
  elements.scriptSection.value = 'abc';
  vm.runInContext('generateOutputs()', context);
  assert.equal(elements.scriptSection.value, '1');
  assert.match(elements.iniOut.value, /^\[SCRIPT_1\]\n/);

  // URL invalide : pas de snippet trompeur, erreur affichée.
  elements.scriptUrl.value = 'https://test.invalid/\n[EVIL]';
  vm.runInContext('generateOutputs()', context);
  assert.equal(elements.snippetOut.value, '');
  assert.match(elements.snippetError.textContent, /URL/);

  // Le nom du snippet n'entre jamais dans le bloc copié.
  elements.scriptUrl.value = 'https://gdsp.duckdns.org/csp/rolling_start.lua';
  elements.snippetName.value = '  GDSP\nRolling\tStart  ';
  vm.runInContext('generateOutputs()', context);
  assert.match(elements.snippetOut.value, /^\[SCRIPT_1\]\n/);
});
