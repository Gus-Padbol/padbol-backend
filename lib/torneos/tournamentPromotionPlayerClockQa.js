import {assertQaRuntime,createQaGuardedPool,qaGuardRequired} from '../sedeQaRuntimeGuard.js';
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
export function playerTimeZone(raw){
 if(typeof raw!=='string'||raw.length<1||raw.length>100||raw!==raw.trim()||!/^[A-Za-z_+.-]+(?:\/[A-Za-z0-9_+.-]+)*$/.test(raw))throw fail(400,'PUSH_PLAYER_CLOCK_INVALID');
 try{return new Intl.DateTimeFormat('en',{timeZone:raw}).resolvedOptions().timeZone;}catch{throw fail(400,'PUSH_PLAYER_CLOCK_INVALID');}
}
const unavailable=()=>({timeZone:null,timeZoneWritable:false});
/** Only the signed-in player's existing preference row. No insert, consent edit,
 * provider, startup work or inferred country/venue time zone. Missing metadata
 * remains unavailable until the separate additive QA migration is reviewed. */
export function createQaTournamentPlayerClock({pool,runtime,env=process.env}){
 if(!qaGuardRequired(runtime,env))return null;
 const guarded=createQaGuardedPool(pool,{runtime,env});
 async function transact(actor,write,raw){
  assertQaRuntime(runtime,env);if(!UUID.test(String(actor||'')))throw fail(401,'AUTH_REQUIRED');
  const zone=write?playerTimeZone(raw):null,c=await guarded.connect();let began=false,destroy=false;
  try{
   await c.query(write?'begin':'begin read only');began=true;await c.query("set local statement_timeout='3000ms'");
   const schema=(await c.query("select data_type from information_schema.columns where table_schema='public' and table_name='push_notification_preferences' and column_name='time_zone'")).rows;
   if(schema.length!==1||schema[0].data_type!=='text'){if(write)throw fail(503,'PUSH_PLAYER_CLOCK_UNAVAILABLE');await c.query('commit');began=false;return unavailable();}
   const row=(await c.query('select time_zone from public.push_notification_preferences where user_id=$1'+(write?' for update':''),[actor])).rows[0];
   if(!row){if(write)throw fail(409,'PUSH_PREFERENCES_REQUIRED');await c.query('commit');began=false;return unavailable();}
   let saved=row.time_zone;
   if(write&&saved!==zone){
    const result=await c.query('update public.push_notification_preferences set time_zone=$1 where user_id=$2 returning time_zone',[zone,actor]);
    if(result.rowCount!==1||result.rows[0]?.time_zone!==zone)throw fail(503,'PUSH_PLAYER_CLOCK_UNCONFIRMED');saved=zone;
   }
   let actual=null;try{if(saved!=null)actual=playerTimeZone(saved);}catch{}
   await c.query('commit');began=false;return {timeZone:actual,timeZoneWritable:true};
  }catch(error){if(began){try{await c.query('rollback');}catch{destroy=true;}}throw error;}
  finally{c.release(destroy);}
 }
 return {read:actor=>transact(actor,false),write:(actor,zone)=>transact(actor,true,zone)};
}
