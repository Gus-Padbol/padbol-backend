import {resolveHttpStatus} from '../lib/httpErrors.js';
import { requireSedeAdminForId } from '../lib/authAccess.js';
import { assertCanchaRequestLifecycle } from '../lib/canchaLifecycle.js';
import { altaLifecycleEnabled } from '../lib/jefe26SedeLifecycle.js';
import { canAdministerSedeAlta } from '../lib/sedeAltaLifecycle.js';
import { appendSedeOperationAudit, auditActor, auditSummary, sedeOperationAuditEnabled } from '../lib/sedeOperationAudit.js';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isObj(v){ return v && typeof v==='object' && !Array.isArray(v); }
function bad(res, error){ return res.status(400).json({ error }); }
function validCalendarDate(s){
  if(typeof s!=='string'||!DATE.test(s)) return false;
  const [y,m,d]=String(s).split('-').map(Number);
  const dt=new Date(0);dt.setUTCFullYear(y,m-1,d);dt.setUTCHours(0,0,0,0);
  return dt.getUTCFullYear()===y && dt.getUTCMonth()===m-1 && dt.getUTCDate()===d;
}
function validHHMM(v){ return typeof v==='string' && HHMM.test(v); }

export function normalizeMiSedeSchedule(raw){
  if(!Array.isArray(raw) || raw.length>14) return null;
  const out=[];
  for(const g of raw){
    if(!isObj(g) || !Array.isArray(g.dias) || !Array.isArray(g.franjas) || !g.franjas.length) return null;
    if(g.dias.some(d=>typeof d!=='number' || !Number.isInteger(d) || d<0 || d>6)) return null;
    const dias=[...new Set(g.dias)];
    if(dias.length!==g.dias.length) return null;
    const franjas=[];
    for(const f of g.franjas){
      if(!isObj(f) || !validHHMM(f.desde) || !validHHMM(f.hasta) || f.desde===f.hasta) return null;
      franjas.push({desde:f.desde,hasta:f.hasta});
    }
    out.push({id:String(g.id||`g${out.length+1}`).slice(0,40),dias,franjas});
  }
  return out;
}

export function normalizeMiSedeSpecialDays(raw){
  if(!Array.isArray(raw) || raw.length>60) return null;
  const out=[]; const seen=new Set();
  for(const d of raw){
    if(!isObj(d) || !validCalendarDate(d.fecha) || seen.has(d.fecha)) return null;
    seen.add(d.fecha);
    const cerrado=d.cerrado===true;
    const franjas=[];
    if(!cerrado){
      if(!Array.isArray(d.franjas) || !d.franjas.length) return null;
      for(const f of d.franjas){
        if(!isObj(f) || !validHHMM(f.desde) || !validHHMM(f.hasta) || f.desde===f.hasta) return null;
        franjas.push({desde:f.desde,hasta:f.hasta});
      }
    }
    out.push({fecha:d.fecha,cerrado,franjas,etiqueta:String(d.etiqueta||'').trim().slice(0,80),motivo:String(d.motivo||'').trim().slice(0,80)});
  }
  return out;
}

export function storedHorarioShape(raw){
  if(isObj(raw) && raw.version===1){
    return {version:1,schedule:Array.isArray(raw.schedule)?raw.schedule:[],specialDays:Array.isArray(raw.specialDays)?raw.specialDays:[],...(Object.hasOwn(raw,'legacy')?{legacy:raw.legacy}:{})};
  }
  return {version:1,schedule:[],specialDays:[],legacy:raw??null};
}

export function mountSedeMiSedeHorarioRoutes(app,{supabaseAdmin,pgPool,getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails=[],env=process.env}){
  const authDeps={getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails};
  async function authorize(req,res,id){
    const auth=await requireSedeAdminForId(req,res,id,authDeps);
    if(!auth)return null;
    await assertCanchaRequestLifecycle(req,{supabaseAdmin,sedeId:id});
    return auth;
  }
  function parseId(req,res){
    const raw=String(req.params.id??'');const id=/^[1-9]\d*$/.test(raw)?Number(raw):NaN;
    if(!Number.isSafeInteger(id)||id<=0){bad(res,'sede_id inválido');return null;}
    return id;
  }
  app.get('/api/sedes/:id/mi-sede-horario',async(req,res)=>{
    try{
      const id=parseId(req,res); if(id==null)return;
      if(!await authorize(req,res,id))return;
      const {data,error}=await supabaseAdmin.from('sedes').select('id,franjas_horarias').eq('id',id).maybeSingle();
      if(error)throw error;
      if(!data){res.status(404).json({error:'Sede no encontrada'});return;}
      return res.json({sede_id:id,...storedHorarioShape(data.franjas_horarias)});
    }catch(err){console.error('GET mi-sede-horario:',err.message);const status=resolveHttpStatus(err);return res.status(status).json({error:status<500?(err.message||'Solicitud rechazada'):'Error al cargar horario'});}
  });
  app.patch('/api/sedes/:id/mi-sede-horario',async(req,res)=>{
    let client=null;
    try{
      const id=parseId(req,res); if(id==null)return;
      const auth=await authorize(req,res,id); if(!auth)return;
      const audited=sedeOperationAuditEnabled(env);
      const body=req.body; if(!isObj(body))return bad(res,'Body JSON inválido');
      const hasSchedule=Object.hasOwn(body,'schedule')||Object.hasOwn(body,'horario');
      const hasSpecial=Object.hasOwn(body,'specialDays')||Object.hasOwn(body,'diasEspeciales');
      if(!hasSchedule&&!hasSpecial)return bad(res,'Ningún campo de horario reconocido');
      const schedule=hasSchedule?normalizeMiSedeSchedule(body.schedule??body.horario):null;
      const specialDays=hasSpecial?normalizeMiSedeSpecialDays(body.specialDays??body.diasEspeciales):null;
      if(hasSchedule&&schedule==null)return bad(res,'schedule inválido');
      if(hasSpecial&&specialDays==null)return bad(res,'specialDays inválido');
      if(!pgPool)return res.status(503).json({error:'Base de datos no disponible'});
      client=await pgPool.connect();
      await client.query('begin');
      let role=auth.role;
      if(audited){
        const {rows:roles}=await client.query('select role,sede_id from public.user_roles where user_id=$1 for share',[auth.user.id]);
        role=roles.length===1?roles[0]:null;
        if(!role||(role.role!=='super_admin'&&!(role.role==='admin_club'&&Number(role.sede_id)===id))){await client.query('rollback');return res.status(403).json({error:'SEDE_FORBIDDEN'});}
      }
      const {rows}=await client.query('select franjas_horarias,alta_estado,provisoria_hasta,tipo_sede,licencia_activa from public.sedes where id=$1 for update',[id]);
      if(!rows[0]){await client.query('rollback');res.status(404).json({error:'Sede no encontrada'});return;}
      const {rows:clock}=await client.query('select clock_timestamp() as now');
      if(altaLifecycleEnabled() && !canAdministerSedeAlta(rows[0],{now:new Date(clock[0].now)})){
        await client.query('rollback');
        return res.status(409).json({error:'VENUE_OWNED_ALTA_UNAVAILABLE'});
      }
      const current=storedHorarioShape(rows[0].franjas_horarias);
      const next={version:1,schedule:hasSchedule?schedule:current.schedule,specialDays:hasSpecial?specialDays:current.specialDays,...(Object.hasOwn(current,'legacy')?{legacy:current.legacy}:{})};
      const changedKeys = [];
      if (hasSchedule && JSON.stringify(next.schedule) !== JSON.stringify(current.schedule)) changedKeys.push('schedule');
      if (hasSpecial && JSON.stringify(next.specialDays) !== JSON.stringify(current.specialDays)) changedKeys.push('specialDays');
      if (!audited||changedKeys.length) {
        await client.query('update public.sedes set franjas_horarias=$2::jsonb where id=$1',[id,JSON.stringify(next)]);
        if (audited) {
          await appendSedeOperationAudit(client, {
            sedeId: id,
            actor: auditActor(auth.user, role),
            accion: 'mi_sede_horario:update',
            resumen: auditSummary('mi_sede_horario:update', changedKeys),
            revision: null,
          });
        }
      }
      await client.query('commit');
      return res.json({sede_id:id,...next});
    }catch(err){
      if(client){try{await client.query('rollback');}catch{/* ignore */}}
      console.error('PATCH mi-sede-horario:',err.message);
      const status=resolveHttpStatus(err);
      return res.status(status).json({error:status<500?err.message:'Error al guardar horario'});
    }finally{client?.release?.();}
  });
}
