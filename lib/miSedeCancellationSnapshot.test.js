import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';

test('snapshot hardening refuses a missing dependency at migration time', async () => {
  const db = new PGlite();
  try {
    const sql = await readFile(new URL('../sql/20261214014000_reserva_cancellation_policy_snapshot_hardening.sql', import.meta.url), 'utf8');
    await assert.rejects(db.exec(sql), /Apply Mi Sede settings/);
  } finally { await db.close(); }
});

test('snapshot hardening refuses tables without the required snapshot column', async () => {
  const db = new PGlite();
  try {
    await db.exec('create table public.sedes_mi_sede_settings(id int);create table public.reservas(id int);');
    const sql = await readFile(new URL('../sql/20261214014000_reserva_cancellation_policy_snapshot_hardening.sql', import.meta.url), 'utf8');
    await assert.rejects(db.exec(sql), /Apply Mi Sede settings/);
  } finally { await db.close(); }
});

test('real SQL generates immutable booking conditions and preserves historical reservations', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon;create role authenticated;create role service_role;
      create table sedes(id bigint primary key,nombre text);insert into sedes values(4,'QA venue');
      create table reservas(id bigint primary key,sede_id bigint,sede text,precio integer,estado text);
      insert into reservas values(1,4,'QA venue',0,'confirmada');`);
    for (const file of ['20261214003500_mi_sede_settings.sql', '20261214012000_reserva_cancellation_policy_snapshot.sql', '20261214014000_reserva_cancellation_policy_snapshot_hardening.sql']) {
      await db.exec(await readFile(new URL('../sql/' + file, import.meta.url), 'utf8'));
    }
    assert.equal((await db.query('select cancellation_policy_snapshot from reservas where id=1')).rows[0].cancellation_policy_snapshot, null);
    await db.exec("insert into reservas(id,sede_id,sede) values(2,4,'QA venue')");
    assert.deepEqual((await db.query('select cancellation_policy_snapshot from reservas where id=2')).rows[0].cancellation_policy_snapshot, { version: 1, settings_revision: 0, cancelacion: null });
    await db.query('insert into sedes_mi_sede_settings(sede_id,revision,settings,updated_by) values(4,1,$1,$2)', [JSON.stringify({ cancelacion: { activo: true, horas: 12 } }), '00000000-0000-4000-8000-000000000001']);
    await db.exec(`grant select,insert,update on reservas to authenticated;set role authenticated;
      insert into reservas(id,sede_id,sede,cancellation_policy_snapshot) values(3,4,'QA venue','{"version":1,"settings_revision":999,"cancelacion":{"activo":true,"horas":0}}');reset role;`);
    const before = (await db.query('select cancellation_policy_snapshot from reservas where id=3')).rows[0].cancellation_policy_snapshot;
    assert.deepEqual(before, { version: 1, settings_revision: 1, cancelacion: { activo: true, horas: 12 } });
    await db.query('update sedes_mi_sede_settings set revision=2,settings=$1 where sede_id=4', [JSON.stringify({ cancelacion: { activo: true, horas: 2 } })]);
    await db.exec("insert into reservas(id,sede_id,sede) values(4,4,'QA venue');update reservas set estado='cancelada' where id=3");
    assert.deepEqual((await db.query('select cancellation_policy_snapshot from reservas where id=3')).rows[0].cancellation_policy_snapshot, before);
    assert.equal((await db.query('select cancellation_policy_snapshot from reservas where id=4')).rows[0].cancellation_policy_snapshot.cancelacion.horas, 2);
    await assert.rejects(db.query("update reservas set cancellation_policy_snapshot=null where id=3"), /immutable/);
    await db.exec('set role authenticated');
    await assert.rejects(db.query("update reservas set cancellation_policy_snapshot='{}' where id=3"), /immutable/);
    await db.exec('reset role');
    await db.exec("insert into reservas(id,sede) values(6,'QA venue')");
    assert.equal((await db.query('select cancellation_policy_snapshot from reservas where id=6')).rows[0].cancellation_policy_snapshot.cancelacion.horas, 2);
    await db.exec("insert into reservas(id,sede_id,sede) values(12,4,'Other venue name')");
    assert.equal((await db.query('select sede from reservas where id=12')).rows[0].sede, 'QA venue');
    await db.exec("insert into sedes values(5,'QA venue')");
    for (const sql of ["insert into reservas(id,sede) values(7,'QA venue')", "insert into reservas(id,sede) values(8,'Missing venue')", "insert into reservas(id,sede_id) values(9,999)", "insert into reservas(id) values(10)"]) {
      await assert.rejects(db.query(sql), /venue/i);
    }
    await db.exec(`create role snapshot_owner;grant usage,create on schema public to snapshot_owner;
      grant select,update on sedes,sedes_mi_sede_settings to snapshot_owner;
      alter function public.reserva_capture_cancellation_policy() owner to snapshot_owner;set role authenticated;`);
    await assert.rejects(db.query("insert into reservas(id,sede_id,sede) values(11,4,'QA venue')"), /row-level security/i);
    await db.exec('reset role;alter function public.reserva_capture_cancellation_policy() owner to postgres;');
    await db.query('update sedes_mi_sede_settings set settings=$1 where sede_id=4', [JSON.stringify({ cancelacion: { activo: true, horas: 'invalid' } })]);
    await assert.rejects(db.query("insert into reservas(id,sede_id,sede) values(5,4,'QA venue')"), /unavailable/);
    assert.equal((await db.query('select count(*)::int as n from reservas where id=5')).rows[0].n, 0);
  } finally { await db.close(); }
});
