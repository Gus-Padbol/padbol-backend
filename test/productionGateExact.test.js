import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePlayerSedeProductionGate } from '../lib/playerSedeProductionGate.js';
import { PRODUCTION_IDENTITY } from '../lib/playerSedeProductionGate.js';
const base={BACKEND_RUNTIME_MODE:'production',PLAYER_SEDE_PRODUCTION_ENABLED:'true',SUPABASE_URL:`https://${PRODUCTION_IDENTITY.project_ref}.supabase.co`,RENDER_SERVICE_ID:PRODUCTION_IDENTITY.service_id,RENDER_EXTERNAL_URL:PRODUCTION_IDENTITY.api_origin,RENDER_GIT_COMMIT:'a'.repeat(40)};
test('gate requires exact Supabase/API origins, not hostname-only or any non-QA identity', () => {
 assert.equal(resolvePlayerSedeProductionGate(base).enabled,true);
 for(const url of [
  `https://${PRODUCTION_IDENTITY.project_ref}.supabase.co.evil.com`,
  `https://user@${PRODUCTION_IDENTITY.project_ref}.supabase.co`,
  `https://${PRODUCTION_IDENTITY.project_ref}.supabase.co/path`,
  `https://${PRODUCTION_IDENTITY.project_ref}.supabase.co?x=1`,
  `https://${PRODUCTION_IDENTITY.project_ref}.supabase.co:444`,
  'https://otherproject123456.supabase.co',
 ]) assert.equal(resolvePlayerSedeProductionGate({...base,SUPABASE_URL:url}).enabled,false,url);
 for(const url of ['https://padbol-backend.onrender.com.evil.com','https://padbol-backend.onrender.com/path','https://user@padbol-backend.onrender.com','http://padbol-backend.onrender.com']) assert.equal(resolvePlayerSedeProductionGate({...base,RENDER_EXTERNAL_URL:url}).enabled,false,url);
});
