import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPlayerSedeProductionPort } from './playerSedeProductionMount.js';
import { PRODUCTION_IDENTITY } from './playerSedeProductionGate.js';

const prod={BACKEND_RUNTIME_MODE:'production',PLAYER_SEDE_PRODUCTION_ENABLED:'true',SUPABASE_URL:`https://${PRODUCTION_IDENTITY.project_ref}.supabase.co`,RENDER_SERVICE_ID:PRODUCTION_IDENTITY.service_id,RENDER_EXTERNAL_URL:PRODUCTION_IDENTITY.api_origin,RENDER_GIT_COMMIT:'a'.repeat(40)};
function fakeApp(){const routes=new Map();return{routes,use(){},get(p,h){routes.set('GET '+p,h);},post(p,h){routes.set('POST '+p,h);},patch(p,h){routes.set('PATCH '+p,h);}};}
function response(){let status=200,body=null,headers={};return{set(k,v){headers[k]=v;return this;},status(s){status=s;return this;},json(b){body=b;return this;},get result(){return{status,body,headers};}};}
test('real production composition mounts new handlers and passes a verified pool; QA DB client cannot reach settings business query',async()=>{
  const app=fakeApp();let business=0,reads=0;
  const qaClient={connectionParameters:{host:'db.vxikhdulhuvghfqeutnp.supabase.co',user:'postgres',database:'postgres'},release(){},async query(){business++;return{rows:[]};}};
  const pgPool={async connect(){reads++;return qaClient;}};
  const venue={id:1,es_prueba:false,tipo_sede:'reservable',licencia_activa:true};
  const supabaseAdmin={from(table){return{select(){return{eq(){return{maybeSingle:async()=>({data:table==='sedes'?venue:null,error:null})};}};}};}};
  const result=mountPlayerSedeProductionPort(app,{env:prod,pgPool,supabaseAdmin,getAuthenticatedUser:async()=>({user:{id:'00000000-0000-4000-8000-000000000001'}}),fetchUserRoleRowForAuthUser:async()=>({role:'admin_club',sede_id:1}),qaCatalogAudience:async()=>({user:{id:'00000000-0000-4000-8000-000000000001'},role:{rol:'admin_club',sede_id:1}})});
  assert.equal(result.mounted,true);assert.ok(app.routes.has('GET /api/sedes/:id/mi-sede-settings'));assert.ok(app.routes.has('GET /api/sedes/:id/mi-sede-horario'));assert.ok(app.routes.size>=7);
  const res=response();
  await app.routes.get('GET /api/sedes/:id/mi-sede-settings')({params:{id:'1'}},res);
  assert.equal(res.result.status,503);
  assert.equal(business,0,'no settings business query may run on QA client');
  assert.ok(reads>=1,'verified wrapper attempted the query');
  assert.equal(res.result.body.error,'MI_SEDE_SETTINGS_UNAVAILABLE');
});
test('gate off composes nothing and does not touch the pool',async()=>{
  const app=fakeApp();let touched=0;
  const result=mountPlayerSedeProductionPort(app,{env:{...prod,PLAYER_SEDE_PRODUCTION_ENABLED:'false'},pgPool:{async connect(){touched++;return{};}}});
  assert.equal(result.mounted,false);assert.equal(app.routes.size,0);assert.equal(touched,0);
});
