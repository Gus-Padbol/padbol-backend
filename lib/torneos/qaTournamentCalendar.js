import {createHash} from 'node:crypto';
import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from '../sedeQaRuntimeGuard.js';
import {canAdministerSedeAlta} from '../sedeAltaLifecycle.js';
import {ventanasHorarioSede} from '../reservaHorarioSede.js';
import {sedeOperationAuditEnabled,appendSedeOperationAudit,auditSummary} from '../sedeOperationAudit.js';
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
const date=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;const d=new Date(v+'T12:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v;};
export function normalizeTournamentCalendar(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!['cancha_ids','hora_primer_partido','bloquear_agenda','modo'].includes(k)))throw fail(400,'CALENDAR_FIELDS_INVALID');
 if(!Array.isArray(raw.cancha_ids)||!raw.cancha_ids.length||raw.cancha_ids.length>30||raw.cancha_ids.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(raw.cancha_ids).size!==raw.cancha_ids.length||!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw.hora_primer_partido)||typeof raw.bloquear_agenda!=='boolean'||(raw.modo!==undefined&&!['abierta','relampago'].includes(raw.modo)))throw fail(400,'CALENDAR_SELECTION_REQUIRED');
 return {cancha_ids:[...raw.cancha_ids].sort((a,b)=>a-b),hora_primer_partido:raw.hora_primer_partido,bloquear_agenda:raw.bloquear_agenda,modo:raw.modo||'abierta'};
}
async function scope(c,actor,sede,{write=false,exactRole=false}={}){
 const roles=(await c.query('select role,sede_id from public.user_roles where user_id=$1 for share',[actor])).rows;
 let role;
 if(exactRole){
  if(roles.length!==1)throw fail(403,'CALENDAR_ROLE_AMBIGUOUS');
  role=roles[0];
  if(role.role!=='super_admin'&&!(role.role==='admin_club'&&Number(role.sede_id)===Number(sede)))throw fail(403,'CALENDAR_SCOPE_DENIED');
 }else{
  if(!roles.some(r=>r.role==='super_admin'||r.role==='admin_club'&&Number(r.sede_id)===Number(sede)))throw fail(403,'CALENDAR_SCOPE_DENIED');
  role=roles.find(r=>r.role==='super_admin'||(r.role==='admin_club'&&Number(r.sede_id)===Number(sede)))||roles[0];
 }
 const row=(await c.query(`select * from public.sedes where id=$1 ${write?'for no key update':'for share'}`,[sede])).rows[0];
 const clock=(await c.query('select clock_timestamp() as now')).rows[0];
 if(!row||!clock?.now||!canAdministerSedeAlta(row,{now:new Date(clock.now)}))throw fail(409,'VENUE_UNAVAILABLE');return {venue:row,role:role.role};
}
const insertFields=new Set('nombre continente_sede modalidad_plantel sede_id nivel_torneo tipo_torneo categoria tipo_competencia categoria_edad equipos_por_grupo clasificados_por_grupo mejores_terceros_clasificados estado fecha_inicio fecha_fin cantidad_equipos inscripcion_monto inscripcion_moneda cupos_maximos premios_descripcion fecha_apertura_inscripcion es_multisede created_by deporte formato_equipo es_prueba'.split(' '));
export function createTournamentCalendarStore(pool,{afterCreate=null,env=process.env}={}){
 return {
 async courtBlocks(sede,fecha){if(!Number.isSafeInteger(Number(sede))||!date(fecha))throw fail(400,'CALENDAR_DATE_INVALID');return (await pool.query("select h.court_id,(h.desde-$2::date)*1440 as start_min,(h.hasta+1-$2::date)*1440 as end_min from public.torneo_court_holds_qa h join public.torneos t on t.id=h.torneo_id where h.sede_id=$1 and h.desde<=$2::date+1 and h.hasta>=$2::date and h.bloquear_agenda and t.estado not in('cancelado','finalizado') UNION ALL select c.id as court_id,((r.value->>'desde')::date-$2::date)*1440 as start_min,((r.value->>'hasta')::date+1-$2::date)*1440 as end_min from public.sedes_mi_sede_settings m cross join lateral jsonb_each(coalesce(m.settings->'canchas_visibilidad','{}'::jsonb)) r join public.canchas c on c.id::text=r.key and c.sede_id=m.sede_id where m.sede_id=$1 and (r.value->>'desde')::date<=$2::date+1 and (r.value->>'hasta')::date>=$2::date",[sede,fecha])).rows.map(r=>({court_id:Number(r.court_id),start_min:Number(r.start_min),end_min:Number(r.end_min)}));},
 async blockedCourtIds(sede,fecha){if(!Number.isSafeInteger(Number(sede))||!date(fecha))throw fail(400,'CALENDAR_DATE_INVALID');return (await pool.query("select distinct h.court_id from public.torneo_court_holds_qa h join public.torneos t on t.id=h.torneo_id where h.sede_id=$1 and h.desde<=$2::date and h.hasta>=$2::date and h.bloquear_agenda and t.estado not in('cancelado','finalizado')",[sede,fecha])).rows.map(row=>Number(row.court_id));},
 async context(actor,sede){const c=await pool.connect();try{await c.query('begin');const {venue}=await scope(c,actor,sede);const courts=(await c.query('select id,nombre,deporte,estado,orden from public.canchas where sede_id=$1 order by id',[sede])).rows;
 const torneos=(await c.query("select id,nombre,fecha_inicio,fecha_fin,estado from public.torneos where sede_id=$1 and estado not in('cancelado','finalizado') order by fecha_inicio",[sede])).rows;
 const durations=(await c.query('select id,duracion_minutos,activo,deporte from public.sedes_duraciones where sede_id=$1 order by duracion_minutos,id',[sede])).rows;
 const bloqueos=(await c.query("select h.torneo_id,h.court_id,h.desde::text,h.hasta::text,t.nombre,c.nombre as cancha_nombre from public.torneo_court_holds_qa h join public.torneos t on t.id=h.torneo_id join public.canchas c on c.id=h.court_id where h.sede_id=$1 and h.bloquear_agenda and t.estado not in('cancelado','finalizado') order by h.desde,h.court_id",[sede])).rows.map(r=>({torneoId:Number(r.torneo_id),canchaId:Number(r.court_id),canchaNombre:r.cancha_nombre,nombre:r.nombre,desde:r.desde,hasta:r.hasta}));
 const settings=(await c.query('select settings from public.sedes_mi_sede_settings where sede_id=$1',[sede])).rows[0]?.settings||{};
 const reservas=(await c.query("select fecha,cancha,hora,duracion_minutos,count(*)::int as cantidad from public.reservas where (sede_id=$1 or sede_id is null and sede=$2) and lower(coalesce(estado,'')) not in('cancelada','cancelado') group by fecha,cancha,hora,duracion_minutos",[sede,venue.nombre])).rows;
 await c.query('commit');return {qa_only:true,sede:{id:venue.id,nombre:venue.nombre,timezone:venue.timezone,duracion_reserva_minutos:venue.duracion_reserva_minutos,horario_apertura:venue.horario_apertura,horario_cierre:venue.horario_cierre,franjas_horarias:venue.franjas_horarias,duracionesPredeterminadas:settings.duraciones_predeterminadas||{},canchasVisibilidad:settings.canchas_visibilidad||{}},canchas:courts,torneos,duraciones:durations,reservas,bloqueos};}catch(e){await c.query('rollback');throw e;}finally{c.release();}},
 async read(actor,tid){const c=await pool.connect();try{await c.query('begin');const t=(await c.query('select id,sede_id from public.torneos where id=$1',[tid])).rows[0];if(!t)throw fail(404,'TOURNAMENT_NOT_FOUND');await scope(c,actor,t.sede_id);const row=(await c.query('select cancha_ids,hora_primer_partido,bloquear_agenda,modo,revision,reservas_existentes from public.torneo_calendar_qa where torneo_id=$1',[tid])).rows[0];if(!row)throw fail(404,'CALENDAR_NOT_CONFIGURED');await c.query('commit');return {qa_only:true,torneo_id:tid,...row,hora_primer_partido:String(row.hora_primer_partido).slice(0,5),cancha_ids:row.cancha_ids.map(Number)};}catch(e){await c.query('rollback');throw e;}finally{c.release();}},
 async create({payload,calendar,actorId,idempotencyKey,rawBody={},actorName=null}){
  const normalized=normalizeTournamentCalendar(calendar);
  if(!payload||payload.es_multisede===true||!Number.isSafeInteger(Number(payload.sede_id))||Number(payload.sede_id)<1||payload.created_by!==actorId||payload.estado!=='planificacion'||!date(payload.fecha_inicio)||!date(payload.fecha_fin)||payload.fecha_inicio>payload.fecha_fin||Date.parse(payload.fecha_fin)-Date.parse(payload.fecha_inicio)>13*86400000)throw fail(400,'CALENDAR_TOURNAMENT_INVALID');
  if(typeof idempotencyKey!=='string'||!/^[a-zA-Z0-9_-]{16,100}$/.test(idempotencyKey))throw fail(400,'IDEMPOTENCY_KEY_REQUIRED');
  const fingerprint=createHash('sha256').update(JSON.stringify({payload,calendar:normalized,rawBody})).digest('hex');
  const auditRequested=sedeOperationAuditEnabled(env);
  if(auditRequested&&!pool?.connect)throw fail(503,'QA_AUDIT_POOL_UNAVAILABLE');
  const c=await pool.connect();try{await c.query('begin');const {venue,role}=await scope(c,actorId,payload.sede_id,{write:true,exactRole:auditRequested});
   const courts=(await c.query('select id,nombre,deporte,estado,orden from public.canchas where sede_id=$1 order by id for update',[payload.sede_id])).rows;
   const old=(await c.query('select payload_hash,torneo_id from public.torneo_calendar_operations_qa where sede_id=$1 and actor_id=$2 and idempotency_key=$3',[payload.sede_id,actorId,idempotencyKey])).rows[0];
   if(old){if(old.payload_hash!==fingerprint)throw fail(409,'IDEMPOTENCY_CONFLICT');const row=(await c.query('select * from public.torneos where id=$1',[old.torneo_id])).rows[0];if(!row)throw fail(409,'CREATION_RECEIPT_INVALID');await c.query('commit');return row;}
   const selected=courts.filter(row=>normalized.cancha_ids.includes(Number(row.id)));
   if(selected.length!==normalized.cancha_ids.length||selected.some(row=>['inactiva','inactivo','cerrada','mantenimiento','suspendida'].includes(String(row.estado||'').toLowerCase())||String(row.deporte||'padbol')!==String(payload.deporte||'padbol')))throw fail(409,'CALENDAR_COURTS_UNAVAILABLE');
   const firstMinute=Number(normalized.hora_primer_partido.slice(0,2))*60+Number(normalized.hora_primer_partido.slice(3));
   if(!ventanasHorarioSede(venue,payload.fecha_inicio).some(w=>firstMinute>=w.startMin&&firstMinute<w.endMin))throw fail(409,'FIRST_MATCH_OUTSIDE_VENUE_HOURS');
   let days=0;for(let day=payload.fecha_inicio;day<=payload.fecha_fin;day=new Date(Date.parse(day+'T12:00:00Z')+86400000).toISOString().slice(0,10)){if(ventanasHorarioSede(venue,day).length)days++;}
   if(!days)throw fail(409,'CALENDAR_NO_OPEN_DAYS');
   if(normalized.bloquear_agenda&&(await c.query("select 1 from public.torneo_court_holds_qa h join public.torneos t on t.id=h.torneo_id where h.bloquear_agenda and h.court_id=any($1::bigint[]) and h.desde<=$3::date and h.hasta>=$2::date and t.estado not in('cancelado','finalizado') limit 1",[normalized.cancha_ids,payload.fecha_inicio,payload.fecha_fin])).rowCount)throw fail(409,'CALENDAR_OTHER_TOURNAMENT_OVERLAP');
   if(normalized.bloquear_agenda&&(await c.query("select 1 from public.torneo_partidos_programacion x join public.partidos p on p.id=x.partido_id where x.court_id=any($1::bigint[]) and p.estado not in('cancelado','suspendido') and x.inicio<(($3::date+1)::timestamp AT TIME ZONE $4) and ($2::date::timestamp AT TIME ZONE $4)<x.inicio+x.duration_minutes*interval '1 minute' limit 1",[normalized.cancha_ids,payload.fecha_inicio,payload.fecha_fin,venue.timezone||'America/Argentina/Buenos_Aires'])).rowCount)throw fail(409,'CALENDAR_EXISTING_FIXTURE_CONFLICT');
   const numbers=selected.map(row=>Number(row.orden)||courts.findIndex(x=>String(x.id)===String(row.id))+1);
   const count=(await c.query("select count(*)::int as n from public.reservas where (sede_id=$1 or sede_id is null and sede=$2) and fecha ~ '^\\d{4}-\\d{2}-\\d{2}$' and hora ~ '^\\d{2}:\\d{2}' and ((fecha||' '||substring(hora,1,5))::timestamp AT TIME ZONE $6)<(($4::date+1)::timestamp AT TIME ZONE $6) and ($3::date::timestamp AT TIME ZONE $6)<((fecha||' '||substring(hora,1,5))::timestamp AT TIME ZONE $6)+coalesce(duracion_minutos,90)*interval '1 minute' and cancha=any($5::int[]) and lower(coalesce(estado,'')) not in('cancelada','cancelado')",[payload.sede_id,venue.nombre,payload.fecha_inicio,payload.fecha_fin,numbers,venue.timezone||'America/Argentina/Buenos_Aires'])).rows[0].n;
   const values=Object.entries({...payload,es_prueba:venue.es_prueba===true}).filter(([key,value])=>insertFields.has(key)&&value!==undefined);const row=(await c.query(`insert into public.torneos(${values.map(([key])=>'"'+key+'"').join(',')}) values(${values.map((_,i)=>'$'+(i+1)).join(',')}) returning *`,values.map(([,value])=>value))).rows[0];
   await c.query('insert into public.torneo_calendar_qa(torneo_id,cancha_ids,hora_primer_partido,bloquear_agenda,created_by,reservas_existentes,modo) values($1,$2,$3,$4,$5,$6,$7)',[row.id,normalized.cancha_ids,normalized.hora_primer_partido,normalized.bloquear_agenda,actorId,count,normalized.modo]);
   for(let i=0;i<selected.length;i++)await c.query('insert into public.torneo_court_holds_qa(torneo_id,sede_id,court_id,court_number,desde,hasta,bloquear_agenda) values($1,$2,$3,$4,$5,$6,$7)',[row.id,payload.sede_id,selected[i].id,numbers[i],payload.fecha_inicio,payload.fecha_fin,normalized.bloquear_agenda]);
   if(afterCreate)await afterCreate(c,{torneo:row,payload,calendar:normalized,actorId,rawBody});
   await c.query('insert into public.torneo_calendar_operations_qa(sede_id,actor_id,idempotency_key,payload_hash,torneo_id) values($1,$2,$3,$4,$5)',[payload.sede_id,actorId,idempotencyKey,fingerprint,row.id]);
   if(auditRequested){
    await appendSedeOperationAudit(c,{sedeId:payload.sede_id,actor:{id:actorId,name:typeof actorName==='string'&&actorName.trim()?actorName.trim().slice(0,200):null,rol:role},accion:'tournament:create',resumen:auditSummary('tournament:create',[]),revision:null});
   }
   await c.query('commit');return row;
  }catch(e){await c.query('rollback');throw e;}finally{c.release();}
 }
 };
}
export function createQaTournamentCalendarStore({pool,runtime,env=process.env,afterCreate}){if(!qaGuardRequired(runtime,env))return null;const store=createTournamentCalendarStore(createQaGuardedPool(pool,{runtime,env}),{afterCreate,env});return Object.fromEntries(Object.entries(store).map(([key,fn])=>[key,(...args)=>{assertQaRuntime(runtime,env);return fn(...args);}]))}
