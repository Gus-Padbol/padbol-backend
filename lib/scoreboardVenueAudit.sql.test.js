import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const ORIGINAL_SQL = readFileSync(resolve(ROOT, 'sql', '20261021120000_scoreboard_atomic_mutation.sql'), 'utf8');
const WRAPPER_SQL = readFileSync(resolve(ROOT, 'sql', 'scoreboard_venue_audit.proposed.sql'), 'utf8');

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const PARTIDO = '00000000-0000-4000-8000-000000000001';

async function makeDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.user_roles (user_id uuid, role text, sede_id bigint);
    create table public.sedes (id bigint primary key);
    insert into public.sedes (id) values (7);
    create table public.scoreboard_historial_puntos (
      id uuid primary key default gen_random_uuid(), partido_id uuid, equipo text, score_a_antes int, score_b_antes int, set_numero int,
      games_a_antes int, games_b_antes int, sets_a_antes int, sets_b_antes int,
      es_tiebreak_antes boolean, estado_antes text, historial_sets_antes jsonb, saque_actual_antes text
    );
    create table public.scoreboard_partidos (
      id uuid primary key, sede_id bigint, estado text default 'pendiente', saque_actual text default 'A',
      score_a int default 0, score_b int default 0, games_a int default 0, games_b int default 0,
      sets_a int default 0, sets_b int default 0, historial_sets jsonb default '[]', es_tiebreak boolean default false,
      ultimo_punto text, historial_puntos jsonb default '[]',
      cronometro_inicio timestamptz, cronometro_pausado boolean default false, cronometro_segundos int default 0,
      created_at timestamptz default now(), updated_at timestamptz default now(),
      control_token_hash text, control_token_created_at timestamptz, control_token_revoked_at timestamptz
    );
    insert into public.scoreboard_partidos (id, sede_id, estado, updated_at) values ('${PARTIDO}', 7, 'pendiente', '2027-03-12T12:00:00Z');
    create table public.sedes_operacion_auditoria (
      id bigint generated always as identity primary key,
      sede_id bigint, actor_user_id uuid, actor_name text, actor_role text, accion text, resumen text, revision integer, created_at timestamptz default clock_timestamp()
    );
  `);
  await db.exec(ORIGINAL_SQL);
  await db.exec(WRAPPER_SQL);
  await db.exec(`alter table public.scoreboard_partidos add column reserva_id bigint, add column torneo_id bigint, add column partido_torneo_id bigint;
    create table public.scoreboard_match_config(partido_id uuid primary key,reserva_id bigint,revision integer,rules jsonb,casual_scoring_policy jsonb);`);
  const casualSql=readFileSync(resolve(ROOT,'sql','20261213210000_scoreboard_rematch.sql'),'utf8');
  const start=casualSql.indexOf('create or replace function public.scoreboard_assert_casual_policy(');
  const end=casualSql.indexOf('end $$;',start)+'end $$;'.length;
  assert.ok(start>=0 && end>start,'load existing actual casual guard');
  await db.exec(casualSql.slice(start,end));
  return { db };
}

async function seedGrant(db, user, role, sedeId) {
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, $2, $3)`, [user, role, sedeId]);
}

async function auditedStart(db, ctx, expected = '2027-03-12T12:00:00Z', overrides = {}) {
  const next = { id: PARTIDO, estado: 'en_curso', cronometro_inicio: '2027-03-12T13:00:00Z', cronometro_pausado: false, cronometro_segundos: 0, updated_at: '2027-03-12T13:00:00Z', ...overrides };
  return db.query(`select public.scoreboard_commit_mutation_audited($1,$2,$3::jsonb,'update',$4::jsonb) as result`, [PARTIDO, expected, JSON.stringify(next), JSON.stringify(ctx)]);
}

test('actual wrapper (loaded from real SQL) start + pause append one static audit each; pause sets pausado=true', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 7);
  const ctxStart = { actor_id: UUID_A, actor_name: 'Admin Club', accion: 'scoreboard:clock:start' };
  const r1 = await auditedStart(db, ctxStart);
  assert.ok(r1.rows[0].result, 'start persisted');
  assert.equal((await db.query(`select cronometro_pausado from public.scoreboard_partidos where id=$1`, [PARTIDO])).rows[0].cronometro_pausado, false);

  const pauseNext = { id: PARTIDO, estado: 'en_curso', cronometro_inicio: null, cronometro_pausado: true, cronometro_segundos: 0, updated_at: '2027-03-12T14:00:00Z' };
  const r2 = await db.query(`select public.scoreboard_commit_mutation_audited($1,$2,$3::jsonb,'update',$4::jsonb) as result`, [PARTIDO, r1.rows[0].result.updated_at, JSON.stringify(pauseNext), JSON.stringify({ actor_id: UUID_A, actor_name: 'Admin Club', accion: 'scoreboard:clock:pause' })]);
  assert.ok(r2.rows[0].result, 'pause persisted');
  assert.equal((await db.query(`select cronometro_pausado from public.scoreboard_partidos where id=$1`, [PARTIDO])).rows[0].cronometro_pausado, true);
  const audit = await db.query(`select accion, resumen from public.sedes_operacion_auditoria order by id`);
  assert.deepEqual(audit.rows.map(r => r.accion), ['scoreboard:clock:start', 'scoreboard:clock:pause']);
  assert.ok(audit.rows.every(r => !/Admin Club|13:00|14:00|clock/.test(r.resumen)), 'static summaries only');
});

test('no-op (clock/estado unchanged) returns same row/xmin with no write/audit; stale CAS returns null', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 7);
  const before = await db.query(`select xmin::text as x, estado, cronometro_inicio from public.scoreboard_partidos where id=$1`, [PARTIDO]);
  await db.query('update public.scoreboard_partidos set cronometro_pausado=true where id=$1',[PARTIDO]);
  const version=(await db.query('select updated_at::text as version,xmin::text as x from public.scoreboard_partidos where id=$1',[PARTIDO])).rows[0];
  // repeated pause: same business fields, only updated_at differs
  const noopNext = { id: PARTIDO, estado: 'pendiente', cronometro_inicio: null, cronometro_pausado: true, cronometro_segundos: 0, updated_at: '2027-03-12T13:00:00Z' };
  const r = await db.query(`select public.scoreboard_commit_mutation_audited($1,$2,$3::jsonb,'update',$4::jsonb) as result`, [PARTIDO, version.version, JSON.stringify(noopNext), JSON.stringify({ actor_id: UUID_A, accion: 'scoreboard:clock:pause' })]);
  assert.ok(r.rows[0].result, 'no-op returns current row');
  const after = await db.query(`select xmin::text as x, estado from public.scoreboard_partidos where id=$1`, [PARTIDO]);
  assert.equal(after.rows[0].x, version.x, 'xmin unchanged (no write)');
  assert.equal((await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`)).rows[0].n, 0, 'no audit on no-op');
  // stale CAS -> null, no audit
  const stale = await db.query(`select public.scoreboard_commit_mutation_audited($1,$2,$3::jsonb,'update',$4::jsonb) as result`, [PARTIDO, '2027-03-12T11:00:00Z', JSON.stringify({ ...noopNext, estado: 'en_curso' }), JSON.stringify({ actor_id: UUID_A, accion: 'scoreboard:clock:start' })]);
  assert.equal(stale.rows[0].result, null, 'stale CAS returns null');
});

test('audit insert failure rolls back the underlying original mutation and history unchanged', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'super_admin', null);
  await db.query(`drop table public.sedes_operacion_auditoria`);
  await assert.rejects(() => auditedStart(db, { actor_id: UUID_A, accion: 'scoreboard:clock:start' }));
  const row = await db.query(`select estado, cronometro_inicio from public.scoreboard_partidos where id=$1`, [PARTIDO]);
  assert.equal(row.rows[0].estado, 'pendiente', 'clock mutation rolled back');
  assert.equal(row.rows[0].cronometro_inicio, null);
});

test('null role / null sede / duplicate grant / foreign grant denied before mutation', async (t) => {
  const { db } = await makeDb(t);
  const ctx = { actor_id: UUID_A, accion: 'scoreboard:clock:start' };
  // no rows -> ambiguous
  await assert.rejects(() => auditedStart(db, ctx), /SCOREBOARD_ROLE_AMBIGUOUS/);
  // null role + null sede
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, null, null)`, [UUID_A]);
  await assert.rejects(() => auditedStart(db, ctx), /SCOREBOARD_ROLE_FORBIDDEN/);
  await db.query("update public.user_roles set role='admin_club',sede_id=null");
  await assert.rejects(() => auditedStart(db,ctx), /SCOREBOARD_ROLE_FORBIDDEN/);
  // duplicate grant
  await db.query(`delete from public.user_roles`);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 7), ($1, 'admin_club', 9)`, [UUID_A]);
  await assert.rejects(() => auditedStart(db, ctx), /SCOREBOARD_ROLE_AMBIGUOUS/);
  // foreign grant
  await db.query(`delete from public.user_roles`);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 9)`, [UUID_B]);
  await assert.rejects(() => auditedStart(db, { actor_id: UUID_B, accion: 'scoreboard:clock:start' }), /SCOREBOARD_ROLE_FORBIDDEN/);
  assert.equal((await db.query(`select estado from public.scoreboard_partidos where id=$1`, [PARTIDO])).rows[0].estado, 'pendiente', 'no mutation on denied roles');
});

test('wrapper has no execute grant for anon/authenticated; original function unchanged', async (t) => {
  const { db } = await makeDb(t);
  const anon = await db.query(`select has_function_privilege('anon','public.scoreboard_commit_mutation_audited(uuid,timestamptz,jsonb,text,jsonb,jsonb,uuid)','execute') as ok`);
  assert.equal(anon.rows[0].ok, false, 'anon cannot execute wrapper');
  const svc = await db.query(`select has_function_privilege('service_role','public.scoreboard_commit_mutation_audited(uuid,timestamptz,jsonb,text,jsonb,jsonb,uuid)','execute') as ok`);
  assert.equal(svc.rows[0].ok, true, 'service_role can execute wrapper');
  assert.equal((await db.query("select has_function_privilege('authenticated','public.scoreboard_commit_mutation_audited(uuid,timestamptz,jsonb,text,jsonb,jsonb,uuid)','execute') as ok")).rows[0].ok,false);
  const orig = await db.query(`select has_function_privilege('service_role','public.scoreboard_commit_mutation(uuid,timestamptz,jsonb,text,jsonb,uuid)','execute') as ok`);
  assert.equal(orig.rows[0].ok, true, 'original still granted to service_role');
});

// Real existing casual snapshot guard + actual audited SQL, not a guard stub.
test('casual clock preserves actual snapshot guard and atomic audit; invalid snapshot/revocation/score change cannot mutate',async(t)=>{
 const {db}=await makeDb(t);await seedGrant(db,UUID_A,'admin_club',7);
 const rules={sets:3,games:6,dif2:true,tb:true,third:'stb'};
 const policy={id:'casual_free_v1',partido_id:PARTIDO,rules};const proof={revision:1,reserva_id:null,policy};
 await db.query('insert into public.scoreboard_match_config values($1,null,1,$2::jsonb,$3::jsonb)',[PARTIDO,JSON.stringify(rules),JSON.stringify(policy)]);
 const ctx={actor_id:UUID_A,actor_name:'QA',accion:'scoreboard:clock:start'};
 const next={estado:'en_curso',cronometro_inicio:'2027-03-12T13:00:00Z',cronometro_pausado:false,cronometro_segundos:0};
 const call=(snapshot=proof,patch=next)=>db.query("select public.scoreboard_commit_casual_mutation_audited($1,$2,$3::jsonb,'update',$4::jsonb,null,null,$5::jsonb) as result",[PARTIDO,'2027-03-12T12:00:00Z',JSON.stringify(patch),JSON.stringify(ctx),JSON.stringify(snapshot)]);
 await assert.rejects(()=>call({...proof,revision:2}),/FREE_POLICY_SNAPSHOT_CHANGED/);
 await assert.rejects(()=>call(proof,{...next,score_a:15}),/SCOREBOARD_AUDIT_CLOCK_ONLY/);
 await db.exec("create function reject_clock_audit() returns trigger language plpgsql as $$ begin raise exception 'QA_AUDIT_REJECTED'; end $$; create trigger reject_clock_audit before insert on public.sedes_operacion_auditoria for each row execute function reject_clock_audit();");
 const before=(await db.query('select to_jsonb(b) as row from public.scoreboard_partidos b where id=$1',[PARTIDO])).rows[0].row;
 await assert.rejects(()=>call(),/QA_AUDIT_REJECTED/);
 assert.deepEqual((await db.query('select to_jsonb(b) as row from public.scoreboard_partidos b where id=$1',[PARTIDO])).rows[0].row,before);
 await db.exec('drop trigger reject_clock_audit on public.sedes_operacion_auditoria');
 await db.query("update public.user_roles set role='jugador' where user_id=$1",[UUID_A]);await assert.rejects(()=>call(),/SCOREBOARD_ROLE_FORBIDDEN/);
 await db.query("update public.user_roles set role='admin_club' where user_id=$1",[UUID_A]);const saved=await call();assert.equal(saved.rows[0].result.estado,'en_curso');
 assert.equal((await db.query('select count(*)::int as n from public.sedes_operacion_auditoria')).rows[0].n,1);
 const stale=await call();assert.equal(stale.rows[0].result,null);assert.equal((await db.query('select count(*)::int as n from public.sedes_operacion_auditoria')).rows[0].n,1);
});
test('clock RPC rejects action mismatch/point and cannot alter score',async(t)=>{
 const {db}=await makeDb(t);await seedGrant(db,UUID_A,'admin_club',7);
 await assert.rejects(()=>auditedStart(db,{actor_id:UUID_A,accion:'scoreboard:clock:pause'}),/SCOREBOARD_AUDIT_ACTION_MISMATCH/);
 await assert.rejects(()=>auditedStart(db,{actor_id:UUID_A,accion:'scoreboard:clock:start'},'2027-03-12T12:00:00Z',{score_b:15}),/SCOREBOARD_AUDIT_CLOCK_ONLY/);
 await assert.rejects(()=>db.query("select public.scoreboard_commit_mutation_audited($1,$2,'{}'::jsonb,'point',$3::jsonb)",[PARTIDO,'2027-03-12T12:00:00Z',JSON.stringify({actor_id:UUID_A,accion:'scoreboard:clock:start'})]),/SCOREBOARD_AUDIT_UPDATE_ONLY/);
 assert.equal((await db.query('select count(*)::int as n from public.sedes_operacion_auditoria')).rows[0].n,0);
});

test('point (p_kind=point + history) appends scoreboard:point audit and inserts history row', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 7);
  await db.query(`update public.scoreboard_partidos set estado='en_curso', cronometro_inicio='2027-03-12T12:00:00Z', cronometro_pausado=false, updated_at='2027-03-12T12:30:00Z' where id=$1`, [PARTIDO]);
  const expectedVersion=(await db.query('select updated_at::text as v from public.scoreboard_partidos where id=$1',[PARTIDO])).rows[0].v;
  const p_next = { id: PARTIDO, estado: 'en_curso', saque_actual: 'A', score_a: 1, score_b: 0, games_a: 0, games_b: 0, sets_a: 0, sets_b: 0, historial_sets: [], es_tiebreak: false, ultimo_punto: 'A', historial_puntos: [], cronometro_inicio: '2027-03-12T12:00:00Z', cronometro_pausado: false, cronometro_segundos: 0 };
  const p_history = { equipo: 'A', score_a_antes: 0, score_b_antes: 0, set_numero: 1, games_a_antes: 0, games_b_antes: 0, sets_a_antes: 0, sets_b_antes: 0, es_tiebreak_antes: false, estado_antes: 'en_curso', historial_sets_antes: [], saque_actual_antes: 'A' };
  const r = await db.query(`select public.scoreboard_commit_mutation_audited($1,$2,$3::jsonb,'point',$4::jsonb,$5::jsonb) as result`, [PARTIDO, expectedVersion, JSON.stringify(p_next), JSON.stringify({ actor_id: UUID_A, actor_name: 'Admin Club', accion: 'scoreboard:point' }), JSON.stringify(p_history)]);
  assert.ok(r.rows[0].result, 'point persisted');
  assert.equal((await db.query(`select score_a from public.scoreboard_partidos where id=$1`, [PARTIDO])).rows[0].score_a, 1);
  assert.equal((await db.query(`select count(*)::int as n from public.scoreboard_historial_puntos where partido_id=$1`, [PARTIDO])).rows[0].n, 1, 'history row inserted');
  const audit = await db.query(`select accion from public.sedes_operacion_auditoria`);
  assert.deepEqual(audit.rows.map(r => r.accion), ['scoreboard:point']);
});

test('undo (p_kind=undo + history_id) appends scoreboard:undo audit and deletes history row', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 7);
  await db.query(`update public.scoreboard_partidos set estado='en_curso', cronometro_inicio='2027-03-12T12:00:00Z', cronometro_pausado=false, score_a=1, updated_at='2027-03-12T12:30:00Z' where id=$1`, [PARTIDO]);
  const expectedVersion=(await db.query('select updated_at::text as v from public.scoreboard_partidos where id=$1',[PARTIDO])).rows[0].v;
  const hid = (await db.query(`insert into public.scoreboard_historial_puntos (partido_id, equipo, score_a_antes, score_b_antes) values ($1, 'A', 0, 0) returning id`, [PARTIDO])).rows[0].id;
  const p_next = { id: PARTIDO, estado: 'en_curso', score_a: 0, score_b: 0, saque_actual: 'A', games_a: 0, games_b: 0, sets_a: 0, sets_b: 0, historial_sets: [], es_tiebreak: false, ultimo_punto: null, historial_puntos: [], cronometro_inicio: '2027-03-12T12:00:00Z', cronometro_pausado: false, cronometro_segundos: 0 };
  const r = await db.query(`select public.scoreboard_commit_mutation_audited($1,$2,$3::jsonb,'undo',$4::jsonb,null,$5) as result`, [PARTIDO, expectedVersion, JSON.stringify(p_next), JSON.stringify({ actor_id: UUID_A, actor_name: 'Admin Club', accion: 'scoreboard:undo' }), hid]);
  assert.ok(r.rows[0].result, 'undo persisted');
  assert.equal((await db.query(`select count(*)::int as n from public.scoreboard_historial_puntos where partido_id=$1`, [PARTIDO])).rows[0].n, 0, 'history row deleted');
  const audit = await db.query(`select accion from public.sedes_operacion_auditoria`);
  assert.deepEqual(audit.rows.map(r => r.accion), ['scoreboard:undo']);
});

test('audit failure rolls back point history + score and unrelated rows unchanged', async (t) => {
  const { db } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 7);
  await db.query(`update public.scoreboard_partidos set estado='en_curso', cronometro_inicio='2027-03-12T12:00:00Z', cronometro_pausado=false, updated_at='2027-03-12T12:30:00Z' where id=$1`, [PARTIDO]);
  const expectedVersion=(await db.query('select updated_at::text as v from public.scoreboard_partidos where id=$1',[PARTIDO])).rows[0].v;
  await db.query(`insert into public.scoreboard_historial_puntos (partido_id, equipo, score_a_antes) values ($1, 'B', 0)`, [PARTIDO]);
  await db.query(`drop table public.sedes_operacion_auditoria`);
  const p_next = { id: PARTIDO, estado: 'en_curso', score_a: 1, score_b: 0, saque_actual: 'A', games_a: 0, games_b: 0, sets_a: 0, sets_b: 0, historial_sets: [], es_tiebreak: false, ultimo_punto: 'A', historial_puntos: [], cronometro_inicio: '2027-03-12T12:00:00Z', cronometro_pausado: false, cronometro_segundos: 0 };
  const p_history = { equipo: 'A', score_a_antes: 0, score_b_antes: 0, set_numero: 1, games_a_antes: 0, games_b_antes: 0, sets_a_antes: 0, sets_b_antes: 0, es_tiebreak_antes: false, estado_antes: 'en_curso', historial_sets_antes: [], saque_actual_antes: 'A' };
  await assert.rejects(() => db.query(`select public.scoreboard_commit_mutation_audited($1,$2,$3::jsonb,'point',$4::jsonb,$5::jsonb) as result`, [PARTIDO, expectedVersion, JSON.stringify(p_next), JSON.stringify({ actor_id: UUID_A, accion: 'scoreboard:point' }), JSON.stringify(p_history)]));
  assert.equal((await db.query(`select score_a from public.scoreboard_partidos where id=$1`, [PARTIDO])).rows[0].score_a, 0, 'score rolled back');
  assert.equal((await db.query(`select count(*)::int as n from public.scoreboard_historial_puntos where partido_id=$1`, [PARTIDO])).rows[0].n, 1, 'unrelated pre-existing history row unchanged');
});

// Regression: previously allowed embedded-history /deshacer must keep working.
test('legacy embedded undo stays atomic and reset/tiebreak no-op creates no audit',async(t)=>{
 const {db}=await makeDb(t);await seedGrant(db,UUID_A,'admin_club',7);
 await db.query("update public.scoreboard_partidos set score_a=1,historial_puntos='[{\"score_a\":0}]'::jsonb where id=$1",[PARTIDO]);
 const version=(await db.query('select updated_at::text as v from public.scoreboard_partidos where id=$1',[PARTIDO])).rows[0].v;
 const ctx={actor_id:UUID_A,accion:'scoreboard:undo'};
 const result=await db.query("select public.scoreboard_commit_mutation_audited($1,$2,$3::jsonb,'update',$4::jsonb) as result",[PARTIDO,version,JSON.stringify({score_a:0,historial_puntos:[]}),JSON.stringify(ctx)]);
 assert.equal(result.rows[0].result.score_a,0);assert.equal((await db.query('select count(*)::int as n from public.sedes_operacion_auditoria')).rows[0].n,1);
 const after=(await db.query('select updated_at::text as v,xmin::text as x from public.scoreboard_partidos where id=$1',[PARTIDO])).rows[0];
 for(const action of ['scoreboard:reset','scoreboard:tiebreak']){
  const noop=await db.query("select public.scoreboard_commit_mutation_audited($1,$2,'{}'::jsonb,'update',$3::jsonb) as result",[PARTIDO,after.v,JSON.stringify({...ctx,accion:action})]);assert.ok(noop.rows[0].result);
 }
 assert.equal((await db.query('select xmin::text as x from public.scoreboard_partidos where id=$1',[PARTIDO])).rows[0].x,after.x);
 assert.equal((await db.query('select count(*)::int as n from public.sedes_operacion_auditoria')).rows[0].n,1);
});
