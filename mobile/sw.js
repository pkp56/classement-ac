'use strict';
// Le cache contient uniquement la coque publique. Jamais les API, sessions,
// classements ou réponses d'administration : aucune donnée périmée hors ligne.
const CACHE='gdsp-mobile-shell-v89';
const SHELL=['/mobile/','/mobile/mobile.css?v=38','/mobile/mobile.js?v=64','/mobile/results-engine.js?v=9','/mobile/event-views.js?v=12','/assets/global-rating.js?v=10','/assets/entrant-roles.js?v=1','/assets/round-choices.js?v=1','/assets/round-poll-widget.js?v=5','/assets/pilot-login.js?v=1','/assets/pilot-login.css?v=1','/assets/coach.js?v=8','/assets/coach.css?v=3','/assets/practice-times.js?v=1','/assets/practice-times.css?v=1','/assets/event-theme.js?v=1','/assets/event-car-filter.js?v=2','/assets/driver-flags.js?v=2','/assets/icons/server.svg','/assets/icons/stopwatch.svg','/assets/icons/ticket.svg','/assets/icons/car.svg','/assets/icons/flag.svg','/assets/icons/download.svg','/assets/icons/chat.svg','/assets/icons/link.svg','/assets/trueskill-rating.js?v=1','/assets/trueskill-gdsp.js?v=1','/mobile/profile-engine.js?v=15','/mobile/profile-views.js?v=29','/patches-v71.js?v=98','/mobile/icons/icon-192.png','/mobile/icons/icon-512.png','/mobile/icons/icon-maskable-512.png','/mobile/manifest.webmanifest'];
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('gdsp-mobile-shell-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
  const req=event.request,url=new URL(req.url);
  if(req.method!=='GET'||url.origin!==self.location.origin||!SHELL.includes(url.pathname+url.search))return;
  event.respondWith(fetch(req).catch(()=>caches.match(req)));
});
