'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const flags=require('../assets/driver-flags');

test('drapeaux pilotes : normalisation, nom français, chemin local et <img> sûr',()=>{
  assert.equal(flags.normalize(' fr '),'FR');assert.equal(flags.normalize('be'),'BE');assert.equal(flags.normalize('XX'),'');
  assert.equal(flags.normalize('F'),'');assert.equal(flags.normalize('FRANCE'),'');assert.equal(flags.normalize(undefined),'');assert.equal(flags.normalize(33),'');
  assert.equal(flags.label('fr'),'France');assert.equal(flags.label('BE'),'Belgique');assert.equal(flags.label('gb'),'Royaume-Uni');assert.equal(flags.label('XX'),'');
  assert.equal(flags.src('fr'),'/assets/flags/fr.svg');assert.equal(flags.src('US'),'/assets/flags/us.svg');assert.equal(flags.src('../x'),'');
  assert.equal(flags.img('fr'),'<img class="driver-flag" src="/assets/flags/fr.svg" alt="Drapeau : France" title="France" loading="lazy">');
  assert.equal(flags.img('be',{large:true}),'<img class="driver-flag large" src="/assets/flags/be.svg" alt="Drapeau : Belgique" title="Belgique" loading="lazy">');
  assert.equal(flags.img('zz'),'');assert.equal(flags.img(null),'');
  // Aucun chemin externe, aucune injection : le code est validé avant d'entrer dans le HTML.
  assert.doesNotMatch(flags.img('fr" onerror="alert(1)'),/onerror|<img/);
  assert.equal(flags.normalize('FR'),flags.normalize('fr'));
});

test('drapeaux pilotes : la liste des codes est identique à celle du site (eventFlagCodes) et couvre les SVG locaux',()=>{
  const site=fs.readFileSync(path.join(__dirname,'..','site.js'),'utf8');
  const m=site.match(/const eventFlagCodes=new Set\('([A-Z ]+)'\.split\(' '\)\);/);
  assert.ok(m,'eventFlagCodes introuvable dans site.js');
  assert.deepEqual([...flags.codes].sort(),m[1].split(' ').sort(),'assets/driver-flags.js et site.js doivent partager la même liste de codes');
  for(const code of ['fr','be','it','ch','ca','gb','us','de','es','pt','nl'])assert.ok(fs.existsSync(path.join(__dirname,'..','assets','flags',code+'.svg')),'assets/flags/'+code+'.svg manquant');
});

test('annuaire global : seules les entrées valides sont conservées (identifiant court, code pays de la liste, nom optionnel)',()=>{
  const clean=flags.sanitizeRegistry({
    alice:{name:' Alice ',nationality:' fr '},bob:{nationality:'be'},bad1:{nationality:'XX'},bad2:{nationality:'F'},bad3:'fr',bad4:null,
    '':{nationality:'fr'},[ 'x'.repeat(121) ]:{nationality:'fr'},['ok']:{name:42,nationality:'IT'}
  });
  assert.equal(JSON.stringify(clean),JSON.stringify({alice:{nationality:'FR',name:'Alice'},bob:{nationality:'BE'},ok:{nationality:'IT'}}));
  assert.equal(JSON.stringify(flags.sanitizeRegistry(null)),'{}');assert.equal(JSON.stringify(flags.sanitizeRegistry([1,2])),'{}');assert.equal(JSON.stringify(flags.sanitizeRegistry({a:{}})),'{}');
});
