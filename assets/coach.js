/* Onglet « Mon coach » de la fiche pilote, sur le site et dans l'appli.
 *
 * La page prépare :
 *   GDSPCoach.wrap(idPilote, htmlDeLaFiche)
 * puis appelle GDSPCoach.mount(racine, { openDriver }).
 * On se connecte avec son nom de pilote et son SteamID64 (même connexion que
 * les votes). Le serveur ne renvoie que le bilan du pilote connecté.
 * Quatre parties : manche à venir, manche précédente, en général, historique.
 */
(function(root){
  'use strict';
  const KEY='gdsp_coach_tab',PART='gdsp_coach_part',BASE='gdsp_coach_base';
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const num=(n,d=2)=>Number(n).toFixed(d).replace('.',',');
  const sec=(ms,d=2)=>num(ms/1000,d)+' s';
  const lapTime=ms=>{const t=Math.round(ms),m=Math.floor(t/60000);return m+':'+((t%60000)/1000).toFixed(3).padStart(6,'0');};
  const dayText=d=>{const t=new Date(String(d).slice(0,10)+'T12:00:00Z');return Number.isFinite(t.getTime())?t.toLocaleDateString('fr-FR',{day:'numeric',month:'long',timeZone:'UTC'}).replace(/^1 /,'1er '):'';};
  const ordinal=n=>n===1?'1er':n+'e';
  // Un navigateur connecté en admin doit joindre son jeton CSRF à chaque envoi : gdspAuth s'en charge.
  const send=(...a)=>root.gdspAuth?.fetch?root.gdspAuth.fetch(...a):fetch(...a);
  const recall=k=>{try{return root.sessionStorage.getItem(k)||'';}catch(_){return '';}};
  const remember=(k,v)=>{try{if(v)root.sessionStorage.setItem(k,v);else root.sessionStorage.removeItem(k);}catch(_){/* onglet non mémorisé */}};
  const openTab=()=>recall(KEY),rememberTab=id=>remember(KEY,id);

  function wrap(id,html){
    const on=openTab()===String(id);
    const tab=(name,label,active)=>`<button type="button" role="tab" data-coach-tab="${name}" aria-selected="${active}">${label}</button>`;
    return `<div class="coach-tabs" role="tablist" aria-label="Fiche pilote">${tab('fiche','La fiche',!on)}${tab('coach','Mon coach',on)}</div><div data-coach-fiche${on?' hidden':''}>${html}</div><div class="coach" data-coach="${esc(id)}"${on?'':' hidden'}></div>`;
  }
  const panel=(eyebrow,title,body,cls='')=>`<section class="coach-panel ${cls}"><div><div class="coach-eye">${eyebrow}</div><h3>${title}</h3></div>${body}</section>`;

  function goalsView(c){
    const n=c.next,when=n?`${esc(n.track)}, ${dayText(n.day)}`:'';
    const seen=n&&n.seen?`<p class="coach-next">Tu as déjà roulé sur ce circuit : ton meilleur tour en course est ${lapTime(n.best)}.</p>`:'';
    return `<section class="coach-goals"><div class="coach-eye">${c.goals.length>1?`Tes ${c.goals.length} objectifs`:'Ton objectif'}${when?' · '+when:' · prochaine course'}</div><ol>${c.goals.map((g,i)=>`<li><span aria-hidden="true">${i+1}</span><div><strong>${esc(g.title)}</strong><p>${esc(g.why)}</p><p class="coach-how" title="Conseil ${esc(g.code)}">${esc(g.how)}</p></div></li>`).join('')}</ol>${seen}</section>`;
  }
  function reviewView(c){
    if(!c.review.length)return '';
    return panel(`Depuis le ${dayText(c.reviewDay)}`,'Tes objectifs précédents',`<ul class="coach-review">${c.review.map(r=>`<li class="${r.met?'is-met':''}"><b>${r.met?'Atteint':'À retravailler'}</b><span>${esc(r.title)}</span></li>`).join('')}</ul>`,'is-wide');
  }
  function sectorsView(r,label){
    const s=r.sectors;if(!s)return '';
    const max=Math.max(...s.list.map(x=>x.loss),1),worst=[...s.list].sort((a,b)=>b.loss-a.loss)[0],top=[...s.list].sort((a,b)=>a.rank-b.rank||a.loss-b.loss)[0];
    const flat=worst.loss<50;
    const rows=s.list.map(x=>{const cls=flat?'':x===worst?'is-worst':x===top&&x.rank<=Math.ceil(x.count/2)?'is-top':'';
      return `<div class="coach-sector ${cls}"><div><b>Secteur ${x.number}</b><strong>${x.loss<5?'le plus rapide':'+'+sec(x.loss)}</strong></div><i><span style="width:${Math.max(2,Math.round(x.loss/max*100))}%"></span></i><small>${ordinal(x.rank)} temps sur ${x.count} pilotes${cls==='is-worst'?' · à travailler en priorité':cls==='is-top'?' · ton point fort':''}</small></div>`;}).join('');
    let ahead='';
    if(s.ahead){
      const won=s.ahead.gaps.filter(g=>g<0).reduce((a,b)=>a-b,0),lost=s.ahead.gaps.filter(g=>g>0).reduce((a,b)=>a+b,0);
      const where=s.ahead.gaps.map((g,k)=>[g,k+1]).filter(x=>x[0]>0).sort((a,b)=>b[0]-a[0])[0];
      ahead=`<p>Face à ${esc(s.ahead.name)}, arrivé juste devant toi, ${won>=5&&lost>=5?`tu gagnes ${sec(won)} par tour à certains endroits et tu en rends ${num(lost/1000)}, surtout dans le secteur ${where[1]}.`:lost>=5?`tu perds ${sec(lost)} par tour, surtout dans le secteur ${where[1]}.`:'tu étais au moins aussi rapide dans tous les secteurs.'}</p>`;
    }
    return panel(`Où tu perds du temps${label}`,flat?'Tu es au niveau des meilleurs partout':`Le secteur ${worst.number} est ta réserve`,`${rows}<small>Écart par tour avec le plus rapide de chaque secteur, sur ton tour habituel.</small>${ahead}`);
  }
  function lapsView(r,label){
    if(!r.lapLosses.length)return '';
    const hits=r.slow.filter(x=>x.cause),other=r.slow.filter(x=>!x.cause),max=Math.max(...r.lapLosses.map(x=>x.lost),1),slow=new Map(r.slow.map(x=>[x.lap,x]));
    const bars=r.lapLosses.map(x=>{const s=slow.get(x.lap);return `<span class="${s?s.cause?'is-hit':'is-slow':''}" title="Tour ${x.lap} : +${num(x.lost/1000,1)} s">${s?`<em>+${Math.round(x.lost/1000)}</em>`:''}<i style="height:${Math.max(3,Math.round(x.lost/Math.max(max,5000)*110))}px"></i>${s?`<b>${x.lap}</b>`:'<b aria-hidden="true">&nbsp;</b>'}</span>`;}).join('');
    const list=(rows,text)=>rows.length?`<li><b>Tour${rows.length>1?'s':''} ${rows.map(x=>x.lap).join(', ')} :</b> ${text}</li>`:'';
    const spot=r.spot?` ${r.spot.laps.length} fois au même endroit${r.spot.sector?`, dans le secteur ${r.spot.sector}`:''} (tours ${r.spot.laps.join(' et ')}) : c’est le premier point à revoir sur ce circuit.`:'';
    const text=list(hits.filter(x=>x.cause==='contact'),'contact avec un autre pilote.')+list(hits.filter(x=>x.cause==='wall'),'choc contre le décor.'+spot)+list(other,'aucun choc enregistré (arrêt au stand, tête-à-queue ou sortie).');
    const title=hits.length?`${Math.round(r.incidentLoss/1000)} secondes perdues en ${hits.length} tour${hits.length>1?'s':''}`:'Aucun tour perdu sur un choc';
    return panel(`Le film de la course${label}`,title,`<div class="coach-laps" style="--n:${r.lapLosses.length}" role="img" aria-label="Temps perdu à chaque tour. ${r.slow.map(x=>`Tour ${x.lap} : ${Math.round(x.lost/1000)} secondes`).join(', ')||'Aucun tour perdu'}">${bars}</div><small>Secondes perdues par tour, du 2e au dernier, face à ton tour habituel (${lapTime(r.habit)}).</small>${text?`<ul class="coach-list">${text}</ul>`:''}`);
  }
  function potentialView(c){
    const rows=c.races.map((r,i)=>[r,i]).filter(([r])=>r.sectors),best=rows.sort((a,b)=>b[0].sectors.gain-a[0].sectors.gain)[0];
    if(!best)return '';
    const [r,i]=best,s=r.sectors,tile=(l,v,cls='')=>`<div class="${cls}"><small>${l}</small><b>${v}</b></div>`;
    const ex=c.exercise?`<div class="coach-exercise"><div class="coach-eye">L’exercice du coach</div><strong>${esc(c.exercise.title)}</strong><p>${esc(c.exercise.text)}</p></div>`:'';
    return panel(`Ton potentiel${c.races.length>1?' · course '+(i+1):''}`,s.gain>=100?'Tu as mieux dans les mains':'Ton meilleur tour était presque parfait',`<div class="coach-tiles">${tile('Meilleur tour',lapTime(s.bestLap))}${tile('Tour idéal',lapTime(s.ideal))}${tile('À gagner',sec(s.gain),'is-good')}</div><p>Le tour idéal additionne tes meilleurs secteurs de la course${s.gain>=100?'. Tu les as tous réussis, mais pas dans le même tour':''}.</p>${ex}`);
  }
  function followView(c){
    const f=c.follow;if(f.length<2)return '';
    const row=(title,note,cells)=>`<div class="coach-follow-row"><div><b>${title}</b><small>${note}</small></div><div class="coach-cells">${cells.map(([v,cls])=>`<span class="${cls||''}">${v}</span>`).join('')}</div></div>`;
    const none=['–',''];
    return panel(`Ton suivi · ${f.length} dernières courses`,'Course après course',`<div class="coach-cells is-head">${f.map(r=>`<span>${esc(r.track)}<br>${dayText(r.day)}</span>`).join('')}</div>`
      +row('Arrivée','place sur le plateau',f.map(r=>r.out?['NC','is-bad']:[ordinal(r.position)+'<small>/'+r.count+'</small>','']))
      +row('Places au premier tour','de la grille à la fin du tour 1',f.map(r=>r.start==null?none:[(r.start>0?'+':r.start<0?'−':'')+Math.abs(r.start),r.start>0?'is-good':r.start<0?'is-bad':'']))
      +row('Régularité','vert : mieux que le milieu du plateau',f.map(r=>r.consistency==null?none:[sec(r.consistency),r.fieldConsistency==null?'':r.consistency<=r.fieldConsistency?'is-good':'is-bad']))
      +row('Temps perdu sur des chocs','contacts et décor',f.map(r=>r.incidentLoss==null?none:[Math.round(r.incidentLoss/1000)+' s',r.incidentLoss<1000?'is-good':r.incidentLoss>=15000?'is-bad':''])),'is-wide');
  }
  const NO_RACE='<p>Aucune course importée à ton nom pour le moment. Ton premier bilan arrivera après ta première course.</p>';
  /** Bilan d'une soirée : la dernière, ou une ancienne rouverte depuis l'historique. */
  function coachView(c){
    if(c.empty)return NO_RACE;
    const many=c.races.length>1,label=i=>many?' · course '+(i+1):'';
    // Une seule carte par sujet : la course où il y a le plus à apprendre.
    const pick=score=>c.races.map((r,i)=>[r,i,score(r)]).filter(x=>x[2]!=null).sort((a,b)=>b[2]-a[2]||b[1]-a[1])[0];
    const s=pick(r=>r.sectors?-r.incidentLoss:null),l=pick(r=>r.lapLosses.length?r.incidentLoss:null);
    return `<div class="coach-intro"><div class="coach-eye">Bilan du ${dayText(c.day.date)} · ${esc(c.day.track)} · ${esc(c.day.event)}</div><h2>${esc(c.title)}</h2><p>${esc(c.summary)}</p></div><div class="coach-grid">${s?sectorsView(s[0],label(s[1])):''}${l?lapsView(l[0],label(l[1])):''}${potentialView(c)}</div><div data-coach-corners></div><p class="coach-note">Calculé automatiquement à partir des résultats importés, sans effet sur les classements. Les secteurs n’existent que sur les courses récentes.</p>`;
  }
  /** Manche à venir : les essais (s'il y en a assez) passent devant les objectifs. */
  function nextView(c,practice){
    const n=c.next,enough=practice?.status==='ready'&&practice.corners.length>0;
    const head=`<div class="coach-intro"><div class="coach-eye">${n?`${esc(n.event)} · ${dayText(n.day)}`:'Manche à venir'}</div><h2>${n?esc(n.track):'Pas encore de date au calendrier'}</h2></div>`;
    const goals=c.empty?NO_RACE:goalsView(c);
    const wait=!practice||practice.status==='none'?'<p class="coach-note"><b>Tes virages :</b> ils s’affichent ici dès que tu as 3 tours réguliers en essais ou en qualifs, avec le bandeau « gdspcoach ok » en jeu.</p>':'';
    return head+(enough?`${practiceView(practice)}<div data-coach-rivals></div>${goals}`:goals+(practiceView(practice)||wait));
  }
  // ── En général et historique ─────────────────────────────────────
  function generalView(g,c){
    const own=c&&!c.empty?`<div class="coach-grid">${followView(c)}${reviewView(c)}</div>`:'';
    if(!g||g.status!=='ready')return `<div class="coach-intro"><div class="coach-eye">En général</div><h2>Encore trop tôt pour un bilan général</h2><p>Il faut au moins ${g?.need||3} courses pour voir ce qui revient d’un circuit à l’autre.</p></div>${own}`;
    const side=(title,rows,cls,none)=>`<section class="coach-panel ${cls}"><h3>${title}</h3>${rows.length?`<ul>${rows.map(x=>`<li><b>${esc(x.value)}</b><div><strong>${esc(x.title)}</strong><span>${esc(x.text)}</span></div></li>`).join('')}</ul>`:`<p>${none}</p>`}</section>`;
    const bars=(rows,max)=>`<ol class="coach-corner-list is-bars">${rows.map(x=>`<li><div><span><strong>${esc(x.name)}</strong> · ${x.text}</span><i><span class="${x.cls}" style="width:${Math.max(2,Math.round(x.loss/max*100))}%"></span></i></div></li>`).join('')}</ol>`;
    const panels=[],high=Math.max(...g.classes.map(x=>x.loss),.05),low=Math.min(...g.classes.map(x=>x.loss)),tm=Math.max(...g.trend.map(x=>x.loss),.05);
    if(g.classes.length>1)panels.push(`<section class="coach-panel"><h3>Temps perdu selon le virage</h3>${bars(g.classes.map(x=>({name:x.name,text:`${x.range} · +${s2(x.loss)}`,loss:x.loss,cls:x.loss===high?'is-bad':x.loss===low?'is-ok':'is-mid'})),high)}<p>En moyenne par virage et par tour, face au plus rapide.</p></section>`);
    if(g.trend.length>1)panels.push(`<section class="coach-panel"><h3>Temps perdu par manche</h3>${bars(g.trend.map(x=>({name:x.track,text:`+${s2(x.loss)} par tour`,loss:x.loss,cls:'is-mid'})),tm)}<p>Les circuits sont différents : lis la tendance, pas le chiffre exact.</p></section>`);
    return `<div class="coach-intro"><div class="coach-eye">En général · ${g.races} course${g.races>1?'s':''}${g.measured?`, dont ${g.measured} avec virage par virage`:''}</div><h2>${esc(g.title)}</h2><p>Ce qui revient d’un circuit à l’autre, face au plus rapide de chaque virage et au milieu du plateau.</p></div>
      <div class="coach-pros">${side('Tes points forts',g.good,'is-good','Rien ne ressort nettement pour le moment.')}${side('À travailler',g.bad,'is-weak','Rien ne revient d’une course à l’autre.')}</div>
      ${panels.length?`<div class="coach-corners coach-pros">${panels.join('')}</div>`:''}${own}
      ${g.priority?`<section class="coach-ideal"><div><div class="coach-eye">Ta priorité pour toutes les pistes</div><strong>${esc(g.priority.title)}</strong></div><p>${esc(g.priority.text)}</p></section>`:''}`;
  }
  function historyView(list){
    if(!list.length)return NO_RACE;
    return `<div class="coach-intro"><div class="coach-eye">Historique · ${list.length} soirée${list.length>1?'s':''} de course</div><h2>Toutes tes courses avec le coach</h2><p>Touche une soirée pour rouvrir son bilan complet.</p></div><ol class="coach-hist">${[...list].reverse().map(h=>`<li><button type="button" data-coach-evening="${esc(h.key)}"><span class="is-track"><strong>${esc(h.day.track)}</strong><small>${dayText(h.day.date)} · ${esc(h.day.event)}</small></span><span><small>Arrivée</small><b>${h.races.map(x=>x.out?'NC':`${ordinal(x.position)}/${x.count}`).join(' · ')}</b></span><span><small>Virages${h.corners?.from==='practice'?' (essais)':''}</small><b>${h.corners?`+${s2(h.corners.loss)}`:'–'}</b></span><span class="is-goals"><small>Objectifs d’avant</small><b>${h.goals?`${h.met} atteint${h.met>1?'s':''} sur ${h.goals}`:'–'}</b></span><i aria-hidden="true">›</i></button></li>`).join('')}</ol><p class="coach-note">« Virages » est le temps perdu par tour face au plus rapide de chaque virage. Il existe quand le replay de la course est sur le site, ou quand le script a reçu tes tours d’essais.</p>`;
  }
  // ── Virage par virage : tiré du replay de la course ──────────────
  const ME='#b8402c',OTHER='#1b7fb0',INK='#102a32',MUTED='#56625f';
  const level=loss=>loss>=.1?'is-bad':loss>=.03?'is-mid':'is-ok';
  const s2=v=>num(v)+' s';
  function cornerMap(r){
    const W=640,H=420,P=36,xs=r.path.map(p=>p[0]),zs=r.path.map(p=>p[1]),x0=Math.min(...xs),x1=Math.max(...xs),z0=Math.min(...zs),z1=Math.max(...zs);
    const k=Math.min((W-2*P)/((x1-x0)||1),(H-2*P)/((z1-z0)||1)),h=Math.round((z1-z0)*k+2*P),dx=(W-(x1-x0)*k)/2,n=r.path.length;
    const at=m=>{const p=r.path[Math.max(0,Math.min(n-1,Math.round(m/r.pathStep)))];return [(p[0]-x0)*k+dx,(p[1]-z0)*k+P];};
    const line=(a,b)=>{let d='';for(let m=a;m<=b;m+=r.pathStep)d+=(d?'L':'M')+at(m).map(v=>v.toFixed(1)).join(' ');return d;};
    const zones=r.corners.map(c=>`<path class="${level(c.loss)}" d="${line(...c.zone)}"></path>`).join('');
    const marks=r.corners.map(c=>{
      const a=at(c.apex-40),p=at(c.apex),b=at(c.apex+40);let nx=p[0]-(a[0]+b[0])/2,ny=p[1]-(a[1]+b[1])/2;const l=Math.hypot(nx,ny)||1;
      const x=Math.max(16,Math.min(W-16,p[0]+nx/l*32)),y=Math.max(16,Math.min(h-16,p[1]+ny/l*32));
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="15"></circle><text x="${x.toFixed(1)}" y="${(y+6).toFixed(1)}">${c.n}</text>`;}).join('');
    const [sx,sy]=at(0),worst=[...r.corners].filter(c=>c.loss>=.1).map(c=>c.n);
    return `<svg class="coach-map" viewBox="0 0 ${W} ${h}" role="img" aria-label="Tracé du circuit. ${worst.length?'Virages les plus coûteux : '+worst.join(', '):'Aucun virage vraiment coûteux'}"><path class="is-track" d="${line(0,r.length)}Z"></path>${zones}<circle class="is-start" cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="6"></circle>${marks}</svg>`;
  }
  const CW=360,CH=196,CL=32,CR=8,CT=20,CB=20;
  function cornerScale(c){
    const all=[...c.me.speed,...(c.other?.speed||[])],lo=Math.floor((Math.min(...all)-3)/20)*20,hi=Math.ceil((Math.max(...all)+1)/20)*20,n=c.me.speed.length;
    return {lo,hi,n,x:i=>CL+i/Math.max(1,n-1)*(CW-CL-CR),y:v=>CT+(hi-v)/(hi-lo)*(CH-CT-CB)};
  }
  function cornerChart(c){
    const s=cornerScale(c),ax=s.x((c.apex-c.from)/c.step);let grid='';
    const every=s.hi-s.lo>120?40:20;
    for(let v=s.lo;v<=s.hi;v+=every)grid+=`<line x1="${CL}" x2="${CW-CR}" y1="${s.y(v)}" y2="${s.y(v)}" stroke="#ddd0b6"></line><text x="${CL-5}" y="${s.y(v)+4}" text-anchor="end">${v}</text>`;
    const curve=(t,col)=>`<path d="${t.speed.map((v,i)=>(i?'L':'M')+s.x(i).toFixed(1)+' '+s.y(v).toFixed(1)).join('')}" fill="none" stroke="${col}" stroke-width="2.5" stroke-linejoin="round"></path>`;
    const strip=(t,col,y,name)=>{
      const runs=(flags,op)=>[...flags.matchAll(/1+/g)].map(m=>`<rect x="${s.x(m.index).toFixed(1)}" y="${y}" width="${Math.max(2,s.x(Math.min(s.n-1,m.index+m[0].length))-s.x(m.index)).toFixed(1)}" height="10" fill="${col}" fill-opacity="${op}"></rect>`).join('');
      return `<text x="${CL}" y="${y-4}" fill="${INK}">${esc(name)}</text><rect x="${CL}" y="${y}" width="${CW-CL-CR}" height="10" fill="#e9dfc9"></rect>${runs(t.lift,.35)}${runs(t.brake,1)}`;};
    return `<svg class="coach-curve" viewBox="0 0 ${CW} ${CH+(c.other?62:32)}" role="img" aria-label="Vitesse dans le virage ${c.n} : toi${c.other?' et '+esc(c.rival):''}"><text x="${CL}" y="11">Vitesse (km/h)</text>${grid}${c.other?curve(c.other,OTHER):''}${curve(c.me,ME)}<line x1="${ax.toFixed(1)}" x2="${ax.toFixed(1)}" y1="${CT}" y2="${CH-CB}" stroke="${MUTED}" stroke-dasharray="3 3"></line><text x="${ax.toFixed(1)}" y="${CH-5}" text-anchor="middle">milieu du virage</text>${strip(c.me,ME,CH+18,'Toi')}${c.other?strip(c.other,OTHER,CH+48,c.rival):''}<line class="coach-cursor" y1="${CT}" y2="${CH+(c.other?58:28)}" stroke="${INK}" visibility="hidden"></line></svg>`;
  }
  const key=(c,t)=>`<span><i style="background:${c}"></i>${t}</span>`;
  const cornerLegend=c=>key(ME,'Toi')+(c.other?key(OTHER,esc(c.rival)):'');
  function cornerCard(c,i){
    return `<article class="coach-panel" data-corner-card="${i}"><div class="coach-corner-head"><span class="coach-eye">Priorité ${i+1} · Virage ${c.n}</span><b>+${s2(c.loss)}</b></div><h3>${esc(c.title)}</h3><div class="coach-key" data-corner-key>${cornerLegend(c)}</div>${cornerChart(c)}<p>${esc(c.why)}</p><div class="coach-exercise"><div class="coach-eye">À essayer</div><p title="Conseil ${esc(c.code)}">${esc(c.how)}</p></div></article>`;
  }
  const CORNER_NOTES={failed:'le replay de cette course n’a pas pu être lu.',mismatch:'le replay ne correspond pas aux résultats de cette course.',short:'il faut au moins trois tours réguliers dans la course.',unsure:'ta connexion a trop sauté pendant cette course, tes mesures ne sont pas sûres.',alone:'il n’y a personne à qui te comparer sur cette course.',none:'il apparaîtra quand le replay de la course sera sur le site.'};
  function cornerTitle(r){
    const n=r.cards.length,top=s2(r.cards.reduce((s,c)=>s+c.loss,0))+(r.isTop?' sur ton meilleur tour':' par tour');
    return !n?'Tu es au niveau des meilleurs dans tous les virages.':n===1?`Un virage te coûte ${top}.`:`${n===2?'Deux':'Trois'} virages te coûtent ${top}.`;
  }
  function cornerTop(r){
    // Long circuit : seulement les virages les plus coûteux, dans l'ordre du tour.
    const rows=r.corners.length<=12?r.corners:[...r.corners].sort((a,b)=>b.loss-a.loss).slice(0,12).sort((a,b)=>a.n-b.n),max=Math.max(...r.corners.map(c=>c.loss),.05);
    const list=rows.map(c=>`<li><b>${c.n}</b><div><span>${c.loss>=.005?`+${s2(c.loss)} sur ${esc(c.rival)}`:r.field===1?'toujours au même niveau':'personne n’est plus rapide'}</span><i><span class="${level(c.loss)}" style="width:${Math.round(c.loss/max*100)}%"></span></i></div></li>`).join('');
    return `<div class="coach-corner-top"><section class="coach-panel"><h3>Où tu perds du temps</h3>${cornerMap(r)}<div class="coach-key is-wide"><span><i class="is-bad"></i>0,10 s ou plus</span><span><i class="is-mid"></i>0,03 à 0,10 s</span><span><i class="is-ok"></i>presque rien</span></div></section><section class="coach-panel"><h3>${rows.length<r.corners.length?`Les ${rows.length} virages les plus coûteux`:'Temps perdu par virage'}</h3><ol class="coach-corner-list">${list}</ol></section></div>`;
  }
  // Mêmes couleurs que les barres de cornerChart (pâle = la couleur à 35 % sur le fond beige).
  const bars=(me,other,text,edge='')=>`<span>${[me,other].filter(Boolean).map(c=>`<i style="background:${c};${edge}"></i>`).join('')}${text}</span>`;
  const cornerCards=r=>r.cards.length?`<div class="coach-key is-wide"><b>Barres sous les courbes :</b>${bars(ME,OTHER,'foncé = frein')}${bars('#d8a792','#a1bdc0','pâle = accélérateur lâché, sans freiner')}${bars('#e9dfc9','','beige = accélère','box-shadow:inset 0 0 0 1px #b9ab8c')}</div><div class="coach-corner-cards">${r.cards.map(cornerCard).join('')}</div>`:'';
  // Comparer les tours habituels ou les meilleurs tours : le choix vaut pour tout le coach.
  const wanted=()=>recall(BASE)==='top';
  const based=r=>r&&r.top&&wanted()?{...r,...r.top,isTop:true}:r;
  const basePick=r=>r.top?`<div class="coach-pick" role="group" aria-label="Tours comparés">${[['usual','Tour habituel'],['top','Meilleur tour']].map(([k,l])=>`<button type="button" data-coach-base="${k}" aria-pressed="${(k==='top')===!!r.isTop}">${l}</button>`).join('')}</div>`:'';
  function bindBase(host,draw){
    for(const b of host.querySelectorAll('[data-coach-base]'))b.addEventListener('click',()=>{const k=b.getAttribute('data-coach-base');remember(BASE,k==='top'?k:'');draw();host.querySelector(`[data-coach-base="${k}"]`)?.focus({preventScroll:true});});
  }
  /** Essais et qualifs : mesuré par le script du serveur, même si les pilotes n'ont pas roulé ensemble. */
  function practiceView(raw){
    const p=based(raw);if(!p||p.status==='none')return '';
    const head=(title,text)=>`<div class="coach-intro"><div class="coach-eye">Essais et qualifs · ${esc(p.track)}</div><h2>${title}</h2><p>${text}</p>${basePick(p)}</div>`;
    const best=`Ton meilleur tour propre : ${lapTime(p.bestLap)}.`;
    if(p.status!=='ready'||!p.corners.length){const left=p.need-p.done;return `<section class="coach-corners">${head(p.status==='short'&&left>0?`Encore ${left} tour${left>1?'s':''} régulier${left>1?'s':''} pour tes premiers conseils`:'Pas encore assez de tours comparables',`${best} Ensuite, le tableau de tes virages s’affiche ici et se met à jour à chaque tour propre.`)}</section>`;}
    const alone=p.field===1,gain=p.bestLap-p.ideal;
    const title=alone?`Il y a ${s2(p.total)} à gagner en répétant tes meilleurs passages.`:cornerTitle(p);
    const text=p.isTop?(alone?`Personne d’autre n’a encore assez de tours propres ici avec ta voiture. En attendant, ton meilleur tour est comparé à ton meilleur passage dans chaque virage.`:`Ton meilleur tour propre (${lapTime(p.time)}) est comparé au meilleur tour des ${p.field-1===1?'autres, ici un seul pilote':`${p.field-1} autres pilotes`}, virage par virage. En tout, il y a ${s2(p.total)} à gagner sur ce tour.`):alone?`Personne d’autre n’a encore assez de tours propres ici avec ta voiture. En attendant, tes ${p.laps} tours réguliers sont comparés à ton meilleur passage dans chaque virage.`:`Tes ${p.laps} tours réguliers sont comparés au plus rapide des ${p.field} pilotes dans chaque virage, même si vous n’avez pas roulé ensemble. En tout, il y a ${s2(p.total)} à gagner par tour.`;
    return `<section class="coach-corners" data-coach-best>${head(title,text)}${cornerTop(p)}${cornerCards(p)}<section class="coach-ideal"><div><div class="coach-eye">Ton tour idéal par virage</div><strong>${lapTime(p.ideal)}</strong></div><p>C’est ton meilleur passage dans chaque virage, mis bout à bout. ${best}${gain>=50?` Tu as donc déjà ${sec(gain)} de mieux dans les mains.`:''}</p></section><p class="coach-note">Mesuré sur les tours propres roulés en essais ou en qualifs avec le bandeau « gdspcoach ok ». Les numéros suivent l’ordre du tour.</p></section>`;
  }
  const near=v=>Math.abs(v)<.005,signed=v=>near(v)?'0,00':(v>0?'+':'−')+num(Math.abs(v));
  /** Le pilote face à chacun des autres pilotes qui ont des tours sur ce circuit. */
  function rivalsView(p,index){
    const all=p.rivals||[],mine=all.findIndex(x=>x.me),o=based(all[index]);
    if(all.length<2||mine<0||!o||o.me)return '';
    const gap=x=>(o.isTop?all[mine].best-x.best:all[mine].usual-x.usual)/1000;
    const max=Math.max(...o.delta.map(Math.abs),.05),lost=o.delta.filter(d=>d>=.005).reduce((a,b)=>a+b,0),won=-o.delta.filter(d=>d<=-.005).reduce((a,b)=>a+b,0),net=lost-won,name=esc(o.name);
    const rows=all.map((x,i)=>`<li><button type="button" ${x.me?'disabled class="is-me"':`data-coach-rival="${i}" aria-pressed="${i===index}"`}><b>${i+1}</b><span class="is-who">${x.me?'Toi':esc(x.name)}<small>${x.laps} tours réguliers</small></span><span class="is-best"><small>Meilleur tour</small>${lapTime(x.best)}</span><span class="is-usual"><small>Tour habituel</small>${lapTime(x.usual)}</span><b class="is-gap">${x.me?'':signed(gap(x))+' s'}</b></button></li>`).join('');
    const bars=o.delta.map((d,i)=>`<li><b>${i+1}</b><i><span class="${d>0?'is-lost':'is-won'}" style="width:${(Math.abs(d)/max*50).toFixed(1)}%"></span></i><em class="${near(d)?'':d>0?'is-lost':'is-won'}">${near(d)?'égalité':signed(d)+' s'}</em></li>`).join('');
    const verdict=net>=.005?`Tu perds ${s2(net)} ${o.isTop?'sur vos meilleurs tours':'par tour'} face à ${name}.`:net<=-.005?`Tu gagnes ${s2(-net)} ${o.isTop?'sur vos meilleurs tours':'par tour'} sur ${name}.`:`Tu es au même niveau que ${name}.`;
    return `<section class="coach-corners"><div class="coach-intro"><div class="coach-eye">Face aux autres pilotes</div><h2>${p.capped?`Toi et les ${all.length-1} pilotes les plus rapides.`:`Tu es ${ordinal(mine+1)} sur ${all.length} pilotes.`}</h2><p>Les pilotes qui ont au moins 3 tours réguliers ici avec la même voiture, classés par meilleur tour. Touche un pilote pour te comparer à lui.</p></div>
      <div class="coach-duel"><section class="coach-panel"><h3>Les pilotes</h3><ol class="coach-rivals">${rows}</ol><small>À droite : ton ${o.isTop?'meilleur tour':'tour habituel'} moins le sien. Avec un +, il est plus rapide que toi.</small></section>
      <section class="coach-panel" data-coach-duel><h3>Toi et ${name}</h3><p>${verdict}${won>=.005&&lost>=.005?` Tu reprends ${s2(won)} dans certains virages et tu en perds ${num(lost)} dans d’autres.`:''}</p><div class="coach-axis"><span>tu es devant</span><span>tu es derrière</span></div><ol class="coach-versus">${bars}</ol></section></div>
      ${o.cards.length?`<h3 class="coach-where">Où ${name} te bat le plus</h3>${cornerCards(o)}`:`<p class="coach-note">${name} ne te bat nettement dans aucun virage.</p>`}</section>`;
  }
  function bindRivals(host,p){
    const all=p.rivals||[],mine=all.findIndex(x=>x.me);
    const draw=(index,touched)=>{
      host.innerHTML=rivalsView(p,index);bindCards(host,based(all[index])?.cards||[]);
      for(const b of host.querySelectorAll('[data-coach-rival]'))b.addEventListener('click',()=>draw(Number(b.getAttribute('data-coach-rival')),true));
      if(!touched)return;
      host.querySelector(`[data-coach-rival="${index}"]`).focus({preventScroll:true});
      // Sur téléphone, le détail est sous la liste.
      if(root.innerWidth<=760)host.querySelector('[data-coach-duel]').scrollIntoView({block:'center'});
    };
    // D'abord le pilote juste devant, sinon le suivant.
    if(host&&mine>=0&&all.length>1)draw(mine?mine-1:1);
  }
  function cornersView(races,course){
    const ready=(races||[]).filter(r=>r.status==='ready');
    if(!ready.length){const why=(races||[]).map(r=>r.status).find(s=>s!=='none')||'none';return `<p class="coach-note"><b>Virage par virage :</b> ${CORNER_NOTES[why]||CORNER_NOTES.failed}</p>`;}
    const chosen=ready.find(x=>x.course===course)||ready[ready.length-1],r=based(chosen);
    const pick=ready.length>1?`<div class="coach-pick" role="group" aria-label="Choisir la course">${ready.map(x=>`<button type="button" data-corner-race="${x.course}" aria-pressed="${x===chosen}">Course ${x.course}</button>`).join('')}</div>`:'';
    const gain=r.bestLap==null?0:r.bestLap-r.ideal;
    const ideal=r.bestLap==null?'':`<section class="coach-ideal"><div><div class="coach-eye">Ton tour idéal par virage</div><strong>${lapTime(r.ideal)}</strong></div><p>C’est ton meilleur passage dans chaque virage, mis bout à bout. C’est plus précis que par secteur. Ton meilleur tour de la course est ${lapTime(r.bestLap)}.${gain>=50?` Tu as donc déjà ${sec(gain)} de mieux dans les mains.`:''}</p></section>`;
    const out=r.unsure.length?` ${esc(r.unsure.join(', '))} : pas de comparaison, la connexion rend les mesures peu sûres.`:'';
    return `<section class="coach-corners"><div class="coach-intro"><div class="coach-eye">Virage par virage · course ${r.course}</div><h2>${cornerTitle(r)}</h2><p>${r.isTop?`Ton meilleur tour propre (${lapTime(r.time)}) est comparé au meilleur tour des autres, virage par virage. En tout, il y a ${s2(r.total)} à gagner sur ce tour. Un seul tour peut tromper : pour tes habitudes, regarde « Tour habituel ».`:`Sur tes ${r.laps} tours réguliers, tu es comparé au pilote le plus rapide de chaque virage. En tout, il y a ${s2(r.total)} à gagner par tour.`}</p>${pick}${basePick(r)}</div>
      ${cornerTop(r)}${cornerCards(r)}${ideal}
      <p class="coach-note">Mesuré dans le replay de la course. Les numéros suivent l’ordre du tour et peuvent différer des noms officiels. En ligne, le jeu dit si un pilote freine, pas avec quelle force.${out}</p></section>`;
  }
  function bindCards(host,cards){
    for(const card of host.querySelectorAll('[data-corner-card]')){
      const c=cards[Number(card.getAttribute('data-corner-card'))],svg=card.querySelector('.coach-curve'),cursor=svg.querySelector('.coach-cursor'),legend=card.querySelector('[data-corner-key]'),s=cornerScale(c);
      const move=e=>{
        const box=svg.getBoundingClientRect(),x=(e.clientX-box.left)/box.width*CW,i=Math.max(0,Math.min(s.n-1,Math.round((x-CL)/(CW-CL-CR)*(s.n-1)))),d=c.from+i*c.step-c.apex;
        cursor.setAttribute('x1',s.x(i));cursor.setAttribute('x2',s.x(i));cursor.setAttribute('visibility','visible');
        legend.innerHTML=key(ME,`Toi <b>${Math.round(c.me.speed[i])}</b>`)+(c.other?key(OTHER,`${esc(c.rival)} <b>${Math.round(c.other.speed[i])}</b>`):'')+`<span>${Math.abs(d)<c.step?'au milieu':`${Math.abs(d)} m ${d<0?'avant':'après'}`}</span>`;
      };
      svg.addEventListener('pointermove',move);svg.addEventListener('pointerdown',move);
      svg.addEventListener('pointerleave',()=>{cursor.setAttribute('visibility','hidden');legend.innerHTML=cornerLegend(c);});
    }
  }
  function bindCorners(host,races){
    const draw=course=>{
      host.innerHTML=cornersView(races,course);
      const ready=races.filter(r=>r.status==='ready'),r=ready.find(x=>x.course===course)||ready[ready.length-1];
      for(const b of host.querySelectorAll('[data-corner-race]'))b.addEventListener('click',()=>{const n=Number(b.getAttribute('data-corner-race'));draw(n);host.querySelector(`[data-corner-race="${n}"]`)?.focus();});
      bindCards(host,based(r)?.cards||[]);bindBase(host,()=>draw(course));
    };
    draw();
  }
  const loginView=(typed,error)=>`<section class="coach-panel coach-login"><div><div class="coach-eye">Réservé aux pilotes GDSP</div><h3>Connecte-toi pour voir ton coach</h3></div><p>Ton bilan de course, tes objectifs pour la prochaine manche et ton suivi.</p><form><label>Nom de pilote<input name="name" required maxlength="100" autocomplete="nickname" value="${esc(typed?.name)}"></label><label>SteamID64 (17 chiffres)<input name="steamId" required maxlength="120" inputmode="numeric" autocomplete="off" placeholder="7656119…" value="${esc(typed?.steamId)}"></label><button type="submit">Se connecter</button></form>${error?`<p class="coach-error" role="alert">${esc(error)}</p>`:''}<small>Ton nom comme dans les résultats. Ton SteamID64 se trouve dans Steam : clic sur ton pseudo en haut à droite, puis « Détails du compte ».</small></section>`;

  function mount(scope,opts){
    opts=opts||{};
    const box=scope&&scope.querySelector&&scope.querySelector('[data-coach]');
    if(!box)return;
    const id=box.getAttribute('data-coach'),fiche=scope.querySelector('[data-coach-fiche]'),tabs=[...scope.querySelectorAll('[data-coach-tab]')];
    const post=(action,body)=>send('/api/round-polls/'+action,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const alive=()=>box.isConnected!==false;
    function login(typed,error){
      box.innerHTML=loginView(typed,error);
      const form=box.querySelector('form');
      form.addEventListener('submit',async e=>{
        e.preventDefault();
        const name=form.elements.name.value.trim(),steamId=form.elements.steamId.value.trim();
        form.querySelector('button').disabled=true;
        try{
          // Une adresse de profil Steam collée entière convient aussi.
          const r=await post('login',{name,steamId:(steamId.match(/7656119\d{10}/)||[steamId])[0]}),j=await r.json().catch(()=>({}));
          if(!r.ok)throw new Error(j.error||'HTTP '+r.status);
          root.GDSPPilot?.refresh();
          if(alive())load();
        }catch(err){if(alive())login({name,steamId},err.message||'Connexion impossible.');}
      });
    }
    async function get(route){
      const r=await fetch('/api/coach/'+route,{credentials:'same-origin',cache:'no-store'}),j=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(j.error||'HTTP '+r.status);
      return j;
    }
    // Le premier affichage après l'envoi d'un replay attend la fin du calcul (quelques secondes).
    async function corners(host,key,practice){
      if(!host)return;
      for(let tries=0;tries<40&&host.isConnected!==false;tries++){
        try{
          const j=await get('corners'+(key?'?key='+encodeURIComponent(key):''));
          if(!j.authenticated)return load();
          if(!j.races.some(x=>x.status==='building')){
            // Sans replay, les essais de cette manche servent de virage par virage.
            if(!j.races.some(x=>x.status==='ready')&&practice?.status==='ready'){const draw=()=>{host.innerHTML=practiceView(practice)+'<div data-coach-rivals></div>';bindPractice(host,practice,draw);};draw();return;}
            return bindCorners(host,j.races);
          }
          host.innerHTML='<p class="coach-note" role="status"><b>Virage par virage :</b> le coach lit le replay de ta course…</p>';
        }catch(e){host.innerHTML=`<p class="coach-note">${esc(e.message)}</p>`;return;}
        await new Promise(done=>setTimeout(done,3000));
      }
      host.innerHTML='<p class="coach-note"><b>Virage par virage :</b> le calcul est long. Reviens dans quelques minutes.</p>';
    }
    function bindPractice(host,p,draw){
      const best=host.querySelector('[data-coach-best]'),rivals=host.querySelector('[data-coach-rivals]');
      if(best)bindCards(best,based(p).cards||[]);
      bindBase(host,draw);
      if(rivals)bindRivals(rivals,p);
    }
    const PARTS=[['next','Manche à venir'],['last','Manche précédente'],['general','En général'],['history','Historique']];
    let turn=0; // une réponse lente ne remplace pas la partie ouverte entre-temps
    async function part(view,me,name,key){
      const mine=++turn,still=()=>mine===turn&&view.isConnected!==false;
      const wait=text=>{view.innerHTML=`<p role="status">${text}</p>`;};
      for(const b of box.querySelectorAll('[data-coach-part]'))b.setAttribute('aria-selected',String(b.getAttribute('data-coach-part')===name));
      remember(PART,name);
      try{
        if(name==='next'){
          view.innerHTML=nextView(me.coach,null);
          let j;
          try{j=await get('practice');}catch(e){if(still())view.insertAdjacentHTML('beforeend',`<p class="coach-note">${esc(e.message)}</p>`);return;}
          if(!still())return;
          if(!j.authenticated)return load();
          const draw=()=>{view.innerHTML=nextView(me.coach,j.practice);bindPractice(view,j.practice,draw);};draw();
        }else if(name==='last'||key){
          if(me.coach.empty){view.innerHTML=NO_RACE;return;}
          wait('Le coach ouvre ce bilan…');
          const j=await get('evening'+(key?'?key='+encodeURIComponent(key):''));
          if(!still())return;
          if(!j.authenticated)return load();
          view.innerHTML=(key?'<button type="button" class="coach-back">Retour à l’historique</button>':'')+coachView(j.coach);
          view.querySelector('.coach-back')?.addEventListener('click',()=>part(view,me,'history'));
          if(key){view.querySelector('.coach-back').focus({preventScroll:true});box.scrollIntoView({block:'start'});}
          corners(view.querySelector('[data-coach-corners]'),key,j.practice);
        }else{
          wait('Le coach relit toutes tes courses…');
          const j=await get('history');
          if(!still())return;
          if(!j.authenticated)return load();
          view.innerHTML=(name==='general'?generalView(j.general,me.coach):historyView(j.evenings))+(j.building?'<p class="coach-note" role="status">Des replays sont encore en cours de lecture : reviens dans quelques minutes pour avoir tous les virages.</p>':'');
          for(const b of view.querySelectorAll('[data-coach-evening]'))b.addEventListener('click',()=>part(view,me,'history',b.getAttribute('data-coach-evening')));
        }
      }catch(e){if(still())view.innerHTML=`<p class="coach-error" role="alert">${esc(e.message||'Coach indisponible.')}</p>`;}
    }
    async function load(){
      turn++;
      box.innerHTML='<p role="status">Le coach analyse tes courses…</p>';
      try{
        const j=await get('me');
        if(!alive())return;
        if(!j.authenticated)return login();
        const mine=j.pilot.id===id;
        box.innerHTML=`<div class="coach-session"><span>Connecté : <b>${esc(j.pilot.name)}</b></span><button type="button" data-coach-logout>Changer de pilote</button></div>`
          +(mine?`<div class="coach-parts" role="tablist" aria-label="Mon coach">${PARTS.map(([k,l])=>`<button type="button" role="tab" data-coach-part="${k}">${l}</button>`).join('')}</div><div data-coach-view></div>`:`<section class="coach-panel"><p>Cette fiche n’est pas la tienne : le coach ne montre que ton propre bilan.</p><button type="button" class="coach-open" data-coach-open>Ouvrir mon coach</button></section>`);
        box.querySelector('[data-coach-logout]').addEventListener('click',async()=>{try{await post('logout',{});}catch(_){/* relu juste après */}root.GDSPPilot?.refresh();if(alive())load();});
        box.querySelector('[data-coach-open]')?.addEventListener('click',()=>{rememberTab(j.pilot.id);opts.openDriver?.(j.pilot.id);});
        if(!mine)return;
        const view=box.querySelector('[data-coach-view]'),kept=recall(PART);
        for(const b of box.querySelectorAll('[data-coach-part]'))b.addEventListener('click',()=>part(view,j,b.getAttribute('data-coach-part')));
        part(view,j,PARTS.some(([k])=>k===kept)?kept:'next');
      }catch(e){
        if(!alive())return;
        box.innerHTML=`<section class="coach-panel"><p class="coach-error" role="alert">${esc(e.message||'Coach indisponible.')}</p><button type="button" class="coach-open">Réessayer</button></section>`;
        box.querySelector('.coach-open').addEventListener('click',load);
      }
    }
    function show(coach){
      for(const t of tabs)t.setAttribute('aria-selected',String((t.getAttribute('data-coach-tab')==='coach')===coach));
      fiche.hidden=coach;box.hidden=!coach;rememberTab(coach?id:'');
      if(coach&&!box.childElementCount)load();
    }
    for(const t of tabs)t.addEventListener('click',()=>show(t.getAttribute('data-coach-tab')==='coach'));
    if(!box.hidden)load();
  }
  const api={wrap,mount,openTab:id=>rememberTab(id),coachView,nextView,generalView,historyView,cornersView,practiceView,rivalsView,loginView};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.GDSPCoach=api;
})(typeof globalThis==='object'?globalThis:this);
