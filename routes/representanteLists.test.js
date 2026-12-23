import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { mountAdminCoreRoutes } from './adminCore.js';

const scopeNational = { rol: 'admin_nacional', alcance: 'pais', pais: 'Argentina' };
const venues = [{ id: 4, nombre: 'Club QA', pais: 'Argentina', ciudad: 'La Plata', numero_licencia: 'L-1', licencia_activa: true, alta_estado: 'habilitada', provisoria_hasta: null, alta_en: '2026-01-01', estado: 'activa', tipo_sede: 'club', titular_email: 'secret@x.invalid', titular_telefono: '+549000' }];

function fixture(overrides = {}) {
  const handlers = {}; const reads = [];
  const app = { get: (path, handler) => { handlers[path] = handler; } };
  const pgPool = overrides.pgPool || { query: async () => { reads.push('query'); return { rows: [] }; } };
  mountAdminCoreRoutes(app, {
    supabaseAdmin: { from: () => { reads.push('supabase'); return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }; } },
    pgPool,
    getAuthenticatedUser: async () => ({ user: { id: '00000000-0000-4000-8000-000000000001' } }),
    fetchUserRoleRowForAuthUser: async () => ({ role: 'admin_club', sede_id: 4 }),
    resolveTerritorialScope: overrides.resolveTerritorialScope || (async () => scopeNational),
    sedesPermitidasPorScope: overrides.sedesPermitidasPorScope || (async () => ({ mode: 'pais', sedes: venues })),
    ...overrides,
  });
  async function run(query = {}) {
    const res = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await handlers['/api/admin/representante/listas']({ query }, res);
    return res;
  }
  return { run, reads };
}

test('missing or non-national role, superA, global and incomplete geography deny before data reads', async () => {
  const cases = [
    { resolveTerritorialScope: async () => null },
    { resolveTerritorialScope: async () => ({ rol: 'admin_club', alcance: 'sede', sedeId: 4 }) },
    { resolveTerritorialScope: async () => ({ ...scopeNational, superA: true }) },
    { resolveTerritorialScope: async () => ({ rol: 'admin_nacional', alcance: 'global' }) },
    { resolveTerritorialScope: async () => ({ rol: 'admin_nacional', alcance: 'pais' }) },
    { resolveTerritorialScope: async () => ({ rol: 'admin_nacional', alcance: 'provincia', pais: 'Argentina' }) },
  ];
  for (const opts of cases) {
    const f = fixture(opts);
    const res = await f.run();
    assert.ok([401, 403].includes(res.statusCode), `status ${res.statusCode}`);
    assert.deepEqual(f.reads, [], 'no data reads on denial');
  }
});

test('malformed provider scope mode or venue catalog fails closed', async () => {
  const f = fixture({ sedesPermitidasPorScope: async () => ({ mode: 'global', sedes: venues }) });
  assert.equal((await f.run()).statusCode, 502);
  const dup = fixture({ sedesPermitidasPorScope: async () => ({ mode: 'pais', sedes: [{ id: 4 }, { id: '4' }] }) });
  assert.equal((await dup.run()).statusCode, 502);
  const bool = fixture({ sedesPermitidasPorScope: async () => ({ mode: 'pais', sedes: [{ id: true }] }) });
  assert.equal((await bool.run()).statusCode, 502);
});

test('invalid query values reject without reads', async () => {
  for (const query of [{ section: 'pagos' }, { limit: '1.5' }, { limit: '1e2' }, { limit: ['50'] }, { limit: true }, { offset: '-1' }, { offset: 'abc' }, { limit: '100', offset: '9007199254740991' }]) {
    const f = fixture();
    const res = await f.run(query);
    assert.equal(res.statusCode, 400, JSON.stringify(query));
    assert.deepEqual(f.reads, []);
  }
});

test('sedes section returns public fields only with real total and pagination', async () => {
  const f = fixture();
  const res = await f.run({ section: 'sedes', limit: '10', offset: '0' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.section, 'sedes');
  assert.equal(res.body.status, 'ready');
  assert.equal(res.body.total, 1);
  const sede = res.body.rows[0];
  assert.equal(sede.nombre, 'Club QA');
  assert.equal(sede.numero_licencia, 'L-1');
  assert.equal(sede.licencia_activa, true);
  assert.ok(!('titular_email' in sede) && !('titular_telefono' in sede));
});

test('torneos section uses formato_equipo and authorized catalog sede name; DB error is 503 not empty', async () => {
  const db = new PGlite();
  await db.exec(`create table public.torneos (id bigserial primary key, nombre text, sede_id bigint, fecha_inicio date, fecha_fin date, estado text, deporte text, formato_equipo text)`);
  await db.query(`insert into public.torneos (nombre, sede_id, fecha_inicio, deporte, formato_equipo) values ('T', 4, '2026-12-01', 'padbol', 'duplas')`);
  const pool = { query: (sql, params) => db.query(sql, params) };
  const f = fixture({ pgPool: pool });
  const res = await f.run({ section: 'torneos', limit: '10', offset: '0' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.total, 1);
  const t = res.body.rows[0];
  assert.equal(t.formato_equipo, 'duplas');
  assert.equal(t.sede_nombre, 'Club QA');
  assert.ok(!('formato' in t), 'no nonexistent formato column');
  const err = fixture({ pgPool: { query: async () => { throw new Error('boom'); } } });
  assert.equal((await err.run({ section: 'torneos' })).statusCode, 503);
});

test('jugadores section is read-only and omits private fields', async () => {
  const db = new PGlite();
  await db.exec(`
    create table public.sede_jugadores (id bigserial primary key, sede_id bigint, user_id uuid, estado text, desvinculado_at timestamptz);
    create table public.jugadores_perfil (id bigserial primary key, user_id uuid, nombre text, apellido text, nombre_saludo text, username text, apodo text, alias text, email text, telefono text);
  `);
  await db.query(`insert into public.jugadores_perfil (id, user_id, nombre, username, email, telefono) values (1, '11111111-1111-4111-8111-111111111111', 'Ana', 'ana', 'ana@x.invalid', '+549000')`);
  await db.query(`insert into public.sede_jugadores (sede_id, user_id, estado, desvinculado_at) values (4, '11111111-1111-4111-8111-111111111111', 'activo', null)`);
  const pool = { query: (sql, params) => db.query(sql, params) };
  const f = fixture({ pgPool: pool });
  const res = await f.run({ section: 'jugadores', limit: '10', offset: '0' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.total, 1);
  const row = res.body.rows[0];
  assert.equal(row.nombre, 'Ana');
  assert.ok(!('email' in row) && !('telefono' in row) && !('user_id' in row));
});

 test('foreign country and same-named city under another province fail closed before scoped reads',async()=>{
  for(const [scope,row] of [[scopeNational,{...venues[0],pais:'España'}],[{rol:'admin_nacional',alcance:'ciudad',pais:'Argentina',provincia:'Buenos Aires',ciudad:'San Martín'},{...venues[0],provincia:'Córdoba',ciudad:'San Martín'}]]){const f=fixture({resolveTerritorialScope:async()=>scope,sedesPermitidasPorScope:async()=>({mode:scope.alcance,sedes:[row]})});assert.equal((await f.run({section:'jugadores'})).statusCode,502);assert.deepEqual(f.reads,[]);}
 });
 test('empty actual authorized scope returns a real empty page without a profile or tournament query',async()=>{
  const f=fixture({sedesPermitidasPorScope:async()=>({mode:'pais',sedes:[]})});for(const section of ['sedes','altas','torneos','jugadores']){const r=await f.run({section});assert.equal(r.statusCode,200);assert.equal(r.body.total,0);assert.deepEqual(r.body.rows,[]);}assert.deepEqual(f.reads,[]);
 });
