(()=>{
 const $=id=>document.getElementById(id), files=$('files');
 const niceSize=n=>n<1048576?`${Math.ceil(n/1024)} Ko`:`${(n/1048576).toFixed(1)} Mo`;
 async function load(){
  try{
   const r=await fetch('/api/replays',{cache:'no-store'}),d=await r.json();
   if(!r.ok)throw Error(d.error||'Erreur de chargement');
   files.replaceChildren(); $('empty').hidden=d.files.length>0;
   for(const f of d.files){const li=document.createElement('li'),a=document.createElement('a');a.href=f.url;a.textContent=f.name;a.download=f.name;li.append(a,document.createTextNode(` — ${niceSize(f.size)} — ${new Date(f.modified).toLocaleString('fr-FR')}`));files.append(li)}
   $('status').textContent=d.warning||`Téléversement de nouveaux replays ${d.enabled?'activé':'désactivé'} ; les replays déjà présents restent disponibles au téléchargement.`;
  }catch(e){$('status').textContent=e.message}
 }
 async function initAdmin(){
  try{const r=await window.gdspAuth.fetch('/api/admin/replays/settings',{cache:'no-store'});if(!r.ok)return;const s=await r.json();$('admin').hidden=false;$('directory').textContent='Dossier : '+s.directory;setButton(s.enabled);await loadEvents()}catch(_){ }
 }
 async function loadEvents(){const select=$('eventSelect');try{const r=await fetch('/api/events',{cache:'no-store'}),d=await r.json();if(!r.ok||!Array.isArray(d.events))throw Error();select.replaceChildren(new Option('Choisir un événement',''));for(const ev of d.events){if(!ev||!ev.slug||!ev.name)continue;select.add(new Option(ev.name,ev.slug))}if(select.options.length===1)select.options[0].text='Aucun événement disponible'}catch(_){select.replaceChildren(new Option('Impossible de charger les événements',''))}}
 function setButton(enabled){$('switchState').textContent='Envoi de nouveaux replays : '+(enabled?'activé':'désactivé');$('toggle').textContent=enabled?'Désactiver les nouveaux envois':'Autoriser les nouveaux envois';$('toggle').dataset.enabled=String(enabled)}
 $('toggle').addEventListener('click',async()=>{const b=$('toggle');b.disabled=true;try{const enabled=b.dataset.enabled!=='true';const r=await window.gdspAuth.fetch('/api/admin/replays/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled})});const d=await r.json();if(!r.ok)throw Error(d.error||'Enregistrement impossible');setButton(d.enabled);$('directory').textContent='Dossier : '+d.directory;await load()}catch(e){$('status').textContent=e.message}finally{b.disabled=false}});
 $('uploadForm').addEventListener('submit',async e=>{e.preventDefault();const input=$('replayFile'),button=$('uploadButton'),file=input.files[0],slug=$('eventSelect').value,round=Number($('roundNumber').value),course=Number($('courseNumber').value);if(!file)return;if(!/\.acreplay$/i.test(file.name)){ $('status').textContent='Choisis un fichier .acreplay.';return;}if(!slug||!Number.isInteger(round)||round<1||!Number.isInteger(course)||course<1){$('status').textContent='Choisis l’événement, la manche et la course.';return;}const target=`${slug}-m${round}-course-${course}.acreplay`,data=new FormData();data.append('eventSlug',slug);data.append('round',String(round));data.append('course',String(course));data.append('replay',file,target);button.disabled=true;$('status').textContent='Envoi du replay en cours…';try{const r=await window.gdspAuth.fetch('/api/admin/replays/upload',{method:'POST',body:data});const d=await r.json();if(!r.ok)throw Error(d.error||'Envoi impossible');$('status').textContent=`Replay envoyé : ${d.name} (${niceSize(d.size)}).`;input.value='';await load()}catch(err){$('status').textContent=err.message}finally{button.disabled=false}});
 load();initAdmin();setInterval(load,30000);
})();
