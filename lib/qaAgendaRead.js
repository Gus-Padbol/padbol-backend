import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from './playerSedePortRuntime.js';
import {resolveReservaAccessContext} from './reservaAccess.js';
import {miSedeCancellationAllowed} from './miSedeSettings.js';
const providers=new Set(['manual','mercadopago','stripe']);
export function projectAgendaFacts(row){
 const provider=providers.has(row.payment_provider)?row.payment_provider:null;
 const snapshot=row.pricing_snapshot?.pago_en_sede;
 const means=Array.isArray(snapshot?.medios)?snapshot.medios.filter(v=>['efectivo','transferencia','debito','credito'].includes(v)):[];
 const raw=row.qa_cancellation_provenance;
 const cancellation=raw?.version===1&&['player','club'].includes(raw.origin)&&Number.isFinite(Date.parse(raw.cancelled_at))?{origin:raw.origin,cancelled_at:raw.cancelled_at,within_window:typeof raw.within_window==='boolean'?raw.within_window:null}:null;
 return {payment_mode:provider&&provider!=='manual'?'online':provider==='manual'||['pendiente_pago_manual','pendiente_pago_efectivo'].includes(row.estado)||row.admin_manual_created===true?'manual':'unknown',manual_means:means,cancellation};
}
export function createQaAgendaRead({pool,runtime,env=process.env,fetchUserRoleRowForAuthUser}){
 if(!qaGuardRequired(runtime,env))return null;assertQaRuntime(runtime,env);const guarded=createQaGuardedPool(pool,{runtime,env});
 return {
  async enrich(rows){const ids=rows.map(r=>Number(r.id)).filter(v=>Number.isSafeInteger(v)&&v>0);if(!ids.length)return rows;
   // Exact additive column is provided by PRODUCTION168-OPERATIONS exact SQL.
   const result=await guarded.query(`select r.id,r.estado,r.payment_provider,jsonb_build_object('pago_en_sede',r.pricing_snapshot->'pago_en_sede') as pricing_snapshot,r.qa_cancellation_provenance,exists(select 1 from public.club_reserva_operaciones_qa op where op.reserva_id=r.id and op.sede_id=r.sede_id and op.action='crear') as admin_manual_created from public.reservas r where r.id=ANY($1::bigint[])`,[ids]);
   const facts=new Map(result.rows.map(r=>[String(r.id),projectAgendaFacts(r)]));return rows.map(r=>({...r,agenda:facts.get(String(r.id))||null}));
  },
  async cancellationPatch({user,reserva,hoursUntilStart}){
   // Attest the existing QA database before adding any QA-only write column.
   await guarded.query('SELECT 1');
   const access=await resolveReservaAccessContext(user,reserva,{fetchUserRoleRowForAuthUser,legacySuperAdminEmails:[]});
   if(!access.access)throw Object.assign(new Error('CANCELLATION_FORBIDDEN'),{status:403});
   let within=null;const snapshot=reserva.cancellation_policy_snapshot;
   if(snapshot?.version===1&&Number.isInteger(snapshot.settings_revision)&&snapshot.settings_revision>=0&&snapshot.cancelacion){within=miSedeCancellationAllowed(snapshot.cancelacion,hoursUntilStart);}
   return {qa_cancellation_provenance:{version:1,origin:access.access==='owner'?'player':'club',cancelled_at:new Date().toISOString(),within_window:within}};
  },
 };
}
