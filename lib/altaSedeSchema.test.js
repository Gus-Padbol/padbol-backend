import test from 'node:test';
import assert from 'node:assert/strict';
import {assertAltaSedeSchemaReady} from './altaSedeSchema.js';
test('schema guard only reads and requires all relations and private RLS audit',async()=>{
 const statements=[];
 assert.equal(await assertAltaSedeSchemaReady({query:async(sql)=>{statements.push(sql);return {rows:sql.includes('pg_class')?[{rls:true,anon_access:false,authenticated_access:false}]:sql.includes('pg_trigger')?[{tgname:'pm_sede_alta_lifecycle_guard'},{tgname:'pm_reserva_sede_alta_guard'}]:[]};}}),true);
 assert.equal(statements.length,9);assert.ok(statements.every(sql=>sql.startsWith('SELECT ')));
});
test('missing schema and exposed audit reject without leaking SQL',async()=>{
 for(const row of [{rls:false,anon_access:false,authenticated_access:false},{rls:true,anon_access:true,authenticated_access:false},{rls:true,anon_access:false,authenticated_access:true}])await assert.rejects(assertAltaSedeSchemaReady({query:async()=>({rows:[row]})}),/^Error: ALTA_SCHEMA_NOT_READY$/);
 await assert.rejects(assertAltaSedeSchemaReady({query:async()=>{throw Error('SECRET');}}),/^Error: ALTA_SCHEMA_NOT_READY$/);
});
