import {assertQaRegistrationWindow,readQaRegistrationWindow} from './qaRegistrationWindow.js';
import {authorizedManualPreparation} from './qaFipaManualPreparation.js';
import {assertTorneosPlayerRuntime,createTorneosPlayerPool,torneosPlayerProductionEnabled} from './torneosPlayerProductionPort.js';
import {isQaOfficialClubTournament,lockQaFipaTournament} from './qaFipaGate.js';
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
const OPEN=new Set(['abierto','inscripcion','inscripcion_abierta']);
export function enrollmentTournamentId(req){
 const method=String(req.method||'').toUpperCase();if(!['POST','PUT','PATCH'].includes(method))return null;
 let path=String(req.path||req.originalUrl||'').split('?')[0];try{path=decodeURIComponent(path);}catch{return null;}let value;
 if(method==='POST'&&path==='/api/torneos/confirmar-inscripcion')value=req.body?.torneo_id;
 else if(method==='POST'&&/^\/api\/equipos\/[1-9]\d*\/inscribir-torneo\/?$/.test(path))value=req.body?.torneo_id;
 else {const match=path.match(/^\/api\/torneos\/([1-9]\d*)\/(?:inscripciones-participantes|jugadores|selecciones(?:\/[1-9]\d*\/(?:confirmar|solicitudes|plantel))?)\/?$/);if(match)value=match[1];}
 return /^[1-9]\d*$/.test(String(value||''))&&Number.isSafeInteger(Number(value))?Number(value):null;
}
export async function assertQaFipaEnrollment(client,torneo){
 if(!isQaOfficialClubTournament(torneo))return;
 const latest=(await client.query("select estado from public.crm_competition_requests_qa where tipo='fipa' and sede_id=$1 and torneo_id=$2 order by created_at desc,id desc limit 1",[torneo.sede_id,torneo.id])).rows[0];
 if(latest?.estado!=='aprobada')throw fail(409,'FIPA_APPROVAL_REQUIRED');
 if(!OPEN.has(String(torneo.estado||'').toLowerCase()))throw fail(409,'FIPA_REGISTRATION_NOT_OPEN');
}
/** Optional app preflight; DB triggers remain the final atomic check for RPC and direct writes. */
export function createQaFipaEnrollmentMiddleware({pool,runtime,getAuthenticatedUser,env=process.env}){
 const enabled=torneosPlayerProductionEnabled(runtime,env),guarded=enabled?createTorneosPlayerPool(pool,{runtime,env}):null;
 return async(req,res,next)=>{
  const tid=enrollmentTournamentId(req);if(!enabled||tid===null)return next();let c,began=false;
  try{
   const auth=await getAuthenticatedUser(req);if(!auth?.user)return res.status(auth?.status||401).json({error:'Inicia sesión.',code:'AUTH_REQUIRED'});
   assertTorneosPlayerRuntime(runtime,env);c=await guarded.connect();await c.query('BEGIN');began=true;await lockQaFipaTournament(c,tid);
   const row=(await c.query('select id,sede_id,nivel_torneo,estado from public.torneos where id=$1',[tid])).rows[0];
   const manualPath=String(req.method).toUpperCase()==='POST'&&/^\/api\/torneos\/[1-9]\d*\/inscripciones-participantes\/?$/.test(String(req.path||req.originalUrl||'').split('?')[0]);
   const manual=manualPath&&row&&await authorizedManualPreparation(c,auth.user.id,row,req.body);
   if(manual){const window=await readQaRegistrationWindow(c,tid);if(window?.modo==='relampago')throw Object.assign(new Error('LIGHTNING_HAS_NO_REGISTRATION'),{status:409,code:'LIGHTNING_HAS_NO_REGISTRATION'});if(window?.estado==='cerrada')throw Object.assign(new Error('REGISTRATION_CLOSED'),{status:409,code:'REGISTRATION_CLOSED'});}
   if(row&&!manual){
    const path=String(req.path||req.originalUrl||'').split('?')[0];
    const newEntry=String(req.method).toUpperCase()==='POST'&&(/^\/api\/torneos\/[1-9]\d*\/(?:inscripciones-participantes|jugadores|selecciones)\/?$/.test(path)||/^\/api\/equipos\/[1-9]\d*\/inscribir-torneo\/?$/.test(path));
    const window=newEntry?await assertQaRegistrationWindow(c,tid):await readQaRegistrationWindow(c,tid);
    if(window)row.estado=window.estado_torneo;
    await assertQaFipaEnrollment(c,row);
   }
   await c.query('COMMIT');began=false;c.release();c=null;return next();
  }catch(e){if(began)await c.query('ROLLBACK');if(c)c.release();return res.status(e.status||503).json({error:e.code==='REGISTRATION_CLOSED'?'La inscripción está cerrada.':e.code==='REGISTRATION_NOT_OPEN'?'La inscripción todavía no está abierta.':e.code==='LIGHTNING_HAS_NO_REGISTRATION'?'El relámpago no tiene inscripción abierta.':e.code==='FIPA_APPROVAL_REQUIRED'?'La última solicitud FIPA debe estar aprobada.':e.code==='FIPA_REGISTRATION_NOT_OPEN'?'La inscripción del torneo todavía no está abierta.':'No se pudo verificar la inscripción.',code:e.code||'ENROLLMENT_UNAVAILABLE'});}
 };
}
/** Migration runner must attest the exact existing QA runtime and client before applying the SQL. */
export async function installQaFipaEnrollmentTriggers({pool,runtime,env=process.env,sql}){
 assertTorneosPlayerRuntime(runtime,env);if(typeof sql!=='string'||!sql.includes('qa_fipa_enrollment_guard'))throw fail(400,'TRIGGER_SQL_INVALID');
 const c=await createTorneosPlayerPool(pool,{runtime,env}).connect();try{return await c.query(sql);}finally{c.release();}
}
