import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SQL_DIR = resolve(ROOT, 'sql');
const load = (rel) => readFileSync(resolve(SQL_DIR, rel), 'utf8').replace(/NOTIFY pgrst[^;]*;/g, '');

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

async function makeDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  // Reuse the established faithful scoreboard schema, including required
  // clock/score fields and service roles; do not replace original functions.
  const fixture=readFileSync(resolve(ROOT,'routes','scoreboard.recoveryFunctional.test.js'),'utf8').match(/const FIXTURE_SCHEMA_SQL = `([\s\S]*?)`;/)[1];
  await db.exec(fixture);
  await db.exec(`alter table public.sedes add column timezone text default 'UTC';
    create table public.user_roles(user_id uuid,role text,sede_id bigint);
    create table public.reservas(id bigint primary key,user_id uuid,sede_id bigint,cancha bigint,estado text,fecha text,hora text,hora_inicio text);`);
  // Real chronological migrations: rematch extends the original casual guard
  // to casual_free_v1 before free-match creation is exercised.
  for(const file of ['20261212140000_reserva_scoreboard_config.sql','20261213210000_scoreboard_rematch.sql','20261213220000_scoreboard_free_create.sql','20261213233000_scoreboard_screen_config.sql','sede_operation_audit.proposed.sql','scoreboard_entry_audit.proposed.sql'])await db.exec(load(file));
  return { db };
}

async function seedGrant(db, user, role, sedeId) {
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, $2, $3)`, [user, role, sedeId]);
}

const freeCtx = (actor) => ({ actor_id: actor, actor_name: 'Admin Club', accion: 'scoreboard:free:create' });
const screenCtx = (actor) => ({ actor_id: actor, actor_name: 'Admin Club', accion: 'scoreboard:screen_config:save' });
const reservaCtx = (actor) => ({ actor_id: actor, actor_name: 'Admin Club', accion: 'scoreboard:reserva:open' });

test('free create audited: created -> 1 static audit; identical retry (existing) -> no new audit', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 9);
  const config = { version: 1, equipos: [{ nombre: 'A', jugadores: ['a','b'], color: '#4f7cff' }, { nombre: 'B', jugadores: ['c','d'], color: '#ff4d4d' }], reglas: { sets: 1, games: 6, dif2: false, tb: false, third: 'stb' } };
  const id = '00000000-0000-4000-8000-0000000000f1';
  const r = await db.query(`select public.scoreboard_free_create_audited($1,$2,$3,'1',$4::jsonb,'A',$5::jsonb) as result`, [id, UUID_A, 9, JSON.stringify(config), JSON.stringify(freeCtx(UUID_A))]);
  assert.equal(r.rows[0].result.status, 'created');
  assert.equal((await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`)).rows[0].n, 1);
  const again = await db.query(`select public.scoreboard_free_create_audited($1,$2,$3,'1',$4::jsonb,'A',$5::jsonb) as result`, [id, UUID_A, 9, JSON.stringify(config), JSON.stringify(freeCtx(UUID_A))]);
  assert.equal(again.rows[0].result.status, 'existing');
  assert.equal((await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`)).rows[0].n, 1, 'no duplicate audit on retry');
});

test('screen config save audited: saved -> 1 audit; conflict -> 0; audit failure rolls back revision', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 9);
  const cfg = { lista: [{ nombre: 'S1', categoria: 'a', logo_url: 'https://x/1.png', orden: 1 }] };
  const r = await db.query(`select public.scoreboard_screen_config_save_audited(9,$1,0,$2::jsonb,$3::jsonb) as result`, [UUID_A, JSON.stringify(cfg), JSON.stringify(screenCtx(UUID_A))]);
  assert.equal(r.rows[0].result.status, 'saved');
  assert.equal(r.rows[0].result.revision, 1);
  assert.equal((await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`)).rows[0].n, 1);
  // conflict (stale revision) -> no audit
  const conflict = await db.query(`select public.scoreboard_screen_config_save_audited(9,$1,0,$2::jsonb,$3::jsonb) as result`, [UUID_A, JSON.stringify(cfg), JSON.stringify(screenCtx(UUID_A))]);
  assert.equal(conflict.rows[0].result.status, 'conflict');
  assert.equal((await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`)).rows[0].n, 1);
  // audit failure rolls back revision
  await db.query(`drop table public.sedes_operacion_auditoria`);
  await assert.rejects(() => db.query(`select public.scoreboard_screen_config_save_audited(9,$1,1,$2::jsonb,$3::jsonb) as result`, [UUID_A, JSON.stringify(cfg), JSON.stringify(screenCtx(UUID_A))]));
  assert.equal((await db.query(`select (scoreboard_screen_config->>'revision')::int as rev from public.sedes where id=9`)).rows[0].rev, 1, 'revision rolled back');
});

test('reserva open audited: opened -> 1 audit; revoked/foreign role denied before write', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 9);
  await db.query(`insert into public.reservas (id, user_id, sede_id, cancha, estado) values (7, $1, 9, 1, 'confirmada')`, [UUID_A]);
  const r = await db.query(`select public.reserva_scoreboard_open_audited(7,$1,0,$2::jsonb) as result`, [UUID_A, JSON.stringify(reservaCtx(UUID_A))]);
  assert.equal(r.rows[0].result.status, 'opened');
  assert.equal((await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`)).rows[0].n, 1);
  // revoked/foreign role
  await db.query(`delete from public.user_roles`);
  await seedGrant(db, UUID_B, 'admin_club', 8);
  await assert.rejects(() => db.query(`select public.reserva_scoreboard_open_audited(7,$1,0,$2::jsonb) as result`, [UUID_B, JSON.stringify(reservaCtx(UUID_B))]), /SCOREBOARD_AUDIT_ROLE_FORBIDDEN/);
});

const QA_FREE_CONFIG={version:1,equipos:[{nombre:'A',jugadores:['a','b'],color:'#4f7cff'},{nombre:'B',jugadores:['c','d'],color:'#ff4d4d'}],reglas:{sets:1,games:6,dif2:true,tb:true,third:'set'}};
async function entrySnapshot(db){
 const out={};for(const table of ['sedes','reservas','reserva_scoreboard_config','scoreboard_partidos','scoreboard_match_config','sedes_operacion_auditoria'])out[table]=(await db.query(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) as rows from public.${table} t`)).rows[0].rows;return out;
}
async function denyEntryAudit(db){await db.exec("create function public.deny_entry_audit() returns trigger language plpgsql as $$ begin raise exception 'QA_ENTRY_AUDIT_DENIED'; end $$; create trigger deny_entry_audit before insert on public.sedes_operacion_auditoria for each row execute function public.deny_entry_audit();");}

test('actual free/open writes fully roll back on audit INSERT rejection; unrelated rows remain',async(t)=>{
 for(const kind of ['free','open']){
  const {db}=await makeDb(t);await seedGrant(db,UUID_A,'super_admin',null);
  await db.query("insert into public.scoreboard_partidos(id,sede_id,cancha,equipo_a_nombre,equipo_b_nombre) values('00000000-0000-4000-8000-0000000000a2',9,'2','Unrelated A','Unrelated B')");
  await db.query("insert into public.reservas(id,user_id,sede_id,cancha,estado) values(7,$1,9,1,'confirmada')",[UUID_A]);
  await denyEntryAudit(db);const before=await entrySnapshot(db);
  const call=kind==='free'?()=>db.query("select public.scoreboard_free_create_audited($1,$2,9,'1',$3::jsonb,'A',$4::jsonb)",['00000000-0000-4000-8000-0000000000a1',UUID_A,JSON.stringify(QA_FREE_CONFIG),JSON.stringify(freeCtx(UUID_A))]):()=>db.query("select public.reserva_scoreboard_open_audited(7,$1,0,$2::jsonb)",[UUID_A,JSON.stringify(reservaCtx(UUID_A))]);
  await assert.rejects(call,/QA_ENTRY_AUDIT_DENIED/);assert.deepEqual(await entrySnapshot(db),before,kind+' full durable state rollback');
 }
});

test('legacy freeze is audited exactly once; failure preserves pre-existing marker and config snapshot',async(t)=>{
 const {db}=await makeDb(t);await seedGrant(db,UUID_A,'super_admin',null);
 await db.query("insert into public.reservas(id,user_id,sede_id,cancha,estado) values(7,$1,9,1,'confirmada')",[UUID_A]);
 const initial=(await db.query('select public.reserva_scoreboard_open(7,$1,0) as result',[UUID_A])).rows[0].result;assert.equal(initial.status,'opened');
 // Faithful pre-existing legacy marker with its matching immutable snapshot,
 // but the reservation config has not yet been frozen/adopted.
 await db.query('update public.reserva_scoreboard_config set opened_scoreboard_id=null,frozen_at=null where reserva_id=7');
 const rev=(await db.query('select revision from public.reserva_scoreboard_config where reserva_id=7')).rows[0].revision;
 const call=()=>db.query('select public.reserva_scoreboard_open_audited(7,$1,$2,$3::jsonb) as result',[UUID_A,rev,JSON.stringify(reservaCtx(UUID_A))]);
 await denyEntryAudit(db);const before=await entrySnapshot(db);await assert.rejects(call,/QA_ENTRY_AUDIT_DENIED/);assert.deepEqual(await entrySnapshot(db),before);
 await db.exec('drop trigger deny_entry_audit on public.sedes_operacion_auditoria');
 const adopted=(await call()).rows[0].result;assert.equal(adopted.status,'legacy_frozen');assert.equal(adopted.scoreboard_id,initial.scoreboard_id);
 assert.equal((await call()).rows[0].result.status,'already_opened');
 const audit=(await db.query('select actor_user_id,actor_role,accion from public.sedes_operacion_auditoria')).rows;
 assert.deepEqual(audit,[{actor_user_id:UUID_A,actor_role:'super_admin',accion:'scoreboard:reserva:open'}]);
});

test('new entry RPCs reject forged/null context and invalid grants; helper has no direct browser/service execute',async(t)=>{
 const {db}=await makeDb(t);await seedGrant(db,UUID_A,'super_admin',null);
 const invoke=ctx=>db.query("select public.scoreboard_free_create_audited($1,$2,9,'1',$3::jsonb,'A',$4::jsonb)",['00000000-0000-4000-8000-0000000000a1',UUID_A,JSON.stringify(QA_FREE_CONFIG),JSON.stringify(ctx)]);
 const before=await entrySnapshot(db);
 await assert.rejects(()=>invoke({...freeCtx(UUID_A),actor_id:UUID_B}),/Invalid scoreboard audit context/);
 await assert.rejects(()=>invoke({...freeCtx(UUID_A),accion:null}),/Invalid scoreboard audit context/);assert.deepEqual(await entrySnapshot(db),before);
 for(const grants of [[],[{role:null,sede_id:null}],[{role:'admin_club',sede_id:null}],[{role:'admin_club',sede_id:8}],[{role:'admin_club',sede_id:9},{role:'super_admin',sede_id:null}]]){
  await db.query('delete from public.user_roles');for(const g of grants)await seedGrant(db,UUID_A,g.role,g.sede_id);
  await assert.rejects(()=>invoke(freeCtx(UUID_A)),/SCOREBOARD_AUDIT_ROLE_/);
 }
 assert.equal((await db.query('select count(*)::int as n from public.sedes_operacion_auditoria')).rows[0].n,0);
 for(const role of ['anon','authenticated','service_role'])assert.equal((await db.query("select has_function_privilege($1,'public.scoreboard_entry_audit_append(bigint,uuid,text,text,text)','execute') as ok",[role])).rows[0].ok,false);
});
