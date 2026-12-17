import test from'node:test';import assert from'node:assert/strict';import{mountOwnedTournamentCatalog}from'./ownedTournamentCatalog.js';
test('owned management catalogue requires authorization and never changes public QA filtering',async()=>{for(const allowed of [true,false]){let handler,queried=0,scope;const db={from(){queried++;return{select(){return this},eq(key,value){scope=[key,value];return this},order:async()=>({data:[{id:32,sede_id:4,nombre:'QA',es_prueba:true,created_by:'private'},{id:99,sede_id:9,nombre:'Foreign'}]})}}};const res={code:200,status(code){this.code=code;return this},json(data){this.body=data;return this}};mountOwnedTournamentCatalog({get(path,fn){handler=fn}},{db,authorize:async(req,r,id)=>{assert.equal(id,4);if(!allowed){r.status(403).json({error:'denied'});return null}return{user:{id:'stored-admin'}}}});await handler({params:{sedeId:'4'}},res);assert.equal(queried,allowed?1:0);if(allowed){assert.deepEqual(scope,['sede_id',4]);assert.equal(res.body.length,1);assert.equal(res.body[0].id,32);assert.equal(res.body[0].created_by,undefined);}else assert.equal(res.code,403);}});
test('invalid venue cannot reach authorization or data',async()=>{let handler;mountOwnedTournamentCatalog({get(path,fn){handler=fn}},{db:{},authorize:()=>{throw new Error('must not run')}});const res={status(n){this.code=n;return this},json(x){this.body=x}};await handler({params:{sedeId:'bad'}},res);assert.equal(res.code,400)});

test('owned card summary is optional, additive and scoped to same-venue visible IDs',async()=>{
 let handler,queryArgs;
 const db={from(){return{select(){return this},eq(){return this},order:async()=>({data:[{id:32,sede_id:4,nombre:'QA',es_prueba:true},{id:99,sede_id:9,nombre:'Foreign'}]})}}};
 const pool={query:async(sql,params)=>{queryArgs=[sql,params];return{rows:[{id:32,teams_count:2,matches_count:1,cupos_maximos:8,inscripcion_monto:'500',costo_inscripcion:'0',inscripcion_moneda:'ARS',sede_moneda:'ARS'}]}}};
 const res={status(n){this.code=n;return this},json(data){this.body=data;return this}};
 mountOwnedTournamentCatalog({get(path,fn){handler=fn}},{db,pool,authorize:async()=>({user:{id:'stored-admin'}})});
 await handler({params:{sedeId:'4'}},res);
 assert.equal(res.body.length,1);
 assert.deepEqual(queryArgs[1],[[32]]);
 assert.deepEqual(res.body[0].card_summary,{teams_count:2,matches_count:1,teams_capacity:8,registration_amount:500,currency:'ARS'});
 assert.equal(res.body[0].es_prueba,undefined);
});

test('owned list still responds if optional card summary query fails',async()=>{
 let handler;
 const db={from(){return{select(){return this},eq(){return this},order:async()=>({data:[{id:32,sede_id:4,nombre:'QA'}]})}}};
 const pool={query:async()=>{throw new Error('summary unavailable')}};
 const res={status(n){this.code=n;return this},json(data){this.body=data;return this}};
 mountOwnedTournamentCatalog({get(path,fn){handler=fn}},{db,pool,authorize:async()=>({user:{id:'stored-admin'}})});
 await handler({params:{sedeId:'4'}},res);
 assert.equal(res.code,undefined);
 assert.equal(res.body.length,1);
 assert.equal(res.body[0].card_summary,undefined);
});
