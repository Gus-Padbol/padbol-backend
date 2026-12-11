/** Read-only schema/privilege assertion for the court-voice tables.
 * It never creates or alters anything; migrations stay in SQL.
 */
export const COURT_VOICE_TABLES = Object.freeze([
  'court_voice_state', 'court_voice_lease', 'court_voice_pairing',
  'court_voice_tv_session', 'court_voice_rate_limit',
]);
const RATE_COLUMNS = Object.freeze({ rate_key: 'text', window_start: 'timestamp with time zone', attempts: 'integer' });
const fail = (code, message) => Object.assign(new Error(`${code}: ${message}`), { code });

export async function assertCourtVoiceSchemaReady(pool, { requireServiceRole = true, requireConsumerRoles = false } = {}) {
  if (!pool || typeof pool.query !== 'function') throw new TypeError('pool.query requerido');

  const { rows: tables } = await pool.query(
    `SELECT c.relname AS table_name, c.relrowsecurity AS rls
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind='r' AND c.relname = ANY($1::text[])`,
    [COURT_VOICE_TABLES],
  );
  const found = new Map(tables.map((row) => [row.table_name, row]));
  for (const table of COURT_VOICE_TABLES) {
    if (!found.has(table)) throw fail('COURT_VOICE_SCHEMA_TABLE_MISSING', `Falta public.${table}`);
    if (found.get(table).rls !== true) throw fail('COURT_VOICE_SCHEMA_RLS_DISABLED', `RLS deshabilitado en public.${table}`);
  }

  const { rows: columns } = await pool.query(
    `SELECT column_name, data_type FROM information_schema.columns
      WHERE table_schema='public' AND table_name='court_voice_rate_limit'`,
  );
  const byColumn = new Map(columns.map((row) => [row.column_name, row.data_type]));
  for (const [column, type] of Object.entries(RATE_COLUMNS)) {
    if (byColumn.get(column) !== type) throw fail('COURT_VOICE_SCHEMA_RATE_COLUMN', `court_voice_rate_limit.${column} debe ser ${type}`);
  }
  const { rows: pk } = await pool.query(
    `SELECT 1 FROM pg_constraint
      WHERE conrelid='public.court_voice_rate_limit'::regclass AND contype='p'`,
  );
  if (!pk.length) throw fail('COURT_VOICE_SCHEMA_RATE_PK', 'court_voice_rate_limit.rate_key debe ser PRIMARY KEY');

  const { rows: roleRows } = await pool.query(
    `SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])`,
    [['service_role', 'anon', 'authenticated']],
  );
  const roles = new Set(roleRows.map((row) => row.rolname));
  if (requireServiceRole && !roles.has('service_role')) throw fail('COURT_VOICE_SCHEMA_ROLE', 'Falta service_role');
  for (const role of ['anon', 'authenticated']) {
    if (requireConsumerRoles && !roles.has(role)) throw fail('COURT_VOICE_SCHEMA_ROLE', `Falta ${role}`);
  }

  const privileges = {};
  for (const table of COURT_VOICE_TABLES) {
    if (roles.has('service_role')) {
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        const { rows } = await pool.query('SELECT has_table_privilege($1,$2,$3) AS ok', ['service_role', `public.${table}`, privilege]);
        if (rows[0]?.ok !== true) throw fail('COURT_VOICE_SCHEMA_PRIVILEGE', `service_role sin ${privilege} en public.${table}`);
      }
    }
    for (const role of ['anon', 'authenticated']) {
      if (!roles.has(role)) continue;
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        const { rows } = await pool.query('SELECT has_table_privilege($1,$2,$3) AS ok', [role, `public.${table}`, privilege]);
        if (rows[0]?.ok === true) throw fail('COURT_VOICE_SCHEMA_PRIVILEGE', `${role} conserva ${privilege} en public.${table}`);
      }
    }
  }
  if (roles.has('service_role')) {
    const { rows } = await pool.query("SELECT has_schema_privilege('service_role','public','USAGE') AS ok");
    if (rows[0]?.ok !== true) throw fail('COURT_VOICE_SCHEMA_PRIVILEGE', 'service_role sin USAGE en public');
  }
  return { ok: true, tables: COURT_VOICE_TABLES, roles: [...roles], rateLimitColumns: RATE_COLUMNS };
}
