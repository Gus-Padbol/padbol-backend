import express from 'express';
import {requireSedeAdminForId} from '../lib/authAccess.js';
import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from '../lib/sedeQaRuntimeGuard.js';
import {createSedeCoverStore} from '../lib/sedeCoverQa.js';
import {boundedPublicName} from '../lib/sedeOperationAudit.js';
// Mount BEFORE the global JSON parser. Bound only to the existing photo resource.
export function createSedeCoverBodyGate({runtime,env=process.env}){
 const parser=express.json({limit:'7mb'});
 return (req,res,next)=>qaGuardRequired(runtime,env)&&req.method==='POST'&&/^\/api\/sedes\/[1-9]\d*\/fotos\/?(?:\?.*)?$/.test(req.originalUrl||req.url)?parser(req,res,next):next();
}
// Mount BEFORE legacy mountSedesProfileRoutes, preserving non-cover behavior.
export function mountSedeCoverQa(app,{pool,storage,runtime,env=process.env,getAuthenticatedUser,fetchUserRoleRowForAuthUser}){
 if(!qaGuardRequired(runtime,env))return;
 const store=createSedeCoverStore({pool:createQaGuardedPool(pool,{runtime,env}),storage,env});
 const readRoot='/api/sedes/:id/fotos/portada-qa';
 app.get(readRoot,async(req,res)=>{try{assertQaRuntime(runtime,env);if(!/^[1-9]\d*$/.test(req.params.id))return res.status(400).json({error:'SCOPE_INVALID'});const id=Number(req.params.id),auth=await requireSedeAdminForId(req,res,id,{getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails:[]});if(!auth)return;res.set('Cache-Control','private, no-store');return res.json(await store.read(auth.user.id,id));}catch(e){return res.status([400,401,403,404,409,503].includes(e.status)?e.status:503).json({error:e.code||'COVER_UNAVAILABLE'});}});
 app.post('/api/sedes/:id/fotos',async(req,res,next)=>{
  if(req.body?.portada_qa!==true)return next();
  try{
   assertQaRuntime(runtime,env);
   if(!/^[1-9]\d*$/.test(req.params.id)||!Number.isSafeInteger(Number(req.params.id)))return res.status(400).json({error:'SCOPE_INVALID'});
   const id=Number(req.params.id),auth=await requireSedeAdminForId(req,res,id,{getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails:[]});
   if(!auth)return;
   const result=await store.save(auth.user.id,id,req.body,boundedPublicName(auth.user));
   res.set('Cache-Control','private, no-store');
   return res.status(result.idempotent?200:201).json(result);
  }catch(e){return res.status([400,401,403,404,409,503].includes(e.status)?e.status:503).json({error:e.code||'COVER_UNAVAILABLE'});}
 });
 return {decorateVisible:async rows=>{assertQaRuntime(runtime,env);return store.decorateVisible(rows);}};
}
