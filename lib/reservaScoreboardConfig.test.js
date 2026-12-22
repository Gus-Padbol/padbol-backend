import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizarConfigReserva, mountReservaScoreboardConfigRoutes } from '../routes/reservaScoreboardConfig.js';
import { resolveAuthRoleForUser } from '../lib/authAccess.js';

const A='11111111-1111-4111-8111-111111111111'; const B='22222222-2222-4222-8222-222222222222';
const RESERVAS={1:{id:1,user_id:A,sede_id:7,cancha:2,estado:'confirmada',fecha:'2099-01-01',hora:'10:00',hora_inicio:'10:00'},2:{id:2,user_id:B,sede_id:7,cancha:2,estado:'confirmada',fecha:'2099-01-01',hora:'10:00',hora_inicio:'10:00'}};
const CONFIG={version:1,equipos:[{nombre:'A',jugadores:['A1','A2'],color:'#4f7cff'},{nombre:'B',jugadores:['B1','B2'],color:'#ff4d4d'}],reglas:{sets:3,games:6,dif2:true,tb:true,third:'stb'}};
function response(){return{statusCode:200,body:null,headers:{},status(c){this.statusCode=c;return this;},set(k,v){this.headers[k]=v;return this;},json(v){this.body=v;return this;}};}
function setup({user=A,role=null,config=null,now=()=>new Date('2099-01-01T11:00:00Z'),env={}}={}){
 const handlers=new Map(); const rpc=[]; let currentConfig=config;
 const app={get(p,h){handlers.set('GET '+p,h);},put(p,h){handlers.set('PUT '+p,h);},post(p,h){handlers.set('POST '+p,h);}};
 const builder=table=>{let key=null;const q={select(){return q;},eq(_k,v){key=v;return q;},maybeSingle:async()=>({data:table==='sedes'?{id:7,timezone:'UTC'}:table==='reservas'?RESERVAS[key]||null:(table==='reserva_scoreboard_config'?currentConfig:null),error:null})};return q;};
 const supabaseAdmin={from:builder,rpc:async(name,args)=>{rpc.push({name,args}); if(name==='reserva_scoreboard_config_upsert')return{data:{status:'ok',config:args.p_config,revision:1,owner_user_id:args.p_owner_user_id,fallback_ab:false},error:null}; if(name==='reserva_scoreboard_open')return{data:{status:'opened',scoreboard_id:'33333333-3333-4333-8333-333333333333',rules_snapshot:true,casual_scoring_policy:{id:'casual_reserva_v1',reserva_id:1}},error:null}; return{data:null,error:null};}};
 mountReservaScoreboardConfigRoutes({app,now,env,getAuthenticatedUser:async req=>req.user?{user:req.user}:{user:null},supabaseAdmin,resolveAdminRole:async u=>role&&u.id===role.id?role:null});
 return {handlers,rpc,getConfig:()=>currentConfig};
}
const call=async(h,req)=>{const res=response();await h({params:{id:String(req.id??1)},body:req.body??{},user:req.user??null},res);return res;};

test('montaje object-shape y resolveAuthRoleForUser real', async () => {
  const app={get(){},put(){},post(){}}; const deps={app,getAuthenticatedUser:async()=>({user:null}),supabaseAdmin:{},resolveAdminRole:async()=>null};
  assert.throws(()=>mountReservaScoreboardConfigRoutes(app, deps), TypeError);
  assert.doesNotThrow(()=>mountReservaScoreboardConfigRoutes(deps));
  const role=await resolveAuthRoleForUser({email:'qa@example.invalid'},{fetchUserRoleRowForAuthUser:async()=>({role:'admin_club',sede_id:7})});
  assert.deepEqual({rol:role.rol,sede_id:role.sede_id},{rol:'admin_club',sede_id:7});
});

test('valida forma exacta, fallback A/B servidor y rechaza policy cliente',()=>{
 const out=normalizarConfigReserva({version:1,fallback_ab:true,equipos:[{nombre:'',jugadores:['',''],color:'#4f7cff'},{nombre:'B',jugadores:['B1','B2'],color:'#ff4d4d'}],reglas:{sets:1,games:6,dif2:false,tb:false,third:'set'}});
 assert.equal(out.fallback_ab,true); assert.equal(out.equipos[0].nombre,'Equipo A');
 for(const bad of [{...CONFIG,casual_scoring_policy:{}},{...CONFIG,equipos:[CONFIG.equipos[0]]},{...CONFIG,reglas:{...CONFIG.reglas,extra:1}},{...CONFIG,equipos:[{...CONFIG.equipos[0],color:'red'},CONFIG.equipos[1]]}]) assert.throws(()=>normalizarConfigReserva(bad));
});

test('GET owner/fallback; ajeno 404; admin GET same sede',async()=>{
 const s=setup(); const res=await call(s.handlers.get('GET /api/reservas/:id/scoreboard-config'),{id:1,user:{id:A}}); assert.equal(res.statusCode,200); assert.equal(res.body.revision,0); assert.equal(res.body.fallback_ab,true); assert.equal(res.body.reserva_id,1);
 const other=await call(s.handlers.get('GET /api/reservas/:id/scoreboard-config'),{id:2,user:{id:A}}); assert.equal(other.statusCode,404);
 const s2=setup({role:{id:B,rol:'admin_club',sede_id:7}}); const admin=await call(s2.handlers.get('GET /api/reservas/:id/scoreboard-config'),{id:1,user:{id:B}}); assert.equal(admin.statusCode,200);
});

test('PUT owner usa user_id real y expected_revision; ajeno 404/invalid 400',async()=>{
 const s=setup(); const ok=await call(s.handlers.get('PUT /api/reservas/:id/scoreboard-config'),{id:1,user:{id:A},body:{config:CONFIG,expected_revision:0}}); assert.equal(ok.statusCode,200); assert.equal(s.rpc[0].args.p_owner_user_id,A); assert.equal(s.rpc[0].args.p_expected_revision,0);
 const foreign=await call(s.handlers.get('PUT /api/reservas/:id/scoreboard-config'),{id:2,user:{id:A},body:{config:CONFIG,expected_revision:0}}); assert.equal(foreign.statusCode,404); assert.equal(s.rpc.length,1);
 const bad=await call(s.handlers.get('PUT /api/reservas/:id/scoreboard-config'),{id:1,user:{id:A},body:{config:{...CONFIG,reglas:{...CONFIG.reglas,sets:2}},expected_revision:0}}); assert.equal(bad.statusCode,400);
});

test('admin open llama RPC; jugador 404; expected inválido 400',async()=>{
 const role={id:B,rol:'admin_club',sede_id:7}; const s=setup({role}); const opened=await call(s.handlers.get('POST /api/reservas/:id/scoreboard-open'),{id:1,user:{id:B},body:{expected_revision:0}}); assert.equal(opened.statusCode,201); assert.equal(s.rpc[0].name,'reserva_scoreboard_open'); assert.equal(opened.body.casual_scoring_policy.id,'casual_reserva_v1');
 const player=await call(s.handlers.get('POST /api/reservas/:id/scoreboard-open'),{id:1,user:{id:A},body:{expected_revision:0}}); assert.equal(player.statusCode,404);
 const bad=await call(s.handlers.get('POST /api/reservas/:id/scoreboard-open'),{id:1,user:{id:B},body:{expected_revision:'0'}}); assert.equal(bad.statusCode,400);
});

test('QA671 future reservation cannot open or occupy a court before its start',async()=>{
 const s=setup({role:{id:B,rol:'admin_club',sede_id:7},now:()=>new Date('2098-12-31T23:00:00Z')});
 const result=await call(s.handlers.get('POST /api/reservas/:id/scoreboard-open'),{id:1,user:{id:B},body:{expected_revision:0}});
 assert.equal(result.statusCode,409);assert.equal(result.body.code,'RESERVA_NOT_STARTED');assert.equal(s.rpc.length,0);
});

test('QA PUT without an attested pool fails closed without the legacy RPC fallback',async()=>{
 const env={BACKEND_RUNTIME_MODE:'staging',STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g',RENDER_EXTERNAL_URL:'https://padbol-backend-qa.onrender.com',RENDER_GIT_COMMIT:'a'.repeat(40),OUTBOUND_DELIVERY_ENABLED:'false',BACKGROUND_JOBS_ENABLED:'false',PUSH_SEND_ENABLED:'false'};
 const s=setup({env});
 const result=await call(s.handlers.get('PUT /api/reservas/:id/scoreboard-config'),{id:1,user:{id:A},body:{config:CONFIG,expected_revision:0}});
 assert.equal(result.statusCode,503);
 assert.equal(result.body.error,'QA_RUNTIME_UNAVAILABLE');
 assert.equal(s.rpc.length,0);
});
