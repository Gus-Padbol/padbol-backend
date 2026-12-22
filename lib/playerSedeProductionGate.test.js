import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePlayerSedeProductionGate, playerSedeProductionEnabled, playerSedeProductionGuard, assertPlayerSedeProduction, PRODUCTION_IDENTITY, PRODUCTION_UI_ORIGINS } from './playerSedeProductionGate.js';
import { QA_PROJECT, QA_SERVICE, QA_URL } from './sedeQaRuntimeGuard.js';

const base={
  BACKEND_RUNTIME_MODE:'production',
  PLAYER_SEDE_PRODUCTION_ENABLED:'true',
  SUPABASE_URL:`https://${PRODUCTION_IDENTITY.project_ref}.supabase.co`,
  RENDER_SERVICE_ID:PRODUCTION_IDENTITY.service_id,
  RENDER_EXTERNAL_URL:PRODUCTION_IDENTITY.api_origin,
  RENDER_GIT_COMMIT:'a'.repeat(40),
};
const reasons = env => resolvePlayerSedeProductionGate(env).reasons;

test('fixed real production identity enables the port only with explicit flag and production runtime', () => {
  assert.deepEqual(PRODUCTION_IDENTITY, {project_ref:'vpldffhsxhgnmitiikof',service_id:'srv-d7brh3ea2pns73equ2ug',api_origin:'https://padbol-backend.onrender.com',api_host:'padbol-backend.onrender.com'});
  assert.deepEqual(PRODUCTION_UI_ORIGINS, ['https://padbolmatch.com','https://www.padbolmatch.com','https://padbol-match-9abn.vercel.app']);
  const gate=resolvePlayerSedeProductionGate(base);
  assert.equal(gate.enabled,true,JSON.stringify(gate.reasons));
  assert.equal(gate.contract,'player-sede-v2'); assert.equal(gate.environment,'production');
  assert.deepEqual(gate.uiOrigins, PRODUCTION_UI_ORIGINS);
  assert.equal(playerSedeProductionEnabled(base),true);
  assert.equal(assertPlayerSedeProduction(base).projectRef,'vpldffhsxhgnmitiikof');
});

test('QA identity and any other project/service/API are rejected; not merely "anything not QA"', () => {
  for(const env of [
    {...base,BACKEND_RUNTIME_MODE:'staging',SUPABASE_URL:`https://${QA_PROJECT}.supabase.co`,RENDER_SERVICE_ID:QA_SERVICE,RENDER_EXTERNAL_URL:QA_URL},
    {...base,SUPABASE_URL:'https://otherproject123456.supabase.co'},
    {...base,RENDER_SERVICE_ID:'srv-other'},
    {...base,RENDER_EXTERNAL_URL:'https://other.example.com'},
    {...base,SUPABASE_URL:'https://vpldffhsxhgnmitiikof.evil.supabase.co'},
    {...base,SUPABASE_URL:`https://synthetic:credential@${PRODUCTION_IDENTITY.project_ref}.supabase.co`},
    {...base,SUPABASE_URL:`https://${PRODUCTION_IDENTITY.project_ref}.supabase.co/path`},
    {...base,SUPABASE_URL:`https://${PRODUCTION_IDENTITY.project_ref}.supabase.co?project=other`},
    {...base,SUPABASE_URL:`https://${PRODUCTION_IDENTITY.project_ref}.supabase.co#other`},
    {...base,SUPABASE_URL:`https://${PRODUCTION_IDENTITY.project_ref}.supabase.co:8443`},
  ]) {
    const gate=resolvePlayerSedeProductionGate(env); assert.equal(gate.enabled,false);
  }
  assert.ok(reasons({...base,SUPABASE_URL:'https://otherproject123456.supabase.co'}).includes('production_project_identity_mismatch'));
  assert.ok(reasons({...base,RENDER_SERVICE_ID:'srv-other'}).includes('production_service_identity_mismatch'));
  assert.ok(reasons({...base,RENDER_EXTERNAL_URL:'https://other.example.com'}).includes('production_api_identity_mismatch'));
});

test('only the three approved production UI origins are accepted; legacy domains are rejected', () => {
  for(const ui of ['https://padbol.com','https://www.padbol.com','https://padbol-match.netlify.app','https://evil.invalid','https://padbolmatch.com/path']){
    assert.ok(reasons({...base,PLAYER_SEDE_PRODUCTION_UI_ORIGINS:ui}).includes('production_ui_origins_invalid'),ui);
  }
  for(const ui of PRODUCTION_UI_ORIGINS){
    const gate=resolvePlayerSedeProductionGate({...base,PLAYER_SEDE_PRODUCTION_UI_ORIGINS:ui});
    assert.equal(gate.enabled,true,ui); assert.deepEqual(gate.uiOrigins,[ui]);
  }
});

test('flag/runtime/commit/URL fail closed and route middleware hides gate state', () => {
  assert.ok(reasons({...base,PLAYER_SEDE_PRODUCTION_ENABLED:'false'}).includes('flag_off'));
  assert.ok(reasons({...base,BACKEND_RUNTIME_MODE:'development'}).includes('runtime_not_production'));
  assert.ok(reasons({...base,RENDER_GIT_COMMIT:''}).includes('commit_provenance_missing'));
  assert.throws(()=>assertPlayerSedeProduction({...base,PLAYER_SEDE_PRODUCTION_ENABLED:'false'}),e=>e.code==='PLAYER_SEDE_PRODUCTION_DISABLED');
  const denied=playerSedeProductionGuard({env:{...base,PLAYER_SEDE_PRODUCTION_ENABLED:'false'}});
  let status=0,body=null;denied({}, {status(code){status=code;return this;},json(value){body=value;return this;}}, ()=>assert.fail('next'));
  assert.equal(status,404);assert.deepEqual(body,{code:'NOT_FOUND'});
  const exposed=playerSedeProductionGuard({env:{...base,PLAYER_SEDE_PRODUCTION_ENABLED:'false'},expose:true});
  let s2=0,b2=null;exposed({}, {status(code){s2=code;return this;},json(value){b2=value;return this;}}, ()=>{});
  assert.equal(s2,503);assert.deepEqual(b2,{code:'PLAYER_SEDE_PRODUCTION_DISABLED'});
});

test('production flag never implies QA admission; original QA guard remains strict', async () => {
  const {qaGuardRequired,assertQaRuntime}=await import('./sedeQaRuntimeGuard.js');
  assert.equal(qaGuardRequired({mode:'production',staging:false},base),false);
  assert.throws(()=>assertQaRuntime({mode:'production',staging:false},base),e=>e.code==='QA_RUNTIME_UNAVAILABLE');
});
