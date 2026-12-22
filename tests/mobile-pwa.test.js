'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {validSlug,calendar,eventCard,eventDetail,liveTrackMapHtml,liveView,filterEventsList,sortArchivesByDate,archivesSectionHtml}=require('../mobile/mobile');
const root=path.resolve(__dirname,'..');

test('application mobile : manifeste local, portée limitée et icônes installables',()=>{
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'mobile/manifest.webmanifest'),'utf8'));
  assert.equal(manifest.start_url,'/mobile/');assert.equal(manifest.scope,'/mobile/');assert.equal(manifest.display,'standalone');
  assert.ok(manifest.icons.some(i=>i.purpose==='maskable'&&i.sizes==='512x512'),'icône maskable 512x512 déclarée');
  for(const icon of manifest.icons){
    assert.match(icon.src,/^\/mobile\/icons\//);const bytes=fs.readFileSync(path.join(root,icon.src));
    assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    const [w,h]=icon.sizes.split('x').map(Number);assert.equal(bytes.readUInt32BE(16),w);assert.equal(bytes.readUInt32BE(20),h);
  }
  for(const icon of ['icon-192','icon-512','icon-maskable-512']){const size=fs.statSync(path.join(root,'mobile/icons',icon+'.png')).size;assert.ok(size<60*1024,`${icon}.png compressée (${size} octets)`);}
  const introBytes=fs.statSync(path.join(root,'intro.webp')).size;
  assert.ok(introBytes<260*1024,`intro.webp compressée (${introBytes} octets)`);
  const sw=fs.readFileSync(path.join(root,'mobile/sw.js'),'utf8');
  assert.match(sw,/req\.method!==\x27GET\x27/);assert.match(sw,/SHELL\.includes/);assert.doesNotMatch(sw,/['"]\/api\//);
  assert.match(sw,/gdsp-mobile-shell-v61/);assert.match(sw,/icon-maskable-512\.png/);assert.match(sw,/self\.skipWaiting\(\)/);assert.match(sw,/self\.clients\.claim\(\)/);
  const html=fs.readFileSync(path.join(root,'mobile/index.html'),'utf8');
  assert.match(html,/mobile\.js\?v=46/);assert.match(html,/mobile\.css\?v=29/);assert.doesNotMatch(html,/server-manager-editor\.js/,'éditeur CM non chargé au démarrage');assert.doesNotMatch(sw,/server-manager-editor/,'éditeur CM hors de la coque');assert.doesNotMatch(html,/mobile-admin\.js/,'écrans admin non chargés au démarrage');assert.doesNotMatch(sw,/mobile-admin/,'écrans admin hors de la coque');const mobileJs=fs.readFileSync(path.join(root,'mobile/mobile.js'),'utf8'),mobileAdminJs=fs.readFileSync(path.join(root,'mobile/mobile-admin.js'),'utf8');assert.match(mobileJs,/MOBILE_ADMIN_SRC='\/mobile\/mobile-admin\.js\?v=2'/);assert.doesNotMatch(mobileJs,/serverManagerPanel|server-manager-editor/,'aucun code serveur CM dans mobile.js');assert.match(mobileAdminJs,/SERVER_EDITOR_SRC='\/assets\/server-manager-editor\.js\?v=30'/);assert.match(mobileAdminJs,/await loadServerEditor\(\)/);assert.match(html,/app-update-banner/);assert.match(html,/apple-mobile-web-app-status-bar-style" content="black-translucent"/);{const css=fs.readFileSync(path.join(root,'mobile/mobile.css'),'utf8');assert.match(css,/\.app-header\{padding-top:calc\(8px \+ env\(safe-area-inset-top\)\)/,'en-tête sous la barre d’état iPhone');assert.match(css,/--title-font:'GDSP Barlow',Impact,'Avenir Next Condensed'/);assert.match(css,/@font-face\{font-family:'GDSP Barlow';src:url\('\/assets\/fonts\/barlow-condensed-800\.woff2'\)/);assert.ok(fs.existsSync(path.join(root,'assets/fonts/barlow-condensed-800.woff2'))&&fs.existsSync(path.join(root,'assets/fonts/inter-latin.woff2')),'polices servies par le site');assert.doesNotMatch(css,/fonts\.googleapis/,'aucune police Google chargée');assert.match(css,/font-synthesis:none/);}
  assert.equal((html.match(/<svg class="nav-ico"/g)||[]).length,5,'5 icônes SVG dans la barre basse');
  assert.equal((html.match(/data-sub="/g)||[]).length,6,'6 sections d’événement : Aperçu, Résultats, Pilotes, Replay, Voiture, Circuit');assert.match(html,/data-sub="event"/);assert.match(html,/href="#hof" data-nav="hof"/);assert.match(html,/class="header-btn" href="#more" data-nav="more"/);assert.match(html,/data-sub="replay"/);
  assert.doesNotMatch(html,/[⌂▤★◉⋯]/,'plus de glyphes Unicode bruts dans la barre basse');
  assert.match(html,/results-engine\.js\?v=9/);assert.match(html,/event-views\.js\?v=10/);assert.match(html,/profile-engine\.js\?v=14/);assert.match(html,/profile-views\.js\?v=27/);assert.match(html,/assets\/driver-flags\.js\?v=2/);assert.match(html,/global-rating\.js/);assert.match(html,/trueskill-rating\.js\?v=1/);assert.match(html,/trueskill-gdsp\.js\?v=1/);assert.match(html,/patches-v71\.js/);
});

test('événements mobiles : échappement, liens locaux, pas de classement inventé',()=>{
  assert.ok(validSlug('open-2026'));for(const x of ['','../x','a/b','HTTPS://a','a b'])assert.equal(validSlug(x),false);
  assert.equal(eventCard({slug:'../x',name:'Mauvais'}),'');
  const card=eventCard({slug:'cup',name:'<img src=x>',kind:'cup'});
  assert.match(card,/&lt;img src=x&gt;/);assert.doesNotMatch(card,/<img/);
  const html=eventDetail({slug:'cup',name:'Cup',kind:'cup',data:{eventInfo:{briefing:'<script>alert(1)</script> [Lien](https://example.com) [Piège](javascript:alert(1))'},ahEntrants:[{name:'A & B',team:'<b>x</b>',car:'alfa_spider'}]}});
  assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script>/);assert.match(html,/A &amp; B/);
  assert.match(html,/href="https:\/\/example\.com"/);assert.doesNotMatch(html,/href="javascript:/);
  assert.match(html,/Liste distincte des résultats et du classement/);
  // Les boutons d'accès aux sections vivent dans la barre .event-subnav (index.html), pas sous le titre
  assert.doesNotMatch(html,/href="#detail=cup"|href="#car=cup"|href="#circuit=cup"|href="#pilots=cup"/);
  assert.match(html,/alfa spider/); // repli sur le nom de voiture sans données de skin
  const skins=eventDetail({slug:'cup',name:'Cup',kind:'cup',data:{ahEntrantsServer:'http://example',ahEntrants:[{name:'A & B',team:'T',car:'alfa_spider',skin:'Livery_1'}]}});
  assert.match(skins,/ah-skin-preview\?/);assert.match(skins,/Livery_1/);
  assert.doesNotMatch(html,/\bpoints\b|<table/i);
  // Sans manche disputée, aucune pastille Replay ; avec une session importée, la pastille ▶ Replay rejoint « Voir les résultats »
  assert.doesNotMatch(html,/href="#replay=cup"/);
  const hub=eventDetail({slug:'cup',name:'Cup',kind:'cup',data:{sessions:[{date:'2026-11-05T20:00:00Z',track:'monza',type:'RACE',results:[]}]}});
  assert.match(hub,/href="#replay=cup"/);assert.match(hub,/>Replay<\/a>/);assert.match(hub,/href="#detail=cup"/);
});

test('catalogue mobile : mêmes tombstones et doublon historique que le PC, archives conservées',()=>{
  const input=[
    {slug:'lola-t290-2026',name:'Ancienne Lola',kind:'championship'},
    {slug:'lola-t290-gdsp-championnat-2026',name:'Lola',kind:'archive'},
    {slug:'supprime',name:'[DELETED]'},
    {slug:'supprime-2',name:'Supprimé',points_config:{_deleted:true}},
    {slug:'supprime-3',name:'Supprimé localement'},
    {slug:'actif',name:'Cup',kind:'cup'}
  ];
  const shown=filterEventsList(input,{'supprime-3':true});
  assert.deepEqual(shown.map(e=>[e.slug,e.kind]),[['lola-t290-gdsp-championnat-2026','archive'],['actif','cup']]);
  assert.equal(filterEventsList([{slug:'lola-t290-2026',name:'Seule Lola'}]).length,1);
});
test('direct mobile : instantané échappé sans cadre PC et carte du circuit repliable en mode ACSP',()=>{
  const html=liveView({status:{status:'online'},server:{name:'GDSP',track:'Spa'},cars:[{connected:true,position:1,name:'<Pilote>',laps:4,bestLap:'1:42.500',gap:'leader'},{connected:false,name:'Absent'}]});
  assert.match(html,/&lt;Pilote&gt;/);assert.match(html,/1:42.500/);assert.match(html,/Leader/);assert.doesNotMatch(html,/<iframe|Absent|data-live-map/);
  const mapData={available:true,sourceTrack:'spa',sourceLayout:'',path:'M10 10 L900 500',projection:{scale:1,originX:100,originY:100}};
  const acspSnap={status:{status:'online',mode:'acsp'},server:{name:'GDSP',track:'spa',trackConfig:''},cars:[
    {connected:true,position:1,name:'<Alice>',laps:5,bestLap:'2:15.000',gap:'leader',worldPosition:{x:50,z:80}},
    {connected:true,position:2,name:'Bob',laps:5,bestLap:'2:16.000',gap:'+1.0s',worldPosition:{x:99999,z:99999}}
  ]};
  const withMap=liveView(acspSnap,'','cm1',mapData,true);
  assert.match(withMap,/<details class="live-map-details" data-live-map open>/);
  assert.match(withMap,/1 voiture localisée/);
  assert.match(withMap,/P1 &lt;Alice&gt;/);
  assert.doesNotMatch(withMap,/<Alice>/);
  assert.ok(withMap.indexOf('data-live-map')<withMap.indexOf('class="result-row"'),'la carte apparaît au-dessus du tableau des temps');
  assert.match(liveView(acspSnap,'','cm1',mapData,false),/<details class="live-map-details" data-live-map>/);
  assert.equal(liveTrackMapHtml(acspSnap,{...mapData,sourceLayout:'gp'}),'','masquée si la variante ne correspond pas');
});

test('calendrier mobile : une manche programmée le jour d’un résultat est la même manche (pas de doublon « à venir »)',()=>{
  // Cas réel : « Monza 1966 - Junior Course » programmée le 3 déc., résultats importés ce jour-là sous « ks_monz66 · junior ».
  const ev={sessions:[{date:'2026-12-03T21:00:00Z',track:'ks_monz66',trackConfig:'junior',type:'RACE',results:[]}],customCalendar:{
    '2026-12-03':{trackId:'monza_1966',trackName:'Monza 1966 - Junior Course',layoutId:'junior'},
    '2026-12-10':{trackId:'vallelunga',trackName:'Vallelunga - Club'},'2026-12-17':{trackId:'citta',trackName:'Citta Di Aorta'}}};
  assert.deepEqual(calendar(ev).map(x=>[x.day,x.label,x.done]),[['2026-12-03','Monza 1966 - Junior Course',true],['2026-12-10','Vallelunga - Club',false],['2026-12-17','Citta Di Aorta',false]]);
  const html=eventDetail({slug:'cup',name:'Cup',kind:'cup',data:ev});
  assert.equal((html.match(/<span class="pill">À venir<\/span>/g)||[]).length,2,'seules les deux manches restantes sont « à venir »');
  assert.match(html,/<b>Monza 1966 - Junior Course<\/b><small>[^<]*<\/small><\/div><span class="row-actions"><a class="pill" href="#detail=cup">Résultats<\/a><a class="pill" href="#replay=cup">Replay<\/a><\/span>/);
  assert.doesNotMatch(html,/ks_monz66/,'la manche importée prend le nom programmé');
  // Deux manches programmées le même jour, un seul résultat : la seconde reste « à venir ».
  const two=calendar({sessions:[{date:'2026-12-03T21:00:00Z',track:'ks_monz66',trackConfig:'junior'}],customCalendar:{'2026-12-03':{tracks:[{trackId:'monza_1966',trackName:'Monza 1966 - Junior Course'},{trackId:'monza_1966',trackName:'Monza 1966 - Club',layoutId:'club'}]}}});
  assert.deepEqual(two.map(x=>[x.label,x.done]),[['Monza 1966 - Club',false],['Monza 1966 - Junior Course',true]]);
  // Sans résultat importé, la manche programmée reste « à venir ».
  assert.deepEqual(calendar({customCalendar:{'2026-12-03':{trackId:'monza_1966',trackName:'Monza 1966 - Junior Course'}}}).map(x=>[x.label,x.done]),[['Monza 1966 - Junior Course',false]]);
});

test('accueil événement mobile : livrées des engagés comme sur le site (photo dédiée → livrée importée → aperçu AH), sans cadre, taille du réglage de mise en page',()=>{
  const localImg='assets/mod-previews/'+'c'.repeat(64)+'.jpg';
  const ev={slug:'cup',name:'Cup',kind:'cup',data:{
    ahEntrantsServer:'http://example',
    ahEntrants:[{name:'Alice',team:'A',car:'alfa',skin:'gara'},{name:'Bob',team:'B',car:'alfa',skin:'gara'},{name:'Chloé',team:'C',car:'alfa',skin:'other'}],
    carSheets:[{id:'alfa',liveries:[{id:'gara',image:localImg,name:'Gara'}]}],
    driverPhotos:{alice:'data:image/png;base64,QUJD'},
    driverNationalities:{alice:'FR'},
    sessions:[{type:'RACE',date:'2026-12-03T21:00:00Z',track:'ks_monz66',results:[{id:'alice',name:'Alice',team:'A'},{id:'bob',name:'Bob',team:'B'}]}],
    layout:{site:{entrantsThumbW:160}}
  }};
  const html=eventDetail(ev);
  const row=name=>{const at=html.indexOf(name+'</b>'),start=html.lastIndexOf('<div class="row">',at),next=html.indexOf('<div class="row">',at),stop=html.indexOf('</section>',at);return html.slice(start,Math.min(next<0?Infinity:next,stop));};
  // Drapeau du pilote devant son nom (annuaire global, sinon saisie de l'événement) : rien sans nationalité.
  assert.match(row('Alice'),/<b><img class="driver-flag" src="\/assets\/flags\/fr\.svg" alt="Drapeau : France" title="France" loading="lazy">Alice<\/b>/);
  assert.match(row('Bob'),/<b>Bob<\/b>/);
  // Alice : photo dédiée (comme les classements du site) ; Bob : livrée importée de la fiche voiture ; Chloé : aperçu AssettoHosting.
  assert.match(row('Alice'),/<img class="entrant-skin" data-livery-image src="data:image\/png;base64,QUJD" alt="Livrée de Alice" loading="lazy" style="--entrant-skin-w:160px;--entrant-skin-h:90px">/);
  assert.match(row('Bob'),new RegExp('<img class="entrant-skin" data-livery-image src="/'+localImg+'" alt="Livrée de Bob" loading="lazy" style="--entrant-skin-w:160px;--entrant-skin-h:90px">'));
  assert.match(row('Chloé'),/<img class="entrant-skin" data-livery-image src="\/api\/ah-skin-preview\?server=http%3A%2F%2Fexample&amp;model=alfa&amp;skin=other" alt="Livrée de Chloé" loading="lazy" style="--entrant-skin-w:160px;--entrant-skin-h:90px">/);
  assert.doesNotMatch(html,/background:#fff/);
  // Taille : réglage propre à l'événement > valeurs par défaut du site > 128×72 ; hors bornes → défaut (mêmes bornes que le site).
  assert.match(eventDetail({...ev,data:{...ev.data,layout:{site:{entrantsThumbW:9999}}}}),/style="--entrant-skin-w:128px;--entrant-skin-h:72px"/);
  assert.match(eventDetail({...ev,data:{...ev.data,layout:undefined}},{site:{entrantsThumbW:100}}),/style="--entrant-skin-w:100px;--entrant-skin-h:56px"/);
  const css=fs.readFileSync(path.join(root,'mobile/mobile.css'),'utf8');
  assert.match(css,/\.entrant-skin\{width:var\(--entrant-skin-w,128px\);height:var\(--entrant-skin-h,72px\);object-fit:contain;mix-blend-mode:multiply\}/,'fond blanc fondu dans le fond, sans cadre, comme les vignettes du site');
});

test('engagés mobiles : services séparés sans toucher aux données sauvegardées',()=>{
  const ev={slug:'lola',name:'Lola',data:{ahEntrants:[{name:'Broadcast',car:'camera'},{name:'PaceCar',car:'safety'},{name:'Alice',car:'lola'}]}};
  const before=JSON.stringify(ev),html=eventDetail(ev);
  assert.match(html,/1 pilote engagé/);assert.match(html,/Véhicules de service/);assert.match(html,/Broadcast/);assert.match(html,/PaceCar/);assert.equal(JSON.stringify(ev),before);
  const cars=require('../mobile/event-views').carsFor(ev);assert.deepEqual(cars.map(c=>c.id),['lola']);
});
test('calendrier mobile : plusieurs circuits par date et aucune date vide inventée',()=>{
  const rows=calendar({sessions:[{date:'2026-12-10T21:00:00Z',track:'spa'}],customCalendar:{'2026-12-10':{tracks:[{trackId:'spa',trackName:'Spa'}, {trackId:'monza',trackName:'Monza'}]},'2026-12-17':'vallelunga','':{track:'x'}}});
  assert.deepEqual(rows.map(x=>[x.day,x.label,x.done]),[['2026-12-10','Monza',false],['2026-12-10','Spa',true],['2026-12-17','vallelunga',false]]);
  const variants=calendar({customCalendar:{'2026-12-10':{tracks:[{trackId:'monza',layoutId:'junior'},{trackId:'monza',layoutId:'full'}]}}});
  assert.deepEqual(variants.map(x=>x.label),['monza · full','monza · junior']);
});

test('archives mobiles : triées par date réelle de l’événement et séparées une seule fois par année',()=>{
  const archives=[
    {slug:'ancien-2025-a',name:'Open Mai 2025',kind:'archive',updated_at:'2026-11-24T20:00:00Z',event_date:'2025-05-14'},
    {slug:'recent-octobre',name:'Open Octobre 2026',kind:'archive',updated_at:'2026-10-12T10:00:00Z',data:{sessions:[{date:'2026-10-10T20:00:00Z',track:'spa'}]}},
    {slug:'ete-juillet',name:'Cup Juillet 2026',kind:'archive',updated_at:'2026-11-25T08:00:00Z',data:{customCalendar:{'2026-07-02':'monza'}}},
    {slug:'ancien-2025-b',name:'Endurance Nov 2025',kind:'archive',updated_at:'2025-11-30T10:00:00Z',event_date:'2025-11-22'},
    {slug:'sans-date',name:'Archive sans date',kind:'archive',updated_at:'2026-11-25T12:00:00Z'}
  ];
  const sorted=sortArchivesByDate(archives);
  assert.deepEqual(sorted.map(a=>a.slug),['recent-octobre','ete-juillet','ancien-2025-b','ancien-2025-a','sans-date']);
  assert.match(eventCard(sorted[0]),/Archive · 10 oct\. 2026/);
  const section=archivesSectionHtml(archives);
  assert.equal((section.match(/aria-label="Année 2026"/g)||[]).length,1,'2026 affiché une seule fois');
  assert.equal((section.match(/aria-label="Année 2025"/g)||[]).length,1,'2025 affiché une seule fois');
  assert.ok(section.indexOf('Année 2026')<section.indexOf('recent-octobre'));
  assert.ok(section.indexOf('ete-juillet')<section.indexOf('Année 2025'));
  assert.ok(section.indexOf('Année 2025')<section.indexOf('ancien-2025-b'));
});


test('Les catégories de séries portent les mêmes noms sur mobile',()=>{
  const source=fs.readFileSync(path.join(root,'mobile/mobile.js'),'utf8');
  assert.match(source,/championship:'GDSP Super Series'/);
  assert.match(source,/cup:'GDSP Cup Series'/);
  assert.match(source,/endurance:'GDSP World Series'/);
  assert.match(source,/annual:'Course annuelle'/);
});

test('accueil mobile : même classement temporel des événements que le site',()=>{
  const {classifyHomeEvents,homeEventGroups}=require('../mobile/mobile');
  const now=Date.parse('2026-06-20T12:00:00Z');
  const items=[
    {slug:'running-cup',name:'Cup <A>',kind:'cup',start_date:'2026-06-01',end_date:'2026-07-01'},
    {slug:'next-open',name:'Open futur',kind:'open',start_date:'2026-07-01'},
    {slug:'unknown',name:'Pas daté',kind:'championship'},
    {slug:'recent',name:'Récent',kind:'endurance',start_date:'2026-06-01',end_date:'2026-06-02'},
    {slug:'old',name:'Terminé',kind:'cup',start_date:'2026-01-01',end_date:'2026-01-02'},
    {slug:'archive',name:'Archive',kind:'archive',start_date:'2026-06-01'}
  ];
  const groups=classifyHomeEvents(items,now);
  assert.deepEqual(groups.started.map(x=>x.slug),['running-cup','recent']);
  assert.deepEqual(groups.upcoming.map(x=>x.slug),['next-open','unknown']);
  assert.deepEqual(groups.finished.map(x=>x.slug),['old']);
  const html=homeEventGroups(groups.started);assert.match(html,/GDSP Cup Series/);assert.match(html,/GDSP World Series/);assert.match(html,/Cup &lt;A&gt;/);assert.doesNotMatch(html,/Cup <A>/);
});

test('accueil événement mobile : liens du briefing en pastilles comme sur le site, texte et adresses préservés',()=>{
  const briefing='Début inchangé 🏁\n🖥️ [Serveur] <https://acstuff.club/s/q:race/online/join?ip=1.2.3.4&httpPort=28648>\n⏱️ [Live Timing] <https://fr2.assettohosting.com:50648/live-timing>\nVoiture : Alfa Romeo https://mega.nz/file/abc\nCircuit : 1 - Monza\n2 - Vallelunga https://www.overtake.gg/downloads/x.2/\n[Voiture] <https://example.com/mod>\nSkins : https://example.com/skins.zip\n[Documentation](https://example.com/guide).\nLien (https://example.com/autre).\n[Danger](javascript:alert(1))\nFin inchangée.';
  const ev={slug:'cup',name:'Cup',kind:'cup',data:{eventInfo:{briefing,schedule:'Rendez-vous https://example.com/horaires'}}};
  const before=JSON.stringify(ev),html=eventDetail(ev),brief=html.slice(html.indexOf('Briefing & informations'),html.indexOf('</p>',html.indexOf('Briefing & informations')));
  const pairs=[...brief.matchAll(/<img class="gdsp-icon" src="\/assets\/icons\/([a-z-]+)\.svg"[^>]*><span>([^<]*)<\/span>/g)].map(x=>x[1]+' | '+x[2]);
  assert.deepEqual(pairs,['server | Serveur','stopwatch | Live Timing','car | Télécharger','flag | Télécharger','car | Voiture','download | Skins','link | Documentation','link | example.com']);
  assert.match(brief,/Début inchangé 🏁\n🖥️ /);assert.match(brief,/Circuit : 1 - Monza\n2 - Vallelunga /);assert.match(brief,/\nFin inchangée\./);
  assert.match(brief,/href="https:\/\/acstuff\.club\/s\/q:race\/online\/join\?ip=1\.2\.3\.4&amp;httpPort=28648"/);
  assert.match(brief,/href="https:\/\/example\.com\/autre"[^>]*>.*?<\/a>\)\./);
  assert.match(brief,/\[Danger\]\(javascript:alert\(1\)\)/);assert.doesNotMatch(brief,/href="javascript:/);
  assert.equal((brief.match(/class="ev-link-pill"/g)||[]).length,8);
  assert.equal((brief.match(/rel="noopener noreferrer"/g)||[]).length,8);
  assert.equal(JSON.stringify(ev),before,'données enregistrées inchangées');
  assert.match(html,/Rendez-vous <a href="https:\/\/example\.com\/horaires"/,'les autres champs ne changent pas');
  const css=fs.readFileSync(path.join(root,'mobile/mobile.css'),'utf8');assert.match(css,/\.ev-link-pill\{/);assert.match(css,/\.ev-link-pill \.gdsp-icon\{/);
  const sw=fs.readFileSync(path.join(root,'mobile/sw.js'),'utf8');
  for(const icon of ['server','stopwatch','ticket','car','flag','download','chat','link']){
    assert.ok(fs.existsSync(path.join(root,'assets/icons',icon+'.svg')));assert.ok(sw.includes('/assets/icons/'+icon+'.svg'));
  }
});
