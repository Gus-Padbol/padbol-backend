import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCourtVoiceSchemaReady, COURT_VOICE_TABLES } from './courtVoiceSchema.js';

function poolFake({ missing, anonSelect = false, rlsOff = false, missingPk = false } = {}) {
  const tables = COURT_VOICE_TABLES.filter((t) => t !== missing).map((table) => ({ table_name: table, rls: rlsOff ? false : true }));
  const columns = [
    { column_name: 'rate_key', data_type: 'text' },
    { column_name: 'window_start', data_type: 'timestamp with time zone' },
    { column_name: 'attempts', data_type: 'integer' },
  ];
  return { async query(sql, args) {
    if (sql.includes('FROM pg_class')) return { rows: tables };
    if (sql.includes('information_schema.columns')) return { rows: columns };
    if (sql.includes('contype=\'p\'')) return { rows: missingPk ? [] : [{ '?column?': 1 }] };
    if (sql.includes('FROM pg_roles')) return { rows: [{ rolname: 'service_role' }, { rolname: 'anon' }, { rolname: 'authenticated' }] };
    if (sql.includes('has_table_privilege')) {
      const [role, table, privilege] = args;
      const ok = role === 'service_role' ? true : role === 'anon' && privilege === 'SELECT' ? anonSelect : false;
      return { rows: [{ ok }] };
    }
    if (sql.includes('has_schema_privilege')) return { rows: [{ ok: true }] };
    throw new Error(`query inesperada ${sql}`);
  } };
}

test('schema listo con tablas, RLS, PK y privilegios', async () => {
  const r = await assertCourtVoiceSchemaReady(poolFake());
  assert.equal(r.ok, true); assert.equal(r.tables.length, 5);
});
test('falla si falta tabla, RLS, PK o anon conserva SELECT', async () => {
  await assert.rejects(assertCourtVoiceSchemaReady(poolFake({ missing: 'court_voice_rate_limit' })), /TABLE_MISSING/);
  await assert.rejects(assertCourtVoiceSchemaReady(poolFake({ rlsOff: true })), /RLS_DISABLED/);
  await assert.rejects(assertCourtVoiceSchemaReady(poolFake({ missingPk: true })), /RATE_PK/);
  await assert.rejects(assertCourtVoiceSchemaReady(poolFake({ anonSelect: true })), /PRIVILEGE/);
});
