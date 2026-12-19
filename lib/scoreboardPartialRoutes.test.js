import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,handlers,memoryDb} from './scoreboardSportGuard.test.js';
import {mountScoreboardRoutes} from '../routes/scoreboard.js';
const input={updated_at:'2026-10-22T12:00:00Z',confirm:true,reason:'Recuperación',completed_sets:[{a:6,b:2},{a:4,b:6}],games_a:5,games_b:4,score_a:30,score_b:15,saque_actual:'A',es_tiebreak:false};
test('corrección de parcial exige autorización y confirmación', async()=>{
 const db=memoryDb(fixture({sport:'padbol'})); let called=0;
 db.rpc=async(_name,args)=>{called++;return {data:{id:'synthetic-scoreboard',sede_id:1,...args.p_score},error:null}};
 const call=(options,body)=>handlers(db,mountScoreboardRoutes,options)('/api/scoreboard/partidos/:id/correccion-parcial',{},'post',body);
 assert.equal((await call({authenticated:false},input)).status,401);
 assert.equal((await call({role:'admin_sede'},input)).status,403);
 assert.equal((await call({role:'super_admin'},{...input,confirm:false})).status,400);
 assert.equal(called,0);
 assert.equal((await call({role:'super_admin'},input)).status,200);
 assert.equal(called,1);
});

const finalInput={...input,finish:true,completed_sets:[{a:6,b:2},{a:6,b:4}],games_a:0,games_b:0,score_a:0,score_b:0};
test('manual final correction uses authenticated actor and atomic correction RPC',async()=>{
 const db=memoryDb(fixture({sport:'padbol',links:{}}));const calls=[];
 db.rpc=async(name,args)=>{calls.push({name,args});return {data:{id:'synthetic-scoreboard',sede_id:1,...args.p_score},error:null}};
 const call=(options,body)=>handlers(db,mountScoreboardRoutes,options)('/api/scoreboard/partidos/:id/correccion-parcial',{},'post',body);
 assert.equal((await call({authenticated:false},finalInput)).status,401);
 assert.equal((await call({role:'admin_sede'},finalInput)).status,403);
 assert.equal((await call({role:'super_admin'},{...finalInput,completed_sets:[{a:6,b:2}]})).status,400);
 assert.equal(calls.length,0);
 assert.equal((await call({role:'super_admin'},finalInput)).status,200);
 assert.equal(calls.length,1);assert.equal(calls[0].name,'scoreboard_correct_partial');
 assert.equal(calls[0].args.p_score.estado,'terminado');assert.equal(calls[0].args.p_score.sets_a,2);
 assert.ok(calls[0].args.p_actor);assert.equal(calls[0].args.p_score.cronometro_segundos,undefined);
});
test('linked final correction never writes and a stale final save reports conflict',async()=>{
 for(const extra of [{torneo_id:10},{reserva_id:7},{partido_abierto_id:8},{sync_torneo_status:'synced'}]) {
  const db=memoryDb(fixture({sport:'padbol',links:{},overrides:extra}));let writes=0;
  db.rpc=async()=>{writes++;return {data:null,error:null}};
  const response=await handlers(db,mountScoreboardRoutes,{role:'super_admin'})('/api/scoreboard/partidos/:id/correccion-parcial',{},'post',finalInput);
  assert.equal(response.status,409);assert.equal(writes,0);
 }
 const db=memoryDb(fixture({sport:'padbol',links:{}}));db.rpc=async()=>({data:null,error:null});
 assert.equal((await handlers(db,mountScoreboardRoutes,{role:'super_admin'})('/api/scoreboard/partidos/:id/correccion-parcial',{},'post',finalInput)).status,409);
});
