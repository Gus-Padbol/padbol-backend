import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { readMiSedeSettings, saveMiSedeSettings, miSedeSettingsEnabled } from './miSedeSettingsStore.js';
import { PRODUCTION_IDENTITY } from './playerSedeProductionGate.js';

const actor = '00000000-0000-4000-8000-000000000001';
const env = { BACKEND_RUNTIME_MODE: 'staging', ALTA_SEDE_ENABLED: 'true' };
const patch = { expected_revision: 0, cancelacion: { activo: true, horas: 2 } };
async function fixture(fn) {
  const db = new PGlite();
  try {
    await db.exec(`create role anon;create role authenticated;create role service_role;
      create table public.sedes(id bigint primary key,alta_estado text,provisoria_hasta timestamptz,tipo_sede text,licencia_activa boolean);
      create table public.user_roles(user_id uuid primary key,role text,sede_id bigint);
      insert into sedes values(4,'provisoria',clock_timestamp()+interval '1 day','reservable',false),(5,null,null,null,null);
      insert into user_roles values('${actor}','admin_club',4);`);
    await db.exec(await readFile(new URL('../sql/20261214003500_mi_sede_settings.sql', import.meta.url), 'utf8'));
    let releases = 0;
    const pool = { connect: async () => ({ query: (...args) => db.query(...args), release: () => releases++ }) };
    await fn(db, pool, () => releases);
  } finally { await db.close(); }
}
test('settings flag is restricted to the exact QA target', () => {
  const enabled = { MI_SEDE_SETTINGS_ENABLED: 'true', BACKEND_RUNTIME_MODE: 'staging', STAGING_SUPABASE_PROJECT_REF: 'vxikhdulhuvghfqeutnp', SUPABASE_URL: 'https://vxikhdulhuvghfqeutnp.supabase.co', RENDER_SERVICE_ID: 'srv-dahbs0dbedkc73a0kf4g' };
  assert.equal(miSedeSettingsEnabled(enabled), true);
  for (const key of Object.keys(enabled)) assert.equal(miSedeSettingsEnabled({ ...enabled, [key]: 'other' }), false);
  assert.equal(miSedeSettingsEnabled({}), false);
});
test('real SQL saves a revision, preserves untouched groups and rejects stale writes', async () => fixture(async (db, pool, releases) => {
  assert.deepEqual(await readMiSedeSettings(db, 4), { sede_id: 4, revision: 0, configured: false, settings: {} });
  const saved = await saveMiSedeSettings(pool, { sedeId: 4, actorId: actor, patch, env });
  assert.equal(saved.revision, 1);
  assert.deepEqual(saved.settings, { cancelacion: patch.cancelacion });
  await assert.rejects(saveMiSedeSettings(pool, { sedeId: 4, actorId: actor, patch, env }), { code: 'MI_SEDE_SETTINGS_REVISION_CONFLICT' });
  const pico = { activo: true, desde: '18:00', hasta: '22:00', precios: { padbol: { 30: 0 } } };
  await saveMiSedeSettings(pool, { sedeId: 4, actorId: actor, patch: { expected_revision: 1, pico }, env });
  assert.deepEqual((await readMiSedeSettings(db, 4)).settings, { cancelacion: patch.cancelacion, pico });
  assert.equal(releases(), 3);
}));
test('fresh persisted role and lifecycle checks prevent writes after revocation/expiry', async () => fixture(async (db, pool) => {
  for (const role of ['jugador', 'admin_sede', 'editor_contenido']) {
    await db.query('update user_roles set role=$1 where user_id=$2', [role, actor]);
    await assert.rejects(saveMiSedeSettings(pool, { sedeId: 4, actorId: actor, patch, env }), { status: 403 });
  }
  await db.exec("update user_roles set role='admin_club',sede_id=5");
  await assert.rejects(saveMiSedeSettings(pool, { sedeId: 4, actorId: actor, patch, env }), { status: 403 });
  await db.exec("update user_roles set sede_id=4;update sedes set provisoria_hasta=clock_timestamp()-interval '1 second' where id=4");
  await assert.rejects(saveMiSedeSettings(pool, { sedeId: 4, actorId: actor, patch, env }), { code: 'VENUE_OWNED_ALTA_UNAVAILABLE' });
  assert.equal((await readMiSedeSettings(db, 4)).configured, false);
}));
test('database failure rolls back without advancing the stored revision', async () => fixture(async (db, pool) => {
  await saveMiSedeSettings(pool, { sedeId: 4, actorId: actor, patch, env });
  await db.exec("create function fail_settings() returns trigger language plpgsql as $$begin raise exception 'failure';end$$;create trigger fail_settings before update on sedes_mi_sede_settings for each row execute function fail_settings();");
  await assert.rejects(saveMiSedeSettings(pool, { sedeId: 4, actorId: actor, patch: { expected_revision: 1, cancelacion: { activo: false, horas: 12 } }, env }));
  assert.equal((await readMiSedeSettings(db, 4)).revision, 1);
  assert.deepEqual((await readMiSedeSettings(db, 4)).settings.cancelacion, patch.cancelacion);
}));
test('anonymous and authenticated database roles cannot bypass the API', async () => fixture(async db => {
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`);
    await assert.rejects(db.query('select * from public.sedes_mi_sede_settings'), /permission denied/);
    await db.exec('reset role');
  }
}));

test('QA741 manual pin is revision-checked, requires the confirmed profile, and preserves other groups',async()=>fixture(async(db,pool)=>{
 const qa={...env,STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g',RENDER_EXTERNAL_URL:'https://padbol-backend-qa.onrender.com',RENDER_GIT_COMMIT:'a'.repeat(40)};
 await db.exec('alter table sedes add column latitud numeric;alter table sedes add column longitud numeric;update sedes set latitud=-34.92,longitud=-57.95 where id=4');
 await saveMiSedeSettings(pool,{sedeId:4,actorId:actor,patch,env});
 const point={latitud:-34.92,longitud:-57.95,indicaciones:'Entrada QA'};
 const pinPatch={expected_revision:1,ubicacion_manual:point};
 await assert.rejects(saveMiSedeSettings(pool,{sedeId:4,actorId:actor,patch:pinPatch,env:{...qa,BACKEND_RUNTIME_MODE:'production'}}),{status:404});
 await assert.rejects(saveMiSedeSettings(pool,{sedeId:4,actorId:actor,patch:pinPatch,env:{...qa,RENDER_SERVICE_ID:'other'}}),{code:'QA_RUNTIME_UNAVAILABLE'});
 await assert.rejects(saveMiSedeSettings(pool,{sedeId:4,actorId:actor,patch:{...pinPatch,ubicacion_manual:{...point,latitud:1}},env:qa}),{code:'LOCATION_PROFILE_UNCONFIRMED'});
 const saved=await saveMiSedeSettings(pool,{sedeId:4,actorId:actor,patch:pinPatch,env:qa});
 assert.deepEqual(saved.settings,{cancelacion:patch.cancelacion,ubicacion_manual:point});assert.equal(saved.revision,2);
 await assert.rejects(saveMiSedeSettings(pool,{sedeId:4,actorId:actor,patch:pinPatch,env:qa}),{code:'MI_SEDE_SETTINGS_REVISION_CONFLICT'});
 await saveMiSedeSettings(pool,{sedeId:4,actorId:actor,patch:{expected_revision:2,ubicacion_manual:null},env:qa});
 assert.deepEqual((await readMiSedeSettings(db,4)).settings,{cancelacion:patch.cancelacion,ubicacion_manual:null});
 await db.exec("update sedes set provisoria_hasta=clock_timestamp()-interval '1 second' where id=4");
 await assert.rejects(saveMiSedeSettings(pool,{sedeId:4,actorId:actor,patch:{expected_revision:3,ubicacion_manual:null},env:qa}),{code:'VENUE_OWNED_ALTA_UNAVAILABLE'});
}));

const prod={
  BACKEND_RUNTIME_MODE:'production',
  PLAYER_SEDE_PRODUCTION_ENABLED:'true',
  SUPABASE_URL:`https://${PRODUCTION_IDENTITY.project_ref}.supabase.co`,
  RENDER_SERVICE_ID:PRODUCTION_IDENTITY.service_id,
  RENDER_EXTERNAL_URL:PRODUCTION_IDENTITY.api_origin,
  RENDER_GIT_COMMIT:'c'.repeat(40),
};
test('production gate admits MiSede settings and manual pin with fixed production identity', async()=>fixture(async(db,pool)=>{
  assert.equal(miSedeSettingsEnabled(prod),true);
  await db.exec('alter table sedes add column latitud numeric;alter table sedes add column longitud numeric;update sedes set latitud=-34.92,longitud=-57.95 where id=4');
  await saveMiSedeSettings(pool,{sedeId:4,actorId:actor,patch,env:prod});
  const point={latitud:-34.92,longitud:-57.95,indicaciones:'Acceso producción'};
  const pinPatch={expected_revision:1,ubicacion_manual:point};
  const saved=await saveMiSedeSettings(pool,{sedeId:4,actorId:actor,patch:pinPatch,env:prod});
  assert.equal(saved.revision,2);assert.deepEqual(saved.settings,{cancelacion:patch.cancelacion,ubicacion_manual:point});
  await assert.rejects(saveMiSedeSettings(pool,{sedeId:4,actorId:actor,patch:{expected_revision:2,ubicacion_manual:{...point,latitud:1}},env:prod}),{code:'LOCATION_PROFILE_UNCONFIRMED'});
  await assert.rejects(saveMiSedeSettings(pool,{sedeId:4,actorId:actor,patch:{expected_revision:2,ubicacion_manual:null},env:{...prod,PLAYER_SEDE_PRODUCTION_ENABLED:'false'}}),{code:'NOT_FOUND'});
  await assert.rejects(saveMiSedeSettings(pool,{sedeId:4,actorId:actor,patch:{expected_revision:2,ubicacion_manual:null},env:{...prod,SUPABASE_URL:'https://otherproject123456.supabase.co'}}),{code:'NOT_FOUND'});
}));

test('production preserves historical NULL lifecycle and rejects fresh revoked venue state', async()=>{
  const db = new PGlite();
  try {
    await db.exec(`create role anon;create role authenticated;create role service_role;
      create table public.sedes(id bigint primary key,tipo_sede text,licencia_activa boolean,alta_estado text,provisoria_hasta timestamptz);
      create table public.user_roles(user_id uuid primary key,role text,sede_id bigint);
      insert into sedes(id,tipo_sede,licencia_activa) values(4,'reservable',true);
      insert into user_roles values('${actor}','admin_club',4);`);
    await db.exec(await readFile(new URL('../sql/20261214003500_mi_sede_settings.sql', import.meta.url), 'utf8'));
    const pool = { connect: async () => ({ query: (...args) => db.query(...args), release: () => {} }) };
    const saved = await saveMiSedeSettings(pool, { sedeId: 4, actorId: actor, patch, env: prod });
    assert.equal(saved.revision, 1);
    assert.deepEqual(saved.settings, { cancelacion: patch.cancelacion });
    const columns = (await db.query("select column_name from information_schema.columns where table_schema='public' and table_name='sedes' order by ordinal_position")).rows.map(r=>r.column_name);
    assert.deepEqual(columns, ['id','tipo_sede','licencia_activa','alta_estado','provisoria_hasta']);
    assert.deepEqual((await db.query('select alta_estado,provisoria_hasta from sedes where id=4')).rows[0], {alta_estado:null,provisoria_hasta:null});
    await db.exec("update sedes set alta_estado='revocada' where id=4");
    await assert.rejects(saveMiSedeSettings(pool, {sedeId:4,actorId:actor,patch:{expected_revision:1,cancelacion:patch.cancelacion},env:prod}), {code:'VENUE_OWNED_ALTA_UNAVAILABLE'});
    assert.equal((await readMiSedeSettings(db,4)).revision,1);
  } finally { await db.close(); }
});
