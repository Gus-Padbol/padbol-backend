import {readFile} from 'node:fs/promises';
import {saveMiSedeSettings} from './miSedeSettingsStore.js';
import {mountSedeMiSedeHorarioRoutes} from '../routes/sedeMiSedeHorario.js';
const auditSql=await readFile(new URL('../sql/sede_operation_audit.proposed.sql',import.meta.url),'utf8');
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import {
  boundedPublicName, auditActor, auditSummary, appendSedeOperationAudit,
  readSedeOperationAudit, sedeOperationAuditEnabled, AUDIT_KEY_LABELS,
} from './sedeOperationAudit.js';

const UUID = '11111111-1111-4111-8111-111111111111';

const QA_ENV={BACKEND_RUNTIME_MODE:'staging',SEDE_OPERATION_AUDIT_ENABLED:'true',ALTA_SEDE_ENABLED:'true',MI_SEDE_SETTINGS_ENABLED:'true',RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g',RENDER_EXTERNAL_URL:'https://padbol-backend-qa.onrender.com',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',RENDER_GIT_COMMIT:'a'.repeat(40)};
test('audit is explicit and bound to exact QA target; a mixed staging profile fails before writes',()=>{
 assert.equal(sedeOperationAuditEnabled(QA_ENV),true);assert.equal(sedeOperationAuditEnabled({...QA_ENV,SEDE_OPERATION_AUDIT_ENABLED:'false'}),false);assert.equal(sedeOperationAuditEnabled({}),false);assert.equal(sedeOperationAuditEnabled({BACKEND_RUNTIME_MODE:'production',SEDE_OPERATION_AUDIT_ENABLED:'true'}),false);
 for(const key of ['RENDER_SERVICE_ID','RENDER_EXTERNAL_URL','SUPABASE_URL','STAGING_SUPABASE_PROJECT_REF','RENDER_GIT_COMMIT'])assert.throws(()=>sedeOperationAuditEnabled({...QA_ENV,[key]:'other'}),{code:'QA_RUNTIME_UNAVAILABLE'});
});

test('boundedPublicName uses only a verified public name, never email or uuid', () => {
  assert.equal(boundedPublicName({ user_metadata: { full_name: '  Admin Club  ' } }), 'Admin Club');
  assert.equal(boundedPublicName({ user_metadata: { nombre: 'Ana' } }), 'Ana');
  assert.equal(boundedPublicName({ email: 'admin@example.invalid', user_metadata: {} }), null);
  assert.equal(boundedPublicName({ id: UUID }), null);
});

test('auditActor keeps uuid internal and returns a bounded public name, null if absent', () => {
  const actor = auditActor({ id: UUID, email: 'a@x.invalid', user_metadata: { full_name: 'Nombre Público' } }, { rol: 'admin_club' });
  assert.deepEqual(actor, { id: UUID, name: 'Nombre Público', rol: 'admin_club' });
  assert.equal(auditActor({ id: 'not-a-uuid' }, { rol: 'super_admin' }), null);
});

test('auditSummary uses a static allowlist with human-readable labels, no raw values', () => {
  const summary = auditSummary('mi_sede_settings:update', ['cobros_en_sede', 'secret_password', 'canchas_visibilidad', 'not_allowed']);
  assert.equal(summary, 'Configuración de la sede actualizada: Cobros en sede, Visibilidad de canchas');
  assert.ok(!summary.includes('secret_password') && !summary.includes('not_allowed'));
  assert.ok(AUDIT_KEY_LABELS.cobros_en_sede === 'Cobros en sede');
});

test('appendSedeOperationAudit rejects malformed actor/sede/accion', async () => {
  const client = { query: async () => ({ rows: [] }) };
  await assert.rejects(() => appendSedeOperationAudit(client, { sedeId: 0, actor: { id: UUID, name: 'A', rol: 'super_admin' }, accion: 'x' }), /actor_or_sede_invalid/);
  await assert.rejects(() => appendSedeOperationAudit(client, { sedeId: 4, actor: { id: UUID, name: 'A', rol: 'super_admin' }, accion: '' }), /accion_required/);
});

test('readSedeOperationAudit redacts the actor uuid and returns bigint-safe string ids', async () => {
  const pool = { query: async () => ({ rows: [{ id: '9223372036854775807', actor_user_id: UUID, actor_name: 'Admin', actor_role: 'super_admin', accion: 'mi_sede_horario:update', resumen: 'Horario semanal', revision: null, created_at: new Date(0) }] }) };
  const result = await readSedeOperationAudit(pool, { sedeId: 4, limit: 50, offset: 0 });
  assert.equal(result.sede_id, '4');
  const entry = result.entries[0];
  assert.equal(entry.id, '9223372036854775807');
  assert.equal(entry.actor_name, 'Admin');
  assert.ok(!('actor_user_id' in entry));
});

test('actual proposed SQL enforces immutable history and denies browser roles',async t=>{
 const db=new PGlite();t.after(()=>db.close());await db.exec("create role anon;create role authenticated;create role service_role bypassrls;create table public.sedes(id bigint primary key);insert into public.sedes values(4);");await db.exec(await readFile(new URL('../sql/sede_operation_audit.proposed.sql',import.meta.url),'utf8'));
 const client={query:(sql,params)=>db.query(sql,params)};await appendSedeOperationAudit(client,{sedeId:4,actor:{id:UUID,name:'Operador QA',rol:'super_admin'},accion:'mi_sede_settings:update',revision:1});
 for(const role of ['anon','authenticated']){await db.exec('set role '+role);await assert.rejects(()=>db.query('select * from public.sedes_operacion_auditoria'),/permission denied/i);await db.exec('reset role');}
 await db.exec('set role service_role');assert.equal((await db.query('select count(*)::int n from public.sedes_operacion_auditoria')).rows[0].n,1);await db.exec('reset role');
 for(const sql of ["update public.sedes_operacion_auditoria set resumen='forged'",'delete from public.sedes_operacion_auditoria','truncate public.sedes_operacion_auditoria'])await assert.rejects(()=>db.exec(sql),/append-only/);
 const state=(await db.query("select relrowsecurity,relforcerowsecurity from pg_class where oid='public.sedes_operacion_auditoria'::regclass")).rows[0];assert.equal(state.relrowsecurity,true);assert.equal(state.relforcerowsecurity,true);
 await assert.rejects(()=>db.exec(auditSql),/already exists/);await db.exec('rollback');assert.equal((await db.query('select count(*)::int n from public.sedes_operacion_auditoria')).rows[0].n,1);
});

async function actualStoreFixture(t){
 const db=new PGlite();t.after(()=>db.close());await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create table public.sedes(id bigint primary key,alta_estado text,provisoria_hasta timestamptz,tipo_sede text,licencia_activa boolean);create table public.user_roles(user_id uuid primary key,role text,sede_id bigint);insert into public.sedes values(4,'provisoria',clock_timestamp()+interval '1 day','reservable',false),(5,'provisoria',clock_timestamp()+interval '1 day','reservable',false);insert into public.user_roles values('${UUID}','admin_club',4);`);await db.exec(await readFile(new URL('../sql/20261214003500_mi_sede_settings.sql',import.meta.url),'utf8'));await db.exec(auditSql);const calls=[];const pool={query:(...args)=>db.query(...args),connect:async()=>({query:(sql,params)=>{calls.push(sql);return db.query(sql,params);},release(){}})};return {db,pool,calls};
}
test('actual settings store commits mutation and audit together; no-op/stale/denial add no history',async t=>{
 const {db,pool}=await actualStoreFixture(t),patch={expected_revision:0,cancelacion:{activo:true,horas:2}},args={sedeId:4,actorId:UUID,actorName:'Operador QA',patch,env:QA_ENV};const first=await saveMiSedeSettings(pool,args);assert.equal(first.revision,1);const audit=(await db.query('select * from public.sedes_operacion_auditoria')).rows;assert.equal(audit.length,1);assert.equal(audit[0].actor_user_id,UUID);assert.equal(audit[0].actor_name,'Operador QA');assert.match(audit[0].resumen,/cancelación/);
 const same=await saveMiSedeSettings(pool,{...args,patch:{...patch,expected_revision:1}});assert.equal(same.revision,1);await assert.rejects(()=>saveMiSedeSettings(pool,args),{code:'MI_SEDE_SETTINGS_REVISION_CONFLICT'});await assert.rejects(()=>saveMiSedeSettings(pool,{...args,sedeId:5}),{status:403});await db.query("update public.user_roles set role='jugador' where user_id=$1",[UUID]);await assert.rejects(()=>saveMiSedeSettings(pool,{...args,patch:{expected_revision:1,cancelacion:{activo:false,horas:3}}}),{status:403});assert.equal((await db.query('select count(*)::int n from public.sedes_operacion_auditoria')).rows[0].n,1);
});
test('actual audit insert failure rolls the real settings store back with no commit or revision advance',async t=>{
 const {db,pool,calls}=await actualStoreFixture(t);await db.exec("create function public.fail_audit_insert() returns trigger language plpgsql as $$begin raise exception 'audit unavailable';end$$;create trigger fail_insert before insert on public.sedes_operacion_auditoria for each row execute function public.fail_audit_insert();");await assert.rejects(()=>saveMiSedeSettings(pool,{sedeId:4,actorId:UUID,patch:{expected_revision:0,cancelacion:{activo:true,horas:2}},env:QA_ENV}),/audit unavailable/);assert.equal((await db.query('select count(*)::int n from public.sedes_mi_sede_settings')).rows[0].n,0);assert.equal((await db.query('select count(*)::int n from public.sedes_operacion_auditoria')).rows[0].n,0);assert.ok(calls.includes('rollback'));assert.ok(!calls.includes('commit'));
});

async function actualScheduleFixture(t,{revoke=false,failAudit=false}={}){
 const f=await actualStoreFixture(t);await f.db.exec('alter table public.sedes add column franjas_horarias jsonb');const handlers={},app={get:(path,h)=>handlers['get '+path]=h,patch:(path,h)=>handlers['patch '+path]=h};
 if(failAudit)await f.db.exec("create function public.reject_audit() returns trigger language plpgsql as $$begin raise exception 'audit unavailable';end$$;create trigger reject_insert before insert on public.sedes_operacion_auditoria for each row execute function public.reject_audit();");
 const originalConnect=f.pool.connect;f.pool.connect=async()=>{if(revoke)await f.db.query("update public.user_roles set role='jugador' where user_id=$1",[UUID]);return originalConnect();};
 const chain={select:()=>chain,eq:()=>chain,maybeSingle:async()=>({data:(await f.db.query('select * from public.sedes where id=4')).rows[0],error:null})};mountSedeMiSedeHorarioRoutes(app,{env:QA_ENV,pgPool:f.pool,supabaseAdmin:{from:()=>chain},getAuthenticatedUser:async()=>({user:{id:UUID,user_metadata:{full_name:'Operador QA'}}}),fetchUserRoleRowForAuthUser:async()=>(await f.db.query('select * from public.user_roles where user_id=$1',[UUID])).rows[0]});
 const patch=async()=>{const res={code:200,status(v){this.code=v;return this;},json(v){this.body=v;return this;}};await handlers['patch /api/sedes/:id/mi-sede-horario']({params:{id:'4'},body:{schedule:[{id:'g1',dias:[1],franjas:[{desde:'10:00',hasta:'11:00'}]}]},headers:{}},res);return res;};return {...f,patch};
}
test('actual schedule handler stores real change+audit atomically and repeating same schedule adds no history',async t=>{
 const f=await actualScheduleFixture(t);assert.equal((await f.patch()).code,200);const audit=(await f.db.query('select actor_user_id,accion,resumen from public.sedes_operacion_auditoria')).rows;assert.equal(audit.length,1);assert.equal(audit[0].actor_user_id,UUID);assert.equal(audit[0].accion,'mi_sede_horario:update');assert.match(audit[0].resumen,/Horario semanal/);assert.equal((await f.patch()).code,200);assert.equal((await f.db.query('select count(*)::int n from public.sedes_operacion_auditoria')).rows[0].n,1);
});
test('actual schedule handler rolls back an audit failure and blocks a grant revoked after HTTP auth',async t=>{
 for(const mode of [{failAudit:true},{revoke:true}]){const f=await actualScheduleFixture(t,mode);const result=await f.patch();assert.ok(mode.revoke?result.code===403:result.code>=500);assert.equal((await f.db.query('select franjas_horarias from public.sedes where id=4')).rows[0].franjas_horarias,null);assert.equal((await f.db.query('select count(*)::int n from public.sedes_operacion_auditoria')).rows[0].n,0);assert.ok(!f.calls.includes('commit'));assert.ok(f.calls.includes('rollback'));}
});
