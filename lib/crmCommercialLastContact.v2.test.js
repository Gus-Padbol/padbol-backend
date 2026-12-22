import test from 'node:test';
import assert from 'node:assert/strict';
import {commercialLastContactMap,isConfirmedReplyStatus,isExplicitManagementActivity} from './crmCommercialMetadata.js';

const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',C='33333333-3333-4333-8333-333333333333';
function row(conv,data){return {conversation_id:conv,...data};}
function fakeDb(tables,{failTable=null}={}){
 const calls=[];
 return {calls,from(table){
  calls.push(table);
  const state={table,filters:[],order:[],range:null};
  const api={
   select(){return api;},
   in(col,values){state.filters.push([col,new Set((values||[]).map(String))]);return api;},
   eq(col,value){state.filters.push([col,new Set([String(value)])]);return api;},
   order(col,opts){state.order.push([col,opts?.ascending===false?-1:1]);return api;},
   range(from,to){state.range=[from,to];return api;},
   then(resolve,reject){return Promise.resolve().then(()=>{
    if(table===failTable)throw Error('read failed');
    let rows=(tables[table]||[]).filter(r=>state.filters.every(([col,set])=>set.has(String(r[col]))));
    for(const [col,dir] of [...state.order].reverse())rows=[...rows].sort((a,b)=>{const av=String(a[col]??''),bv=String(b[col]??'');return av<bv?-dir:av>bv?dir:0;});
    if(state.range)rows=rows.slice(state.range[0],state.range[1]+1);
    return {data:rows,error:null};
   }).then(resolve,reject);}
  };
  return api;
 }};
}

test('only confirmed send states, explicit human management and completed calls count as contact',async()=>{
 const tables={
  crm_replies:[
   row(A,{id:'r1',status:'pending',created_at:'2026-12-22T09:00:00Z'}),
   row(A,{id:'r2',status:'failed',created_at:'2026-12-22T10:00:00Z'}),
   row(A,{id:'r3',status:'cancelled',created_at:'2026-12-22T11:00:00Z'}),
   row(A,{id:'r4',status:'sent',created_at:'2026-12-22T12:00:00Z'}),
   row(B,{id:'r5',status:'pending',created_at:'2026-12-22T13:00:00Z'}),
  ],
  crm_activities:[
   row(A,{id:'a1',activity_type:'note',summary:'Bienvenida por WhatsApp aceptada por el proveedor de mensajería. El contacto humano sigue pendiente.',author:'automation:form_welcome',created_at:'2026-12-22T12:30:00Z'}),
   row(A,{id:'a2',activity_type:'note',summary:'Asignación de soporte al operador autorizado',author:'advisor@example.com',created_at:'2026-12-22T12:40:00Z'}),
   row(A,{id:'a3',activity_type:'note',summary:'Respuesta del contacto recibida por correo.',author:'system:email-return',created_at:'2026-12-22T12:50:00Z'}),
   row(A,{id:'a4',activity_type:'email',summary:'Correo enviado al contacto',author:'advisor@example.com',created_at:'2026-12-22T13:00:00Z'}),
   row(B,{id:'a5',activity_type:'note',summary:'Nota de derivación',author:'system',created_at:'2026-12-22T14:00:00Z'}),
  ],
  crm_commercial_team_calls:[
   row(A,{id:'c1',status:'pending',completed_at:null,created_at:'2026-12-22T13:30:00Z'}),
   row(A,{id:'c2',status:'completed',completed_at:'2026-12-22T14:30:00Z'}),
   row(B,{id:'c3',status:'pending',completed_at:null,created_at:'2026-12-22T15:00:00Z'}),
  ],
 };
 const map=await commercialLastContactMap(fakeDb(tables),{conversationIds:[A,B]});
 assert.equal(map.get(A).lastContactAt,'2026-12-22T14:30:00.000Z');
 assert.equal(map.get(A).lastContactVerified,true);
 assert.equal(map.get(B).lastContactAt,null);
 assert.equal(map.get(B).lastContactVerified,true);
 assert.equal(isConfirmedReplyStatus('sent'),true);
 assert.equal(isConfirmedReplyStatus('pending'),false);
 assert.equal(isConfirmedReplyStatus('failed'),false);
 assert.equal(isConfirmedReplyStatus('cancelled'),false);
 assert.equal(isExplicitManagementActivity({activity_type:'note',summary:'Asignación de soporte al operador autorizado',author:'a@b.c'}),false);
 assert.equal(isExplicitManagementActivity({activity_type:'note',summary:'Respuesta del contacto recibida por correo.',author:'a@b.c'}),false);
 assert.equal(isExplicitManagementActivity({activity_type:'note',summary:'Bienvenida por WhatsApp aceptada',author:'a@b.c'}),false);
 assert.equal(isExplicitManagementActivity({activity_type:'note',summary:'Nota humana',author:'a@b.c'}),true);
});

test('a failed read returns unknown/verified false, never Sin contactar or Contactados',async()=>{
 const tables={crm_replies:[row(A,{id:'r1',status:'sent',created_at:'2026-12-22T12:00:00Z'})],crm_activities:[],crm_commercial_team_calls:[]};
 const map=await commercialLastContactMap(fakeDb(tables,{failTable:'crm_activities'}),{conversationIds:[A,C]});
 assert.deepEqual(map.get(A),{lastContactAt:null,lastContactVerified:false});
 assert.deepEqual(map.get(C),{lastContactAt:null,lastContactVerified:false});
});

test('large histories paginate across pages and retain the latest confirmed contact',async()=>{
 const replies=[];const start=Date.parse('2026-12-01T00:00:00Z');
 for(let i=0;i<1200;i++)replies.push(row(A,{id:`r${String(i).padStart(4,'0')}`,status:'sent',created_at:new Date(start+i*1000).toISOString()}));
 replies.push(row(B,{id:'b-old',status:'delivered',created_at:'2026-12-20T10:00:00Z'}));
 const db=fakeDb({crm_replies:replies,crm_activities:[],crm_commercial_team_calls:[]});
 const map=await commercialLastContactMap(db,{conversationIds:[A,B]});
 assert.equal(map.get(A).lastContactAt,new Date(start+1199*1000).toISOString());
 assert.equal(map.get(B).lastContactAt,'2026-12-20T10:00:00.000Z');
 assert.equal(map.get(A).lastContactVerified,true);
 assert.ok(db.calls.filter((call)=>typeof call==='string'&&call==='crm_replies').length>=1);
});

test('only authorized conversation ids are queried, including advisor-scoped lists',async()=>{
 const db=fakeDb({crm_replies:[row(A,{id:'r1',status:'sent',created_at:'2026-12-22T12:00:00Z'}),row(C,{id:'r2',status:'sent',created_at:'2026-12-22T13:00:00Z'})],crm_activities:[],crm_commercial_team_calls:[]});
 const map=await commercialLastContactMap(db,{conversationIds:[A]});
 assert.equal(map.get(A).lastContactAt,'2026-12-22T12:00:00.000Z');
 assert.equal(map.has(C),false);
});

// ROOT42: malformed reads and missing scope/pagination methods must be unknown.
test('ROOT42 malformed data never proves a contact absent',async()=>{
 const db={from(){const q={select(){return q;},in(){return q;},order(){return q;},range(){return q;},then(resolve){return Promise.resolve({data:null,error:null}).then(resolve);}};return q;}};
 assert.deepEqual((await commercialLastContactMap(db,{conversationIds:[A]})).get(A),{lastContactAt:null,lastContactVerified:false});
});
test('ROOT42 missing scoped filter or pagination method never queries unscoped rows',async()=>{
 let reads=0;const db={from(){const q={select(){return q;},order(){return q;},then(resolve){reads++;return Promise.resolve({data:[],error:null}).then(resolve);}};return q;}};
 assert.deepEqual((await commercialLastContactMap(db,{conversationIds:[A]})).get(A),{lastContactAt:null,lastContactVerified:false});assert.equal(reads,0);
});
