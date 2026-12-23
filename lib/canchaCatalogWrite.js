import {CANCHA_DEPORTE_CRUD_VALID} from './canchaDeporteCustom.js';
import {canAdministerSedeAlta} from './sedeAltaLifecycle.js';
import {sedeOperationAuditEnabled,appendSedeOperationAudit,auditSummary} from './sedeOperationAudit.js';
import {canchaAuditActor,lockCanchaActor,courtAction} from './canchaOperationAudit.js';
// Called only AFTER the existing trusted admin/sede and lifecycle checks.
// Inventory means physical rows, including inactive courts; not availability.
const allowed = new Set(['nombre','estado','descripcion','deporte','deporte_personalizado',
  'cantidad_jugadores','modalidad_custom','duracion_sugerida_min','observacion_custom']);
const error = (message,status) => Object.assign(new Error(message),{status});
function validateCanchaTyped(sedeId,canchaId,patch){
  if(!Number.isSafeInteger(sedeId)||sedeId<=0)throw error('CANCHAS_ATOMIC_SEDE_INVALID',400);
  if(canchaId!=null&&(!Number.isSafeInteger(canchaId)||canchaId<=0))throw error('CANCHAS_ATOMIC_CANCHA_INVALID',400);
  if(!patch||typeof patch!=='object'||Array.isArray(patch))throw error('CANCHAS_ATOMIC_PATCH_INVALID',400);
  const entries=Object.entries(patch);
  if(!entries.length)throw error('CANCHAS_ATOMIC_PATCH_INVALID',400);
  for(const [key,value] of entries){
    if(!allowed.has(key))throw error('CANCHAS_ATOMIC_PATCH_INVALID',400);
    if(key==='nombre'){if(typeof value!=='string'||!value.trim()||value.length>120)throw error('CANCHAS_ATOMIC_NOMBRE_INVALID',400);}
    else if(key==='estado'){if(value!=='activa'&&value!=='inactiva')throw error('CANCHAS_ATOMIC_ESTADO_INVALID',400);}
    else if(key==='descripcion'){if(value!=null&&(typeof value!=='string'||value.length>500))throw error('CANCHAS_ATOMIC_DESCRIPCION_INVALID',400);}
    else if(key==='deporte'){if(typeof value!=='string'||!CANCHA_DEPORTE_CRUD_VALID.has(value))throw error('CANCHAS_ATOMIC_DEPORTE_INVALID',400);}
    else if(key==='deporte_personalizado'){if(value!=null&&(typeof value!=='string'||value.length>80))throw error('CANCHAS_ATOMIC_CUSTOM_TEXT_INVALID',400);}
    else if(key==='cantidad_jugadores'){if(value!=null&&(!Number.isSafeInteger(value)||value<1||value>40))throw error('CANCHAS_ATOMIC_CUSTOM_COUNT_INVALID',400);}
    else if(key==='modalidad_custom'){if(value!=null&&(typeof value!=='string'||!['individual','parejas','equipos'].includes(value)))throw error('CANCHAS_ATOMIC_MODALIDAD_INVALID',400);}
    else if(key==='duracion_sugerida_min'){if(value!=null&&(!Number.isSafeInteger(value)||value<15||value>240))throw error('CANCHAS_ATOMIC_CUSTOM_DURATION_INVALID',400);}
    else if(key==='observacion_custom'){if(value!=null&&(typeof value!=='string'||value.length>500))throw error('CANCHAS_ATOMIC_CUSTOM_TEXT_INVALID',400);}
  }
  return entries;
}
const sameCell=(a,b)=>typeof a==='number'&&typeof b==='string'?a===Number(b):typeof b==='number'&&typeof a==='string'?Number(a)===b:a===b;
export async function writeCanchaCatalogAtomic({pgPool,sedeId,canchaId=null,patch,actor=null,env=process.env}) {
  const auditRequested=sedeOperationAuditEnabled(env);
  if(!pgPool?.connect)throw error('CANCHAS_ATOMIC_STORAGE_UNAVAILABLE',503);
  const entries=auditRequested?validateCanchaTyped(sedeId,canchaId,patch):Object.entries(patch||{});
  if(!entries.length||entries.some(([key])=>!allowed.has(key)))throw error('CANCHAS_ATOMIC_PATCH_INVALID',400);
  const rowSelect=auditRequested?'*,xmin::text AS qa_visibility_version':'*';
  let actualChangedKeys=entries.map(([key])=>key);
  if(auditRequested&&!canchaAuditActor(actor))throw error('CANCHA_AUDIT_ACTOR_INVALID',400);
  const client=await pgPool.connect();
  let begun=false;
  try {
    await client.query('BEGIN');begun=true;
    let lockedRole=null;
    if(auditRequested){
      lockedRole=await lockCanchaActor(client,{actorId:actor.id});
      if(lockedRole.role!=='super_admin'&&!(lockedRole.role==='admin_club'&&Number(lockedRole.sede_id)===Number(sedeId)))throw error('CANCHA_ROLE_FORBIDDEN',403);
    }
    const venue=await client.query('SELECT id,alta_estado,provisoria_hasta,tipo_sede,licencia_activa FROM public.sedes WHERE id=$1 FOR UPDATE',[sedeId]);
    if(!venue.rows.length)throw error('Sede no encontrada',404);
    const clock=await client.query('SELECT clock_timestamp() AS now');
    const cleanup=canchaId!=null && entries.length===1 && patch.estado==='inactiva';
    if(!cleanup&&!canAdministerSedeAlta(venue.rows[0],{now:new Date(clock.rows[0].now)}))
      throw Object.assign(error('VENUE_OWNED_ALTA_UNAVAILABLE',409),{code:'42501'});
    const before=await client.query(`SELECT ${rowSelect} FROM public.canchas WHERE sede_id=$1 ORDER BY id FOR UPDATE`,[sedeId]);
    let result;
    if(canchaId==null){
      const ordinals=before.rows.map((r,i)=>Number(r.orden)>0?Number(r.orden):i+1);
      const next=ordinals.length?Math.max(...ordinals)+1:1;
      const columns=['sede_id','orden',...entries.map(([key])=>key)];
      const params=[sedeId,next,...entries.map(([,value])=>value)];
      result=await client.query(`INSERT INTO public.canchas (${columns.join(',')}) VALUES (${params.map((_,i)=>'$'+(i+1)).join(',')}) RETURNING *,xmin::text AS qa_visibility_version`,params);
      await client.query('UPDATE public.sedes SET cantidad_canchas=(SELECT count(*)::integer FROM public.canchas WHERE sede_id=$1) WHERE id=$1 AND cantidad_canchas IS DISTINCT FROM (SELECT count(*)::integer FROM public.canchas WHERE sede_id=$1)',[sedeId]);
    }else{
      const current=before.rows.find(row=>Number(row.id)===Number(canchaId));
      if(!current)throw error('Cancha cambió de sede o no existe',409);
      const changedKeys=auditRequested?entries.filter(([key,value])=>!sameCell(value,current[key])).map(([key])=>key):entries.map(([key])=>key);
      actualChangedKeys=changedKeys;
      if(changedKeys.length===0){
        const all=await client.query(`SELECT ${rowSelect} FROM public.canchas WHERE sede_id=$1 ORDER BY id`,[sedeId]);
        await client.query('COMMIT');begun=false;
        return {row:current,all:all.rows}; // truthful current row + real xmin, no UPDATE/audit
      }
      const changed=Object.fromEntries(entries.filter(([key])=>changedKeys.includes(key)));
      const params=Object.values(changed);
      params.push(canchaId,sedeId);
      result=await client.query(`UPDATE public.canchas SET ${Object.keys(changed).map((key,i)=>key+'=$'+(i+1)).join(',')} WHERE id=$${Object.keys(changed).length+1} AND sede_id=$${Object.keys(changed).length+2} RETURNING *,xmin::text AS qa_visibility_version`,params);
    }
    const row=result.rows[0];
    if(!row||Number(row.sede_id)!==Number(sedeId))throw error('Cancha cambió de sede o no existe',409);
    const all=await client.query(`SELECT ${rowSelect} FROM public.canchas WHERE sede_id=$1 ORDER BY id`,[sedeId]);
    if(auditRequested){
      const a=canchaAuditActor(actor);
      const changedKeys=actualChangedKeys;
      await appendSedeOperationAudit(client,{sedeId,actor:{id:a.id,name:a.name,rol:lockedRole.role},accion:courtAction(canchaId),resumen:auditSummary(courtAction(canchaId),changedKeys),revision:null});
    }
    await client.query('COMMIT');begun=false;
    return {row,all:all.rows};
  }catch(err){
    if(begun)try{await client.query('ROLLBACK');}catch{/* preserve original error */}
    throw err;
  }finally{client.release();}
}
