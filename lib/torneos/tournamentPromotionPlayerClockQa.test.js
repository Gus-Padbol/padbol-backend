import test from 'node:test';import assert from 'node:assert/strict';import {PGlite} from '@electric-sql/pglite';
import {createQaTournamentPlayerClock as create,playerTimeZone} from './tournamentPromotionPlayerClockQa.js';
import {registerMobilePushRoutes} from '../mobilePushNotifications.js';
const actor='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-000000000002';
const runtime={staging:true,mode:'staging',outboundDeliveryEnabled:false,backgroundJobsEnabled:false,pushSendEnabled:false},env={RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g',RENDER_EXTERNAL_URL:'https://padbol-backend-qa.onrender.com',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',RENDER_GIT_COMMIT:'a'.repeat(40)};
async function fixture(metadata=true){
 const db=new PGlite(),calls=[],released=[];let failAck=false,failRollback=false;
 await db.exec(`create table user_roles(user_id uuid,role text);create table push_notification_preferences(user_id uuid primary key,marketing_enabled boolean,transactional_enabled boolean,updated_at timestamptz${metadata?',time_zone text':''});insert into push_notification_preferences(user_id,marketing_enabled,transactional_enabled,updated_at)values('${actor}',false,true,'2026-12-01T12:00Z'),('${other}',true,false,'2026-12-01T12:00Z');`);
 const client={connectionParameters:{host:'db.vxikhdulhuvghfqeutnp.supabase.co',user:'postgres',database:'postgres'},release:destroy=>released.push(destroy),query:async(sql,args)=>{calls.push(sql);if(failRollback&&sql==='rollback')throw Error('rollback failed');const r=await db.query(sql,args);if(failAck&&sql.startsWith('update public.push_notification_preferences'))return {rows:[],rowCount:0};return {...r,rowCount:r.affectedRows??r.rows.length};}},pool={connect:async()=>client};
 return {db,calls,released,pool,api:create({pool,runtime,env}),failAck:()=>{failAck=true;},failRollback:()=>{failRollback=true;},close:()=>db.close()};
}
test('clock accepts actual IANA zones and never invents one from a country or venue',()=>{
 for(const z of ['America/Argentina/Buenos_Aires','Asia/Tokyo','UTC','Pacific/Kiritimati'])assert.equal(typeof playerTimeZone(z),'string');for(const z of [null,'','AR','Argentina','UTC+3',' America/Buenos_Aires','America/Buenos_Aires ',{},'x'.repeat(101)])assert.throws(()=>playerTimeZone(z),{code:'PUSH_PLAYER_CLOCK_INVALID'});
});
test('factory is inert outside QA and runtime guards remain false before every clock call',async()=>{
 let connections=0;const pool={connect:async()=>{connections++;throw Error('not expected');}};assert.equal(create({pool,runtime:{},env:{}}),null);for(const key of ['outboundDeliveryEnabled','backgroundJobsEnabled','pushSendEnabled'])await assert.rejects(create({pool,runtime:{...runtime,[key]:true},env}).read(actor),{code:'QA_RUNTIME_UNAVAILABLE'});assert.equal(connections,0);
});
test('missing additive field stays unavailable and never mutates the original preference rows',async()=>{
 const f=await fixture(false);try{assert.deepEqual(await f.api.read(actor),{timeZone:null,timeZoneWritable:false});await assert.rejects(f.api.write(actor,'Asia/Tokyo'),{code:'PUSH_PLAYER_CLOCK_UNAVAILABLE'});assert.equal(f.calls.some(s=>/^update|^insert/i.test(s)),false);assert.equal((await f.db.query('select count(*) from push_notification_preferences')).rows[0].count,2);}finally{await f.close();}
});
test('only the signed-in existing row clock changes; all consent values, timestamps and other account remain intact',async()=>{
 const f=await fixture();try{const before=(await f.db.query('select * from push_notification_preferences order by user_id')).rows;const saved=await f.api.write(actor,'Asia/Tokyo');assert.deepEqual(saved,{timeZone:'Asia/Tokyo',timeZoneWritable:true});assert.deepEqual(await f.api.read(actor),saved);const after=(await f.db.query('select * from push_notification_preferences order by user_id')).rows;assert.deepEqual(after[1],before[1]);assert.deepEqual({...after[0],time_zone:before[0].time_zone},before[0]);const mutations=f.calls.filter(s=>s.startsWith('update'));assert.equal(mutations.length,1);await f.api.write(actor,'Asia/Tokyo');assert.equal(f.calls.filter(s=>s.startsWith('update')).length,1);assert(!f.calls.some(s=>s.startsWith('insert')));}finally{await f.close();}
});
test('missing preference never creates consent; malformed stored zone stays unknown',async()=>{
 const f=await fixture();try{const absent='00000000-0000-4000-8000-000000000003';await assert.rejects(f.api.write(absent,'Asia/Tokyo'),{code:'PUSH_PREFERENCES_REQUIRED'});assert.deepEqual(await f.api.read(absent),{timeZone:null,timeZoneWritable:false});await f.db.query('update push_notification_preferences set time_zone=$1 where user_id=$2',['Argentina',actor]);assert.deepEqual(await f.api.read(actor),{timeZone:null,timeZoneWritable:true});assert.equal((await f.db.query('select count(*) from push_notification_preferences')).rows[0].count,2);}finally{await f.close();}
});
test('unconfirmed write rolls back and invalid actor/clock cannot reach storage',async()=>{
 const f=await fixture();try{f.failAck();await assert.rejects(f.api.write(actor,'Asia/Tokyo'),{code:'PUSH_PLAYER_CLOCK_UNCONFIRMED'});assert.equal((await f.db.query('select time_zone from push_notification_preferences where user_id=$1',[actor])).rows[0].time_zone,null);const count=f.calls.length;await assert.rejects(f.api.write('forged','Asia/Tokyo'),{code:'AUTH_REQUIRED'});await assert.rejects(f.api.write(actor,'AR'),{code:'PUSH_PLAYER_CLOCK_INVALID'});assert.equal(f.calls.length,count);assert.equal(f.released.at(-1),false);}finally{await f.close();}
});
function routes({user={id:actor},playerClock=null}={}){
 const handlers=new Map(),calls=[],preferences={transactionalEnabled:true,marketingEnabled:false,updatedAt:'preserved'};
 const app=Object.fromEntries(['get','post','patch','delete'].map(method=>[method,(path,handler)=>handlers.set(method+' '+path,handler)]));registerMobilePushRoutes(app,{playerClock,authUserFromBearer:async()=>user,pushService:{getPreferences:async id=>{calls.push(['read',id]);return preferences;},updatePreferences:async(id,body)=>{calls.push(['consent',id,body]);return preferences;}},logger:{error(){}}});
 return {calls,preferences,async request(method,body={}){const res={statusCode:200,status(value){this.statusCode=value;return this;},json(value){this.body=value;return this;}};await handlers.get(method+' /api/push-preferences')({body},res);return res;}};
}
test('existing preferences route binds clock to Bearer user and rejects mixing clock with a consent patch',async()=>{
 const writes=[],r=routes({playerClock:{read:async()=>({timeZone:'Asia/Tokyo',timeZoneWritable:true}),write:async(id,zone)=>{writes.push([id,zone]);return {timeZone:zone,timeZoneWritable:true};}}});assert.deepEqual((await r.request('get')).body,{...r.preferences,timeZone:'Asia/Tokyo',timeZoneWritable:true});assert.equal((await r.request('patch',{timeZone:'Asia/Tokyo'})).statusCode,200);assert.deepEqual(writes,[[actor,'Asia/Tokyo']]);for(const body of [{timeZone:'Asia/Tokyo',userId:other},{timeZone:'Asia/Tokyo',marketingEnabled:true}])assert.equal((await r.request('patch',body)).statusCode,400);assert.equal(r.calls.some(c=>c[0]==='consent'),false);assert.equal(writes.length,1);
});
test('legacy route payloads remain identical and unauthenticated or unavailable clock requests do not write',async()=>{
 const legacy=routes();assert.deepEqual((await legacy.request('get')).body,legacy.preferences);assert.equal((await legacy.request('patch',{timeZone:'Asia/Tokyo'})).statusCode,503);await legacy.request('patch',{marketingEnabled:false});assert.equal(legacy.calls.filter(c=>c[0]==='consent').length,1);const anon=routes({user:null,playerClock:{write:()=>{throw Error('must not write');}}});assert.equal((await anon.request('patch',{timeZone:'Asia/Tokyo'})).statusCode,401);assert.equal(anon.calls.length,0);
});
