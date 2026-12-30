/* Connexion pilote du bandeau, sur le site et dans l'appli.
 *
 * GDSPPilot.mount(emplacement, {
 *   compact,                // appli : l'initiale seule, menu en bas d'écran
 *   admin: () => bool,      // une session admin est-elle ouverte ?
 *   open(action, valeur),   // 'fiche' | 'coach' (id pilote), 'vote' (slug), 'admin'
 *   onAdmin(session), onAdminOut(), onChange()
 * })
 * Une seule connexion (nom de pilote + SteamID64) pour les votes, « Mon coach » et la
 * Commission. « Passer en admin » n'est proposé qu'aux pilotes autorisés par le serveur,
 * qui vérifie de nouveau et demande le mot de passe.
 */
(function(root){
  'use strict';
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  // Un navigateur connecté en admin doit joindre son jeton CSRF à chaque envoi : gdspAuth s'en charge.
  const send=(...a)=>root.gdspAuth?.fetch?root.gdspAuth.fetch(...a):fetch(...a);
  let host=null,opts={},pilot={authenticated:false},menuOpen=false,adminOpen=false;

  async function post(path,body){
    const r=await send(path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(j.error||'Service indisponible (HTTP '+r.status+').');
    return j;
  }
  const item=(action,title,sub,cls)=>`<button type="button" role="menuitem" data-pilot="${action}"${cls?` class="${cls}"`:''}><b>${title}</b>${sub?`<small>${sub}</small>`:''}</button>`;
  function menuHtml(state,admin,compact){
    return `<div class="pilot-menu${compact?' is-sheet':''}" role="menu" aria-label="Mon compte">`
      +item('fiche','Ma fiche pilote','Niveau, courses et progression')
      +item('coach','Mon coach','Manche à venir, bilans et historique')
      +item('commission','Mes dossiers Commission','Réclamations et réponses')
      +item('vote','Voter','Circuits au choix des pilotes')
      +(admin?(compact?item('admin','Administration','Tu es connecté en admin','is-admin'):'')+item('admin-out','Quitter le mode admin','Tu restes connecté comme pilote')
        :state.canAdmin?item('admin-in','Passer en admin','Mot de passe demandé','is-admin'):'')
      +item('logout','Se déconnecter','')+'<p class="pilot-menu-note" role="status" hidden></p></div>';
  }
  function view(state,admin,compact,open){
    if(!state.authenticated)return `<button type="button" class="pilot-login" data-pilot="login">${compact?'Connexion':'Se connecter'}</button>`;
    const name=esc(state.name),initial=esc([...String(state.name||'?').replace(/^[^\p{L}\p{N}]+/u,'')][0]?.toUpperCase()||'?');
    return `<button type="button" class="pilot-me" data-pilot="menu" aria-haspopup="menu" aria-expanded="${!!open}" aria-label="Mon compte : ${name}"><span class="pilot-initial" aria-hidden="true">${initial}</span>${compact?'':`<span class="pilot-name">${name}</span><span aria-hidden="true">▾</span>`}</button>${open?menuHtml(state,admin,compact):''}`;
  }
  const isAdmin=()=>opts.admin?!!opts.admin():adminOpen;
  function paint(){if(host)host.innerHTML=view(pilot,isAdmin(),!!opts.compact,menuOpen);}
  function close(){if(menuOpen){menuOpen=false;paint();}}

  // Relit la session (au chargement, et après une connexion faite depuis un vote ou le coach).
  async function refresh(){
    if(!host)return;
    try{
      const r=await fetch('/api/pilot/session',{credentials:'same-origin',cache:'no-store'});
      const j=r.ok?await r.json():null;
      pilot=j&&j.authenticated?j:{authenticated:false};
    }catch(_){pilot={authenticated:false};}
    if(!opts.admin&&root.gdspAuth?.session)try{adminOpen=!!(await root.gdspAuth.session()).authenticated;}catch(_){adminOpen=false;}
    paint();
  }
  function changed(){root.GDSPRoundPoll?.forget?.();opts.onChange?.();}

  function dialog(kind,after){
    const admin=kind==='admin',d=document.createElement('dialog');
    d.className='pilot-dialog';d.setAttribute('aria-labelledby','pilot-dialog-title');
    d.innerHTML=`<form><h2 id="pilot-dialog-title">${admin?'Passer en admin':'Connexion pilote'}</h2>`
      +(admin?`<p>Pilote connecté : <b>${esc(pilot.name)}</b>.</p><label>Mot de passe admin<input name="password" type="password" autocomplete="current-password" required maxlength="1024"></label>`
        :`<p>Une seule connexion pour voter, ouvrir ta fiche et ton coach, déposer une réclamation et y répondre.</p><label>Nom de pilote<input name="name" autocomplete="nickname" required maxlength="100"></label><label>SteamID64 (17 chiffres)<input name="steamId" inputmode="numeric" autocomplete="off" required maxlength="120" placeholder="7656119…"></label>`)
      +`<p class="pilot-error" role="alert" hidden></p><div class="pilot-actions"><button type="submit" class="pilot-submit">${admin?'Ouvrir l’administration':'Se connecter'}</button><button type="button" class="pilot-cancel">Annuler</button></div>`
      +(admin?'':'<small>Ton nom comme dans les résultats. Ton SteamID64 se trouve dans Steam : clic sur ton pseudo en haut à droite, puis « Détails du compte ».</small>')+'</form>';
    const form=d.querySelector('form'),error=d.querySelector('.pilot-error'),go=d.querySelector('.pilot-submit');
    d.querySelector('.pilot-cancel').addEventListener('click',()=>d.close());
    d.addEventListener('close',()=>d.remove());
    form.addEventListener('submit',async e=>{
      e.preventDefault();go.disabled=true;error.hidden=true;
      try{
        const el=form.elements;let j;
        if(admin)j=await post('/api/admin/login',{password:el.password.value});
        else{
          // Une adresse de profil Steam collée entière convient aussi.
          const typed=el.steamId.value.trim();
          j=await post('/api/pilot/login',{name:el.name.value.trim(),steamId:(typed.match(/7656119\d{10}/)||[typed])[0]});
        }
        d.close();after(j);
      }catch(err){error.textContent=err.message;error.hidden=false;go.disabled=false;}
    });
    document.body.append(d);d.showModal();
  }
  function login(){dialog('pilot',async()=>{await refresh();changed();});}
  function adminLogin(){dialog('admin',j=>{adminOpen=true;opts.onAdmin?.(j);paint();opts.open?.('admin');});}
  function note(text){const p=host.querySelector('.pilot-menu-note');if(p){p.textContent=text;p.hidden=false;}}

  async function act(action){
    if(action==='login')return login();
    if(action==='menu'){menuOpen=!menuOpen;return paint();}
    if(action==='vote'){
      note('Recherche des votes en cours…');
      try{
        const r=await fetch('/api/pilot/polls',{credentials:'same-origin',cache:'no-store'}),j=await r.json().catch(()=>({}));
        if(!r.ok)throw new Error(j.error||'Votes indisponibles pour le moment.');
        const list=j.events||[];
        if(!list.length)return note('Aucun vote ouvert en ce moment.');
        if(list.length>1){
          const p=host.querySelector('.pilot-menu-note');if(!p)return;
          p.innerHTML='Votes ouverts : '+list.map(e=>`<button type="button" data-pilot-vote="${esc(e.slug)}">${esc(e.name)}</button>`).join(' ');p.hidden=false;return;
        }
        return openVote(list[0].slug);
      }catch(e){return note(e.message);}
    }
    if(action==='logout'||action==='admin-out'){
      if(isAdmin()){
        if(opts.mayLeaveAdmin&&!opts.mayLeaveAdmin())return;
        try{await post('/api/admin/logout');}catch(e){return note(e.message);}
        adminOpen=false;opts.onAdminOut?.();
      }
      if(action==='admin-out'){menuOpen=false;return paint();}
      try{await post('/api/pilot/logout');}catch(e){return note(e.message);}
      menuOpen=false;await refresh();return changed();
    }
    close();
    if(action==='commission'){root.location.href='/commission?tab=protest';return;}
    if(action==='admin-in')return adminLogin();
    if(action==='admin')return opts.open?.('admin');
    if(action==='fiche'||action==='coach'){root.GDSPCoach?.openTab?.(action==='coach'?pilot.driverId:'');return opts.open?.(action,pilot.driverId);}
  }
  function openVote(slug){close();root.GDSPRoundPoll?.reveal?.(slug);opts.open?.('vote',slug);}

  function mount(target,options){
    if(!target)return;
    host=target;opts=options||{};paint();
    host.addEventListener('click',e=>{
      const vote=e.target.closest('[data-pilot-vote]');if(vote)return openVote(vote.getAttribute('data-pilot-vote'));
      const b=e.target.closest('[data-pilot]');if(b)act(b.getAttribute('data-pilot'));
    });
    document.addEventListener('click',e=>{if(menuOpen&&!e.composedPath().includes(host))close();});
    document.addEventListener('keydown',e=>{if(e.key==='Escape'&&menuOpen){close();host.querySelector('[data-pilot="menu"]')?.focus();}});
    return refresh();
  }
  const api={mount,refresh,paint,login,view};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.GDSPPilot=api;
})(typeof globalThis==='object'?globalThis:this);
