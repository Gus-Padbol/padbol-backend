import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import { registerJefe26QaModules } from './jefe26QaModules.js';

test('exported QA modules are inert with disabled/unset flags, without DB bindings', async () => {
  assert.deepEqual(await registerJefe26QaModules({env:{}}),{alta:false,voice:false});
  assert.deepEqual(await registerJefe26QaModules({env:{ALTA_SEDE_ENABLED:'false',COURT_VOICE_ENABLED:'false'}}),{alta:false,voice:false});
});
test('QA preparation cannot activate in production/unknown runtime or with missing trusted dependencies',async()=>{
  for(const env of [{ALTA_SEDE_ENABLED:'true'},{COURT_VOICE_ENABLED:'true'}]) {
    await assert.rejects(registerJefe26QaModules({env,runtime:{staging:false}}),/JEFE26_QA_RUNTIME_REQUIRED/);
    await assert.rejects(registerJefe26QaModules({env,runtime:{staging:true}}),/JEFE26_QA_HOST_BINDINGS_REQUIRED/);
  }
});
test('actual QA host keeps its runtime import and binds existing court numbering before listen',()=>{
  const source=fs.readFileSync(new URL('../server.js',import.meta.url),'utf8');
  assert.match(source,/installStagingFetchGuard/);assert.match(source,/assertStagingIsolation\(\)/);
  assert.match(source,/numberCourts: clasesCanchasConNumeroReserva/);
  assert.ok(source.indexOf('await registerJefe26QaModules(')<source.indexOf('httpServer.listen(PORT'));
  assert.ok(source.indexOf('await registerJefe26QaModules(')<source.indexOf("error: 'Ruta no encontrada'"));
});
test('enabled alta route dispatches in real Express before final404; disabled route remains404',async()=>{
  for(const enabled of [false,true]) {
    const app=express();app.use(express.json());
    const pool={connect:async()=>{throw Error('invalid payload must not start tx');},query:async sql=>({rows:sql.includes('pg_class')?[{rls:true,anon_access:false,authenticated_access:false}]:sql.includes('pg_trigger')?[{},{}]:[]})};
    const supabaseAdmin={from(){const q={select(){return q;},eq(){return q;},limit:async()=>({data:[],error:null})};return q;}};
    await registerJefe26QaModules({app,pool,supabaseAdmin,authUserFromBearer:async()=>({id:'verified',email:'fixture@example.test'}),serviceRoleConfigured:true,runtime:{staging:true},env:{ALTA_SEDE_ENABLED:String(enabled)}});
    app.use((_req,res)=>res.status(404).json({error:'fixture final404'}));
    const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    try {
      const response=await fetch(`http://127.0.0.1:${server.address().port}/api/alta-sede`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      assert.equal(response.status,enabled?400:404);
    } finally {await new Promise(resolve=>server.close(resolve));}
  }
});
