import {DateTime} from 'luxon';
import {promotionConfig,promotionTarget,matchesPromotion} from './tournamentPromotionQa.js';
import {tournamentPromotionDeliveryTime} from './tournamentPromotionDeliveryTime.js';
const fail=code=>Object.assign(new Error(code),{status:409,code});
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const id=value=>{const n=Number(value);if(!/^[1-9]\d*$/.test(String(value))||!Number.isSafeInteger(n))throw fail('PROMOTION_ID_INVALID');return n;};
const summary=state=>({state,matching:0,eligibleOptedIn:0,unknownProfiles:0,unknownClocks:0,jobs:[]});
export function tournamentPromotionMessage(tournament,venue,{lightning=false}={}){
 const name=typeof tournament?.nombre==='string'?tournament.nombre.trim():'',club=typeof venue?.nombre==='string'?venue.nombre.trim():'';
 const start=DateTime.fromISO(String(tournament?.fecha_inicio||''),{zone:'UTC'}),end=tournament?.fecha_fin?DateTime.fromISO(String(tournament.fecha_fin),{zone:'UTC'}):start;
 if(!name||!club||!start.isValid||!end.isValid||end.toMillis()<start.toMillis())throw fail('PROMOTION_MESSAGE_FACTS_UNKNOWN');
 const date=d=>d.setLocale('es').toFormat('d LLL').replace(/\./g,''),dates=date(start)+(end.toISODate()!==start.toISODate()?' - '+date(end):'');
 const amount=tournament.inscripcion_monto,currency=String(tournament.inscripcion_moneda||'').trim().toUpperCase();
 const price=amount!=null&&String(amount).trim()!==''&&Number.isFinite(Number(amount))&&Number(amount)>0&&/^[A-Z]{3}$/.test(currency)?' · '+new Intl.NumberFormat('es-AR',{style:'currency',currency,currencyDisplay:'code'}).format(Number(amount)):'';
 return {title:`${club} organiza un torneo`,body:`${name} · ${dates} · ${lightning?'¿Juegas? Reclama tu lugar.':'Inscripción abierta. ¡Inscríbete!'}${price}`};
}
/** Internal server plan only: no query, mutation, timer, delivery or public IDs.
 * A zero/old contract can NEVER turn historical default-on configs into sends.
 * The caller must still attest QA and recheck eligibility inside persistence. */
export function planTournamentPromotion({contractVersion=0,config,tournament,venue,window,fipaAuthorized=false,profiles=[],actorId,now=new Date()}={}){
 if(contractVersion!==1)return summary('pending_contract');
 const saved=promotionConfig(config);if(!saved.activo)return summary('not_requested');
 const tid=id(tournament?.id),sede=id(tournament?.sede_id);
 if(id(venue?.id)!==sede||!UUID.test(String(actorId||'')))throw fail('PROMOTION_SCOPE_INVALID');
 if(!window||window.qa_only!==true||id(window.torneo_id)!==tid||!['abierta','relampago'].includes(window.modo))throw fail('PROMOTION_WINDOW_UNVERIFIED');
 if(['cancelado','cancelada','finalizado','finalizada','en_curso','en_juego','activo','jugando'].includes(String(tournament.estado||'').toLowerCase()))return summary('not_open');
 const official=tournament.oficial===true||['club_oficial','nacional','internacional','mundial','fipa'].includes(tournament.nivel_torneo);
 if(official&&fipaAuthorized!==true)return summary('pending_fipa');
 if(window.modo!=='relampago'&&window.permite_inscripcion!==true)return summary('not_open');
 if(!(now instanceof Date)||!Number.isFinite(now.getTime())||typeof venue.timezone!=='string'||!venue.timezone)throw fail('PROMOTION_CLOCK_UNVERIFIED');
 const venueNow=DateTime.fromJSDate(now,{zone:venue.timezone});if(!venueNow.isValid)throw fail('PROMOTION_CLOCK_UNVERIFIED');
 const target=promotionTarget(tournament),today=venueNow.toISODate(),result=summary('planned'),seen=new Set();
 const message=tournamentPromotionMessage(tournament,venue,{lightning:window.modo==='relampago'});
 if(!Array.isArray(profiles)||profiles.length>5000)throw fail('PROMOTION_AUDIENCE_UNVERIFIED');
 for(const profile of profiles){
  const uid=String(profile?.user_id||'');if(!UUID.test(uid)){result.unknownProfiles++;continue;}
  if(seen.has(uid))throw fail('PROMOTION_AUDIENCE_DUPLICATE');seen.add(uid);
  const match=matchesPromotion(profile,target,today);
  if(match==='unknown'){result.unknownProfiles++;continue;}if(match!=='matching')continue;
  result.matching++;if(profile.marketing_enabled!==true)continue;result.eligibleOptedIn++;
  let schedule=null;try{schedule=tournamentPromotionDeliveryTime({timeZone:profile.time_zone,now});}catch(error){if(error.code!=='PROMOTION_PLAYER_CLOCK_UNKNOWN')throw error;result.unknownClocks++;}
  result.jobs.push({idempotency_key:`j38:v1:${tid}:${uid}`,source:'qa_tournament_notice_queue_v1',category:'marketing',event_type:'torneo_nuevo',title:message.title,body:message.body,actor_user_id:actorId,recipient_count:1,
   payload:{contract_version:1,torneo_id:tid,sede_id:sede,user_id:uid,time_zone:schedule?.timeZone??null,not_before:schedule?.notBefore??null,phase:schedule?'queued':'waiting_clock'}});
 }
 return result;
}
/** Public/admin projection never includes an audience identifier or profile fact. */
export function promotionPlanSummary(plan){return {state:plan.state,matching_players:plan.matching,eligible_opted_in:plan.eligibleOptedIn,unknown_profiles:plan.unknownProfiles,unknown_player_clocks:plan.unknownClocks,planned:plan.jobs.length,sent:0};}
