/* Sondage d'une manche au choix des pilotes, sur le site et dans l'appli.
 *
 * Une page affiche un emplacement par manche au choix :
 *   <div data-round-poll="AAAA-MM-JJ" data-options='[{"key":"thruxton/","name":"Thruxton","code":"3A"}]'></div>
 * puis appelle GDSPRoundPoll.mount(racine, slug, { next, onFinalized }).
 * On se connecte avec son nom de pilote et son SteamID64, ou avec Steam (un vote par
 * pilote, modifiable jusqu'à la clôture). Seuls les totaux sont publics.
 */
(function(root){
  'use strict';
  const cache=new Map();// slug -> {at, promise}
  const TTL=20000;
  // Un navigateur connecté en admin doit joindre son jeton CSRF à chaque envoi : gdspAuth s'en charge.
  const send=(...a)=>root.gdspAuth?.fetch?root.gdspAuth.fetch(...a):fetch(...a);
  // Retour de la connexion Steam : raison d'un échec (?pilot=…) et sondage à remontrer.
  const LOGIN_ERRORS={
    cancel:'Connexion Steam annulée.',
    unknown:'Steam t’a bien reconnu, mais ce compte n’a encore pris le départ d’aucune course GDSP importée : il ne peut pas voter.',
    expired:'La connexion a expiré : réessaie.',
    invalid:'Steam n’a pas confirmé la connexion : réessaie.',
    rate:'Trop de tentatives de connexion. Réessaie dans quelques minutes.',
    https:'Utilise HTTPS pour te connecter.',
    'steam-unavailable':'Steam ne répond pas pour le moment. Réessaie dans quelques instants.'
  };
  const RETURN_KEY='gdsp_poll_return';
  let loginError='',returnTo=null;
  function readReturn(){
    try{
      const url=new URL(root.location.href),code=url.searchParams.get('pilot');
      if(code&&code!=='ok'){
        loginError=LOGIN_ERRORS[code]||'Connexion Pilote impossible. Réessaie.';
        url.searchParams.delete('pilot');
        root.history.replaceState(root.history.state,'',url.pathname+url.search+url.hash);
      }
      const saved=JSON.parse(root.sessionStorage.getItem(RETURN_KEY)||'null');
      root.sessionStorage.removeItem(RETURN_KEY);
      if(saved&&saved.slug&&Date.now()-saved.at<600000){
        returnTo={slug:saved.slug,day:saved.day,until:Date.now()+8000};
        // Le visiteur reprend la main : on ne déplace plus la page.
        for(const type of ['wheel','touchstart','keydown','mousedown'])root.addEventListener(type,()=>{returnTo=null;},{once:true,passive:true});
      }
    }catch(_){/* stockage ou adresse indisponible : pas de repositionnement */}
  }
  function showReturn(slot,slug,day){
    if(!returnTo||returnTo.slug!==slug||returnTo.day!==day||Date.now()>returnTo.until)return;
    setTimeout(()=>{if(returnTo&&slot.isConnected!==false)slot.scrollIntoView?.({block:'center'});},60);
  }
  function load(slug,force){
    const hit=cache.get(slug);
    if(!force&&hit&&Date.now()-hit.at<TTL)return hit.promise;
    const promise=fetch('/api/round-polls/'+encodeURIComponent(slug),{credentials:'same-origin',cache:'no-store'})
      .then(r=>r.ok?r.json():Promise.reject(new Error('HTTP '+r.status)));
    cache.set(slug,{at:Date.now(),promise});
    promise.catch(()=>cache.delete(slug));
    return promise;
  }
  function el(tag,cls,textValue){const n=document.createElement(tag);if(cls)n.className=cls;if(textValue!=null)n.textContent=textValue;return n;}
  function when(iso){
    const d=new Date(iso);
    return Number.isFinite(d.getTime())?d.toLocaleString('fr-FR',{weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'}):'';
  }
  function options(slot){
    try{const list=JSON.parse(slot.getAttribute('data-options')||'[]');return Array.isArray(list)?list.filter(o=>o&&typeof o.key==='string'):[];}catch(_){return [];}
  }
  function render(slot,poll,ctx){
    slot.textContent='';
    if(!poll){slot.hidden=true;return;}
    slot.hidden=false;
    const box=el('div','round-poll is-'+poll.status);
    const head=el('div','round-poll-head');
    head.append(el('b','',poll.status==='open'?'Sondage des pilotes':'Sondage clos'));
    head.append(el('small','',poll.status==='open'
      ?'Jusqu’au '+when(poll.closesAt)+' · '+poll.total+' vote'+(poll.total>1?'s':'')
      :poll.total+' vote'+(poll.total>1?'s':'')));
    box.append(head);
    // Options hors parcours ou non retenues : masquées, sauf si elles ont déjà des voix.
    const opts=options(slot).filter(o=>poll.counts[o.key]!=null&&(poll.votable.includes(o.key)||poll.chosen===o.key||poll.counts[o.key]>0));
    const max=Math.max(1,...opts.map(o=>poll.counts[o.key]||0));
    for(const o of opts){
      const n=poll.counts[o.key]||0,mine=poll.mine===o.key,canVote=poll.status==='open'&&ctx.pilot&&poll.votable.includes(o.key);
      const row=el(canVote?'button':'div','round-poll-opt'+(mine?' is-mine':'')+(poll.chosen===o.key?' is-chosen':''));
      if(canVote){row.type='button';row.setAttribute('aria-pressed',String(mine));row.addEventListener('click',()=>ctx.vote(mine?'':o.key,row));}
      const label=el('span','round-poll-label');
      if(o.code)label.append(el('b','',o.code+' '));
      label.append(document.createTextNode(o.name||o.key));
      if(mine)label.append(el('em','',' · ton vote'));
      const bar=el('span','round-poll-bar');const fill=el('i');fill.style.width=Math.round(n/max*100)+'%';bar.append(fill);
      row.append(label,bar,el('span','round-poll-count',String(n)));
      box.append(row);
    }
    if(poll.status==='open'&&!ctx.pilot){
      const form=el('form','round-poll-form');
      const field=(label,name,attrs)=>{const l=el('label','',label),i=el('input');Object.assign(i,{name,required:true,type:'text',...attrs});l.append(i);form.append(l);return i;};
      const name=field('Nom de pilote','name',{maxLength:100,autocomplete:'nickname',value:ctx.typed?.name||''});
      const steam=field('SteamID64 (17 chiffres)','steamId',{maxLength:120,inputMode:'numeric',autocomplete:'off',placeholder:'7656119…',value:ctx.typed?.steamId||''});
      const go=el('button','round-poll-login','Se connecter pour voter');go.type='submit';form.append(go);
      form.addEventListener('submit',e=>{e.preventDefault();go.disabled=true;ctx.login(slot,name.value.trim(),steam.value.trim());});
      box.append(form,el('small','round-poll-note','Ton nom comme dans les résultats. Ton SteamID64 se trouve dans Steam : clic sur ton pseudo en haut à droite, puis « Détails du compte ».'));
      const a=el('a','round-poll-steam','Ou se connecter avec Steam');
      a.href='/api/commission/pilot/steam'+(ctx.next?'?next='+encodeURIComponent(ctx.next):'');a.rel='nofollow';
      a.addEventListener('click',()=>{try{root.sessionStorage.setItem(RETURN_KEY,JSON.stringify({slug:ctx.slug,day:slot.getAttribute('data-round-poll'),at:Date.now()}));}catch(_){}});
      box.append(a);
    }else if(poll.status==='open'){
      box.append(el('small','round-poll-note','Connecté : '+ctx.pilotName+'. Touche une option pour voter, ou ton vote pour le retirer.'));
      if(ctx.via==='steamid'){const out=el('button','round-poll-steam','Changer de pilote');out.type='button';out.addEventListener('click',()=>ctx.logout());box.append(out);}
    }else if(!poll.chosen){
      box.append(el('small','round-poll-note','Égalité ou aucun vote : l’organisation choisira le circuit.'));
    }else{
      box.append(el('small','round-poll-note',poll.chosenBy==='sondage'?'Circuit retenu par le sondage.':'Circuit retenu par l’organisation.'));
    }
    if(ctx.error)box.append(el('small','round-poll-error',ctx.error));
    slot.append(box);
  }
  function mount(scope,slug,opts){
    opts=opts||{};
    if(!scope||!slug||typeof fetch!=='function')return;
    const slots=[...scope.querySelectorAll('[data-round-poll]')];
    if(!slots.length)return;
    load(slug,false).then(state=>{
      const polls=state&&state.polls||{};
      const ctx={slug,pilot:!!state?.pilot?.authenticated,pilotName:state?.pilot?.name||'',csrf:state?.pilot?.csrfToken||'',via:state?.pilot?.via||'',next:opts.next||'',error:state?.pilot?.authenticated?'':loginError};
      ctx.vote=async(option,btn)=>{
        const slot=btn.closest('[data-round-poll]'),day=slot.getAttribute('data-round-poll');
        btn.disabled=true;
        try{
          const r=await send('/api/round-polls/'+encodeURIComponent(slug)+'/'+encodeURIComponent(day)+'/vote',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-GDSP-Commission-CSRF':ctx.csrf},body:JSON.stringify({option})});
          const j=await r.json().catch(()=>({}));
          if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
          polls[day]=j.poll;ctx.error='';cache.set(slug,{at:Date.now(),promise:Promise.resolve({...state,polls})});
        }catch(e){ctx.error=e.message||'Vote impossible.';}
        render(slot,polls[day],ctx);
      };
      const post=(action,body)=>send('/api/round-polls/'+action,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const reload=()=>{loginError='';cache.delete(slug);mount(scope,slug,opts);};
      ctx.login=async(slot,name,typedId)=>{
        ctx.typed={name,steamId:typedId};
        try{
          // Une adresse de profil Steam collée entière convient aussi.
          const r=await post('login',{name,steamId:(typedId.match(/7656119\d{10}/)||[typedId])[0]});
          const j=await r.json().catch(()=>({}));
          if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
          reload();return;
        }catch(e){ctx.error=e.message||'Connexion impossible.';}
        render(slot,polls[slot.getAttribute('data-round-poll')],ctx);
      };
      ctx.logout=async()=>{try{await post('logout',{});}catch(_){/* relu juste après */}reload();};
      let finalized=false;
      for(const slot of slots){
        const day=slot.getAttribute('data-round-poll'),poll=polls[day];
        if(poll&&poll.chosenBy==='sondage'&&slot.getAttribute('data-chosen')!==poll.chosen)finalized=true;
        render(slot,poll,ctx);
        if(poll)showReturn(slot,slug,day);
      }
      if(finalized&&typeof opts.onFinalized==='function')opts.onFinalized();
    }).catch(()=>{slots.forEach(s=>{s.hidden=true;});});
  }
  if(root.location&&root.sessionStorage)readReturn();
  const api={mount,_cache:cache};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.GDSPRoundPoll=api;
})(typeof globalThis==='object'?globalThis:this);
