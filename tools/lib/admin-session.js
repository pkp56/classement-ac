'use strict';
const crypto=require('crypto');
const auth=require('../events/api');
const COOKIE='__Host-gdsp_admin';
const DEV_COOKIE='gdsp_dev_admin';
const SAFE=new Set(['GET','HEAD','OPTIONS']);
function localHttp(req){
  return !req.secure && ['localhost','127.0.0.1','[::1]'].includes(req.hostname) && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.ip);
}
function cookieName(req){return localHttp(req)?DEV_COOKIE:COOKIE;}
function readCookie(req){
  if(!req.secure&&!localHttp(req))return '';
  const name=cookieName(req);
  const values=String(req.headers.cookie||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(name+'='));
  if(values.length!==1)return '';
  try{return decodeURIComponent(values[0].slice(name.length+1))}catch(e){return ''}
}
function csrf(token){return crypto.createHmac('sha256',token).update('gdsp-csrf-v1').digest('hex');}
function equal(a,b){const x=Buffer.from(String(a||'')),y=Buffer.from(String(b||''));return x.length===y.length&&crypto.timingSafeEqual(x,y);}
function sameOrigin(req){
  if(req.headers['sec-fetch-site']==='cross-site')return false;
  if(!req.headers.origin)return true; // fetch same-origin et clients non navigateur
  try{return new URL(req.headers.origin).origin===req.protocol+'://'+req.get('host')}catch(e){return false}
}
function setSession(req,res,token){
  res.cookie(cookieName(req),token,{httpOnly:true,secure:!localHttp(req),sameSite:'strict',path:'/',maxAge:auth.TOKEN_TTL_SECONDS*1000});
}
function clearSession(req,res){res.clearCookie(cookieName(req),{httpOnly:true,secure:!localHttp(req),sameSite:'strict',path:'/'});}
// allowLogin(req) : qui peut tenter une connexion admin (pilote autorisé et connecté).
// Sur le PC du serveur lui-même (http://localhost), le mot de passe suffit : accès de secours.
function mountAdminSession(app,{source=()=> 'local',now=()=>Date.now(),allowLogin=()=>true}={}){
  // Limite fixe par IP, avant bcrypt, mémoire bornée. Réinitialisée au redémarrage.
  const attempts=new Map(),WINDOW=15*60*1000,MAX=10,AUDIT_MAX=200,audit=[];
  function recordAudit(event,req,detail={}){
    audit.push({at:new Date(now()).toISOString(),event,ip:String(req.ip||'unknown'),...detail});
    if(audit.length>AUDIT_MAX)audit.splice(0,audit.length-AUDIT_MAX);
  }
  function setRateHeaders(res,entry,time){
    const reset=Math.max(1,Math.ceil((entry.until-time)/1000));
    const remaining=Math.max(0,MAX-entry.count);
    res.set({'RateLimit-Limit':String(MAX),'RateLimit-Remaining':String(remaining),'RateLimit-Reset':String(reset)});
    return reset;
  }
  app.use('/api',(req,res,next)=>{
    const token=readCookie(req);
    if(token&&auth.verifyAdminToken('Bearer '+token).ok){
      // Une session navigateur prend priorité : pas de contournement CSRF par Bearer ajouté.
      req.headers.authorization='Bearer '+token;
      req.adminCookie=true;
      if(!SAFE.has(req.method)&&(!sameOrigin(req)||!equal(req.headers['x-gdsp-csrf'],csrf(token))))return res.status(403).json({error:'Protection CSRF : recharge la page puis réessaie.',code:'csrf-rejected'});
    }
    next();
  });
  app.post('/api/admin/login',async(req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(!sameOrigin(req))return res.status(403).json({error:'Origine de connexion refusée.',code:'csrf-rejected'});
    const browser=req.headers['x-gdsp-session']==='cookie';
    if(browser&&!req.secure&&!localHttp(req))return res.status(400).json({error:'Utilise HTTPS pour te connecter.',code:'https-required'});
    const time=now();
    for(const [ip,entry] of attempts)if(entry.until<=time)attempts.delete(ip);
    const key=req.ip;
    let entry=attempts.get(key);
    if(!entry){
      if(attempts.size>=10000){
        recordAudit('rate-cap-reached',req);
        return res.set('Retry-After','60').status(429).json({error:'Trop de connexions. Réessaie plus tard.',code:'login-rate-limited',retryAfterSec:60});
      }
      entry={count:0,until:time+WINDOW};attempts.set(key,entry);
    }
    if(entry.count>=MAX){
      const retryAfterSec=setRateHeaders(res,entry,time);
      recordAudit('rate-limited',req,{retryAfterSec});
      return res.set('Retry-After',String(retryAfterSec)).status(429).json({error:'Trop de tentatives. Réessaie dans quelques minutes.',code:'login-rate-limited',retryAfterSec});
    }
    entry.count++;
    setRateHeaders(res,entry,time);
    if(!localHttp(req)&&!allowLogin(req)){
      recordAudit('login-failed',req,{reason:'pilot-required'});
      return res.status(403).json({error:'Administration réservée à Kant1 et pikoupok : connecte-toi d’abord avec ton nom de pilote et ton SteamID (bouton « Se connecter »).',code:'pilot-required'});
    }
    // Compatibilité des clients API Bearer ; ils subissent aussi la limite et le contrôle Origin.
    if(!browser)return next();
    if(source()!=='local')return res.status(503).json({error:'La connexion navigateur sécurisée nécessite EVENTS_SOURCE=local.',code:'local-auth-required'});
    try{
      const username=String(req.body?.username||''),password=String(req.body?.password||'');
      if(username.length>200||password.length>1024){
        recordAudit('login-failed',req,{reason:'invalid-length'});
        return res.status(401).json({error:'Identifiants refusés.'});
      }
      // Le menu pilote n'envoie que le mot de passe : on cherche le compte admin correspondant.
      const names=username||!auth.adminUsers().length?[username]:auth.adminUsers().map(u=>u.username);
      let check;
      for(const name of names){check=await auth.checkCredentials(name,password);if(check.ok)break;}
      if(!check.ok){
        recordAudit('login-failed',req,{user:username.slice(0,48)});
        return res.status(401).json({error:check.error});
      }
      const token=auth.signAdminToken(check.user);
      setSession(req,res,token);
      recordAudit('login-success',req,{user:check.user});
      res.json({authenticated:true,user:check.user,csrfToken:csrf(token),expiresIn:auth.TOKEN_TTL_SECONDS});
    }catch(e){res.status(503).json({error:'Connexion temporairement indisponible.',code:'auth-unavailable'});}
  });
  app.get('/api/admin/session',(req,res)=>{
    res.set('Cache-Control','no-store');
    const token=readCookie(req),check=auth.verifyAdminToken(token?'Bearer '+token:'');
    if(!check.ok)return res.status(401).json({authenticated:false});
    res.json({authenticated:true,user:check.user,csrfToken:csrf(token)});
  });
  app.get('/api/admin/security-status',(req,res)=>{
    res.set('Cache-Control','no-store');
    const check=auth.verifyAdminToken(req.headers.authorization||'');
    if(!check.ok)return res.status(401).json({error:'Connexion administrateur requise.'});
    const time=now();
    let blockedIps=0;
    for(const [ip,entry] of attempts){if(entry.until<=time)attempts.delete(ip);else if(entry.count>=MAX)blockedIps++;}
    res.json({windowSeconds:WINDOW/1000,maxAttempts:MAX,trackedIps:attempts.size,blockedIps,recentEvents:audit.slice(-25).reverse()});
  });
  app.post('/api/admin/logout',(req,res)=>{
    res.set('Cache-Control','no-store');
    clearSession(req,res);res.json({ok:true});
  });
}
// Vrai si la requête porte une session admin valide (cookie navigateur ou Bearer).
// Utilisé avant le parseur JSON, donc avant le middleware de session ci-dessus.
function hasAdminSession(req){
  const token=readCookie(req);
  if(token&&auth.verifyAdminToken('Bearer '+token).ok)return true;
  return auth.verifyAdminToken(req.headers.authorization||'').ok;
}
module.exports={mountAdminSession,hasAdminSession};
