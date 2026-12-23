import {backendRuntime} from './backendRuntime.js';
import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from './playerSedePortRuntime.js';
import {readMiSedeSettings} from './miSedeSettingsStore.js';
export const playerScoreboardPolicyRequired=(env=process.env)=>qaGuardRequired(backendRuntime(env),env);
/** Only an attested, successful QA read may default the absent policy to true. */
export async function readPlayerScoreboardPolicyQa(pool,sedeId,{env=process.env}={}){
 const runtime=backendRuntime(env);
 if(!qaGuardRequired(runtime,env))return {qa:false,enabled:true};
 try{
  assertQaRuntime(runtime,env);
  const row=await readMiSedeSettings(createQaGuardedPool(pool,{runtime,env}),Number(sedeId));
  const settings=row.settings;
  if(!settings||typeof settings!=='object'||Array.isArray(settings)||Object.hasOwn(settings,'scoreboard_jugador_permitido')&&typeof settings.scoreboard_jugador_permitido!=='boolean')throw new Error('invalid policy');
  return {qa:true,enabled:settings.scoreboard_jugador_permitido!==false};
 }catch{throw Object.assign(new Error('PLAYER_SCOREBOARD_POLICY_UNAVAILABLE'),{status:503,code:'PLAYER_SCOREBOARD_POLICY_UNAVAILABLE'});}
}

/** One leased QA connection serializes admission with the venue settings writer. */
export async function upsertPlayerScoreboardConfigQa(pool,{reservaId,ownerId,config,expectedRevision,env=process.env}){
 const runtime=backendRuntime(env);let client,destroy=false;
 try{
  client=await createQaGuardedPool(pool,{runtime,env}).connect();
  await client.query('BEGIN');
  const {rows:[reserva]}=await client.query('select id,user_id,sede_id from public.reservas where id=$1 for update',[reservaId]);
  if(!reserva||String(reserva.user_id)!==String(ownerId)){await client.query('COMMIT');return {status:'not_found'};}
  const {rows:[sede]}=await client.query('select id from public.sedes where id=$1 for share',[reserva.sede_id]);
  if(!sede)throw new Error('missing venue');
  let policy;
  try{
   const {settings}=await readMiSedeSettings(client,reserva.sede_id);
   if(!settings||typeof settings!=='object'||Array.isArray(settings)||Object.hasOwn(settings,'scoreboard_jugador_permitido')&&typeof settings.scoreboard_jugador_permitido!=='boolean')throw new Error('invalid policy');
   policy=settings.scoreboard_jugador_permitido!==false;
  }catch{throw Object.assign(new Error('PLAYER_SCOREBOARD_POLICY_UNAVAILABLE'),{status:503,code:'PLAYER_SCOREBOARD_POLICY_UNAVAILABLE'});}
  if(!policy)throw Object.assign(new Error('PLAYER_SCOREBOARD_DISABLED'),{status:409,code:'PLAYER_SCOREBOARD_DISABLED'});
  const {rows:[row]}=await client.query('select public.reserva_scoreboard_config_upsert($1::bigint,$2::uuid,$3::jsonb,$4::bigint) as result',[reservaId,ownerId,JSON.stringify(config),expectedRevision]);
  await client.query('COMMIT');return row?.result;
 }catch(error){if(client)await client.query('ROLLBACK').catch(()=>{destroy=true;});throw error;}
 finally{client?.release(destroy);}
}
