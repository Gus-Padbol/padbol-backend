// Isolated helper/transaction transport tests use an explicit minimal SQL command stub.
// Actual tracked SQL/HTTP behavior is covered by scoreboard.trackedRecovery.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { runGamesMutation } from './nationsGamesMutationTransaction.js';
import { nationsGamesAuditAction, validateNationsGamesAuditContext, lockNationsGamesAuditScope, appendNationsGamesAudit } from './nationsGamesOperationAudit.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const BOARD = '00000000-0000-4000-8000-000000000001';
const env = { SEDE_OPERATION_AUDIT_ENABLED: 'true' };

async function makeDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create schema if not exists nations_marker_private;
    create table public.user_roles (user_id uuid, role text, sede_id bigint);
    create table public.sedes (id bigint primary key);
    insert into public.sedes (id) values (9);
    create table public.scoreboard_partidos (
      id uuid primary key, sede_id bigint, estado text default 'pendiente', saque_actual text default 'A',
      score_a int default 0, score_b int default 0, games_a int default 0, games_b int default 0,
      sets_a int default 0, sets_b int default 0, historial_sets jsonb default '[]', es_tiebreak boolean default false,
      ultimo_punto text, historial_puntos jsonb default '[]',
      cronometro_inicio timestamptz, cronometro_pausado boolean default false, cronometro_segundos int default 0,
      created_at timestamptz default now(), updated_at timestamptz default now()
    );
    insert into public.scoreboard_partidos (id, sede_id, estado, updated_at) values ('${BOARD}', 9, 'en_curso', '2027-03-12T12:00:00Z');
    create table public.sedes_operacion_auditoria (
      id bigint generated always as identity primary key,
      sede_id bigint, actor_user_id uuid, actor_name text, actor_role text, accion text, resumen text, revision integer, created_at timestamptz default clock_timestamp()
    );
    create table nations_marker_private.nations_marker_match (match_id uuid primary key, games_epoch int default 0, tracking_status text default 'active');
    insert into nations_marker_private.nations_marker_match (match_id, games_epoch, tracking_status) values ('${BOARD}', 0, 'active');
    create table nations_marker_private.games_command_receipts (scoreboard_id uuid, request_id uuid, command jsonb, result jsonb, primary key (scoreboard_id, request_id));
    create or replace function nations_marker_private.commit_games_command_candidate(
      p_id uuid, p_request uuid, p_command jsonb, p_expected text, p_next jsonb, p_history jsonb, p_history_id uuid
    ) returns jsonb language plpgsql as $$
    declare v_row public.scoreboard_partidos%ROWTYPE; v_agg nations_marker_private.nations_marker_match%ROWTYPE; v_result jsonb;
    begin
      select * into v_row from public.scoreboard_partidos where id=p_id for update;
      if not found then return null; end if;
      select * into v_agg from nations_marker_private.nations_marker_match where match_id=p_id for update;
      if not found or v_agg.tracking_status <> 'active' or v_agg.games_epoch <> (p_command->>'epoch')::int then return null; end if;
      if exists (select 1 from nations_marker_private.games_command_receipts where scoreboard_id=p_id and request_id=p_request) then return null; end if;
      update public.scoreboard_partidos set score_a=(p_next->>'score_a')::int, score_b=(p_next->>'score_b')::int, updated_at=clock_timestamp() where id=p_id returning * into v_row;
      update nations_marker_private.nations_marker_match set games_epoch=games_epoch + case when p_command->>'kind'='reset' then 1 else 0 end where match_id=p_id;
      insert into nations_marker_private.games_command_receipts (scoreboard_id, request_id, command, result) values (p_id, p_request, p_command, '{}'::jsonb);
      v_result := to_jsonb(v_row);
      return jsonb_build_object('gamesEpoch', (v_agg.games_epoch + case when p_command->>'kind'='reset' then 1 else 0 end), 'trackingStatus', 'active', 'row', v_result, 'id', p_id);
    end $$;
  `);
  const pool = { connect: async () => ({ query: (sql, params) => db.query(sql, params), release: (discard) => {} }) };
  return { db, pool };
}

async function seedGrant(db, user, role, sedeId) {
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, $2, $3)`, [user, role, sedeId]);
}

const requestId = '00000000-0000-4000-8000-0000000000a1';
const auditContext = { actor_id: UUID_A, actor_name: 'Admin Club', accion: 'scoreboard:point' };

test('action map + context validation', () => {
  assert.equal(nationsGamesAuditAction('point'), 'scoreboard:point');
  assert.equal(nationsGamesAuditAction('undo'), 'scoreboard:undo');
  assert.equal(nationsGamesAuditAction('reset'), 'scoreboard:reset');
  assert.equal(nationsGamesAuditAction('tiebreak'), 'scoreboard:tiebreak');
  assert.equal(validateNationsGamesAuditContext(auditContext, 'point', UUID_A), true);
  assert.throws(() => validateNationsGamesAuditContext({ ...auditContext, accion: 'scoreboard:undo' }, 'point', UUID_A), /ACTION_MISMATCH/);
  assert.throws(() => validateNationsGamesAuditContext(auditContext, 'point', UUID_B), /ACTOR_MISMATCH/);
});

test('tracked point commit appends one static audit; replay dedupes with no new audit', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 9);
  const args = {
    pool, scoreboardId: BOARD, actorId: UUID_A, requestId, epoch: 0, kind: 'point', team: 'A',
    authorizeLocked: async () => ({ issuerId: null }),
    prepare: async (row) => ({ next: { ...row, score_a: 1, score_b: 0 }, history: { equipo: 'A' } }),
    auditContext,
  };
  const out = await runGamesMutation(args);
  assert.equal(out.deduplicated, false);
  const audit = await db.query(`select accion, actor_name, resumen from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].accion, 'scoreboard:point');
  assert.equal(audit.rows[0].actor_name, 'Admin Club');
  assert.ok(!/Admin Club|score_a|scoreboard:point|[0-9a-f]{64}/.test(audit.rows[0].resumen), 'static summary');
  // replay -> deduplicated, no new audit
  const replay = await runGamesMutation(args);
  assert.equal(replay.deduplicated, true);
  assert.equal((await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`)).rows[0].n, 1, 'no duplicate audit on replay');
});

test('audit INSERT failure rolls back board/aggregate/receipt; unrelated rows unchanged', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 9);
  await db.query(`insert into public.scoreboard_partidos (id, sede_id, estado) values ('00000000-0000-4000-8000-0000000000ff', 9, 'pendiente')`);
  await db.query(`drop table public.sedes_operacion_auditoria`);
  const args = {
    pool, scoreboardId: BOARD, actorId: UUID_A, requestId, epoch: 0, kind: 'point', team: 'A',
    authorizeLocked: async () => ({}),
    prepare: async (row) => ({ next: { ...row, score_a: 1 }, history: { equipo: 'A' } }),
    auditContext,
  };
  await assert.rejects(() => runGamesMutation(args));
  assert.equal((await db.query(`select score_a from public.scoreboard_partidos where id=$1`, [BOARD])).rows[0].score_a, 0, 'board rolled back');
  assert.equal((await db.query(`select games_epoch from nations_marker_private.nations_marker_match where match_id=$1`, [BOARD])).rows[0].games_epoch, 0, 'aggregate rolled back');
  assert.equal((await db.query(`select count(*)::int as n from nations_marker_private.games_command_receipts`)).rows[0].n, 0, 'receipt rolled back');
  assert.equal((await db.query(`select count(*)::int as n from public.scoreboard_partidos`)).rows[0].n, 2, 'unrelated row unchanged');
});

test('revoked/foreign/ambiguous role denied before mutation (no board change)', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_B, 'admin_club', 8);
  const args = {
    pool, scoreboardId: BOARD, actorId: UUID_B, requestId, epoch: 0, kind: 'point', team: 'A',
    authorizeLocked: async () => ({}),
    prepare: async (row) => ({ next: { ...row, score_a: 1 }, history: { equipo: 'A' } }),
    auditContext: { actor_id: UUID_B, actor_name: 'Foreign', accion: 'scoreboard:point' },
  };
  await assert.rejects(() => runGamesMutation(args), /NATIONS_AUDIT_ROLE_FORBIDDEN/);
  assert.equal((await db.query(`select score_a from public.scoreboard_partidos where id=$1`, [BOARD])).rows[0].score_a, 0, 'no mutation');
  // ambiguous
  await db.query(`delete from public.user_roles`);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 9), ($1, 'admin_club', 8)`, [UUID_A]);
  await assert.rejects(() => runGamesMutation({ ...args, actorId: UUID_A, auditContext: { actor_id: UUID_A, accion: 'scoreboard:point' } }), /NATIONS_AUDIT_ROLE_AMBIGUOUS/);
});

test('flag-false (no auditContext) original behavior unchanged, no audit', async (t) => {
  const { db, pool } = await makeDb(t);
  await seedGrant(db, UUID_A, 'admin_club', 9);
  const args = {
    pool, scoreboardId: BOARD, actorId: UUID_A, requestId, epoch: 0, kind: 'point', team: 'A',
    authorizeLocked: async () => ({}),
    prepare: async (row) => ({ next: { ...row, score_a: 1 }, history: { equipo: 'A' } }),
  };
  const out = await runGamesMutation(args);
  assert.equal(out.deduplicated, false);
  assert.equal((await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`)).rows[0].n, 0, 'no audit when flag-false');
});
