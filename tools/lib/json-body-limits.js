'use strict';
const express=require('express');

// Les opérations qui enregistrent un événement complet incluent sa galerie.
// Garder le plafond général pour les autres API, notamment les flux spécialisés.
// Ces plafonds élevés ne valent que pour un appel de confiance (session admin
// valide, jeton push) : un inconnu ne peut pas faire lire 10 à 20 Mio de JSON
// avant d'être refusé. Les formulaires publics tiennent dans PUBLIC_LIMIT.
const PUBLIC_LIMIT='256kb';
function mountJsonBodyLimits(app,{trusted=()=>true}={}){
  const eventJson=express.json({limit:'20mb'});
  const generalJson=express.json({limit:'10mb'});
  const publicJson=express.json({limit:PUBLIC_LIMIT});
  app.use((req,res,next)=>{
    const method=req.method.toUpperCase(), path=req.path;
    let ok=false;
    try{ok=!!trusted(req)}catch(_){ok=false}
    if(!ok)return publicJson(req,res,next);
    const eventWrite=(method==='POST'&&(/^\/api\/events\/?$/i.test(path)||/^\/api\/events\/[^/]+\/data\/?$/i.test(path)||/^\/api\/save-championship\/?$/i.test(path)))
      ||(method==='PUT'&&/^\/api\/events\/[^/]+\/?$/i.test(path));
    return (eventWrite?eventJson:generalJson)(req,res,next);
  });
}
module.exports={mountJsonBodyLimits,PUBLIC_LIMIT};
