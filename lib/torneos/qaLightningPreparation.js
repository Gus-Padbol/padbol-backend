import {randomUUID} from 'node:crypto';
import {persistQaLightningFixture} from './qaLightningFixturePlan.js';
import {assertQaRuntime} from '../playerSedePortRuntime.js';
import {assertQaLightningVenueWrite as assertQaVenueLifecycleWrite} from './qaLightningVenueWrite.js';
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
export function validateQaLightning(torneo,payload,calendar){
 if(calendar?.modo!=='relampago')return null;
 if(torneo.es_prueba!==true)throw fail(409,'LIGHTNING_QA_EVENT_REQUIRED');
 if(torneo.nivel_torneo!=='club_no_oficial'||Boolean(torneo.plan_nations)||!['padbol','padel','tenis','tennis','pickleball'].includes(torneo.deporte)||torneo.modalidad_plantel==='selecciones'||!['planificacion','proximo'].includes(torneo.estado))throw fail(409,'LIGHTNING_TOURNAMENT_NOT_ELIGIBLE');
 const count=Number(payload.cantidad_equipos??payload.cupos_maximos);
 if(!Number.isSafeInteger(count)||count<2||count>32)throw fail(400,'LIGHTNING_TEAM_COUNT_INVALID');
 if(!['round_robin','knockout','grupos_knockout'].includes(torneo.tipo_torneo))throw fail(409,'LIGHTNING_FORMAT_NOT_SUPPORTED');

 return {count};
}
/** Callback for the existing QA atomic create transaction, AFTER calendar save.
 * Never owns BEGIN/COMMIT. Its caller must roll back tournament+calendar+teams+fixture
 * together. Real pending participant slots are used, never fabricated accounts.
 */
export async function prepareQaLightning(client,{torneo,payload,calendar,actorId,env=process.env}){
 const shape=validateQaLightning(torneo,payload,calendar);if(!shape)return null;
 await assertQaVenueLifecycleWrite(client,torneo.sede_id,{env});
 const existing=(await client.query('select torneo_id,equipos_count from public.qa_torneo_relampago where torneo_id=$1',[torneo.id])).rows[0];
 if(existing)throw fail(409,'LIGHTNING_ALREADY_PREPARED');
 if((await client.query('select id from public.equipos where torneo_id=$1 union all select id from public.partidos where torneo_id=$1 limit 1',[torneo.id])).rowCount)throw fail(409,'LIGHTNING_STRUCTURE_ALREADY_EXISTS');
 const single=['individual','individuales','singles','single'].includes(torneo.modalidad_plantel)||['individual','individuales','singles','single'].includes(torneo.formato_equipo);
 if(single&&['padbol','padel'].includes(torneo.deporte))throw fail(409,'LIGHTNING_SPORT_ROSTER_INVALID');
 const places=single?1:2;
 const teams=[];
 for(let index=1;index<=shape.count;index++){
  const body={request_id:randomUUID(),nombre:`Equipo ${index}`,incluir_capitan:false,participantes:Array.from({length:places},()=>({tipo_identidad:'plaza_pendiente',nombre:''}))};
  const value=(await client.query("select public.gestionar_participantes_torneo($1,$2,'inscribir',$3::jsonb) as data",[torneo.id,actorId,JSON.stringify(body)])).rows[0]?.data;
  if(value?.ok!==true||Number(value.torneo_id)!==Number(torneo.id)||!value.equipo?.id||!Array.isArray(value.equipo.jugadores)||value.equipo.jugadores.length!==places||value.equipo.jugadores.some(player=>player.tipo_identidad!=='plaza_pendiente'||player.user_id!=null||player.ranking_oficial_elegible===true))throw fail(503,'LIGHTNING_TEAM_UNCONFIRMED');
  teams.push(value.equipo);
 }
 const fixture=await persistQaLightningFixture(client,torneo,teams,actorId);
 await client.query('insert into public.qa_torneo_relampago(torneo_id,sede_id,equipos_count,created_by) values($1,$2,$3,$4)',[torneo.id,torneo.sede_id,shape.count,actorId]);
 return {modo:'relampago',equipos_count:shape.count,equipos:teams.map(team=>({id:team.id,nombre:team.nombre})),partidos_count:fixture.rows.length,requires_participant_completion:true};
}
export function createQaLightningAfterCreate({runtime,env=process.env}){
 return async(client,context)=>{if(context.calendar?.modo!=='relampago')return null;assertQaRuntime(runtime,env);return prepareQaLightning(client,{...context,env})};
}
