import{createHash}from'node:crypto';
import{DateTime,IANAZone}from'luxon';
import{canAdministerSedeAlta}from'./sedeAltaLifecycle.js';
import{assertQaRuntime,createQaGuardedPool,qaGuardRequired}from'./sedeQaRuntimeGuard.js';
import{appendSedeOperationAudit,auditSummary,sedeOperationAuditEnabled}from'./sedeOperationAudit.js';
const fail=(status,code)=>Object.assign(Error(code),{status,code});
const uuid=v=>typeof v==='string'&&/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(v);
const tokenValid=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{16,256}$/.test(v);
function normalizeBody(body){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['request_id','expected_version','expected_attendance_id'].includes(k))||!uuid(body.request_id)||typeof body.expected_version!=='string'||!/^\d{1,10}$/.test(body.expected_version)||!Object.hasOwn(body,'expected_attendance_id')||body.expected_attendance_id!==null&&!uuid(body.expected_attendance_id))throw fail(400,'CHECKIN_INPUT_INVALID');
 return{request_id:body.request_id,expected_version:body.expected_version,expected_attendance_id:body.expected_attendance_id};
}
async function latestAttendance(client,row){
 const previous=(await client.query("select operation_id,payload,created_at from public.club_reserva_operaciones_qa where sede_id=$1 and reserva_id=$2 and action='asistencia' order by created_at desc,operation_id desc limit 1",[row.sede_id,row.id])).rows[0];
 if(previous){if(typeof previous.payload?.came!=='boolean')throw fail(503,'CHECKIN_ATTENDANCE_UNAVAILABLE');return{came:previous.payload.came,operation_id:previous.operation_id,source:previous.payload.source==='qr_checkin'?'qr_checkin':'club_admin'};}
 return row.checkin_realizado?{came:true,operation_id:null,source:'legacy_checkin'}:null;
}
function eligibility(row,attendance,today,staff){
 if(String(row.estado).toLowerCase()!=='confirmada')return'CHECKIN_STATE_UNAVAILABLE';
 if(row.booking_date!==today)return'CHECKIN_BOOKING_DAY_REQUIRED';
 if(attendance?.came===true)return'CHECKIN_ALREADY_RECORDED';
 if(!staff&&row.checkin_realizado)return'CHECKIN_ALREADY_RECORDED';
 return null;
}
function safeDto(context){const{row,venue,attendance,now,staff}=context;const today=DateTime.fromJSDate(now,{zone:venue.timezone}).toISODate();const reason=eligibility(row,attendance,today,staff);return{qa_only:true,reserva:{id:Number(row.id),sede_id:Number(row.sede_id),sede:venue.nombre,fecha:row.booking_date,hora:String(row.hora_inicio||row.hora||'').slice(0,5),estado:row.estado,version:row.version,checkin_realizado:Boolean(row.checkin_realizado)},attendance,timezone:venue.timezone,actor_scope:staff?'venue_staff':'owner',can_confirm:reason===null,reason};}
function translated(error){return error.status?error:fail(['40001','40P01','55P03','23505'].includes(error.code)?409:503,['40001','40P01','55P03','23505'].includes(error.code)?'CHECKIN_RETRY_REQUIRED':'CHECKIN_UNAVAILABLE');}
/** The core is exported for isolated real-PG tests; production mounts only the strictly guarded factory. */
export function createReservaCheckinStore(pool,{env=process.env}={}){
 async function withContext(actorId,token,write,action){
  if(!uuid(actorId))throw fail(401,'UNAUTHORIZED');if(!tokenValid(token))throw fail(404,'CHECKIN_NOT_FOUND');
  const c=await pool.connect();try{await c.query('begin');await c.query("set local lock_timeout='2s'");await c.query("set local statement_timeout='5s'");
   const matches=(await c.query('select id,sede_id,user_id from public.reservas where qr_token=$1 limit 2',[token])).rows;if(matches.length>1)throw fail(409,'CHECKIN_TOKEN_AMBIGUOUS');const peek=matches[0];if(!peek||!peek.sede_id)throw fail(404,'CHECKIN_NOT_FOUND');
   const roles=(await c.query('select role,sede_id from public.user_roles where user_id=$1 for share',[actorId])).rows;
   const staff=roles.some(r=>r.role==='super_admin'||r.role==='admin_club'&&Number(r.sede_id)===Number(peek.sede_id));
   const role=roles.find(r=>r.role==='super_admin'||r.role==='admin_club'&&Number(r.sede_id)===Number(peek.sede_id))?.role??null;
   if(!staff&&String(peek.user_id)!==actorId)throw fail(403,'CHECKIN_FORBIDDEN');
   // Same lock order as the existing club attendance writer; never wait on its global admission lock.
   if(write){const lock=(await c.query("select pg_try_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0)) as ok")).rows[0];if(!lock?.ok)throw fail(409,'CHECKIN_RETRY_REQUIRED');}
   const venue=(await c.query(`select id,nombre,timezone,es_prueba,alta_estado,provisoria_hasta,tipo_sede,licencia_activa from public.sedes where id=$1 ${write?'for update':'for share'}`,[peek.sede_id])).rows[0];
   const nowValue=(await c.query('select clock_timestamp() as now')).rows[0]?.now;const now=new Date(nowValue);
   if(nowValue==null||!Number.isFinite(now.getTime())||!venue||!IANAZone.isValidZone(venue.timezone))throw fail(503,'CHECKIN_CLOCK_UNAVAILABLE');
   if(venue.es_prueba!==true)throw fail(403,'CHECKIN_QA_FIXTURE_REQUIRED');
   if(!canAdministerSedeAlta(venue,{now}))throw fail(409,'CHECKIN_VENUE_UNAVAILABLE');
   const row=(await c.query(`select r.*,r.fecha::date::text as booking_date,xmin::text as version from public.reservas r where id=$1 and sede_id=$2 and qr_token=$3 ${write?'for update':'for share'}`,[peek.id,peek.sede_id,token])).rows[0];if(!row)throw fail(404,'CHECKIN_NOT_FOUND');if(!staff&&String(row.user_id)!==actorId)throw fail(403,'CHECKIN_FORBIDDEN');
   const attendance=await latestAttendance(c,row);const context={row,venue,attendance,now,staff,role,actorId,sedeId:peek.sede_id};const result=await action(c,context);await c.query('commit');return result;
  }catch(error){await c.query('rollback');throw translated(error);}finally{c.release();}
 }
 return{
  read({actorId,token}){return withContext(actorId,token,false,async(_c,context)=>safeDto(context));},
  async confirm({actorId,token,body,actorName=null}){const input=normalizeBody(body);const fingerprint=createHash('sha256').update(JSON.stringify({expected_version:input.expected_version,expected_attendance_id:input.expected_attendance_id})).digest('hex');const auditRequested=sedeOperationAuditEnabled(env);
   return withContext(actorId,token,true,async(c,context)=>{const{row,attendance,now}=context;
    const previous=(await c.query('select actor_id,sede_id,reserva_id,action,payload,result from public.club_reserva_operaciones_qa where operation_id=$1',[input.request_id])).rows[0];
    if(previous){if(String(previous.actor_id)!==actorId||Number(previous.sede_id)!==Number(row.sede_id)||Number(previous.reserva_id)!==Number(row.id)||previous.action!=='asistencia'||previous.payload?.source!=='qr_checkin'||previous.payload?.request_fingerprint!==fingerprint)throw fail(409,'CHECKIN_REQUEST_CONFLICT');return{qa_only:true,replayed:true,result:previous.result};}
    if(row.version!==input.expected_version||(attendance?.operation_id??null)!==input.expected_attendance_id)throw fail(409,'CHECKIN_VERSION_CONFLICT');
    const current=safeDto(context);if(!current.can_confirm)throw fail(409,current.reason);
    const updated=(await c.query('update public.reservas set checkin_realizado=true,checkin_at=coalesce(checkin_at,$2) where id=$1 returning xmin::text as version',[row.id,now])).rows[0];
    const result={reserva_id:Number(row.id),version:updated.version,attendance:{came:true,operation_id:input.request_id,source:'qr_checkin'},recorded_at:now.toISOString()};
    const payload={came:true,source:'qr_checkin',request_fingerprint:fingerprint,expected_version:input.expected_version,expected_attendance_id:input.expected_attendance_id};
    await c.query("insert into public.club_reserva_operaciones_qa(operation_id,actor_id,sede_id,reserva_id,action,payload,result) values($1,$2,$3,$4,'asistencia',$5::jsonb,$6::jsonb)",[input.request_id,actorId,row.sede_id,row.id,JSON.stringify(payload),JSON.stringify(result)]);
    if(auditRequested&&context.staff){await appendSedeOperationAudit(c,{sedeId:context.sedeId,actor:{id:actorId,name:typeof actorName==='string'&&actorName.trim()?actorName.trim().slice(0,200):null,rol:context.role},accion:'club_reserva:asistencia',resumen:auditSummary('club_reserva:asistencia',[]),revision:null});}
    return{qa_only:true,replayed:false,result};
   });
  },
 };
}
export function createQaReservaCheckinStore({pool,runtime,env=process.env}){if(!qaGuardRequired(runtime,env))return null;const store=createReservaCheckinStore(createQaGuardedPool(pool,{runtime,env}),{env});return Object.fromEntries(Object.entries(store).map(([key,fn])=>[key,(...args)=>{assertQaRuntime(runtime,env);return fn(...args);} ]));}
