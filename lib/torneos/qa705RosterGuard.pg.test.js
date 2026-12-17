import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const baseline = readFileSync(new URL('./fixtures/qa705_roster_guard_baseline.sql', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../../sql/migrations/20261217190000_qa705_roster_guard_canceled_reentry.sql', import.meta.url), 'utf8');
const rollback = readFileSync(new URL('../../sql/rollback/20261217190000_qa705_roster_guard_canceled_reentry.rollback.sql', import.meta.url), 'utf8');
const actor = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const participant = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const guest = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

async function dbWithBaseline() {
  const db = new PGlite();
  await db.exec(`
    create table public.torneos(id bigint primary key);
    create table public.torneo_participantes(id uuid primary key, torneo_id bigint);
    create table public.equipos(id bigint primary key, torneo_id bigint, jugadores jsonb, cancelado_at timestamptz);
    create table public.torneo_participante_equipos(torneo_id bigint, participante_id uuid, equipo_id bigint, cuenta_user_id uuid);
  `);
  await db.exec(baseline);
  await db.query('insert into public.torneos values(36)');
  await db.query('insert into public.torneo_participantes(id,torneo_id) values($1,36)', [participant]);
  return db;
}

async function rejectsDuplicate(db, id, players) {
  await assert.rejects(
    () => db.query('insert into public.equipos(id,torneo_id,jugadores) values($1,36,$2::jsonb)', [id, JSON.stringify(players)]),
    error => String(error?.message || '').includes('Participant belongs to another team') || String(error?.message || '').includes('Linked account belongs to another registered team'),
  );
}

test('QA705 real roster guard: active duplicate rejected, canceled team allows reentry, history intact', async () => {
  const db = await dbWithBaseline();
  try {
    await db.query('insert into public.equipos(id,torneo_id,jugadores) values(1,36,$1::jsonb)', [JSON.stringify([{ id: actor, user_id: actor, nombre: 'Ana', estado: 'confirmado' }])]);
    await db.query('insert into public.torneo_participante_equipos(torneo_id,participante_id,equipo_id,cuenta_user_id) values(36,$1,1,$2)', [participant, actor]);

    await rejectsDuplicate(db, 2, [{ id: actor, user_id: actor, nombre: 'Ana', estado: 'confirmado' }]);

    await db.query("update public.equipos set cancelado_at=now() where id=1");
    const before = (await db.query('select jugadores,cancelado_at from public.equipos where id=1')).rows[0];
    assert.ok(before.cancelado_at);
    assert.equal(before.jugadores.length, 1);
    assert.equal(before.jugadores[0].id, actor);

    await rejectsDuplicate(db, 3, [{ id: actor, user_id: actor, nombre: 'Ana', estado: 'confirmado' }]);

    await db.exec(migration);
    await db.query('insert into public.equipos(id,torneo_id,jugadores) values(3,36,$1::jsonb)', [JSON.stringify([{ id: actor, user_id: actor, nombre: 'Ana', estado: 'confirmado' }])]);
    const history = (await db.query('select jugadores,cancelado_at from public.equipos where id=1')).rows[0];
    const active = (await db.query('select jugadores,cancelado_at from public.equipos where id=3')).rows[0];
    assert.deepEqual(history.jugadores, before.jugadores);
    assert.ok(history.cancelado_at);
    assert.deepEqual(active.jugadores, before.jugadores);
    assert.equal(active.cancelado_at, null);

    await rejectsDuplicate(db, 4, [{ id: actor, user_id: actor, nombre: 'Ana', estado: 'confirmado' }]);
  } finally { await db.close(); }
});

test('QA705 real roster guard: active linked-account relation still blocks after correction', async () => {
  const db = await dbWithBaseline();
  try {
    await db.query("insert into public.equipos(id,torneo_id,jugadores) values(1,36,$1::jsonb)", [JSON.stringify([{ participante_id: guest, nombre: 'Invitado' }])]);
    await db.query('insert into public.torneo_participante_equipos(torneo_id,participante_id,equipo_id,cuenta_user_id) values(36,$1,1,$2)', [participant, actor]);
    await db.exec(migration);
    await assert.rejects(
      () => db.query('insert into public.equipos(id,torneo_id,jugadores) values(2,36,$1::jsonb)', [JSON.stringify([{ id: actor, user_id: actor, nombre: 'Ana', estado: 'confirmado' }])]),
      error => String(error?.message || '').includes('Linked account belongs to another registered team'),
    );
  } finally { await db.close(); }
});

test('QA705 rollback restores the baseline roster guard behavior', async () => {
  const db = await dbWithBaseline();
  try {
    await db.query('insert into public.equipos(id,torneo_id,jugadores) values(1,36,$1::jsonb)', [JSON.stringify([{ id: actor, user_id: actor, nombre: 'Ana', estado: 'confirmado' }])]);
    await db.query("update public.equipos set cancelado_at=now() where id=1");
    await db.exec(migration);
    await db.query('insert into public.equipos(id,torneo_id,jugadores) values(2,36,$1::jsonb)', [JSON.stringify([{ id: actor, user_id: actor, nombre: 'Ana', estado: 'confirmado' }])]);
    await db.query("update public.equipos set cancelado_at=now() where id=2");
    await db.exec(rollback);
    await rejectsDuplicate(db, 3, [{ id: actor, user_id: actor, nombre: 'Ana', estado: 'confirmado' }]);
  } finally { await db.close(); }
});
