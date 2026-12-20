'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {contentRoots,allContentRoots,trackContentRoots}=require('../tools/lib/content-roots');
const abs=(...p)=>path.resolve(path.sep,...p);
test('dossiers de contenu : principal déduit du serveur, listes séparées par ; et racines facultatives explicites',()=>{
  const server=abs('ac','server');
  assert.deepEqual(contentRoots({GDSP_AC_SERVER_ROOT:server}),{primary:path.join(server,'..','content'),extra:[],optional:[]});
  const env={GDSP_AC_SERVER_ROOT:server,GDSP_AC_CONTENT_ROOT:abs('c','content'),GDSP_AC_EXTRA_CONTENT_ROOT:` ${abs('d','content')} ; ${abs('e','content')} `,AC_CONTENT_ROOTS:`${abs('c','content')};relatif;${abs('f','content')}`};
  const roots=contentRoots(env);
  assert.equal(roots.primary,abs('c','content'));
  assert.deepEqual(roots.extra,[abs('d','content'),abs('e','content')]);
  assert.deepEqual(roots.optional,[abs('c','content'),abs('f','content')]);
  // Ordre de priorité conservé, doublons et chemins relatifs retirés.
  assert.deepEqual(allContentRoots(env),[abs('c','content'),abs('d','content'),abs('e','content'),abs('f','content')]);
  // Carte du live et stands : chaque racine complémentaire séparément, sans les facultatives.
  assert.deepEqual(trackContentRoots(env),[abs('c','content'),abs('d','content'),abs('e','content')]);
  // Sans serveur ni contenu configurés : rien.
  assert.deepEqual(allContentRoots({}),[]);
  assert.equal(contentRoots({GDSP_AC_SERVER_ROOT:'relatif'}).primary,'');
});
test('app.js et le collecteur passent par la source unique des dossiers de contenu',()=>{
  const fs=require('node:fs');
  const app=fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8');
  const collector=fs.readFileSync(path.join(__dirname,'..','tools','live-timing','collector.js'),'utf8');
  assert.doesNotMatch(app,/GDSP_AC_(?:EXTRA_)?CONTENT_ROOT/);
  assert.doesNotMatch(collector,/GDSP_AC_(?:EXTRA_)?CONTENT_ROOT/);
  assert.match(app,/trackContentRoots\(\)/);assert.match(collector,/trackContentRoots\(\)/);
});
