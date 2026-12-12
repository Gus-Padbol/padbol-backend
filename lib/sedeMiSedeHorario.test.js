import test from 'node:test';
import assert from 'node:assert/strict';
import { mountSedeMiSedeHorarioRoutes, normalizeMiSedeSchedule, normalizeMiSedeSpecialDays } from '../routes/sedeMiSedeHorario.js';
import { ventanasHorarioSede, estaAbiertoParaReserva } from './reservaHorarioSede.js';
import { ventanasHorarioReserva } from './reservaSlotsHorarios.js';

const base={horario_apertura:'10:00',horario_cierre:'23:00'};
const versioned=(schedule,specialDays=[])=>({...base,franjas_horarias:{version:1,schedule,specialDays}});
const schedule=[{id:'g1',dias:[1,2,3],franjas:[{desde:'16:00',hasta:'20:00'}]}];
const specialDays=[{fecha:'2026-12-25',cerrado:true,franjas:[],etiqueta:'Navidad',motivo:'Feriado'}];

test('closed special day blocks all slots',()=>{
 const sede=versioned(schedule,specialDays);
 assert.deepEqual(ventanasHorarioReserva(sede,'2026-12-25'),[]);
 assert.equal(estaAbiertoParaReserva(sede,'2026-12-25','18:00',60),false);
});
test('partial hours only accept complete slot inside window',()=>{
 const sede=versioned(schedule,[]);
 assert.equal(estaAbiertoParaReserva(sede,'2026-12-22','19:00',60),true); // Tuesday
 assert.equal(estaAbiertoParaReserva(sede,'2026-12-22','19:30',60),false);
 assert.equal(estaAbiertoParaReserva(sede,'2026-12-22','21:00',60),false);
});
test('overnight window 22:00-02:00 validates carryover',()=>{
 const sede=versioned([{id:'n',dias:[1],franjas:[{desde:'22:00',hasta:'02:00'}]}],[]);
 assert.equal(estaAbiertoParaReserva(sede,'2026-12-21','23:00',120),true);
 assert.equal(estaAbiertoParaReserva(sede,'2026-12-22','01:00',60),true);
 assert.equal(estaAbiertoParaReserva(sede,'2026-12-22','01:30',60),false);
 assert.equal(estaAbiertoParaReserva(sede,'2026-12-22','02:00',60),false);
});
test('legacy scalar shape preserved as fallback',()=>{
 const sede={...base,franjas_horarias:[]};
 assert.equal(estaAbiertoParaReserva(sede,'2026-12-22','18:00',60),true);
 assert.equal(estaAbiertoParaReserva(sede,'2026-12-22','23:00',60),false);
});
test('strict special calendar rejects impossible date',()=>{
 assert.equal(normalizeMiSedeSpecialDays([{fecha:'2026-99-99',cerrado:true,franjas:[]}]),null);
 assert.equal(normalizeMiSedeSpecialDays([{fecha:'2026-02-29',cerrado:true,franjas:[]}]),null);
 assert.equal(normalizeMiSedeSpecialDays([{fecha:'2028-02-29',cerrado:true,franjas:[]}]).length,1);
});
test('closed special date does not inherit previous overnight tail',()=>{
 const sede=versioned([{id:'n',dias:[1],franjas:[{desde:'22:00',hasta:'02:00'}]}],[{fecha:'2026-12-22',cerrado:true,franjas:[]}]);
 assert.deepEqual(ventanasHorarioSede(sede,'2026-12-22'),[]);
 assert.equal(estaAbiertoParaReserva(sede,'2026-12-22','00:30',60),false);
});
test('special-only version1 schedule[] preserves legacy normal days',()=>{
 const sede={...base,franjas_horarias:{version:1,schedule:[],specialDays:[{fecha:'2026-12-25',cerrado:true,franjas:[]}]}};
 assert.equal(estaAbiertoParaReserva(sede,'2026-12-22','18:00',60),true);
 assert.equal(estaAbiertoParaReserva(sede,'2026-12-25','18:00',60),false);
});
test('normalizer accepts overnight 22->02 and rejects equal',()=>{
 assert.equal(normalizeMiSedeSchedule([{dias:[1],franjas:[{desde:'22:00',hasta:'02:00'}]}]).length,1);
 assert.equal(normalizeMiSedeSchedule([{dias:[1],franjas:[{desde:'22:00',hasta:'22:00'}]}]),null);
});
test('route PATCH accepts overnight schedule',async()=>{
 const h=harness(); const res=response();
 await h.routes['PATCH /api/sedes/:id/mi-sede-horario']({params:{id:'4'},body:{schedule:[{id:'n',dias:[1],franjas:[{desde:'22:00',hasta:'02:00'}]}]}},res);
 assert.equal(res.statusCode,200);
 assert.equal(h.get().schedule[0].franjas[0].hasta,'02:00');
});
function harness(){
 const routes={}; let current={version:1,schedule:[],specialDays:[]}; let lockHeld=false; let releaseGate=null;
 const app={get(p,h){routes[`GET ${p}`]=h;},patch(p,h){routes[`PATCH ${p}`]=h;}};
 const db={from(){return{select(){return this;},eq(){return this;},maybeSingle:async()=>({data:{id:4,franjas_horarias:current},error:null}),update(){return this;},single:async()=>({data:{id:4,franjas_horarias:current},error:null})};}};
 const client={
  async query(sql,args){
    if(/^select clock_timestamp/i.test(sql))return {rows:[{now:new Date().toISOString()}]};
    if(/^select .*for update/i.test(sql)){ assert.equal(lockHeld,true); return {rows:[{franjas_horarias:current}]}; }
    if(/^update .*franjas_horarias/i.test(sql)){ current=JSON.parse(args[1]); return {rows:[]}; }
    if(/^(begin|commit|rollback)/i.test(sql)) return {rows:[]};
    throw new Error('unexpected SQL '+sql);
  },
  release(){ lockHeld=false; const r=releaseGate; releaseGate=null; r?.(); }
 };
 const pool={async connect(){
  if(lockHeld) await new Promise(r=>{releaseGate=r;});
  lockHeld=true;
  return client;
 }};
 mountSedeMiSedeHorarioRoutes(app,{supabaseAdmin:db,pgPool:pool,getAuthenticatedUser:async()=>({user:{id:'u'}}),fetchUserRoleRowForAuthUser:async()=>({role:'admin_club',sede_id:4})});
 return {routes,get:()=>current};
}
function lifecycleApp(rows, pgRows=null){
 const routes={}; const app={get(p,h){routes[`GET ${p}`]=h;},patch(p,h){routes[`PATCH ${p}`]=h;}};
 let n=0; const db={from(){return{select(){return this;},eq(){return this;},maybeSingle:async()=>({data:rows[Math.min(n++,rows.length-1)],error:null})};}};
 let pg=null;
 if(pgRows){let releaseGate=null,locked=false;pg={async connect(){if(locked)await new Promise(r=>{releaseGate=r;});locked=true;return{
  async query(sql,args){
    if(/^select clock_timestamp/i.test(sql))return {rows:[{now:new Date().toISOString()}]};if(/^select .*for update/i.test(sql))return{rows:[pgRows[0]]};if(/^(begin|commit|rollback)/i.test(sql))return{rows:[]};if(/^update /i.test(sql))return{rows:[]};throw Error(sql);},
  release(){locked=false;const r=releaseGate;releaseGate=null;r?.();}
 };}};}
 mountSedeMiSedeHorarioRoutes(app,{supabaseAdmin:db,pgPool:pg,getAuthenticatedUser:async()=>({user:{id:'u'}}),fetchUserRoleRowForAuthUser:async()=>({role:'admin_club',sede_id:4})});
 return routes;
}
function withLifecycleEnv(fn){
 const before={mode:process.env.BACKEND_RUNTIME_MODE,alta:process.env.ALTA_SEDE_ENABLED};
 process.env.BACKEND_RUNTIME_MODE='staging';process.env.ALTA_SEDE_ENABLED='true';
 return Promise.resolve().then(fn).finally(()=>{if(before.mode===undefined)delete process.env.BACKEND_RUNTIME_MODE;else process.env.BACKEND_RUNTIME_MODE=before.mode;if(before.alta===undefined)delete process.env.ALTA_SEDE_ENABLED;else process.env.ALTA_SEDE_ENABLED=before.alta;});
}
test('GET preserves typed lifecycle 409 (not 500)',async()=>{
 await withLifecycleEnv(async()=>{
  const routes=lifecycleApp([{id:4,alta_estado:'revocada',provisoria_hasta:null,tipo_sede:'reservable',licencia_activa:true}]);
  const res=response();
  await routes['GET /api/sedes/:id/mi-sede-horario']({params:{id:'4'}},res);
  assert.equal(res.statusCode,409);
 });
});
test('PATCH rechecks lifecycle clock after row lock',async()=>{
 await withLifecycleEnv(async()=>{
  const routes=lifecycleApp(
   [{id:4,alta_estado:null,provisoria_hasta:null,tipo_sede:'reservable',licencia_activa:true,franjas_horarias:{version:1,schedule:[],specialDays:[]}}],
   [{alta_estado:'provisoria',provisoria_hasta:'2000-01-01T00:00:00Z',tipo_sede:'reservable',licencia_activa:true,franjas_horarias:{version:1,schedule:[],specialDays:[]}}],
  );
  const res=response();
  await routes['PATCH /api/sedes/:id/mi-sede-horario']({params:{id:'4'},body:{schedule}},res);
  assert.equal(res.statusCode,409);
 });
});
function response(){return {statusCode:200,body:null,status(c){this.statusCode=c;return this;},json(b){this.body=b;return this;}};}
test('concurrent PATCH preserves both halves with row lock',async()=>{
 const h=harness();
 const r1=response(), r2=response();
 const p1=h.routes['PATCH /api/sedes/:id/mi-sede-horario']({params:{id:'4'},body:{schedule}},r1);
 const p2=h.routes['PATCH /api/sedes/:id/mi-sede-horario']({params:{id:'4'},body:{specialDays}},r2);
 await Promise.all([p1,p2]);
 assert.equal(r1.statusCode,200); assert.equal(r2.statusCode,200);
 assert.deepEqual(h.get(),{version:1,schedule,specialDays});
});
