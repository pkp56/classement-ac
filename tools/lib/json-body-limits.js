'use strict';
const express=require('express');

// Les opérations qui enregistrent un événement complet incluent sa galerie.
// Garder le plafond général pour les autres API, notamment les flux spécialisés.
function mountJsonBodyLimits(app){
  const eventJson=express.json({limit:'20mb'});
  const generalJson=express.json({limit:'10mb'});
  app.use((req,res,next)=>{
    const method=req.method.toUpperCase(), path=req.path;
    const eventWrite=(method==='POST'&&(/^\/api\/events\/?$/i.test(path)||/^\/api\/events\/[^/]+\/data\/?$/i.test(path)||/^\/api\/save-championship\/?$/i.test(path)))
      ||(method==='PUT'&&/^\/api\/events\/[^/]+\/?$/i.test(path));
    return (eventWrite?eventJson:generalJson)(req,res,next);
  });
}
module.exports={mountJsonBodyLimits};
