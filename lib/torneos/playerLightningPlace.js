import {assertTorneosPlayerRuntime,createTorneosPlayerPool,torneosPlayerProductionEnabled} from './torneosPlayerProductionPort.js';
import {assertLightningVenueWrite} from './lightningVenueWrite.js';

const fail=(status,code)=>Object.assign(new Error(code),{status,code});
const uuid=value=>/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value||''));
const SPORTS=new Set(['padbol','padel','tenis','tennis','pickleball']);
const OPEN_STATES=new Set(['planificacion','proximo','abierto','inscripcion','inscripcion_abierta','programado']);
const ACCION_RESERVAR='relampago_reservar_plaza';
const ACCION_LIBERAR='relampago_liberar_plaza';
const norm=value=>String(value||'').trim().toLowerCase();
const singleMode=t=>['individual','individuales','singles','single'].includes(norm(t?.modalidad_plantel))||['individual','individuales','singles','single'].includes(norm(t?.formato_equipo));
const placesPerTeam=t=>singleMode(t)?1:2;

/** Body is deliberately only a client idempotency UUID; actor and tournament come from the route. */
export function normalizePlayerLightningPlaceRequest(body){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>key!=='request_id')||!uuid(body.request_id))throw fail(400,'LIGHTNING_PLACE_REQUEST_INVALID');
 return {request_id:body.request_id};
}

function auditNow(){return new Date().toISOString();}
function availableFor(capacity,current){return Math.min(current.free,Math.max(0,capacity-current.reserved));}
async function latestSelfReservation(c,id,participantId){
 const row=(await c.query(`select actor_id,accion,receipt from public.torneo_participante_operaciones
   where torneo_id=$1 and receipt->>'participante_id'=$2 and accion in ($3,$4)
   order by nullif(receipt->>'at','')::timestamptz desc nulls last, request_id desc limit 1`,[id,participantId,ACCION_RESERVAR,ACCION_LIBERAR])).rows[0];
 if(!row||row.accion!==ACCION_RESERVAR)return null;
 return row;
}
function publicPlace(row){return row?{participante_id:String(row.id),equipo_id:row.equipo_id==null?null:Number(row.equipo_id),tipo_identidad:row.tipo_identidad||null}:null;}

export function createPlayerLightningPlaceStore(pool){
 const tx=async fn=>{const c=await pool.connect();try{await c.query('begin');const result=await fn(c);await c.query('commit');return result}catch(error){await c.query('rollback');throw error}finally{c.release()}};
 async function context(c,id,actor,{write=false}={}){
  if(!Number.isSafeInteger(id)||id<=0)throw fail(400,'LIGHTNING_TOURNAMENT_INVALID');
  if(!uuid(actor))throw fail(400,'LIGHTNING_ACTOR_INVALID');
  const row=(await c.query(`select t.id,t.sede_id,t.estado,t.es_prueba,t.nivel_torneo,t.deporte,t.modalidad_plantel,t.formato_equipo,t.plan_nations,l.equipos_count
    from public.torneos t join public.qa_torneo_relampago l on l.torneo_id=t.id
    where t.id=$1 for update of t,l`,[id])).rows[0];
  if(!row)throw fail(404,'LIGHTNING_NOT_FOUND');
  if(row.es_prueba!==true||row.nivel_torneo!=='club_no_oficial'||row.plan_nations||!SPORTS.has(norm(row.deporte))||row.modalidad_plantel==='selecciones')throw fail(409,'LIGHTNING_QA_EVENT_REQUIRED');
  if(write)await assertLightningVenueWrite(c,row.sede_id);
  return row;
 }
 async function ownPlace(c,id,actor){
  return (await c.query(`select p.id,p.tipo_identidad,p.nombre,p.estado_vinculacion,p.linked_user_id,pe.equipo_id
    from public.torneo_participantes p
    left join public.torneo_participante_equipos pe on pe.torneo_id=p.torneo_id and pe.participante_id=p.id
    where p.torneo_id=$1 and p.linked_user_id=$2
    for update of p`,[id,actor])).rows[0]||null;
 }
 async function counts(c,id){
  const reserved=Number((await c.query('select count(*)::int as n from public.torneo_participantes where torneo_id=$1 and linked_user_id is not null',[id])).rows[0]?.n||0);
  const free=Number((await c.query(`select count(*)::int as n from public.torneo_participantes p
    join public.torneo_participante_equipos pe on pe.torneo_id=p.torneo_id and pe.participante_id=p.id
    where p.torneo_id=$1 and p.linked_user_id is null and p.tipo_identidad='plaza_pendiente'`,[id])).rows[0]?.n||0);
  return {reserved,free};
 }
 async function hasMatchActivity(c,id){
  const matches=await c.query(`select 1 from public.partidos p where p.torneo_id=$1
    and (p.resultado is not null or p.ganador_equipo_id is not null or lower(p.estado) in ('en_curso','finalizado','finalizada','terminado','terminada'))
    limit 1`,[id]);
  if(matches.rowCount>0)return true;
  const participation=await c.query('select 1 from public.torneo_partido_participacion where torneo_id=$1 limit 1',[id]);
  return participation.rowCount>0;
 }
 async function state(c,row,actor){
  const own=await ownPlace(c,row.id,actor);
  const current=await counts(c,row.id);
  const capacity=Number(row.equipos_count)*placesPerTeam(row);
  const activity=await hasMatchActivity(c,row.id);
  const open=OPEN_STATES.has(norm(row.estado));
  return {own,current,capacity,activity,open,available:availableFor(capacity,current)};
 }
 async function replay(c,id,actor,request,action){
  const op=(await c.query('select actor_id,accion,payload,receipt from public.torneo_participante_operaciones where torneo_id=$1 and request_id=$2',[id,request])).rows[0];
  if(!op)return null;
  if(String(op.actor_id)!==String(actor)||op.accion!==action||op.payload?.request_id!==request)throw fail(409,'LIGHTNING_OPERATION_CONFLICT');
  return {...op.receipt,idempotent:true};
 }
 async function record(c,id,actor,request,action,payload,receipt){
  await c.query('insert into public.torneo_participante_operaciones(torneo_id,request_id,actor_id,accion,payload,receipt) values($1,$2,$3,$4,$5::jsonb,$6::jsonb)',[id,request,actor,action,JSON.stringify(payload),JSON.stringify(receipt)]);
  return receipt;
 }
 const baseReceipt=(row,action,stateResult,extra={})=>({ok:true,torneo_id:Number(row.id),action,capacity:stateResult.capacity,reserved:stateResult.current.reserved,available:stateResult.available,at:auditNow(),...extra});

 return {
  read:async({actorId,torneoId}={})=>{
   const id=Number(torneoId);
   return tx(async c=>{
    const row=await context(c,id,actorId);
    const current=await state(c,row,actorId);
    const canReserve=current.open&&!current.activity&&!current.own&&current.current.reserved<current.capacity&&current.current.free>0;
    const canRelease=Boolean(current.open&&current.own&&!current.activity);
    return {ok:true,torneo_id:id,modo:'relampago',estado:row.estado,equipos_count:Number(row.equipos_count),places_per_team:placesPerTeam(row),capacity:current.capacity,reserved:current.current.reserved,available:current.available,free_places:current.current.free,reserved_by_me:Boolean(current.own),participante_id:current.own?String(current.own.id):null,equipo_id:current.own?.equipo_id==null?null:Number(current.own.equipo_id),has_team:Boolean(current.own?.equipo_id),can_reserve:canReserve,can_release:canRelease,activity_present:current.activity};
   });
  },
  reserve:async({actorId,torneoId,body}={})=>{
   const id=Number(torneoId);const request=normalizePlayerLightningPlaceRequest(body).request_id;
   return tx(async c=>{
    const row=await context(c,id,actorId);
    const prior=await replay(c,id,actorId,request,ACCION_RESERVAR);if(prior)return prior;
    await assertLightningVenueWrite(c,row.sede_id);
    const current=await state(c,row,actorId);
    if(current.own)return {ok:true,torneo_id:id,action:'reservar',participante_id:String(current.own.id),equipo_id:current.own.equipo_id==null?null:Number(current.own.equipo_id),already_reserved:true,idempotent:true,reserved_by_me:true,capacity:current.capacity,reserved:current.current.reserved,available:current.available,at:auditNow()};
    if(!current.open||current.activity)throw fail(409,'LIGHTNING_NOT_OPEN');
    if((await c.query("select 1 from public.qa_torneo_relampago_claims where torneo_id=$1 and user_id=$2 and estado='pendiente' limit 1",[id,actorId])).rowCount>0)throw fail(409,'LIGHTNING_CLAIM_PENDING');
    if(current.current.reserved>=current.capacity)throw fail(409,'LIGHTNING_FULL');
    const slot=(await c.query(`select p.id,pe.equipo_id from public.torneo_participantes p
      join public.torneo_participante_equipos pe on pe.torneo_id=p.torneo_id and pe.participante_id=p.id
      where p.torneo_id=$1 and p.linked_user_id is null and p.tipo_identidad='plaza_pendiente'
      order by p.id limit 1 for update of p`,[id])).rows[0];
    if(!slot)throw fail(409,'LIGHTNING_SLOTS_UNAVAILABLE');
    const profile=(await c.query('select nombre from public.jugadores_perfil where user_id=$1',[actorId])).rows[0];
    const name=String(profile?.nombre||'').trim();
    if(!name||name.length>100)throw fail(409,'LIGHTNING_PROFILE_NAME_REQUIRED');
    const updated=(await c.query(`update public.torneo_participantes
      set linked_user_id=$2,tipo_identidad='generico',nombre=$3,estado_vinculacion='vinculado'
      where id=$1 and torneo_id=$4 and linked_user_id is null and tipo_identidad='plaza_pendiente'
      returning id,tipo_identidad,linked_user_id`,[slot.id,actorId,name,id])).rows[0];
    if(!updated)throw fail(409,'LIGHTNING_SLOT_UNAVAILABLE');
    await c.query('update public.torneo_participante_equipos set cuenta_user_id=$3 where torneo_id=$1 and participante_id=$2',[id,slot.id,actorId]);
    const after=await counts(c,id);const cap=Number(row.equipos_count)*placesPerTeam(row);
    const receipt=baseReceipt(row,'reservar',{capacity:cap,current:after,available:availableFor(cap,after)},{participante_id:String(slot.id),equipo_id:Number(slot.equipo_id),already_reserved:false,idempotent:false,reserved_by_me:true,before:{linked_user_id:null,tipo_identidad:'plaza_pendiente'},after:{linked_user_id:actorId,tipo_identidad:'generico',nombre:name}});
    await record(c,id,actorId,request,ACCION_RESERVAR,{request_id:request,accion:'reservar'},receipt);
    return receipt;
   });
  },
  release:async({actorId,torneoId,body}={})=>{
   const id=Number(torneoId);const request=normalizePlayerLightningPlaceRequest(body).request_id;
   return tx(async c=>{
    const row=await context(c,id,actorId);
    const prior=await replay(c,id,actorId,request,ACCION_LIBERAR);if(prior)return prior;
    await assertLightningVenueWrite(c,row.sede_id);
    const current=await state(c,row,actorId);
    if(!current.own)throw fail(409,'LIGHTNING_NOT_RESERVED');
    if(!current.open)throw fail(409,'LIGHTNING_NOT_OPEN');
    if(current.activity)throw fail(409,'LIGHTNING_RELEASE_BLOCKED');
    const reservation=await latestSelfReservation(c,id,current.own.id);
    if(!reservation||String(reservation.actor_id)!==String(actorId))throw fail(409,'LIGHTNING_RELEASE_UNVERIFIED');
    const afterReservation=reservation.receipt?.after||{};
    const paid={participante_id:String(current.own.id),equipo_id:Number(current.own.equipo_id)};
    if(reservation.receipt?.participante_id!==paid.participante_id||Number(reservation.receipt?.equipo_id)!==paid.equipo_id||String(afterReservation.linked_user_id||'')!==String(actorId)||afterReservation.tipo_identidad!==current.own.tipo_identidad||afterReservation.nombre!==current.own.nombre||current.own.estado_vinculacion!=='vinculado')throw fail(409,'LIGHTNING_RELEASE_IDENTITY_CHANGED');
    const released=(await c.query(`update public.torneo_participantes
      set linked_user_id=null,tipo_identidad='plaza_pendiente',nombre='',estado_vinculacion='sin_cuenta'
      where id=$1 and torneo_id=$2 and linked_user_id=$3
      returning id`,[current.own.id,id,actorId])).rows[0];
    if(!released)throw fail(409,'LIGHTNING_NOT_RESERVED');
    await c.query('update public.torneo_participante_equipos set cuenta_user_id=null where torneo_id=$1 and participante_id=$2',[id,current.own.id]);
    const after=await counts(c,id);const cap=Number(row.equipos_count)*placesPerTeam(row);
    const receipt=baseReceipt(row,'liberar',{capacity:cap,current:after,available:availableFor(cap,after)},{participante_id:String(current.own.id),equipo_id:current.own.equipo_id==null?null:Number(current.own.equipo_id),already_reserved:false,idempotent:false,reserved_by_me:false,released:true,before:{linked_user_id:actorId,tipo_identidad:current.own.tipo_identidad,nombre:current.own.nombre},after:{linked_user_id:null,tipo_identidad:'plaza_pendiente',nombre:''}});
    await record(c,id,actorId,request,ACCION_LIBERAR,{request_id:request,accion:'liberar'},receipt);
    return receipt;
   });
  },
 };
}

export function createPlayerLightningPlaceQaStore({pool,runtime,env=process.env}){
 if(!torneosPlayerProductionEnabled(runtime,env))return null;
 const store=createPlayerLightningPlaceStore(createTorneosPlayerPool(pool,{runtime,env}));
 return Object.fromEntries(Object.entries(store).map(([name,fn])=>[name,(...args)=>{assertTorneosPlayerRuntime(runtime,env);return fn(...args)}]));
}
export const createPlayerLightningPlaceProductionStore=createPlayerLightningPlaceQaStore;
export {ACCION_RESERVAR,ACCION_LIBERAR,OPEN_STATES};
