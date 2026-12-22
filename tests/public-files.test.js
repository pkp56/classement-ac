'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {isPublicFile}=require('../tools/lib/public-files');
const ROOT=path.resolve(__dirname,'..');

test('liste blanche : fichiers privés et code serveur refusés',()=>{
  for(const p of ['/app.js','/seo.js','/package.json','/README.md','/LOT1-FIABILITE-SECURITE.md','/.env','/GDSP-Backups/main.dump','/backups/events/x.json',
    '/data/live-mirror.json','/data/commission-store.json','/data/telemetry/demo-store.json','/tools/lib/admin-session.js','/deploy/Caddyfile.example',
    '/assets/flags/README.md','/maquette-circuit/assets/tracks/sebring/surfaces.ini','/assets/../app.js','/assets/%2e%2e/app.js','/assets/.hidden.js','/node_modules/express/index.js','/tests/x.js'])
    assert.equal(isPublicFile(p),false,p);
});

test('liste blanche : chaque fichier local cité par une page ou le service worker reste servi',()=>{
  const sources=['index.html','commission.html','live-timing.html','race-control.html','replays.html','telemetry.html','site.js','patches-v71.js',
    'mobile/index.html','mobile/sw.js','mobile/mobile.js','mobile/manifest.webmanifest','race-control/app.html','race-control/rc.webmanifest',
    ...fs.readdirSync(path.join(ROOT,'assets')).filter(f=>/\.(?:css|js)$/.test(f)).map(f=>'assets/'+f)]
    .filter(f=>fs.existsSync(path.join(ROOT,f)));
  const seen=new Set();
  for(const file of sources){
    const text=fs.readFileSync(path.join(ROOT,file),'utf8');
    for(const m of text.matchAll(/["'(`](\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)(?=[?"'`)#])/g)){
      const ref=m[1];
      if(ref.startsWith('/api/')||ref.startsWith('//')||!fs.existsSync(path.join(ROOT,ref)))continue;
      seen.add(ref);
      assert.equal(isPublicFile(ref),true,file+' → '+ref);
    }
  }
  assert.ok(seen.size>30,'références trouvées : '+seen.size);
});
