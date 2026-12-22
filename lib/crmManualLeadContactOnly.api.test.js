import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommercialTeamApi} from './crmCommercialTeamApi.js';

const ACTOR='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ID='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CONTACT='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const user={id:ACTOR,email:'advisor@example.invalid',superadmin:true};
const make=(db,pool=null)=>createCommercialTeamApi({db,pool,sendClaimed:async()=>{},resolveTrustedSuperadmin:async()=>false});

test('contact-only API rejects a server-denied actor before connecting, regardless of client claim',async()=>{
  let connects=0;
  const db={async rpc(name,args){assert.equal(name,'crm_commercial_team_role');assert.equal(args.p_superadmin,false);return {data:null};}};
  const api=make(db,{connect(){connects++;throw Error('must not connect');}});
  await assert.rejects(api.manualUpdate(user,ID,{contactOnly:true,name:'QA'}),{status:403,code:'FORBIDDEN'});
  assert.equal(connects,0);
});

test('contact-only API uses the transactional branch and fails closed without its pool',async()=>{
  let fromCalls=0;
  const db={async rpc(){return {data:'advisor'};},from(){fromCalls++;throw Error('legacy path must not run');}};
  await assert.rejects(make(db).manualUpdate(user,ID,{contactOnly:true,name:'QA'}),{status:503,code:'MANUAL_POOL_UNAVAILABLE'});
  assert.equal(fromCalls,0);
});

test('legacy manual update remains on its existing branch without contactOnly=true',async()=>{
  const sentinel=Error('legacy read boundary');let fromCalls=0;
  const db={async rpc(){return {data:'advisor'};},from(){fromCalls++;throw sentinel;}};
  for(const payload of [{name:'QA'},{contactOnly:false,name:'QA'}]) {
    await assert.rejects(make(db).manualUpdate(user,ID,payload),error=>error===sentinel);
  }
  assert.equal(fromCalls,2);
});

test('transaction authority comes from the server context and denied case makes no writes',async()=>{
  const calls=[];
  const db={async rpc(){return {data:'advisor'};}};
  let released=false;
  const pool={async connect(){return {async query(sql,params){
    calls.push({sql,params});
    if(sql.includes('crm_conversations')&&sql.includes('FOR UPDATE'))return {rows:[{id:ID,contact_id:CONTACT,origin:'manual',qualification_data:{}}]};
    if(sql.includes('crm_commercial_form_cases'))return {rows:[{conversation_id:ID,assigned_user_id:CONTACT}]};
    if(sql.includes('crm_contacts'))return {rows:[{id:CONTACT,nombre:'QA',email_normalized:'qa@example.invalid'}]};
    if(sql.includes('case_allowed'))return {rows:[{allowed:false}]};
    return {rows:[]};
  },release(){released=true;}};}};
  await assert.rejects(make(db,pool).manualUpdate(user,ID,{contactOnly:true,name:'QA changed'}),{status:404,code:'MANUAL_NOT_FOUND'});
  assert.deepEqual(calls.find(x=>x.sql.includes('case_allowed')).params,[ACTOR,false,CONTACT]);
  assert.equal(calls.some(x=>/^(UPDATE|INSERT|COMMIT)/.test(x.sql)),false);
  assert.equal(calls.at(-1).sql,'ROLLBACK');
  assert.equal(released,true);
});
