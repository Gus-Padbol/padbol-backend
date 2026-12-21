import {DateTime} from 'luxon';
import {buildQaTournamentPromotionPushData,sanitizeTournamentPromotionPushData} from './tournamentPromotionPushData.js';
import {tournamentPromotionDeliveryTime} from './tournamentPromotionDeliveryTime.js';

const fail=code=>Object.assign(new Error(code),{status:409,code});
const CATEGORY='PADBOL_TOURNAMENT_V1',CHANNEL='padbol_torneos_clubes';
const positive=value=>Number.isSafeInteger(Number(value))&&Number(value)>0&&/^[1-9]\d*$/.test(String(value));
/** Public QA/DEV images only; no fetch, cookies, signed URLs or remote fallback. */
export function publicQaTournamentImage(raw){
 if(typeof raw!=='string'||!raw||raw.length>2048||/[\\\s]/.test(raw))return null;
 try{
  const u=new URL(raw),segments=raw.replace(/^https:\/\/[^/]+/i,'').split('/').map(decodeURIComponent);
  if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.port||segments.some(s=>s==='.'||s==='..'||s.includes('\\')||s.includes('/')))return null;
  if(u.hostname==='vxikhdulhuvghfqeutnp.supabase.co'&&u.pathname.startsWith('/storage/v1/object/public/'))return u.href;
  if(u.hostname==='padbol-match-dev-juanpi.vercel.app'&&['/images/','/assets/','/static/media/','/landing-assets/'].some(p=>u.pathname.startsWith(p)))return u.href;
 }catch{}
 return null;
}
/** Prepared descriptor from freshly read rows. Does not dispatch or activate J38. */
export function buildQaTournamentPromotionPresentation({job,tournament,venue,window,timeZone,fipaAuthorized=false,now=new Date()}={}){
 const data=buildQaTournamentPromotionPushData(job),same=(raw,n)=>positive(raw)&&Number(raw)===n;
 if(!same(tournament?.id,data.torneo_id)||!same(tournament.sede_id,data.sede_id)||!same(venue?.id,data.sede_id)||window?.qa_only!==true||!same(window.torneo_id,data.torneo_id)||!['abierta','relampago'].includes(window.modo)||window.modo!=='relampago'&&window.permite_inscripcion!==true||['cancelado','cancelada','finalizado','finalizada','en_curso','en_juego','activo','jugando'].includes(String(tournament.estado||'').toLowerCase()))throw fail('PROMOTION_PRESENTATION_SCOPE_INVALID');
 if(!String(tournament.estado||'').trim()||(tournament.oficial===true||['club_oficial','nacional','internacional','mundial','fipa'].includes(tournament.nivel_torneo))&&fipaAuthorized!==true)throw fail('PROMOTION_PRESENTATION_SCOPE_INVALID');
 const schedule=tournamentPromotionDeliveryTime({timeZone,now});if(schedule.quiet)throw fail('PROMOTION_QUIET_HOURS');
 let deadline=DateTime.fromJSDate(now,{zone:schedule.timeZone}).startOf('day').set({hour:22}).toMillis();
 if(window.modo==='abierta'){
  const close=typeof window.closes_at==='string'?Date.parse(window.closes_at):NaN;if(!Number.isFinite(close))throw fail('PROMOTION_WINDOW_UNVERIFIED');deadline=Math.min(deadline,close);
 }
 const image=[tournament.foto_url,tournament.imagen_url,tournament.portada_url,venue.foto_portada,venue.foto_url].map(publicQaTournamentImage).find(Boolean)||null;
 const descriptor={contractVersion:1,timeZone:schedule.timeZone,expiresAt:new Date(deadline).toISOString(),image};
 qaTournamentPromotionExpoFields(data,descriptor,now);return descriptor;
}
/** Recheck the player's local clock immediately before the single provider call.
 * Time zone and internal deadline never leave in the Expo wire message. */
export function qaTournamentPromotionExpoFields(raw,descriptor,now=new Date()){
 const data=sanitizeTournamentPromotionPushData(raw);
 if(data.deepLink!==`padbolmatchqa://torneo/${data.torneo_id}`||!descriptor||descriptor.contractVersion!==1||Object.keys(descriptor).some(k=>!['contractVersion','timeZone','expiresAt','image'].includes(k)))throw fail('PROMOTION_PRESENTATION_INVALID');
 const schedule=tournamentPromotionDeliveryTime({timeZone:descriptor.timeZone,now});if(schedule.quiet)throw fail('PROMOTION_QUIET_HOURS');
 const deadline=typeof descriptor.expiresAt==='string'?Date.parse(descriptor.expiresAt):NaN,quietStart=DateTime.fromJSDate(now,{zone:schedule.timeZone}).startOf('day').set({hour:22}).toMillis();
 if(!Number.isFinite(deadline))throw fail('PROMOTION_PRESENTATION_INVALID');
 const expiration=Math.floor(Math.min(deadline,quietStart)/1000),ttl=Math.floor(expiration-now.getTime()/1000);
 if(ttl<1||ttl>13*3600)throw fail('PROMOTION_PRESENTATION_EXPIRED');
 const image=descriptor.image==null?null:publicQaTournamentImage(descriptor.image);if(descriptor.image!=null&&!image)throw fail('PROMOTION_PRESENTATION_INVALID');
 const collapseId=`j38-t${data.torneo_id}-n${data.notification_id}`;
 return {categoryId:CATEGORY,channelId:CHANNEL,collapseId,tag:collapseId,ttl,expiration,...(image?{richContent:{image},mutableContent:true}:{})};
}
