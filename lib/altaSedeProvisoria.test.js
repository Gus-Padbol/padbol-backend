import assert from 'node:assert/strict';
import test from 'node:test';
import { createAltaSedeTransaction } from './altaSedeTransaction.js';
import {
  crearServicioAltaSede, hashPayload, idempotencyKey, DIAS_PROVISORIA,
} from './altaSedeProvisoria.js';

const NOW = new Date('2026-12-09T12:00:00.000Z');
const validPayload = {
  titular: 'Martín Díaz',
  emailTitular: 'martin@example.com',
  telefonoCodigo: '+54',
  telefonoTitular: '2215550100',
  pais: 'Argentina',
  licencia: 'PB-ARG-0427',
  nombreSede: 'Padbol Club Centro',
  ciudad: 'La Plata',
  direccion: 'Calle 45 1125',
  whatsappCodigo: '+54',
  whatsapp: '2215550100',
  emailSede: 'hola@club.example',
  canchasPadbol: 2,
  deportes: ['Pádel'],
  declaracion: true,
};

function makeRepository({ now = NOW } = {}) {
  let state = { sedes: [], canchas: [], roles: [], auditoria: [] };
  let seq = 0;
  let nowCalls = 0;
  let transactionCalls = 0;
  let failWrite = null;
  let missingWrite = null;
  const snapshot = () => JSON.parse(JSON.stringify({ state, seq }));
  const tx = {
    async findByIdempotencia({ principal, clave }) {
      return state.sedes.find((s) => s.principal_user_id === principal && s.idempotency_clave === clave) || null;
    },
    async findLatestByPrincipal(principal) {
      return [...state.sedes].reverse().find((s) => s.principal_user_id === principal) || null;
    },
    async findByIdForUpdate(id) {
      return state.sedes.find((s) => String(s.id) === String(id)) || null;
    },
    async insertSede(sede) {
      if (failWrite === 'insertSede') throw new Error('insertSede');
      const row = { ...sede, id: ++seq };
      state.sedes.push(row);
      return row;
    },
    async insertCanchas({ sedeId, canchas }) {
      if (failWrite === 'insertCanchas') throw new Error('insertCanchas');
      state.canchas.push(...canchas.map((c) => ({ ...c, id: ++seq, sede_id: sedeId })));
      return state.canchas;
    },
    async insertRol(rol) {
      if (failWrite === 'insertRol') throw new Error('insertRol');
      const row = { ...rol, id: ++seq };
      state.roles.push(row);
      return row;
    },
    async insertAuditoria(auditoria) {
      if (failWrite === 'insertAuditoria') throw new Error('insertAuditoria');
      const row = { ...auditoria, id: ++seq };
      state.auditoria.push(row);
      return row;
    },
    async updateAlta(id, patch) {
      const index = state.sedes.findIndex((s) => String(s.id) === String(id));
      if (index < 0) return null;
      state.sedes[index] = { ...state.sedes[index], ...patch };
      return state.sedes[index];
    },
  };
  if (missingWrite) delete tx[missingWrite];
  return {
    get rows() { return state; },
    get nowCalls() { return nowCalls; },
    get transactionCalls() { return transactionCalls; },
    setNow(value) { now = value; },
    setInvalidNow() { now = 'not-a-date'; },
    failNext(what) { failWrite = what; },
    missingNext(what) { missingWrite = what; delete tx[what]; },
    async now() { nowCalls += 1; return now instanceof Date ? new Date(now) : now; },
    async transaction(fn) {
      transactionCalls += 1;
      const before = snapshot();
      try {
        const result = await fn(tx);
        failWrite = null;
        return result;
      } catch (error) {
        state = before.state;
        seq = before.seq;
        failWrite = null;
        throw error;
      }
    },
  };
}

function servicio(repo, authorize) {
  const calls = [];
  const fn = authorize || (async (input) => { calls.push(input); return true; });
  return { service: crearServicioAltaSede({ repository: repo, authorize: fn }), calls };
}

const crear = (repo, extra = {}, authorize) => servicio(repo, authorize).service.crear({
  principal: { id: 'user-1', email: 'jwt@example.com' },
  clave: 'clave-1',
  payload: validPayload,
  ...extra,
});

test('crea provisoria 7 días y ejecuta sede + canchas + rol + auditoría en una transacción', async () => {
  const repo = makeRepository();
  const { service, calls } = servicio(repo);
  const result = await service.crear({ principal: { id: 'user-1', email: 'jwt@example.com' }, clave: 'clave-1', payload: validPayload });
  assert.equal(result.ok, true);
  assert.equal(result.idempotente, false);
  assert.equal(result.alta.estado, 'provisoria');
  assert.equal(result.alta.principal_user_id, 'user-1');
  assert.equal(result.alta.provisoria_hasta, '2026-12-16T12:00:00.000Z');
  assert.equal(result.alta.dias_restantes, DIAS_PROVISORIA);
  assert.equal(result.alta.vencida, false);
  assert.equal(repo.rows.sedes.length, 1);
  assert.equal(repo.rows.canchas.length, 2);
  assert.equal(repo.rows.roles.length, 1);
  assert.equal(repo.rows.roles[0].user_id, 'user-1');
  assert.equal(repo.rows.roles[0].email, 'jwt@example.com');
  assert.notEqual(repo.rows.roles[0].email, validPayload.emailTitular);
  assert.equal(repo.rows.roles[0].role, 'admin_club');
  assert.equal(repo.rows.roles[0].sede_id, result.alta.id);
  assert.equal(repo.rows.auditoria[0].accion, 'alta_provisoria');
  assert.equal(calls[0].action, 'create');
  assert.deepEqual(calls[0].principal, { id: 'user-1', email: 'jwt@example.com' });
});

test('idempotencia exacta no duplica; mismo clave con otro payload o hash ausente da 409', async () => {
  const repo = makeRepository();
  const a = await crear(repo);
  const b = await crear(repo);
  assert.equal(b.ok, true);
  assert.equal(b.idempotente, true);
  assert.equal(b.alta.id, a.alta.id);
  assert.equal(repo.rows.sedes.length, 1);
  const c = await crear(repo, { payload: { ...validPayload, nombreSede: 'Otra Sede' } });
  assert.equal(c.status, 409);
  assert.equal(c.code, 'IDEMPOTENCIA_CONFLICTO');
  repo.rows.sedes[0].idempotency_payload_hash = null;
  const d = await crear(repo);
  assert.equal(d.status, 409);
  assert.equal(d.code, 'IDEMPOTENCIA_CONFLICTO');
  assert.equal(repo.rows.sedes.length, 1);
});

test('401 principal; 400 campos/declaración; no escribe ni abre transacción', async () => {
  const repo = makeRepository();
  const sinPrincipal = await servicio(repo).service.crear({ clave: 'x', payload: validPayload });
  assert.equal(sinPrincipal.status, 401);
  assert.equal(sinPrincipal.code, 'PRINCIPAL_REQUERIDO');
  const sinCampos = await servicio(repo).service.crear({ principal: 'u', clave: 'x', payload: {} });
  assert.equal(sinCampos.status, 400);
  assert.equal(sinCampos.code, 'DATOS_INVALIDOS');
  assert.ok(sinCampos.campos.includes('titular'));
  const sinDeclaracion = await servicio(repo).service.crear({
    principal: 'u', clave: 'x', payload: { ...validPayload, declaracion: false },
  });
  assert.equal(sinDeclaracion.status, 400);
  assert.equal(sinDeclaracion.code, 'DECLARACION_REQUERIDA');
  assert.equal(repo.rows.sedes.length, 0);
  assert.equal(repo.transactionCalls, 0);
});

test('authorize es obligatorio, debe ser true antes de la transacción y recibe el principal original', async () => {
  const repo = makeRepository();
  assert.throws(() => crearServicioAltaSede({ repository: repo }), /authorize/);
  let called = null;
  const deny = await crear(repo, {}, async (input) => { called = input; return 1; });
  assert.equal(deny.status, 403);
  assert.equal(called.action, 'create');
  assert.deepEqual(called.principal, { id: 'user-1', email: 'jwt@example.com' });
  assert.equal(repo.transactionCalls, 0);
  assert.equal(repo.rows.sedes.length, 0);
});

test('canchas 1..20, sin coerción de objetos y límites de texto', async () => {
  const repo = makeRepository();
  for (const value of [0, 21, '2', {}, null, 2.5]) {
    const r = await crear(repo, { payload: { ...validPayload, canchasPadbol: value } });
    assert.equal(r.status, 400, `canchas=${JSON.stringify(value)}`);
    assert.ok(r.campos.includes('canchasPadbol'));
  }
  const objeto = await crear(repo, { payload: { ...validPayload, titular: { nombre: 'X' } } });
  assert.equal(objeto.status, 400);
  assert.ok(objeto.campos.includes('titular'));
  const largo = await crear(repo, { payload: { ...validPayload, direccion: 'x'.repeat(241) } });
  assert.equal(largo.status, 400);
  assert.ok(largo.campos.includes('direccion'));
  const deporteObjeto = await crear(repo, { payload: { ...validPayload, deportes: [{ x: 1 }] } });
  assert.equal(deporteObjeto.status, 400);
  assert.ok(deporteObjeto.campos.includes('deportes'));
  assert.equal(repo.rows.sedes.length, 0);
});

test('rol omite email si el principal no lo trae; nunca usa emailTitular', async () => {
  const repo = makeRepository();
  const r = await crear(repo, { principal: { id: 'user-2' } });
  assert.equal(r.ok, true);
  assert.equal(repo.rows.roles[0].user_id, 'user-2');
  assert.equal(Object.hasOwn(repo.rows.roles[0], 'email'), false);
});

test('getOwn calcula vencimiento sin mutar; approve vencido da 409; revoke vencido SÍ se permite', async () => {
  const repo = makeRepository();
  const { alta } = await crear(repo);
  repo.setNow(new Date('2026-12-17T12:00:00.000Z'));
  const own = await servicio(repo).service.getOwn({ principal: { id: 'user-1', email: 'jwt@example.com' } });
  assert.equal(own.ok, true);
  assert.equal(own.alta.estado, 'provisoria');
  assert.equal(own.alta.vencida, true);
  assert.equal(own.alta.dias_restantes, 0);
  const app = await servicio(repo).service.approve({ principal: { id: 'admin-1' }, id: alta.id });
  assert.equal(app.status, 409);
  assert.equal(app.code, 'ALTA_VENCIDA');
  assert.equal(repo.rows.sedes[0].estado, 'provisoria');
  const rev = await servicio(repo).service.revoke({ principal: { id: 'admin-1' }, id: alta.id, motivo: 'Venció' });
  assert.equal(rev.ok, true);
  assert.equal(rev.alta.estado, 'revocada');
  assert.equal(repo.rows.sedes[0].estado, 'revocada');
});

test('approve/revoke explícitos, autorizados y auditados; getOwn exige autorización', async () => {
  const repo = makeRepository();
  const { alta } = await crear(repo);
  const deny = await servicio(repo, async () => false).service.approve({ principal: { id: 'admin-1' }, id: alta.id });
  assert.equal(deny.status, 403);
  const approved = await servicio(repo).service.approve({ principal: { id: 'admin-1' }, id: alta.id });
  assert.equal(approved.ok, true);
  assert.equal(approved.alta.estado, 'habilitada');
  assert.equal(approved.alta.provisoria_hasta, null);
  assert.equal(repo.rows.auditoria.at(-1).accion, 'approve');
  const again = await servicio(repo).service.approve({ principal: { id: 'admin-2' }, id: alta.id });
  assert.equal(again.status, 409);
  assert.equal(again.code, 'ESTADO_NO_PERMITIDO');
  const { alta: segunda } = await crear(repo, { clave: 'clave-2', payload: { ...validPayload, nombreSede: 'Segunda' } });
  const rev = await servicio(repo).service.revoke({ principal: { id: 'admin-1' }, id: segunda.id, motivo: 'Licencia inválida' });
  assert.equal(rev.ok, true);
  assert.equal(rev.alta.estado, 'revocada');
  assert.equal(rev.alta.motivo_revocacion, 'Licencia inválida');
  assert.equal(repo.rows.auditoria.at(-1).accion, 'revoke');
});

test('faltan insertCanchas/insertRol/insertAuditoria: lanza y revierte todo (sin éxito parcial)', async () => {
  for (const missing of ['insertCanchas', 'insertRol', 'insertAuditoria']) {
    const repo = makeRepository();
    repo.missingNext(missing);
    await assert.rejects(() => crear(repo), /REPOSITORY_INCOMPLETO|Falta tx/);
    assert.equal(repo.rows.sedes.length, 0, missing);
    assert.equal(repo.rows.canchas.length, 0, missing);
    assert.equal(repo.rows.roles.length, 0, missing);
    assert.equal(repo.rows.auditoria.length, 0, missing);
  }
});

test('si falla un write, la transacción revierte sede/canchas/rol/auditoría', async () => {
  for (const fail of ['insertCanchas', 'insertRol', 'insertAuditoria']) {
    const repo = makeRepository();
    repo.failNext(fail);
    await assert.rejects(() => crear(repo), new RegExp(fail));
    assert.equal(repo.rows.sedes.length, 0, fail);
    assert.equal(repo.rows.canchas.length, 0, fail);
    assert.equal(repo.rows.roles.length, 0, fail);
    assert.equal(repo.rows.auditoria.length, 0, fail);
  }
});

test('un solo now() por transacción y fechas inválidas se rechazan', async () => {
  const repo = makeRepository();
  await crear(repo);
  assert.equal(repo.nowCalls, 1);
  const repo2 = makeRepository();
  const { alta } = await crear(repo2);
  const before = repo2.nowCalls;
  await servicio(repo2).service.getOwn({ principal: { id: 'user-1' } });
  assert.equal(repo2.nowCalls, before + 1);
  const repo3 = makeRepository({ now: 'bad-date' });
  await assert.rejects(() => crear(repo3), (e) => e.code === "RELOJ_INVALIDO");
  const repo4 = makeRepository();
  const { alta: a4 } = await crear(repo4);
  repo4.setInvalidNow();
  const invalidOwn = await servicio(repo4).service.getOwn({ principal: { id: 'user-1' } });
  assert.equal(invalidOwn.status, 503);
  assert.equal(invalidOwn.code, 'RELOJ_INVALIDO');
});

test('hash de payload es canónico e idempotency key incluye principal+clave', () => {
  const a = hashPayload({ b: 2, a: { d: 4, c: 3 } });
  const b = hashPayload({ a: { c: 3, d: 4 }, b: 2 });
  assert.equal(a, b);
  assert.notEqual(idempotencyKey('u1', 'k'), idempotencyKey('u2', 'k'));
  assert.notEqual(idempotencyKey('u1', 'k'), idempotencyKey('u1', 'k2'));
});

test('approval reads same-client DB decision clock AFTER contended lock and denies newly expired alta', async () => {
  const calls = [];
  let releaseLock, lockEntered;
  const waiting = new Promise(resolve => { lockEntered = resolve; });
  const lock = new Promise(resolve => { releaseLock = resolve; });
  let writes = 0;
  const repository = createAltaSedeTransaction({
    pool: { async connect() { return {
      async query(sql) {
        calls.push(sql);
        if (sql === 'SELECT transaction_timestamp() AS now') return { rows: [{ now: '2026-12-09T12:00:00Z' }] };
        if (sql === 'SELECT alta FOR UPDATE') { lockEntered();await lock;return { rows: [{ id: 1, estado: 'provisoria', provisoria_hasta: '2026-12-09T12:00:01Z' }] }; }
        if (sql === 'SELECT clock_timestamp() AS now') return { rows: [{ now: '2026-12-09T12:00:02Z' }] };
        return { rows: [] };
      }, release() {},
    }; } },
    createTx: ({ query }) => ({
      async findByIdForUpdate() { return (await query('SELECT alta FOR UPDATE')).rows[0]; },
      async updateAlta() { writes++; }, async insertAuditoria() { writes++; },
    }),
  });
  const service = crearServicioAltaSede({ repository, authorize: async () => { calls.push('AUTHORIZE');return true; } });
  const pending = service.approve({ principal: { id: 'reviewer' }, id: 1 });
  await waiting;
  assert.equal(calls.includes('SELECT clock_timestamp() AS now'), false, 'No decision before lock release');
  releaseLock();
  const result = await pending;
  assert.equal(result.status, 409);assert.equal(result.code, 'ALTA_VENCIDA');assert.equal(writes, 0);
  assert.deepEqual(calls, ['BEGIN', 'SELECT transaction_timestamp() AS now', 'SELECT alta FOR UPDATE', 'AUTHORIZE', 'SELECT clock_timestamp() AS now', 'ROLLBACK']);
});

test('fresh transition timestamp is read once after authorization and reused for patch and audit', async () => {
  const calls = [];let decisionReads = 0;let patch;let audit;
  const decision = new Date('2026-12-09T12:00:02Z');
  const alta = { id: 1, estado: 'provisoria', provisoria_hasta: '2026-12-10T12:00:00Z' };
  const repository = {
    now() { throw Error('Transition must not use cached creation clock'); },
    async decisionNow() { calls.push('decision');decisionReads++;return decision; },
    async transaction(run) { return run({
      async findByIdForUpdate() { calls.push('lock');return alta; },
      async updateAlta(id, value) { patch = value;return { ...alta, ...value }; },
      async insertAuditoria(value) { audit = value; },
    }); },
  };
  const result = await crearServicioAltaSede({ repository, authorize: async () => { calls.push('auth');return true; } }).approve({ principal: 'reviewer', id: 1 });
  assert.equal(result.ok, true);assert.equal(decisionReads, 1);
  assert.deepEqual(calls, ['lock', 'auth', 'decision']);
  assert.equal(patch.habilitada_en, decision.toISOString());assert.equal(patch.actualizado_en, decision.toISOString());
  assert.equal(audit.at, decision.toISOString());
});

test('invalid fresh decision fails closed and denied authorization does not read the DB decision clock', async () => {
  for (const value of [null, undefined, 'invalid']) {
    let writes = 0;
    const repository = {
      now: () => NOW,
      decisionNow: async () => value,
      transaction: async run => run({
        findByIdForUpdate: async () => ({ id: 1, estado: 'provisoria', provisoria_hasta: '2026-12-10T12:00:00Z' }),
        updateAlta: async () => { writes++; }, insertAuditoria: async () => { writes++; },
      }),
    };
    const result = await crearServicioAltaSede({ repository, authorize: async () => true }).approve({ principal: 'reviewer', id: 1 });
    assert.equal(result.status, 503);assert.equal(writes, 0);
    repository.decisionNow = async () => { throw Error('Must not read after auth denial'); };
    assert.equal((await crearServicioAltaSede({ repository, authorize: async () => false }).approve({ principal: 'reviewer', id: 1 })).status, 403);
  }
});
