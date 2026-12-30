/* Meilleurs temps des essais de la prochaine manche, sur le site et dans l'appli.
 *
 * La page pose un emplacement caché :
 *   <div data-practice-times="slug" hidden></div>
 * puis appelle GDSPPracticeTimes.mount(racine). Il reste caché sans temps ; dès
 * qu'il y en a, le texte voisin marqué data-practice-empty disparaît.
 */
(function(root){
  'use strict';
  const TOP=10,TTL=60000,cache=new Map();
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const lap=ms=>{const t=Math.round(ms);return Math.floor(t/60000)+':'+((t%60000)/1000).toFixed(3).padStart(6,'0');};
  const gap=ms=>'+'+(ms/1000).toFixed(3).replace('.',',');
  const day=d=>new Date(d+'T12:00:00Z').toLocaleDateString('fr-FR',{day:'numeric',month:'long',timeZone:'UTC'}).replace(/^1 /,'1er ');
  function view(data){
    if(!data?.tracks?.length)return '';
    return data.tracks.map(t=>{
      const first=t.drivers[0].best,row=(d,i)=>`<li><b>${i+1}</b><span>${esc(d.name)}</span><strong>${lap(d.best)}</strong><small>${i?gap(d.best-first):''}</small></li>`;
      const rest=t.drivers.slice(TOP);
      return `<section class="practice-times"><h3>Meilleurs temps des ${t.kind==='qualify'?'qualifs':'essais'}</h3><p>${esc(t.name)} · course le ${day(data.day)} · ${t.drivers.length} pilote${t.drivers.length>1?'s':''}</p><ol>${t.drivers.slice(0,TOP).map(row).join('')}</ol>${rest.length?`<details><summary>Voir les ${rest.length} autres</summary><ol>${rest.map((d,i)=>row(d,i+TOP)).join('')}</ol></details>`:''}</section>`;
    }).join('');
  }
  function load(slug){
    const hit=cache.get(slug);
    if(hit&&Date.now()-hit.at<TTL)return hit.promise;
    const promise=fetch('/api/practice-times/'+encodeURIComponent(slug),{cache:'no-store'}).then(r=>r.ok?r.json():Promise.reject(new Error('HTTP '+r.status)));
    cache.set(slug,{at:Date.now(),promise});
    // Premier relevé encore en cours : on redemandera.
    promise.then(d=>{if(d.status==='loading')cache.delete(slug);},()=>cache.delete(slug));
    return promise;
  }
  async function fill(slot){
    const slug=slot.getAttribute('data-practice-times');
    for(let tries=0;tries<20&&slot.isConnected!==false;tries++){
      let data;
      try{data=await load(slug);}catch(_){return;/* les essais restent cachés, la page est complète sans eux */}
      if(slot.isConnected===false)return;
      if(data.status!=='loading'){
        const html=view(data);
        if(!html)return;
        slot.innerHTML=html;slot.hidden=false;
        const empty=slot.parentElement?.querySelector('[data-practice-empty]');if(empty)empty.hidden=true;
        return;
      }
      await new Promise(done=>setTimeout(done,5000));
    }
  }
  function mount(scope){for(const slot of scope?.querySelectorAll?.('[data-practice-times]')||[])fill(slot);}
  const api={mount,view};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.GDSPPracticeTimes=api;
})(typeof globalThis==='object'?globalThis:this);
