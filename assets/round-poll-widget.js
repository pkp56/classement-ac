/* Sondage d'une manche au choix des pilotes, sur le site et dans l'appli.
 *
 * Une page affiche un emplacement par manche au choix :
 *   <div data-round-poll="AAAA-MM-JJ" data-options='[{"key":"thruxton/","name":"Thruxton","code":"3A"}]'></div>
 * puis appelle GDSPRoundPoll.mount(racine, slug, { next, onFinalized }).
 * Le vote passe par la connexion Pilote Steam de la Commission (un vote par
 * pilote, modifiable jusqu'à la clôture). Seuls les totaux sont publics.
 */
(function(root){
  'use strict';
  const cache=new Map();// slug -> {at, promise}
  const TTL=20000;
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
      const a=el('a','round-poll-login','Se connecter avec Steam pour voter');
      a.href='/api/commission/pilot/steam'+(ctx.next?'?next='+encodeURIComponent(ctx.next):'');a.rel='nofollow';
      box.append(a);
    }else if(poll.status==='open'){
      box.append(el('small','round-poll-note','Connecté : '+ctx.pilotName+'. Touche une option pour voter, ou ton vote pour le retirer.'));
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
      const ctx={pilot:!!state?.pilot?.authenticated,pilotName:state?.pilot?.name||'',csrf:state?.pilot?.csrfToken||'',next:opts.next||'',error:''};
      ctx.vote=async(option,btn)=>{
        const slot=btn.closest('[data-round-poll]'),day=slot.getAttribute('data-round-poll');
        btn.disabled=true;
        try{
          const r=await fetch('/api/round-polls/'+encodeURIComponent(slug)+'/'+encodeURIComponent(day)+'/vote',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-GDSP-Commission-CSRF':ctx.csrf},body:JSON.stringify({option})});
          const j=await r.json().catch(()=>({}));
          if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
          polls[day]=j.poll;ctx.error='';cache.set(slug,{at:Date.now(),promise:Promise.resolve({...state,polls})});
        }catch(e){ctx.error=e.message||'Vote impossible.';}
        render(slot,polls[day],ctx);
      };
      let finalized=false;
      for(const slot of slots){
        const day=slot.getAttribute('data-round-poll'),poll=polls[day];
        if(poll&&poll.chosenBy==='sondage'&&slot.getAttribute('data-chosen')!==poll.chosen)finalized=true;
        render(slot,poll,ctx);
      }
      if(finalized&&typeof opts.onFinalized==='function')opts.onFinalized();
    }).catch(()=>{slots.forEach(s=>{s.hidden=true;});});
  }
  const api={mount,_cache:cache};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.GDSPRoundPoll=api;
})(typeof globalThis==='object'?globalThis:this);
