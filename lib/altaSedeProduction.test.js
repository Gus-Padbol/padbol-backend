import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createAltaSedePostgresTx } from './altaSedePostgresRepository.js';
import { mountAltaSedeProductionPort } from './altaSedeProductionMount.js';
import { canAdministerSedeAlta } from './sedeAltaLifecycle.js';
const prod={BACKEND_RUNTIME_MODE:'production',PLAYER_SEDE_PRODUCTION_ENABLED:'true',SUPABASE_URL:'https://vpldffhsxhgnmitiikof.supabase.co',RENDER_SERVICE_ID:'srv-d7brh3ea2pns73equ2ug',RENDER_EXTERNAL_URL:'https://padbol-backend.onrender.com',RENDER_GIT_COMMIT:'a'.repeat(40)};
const alta={principal_user_id:'user-1',idempotency_key:'k'.repeat(64),idempotency_payload_hash:'a'.repeat(64),nombreSede:'Sede',pais:'AR',ciudad:'La Plata',direccion:'Calle',whatsappCodigo:'+54',whatsapp:'2215550100',emailSede:'x@y.z',canchasPadbol:1,licencia:'L',provisoria_hasta:'2026-12-30T00:00:00Z',alta_en:'2026-12-23T00:00:00Z',titular:'T',telefonoCodigo:'+54',telefonoTitular:'2215550100'};
test('production alta repository inserts provisoria type (never falsifies torneo); approval remains reservable', async()=>{
 const calls=[];const query=async(sql,params)=>{calls.push({sql,params});if(sql.startsWith('INSERT INTO public.sedes ('))return{rows:[{id:12}]};if(sql.startsWith('INSERT INTO public.sedes_altas_privadas'))return{rows:[{sede_id:12,titular_user_id:'user-1'}]};throw new Error('unexpected');};
 const tx=createAltaSedePostgresTx({query});await tx.insertSede(alta);
 assert.equal(calls[0].params[9],'provisoria');assert.equal(calls[0].params[10],'activo');assert.equal(calls[0].params[12],'provisoria');
});
test('high-sede DDL adaptation is nullable/additive without DROP/backfill/default changes', async()=>{
 const sql=(await readFile(new URL('../sql/migrations/20261222000040_alta_sede_additive.sql',import.meta.url),'utf8')).replace(/--.*$/gm,'');
 for(const col of ['alta_estado','provisoria_hasta','alta_en','habilitada_en','revocada_en','actualizado_en']) assert.match(sql,new RegExp(`ADD COLUMN IF NOT EXISTS ${col} text|ADD COLUMN IF NOT EXISTS ${col} timestamptz`));
 assert.doesNotMatch(sql,/drop\s+(table|column|trigger)/i);
 assert.equal((sql.match(/DROP CONSTRAINT IF EXISTS sedes_(tipo_sede_valido|reserva_completa_si_reservable)/gi)||[]).length,2);
 assert.match(sql,/tipo_sede = ANY \(ARRAY\['reservable','torneo','provisoria'\]\)/i);
 assert.doesNotMatch(sql,/alter\s+column[^;]*drop\s+not\s+null/i);
 assert.doesNotMatch(sql,/\b(backfill|insert\s+into\s+public\.sedes\b)/i);
 assert.match(sql,/create table if not exists public\.sedes_altas_privadas/i);assert.match(sql,/create table if not exists public\.sedes_altas_auditoria/i);
 assert.match(sql,/pm_sede_alta_lifecycle_guard/);assert.match(sql,/pm_reserva_sede_alta_guard/);
});
test('gate OFF high-sede public mount registers nothing and touches no pool', async()=>{
 let used=0;const app={post(){used++;},get(){used++;}};
 const result=await mountAltaSedeProductionPort(app,{env:{...prod,PLAYER_SEDE_PRODUCTION_ENABLED:'false'},pgPool:{connect:async()=>{throw Error('must not connect');}}});
 assert.equal(result.mounted,false);assert.equal(used,0);
});

test('production alta no falsifies torneo; provisional lifecycle allows provisional and rejects revoked/expired',async()=>{
 assert.throws(()=>createAltaSedePostgresTx({query:async()=>{},provisionalType:'torneo'}),/provisionalType/);
 const now=new Date('2026-12-22T12:00:00Z');
 const provisional={alta_estado:'provisoria',tipo_sede:'provisoria',licencia_activa:false,provisoria_hasta:'2026-12-25T00:00:00Z'};
 assert.equal(canAdministerSedeAlta(provisional,{now}),true);
 assert.equal(canAdministerSedeAlta({...provisional,alta_estado:'revocada'},{now}),false);
 assert.equal(canAdministerSedeAlta({...provisional,provisoria_hasta:'2026-12-21T00:00:00Z'},{now}),false);
 const mount=await readFile(new URL('./altaSedeProductionMount.js',import.meta.url),'utf8');
 assert.match(mount,/createAltaSedePostgresRepository\(\{ pool \}\)/);
 assert.doesNotMatch(mount,/provisionalType/);
});
test('high-sede reservation trigger scopes lifecycle to governed venues and skips historical identity',async()=>{
 const sql=(await readFile(new URL('../sql/migrations/20261222000040_alta_sede_additive.sql',import.meta.url),'utf8')).replace(/--.*$/gm,'');
 assert.match(sql,/IF NOT FOUND THEN RETURN NEW; END IF;/);
 assert.match(sql,/IF venue\.alta_estado IS NULL THEN RETURN NEW; END IF;/);
 assert.match(sql,/IF matches <> 1 THEN RETURN NEW; END IF;/);
 assert.ok(sql.indexOf('IF venue.alta_estado IS NULL THEN RETURN NEW')<sql.indexOf('RESERVA_SEDE_IDENTITY_INVALID'));
});
