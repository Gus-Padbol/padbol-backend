import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import {
  parseSection, parsePageParams, validateVenueCatalog, mapSedePublic,
  listTorneos, listJugadores, mapTorneoPublic,
} from './representanteListsService.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const UUID_C = '33333333-3333-4333-8333-333333333333';

async function makePool() {
  const db = new PGlite();
  await db.exec(`
    create table public.torneos (
      id bigserial primary key,
      nombre text,
      sede_id bigint,
      fecha_inicio date,
      fecha_fin date,
      estado text,
      deporte text,
      formato_equipo text
    );
    create table public.sede_jugadores (
      id bigserial primary key,
      sede_id bigint,
      user_id uuid,
      estado text,
      desvinculado_at timestamptz
    );
    create table public.jugadores_perfil (
      id bigserial primary key,
      user_id uuid,
      nombre text,
      apellido text,
      nombre_saludo text,
      username text,
      apodo text,
      alias text,
      email text,
      telefono text
    );
  `);
  return { db, pool: { query: (sql, params) => db.query(sql, params) } };
}

test('parsePageParams rejects fractions/exponents/arrays/booleans/negatives and unsafe sums', () => {
  assert.deepEqual(parsePageParams({}), { limit: 50, offset: 0 });
  assert.deepEqual(parsePageParams({ limit: '25', offset: '10' }), { limit: 25, offset: 10 });
  for (const bad of [{ limit: '1.5' }, { limit: '1e2' }, { limit: ['50'] }, { limit: true }, { limit: '-1' }, { limit: '0' }, { offset: '-1' }, { offset: 'abc' }, { offset: '' }, { offset: null }]) {
    assert.throws(() => parsePageParams(bad), /invalid_/);
  }
  assert.throws(() => parsePageParams({ limit: '100', offset: '9007199254740991' }), /invalid_/);
});

test('parseSection defaults to sedes and rejects unknown sections', () => {
  assert.equal(parseSection(undefined), 'sedes');
  assert.throws(()=>parseSection(''),/invalid_section/);
  assert.equal(parseSection('torneos'), 'torneos');
  assert.throws(() => parseSection('pagos'), /invalid_section/);
  assert.throws(() => parseSection(42), /invalid_section/);
});

test('validateVenueCatalog rejects bool/null/array/fraction/duplicate and unsafe IDs', () => {
  assert.deepEqual(validateVenueCatalog([{ id: 4 }, { id: '12' }]), [4, 12]);
  assert.throws(() => validateVenueCatalog([{ id: true }]), /invalid_venue_catalog/);
  assert.throws(() => validateVenueCatalog([{ id: null }]), /invalid_venue_catalog/);
  assert.throws(() => validateVenueCatalog([{ id: [4] }]), /invalid_venue_catalog/);
  assert.throws(() => validateVenueCatalog([{ id: '1.5' }]), /invalid_venue_catalog/);
  assert.throws(() => validateVenueCatalog([{ id: 4 }, { id: '4' }]), /duplicate_venue_catalog/);
});

test('listTorneos selects formato_equipo, never sede_nombre/formato, with real out-of-range total', async () => {
  const { pool, db } = await makePool();
  for (let i = 1; i <= 1200; i++) {
    await db.query(`insert into public.torneos (nombre, sede_id, fecha_inicio, deporte, formato_equipo) values ($1, $2, $3, 'padbol', 'duplas')`, [`T${i}`, i % 3 === 0 ? 4 : 9, `2026-12-${String((i % 28) + 1).padStart(2, '0')}`]);
  }
  const page = await listTorneos(pool, { ids: [4, 9], limit: 50, offset: 0 });
  assert.equal(page.total, 1200);
  assert.equal(page.rows.length, 50);
  assert.ok('formato_equipo' in page.rows[0]);
  assert.ok(!('formato' in page.rows[0]) && !('sede_nombre' in page.rows[0]));
  const out = await listTorneos(pool, { ids: [4, 9], limit: 50, offset: 2000 });
  assert.equal(out.total, 1200);
  assert.equal(out.rows.length, 0);
});

test('listJugadores dedupes by user UUID across venues, excludes inactive, keeps same-name users distinct, omits private fields', async () => {
  const { pool, db } = await makePool();
  // same name, different users -> must remain two rows (no name merge)
  await db.query(`insert into public.jugadores_perfil (id, user_id, nombre, apellido, username, email, telefono) values
    (1, $1, 'Gus', 'Perez', 'gus', 'gus@x.invalid', '+549000'),
    (2, $2, 'Gus', 'Perez', 'gus2', 'gus2@x.invalid', '+549001'),
    (3, $3, 'Otro', 'User', 'otro', 'otro@x.invalid', '+549002')`, [UUID_A, UUID_B, UUID_C]);
  // A active in two venues (dedupe), B active once, C inactive, C also active in another venue but with a second profile row
  await db.query(`insert into public.sede_jugadores (sede_id, user_id, estado, desvinculado_at) values
    (4, $1, 'activo', null), (9, $1, 'activo', null),
    (4, $2, 'activo', null),
    (4, $3, 'inactivo', now())`, [UUID_A, UUID_B, UUID_C]);

  const page = await listJugadores(pool, { ids: [4, 9], limit: 50, offset: 0 });
  assert.equal(page.total, 2, 'A (deduped) + B = 2; inactive C excluded');
  const names = page.rows.filter((r) => r.nombre === 'Gus');
  assert.equal(names.length, 2, 'same-name different-users not merged');
  for (const row of page.rows) {
    assert.ok(!('email' in row) && !('telefono' in row) && !('user_id' in row), 'no private contact/identity');
    assert.equal(typeof row.id, 'number');
  }
});

test('listJugadores count is real for out-of-range page and consistent snapshot', async () => {
  const { pool, db } = await makePool();
  await db.query(`insert into public.jugadores_perfil (id, user_id, nombre) select g, ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'U'||g from generate_series(1, 1200) g`);
  await db.query(`insert into public.sede_jugadores (sede_id, user_id, estado, desvinculado_at) select 4, user_id, 'activo', null from public.jugadores_perfil`);
  const out = await listJugadores(pool, { ids: [4], limit: 50, offset: 1200 });
  assert.equal(out.total, 1200);
  assert.equal(out.rows.length, 0);
});

 test('exact empty-page count uses one database statement and missing/malformed totals fail, never zero fallback',async()=>{
  for(const result of [{rows:[]},{rows:[{items:[],total:null}]},{rows:[{items:[],total:'NaN'}]},{rows:[{items:[],total:'9007199254740992'}]},{rows:[{items:[],total:'1'}]}]){let reads=0;await assert.rejects(()=>listTorneos({query:async()=>{reads++;return result;}},{ids:[4],limit:50,offset:0}),/unavailable/);assert.equal(reads,1);}
  let reads=0;const result=await listJugadores({query:async(sql,params)=>{reads++;assert.ok(!/insert|update|delete/i.test(sql));assert.deepEqual(params,[[4],50,1500]);return {rows:[{items:[],total:'1200'}]};}},{ids:[4],limit:50,offset:1500});assert.equal(reads,1);assert.equal(result.total,1200);assert.deepEqual(result.rows,[]);
 });
 test('bigint public player IDs stay exact and profiles with duplicate UUID choose deterministic row before paging',async(t)=>{
  const {pool,db}=await makePool();t.after(()=>db.close());await db.query("insert into public.jugadores_perfil(id,user_id,nombre) values (9007199254740993,$1,'Original'),(9007199254740994,$1,'Duplicate')",[UUID_A]);await db.query("insert into public.sede_jugadores(sede_id,user_id,estado) values (4,$1,'activo'),(9,$1,'activo')",[UUID_A]);const p=await listJugadores(pool,{ids:[4,9],limit:50,offset:0});assert.equal(p.total,1);assert.equal(p.rows[0].id,'9007199254740993');assert.equal(p.rows[0].nombre,'Original');
 });
