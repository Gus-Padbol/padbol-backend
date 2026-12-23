import test from 'node:test';
import assert from 'node:assert/strict';
import { assertOperationalVenue } from '../lib/playerSedeOperationsVenue.js';
import { PRODUCTION_IDENTITY } from '../lib/playerSedeProductionGate.js';
const prod={BACKEND_RUNTIME_MODE:'production',PLAYER_SEDE_PRODUCTION_ENABLED:'true',SUPABASE_URL:`https://${PRODUCTION_IDENTITY.project_ref}.supabase.co`,RENDER_SERVICE_ID:PRODUCTION_IDENTITY.service_id,RENDER_EXTERNAL_URL:PRODUCTION_IDENTITY.api_origin,RENDER_GIT_COMMIT:'b'.repeat(40)};
const now=new Date('2026-12-22T12:00:00Z');
test('production historical legacy venue requires current license and active state', () => {
  assert.equal(assertOperationalVenue({alta_estado:undefined,licencia_activa:true,estado:'activo',es_prueba:false},{env:prod,now}).estado,'activo');
  for(const row of [
    {licencia_activa:false,estado:'activo',es_prueba:false},
    {licencia_activa:null,estado:'activo',es_prueba:false},
    {licencia_activa:true,estado:'inactivo',es_prueba:false},
    {licencia_activa:true,estado:'activo',es_prueba:true},
  ]) assert.throws(()=>assertOperationalVenue(row,{env:prod,now}),e=>e.status===409);
});
test('explicit lifecycle state uses existing canAdminister rule; revoked venue denied', () => {
  assert.throws(()=>assertOperationalVenue({alta_estado:'revocada',tipo_sede:'reservable',licencia_activa:true},{env:prod,now}),e=>e.status===409);
});
test('QA staging keeps original canAdminister behavior (provisional venue allowed)', () => {
 const qa={BACKEND_RUNTIME_MODE:'staging',STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g'};
 const row={alta_estado:'provisoria',tipo_sede:'reservable',licencia_activa:false,provisoria_hasta:'2026-12-25T00:00:00Z'};
 assert.equal(assertOperationalVenue(row,{env:qa,now}).alta_estado,'provisoria');
});
