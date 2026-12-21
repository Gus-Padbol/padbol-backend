import test from 'node:test';import assert from 'node:assert/strict';
import {buildQaTournamentPromotionPresentation as build,publicQaTournamentImage as image,qaTournamentPromotionExpoFields as fields} from './tournamentPromotionPresentation.js';
import {buildQaTournamentPromotionPushData} from './tournamentPromotionPushData.js';
import {sendExpoPushNotifications,createMobilePushService} from '../mobilePushNotifications.js';
const uid='00000000-0000-4000-8000-000000000001',now=new Date('2026-12-21T15:00:00Z'),cover='https://vxikhdulhuvghfqeutnp.supabase.co/storage/v1/object/public/torneos/33.png';
const job={source:'qa_tournament_notice_queue_v1',category:'marketing',event_type:'torneo_nuevo',idempotency_key:`j38:v1:33:${uid}`,payload:{contract_version:1,torneo_id:33,sede_id:4,user_id:uid,inbox:{state:'created',notification_id:12}}};
const input=()=>({job:structuredClone(job),tournament:{id:33,sede_id:4,estado:'inscripcion',nivel_torneo:'club_no_oficial',foto_url:cover},venue:{id:4,foto_url:'https://padbol-match-dev-juanpi.vercel.app/images/sede.png'},window:{qa_only:true,torneo_id:33,modo:'abierta',permite_inscripcion:true,closes_at:'2026-12-24T03:00:00Z'},timeZone:'America/Argentina/Buenos_Aires',now});
const data=buildQaTournamentPromotionPushData(job),token={token:'ExponentPushToken[AbCdEf1234567890]',userId:uid,id:1},success={ok:true,status:200,json:async()=>({data:[{status:'ok',id:'synthetic-ticket'}]})};
const send=extra=>sendExpoPushNotifications({title:'Sede QA organiza un torneo',body:'Inscripción abierta',tokens:[token],data,tournamentPresentation:build(input()),now:()=>now,...extra});
test('actual tournament cover and native category/channel survive only as documented Expo fields',()=>{
 const descriptor=build(input()),wire=fields(data,descriptor,now);assert.equal(descriptor.image,cover);assert.equal(wire.categoryId,'PADBOL_TOURNAMENT_V1');assert.equal(wire.channelId,'padbol_torneos_clubes');assert.deepEqual(wire.richContent,{image:cover});assert.equal(wire.mutableContent,true);assert.equal(wire.ttl,10*3600);assert.equal(wire.expiration,Date.parse('2026-12-22T01:00:00Z')/1000);assert.equal(wire.collapseId,'j38-t33-n12');assert.equal(wire.tag,wire.collapseId);assert(!JSON.stringify(wire).includes(uid));assert(!JSON.stringify(wire).includes('timeZone'));
});
test('missing cover uses an actual public venue image or plain content, never an invented cover',()=>{
 const f=input();delete f.tournament.foto_url;assert.equal(build(f).image,f.venue.foto_url);f.venue.foto_url='https://private.invalid/image.png';const wire=fields(data,build(f),now);assert.equal(wire.richContent,undefined);assert.equal(wire.mutableContent,undefined);assert.equal(wire.categoryId,'PADBOL_TOURNAMENT_V1');
});
test('private/signed/arbitrary images and path tricks never enter the prepared notification',()=>{
 for(const raw of ['http://vxikhdulhuvghfqeutnp.supabase.co/storage/v1/object/public/a.png',cover+'?token=PRIVATE',cover+'#fragment','https://user:pass@vxikhdulhuvghfqeutnp.supabase.co/storage/v1/object/public/a.png','https://vxikhdulhuvghfqeutnp.supabase.co/storage/v1/object/sign/a.png','https://127.0.0.1/a.png','https://padbol-match-dev-juanpi.vercel.app/admin/a.png','https://padbol-match-dev-juanpi.vercel.app/images/a/../b.png','https://padbol-match-dev-juanpi.vercel.app/images/a/%2e%2e/b.png','https://padbol-match-dev-juanpi.vercel.app/images/a%2fb.png'])assert.equal(image(raw),null,raw);
 assert.equal(image(cover),cover);assert.throws(()=>fields(data,{...build(input()),image:cover+'?token=PRIVATE'},now),{code:'PROMOTION_PRESENTATION_INVALID'});
});
test('scope, current registration and explicit FIPA readiness must match before creating a descriptor',()=>{
 for(const patch of [{tournament:{...input().tournament,id:34}},{venue:{id:5}},{tournament:{...input().tournament,estado:'finalizado'}},{window:{...input().window,torneo_id:34}},{window:{...input().window,permite_inscripcion:false}},{window:{...input().window,closes_at:null}},{tournament:{...input().tournament,nivel_torneo:'club_oficial'}}])assert.throws(()=>build({...input(),...patch}));
 assert.doesNotThrow(()=>build({...input(),tournament:{...input().tournament,nivel_torneo:'club_oficial'},fipaAuthorized:true}));
});
test('the actual player clock and registration deadline cap provider retention at the earlier boundary',()=>{
 const f=input();f.window.closes_at='2026-12-21T15:01:30Z';const descriptor=build(f);assert.equal(fields(data,descriptor,now).ttl,90);assert.equal(fields(data,descriptor,new Date('2026-12-21T15:01:00Z')).ttl,30);assert.throws(()=>fields(data,descriptor,new Date('2026-12-21T15:01:30Z')),{code:'PROMOTION_PRESENTATION_EXPIRED'});
 for(const at of ['2026-12-22T01:00:00Z','2026-12-21T11:59:59Z'])assert.throws(()=>build({...input(),now:new Date(at)}),{code:'PROMOTION_QUIET_HOURS'});
 assert.throws(()=>build({...input(),timeZone:null}),{code:'PROMOTION_PLAYER_CLOCK_UNKNOWN'});
 const foreign=build({...input(),timeZone:'Asia/Tokyo',now:new Date('2026-12-21T10:00Z')});assert.equal(fields(data,foreign,new Date('2026-12-21T10:00Z')).ttl,3*3600);
});
test('actual existing sender produces the v1 rich/action wire once using only the intended recipient',async()=>{
 const calls=[];const result=await send({fetchImpl:async(url,options)=>{calls.push(JSON.parse(options.body));return success;}});assert.equal(calls.length,1);assert.equal(result.accepted,1);const wire=calls[0][0];assert.deepEqual(wire.data,data);assert.equal(wire.to,token.token);assert.equal(wire.categoryId,'PADBOL_TOURNAMENT_V1');assert.equal(wire.richContent.image,cover);assert.equal(wire.mutableContent,true);assert(!Object.hasOwn(wire,'timeZone'));
});
test('ambiguous provider response is never retried automatically for a v1 tournament notice',async()=>{
 for(const kind of ['network','429']){let calls=0,sleeps=0;await assert.rejects(send({maxAttempts:9,fetchImpl:async()=>{calls++;if(kind==='network')throw Error('ack lost');return {ok:false,status:429,json:async()=>({message:'try later'})};},sleepImpl:async()=>sleeps++}));assert.equal(calls,1);assert.equal(sleeps,0);}
});
test('a clock rollover immediately before transport blocks the call even after earlier checks passed',async()=>{
 let tick=0,calls=0;const before=new Date('2026-12-22T00:59:58Z'),descriptor=build({...input(),now:before});await assert.rejects(send({tournamentPresentation:descriptor,now:()=>tick++===0?before:new Date('2026-12-22T01:00:00Z'),fetchImpl:async()=>{calls++;return success;}}),{code:'PROMOTION_QUIET_HOURS'});assert.equal(calls,0);
});
test('unknown presentation, duplicate devices or another account cannot send a v1 notice',async()=>{
 for(const extra of [{tournamentPresentation:null},{tokens:[{...token,userId:'00000000-0000-4000-8000-000000000002'}]},{tokens:[token,token]},{tokens:[token.token]}]){let calls=0;await assert.rejects(send({...extra,fetchImpl:async()=>{calls++;return success;}}));assert.equal(calls,0);}
});
test('service rejects a mismatched OS key, source, category or audience before creating any delivery job',async()=>{
 let mutations=0;const service=createMobilePushService({supabaseAdmin:{from(){mutations++;throw Error('must not write');}},serviceRoleConfigured:true,sendEnabled:true,now:()=>now});const valid={idempotencyKey:`j38:os:v1:33:${uid}`,source:'qa_tournament_notice_transport_v1',category:'marketing',userIds:[uid],title:'QA',body:'QA notice',data,tournamentPresentation:build(input())};
 for(const patch of [{category:'transactional'},{source:'manual'},{idempotencyKey:job.idempotency_key},{userIds:[uid,'00000000-0000-4000-8000-000000000002']}])await assert.rejects(service.dispatch({...valid,...patch}),{code:'PUSH_TOURNAMENT_RECIPIENT_INVALID'});assert.equal(mutations,0);
 const disabled=createMobilePushService({supabaseAdmin:{},serviceRoleConfigured:true,sendEnabled:false});await assert.rejects(disabled.dispatch(valid),{code:'PUSH_SEND_DISABLED'});
});
function storage(marketing=true){
 const tables={push_delivery_jobs:[],push_delivery_attempts:[],push_tokens:[{id:1,user_id:uid,expo_push_token:token.token,platform:'ios',device_id:'synthetic-device',language:'es',enabled:true,revoked_at:null,invalidated_at:null}],push_notification_preferences:[{user_id:uid,marketing_enabled:marketing,transactional_enabled:true}]};
 const supabaseAdmin={from(table){assert(Object.hasOwn(tables,table));let action='select',value=null,predicates=[];
  function result(){const rows=tables[table].filter(row=>predicates.every(fn=>fn(row)));if(action==='insert'){const values=Array.isArray(value)?value:[value];if(table==='push_delivery_jobs'&&tables[table].some(r=>r.idempotency_key===value.idempotency_key))return {data:null,error:{code:'23505'}};const added=values.map(v=>({...structuredClone(v),id:tables[table].length+1}));tables[table].push(...added);return {data:added,error:null};}if(action==='update')for(const row of rows)Object.assign(row,structuredClone(value));return {data:structuredClone(rows),error:null};}
  const q={select(){return q;},insert(v){action='insert';value=v;return q;},update(v){action='update';value=v;return q;},eq(k,v){predicates.push(r=>r[k]===v);return q;},in(k,values){predicates.push(r=>values.includes(r[k]));return q;},is(){return q;},range(){return Promise.resolve(result());},single:async()=>{const r=result();return {...r,data:r.data?.[0]??null};},maybeSingle:async()=>{const r=result();return {...r,data:r.data?.[0]??null};},then(resolve,reject){return Promise.resolve(result()).then(resolve,reject);}};return q;
 }};return {supabaseAdmin,tables};
}
const dispatchArgs=()=>({idempotencyKey:`j38:os:v1:33:${uid}`,source:'qa_tournament_notice_transport_v1',category:'marketing',userIds:[uid],title:'Sede QA organiza un torneo',body:'Inscripción abierta',data,tournamentPresentation:build(input())});
test('real service pipeline checks existing marketing consent, sends action/image wire and audits a single OS job',async()=>{
 for(const consent of [false,true]){const f=storage(consent),calls=[];const service=createMobilePushService({supabaseAdmin:f.supabaseAdmin,serviceRoleConfigured:true,now:()=>now,fetchImpl:async(url,options)=>{calls.push(JSON.parse(options.body));return success;}});const first=await service.dispatch(dispatchArgs()),again=await service.dispatch(dispatchArgs());assert.equal(calls.length,consent?1:0);assert.equal(first.status,consent?'sent':'no_tokens');assert.equal(again.duplicate,true);assert.equal(f.tables.push_delivery_jobs.length,1);assert.equal(f.tables.push_delivery_attempts.length,consent?1:0);if(consent){assert.equal(calls[0][0].categoryId,'PADBOL_TOURNAMENT_V1');assert.equal(calls[0][0].richContent.image,cover);assert.equal(calls[0][0].data.recipient_user_id,uid);}}
});
test('lost provider ACK leaves the original audited OS job and a repeat invocation never sends again',async()=>{
 const f=storage(),service=createMobilePushService({supabaseAdmin:f.supabaseAdmin,serviceRoleConfigured:true,now:()=>now,fetchImpl:async()=>{throw Error('ack lost');},logger:{warn(){}}});await assert.rejects(service.dispatch(dispatchArgs()));assert.equal(f.tables.push_delivery_jobs.length,1);assert.equal(f.tables.push_delivery_jobs[0].status,'failed');const again=await service.dispatch(dispatchArgs());assert.equal(again.duplicate,true);assert.equal(again.status,'failed');assert.equal(f.tables.push_delivery_jobs.length,1);assert.equal(f.tables.push_delivery_attempts.length,0);
});
