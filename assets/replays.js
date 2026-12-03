(()=>{
 const $=id=>document.getElementById(id), files=$('files');
 const niceSize=n=>n<1048576?`${Math.ceil(n/1024)} Ko`:`${(n/1048576).toFixed(1)} Mo`;
 async function load(){
  try{
   const r=await fetch('/api/replays',{cache:'no-store'}),d=await r.json();
   if(!r.ok)throw Error(d.error||'Erreur de chargement');
   files.replaceChildren(); $('empty').hidden=d.files.length>0;
   for(const f of d.files){const li=document.createElement('li'),a=document.createElement('a');a.href=f.url;a.textContent=f.name;a.download=f.name;li.append(a,document.createTextNode(` — ${niceSize(f.size)} — ${new Date(f.modified).toLocaleString('fr-FR')}`));files.append(li)}
   $('status').textContent=d.enabled?(d.warning||'Récupération activée.'): 'Récupération désactivée.';
  }catch(e){$('status').textContent=e.message}
 }
 async function initAdmin(){
  try{const r=await window.gdspAuth.fetch('/api/admin/replays/settings',{cache:'no-store'});if(!r.ok)return;const s=await r.json();$('admin').hidden=false;$('directory').textContent='Dossier : '+s.directory;setButton(s.enabled)}catch(_){ }
 }
 function setButton(enabled){$('switchState').textContent='État : '+(enabled?'activé':'désactivé');$('toggle').textContent=enabled?'Désactiver la récupération':'Activer la récupération';$('toggle').dataset.enabled=String(enabled)}
 $('toggle').addEventListener('click',async()=>{const b=$('toggle');b.disabled=true;try{const enabled=b.dataset.enabled!=='true';const r=await window.gdspAuth.fetch('/api/admin/replays/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled})});const d=await r.json();if(!r.ok)throw Error(d.error||'Enregistrement impossible');setButton(d.enabled);$('directory').textContent='Dossier : '+d.directory;await load()}catch(e){$('status').textContent=e.message}finally{b.disabled=false}});
 $('uploadForm').addEventListener('submit',async e=>{e.preventDefault();const input=$('replayFile'),button=$('uploadButton'),file=input.files[0];if(!file)return;if(!/\\.acreplay$/i.test(file.name)){ $('status').textContent='Choisis un fichier .acreplay.';return;}const data=new FormData();data.append('replay',file,file.name);button.disabled=true;$('status').textContent='Envoi du replay en cours…';try{const r=await window.gdspAuth.fetch('/api/admin/replays/upload',{method:'POST',body:data});const d=await r.json();if(!r.ok)throw Error(d.error||'Envoi impossible');$('status').textContent=`Replay envoyé : ${d.name} (${niceSize(d.size)}).`;input.value='';await load()}catch(err){$('status').textContent=err.message}finally{button.disabled=false}});
 load();initAdmin();setInterval(load,30000);
})();
