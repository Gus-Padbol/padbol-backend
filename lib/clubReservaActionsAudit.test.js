import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { createClubReservaActionsStore } from './clubReservaActionsQa.js';
import {createClubReservaManualStore} from './clubReservaManualQa.js';
import {createReservaCheckinStore} from './reservaCheckinQa.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const env={SEDE_OPERATION_AUDIT_ENABLED:'true',BACKEND_RUNTIME_MODE:'staging',RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g',RENDER_EXTERNAL_URL:'https://padbol-backend-qa.onrender.com',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',RENDER_GIT_COMMIT:'a'.repeat(40),OUTBOUND_DELIVERY_ENABLED:'false',BACKGROUND_JOBS_ENABLED:'false',PUSH_SEND_ENABLED:'false'};

async function makeDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create table public.user_roles (user_id uuid, role text, sede_id bigint);
    create table public.sedes (id bigint primary key, nombre text, timezone text, horario_apertura text, horario_cierre text, franjas_horarias jsonb, alta_estado text, provisoria_hasta text, tipo_sede text, licencia_activa boolean);
    insert into public.sedes (id, nombre, timezone, horario_apertura, horario_cierre, alta_estado, tipo_sede, licencia_activa) values (9, 'Sede QA', 'UTC', '08:00', '23:00', 'habilitada', 'reservable', true);
    create table public.canchas (id bigint primary key, sede_id bigint, orden bigint, deporte text, estado text default 'activa');
    create table public.reservas (
      id bigint primary key, sede_id bigint, sede text, cancha text, cancha_id bigint, fecha text, hora text, hora_inicio text, hora_fin text, duracion_minutos int,
      nombre text, telefono text, estado text, pago_estado text, precio int, moneda text, monto_pagado int, payment_provider text, deporte text, whatsapp text,
      user_id uuid, pricing_snapshot jsonb, mp_payment_id text, mp_preference_id text, stripe_payment_intent_id text, stripe_checkout_session_id text
    );

    create table public.sedes_mi_sede_settings (sede_id bigint primary key, revision int default 1, settings jsonb default '{}');
    create table public.notificaciones (id bigint generated always as identity primary key, user_id uuid, tipo text, titulo text, mensaje text, leida boolean, link text);
    create table public.club_reserva_operaciones_qa (
      operation_id uuid primary key, actor_id uuid, sede_id bigint, reserva_id bigint, action text, payload jsonb, result jsonb, created_at timestamptz default now()
    );
    create table public.sedes_operacion_auditoria (
      id bigint generated always as identity primary key,
      sede_id bigint, actor_user_id uuid, actor_name text, actor_role text, accion text, resumen text, revision integer, created_at timestamptz default clock_timestamp()
    );
  `);
  await db.query("insert into public.reservas(id,sede_id,nombre,estado,pago_estado,precio,user_id,fecha,hora) values(7,9,'Cliente','confirmada','pendiente',1000,$1,'2027-03-12','10:00')",[UUID_A]);
  const pool = { connect: async () => ({ query: (sql, params) => db.query(sql, params), release: () => {} }) };
  return { db, pool };
}

test('cancelar appends static club_reserva:cancelar audit with actor name; replay dedupes; audit failure rolls back', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 9)`, [UUID_A]);
  const store = createClubReservaActionsStore(pool, { env });
  const body = { action: 'cancelar', request_id: '00000000-0000-4000-8000-0000000000a1', expected_version: (await db.query(`select xmin::text as v from public.reservas where id=7`)).rows[0].v, motivo: 'Clima' };
  const res = await store.mutate({ actorId: UUID_A, sedeId: 9, reservaId: 7, body, actorName: 'Admin Club' });
  assert.equal(res.replayed, false);
  const audit = await db.query(`select accion, actor_name, actor_role, resumen from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].accion, 'club_reserva:cancelar');
  assert.equal(audit.rows[0].actor_name, 'Admin Club');
  assert.equal(audit.rows[0].actor_role, 'admin_club');
  assert.ok(!/Clima|Admin Club|club_reserva:cancelar|1000/.test(audit.rows[0].resumen), 'static summary');
  // replay -> no new audit
  const replay = await store.mutate({ actorId: UUID_A, sedeId: 9, reservaId: 7, body, actorName: 'Admin Club' });
  assert.equal(replay.replayed, true);
  assert.equal((await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`)).rows[0].n, 1, 'no duplicate audit on replay');
});

test('audit failure rolls back reservation state and receipt', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 9)`, [UUID_A]);
  await db.query(`drop table public.sedes_operacion_auditoria`);
  const store = createClubReservaActionsStore(pool, { env });
  const body = { action: 'cancelar', request_id: '00000000-0000-4000-8000-0000000000a2', expected_version: (await db.query(`select xmin::text as v from public.reservas where id=7`)).rows[0].v, motivo: 'Clima' };
  await assert.rejects(() => store.mutate({ actorId: UUID_A, sedeId: 9, reservaId: 7, body, actorName: 'Admin Club' }));
  assert.equal((await db.query(`select estado from public.reservas where id=7`)).rows[0].estado, 'confirmada', 'reservation rolled back');
  assert.equal((await db.query(`select count(*)::int as n from public.club_reserva_operaciones_qa`)).rows[0].n, 0, 'receipt rolled back');
});

test('flag-false (no env audit flag) original behavior with no audit', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 9)`, [UUID_A]);
  const store = createClubReservaActionsStore(pool, { env: { SEDE_OPERATION_AUDIT_ENABLED: 'false' } });
  const body = { action: 'cancelar', request_id: '00000000-0000-4000-8000-0000000000a3', expected_version: (await db.query(`select xmin::text as v from public.reservas where id=7`)).rows[0].v, motivo: 'Clima' };
  const res = await store.mutate({ actorId: UUID_A, sedeId: 9, reservaId: 7, body, actorName: 'Admin Club' });
  assert.equal(res.replayed, false);
  assert.equal((await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`)).rows[0].n, 0, 'no audit when flag false');
});

async function reservationSnapshot(db){const out={};for(const table of ['reservas','club_reserva_operaciones_qa','notificaciones','sedes_operacion_auditoria'])out[table]=(await db.query(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) as rows from public.${table} t`)).rows[0].rows;return out;}
async function denyReservationAudit(db){await db.exec("create function deny_reservation_audit() returns trigger language plpgsql as $$begin raise exception 'QA_RESERVATION_AUDIT_DENIED';end$$;create trigger deny_reservation_audit before insert on public.sedes_operacion_auditoria for each row execute function deny_reservation_audit();");}

test('manual paid-create preserves quote/payment result and same-request replay; audit failure rolls back complete new reservation',async(t)=>{
 const {db,pool}=await makeDb(t);await db.query("insert into public.user_roles values($1,'super_admin',null)",[UUID_A]);
 await db.exec(`alter table public.sedes add column cantidad_canchas integer default 1,add column moneda text default 'ARS';alter table public.canchas add column nombre text;insert into public.canchas values(11,9,1,'padbol','activa','Cancha QA');
 create sequence manual_audit_ids start 100;alter table public.reservas alter column id set default nextval('manual_audit_ids');alter table public.reservas add column email text,add column nivel text,add column precio_esperado integer;
 create table public.sedes_duraciones(id bigint,sede_id bigint,duracion_minutos integer,precio integer,activo boolean,deporte text);insert into public.sedes_duraciones values(1,9,60,1000,true,'padbol');
 create table public.franjas_precio(id bigint,sede_id bigint);create table public.surge_config(sede_id bigint);insert into public.sedes_mi_sede_settings values(9,1,'{"cobros_en_sede":{"activo":true,"medios":["efectivo"]}}');`);
 // Quote and external occupancy are explicit existing dependency boundaries;
 // actual store SQL/rows/payment state/idempotence/audit transaction execute.
 const store=createClubReservaManualStore({pool,db:{},env,courtBlocked:async()=>false,quotePrice:async()=>({total:1000,moneda:'ARS',pricing_snapshot:{deporte:'padbol',duracion_minutos:60}})});
 const body={request_id:'00000000-0000-4000-8000-0000000000b1',cancha_id:11,fecha:'2050-01-03',hora:'10:00',duracion_minutos:60,cliente:{tipo:'invitado',nombre:'QA Guest'},expected_total:1000,cobro:{estado:'pagada',medio:'efectivo'}};
 const first=await store.create(UUID_A,9,body,'SA QA');assert.equal(first.reserva.precio,1000);assert.equal(first.reserva.monto_pagado,1000);assert.equal(first.reserva.pago_estado,'pagado');assert.equal(first.recorded_payment_method,'efectivo');assert.equal((await store.create(UUID_A,9,body,'Other Name')).idempotent,true);
 assert.deepEqual((await db.query('select actor_name,actor_role,accion from public.sedes_operacion_auditoria')).rows,[{actor_name:'SA QA',actor_role:'super_admin',accion:'club_reserva:create'}]);
 await denyReservationAudit(db);const before=await reservationSnapshot(db);
 await assert.rejects(()=>store.create(UUID_A,9,{...body,request_id:'00000000-0000-4000-8000-0000000000b2',hora:'11:00'},'SA QA'),/QA_RESERVATION_AUDIT_DENIED/);assert.deepEqual(await reservationSnapshot(db),before);
});

test('QA audit flag preserves ordinary owner QR confirmation; staff QR audit/replay and rollback retain original attendance contract',async(t)=>{
 for(const staff of [false,true]){
  const {db,pool}=await makeDb(t);if(staff)await db.query("insert into public.user_roles values($1,'super_admin',null)",[UUID_A]);
  await db.exec("alter table public.sedes add column es_prueba boolean default true;alter table public.reservas add column qr_token text,add column checkin_realizado boolean default false,add column checkin_at timestamptz;update public.reservas set qr_token='synthetic-qa-reserva-token',fecha=(clock_timestamp() at time zone 'UTC')::date::text where id=7;");
  const store=createReservaCheckinStore(pool,{env});const token='synthetic-qa-reserva-token';
  const body={request_id:'00000000-0000-4000-8000-0000000000c1',expected_version:(await db.query('select xmin::text as v from public.reservas where id=7')).rows[0].v,expected_attendance_id:null};
  if(staff){await denyReservationAudit(db);const before=await reservationSnapshot(db);await assert.rejects(()=>store.confirm({actorId:UUID_A,token,body,actorName:'SA QA'}),e=>e.code==='CHECKIN_UNAVAILABLE');assert.deepEqual(await reservationSnapshot(db),before);await db.exec('drop trigger deny_reservation_audit on public.sedes_operacion_auditoria');}
  const first=await store.confirm({actorId:UUID_A,token,body,actorName:staff?'SA QA':'Owner QA'});assert.equal(first.replayed,false);assert.equal(first.result.attendance.came,true);
  assert.equal((await store.confirm({actorId:UUID_A,token,body,actorName:'Changed Name'})).replayed,true);
  const audit=(await db.query('select actor_name,actor_role,accion,resumen from public.sedes_operacion_auditoria')).rows;
  assert.equal(audit.length,staff?1:0);if(staff){assert.equal(audit[0].actor_name,'SA QA');assert.equal(audit[0].accion,'club_reserva:asistencia');assert.ok(!audit[0].resumen.includes(token));}
  assert.equal((await db.query('select count(*)::int n from public.club_reserva_operaciones_qa')).rows[0].n,1);
 }
});
