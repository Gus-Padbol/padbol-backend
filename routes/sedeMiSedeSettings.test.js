import test from 'node:test';
import assert from 'node:assert/strict';
import { mountSedeMiSedeSettingsRoutes } from './sedeMiSedeSettings.js';

const env = { MI_SEDE_SETTINGS_ENABLED: 'true', BACKEND_RUNTIME_MODE: 'staging', ALTA_SEDE_ENABLED: 'true', STAGING_SUPABASE_PROJECT_REF: 'vxikhdulhuvghfqeutnp', SUPABASE_URL: 'https://vxikhdulhuvghfqeutnp.supabase.co', RENDER_SERVICE_ID: 'srv-dahbs0dbedkc73a0kf4g' };
const user = { id: '00000000-0000-4000-8000-000000000001' };
function fixture(overrides = {}) {
  const handlers = {}; const calls = [];
  const app = Object.fromEntries(['get', 'patch'].map(method => [method, (path, handler) => { handlers[method] = handler; }]));
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: { id: 4, es_prueba: true } }) };
  mountSedeMiSedeSettingsRoutes(app, {
    env, supabaseAdmin: { from: () => { calls.push('venue'); return chain; } },
    pgPool: { query: async (sql) => { if(sql.includes('xmin::text'))return{rows:[{id:10,version:'123'}]};calls.push('settings'); return { rows: [{ revision: 1, settings: { cancelacion: { activo: true, horas: 2 } }, updated_by: user.id }] }; } },
    qaCatalogAudience: async () => ({ user, role: { rol: 'admin_club', sede_id: 4 } }),
    getAuthenticatedUser: async () => ({ user }), fetchUserRoleRowForAuthUser: async () => ({ role: 'admin_club', sede_id: 4 }),
    ...overrides,
  });
  async function run(method, params = { id: '4' }) {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await handlers[method]({ params, headers: {}, body: {} }, res);
    return res;
  }
  return { run, calls };
}
test('disabled route does not access any data', async () => {
  const f = fixture({ env: {} });
  assert.equal((await f.run('get')).statusCode, 404);
  assert.deepEqual(f.calls, []);
});
test('QA venue visibility conceals settings from ordinary anonymous viewers', async () => {
  const f = fixture({ qaCatalogAudience: async () => null });
  assert.equal((await f.run('get')).statusCode, 404);
  assert.deepEqual(f.calls, ['venue']);
});
test('scoped player-readable settings omit the editor identity', async () => {
  const f = fixture(); const res = await f.run('get');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { canchas_versions:{'10':'123'}, sede_id: 4, revision: 1, configured: true, settings: { cancelacion: { activo: true, horas: 2 } } });
});
test('foreign venue administrators cannot write', async () => {
  const f = fixture({ fetchUserRoleRowForAuthUser: async () => ({ role: 'admin_club', sede_id: 5 }) });
  assert.equal((await f.run('patch')).statusCode, 403);
  assert.deepEqual(f.calls, []);
});
test('database failures stay unavailable and never leak internal names', async () => {
  const f = fixture({ pgPool: { query: async () => { throw new Error('password internal relation secret'); } } });
  const res = await f.run('get');
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, { error: 'MI_SEDE_SETTINGS_UNAVAILABLE' });
});
test('invalid identifiers do not query the venue or settings', async () => {
  const f = fixture();
  for (const id of ['0', '-1', '4junk', '9007199254740992']) assert.equal((await f.run('get', { id })).statusCode, 400);
  assert.deepEqual(f.calls, []);
});

test('court version read failure remains unavailable rather than a fake token',async()=>{
 const f=fixture({pgPool:{query:async(sql)=>{
  if(sql.includes('xmin::text'))throw Error('private');
  return {rows:[{revision:1,settings:{}}]};
 }}});
 const r=await f.run('get');assert.equal(r.statusCode,503);
 assert.deepEqual(r.body,{error:'MI_SEDE_SETTINGS_UNAVAILABLE'});
});
