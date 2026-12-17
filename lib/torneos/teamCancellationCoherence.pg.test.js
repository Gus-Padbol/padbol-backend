import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir, userInfo} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
import {createTeamCancellationStore} from './teamCancellationQa.js';
import {createPlayerOwnEnrollmentStore} from './playerOwnEnrollment.js';
import {decorateTournamentCardSummaries} from './tournamentCardSummary.js';
import {buildTournamentFixturePlan} from './tournamentPlanningService.js';
import {startPlannedTournament} from '../../routes/tournamentPlanning.js';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PA = 'eeeeeeee-eeee-4eee-8eee-0000000000a0';
const PB = 'eeeeeeee-eeee-4eee-8eee-0000000000b0';
const PC = 'eeeeeeee-eeee-4eee-8eee-0000000000c0';
const req = n => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;

let dir, port, running = false, admin, pool, cancelStore, ownStore;

async function sqlRows(sql, params = []) {
  return (await admin.query(sql, params)).rows;
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'qa697-team-cancel-coherence-'));
  port = 33000 + Math.floor(Math.random() * 10000);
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
  // Apply the currently deployed remote RPC body (without the previous
  // candidate's listar filter), then the correction migration patch.
  const candidateBaseline = await readFile(new URL('../fixtures/qa697RpcParticipantsBeforeCancellation.sql', import.meta.url), 'utf8');
  const priorRpc = candidateBaseline;
  await admin.query(priorRpc.endsWith(';') ? priorRpc : `${priorRpc};`);
  await admin.query(await readFile(new URL('../../sql/candidates/qa697_team_cancel.sql', import.meta.url), 'utf8'));
  await admin.query(`
    create sequence if not exists public.equipos_id_seq start 1000;
    alter table public.equipos alter column id set default nextval('public.equipos_id_seq');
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
    insert into public.jugadores_perfil(id,email,nombre,user_id) values
      (1,'a@example.invalid','Ana', '${A}'),
      (2,'b@example.invalid','Beto','${B}'),
      (3,'c@example.invalid','Caro','${C}');
    insert into public.user_roles(id,user_id,role) values(1,'${A}','super_admin');
    insert into public.torneos(id,nombre,sede_id,fecha_inicio,fecha_fin,estado,deporte,modalidad_plantel,formato_equipo,inscripcion_monto,costo_inscripcion,cupos_maximos,es_prueba) values
      (10,'Torneo Coherencia',7,'2027-01-01','2027-12-31','inscripcion','padbol','dobles','dobles',0,0,3,false),
      (11,'Torneo Fixture Pendiente',7,'2027-01-01','2027-12-31','inscripcion','padbol','dobles','dobles',0,0,3,false);
    insert into public.equipos(id,torneo_id,sede_id,nombre,creador_id,jugadores,cupo_maximo,inscripcion_estado,modalidad_plantel) values
      (100,10,7,'Equipo Cancelado','${A}','[{"id":"${A}","user_id":"${A}","nombre":"Ana","participante_id":"${PA}"},{"id":"${B}","user_id":"${B}","nombre":"Beto","participante_id":"${PB}"}]'::jsonb,2,'confirmado','dobles'),
      (101,10,7,'Equipo Activo','${C}','[]'::jsonb,2,'confirmado','dobles'),
      (200,11,7,'Equipo Fixture Cancelado','${A}','[]'::jsonb,2,'confirmado','dobles'),
      (201,11,7,'Equipo Fixture Activo','${C}','[]'::jsonb,2,'confirmado','dobles');
    insert into public.torneo_participantes(id,torneo_id,sede_id,nombre,tipo_identidad,origen,creado_por,linked_user_id,estado_vinculacion) values
      ('${PA}',10,7,'Ana','generico','capitan','${A}','${A}','vinculado'),
      ('${PB}',10,7,'Beto','generico','capitan','${B}','${B}','vinculado'),
      ('${PC}',10,7,'Reclamo Nuevo','generico','club','${B}',null,'sin_cuenta');
    insert into public.torneo_participante_equipos(torneo_id,participante_id,equipo_id,cuenta_user_id) values
      (10,'${PA}',100,'${A}'),
      (10,'${PB}',100,'${B}');
    insert into public.partidos(id,torneo_id,sede_id,equipo_a_id,equipo_b_id,estado,resultado,ganador_equipo_id) values
      (300,11,7,200,201,'pendiente',null,null);
  `);
  pool = new pg.Pool(cfg);
  cancelStore = createTeamCancellationStore(pool);
  ownStore = createPlayerOwnEnrollmentStore(pool);
});

after(async () => {
  if (pool) await pool.end().catch(() => {});
  if (admin) await admin.end().catch(() => {});
  if (running) execFileSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'immediate', '-w', 'stop'], {stdio: 'ignore'});
  if (dir) await rm(dir, {recursive: true, force: true});
});

async function rpc(actor, action, payload) {
  const rows = (await admin.query('select public.gestionar_participantes_torneo($1::bigint,$2::uuid,$3,$4::jsonb) as r', [10, actor, action, JSON.stringify(payload)])).rows;
  return rows[0].r;
}

test('real PG: cancel releases membership, re-entry and claim ignore history, and own/current reads stay coherent', async () => {
  const before = await cancelStore.read({actorId: A, actorEmail: 'a@example.invalid', torneoId: 10});
  assert.equal(before.equipo.puede_cancelar, true);
  const cancel = await cancelStore.cancel({actorId: A, actorEmail: 'a@example.invalid', torneoId: 10, body: {request_id: req(1), expected_equipo_id: 100, expected_version: before.equipo.version, motivo: 'Cancelación QA'}});
  assert.equal(cancel.cancelado, true);
  assert.equal(cancel.miembros_liberados, 2);
  assert.deepEqual(await sqlRows('select linked_user_id from public.torneo_participantes where id=any($1::uuid[]) order by id', [[PA, PB]]), [{linked_user_id: null}, {linked_user_id: null}]);
  assert.deepEqual(await sqlRows('select cuenta_user_id from public.torneo_participante_equipos where equipo_id=100 order by participante_id'), [{cuenta_user_id: null}, {cuenta_user_id: null}]);
  assert.equal((await sqlRows('select jsonb_array_length(jugadores)::int as n from public.equipos where id=100'))[0].n, 2);
  assert.equal((await cancelStore.read({actorId: A, actorEmail: 'a@example.invalid', torneoId: 10})).equipo.cancelado, true);
  assert.equal((await ownStore.read({actorId: A, actorEmail: 'a@example.invalid', torneoId: 10})).inscripcion, null);

  const catalogB = await rpc(B, 'listar', {});
  const claimRow = (catalogB.participants || []).find(p => p.id === PC);
  const oldB = (catalogB.participants || []).find(p => p.id === PB);
  assert.equal(claimRow.can_claim, true);
  assert.equal(claimRow.inscrito, false);
  assert.equal(oldB.inscrito, false);
  assert.equal(oldB.can_claim, false);

  const claimRequest = req(2);
  const requested = await rpc(B, 'solicitar_vinculacion', {request_id: claimRequest, participante_id: PC});
  assert.equal(requested.ok, true);
  assert.equal(requested.solicitud.estado, 'pendiente');
  const resolved = await rpc(A, 'resolver_vinculacion', {request_id: req(3), solicitud_id: requested.solicitud.id, decision: 'aprobar'});
  assert.equal(resolved.ok, true);
  assert.equal(resolved.solicitud.estado, 'aprobado');

  const reentry = await rpc(A, 'inscribir', {request_id: req(4), nombre: 'Equipo Reingreso', incluir_capitan: true, participantes: [{tipo_identidad: 'generico', nombre: 'Pareja Nueva'}]});
  assert.equal(reentry.ok, true);
  assert.equal(reentry.equipo.nombre, 'Equipo Reingreso');
  const newTeamId = Number(reentry.equipo.id);
  assert.equal(newTeamId > 0, true);

  const own = await ownStore.read({actorId: A, actorEmail: 'a@example.invalid', torneoId: 10});
  assert.equal(own.inscripcion.enrolado, true);
  assert.equal(own.inscripcion.equipo_id, newTeamId);
  const cancellationView = await cancelStore.read({actorId: A, actorEmail: 'a@example.invalid', torneoId: 10});
  assert.equal(cancellationView.equipo.cancelado, false);
  assert.equal(cancellationView.equipo.equipo_id, newTeamId);

  const card = await decorateTournamentCardSummaries([{id: 10, sede_id: 7}], {pool});
  assert.equal(card[0].card_summary.teams_count, 2);
  const teams = (await sqlRows('select id,torneo_id,nombre,creador_id,jugadores,inscripcion_estado,cancelado_at from public.equipos where torneo_id=10 order by id'));
  const plan = buildTournamentFixturePlan({id: 10, sede_id: 7, estado: 'inscripcion', tipo_torneo: 'round_robin', plan_nations: null}, teams);
  assert.equal(plan.length, 1);
  assert.deepEqual(plan.map(p => [p.equipo_a_id, p.equipo_b_id]), [[101, newTeamId]]);
  assert.equal(teams.find(t => Number(t.id) === 100).cancelado_at != null, true);
  assert.equal((await sqlRows('select count(*)::int as n from public.equipos where id=100'))[0].n, 1);
  assert.equal((await sqlRows('select count(*)::int as n from public.torneo_participante_equipos where equipo_id=100'))[0].n, 2);
});

test('real PG: a pending fixture with a cancelled team blocks start and preserves match rows', async () => {
  const state = await cancelStore.read({actorId: A, actorEmail: 'a@example.invalid', torneoId: 11});
  await cancelStore.cancel({actorId: A, actorEmail: 'a@example.invalid', torneoId: 11, body: {request_id: req(5), expected_equipo_id: 200, expected_version: state.equipo.version, motivo: 'Fixture viejo'}});
  let rpcCalls = 0;
  const db = {
    from(table) {
      const q = {
        select() { return q; },
        eq() { return q; },
        then(resolve, reject) {
          const run = table === 'equipos'
            ? admin.query('select id,cancelado_at from public.equipos where torneo_id=$1', [11]).then(r => ({data: r.rows, error: null}))
            : table === 'partidos'
              ? admin.query('select id,equipo_a_id,equipo_b_id from public.partidos where torneo_id=$1', [11]).then(r => ({data: r.rows, error: null}))
              : Promise.resolve({data: [], error: null});
          return run.then(resolve, reject);
        },
      };
      return q;
    },
    rpc: async () => { rpcCalls += 1; return {data: {ok: true, estado: 'en_curso', torneo_id: 11}, error: null}; },
  };
  await assert.rejects(
    startPlannedTournament(db, {torneo: {id: 11, estado: 'inscripcion', modalidad_plantel: 'dobles', formato_equipo: 'dobles', sede_id: 7, plan_nations: null}, equipos: [{id: 201, jugadores: [], inscripcion_estado: 'confirmado'}], actorId: A}),
    e => e.status === 409 && e.code === 'TOURNAMENT_FIXTURE_HAS_CANCELLED_TEAM',
  );
  assert.equal(rpcCalls, 0);
  assert.equal((await sqlRows('select count(*)::int as n from public.partidos where id=300'))[0].n, 1);
});
