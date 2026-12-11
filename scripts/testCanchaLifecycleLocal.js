import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import pg from 'pg';
import {createHash} from 'node:crypto';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'venue-owned-pg-')),data=path.join(dir,'data');
const run=(name,args)=>execFileSync('/opt/homebrew/bin/'+name,args,{env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},stdio:'pipe',timeout:15000});
const sql=fs.readFileSync(new URL('../sql/cancha_lifecycle_guards.proposed.sql',import.meta.url),'utf8');
const baseline=process.argv.includes('--baseline');
const result={baseline,scope:'isolated Unix-socket PostgreSQL fixture, synthetic schema/auth; no remote SQL',sqlSha256:createHash('sha256').update(sql).digest('hex'),checks:[]};
let pool,started=false;
const check=async(name,fn)=>{try{await fn();result.checks.push({name,pass:true});}catch(e){result.checks.push({name,pass:false,message:e.message});}};
const role=async(name,fn)=>{const c=await pool.connect();try{await c.query('SET ROLE '+name);return await fn(c);}finally{await c.query('RESET ROLE');c.release();}};
const unavailable=e=>e.code==='42501'&&e.message==='VENUE_OWNED_ALTA_UNAVAILABLE';
const waitLock=async pid=>{for(let n=0;n<150;n++){if((await pool.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',[pid])).rows[0]?.wait_event_type==='Lock')return;await new Promise(r=>setTimeout(r,10));}throw Error('actual PostgreSQL lock wait missing');};
try{
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
 run('pg_ctl',['-D',data,'-l',path.join(dir,'pg.log'),'-o',`-F -h '' -k ${dir} -p 55429`,'-w','start']);started=true;
 pool=new pg.Pool({host:dir,port:55429,user:'postgres',database:'postgres',max:6,query_timeout:6000});
 assert.equal((await pool.query("SELECT current_setting('listen_addresses') value,inet_server_addr() ip")).rows[0].ip,null);
 await pool.query(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
 CREATE TABLE sedes(id bigint PRIMARY KEY,alta_estado text,provisoria_hasta timestamptz,tipo_sede text,licencia_activa boolean);
 INSERT INTO sedes VALUES(1,NULL,NULL,'reservable',true),(2,'provisoria',clock_timestamp()+interval '1 day','provisoria',false),(3,'revocada',NULL,'provisoria',false),(4,'habilitada',NULL,'reservable',true),(5,'provisoria',clock_timestamp()-interval '1 second','provisoria',false),(6,'provisoria',NULL,'provisoria',false);
 CREATE TABLE canchas(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,sede_id bigint REFERENCES sedes(id) ON DELETE CASCADE,nombre text DEFAULT 'Cancha',estado text DEFAULT 'activa',updated_at timestamptz);
 CREATE TABLE torneos(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,sede_id bigint REFERENCES sedes(id),nombre text DEFAULT 'Torneo',estado text DEFAULT 'en_curso',fecha_fin text,updated_at timestamptz);
 INSERT INTO canchas(sede_id) SELECT id FROM sedes;INSERT INTO torneos(sede_id) SELECT id FROM sedes;
 ALTER TABLE canchas ENABLE ROW LEVEL SECURITY;ALTER TABLE torneos ENABLE ROW LEVEL SECURITY;
 CREATE POLICY legacy_all ON canchas TO authenticated USING(true) WITH CHECK(true);
 CREATE POLICY legacy_all ON torneos TO authenticated USING(true) WITH CHECK(true);
 GRANT USAGE ON SCHEMA public TO authenticated,service_role;
 GRANT SELECT,INSERT,UPDATE,DELETE ON canchas,torneos TO authenticated,service_role;
 GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated,service_role;`);
 assert.equal((await pool.query("SELECT confdeltype FROM pg_constraint WHERE conname='torneos_sede_id_fkey'")).rows[0].confdeltype,'a');
 if(!baseline)await pool.query(sql);
 for(const table of ['canchas']){
  for(const actor of ['authenticated','service_role']){
   await check(`${table} ${actor}: revoked insert denied despite permissive legacy RLS/service bypass`,()=>role(actor,async c=>assert.rejects(c.query(`INSERT INTO ${table}(sede_id) VALUES(3)`),unavailable)));
   await check(`${table} ${actor}: revoked/expired/no deadline edit and delete denied`,()=>role(actor,async c=>{for(const id of [3,5,6]){await assert.rejects(c.query(`UPDATE ${table} SET nombre='forbidden' WHERE sede_id=$1`,[id]),unavailable);await assert.rejects(c.query(`DELETE FROM ${table} WHERE sede_id=$1`,[id]),unavailable);}}));
   await check(`${table} ${actor}: historical, provisional and approved writes retained`,()=>role(actor,async c=>{for(const id of [1,2,4]){const r=await c.query(`INSERT INTO ${table}(sede_id) VALUES($1) RETURNING id`,[id]);await c.query(`UPDATE ${table} SET nombre='allowed' WHERE id=$1`,[r.rows[0].id]);await c.query(`DELETE FROM ${table} WHERE id=$1`,[r.rows[0].id]);}}));
  }
  await check(`${table}: cleanup only, no reactivation or extra content change`,async()=>{const terminal=table==='canchas'?'inactiva':'cancelado';const id=(await pool.query(`SELECT id FROM ${table} WHERE sede_id=3 ORDER BY id LIMIT 1`)).rows[0].id;await role('authenticated',c=>c.query(`UPDATE ${table} SET estado=$1,updated_at=clock_timestamp() WHERE id=$2`,[terminal,id]));await role('service_role',c=>assert.rejects(c.query(`UPDATE ${table} SET estado='activa' WHERE id=$1`,[id]),unavailable));await role('service_role',c=>assert.rejects(c.query(`UPDATE ${table} SET nombre='evil',estado=$1 WHERE sede_id=5`,[terminal]),unavailable));});
  await check(`${table}: moving away from revoked venue or into revoked denied`,async()=>{await assert.rejects(pool.query(`UPDATE ${table} SET sede_id=3 WHERE sede_id=4`),unavailable);await assert.rejects(pool.query(`UPDATE ${table} SET sede_id=1 WHERE sede_id=3`),unavailable);});
  await check(`${table}: legacy NULL association retained, cannot move revoked to NULL`,async()=>{const id=(await pool.query(`INSERT INTO ${table}(sede_id) VALUES(NULL) RETURNING id`)).rows[0].id;await pool.query(`UPDATE ${table} SET nombre='multisede' WHERE id=$1`,[id]);await pool.query(`DELETE FROM ${table} WHERE id=$1`,[id]);await assert.rejects(pool.query(`UPDATE ${table} SET sede_id=NULL WHERE sede_id=3`),unavailable);});
 }
 await check('out of scope tournament writes retain baseline semantics; no tournament lifecycle trigger installed',async()=>{await pool.query("UPDATE torneos SET estado='finalizado',fecha_fin='2030-01-01' WHERE sede_id=5");assert.equal((await pool.query("SELECT count(*)::integer n FROM pg_trigger WHERE tgrelid='public.torneos'::regclass AND NOT tgisinternal")).rows[0].n,0);});
 if(!baseline){
 await check('actual QA: tournament NOACTION preserved; court cascade after explicit tournament removal; expired/revoked deny',async()=>{
  for(const state of [null,'provisoria','habilitada','revocada']){
   const id=100+(state===null?0:['provisoria','habilitada','revocada'].indexOf(state)+1);
   await pool.query("INSERT INTO sedes VALUES($1,NULL,clock_timestamp()+interval '1 day','reservable',true)",[id]);
   await pool.query('INSERT INTO canchas(sede_id) VALUES($1)',[id]);
   await pool.query('INSERT INTO torneos(sede_id) VALUES($1)',[id]);
   await pool.query('UPDATE sedes SET alta_estado=$1 WHERE id=$2',[state,id]);
   if(state==='revocada')await assert.rejects(pool.query('DELETE FROM sedes WHERE id=$1',[id]),unavailable);
   else{await assert.rejects(pool.query('DELETE FROM sedes WHERE id=$1',[id]),e=>e.code==='23503');await pool.query('DELETE FROM torneos WHERE sede_id=$1',[id]);await pool.query('DELETE FROM sedes WHERE id=$1',[id]);assert.equal((await pool.query('SELECT * FROM canchas WHERE sede_id=$1',[id])).rowCount,0);assert.equal((await pool.query('SELECT * FROM torneos WHERE sede_id=$1',[id])).rowCount,0);}
  }
  await assert.rejects(pool.query('DELETE FROM sedes WHERE id=5'),unavailable);
 });
 await check('cascade exception fails closed when parent guard disabled or FK deferrable',async()=>{
  await pool.query("INSERT INTO sedes VALUES(110,NULL,NULL,'reservable',true)");await pool.query('INSERT INTO canchas(sede_id) VALUES(110)');
  await pool.query('ALTER TABLE sedes DISABLE TRIGGER pm_sede_alta_delete_guard');
  try{await assert.rejects(pool.query('DELETE FROM sedes WHERE id=110'),e=>e.message==='VENUE_OWNED_SEDE_MISSING');}finally{await pool.query('ALTER TABLE sedes ENABLE TRIGGER pm_sede_alta_delete_guard');}
  await pool.query('ALTER TABLE canchas ALTER CONSTRAINT canchas_sede_id_fkey DEFERRABLE');
  try{await assert.rejects(pool.query('DELETE FROM sedes WHERE id=110'),e=>e.message==='VENUE_OWNED_SEDE_MISSING');}finally{await pool.query('ALTER TABLE canchas ALTER CONSTRAINT canchas_sede_id_fkey NOT DEFERRABLE');}
  await pool.query('DELETE FROM sedes WHERE id=110');
 });
 await check('parent delete waits for child write SHARE then cascades active children',async()=>{
  await pool.query("INSERT INTO sedes VALUES(111,NULL,NULL,'reservable',true)");const a=await pool.connect(),b=await pool.connect();
  try{await a.query('BEGIN');await a.query('INSERT INTO canchas(sede_id) VALUES(111)');const deletion=b.query('DELETE FROM sedes WHERE id=111');await waitLock(b.processID);await a.query('COMMIT');await deletion;assert.equal((await pool.query('SELECT * FROM canchas WHERE sede_id=111')).rowCount,0);}finally{await a.query('ROLLBACK');a.release();b.release();}
 });
 await check('parent delete wall clock after row lock wait denies newly expired venue',async()=>{
  await pool.query("INSERT INTO sedes VALUES(112,'provisoria',clock_timestamp()+interval '220 milliseconds','provisoria',false)");const a=await pool.connect(),b=await pool.connect();
  try{await a.query('BEGIN');await a.query('SELECT * FROM sedes WHERE id=112 FOR UPDATE');const deletion=b.query('DELETE FROM sedes WHERE id=112');const rejection=assert.rejects(deletion,unavailable);await waitLock(b.processID);await new Promise(r=>setTimeout(r,250));await a.query('COMMIT');await rejection;}finally{await a.query('ROLLBACK');a.release();b.release();}
 });
 for(const table of ['canchas']){
  await check(`${table}: revoke first locks then denies committed new lifecycle`,async()=>{await pool.query("UPDATE sedes SET alta_estado='provisoria',provisoria_hasta=clock_timestamp()+interval '1 day' WHERE id=2");const a=await pool.connect(),b=await pool.connect();try{await a.query('BEGIN');await a.query("UPDATE sedes SET alta_estado='revocada' WHERE id=2");const write=b.query(`INSERT INTO ${table}(sede_id) VALUES(2)`);const rejection=assert.rejects(write,unavailable);await waitLock(b.processID);await a.query('COMMIT');await rejection;}finally{await a.query('ROLLBACK');a.release();b.release();}});
  await check(`${table}: write first keeps SHARE until commit`,async()=>{await pool.query("UPDATE sedes SET alta_estado='provisoria',provisoria_hasta=clock_timestamp()+interval '1 day' WHERE id=2");const a=await pool.connect(),b=await pool.connect();try{await a.query('BEGIN');await a.query(`INSERT INTO ${table}(sede_id) VALUES(2)`);const revoke=b.query("UPDATE sedes SET alta_estado='revocada' WHERE id=2");await waitLock(b.processID);await a.query('COMMIT');await revoke;}finally{await a.query('ROLLBACK');a.release();b.release();}});
  await check(`${table}: deadline evaluated after real lock wait`,async()=>{await pool.query("UPDATE sedes SET alta_estado='provisoria',provisoria_hasta=clock_timestamp()+interval '220 milliseconds' WHERE id=2");const a=await pool.connect(),b=await pool.connect();try{await a.query('BEGIN');await a.query('SELECT id FROM sedes WHERE id=2 FOR UPDATE');const write=b.query(`INSERT INTO ${table}(sede_id) VALUES(2)`);const rejection=assert.rejects(write,unavailable);await waitLock(b.processID);await new Promise(r=>setTimeout(r,250));await a.query('COMMIT');await rejection;}finally{await a.query('ROLLBACK');a.release();b.release();}});
 }
 }
}finally{
 if(pool)await pool.end();if(started)run('pg_ctl',['-D',data,'-m','fast','-w','stop']);fs.rmSync(dir,{recursive:true,force:true});result.cleanup=true;
}
result.passed=result.checks.filter(c=>c.pass).length;result.failed=result.checks.length-result.passed;
console.log(JSON.stringify(result,null,2));if(result.failed)process.exitCode=1;
