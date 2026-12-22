import {createHash} from 'node:crypto';
import {canAdministerSedeAlta} from './sedeAltaLifecycle.js';
import {resolvePlayerSedeProductionGate} from './playerSedeProductionGate.js';
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
export function normalizeInstructorRequest(body){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['nombre','email'].includes(k)))throw fail(400,'FIELDS_INVALID');
 const nombre=typeof body.nombre==='string'?body.nombre.trim():'';
 const email=typeof body.email==='string'?body.email.trim().toLowerCase():'';
 if(nombre.length<2||nombre.length>120||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw fail(400,'INSTRUCTOR_INVALID');
 return {nombre,email};
}
export function createInstructorRequestStore(pool){
 async function tx(actor,sede,fn){
  if(!Number.isSafeInteger(sede)||sede<1||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(actor||''))throw fail(400,'SCOPE_INVALID');
  const c=await pool.connect();try{
   await c.query('begin');
   const roles=(await c.query('select role,sede_id from public.user_roles where user_id=$1 for share',[actor])).rows;
   if(!roles.some(r=>r.role==='super_admin'||r.role==='admin_club'&&Number(r.sede_id)===sede))throw fail(403,'FORBIDDEN');
   const production=resolvePlayerSedeProductionGate(process.env).enabled;
   const venueColumns=production?'id,tipo_sede,licencia_activa':'id,alta_estado,provisoria_hasta,tipo_sede,licencia_activa';
   const venue=(await c.query(`select ${venueColumns} from public.sedes where id=$1 for update`,[sede])).rows[0];
   if(!venue)throw fail(404,'SEDE_NOT_FOUND');
   const clock=(await c.query('select clock_timestamp() as now')).rows[0];
   if(!clock?.now||!canAdministerSedeAlta(venue,{now:new Date(clock.now)}))throw fail(409,'VENUE_UNAVAILABLE');
   const result=await fn(c);await c.query('commit');return result;
  }catch(e){await c.query('rollback');throw e;}finally{c.release();}
 }
 const fields='id,nombre,email,estado,version,created_at,updated_at';
 async function audit(c,id,actor,state){await c.query('insert into public.sede_instructor_request_history_qa(request_id,actor_id,estado) values($1,$2,$3)',[id,actor,state]);}
 return {
  list:(actor,sede)=>tx(actor,sede,async c=>({requests:(await c.query(`select ${fields} from public.sede_instructor_requests_qa where sede_id=$1 and created_by=$2 order by created_at desc,id desc limit 100`,[sede,actor])).rows,approved_instructors:(await c.query('select id,nombre,apellido from public.profesores where sede_id=$1 and aprobado=true and activo=true order by id',[sede])).rows.map(r=>({id:r.id,nombre:[r.nombre,r.apellido].filter(Boolean).join(' '),aprobado:true,activo:true}))})),
  create:(actor,sede,body,key)=>{const data=normalizeInstructorRequest(body);if(typeof key!=='string'||!/^[a-zA-Z0-9_-]{16,100}$/.test(key))throw fail(400,'IDEMPOTENCY_KEY_REQUIRED');const hash=createHash('sha256').update(JSON.stringify(data)).digest('hex');return tx(actor,sede,async c=>{
   const old=(await c.query('select * from public.sede_instructor_requests_qa where sede_id=$1 and created_by=$2 and idempotency_key=$3',[sede,actor,key])).rows[0];
   if(old){if(old.payload_hash!==hash)throw fail(409,'IDEMPOTENCY_CONFLICT');return {request:old,idempotent:true};}
   if((await c.query("select id from public.sede_instructor_requests_qa where sede_id=$1 and email=$2 and estado='pendiente_no_enviada'",[sede,data.email])).rowCount)throw fail(409,'EMAIL_ALREADY_PENDING');
   const row=(await c.query(`insert into public.sede_instructor_requests_qa(sede_id,created_by,nombre,email,idempotency_key,payload_hash) values($1,$2,$3,$4,$5,$6) returning ${fields}`,[sede,actor,data.nombre,data.email,key,hash])).rows[0];await audit(c,row.id,actor,row.estado);return {request:row,idempotent:false};
  });},
  transition:(actor,sede,id,body,restore=false)=>{if(!body||Object.keys(body).length!==1||!Number.isSafeInteger(body.version)||body.version<1)throw fail(400,'VERSION_REQUIRED');return tx(actor,sede,async c=>{
   const row=(await c.query('select * from public.sede_instructor_requests_qa where id=$1 and sede_id=$2 and created_by=$3 for update',[id,sede,actor])).rows[0];if(!row)throw fail(404,'REQUEST_NOT_FOUND');
   const state=restore?'pendiente_no_enviada':'retirada';
   if(row.estado===state&&row.version===body.version+1)return {request:row,idempotent:true};
   if(row.version!==body.version)throw fail(409,'VERSION_CONFLICT');
   if(row.estado===state)return {request:row,idempotent:true};
   if(restore&&(await c.query("select id from public.sede_instructor_requests_qa where sede_id=$1 and email=$2 and estado='pendiente_no_enviada' and id<>$3",[sede,row.email,id])).rowCount)throw fail(409,'EMAIL_ALREADY_PENDING');
   const updated=(await c.query(`update public.sede_instructor_requests_qa set estado=$1,version=version+1,updated_at=clock_timestamp() where id=$2 returning ${fields}`,[state,id])).rows[0];await audit(c,id,actor,state);return {request:updated,idempotent:false};
  });}
 };
}
