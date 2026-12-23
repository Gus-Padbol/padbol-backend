const failure=(message,status=409)=>Object.assign(new Error(message),{status});
/** Release only a pristine prepared marker. Reservation, stored config and historical snapshot are retained. */
export async function releasePreparedReservaScoreboard(pool,{reservaId,actorId,expectedRevision}){
 if(!pool)throw failure('Liberación no disponible.',503);
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0))");
  const r=(await c.query('SELECT id,sede_id,estado FROM public.reservas WHERE id=$1 FOR UPDATE',[reservaId])).rows[0];
  if(!r)throw failure('Reserva no encontrada.',404);
  const role=(await c.query('SELECT role,sede_id FROM public.user_roles WHERE user_id=$1',[actorId])).rows[0];
  if(!role||!(role.role==='super_admin'||(['admin_club','admin_sede'].includes(role.role)&&String(role.sede_id)===String(r.sede_id))))throw failure('No autorizado.',403);
  const cfg=(await c.query('SELECT * FROM public.reserva_scoreboard_config WHERE reserva_id=$1 FOR UPDATE',[reservaId])).rows[0];
  if(!cfg||!cfg.opened_scoreboard_id)throw failure('La reserva no tiene un marcador preparado abierto.');
  if(Number(cfg.revision)!==expectedRevision)throw failure('La configuración cambió. Actualiza y revisa.');
  const b=(await c.query('SELECT * FROM public.scoreboard_partidos WHERE id=$1 FOR UPDATE',[cfg.opened_scoreboard_id])).rows[0];
  if(!b||String(b.reserva_id)!==String(reservaId)||String(b.sede_id)!==String(r.sede_id)||b.estado!=='pendiente'||b.torneo_id!=null||b.partido_torneo_id!=null||b.partido_abierto_id!=null||b.cronometro_inicio||Number(b.cronometro_segundos||0)!==0||['score_a','score_b','games_a','games_b','sets_a','sets_b'].some(k=>Number(b[k]||0)!==0)||(b.historial_sets||[]).length||(b.historial_puntos||[]).length)throw failure('El marcador no es una preparación sin jugar. No se modificó.');
  await c.query("UPDATE public.scoreboard_partidos SET estado='cancelado',cronometro_pausado=true,updated_at=clock_timestamp() WHERE id=$1",[b.id]);
  await c.query('UPDATE public.reserva_scoreboard_config SET opened_scoreboard_id=NULL,frozen_at=NULL,revision=revision+1,updated_by=$2,updated_at=clock_timestamp() WHERE reserva_id=$1',[reservaId,actorId]);
  await c.query('COMMIT');
  return{status:'released',reserva_id:reservaId,scoreboard_id:b.id,config_revision:expectedRevision+1};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}

/** A completed booking cannot be suspended again. Release its paused leftover marker without changing payment, booking or partial result. */
export async function releaseCompletedReservaScoreboard(pool,{reservaId,actorId,scoreboardId,expectedUpdatedAt}){
 if(!pool)throw failure('Liberación no disponible.',503);
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('manual-booking-cross-occupancy-v1',0))");
  const r=(await c.query('SELECT id,sede_id,estado FROM public.reservas WHERE id=$1 FOR UPDATE',[reservaId])).rows[0];
  if(!r)throw failure('Reserva no encontrada.',404);
  const role=(await c.query('SELECT role,sede_id FROM public.user_roles WHERE user_id=$1',[actorId])).rows[0];
  if(!role||!(role.role==='super_admin'||(['admin_club','admin_sede'].includes(role.role)&&String(role.sede_id)===String(r.sede_id))))throw failure('No autorizado.',403);
  const b=(await c.query('SELECT * FROM public.scoreboard_partidos WHERE id=$1 FOR UPDATE',[scoreboardId])).rows[0];
  if(r.estado!=='completada'||!b||String(b.reserva_id)!==String(reservaId)||String(b.sede_id)!==String(r.sede_id)||b.estado!=='en_curso'||b.cronometro_pausado!==true||b.cronometro_inicio||b.torneo_id!=null||b.partido_torneo_id!=null||b.partido_abierto_id!=null||+new Date(b.updated_at)!==+new Date(expectedUpdatedAt))throw failure('Solo se puede liberar un marcador pausado sin torneo de una reserva completada y sin cambios.');
  await c.query("UPDATE public.scoreboard_partidos SET estado='cancelado',updated_at=clock_timestamp() WHERE id=$1",[b.id]);
  await c.query('COMMIT');
  return{status:'released',reserva_id:reservaId,scoreboard_id:b.id,partial_result_preserved:true};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
