import {qaManualCancellationCreditAmount,isQaManualCancellation} from './qaManualCancellationCredit.js';
import {classBookingGuardRejection} from './clases/classBookingGuard.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {assertCancelReservaOwnerCompat} from './reservaAccess.js';
import {horasAnticipacionReserva} from './reservaCancelacionTiming.js';
import {reservaHoraInicioFromRow} from '../utils/reservasColumns.js';
import {assertMiSedeCancellationPolicy} from './miSedeSettingsCancellation.js';
const source=readFileSync(new URL('../server.js',import.meta.url),'utf8');
const start=source.indexOf("app.post('/api/cancelar-reserva',");
const route=source.slice(start,source.indexOf('\n});',start)+5);
const owner={id:'qa-owner',email:'qa-owner@example.invalid'};
function response(){return{headersSent:false,statusCode:200,status(c){this.statusCode=c;return this;},json(body){this.body=body;this.headersSent=true;return this;}};}
function fixture({state=null,user=owner,role={role:'jugador'},settingsEnabled=false,policy={activo:true,horas:12},hoursUntil=6,legacy=false,sameVenueName=false,qaAgendaRead=null,beforeCancel=null}={}){
 let handler;const writes=[],effects=[],reads=[],credits=[];
 const row={id:123,sede_id:7,sede:'QA fixture',cancha:'1',fecha:'2099-11-20',hora:'18:00 - 19:00',hora_inicio:'18:00',duracion_minutos:60,user_id:owner.id,email:owner.email,precio:0,estado:state,whatsapp:null};
 if(settingsEnabled&&!legacy)row.cancellation_policy_snapshot={version:1,settings_revision:1,cancelacion:policy};
 const db={from(table){reads.push(table);let patch=null,filter=null,inserted=null;const conditions=[];
   const b={select(){return b;},insert(value){inserted=value;return b;},eq(key,value){conditions.push([key,value]);return b;},is(key,value){conditions.push([key,value]);return b;},or(value){filter=value;return b;},update(value){patch=value;return b;},async maybeSingle(){
     if(table==='creditos'){credits.push(...inserted);return{data:{id:4,...inserted[0]},error:null};}
     if(table==='sedes')return{data:{timezone:'America/Argentina/Buenos_Aires',nombre:'QA fixture'},error:null};
     if(table==='sedes_mi_sede_settings')return{data:{revision:1,settings:{cancelacion:policy}},error:null};
     if(table==='reservas'){
       if(patch){assert.equal(filter,'estado.is.null,estado.neq.cancelada');if(beforeCancel)beforeCancel(row);if(conditions.some(([key,value])=>(row[key]??null)!==value))return{data:null,error:null};if(row.estado==='cancelada')return{data:null,error:null};writes.push(patch);Object.assign(row,patch);return{data:{id:row.id},error:null};}
       return{data:{...row},error:null};
     }
     throw new Error('Unexpected table '+table);
   }};return b;
 }};
 const ctx={qaManualCancellationCreditAmount,isQaManualCancellation,qaAgendaRead,app:{post(_path,_limiter,fn){handler=fn;}},reservasWriteRateLimit(){},supabaseAdmin:db,pgPool:{query:async(_sql,args)=>({rows:[{nombre:sameVenueName||args?.[0]===7?'QA fixture':'Other venue'}]})},
   getAuthenticatedUser(){},requireAuthenticatedUser:async(_req,res)=>{if(!user)res.status(401).json({error:'No autorizado'});return user;},
   classBookingGuardRejection,assertCancelReservaOwnerCompat,fetchUserRoleRowForAuthUser:async()=>role,LEGACY_SUPER_ADMIN_EMAILS_API:[],
   horasAnticipacionReserva:settingsEnabled?()=>hoursUntil:horasAnticipacionReserva,reservaHoraInicioFromRow,
   assertMiSedeCancellationPolicy:args=>assertMiSedeCancellationPolicy({...args,env:settingsEnabled?{MI_SEDE_SETTINGS_ENABLED:'true',BACKEND_RUNTIME_MODE:'staging',STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g'}:{}}),
   revertirPadcoinsParticipacionPorReserva:async()=>{effects.push('reversal');return{};},
   procesarReputacionTrasCancelacion:async(_pg,args)=>{effects.push('reputacion');assert.equal(args.hora,'18:00');return{};},
   PENALIZACION_UMBRAL_HORAS:24,penalizarPadcoinsPorCancelacionTarde:async()=>{throw new Error('Unexpected late penalty');},
   console:{log(){},warn(){},error(){}},sanitizeClientErrorMessage:e=>e.message,sendHttpError:(res,e)=>res.status(500).json({error:e.message})};
 vm.runInNewContext(route,ctx);
 return{handler,row,writes,effects,reads,credits};
}
test('actual cancellation handler accepts NULL legacy status, no credit for free price, retry409 without repeat effects',async()=>{
 const f=fixture();const res=response();await f.handler({body:{reservaId:123,email:owner.email}},res);
 assert.equal(res.statusCode,200);assert.equal(res.body.success,true);assert.equal(f.row.estado,'cancelada');assert.equal(f.writes.length,1);assert.equal(res.body.credito,null);assert(!f.reads.includes('creditos'));
 assert.deepEqual(f.effects,['reversal','reputacion']);const retry=response();await f.handler({body:{reservaId:123}},retry);assert.equal(retry.statusCode,409);assert.equal(f.effects.length,2);
});
test('actual cancellation handler denies stranger even with forged owner email',async()=>{
 const f=fixture({user:{id:'qa-stranger',email:'qa-stranger@example.invalid'}});const res=response();await f.handler({body:{reservaId:123,email:owner.email}},res);assert.equal(res.statusCode,403);assert.equal(f.writes.length,0);assert.equal(f.effects.length,0);
});
test('actual cancellation handler permits own venue admin and denies foreign venue admin',async()=>{
 for(const[sede_id,status]of[[7,200],[8,403]]){
  const f=fixture({user:{id:'qa-admin',email:'qa-admin@example.invalid'},role:{role:'admin_club',sede_id}});const res=response();await f.handler({body:{reservaId:123}},res);assert.equal(res.statusCode,status);assert.equal(f.writes.length,status===200?1:0);
 }
});
test('actual cancellation handler denies anonymous request',async()=>{
 const f=fixture({user:null});const res=response();await f.handler({body:{reservaId:123}},res);assert.equal(res.statusCode,401);assert.equal(f.writes.length,0);
});
test('actual cancellation handler denies a player inside saved window before every write/effect',async()=>{
 const f=fixture({settingsEnabled:true});const res=response();await f.handler({body:{reservaId:123}},res);
 assert.equal(res.statusCode,409);assert.equal(f.writes.length,0);assert.equal(f.effects.length,0);assert.equal(f.row.estado,null);
});
test('actual cancellation handler permits operational admin despite player window',async()=>{
 const f=fixture({settingsEnabled:true,user:{id:'qa-admin',email:'qa-admin@example.invalid'},role:{role:'admin_club',sede_id:7}});const res=response();await f.handler({body:{reservaId:123}},res);
 assert.equal(res.statusCode,200);assert.equal(f.writes.length,1);
});
test('actual cancellation handler permits player at configured boundary without changing legacy credit threshold',async()=>{
 const f=fixture({settingsEnabled:true,hoursUntil:24,policy:{activo:true,horas:24}});const res=response();await f.handler({body:{reservaId:123}},res);
 assert.equal(res.statusCode,200);assert.equal(f.writes.length,1);assert.equal(res.body.credito,null);assert(!f.reads.includes('creditos'));
});
test('existing booking keeps legacy conditions despite a later venue policy',async()=>{
 const f=fixture({settingsEnabled:true,legacy:true,hoursUntil:24});const res=response();await f.handler({body:{reservaId:123}},res);
 assert.equal(res.statusCode,200);assert(!f.reads.includes('sedes_mi_sede_settings'));assert.equal(f.writes.length,1);
});

test('snapshot policy never grants a foreign admin an exception via the same legacy venue name',async()=>{
 const f=fixture({settingsEnabled:true,sameVenueName:true,user:{id:'qa-admin',email:'qa-admin@example.invalid'},role:{role:'admin_club',sede_id:8}});const res=response();await f.handler({body:{reservaId:123}},res);
 assert.equal(res.statusCode,403);assert.equal(f.writes.length,0);assert.equal(f.effects.length,0);
});

test('QA provenance is included in the same conditional cancellation update and replay cannot overwrite it',async()=>{const proof={version:1,origin:'player',cancelled_at:'2026-12-14T10:00:00Z',within_window:true};const f=fixture({qaAgendaRead:{cancellationPatch:async()=>({qa_cancellation_provenance:proof})}});const makeRes=()=>response();await f.handler({body:{reservaId:123,email:owner.email}},makeRes());assert.equal(f.writes.length,1);assert.deepEqual(f.writes[0].qa_cancellation_provenance,proof);assert.equal(f.writes[0].estado,'cancelada');const retry=makeRes();await f.handler({body:{reservaId:123,email:owner.email}},retry);assert.equal(retry.statusCode,409);assert.equal(f.writes.length,1)});


test('QA manual pending cancellation does not invent a credit from the booking price',async()=>{
 const f=fixture({qaAgendaRead:{cancellationPatch:async()=>({})}});Object.assign(f.row,{precio:3000,payment_provider:'manual',estado:'pendiente_pago_manual',pago_estado:'pendiente',monto_pagado:0});
 const res=response();await f.handler({body:{reservaId:123}},res);assert.equal(res.statusCode,200);assert.equal(res.body.success,true);assert.equal(res.body.credito,null);assert.equal(res.body.eligibleForCredit,false);assert.equal(f.credits.length,0);assert.equal(f.row.estado,'cancelada');
});

test('QA manual payment is capped by the received amount and cancellation retry cannot mint a second credit',async()=>{
 for(const paid of [500,3000,3500]){const f=fixture({qaAgendaRead:{cancellationPatch:async()=>({})}});Object.assign(f.row,{precio:3000,payment_provider:'manual',estado:'confirmada',pago_estado:'pagado',monto_pagado:paid});const res=response();await f.handler({body:{reservaId:123}},res);assert.equal(res.statusCode,200);assert.equal(res.body.credito.monto,Math.min(3000,paid));assert.equal(f.credits.length,1);const retry=response();await f.handler({body:{reservaId:123}},retry);assert.equal(retry.statusCode,409);assert.equal(f.credits.length,1);}
});
test('QA manual unknown or invalid paid amounts do not mint credit; legacy and provider policy are preserved',async()=>{
 for(const paid of [null,undefined,'',false,-1,'bad']){const f=fixture({qaAgendaRead:{cancellationPatch:async()=>({})}});Object.assign(f.row,{precio:3000,payment_provider:'manual',monto_pagado:paid});const res=response();await f.handler({body:{reservaId:123}},res);assert.equal(res.statusCode,200);assert.equal(res.body.credito,null);assert.equal(f.credits.length,0);}
 for(const fixtureArgs of [{},{qaAgendaRead:{cancellationPatch:async()=>({})}}]){const f=fixture(fixtureArgs);Object.assign(f.row,{precio:3000,payment_provider:'stripe',monto_pagado:3000,pago_estado:'pagado'});const res=response();await f.handler({body:{reservaId:123}},res);assert.equal(res.statusCode,200);assert.equal(res.body.credito.monto,3000);}
 const f=fixture();Object.assign(f.row,{precio:3000,payment_provider:'manual',monto_pagado:0});const res=response();await f.handler({body:{reservaId:123}},res);assert.equal(res.body.credito.monto,3000);
});
test('QA manual credit guard keeps the >24h boundary and on-site creation provenance',async()=>{
 assert.equal(qaManualCancellationCreditAmount({precio:3000,payment_provider:null,estado:'confirmada',pago_estado:'pendiente',monto_pagado:0}),0);assert.equal(qaManualCancellationCreditAmount({precio:'3000.00',pricing_snapshot:{pago_en_sede:{medios:['efectivo']}},monto_pagado:'500.00'}),500);
 const f=fixture({settingsEnabled:true,hoursUntil:24,policy:{activo:true,horas:24},qaAgendaRead:{cancellationPatch:async()=>({})}});Object.assign(f.row,{precio:3000,payment_provider:'manual',monto_pagado:3000});const res=response();await f.handler({body:{reservaId:123}},res);assert.equal(res.statusCode,200);assert.equal(res.body.credito,null);assert.equal(f.credits.length,0);
});

test('QA concurrent manual collection blocks cancellation and every ledger/reputation effect until a fresh review',async()=>{
 const f=fixture({qaAgendaRead:{cancellationPatch:async()=>({})},beforeCancel:row=>Object.assign(row,{monto_pagado:3000,pago_estado:'pagado'})});Object.assign(f.row,{precio:3000,payment_provider:'manual',estado:'pendiente_pago_manual',pago_estado:'pendiente',monto_pagado:0});const res=response();await f.handler({body:{reservaId:123}},res);assert.equal(res.statusCode,409);assert.match(res.body.error,/cambió/);assert.equal(f.row.estado,'pendiente_pago_manual');assert.equal(f.row.monto_pagado,3000);assert.equal(f.writes.length,0);assert.equal(f.credits.length,0);assert.equal(f.effects.length,0);
});
