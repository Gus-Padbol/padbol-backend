import test from 'node:test';
import assert from 'node:assert/strict';
import { createCourtVoiceVenueAccess } from './courtVoiceVenueAccess.js';

const scope = { sedeId: 1, cancha: 7, action: 'configure' };
const user = { id: 'verified-user', email: 'legacy@padbol.com', role: 'super_admin', user_metadata: { alcance: 'global' } };
const venue = { id: 1, estado: 'activo', pais: 'Argentina', provincia: 'Córdoba', ciudad: 'San José', alta_estado: null };
function fixture({ roles = [{ user_id: user.id, role: 'admin_club', alcance: 'sede', sede_id: 1 }], venues = [venue],
  links = [], organizations=[{id:'org-a',estado:'activa'}], courts = [{ id: 100, sede_id: 1, estado: 'activa', numero_reserva: 7 }], failure, strict = true } = {}) {
  const reads = []; let strictCalls = 0;
  const supabaseAdmin = { from(table) {
    reads.push({ table, filters: [] }); const trace = reads.at(-1);
    let data = { user_roles: roles, sedes: venues, organizacion_sedes: links, organizaciones:organizations }[table];
    const query = { select() { return query; }, eq(key, value) { trace.filters.push([key,value]); data = data.filter(row => row[key] === value); return query; },
      then(resolve, reject) { return Promise.resolve({ data, error: failure === table ? { message: 'private SQL value' } : null }).then(resolve,reject); } };
    return query;
  } };
  const deps = { supabaseAdmin, strictSuperAdminRole: async (db,id) => {
    assert.equal(db,supabaseAdmin); assert.equal(id,user.id); strictCalls++;
    if (failure === 'strict') throw Error('private strict query'); return strict;
  }, fetchCanchasRowsForSede: async () => { if (failure === 'courts') throw Error('private court SQL'); return courts; },
  canchasConNumeroReserva: rows => rows, now: () => new Date('2026-12-11T12:00:00Z') };
  return { access: createCourtVoiceVenueAccess(deps), deps, reads, strictCalls: () => strictCalls };
}

test('venue access requires all explicit trusted dependencies', () => {
  assert.throws(() => createCourtVoiceVenueAccess(),TypeError);
  const { deps }=fixture();
  for(const key of ['supabaseAdmin','strictSuperAdminRole','fetchCanchasRowsForSede','canchasConNumeroReserva']) assert.throws(()=>createCourtVoiceVenueAccess({...deps,[key]:undefined}),TypeError);
});
test('court number is actual active numero_reserva scoped to venue, never row id or array count', async () => {
  const { access }=fixture(); assert.equal(await access.courtExists(scope),true);
  for(const cancha of [1,100,0,NaN,Number.MAX_SAFE_INTEGER+1]) assert.equal(await access.courtExists({...scope,cancha}),false);
  for(const courts of [[],[{id:100,sede_id:2,estado:'activa',numero_reserva:7}],
    [{id:100,sede_id:1,estado:'inactiva',numero_reserva:7}],
    [{id:100,sede_id:1,estado:null,numero_reserva:7}],
    [{sede_id:1,estado:'activa',numero_reserva:7},{sede_id:1,estado:'activa',numero_reserva:7}]]) {
    assert.equal(await fixture({courts}).access.courtExists(scope),false);
  }
});
test('raw venue state and lifecycle deny blocked/expired/inconsistent venues before roles', async () => {
  for(const patch of [{estado:'inactivo'},{alta_estado:'revocada'},{alta_estado:'suspendida'},
    {alta_estado:'provisoria',provisoria_hasta:'2026-12-10T00:00:00Z'},
    {alta_estado:'habilitada',tipo_sede:'provisoria',licencia_activa:true}]) {
    const {access,reads}=fixture({venues:[{...venue,...patch}]});
    assert.equal(await access.authorizeAdmin(user,scope),false);
    assert.equal(reads.some(read=>read.table==='user_roles'),false);
  }
  assert.equal(await fixture({venues:[]}).access.courtExists(scope),false);
});
test('club scope uses only authenticated user_id DB row, rejects spoofed roles and mismatched venue', async () => {
  const {access,reads}=fixture(); assert.equal(await access.authorizeAdmin(user,scope),true);
  const roleRead=reads.find(read=>read.table==='user_roles'); assert.deepEqual(roleRead.filters,[['user_id',user.id]]);
  for(const role of [{role:'admin_club',alcance:'global',sede_id:1},{role:'admin_club',alcance:'sede',sede_id:2},
    {role:'empleado',alcance:'sede',sede_id:1},{role:'editor_contenido',alcance:'global'},
    {role:'admin_nacional',alcance:'global'},{role:'admin_cadena',alcance:'sede',sede_id:1}]) {
    assert.equal(await fixture({roles:[{user_id:user.id,...role}]}).access.authorizeAdmin(user,scope),false);
  }
  assert.equal(await fixture({roles:[]}).access.authorizeAdmin(user,scope),false);
  assert.equal(await fixture({roles:[{user_id:user.id,role:'super_admin',alcance:'global'},{user_id:user.id,role:'admin_club',alcance:'sede',sede_id:1}]}).access.authorizeAdmin(user,scope),false);
});
test('super admin needs strict DB result and coherent global scope, no legacy email elevation', async () => {
  const roles=[{user_id:user.id,role:'super_admin',alcance:'global'}];
  const yes=fixture({roles});assert.equal(await yes.access.authorizeAdmin(user,scope),true);assert.equal(yes.strictCalls(),1);
  assert.equal(await fixture({roles,strict:false}).access.authorizeAdmin(user,scope),false);
  assert.equal(await fixture({roles:[{...roles[0],alcance:'sede'}]}).access.authorizeAdmin(user,scope),false);
});
test('chain requires exact organization-to-venue DB link', async () => {
  const roles=[{user_id:user.id,role:'admin_cadena',alcance:'organizacion',organizacion_id:'org-a'}];
  assert.equal(await fixture({roles,links:[{organizacion_id:'org-a',sede_id:1}]}).access.authorizeAdmin(user,scope),true);
  for(const links of [[],[{organizacion_id:'org-b',sede_id:1}],[{organizacion_id:'org-a',sede_id:2}]]) assert.equal(await fixture({roles,links}).access.authorizeAdmin(user,scope),false);
});
test('chain requires actual active organization; missing/inactive never reaches venue links',async()=>{
  const roles=[{user_id:user.id,role:'admin_cadena',alcance:'organizacion',organizacion_id:'org-a'}];
  const links=[{organizacion_id:'org-a',sede_id:1}];
  for(const organizations of [[],[{id:'org-a',estado:'inactiva'}],[{id:'org-b',estado:'activa'}]]) {
    const {access,reads}=fixture({roles,links,organizations});
    assert.equal(await access.authorizeAdmin(user,scope),false);
    assert.equal(reads.some(read=>read.table==='organizacion_sedes'),false);
  }
  await assert.rejects(fixture({roles,links,failure:'organizaciones'}).access.authorizeAdmin(user,scope),error=>error.status===503&&!/private|SQL/.test(error.message));
});
test('territorial city/province require every geographic parent, with accent normalization', async () => {
  const role={user_id:user.id,role:'admin_nacional',alcance:'ciudad',pais:'Argentina',provincia:'Cordoba',ciudad:'San Jose'};
  assert.equal(await fixture({roles:[role]}).access.authorizeAdmin(user,scope),true);
  for(const patch of [{pais:null},{provincia:''},{ciudad:null},{pais:'España'},{provincia:'Entre Ríos'}]) assert.equal(await fixture({roles:[{...role,...patch}]}).access.authorizeAdmin(user,scope),false);
  assert.equal(await fixture({roles:[{...role,alcance:'provincia',ciudad:null}]}).access.authorizeAdmin(user,scope),true);
  assert.equal(await fixture({roles:[{...role,alcance:'pais',provincia:null,ciudad:null}]}).access.authorizeAdmin(user,scope),true);
});
test('unknown actions/identities deny and lookup failures throw sanitized503, never authorize', async () => {
  const {access}=fixture();assert.equal(await access.authorizeAdmin(null,scope),false);
  assert.equal(await access.authorizeAdmin(user,{...scope,action:'speaker'}),false);
  for(const failure of ['sedes','user_roles','courts','strict','organizacion_sedes']) {
    const roles=[{user_id:user.id,role:failure==='organizacion_sedes'?'admin_cadena':'super_admin',alcance:failure==='organizacion_sedes'?'organizacion':'global',organizacion_id:'org-a'}];
    await assert.rejects(fixture({roles,failure}).access.authorizeAdmin(user,scope),error=>error.status===503&&!/private|SQL|query/.test(error.message));
  }
});
