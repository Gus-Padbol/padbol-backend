import test from 'node:test';import assert from 'node:assert/strict';
import {sanitizePushData} from '../mobilePushNotifications.js';
import {buildQaTournamentPromotionPushData,qaTournamentPromotionTransportKey} from './tournamentPromotionPushData.js';
const uid='00000000-0000-4000-8000-000000000001';
const job={source:'qa_tournament_notice_queue_v1',category:'marketing',event_type:'torneo_nuevo',idempotency_key:`j38:v1:33:${uid}`,payload:{contract_version:1,torneo_id:33,sede_id:4,user_id:uid,inbox:{state:'created',notification_id:12}}};
test('v1 queue receipt survives the existing transport sanitizer with exact owned native identifiers',()=>{
 const data=buildQaTournamentPromotionPushData(job);assert.deepEqual(sanitizePushData(data),data);assert.equal(data.deepLink,'padbolmatchqa://torneo/33');assert.equal(data.webDeepLink,'/torneos/33');assert.equal(data.notification_id,12);assert.equal(data.recipient_user_id,uid);assert.equal(data.params.torneoId,33);
 assert.equal(qaTournamentPromotionTransportKey(job),`j38:os:v1:33:${uid}`);assert.notEqual(qaTournamentPromotionTransportKey(job),job.idempotency_key);
});
test('a v1 push cannot route to another tournament, row, venue or arbitrary URL',()=>{
 const data=buildQaTournamentPromotionPushData(job);
 for(const extra of [{torneo_id:true},{sede_id:-1},{notification_id:0},{recipient_user_id:'guest'},{route:'AdminDashboard'},{params:{torneoId:34}},{notificationId:13},{deepLink:'https://untrusted.invalid'},{webDeepLink:'/admin'}])assert.throws(()=>sanitizePushData({...data,...extra}),{code:'PUSH_TOURNAMENT_CONTRACT_INVALID'});
});
test('projection never forwards profile fields, credentials or a payload-supplied WhatsApp destination',()=>{
 const data=buildQaTournamentPromotionPushData(job),clean=sanitizePushData({...data,email:'PRIVATE',token:'PRIVATE',fecha_nacimiento:'PRIVATE',whatsapp:'PRIVATE',url:'PRIVATE'});assert(!JSON.stringify(clean).includes('PRIVATE'));assert.equal(Object.keys(clean).length,11);
});
test('missing inbox receipt, other queue source or conflicting key never constructs transport data',()=>{
 for(const value of [{...job,source:'other'},{...job,idempotency_key:'wrong'},{...job,payload:{...job.payload,inbox:null}},{...job,payload:{...job.payload,user_id:null}}])assert.throws(()=>buildQaTournamentPromotionPushData(value),{code:'PUSH_TOURNAMENT_CONTRACT_INVALID'});
});
test('legacy tournament notifications without an explicit v1 contract retain their existing sanitizer behavior',()=>{
 assert.deepEqual(sanitizePushData({type:'torneo_nuevo',route:'TorneoDetalle',params:{torneoId:33},notificationId:12}),{type:'torneo_nuevo',route:'TorneoDetalle',params:{torneoId:33},notificationId:12});
 assert.deepEqual(sanitizePushData({type:'torneo_nuevo',contract_version:0,route:'TorneoDetalle',params:{torneoId:33}}),{type:'torneo_nuevo',route:'TorneoDetalle',params:{torneoId:33}});
});
