import {mountSedesProfileRoutes} from '../routes/sedesProfile.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { updateSedeProfileAudited } from './sedeProfileAuditStore.js';
import { sedeOperationAuditEnabled, auditSummary } from './sedeOperationAudit.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

async function makeDb(t) {
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    create table public.sedes (
      id bigint primary key,
      nombre text, direccion text, ciudad text, provincia text, pais text,
      telefono text, email_contacto text, horario_apertura text, horario_cierre text,
      moneda text, metodo_pago text, pago_manual_instrucciones text,
      instagram text, facebook text, tiktok text, twitter text, youtube text, website text,
      color_fondo_logo text, color_hero_primario text, color_hero_secundario text, color_borde_hero text,
      amenities jsonb, descripcion text, slogan text, historia text,
      fotos_destacadas jsonb, fotos_urls jsonb, foto_portada text, latitud numeric, longitud numeric,
      precio_60min int, precio_90min int, precio_120min int, precio_turno int,
      surge_activo boolean, surge_precio_minimo int, surge_precio_maximo int,
      mp_access_token text, mp_public_key text, stripe_account_id text,
      alta_estado text, provisoria_hasta text, tipo_sede text, licencia_activa boolean
    );
    insert into public.sedes (id, nombre, ciudad, pais, alta_estado, tipo_sede, licencia_activa)
      values (4, 'Club QA', 'La Plata', 'Argentina', 'habilitada', 'reservable', true);
    create table public.user_roles (user_id uuid, role text, sede_id bigint);
    create table public.sedes_operacion_auditoria (
      id bigint generated always as identity primary key,
      sede_id bigint, actor_user_id uuid, actor_name text, actor_role text, accion text, resumen text, revision integer, created_at timestamptz default clock_timestamp()
    );
  `);
  const pool = {
    connect: async (t) => {
      let open = true;
      const client = {
        query: (sql, params) => db.query(sql, params),
        release: () => { open = false; },
      };
      return client;
    },
  };
  return { db, pool };
}

const env={BACKEND_RUNTIME_MODE:'staging',SEDE_OPERATION_AUDIT_ENABLED:'true',ALTA_SEDE_ENABLED:'true',OUTBOUND_DELIVERY_ENABLED:'false',BACKGROUND_JOBS_ENABLED:'false',PUSH_SEND_ENABLED:'false',RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g',RENDER_EXTERNAL_URL:'https://padbol-backend-qa.onrender.com',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',RENDER_GIT_COMMIT:'0'.repeat(40)};

test('successful profile update records actual actor + action, never raw contact values', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 4)`, [UUID_A]);
  const res = await updateSedeProfileAudited(pool, { sedeId: 4, actorId: UUID_A, actorName: 'Admin Club', patch: { nombre: 'Club QA Renovado', telefono: '+549000', email_contacto: 'contacto@x.invalid' }, env });
  assert.equal(res.noOp, false);
  assert.deepEqual(res.changedKeys.sort(), ['email_contacto', 'nombre', 'telefono']);
  const audit = await db.query(`select accion, actor_name, actor_role, resumen from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].accion, 'sede_profile:update');
  assert.equal(audit.rows[0].actor_name, 'Admin Club');
  assert.equal(audit.rows[0].actor_role, 'admin_club');
  assert.ok(!/\+549000|contacto@/.test(audit.rows[0].resumen), 'no raw contact values in history');
  assert.ok(/Nombre/.test(audit.rows[0].resumen) && /Email de contacto/.test(audit.rows[0].resumen));
  const row = await db.query(`select nombre, telefono, email_contacto from public.sedes where id=4`);
  assert.equal(row.rows[0].nombre, 'Club QA Renovado');
});

test('no-op patch writes nothing and records no history', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 4)`, [UUID_A]);
  const res = await updateSedeProfileAudited(pool, { sedeId: 4, actorId: UUID_A, actorName: 'Admin', patch: { nombre: 'Club QA' }, env });
  assert.equal(res.noOp, true);
  assert.deepEqual(res.changedKeys, []);
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0);
});

test('foreign/non-admin/revoked-lifecycle grant is denied with no history', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'admin_club', 9)`, [UUID_B]);
  await assert.rejects(() => updateSedeProfileAudited(pool, { sedeId: 4, actorId: UUID_B, actorName: 'Foreign', patch: { nombre: 'X' }, env }), /PROFILE_FORBIDDEN/);
  const audit = await db.query(`select count(*)::int as n from public.sedes_operacion_auditoria`);
  assert.equal(audit.rows[0].n, 0);
});

test('audit insert failure rolls the actual profile update back (no COMMIT)', async (t) => {
  const { db, pool } = await makeDb(t);
  await db.query(`insert into public.user_roles (user_id, role, sede_id) values ($1, 'super_admin', null)`, [UUID_A]);
  await db.query(`drop table public.sedes_operacion_auditoria`); // force audit insert failure
  await assert.rejects(() => updateSedeProfileAudited(pool, { sedeId: 4, actorId: UUID_A, actorName: 'SA', patch: { nombre: 'No debe persistir' }, env }));
  const row = await db.query(`select nombre from public.sedes where id=4`);
  assert.equal(row.rows[0].nombre, 'Club QA', 'update rolled back');
});

test('flag false keeps old route behavior (no pgPool dependency required)', () => {
  assert.equal(sedeOperationAuditEnabled({ BACKEND_RUNTIME_MODE: 'staging', SEDE_OPERATION_AUDIT_ENABLED: 'false' }), false);
  assert.equal(sedeOperationAuditEnabled({ SEDE_OPERATION_AUDIT_ENABLED: 'true', BACKEND_RUNTIME_MODE: 'production', RENDER_SERVICE_ID: 'not-qa' }), false);
});

test('auditSummary localizes the profile action with allowlisted labels only', () => {
  const summary = auditSummary('sede_profile:update', ['nombre', 'secret_field', 'telefono']);
  assert.equal(summary, 'Perfil de la sede actualizado: Nombre, Teléfono');
  assert.ok(!summary.includes('secret_field'));
});

test('real JSONB arrays persist and semantic numeric no-op does not create a second event',async t=>{
 const {db,pool}=await makeDb(t);await db.query("insert into public.user_roles(user_id,role,sede_id) values($1,'super_admin',null)",[UUID_A]);
 await db.exec('alter table public.sedes alter column precio_turno type numeric;');
 await updateSedeProfileAudited(pool,{sedeId:4,actorId:UUID_A,actorName:'SA',patch:{amenities:['parking'],fotos_urls:['https://example.invalid/photo.jpg'],precio_turno:25},env});
 const row=(await db.query('select amenities,fotos_urls,precio_turno from public.sedes where id=4')).rows[0];assert.deepEqual(row.amenities,['parking']);assert.deepEqual(row.fotos_urls,['https://example.invalid/photo.jpg']);
 const noOp=await updateSedeProfileAudited(pool,{sedeId:4,actorId:UUID_A,actorName:'SA',patch:{amenities:['parking'],precio_turno:25},env});assert.equal(noOp.noOp,true);assert.equal((await db.query('select count(*)::int n from public.sedes_operacion_auditoria')).rows[0].n,1);
});
test('actual locked authority rejects absent/ambiguous/revoked grants and SA-only data after downgrade',async t=>{
 const {db,pool}=await makeDb(t);const input={sedeId:4,actorId:UUID_A,actorName:'SA',patch:{nombre:'Never'},env};
 await assert.rejects(()=>updateSedeProfileAudited(pool,input),{code:'PROFILE_FORBIDDEN'});
 await db.query("insert into public.user_roles(user_id,role,sede_id) values($1,'admin_club',4)",[UUID_A]);
 await assert.rejects(()=>updateSedeProfileAudited(pool,{...input,patch:{mp_access_token:'NEVER_EXPOSE'}}),{code:'PROFILE_SENSITIVE_FORBIDDEN'});
 await db.exec("update public.sedes set alta_estado='provisoria',provisoria_hasta='2000-01-01T00:00:00Z'");await assert.rejects(()=>updateSedeProfileAudited(pool,input),{code:'VENUE_OWNED_ALTA_UNAVAILABLE'});
 await db.query("insert into public.user_roles(user_id,role,sede_id) values($1,'super_admin',null)",[UUID_A]);await assert.rejects(()=>updateSedeProfileAudited(pool,input),{code:'PROFILE_FORBIDDEN'});
 assert.equal((await db.query('select nombre,mp_access_token from public.sedes where id=4')).rows[0].nombre,'Club QA');assert.equal((await db.query('select count(*)::int n from public.sedes_operacion_auditoria')).rows[0].n,0);
});
test('mixed QA identity and disabled helper fail before leasing or writing',async()=>{
 let connects=0;const pool={connect:async()=>{connects++;throw Error('must not lease')}};const input={sedeId:4,actorId:UUID_A,patch:{nombre:'No'},env:{...env,SUPABASE_URL:'https://not-qa.invalid'}};
 await assert.rejects(()=>updateSedeProfileAudited(pool,input),{code:'QA_RUNTIME_UNAVAILABLE'});await assert.rejects(()=>updateSedeProfileAudited(pool,{...input,env:{...env,SEDE_OPERATION_AUDIT_ENABLED:'false'}}),{code:'AUDIT_DISABLED'});assert.equal(connects,0);
});
function routeFixture({db,pool,enabled=true,httpRole='super_admin',beforeLease}={}){
 const handlers=new Map();let legacyWrites=0;const app=Object.fromEntries(['get','post','patch'].map(method=>[method,(path,fn)=>handlers.set(method+' '+path,fn)]));
 const supabaseAdmin={from:table=>{assert.equal(table,'sedes');let patch=null;const query={select:()=>query,eq:()=>query,update:value=>{patch=value;return query;},limit:async()=>{
  if(patch){legacyWrites++;assert.deepEqual(Object.keys(patch),['nombre']);await db.query('update public.sedes set nombre=$1 where id=4',[patch.nombre]);}
  return {data:(await db.query('select * from public.sedes where id=4')).rows,error:null};
 }};return query;}};
 const wrapped=pool?{connect:async()=>{await beforeLease?.();return pool.connect();}}:undefined;
 mountSedesProfileRoutes(app,{supabaseAdmin,supabase:supabaseAdmin,pgPool:wrapped,env:{...env,SEDE_OPERATION_AUDIT_ENABLED:enabled?'true':'false'},getAuthenticatedUser:async()=>({user:{id:UUID_A,user_metadata:{full_name:'Verified Public Name'}}}),fetchUserRoleRowForAuthUser:async()=>({role:httpRole,sede_id:httpRole==='admin_club'?4:null})});
 return {run:async(body={nombre:'New'})=>{const res={code:200,status(v){this.code=v;return this},json(v){this.body=v;return this}};await handlers.get('patch /api/sedes/:id')({params:{id:'4'},body,headers:{}},res);return res;},writes:()=>legacyWrites};
}
test('actual mounted PATCH commits one audit, retains public DTO and leaves flag-false original path intact',async t=>{
 const {db,pool}=await makeDb(t);await db.query("insert into public.user_roles(user_id,role,sede_id) values($1,'super_admin',null)",[UUID_A]);
 const audited=routeFixture({db,pool});let res=await audited.run();assert.equal(res.code,200);assert.equal(res.body.sede.nombre,'New');assert.equal(audited.writes(),0);assert.equal((await db.query('select actor_name from public.sedes_operacion_auditoria')).rows[0].actor_name,'Verified Public Name');
 const legacy=routeFixture({db,enabled:false});res=await legacy.run({nombre:'Legacy'});assert.equal(res.code,200);assert.equal(legacy.writes(),1);assert.equal((await db.query('select count(*)::int n from public.sedes_operacion_auditoria')).rows[0].n,1);assert.ok(!JSON.stringify(res.body).includes('mp_access_token'));
});
test('actual mounted PATCH fails closed for missing pool, audit failure and a grant revoked after HTTP auth',async t=>{
 const {db,pool}=await makeDb(t);await db.query("insert into public.user_roles(user_id,role,sede_id) values($1,'super_admin',null)",[UUID_A]);
 let fixture=routeFixture({db});let res=await fixture.run();assert.equal(res.code,503);assert.equal(fixture.writes(),0);assert.equal((await db.query('select nombre from public.sedes where id=4')).rows[0].nombre,'Club QA');
 await db.exec("create function public.reject_audit() returns trigger language plpgsql as $$begin raise exception 'audit unavailable';end$$;create trigger reject_audit before insert on public.sedes_operacion_auditoria for each row execute function public.reject_audit();");
 fixture=routeFixture({db,pool});res=await fixture.run();assert.equal(res.code,500);assert.equal(fixture.writes(),0);assert.equal((await db.query('select nombre from public.sedes where id=4')).rows[0].nombre,'Club QA');
 fixture=routeFixture({db,pool,beforeLease:()=>db.query('delete from public.user_roles where user_id=$1',[UUID_A])});res=await fixture.run();assert.equal(res.code,403);assert.equal(fixture.writes(),0);assert.equal((await db.query('select count(*)::int n from public.sedes_operacion_auditoria')).rows[0].n,0);
});
