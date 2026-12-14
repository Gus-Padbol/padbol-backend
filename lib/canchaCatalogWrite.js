import {canAdministerSedeAlta} from './sedeAltaLifecycle.js';
// Called only AFTER the existing trusted admin/sede and lifecycle checks.
// Inventory means physical rows, including inactive courts; not availability.
const allowed = new Set(['nombre','estado','descripcion','deporte','deporte_personalizado',
  'cantidad_jugadores','modalidad_custom','duracion_sugerida_min','observacion_custom']);
const error = (message,status) => Object.assign(new Error(message),{status});
export async function writeCanchaCatalogAtomic({pgPool,sedeId,canchaId=null,patch}) {
  if(!pgPool?.connect)throw error('CANCHAS_ATOMIC_STORAGE_UNAVAILABLE',503);
  const entries=Object.entries(patch||{});
  if(!entries.length||entries.some(([key])=>!allowed.has(key)))throw error('CANCHAS_ATOMIC_PATCH_INVALID',400);
  const client=await pgPool.connect();
  let begun=false;
  try {
    await client.query('BEGIN');begun=true;
    const venue=await client.query('SELECT id,alta_estado,provisoria_hasta,tipo_sede,licencia_activa FROM public.sedes WHERE id=$1 FOR UPDATE',[sedeId]);
    if(!venue.rows.length)throw error('Sede no encontrada',404);
    // clock_timestamp is read AFTER a potentially blocked row lock: not tx-start now().
    const clock=await client.query('SELECT clock_timestamp() AS now');
    const cleanup=canchaId!=null && entries.length===1 && patch.estado==='inactiva';
    if(!cleanup&&!canAdministerSedeAlta(venue.rows[0],{now:new Date(clock.rows[0].now)}))
      throw Object.assign(error('VENUE_OWNED_ALTA_UNAVAILABLE',409),{code:'42501'});
    // Locks also serialize ordinal allocation between writes using this helper.
    const before=await client.query('SELECT * FROM public.canchas WHERE sede_id=$1 ORDER BY id FOR UPDATE',[sedeId]);
    let result;
    if(canchaId==null){
      const ordinals=before.rows.map((r,i)=>Number(r.orden)>0?Number(r.orden):i+1);
      const next=ordinals.length?Math.max(...ordinals)+1:1;
      const columns=['sede_id','orden',...entries.map(([key])=>key)];
      const params=[sedeId,next,...entries.map(([,value])=>value)];
      result=await client.query(`INSERT INTO public.canchas (${columns.join(',')}) VALUES (${params.map((_,i)=>'$'+(i+1)).join(',')}) RETURNING *,xmin::text AS qa_visibility_version`,params);
      // Same transaction: trigger/check failure rolls back the inserted court.
      await client.query('UPDATE public.sedes SET cantidad_canchas=(SELECT count(*)::integer FROM public.canchas WHERE sede_id=$1) WHERE id=$1 AND cantidad_canchas IS DISTINCT FROM (SELECT count(*)::integer FROM public.canchas WHERE sede_id=$1)',[sedeId]);
    }else{
      if(!before.rows.some(row=>Number(row.id)===Number(canchaId)))throw error('Cancha cambió de sede o no existe',409);
      const params=entries.map(([,value])=>value);
      params.push(canchaId,sedeId);
      result=await client.query(`UPDATE public.canchas SET ${entries.map(([key],i)=>key+'=$'+(i+1)).join(',')} WHERE id=$${entries.length+1} AND sede_id=$${entries.length+2} RETURNING *,xmin::text AS qa_visibility_version`,params);
      // PATCH never changes sede_id or physical row membership. Do not UPDATE
      // sedes here: unavailable venues must retain exact inactive-only cleanup.
    }
    const row=result.rows[0];
    if(!row||Number(row.sede_id)!==Number(sedeId))throw error('Cancha cambió de sede o no existe',409);
    const all=await client.query('SELECT * FROM public.canchas WHERE sede_id=$1 ORDER BY id',[sedeId]);
    await client.query('COMMIT');begun=false;
    return {row,all:all.rows}; // No fallible network read after commit.
  }catch(err){
    if(begun)try{await client.query('ROLLBACK');}catch{/* preserve original error */}
    throw err;
  }finally{client.release();}
}
