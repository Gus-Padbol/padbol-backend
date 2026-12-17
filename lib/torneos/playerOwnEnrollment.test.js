import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {
  createPlayerOwnEnrollmentStore,
  normalizePlayerOwnEnrollmentWithdrawal,
} from './playerOwnEnrollment.js';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const req = n => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;

async function fixture({torneo = {}, team = {}, teamId = 20, creator = B, members = [A], extraParticipants = []} = {}) {
  const db = new PGlite();
  await db.exec(`
    create table public.torneos(id bigint primary key, estado text, inscripcion_monto numeric, costo_inscripcion numeric, cupos_maximos integer, modalidad_plantel text, formato_equipo text);
    create table public.equipos(id bigint primary key, torneo_id bigint, nombre text, creador_id uuid, jugadores jsonb, inscripcion_estado text, solicitudes jsonb default '[]'::jsonb, cancelado_at timestamptz);
    create table public.torneo_participantes(id uuid primary key, torneo_id bigint, linked_user_id uuid, tipo_identidad text, nombre text, estado_vinculacion text, unique(torneo_id, linked_user_id));
    create table public.torneo_participante_equipos(torneo_id bigint, participante_id uuid, equipo_id bigint, cuenta_user_id uuid, primary key(torneo_id, participante_id));
    create table public.torneo_participante_operaciones(torneo_id bigint, request_id uuid, actor_id uuid, accion text, payload jsonb, receipt jsonb, primary key(torneo_id, request_id));
    create table public.partidos(id bigint primary key, torneo_id bigint, estado text, resultado jsonb, ganador_equipo_id bigint);
    create table public.torneo_partido_participacion(partido_id bigint, torneo_id bigint);
    create table public.torneo_partido_alineaciones(partido_id bigint, torneo_id bigint);
  `);
  await db.query(
    `insert into public.torneos(id,estado,inscripcion_monto,costo_inscripcion,cupos_maximos,modalidad_plantel,formato_equipo)
     values(10,$1,$2,$3,8,'dobles','dobles')`,
    [torneo.estado || 'inscripcion', torneo.inscripcion_monto ?? 0, torneo.costo_inscripcion ?? 0],
  );
  const roster = members.map((id, index) => ({id, user_id: id, nombre: `Jugador ${index + 1}`, email: `${id.slice(0, 8)}@example.invalid`}));
  await db.query(
    `insert into public.equipos(id,torneo_id,nombre,creador_id,jugadores,inscripcion_estado,solicitudes,cancelado_at)
     values($1,10,$2,$3,$4::jsonb,$5,'[{"email":"private@example.invalid"}]'::jsonb,$6)`,
    [teamId, team.nombre || 'Equipo QA', creator, JSON.stringify(roster), team.estado || 'confirmado', team.cancelado_at || null],
  );
  let participantIndex = 0;
  for (const member of members) {
    const participantId = `eeeeeeee-eeee-4eee-8eee-${String(++participantIndex).padStart(12, '0')}`;
    await db.query(
      `insert into public.torneo_participantes(id,torneo_id,linked_user_id,tipo_identidad,nombre,estado_vinculacion)
       values($1,10,$2,'cuenta',$3,'vinculado')`,
      [participantId, member, `Jugador ${participantIndex}`],
    );
    await db.query(
      `insert into public.torneo_participante_equipos(torneo_id,participante_id,equipo_id,cuenta_user_id)
       values(10,$1,$2,$3)`,
      [participantId, teamId, member],
    );
  }
  for (const row of extraParticipants) {
    await db.query(
      `insert into public.torneo_participantes(id,torneo_id,linked_user_id,tipo_identidad,nombre,estado_vinculacion)
       values($1,10,$2,$3,$4,$5)`,
      [row.id, row.linked_user_id || null, row.tipo_identidad || 'generico', row.nombre || '', row.estado_vinculacion || 'sin_cuenta'],
    );
  }
  const queries = [];
  const client = {query: (sql, params) => { queries.push(String(sql)); return db.query(sql, params); }, release: () => {}};
  return {db, queries, store: createPlayerOwnEnrollmentStore({connect: async () => client})};
}

test('own-enrollment normalizer accepts only UUID request + CAS fields', () => {
  assert.deepEqual(normalizePlayerOwnEnrollmentWithdrawal({request_id: req(1), expected_equipo_id: 20, expected_version: '1:2:3'}), {request_id: req(1), expected_equipo_id: 20, expected_version: '1:2:3'});
  for (const body of [null, {}, {request_id: req(1)}, {request_id: req(1), expected_equipo_id: 20}, {request_id: req(1), expected_equipo_id: 20, expected_version: 'bad'}, {request_id: req(1), expected_equipo_id: 20, expected_version: '1', actor_id: A}]) {
    assert.throws(() => normalizePlayerOwnEnrollmentWithdrawal(body), e => e.status === 400 && e.code === 'OWN_ENROLLMENT_REQUEST_INVALID');
  }
});

test('member read is own-only and member withdrawal preserves team/participant rows and audit', async () => {
  const f = await fixture({members: [B, A]});
  try {
    const before = await f.store.read({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10});
    assert.equal(before.inscripcion.rol, 'miembro');
    assert.equal(before.inscripcion.equipo_id, 20);
    assert.equal(before.inscripcion.puede_retirar, true);
    assert.equal(JSON.stringify(before).includes('solicitudes'), false);
    assert.equal(JSON.stringify(before).includes('creador_id'), false);
    assert.equal(JSON.stringify(before).includes('@example.invalid'), false);
    assert.equal(JSON.stringify(before).includes('Jugador 1'), false);
    const after = await f.store.withdraw({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10, body: {request_id: req(1), expected_equipo_id: 20, expected_version: before.inscripcion.version}});
    assert.equal(after.retirado, true);
    assert.equal(after.equipo_preservado, true);
    assert.equal(after.participante_preservado, true);
    assert.equal((await f.db.query('select count(*)::int n from public.equipos where id=20')).rows[0].n, 1);
    assert.equal((await f.db.query('select count(*)::int n from public.torneo_participantes where id=$1', [after.participante_id])).rows[0].n, 1);
    assert.equal((await f.db.query('select count(*)::int n from public.torneo_participante_equipos where equipo_id=20')).rows[0].n, 2);
    const team = (await f.db.query('select jugadores from public.equipos where id=20')).rows[0].jugadores;
    assert.equal(team.length, 1);
    assert.equal(team[0].id, B);
    const participant = (await f.db.query('select linked_user_id,tipo_identidad from public.torneo_participantes where id=$1', [after.participante_id])).rows[0];
    assert.deepEqual(participant, {linked_user_id: null, tipo_identidad: 'plaza_pendiente'});
    assert.equal((await f.db.query('select count(*)::int n from public.torneo_participante_operaciones where torneo_id=10')).rows[0].n, 1);
    const again = await f.store.withdraw({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10, body: {request_id: req(1), expected_equipo_id: 20, expected_version: before.inscripcion.version}});
    assert.equal(again.idempotent, true);
    assert.equal((await f.db.query('select count(*)::int n from public.torneo_participante_operaciones where torneo_id=10')).rows[0].n, 1);
    const empty = await f.store.read({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10});
    assert.equal(empty.inscripcion, null);
    assert.equal(empty.motivo, 'NOT_ENROLLED');
  } finally { await f.db.close(); }
});

test('creator cannot delete/cancel a team through this contract; no row changes', async () => {
  const f = await fixture({teamId: 10, creator: A, members: [A, B]});
  try {
    const state = await f.store.read({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10});
    assert.equal(state.inscripcion.rol, 'creador');
    assert.equal(state.inscripcion.puede_retirar, false);
    assert.equal(state.inscripcion.motivo, 'TEAM_CANCEL_UNSUPPORTED');
    assert.equal(state.team_cancel_supported, false);
    await assert.rejects(() => f.store.withdraw({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10, body: {request_id: req(2), expected_equipo_id: 10, expected_version: state.inscripcion.version}}), e => e.status === 409 && e.code === 'TEAM_CANCEL_UNSUPPORTED');
    assert.equal((await f.db.query('select count(*)::int n from public.equipos where id=10')).rows[0].n, 1);
    assert.equal((await f.db.query('select count(*)::int n from public.torneo_participante_operaciones')).rows[0].n, 0);
  } finally { await f.db.close(); }
});

test('withdrawal blocks after start/activity and requires the exact CAS version', async () => {
  const f = await fixture();
  try {
    const before = await f.store.read({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10});
    await assert.rejects(() => f.store.withdraw({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10, body: {request_id: req(3), expected_equipo_id: 20, expected_version: '0:0:0'}}), e => e.status === 409 && e.code === 'OWN_ENROLLMENT_VERSION_CONFLICT');
    await f.db.query("insert into public.partidos(id,torneo_id,estado,resultado,ganador_equipo_id) values(1,10,'finalizado','{}'::jsonb,20)");
    const blocked = await f.store.read({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10});
    assert.equal(blocked.inscripcion.puede_retirar, false);
    assert.equal(blocked.inscripcion.motivo, 'MATCH_ACTIVITY');
    await assert.rejects(() => f.store.withdraw({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10, body: {request_id: req(4), expected_equipo_id: 20, expected_version: before.inscripcion.version}}), e => e.status === 409 && e.code === 'MATCH_ACTIVITY');
    await f.db.query("update public.torneos set estado='en_curso' where id=10");
    assert.equal((await f.store.read({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10})).inscripcion.motivo, 'TOURNAMENT_STARTED');
  } finally { await f.db.close(); }
});

test('positive confirmed fee is not withdrawn without an online/manual payment reconciliation contract', async () => {
  const f = await fixture({torneo: {inscripcion_monto: 1000, costo_inscripcion: 1000}, team: {estado: 'confirmado'}});
  try {
    const state = await f.store.read({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10});
    assert.equal(state.inscripcion.puede_retirar, false);
    assert.equal(state.inscripcion.motivo, 'PAYMENT_REVIEW_REQUIRED');
    assert.equal(state.inscripcion.payment_review_required, true);
    await assert.rejects(() => f.store.withdraw({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10, body: {request_id: req(5), expected_equipo_id: 20, expected_version: state.inscripcion.version}}), e => e.status === 409 && e.code === 'PAYMENT_REVIEW_REQUIRED');
    assert.equal((await f.db.query('select count(*)::int n from public.torneo_participante_operaciones')).rows[0].n, 0);
  } finally { await f.db.close(); }
});

test('a non-member cannot read or withdraw another player enrollment', async () => {
  const f = await fixture({members: [B, A]});
  try {
    const read = await f.store.read({actorId: C, actorEmail: 'cccccccc@example.invalid', torneoId: 10});
    assert.equal(read.inscripcion, null);
    assert.equal(read.motivo, 'NOT_ENROLLED');
    await assert.rejects(() => f.store.withdraw({actorId: C, actorEmail: 'cccccccc@example.invalid', torneoId: 10, body: {request_id: req(6), expected_equipo_id: 20, expected_version: '0:0:0'}}), e => e.status === 409 && e.code === 'OWN_ENROLLMENT_NOT_FOUND');
    assert.equal((await f.db.query('select count(*)::int n from public.torneo_participante_operaciones')).rows[0].n, 0);
    assert.equal((await f.db.query('select jugadores from public.equipos where id=20')).rows[0].jugadores.length, 2);
  } finally { await f.db.close(); }
});

test('pending payment/online checkout state is held for payment reconciliation', async () => {
  const f = await fixture({team: {estado: 'pendiente_pago'}});
  try {
    const state = await f.store.read({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10});
    assert.equal(state.inscripcion.payment_review_required, true);
    assert.equal(state.inscripcion.puede_retirar, false);
    assert.equal(state.inscripcion.motivo, 'PAYMENT_REVIEW_REQUIRED');
    await assert.rejects(() => f.store.withdraw({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10, body: {request_id: req(7), expected_equipo_id: 20, expected_version: state.inscripcion.version}}), e => e.status === 409 && e.code === 'PAYMENT_REVIEW_REQUIRED');
    assert.equal((await f.db.query('select count(*)::int n from public.torneo_participante_operaciones')).rows[0].n, 0);
  } finally { await f.db.close(); }
});

test('a cancelled team is not returned as an active own enrollment', async () => {
  const f = await fixture({members: [B, A], team: {cancelado_at: '2026-12-17T00:00:00Z'}});
  try {
    const state = await f.store.read({actorId: A, actorEmail: 'aaaaaaaa@example.invalid', torneoId: 10});
    assert.equal(state.inscripcion, null);
    assert.equal(state.motivo, 'NOT_ENROLLED');
  } finally { await f.db.close(); }
});

test('admin team creation is not personal registration and does not obscure the actual player team',async()=>{
 const f=await fixture({members:[B,A]});
 try{
  await f.db.query("insert into equipos(id,torneo_id,nombre,creador_id,jugadores,inscripcion_estado) values(21,10,'Equipo administrado',$1,'[]','pendiente')",[A]);
  assert.equal((await f.store.read({actorId:A,torneoId:10})).inscripcion.equipo_id,20);
 }finally{await f.db.close()}
 const g=await fixture({creator:A,members:[B,C]});
 try{assert.equal((await g.store.read({actorId:A,torneoId:10})).inscripcion,null)}finally{await g.db.close()}
});
