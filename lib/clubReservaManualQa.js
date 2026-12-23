import {createHash} from 'node:crypto';
import {DateTime} from 'luxon';
import {quoteReservaPrice} from './pricing/quoteReservaPrice.js';
import {canAdministerSedeAlta} from './sedeAltaLifecycle.js';
import {buildSedeCourtCatalog} from './sedeCourtCatalog.js';
import {generarIniciosMinutosSlotReserva,horaAMinutos,minutosAHoraReserva} from './reservaSlotsHorarios.js';
import {BLOCKING_RESERVA_ESTADOS,isCourtBlocked,classifyReservaWriteError} from '../routes/partidos.js';
import {assertJugadorNoSuspendidoPg} from '../routes/reputacion.js';
import {buildPeriodoKey} from './membresiasDomain.js';
import {appendSedeOperationAudit,auditSummary,sedeOperationAuditEnabled} from './sedeOperationAudit.js';
const fail=(status,code,extra={})=>Object.assign(Error(code),{status,code,...extra});
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
export function normalizeClubReservaManual(body){
 const allowed=['request_id','cancha_id','fecha','hora','duracion_minutos','cliente','expected_total','cobro'];
 if(!body||Object.keys(body).some(k=>!allowed.includes(k))||!uuid(body.request_id)||!Number.isSafeInteger(body.cancha_id)||body.cancha_id<1||!/^\d{4}-\d{2}-\d{2}$/.test(body.fecha||'')||!/^([01]\d|2[0-3]):[0-5]\d$/.test(body.hora||'')||!Number.isSafeInteger(body.duracion_minutos)||body.duracion_minutos<15||body.duracion_minutos>240||!Number.isSafeInteger(body.expected_total)||body.expected_total<0)throw fail(400,'MANUAL_RESERVA_INVALID');
 const target=body.cliente;
 if(!target||typeof target!=='object'||Array.isArray(target))throw fail(400,'MANUAL_CLIENT_INVALID');
 let cliente;
 if(target.tipo==='jugador'){
  if(!uuid(target.user_id)||Object.keys(target).some(k=>!['tipo','user_id'].includes(k)))throw fail(400,'MANUAL_PLAYER_INVALID');
  cliente={tipo:'jugador',user_id:target.user_id};
 }else if(target.tipo==='invitado'){
  if(Object.keys(target).some(k=>!['tipo','nombre','email','telefono'].includes(k)))throw fail(400,'MANUAL_GUEST_INVALID');
  const nombre=String(target.nombre||'').trim(),email=String(target.email||'').trim().toLowerCase(),telefono=String(target.telefono||'').trim();
  if(nombre.length<2||nombre.length>120||email.length>254||email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||telefono.length>40)throw fail(400,'MANUAL_GUEST_INVALID');
  cliente={tipo:'invitado',nombre,email,telefono};
 }else throw fail(400,'MANUAL_CLIENT_INVALID');
 const cobro=body.cobro||{estado:'pendiente'};
 if(!cobro||typeof cobro!=='object'||Array.isArray(cobro)||Object.keys(cobro).some(k=>!['estado','medio'].includes(k))||!['pendiente','pagada'].includes(cobro.estado)||cobro.estado==='pagada'&&!['efectivo','transferencia','debito','credito'].includes(cobro.medio)||cobro.estado==='pendiente'&&cobro.medio!=null)throw fail(400,'MANUAL_PAYMENT_INVALID');
 return {request_id:body.request_id,cancha_id:body.cancha_id,fecha:body.fecha,hora:body.hora,duracion_minutos:body.duracion_minutos,cliente,expected_total:body.expected_total,cobro:cobro.estado==='pagada'?{estado:'pagada',medio:cobro.medio}:{estado:'pendiente'}};
}
export function createClubReservaManualStore({pool,db,quotePrice=quoteReservaPrice,courtBlocked=isCourtBlocked,checkSuspension=assertJugadorNoSuspendidoPg,env=process.env}){
 return {async create(actor,sedeId,raw,actorName=null){
  if(!uuid(actor)||!Number.isSafeInteger(sedeId)||sedeId<1)throw fail(400,'MANUAL_SCOPE_INVALID');
  const body=normalizeClubReservaManual(raw),fingerprint=createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const auditRequested=sedeOperationAuditEnabled(env);
  const c=await pool.connect();
  try{
   await c.query('begin');await c.query("set local lock_timeout='2s'");await c.query("set local statement_timeout='5s'");
   const roles=(await c.query('select role,sede_id from public.user_roles where user_id=$1 for share',[actor])).rows;
   if(!roles.some(r=>r.role==='super_admin'||r.role==='admin_club'&&Number(r.sede_id)===sedeId))throw fail(403,'MANUAL_FORBIDDEN');
   const role=roles.find(r=>r.role==='super_admin'||r.role==='admin_club'&&Number(r.sede_id)===sedeId)?.role??null;
   const replay=async()=>{
    const old=(await c.query('select actor_id,sede_id,action,payload,result from public.club_reserva_operaciones_qa where operation_id=$1',[body.request_id])).rows[0];
    if(!old)return null;
    if(old.actor_id!==actor||Number(old.sede_id)!==sedeId||old.action!=='crear'||old.payload?.fingerprint!==fingerprint)throw fail(409,'MANUAL_IDEMPOTENCY_CONFLICT');
    return {...old.result,idempotent:true};
   };
   const old=await replay();if(old){await c.query('commit');return old;}
   // Reuse the established cross-occupancy serialization key. Try-lock cannot
   // wait in a legacy row→advisory cycle; return a clean retryable conflict.
   const locked=(await c.query("select pg_try_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0)) as ok")).rows[0];
   if(!locked?.ok)throw fail(409,'MANUAL_AGENDA_BUSY');
   const sede=(await c.query('select id,nombre,cantidad_canchas,timezone,moneda,horario_apertura,horario_cierre,franjas_horarias,alta_estado,provisoria_hasta,tipo_sede,licencia_activa from public.sedes where id=$1 for update',[sedeId])).rows[0];
   if(!sede)throw fail(404,'MANUAL_SEDE_NOT_FOUND');
   const now=(await c.query('select clock_timestamp() as now')).rows[0]?.now;
   if(!now||!canAdministerSedeAlta(sede,{now:new Date(now)})||sede.tipo_sede==='torneo')throw fail(409,'MANUAL_SEDE_UNAVAILABLE');
   const afterLock=await replay();if(afterLock){await c.query('commit');return afterLock;}
   const courts=(await c.query('select id,sede_id,nombre,deporte,estado,orden from public.canchas where sede_id=$1 order by id for update',[sedeId])).rows;
   const court=buildSedeCourtCatalog(sede,courts).canchas_activas.find(row=>Number(row.id)===body.cancha_id);
   if(!court)throw fail(409,'MANUAL_COURT_UNAVAILABLE');
   const durationRows=(await c.query('select id,duracion_minutos,precio,activo,deporte from public.sedes_duraciones where sede_id=$1 order by id for share',[sedeId])).rows;
   const matching=durationRows.filter(row=>Number(row.duracion_minutos)===body.duracion_minutos),specific=matching.filter(row=>row.deporte===court.deporte),effective=specific.length?specific:matching.filter(row=>row.deporte==null);
   if(effective.length!==1||effective[0].activo!==true)throw fail(409,'MANUAL_DURATION_UNAVAILABLE');
   const settings=(await c.query('select sede_id,revision,settings from public.sedes_mi_sede_settings where sede_id=$1 for share',[sedeId])).rows[0];
   if(body.cobro.estado==='pagada'&&(!(settings?.settings?.cobros_en_sede?.activo===true)||!Array.isArray(settings.settings.cobros_en_sede.medios)||!settings.settings.cobros_en_sede.medios.includes(body.cobro.medio)))throw fail(409,'MANUAL_PAYMENT_METHOD_UNAVAILABLE');
   await c.query('select id from public.franjas_precio where sede_id=$1 for share',[sedeId]);
   await c.query('select sede_id from public.surge_config where sede_id=$1 for share',[sedeId]);
   const slot=DateTime.fromISO(`${body.fecha}T${body.hora}`,{zone:sede.timezone||'America/Argentina/Buenos_Aires'});
   if(!slot.isValid||slot.toFormat('yyyy-MM-dd HH:mm')!==`${body.fecha} ${body.hora}`||slot.toMillis()<=new Date(now).getTime()||!generarIniciosMinutosSlotReserva(sede,body.fecha,body.duracion_minutos).includes(horaAMinutos(body.hora)))throw fail(400,'MANUAL_SLOT_INVALID');
   let target={user_id:null,nombre:body.cliente.nombre,email:body.cliente.email,telefono:body.cliente.telefono};
   if(body.cliente.tipo==='jugador'){
    target=(await c.query(`select u.id user_id,coalesce(nullif(trim(p.nombre||' '||coalesce(p.apellido,'')),''),u.email) nombre,u.email,coalesce(p.telefono,'') telefono
     from auth.users u join public.jugadores_perfil p on p.user_id=u.id where u.id=$1 and u.deleted_at is null for share of u,p`,[body.cliente.user_id])).rows[0];
    if(!target)throw fail(404,'MANUAL_PLAYER_NOT_FOUND');
    if((await checkSuspension(c,target.user_id)).suspendido)throw fail(403,'MANUAL_PLAYER_SUSPENDED');
    await c.query('select id from public.membresias_sede where user_id=$1 and sede_id=$2 order by id for update',[target.user_id,sedeId]);
    await c.query('select p.id from public.membresia_planes p join public.membresias_sede m on m.plan_id=p.id where m.user_id=$1 and m.sede_id=$2 order by p.id for share of p',[target.user_id,sedeId]);
   }
   const rows=(await c.query('select fecha,hora,hora_inicio,hora_fin,duracion_minutos from public.reservas where sede_id=$1 and cancha=$2 and fecha=any($3::text[]) and estado=any($4::text[])',[sedeId,court.numero,[body.fecha,slot.minus({days:1}).toISODate(),slot.plus({days:1}).toISODate()],BLOCKING_RESERVA_ESTADOS])).rows;
   const start=slot.toMillis(),end=slot.plus({minutes:body.duracion_minutos}).toMillis();
   const overlaps=rows.some(row=>{const h=String(row.hora_inicio||row.hora||'').slice(0,5),other=DateTime.fromISO(`${row.fecha}T${h}`,{zone:sede.timezone||'America/Argentina/Buenos_Aires'}),otherEnd=other.plus({minutes:Number(row.duracion_minutos)||90});return other.isValid&&start<otherEnd.toMillis()&&other.toMillis()<end;});
   if(overlaps||await courtBlocked(db,{sedeNombre:sede.nombre,sedeId,fecha:body.fecha,hora:body.hora,cancha:String(court.numero),duracionMinutos:body.duracion_minutos}))throw fail(409,'MANUAL_SLOT_OCCUPIED');
   // V2 currently fails closed before dynamic-history writes; membership
   // resolution is explicitly read-only. Never call a payment/provider here.
   const quote=await quotePrice(db,{sedeId,deporte:court.deporte,duracionMinutos:body.duracion_minutos,fecha:body.fecha,hora:body.hora,extras:[],priceContractVersion:2,readOnlyMembership:true,userId:target.user_id,email:target.user_id?target.email:null});
   if(!Number.isSafeInteger(quote.total)||quote.total<0||quote.pricing_snapshot?.deporte!==court.deporte||quote.pricing_snapshot?.duracion_minutos!==body.duracion_minutos)throw fail(503,'MANUAL_QUOTE_UNAVAILABLE');
   if(quote.total!==body.expected_total)throw fail(409,'MANUAL_PRICE_CHANGED',{quote:{total:quote.total,moneda:quote.moneda}});
   const manualPolicy=settings?.settings?.cobros_en_sede;
   const snapshot={...quote.pricing_snapshot};
   if(manualPolicy?.activo===true){
    if(!Array.isArray(manualPolicy.medios)||manualPolicy.medios.some(value=>!['efectivo','transferencia','debito','credito'].includes(value)))throw fail(503,'MANUAL_PAYMENT_CONFIG_INVALID');
    snapshot.pago_en_sede={medios:[...manualPolicy.medios],revision:settings.revision};
   }
   const horaFin=minutosAHoraReserva(horaAMinutos(body.hora)+body.duracion_minutos);
   const row=(await c.query(`insert into public.reservas(sede,sede_id,fecha,hora,hora_inicio,hora_fin,cancha,cancha_id,nombre,email,telefono,whatsapp,nivel,precio,precio_esperado,moneda,pricing_snapshot,payment_provider,estado,pago_estado,monto_pagado,duracion_minutos,user_id,deporte)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,'', $12,$12,$13,$14::jsonb,null,'confirmada',$15,$19,$16,$17,$18)
    returning id,sede_id,cancha_id,cancha,fecha,hora_inicio,hora_fin,duracion_minutos,deporte,estado,pago_estado,monto_pagado,precio,moneda,xmin::text version`,[sede.nombre,sedeId,body.fecha,`${body.hora} - ${horaFin}`,body.hora,horaFin,court.numero,body.cancha_id,target.nombre,target.email||'',target.telefono||'',quote.total,quote.moneda,JSON.stringify(snapshot),quote.total===0?'no_aplica':body.cobro.estado==='pagada'?'pagado':'pendiente',body.duracion_minutos,target.user_id,court.deporte,body.cobro.estado==='pagada'?quote.total:0])).rows[0];
   if(!row)throw fail(503,'MANUAL_CREATE_UNCONFIRMED');
   if(quote.membresia?.reserva_incluida){
    if(!target.user_id)throw fail(503,'MANUAL_GUEST_MEMBERSHIP_FORBIDDEN');
    const member=(await c.query('select * from public.membresias_sede where id=$1 and user_id=$2 and sede_id=$3 for update',[quote.membresia.membresia_id,target.user_id,sedeId])).rows[0];
    if(!member)throw fail(409,'MANUAL_MEMBERSHIP_CHANGED');
    await c.query("insert into public.membresia_usos_reserva(membresia_id,user_id,sede_id,reserva_id,periodo_key,beneficio,detalle) values($1,$2,$3,$4,$5,'reservas_incluidas_por_periodo',$6::jsonb)",[member.id,target.user_id,sedeId,row.id,buildPeriodoKey(member,new Date(now)),JSON.stringify({source:'club_manual_qa'})]);
   }
   const result={qa_only:true,idempotent:false,reserva:row,...(quote.total>0&&body.cobro.estado==='pagada'?{recorded_payment_method:body.cobro.medio}:{})};
   await c.query("insert into public.club_reserva_operaciones_qa(operation_id,actor_id,sede_id,reserva_id,action,payload,result) values($1,$2,$3,$4,'crear',$5::jsonb,$6::jsonb)",[body.request_id,actor,sedeId,row.id,JSON.stringify({fingerprint,...(quote.total>0&&body.cobro.estado==='pagada'?{medio:body.cobro.medio}:{})}),JSON.stringify(result)]);
   if(auditRequested){await appendSedeOperationAudit(c,{sedeId,actor:{id:actor,name:typeof actorName==='string'&&actorName.trim()?actorName.trim().slice(0,200):null,rol:role},accion:'club_reserva:create',resumen:auditSummary('club_reserva:create',[]),revision:null});}
   await c.query('commit');return result;
  }catch(error){await c.query('rollback');if(['40P01','55P03','57014'].includes(error.code))throw fail(409,'MANUAL_AGENDA_BUSY');const classified=classifyReservaWriteError(error);if(classified&&!error.status)throw fail(classified.status,'MANUAL_SLOT_UNAVAILABLE');throw error;}finally{c.release();}
 }};
}
