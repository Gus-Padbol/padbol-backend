import {DateTime} from 'luxon';
const fail=(code,status=409)=>Object.assign(new Error(code==='RESERVA_NOT_STARTED'?'La reserva todavía no comenzó.':'No se pudo verificar el horario de la reserva.'),{status,code});
/** Call only after existing owner/venue authorization. Configuring early stays allowed; opening/starting/resuming does not. */
export async function assertReservaScoreboardDue(db,value,{now=new Date(),reservation=false}={}){
 if(!reservation&&value?.reserva_id==null)return;
 let row=value;
 if(!reservation){const result=await db.from('reservas').select('id,sede_id,fecha,hora_inicio,hora').eq('id',value.reserva_id).maybeSingle();if(result.error)throw fail('RESERVA_TIME_UNAVAILABLE',503);row=result.data;}
 if(!row||String(row.sede_id)!==String(value.sede_id))throw fail('RESERVA_TIME_UNAVAILABLE',503);
 const result=await db.from('sedes').select('id,timezone').eq('id',row.sede_id).maybeSingle();
 if(result.error||!result.data||String(result.data.id)!==String(row.sede_id))throw fail('RESERVA_TIME_UNAVAILABLE',503);
 const date=String(row.fecha||'').slice(0,10),time=String(row.hora_inicio||row.hora||'').slice(0,8);
 const zone=result.data.timezone||'America/Argentina/Buenos_Aires';
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^\d{2}:\d{2}(:\d{2})?$/.test(time))throw fail('RESERVA_TIME_UNAVAILABLE',503);
 const start=DateTime.fromISO(`${date}T${time}`,{zone});
 if(!start.isValid||!Number.isFinite(+now))throw fail('RESERVA_TIME_UNAVAILABLE',503);
 if(start.toMillis()>+now)throw fail('RESERVA_NOT_STARTED');
}
