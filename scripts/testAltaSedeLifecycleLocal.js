/** Explicit disposable Unix-socket PostgreSQL only. No remote/TCP connections.
 * Minimal actual-column fixture; real QA scoreboard/clases/overlap triggers are
 * NOT reproduced. This does not establish QA compatibility or publication.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import pg from 'pg';

const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const socketInput = process.env.ALTA_LOCAL_PG_SOCKET;
if (!socketInput || !path.isAbsolute(socketInput)) throw Error('Explicit local Unix socket required');
const socket = fs.realpathSync(socketInput);
const cluster = path.dirname(socket);
if (path.basename(socket) !== 'socket' || !/^jefe26-pg-[a-zA-Z0-9_-]+$/.test(path.basename(cluster)) ||
    !fs.statSync(path.join(socket, '.s.PGSQL.55426')).isSocket()) throw Error('Disposable jefe26 socket only');
const database = process.env.ALTA_LOCAL_PG_DATABASE || `jefe26_lifecycle_${Date.now().toString(36)}`;
if (!/^jefe26_lifecycle_[a-z0-9]{1,24}$/.test(database)) throw Error('Fresh lifecycle test database required');
const config = { host: socket, port: 55426, user: os.userInfo().username, password: '', ssl: false,
  connectionTimeoutMillis: 3000, options: '-c statement_timeout=10000 -c lock_timeout=7000' };
const admin = new pg.Client({ ...config, database: 'postgres' });
let pool;
const sql = fs.readFileSync(path.join(backend, 'sql/alta_sede_lifecycle_guards.proposed.sql'), 'utf8');
const evidence = { scope: 'LOCAL_POSTGRES_ACTUAL_COLUMN_SUBSET_ONLY', database, socket, remoteUsed: false,
  qaCompatibilityVerified: false, omittedQATriggers: ['scoreboard', 'clases', 'booking overlap', 'license protection'],
  sqlSha256: createHash('sha256').update(sql).digest('hex'), results: [] };
const check = async (name, run) => {
  try { await run(); evidence.results.push({ name, pass: true }); }
  catch (error) { evidence.results.push({ name, pass: false, message: error.message, code: error.code }); }
};
const asRole = async (role, run) => {
  const client = await pool.connect();
  try { await client.query(`SET ROLE ${role}`); return await run(client); }
  finally { await client.query('RESET ROLE'); client.release(); }
};
const privileged = run => asRole('service_role', run);
const createVenue = async (name, state = 'provisoria', deadline = "clock_timestamp()+interval '1 day'") => privileged(async c =>
  (await c.query(`INSERT INTO public.sedes(nombre,alta_estado,provisoria_hasta,tipo_sede,licencia_activa)
   VALUES($1,$2,${deadline},$3,$4) RETURNING *`, [name, state, state === 'habilitada' ? 'reservable' : 'provisoria', state === 'habilitada'])).rows[0]);
const insertBooking = (client, venue, overrides = {}) => client.query(
  `INSERT INTO public.reservas(sede_id,sede,fecha,hora,cancha,duracion_minutos,estado) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
  [overrides.id === undefined ? venue.id : overrides.id, overrides.name ?? venue.nombre, '2026-12-12', '12:00', 1, 90, 'confirmada']);
const waitBlocked = async (pid) => {
  for (let n = 0; n < 100; n++) {
    const row = (await pool.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1', [pid])).rows[0];
    if (row?.wait_event_type === 'Lock') return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Error('Expected actual PostgreSQL lock wait');
};

try {
  await admin.connect();
  const settings = (await admin.query("SELECT current_setting('data_directory') data,current_setting('listen_addresses') listeners,inet_server_addr() address")).rows[0];
  assert.equal(fs.realpathSync(settings.data), fs.realpathSync(path.join(cluster, 'data')));
  assert.equal(settings.listeners, ''); assert.equal(settings.address, null);
  assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount, 0, 'Never overwrite a database');
  await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
  pool = new pg.Pool({ ...config, database, max: 8 });
  await pool.query(`DO $$ BEGIN
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='postgres') THEN CREATE ROLE postgres NOLOGIN SUPERUSER; END IF;
    END $$;
    CREATE TABLE public.sedes(id serial PRIMARY KEY,nombre text NOT NULL,estado text DEFAULT 'activo',
      tipo_sede text DEFAULT 'reservable',licencia_activa boolean DEFAULT true,
      alta_estado text,provisoria_hasta timestamptz,alta_en timestamptz,habilitada_en timestamptz,revocada_en timestamptz);
    CREATE TABLE public.reservas(id bigserial PRIMARY KEY,sede text NOT NULL,sede_id integer,
      fecha text NOT NULL,hora text NOT NULL,cancha integer NOT NULL,estado text DEFAULT 'confirmada',duracion_minutos integer NOT NULL DEFAULT 90,
      hora_inicio text,hora_fin text,cancha_id bigint,pago_estado text,precio integer);
    ALTER TABLE public.sedes ENABLE ROW LEVEL SECURITY;
    CREATE POLICY local_public_read ON public.sedes FOR SELECT USING(true);
    CREATE POLICY local_auth_update ON public.sedes FOR UPDATE TO authenticated USING(true) WITH CHECK(true);
    CREATE POLICY local_auth_insert ON public.sedes FOR INSERT TO authenticated WITH CHECK(true);
    CREATE POLICY local_service_all ON public.sedes TO service_role USING(true) WITH CHECK(true);
    GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
    GRANT SELECT ON public.sedes TO anon,authenticated,service_role;
    GRANT INSERT,UPDATE ON public.sedes TO authenticated,service_role;
    GRANT SELECT,INSERT,UPDATE ON public.reservas TO anon,authenticated,service_role;
    GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO anon,authenticated,service_role;
  `);
  await pool.query(sql);
  await check('authenticated cannot insert forged lifecycle; default historical insert and ordinary edit remain allowed', async () => {
    await asRole('authenticated', async c => {
      await assert.rejects(c.query("INSERT INTO public.sedes(nombre,alta_estado) VALUES('forged','habilitada')"), e => e.code === '42501');
      const row = (await c.query("INSERT INTO public.sedes(nombre) VALUES('Historical') RETURNING *")).rows[0];
      await c.query("UPDATE public.sedes SET nombre='Historical edited' WHERE id=$1", [row.id]);
      for (const patch of ["alta_estado='habilitada'", "provisoria_hasta=clock_timestamp()+interval '1 day'", "tipo_sede='provisoria'", 'alta_en=clock_timestamp()', 'habilitada_en=clock_timestamp()', 'revocada_en=clock_timestamp()']) {
        await assert.rejects(c.query(`UPDATE public.sedes SET ${patch} WHERE id=$1`, [row.id]), e => e.code === '42501');
      }
      assert.equal((await insertBooking(c, { id: row.id, nombre: 'Historical edited' })).rowCount, 1);
    });
  });
  await check('current_user service_role can change lifecycle; unauthenticated spoof attempts deny', async () => {
    const row = await createVenue('Role check');
    await asRole('authenticated', c => c.query("UPDATE public.sedes SET nombre='Role check edited' WHERE id=$1", [row.id]));
    await privileged(c => c.query("UPDATE public.sedes SET alta_estado='revocada' WHERE id=$1", [row.id]));
    await asRole('authenticated', c => assert.rejects(c.query("UPDATE public.sedes SET nombre='Revoked edit' WHERE id=$1", [row.id]), e => e.code === '42501'));
    await asRole('anon', c => assert.rejects(c.query("UPDATE public.sedes SET alta_estado='habilitada' WHERE id=$1", [row.id]), e => e.code === '42501'));
  });
  await check('SET ROLE authenticated from postgres session cannot bypass effective-role lifecycle guard', async () => {
    const row = await createVenue('Effective role');
    const c = await pool.connect();
    try {
      await c.query('SET SESSION AUTHORIZATION postgres');
      await c.query('SET ROLE authenticated');
      const roles = (await c.query('SELECT session_user,current_user')).rows[0];
      assert.equal(roles.session_user, 'postgres'); assert.equal(roles.current_user, 'authenticated');
      await assert.rejects(c.query("UPDATE public.sedes SET alta_estado='habilitada' WHERE id=$1", [row.id]), e => e.code === '42501');
      await c.query('RESET ROLE');
      await c.query("UPDATE public.sedes SET alta_estado='revocada' WHERE id=$1", [row.id]);
    } finally { await c.query('RESET ROLE'); await c.query('RESET SESSION AUTHORIZATION'); c.release(); }
  });
  await check('provisional expiry and invalid approval deny; historical and valid approval allow', async () => {
    for (const state of ['revocada', 'suspendida', 'unknown']) {
      const row = await createVenue(`Blocked ${state}`, state);
      await privileged(c => assert.rejects(insertBooking(c, row), e => e.code === '23514'));
    }
    const expired = await createVenue('Expired', 'provisoria', "clock_timestamp()-interval '1 second'");
    await privileged(c => assert.rejects(insertBooking(c, expired), e => e.code === '23514'));
    for (const deadline of ['NULL', "clock_timestamp()-interval '1 second'"]) {
      const denied = await createVenue('Expired client edit '+deadline, 'provisoria', deadline);
      await asRole('authenticated', c => assert.rejects(c.query("UPDATE public.sedes SET nombre='Not permitted' WHERE id=$1", [denied.id]), e => e.code === '42501'));
    }
    const valid = await createVenue('Approved', 'habilitada');
    assert.equal((await privileged(c => insertBooking(c, valid))).rowCount, 1);
    await privileged(c => c.query('UPDATE public.sedes SET licencia_activa=false WHERE id=$1', [valid.id]));
    await privileged(c => assert.rejects(insertBooking(c, valid), e => e.code === '23514'));
  });
  await check('authoritative id/name must match; legacy ambiguous name fails rather than LIMIT 1', async () => {
    const first = await createVenue('Duplicate'); await createVenue('Duplicate');
    const other = await createVenue('Other');
    await privileged(c => assert.rejects(insertBooking(c, first, { id: other.id }), e => e.code === '23514'));
    await privileged(c => assert.rejects(insertBooking(c, first, { id: null }), e => e.code === '23514'));
    const booking = (await privileged(c => insertBooking(c, other, { id: null }))).rows[0];
    assert.equal(booking.sede_id, null, 'Do not mutate legacy booking ID shape');
    assert.equal((await privileged(c => insertBooking(c, first))).rowCount, 1);
  });
  await check('revocation first: booking waits for row lock then rejects updated revoked row', async () => {
    const row = await createVenue('Revoke first');
    const revoke = await pool.connect(), book = await pool.connect();
    try {
      await revoke.query('SET ROLE service_role'); await book.query('SET ROLE authenticated');
      await revoke.query('BEGIN'); await revoke.query("UPDATE public.sedes SET alta_estado='revocada' WHERE id=$1", [row.id]);
      const pending = insertBooking(book, row).then(value => ({ value }), error => ({ error }));
      await waitBlocked(book.processID); await revoke.query('COMMIT');
      assert.equal((await pending).error?.code, '23514');
    } finally { await revoke.query('ROLLBACK'); await revoke.query('RESET ROLE'); await book.query('RESET ROLE'); revoke.release(); book.release(); }
  });
  await check('booking first: SHARE lock holds through booking commit and blocks revocation until then', async () => {
    const row = await createVenue('Book first');
    const book = await pool.connect(), revoke = await pool.connect();
    try {
      await book.query('SET ROLE authenticated'); await revoke.query('SET ROLE service_role');
      await book.query('BEGIN'); const booking = (await insertBooking(book, row)).rows[0];
      const pending = revoke.query("UPDATE public.sedes SET alta_estado='revocada' WHERE id=$1", [row.id]);
      await waitBlocked(revoke.processID); await book.query('COMMIT'); await pending;
      await book.query("UPDATE public.reservas SET estado='cancelada' WHERE id=$1", [booking.id]);
      await book.query("UPDATE public.reservas SET estado='reembolsada' WHERE id=$1", [booking.id]);
      await assert.rejects(book.query("UPDATE public.reservas SET estado='confirmada' WHERE id=$1", [booking.id]), e => e.code === '23514');
      await assert.rejects(book.query("UPDATE public.reservas SET hora='13:00' WHERE id=$1", [booking.id]), e => e.code === '23514');
    } finally { await book.query('ROLLBACK'); await book.query('RESET ROLE'); await revoke.query('RESET ROLE'); book.release(); revoke.release(); }
  });
  for(const [field,initial,changed] of [['hora_inicio','12:00','13:00'],['hora_fin','13:30','14:00'],['cancha_id',1,2]]) {
    await check(`actual reservation alias ${field} cannot reschedule after revocation even when legacy tuple is unchanged`,async()=>{
      const venue=await createVenue(`Alias ${field}`);
      const booking=(await privileged(c=>insertBooking(c,venue))).rows[0];
      await privileged(c=>c.query(`UPDATE public.reservas SET ${field}=$2 WHERE id=$1`,[booking.id,initial]));
      await privileged(c=>c.query("UPDATE public.sedes SET alta_estado='revocada' WHERE id=$1",[venue.id]));
      await asRole('authenticated',c=>assert.rejects(c.query(`UPDATE public.reservas SET ${field}=$2 WHERE id=$1`,[booking.id,changed]),e=>e.code==='23514'));
      await privileged(c=>assert.rejects(c.query(`UPDATE public.reservas SET ${field}=$2 WHERE id=$1`,[booking.id,changed]),e=>e.code==='23514'));
    });
  }
  await check('same alias values, payment metadata, cancellation and refund remain possible after revocation; reopening denies',async()=>{
    const venue=await createVenue('Keep existing changes');
    const booking=(await privileged(c=>insertBooking(c,venue))).rows[0];
    await privileged(c=>c.query("UPDATE public.reservas SET hora_inicio='12:00',hora_fin='13:30',cancha_id=1 WHERE id=$1",[booking.id]));
    await privileged(c=>c.query("UPDATE public.sedes SET alta_estado='revocada' WHERE id=$1",[venue.id]));
    await asRole('authenticated',async c=>{
      await c.query('UPDATE public.reservas SET hora_inicio=hora_inicio,hora_fin=hora_fin,cancha_id=cancha_id WHERE id=$1',[booking.id]);
      await c.query("UPDATE public.reservas SET pago_estado='reembolsado',precio=100 WHERE id=$1",[booking.id]);
      await c.query("UPDATE public.reservas SET estado='cancelada' WHERE id=$1",[booking.id]);
      await c.query("UPDATE public.reservas SET estado='reembolsada' WHERE id=$1",[booking.id]);
      await assert.rejects(c.query("UPDATE public.reservas SET estado='confirmada' WHERE id=$1",[booking.id]),e=>e.code==='23514');
    });
  });
  await check('legacy reservation schema without optional aliases still supports booking and cancellation but blocks true reschedule',async()=>{
    await pool.query(`CREATE TABLE public.reservas_legacy(id bigserial PRIMARY KEY,sede_id integer,sede text NOT NULL,
      fecha text NOT NULL,hora text NOT NULL,cancha integer NOT NULL,duracion_minutos integer NOT NULL DEFAULT 90,estado text);
      CREATE TRIGGER local_legacy_lifecycle BEFORE INSERT OR UPDATE ON public.reservas_legacy FOR EACH ROW EXECUTE FUNCTION public.pm_guard_reserva_sede_alta();
      GRANT SELECT,INSERT,UPDATE ON public.reservas_legacy TO authenticated,service_role;
      GRANT USAGE,SELECT ON SEQUENCE public.reservas_legacy_id_seq TO authenticated,service_role;`);
    const venue=await createVenue('Legacy table');
    const booking=(await asRole('authenticated',c=>c.query("INSERT INTO public.reservas_legacy(sede_id,sede,fecha,hora,cancha,estado) VALUES($1,$2,'2026-12-12','12:00',1,'confirmada') RETURNING id",[venue.id,venue.nombre]))).rows[0];
    await privileged(c=>c.query("UPDATE public.sedes SET alta_estado='revocada' WHERE id=$1",[venue.id]));
    await asRole('authenticated',async c=>{
      await c.query("UPDATE public.reservas_legacy SET estado='cancelada' WHERE id=$1",[booking.id]);
      await assert.rejects(c.query("UPDATE public.reservas_legacy SET hora='13:00' WHERE id=$1",[booking.id]),e=>e.code==='23514');
    });
  });
  await check('clock_timestamp after lock wait rejects provisional that expires during blocked booking', async () => {
    const row = await createVenue('Expires while waiting', 'provisoria', "clock_timestamp()+interval '500 milliseconds'");
    const hold = await pool.connect(), book = await pool.connect();
    try {
      await hold.query('BEGIN'); await hold.query('SELECT id FROM public.sedes WHERE id=$1 FOR UPDATE', [row.id]);
      await book.query('SET ROLE authenticated');
      const pending = insertBooking(book, row).then(value => ({ value }), error => ({ error }));
      await waitBlocked(book.processID);
      await hold.query("SELECT pg_sleep(greatest(0,extract(epoch from ($1::timestamptz-clock_timestamp())))+0.05)", [row.provisoria_hasta]);
      await hold.query('COMMIT'); assert.equal((await pending).error?.code, '23514');
    } finally { await hold.query('ROLLBACK'); await book.query('RESET ROLE'); hold.release(); book.release(); }
  });
  await check('invisible venue fails closed under caller RLS instead of SECURITY DEFINER bypass', async () => {
    const row = await createVenue('Hidden by RLS');
    await pool.query('DROP POLICY local_public_read ON public.sedes');
    await pool.query('CREATE POLICY local_public_read ON public.sedes FOR SELECT USING(id <> '+Number(row.id)+')');
    await asRole('authenticated', c => assert.rejects(insertBooking(c, row), e => e.code === '23514'));
  });
} catch (error) { evidence.results.push({ name: 'local setup', pass: false, message: error.message, code: error.code }); }
finally {
  if (pool) await pool.end(); await admin.end();
  evidence.pass = evidence.results.filter(r => r.pass).length;
  evidence.fail = evidence.results.filter(r => !r.pass).length;
  console.log(JSON.stringify(evidence, null, 2)); if (evidence.fail) process.exitCode = 1;
}
