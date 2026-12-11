import test from 'node:test';
import assert from 'node:assert/strict';
import {assertCanchaRequestLifecycle as gate} from './canchaLifecycle.js';
const env={BACKEND_RUNTIME_MODE:'staging',ALTA_SEDE_ENABLED:'true'};
const now=new Date('2026-12-11T12:00:00Z');
const db=(data,error=null)=>({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data,error})})})})});
const call=(row,req={},extra={})=>gate({method:'POST',body:{},...req},{supabaseAdmin:db(row),sedeId:7,env,now,...extra});
test('write preflight denies revoked expired missing inconsistent venue',async()=>{for(const row of [null,{alta_estado:'revocada'},{alta_estado:'suspendida'},{alta_estado:'provisoria',provisoria_hasta:now.toISOString()},{alta_estado:'habilitada',tipo_sede:'reservable',licencia_activa:false}])await assert.rejects(call(row),e=>e.status===409);});
test('historical active provisional and consistent approval retained',async()=>{for(const row of [{alta_estado:null},{alta_estado:'provisoria',provisoria_hasta:'2026-12-12T00:00:00Z'},{alta_estado:'habilitada',tipo_sede:'reservable',licencia_activa:true}])await call(row);});
test('read disabled and multisede bypass no lookup; request-time env respected',async()=>{for(const extra of [{env:{}},{sedeId:null}])await call(null,{},extra);await call(null,{method:'GET'});const late={};await call(null,{}, {env:late});Object.assign(late,env);await assert.rejects(call(null,{}, {env:late}),e=>e.status===409);});
test('lookup errors fail closed 503',async()=>{await assert.rejects(call(null,{}, {supabaseAdmin:db(null,{message:'secretSQL'})}),e=>e.status===503&&!e.message.includes('secretSQL'));});
test('cleanup only PATCH/PUT exact estado, no identity/agenda or role spoofing',async()=>{await call(null,{method:'PUT',body:{estado:'inactiva'}});await call(null,{method:'PATCH',body:{estado:'inactiva'}},{entity:'cancha'});for(const req of [{method:'POST',body:{estado:'cancelado'}},{method:'PUT',body:{estado:'cancelado',sede_id:1}},{method:'PUT',body:{estado:'finalizado',fecha_fin:'2030-01-01'}},{method:'DELETE'},{method:'PATCH',body:{role:'super_admin'}},{method:'PUT',body:{estado:'en_curso'}}])await assert.rejects(call(null,req),e=>e.status===409);});

test('actual Express court route denies expired writes, preserves reads and exact inactive cleanup',async()=>{
  const {default:express}=await import('express');
  const {mountCanchasRoutes}=await import('../routes/canchas.js');
  const {once}=await import('node:events');
  const previous={mode:process.env.BACKEND_RUNTIME_MODE,enabled:process.env.ALTA_SEDE_ENABLED};
  process.env.BACKEND_RUNTIME_MODE='staging';process.env.ALTA_SEDE_ENABLED='true';
  let writes=0;const row={id:9,sede_id:7,nombre:'Cancha 1',deporte:'padbol',estado:'activa'};
  const supabaseAdmin={from(table){let mutation=false;const chain={select(){return chain;},eq(){return chain;},order(){return Promise.resolve({data:[row],error:null});},maybeSingle(){return Promise.resolve({data:table==='sedes'?{id:7,alta_estado:'revocada'}:row,error:null});},update(patch){mutation=true;writes++;Object.assign(row,patch);return chain;},insert(){mutation=true;writes++;return chain;},single(){return Promise.resolve({data:mutation?row:null,error:null});}};return chain;}};
  const app=express();app.use(express.json());mountCanchasRoutes(app,{supabaseAdmin,getAuthenticatedUser:async req=>req.headers.authorization==='Bearer synthetic'?{user:{id:'fixture-user'}}:{status:401},fetchUserRoleRowForAuthUser:async()=>({role:'admin_club',sede_id:7})});
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const call=(url,method='GET',body)=>fetch('http://127.0.0.1:'+server.address().port+url,{method,headers:{Authorization:'Bearer synthetic','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  try{
   assert.equal((await call('/api/sedes/7/canchas','POST',{nombre:'Other',role:'super_admin'})).status,409);
   assert.equal((await call('/api/canchas/9','PATCH',{nombre:'Other'})).status,409);assert.equal(writes,0);
   assert.equal((await call('/api/sedes/7/canchas')).status,200);
   assert.equal((await call('/api/canchas/9','PATCH',{estado:'inactiva'})).status,200);assert.equal(writes,1);
   assert.equal((await call('/api/canchas/9','PATCH',{estado:'activa'})).status,409);assert.equal(writes,1);
   assert.equal((await call('/api/sedes/8/canchas','POST',{nombre:'Cross venue'})).status,403);assert.equal(writes,1);
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));if(previous.mode===undefined)delete process.env.BACKEND_RUNTIME_MODE;else process.env.BACKEND_RUNTIME_MODE=previous.mode;if(previous.enabled===undefined)delete process.env.ALTA_SEDE_ENABLED;else process.env.ALTA_SEDE_ENABLED=previous.enabled;}
});
