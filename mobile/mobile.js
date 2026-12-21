'use strict';
(function(){
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const text=value=>typeof value==='string'?value.trim():'';
  const entrantRoles=typeof module!=='undefined'&&module.exports?require('../assets/entrant-roles'):window.GDSPEntrantRoles;
  const carFilter=typeof module!=='undefined'&&module.exports?require('../assets/event-car-filter'):window.GDSPEventCarFilter;
  function filteredEvent(ev){
    if(!carFilter){if(ev?.data?.participantRoles||ev?.data?.eligibleCarModels?.length)throw new Error('Filtre des participants indisponible. Recharge l’application.');return ev;}
    return carFilter.eventView(ev);
  }
  const validSlug=value=>typeof value==='string'&&/^[a-z0-9][a-z0-9-]{1,60}$/.test(value);
  const readable=value=>text(value).replace(/[_-]+/g,' ').trim();
  const skinUrl=(data,car,skin)=>{const valid=s=>typeof s==='string'&&s.length>0&&s.length<=128&&s===s.trim()&&!/[\\/\0<>:"|?*]/.test(s)&&!/^\.+$/.test(s)&&!/[. ]$/.test(s);const server=data?.ahEntrantsServer||data?.ahServer;return server&&valid(car)&&valid(skin)?'/api/ah-skin-preview?'+new URLSearchParams({server,model:car,skin}):'';};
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
      .concat(remote.map(s=>({id:String(s.index),name:(text(s.name)||'Serveur')+' · '+String(s.url||'').replace(/^https?:\/\//,'')})));
  }
  function sourceSelectHtml(cfg,current){
    const options=sourceOptions(cfg);if(!options)return '';
    const known=options.some(o=>o.id===current);const selected=known?current:'';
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
  function calendar(data){
    const entries=new Map();
    const dayOf=v=>String(v||'').slice(0,10);
    const keyOf=(day,track,layout)=>day+'\0'+text(track).toLowerCase()+'\0'+text(layout).toLowerCase();
    const fallback=(track,layout)=>[readable(track),readable(layout)].filter(Boolean).join(' · ');
    function add(day,track,label,done,layout){
      day=dayOf(day);if(!/^\d{4}-\d\d-\d\d$/.test(day))return null;
      const key=keyOf(day,track,layout),old=entries.get(key);
      entries.set(key,{day,label:text(label)||fallback(track,layout)||'Circuit à confirmer',done:!!done||!!(old&&old.done)});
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
  function eventCard(ev){
    if(!validSlug(ev?.slug)||!text(ev.name))return '';
    const day=ev.kind==='archive'?eventOccurredDay(ev):'';
    const sub=day?`${kindLabel(ev.kind)} · ${dateLabel(day)}`:kindLabel(ev.kind);
    return `<a class="event-card" href="#event=${encodeURIComponent(ev.slug)}"><div><strong>${esc(ev.name)}</strong><small>${esc(sub)}</small></div><span class="arrow" aria-hidden="true">↗</span></a>`;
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
  function structuredSportingPanel(ev){
    const info=ev?.data?.eventInfo||{},st=info.sportingStructured;if(!st||typeof st!=='object')return '';
    const cfg=ev.points_config||{},lola=['lola-t290-2026','lola-t290-gdsp-championnat-2026'].includes(ev.slug),scale=Array.isArray(cfg.pointsScale)?cfg.pointsScale:[41,38,35,32,30,28,26,24,22,20,18,17,16,15,14,13,12,11,10,9,8,7,6,5,4,3,2,1];
    const fastest=Number(cfg.fastestLapPoints)>0?Number(cfg.fastestLapPoints):Number(cfg.bestLapPoints)||0,pole=cfg.polePoints===undefined?1:Number(cfg.polePoints)||0,jokerCount=cfg.jokerCount??5;
    const joker=typeof cfg.jokerEnabled==='boolean'?cfg.jokerEnabled:(lola?true:!['open','fiesta','trackday'].includes(ev.kind)&&Number(jokerCount)>0);
    const format=[text(st.standard),text(st.long)&&st.long!=='Aucune'?'Longue : '+text(st.long):''].filter(Boolean).join(' · ');
    const rows=[{label:'Événement',value:kindLabel(ev.kind)},{label:'Voiture',value:text(info.car)||'À renseigner'}];if(format)rows.push({label:'Manche',value:format});
    rows.push({label:'Distribution des points',value:scale.join(' - ')},{label:'Manche à course unique',value:ev.slug==='lola-t290-gdsp-championnat-2026'||cfg.doubleLongRaces!==false?'Points doublés (×2)':'Barème standard'},{label:'Bonus Pole Qualif',value:pole?'+'+pole+' point(s)':'Aucun'},{label:'Meilleur Temps en course',value:fastest?'+'+fastest+' point(s)':'Aucun'},{label:'Règle Joker',value:!joker?'Sans Joker':lola?'1 pire manche décomptée':Number(jokerCount)>0?jokerCount+' meilleures manches':'Toutes les manches'});
    const clean=a=>(Array.isArray(a)?a:[]).slice(0,12).filter(r=>r&&typeof r==='object'&&(text(r.label)||text(r.value)));
    rows.push(...clean(st.extra));if(st.free&&typeof st.free==='object')for(const r of clean(st.free.rows))rows.push({label:(text(st.free.title)||'Rubrique libre')+' · '+text(r.label),value:r.value});
    return `<section class="panel"><div class="eyebrow">Règlement sportif</div><h2>Format &amp; Barème</h2>${rows.map(r=>`<div class="row"><b>${esc(r.label)}</b><span>${rich(r.value)}</span></div>`).join('')}</section>`;
  }
  function eventDetail(ev,defaults){
    const data=ev.data&&typeof ev.data==='object'?ev.data:{},info=data.eventInfo&&typeof data.eventInfo==='object'?data.eventInfo:{};
    const allEntries=Array.isArray(data.ahEntrants)?data.ahEntrants.filter(x=>x&&text(x.name)).slice(0,500):[];
    const entries=entrantRoles.drivers(allEntries),services=entrantRoles.services(allEntries);
    const thumb=entrantThumbSize(ev,defaults),thumbStyle=`--entrant-skin-w:${thumb.w}px;--entrant-skin-h:${thumb.h}px`;
    const rounds=calendar(data),slug=encodeURIComponent(ev.slug);
    const defaultBriefing=['lola-t290-2026','lola-t290-gdsp-championnat-2026'].includes(ev.slug)
      ?"Six manches historiques, l’esprit Gentleman Driver et tout le suivi du championnat réunis au même endroit : calendrier, classements, résultats et fiches pilotes."
      :"Retrouvez ici les informations pratiques, le calendrier, les classements et les résultats de l’événement.";
    return `<a class="back" href="#events">← Tous les événements</a><div class="eyebrow">${esc(kindLabel(ev.kind))} · Assetto Corsa</div><h1 class="page-title">${esc(ev.name)}</h1>`
      +`<section class="panel"><div class="eyebrow">L'événement</div><h2>Briefing & informations</h2><p>${briefingRich(text(info.briefing)||defaultBriefing)}</p>${text(info.car)?`<p><b>Voiture :</b> ${esc(info.car)}</p>`:''}${text(info.schedule)?`<p><b>Rendez-vous :</b> ${rich(info.schedule)}</p>`:''}${!info.sportingStructured&&text(info.formatText)?`<p><b>Format :</b> ${rich(info.formatText)}</p>`:''}</section>`
      +structuredSportingPanel(ev)
      +`<section class="panel"><div class="eyebrow">Sur la piste</div><h2>Calendrier</h2>${rounds.length?rounds.map(r=>`<div class="row"><div><b>${esc(r.label)}</b><small>${esc(dateLabel(r.day))}</small></div>${r.done?`<a class="pill" href="#detail=${slug}">Voir les résultats →</a> <a class="pill" href="#replay=${slug}">▶ Replay</a>`:'<span class="pill">À venir</span>'}</div>`).join(''):'<p>Le calendrier n’est pas encore renseigné.</p>'}</section>`
      +(entries.length?`<section class="panel"><div class="eyebrow">Inscriptions AssettoHosting</div><h2>${entries.length} pilote${entries.length>1?'s':''} engagé${entries.length>1?'s':''}</h2><p class="muted">Liste distincte des résultats et du classement.</p>${entries.map(d=>{const img=entrantImage(ev,d);return `<div class="row"><div><b>${entrantFlag(ev,d)}${esc(d.name)}</b><small>${esc(text(d.team)||'Équipe non renseignée')}</small></div>${img?`<img class="entrant-skin" data-livery-image src="${esc(img)}" alt="Livrée de ${esc(d.name)}" loading="lazy" style="${thumbStyle}">`:`<span class="muted">${esc(readable(d.car))}</span>`}</div>`;}).join('')}</section>`:'')
      +(services.length?`<section class="panel"><h2>Véhicules de service</h2><p class="muted">Ces inscriptions sont conservées mais ne sont pas comptées comme pilotes : ${services.map(e=>esc(e.name)+' ('+esc(entrantRoles.serviceRole(e))+')').join(', ')}. Les résultats et classements restent inchangés.</p></section>`:'')
;
  }
  function liveTrackMapHtml(data,mapData,open=true){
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
      const label=car.position!=null?`P${car.position} ${car.name||'Pilote'}`:(car.name||'Pilote');
      dots+=`<g><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="9" fill="#a23628" stroke="#fff" stroke-width="3"/><text x="${(x+12).toFixed(1)}" y="${(y-10).toFixed(1)}" font-size="18" font-weight="700" fill="#102a32" paint-order="stroke" stroke="#fff" stroke-width="4">${esc(label)}</text></g>`;
    }
    return `<details class="live-map-details" data-live-map${open?' open':''}><summary><b>Carte du circuit en direct</b><span>${plotted} voiture${plotted>1?'s':''} localisée${plotted>1?'s':''} · replier / déplier</span></summary><div class="live-map-body"><svg class="live-map-svg" role="img" aria-label="Carte du circuit et positions en direct" viewBox="0 0 1000 560"><path d="${esc(mapData.path)}" fill="none" stroke="#8b8f89" stroke-width="14" stroke-linejoin="round"/><path d="${esc(mapData.path)}" fill="none" stroke="#fff" stroke-width="6.5" stroke-linejoin="round"/>${dots}</svg><p class="live-map-hint">Positions ACSP sur la trajectoire locale. Les voitures sans position reçue ne sont pas tracées.</p></div></details>`;
  }
  function liveView(data,selector,source,mapData,mapOpen=true){
    const status=data?.status||{},server=data?.server||{};
    const cars=(Array.isArray(data?.cars)?data.cars:[]).filter(c=>c&&c.connected===true);
    const rows=cars.map(c=>`<div class="result-row"><span class="position">${esc(c.position??'—')}</span><div class="result-person"><b>${esc(c.name||'Pilote')}</b><small>${esc(c.team||c.model||'')} · ${esc(c.laps??0)} tours${c.inPit?' · stands':''}</small><small>Dernier : ${esc(c.lastLap||'—')} · Meilleur : ${esc(c.bestLap||'—')}</small></div><div class="score"><small>${esc(c.gap==='leader'?'Leader':c.gap||'—')}</small></div></div>`).join('');
    const mapSection=liveTrackMapHtml(data,mapData,mapOpen);
    return `<a class="back" href="#live">← Retour au direct</a><div class="eyebrow">En piste</div><h1 class="page-title">Live timing</h1>${selector||''}${mapSection}<section class="panel"><span class="pill">${esc(status.status||'État indisponible')}</span><h2>${esc(server.name||'Serveur GDSP')}</h2><p class="muted">${esc(server.track||'Circuit non communiqué')} · Actualisation toutes les 10 secondes</p>${rows||'<p>Aucune voiture connectée pour le moment.</p>'}<button class="btn secondary" type="button" data-retry>Actualiser</button></section><p class="muted">Cette vue présente l’instantané principal. Les archives et outils avancés restent sur le site complet.</p><a class="more-link" href="${esc(liveUrl('/live-timing',source))}" target="_blank" rel="noopener noreferrer">Ouvrir le live complet ↗</a>`;
  }
  function telemetryView(summary){
    const cars=Array.isArray(summary?.cars)?summary.cars:[];
    const cards=cars.map(c=>`<section class="panel"><h2>${esc(c.car||'Voiture')}</h2><p class="muted">${esc([c.track,c.trackConfig,c.driverName].filter(Boolean).join(' · '))}</p><dl class="spec-list">${[['Tours',c.laps],['Meilleur tour',window.gdspMobileEventViews.formatTime(c.bestLapMs)],['Tour médian',window.gdspMobileEventViews.formatTime(c.medianLapMs)],['Carburant par tour',c.fuelPerLap==null?'—':c.fuelPerLap+' L'],['Usure par tour',c.tyreWearPerLap==null?'—':c.tyreWearPerLap+' %'],['Vitesse maximale',c.speedMaxKmh==null?'—':c.speedMaxKmh+' km/h']].map(([k,v])=>`<div><dt>${esc(k)}</dt><dd>${esc(v??'—')}</dd></div>`).join('')}</dl></section>`).join('');
    return `<a class="back" href="#more">← Retour à Plus</a><div class="eyebrow">Administration sécurisée</div><h1 class="page-title">Télémétrie</h1><p>${esc(summary?.rows??0)} tours mesurés · synthèse globale</p>${cards||'<section class="panel"><p>Aucun tour enregistré.</p></section>'}<p class="muted">Filtres, export et modification des séances restent sur le site complet.</p><a class="more-link" href="/telemetry" target="_blank" rel="noopener noreferrer">Ouvrir la télémétrie complète ↗</a>`;
  }
  if(typeof module!=='undefined'&&module.exports)module.exports={esc,validSlug,filteredEvent,calendar,eventCard,eventDetail,liveTrackMapHtml,liveView,isDeletedEvent,filterEventsList,dateLabel,eventOccurredDay,sortArchivesByDate,groupArchivesByYear,archivesSectionHtml,classifyHomeEvents,homeEventGroups};
  if(typeof document==='undefined')return;
  const content=document.getElementById('content');let serial=0,installPrompt=null,candidate=null,liveTimer=null,liveMapCache={key:'',data:null},liveMapOpen=true;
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
    const [catalog,exclusions]=await Promise.all([request('/api/events'),request('/api/global-exclusions')]);
    if(!Array.isArray(catalog?.events)||!exclusions?.ids||typeof exclusions.ids!=='object'||Array.isArray(exclusions.ids))throw new Error('Données du classement global indisponibles.');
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
    return window.gdspMobileProfiles.global(events,exclusions.ids);
  }
  async function adminRequest(path,body){
    const options=body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
    const response=await window.gdspAuth.fetch(path,options),data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||'Service indisponible.');
    return data;
  }
  async function serverManagerPanel(){
    const back='<a class="back" href="#more">← Retour à Plus</a>';
    if(!window.gdspAuth)return `${back}<h1 class="page-title">Serveurs AC</h1><section class="panel"><p class="muted">Connexion administrateur indisponible. Recharge l’application.</p></section>`;
    let session;try{session=await window.gdspAuth.session();}catch(_){return `${back}<h1 class="page-title">Serveurs AC</h1><section class="panel"><p class="muted">Impossible de vérifier la connexion administrateur.</p></section>`;}
    if(!session.authenticated)return `${back}<div class="eyebrow">Administration sécurisée</div><h1 class="page-title">Gestion des serveurs</h1><section class="panel"><p>Connecte-toi avec ton compte administrateur pour consulter et contrôler les deux serveurs AC.</p><form id="mobile-server-login"><label>Identifiant <input name="username" autocomplete="username" required maxlength="200"></label><label>Mot de passe <input name="password" type="password" autocomplete="current-password" required maxlength="1024"></label><button class="btn" type="submit">Se connecter</button></form><p id="server-output" class="muted" role="status"></p></section>`;
    let state;try{state=await adminRequest('/api/server-manager/state');}catch(e){return `${back}<div class="eyebrow">Administration sécurisée</div><h1 class="page-title">Gestion des serveurs</h1><section class="panel"><p class="error">${esc(e.message)}</p><button type="button" class="btn secondary" data-server-refresh>Réessayer</button></section>`;}
    if(!state.available)return `${back}<div class="eyebrow">Administration sécurisée</div><h1 class="page-title">Gestion des serveurs</h1><section class="panel"><p class="error">${esc(state.reason||'État des serveurs indisponible.')}</p><button type="button" class="btn secondary" data-server-refresh>Réessayer</button></section>`;
    const servers=[['local1','Serveur CM 1'],['local2','Serveur CM 2']];
    const cards=servers.map(([id,name])=>{
      const running=state.servers?.[id]==='running',pending=state.pending?.[id]===true;
      const status=running?'En cours':state.servers?.[id]==='stopped'?'Arrêté':'État inconnu';
      const diagnosis=pending&&!running?'<p class="error">Démarrage en attente non vérifié. Vérifie le processus puis utilise le déblocage sécurisé.</p>':'';
      return `<section class="panel server-control-card"><div class="eyebrow">Assetto Corsa dédié</div><h2>${esc(name)}</h2><p><span class="pill">${esc(status)}</span></p>${diagnosis}<div class="hero-actions"><button class="btn" type="button" data-server-action="start" data-server-id="${id}" ${running?'disabled':''}>Démarrer</button><button class="btn secondary" type="button" data-server-action="stop" data-server-id="${id}" ${!running?'disabled':''}>Arrêter</button>${pending&&!running?`<button class="btn secondary" type="button" data-server-action="reconcile" data-server-id="${id}">Débloquer après vérification</button>`:''}</div></section>`;
    }).join('');
    return `${back}<div class="eyebrow">Administration sécurisée · Windows</div><h1 class="page-title">Gestion des serveurs</h1><p class="muted">État et commandes des deux instances. Pour toute modification, consulte le brouillon, vérifie-le et confirme une sauvegarde.</p><button type="button" class="btn secondary" data-server-refresh>Actualiser l’état</button><p id="server-output" class="muted" role="status"></p><section class="panel"><div class="eyebrow">Avant le démarrage</div><h2>Vérification CM</h2><p>Contrôle la lecture du préréglage et l’état du serveur. Les réglages internes de Content Manager restent à confirmer manuellement.</p><button type="button" class="btn secondary" data-mobile-cm-preflight>Vérifier la configuration</button><div id="mobile-cm-preflight" role="status" aria-live="polite"></div></section>${cards}<section class="panel mobile-cm-editor"><div class="eyebrow">Configuration Content Manager</div><h2>Préréglage &amp; scripts CSP</h2><label for="mobile-cm-server">Serveur</label><select id="mobile-cm-server"><option value="local1">Serveur CM 1</option><option value="local2">Serveur CM 2</option></select><button type="button" class="btn" data-mobile-cm-load>Consulter le préréglage</button><p class="muted">La consultation ne modifie aucun fichier. L’enregistrement reste soumis aux protections, à la sauvegarde privée et à l’état arrêté du serveur.</p><div id="mobile-cm-editor" aria-live="polite"></div><hr><h3>Ajouter des scripts CSP</h3><p class="muted">Ajoute les scripts sélectionnés au brouillon CSP chargé au-dessus. Aucun changement n’est enregistré sans confirmation.</p><label class="mobile-check"><input type="checkbox" data-mobile-script="rollingstart" checked> Départ progressif</label><label class="mobile-check"><input type="checkbox" data-mobile-script="telemetry" checked> Télémétrie</label><label class="mobile-check"><input type="checkbox" data-mobile-script="cleanliness" checked> Propreté</label><button type="button" class="btn secondary" data-mobile-add-scripts>Ajouter au brouillon CSP</button><p id="mobile-cm-script-status" class="muted" role="status"></p></section>`;
  }
  // L'éditeur des serveurs CM (54 Ko) n'est utile qu'aux administrateurs :
  // il est chargé à la première ouverture de Plus → Serveurs, pas au démarrage.
  const SERVER_EDITOR_SRC='/assets/server-manager-editor.js?v=30';
  let serverEditorPromise=null;
  function loadServerEditor(){
    if(window.gdspServerEditor)return Promise.resolve();
    if(!serverEditorPromise)serverEditorPromise=new Promise((resolve,reject)=>{
      const script=document.createElement('script');script.src=SERVER_EDITOR_SRC;
      script.onload=()=>window.gdspServerEditor?resolve():reject(new Error('Éditeur des serveurs incomplet. Recharge l’application.'));
      script.onerror=()=>{script.remove();reject(new Error('Éditeur des serveurs indisponible. Vérifie ta connexion puis réessaie.'));};
      document.head.appendChild(script);
    }).catch(error=>{serverEditorPromise=null;throw error;});
    return serverEditorPromise;
  }
  let mobileCmRequest=0;
  async function loadMobileCmPreset(){
    const select=document.getElementById('mobile-cm-server'),target=document.getElementById('mobile-cm-editor');
    if(!select||!target)return;
    const id=select.value,request=++mobileCmRequest;target.innerHTML='<p class="muted">Chargement du préréglage…</p>';
    try{
      await loadServerEditor();
      const preset=await adminRequest('/api/server-manager/presets/'+encodeURIComponent(id));
      const inventory=await adminRequest('/api/server-manager/inventory').catch(()=>null);
      const csp=await adminRequest('/api/server-manager/presets/'+encodeURIComponent(id)+'/csp').catch(()=>null);
      if(request!==mobileCmRequest||select.value!==id)return;
      if(csp)preset.cspWelcome=csp;
      target.innerHTML=window.gdspServerEditor.render(preset,inventory,null);
      window.gdspServerEditor.attach(target,inventory,preset,async body=>{
        const result=await adminRequest('/api/server-manager/presets/'+encodeURIComponent(id)+'/preview',body);return result;
      },async body=>adminRequest('/api/server-manager/presets/'+encodeURIComponent(id)+'/save',body),id,null,async()=>adminRequest('/api/server-manager/inventory'));
      target.dataset.cmPreset=id;
    }catch(error){if(request===mobileCmRequest)target.innerHTML=`<p class="error" role="alert">${esc(error.message||'Préréglage indisponible.')}</p>`;}
  }
  async function mobileCmPreflight(button){
    const id=document.getElementById('mobile-cm-server')?.value||'local1',target=document.getElementById('mobile-cm-preflight');
    if(!target)return;
    button.disabled=true;target.innerHTML='<p class="muted">Vérification en cours…</p>';
    let presetOk=false,state=null,csp=null,error='';
    try{
      const [presetResult,stateResult,cspResult]=await Promise.all([
        adminRequest('/api/server-manager/presets/'+id).then(value=>({ok:true,value})).catch(e=>({ok:false,error:e.message})),
        adminRequest('/api/server-manager/state').then(value=>({ok:true,value})).catch(e=>({ok:false,error:e.message})),
        adminRequest('/api/server-manager/presets/'+id+'/csp').then(value=>({ok:true,value})).catch(e=>({ok:false,error:e.message}))
      ]);
      presetOk=presetResult.ok&&presetResult.value?.id===id;state=stateResult.value;csp=cspResult.value;
      error=!presetOk?(presetResult.error||'Préréglage illisible.'):(!stateResult.ok?(stateResult.error||'État indisponible.'):(!state?.available?(state?.reason||'État indisponible.'):''));
    }catch(e){error=e.message||'Vérification indisponible.';}
    const name=id==='local1'?'Serveur CM 1 · SERVER_00':'Serveur CM 2 · SERVER_01';
    const processState=state?.servers?.[id],stateLabel=processState==='stopped'?'Arrêté':processState==='running'?'En cours':'Inconnu';
    const rows=[
      `<li class="${presetOk?'ok':'warn'}"><b>${presetOk?'✓':'!'} ${esc(name)}</b> · ${presetOk?'fichiers du préréglage lisibles':esc(error||'lecture impossible')}</li>`,
      `<li class="${state?.available?'ok':'warn'}"><b>${state?.available?'✓':'!'} Racine GDSP ${state?.available?'configurée; chemin masqué':'indisponible ou non configurée'}</b></li>`,
      `<li class="${processState==='stopped'?'ok':'warn'}"><b>${processState==='stopped'?'✓':'!'} Serveur : ${esc(stateLabel)}</b>${processState==='running'?' · arrête-le avant toute modification.':''}</li>`,
      `<li class="${csp?.available?'ok':'warn'}"><b>${csp?.available?'✓':'!'} Options CSP d’accueil</b> · ${csp?.available?'fichier reconnu':'non confirmées par GDSP; vérifier dans CM'}</li>`,
      '<li class="manual"><b>Réglages CM à vérifier manuellement :</b> la capture montre l’actualisation automatique des données cochée, la copie vers cfg décochée et « Original and ported » pour la recherche de contenu. GDSP ne lit pas ces cases : confirme qu’elles correspondent au comportement voulu.</li>'
    ];
    target.innerHTML=`<div class="mobile-preflight"><b>Contrôle préalable</b><ul>${rows.join('')}</ul><p class="muted">GDSP ne peut pas lire les cases de configuration internes de Content Manager.</p></div>`;
    button.disabled=false;
  }
  async function updatePanel(){

    if(!window.gdspAuth)return '<p class="muted">Connexion indisponible. Recharge la page avec une connexion réseau.</p>';
    let session;try{session=await window.gdspAuth.session();}catch(_){return '<p class="muted">Connexion administrateur indisponible.</p>';}
    if(!session.authenticated)return `<p>Connecte-toi avec ton compte administrateur GDSP pour accéder aux mises à jour.</p><form id="mobile-login"><label>Identifiant <input name="username" autocomplete="username" required maxlength="200"></label><label>Mot de passe <input name="password" type="password" autocomplete="current-password" required maxlength="1024"></label><button class="btn" type="submit">Se connecter</button></form><p id="update-output" class="muted" role="status"></p>`;
    let state;try{state=await adminRequest('/api/admin/mobile-update');}catch(e){return `<p class="muted">${esc(e.message)}</p>`;}
    if(!state.enabled)return '<p>La mise à jour depuis le mobile est désactivée sur ce PC. Elle nécessite une installation et une activation locales préalables.</p>';
    const current=state.state?`<p class="muted">État : ${esc(({queued:'en attente',running:'en cours',completed:'terminée',failed:'interrompue'})[state.state]||'indisponible')}${state.message?' · '+esc(state.message):''}</p>`:'';
    return `<p>Seule une version publiée sur la branche principale GDSP peut être installée. Le PC vérifie le dépôt et crée une sauvegarde avant de redémarrer.</p>${current}<button class="btn secondary" type="button" data-update-check ${state.pending?'disabled':''}>Vérifier les mises à jour</button>${state.pending?'<p class="muted">Une demande est déjà en attente. Recharge cette page pour suivre son état.</p>':''}<div id="update-output" role="status"></div>`;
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
    const current=sec?sec[1]:driverSlug?'pilots':null;
    subnav.querySelectorAll('a[data-sub]').forEach(a=>{
      a.href='#'+a.dataset.sub+'='+slug;
      if(a.dataset.sub===current)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
    });
  }
  async function show(background=false){
    if(liveTimer)clearTimeout(liveTimer);liveTimer=null;
    const version=++serial,hash=location.hash.slice(1)||'home',match=hash.match(/^event=([a-z0-9-]+)$/),view=hash.match(/^(detail|car|circuit|pilots|replay)=([a-z0-9-]+)$/)||hash.match(/^service=(admin|live|telemetry|servers)$/);
    const params=new URLSearchParams(hash),driverSlug=params.get('driver'),driverId=params.get('id'),globalDriver=params.get('global-driver');
    const driverRoute=driverSlug!==null,globalRoute=hash==='global'||globalDriver!==null;
    const tab=driverRoute||match||view&&['detail','car','circuit','pilots','replay'].includes(view[1])?'events':globalRoute?'global':view&&view[1]==='live'?'live':view?'more':['events','live','more'].includes(hash)?hash:'home';
    updateSubnav(hash);
    document.querySelectorAll('[data-nav]').forEach(el=>{if(el.dataset.nav===tab)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});
    if(driverRoute||globalRoute||view&&['detail','pilots','replay'].includes(view[1]))await loadGlobalDrivers();
    if(background!==true)content.innerHTML='<div class="loading">Chargement…</div>';
    try{
      let html='';
      if(globalRoute){
        const computed=await loadGlobalProfiles(),views=window.gdspMobileProfileViews;
        if(globalDriver!==null){
          if(!globalDriver||globalDriver.length>500)throw new Error('Pilote invalide.');
          const rating=computed.ratings.find(r=>r.id===globalDriver);if(!rating)throw new Error('Pilote introuvable ou pas assez de courses pour figurer au classement global.');
          html=views.profile(rating,rating,computed.history(globalDriver),{global:true,trueskill:computed.trueskill,highlights:computed.highlights(globalDriver),ratedIds:computed.ratings.map(x=>x.id),medians:window.GDSPGlobalRating.profileMedians(computed.ratings),trendHtml:window.GDSPGlobalRating.profileTrendMarkup(computed.trend(globalDriver)),rhythm:computed.rhythm?.(globalDriver)||[],reperes:computed.reperes?.(globalDriver)||null});
        }else html=views.globalList(computed);
      }else if(driverRoute||view&&view[1]==='pilots'){
        const slug=driverRoute?driverSlug:view[2];if(!validSlug(slug)||driverRoute&&(!driverId||driverId.length>500))throw new Error('Pilote ou événement invalide.');
        const ev=await request('/api/events/'+encodeURIComponent(slug));
        if(!ev||ev.slug!==slug||!text(ev.name)||isDeletedEvent(ev,readDeletedEvents()))throw new Error('Événement indisponible.');
        const engine=window.gdspMobileProfiles,views=window.gdspMobileProfileViews;if(!engine||!views)throw new Error('Moteur de profils indisponible. Recharge l’application.');
        const computed=engine.event(ev);
        if(driverRoute){const driver=computed.drivers.find(d=>d.id===driverId);if(!driver)throw new Error('Pilote introuvable dans cet événement.');
          html=views.profile(driver,computed.ratings.find(r=>r.id===driverId),computed.history(driverId),{slug,eventName:ev.name,event:ev,photo:views.driverImage(ev,driver,computed.drivers),rhythm:computed.rhythm?.(driverId)||[]});
        }else html=views.eventList(ev,computed);
      }else if(view&&['detail','car','circuit','replay'].includes(view[1])){
        const slug=view[2];if(!validSlug(slug))throw new Error('Événement invalide.');
        const ev=await request('/api/events/'+encodeURIComponent(slug));
        if(!ev||ev.slug!==slug||!text(ev.name)||isDeletedEvent(ev,readDeletedEvents()))throw new Error('Événement indisponible.');
        const views=window.gdspMobileEventViews;
        if(!views)throw new Error('Vues mobiles indisponibles. Recharge l’application.');
        if(view[1]==='detail'){
          if(!window.gdspMobileResults)throw new Error('Moteur de résultats indisponible. Recharge l’application.');
          html=views.resultView(ev,window.gdspMobileResults.calculate(ev));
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
        html=await serverManagerPanel();
      }else if(view&&view[1]==='admin'){
        const update=await updatePanel();
        html=`<a class="back" href="#more">← Retour à Plus</a><div class="eyebrow">Administration sécurisée · Interface mobile</div><h1 class="page-title">Administration</h1><section class="panel"><div class="eyebrow">Serveur</div><h2>Mise à jour du PC serveur</h2>${update}</section><section class="panel"><h2>Administration mobile complète</h2><p>Ouvre les mêmes outils que sur PC, dans une mise en page adaptée au téléphone : événements, imports, pilotes, commission, sauvegardes, serveurs CM, télémétrie et réglages généraux.</p><a class="btn" href="/mobile/admin">Ouvrir l’administration mobile complète →</a><a class="more-link" href="#service=servers">Accès rapide · Serveurs CM →</a><p class="muted">La mise à jour du site est dans Administration générale. Une installation met à jour les versions PC et mobile ensemble.</p></section>`;
      }else if(view&&view[1]==='live'){
        const source=liveSource(),cfg=await request('/api/live/config').catch(()=>null);
        const snap=await request(liveUrl('/api/live/snapshot',source));
        let mapData=null;
        if(snap?.status?.mode==='acsp'&&text(snap?.server?.track)){
          const mapKey=source+'|'+snap.server.track+'|'+(snap.server.trackConfig||'');
          if(liveMapCache.key!==mapKey){
            liveMapCache={key:mapKey,data:await request(liveUrl('/api/live/map',source)).catch(()=>({available:false}))};
          }
          mapData=liveMapCache.data;
        }
        html=liveView(snap,sourceSelectHtml(cfg,source),source,mapData,liveMapOpen);
      }else if(view&&view[1]==='telemetry'){
        const session=await window.gdspAuth.session();
        if(!session.authenticated)html='<a class="back" href="#more">← Retour à Plus</a><h1 class="page-title">Télémétrie</h1><section class="panel"><p>Connecte-toi avec ton compte administrateur dans Plus pour consulter la télémétrie.</p><a class="btn" href="#more">Se connecter →</a></section>';
        else html=telemetryView(await adminRequest('/api/telemetry/summary'));
      }else if(view){
        html='<a class="back" href="#more">← Retour à Plus</a><h1 class="page-title">Administration</h1><section class="panel"><p>Outil indisponible.</p></section>';
      }else if(match){
        const slug=match[1];if(!validSlug(slug))throw new Error('Événement invalide.');
        const [ev]=await Promise.all([request('/api/events/'+encodeURIComponent(slug)),loadLayoutDefaults(),loadGlobalDrivers()]);
        if(!ev||ev.slug!==slug||!text(ev.name)||isDeletedEvent(ev,readDeletedEvents()))throw new Error('Événement indisponible.');
        html=eventDetail(ev,mobileLayoutDefaults);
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
        const home=classifyHomeEvents(events);
        html=tab==='home'?`<section class="hero"><div class="eyebrow">Gentlemen Drivers Project</div><h1>La passion de la course, partout.</h1><p>Les événements, les pilotes et le direct GDSP réunis dans votre poche.</p><div class="hero-actions"><a class="btn" href="#global">Classement pilotes</a><a class="btn secondary" href="#events">Voir les événements</a></div></section><div class="section-title"><h2>En cours</h2><a href="#events">Tout voir →</a></div>${home.started.length?homeEventGroups(home.started):'<div class="panel">Aucun événement en cours.</div>'}<div class="section-title"><h2>À venir</h2><span class="muted">${home.upcoming.length} événement(s)</span></div>${home.upcoming.length?homeEventGroups(home.upcoming):'<div class="panel">Aucun événement à venir.</div>'}${home.finished.length?`<details class="panel home-finished"><summary>Saisons terminées · ${home.finished.length}</summary>${homeEventGroups(home.finished)}</details>`:''}`:`<div class="eyebrow">La communauté en piste</div><h1 class="page-title">Événements</h1><p class="muted">Sélectionne un événement pour retrouver ses informations et ses engagés.</p><div class="cards">${cards}</div>${archived}`;
      }else if(tab==='live'){
        const source=liveSource(),cfg=await request('/api/live/config').catch(()=>null);
        const data=await request(liveUrl('/api/live/status',source));
        const state=data?.status?.status||'indisponible',server=text(data?.server?.name)||'Serveur GDSP';
        html=`<div class="eyebrow">En piste</div><h1 class="page-title">Le direct</h1>${sourceSelectHtml(cfg,source)}<section class="panel"><span class="pill">${esc(data.enabled?'État : '+state:'Direct indisponible')}</span><h2>${esc(server)}</h2><p>Retrouve les temps et les positions dans le direct complet.</p><a class="btn" href="#service=live">Ouvrir le live timing →</a></section>`;
      }else{
        html=`<div class="eyebrow">Votre espace GDSP</div><h1 class="page-title">Plus</h1><section class="panel"><h2>Accès rapides</h2><a class="more-link" href="/commission">⚖️ Commission de course ↗</a><a class="more-link" href="/">Site complet ↗</a><a class="more-link" href="#service=admin">Administration →</a><a class="more-link" href="#service=servers">Gestion des serveurs AC →</a><a class="more-link" href="#service=telemetry">Télémétrie →</a></section><section class="panel"><h2>Installer l’application</h2><p>Sur Android, utilise « Installer l’application » dans le menu du navigateur. Sur iPhone, touche Partager puis « Sur l’écran d’accueil ».</p>${installPrompt?'<button class="btn" type="button" data-install>Installer GDSP</button>':''}<p class="muted">Une connexion est nécessaire pour les données et le direct ; aucun résultat n’est conservé hors ligne.</p></section>`;
      }
      if(version===serial){content.innerHTML=html;if(view&&view[1]==='servers'&&window.gdspAuth)loadMobileCmPreset();}
    }catch(e){if(version===serial)content.innerHTML=fail(navigator.onLine===false?'Tu es hors ligne. Les données de course nécessitent une connexion.':e.message);}
    finally{if(version===serial){if(view&&view[1]==='live')liveTimer=setTimeout(()=>show(true),10000);if(background!==true){if(window.scrollTo)window.scrollTo(0,0);try{content.focus({preventScroll:true});}catch(_){}}}}
  }
  window.addEventListener('hashchange',show);
  window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();installPrompt=event;if(location.hash==='#more')show();});
  content.addEventListener('click',async event=>{
    const profileJump=event.target.closest('[data-profile-jump]');
    if(profileJump){const id=profileJump.dataset.profileJump;if(!/^mobile-profile-(scores|rythme|evolution|palmares|historique)$/.test(id))return;const target=document.getElementById(id);if(target){target.scrollIntoView({block:'start'});try{target.focus({preventScroll:true});}catch(_){}}return;}
    const preflightButton=event.target.closest('[data-mobile-cm-preflight]');
    if(preflightButton){mobileCmPreflight(preflightButton);return;}
    if(event.target.closest('[data-mobile-cm-load]')){loadMobileCmPreset();return;}
    if(event.target.closest('[data-mobile-add-scripts]')){
      const editor=document.getElementById('mobile-cm-editor'),input=editor?.querySelector('[data-cm-csp], [data-cm-csp-draft]'),status=document.getElementById('mobile-cm-script-status');
      if(!input){if(status)status.textContent='Le brouillon CSP n’est pas disponible. Consulte le préréglage et vérifie que ses options CSP sont accessibles.';return;}
      const selected=[...content.querySelectorAll('[data-mobile-script]:checked')].map(el=>el.dataset.mobileScript);
      if(!selected.length){if(status)status.textContent='Sélectionne au moins un script.';return;}
      const files={rollingstart:['rollingstart.lua',''],telemetry:['telemetry.lua','?guid={SteamID}'],cleanliness:['cleanliness.lua','']};
      const old=String(input.value||'').replace(/\r\n?/g,'\n'),blocks=[];let max=0;
      for(const match of old.matchAll(/^\[SCRIPT_(\d+)\]/gim))max=Math.max(max,Number(match[1])||0);
      for(const key of selected){
        const [file,query]=files[key];
        if(!file||old.toLowerCase().includes('/csp/'+file.toLowerCase()))continue;
        blocks.push(`[SCRIPT_${++max}]\nSCRIPT = '${location.origin}/csp/${file}${query}'\nREQUIRED = 0`);
      }
      input.value=(old.trim()?old.trim()+'\n\n':'')+blocks.join('\n\n')+(blocks.length?'\n':'');input.dispatchEvent(new Event('input',{bubbles:true}));
      if(status)status.textContent=blocks.length?`${blocks.length} script(s) ajouté(s) au brouillon. Vérifie les changements puis utilise l’aperçu avant toute sauvegarde.`:'Les scripts sélectionnés sont déjà présents dans le brouillon.';
      return;
    }
    if(event.target.closest('[data-server-refresh]')){show();return;}
    const serverButton=event.target.closest('[data-server-action]');
    if(serverButton){
      const id=serverButton.dataset.serverId,action=serverButton.dataset.serverAction;
      const serverName=id==='local1'?'Serveur CM 1':'Serveur CM 2';
      if(!['local1','local2'].includes(id)||!['start','stop','reconcile'].includes(action))return;
      const warning=action==='start'?`Démarrer ${serverName} directement avec acServer ? Content Manager doit être fermé ; certains services CM peuvent ne pas être chargés.`:action==='stop'?`Arrêter ${serverName} maintenant ?`:`Vérifier sur le PC que ${serverName} est arrêté puis retirer son blocage de lancement en attente ?`;
      if(!window.confirm(warning))return;
      const output=document.getElementById('server-output');if(output)output.textContent='Commande en cours…';
      serverButton.disabled=true;
      const post=async(path,body)=>{
        const response=await window.gdspAuth.fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        const data=await response.json().catch(()=>({}));return {response,data};
      };
      try{
        const path=action==='reconcile'?`/api/server-manager/presets/${id}/reconcile-stopped`:`/api/server-manager/presets/${id}/${action}`;
        let result=await post(path,action==='start'?{confirmation:id,directLaunch:true}:{confirmation:id});
        if(action==='start'&&result.data.code==='CM_PLUGIN_TEST_CONFIRM'){
          if(id!=='local1'||!window.confirm(`Essai exceptionnel pour ${serverName} sans le plugin interne Content Manager ? Ses fonctions ne sont pas garanties.`))throw new Error(result.data.error||'Lancement annulé.');
          result=await post(path,{confirmation:id,directLaunch:true,withoutCmPlugin:true});
        }
        if(!result.response.ok)throw new Error(result.data.error||'Commande non confirmée.');
        const state=await adminRequest('/api/server-manager/state');
        const label=s=>s==='running'?'en cours':s==='stopped'?'arrêté':'inconnu';
        if(output)output.textContent=`${result.data.message||'Commande acceptée.'} · CM 1 : ${label(state.servers?.local1)} · CM 2 : ${label(state.servers?.local2)}${state.pending?.[id]?' · lancement en attente de vérification':''}`;
      }catch(error){if(output)output.textContent=error.message||'Commande non confirmée.';}
      finally{serverButton.disabled=false;}
      return;
    }
    if(event.target.closest('[data-scroll-results]')){const target=document.getElementById('mobile-round-results');if(target){target.scrollIntoView();target.focus({preventScroll:true});}}
    if(event.target.closest('[data-retry]'))show();
    if(event.target.closest('[data-install]')&&installPrompt){const prompt=installPrompt;installPrompt=null;await prompt.prompt();show();}
    const button=event.target.closest('[data-update-check]');
    if(button){
      const output=document.getElementById('update-output');button.disabled=true;candidate=null;output.textContent='Vérification en cours…';
      try{
        const result=await adminRequest('/api/admin/mobile-update/check',{});
        if(!/^[a-f0-9]{40}$/.test(result.target))throw new Error('Version reçue invalide.');
        if(!result.available){output.textContent='Le PC est déjà à jour.';return;}
        candidate=result.target;
        output.innerHTML=`<p>Version disponible : <b>${esc(candidate.slice(0,12))}</b>. Le site sera interrompu pendant la sauvegarde et le redémarrage.</p><form id="mobile-update-form"><label>Clé de mise à jour <input name="key" type="password" autocomplete="off" required minlength="43" maxlength="43"></label><button class="btn" type="submit">Installer cette version</button></form><p class="muted">Ne lance pas de mise à jour pendant une course ou pendant qu’un autre administrateur modifie le site.</p>`;
      }catch(e){output.textContent=e.message;}
      finally{button.disabled=false;}
    }
  });
  content.addEventListener('input',event=>{
    if(!event.target.matches?.('[data-driver-search]'))return;
    const q=String(event.target.value||'').trim().toLocaleLowerCase('fr');let visible=0;
    content.querySelectorAll('[data-driver-item]').forEach(item=>{const match=String(item.dataset.search||'').includes(q);item.hidden=!match;if(match)visible++;});
    const empty=content.querySelector('[data-search-empty]');if(empty)empty.hidden=visible>0;
  });
  content.addEventListener('error',event=>{
    const image=event.target;if(!image.matches?.('[data-livery-image], [data-profile-image]'))return;
    image.hidden=true;const note=image.parentElement?.querySelector('[data-image-missing]');if(note)note.hidden=false;
  },true);
  content.addEventListener('toggle',event=>{
    if(event.target.matches?.('[data-live-map]'))liveMapOpen=!!event.target.open;
  },true);
  content.addEventListener('change',event=>{
    if(event.target.matches?.('#mobile-cm-server')){mobileCmRequest++;const editor=document.getElementById('mobile-cm-editor');if(editor)editor.textContent='';return;}
    if(event.target.matches?.('[data-live-source]')){setLiveSource(event.target.value);show();return;}
    const select=event.target.closest('[data-livery-select]');if(!select)return;
    const container=select.closest('.livery'),image=container?.querySelector('[data-livery-image]'),note=container?.querySelector('[data-image-missing]');
    if(image){image.hidden=false;if(note)note.hidden=true;image.src=select.value;image.alt=select.selectedOptions[0]?.textContent||'Livrée';}
  });
  content.addEventListener('submit',async event=>{
    const form=event.target;if(!['mobile-login','mobile-server-login','mobile-update-form'].includes(form.id))return;
    event.preventDefault();const output=document.getElementById(form.id==='mobile-server-login'?'server-output':'update-output');
    if(form.id==='mobile-login'||form.id==='mobile-server-login'){
      const username=form.elements.username.value,password=form.elements.password.value;
      try{await adminRequest('/api/admin/login',{username,password});form.elements.password.value='';await show();}
      catch(e){form.elements.password.value='';output.textContent=e.message;}
      return;
    }
    if(!candidate)return;
    if(!window.confirm('Sauvegarder puis installer la version '+candidate.slice(0,12)+' ? Le site sera temporairement interrompu.'))return;
    const key=form.elements.key.value,target=candidate;form.elements.key.value='';candidate=null;
    output.textContent='Demande envoyée. Le site peut être momentanément indisponible…';
    try{await adminRequest('/api/admin/mobile-update/apply',{target,key});output.textContent='Demande transmise. Reviens dans quelques minutes pour voir le résultat.';}
    catch(e){output.textContent='Demande non confirmée : '+e.message+' Si le site redémarre, attends et consulte l’état avant de réessayer.';}
  });
  if('serviceWorker' in navigator){
    const worker=navigator.serviceWorker,hadController=!!worker.controller;
    const banner=document.getElementById('app-update-banner'),reload=document.getElementById('app-update-reload');
    if(reload)reload.addEventListener('click',()=>window.location.reload());
    if(worker.addEventListener)worker.addEventListener('controllerchange',()=>{if(hadController&&banner)banner.hidden=false;});
    worker.register('/mobile/sw.js',{scope:'/mobile/'}).then(reg=>{if(reg&&reg.update)return reg.update();}).catch(()=>{});
  }
  show();
})();
