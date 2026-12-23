import {encodeNotificationLinkPayload} from '../utils/notificacionesMetadata.js';
import {resolveReservaCourtIdentity} from './reservaCourtIdentity.js';
import {normalizeSlotInicio} from '../src/pricing/slotInicio.js';
import {DateTime} from 'luxon';
import {canAdministerSedeAlta} from './sedeAltaLifecycle.js';
import {estaAbiertoParaReserva} from './reservaHorarioSede.js';
import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from './sedeQaRuntimeGuard.js';
import {appendSedeOperationAudit,auditSummary,sedeOperationAuditEnabled} from './sedeOperationAudit.js';
const fail=(status,code)=>Object.assign(Error(code),{status,code});
const uuid=v=>typeof v==='string'&&/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const methods=['efectivo','transferencia','debito','credito','otro'];
const fields=['id','sede_id','cancha','cancha_id','fecha','hora','hora_inicio','hora_fin','duracion_minutos','nombre','telefono','estado','pago_estado','precio','moneda','monto_pagado','payment_provider','deporte','whatsapp'];
const dto=row=>({...Object.fromEntries(fields.map(k=>[k,row[k]??null])),version:row.version});
const manualRow=(row,created)=>row.payment_provider==='manual'||['pendiente_pago_manual','pendiente_pago_efectivo'].includes(row.estado)||created;
const onlineRow=row=>Boolean(row.mp_payment_id||row.mp_preference_id||row.stripe_payment_intent_id||row.stripe_checkout_session_id);
const attendanceEditable=row=>!['cancelada','cancelado','rechazada','rechazado'].includes(String(row.estado||'').trim().toLowerCase());
const closed=row=>['cancelada','cancelado','finalizada','finalizado','terminado'].includes(String(row.estado).toLowerCase());
export function normalizeClubReservaAction(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||!['cobrar','mover','cancelar','asistencia'].includes(raw.action)||!uuid(raw.request_id)||typeof raw.expected_version!=='string'||!/^\d{1,10}$/.test(raw.expected_version))throw fail(400,'RESERVATION_ACTION_INVALID');
 const allowed={cobrar:['medio'],mover:['fecha','hora','cancha_id','notify_player'],cancelar:['motivo'],asistencia:['came','expected_attendance_id']}[raw.action];
 if(Object.keys(raw).some(k=>!['action','request_id','expected_version',...allowed].includes(k)))throw fail(400,'RESERVATION_ACTION_FIELDS_INVALID');
 const out={action:raw.action,request_id:raw.request_id,expected_version:raw.expected_version};
 if(raw.action==='cobrar'){if(!methods.includes(raw.medio))throw fail(400,'PAYMENT_METHOD_INVALID');out.medio=raw.medio;}
 if(raw.action==='cancelar'){if(typeof raw.motivo!=='string'||!raw.motivo.trim()||raw.motivo.trim().length>200)throw fail(400,'CANCELLATION_REASON_REQUIRED');out.motivo=raw.motivo.trim();}
 if(raw.action==='asistencia'){if(typeof raw.came!=='boolean'||!Object.hasOwn(raw,'expected_attendance_id')||raw.expected_attendance_id!==null&&!uuid(raw.expected_attendance_id))throw fail(400,'ATTENDANCE_ACTION_INVALID');out.came=raw.came;out.expected_attendance_id=raw.expected_attendance_id;}
 if(raw.action==='mover'){if(typeof raw.fecha!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(raw.fecha)||!DateTime.fromISO(raw.fecha,{zone:'UTC'}).isValid||!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw.hora||'')||!positive(raw.cancha_id))throw fail(400,'RESERVATION_SLOT_INVALID');if(Object.hasOwn(raw,'notify_player')&&typeof raw.notify_player!=='boolean')throw fail(400,'RESERVATION_NOTIFY_PLAYER_INVALID');Object.assign(out,{fecha:raw.fecha,hora:raw.hora,cancha_id:raw.cancha_id});if(Object.hasOwn(raw,'notify_player'))out.notify_player=raw.notify_player;}
 return out;
}
async function latestCancellationNotice(c,sedeId,reservaId){return(await c.query("select result->'notice' as notice from public.club_reserva_operaciones_qa where sede_id=$1 and reserva_id=$2 and action='cancelar' order by created_at desc,operation_id desc limit 1",[sedeId,reservaId])).rows[0]?.notice??null;}
async function registerCancellationNotice(c,row,venue,action){
 const base={channel:'in_app',human_read:'NOT_VERIFIED'};
 if(row.user_id==null)return {...base,recorded:false,reason:'NO_USER_ID'};
 if(!uuid(row.user_id))throw fail(503,'CANCELLATION_NOTICE_UNAVAILABLE');
 const link=encodeNotificationLinkPayload({original_link:'/mi-perfil',reserva_id:Number(row.id),sede_id:Number(venue.id),operation_id:action.request_id,dedupe_key:`club-cancel:${venue.id}:${row.id}:${action.request_id}`});
 try{const notification=(await c.query("insert into public.notificaciones(user_id,tipo,titulo,mensaje,leida,link) values($1,$2,$3,$4,false,$5) returning id",[row.user_id,'reserva_cancelada','Reserva cancelada',`La sede ${venue.nombre} canceló tu reserva del ${String(row.fecha).slice(0,10)} a las ${String(row.hora_inicio||row.hora).slice(0,5)}. Motivo: ${action.motivo}`,link])).rows[0];if(notification?.id==null)throw Error('missing receipt');return{...base,recorded:true,notification_id:String(notification.id)};}catch{throw fail(503,'CANCELLATION_NOTICE_UNAVAILABLE');}
}
/** Readback for the last move receipt (recorded true only after an actual insert). */
async function latestMoveNotice(c,sedeId,reservaId){return(await c.query("select result->'move_notice' as notice from public.club_reserva_operaciones_qa where sede_id=$1 and reserva_id=$2 and action='mover' order by created_at desc,operation_id desc limit 1",[sedeId,reservaId])).rows[0]?.notice??null;}
function notifyPlayerRequested(action,row){const linked=uuid(row?.user_id);return Object.hasOwn(action,'notify_player')?action.notify_player===true:linked;}
async function registerMoveNotice(c,row,venue,action,requested){
 const base={channel:'in_app',requested:Boolean(requested),human_read:'NOT_VERIFIED'};
 if(row.user_id==null)return{...base,recorded:false,reason:'NO_USER_ID'};
 if(!requested)return{...base,recorded:false,reason:'OPT_OUT'};
 if(!uuid(row.user_id))throw fail(503,'MOVE_NOTICE_UNAVAILABLE');
 const oldDate=String(row.fecha||'').slice(0,10),oldTime=String(row.hora_inicio||row.hora||'').slice(0,5);
 const newDate=String(action.fecha||'').slice(0,10),newTime=String(action.hora||'').slice(0,5);
 const link=encodeNotificationLinkPayload({original_link:'/mi-perfil',reserva_id:Number(row.id),sede_id:Number(venue.id),operation_id:action.request_id,dedupe_key:`club-move:${venue.id}:${row.id}:${action.request_id}`});
 const message=`La sede ${venue.nombre} movió tu reserva del ${oldDate} a las ${oldTime} al ${newDate} a las ${newTime}.`;
 try{const notification=(await c.query("insert into public.notificaciones(user_id,tipo,titulo,mensaje,leida,link) values($1,$2,$3,$4,false,$5) returning id",[row.user_id,'reserva_modificada','Reserva modificada',message,link])).rows[0];if(notification?.id==null)throw Error('missing receipt');return{...base,recorded:true,notification_id:String(notification.id)};}catch{throw fail(503,'MOVE_NOTICE_UNAVAILABLE');}
}
async function latestAttendance(c,sedeId,reservaId){const r=(await c.query("select operation_id,payload,created_at from public.club_reserva_operaciones_qa where sede_id=$1 and reserva_id=$2 and action='asistencia' order by created_at desc,operation_id desc limit 1",[sedeId,reservaId])).rows[0];if(!r)return null;if(typeof r.payload?.came!=='boolean')throw fail(503,'ATTENDANCE_UNAVAILABLE');return{came:r.payload.came,operation_id:r.operation_id,recorded_at:r.created_at,source:r.payload?.source==='qr_checkin'?'qr_checkin':'club_admin'};}
async function collectionMethods(c,row,sedeId){const snapshot=row.pricing_snapshot?.pago_en_sede?.medios;const current=snapshot==null?(await c.query("select settings->'cobros_en_sede'->'medios' as medios from public.sedes_mi_sede_settings where sede_id=$1",[sedeId])).rows[0]?.medios:snapshot;return [...new Set([...(Array.isArray(current)?current.filter(v=>methods.includes(v)):[]),'otro'])];}
async function scope(c,actor,sedeId,write){
 if(!uuid(actor)||!positive(sedeId))throw fail(400,'RESERVATION_SCOPE_INVALID');
 const roles=(await c.query('select role,sede_id from public.user_roles where user_id=$1 for share',[actor])).rows;
 if(!roles.some(r=>r.role==='super_admin'||r.role==='admin_club'&&Number(r.sede_id)===sedeId))throw fail(403,'RESERVATION_ADMIN_REQUIRED');
 if(write){const locked=(await c.query("select pg_try_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0)) as ok")).rows[0];if(!locked?.ok)throw fail(409,'RESERVATION_RETRY_REQUIRED');}
 const matched=roles.find(r=>r.role==='super_admin'||r.role==='admin_club'&&Number(r.sede_id)===sedeId)||roles[0];
 const venue=(await c.query(`select id,nombre,timezone,horario_apertura,horario_cierre,franjas_horarias,alta_estado,provisoria_hasta,tipo_sede,licencia_activa from public.sedes where id=$1 ${write?'for update':'for share'}`,[sedeId])).rows[0];
 if(!venue)throw fail(404,'SEDE_NOT_FOUND');
 if(write){const value=(await c.query('select clock_timestamp() as now')).rows[0]?.now;if(!(value instanceof Date)&&typeof value!=='string'||!Number.isFinite(new Date(value).getTime()))throw fail(503,'SEDE_CLOCK_UNAVAILABLE');if(!canAdministerSedeAlta(venue,{now:new Date(value)}))throw fail(409,'VENUE_OWNED_ALTA_UNAVAILABLE');}
 return {venue,role:matched?.role??null};
}
function translated(error){if(error.status)return error;return fail(['40001','40P01','55P03','23505','23P01','23514'].includes(error.code)?409:503,['40001','40P01','55P03'].includes(error.code)?'RESERVATION_RETRY_REQUIRED':['23505','23P01','23514'].includes(error.code)?'RESERVATION_SLOT_UNAVAILABLE':'RESERVATION_ACTION_UNAVAILABLE');}
export function createClubReservaActionsStore(pool,{env=process.env}={}){return {
 async read({actorId,sedeId,reservaId}){const c=await pool.connect();try{await c.query('begin');await c.query("set local lock_timeout='2000ms'");await c.query("set local statement_timeout='5000ms'");await scope(c,actorId,sedeId,false);const row=(await c.query('select *,xmin::text as version from public.reservas where id=$1 and sede_id=$2 for share',[reservaId,sedeId])).rows[0];if(!row)throw fail(404,'RESERVATION_NOT_FOUND');const history=(await c.query('select action,payload,created_at from public.club_reserva_operaciones_qa where reserva_id=$1 and sede_id=$2 order by created_at desc,operation_id desc limit 20',[reservaId,sedeId])).rows;const result={qa_only:true,reserva:dto(row),notification_recipient_available:uuid(row.user_id),cancellation_notice:await latestCancellationNotice(c,sedeId,reservaId),move_notice:await latestMoveNotice(c,sedeId,reservaId),attendance:await latestAttendance(c,sedeId,reservaId),historial:history,medios:await collectionMethods(c,row,sedeId),capabilities:{cobrar:!closed(row)&&row.pago_estado!=='pagado'&&Number(row.precio)>0&&!onlineRow(row)&&manualRow(row,Boolean((await c.query("select 1 from public.club_reserva_operaciones_qa where reserva_id=$1 and sede_id=$2 and action='crear' limit 1",[reservaId,sedeId])).rowCount)),mover:!closed(row),cancelar:!closed(row),asistencia:attendanceEditable(row),notify_player:uuid(row.user_id)}};await c.query('commit');return result;}catch(e){await c.query('rollback');throw translated(e)}finally{c.release()}},
 async mutate({actorId,sedeId,reservaId,body,actorName=null}){
 const action=normalizeClubReservaAction(body);if(!positive(reservaId))throw fail(400,'RESERVATION_ID_INVALID');const auditRequested=sedeOperationAuditEnabled(env);const c=await pool.connect();try{
 await c.query('begin');await c.query("set local lock_timeout='2000ms'");await c.query("set local statement_timeout='5000ms'");const {venue,role}=await scope(c,actorId,sedeId,true);
 const oldReceipt=(await c.query('select actor_id,sede_id,reserva_id,payload,result from public.club_reserva_operaciones_qa where operation_id=$1',[action.request_id])).rows[0];
 if(oldReceipt){if(oldReceipt.actor_id!==actorId||Number(oldReceipt.sede_id)!==sedeId||Number(oldReceipt.reserva_id)!==reservaId||JSON.stringify(Object.fromEntries(Object.entries(oldReceipt.payload).sort(([a],[b])=>a.localeCompare(b))))!==JSON.stringify(Object.fromEntries(Object.entries(action).sort(([a],[b])=>a.localeCompare(b)))))throw fail(409,'RESERVATION_OPERATION_CONFLICT');await c.query('commit');return{qa_only:true,replayed:true,result:oldReceipt.result};}
 const courts=(await c.query('select id,sede_id,orden,deporte,estado from public.canchas where sede_id=$1 order by id for update',[sedeId])).rows;
 const row=(await c.query('select *,xmin::text as version from public.reservas where id=$1 and sede_id=$2 for update',[reservaId,sedeId])).rows[0];if(!row)throw fail(404,'RESERVATION_NOT_FOUND');if(row.version!==action.expected_version)throw fail(409,'RESERVATION_VERSION_CONFLICT');if(action.action==='asistencia'?!attendanceEditable(row):closed(row))throw fail(409,'RESERVATION_NOT_EDITABLE');
 let result;let notice;
 if(action.action==='asistencia'){const previous=await latestAttendance(c,sedeId,reservaId);if((previous?.operation_id??null)!==action.expected_attendance_id)throw fail(409,'ATTENDANCE_VERSION_CONFLICT');result=row;}else if(action.action==='cobrar'){
  if(row.pago_estado==='pagado')throw fail(409,'RESERVATION_ALREADY_PAID');
  const created=Boolean((await c.query("select 1 from public.club_reserva_operaciones_qa where reserva_id=$1 and sede_id=$2 and action='crear' limit 1",[reservaId,sedeId])).rowCount);
  if(!manualRow(row,created))throw fail(409,'MANUAL_PAYMENT_REVIEW_REQUIRED');
  if(onlineRow(row))throw fail(409,'PROVIDER_PAYMENT_REVIEW_REQUIRED');
  if(!(await collectionMethods(c,row,sedeId)).includes(action.medio))throw fail(409,'PAYMENT_METHOD_UNAVAILABLE');
  const amount=Number(row.precio);if(!Number.isSafeInteger(amount)||amount<=0)throw fail(409,'NO_PAYMENT_DUE');
  result=(await c.query("update public.reservas set estado='confirmada',pago_estado='pagado',monto_pagado=precio where id=$1 and sede_id=$2 returning *,xmin::text as version",[reservaId,sedeId])).rows[0];
 }else if(action.action==='cancelar'){
  result=(await c.query("update public.reservas set estado='cancelada' where id=$1 and sede_id=$2 returning *,xmin::text as version",[reservaId,sedeId])).rows[0];
  notice=await registerCancellationNotice(c,row,venue,action);
 }else{
  const target=courts.find(r=>Number(r.id)===action.cancha_id);const source=row.cancha_id!=null?courts.find(r=>Number(r.id)===Number(row.cancha_id)):courts.find((r,i)=>(Number(r.orden)||i+1)===Number(row.cancha));
  // Reuse canonical admission against the rows already locked in this transaction.
  // No second unprotected query and no independently invented court-state policy.
  let courtContract;try{courtContract=await resolveReservaCourtIdentity({from:()=>({select:()=>({eq:async()=>({data:courts,error:null})})})},{sede:venue,body:{cancha_id:action.cancha_id}});}catch(error){if(error.status===400)throw fail(409,'RESERVATION_COURT_UNAVAILABLE');throw error;}
  if(!target||!source||target.deporte!==source.deporte)throw fail(409,'RESERVATION_COURT_UNAVAILABLE');
  const duration=Number(row.duracion_minutos);if(!Number.isSafeInteger(duration)||duration<1||!estaAbiertoParaReserva(venue,action.fecha,action.hora,duration))throw fail(409,'RESERVATION_OUTSIDE_VENUE_HOURS');
  const ordinal=courtContract.numero;
  const zone=venue.timezone||'America/Argentina/Buenos_Aires';const instant=normalizeSlotInicio(`${action.fecha}T${action.hora}:00`,zone);if(!instant)throw fail(400,'RESERVATION_SLOT_INVALID');const start=DateTime.fromISO(instant),finish=start.plus({minutes:duration});const end=finish.setZone(zone).toFormat('HH:mm');
  const now=(await c.query('select clock_timestamp() as now')).rows[0]?.now;if(!(now instanceof Date)&&typeof now!=='string'||!Number.isFinite(new Date(now).getTime()))throw fail(503,'SEDE_CLOCK_UNAVAILABLE');if(start.toMillis()<=new Date(now).getTime())throw fail(409,'RESERVATION_SLOT_IN_PAST');
  const rule=(await c.query("select settings->'canchas_visibilidad'->$2 as rule from public.sedes_mi_sede_settings where sede_id=$1",[sedeId,String(target.id)])).rows[0]?.rule;
  if(rule){const lo=DateTime.fromISO(rule.desde,{zone}),hi=DateTime.fromISO(rule.hasta,{zone}).plus({days:1});if(!lo.isValid||!hi.isValid)throw fail(503,'COURT_VISIBILITY_UNAVAILABLE');if(start<hi&&finish>lo)throw fail(409,'RESERVATION_COURT_UNAVAILABLE');}
  const overlap=await c.query("select 1 from public.reservas r where r.id<>$2 and (r.sede_id=$1 or r.sede_id is null and r.sede=$8) and (r.cancha_id=$3 or r.cancha_id is null and r.cancha=$4) and lower(coalesce(r.estado,'')) not in('cancelada','cancelado','rechazada','rechazado') and (substring(r.fecha,1,10)::date+coalesce(nullif(r.hora_inicio,''),substring(r.hora,1,5))::time) at time zone $7 < $6::timestamptz and ((substring(r.fecha,1,10)::date+coalesce(nullif(r.hora_inicio,''),substring(r.hora,1,5))::time) at time zone $7)+r.duracion_minutos*interval '1 minute'> $5::timestamptz limit 1",[sedeId,reservaId,target.id,ordinal,start.toISO(),finish.toISO(),zone,venue.nombre]);if(overlap.rowCount)throw fail(409,'RESERVATION_SLOT_UNAVAILABLE');

  // Retain the original price, money and pricing snapshot. Existing authoritative
  // DB admission triggers enforce overlap/fixtures/date-hidden courts.
  result=(await c.query('update public.reservas set fecha=$3,hora=$4,hora_inicio=$4,hora_fin=$5,cancha=$6,cancha_id=$7 where id=$1 and sede_id=$2 returning *,xmin::text as version',[reservaId,sedeId,action.fecha,action.hora,end,ordinal,action.cancha_id])).rows[0];
  notice=await registerMoveNotice(c,row,venue,action,notifyPlayerRequested(action,row));
 }
 const receipt={...(action.action==='mover'&&notice?{move_notice:notice}:notice?{notice}:{}),...(action.action==='asistencia'?{attendance:{came:action.came,operation_id:action.request_id}}:{}),reserva_id:Number(result.id),version:result.version,action:action.action,estado:result.estado,pago_estado:result.pago_estado,monto_pagado:result.monto_pagado,fecha:result.fecha,hora:result.hora,cancha_id:result.cancha_id};
 await c.query('insert into public.club_reserva_operaciones_qa(operation_id,actor_id,sede_id,reserva_id,action,payload,result) values($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)',[action.request_id,actorId,sedeId,reservaId,action.action,JSON.stringify(action),JSON.stringify(receipt)]);
 if(auditRequested){await appendSedeOperationAudit(c,{sedeId,actor:{id:actorId,name:typeof actorName==='string'&&actorName.trim()?actorName.trim().slice(0,200):null,rol:role},accion:`club_reserva:${action.action}`,resumen:auditSummary(`club_reserva:${action.action}`,[]),revision:null});}
 await c.query('commit');return{qa_only:true,replayed:false,result:receipt};
 }catch(e){await c.query('rollback');throw translated(e)}finally{c.release()}
 }
};}
export function createQaClubReservaActionsStore({pool,runtime,env=process.env}){if(!qaGuardRequired(runtime,env))return null;const store=createClubReservaActionsStore(createQaGuardedPool(pool,{runtime,env}),{env});return Object.fromEntries(Object.entries(store).map(([k,fn])=>[k,(...args)=>{assertQaRuntime(runtime,env);return fn(...args)}]));}
