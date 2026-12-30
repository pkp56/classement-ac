'use strict';
// Écran d'administration de l'application mobile (Menu → Administration).
// Chargé par mobile.js à son ouverture : un simple visiteur ne télécharge
// jamais ce code.
(function(global){
  function create(ctx){
    const {esc,show,adminRequest}=ctx;
    let candidate=null;
    async function updatePanel(){
      if(!window.gdspAuth)return '<p class="muted">Connexion indisponible. Recharge la page avec une connexion réseau.</p>';
      let session;try{session=await window.gdspAuth.session();}catch(_){return '<p class="muted">Connexion administrateur indisponible.</p>';}
      if(!session.authenticated)return `<p>Réservé à Kant1 et pikoupok : connecte-toi d’abord comme pilote (bouton « Connexion » en haut), puis avec ton compte administrateur.</p><form id="mobile-login"><label>Identifiant <input name="username" autocomplete="username" required maxlength="200"></label><label>Mot de passe <input name="password" type="password" autocomplete="current-password" required maxlength="1024"></label><button class="btn" type="submit">Se connecter</button></form><p id="update-output" class="muted" role="status"></p>`;
      let state;try{state=await adminRequest('/api/admin/mobile-update');}catch(e){return `<p class="muted">${esc(e.message)}</p>`;}
      if(!state.enabled)return '<p>La mise à jour depuis le mobile est désactivée sur ce PC. Elle nécessite une installation et une activation locales préalables.</p>';
      const current=state.state?`<p class="muted">État : ${esc(({queued:'en attente',running:'en cours',completed:'terminée',failed:'interrompue'})[state.state]||'indisponible')}${state.message?' · '+esc(state.message):''}</p>`:'';
      return `<p>Seule une version publiée sur la branche principale GDSP peut être installée. Le PC vérifie le dépôt et crée une sauvegarde avant de redémarrer.</p>${current}<button class="btn secondary" type="button" data-update-check ${state.pending?'disabled':''}>Vérifier les mises à jour</button>${state.pending?'<p class="muted">Une demande est déjà en attente. Recharge cette page pour suivre son état.</p>':''}<div id="update-output" role="status"></div>`;
    }
    async function adminPage(){
        const update=await updatePanel();
        const icon=d=>`<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
        const tile=(href,label,hint,d)=>`<a class="admin-tile" href="${href}">${icon(d)}<b>${label}</b><small>${hint}</small></a>`;
        const tiles=[
          tile('/mobile/admin','Bureau','Événement sélectionné, imports, commission','<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 14h8"/>'),
          tile('/mobile/admin?tool=general','Paddock','Événements, pilotes, sauvegardes, réglages','<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>'),
          tile('#service=telemetry','Télémétrie','Tours mesurés, synthèse','<path d="M12 14l4-4"/><path d="M3.5 18a9 9 0 1 1 17 0z"/>'),
          tile('/race-control/app.html','Race Control','Serveurs, événements, mods, course 2','<path d="M4 21V4h14l-2.5 4.5L18 13H4"/>'),
          tile('/commission','Commission','Réclamations et décisions','<path d="M12 4v16M5 20h14M6 8h12M6 8l-3 6a3 3 0 0 0 6 0zM18 8l-3 6a3 3 0 0 0 6 0z"/>')
        ].join('');
        return `<a class="back" href="#more">← Menu</a><div class="eyebrow">Administration sécurisée · Interface mobile</div><h1 class="page-title">Administration</h1><section class="panel update-card"><div class="eyebrow">Serveur</div><h2>Mise à jour du PC serveur</h2>${update}<p class="muted">Une installation met à jour les versions PC et mobile ensemble.</p></section><section class="panel"><h2>Administration mobile complète</h2><p class="muted">Les mêmes outils que sur PC, en mise en page téléphone.</p><div class="admin-tiles">${tiles}</div></section>`;
    }
    // Renvoie true quand le clic concernait un écran d'administration.
    async function click(event){
      const button=event.target.closest('[data-update-check]');
      if(button){
        const output=document.getElementById('update-output');button.disabled=true;candidate=null;output.textContent='Vérification en cours…';
        try{
          const result=await adminRequest('/api/admin/mobile-update/check',{});
          if(!/^[a-f0-9]{40}$/.test(result.target))throw new Error('Version reçue invalide.');
          if(!result.available){output.textContent='Le PC est déjà à jour.';return true;}
          candidate=result.target;
          output.innerHTML=`<p>Version disponible : <b>${esc(candidate.slice(0,12))}</b>. Le site sera interrompu pendant la sauvegarde et le redémarrage.</p><form id="mobile-update-form"><label>Clé de mise à jour <input name="key" type="password" autocomplete="off" required minlength="43" maxlength="43"></label><button class="btn" type="submit">Installer cette version</button></form><p class="muted">Ne lance pas de mise à jour pendant une course ou pendant qu’un autre administrateur modifie le site.</p>`;
        }catch(e){output.textContent=e.message;}
        finally{button.disabled=false;}
      }
      return false;
    }
    async function submit(event){
      const form=event.target;if(!['mobile-login','mobile-update-form'].includes(form.id))return false;
      event.preventDefault();const output=document.getElementById('update-output');
      if(form.id==='mobile-login'){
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
      return true;
    }
    return {adminPage,click,submit};
  }
  global.gdspMobileAdmin={create};
})(typeof window!=='undefined'?window:globalThis);
