// Actual read-only QA metadata exposed an occupancy wrapper and the later
// released-court reservation function. Exercise those versions, not stubs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {startCronometro,registrarPunto,buildHistorialPuntoSnapshot} from '../utils/scoreboardLogic.js';
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const actor='11111111-1111-4111-8111-111111111111';
const board='00000000-0000-4000-8000-000000000071';
const cfg={version:1,equipos:[{nombre:'A',jugadores:['a','b'],color:'#4f7cff'},{nombre:'B',jugadores:['c','d'],color:'#ff4d4d'}],reglas:{sets:1,games:6,dif2:true,tb:true,third:'set'}};
test('audited commands interoperate atomically with exact current QA occupancy and released-court RPC versions',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(read('routes/scoreboard.recoveryFunctional.test.js').match(/const FIXTURE_SCHEMA_SQL = `([\s\S]*?)`;/)[1]);
 await db.exec(`alter table public.sedes add column timezone text default 'UTC';create table public.user_roles(user_id uuid,role text,sede_id bigint);create table public.reservas(id bigint primary key,user_id uuid,sede_id bigint,cancha bigint,estado text,fecha text,hora text,hora_inicio text);`);
 const atomic=read('sql/20261021120000_scoreboard_atomic_mutation.sql');await db.exec(atomic);
 const occupancy=read('test/fixtures/scoreboard_qa_occupancy_wrapper.sql');
 const observedBody=occupancy.match(/AS \$function\$([\s\S]*?)\$function\$/)[1];
 assert.equal(createHash('md5').update(observedBody).digest('hex'),'2f24317f0b4ce401d2776f1f7e297807');
 await db.exec(occupancy);
 for(const name of ['20261212140000_reserva_scoreboard_config.sql','20261213184000_reserva_scoreboard_released_court.sql','20261213210000_scoreboard_rematch.sql','20261213220000_scoreboard_free_create.sql','20261213233000_scoreboard_screen_config.sql','sede_operation_audit.proposed.sql','scoreboard_venue_audit.proposed.sql','scoreboard_entry_audit.proposed.sql'])await db.exec(read('sql/'+name));
 await db.query("insert into public.user_roles values($1,'super_admin',null)",[actor]);
 const context=accion=>JSON.stringify({actor_id:actor,actor_name:'SA QA',accion});
 assert.equal((await db.query("select public.scoreboard_free_create_audited($1,$2,9,'1',$3::jsonb,'A',$4::jsonb) as result",[board,actor,JSON.stringify(cfg),context('scoreboard:free:create')])).rows[0].result.status,'created');
 const getBoard=async()=> (await db.query('select to_jsonb(b) as row from public.scoreboard_partidos b where id=$1',[board])).rows[0].row;
 let row=await getBoard();const startVersion=row.updated_at;startCronometro(row);
 assert.ok((await db.query("select public.scoreboard_commit_mutation_audited($1,$2,$3::jsonb,'update',$4::jsonb) as result",[board,startVersion,JSON.stringify(row),context('scoreboard:clock:start')])).rows[0].result);
 row=await getBoard();const version=row.updated_at,history=buildHistorialPuntoSnapshot(row,'A');registrarPunto(row,'A');
 const point=()=>db.query("select public.scoreboard_commit_mutation_audited($1,$2,$3::jsonb,'point',$4::jsonb,$5::jsonb) as result",[board,version,JSON.stringify(row),context('scoreboard:point'),JSON.stringify(history)]);
 await db.exec("create function reject_compat_audit() returns trigger language plpgsql as $$begin raise exception 'QA_COMPAT_AUDIT_DENIED';end$$;create trigger reject_compat_audit before insert on public.sedes_operacion_auditoria for each row execute function reject_compat_audit();");
 const before=await getBoard();await assert.rejects(point,/QA_COMPAT_AUDIT_DENIED/);assert.deepEqual(await getBoard(),before);assert.equal((await db.query('select count(*)::int n from public.scoreboard_historial_puntos')).rows[0].n,0);
 await db.exec('drop trigger reject_compat_audit on public.sedes_operacion_auditoria');assert.ok((await point()).rows[0].result);assert.equal((await point()).rows[0].result,null);
 assert.equal((await db.query('select count(*)::int n from public.scoreboard_historial_puntos')).rows[0].n,1);
 // The actual later QA RPC permits an opening beside a suspended marker.
 await db.query("insert into public.scoreboard_partidos(id,sede_id,cancha,equipo_a_nombre,equipo_b_nombre,estado) values('00000000-0000-4000-8000-000000000072',9,'2','Old A','Old B','suspendido')");
 await db.query("insert into public.reservas(id,user_id,sede_id,cancha,estado) values(7,$1,9,2,'confirmada')",[actor]);
 const opened=(await db.query('select public.reserva_scoreboard_open_audited(7,$1,0,$2::jsonb) as result',[actor,context('scoreboard:reserva:open')])).rows[0].result;assert.equal(opened.status,'opened');
 assert.deepEqual((await db.query('select accion from public.sedes_operacion_auditoria order by id')).rows.map(r=>r.accion),['scoreboard:free:create','scoreboard:clock:start','scoreboard:point','scoreboard:reserva:open']);
});
