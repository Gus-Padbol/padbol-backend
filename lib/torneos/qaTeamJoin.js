import {encodeNotificationLinkPayload} from '../../utils/notificacionesMetadata.js';
import {assertTorneosPlayerRuntime,createTorneosPlayerPool,torneosPlayerProductionEnabled} from './torneosPlayerProductionPort.js';

const fail=(status,code)=>Object.assign(new Error(code),{status,code});
const uuid=value=>/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value||''));
const positiveInt=value=>Number.isSafeInteger(Number(value))&&Number(value)>0;
const norm=value=>String(value||'').trim().toLowerCase();
const OPEN_STATES=new Set(['planificacion','proximo','abierto','inscripcion','inscripcion_abierta']);
const ACTION_JOIN='equipo_solicitud_union';

export function normalizeTeamJoinRequest(body){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>key!=='request_id')||!uuid(body.request_id))throw fail(400,'TEAM_JOIN_REQUEST_INVALID');
 return {request_id:body.request_id};
}
export function normalizeTeamCompleteNotice(body){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['equipo_id','torneo_id'].includes(key))||!positiveInt(body.equipo_id)||!positiveInt(body.torneo_id))throw fail(400,'TEAM_COMPLETE_NOTICE_REQUEST_INVALID');
 return {equipo_id:Number(body.equipo_id),torneo_id:Number(body.torneo_id)};
}

function array(value){return Array.isArray(value)?value:[];}
function playerIds(players,{confirmedOnly=false}={}){
 const ids=new Set();
 for(const player of array(players)){
  if(confirmedOnly&&['pendiente','rechazado','cancelado','vencido'].includes(norm(player?.estado)))continue;
  const id=uuid(player?.user_id)?player.user_id:uuid(player?.id)?player.id:null;
  if(id)ids.add(String(id).toLowerCase());
 }
 return ids;
}
function playerMatches(player,actorId,actorEmail){
 if(!player||typeof player!=='object')return false;
 const id=player.user_id??player.id;
 if(id!=null&&String(id).toLowerCase()===String(actorId).toLowerCase())return true;
 const email=norm(player.email);
 return Boolean(email&&actorEmail&&email===norm(actorEmail));
}
function teamHasActor(team,actorId,actorEmail){
 if(String(team?.creador_id||'').toLowerCase()===String(actorId).toLowerCase())return true;
 return array(team?.jugadores).some(player=>playerMatches(player,actorId,actorEmail));
}
function findOwnRequest(team,actorId,actorEmail){
 return [...array(team?.solicitudes)].reverse().find(request=>playerMatches(request,actorId,actorEmail))||null;
}
function safeSolicitud(request){
 if(!request)return null;
 return {
  request_id:uuid(request.request_id)?request.request_id:null,
  estado:String(request.estado||''),
  nombre:String(request.nombre||''),
  apellido:String(request.apellido||''),
  created_at:request.created_at||null,
 };
}
function noticeBase(recorded,extra={}){return {channel:'in_app',recorded,human_read:'NOT_VERIFIED',...extra};}

export function createQaTeamJoinStore(pool){
 const tx=async fn=>{const c=await pool.connect();try{await c.query('begin');const result=await fn(c);await c.query('commit');return result}catch(error){await c.query('rollback');throw error}finally{c.release()}};
 async function replay(c,torneoId,actorId,requestId,equipoId){
  const row=(await c.query('select actor_id,accion,payload,receipt from public.torneo_participante_operaciones where torneo_id=$1 and request_id=$2',[torneoId,requestId])).rows[0];
  if(!row)return null;
  if(String(row.actor_id)!==String(actorId)||row.accion!==ACTION_JOIN||Number(row.payload?.equipo_id)!==Number(equipoId)||row.payload?.request_id!==requestId)throw fail(409,'TEAM_JOIN_OPERATION_CONFLICT');
  return {...row.receipt,idempotent:true};
 }
 async function context(c,torneoId,equipoId,{lock=false,requireOpen=true}={}){
  const row=(await c.query(`select t.id as torneo_id,t.estado as torneo_estado,t.es_prueba,
    e.id as equipo_id,e.torneo_id as equipo_torneo_id,e.nombre,e.creador_id,e.equipo_abierto,e.cupo_maximo,e.jugadores,e.solicitudes,e.cancelado_at,e.updated_at::text as updated_at
    from public.torneos t join public.equipos e on e.torneo_id=t.id
    where t.id=$1 and e.id=$2 ${lock?'for update of t,e':''}`,[torneoId,equipoId])).rows[0];
  if(!row)throw fail(404,'TEAM_NOT_FOUND');
  if(row.cancelado_at)throw fail(409,'TEAM_CANCELLED');
  if(row.es_prueba!==true)throw fail(409,'TEAM_QA_TOURNAMENT_REQUIRED');
  if(requireOpen){
   if(!OPEN_STATES.has(norm(row.torneo_estado)))throw fail(409,'TEAM_TOURNAMENT_NOT_OPEN');
   if(row.equipo_abierto!==true)throw fail(409,'TEAM_NOT_OPEN');
  }
  return row;
 }
 async function actorName(c,actorId){
  const profile=(await c.query('select nombre,apellido from public.jugadores_perfil where user_id=$1',[actorId])).rows[0];
  const nombre=String(profile?.nombre||'').trim();
  if(!nombre)throw fail(409,'TEAM_JOIN_PROFILE_REQUIRED');
  return {nombre,apellido:String(profile?.apellido||'').trim()};
 }
 async function otherTeamConflict(c,torneoId,equipoId,actorId,actorEmail){
  const rows=(await c.query('select id,creador_id,jugadores from public.equipos where torneo_id=$1 and id<>$2 and cancelado_at is null',[torneoId,equipoId])).rows;
  if(rows.some(team=>teamHasActor(team,actorId,actorEmail)))throw fail(409,'TEAM_MEMBER_OR_OTHER_TEAM');
 }
 async function notifyCreator(c,torneoId,equipo,actorId,requestId,actor){
  const creatorId=uuid(equipo.creador_id)?equipo.creador_id:null;
  if(!creatorId)return noticeBase(false,{reason:'NO_REGISTERED_CREATOR'});
  const creator=(await c.query('select 1 from auth.users where id=$1',[creatorId])).rowCount>0;
  if(!creator)return noticeBase(false,{reason:'NO_REGISTERED_CREATOR'});
  const link=encodeNotificationLinkPayload({original_link:`/equipos/${equipo.equipo_id}`,equipo_id:Number(equipo.equipo_id),torneo_id:Number(torneoId),solicitud_request_id:requestId,actor_id:actorId,dedupe_key:`equipo-solicitud:${torneoId}:${equipo.equipo_id}:${actorId}:${requestId}`});
  const message=`${actor.nombre}${actor.apellido?' '+actor.apellido:''} quiere unirse a ${equipo.nombre}.`;
  try{
   const row=(await c.query("insert into public.notificaciones(user_id,tipo,titulo,mensaje,leida,link) values($1,$2,$3,$4,false,$5) returning id",[creatorId,'solicitud_equipo_recibida','Nueva solicitud de ingreso',message,link])).rows[0];
   if(row?.id==null)throw Error('missing receipt');
   return noticeBase(true,{notification_id:String(row.id)});
  }catch{throw fail(503,'TEAM_JOIN_NOTICE_UNAVAILABLE');}
 }
 return {
  requestJoin:async({actorId,actorEmail,torneoId,equipoId,body}={})=>{
   const tid=Number(torneoId),eid=Number(equipoId);const request=normalizeTeamJoinRequest(body).request_id;
   return tx(async c=>{
    const prior=await replay(c,tid,actorId,request,eid);if(prior)return prior;
    const row=await context(c,tid,eid,{lock:true});
    const own=findOwnRequest(row,actorId,actorEmail);
    if(own)return {ok:true,torneo_id:tid,equipo_id:eid,request_id:request,estado:String(own.estado||'pendiente'),solicitud:safeSolicitud(own),already_requested:true,idempotent:true};
    if(teamHasActor(row,actorId,actorEmail))throw fail(409,'TEAM_MEMBER_OR_OTHER_TEAM');
    const players=array(row.jugadores);const cap=Number(row.cupo_maximo);
    if(!Number.isSafeInteger(cap)||cap<=0)throw fail(409,'TEAM_CAPACITY_INVALID');
    if(players.length>=cap)throw fail(409,'TEAM_FULL');
    await otherTeamConflict(c,tid,eid,actorId,actorEmail);
    const actor=await actorName(c,actorId);
    const solicitud={id:actorId,user_id:actorId,nombre:actor.nombre,apellido:actor.apellido,estado:'pendiente',request_id:request,created_at:new Date().toISOString()};
    const next=[...array(row.solicitudes),solicitud];
    const updated=(await c.query(`update public.equipos set solicitudes=$3::jsonb,updated_at=now()
      where id=$1 and torneo_id=$2 and updated_at::text is not distinct from $4::text returning updated_at`,[eid,tid,JSON.stringify(next),row.updated_at])).rows[0];
    if(!updated)throw fail(409,'TEAM_CHANGED');
    const notice=await notifyCreator(c,tid,row,actorId,request,actor);
    const receipt={ok:true,torneo_id:tid,equipo_id:eid,request_id:request,estado:'pendiente',solicitud:safeSolicitud(solicitud),notice,already_requested:false,idempotent:false,at:new Date().toISOString()};
    await c.query('insert into public.torneo_participante_operaciones(torneo_id,request_id,actor_id,accion,payload,receipt) values($1,$2,$3,$4,$5::jsonb,$6::jsonb)',[tid,request,actorId,ACTION_JOIN,JSON.stringify({request_id:request,torneo_id:tid,equipo_id:eid}),JSON.stringify(receipt)]);
    return receipt;
   });
  },
  readOwn:async({actorId,actorEmail,torneoId,equipoId}={})=>{
   const tid=Number(torneoId),eid=Number(equipoId);
   return tx(async c=>{
    const row=await context(c,tid,eid,{requireOpen:false});
    const own=findOwnRequest(row,actorId,actorEmail);
    const players=array(row.jugadores),cap=Number(row.cupo_maximo);
    const canRequest=OPEN_STATES.has(norm(row.torneo_estado))&&row.equipo_abierto===true&&!teamHasActor(row,actorId,actorEmail)&&Number.isSafeInteger(cap)&&cap>0&&players.length<cap&&!own;
    return {ok:true,torneo_id:tid,equipo_id:eid,equipo_abierto:row.equipo_abierto===true,torneo_estado:row.torneo_estado,solicitud:safeSolicitud(own),can_request:canRequest,already_requested:Boolean(own)};
   });
  },
  notifyTeamComplete:async({actorId,equipoId,torneoId}={})=>{
   const eid=Number(equipoId),tid=Number(torneoId);
   return tx(async c=>{
    const row=await context(c,tid,eid,{lock:true,requireOpen:false});
    if(String(row.creador_id||'')!==String(actorId))throw fail(403,'TEAM_CREATOR_REQUIRED');
    const ids=[...playerIds(row.jugadores,{confirmedOnly:true})].filter(id=>id!==String(actorId).toLowerCase());
    if(!ids.length)return {ok:true,torneo_id:tid,equipo_id:eid,notified:0,deduplicated:0,notice_scope:'informational_only',recipient_acceptance:'NOT_RECORDED',reason:'NO_REGISTERED_TEAMMATE',note:'No se registró aceptación ni consentimiento de otro actor.'};
    const real=(await c.query('select id from auth.users where id=any($1::uuid[])',[ids])).rows.map(row=>String(row.id).toLowerCase());
    if(!real.length)return {ok:true,torneo_id:tid,equipo_id:eid,notified:0,deduplicated:0,notice_scope:'informational_only',recipient_acceptance:'NOT_RECORDED',reason:'NO_REGISTERED_TEAMMATE',note:'No se registró aceptación ni consentimiento de otro actor.'};
    let notified=0,deduplicated=0;
    for(const recipient of real){
     const link=encodeNotificationLinkPayload({original_link:`/equipos/${eid}`,equipo_id:eid,torneo_id:tid,recipient_user_id:recipient,dedupe_key:`equipo-completo:${tid}:${eid}:${recipient}`});
     const exists=(await c.query('select 1 from public.notificaciones where user_id=$1 and link=$2 limit 1',[recipient,link])).rowCount>0;
     if(exists){deduplicated+=1;continue}
     try{
      const inserted=(await c.query("insert into public.notificaciones(user_id,tipo,titulo,mensaje,leida,link) values($1,$2,$3,$4,false,$5) returning id",[recipient,'equipo_completo','Equipo completo',`Tu equipo ${row.nombre} está completo.`,link])).rows[0];
      if(inserted?.id==null)throw Error('missing receipt');
      notified+=1;
     }catch{throw fail(503,'TEAM_COMPLETE_NOTICE_UNAVAILABLE')}
    }
    return {ok:true,torneo_id:tid,equipo_id:eid,notified,deduplicated,notice_scope:'informational_only',recipient_acceptance:'NOT_RECORDED',note:'Aviso interno informativo; no acredita aceptación ni consentimiento de otro actor.'};
   });
  },
 };
}
export function createQaTeamJoinQaStore({pool,runtime,env=process.env}){
 if(!torneosPlayerProductionEnabled(runtime,env))return null;
 const store=createQaTeamJoinStore(createTorneosPlayerPool(pool,{runtime,env}));
 return Object.fromEntries(Object.entries(store).map(([name,fn])=>[name,(...args)=>{assertTorneosPlayerRuntime(runtime,env);return fn(...args)}]));
}
export {ACTION_JOIN,OPEN_STATES};
