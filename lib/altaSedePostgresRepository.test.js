import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createAltaSedePostgresTx, createAltaSedePostgresRepository, mapSedeRow, AltaRepositoryError,
} from './altaSedePostgresRepository.js';
import { crearServicioAltaSede } from './altaSedeProvisoria.js';
import { idempotencyKey } from './altaSedeProvisoria.js';

const NOW = '2026-12-09T12:00:00.000Z';
const baseSede = {
  id: 11, nombre: 'Padbol Club Centro', pais: 'Argentina', ciudad: 'La Plata',
  alta_estado: 'provisoria', provisoria_hasta: '2026-12-16T12:00:00.000Z',
  titular_user_id: 'user-1', idempotency_payload_hash: 'a'.repeat(64),
  horario_apertura: null, horario_cierre: null, precio_por_reserva: null,
  whatsapp_contacto: '+54 2215550100', tipo_sede: 'provisoria', licencia_activa: false,
};
const alta = {
  principal_user_id: 'user-1', idempotency_key: 'k'.repeat(64), idempotency_payload_hash: 'a'.repeat(64),
  nombreSede: 'Padbol Club Centro', pais: 'Argentina', ciudad: 'La Plata', direccion: 'Calle 45 1125',
  whatsappCodigo: '+54', whatsapp: '2215550100', emailSede: 'hola@club.example', emailTitular: 'martin@example.com',
  canchasPadbol: 2, licencia: 'PB-ARG-0427', provisoria_hasta: '2026-12-16T12:00:00.000Z', alta_en: NOW,
  titular: 'Martín Díaz', telefonoCodigo: '+54', telefonoTitular: '2215550100',
};

function scripted(handler) {
  const calls = [];
  const query = async (sql, params) => {
    calls.push({ sql, params });
    return handler(sql, params, calls);
  };
  return { query, calls };
}

test('findByIdempotencia usa advisory lock + select y mapea al contrato del servicio', async () => {
  const { query, calls } = scripted((sql) => {
    if (sql.includes('pg_advisory_xact_lock')) return { rows: [{}] };
    if (sql.includes('FROM public.sedes s')) return { rows: [baseSede] };
    throw new Error(`unexpected ${sql}`);
  });
  const tx = createAltaSedePostgresTx({ query });
  const row = await tx.findByIdempotencia({ principal: 'user-1', clave: 'clave-1' });
  assert.equal(row.principal_user_id, 'user-1');
  assert.equal(row.estado, 'provisoria');
  assert.equal(calls[0].params[0], 'alta-principal:user-1');
  assert.equal(calls.length, 2);
  assert.ok(calls[1].sql.includes('JOIN public.sedes_altas_privadas'));
  assert.ok(calls[1].sql.includes('p.idempotency_key'));
});

test('insertSede inserta tipo_sede provisoria, titular, contacto y hash; no la clave cruda', async () => {
  const { query, calls } = scripted((sql) => {
    if (sql.startsWith('INSERT INTO public.sedes (')) return { rows: [{ ...baseSede, id: 12 }] };
    if (sql.startsWith('INSERT INTO public.sedes_altas_privadas')) {
      return { rows: [{ sede_id: 12, titular_user_id: 'user-1', titular_nombre: 'Martín Díaz', idempotency_key: alta.idempotency_key, idempotency_payload_hash: alta.idempotency_payload_hash, motivo_revocacion: null }] };
    }
    throw new Error(`unexpected ${sql}`);
  });
  const tx = createAltaSedePostgresTx({ query });
  const row = await tx.insertSede(alta);
  assert.equal(row.id, 12);
  const sql = calls[0].sql;
  assert.match(sql, /tipo_sede/);
  assert.match(sql, /whatsapp_contacto/);
  assert.equal(calls[0].params[5], '+54 2215550100');
  assert.equal(calls[0].params[11], false);
  assert.equal(calls[0].params[12], 'provisoria');
  assert.equal(calls[1].params[5], alta.idempotency_key);
  assert.ok(!calls[0].sql.includes('idempotency_clave'));
  assert.ok(!calls[0].sql.includes('titular_user_id'));
  assert.ok(!calls[0].sql.includes('idempotency_key'));
  assert.ok(calls[1].sql.includes('sedes_altas_privadas'));
  assert.equal(calls[1].params[1], 'user-1');
});

test('insertCanchas usa la misma query para cada cancha', async () => {
  const { query, calls } = scripted(() => ({ rows: [{ id: 1 }] }));
  const tx = createAltaSedePostgresTx({ query });
  const out = await tx.insertCanchas({ sedeId: 12, canchas: [{ nombre: 'Cancha 1' }, { nombre: 'Cancha 2' }] });
  assert.equal(out.length, 2);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].params[0], 12);
});

test('insertRol rechaza roles incompatibles y no los sobreescribe', async () => {
  const { query, calls } = scripted((sql) => {
    if (sql.includes('pg_advisory_xact_lock')) return { rows: [{}] };
    if (sql.includes('FROM public.user_roles')) return { rows: [{ id: 3, user_id: 'otro', email: 'jwt@example.com', role: 'admin_nacional', sede_id: 99 }] };
    return { rows: [] };
  });
  const tx = createAltaSedePostgresTx({ query });
  await assert.rejects(
    () => tx.insertRol({ user_id: 'user-1', email: 'jwt@example.com', role: 'admin_club', alcance: 'sede', sede_id: 12 }),
    (e) => e instanceof AltaRepositoryError && e.status === 409 && e.code === 'ROL_CONFLICTO',
  );
  assert.equal(calls.filter((c) => c.sql.startsWith('UPDATE') || c.sql.startsWith('INSERT INTO public.user_roles')).length, 0);
});

test('insertRol reclama user_id de una fila compatible email-only y no pisa email', async () => {
  const { query, calls } = scripted((sql) => {
    if (sql.includes('pg_advisory_xact_lock')) return { rows: [{}] };
    if (sql.includes('FROM public.user_roles')) return { rows: [{ id: 3, user_id: null, email: 'jwt@example.com', role: 'admin_club', sede_id: 12 }] };
    if (sql.startsWith('UPDATE public.user_roles')) return { rows: [{ id: 3, user_id: 'user-1', email: 'jwt@example.com', role: 'admin_club', sede_id: 12 }] };
    throw new Error(`unexpected ${sql}`);
  });
  const tx = createAltaSedePostgresTx({ query });
  const row = await tx.insertRol({ user_id: 'user-1', email: 'jwt@example.com', role: 'admin_club', alcance: 'sede', sede_id: 12 });
  assert.equal(row.user_id, 'user-1');
  assert.equal(calls.some((c) => c.sql.includes('INSERT INTO public.user_roles')), false);
});

test('insertAuditoria inserta acciones y campos de auditoría', async () => {
  const { query, calls } = scripted(() => ({ rows: [{ id: 1 }] }));
  const tx = createAltaSedePostgresTx({ query });
  await tx.insertAuditoria({ accion: 'revoke', principal: 'admin-1', sede_id: 12, estado_anterior: 'provisoria', estado_nuevo: 'revocada', motivo_revocacion: 'Licencia', at: NOW });
  assert.match(calls[0].sql, /ses_altas_auditoria|sedes_altas_auditoria/);
  assert.equal(calls[0].params[1], 'revoke');
  assert.equal(calls[0].params[8], 'Licencia');
});

test('updateAlta rechaza aprobar sin horarios/precio/whatsapp y no ejecuta UPDATE', async () => {
  const { query, calls } = scripted((sql) => {
    if (sql.includes('SELECT s.tipo_sede')) return { rows: [{ ...baseSede, whatsapp_contacto: null, horario_apertura: null, horario_cierre: null, precio_por_reserva: null, titular_user_id: 'user-1' }] };
    throw new Error(`unexpected ${sql}`);
  });
  const tx = createAltaSedePostgresTx({ query });
  await assert.rejects(
    () => tx.updateAlta(11, { estado: 'habilitada', provisoria_hasta: null }),
    (e) => e instanceof AltaRepositoryError && e.status === 409 && e.code === 'DATOS_RESERVABLES_INCOMPLETOS',
  );
  assert.equal(calls.some((c) => c.sql.startsWith('UPDATE public.sedes SET')), false);
});

test('updateAlta aprueba completa (tipo reservable/licencia activa) y revoca sin exigir reservable', async () => {
  let current = { ...baseSede, horario_apertura: '08:00', horario_cierre: '23:00', precio_por_reserva: 100 };
  const { query, calls } = scripted((sql, params) => {
    if (sql.includes('SELECT s.tipo_sede')) return { rows: [current] };
    if (sql.startsWith('UPDATE public.sedes SET')) {
      current = { ...current, alta_estado: params[1], provisoria_hasta: params[2], tipo_sede: params[3], licencia_activa: params[4] };
      return { rows: [current] };
    }
    if (sql.startsWith('UPDATE public.sedes_altas_privadas')) {
      current = { ...current, motivo_revocacion: params[1] };
      return { rows: [{ sede_id: 11, titular_user_id: 'user-1', titular_nombre: 'Martín Díaz', titular_email: 'martin@example.com', titular_telefono: '+54 2215550100', idempotency_key: 'k', idempotency_payload_hash: 'h', motivo_revocacion: params[1] }] };
    }
    throw new Error(`unexpected ${sql}`);
  });
  const tx = createAltaSedePostgresTx({ query });
  const approved = await tx.updateAlta(11, { estado: 'habilitada', provisoria_hasta: null });
  assert.equal(approved.estado, 'habilitada');
  assert.equal(approved.tipo_sede, 'reservable');
  assert.equal(approved.licencia_activa, true);
  const rev = await tx.updateAlta(11, { estado: 'revocada', motivo_revocacion: 'Falta de pago' });
  assert.equal(rev.estado, 'revocada');
  assert.equal(rev.motivo_revocacion, 'Falta de pago');
  assert.equal(calls.filter((c) => c.sql.startsWith('UPDATE public.sedes SET')).length, 2);
});

test('approval accepts only60, only90 and free120 with generic NULL, selecting actual duration fields',async()=>{
  for(const [field,value] of [['precio_60min',100],['precio_90min',200],['precio_120min',0]]) {
    const row={...baseSede,horario_apertura:'08:00',horario_cierre:'23:00',precio_por_reserva:null,[field]:value};
    const {query,calls}=scripted((sql,params)=>{
      if(sql.includes('SELECT s.tipo_sede'))return {rows:[row]};
      if(sql.startsWith('UPDATE public.sedes SET'))return {rows:[{...row,alta_estado:params[1],tipo_sede:params[3],licencia_activa:params[4]}]};
      if(sql.startsWith('UPDATE public.sedes_altas_privadas'))return {rows:[{sede_id:11,titular_user_id:'user-1'}]};
      throw Error('unexpected query');
    });
    const approved=await createAltaSedePostgresTx({query}).updateAlta(11,{estado:'habilitada',provisoria_hasta:null});
    assert.equal(approved.estado,'habilitada');assert.equal(approved.precio_por_reserva,null);assert.equal(approved[field],value);
    const read=calls.find(call=>call.sql.includes('SELECT s.tipo_sede')).sql;
    const write=calls.find(call=>call.sql.startsWith('UPDATE public.sedes SET')).sql;
    for(const name of ['precio_60min','precio_90min','precio_120min']) {assert.match(read,new RegExp(`s\\.${name}`));assert.match(write,new RegExp(name));}
    assert.doesNotMatch(write,/SET\s+precio_por_reserva|precio_por_reserva\s*=/);
  }
});

test('approval rejects missing, invalid and negative prices before any update',async()=>{
  for(const prices of [{},{precio_60min:-1},{precio_90min:NaN},{precio_120min:{}},{precio_por_reserva:false},
    {precio_por_reserva:' '},{precio_60min:Infinity},{precio_90min:'-2'}]) {
    const {query,calls}=scripted(sql=>{
      if(sql.includes('SELECT s.tipo_sede'))return {rows:[{...baseSede,horario_apertura:'08:00',horario_cierre:'23:00',...prices}]};
      throw Error('must not write invalid pricing');
    });
    await assert.rejects(createAltaSedePostgresTx({query}).updateAlta(11,{estado:'habilitada'}),error=>
      error.status===409&&error.code==='DATOS_RESERVABLES_INCOMPLETOS'&&error.campos.includes('precios_reserva'));
    assert.equal(calls.length,1);
  }
});

test('mapSedeRow expone principal_user_id/estado/provisoria_hasta al servicio', () => {
  const row = mapSedeRow(baseSede);
  assert.equal(row.principal_user_id, 'user-1');
  assert.equal(row.estado, 'provisoria');
  assert.equal(row.provisoria_hasta, baseSede.provisoria_hasta);
});

test('boundary: COMMIT en éxito y ROLLBACK si el callback devuelve ok:false; una conexión', async () => {
  const calls = [];
  let released = 0;
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql === 'SELECT transaction_timestamp() AS now') return { rows: [{ now: NOW }] };
      return { rows: [] };
    },
    release() { released += 1; },
  };
  const repo = createAltaSedePostgresRepository({ pool: { connect: async () => client } });
  const ok = await repo.transaction(async () => ({ ok: true, value: repo.now().toISOString() }));
  assert.equal(ok.value, NOW);
  assert.equal(calls.some((c) => c.sql === 'COMMIT'), true);
  assert.equal(calls.some((c) => c.sql === 'ROLLBACK'), false);
  const before = calls.length;
  const failed = await repo.transaction(async () => ({ ok: false, status: 409 }));
  assert.equal(failed.status, 409);
  assert.ok(calls.slice(before).some((c) => c.sql === 'ROLLBACK'));
  assert.equal(released, 2);
});

test('repositorio + servicio real: misma conexión, inserciones y COMMIT', async () => {
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql === 'SELECT transaction_timestamp() AS now') return { rows: [{ now: NOW }] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [{}] };
      if (sql.includes('FROM public.sedes s')) return { rows: [] };
      if (sql.includes('alta_estado IN')) return { rows: [] };
      if (sql.startsWith('INSERT INTO public.sedes (')) return { rows: [{ ...baseSede, id: 21 }] };
      if (sql.startsWith('INSERT INTO public.sedes_altas_privadas')) return { rows: [{ sede_id: 21, titular_user_id: 'user-1', motivo_revocacion: null }] };
      if (sql.startsWith('INSERT INTO public.canchas')) return { rows: [{ id: calls.length }] };
      if (sql.includes('FROM public.user_roles')) return { rows: [] };
      if (sql.startsWith('INSERT INTO public.user_roles')) return { rows: [{ id: 5, user_id: 'user-1', role: 'admin_club', sede_id: 21 }] };
      if (sql.includes('INSERT INTO public.sedes_altas_auditoria')) return { rows: [{ id: 1 }] };
      if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] };
      throw new Error(`unexpected ${sql}`);
    },
    release() {},
  };
  const repository = createAltaSedePostgresRepository({ pool: { connect: async () => client } });
  const service = crearServicioAltaSede({
    repository,
    authorize: async ({ principal, action }) => action === 'create' && principal.id === 'user-1',
  });
  const result = await service.crear({
    principal: { id: 'user-1', email: 'jwt@example.com' },
    clave: 'clave-1',
    payload: {
      titular: 'Martín Díaz', emailTitular: 'martin@example.com', telefonoTitular: '2215550100',
      pais: 'Argentina', licencia: 'PB-ARG-0427', nombreSede: 'Padbol Club Centro', ciudad: 'La Plata',
      direccion: 'Calle 45 1125', whatsapp: '2215550100', canchasPadbol: 2, declaracion: true,
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.alta.id, 21);
  assert.equal(calls.some((c) => c.sql === 'COMMIT'), true);
  assert.equal(calls.filter((c) => c.sql === 'BEGIN').length, 1);
  const inserts = calls.filter((c) => c.sql.startsWith('INSERT INTO public.canchas')).length;
  assert.equal(inserts, 2);
});

test('writes obligatorios sin fila devuelven error y no se consideran éxito parcial', async () => {
  const txCanchas = createAltaSedePostgresTx({ query: async (sql) => {
    if (sql.startsWith('INSERT INTO public.canchas')) return { rows: [] };
    throw new Error(`unexpected ${sql}`);
  } });
  await assert.rejects(
    () => txCanchas.insertCanchas({ sedeId: 1, canchas: [{ nombre: 'C1' }] }),
    (e) => e instanceof AltaRepositoryError && e.status === 500 && e.code === 'CANCHA_NO_CREADA',
  );
  const txAudit = createAltaSedePostgresTx({ query: async (sql) => {
    if (sql.includes('sedes_altas_auditoria')) return { rows: [] };
    throw new Error(`unexpected ${sql}`);
  } });
  await assert.rejects(
    () => txAudit.insertAuditoria({ accion: 'alta_provisoria', sede_id: 1 }),
    (e) => e instanceof AltaRepositoryError && e.status === 500 && e.code === 'AUDITORIA_NO_CREADA',
  );
});


test('findByIdempotencia rechaza ALTA_YA_EXISTE cuando el principal ya tiene alta activa con otra clave', async () => {
  const { query, calls } = scripted((sql) => {
    if (sql.includes('pg_advisory_xact_lock')) return { rows: [{}] };
    if (sql.includes('alta_estado IN')) return { rows: [{ ...baseSede, id: 99 }] };
    if (sql.includes('FROM public.sedes s')) return { rows: [] };
    throw new Error(`unexpected ${sql}`);
  });
  const tx = createAltaSedePostgresTx({ query });
  await assert.rejects(
    () => tx.findByIdempotencia({ principal: 'user-1', clave: 'otra-clave' }),
    (e) => e instanceof AltaRepositoryError && e.status === 409 && e.code === 'ALTA_YA_EXISTE',
  );
  assert.equal(calls[0].params[0], 'alta-principal:user-1');
});

test('UPDATE email-only sin fila/rowCount 0 falla cerrado con ROL_NO_ACTUALIZADO', async () => {
  const { query } = scripted((sql) => {
    if (sql.includes('pg_advisory_xact_lock')) return { rows: [{}] };
    if (sql.includes('FROM public.user_roles')) return { rows: [{ id: 3, user_id: null, email: 'jwt@example.com', role: 'admin_club', sede_id: 12 }] };
    if (sql.startsWith('UPDATE public.user_roles')) return { rows: [], rowCount: 0 };
    throw new Error(`unexpected ${sql}`);
  });
  const tx = createAltaSedePostgresTx({ query });
  await assert.rejects(
    () => tx.insertRol({ user_id: 'user-1', email: 'jwt@example.com', role: 'admin_club', alcance: 'sede', sede_id: 12 }),
    (e) => e instanceof AltaRepositoryError && e.status === 500 && e.code === 'ROL_NO_ACTUALIZADO',
  );
});

test('dos claves concurrentes del mismo principal: una gana y la otra 409; no doble sede/rol', async () => {
  const db = { sedes: [], canchas: [], roles: [], auditoria: [] };
  let seq = 0;
  const locks = new Map();
  function acquire(key) {
    if (!locks.has(key)) locks.set(key, { held: false, waiters: [] });
    const entry = locks.get(key);
    return new Promise((resolve) => {
      const grant = () => {
        entry.held = true;
        resolve(() => {
          entry.held = false;
          const next = entry.waiters.shift();
          if (next) next();
        });
      };
      if (!entry.held) grant(); else entry.waiters.push(grant);
    });
  }
  function makeClient() {
    const held = [];
    return {
      async query(sql, params = []) {
        if (sql === 'BEGIN') return { rows: [] };
        if (sql === 'COMMIT' || sql === 'ROLLBACK') {
          while (held.length) held.pop()();
          return { rows: [] };
        }
        if (sql === 'SELECT transaction_timestamp() AS now') return { rows: [{ now: NOW }] };
        if (sql.includes('pg_advisory_xact_lock')) {
          const release = await acquire(params[0]);
          held.push(release);
          return { rows: [{}] };
        }
        if (sql.includes('p.titular_user_id = $1 AND p.idempotency_key')) {
          return { rows: db.sedes.filter((s) => s.titular_user_id === params[0] && s.idempotency_key === params[1]) };
        }
        if (sql.includes('alta_estado IN')) {
          return { rows: db.sedes.filter((s) => s.titular_user_id === params[0] && ['provisoria', 'habilitada'].includes(s.alta_estado)) };
        }
        if (sql.startsWith('INSERT INTO public.sedes (')) {
          const row = {
            ...baseSede, id: ++seq, alta_estado: 'provisoria', provisoria_hasta: params[13],
            whatsapp_contacto: params[5], tipo_sede: 'provisoria', licencia_activa: false,
          };
          db.sedes.push(row);
          return { rows: [row], rowCount: 1 };
        }
        if (sql.startsWith('INSERT INTO public.sedes_altas_privadas')) {
          const row = db.sedes.find((s) => s.id === params[0]);
          if (row) {
            row.titular_user_id = params[1];
            row.idempotency_key = params[5];
            row.idempotency_payload_hash = params[6];
          }
          return { rows: [{ sede_id: params[0], titular_user_id: params[1], idempotency_key: params[5], idempotency_payload_hash: params[6], motivo_revocacion: null }], rowCount: 1 };
        }
        if (sql.startsWith('INSERT INTO public.canchas')) {
          const row = { id: ++seq, sede_id: params[0] };
          db.canchas.push(row);
          return { rows: [row], rowCount: 1 };
        }
        if (sql.includes('FROM public.user_roles')) return { rows: [] };
        if (sql.startsWith('INSERT INTO public.user_roles')) {
          const row = { id: ++seq, user_id: params[0], email: params[1], role: 'admin_club', sede_id: params[4] };
          db.roles.push(row);
          return { rows: [row], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO public.sedes_altas_auditoria')) {
          db.auditoria.push({ id: ++seq });
          return { rows: [{ id: seq }], rowCount: 1 };
        }
        throw new Error(`unexpected ${sql.slice(0, 80)}`);
      },
      release() {},
    };
  }
  const repository = createAltaSedePostgresRepository({ pool: { connect: async () => makeClient() } });
  const service = crearServicioAltaSede({ repository, authorize: async () => true });
  const input = {
    principal: { id: 'user-1', email: 'jwt@example.com' },
    payload: {
      titular: 'Martín Díaz', emailTitular: 'martin@example.com', telefonoTitular: '2215550100',
      pais: 'Argentina', licencia: 'PB-ARG-0427', nombreSede: 'Padbol Club Centro', ciudad: 'La Plata',
      direccion: 'Calle 45 1125', whatsapp: '2215550100', canchasPadbol: 2, declaracion: true,
    },
  };
  const results = await Promise.allSettled([
    service.crear({ ...input, clave: 'clave-a' }),
    service.crear({ ...input, clave: 'clave-b' }),
  ]);
  const ok = results.filter((r) => r.status === 'fulfilled' && r.value.ok);
  const failed = results.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 1);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].reason.status, 409);
  assert.equal(failed[0].reason.code, 'ALTA_YA_EXISTE');
  assert.equal(db.sedes.length, 1);
  assert.equal(db.roles.length, 1);
  assert.equal(db.canchas.length, 2);
});

test('UPDATE email-only rowCount 0: error y rollback real de sede/canchas/auditoría', async () => {
  const db = { sedes: [], canchas: [], roles: [{ id: 3, user_id: null, email: 'jwt@example.com', role: 'admin_club', sede_id: 1 }], auditoria: [] };
  let seq = 0;
  let snapshot = null;
  const client = {
    async query(sql, params = []) {
      if (sql === 'BEGIN') {
        snapshot = JSON.parse(JSON.stringify(db));
        return { rows: [] };
      }
      if (sql === 'ROLLBACK') {
        if (snapshot) { db.sedes = snapshot.sedes; db.canchas = snapshot.canchas; db.roles = snapshot.roles; db.auditoria = snapshot.auditoria; }
        return { rows: [] };
      }
      if (sql === 'COMMIT') return { rows: [] };
      if (sql === 'SELECT transaction_timestamp() AS now') return { rows: [{ now: NOW }] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [{}] };
      if (sql.includes('p.titular_user_id = $1 AND p.idempotency_key')) return { rows: [] };
      if (sql.includes('alta_estado IN')) return { rows: [] };
      if (sql.startsWith('INSERT INTO public.sedes (')) {
        const row = { ...baseSede, id: ++seq, titular_user_id: params[15], alta_estado: 'provisoria', idempotency_key: params[19] };
        db.sedes.push(row);
        return { rows: [row], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO public.sedes_altas_privadas')) {
        return { rows: [{ sede_id: seq, titular_user_id: params[1], motivo_revocacion: null }], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO public.canchas')) {
        const row = { id: ++seq };
        db.canchas.push(row);
        return { rows: [row], rowCount: 1 };
      }
      if (sql.includes('FROM public.user_roles')) return { rows: db.roles };
      if (sql.startsWith('UPDATE public.user_roles')) return { rows: [], rowCount: 0 };
      throw new Error(`unexpected ${sql.slice(0, 80)}`);
    },
    release() {},
  };
  const repository = createAltaSedePostgresRepository({ pool: { connect: async () => client } });
  const service = crearServicioAltaSede({ repository, authorize: async () => true });
  await assert.rejects(
    () => service.crear({
      principal: { id: 'user-1', email: 'jwt@example.com' },
      clave: 'clave-rollback',
      payload: {
        titular: 'Martín Díaz', emailTitular: 'martin@example.com', telefonoTitular: '2215550100',
        pais: 'Argentina', licencia: 'PB-ARG-0427', nombreSede: 'Padbol Club Centro', ciudad: 'La Plata',
        direccion: 'Calle 45 1125', whatsapp: '2215550100', canchasPadbol: 2, declaracion: true,
      },
    }),
    (e) => e instanceof AltaRepositoryError && e.status === 500 && e.code === 'ROL_NO_ACTUALIZADO',
  );
  assert.equal(db.sedes.length, 0);
  assert.equal(db.canchas.length, 0);
  assert.equal(db.auditoria.length, 0);
});


test('production SQL isolates private fields and preserves historical nullability', async () => {
  const fs = await import('node:fs');
  const sql = fs.readFileSync(new URL('../sql/migrations/20261222000040_alta_sede_additive.sql', import.meta.url), 'utf8');
  assert.match(sql, /create table if not exists public\.sedes_altas_privadas/i);
  assert.match(sql, /titular_user_id/);
  assert.match(sql, /idempotency_key/);
  assert.match(sql, /motivo_revocacion/);
  assert.match(sql, /enable row level security/i);
  assert.match(sql, /revoke all on table public\.sedes_altas_privadas from public/i);
  assert.match(sql, /grant all on table public\.sedes_altas_privadas to service_role/i);
  assert.match(sql, /tipo_sede = ANY \(ARRAY\['reservable','torneo','provisoria'\]\)/i);
  assert.doesNotMatch(sql, /alter column horario_apertura drop not null/i);
  assert.doesNotMatch(sql, /alter column precio_por_reserva drop not null/i);
  assert.doesNotMatch(sql, /alter table public\.sedes add column if not exists titular_/i);
  assert.doesNotMatch(sql, /alter table public\.sedes add column if not exists idempotency_/i);
  assert.doesNotMatch(sql, /alter table public\.sedes add column if not exists motivo_revocacion/i);
});


test('public venue contact never falls back to private titular email',async()=>{
  const {query,calls}=scripted(sql=>sql.startsWith('INSERT INTO public.sedes (')?{rows:[{...baseSede,id:12}]}:{rows:[{sede_id:12,titular_email:alta.emailTitular}]});
  await createAltaSedePostgresTx({query}).insertSede({...alta,emailSede:''});
  assert.equal(calls[0].params[6],null);
  assert.equal(calls[1].params[3],alta.emailTitular);
});
test('role lookup coordinates shared user and email identities independently',async()=>{
  const {query,calls}=scripted(sql=>sql.includes('FROM public.user_roles')?{rows:[]}:{rows:[{id:3}]});
  await createAltaSedePostgresTx({query}).insertRol({user_id:'user-1',email:'SHARED@example.test',sede_id:12});
  const lockKeys=calls.filter(call=>call.sql.includes('pg_advisory_xact_lock')).map(call=>call.params[0]);
  assert.deepEqual(lockKeys,['alta-role-email:shared@example.test','alta-role-user:user-1']);
});
