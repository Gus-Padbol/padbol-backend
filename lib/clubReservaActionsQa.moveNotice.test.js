import test from 'node:test';
import assert from 'node:assert/strict';
import {createClubReservaActionsStore,normalizeClubReservaAction} from './clubReservaActionsQa.js';
import {decodeNotificationLinkPayload} from '../utils/notificacionesMetadata.js';

const actor='00000000-0000-4000-8000-000000000001';
const linked='00000000-0000-4000-8000-000000000002';
const request='aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const venue={id:4,nombre:'Sede QA',timezone:'America/Argentina/Buenos_Aires',horario_apertura:'08:00',horario_cierre:'22:00',franjas_horarias:null,alta_estado:null,provisoria_hasta:null,tipo_sede:'reservable',licencia_activa:true};
const courts=[{id:11,sede_id:4,orden:1,deporte:'padbol',estado:'activa'},{id:12,sede_id:4,orden:2,deporte:'padbol',estado:'activa'}];
const baseRow={id:25,sede_id:4,user_id:linked,cancha_id:11,cancha:1,fecha:'2030-01-01',hora:'10:00',hora_inicio:'10:00',duracion_minutos:60,estado:'confirmada',pago_estado:'pendiente',precio:100,moneda:'ARS',version:'1'};
const move=(extra={})=>({action:'mover',request_id:request,expected_version:'1',fecha:'2030-01-02',hora:'11:00',cancha_id:12,...extra});

function fixture({row=baseRow, oldReceipt=null, failNotice=false}={}){
 let current={...row}, receipt=null, notification=null, journal=null; const calls=[];
 const c={release:()=>{},query:async(sql,args=[])=>{
  calls.push({sql,args});
  if(sql==='begin'||sql==='commit'||sql==='rollback'||sql.startsWith('set local'))return{rows:[],rowCount:0};
  if(sql.startsWith('select role,sede_id from public.user_roles'))return{rows:[{role:'admin_club',sede_id:4}]};
  if(sql.includes('pg_try_advisory_xact_lock'))return{rows:[{ok:true}]};
  if(sql.startsWith('select id,nombre,timezone,horario_apertura'))return{rows:[venue]};
  if(sql.startsWith('select clock_timestamp() as now'))return{rows:[{now:'2030-01-01T00:00:00.000Z'}]};
  if(sql.startsWith('select actor_id,sede_id,reserva_id,payload,result'))return{rows:oldReceipt?[oldReceipt]:[]};
  if(sql.startsWith('select id,sede_id,orden,deporte,estado from public.canchas'))return{rows:courts};
  if(sql.startsWith('select *,xmin::text as version from public.reservas'))return{rows:[current]};
  if(sql.includes("select settings->'canchas_visibilidad'"))return{rows:[{rule:null}]};
  if(sql.startsWith('select 1 from public.reservas r'))return{rows:[],rowCount:0};
  if(sql.startsWith('update public.reservas set fecha=')){
   current={...current,fecha:args[2],hora:args[3],hora_inicio:args[3],hora_fin:args[4],cancha:args[5],cancha_id:args[6],version:'2'};
   return{rows:[current],rowCount:1};
  }
  if(sql.startsWith('insert into public.notificaciones')){
   if(failNotice)throw Error('notice storage unavailable');
   notification={id:77,args};return{rows:[{id:77}],rowCount:1};
  }
  if(sql.startsWith('insert into public.club_reserva_operaciones_qa')){
   journal={args};return{rows:[],rowCount:1};
  }
  if(sql.startsWith('select action,payload,created_at from public.club_reserva_operaciones_qa'))return{rows:[]};
  if(sql.startsWith("select result->'notice'"))return{rows:[{notice:null}]};
  if(sql.startsWith("select result->'move_notice'"))return{rows:[{notice:receipt?.move_notice??null}]};
  if(sql.startsWith("select result->'attendance'"))return{rows:[{notice:null}]};
  if(sql.startsWith('select operation_id,payload,created_at from public.club_reserva_operaciones_qa'))return{rows:[]};
  if(sql.startsWith("select settings->'cobros_en_sede'"))return{rows:[{medios:['efectivo']}]};
  if(sql.includes("select 1 from public.club_reserva_operaciones_qa where reserva_id"))return{rows:[],rowCount:0};
  throw new Error('UNHANDLED '+sql);
 }};
 const store=createClubReservaActionsStore({connect:async()=>c});
 return {store,calls,get row(){return current},get notification(){return notification},get journal(){return journal},get receipt(){return receipt},set oldReceipt(v){oldReceipt=v},set receipt(v){receipt=v}};
}

test('normalizer accepts only a boolean notify_player on move and rejects it on other actions',()=>{
 const moved=normalizeClubReservaAction(move({notify_player:false}));
 assert.equal(moved.notify_player,false);
 assert.equal(normalizeClubReservaAction(move()).notify_player,undefined);
 assert.throws(()=>normalizeClubReservaAction(move({notify_player:'yes'})),e=>e.status===400&&e.code==='RESERVATION_NOTIFY_PLAYER_INVALID');
 assert.throws(()=>normalizeClubReservaAction({action:'cancelar',request_id:request,expected_version:'1',motivo:'QA',notify_player:true}),e=>e.status===400&&e.code==='RESERVATION_ACTION_FIELDS_INVALID');
});

test('linked reservation defaults to an in-app move notice and stores a verified receipt',async()=>{
 const f=fixture();const out=await f.store.mutate({actorId:actor,sedeId:4,reservaId:25,body:move()});
 assert.equal(out.replayed,false);assert.equal(out.result.move_notice.channel,'in_app');assert.equal(out.result.move_notice.requested,true);assert.equal(out.result.move_notice.recorded,true);assert.equal(out.result.move_notice.notification_id,'77');assert.equal(out.result.move_notice.human_read,'NOT_VERIFIED');
 assert.equal(f.notification.args[0],linked);assert.equal(f.notification.args[1],'reserva_modificada');assert.equal(f.notification.args[2],'Reserva modificada');assert.match(f.notification.args[3],/Sede QA movió tu reserva del 2030-01-01 a las 10:00 al 2030-01-02 a las 11:00/);
 const meta=decodeNotificationLinkPayload(f.notification.args[4]);assert.equal(meta.original_link,'/mi-perfil');assert.equal(meta.reserva_id,25);assert.equal(meta.sede_id,4);assert.equal(meta.operation_id,request);assert.equal(meta.dedupe_key,`club-move:4:25:${request}`);
 assert.equal(f.row.fecha,'2030-01-02');assert.equal(f.row.pago_estado,'pendiente');
});

test('guest has no recipient, no notification insert and an honest NO_USER_ID receipt',async()=>{
 const f=fixture({row:{...baseRow,user_id:null}});const out=await f.store.mutate({actorId:actor,sedeId:4,reservaId:25,body:move()});
 assert.equal(f.notification,null);assert.equal(out.result.move_notice.requested,false);assert.equal(out.result.move_notice.recorded,false);assert.equal(out.result.move_notice.reason,'NO_USER_ID');assert.equal(out.result.move_notice.human_read,'NOT_VERIFIED');
});

test('explicit opt-out suppresses the notice and records OPT_OUT',async()=>{
 const f=fixture();const out=await f.store.mutate({actorId:actor,sedeId:4,reservaId:25,body:move({notify_player:false})});
 assert.equal(f.notification,null);assert.equal(out.result.move_notice.requested,false);assert.equal(out.result.move_notice.recorded,false);assert.equal(out.result.move_notice.reason,'OPT_OUT');
});

test('retry replays the operation journal and never inserts a duplicate notification',async()=>{
 const f=fixture();const moved=move();const first=await f.store.mutate({actorId:actor,sedeId:4,reservaId:25,body:moved});
 f.oldReceipt={actor_id:actor,sede_id:4,reserva_id:25,payload:normalizeClubReservaAction(moved),result:first.result};
 f.receipt=first.result;
 const second=await f.store.mutate({actorId:actor,sedeId:4,reservaId:25,body:moved});
 assert.equal(second.replayed,true);assert.deepEqual(second.result,first.result);assert.equal(f.notification.id,77);assert.equal(f.calls.filter(x=>x.sql.startsWith('insert into public.notificaciones')).length,1);assert.equal(f.calls.filter(x=>x.sql.startsWith('update public.reservas')).length,1);
});

test('read exposes notify_player capability and the latest move_notice receipt',async()=>{
 const f=fixture();f.receipt={move_notice:{channel:'in_app',requested:true,recorded:true,human_read:'NOT_VERIFIED',notification_id:'77'}};
 const out=await f.store.read({actorId:actor,sedeId:4,reservaId:25});
 assert.equal(out.capabilities.notify_player,true);assert.equal(out.notification_recipient_available,true);assert.equal(out.move_notice.recorded,true);
 const guest=fixture({row:{...baseRow,user_id:null}});const readGuest=await guest.store.read({actorId:actor,sedeId:4,reservaId:25});assert.equal(readGuest.capabilities.notify_player,false);assert.equal(readGuest.notification_recipient_available,false);
});

test('a requested notice storage failure rolls the move back instead of reporting recorded true',async()=>{
 const f=fixture({failNotice:true});await assert.rejects(()=>f.store.mutate({actorId:actor,sedeId:4,reservaId:25,body:move()}),e=>e.code==='MOVE_NOTICE_UNAVAILABLE'&&e.status===503);
 assert.equal(f.journal,null);assert.equal(f.calls.some(x=>x.sql==='rollback'),true);
});

test('operation replay is actor/reservation bound and cannot reuse another actor receipt or add a notice',async()=>{
 const f=fixture();const moved=move();const first=await f.store.mutate({actorId:actor,sedeId:4,reservaId:25,body:moved});
 f.oldReceipt={actor_id:'00000000-0000-4000-8000-000000000099',sede_id:4,reserva_id:25,payload:normalizeClubReservaAction(moved),result:first.result};
 f.receipt=first.result;
 await assert.rejects(()=>f.store.mutate({actorId:actor,sedeId:4,reservaId:25,body:moved}),e=>e.code==='RESERVATION_OPERATION_CONFLICT'&&e.status===409);
 assert.equal(f.calls.filter(x=>x.sql.startsWith('insert into public.notificaciones')).length,1);
});
