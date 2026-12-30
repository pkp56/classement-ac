/* Onglet « Mon coach » de la fiche pilote, sur le site et dans l'appli.
 *
 * La page prépare :
 *   GDSPCoach.wrap(idPilote, htmlDeLaFiche)
 * puis appelle GDSPCoach.mount(racine, { openDriver }).
 * On se connecte avec son nom de pilote et son SteamID64 (même connexion que
 * les votes). Le serveur ne renvoie que le bilan du pilote connecté.
 */
(function(root){
  'use strict';
  const KEY='gdsp_coach_tab';
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const num=(n,d=2)=>Number(n).toFixed(d).replace('.',',');
  const sec=(ms,d=2)=>num(ms/1000,d)+' s';
  const lapTime=ms=>{const t=Math.round(ms),m=Math.floor(t/60000);return m+':'+((t%60000)/1000).toFixed(3).padStart(6,'0');};
  const dayText=d=>{const t=new Date(String(d).slice(0,10)+'T12:00:00Z');return Number.isFinite(t.getTime())?t.toLocaleDateString('fr-FR',{day:'numeric',month:'long',timeZone:'UTC'}).replace(/^1 /,'1er '):'';};
  const ordinal=n=>n===1?'1er':n+'e';
  function openTab(){try{return root.sessionStorage.getItem(KEY)||'';}catch(_){return '';}}
  function rememberTab(id){try{if(id)root.sessionStorage.setItem(KEY,id);else root.sessionStorage.removeItem(KEY);}catch(_){/* onglet non mémorisé */}}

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
      +row('Temps perdu sur des chocs','contacts et décor',f.map(r=>r.incidentLoss==null?none:[Math.round(r.incidentLoss/1000)+' s',r.incidentLoss<1000?'is-good':r.incidentLoss>=15000?'is-bad':''])));
  }
  function coachView(c){
    if(c.empty)return '<p>Aucune course importée à ton nom pour le moment. Ton premier bilan arrivera après ta première course.</p>';
    const many=c.races.length>1,label=i=>many?' · course '+(i+1):'';
    // Une seule carte par sujet : la course où il y a le plus à apprendre.
    const pick=score=>c.races.map((r,i)=>[r,i,score(r)]).filter(x=>x[2]!=null).sort((a,b)=>b[2]-a[2]||b[1]-a[1])[0];
    const s=pick(r=>r.sectors?-r.incidentLoss:null),l=pick(r=>r.lapLosses.length?r.incidentLoss:null);
    return `<div class="coach-intro"><div class="coach-eye">Bilan du ${dayText(c.day.date)} · ${esc(c.day.track)} · ${esc(c.day.event)}</div><h2>${esc(c.title)}</h2><p>${esc(c.summary)}</p></div>${goalsView(c)}<div class="coach-grid">${reviewView(c)}${s?sectorsView(s[0],label(s[1])):''}${l?lapsView(l[0],label(l[1])):''}${potentialView(c)}${followView(c)}</div><p class="coach-note">Calculé automatiquement à partir des résultats importés, sans effet sur les classements. Les secteurs n’existent que sur les courses récentes.</p>`;
  }
  const loginView=(typed,error)=>`<section class="coach-panel coach-login"><div><div class="coach-eye">Réservé aux pilotes GDSP</div><h3>Connecte-toi pour voir ton coach</h3></div><p>Ton bilan de course, tes objectifs pour la prochaine manche et ton suivi.</p><form><label>Nom de pilote<input name="name" required maxlength="100" autocomplete="nickname" value="${esc(typed?.name)}"></label><label>SteamID64 (17 chiffres)<input name="steamId" required maxlength="120" inputmode="numeric" autocomplete="off" placeholder="7656119…" value="${esc(typed?.steamId)}"></label><button type="submit">Se connecter</button></form>${error?`<p class="coach-error" role="alert">${esc(error)}</p>`:''}<small>Ton nom comme dans les résultats. Ton SteamID64 se trouve dans Steam : clic sur ton pseudo en haut à droite, puis « Détails du compte ».</small></section>`;

  function mount(scope,opts){
    opts=opts||{};
    const box=scope&&scope.querySelector&&scope.querySelector('[data-coach]');
    if(!box)return;
    const id=box.getAttribute('data-coach'),fiche=scope.querySelector('[data-coach-fiche]'),tabs=[...scope.querySelectorAll('[data-coach-tab]')];
    const post=(action,body)=>fetch('/api/round-polls/'+action,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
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
          if(alive())load();
        }catch(err){if(alive())login({name,steamId},err.message||'Connexion impossible.');}
      });
    }
    async function load(){
      box.innerHTML='<p role="status">Le coach analyse tes courses…</p>';
      try{
        const r=await fetch('/api/coach/me',{credentials:'same-origin',cache:'no-store'}),j=await r.json().catch(()=>({}));
        if(!alive())return;
        if(!r.ok)throw new Error(j.error||'HTTP '+r.status);
        if(!j.authenticated)return login();
        const out=`<div class="coach-session"><span>Connecté : <b>${esc(j.pilot.name)}</b></span><button type="button" data-coach-logout>Changer de pilote</button></div>`;
        const mine=j.pilot.id===id;
        box.innerHTML=out+(mine?coachView(j.coach):`<section class="coach-panel"><p>Cette fiche n’est pas la tienne : le coach ne montre que ton propre bilan.</p><button type="button" class="coach-open" data-coach-open>Ouvrir mon coach</button></section>`);
        box.querySelector('[data-coach-logout]').addEventListener('click',async()=>{try{await post('logout',{});}catch(_){/* relu juste après */}if(alive())load();});
        box.querySelector('[data-coach-open]')?.addEventListener('click',()=>{rememberTab(j.pilot.id);opts.openDriver?.(j.pilot.id);});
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
  const api={wrap,mount,coachView,loginView};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.GDSPCoach=api;
})(typeof globalThis==='object'?globalThis:this);
