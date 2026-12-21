import test from 'node:test';import assert from 'node:assert/strict';
import {promotionConfig,promotionTarget,matchesPromotion,summarizePromotion,persistPromotionAfterCreate,readPromotionAudience,readPromotionProfiles} from './tournamentPromotionQa.js';
import {PGlite} from '@electric-sql/pglite';
const target=promotionTarget({deporte:'padbol',categoria:'Libre',categoria_edad:'open'}),day='2026-12-14';
const profile={user_id:'00000000-0000-4000-8000-000000000001',fecha_nacimiento:'2000-12-14',deportes:['padbol'],marketing_enabled:true};
test('config defaults on; opt out and Premium interests persist; client cannot invent sent/recipient state',()=>{assert.deepEqual(promotionConfig(),{activo:true,want_amp:false,want_rem:false});assert.deepEqual(promotionConfig({activo:false,want_amp:true}),{activo:false,want_amp:true,want_rem:false});for(const bad of [null,[],{activo:'false'},{sent:true},{recipient_ids:['someone']}])assert.throws(()=>promotionConfig(bad),{code:'PROMOTION_CONFIG_INVALID'});});
test('sport, known age, verified official performance category and gender remain independent',()=>{
 assert.equal(matchesPromotion(profile,target,day),'matching');assert.equal(matchesPromotion({...profile,deportes:['tenis']},target,day),'excluded');assert.equal(matchesPromotion({...profile,fecha_nacimiento:null},target,day),'unknown');
 const official=promotionTarget({deporte:'Padbol',categoria:'3ra',categoria_edad:'master_50',nivel_torneo:'club_oficial'});
 assert.equal(matchesPromotion({...profile,fecha_nacimiento:'1970-01-01',nivel:'3ra',categoria_validada:true},official,day),'matching');assert.equal(matchesPromotion({...profile,fecha_nacimiento:'1970-01-01',nivel:'Principiante',categoria_validada:true},official,day),'unknown');
 assert.equal(matchesPromotion({...profile,genero:'femenino'},promotionTarget({...target,categoria:'Femenino'}),day),'matching');assert.equal(matchesPromotion({...profile,genero:'masculino'},promotionTarget({...target,categoria:'Femenino'}),day),'excluded');
});
test('existing age category boundary is reused exactly, not invented as under13',()=>{const youth=promotionTarget({...target,categoria_edad:'u13'});assert.equal(matchesPromotion({...profile,fecha_nacimiento:'2013-12-14'},youth,day),'matching');assert.equal(matchesPromotion({...profile,fecha_nacimiento:'2012-12-14'},youth,day),'excluded');});
test('approved official Elite category requires the matching validated sporting level',()=>{
 const elite=promotionTarget({...target,nivel_torneo:'club_oficial',categoria:'Elite'});
 assert.equal(matchesPromotion({...profile,nivel:'Élite',categoria_validada:true},elite,day),'matching');assert.equal(matchesPromotion({...profile,nivel:'Elite',categoria_validada:false},elite,day),'unknown');assert.equal(matchesPromotion({...profile,nivel:'3ra',categoria_validada:true},elite,day),'excluded');assert.equal(matchesPromotion({...profile,nivel:null,categoria_validada:true},elite,day),'unknown');
});
test('age is evaluated at the tournament cutoff rather than audience lookup date',()=>{const cutoff=promotionTarget({...target,categoria_edad:'master_50',fecha_inicio:'2026-12-19'});assert.equal(matchesPromotion({...profile,fecha_nacimiento:'1976-12-18'},cutoff,day),'matching');assert.throws(()=>promotionTarget({...target,fecha_inicio:'2026-02-30'}),{code:'PROMOTION_TARGET_INVALID'});});
test('unknown facts and missing marketing consent do not become claimed recipients; no identifiers exposed',()=>{const result=summarizePromotion([profile,{...profile,user_id:'other',marketing_enabled:false},{...profile,fecha_nacimiento:'2026-02-30'}],target,day);assert.deepEqual(result,{matching_players:2,eligible_opted_in:1,unknown_profiles:1,audience_complete:false,delivery_state:'pending_notifications_module',sent:0});assert(!JSON.stringify(result).includes(profile.user_id));});
function client(role='admin_club',expired=false){const calls=[];return {calls,async query(sql,args){calls.push({sql,args});if(sql.includes('from public.user_roles'))return {rows:[{role,sede_id:4}]};if(sql.includes('from public.sedes'))return {rows:[{id:4,alta_estado:'provisoria',provisoria_hasta:expired?'2026-12-13T00:00:00Z':'2026-12-20T00:00:00Z',tipo_sede:'reservable',licencia_activa:false,timezone:'America/Argentina/Buenos_Aires'}]};if(sql.includes('clock_timestamp()'))return {rows:[{now:'2026-12-14T12:00:00Z'}]};return {rows:[]};}};}
test('atomic create hook persists defaults and proper event but never sends or marks delivered',async()=>{const c=client();await persistPromotionAfterCreate(c,{torneo:{id:33,sede_id:4},actorId:'actor',rawBody:{difusion:{want_rem:true}},calendar:{modo:'relampago'}});const insert=c.calls.find(x=>x.sql.startsWith('insert'));assert.equal(insert.args[0],33);assert.equal(insert.args[4],'creation');assert.deepEqual(JSON.parse(insert.args[3]),{activo:true,want_amp:false,want_rem:true});assert.equal(c.calls.filter(x=>/insert|update/.test(x.sql)).length,1);assert(!c.calls.some(x=>x.sql.includes('notificaciones(')));});
test('role revoked or expired venue denies before configuration insert',async()=>{for(const c of [client('jugador'),client('admin_club',true)]){await assert.rejects(persistPromotionAfterCreate(c,{torneo:{id:33,sede_id:4},actorId:'actor'}));assert(!c.calls.some(x=>x.sql.startsWith('insert')));}});
test('audience read uses exact venue, last90day window, identity join and no client IDs',async()=>{let query;const c={query:async(sql,args)=>{query={sql,args};return {rows:[profile]};}};const result=await readPromotionAudience(c,4,target,day);assert.equal(result.eligible_opted_in,1);assert.deepEqual(query.args,[4,'2026-09-15','2026-12-14']);assert(query.sql.includes('r.user_id=p.user_id'));assert(query.sql.includes('p.sede_id=$1'));assert(query.sql.includes('push_notification_preferences'));});

test('explicit tournament division filters known player gender without inventing an omitted legacy division',()=>{
 const men=promotionTarget({...target,tipo_competencia:'masculino'}),women=promotionTarget({...target,tipo_competencia:'femenino'}),mixed=promotionTarget({...target,tipo_competencia:'mixto'});
 assert.equal(matchesPromotion({...profile,genero:'femenino'},men,day),'excluded');
 assert.equal(matchesPromotion({...profile,genero:'masculino'},women,day),'excluded');
 assert.equal(matchesPromotion({...profile,genero:'female'},women,day),'matching');
 assert.equal(matchesPromotion({...profile,genero:'male'},mixed,day),'matching');
 assert.equal(matchesPromotion({...profile,genero:null},men,day),'unknown');
 assert.equal(matchesPromotion({...profile,genero:'otro'},mixed,day),'unknown');
 assert.equal(matchesPromotion(profile,target,day),'matching');
 assert.throws(()=>promotionTarget({...target,tipo_competencia:'inventada'}),{code:'PROMOTION_TARGET_INVALID'});
 assert.throws(()=>promotionTarget({...target,categoria:'Femenino',tipo_competencia:'masculino'}),{code:'PROMOTION_TARGET_INVALID'});
});

test('real audience SQL preserves unique legacy home, excludes an explicit other home and cancelled/old visits',async()=>{
 const db=new PGlite();try{
 await db.exec(`create table sedes(id bigint primary key,nombre text);
 create table jugadores_perfil(id bigint,user_id uuid,created_at timestamptz,sede_id bigint,ciudad text,deportes text[],deportes_preferidos text[],fecha_nacimiento date,genero text,nivel text,categoria_validada boolean);
 create table push_notification_preferences(user_id uuid,marketing_enabled boolean);
 create table reservas(user_id uuid,sede_id bigint,fecha date,estado text);
 insert into sedes values(4,'Club QA'),(5,'Otro club');`);
 const uid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
 for(let n=1;n<=7;n++)await db.query(`insert into jugadores_perfil values($1,$2,now(),$3,$4,array['padbol'],array[]::text[],'2000-01-01','masculino','3ra',true)`,[n,uid(n),n===1?4:n===3?5:null,n===2||n===3?'  CLUB QA  ':null]);
 for(const [n,date,state] of [[4,'2026-12-01','confirmada'],[5,'2026-12-01','cancelada'],[6,'2026-09-14','confirmada'],[7,'2026-12-15','confirmada']])await db.query('insert into reservas values($1,4,$2,$3)',[uid(n),date,state]);
 // Existing QA lacks a clock column: the legacy preview must still work.
 const rows=await readPromotionProfiles(db,4,day);assert.deepEqual(rows.map(p=>p.user_id),[uid(1),uid(2),uid(4)]);assert.equal(rows[0].marketing_enabled,null);assert(!Object.hasOwn(rows[0],'time_zone'));
 await db.exec(`insert into sedes values(6,'club qa');`);
 assert.deepEqual((await readPromotionProfiles(db,4,day)).map(p=>p.user_id),[uid(1),uid(4)]);
 await db.exec('alter table push_notification_preferences add column time_zone text');await db.query('insert into push_notification_preferences values($1,true,$2)',[uid(1),'Pacific/Apia']);
 const scheduled=await readPromotionProfiles(db,4,day,{withTimeZone:true});assert.equal(scheduled[0].time_zone,'Pacific/Apia');assert.equal(scheduled[0].marketing_enabled,true);
 }finally{await db.close();}
});
