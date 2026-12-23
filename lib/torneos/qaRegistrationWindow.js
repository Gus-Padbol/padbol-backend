import {lockQaFipaTournament} from './qaFipaGate.js';
import {assertTorneosPlayerRuntime,createTorneosPlayerPool,torneosPlayerProductionEnabled} from './torneosPlayerProductionPort.js';
const fail=(status,code)=>Object.assign(new Error(({REGISTRATION_CLOSED:'La inscripción está cerrada.',REGISTRATION_NOT_OPEN:'La inscripción todavía no está abierta.',LIGHTNING_HAS_NO_REGISTRATION:'El relámpago no tiene inscripción abierta.'})[code]||code),{status,code});
const date=value=>{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const d=new Date(value+'T12:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;};
export function normalizeRegistrationWindow(raw,mode='abierta'){
 if(!['abierta','relampago'].includes(mode))throw fail(400,'REGISTRATION_MODE_INVALID');
 if(mode==='relampago'){if(raw!=null)throw fail(400,'LIGHTNING_HAS_NO_REGISTRATION');return null;}
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!['cierre','apertura_auto'].includes(k))||!date(raw.cierre))throw fail(400,'REGISTRATION_CLOSE_REQUIRED');
 let opening=null;if(raw.apertura_auto!=null){const a=raw.apertura_auto;if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).some(k=>!['fecha','hora'].includes(k))||!date(a.fecha)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(a.hora)||a.fecha>raw.cierre)throw fail(400,'REGISTRATION_OPENING_INVALID');opening={fecha:a.fecha,hora:a.hora};}
 return {cierre:raw.cierre,apertura_auto:opening};
}
/** Same transaction as T5 create. No delivery/jobs; server authenticated actor only. */
export async function persistQaRegistrationWindow(client,context){
 const {torneo,actorId,calendar,payload,rawBody}=context,mode=calendar.modo||'abierta';
 const bounds=(await client.query('select fecha_inicio::text as start,(fecha_inicio-1)::text as default_close from public.torneos where id=$1',[torneo.id])).rows[0];
 const raw=normalizeRegistrationWindow(rawBody?.inscripcion_qa===undefined&&mode!=='relampago'?{cierre:bounds?.default_close,apertura_auto:null}:rawBody?.inscripcion_qa,mode);
 const venue=(await client.query('select timezone from public.sedes where id=$1',[torneo.sede_id])).rows[0];const zone=venue?.timezone||'America/Argentina/Buenos_Aires';
 const clock=(await client.query('select clock_timestamp() as now,(clock_timestamp() AT TIME ZONE $1)::date::text as today',[zone])).rows[0];
 const start=bounds?.start;
 if(raw&&(raw.cierre<clock.today||raw.cierre>start))throw fail(400,'REGISTRATION_CLOSE_INVALID');
 let opens=null,closes=null;if(raw){const parsed=(await client.query("select (($1::date+1)::timestamp AT TIME ZONE $4) as closes_at,case when $2::date is null then null else ($2::date+$3::time) AT TIME ZONE $4 end as opens_at,case when $2::date is null then true else (((($2::date+$3::time) AT TIME ZONE $4) AT TIME ZONE $4)=($2::date+$3::time)) end as valid_local",[raw.cierre,raw.apertura_auto?.fecha||null,raw.apertura_auto?.hora||null,zone])).rows[0];if(!parsed.valid_local)throw fail(400,'REGISTRATION_NONEXISTENT_LOCAL_TIME');opens=parsed.opens_at;closes=parsed.closes_at;}
 await client.query('insert into public.torneo_registration_window_qa(torneo_id,modo,cierre,apertura_fecha,apertura_hora,opens_at,closes_at,timezone,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9)',[torneo.id,mode,raw?.cierre||null,raw?.apertura_auto?.fecha||null,raw?.apertura_auto?.hora||null,opens,closes,zone,actorId]);
 await client.query('update public.torneos set fecha_apertura_inscripcion=$1 where id=$2',[opens,torneo.id]);
 torneo.fecha_apertura_inscripcion=opens;payload.fecha_apertura_inscripcion=opens;
 return {modo:mode,...raw};
}
export async function readQaRegistrationWindow(client,tid){return (await client.query('select public.qa_refresh_registration_window($1) as state',[tid])).rows[0]?.state??null;}
export async function assertQaRegistrationWindow(client,tid){const state=await readQaRegistrationWindow(client,tid);if(state&&!state.permite_inscripcion)throw fail(409,state.modo==='relampago'?'LIGHTNING_HAS_NO_REGISTRATION':state.estado==='pendiente_fipa'?'FIPA_APPROVAL_REQUIRED':state.estado==='cerrada'?'REGISTRATION_CLOSED':'REGISTRATION_NOT_OPEN');return state;}
export function createQaRegistrationWindowService({pool,runtime,env=process.env}){
 if(!torneosPlayerProductionEnabled(runtime,env))return null;const guarded=createTorneosPlayerPool(pool,{runtime,env});
 return {async assertManualOpen(tid){assertTorneosPlayerRuntime(runtime,env);const row=(await guarded.query('select modo,opens_at,closes_at,clock_timestamp() as now from public.torneo_registration_window_qa where torneo_id=$1',[tid])).rows[0];if(!row)return;if(row.modo==='relampago')throw fail(409,'LIGHTNING_HAS_NO_REGISTRATION');if(new Date(row.now)>=new Date(row.closes_at))throw fail(409,'REGISTRATION_CLOSED');if(row.opens_at&&new Date(row.now)<new Date(row.opens_at))throw fail(409,'REGISTRATION_NOT_OPEN');},async decorate(rows){assertTorneosPlayerRuntime(runtime,env);return decorateQaRegistrationWindows(guarded,rows);}};
}

export function createQaRegistrationAfterCreate({runtime,env=process.env}){return async(client,ctx)=>{assertTorneosPlayerRuntime(runtime,env);return persistQaRegistrationWindow(client,ctx);};}

export async function decorateQaRegistrationWindows(pool,rows){if(!rows.length)return rows;const c=await pool.connect();try{await c.query('begin');const ids=[...new Set(rows.map(r=>Number(r.id)))].filter(id=>Number.isSafeInteger(id)&&id>0).sort((a,b)=>a-b);const configured=(await c.query('select torneo_id from public.torneo_registration_window_qa where torneo_id=any($1::bigint[]) order by torneo_id',[ids])).rows;const states=new Map();for(const record of configured){const id=Number(record.torneo_id);await lockQaFipaTournament(c,id);states.set(id,await readQaRegistrationWindow(c,id));}const result=rows.map(row=>{const state=states.get(Number(row.id));return state?{...row,estado:state.estado_torneo,inscripcion_qa:state}:row;});await c.query('commit');return result;}catch(e){await c.query('rollback');throw e;}finally{c.release();}}

export function registrationWindowHttpError(error){const code=error?.code==='55000'?error.message:error?.code;const messages={REGISTRATION_CLOSED:'La inscripción está cerrada.',REGISTRATION_NOT_OPEN:'La inscripción todavía no está abierta.',LIGHTNING_HAS_NO_REGISTRATION:'El relámpago no tiene inscripción abierta.',REGISTRATION_WINDOW_CONFIGURED:'Las fechas de inscripción están configuradas en el calendario del torneo.'};return messages[code]?{code,error:messages[code]}:null;}
