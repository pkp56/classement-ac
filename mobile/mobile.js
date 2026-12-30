'use strict';
(function(){
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const text=value=>typeof value==='string'?value.trim():'';
  const entrantRoles=typeof module!=='undefined'&&module.exports?require('../assets/entrant-roles'):window.GDSPEntrantRoles;
  const carFilter=typeof module!=='undefined'&&module.exports?require('../assets/event-car-filter'):window.GDSPEventCarFilter;
  const roundChoices=(typeof module!=='undefined'&&module.exports?require('../assets/round-choices'):window.GDSPRoundChoices)||null;
  function filteredEvent(ev){
    if(!carFilter){if(ev?.data?.participantRoles||ev?.data?.eligibleCarModels?.length)throw new Error('Filtre des participants indisponible. Recharge l’application.');return ev;}
    return carFilter.eventView(ev);
  }
  const validSlug=value=>typeof value==='string'&&/^[a-z0-9][a-z0-9-]{1,60}$/.test(value);
  const readable=value=>text(value).replace(/[_-]+/g,' ').trim();
  const skinUrl=(data,car,skin)=>{const valid=s=>typeof s==='string'&&s.length>0&&s.length<=128&&s===s.trim()&&!/[\\/\0<>:"|?*]/.test(s)&&!/^\.+$/.test(s)&&!/[. ]$/.test(s);const server=data?.ahEntrantsServer||data?.ahServer;return server&&valid(car)&&valid(skin)?'/api/ah-skin-preview?'+new URLSearchParams({server,model:car,skin}):'';};
  const kindName=kind=>({championship:'Championnat',cup:'Coupe',endurance:'Endurance',annual:'Course annuelle',open:'Open',fiesta:'Fiesta',trackday:'Trackday',archive:'Archive'})[kind]||'Événement';
  const kindLabel=kind=>({championship:'GDSP Super Series',cup:'GDSP Cup Series',endurance:'GDSP World Series',annual:'Course annuelle',open:'Open',fiesta:'Fiesta',trackday:'Trackday',archive:'Archive'})[kind]||'Événement';
  // Sélection de serveur du direct (CM1/CM2/…) — même notion de source que le live PC.
  const liveSourceStorage='gdsp_live_source';let liveSourceMemory='';
  const validLiveSource=v=>typeof v==='string'&&/^[a-z0-9_-]{1,32}$/i.test(v)?v:'';
  function liveSource(){try{return validLiveSource(localStorage.getItem(liveSourceStorage))||liveSourceMemory;}catch(_){return liveSourceMemory;}}
  function setLiveSource(v){liveSourceMemory=validLiveSource(v);try{localStorage.setItem(liveSourceStorage,liveSourceMemory);}catch(_){}}
  const liveUrl=(path,source)=>path+(source?'?source='+encodeURIComponent(source):'');
  function sourceOptions(cfg){
    const local=Array.isArray(cfg?.localSources)?cfg.localSources.filter(x=>x&&text(String(x.id))):[];
    const remote=Array.isArray(cfg?.httpSources)?cfg.httpSources.filter(x=>x&&x.index!=null):[];
    if(local.length<2&&!remote.length)return null;
    return [{id:'',name:'Source automatique'}]
      .concat(local.map(s=>({id:String(s.id),name:text(s.name)||String(s.id)})))
      .concat(remote.map(s=>({id:String(s.index),name:(text(s.name)||'Serveur')+(s.named?'':' · '+String(s.url||'').replace(/^https?:\/\//,''))})));
  }
  function sourceSelectHtml(cfg,current){
    const options=sourceOptions(cfg);if(!options)return '';
    const known=options.some(o=>o.id===current);const selected=known?current:'';
    if(options.length<=4)return `<div class="segmented live-servers" role="group" aria-label="Serveur suivi" data-live-source style="grid-template-columns:repeat(${options.length},minmax(0,1fr))">${options.map(o=>`<button type="button" data-live-pick="${esc(o.id)}" aria-pressed="${o.id===selected?'true':'false'}">${esc(o.id?o.name:'Auto')}</button>`).join('')}</div>`;
    return `<label class="driver-search live-source">Serveur suivi<select data-live-source>${options.map(o=>`<option value="${esc(o.id)}"${o.id===selected?' selected':''}>${esc(o.name)}</option>`).join('')}</select></label>`;
  }
  // Mêmes règles que le catalogue PC : le backend peut conserver des
  // tombstones et recréer un ancien doublon Lola. Ne pas les présenter actifs.
  function isDeletedEvent(ev,deleted={}){
    return !ev||!ev.slug||!!(ev._deleted||ev.name==='[DELETED]'||ev.points_config?._deleted||ev.pointsConfig?._deleted||ev.data?._deleted||deleted[ev.slug]);
  }
  function filterEventsList(raw,deleted={}){
    const list=Array.isArray(raw)?raw:[];
    const hasLola=list.some(ev=>ev?.slug==='lola-t290-gdsp-championnat-2026'&&!isDeletedEvent(ev,deleted));
    return list.filter(ev=>!isDeletedEvent(ev,deleted)&&validSlug(ev.slug)&&text(ev.name)&&!(hasLola&&ev.slug==='lola-t290-2026'));
  }
  function readDeletedEvents(){
    try{const value=JSON.parse(localStorage.getItem('gdsp_deleted_events')||'{}');return value&&typeof value==='object'?value:{};}catch(_){return {};}
  }
  function rich(value){
    const input=text(value),pattern=/\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)<>"']+)\)|(https?:\/\/[^\s<>"']+)/gi;
    let result='',offset=0,match;
    while((match=pattern.exec(input))){
      result+=esc(input.slice(offset,match.index));
      const raw=match[2]||match[3],href=raw.replace(/[.,!?;:]+$/,''),tail=raw.slice(href.length);
      result+=`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(match[1]||href)}</a>${esc(tail)}`;
      offset=pattern.lastIndex;
    }
    return result+esc(input.slice(offset));
  }
  // Briefing événement : mêmes pictogrammes et libellés que le site complet.
  // Aucun autre texte de l'événement n'est modifié ; les liens non HTTP restent du texte.
  function briefingLinkIcon(href,label){
    const h=String(href||'').toLowerCase(),l=String(label||'').toLowerCase();
    if(/\/api\/setups\//.test(h)||/\bsetups?\b/.test(l))return 'download';
    if(/live.?timing/.test(h)||/live.?timing|chronos?/.test(l))return 'stopwatch';
    if(/acstuff\.club|assettohosting\.com\/s\/|\/join\?ip=/.test(h)||/serveur|server/.test(l))return 'server';
    if(/\/championship\/|inscription|register/.test(h+l))return 'ticket';
    if(/\bvoitures?\b|\bmod\b/.test(l))return 'car';
    if(/\bcircuits?\b|\bpiste\b|\btrack\b/.test(l))return 'flag';
    if(/overtake\.gg|mega\.nz|drive\.google|download|\.zip\b/.test(h)||/skin|telecharg|télécharg/.test(l))return 'download';
    if(/discord\.gg|discord\.com/.test(h))return 'chat';
    return 'link';
  }
  function briefingLinkContext(before){
    const lines=String(before||'').split('\n'),types='voitures?|circuits?|piste|serveurs?|live[\\s-]?timing|inscriptions?|skins?';
    const norm=v=>v.toLowerCase().replace(/[\s-]+/g,' '),same=String(lines[lines.length-1]||''),head=new RegExp('^\\s*('+types+')\\b\\s*[:=]','i');
    const own=same.match(head);if(own)return norm(own[1]);
    if(/^\s*(\d{1,2}\s*[.)-]|[-•*])\s*/.test(same)||!same.trim()){
      for(let i=lines.length-2;i>=0;i--){const line=lines[i].trim();if(!line)break;const m=line.match(head);if(m)return norm(m[1]);}
      return '';
    }
    const any=same.match(new RegExp('\\b('+types+')\\b','i'));return any?norm(any[1]):'';
  }
  function briefingLinkLabel(href,context){
    const icon=briefingLinkIcon(href,context);
    if(icon==='stopwatch')return 'Live timing';if(icon==='server')return 'Serveur';if(icon==='ticket')return 'Inscription';
    if(icon==='download')return /skin/.test(String(context||''))?'Skins':'Téléchargement';
    if(icon==='chat')return 'Discord';
    try{return new URL(href).hostname.replace(/^www\./,'');}catch(_){return 'Lien';}
  }
  function briefingRich(value){
    const input=text(value);
    const pattern=/\[([^\]\n]{1,120})\][ \t]*(?:\([ \t]*<?(https?:\/\/[^)\s<>"']+)>?[ \t]*\)|<(https?:\/\/[^\s<>"']+)>|(https?:\/\/[^\s<>"']+))|<(https?:\/\/[^\s<>"']+)>|(https?:\/\/[^\s<>"']+)/gi;
    let out='',offset=0,match;
    while((match=pattern.exec(input))){
      out+=esc(input.slice(offset,match.index));
      const raw=match[2]||match[3]||match[4]||match[5]||match[6]||'';
      let href=raw.replace(/[.,!?;:]+$/,'');
      while(href.endsWith(')')&&(href.match(/\)/g)||[]).length>(href.match(/\(/g)||[]).length)href=href.slice(0,-1);
      const tail=raw.slice(href.length);
      let valid=false;try{const url=new URL(href);valid=(url.protocol==='https:'||url.protocol==='http:')&&!!url.hostname;}catch(_){}
      if(!valid)out+=esc(match[0]);
      else{
        const context=briefingLinkContext(input.slice(0,match.index)),label=match[1]||(/^(voiture|circuit|piste)$/.test(context)?'Télécharger':briefingLinkLabel(href,context));
        const icon=briefingLinkIcon(href,match[1]||context);
        // Setup gardé sur le site : adresse relative, valable aussi si le site change de nom.
        href=href.replace(/^https?:\/\/[^/]+(?=\/api\/setups\/)/i,'');
        out+=`<a class="ev-link-pill" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(label)}"><img class="gdsp-icon" src="/assets/icons/${icon}.svg" alt="" aria-hidden="true" decoding="async"><span>${esc(label)}</span></a>${esc(tail)}`;
      }
      offset=pattern.lastIndex;
    }
    return out+esc(input.slice(offset));
  }
  function dateLabel(day){
    if(!/^\d{4}-\d\d-\d\d$/.test(day))return day;
    const parsed=new Date(day+'T12:00:00Z');
    return Number.isFinite(parsed.getTime())?new Intl.DateTimeFormat('fr-FR',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(parsed):day;
  }
  // Calendrier : manches importées (résultats) + manches programmées. Une manche programmée le jour
  // d'une manche importée est la même manche, même si l'identifiant du circuit ou de la variante
  // diffère (ex. « Monza 1966 - Junior Course » programmée, « ks_monz66 · junior » importée) : elle
  // ne s'affiche pas une seconde fois « à venir » et son nom sert d'intitulé à la manche importée.
  // Seules les manches programmées sans résultat (plus de courses prévues que de résultats ce jour-là)
  // restent « à venir ».
  // Même signe partout dans les formats : « 3 x 20 minutes » ou « 3*20 minutes » → « 3 × 20 minutes ».
  function cleanFormat(value){
    return String(value||'').trim().slice(0,100).replace(/(\d)\s*[x*×]\s*(?=\d)/gi,'$1 × ');
  }
  // Deux écritures d'un même format ont la même clé : « 1 × 1 heure » et « 1 x 60 min ».
  function formatKey(value){
    return cleanFormat(value).toLocaleLowerCase('fr').replace(/(\d+)\s*h(?:eures?)?\s*(\d{2})?(?![\p{L}\d])/gu,(_,h,m)=>(Number(h)*60+Number(m||0))+' min').replace(/(\d)\s*(?:minutes?|mins?|mn)(?![\p{L}])/gu,'$1min').replace(/\s+/g,'');
  }
  // Format d'un circuit (data.trackFormats « jour|circuit/config »), sinon celui de la manche.
  function roundFormat(data,r){
    const own=data?.trackFormats&&typeof data.trackFormats==='object'?text(data.trackFormats[r.day+'|'+text(r.track).toLowerCase()+'/'+text(r.layout).toLowerCase()]):'';
    return cleanFormat(own||text(data?.roundFormats?.[r.day]));
  }
  // Options d'une manche au choix (3A · Thruxton · 3 × 20 minutes), avec leur état.
  function choiceOptions(data,r){
    const c=r&&r.choice;if(!c)return '';
    const labels=roundChoices.STATE_LABELS;
    return `<span class="choice-opts">${c.options.map(o=>{const st=c.states[o.key]||'open',fmt=roundFormat(data,{day:r.day,track:o.trackId,layout:o.layoutId});return `<span class="choice-opt is-${st}"${st==='open'?'':` title="${esc(labels[st])}"`}>${o.code?`<b>${esc(o.code)}</b> `:''}${esc(text(o.name)||readable(o.trackId))}${fmt?' · '+esc(fmt):''}${st==='chosen'||st==='dropped'||st==='out'?` <em>${esc(labels[st])}</em>`:''}</span>`;}).join('')}</span>`;
  }
  // Emplacement du sondage d'une manche au choix (rempli par assets/round-poll-widget.js).
  function pollSlot(data,r){
    const c=r&&r.choice;if(!c||r.done||!data?.roundChoices?.[r.day]?.poll)return '';
    const opts=c.options.map(o=>({key:o.key,name:text(o.name)||readable(o.trackId),code:o.code}));
    return `<div class="round-poll-slot" data-round-poll="${esc(r.day)}" data-chosen="${esc(c.chosen)}" data-options="${esc(JSON.stringify(opts))}" hidden></div>`;
  }
  function calendar(data){
    const entries=new Map();
    const dayOf=v=>String(v||'').slice(0,10);
    const keyOf=(day,track,layout)=>day+'\0'+text(track).toLowerCase()+'\0'+text(layout).toLowerCase();
    const fallback=(track,layout)=>[readable(track),readable(layout)].filter(Boolean).join(' · ');
    function add(day,track,label,done,layout){
      day=dayOf(day);if(!/^\d{4}-\d\d-\d\d$/.test(day))return null;
      const key=keyOf(day,track,layout),old=entries.get(key);
      entries.set(key,{day,track:text(track),layout:text(layout),label:text(label)||fallback(track,layout)||'Circuit à confirmer',done:!!done||!!(old&&old.done)});
      return key;
    }
    const sessions=(Array.isArray(data?.sessions)?data.sessions:[]).filter(Boolean);
    const doneByDay=new Map();
    for(const s of sessions){const k=add(s.date,s.track,'',true,s.trackConfig||s.layoutId);if(k){const d=dayOf(s.date);doneByDay.set(d,(doneByDay.get(d)||[]).concat(k));}}
    const planned=data?.customCalendar&&typeof data.customCalendar==='object'?data.customCalendar:{};
    for(const [day,entry] of Object.entries(planned)){
      const items=(Array.isArray(entry)?entry:(Array.isArray(entry?.tracks)&&entry.tracks.length?entry.tracks:[entry]))
        .map(item=>typeof item==='string'?{track:item}:{track:item?.trackId||item?.track||item?.id,layout:item?.layoutId||item?.trackConfig,label:item?.trackName||item?.name})
        .filter(item=>item&&(text(item.track)||text(item.label)));
      const done=doneByDay.get(dayOf(day))||[];
      // Manche au choix des pilotes : une seule manche, quel que soit le nombre de circuits proposés.
      const choice=roundChoices&&roundChoices.roundChoice(data,dayOf(day));
      if(choice){
        const nameOf=o=>text(o.name)||fallback(o.trackId,o.layoutId);
        const picked=choice.options.find(o=>o.key===choice.chosen);
        if(done.length){done.forEach(k=>{const target=entries.get(k);if(!target)return;target.choice=choice;const same=choice.options.find(o=>o.trackId.toLowerCase()===text(target.track).toLowerCase());const named=picked&&done.length===1?picked:same;if(named)target.label=nameOf(named);});continue;}
        const open=choice.options.filter(o=>choice.states[o.key]==='open');
        const key=keyOf(dayOf(day),picked?picked.trackId:'',picked?picked.layoutId:'');
        entries.set(key,{day:dayOf(day),track:picked?picked.trackId:'',layout:picked?picked.layoutId:'',label:picked?nameOf(picked):'Au choix : '+(open.length?open:choice.options).map(nameOf).join(' ou '),done:false,choice});
        continue;
      }
      const isDone=item=>{const k=keyOf(day,item.track,item.layout);return !!k&&!!entries.get(k)&&entries.get(k).done;};
      const unmatched=items.filter(item=>!isDone(item));
      const keep=Math.max(0,items.length-done.length);
      const dropped=unmatched.slice(0,Math.max(0,unmatched.length-keep));
      dropped.forEach((item,index)=>{const target=done[index]!=null&&entries.get(done[index]);if(target&&text(item.label))target.label=text(item.label);});
      items.forEach(item=>{if(!dropped.includes(item))add(day,item.track,item.label,false,item.layout);});
    }
    return [...entries.values()].sort((a,b)=>a.day.localeCompare(b.day)||a.label.localeCompare(b.label));
  }
  // Même classement temporel que l’accueil du site complet.
  function classifyHomeEvents(list,now=Date.now()){
    const today=new Date(now).toISOString().slice(0,10),recent=new Date(now-30*864e5).toISOString().slice(0,10),re=/^\d{4}-\d\d-\d\d$/;
    const result={started:[],upcoming:[],finished:[]};
    for(const ev of Array.isArray(list)?list:[]){
      if(!ev||!['championship','endurance','cup','annual','open','fiesta','trackday'].includes(ev.kind))continue;
      let start=String(ev.start_date||'').slice(0,10),end=String(ev.end_date||'').slice(0,10);
      if(!re.test(start)){
        const last=String(ev.event_date||'').slice(0,10);
        if(re.test(last))start=end=last;
        else {const days=[...(Array.isArray(ev.data?.sessions)?ev.data.sessions:[]).map(x=>String(x?.date||'').slice(0,10)),...Object.keys(ev.data?.customCalendar&&typeof ev.data.customCalendar==='object'?ev.data.customCalendar:{})].filter(d=>re.test(d)).sort();start=days[0]||'';end=days[days.length-1]||'';}
      }else if(!re.test(end))end=start;
      if(!start||start>today)result.upcoming.push(ev);
      else if(end>=today||end>=recent||!!ev.updated_at&&new Date(ev.updated_at).getTime()>now-30*864e5)result.started.push(ev);
      else result.finished.push(ev);
    }
    return result;
  }
  function homeEventGroups(events){
    const categories=['championship','endurance','cup','annual','open','fiesta','trackday'].filter(kind=>events.some(x=>x.kind===kind));
    return categories.map(kind=>`<div class="home-kind"><div class="eyebrow">${esc(kindLabel(kind))}</div><div class="cards">${events.filter(x=>x.kind===kind).map(eventCard).join('')}</div></div>`).join('');
  }
  function eventOccurredDay(ev){
    if(!ev||typeof ev!=='object')return '';
    const direct=String(ev.event_date||ev.eventDate||'').slice(0,10);
    if(/^\d{4}-\d\d-\d\d$/.test(direct))return direct;
    const days=calendar(ev.data).map(r=>r.day).filter(d=>/^\d{4}-\d\d-\d\d$/.test(d)).sort();
    return days.length?days[days.length-1]:'';
  }
  function sortArchivesByDate(list){
    return (Array.isArray(list)?list:[]).slice().sort((a,b)=>{
      const da=eventOccurredDay(a),db=eventOccurredDay(b);
      if(da!==db){if(!da)return 1;if(!db)return -1;return db.localeCompare(da);}
      return text(a?.name).localeCompare(text(b?.name),'fr');
    });
  }
  function groupArchivesByYear(list){
    const sorted=sortArchivesByDate(list);
    const groups=[],byKey=new Map();
    for(const ev of sorted){
      const day=eventOccurredDay(ev),year=/^\d{4}/.test(day)?day.slice(0,4):'';
      const key=year||'unknown';
      let g=byKey.get(key);
      if(!g){g={year,items:[]};byKey.set(key,g);groups.push(g);}
      g.items.push(ev);
    }
    return groups;
  }
  function archivesSectionHtml(list){
    const groups=groupArchivesByYear(list);
    if(!groups.length)return '';
    const blocks=groups.map(g=>{
      const sep=g.year
        ?`<div class="archive-year-sep" role="separator" aria-label="Année ${esc(g.year)}"><span>${esc(g.year)}</span></div>`
        :(groups.length>1?`<div class="archive-year-sep" role="separator"><span>Sans date</span></div>`:'');
      return `${sep}<div class="cards">${g.items.map(eventCard).join('')}</div>`;
    }).join('');
    return `<section class="archive-list"><div class="section-title"><h2>Archives</h2></div>${blocks}</section>`;
  }
  // Bandes GDSP (rouge, orange, crème, vert) reprises de la maquette : en-tête d'accueil et cartes d'événement.
  const GDSP_STRIPES='<svg class="gdsp-stripes" width="170" height="200" viewBox="0 0 170 200" aria-hidden="true" focusable="false"><path d="M60 0h22L12 200H-10z" fill="#c8352a"/><path d="M90 0h20L40 200H20z" fill="#e99a2c"/><path d="M118 0h20L68 200H48z" fill="#f4ecd8" opacity=".85"/><path d="M146 0h24L100 200H76z" fill="#1d7a73"/></svg>';
  // Classement d'un événement trié (jokers déduits si la règle s'applique) et vainqueurs de chaque manche.
  function eventStandings(ev){
    try{
      const c=window.gdspMobileResults?.calculate(ev);if(!c)return null;
      const key=c.jokerEnabled!==false?'joker':'total',points=x=>Number(x[key])||0;
      const top=(Array.isArray(c.standings)?c.standings:[]).filter(x=>x&&text(x.name)).slice().sort((a,b)=>points(b)-points(a));
      const winners=new Map(),out=p=>!!(p._dq||p.disqualified||p.comDQ||p.comDNS||p.comDNF);
      for(const r of Array.isArray(c.rounds)?c.rounds:[]){const day=String(r.date||'').slice(0,10),names=[];for(const sess of r.sessions||[]){if(sess.type!=='RACE')continue;const w=(sess.results||[]).find(p=>!out(p)&&(p.laps||0)>0);if(w&&text(w.name))names.push(text(w.name));}if(names.length)winners.set(day,names);}
      return {calc:c,top,points,winners};
    }catch(_){return null;}
  }
  // Carte « En cours » de l'accueil : progression du calendrier et leader du classement.
  function homeEventCard(ev){
    if(!validSlug(ev?.slug)||!text(ev.name))return '';
    const rounds=calendar(ev.data||{}),done=rounds.filter(r=>r.done).length,next=rounds.find(r=>!r.done),st=eventStandings(ev),leader=st&&st.top[0]&&st.points(st.top[0])>0?st.top[0]:null;
    const wins=leader?[...st.winners.values()].flat().filter(n=>sameName(n,leader.name)).length:0;
    return `<a class="home-event gdsp-band" href="#event=${encodeURIComponent(ev.slug)}"><span class="eyebrow">${esc(kindLabel(ev.kind))}</span><strong>${esc(ev.name)}</strong>${rounds.length?`<span class="home-event-progress"><small>${done} manche${done>1?'s':''} courue${done>1?'s':''} sur ${rounds.length}</small><small>${next?'Prochaine : '+esc(next.label):'Saison terminée'}</small></span><span class="score-bar" aria-hidden="true"><i style="width:${Math.round(done/rounds.length*100)}%"></i></span>`:''}${leader?`<span class="home-event-leader">${icon('trophy',16)}<span>Leader : <b>${esc(leader.name)}</b>${wins?` · ${wins} victoire${wins>1?'s':''}`:''}</span></span>`:''}</a>`;
  }
  // Lien d'inscription trouvé dans le briefing (lien dont le texte parle d'inscription).
  function registrationLink(info){
    const m=/\[([^\]\n]{0,120}inscri[^\]\n]{0,120})\]\(\s*<?(https?:\/\/[^)\s<>"']+)>?\s*\)/i.exec(text(info?.briefing));
    return m?m[2]:'';
  }
  function eventCard(ev){
    if(!validSlug(ev?.slug)||!text(ev.name))return '';
    const day=ev.kind==='archive'?eventOccurredDay(ev):'';
    const sub=day?`${kindLabel(ev.kind)} · ${dateLabel(day)}`:kindLabel(ev.kind);
    return `<a class="event-card gdsp-band" href="#event=${encodeURIComponent(ev.slug)}"><div><strong>${esc(ev.name)}</strong><small>${esc(sub)}</small></div><span class="arrow" aria-hidden="true">↗</span></a>`;
  }
  // Taille de la livrée dans « Pilotes engagés » : réglage propre à l'événement (data.layout.site.entrantsThumbW),
  // sinon valeurs par défaut du site (Outils du paddock → Mise en page par défaut), sinon 128×72 — mêmes bornes que le site (64–240).
  function entrantThumbSize(ev,defaults){
    const pick=o=>{const n=Number(o&&o.site&&o.site.entrantsThumbW);return Number.isFinite(n)&&n>=64&&n<=240?Math.round(n):0;};
    const w=pick(ev&&ev.data&&ev.data.layout)||pick(defaults)||128;
    return {w,h:Math.round(w*72/128)};
  }
  // Livrée d'un engagé : même visuel que le site — photo dédiée du pilote, livrée importée de la fiche
  // voiture, puis aperçu AssettoHosting (et non plus seulement l'aperçu AH dans un cadre blanc).
  // Pilotes connus de l'événement (résultats, un par identifiant) ; un inscrit ne désigne un pilote que si son nom est sans ambiguïté.
  function eventDriversOf(ev){
    const data=ev&&typeof ev.data==='object'?ev.data:{},drivers=[],seen=new Set();
    for(const s of Array.isArray(data.sessions)?data.sessions:[])for(const r of Array.isArray(s?.results)?s.results:[]){if(r&&r.id&&text(r.name)&&!seen.has(r.id)){seen.add(r.id);drivers.push(r);}}
    return drivers;
  }
  function entrantDriverId(ev,entrant){
    const norm=s=>String(s||'').trim().toLocaleLowerCase('fr'),name=norm(entrant?.name);
    if(!name)return '';
    const found=eventDriversOf(ev).filter(d=>norm(d.name)===name);
    return found.length===1?String(found[0].id):'';
  }
  // Drapeau d'un engagé (annuaire global, sinon saisie de l'événement) : devant le nom, comme sur le site.
  function entrantFlag(ev,entrant){
    const views=typeof module!=='undefined'&&module.exports?require('./event-views'):(window.gdspMobileEventViews||{});
    const id=entrantDriverId(ev,entrant);
    if(!id||!views||typeof views.driverFlag!=='function')return '';
    try{return views.driverFlag(ev,id)||'';}catch(_){return '';}
  }
  function entrantImage(ev,entrant){
    const views=typeof module!=='undefined'&&module.exports?require('./profile-views'):(window.gdspMobileProfileViews||{});
    if(!views||typeof views.driverImage!=='function')return skinUrl(ev?.data||{},text(entrant?.car),text(entrant?.skin));
    const data=ev&&typeof ev.data==='object'?ev.data:{},norm=s=>String(s||'').trim().toLocaleLowerCase('fr'),name=norm(entrant?.name);
    const drivers=eventDriversOf(ev);
    const found=drivers.filter(d=>norm(d.name)===name);
    const driver=found.length===1?Object.assign({},found[0],{model:text(entrant?.car)||found[0].model,skin:text(entrant?.skin)||found[0].skin}):{id:'',name:text(entrant?.name),model:text(entrant?.car),skin:text(entrant?.skin)};
    try{return views.driverImage(ev,driver,drivers)||'';}catch(_){return skinUrl(data,text(entrant?.car),text(entrant?.skin));}
  }
  // Durée d'une qualification écrite parmi les formats de manche (« 15 minutes qualif »), sinon ''.
  function qualifyingFromFormat(value){
    const text=String(value||'').trim();if(!/qualif/i.test(text))return '';
    const rest=text.replace(/\(?(?:de\s+)?qualif[a-zà-ÿ]*\.?\)?/gi,'').replace(/^[\s:·–-]+|[\s:·–-]+$/g,'');
    return /^\d+\s*(?:min(?:ute)?s?|mn|h(?:eure)?s?|tours?)$/i.test(rest)?rest:'';
  }
  // Format de qualification du règlement ; à défaut, celui rangé dans les formats de manche par un ancien réglage.
  function sportingQualifying(st){
    if(typeof st?.qualifying==='string')return st.qualifying.trim().slice(0,100);
    return (Array.isArray(st?.formats)?st.formats:[st?.standard,st?.long]).map(qualifyingFromFormat).find(Boolean)||'';
  }
  // Formats de manche : ceux du règlement, puis ceux attribués aux manches ou aux circuits du calendrier (sans doublon).
  function sportingFormats(ev){
    const data=ev?.data||{},st=data.eventInfo?.sportingStructured||{},seen=new Set(),out=[];
    const add=v=>{const f=cleanFormat(text(v));if(!f||f==='Aucune'||qualifyingFromFormat(f))return;const k=formatKey(f);if(seen.has(k))return;seen.add(k);out.push(f);};
    (Array.isArray(st.formats)?st.formats.slice(0,6):[st.standard,st.long]).forEach(add);
    for(const map of [data.roundFormats,data.trackFormats])if(map&&typeof map==='object'&&!Array.isArray(map))Object.values(map).slice(0,60).forEach(add);
    return out.slice(0,8);
  }
  function structuredSportingPanel(ev){
    const info=ev?.data?.eventInfo||{},st=info.sportingStructured;if(!st||typeof st!=='object')return '';
    const cfg=ev.points_config||{},lola=['lola-t290-2026','lola-t290-gdsp-championnat-2026'].includes(ev.slug),scale=Array.isArray(cfg.pointsScale)?cfg.pointsScale:[41,38,35,32,30,28,26,24,22,20,18,17,16,15,14,13,12,11,10,9,8,7,6,5,4,3,2,1];
    const fastest=Number(cfg.fastestLapPoints)>0?Number(cfg.fastestLapPoints):Number(cfg.bestLapPoints)||0,pole=cfg.polePoints===undefined?1:Number(cfg.polePoints)||0,jokerCount=cfg.jokerCount??5;
    const joker=typeof cfg.jokerEnabled==='boolean'?cfg.jokerEnabled:(lola?true:!['open','fiesta','trackday'].includes(ev.kind)&&Number(jokerCount)>0);
    const format=sportingFormats(ev).join(' · ');
    const rows=[{label:'Événement',value:kindLabel(ev.kind)},{label:'Voiture',value:text(info.car)||'À renseigner'}];const qualifying=sportingQualifying(st);if(qualifying)rows.push({label:'Qualification',value:qualifying});if(format)rows.push({label:'Manche',value:format});
    rows.push({label:'Distribution des points',scale},{label:'Manche à course unique',value:ev.slug==='lola-t290-gdsp-championnat-2026'||cfg.doubleLongRaces!==false?'Points doublés (×2)':'Barème standard'},{label:'Bonus Pole Qualif',value:pole?'+'+pole+' point(s)':'Aucun'},{label:'Meilleur Temps en course',value:fastest?'+'+fastest+' point(s)':'Aucun'},{label:'Règle Joker',value:!joker?'Sans Joker':lola?'1 pire manche décomptée':Number(jokerCount)>0?jokerCount+' meilleures manches':'Toutes les manches'});
    const clean=a=>(Array.isArray(a)?a:[]).slice(0,12).filter(r=>r&&typeof r==='object'&&(text(r.label)||text(r.value)));
    rows.push(...clean(st.extra));if(st.free&&typeof st.free==='object')for(const r of clean(st.free.rows))rows.push({label:(text(st.free.title)||'Rubrique libre')+' · '+text(r.label),value:r.value});
    const formats=sportingFormats(ev),tiles=[...(qualifying?[['Qualification',qualifying]]:[]),...(formats.length?formats.map((f,i)=>[formats.length>1?'Format '+(i+1):'Format',f]):[['Événement',kindLabel(ev.kind)]]),['Victoire',(scale[0]||0)+' pts'],['Joker',!joker?'Sans':lola?'1 manche':Number(jokerCount)>0?jokerCount+' meilleures':'Aucune']];
    return `<section class="panel sporting"><div class="eyebrow">Règlement sportif</div><div class="rule-tiles">${tiles.map(([k,v])=>`<div><small>${esc(k)}</small><b>${esc(String(v).replace(/\bminutes?\b/gi,'min'))}</b></div>`).join('')}</div><details class="session-detail"><summary>Barème, bonus et règles complètes</summary>${rows.map(r=>r.scale?`<div class="rule-row rule-row-wide"><b>${esc(r.label)}</b><span class="points-scale">${r.scale.map((v,i)=>`<span><small>P${i+1}</small>${esc(v)}</span>`).join('')}</span></div>`:`<div class="rule-row"><b>${esc(r.label)}</b><span>${rich(r.value)}</span></div>`).join('')}</details></section>`;
  }
  // Bouton « Partager » : menu de partage du téléphone, sinon copie du lien.
  function shareButton(title){return `<button type="button" class="btn secondary share-btn" data-share data-share-title="${esc(title)}">Partager</button>`;}
  // Insère des boutons juste sous le titre principal d'une page déjà construite.
  function afterTitle(html,extra){const slot='<!--profile-actions-->',k=html.indexOf(slot);if(k>=0)return html.slice(0,k)+extra+html.slice(k+slot.length);const i=html.indexOf('</h1>');return i<0?html+extra:html.slice(0,i+5)+extra+html.slice(i+5);}
  // Manche à venir → fichier agenda (.ics) d'une journée entière : l'heure de départ
  // n'est pas enregistrée de façon structurée, le « rendez-vous » est repris en description.
  function icsEscape(value){return String(value||'').replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\r?\n/g,'\\n');}
  function icsFor(ev,round,info,origin,now=Date.now()){
    if(!/^\d{4}-\d\d-\d\d$/.test(round?.day||'')||!validSlug(ev?.slug))return '';
    const start=round.day.replace(/-/g,''),next=new Date(Date.parse(round.day+'T00:00:00Z')+864e5).toISOString().slice(0,10).replace(/-/g,'');
    const stamp=new Date(now).toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z');
    const url=(origin||'')+'/mobile/#event='+encodeURIComponent(ev.slug);
    const label=text(round.label)||'Manche';
    const description=[text(info?.schedule)?'Rendez-vous : '+text(info.schedule):'',url].filter(Boolean).join('\n');
    const uid=start+'-'+ev.slug+'-'+label.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,40)+'@gdsp';
    return ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//GDSP//Application mobile//FR','CALSCALE:GREGORIAN','METHOD:PUBLISH','BEGIN:VEVENT','UID:'+uid,'DTSTAMP:'+stamp,'DTSTART;VALUE=DATE:'+start,'DTEND;VALUE=DATE:'+next,'SUMMARY:'+icsEscape(text(ev.name)+' · '+label),'DESCRIPTION:'+icsEscape(description),...(origin?['URL:'+url]:[]),'END:VEVENT','END:VCALENDAR'].join('\r\n')+'\r\n';
  }
  // Abonnement à toutes les manches de l'événement : calendrier .ics servi par le site,
  // mis à jour par l'agenda lui-même quand une date change.
  function icsSubscribeLinks(ev){
    if(!validSlug(ev?.slug)||ev.kind==='archive'||typeof location==='undefined'||!location.host)return '';
    const path='/evenements/'+encodeURIComponent(ev.slug)+'/calendrier.ics';
    const google='https://calendar.google.com/calendar/render?cid='+encodeURIComponent('webcal://'+location.host+path);
    return `<p class="row-actions" style="justify-content:flex-start;flex-wrap:wrap"><a class="pill" href="${esc(google)}" target="_blank" rel="noopener noreferrer">📅 S’abonner dans Google Agenda</a> <a class="pill" href="${esc(path)}">Toutes les manches (.ics)</a></p>`;
  }
  function icsLink(ev,round,info,origin,today){
    if(round.done||!(round.day>=today))return '';
    const ics=icsFor(ev,round,info,origin);if(!ics)return '';
    return ` <a class="pill" href="data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}" download="gdsp-${esc(ev.slug)}-${esc(round.day)}.ics">📅 Agenda</a>`;
  }
  function eventDetail(ev,defaults){
    const data=ev.data&&typeof ev.data==='object'?ev.data:{},info=data.eventInfo&&typeof data.eventInfo==='object'?data.eventInfo:{};
    const allEntries=Array.isArray(data.ahEntrants)?data.ahEntrants.filter(x=>x&&text(x.name)).slice(0,500):[];
    const entries=entrantRoles.drivers(allEntries),services=entrantRoles.services(allEntries);
    const thumb=entrantThumbSize(ev,defaults),thumbStyle=`--entrant-skin-w:${thumb.w}px;--entrant-skin-h:${thumb.h}px`;
    const rounds=calendar(data),slug=encodeURIComponent(ev.slug);
    const origin=typeof location!=='undefined'&&/^https?:\/\//.test(location.origin||'')?location.origin:'',today=new Date().toISOString().slice(0,10);
    const defaultBriefing=['lola-t290-2026','lola-t290-gdsp-championnat-2026'].includes(ev.slug)
      ?"Six manches historiques, l’esprit Gentleman Driver et tout le suivi du championnat réunis au même endroit : calendrier, classements, résultats et fiches pilotes."
      :"Retrouvez ici les informations pratiques, le calendrier, les classements et les résultats de l’événement.";
    const st=eventStandings(ev),done=rounds.filter(r=>r.done).length,signup=registrationLink(info),year=(rounds[0]?.day||'').slice(0,4);
    const chips=[rounds.length?`${done} / ${rounds.length} manches`:'',entries.length?`${entries.length} pilotes`:'',text(info.car)].filter(Boolean);
    const nextIndex=rounds.findIndex(r=>!r.done);
    const calRows=rounds.map((r,i)=>{const w=st?.winners.get(r.day)||[];return `<div class="cal-row${i===nextIndex?' is-next':''}"><b class="cal-num">M${i+1}</b><div><b>${esc(text(data?.roundNames?.[r.day]).slice(0,120)||r.label)}</b><small>${esc(dateLabel(r.day))}${roundFormat(data,r)?' · '+esc(roundFormat(data,r)):''}${w.length?' · '+esc(w.join(', ')):r.done?'':i===nextIndex?' · à venir':''}${r.choice&&!r.choice.chosen&&!r.done?' · au choix des pilotes':''}</small>${choiceOptions(data,r)}${pollSlot(data,r)}</div>${r.done?`<span class="row-actions"><a class="pill" href="#detail=${slug}">Résultats</a><a class="pill" href="#replay=${slug}">Replay</a></span>`:(icsLink(ev,r,info,origin,today)?`<span class="row-actions">${icsLink(ev,r,info,origin,today)}</span>`:'<span class="pill">À venir</span>')}</div>`;}).join('');
    const pod=st&&st.top.length>=3&&st.points(st.top[0])>0?[1,0,2].map(i=>{const x=st.top[i];return `<a class="podium-step podium-${i+1}" href="#detail=${slug}"><span class="podium-avatar" aria-hidden="true">${esc(initials(x.name))}</span><b>${esc(x.name)}</b><small>${esc(st.points(x))} pts</small><span class="podium-block"><span class="sr-only">${i+1}ᵉ place</span><span aria-hidden="true">${i+1}</span></span></a>`;}).join(''):'';
    return `<section class="event-hero">${GDSP_STRIPES}<a class="back" href="#events">← Tous les événements</a><div class="eyebrow">${esc(kindLabel(ev.kind))} · Assetto Corsa</div><h1 class="page-title">${esc(ev.name)}</h1><p>${esc([kindName(ev.kind)+(year?' '+year:''),rounds.length?rounds.length+' manche'+(rounds.length>1?'s':''):''].filter(Boolean).join(' · '))}</p>${chips.length?`<div class="hero-chips">${chips.map(c=>`<span>${esc(c)}</span>`).join('')}</div>`:''}<div class="page-actions">${shareButton(ev.name)}${signup?`<a class="btn secondary" href="${esc(signup)}" target="_blank" rel="noopener noreferrer">S’inscrire</a>`:''}</div></section>`
      +`<section class="panel"><div class="eyebrow">Briefing</div><h2>Briefing & informations</h2><p>${briefingRich(text(info.briefing)||defaultBriefing)}</p>${text(info.car)?`<p><b>Voiture :</b> ${esc(info.car)}</p>`:''}${text(info.schedule)?`<p><b>Rendez-vous :</b> ${rich(info.schedule)}</p>`:''}${!info.sportingStructured&&text(info.formatText)?`<p><b>Format :</b> ${rich(info.formatText)}</p>`:''}</section>`
      +structuredSportingPanel(ev)
      +`<section class="panel"><div class="card-head"><div class="eyebrow">Calendrier</div>${rounds.length?`<span class="muted">${done} sur ${rounds.length} courue${done>1?'s':''}</span>`:''}</div>${rounds.length?calRows+icsSubscribeLinks(ev):'<p>Le calendrier n’est pas encore renseigné.</p>'}</section>`
      +(!done&&ev.kind!=='archive'&&rounds.length?`<section class="panel" data-practice-times="${esc(ev.slug)}" hidden></section>`:'')
      +(pod?`<section class="panel"><div class="card-head"><div class="eyebrow">Classement ${done<rounds.length?'provisoire':'final'}</div><a class="card-link" href="#detail=${slug}">Complet →</a></div><div class="podium event-podium">${pod}</div></section>`:'')
      +(entries.length?`<section class="panel"><div class="eyebrow">Inscriptions AssettoHosting</div><h2>${entries.length} pilote${entries.length>1?'s':''} engagé${entries.length>1?'s':''}</h2><p class="muted">Liste distincte des résultats et du classement.</p>${entries.map(d=>{const img=entrantImage(ev,d);return `<div class="row"><div><b>${entrantFlag(ev,d)}${esc(d.name)}</b><small>${esc(text(d.team)||'Équipe non renseignée')}</small></div>${img?`<img class="entrant-skin" data-livery-image src="${esc(img)}" alt="Livrée de ${esc(d.name)}" loading="lazy" style="${thumbStyle}">`:`<span class="muted">${esc(readable(d.car))}</span>`}</div>`;}).join('')}</section>`:'')
      +(services.length?`<section class="panel"><h2>Véhicules de service</h2><p class="muted">Ces inscriptions sont conservées mais ne sont pas comptées comme pilotes : ${services.map(e=>esc(e.name)+' ('+esc(entrantRoles.serviceRole(e))+')').join(', ')}. Les résultats et classements restent inchangés.</p></section>`:'')
;
  }
  // « Mon pilote » dans le direct : le direct ne transmet pas d'identifiant Steam,
  // la correspondance se fait sur le nom exact (casse ignorée) et seulement s'il est unique.
  const sameName=(a,b)=>text(a).toLocaleLowerCase('fr')===text(b).toLocaleLowerCase('fr');
  function liveMine(cars,myName){
    if(!text(myName))return null;
    const found=cars.filter(c=>sameName(c.name,myName));
    return found.length===1?found[0]:null;
  }
  function fmtGap(ms){
    if(!Number.isFinite(ms))return '—';
    const abs=Math.abs(ms),m=Math.floor(abs/60000),sec=((abs%60000)/1000).toFixed(1);
    return (m?m+':'+sec.padStart(4,'0'):sec)+' s';
  }
  function liveMinePanel(cars,mine){
    if(!mine)return '';
    const ordered=cars.filter(c=>Number.isFinite(Number(c.position))).sort((a,b)=>Number(a.position)-Number(b.position));
    const i=ordered.indexOf(mine),ahead=i>0?ordered[i-1]:null,behind=i>=0&&i<ordered.length-1?ordered[i+1]:null;
    const gap=(a,b)=>Number.isFinite(a?.gapMs)&&Number.isFinite(b?.gapMs)?fmtGap(Math.abs(a.gapMs-b.gapMs)):'—';
    const side=(label,car,cls,empty)=>car?`<div class="live-gap ${cls}"><small>${label} · P${esc(car.position)}</small><b>${esc(gap(mine,car))}</b><span>${esc(car.name||'Pilote')}</span></div>`:`<div class="live-gap"><small>${label}</small><b>—</b><span>${empty}</span></div>`;
    return `<section class="panel live-mine"><div class="card-head"><div class="eyebrow">Mon pilote</div><span class="muted">${esc(mine.name)}</span></div><div class="live-mine-grid">${side('Devant',ahead,'ahead','En tête')}<b class="live-mine-pos">${mine.position!=null?'P'+esc(mine.position):'—'}</b>${side('Derrière',behind,'behind','Personne')}</div><p class="muted">${esc(mine.laps??0)} tours${mine.inPit?' · aux stands':''} · Dernier ${esc(mine.lastLap||'—')} · Meilleur ${esc(mine.bestLap||'—')}</p>${ahead||behind?'<p class="muted live-mine-note">Écarts estimés à partir de la progression sur le tour.</p>':''}</section>`;
  }
  function liveTrackMapHtml(data,mapData,open=true,mine=null){
    const status=data?.status||{},server=data?.server||{};
    if(status.mode!=='acsp'||!server.track||!mapData||!mapData.available||!text(mapData.path))return '';
    if(mapData.sourceTrack&&mapData.sourceTrack!==server.track)return '';
    if((mapData.sourceLayout||'')!==(server.trackConfig||''))return '';
    const p=mapData.projection;
    if(!p||![p.scale,p.originX,p.originY].every(Number.isFinite))return '';
    const cars=(Array.isArray(data?.cars)?data.cars:[]).filter(c=>c&&c.connected===true);
    let dots='',plotted=0;
    for(const car of cars){
      const pos=car.worldPosition;
      if(!pos||!Number.isFinite(pos.x)||!Number.isFinite(pos.z))continue;
      const x=pos.x*p.scale+p.originX,y=pos.z*p.scale+p.originY;
      if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>1000||y<0||y>560)continue;
      plotted++;
      const label=car.position!=null?`P${car.position} ${car.name||'Pilote'}`:(car.name||'Pilote'),lead=Number(car.position)===1;
      const fill=car===mine?'#d5a14c':lead?'#a23628':car.inPit?'#8a948f':'#102a32';
      dots+=`<g><title>${esc(label)}</title><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${car===mine?13:10}" fill="${fill}" stroke="#f4ecd8" stroke-width="3.5"/>${car===mine||lead?`<text x="${(x+14).toFixed(1)}" y="${(y-12).toFixed(1)}" font-size="20" font-weight="800" fill="#102a32" paint-order="stroke" stroke="#f1ead9" stroke-width="5">${esc(car===mine?`P${car.position??'?'} · vous`:label)}</text>`:''}</g>`;
    }
    return `<details class="live-map-details" data-live-map${open?' open':''}><summary><b>Carte en direct</b><span>${plotted} voiture${plotted>1?'s':''} localisée${plotted>1?'s':''} · replier / déplier</span></summary><div class="live-map-body"><svg class="live-map-svg" role="img" aria-label="Carte du circuit et positions en direct" viewBox="0 0 1000 560"><path d="${esc(mapData.path)}" fill="none" stroke="#2b4a52" stroke-width="26" stroke-linejoin="round" stroke-linecap="round"/><path d="${esc(mapData.path)}" fill="none" stroke="#3d5f67" stroke-width="16" stroke-linejoin="round" stroke-linecap="round"/>${dots}</svg><p class="live-map-legend"><span><i style="background:#a23628"></i>Leader</span><span><i style="background:#d5a14c"></i>Mon pilote</span><span><i style="background:#8a948f"></i>Aux stands</span></p><p class="live-map-hint">Les voitures sans position reçue ne sont pas tracées.</p></div></details>`;
  }
  function liveView(data,selector,source,mapData,mapOpen=true,myName=''){
    const status=data?.status||{},server=data?.server||{};
    const cars=(Array.isArray(data?.cars)?data.cars:[]).filter(c=>c&&c.connected===true);
    const mine=liveMine(cars,myName);
    const ordered=cars.slice().sort((a,b)=>(Number.isFinite(Number(a.position))?Number(a.position):999)-(Number.isFinite(Number(b.position))?Number(b.position):999));
    const rows=ordered.map(c=>`<div class="result-row${c===mine?' is-mine':''}"><span class="position">${esc(c.position??'—')}</span><div class="result-person"><b>${esc(c.name||'Pilote')}${c===mine?' <span class="pill mine-pill">MOI</span>':''}${c.inPit?' <span class="pill pit-pill">STAND</span>':''}</b><small>Meilleur ${esc(c.bestLap||'—')} · dernier ${esc(c.lastLap||'—')} · ${esc(c.laps??0)} t.</small></div><div class="score"><b>${esc(c.gap==='leader'?'Leader':c.gap||'—')}</b></div></div>`).join('');
    const mapSection=liveTrackMapHtml(data,mapData,mapOpen,mine),leadLaps=Math.max(0,...cars.map(c=>Number(c.laps)||0));
    return `<div class="live-head"><div><div class="eyebrow live-eyebrow"><span class="live-dot" aria-hidden="true"></span>En direct · ${esc(server.name||'Serveur GDSP')}</div><h1 class="page-title">${esc(readable(server.track)||'Le direct')}</h1><p class="muted">${esc(status.status||'État indisponible')} · actualisé toutes les 10 s</p></div>${cars.length?`<div class="live-laps"><b>${leadLaps}</b><small>tours</small></div>`:''}</div>${selector||''}${liveMinePanel(cars,mine)}${mapSection}<section class="panel live-board"><div class="card-head"><h2>Classement live</h2><span class="muted">écart au leader</span></div>${rows||'<p>Aucune voiture connectée pour le moment.</p>'}<button class="btn secondary" type="button" data-retry>Actualiser</button></section><a class="more-link" href="${esc(liveUrl('/live-timing',source))}" target="_blank" rel="noopener noreferrer">Ouvrir le live complet ↗</a>`;
  }
  function telemetryView(summary){
    const cars=Array.isArray(summary?.cars)?summary.cars:[];
    const cards=cars.map(c=>`<section class="panel"><h2>${esc(c.car||'Voiture')}</h2><p class="muted">${esc([c.track,c.trackConfig,c.driverName].filter(Boolean).join(' · '))}</p><dl class="spec-list">${[['Tours',c.laps],['Meilleur tour',window.gdspMobileEventViews.formatTime(c.bestLapMs)],['Tour médian',window.gdspMobileEventViews.formatTime(c.medianLapMs)],['Carburant par tour',c.fuelPerLap==null?'—':c.fuelPerLap+' L'],['Usure par tour',c.tyreWearPerLap==null?'—':c.tyreWearPerLap+' %'],['Vitesse maximale',c.speedMaxKmh==null?'—':c.speedMaxKmh+' km/h']].map(([k,v])=>`<div><dt>${esc(k)}</dt><dd>${esc(v??'—')}</dd></div>`).join('')}</dl></section>`).join('');
    return `<a class="back" href="#more">← Menu</a><div class="eyebrow">Administration sécurisée</div><h1 class="page-title">Télémétrie</h1><p>${esc(summary?.rows??0)} tours mesurés · synthèse globale</p>${cards||'<section class="panel"><p>Aucun tour enregistré.</p></section>'}<p class="muted">Filtres, export et modification des séances restent sur le site complet.</p><a class="more-link" href="/telemetry" target="_blank" rel="noopener noreferrer">Ouvrir la télémétrie complète ↗</a>`;
  }
  // ---- Refonte 2026-12 : accueil, palmarès, menu ----
  const ICONS={
    trophy:'<path d="M8 21h8"/><path d="M12 17v4"/><path d="M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M7 6H4v2a3 3 0 0 0 3 3"/><path d="M17 6h3v2a3 3 0 0 1-3 3"/>',
    shield:'<path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
    server:'<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
    gauge:'<path d="M12 14l4-4"/><path d="M3.5 18a9 9 0 1 1 17 0z"/>',
    scale:'<path d="M12 4v16M5 20h14M6 8h12M6 8l-3 6a3 3 0 0 0 6 0zM18 8l-3 6a3 3 0 0 0 6 0z"/>',
    monitor:'<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    chevron:'<path d="M9 5l7 7-7 7"/>',
    external:'<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    download:'<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'
  };
  const icon=(name,size=20)=>`<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]||''}</svg>`;
  const initials=name=>{const parts=text(name).split(/\s+/).map(p=>p.replace(/[^\p{L}\p{N}]/gu,'')).filter(Boolean);if(!parts.length)return '?';return (parts.length>1?parts[0][0]+parts[parts.length-1][0]:parts[0].slice(0,2)).toUpperCase();};
  // Nom d'une manche courue : intitulé du calendrier s'il existe, sinon identifiant du circuit lisible.
  function roundLabel(ev,round){
    const day=String(round?.date||'').slice(0,10),entry=calendar(ev?.data).find(c=>c.done&&c.day===day);
    return entry?entry.label:readable(round?.track)||'Circuit à confirmer';
  }
  // Prochaine manche programmée parmi les événements chargés (aujourd'hui compris).
  function nextRound(events,today){
    let best=null;
    for(const ev of Array.isArray(events)?events:[]){
      const rounds=calendar(ev?.data),index=rounds.findIndex(r=>!r.done&&r.day>=today);if(index<0)continue;
      const r=rounds[index];
      if(!best||r.day<best.round.day)best={ev,round:r,number:index+1,total:rounds.length};
    }
    return best;
  }
  // Podium de la dernière course importée d'un événement (résultats déjà calculés).
  function lastRace(calculated){
    const rounds=Array.isArray(calculated?.rounds)?calculated.rounds:[];
    for(let i=rounds.length-1;i>=0;i--){
      const races=(rounds[i].sessions||[]).filter(s=>s.type==='RACE');
      for(let j=races.length-1;j>=0;j--){
        const top=(races[j].results||[]).filter(p=>!(p._dq||p.disqualified||p.comDQ||p.comDNS||p.comDNF)&&(p.laps||0)>0).slice(0,3);
        if(top.length)return {round:rounds[i],race:races.length>1?j+1:0,top};
      }
    }
    return null;
  }
  function liveBanner(status){
    if(!status||!status.enabled)return '';
    const state=text(status.status?.status).toLowerCase(),server=status.server||{};
    if(!state||/offline|stopp|indispon|arr[eê]t|error|erreur/.test(state))return '';
    const where=[text(server.name),readable(server.track)].filter(Boolean).join(' · ');
    return `<a class="live-banner" href="#live"><span class="live-dot" aria-hidden="true"></span><span><b>En piste maintenant</b><small>${esc(where||'Serveur GDSP')}${status.status?.status?' · '+esc(status.status.status):''}</small></span><span class="live-banner-go">Suivre →</span></a>`;
  }
  function nextRoundCard(found,origin,today){
    if(!found)return '';
    const {ev,round,number,total}=found,info=ev.data?.eventInfo||{},d=new Date(round.day+'T12:00:00Z');
    const day=Number.isFinite(d.getTime())?new Intl.DateTimeFormat('fr-FR',{weekday:'short',timeZone:'UTC'}).format(d).replace('.',''):'';
    const num=Number.isFinite(d.getTime())?d.getUTCDate():'';
    const month=Number.isFinite(d.getTime())?new Intl.DateTimeFormat('fr-FR',{month:'short',timeZone:'UTC'}).format(d).replace('.',''):'';
    return `<section class="panel next-round"><div class="card-head"><div class="eyebrow">Prochaine manche</div><span class="muted">M${esc(number)} sur ${esc(total)}</span></div><div class="next-round-body"><div class="date-tile" aria-hidden="true"><small>${esc(day)}</small><b>${esc(num)}</b><small>${esc(month)}</small></div><div><h2>${esc(round.label)}</h2><p class="muted">${esc(ev.name)} · ${esc(dateLabel(round.day))}${text(info.schedule)?' · '+esc(info.schedule):''}</p></div></div><div class="page-actions"><a class="btn" href="#event=${encodeURIComponent(ev.slug)}">Briefing</a>${icsLink(ev,round,info,origin,today).replace(' class="pill"',' class="btn secondary"').replace('📅 ','')}${registrationLink(info)?`<a class="btn secondary" href="${esc(registrationLink(info))}" target="_blank" rel="noopener noreferrer">Inscription</a>`:''}</div></section>`;
  }
  function raceTime(ms){ms=Number(ms);if(!Number.isFinite(ms)||ms<=0)return '';const h=Math.floor(ms/3600000),m=Math.floor(ms%3600000/60000),sec=((ms%60000)/1000).toFixed(3).padStart(6,'0');return h?`${h}:${String(m).padStart(2,'0')}:${sec}`:`${m}:${sec}`;}
  function lastRaceCard(ev,found){
    if(!found)return '';
    const title=`M${found.round.number} · ${roundLabel(ev,found.round)}${found.race?' · course '+found.race:''}`;
    return `<section class="panel last-race"><div class="eyebrow">Dernière course · ${esc(title)}</div><h2>${esc(ev.name)}</h2>${found.top.map((p,i)=>{const lead=found.top[0],gap=i&&Number(p.time)>0&&Number(lead.time)>0&&(p.laps||0)===(lead.laps||0)?'+'+((p.time-lead.time)/1000).toFixed(3):i&&(lead.laps||0)>(p.laps||0)?'+'+((lead.laps||0)-(p.laps||0))+' t.':'';return `<div class="result-row podium-${i+1}"><span class="position">${i+1}</span><div class="result-person"><b>${esc(p.name||'Pilote')}</b><small>${esc(p.team||'Indépendant')}</small></div><span class="score"><b>${esc(i?gap:raceTime(p.time))}</b></span></div>`;}).join('')}<div class="page-actions"><a class="btn" href="#detail=${encodeURIComponent(ev.slug)}">Résultats complets</a><a class="btn secondary" href="#replay=${encodeURIComponent(ev.slug)}">Replay</a></div></section>`;
  }
  const LEVEL_NAMES={1:'Élite',2:'Confirmé',3:'Intermédiaire',4:'Débutant'};
  // Carte « Mon pilote » : rang Global, victoires, podiums et dernière course (sans équipe : elle change selon l'événement).
  function myDriverTiles(rating,index,count,rows){
    if(!rating)return '<p class="muted">Pas encore au classement global (5 courses minimum).</p>';
    rows=Array.isArray(rows)?rows:[];
    const finished=rows.filter(r=>!r.status),wins=finished.filter(r=>r.position===1).length,podiums=finished.filter(r=>r.position<=3).length;
    const last=rows.slice().sort((a,b)=>String(b.date||'').localeCompare(String(a.date||'')))[0];
    const track=t=>String(t||'Circuit inconnu').replace(/[_-]+/g,' ').replace(/\b\p{L}/gu,c=>c.toLocaleUpperCase('fr'));
    const lastLine=last?`<p class="my-driver-last">Dernière course : <b>${last.status?esc(last.status):last.position===1?'vainqueur':'P'+esc(last.position)}</b> à ${esc(track(last.track))}${last.eventName?' · '+esc(last.eventName):''}</p>`:'';
    return `<p class="my-driver-sub"><span class="pill level-pill">N${esc(rating.level)} · ${esc(LEVEL_NAMES[rating.level]||'')}</span> Pilote Global · ${esc(rating.count)} courses</p><div class="stat-tiles"><div><b>${esc(index+1)}ᵉ</b><small>Global · sur ${esc(count)}</small></div><div><b>${wins}</b><small>victoire${wins>1?'s':''}</small></div><div><b>${podiums}</b><small>podium${podiums>1?'s':''}</small></div></div>${lastLine}`;
  }
  // Palmarès : mêmes règles que le Hall of Fame du site (résultats corrigés par la Commission).
  function hallOfFame(events,calc){
    const counts=new Map(),champions=[],current=[],records=new Map(),winners=new Set(),tracks=new Set();let races=0;
    const add=(p,key)=>{if(!p||p.id==null||!text(p.name))return;const id=String(p.id);if(!counts.has(id))counts.set(id,{id,name:text(p.name),wins:0,fastest:0,poles:0,races:0});counts.get(id)[key]++;};
    const out=p=>!!(p._dq||p.disqualified||p.comDQ||p.comDNS);
    for(const ev of Array.isArray(events)?events:[]){
      const origin=ev?.points_config?.originalKind,archived=ev?.kind==='archive'&&['championship','cup','endurance','annual'].includes(origin);
      let c;try{c=calc(archived?{...ev,kind:origin}:ev);}catch(_){continue;}
      for(const r of Array.isArray(c?.rounds)?c.rounds:[])for(const s of r.sessions||[]){
        const res=Array.isArray(s.results)?s.results:[];
        if(s.type==='QUALIFY'){add(res.find(p=>!out(p)&&(p.laps||0)>=2&&Number(p.best)>0),'poles');continue;}
        if(s.type!=='RACE')continue;
        const started=new Set((s.laps||[]).map(l=>l?.id));res.filter(p=>!p.comDNS&&((p.laps||0)>0||started.has(p.id))).forEach(p=>add(p,'races'));
        const fin=res.filter(p=>!out(p)&&!p.comDNF&&(p.laps||0)>0);if(!fin.length)continue;
        races++;if(text(r.track))tracks.add(r.track);add(fin[0],'wins');winners.add(String(fin[0].id));
        const fast=fin.filter(p=>Number(p.best)>0).sort((a,b)=>a.best-b.best)[0];
        if(fast){add(fast,'fastest');const old=records.get(r.track);if(text(r.track)&&(!old||fast.best<old.best))records.set(r.track,{track:r.track,label:roundLabel(ev,r),round:Number.isInteger(r.number)?r.number:null,best:fast.best,name:text(fast.name),event:text(ev.name)});}
      }
      if(!archived&&['championship','cup','endurance','annual'].includes(ev?.kind)&&Array.isArray(c?.standings)&&c.standings.length){
        const value=c.jokerEnabled!==false?'joker':'total',top=c.standings.slice().sort((a,b)=>(Number(b[value])||0)-(Number(a[value])||0))[0];
        const cal=calendar(ev.data||{}),next=cal.findIndex(x=>!x.done);
        if(top&&(Number(top[value])||0)>0)current.push({event:text(ev.name),kind:ev.kind,leader:text(top.name),next:next>=0?next+1:null,car:text(ev.data?.eventInfo?.car)});
      }
      if(archived&&Array.isArray(c?.standings)&&c.standings.length){
        const value=c.jokerEnabled!==false?'joker':'total',max=Math.max(0,...c.standings.map(x=>Number(x[value])||0));
        if(max>0)champions.push({event:text(ev.name),kind:origin,day:eventOccurredDay(ev),winners:c.standings.filter(x=>(Number(x[value])||0)===max).map(x=>text(x.name))});
      }
    }
    const list=key=>[...counts.values()].filter(x=>x[key]>0).sort((a,b)=>b[key]-a[key]||a.name.localeCompare(b.name,'fr'));
    champions.sort((a,b)=>String(b.day).localeCompare(String(a.day)));
    return {races,winners:winners.size,tracks:tracks.size,wins:list('wins'),poles:list('poles'),fastest:list('fastest'),starts:list('races'),champions,current,records:[...records.values()].sort((a,b)=>(a.label||'').localeCompare(b.label||'','fr'))};
  }
  // Recherche (loupe de l'en-tête) : événements et pilotes, filtrés pendant la saisie.
  function searchView(events,pilots,ranked){
    const key=v=>esc(text(v).toLocaleLowerCase('fr'));
    const evRows=(Array.isArray(events)?events:[]).filter(e=>validSlug(e?.slug)&&text(e.name)).map(e=>`<a class="global-row" href="#event=${encodeURIComponent(e.slug)}" data-driver-item data-search="${key(e.name+' '+kindLabel(e.kind))}"><span class="menu-ico">${icon('trophy',18)}</span><span class="global-row-id"><strong>${esc(e.name)}</strong><small>${esc(kindLabel(e.kind))}</small></span>${icon('chevron',18)}</a>`).join('');
    const pRows=(Array.isArray(pilots)?pilots:[]).map(x=>{const inner=`<span class="podium-avatar small" aria-hidden="true">${esc(initials(x.name))}</span><span class="global-row-id"><strong>${esc(x.name)}</strong><small>${ranked.has(x.id)?'Classé au Global':'Pas encore classé'} · ${esc(x.count)} course${x.count>1?'s':''}</small></span>`;return ranked.has(x.id)?`<a class="global-row" href="#global-driver=${encodeURIComponent(x.id)}" data-driver-item data-search="${key(x.name)}">${inner}${icon('chevron',18)}</a>`:`<div class="global-row is-unranked" data-driver-item data-search="${key(x.name)}">${inner}</div>`;}).join('');
    return `<div class="eyebrow">GDSP</div><h1 class="page-title">Rechercher</h1><label class="search-field"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><span class="sr-only">Rechercher un événement ou un pilote</span><input type="search" data-driver-search placeholder="Événement ou pilote" autocomplete="off"></label><p class="muted" data-search-empty hidden>Aucun résultat.</p>${evRows?`<div class="section-title"><h2>Événements</h2></div><section class="panel global-rows">${evRows}</section>`:''}${pRows?`<div class="section-title"><h2>Pilotes</h2></div><section class="panel global-rows">${pRows}</section>`:''}`;
  }
  function lapTime(ms){if(!Number.isFinite(ms)||ms<=0)return '—';const m=Math.floor(ms/60000),s=((ms%60000)/1000).toFixed(3);return m+':'+s.padStart(6,'0');}
  function hofView(h,myName){
    const board=(key,rows,unit,value=x=>x[key],detail=null)=>{
      const max=rows[0]?.[key]||1;
      const items=rows.slice(0,15).map((x,i)=>`<div class="hof-row${sameName(x.name,myName)?' is-mine':''}"><span class="position">${i+1}</span><div class="result-person"><b>${esc(x.name)}${sameName(x.name,myName)?' <span class="pill mine-pill">MOI</span>':''}</b>${detail?`<small>${esc(detail(x))}</small>`:''}<span class="hof-bar" aria-hidden="true"><i style="width:${Math.max(4,Math.round(x[key]/max*100))}%"></i></span></div><b class="hof-count">${esc(value(x))}</b></div>`).join('');
      return items||`<p class="muted">Aucun${unit} enregistré pour le moment.</p>`;
    };
    const kinds={championship:'GDSP Super Series',endurance:'GDSP World Series',cup:'GDSP Cup Series',annual:'Course annuelle'};
    const series=['championship','endurance','cup','annual'].map(kind=>{
      const won=(h.champions||[]).filter(c=>c.kind===kind),live=(h.current||[]).filter(c=>c.kind===kind);
      const lines=won.map(c=>`<span class="hof-title-line"><b>${esc(c.event)}${c.day?' · '+esc(c.day.slice(0,4)):''}</b> ${c.winners.map(esc).join(', ')}</span>`).concat(live.map(c=>`<span class="hof-title-line">${esc(c.event)} · saison en cours<br>Leader : <b>${esc(c.leader)}</b>${c.next?' avant la M'+esc(c.next):''}</span>`));
      return `<div class="hof-title"><span class="hof-title-ico kind-${kind}">${icon('trophy')}</span><div><b class="hof-series">${esc(kinds[kind]==='Course annuelle'?'Courses annuelles':kinds[kind])}</b>${lines.length?lines.join(''):'<span class="muted">Aucun titre archivé pour le moment.</span>'}</div>${live.length?'<span class="pill pending-pill">À décerner</span>':''}</div>`;
    }).join('');
    const titleCase=v=>readable(v).replace(/(^|\s)(\p{L})/gu,(m,a,b)=>a+b.toLocaleUpperCase('fr'));
    const records=h.records.length?h.records.map(r=>`<div class="record-row">${r.round?`<span class="round-badge">M${esc(r.round)}</span>`:''}<div><b>${esc(r.label&&r.label!==readable(r.track)?r.label:titleCase(r.track))}</b><small>${esc(r.name)} · ${esc(r.event)}</small></div><b class="lap-record">${esc(lapTime(r.best))}</b></div>`).join(''):'<p class="muted">Aucun meilleur tour enregistré.</p>';
    return `<section class="hero hof-hero"><svg class="hof-cup" viewBox="0 0 24 24" width="150" height="150" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS.trophy}</svg><div class="eyebrow">Hall of Fame</div><h1>Palmarès GDSP</h1><p>Titres, victoires, pole positions et records du tour, décisions de la Commission comprises.</p><div class="stat-tiles"><div><b>${esc(h.races)}</b><small>courses</small></div><div><b>${esc(h.winners)}</b><small>vainqueurs différents</small></div><div><b>${esc(h.tracks)}</b><small>circuits</small></div></div></section>`
      +`<div class="segmented hof-tabs" role="group" aria-label="Choisir le classement"><button type="button" data-hof-tab="wins" aria-pressed="true">Victoires</button><button type="button" data-hof-tab="poles" aria-pressed="false">Poles</button><button type="button" data-hof-tab="fastest" aria-pressed="false">Meilleurs tours</button><button type="button" data-hof-tab="races" aria-pressed="false">Courses</button><button type="button" data-hof-tab="gain" aria-pressed="false">Progression</button></div>`
      +`<section class="panel" data-hof-panel="wins"><div class="card-head"><h2>Victoires</h2><span class="muted">toutes séries</span></div>${board('wins',h.wins,'e victoire')}</section><section class="panel" data-hof-panel="poles" hidden><h2>Pole positions</h2>${board('poles',h.poles,'e pole')}</section><section class="panel" data-hof-panel="fastest" hidden><h2>Meilleurs tours en course</h2>${board('fastest',h.fastest,' meilleur tour')}</section><section class="panel" data-hof-panel="races" hidden><div class="card-head"><h2>Le plus de courses</h2><span class="muted">15 premiers</span></div>${board('races',h.starts||[],'e course')}</section><section class="panel" data-hof-panel="gain" hidden><h2>Meilleure progression</h2><p class="muted">Score Global après les 5 premières courses, comparé au score actuel. 10 courses minimum.</p>${h.progression?board('gain',h.progression,'e progression',x=>'+'+x.gain.toFixed(1),x=>`${x.from.toFixed(1)} → ${x.to.toFixed(1)} / 100`):'<p class="muted">Progression indisponible pour le moment.</p>'}</section>`
      +`<section class="panel"><h2>Titres des séries</h2>${series}</section><section class="panel"><h2>Records du tour</h2><p class="muted">Meilleur tour en course par circuit, toutes voitures confondues.</p>${records}</section><p class="muted">Statistiques calculées à partir des résultats importés, décisions de course comprises.</p>`;
  }
  function menuRow(href,ico,title,sub,external,tone=''){
    return `<a class="menu-row" href="${href}"${external?' target="_blank" rel="noopener noreferrer"':''}><span class="menu-ico ${tone}">${icon(ico)}</span><span><b>${title}</b><small>${sub}</small></span>${icon(external?'external':'chevron',18)}</a>`;
  }
  function menuView(session,canInstall){
    // L'administration n'est montrée qu'une fois la session admin ouverte (menu pilote en haut).
    return `<div class="eyebrow">Votre espace GDSP</div><h1 class="page-title">Menu</h1>`
      +(session?.authenticated?`<section class="panel menu-admin"><div class="card-head"><div class="eyebrow">Administration</div><span class="pill pill-ok">Connecté · admin</span></div>${menuRow('#service=admin','shield','Administration','Mise à jour du site, outils, connexion',false,'dark')}${menuRow('/race-control/app.html','server','GDSP Race Control','Serveurs, événements, mods, course 2')}${menuRow('#service=telemetry','gauge','Télémétrie','Tours mesurés, synthèse globale')}</section>`:'')
      +`<section class="panel">${menuRow('/commission','scale','Commission de course','Signaler ou examiner un incident',true,'gold')}${menuRow('/','monitor','Site complet','Version ordinateur de GDSP',true,'paper')}</section>`
      +`<section class="panel"><h2>Installer l’application</h2><p class="muted">Sur Android, utilise « Installer l’application » dans le menu du navigateur. Sur iPhone, touche Partager puis « Sur l’écran d’accueil ».</p>${canInstall?`<button class="btn" type="button" data-install>${icon('download',18)} Installer GDSP</button>`:''}<p class="muted">Une connexion est nécessaire pour les données et le direct ; aucun résultat n’est conservé hors ligne.</p></section>`;
  }
  if(typeof module!=='undefined'&&module.exports)module.exports={choiceOptions,pollSlot,sportingFormats,structuredSportingPanel,nextRound,lastRace,hallOfFame,hofView,menuView,liveBanner,lapTime,esc,validSlug,icsFor,shareButton,afterTitle,filteredEvent,calendar,eventCard,eventDetail,liveTrackMapHtml,liveView,isDeletedEvent,filterEventsList,dateLabel,eventOccurredDay,sortArchivesByDate,groupArchivesByYear,archivesSectionHtml,classifyHomeEvents,homeEventGroups};
  if(typeof document==='undefined')return;
  const content=document.getElementById('content');let serial=0,installPrompt=null,liveTimer=null,liveMapCache={key:'',data:null},liveMapOpen=true;
  const request=async path=>{const r=await fetch(path,{cache:'no-cache',credentials:'same-origin'});if(!r.ok)throw new Error('Service indisponible (HTTP '+r.status+').');const body=await r.json();return /^\/api\/events\/[^/?]+$/.test(path)?filteredEvent(body):body;};
  // Annuaire global des pilotes (nationalités → drapeaux), commun à tous les événements.
  // Un échec ne bloque jamais l'affichage : sans annuaire, pas de drapeau.
  let globalDriversPromise=null;
  function loadGlobalDrivers(){
    if(!globalDriversPromise)globalDriversPromise=request('/api/global-drivers')
      .then(list=>{const registry=list&&list.drivers&&typeof list.drivers==='object'&&!Array.isArray(list.drivers)?list.drivers:{};for(const views of [window.gdspMobileEventViews,window.gdspMobileProfileViews])if(views&&typeof views.setGlobalDrivers==='function')views.setGlobalDrivers(registry);})
      .catch(()=>{});
    return globalDriversPromise;
  }
  // Valeurs par défaut de mise en page du site (vignettes des engagés) : chargées en parallèle de l'événement,
  // jamais bloquantes — sans elles, réglage propre à l'événement puis 128×72.
  let layoutDefaultsPromise=null,mobileLayoutDefaults=null;
  function loadLayoutDefaults(){
    if(!layoutDefaultsPromise)layoutDefaultsPromise=request('/api/layout-settings')
      .then(j=>{mobileLayoutDefaults=j&&typeof j==='object'?j:null;})
      .catch(()=>{mobileLayoutDefaults=null;});
    return layoutDefaultsPromise;
  }
  async function loadGlobalProfiles(){
    if(!window.gdspMobileProfiles||!window.gdspMobileProfileViews)throw new Error('Moteur de profils indisponible. Recharge l’application.');
    const [events,exclusions]=await Promise.all([loadAllEvents(),request('/api/global-exclusions')]);
    if(!exclusions?.ids||typeof exclusions.ids!=='object'||Array.isArray(exclusions.ids))throw new Error('Données du classement global indisponibles.');
    return window.gdspMobileProfiles.global(events,exclusions.ids);
  }
  // Tous les événements complets (classement global, palmarès). Gardés deux minutes en mémoire.
  let allEventsCache=null;
  function cachedAllEvents(){
    if(allEventsCache&&Date.now()-allEventsCache.at<120000)return allEventsCache.promise;
    const entry={at:Date.now(),promise:loadAllEvents()};allEventsCache=entry;entry.promise.catch(()=>{if(allEventsCache===entry)allEventsCache=null;});
    return entry.promise;
  }
  async function loadAllEvents(){
    const catalog=await request('/api/events');
    if(!Array.isArray(catalog?.events))throw new Error('Données du classement global indisponibles.');
    const all=filterEventsList(catalog.events,readDeletedEvents());
    // Tout charger avant de calculer : un résultat incomplet ne doit jamais
    // être présenté comme classement global complet.
    const events=await Promise.all(all.map(async item=>{
      try{
        const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
        let response;try{response=await fetch('/api/events/'+encodeURIComponent(item.slug),{cache:'no-cache',credentials:'same-origin',signal:controller.signal});}finally{clearTimeout(timer);}
        if(!response.ok)throw new Error('HTTP '+response.status);
        const ev=await response.json();if(!ev||ev.slug!==item.slug||isDeletedEvent(ev,readDeletedEvents())||!ev.data||typeof ev.data!=='object')throw new Error('réponse invalide');
        return filteredEvent(ev);
      }catch(_){throw new Error('Classement global indisponible : tous les événements n’ont pas pu être chargés. Réessaie.');}
    }));
    return events;
  }
  async function adminRequest(path,body){
    const options=body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
    const response=await window.gdspAuth.fetch(path,options),data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||'Service indisponible.');
    return data;
  }
  // Écran d'administration (mise à jour du PC) : chargé à la première
  // ouverture de Menu → Administration seulement.
  const MOBILE_ADMIN_SRC='/mobile/mobile-admin.js?v=4';
  let mobileAdmin=null,mobileAdminPromise=null;
  function loadMobileAdmin(){
    if(mobileAdmin)return Promise.resolve(mobileAdmin);
    const ready=()=>{if(!window.gdspMobileAdmin)throw new Error('Outils d’administration incomplets. Recharge l’application.');mobileAdmin=window.gdspMobileAdmin.create({esc,show,adminRequest,content});return mobileAdmin;};
    if(window.gdspMobileAdmin)return Promise.resolve(ready());
    if(!mobileAdminPromise)mobileAdminPromise=new Promise((resolve,reject)=>{
      const script=document.createElement('script');script.src=MOBILE_ADMIN_SRC;
      script.onload=()=>{try{resolve(ready());}catch(error){reject(error);}};
      script.onerror=()=>{script.remove();reject(new Error('Outils d’administration indisponibles. Vérifie ta connexion puis réessaie.'));};
      document.head.appendChild(script);
    }).catch(error=>{mobileAdminPromise=null;throw error;});
    return mobileAdminPromise;
  }
  // « Mon pilote » : choix mémorisé uniquement sur ce téléphone (aucun compte, rien d'envoyé).
  const myDriverKey='gdsp_my_driver';
  function readMyDriver(){
    try{const v=JSON.parse(localStorage.getItem(myDriverKey)||'null');
      return v&&typeof v.id==='string'&&v.id&&v.id.length<=500&&typeof v.name==='string'&&v.name.trim()&&v.name.length<=200?{id:v.id,name:v.name.trim()}:null;}
    catch(_){return null;}
  }
  function writeMyDriver(v){try{if(v)localStorage.setItem(myDriverKey,JSON.stringify({id:v.id,name:v.name}));else localStorage.removeItem(myDriverKey);return true;}catch(_){return false;}}
  function myDriverButton(id,name){
    const mine=readMyDriver()?.id===id;
    return `<button type="button" class="btn secondary my-driver-btn" data-my-driver="${esc(id)}" data-my-driver-name="${esc(name)}" aria-pressed="${mine?'true':'false'}">${mine?'★ Mon pilote · retirer':'☆ C’est moi'}</button>`;
  }
  function myDriverHome(){
    const me=readMyDriver();if(!me)return '';
    return `<section class="panel my-driver-card"><div class="eyebrow">Mon pilote</div><div class="my-driver-id"><span class="avatar" aria-hidden="true">${esc(initials(me.name))}</span><h2>${esc(me.name)}</h2></div><div data-my-driver-rank role="status"><p class="muted">Classement global : chargement…</p></div><div class="page-actions"><a class="btn" href="#global-driver=${encodeURIComponent(me.id)}">Ma fiche pilote</a><a class="btn secondary" href="#global">Mon classement</a></div></section>`;
  }
  // Le classement global demande tous les événements : le résultat est gardé deux minutes
  // en mémoire pour l'accueil (les requêtes sont de toute façon revalidées par ETag).
  let globalCache=null;
  function rememberGlobal(promise){const entry={at:Date.now(),promise};globalCache=entry;promise.catch(()=>{if(globalCache===entry)globalCache=null;});return promise;}
  function cachedGlobalProfiles(){return globalCache&&Date.now()-globalCache.at<120000?globalCache.promise:rememberGlobal(loadGlobalProfiles());}
  async function fillMyDriverRank(version){
    const me=readMyDriver();if(!me)return;let message;
    try{
      const computed=await cachedGlobalProfiles(),ratings=computed.ratings||[],index=ratings.findIndex(r=>r.id===me.id),r=ratings[index];
      message=myDriverTiles(r,index,ratings.length,r&&typeof computed.history==='function'?computed.history(me.id):[]);
    }catch(_){message='<p class="muted">Classement global indisponible pour le moment.</p>';}
    if(version!==serial)return;
    const target=content.querySelector&&content.querySelector('[data-my-driver-rank]');if(target)target.innerHTML=message;
  }
  // Accueil : direct, prochaine manche et dernière course complétés après l'affichage.
  async function fillHome(version,events){
    const slot=sel=>version===serial&&content.querySelector?content.querySelector(sel):null;
    request(liveUrl('/api/live/status',liveSource())).then(status=>{const el=slot('[data-home-live]');if(el)el.innerHTML=liveBanner(status);}).catch(()=>{});
    const today=new Date().toISOString().slice(0,10),origin=/^https?:\/\//.test(location.origin||'')?location.origin:'';
    const full=(await Promise.all(events.slice(0,6).map(e=>request('/api/events/'+encodeURIComponent(e.slug)).catch(()=>null)))).filter(e=>e&&e.data&&typeof e.data==='object');
    if(version!==serial)return;
    for(const ev of full){const box=content.querySelector?.(`[data-home-event="${ev.slug}"]`);if(box&&validSlug(ev.slug))box.innerHTML=homeEventCard(ev);}
    const next=slot('[data-home-next]');if(next)next.innerHTML=nextRoundCard(nextRound(full,today),origin,today);
    if(!window.gdspMobileResults)return;
    let best=null;
    for(const ev of full){let found=null;try{found=lastRace(window.gdspMobileResults.calculate(ev));}catch(_){found=null;}if(found&&(!best||String(found.round.date)>String(best.found.round.date)))best={ev,found};}
    const last=slot('[data-home-last]');if(last&&best)last.innerHTML=lastRaceCard(best.ev,best.found);
  }
  const fail=message=>`<div class="error"><b>Impossible de charger les données.</b><p>${esc(message||'Vérifie ta connexion puis réessaie.')}</p><button class="btn secondary" type="button" data-retry>Réessayer</button></div>`;
  // Barre des sections d'un événement (mobile uniquement).
  const subnav=document.getElementById&&document.getElementById('event-subnav');
  const hasClassList=document.body&&document.body.classList;
  function updateSubnav(hash){
    if(!subnav)return;
    const sec=hash.match(/^(detail|pilots|car|circuit|replay)=([a-z0-9-]+)$/);
    const hub=hash.match(/^event=([a-z0-9-]+)$/);
    const driver=new URLSearchParams(hash);const driverSlug=driver.get('driver');
    const slug=(sec&&sec[2])||(hub&&hub[1])||driverSlug;
    const ok=slug&&validSlug(slug);
    subnav.hidden=!ok;
    if(hasClassList)document.body.classList.toggle('has-event-subnav',!!ok);
    if(!ok)return;
    const current=sec?sec[1]:driverSlug?'pilots':hub?'event':null;
    subnav.querySelectorAll('a[data-sub]').forEach(a=>{
      a.href='#'+a.dataset.sub+'='+slug;
      if(a.dataset.sub===current)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
    });
  }
  // Thème tiré de l'affiche (data.eventTheme) : seulement sur les pages d'un événement.
  let themedEvent=null;
  function applyEventTheme(ev){
    const T=window.GDSPEventTheme,vars=T&&ev&&ev.data?T.cssVars(ev.data.eventTheme):'';
    if(hasClassList)document.body.classList.toggle('ev-themed',!!vars);
    let tag=document.getElementById&&document.getElementById('ev-theme-vars');
    if(!vars){if(tag)tag.textContent='';return;}
    if(!tag&&document.createElement&&document.head){tag=document.createElement('style');tag.id='ev-theme-vars';document.head.appendChild(tag);}
    if(tag)tag.textContent='body.ev-themed{'+vars+'}';
  }
  async function show(background=false){
    if(liveTimer)clearTimeout(liveTimer);liveTimer=null;themedEvent=null;
    const version=++serial,hash=location.hash.slice(1)||'home',match=hash.match(/^event=([a-z0-9-]+)$/),view=hash.match(/^(detail|car|circuit|pilots|replay)=([a-z0-9-]+)$/)||hash.match(/^service=(admin|live|telemetry|servers)$/);
    const params=new URLSearchParams(hash),driverSlug=params.get('driver'),driverId=params.get('id'),globalDriver=params.get('global-driver');
    const driverRoute=driverSlug!==null,globalRoute=hash==='global'||globalDriver!==null;
    const tab=driverRoute||match||view&&['detail','car','circuit','pilots','replay'].includes(view[1])?'events':globalRoute?'global':view&&view[1]==='live'?'live':view?'more':['events','live','more','hof','search'].includes(hash)?hash:'home';
    updateSubnav(hash);
    document.querySelectorAll('[data-nav]').forEach(el=>{if(el.dataset.nav===tab)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});
    if(driverRoute||globalRoute||view&&['detail','pilots','replay'].includes(view[1]))await loadGlobalDrivers();
    if(background!==true)content.innerHTML='<div class="loading">Chargement…</div>';
    let liveActive=false,homeEvents=[];
    try{
      let html='';
      if(globalRoute){
        const computed=await rememberGlobal(loadGlobalProfiles()),views=window.gdspMobileProfileViews;
        if(globalDriver!==null){
          if(!globalDriver||globalDriver.length>500)throw new Error('Pilote invalide.');
          const rating=computed.ratings.find(r=>r.id===globalDriver),coach=window.GDSPCoach;
          if(!rating){
            // Moins de 5 courses : pas de fiche Global, mais le coach reste accessible.
            if(!coach||!computed.history(globalDriver).length)throw new Error('Pilote introuvable ou pas assez de courses pour figurer au classement global.');
            html=`<a class="back" href="#global">← Classement</a><h1 class="page-title">Fiche pilote</h1>${coach.wrap(globalDriver,'<section class="panel"><p class="muted">Pas encore assez de courses pour figurer au classement global.</p></section>')}`;
          }else{
          html=views.profile(rating,rating,computed.history(globalDriver),{global:true,rank:computed.ratings.indexOf(rating)+1,total:computed.ratings.length,trend:(()=>{try{const t=computed.rankTrend?.()?.byId;return t&&Object.prototype.hasOwnProperty.call(t,globalDriver)?t[globalDriver]:undefined;}catch(_){return undefined;}})(),trueskill:computed.trueskill,highlights:computed.highlights(globalDriver),ratedIds:computed.ratings.map(x=>x.id),medians:window.GDSPGlobalRating.profileMedians(computed.ratings),trendHtml:window.GDSPGlobalRating.profileTrendMarkup(computed.trend(globalDriver)),rhythm:computed.rhythm?.(globalDriver)||[],reperes:computed.reperes?.(globalDriver)||null,wrapBody:coach?body=>coach.wrap(globalDriver,body):null});
          html=afterTitle(html,`<div class="page-actions">${myDriverButton(rating.id,rating.name)}${shareButton(rating.name+' · GDSP')}</div>`);
          }
        }else html=views.globalList(computed,{myId:readMyDriver()?.id||''});
      }else if(driverRoute||view&&view[1]==='pilots'){
        const slug=driverRoute?driverSlug:view[2];if(!validSlug(slug)||driverRoute&&(!driverId||driverId.length>500))throw new Error('Pilote ou événement invalide.');
        const ev=await request('/api/events/'+encodeURIComponent(slug));
        if(!ev||ev.slug!==slug||!text(ev.name)||isDeletedEvent(ev,readDeletedEvents()))throw new Error('Événement indisponible.');themedEvent=ev;
        const engine=window.gdspMobileProfiles,views=window.gdspMobileProfileViews;if(!engine||!views)throw new Error('Moteur de profils indisponible. Recharge l’application.');
        const computed=engine.event(ev);
        if(driverRoute){const driver=computed.drivers.find(d=>d.id===driverId);if(!driver)throw new Error('Pilote introuvable dans cet événement.');
          html=views.profile(driver,computed.ratings.find(r=>r.id===driverId),computed.history(driverId),{slug,eventName:ev.name,event:ev,photo:views.driverImage(ev,driver,computed.drivers),rhythm:computed.rhythm?.(driverId)||[]});html=afterTitle(html,`<div class="page-actions">${shareButton(driver.name+' · '+ev.name)}</div>`);
        }else html=views.eventList(ev,computed);
      }else if(view&&['detail','car','circuit','replay'].includes(view[1])){
        const slug=view[2];if(!validSlug(slug))throw new Error('Événement invalide.');
        const ev=await request('/api/events/'+encodeURIComponent(slug));
        if(!ev||ev.slug!==slug||!text(ev.name)||isDeletedEvent(ev,readDeletedEvents()))throw new Error('Événement indisponible.');themedEvent=ev;
        const views=window.gdspMobileEventViews;
        if(!views)throw new Error('Vues mobiles indisponibles. Recharge l’application.');
        if(view[1]==='detail'){
          if(!window.gdspMobileResults)throw new Error('Moteur de résultats indisponible. Recharge l’application.');
          html=afterTitle(views.resultView(ev,window.gdspMobileResults.calculate(ev)),`<div class="page-actions">${shareButton('Résultats · '+ev.name)}</div>`);
        }else if(view[1]==='car')html=views.carView(ev);
        else if(view[1]==='replay'){
          if(!window.gdspMobileResults)throw new Error('Moteur de résultats indisponible. Recharge l’application.');
          let videos=[];
          try{const list=await request('/api/videos');videos=Array.isArray(list.files)?list.files:[];}catch(_){videos=[];}
          html=views.replayView(ev,window.gdspMobileResults.calculate(ev),videos);
        }
        else{
          let base=null,unavailable=false;
          if(['lola-t290-2026','lola-t290-gdsp-championnat-2026'].includes(slug)){
            try{base=await request('/data/circuits.json');}catch(_){unavailable=true;}
          }
          html=views.circuitView(ev,base)+(unavailable?'<p class="error">Fiches historiques indisponibles : réessaie avec une connexion.</p>':'');
        }
      }else if(view&&view[1]==='servers'){
        // Ancien écran Serveurs : les liens enregistrés mènent à GDSP Race Control.
        location.replace('/race-control/app.html');return;
      }else if(view&&view[1]==='admin'){
        html=await (await loadMobileAdmin()).adminPage();
      }else if(tab==='live'){
        const source=liveSource(),cfg=await request('/api/live/config').catch(()=>null);
        const status=view?null:await request(liveUrl('/api/live/status',source));
        if(status&&!status.enabled){
          html=`<div class="eyebrow">En piste</div><h1 class="page-title">Le direct</h1>${sourceSelectHtml(cfg,source)}<section class="panel"><span class="pill">Direct indisponible</span><h2>${esc(text(status?.server?.name)||'Serveur GDSP')}</h2><p>Le direct reprendra à la prochaine session sur un serveur GDSP.</p><button class="btn secondary" type="button" data-retry>Actualiser</button></section>`;
        }else{
          const snap=await request(liveUrl('/api/live/snapshot',source));
          let mapData=null;
          if(snap?.status?.mode==='acsp'&&text(snap?.server?.track)){
            const mapKey=source+'|'+snap.server.track+'|'+(snap.server.trackConfig||'');
            if(liveMapCache.key!==mapKey){
              liveMapCache={key:mapKey,data:await request(liveUrl('/api/live/map',source)).catch(()=>({available:false}))};
            }
            mapData=liveMapCache.data;
          }
          html=liveView(snap,sourceSelectHtml(cfg,source),source,mapData,liveMapOpen,readMyDriver()?.name||'');liveActive=true;
        }
      }else if(view&&view[1]==='telemetry'){
        const session=await window.gdspAuth.session();
        if(!session.authenticated)html='<a class="back" href="#more">← Menu</a><h1 class="page-title">Télémétrie</h1><section class="panel"><p>Connecte-toi avec ton compte administrateur dans Menu → Administration pour consulter la télémétrie.</p><a class="btn" href="#service=admin">Se connecter →</a></section>';
        else html=telemetryView(await adminRequest('/api/telemetry/summary'));
      }else if(view){
        html='<a class="back" href="#more">← Menu</a><h1 class="page-title">Administration</h1><section class="panel"><p>Outil indisponible.</p></section>';
      }else if(match){
        const slug=match[1];if(!validSlug(slug))throw new Error('Événement invalide.');
        const [ev]=await Promise.all([request('/api/events/'+encodeURIComponent(slug)),loadLayoutDefaults(),loadGlobalDrivers()]);
        if(!ev||ev.slug!==slug||!text(ev.name)||isDeletedEvent(ev,readDeletedEvents()))throw new Error('Événement indisponible.');themedEvent=ev;
        html=eventDetail(ev,mobileLayoutDefaults);
      }else if(tab==='search'){
        const events=await cachedAllEvents();let pilots=[],ranked=new Set();
        try{const computed=await cachedGlobalProfiles();pilots=typeof computed.everyone==='function'?computed.everyone():[];ranked=new Set((computed.ratings||[]).map(r=>r.id));}catch(_){pilots=[];}
        html=searchView(events,pilots,ranked);
      }else if(tab==='hof'){
        if(!window.gdspMobileResults)throw new Error('Moteur de résultats indisponible. Recharge l’application.');
        const events=await cachedAllEvents();
        let progression=null;try{progression=(await cachedGlobalProfiles()).progression();}catch(e){console.error('Progression du palmarès :',e);}
        html=hofView({...hallOfFame(events,ev=>window.gdspMobileResults.calculate(ev)),progression},readMyDriver()?.name||'');
      }else if(tab==='home'||tab==='events'){
        const data=await request('/api/events');if(!Array.isArray(data.events))throw new Error('Liste des événements indisponible.');
        const all=filterEventsList(data.events,readDeletedEvents());
        const events=all.filter(e=>e.kind!=='archive');
        let rawArchives=all.filter(e=>e.kind==='archive');
        if(tab==='events'&&rawArchives.some(e=>!eventOccurredDay(e))){
          rawArchives=await Promise.all(rawArchives.map(async e=>{
            if(eventOccurredDay(e))return e;
            const full=await request('/api/events/'+encodeURIComponent(e.slug)).catch(()=>null);
            return full&&typeof full==='object'?{...e,data:full.data||e.data}:e;
          }));
        }
        const cards=events.map(eventCard).join('')||'<div class="panel">Aucun événement actif pour le moment.</div>';
        const archived=archivesSectionHtml(rawArchives);
        const home=classifyHomeEvents(events);homeEvents=[...home.started,...home.upcoming];
        html=tab==='home'?`<section class="hero" aria-label="Gentlemen Drivers Project">${GDSP_STRIPES}<div class="eyebrow">Saison ${new Date().getFullYear()} · Assetto Corsa</div><h1>La passion de la course, partout.</h1><p>Événements, pilotes et direct GDSP réunis dans ta poche.</p><div class="hero-actions"><a class="btn" href="#global">Classement pilotes</a><a class="btn secondary" href="#events">Événements</a></div></section><div data-home-live></div>${myDriverHome()}<div data-home-next></div><div class="section-title"><h2>En cours</h2><a href="#events">Tout voir →</a></div>${home.started.length?`<div class="cards">${home.started.map(e=>`<div data-home-event="${esc(e.slug)}">${homeEventCard(e)}</div>`).join('')}</div>`:'<div class="panel">Aucun événement en cours.</div>'}<div data-home-last></div><div class="section-title"><h2>À venir</h2><span class="muted">${home.upcoming.length} événement(s)</span></div>${home.upcoming.length?homeEventGroups(home.upcoming):'<div class="panel">Aucun événement à venir.</div>'}${home.finished.length?`<details class="panel home-finished"><summary>Saisons terminées · ${home.finished.length}</summary>${homeEventGroups(home.finished)}</details>`:''}<a class="hof-link" href="#hof">${icon('trophy',26)}<span><b>Hall of Fame</b><small>Titres, records et vainqueurs des manches</small></span><span aria-hidden="true">→</span></a>`:`<div class="eyebrow">La communauté en piste</div><h1 class="page-title">Événements</h1><p class="muted">Sélectionne un événement pour retrouver ses informations et ses engagés.</p><div class="cards">${cards}</div>${archived}`;
      }else{
        let session=null;try{session=window.gdspAuth?await window.gdspAuth.session():null;}catch(_){session=null;}
        html=menuView(session,!!installPrompt);
      }
      if(version===serial){applyEventTheme(themedEvent);content.innerHTML=html;if(globalDriver&&window.GDSPCoach)window.GDSPCoach.mount(content,{openDriver:id=>{if(id===globalDriver)show();else location.hash='global-driver='+encodeURIComponent(id);}});if(match&&window.GDSPPracticeTimes)window.GDSPPracticeTimes.mount(content);if(match&&window.GDSPRoundPoll)window.GDSPRoundPoll.mount(content,match[1],{next:'/mobile/#event='+match[1],onFinalized:()=>{if(version===serial)show(true);}});if(tab==='home'&&!view&&!match){if(readMyDriver())fillMyDriverRank(version);fillHome(version,homeEvents).catch(()=>{});}}
    }catch(e){if(version===serial){applyEventTheme(null);content.innerHTML=fail(navigator.onLine===false?'Tu es hors ligne. Les données de course nécessitent une connexion.':e.message);}}
    finally{if(version===serial){if(liveActive)liveTimer=setTimeout(()=>show(true),10000);if(background!==true){if(window.scrollTo)window.scrollTo(0,0);try{content.focus({preventScroll:true});}catch(_){}}}}
  }
  window.addEventListener('hashchange',show);
  window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();installPrompt=event;if(location.hash==='#more')show();});
  content.addEventListener('click',async event=>{
    const profileJump=event.target.closest('[data-profile-jump]');
    if(profileJump){const id=profileJump.dataset.profileJump;if(!/^mobile-profile-(scores|rythme|evolution|palmares|historique)$/.test(id))return;const target=document.getElementById(id);if(target){target.scrollIntoView({block:'start'});try{target.focus({preventScroll:true});}catch(_){}}return;}
    const livePick=event.target.closest('[data-live-pick]');
    if(livePick){setLiveSource(livePick.dataset.livePick||'');show();return;}
    const globalView=event.target.closest('[data-global-view]');
    if(globalView){const key=globalView.dataset.globalView;content.querySelectorAll('[data-global-view]').forEach(b=>b.setAttribute('aria-pressed',b===globalView?'true':'false'));content.querySelectorAll('[data-global-panel]').forEach(p=>{p.hidden=p.dataset.globalPanel!==key;});filterDrivers();return;}
    const levelChip=event.target.closest('[data-level-filter]');
    if(levelChip){content.querySelectorAll('[data-level-filter]').forEach(b=>b.setAttribute('aria-pressed',b===levelChip?'true':'false'));filterDrivers();return;}
    const globalMore=event.target.closest('[data-global-more]');
    if(globalMore){content.querySelectorAll('[data-filter-list]').forEach(list=>list.classList.add('expanded'));globalMore.hidden=true;return;}
    const hofTab=event.target.closest('[data-hof-tab]');
    if(hofTab){const key=hofTab.dataset.hofTab;content.querySelectorAll('[data-hof-tab]').forEach(b=>b.setAttribute('aria-pressed',b===hofTab?'true':'false'));content.querySelectorAll('[data-hof-panel]').forEach(p=>{p.hidden=p.dataset.hofPanel!==key;});return;}
    if(mobileAdmin&&await mobileAdmin.click(event))return;
    const shareBtn=event.target.closest('[data-share]');
    if(shareBtn){
      const title=shareBtn.dataset.shareTitle||document.title,url=location.href,label=shareBtn.textContent;
      const flash=message=>{shareBtn.textContent=message;setTimeout(()=>{shareBtn.textContent=label;},2500);};
      try{
        if(navigator.share){await navigator.share({title,url});return;}
        if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(url);flash('Lien copié ✓');return;}
        flash('Partage indisponible');
      }catch(error){if(error?.name!=='AbortError')flash('Partage indisponible');}
      return;
    }
    const myDriver=event.target.closest('[data-my-driver]');
    if(myDriver){
      const id=myDriver.dataset.myDriver,name=myDriver.dataset.myDriverName,mine=readMyDriver()?.id===id;
      if(!writeMyDriver(mine?null:{id,name})){myDriver.textContent='Mémorisation impossible sur ce navigateur';return;}
      myDriver.setAttribute('aria-pressed',mine?'false':'true');myDriver.textContent=mine?'☆ C’est moi':'★ Mon pilote · retirer';
      return;
    }
    if(event.target.closest('[data-scroll-results]')){const target=document.getElementById('mobile-round-results');if(target){target.scrollIntoView();target.focus({preventScroll:true});}}
    if(event.target.closest('[data-retry]'))show();
    if(event.target.closest('[data-install]')&&installPrompt){const prompt=installPrompt;installPrompt=null;await prompt.prompt();show();}
  });
  // Recherche et filtre de niveau cumulables (liste des pilotes d'un événement et Global).
  function filterDrivers(){
    const input=content.querySelector('[data-driver-search]'),q=String(input?.value||'').trim().toLocaleLowerCase('fr');
    const chip=content.querySelector('[data-level-filter][aria-pressed="true"]'),level=chip?String(chip.dataset.levelFilter||''):'';let visible=0;
    content.querySelectorAll('[data-driver-item]').forEach(item=>{const match=String(item.dataset.search||'').includes(q)&&(!level||item.dataset.level===level);item.hidden=!match;if(match&&!item.closest('[data-global-panel][hidden]'))visible++;});
    content.querySelectorAll('[data-filter-list]').forEach(list=>{if(q||level)list.setAttribute('data-filtering','');else list.removeAttribute('data-filtering');});
    const empty=content.querySelector('[data-search-empty]');if(empty)empty.hidden=visible>0;
  }
  content.addEventListener('input',event=>{if(event.target.matches?.('[data-driver-search]'))filterDrivers();});
  content.addEventListener('error',event=>{
    const image=event.target;if(!image.matches?.('[data-livery-image], [data-profile-image]'))return;
    image.hidden=true;const note=image.parentElement?.querySelector('[data-image-missing]');if(note)note.hidden=false;
  },true);
  content.addEventListener('toggle',event=>{
    if(event.target.matches?.('[data-live-map]'))liveMapOpen=!!event.target.open;
  },true);
  content.addEventListener('change',event=>{
    if(event.target.matches?.('[data-live-source]')){setLiveSource(event.target.value);show();return;}
    const select=event.target.closest('[data-livery-select]');if(!select)return;
    const container=select.closest('.livery'),image=container?.querySelector('[data-livery-image]'),note=container?.querySelector('[data-image-missing]');
    if(image){image.hidden=false;if(note)note.hidden=true;image.src=select.value;image.alt=select.selectedOptions[0]?.textContent||'Livrée';}
  });
  content.addEventListener('submit',async event=>{
    if(mobileAdmin)await mobileAdmin.submit(event);
  });
  if('serviceWorker' in navigator){
    const worker=navigator.serviceWorker,hadController=!!worker.controller;
    const banner=document.getElementById('app-update-banner'),reload=document.getElementById('app-update-reload');
    if(reload)reload.addEventListener('click',()=>window.location.reload());
    if(worker.addEventListener)worker.addEventListener('controllerchange',()=>{if(hadController&&banner)banner.hidden=false;});
    worker.register('/mobile/sw.js',{scope:'/mobile/'}).then(reg=>{if(reg&&reg.update)return reg.update();}).catch(()=>{});
  }
  // Connexion pilote de l'en-tête (assets/pilot-login.js).
  if(window.GDSPPilot){
    const go=hash=>{if(location.hash==='#'+hash)show();else location.hash=hash;};
    window.GDSPPilot.mount(document.getElementById('pilot-account'),{
      compact:true,
      open:(action,value)=>go(action==='vote'?'event='+value:action==='admin'?'service=admin':'global-driver='+encodeURIComponent(value)),
      onAdminOut:()=>show(),onChange:()=>show()
    });
  }
  show();
})();
