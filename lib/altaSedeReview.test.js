import test from 'node:test';
import assert from 'node:assert/strict';
import {createAltaSedeReview} from './altaSedeReview.js';
import {altaSedeDto} from './altaSedeDto.js';
import {registerAltaSedeRoutes} from '../routes/altaSede.js';
test('review denial occurs before any DB lookup',async()=>{
 let called=false;const service=createAltaSedeReview({pool:{query:async()=>{called=true;}},authorize:()=>false});
 assert.deepEqual(await service.list({principal:{id:'spoof'}}),{ok:false,status:403});
 assert.deepEqual(await service.detail({id:'1'}),{ok:false,status:403});assert.equal(called,false);
});
test('bounded review pagination and explicit private admin projection',async()=>{
 let args;const rows=[{id:5,alta_estado:'provisoria',nombre:'Centro',titular_email:'owner@example.test',idempotency_key:'SECRET',mp_access_token:'SECRET'},{id:4}];
 const service=createAltaSedeReview({pool:{query:async(...a)=>{args=a;return {rows};}},authorize:()=>true});
 const result=await service.list({principal:{id:'real'},limit:1,before:'7'});
 assert.deepEqual(args[1],['provisoria','7',2]);assert.equal(result.next,'5');assert.equal(result.altas[0].nombreSede,'Centro');assert.equal(result.altas[0].titular_email,'owner@example.test');assert.doesNotMatch(JSON.stringify(result),/SECRET/);
 for(const input of [{limit:101},{before:'1 OR true'},{estado:'invalid'},{limit:NaN}]) assert.equal((await service.list(input)).status,400);
});
test('detail filters historical venues and returns 404 for absent alta',async()=>{
 let sql;const service=createAltaSedeReview({pool:{query:async(s)=>{sql=s;return {rows:[]};}},authorize:()=>true});
 assert.equal((await service.detail({id:'1'})).status,404);assert.match(sql,/s\.alta_estado IS NOT NULL/);assert.equal((await service.detail({id:'x'})).status,400);
});
test('player projection maps DB display fields and keeps DB timestamp',()=>{
 const dto=altaSedeDto({id:1,estado:'provisoria',nombre:'Persistida',alta_en:'2026-12-11T12:00:00Z',cantidad_canchas:2,titular_email:'PRIVATE',idempotency_payload_hash:'PRIVATE'});
 assert.deepEqual(dto,{id:1,estado:'provisoria',alta_en:'2026-12-11T12:00:00Z',nombreSede:'Persistida',canchasPadbol:2});
});
test('admin review routes include both auth gates and suppress query errors',async()=>{
 const routes=[];const auth=()=>{};const strict=()=>{};const service=Object.fromEntries(['crear','getOwn','approve','revoke'].map(k=>[k,async()=>{}]));
 registerAltaSedeRoutes({app:{get:(...a)=>routes.push(a),post:(...a)=>routes.push(a)},authenticate:auth,requireSuperAdmin:strict,service,review:{list:async()=>{throw Error('SECRET SQL');},detail:async()=>({ok:false,status:404})}});
 const route=routes.find(r=>r[0]==='/api/admin/alta-sede');assert.equal(route[1],auth);assert.equal(route[2],strict);
 const res={set(){return this;},status(n){this.code=n;return this;},json(b){this.body=b;return this;}};
 await route.at(-1)({user:{id:'real'},query:{}},res);assert.equal(res.code,503);assert.doesNotMatch(JSON.stringify(res.body),/SECRET/);
});
