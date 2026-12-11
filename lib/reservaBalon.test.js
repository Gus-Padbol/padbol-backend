import test from 'node:test';
import assert from 'node:assert/strict';
import express from'express';
import{once}from'node:events';
import{parseReservaBalon,parseIncluirBalon,reservaBalonSchemaError}from'./reservaBalon.js';
import{buildReservaInsertRow}from'../routes/partidos.js';
import{createReservaHandler}from'./crearReservaHandler.js';
import{buildAdminReservaPutUpdates,buildNormalUserReservaPutUpdates,authorizeReservaWrite}from'./reservaAccess.js';
import{RESERVA_OWNER_SELECT,RESERVA_ADMIN_SELECT,reservaSelectWithBalon,mapMisReservaRow,mapReservaDetailDto}from'./dto/reservaDto.js';
import{normalizeCrearPreferenciaReservaInput,ensureReservaPendienteParaMpPg}from'../routes/reservaPendienteMp.js';
import{checkoutQuoteParameters}from'./checkoutPriceQuote.js';
import{sendHttpError}from'./httpErrors.js';
const user={id:'owner-uuid',email:'owner@example.invalid'};
const base={sedeNombre:'Club',sedeId:7,fecha:'2026-12-15',hora:'18:00',canchaText:'1',nombre:'Owner',email:user.email,precio:1234,estado:'pendiente',pago_estado:'pendiente',duracion_minutos:90,user_id:user.id};
test('strict enum nullable legacy, omit preserve and no string/boolean coercion',()=>{
 for(const v of [undefined,null,'propio','prestado'])assert.equal(parseReservaBalon(v),v);
 for(const v of ['',false,true,0,'Propio',' prestado ',{},[]])assert.throws(()=>parseReservaBalon(v),e=>e.status===400);
 const old=buildReservaInsertRow(base);assert.equal(Object.hasOwn(old,'balon'),false);for(const balon of ['propio','prestado',null]){const row=buildReservaInsertRow({...base,balon});assert.deepEqual(row,{...old,balon});}
 assert.equal(buildAdminReservaPutUpdates({nombre:'New'}).balon,undefined);assert.deepEqual(buildAdminReservaPutUpdates({balon:'prestado'}),{balon:'prestado'});assert.deepEqual(buildAdminReservaPutUpdates({balon:null}),{balon:null});assert.throws(()=>buildAdminReservaPutUpdates({balon:'invalid'}),e=>e.status===400);
});
test('existing owner edit cap unchanged; admin scope based on stored venue not body',async()=>{
 assert.throws(()=>buildNormalUserReservaPutUpdates({balon:'prestado'}),e=>e.status===403);assert.throws(()=>buildNormalUserReservaPutUpdates({nombre:'Owner',balon:null}),e=>e.status===403);assert.deepEqual(buildNormalUserReservaPutUpdates({nombre:'Owner'}),{nombre:'Owner'});
 const reserva={id:1,sede_id:7,sede:'Club',user_id:'someone-else',email:'other@example.invalid'};
 for(const [sedeId,ok]of [[7,true],[8,false]]){const auth=await authorizeReservaWrite(user,reserva,{fetchUserRoleRowForAuthUser:async()=>({role:'admin_club',sede_id:sedeId})});assert.equal(auth.ok,ok);}
 const owner=await authorizeReservaWrite(user,{...reserva,user_id:user.id},{fetchUserRoleRowForAuthUser:async()=>null});assert.equal(owner.access,'owner');
});
test('read opt-in strict and fixed whitelist; legacy SELECT exactly excludes new column',()=>{
 assert.equal(parseIncluirBalon(undefined),false);assert.equal(parseIncluirBalon('0'),false);assert.equal(parseIncluirBalon('1'),true);for(const v of [true,1,'true','',[],['1'],{}])assert.throws(()=>parseIncluirBalon(v),e=>e.status===400);
 for(const select of [RESERVA_OWNER_SELECT,RESERVA_ADMIN_SELECT]){assert.equal(select.split(', ').includes('balon'),false);assert.equal(reservaSelectWithBalon(select),select);assert.equal(reservaSelectWithBalon(select,true),select+', balon');}
 assert.equal(mapMisReservaRow(base).balon,null);assert.equal(mapMisReservaRow({...base,balon:'prestado'}).balon,'prestado');assert.equal(mapReservaDetailDto({...base,balon:'propio'}).balon,'propio');
 const err=reservaBalonSchemaError({code:'42703',message:'column balon missing'});assert.equal(err.status,503);assert.doesNotMatch(err.message,/column/);assert.equal(reservaBalonSchemaError({code:'42703',message:'column precio missing'}),null);
});
test('valid ball cannot affect quote parameters or server price/payment fields',()=>{
 const options={provider:'mercadopago',sedeId:7,input:{fecha:'2026-12-15',hora:'18:00',duracion_minutos:90,deporte:'padbol'}};
 const body={moneda:'ARS',extras:[]};const baseline=checkoutQuoteParameters(body,user,options);
 for(const balon of ['propio','prestado',null])assert.deepEqual(checkoutQuoteParameters({...body,balon,reservaData:{balon}},user,options),baseline);
});
async function httpFixture(t,{missingBall=false}={}){
 const writes=[],selects=[];const app=express();app.use(express.json());
 const supabaseAdmin={from(table){let inserted;const q={select(cols){selects.push(cols);return q;},eq(){return q;},in(){return q;},insert(rows){inserted=rows[0];writes.push(inserted);return q;},maybeSingle:async()=>({data:table==='sedes'?{id:7,nombre:'Club',tipo_sede:'reservable'}:null,error:null}),then(resolve,reject){return Promise.resolve(inserted?missingBall&&Object.hasOwn(inserted,'balon')?{data:null,error:{code:'42703',message:'column balon does not exist'}}:{data:[{id:10,...inserted}],error:null}:{data:[],error:null}).then(resolve,reject);}};return q;}};
 app.post('/api/reservas',createReservaHandler({getAuthenticatedUser:async req=>req.headers.authorization==='Bearer synthetic'?{user}:{status:401},supabaseAdmin,pgPool:null,sendHttpError}));const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
 const post=async(body,auth=true)=>{const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/reservas',{method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer synthetic'}:{})},body:JSON.stringify({sede_id:7,fecha:'2026-12-15',hora:'18:00',cancha:'1',precio:1234,...body})});return{status:r.status,body:await r.json()};};return{post,writes,selects};
}
test('actual POST reserva HTTP auth/invalid deny, explicit selection roundtrip and legacy omission',async t=>{
 const f=await httpFixture(t);assert.equal((await f.post({balon:'prestado'},false)).status,401);assert.equal(f.writes.length,0);assert.equal((await f.post({balon:'bad'})).status,400);assert.equal(f.writes.length,0);
 const legacy=await f.post({});assert.equal(legacy.status,201);assert.equal(Object.hasOwn(f.writes.at(-1),'balon'),false);assert.equal(legacy.body[0].balon,null);assert.equal(f.selects.at(-1),RESERVA_OWNER_SELECT);
 const selected=await f.post({balon:'prestado'});assert.equal(selected.status,201);assert.equal(selected.body[0].balon,'prestado');assert.equal(f.writes.at(-1).precio,1234);assert.equal(f.writes.at(-1).pago_estado,'pendiente');assert.equal(f.writes.at(-1).user_id,user.id);assert.equal(f.selects.at(-1),RESERVA_OWNER_SELECT+', balon');
});
test('explicit create missing column returns honest503; legacy oldschema stays compatible',async t=>{const f=await httpFixture(t,{missingBall:true});assert.equal((await f.post({balon:'prestado'})).status,503);assert.equal((await f.post({})).status,201);});
function pendingPool({existing=false,missingBall=false}={}){const calls=[];return{calls,async query(sql,params){calls.push({sql,params});if(/FROM sedes/i.test(sql))return{rows:[{id:7,nombre:'Club',tipo_sede:'reservable'}]};if(/SELECT id, estado, pago_estado/i.test(sql))return{rows:existing?[{id:99,estado:'pendiente',pago_estado:'pendiente',user_id:user.id,email:user.email,balon:'prestado'}]:[]};if(/INSERT INTO reservas/i.test(sql)){if(missingBall&&/\bbalon\b/.test(sql))throw Object.assign(Error('column balon does not exist'),{code:'42703'});return{rows:[{id:123}]};}return{rows:[]};}};}
const booking={sede_id:7,fecha:'2026-12-15',hora_inicio:'18:00',cancha_id:1,email:user.email,nombre:'Owner',precio:1};
test('pending checkout MP/Stripe/manual/no-provider preserve omission SQL and exact new parameter; invalid before any side effect',async()=>{
 for(const paymentProvider of ['mercadopago','stripe','manual',null])for(const balon of [undefined,'propio','prestado',null]){
  const pool=pendingPool();const body={...booking,...(balon!==undefined?{balon}:{})};await ensureReservaPendienteParaMpPg(pool,body,{authUser:user,paymentProvider,quote:{total:1234,moneda:'ARS',pricing_snapshot:{source:'server'}},requirePaymentSchema:true});const insert=pool.calls.find(c=>/INSERT INTO reservas/.test(c.sql));assert.equal(/\bbalon\b/.test(insert.sql),balon!==undefined);assert.equal(Math.max(...[...insert.sql.matchAll(/\$(\d+)/g)].map(m=>Number(m[1]))),insert.params.length);if(balon!==undefined)assert.equal(insert.params.at(-1),balon);assert.equal(insert.params[13],1234);
 }
 const pool=pendingPool();await assert.rejects(ensureReservaPendienteParaMpPg(pool,{...booking,balon:'bad'},{authUser:user}),e=>e.status===400);assert.equal(pool.calls.length,0); // failure before database/provider caller can proceed
 assert.throws(()=>normalizeCrearPreferenciaReservaInput({...booking,reservaData:{balon:true}}),e=>e.status===400);
});
test('existing reservation payment never changes ball; missing column fails before provider continuation',async()=>{
 const existing=pendingPool({existing:true});await ensureReservaPendienteParaMpPg(existing,{reserva_id:99,balon:'propio'},{authUser:user});assert.equal(existing.calls.some(c=>/UPDATE.*balon|INSERT INTO reservas/is.test(c.sql)),false);
 const missing=pendingPool({missingBall:true});let providerCalls=0;await assert.rejects((async()=>{await ensureReservaPendienteParaMpPg(missing,{...booking,balon:'prestado'},{authUser:user,paymentProvider:'mercadopago',requirePaymentSchema:true});providerCalls++;})(),e=>e.status===503);assert.equal(providerCalls,0);assert.equal(missing.calls.filter(c=>/INSERT INTO reservas/.test(c.sql)).length,1);
});
