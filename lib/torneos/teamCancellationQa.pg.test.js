import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir, userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
import {createTeamCancellationStore} from './teamCancellationQa.js';
import {confirmarInscripcionGratuitaAtomica} from './inscripcionGratuita.js';
import {decorateTournamentCardSummaries} from './tournamentCardSummary.js';
import {buildTournamentFixturePlan} from './tournamentPlanningService.js';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const req = n => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const P31 = 'eeeeeeee-eeee-4eee-8eee-000000000031';
const P20A = 'eeeeeeee-eeee-4eee-8eee-000000000020';
const P20C = 'eeeeeeee-eeee-4eee-8eee-000000000021';

let dir, port, running = false, admin, pool, store;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'qa697-team-cancel-'));
  port = 32000 + Math.floor(Math.random() * 10000);
  execFileSync('initdb', ['-D', join(dir, 'data'), '-A', 'trust', '--no-locale'], {stdio: 'ignore'});
  execFileSync('pg_ctl', ['-D', join(dir, 'data'), '-l', join(dir, 'log'), '-o', `-F -h '' -k ${dir} -p ${port}`, '-w', 'start'], {stdio: 'ignore'});
  running = true;
  const cfg = {host: dir, port, user: userInfo().username, database: 'postgres'};
  admin = new pg.Client(cfg);
  await admin.connect();
  await admin.query(`
    create extension "uuid-ossp";
    create extension pgcrypto;
    create role postgres superuser;
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, raw_app_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
  `);
  await admin.query(await readFile(new URL('../../sql/migrations/rpc_schema_real.sql', import.meta.url), 'utf8'));
  const priorRpc = (await readFile(new URL('../fixtures/qa697RpcParticipantsBeforeCancellation.sql', import.meta.url), 'utf8'));
  await admin.query(priorRpc);
  await admin.query(await readFile(new URL('../../sql/candidates/qa697_team_cancel.sql', import.meta.url), 'utf8'));
  await admin.query(`
    create table public.qa_torneo_relampago(torneo_id bigint primary key references public.torneos(id));
    create or replace function public.torneo_inscripcion_fecha_vigente(date,bigint,jsonb)
      returns boolean language sql stable as $$ select true $$;
    create or replace function public.participante_plantel_congelado(uuid)
      returns boolean language sql stable as $$ select false $$;
    insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values
      ('${A}','a@example.invalid',now(),'{}'::jsonb),
      ('${B}','b@example.invalid',now(),'{}'::jsonb),
      ('${C}','c@example.invalid',now(),'{}'::jsonb);
    insert into public.sedes(id,nombre,pais,ciudad,tipo_sede) values(7,'Sede QA','Argentina','Santa Fe','torneo');
    insert into public.torneos(id,nombre,sede_id,fecha_inicio,fecha_fin,estado,deporte,modalidad_plantel,formato_equipo,inscripcion_monto,costo_inscripcion,cupos_maximos,es_prueba) values
      (10,'Torneo Cancelacion',7,'2027-01-01','2027-12-31','inscripcion','padbol','dobles','dobles',0,0,3,false),
      (11,'Torneo Cupo',7,'2027-01-01','2027-12-31','inscripcion','padbol','dobles','dobles',0,0,1,false),
      (12,'Torneo Resultado',7,'2027-01-01','2027-12-31','inscripcion','padbol','dobles','dobles',0,0,3,false),
      (13,'Torneo Pago',7,'2027-01-01','2027-12-31','inscripcion','padbol','dobles','dobles',100,100,3,false),
      (14,'Torneo Fixture',7,'2027-01-01','2027-12-31','inscripcion','padbol','dobles','dobles',0,0,3,false);
    insert into public.equipos(id,torneo_id,sede_id,nombre,creador_id,jugadores,cupo_maximo,inscripcion_estado,modalidad_plantel) values
      (20,10,7,'Equipo A','${A}','[{"id":"${A}","user_id":"${A}","nombre":"Jugador A","participante_id":"${P20A}"},{"id":"${C}","user_id":"${C}","nombre":"Jugador C","participante_id":"${P20C}"}]'::jsonb,2,'confirmado','dobles'),
      (21,10,7,'Equipo B','${B}','[]'::jsonb,2,'confirmado','dobles'),
      (22,10,7,'Equipo C','${C}','[]'::jsonb,2,'confirmado','dobles'),
      (30,11,7,'Equipo Cupo','${A}','[]'::jsonb,2,'confirmado','dobles'),
      (31,11,7,'Equipo Nuevo','${B}','[]'::jsonb,2,'pendiente','dobles'),
      (40,12,7,'Equipo Resultado','${A}','[]'::jsonb,2,'confirmado','dobles'),
      (41,12,7,'Equipo Rival','${B}','[]'::jsonb,2,'confirmado','dobles'),
      (50,13,7,'Equipo Pago','${A}','[]'::jsonb,2,'confirmado','dobles'),
      (60,14,7,'Equipo Fixture A','${A}','[]'::jsonb,2,'confirmado','dobles'),
      (61,14,7,'Equipo Fixture B','${B}','[]'::jsonb,2,'confirmado','dobles'),
      (62,14,7,'Equipo Fixture C','${C}','[]'::jsonb,2,'confirmado','dobles');
    insert into public.torneo_participantes(id,torneo_id,sede_id,nombre,tipo_identidad,origen,creado_por,linked_user_id,estado_vinculacion) values
      ('${P31}',11,7,'Jugador B','cuenta','cuenta','${B}','${B}','vinculado'),
      ('${P20A}',10,7,'Jugador A','generico','capitan','${A}','${A}','vinculado'),
      ('${P20C}',10,7,'Jugador C','generico','capitan','${C}','${C}','vinculado');
    insert into public.torneo_participante_equipos(torneo_id,participante_id,equipo_id,cuenta_user_id) values
      (11,'${P31}',31,'${B}'),
      (10,'${P20A}',20,'${A}'),
      (10,'${P20C}',20,'${C}');
    insert into public.partidos(id,torneo_id,sede_id,equipo_a_id,equipo_b_id,estado,resultado,ganador_equipo_id) values
      (50,10,7,20,21,'pendiente',null,null),
      (60,12,7,40,41,'finalizado','{"goles_a":2,"goles_b":0}'::jsonb,40),
      (70,14,7,60,61,'pendiente',null,null);
    insert into public.user_roles(id,user_id,role) values(1,'${A}','super_admin');
  `);
  pool = new pg.Pool(cfg);
  store = createTeamCancellationStore(pool);
});

after(async () => {
  if (pool) await pool.end().catch(() => {});
  if (admin) await admin.end().catch(() => {});
  if (running) execFileSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'immediate', '-w', 'stop'], {stdio: 'ignore'});
  if (dir) await rm(dir, {recursive: true, force: true});
});

test('real PG: creator cancels pre-start with no results; other actor blocked, history remains and idempotency replays', async () => {
  const before = await store.read({actorId: A, actorEmail: 'a@example.invalid', torneoId: 10});
  assert.equal(before.equipo.rol, 'creador');
  assert.equal(before.equipo.puede_cancelar, true);
  assert.equal(before.team_cancel_supported, true);
  const body = {request_id: req(1), expected_equipo_id: 20, expected_version: before.equipo.version, motivo: 'QA cancelación propia'};

  await assert.rejects(() => store.cancel({actorId: B, actorEmail: 'b@example.invalid', torneoId: 10, body}), e => e.status === 403 && e.code === 'TEAM_CANCEL_CREATOR_ONLY');

  const receipt = await store.cancel({actorId: A, actorEmail: 'a@example.invalid', torneoId: 10, body});
  assert.equal(receipt.cancelado, true);
  assert.equal(receipt.equipo_preservado, true);
  assert.equal(receipt.capitan_preservado, true);
  assert.equal(receipt.historial_partidos_preservado, true);
  assert.equal(receipt.participantes_preservados, true);
  assert.equal(receipt.miembros_liberados, 2);
  assert.equal((await admin.query('select count(*)::int n from public.equipos where id=20')).rows[0].n, 1);
  const keptTeam = (await admin.query('select creador_id, inscripcion_estado, cancelado_por from public.equipos where id=20')).rows[0];
  assert.equal(keptTeam.creador_id, A);
  assert.equal(keptTeam.inscripcion_estado, 'confirmado');
  assert.equal(keptTeam.cancelado_por, A);
  assert.equal((await admin.query('select count(*)::int n from public.partidos where id=50')).rows[0].n, 1);
  const detached = (await admin.query("select p.id,p.linked_user_id,pe.cuenta_user_id from public.torneo_participantes p join public.torneo_participante_equipos pe on pe.torneo_id=p.torneo_id and pe.participante_id=p.id where p.torneo_id=10 and pe.equipo_id=20 order by p.id")).rows;
  assert.equal(detached.length, 2);
  assert.equal(detached.every(row => row.linked_user_id === null && row.cuenta_user_id === null), true);
  assert.equal((await admin.query('select jsonb_array_length(jugadores)::int n from public.equipos where id=20')).rows[0].n, 2);
  assert.equal((await admin.query('select count(*)::int n from public.torneo_participante_operaciones where torneo_id=10 and request_id=$1', [body.request_id])).rows[0].n, 1);

  const replay = await store.cancel({actorId: A, actorEmail: 'a@example.invalid', torneoId: 10, body});
  assert.equal(replay.idempotent, true);
  await assert.rejects(() => store.cancel({actorId: A, actorEmail: 'a@example.invalid', torneoId: 10, body: {...body, motivo: 'motivo distinto'}}), e => e.status === 409 && e.code === 'TEAM_CANCEL_OPERATION_CONFLICT');
  assert.equal((await admin.query('select count(*)::int n from public.torneo_participante_operaciones where torneo_id=10 and request_id=$1', [body.request_id])).rows[0].n, 1);

  const history = await store.read({actorId: A, actorEmail: 'a@example.invalid', torneoId: 10});
  assert.equal(history.equipo.cancelado, true);
  assert.equal(history.equipo.cancelacion_motivo, 'QA cancelación propia');
  assert.equal(history.equipo.cancelado_por_mi, true);
  assert.equal(history.equipo.puede_cancelar, false);
  const rpc = (await admin.query("select public.gestionar_participantes_torneo(10,$1::uuid,'listar','{}'::jsonb) as r", [A])).rows[0].r;
  assert.deepEqual((rpc.teams || []).map(t => Number(t.id)).sort((a,b) => a-b), [21, 22]);

  assert.equal((await admin.query("select count(*)::int n from pg_policies where schemaname='public' and tablename='equipos' and policyname like 'qa697_equipos_cancelacion_%'")).rows[0].n, 3);

  // The trigger rejects any direct client write to the cancellation fields.
  await assert.rejects(
    () => admin.query('update public.equipos set cancelado_at=now(), cancelado_por=$1, cancelacion_motivo=$2 where id=22', [A, 'direct client']),
    /TEAM_CANCEL_WRITER_REQUIRED/,
  );
  await admin.query('begin');
  try {
    await admin.query("set local app.qa697_team_cancel_writer='on'");
    await assert.rejects(
      () => admin.query('update public.equipos set cancelado_at=null, cancelado_por=null, cancelacion_motivo=null where id=20'),
      /TEAM_CANCELLATION_IMMUTABLE/,
    );
  } finally {
    await admin.query('rollback');
  }
});

test('real PG: payment review and result activity block cancellation without deleting rows', async () => {
  const paid = await store.read({actorId: A, actorEmail: 'a@example.invalid', torneoId: 13});
  assert.equal(paid.equipo.payment_review_required, true);
  await assert.rejects(() => store.cancel({actorId: A, actorEmail: 'a@example.invalid', torneoId: 13, body: {request_id: req(2), expected_equipo_id: 50, expected_version: paid.equipo.version, motivo: 'No pagar'}}), e => e.status === 409 && e.code === 'TEAM_CANCEL_PAYMENT_REVIEW_REQUIRED');
  assert.equal((await admin.query('select count(*)::int n from public.equipos where id=50')).rows[0].n, 1);

  const result = await store.read({actorId: A, actorEmail: 'a@example.invalid', torneoId: 12});
  assert.equal(result.equipo.puede_cancelar, false);
  await assert.rejects(() => store.cancel({actorId: A, actorEmail: 'a@example.invalid', torneoId: 12, body: {request_id: req(3), expected_equipo_id: 40, expected_version: result.equipo.version, motivo: 'No hay resultado'}}), e => e.status === 409 && e.code === 'TEAM_CANCEL_RESULTS_PRESENT');
  assert.equal((await admin.query('select count(*)::int n from public.partidos where id=60')).rows[0].n, 1);
});

test('real PG: cancelled team releases capacity and can be replaced by a pending team', async () => {
  const activeBefore = await decorateTournamentCardSummaries([{id: 11, sede_id: 7}], {pool});
  assert.equal(activeBefore[0].card_summary.teams_count, 2);
  await assert.rejects(
    () => confirmarInscripcionGratuitaAtomica({pool, torneoId: 11, equipoId: 31, actor: {id: B}}),
    e => e.code === 'TOURNAMENT_FULL',
  );
  const state11 = await store.read({actorId: A, actorEmail: 'a@example.invalid', torneoId: 11});
  await store.cancel({actorId: A, actorEmail: 'a@example.invalid', torneoId: 11, body: {request_id: req(4), expected_equipo_id: 30, expected_version: state11.equipo.version, motivo: 'Liberar cupo'}});
  const activeAfter = await decorateTournamentCardSummaries([{id: 11, sede_id: 7}], {pool});
  assert.equal(activeAfter[0].card_summary.teams_count, 1);
  const confirmed = await confirmarInscripcionGratuitaAtomica({pool, torneoId: 11, equipoId: 31, actor: {id: B}});
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.inscripcion_estado, 'confirmado');
});

test('real PG: future fixture excludes a cancelled team while existing match rows remain', async () => {
  const state = await store.read({actorId: A, actorEmail: 'a@example.invalid', torneoId: 14});
  await assert.rejects(() => store.cancel({actorId: A, actorEmail: 'a@example.invalid', torneoId: 14, body: {request_id: req(6), expected_equipo_id: 60, expected_version: '0', motivo: 'version vieja'}}), e => e.status === 409 && e.code === 'TEAM_CANCEL_VERSION_CONFLICT');
  await store.cancel({actorId: A, actorEmail: 'a@example.invalid', torneoId: 14, body: {request_id: req(5), expected_equipo_id: 60, expected_version: state.equipo.version, motivo: 'Excluir del fixture'}});
  const rows = (await admin.query('select id,torneo_id,nombre,creador_id,jugadores,inscripcion_estado,cancelado_at from public.equipos where torneo_id=14 order by id')).rows;
  const plan = buildTournamentFixturePlan(
    {id: 14, sede_id: 7, estado: 'inscripcion', tipo_torneo: 'round_robin', plan_nations: null},
    rows,
  );
  assert.deepEqual(plan.map(p => [p.equipo_a_id, p.equipo_b_id]), [[61, 62]]);
  assert.equal(rows.find(r => Number(r.id) === 60).cancelado_at != null, true);
  assert.equal((await admin.query('select count(*)::int n from public.partidos where id=70')).rows[0].n, 1);
});
