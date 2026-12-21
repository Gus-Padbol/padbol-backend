import {esNacimientoElegibleParaCategoria} from '../torneoCategoriasEdad.js';
import {canAdministerSedeAlta} from '../sedeAltaLifecycle.js';
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
const norm=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
const CATEGORIES=new Set(['elite','1ra','2da','3ra','4ta','5ta','6ta']);
export function promotionConfig(value){
 if(value===undefined)return {activo:true,want_amp:false,want_rem:false};
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['activo','want_amp','want_rem'].includes(k)))throw fail(400,'PROMOTION_CONFIG_INVALID');
 for(const k of ['activo','want_amp','want_rem'])if(value[k]!==undefined&&typeof value[k]!=='boolean')throw fail(400,'PROMOTION_CONFIG_INVALID');
 return {activo:value.activo!==false,want_amp:value.want_amp===true,want_rem:value.want_rem===true};
}
export function promotionTarget(value){
 if(!value||typeof value!=='object')throw fail(400,'PROMOTION_TARGET_INVALID');
 const sport=norm(value.deporte),age=norm(value.categoria_edad||'open'),category=String(value.categoria||'Libre').trim(),level=norm(value.nivel_torneo||'club_no_oficial');
 const division=value.tipo_competencia==null?'':norm(value.tipo_competencia);
 if((division&&!['masculino','femenino','mixto'].includes(division))||(value.tipo_competencia!=null&&!division)||(division&&category==='Femenino'&&division!=='femenino')||(division&&category==='Mixto'&&division!=='mixto'))throw fail(400,'PROMOTION_TARGET_INVALID');
 if(!['padbol','padel','pickleball','tenis'].includes(sport)||!['u13','u15','u17','open','master_50','sub_18','master_40'].includes(age)||!['Libre','Elite','1ra','2da','3ra','4ta','5ta','6ta','Femenino','Mixto'].includes(category))throw fail(400,'PROMOTION_TARGET_INVALID');
 const cutoff=value.fecha_corte_edad||value.fecha_inicio||null;
 if(cutoff&&(!/^\d{4}-\d{2}-\d{2}$/.test(cutoff)||!Number.isFinite(Date.parse(cutoff+'T00:00:00Z'))||new Date(cutoff+'T00:00:00Z').toISOString().slice(0,10)!==cutoff))throw fail(400,'PROMOTION_TARGET_INVALID');
 return {deporte:sport,categoria_edad:age,categoria:category,nivel_torneo:level,...(cutoff?{fecha_corte_edad:cutoff}:{}),...(division?{tipo_competencia:division}:{})};
}
/** Missing profile facts stay unknown; they never turn into an invented audience. */
export function matchesPromotion(profile,target,today){
 const sports=[...(Array.isArray(profile.deportes)?profile.deportes:[]),...(Array.isArray(profile.deportes_preferidos)?profile.deportes_preferidos:[])].map(norm);
 if(!sports.length)return 'unknown';if(!sports.includes(target.deporte))return 'excluded';
 const birth=profile.fecha_nacimiento instanceof Date?profile.fecha_nacimiento.toISOString().slice(0,10):String(profile.fecha_nacimiento||'');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(birth)||!Number.isFinite(Date.parse(birth+'T00:00:00Z'))||new Date(birth+'T00:00:00Z').toISOString().slice(0,10)!==birth||birth>today)return 'unknown';
 if(!esNacimientoElegibleParaCategoria(target.categoria_edad,birth,target.fecha_corte_edad||today))return 'excluded';
 if(target.tipo_competencia){
  const gender=norm(profile.genero),known=['f','femenino','female','mujer'].includes(gender)?'femenino':['m','masculino','male','hombre'].includes(gender)?'masculino':null;
  if(!known)return 'unknown';
  if(target.tipo_competencia!=='mixto'&&target.tipo_competencia!==known)return 'excluded';
 }
 if(target.categoria==='Femenino'){
  const gender=norm(profile.genero);if(!gender)return 'unknown';if(!['f','femenino','female','mujer'].includes(gender))return 'excluded';
 }
 if(target.deporte==='padbol'&&target.nivel_torneo==='club_oficial'&&CATEGORIES.has(norm(target.categoria))){
  const category=norm(profile.nivel);if(profile.categoria_validada!==true||!CATEGORIES.has(category))return 'unknown';
  if(category!==norm(target.categoria))return 'excluded';
 }
 return 'matching';
}
export function summarizePromotion(profiles,target,today){
 let matching=0,unknown=0,enabled=0;
 for(const p of profiles){const result=matchesPromotion(p,target,today);if(result==='unknown')unknown++;if(result==='matching'){matching++;if(p.marketing_enabled===true)enabled++;}}
 return {matching_players:matching,eligible_opted_in:enabled,unknown_profiles:unknown,audience_complete:unknown===0,delivery_state:'pending_notifications_module',sent:0};
}
export async function authorizePromotion(client,actorId,sedeId){
 const roles=(await client.query('select role,sede_id from public.user_roles where user_id=$1 for share',[actorId])).rows;
 if(!roles.some(r=>r.role==='super_admin'||r.role==='admin_club'&&Number(r.sede_id)===Number(sedeId)))throw fail(403,'PROMOTION_FORBIDDEN');
 const venue=(await client.query("select id,nombre,alta_estado,provisoria_hasta,tipo_sede,licencia_activa,coalesce(to_jsonb(s)->>'timezone',to_jsonb(s)->>'zona_horaria','UTC') as timezone from public.sedes s where id=$1 for share",[sedeId])).rows[0];
 const now=(await client.query('select clock_timestamp() as now')).rows[0]?.now;
 if(!venue||!now||!canAdministerSedeAlta(venue,{now:new Date(now)}))throw fail(409,'VENUE_UNAVAILABLE');
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:venue.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(now));
 const part=k=>parts.find(p=>p.type===k).value;const today=`${part('year')}-${part('month')}-${part('day')}`;
 return {venue,today};
}
export async function readPromotionProfiles(client,sedeId,today,{withTimeZone=false,userId=null}={}){
 if(userId!==null&&!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(userId)))throw fail(400,'PROMOTION_RECIPIENT_INVALID');
 const since=new Date(Date.parse(today+'T00:00:00Z')-90*86400000).toISOString().slice(0,10);
 const profiles=(await client.query(`with venue_identity as(select s.nombre,(select count(*) from public.sedes other where lower(btrim(other.nombre))=lower(btrim(s.nombre))) as matches from public.sedes s where s.id=$1)
 select distinct on(p.user_id) p.user_id,p.deportes,p.deportes_preferidos,p.fecha_nacimiento,p.genero,p.nivel,p.categoria_validada,pref.marketing_enabled${withTimeZone?',pref.time_zone':''}
 from public.jugadores_perfil p left join public.push_notification_preferences pref on pref.user_id=p.user_id
 where p.user_id is not null ${userId!==null?'and p.user_id=$4::uuid':''} and (p.sede_id=$1 or (p.sede_id is null and exists(select 1 from venue_identity v where v.matches=1 and lower(btrim(p.ciudad))=lower(btrim(v.nombre)))) or exists(select 1 from public.reservas r where r.user_id=p.user_id and r.sede_id=$1 and r.fecha >= $2 and r.fecha <= $3 and lower(coalesce(r.estado,'')) not in ('cancelada','cancelado','rechazada','rechazado','cxl','cancelled','canceled')))
 order by p.user_id,p.created_at desc,p.id desc limit 5001`,[sedeId,since,today,...(userId!==null?[userId]:[])])).rows;
 if(profiles.length>5000)throw fail(503,'PROMOTION_AUDIENCE_UNAVAILABLE');
 return profiles;
}
export async function readPromotionAudience(client,sedeId,target,today){
 return summarizePromotion(await readPromotionProfiles(client,sedeId,today),target,today);
}
/** Composed into the same attested QA creation transaction as calendar/fixture. No delivery calls. */
export async function persistPromotionAfterCreate(client,{torneo,actorId,rawBody={},calendar={}}){
 const config=promotionConfig(rawBody.difusion);await authorizePromotion(client,actorId,torneo.sede_id);
 const trigger=calendar.modo==='relampago'?'creation':torneo.fecha_apertura_inscripcion?'automatic_opening':'manual_opening';
 await client.query(`insert into public.torneo_promotion_config_qa(torneo_id,sede_id,created_by,config,trigger_event) values($1,$2,$3,$4::jsonb,$5)`,[torneo.id,torneo.sede_id,actorId,JSON.stringify(config),trigger]);
 return {qa_only:true,config,trigger_event:trigger,delivery_state:'pending_notifications_module',sent:0};
}
export function createTournamentPromotionStore(pool){
 const withClient=async fn=>{const c=await pool.connect();try{await c.query('begin');await c.query("set local statement_timeout='5000ms'");const data=await fn(c);await c.query('commit');return data;}catch(e){await c.query('rollback');throw e;}finally{c.release();}};
 return {
  preview:(actor,sede,input)=>withClient(async c=>{const target=promotionTarget(input);const {today}=await authorizePromotion(c,actor,sede);return {...await readPromotionAudience(c,sede,target,today),target};}),
  get:(actor,sede,tid)=>withClient(async c=>{await authorizePromotion(c,actor,sede);const row=(await c.query('select config,trigger_event,delivery_state,created_at from public.torneo_promotion_config_qa where torneo_id=$1 and sede_id=$2',[tid,sede])).rows[0];if(!row)throw fail(404,'PROMOTION_NOT_CONFIGURED');return {...row,sent:0};}),
 };
}
