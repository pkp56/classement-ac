'use strict';
// Écrans d'administration de l'application mobile (Plus → Serveurs CM et
// Plus → Administration). Chargé par mobile.js seulement quand un de ces écrans
// s'ouvre : un simple visiteur ne télécharge jamais ce code.
(function(global){
  function create(ctx){
    const {esc,show,adminRequest,content}=ctx;
    let candidate=null;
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
    async function adminPage(){
        const update=await updatePanel();
        return `<a class="back" href="#more">← Retour à Plus</a><div class="eyebrow">Administration sécurisée · Interface mobile</div><h1 class="page-title">Administration</h1><section class="panel"><div class="eyebrow">Serveur</div><h2>Mise à jour du PC serveur</h2>${update}</section><section class="panel"><h2>Administration mobile complète</h2><p>Ouvre les mêmes outils que sur PC, dans une mise en page adaptée au téléphone : événements, imports, pilotes, commission, sauvegardes, serveurs CM, télémétrie et réglages généraux.</p><a class="btn" href="/mobile/admin">Ouvrir l’administration mobile complète →</a><a class="more-link" href="#service=servers">Accès rapide · Serveurs CM →</a><p class="muted">La mise à jour du site est dans Administration générale. Une installation met à jour les versions PC et mobile ensemble.</p></section>`;
    }
    // Renvoie true quand le clic concernait un écran d'administration.
    async function click(event){
      const preflightButton=event.target.closest('[data-mobile-cm-preflight]');
      if(preflightButton){mobileCmPreflight(preflightButton);return true;}
      if(event.target.closest('[data-mobile-cm-load]')){loadMobileCmPreset();return true;}
      if(event.target.closest('[data-mobile-add-scripts]')){
        const editor=document.getElementById('mobile-cm-editor'),input=editor?.querySelector('[data-cm-csp], [data-cm-csp-draft]'),status=document.getElementById('mobile-cm-script-status');
        if(!input){if(status)status.textContent='Le brouillon CSP n’est pas disponible. Consulte le préréglage et vérifie que ses options CSP sont accessibles.';return true;}
        const selected=[...content.querySelectorAll('[data-mobile-script]:checked')].map(el=>el.dataset.mobileScript);
        if(!selected.length){if(status)status.textContent='Sélectionne au moins un script.';return true;}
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
        return true;
      }
      if(event.target.closest('[data-server-refresh]')){show();return true;}
      const serverButton=event.target.closest('[data-server-action]');
      if(serverButton){
        const id=serverButton.dataset.serverId,action=serverButton.dataset.serverAction;
        const serverName=id==='local1'?'Serveur CM 1':'Serveur CM 2';
        if(!['local1','local2'].includes(id)||!['start','stop','reconcile'].includes(action))return true;
        const warning=action==='start'?`Démarrer ${serverName} directement avec acServer ? Content Manager doit être fermé ; certains services CM peuvent ne pas être chargés.`:action==='stop'?`Arrêter ${serverName} maintenant ?`:`Vérifier sur le PC que ${serverName} est arrêté puis retirer son blocage de lancement en attente ?`;
        if(!window.confirm(warning))return true;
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
        return true;
      }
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
    function change(event){
      if(event.target.matches?.('#mobile-cm-server')){mobileCmRequest++;const editor=document.getElementById('mobile-cm-editor');if(editor)editor.textContent='';return true;}
      return false;
    }
    async function submit(event){
      const form=event.target;if(!['mobile-login','mobile-server-login','mobile-update-form'].includes(form.id))return false;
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
      return true;
    }
    function afterRender(view){if(view==='servers'&&window.gdspAuth)loadMobileCmPreset();}
    return {serversPage:serverManagerPanel,adminPage,afterRender,click,change,submit};
  }
  global.gdspMobileAdmin={create};
})(typeof window!=='undefined'?window:globalThis);
