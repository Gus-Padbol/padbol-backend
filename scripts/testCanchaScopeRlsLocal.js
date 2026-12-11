import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import pg from 'pg';
const evidenceRoot='/Users/padbol2022/Documents/Codex/2026-11-30/AI-FACTORY';
const proposal=fs.readFileSync(path.join(evidenceRoot,'JEFE26-CANCHAS-RLS-PROPUESTA.sql'),'utf8');
const metadata=JSON.parse(fs.readFileSync(path.join(evidenceRoot,'JEFE26-CANCHAS-RLS-QA-DEFINICIONES.json'))).rows[0].metadata;
const grants=JSON.parse(fs.readFileSync(path.join(evidenceRoot,'JEFE26-CANCHAS-RLS-QA-METADATA.json'))).rows;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'court-rls-pg-')),data=path.join(dir,'data');
const run=(name,args)=>execFileSync('/opt/homebrew/bin/'+name,args,{env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},stdio:'pipe',timeout:15000});
const evidence={scope:'Local PG17 Unix socket only; synthetic JWT/auth users; actual captured QA columns/policies/grants',proposalSha256:createHash('sha256').update(proposal).digest('hex'),checks:[],baseline:[],metadataAssumptions:['Captured role CHECK: super_admin/admin_nacional/admin_cadena/admin_club/empleado/editor_contenido; user_id nonunique. Invalid player/admin_sede/case/whitespace cannot be seeded under that real CHECK.','Synthetic auth.uid/auth.role use local fixture claims; no assertion of signature/session validation.','Service-role and postgres RLS bypass unchanged; no strict concurrent role-revocation guarantee claimed.']};
let pool,started=false;
const uid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const actors=[['club',1,'admin_club',1,null],['otherClub',2,'admin_club',2,'sede'],['super',3,'super_admin',null,null],['nationalPais',4,'admin_nacional',null,'pais'],['nationalProvincia',5,'admin_nacional',null,'provincia'],['nationalCiudad',6,'admin_nacional',null,'ciudad'],['cadenaActive',7,'admin_cadena',null,'organizacion'],['cadenaInactive',8,'admin_cadena',null,'organizacion'],['empleado',9,'empleado',1,'sede'],['editor',10,'editor_contenido',1,'sede'],['noRole',11,null,null,null],['duplicateSuperClub',12,'super_admin',null,'global'],['duplicateClub',13,'admin_club',1,'sede'],['emailOnly',14,null,null,null],['clubCountryScope',15,'admin_club',1,'pais'],['clubZero',16,'admin_club',0,'sede'],['clubNegative',17,'admin_club',-1,'sede']];
const withActor=async(actor,fn,sqlRole='authenticated')=>{const c=await pool.connect();try{await c.query('BEGIN');await c.query('SET LOCAL ROLE '+sqlRole);await c.query("SELECT set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.role',$2,true),set_config('request.jwt.claims',$3,true)",[actor?uid(actor[1]):'',sqlRole,JSON.stringify({user_metadata:{role:'super_admin',email:'claim@example.invalid',sede_id:1},role:sqlRole})]);return await fn(c);}finally{await c.query('ROLLBACK');c.release();}};
const check=async(name,fn)=>{try{await fn();evidence.checks.push({name,pass:true});}catch(e){evidence.checks.push({name,pass:false,message:e.message,code:e.code});}};
const tableSnapshot=async()=>({acl:(await pool.query("SELECT relname,relacl::text acl FROM pg_class WHERE oid IN ('public.canchas'::regclass,'public.user_roles'::regclass) ORDER BY relname")).rows,policies:(await pool.query("SELECT * FROM pg_policies WHERE schemaname='public' AND tablename IN ('canchas','user_roles') ORDER BY tablename,policyname")).rows,functions:(await pool.query("SELECT oid::regprocedure::text fn,proacl::text acl,pg_get_functiondef(oid) def FROM pg_proc WHERE pronamespace IN ('public'::regnamespace,'auth'::regnamespace) ORDER BY 1")).rows,roles:(await pool.query('SELECT rolname,rolsuper,rolbypassrls FROM pg_roles ORDER BY rolname')).rows});
const publicRows=role=>withActor(null,async c=>(await c.query('SELECT * FROM public.canchas ORDER BY id')).rows,role);
try{
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);run('pg_ctl',['-D',data,'-l',path.join(dir,'pg.log'),'-o',`-F -h '' -k ${dir} -p 55430`,'-w','start']);started=true;
 pool=new pg.Pool({host:dir,port:55430,user:'postgres',database:'postgres',max:6,query_timeout:6000});
 const transport=(await pool.query("SELECT current_setting('listen_addresses') listeners,inet_server_addr() ip,version() version")).rows[0];assert.equal(transport.listeners,'');assert.equal(transport.ip,null);assert.match(transport.version,/PostgreSQL 17/);evidence.transport=transport;
 await pool.query(`CREATE ROLE anon NOLOGIN;CREATE ROLE authenticated NOLOGIN;CREATE ROLE service_role NOLOGIN BYPASSRLS;
 CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.role',true),'')$$;
 GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
 CREATE TABLE public.sedes(id bigint PRIMARY KEY,nombre text NOT NULL,alta_estado text,provisoria_hasta timestamptz,tipo_sede text DEFAULT 'reservable',licencia_activa boolean DEFAULT true);
 INSERT INTO sedes(id,nombre)VALUES(1,'Own'),(2,'Other'),(3,'Expired'),(0,'Zero'),(-1,'Negative');`);
 for(const table of ['canchas','user_roles']){
  const columns=metadata.columns.filter(c=>c.table_name===table).map(c=>`"${c.column_name}" ${c.data_type}${c.column_name==='id'?' PRIMARY KEY':''}${c.is_nullable==='NO'?' NOT NULL':''}`).join(',');
  await pool.query(`CREATE TABLE public.${table}(${columns})`);
 }
 await pool.query(`ALTER TABLE canchas ADD CONSTRAINT canchas_sede_id_fkey FOREIGN KEY(sede_id)REFERENCES sedes(id) ON DELETE CASCADE;
 ALTER TABLE user_roles ADD CONSTRAINT user_roles_user_id_fkey FOREIGN KEY(user_id)REFERENCES auth.users(id) ON DELETE CASCADE;
 ALTER TABLE user_roles ADD CONSTRAINT user_roles_sede_id_fkey FOREIGN KEY(sede_id)REFERENCES sedes(id);
 ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check CHECK(role IN ('super_admin','admin_nacional','admin_cadena','admin_club','empleado','editor_contenido'));
 ALTER TABLE user_roles ADD CONSTRAINT user_roles_alcance_check CHECK(alcance IN ('sede','organizacion','ciudad','provincia','pais','global'));
 ALTER TABLE canchas ENABLE ROW LEVEL SECURITY;ALTER TABLE user_roles ENABLE ROW LEVEL SECURITY;`);
 const roleHelper=metadata.functions.find(f=>f.proname==='pm_auth_has_admin_role');await pool.query(roleHelper.definition);await pool.query('REVOKE ALL ON FUNCTION public.pm_auth_has_admin_role(text[])FROM PUBLIC;GRANT EXECUTE ON FUNCTION public.pm_auth_has_admin_role(text[])TO authenticated,service_role');
 for(const policy of metadata.policies){const q=n=>'"'+n.replaceAll('"','""')+'"';let sql=`CREATE POLICY ${q(policy.policyname)} ON public.${policy.tablename} AS ${policy.permissive} FOR ${policy.cmd} TO ${policy.roles.map(q).join(',')}`;if(policy.qual)sql+=` USING (${policy.qual})`;if(policy.with_check)sql+=` WITH CHECK (${policy.with_check})`;await pool.query(sql);}
 for(const g of grants)await pool.query(`GRANT ${g.privilege_type} ON public.${g.table_name} TO ${g.grantee}`);
 let rid=1;for(const a of actors){await pool.query('INSERT INTO auth.users(id)VALUES($1)',[uid(a[1])]);if(a[2])await pool.query('INSERT INTO user_roles(id,user_id,role,sede_id,alcance,pais,provincia,ciudad)VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[rid++,uid(a[1]),a[2],a[3],a[4],'Argentina','Buenos Aires','La Plata']);}
 for(const n of [12,13])await pool.query("INSERT INTO user_roles(id,user_id,role,sede_id,alcance)VALUES($1,$2,'admin_club',1,'sede')",[rid++,uid(n)]);
 await pool.query("INSERT INTO user_roles(id,user_id,role,sede_id,email)VALUES($1,NULL,'admin_club',1,'claim@example.invalid')",[rid++]);
 for(const [id,sede]of [[101,1],[102,2],[103,null],[104,0],[105,-1]])await pool.query("INSERT INTO canchas(id,sede_id,nombre,deporte,estado)VALUES($1,$2,'Court','padbol','activa')",[id,sede]);
 const before=await tableSnapshot(),selectBefore={anon:await publicRows('anon'),authenticated:await publicRows('authenticated')};
 for(const [op,sql] of [['INSERT',"INSERT INTO canchas(id,sede_id,nombre,deporte)VALUES(200,2,'bad','padbol')"],['UPDATE',"UPDATE canchas SET nombre='bad' WHERE id=102"],['DELETE','DELETE FROM canchas WHERE id=102']]){const count=await withActor(actors.find(a=>a[0]==='noRole'),async c=>(await c.query(sql)).rowCount);assert.equal(count,1);evidence.baseline.push({operation:op,unauthorizedCrossVenueAffectedRows:count});}
 await pool.query(proposal);
 const after=await tableSnapshot();
 await check('proposal only adds exactly three restrictive write policies; no function/role/grant changes',async()=>{assert.deepEqual(after.acl,before.acl);assert.deepEqual(after.functions,before.functions);assert.deepEqual(after.roles,before.roles);const oldNames=new Set(before.policies.map(p=>p.tablename+':'+p.policyname));assert.deepEqual(after.policies.filter(p=>oldNames.has(p.tablename+':'+p.policyname)),before.policies);const added=after.policies.filter(p=>!oldNames.has(p.tablename+':'+p.policyname));assert.equal(added.length,3);assert.deepEqual(added.map(p=>p.cmd).sort(),['DELETE','INSERT','UPDATE']);for(const p of added){assert.equal(p.permissive,'RESTRICTIVE');assert.equal(p.roles,'{authenticated}');}});
 await check('anon/auth public SELECT rows byte-equivalent',async()=>{assert.deepEqual(await publicRows('anon'),selectBefore.anon);assert.deepEqual(await publicRows('authenticated'),selectBefore.authenticated);});
 await check('own user_roles SELECT works under actual RLS without recursive policy or privileged bypass',async()=>{await withActor(actors[0],async c=>{assert.equal((await c.query('SELECT current_user value')).rows[0].value,'authenticated');const rows=(await c.query('SELECT user_id FROM user_roles')).rows;assert.equal(rows.length,1);assert.equal(rows[0].user_id,uid(1));});await withActor(actors.find(a=>a[0]==='noRole'),async c=>assert.equal((await c.query('SELECT * FROM user_roles')).rowCount,0));});
 for(const actor of actors)for(const [target,court]of [[1,101],[2,102],[null,103]]){
  const allowed=actor[0]==='super'||(['club','otherClub','clubCountryScope'].includes(actor[0])&&actor[3]===target);
  await check(`${actor[0]} venue ${target}: INSERT UPDATE DELETE ${allowed?'allow':'deny'}`,async()=>{
   if(allowed){await withActor(actor,async c=>{assert.equal((await c.query("INSERT INTO canchas(id,sede_id,nombre,deporte)VALUES(200,$1,'new','padbol')",[target])).rowCount,1);assert.equal((await c.query("UPDATE canchas SET nombre='new' WHERE id=$1",[court])).rowCount,1);assert.equal((await c.query('DELETE FROM canchas WHERE id=$1',[court])).rowCount,1);});}
   else{await assert.rejects(withActor(actor,c=>c.query("INSERT INTO canchas(id,sede_id,nombre,deporte)VALUES(200,$1,'bad','padbol')",[target])),e=>e.code==='42501');await withActor(actor,async c=>{assert.equal((await c.query("UPDATE canchas SET nombre='bad' WHERE id=$1",[court])).rowCount,0);assert.equal((await c.query('DELETE FROM canchas WHERE id=$1',[court])).rowCount,0);});}
  });
 }
 await check('club nonpositive assigned venue denied even for matching existing venue',async()=>{for(const [name,sede,court]of [['clubZero',0,104],['clubNegative',-1,105]]){const actor=actors.find(a=>a[0]===name);await assert.rejects(withActor(actor,c=>c.query("INSERT INTO canchas(id,sede_id,nombre,deporte)VALUES(200,$1,'bad','padbol')",[sede])),e=>e.code==='42501');await withActor(actor,async c=>{assert.equal((await c.query("UPDATE canchas SET nombre='bad' WHERE id=$1",[court])).rowCount,0);assert.equal((await c.query('DELETE FROM canchas WHERE id=$1',[court])).rowCount,0);});}});
 await check('anon no writes despite ALL table grants; public read retained',async()=>{await assert.rejects(withActor(null,c=>c.query("INSERT INTO canchas(id,sede_id,nombre,deporte)VALUES(200,1,'bad','padbol')"),'anon'),e=>e.code==='42501');await withActor(null,async c=>{assert.equal((await c.query("UPDATE canchas SET nombre='bad'")).rowCount,0);assert.equal((await c.query('DELETE FROM canchas')).rowCount,0);},'anon');});
 for(const [from,to,court]of [[1,2,101],[2,1,102],[1,null,101],[null,1,103]])await check(`UPDATE old/new venue ${from}->${to}: club denied, super allowed`,async()=>{const hidden=from!==1;if(hidden)await withActor(actors[0],async c=>assert.equal((await c.query('UPDATE canchas SET sede_id=$1 WHERE id=$2',[to,court])).rowCount,0));else await assert.rejects(withActor(actors[0],c=>c.query('UPDATE canchas SET sede_id=$1 WHERE id=$2',[to,court])),e=>e.code==='42501');await withActor(actors[2],async c=>assert.equal((await c.query('UPDATE canchas SET sede_id=$1 WHERE id=$2',[to,court])).rowCount,1));});
 await check('upsert insert+update authority: own accepted other denied',async()=>{await withActor(actors[0],c=>c.query("INSERT INTO canchas(id,sede_id,nombre,deporte)VALUES(101,1,'own','padbol')ON CONFLICT(id)DO UPDATE SET nombre=excluded.nombre"));await assert.rejects(withActor(actors[0],c=>c.query("INSERT INTO canchas(id,sede_id,nombre,deporte)VALUES(102,2,'bad','padbol')ON CONFLICT(id)DO UPDATE SET nombre=excluded.nombre")),e=>e.code==='42501');});
 await check('real role CHECK rejects unsupported role or whitespace/case, no fixture shortcut',async()=>{for(const r of ['jugador','admin_sede',' SUPER_ADMIN ','Admin_Club'])await assert.rejects(pool.query('INSERT INTO user_roles(id,user_id,role)VALUES(500,$1,$2)',[uid(11),r]),e=>e.code==='23514');});
 await check('service_role and table owner bypass unchanged',async()=>{await withActor(null,c=>c.query("INSERT INTO canchas(id,sede_id,nombre,deporte)VALUES(200,2,'service','padbol')"),'service_role');await withActor(null,c=>c.query("INSERT INTO canchas(id,sede_id,nombre,deporte)VALUES(200,NULL,'owner','padbol')"),'postgres');});
 // Installed court lifecycle guard composes with scope; do not rewrite accepted SQL.
 await pool.query(fs.readFileSync(new URL('../sql/cancha_lifecycle_guards.proposed.sql',import.meta.url),'utf8'));
 await pool.query("UPDATE sedes SET alta_estado='provisoria',provisoria_hasta=clock_timestamp()-interval '1 day' WHERE id=1");
 await check('scope-allowed expired own court still denies writes, exact inactivation works',async()=>{await assert.rejects(withActor(actors[0],c=>c.query("UPDATE canchas SET nombre='bad'WHERE id=101")),e=>e.message==='VENUE_OWNED_ALTA_UNAVAILABLE');await withActor(actors[0],c=>c.query("UPDATE canchas SET estado='inactiva'WHERE id=101"));await assert.rejects(withActor(actors[0],c=>c.query('DELETE FROM canchas WHERE id=101')),e=>e.message==='VENUE_OWNED_ALTA_UNAVAILABLE');});
 await check('rollback removes only three candidate policies and preserves legacy policies+ACL',async()=>{await pool.query('DROP POLICY pm_canchas_scope_insert ON canchas;DROP POLICY pm_canchas_scope_update ON canchas;DROP POLICY pm_canchas_scope_delete ON canchas');const reverted=await tableSnapshot();assert.deepEqual(reverted.policies,before.policies);assert.deepEqual(reverted.acl,before.acl);});
}finally{if(pool)await pool.end();if(started)run('pg_ctl',['-D',data,'-m','fast','-w','stop']);fs.rmSync(dir,{recursive:true,force:true});evidence.cleanup=true;}
evidence.passed=evidence.checks.filter(c=>c.pass).length;evidence.failed=evidence.checks.length-evidence.passed;
console.log(JSON.stringify(evidence,null,2));if(evidence.failed)process.exitCode=1;
