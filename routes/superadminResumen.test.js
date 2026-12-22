import test from 'node:test';
import assert from 'node:assert/strict';
import { mountSuperadminResumenRoutes, readSuperadminResumen757Data } from './superadminResumen.js';

function response() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}

function fakeSupabase(tables, failTable = null) {
  return {
    from(table) {
      if (table === failTable) throw new Error('table unavailable');
      const rows = tables[table] || [];
      const state = { head: false, start: 0, end: rows.length - 1 };
      const builder = {
        select(_columns, options = {}) { state.head = options.head === true; return this; },
        order() { return this; },
        range(start, end) { state.start = start; state.end = end; return this; },
        eq(column) { if (column === 'es_prueba') throw new Error('column es_prueba does not exist'); return this; },
        gte() { return this; }, or() { return this; },
        then(resolve, reject) {
          try {
            if (state.head) return resolve({ count: rows.length, error: null });
            return resolve({ data: rows.slice(state.start, state.end + 1), error: null });
          } catch (error) { return reject(error); }
        },
      };
      return builder;
    },
  };
}

function routeFixture(tables, { role = 'super_admin', authenticated = true, failTable = null } = {}) {
  const handlers = new Map();
  const app = { get(path, handler) { handlers.set(path, handler); } };
  mountSuperadminResumenRoutes(app, {
    supabaseAdmin: fakeSupabase(tables, failTable),
    getAuthenticatedUser: async () => authenticated ? { user: { id: 'actor-1', email: 'super@qa.test' } } : { user: null, status: 401, error: 'No autorizado' },
    fetchUserRoleRowForAuthUser: async () => ({ role }),
    legacySuperAdminEmails: [],
  });
  return { handler: handlers.get('/api/admin/superadmin-resumen'), app };
}

test('lectura completa devuelve sólo campos de negocio y fuentes complete:true', async () => {
  const data = await readSuperadminResumen757Data({
    supabaseAdmin: fakeSupabase({
      sedes: [{ id: 7, nombre: 'Sede', pais: 'Argentina', moneda: 'ARS', licencia_activa: true, numero_licencia: 'AR-1', es_prueba: false, estado: 'activo', alta_estado: 'provisoria', provisoria_hasta: '2027-01-31', email_contacto: 'no-debe-salir@example.test', mp_access_token: 'no-debe-salir' }],
      reservas: [{ fecha: '2026-12-22', hora: '10:00 - 11:30', estado: 'confirmada', precio: 100, moneda: 'ARS', sede: 'Sede', sede_id: 7, cancha: 1, deporte: 'padbol', nombre: 'no-debe-salir', email: 'no-debe-salir@example.test' }, { fecha: '2026-11-01', hora: '09:00 - 10:30', estado: 'confirmada', precio: 50, moneda: 'ARS', sede: 'Sede', sede_id: 7, cancha: 1, deporte: 'padbol' }],
      torneos: [{ id: 1, sede_id: 7, estado: 'abierto', es_prueba: false }],
      canchas: [{ id: 1, sede_id: 7, estado: 'activa' }],
      jugadores_perfil: [{ pais: 'Argentina' }, { pais: 'Argentina' }],
      sedes_pendientes: [{ pais: 'Argentina' }], solicitudes_licencia: [{ pais: 'Argentina' }],
    }),
    query: { periodo: 'mes', ancla: '2026-12-22' }, now: new Date('2026-12-22T15:00:00.000Z'),
  });
  assert.equal(data.ok, true);
  assert.equal(data.scope.periodLabel, 'Diciembre 2026');
  assert.equal(data.scope.ancla, '2026-12-22');
  assert.equal(data.scope.startISO, '2026-12-01');
  assert.equal(data.scope.endISO, '2026-12-31');
  assert.ok(data.sources.reservas.complete === true);
  assert.ok(data.sources.sedes.complete === true);
  assert.equal(data.data.sedesMap['7'].pais, 'Argentina');
  assert.equal(data.data.sedesMap['7'].alta_estado, 'provisoria');
  assert.equal(data.data.sedesMap['7'].provisoria_hasta, '2027-01-31');
  assert.equal(data.data.reservas[0].precio, 100);
  assert.equal(data.data.reservas.length, 2);
  assert.equal('nombre' in data.data.reservas[0], false);
  assert.equal('email' in data.data.sedesMap['7'], false);
  assert.equal('mp_access_token' in data.data.sedesMap['7'], false);
  assert.deepEqual(data.data.canchasResumenPorSede['7'], { total: 1, activas: 1 });
});

test('rutas exige superadmin existente y no lee tablas sin autorización', async () => {
  const payload = { query: { periodo: 'mes', ancla: '2026-12-22' } };
  const { handler } = routeFixture({}, { authenticated: false });
  const res = response();
  await handler({ query: payload }, res);
  assert.equal(res.statusCode, 401);
  assert.match(res.body.error, /No autorizado/);
  const forbidden = routeFixture({}, { role: 'admin_sede' });
  const res2 = response();
  await forbidden.handler({ query: payload }, res2);
  assert.equal(res2.statusCode, 403);
});

test('falla de lectura completa responde 503 y no devuelve totales parciales', async () => {
  const { handler } = routeFixture({ sedes: [], reservas: [] }, { failTable: 'reservas' });
  const res = response();
  await handler({ query: { periodo: 'mes', ancla: '2026-12-22' } }, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.ok, false);
  assert.match(res.body.error, /no se muestran totales parciales/);
  assert.equal('data' in res.body, false);
});

test('filtro inválido responde 400 y no convierte un período inválido en total', async () => {
  const { handler } = routeFixture({});
  const res = response();
  await handler({ query: { periodo: 'rango', desde: '2026-12-31', hasta: '2026-12-01' } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'RANGE_INVALID');
});


test('rechaza fechas de calendario inexistentes y no confunde regex con fecha real', async () => {
  const { handler } = routeFixture({});
  const res = response();
  await handler({ query: { periodo: 'mes', ancla: '2026-02-31' } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'ANCHOR_INVALID');
});
