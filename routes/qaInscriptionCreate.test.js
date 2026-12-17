import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {mountQaInscriptionCreateRoutes} from './qaInscriptionCreate.js';
import {QA_SERVICE,QA_URL,QA_PROJECT} from '../lib/sedeQaRuntimeGuard.js';

const runtime={staging:true,mode:'staging',outboundDeliveryEnabled:false,backgroundJobsEnabled:false,pushSendEnabled:false};
const env={RENDER_SERVICE_ID:QA_SERVICE,RENDER_EXTERNAL_URL:QA_URL,SUPABASE_URL:`https://${QA_PROJECT}.supabase.co`,STAGING_SUPABASE_PROJECT_REF:QA_PROJECT,RENDER_GIT_COMMIT:'a'.repeat(40)};
const A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const req1='dddddddd-dddd-4ddd-8ddd-000000000001';
async function fixture(store,auth=async()=>({user:{id:A}})){
 const calls=[];
 const app=express();app.use(express.json());
 mountQaInscriptionCreateRoutes(app,{runtime,env,pool:{},getAuthenticatedUser:auth,assertTournamentVisible:async(req,id)=>{calls.push(['visible',id])},assertQaTournamentWritable:async(req,id)=>{calls.push(['writable',id])},store:{createTeam:async p=>{calls.push(['create',p]);return {ok:true,torneo_id:36,request_id:p.body.request_id,equipo:{id:77}}},markManual:async p=>{calls.push(['manual',p]);return {ok:true,torneo_id:36,equipo_id:77,estado:'pendiente_pago_manual'}}}});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 return {calls,base:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(r=>server.close(r))};
}
test('QA create route requires auth, uses server actor and reports store result',async()=>{
 const noAuth=await fixture(null,async()=>({user:null,status:401}));
 try{const r=await fetch(`${noAuth.base}/api/torneos/36/equipo-inscripcion`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({request_id:req1})});assert.equal(r.status,401);assert.equal(noAuth.calls.length,0)}finally{await noAuth.close()}
 const f=await fixture();
 try{const r=await fetch(`${f.base}/api/torneos/36/equipo-inscripcion`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({request_id:req1,nombre:'Equipo',jugadores:[{id:A,nombre:'Ana'}],cupo_maximo:2,equipo_abierto:true})});assert.equal(r.status,200);assert.equal((await r.json()).equipo.id,77);assert.deepEqual(f.calls.slice(0,2),[['visible',36],['writable',36]]);assert.equal(f.calls[2][1].actorId,A)}finally{await f.close()}
});
test('manual route binds team/tournament and auth actor',async()=>{
 const f=await fixture();
 try{const r=await fetch(`${f.base}/api/torneos/36/equipos/77/inscripcion-manual`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({request_id:req1})});assert.equal(r.status,200);assert.equal(f.calls.at(-1)[1].actorId,A);assert.equal(f.calls.at(-1)[1].equipoId,77)}finally{await f.close()}
});
test('production runtime does not mount QA write routes',()=>{
 const handlers=[];const app={post:()=>handlers.push('post')};
 assert.equal(mountQaInscriptionCreateRoutes(app,{runtime:{staging:false},env:{},pool:{},getAuthenticatedUser:async()=>({user:{id:A}}),assertTournamentVisible:async()=>{},assertQaTournamentWritable:async()=>{},store:{}}),false);
 assert.equal(handlers.length,0);
});
